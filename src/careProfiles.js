// The care profiles this phone can open (sharing slice step 4).
//
//   own      a profile this person looks after as an owner: a personal base
//            profile:{profileId} row that is not archived. There can be
//            several (themselves, Mum; proposals/2026-11-30-caring-for-
//            someone-else.md)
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
const { joinerState, pickAnchor } = require('./helpWire')
const { listPersonal, getPersonal } = require('./deviceLink')
const { isZone } = require('./zone')

const ACTIVE_KEY = 'local:active'
const REMIND_KEY = 'remind:local'

const pubkeyHex = (ctx) => b4a.toString(ctx.identity.publicKey, 'hex')

async function viewGet (base, key) {
  try { return (await base.view.get(key))?.value ?? null } catch { return null }
}

// The person's own profiles: every profile row that is not archived, oldest first.
async function ownProfiles (ctx) {
  const rows = await listPersonal(ctx.localDb, 'profile:')
  rows.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
  return rows.filter((r) => r && r.profileId && !r.archived)
}

// The first own profile (or null): "does this phone have a profile at all".
async function ownProfileRow (ctx) {
  return (await ownProfiles(ctx))[0] || null
}

// The own profile whose care base is `groupId`, or the base it moved from.
async function ownProfileFor (ctx, groupId) {
  if (!groupId) return null
  return (await ownProfiles(ctx)).find((r) => r.groupId === groupId || r.movedFrom === groupId) || null
}

// The own profile with this profileId (or null).
async function ownProfileById (ctx, profileId) {
  if (!profileId) return null
  return (await ownProfiles(ctx)).find((r) => r.profileId === profileId) || null
}

// The own profile a method acts on: the one named by `care` (a profileId), or
// the one the app shows if it is an own profile, or the first own profile.
async function ownTarget (ctx, care) {
  if (care) {
    const r = await ownProfileById(ctx, String(care))
    if (!r) throw new Error('unknown profile')
    return r
  }
  const entries = await careEntries(ctx)
  const act = await activeEntry(ctx, entries)
  if (act && act.own) return act.row
  return entries.find((e) => e.own)?.row || null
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

// A helping: or follow: row reaches every own device through the personal
// base, but only the device that joined (the row's signer) asked, was
// admitted and talks to the owner about it. The others open the base to read
// (src/ownDevices.js, proposals/2026-12-04-helping-follows-your-devices.md).
// A row with no signer key is treated as this device's own.
function madeHere (ctx, row) {
  return !!row && (!row.pubkey || row.pubkey === pubkeyHex(ctx))
}

// Where this phone stands with one person it (or another own device) asked
// to help. On another own device the state is 'other' while the device that
// joined is a current helper, else 'other-pending'; either way read only.
// Once the owner admits this device on that helper's voucher (proposals/
// 2026-12-04-helper-linked-device-writes.md) it is 'helping' too, with
// `linked: true`: it marks things, but stopping is done on the device that
// joined.
async function helpingInfo (ctx, row) {
  const base = ctx.bases.get(row.groupId)
  const here = madeHere(ctx, row)
  const member = base ? await viewGet(base, wire.memberKey(here ? pubkeyHex(ctx) : row.pubkey)) : null
  const profile = base ? await viewGet(base, 'profile') : null
  let state = here
    ? joinerState({ row, member, writable: !!(base && base.writable) })
    : (member && wire.roleOf(member) === 'helper' && member.removed !== true ? 'other' : 'other-pending')
  // 'lost': the device that joined was removed from this person's devices,
  // and none of the others is admitted to take over from it (proposals/2026-
  // 12-04-removing-a-helper-device-from-another.md). Nothing can tell the
  // owner, so the person is asked to get a new invite.
  if (state === 'other' && base && !member.via && await makerRemoved(ctx, row.pubkey)) {
    const own = await ownDeviceSet(ctx)
    const members = []
    for await (const { value } of base.view.createReadStream(wire.MEMBER_RANGE)) members.push(value)
    if (!pickAnchor({ maker: row.pubkey, inv: row.inv, members, own })) state = 'lost'
  }
  if (state === 'other' && base && base.writable) {
    const mine = await viewGet(base, wire.memberKey(pubkeyHex(ctx)))
    if (wire.roleOf(mine) === 'helper' && mine.via === row.pubkey) state = 'helping'
  }
  return {
    id: row.groupId,
    own: false,
    linked: !here,
    groupId: row.groupId,
    state,
    name: profile?.name || row.ownerName || '',
    kind: profile?.kind || 'self',
    zone: zoneFor(false, profile),
    displayName: row.displayName || '',
    base,
    row,
  }
}

// Was the device `pk` removed from this person's devices (a device: row)?
async function makerRemoved (ctx, pk) {
  const r = await getPersonal(ctx.localDb, 'device:' + pk)
  return !!(r && r.device === pk && r.removed === true)
}

// This device and the person's other active devices.
async function ownDeviceSet (ctx) {
  const out = new Set([pubkeyHex(ctx)])
  for (const r of await listPersonal(ctx.localDb, 'device:')) {
    if (r && r.removed !== true && r.pubkey === r.device && typeof r.device === 'string') out.add(r.device)
  }
  return out
}

// The time zone a profile's times are in, when it is not simply this phone's
// clock (`zone` on the profile row, added 2026-12-29): someone this person looks
// after or helps. Your own reminders follow your phone, and so does a profile
// whose owner has a version without zones.
const zoneFor = (own, profile) => (profile && isZone(profile.zone) && !(own && profile.kind === 'self') ? profile.zone : null)

// Every profile this phone can open now, own first.
async function careEntries (ctx) {
  const out = []
  for (const own of await ownProfiles(ctx)) {
    // After a move made on another own device (src/ownDevices.js), this phone
    // keeps using the old base until it may write on the new one, as a helper
    // does; its rows written there meanwhile are copied over afterwards.
    let groupId = own.groupId
    const nb = ctx.bases.get(own.groupId)
    const ob = own.movedFrom ? ctx.bases.get(own.movedFrom) : null
    if (ob && ob.writable && !(nb && nb.writable)) groupId = own.movedFrom
    const base = ctx.bases.get(groupId)
    const profile = base ? await viewGet(base, 'profile') : null
    out.push({ id: own.profileId, own: true, groupId, kind: profile?.kind || own.kind, name: profile?.name || '', stage: profile?.stage || null, zone: zoneFor(true, profile), base, row: own })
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

module.exports = { zoneFor, madeHere, findEntry, entryById, ownProfiles, ownProfileRow, ownProfileFor, ownProfileById, ownTarget, helpingRows, helpingRow, helpingInfo, careEntries, activeEntry, setActive, remindMap, remindOn, setRemind, viewGet }
