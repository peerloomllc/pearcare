// Pills of one person at the same time: one reminder, one answer per pill.
process.env.TZ = 'America/New_York'

const test = require('node:test')
const assert = require('node:assert/strict')
const { togetherId, pillsAt, openPillsAt, joinPills } = require('../src/together')
const { planReminders, parseReminderId, pendingState, AGAIN_MS } = require('../src/reminderPlan')
const { reminderWords, VOICE_IDS } = require('../src/voices')
const { planDrain } = require('../src/tapQueue')
const { localInstant, planWindow } = require('../src/schedule')

const D = '20261201' // a Tuesday
const NOW = localInstant(D, '07:00')
const id = (n) => String(n).padStart(32, '0')
const ME = 'a'.repeat(32)
const MUM = 'b'.repeat(32)
const pill = (n, times, over = {}) => ({ itemId: id(n), type: 'pill', name: 'Pill ' + n, schedule: { times }, active: true, care: ME, ...over })
const key = (n, slot = '0800', date = D) => 'log:' + date + ':' + id(n) + ':' + slot
const plan = (items, over = {}) => planReminders(items, { now: NOW, days: 1, status: {}, lastDone: {}, limit: 53, ...over })
const answeredIn = (status) => (occ) => !!status['log:' + occ.slice(4)]

test('pills of one person at one time are one reminder with one second ring', () => {
  const items = [pill(1, ['08:00', '20:00']), pill(2, ['08:00']), pill(3, ['08:00'])]
  const { occ, again } = plan(items)
  assert.deepEqual(occ.map((o) => o.id), ['occ:' + D + ':all-' + ME + ':0800', 'occ:' + D + ':' + id(1) + ':2000'])
  assert.deepEqual(occ[0].pills.map((p) => p.itemId), [id(1), id(2), id(3)])
  assert.equal(occ[0].at, localInstant(D, '08:00'))
  assert.equal(occ[1].pills, undefined)
  assert.deepEqual(again.map((a) => [a.id, a.at]), [['again:' + occ[0].id, occ[0].at + AGAIN_MS], ['again:' + occ[1].id, occ[1].at + AGAIN_MS]])
})

test('another person, a task and an "After done" pill keep a reminder of their own', () => {
  const items = [
    pill(1, ['08:00']), pill(2, ['08:00']),
    pill(3, ['08:00'], { care: MUM }),
    pill(4, ['08:00'], { type: 'check' }),
    { ...pill(5), schedule: { afterDone: { value: 1, unit: 'hours' } }, lastDoneAt: NOW },
  ]
  const { occ } = plan(items)
  assert.deepEqual(occ.map((o) => [o.itemId || 'together', o.at]).sort(), [[id(3), NOW + 3600000], [id(4), NOW + 3600000], [id(5), NOW + 3600000], ['together', NOW + 3600000]].sort())
})

test('an answered pill leaves the reminder, which keeps its id down to the last one', () => {
  const items = [pill(1, ['08:00']), pill(2, ['08:00']), pill(3, ['08:00'])]
  const two = plan(items, { status: { [key(1)]: 'done' } }).occ
  assert.deepEqual(two.map((o) => o.pills.map((p) => p.itemId)), [[id(2), id(3)]])
  const one = plan(items, { status: { [key(1)]: 'done', [key(2)]: 'skipped' } }).occ
  assert.deepEqual(one.map((o) => [o.id, o.pills.length]), [[two[0].id, 1]])
  assert.deepEqual(plan(items, { status: { [key(1)]: 'done', [key(2)]: 'skipped', [key(3)]: 'done' } }), { occ: [], again: [] })
})

test('only pills due on that day are in it', () => {
  const items = [pill(1, ['08:00']), pill(2, ['08:00'], { schedule: { times: ['08:00'], days: [3] } })]
  const { occ } = plan(items, { days: 2 })
  assert.deepEqual(occ.map((o) => o.pills ? o.pills.length : 1), [1, 2])
  assert.equal(occ[0].id, 'occ:' + D + ':' + id(1) + ':0800')
})

test('iPhone: five pills at one time leave room for 14 days', () => {
  const { occ } = plan([1, 2, 3, 4, 5].map((n) => pill(n, ['08:00', '12:00', '20:00'])), { days: 14 })
  assert.equal(occ.length, 42)
  assert.equal(occ.every((o) => o.pills.length === 5), true)
})

test('what happens to a reminder the phone already has', () => {
  const items = [pill(1, ['08:00']), pill(2, ['08:00'])]
  const all = togetherId({ date: D, care: ME, slot: '0800' })
  assert.deepEqual(parseReminderId('later:' + all), { kind: 'later', occId: all, date: D, care: ME, slot: '0800' })
  const at = localInstant(D, '08:00')
  const state = (rid, now, status = {}, list = items) => pendingState(rid, at, { now, items: list, answered: answeredIn(status), stale: () => false })
  const at805 = at + 5 * 60000
  assert.equal(state(all, NOW), 'window')
  assert.equal(state('again:' + all, at805), 'keep')
  assert.equal(state('later:' + all, at805, { [key(1)]: 'done' }), 'keep')
  assert.equal(state('later:' + all, at805, { [key(1)]: 'done', [key(2)]: 'done' }), 'cancel')
  // Reminders of a version that had one per pill: the second ring is joined.
  assert.equal(state('again:occ:' + D + ':' + id(1) + ':0800', at805), 'cancel')
  assert.equal(state('later:occ:' + D + ':' + id(1) + ':0800', at805), 'keep')
  assert.equal(state('again:occ:' + D + ':' + id(1) + ':0800', at805, {}, [items[0]]), 'keep')
  // One of the two was deleted: the other rings by itself.
  assert.equal(state('again:' + all, at805, {}, [items[0]]), 'cancel')
  assert.deepEqual(openPillsAt(items, { date: D, care: ME, slot: '0800' }, answeredIn({ [key(1)]: 'done' })).map((o) => o.itemId), [id(2)])
  assert.equal(pillsAt(items, { date: D, care: MUM, slot: '0800' }).length, 0)
})

test('one tap on "Took them all" is one answer per pill', () => {
  const tap = (n, i) => ({ id: 'tap' + i, action: 'took', notificationId: 'occ:x', occ: togetherId({ date: D, care: ME, slot: '0800' }), date: D, itemId: id(n), slot: '0800', tapAt: 5 })
  const { marks, dropped } = planDrain([1, 2, 3].map(tap))
  assert.equal(dropped, 0)
  assert.deepEqual(marks.map((m) => [m.key, m.at, m.ids]), [1, 2, 3].map((n, i) => [key(n), 5, ['tap' + i]]))
})

const words = (names, slot, who, hide) => reminderWords({ id: 'occ:1', type: 'pill', slot, pills: names.map((name) => ({ id: 'occ:1', type: 'pill', name })) }, who, hide)

test('the words of one reminder for several pills', () => {
  const names = ['Aspirin', 'Heart pill', 'Iron']
  assert.equal(words(names, '0800', { kind: 'self', name: 'Rose' }).title, 'Morning pills: 3')
  assert.match(words(names, '0800', { kind: 'self', name: 'Rose' }).body, /^Aspirin, Heart pill and Iron\.\n.*morning pills/i)
  assert.deepEqual(words(names, '2130', { kind: 'other', name: 'Mum' }), { title: "Mum's night pills: 3", body: 'Aspirin, Heart pill and Iron.' })
  assert.equal(words(names, '1300', { kind: 'pet', name: 'Rex' }).title, "Rex's afternoon medicines: 3")
  assert.equal(words(names, '1800', { helped: true, kind: 'self', name: '' }).title, 'Evening pills: 3')
  // The last one left reads like a pill on its own.
  assert.deepEqual(words(['Iron'], '0800', { kind: 'other', name: 'Mum' }), reminderWords({ id: 'occ:1', type: 'pill', name: 'Iron' }, { kind: 'other', name: 'Mum' }))
})

test('every voice reads well about several pills, and hidden names stay hidden', () => {
  for (const voice of VOICE_IDS) {
    for (let i = 0; i < 60; i++) {
      const o = { id: 'occ:' + i, type: 'pill', slot: '0800', pills: [{ name: 'Heart pill' }, { name: 'Iron' }] }
      const w = reminderWords(o, { kind: 'self', voice, name: 'Rose' })
      assert.doesNotMatch(w.body, /pills (is|feels)\b|pills called|misses you|[.!?] [a-z]/, w.body)
      const h = reminderWords(o, { kind: 'self', voice, name: 'Rose' }, true)
      assert.deepEqual(h, { title: 'Time for your pills', body: 'Open PearCare to see which ones.' })
    }
  }
  assert.doesNotMatch(Object.values(words(['Heart pill', 'Iron'], '0800', { kind: 'other', name: 'Rose' }, true)).join(' '), /rose|heart|iron/i)
})

test('joining changes nothing for one pill at a time', () => {
  const items = [pill(1, ['08:00']), pill(2, ['09:00'])]
  const occ = planWindow(items, { now: NOW, days: 3 })
  assert.deepEqual(joinPills(occ, items), occ)
})
