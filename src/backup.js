// A backup file of the people this phone looks after, and opening one on a new phone
// (audit CARE-09). The locked file itself: src/backupFile.js.
//
// The payload holds what people entered and no secret keys, so a restored care log is a
// new one with the same content (two phones writing with one key would damage it):
//   { app, version, madeAt, me, profiles: [{
//       kind, name, stage, zone, createdAt, voice, connected,
//       items:  [{ itemId, type, name, detail, schedule, active, moves }],
//       marks:  [{ key: 'yyyymmdd:itemId:slot', status, marks: [{ by, at }], adhoc }],
//       people: { [device]: name } }] }
// `by` is 'owner', or the helper's device. `connected` names the helpers and family who
// have to be invited again. A profile is told apart by `createdAt`, which stays the same
// when the care log moves to a new base, on a helper's phone and in a restored one.
//
// Opening writes only rows that every version knows. Helpers come back as removed
// members, so the record still says who gave what.

const b4a = require('b4a')
const { signValue } = require('@peerloom/core/records')
const wire = require('./careWire')
const { WIRE_VERSION } = require('./careRow')
const { marksOf, rowOf } = require('./marks')
const { readPeople } = require('./people')
const { listPersonal } = require('./deviceLink')
const profiles = require('./careProfiles')
const file = require('./backupFile')

const { fail, NEWER, DAMAGED } = file
const LAST = 'local:backup:last:' // + entry id: { at, length }
const LATER = 'local:backup:later:' // + entry id: { until }
const UNFINISHED = 'local:backup:opening' // { groupId } while one is being opened
const LOG_RANGE = { gt: 'log:', lt: 'log:~' }
const BATCH = 200
const DAY = 24 * 60 * 60 * 1000
const FIRST_AFTER = 7 * DAY
const AGAIN_AFTER = 30 * DAY
const LATER_FOR = 14 * DAY

const pubkeyHex = (ctx) => b4a.toString(ctx.identity.publicKey, 'hex')
const viewGet = profiles.viewGet
async function rows (base, range) {
  const out = []
  for await (const { key, value } of base.view.createReadStream(range)) if (value && value.deleted !== true) out.push({ key, value })
  return out
}
const local = async (ctx, key) => (await ctx.localDb.get(key).catch(() => null))?.value ?? null

// --- making one -------------------------------------------------------------------

// The entries a backup from this phone holds: everyone it looks after, or only the
// person it helps (`care`).
async function entriesFor (ctx, care) {
  const all = await profiles.careEntries(ctx)
  const list = care ? [await profiles.entryById(ctx, all, care)].filter((e) => e && !e.own) : all.filter((e) => e.own)
  if (!list.length) throw new Error(care ? 'unknown profile' : 'no profile yet')
  if (list.some((e) => !e.base)) throw new Error('the care log is not open yet')
  return list
}

async function readProfile (ctx, entry, voice) {
  const profile = await viewGet(entry.base, 'profile')
  if (!profile) throw new Error('the care log is not open yet')
  const { personOf, nameOf } = await readPeople(ctx, entry, profile)
  const people = {}
  const marks = []
  for (const { key, value } of await rows(entry.base, LOG_RANGE)) {
    const list = marksOf(value).map((m) => ({ by: personOf(m.by), at: m.at }))
    if (!list.length) continue
    for (const { by } of list) if (by !== 'owner' && nameOf(by)) people[by] = nameOf(by)
    marks.push({ key: key.slice('log:'.length), status: value.status, marks: list, ...(value.adhoc === true ? { adhoc: true } : {}) })
  }
  const items = (await rows(entry.base, wire.ITEM_RANGE)).map(({ value: { itemId, type, name, detail, schedule, active, moves } }) => ({ itemId, type, name, detail, schedule, active, moves }))
  const connected = []
  for await (const { value } of entry.base.view.createReadStream(wire.MEMBER_RANGE)) {
    if (wire.roleOf(value) === 'helper' && !value.via && value.displayName) connected.push(value.displayName)
  }
  if (entry.own) for (const s of await listPersonal(ctx.localDb, 'view:' + entry.id + ':')) if (s && !s.revoked && s.label) connected.push(s.label)
  const { kind, name, stage, zone, createdAt } = profile
  return { kind, name, stage, zone, createdAt, voice, connected, items, marks, people }
}

// Returns the file's text. It is opened once here, so a file that would not open is
// never handed out.
async function make (ctx, { password, care, me, voiceOf }) {
  const list = []
  let ownerName = me
  for (const entry of await entriesFor(ctx, care)) {
    list.push(await readProfile(ctx, entry, entry.own ? await voiceOf(entry.id) : undefined))
    if (!entry.own) for await (const { value } of entry.base.view.createReadStream(wire.MEMBER_RANGE)) if (wire.roleOf(value) === 'owner') ownerName = value.displayName || ''
  }
  const payload = { app: 'pearcare', version: 1, madeAt: Date.now(), me: ownerName, profiles: list }
  const text = file.seal(payload, password)
  if (text.length > file.MAX_FILE_CHARS) throw fail('TOO_LARGE', 'The care log is too long for a backup file. Link a second phone instead.')
  if (JSON.stringify(file.open(text, password)) !== JSON.stringify(payload)) throw new Error('the backup could not be read back')
  return text
}

// The file was sent or saved.
async function done (ctx, { care }) {
  for (const e of await entriesFor(ctx, care)) {
    await ctx.localDb.put(LAST + e.id, { at: Date.now(), length: e.base.length })
    await ctx.localDb.del(LATER + e.id).catch(() => {})
  }
}

// --- the card that asks for one ------------------------------------------------------

async function entryOf (ctx, care) {
  const all = await profiles.careEntries(ctx)
  return care ? profiles.entryById(ctx, all, care) : profiles.activeEntry(ctx, all)
}

// { lastAt, ask }: when `care` (or the person shown) was last in a backup from this phone, and
// whether Today should ask for one: 'first', 'again' or null. Nobody with a second phone
// linked is asked, both have everything.
//   linked  the person has another phone of their own (for an own profile)
async function status (ctx, { care, linked, now = Date.now() }) {
  const entry = await entryOf(ctx, care)
  if (!entry || !entry.base) return { lastAt: null, ask: null }
  const last = await local(ctx, LAST + entry.id)
  const lastAt = last ? last.at : null
  const out = (ask) => ({ lastAt, ask })
  if (!entry.own) {
    let owners = 0
    for await (const { value } of entry.base.view.createReadStream(wire.MEMBER_RANGE)) if (wire.roleOf(value) === 'owner') owners++
    linked = owners > 1
  }
  if (linked || now < ((await local(ctx, LATER + entry.id))?.until || 0)) return out(null)
  if (last) return out(now - last.at >= AGAIN_AFTER && entry.base.length !== last.length ? 'again' : null)
  if (now - (entry.row.createdAt || entry.row.joinedAt || now) < FIRST_AFTER) return out(null)
  const items = await rows(entry.base, wire.ITEM_RANGE)
  return out(items.some(({ value }) => value.type === 'pill' || value.type === 'check') ? 'first' : null)
}

async function later (ctx, { care, now = Date.now() } = {}) {
  const entry = await entryOf(ctx, care)
  if (entry) await ctx.localDb.put(LATER + entry.id, { until: now + LATER_FOR })
}

// --- opening one ---------------------------------------------------------------------

// Every row of one restored profile, signed by this phone. The rules every phone
// applies are asked first, so nothing is written from a file they would refuse.
function rowsOf (ctx, p, now) {
  const me = pubkeyHex(ctx)
  const device = (by) => (by === 'owner' ? me : by)
  const out = []
  const put = (key, value) => {
    const row = signValue({ ...value, v: WIRE_VERSION, signer: me, updatedAt: now, after: 0 }, ctx.identity.secretKey)
    if (wire.careDecision(key, row, undefined, { signerMember: { role: 'owner' }, anyMember: key !== wire.memberKey(me) }) !== 'accept') throw fail('DAMAGED', DAMAGED)
    out.push({ type: 'put', key, value: row })
  }
  const some = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
  put(wire.memberKey(me), { pubkey: me, role: 'owner', addedBy: me, addedAt: now })
  put('profile', some({ kind: p.kind, name: p.name, stage: p.stage, zone: p.zone, createdAt: p.createdAt }))
  for (const [pubkey, displayName] of Object.entries(p.people)) {
    if (pubkey !== me) put(wire.memberKey(pubkey), { pubkey, role: 'helper', addedBy: me, addedAt: now, displayName, removed: true })
  }
  // `since` now: nobody knows what was given between the backup and today, so those
  // days do not count as missed.
  for (const i of p.items) put(wire.itemKey(i.itemId), some({ ...i, since: now, by: me }))
  for (const m of p.marks) {
    const marks = m.marks.map(({ by, at }) => ({ by: device(by), at }))
    const row = rowOf(marks, me, null, m.adhoc === true)
    put('log:' + m.key, m.status === 'done' ? row : { ...row, status: m.status })
  }
  return out
}

// A care log that was being filled when the app was closed: nothing points at it.
async function dropUnfinished (ctx) {
  const left = await local(ctx, UNFINISHED)
  if (!left) return
  await ctx.destroyGroup(left.groupId).catch(() => {})
  await ctx.localDb.del('groups:joined:' + left.groupId).catch(() => {})
  await ctx.localDb.del(UNFINISHED)
}

// Adds every person in the file that is not on this phone yet.
//   addProfile(group, { kind, createdAt })  points an own profile at a care log
// Returns { madeAt, me, added: [{ profileId, name, kind, voice }], here: [{ name, kind }],
// connected: [name], empty }. `empty` is the profileId of a "Myself" with nothing in it
// that the one in the file takes the place of, or null.
async function open (ctx, { text, password, addProfile }) {
  const payload = file.open(text, password)
  if (payload.version > 1) throw fail('NEWER', NEWER)
  await dropUnfinished(ctx)
  const known = []
  const isEmpty = async (base) => !!base && !(await rows(base, wire.ITEM_RANGE)).length && !(await rows(base, LOG_RANGE)).length
  for (const e of await profiles.careEntries(ctx)) {
    const createdAt = e.base ? (await viewGet(e.base, 'profile'))?.createdAt : null
    known.push({ createdAt, self: e.own && e.kind === 'self', id: e.id, empty: e.own && e.kind === 'self' && await isEmpty(e.base) })
  }
  const now = Date.now()
  const todo = []
  const out = { madeAt: payload.madeAt, me: payload.me || '', added: [], here: [], connected: [], empty: null }
  for (const p of payload.profiles) {
    // One "Myself" per phone (profile:create).
    const self = p.kind === 'self' ? known.find((k) => k.self) : null
    if (known.some((k) => k.createdAt === p.createdAt) || (self && !self.empty)) out.here.push({ name: p.name, kind: p.kind })
    else {
      todo.push({ p, ops: rowsOf(ctx, p, now) })
      if (self) out.empty = self.id
    }
  }
  for (const { p, ops } of todo) {
    const g = await ctx.createGroup({ name: 'care' })
    await ctx.localDb.put(UNFINISHED, { groupId: g.groupId })
    try {
      const base = ctx.bases.get(g.groupId)
      for (let i = 0; i < ops.length; i += BATCH) await base.append(ops.slice(i, i + BATCH))
      await base.update()
    } catch (e) {
      await dropUnfinished(ctx).catch(() => {})
      throw e
    }
    const profileId = await addProfile(g, { kind: p.kind })
    await ctx.localDb.del(UNFINISHED)
    out.added.push({ profileId, name: p.name, kind: p.kind, voice: p.voice })
    for (const n of p.connected) if (!out.connected.includes(n)) out.connected.push(n)
  }
  return out
}

module.exports = { make, done, status, later, open }
