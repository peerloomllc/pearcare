// The "Can see" invite link grammar (src/shareLink.js).

const test = require('node:test')
const assert = require('node:assert/strict')
const { defaultDecodeInvite } = require('@peerloom/core/engine')
const { encodeSeeLink, parseSeeLink, isSeeLink, toInviteKey } = require('../src/shareLink')

const H = (c) => c.repeat(64)
const fields = { bootstrap: H('a'), encryptionKey: H('b'), groupId: 'AbC-_1234567890abcdefghijklmnopqrstuvwxyzAB', groupKey: H('c'), owner: H('d'), ts: 1764400000000 }

test('round trip, with the keys in the fragment', () => {
  const link = encodeSeeLink(fields)
  assert.ok(link.startsWith('https://peerloomllc.com/care/see#base='))
  assert.ok(!link.includes('?'), 'nothing in the query string')
  assert.ok(isSeeLink(link))
  assert.deepEqual(parseSeeLink(link), fields)
  // The fallback scheme and the query form both read.
  assert.deepEqual(parseSeeLink(link.replace('https://peerloomllc.com/care', 'pear://pearcare')), fields)
  assert.deepEqual(parseSeeLink(link.replace('#', '?')), fields)
})

test('the invite key opens the same base through core', () => {
  const inv = defaultDecodeInvite(toInviteKey(parseSeeLink(encodeSeeLink(fields))))
  assert.deepEqual(inv, { groupId: fields.groupId, groupKey: fields.groupKey, encryptionKey: fields.encryptionKey, bootstrap: fields.bootstrap })
})

test('missing fields, other links and care fields are refused', () => {
  const link = encodeSeeLink(fields)
  assert.throws(() => parseSeeLink(link.replace(/&enc=[0-9a-f]+/, '')), /incomplete/)
  assert.throws(() => parseSeeLink(link.replace(/&ts=\d+/, '')), /incomplete/)
  assert.throws(() => parseSeeLink(link.replace(/base=a+/, 'base=zz')), /incomplete/)
  assert.throws(() => parseSeeLink('https://peerloomllc.com/care/help#base=' + H('a')), /not a PearCare sharing link/)
  assert.throws(() => parseSeeLink('https://example.com/care/see#base=' + H('a')), /not a PearCare/)
  assert.throws(() => parseSeeLink(link + '&inv=' + H('e')), /not a viewer link/)
  assert.throws(() => parseSeeLink(link + '&careEncKey=' + H('e')), /not a viewer link/)
  assert.throws(() => encodeSeeLink({ ...fields, owner: 'nope' }), /bad view invite/)
})

test('the pearcare:// scheme the web page forwards to parses like the https link', () => {
  const { encodeSeeLink: enc, parseSeeLink: parse } = require('../src/shareLink.js')
  const h = 'a'.repeat(64)
  const https = enc({ bootstrap: h, encryptionKey: h, groupId: 'g'.repeat(32), groupKey: h, owner: h, ts: 1 })
  const own = https.replace('https://peerloomllc.com/care/see', 'pearcare://see')
  assert.deepEqual(parse(own), parse(https))
})
