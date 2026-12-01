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
