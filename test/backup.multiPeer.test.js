// Making a backup file on one phone and opening it on another (src/backup.js).

const test = require('node:test')
const assert = require('node:assert/strict')
const { testNet, letHelp, waitFor, released } = require('./support/phones')
const { ymdOf, addDays } = require('../src/schedule')
const file = require('../src/backupFile')

const D = ymdOf(Date.now())
const YESTERDAY = addDays(D, -1)
const PASSWORD = 'river lemon'
const DAY = 24 * 60 * 60 * 1000

// Ann looks after Mum and herself, Ben helps with Mum. Both marked something.
async function family (t, net, opts = {}) {
  const [ann, ben] = await Promise.all([net.phone(opts), net.phone()])
  const mum = (await ann.call('profile:create', { kind: 'other', name: 'Mum' })).profileId
  await ann.call('me:set', { name: 'Ann' })
  const { itemId } = await ann.call('item:add', { name: 'Heart pill', detail: 'with water', schedule: { times: ['08:00', '20:00'], days: [1, 2, 3, 4, 5, 6, 7] }, care: mum })
  const { groupId } = await letHelp(ann, ben, 'Ben', mum)
  await waitFor('Ben has the pill', async () => (await ben.call('item:list', { care: groupId })).length === 1)
  await ann.call('log:mark', { date: YESTERDAY, itemId, slot: '0800', status: 'done', at: Date.now() - DAY, care: mum })
  await ann.call('log:mark', { date: YESTERDAY, itemId, slot: '2000', status: 'skipped', care: mum })
  await ben.call('log:mark', { date: D, itemId, slot: '0800', status: 'done', care: groupId })
  await waitFor('Ann sees Ben\'s mark', async () => (await history(ann, itemId, mum)).length === 3)
  return { ann, ben, mum, itemId, groupId }
}
const history = async (p, itemId, care) => (await p.call('item:history', { itemId, date: D, tz: 0, care })).filter((h) => h.status)
const words = (h) => h.map((x) => [x.date, x.slot, x.status, x.at, (x.marks || []).map((m) => (m.me ? 'me' : m.name))])

// The same backup with a mark on each of `n` days before it.
function manyMarks (text, itemId, n) {
  const payload = file.open(text, PASSWORD)
  for (let i = 1; i <= n; i++) payload.profiles[0].marks.push({ key: addDays(D, -1 - i) + ':' + itemId + ':0800', status: 'done', marks: [{ by: 'owner', at: Date.now() - i * DAY }] })
  return file.seal(payload, PASSWORD)
}

test('everything is back on a new phone, with who gave what', async (t) => {
  const net = await testNet(t)
  const { ann, mum, itemId } = await family(t, net)
  await ann.call('profile:create', { kind: 'self', name: 'Ann', add: true })
  const self = (await ann.call('care:status')).profiles.find((p) => p.kind === 'self').id
  await ann.call('pref:set', { voice: 'snarky', care: self })
  await ann.call('item:add', { name: 'Vitamin D', schedule: { times: ['09:00'] }, care: self })
  await ann.call('share:create', { scope: 'pills', label: 'Clara', date: D, tz: 0, care: mum })
  const { text } = await ann.call('backup:make', { password: PASSWORD })

  const phone = await net.phone()
  await assert.rejects(phone.call('backup:open', { text, password: 'something else' }), { code: 'WRONG_PASSWORD' })
  assert.equal((await phone.call('care:status')).hasProfile, false, 'nothing was written')
  const r = await phone.call('backup:open', { text, password: PASSWORD })
  assert.deepEqual(r.added.map((p) => [p.name, p.kind]), [['Mum', 'other'], ['Ann', 'self']])
  assert.deepEqual([r.here, r.connected.sort()], [[], ['Ben', 'Clara']])

  const st = await phone.call('care:status')
  assert.deepEqual([st.me, st.profiles.map((p) => p.name)], ['Ann', ['Mum', 'Ann']])
  const [m, a] = r.added.map((p) => p.profileId)
  assert.equal((await phone.call('pref:get', { care: a })).voice, 'snarky')
  const plain = (list) => list.map(({ itemId, type, name, detail, schedule, active }) => ({ itemId, type, name, detail, schedule, active }))
  assert.deepEqual(plain(await phone.call('item:list', { care: m })), plain(await ann.call('item:list', { care: mum })))
  assert.deepEqual(plain(await phone.call('item:list', { care: a })), plain(await ann.call('item:list', { care: self })))
  const before = words(await history(ann, itemId, mum))
  assert.deepEqual(words(await history(phone, itemId, m)), before)
  assert.deepEqual(before.map((h) => h[4][0]), ['Ben', 'me', 'me'])
  // Nobody knows what was given since the backup, so nothing counts as missed.
  assert.deepEqual((await phone.call('item:history', { itemId, date: D, tz: 0, care: m })).filter((h) => !h.status), [])

  // Once is enough, also with a newer file, and also on the phone it came from.
  for (const p of [phone, ann]) {
    const again = await p.call('backup:open', { text, password: PASSWORD })
    assert.deepEqual([again.added.length, again.here.map((x) => x.name)], [0, ['Mum', 'Ann']])
  }
})

test('a helper makes the file and the owner opens it on a new phone', async (t) => {
  const net = await testNet(t)
  const { ann, ben, itemId, mum, groupId } = await family(t, net)
  const { text } = await ben.call('backup:make', { password: PASSWORD, care: groupId })
  await assert.rejects(ben.call('backup:make', { password: PASSWORD }), /no profile yet/)
  assert.deepEqual((await ben.call('backup:open', { text, password: PASSWORD })).here.map((p) => p.name), ['Mum'], 'Ben already helps Mum')

  const phone = await net.phone()
  // Started setting up already, with nothing in it yet.
  await phone.call('profile:create', { kind: 'self', name: 'Ann' })
  await phone.call('me:set', { name: 'Ann' })
  const r = await phone.call('backup:open', { text, password: PASSWORD })
  const cas = await net.phone()
  const { groupId: restored } = await letHelp(phone, cas, 'Cas', r.added[0].profileId)
  await waitFor('a new helper sees who gave it before', async () => (await history(cas, itemId, restored)).flatMap((h) => h.marks.map((m) => m.name)).join() === 'Ben,Ann,Ann')
  assert.deepEqual(words(await history(phone, itemId, r.added[0].profileId)), words(await history(ann, itemId, mum)))
})

test('a new and still empty "Myself" makes room, one with medicines stays', async (t) => {
  const net = await testNet(t)
  const [old, phone, busy] = await Promise.all([net.phone(), net.phone(), net.phone()])
  await old.call('profile:create', { kind: 'self', name: 'Rose' })
  await old.call('item:add', { name: 'Heart pill', schedule: { times: ['08:00'] } })
  const { text } = await old.call('backup:make', { password: PASSWORD })
  for (const p of [phone, busy]) await p.call('profile:create', { kind: 'self', name: 'Rose' })
  await busy.call('item:add', { name: 'New pill', schedule: { times: ['08:00'] } })

  await phone.call('backup:open', { text, password: PASSWORD })
  assert.deepEqual((await phone.call('care:status')).profiles.map((p) => p.name), ['Rose'])
  assert.deepEqual((await phone.call('item:list')).map((i) => i.name), ['Heart pill'])
  const r = await busy.call('backup:open', { text, password: PASSWORD })
  assert.deepEqual([r.added.length, r.here.map((p) => p.name)], [0, ['Rose']])
  assert.deepEqual((await busy.call('item:list')).map((i) => i.name), ['New pill'])
})

test('phones with 1.0.2 work with a restored care log', async (t) => {
  const net = await testNet(t)
  const src = released('v1.0.2', net.tmp())
  if (!src) return t.skip('this clone has no v1.0.2 tag')
  const { ann, itemId } = await family(t, net)
  const { text } = await ann.call('backup:make', { password: PASSWORD })
  const phone = await net.phone()
  const care = (await phone.call('backup:open', { text, password: PASSWORD })).added[0].profileId

  const [tablet, cas] = await Promise.all([net.phone({ src }), net.phone({ src })])
  const { url } = await phone.call('device:startPairing')
  await tablet.call('device:consumePairLink', { url })
  const { groupId } = await letHelp(phone, cas, 'Cas', care)
  const dose = async (p, id, slot) => (await p.call('today:get', { date: D, care: id })).find((o) => o.slot === slot)
  for (const [p, id] of [[tablet, care], [cas, groupId]]) {
    await waitFor('the old mark is there', async () => (await dose(p, id, '0800'))?.status === 'done')
    await waitFor('it may write', () => p.call('log:mark', { date: D, itemId, slot: '2000', status: 'done', care: id }))
    await waitFor('the new phone sees the mark', async () => (await dose(phone, care, '2000')).status === 'done')
    await p.call('log:mark', { date: D, itemId, slot: '2000', status: null, care: id })
    await waitFor('and the undo', async () => !(await dose(phone, care, '2000')).status)
  }
})

test('closed while a backup is being opened: nothing half shows, and it opens the next time', async (t) => {
  const net = await testNet(t)
  const { ann, itemId } = await family(t, net)
  const text = manyMarks((await ann.call('backup:make', { password: PASSWORD })).text, itemId, 3000)
  const dataDir = net.tmp()
  let phone = await net.phone({ dataDir })
  phone.call('backup:open', { text, password: PASSWORD }).catch(() => {})
  await waitFor('it has started', async () => (await phone.call('raw:local', { key: 'local:backup:opening' })), 5000)
  await phone.stop()
  phone = await net.phone({ dataDir })
  assert.equal((await phone.call('care:status')).hasProfile, false)
  await phone.call('backup:open', { text, password: PASSWORD })
  assert.deepEqual((await phone.call('care:status')).profiles.map((p) => p.name), ['Mum'])
  assert.equal(await phone.call('raw:local', { key: 'local:backup:opening' }), null)
})

test('Today asks for a backup after a week, again after a month and never with a second phone', async (t) => {
  const net = await testNet(t)
  const phone = await net.phone()
  const ask = async (days) => { await phone.setClock(days * DAY); return (await phone.call('backup:status')).ask }
  await phone.call('profile:create', { kind: 'self', name: 'Rose' })
  assert.equal(await ask(8), null, 'no medicine yet')
  await phone.call('item:add', { name: 'Heart pill', schedule: { times: ['08:00'] } })
  assert.deepEqual([await ask(6), await ask(8)], [null, 'first'])
  await phone.call('backup:later')
  assert.deepEqual([await ask(20), await ask(23)], [null, 'first'])
  await phone.call('backup:make', { password: PASSWORD })
  assert.equal(await ask(23), 'first', 'made, but not sent or saved')
  await phone.call('backup:done')
  assert.deepEqual([await ask(23), await ask(60)], [null, null], 'nothing changed since')
  await phone.call('item:add', { name: 'Vitamin D', schedule: { times: ['08:00'] } })
  assert.deepEqual([await ask(50), await ask(60)], [null, 'again'])

  await phone.setClock(0)
  const tablet = await net.phone()
  const { url } = await phone.call('device:startPairing')
  await tablet.call('device:consumePairLink', { url })
  await waitFor('the tablet is listed', async () => (await phone.call('device:list')).some((d) => !d.self))
  assert.equal(await ask(60), null)
})
