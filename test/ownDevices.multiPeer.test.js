// Linking the person's own second phone (sharing slice step 6), on real peers
// on a local DHT testnet: A has the profile, B is a fresh phone that links
// with A's pair link, V can see Rose's day and H helps her.
//   - B gets the same profile, plan, log, voice, shares and helpers, no setup
//   - B writes a log row A sees and indexes the care base
//   - B is in share:meta.owners and keeps V's day current
//   - H keeps helping, and B sees what H marks
//   - after A stops H helping (the move), A and B both end up on the new base
//   - A removes B: B can no longer write
// Each phone runs its own copy of PearCare's modules.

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
const { encodePairLink, parsePairLink } = require('../src/pairLink')

const dirs = []
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-dev-')); dirs.push(d); return d }

// Every PearCare module keeps its own state, so each phone gets a fresh copy of all of them.
const SRC = path.join(__dirname, '..', 'src') + path.sep
function clearSrc () { for (const k of Object.keys(require.cache)) if (k.startsWith(SRC)) delete require.cache[k] }
function freshPhone () {
  clearSrc()
  const out = { methods: require('../src/careMethods'), deviceLink: require('../src/deviceLink') }
  clearSrc()
  return out
}

const rawMethods = {
  'raw:put': async ({ groupId, key, value }, ctx) => {
    const signer = b4a.toString(ctx.identity.publicKey, 'hex')
    const row = signValue({ ...value, v: 1, signer, updatedAt: Date.now() }, ctx.identity.secretKey)
    try { await ctx.append(groupId, { type: 'put', key, value: row }); return { appended: true } } catch (e) { return { appended: false, error: e.message } }
  },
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

const DATE = '20261129'
const hex = (k) => b4a.toString(k, 'hex')

test('pair links: grammar, both schemes, bad and old links', () => {
  const f = { topic: 'a'.repeat(64), handshake: 'b'.repeat(64), identity: 'c'.repeat(64), expiresMs: 1700000000000 }
  const link = encodePairLink(f)
  assert.equal(link, 'pearcare://pair?topic=' + f.topic + '&handshake=' + f.handshake + '&identity=' + f.identity + '&expires=1700000000000')
  assert.deepEqual(parsePairLink(link), f)
  assert.deepEqual(parsePairLink(link.replace('pearcare://pair', 'pear://pearcare/pair')), f)
  assert.throws(() => parsePairLink('https://peerloomllc.com/care/see#base=1'))
  assert.throws(() => parsePairLink(link.replace('topic=' + f.topic, 'topic=zz')))
  assert.throws(() => parsePairLink(link.replace('&expires=1700000000000', '')))
  assert.throws(() => encodePairLink({ ...f, identity: 'x' }))
})

test('a second own phone links, sees everything, writes, indexes, keeps a viewer current, follows a move and can be removed', async (t) => {
  const phones = { A: freshPhone(), B: freshPhone(), V: freshPhone(), H: freshPhone() }
  const testnet = await createTestnet(3)
  const mkSwarm = ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: testnet.bootstrap })
  const P = {}
  for (const k of Object.keys(phones)) P[k] = makeEngine(tmpDir(), mkSwarm, phones[k].methods)
  const { A, B, V, H } = P
  t.after(async () => {
    for (const k of Object.keys(phones)) {
      try { const d = await phones[k].deviceLink.getDeviceLink(P[k].engine); await d.stop() } catch {}
      phones[k].deviceLink._resetForTest()
    }
    for (const k of Object.keys(P)) { try { await P[k].engine.close() } catch {} }
    try { await testnet.destroy() } catch {}
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })
  for (const p of [A, B, V, H]) {
    await p.call('init', {})
    await p.call('device:provisionMnemonic', { mnemonic: null })
  }
  const pk = (p) => hex(p.engine.identity.publicKey)

  // A: Rose's profile, two pill times, one marked, a voice, a viewer and a helper.
  await A.call('profile:create', { kind: 'self', name: 'Rose' })
  const { itemId } = await A.call('item:add', { type: 'pill', name: 'Heart pill', schedule: { times: ['08:00', '20:00'] } })
  await A.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done', at: 1234 })
  await A.call('pref:set', { voice: 'nagging' })
  const share = await A.call('share:create', { scope: 'pills', label: 'Anna', date: DATE })
  await V.call('follow:join', { link: share.link, displayName: 'Anna' })
  const inv = await A.call('help:create', { label: 'Ben' })
  await H.call('help:join', { link: inv.link, displayName: 'Ben' })
  await waitFor('the owner sees the helper waiting', async () => (await A.call('help:list', {}))[0]?.state === 'waiting')
  await A.call('help:approve', { inv: (await A.call('help:list', {}))[0].inv })
  await waitFor('the helper is helping', async () => (await H.call('help:mine', {}))[0]?.state === 'helping')
  const st0 = await A.call('care:status', {})
  const oldGroup = (await A.engine.localDb.get('personal:profile:' + st0.profileId)).value.groupId

  // A phone with its own profile cannot be linked, and an old code is refused.
  const pairing = await A.call('device:startPairing', {})
  assert.ok(pairing.url.startsWith('pearcare://pair?topic='))
  assert.ok(pairing.expiresAt <= Date.now() + 10 * 60 * 1000 + 1000, 'ten minutes at most')
  await assert.rejects(A.call('device:consumePairLink', { url: pairing.url }), /already has its own PearCare/)
  const old = encodePairLink({ ...parsePairLink(pairing.url), expiresMs: Date.now() - 1 })
  await assert.rejects(B.call('device:consumePairLink', { url: old }), /run out/)

  // B links with the QR's link.
  assert.equal((await B.call('care:status', {})).hasProfile, false)
  await B.call('device:consumePairLink', { url: pairing.url })
  const dlA = await phones.A.deviceLink.getDeviceLink(A.engine)
  const dlB = await phones.B.deviceLink.getDeviceLink(B.engine)
  assert.equal(dlB.identityPublicKeyHex, dlA.identityPublicKeyHex, 'the same person')

  // The same profile, Today, voice, shares and helpers, without setup.
  await waitFor('B shows Rose', async () => { const s = await B.call('care:status', {}); return s.hasProfile && s.ready && s.name === 'Rose' })
  const sb = await B.call('care:status', {})
  assert.equal(sb.profileId, st0.profileId)
  assert.equal(sb.pref.voice, 'nagging')
  assert.equal(sb.active.remind, true, 'an own device rings by default')
  await waitFor('B has the log', async () => (await B.call('today:get', { date: DATE }))[0]?.status === 'done')
  assert.deepEqual((await B.call('item:list', {})).map((i) => i.name), ['Heart pill'])
  assert.deepEqual((await B.call('plan:get', { from: DATE })).items.map((i) => i.name), ['Heart pill'], 'so it rings on B too')
  assert.deepEqual((await B.call('share:list', {})).map((s) => s.label), ['Anna'])
  assert.deepEqual((await B.call('help:list', {})).map((h) => [h.label, h.state]), [['Ben', 'helping']])

  // A admits B on the care base as an owner that indexes.
  const cbA = A.engine.bases.get(oldGroup)
  await waitFor('B can write the care base', () => B.engine.bases.get(oldGroup)?.writable === true)
  const cbB = B.engine.bases.get(oldGroup)
  const memberB = await A.call('raw:get', { groupId: oldGroup, key: 'member:' + pk(B) })
  assert.equal(memberB.role, 'owner')
  assert.equal(memberB.writerKey, hex(cbB.local.key))
  for (const b of [cbA, cbB]) {
    await waitFor('both see two indexers', async () => { await b.update(); return b.system.indexers.length === 2 })
    const keys = b.system.indexers.map((i) => hex(i.key)).sort()
    assert.deepEqual(keys, [hex(cbA.local.key), hex(cbB.local.key)].sort())
  }
  // The device list on both.
  await waitFor('A lists B', async () => (await A.call('device:list', {})).some((d) => d.pubkey === pk(B) && !d.self))
  assert.deepEqual((await B.call('device:list', {})).filter((d) => d.self).map((d) => d.pubkey), [pk(B)])

  // B is an owner of the view base: in share:meta.owners and a writer there.
  const vbV = V.engine.bases.get(share.shareId)
  await waitFor('the viewer sees B listed as an owner', async () => { await vbV.update(); return (await vbV.view.get('share:meta'))?.value?.owners?.includes(pk(B)) })
  await waitFor('B can write the view base', () => B.engine.bases.get(share.shareId)?.writable === true)
  await waitFor('B sees itself listed too', async () => (await B.call('raw:get', { groupId: share.shareId, key: 'share:meta' }))?.owners?.includes(pk(B)))

  // B marks the evening pill: A sees it, and B itself brings V's day up to date.
  await B.call('log:mark', { date: DATE, itemId, slot: '2000', status: 'done' })
  await waitFor('A sees what B marked', async () => (await A.call('today:get', { date: DATE })).find((o) => o.slot === '2000')?.status === 'done')
  assert.equal((await A.call('raw:get', { groupId: oldGroup, key: 'log:' + DATE + ':' + itemId + ':2000' })).by, pk(B))
  const vday = async () => (await V.call('follow:list', { date: DATE }))[0]?.today?.find((e) => e.slot === '2000')
  await waitFor('the viewer sees the evening pill', async () => (await vday())?.status === 'done')
  assert.equal((await vbV.view.get('day:' + DATE)).value.signer, pk(B), 'written by B')

  // The helper keeps working, and B sees it.
  await H.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'skipped' })
  await waitFor('B sees what the helper marked', async () => (await B.call('today:get', { date: DATE })).find((o) => o.slot === '0800')?.status === 'skipped')

  // A stops Ben helping: the move. B follows through the personal profile row.
  const moved = await A.call('help:remove', { inv: (await A.call('help:list', {}))[0].inv })
  const newGroup = moved.movedTo
  assert.ok(newGroup && newGroup !== oldGroup)
  await waitFor('B can write the new base', () => B.engine.bases.get(newGroup)?.writable === true)
  await waitFor('B dropped the old base', () => B.engine.bases.get(oldGroup) === undefined)
  await waitFor('A dropped the old base', () => A.engine.bases.get(oldGroup) === undefined)
  const nbB = B.engine.bases.get(newGroup)
  assert.equal((await A.call('raw:get', { groupId: newGroup, key: 'member:' + pk(B) })).writerKey, hex(nbB.local.key))
  const today = await B.call('today:get', { date: DATE })
  assert.deepEqual(today.map((o) => [o.slot, o.status]), [['0800', 'skipped'], ['2000', 'done']])
  await B.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done' })
  await waitFor('A sees B on the new base', async () => (await A.call('today:get', { date: DATE })).find((o) => o.slot === '0800')?.status === 'done')
  assert.equal(H.engine.bases.get(newGroup), undefined, 'the removed helper never sees the new base')

  // A removes B. B can no longer write: its writer is revoked and its rows are ignored.
  const res = await A.call('device:remove', { pubkey: pk(B) })
  assert.equal(res.care, true)
  assert.ok(res.views >= 1)
  await waitFor('B is no longer a writer', () => nbB.writable === false)
  // With B gone the personal base moves and the care base moves after it (to
  // a base B never joins). On a busy machine A may already have closed
  // newGroup by now; then the move is what keeps B out.
  if (A.engine.bases.get(newGroup)) {
    const m = await A.call('raw:get', { groupId: newGroup, key: 'member:' + pk(B) })
    assert.ok(m === null ? res.careMoved : m.removed === true, 'B is removed on the care base or the base moved away')
  } else assert.equal(res.careMoved, true, 'the care base moved away from B')
  const key = 'log:' + DATE + ':' + itemId + ':x'
  await B.call('raw:put', { groupId: newGroup, key, value: { status: 'done', at: 5, by: pk(B) } })
  await A.call('log:mark', { date: DATE, itemId, slot: '2000', status: 'skipped' })
  assert.equal(await A.call('raw:get', { groupId: newGroup, key }), null)
  assert.ok(!(await A.call('device:list', {})).some((d) => d.pubkey === pk(B)), 'gone from the list')
  await waitFor('the viewer no longer lists B as an owner', async () => { await vbV.update(); return !(await vbV.view.get('share:meta')).value.owners.includes(pk(B)) })
  await assert.rejects(A.call('device:remove', { pubkey: pk(A) }), /phone you are holding/)
})

// Device check of PR #29: the owner had moved the profile twice (two helpers
// removed) before linking, and the new phone opened the first, abandoned care
// base. It must open the current one and be admitted there.
test('a phone linked after two moves opens the current care base and is admitted there', async (t) => {
  const phones = { A: freshPhone(), B: freshPhone(), H: freshPhone(), J: freshPhone() }
  const testnet = await createTestnet(3)
  const mkSwarm = ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: testnet.bootstrap })
  const P = {}
  for (const k of Object.keys(phones)) P[k] = makeEngine(tmpDir(), mkSwarm, phones[k].methods)
  const { A, B, H, J } = P
  t.after(async () => {
    for (const k of Object.keys(phones)) {
      try { const d = await phones[k].deviceLink.getDeviceLink(P[k].engine); await d.stop() } catch {}
      phones[k].deviceLink._resetForTest()
    }
    for (const k of Object.keys(P)) { try { await P[k].engine.close() } catch {} }
    try { await testnet.destroy() } catch {}
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })
  for (const p of [A, B, H, J]) {
    await p.call('init', {})
    await p.call('device:provisionMnemonic', { mnemonic: null })
  }
  const pk = (p) => hex(p.engine.identity.publicKey)

  await A.call('profile:create', { kind: 'self', name: 'Rose' })
  const { itemId } = await A.call('item:add', { type: 'pill', name: 'Heart pill', schedule: { times: ['08:00', '15:00'] } })
  await A.call('care:status', {})
  const { profileId } = await A.call('care:status', {})
  const groupOf = async () => (await A.engine.localDb.get('personal:profile:' + profileId)).value.groupId
  const first = await groupOf()
  const groups = [first]
  // As on the TCL: the profile rows the moves wrote never reach the personal
  // base (they are only in this phone's local copy, even when pairing puts the
  // local rows there again), so the personal base still names the first care
  // base. The pair handshake's own copy of the current row has to carry it.
  const dlA = await phones.A.deviceLink.getDeviceLink(A.engine)
  const putRecord = dlA.putRecord
  dlA.putRecord = async (type, ...rest) => (type === 'profile' ? false : putRecord(type, ...rest))
  // Two helpers, each approved and then removed: two moves.
  for (const [helper, name] of [[H, 'Ben'], [J, 'Jo']]) {
    const inv = await A.call('help:create', { label: name })
    await helper.call('help:join', { link: inv.link, displayName: name })
    await waitFor('the owner sees ' + name + ' waiting', async () => (await A.call('help:list', {})).some((x) => x.state === 'waiting'))
    const w = (await A.call('help:list', {})).find((x) => x.state === 'waiting')
    await A.call('help:approve', { inv: w.inv })
    await waitFor(name + ' is helping', async () => (await helper.call('help:mine', {})).some((x) => x.state === 'helping'))
    const res = await A.call('help:remove', { inv: w.inv })
    groups.push(res.movedTo)
  }
  const current = await groupOf()
  assert.equal(current, groups[2])
  // A row written only on the current base.
  await A.call('log:mark', { date: DATE, itemId, slot: '1500', status: 'done' })

  const pairing = await A.call('device:startPairing', {})
  await B.call('device:consumePairLink', { url: pairing.url })
  await waitFor('B can write the current care base', () => B.engine.bases.get(current)?.writable === true)
  await waitFor('B sees the row written after the moves', async () => (await B.call('today:get', { date: DATE })).find((o) => o.slot === '1500')?.status === 'done')
  for (const g of groups.slice(0, 2)) assert.equal(B.engine.bases.get(g), undefined, 'B never opens a care base the profile moved away from')
  // From here the personal base may carry rows again.
  dlA.putRecord = putRecord
  const cbA = A.engine.bases.get(current)
  const cbB = B.engine.bases.get(current)
  for (const b of [cbA, cbB]) {
    await waitFor('two indexers on the current base', async () => { await b.update(); return b.system.indexers.length === 2 })
    assert.deepEqual(b.system.indexers.map((i) => hex(i.key)).sort(), [hex(cbA.local.key), hex(cbB.local.key)].sort())
  }
  assert.equal((await A.call('raw:get', { groupId: current, key: 'member:' + pk(B) })).role, 'owner')
  await B.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done' })
  await waitFor('A sees what B marked', async () => (await A.call('today:get', { date: DATE })).find((o) => o.slot === '0800')?.status === 'done')
})

// Found on the TCL (2026-11-29): its personal base held the profile rows of
// two moves, yet the phone linked next only had the first one. Autobase
// fast-forwards a device that is 16 or more entries behind straight to the
// signed checkpoint without running apply for what it skips, and device-link
// puts personal rows into the local copy only from apply. So a phone linking to
// a personal base with a long history missed every row written before it
// joined. Here A changes the voice 80 times (a long log, like a phone used for
// a day) and removes a helper, then B links. Pairing carries only the profile
// and view rows, so the voice and the helper row have to come through the
// personal base. Device-link 0.2.0 opens personal bases with fast-forward off,
// so B must not fast-forward. Run with PearCare's own republishAfterLink on and
// off: off shows the library fix alone is enough.
test('a phone linked to a long personal base gets the newest of every personal row', async (t) => {
  await longPersonalBase(t, { afterLink: true })
})

// Also: a device that missed rows (an old phone that fast-forwarded before
// 0.2.0, here rows deleted from B's mirror) gets them back when the other
// device runs republishRecordsOnce.
test('without republishAfterLink, device-link alone gets a linked phone every row, and republishRecordsOnce repairs one that missed some', async (t) => {
  await longPersonalBase(t, { afterLink: false, repair: true })
})

async function longPersonalBase (t, { afterLink, repair = false }) {
  const phones = { A: freshPhone(), B: freshPhone(), H: freshPhone() }
  for (const k of Object.keys(phones)) phones[k].deviceLink._setRepublishAfterLinkForTest(afterLink)
  const testnet = await createTestnet(3)
  const mkSwarm = ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: testnet.bootstrap })
  const P = {}
  for (const k of Object.keys(phones)) P[k] = makeEngine(tmpDir(), mkSwarm, phones[k].methods)
  const { A, B, H } = P
  // Notes every fast-forward, so the test shows it covers one.
  const Autobase = require('autobase')
  const ff = Autobase.prototype._applyFastForward
  const forwarded = new Set()
  Autobase.prototype._applyFastForward = function (...args) { if (this.key) forwarded.add(hex(this.key)); return ff.apply(this, args) }
  t.after(async () => {
    Autobase.prototype._applyFastForward = ff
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
  await A.call('profile:create', { kind: 'self', name: 'Rose' })
  const { profileId } = await A.call('care:status', {})
  for (let i = 0; i < 80; i++) await A.call('pref:set', { voice: i % 2 ? 'nagging' : 'plain' })
  await A.call('pref:set', { voice: 'snarky' })
  // A helper who is approved and then removed (a move).
  const inv = await A.call('help:create', { label: 'Ben' })
  await H.call('help:join', { link: inv.link, displayName: 'Ben' })
  await waitFor('the owner sees Ben waiting', async () => (await A.call('help:list', {})).some((x) => x.state === 'waiting'))
  const w = (await A.call('help:list', {})).find((x) => x.state === 'waiting')
  await A.call('help:approve', { inv: w.inv })
  await waitFor('Ben is helping', async () => (await H.call('help:mine', {})).some((x) => x.state === 'helping'))
  await A.call('help:remove', { inv: w.inv })
  const benState = async (p) => (await p.engine.localDb.get('personal:helper:' + profileId + ':' + w.inv).catch(() => null))?.value?.state
  assert.equal(await benState(A), 'removed')

  const pairing = await A.call('device:startPairing', {})
  await B.call('device:consumePairLink', { url: pairing.url })
  await waitFor('B shows Rose', async () => { const s = await B.call('care:status', {}); return s.hasProfile && s.ready })
  await waitFor('B has the newest voice', async () => (await B.call('care:status', {})).pref?.voice === 'snarky', 30000)
  await waitFor('B knows Ben was removed', async () => (await benState(B)) === 'removed', 30000)
  const dlB = await phones.B.deviceLink.getDeviceLink(B.engine)
  assert.ok(!forwarded.has(hex(dlB.personalBase.key)), 'B did not fast-forward the personal base')
  if (!repair) return

  // B loses the voice and the helper row. A's start already ran the one-time
  // republish, so clear its mark and run it again the way a fresh start would.
  const dlA = await phones.A.deviceLink.getDeviceLink(A.engine)
  assert.equal(hex(dlA.personalBase.key), hex(dlB.personalBase.key))
  const mark = 'personalMeta:recordsRepublished:' + hex(dlA.personalBase.key)
  assert.ok((await A.engine.localDb.get(mark).catch(() => null))?.value, 'A ran the republish at start')
  await B.engine.localDb.del('personal:pref:' + profileId)
  await B.engine.localDb.del('personal:helper:' + profileId + ':' + w.inv)
  assert.equal(await benState(B), undefined)
  await A.engine.localDb.del(mark)
  const out = await phones.A.deviceLink.republishRecordsOnce(A.engine, dlA)
  assert.equal(out.ok, true)
  assert.ok(out.republished >= 3, 'A put its rows in again: ' + out.republished)
  await waitFor('B has the voice again', async () => (await B.call('care:status', {})).pref?.voice === 'snarky', 30000)
  await waitFor('B has the helper row again', async () => (await benState(B)) === 'removed', 30000)
  const again = await phones.A.deviceLink.republishRecordsOnce(A.engine, dlA)
  assert.equal(again.already, true)
}

// proposals/2026-11-29-removed-device-stops-reading.md: with three own devices,
// removing one moves the other two to a fresh personal base and then a fresh care
// base, and the removed one gets neither.
test('removing one of three own devices: the others move, the removed one reads nothing new', async (t) => {
  const phones = { A: freshPhone(), B: freshPhone(), C: freshPhone() }
  const testnet = await createTestnet(3)
  const mkSwarm = ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: testnet.bootstrap })
  const P = {}
  for (const k of Object.keys(phones)) P[k] = makeEngine(tmpDir(), mkSwarm, phones[k].methods)
  const { A, B, C } = P
  t.after(async () => {
    for (const k of Object.keys(phones)) {
      try { const d = await phones[k].deviceLink.getDeviceLink(P[k].engine); await d.stop() } catch {}
      phones[k].deviceLink._resetForTest()
    }
    for (const k of Object.keys(P)) { try { await P[k].engine.close() } catch {} }
    try { await testnet.destroy() } catch {}
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })
  for (const p of [A, B, C]) {
    await p.call('init', {})
    await p.call('device:provisionMnemonic', { mnemonic: null })
  }
  const pk = (p) => hex(p.engine.identity.publicKey)

  await A.call('profile:create', { kind: 'self', name: 'Rose' })
  const { itemId } = await A.call('item:add', { type: 'pill', name: 'Heart pill', schedule: { times: ['08:00', '20:00'] } })
  const profileId = (await A.call('care:status', {})).profileId
  const groupOf = async (p) => (await p.engine.localDb.get('personal:profile:' + profileId))?.value?.groupId
  const oldGroup = await groupOf(A)

  for (const p of [B, C]) {
    const pairing = await A.call('device:startPairing', {})
    await p.call('device:consumePairLink', { url: pairing.url })
    await waitFor('linked phone shows Rose', async () => { const s = await p.call('care:status', {}); return s.hasProfile && s.ready })
    await waitFor('linked phone writes the care base', () => p.engine.bases.get(oldGroup)?.writable === true)
  }
  const dl = async (k) => phones[k].deviceLink.getDeviceLink(P[k].engine)
  const personalKey = async (k) => hex((await dl(k)).personalBase.key)
  await waitFor('A lists both phones', async () => (await A.call('device:list', {})).filter((d) => !d.self).length === 2)
  await waitFor('A has both phones on the roster', async () => {
    const rows = await (await dl('A')).listLinkedDevices()
    return rows.some((r) => r.appPubkey === pk(B)) && rows.some((r) => r.appPubkey === pk(C))
  })
  const oldPersonal = await personalKey('A')

  const res = await A.call('device:remove', { pubkey: pk(C) })
  assert.equal(res.personal, true, 'C revoked on the personal base: ' + JSON.stringify(res))
  assert.equal(res.personalMoved, true, 'the personal base moved: ' + JSON.stringify(res))
  assert.equal(res.careMoved, true, 'the care base moved: ' + JSON.stringify(res))
  const newPersonal = await personalKey('A')
  assert.notEqual(newPersonal, oldPersonal)
  const newGroup = await groupOf(A)
  assert.ok(newGroup && newGroup !== oldGroup, 'A uses a new care base')

  // B follows both moves and can write the new care base.
  await waitFor('B on the new personal base', async () => (await personalKey('B')) === newPersonal)
  try {
    await waitFor('B points at the new care base', async () => (await groupOf(B)) === newGroup, 30000)
  } catch (e) {
    const dB = await dl('B')
    const dA = await dl('A')
    const info = {
      bGroup: await groupOf(B), oldGroup, newGroup,
      bWritable: dB.personalBase.writable, bLen: dB.personalBase.length, bViewLen: dB.personalBase.view.core.length,
      aLen: dA.personalBase.length, aLocal: dA.personalBase.local.length,
      bIndexers: dB.personalBase.system.indexers.length,
      bConns: B.engine.swarm.connections.size, aConns: A.engine.swarm.connections.size,
    }
    const profileOps = []
    for (let i = 0; i < dA.personalBase.local.length; i++) {
      const blk = await dA.personalBase.local.get(i, { wait: false }).catch(() => null)
      const v = blk && blk.node && blk.node.value
      if (!v) continue
      try { const op = JSON.parse(b4a.toString(v)); if (op && op.key && String(op.key).startsWith('profile:')) profileOps.push([i, op.value && op.value.groupId && op.value.groupId.slice(0, 6), op.value && op.value.updatedAt]) } catch {}
    }
    info.aProfileOps = profileOps
    info.aMirror = ((await A.engine.localDb.get('personal:profile:' + profileId))?.value || {}).updatedAt
    info.bMirror = ((await B.engine.localDb.get('personal:profile:' + profileId))?.value || {}).updatedAt
    throw new Error(e.message + ' ' + JSON.stringify(info))
  }
  await waitFor('B can write the new care base', () => B.engine.bases.get(newGroup)?.writable === true)
  await B.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done' })
  await waitFor('A sees what B marked', async () => (await A.call('today:get', { date: DATE })).find((o) => o.slot === '0800')?.status === 'done')

  // C stays on the old personal base and never learns the new care base.
  assert.equal(await personalKey('C'), oldPersonal, 'C is still on the old personal base')
  await A.call('log:mark', { date: DATE, itemId, slot: '2000', status: 'done' })
  await new Promise((r) => setTimeout(r, 4000))
  assert.notEqual(await groupOf(C), newGroup, 'C never sees the new profile row')
  assert.equal(C.engine.bases.get(newGroup), undefined, 'C never opens the new care base')

  // B has moved, so A deletes its old personal base (C never counted).
  const dA = await dl('A')
  await waitFor('A may delete the old personal base', async () => (await dA.moveStatus()).canDeleteLegacy === true)
  const cleaned = await phones.A.deviceLink.cleanupOldPersonal(A.engine, dA)
  assert.equal(cleaned.decision, 'delete')
  assert.equal(cleaned.deleted, true)
  assert.equal((await dA.moveStatus()).legacyPresent, false)
})
