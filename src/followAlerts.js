// The viewer's side of "Can see": what a followed person's card says and which
// local notifications the viewer's phone schedules (proposals/2026-11-29-sharing-
// slice.md, "Viewer alerts"). Pure, so the shell (lib/followAlerts.ts) and the UI
// share it and it is tested without expo.
//
// An alert is only ever "no sign yet": the viewer's copy may be out of date when
// the owner's phone has not synced, so nothing here ever says "missed".

const { ymdOf, addDays, timeOfSlot, localInstant } = require('./schedule')

const DEFAULT_GRACE_MINUTES = 120
const MAX_ALERTS = 16
const ID_PREFIX = 'see:'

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
// plans rarely change, and the alert only says there is no sign yet.
function pillsFor (f, date, today) {
  if (date === today && f.today) return f.today.filter((e) => e.type === 'pill')
  const base = f.latest?.entries || []
  return base.filter((e) => e.type === 'pill').map((e) => ({ label: e.label, type: e.type, slot: e.slot, status: 'open' }))
}

// The alerts the viewer's phone should have pending now.
//   follows       the reply to follow:list
//   now           ms
//   timeWords, dateWords  as for lastUpdateWords
// Returns [{ id, at, title, body, shareId }], soonest first, at most `limit`.
function planFollowAlerts (follows, { now = Date.now(), timeWords, dateWords, limit = MAX_ALERTS } = {}) {
  const today = ymdOf(now)
  const out = []
  for (const f of follows || []) {
    if (!f || f.revoked || !f.alerts || f.alerts.pills !== true) continue
    const grace = Number.isInteger(f.alerts.graceMinutes) ? f.alerts.graceMinutes : DEFAULT_GRACE_MINUTES
    const name = (f.ownerName || '').trim() || 'they'
    const last = lastUpdateWords(f.lastUpdate, { now, timeWords, dateWords })
    for (const date of [today, addDays(today, 1)]) {
      let n = 0
      for (const e of pillsFor(f, date, today)) {
        if (e.status !== 'open' || !/^\d{4}$/.test(e.slot)) continue
        const at = localInstant(date, timeOfSlot(e.slot)) + grace * 60 * 1000
        if (at <= now) continue
        out.push({
          id: ID_PREFIX + f.shareId + ':' + date + ':' + e.slot + ':' + (n++),
          at,
          shareId: f.shareId,
          title: (f.ownerName || '').trim() || 'PearCare',
          body: 'No sign yet that ' + name + ' marked their ' + inSentence(e.label) + '. ' +
            (last ? 'Last update from their phone: ' + last + '.' : 'No update from their phone yet.'),
        })
      }
    }
  }
  out.sort((a, b) => a.at - b.at)
  return out.slice(0, limit)
}

module.exports = { planFollowAlerts, lastUpdateWords, entryState, inSentence, DEFAULT_GRACE_MINUTES, MAX_ALERTS, ID_PREFIX }
