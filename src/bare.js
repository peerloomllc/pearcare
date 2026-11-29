// PearCare Bare worklet entry. The P2P plumbing lives in @peerloom/core; this
// wires the care-base apply rules (src/careWire.js) and the method table
// (src/careMethods.js) into the engine and starts the IPC loop. The RN shell
// sends { id, method, args } over BareKit IPC.

// Fix hypercore's crash after a flush before any core opens
// (see hypercoreSnapshotPatch.js).
require('./hypercoreSnapshotPatch').applySnapshotFlushFix(require('hypercore/lib/session-state'))

const { createGroupEngine } = require('@peerloom/core/engine')
const { applyCareOp } = require('./careWire')
const careMethods = require('./careMethods')
const { mintAddWriter, authorizeWriter, authorizeRevoke } = require('./admission')

// Bare aborts the whole worklet on an unhandled rejection or uncaught exception.
// Log it and keep going: a broken feature is recoverable, an app that will not
// start is not (PearList, 2026-07-30).
function guard (kind) {
  try {
    Bare.on(kind, (err) => { try { console.warn('[pearcare worklet] ' + kind + ': ' + ((err && err.message) || String(err))) } catch {} })
  } catch {}
}
if (typeof Bare !== 'undefined') { guard('unhandledRejection'); guard('uncaughtException') }

// Only owner devices may admit or remove a care base writer (src/admission.js).
const engine = createGroupEngine({
  appId: 'pearcare',
  applyOps: applyCareOp,
  methods: careMethods,
  mintAddWriter,
  authorizeWriter,
  authorizeRevoke,
  retentionInterval: 30 * 60 * 1000,
  retentionKeepRecent: 512,
})

engine.start()
