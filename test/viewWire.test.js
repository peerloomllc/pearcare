// View base apply rules (src/viewWire.js) and how applyCareOp tells a view base
// from a care base.

const test = require('node:test')
const assert = require('node:assert/strict')
const b4a = require('b4a')
const { generateKeypair } = require('@peerloom/core/identity')
const { signValue } = require('@peerloom/core/records')
const vw = require('../src/viewWire')
const { applyCareOp } = require('../src/careWire')

const hex = (k) => b4a.toString(k.publicKey, 'hex')
const owner = generateKeypair()
const owner2 = generateKeypair()
const viewer = generateKeypair()
const OWNER = hex(owner)
const VIEWER = hex(viewer)
const NOW = 1_800_000_000_000

let clock = 1_700_000_000_000
function row (kp, value, at) {
  return signValue({ ...value, v: 1, signer: hex(kp), updatedAt: at ?? ++clock }, kp.secretKey)
}
const metaBody = (extra = {}) => ({ ownerName: 'Rose', profileKind: 'self', scope: 'pills', owners: [OWNER], createdAt: 1, ...extra })
const meta = row(owner, metaBody())
const ctx = (m = meta) => ({ meta: m, now: NOW })
const day = (kp, extra = {}, at) => row(kp, { date: '20261129', entries: [{ label: 'Morning pills', type: 'pill', slot: '0800', status: 'done', at: 5 }], ...extra }, at)

test('share:meta bootstrap must list its own signer', () => {
  assert.equal(vw.viewDecision('share:meta', meta, undefined, ctx(null)), 'accept')
  const notListed = row(viewer, metaBody())
  assert.equal(vw.viewDecision('share:meta', notListed, undefined, ctx(null)), 'reject')
  const badScope = row(owner, metaBody({ scope: 'everything' }))
  assert.equal(vw.viewDecision('share:meta', badScope, undefined, ctx(null)), 'reject')
  const noOwners = row(owner, metaBody({ owners: [] }))
  assert.equal(vw.viewDecision('share:meta', noOwners, undefined, ctx(null)), 'reject')
})

test('only a listed owner device may change share:meta', () => {
  const byViewer = row(viewer, metaBody({ owners: [OWNER, VIEWER] }))
  assert.equal(vw.viewDecision('share:meta', byViewer, meta, ctx()), 'reject')
  const added = row(owner, metaBody({ owners: [OWNER, hex(owner2)] }))
  assert.equal(vw.viewDecision('share:meta', added, meta, ctx()), 'accept')
  // The second owner device may write once it is on the list.
  const by2 = row(owner2, metaBody({ owners: [OWNER, hex(owner2)], ownerName: 'Rosie' }))
  assert.equal(vw.viewDecision('share:meta', by2, added, ctx(added)), 'accept')
  assert.equal(vw.viewDecision('share:meta', by2, meta, ctx(meta)), 'reject')
})

test('share:meta alerts: owner-written, absent means off, grace bounded', () => {
  const on = row(owner, metaBody({ alerts: { pills: true, graceMinutes: 120 } }))
  assert.equal(vw.viewDecision('share:meta', on, meta, ctx()), 'accept')
  assert.equal(vw.viewDecision('share:meta', row(owner, metaBody({ alerts: { pills: true, graceMinutes: 5 } })), meta, ctx()), 'reject')
  assert.equal(vw.viewDecision('share:meta', row(owner, metaBody({ alerts: { pills: 'yes', graceMinutes: 120 } })), meta, ctx()), 'reject')
  assert.equal(vw.viewDecision('share:meta', row(viewer, metaBody({ alerts: { pills: true, graceMinutes: 120 } })), meta, ctx()), 'reject')
})

test('an ended share stays ended and takes no new days', () => {
  const ended = row(owner, metaBody({ revoked: true, revokedAt: 9 }))
  assert.equal(vw.viewDecision('share:meta', ended, meta, ctx()), 'accept')
  const reopened = row(owner, metaBody())
  assert.equal(vw.viewDecision('share:meta', reopened, ended, ctx(ended)), 'reject')
  assert.equal(vw.viewDecision('day:20261129', day(owner), undefined, ctx(ended)), 'reject')
  // Cannot be created already ended.
  assert.equal(vw.viewDecision('share:meta', ended, undefined, ctx(null)), 'reject')
})

test('day: rows come only from owner devices and must be well formed', () => {
  assert.equal(vw.viewDecision('day:20261129', day(owner), undefined, ctx()), 'accept')
  assert.equal(vw.viewDecision('day:20261129', day(viewer), undefined, ctx()), 'reject')
  assert.equal(vw.viewDecision('day:20261129', day(owner), undefined, ctx(null)), 'reject', 'no share yet')
  assert.equal(vw.viewDecision('day:20261128', day(owner), undefined, ctx()), 'reject', 'date must match the key')
  const badStatus = day(owner, { entries: [{ label: 'x', type: 'pill', slot: '0800', status: 'missed' }] })
  assert.equal(vw.viewDecision('day:20261129', badStatus, undefined, ctx()), 'reject')
  const badType = day(owner, { entries: [{ label: 'x', type: 'about', slot: '0800', status: 'open' }] })
  assert.equal(vw.viewDecision('day:20261129', badType, undefined, ctx()), 'reject')
  // LWW: an older write loses.
  const newer = day(owner)
  const older = day(owner, {}, 1)
  assert.equal(vw.viewDecision('day:20261129', older, newer, ctx()), 'reject')
})

test('the viewer writes only its own member row, displayName only', () => {
  const mine = row(viewer, { pubkey: VIEWER, displayName: 'Anna' })
  assert.equal(vw.viewDecision('member:' + VIEWER, mine, undefined, ctx()), 'accept')
  const forOwner = row(viewer, { pubkey: OWNER, displayName: 'Anna' })
  assert.equal(vw.viewDecision('member:' + OWNER, forOwner, undefined, ctx()), 'reject')
  const withRole = row(viewer, { pubkey: VIEWER, displayName: 'Anna', role: 'owner' })
  assert.equal(vw.viewDecision('member:' + VIEWER, withRole, undefined, ctx()), 'reject')
  const byOwner = row(owner, { pubkey: VIEWER, displayName: 'Anna' })
  assert.equal(vw.viewDecision('member:' + VIEWER, byOwner, undefined, ctx()), 'reject')
})

test('everything else from anyone is rejected', () => {
  for (const key of ['item:a1b2c3d4e5f60718293a4b5c6d7e8f90', 'log:20261129:a1b2c3d4e5f60718293a4b5c6d7e8f90:0800', 'about', 'profile']) {
    assert.equal(vw.viewDecision(key, row(owner, { by: OWNER, status: 'done' }), undefined, ctx()), 'reject')
    assert.equal(vw.viewDecision(key, row(viewer, { by: VIEWER, status: 'done' }), undefined, ctx()), 'reject')
  }
})

test('a day from an owner phone whose clock runs ahead counts', () => {
  assert.equal(vw.viewDecision('day:20261129', day(owner, {}, NOW + 6 * 60 * 1000), undefined, ctx()), 'accept')
})

// A tiny in-memory Hyperbee stand-in: get, put and an ordered range stream.
function memView () {
  const m = new Map()
  return {
    get: async (k) => (m.has(k) ? { key: k, value: m.get(k) } : null),
    put: async (k, v) => { m.set(k, v) },
    createReadStream ({ gt, gte, lt, limit } = {}) {
      const keys = [...m.keys()].sort().filter((k) => (gt === undefined || k > gt) && (gte === undefined || k >= gte) && (lt === undefined || k < lt))
      const out = keys.slice(0, limit ?? keys.length).map((k) => ({ key: k, value: m.get(k) }))
      return (async function * () { yield * out })()
    },
    map: m,
  }
}
const put = (view, key, value) => applyCareOp({ type: 'put', key, value }, { view })

test('applyCareOp runs view rules on a view base and care rules on a care base', async () => {
  const fresh = Date.now()
  const live = (kp, value) => row(kp, value, fresh + (++clock % 1000))

  const vb = memView()
  await put(vb, 'share:meta', live(owner, metaBody()))
  assert.ok(vb.map.has('share:meta'))
  await put(vb, 'day:20261129', live(owner, { date: '20261129', entries: [] }))
  assert.ok(vb.map.has('day:20261129'))
  await put(vb, 'day:20261130', live(viewer, { date: '20261130', entries: [] }))
  assert.ok(!vb.map.has('day:20261130'), 'viewer day row ignored')
  // A care-style owner row cannot be slipped into a view base.
  await put(vb, 'member:' + VIEWER, live(viewer, { pubkey: VIEWER, role: 'owner', addedBy: VIEWER, addedAt: 1 }))
  assert.ok(!vb.map.has('member:' + VIEWER))
  await put(vb, 'member:' + VIEWER, live(viewer, { pubkey: VIEWER, displayName: 'Anna' }))
  assert.equal(vb.map.get('member:' + VIEWER).displayName, 'Anna')

  const cb = memView()
  await put(cb, 'member:' + OWNER, live(owner, { pubkey: OWNER, role: 'owner', addedBy: OWNER, addedAt: 1 }))
  assert.ok(cb.map.has('member:' + OWNER))
  await put(cb, 'share:meta', live(owner, metaBody()))
  assert.ok(!cb.map.has('share:meta'), 'a care base never takes share:meta')
})

test('tasks: rows come only from owner devices, with tasks and noted entries only', () => {
  const t = (kp, entries, extra = {}) => row(kp, { date: '20261201', entries, ...extra })
  const walk = { label: 'Walk', type: 'check', slot: '1600', status: 'done', at: 5 }
  const fed = { label: 'Feed', type: 'check', slot: '0715', status: 'done', at: 6, adhoc: true }
  const med = { label: 'Medicine', type: 'pill', slot: '1205', status: 'done', at: 7, adhoc: true }
  assert.equal(vw.viewDecision('tasks:20261201', t(owner, [walk, fed, med]), undefined, ctx()), 'accept')
  assert.equal(vw.viewDecision('tasks:20261201', t(viewer, [walk]), undefined, ctx()), 'reject')
  assert.equal(vw.viewDecision('tasks:20261201', t(owner, [{ ...walk, type: 'move' }]), undefined, ctx()), 'reject')
  assert.equal(vw.viewDecision('tasks:20261201', t(owner, [{ ...fed, adhoc: 'yes' }]), undefined, ctx()), 'reject')
  assert.equal(vw.viewDecision('tasks:20261202', t(owner, [walk]), undefined, ctx()), 'reject', 'date must match the key')
  // An older viewer's rules know only day: rows; a task entry there is refused,
  // which is why tasks have a row of their own.
  assert.equal(vw.viewDecision('day:20261201', row(owner, { date: '20261201', entries: [walk] }), undefined, ctx()), 'reject')
})
