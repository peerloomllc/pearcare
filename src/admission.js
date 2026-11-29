// Care base writer admission and removal (wire protocol sections 3b, 5 and 8).
// Plugged into the @peerloom/core engine as mintAddWriter (append side) and
// authorizeWriter / authorizeRevoke (apply side). Same shape as PearPetal's
// src/admission.js (proposals there: 2026-07-09-addwriter-gating.md).
//
// The problem: every writer of an Autobase can append addWriter, so without a
// gate a helper could admit a third person to someone's care base. The rule: only
// an OWNER device may admit or remove a writer, proven by that device's
// signature over the exact writer key and this group. A helper mints nothing and
// cannot forge an owner's signature.
//
// The apply-side checks are DETERMINISTIC: they read only replicated view state
// (the signed member rows, already checked by careWire), so every peer drops an
// unauthorized op at the same point in the log. Writer membership is consensus
// state; peers that disagreed would fork.
//
// Helpers (section 3b, sharing slice step 4): an owner approves a waiting helper
// in the app (src/helpers.js). Approving writes the helper's member row, which
// carries their Autobase writer key, then appends the owner-signed addWriter
// with `role: 'helper'`. On a care base mintAddWriter answers a pair hello only
// for a writer key named on a current member row, so the hello path can repeat
// an approval but never makes one: anyone else holding the link is declined.
//
// View bases (section 2) have no care member rows. There the owner devices are
// the pubkeys in the signed share:meta.owners list (src/viewWire.js), and an
// admission or removal counts only when one of them signed it. The viewer is
// admitted this way so their member row can be written; a viewer mints nothing.
// Care bases are unchanged. A base with neither owner rows nor share:meta
// admits nobody.

const b4a = require('b4a')
const { signValue, verifyValueWithSigner } = require('@peerloom/core/records')
const { memberKey, roleOf, MEMBER_RANGE } = require('./careWire')
const { META_KEY, isOwnerIn } = require('./viewWire')

const isHex64 = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)

async function shareMeta (view) {
  try { return (await view.get(META_KEY))?.value ?? null } catch { return null }
}

// An owner device of this base: an owner member row on a care base, or a pubkey
// in share:meta.owners on a view base.
async function isOwner (view, pubkey) {
  if (!isHex64(pubkey)) return false
  const meta = await shareMeta(view)
  if (meta) return meta.revoked !== true && isOwnerIn(meta, pubkey) // an ended share admits nobody
  let row = null
  try { row = (await view.get(memberKey(pubkey)))?.value ?? null } catch {}
  return roleOf(row) === 'owner'
}

// A signed op naming a writer key, bound to this group, signed by a current owner.
async function ownerSigned (op, view, groupId, type) {
  if (!(op &&
    op.type === type &&
    isHex64(op.pubkey) &&               // the target's WRITER CORE key
    isHex64(op.by) &&                   // the signing owner's identity key
    op.groupId === groupId &&           // no replay into another base
    verifyValueWithSigner(op, 'by'))) return false
  return isOwner(view, op.by)
}

// The current member row naming this writer key, or null.
async function memberForWriter (view, writerKey) {
  try {
    for await (const { value } of view.createReadStream(MEMBER_RANGE)) {
      if (value && value.writerKey === writerKey && roleOf(value)) return value
    }
  } catch {}
  return null
}

// The signed admission an owner device appends. `role` is inside the
// signature: 'helper' makes the writer a non-indexer, 'owner' (another of the
// person's own devices, src/ownDevices.js) an indexer on a care base
// (admitWriter below); every peer reads it from the op.
function signAddWriter (writerKey, { groupId, identity, role }) {
  const me = b4a.toString(identity.publicKey, 'hex')
  const op = { type: 'addWriter', pubkey: writerKey, by: me, groupId }
  if (role === 'helper' || role === 'owner') op.role = role
  return signValue(op, identity.secretKey)
}

// APPEND side: build the addWriter op for a paired joiner, or null to decline.
// Runs on whichever writer received the joiner's pair hello.
//   view base: an owner device admits the viewer (the link is the consent).
//   care base: only a writer key already approved, i.e. named on a current
//              member row; everyone else waits for the owner (src/helpers.js).
async function mintAddWriter (writerKey, { base, groupId, identity }) {
  const me = b4a.toString(identity.publicKey, 'hex')
  if (!(await isOwner(base.view, me))) return null // a helper never admits anyone
  if (!(await shareMeta(base.view))) {
    const member = await memberForWriter(base.view, writerKey)
    if (!member) return null
    return signAddWriter(writerKey, { groupId, identity, role: member.role })
  }
  return signAddWriter(writerKey, { groupId, identity })
}

// APPLY side: honour an addWriter only when a current owner signed it.
async function authorizeWriter (op, { view, groupId }) {
  return ownerSigned(op, view, groupId, 'addWriter')
}

// APPLY side: honour a revokeWriter only when a current owner signed it. Core
// ignores revokeWriter entirely without this hook.
async function authorizeRevoke (op, { view, groupId }) {
  return ownerSigned(op, view, groupId, 'revokeWriter')
}

// The op an owner device appends to remove a writer (helper removal, section 8).
// Removing a helper also starts a fresh care base (section 8); that move is the
// sharing slice's job, this only cuts off writing.
function mintRevokeWriter (writerKey, { groupId, identity }) {
  const me = b4a.toString(identity.publicKey, 'hex')
  return signValue({ type: 'revokeWriter', pubkey: writerKey, by: me, groupId }, identity.secretKey)
}

// APPLY side: who signs (indexes) the base.
//   view base: every admitted writer is the viewer (wire section 2: admitted
//   only so their identity is bound) and must NOT sign the view.
// As an indexer, each viewer device that ever joined became a co-signer, and
// with most of them offline the owner's day: rows could not be confirmed
// (seen in trace lines 2026-11-29: three emulator viewers as indexers on one
// share). The owner's creating device stays the only indexer.
//   care base: a helper writes but never signs, for the same reason (their
//   phone being off must not hold up the owner's own log). The op says so with
//   `role: 'helper'`, inside the owner's signature, which authorizeWriter has
//   already checked. The person's own devices are indexers: `role: 'owner'`
//   (device linking, src/ownDevices.js), so a lost phone can be revoked while
//   another own device still signs. An admission with no role keeps core's
//   default (an indexer), so care bases made before roles are unchanged.
//   A view base never takes an own device as an indexer either (DECISIONS
//   2026-11-29, device linking): every writer there is a non-indexer, so a
//   later hello admission for the same key can never flip it back and forth.
// Deterministic: decided from share:meta and the signed op.
async function admitWriter (op, { view }) {
  const meta = await shareMeta(view)
  if (meta) return { indexer: false }
  if (op && op.role === 'helper') return { indexer: false }
  return { indexer: true }
}

module.exports = { mintAddWriter, authorizeWriter, authorizeRevoke, mintRevokeWriter, admitWriter, signAddWriter, memberForWriter }
