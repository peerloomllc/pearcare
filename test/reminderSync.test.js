// lib/reminders.ts itself, with a stand-in for the phone's notifications: what is
// set, what is on screen and what rings when some pills of one time are answered.
process.env.TZ = 'America/New_York'

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { buildSync } = require('esbuild')
const { localInstant, ymdOf } = require('../src/schedule')

const id = (n) => String(n).padStart(32, '0')
const ME = 'a'.repeat(32)
const MINUTE = 60000

function phone (t, os) {
  const pending = new Map()
  const shown = new Map()
  const log = []
  const plan = { items: [], status: {}, lastDone: {}, kind: 'self', name: '', people: { [ME]: { kind: 'self', name: 'Ann', voice: 'plain' } }, twice: [] }
  const native = (trigger) => (os === 'ios' ? (trigger.type === 'date' ? { type: 'timeInterval', seconds: 1 } : trigger) : { type: 'date', value: trigger.date })
  const Notifications = {
    AndroidImportance: { LOW: 2, MAX: 5 },
    SchedulableTriggerInputTypes: { DATE: 'date', CALENDAR: 'calendar' },
    getPermissionsAsync: async () => ({ status: 'granted' }),
    getAllScheduledNotificationsAsync: async () => [...pending.values()],
    getPresentedNotificationsAsync: async () => [...shown.values()].map((request) => ({ request })),
    cancelScheduledNotificationAsync: async (i) => { pending.delete(i) },
    dismissNotificationAsync: async (i) => { shown.delete(i); log.push(['gone', i]) },
    scheduleNotificationAsync: async ({ identifier, content, trigger }) => {
      const n = { identifier, content }
      if (trigger && trigger.type) pending.set(identifier, { ...n, trigger: native(trigger), at: trigger.date })
      else { shown.set(identifier, n); log.push(['shown', identifier, content.sound === false && content.interruptionLevel === 'passive', trigger]) }
    },
  }
  const mods = {
    'react-native': { Platform: { OS: os, Version: 35 }, NativeModules: {}, Linking: {}, AppState: { currentState: 'background' }, DeviceEventEmitter: {} },
    'expo-notifications': Notifications,
    'expo-modules-core': { requireOptionalNativeModule: () => null },
    '@react-native-async-storage/async-storage': { __esModule: true, default: { getItem: async () => null, setItem: async () => {} } },
  }
  const code = buildSync({ entryPoints: [path.join(__dirname, '../lib/reminders.ts')], bundle: true, write: false, format: 'cjs', platform: 'node', external: Object.keys(mods) }).outputFiles[0].text
  const mod = { exports: {} }
  const quiet = t.mock.method(console, 'warn', () => {})
  t.after(() => quiet.mock.restore())
  new Function('require', 'module', 'exports', code)((m) => mods[m] || require(m), mod, mod.exports)
  const call = async (method) => (method === 'plan:get' ? { result: structuredClone(plan) } : { result: [] })
  // The first ring reaches the screen, as the phone does it.
  const ring = (i) => { shown.set(i, pending.get(i)); pending.delete(i) }
  return { pending, shown, log, plan, ring, sync: () => mod.exports.syncReminders(call), later: (o) => mod.exports.remindLater(call, o) }
}

// Always the same day and time.
const D = '20261201'
const clock = (t, hhmm) => { t.mock.timers.reset(); t.mock.timers.enable({ apis: ['Date'], now: localInstant(D, hhmm) }) }
const pill = (n, over = {}) => ({ itemId: id(n), type: 'pill', name: 'Pill ' + n, schedule: { times: ['08:00'] }, active: true, care: ME, ...over })
const ALL = 'occ:' + D + ':all-' + ME + ':0800'
const ids = (n) => n.content.data.itemIds
const mark = (p, n, st = 'done') => { p.plan.status['log:' + D + ':' + id(n) + ':0800'] = st }

for (const os of ['android', 'ios']) {
  test(os + ': one reminder, and an answered pill leaves it without ringing', async (t) => {
    clock(t, '07:50')
    assert.equal(ymdOf(Date.now()), D)
    const p = phone(t, os)
    p.plan.items = [pill(1), pill(2), pill(3)]
    assert.equal((await p.sync()).failed, 0)
    const first = p.pending.get(ALL)
    assert.equal(ids(first), [id(1), id(2), id(3)].join())
    assert.equal(first.content.categoryIdentifier, 'pills')
    assert.equal(first.content.title, 'Morning pills: 3')
    assert.equal(first.content.interruptionLevel, os === 'ios' ? 'timeSensitive' : undefined)
    assert.equal([...p.pending.keys()].filter((i) => i.includes(D)).length, 2, 'the first ring and the second')
    assert.equal((await p.sync()).scheduled, 0, 'nothing to change')

    p.ring(ALL)
    clock(t, '08:05')
    mark(p, 1)
    await p.sync()
    assert.equal(ids(p.shown.get(ALL)), [id(2), id(3)].join())
    assert.equal(p.shown.get(ALL).content.title, 'Morning pills: 2')
    assert.deepEqual(p.log, [['shown', ALL, os === 'ios', os === 'ios' ? null : { channelId: 'reminders' }]])
    const again = p.pending.get('again:' + ALL)
    assert.equal(ids(again), [id(2), id(3)].join())
    assert.equal(again.at, localInstant(D, '08:30'), 'the second ring keeps its time')
    await p.sync()
    assert.equal(p.log.length, 1, 'shown once')

    mark(p, 2, 'skipped')
    await p.sync()
    assert.equal(p.shown.get(ALL).content.categoryIdentifier, 'pill')
    assert.equal(p.shown.get(ALL).content.title, 'Pill 3')
    mark(p, 3)
    await p.sync()
    assert.equal(p.shown.size, 0)
    assert.equal([...p.pending.keys()].filter((i) => i.includes(D)).length, 0)
  })

  test(os + ': Later puts off what is open, and a pill answered meanwhile leaves it', async (t) => {
    clock(t, '07:50')
    const p = phone(t, os)
    p.plan.items = [pill(1), pill(2), pill(3)]
    await p.sync()
    p.pending.delete(ALL)
    clock(t, '08:05')
    mark(p, 1)
    assert.deepEqual(await p.later({ date: D, itemId: id(2), slot: '0800' }), { at: localInstant(D, '08:15') })
    await p.sync()
    const at = (i) => p.pending.get(i).at
    assert.deepEqual([...p.pending.keys()].filter((i) => i.includes(D)).sort(), ['again:' + ALL, 'later:' + ALL])
    assert.equal(ids(p.pending.get('later:' + ALL)), [id(2), id(3)].join())
    assert.deepEqual([at('later:' + ALL), at('again:' + ALL)], [localInstant(D, '08:15'), localInstant(D, '08:45')])
    clock(t, '08:10')
    mark(p, 3)
    await p.sync()
    assert.equal(ids(p.pending.get('later:' + ALL)), id(2))
    assert.deepEqual([at('later:' + ALL), at('again:' + ALL)], [localInstant(D, '08:15'), localInstant(D, '08:45')], 'the times stay')
    mark(p, 2)
    await p.sync()
    assert.equal([...p.pending.keys()].filter((i) => i.includes(D)).length, 0)
  })

  test(os + ': an update from one reminder per pill leaves none twice', async (t) => {
    clock(t, '07:50')
    const p = phone(t, os)
    for (const n of [1, 2]) {
      p.plan.items = [pill(n)]
      const before = new Map(p.pending)
      await p.sync()
      for (const [k, v] of before) p.pending.set(k, v)
    }
    assert.equal([...p.pending.keys()].filter((i) => i.startsWith('occ:' + D)).length, 2)
    p.plan.items = [pill(1), pill(2)]
    await p.sync()
    assert.deepEqual([...p.pending.keys()].filter((i) => i.includes(D)).sort(), ['again:' + ALL, ALL])
  })
}
