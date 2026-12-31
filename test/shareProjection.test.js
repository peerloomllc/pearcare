// What each viewer scope shows (src/shareProjection.js).

const test = require('node:test')
const assert = require('node:assert/strict')
const { freeDays, projectDay, partOfDay } = require('../src/shareProjection')

const DATE = '20261129'
const ID = (n) => String(n).repeat(32).slice(0, 32)
const items = [
  { itemId: ID('a'), type: 'pill', name: 'Heart pill', detail: 'with food, 5mg', schedule: { times: ['08:00', '20:00'] }, active: true },
  { itemId: ID('b'), type: 'pill', name: 'Water pill', detail: 'secret note', schedule: { times: ['08:00'] }, active: true },
  { itemId: ID('c'), type: 'move', name: 'Movement', schedule: { times: ['10:00'] }, active: true, moves: ['Stand up'] },
  { itemId: ID('d'), type: 'eat', name: 'Protein check', schedule: { times: ['12:30'] }, active: true },
  { itemId: ID('e'), type: 'check', name: 'Blood sugar', schedule: { times: ['09:00'] }, active: true },
  { itemId: ID('f'), type: 'pill', name: 'Old pill', schedule: { times: ['07:00'] }, active: false },
]
const logs = {
  ['log:' + DATE + ':' + ID('a') + ':0800']: { status: 'done', at: 1000 },
  ['log:' + DATE + ':' + ID('b') + ':0800']: { status: 'done', at: 2000 },
  ['log:' + DATE + ':' + ID('c') + ':1000']: { status: 'done', at: 3000 },
}
const ALLOWED = ['label', 'type', 'slot', 'status', 'at', 'of', 'taken']
const NAMES = ['Heart pill', 'Water pill', 'Blood sugar', 'Old pill', 'Protein check']
const SECRETS = ['with food', 'secret note', '5mg', 'Stand up']

function noLeaks (entries, { names = true } = {}) {
  const text = JSON.stringify(entries)
  for (const e of entries) for (const k of Object.keys(e)) assert.ok(ALLOWED.includes(k), 'unexpected field ' + k)
  for (const s of SECRETS) assert.ok(!text.includes(s), 'leaked ' + s)
  if (names) for (const n of NAMES) assert.ok(!text.includes(n), 'leaked name ' + n)
}

test('pills: one entry per pill time, never a name', () => {
  const out = projectDay({ items, logs, date: DATE, scope: 'pills' })
  assert.deepEqual(out, [
    { label: 'Morning pills', type: 'pill', slot: '0800', status: 'done', at: 2000, of: 2, taken: 2 },
    { label: 'Evening pills', type: 'pill', slot: '2000', status: 'open' },
  ])
  noLeaks(out)
  // Names stay hidden even when the owner chose names (that switch is daily only).
  noLeaks(projectDay({ items, logs, date: DATE, scope: 'pills', names: true }))
})

test('pills: a time is not yet while any pill at it is unmarked, skipped only if all were', () => {
  const one = { ['log:' + DATE + ':' + ID('a') + ':0800']: { status: 'done', at: 1 } }
  assert.equal(projectDay({ items, logs: one, date: DATE, scope: 'pills' })[0].status, 'open')
  assert.equal(projectDay({ items, logs: one, date: DATE, scope: 'pills' })[0].at, undefined)
  const both = { ...one, ['log:' + DATE + ':' + ID('b') + ':0800']: { status: 'skipped', at: 2 } }
  assert.equal(projectDay({ items, logs: both, date: DATE, scope: 'pills' })[0].status, 'done')
  const skipped = {
    ['log:' + DATE + ':' + ID('a') + ':0800']: { status: 'skipped', at: 1 },
    ['log:' + DATE + ':' + ID('b') + ':0800']: { status: 'skipped', at: 2 },
  }
  assert.equal(projectDay({ items, logs: skipped, date: DATE, scope: 'pills' })[0].status, 'skipped')
})

test('pills-named: each pill with its name, nothing else', () => {
  const out = projectDay({ items, logs, date: DATE, scope: 'pills-named' })
  assert.deepEqual(out, [
    { label: 'Heart pill', type: 'pill', slot: '0800', status: 'done', at: 1000 },
    { label: 'Water pill', type: 'pill', slot: '0800', status: 'done', at: 2000 },
    { label: 'Heart pill', type: 'pill', slot: '2000', status: 'open' },
  ])
  noLeaks(out, { names: false })
  assert.ok(!JSON.stringify(out).includes('Blood sugar'))
})

test('daily: pills plus movement and eating, names only when chosen', () => {
  const plain = projectDay({ items, logs, date: DATE, scope: 'daily' })
  assert.deepEqual(plain.map((e) => [e.slot, e.type, e.label, e.status]), [
    ['0800', 'pill', 'Morning pills', 'done'],
    ['1000', 'move', 'Movement', 'done'],
    ['1230', 'eat', 'Eating', 'open'],
    ['2000', 'pill', 'Evening pills', 'open'],
  ])
  noLeaks(plain)
  const named = projectDay({ items, logs, date: DATE, scope: 'daily', names: true })
  assert.deepEqual(named.map((e) => e.label), ['Heart pill', 'Water pill', 'Movement', 'Protein check', 'Heart pill'])
  noLeaks(named, { names: false })
  assert.ok(!JSON.stringify(named).includes('Blood sugar'), 'check items are never shown')
})

test('undo and unknown scopes', () => {
  const undone = { ['log:' + DATE + ':' + ID('a') + ':2000']: { status: 'done', at: 1, deleted: true } }
  assert.equal(projectDay({ items, logs: undone, date: DATE, scope: 'pills-named' })[2].status, 'open')
  assert.throws(() => projectDay({ items, logs, date: DATE, scope: 'all' }), /scope/)
  assert.deepEqual(projectDay({ items: [], date: DATE, scope: 'daily' }), [])
  assert.equal(partOfDay('1300'), 'Afternoon')
  assert.equal(partOfDay('2230'), 'Night')
})

test('projectDay: several pills at one time carry how many there are and how many are taken', () => {
  const items = [
    { itemId: 'a', type: 'pill', name: 'Heart', schedule: { times: ['08:00'] } },
    { itemId: 'b', type: 'pill', name: 'Zinc', schedule: { times: ['08:00'] } },
    { itemId: 'c', type: 'pill', name: 'Night', schedule: { times: ['20:00'] } },
  ]
  const logs = { 'log:20261130:a:0800': { status: 'done', at: 5 } }
  const out = projectDay({ items, logs, date: '20261130', scope: 'pills' })
  const morning = out.find((e) => e.slot === '0800')
  assert.deepEqual([morning.status, morning.of, morning.taken], ['open', 2, 1])
  const evening = out.find((e) => e.slot === '2000')
  assert.equal(evening.of, undefined, 'one pill at a time: no count')
  const { validEntry } = require('../src/viewWire')
  if (validEntry) assert.equal(validEntry(morning), true)
})

test('tasks: set-time tasks and noted entries, labels follow names', () => {
  const { projectTasks } = require('../src/shareProjection')
  const items = [
    { itemId: 'aaaaaaaa', type: 'check', name: 'Walk', schedule: { times: ['16:00'] }, active: true },
    { itemId: 'bbbbbbbb', type: 'check', name: 'Feed', schedule: { times: [] }, active: true },
    { itemId: 'cccccccc', type: 'pill', name: 'Heart pill', schedule: { times: ['08:00'] }, active: true },
  ]
  const D = '20261201'
  const logs = {
    ['log:' + D + ':aaaaaaaa:1600']: { status: 'done', at: 10 },
    ['log:' + D + ':bbbbbbbb:0715']: { status: 'done', at: 11, adhoc: true },
    ['log:' + D + ':cccccccc:0800']: { status: 'done', at: 12 },
    ['log:' + D + ':cccccccc:1300']: { status: 'done', at: 13, adhoc: true },
  }
  assert.deepEqual(projectTasks({ items, logs, date: D, names: true }), [
    { label: 'Feed', type: 'check', slot: '0715', status: 'done', at: 11, adhoc: true },
    { label: 'Heart pill', type: 'pill', slot: '1300', status: 'done', at: 13, adhoc: true },
    { label: 'Walk', type: 'check', slot: '1600', status: 'done', at: 10 },
  ])
  assert.deepEqual(projectTasks({ items, logs, date: D }).map((e) => e.label), ['Task', 'Medicine', 'Task'])
})

test('afterDone pills and tasks project today completions and open deadline on date', () => {
  const { projectTasks } = require('../src/shareProjection')
  const D = '20261212'
  // UTC times (tz = 0): done at 08:00 UTC -> next due at 12:00 UTC.
  const at8 = Date.UTC(2026, 11, 12, 8, 0)
  const items = [
    { itemId: 'aaaaaaaa', type: 'pill', name: 'Pain pill', schedule: { times: [], afterDone: { value: 4, unit: 'hours' } }, active: true },
    { itemId: 'bbbbbbbb', type: 'check', name: 'Turn Mom', schedule: { times: [], afterDone: { value: 4, unit: 'hours' } }, active: true },
  ]
  const logs = {
    ['log:' + D + ':aaaaaaaa:0800']: { status: 'done', at: at8, adhoc: true },
    ['log:' + D + ':bbbbbbbb:0800']: { status: 'done', at: at8, adhoc: true },
  }
  const lastDone = { aaaaaaaa: { at: at8 }, bbbbbbbb: { at: at8 } }
  const dayNamed = projectDay({ items, logs, date: D, scope: 'pills-named', lastDone, tz: 0 })
  assert.deepEqual(dayNamed, [
    { label: 'Pain pill', type: 'pill', slot: '0800', status: 'done', at: at8 },
    { label: 'Pain pill', type: 'pill', slot: '1200', status: 'open' },
  ])
  const tasks = projectTasks({ items, logs, date: D, names: true, lastDone, tz: 0 })
  assert.deepEqual(tasks.map((e) => [e.label, e.slot, e.status, !!e.adhoc]), [
    ['Pain pill', '0800', 'done', true],
    ['Turn Mom', '0800', 'done', true],
    ['Turn Mom', '1200', 'open', false],
  ])
})

test('a dose taken before its time was changed shows once, at the time it was planned', () => {
  const pill = { itemId: 'aa'.repeat(16), type: 'pill', name: 'Heart pill', schedule: { times: ['09:00'] }, active: true }
  const logs = { ['log:20261201:' + pill.itemId + ':0800']: { status: 'done', at: 5 } }
  assert.deepEqual(projectDay({ items: [pill], logs, date: '20261201', scope: 'pills' }), [
    { label: 'Morning pills', type: 'pill', slot: '0800', status: 'done', at: 5 },
  ])
})

test('freeDays: the weekdays with nothing planned, none when something is daily or repeats', () => {
  const on = (type, days, over = {}) => ({ itemId: 'x', type, name: 'X', schedule: { times: ['08:00'], ...(days ? { days } : {}) }, active: true, ...over })
  assert.deepEqual(freeDays([on('pill', [1])], 'pills'), [2, 3, 4, 5, 6, 7])
  assert.deepEqual(freeDays([on('pill', [1]), on('pill', [3, 4])], 'pills'), [2, 5, 6, 7])
  assert.deepEqual(freeDays([on('pill', [1]), on('pill')], 'pills'), [])
  assert.deepEqual(freeDays([on('pill', [1]), on('pill', null, { active: false }), on('pill', null, { deleted: true })], 'pills').length, 6)
  assert.deepEqual(freeDays([on('pill', [1]), { ...on('pill'), schedule: { afterDone: { value: 1, unit: 'days' } } }], 'pills'), [])
  // Only a whole-day share has tasks and set times for movement in it.
  assert.deepEqual(freeDays([on('pill', [1]), on('check', [2]), on('move')], 'pills-named').length, 6)
  assert.deepEqual(freeDays([on('pill', [1]), on('check', [2])], 'daily'), [3, 4, 5, 6, 7])
  assert.deepEqual(freeDays([on('pill', [1]), on('move')], 'daily'), [])
  // One without set times is only noted when it happens.
  const noted = { ...on('pill'), schedule: { times: [] } }
  assert.deepEqual(freeDays([on('pill', [1]), noted], 'pills').length, 6)
  assert.deepEqual(freeDays([noted], 'pills'), [])
  assert.deepEqual(freeDays([], 'pills'), [])
})
