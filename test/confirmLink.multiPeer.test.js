// Linking a device: the phone with the care log asks first, both show the same number,
// and Cancel on either side shares nothing.

const test = require('node:test')
const assert = require('node:assert/strict')
const { testNet, waitFor } = require('./support/phones')

// `phone` opens the code. Resolves with the old phone's question; `end` holds how
// linking ended.
async function scan (old, phone, url) {
  const end = { result: null, error: null }
  phone.call('device:consumePairLink', { url, phoneName: 'Pixel 9' }).then((r) => { end.result = r }, (e) => { end.error = e.message })
  const q = await waitFor('the old phone asks', async () => (await old.call('device:pairingStatus')).confirm, 60000)
  return { q, end }
}
const hasLog = async (p) => (await p.call('device:linkStatus')).hasProfile

test('Cancel on either phone shares nothing, then a new code links with the same number on both', { timeout: 120000 }, async (t) => {
  const net = await testNet(t)
  const old = await net.phone()
  const phone = await net.phone()
  await old.call('profile:create', { kind: 'self', name: 'Rose' })
  assert.deepEqual(await phone.call('device:pairingStatus'), { confirm: null, number: null })
  const first = (await old.call('device:startPairing')).url

  // Cancel on the new phone. The code still works.
  const one = await scan(old, phone, first)
  await phone.call('device:cancelPairing')
  await waitFor('linking ends', async () => one.end.result)
  assert.deepEqual(one.end.result, { cancelled: true })
  await waitFor('the question goes away', async () => (await old.call('device:pairingStatus')).confirm === null)

  // Cancel on the phone with the care log. The code is closed.
  const two = await scan(old, phone, first)
  assert.deepEqual(await old.call('device:answerPairing', { id: two.q.id, yes: false }), { ok: true })
  await waitFor('linking fails', async () => two.end.error)
  assert.match(two.end.error, /did not link/)
  assert.equal(await hasLog(phone), false)
  assert.equal((await old.call('device:list')).length, 1, 'no device was added')
  const second = (await old.call('device:startPairing')).url
  assert.notEqual(second, first)

  // Link.
  const three = await scan(old, phone, second)
  assert.equal(three.q.name, 'Pixel 9')
  assert.match(three.q.number, /^\d{6}$/)
  assert.equal((await phone.call('device:pairingStatus')).number, three.q.number)
  assert.equal(await hasLog(phone), false, 'nothing before the tap')
  await old.call('device:answerPairing', { id: three.q.id, yes: true })
  await waitFor('linked', async () => three.end.result?.ok)
  await waitFor('the profile arrives', () => hasLog(phone))
  await waitFor('both listed', async () => (await old.call('device:list')).length === 2)
  assert.deepEqual(await phone.call('device:pairingStatus'), { confirm: null, number: null })
})

test('a code from an older app is refused with what to do', { timeout: 60000 }, async (t) => {
  const net = await testNet(t)
  const old = await net.phone()
  const phone = await net.phone()
  await old.call('profile:create', { kind: 'self', name: 'Rose' })
  const { url } = await old.call('device:startPairing')
  assert.match(url, /&v=2$/)
  await assert.rejects(phone.call('device:consumePairLink', { url: url.replace('&v=2', '') }), /Update the app on your other device first/)
})
