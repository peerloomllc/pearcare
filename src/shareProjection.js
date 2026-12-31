// What a viewer sees for one day (wire protocol sections 4 "View base" and 6).
// Pure: care plan items plus that day's log rows in, the entries of one
// day:{yyyymmdd} row out. Owner devices write the result into each view base.
//
// Scopes:
//   pills        one entry per pill TIME ("Morning pills"), never a pill name
//   pills-named  one entry per pill, with its name
//   daily        pills (named only when the owner chose `names`) plus movement
//                and eating check-ins
//
// Nothing else ever leaves the care base: no detail notes, no plan (times come
// only as the slot of something due today), no weight or height, no 'check'
// items. Each entry has exactly { label, type, slot, status } plus `at` (when
// it was marked) once it is marked.

const { dayOccurrences, isAfterDone, afterDoneOccurrence } = require('./schedule')
const { adhocEntries } = require('./didIt')

const SCOPES = ['pills', 'pills-named', 'daily']

// Plain part-of-day words for a slot, used when pill names are hidden.
function partOfDay (slot) {
  const h = Number(String(slot).slice(0, 2))
  if (h < 12) return 'Morning'
  if (h < 17) return 'Afternoon'
  if (h < 21) return 'Evening'
  return 'Night'
}

const GENERIC = { move: 'Movement', eat: 'Eating' }

function statusOf (log) {
  if (!log || log.deleted === true) return 'open'
  return log.status === 'done' || log.status === 'skipped' ? log.status : 'open'
}

function entry (label, type, slot, status, at) {
  const e = { label: String(label).slice(0, 120), type, slot, status }
  if (status !== 'open' && Number.isFinite(at)) e.at = at
  return e
}

// items  the care plan (item: rows; deleted and inactive ones are skipped)
// logs   { 'log:{date}:{itemId}:{slot}': logRow } for that date
// date   yyyymmdd
// scope  one of SCOPES
// names  for 'daily' only: show pill and check-in names
// lastDone { [itemId]: { at } | ms } latest completion for afterDone items
// tz     timezone offset (Date#getTimezoneOffset) when called from Bare
function projectDay ({ items, logs = {}, date, scope, names = false, lastDone = {}, tz } = {}) {
  if (!SCOPES.includes(scope)) throw new Error('unknown scope')
  const showNames = scope === 'pills-named' || (scope === 'daily' && names === true)
  const types = scope === 'daily' ? ['pill', 'move', 'eat'] : ['pill']
  const scoped = (items || []).filter((i) => i && !i.deleted && i.active !== false && types.includes(i.type))
  const occ = dayOccurrences(scoped, date, logs)
  const logFor = (o) => logs['log:' + date + ':' + o.itemId + ':' + o.slot]

  const out = []
  const groups = new Map() // slot -> [log or undefined] for unnamed pills
  const addEntry = (o, log) => {
    if (o.type === 'pill' && !showNames) {
      if (!groups.has(o.slot)) groups.set(o.slot, [])
      groups.get(o.slot).push(log)
      return
    }
    const label = showNames ? o.name : GENERIC[o.type]
    out.push(entry(label, o.type, o.slot, statusOf(log), log?.at))
  }
  for (const o of occ) addEntry(o, o.log)

  // afterDone pills: today's completions plus the open deadline if it falls on date.
  const rollingPills = scoped.filter((i) => i.type === 'pill' && isAfterDone(i))
  for (const o of adhocEntries(rollingPills, date, logs)) {
    if (!/^\d{4}$/.test(o.slot)) continue
    addEntry(o, logFor(o))
  }
  for (const item of rollingPills) {
    const last = lastDone[item.itemId]
    const lastAt = typeof last === 'number' ? last : last?.at
    const o = afterDoneOccurrence(item, { lastDoneAt: lastAt, tz, fallbackDate: date })
    if (o && o.dueAt != null && o.date === date && /^\d{4}$/.test(o.slot)) {
      addEntry(o, undefined)
    }
  }
  for (const [slot, list] of groups) {
    const sts = list.map(statusOf)
    // Not yet if any pill at that time is unmarked; skipped only if all were.
    const status = sts.includes('open') ? 'open' : sts.every((s) => s === 'skipped') ? 'skipped' : 'done'
    const ats = list.map((l) => l?.at).filter(Number.isFinite)
    const e = entry(partOfDay(slot) + ' pills', 'pill', slot, status, ats.length ? Math.max(...ats) : undefined)
    // Several pills at one time: how many there are and how many are taken, so
    // a partly taken time reads "1 of 2 taken" instead of a plain "Not yet".
    if (list.length > 1) { e.of = list.length; e.taken = sts.filter((x) => x === 'done').length }
    out.push(e)
  }
  const typeOrder = { pill: 0, move: 1, eat: 2 }
  out.sort((a, b) => (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : (typeOrder[a.type] - typeOrder[b.type]) || a.label.localeCompare(b.label)))
  return out
}

// Same entries? Used so a refresh writes a day: row only when something changed.
const sameEntries = (a, b) => JSON.stringify(a || []) === JSON.stringify(b || [])

// The tasks:{date} row of a whole-day share: tasks at set times, afterDone
// tasks due on date and every task or medicine noted as it happened (src/didIt.js).
// Labels follow the share's `names` choice. Pure.
function projectTasks ({ items, logs = {}, date, names = false, lastDone = {}, tz } = {}) {
  const live = (items || []).filter((i) => i && !i.deleted && i.active !== false)
  const label = (o) => (names ? o.name : o.type === 'pill' ? 'Medicine' : 'Task')
  const out = []
  for (const o of dayOccurrences(live.filter((i) => i.type === 'check'), date, logs)) {
    out.push(entry(label(o), 'check', o.slot, statusOf(o.log), o.log?.at))
  }
  for (const item of live.filter((i) => i.type === 'check' && isAfterDone(i))) {
    const last = lastDone[item.itemId]
    const lastAt = typeof last === 'number' ? last : last?.at
    const o = afterDoneOccurrence(item, { lastDoneAt: lastAt, tz, fallbackDate: date })
    if (o && o.dueAt != null && o.date === date && /^\d{4}$/.test(o.slot)) {
      out.push(entry(label(o), 'check', o.slot, 'open', undefined))
    }
  }
  for (const o of adhocEntries(live.filter((i) => i.type === 'check' || i.type === 'pill'), date, logs)) {
    const log = logs['log:' + date + ':' + o.itemId + ':' + o.slot]
    const e = entry(label(o), o.type, o.slot, o.status, log?.at)
    e.adhoc = true
    out.push(e)
  }
  return out.sort((a, b) => (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0))
}

// The weekdays (1 is Monday) on which a share has nothing planned, so the viewer can
// tell such a day from no news. Empty when there is none, or when something repeats
// after it is done and so has no fixed days.
function freeDays (items, scope) {
  const shared = (items || []).filter((i) => i && !i.deleted && i.active !== false && (scope === 'daily' || i.type === 'pill'))
  const planned = shared.filter((i) => i.schedule?.times?.length)
  if (!planned.length || shared.some(isAfterDone)) return []
  return [1, 2, 3, 4, 5, 6, 7].filter((d) => planned.every((i) => i.schedule.days?.length && !i.schedule.days.includes(d)))
}

module.exports = { freeDays, projectDay, sameEntries, partOfDay, SCOPES, projectTasks }
