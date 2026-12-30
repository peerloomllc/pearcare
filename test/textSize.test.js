// The text size before anyone picks one (src/textSize.js).

const test = require('node:test')
const assert = require('node:assert/strict')
const { defaultTextSize } = require('../src/textSize')

const self = { profiles: [{ own: true, kind: 'self' }] }
const mum = { profiles: [{ own: true, kind: 'other' }] }
const sizes = (status, scales) => scales.map((s) => defaultTextSize(status, s))

test('a phone with normal text keeps the size PearCare had', () => {
  assert.equal(defaultTextSize(self, 1), 100)
  for (const st of [mum, { profiles: [{ own: false, kind: 'self' }] }, { profiles: [] }, null]) assert.equal(defaultTextSize(st, 1), 90)
  assert.equal(defaultTextSize(self), 100, 'the phone did not say')
})

test('larger text on the phone gives larger text here, up to the largest', () => {
  assert.deepEqual(sizes(self, [0.85, 1.15, 1.3, 1.5, 2, 3.1]), [90, 120, 140, 140, 140, 140])
  assert.deepEqual(sizes(mum, [0.85, 1.15, 1.3, 1.5, 2, 3.1]), [90, 100, 120, 140, 140, 140])
  assert.equal(defaultTextSize(self, Math.fround(1.3)), 140, 'as Android sends 1.3')
})
