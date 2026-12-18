const test = require('node:test')
const assert = require('node:assert/strict')
const { showDonations, SHOW_DONATIONS_IOS } = require('../src/ui/donations')

test('donations show on iPhone now that the app is approved', () => {
  assert.equal(SHOW_DONATIONS_IOS, true)
  assert.equal(showDonations('ios'), true)
  assert.equal(showDonations('ios', false), false)
})

test('donations show on Android, and on iOS once the switch is on', () => {
  assert.equal(showDonations('android'), true)
  assert.equal(showDonations('ios', true), true)
})
