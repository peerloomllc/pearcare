// Autobase 7.28.x: an append that cannot be flushed spins for ever.
//
// Found 2026-11-30 on the TCL (TODO, DECISIONS 2026-11-30): a view base whose
// log references entries from a writer this device never downloaded (a wiped
// emulator's old identity) froze the whole worklet. `_appendBatch` loops
//
//   while (this._appended < target) {
//     await this._bump()
//     if (runs++ >= 16 && this.localWriter && this.localWriter.idle()) break
//   }
//
// and the new local node waits on that missing data, so `_appended` never
// moves and the writer is never idle. Each `_bump` settles without waiting on
// any I/O, so the loop runs in microtasks only: 100,000 drains in 15 s, no
// timer, IPC message or other base ever got a turn.
//
// The fix keeps Autobase's own code and changes only that loop: when a round
// makes no progress it yields to the event loop (backing off up to 200 ms), and
// after 32 such rounds it stops waiting. The node stays queued in `_appending`
// and is flushed by a later drain once the data arrives, exactly as when the
// existing safety break fires. Applied only when the installed `_appendBatch`
// still contains the loop above, so an Autobase upgrade that changes it is left
// alone (and the TODO says to recheck).

const LOOP = 'if (runs++ >= 16 && this.localWriter && this.localWriter.idle()) break'
const STALL_ROUNDS = 32

function applyAppendSpinFix (Autobase, c, b4a) {
  const proto = Autobase && Autobase.prototype
  if (!proto || typeof proto._appendBatch !== 'function') return false
  if (proto.__pearcareAppendSpinFix) return true
  if (!String(proto._appendBatch).includes(LOOP)) return false
  const BINARY_ENCODING = c.from('binary')

  function normalize (valueEncoding, value) {
    const state = { buffer: null, start: 0, end: 0 }
    valueEncoding.preencode(state, value)
    state.buffer = b4a.allocUnsafe(state.end)
    valueEncoding.encode(state, value)
    state.start = 0
    return valueEncoding.decode(state)
  }

  const later = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); if (t && t.unref) t.unref() })

  // Autobase 7.28.1 _appendBatch, unchanged except the flush loop.
  proto._appendBatch = async function _appendBatch (value, opts) {
    if (this._interrupting) throw new Error('Autobase is closing')
    if (value && this.valueEncoding !== BINARY_ENCODING) value = normalize(this.valueEncoding, value)

    const optimistic = !!opts && !!opts.optimistic && !!value

    if (!optimistic && (this.localWriter === null || (this.localWriter.isRemoved && value !== null))) {
      throw new Error('Not writable')
    }

    if (this._appending === null) this._appending = []

    let len = 0
    if (Array.isArray(value)) {
      for (const v of value) len = this._append(v)
    } else {
      len = this._append(value)
    }

    const localLength = this.local.length

    if (optimistic) this._optimistic = this._appending.length - 1
    const target = this._appended + this._appending.length

    if (this._advancing) await this._advancing

    let runs = 0
    let last = this._appended
    let stalled = 0

    while (this._appended < target && !this._interrupting) {
      await this._bump()
      if (runs++ >= 16 && this.localWriter && this.localWriter.idle()) break
      if (this._appended !== last) { last = this._appended; stalled = 0; continue }
      // No progress: the node waits on data this device does not have yet.
      if (++stalled >= STALL_ROUNDS) break
      await later(Math.min(10 * stalled, 200))
    }

    if (this._advancing) await this._advancing
    if (this._interrupting) throw new Error('Autobase is closing')

    return localLength + len
  }
  proto.__pearcareAppendSpinFix = true
  return true
}

module.exports = { applyAppendSpinFix, LOOP }
