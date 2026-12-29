// Mum lives in London, her son helps from New York and her sister follows her day
// from Sydney (src/zone.js). Each phone runs in its own time zone.

const test = require('node:test')
const assert = require('node:assert/strict')
const { testNet, letHelp, waitFor } = require('./support/phones')
const { planWindow } = require('../src/schedule')
const { planFollowAlerts } = require('../src/followAlerts')

const LONDON = 'Europe/London'
const NY = 'America/New_York'
const at = (h, m = 0, d = 30) => Date.UTC(2026, 11, d, h, m) // London in winter
const words = { timeWords: (ms) => new Date(ms).toISOString().slice(11, 16), dateWords: String }
const plan = async (phone, now) => {
  const p = await phone.call('plan:get', { from: '20261229', days: 3 })
  const zones = Object.fromEntries(Object.entries(p.people).map(([id, x]) => [id, x.zone]))
  return { p, occ: planWindow(p.items, { now, days: 3, status: p.status, zones }) }
}

test('a helper in New York and family in Sydney get London times, and Today is Mum\'s day', async (t) => {
  const net = await testNet(t)
  const [mum, son, sis] = await Promise.all([net.phone({ tz: LONDON }), net.phone({ tz: NY }), net.phone({ tz: 'Australia/Sydney' })])
  const setAll = (ms) => Promise.all([mum, son, sis].map((p) => p.setClock(ms - Date.now())))
  const id = (await mum.call('profile:create', { kind: 'self', name: 'Mum' })).profileId
  const { groupId } = await letHelp(mum, son, 'Ben', id)
  await setAll(at(7, 0, 28)) // the pill is a day old on the 29th
  const { itemId } = await mum.call('item:add', { name: 'Heart pill', schedule: { times: ['08:00', '20:00'] } })
  // 01:05 in London on the 30th: 20:05 the day before in New York, 12:05 in Sydney.
  await setAll(at(1, 5))
  await mum.call('phone:note', { zone: LONDON })
  await son.call('phone:note', { zone: NY })
  await son.call('remind:set', { id: groupId, on: true })
  await waitFor('the zone arrives', async () => (await son.call('care:status')).active.zone === LONDON)
  assert.equal((await mum.call('care:status')).active.zone, null, 'her own phone simply uses its clock')

  const { occ } = await plan(son, at(1, 5))
  assert.deepEqual(occ.slice(0, 2).map((o) => [o.date, o.time, o.at, o.zone]), [['20261230', '08:00', at(8), LONDON], ['20261230', '20:00', at(20), LONDON]])
  const today = await son.call('today:get', { date: '20261229', tz: 300 })
  assert.deepEqual(today.map((o) => [o.date, o.slot, o.status]), [['20261230', '0800', null], ['20261230', '2000', null]])

  // Yesterday's two pills were not marked: only those are "Not marked".
  const hist = await son.call('item:history', { itemId, date: '20261229', tz: 300, care: groupId })
  assert.deepEqual(hist.map((h) => [h.date, h.slot, h.status]), [['20261229', '2000', null], ['20261229', '0800', null], ['20261228', '2000', null], ['20261228', '0800', null]])

  // "Gave it just now" at 07:40 her time marks the 08:00 one of her day.
  await setAll(at(7, 40))
  const did = await son.call('log:did', { itemId, date: '20261230', time: '02:40', care: groupId })
  assert.deepEqual([did.date, did.slot, did.adhoc], ['20261230', '0800', false])
  await waitFor('Mum sees it', async () => (await mum.call('today:get', { date: '20261230', tz: 0 }))[0].status === 'done')

  const { link } = await mum.call('share:create', { scope: 'pills-named', alerts: true, date: '20261230', tz: 0 })
  await sis.call('follow:join', { link, displayName: 'Sis' })
  const f = await waitFor('her sister sees today', async () => { const x = (await sis.call('follow:list', { date: '20261231' }))[0]; return x?.today && x })
  assert.deepEqual([f.zone, f.today.map((e) => e.slot + e.status)], [LONDON, ['0800done', '2000open']])
  const alerts = planFollowAlerts([f], { now: at(7, 40), ...words })
  assert.deepEqual(alerts.slice(0, 3).map((a) => a.at), [at(22), at(10, 0, 31), at(22, 0, 31)], 'two hours after her times')
  assert.equal(alerts[3].at, at(10, 0, 32))
})

test('whose clock moves when a phone travels', async (t) => {
  const net = await testNet(t)
  const ann = await net.phone({ tz: LONDON })
  const me = (await ann.call('profile:create', { kind: 'self', name: 'Ann' })).profileId
  await ann.call('phone:note', { zone: LONDON })
  const mum = (await ann.call('profile:create', { kind: 'other', name: 'Mum', add: true })).profileId
  await ann.call('phone:note', { zone: LONDON })
  const zoneOf = async (care) => (await ann.call('raw:profile', { care })).zone
  assert.deepEqual([await zoneOf(me), await zoneOf(mum)], [LONDON, LONDON])
  // Ann flies to New York: her own times go with her, Mum's stay.
  await ann.call('phone:note', { zone: NY })
  assert.deepEqual([await zoneOf(me), await zoneOf(mum)], [NY, LONDON])
  await ann.call('care:select', { id: mum })
  assert.equal((await ann.call('care:status')).active.zone, LONDON)
  // "Yes, Mum is with me."
  await ann.call('profile:update', { care: mum, zone: NY })
  assert.equal(await zoneOf(mum), NY)
  await assert.rejects(ann.call('profile:update', { care: mum, zone: 'Moon/Base' }), /time zone/)

  // A tablet at home in London is linked and opened: it changes nothing.
  const tab = await net.phone({ tz: LONDON })
  const { url } = await ann.call('device:startPairing')
  await tab.call('device:consumePairLink', { url })
  await waitFor('the tablet may write', async () => (await tab.call('device:linkStatus')).writable)
  await tab.call('phone:note', { zone: LONDON })
  await tab.call('phone:note', { zone: LONDON })
  assert.equal(await zoneOf(me), NY)
  // Until the tablet itself goes somewhere.
  await tab.call('phone:note', { zone: 'Europe/Paris' })
  await waitFor('the tablet\'s trip arrives', async () => await zoneOf(me) === 'Europe/Paris')
  assert.equal(await zoneOf(mum), NY)
})
