// This version together with the released 1.0.2, in both directions: each reads
// what the other writes, and neither loses the other's entries.

const test = require('node:test')
const assert = require('node:assert/strict')
const { testNet, letHelp, waitFor, released } = require('./support/phones')
const { ymdOf, addDays, weekdayOf } = require('../src/schedule')

const D = ymdOf(Date.now())

for (const oldOwner of [true, false]) {
  test('1.0.2 as the ' + (oldOwner ? 'owner' : 'helper'), async (t) => {
    const net = await testNet(t)
    const src = released('v1.0.2', net.tmp())
    if (!src) return t.skip('this clone has no v1.0.2 tag')
    const [ann, ben] = await Promise.all([net.phone(oldOwner ? { src } : {}), net.phone(oldOwner ? {} : { src })])
    const mum = (await ann.call('profile:create', { kind: 'other', name: 'Mum' })).profileId
    const { itemId } = await ann.call('item:add', { name: 'Heart pill', schedule: { times: ['08:00', '20:00'] } })
    const { groupId } = await letHelp(ann, ben, 'Ben', mum)
    const [fresh, old] = oldOwner ? [ben, ann] : [ann, ben]
    const care = (p) => (p === ann ? mum : groupId)
    const dose = async (p, slot = '0800') => (await p.call('today:get', { date: D, care: care(p) })).find((o) => o.slot === slot)
    const mark = (p, status, slot = '0800') => p.call('log:mark', { date: D, itemId, slot, status, care: care(p) })
    await waitFor('Ben has the pill', () => dose(ben))
    if (!oldOwner) await fresh.call('phone:note', { zone: 'Europe/London' })

    // Both ways: mark, undo, mark again.
    await mark(old, 'done')
    await waitFor('new sees old\'s mark', async () => (await dose(fresh)).status === 'done')
    await mark(fresh, 'done')
    await waitFor('new shows both', async () => (await dose(fresh)).twice?.length === 2)
    assert.equal((await dose(old)).status, 'done')
    await mark(old, null)
    await waitFor('old\'s undo counts', async () => !(await dose(fresh)).status)
    await mark(fresh, 'done', '2000')
    await waitFor('old sees new\'s mark', async () => (await dose(old, '2000')).status === 'done')
    // Old marks over it: new keeps its own mark beside it.
    await mark(old, 'done', '2000')
    await waitFor('new still has both', async () => (await dose(fresh, '2000')).twice?.length === 2)

    // Family on the other version than the owner's.
    const cas = await net.phone(oldOwner ? {} : { src })
    const { link } = await ann.call('share:create', { scope: 'pills-named', alerts: true, date: D, tz: 0 })
    await cas.call('follow:join', { link, displayName: 'Cas' })
    const card = async () => (await cas.call('follow:list', { date: D }))[0]
    const evening = async (status) => (await card()).today?.find((e) => e.slot === '2000')?.status === status
    await waitFor('Cas sees the day', () => evening('done'))
    await waitFor('and is on the owner\'s list', async () => (await ann.call('share:list'))[0].viewer?.name === 'Cas')
    await ann.call('log:mark', { date: D, itemId, slot: '2000', status: null, care: mum })
    await ann.call('log:mark', { date: D, itemId, slot: '2000', status: null, care: mum })
    await waitFor('Cas sees the undo', () => evening('open'))

    // Changes to the pill arrive both ways.
    await old.call('item:update', { itemId, detail: 'two', care: care(old) })
    await waitFor('new sees old\'s change', async () => (await dose(fresh)).detail === 'two')
    await fresh.call('item:update', { itemId, detail: 'one', care: care(fresh) })
    await waitFor('old sees new\'s change', async () => (await dose(old)).detail === 'one')
  })
}

test('days with nothing due: a family phone knows them, and 1.0.2 keeps getting the rest', async (t) => {
  const net = await testNet(t)
  const src = released('v1.0.2', net.tmp())
  if (!src) return t.skip('this clone has no v1.0.2 tag')
  const [ann, cas, old] = await Promise.all([net.phone(), net.phone(), net.phone({ src })])
  await ann.call('profile:create', { kind: 'self', name: 'Ann' })
  const tomorrow = weekdayOf(addDays(D, 1))
  const { itemId } = await ann.call('item:add', { name: 'Weekly pill', schedule: { times: ['08:00'], days: [tomorrow] } })
  for (const p of [cas, old]) {
    const { link } = await ann.call('share:create', { scope: 'pills-named', alerts: true, date: D, tz: 0 })
    await p.call('follow:join', { link, displayName: 'Family' })
  }
  const card = async (p) => (await p.call('follow:list', { date: D }))[0]
  await waitFor('both have the share', async () => (await card(cas)).joined && (await card(old)).joined)
  assert.deepEqual((await card(cas)).free, [1, 2, 3, 4, 5, 6, 7].filter((d) => d !== tomorrow))
  assert.equal((await card(cas)).today, null)
  // The pill is due today as well now.
  await ann.call('item:update', { itemId, schedule: { times: ['08:00'], days: [tomorrow, weekdayOf(D)] } })
  for (const p of [cas, old]) await waitFor('today is there', async () => (await card(p)).today?.[0]?.label === 'Weekly pill')
  await waitFor('and no longer free', async () => !(await card(cas)).free.includes(weekdayOf(D)))
  await ann.call('item:update', { itemId, schedule: { times: ['08:00'] } })
  await waitFor('no free days with a daily pill', async () => (await card(cas)).free.length === 0)
  await ann.call('log:mark', { date: D, itemId, slot: '0800', status: 'done' })
  for (const p of [cas, old]) await waitFor('the mark is there', async () => (await card(p)).today?.[0]?.status === 'done')
})
