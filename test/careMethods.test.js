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
  return { engine, call }
}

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
  assert.deepEqual(await call('care:status', {}), { hasProfile: false })
  await assert.rejects(call('profile:create', { kind: 'pet' }), /only/)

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
  assert.deepEqual((await call('today:get', { date: '20261128' })).map((o) => o.slot), ['0900'])
  await call('item:update', { itemId, active: false })
  assert.equal((await call('today:get', { date: '20261128' })).length, 0)
  await call('item:delete', { itemId })
  assert.equal((await call('item:list', {})).length, 0)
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
  await d.call('profile:create', { kind: 'self', name: 'Rose' })
  await d.call('pref:set', { voice: 'caring' })
  await d.call('item:add', { name: 'Heart pill', schedule: { times: ['08:00'] } })
  await stop(d.engine)

  d = driver(dir)
  t.after(() => stop(d.engine))
  await d.call('init', {})
  const st = await d.call('care:status', {})
  assert.equal(st.name, 'Rose')
  assert.equal(st.pref.voice, 'caring')
  assert.equal((await d.call('item:list', {})).length, 1)
})
