// One phone in a process of its own (test/support/phones.js starts it), so it has
// its own clock and time zone and can run another version of the code.
//   env  PHONE_SRC  the src folder to run     PHONE_DIR  where it stores (or '', and
//                                             init gets a dataDir, as in the app)
//        PHONE_NET  the test network          PHONE_SHIFT  how far its clock is off (ms)
//        TZ         its time zone

const RealDate = Date
let shift = Number(process.env.PHONE_SHIFT) || 0
const now = () => RealDate.now() + shift
globalThis.Date = new Proxy(RealDate, {
  construct: (T, args) => (args.length ? new T(...args) : new T(now())),
  apply: () => new RealDate(now()).toString(),
  get: (T, k) => (k === 'now' ? now : T[k]),
})

const path = require('node:path')
const { PassThrough } = require('node:stream')
const src = process.env.PHONE_SRC
// Packages come from the repo for every version.
const load = (m) => require(path.join(src, m))
const Corestore = require('corestore')
const Hyperswarm = require('hyperswarm')
const { createGroupEngine } = require('@peerloom/core/engine')
const deviceLink = load('deviceLink')

const own = {
  'raw:get': async ({ groupId, key }, ctx) => (await ctx.bases.get(groupId)?.view.get(key))?.value ?? null,
  'raw:local': async ({ key }, ctx) => (await ctx.localDb.get(key))?.value ?? null,
  // The profile row of an own profile.
  'raw:profile': async ({ care }, ctx) => (await ctx.bases.get((await deviceLink.getPersonal(ctx.localDb, 'profile:' + care)).groupId).view.get('profile')).value,
}
let online = true
const engine = createGroupEngine({
  appId: 'pearcare',
  corestore: process.env.PHONE_DIR ? new Corestore(process.env.PHONE_DIR) : undefined,
  createSwarm: ({ keyPair }) => {
    const s = new Hyperswarm({ keyPair, bootstrap: JSON.parse(process.env.PHONE_NET), firewall: () => !online })
    s.on('connection', (c) => { if (!online) c.destroy() })
    return s
  },
  applyOps: load('careWire').applyCareOp,
  methods: { ...load('careMethods'), ...own },
  ...load('admission'),
})
const read = new PassThrough()
engine.start({
  read,
  write: (buf) => {
    for (const line of String(buf).split('\n')) {
      if (!line.trim()) continue
      try { const m = JSON.parse(line); if (m.id != null) process.send({ id: m.id, result: m.result, error: m.error, code: m.code }) } catch {}
    }
  },
})

process.on('message', async (m) => {
  if (m.method === 'clock') { shift = m.args.shift; return process.send({ id: m.id, result: Date.now() }) }
  if (m.method === 'online') {
    online = m.args.on
    if (!online) { for (const c of engine.swarm.connections) c.destroy() } else engine.swarm.flush().catch(() => {})
    return process.send({ id: m.id, result: online })
  }
  if (m.method === 'stop') {
    try { const d = await deviceLink.getDeviceLink(engine); await d.stop() } catch {}
    try { await engine.close() } catch {}
    process.send({ id: m.id, result: true })
    return setTimeout(() => process.exit(0), 50)
  }
  read.write(JSON.stringify(m) + '\n')
})
process.on('disconnect', () => process.exit(0))
process.on('unhandledRejection', () => {})
