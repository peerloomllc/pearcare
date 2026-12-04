// People you help or follow reach your other devices
// (proposals/2026-12-04-helping-follows-your-devices.md, part 1).
//
// A and B are one person's two linked devices, C is the person they help and
// follow. B opens C's care base and view base from the personal rows A wrote,
// reads only, never talks to C about the help and never writes A's rows. It
// leaves when A stops, and when C removes A as a helper.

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

const SEEDER = path.join(__dirname, '..', '..', 'peerloom-seeder', 'src', 'seeder.js')
const haveSeeder = fs.existsSync(SEEDER) && fs.existsSync(path.join(__dirname, '..', '..', 'peerloom-seeder', 'node_modules', 'blind-peer'))

const dirs = []
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-linked-')); dirs.push(d); return d }
const hex = (k) => b4a.toString(k, 'hex')
const DATE = '20261204'

// Every PearCare module keeps its own state, so each phone gets a fresh copy.
const SRC = path.join(__dirname, '..', 'src') + path.sep
function clearSrc () { for (const k of Object.keys(require.cache)) if (k.startsWith(SRC)) delete require.cache[k] }
function freshPhone () {
  clearSrc()
  const out = { methods: require('../src/careMethods'), deviceLink: require('../src/deviceLink'), seeders: require('../src/seeders'), hw: require('../src/helpWire') }
  clearSrc()
  return out
}

function makeEngine (dir, mkSwarm, methods) {
  const engine = createGroupEngine({ appId: 'pearcare', corestore: new Corestore(dir), createSwarm: mkSwarm, applyOps: applyCareOp, methods, ...admission })
  const read = new PassThrough()
  const pending = new Map()
  const events = []
  let id = 1
  engine.start({
    read,
    write: (buf) => {
      for (const line of String(buf).split('\n')) {
        if (!line.trim()) continue
        let m
        try { m = JSON.parse(line) } catch { continue }
        if (m.id != null && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); p(m) } else if (m.event) events.push(m)
      }
    },
  })
  const call = (method, args = {}) => new Promise((resolve, reject) => {
    const i = id++
    pending.set(i, (m) => (m.error ? reject(new Error(m.error)) : resolve(m.result)))
    read.write(JSON.stringify({ id: i, method, args }) + '\n')
  })
  return { engine, call, events: (name) => events.filter((e) => e.event === name).map((e) => e.data) }
}

async function waitFor (label, fn, ms = 60000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    try { if (await fn()) return } catch {}
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error('timed out waiting for: ' + label)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// One harness per test: phones by name, each with its own modules and data dir.
function harness (t, testnet) {
  const mkSwarm = ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: testnet.bootstrap })
  const on = new Map() // name -> { phone, p }
  const extra = []
  async function up (name, { dir = tmpDir(), phone = freshPhone(), mnemonic = null } = {}) {
    const p = makeEngine(dir, mkSwarm, phone.methods)
    on.set(name, { phone, p, dir })
    await p.call('init', {})
    await p.call('device:provisionMnemonic', { mnemonic })
    phone.seeders.getSeeding(p.engine).start()
    return p
  }
  async function down (name) {
    const x = on.get(name)
    if (!x) return
    on.delete(name)
    try { await x.phone.seeders.getSeeding(x.p.engine).close() } catch {}
    try { const d = await x.phone.deviceLink.getDeviceLink(x.p.engine); await d.stop() } catch {}
    x.phone.deviceLink._resetForTest()
    try { await x.p.engine.close() } catch {}
    return x
  }
  t.after(async () => {
    for (const name of [...on.keys()].reverse()) await down(name)
    for (const fn of extra) { try { await fn() } catch {} }
    try { await testnet.destroy() } catch {}
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })
  return { up, down, onClose: (fn) => extra.push(fn), get: (name) => on.get(name) }
}

const pk = (p) => hex(p.engine.identity.publicKey)
const personal = async (p, key) => (await p.engine.localDb.get('personal:' + key).catch(() => null))?.value || null

// Link B to A (A has its own profile) and wait until B is a full own device.
async function link (A, B) {
  const pairing = await A.call('device:startPairing', {})
  await B.call('device:consumePairLink', { url: pairing.url })
  await waitFor('B has the profile', async () => (await B.call('care:status', {})).hasProfile)
  await waitFor('A lists B', async () => (await A.call('device:list', {})).some((d) => d.pubkey === pk(B) && !d.self))
}

// C helps-invites A and A joins; C approves.
async function helpAndApprove (C, A, label = 'Ben') {
  const inv = await C.call('help:create', { label })
  const joined = await A.call('help:join', { link: inv.link, displayName: label })
  await waitFor('C sees A waiting', async () => (await C.call('help:list', {})).some((h) => h.inv === inv.inv && h.state === 'waiting'))
  await C.call('help:approve', { inv: inv.inv })
  await waitFor('A is helping', async () => (await A.call('help:mine', {})).some((h) => h.groupId === joined.groupId && h.state === 'helping'))
  return { inv: inv.inv, groupId: joined.groupId }
}

async function coreOnSeeder (seeder, core) {
  const c = seeder.peer.store.get({ key: core.key })
  await c.ready()
  const ok = c.contiguousLength >= core.length
  await c.close()
  return ok
}

test('B opens the base A helps on and the share A follows, from the seeder alone, and never writes A\'s rows', { skip: !haveSeeder && 'no ../peerloom-seeder install here' }, async (t) => {
  const { createSeeder } = require(SEEDER)
  const testnet = await createTestnet(3)
  const h = harness(t, testnet)
  const seeder = await createSeeder({ dataDir: tmpDir(), bootstrap: testnet.bootstrap })
  h.onClose(() => seeder.close())

  const A = await h.up('A')
  const C = await h.up('C')
  await C.call('profile:create', { kind: 'self', name: 'Rose' })
  const pill = (await C.call('item:add', { type: 'pill', name: 'Heart pill', schedule: { times: ['08:00'] } })).itemId
  const { seederKey } = await C.call('seeder:pair', { link: seeder.openPairing().link })
  await A.call('profile:create', { kind: 'self', name: 'Ben' })
  await A.call('seeder:pair', { link: seeder.openPairing().link })
  const phrase = A.events('deviceLink:mnemonic').map((e) => e.mnemonic).filter(Boolean)[0]
  assert.ok(phrase, 'A minted a recovery phrase')

  // B links while everyone is online, then goes offline.
  const bDir = tmpDir()
  let B = await h.up('B', { dir: bDir })
  await link(A, B)
  await waitFor('B knows the seeder', async () => ((await personal(B, 'seeders'))?.list || []).includes(seederKey))
  const bPhone = (await h.down('B')).phone

  // A helps C and follows C's day while B is away.
  const share = await C.call('share:create', { scope: 'daily', names: true, label: 'Ben', date: DATE })
  await C.call('seeder:share:set', { shareId: share.shareId, on: true })
  await A.call('follow:join', { link: share.link, displayName: 'Ben' })
  const { groupId } = await helpAndApprove(C, A)
  await C.call('log:mark', { date: DATE, itemId: pill, slot: '0800', status: 'done', at: 1234 })
  await waitFor('A copied the seeders onto both rows', async () => {
    const hr = await personal(A, 'helping:' + groupId)
    const fr = await personal(A, 'follow:' + share.shareId)
    return (hr?.seeders || []).includes(seederKey) && (fr?.seeders || []).includes(seederKey)
  })
  // Everything A and C wrote is on the seeder before they go.
  const dlA = await h.get('A').phone.deviceLink.getDeviceLink(A.engine)
  const care = C.engine.bases.get(groupId)
  const view = C.engine.bases.get(share.shareId)
  await waitFor('the seeder holds the personal base, the care base and the share', async () => {
    await care.update(); await view.update()
    return seeder.allowedSpaces().includes(hex(care.key)) && seeder.allowedSpaces().includes(hex(view.key)) &&
      await coreOnSeeder(seeder, dlA.personalBase.local) && await coreOnSeeder(seeder, care.local) && await coreOnSeeder(seeder, view.local)
  }, 60000)
  await h.down('A')
  await h.down('C')

  // B comes back with only the seeder.
  B = await h.up('B', { dir: bDir, phone: bPhone, mnemonic: phrase })
  await B.call('care:status', {})
  await waitFor('B opens the care base A helps on and reads it', async () => {
    const b = B.engine.bases.get(groupId)
    return b && (await b.view.get('profile'))?.value?.name === 'Rose'
  }, 90000)
  await waitFor('B opens the share A follows and reads it', async () => {
    const f = (await B.call('follow:list', { date: DATE })).find((x) => x.shareId === share.shareId)
    return f && f.joined && f.ownerName === 'Rose'
  }, 90000)
  await waitFor('B shows the help as from the other device', async () => (await B.call('help:mine', {})).some((x) => x.groupId === groupId && x.state === 'other'))
  // Read only: not a profile B can open, and no way to stop helping from here.
  assert.ok(!(await B.call('care:status', {})).profiles.some((x) => x.id === groupId))
  await assert.rejects(B.call('help:leave', { groupId }), /other device/)
  // B never wrote A's rows.
  assert.equal((await personal(B, 'helping:' + groupId)).pubkey, pk(A))
  assert.equal((await personal(B, 'follow:' + share.shareId)).pubkey, pk(A))
})

test('all online: B reads only, never asks C, leaves when A stops and both leave when C removes A', async (t) => {
  const testnet = await createTestnet(3)
  const h = harness(t, testnet)
  const A = await h.up('A')
  const B = await h.up('B')
  const C = await h.up('C')
  // Part 1 behaviour: with part 2 (a helper's other devices write,
  // test/helperDevices.multiPeer.test.js) switched off, B only reads.
  for (const n of ['A', 'B', 'C']) h.get(n).phone.hw.HELPER_DEVICES = false
  await C.call('profile:create', { kind: 'self', name: 'Rose' })
  await A.call('profile:create', { kind: 'self', name: 'Ben' })
  await link(A, B)

  const share = await C.call('share:create', { scope: 'pills', label: 'Ben', date: DATE })
  await A.call('follow:join', { link: share.link, displayName: 'Ben' })
  const first = await helpAndApprove(C, A)

  await waitFor('B opens both bases', () => !!B.engine.bases.get(first.groupId) && !!B.engine.bases.get(share.shareId))
  await waitFor('B shows the help as from the other device', async () => (await B.call('help:mine', {})).some((x) => x.groupId === first.groupId && x.state === 'other'))
  // B's help channel is open to C. Give it a few resend rounds: C must see no
  // second request, and A's row must keep A's signature and answer.
  await sleep(12000)
  const listed = (await C.call('help:list', {})).filter((x) => x.state !== 'open' && x.state !== 'expired')
  assert.deepEqual(listed.map((x) => x.state), ['helping'], 'C sees one helper and no new request')
  const rowB = await personal(B, 'helping:' + first.groupId)
  assert.equal(rowB.pubkey, pk(A), 'B never wrote A\'s helping row')
  assert.ok(!rowB.answer || rowB.answer === 'approved')
  assert.equal(B.engine.bases.get(first.groupId).writable, false, 'B reads only')
  await assert.rejects(B.call('help:join', { link: (await C.call('help:create', { label: 'x' })).link }), /other device/)

  // A stops following: B closes the share.
  await A.call('follow:remove', { shareId: share.shareId })
  await waitFor('B closes the share', () => !B.engine.bases.get(share.shareId))

  // A stops helping: B closes the care base.
  await A.call('help:leave', { groupId: first.groupId })
  await waitFor('B closes the care base', () => !B.engine.bases.get(first.groupId))

  // A helps again (C moved to a fresh care base when A left); then C removes A.
  await waitFor('C shows A as left', async () => (await C.call('help:list', {})).some((x) => x.state === 'left'))
  const second = await helpAndApprove(C, A)
  assert.notEqual(second.groupId, first.groupId)
  await waitFor('B opens the new care base', () => !!B.engine.bases.get(second.groupId))
  await C.call('help:remove', { inv: second.inv })
  await waitFor('B closes it on its own', () => !B.engine.bases.get(second.groupId))
  assert.ok(await B.engine.localDb.get('local:linkedGone:' + second.groupId), 'B remembers never to open it again')
  await waitFor('A shows it was removed', async () => (await A.call('help:mine', {})).some((x) => x.groupId === second.groupId && x.state === 'removed'))
  // A's row is still active until A taps Remove: B must not open it again.
  await sleep(3000)
  assert.ok(!B.engine.bases.get(second.groupId), 'nothing comes back')
  // A taps Remove: it goes from A's list. (A keeps a hidden copy until an
  // owner device answers or 30 days pass, as before this change.)
  await A.call('help:leave', { groupId: second.groupId })
  assert.ok(!(await A.call('help:mine', {})).some((x) => x.groupId === second.groupId))
  await sleep(2000)
  assert.ok(!B.engine.bases.get(second.groupId))
})
