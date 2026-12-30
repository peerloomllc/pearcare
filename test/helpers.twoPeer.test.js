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
const deviceLink = require('../src/deviceLink')
const admission = require('../src/admission')
const { parseHelpLink, encodeHelpLink } = require('../src/shareLink')

const dirs = []
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-help-')); dirs.push(d); return d }

// The method modules keep module state (the personal base, the recovery
// phrase), so each extra phone gets its own fresh copy of them.
const MODS = ['careMethods', 'follow', 'deviceLink', 'helpers', 'careProfiles']
function freshPhone () {
  for (const m of MODS) delete require.cache[require.resolve('../src/' + m)]
  const out = { methods: require('../src/careMethods'), deviceLink: require('../src/deviceLink') }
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

test('a helper asks with a link, waits, is approved by the owner and helps; reused and old links are refused', async (t) => {
  deviceLink._resetForTest()
  const helperPhone = freshPhone()
  const otherPhone = freshPhone()
  const testnet = await createTestnet(3)
  const mkSwarm = ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: testnet.bootstrap })
  const O = makeEngine(tmpDir(), mkSwarm, careMethods)
  const H = makeEngine(tmpDir(), mkSwarm, helperPhone.methods)
  const X = makeEngine(tmpDir(), mkSwarm, otherPhone.methods)
  t.after(async () => {
    for (const [dl, e] of [[deviceLink, O], [helperPhone.deviceLink, H], [otherPhone.deviceLink, X]]) {
      try { const d = await dl.getDeviceLink(e.engine); await d.stop() } catch {}
      dl._resetForTest()
    }
    for (const e of [O, H, X]) { try { await e.engine.close() } catch {} }
    try { await testnet.destroy() } catch {}
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })

  // Owner: a profile with one pill, then a helper link for Ben.
  await O.call('init', {})
  await O.call('device:provisionMnemonic', { mnemonic: null })
  await O.call('profile:create', { kind: 'self', name: 'Rose' })
  const { itemId } = await O.call('item:add', { type: 'pill', name: 'Heart pill', schedule: { times: ['08:00'] } })
  await O.call('care:status', {})
  const inv = await O.call('help:create', { label: 'Ben' })
  assert.ok(inv.link.startsWith('https://peerloomllc.com/care/help#base='))
  const parsed = parseHelpLink(inv.link)
  const groupId = parsed.groupId
  assert.deepEqual((await O.call('help:list', {})).map((x) => [x.label, x.state]), [['Ben', 'open']])

  // Helper: opens the link and gives a name.
  await H.call('init', {})
  await H.call('device:provisionMnemonic', { mnemonic: null })
  await H.call('help:join', { link: inv.link, displayName: 'Ben' })
  await Promise.all([O.engine.swarm.flush(), H.engine.swarm.flush()])

  // The owner sees "Ben wants to help". Nothing is admitted yet.
  await waitFor('the owner sees the request', async () => (await O.call('help:list', {}))[0]?.state === 'waiting')
  const waiting = (await O.call('help:list', {}))[0]
  assert.equal(waiting.name, 'Ben')
  assert.equal(waiting.label, 'Ben')
  assert.equal(waiting.link, null, 'a used invite no longer shows its link')
  const hb = H.engine.bases.get(groupId)
  const ob = O.engine.bases.get(groupId)
  assert.equal(hb.writable, false, 'a waiting helper is not a writer')
  const hk = b4a.toString(H.engine.identity.publicKey, 'hex')
  assert.equal((await O.call('raw:get', { groupId, key: 'member:' + hk })), null, 'no member row before approval')
  assert.deepEqual((await H.call('help:mine', {})).map((x) => x.state), ['waiting'])
  // The helper phone has no profile of its own and nothing to open yet.
  const hst = await H.call('care:status', {})
  assert.equal(hst.hasProfile, false)
  assert.equal(hst.helping, 1)
  assert.equal(hst.active, null)
  // Its writes cannot even be appended.
  const tried = await H.call('raw:put', { groupId, key: 'log:' + DATE + ':' + itemId + ':0800', value: { status: 'done', at: 1, by: hk } })
  assert.equal(tried.appended, false)

  // Someone else with the same link is refused: it is single use.
  await X.call('init', {})
  await X.call('device:provisionMnemonic', { mnemonic: null })
  await X.call('help:join', { link: inv.link, displayName: 'Mallory' })
  await Promise.all([O.engine.swarm.flush(), X.engine.swarm.flush()])
  await waitFor('the second person is told the link was used', async () => (await X.call('help:mine', {}))[0]?.state === 'used')
  assert.equal((await O.call('help:list', {}))[0].name, 'Ben', 'still bound to Ben')

  // An expired link: the joining phone refuses it, and an owner refuses a
  // request for an invite that ran out before anyone asked.
  await X.call('help:leave', { groupId })
  const old = encodeHelpLink({ ...parsed, ts: Date.now() - 25 * 60 * 60 * 1000 })
  await assert.rejects(X.call('help:join', { link: old, displayName: 'Mallory' }), /more than a day old/)
  const late = await O.call('help:create', { label: 'Late' })
  const lateRow = deviceLink.MIRROR_PREFIX + 'helper:' + (await O.call('care:status', {})).profileId + ':' + parseHelpLink(late.link).inv
  const cur = (await O.engine.localDb.get(lateRow)).value
  await O.engine.localDb.put(lateRow, { ...cur, expiresAt: Date.now() - 1 }) // as if 24 hours had passed
  await X.call('help:join', { link: late.link, displayName: 'Mallory' })
  await waitFor('the late request is refused', async () => (await X.call('help:mine', {}))[0]?.state === 'expired')
  assert.deepEqual((await O.call('help:list', {})).map((x) => x.state), ['waiting', 'expired'])
  // Open again until Ben is removed: a link that ran out moves the log on the next tick
  // (test/linksEnd.multiPeer.test.js), and this test looks at the old base.
  await X.call('help:leave', { groupId })
  await O.engine.localDb.put(lateRow, cur)

  // Approve: the helper becomes a writer, but not an indexer.
  await O.call('help:approve', { inv: waiting.inv })
  await waitFor('the helper becomes a writer', () => hb.writable === true)
  await waitFor('the helper sees it is helping', async () => (await H.call('help:mine', {}))[0]?.state === 'helping')
  for (const b of [ob, hb]) {
    await b.update()
    assert.equal(b.system.indexers.length, 1, 'one indexer: the owner device')
    assert.equal(b4a.toString(b.system.indexers[0].key, 'hex'), b4a.toString(ob.local.key, 'hex'))
  }
  const member = await O.call('raw:get', { groupId, key: 'member:' + hk })
  assert.equal(member.role, 'helper')
  assert.equal(member.displayName, 'Ben')
  assert.equal(member.writerKey, b4a.toString(hb.local.key, 'hex'))
  assert.deepEqual((await O.call('help:list', {})).map((x) => x.state), ['helping', 'open'])

  // The person Ben helps is a profile on his phone, and it is the one shown.
  const st = await H.call('care:status', {})
  assert.deepEqual(st.profiles.map((p) => [p.own, p.name]), [[false, 'Rose']])
  assert.equal(st.active.name, 'Rose')
  assert.equal(st.active.remind, false, 'helper reminders are off by default')
  assert.deepEqual((await H.call('plan:get', { from: DATE })).items, [], 'so nothing rings on his phone')
  await H.call('remind:set', { id: groupId, on: true })
  const plan = await H.call('plan:get', { from: DATE })
  assert.deepEqual(plan.items.map((i) => [i.name, i.care]), [['Heart pill', groupId]])
  assert.equal(plan.people[groupId].helped, true)

  // Ben marks the pill taken (as a notification tap would: no profile given).
  const today = await H.call('today:get', { date: DATE })
  assert.equal(today[0].name, 'Heart pill')
  await H.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done' })
  await waitFor('the owner sees the pill taken', async () => (await O.call('today:get', { date: DATE }))[0]?.status === 'done')
  const log = await O.call('raw:get', { groupId, key: 'log:' + DATE + ':' + itemId + ':0800' })
  assert.equal(log.by, hk)
  // He can edit the plan, too.
  await H.call('item:update', { itemId, name: 'Heart pill (small)' })
  await waitFor('the owner sees the edit', async () => (await O.call('item:list', {}))[0]?.name === 'Heart pill (small)')

  // He still cannot change the profile, promote himself or change his writer key.
  await H.call('raw:put', { groupId, key: 'profile', value: { kind: 'self', name: 'Not Rose', createdAt: 1 } })
  await H.call('raw:put', { groupId, key: 'member:' + hk, value: { ...strip(member), role: 'owner' } })
  await H.call('raw:put', { groupId, key: 'member:' + hk, value: { ...strip(member), writerKey: 'f'.repeat(64) } })
  // A row of his after those: once the owner has it, it has applied them too.
  await H.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'skipped' })
  await waitFor('the owner has applied his rows', async () => (await O.call('today:get', { date: DATE }))[0]?.status === 'skipped')
  for (const peer of [O, H]) {
    assert.equal((await peer.call('raw:get', { groupId, key: 'profile' })).name, 'Rose')
    const m = await peer.call('raw:get', { groupId, key: 'member:' + hk })
    assert.equal(m.role, 'helper')
    assert.equal(m.writerKey, member.writerKey)
  }

  // Stop helping: he is no longer a writer and the app stops showing Rose. The
  // profile moves to a fresh care base (nobody else helps, so the old one is
  // dropped at once); the invite that ran out stays in the list.
  await O.engine.localDb.put(lateRow, { ...cur, expiresAt: Date.now() - 1 })
  const res = await O.call('help:remove', { inv: waiting.inv })
  assert.ok(res.movedTo && res.movedTo !== groupId)
  await waitFor('the helper sees he was removed', async () => (await H.call('help:mine', {}))[0]?.state === 'removed')
  assert.deepEqual((await O.call('help:list', {})).map((x) => x.state), ['expired'])
  await waitFor('his writer is revoked', () => hb.writable === false)
  assert.deepEqual((await H.call('care:status', {})).profiles, [])
  assert.equal(O.engine.bases.get(groupId), undefined, 'the owner dropped the old base')
  // A row he signs now (appended by hand, as an old copy of the app could)
  // reaches nothing: he is not a writer on the old base and never saw the new one.
  const key = 'log:' + DATE + ':' + itemId + ':2000'
  await H.call('raw:put', { groupId, key, value: { status: 'done', at: 2, by: hk } })
  await O.call('log:mark', { date: DATE, itemId, slot: 'x', status: 'done' })
  assert.equal(await O.call('raw:get', { groupId: res.movedTo, key }), null)
  assert.equal(H.engine.bases.get(res.movedTo), undefined)
  // Rose's log came along.
  // Find the 8:00 pill by its slot: the 'x' row above sorts by the clock time
  // the test runs at, so before 8:00 it comes first.
  const pill = (await O.call('today:get', { date: DATE })).find((o) => o.slot === '0800')
  assert.equal(pill.name, 'Heart pill (small)')
  assert.equal(pill.status, 'skipped')
})

function strip (row) { const { sig, signer, updatedAt, v, ...keep } = row; return keep }
