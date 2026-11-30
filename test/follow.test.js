// The viewer's side of "Can see" on one phone (follow:join | list | remove),
// through real @peerloom/core engines with a do-nothing swarm: the follow is
// remembered across a restart, can be removed, and bad or own links are refused.
// The two-peer test (shareViewer.twoPeer.test.js) covers the data arriving.

const test = require('node:test')
const assert = require('node:assert/strict')
const EventEmitter = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Corestore = require('corestore')
const { createGroupEngine } = require('@peerloom/core/engine')
const { applyCareOp } = require('../src/careWire')
const admission = require('../src/admission')

// careMethods and deviceLink keep module state (the personal base, the
// recovery phrase), so each phone gets its own fresh copy of them.
function freshMethods () {
  for (const m of ['careMethods', 'follow', 'deviceLink']) delete require.cache[require.resolve('../src/' + m)]
  const methods = require('../src/careMethods')
  const deviceLink = require('../src/deviceLink')
  return { methods, deviceLink }
}

function fakeSwarm () {
  const ee = new EventEmitter()
  ee.join = () => ({ flushed: async () => {}, destroy: async () => {} })
  ee.leave = async () => {}
  ee.flush = async () => {}
  ee.destroy = async () => {}
  ee.connections = new Set()
  return ee
}

function phone (dir) {
  const { methods, deviceLink } = freshMethods()
  const responses = []
  const read = new EventEmitter()
  const engine = createGroupEngine({ appId: 'pearcare', corestore: new Corestore(dir), createSwarm: fakeSwarm, applyOps: applyCareOp, methods, ...admission })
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
  const stop = async () => {
    try { const dl = await deviceLink.getDeviceLink(engine); await dl.stop() } catch {}
    deviceLink._resetForTest()
    await engine.close()
  }
  return { engine, call, stop, deviceLink }
}

const DATE = '20261129'

test('follow a share, keep it over a restart, refuse bad and own links, remove it', async (t) => {
  const odir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-fo-'))
  const vdir = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-fv-'))
  t.after(() => { for (const d of [odir, vdir]) fs.rmSync(d, { recursive: true, force: true }) })

  const O = phone(odir)
  await O.call('init', {})
  await O.call('device:provisionMnemonic', { mnemonic: null })
  await O.call('profile:create', { kind: 'self', name: 'Rose' })
  const share = await O.call('share:create', { scope: 'pills', label: 'Anna', date: DATE })
  await assert.rejects(O.call('follow:join', { link: share.link, displayName: 'Rose' }), /your own sharing link/)
  await O.stop()

  let V = phone(vdir)
  await V.call('init', {})
  await V.call('device:provisionMnemonic', { mnemonic: null })
  assert.deepEqual(await V.call('care:status', {}), { hasProfile: false, following: 0, helping: 0, profiles: [], active: null, me: '' })
  await assert.rejects(V.call('follow:join', { link: 'https://example.com/see#base=1' }), /not a PearCare sharing link/)
  await assert.rejects(V.call('follow:join', { link: share.link.replace(/&owner=[0-9a-f]+/, '') }), /not a PearCare sharing link/)

  const j = await V.call('follow:join', { link: share.link, displayName: '  Anna  ' })
  assert.equal(j.shareId, share.shareId)
  assert.equal(j.already, false)
  assert.equal((await V.call('follow:join', { link: share.link, displayName: 'Anna' })).already, true)
  let list = await V.call('follow:list', { date: DATE })
  assert.equal(list.length, 1)
  // The owner's phone is not reachable here, so nothing has arrived yet.
  assert.equal(list[0].shareId, share.shareId)
  assert.equal(list[0].displayName, 'Anna')
  assert.equal(list[0].mounted, true)
  assert.equal(list[0].joined, false)
  assert.equal(list[0].today, null)
  assert.equal(list[0].revoked, false)
  assert.equal((await V.call('care:status', {})).following, 1)
  await V.stop()

  // Restart: the follow and its base come back.
  V = phone(vdir)
  await V.call('init', {})
  await V.call('device:provisionMnemonic', { mnemonic: null })
  list = await V.call('follow:list', { date: DATE })
  assert.equal(list.length, 1)
  assert.equal(list[0].mounted, true)

  assert.deepEqual(await V.call('follow:remove', { shareId: share.shareId }), { ok: true })
  assert.deepEqual(await V.call('follow:list', { date: DATE }), [])
  assert.equal((await V.call('care:status', {})).following, 0)
  assert.equal(V.engine.bases.get(share.shareId), undefined)
  // The removal is a tombstone, so another device of this person cannot bring it back by LWW.
  const row = await V.deviceLink.getPersonal(V.engine.localDb, 'follow:' + share.shareId)
  assert.equal(row.removed, true)
  await V.stop()

  // Not remounted after a restart either.
  V = phone(vdir)
  await V.call('init', {})
  assert.equal(V.engine.bases.get(share.shareId), undefined)
  await V.stop()
})
