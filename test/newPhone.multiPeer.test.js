// PearCare's data folder copied to another phone, as a move to a new phone does it.
// The copy is refused, "Start again on this phone" (src/ui/Copied.jsx) sets it aside,
// and linking to the old phone brings everything back.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { testNet, waitFor, released } = require('./support/phones')
const { linkPhone } = require('./support/linkPhone')

const DATE = new Date().toLocaleDateString('sv').replace(/-/g, '')

for (const tag of [null, 'v1.0.2']) {
  test('a new phone starts again and is linked to the old one' + (tag ? ', which has ' + tag : ''), { timeout: 120000 }, async (t) => {
    const net = await testNet(t)
    const src = tag ? released(tag, net.tmp()) : undefined
    if (tag && !src) return t.skip('this clone has no ' + tag)
    const oldDir = net.tmp()
    const newDir = net.tmp()

    let old = await net.phone({ dataDir: oldDir, src })
    await old.call('profile:create', { kind: 'self', name: 'Rose' })
    const { itemId } = await old.call('item:add', { type: 'pill', name: 'Heart pill', schedule: { kind: 'daily', times: ['08:00'] } })
    await old.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done' })
    await old.stop()
    execFileSync('cp', ['-a', path.join(oldDir, 'pearcare'), newDir])

    await assert.rejects(net.phone({ dataDir: newDir }), { code: 'DEVICE_FILE' })
    assert.deepEqual(fs.readdirSync(path.join(newDir, 'pearcare')), ['store'], 'nothing is touched before the person asks')

    const phone = await net.phone({ dataDir: newDir, startOver: true })
    const st = await phone.call('care:status')
    assert.equal(st.hasProfile, false)
    assert.deepEqual(fs.readdirSync(path.join(newDir, 'pearcare')).sort(), ['store', 'store-copied'])

    // The old phone still has everything, also with the new version.
    old = await net.phone({ dataDir: oldDir, src })
    if (src) {
      // It has to be updated before it can link.
      const { url } = await old.call('device:startPairing')
      await assert.rejects(phone.call('device:consumePairLink', { url }), /Update the app on your other device first/)
      await old.stop()
      old = await net.phone({ dataDir: oldDir })
    }
    await linkPhone(old, phone)
    await waitFor('the new phone shows Rose', async () => { const s = await phone.call('care:status'); return s.hasProfile && s.ready && s.name === 'Rose' })
    await waitFor('the pill and the mark are back', async () => (await phone.call('today:get', { date: DATE })).find((o) => o.itemId === itemId)?.status === 'done')
  })
}

test('an update keeps the medicines and what was marked', { timeout: 60000 }, async (t) => {
  const net = await testNet(t)
  const src = released('v1.0.2', net.tmp())
  if (!src) return t.skip('this clone has no v1.0.2')
  const dataDir = net.tmp()
  let phone = await net.phone({ dataDir, src })
  await phone.call('profile:create', { kind: 'self', name: 'Rose' })
  const { itemId } = await phone.call('item:add', { type: 'pill', name: 'Heart pill', schedule: { kind: 'daily', times: ['08:00', '20:00'] } })
  await phone.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done' })
  await phone.stop()

  phone = await net.phone({ dataDir })
  const day = await phone.call('today:get', { date: DATE })
  assert.deepEqual(day.map((o) => [o.name, o.slot, o.status || null]), [['Heart pill', '0800', 'done'], ['Heart pill', '2000', null]])
  const plan = await phone.call('plan:get', { from: DATE, days: 2 })
  assert.deepEqual(plan.items.map((i) => [i.name, i.schedule.times]), [['Heart pill', ['08:00', '20:00']]], 'what the reminders are made from')
})
