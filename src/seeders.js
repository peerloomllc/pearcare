// Opt-in backup to a PeerLoom Seeder (proposals/2026-11-28-wire-protocol.md
// section 9; port of PearPetal's src/seeders.js). Off until the person pairs a
// seeder in Settings.
//
// What goes to a seeder, and how each device knows which seeders to use:
//   - The personal base (device-link's). The seeders the person uses are the
//     personal row `seeders` ({ list }), synced to all own devices. Every own
//     device backs it up to them, paired or not.
//   - Each own profile's care base, to the same seeders. Owner devices also
//     list them as `seeders` on the care base's `profile` row, so a helper's
//     phone fetches from them too and catches up while the owner's phone is
//     off. (An extra field: older builds keep it and ignore it.)
//   - A care base this phone helps on, or a view base it follows: the seeders
//     its owner names (profile.seeders, share:meta.seeders). The device that
//     joined copies them onto its helping: or follow: row, so the person's
//     other devices can fetch before the base has anything.
//   - A view base only when the owner turned the seeder on for that viewer:
//     `seeder: true` on the personal `view:` row, and the keys in that view
//     base's `share:meta.seeders`, so the viewer's phone fetches from them.
//
// A seeder only ever gets core keys and encrypted blocks.

const b4a = require('b4a')
const { createSeeding } = require('@peerloom/core/seeding')
const { currentDeviceLink, getPersonal, listPersonal } = require('./deviceLink')
const profiles = require('./careProfiles')
const { relayingDht } = require('./relay')

const HEX64 = /^[0-9a-f]{64}$/
const PERSONAL = 'personal:'
const instances = new WeakMap() // engine -> seeding

function cleanKeys (list) {
  if (!Array.isArray(list)) return []
  return [...new Set(list.filter((k) => typeof k === 'string' && HEX64.test(k)))].sort()
}

// The seeders this person uses (personal row `seeders`).
async function ownSeeders (localDb) {
  const row = await getPersonal(localDb, 'seeders').catch(() => null)
  return cleanKeys(row && row.list)
}

// The seeders another person's base names: share:meta.seeders on a view base,
// profile.seeders on a care base this phone helps on.
async function baseSeeders (base) {
  return (await namedSeeders(base)) || []
}

// The same, or null while the base has neither row yet (just opened).
async function namedSeeders (base) {
  try {
    const meta = (await base.view.get('share:meta'))?.value
    if (meta) return cleanKeys(meta.seeders)
    const profile = (await base.view.get('profile'))?.value
    return profile ? cleanKeys(profile.seeders) : null
  } catch { return null }
}

function personalId (base) { return PERSONAL + b4a.toString(base.key, 'hex') }

// Which seeders back up base `id` on this phone.
async function seedersFor (engine, id, base) {
  if (id.startsWith(PERSONAL)) return ownSeeders(engine.localDb)
  if (await profiles.ownProfileFor(engine, id)) return ownSeeders(engine.localDb)
  // A profile this person stopped looking after: its care base is no longer
  // backed up (its profile row may still name seeders for helpers).
  const archived = (await listPersonal(engine.localDb, 'profile:').catch(() => [])).find((r) => r && r.archived && (r.groupId === id || r.movedFrom === id))
  if (archived) return []
  const share = (await listPersonal(engine.localDb, 'view:').catch(() => [])).find((v) => v && v.shareId === id)
  if (share) return share.seeder === true && !share.revoked ? ownSeeders(engine.localDb) : []
  const named = await namedSeeders(base)
  if (named) return named
  // Opened on another own device from a helping: or follow: row, before
  // anything arrived: the seeders the device that joined copied onto the row,
  // so this one can fetch from them alone.
  const row = await getPersonal(engine.localDb, 'helping:' + id).catch(() => null) || await getPersonal(engine.localDb, 'follow:' + id).catch(() => null)
  return row && !row.removed ? cleanKeys(row.seeders) : []
}

function getSeeding (engine) {
  let s = instances.get(engine)
  if (!s) {
    // Seeder dials go direct first, then through the relay (src/relay.js).
    const wrapped = new WeakMap()
    const dhtOf = (dht) => { if (!wrapped.has(dht)) wrapped.set(dht, relayingDht(dht)); return wrapped.get(dht) }
    s = createSeeding({
      ctx: engine,
      app: null,
      dhtOf,
      seedersFor: (id, base) => seedersFor(engine, id, base),
      // The personal base is device-link's, not one of the engine's groups.
      extraBases: async () => {
        const dl = currentDeviceLink()
        const base = dl && dl.personalBase
        return base && base.key ? [[personalId(base), base]] : []
      },
    })
    instances.set(engine, s)
  }
  return s
}

module.exports = { getSeeding, ownSeeders, baseSeeders, namedSeeders, cleanKeys, personalId, seedersFor }
