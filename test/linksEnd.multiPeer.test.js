// A "Can help" link that ended without letting anyone in: the care log moves to
// new keys. Helpers and own phones follow and keep everything, whoever still has
// the link gets nothing new.

const test = require('node:test')
const assert = require('node:assert/strict')
const { testNet, letHelp, waitFor, released } = require('./support/phones')
const { linkPhone } = require('./support/linkPhone')

const HOUR = 60 * 60 * 1000
const d = new Date()
const DATE = String(d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate())
const pills = async (p, care) => (await p.call('item:list', { care })).map((i) => i.name).sort().join()
const dose = async (p, itemId, slot, care) => (await p.call('today:get', { date: DATE, care })).find((o) => o.itemId === itemId && o.slot === slot)?.status
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function rose (net, opts) {
  const owner = await net.phone(opts)
  await owner.call('care:status') // as the app does on opening: starts the automatic work
  const { profileId } = await owner.call('profile:create', { kind: 'self', name: 'Rose' })
  const { itemId } = await owner.call('item:add', { type: 'pill', name: 'Heart pill', schedule: { times: ['08:00', '20:00'] } })
  const row = () => owner.call('raw:local', { key: 'personal:profile:' + profileId })
  return { owner, profileId, itemId, row, log: async () => (await row()).groupId }
}
// Ann helps, and stays the one who must not notice anything.
async function withAnn (net) {
  const r = await rose(net)
  const ann = await net.phone()
  await letHelp(r.owner, ann, 'Ann')
  return { ...r, ann, mine: async () => { const m = await ann.call('help:mine'); return m.length === 1 && m[0].state === 'helping' ? m[0].groupId : null } }
}
const answerOf = async (p) => (await p.call('help:mine'))[0]?.state

test('declined: the log moves, the helper follows, the other person gets nothing new', async (t) => {
  const net = await testNet(t)
  const { owner, ann, log, mine } = await withAnn(net)
  const old = await log()
  const ben = await net.phone()
  const { link, inv } = await owner.call('help:create', { label: 'Ben' })
  await ben.call('help:join', { link, displayName: 'Ben' })
  await waitFor('Ben asks', async () => (await owner.call('help:list')).find((x) => x.inv === inv)?.state === 'waiting')
  await pause(1000)
  assert.equal(await log(), old, 'nothing moves while someone waits for an answer')

  await owner.call('help:decline', { inv })
  await waitFor('the log moved', async () => (await log()) !== old)
  await waitFor('Ben hears no', async () => (await answerOf(ben)) === 'declined')
  await owner.call('item:add', { type: 'pill', name: 'New pill', schedule: { times: ['08:00'] } })
  await waitFor('Ann follows', async () => (await mine()) === (await log()))
  await waitFor('Ann sees the new pill', async () => (await pills(ann, await mine())) === 'Heart pill,New pill')
  assert.equal(await ben.call('raw:count', { groupId: old, prefix: 'item:' }), 1, 'Ben has what he saw before')
  assert.deepEqual((await owner.call('help:list')).map((x) => x.name), ['Ann'])
})

test('cancelled: a new link right after works, the old one says it is cancelled', async (t) => {
  const net = await testNet(t)
  const { owner, ann, log, mine } = await withAnn(net)
  const old = await log()
  const first = await owner.call('help:create', { label: 'Ben' })
  await owner.call('help:decline', { inv: first.inv })
  const second = await owner.call('help:create', { label: 'Ben' })
  assert.notEqual(await log(), old, 'moved before the new link was made')
  await owner.call('item:add', { type: 'pill', name: 'New pill', schedule: { times: ['08:00'] } })

  const [ben, cam] = await Promise.all([net.phone(), net.phone()])
  await cam.call('help:join', { link: first.link, displayName: 'Cam' })
  await ben.call('help:join', { link: second.link, displayName: 'Ben' })
  await waitFor('Cam hears it was cancelled', async () => (await answerOf(cam)) === 'gone')
  assert.ok((await cam.call('raw:count', { groupId: old, prefix: 'item:' })) <= 1)
  await waitFor('Ben asks', async () => (await owner.call('help:list')).find((x) => x.inv === second.inv)?.state === 'waiting')
  await owner.call('help:approve', { inv: second.inv })
  await waitFor('Ben helps', async () => (await answerOf(ben)) === 'helping')
  const now = await log()
  await pause(17000)
  assert.equal(await log(), now, 'a used link does not move the log')
  await waitFor('Ann follows', async () => (await mine()) === now)
})

test('ran out: one move, the card stays, the next link works', async (t) => {
  const net = await testNet(t)
  const { owner, ann, log, row, mine } = await withAnn(net)
  const old = await log()
  await owner.call('help:create', { label: 'Ben' })
  await owner.call('help:create', { label: 'Cam' })
  await Promise.all([owner, ann].map((p) => p.setClock(25 * HOUR)))
  await waitFor('the log moved', async () => (await log()) !== old, 30000)
  await waitFor('Ann follows', async () => (await mine()) === (await log()))
  assert.deepEqual((await owner.call('help:list')).map((x) => [x.label, x.state]), [['Ann', 'helping'], ['Ben', 'expired'], ['Cam', 'expired']])
  const now = await log()
  await pause(17000)
  assert.equal(await log(), now, 'only one move')
  assert.equal((await row()).movedFrom, old)
  assert.equal(await owner.call('raw:local', { key: 'groups:joined:' + old }), null, 'the old log is closed')
})

test('another link still open: it keeps working, then the log moves', async (t) => {
  const net = await testNet(t)
  const { owner, log } = await rose(net)
  const old = await log()
  const a = await owner.call('help:create', { label: 'Ben' })
  const b = await owner.call('help:create', { label: 'Dan' })
  await owner.call('help:decline', { inv: a.inv })
  await pause(17000)
  assert.equal(await log(), old, 'waits for the other link')
  const dan = await net.phone()
  await dan.call('help:join', { link: b.link, displayName: 'Dan' })
  await waitFor('Dan asks', async () => (await owner.call('help:list')).find((x) => x.inv === b.inv)?.state === 'waiting')
  await owner.call('help:approve', { inv: b.inv })
  await waitFor('the log moved', async () => (await log()) !== old, 30000)
  await waitFor('Dan follows', async () => { const m = await dan.call('help:mine'); return m.length === 1 && m[0].state === 'helping' && m[0].groupId === (await log()) }, 30000)
})

test('a helper who comes back after 40 days', async (t) => {
  const net = await testNet(t)
  const { owner, ann, itemId, log, mine } = await withAnn(net)
  const old = await log()
  await ann.online(false)
  await ann.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done', care: old })
  const { inv } = await owner.call('help:create', { label: 'Ben' })
  await owner.call('help:decline', { inv })
  await waitFor('the log moved', async () => (await log()) !== old)
  await Promise.all([owner, ann].map((p) => p.setClock(40 * 24 * HOUR)))
  await pause(17000)
  await ann.online(true)
  await waitFor('Ann follows', async () => (await mine()) === (await log()), 60000)
  await waitFor('her mark arrives', async () => (await dose(owner, itemId, '0800')) === 'done')
})

test('two own phones: a link that ran out moves the log once', async (t) => {
  const net = await testNet(t)
  const { owner, log, row, profileId } = await rose(net)
  const tablet = await net.phone()
  await linkPhone(owner, tablet)
  const old = await log()
  await waitFor('the tablet may write', async () => (await tablet.call('raw:writable', { groupId: old })), 60000)
  await owner.call('help:create', { label: 'Ben' })
  await waitFor('the tablet has the link', async () => (await tablet.call('help:list')).length === 1)
  await Promise.all([owner, tablet].map((p) => p.setClock(26 * HOUR)))
  await waitFor('the log moved', async () => (await log()) !== old, 30000)
  await pause(17000)
  const r = await row()
  assert.equal(r.movedFrom, old, 'once')
  assert.equal(r.alsoFrom, undefined)
  await waitFor('the tablet follows', async () => (await tablet.call('raw:local', { key: 'personal:profile:' + profileId })).groupId === r.groupId && tablet.call('raw:writable', { groupId: r.groupId }), 60000)
})

test('cancelled with 1.0.2: the update moves the log once', async (t) => {
  const net = await testNet(t)
  const src = released('v1.0.2', net.tmp())
  if (!src) return t.skip('this clone has no v1.0.2')
  const dataDir = net.tmp()
  const { owner, itemId, log, profileId } = await rose(net, { src, dataDir })
  await owner.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done' })
  const old = await log()
  for (const label of ['Ben', 'Cam']) await owner.call('help:decline', { inv: (await owner.call('help:create', { label })).inv })
  await owner.stop()

  const phone = await net.phone({ dataDir })
  const row = () => phone.call('raw:local', { key: 'personal:profile:' + profileId })
  await phone.call('care:status')
  const { groupId } = await waitFor('the log moved', async () => { const r = await row(); return r.groupId !== old && r }, 30000)
  assert.equal(await dose(phone, itemId, '0800'), 'done')
  await pause(17000)
  assert.equal((await row()).groupId, groupId, 'once')
})

test('a helper who was stopped while their phone was off: what they marked does not count', async (t) => {
  const net = await testNet(t)
  const { owner, ann, itemId, log } = await withAnn(net)
  const old = await log()
  const ben = await net.phone()
  const { inv } = await letHelp(owner, ben, 'Ben')
  await ben.online(false)
  await ben.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done', care: old })
  await ann.online(false) // still helps, so the old log stays
  await ann.call('log:mark', { date: DATE, itemId, slot: '2000', status: 'done', care: old })
  await owner.call('help:remove', { inv })
  await ben.online(true)
  await pause(17000)
  await ann.online(true)
  await waitFor("Ann's mark arrives", async () => (await dose(owner, itemId, '2000')) === 'done')
  await pause(17000)
  assert.equal(await owner.call('raw:get', { groupId: await log(), key: 'log:' + DATE + ':' + itemId + ':0800' }), null)
})
