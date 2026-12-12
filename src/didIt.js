// "Did it": noting a task or medicine when it happens
// (proposals/2026-11-30-pet-profile.md, section 2). Pure.
//
// A tap near an open scheduled time of the same item (within WINDOW_MINUTES
// either side) marks that time, so its reminder does not ring as well.
// Otherwise it is an unscheduled entry keyed by the minute it happened
// (log:{date}:{itemId}:{hhmm}) with `adhoc: true`. Two taps in one minute
// are one entry.

const { occurrencesOnDate, slotOf, timeOfSlot } = require('./schedule')

const WINDOW_MINUTES = 60

const minutesOf = (time) => { const [h, m] = String(time).split(':').map(Number); return h * 60 + m }

// item   the item: row
// date   yyyymmdd (the screen's local date)
// time   'HH:MM' (the screen's local time now)
// logs   { 'log:{date}:{itemId}:{slot}': row } for that date
// Returns { slot, adhoc }.
function decideDid ({ item, date, time, logs = {} }) {
  const now = minutesOf(time)
  let best = null
  for (const o of occurrencesOnDate([item], date)) {
    const log = logs['log:' + date + ':' + item.itemId + ':' + o.slot]
    if (log && log.deleted !== true && log.status) continue // already answered
    const d = Math.abs(minutesOf(o.time) - now)
    if (d <= WINDOW_MINUTES && (!best || d < best.d)) best = { slot: o.slot, d }
  }
  if (best) return { slot: best.slot, adhoc: false }
  return { slot: slotOf(time), adhoc: true }
}

// The unscheduled entries of one date for these items: log rows marked
// `adhoc` (or slot 'x') whose slot is not a scheduled time that day. A row
// left at a time the schedule no longer has is not one: it was an answer to
// a reminder. For today:get.
// Returns occurrence-shaped entries with `adhoc: true`.
function adhocEntries (items, date, logs = {}) {
  const out = []
  for (const item of items || []) {
    const scheduled = new Set(occurrencesOnDate([item], date).map((o) => o.slot))
    const prefix = 'log:' + date + ':' + item.itemId + ':'
    for (const [key, row] of Object.entries(logs)) {
      if (!key.startsWith(prefix) || !row || row.deleted === true || !row.status) continue
      const slot = key.slice(prefix.length)
      if (scheduled.has(slot) || !(row.adhoc === true || slot === 'x')) continue
      const time = slot === 'x' ? timeFromAt(row.at) : timeOfSlot(slot)
      const e = { itemId: item.itemId, type: item.type, name: item.name, detail: item.detail || '', date, time, slot, adhoc: true, status: row.status }
      if (Number.isFinite(row.at)) e.at = row.at
      if (item.schedule?.afterDone) e.fromAfterDone = true
      out.push(e)
    }
  }
  return out
}

function timeFromAt (at) {
  if (!Number.isFinite(at)) return '00:00'
  const d = new Date(at)
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
}

module.exports = { WINDOW_MINUTES, decideDid, adhocEntries }
