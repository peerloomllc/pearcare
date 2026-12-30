// Who marked a dose, and when (wire protocol section 4, amended 2026-12-29). Pure.
//
// There is one log: row per dose, so two people marking it meet in that row:
//   at, origBy (or by)     the first mark
//   also: [{ by, at }]     the marks of other people after it
//   undone: [{ by, at }]   marks somebody took back with Undo
// Versions before 2026-12-29 store these fields and do not read them. `by` is
// always the device that signed the row.
//
// Two phones that could not reach each other each write a row that does not
// know the other's mark, and only the later row stays. So a phone remembers the
// marks made on it for two days (src/careMethods.js) and adds one back when the
// row lost it without saying that somebody took it back (markState).

const { isAfterDone, afterDoneMs, occurrencesOnDate, addDays } = require('./schedule')

const MAX_MARKS = 8
const HOUR_MS = 60 * 60 * 1000
const NEAR_MINUTES = 60

const isMark = (m) => !!m && typeof m === 'object' && typeof m.by === 'string' && Number.isFinite(m.at)
const listOf = (v) => (Array.isArray(v) ? v.filter(isMark).slice(0, MAX_MARKS).map((m) => ({ by: m.by, at: m.at })) : [])
const isLive = (row) => !!row && row.deleted !== true && !!row.status
const isDone = (row) => isLive(row) && row.status === 'done'
const byAt = (a, b) => a.at - b.at || (a.by < b.by ? -1 : 1)

// The marks on a row, first one first. A skipped row has one.
function marksOf (row) {
  if (!isLive(row)) return []
  const first = { by: row.origBy || row.by, at: Number.isFinite(row.at) ? row.at : 0 }
  return (row.status === 'done' ? [first, ...listOf(row.also)] : [first]).sort(byAt)
}

// The row fields for these marks, written by device `me` over `row`.
function rowOf (marks, me, row, adhoc = false) {
  const [first, ...rest] = [...marks].sort(byAt)
  const out = { status: 'done', at: first.at, by: me }
  if (first.by !== me) out.origBy = first.by
  if (rest.length) out.also = rest.slice(0, MAX_MARKS)
  if ((row && row.adhoc === true) || adhoc) out.adhoc = true
  const undone = listOf(row && row.undone)
  if (undone.length) out.undone = undone
  return out
}

// A "done" mark made on this phone, over what the row says now. One person
// counts once, on any of their phones, with their earliest time.
//   mark  { by, at, adhoc? }  adhoc: noted as it happened (src/didIt.js)
// Returns the new row, or null when the row says it already.
function addMark (row, mark, personOf) {
  const marks = isDone(row) ? marksOf(row) : []
  const i = marks.findIndex((m) => personOf(m.by) === personOf(mark.by))
  if (i >= 0 && marks[i].at <= mark.at) return null
  const m = { by: mark.by, at: mark.at }
  if (i >= 0) marks[i] = m
  else marks.push(m)
  return rowOf(marks, mark.by, row, mark.adhoc === true)
}

// Undo by device `me`: the person's own mark, or all of them when none is theirs.
function takeBack (row, me, personOf) {
  const marks = marksOf(row)
  const mine = marks.filter((m) => personOf(m.by) === personOf(me))
  const gone = mine.length ? mine : marks
  const left = marks.filter((m) => !gone.includes(m))
  const undone = (isDone(row) ? [...listOf(row.undone), ...gone] : listOf(row && row.undone)).slice(-MAX_MARKS)
  const out = left.length ? rowOf(left, me, row) : { deleted: true, by: me }
  if (undone.length) out.undone = undone
  return out
}

// What became of a mark made on this phone, from the row that is there now.
//   'kept'  the row has it
//   'gone'  somebody took it back
//   'lost'  the row was written by a phone that had not seen it
// Rows of versions before 2026-12-29 (no `after`) do not say: there an Undo or
// Skip counts as meant, and a plain "done" by someone else as not having seen it.
function markState (row, mark, personOf) {
  if (listOf(row.undone).some((m) => m.by === mark.by && m.at === mark.at)) return 'gone'
  if (isDone(row)) return marksOf(row).some((m) => personOf(m.by) === personOf(mark.by) && m.at <= mark.at) ? 'kept' : 'lost'
  return typeof row.after === 'number' ? 'lost' : 'gone'
}

const minutesOf = (slot) => Number(slot.slice(0, 2)) * 60 + Number(slot.slice(2))

// The pills of one day that two people gave: { [log key]: marks }, first mark first.
//   rows  { [log key]: row } of that day and the day before
// Three ways it can happen:
//   - two marks on one dose
//   - noted "just now" within an hour of a planned dose somebody else had given
//   - a repeat-after-done pill given by someone else well before it was due again
function givenTwice (items, date, rows, personOf) {
  const out = {}
  const others = (a, b) => a.some((m) => !b.some((n) => personOf(n.by) === personOf(m.by)))
  for (const item of items || []) {
    if (!item || item.type !== 'pill' || item.deleted === true) continue
    const given = []
    for (const day of [addDays(date, -1), date]) {
      const prefix = 'log:' + day + ':' + item.itemId + ':'
      for (const key of Object.keys(rows)) {
        if (key.startsWith(prefix) && isDone(rows[key])) given.push({ key, day, slot: key.slice(prefix.length), adhoc: rows[key].adhoc === true, marks: marksOf(rows[key]) })
      }
    }
    given.sort((a, b) => a.marks[0].at - b.marks[0].at)
    const planned = new Set(occurrencesOnDate([item], date).map((o) => o.slot))
    const every = isAfterDone(item) ? afterDoneMs(item.schedule.afterDone) : 0
    given.forEach((g, i) => {
      if (g.day !== date) return
      if (g.marks.length > 1) { out[g.key] = g.marks; return }
      let first = null
      if (every) {
        const prev = given[i - 1]
        if (prev && g.marks[0].at - prev.marks[0].at < every - Math.min(HOUR_MS, every / 2)) first = prev
      } else if (g.adhoc && !planned.has(g.slot) && /^\d{4}$/.test(g.slot)) {
        first = given.find((p) => p.day === date && !p.adhoc && /^\d{4}$/.test(p.slot) && Math.abs(minutesOf(p.slot) - minutesOf(g.slot)) <= NEAR_MINUTES)
      }
      if (first && others(g.marks, first.marks)) out[g.key] = [...first.marks, ...g.marks].sort(byAt)
    })
  }
  return out
}

// "Ann at 8:02 AM, you at 8:20 AM." for marks as today:get gives them
// ({ at, me, name }). timeWords(ms) comes from the caller.
function twiceWords (marks, timeWords) {
  const s = marks.map((m) => (m.me ? 'you' : m.name || 'someone') + ' at ' + timeWords(m.at)).join(', ')
  return s.charAt(0).toUpperCase() + s.slice(1) + '.'
}

module.exports = { marksOf, rowOf, addMark, takeBack, markState, givenTwice, twiceWords }
