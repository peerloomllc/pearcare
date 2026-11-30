// One phone looking after two people (proposals/2026-11-30-caring-for-
// someone-else.md), on real peers on a local DHT testnet. A has Rose (self)
// and Mum (other); B is Rose's second phone; H helps Mum.
//   - B links and can write both care bases
//   - a profile A adds after the link reaches B, and B is admitted there
//   - removing H moves Mum's care base only; Rose's stays
//   - removing B revokes it on every care base

const test = require('node:test')
const assert = require('node:assert/strict')
const { PassThrough } = require('node:stream')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const b4a = require('b4a')
const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const createTestnet = require('@hyperswarm/testnet')
const { createGroupEngine } = require('@peerloom/core/engine')
const { applyCareOp } = require('../src/careWire')
const admission = require('../src/admission')

const dirs = []
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-many-')); dirs.push(d); return d }
const SRC = path.join(__dirname, '..', 'src') + path.sep
function clearSrc () { for (const k of Object.keys(require.cache)) if (k.startsWith(SRC)) delete require.cache[k] }
function freshPhone () {
  clearSrc()
  const out = { methods: require('../src/careMethods'), deviceLink: require('../src/deviceLink') }
  clearSrc()
  return out
}

const rawMethods = {
  'raw:get': async ({ groupId, key }, ctx) => { const b = ctx.bases.get(groupId); return b ? (await b.view.get(key))?.value ?? null : null },
}

function makeEngine (dir, mkSwarm, methods) {
  const engine = createGroupEngine({ appId: 'pearcare', corestore: new Corestore(dir), createSwarm: mkSwarm, applyOps: applyCareOp, methods: { ...methods, ...rawMethods }, ...admission })
  const read = new PassThrough()
  const pending = new Map()
  let id = 1
  engine.start({
    read,
    write: (buf) => {
      for (const line of String(buf).split('\n')) {
        if (!line.trim()) continue
        let m
        try { m = JSON.parse(line) } catch { continue }
        if (m.id != null && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); p(m) }
      }
    },
  })
  const call = (method, args = {}) => new Promise((resolve, reject) => {
    const i = id++
    pending.set(i, (m) => (m.error ? reject(new Error(m.error)) : resolve(m.result)))
    read.write(JSON.stringify({ id: i, method, args }) + '\n')
  })
  return { engine, call }
}

async function waitFor (label, fn, ms = 60000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    try { if (await fn()) return } catch {}
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error('timed out waiting for: ' + label)
}

const DATE = '20261201'
const hex = (k) => b4a.toString(k, 'hex')

test('one phone, two people: linking, a later profile, a helper on one and removing the second phone', async (t) => {
  const phones = { A: freshPhone(), B: freshPhone(), H: freshPhone() }
  const testnet = await createTestnet(3)
  const mkSwarm = ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: testnet.bootstrap })
  const P = {}
  for (const k of Object.keys(phones)) P[k] = makeEngine(tmpDir(), mkSwarm, phones[k].methods)
  const { A, B, H } = P
  t.after(async () => {
    for (const k of Object.keys(phones)) {
      try { const d = await phones[k].deviceLink.getDeviceLink(P[k].engine); await d.stop() } catch {}
      phones[k].deviceLink._resetForTest()
    }
    for (const k of Object.keys(P)) { try { await P[k].engine.close() } catch {} }
    try { await testnet.destroy() } catch {}
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })
  for (const p of [A, B, H]) {
    await p.call('init', {})
    await p.call('device:provisionMnemonic', { mnemonic: null })
  }
  const pk = (p) => hex(p.engine.identity.publicKey)
  const groupOf = async (phone, profileId) => (await phone.engine.localDb.get('personal:profile:' + profileId))?.value?.groupId

  // A: Rose and Mum, a pill each.
  const rose = (await A.call('profile:create', { kind: 'self', name: 'Rose' })).profileId
  const mum = (await A.call('profile:create', { kind: 'other', add: true })).profileId
  await A.call('profile:update', { name: 'Mum', care: mum })
  const roseItem = (await A.call('item:add', { type: 'pill', name: 'Vitamin D', schedule: { times: ['08:00'] }, care: rose })).itemId
  const mumItem = (await A.call('item:add', { type: 'pill', name: 'Heart pill', schedule: { times: ['09:00'] }, care: mum })).itemId
  await A.call('care:status', {})
  const roseGroup = await groupOf(A, rose)
  const mumGroup = await groupOf(A, mum)

  // B links and gets both, writable.
  const pairing = await A.call('device:startPairing', {})
  await B.call('device:consumePairLink', { url: pairing.url })
  await waitFor('B can write Rose', () => B.engine.bases.get(roseGroup)?.writable === true)
  await waitFor('B can write Mum', () => B.engine.bases.get(mumGroup)?.writable === true)
  await waitFor('B lists both', async () => (await B.call('care:status', {})).profiles.filter((p) => p.own).length === 2)
  await B.call('log:mark', { date: DATE, itemId: mumItem, slot: '0900', status: 'done', care: mum })
  await waitFor('A sees what B gave Mum', async () => (await A.call('today:get', { date: DATE, care: mum }))[0]?.status === 'done')

  // A adds Dad after the link: B mounts him from the personal row and is admitted.
  const dad = (await A.call('profile:create', { kind: 'other', add: true })).profileId
  await A.call('profile:update', { name: 'Dad', care: dad })
  const dadGroup = await groupOf(A, dad)
  await waitFor('B can write Dad', () => B.engine.bases.get(dadGroup)?.writable === true, 90000)
  assert.equal((await A.call('raw:get', { groupId: dadGroup, key: 'member:' + pk(B) })).role, 'owner')

  // H helps Mum; removing H moves Mum's care base and leaves Rose's alone.
  const inv = await A.call('help:create', { label: 'Ben', care: mum })
  await H.call('help:join', { link: inv.link, displayName: 'Ben' })
  await waitFor('A sees Ben waiting', async () => (await A.call('help:list', { care: mum }))[0]?.state === 'waiting')
  assert.equal((await A.call('help:list', { care: rose })).length, 0)
  await A.call('help:approve', { inv: inv.inv })
  await waitFor('Ben is helping', async () => (await H.call('help:mine', {}))[0]?.state === 'helping')
  const res = await A.call('help:remove', { inv: inv.inv })
  assert.ok(res.movedTo && res.movedTo !== mumGroup)
  assert.equal(await groupOf(A, mum), res.movedTo)
  assert.equal(await groupOf(A, rose), roseGroup, 'Rose did not move')
  await waitFor('B can write Mum\'s new base', () => B.engine.bases.get(res.movedTo)?.writable === true, 90000)
  await waitFor('B dropped Mum\'s old base', () => B.engine.bases.get(mumGroup) === undefined, 90000)
  assert.ok(B.engine.bases.get(roseGroup), 'B kept Rose')

  // Removing B revokes it on all three care bases.
  await A.call('log:mark', { date: DATE, itemId: roseItem, slot: '0800', status: 'done', care: rose })
  const out = await A.call('device:remove', { pubkey: pk(B) })
  assert.equal(out.care, true)
  for (const g of [await groupOf(A, rose), await groupOf(A, mum), await groupOf(A, dad)]) {
    const m = await A.call('raw:get', { groupId: g, key: 'member:' + pk(B) })
    // A moved every profile away (personal base moved), so B is either marked
    // removed on the base or was never carried over to it.
    assert.ok(!m || m.removed === true, 'B is not an owner on ' + g)
  }
})
