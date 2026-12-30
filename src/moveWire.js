// Moving a profile to a fresh care base when a helper is removed (sharing slice
// step 5; wire protocol section 8, amended 2026-11-29). Pure rules, so they
// unit-test without a network; src/careMove.js does the I/O.
//
// A removed helper still holds the old care base key, so anything written there
// reaches them. Removing a helper therefore moves the profile: an owner device
// makes a new care base with a new key, copies the profile, plan and the whole
// log into it, carries over the member rows of everyone who stays and leaves
// behind one signed pointer row, `moved`, on the old base:
//
//   moved  { from, movedAt, keys: { [pubkey]: sealedHex }, v, signer, updatedAt, sig }
//
// `keys` holds, for each member who stays (helpers and other owner devices), the
// new base's keys sealed to that member's identity key (libsodium sealed box,
// X25519 from the Ed25519 identity). Only that member can open its box. The
// removed helper can read the row, as can anyone with the old key, but it holds
// no box for them, so the new keys never reach them in any readable form. The
// row is signed by an owner device (checked by careWire like any row).
//
// A sealed box opens to:
//   { from, to, groupKey, careBaseKey, careEncKey, for }
// where `for` is the recipient's pubkey and `from` the old base's group id, so a
// box cannot be lifted into another member's entry or another base's pointer.
//
// A member who follows the pointer mounts the new base and asks to write with a
// rejoin request over the help channel (pearcare/help/1, id = the NEW base's
// group id), signed by its identity:
//
//   rejoin { type: 'helpRejoin', groupId, writerKey, pubkey, ts, v: 1, sig }
//
// An owner device admits it only if the new base already carries a member row
// for that pubkey (the mover wrote it), by writing the writer key into that row
// and appending the owner-signed addWriter. No invite and no owner tap: the
// owner chose to keep them by not removing them.

const b4a = require('b4a')
const sodium = require('sodium-universal')
const { signValue, verifyValue } = require('@peerloom/core/records')
const { sortTime } = require('./careRow')

const MOVED_KEY = 'moved'
const MAX_SEALED = 64
const MAX_SEALED_HEX = 2048
// How long an owner device keeps the old base so a member who
// was offline during the move can still pick up the pointer. A helper who
// rarely opens PearCare would otherwise be cut off without knowing.
const MOVE_WAIT_MS = 365 * 24 * 60 * 60 * 1000
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000

const isHex = (s, n) => typeof s === 'string' && s.length === n && /^[0-9a-f]+$/.test(s)
const isHex64 = (s) => isHex(s, 64)
// Core group ids are 32 random bytes in base64url (43 characters).
const isGroupId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(s)

// --- sealed boxes ---------------------------------------------------------------

function toCurvePublic (edPubHex) {
  const out = b4a.alloc(sodium.crypto_box_PUBLICKEYBYTES)
  sodium.crypto_sign_ed25519_pk_to_curve25519(out, b4a.from(edPubHex, 'hex'))
  return out
}

// Seal a JSON payload to one member's identity key.
function sealFor (pubkeyHex, payload) {
  const m = b4a.from(JSON.stringify(payload))
  const c = b4a.alloc(m.length + sodium.crypto_box_SEALBYTES)
  sodium.crypto_box_seal(c, m, toCurvePublic(pubkeyHex))
  return b4a.toString(c, 'hex')
}

// Open a box sealed to this identity, or null.
function openSealed (hex, identity) {
  if (typeof hex !== 'string' || !/^[0-9a-f]+$/.test(hex) || hex.length % 2) return null
  const c = b4a.from(hex, 'hex')
  if (c.length <= sodium.crypto_box_SEALBYTES) return null
  const pk = b4a.alloc(sodium.crypto_box_PUBLICKEYBYTES)
  const sk = b4a.alloc(sodium.crypto_box_SECRETKEYBYTES)
  try {
    sodium.crypto_sign_ed25519_pk_to_curve25519(pk, identity.publicKey)
    sodium.crypto_sign_ed25519_sk_to_curve25519(sk, identity.secretKey)
  } catch { return null }
  const m = b4a.alloc(c.length - sodium.crypto_box_SEALBYTES)
  let ok = false
  try { ok = sodium.crypto_box_seal_open(m, c, pk, sk) } catch { ok = false }
  if (!ok) return null
  try { return JSON.parse(b4a.toString(m)) } catch { return null }
}

// --- the pointer row ------------------------------------------------------------

// The `moved` row's fields (before signing). `to` holds the new base's keys;
// `recipients` the pubkeys who stay.
function buildMoved ({ from, to, recipients, movedAt = Date.now() }) {
  const keys = {}
  for (const pk of recipients) {
    keys[pk] = sealFor(pk, { from, to: to.groupId, groupKey: to.groupKey, careBaseKey: to.bootstrap, careEncKey: to.encryptionKey, for: pk })
  }
  return { from, movedAt, keys }
}

// The shape careWire checks before accepting a `moved` row (signature, role
// and dates are checked there).
function validMovedShape (row) {
  if (!row || typeof row !== 'object') return false
  if (!isGroupId(row.from)) return false
  if (typeof row.movedAt !== 'number' || !Number.isFinite(row.movedAt)) return false
  const k = row.keys
  if (!k || typeof k !== 'object' || Array.isArray(k)) return false
  const entries = Object.entries(k)
  if (entries.length > MAX_SEALED) return false
  return entries.every(([pk, v]) => isHex64(pk) && typeof v === 'string' && v.length <= MAX_SEALED_HEX && /^[0-9a-f]+$/.test(v))
}

// What this member learns from a pointer row on base `groupId`: the new base's
// keys, or null (not for them, malformed or for another base). The caller has
// checked the row's signature and that an owner signed it.
function readMoved (row, groupId, identity) {
  if (!validMovedShape(row) || row.from !== groupId) return null
  const me = b4a.toString(identity.publicKey, 'hex')
  const box = row.keys[me]
  if (!box) return null
  const p = openSealed(box, identity)
  if (!p || typeof p !== 'object') return null
  if (p.from !== groupId || p.for !== me) return null
  if (!isGroupId(p.to) || p.to === groupId) return null
  if (!isHex64(p.groupKey) || !isHex64(p.careBaseKey) || !isHex64(p.careEncKey)) return null
  return { from: p.from, groupId: p.to, groupKey: p.groupKey, careBaseKey: p.careBaseKey, careEncKey: p.careEncKey }
}

// --- copying rows ---------------------------------------------------------------

// The row families that move. Member rows are written fresh by the mover; any
// other key (an old `moved` pointer) stays behind.
function copies (key) {
  return key === 'profile' || key === 'about' || key.startsWith('item:') || key.startsWith('log:')
}

// The row to write on the new base for one old row, or null to skip.
//   carried   Set of pubkeys that have a member row on the new base
//   existing  the row already at that key on the new base (or undefined)
// A row whose signer stays is copied as it is, signature and all, so who wrote
// it is kept. A row signed by someone who does not stay (the removed helper, or
// anyone removed before) would be ignored on the new base, so the mover signs
// it again: same fields and same updatedAt, `by` becomes the mover and
// `origBy` keeps who first wrote it. Signing is deterministic, so doing this
// twice (a resumed move) writes the same row, which is then ignored.
function copiedRow (key, row, { carried, identity, existing }) {
  if (!copies(key) || !row || typeof row !== 'object') return null
  let out = row
  if (!carried.has(row.signer)) {
    const me = b4a.toString(identity.publicKey, 'hex')
    const { sig, signer, ...rest } = row
    if (typeof rest.by === 'string') {
      if (!rest.origBy) rest.origBy = rest.by
      rest.by = me
    }
    out = signValue({ ...rest, signer: me }, identity.secretKey)
  }
  if (existing && (existing.sig === out.sig || sortTime(existing) >= sortTime(out))) return null
  return out
}

// --- rejoining --------------------------------------------------------------------

function signRejoin ({ groupId, writerKey, ts = Date.now() }, identity) {
  const pubkey = b4a.toString(identity.publicKey, 'hex')
  return signValue({ type: 'helpRejoin', groupId, writerKey, pubkey, ts, v: 1 }, identity.secretKey)
}

function validRejoin (req, groupId, now = Date.now()) {
  return !!(req && typeof req === 'object' &&
    req.type === 'helpRejoin' && req.v === 1 &&
    req.groupId === groupId &&
    isHex64(req.writerKey) && isHex64(req.pubkey) &&
    typeof req.ts === 'number' && req.ts <= now + FUTURE_TOLERANCE_MS &&
    verifyValue(req))
}

// What an owner device does with a valid rejoin, given the requester's member
// row on the new base (or null). Pure.
//   { write: true,  answer: 'approved' }  write the writer key and admit
//   { write: false, answer }              change nothing
function decideRejoin (member, req) {
  if (!member || member.removed === true || !['owner', 'helper'].includes(member.role)) return { write: false, answer: 'gone' }
  if (member.writerKey === req.writerKey) return { write: false, answer: 'approved' }
  if (member.writerKey) return { write: false, answer: 'used' }
  return { write: true, answer: 'approved' }
}

// The members an owner device still waits on before it drops the old base.
//   pending  pubkeys that stayed
//   members  { [pubkey]: member row on the CURRENT care base, or null }
// Someone is done once their row there names a writer key, or once they are
// no longer a member (removed later). After MOVE_WAIT_MS nobody is waited on.
function stillPending (pending, members, movedAt, now = Date.now()) {
  if (typeof movedAt === 'number' && now - movedAt > MOVE_WAIT_MS) return []
  return (pending || []).filter((pk) => {
    const m = members[pk]
    if (!m || m.removed === true || !['owner', 'helper'].includes(m.role)) return false
    return !m.writerKey
  })
}

// Removing a helper (Stop helping or Leave) removes every helper member
// admitted through the same invite: the helper and their other devices
// (proposals/2026-12-04-helper-linked-device-writes.md). `members` are the
// member rows of the base. Pure; returns the full list, `removed` first.
function expandRemoved (members, removed) {
  const out = [...new Set(removed || [])]
  const invs = new Set()
  for (const m of members || []) {
    // Only from the helper the owner approved: a device admitted on a
    // voucher (`via`) going does not take the helper with it.
    if (m && out.includes(m.pubkey) && m.role === 'helper' && !m.via && typeof m.inv === 'string') invs.add(m.inv)
  }
  for (const m of members || []) {
    if (!m || m.role !== 'helper' || m.removed === true || !invs.has(m.inv)) continue
    if (!out.includes(m.pubkey)) out.push(m.pubkey)
  }
  return out
}

module.exports = {
  expandRemoved,
  MOVED_KEY,
  MOVE_WAIT_MS,
  sealFor,
  openSealed,
  buildMoved,
  validMovedShape,
  readMoved,
  copies,
  copiedRow,
  signRejoin,
  validRejoin,
  decideRejoin,
  stillPending,
}
