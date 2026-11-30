const test = require('node:test')
const assert = require('node:assert')
const { decideLegacyCleanup } = require('../src/deviceLink')

const DAY = 24 * 60 * 60 * 1000
const moved = (extra) => ({ state: 'moved', legacyPresent: true, canDeleteLegacy: false, pendingDevices: 1, ...extra })

test('decideLegacyCleanup: nothing to do without an old copy', () => {
  assert.equal(decideLegacyCleanup(null, null, 0), 'none')
  assert.equal(decideLegacyCleanup({ state: 'none' }, null, 0), 'none')
  assert.equal(decideLegacyCleanup(moved({ legacyPresent: false }), null, 0), 'none')
})

test('decideLegacyCleanup: delete once every device that stayed has moved', () => {
  assert.equal(decideLegacyCleanup(moved({ canDeleteLegacy: true, pendingDevices: 0 }), null, 0), 'delete')
})

test('decideLegacyCleanup: wait for a device still to move, force after 30 days', () => {
  const t0 = 1000
  assert.equal(decideLegacyCleanup(moved(), null, t0), 'wait')
  assert.equal(decideLegacyCleanup(moved(), t0, t0 + 29 * DAY), 'wait')
  assert.equal(decideLegacyCleanup(moved(), t0, t0 + 30 * DAY), 'force')
})
