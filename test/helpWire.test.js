// "Can help" rules (src/helpWire.js), the helper link grammar (src/shareLink.js)
// and the helper's reminder wording (src/voices.js).

const test = require('node:test')
const assert = require('node:assert/strict')
const b4a = require('b4a')
const { generateKeypair } = require('@peerloom/core/identity')
const hw = require('../src/helpWire')
const { encodeHelpLink, parseHelpLink, isHelpLink, helpLinkExpired, parseSeeLink, encodeSeeLink, HELP_TTL_MS } = require('../src/shareLink')
const { helperReminder } = require('../src/voices')
const { remindOn } = require('../src/careProfiles')

const hex = (k) => b4a.toString(k.publicKey, 'hex')
const H = (ch) => ch.repeat(64)
const GID = 'AbC-_1234567890abcdefghijklmnopqrstuvwxyzAB'
const INV = 'ab'.repeat(16)
const NOW = 1_800_000_000_000
const joiner = generateKeypair()
const other = generateKeypair()
const owner = generateKeypair()

const fields = { bootstrap: H('a'), encryptionKey: H('b'), groupId: GID, groupKey: H('c'), inv: INV, owner: H('d'), ts: NOW }

test('helper link: round trip with the keys in the fragment, every scheme', () => {
  const link = encodeHelpLink(fields)
  assert.ok(link.startsWith('https://peerloomllc.com/care/help#base='))
  assert.ok(!link.includes('?'))
  assert.ok(isHelpLink(link))
  assert.deepEqual(parseHelpLink(link), fields)
  assert.deepEqual(parseHelpLink(link.replace('https://peerloomllc.com/care', 'pear://pearcare')), fields)
  assert.deepEqual(parseHelpLink(link.replace('https://peerloomllc.com/care/help', 'pearcare://help')), fields)
})

test('helper link: missing fields and other links are refused; a see link never reads as a help link', () => {
  const link = encodeHelpLink(fields)
  assert.throws(() => parseHelpLink(link.replace(/&inv=[0-9a-f]+/, '')), /incomplete/)
  assert.throws(() => parseHelpLink(link.replace(/inv=[0-9a-f]+/, 'inv=xyz')), /incomplete/)
  assert.throws(() => parseHelpLink(link.replace(/&ts=\d+/, '')), /incomplete/)
  assert.throws(() => encodeHelpLink({ ...fields, inv: 'short' }), /bad helper invite/)
  const see = encodeSeeLink({ ...fields })
  assert.throws(() => parseHelpLink(see), /not a PearCare helper link/)
  assert.equal(isHelpLink(see), false)
  // And a help link is not a viewer link (it carries inv).
  assert.throws(() => parseSeeLink(link), /not a PearCare sharing link/)
  assert.throws(() => parseSeeLink(link.replace('/help', '/see')), /not a viewer link/)
  assert.equal(isHelpLink('https://peerloomllc.com/care/helpers#x'), false)
})

test('helper link: usable for 24 hours', () => {
  assert.equal(helpLinkExpired(fields, NOW), false)
  assert.equal(helpLinkExpired(fields, NOW + HELP_TTL_MS), false)
  assert.equal(helpLinkExpired(fields, NOW + HELP_TTL_MS + 1), true)
  assert.equal(helpLinkExpired({ ...fields, ts: NOW + 10 * 60 * 1000 }, NOW), true, 'made in the future')
})

const request = (kp, extra = {}) => hw.signRequest({ groupId: GID, inv: INV, writerKey: H('e'), displayName: 'Ben', ts: NOW, ...extra }, kp, hex(kp))

test('requests: signed by the joiner, for this care base, well formed', () => {
  const r = request(joiner)
  assert.equal(hw.validRequest(r, GID, NOW), true)
  assert.equal(hw.validRequest(r, 'other-group-id-0000000000', NOW), false)
  assert.equal(hw.validRequest({ ...r, displayName: 'Eve' }, GID, NOW), false, 'tampered')
  assert.equal(hw.validRequest({ ...r, pubkey: hex(other) }, GID, NOW), false, 'someone else')
  assert.equal(hw.validRequest(request(joiner, { writerKey: 'nope' }), GID, NOW), false)
  assert.equal(hw.validRequest(request(joiner, { ts: NOW + 10 * 60 * 1000 }), GID, NOW), false, 'from the future')
  assert.equal(hw.validRequest(null, GID, NOW), false)
})

test('answers: signed, for this invite, a known state', () => {
  const a = hw.signAnswer({ groupId: GID, inv: INV, state: 'declined', ts: NOW }, owner, hex(owner))
  assert.equal(hw.validAnswer(a, GID, INV), true)
  assert.equal(hw.validAnswer(a, GID, 'cd'.repeat(16)), false)
  assert.equal(hw.validAnswer({ ...a, state: 'approved' }, GID, INV), false, 'tampered')
  assert.equal(hw.validAnswer(hw.signAnswer({ groupId: GID, inv: INV, state: 'maybe', ts: NOW }, owner, hex(owner)), GID, INV), false)
})

const invite = (extra = {}) => ({ inv: INV, profileId: 'p', groupId: GID, label: 'Ben', createdAt: NOW, expiresAt: NOW + HELP_TTL_MS, state: 'open', ...extra })

test('decideRequest: the first request binds the invite; it is single use', () => {
  const r = request(joiner)
  assert.deepEqual(hw.decideRequest(invite(), r, NOW), { bind: true, answer: 'waiting' })
  const bound = invite({ state: 'waiting', request: { pubkey: hex(joiner), writerKey: H('e'), displayName: 'Ben' } })
  assert.deepEqual(hw.decideRequest(bound, r, NOW), { bind: false, answer: 'waiting' }, 'the same person asking again')
  assert.deepEqual(hw.decideRequest(bound, request(other), NOW), { bind: false, answer: 'used' }, 'a second person')
  assert.deepEqual(hw.decideRequest(bound, request(joiner, { writerKey: H('f') }), NOW), { bind: false, answer: 'used' }, 'same person, another writer key')
  assert.deepEqual(hw.decideRequest({ ...bound, state: 'approved' }, r, NOW), { bind: false, answer: 'approved' })
  assert.deepEqual(hw.decideRequest({ ...bound, state: 'declined' }, r, NOW), { bind: false, answer: 'declined' })
  assert.deepEqual(hw.decideRequest({ ...bound, state: 'removed' }, r, NOW), { bind: false, answer: 'gone' })
  assert.deepEqual(hw.decideRequest({ ...bound, state: 'approved' }, request(other), NOW), { bind: false, answer: 'used' })
})

test('decideRequest: 24 hours to ask; an answer may come later; unknown and cancelled invites', () => {
  const r = request(joiner)
  assert.deepEqual(hw.decideRequest(invite(), r, NOW + HELP_TTL_MS + 1), { bind: false, answer: 'expired' })
  const bound = invite({ state: 'waiting', request: { pubkey: hex(joiner), writerKey: H('e') } })
  assert.deepEqual(hw.decideRequest(bound, r, NOW + HELP_TTL_MS + 1), { bind: false, answer: 'waiting' }, 'asked in time, still waiting')
  assert.deepEqual(hw.decideRequest(null, r, NOW), { bind: false, answer: 'gone' })
  assert.deepEqual(hw.decideRequest(invite({ state: 'declined' }), r, NOW), { bind: false, answer: 'declined' }, 'cancelled before use')
  assert.deepEqual(hw.decideRequest(invite({ state: 'bogus' }), r, NOW), { bind: false, answer: 'gone' })
})

test('inviteView: what the owner list shows', () => {
  assert.equal(hw.inviteView(invite(), NOW), 'open')
  assert.equal(hw.inviteView(invite(), NOW + HELP_TTL_MS + 1), 'expired')
  assert.equal(hw.inviteView(invite({ state: 'waiting' }), NOW + HELP_TTL_MS + 1), 'waiting')
  assert.equal(hw.inviteView(invite({ state: 'approved' }), NOW), 'helping')
  for (const s of ['declined', 'removed']) assert.equal(hw.inviteView(invite({ state: s }), NOW), 'ended')
  assert.equal(hw.inviteView(null, NOW), 'ended')
})

test('joinerState: where the helper stands', () => {
  const member = { role: 'helper' }
  assert.equal(hw.joinerState({ row: {}, member: null, writable: false }), 'waiting')
  assert.equal(hw.joinerState({ row: { answer: 'approved' }, member: null, writable: false }), 'waiting', 'approved but not arrived yet')
  assert.equal(hw.joinerState({ row: {}, member, writable: false }), 'waiting', 'member row here, admission not yet')
  assert.equal(hw.joinerState({ row: {}, member, writable: true }), 'helping')
  assert.equal(hw.joinerState({ row: {}, member: { ...member, removed: true }, writable: true }), 'removed')
  for (const a of ['declined', 'expired', 'used', 'gone']) assert.equal(hw.joinerState({ row: { answer: a }, member: null, writable: false }), a)
  assert.equal(hw.joinerState({ row: {}, member: { role: 'owner' }, writable: true }), 'waiting', 'an owner row is not a helper row')
})

test('reminders: own profiles ring by default, helped ones only with Remind me too', () => {
  assert.equal(remindOn({}, { id: 'p', own: true }), true)
  assert.equal(remindOn({}, { id: 'g', own: false }), false)
  assert.equal(remindOn({ g: { on: true } }, { id: 'g', own: false }), true)
  assert.equal(remindOn({ p: { on: false } }, { id: 'p', own: true }), false)
})

test('a reminder on a helper phone names the person and uses no voice', () => {
  assert.deepEqual(helperReminder({ type: 'pill', person: 'Rose', pill: 'Heart pill' }), { title: 'Rose: Heart pill', body: "Time for Rose's Heart pill." })
  assert.deepEqual(helperReminder({ type: 'pill', person: '', pill: '' }), { title: 'Pills', body: 'Time for their pills.' })
  assert.deepEqual(helperReminder({ type: 'move', person: 'Rose' }), { title: 'Rose: Time to move', body: 'Time for Rose to move.' })
  assert.deepEqual(helperReminder({ type: 'eat', person: '' }), { title: 'Protein check', body: 'Time for their protein check.' })
  for (const t of ['pill', 'move', 'eat', 'check']) {
    const r = helperReminder({ type: t, person: 'Rose', pill: 'X' })
    assert.ok(!/\u2014/.test(r.title + r.body), 'no em dashes')
  }
})

test('signLeft / validLeft: signed by the helper, bound to the base and the invite', () => {
  const sodium = require('sodium-universal')
  const pk = Buffer.alloc(32); const sk = Buffer.alloc(64)
  sodium.crypto_sign_keypair(pk, sk)
  const pub = pk.toString('hex')
  const hwm = require('../src/helpWire')
  const INV = 'ab'.repeat(16)
  const left = hwm.signLeft({ groupId: 'g1', inv: INV }, { secretKey: sk }, pub)
  assert.equal(hwm.validLeft(left, 'g1'), true)
  assert.equal(left.inv, INV)
  assert.equal(hwm.validLeft(left, 'g2'), false, 'another base')
  assert.equal(hwm.validLeft({ ...left, inv: 'cd'.repeat(16) }, 'g1'), false, 'inv changed after signing')
  assert.equal(hwm.validLeft(hwm.signLeft({ groupId: 'g1' }, { secretKey: sk }, pub), 'g1'), false, 'no inv')
  assert.equal(hwm.validLeft({ ...left, pubkey: '0'.repeat(64) }, 'g1'), false, 'not their signature')
  assert.equal(hwm.validLeft({ ...left, ts: Date.now() + 3600000 }, 'g1'), false, 'from the future')

  const ok = hwm.signLeftOk({ groupId: 'g1', inv: INV }, { secretKey: sk }, pub)
  assert.equal(hwm.validLeftOk(ok, 'g1', INV), true)
  assert.equal(hwm.validLeftOk(ok, 'g2', INV), false, 'another base')
  assert.equal(hwm.validLeftOk(ok, 'g1', 'cd'.repeat(16)), false, 'another invite')
  assert.equal(hwm.validLeftOk(ok, 'g1', undefined), false, 'no invite to match')
  assert.equal(hwm.validLeftOk({ ...ok, pubkey: '0'.repeat(64) }, 'g1', INV), false, 'not their signature')
  assert.equal(hwm.validLeftOk({ t: 'leftOk', groupId: 'g1' }, 'g1', INV), false, 'the old unsigned shape')
  assert.equal(hwm.inviteView({ state: 'left' }), 'left')
})

// --- a helper's other devices (proposals/2026-12-04-helper-linked-device-writes.md)

const { signValue: signRow } = require('@peerloom/core/records')
const { careDecision } = require('../src/careWire')
const { expandRemoved } = require('../src/moveWire')

const devA = generateKeypair() // the helper the owner approved
const devB = generateKeypair() // the helper's tablet
const devX = generateKeypair() // someone else
const A = hex(devA)
const B = hex(devB)
const WK = 'e'.repeat(64)
const T0 = NOW - 60_000
const DAY = 24 * 60 * 60 * 1000

function scene (over = {}) {
  const voucher = hw.signVoucher({ groupId: GID, inv: INV, device: B, writerKey: WK, ts: T0 }, devA, A)
  const req = hw.signDeviceRequest({ groupId: GID, inv: INV, writerKey: WK, ts: T0 }, devB, B)
  return {
    req,
    voucher,
    groupId: GID,
    currentGroupId: GID,
    helperMember: { pubkey: A, role: 'helper', inv: INV, writerKey: 'f'.repeat(64) },
    invite: { inv: INV, state: 'approved' },
    deviceMember: null,
    viaCount: 0,
    now: NOW,
    ...over,
  }
}
const decide = (over) => hw.decideDevice(scene(over))

test('voucher, request and off: signed, bound to one base, one invite and one device', () => {
  const v = hw.signVoucher({ groupId: GID, inv: INV, device: B, writerKey: WK, ts: T0 }, devA, A)
  assert.deepEqual(Object.keys(v).sort(), ['device', 'exp', 'groupId', 'helper', 'inv', 'sig', 'ts', 'type', 'v', 'writerKey'])
  assert.equal(v.exp, T0 + 30 * DAY)
  assert.equal(hw.validVoucher(v, GID, NOW), true)
  assert.equal(hw.validVoucher(v, 'another-group-id-0000000', NOW), false, 'another base')
  assert.equal(hw.validVoucher({ ...v, device: hex(devX) }, GID, NOW), false, 'device changed after signing')
  assert.equal(hw.validVoucher({ ...v, writerKey: 'd'.repeat(64) }, GID, NOW), false, 'writer key changed')
  assert.equal(hw.validVoucher({ ...v, exp: v.exp + DAY }, GID, NOW), false, 'longer than 30 days')
  assert.equal(hw.validVoucher({ ...v, helper: hex(devX) }, GID, NOW), false, 'not the helper\'s signature')
  const forged = hw.signVoucher({ groupId: GID, inv: INV, device: B, writerKey: WK, ts: T0 }, devX, A)
  assert.equal(hw.validVoucher(forged, GID, NOW), false, 'signed by someone else in the helper\'s name')
  const later = hw.signVoucher({ groupId: GID, inv: INV, device: B, writerKey: WK, ts: NOW + 10 * 60_000 }, devA, A)
  assert.equal(hw.validVoucher(later, GID, NOW), false, 'from the future')

  const r = hw.signDeviceRequest({ groupId: GID, inv: INV, writerKey: WK, ts: T0 }, devB, B)
  assert.equal(hw.validDeviceRequest(r, GID, NOW), true)
  assert.equal(r.pubkey, B)
  assert.equal(hw.validDeviceRequest({ ...r, writerKey: 'd'.repeat(64) }, GID, NOW), false)
  assert.equal(hw.validDeviceRequest(r, 'another-group-id-0000000', NOW), false)

  const off = hw.signDeviceOff({ groupId: GID, inv: INV, device: B, ts: T0 }, devA, A)
  assert.equal(hw.validDeviceOff(off, GID, NOW), true)
  assert.equal(hw.validDeviceOff({ ...off, device: hex(devX) }, GID, NOW), false, 'device changed after signing')
  assert.equal(hw.validDeviceOff(hw.signDeviceOff({ groupId: GID, inv: INV, device: B, ts: T0 }, devX, A), GID, NOW), false, 'not the helper')

  const ok = hw.signDeviceOffOk({ groupId: GID, inv: INV, device: B }, owner, hex(owner))
  assert.equal(hw.validDeviceOffOk(ok, GID, INV, B), true)
  assert.equal(hw.validDeviceOffOk(ok, GID, INV, hex(devX)), false, 'another device')
  assert.equal(hw.validDeviceOffOk(ok, GID, 'cd'.repeat(16), B), false, 'another invite')
  assert.equal(hw.validDeviceOffOk({ ...ok, pubkey: hex(devX) }, GID, INV, B), false, 'not the owner\'s signature')
  assert.ok(hw.ANSWERS.includes('full'))
  assert.equal(hw.HELPER_DEVICES, true, 'on by default')
})

test('decideDevice: a vouched device is admitted; the owner\'s checks refuse the rest', () => {
  assert.deepEqual(decide(), { admit: true, answer: 'approved', reason: 'admit' })
  // Forged voucher (1, 4).
  const forged = hw.signVoucher({ groupId: GID, inv: INV, device: B, writerKey: WK, ts: T0 }, devX, A)
  assert.deepEqual(decide({ voucher: forged }), { admit: false, answer: null, reason: 'bad-voucher' })
  const byStranger = hw.signVoucher({ groupId: GID, inv: INV, device: B, writerKey: WK, ts: T0 }, devX, hex(devX))
  assert.equal(decide({ voucher: byStranger, helperMember: null }).admit, false, 'a stranger vouching')
  assert.equal(decide({ voucher: byStranger, helperMember: null }).reason, 'helper-gone')
  // Request not signed by B, or not matching the voucher (1).
  const reqByX = hw.signDeviceRequest({ groupId: GID, inv: INV, writerKey: WK, ts: T0 }, devX, hex(devX))
  assert.equal(decide({ req: reqByX }).reason, 'mismatch', 'someone else holding B\'s voucher')
  const otherKey = hw.signDeviceRequest({ groupId: GID, inv: INV, writerKey: 'd'.repeat(64), ts: T0 }, devB, B)
  assert.equal(decide({ req: otherKey }).reason, 'mismatch', 'B asking with another writer key')
  const otherInv = hw.signDeviceRequest({ groupId: GID, inv: 'cd'.repeat(16), writerKey: WK, ts: T0 }, devB, B)
  assert.equal(decide({ req: otherInv }).reason, 'mismatch')
  // Voucher sent to another group (1, 2).
  assert.equal(decide({ groupId: 'another-group-id-0000000', currentGroupId: 'another-group-id-0000000' }).reason, 'bad-request')
  // A base the owner moved away from (2): the removed helper's device.
  assert.deepEqual(decide({ currentGroupId: 'the-new-base-group-id-01' }), { admit: false, answer: 'gone', reason: 'old-base' })
  // Expired voucher (3).
  assert.deepEqual(decide({ now: T0 + 30 * DAY }), { admit: false, answer: 'expired', reason: 'expired' })
  assert.equal(decide({ now: T0 + 30 * DAY - 1 }).admit, true)
  // Removed helper's device (4): helper row removed, or another invite.
  assert.equal(decide({ helperMember: { pubkey: A, role: 'helper', inv: INV, removed: true } }).reason, 'helper-gone')
  assert.equal(decide({ helperMember: { pubkey: A, role: 'helper', inv: 'cd'.repeat(16) } }).reason, 'helper-gone')
  assert.equal(decide({ helperMember: { pubkey: A, role: 'owner', inv: INV } }).reason, 'helper-gone')
  assert.equal(decide({ invite: { inv: INV, state: 'removed' } }).reason, 'invite')
  assert.equal(decide({ invite: null }).answer, 'gone')
  // B is the helper itself, or an owner device (5).
  const self = { voucher: hw.signVoucher({ groupId: GID, inv: INV, device: A, writerKey: WK, ts: T0 }, devA, A), req: hw.signDeviceRequest({ groupId: GID, inv: INV, writerKey: WK, ts: T0 }, devA, A) }
  assert.equal(decide(self).reason, 'self')
  assert.equal(decide({ deviceMember: { pubkey: B, role: 'owner' } }).reason, 'owner')
  // B's member row (6): removed never comes back, same key is a repeat,
  // another key is someone else's admission.
  assert.deepEqual(decide({ deviceMember: { pubkey: B, role: 'helper', writerKey: WK, removed: true, via: A } }), { admit: false, answer: 'gone', reason: 'removed' })
  assert.deepEqual(decide({ deviceMember: { pubkey: B, role: 'helper', writerKey: WK, via: A } }), { admit: false, answer: 'approved', reason: 'already' })
  assert.deepEqual(decide({ deviceMember: { pubkey: B, role: 'helper', writerKey: 'd'.repeat(64), via: A } }), { admit: false, answer: 'used', reason: 'other-key' })
})

test('decideDevice: a replayed voucher only re-admits the same device, never after removal or expiry', () => {
  const s = scene()
  // The same voucher and request again, once admitted: approved, nothing written.
  assert.equal(hw.decideDevice({ ...s, deviceMember: { pubkey: B, role: 'helper', writerKey: WK, via: A } }).admit, false)
  // Someone who copied the voucher cannot use it: the request must be B's.
  const req = hw.signDeviceRequest({ groupId: GID, inv: INV, writerKey: WK, ts: T0 }, devX, hex(devX))
  assert.equal(hw.decideDevice({ ...s, req }).admit, false)
  // After the device was removed.
  assert.equal(hw.decideDevice({ ...s, deviceMember: { pubkey: B, role: 'helper', writerKey: WK, via: A, removed: true } }).answer, 'gone')
  // After it ran out.
  assert.equal(hw.decideDevice({ ...s, now: T0 + 31 * DAY }).answer, 'expired')
})

test('decideDevice: at most 4 other devices per helper', () => {
  assert.equal(hw.MAX_HELPER_DEVICES, 4)
  assert.equal(decide({ viaCount: 3 }).admit, true)
  assert.deepEqual(decide({ viaCount: 4 }), { admit: false, answer: 'full', reason: 'full' })
  assert.equal(decide({ viaCount: 9 }).answer, 'full')
  // A device already admitted is still answered approved at the cap.
  assert.equal(decide({ viaCount: 4, deviceMember: { pubkey: B, role: 'helper', writerKey: WK, via: A } }).answer, 'approved')
})

test('decideDeviceOff: only the vouching helper turns off its own device', () => {
  const off = hw.signDeviceOff({ groupId: GID, inv: INV, device: B, ts: T0 }, devA, A)
  const base = { off, groupId: GID, currentGroupId: GID, helperMember: { pubkey: A, role: 'helper', inv: INV }, invite: { inv: INV, state: 'approved' }, now: NOW }
  const member = { pubkey: B, role: 'helper', writerKey: WK, via: A }
  assert.deepEqual(hw.decideDeviceOff({ ...base, deviceMember: member }), { revoke: true, ok: true, reason: 'off' })
  // Already removed, or never admitted: nothing to do, but answer so A stops.
  assert.deepEqual(hw.decideDeviceOff({ ...base, deviceMember: { ...member, removed: true } }), { revoke: false, ok: true, reason: 'not-a-member' })
  assert.deepEqual(hw.decideDeviceOff({ ...base, deviceMember: null }), { revoke: false, ok: true, reason: 'not-a-member' })
  // Another helper's device, or an owner device: never.
  assert.equal(hw.decideDeviceOff({ ...base, deviceMember: { ...member, via: hex(devX) } }).revoke, false)
  assert.equal(hw.decideDeviceOff({ ...base, deviceMember: { pubkey: B, role: 'owner' } }).revoke, false)
  // Forged: no answer at all.
  const forged = hw.signDeviceOff({ groupId: GID, inv: INV, device: B, ts: T0 }, devX, A)
  assert.deepEqual(hw.decideDeviceOff({ ...base, off: forged, deviceMember: member }), { revoke: false, ok: false, reason: 'bad-off' })
  // A base the owner moved away from: no answer, A sends it on the new one.
  assert.deepEqual(hw.decideDeviceOff({ ...base, currentGroupId: 'the-new-base-group-id-01', deviceMember: member }), { revoke: false, ok: false, reason: 'old-base' })
  // The helper is gone already (their devices went with them): answered.
  assert.deepEqual(hw.decideDeviceOff({ ...base, helperMember: { pubkey: A, role: 'helper', inv: INV, removed: true }, deviceMember: member }), { revoke: false, ok: true, reason: 'helper-gone' })
})

test('needsVoucher: sign once per device and key, again near expiry until admitted', () => {
  const v = hw.signVoucher({ groupId: GID, inv: INV, device: B, writerKey: WK, ts: T0 }, devA, A)
  const at = { groupId: GID, inv: INV, writerKey: WK, admitted: false }
  assert.equal(hw.needsVoucher(null, { ...at, now: NOW }), true)
  assert.equal(hw.needsVoucher(v, { ...at, now: NOW }), false)
  assert.equal(hw.needsVoucher(v, { ...at, writerKey: 'd'.repeat(64), now: NOW }), true, 'B has a new key')
  assert.equal(hw.needsVoucher(v, { ...at, groupId: 'the-new-base-group-id-01', now: NOW }), true, 'after a move')
  assert.equal(hw.needsVoucher(v, { ...at, now: T0 + 16 * DAY }), true, 'under 15 days left')
  assert.equal(hw.needsVoucher(v, { ...at, admitted: true, now: T0 + 29 * DAY }), false, 'admitted: no renewal')
})

test('careDecision keeps via on a member row; a device cannot change its own via', () => {
  const OWNER = hex(owner)
  let clock = NOW - 10_000
  const row = (kp, value) => signRow({ ...value, v: 1, signer: hex(kp), updatedAt: ++clock }, kp.secretKey)
  const ownerMember = row(owner, { pubkey: OWNER, role: 'owner', addedBy: OWNER, addedAt: 1 })
  const bRow = row(owner, { pubkey: B, role: 'helper', addedBy: OWNER, addedAt: 2, writerKey: WK, inv: INV, displayName: 'Ben', via: A })
  assert.equal(careDecision('member:' + B, bRow, undefined, { signerMember: ownerMember, anyMember: true, now: NOW }), 'accept')
  assert.equal(bRow.via, A)
  const ctxB = { signerMember: bRow, anyMember: true, now: NOW }
  const rename = row(devB, { pubkey: B, role: 'helper', addedBy: OWNER, addedAt: 2, writerKey: WK, inv: INV, displayName: 'Ben tablet', via: A })
  assert.equal(careDecision('member:' + B, rename, bRow, ctxB), 'accept', 'its name only')
  const escape = row(devB, { pubkey: B, role: 'helper', addedBy: OWNER, addedAt: 2, writerKey: WK, inv: INV, displayName: 'Ben' })
  assert.equal(careDecision('member:' + B, escape, bRow, ctxB), 'reject', 'dropping via')
  const other = row(devB, { pubkey: B, role: 'helper', addedBy: OWNER, addedAt: 2, writerKey: WK, inv: INV, displayName: 'Ben', via: hex(devX) })
  assert.equal(careDecision('member:' + B, other, bRow, ctxB), 'reject', 'pointing via elsewhere')
  // A helper cannot write another helper's device row.
  const aRow = row(owner, { pubkey: A, role: 'helper', addedBy: OWNER, addedAt: 2, writerKey: 'f'.repeat(64), inv: INV })
  const byA = row(devA, { pubkey: B, role: 'helper', addedBy: A, addedAt: 3, writerKey: WK, inv: INV, via: A })
  assert.equal(careDecision('member:' + B, byA, undefined, { signerMember: aRow, anyMember: true, now: NOW }), 'reject')
})

test('expandRemoved: removing a helper takes every device on the same invite', () => {
  const members = [
    { pubkey: 'o'.repeat(64), role: 'owner' },
    { pubkey: A, role: 'helper', inv: INV },
    { pubkey: B, role: 'helper', inv: INV, via: A },
    { pubkey: 'c'.repeat(64), role: 'helper', inv: 'cd'.repeat(16) },
    { pubkey: 'd'.repeat(64), role: 'helper', inv: INV, via: A, removed: true },
  ]
  assert.deepEqual(expandRemoved(members, [A]), [A, B])
  assert.deepEqual(expandRemoved(members, ['c'.repeat(64)]), ['c'.repeat(64)])
  assert.deepEqual(expandRemoved(members, ['o'.repeat(64)]), ['o'.repeat(64)], 'an own device has no invite')
  assert.deepEqual(expandRemoved(members, [B]), [B], 'a vouched device going does not take the helper')
})

// --- removing the helper's device from another of their devices -----------------
// (proposals/2026-12-04-removing-a-helper-device-from-another.md)

const devD = generateKeypair() // a third device of the helper
const D = hex(devD)
const WKA = 'f'.repeat(64)
const WKD = '9'.repeat(64)

function anchorScene (over = {}) {
  return {
    off: hw.signAnchorOff({ groupId: GID, inv: INV, removed: A, ts: T0 }, devB, B),
    groupId: GID,
    currentGroupId: GID,
    removedMember: { pubkey: A, role: 'helper', inv: INV, writerKey: WKA },
    byMember: { pubkey: B, role: 'helper', inv: INV, writerKey: WK, via: A },
    invite: { inv: INV, state: 'approved' },
    now: NOW,
    ...over,
  }
}
const decideAnchor = (over) => hw.decideAnchorOff(anchorScene(over))

test('anchorOff: signed by the device taking over, bound to one base, one invite and the removed helper', () => {
  const off = hw.signAnchorOff({ groupId: GID, inv: INV, removed: A, ts: T0 }, devB, B)
  assert.equal(hw.validAnchorOff(off, GID, NOW), true)
  assert.equal(off.by, B)
  assert.equal(hw.validAnchorOff(off, 'another-group-id-0000000000', NOW), false)
  assert.equal(hw.validAnchorOff({ ...off, removed: D }, GID, NOW), false, 'tampered')
  assert.equal(hw.validAnchorOff(hw.signAnchorOff({ groupId: GID, inv: INV, removed: A, ts: T0 }, devX, B), GID, NOW), false, 'forged')
  assert.equal(hw.validAnchorOff(hw.signAnchorOff({ groupId: GID, inv: INV, removed: B, ts: T0 }, devB, B), GID, NOW), false, 'cannot name itself')
  assert.equal(hw.validAnchorOff(hw.signAnchorOff({ groupId: GID, inv: INV, removed: A, ts: NOW + 10 * 60_000 }, devB, B), GID, NOW), false, 'from the future')
  const ok = hw.signAnchorOk({ groupId: GID, inv: INV, removed: A, ts: NOW }, owner, hex(owner))
  assert.equal(hw.validAnchorOk(ok, GID, INV, A), true)
  assert.equal(hw.validAnchorOk(ok, GID, INV, D), false)
  assert.equal(hw.validAnchorOk(ok, GID, 'cd'.repeat(16), A), false)
})

test('decideAnchorOff: B, admitted on A\'s voucher, takes over once', () => {
  assert.deepEqual(decideAnchor(), { reanchor: true, ok: true, reason: 'reanchor' })
  // Already done by this off, or by another device first (both remove at once).
  assert.deepEqual(decideAnchor({ removedMember: { pubkey: A, role: 'helper', inv: INV, removed: true, replacedBy: B } }), { reanchor: false, ok: true, reason: 'already' })
  assert.deepEqual(decideAnchor({ removedMember: { pubkey: A, role: 'helper', inv: INV, removed: true, replacedBy: D } }), { reanchor: false, ok: true, reason: 'replaced' })
  // The owner removed Ben already: nothing to take over.
  assert.deepEqual(decideAnchor({ removedMember: { pubkey: A, role: 'helper', inv: INV, removed: true } }), { reanchor: false, ok: true, reason: 'helper-gone' })
  assert.equal(decideAnchor({ invite: { inv: INV, state: 'removed' } }).reanchor, false)
  // An old base: no answer, B sends on the one it follows next.
  assert.deepEqual(decideAnchor({ currentGroupId: 'the-new-base-group-id-01' }), { reanchor: false, ok: false, reason: 'old-base' })
  // Forged or replayed with other fields: no answer.
  assert.equal(decideAnchor({ off: hw.signAnchorOff({ groupId: GID, inv: INV, removed: A, ts: T0 }, devX, B) }).reason, 'bad-off')
  // A replay after a new invite names the old inv.
  assert.equal(decideAnchor({ removedMember: { pubkey: A, role: 'helper', inv: 'cd'.repeat(16), writerKey: WKA } }).reanchor, false)
  // B not admitted yet (no writer key) or on another helper's voucher: keep asking.
  assert.deepEqual(decideAnchor({ byMember: { pubkey: B, role: 'helper', inv: INV, via: A } }), { reanchor: false, ok: false, reason: 'not-vouched' })
  assert.equal(decideAnchor({ byMember: { pubkey: B, role: 'helper', inv: INV, writerKey: WK, via: hex(devX) } }).reanchor, false)
  assert.equal(decideAnchor({ byMember: { pubkey: B, role: 'owner', writerKey: WK } }).reanchor, false)
})

test('abuse: a removed device cannot remove the others, leave for the helper or take over back', () => {
  // After the re-anchor A's row is removed, replaced by B; D is on B's voucher.
  const aRow = { pubkey: A, role: 'helper', inv: INV, writerKey: WKA, removed: true, replacedBy: B }
  const bRow = { pubkey: B, role: 'helper', inv: INV, writerKey: WK, anchoredFrom: A }
  const dRow = { pubkey: D, role: 'helper', inv: INV, writerKey: WKD, via: B }
  // deviceOff from A for B or D: refused (A is not an active helper).
  for (const [dev, m] of [[B, bRow], [D, dRow]]) {
    const off = hw.signDeviceOff({ groupId: GID, inv: INV, device: dev, ts: T0 }, devA, A)
    const d = hw.decideDeviceOff({ off, groupId: GID, currentGroupId: GID, helperMember: aRow, invite: { inv: INV, state: 'approved' }, deviceMember: m, now: NOW })
    assert.equal(d.revoke, false)
    assert.equal(d.reason, 'helper-gone')
  }
  // A vouching for a new device: refused.
  const v = hw.signVoucher({ groupId: GID, inv: INV, device: hex(devX), writerKey: WK, ts: T0 }, devA, A)
  const req = hw.signDeviceRequest({ groupId: GID, inv: INV, writerKey: WK, ts: T0 }, devX, hex(devX))
  assert.equal(hw.decideDevice({ req, voucher: v, groupId: GID, currentGroupId: GID, helperMember: aRow, invite: { inv: INV, state: 'approved' }, deviceMember: null, viaCount: 0, now: NOW }).admit, false)
  // A claiming B was removed, to take over back: refused, A is not admitted.
  const back = hw.signAnchorOff({ groupId: GID, inv: INV, removed: B, ts: T0 }, devA, A)
  const d = hw.decideAnchorOff({ off: back, groupId: GID, currentGroupId: GID, removedMember: bRow, byMember: aRow, invite: { inv: INV, state: 'approved' }, now: NOW })
  assert.equal(d.reanchor, false)
  assert.equal(d.reason, 'not-vouched')
  // Leave from A: handleLeft acts only on an active member row (src/helpers.js);
  // A's row is removed, so a Leave from it ends nothing (multi-peer test).
  assert.equal(aRow.removed, true)
})

test('abuse: a device on a voucher still cannot end the helping', () => {
  // Leaving for the helper: a device with via is never the one that spreads.
  const members = [
    { pubkey: A, role: 'helper', inv: INV },
    { pubkey: B, role: 'helper', inv: INV, via: A },
    { pubkey: D, role: 'helper', inv: INV, via: A },
  ]
  assert.deepEqual(expandRemoved(members, [B]), [B])
  // D (on A's voucher) naming B, which is not the helper: refused.
  const off = hw.signAnchorOff({ groupId: GID, inv: INV, removed: B, ts: T0 }, devD, D)
  const d = hw.decideAnchorOff({ off, groupId: GID, currentGroupId: GID, removedMember: { pubkey: B, role: 'helper', inv: INV, writerKey: WK, via: A }, byMember: { pubkey: D, role: 'helper', inv: INV, writerKey: WKD, via: A }, invite: { inv: INV, state: 'approved' }, now: NOW })
  assert.equal(d.reanchor, false)
  assert.equal(d.reason, 'helper-gone')
  // Taking over keeps the helping going: after it, removing B takes D too.
  const after = [
    { pubkey: A, role: 'helper', inv: INV, removed: true, replacedBy: B },
    { pubkey: B, role: 'helper', inv: INV, anchoredFrom: A },
    { pubkey: D, role: 'helper', inv: INV, via: B },
  ]
  assert.deepEqual(expandRemoved(after, [B]), [B, D])
})

test('smaller fix: a device on a voucher cannot vouch or send an off (no chained vouching)', () => {
  const bRow = { pubkey: B, role: 'helper', inv: INV, writerKey: WK, via: A }
  const v = hw.signVoucher({ groupId: GID, inv: INV, device: D, writerKey: WKD, ts: T0 }, devB, B)
  const req = hw.signDeviceRequest({ groupId: GID, inv: INV, writerKey: WKD, ts: T0 }, devD, D)
  const d = hw.decideDevice({ req, voucher: v, groupId: GID, currentGroupId: GID, helperMember: bRow, invite: { inv: INV, state: 'approved' }, deviceMember: null, viaCount: 0, now: NOW })
  assert.equal(d.admit, false)
  assert.equal(d.reason, 'vouched-helper')
  const off = hw.signDeviceOff({ groupId: GID, inv: INV, device: D, ts: T0 }, devB, B)
  const o = hw.decideDeviceOff({ off, groupId: GID, currentGroupId: GID, helperMember: bRow, invite: { inv: INV, state: 'approved' }, deviceMember: { pubkey: D, role: 'helper', inv: INV, writerKey: WKD, via: B }, now: NOW })
  assert.equal(o.revoke, false)
  // Once B took over (no via), it vouches as the helper.
  const d2 = hw.decideDevice({ req, voucher: v, groupId: GID, currentGroupId: GID, helperMember: { ...bRow, via: undefined }, invite: { inv: INV, state: 'approved' }, deviceMember: null, viaCount: 0, now: NOW })
  assert.equal(d2.admit, true)
})

test('pickAnchor: the earliest admitted device on the voucher, among the person\'s active devices', () => {
  const own = new Set([B, D])
  const members = [
    { pubkey: A, role: 'helper', inv: INV, writerKey: WKA, addedAt: 1 },
    { pubkey: D, role: 'helper', inv: INV, writerKey: WKD, via: A, addedAt: 5 },
    { pubkey: B, role: 'helper', inv: INV, writerKey: WK, via: A, addedAt: 9 },
  ]
  assert.equal(hw.pickAnchor({ maker: A, inv: INV, members, own }), D)
  assert.equal(hw.pickAnchor({ maker: A, inv: INV, members, own: new Set([B]) }), B, 'D is not one of ours any more')
  const tie = members.map((m) => ({ ...m, addedAt: 5 }))
  assert.equal(hw.pickAnchor({ maker: A, inv: INV, members: tie, own }), B < D ? B : D, 'pubkey breaks a tie')
  // Not admitted yet (no writer key), removed, or on another invite: none.
  const none = [
    { pubkey: B, role: 'helper', inv: INV, via: A, addedAt: 2 },
    { pubkey: D, role: 'helper', inv: INV, writerKey: WKD, via: A, removed: true },
  ]
  assert.equal(hw.pickAnchor({ maker: A, inv: INV, members: none, own }), null)
  assert.equal(hw.pickAnchor({ maker: A, inv: 'cd'.repeat(16), members, own }), null)
})

test('careDecision keeps replacedBy and anchoredFrom; an owner may drop via; a helper still cannot', () => {
  const OWNER = hex(owner)
  let clock = NOW - 10_000
  const row = (kp, value) => signRow({ ...value, v: 1, signer: hex(kp), updatedAt: ++clock }, kp.secretKey)
  const ownerMember = row(owner, { pubkey: OWNER, role: 'owner', addedBy: OWNER, addedAt: 1 })
  const octx = { signerMember: ownerMember, anyMember: true, now: NOW }
  const bVia = row(owner, { pubkey: B, role: 'helper', addedBy: OWNER, addedAt: 2, writerKey: WK, inv: INV, via: A })
  const bAnchor = row(owner, { pubkey: B, role: 'helper', addedBy: OWNER, addedAt: 2, writerKey: WK, inv: INV, anchoredFrom: A, anchoredAt: NOW - 5 })
  assert.equal(careDecision('member:' + B, bAnchor, bVia, octx), 'accept')
  assert.equal(bAnchor.anchoredFrom, A)
  const aGone = row(owner, { pubkey: A, role: 'helper', addedBy: OWNER, addedAt: 1, writerKey: WKA, inv: INV, removed: true, replacedBy: B, replacedAt: NOW - 5 })
  assert.equal(careDecision('member:' + A, aGone, undefined, octx), 'accept')
  assert.equal(aGone.replacedBy, B)
  // B on its own cannot drop its via (only the owner's re-anchor does).
  const self = row(devB, { pubkey: B, role: 'helper', addedBy: OWNER, addedAt: 2, writerKey: WK, inv: INV })
  assert.equal(careDecision('member:' + B, self, bVia, { signerMember: bVia, anyMember: true, now: NOW }), 'reject')
})

test('a link that ended unused: when the care log moves, and on which device', () => {
  const HOUR = 60 * 60 * 1000
  const [ME, OTHER] = [H('d'), H('e')]
  const link = (over = {}) => encodeHelpLink({ ...fields, ...over })
  const inv = (over) => ({ link: link(), expiresAt: NOW + 24 * HOUR, pubkey: ME, state: 'open', ...over })
  const end = (rows, now = NOW) => hw.endedLink(rows, { groupId: GID, me: ME, now })
  const cancelled = inv({ state: 'declined', endedAt: NOW })

  assert.equal(end([]), null)
  assert.equal(end([inv()]), null, 'still open')
  assert.deepEqual(end([cancelled]), { why: 'cancelled', linkUntil: NOW + 24 * HOUR })
  assert.equal(end([inv({ state: 'declined', endedAt: NOW, request: {} })]).why, 'declined')
  assert.equal(end([inv()], NOW + 24 * HOUR + 1).why, 'expired')
  for (const state of ['approved', 'removed', 'left']) assert.equal(end([inv({ state })]), null, state)

  // Another link still open, or someone waiting for an answer.
  assert.equal(end([cancelled, inv()]), null)
  assert.equal(end([cancelled, inv({ state: 'waiting', request: {} })], NOW + 90 * 24 * HOUR), null)
  assert.ok(end([cancelled, inv({ state: 'approved' })]), 'the other one was used')

  // A link for an older base has no keys that are in use.
  assert.equal(end([{ ...cancelled, link: link({ groupId: GID.replace('A', 'B') }) }]), null)
  assert.equal(end([{ ...cancelled, link: 'broken' }]), null)

  // Another own device ended it, or made the link that ran out: it goes first.
  const theirs = { ...cancelled, pubkey: OTHER }
  assert.equal(end([theirs]), null)
  assert.ok(end([theirs], NOW + HOUR + 1))
  const ranOut = inv({ link: link({ owner: OTHER }), expiresAt: NOW })
  assert.equal(end([ranOut], NOW + 1), null)
  assert.ok(end([ranOut], NOW + HOUR + 1))
})
