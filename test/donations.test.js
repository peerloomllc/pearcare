const test = require('node:test')
const assert = require('node:assert/strict')
const { showDonations, SHOW_DONATIONS_IOS } = require('../src/ui/donations')

test('donations are hidden on iPhone for the first release', () => {
  assert.equal(SHOW_DONATIONS_IOS, false)
  assert.equal(showDonations('ios'), false)
})

test('donations show on Android, and on iOS once the switch is on', () => {
  assert.equal(showDonations('android'), true)
  assert.equal(showDonations('ios', true), true)
})
