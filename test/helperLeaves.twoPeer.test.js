// Two real peers on a local DHT testnet: the owner makes a "Can help" link, the
// helper opens it and waits (it can write nothing), the owner approves, the
// helper marks a pill and the owner sees it, and the helper never indexes. A
// second person with the same link is refused, and so is an expired link.
// Each phone runs PearCare's own method table, plus raw helpers for writing
// rows and sending a request by hand.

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
const ownerHelpers = require('../src/helpers')
const hw = require('../src/helpWire')
const deviceLink = require('../src/deviceLink')
const admission = require('../src/admission')
const { parseHelpLink, encodeHelpLink } = require('../src/shareLink')

const dirs = []
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-left-')); dirs.push(d); return d }

// The method modules keep module state (the personal base, the recovery
// phrase), so each extra phone gets its own fresh copy of them.
const MODS = ['careMethods', 'follow', 'deviceLink', 'helpers', 'careProfiles']
function freshPhone () {
  for (const m of MODS) delete require.cache[require.resolve('../src/' + m)]
  const out = { methods: require('../src/careMethods'), deviceLink: require('../src/deviceLink'), helpers: require('../src/helpers') }
  for (const m of MODS) delete require.cache[require.resolve('../src/' + m)]
  return out
}

const rawMethods = {
  // A row signed by this phone, appended without any method's checks.
  'raw:put': async ({ groupId, key, value }, ctx) => {
    const signer = b4a.toString(ctx.identity.publicKey, 'hex')
    const row = signValue({ ...value, v: 1, signer, updatedAt: Date.now() }, ctx.identity.secretKey)
    try { await ctx.append(groupId, { type: 'put', key, value: row }); return { appended: true } } catch (e) { return { appended: false, error: e.message } }
  },
  'raw:get': async ({ groupId, key }, ctx) => (await ctx.bases.get(groupId).view.get(key))?.value ?? null,
}

// Sending by hand on this phone's help channel (proposals/2026-11-30-left-message-replay.md).
const helpRaw = (helpersMod) => ({
  'raw:helpSend': async ({ groupId, msg }, ctx) => {
    const st = helpersMod.ensure(ctx)
    let sent = 0
    for (const e of st?.channels.get(groupId) || []) if (e.send(msg)) sent++
    return { sent }
  },
  'raw:signLeft': async ({ groupId, inv }, ctx) => hw.signLeft({ groupId, inv }, ctx.identity, b4a.toString(ctx.identity.publicKey, 'hex')),
  'raw:signLeftOk': async ({ groupId, inv }, ctx) => hw.signLeftOk({ groupId, inv }, ctx.identity, b4a.toString(ctx.identity.publicKey, 'hex')),
  'raw:leaving': async ({ groupId }, ctx) => !!(await ctx.localDb.get('local:helpLeaving:' + groupId).catch(() => null)),
})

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

async function waitFor (label, fn, ms = 40000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    try { if (await fn()) return } catch {}
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error('timed out waiting for: ' + label)
}

const DATE = '20261129'

// proposals/2026-11-30-helper-leaves.md
async function setUp (t, names, beforeApprove = () => {}) {
  deviceLink._resetForTest()
  const testnet = await createTestnet(3)
  const mkSwarm = ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: testnet.bootstrap })
  const O = makeEngine(tmpDir(), mkSwarm, { ...careMethods, ...helpRaw(ownerHelpers) })
  const helpers = names.map(() => { const p = freshPhone(); return { p, e: makeEngine(tmpDir(), mkSwarm, { ...p.methods, ...helpRaw(p.helpers) }) } })
  t.after(async () => {
    for (const [dl, e] of [[deviceLink, O], ...helpers.map((h) => [h.p.deviceLink, h.e])]) {
      try { const d = await dl.getDeviceLink(e.engine); await d.stop() } catch {}
      dl._resetForTest()
    }
    for (const e of [O, ...helpers.map((h) => h.e)]) { try { await e.engine.close() } catch {} }
    try { await testnet.destroy() } catch {}
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })
  await O.call('init', {})
  await O.call('device:provisionMnemonic', { mnemonic: null })
  await O.call('profile:create', { kind: 'self', name: 'Rose' })
  const { itemId } = await O.call('item:add', { type: 'pill', name: 'Heart pill', schedule: { times: ['08:00'] } })
  await O.call('care:status', {})
  const out = []
  for (let i = 0; i < names.length; i++) {
    const H = helpers[i].e
    const inv = await O.call('help:create', { label: names[i] })
    await H.call('init', {})
    await H.call('device:provisionMnemonic', { mnemonic: null })
    await H.call('help:join', { link: inv.link, displayName: names[i] })
    await waitFor('request ' + names[i], async () => (await O.call('help:list', {})).find((x) => x.label === names[i])?.state === 'waiting')
    const row = (await O.call('help:list', {})).find((x) => x.label === names[i])
    beforeApprove(H)
    await O.call('help:approve', { inv: row.inv })
    await waitFor(names[i] + ' helping', async () => (await H.call('help:mine', {}))[0]?.state === 'helping')
    out.push({ H, inv: row.inv, groupId: parseHelpLink(inv.link).groupId })
  }
  return { O, itemId, helpers: out }
}

const listState = async (O, label) => (await O.call('help:list', {})).find((x) => x.label === label)?.state

test('a helper who leaves on their phone: the owner moves and shows them as left, the helper drops its copy', async (t) => {
  const { O, itemId, helpers: [ann, ben] } = await setUp(t, ['Ann', 'Ben'])
  const oldGroup = ann.groupId

  await ben.H.call('help:leave', { groupId: oldGroup })
  assert.deepEqual(await ben.H.call('help:mine', {}), [], 'gone from the helper at once')

  await waitFor('the owner shows Ben as left', async () => (await listState(O, 'Ben')) === 'left')
  const status = await O.call('care:status', {})
  const newGroup = (await O.engine.localDb.get('personal:profile:' + status.profileId)).value.groupId
  assert.notEqual(newGroup, oldGroup, 'the owner moved to a fresh care base')
  await waitFor('Ben dropped the old base', () => ben.H.engine.bases.get(oldGroup) === undefined)
  assert.equal(ben.H.engine.bases.get(newGroup), undefined, 'Ben never sees the new base')

  // Ann stays and follows.
  await waitFor('Ann writes the new base', () => ann.H.engine.bases.get(newGroup)?.writable === true, 60000)
  await ann.H.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done', care: newGroup })
  await waitFor('the owner sees Ann', async () => (await O.call('today:get', { date: DATE }))[0]?.status === 'done')

  // OK on the card ends it.
  await O.call('help:decline', { inv: ben.inv })
  assert.equal(await listState(O, 'Ben'), undefined)
})

test('a helper who leaves while the approval is still being saved does not come back in the list', async (t) => {
  const saving = { started: false, done: false }
  const { O, helpers: [ben] } = await setUp(t, ['Ben'], (H) => {
    const db = H.engine.localDb
    const put = db.put.bind(db)
    db.put = async (key, value, ...rest) => {
      if (saving.started || value?.answer !== 'approved') return put(key, value, ...rest)
      saving.started = true
      await new Promise((r) => setTimeout(r, 1500))
      const out = await put(key, value, ...rest)
      saving.done = true
      return out
    }
  })
  await waitFor('the approval is being saved', () => saving.started)
  assert.equal(saving.done, false, 'still being saved')

  await ben.H.call('help:leave', { groupId: ben.groupId })
  await waitFor('the approval is saved', () => saving.done)
  assert.deepEqual(await ben.H.call('help:mine', {}), [], 'gone from the helper and stays gone')
  await waitFor('the owner shows Ben as left', async () => (await listState(O, 'Ben')) === 'left')
})

test('a helper who leaves while the owner is offline is handled when the owner is back', async (t) => {
  const { O, helpers: [ben] } = await setUp(t, ['Ben'])
  const oldGroup = ben.groupId

  await O.engine.swarm.suspend()
  await ben.H.call('help:leave', { groupId: oldGroup })
  await new Promise((r) => setTimeout(r, 2000))
  assert.ok(ben.H.engine.bases.get(oldGroup), 'Ben keeps the old base while nobody has answered')
  assert.equal(await listState(O, 'Ben'), 'helping', 'the owner has not heard yet')

  await O.engine.swarm.resume()
  await waitFor('the owner shows Ben as left', async () => (await listState(O, 'Ben')) === 'left', 90000)
  await waitFor('Ben dropped the old base', () => ben.H.engine.bases.get(oldGroup) === undefined, 60000)
})

test('a new link while a leave is still going out is refused; the leave finishes and the old left does nothing after', async (t) => {
  const { O, helpers: [ann, ben] } = await setUp(t, ['Ann', 'Ben'])
  const group = ben.groupId
  const status = await O.call('care:status', {})
  const groupNow = async () => (await O.engine.localDb.get('personal:profile:' + status.profileId)).value.groupId

  await O.engine.swarm.suspend()
  await ben.H.call('help:leave', { groupId: group })
  const kept = await ben.H.call('raw:signLeft', { groupId: group, inv: ben.inv })
  const again = await O.call('help:create', { label: 'Ben again' })
  await assert.rejects(ben.H.call('help:join', { link: again.link, displayName: 'Ben' }), /still telling Rose you left/)
  assert.equal(await ben.H.call('raw:leaving', { groupId: group }), true, 'the leave keeps going')

  await O.engine.swarm.resume()
  await waitFor('the owner shows Ben as left', async () => (await listState(O, 'Ben')) === 'left', 90000)
  const moved = await groupNow()
  assert.equal(moved !== group, true, 'the owner moved')

  // A kept copy sent later names the old care base and changes nothing.
  await waitFor('Ann reaches the owner', async () => (await ann.H.call('raw:helpSend', { groupId: group, msg: { t: 'left', left: kept } })).sent > 0, 60000)
  await new Promise((r) => setTimeout(r, 2000))
  assert.equal(await groupNow() === moved, true, 'no second move')
})

test('a leftOk that is not signed by an owner does not make the leaver drop its copy', async (t) => {
  const { O, helpers: [ann, ben] } = await setUp(t, ['Ann', 'Ben'])
  const group = ben.groupId

  await O.engine.swarm.suspend()
  await ben.H.call('help:leave', { groupId: group })
  const forged = await ann.H.call('raw:signLeftOk', { groupId: group, inv: ben.inv })
  await waitFor('Ann reaches Ben', async () => (await ann.H.call('raw:helpSend', { groupId: group, msg: { t: 'leftOk', ok: forged } })).sent > 0)
  await ann.H.call('raw:helpSend', { groupId: group, msg: { t: 'leftOk', groupId: group } })
  await new Promise((r) => setTimeout(r, 3000))
  assert.equal(await ben.H.call('raw:leaving', { groupId: group }), true, 'Ben still tells the owner')
  assert.equal(!!ben.H.engine.bases.get(group), true, 'Ben keeps the base')

  await O.engine.swarm.resume()
  await waitFor('the owner shows Ben as left', async () => (await listState(O, 'Ben')) === 'left', 90000)
  await waitFor('Ben dropped the old base', () => ben.H.engine.bases.get(group) === undefined, 60000)
})

test('a helper the owner removed taps Remove: the old copy goes at once', async (t) => {
  const { O, helpers: [ben] } = await setUp(t, ['Ben'])
  const group = ben.groupId

  await O.call('help:remove', { inv: ben.inv })
  await waitFor('Ben sees he was removed', async () => (await ben.H.call('help:mine', {}))[0]?.state === 'removed')

  // The owner has already moved off this base and will never answer a leave.
  await ben.H.call('help:leave', { groupId: group })
  assert.deepEqual(await ben.H.call('help:mine', {}), [], 'gone from the list')
  assert.equal(await ben.H.call('raw:leaving', { groupId: group }), false, 'no leave waiting for an answer')
  assert.equal(ben.H.engine.bases.get(group) === undefined, true, 'the old base is closed at once')
  assert.equal(!!(await ben.H.engine.localDb.get('groups:joined:' + group).catch(() => null)), false, 'and not opened again on the next start')
})
