const test = require('node:test')
const assert = require('node:assert')
const { applyAppendSpinFix, LOOP } = require('../src/autobaseAppendPatch')

test('the Autobase append spin fix applies to the pinned Autobase, once', () => {
  const Autobase = require('autobase')
  assert.ok(String(Autobase.prototype._appendBatch).includes(LOOP) || Autobase.prototype.__pearcareAppendSpinFix, 'the loop it fixes is there')
  const c = require('autobase/node_modules/compact-encoding')
  assert.equal(applyAppendSpinFix(Autobase, c, require('b4a')), true)
  assert.equal(applyAppendSpinFix(Autobase, c, require('b4a')), true, 'idempotent')
  assert.equal(Autobase.prototype.__pearcareAppendSpinFix, true)
})

test('the fix leaves a changed _appendBatch alone', () => {
  class Fake { async _appendBatch () { return 1 } }
  assert.equal(applyAppendSpinFix(Fake, require('autobase/node_modules/compact-encoding'), require('b4a')), false)
})
