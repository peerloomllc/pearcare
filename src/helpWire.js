// "Can help" invites and approval (proposals/2026-11-28-wire-protocol.md section
// 3b, amended 2026-11-29 for sharing slice step 4). Pure rules, so they
// unit-test without a network; src/helpers.js does the I/O.
//
// A helper link carries the care base keys and an invite id `inv`. The joiner
// mounts the care base (it can read it, as the link allows), but it is not a
// writer, so it can write nothing. To ask, it sends the owner's device a signed
// request over a small Protomux channel ('pearcare/help/1', one per care base)
// on the same swarm connection core uses:
//
//   request { type: 'helpRequest', groupId, inv, writerKey, pubkey, displayName, ts, v: 1, sig }
//     signed by the joiner's identity (`pubkey`); writerKey is its Autobase
//     writer key for this care base
//   answer  { type: 'helpAnswer', groupId, inv, state, pubkey, ts, v: 1, sig }
//     signed by an owner device; state is one of ANSWERS
//
// The owner's device keeps each invite as a personal base row
// helper:{profileId}:{inv} (device-local data for the person's own devices).
// The first valid request binds the invite to that joiner; any other joiner
// with the same inv is refused ('used'). A request after 24 hours is refused
// ('expired'). Nothing is written to the care base until an owner approves.

const { signValue, verifyValue } = require('@peerloom/core/records')

const PROTOCOL = 'pearcare/help/1'
const INVITE_TTL_MS = 24 * 60 * 60 * 1000
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000
// What an owner device tells a joiner.
//   waiting   the owner has not answered yet
//   approved  the owner said yes (the joiner also sees its member row arrive)
//   declined  the owner said no
//   expired   the request came more than 24 hours after the link was made
//   used      someone else already asked with this link
//   gone      the owner's phone does not know this invite (cancelled or removed)
const ANSWERS = ['waiting', 'approved', 'declined', 'expired', 'used', 'gone']
// The states of an invite row on the owner's devices.
//   open      made, nobody has asked yet
//   waiting   bound to one joiner, not answered
//   approved  the joiner was admitted as a helper
//   declined  the owner said no, or cancelled an unused invite
//   removed   the helper was approved and later removed
//   left      the helper left on their own phone (proposals/2026-11-30-helper-
//             leaves.md); shown as "stopped helping" until dismissed
const INVITE_STATES = ['open', 'waiting', 'approved', 'declined', 'removed', 'left']

const isHex32 = (s) => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s)
const isHex64 = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
const cleanName = (s) => String(s == null ? '' : s).trim().slice(0, 80)

function signRequest ({ groupId, inv, writerKey, displayName = '', ts = Date.now() }, identity, pubkeyHex) {
  return signValue({ type: 'helpRequest', groupId, inv, writerKey, pubkey: pubkeyHex, displayName: cleanName(displayName), ts, v: 1 }, identity.secretKey)
}

// A well formed request for this care base, signed by its `pubkey`.
function validRequest (req, groupId, now = Date.now()) {
  return !!(req && typeof req === 'object' &&
    req.type === 'helpRequest' && req.v === 1 &&
    req.groupId === groupId &&
    isHex32(req.inv) && isHex64(req.writerKey) && isHex64(req.pubkey) &&
    typeof req.displayName === 'string' && req.displayName.length <= 80 &&
    typeof req.ts === 'number' && req.ts <= now + FUTURE_TOLERANCE_MS &&
    verifyValue(req))
}

// A helper leaving on their own phone tells the owner over the help channel:
//   left  { type: 'helpLeft', groupId, inv, pubkey, ts, v: 1, sig }  signed by the helper
//   ok    { type: 'helpLeftOk', groupId, inv, pubkey, ts, v: 1, sig }  signed by an owner
//         device (sent as { t: 'leftOk', ok }), so the helper can drop the base
// `inv` is the invite the helper was admitted through. The owner acts only if
// it is the one on the helper's member row, so a kept copy cannot remove them
// after they come back with a new invite (proposals/2026-11-30-left-message-replay.md).
function signLeft ({ groupId, inv, ts = Date.now() }, identity, pubkeyHex) {
  return signValue({ type: 'helpLeft', groupId, inv, pubkey: pubkeyHex, ts, v: 1 }, identity.secretKey)
}
function validLeft (left, groupId, now = Date.now()) {
  return !!(left && typeof left === 'object' &&
    left.type === 'helpLeft' && left.v === 1 &&
    left.groupId === groupId && isHex32(left.inv) && isHex64(left.pubkey) &&
    typeof left.ts === 'number' && left.ts <= now + FUTURE_TOLERANCE_MS &&
    verifyValue(left))
}
function signLeftOk ({ groupId, inv, ts = Date.now() }, identity, pubkeyHex) {
  return signValue({ type: 'helpLeftOk', groupId, inv, pubkey: pubkeyHex, ts, v: 1 }, identity.secretKey)
}
// A well formed answer to this helper's left. The caller checks that `pubkey`
// is an owner of the care base.
function validLeftOk (ok, groupId, inv) {
  return !!(ok && typeof ok === 'object' &&
    ok.type === 'helpLeftOk' && ok.v === 1 &&
    ok.groupId === groupId && isHex32(inv) && ok.inv === inv && isHex64(ok.pubkey) &&
    typeof ok.ts === 'number' && verifyValue(ok))
}

function signAnswer ({ groupId, inv, state, ts = Date.now() }, identity, pubkeyHex) {
  return signValue({ type: 'helpAnswer', groupId, inv, state, pubkey: pubkeyHex, ts, v: 1 }, identity.secretKey)
}

// A well formed answer for this joiner's invite. The caller checks that
// `pubkey` is an owner of the care base.
function validAnswer (ans, groupId, inv) {
  return !!(ans && typeof ans === 'object' &&
    ans.type === 'helpAnswer' && ans.v === 1 &&
    ans.groupId === groupId && ans.inv === inv &&
    ANSWERS.includes(ans.state) && isHex64(ans.pubkey) &&
    typeof ans.ts === 'number' && verifyValue(ans))
}

// What an owner device does with a valid request, given the invite row it
// names (or null). Pure.
//   { bind: true, answer: 'waiting' }   record this joiner on the invite
//   { bind: false, answer }             change nothing, tell them `answer`
// Single use: once bound, only the same joiner (same pubkey and writer key)
// gets the invite's state back; anyone else gets 'used'. Expiry only matters
// before binding: a request that arrived in time stays waiting until the owner
// answers.
function decideRequest (invite, req, now = Date.now()) {
  if (!invite || !INVITE_STATES.includes(invite.state)) return { bind: false, answer: 'gone' }
  const bound = invite.request
  if (bound) {
    if (bound.pubkey !== req.pubkey || bound.writerKey !== req.writerKey) return { bind: false, answer: 'used' }
    if (invite.state === 'approved') return { bind: false, answer: 'approved' }
    if (invite.state === 'declined') return { bind: false, answer: 'declined' }
    if (invite.state === 'removed') return { bind: false, answer: 'gone' }
    return { bind: false, answer: 'waiting' }
  }
  if (invite.state !== 'open') return { bind: false, answer: invite.state === 'declined' ? 'declined' : 'gone' }
  if (!(now <= invite.expiresAt)) return { bind: false, answer: 'expired' }
  return { bind: true, answer: 'waiting' }
}

// The invite as the owner's Sharing list shows it.
//   open      "Has not opened the invite yet" (or 'expired' once it ran out)
//   waiting   "Ben wants to help"
//   helping   approved and still a member
//   ended     declined, removed or ran out: not shown
function inviteView (invite, now = Date.now()) {
  if (!invite) return 'ended'
  if (invite.state === 'open') return now <= invite.expiresAt ? 'open' : 'expired'
  if (invite.state === 'waiting') return 'waiting'
  if (invite.state === 'approved') return 'helping'
  if (invite.state === 'left') return 'left'
  return 'ended'
}

// Where a joiner stands, from what this phone holds. Pure.
//   row       the helping:{groupId} personal row
//   member    the joiner's member row in the care base (or null)
//   writable  whether this phone is a writer on the care base yet
// Returns 'helping' | 'waiting' | 'declined' | 'expired' | 'used' | 'gone' |
// 'removed' | 'moving'.
// 'moving' (step 5): the profile moved to a fresh care base and this phone
// followed (row.movedFrom), but is not a writer there yet. The old base stays
// the one shown until then.
function joinerState ({ row, member, writable }) {
  if (row && row.movedFrom && !writable && !(member && member.removed === true)) return 'moving'
  if (member && member.role === 'helper') {
    if (member.removed === true) return 'removed'
    if (writable) return 'helping'
    return 'waiting'
  }
  const a = row && row.answer
  if (a === 'declined' || a === 'expired' || a === 'used' || a === 'gone') return a
  return 'waiting'
}

module.exports = {
  PROTOCOL,
  INVITE_TTL_MS,
  ANSWERS,
  INVITE_STATES,
  signRequest,
  validRequest,
  signLeft,
  validLeft,
  signLeftOk,
  validLeftOk,
  signAnswer,
  validAnswer,
  decideRequest,
  inviteView,
  joinerState,
  cleanName,
}
