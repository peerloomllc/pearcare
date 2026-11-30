const test = require('node:test')
const assert = require('node:assert')
const { findEntry } = require('../src/careProfiles')

const own = { id: 'p1', own: true, row: { profileId: 'p1' } }
const helped = (id, row = {}) => ({ id, own: false, groupId: id, row: { groupId: id, ...row } })

test('findEntry: a current id matches directly', async () => {
  const entries = [own, helped('g1')]
  assert.strictEqual((await findEntry(entries, 'g1')).id, 'g1')
  assert.strictEqual((await findEntry(entries, 'p1')).id, 'p1')
})

test('findEntry: an old id finds the base it moved to while movedFrom is kept', async () => {
  const entries = [own, helped('g2', { movedFrom: 'g1' })]
  assert.strictEqual((await findEntry(entries, 'g1')).id, 'g2')
})

test('findEntry: an older id in alsoFrom still resolves', async () => {
  const entries = [helped('g3', { movedFrom: 'g2', alsoFrom: ['g1'] })]
  assert.strictEqual((await findEntry(entries, 'g1')).id, 'g3')
})

test('findEntry: after cleanup, follows movedTo on the dropped rows, over two moves', async () => {
  const entries = [own, helped('g3')]
  const movedTo = { g1: 'g2', g2: 'g3' }
  assert.strictEqual((await findEntry(entries, 'g1', async (g) => movedTo[g] || null)).id, 'g3')
})

test('findEntry: unknown ids and loops give null', async () => {
  const entries = [own, helped('g9')]
  assert.strictEqual(await findEntry(entries, 'nope', async () => null), null)
  assert.strictEqual(await findEntry(entries, 'a', async (g) => (g === 'a' ? 'b' : 'a')), null)
  assert.strictEqual(await findEntry(entries, ''), null)
})

test('findEntry: an own profile never claims a helped base id through movedFrom', async () => {
  const ownMoved = { id: 'p1', own: true, row: { profileId: 'p1', movedFrom: 'g1' } }
  assert.strictEqual(await findEntry([ownMoved], 'g1'), null)
})
