// PearCare Bare worklet entry. The P2P plumbing lives in @peerloom/core; this
// wires the care-base apply rules (src/careWire.js) and the method table
// (src/careMethods.js) into the engine and starts the IPC loop. The RN shell
// sends { id, method, args } over BareKit IPC.

const { createGroupEngine } = require('@peerloom/core/engine')
const { applyCareOp } = require('./careWire')
const careMethods = require('./careMethods')
const { mintAddWriter, authorizeWriter, authorizeRevoke, admitWriter } = require('./admission')

// Bare aborts the whole worklet on an unhandled rejection or uncaught exception.
// Log it and keep going: a broken feature is recoverable, an app that will not
// start is not (PearList, 2026-07-30).
function guard (kind) {
  try {
    Bare.on(kind, (err) => { try { console.warn('[pearcare worklet] ' + kind + ': ' + ((err && err.message) || String(err))) } catch {} })
  } catch {}
}
if (typeof Bare !== 'undefined') { guard('unhandledRejection'); guard('uncaughtException') }

// Only owner devices may admit or remove a care base writer, and helpers are
// admitted as writers that never index (src/admission.js).
// Diagnostics: core's trace points (swarm, pairing, apply) go to the Android
// log as warnings tagged [pearcare trace]. Cheap, and the only way to see why
// two phones did not meet.
function mark (name, extra) {
  try { console.warn('[pearcare trace] ' + name + (extra ? ' ' + JSON.stringify(extra) : '')) } catch {}
}

// Autobase 7.28.x spins for ever on an append it cannot flush (a base that
// references entries from a writer this device never downloaded). Fixed here
// before any base opens; see src/autobaseAppendPatch.js.
try {
  const fixed = require('./autobaseAppendPatch').applyAppendSpinFix(require('autobase'), require('autobase/node_modules/compact-encoding'), require('b4a'))
  mark('autobase:appendSpinFix', { applied: fixed })
} catch (e) { mark('autobase:appendSpinFix', { applied: false, err: (e && e.message) || String(e) }) }

const Hyperswarm = require('hyperswarm')
const relay = require('./relay')

// Hyperswarm can swap a working connection for a dead one; see src/hyperswarmDupPatch.js.
require('./hyperswarmDupPatch').applyDupFix(Hyperswarm)

const engine = createGroupEngine({
  mark,
  // The relay backstop (proposals/2026-11-30-blind-relay-adoption.md, as in
  // PearList): direct first always, the relay only after the punch fails, and
  // only while "Connect anywhere" is on. relayThrough is read on every dial.
  // createSwarm is sync, so the switch is read in the background; until then
  // nothing is relayed.
  createSwarm: ({ keyPair }) => {
    relay.hydrate(engine.localDb).catch(() => {})
    const swarm = new Hyperswarm({ keyPair, relayThrough: relay.swarmRelayThrough })
    swarm.dht = relay.relayingDht(swarm.dht)
    return swarm
  },
  appId: 'pearcare',
  applyOps: applyCareOp,
  methods: careMethods,
  mintAddWriter,
  authorizeWriter,
  authorizeRevoke,
  admitWriter,
  retentionInterval: 30 * 60 * 1000,
  retentionKeepRecent: 512,
})

engine.start()

// Opt-in seeder (src/seeders.js, wire protocol section 9). Started once the
// engine has its swarm, which arrives with `init`. It stays idle until the
// person pairs a seeder or a share or care base they follow lists one.
const seedingTimer = setInterval(() => {
  if (!engine.swarm || !engine.localDb) return
  clearInterval(seedingTimer)
  try { require('./seeders').getSeeding(engine).start() } catch {}
}, 1000)
if (typeof seedingTimer.unref === 'function') seedingTimer.unref()

// The shell's bare-kit suspends this worklet when PearCare goes to the
// background and resumes it on return. Without telling the swarm, the DHT and
// its connections sat frozen and the TCL took about 2 minutes after reopening
// to reach another phone again (2026-11-29). Hyperswarm's own suspend/resume
// closes connections cleanly and, on resume, refreshes the DHT and every topic.
// Chained so a quick background-then-front ("Stay connected" resumes at once,
// lib/keepConnected.ts) runs suspend to the end before resume.
if (typeof Bare !== 'undefined') {
  let swarmStep = Promise.resolve()
  const step = (name, fn) => {
    swarmStep = swarmStep.then(async () => {
      const sw = engine.swarm
      if (!sw) return
      const t = Date.now()
      try { await fn(sw); mark('swarm:' + name, { ms: Date.now() - t }) } catch (e) { mark('swarm:' + name + '-failed', { err: (e && e.message) || String(e) }) }
    })
  }
  try {
    const awake = require('./swarmAwake')
    if (Bare.platform === 'ios') {
      // iPhones also have to go quiet, or iOS ends the app (src/iosSleep.js).
      require('./iosSleep').sleepWithApp(Bare, () => engine.swarm, { log: mark })
    } else {
      Bare.on('suspend', () => { if (awake.get()) { mark('swarm:suspend-skipped'); return } step('suspend', (sw) => sw.suspend()) })
      Bare.on('resume', () => step('resume', (sw) => sw.resume()))
    }
  } catch {}
}
