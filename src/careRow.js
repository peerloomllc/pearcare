// Which of two rows at one key is the later one, and writing a row so that it is
// (proposals/2026-11-28-wire-protocol.md section 5, amended 2026-12-29). Shared by
// the care base and view base rules, the move and every method that writes.
//
// A row is dated by the clock of the phone that wrote it, and that clock can be
// wrong. So the reading phone's own clock plays no part here: every phone has to
// come to the same answer, whenever it reads the row.
//   - The later `updatedAt` counts. Dates past SORT_MAX count as SORT_MAX.
//   - `after` (optional) is the date of the row this one was written over. A row
//     always counts as later than the one it was written over.

const b4a = require('b4a')
const { signValue } = require('@peerloom/core/records')

const WIRE_VERSION = 1
const SORT_MAX = Date.UTC(2100, 0, 1)
// Versions before 2026-12-29 ignore a row dated more than 5 minutes ahead of
// their own clock. Up to this far ahead a row is dated just after the one it
// replaces, so they take it too.
const OLD_VERSIONS_TAKE_MS = 4 * 60 * 1000

function sortTime (row) {
  const after = Number.isFinite(row.after) ? row.after + 1 : 0
  return Math.min(SORT_MAX, Math.max(row.updatedAt, after))
}

// Does `incoming` replace `existing`? Ties go to the signature, so every phone
// picks the same one. At SORT_MAX, where dates say nothing any more, the one
// that comes later in the log does.
function isLater (incoming, existing) {
  if (!existing || typeof existing.updatedAt !== 'number') return true
  const a = sortTime(incoming)
  const b = sortTime(existing)
  if (a !== b) return a > b
  return a === SORT_MAX || String(incoming.sig) > String(existing.sig)
}

// The date fields of a row written now over `existing` (the row or null).
function datesOver (existing, now = Date.now()) {
  if (!existing || typeof existing.updatedAt !== 'number') return { updatedAt: now, after: 0 }
  const last = sortTime(existing)
  return { updatedAt: last >= now && last < now + OLD_VERSIONS_TAKE_MS ? last + 1 : now, after: last }
}

// Sign `value` with this device and write it over what is at `key` now.
async function putRow (ctx, groupId, key, value) {
  const existing = (await ctx.bases.get(groupId)?.view.get(key))?.value
  const signer = b4a.toString(ctx.identity.publicKey, 'hex')
  const row = signValue({ ...value, v: WIRE_VERSION, signer, ...datesOver(existing) }, ctx.identity.secretKey)
  await ctx.append(groupId, { type: 'put', key, value: row })
  return row
}

module.exports = { WIRE_VERSION, SORT_MAX, sortTime, isLater, datesOver, putRow }
