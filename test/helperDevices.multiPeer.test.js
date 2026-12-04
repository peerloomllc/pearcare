// A helper's other devices can mark things too
// (proposals/2026-12-04-helper-linked-device-writes.md).
//
// A and B are Ben's two linked devices, C is Rose, whom Ben helps. A joined
// and Rose approved it. A vouches for B, C admits B on its own, B marks Took
// it and C sees it. A removing B from Ben's devices revokes only B; C
// removing A cuts off both, and neither follows the move. The cap of 4 and an
// owner without the feature (the flag off) leave B read only.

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
const { signValue } = require('@peerloom/core/records')
const { applyCareOp } = require('../src/careWire')
const admission = require('../src/admission')

const dirs = []
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-hdev-')); dirs.push(d); return d }
const hex = (k) => b4a.toString(k, 'hex')
const DATE = '20261204'

// The RCA lines, so a test can see a decision that writes nothing.
const lines = []
const origLog = console.log
console.log = (...a) => {
  const s = a.join(' ')
  if (s.startsWith('[pearcare] ')) {
    lines.push(s)
    if (lines.length > 2000) lines.splice(0, lines.length - 2000)
    return
  }
  origLog(...a)
}
const saw = (re) => lines.some((l) => re.test(l))

// Every PearCare module keeps its own state, so each phone gets a fresh copy.
const SRC = path.join(__dirname, '..', 'src') + path.sep
function clearSrc () { for (const k of Object.keys(require.cache)) if (k.startsWith(SRC)) delete require.cache[k] }
function freshPhone () {
  clearSrc()
  const out = { methods: require('../src/careMethods'), deviceLink: require('../src/deviceLink'), hw: require('../src/helpWire') }
  clearSrc()
  return out
}

function makeEngine (dir, mkSwarm, methods) {
  const engine = createGroupEngine({ appId: 'pearcare', corestore: new Corestore(dir), createSwarm: mkSwarm, applyOps: applyCareOp, methods, ...admission })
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

async function waitFor (label, fn, ms = 90000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    try { if (await fn()) return } catch {}
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error('timed out waiting for: ' + label)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function harness (t, testnet) {
  const mkSwarm = ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: testnet.bootstrap })
  const on = new Map()
  async function up (name) {
    const phone = freshPhone()
    const p = makeEngine(tmpDir(), mkSwarm, phone.methods)
    p.phone = phone
    on.set(name, p)
    await p.call('init', {})
    await p.call('device:provisionMnemonic', { mnemonic: null })
    return p
  }
  t.after(async () => {
    for (const p of [...on.values()].reverse()) {
      try { const d = await p.phone.deviceLink.getDeviceLink(p.engine); await d.stop() } catch {}
      p.phone.deviceLink._resetForTest()
      try { await p.engine.close() } catch {}
    }
    try { await testnet.destroy() } catch {}
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })
  return { up }
}

const pk = (p) => hex(p.engine.identity.publicKey)
const member = async (p, groupId, who) => (await p.engine.bases.get(groupId)?.view.get('member:' + who))?.value || null
const writable = (p, groupId) => !!p.engine.bases.get(groupId)?.writable
const personal = async (p, key) => (await p.engine.localDb.get('personal:' + key).catch(() => null))?.value || null

async function link (A, B) {
  const pairing = await A.call('device:startPairing', {})
  await B.call('device:consumePairLink', { url: pairing.url })
  await waitFor('B has the profile', async () => (await B.call('care:status', {})).hasProfile)
  await waitFor('A lists B', async () => (await A.call('device:list', {})).some((d) => d.pubkey === pk(B) && !d.self))
}

// Rose (C) invites A, A joins; `before` runs while A waits, then C approves.
async function helpAndApprove (C, A, before) {
  const inv = await C.call('help:create', { label: 'Ben' })
  const joined = await A.call('help:join', { link: inv.link, displayName: 'Ben' })
  await waitFor('C sees A waiting', async () => (await C.call('help:list', {})).some((h) => h.inv === inv.inv && h.state === 'waiting'))
  if (before) await before(joined.groupId)
  await C.call('help:approve', { inv: inv.inv })
  await waitFor('A is helping', async () => (await A.call('help:mine', {})).some((h) => h.groupId === joined.groupId && h.state === 'helping'))
  return { inv: inv.inv, groupId: joined.groupId }
}

// Ben (A, B linked) and Rose (C) with one pill.
async function setup (t) {
  lines.length = 0
  const testnet = await createTestnet(3)
  const h = harness(t, testnet)
  const A = await h.up('A')
  const B = await h.up('B')
  const C = await h.up('C')
  await C.call('profile:create', { kind: 'self', name: 'Rose' })
  const pill = (await C.call('item:add', { type: 'pill', name: 'Heart pill', schedule: { times: ['08:00'] } })).itemId
  await A.call('profile:create', { kind: 'self', name: 'Ben' })
  await link(A, B)
  for (const p of [A, B, C]) await p.call('care:status', {})
  return { A, B, C, pill, h }
}

// A row signed by B, appended straight to B's copy of the base.
async function rawMark (B, groupId, itemId, slot) {
  const me = pk(B)
  const key = 'log:' + DATE + ':' + itemId + ':' + slot
  const value = signValue({ status: 'done', at: Date.now(), by: me, v: 1, signer: me, updatedAt: Date.now() }, B.engine.identity.secretKey)
  await Promise.race([B.engine.append(groupId, { type: 'put', key, value }).catch(() => {}), sleep(3000)])
  return key
}

const helpersCount = async (C) => (await C.call('help:list', {})).find((x) => x.state === 'helping')?.devices

test('A vouches, C admits B with no prompt, B marks Took it and C sees it; C removing A cuts off both and neither follows the move', async (t) => {
  const { A, B, C, pill } = await setup(t)
  const { inv, groupId } = await helpAndApprove(C, A)

  await waitFor('A vouches for B', async () => !!(await personal(A, 'helping:' + groupId))?.devices?.[pk(B)])
  await waitFor('C admits B', async () => (await member(C, groupId, pk(B)))?.via === pk(A))
  const mB = await member(C, groupId, pk(B))
  assert.equal(mB.role, 'helper')
  assert.equal(mB.inv, inv)
  assert.equal(mB.displayName, 'Ben')
  assert.equal(mB.addedBy, pk(C))
  await waitFor('C logged the admission', () => saw(/helpDevice admit g=\S{8} helper=\S{8} device=\S{8}/))
  assert.ok(saw(/voucher signed/) && saw(/device sent/), 'A and B logged theirs')
  await waitFor('B can write', () => writable(B, groupId))
  await waitFor('B shows Rose as helping, from this device', async () => (await B.call('help:mine', {})).some((x) => x.groupId === groupId && x.state === 'helping' && x.linked))
  // Rose's list shows Ben once, with two devices. No request card for B.
  const listed = (await C.call('help:list', {})).filter((x) => x.state !== 'open' && x.state !== 'expired')
  assert.equal(listed.length, 1)
  assert.equal(listed[0].devices, 2)

  // Took it on B.
  assert.ok((await B.call('care:status', {})).profiles.some((x) => x.id === groupId), 'B can open Rose\'s care log')
  const { key } = await B.call('log:mark', { care: groupId, date: DATE, itemId: pill, slot: '0800', status: 'done' })
  await waitFor('C sees B\'s Took it', async () => (await C.engine.bases.get(groupId).view.get(key))?.value?.by === pk(B))
  await assert.rejects(B.call('help:leave', { groupId }), /other device/, 'stopping is done on A')

  // C removes Ben: A and B both go, and neither gets the new base.
  const res = await C.call('help:remove', { inv })
  const to = res.movedTo
  assert.ok(to)
  const old = C.engine.bases.get(groupId)
  if (old) {
    assert.equal((await member(C, groupId, pk(A)))?.removed, true)
    assert.equal((await member(C, groupId, pk(B)))?.removed, true)
  }
  const nb = C.engine.bases.get(to)
  assert.equal(await nb.view.get('member:' + pk(A)), null, 'A not carried over')
  assert.equal(await nb.view.get('member:' + pk(B)), null, 'B not carried over')
  await waitFor('A shows it was removed', async () => (await A.call('help:mine', {})).some((x) => x.groupId === groupId && x.state === 'removed'))
  await waitFor('B closes the base', () => !B.engine.bases.get(groupId))
  await sleep(3000)
  assert.equal(A.engine.bases.get(to), undefined, 'A never opens the new base')
  assert.equal(B.engine.bases.get(to), undefined, 'B never opens the new base')
  assert.equal(await personal(A, 'helping:' + to), null)
  // Neither can write on the new base.
  assert.equal(await nb.view.get('log:' + DATE + ':' + pill + ':1200'), null)
})

test('A removes B from Ben\'s devices: only B\'s writer goes, with no move, and B\'s later writes are refused', async (t) => {
  const { A, B, C, pill } = await setup(t)
  const { groupId } = await helpAndApprove(C, A)
  await waitFor('B can write', () => writable(B, groupId))
  await waitFor('C lists two devices', async () => (await helpersCount(C)) === 2)

  await A.call('device:remove', { pubkey: pk(B) })
  await waitFor('C marks B removed', async () => (await member(C, groupId, pk(B)))?.removed === true)
  await waitFor('C logged it', () => saw(/helpDevice off g=\S{8} helper=\S{8} device=\S{8}/))
  assert.ok(saw(/voucher dropped/), 'A logged it')
  await waitFor('A drops the voucher', async () => !(await personal(A, 'helping:' + groupId))?.devices?.[pk(B)])
  await waitFor('C answered A', async () => {
    for await (const _ of A.engine.localDb.createReadStream({ gt: 'local:helpDeviceOff:', lt: 'local:helpDeviceOff:~' })) return false // eslint-disable-line no-unused-vars
    return true
  })
  // No move: C still uses the same base, and A still helps there.
  let own = null
  for await (const { value } of C.engine.localDb.createReadStream({ gt: 'personal:profile:', lt: 'personal:profile:~' })) own = value
  assert.equal(own.groupId, groupId, 'C did not move')
  assert.equal(own.movedFrom, undefined)
  assert.equal(writable(A, groupId), true)
  assert.equal(await helpersCount(C), 1, 'C lists one device again')

  // B's later writes are refused.
  const key = await rawMark(B, groupId, pill, '1200')
  const aKey = (await A.call('log:mark', { care: groupId, date: DATE, itemId: pill, slot: '1300', status: 'done' })).key
  await waitFor('C sees A\'s later mark', async () => !!(await C.engine.bases.get(groupId).view.get(aKey))?.value)
  await sleep(2000)
  assert.equal(await C.engine.bases.get(groupId).view.get(key), null, 'C never takes B\'s row')
  assert.equal(await A.engine.bases.get(groupId).view.get(key), null, 'nor does A')
})

test('the cap of 4, and an owner without the feature, leave B read only', async (t) => {
  const { A, B, C } = await setup(t)
  // C acts as an older owner build: it ignores { t: 'device' }.
  C.phone.hw.HELPER_DEVICES = false
  // Four devices already admitted on A's voucher (written by C directly).
  const fakes = []
  const { groupId } = await helpAndApprove(C, A, async (g) => {
    const me = pk(C)
    for (let i = 0; i < 4; i++) {
      const who = String(i + 1).repeat(64)
      fakes.push(who)
      const value = signValue({ pubkey: who, role: 'helper', addedBy: me, addedAt: Date.now(), writerKey: String(i + 5).repeat(64), inv: (await C.call('help:list', {})).find((x) => x.state === 'waiting').inv, via: pk(A), v: 1, signer: me, updatedAt: Date.now() }, C.engine.identity.secretKey)
      await C.engine.append(g, { type: 'put', key: 'member:' + who, value })
    }
  })
  await waitFor('A vouches for B', async () => !!(await personal(A, 'helping:' + groupId))?.devices?.[pk(B)])
  await waitFor('B asks', () => saw(/device sent/))
  await sleep(12000)
  assert.equal(await member(C, groupId, pk(B)), null, 'an older owner admits nothing')
  assert.ok(!saw(/helpDevice (admit|refuse)/), 'and answers nothing')
  assert.equal(writable(B, groupId), false, 'B reads only')
  assert.ok((await B.call('help:mine', {})).some((x) => x.groupId === groupId && x.state === 'other'))

  // The feature on at C: A already has 4 other devices, so B is refused.
  C.phone.hw.HELPER_DEVICES = true
  await waitFor('C refuses B: full', () => saw(/helpDevice refuse:full/), 60000)
  await waitFor('B hears full', () => saw(/device answer:full/))
  assert.equal(await member(C, groupId, pk(B)), null)
  assert.equal(writable(B, groupId), false)
  assert.equal(await helpersCount(C), 5, 'the four plus A')
})

test('a move that keeps Ben: B is carried over with via and rejoins for itself', async (t) => {
  const { A, B, C, pill, h } = await setup(t)
  const { groupId } = await helpAndApprove(C, A)
  await waitFor('B can write', () => writable(B, groupId))
  // Rose also has helper X, then removes X: the profile moves, Ben stays.
  const X = await h.up('X')
  const x = await helpAndApprove(C, X)
  const res = await C.call('help:remove', { inv: x.inv })
  const to = res.movedTo
  const nb = C.engine.bases.get(to)
  const carried = (await nb.view.get('member:' + pk(B)))?.value
  assert.equal(carried?.via, pk(A), 'B carried over with via')
  assert.equal(carried?.writerKey, undefined, 'and asks for itself')
  await waitFor('A writes on the new base', () => writable(A, to))
  await waitFor('B writes on the new base', () => writable(B, to))
  assert.equal((await nb.view.get('member:' + pk(B)))?.value?.via, pk(A))
  const { key } = await B.call('log:mark', { care: to, date: DATE, itemId: pill, slot: '0800', status: 'done' })
  await waitFor('C sees B\'s mark on the new base', async () => (await nb.view.get(key))?.value?.by === pk(B))
  await waitFor('C lists two devices', async () => (await helpersCount(C)) === 2)
})
