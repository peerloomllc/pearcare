// Who is who on a care log: one person can have several phones, and the record
// names people. Built from the member rows (src/careWire.js).

const b4a = require('b4a')
const { MEMBER_RANGE } = require('./careWire')

const OWNER = 'owner'

//   entry    a careEntries entry (src/careProfiles.js)
//   profile  the profile row
// Returns { personOf(device), nameOf(person), who(mark), several }.
//   personOf  the same answer for every phone of one person
//   who       { at, me, name } for a mark; name is '' when it is not known
//   several   more than one person has ever been on this record
async function readPeople (ctx, entry, profile) {
  const members = new Map()
  for await (const { value } of entry.base.view.createReadStream(MEMBER_RANGE)) if (value && value.pubkey) members.set(value.pubkey, value)
  // Owner devices are one person's own phones; `via` names the phone of the
  // helper another of their phones came with.
  const personOf = (device) => {
    const m = members.get(device)
    if (!m) return device
    return m.role === 'owner' ? OWNER : m.via || device
  }
  const here = b4a.toString(ctx.identity.publicKey, 'hex')
  const me = entry.own ? OWNER : personOf(members.has(here) ? here : entry.row.pubkey)
  const nameOf = (person) => {
    if (person !== OWNER) return members.get(person)?.displayName || ''
    if (profile?.kind === 'self') return profile.name || ''
    for (const m of members.values()) if (m.role === 'owner' && m.displayName) return m.displayName
    return ''
  }
  const persons = new Set([...members.keys()].map(personOf))
  return {
    personOf,
    nameOf,
    who: (mark) => { const p = personOf(mark.by); return { at: mark.at, me: p === me, name: nameOf(p) } },
    several: persons.size > 1,
  }
}

module.exports = { readPeople }
