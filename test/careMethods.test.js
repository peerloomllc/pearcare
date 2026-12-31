// Methods round trip through a real @peerloom/core engine (Corestore on a temp
// dir, a do-nothing swarm), the way the worklet runs them.

const test = require('node:test')
const assert = require('node:assert/strict')
const EventEmitter = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Corestore = require('corestore')
const { createGroupEngine } = require('@peerloom/core/engine')
const { applyCareOp } = require('../src/careWire')
const careMethods = require('../src/careMethods')
const deviceLink = require('../src/deviceLink')
const admission = require('../src/admission')

function fakeSwarm () {
  const ee = new EventEmitter()
  ee.join = () => ({ flushed: async () => {}, destroy: async () => {} })
  ee.leave = async () => {}
  ee.flush = async () => {}
  ee.destroy = async () => {}
  ee.connections = new Set()
  return ee
}

function driver (dir) {
  const responses = []
  const read = new EventEmitter()
  const engine = createGroupEngine({
    appId: 'pearcare',
    corestore: new Corestore(dir),
    createSwarm: fakeSwarm,
    applyOps: applyCareOp,
    methods: careMethods,
    ...admission,
  })
  engine.start({ read, write: (buf) => { for (const l of buf.toString().split('\n')) if (l.trim()) responses.push(JSON.parse(l)) } })
  let nextId = 1
  const call = async (method, args) => {
    const id = nextId++
    read.emit('data', Buffer.from(JSON.stringify({ id, method, args }) + '\n'))
    for (let i = 0; i < 1000; i++) {
      const r = responses.find((x) => x.id === id)
      if (r) { if (r.error) throw new Error(r.error); return r.result }
      await new Promise((res) => setTimeout(res, 10))
    }
    throw new Error('timed out: ' + method)
  }
  // Events the worklet sends out, e.g. the minted recovery phrase.
  const events = (name) => responses.filter((x) => x.event === name).map((x) => x.data)
  return { engine, call, events }
}

// Found in PearPetal 2026-12-04 (PR #195): engine.close() left device-link
// running on the closed store, and a later append to its personal base looped
// in Autobase at 100% CPU. Closing the engine stops device-link first.
test('closing the engine stops device-link first', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-methods-'))
  deviceLink._resetForTest()
  const { engine, call } = driver(dir)
  t.after(() => { deviceLink._resetForTest(); fs.rmSync(dir, { recursive: true, force: true }) })
  await call('init', {})
  await call('device:provisionMnemonic', { mnemonic: null })
  await call('profile:create', { kind: 'self' })
  // The context a method gets (core's methodCtx), with the engine on it.
  const dl = await deviceLink.getDeviceLink({ engine, store: engine.store, swarm: engine.swarm, localDb: engine.localDb, emit: () => {} })
  const base = dl.personalBase
  assert.equal(!!base, true, 'device-link started with a personal base')
  let stopped = 0
  const stop = dl.stop.bind(dl)
  dl.stop = async () => { stopped++; return stop() }
  await engine.close()
  assert.equal(stopped >= 1, true, 'device-link was stopped')
  assert.equal(deviceLink.isDeviceLinkStarted(), false, 'no running device-link is left behind')
  assert.equal(deviceLink.currentDeviceLink() === null, true)
  assert.equal(base.closed, true, 'its personal base was closed')
})

test('one person, one phone: profile, pills, log and today', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-methods-'))
  deviceLink._resetForTest()
  const { engine, call } = driver(dir)
  t.after(async () => {
    try { const dl = await deviceLink.getDeviceLink(engine); await dl.stop() } catch {}
    deviceLink._resetForTest()
    await engine.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  await call('init', {})
  await call('device:provisionMnemonic', { mnemonic: null })
  assert.deepEqual(await call('care:status', {}), { hasProfile: false, following: 0, helping: 0, profiles: [], active: null, me: '' })
  await assert.rejects(call('profile:create', { kind: 'robot' }), /unknown profile kind/)

  const { profileId, created } = await call('profile:create', { kind: 'self' })
  assert.ok(created && profileId)
  assert.equal((await call('profile:create', { kind: 'self' })).created, false)
  await call('profile:update', { name: 'Rose' })

  const st = await call('care:status', {})
  assert.equal(st.hasProfile, true)
  assert.equal(st.kind, 'self')
  assert.equal(st.name, 'Rose')
  assert.equal(st.pref.voice, 'plain')

  await call('pref:set', { voice: 'snarky' })
  assert.equal((await call('pref:get', {})).voice, 'snarky')
  await assert.rejects(call('pref:set', { voice: 'opera' }), /unknown voice/)

  const { itemId } = await call('item:add', { type: 'pill', name: 'Heart pill', detail: 'with food', schedule: { times: ['20:00', '08:00', 'bad'] } })
  const items = await call('item:list', {})
  assert.equal(items.length, 1)
  assert.deepEqual(items[0].schedule.times, ['08:00', '20:00'])

  let today = await call('today:get', { date: '20261128' })
  assert.deepEqual(today.map((o) => [o.slot, o.status]), [['0800', null], ['2000', null]])

  await call('log:mark', { date: '20261128', itemId, slot: '0800', status: 'done' })
  today = await call('today:get', { date: '2026-11-28' })
  assert.equal(today[0].status, 'done')
  // Undo is a tombstone.
  await call('log:mark', { date: '20261128', itemId, slot: '0800', status: null })
  today = await call('today:get', { date: '20261128' })
  assert.equal(today[0].status, null)
  await call('log:mark', { date: '20261128', itemId, slot: '2000', status: 'skipped' })
  // A queued notification tap keeps its own time; a time in the future does not.
  const { key } = await call('log:mark', { date: '20261127', itemId, slot: '0800', status: 'done', at: 1234 })
  const g = engine.bases.values().next().value
  assert.equal((await g.view.get(key)).value.at, 1234)
  await call('log:mark', { date: '20261127', itemId, slot: '0800', status: 'done', at: Date.now() + 3600e3 })
  assert.ok((await g.view.get(key)).value.at <= Date.now())

  const plan = await call('plan:get', { from: '20261128', days: 3 })
  assert.equal(plan.voice, 'snarky')
  assert.equal(plan.name, 'Rose')
  assert.equal(plan.items.length, 1)
  assert.equal(plan.status['log:20261128:' + itemId + ':2000'], 'skipped')

  await call('item:update', { itemId, schedule: { times: ['09:00'] } })
  // The skipped 20:00 stays listed at its old time.
  assert.deepEqual((await call('today:get', { date: '20261128' })).map((o) => [o.slot, o.status]), [['0900', null], ['2000', 'skipped']])
  // A dose taken at a time that then changed counts for the new time.
  await call('log:mark', { date: '20261128', itemId, slot: '0900', status: 'done' })
  await call('item:update', { itemId, schedule: { times: ['10:00'] } })
  assert.deepEqual((await call('today:get', { date: '20261128' })).map((o) => [o.slot, o.status]), [['0900', 'done'], ['2000', 'skipped']])
  assert.equal((await call('plan:get', { from: '20261128', days: 3 })).status['log:20261128:' + itemId + ':1000'], 'done')
  // Only on certain days: a Saturday here. Another change keeps the days.
  await call('item:update', { itemId, schedule: { times: ['10:00'], days: [6, 1, 6] } })
  await call('item:update', { itemId, name: 'Weekly pill' })
  assert.deepEqual((await call('item:list')).find((i) => i.itemId === itemId).schedule, { times: ['10:00'], days: [1, 6] })
  assert.deepEqual(await Promise.all(['20261204', '20261205', '20261206', '20261207'].map(async (date) => (await call('today:get', { date })).length)), [0, 1, 0, 1])
  await call('item:update', { itemId, active: false })
  assert.equal((await call('today:get', { date: '20261128' })).length, 0)
  await call('item:delete', { itemId })
  assert.equal((await call('item:list', {})).length, 0)

  // Movement: the person's own list of prompts, cleaned, and carried onto
  // each occurrence so the reminder can pick from it.
  const mv = await call('item:add', { type: 'move', name: 'Movement', schedule: { times: ['10:00'] }, moves: ['  Walk to the gate ', 'Walk to the gate', '', 'Stand up and do 10 squats'] })
  let move = (await call('item:list', {})).find((i) => i.itemId === mv.itemId)
  assert.deepEqual(move.moves, ['Walk to the gate', 'Stand up and do 10 squats'])
  await call('item:update', { itemId: mv.itemId, schedule: { times: ['11:00'] } })
  move = (await call('item:list', {})).find((i) => i.itemId === mv.itemId)
  assert.deepEqual(move.moves, ['Walk to the gate', 'Stand up and do 10 squats'], 'kept when another field changes')
  assert.deepEqual((await call('today:get', { date: '20261128' })).find((o) => o.itemId === mv.itemId).moves, ['Walk to the gate', 'Stand up and do 10 squats'])
  await call('item:update', { itemId: mv.itemId, moves: [] })
  move = (await call('item:list', {})).find((i) => i.itemId === mv.itemId)
  assert.equal(move.moves, undefined, 'an empty list means the built-in ones')
  // A pill never stores moves.
  const pl = await call('item:add', { type: 'pill', name: 'Vitamin D', schedule: { times: ['09:00'] }, moves: ['x'] })
  assert.equal((await call('item:list', {})).find((i) => i.itemId === pl.itemId).moves, undefined)
})

test('the profile and plan survive a restart', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-restart-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const stop = async (engine) => {
    try { const dl = await deviceLink.getDeviceLink(engine); await dl.stop() } catch {}
    deviceLink._resetForTest()
    await engine.close()
  }

  deviceLink._resetForTest()
  let d = driver(dir)
  await d.call('init', {})
  await d.call('device:provisionMnemonic', { mnemonic: null })
  await d.call('profile:create', { kind: 'self', name: 'Rose' })
  await d.call('pref:set', { voice: 'caring' })
  await d.call('item:add', { name: 'Heart pill', schedule: { times: ['08:00'] } })
  const minted = d.events('deviceLink:mnemonic').map((e) => e.mnemonic)
  assert.equal(minted.length, 1)
  await stop(d.engine)

  d = driver(dir)
  t.after(() => stop(d.engine))
  await d.call('init', {})
  await d.call('device:provisionMnemonic', { mnemonic: minted[0] })
  const st = await d.call('care:status', {})
  assert.equal(st.name, 'Rose')
  assert.equal(st.pref.voice, 'caring')
  assert.equal((await d.call('item:list', {})).length, 1)
})

// Open the engine's localDb after the run and look for anything phrase-shaped.
async function localDbRows (engine) {
  const out = []
  for await (const { key, value } of engine.localDb.createReadStream()) out.push([key, JSON.stringify(value)])
  return out
}

test('the recovery phrase goes to the shell, never into localDb', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-phrase-'))
  deviceLink._resetForTest()
  const { engine, call, events } = driver(dir)
  t.after(async () => {
    try { const dl = await deviceLink.getDeviceLink(engine); await dl.stop() } catch {}
    deviceLink._resetForTest()
    await engine.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await call('init', {})
  await call('device:provisionMnemonic', { mnemonic: null })
  await call('profile:create', { kind: 'self' })
  const [{ mnemonic }] = events('deviceLink:mnemonic')
  assert.equal(mnemonic.split(' ').length >= 12, true)
  for (const [k, v] of await localDbRows(engine)) assert.ok(!v.includes(mnemonic), 'phrase found in localDb row ' + k)
})

test('a phrase left in localDb by an older build moves to the shell and is deleted', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-legacy-'))
  deviceLink._resetForTest()
  const { engine, call, events } = driver(dir)
  t.after(async () => {
    try { const dl = await deviceLink.getDeviceLink(engine); await dl.stop() } catch {}
    deviceLink._resetForTest()
    await engine.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await call('init', {})
  const legacy = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
  await engine.localDb.put('deviceLink:mnemonic', { mnemonic: legacy, createdAt: 1 })
  await call('device:provisionMnemonic', { mnemonic: null })
  await call('care:status', {})
  assert.deepEqual(events('deviceLink:mnemonic').map((e) => e.mnemonic), [legacy])
  assert.equal(await engine.localDb.get('deviceLink:mnemonic'), null)
})

test('unreadable secure storage: setup still works and no new phrase is made', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-unreadable-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const stop = async (engine) => {
    try { const dl = await deviceLink.getDeviceLink(engine); await dl.stop() } catch {}
    deviceLink._resetForTest()
    await engine.close()
  }
  deviceLink._resetForTest()
  let d = driver(dir)
  await d.call('init', {})
  await d.call('device:provisionMnemonic', { mnemonic: null, storeReadable: false })
  await d.call('profile:create', { kind: 'self', name: 'Rose' })
  await d.call('pref:set', { voice: 'nagging' })
  assert.equal((await d.call('care:status', {})).name, 'Rose')
  assert.equal(d.events('deviceLink:mnemonic').length, 0)
  await stop(d.engine)

  // Next boot the keystore works: the rows kept on the phone go into the base.
  d = driver(dir)
  t.after(() => stop(d.engine))
  await d.call('init', {})
  await d.call('device:provisionMnemonic', { mnemonic: null })
  const st = await d.call('care:status', {})
  assert.equal(st.pref.voice, 'nagging')
  assert.equal(d.events('deviceLink:mnemonic').length, 1)
  // republishMirror is what put the rows kept on the phone into the new base.
  const put = []
  await deviceLink.republishMirror(d.engine.localDb, { enable: async () => {}, putRecord: async (type, key) => { put.push(type + ' ' + key.split(':')[0]) } })
  assert.deepEqual(put.sort(), ['pref pref', 'profile profile'])
})

test('on a real care base, an owner admission is honoured and a stranger one is dropped', async (t) => {
  const crypto = require('hypercore-crypto')
  const b4a = require('b4a')
  const { signValue } = require('@peerloom/core/records')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-admit-'))
  deviceLink._resetForTest()
  const { engine, call } = driver(dir)
  t.after(async () => {
    try { const dl = await deviceLink.getDeviceLink(engine); await dl.stop() } catch {}
    deviceLink._resetForTest()
    await engine.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await call('init', {})
  await call('device:provisionMnemonic', { mnemonic: null })
  await call('profile:create', { kind: 'self' })
  const [groupId, base] = engine.bases.entries().next().value
  const stranger = crypto.keyPair()
  const wA = crypto.keyPair().publicKey
  const wB = crypto.keyPair().publicKey
  await base.append(signValue({ type: 'addWriter', pubkey: b4a.toString(wA, 'hex'), by: b4a.toString(stranger.publicKey, 'hex'), groupId }, stranger.secretKey))
  // The pair hello path declines a writer key nobody approved.
  assert.equal(await admission.mintAddWriter(b4a.toString(wB, 'hex'), { base, groupId, identity: engine.identity }), null)
  await base.append(admission.signAddWriter(b4a.toString(wB, 'hex'), { groupId, identity: engine.identity, role: 'helper' }))
  await base.update()
  assert.equal(await base.system.has(wA), false, 'stranger cannot admit')
  assert.equal(await base.system.has(wB), true, 'owner can admit')
  assert.equal(base.system.indexers.length, 1, 'a helper writer does not index')
})

test('one phone, two profiles: own pills plus Mum, each with its own log, shares and helpers', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-two-'))
  deviceLink._resetForTest()
  const { engine, call } = driver(dir)
  t.after(async () => {
    try { const dl = await deviceLink.getDeviceLink(engine); await dl.stop() } catch {}
    deviceLink._resetForTest()
    await engine.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await call('init', {})
  await call('device:provisionMnemonic', { mnemonic: null })
  const me = await call('profile:create', { kind: 'self', name: 'Rose' })
  // Setup stepping back gets the same profile; a second "myself" is refused.
  assert.equal((await call('profile:create', { kind: 'other' })).created, false)
  // Stepping back in setup and picking another answer changes the kind, until
  // the profile has reminders.
  await call('profile:update', { kind: 'other' })
  assert.equal((await call('care:status', {})).kind, 'other')
  await call('profile:update', { kind: 'self' })
  assert.equal((await call('care:status', {})).kind, 'self')
  await assert.rejects(call('profile:update', { kind: 'robot' }), /unknown kind/)
  await assert.rejects(call('profile:create', { kind: 'self', add: true }), /already/)
  const rex = await call('profile:create', { kind: 'pet', add: true })
  assert.equal(rex.created, true)
  await call('profile:archive', { care: rex.profileId })
  const mum = await call('profile:create', { kind: 'other', add: true })
  assert.equal(mum.created, true)
  assert.notEqual(mum.profileId, me.profileId)

  // The new profile is shown at once; top-level fields follow it.
  await call('profile:update', { name: 'Mum', care: mum.profileId })
  let st = await call('care:status', {})
  assert.equal(st.profiles.length, 2)
  assert.deepEqual(st.profiles.map((p) => [p.own, p.kind]), [[true, 'self'], [true, 'other']])
  assert.equal(st.active.id, mum.profileId)
  assert.equal(st.profileId, mum.profileId)
  assert.equal(st.kind, 'other')
  assert.equal(st.name, 'Mum')

  // Items and logs stay in each profile's own care base.
  await call('item:add', { type: 'pill', name: 'Vitamin D', schedule: { times: ['08:00'] }, care: me.profileId })
  await call('item:add', { type: 'pill', name: 'Heart pill', schedule: { times: ['09:00'] }, care: mum.profileId })
  await call('item:add', { type: 'check', name: 'Call Mum', schedule: { times: ['18:00'] }, care: mum.profileId })
  assert.deepEqual((await call('item:list', { care: me.profileId })).map((i) => i.name), ['Vitamin D'])
  await assert.rejects(call('profile:update', { kind: 'other', care: me.profileId }), /already has reminders/)
  assert.deepEqual((await call('item:list', {})).map((i) => i.name).sort(), ['Call Mum', 'Heart pill'])

  // Both ring on this phone, each with its own kind and name.
  const plan = await call('plan:get', { from: '20261201', days: 1 })
  assert.deepEqual(plan.items.map((i) => i.name).sort(), ['Call Mum', 'Heart pill', 'Vitamin D'])
  assert.equal(plan.people[mum.profileId].kind, 'other')
  assert.equal(plan.people[mum.profileId].name, 'Mum')
  assert.equal(plan.people[me.profileId].kind, 'self')
  assert.equal(plan.kind, 'self', 'top-level plan fields stay the first own profile')

  // Voices are per profile.
  await call('pref:set', { voice: 'snarky', care: me.profileId })
  assert.equal((await call('pref:get', { care: me.profileId })).voice, 'snarky')
  assert.notEqual((await call('pref:get', { care: mum.profileId })).voice, 'snarky')

  // A share and a helper invite belong to one profile only.
  const sh = await call('share:create', { scope: 'pills', date: '20261201', care: mum.profileId })
  assert.deepEqual((await call('share:list', { care: mum.profileId })).map((x) => x.shareId), [sh.shareId])
  assert.equal((await call('share:list', { care: me.profileId })).length, 0)
  const inv = await call('help:create', { label: 'Ben', care: mum.profileId })
  assert.deepEqual((await call('help:list', { care: mum.profileId })).map((x) => x.inv), [inv.inv])
  assert.equal((await call('help:list', { care: me.profileId })).length, 0)
  // Without `care`, an invite is found by its id on whichever profile has it.
  await call('help:decline', { inv: inv.inv })
  // Stopping a share finds its profile by the share id.
  await call('share:revoke', { shareId: sh.shareId })
  assert.equal((await call('share:list', { care: mum.profileId }))[0].revoked, true)

  // Stop looking after Mum: gone from the list and from the reminders; "Me"
  // is shown. The last profile cannot go.
  const sh2 = await call('share:create', { scope: 'pills', date: '20261201', care: mum.profileId })
  await call('care:select', { id: mum.profileId })
  await call('profile:archive', { care: mum.profileId })
  st = await call('care:status', {})
  assert.deepEqual(st.profiles.map((p) => p.id), [me.profileId])
  assert.equal(st.active.id, me.profileId)
  assert.deepEqual((await call('plan:get', { from: '20261201', days: 1 })).items.map((i) => i.name), ['Vitamin D'])
  const mumRow = (await engine.localDb.get('personal:profile:' + mum.profileId)).value
  assert.equal(mumRow.archived, true)
  // Closed on this phone too, and not reopened on the next start.
  assert.ok(mumRow.groupId)
  // Booleans only: a failed assert prints its values, and an open base is a
  // huge object graph (printing it ran the machine out of memory once).
  assert.equal(engine.bases.has(mumRow.groupId), false, 'archived care base closed')
  assert.equal((await engine.localDb.get('groups:joined:' + mumRow.groupId)) === null, true, 'not rejoined on start')
  const shares = (await deviceLink.listPersonal(engine.localDb, 'view:' + mum.profileId + ':')).filter((x) => x.shareId === sh2.shareId)
  assert.equal(shares[0].revoked, true)
  await assert.rejects(call('profile:archive', { care: me.profileId }), /only profile/)

  // Switching back to "Me" moves the top-level fields with it.
  await call('care:select', { id: me.profileId })
  st = await call('care:status', {})
  assert.equal(st.profileId, me.profileId)
  assert.equal(st.pref.voice, 'snarky')
})

test('Did it: near a set time marks it, otherwise a noted entry; history and today list them', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-did-'))
  deviceLink._resetForTest()
  const { engine, call } = driver(dir)
  t.after(async () => {
    try { const dl = await deviceLink.getDeviceLink(engine); await dl.stop() } catch {}
    deviceLink._resetForTest()
    await engine.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await call('init', {})
  await call('device:provisionMnemonic', { mnemonic: null })
  await call('profile:create', { kind: 'pet' })
  await call('profile:update', { name: 'Rex' })
  const mia = await call('profile:create', { kind: 'child', add: true })
  await call('profile:update', { name: 'Mia', stage: 'baby', care: mia.profileId })
  let st = await call('care:status', {})
  assert.equal(st.kind, 'child')
  assert.equal(st.stage, 'baby')
  await assert.rejects(call('profile:update', { stage: 'teen', care: mia.profileId }), /unknown stage/)
  await call('care:select', { id: st.profiles[0].id })
  st = await call('care:status', {})
  assert.equal(st.name, 'Rex')
  const D = '20261201'
  const walk = (await call('item:add', { type: 'check', name: 'Walk', schedule: { times: ['16:00'] } })).itemId
  const feed = (await call('item:add', { type: 'check', name: 'Feed', schedule: { times: [] } })).itemId
  assert.deepEqual(await call('log:did', { itemId: walk, date: D, time: '15:40' }), { ok: true, date: D, slot: '1600', adhoc: false })
  assert.deepEqual(await call('log:did', { itemId: feed, date: D, time: '07:15' }), { ok: true, date: D, slot: '0715', adhoc: true })
  assert.deepEqual(await call('log:did', { itemId: feed, date: D, time: '18:02' }), { ok: true, date: D, slot: '1802', adhoc: true })
  const today = await call('today:get', { date: D })
  assert.deepEqual(today.map((o) => [o.name, o.time, o.status, !!o.adhoc]), [
    ['Feed', '07:15', 'done', true], ['Walk', '16:00', 'done', false], ['Feed', '18:02', 'done', true],
  ])
  const hist = await call('item:history', { itemId: feed, date: D })
  assert.deepEqual(hist.map((h) => [h.date, h.slot, h.adhoc]), [[D, '1802', true], [D, '0715', true]])
  // Undo a noted entry the same way as a set one.
  await call('log:mark', { date: D, itemId: feed, slot: '0715', status: null })
  assert.equal((await call('item:history', { itemId: feed, date: D })).length, 1)
  // A whole-day share gets the tasks and noted entries in a tasks: row.
  const sh = await call('share:create', { scope: 'daily', names: true, date: D })
  const vb = engine.bases.get(sh.shareId)
  const tasksRow = (await vb.view.get('tasks:' + D))?.value
  assert.deepEqual(tasksRow.entries.map((e) => [e.label, e.slot, !!e.adhoc]), [['Walk', '1600', false], ['Feed', '1802', true]])
  // A task with no set times never rings.
  const plan = await call('plan:get', { from: D, days: 1 })
  const { planWindow } = require('../src/schedule')
  assert.ok(planWindow(plan.items, { now: new Date(2026, 11, 1, 0, 0).getTime(), days: 1, limit: 60, status: plan.status }).every((o) => o.itemId !== feed))
})

test('the owner\'s own name: pref:me, kept in step with Myself', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-me-'))
  deviceLink._resetForTest()
  const { engine, call } = driver(dir)
  t.after(async () => {
    try { const dl = await deviceLink.getDeviceLink(engine); await dl.stop() } catch {}
    deviceLink._resetForTest()
    await engine.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await call('init', {})
  await call('device:provisionMnemonic', { mnemonic: null })
  // A carer: only Mum, so no name until they give one.
  const mum = await call('profile:create', { kind: 'other' })
  await call('profile:update', { name: 'Mum', care: mum.profileId })
  assert.deepEqual(await call('me:get', {}), { name: '' })
  await call('me:set', { name: 'Rose' })
  assert.equal((await call('care:status', {})).me, 'Rose')
  assert.equal((await call('care:status', {})).name, 'Mum', 'Mum keeps her own name')
  // Myself added later: me:set and renaming Myself change both.
  const me = await call('profile:create', { kind: 'self', add: true })
  await call('me:set', { name: 'Rosie' })
  assert.equal((await call('care:status', {})).name, 'Rosie')
  await call('profile:update', { name: 'Rose', care: me.profileId })
  assert.deepEqual(await call('me:get', {}), { name: 'Rose' })
})

test('the owner\'s name falls back to the Myself profile on a phone set up before', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-me2-'))
  deviceLink._resetForTest()
  const { engine, call } = driver(dir)
  t.after(async () => {
    try { const dl = await deviceLink.getDeviceLink(engine); await dl.stop() } catch {}
    deviceLink._resetForTest()
    await engine.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await call('init', {})
  await call('device:provisionMnemonic', { mnemonic: null })
  await call('profile:create', { kind: 'self', name: 'Ann' })
  await engine.localDb.del('personal:pref:me').catch(() => {})
  assert.deepEqual(await call('me:get', {}), { name: 'Ann' })
})

test('afterDone: repeat X timeframe from last completed, early completion, undo and tapDrain', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-after-'))
  deviceLink._resetForTest()
  const { engine, call } = driver(dir)
  t.after(async () => {
    try { const dl = await deviceLink.getDeviceLink(engine); await dl.stop() } catch {}
    deviceLink._resetForTest()
    await engine.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await call('init', {})
  await call('device:provisionMnemonic', { mnemonic: null })
  await call('profile:create', { kind: 'other', name: 'Mum' })

  const D = '20261212'
  const at8 = Date.UTC(2026, 11, 12, 8, 0)
  const at11 = Date.UTC(2026, 11, 12, 11, 0)
  const { itemId: fixedId } = await call('item:add', { type: 'pill', name: 'Morning pill', schedule: { times: ['09:00'] } })
  const { itemId } = await call('item:add', {
    type: 'check',
    name: 'Turn Mum',
    schedule: { times: [], afterDone: { value: 4, unit: 'hours', firstAt: at8 } },
  })
  assert.ok(fixedId && itemId)

  // Validation rejects bad repeat unit or out-of-range value.
  await assert.rejects(call('item:add', { type: 'check', name: 'Bad', schedule: { times: [], afterDone: { value: 0, unit: 'hours' } } }), /bad repeat/)
  await assert.rejects(call('item:add', { type: 'check', name: 'Bad', schedule: { times: [], afterDone: { value: 1, unit: 'months' } } }), /bad repeat/)

  // Before first completion: open repeating task sits at the top of Today with firstAt.
  let today = await call('today:get', { date: D, tz: 0 })
  assert.equal(today[0].itemId, itemId)
  assert.equal(today[0].dueAt, at8)
  assert.equal(today[0].time, '08:00')
  assert.equal(today[0].status, null)

  // Mark done at 8:00 -> new open occurrence at top due at 12:00, plus done row at 08:00.
  await call('log:mark', { date: D, itemId, slot: '0800', status: 'done', at: at8 })
  today = await call('today:get', { date: D, tz: 0 })
  assert.equal(today[0].itemId, itemId)
  assert.equal(today[0].dueAt, at8 + 4 * 3600 * 1000)
  assert.equal(today[0].time, '12:00')
  assert.equal(today[0].lastDoneAt, at8)
  assert.ok(today.some((o) => o.itemId === itemId && o.slot === '0800' && o.status === 'done'))

  // Mark done early at 11:00 -> noon is done and new open occurrence is due at 15:00.
  await call('log:mark', { date: D, itemId, slot: '1100', status: 'done', at: at11 })
  today = await call('today:get', { date: D, tz: 0 })
  assert.equal(today[0].itemId, itemId)
  assert.equal(today[0].dueAt, at11 + 4 * 3600 * 1000)
  assert.equal(today[0].time, '15:00')
  assert.equal(today[0].lastDoneAt, at11)

  // item:list carries lastDoneAt for Edit.
  const listed = await call('item:list', {})
  assert.equal(listed.find((i) => i.itemId === itemId).lastDoneAt, at11)

  // Changing interval to 6 hours immediately shifts dueAt to 17:00.
  await call('item:update', { itemId, schedule: { times: [], afterDone: { value: 6, unit: 'hours', firstAt: at8 } } })
  today = await call('today:get', { date: D, tz: 0 })
  assert.equal(today[0].dueAt, at11 + 6 * 3600 * 1000)
  assert.equal(today[0].time, '17:00')

  // Undo the 11:00 completion -> deadline reverts to 08:00 + 6h = 14:00.
  await call('log:mark', { date: D, itemId, slot: '1100', status: null })
  today = await call('today:get', { date: D, tz: 0 })
  assert.equal(today[0].dueAt, at8 + 6 * 3600 * 1000)
  assert.equal(today[0].time, '14:00')

  // Closed-app notification tap drain passes tapDate/tapSlot for the actual tap minute.
  const at1407 = Date.UTC(2026, 11, 12, 14, 7)
  const res = await call('log:mark', { date: D, itemId, slot: '1400', status: 'done', at: at1407, tapDate: D, tapSlot: '1407' })
  assert.equal(res.key, 'log:' + D + ':' + itemId + ':1407')

  // plan:get exposes lastDone and lastDoneAt across days.
  const plan = await call('plan:get', { from: '20261213', days: 3 })
  assert.equal(plan.lastDone[itemId], at1407)
  assert.equal(plan.items.find((i) => i.itemId === itemId).lastDoneAt, at1407)
})

// Last in this file: it leaves the worklet's remembered offset set.
test('a tap for an item that is nowhere is refused, and shares follow the clock', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-methods-'))
  deviceLink._resetForTest()
  const { engine, call } = driver(dir)
  t.after(async () => {
    try { const dl = await deviceLink.getDeviceLink(engine); await dl.stop() } catch {}
    deviceLink._resetForTest()
    await engine.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  await call('init', {})
  await call('device:provisionMnemonic', { mnemonic: null })
  await call('profile:create', { kind: 'self' })
  await call('item:add', { type: 'pill', name: 'Heart pill', schedule: { times: ['08:00'] } })

  // A notification tap (no care) for an item deleted elsewhere: not filed
  // under the profile shown.
  await assert.rejects(call('log:mark', { date: '20261128', itemId: 'ab'.repeat(16), slot: '0800', status: 'done' }), /no such item/)
  await assert.rejects(call('log:did', { date: '20261128', time: '08:05', itemId: 'ab'.repeat(16) }), /no such item/)

  // The screen last spoke on an old date, with its offset. A refresh later
  // with no date (the worklet alone, overnight) writes today's real day: row.
  const share = await call('share:create', { scope: 'pills', label: 'Anna', date: '20200101', tz: 0 })
  await call('share:refresh', {})
  const now = new Date()
  const today = String(now.getUTCFullYear()) + String(now.getUTCMonth() + 1).padStart(2, '0') + String(now.getUTCDate()).padStart(2, '0')
  const vb = engine.bases.get(share.shareId)
  assert.ok((await vb.view.get('day:' + today))?.value, 'day:' + today + ' written from the clock')
})
