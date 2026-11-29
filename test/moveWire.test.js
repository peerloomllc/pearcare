const test = require('node:test')
const assert = require('node:assert/strict')
const b4a = require('b4a')
const { generateKeypair } = require('@peerloom/core/identity')
const { signValue } = require('@peerloom/core/records')
const mw = require('../src/moveWire')
const wire = require('../src/careWire')
const { joinerState } = require('../src/helpWire')

const hex = (k) => b4a.toString(k.publicKey, 'hex')
const owner = generateKeypair()
const ann = generateKeypair()
const ben = generateKeypair()
const OWNER = hex(owner)
const ANN = hex(ann)
const BEN = hex(ben)
const FROM = 'Aa1Bb2Cc3Dd4Ee5Ff6Gg7Hh8Ii9Jj0Kk1Ll2Mm3Nn4o'
const TO = {
  groupId: 'Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2Rr1Qq0Pp9Oo8Nn7Mm6l',
  groupKey: 'a'.repeat(64),
  bootstrap: 'b'.repeat(64),
  encryptionKey: 'c'.repeat(64),
}
const NOW = 1_800_000_000_000
const ITEM = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
let clock = 1_700_000_000_000
const row = (kp, value, at) => signValue({ ...value, v: 1, signer: hex(kp), updatedAt: at ?? ++clock }, kp.secretKey)

test('a sealed box opens only for its recipient', () => {
  const box = mw.sealFor(ANN, { hello: 'Ann' })
  assert.deepEqual(mw.openSealed(box, ann), { hello: 'Ann' })
  assert.equal(mw.openSealed(box, ben), null)
  assert.equal(mw.openSealed(box.slice(0, -2) + (box.endsWith('00') ? '11' : '00'), ann), null, 'tampered')
  assert.equal(mw.openSealed('zz', ann), null)
})

test('the moved pointer gives the new keys to those who stay and nothing to anyone else', () => {
  const value = mw.buildMoved({ from: FROM, to: TO, recipients: [ANN], movedAt: 5 })
  assert.ok(mw.validMovedShape(value))
  assert.deepEqual(Object.keys(value.keys), [ANN])
  const text = JSON.stringify(value)
  for (const secret of [TO.groupId, TO.groupKey, TO.bootstrap, TO.encryptionKey]) assert.ok(!text.includes(secret), 'nothing in the clear')
  const signed = row(owner, value)
  assert.deepEqual(mw.readMoved(signed, FROM, ann), { from: FROM, groupId: TO.groupId, groupKey: TO.groupKey, careBaseKey: TO.bootstrap, careEncKey: TO.encryptionKey })
  assert.equal(mw.readMoved(signed, FROM, ben), null, 'the removed helper learns nothing')
  assert.equal(mw.readMoved(signed, TO.groupId, ann), null, 'a pointer for another base')
  // Ann's box copied under Ben's key does not open for Ben, and a box moved
  // between entries is refused by its `for`.
  const swapped = { ...value, keys: { [BEN]: value.keys[ANN] } }
  assert.equal(mw.readMoved(swapped, FROM, ben), null)
  const forBen = mw.sealFor(BEN, { from: FROM, to: TO.groupId, groupKey: TO.groupKey, careBaseKey: TO.bootstrap, careEncKey: TO.encryptionKey, for: ANN })
  assert.equal(mw.readMoved({ ...value, keys: { [BEN]: forBen } }, FROM, ben), null)
})

test('moved rows: shape, and only an owner may write one', () => {
  assert.equal(mw.validMovedShape({ from: FROM, movedAt: 1, keys: { nothex: 'aa' } }), false)
  assert.equal(mw.validMovedShape({ from: FROM, movedAt: 1, keys: { [ANN]: 'x'.repeat(10) } }), false)
  assert.equal(mw.validMovedShape({ from: FROM, movedAt: 'soon', keys: {} }), false)
  const ownerMember = row(owner, { pubkey: OWNER, role: 'owner', addedBy: OWNER, addedAt: 1 })
  const annMember = row(owner, { pubkey: ANN, role: 'helper', addedBy: OWNER, addedAt: 2 })
  const value = mw.buildMoved({ from: FROM, to: TO, recipients: [ANN], movedAt: 5 })
  assert.equal(wire.careDecision('moved', row(owner, value), undefined, { signerMember: ownerMember, anyMember: true, now: NOW }), 'accept')
  assert.equal(wire.careDecision('moved', row(ann, value), undefined, { signerMember: annMember, anyMember: true, now: NOW }), 'reject')
  assert.equal(wire.careDecision('moved', row(owner, { ...value, keys: [] }), undefined, { signerMember: ownerMember, anyMember: true, now: NOW }), 'reject')
})

test('origBy must be a pubkey when present', () => {
  const ownerMember = row(owner, { pubkey: OWNER, role: 'owner', addedBy: OWNER, addedAt: 1 })
  const ok = row(owner, { status: 'done', at: 1, by: OWNER, origBy: BEN })
  const bad = row(owner, { status: 'done', at: 1, by: OWNER, origBy: 'ben' })
  const key = 'log:20261129:' + ITEM + ':0800'
  assert.equal(wire.careDecision(key, ok, undefined, { signerMember: ownerMember, anyMember: true, now: NOW }), 'accept')
  assert.equal(wire.careDecision(key, bad, undefined, { signerMember: ownerMember, anyMember: true, now: NOW }), 'reject')
})

test('copying: rows of those who stay keep their signature, others are signed again by the mover', () => {
  const carried = new Set([OWNER, ANN])
  const key = 'log:20261129:' + ITEM + ':0800'
  const annRow = row(ann, { status: 'done', at: 1, by: ANN })
  assert.equal(mw.copiedRow(key, annRow, { carried, identity: owner }), annRow)
  const benRow = row(ben, { status: 'skipped', at: 2, by: BEN })
  const again = mw.copiedRow(key, benRow, { carried, identity: owner })
  assert.equal(again.signer, OWNER)
  assert.equal(again.by, OWNER)
  assert.equal(again.origBy, BEN)
  assert.equal(again.updatedAt, benRow.updatedAt, 'same updatedAt')
  assert.equal(again.status, 'skipped')
  // Deterministic: a resumed move writes the same row, which is then skipped.
  assert.deepEqual(mw.copiedRow(key, benRow, { carried, identity: owner }), again)
  assert.equal(mw.copiedRow(key, benRow, { carried, identity: owner, existing: again }), null)
  // Something newer on the new base wins.
  const newer = row(owner, { status: 'done', at: 3, by: OWNER }, benRow.updatedAt + 10)
  assert.equal(mw.copiedRow(key, benRow, { carried, identity: owner, existing: newer }), null)
  // The copied rows pass the care rules on the new base.
  const ownerMember = row(owner, { pubkey: OWNER, role: 'owner', addedBy: OWNER, addedAt: 1 })
  const annMember = row(owner, { pubkey: ANN, role: 'helper', addedBy: OWNER, addedAt: 2 })
  assert.equal(wire.careDecision(key, again, undefined, { signerMember: ownerMember, anyMember: true, now: NOW }), 'accept')
  assert.equal(wire.careDecision(key, annRow, undefined, { signerMember: annMember, anyMember: true, now: NOW }), 'accept')
  // Member rows and old pointers do not move; profile and about do.
  assert.equal(mw.copiedRow('member:' + ANN, annRow, { carried, identity: owner }), null)
  assert.equal(mw.copiedRow('moved', annRow, { carried, identity: owner }), null)
  assert.ok(mw.copies('profile') && mw.copies('about') && mw.copies('item:' + ITEM))
})

test('rejoin: signed by the member, admitted only through a carried member row', () => {
  const req = mw.signRejoin({ groupId: TO.groupId, writerKey: 'd'.repeat(64), ts: 1 }, ann)
  assert.ok(mw.validRejoin(req, TO.groupId, NOW))
  assert.equal(mw.validRejoin(req, FROM, NOW), false, 'another base')
  assert.equal(mw.validRejoin({ ...req, writerKey: 'e'.repeat(64) }, TO.groupId, NOW), false, 'writer key changed after signing')
  assert.equal(mw.validRejoin({ ...req, ts: NOW + 10 * 60 * 1000 }, TO.groupId, NOW), false)
  const carried = { pubkey: ANN, role: 'helper', addedBy: OWNER, inv: 'f'.repeat(32) }
  assert.deepEqual(mw.decideRejoin(carried, req), { write: true, answer: 'approved' })
  assert.deepEqual(mw.decideRejoin({ ...carried, writerKey: req.writerKey }, req), { write: false, answer: 'approved' })
  assert.deepEqual(mw.decideRejoin({ ...carried, writerKey: 'e'.repeat(64) }, req), { write: false, answer: 'used' })
  assert.deepEqual(mw.decideRejoin(null, req), { write: false, answer: 'gone' }, 'the removed helper has no row')
  assert.deepEqual(mw.decideRejoin({ ...carried, removed: true }, req), { write: false, answer: 'gone' })
})

test('the old base is kept until everyone who stayed has rejoined, or for 30 days', () => {
  const members = { [ANN]: { role: 'helper' }, [BEN]: { role: 'helper', writerKey: 'd'.repeat(64) } }
  assert.deepEqual(mw.stillPending([ANN, BEN], members, NOW, NOW), [ANN])
  assert.deepEqual(mw.stillPending([ANN], { [ANN]: { role: 'helper', removed: true } }, NOW, NOW), [], 'removed later')
  assert.deepEqual(mw.stillPending([ANN], {}, NOW, NOW), [])
  assert.deepEqual(mw.stillPending([ANN], members, NOW, NOW + mw.MOVE_WAIT_MS + 1), [])
})

test('a phone that followed a move shows "moving" until it can write on the new base', () => {
  const row = { groupId: TO.groupId, movedFrom: FROM }
  assert.equal(joinerState({ row, member: null, writable: false }), 'moving')
  assert.equal(joinerState({ row, member: { role: 'helper' }, writable: false }), 'moving')
  assert.equal(joinerState({ row, member: { role: 'helper' }, writable: true }), 'helping')
  assert.equal(joinerState({ row, member: { role: 'helper', removed: true }, writable: false }), 'removed')
})
