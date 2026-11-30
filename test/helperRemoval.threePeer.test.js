// Removing a helper moves the profile to a fresh care base (sharing slice step
// 5). Real peers on a local DHT testnet:
//   1. owner, helper A, helper B and a viewer V. The owner removes B. A follows
//      the move with no new invite and keeps helping (marks a pill, the owner
//      sees it), V keeps seeing the day, B gets nothing written after the move
//      and its writes go nowhere, the owner stops announcing the old base and
//      drops it once A has moved over.
//   2. the owner's app is killed in the middle of the move (after the copy,
//      before the switch); on the next start the move finishes and A follows.
// Each phone runs PearCare's own method table, plus raw helpers.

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
const { topicForKey } = require('@peerloom/core/swarm')
const { applyCareOp } = require('../src/careWire')
const admission = require('../src/admission')
const { parseHelpLink } = require('../src/shareLink')

const dirs = []
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-move-')); dirs.push(d); return d }

// The method modules keep module state (the personal base, the recovery
// phrase), so every phone gets its own fresh copy of them.
const MODS = ['careMethods', 'follow', 'deviceLink', 'helpers', 'careProfiles', 'careMove']
function freshPhone () {
  for (const m of MODS) delete require.cache[require.resolve('../src/' + m)]
  const out = { methods: require('../src/careMethods'), deviceLink: require('../src/deviceLink'), move: require('../src/careMove') }
  for (const m of MODS) delete require.cache[require.resolve('../src/' + m)]
  return out
}

const rawMethods = {
  'raw:put': async ({ groupId, key, value }, ctx) => {
    const signer = b4a.toString(ctx.identity.publicKey, 'hex')
    const row = signValue({ ...value, v: 1, signer, updatedAt: Date.now() }, ctx.identity.secretKey)
    try { await ctx.append(groupId, { type: 'put', key, value: row }); return { appended: true } } catch (e) { return { appended: false, error: e.message } }
  },
  'raw:get': async ({ groupId, key }, ctx) => (await ctx.bases.get(groupId).view.get(key))?.value ?? null,
  'raw:local': async ({ key }, ctx) => (await ctx.localDb.get(key).catch(() => null))?.value ?? null,
  'raw:profileRow': async (_a, ctx) => {
    for await (const { value } of ctx.localDb.createReadStream({ gt: 'personal:profile:', lt: 'personal:profile:~' })) if (value) return value
    return null
  },
  'raw:markers': async (_a, ctx) => {
    const out = []
    for await (const { value } of ctx.localDb.createReadStream({ gt: 'local:move:', lt: 'local:move:~' })) out.push(value)
    return out
  },
}

function makeEngine (dir, mkSwarm, phone) {
  const engine = createGroupEngine({ appId: 'pearcare', corestore: new Corestore(dir), createSwarm: mkSwarm, applyOps: applyCareOp, methods: { ...phone.methods, ...rawMethods }, ...admission })
  const read = new PassThrough()
  const pending = new Map()
  const out = { engine, phone, mnemonic: null, dir }
  let id = 1
  engine.start({
    read,
    write: (buf) => {
      for (const line of String(buf).split('\n')) {
        if (!line.trim()) continue
        let m
        try { m = JSON.parse(line) } catch { continue }
        if (m.event === 'deviceLink:mnemonic') out.mnemonic = m.data?.mnemonic || out.mnemonic
        if (m.id != null && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); p(m) }
      }
    },
  })
  out.call = (method, args = {}) => new Promise((resolve, reject) => {
    const i = id++
    pending.set(i, (m) => (m.error ? reject(new Error(m.error)) : resolve(m.result)))
    read.write(JSON.stringify({ id: i, method, args }) + '\n')
  })
  return out
}

async function stopPhone (p) {
  try { const d = await p.phone.deviceLink.getDeviceLink(p.engine); await d.stop() } catch {}
  p.phone.deviceLink._resetForTest()
  try { await p.engine.close() } catch {}
}

async function waitFor (label, fn, ms = 45000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    try { if (await fn()) return } catch {}
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error('timed out waiting for: ' + label)
}

const DATE = '20261129'
const hex = (p) => b4a.toString(p.engine.identity.publicKey, 'hex')

// Owner with one pill and a history; helpers join and are approved.
async function setUp (mkSwarm, names) {
  const O = makeEngine(tmpDir(), mkSwarm, freshPhone())
  await O.call('init', {})
  await O.call('device:provisionMnemonic', { mnemonic: null })
  await O.call('profile:create', { kind: 'self', name: 'Rose' })
  const { itemId } = await O.call('item:add', { type: 'pill', name: 'Heart pill', schedule: { times: ['08:00', '20:00'] } })
  // A history: every day of October, marked.
  for (let d = 1; d <= 31; d++) {
    const ymd = '202610' + String(d).padStart(2, '0')
    await O.call('log:mark', { date: ymd, itemId, slot: '0800', status: 'done', at: 1000 + d })
  }
  await O.call('care:status', {})
  const helpers = []
  for (const name of names) {
    const H = makeEngine(tmpDir(), mkSwarm, freshPhone())
    await H.call('init', {})
    await H.call('device:provisionMnemonic', { mnemonic: null })
    const inv = await O.call('help:create', { label: name })
    await H.call('help:join', { link: inv.link, displayName: name })
    const { inv: invId } = parseHelpLink(inv.link)
    await waitFor(name + ' asks', async () => (await O.call('help:list', {})).find((x) => x.inv === invId)?.state === 'waiting')
    await O.call('help:approve', { inv: invId })
    const gid = parseHelpLink(inv.link).groupId
    await waitFor(name + ' helps', async () => (await H.call('help:mine', {}))[0]?.state === 'helping')
    helpers.push({ ...H, inv: invId, name })
    H.groupId = gid
  }
  const groupId = (await O.call('raw:profileRow', {})).groupId
  return { O, helpers, itemId, groupId }
}

test('removing helper B moves the profile: A follows, the viewer keeps seeing, B is left out', async (t) => {
  const testnet = await createTestnet(3)
  const mkSwarm = ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: testnet.bootstrap })
  const phones = []
  t.after(async () => {
    for (const p of phones) await stopPhone(p)
    try { await testnet.destroy() } catch {}
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })

  const { O, helpers: [A, B], itemId, groupId: oldId } = await setUp(mkSwarm, ['Ann', 'Ben'])
  phones.push(O, A, B)
  const oldGroupKey = (await O.call('raw:profileRow', {})).groupKey
  const ak = hex(A)
  const bk = hex(B)

  // A viewer follows Rose's day.
  const share = await O.call('share:create', { scope: 'pills-named', label: 'Vi', date: DATE })
  const V = makeEngine(tmpDir(), mkSwarm, freshPhone())
  phones.push(V)
  await V.call('init', {})
  await V.call('device:provisionMnemonic', { mnemonic: null })
  await V.call('follow:join', { link: share.link, displayName: 'Vi' })
  const seen = async () => (await V.call('follow:list', { date: DATE }))[0]
  await waitFor('the viewer sees the day', async () => (await seen())?.today?.length === 2)

  // A marks something before the move; B too.
  await A.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done' })
  await B.call('log:mark', { date: '20261128', itemId, slot: '2000', status: 'skipped' })
  await waitFor('the owner has both rows', async () => {
    const a = await O.call('raw:get', { groupId: oldId, key: 'log:' + DATE + ':' + itemId + ':0800' })
    const b = await O.call('raw:get', { groupId: oldId, key: 'log:20261128:' + itemId + ':2000' })
    return a?.by === ak && b?.by === bk
  })

  // Stop B helping: the profile moves.
  const res = await O.call('help:remove', { inv: B.inv })
  const newId = res.movedTo
  assert.ok(newId && newId !== oldId, 'a new care base')
  const prof = await O.call('raw:profileRow', {})
  assert.equal(prof.groupId, newId, 'profile:{profileId} points at the new base')
  assert.notEqual(prof.careEncKey, (await O.call('raw:local', { key: 'groups:joined:' + oldId })).encryptionKey, 'with a new key')

  // Everything came along: the plan, the whole log, A's row with A's own
  // signature, B's row signed again by the owner with origBy.
  const items = await O.call('item:list', {})
  assert.deepEqual(items.map((i) => i.name), ['Heart pill'])
  for (let d = 1; d <= 31; d++) {
    const row = await O.call('raw:get', { groupId: newId, key: 'log:202610' + String(d).padStart(2, '0') + ':' + itemId + ':0800' })
    assert.equal(row?.status, 'done', 'history day ' + d)
  }
  const aRow = await O.call('raw:get', { groupId: newId, key: 'log:' + DATE + ':' + itemId + ':0800' })
  assert.equal(aRow.by, ak)
  assert.equal(aRow.signer, ak)
  const bRow = await O.call('raw:get', { groupId: newId, key: 'log:20261128:' + itemId + ':2000' })
  assert.equal(bRow.status, 'skipped')
  assert.equal(bRow.by, hex(O))
  assert.equal(bRow.origBy, bk)
  assert.equal(await O.call('raw:get', { groupId: newId, key: 'member:' + bk }), null, 'B is not a member of the new base')
  const aMember = await O.call('raw:get', { groupId: newId, key: 'member:' + ak })
  assert.equal(aMember.role, 'helper')

  // The owner no longer announces the old base.
  const disc = O.engine.swarm.status(topicForKey(oldGroupKey))
  assert.ok(!disc || disc.isServer === false, 'the old base is not announced')

  // A follows: mounts the new base, rejoins without an invite, becomes a writer
  // there, and the old base goes from A's phone.
  await waitFor('A is a writer on the new base', () => A.engine.bases.get(newId)?.writable === true)
  await waitFor('A finished the move', async () => {
    const mine = await A.call('help:mine', {})
    return mine.length === 1 && mine[0].groupId === newId && mine[0].state === 'helping'
  })
  assert.equal(A.engine.bases.get(oldId), undefined, 'A dropped the old base')
  const st = await A.call('care:status', {})
  assert.deepEqual(st.profiles.map((p) => [p.id, p.name]), [[newId, 'Rose']])
  assert.equal(st.active.id, newId)
  // A is a writer, never an indexer, on the new base.
  const nb = O.engine.bases.get(newId)
  await nb.update()
  assert.equal(nb.system.indexers.length, 1)
  // Once A has moved over, the owner drops the old base.
  await waitFor('the owner drops the old base', async () => O.engine.bases.get(oldId) === undefined && (await O.call('raw:markers', {})).length === 0)
  assert.equal(await O.call('raw:local', { key: 'groups:joined:' + oldId }), null)

  // A marks the evening pill; the owner sees it, and so does the viewer.
  await A.call('log:mark', { date: DATE, itemId, slot: '2000', status: 'done' })
  await waitFor('the owner sees A\'s pill', async () => (await O.call('today:get', { date: DATE })).find((o) => o.slot === '2000')?.status === 'done')
  await waitFor('the viewer sees it', async () => (await seen())?.today?.find((e) => e.slot === '2000')?.status === 'done')

  // B: still shown as removed, never got the new base, its writes go nowhere.
  assert.equal((await B.call('help:mine', {}))[0]?.state, 'removed')
  assert.equal(B.engine.bases.get(newId), undefined, 'B never mounted the new base')
  assert.equal(await B.call('raw:get', { groupId: oldId, key: 'log:' + DATE + ':' + itemId + ':2000' }), null, 'B never receives entries written after the move')
  const pointer = await B.call('raw:get', { groupId: oldId, key: 'moved' })
  assert.ok(pointer, 'B can read the pointer')
  assert.deepEqual(Object.keys(pointer.keys), [ak], 'but it holds a sealed box for A only')
  assert.ok(!JSON.stringify(pointer).includes(newId), 'and the new base id is not in it in the clear')
  const tried = await B.call('raw:put', { groupId: oldId, key: 'log:' + DATE + ':' + itemId + ':0800', value: { status: 'skipped', at: 3, by: bk } })
  assert.equal(tried.appended, false, 'B is no longer a writer')
  await O.call('log:mark', { date: DATE, itemId, slot: 'x', status: 'done' })
  assert.equal((await O.call('raw:get', { groupId: newId, key: 'log:' + DATE + ':' + itemId + ':0800' })).by, ak)
})

test('a move cut short by a killed app finishes on the next start', async (t) => {
  const testnet = await createTestnet(3)
  const mkSwarm = ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: testnet.bootstrap })
  const phones = []
  t.after(async () => {
    for (const p of phones) await stopPhone(p)
    try { await testnet.destroy() } catch {}
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })

  const { O, helpers: [A, B], itemId, groupId: oldId } = await setUp(mkSwarm, ['Ann', 'Ben'])
  phones.push(A, B)

  // Killed after the copy, before the profile row points at the new base.
  O.phone.move._hooks.afterStep = (name) => { if (name === 'copied') throw new Error('killed') }
  await assert.rejects(O.call('help:remove', { inv: B.inv }), /killed/)
  const half = await O.call('raw:markers', {})
  assert.equal(half.length, 1)
  assert.equal(half[0].state, 'copying')
  const newId = half[0].to.groupId
  assert.equal((await O.call('raw:profileRow', {})).groupId, oldId, 'still on the old base, which works')
  await O.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done' })
  const mnemonic = O.mnemonic
  await stopPhone(O)

  // Next start, same storage.
  const O2 = makeEngine(O.dir, mkSwarm, freshPhone())
  phones.push(O2)
  await O2.call('init', {})
  await O2.call('device:provisionMnemonic', { mnemonic })
  await O2.call('care:status', {})
  await waitFor('the move finishes', async () => (await O2.call('raw:profileRow', {})).groupId === newId)
  // The pill marked after the copy, on the old base, came along too.
  await waitFor('the late row came along', async () => (await O2.call('raw:get', { groupId: newId, key: 'log:' + DATE + ':' + itemId + ':0800' }))?.status === 'done')
  // A follows and helps; B is left out.
  await waitFor('A is a writer on the new base', () => A.engine.bases.get(newId)?.writable === true, 60000)
  await A.call('log:mark', { date: DATE, itemId, slot: '2000', status: 'done', care: newId })
  await waitFor('the owner sees A\'s pill', async () => (await O2.call('today:get', { date: DATE })).find((o) => o.slot === '2000')?.status === 'done')
  await waitFor('the old base is dropped', async () => (await O2.call('raw:markers', {})).length === 0)
  assert.equal(B.engine.bases.get(newId), undefined)
  assert.equal((await O2.call('help:list', {})).map((x) => x.state).join(), 'helping', 'A helping, B gone from the list')
})

test('a move killed right after it made the new base adopts that base on the next start', async (t) => {
  const testnet = await createTestnet(3)
  const mkSwarm = ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: testnet.bootstrap })
  const phones = []
  t.after(async () => {
    for (const p of phones) await stopPhone(p)
    try { await testnet.destroy() } catch {}
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })

  const { O, helpers: [A, B], groupId: oldId } = await setUp(mkSwarm, ['Ann', 'Ben'])
  phones.push(A, B)
  let oStopped = false
  t.after(async () => { if (!oStopped) await stopPhone(O) })
  const careBases = async (P) => {
    const out = []
    for await (const { value } of P.engine.localDb.createReadStream({ gt: 'groups:joined:', lt: 'groups:joined:~' })) if (value && value.name === 'care') out.push(value.groupId)
    return out
  }
  const before = await careBases(O)

  // Killed between createGroup and saving the new keys in the marker.
  O.phone.move._hooks.afterStep = (name) => { if (name === 'base-made') throw new Error('killed') }
  await assert.rejects(O.call('help:remove', { inv: B.inv }), /killed/)
  const half = await O.call('raw:markers', {})
  assert.equal(half.length, 1)
  assert.ok(!half[0].to, 'the keys never reached the marker')
  const orphans = (await careBases(O)).filter((g) => !before.includes(g))
  assert.equal(orphans.length, 1, 'one base was made')
  const mnemonic = O.mnemonic
  O.phone.move._hooks.afterStep = null
  await stopPhone(O)
  oStopped = true

  const O2 = makeEngine(O.dir, mkSwarm, freshPhone())
  phones.push(O2)
  await O2.call('init', {})
  await O2.call('device:provisionMnemonic', { mnemonic })
  await O2.call('care:status', {})
  await waitFor('the move finishes on the base it already made', async () => (await O2.call('raw:profileRow', {})).groupId === orphans[0])
  await waitFor('A follows', () => A.engine.bases.get(orphans[0])?.writable === true, 60000)
  await waitFor('the old base is dropped', async () => (await O2.call('raw:markers', {})).length === 0)
  const after = await careBases(O2)
  assert.deepEqual(after, [orphans[0]], 'no second new base, old one gone')
  assert.ok(!after.includes(oldId))
})

test('a helper whose phone was off during the move follows it the next time both are online', async (t) => {
  const testnet = await createTestnet(3)
  const mkSwarm = ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: testnet.bootstrap })
  const phones = []
  t.after(async () => {
    for (const p of phones) await stopPhone(p)
    try { await testnet.destroy() } catch {}
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })

  const { O, helpers: [A, B], itemId, groupId: oldId } = await setUp(mkSwarm, ['Ann', 'Ben'])
  phones.push(O, B)
  // A's phone is off.
  const aMnemonic = A.mnemonic
  await stopPhone(A)

  const res = await O.call('help:remove', { inv: B.inv })
  const newId = res.movedTo
  // The owner keeps the old base, not announced, while it waits for A.
  assert.ok(O.engine.bases.get(oldId), 'old base kept for A')
  assert.equal((await O.call('raw:markers', {}))[0].state, 'waiting')

  // A comes back. It marks a pill on the old base before it hears of the move,
  // as a phone that was offline would; the row must not be lost.
  const A2 = makeEngine(A.dir, mkSwarm, freshPhone())
  phones.push(A2)
  await A2.call('init', {})
  await A2.call('device:provisionMnemonic', { mnemonic: aMnemonic })
  await A2.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done', care: oldId }).catch(() => {})
  await A2.call('care:status', {})
  await waitFor('A follows the move', () => A2.engine.bases.get(newId)?.writable === true, 60000)
  await waitFor('A finished', async () => (await A2.call('help:mine', {})).map((x) => x.groupId).join() === newId)
  await waitFor('A\'s offline row is on the new base', async () => (await O.call('raw:get', { groupId: newId, key: 'log:' + DATE + ':' + itemId + ':0800' }))?.by === hex(A2))
  await waitFor('the owner drops the old base', async () => O.engine.bases.get(oldId) === undefined)
  assert.equal(B.engine.bases.get(newId), undefined)
})
