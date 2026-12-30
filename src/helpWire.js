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

const { signValue, verifyValue, verifyValueWithSigner } = require('@peerloom/core/records')
const { parseHelpLink } = require('./shareLink')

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
//   full      a helper's other device: the helper already has 4 other devices
//             admitted (proposals/2026-12-04-helper-linked-device-writes.md)
const ANSWERS = ['waiting', 'approved', 'declined', 'expired', 'used', 'gone', 'full']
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

// A helper link ended without anyone being let in, so the care log moves to a
// fresh base (src/careMove.js), as after Stop helping. Pure.
//   invites  the profile's helper: rows    groupId  the care base in use
//   me       this device
// Returns { why: 'cancelled' | 'declined' | 'expired', linkUntil } or null.
// A move ends every link made for the base, so it waits while another one is
// open or someone waits for an answer. One device does it: the one that
// cancelled or declined, or the one that made a link that ran out. After an
// hour any other may, for a phone that is off or has an older version.
const OTHER_DEVICE_MS = 60 * 60 * 1000
function endedLink (invites, { groupId, me, now = Date.now() }) {
  const ended = []
  let linkUntil = 0
  for (const r of invites || []) {
    let link
    try { link = parseHelpLink(r.link) } catch { continue }
    if (link.groupId !== groupId) continue
    const view = inviteView(r, now)
    if (view === 'open' || view === 'waiting') return null
    if (r.expiresAt > linkUntil) linkUntil = r.expiresAt
    if (view === 'expired') ended.push({ why: 'expired', at: r.expiresAt, by: link.owner })
    else if (r.state === 'declined') ended.push({ why: r.request ? 'declined' : 'cancelled', at: r.endedAt, by: r.pubkey })
  }
  const mine = ended.find((e) => e.by === me || now - e.at > OTHER_DEVICE_MS)
  return mine ? { why: mine.why, linkUntil } : null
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

// --- a helper's other devices -----------------------------------------------------
//
// proposals/2026-12-04-helper-linked-device-writes.md. Ben's phone A is the
// helper the owner approved; his tablet B is another of his own devices.
//
//   voucher  { type: 'helpVoucher', v: 1, groupId, inv, helper: A, device: B,
//              writerKey: B's writer key on this base, ts, exp: ts + 30 days, sig }
//            signed by A, kept on A's helping:{groupId} row as devices[B]
//   device   { type: 'helpDevice', v: 1, groupId, inv, pubkey: B, writerKey, ts, sig }
//            signed by B, sent to an owner device as { t: 'device', req, voucher }
//   off      { type: 'helpDeviceOff', v: 1, groupId, inv, helper: A, device: B, ts, sig }
//            signed by A when Ben removes B, sent as { t: 'deviceOff', off }
//   offOk    { type: 'helpDeviceOffOk', v: 1, groupId, inv, device: B, pubkey, ts, sig }
//            signed by an owner device, sent as { t: 'deviceOffOk', ok }
//
// The owner admits a vouched device with no prompt (decideDevice), as a helper
// with the same inv and `via: A` on its member row. At most MAX_HELPER_DEVICES
// such devices per helper.

// Rollback switch. Off: owners ignore `device`, helpers sign no vouchers and
// devices do not ask. deviceOff and removal by inv stay on. Read at call time,
// so a test can turn it off on one phone.
const HELPER_DEVICES = true
const MAX_HELPER_DEVICES = 4
const VOUCHER_TTL_MS = 30 * 24 * 60 * 60 * 1000
// A signs again when a voucher has less than this left and B is not admitted.
const VOUCHER_RENEW_MS = 15 * 24 * 60 * 60 * 1000
// How long A keeps telling the owner a device is off without an answer.
const DEVICE_OFF_MAX_MS = 30 * 24 * 60 * 60 * 1000

function signVoucher ({ groupId, inv, device, writerKey, ts = Date.now() }, identity, helperHex) {
  return signValue({ type: 'helpVoucher', v: 1, groupId, inv, helper: helperHex, device, writerKey, ts, exp: ts + VOUCHER_TTL_MS }, identity.secretKey)
}

// A well formed voucher for this care base, signed by its `helper`. Expiry is
// checked by decideDevice, so an expired one still reads as a voucher.
function validVoucher (v, groupId, now = Date.now()) {
  return !!(v && typeof v === 'object' &&
    v.type === 'helpVoucher' && v.v === 1 &&
    v.groupId === groupId && isHex32(v.inv) &&
    isHex64(v.helper) && isHex64(v.device) && isHex64(v.writerKey) &&
    typeof v.ts === 'number' && typeof v.exp === 'number' &&
    v.exp > v.ts && v.exp - v.ts <= VOUCHER_TTL_MS &&
    v.ts <= now + FUTURE_TOLERANCE_MS &&
    verifyValueWithSigner(v, 'helper'))
}

function signDeviceRequest ({ groupId, inv, writerKey, ts = Date.now() }, identity, pubkeyHex) {
  return signValue({ type: 'helpDevice', v: 1, groupId, inv, pubkey: pubkeyHex, writerKey, ts }, identity.secretKey)
}

function validDeviceRequest (req, groupId, now = Date.now()) {
  return !!(req && typeof req === 'object' &&
    req.type === 'helpDevice' && req.v === 1 &&
    req.groupId === groupId && isHex32(req.inv) &&
    isHex64(req.pubkey) && isHex64(req.writerKey) &&
    typeof req.ts === 'number' && req.ts <= now + FUTURE_TOLERANCE_MS &&
    verifyValue(req))
}

function signDeviceOff ({ groupId, inv, device, ts = Date.now() }, identity, helperHex) {
  return signValue({ type: 'helpDeviceOff', v: 1, groupId, inv, helper: helperHex, device, ts }, identity.secretKey)
}

function validDeviceOff (off, groupId, now = Date.now()) {
  return !!(off && typeof off === 'object' &&
    off.type === 'helpDeviceOff' && off.v === 1 &&
    off.groupId === groupId && isHex32(off.inv) &&
    isHex64(off.helper) && isHex64(off.device) &&
    typeof off.ts === 'number' && off.ts <= now + FUTURE_TOLERANCE_MS &&
    verifyValueWithSigner(off, 'helper'))
}

function signDeviceOffOk ({ groupId, inv, device, ts = Date.now() }, identity, pubkeyHex) {
  return signValue({ type: 'helpDeviceOffOk', v: 1, groupId, inv, device, pubkey: pubkeyHex, ts }, identity.secretKey)
}

// A well formed answer to A's off for this device. The caller checks that
// `pubkey` is an owner of the care base.
function validDeviceOffOk (ok, groupId, inv, device) {
  return !!(ok && typeof ok === 'object' &&
    ok.type === 'helpDeviceOffOk' && ok.v === 1 &&
    ok.groupId === groupId && isHex32(inv) && ok.inv === inv &&
    isHex64(device) && ok.device === device && isHex64(ok.pubkey) &&
    typeof ok.ts === 'number' && verifyValue(ok))
}

// Is this member row an active helper admitted through `inv`?
const activeHelper = (m, inv) => !!(m && m.role === 'helper' && m.removed !== true && m.inv === inv)

// The owner's checks 1 to 4, shared by `device` and `deviceOff`. Returns a
// refusal { answer, reason } or null when they hold.
//   groupId         the channel's care base
//   currentGroupId  the base the owner's profile uses now
//   helperMember    the member row of voucher.helper / off.helper
//   invite          the owner's helper:{profileId}:{inv} row
function helperChecks ({ inv, helper, groupId, currentGroupId, helperMember, invite }) {
  if (groupId !== currentGroupId) return { answer: 'gone', reason: 'old-base' }
  if (!activeHelper(helperMember, inv) || helperMember.pubkey !== helper) return { answer: 'gone', reason: 'helper-gone' }
  // A device admitted on a voucher is not the helper: it can vouch for no
  // one and send no off (proposals/2026-12-04-removing-a-helper-device-from-
  // another.md, the smaller fixes).
  if (helperMember.via) return { answer: 'gone', reason: 'vouched-helper' }
  if (!invite || invite.state !== 'approved' || invite.inv !== inv) return { answer: 'gone', reason: 'invite' }
  return null
}

// What an owner device does with { t: 'device', req, voucher }. Pure.
//   deviceMember  B's member row on this base (or null)
//   viaCount      active helper members with via === voucher.helper
// Returns { admit, answer, reason }. answer null: send nothing (a request that
// does not even verify gets no signed reply).
function decideDevice ({ req, voucher, groupId, currentGroupId, helperMember, invite, deviceMember, viaCount, now = Date.now() }) {
  // 1. Both signatures, bound to each other, this channel and one invite.
  if (!validDeviceRequest(req, groupId, now)) return { admit: false, answer: null, reason: 'bad-request' }
  if (!validVoucher(voucher, groupId, now)) return { admit: false, answer: null, reason: 'bad-voucher' }
  if (voucher.device !== req.pubkey || voucher.writerKey !== req.writerKey || voucher.inv !== req.inv) return { admit: false, answer: null, reason: 'mismatch' }
  // 3. Not expired (the future check is in the two valid* calls).
  if (!(now < voucher.exp)) return { admit: false, answer: 'expired', reason: 'expired' }
  // 2 and 4. The current base; the voucher's signer an approved helper there.
  const refused = helperChecks({ inv: voucher.inv, helper: voucher.helper, groupId, currentGroupId, helperMember, invite })
  if (refused) return { admit: false, ...refused }
  // 5. Another device, and not one of the owner's.
  if (req.pubkey === voucher.helper) return { admit: false, answer: 'used', reason: 'self' }
  if (deviceMember && deviceMember.role === 'owner') return { admit: false, answer: 'used', reason: 'owner' }
  // 6. B's member row.
  if (deviceMember) {
    if (deviceMember.removed === true) return { admit: false, answer: 'gone', reason: 'removed' }
    if (deviceMember.writerKey === req.writerKey) return { admit: false, answer: 'approved', reason: 'already' }
    return { admit: false, answer: 'used', reason: 'other-key' }
  }
  // 7. The cap.
  if (!(viaCount < MAX_HELPER_DEVICES)) return { admit: false, answer: 'full', reason: 'full' }
  return { admit: true, answer: 'approved', reason: 'admit' }
}

// What an owner device does with { t: 'deviceOff', off }. Pure.
// Returns { revoke, ok, reason }: revoke B's member row and writer; ok: answer
// with deviceOffOk so A stops sending. A helper already gone answers ok, since
// removing them took every device with them. An old base gets no answer: A
// sends again on the base it follows next.
function decideDeviceOff ({ off, groupId, currentGroupId, helperMember, invite, deviceMember, now = Date.now() }) {
  if (!validDeviceOff(off, groupId, now)) return { revoke: false, ok: false, reason: 'bad-off' }
  const refused = helperChecks({ inv: off.inv, helper: off.helper, groupId, currentGroupId, helperMember, invite })
  if (refused) return { revoke: false, ok: refused.reason !== 'old-base', reason: refused.reason }
  if (deviceMember && deviceMember.role === 'helper' && deviceMember.removed !== true && deviceMember.via === off.helper) return { revoke: true, ok: true, reason: 'off' }
  return { revoke: false, ok: true, reason: 'not-a-member' }
}

// Does A need to sign (again) for device B? `voucher` is what A's row holds
// for B, `admitted` whether B's member row already names this writer key.
function needsVoucher (voucher, { groupId, inv, writerKey, admitted, now = Date.now() }) {
  if (!voucher || voucher.groupId !== groupId || voucher.inv !== inv || voucher.writerKey !== writerKey) return true
  if (admitted) return false
  return voucher.exp - now < VOUCHER_RENEW_MS
}

// --- removing the helper's device from another of their devices ------------------
//
// proposals/2026-12-04-removing-a-helper-device-from-another.md. Ben removes
// his phone A (the helper the owner approved) from his tablet B or any other
// device. The remaining device that was admitted earliest on A's voucher
// tells the owner:
//
//   anchorOff  { type: 'helpAnchorOff', v: 1, groupId, inv, removed: A, by: B, ts, sig }
//              signed by B, sent as { t: 'anchorOff', off }
//   anchorOk   { type: 'helpAnchorOk', v: 1, groupId, inv, removed: A, pubkey, ts, sig }
//              signed by an owner device, sent as { t: 'anchorOffOk', ok }
//
// The owner then makes B the helper: B's member row loses `via`, every other
// device on A's voucher gets `via: B`, A's row is removed with `replacedBy: B`
// and A's writer is revoked. No move.

// Rollback switch. Off: no device sends anchorOff and owners ignore it.
// Read at call time, so a test can turn it off on one phone.
const HELPER_REANCHOR = true
// How long B keeps telling the owner without an answer.
const ANCHOR_OFF_MAX_MS = 30 * 24 * 60 * 60 * 1000

function signAnchorOff ({ groupId, inv, removed, ts = Date.now() }, identity, byHex) {
  return signValue({ type: 'helpAnchorOff', v: 1, groupId, inv, removed, by: byHex, ts }, identity.secretKey)
}

function validAnchorOff (off, groupId, now = Date.now()) {
  return !!(off && typeof off === 'object' &&
    off.type === 'helpAnchorOff' && off.v === 1 &&
    off.groupId === groupId && isHex32(off.inv) &&
    isHex64(off.removed) && isHex64(off.by) && off.removed !== off.by &&
    typeof off.ts === 'number' && off.ts <= now + FUTURE_TOLERANCE_MS &&
    verifyValueWithSigner(off, 'by'))
}

function signAnchorOk ({ groupId, inv, removed, ts = Date.now() }, identity, pubkeyHex) {
  return signValue({ type: 'helpAnchorOk', v: 1, groupId, inv, removed, pubkey: pubkeyHex, ts }, identity.secretKey)
}

// A well formed answer to B's anchorOff. The caller checks that `pubkey` is
// an owner of the care base.
function validAnchorOk (ok, groupId, inv, removed) {
  return !!(ok && typeof ok === 'object' &&
    ok.type === 'helpAnchorOk' && ok.v === 1 &&
    ok.groupId === groupId && isHex32(inv) && ok.inv === inv &&
    isHex64(removed) && ok.removed === removed && isHex64(ok.pubkey) &&
    typeof ok.ts === 'number' && verifyValue(ok))
}

// What an owner device does with { t: 'anchorOff', off }. Pure.
//   removedMember  A's member row (off.removed)
//   byMember       B's member row (off.by)
//   invite         the owner's helper:{profileId}:{inv} row
// Returns { reanchor, ok, reason }: reanchor makes B the helper; ok answers
// so B stops sending. A refusal that will not change on a resend answers ok.
function decideAnchorOff ({ off, groupId, currentGroupId, removedMember, byMember, invite, now = Date.now() }) {
  if (!validAnchorOff(off, groupId, now)) return { reanchor: false, ok: false, reason: 'bad-off' }
  if (groupId !== currentGroupId) return { reanchor: false, ok: false, reason: 'old-base' }
  // Already done (by this off or by another device's): change nothing.
  if (removedMember && removedMember.removed === true && isHex64(removedMember.replacedBy)) {
    return { reanchor: false, ok: true, reason: removedMember.replacedBy === off.by ? 'already' : 'replaced' }
  }
  // A must be the helper the owner approved, still active, on this invite.
  if (!activeHelper(removedMember, off.inv) || removedMember.pubkey !== off.removed || removedMember.via) return { reanchor: false, ok: true, reason: 'helper-gone' }
  if (!invite || invite.state !== 'approved' || invite.inv !== off.inv) return { reanchor: false, ok: true, reason: 'invite' }
  // B must be an admitted device on A's voucher.
  if (!activeHelper(byMember, off.inv) || byMember.pubkey !== off.by || byMember.via !== off.removed || !isHex64(byMember.writerKey)) return { reanchor: false, ok: false, reason: 'not-vouched' }
  return { reanchor: true, ok: true, reason: 'reanchor' }
}

// Which of the helper's remaining devices takes over when `maker` (the
// helper the owner approved) was removed from the person's devices: the
// admitted device on its voucher with the earliest addedAt, pubkey breaking
// a tie, among `own` (the person's active devices, this one included).
// Pure; returns a pubkey or null when none is admitted.
function pickAnchor ({ maker, inv, members, own }) {
  const c = (members || []).filter((m) => activeHelper(m, inv) && m.via === maker && isHex64(m.writerKey) && own.has(m.pubkey) && m.pubkey !== maker)
  c.sort((a, b) => ((a.addedAt || 0) - (b.addedAt || 0)) || (a.pubkey < b.pubkey ? -1 : a.pubkey > b.pubkey ? 1 : 0))
  return c.length ? c[0].pubkey : null
}

// The short key prefixes the RCA lines use.
const short = (s) => String(s || '').slice(0, 8)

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
  endedLink,
  joinerState,
  cleanName,
  HELPER_DEVICES,
  MAX_HELPER_DEVICES,
  VOUCHER_TTL_MS,
  VOUCHER_RENEW_MS,
  DEVICE_OFF_MAX_MS,
  signVoucher,
  validVoucher,
  signDeviceRequest,
  validDeviceRequest,
  signDeviceOff,
  validDeviceOff,
  signDeviceOffOk,
  validDeviceOffOk,
  decideDevice,
  decideDeviceOff,
  needsVoucher,
  HELPER_REANCHOR,
  ANCHOR_OFF_MAX_MS,
  signAnchorOff,
  validAnchorOff,
  signAnchorOk,
  validAnchorOk,
  decideAnchorOff,
  pickAnchor,
  short,
}
