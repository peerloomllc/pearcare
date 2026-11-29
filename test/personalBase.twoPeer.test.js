// The owner's personal base gets the profile row a move writes (helper
// removal), on real peers: right after start, after a restart, and when the
// base did not take the row at first. Read straight from the personal base's
// own log, which is what the person's other devices replicate.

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
const messages = require('autobase/lib/messages')
const { createGroupEngine } = require('@peerloom/core/engine')
const { applyCareOp } = require('../src/careWire')
const admission = require('../src/admission')
const { parseHelpLink } = require('../src/shareLink')

const dirs = []
const tmpDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-pb-')); dirs.push(d); return d }
const SRC = path.join(__dirname, '..', 'src') + path.sep
function clearSrc () { for (const k of Object.keys(require.cache)) if (k.startsWith(SRC)) delete require.cache[k] }
function freshPhone () {
  clearSrc()
  const out = { methods: require('../src/careMethods'), deviceLink: require('../src/deviceLink') }
  clearSrc()
  return out
}

function makeEngine (dir, mkSwarm, phone) {
  const engine = createGroupEngine({ appId: 'pearcare', corestore: new Corestore(dir), createSwarm: mkSwarm, applyOps: applyCareOp, methods: phone.methods, ...admission })
  const read = new PassThrough()
  const pending = new Map()
  const out = { engine, phone, dir, mnemonic: null }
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

// The care base ids of every profile row in this phone's own personal base log.
async function profileRowsInBase (p) {
  const dl = await p.phone.deviceLink.getDeviceLink(p.engine)
  const local = dl.personalBase.local
  const out = []
  for (let i = 0; i < local.length; i++) {
    const node = (await local.get(i, { valueEncoding: messages.OplogMessage }))?.node
    let op = null
    try { op = JSON.parse(b4a.toString(node.value)) } catch {}
    if (op && op.type === 'profile') out.push(op.value.groupId)
  }
  return out
}

async function addHelper (O, H, label) {
  const inv = await O.call('help:create', { label })
  await H.call('help:join', { link: inv.link, displayName: label })
  const { inv: invId } = parseHelpLink(inv.link)
  await waitFor(label + ' asks', async () => (await O.call('help:list', {})).find((x) => x.inv === invId)?.state === 'waiting')
  await O.call('help:approve', { inv: invId })
  await waitFor(label + ' helps', async () => (await H.call('help:mine', {})).some((x) => x.state === 'helping'))
  return invId
}

test('moves put the new profile row into the personal base: after start, after a restart, and after a refused write', async (t) => {
  const testnet = await createTestnet(3)
  const mkSwarm = ({ keyPair }) => new Hyperswarm({ keyPair, bootstrap: testnet.bootstrap })
  let O = makeEngine(tmpDir(), mkSwarm, freshPhone())
  const helpers = [0, 1, 2].map(() => makeEngine(tmpDir(), mkSwarm, freshPhone()))
  t.after(async () => {
    for (const p of [O, ...helpers]) await stopPhone(p)
    try { await testnet.destroy() } catch {}
    for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} }
  })
  for (const p of [O, ...helpers]) {
    await p.call('init', {})
    await p.call('device:provisionMnemonic', { mnemonic: null })
  }
  await O.call('profile:create', { kind: 'self', name: 'Rose' })
  await O.call('care:status', {})
  const invs = []
  for (let i = 0; i < 3; i++) invs.push(await addHelper(O, helpers[i], 'H' + i))
  const last = async () => (await profileRowsInBase(O)).at(-1)

  // 1. Right after start.
  const m1 = await O.call('help:remove', { inv: invs[0] })
  assert.equal(await last(), m1.movedTo)

  // 2. After a restart (the app reinstalled with its data kept).
  const mnemonic = O.mnemonic
  await stopPhone(O)
  O = makeEngine(O.dir, mkSwarm, freshPhone())
  await O.call('init', {})
  await O.call('device:provisionMnemonic', { mnemonic })
  await O.call('care:status', {})
  const m2 = await O.call('help:remove', { inv: invs[1] })
  assert.equal(await last(), m2.movedTo)

  // 3. The personal base does not take the row (not writable yet): it is put
  // in again a little later, without a restart.
  const dl = await O.phone.deviceLink.getDeviceLink(O.engine)
  const putRecord = dl.putRecord
  let refused = 0
  dl.putRecord = async (type, ...rest) => {
    if (type === 'profile' && refused === 0) { refused++; return false }
    return putRecord(type, ...rest)
  }
  const m3 = await O.call('help:remove', { inv: invs[2] })
  assert.equal(refused, 1)
  assert.notEqual(await last(), m3.movedTo, 'the first write did not reach the base')
  await waitFor('the row reaches the personal base', async () => (await last()) === m3.movedTo, 20000)
})
