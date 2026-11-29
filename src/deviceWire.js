// Own-device rules (device linking, sharing slice step 6; wire sections 3a, 4
// and 5, amended 2026-11-29). Pure, unit-tested like careWire.js. The worklet
// side is src/ownDevices.js.
//
// Personal base row, one per linked device:
//
//   device:{pubkey}  { device, writers: { [groupId]: writerKey }, linkedAt,
//                      v: 1, pubkey, updatedAt, sig }
//
// written by the device itself (`pubkey` = `device`, its core identity key).
// `writers` names its Autobase writer key on each care and view base it has
// mounted, so an owner device can admit it there. Only the person's own devices
// can write the personal base, so a self-signed row is enough to say "this is
// one of my devices".
//
// Removing a device writes the same key as { device, removed: true, removedAt }
// signed by the device that removed it (newer, so it wins by LWW). A removed
// device is never admitted again: its care base member row is marked removed
// too, and decideAdmit refuses a removed member.

const isHex64 = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
const isGroupId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(s)
const MAX_WRITERS = 64

const deviceKey = (pubkey) => 'device:' + pubkey

function cleanWriters (w) {
  const out = {}
  if (!w || typeof w !== 'object' || Array.isArray(w)) return out
  let n = 0
  for (const [g, k] of Object.entries(w)) {
    if (!isGroupId(g) || !isHex64(k)) continue
    out[g] = k
    if (++n >= MAX_WRITERS) break
  }
  return out
}

// What a device row says: 'active' (one of the person's devices), 'removed' or
// null (not a usable row).
function deviceState (row) {
  if (!row || typeof row !== 'object' || !isHex64(row.device)) return null
  if (row.removed === true) return 'removed'
  if (row.pubkey !== row.device) return null // only the device itself announces it
  return 'active'
}

// The active devices other than `me`, from every device:* row.
function otherDevices (rows, me) {
  const out = []
  for (const r of rows || []) {
    if (deviceState(r) !== 'active' || r.device === me) continue
    out.push({ pubkey: r.device, writers: cleanWriters(r.writers), linkedAt: r.linkedAt || null })
  }
  return out
}

// Should an owner device admit this device's writer key `writerKey` on a care
// base, given the device's member row there (or null)?
//   'admit'  write the member row (role owner, with the writer key) and the
//            owner-signed addWriter with role owner
//   'done'   already admitted with this key
//   'never'  removed, a helper or no key named
function decideAdmit (member, writerKey) {
  if (!isHex64(writerKey)) return 'never'
  if (member && member.removed === true) return 'never'
  if (member && member.role && member.role !== 'owner') return 'never'
  if (member && member.writerKey === writerKey) return 'done'
  return 'admit'
}

const sameWriters = (a, b) => JSON.stringify(Object.entries(cleanWriters(a)).sort()) === JSON.stringify(Object.entries(cleanWriters(b)).sort())

const cleanNickname = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, 40)

module.exports = { deviceKey, cleanWriters, deviceState, otherDevices, decideAdmit, sameWriters, cleanNickname, isHex64 }
