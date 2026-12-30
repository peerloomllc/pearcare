process.env.TZ = 'America/New_York'

const test = require('node:test')
const assert = require('node:assert/strict')
const { planReminders, keepOpenTimes, pendingState, AGAIN_MS } = require('../src/reminderPlan')
const { localInstant, addDays, ymdOf } = require('../src/schedule')

const D = '20261201'
const NOW = localInstant(D, '07:00')
const id = (n) => String(n).padStart(32, '0')
const pill = (n, times, over = {}) => ({ itemId: id(n), type: 'pill', name: 'Pill ' + n, schedule: { times }, active: true, ...over })
const plan = (items, over = {}) => planReminders(items, { now: NOW, days: 14, status: {}, lastDone: {}, limit: 53, ...over })

test('two pills a day on an iPhone: 14 days are set, with a second ring for the first ones', () => {
  const { occ, again } = plan([pill(1, ['08:00', '20:00'])])
  assert.equal(occ.length, 28)
  assert.equal(occ[27].date, addDays(D, 13))
  assert.equal(again.length, 25)
  assert.equal(again[0].id, 'again:' + occ[0].id)
  assert.equal(again[0].at, occ[0].at + AGAIN_MS)
})

test('many pills: three full days come before any second ring', () => {
  const { occ, again } = plan([1, 2, 3, 4, 5].map((n) => pill(n, ['08:0' + n, '12:0' + n, '20:0' + n])))
  assert.equal(occ.length, 45)
  assert.equal(occ[44].date, addDays(D, 2))
  assert.equal(again.length, 8)
  assert.equal(plan([1, 2, 3, 4, 5].map((n) => pill(n, ['08:0' + n, '12:0' + n, '20:0' + n])), { limit: 10 }).again.length, 0)
})

test('Android has room for everything', () => {
  const { occ, again } = plan([1, 2, 3].map((n) => pill(n, ['08:0' + n, '20:0' + n])), { limit: 390 })
  assert.equal(occ.length, 84)
  assert.equal(again.length, 84)
})

test('only pills ring twice, and an answered dose does not', () => {
  const move = { itemId: id(9), type: 'move', name: 'Move', schedule: { times: ['10:00'] }, active: true }
  const p = pill(1, ['08:00'])
  const { occ, again } = plan([move, p], { days: 1, status: { ['log:' + D + ':' + p.itemId + ':0800']: 'done' } })
  assert.deepEqual(occ.map((o) => o.type), ['move'])
  assert.deepEqual(again, [])
})

test('a dose that rang ten minutes ago still gets its second ring', () => {
  const now = localInstant(D, '08:10')
  const { occ, again } = plan([pill(1, ['08:00'])], { now, days: 1 })
  assert.deepEqual(occ, [])
  assert.deepEqual(again.map((a) => a.at), [localInstant(D, '08:30')])
  assert.deepEqual(plan([pill(1, ['08:00'])], { now: localInstant(D, '08:31'), days: 1 }).again, [])
})

test('a weekly item set for after the window is kept when room is short', () => {
  const weekly = pill(7, undefined, { schedule: { afterDone: { value: 1, unit: 'weeks' } }, lastDoneAt: NOW })
  const { occ } = plan([weekly, ...[1, 2, 3, 4, 5, 6].map((n) => pill(n, ['08:0' + n, '20:0' + n]))], { limit: 10 })
  assert.equal(occ.length, 10)
  assert.equal(occ[9].itemId, id(7))
})

test('the open notice comes a minute after the last daily reminder, then daily for a week', () => {
  const weekly = pill(7, undefined, { schedule: { afterDone: { value: 3, unit: 'weeks' } }, lastDoneAt: NOW })
  const { occ } = plan([pill(1, ['08:00']), weekly], { limit: 390 })
  const out = keepOpenTimes(occ)
  assert.equal(out.length, 7)
  assert.deepEqual(out.slice(0, 2).map((k) => k.id), ['keep:open', 'keep:open:1'])
  assert.equal(out[0].at, localInstant(addDays(D, 13), '08:00') + 60000)
  assert.equal(ymdOf(out[6].at), addDays(D, 19))
  assert.deepEqual(keepOpenTimes([]), [])
})

test('what is kept of the reminders a phone already has', () => {
  const p = pill(1, ['08:00', '20:00'])
  const occ = (slot, date = D) => 'occ:' + date + ':' + p.itemId + ':' + slot
  const now = localInstant(D, '08:10')
  const at8 = localInstant(D, '08:00')
  const ctx = { now, items: [p], answered: () => false, stale: () => false }
  assert.equal(pendingState(occ('2000'), localInstant(D, '20:00'), ctx), 'window')
  // Due but not rung yet, its second ring and a Later stay.
  assert.equal(pendingState(occ('0800'), at8, ctx), 'keep')
  assert.equal(pendingState('again:' + occ('0800'), at8, ctx), 'keep')
  assert.equal(pendingState('later:' + occ('0800'), at8, ctx), 'keep')
  for (const pre of ['', 'again:', 'later:']) {
    assert.equal(pendingState(pre + occ('0800'), at8, { ...ctx, answered: () => true }), 'cancel')
    assert.equal(pendingState(pre + occ('0800'), at8, { ...ctx, items: [] }), 'cancel')
  }
  // The time was changed before anyone answered: the new time rings instead.
  assert.equal(pendingState('again:' + occ('0800'), at8, { ...ctx, items: [pill(1, ['09:00'])] }), 'cancel')
  // Two days old: gone.
  assert.equal(pendingState(occ('0800', '20261129'), localInstant('20261129', '08:00'), ctx), 'cancel')
})
