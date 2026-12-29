// The same dose marked by two people, on phones of their own (src/marks.js):
// one after the other, both offline, from a closed app, and from two phones of
// one person. Two profiles, so nothing shows up with the other one.

const test = require('node:test')
const assert = require('node:assert/strict')
const { testNet, letHelp, waitFor, MINUTE } = require('./support/phones')
const { ymdOf } = require('../src/schedule')

const D = ymdOf(Date.now())
const names = (marks) => (marks || []).map((m) => (m.me ? 'me' : m.name))

async function home (t) {
  const net = await testNet(t)
  const [ann, ben] = await Promise.all([net.phone(), net.phone()])
  await ann.call('me:set', { name: 'Ann' })
  const mum = (await ann.call('profile:create', { kind: 'other', name: 'Mum' })).profileId
  const rex = (await ann.call('profile:create', { kind: 'pet', name: 'Rex', add: true })).profileId
  const heart = (await ann.call('item:add', { name: 'Heart pill', schedule: { times: ['08:00', '20:00'] }, care: mum })).itemId
  const worm = (await ann.call('item:add', { name: 'Worm pill', schedule: { times: ['08:00'] }, care: rex })).itemId
  await ann.call('phone:note', { zone: 'Europe/London' })
  const { groupId } = await letHelp(ann, ben, 'Ben', mum)
  await waitFor('Ben has the pill', async () => (await ben.call('today:get', { date: D, care: groupId })).length === 2)
  const dose = async (phone, care, slot = '0800') => (await phone.call('today:get', { date: D, care })).find((o) => o.slot === slot)
  return { net, ann, ben, mum, rex, heart, worm, groupId, dose }
}

test('two people mark one dose: both stay, everyone sees it, Undo takes back one\'s own', async (t) => {
  const { ann, ben, mum, rex, heart, worm, groupId, dose } = await home(t)
  await ann.call('log:mark', { date: D, itemId: worm, slot: '0800', status: 'done', care: rex })
  await ann.call('log:mark', { date: D, itemId: heart, slot: '0800', status: 'done', care: mum })
  const seen = await waitFor('Ben sees Ann', async () => { const o = await dose(ben, groupId); return o.status && o })
  assert.deepEqual(names(seen.marks), ['Ann'], 'the helper sees the owner\'s name')
  assert.equal(seen.twice, undefined)

  await ben.call('log:mark', { date: D, itemId: heart, slot: '0800', status: 'done', care: groupId })
  assert.deepEqual(names((await dose(ben, groupId)).twice), ['Ann', 'me'])
  await waitFor('Ann sees both', async () => names((await dose(ann, mum)).twice).join() === 'me,Ben')
  const plan = await ann.call('plan:get', { from: D })
  assert.deepEqual(plan.twice.map((x) => [x.care, x.item, names(x.marks).join()]), [[mum, 'Heart pill', 'me,Ben']], 'only this profile')
  const other = await dose(ann, rex)
  assert.deepEqual([other.status, names(other.marks), other.twice], ['done', [undefined], undefined], 'one person on that record: no name')

  // Skip never hides a given dose.
  await ben.call('log:mark', { date: D, itemId: heart, slot: '0800', status: 'skipped', care: groupId })
  await waitFor('Ben\'s mark is gone, Ann\'s stays', async () => names((await dose(ann, mum)).marks).join() === 'me')
  assert.equal((await dose(ben, groupId)).status, 'done')
  await ben.call('log:mark', { date: D, itemId: heart, slot: '0800', status: 'done', care: groupId })
  await ben.call('log:mark', { date: D, itemId: heart, slot: '0800', status: null, care: groupId })
  assert.deepEqual(names((await dose(ben, groupId)).marks), ['Ann'])
  await ben.call('log:mark', { date: D, itemId: heart, slot: '0800', status: null, care: groupId })
  await waitFor('all undone, and it stays undone', async () => !(await dose(ann, mum)).status)
  assert.equal((await dose(ann, mum)).status, null, 'Ann\'s phone does not bring her mark back')
})

test('both phones offline: the mark that was replaced comes back', async (t) => {
  const { ann, ben, mum, heart, groupId, dose } = await home(t)
  await Promise.all([ann.online(false), ben.online(false)])
  await ann.call('log:mark', { date: D, itemId: heart, slot: '0800', status: 'done', care: mum, at: Date.now() - 20 * MINUTE })
  // Ben marks and undoes the evening one, which Ann gave, without knowing.
  await ann.call('log:mark', { date: D, itemId: heart, slot: '2000', status: 'done', care: mum })
  await new Promise((resolve) => setTimeout(resolve, 20))
  await ben.call('log:mark', { date: D, itemId: heart, slot: '0800', status: 'done', care: groupId })
  await ben.call('log:mark', { date: D, itemId: heart, slot: '2000', status: 'done', care: groupId })
  await ben.call('log:mark', { date: D, itemId: heart, slot: '2000', status: null, care: groupId })
  assert.deepEqual(names((await dose(ben, groupId)).marks), ['me'])
  await Promise.all([ann.online(true), ben.online(true)])
  await waitFor('Ann sees both', async () => names((await dose(ann, mum)).twice).join() === 'me,Ben')
  await waitFor('Ben sees both', async () => names((await dose(ben, groupId)).twice).join() === 'Ann,me')
  await waitFor('the evening one is Ann\'s', async () => names((await dose(ben, groupId, '2000')).marks).join() === 'Ann')
})

test('one person\'s two phones count as one; a late tap from a closed app keeps its own time', async (t) => {
  const { net, ann, ben, mum, heart, groupId, dose } = await home(t)
  const tab = await net.phone()
  await tab.call('care:status')
  const { url } = await ann.call('device:startPairing')
  await tab.call('device:consumePairLink', { url })
  await waitFor('the tablet has Mum', async () => (await tab.call('care:status')).profiles?.some((p) => p.id === mum))
  await waitFor('the tablet may write', async () => (await dose(tab, mum)) && tab.call('log:mark', { date: D, itemId: heart, slot: '2000', status: 'done', care: mum }), 30000)
  await waitFor('Ann sees the tablet', async () => (await dose(ann, mum, '2000')).status === 'done')

  await ann.call('log:mark', { date: D, itemId: heart, slot: '0800', status: 'done', care: mum })
  await waitFor('the tablet sees Ann', async () => (await dose(tab, mum)).status === 'done')
  await tab.call('log:mark', { date: D, itemId: heart, slot: '0800', status: 'done', care: mum })
  const mine = await dose(tab, mum)
  assert.deepEqual([names(mine.marks), mine.twice], [['me'], undefined])

  // Ben tapped "Gave it" an hour ago with PearCare closed; it is written now.
  await waitFor('Ben sees Ann', async () => (await dose(ben, groupId)).status === 'done')
  const at = Date.now() - 60 * MINUTE
  await ben.call('log:mark', { date: D, itemId: heart, slot: '0800', status: 'done', at, care: groupId })
  await waitFor('Ben was first', async () => { const o = await dose(tab, mum); return names(o.twice).join() === 'Ben,me' && o.twice[0].at === at })
})
