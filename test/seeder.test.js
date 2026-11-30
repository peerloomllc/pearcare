// Opt-in PeerLoom Seeder (wire protocol section 9, src/seeders.js).
//
// Compat: the `seeders` fields ride on rows older builds already accept
// (share:meta, the care base profile row), so an older peer keeps them.
// Integration, with the real seeder from ../peerloom-seeder over a local DHT
// testnet: pairing backs up the personal base and the care base, the seeders
// are named on the profile row for helpers, a whole-day viewer catches up from
// the seeder alone, and Stop using asks for drops 7 days out.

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
const { generateKeypair } = require('@peerloom/core/identity')
const { signValue } = require('@peerloom/core/records')
const { createGroupEngine } = require('@peerloom/core/engine')
const { applyCareOp, careDecision } = require('../src/careWire')
const viewWire = require('../src/viewWire')
const admission = require('../src/admission')

const SEEDER = path.join(__dirname, '..', '..', 'peerloom-seeder', 'src', 'seeder.js')
const haveSeeder = fs.existsSync(SEEDER) && fs.existsSync(path.join(__dirname, '..', '..', 'peerloom-seeder', 'node_modules', 'blind-peer'))
const KEY_A = 'a'.repeat(64)
const KEY_B = 'b'.repeat(64)

const dirs = []
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-seed-')); dirs.push(d); return d }
const hex = (k) => b4a.toString(k, 'hex')

// Every PearCare module keeps its own state, so each phone gets a fresh copy.
const SRC = path.join(__dirname, '..', 'src') + path.sep
function clearSrc () { for (const k of Object.keys(require.cache)) if (k.startsWith(SRC)) delete require.cache[k] }
function freshPhone () {
  clearSrc()
  const out = { methods: require('../src/careMethods'), deviceLink: require('../src/deviceLink'), seeders: require('../src/seeders') }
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

async function waitFor (label, fn, ms = 40000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    try { if (await fn()) return } catch {}
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error('timed out waiting for: ' + label)
}

test('cleanKeys keeps 64-hex keys only, once each, sorted', () => {
  const { seeders } = freshPhone()
  assert.deepEqual(seeders.cleanKeys([KEY_B, 'nope', KEY_A, KEY_B, 7]), [KEY_A, KEY_B])
  assert.deepEqual(seeders.cleanKeys(null), [])
})

test('the seeders personal row is a known type and reads back', async () => {
  const { deviceLink, seeders } = freshPhone()
  assert.ok(deviceLink.PERSONAL_TYPES.includes('seeders'))
  const store = new Map()
  const localDb = {
    get: async (k) => (store.has(k) ? { value: store.get(k) } : null),
    put: async (k, v) => { store.set(k, v) },
    del: async (k) => { store.delete(k) },
  }
  const kp = generateKeypair()
  const row = signValue({ list: [KEY_B, KEY_A], v: 1, pubkey: hex(kp.publicKey), updatedAt: 5 }, kp.secretKey)
  assert.ok(deviceLink.validPersonalRow(row))
  await deviceLink.makeMirror(localDb)('seeders', 'seeders', row)
  assert.deepEqual(await seeders.ownSeeders(localDb), [KEY_A, KEY_B])
})

test('older rules accept the seeders fields on share:meta and the profile row', () => {
  const owner = generateKeypair()
  const OWNER = hex(owner.publicKey)
  const meta = signValue({ ownerName: 'Rex', profileKind: 'pet', scope: 'daily', owners: [OWNER], createdAt: 1, seeders: [KEY_A], v: 1, signer: OWNER, updatedAt: 1000 }, owner.secretKey)
  assert.equal(viewWire.viewDecision('share:meta', meta, undefined, { meta: null, now: 2000 }), 'accept')
  const member = { pubkey: OWNER, role: 'owner' }
  const profile = signValue({ kind: 'pet', name: 'Rex', createdAt: 1, seeders: [KEY_A], v: 1, signer: OWNER, updatedAt: 1000 }, owner.secretKey)
  assert.equal(careDecision('profile', profile, undefined, { signerMember: member, now: 2000 }), 'accept')
})

test('pairing backs up the personal and care bases, a viewer catches up from the seeder alone, Stop using asks for drops', { skip: !haveSeeder && 'no ../peerloom-seeder install here' }, async (t) => {
  const { createSeeder } = require(SEEDER)
  const testnet = await createTestnet(3)
  const mkSwarm = ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: testnet.bootstrap })
  const seeder = await createSeeder({ dataDir: tmpDir(), bootstrap: testnet.bootstrap })
  const phones = { O: freshPhone(), V: freshPhone() }
  const open = []
  t.after(async () => {
    for (const [p, e] of open.reverse()) {
      try { await p.seeders.getSeeding(e).close() } catch {}
      try { const d = await p.deviceLink.getDeviceLink(e); await d.stop() } catch {}
      p.deviceLink._resetForTest()
      try { await e.close() } catch {}
    }
    try { await seeder.close() } catch {}
    await testnet.destroy()
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })

  const O = makeEngine(tmpDir(), mkSwarm, phones.O.methods)
  open.push([phones.O, O.engine])
  await O.call('init', {})
  await O.call('device:provisionMnemonic', { mnemonic: null })
  await O.call('profile:create', { kind: 'pet' })
  await O.call('profile:update', { name: 'Rex' })
  const feed = (await O.call('item:add', { type: 'check', name: 'Feed', schedule: { times: [] } })).itemId
  const status = await O.call('care:status', {})
  const careId = (await O.engine.localDb.get('personal:profile:' + status.profileId)).value.groupId
  const careKey = hex(O.engine.bases.get(careId).key)
  const dl = await phones.O.deviceLink.getDeviceLink(O.engine)
  await waitFor('the personal base is open', () => !!dl.personalBase)
  const personal = hex(dl.personalBase.key)
  phones.O.seeders.getSeeding(O.engine).start()

  // Pairing with the name switch on: the seeder's dashboard shows PearCare.
  const { seederKey } = await O.call('seeder:pair', { link: seeder.openPairing().link, showName: true })
  assert.equal(seederKey, hex(seeder.seederKey))
  assert.deepEqual((await seeder.devices()).map((d) => d.app || null), ['PearCare'])
  await waitFor('the seeder allows the personal base', () => seeder.allowedSpaces().includes(personal))
  await waitFor('the seeder allows the care base', () => seeder.allowedSpaces().includes(careKey))
  assert.deepEqual((await O.call('seeder:list', {})).map((s) => [s.seederKey, s.inUse]), [[seederKey, true]])
  // Helpers learn the seeders from the care base's profile row.
  assert.deepEqual((await O.engine.bases.get(careId).view.get('profile')).value.seeders, [seederKey])

  // A whole-day viewer, with the seeder turned on for them.
  const DATE = '20261201'
  const share = await O.call('share:create', { scope: 'daily', names: true, label: 'Anna', date: DATE })
  assert.equal((await O.call('share:list', {}))[0].seeder, false, 'off by default')
  await O.call('seeder:share:set', { shareId: share.shareId, on: true })
  const shareKey = hex(O.engine.bases.get(share.shareId).key)
  await waitFor('the seeder allows the share', () => seeder.allowedSpaces().includes(shareKey))

  const vDir = tmpDir()
  let V = makeEngine(vDir, mkSwarm, phones.V.methods)
  open.push([phones.V, V.engine])
  await V.call('init', {})
  await V.call('device:provisionMnemonic', { mnemonic: null })
  phones.V.seeders.getSeeding(V.engine).start()
  await V.call('follow:join', { link: share.link, displayName: 'Anna' })
  await waitFor('the viewer reads the seeder from share:meta', async () => {
    const meta = (await V.engine.bases.get(share.shareId).view.get('share:meta'))?.value
    return Array.isArray(meta?.seeders) && meta.seeders.includes(seederKey)
  })

  // The viewer goes away; the owner notes a feed; the seeder takes it; the
  // owner goes away; the viewer comes back and catches up from the seeder.
  await phones.V.seeders.getSeeding(V.engine).close()
  try { const d = await phones.V.deviceLink.getDeviceLink(V.engine); await d.stop() } catch {}
  await V.engine.close()
  open.pop()
  await O.call('log:did', { itemId: feed, date: DATE, time: '07:15' })
  const vb = O.engine.bases.get(share.shareId)
  await waitFor('the seeder holds the new tasks row', async () => {
    await vb.update()
    const core = seeder.peer.store.get({ key: vb.local.key })
    await core.ready()
    const ok = core.contiguousLength >= vb.local.length
    await core.close()
    return ok
  })
  // Stop using, while the owner is still here: drops for the personal base,
  // the care base and the share.
  const r = await O.call('seeder:stop', { seederKey })
  assert.equal(r.stopped, true)
  assert.equal(r.dropping, 3)
  await waitFor('the seeder schedules the drops, 7 days out', async () => {
    const drops = await seeder.drops()
    return [personal, careKey, shareKey].every((k) => (drops.find((x) => x.space === k)?.due || 0) > Date.now() + 6 * 86400000)
  }, 20000)
  await phones.O.seeders.getSeeding(O.engine).close()
  try { await dl.stop() } catch {}
  await O.engine.close()
  open.shift()

  phones.V.deviceLink._resetForTest()
  V = makeEngine(vDir, mkSwarm, phones.V.methods)
  open.push([phones.V, V.engine])
  await V.call('init', {})
  await V.call('device:provisionMnemonic', { mnemonic: null })
  phones.V.seeders.getSeeding(V.engine).start()
  await waitFor('the viewer gets the feed from the seeder alone', async () => {
    const f = (await V.call('follow:list', { date: DATE }))[0]
    return (f?.tasks || []).some((e) => e.label === 'Feed' && e.slot === '0715')
  }, 60000)
})
