const test = require('node:test')
const assert = require('node:assert/strict')
const dw = require('../src/deviceWire')

const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const W = 'c'.repeat(64)
const G = 'g'.repeat(26)

test('device rows: self-signed is active, a removal wins, anything else is ignored', () => {
  assert.equal(dw.deviceState({ device: B, pubkey: B, writers: {} }), 'active')
  assert.equal(dw.deviceState({ device: B, pubkey: A, writers: {} }), null, 'one device cannot announce another')
  assert.equal(dw.deviceState({ device: B, pubkey: A, removed: true }), 'removed')
  assert.equal(dw.deviceState({ device: 'x', pubkey: 'x' }), null)
  assert.equal(dw.deviceState(null), null)
  const rows = [
    { device: A, pubkey: A, writers: { [G]: W } },
    { device: B, pubkey: B, writers: { [G]: W, bad: 'zz' }, linkedAt: 5 },
  ]
  assert.deepEqual(dw.otherDevices(rows, A), [{ pubkey: B, writers: { [G]: W }, linkedAt: 5 }])
  assert.deepEqual(dw.otherDevices([{ device: B, pubkey: A, removed: true }], A), [])
})

test('admitting an own device on a care base', () => {
  assert.equal(dw.decideAdmit(null, W), 'admit')
  assert.equal(dw.decideAdmit({ role: 'owner' }, W), 'admit', 'carried over by a move, no writer key yet')
  assert.equal(dw.decideAdmit({ role: 'owner', writerKey: W }, W), 'done')
  assert.equal(dw.decideAdmit({ role: 'owner', writerKey: A }, W), 'admit', 'a new writer key for the same device')
  assert.equal(dw.decideAdmit({ role: 'owner', removed: true }, W), 'never', 'a removed device never comes back')
  assert.equal(dw.decideAdmit({ role: 'helper' }, W), 'never', 'a helper is never made an owner')
  assert.equal(dw.decideAdmit(null, 'nope'), 'never')
})

test('writer maps and nicknames', () => {
  assert.deepEqual(dw.cleanWriters({ [G]: W, short: W, [G + 'x']: 'no' }), { [G]: W })
  assert.deepEqual(dw.cleanWriters([W]), {})
  assert.equal(dw.sameWriters({ [G]: W }, { [G]: W }), true)
  assert.equal(dw.sameWriters({ [G]: W }, {}), false)
  assert.equal(dw.cleanNickname('  Mum\'s   tablet '), "Mum's tablet")
  assert.equal(dw.cleanNickname('x'.repeat(60)).length, 40)
  assert.equal(dw.deviceKey(B), 'device:' + B)
})
