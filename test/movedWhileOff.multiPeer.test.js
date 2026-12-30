// A phone that was off while the care log moved to new keys more than once: what
// was marked on it meanwhile is not lost.

const test = require('node:test')
const assert = require('node:assert/strict')
const { testNet, letHelp, waitFor, released } = require('./support/phones')
const { linkPhone } = require('./support/linkPhone')

const d = new Date()
const DATE = String(d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate())
const at = async (p, itemId, slot, care) => {
  const o = (await p.call('today:get', { date: DATE, care })).find((x) => x.itemId === itemId && x.slot === slot)
  return o && (o.status || 'open')
}

async function rose (net) {
  const owner = await net.phone()
  await owner.call('profile:create', { kind: 'self', name: 'Rose' })
  const { itemId } = await owner.call('item:add', { type: 'pill', name: 'Heart pill', schedule: { times: ['08:00', '20:00'] } })
  return { owner, itemId }
}

const logOf = async (p) => {
  const { profileId } = await p.call('care:status')
  return (await p.call('raw:local', { key: 'personal:profile:' + profileId })).groupId
}
// The third move: a helper link that was cancelled.
async function cancelInvite (owner) {
  const before = await logOf(owner)
  const { inv } = await owner.call('help:create', { label: 'Dan' })
  await owner.call('help:decline', { inv })
  await waitFor('the log moved', async () => (await logOf(owner)) !== before)
}

for (const version of ['now', 'v1.0.2']) {
  test('a helper (' + version + ') whose phone was off during three moves', { timeout: 200000 }, async (t) => {
    const net = await testNet(t)
    const src = version === 'now' ? undefined : released(version, net.tmp())
    if (src === null) return t.skip('no ' + version + ' here')
    const { owner, itemId } = await rose(net)
    const [ann, ben, cam] = await Promise.all([net.phone(src ? { src } : {}), net.phone(), net.phone()])
    const a = await letHelp(owner, ann, 'Ann')
    const b = await letHelp(owner, ben, 'Ben')
    const c = await letHelp(owner, cam, 'Cam')
    await waitFor('Ann sees the pill', async () => (await at(ann, itemId, '0800', a.groupId)) === 'open')

    await ann.online(false)
    await ann.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done', care: a.groupId })
    await owner.call('help:remove', { inv: b.inv })
    await owner.call('help:remove', { inv: c.inv })
    await cancelInvite(owner)
    await owner.call('log:mark', { date: DATE, itemId, slot: '2000', status: 'done' })
    await ann.online(true)

    const now = await waitFor('Ann follows', async () => { const m = await ann.call('help:mine'); return m.length === 1 && m[0].state === 'helping' && m[0].groupId === (await logOf(owner)) && m[0] }, 90000)
    await waitFor('Ann sees what Rose marked', async () => (await at(ann, itemId, '2000', now.groupId)) === 'done', 30000)
    await waitFor('Rose sees what Ann marked while offline', async () => (await at(owner, itemId, '0800')) === 'done', 20000)
  })
}

test('an own second phone that was off during three moves', { timeout: 200000 }, async (t) => {
  const net = await testNet(t)
  const { owner, itemId } = await rose(net)
  const [tablet, ben, cam] = await Promise.all([net.phone(), net.phone(), net.phone()])
  await linkPhone(owner, tablet)
  await waitFor('the tablet has the log', async () => (await tablet.call('care:status')).ready && (await at(tablet, itemId, '0800')) === 'open', 60000)
  await waitFor('the tablet may write', async () => { await tablet.call('log:mark', { date: '20261201', itemId, slot: '0800', status: 'done' }); return true }, 60000)
  const b = await letHelp(owner, ben, 'Ben')
  const c = await letHelp(owner, cam, 'Cam')
  await new Promise((r) => setTimeout(r, 3000))

  await tablet.online(false)
  await tablet.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done' })
  await owner.call('help:remove', { inv: b.inv })
  await owner.call('help:remove', { inv: c.inv })
  await cancelInvite(owner)
  await owner.call('log:mark', { date: DATE, itemId, slot: '2000', status: 'done' })
  await tablet.online(true)
  await waitFor('the tablet sees what the phone marked', async () => (await at(tablet, itemId, '2000')) === 'done', 90000)
  await waitFor('the phone sees what the tablet marked while offline', async () => (await at(owner, itemId, '0800')) === 'done', 30000)
})
