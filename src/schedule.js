// Turns the care plan into reminder occurrences. Pure, no Autobase and no expo.
//
// Two halves, on purpose:
//   - Calendar-date logic (occurrencesOnDate, addDays, weekdayOf) works on
//     yyyymmdd strings with UTC arithmetic only, so it gives the same answer in
//     the worklet whatever timezone the Bare runtime thinks it is in. The worklet
//     uses it for the "Today" screen, with the date the screen asked for.
//   - localInstant / planWindow turn a date and a wall-clock time into a moment
//     in the phone's local time. Only the RN shell calls these (Hermes knows the
//     phone's timezone), to schedule one-shot notifications. new Date(y, m, d,
//     h, min) handles daylight saving: on a spring-forward day a time inside the
//     skipped hour moves forward by an hour, and on a fall-back day the first of
//     the two repeated hours is used.
//
// A schedule is { times: ['08:00', '20:00'], days?: [1..7] } in the profile's
// local time, days being ISO weekdays (1 = Monday). An occurrence's slot is its
// time without the colon ('0800'), which is how log rows are keyed. A profile
// whose person lives in another time zone than this phone has a `zone`
// (src/zone.js); its dates and times are that zone's.

const { clockIn, instantIn } = require('./zone')

const MS_DAY = 86400000
const AFTER_DONE_MS = { minutes: 60 * 1000, hours: 60 * 60 * 1000, days: MS_DAY, weeks: 7 * MS_DAY }

const pad2 = (n) => String(n).padStart(2, '0')

// The local calendar date of a Date (or ms) as yyyymmdd.
function ymdOf (d) {
  const x = d instanceof Date ? d : new Date(d)
  return String(x.getFullYear()) + pad2(x.getMonth() + 1) + pad2(x.getDate())
}

// The local HH:MM of a Date (or ms).
function hhmmOf (d) {
  const x = d instanceof Date ? d : new Date(d)
  return pad2(x.getHours()) + ':' + pad2(x.getMinutes())
}

// Calendar date and HH:MM of a Unix ms timestamp. When tzOffsetMinutes
// (Date#getTimezoneOffset) is supplied, compute in that fixed offset so the
// Bare worklet agrees with the phone's timezone; otherwise use local time.
function ymdAndTimeInTz (ms, tzOffsetMinutes) {
  if (Number.isFinite(tzOffsetMinutes)) {
    const x = new Date(ms - tzOffsetMinutes * 60000)
    return {
      date: String(x.getUTCFullYear()) + pad2(x.getUTCMonth() + 1) + pad2(x.getUTCDate()),
      time: pad2(x.getUTCHours()) + ':' + pad2(x.getUTCMinutes()),
    }
  }
  const x = new Date(ms)
  return { date: ymdOf(x), time: hhmmOf(x) }
}

function afterDoneMs (a) {
  if (!a || typeof a !== 'object') return null
  const unitMs = AFTER_DONE_MS[a.unit]
  if (!unitMs || !Number.isInteger(a.value) || a.value < 1) return null
  return a.value * unitMs
}

function isAfterDone (item) {
  if (!item || item.deleted === true || item.active === false) return false
  return afterDoneMs(item.schedule?.afterDone) > 0
}

// Next deadline (Unix ms) for an afterDone item: latest completion + interval,
// else firstAt if set, else null (ready now with no deadline).
function afterDoneDueAt (item, lastDoneAt) {
  const ms = afterDoneMs(item?.schedule?.afterDone)
  if (!ms) return null
  if (Number.isFinite(lastDoneAt) && lastDoneAt > 0) return lastDoneAt + ms
  const first = item.schedule.afterDone.firstAt
  if (Number.isFinite(first) && first > 0) return first
  return null
}

// Open occurrence for one active afterDone item, for Today and projections.
function afterDoneOccurrence (item, { lastDoneAt = null, tz, fallbackDate } = {}) {
  if (!isAfterDone(item)) return null
  const ms = afterDoneMs(item.schedule.afterDone)
  const last = Number.isFinite(lastDoneAt) && lastDoneAt > 0 ? lastDoneAt : null
  const dueAt = afterDoneDueAt(item, last)
  let date = fallbackDate || ymdAndTimeInTz(Date.now(), tz).date
  let time = ''
  let slot = 'x'
  if (dueAt != null) {
    const dt = ymdAndTimeInTz(dueAt, tz)
    date = dt.date
    time = dt.time
    slot = slotOf(time)
  }
  const o = {
    itemId: item.itemId,
    type: item.type,
    name: item.name,
    detail: item.detail || '',
    date,
    time,
    slot,
    afterDone: item.schedule.afterDone,
    afterDoneMs: ms,
    dueAt,
    lastDoneAt: last,
    status: null,
  }
  if (Array.isArray(item.moves) && item.moves.length) o.moves = item.moves
  if (typeof item.care === 'string' && item.care) o.care = item.care
  return o
}

function parseYmd (ymd) {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(String(ymd))
  if (!m) return null
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) }
}

function addDays (ymd, n) {
  const p = parseYmd(ymd)
  if (!p) throw new Error('bad date ' + ymd)
  const t = Date.UTC(p.y, p.m - 1, p.d) + n * MS_DAY
  const x = new Date(t)
  return String(x.getUTCFullYear()) + pad2(x.getUTCMonth() + 1) + pad2(x.getUTCDate())
}

// ISO weekday, 1 = Monday ... 7 = Sunday.
function weekdayOf (ymd) {
  const p = parseYmd(ymd)
  const wd = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()
  return wd === 0 ? 7 : wd
}

const slotOf = (time) => String(time).replace(':', '')
const timeOfSlot = (slot) => slot.slice(0, 2) + ':' + slot.slice(2)
const slotMinutes = (slot) => Number(slot.slice(0, 2)) * 60 + Number(slot.slice(2))
const byTime = (a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : String(a.name).localeCompare(String(b.name)))

function isDue (item, ymd) {
  if (!item || item.deleted === true || item.active === false) return false
  const s = item.schedule
  if (!s || !Array.isArray(s.times) || !s.times.length) return false
  if (Array.isArray(s.days) && s.days.length && !s.days.includes(weekdayOf(ymd))) return false
  if (s.start && ymd < String(s.start)) return false
  if (s.end && ymd > String(s.end)) return false
  return true
}

// Every occurrence of the plan on one calendar date, sorted by time.
function occurrencesOnDate (items, ymd) {
  const out = []
  for (const item of items || []) {
    if (!isDue(item, ymd)) continue
    const seen = new Set()
    for (const time of item.schedule.times) {
      if (seen.has(time)) continue
      seen.add(time)
      const o = { itemId: item.itemId, type: item.type, name: item.name, detail: item.detail || '', date: ymd, time, slot: slotOf(time) }
      if (Array.isArray(item.moves) && item.moves.length) o.moves = item.moves
      // Which profile it belongs to, when the plan holds several (plan:get).
      if (typeof item.care === 'string' && item.care) o.care = item.care
      out.push(o)
    }
  }
  return out.sort(byTime)
}

// Since when an item has the times it has now. `since` is written when they
// change; versions before 2026-12-29 leave it out, and then the last change of
// any kind is the earliest that is certain.
const plannedSince = (item) => [item.since, item.updatedAt].find((x) => Number.isFinite(x) && x > 0) || 0

// Nobody answered: a pill or task an hour or more past its time.
//   due  the moment of its time
const LATE_MS = 60 * 60 * 1000
const isLate = (o, due, now) => !o.status && !o.afterDone && (o.type === 'pill' || o.type === 'check') && due + LATE_MS <= now && due >= (o.since || 0)

// The planned part of one day with its answers, as Today lists it.
//   logs  { 'log:{date}:{itemId}:{slot}': row } for that date
// An answer belongs to its planned time. When the times changed after a dose was
// taken, its row sits at a time the plan no longer has. That dose stays listed at
// its old time and counts for the nearest open new time, which is left out, so
// the same dose is not asked for twice. A skipped one is listed too but counts
// for nothing. Entries noted as they happen (`adhoc`) are not answers to a
// planned time: src/didIt.js lists those.
// Returns occurrences with `status` (null when open) and `log` (their row). A
// planned one has `since`: from when these times are known to be the plan, so a
// time that had passed when they were set does not count as missed (isLate).
function dayOccurrences (items, ymd, logs = {}) {
  const out = []
  for (const item of items || []) {
    if (!item || item.deleted === true || item.active === false) continue
    const prefix = 'log:' + ymd + ':' + item.itemId + ':'
    const planned = occurrencesOnDate([item], ymd).map((o) => {
      const row = logs[prefix + o.slot]
      const known = plannedSince(item)
      if (known) o.since = known
      return row && row.deleted !== true && row.status ? { ...o, status: row.status, log: row } : { ...o, status: null }
    })
    const slots = new Set(planned.map((o) => o.slot))
    const moved = Object.keys(logs).filter((k) => k.startsWith(prefix)).sort()
      .map((k) => ({ slot: k.slice(prefix.length), row: logs[k] }))
      .filter(({ slot, row }) => /^\d{4}$/.test(slot) && !slots.has(slot) && row && row.deleted !== true && row.status && row.adhoc !== true)
    const covered = new Set()
    for (const { slot, row } of moved) {
      if (row.status === 'done') {
        const near = planned.filter((o) => !o.status && !covered.has(o.slot))
          .sort((a, b) => Math.abs(slotMinutes(a.slot) - slotMinutes(slot)) - Math.abs(slotMinutes(b.slot) - slotMinutes(slot)))[0]
        if (near) covered.add(near.slot)
      }
      const o = { itemId: item.itemId, type: item.type, name: item.name, detail: item.detail || '', date: ymd, time: timeOfSlot(slot), slot, status: row.status, log: row }
      if (Array.isArray(item.moves) && item.moves.length) o.moves = item.moves
      if (typeof item.care === 'string' && item.care) o.care = item.care
      out.push(o)
    }
    out.push(...planned.filter((o) => !covered.has(o.slot)))
  }
  return out.sort(byTime)
}

// The planned times of one day that need no reminder: answered, or covered by a
// dose taken at a time the plan no longer has. As log keys, for plan:get.
function answeredKeys (items, ymd, logs = {}) {
  const out = {}
  for (const item of items || []) {
    const open = new Set(dayOccurrences([item], ymd, logs).filter((o) => !o.status).map((o) => o.slot))
    for (const o of occurrencesOnDate([item], ymd)) {
      if (open.has(o.slot)) continue
      const key = 'log:' + ymd + ':' + o.itemId + ':' + o.slot
      out[key] = logs[key]?.status || 'done'
    }
  }
  return out
}

// The moment (ms) a wall-clock time on a date happens in the phone's timezone.
const localInstant = (ymd, time) => instantIn(null, ymd, time)

// The occurrence id used as the notification identifier, so a reminder can be
// cancelled by the occurrence it belongs to.
const occurrenceId = (o) => 'occ:' + o.date + ':' + o.itemId + ':' + o.slot

// The upcoming occurrences to hand to the OS scheduler.
//   items     the care plan
//   opts.now      ms, default Date.now()
//   opts.days     how many calendar days to look at, starting today (default 3)
//   opts.limit    the most to return (default 60; iOS keeps only 64 pending);
//                 0 returns none
//   opts.status   { [logKey]: 'done'|'skipped' } occurrences already answered
//   opts.lastDone { [itemId]: ms } latest completion timestamp for afterDone items
//   opts.zones    { [care]: zone } profiles with a clock of their own; their
//                 occurrences carry `zone`
// Returns [{ ...occurrence, at, id }] sorted by time, all strictly after now.
function planWindow (items, opts = {}) {
  const now = typeof opts.now === 'number' ? opts.now : Date.now()
  const days = opts.days > 0 ? opts.days : 3
  const limit = Number.isInteger(opts.limit) && opts.limit >= 0 ? opts.limit : 60
  const status = opts.status || {}
  const lastDone = opts.lastDone || {}
  const zoneOf = (item) => (opts.zones && item && opts.zones[item.care]) || null
  const fixed = []
  for (const zone of new Set((items || []).map(zoneOf))) {
    const own = items.filter((item) => zoneOf(item) === zone)
    const today = clockIn(zone, now).date
    for (let i = 0; i < days; i++) {
      const ymd = addDays(today, i)
      for (const o of occurrencesOnDate(own, ymd)) {
        const at = instantIn(zone, ymd, o.time)
        if (at <= now) continue
        if (status['log:' + o.date + ':' + o.itemId + ':' + o.slot]) continue
        if (zone) o.zone = zone
        fixed.push({ ...o, at, id: occurrenceId(o) })
      }
    }
  }
  const rolling = []
  for (const item of items || []) {
    if (!isAfterDone(item)) continue
    const last = Number.isFinite(item.lastDoneAt) ? item.lastDoneAt : lastDone[item.itemId]
    const dueAt = afterDoneDueAt(item, last)
    if (dueAt == null || dueAt <= now) continue
    const zone = zoneOf(item)
    const { date, time } = clockIn(zone, dueAt)
    const slot = slotOf(time)
    const o = {
      itemId: item.itemId,
      type: item.type,
      name: item.name,
      detail: item.detail || '',
      date,
      time,
      slot,
      at: dueAt,
      afterDoneMs: afterDoneMs(item.schedule.afterDone),
    }
    if (Array.isArray(item.moves) && item.moves.length) o.moves = item.moves
    if (typeof item.care === 'string' && item.care) o.care = item.care
    if (zone) o.zone = zone
    o.id = occurrenceId(o)
    rolling.push(o)
  }
  fixed.sort((a, b) => a.at - b.at)
  rolling.sort((a, b) => a.at - b.at)
  // Keep every active afterDone reminder (up to limit) so multi-day or weekly
  // intervals are not crowded out by fixed-time reminders on iOS's 64-item cap.
  const keepRolling = rolling.slice(0, limit)
  const keepFixed = fixed.slice(0, Math.max(0, limit - keepRolling.length))
  return keepFixed.concat(keepRolling).sort((a, b) => a.at - b.at)
}

module.exports = {
  ymdOf,
  hhmmOf,
  ymdAndTimeInTz,
  addDays,
  weekdayOf,
  slotOf,
  timeOfSlot,
  occurrencesOnDate,
  dayOccurrences,
  plannedSince,
  isLate,
  answeredKeys,
  localInstant,
  occurrenceId,
  planWindow,
  isDue,
  AFTER_DONE_MS,
  afterDoneMs,
  isAfterDone,
  afterDoneDueAt,
  afterDoneOccurrence,
}
