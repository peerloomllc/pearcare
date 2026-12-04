// Removing a helper's device from another of their devices
// (proposals/2026-12-04-removing-a-helper-device-from-another.md).
//
// A, B and D are Ben's linked devices, C is Rose, whom Ben helps. A joined and
// Rose approved it; B and D were admitted on A's voucher, B first. Ben removes
// A from B: C makes B the helper (A revoked, D now on B's voucher, no move), B
// writes the helping: row as its own, and B and D keep marking things. A can
// no longer turn off the others or leave for Ben. B then vouches for a new
// device and follows a move. Also the two smaller fixes and the case where no
// other device can take over.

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
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-hanc-')); dirs.push(d); return d }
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


const helpList = async (C) => (await C.call('help:list', {})).find((x) => x.state === 'helping') || null
async function ownProfileRow (p) {
  let own = null
  for await (const { value } of p.engine.localDb.createReadStream({ gt: 'personal:profile:', lt: 'personal:profile:~' })) own = value
  return own
}

// Ben (A, B, D) helps Rose (C); B and D admitted on A's voucher, B first.
async function scene (t, { withD = true } = {}) {
  const s = await setup(t)
  const { A, B, C, h } = s
  const { inv, groupId } = await helpAndApprove(C, A)
  await waitFor('C admits B', async () => (await member(C, groupId, pk(B)))?.via === pk(A))
  await waitFor('B can write', () => writable(B, groupId))
  let D = null
  if (withD) {
    D = await h.up('D')
    await link(A, D)
    await D.call('care:status', {})
    await waitFor('C admits D', async () => (await member(C, groupId, pk(D)))?.via === pk(A), 120000)
    await waitFor('D can write', () => writable(D, groupId), 120000)
    // Every device has the others on device-link's roster, so a removal moves
    // the rest to a fresh personal base together.
    for (const p of [A, B, D]) {
      const dl = await p.phone.deviceLink.getDeviceLink(p.engine)
      await waitFor('roster complete', async () => (await dl.listLinkedDevices()).filter((r) => [pk(A), pk(B), pk(D)].includes(r.appPubkey)).length === 3, 120000)
    }
  }
  return { ...s, D, inv, groupId }
}

test('B removes A: C makes B the helper with no move, D stays on B, and A can no longer act for Ben', async (t) => {
  const { A, B, C, D, pill, groupId } = await scene(t)
  assert.equal(await helpersCount(C), 3)
  await B.call('device:remove', { pubkey: pk(A) })
  const t0 = Date.now()
  await waitFor('C replaces A with B', async () => (await member(C, groupId, pk(A)))?.replacedBy === pk(B), 120000)
  origLog('  re-anchored ' + (Date.now() - t0) + ' ms after the removal returned')
  await waitFor('C logged it', () => saw(/helpAnchor reanchor g=\S{8} old=\S{8} new=\S{8}/))
  assert.ok(saw(/anchor sent g=\S{8} old=\S{8}/), 'B logged its anchorOff')
  const mA = await member(C, groupId, pk(A))
  assert.equal(mA.removed, true)
  const mB = await member(C, groupId, pk(B))
  assert.equal(mB.via, undefined, 'B is the helper now')
  assert.equal(mB.anchoredFrom, pk(A))
  assert.equal(mB.removed, undefined)
  assert.equal((await member(C, groupId, pk(D)))?.via, pk(B), 'D is on B now')
  // No move: Rose uses the same care log.
  const own = await ownProfileRow(C)
  assert.equal(own.groupId, groupId)
  // Rose's list: Ben once, two devices, and the quiet line.
  const listed = await helpList(C)
  assert.equal(listed.devices, 2)
  assert.equal(typeof listed.replacedAt, 'number')
  assert.equal(listed.pubkey, pk(B))

  // B writes the helping: row as its own and can stop helping there.
  await waitFor('B adopts the row', async () => (await personal(B, 'helping:' + groupId))?.pubkey === pk(B))
  assert.ok(saw(/anchor adopted g=\S{8} old=\S{8}/))
  await waitFor('B shows Rose as helping, as the joiner', async () => (await B.call('help:mine', {})).some((x) => x.groupId === groupId && x.state === 'helping' && !x.linked))
  await sleep(3000)
  assert.equal(writable(B, groupId), true, 'B keeps the base open after taking over')

  // B and D keep marking things; C sees both.
  const kB = (await B.call('log:mark', { care: groupId, date: DATE, itemId: pill, slot: '0800', status: 'done' })).key
  await waitFor('C sees B\'s Took it', async () => (await C.engine.bases.get(groupId).view.get(kB))?.value?.by === pk(B))
  await waitFor('D still writes', () => writable(D, groupId))
  await waitFor('D shows Rose as helping', async () => (await D.call('help:mine', {})).some((x) => x.groupId === groupId && x.state === 'helping'))
  const kD = (await D.call('log:mark', { care: groupId, date: DATE, itemId: pill, slot: '1000', status: 'done' })).key
  await waitFor('C sees D\'s mark', async () => (await C.engine.bases.get(groupId).view.get(kD))?.value?.by === pk(D))

  // A's next write is refused.
  const kA = await rawMark(A, groupId, pill, '1200')
  // A turning D off: refused, D stays.
  await A.engine.localDb.put('local:helpDeviceOff:' + groupId + ':' + pk(D), { at: Date.now(), inv: (await member(C, groupId, pk(D))).inv, device: pk(D) })
  await waitFor('C refuses A\'s off', () => saw(/helpDevice off-refuse:helper-gone/), 60000)
  // A leaving for Ben: nothing ends.
  await A.call('help:leave', { groupId }).catch(() => {})
  await sleep(8000)
  assert.equal(await C.engine.bases.get(groupId).view.get(kA), null, 'C never takes A\'s row')
  assert.equal((await member(C, groupId, pk(D)))?.removed, undefined, 'D is not removed')
  assert.equal((await ownProfileRow(C)).groupId, groupId, 'A\'s leave moved nothing')
  assert.equal(writable(B, groupId), true)
  assert.equal(writable(D, groupId), true)
  const kB2 = (await B.call('log:mark', { care: groupId, date: DATE, itemId: pill, slot: '1300', status: 'done' })).key
  await waitFor('C sees B\'s later mark', async () => (await C.engine.bases.get(groupId).view.get(kB2))?.value?.by === pk(B))
})

test('after taking over, B vouches for a new device E and follows a move; D and E rejoin', async (t) => {
  const { A, B, C, D, pill, h, groupId } = await scene(t)
  await B.call('device:remove', { pubkey: pk(A) })
  await waitFor('B adopts the row', async () => (await personal(B, 'helping:' + groupId))?.pubkey === pk(B), 120000)

  const E = await h.up('E')
  await link(B, E)
  await E.call('care:status', {})
  await waitFor('B vouches for E', async () => !!(await personal(B, 'helping:' + groupId))?.devices?.[pk(E)], 120000)
  await waitFor('C admits E on B', async () => (await member(C, groupId, pk(E)))?.via === pk(B), 120000)
  await waitFor('E can write', () => writable(E, groupId))
  assert.equal(await helpersCount(C), 3)

  // Rose also has helper X, then removes X: the profile moves, Ben stays.
  const X = await h.up('X')
  const x = await helpAndApprove(C, X)
  const to = (await C.call('help:remove', { inv: x.inv })).movedTo
  assert.ok(to)
  const nb = C.engine.bases.get(to)
  assert.equal((await nb.view.get('member:' + pk(B)))?.value?.via, undefined, 'B carried over as the helper')
  assert.equal((await nb.view.get('member:' + pk(D)))?.value?.via, pk(B))
  assert.equal(await nb.view.get('member:' + pk(A)), null, 'A not carried over')
  await waitFor('B writes on the new base', () => writable(B, to), 120000)
  await waitFor('D writes on the new base', () => writable(D, to), 120000)
  await waitFor('E writes on the new base', () => writable(E, to), 120000)
  assert.equal(A.engine.bases.get(to), undefined, 'A never opens the new base')
  const { key } = await D.call('log:mark', { care: to, date: DATE, itemId: pill, slot: '0800', status: 'done' })
  await waitFor('C sees D\'s mark on the new base', async () => (await nb.view.get(key))?.value?.by === pk(D))

  // Rose removing Ben now takes every device.
  const res = await C.call('help:remove', { inv: (await helpList(C)).inv })
  const nb2 = C.engine.bases.get(res.movedTo)
  for (const p of [A, B, D, E]) assert.equal(await nb2.view.get('member:' + pk(p)), null)
})

test('smaller fix: a device removed while not on A\'s row (dropped by a move) still gets a deviceOff', async (t) => {
  const { A, B, C, groupId } = await scene(t, { withD: false })
  // A stops vouching and its row loses the voucher list, as after a move.
  A.phone.hw.HELPER_DEVICES = false
  await sleep(500)
  const dl = A.phone.deviceLink
  const cur = await personal(A, 'helping:' + groupId)
  const { sig, pubkey, updatedAt, v, devices, ...keep } = cur
  await dl.putPersonal(A.engine, 'helping', 'helping:' + groupId, signValue({ ...keep, devices: {}, v: 1, pubkey: pk(A), updatedAt: Date.now() }, A.engine.identity.secretKey))
  assert.deepEqual(Object.keys((await personal(A, 'helping:' + groupId)).devices), [])

  await A.call('device:remove', { pubkey: pk(B) })
  await waitFor('C marks B removed', async () => (await member(C, groupId, pk(B)))?.removed === true, 90000)
  assert.ok(saw(/voucher dropped g=\S{8} helper=\S{8} device=\S{8} member/))
})

test('no other device admitted: B shows the care log as lost and can forget it; A is not touched', async (t) => {
  const { A, B, C } = await setup(t)
  C.phone.hw.HELPER_DEVICES = false // B is never admitted
  const { groupId } = await helpAndApprove(C, A)
  await waitFor('B opens Rose\'s log', async () => (await B.call('help:mine', {})).some((x) => x.groupId === groupId && x.state === 'other'))
  await B.call('device:remove', { pubkey: pk(A) })
  await waitFor('B shows it lost', async () => (await B.call('help:mine', {})).some((x) => x.groupId === groupId && x.state === 'lost'), 120000)
  await waitFor('B logged it', () => saw(/anchor lost g=\S{8} old=\S{8}/))
  assert.ok(!saw(/anchor sent/), 'nothing was sent')
  assert.equal((await member(C, groupId, pk(A)))?.removed, undefined, 'C heard nothing')
  await B.call('help:leave', { groupId })
  assert.ok(!(await B.call('help:mine', {})).some((x) => x.groupId === groupId))
})
