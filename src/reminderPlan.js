// Which reminders the phone should have set. Pure, so lib/reminders.ts only
// talks to expo-notifications.
//
//   'occ:{date}:{itemId}:{slot}'  a reminder at its planned time
//   'occ:{date}:all-{care}:{slot}'  the same for several pills of one person at
//                                 one time (src/together.js)
//   'again:' + that               one more ring AGAIN_MINUTES later for a pill
//                                 nobody answered. Any answer cancels it; "Later"
//                                 moves it to AGAIN_MINUTES after the repeat.
//   'later:' + that               the repeat "Later" asked for
//   'keep:open', 'keep:open:1'..  "Open PearCare", once a day for KEEP_OPEN_DAYS
//                                 days after the last reminder that is set

const { ymdOf, hhmmOf, addDays, localInstant, occurrencesOnDate, planWindow, isAfterDone } = require('./schedule')
const { pillsAt, openPillsAt, joinPills } = require('./together')

const AGAIN_MINUTES = 30
const AGAIN_MS = AGAIN_MINUTES * 60 * 1000
const KEEP_OPEN_DAYS = 7
const KEEP_OPEN_ID = 'keep:open'
// Days that always come first when there is not room for everything.
const BASE_DAYS = 3
const DAY_MS = 86400000

// The reminders to have set now, soonest first.
//   opts  now, days, status, lastDone and zones as for planWindow; limit, the most in all
// When they do not all fit (iOS keeps 64 per app): the first BASE_DAYS days and
// every repeat-after-done item, then their second rings, then the days after.
// Returns { occ: [occurrence], again: [{ id, at, o }] }, pills at the same time joined.
function planReminders (items, { now = Date.now(), days, status, lastDone, zones, limit }) {
  const all = Number.MAX_SAFE_INTEGER
  const window = joinPills(planWindow(items, { now, days, status, lastDone, zones, limit: all }), items)
  // Rang less than AGAIN_MINUTES ago and still open: its second ring is ahead.
  const recent = joinPills(planWindow(items, { now: now - AGAIN_MS, days: 2, status, lastDone, zones, limit: all }).filter((o) => o.at <= now), items)
  const baseEnd = localInstant(addDays(ymdOf(now), BASE_DAYS), '00:00')
  const first = window.filter((o) => o.afterDoneMs > 0).concat(window.filter((o) => !o.afterDoneMs && o.at < baseEnd))
  const rest = window.filter((o) => !o.afterDoneMs && o.at >= baseEnd)
  const againFor = (list) => list.filter((o) => o.type === 'pill').map((o) => ({ id: 'again:' + o.id, at: o.at + AGAIN_MS, o })).sort((a, b) => a.at - b.at)
  let room = Math.max(0, limit)
  const take = (list) => { const out = list.slice(0, room); room -= out.length; return out }
  const byAt = (a, b) => a.at - b.at
  const occ = take(first)
  const again = take(againFor(recent.concat(occ)))
  const later = take(rest)
  return { occ: occ.concat(later).sort(byAt), again: again.concat(take(againFor(later))) }
}

// When the "Open PearCare" notices ring: a minute after the last planned
// reminder, then at that clock time each day. A repeat-after-done item can be
// due long after the daily ones run out, so it counts only when it is alone.
function keepOpenTimes (occ) {
  if (!occ.length) return []
  const fixed = occ.filter((o) => !o.afterDoneMs)
  const last = (fixed.length ? fixed : occ).reduce((a, b) => (b.at > a.at ? b : a)).at
  const out = []
  for (let i = 0; i < KEEP_OPEN_DAYS; i++) {
    out.push({ id: i ? KEEP_OPEN_ID + ':' + i : KEEP_OPEN_ID, at: localInstant(addDays(ymdOf(last), i), hhmmOf(last)) + 60 * 1000 })
  }
  return out
}

// 'occ:', 'again:' and 'later:' ids -> { kind, occId, date, itemId, slot }, with
// `care` instead of `itemId` for pills together, else null.
function parseReminderId (id) {
  const m = /^(?:(again|later):)?(occ:(\d{8}):(?:([0-9a-f]+)|all-([0-9A-Za-z]*)):(\d{4}|x))$/.exec(String(id))
  if (!m) return null
  return { kind: m[1] || 'occ', occId: m[2], date: m[3], ...(m[4] ? { itemId: m[4] } : { care: m[5] }), slot: m[6] }
}

// What to do with a reminder the phone already has.
//   at        the moment its dose is planned for (data.at)
//   answered  (occId) => boolean
//   stale     (occId, itemId) => boolean, an earlier turn of a repeat-after-done item
// Returns 'window' (still ahead: planReminders decides), 'keep' or 'cancel'.
// A dose that is due but unanswered is kept for a day: on Android an alarm can
// ring late, and its second ring or "Later" is still to come.
function pendingState (id, at, { now, items, answered, stale }) {
  const k = parseReminderId(id)
  if (!k) return 'cancel'
  if (!k.itemId) {
    if (!openPillsAt(items, k, answered).length) return 'cancel'
    if (k.kind === 'later') return 'keep'
    if (at > now) return 'window'
    return at > now - DAY_MS && pillsAt(items, k).length > 1 ? 'keep' : 'cancel'
  }
  const item = (items || []).find((i) => i && i.itemId === k.itemId && i.deleted !== true && i.active !== false)
  if (!item || answered(k.occId) || stale(k.occId, k.itemId)) return 'cancel'
  if (k.kind === 'later') return 'keep'
  if (at > now) return 'window'
  if (!(at > now - DAY_MS)) return 'cancel'
  // It rings with the others at its time from now on.
  if (k.kind === 'again' && !isAfterDone(item) && pillsAt(items, { ...k, care: item.care }).length > 1) return 'cancel'
  return isAfterDone(item) || occurrencesOnDate([item], k.date).some((o) => o.slot === k.slot) ? 'keep' : 'cancel'
}

module.exports = { planReminders, keepOpenTimes, parseReminderId, pendingState, AGAIN_MS, KEEP_OPEN_DAYS, KEEP_OPEN_ID }
