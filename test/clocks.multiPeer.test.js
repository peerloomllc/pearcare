// Phones whose clocks are wrong: 10 minutes or a day ahead. What they write counts
// on every phone, and everybody can change it again (src/careRow.js).

const test = require('node:test')
const assert = require('node:assert/strict')
const { testNet, letHelp, waitFor, MINUTE } = require('./support/phones')
const { ymdOf } = require('../src/schedule')

const D = ymdOf(Date.now())
const DAY = 24 * 60 * MINUTE

for (const [label, ahead] of [['10 minutes', 10 * MINUTE], ['a day', DAY]]) {
  test('a helper\'s phone runs ' + label + ' ahead: marks, undo, changes and removing them all work', async (t) => {
    const net = await testNet(t)
    const [ann, ben] = await Promise.all([net.phone(), net.phone()])
    const mum = (await ann.call('profile:create', { kind: 'other', name: 'Mum' })).profileId
    const { itemId } = await ann.call('item:add', { name: 'Heart pill', schedule: { times: ['08:00'] } })
    const { groupId, inv } = await letHelp(ann, ben, 'Ben', mum)
    const dose = async (phone) => (await phone.call('today:get', { date: D })).find((o) => o.slot === '0800')
    await waitFor('Ben has the pill', () => dose(ben))
    await ben.setClock(ahead)

    await ben.call('log:mark', { date: D, itemId, slot: '0800', status: 'done', care: groupId })
    await waitFor('Ann sees it', async () => (await dose(ann)).status === 'done')
    await ann.call('log:mark', { date: D, itemId, slot: '0800', status: null })
    await waitFor('her undo reaches Ben', async () => !(await dose(ben)).status)
    await ann.call('log:mark', { date: D, itemId, slot: '0800', status: 'done' })
    await waitFor('and her own mark', async () => (await dose(ben)).status === 'done')

    await ben.call('item:update', { itemId, detail: 'two', care: groupId })
    await waitFor('Ann sees his change', async () => (await dose(ann)).detail === 'two')
    await ann.call('item:update', { itemId, detail: 'one' })
    await waitFor('and Ben sees hers', async () => (await dose(ben)).detail === 'one')

    await ann.call('help:remove', { inv })
    await waitFor('Ben is out', async () => !(await ben.call('care:status')).profiles.some((p) => p.id === groupId))
    assert.equal((await dose(ann)).detail, 'one', 'the record moved with everything')
    assert.equal((await dose(ann)).status, 'done')
  })
}

test('the owner\'s phone runs 10 minutes ahead: a helper and family see everything', async (t) => {
  const net = await testNet(t)
  const [ann, ben, cas] = await Promise.all([net.phone(), net.phone(), net.phone()])
  const mum = (await ann.call('profile:create', { kind: 'other', name: 'Mum' })).profileId
  await letHelp(ann, ben, 'Ben', mum)
  await ann.setClock(10 * MINUTE)
  const { itemId } = await ann.call('item:add', { name: 'Heart pill', schedule: { times: ['08:00'] } })
  const { link } = await ann.call('share:create', { scope: 'pills-named', date: D, tz: 0 })
  await cas.call('follow:join', { link, displayName: 'Cas' })
  const card = async () => (await cas.call('follow:list', { date: D }))[0]
  await waitFor('Cas sees the pill', async () => (await card()).today?.[0]?.status === 'open')

  await waitFor('Ben has the pill', async () => (await ben.call('today:get', { date: D })).length === 1)
  await ann.call('log:mark', { date: D, itemId, slot: '0800', status: 'done' })
  await waitFor('Ben sees it', async () => (await ben.call('today:get', { date: D }))[0].status === 'done')
  await waitFor('Cas sees it', async () => (await card()).today[0].status === 'done')
  // Ben undoes it: Ann's phone takes it and tells Cas.
  await ben.call('log:mark', { date: D, itemId, slot: '0800', status: null })
  await waitFor('Ann has the undo', async () => !(await ann.call('today:get', { date: D }))[0].status)
  await waitFor('Cas sees the undo', async () => (await card()).today[0].status === 'open')
})
