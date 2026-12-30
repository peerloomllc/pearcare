const test = require('node:test')
const assert = require('node:assert/strict')
const { planFollowAlerts: planAll, lastUpdateWords, entryState, inSentence } = require('../src/followAlerts')
const { localInstant, ymdOf, addDays, weekdayOf } = require('../src/schedule')

const pad = (n) => String(n).padStart(2, '0')
const timeWords = (ms) => { const d = new Date(ms); return d.getHours() + ':' + pad(d.getMinutes()) }
const dateWords = (ms) => { const d = new Date(ms); return d.getDate() + '/' + (d.getMonth() + 1) }
const at = (ymd, hhmm) => localInstant(ymd, hhmm)
const TODAY = '20261129'
const NOW = at(TODAY, '09:00')
const opts = { now: NOW, timeWords, dateWords }
const isCheck = (a) => a.id.startsWith('see:check:')
const planFollowAlerts = (...args) => planAll(...args).filter((a) => !isCheck(a))
const checks = (...args) => planAll(...args).filter(isCheck)

const follow = (over = {}) => ({
  shareId: 'S1',
  ownerName: 'Rose',
  alerts: { pills: true, graceMinutes: 120 },
  revoked: false,
  lastUpdate: at(TODAY, '08:12'),
  today: [
    { label: 'Morning pills', type: 'pill', slot: '0800', status: 'open' },
    { label: 'Evening pills', type: 'pill', slot: '2000', status: 'open' },
    { label: 'Movement', type: 'move', slot: '1000', status: 'open' },
  ],
  latest: null,
  ...over,
})

test('an alert per open pill at its time plus the grace, worded without "missed"', () => {
  const out = planFollowAlerts([follow()], opts)
  const today = out.filter((a) => a.id.includes(':' + TODAY + ':'))
  assert.deepEqual(today.map((a) => a.at), [at(TODAY, '10:00'), at(TODAY, '22:00')])
  assert.equal(today[0].id, 'see:S1:' + TODAY + ':0800:0')
  assert.equal(today[0].title, 'Rose')
  assert.equal(today[0].body, 'No sign yet that Rose marked their morning pills. Last update from their phone: 8:12.')
  for (const a of out) assert.doesNotMatch(a.body, /miss/i)
  // Movement is never an alert.
  assert.ok(out.every((a) => !/movement/i.test(a.body)))
})

test('taken or skipped pills, past times, revoked shares and alerts off schedule nothing', () => {
  const f = follow({ today: [
    { label: 'Morning pills', type: 'pill', slot: '0800', status: 'done', at: 1 },
    { label: 'Evening pills', type: 'pill', slot: '2000', status: 'skipped' },
  ] })
  assert.deepEqual(planFollowAlerts([f], opts).filter((a) => a.id.includes(TODAY)), [])
  // 06:00 + 2 h is already past at 9:00.
  const early = follow({ today: [{ label: 'Morning pills', type: 'pill', slot: '0600', status: 'open' }] })
  assert.deepEqual(planFollowAlerts([early], opts).filter((a) => a.id.includes(TODAY)), [])
  assert.deepEqual(planFollowAlerts([follow({ revoked: true })], opts), [])
  assert.deepEqual(planFollowAlerts([follow({ alerts: null })], opts), [])
  assert.deepEqual(planFollowAlerts([follow({ alerts: { pills: false, graceMinutes: 120 } })], opts), [])
})

test('before their phone writes today, and for tomorrow, the latest day gives the times', () => {
  const yday = addDays(TODAY, -1)
  const f = follow({
    today: null,
    lastUpdate: at(yday, '20:05'),
    latest: { date: yday, entries: [{ label: 'Heart pill', type: 'pill', slot: '1000', status: 'done', at: 5 }] },
  })
  const out = planFollowAlerts([f], opts)
  assert.deepEqual(out.map((a) => a.at), [at(TODAY, '12:00'), at(addDays(TODAY, 1), '12:00')])
  assert.equal(out[0].body, 'No sign yet that Rose marked their Heart pill. Last update from their phone: yesterday at 20:05.')
})

test('the grace comes from share:meta and the list is capped, soonest first', () => {
  const many = follow({ alerts: { pills: true, graceMinutes: 30 }, today: Array.from({ length: 12 }, (_, i) => ({ label: 'P' + i, type: 'pill', slot: pad(10 + i) + '00', status: 'open' })) })
  const out = planFollowAlerts([many], { ...opts, limit: 5 })
  assert.equal(out.length, 5)
  assert.equal(out[0].at, at(TODAY, '10:30'))
  assert.ok(out.every((a, i) => i === 0 || a.at >= out[i - 1].at))
})

test('no name and no update yet still read plainly', () => {
  const out = planFollowAlerts([follow({ ownerName: '', lastUpdate: null })], opts)
  assert.equal(out[0].title, 'PearCare')
  assert.equal(out[0].body, 'No sign yet that they marked their morning pills. No update from their phone yet.')
})

test('card words', () => {
  assert.equal(entryState({ type: 'pill', status: 'done', at: at(TODAY, '08:05') }, timeWords), 'Taken at 8:05')
  assert.equal(entryState({ type: 'move', status: 'done' }, timeWords), 'Done')
  assert.equal(entryState({ type: 'pill', status: 'skipped' }, timeWords), 'Skipped')
  assert.equal(entryState({ type: 'pill', status: 'open' }, timeWords), 'Not yet')
  assert.equal(inSentence('Night pills'), 'night pills')
  assert.equal(inSentence('Heart pill'), 'Heart pill')
  assert.equal(lastUpdateWords(at(TODAY, '07:01'), opts), '7:01')
  assert.equal(lastUpdateWords(at('20261120', '07:01'), opts), 'on 20/11 at 7:01')
  assert.equal(lastUpdateWords(null, opts), null)
  assert.equal(ymdOf(NOW), TODAY)
})

test('entryState: a partly taken time says how many', () => {
  const tw = () => '8:05'
  assert.equal(entryState({ type: 'pill', status: 'open', of: 2, taken: 1 }, tw), '1 of 2 taken')
  assert.equal(entryState({ type: 'pill', status: 'open', of: 2, taken: 0 }, tw), 'Not yet')
  assert.equal(entryState({ type: 'pill', status: 'done', of: 2, taken: 2, at: 1 }, tw), 'Taken at 8:05')
})

test('from the third day one check a day, until day 14', () => {
  const out = checks([follow({ latest: { date: TODAY, entries: follow().today } })], opts)
  assert.equal(out.length, 12)
  assert.equal(out[0].id, 'see:check:' + addDays(TODAY, 2))
  assert.equal(out[0].at, at(addDays(TODAY, 2), '10:00'))
  assert.equal(out[0].title, 'Rose')
  assert.equal(out[0].body, "No news from Rose's phone since 29/11. Open PearCare to check their pills.")
  assert.equal(out[11].at, at(addDays(TODAY, 13), '10:00'))
  assert.match(out[11].body, /This is the last alert until you do\.$/)
  assert.ok(out.slice(0, 11).every((a) => !/last alert/.test(a.body)))
})

test('several people share one check a day; none without alerts or pills', () => {
  const latest = { date: TODAY, entries: follow().today }
  const tom = follow({ shareId: 'S2', ownerName: 'Tom', latest: { date: TODAY, entries: [{ label: 'Night pills', type: 'pill', slot: '0600', status: 'open' }] } })
  const out = checks([follow({ latest }), tom], opts)
  assert.equal(out.length, 12)
  assert.equal(out[0].at, at(addDays(TODAY, 2), '08:00'))
  assert.equal(out[0].title, 'PearCare')
  assert.match(out[0].body, /^No news lately from Rose and Tom\. /)
  assert.deepEqual(checks([follow({ latest, alerts: null }), follow({ latest, revoked: true }), follow({ latest: null })], opts), [])
})

// A pill for certain days: their day rows of the last two weeks as follow:list gives them.
const daily = { label: 'Heart pill', slot: '0900' }
const monday = { label: 'Weekly pill', slot: '0800' }
const twoWeeks = (monPills, otherPills) => Object.fromEntries(Array.from({ length: 14 }, (_, i) => addDays('20261130', -i)).map((d) => [d, weekdayOf(d) === 1 ? monPills : otherPills]))
const names = (out, date) => out.filter((a) => a.id.includes(':' + date + ':')).map((a) => /marked their (.*?)\. /.exec(a.body)[1])
const MON = '20261130'
const TUE = '20261201'
const SUN = '20261129'
const asEntries = (list) => list.map((e) => ({ ...e, type: 'pill', status: 'open' }))
const onDay = (date, pills, days, over = {}) => [[follow({ today: asEntries(pills), latest: { date, entries: asEntries(pills) }, days, ...over })], { ...opts, now: at(date, '07:00') }]

test('a pill for Mondays: expected on Monday, not on Tuesday', () => {
  const days = twoWeeks([monday, daily], [daily])
  const mon = planFollowAlerts(...onDay(MON, [monday, daily], days))
  assert.deepEqual(names(mon, MON), ['Weekly pill', 'Heart pill'])
  assert.deepEqual(names(mon, TUE), ['Heart pill'])
  // Seen from Sunday, with no news since.
  const { [MON]: later, ...upToSunday } = days
  assert.ok(later)
  assert.deepEqual(names(planFollowAlerts(...onDay(SUN, [daily], upToSunday)), MON), ['Weekly pill', 'Heart pill'])
  // Their phone wrote nothing today: yesterday is the latest day.
  const tue = planFollowAlerts(...onDay(TUE, [], days, { today: null, latest: { date: MON, entries: asEntries([monday, daily]) } }))
  assert.deepEqual(names(tue, TUE), ['Heart pill'])
})

test('without the same days a week ago every pill is still expected', () => {
  for (const days of [undefined, {}, { [addDays(MON, -7)]: [monday, daily] }, { [addDays(TUE, -7)]: [daily] }]) {
    assert.deepEqual(names(planFollowAlerts(...onDay(MON, [monday, daily], days)), TUE), ['Weekly pill', 'Heart pill'])
  }
})

test('a daily pill that is new, gone or at another time is expected as it is now', () => {
  const old = twoWeeks([daily], [daily])
  const fresh = { label: 'New pill', slot: '1200' }
  assert.deepEqual(names(planFollowAlerts(...onDay(MON, [daily, fresh], old)), TUE), ['Heart pill', 'New pill'])
  assert.deepEqual(names(planFollowAlerts(...onDay(MON, [fresh], old)), TUE), ['New pill'])
  // Changed from 9:00 to 10:00 a week ago, on the Tuesday.
  const moved = { ...daily, slot: '1000' }
  const days = { ...old, [addDays(TUE, -7)]: [moved] }
  const out = planFollowAlerts(...onDay(MON, [moved], days)).filter((a) => a.id.includes(TUE))
  assert.deepEqual(out.map((a) => a.at), [at(TUE, '12:00')])
})

test('the daily check still comes after a day with no pills', () => {
  const days = twoWeeks([monday], [])
  const out = checks(...onDay(TUE, [], { ...days, [TUE]: [] }))
  assert.equal(out.length, 12)
  assert.equal(out[0].at, at(addDays(TUE, 2), '10:00'))
})

test('no pill is expected on a weekday their phone says is free', () => {
  const weekly = asEntries([monday])
  const free = [2, 3, 4, 5, 6, 7]
  // Tuesday, and nothing from their phone since Monday.
  const f = { today: null, latest: { date: MON, entries: weekly }, days: { [MON]: [monday] }, free }
  const ids = (date, over) => planFollowAlerts(...onDay(date, [], {}, { ...f, ...over })).filter((a) => !a.id.includes('check:')).map((a) => a.id.split(':')[2])
  assert.deepEqual(ids(TUE), [])
  assert.deepEqual(ids(TUE, { free: [] }), [TUE, addDays(TUE, 1)])
  // The Monday after is expected again, from the evening before.
  assert.deepEqual(ids(addDays(MON, 6)), [addDays(MON, 7)])
  // A pill added for today is in today's row, which counts first.
  assert.deepEqual(ids(TUE, { today: weekly }), [TUE])
  // A whole-day share with tasks today and no pill entries: no pills today.
  assert.deepEqual(ids(TUE, { free: [], tasks: [{ label: 'Task', type: 'check', slot: '0900', status: 'open' }] }), [addDays(TUE, 1)])
})
