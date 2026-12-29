// Set before anything reads the clock. New York has both a spring-forward
// (2026-03-08) and a fall-back (2026-11-01) day.
process.env.TZ = 'America/New_York'

const test = require('node:test')
const assert = require('node:assert/strict')
const s = require('../src/schedule')

const item = (over = {}) => ({ itemId: 'aa'.repeat(16), type: 'pill', name: 'Heart pill', schedule: { times: ['20:00', '08:00'] }, active: true, ...over })

test('addDays and weekdayOf use calendar dates only', () => {
  assert.equal(s.addDays('20261231', 1), '20270101')
  assert.equal(s.addDays('20240228', 1), '20240229')
  assert.equal(s.addDays('20260301', -1), '20260228')
  assert.equal(s.weekdayOf('20261130'), 1) // a Monday
  assert.equal(s.weekdayOf('20261129'), 7) // a Sunday
})

test('occurrencesOnDate sorts by time and honours days, start, end and active', () => {
  const occ = s.occurrencesOnDate([item()], '20261128')
  assert.deepEqual(occ.map((o) => o.slot), ['0800', '2000'])
  assert.equal(s.occurrencesOnDate([item({ schedule: { times: ['08:00'], days: [1] } })], '20261128').length, 0)
  assert.equal(s.occurrencesOnDate([item({ schedule: { times: ['08:00'], days: [1] } })], '20261130').length, 1)
  assert.equal(s.occurrencesOnDate([item({ schedule: { times: ['08:00'], start: '20261201' } })], '20261128').length, 0)
  assert.equal(s.occurrencesOnDate([item({ schedule: { times: ['08:00'], end: '20261127' } })], '20261128').length, 0)
  assert.equal(s.occurrencesOnDate([item({ active: false })], '20261128').length, 0)
  assert.equal(s.occurrencesOnDate([item({ deleted: true })], '20261128').length, 0)
})

test('an 08:00 reminder stays at 08:00 local across spring forward', () => {
  const before = s.localInstant('20260307', '08:00')
  const after = s.localInstant('20260308', '08:00')
  // The clocks went forward an hour overnight, so the gap is 23 hours.
  assert.equal(after - before, 23 * 3600 * 1000)
  assert.equal(new Date(after).getHours(), 8)
})

test('an 08:00 reminder stays at 08:00 local across fall back', () => {
  const before = s.localInstant('20261031', '08:00')
  const after = s.localInstant('20261101', '08:00')
  assert.equal(after - before, 25 * 3600 * 1000)
  assert.equal(new Date(after).getHours(), 8)
})

test('a time inside the skipped hour still rings once that morning', () => {
  const at = s.localInstant('20260308', '02:30')
  const d = new Date(at)
  assert.equal(s.ymdOf(at), '20260308')
  assert.equal(d.getHours(), 3)
})

test('planWindow covers the next days across a DST change, skipping past and answered ones', () => {
  const now = new Date(2026, 9, 31, 9, 0).getTime() // Sat 31 Oct, 09:00, before fall back
  const it = item()
  const status = { ['log:20261031:' + it.itemId + ':2000']: 'done' }
  const w = s.planWindow([it], { now, days: 3, status })
  assert.deepEqual(w.map((o) => o.date + ' ' + o.time), [
    '20261101 08:00', '20261101 20:00', '20261102 08:00', '20261102 20:00',
  ])
  for (const o of w) assert.equal(new Date(o.at).getHours(), Number(o.time.slice(0, 2)))
  assert.equal(w[0].id, 'occ:20261101:' + it.itemId + ':0800')
})

test('planWindow with limit 0 returns none', () => {
  const it = { itemId: 'a', type: 'pill', name: 'A', schedule: { times: ['09:00'] }, active: true }
  assert.deepEqual(s.planWindow([it], { now: new Date(2026, 10, 28, 0, 0).getTime(), days: 3, limit: 0 }), [])
})

test('planWindow stays under the cap', () => {
  const many = Array.from({ length: 10 }, (_, i) => item({ itemId: String(i).padStart(32, '0'), schedule: { times: ['08:00', '12:00', '16:00', '20:00'] } }))
  const w = s.planWindow(many, { now: new Date(2026, 10, 28, 0, 0).getTime(), days: 3, limit: 60 })
  assert.equal(w.length, 60)
  for (let i = 1; i < w.length; i++) assert.ok(w[i].at >= w[i - 1].at)
})

test('afterDone: dueAt uses firstAt before completion and lastDoneAt + interval after', () => {
  const firstAt = new Date(2026, 11, 12, 8, 0).getTime()
  const it = item({ type: 'check', name: 'Turn Mom', schedule: { times: [], afterDone: { value: 4, unit: 'hours', firstAt } } })
  assert.equal(s.afterDoneMs(it.schedule.afterDone), 4 * 3600 * 1000)
  assert.equal(s.afterDoneMs({ value: 30, unit: 'minutes' }), 30 * 60 * 1000)
  assert.equal(s.afterDoneMs({ value: 2, unit: 'days' }), 2 * 86400 * 1000)
  assert.equal(s.afterDoneMs({ value: 1, unit: 'weeks' }), 7 * 86400 * 1000)
  assert.equal(s.afterDoneDueAt(it, null), firstAt)
  // Done at 8:00 -> due at 12:00.
  const at8 = firstAt
  assert.equal(s.afterDoneDueAt(it, at8), at8 + 4 * 3600 * 1000)
  // Done early at 11:00 -> due at 15:00.
  const at11 = new Date(2026, 11, 12, 11, 0).getTime()
  assert.equal(s.afterDoneDueAt(it, at11), at11 + 4 * 3600 * 1000)
  // Without firstAt or completion, dueAt is null.
  const bare = item({ schedule: { times: [], afterDone: { value: 4, unit: 'hours' } } })
  assert.equal(s.afterDoneDueAt(bare, null), null)
})

test('planWindow schedules afterDone beyond WINDOW_DAYS and reserves room under limit', () => {
  const now = new Date(2026, 11, 12, 9, 0).getTime()
  const weekly = item({
    itemId: 'bb'.repeat(16),
    type: 'check',
    name: 'Weekly check',
    schedule: { times: [], afterDone: { value: 1, unit: 'weeks' } },
  })
  const manyFixed = Array.from({ length: 10 }, (_, i) => item({ itemId: String(i).padStart(32, '0'), schedule: { times: ['10:00', '12:00', '14:00', '16:00', '18:00', '20:00'] } }))
  const lastDone = { [weekly.itemId]: now - 60 * 1000 }
  const w = s.planWindow([...manyFixed, weekly], { now, days: 3, limit: 20, lastDone })
  assert.equal(w.length, 20)
  const hit = w.find((o) => o.itemId === weekly.itemId)
  assert.ok(hit, 'weekly afterDone kept despite 3-day window and 20-item limit')
  assert.equal(hit.at, lastDone[weekly.itemId] + 7 * 86400 * 1000)
  assert.equal(hit.afterDoneMs, 7 * 86400 * 1000)
  // Overdue afterDone is not scheduled in the future window.
  const overdue = s.planWindow([weekly], { now, days: 3, lastDone: { [weekly.itemId]: now - 8 * 86400 * 1000 } })
  assert.equal(overdue.length, 0)
})

// A dose taken, then its time changed the same day.
const D = '20261201'
const row = (status, over = {}) => ({ status, at: 1, by: 'aa', ...over })
const key = (it, slot) => 'log:' + D + ':' + it.itemId + ':' + slot
const day = (it, logs) => s.dayOccurrences([it], D, logs).map((o) => [o.slot, o.status])

test('a dose taken at 8:00 counts when the time moves to 9:00, and stays listed', () => {
  const it = item({ schedule: { times: ['09:00'] } })
  const logs = { [key(it, '0800')]: row('done') }
  assert.deepEqual(day(it, logs), [['0800', 'done']])
  assert.deepEqual(s.answeredKeys([it], D, logs), { [key(it, '0900')]: 'done' })
  // Undone: the new time is open again.
  assert.deepEqual(day(it, { [key(it, '0800')]: { deleted: true } }), [['0900', null]])
  // The next day is not affected.
  assert.deepEqual(s.dayOccurrences([it], s.addDays(D, 1), logs).map((o) => o.slot), ['0900'])
})

test('a moved dose covers only the nearest open time, so the evening dose is still asked for', () => {
  const it = item({ schedule: { times: ['09:00', '20:00'] } })
  assert.deepEqual(day(it, { [key(it, '0800')]: row('done') }), [['0800', 'done'], ['2000', null]])
  // 9:00 is answered itself: the old dose covers the evening, two doses a day are had.
  assert.deepEqual(day(it, { [key(it, '0800')]: row('done'), [key(it, '0900')]: row('done') }), [['0800', 'done'], ['0900', 'done']])
})

test('a skipped dose at an old time is listed but does not cover the new time', () => {
  const it = item({ schedule: { times: ['09:00'] } })
  assert.deepEqual(day(it, { [key(it, '0800')]: row('skipped') }), [['0800', 'skipped'], ['0900', null]])
})

test('a dose noted as it happened covers nothing', () => {
  const it = item({ schedule: { times: ['09:00'] } })
  assert.deepEqual(day(it, { [key(it, '0800')]: row('done', { adhoc: true }) }), [['0900', null]])
})

test('planWindow leaves out the new time a taken dose covers', () => {
  const it = item({ schedule: { times: ['09:00'] } })
  const now = new Date(2026, 11, 1, 8, 30).getTime()
  const status = s.answeredKeys([it], D, { [key(it, '0800')]: row('done') })
  assert.deepEqual(s.planWindow([it], { now, days: 2, status }).map((o) => o.date), ['20261202'])
})
