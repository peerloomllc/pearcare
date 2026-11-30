// The care profiles this phone can open (sharing slice step 4).
//
//   own      the person's own profile: a personal base profile:{profileId} row
//            (slice 1 has at most one)
//   helping  someone this person helps: a personal base helping:{groupId} row
//            (src/helpers.js) whose owner has approved them
//
// Each entry has an `id`: the profileId for the own profile, the care base's
// group id for a helped one. The app shows one at a time; which one is a
// device-local choice ('local:active'). Methods that act on "the" care log
// (today:get, item:*, log:mark) use the active one unless told otherwise.
//
// Reminders ring per profile only where this device says so (wire section 7,
// `remind:local`): the own profile is on unless turned off, a helped one is
// off unless turned on ("Remind me too").

const b4a = require('b4a')
const wire = require('./careWire')
const { joinerState } = require('./helpWire')
const { listPersonal, getPersonal } = require('./deviceLink')

const ACTIVE_KEY = 'local:active'
const REMIND_KEY = 'remind:local'

const pubkeyHex = (ctx) => b4a.toString(ctx.identity.publicKey, 'hex')

async function viewGet (base, key) {
  try { return (await base.view.get(key))?.value ?? null } catch { return null }
}

// The person's own profile row: the first that is not archived.
async function ownProfileRow (ctx) {
  const rows = await listPersonal(ctx.localDb, 'profile:')
  rows.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
  return rows.find((r) => !r.archived) || null
}

async function helpingRows (ctx) {
  const rows = await listPersonal(ctx.localDb, 'helping:')
  rows.sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0))
  return rows.filter((r) => r && r.groupId && !r.removed)
}

async function helpingRow (ctx, groupId) {
  const r = await getPersonal(ctx.localDb, 'helping:' + groupId)
  return r && !r.removed ? r : null
}

// Where this phone stands with one person it asked to help.
async function helpingInfo (ctx, row) {
  const base = ctx.bases.get(row.groupId)
  const member = base ? await viewGet(base, wire.memberKey(pubkeyHex(ctx))) : null
  const profile = base ? await viewGet(base, 'profile') : null
  return {
    id: row.groupId,
    own: false,
    groupId: row.groupId,
    state: joinerState({ row, member, writable: !!(base && base.writable) }),
    name: profile?.name || row.ownerName || '',
    kind: profile?.kind || 'self',
    displayName: row.displayName || '',
    base,
    row,
  }
}

// Every profile this phone can open now, own first.
async function careEntries (ctx) {
  const out = []
  const own = await ownProfileRow(ctx)
  if (own) {
    // After a move made on another own device (src/ownDevices.js), this phone
    // keeps using the old base until it may write on the new one, as a helper
    // does; its rows written there meanwhile are copied over afterwards.
    let groupId = own.groupId
    const nb = ctx.bases.get(own.groupId)
    const ob = own.movedFrom ? ctx.bases.get(own.movedFrom) : null
    if (ob && ob.writable && !(nb && nb.writable)) groupId = own.movedFrom
    const base = ctx.bases.get(groupId)
    const profile = base ? await viewGet(base, 'profile') : null
    out.push({ id: own.profileId, own: true, groupId, kind: own.kind, name: profile?.name || '', base, row: own })
  }
  const helped = []
  for (const row of await helpingRows(ctx)) {
    const info = await helpingInfo(ctx, row)
    if (info.state === 'helping') helped.push(info)
  }
  // A care base this phone followed a move away from (step 5) stops showing as
  // soon as the new one can be written, even before the old one is dropped.
  const left = new Set(helped.map((e) => e.row.movedFrom).filter(Boolean))
  return out.concat(helped.filter((e) => !left.has(e.groupId)))
}

// The entry for `id`, following a helper's moves: a helped profile's id is its
// care base's group id, which changes when the owner moves to a fresh base, and
// the app can still ask for the old id for a moment after the switch. Pure:
// `movedToOf(groupId)` returns where a dropped base went (or null).
async function findEntry (entries, id, movedToOf) {
  if (!id) return null
  const hit = entries.find((e) => e.id === id)
  if (hit) return hit
  const from = (e) => [e.row?.movedFrom, ...(Array.isArray(e.row?.alsoFrom) ? e.row.alsoFrom : [])]
  let cur = id
  for (let hop = 0; hop < 8 && cur; hop++) {
    const next = entries.find((e) => !e.own && from(e).includes(cur))
    if (next) return next
    cur = movedToOf ? await movedToOf(cur) : null
    const direct = cur ? entries.find((e) => e.id === cur) : null
    if (direct) return direct
  }
  return null
}

// findEntry for this phone: an old helping row keeps `movedTo` once dropped.
async function entryById (ctx, entries, id) {
  return findEntry(entries, id, async (g) => (await getPersonal(ctx.localDb, 'helping:' + g))?.movedTo || null)
}

async function activeId (ctx) {
  return (await ctx.localDb.get(ACTIVE_KEY).catch(() => null))?.value?.id ?? null
}

// The profile the app shows: the chosen one if it can still be opened, else the first.
async function activeEntry (ctx, entries) {
  const list = entries || await careEntries(ctx)
  const id = await activeId(ctx)
  return list.find((e) => e.id === id) || list[0] || null
}

async function setActive (ctx, id) {
  await ctx.localDb.put(ACTIVE_KEY, { id, updatedAt: Date.now() })
}

// remind:local, device-local (wire section 4): { [id]: { on }, updatedAt }.
async function remindMap (ctx) {
  const v = (await ctx.localDb.get(REMIND_KEY).catch(() => null))?.value || {}
  const { updatedAt, ...map } = v
  return map
}
function remindOn (map, entry) {
  const r = map[entry.id]
  if (r && typeof r.on === 'boolean') return r.on
  return entry.own // own on, helped off, by default
}
async function setRemind (ctx, id, on) {
  await ctx.localDb.put(REMIND_KEY, { ...(await remindMap(ctx)), [id]: { on: !!on }, updatedAt: Date.now() })
}

module.exports = { findEntry, entryById, ownProfileRow, helpingRows, helpingRow, helpingInfo, careEntries, activeEntry, setActive, remindMap, remindOn, setRemind, viewGet }
