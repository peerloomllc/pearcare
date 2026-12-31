// The viewer's side of "Can see": what a followed person's card says and which
// local notifications the viewer's phone schedules (proposals/2026-11-29-sharing-
// slice.md, "Viewer alerts"). Pure, so the shell (lib/followAlerts.ts) and the UI
// share it and it is tested without expo.
//
// An alert is only ever "no sign yet": the viewer's copy may be out of date when
// the owner's phone has not synced, so nothing here ever says "missed".

const { ymdOf, addDays, timeOfSlot, weekdayOf } = require('./schedule')
const { clockIn, instantIn } = require('./zone')

const DEFAULT_GRACE_MINUTES = 120
const MAX_ALERTS = 16
const ID_PREFIX = 'see:'
// Per-pill alerts cover today and tomorrow. This phone gets no news while
// PearCare stays closed, so after that it cannot know what was taken: one
// "please check" a day follows, up to and including day CHECK_DAYS.
const PILL_DAYS = 2
const CHECK_DAYS = 14

// "Morning pills" reads "their morning pills" inside a sentence; a pill's own
// name stays as the owner wrote it.
const GENERIC = /^(Morning|Afternoon|Evening|Night) pills$/
const inSentence = (label) => (GENERIC.test(label) ? label[0].toLowerCase() + label.slice(1) : label)

// "9:12 am", "yesterday at 9:12 am" or "on 27 November at 9:12 am".
//   timeWords(ms) and dateWords(ms) come from the caller, which knows the
//   phone's language and timezone.
function lastUpdateWords (ms, { now = Date.now(), timeWords, dateWords }) {
  if (!Number.isFinite(ms) || ms <= 0) return null
  const day = ymdOf(ms)
  const today = ymdOf(now)
  if (day === today) return timeWords(ms)
  if (day === addDays(today, -1)) return 'yesterday at ' + timeWords(ms)
  return 'on ' + dateWords(ms) + ' at ' + timeWords(ms)
}

// One line of a followed person's card: "Taken at 8:05", "Not yet", "Skipped".
function entryState (e, timeWords) {
  if (e.status === 'done') return (e.type === 'pill' ? 'Taken' : 'Done') + (Number.isFinite(e.at) ? ' at ' + timeWords(e.at) : '')
  if (e.status === 'skipped') return 'Skipped'
  if (Number.isInteger(e.of) && e.taken > 0) return e.taken + ' of ' + e.of + ' taken'
  return 'Not yet'
}

// The pill entries expected on a date. Today uses today's day: row when the
// owner's phone has written one. Otherwise (today before their phone wrote,
// or tomorrow) the most recent day the viewer has, with every pill "not yet":
// plans rarely change, and the alert only says there is no sign yet. A pill can be
// for certain days of the week, so what differed between those two weekdays a week
// earlier differs now too. Without both of those days it stays the most recent day.
// None on a weekday their phone says is free (`free`).
function pillsFor (f, date, today) {
  if (date === today && (f.today || f.tasks)) return (f.today || []).filter((e) => e.type === 'pill')
  if (f.free?.includes(weekdayOf(date))) return []
  const base = (f.latest?.entries || []).filter((e) => e.type === 'pill').map((e) => ({ label: e.label, type: e.type, slot: e.slot, status: 'open' }))
  const then = f.latest && f.days?.[addDays(f.latest.date, -7)]
  const same = f.days?.[addDays(date, -7)]
  if (!then || !same) return base
  const has = (list, e) => list.some((x) => x.label === e.label && x.slot === e.slot)
  const named = (list, e) => list.some((x) => x.label === e.label)
  const added = same.filter((e) => !named(then, e) && !named(base, e)).map((e) => ({ label: e.label, type: 'pill', slot: e.slot, status: 'open' }))
  return base.filter((e) => !has(then, e) || has(same, e)).concat(added)
}

// The times of their pills on the most recent day that had any, earliest first.
function usualSlots (f) {
  const days = Object.keys(f.days || {}).sort().reverse().map((d) => f.days[d])
  const pills = [(f.latest?.entries || []).filter((e) => e.type === 'pill'), ...days].find((list) => list.length) || []
  return pills.map((e) => e.slot).filter((s) => /^\d{4}$/.test(s)).sort()
}

// The alerts the viewer's phone should have pending now.
//   follows       the reply to follow:list; `zone` is the clock their times are in
//   now           ms
//   timeWords, dateWords  as for lastUpdateWords
//   hideNames     name no medicine and no person
// Returns [{ id, at, title, body, shareId }], soonest first, at most `limit`
// per-pill alerts and then the daily checks.
function planFollowAlerts (follows, { now = Date.now(), timeWords, dateWords, hideNames = false, limit = MAX_ALERTS } = {}) {
  const out = []
  if (hideNames) follows = (follows || []).map((f) => f && { ...f, ownerName: '' })
  for (const f of follows || []) {
    if (!f || f.revoked || !f.alerts || f.alerts.pills !== true) continue
    const today = clockIn(f.zone, now).date
    const grace = Number.isInteger(f.alerts.graceMinutes) ? f.alerts.graceMinutes : DEFAULT_GRACE_MINUTES
    const name = (f.ownerName || '').trim() || 'they'
    const last = lastUpdateWords(f.lastUpdate, { now, timeWords, dateWords })
    for (const date of Array.from({ length: PILL_DAYS }, (_, i) => addDays(today, i))) {
      let n = 0
      for (const e of pillsFor(f, date, today)) {
        if (e.status !== 'open' || !/^\d{4}$/.test(e.slot)) continue
        const at = instantIn(f.zone, date, timeOfSlot(e.slot)) + grace * 60 * 1000
        if (at <= now) continue
        out.push({
          id: ID_PREFIX + f.shareId + ':' + date + ':' + e.slot + ':' + (n++),
          at,
          shareId: f.shareId,
          title: (f.ownerName || '').trim() || 'PearCare',
          body: 'No sign yet that ' + name + ' marked their ' + (hideNames ? 'pills' : inSentence(e.label)) + '. ' +
            (last ? 'Last update from their phone: ' + last + '.' : 'No update from their phone yet.'),
        })
      }
    }
  }
  out.sort((a, b) => a.at - b.at)
  return out.slice(0, limit).concat(planChecks(follows, { now, dateWords }))
}

// The daily checks: one a day for everyone followed together, when the first
// alert of that day would come. The last one says that they stop.
function planChecks (follows, { now, dateWords }) {
  const today = ymdOf(now)
  const people = []
  for (const f of follows || []) {
    if (!f || f.revoked || !f.alerts || f.alerts.pills !== true) continue
    const grace = Number.isInteger(f.alerts.graceMinutes) ? f.alerts.graceMinutes : DEFAULT_GRACE_MINUTES
    const theirs = clockIn(f.zone, now).date
    const slots = usualSlots(f)
    if (slots.length) people.push({ name: (f.ownerName || '').trim(), grace, today: theirs, zone: f.zone, slot: slots[0], last: f.lastUpdate, shareId: f.shareId })
  }
  if (!people.length) return []
  const one = people.length === 1 ? people[0] : null
  const names = people.map((p) => p.name || 'someone')
  const news = !one
    ? people.every((p) => !p.name) ? 'No news lately from the people you follow.' : 'No news lately from ' + names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] + '.'
    : Number.isFinite(one.last) && one.last > 0
      ? 'No news from ' + (one.name ? one.name + "'s" : 'their') + ' phone since ' + dateWords(one.last) + '.'
      : 'No news from ' + (one.name ? one.name + "'s" : 'their') + ' phone yet.'
  const out = []
  for (let i = PILL_DAYS; i < CHECK_DAYS; i++) {
    const date = addDays(today, i)
    out.push({
      id: ID_PREFIX + 'check:' + date,
      at: Math.min(...people.map((p) => instantIn(p.zone, addDays(p.today, i), timeOfSlot(p.slot)) + p.grace * 60 * 1000)),
      shareId: people[0].shareId,
      title: (one && one.name) || 'PearCare',
      body: news + ' Open PearCare to check their pills.' + (i === CHECK_DAYS - 1 ? ' This is the last alert until you do.' : ''),
    })
  }
  return out
}

module.exports = { planFollowAlerts, lastUpdateWords, entryState, inSentence, DEFAULT_GRACE_MINUTES, MAX_ALERTS, ID_PREFIX, CHECK_DAYS }
