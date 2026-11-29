// Two real peers on a local DHT testnet: the owner shares a day, a viewer opens
// the link, is admitted by the owner's signed op, writes its own member row and
// cannot change anything the owner shows. The viewer side here is a bare engine
// with a tiny test method table (the viewer screens are the next step).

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
const careMethods = require('../src/careMethods')
const deviceLink = require('../src/deviceLink')
const admission = require('../src/admission')
const { parseSeeLink, toInviteKey } = require('../src/shareLink')

const dirs = []
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-2p-')); dirs.push(d); return d }

const viewerMethods = {
  'v:join': async ({ link }, ctx) => {
    const r = await ctx.joinGroup({ inviteKey: toInviteKey(parseSeeLink(link)) })
    return { groupId: r.groupId }
  },
  'v:put': async ({ groupId, key, value }, ctx) => {
    const signer = b4a.toString(ctx.identity.publicKey, 'hex')
    const row = signValue({ ...value, v: 1, signer, updatedAt: Date.now() }, ctx.identity.secretKey)
    await ctx.append(groupId, { type: 'put', key, value: row })
    return { signer }
  },
  'v:get': async ({ groupId, key }, ctx) => (await ctx.bases.get(groupId).view.get(key))?.value ?? null,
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

async function waitFor (label, fn, ms = 30000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    try { if (await fn()) return } catch {}
    await new Promise((r) => setTimeout(r, 120))
  }
  throw new Error('timed out waiting for: ' + label)
}

const DATE = '20261129'

test('a viewer joins a share, is admitted by the owner and can change nothing it shows', async (t) => {
  deviceLink._resetForTest()
  const testnet = await createTestnet(3)
  const mkSwarm = ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: testnet.bootstrap })
  const O = makeEngine(tmpDir(), mkSwarm, careMethods)
  const V = makeEngine(tmpDir(), mkSwarm, viewerMethods)
  t.after(async () => {
    try { const dl = await deviceLink.getDeviceLink(O.engine); await dl.stop() } catch {}
    deviceLink._resetForTest()
    try { await O.engine.close() } catch {}
    try { await V.engine.close() } catch {}
    try { await testnet.destroy() } catch {}
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })

  await O.call('init', {})
  await O.call('device:provisionMnemonic', { mnemonic: null })
  await O.call('profile:create', { kind: 'self', name: 'Rose' })
  const { itemId } = await O.call('item:add', { type: 'pill', name: 'Heart pill', schedule: { times: ['08:00'] } })
  await O.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done', at: 1234 })
  const share = await O.call('share:create', { scope: 'pills', label: 'Anna', date: DATE })

  await V.call('init', {})
  const { groupId } = await V.call('v:join', { link: share.link })
  assert.equal(groupId, share.shareId)
  await Promise.all([O.engine.swarm.flush(), V.engine.swarm.flush()])

  await waitFor('the viewer sees the day', async () => (await V.call('v:get', { groupId, key: 'day:' + DATE }))?.entries?.[0]?.status === 'done')
  const vday = await V.call('v:get', { groupId, key: 'day:' + DATE })
  assert.deepEqual(vday.entries, [{ label: 'Morning pills', type: 'pill', slot: '0800', status: 'done', at: 1234 }])
  await waitFor('the viewer is admitted as a writer', () => V.engine.bases.get(groupId)?.writable === true)

  // The viewer's own member row reaches the owner's list.
  await V.call('v:put', { groupId, key: 'member:' + b4a.toString(V.engine.identity.publicKey, 'hex'), value: { pubkey: b4a.toString(V.engine.identity.publicKey, 'hex'), displayName: 'Anna' } })
  await waitFor('the owner sees the viewer', async () => (await O.call('share:list', {}))[0].viewer?.name === 'Anna')

  // Everything else the viewer writes is ignored on both sides.
  const me = b4a.toString(V.engine.identity.publicKey, 'hex')
  await V.call('v:put', { groupId, key: 'day:' + DATE, value: { date: DATE, entries: [] } })
  await V.call('v:put', { groupId, key: 'share:meta', value: { scope: 'daily', owners: [me], createdAt: 1 } })
  await V.call('v:put', { groupId, key: 'day:20261130', value: { date: '20261130', entries: [] } })
  // A marker the owner then writes proves the viewer's rows have been applied by now.
  await O.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'skipped' })
  await waitFor('the owner change reaches the viewer', async () => (await V.call('v:get', { groupId, key: 'day:' + DATE }))?.entries?.[0]?.status === 'skipped')
  const ovb = O.engine.bases.get(share.shareId)
  await waitFor('the owner has the viewer rows', async () => { await ovb.update(); return ovb.view.core.length > 0 && (await ovb.view.get('member:' + me)) })
  for (const peer of [V, O]) {
    const read = peer === V ? (key) => V.call('v:get', { groupId, key }) : async (key) => (await ovb.view.get(key))?.value ?? null
    assert.equal((await read('share:meta')).scope, 'pills')
    assert.equal((await read('day:' + DATE)).entries[0].status, 'skipped')
    assert.equal(await read('day:20261130'), null)
  }
})
