// Everyone who opens a "Can see" link is on the owner's list, by the name they gave.

const test = require('node:test')
const assert = require('node:assert/strict')
const { testNet, waitFor } = require('./support/phones')
const { linkPhone } = require('./support/linkPhone')

test('three people open one link', async (t) => {
  const net = await testNet(t)
  const rose = await net.phone()
  await rose.call('care:status')
  await rose.call('profile:create', { kind: 'self', name: 'Rose' })
  const { link } = await rose.call('share:create', { scope: 'pills', label: 'Anna' })
  const names = async (p) => (await p.call('share:list'))[0].viewers.map((v) => v.name).sort()
  assert.deepEqual(await names(rose), [])

  for (const displayName of ['Anna', 'Cas', '']) await (await net.phone()).call('follow:join', { link, displayName })
  await waitFor('all three are on the list', async () => (await names(rose)).length === 3)
  assert.deepEqual(await names(rose), ['', 'Anna', 'Cas'])

  // Rose's own tablet shows the same list and is not on it.
  const tablet = await net.phone()
  await linkPhone(rose, tablet)
  await waitFor('the tablet has the list', async () => (await names(tablet)).length === 3)
  await waitFor('the tablet writes to the share', async () => tablet.call('raw:writable', { groupId: (await tablet.call('share:list'))[0].shareId }))
  assert.deepEqual(await names(rose), ['', 'Anna', 'Cas'])
})
