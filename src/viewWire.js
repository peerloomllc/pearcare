// PearCare view base apply rules (proposals/2026-11-28-wire-protocol.md, sections
// 2, 4 and 5 "View base"). One view base per viewer per profile. Only the
// owner's devices write the share and the day rows; the viewer may write only
// their own member row. Pure decision logic, unit-tested like careWire.js.
//
// View base keys:
//   share:meta       -> singleton { ownerName, profileKind, scope, names?, owners,
//                       alerts?, createdAt, revoked?, revokedAt? }
//   member:{pubkey}  -> the viewer's self-signed { pubkey, displayName? }
//   day:{yyyymmdd}   -> { date, entries: [{ label, type, slot, status, at?, of?, taken? }] }
//                       of/taken: several pills at one time, how many are taken
//   tasks:{yyyymmdd} -> { date, entries: [{ label, type: 'check'|'pill', slot, status, at?, adhoc? }] }
//                       tasks and things noted as they happen, for whole-day
//                       shares (added 2026-11-30, proposals/2026-11-30-pet-profile.md).
//                       A row of its own so an older viewer, which rejects the
//                       unknown key, keeps taking day: rows.
//
// Every row carries `v: 1`, `signer`, `updatedAt` and `sig`, checked the same way
// as care base rows (careWire baseChecks).
//
// Who is an owner device: the pubkeys in `share:meta.owners`, a copy of the care
// base's current owner member rows. The first share:meta is the bootstrap and
// must list its own signer. After that only a listed owner may write share:meta
// or day: rows, so a viewer (who is an Autobase writer) can never change what is
// shown. A revoked share stays revoked and takes no new day: rows.

const { verifyValueWithSigner } = require('@peerloom/core/records')

const FUTURE_TS_TOLERANCE_MS = 5 * 60 * 1000
const WIRE_VERSION = 1

const SCOPES = ['pills', 'pills-named', 'daily']
const ENTRY_TYPES = ['pill', 'move', 'eat']
const TASK_TYPES = ['check', 'pill']
// 'open' is "not yet". A day: entry never says "missed": the owner's phone may
// simply not have synced.
const ENTRY_STATUSES = ['done', 'skipped', 'open']
const MAX_OWNERS = 32
const MAX_ENTRIES = 100
const GRACE_MIN = 15
const GRACE_MAX = 12 * 60
const DEFAULT_GRACE_MINUTES = 120

const META_KEY = 'share:meta'
const dayKey = (yyyymmdd) => 'day:' + yyyymmdd
const tasksKey = (yyyymmdd) => 'tasks:' + yyyymmdd
const viewMemberKey = (pubkey) => 'member:' + pubkey
const DAY_RANGE = { gt: 'day:', lt: 'day:~' }

const isHex64 = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)

function baseChecks (incoming, now) {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return false
  if (incoming.v !== WIRE_VERSION) return false
  if (!isHex64(incoming.signer)) return false
  if (typeof incoming.updatedAt !== 'number' || !Number.isFinite(incoming.updatedAt)) return false
  if (incoming.updatedAt > now + FUTURE_TS_TOLERANCE_MS) return false
  return verifyValueWithSigner(incoming, 'signer')
}

function lwwAccepts (incoming, existing) {
  if (!existing || typeof existing.updatedAt !== 'number') return true
  if (incoming.updatedAt < existing.updatedAt) return false
  if (incoming.updatedAt === existing.updatedAt && String(incoming.sig) <= String(existing.sig)) return false
  return true
}

const isOwnerIn = (meta, pubkey) => !!(meta && Array.isArray(meta.owners) && meta.owners.includes(pubkey))

function validAlerts (a) {
  if (a === undefined) return true
  if (!a || typeof a !== 'object' || Array.isArray(a)) return false
  if (typeof a.pills !== 'boolean') return false
  if (!Number.isInteger(a.graceMinutes) || a.graceMinutes < GRACE_MIN || a.graceMinutes > GRACE_MAX) return false
  return true
}

function validMetaShape (m) {
  if (!SCOPES.includes(m.scope)) return false
  if (!Array.isArray(m.owners) || !m.owners.length || m.owners.length > MAX_OWNERS) return false
  if (!m.owners.every(isHex64)) return false
  if (m.ownerName !== undefined && (typeof m.ownerName !== 'string' || m.ownerName.length > 80)) return false
  if (m.names !== undefined && typeof m.names !== 'boolean') return false
  if (typeof m.createdAt !== 'number') return false
  return validAlerts(m.alerts)
}

function validEntry (e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return false
  if (!ENTRY_TYPES.includes(e.type)) return false
  if (typeof e.label !== 'string' || !e.label || e.label.length > 120) return false
  if (typeof e.slot !== 'string' || !/^\d{4}$/.test(e.slot)) return false
  if (!ENTRY_STATUSES.includes(e.status)) return false
  if (e.at !== undefined && !(typeof e.at === 'number' && Number.isFinite(e.at))) return false
  // Optional (2026-11-30): pills at one time in a share without names.
  if (e.of !== undefined && !(Number.isInteger(e.of) && e.of > 1 && e.of <= 50)) return false
  if (e.taken !== undefined && !(Number.isInteger(e.taken) && e.taken >= 0 && e.taken <= (e.of || 0))) return false
  return true
}

function validTaskEntry (e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return false
  if (!TASK_TYPES.includes(e.type)) return false
  if (typeof e.label !== 'string' || !e.label || e.label.length > 120) return false
  if (typeof e.slot !== 'string' || !/^(\d{4}|x)$/.test(e.slot)) return false
  if (!ENTRY_STATUSES.includes(e.status)) return false
  if (e.at !== undefined && !(typeof e.at === 'number' && Number.isFinite(e.at))) return false
  if (e.adhoc !== undefined && e.adhoc !== true) return false
  return true
}

// The decision for one view base row. Pure.
//   key       the Hyperbee key being written
//   incoming  the signed row
//   existing  the row already at that key (or undefined)
//   ctx       { meta, now }  meta: the current share:meta (or undefined)
// Returns 'accept' or 'reject'.
function viewDecision (key, incoming, existing, ctx = {}) {
  const now = typeof ctx.now === 'number' ? ctx.now : Date.now()
  if (typeof key !== 'string') return 'reject'
  if (!baseChecks(incoming, now)) return 'reject'
  const signer = incoming.signer
  const meta = ctx.meta

  if (key === META_KEY) {
    if (!validMetaShape(incoming)) return 'reject'
    if (!meta) {
      // Bootstrap: the creating owner device lists itself.
      if (!incoming.owners.includes(signer)) return 'reject'
      if (incoming.revoked === true) return 'reject'
      return lwwAccepts(incoming, existing) ? 'accept' : 'reject'
    }
    if (!isOwnerIn(meta, signer)) return 'reject'
    // Ending a share is for good: a later write cannot bring it back.
    if (meta.revoked === true && incoming.revoked !== true) return 'reject'
    return lwwAccepts(incoming, existing) ? 'accept' : 'reject'
  }

  if (key.startsWith('day:')) {
    if (!meta || !isOwnerIn(meta, signer)) return 'reject'
    if (meta.revoked === true) return 'reject'
    const ymd = key.slice('day:'.length)
    if (!/^\d{8}$/.test(ymd) || incoming.date !== ymd) return 'reject'
    if (!Array.isArray(incoming.entries) || incoming.entries.length > MAX_ENTRIES) return 'reject'
    if (!incoming.entries.every(validEntry)) return 'reject'
    return lwwAccepts(incoming, existing) ? 'accept' : 'reject'
  }

  if (key.startsWith('tasks:')) {
    if (!meta || !isOwnerIn(meta, signer)) return 'reject'
    if (meta.revoked === true) return 'reject'
    const ymd = key.slice('tasks:'.length)
    if (!/^\d{8}$/.test(ymd) || incoming.date !== ymd) return 'reject'
    if (!Array.isArray(incoming.entries) || incoming.entries.length > MAX_ENTRIES) return 'reject'
    if (!incoming.entries.every(validTaskEntry)) return 'reject'
    return lwwAccepts(incoming, existing) ? 'accept' : 'reject'
  }

  if (key.startsWith('member:')) {
    if (!meta) return 'reject'
    const pk = key.slice('member:'.length)
    if (!isHex64(pk) || incoming.pubkey !== pk || signer !== pk) return 'reject'
    // displayName only: nothing that could look like a role or a share field.
    for (const f of Object.keys(incoming)) {
      if (!['pubkey', 'displayName', 'updatedAt', 'v', 'signer', 'sig'].includes(f)) return 'reject'
    }
    if (incoming.displayName !== undefined && (typeof incoming.displayName !== 'string' || incoming.displayName.length > 80)) return 'reject'
    return lwwAccepts(incoming, existing) ? 'accept' : 'reject'
  }

  return 'reject'
}

// engine applyOps for a view base. Called by careWire.applyCareOp when the base
// is a view base (see isViewBase there).
async function applyViewOp (op, ctx) {
  const { view } = ctx
  const value = op.value
  const existing = (await view.get(op.key))?.value
  const meta = op.key === META_KEY ? existing : (await view.get(META_KEY))?.value
  if (viewDecision(op.key, value, existing, { meta }) === 'accept') await view.put(op.key, value)
}

module.exports = {
  viewDecision,
  applyViewOp,
  isOwnerIn,
  dayKey,
  tasksKey,
  TASK_TYPES,
  viewMemberKey,
  META_KEY,
  DAY_RANGE,
  SCOPES,
  ENTRY_TYPES,
  ENTRY_STATUSES,
  DEFAULT_GRACE_MINUTES,
  GRACE_MIN,
  GRACE_MAX,
}
