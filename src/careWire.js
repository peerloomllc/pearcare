// PearCare care-base apply rules (proposals/2026-11-28-wire-protocol.md, sections
// 4 and 5). The decision logic is pure, so it unit-tests without an Autobase,
// the same pattern as PearPetal's petalWire.js. applyCareOp plugs it into the
// @peerloom/core engine as its applyOps.
//
// Care base keys (one base per profile):
//   profile            -> singleton { kind, name, createdAt, updatedAt }
//   member:{pubkey}    -> { pubkey, role: 'owner'|'helper', displayName?, addedBy,
//                           addedAt, updatedAt, removed?, writerKey?, inv? }
//                           writerKey and inv (added 2026-11-29, helpers): the
//                           helper's Autobase writer key on this base and the
//                           invite they came with. Set by an owner only.
//                           via (added 2026-12-04): on a helper's other
//                           device, the helper who vouched for it. Set by an
//                           owner only.
//   item:{itemId}      -> { itemId, type, name, detail?, schedule, active,
//                           updatedAt, deleted?, by }
//   log:{yyyymmdd}:{itemId}:{slot} -> { status: 'done'|'skipped', at, by,
//                           updatedAt, deleted? }
//   about              -> singleton { weightKg?, heightCm?, updatedAt } (0 < kg <= 1000, 0 < cm <= 300)
//   moved              -> singleton { from, movedAt, keys } (added 2026-11-29,
//                           step 5): the profile moved to a fresh care base;
//                           the new keys sealed to each member who stays
//                           (src/moveWire.js). Owner only.
//
// item: and log: rows may carry `origBy` (added 2026-11-29): who first wrote a
// row that an owner device signed again when it copied the row to a fresh care
// base, because its first writer was not carried over.
//
// Every row carries `v: 1`, `signer` (the hex pubkey of the device that signed
// it) and `sig`, and is checked with verifyValueWithSigner(row, 'signer'). The
// spec's member row already uses `pubkey` for the member itself, which is not
// always the signer (an owner writes a helper's row), so the signer gets its own
// field on every row kind. For item: and log: rows `by` must equal `signer`.
//
// Roles come from the member rows already in the view. A pubkey with no member
// row, or a removed one, has no role and every row it signs is ignored. The very
// first member row is the bootstrap: it must be self-signed with role 'owner'.
//
// View bases (src/viewWire.js) go through the same applyCareOp, which hands
// them to applyViewOp (see isViewBase).

const { verifyValueWithSigner } = require('@peerloom/core/records')
const { applyViewOp, META_KEY } = require('./viewWire')
const { MOVED_KEY, validMovedShape } = require('./moveWire')

const FUTURE_TS_TOLERANCE_MS = 5 * 60 * 1000
const WIRE_VERSION = 1

const ROLES = ['owner', 'helper']
const ITEM_TYPES = ['pill', 'move', 'eat', 'check']
const LOG_STATUSES = ['done', 'skipped']
const PROFILE_KINDS = ['self', 'child', 'pet', 'other']
const PROFILE_STAGES = ['baby', 'older']
const AFTER_DONE_UNITS = ['minutes', 'hours', 'days', 'weeks']
const AFTER_DONE_LIMITS = { minutes: 1440, hours: 168, days: 365, weeks: 52 }

const memberKey = (pubkey) => 'member:' + pubkey
const itemKey = (itemId) => 'item:' + itemId
const logKey = (yyyymmdd, itemId, slot) => 'log:' + yyyymmdd + ':' + itemId + ':' + slot
const MEMBER_RANGE = { gt: 'member:', lt: 'member:~' }
const ITEM_RANGE = { gt: 'item:', lt: 'item:~' }
const logRange = (fromYmd, toYmd) => ({ gte: 'log:' + fromYmd + ':', lt: 'log:' + toYmd + ':~' })

// Parse a log key into its parts, or null if it is malformed. The date is
// fixed-width (yyyymmdd) and the slot is hhmm or 'x' (an unscheduled entry).
function parseLogKey (key) {
  const m = /^log:(\d{8}):([0-9a-f]{8,64}):(\d{4}|x)$/.exec(String(key))
  return m ? { date: m[1], itemId: m[2], slot: m[3] } : null
}

function isHex64 (s) { return typeof s === 'string' && /^[0-9a-f]{64}$/.test(s) }

// Role of a pubkey given its current member row (or undefined).
function roleOf (memberRow) {
  if (!memberRow || memberRow.removed === true) return null
  return ROLES.includes(memberRow.role) ? memberRow.role : null
}

// Last-writer-wins on updatedAt with a deterministic tie-break on the signature,
// so every peer converges on the same value. A tombstone is just another value,
// so a later non-deleted write un-deletes (the suite rule).
// The about row's numbers (proposals/2026-11-30-check-about-row.md): weight
// up to 1000 kg (pets too, a hamster to a horse), height up to 300 cm, each
// optional. Other fields are left alone, as in the other rows.
const inRange = (n, max) => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= max
function validAbout (v) {
  if (v.weightKg !== undefined && !inRange(v.weightKg, 1000)) return false
  if (v.heightCm !== undefined && !inRange(v.heightCm, 300)) return false
  return true
}

function lwwAccepts (incoming, existing) {
  if (!existing || typeof existing.updatedAt !== 'number') return true
  if (incoming.updatedAt < existing.updatedAt) return false
  if (incoming.updatedAt === existing.updatedAt && String(incoming.sig) <= String(existing.sig)) return false
  return true
}

// Checks every row kind shares: shape, version, clock and signature.
function baseChecks (incoming, now) {
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return false
  if (incoming.v !== WIRE_VERSION) return false
  if (!isHex64(incoming.signer)) return false
  if (typeof incoming.updatedAt !== 'number' || !Number.isFinite(incoming.updatedAt)) return false
  if (incoming.updatedAt > now + FUTURE_TS_TOLERANCE_MS) return false
  return verifyValueWithSigner(incoming, 'signer')
}

function validAfterDone (a) {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return false
  if (!AFTER_DONE_UNITS.includes(a.unit)) return false
  if (!Number.isInteger(a.value) || a.value < 1 || a.value > AFTER_DONE_LIMITS[a.unit]) return false
  if (a.firstAt !== undefined && !(Number.isInteger(a.firstAt) && a.firstAt > 0)) return false
  return true
}

function validSchedule (s) {
  if (!s || typeof s !== 'object') return false
  if (!Array.isArray(s.times) || s.times.length > 24) return false
  if (!s.times.every((t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t))) return false
  if (s.days !== undefined && !(Array.isArray(s.days) && s.days.every((d) => Number.isInteger(d) && d >= 1 && d <= 7))) return false
  if (s.afterDone !== undefined) {
    if (!validAfterDone(s.afterDone)) return false
    if (s.times.length > 0) return false
    if (Array.isArray(s.days) && s.days.length > 0) return false
  }
  return true
}

// The decision for one care-base row. Pure.
//   key       the Hyperbee key being written
//   incoming  the signed row
//   existing  the row already stored at that key (or undefined)
//   ctx       { signerMember, anyMember, now }
//             signerMember: the current member row of incoming.signer (or undefined)
//             anyMember:    true if the view already holds at least one member row
// Returns 'accept' or 'reject'.
function careDecision (key, incoming, existing, ctx = {}) {
  const now = typeof ctx.now === 'number' ? ctx.now : Date.now()
  if (typeof key !== 'string') return 'reject'
  if (!baseChecks(incoming, now)) return 'reject'
  const signer = incoming.signer
  const role = roleOf(ctx.signerMember)

  if (key.startsWith('member:')) {
    const pk = key.slice('member:'.length)
    if (!isHex64(pk) || incoming.pubkey !== pk) return 'reject'
    if (!ROLES.includes(incoming.role)) return 'reject'
    if (incoming.writerKey !== undefined && !isHex64(incoming.writerKey)) return 'reject'
    if (incoming.inv !== undefined && !(typeof incoming.inv === 'string' && /^[0-9a-f]{32}$/.test(incoming.inv))) return 'reject'
    // Bootstrap: no members yet. The creating device writes its own owner row.
    if (!ctx.anyMember) {
      if (pk !== signer || incoming.role !== 'owner' || incoming.addedBy !== signer) return 'reject'
      return lwwAccepts(incoming, existing) ? 'accept' : 'reject'
    }
    if (role === 'owner') return lwwAccepts(incoming, existing) ? 'accept' : 'reject'
    // A member that is not an owner may change only displayName on its own row.
    if (role && pk === signer && existing) {
      if (incoming.role !== existing.role) return 'reject'
      if (incoming.addedBy !== existing.addedBy || incoming.addedAt !== existing.addedAt) return 'reject'
      if (!!incoming.removed !== !!existing.removed) return 'reject'
      // The writer key decides who the owner's device admits (src/admission.js),
      // so a helper must never be able to point it at someone else's key.
      if (incoming.writerKey !== existing.writerKey || incoming.inv !== existing.inv) return 'reject'
      // Nor change `via` (a helper's other device, proposals/2026-12-04-helper-
      // linked-device-writes.md): the owner removes such a device by it.
      if (incoming.via !== existing.via) return 'reject'
      return lwwAccepts(incoming, existing) ? 'accept' : 'reject'
    }
    return 'reject'
  }

  if (key === 'profile') {
    if (role !== 'owner') return 'reject'
    if (!PROFILE_KINDS.includes(incoming.kind)) return 'reject'
    if (typeof incoming.name !== 'string' || incoming.name.length > 80) return 'reject'
    // A child's stage (added 2026-11-30, proposals/2026-11-30-child-profile.md).
    if (incoming.stage !== undefined && !PROFILE_STAGES.includes(incoming.stage)) return 'reject'
    return lwwAccepts(incoming, existing) ? 'accept' : 'reject'
  }

  if (key === MOVED_KEY) {
    if (role !== 'owner') return 'reject'
    if (!validMovedShape(incoming)) return 'reject'
    return lwwAccepts(incoming, existing) ? 'accept' : 'reject'
  }

  if ((key.startsWith('item:') || key.startsWith('log:')) && incoming.origBy !== undefined && !isHex64(incoming.origBy)) return 'reject'

  if (key.startsWith('item:')) {
    if (!role) return 'reject'
    if (incoming.by !== signer) return 'reject'
    if (key !== itemKey(incoming.itemId)) return 'reject'
    if (incoming.deleted !== true) {
      if (!ITEM_TYPES.includes(incoming.type)) return 'reject'
      if (typeof incoming.name !== 'string' || !incoming.name || incoming.name.length > 120) return 'reject'
      if (!validSchedule(incoming.schedule)) return 'reject'
    }
    return lwwAccepts(incoming, existing) ? 'accept' : 'reject'
  }

  if (key.startsWith('log:')) {
    if (!role) return 'reject'
    if (incoming.by !== signer) return 'reject'
    if (!parseLogKey(key)) return 'reject'
    if (incoming.deleted !== true && !LOG_STATUSES.includes(incoming.status)) return 'reject'
    return lwwAccepts(incoming, existing) ? 'accept' : 'reject'
  }

  if (key === 'about') {
    if (!role) return 'reject'
    if (incoming.deleted !== true && !validAbout(incoming)) return 'reject'
    return lwwAccepts(incoming, existing) ? 'accept' : 'reject'
  }

  return 'reject'
}

// Is there at least one member row in the view?
async function hasAnyMember (view) {
  for await (const _ of view.createReadStream({ ...MEMBER_RANGE, limit: 1 })) return true // eslint-disable-line no-unused-vars
  return false
}

// Which kind of base this view belongs to. The worklet runs one engine for
// every base, so the apply step tells them apart from replicated state only (so
// every peer decides the same way):
//   - a view holding share:meta is a view base;
//   - an empty view whose first row is share:meta is a view base being created;
//   - anything else is a care base, whose rules reject share:meta outright.
async function isViewBase (view, key) {
  if ((await view.get(META_KEY))?.value) return true
  return key === META_KEY && !(await hasAnyMember(view))
}

// engine applyOps: one op at a time, in linearized order. A delete is a put of a
// { deleted: true } tombstone, so only 'put' ops exist.
async function applyCareOp (op, ctx) {
  const { view } = ctx
  if (!op || op.type !== 'put' || typeof op.key !== 'string') return
  const value = op.value
  if (!value || typeof value !== 'object') return
  if (await isViewBase(view, op.key)) return applyViewOp(op, ctx)
  const existing = (await view.get(op.key))?.value
  const signerMember = isHex64(value.signer) ? (await view.get(memberKey(value.signer)))?.value : undefined
  const anyMember = await hasAnyMember(view)
  if (careDecision(op.key, value, existing, { signerMember, anyMember }) === 'accept') await view.put(op.key, value)
}

module.exports = {
  applyCareOp,
  isViewBase,
  careDecision,
  roleOf,
  parseLogKey,
  memberKey,
  itemKey,
  logKey,
  logRange,
  MEMBER_RANGE,
  ITEM_RANGE,
  ITEM_TYPES,
  LOG_STATUSES,
  PROFILE_KINDS,
  PROFILE_STAGES,
  AFTER_DONE_UNITS,
  AFTER_DONE_LIMITS,
  validAfterDone,
  WIRE_VERSION,
  FUTURE_TS_TOLERANCE_MS,
}
