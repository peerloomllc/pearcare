// Viewer shares, owner side (share:create | list | refresh | revoke), through a
// real @peerloom/core engine with a do-nothing swarm, as in careMethods.test.js.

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
const { parseSeeLink, toInviteKey } = require('../src/shareLink')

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
  const engine = createGroupEngine({ appId: 'pearcare', corestore: new Corestore(dir), createSwarm: fakeSwarm, applyOps: applyCareOp, methods: careMethods, ...admission })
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
  const events = (name) => responses.filter((x) => x.event === name).map((x) => x.data)
  return { engine, call, events }
}

async function stop (engine) {
  try { const dl = await deviceLink.getDeviceLink(engine); await dl.stop() } catch {}
  deviceLink._resetForTest()
  await engine.close()
}

const DATE = '20261129'
const get = async (base, key) => (await base.view.get(key))?.value ?? null

test('owner shares a day per scope, keeps it current and stops sharing', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-share-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  deviceLink._resetForTest()
  let d = driver(dir)
  await d.call('init', {})
  await d.call('device:provisionMnemonic', { mnemonic: null })
  await d.call('profile:create', { kind: 'self', name: 'Rose' })
  const { itemId } = await d.call('item:add', { type: 'pill', name: 'Heart pill', detail: 'with food', schedule: { times: ['08:00'] } })
  await d.call('item:add', { type: 'move', name: 'Movement', schedule: { times: ['10:00'] } })
  await d.call('today:get', { date: DATE })

  await assert.rejects(d.call('share:create', { scope: 'everything' }), /unknown scope/)
  const plain = await d.call('share:create', { scope: 'pills', label: 'Anna', alerts: true, date: DATE })
  const named = await d.call('share:create', { scope: 'daily', names: true, label: 'Ben', date: DATE })

  // The link opens the view base only.
  const parsed = parseSeeLink(plain.link)
  const vb = d.engine.bases.get(plain.shareId)
  assert.equal(parsed.groupId, plain.shareId)
  assert.equal(parsed.bootstrap, vb.key.toString('hex'))
  const [careRow] = await deviceLink.listPersonal(d.engine.localDb, 'profile:')
  assert.notEqual(parsed.bootstrap, careRow.careBaseKey)
  assert.notEqual(parsed.encryptionKey, careRow.careEncKey)
  assert.ok(!plain.link.includes(careRow.careEncKey))

  const meta = await get(vb, 'share:meta')
  assert.equal(meta.scope, 'pills')
  assert.equal(meta.ownerName, 'Rose')
  assert.deepEqual(meta.owners, [d.engine.identity.publicKey.toString('hex')])
  assert.deepEqual(meta.alerts, { pills: true, graceMinutes: 120 })
  assert.equal((await get(d.engine.bases.get(named.shareId), 'share:meta')).alerts, undefined, 'absent means off')

  let day = await get(vb, 'day:' + DATE)
  assert.deepEqual(day.entries, [{ label: 'Morning pills', type: 'pill', slot: '0800', status: 'open' }])
  assert.ok(!JSON.stringify(day).includes('Heart pill') && !JSON.stringify(day).includes('with food'))

  // Marking it updates every share; the named daily share shows the name.
  await d.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'done', at: 1234 })
  day = await get(vb, 'day:' + DATE)
  assert.deepEqual(day.entries, [{ label: 'Morning pills', type: 'pill', slot: '0800', status: 'done', at: 1234 }])
  const nday = await get(d.engine.bases.get(named.shareId), 'day:' + DATE)
  assert.deepEqual(nday.entries.map((e) => [e.label, e.status]), [['Heart pill', 'done'], ['Movement', 'open']])

  // A refresh also fills yesterday; a second one with nothing new writes nothing.
  await d.call('share:refresh', { date: DATE })
  assert.ok(await get(vb, 'day:20261128'))
  const len = vb.view.core.length
  await d.call('share:refresh', { date: DATE })
  assert.equal(vb.view.core.length, len)

  // Renaming the person and the pill reaches the shares; the pills share still has no name.
  await d.call('profile:update', { name: 'Rosie' })
  await d.call('item:update', { itemId, name: 'New heart pill' })
  assert.equal((await get(vb, 'share:meta')).ownerName, 'Rosie')
  assert.ok(!JSON.stringify(await get(vb, 'day:' + DATE)).includes('heart pill'))
  assert.equal((await get(d.engine.bases.get(named.shareId), 'day:' + DATE)).entries[0].label, 'New heart pill')

  let list = await d.call('share:list', {})
  assert.deepEqual(list.map((s) => [s.label, s.scope, s.names, !!s.alerts, s.revoked]), [['Anna', 'pills', false, true, false], ['Ben', 'daily', true, false, false]])
  assert.equal(list[0].link, plain.link)
  assert.equal(list[0].viewer, null)

  // Survives a restart: both view bases reopen and stay writable.
  await stop(d.engine)
  d = driver(dir)
  await d.call('init', {})
  await d.call('device:provisionMnemonic', { mnemonic: null })
  assert.equal((await d.call('share:list', {})).length, 2)
  assert.ok(d.engine.bases.get(plain.shareId)?.writable)

  // Stop sharing: ended in share:meta, revoked in the personal base, base closed and not reopened.
  await d.call('share:revoke', { shareId: plain.shareId })
  assert.equal(d.engine.bases.has(plain.shareId), false)
  assert.equal(await d.engine.localDb.get('groups:joined:' + plain.shareId), null)
  list = await d.call('share:list', {})
  assert.equal(list[0].revoked, true)
  assert.equal(list[0].link, null)
  assert.deepEqual(await d.call('share:revoke', { shareId: plain.shareId }), { ok: true, already: true })
  await assert.rejects(d.call('share:revoke', { shareId: 'nope' }), /not found/)
  // Later changes still reach the other share.
  await d.call('log:mark', { date: DATE, itemId, slot: '0800', status: 'skipped' })
  assert.equal((await get(d.engine.bases.get(named.shareId), 'day:' + DATE)).entries[0].status, 'skipped')

  await stop(d.engine)
  d = driver(dir)
  await d.call('init', {})
  assert.equal(d.engine.bases.has(plain.shareId), false, 'a stopped share does not reopen')
  assert.ok(d.engine.bases.has(named.shareId))
  // The ended share:meta was written before the base closed (reopened here by hand).
  const { base: reopened } = await d.engine.joinGroup({ inviteKey: toInviteKey(parsed) })
  assert.equal((await get(reopened, 'share:meta')).revoked, true)

  // A share that flushes normally is never stuck; "Share again" makes a fresh
  // share with the same person and settings and stops the old one.
  list = await d.call('share:list', {})
  assert.equal(list.find((s) => s.shareId === named.shareId).stuck, false)
  const again = await d.call('share:again', { shareId: named.shareId, date: DATE })
  assert.notEqual(again.shareId, named.shareId)
  assert.equal(again.label, 'Ben')
  assert.equal(again.scope, 'daily')
  list = await d.call('share:list', {})
  assert.equal(list.find((s) => s.shareId === named.shareId).revoked, true)
  const fresh = list.find((s) => s.shareId === again.shareId)
  assert.deepEqual([fresh.revoked, fresh.names, fresh.stuck], [false, true, false])
  assert.equal((await get(d.engine.bases.get(again.shareId), 'day:' + DATE)).entries[0].status, 'skipped', 'the new share is filled at once')

  await stop(d.engine)
})
