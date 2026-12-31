// Pills of one person at the same set time are one reminder and one card. Pure.
// Only what rings and what is shown is joined: every pill keeps its own log: row.
//
// Such a reminder has an id of its own, 'occ:{date}:all-{care}:{slot}', and `pills`,
// the occurrences in it. One pill at a time keeps 'occ:{date}:{itemId}:{slot}', and
// so does a repeat-after-done pill.

const { occurrencesOnDate, occurrenceId } = require('./schedule')

const togetherId = (o) => 'occ:' + o.date + ':all-' + (o.care || '') + ':' + o.slot

// The pills planned for one person at one set time, answered or not, by name.
function pillsAt (items, { care, date, slot }) {
  const theirs = (items || []).filter((i) => i && i.type === 'pill' && (i.care || '') === (care || ''))
  return occurrencesOnDate(theirs, date).filter((o) => o.slot === slot)
}

// Of those, the ones nobody answered.
const openPillsAt = (items, k, answered) => pillsAt(items, k).filter((o) => !answered(occurrenceId(o))).map((o) => ({ ...o, id: occurrenceId(o) }))

// The occurrences of planWindow with the pills that ring together joined.
function joinPills (occ, items) {
  const out = []
  const joined = new Map()
  for (const o of occ) {
    if (o.type !== 'pill' || o.afterDoneMs > 0 || pillsAt(items, o).length < 2) { out.push(o); continue }
    const id = togetherId(o)
    if (!joined.has(id)) {
      const { type, care, date, time, slot, at, zone } = o
      joined.set(id, { id, type, care, date, time, slot, at, ...(zone ? { zone } : {}), pills: [] })
      out.push(joined.get(id))
    }
    joined.get(id).pills.push(o)
  }
  return out
}

// "Metformin, Aspirin and Vitamin D"
const listNames = (pills) => {
  const names = pills.map((p) => p.name)
  return [names.slice(0, -1).join(', '), names[names.length - 1]].filter(Boolean).join(' and ')
}

module.exports = { togetherId, pillsAt, openPillsAt, joinPills, listNames }
