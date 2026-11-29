// Only owner devices may admit or remove care base writers (src/admission.js).

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('hypercore-crypto')
const b4a = require('b4a')
const { signValue } = require('@peerloom/core/records')
const { mintAddWriter, authorizeWriter, authorizeRevoke, mintRevokeWriter } = require('../src/admission')

const hex = (k) => b4a.toString(k.publicKey, 'hex')
const owner = crypto.keyPair()
const helper = crypto.keyPair()
const stranger = crypto.keyPair()
const GID = 'g'.repeat(8)
const newWriter = b4a.toString(crypto.keyPair().publicKey, 'hex')

// A view holding member rows only, enough for the role lookup.
function fakeView (rows) {
  const m = new Map(Object.entries(rows))
  return { get: async (k) => (m.has(k) ? { value: m.get(k) } : null) }
}
const view = fakeView({
  ['member:' + hex(owner)]: { pubkey: hex(owner), role: 'owner' },
  ['member:' + hex(helper)]: { pubkey: hex(helper), role: 'helper' },
})

test('an owner device mints a signed admission; a helper or stranger mints nothing', async () => {
  const op = await mintAddWriter(newWriter, { base: { view }, groupId: GID, identity: owner })
  assert.equal(op.type, 'addWriter')
  assert.equal(op.by, hex(owner))
  assert.equal(await authorizeWriter(op, { view, groupId: GID }), true)
  assert.equal(await mintAddWriter(newWriter, { base: { view }, groupId: GID, identity: helper }), null)
  assert.equal(await mintAddWriter(newWriter, { base: { view }, groupId: GID, identity: stranger }), null)
})

test('apply rejects unsigned, helper-signed, forged, cross-group and removed-owner admissions', async () => {
  assert.equal(await authorizeWriter({ type: 'addWriter', pubkey: newWriter }, { view, groupId: GID }), false)
  const byHelper = signValue({ type: 'addWriter', pubkey: newWriter, by: hex(helper), groupId: GID }, helper.secretKey)
  assert.equal(await authorizeWriter(byHelper, { view, groupId: GID }), false)
  const forged = signValue({ type: 'addWriter', pubkey: newWriter, by: hex(owner), groupId: GID }, stranger.secretKey)
  assert.equal(await authorizeWriter(forged, { view, groupId: GID }), false)
  const good = await mintAddWriter(newWriter, { base: { view }, groupId: GID, identity: owner })
  assert.equal(await authorizeWriter(good, { view, groupId: 'other' }), false)
  assert.equal(await authorizeWriter({ ...good, pubkey: b4a.toString(crypto.keyPair().publicKey, 'hex') }, { view, groupId: GID }), false, 'signature is bound to the writer key')
  const removed = fakeView({ ['member:' + hex(owner)]: { pubkey: hex(owner), role: 'owner', removed: true } })
  assert.equal(await authorizeWriter(good, { view: removed, groupId: GID }), false)
  // A base with no owner rows (a future view base) admits nobody here.
  assert.equal(await authorizeWriter(good, { view: fakeView({}), groupId: GID }), false)
})

test('only an owner can remove a writer', async () => {
  const op = mintRevokeWriter(newWriter, { groupId: GID, identity: owner })
  assert.equal(await authorizeRevoke(op, { view, groupId: GID }), true)
  const byHelper = mintRevokeWriter(newWriter, { groupId: GID, identity: helper })
  assert.equal(await authorizeRevoke(byHelper, { view, groupId: GID }), false)
  assert.equal(await authorizeRevoke({ ...op, type: 'addWriter' }, { view, groupId: GID }), false)
  assert.equal(await authorizeRevoke(op, { view, groupId: 'other' }), false)
})

// View bases: the owner devices are share:meta.owners (src/viewWire.js).
test('a view base admits only through an owner device listed in share:meta', async () => {
  const viewer = crypto.keyPair()
  const vb = fakeView({ 'share:meta': { scope: 'pills', owners: [hex(owner)] } })
  const op = await mintAddWriter(newWriter, { base: { view: vb }, groupId: GID, identity: owner })
  assert.equal(op.by, hex(owner))
  assert.equal(await authorizeWriter(op, { view: vb, groupId: GID }), true)
  // The viewer (a writer there) mints nothing and cannot sign for the owner.
  assert.equal(await mintAddWriter(newWriter, { base: { view: vb }, groupId: GID, identity: viewer }), null)
  const byViewer = signValue({ type: 'addWriter', pubkey: newWriter, by: hex(viewer), groupId: GID }, viewer.secretKey)
  assert.equal(await authorizeWriter(byViewer, { view: vb, groupId: GID }), false)
  assert.equal(await authorizeRevoke(mintRevokeWriter(newWriter, { groupId: GID, identity: viewer }), { view: vb, groupId: GID }), false)
  assert.equal(await authorizeRevoke(mintRevokeWriter(newWriter, { groupId: GID, identity: owner }), { view: vb, groupId: GID }), true)
  // A care base owner row means nothing on a view base.
  const mixed = fakeView({ 'share:meta': { scope: 'pills', owners: [hex(owner)] }, ['member:' + hex(helper)]: { pubkey: hex(helper), role: 'owner' } })
  assert.equal(await mintAddWriter(newWriter, { base: { view: mixed }, groupId: GID, identity: helper }), null)
  // An ended share admits nobody.
  const ended = fakeView({ 'share:meta': { scope: 'pills', owners: [hex(owner)], revoked: true } })
  assert.equal(await mintAddWriter(newWriter, { base: { view: ended }, groupId: GID, identity: owner }), null)
  assert.equal(await authorizeWriter(op, { view: ended, groupId: GID }), false)
})
