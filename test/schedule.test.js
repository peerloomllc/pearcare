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
