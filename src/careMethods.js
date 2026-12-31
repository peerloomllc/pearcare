// PearCare IPC method table, plugged into the @peerloom/core engine. The RN shell
// forwards { id, method, args } from the WebView UI; init is a core builtin.
//
// The personal base lists the person's own profiles (themselves, someone they
// look after; proposals/2026-11-30-caring-for-someone-else.md), and each
// profile has its own care base with member rows
// (proposals/2026-11-28-wire-protocol.md).

const b4a = require('b4a')
const { signValue } = require('@peerloom/core/records')
const { newEntityId } = require('@peerloom/core/ids')
const wire = require('./careWire')
const { putRow: putCare } = require('./careRow')
const viewWire = require('./viewWire')
const { freeDays, projectDay, projectTasks, sameEntries } = require('./shareProjection')
const { encodeSeeLink } = require('./shareLink')
const { dayOccurrences, answeredKeys, addDays, ymdOf, slotOf, isAfterDone, afterDoneOccurrence, plannedSince, isLate } = require('./schedule')
const { decideDid, adhocEntries } = require('./didIt')
const { marksOf, addMark, takeBack, markState, givenTwice } = require('./marks')
const { readPeople } = require('./people')
const { isZone, offsetIn, clockIn, instantIn } = require('./zone')
const { VOICE_IDS, DEFAULT_VOICE } = require('./voices')
const { putPersonal, getPersonal, listPersonal, getDeviceLink, provisionMnemonic, currentDeviceLink } = require('./deviceLink')
const follow = require('./follow')
const profiles = require('./careProfiles')
const helpers = require('./helpers')
const seeders = require('./seeders')
const relay = require('./relay')
const ownDevices = require('./ownDevices')
const move = require('./careMove')
const backup = require('./backup')

const pubkeyHex = (ctx) => b4a.toString(ctx.identity.publicKey, 'hex')

// Personal-base rows are signed with `pubkey` as the signer field.
function signPersonal (ctx, value) {
  return signValue({ ...value, v: 1, pubkey: pubkeyHex(ctx), updatedAt: Date.now() }, ctx.identity.secretKey)
}

const normYmd = (s) => {
  const t = String(s || '').replace(/-/g, '')
  return /^\d{8}$/.test(t) ? t : null
}
const cleanText = (s, max) => String(s == null ? '' : s).trim().slice(0, max)
// The movement item's own list of prompts (wire: item.moves, additive). Up to
// 20 distinct non-empty lines of 120 characters; an empty list means "use the
// built-in ones" and is stored as no field at all.
function cleanMoves (list) {
  if (!Array.isArray(list)) return undefined
  const out = []
  for (const m of list) {
    const t = cleanText(m, 120)
    if (t && !out.includes(t)) out.push(t)
    if (out.length >= 20) break
  }
  return out.length ? out : undefined
}

function cleanSchedule (s) {
  if (s && s.afterDone !== undefined && s.afterDone !== null) {
    const a = s.afterDone
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error('bad repeat interval')
    const unit = String(a.unit || '')
    const value = Number(a.value)
    if (!wire.AFTER_DONE_UNITS.includes(unit)) throw new Error('bad repeat unit')
    if (!Number.isInteger(value) || value < 1 || value > wire.AFTER_DONE_LIMITS[unit]) throw new Error('bad repeat interval')
    const afterDone = { value, unit }
    if (a.firstAt !== undefined && a.firstAt !== null) {
      const firstAt = Math.round(Number(a.firstAt))
      if (!Number.isFinite(firstAt) || firstAt <= 0) throw new Error('bad first due time')
      afterDone.firstAt = firstAt
    }
    return { times: [], afterDone }
  }
  const times = Array.isArray(s?.times) ? s.times : []
  const ok = [...new Set(times.filter((t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t)))].sort()
  const out = { times: ok }
  if (Array.isArray(s?.days) && s.days.length) out.days = [...new Set(s.days.filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))].sort()
  return out
}

// --- profile lookup -------------------------------------------------------

// The person's own profiles and helped ones are in src/careProfiles.js.

// The care log a method acts on: the profile with this id (own profileId or a
// helped care base's group id), or the one the app shows now.
async function requireCare (ctx, careId) {
  const entries = await profiles.careEntries(ctx)
  const entry = careId ? await profiles.entryById(ctx, entries, careId) : await profiles.activeEntry(ctx, entries)
  if (!entry) throw new Error(careId ? 'unknown profile' : 'no profile yet')
  const base = ctx.bases.get(entry.groupId)
  if (!base) throw new Error('the care log is not open yet')
  return { row: entry.row, base, groupId: entry.groupId, own: entry.own, entry }
}

// An own profile's care log (sharing is the owner's only): `care` (a
// profileId), else the one the app shows, else the first.
async function requireOwnCare (ctx, care) {
  const row = await profiles.ownTarget(ctx, care)
  if (!row) throw new Error('no profile yet')
  const base = ctx.bases.get(row.groupId)
  if (!base) throw new Error('the care log is not open yet')
  return { row, base, groupId: row.groupId, own: true }
}

// The care log holding this item: the active one first, then the others. A
// notification tap knows only the item, so log:mark finds its profile this way.
async function careForItem (ctx, itemId) {
  const entries = await profiles.careEntries(ctx)
  const active = await profiles.activeEntry(ctx, entries)
  const order = active ? [active, ...entries.filter((e) => e !== active)] : entries
  for (const e of order) {
    const base = ctx.bases.get(e.groupId)
    if (base && await viewGet(base, wire.itemKey(itemId))) return { row: e.row, base, groupId: e.groupId, own: e.own, entry: e }
  }
  // Nowhere: a tap for an item deleted, or a profile stopped or left since.
  // Filing it under the profile shown would put a stray row in someone else's
  // log (audit 2026-11-30), so the caller refuses it.
  return null
}

async function careForItemOrThrow (ctx, itemId) {
  const found = await careForItem(ctx, itemId)
  if (!found) throw new Error('no such item')
  return found
}

async function viewGet (base, key) { return (await base.view.get(key))?.value ?? null }

async function readItems (base) {
  const out = []
  for await (const { value } of base.view.createReadStream(wire.ITEM_RANGE)) if (value && !value.deleted) out.push(value)
  return out
}

// Log rows of a date range, by date: { yyyymmdd: { key: row } }.
async function readLogDays (base, fromYmd, toYmd) {
  const out = {}
  for await (const { key, value } of base.view.createReadStream(wire.logRange(fromYmd, toYmd))) {
    if (!value || value.deleted || !value.status) continue
    const k = wire.parseLogKey(key)
    if (!k) continue
    if (!out[k.date]) out[k.date] = {}
    out[k.date][key] = value
  }
  return out
}

// Who marked what: the log rows of `days` days up to and including `ymd`, plus
// the day before them, and for an answered dose
//   marks(key) -> { marks: [{ at, me, name }], twice? }  twice: the marks when
//   two people gave a pill (src/marks.js). Names only when the record has more
//   than one person.
async function readMarks (ctx, entry, items, ymd, days = 1) {
  const rows = await readLogDays(entry.base, addDays(ymd, -days), ymd)
  const people = await readPeople(ctx, entry, await viewGet(entry.base, 'profile'))
  const who = (m) => (people.several ? people.who(m) : { at: m.at })
  const all = Object.assign({}, ...Object.values(rows))
  const twice = {}
  if (people.several) for (let i = 0; i < days; i++) Object.assign(twice, givenTwice(items, addDays(ymd, -i), all, people.personOf))
  const marks = (key) => ({ marks: marksOf(all[key]).map(who), ...(twice[key] ? { twice: twice[key].map(who) } : {}) })
  return { rows, marks, twice }
}

// Latest non-deleted completion (by `at`) for each active afterDone item.
// Scans reverse from newest date and keeps going two calendar days past the
// earliest first-hit date so peers in different timezones still find the true
// maximum `at`. Does no reads when the plan has no afterDone items.
async function readLatestAfterDone (base, items) {
  const need = new Set((items || []).filter(isAfterDone).map((i) => i.itemId))
  const out = {}
  if (!need.size) return out
  const firstDate = {}
  let cutoff = null
  for await (const { key, value } of base.view.createReadStream({ gt: 'log:', lt: 'log:~', reverse: true })) {
    const k = wire.parseLogKey(key)
    if (!k) continue
    if (cutoff && k.date <= cutoff) break
    if (!need.has(k.itemId) || !value || value.deleted === true || !value.status) continue
    if (!firstDate[k.itemId]) {
      firstDate[k.itemId] = k.date
      if (Object.keys(firstDate).length === need.size) {
        const minDate = Object.values(firstDate).sort()[0]
        cutoff = addDays(minDate, -2)
      }
    }
    const at = Number.isFinite(value.at) && value.at > 0 ? value.at : null
    if (at != null && (!out[k.itemId] || at > out[k.itemId].at)) {
      out[k.itemId] = { at, status: value.status, date: k.date, slot: k.slot }
    }
  }
  return out
}

const profileOf = async (care) => (care.base ? await viewGet(care.base, 'profile') : null)

// --- marks made on this phone (src/marks.js) -----------------------------------
//
// Kept for two days as local:mark:{log key} = { by, at, adhoc? }, so a mark that another
// phone's row replaced without knowing it is added back (keepMarks).
const MY_MARK = 'local:mark:'
const KEEP_MARK_MS = 2 * 24 * 60 * 60 * 1000

async function putDone (ctx, groupId, key, row, mark, personOf) {
  const next = addMark(row, mark, personOf)
  if (next) await putCare(ctx, groupId, key, next)
  await ctx.localDb.put(MY_MARK + key, mark)
}

// Runs when the plan or Today is read, so on every open and every change that
// arrives. One at a time.
let _keeping = null
function keepMarks (ctx) {
  if (!_keeping) _keeping = keepMarksOnce(ctx).catch(() => {}).finally(() => { _keeping = null })
  return _keeping
}
async function keepMarksOnce (ctx) {
  const mine = []
  for await (const { key, value } of ctx.localDb.createReadStream({ gt: MY_MARK, lt: MY_MARK + '~' })) mine.push({ key: key.slice(MY_MARK.length), mark: value })
  const dates = []
  for (const { key, mark } of mine) {
    const forget = () => ctx.localDb.del(MY_MARK + key).catch(() => {})
    const k = wire.parseLogKey(key)
    if (!k || !mark || !(mark.at > Date.now() - KEEP_MARK_MS)) { await forget(); continue }
    const care = await careForItem(ctx, k.itemId)
    const row = care && care.base.writable ? await viewGet(care.base, key) : null
    if (!row) continue
    const { personOf } = await readPeople(ctx, care.entry, null)
    const state = markState(row, mark, personOf)
    if (state === 'gone') await forget()
    if (state !== 'lost') continue
    await putCare(ctx, care.groupId, key, addMark(row, mark, personOf))
    dates.push(k.date)
  }
  if (dates.length) await refreshShares(ctx, dates)
}

const publicItem = (it) => {
  const out = { itemId: it.itemId, type: it.type, name: it.name, detail: it.detail || '', schedule: it.schedule, active: it.active !== false }
  if (Array.isArray(it.moves) && it.moves.length) out.moves = it.moves
  return out
}

// The phone owner's own name (proposals/2026-11-30-owner-name-onboarding.md):
// personal row pref:me, else the "Myself" profile's name, else ''.
async function ownerName (ctx) {
  const row = await getPersonal(ctx.localDb, 'pref:me')
  if (row && typeof row.name === 'string') return row.name
  const self = (await profiles.ownProfiles(ctx)).find((r) => r.kind === 'self')
  const base = self ? ctx.bases.get(self.groupId) : null
  const p = base ? await viewGet(base, 'profile').catch(() => null) : null
  return p?.name || ''
}
async function putOwnerName (ctx, name) {
  await putPersonal(ctx, 'pref', 'pref:me', signPersonal(ctx, { name: cleanText(name, 80) }))
}

// The owner's name on this phone's member row, on the records of people they look
// after. On their own record the profile has it.
async function nameOwner (ctx) {
  const name = await ownerName(ctx)
  const me = pubkeyHex(ctx)
  for (const row of name ? await profiles.ownProfiles(ctx) : []) {
    const base = row.kind !== 'self' ? ctx.bases.get(row.groupId) : null
    const cur = base && base.writable ? await viewGet(base, wire.memberKey(me)) : null
    if (wire.roleOf(cur) !== 'owner' || cur.displayName === name) continue
    const { sig, signer, updatedAt, v, ...rest } = cur
    await putCare(ctx, row.groupId, wire.memberKey(me), { ...rest, displayName: name })
  }
}
const PHONE_ZONE = 'local:phoneZone'

// Profile kinds setup offers.
const PROFILE_KINDS = ['self', 'other', 'pet', 'child']

async function prefFor (ctx, profileId) {
  const p = await getPersonal(ctx.localDb, 'pref:' + profileId)
  return { voice: VOICE_IDS.includes(p?.voice) ? p.voice : DEFAULT_VOICE }
}

// --- viewer shares ("Can see", wire sections 2, 3c, 4, 5 and 8) --------------
//
// Each share is its own view base. The owner's list of shares lives in the
// personal base as view:{profileId}:{shareId} rows (shareId = the view base's
// group id; the viewer's pubkey is not known when the invite is made). Owner
// devices keep share:meta and today's day: row current from the care base.

// The screen's local date. Only the UI knows the phone's timezone, so it sends
// its date and, with it, its UTC offset (Date#getTimezoneOffset, minutes) on
// today:get, share:refresh and share:create. With the offset, "today" follows
// the clock even when the screen has not asked for hours (Stay connected
// overnight, audit 2026-11-30); without one, the last date the UI sent, then
// the worklet's own clock.
let lastDate = null
let lastTz = null
function noteClock (ymd, tz) {
  if (ymd) lastDate = ymd
  if (Number.isFinite(tz) && Math.abs(tz) <= 16 * 60) lastTz = tz
}
function utcYmd (ms) {
  const d = new Date(ms)
  return String(d.getUTCFullYear()) + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0')
}
const currentYmd = () => (lastTz != null ? utcYmd(Date.now() - lastTz * 60000) : lastDate || ymdOf(Date.now()))
// Today on the clock a profile's times are in.
const todayIn = (zone) => (zone ? clockIn(zone, Date.now()).date : currentYmd())

const viewRowKey = (profileId, shareId) => 'view:' + profileId + ':' + shareId

async function listShares (ctx, profileId) {
  const rows = await listPersonal(ctx.localDb, 'view:' + profileId + ':')
  rows.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
  return rows
}

// The care base's current owner devices, copied into share:meta.owners.
async function ownerDevices (careBase) {
  const out = []
  for await (const { value } of careBase.view.createReadStream(wire.MEMBER_RANGE)) {
    if (wire.roleOf(value) === 'owner') out.push(value.pubkey)
  }
  return out.sort()
}

async function readLogRows (base, ymd) {
  const out = {}
  for await (const { key, value } of base.view.createReadStream(wire.logRange(ymd, ymd))) {
    if (value && !value.deleted && value.status) out[key] = value
  }
  return out
}

function cleanAlerts (a) {
  if (!a) return undefined
  const g = Number.isInteger(a?.graceMinutes) ? a.graceMinutes : viewWire.DEFAULT_GRACE_MINUTES
  return { pills: true, graceMinutes: Math.max(viewWire.GRACE_MIN, Math.min(viewWire.GRACE_MAX, g)) }
}

// The share:meta a share should have now. Only the fields that change are
// compared on refresh (name, owners), so an unchanged share writes nothing.
async function metaFor (ctx, care, share) {
  const profile = await viewGet(care.base, 'profile')
  const meta = {
    ownerName: profile?.name || '',
    ...(isZone(profile?.zone) ? { zone: profile.zone } : {}),
    profileKind: care.row.kind,
    scope: share.scope,
    owners: await ownerDevices(care.base),
    createdAt: share.createdAt,
  }
  if (share.scope === 'daily' && share.names === true) meta.names = true
  if (share.alerts) meta.alerts = share.alerts
  const free = freeDays(await readItems(care.base), share.scope)
  if (free.length) meta.free = free
  // The viewer fetches from these seeders when the owner turned it on.
  if (share.seeder === true) {
    const list = await seeders.ownSeeders(ctx.localDb)
    if (list.length) meta.seeders = list
  }
  return meta
}

const metaChanged = (cur, next) => !cur ||
  JSON.stringify(cur.seeders || []) !== JSON.stringify(next.seeders || []) ||
  cur.ownerName !== next.ownerName ||
  cur.zone !== next.zone ||
  JSON.stringify(cur.owners) !== JSON.stringify(next.owners) ||
  JSON.stringify(cur.free || []) !== JSON.stringify(next.free || []) ||
  JSON.stringify(cur.alerts || null) !== JSON.stringify(next.alerts || null)

// Bring one share's view base up to date for the given dates. Writes only what
// changed, and only from a device that can write to that base.
// A share whose view base cannot flush a write (it references entries from a
// device that was wiped before they arrived; DECISIONS 2026-11-30, the Autobase
// append patch) stops updating its viewer. After a write, Autobase still holding
// one of ours means it is waiting; a local note says since when, and after a
// minute the share shows as stuck with "Share again".
const STUCK = 'local:shareStuck:'
const STUCK_AFTER_MS = 60 * 1000
function pendingWrites (base) { return base && Array.isArray(base._appending) ? base._appending.length : 0 }
async function noteStuck (ctx, shareId, base) {
  const cur = (await ctx.localDb.get(STUCK + shareId).catch(() => null))?.value
  if (pendingWrites(base) > 0) { if (!cur) await ctx.localDb.put(STUCK + shareId, { since: Date.now() }) }
  else if (cur) await ctx.localDb.del(STUCK + shareId).catch(() => {})
}
async function isStuck (ctx, shareId, now = Date.now()) {
  const cur = (await ctx.localDb.get(STUCK + shareId).catch(() => null))?.value
  return !!(cur && now - cur.since >= STUCK_AFTER_MS)
}

async function refreshShare (ctx, care, share, dates, zone) {
  if (share.revoked) return
  const vb = ctx.bases.get(share.shareId)
  if (!vb || !vb.writable) return
  const cur = await viewGet(vb, viewWire.META_KEY)
  if (cur?.revoked) return
  const next = await metaFor(ctx, care, share)
  if (metaChanged(cur, next)) await putCare(ctx, share.shareId, viewWire.META_KEY, next)
  const items = await readItems(care.base)
  const latest = await readLatestAfterDone(care.base, items)
  const tz = zone ? offsetIn(zone, Date.now()) : lastTz
  for (const date of dates) {
    const entries = projectDay({ items, logs: await readLogRows(care.base, date), date, scope: share.scope, names: share.names === true, lastDone: latest, tz })
    const existing = await viewGet(vb, viewWire.dayKey(date))
    if (existing && sameEntries(existing.entries, entries)) continue
    if (!existing && !entries.length) continue
    await putCare(ctx, share.shareId, viewWire.dayKey(date), { date, entries })
  }
  // Whole-day shares also get tasks and noted entries, in a row of their own.
  if (share.scope === 'daily') {
    for (const date of dates) {
      const entries = projectTasks({ items, logs: await readLogRows(care.base, date), date, names: share.names === true, lastDone: latest, tz })
      const existing = await viewGet(vb, viewWire.tasksKey(date))
      if (existing && sameEntries(existing.entries, entries)) continue
      if (!existing && !entries.length) continue
      await putCare(ctx, share.shareId, viewWire.tasksKey(date), { date, entries })
    }
  }
  await noteStuck(ctx, share.shareId, vb)
}

// Every active share of every own profile, best effort: a share that fails
// never blocks the care log. Always today on each profile's own clock, the
// `back` days before it and `dates`.
async function refreshShares (ctx, dates = [], back = 0) {
  let n = 0
  for (const row of await profiles.ownProfiles(ctx)) {
    const base = ctx.bases.get(row.groupId)
    if (!base) continue
    const care = { row, base, groupId: row.groupId, own: true }
    const shares = (await listShares(ctx, row.profileId)).filter((x) => !x.revoked)
    if (!shares.length) continue
    const zone = profiles.zoneFor(true, await viewGet(base, 'profile'))
    const today = todayIn(zone)
    const ds = [...new Set([today, ...Array.from({ length: back }, (_, i) => addDays(today, -1 - i)), ...dates])]
    for (const share of shares) {
      try { await refreshShare(ctx, care, share, ds, zone); n++ } catch (e) {
        try { console.warn('[pearcare] share refresh failed: ' + e.message) } catch {}
      }
    }
  }
  return n
}

// The own profile that holds share `shareId`.
async function shareOwner (ctx, shareId) {
  for (const row of await profiles.ownProfiles(ctx)) {
    const share = (await listShares(ctx, row.profileId)).find((x) => x.shareId === shareId)
    if (share) return { row, share }
  }
  return null
}

async function publicShare (ctx, share) {
  // Everyone who opened the link, one entry per device, by the name they gave.
  const viewers = []
  const vb = ctx.bases.get(share.shareId)
  if (vb && !share.revoked) {
    const owners = (await viewGet(vb, viewWire.META_KEY))?.owners || []
    const me = pubkeyHex(ctx)
    for await (const { value } of vb.view.createReadStream(wire.MEMBER_RANGE)) {
      if (value && value.pubkey && value.pubkey !== me && !owners.includes(value.pubkey)) viewers.push({ pubkey: value.pubkey, name: value.displayName || '' })
    }
  }
  return {
    shareId: share.shareId,
    label: share.label || '',
    scope: share.scope,
    names: share.names === true,
    alerts: share.alerts || null,
    createdAt: share.createdAt,
    revoked: !!share.revoked,
    revokedAt: share.revokedAt || null,
    stuck: !share.revoked && await isStuck(ctx, share.shareId),
    link: share.revoked ? null : share.link,
    seeder: share.seeder === true,
    viewer: viewers[0] || null,
    viewers,
  }
}

// --- seeder helpers ----------------------------------------------------------

const APP_LABEL = 'PearCare'

// Replace the person's seeder list (personal row `seeders`, synced to all own
// devices), then name it on every own care base's profile row and in every
// share that has the seeder on.
async function setOwnSeeders (ctx, keys) {
  const list = seeders.cleanKeys(keys)
  await putPersonal(ctx, 'seeders', 'seeders', signPersonal(ctx, { list }))
  await refreshSeederProfiles(ctx)
  await refreshShares(ctx)
}

// profile.seeders on each own care base this device can write, so helpers'
// phones fetch from the same seeders. Written only when it differs.
async function refreshSeederProfiles (ctx) {
  const list = await seeders.ownSeeders(ctx.localDb)
  for (const own of await profiles.ownProfiles(ctx)) {
    const base = ctx.bases.get(own.groupId)
    if (!base || !base.writable) continue
    const cur = await viewGet(base, 'profile').catch(() => null)
    if (!cur) continue
    if (JSON.stringify(seeders.cleanKeys(cur.seeders)) === JSON.stringify(list)) continue
    const { sig, signer, updatedAt, v, seeders: _old, ...rest } = cur
    await putCare(ctx, own.groupId, 'profile', list.length ? { ...rest, seeders: list } : rest).catch(() => {})
  }
}

// What this person backs up to their seeders: the personal base, each own care
// base and the shares with the seeder on (bootstrap keys, hex).
async function seededBootstraps (ctx) {
  const out = []
  const dl = currentDeviceLink()
  if (dl && dl.personalBase && dl.personalBase.key) out.push(b4a.toString(dl.personalBase.key, 'hex'))
  for (const own of await profiles.ownProfiles(ctx)) {
    const base = ctx.bases.get(own.groupId)
    if (base) out.push(b4a.toString(base.key, 'hex'))
    for (const sh of await listShares(ctx, own.profileId)) {
      const vb = sh.seeder === true && !sh.revoked ? ctx.bases.get(sh.shareId) : null
      if (vb) out.push(b4a.toString(vb.key, 'hex'))
    }
  }
  return [...new Set(out)]
}

// Ask every seeder this phone is paired with to drop one base after its 7-day
// wait. In the background.
async function dropEverywhere (ctx, bootstrap) {
  const s = seeders.getSeeding(ctx.engine)
  for (const p of await s.paired()) s.drop(p.seederKey, bootstrap).catch(() => {})
}

// Point a new own profile at care base `g`. Returns its profileId.
async function addOwnProfile (ctx, g, { kind }) {
  const profileId = newEntityId()
  await putPersonal(ctx, 'profile', 'profile:' + profileId, signPersonal(ctx, {
    profileId,
    kind,
    careBaseKey: g.bootstrap,
    careEncKey: g.encryptionKey,
    // Also kept so the base can be rejoined through core (its topic comes from
    // groupKey). Additive v1 fields.
    groupId: g.groupId,
    groupKey: g.groupKey,
    createdAt: Date.now(),
  }))
  return profileId
}

// --- methods --------------------------------------------------------------

const { rediscover } = require('./rediscover')

const methods = {
  // Look for the other phones again now (src/rediscover.js).
  'swarm:rediscover': async (_args, ctx) => rediscover(ctx),
  // The shell keeps the swarm up in the background while it stays connected.
  // "Set this phone up again" (a device removed by mistake): forget everything
  // this phone holds so it can be linked again with a new identity. Every base
  // is closed and forgotten, the personal base is stopped and every
  // device-local key is deleted; the shell then deletes the files and the
  // recovery phrase and starts a fresh worklet (shell:erase in app/index.tsx).
  // The database goes first: it is what the app reads at start, so a failed
  // file delete still leaves a phone that starts as a fresh install.
  'data:erase': async (_args, ctx) => {
    try { const dl = await getDeviceLink(ctx); await dl.stop() } catch {}
    let groups = 0
    const joined = []
    try { for await (const { value } of ctx.localDb.createReadStream({ gt: 'groups:joined:', lt: 'groups:joined:~' })) if (value && value.groupId) joined.push(value.groupId) } catch {}
    for (const g of joined) { await ctx.destroyGroup(g).catch(() => {}); groups++ }
    const keys = []
    try { for await (const { key } of ctx.localDb.createReadStream()) keys.push(key) } catch {}
    for (const k of keys) await ctx.localDb.del(k).catch(() => {})
    await ctx.engine.close().catch(() => {})
    return { ok: true, groups, keys: keys.length }
  },

  'swarm:keepAwake': async ({ on } = {}) => {
    const v = require('./swarmAwake').set(on)
    try { console.warn('[pearcare trace] swarm:keepAwake ' + JSON.stringify({ on: v })) } catch {}
    return { on: v }
  },

  // Boot: the shell hands in what secure storage holds (see deviceLink.js).
  'device:provisionMnemonic': async ({ mnemonic = null, storeReadable = true } = {}) => {
    const had = provisionMnemonic(mnemonic, storeReadable)
    return { had, storeReadable: storeReadable !== false }
  },

  // Is there a profile yet, and what does the UI need to show it.
  //   profiles  every profile this phone can open: { id, own, name, kind }
  //   active    the one shown now (or null), with `remind` for this phone
  //   helping   how many people this phone helps or asked to help (any state)
  'care:status': async (_args, ctx) => {
    await getDeviceLink(ctx).catch(() => null)
    // Listen for helper requests (owner) and keep asking (helper) from boot on.
    helpers.ensure(ctx, refreshShares)
    // Mount, announce and admit the person's own devices (src/ownDevices.js).
    ownDevices.ensure(ctx, refreshShares)
    // The top-level profile fields describe the own profile the app shows (or
    // the first own one when a helped profile is shown).
    const row = await profiles.ownTarget(ctx).catch(() => null)
    // How many people this phone follows ("Shared with me"). A phone that only
    // follows has no profile and never goes through setup.
    const following = (await follow.activeFollows(ctx)).length
    const helping = (await profiles.helpingRows(ctx)).length
    const entries = await profiles.careEntries(ctx)
    const act = await profiles.activeEntry(ctx, entries)
    const remind = await profiles.remindMap(ctx)
    const list = entries.map((e) => ({ id: e.id, own: e.own, name: e.name, kind: e.kind }))
    const active = act ? { id: act.id, own: act.own, name: act.name, kind: act.kind, stage: act.stage || null, ready: !!act.base, remind: profiles.remindOn(remind, act), zone: act.zone || null } : null
    const me = await ownerName(ctx).catch(() => '')
    if (!row) return { hasProfile: false, following, helping, profiles: list, active, me }
    const base = ctx.bases.get(row.groupId)
    const profile = base ? await viewGet(base, 'profile') : null
    return {
      hasProfile: true,
      me,
      following,
      helping,
      profiles: list,
      active,
      profileId: row.profileId,
      kind: row.kind,
      name: profile?.name || '',
      stage: profile?.stage || null,
      zone: profiles.zoneFor(true, profile),
      ready: !!base,
      pref: await prefFor(ctx, row.profileId),
      // Whether this own profile rings on this phone (remind:local; on unless
      // turned off, also on a linked own device).
      ownRemind: profiles.remindOn(remind, { id: row.profileId, own: true }),
    }
  },

  // Setup step 1. Creates the personal base (silently), the care base for this
  // profile, its bootstrap owner member row and the profile singleton.
  //   kind  'self' | 'other' | 'pet' | 'child'
  //   add   true: another profile next to the ones this phone has ("Look
  //         after someone else too"), shown at once. Without it, a phone that
  //         has a profile gets that one back (setup stepping back and forth).
  'profile:create': async ({ kind = 'self', name = '', add = false } = {}, ctx) => {
    if (!wire.PROFILE_KINDS.includes(kind)) throw new Error('unknown profile kind')
    if (!PROFILE_KINDS.includes(kind)) throw new Error('unknown kind of profile')
    const all = await profiles.ownProfiles(ctx)
    if (all.length && !add) return { profileId: all[0].profileId, created: false }
    if (kind === 'self' && all.some((r) => r.kind === 'self')) throw new Error('This phone already looks after you.')

    const g = await ctx.createGroup({ name: 'care' })
    const me = pubkeyHex(ctx)
    const now = Date.now()
    await putCare(ctx, g.groupId, wire.memberKey(me), { pubkey: me, role: 'owner', addedBy: me, addedAt: now })
    await putCare(ctx, g.groupId, 'profile', { kind, name: cleanText(name, 80), createdAt: now })

    const profileId = await addOwnProfile(ctx, g, { kind })
    if (add) await profiles.setActive(ctx, profileId)
    // Seeders already chosen back this profile up too; helpers learn them here.
    if ((await seeders.ownSeeders(ctx.localDb)).length) await refreshSeederProfiles(ctx).catch(() => {})
    return { profileId, created: true }
  },

  // "Stop looking after {name}": the profile's personal row is marked archived
  // (its reminders stop at the next sync and other own devices drop it), every
  // share of it stops, and its helpers can no longer write (member row
  // removed, writer revoked). The care base is left as it is, unused. The last
  // own profile cannot be archived.
  'profile:archive': async ({ care } = {}, ctx) => {
    const all = await profiles.ownProfiles(ctx)
    const row = all.find((r) => r.profileId === String(care || ''))
    if (!row) throw new Error('unknown profile')
    if (all.length < 2) throw new Error('This is the only profile on this phone.')
    for (const sh of (await listShares(ctx, row.profileId)).filter((x) => !x.revoked)) {
      await methods['share:revoke']({ shareId: sh.shareId }, ctx).catch(() => {})
    }
    const base = ctx.bases.get(row.groupId)
    if (base && base.writable) {
      const { mintRevokeWriter } = require('./admission')
      for await (const { value } of base.view.createReadStream(wire.MEMBER_RANGE)) {
        if (!value || wire.roleOf(value) !== 'helper' || value.removed === true) continue
        const { sig, signer, updatedAt, v, ...rest } = value
        await putCare(ctx, row.groupId, wire.memberKey(value.pubkey), { ...rest, removed: true })
        if (value.writerKey) await ctx.append(row.groupId, mintRevokeWriter(value.writerKey, { groupId: row.groupId, identity: ctx.identity })).catch(() => {})
      }
    }
    const { sig, pubkey, updatedAt, v, ...keep } = row
    await putPersonal(ctx, 'profile', 'profile:' + row.profileId, signPersonal(ctx, { ...keep, archived: true, archivedAt: Date.now() }))
    // Close it here too. Other own devices drop it through dropStale, but this
    // phone may have made the base itself (no local:ownbase: key), and with
    // groups:joined: left it reopened, announced and replicated on every start
    // (audit 2026-11-30). Its blocks stay on disk; nothing is deleted.
    await ctx.localDb.del('local:ownbase:' + row.groupId).catch(() => {})
    await ctx.localDb.del('groups:joined:' + row.groupId).catch(() => {})
    await ctx.destroyGroup(row.groupId).catch(() => {})
    for await (const { key, value } of ctx.localDb.createReadStream({ gt: move.MARKER, lt: move.MARKER + '~' })) {
      if (!value || value.profileId !== row.profileId) continue
      if (value.from) {
        await ctx.localDb.del('local:ownbase:' + value.from).catch(() => {})
        await ctx.localDb.del('groups:joined:' + value.from).catch(() => {})
        await ctx.destroyGroup(value.from).catch(() => {})
      }
      await ctx.localDb.del(key).catch(() => {})
    }
    if (row.movedFrom) {
      await ctx.localDb.del('local:ownbase:' + row.movedFrom).catch(() => {})
      await ctx.localDb.del('groups:joined:' + row.movedFrom).catch(() => {})
      await ctx.destroyGroup(row.movedFrom).catch(() => {})
    }
    return { ok: true }
  },

  // Show another profile (own or helped). Device-local.
  'care:select': async ({ id } = {}, ctx) => {
    const entries = await profiles.careEntries(ctx)
    const e = await profiles.entryById(ctx, entries, id)
    if (!e) throw new Error('unknown profile')
    await profiles.setActive(ctx, String(e.id))
    return { ok: true }
  },

  // Change the name, or (setup only: no items yet) who the profile is for, when
  // someone steps back in setup and picks another answer.
  //   stage  a child's 'baby' | 'older' (quick picks only)
  //   zone   the time zone of someone looked after, when it is not this phone's
  'profile:update': async ({ name, kind, stage, zone, care } = {}, ctx) => {
    const { base, groupId, row } = await requireOwnCare(ctx, care)
    const cur = await viewGet(base, 'profile')
    if (!cur) throw new Error('profile row missing')
    const { sig, signer, updatedAt, v, ...rest } = cur
    const next = { ...rest }
    if (name !== undefined) next.name = cleanText(name, 80)
    if (stage !== undefined) {
      if (!wire.PROFILE_STAGES.includes(stage)) throw new Error('unknown stage')
      next.stage = stage
    }
    if (zone !== undefined) {
      if (!isZone(zone)) throw new Error('unknown time zone')
      next.zone = zone
    }
    if (kind !== undefined && kind !== cur.kind) {
      if (!PROFILE_KINDS.includes(kind)) throw new Error('unknown kind of profile')
      if ((await readItems(base)).length) throw new Error('This profile already has reminders.')
      if (kind === 'self' && (await profiles.ownProfiles(ctx)).some((r) => r.kind === 'self' && r.profileId !== row.profileId)) throw new Error('This phone already looks after you.')
      next.kind = kind
      const { sig: _s, pubkey, updatedAt: _u, v: _v, ...keep } = row
      await putPersonal(ctx, 'profile', 'profile:' + row.profileId, signPersonal(ctx, { ...keep, kind }))
    }
    await putCare(ctx, groupId, 'profile', next)
    // "Myself" and the owner's own name are one name.
    if (name !== undefined && next.kind === 'self') await putOwnerName(ctx, next.name)
    await refreshShares(ctx)
    return { ok: true }
  },

  // What the shell knows and the record needs, on every open: the time zone of
  // this phone. It becomes the zone of an own profile that has none. After that
  // only "Myself" follows it, and only when this phone went to another zone: a
  // tablet that stays at home does not undo what the phone on a trip said.
  // Also puts the owner's name on their member row, so helpers see who marked
  // something.
  'phone:note': async ({ zone } = {}, ctx) => {
    if (!isZone(zone)) return { ok: false }
    const was = (await ctx.localDb.get(PHONE_ZONE).catch(() => null))?.value?.zone
    let changed = false
    for (const row of await profiles.ownProfiles(ctx)) {
      const base = ctx.bases.get(row.groupId)
      const cur = base && base.writable ? await viewGet(base, 'profile') : null
      if (!cur || cur.zone === zone) continue
      if (cur.zone && !(cur.kind === 'self' && was && was !== zone)) continue
      const { sig, signer, updatedAt, v, ...rest } = cur
      await putCare(ctx, row.groupId, 'profile', { ...rest, zone })
      changed = true
    }
    if (was !== zone) await ctx.localDb.put(PHONE_ZONE, { zone })
    await nameOwner(ctx)
    if (changed) await refreshShares(ctx)
    return { ok: true, changed }
  },

  // The backup file (src/backup.js). The shell sends or saves the text of backup:make
  // and then calls backup:done.
  //   care  a helped profile: only that person. Without it, everyone looked after here.
  'backup:make': async ({ password, care } = {}, ctx) => ({
    text: await backup.make(ctx, { password, care, me: await ownerName(ctx), voiceOf: async (id) => (await prefFor(ctx, id)).voice }),
  }),
  'backup:done': async ({ care } = {}, ctx) => { await backup.done(ctx, { care }); return { ok: true } },
  'backup:status': async ({ care } = {}, ctx) => backup.status(ctx, { care, linked: (await methods['device:list']({}, ctx)).some((d) => !d.self && !d.removed) }),
  'backup:later': async ({ care } = {}, ctx) => { await backup.later(ctx, { care }); return { ok: true } },
  // Open one: adds the people in it who are not on this phone yet.
  'backup:open': async ({ text, password } = {}, ctx) => {
    const r = await backup.open(ctx, { text, password, addProfile: (g, p) => addOwnProfile(ctx, g, p) })
    for (const a of r.added) if (VOICE_IDS.includes(a.voice)) await methods['pref:set']({ voice: a.voice, care: a.profileId }, ctx)
    if (r.empty) await methods['profile:archive']({ care: r.empty }, ctx)
    if (r.added.length) {
      await profiles.setActive(ctx, r.added[0].profileId)
      if (r.me && !(await ownerName(ctx))) await methods['me:set']({ name: r.me }, ctx)
      else await nameOwner(ctx)
      if ((await seeders.ownSeeders(ctx.localDb)).length) await refreshSeederProfiles(ctx).catch(() => {})
    }
    return r
  },

  // The phone owner's own name: how family and helpers see them.
  'me:get': async (_args, ctx) => ({ name: await ownerName(ctx) }),
  'me:set': async ({ name } = {}, ctx) => {
    const n = cleanText(name, 80)
    await putOwnerName(ctx, n)
    await nameOwner(ctx)
    // Keep the "Myself" profile in step.
    const self = (await profiles.ownProfiles(ctx)).find((r) => r.kind === 'self')
    const base = self ? ctx.bases.get(self.groupId) : null
    const cur = base ? await viewGet(base, 'profile') : null
    if (cur && cur.name !== n) {
      const { sig, signer, updatedAt, v, ...rest } = cur
      await putCare(ctx, self.groupId, 'profile', { ...rest, name: n })
      await refreshShares(ctx)
    }
    return { name: n }
  },

  'pref:get': async ({ care } = {}, ctx) => {
    const row = await profiles.ownTarget(ctx, care)
    if (!row) return { voice: DEFAULT_VOICE }
    return prefFor(ctx, row.profileId)
  },

  'pref:set': async ({ voice, care } = {}, ctx) => {
    if (!VOICE_IDS.includes(voice)) throw new Error('unknown voice')
    const row = await profiles.ownTarget(ctx, care)
    if (!row) throw new Error('no profile yet')
    await putPersonal(ctx, 'pref', 'pref:' + row.profileId, signPersonal(ctx, { voice }))
    return { voice }
  },

  // Every item and log method takes an optional `care`: the profile id to act
  // on. Without it, the profile the app shows.
  'item:list': async ({ care } = {}, ctx) => {
    const { base } = await requireCare(ctx, care)
    const items = await readItems(base)
    const latest = await readLatestAfterDone(base, items)
    return items.map((it) => {
      const out = publicItem(it)
      if (isAfterDone(it)) out.lastDoneAt = latest[it.itemId]?.at ?? null
      return out
    })
  },

  'item:add': async ({ type = 'pill', name, detail = '', schedule, moves, care } = {}, ctx) => {
    if (!wire.ITEM_TYPES.includes(type)) throw new Error('unknown item type')
    const n = cleanText(name, 120)
    if (!n) throw new Error('name required')
    const s = cleanSchedule(schedule)
    const { groupId } = await requireCare(ctx, care)
    const itemId = newEntityId()
    const row = { itemId, type, name: n, detail: cleanText(detail, 500), schedule: s, active: true, since: Date.now(), by: pubkeyHex(ctx) }
    const m = type === 'move' ? cleanMoves(moves) : undefined
    if (m) row.moves = m
    await putCare(ctx, groupId, wire.itemKey(itemId), row)
    await refreshShares(ctx)
    return { itemId }
  },

  'item:update': async ({ itemId, name, detail, schedule, active, moves, care } = {}, ctx) => {
    const { base, groupId } = await requireCare(ctx, care)
    const cur = await viewGet(base, wire.itemKey(String(itemId)))
    if (!cur || cur.deleted) throw new Error('no such item')
    const next = { itemId: cur.itemId, type: cur.type, name: cur.name, detail: cur.detail || '', schedule: cur.schedule, active: cur.active !== false }
    if (name !== undefined) { next.name = cleanText(name, 120); if (!next.name) throw new Error('name required') }
    if (detail !== undefined) next.detail = cleanText(detail, 500)
    if (schedule !== undefined) next.schedule = cleanSchedule(schedule)
    if (active !== undefined) next.active = !!active
    const same = JSON.stringify([next.schedule, next.active]) === JSON.stringify([cur.schedule, cur.active !== false])
    next.since = same ? plannedSince(cur) : Date.now()
    if (cur.type === 'move') {
      const m = moves !== undefined ? cleanMoves(moves) : (Array.isArray(cur.moves) ? cur.moves : undefined)
      if (m) next.moves = m
    }
    await putCare(ctx, groupId, wire.itemKey(cur.itemId), { ...next, by: pubkeyHex(ctx) })
    await refreshShares(ctx)
    return { ok: true }
  },

  'item:delete': async ({ itemId, care } = {}, ctx) => {
    const { base, groupId } = await requireCare(ctx, care)
    const cur = await viewGet(base, wire.itemKey(String(itemId)))
    if (!cur) throw new Error('no such item')
    await putCare(ctx, groupId, wire.itemKey(cur.itemId), { itemId: cur.itemId, deleted: true, by: pubkeyHex(ctx) })
    await refreshShares(ctx)
    return { ok: true }
  },

  // Mark one occurrence. status 'done' | 'skipped', or null to undo (a tombstone).
  // `at` is when it happened (a queued notification tap); defaults to now.
  // Something already given stays given: a second person's mark is added to it,
  // and Undo takes back one's own mark first (src/marks.js).
  // For an afterDone item, `tapDate` and `tapSlot` (local date/minute of `at`,
  // passed by lib/taps.ts on a notification drain) key the completion row so
  // the log records when it actually happened.
  'log:mark': async ({ date, itemId, slot, status, at, tapDate, tapSlot, care: careId } = {}, ctx) => {
    const ymd = normYmd(date)
    if (!ymd) throw new Error('date must be yyyymmdd')
    let keyDate = ymd
    let key = wire.logKey(ymd, String(itemId), String(slot))
    if (!wire.parseLogKey(key)) throw new Error('bad occurrence')
    if (status != null && !wire.LOG_STATUSES.includes(status)) throw new Error('unknown status')
    const care = careId ? await requireCare(ctx, careId) : await careForItemOrThrow(ctx, String(itemId))
    const { base, groupId, entry } = care
    const { personOf } = await readPeople(ctx, entry, null)
    const me = pubkeyHex(ctx)
    if (status == null) {
      await putCare(ctx, groupId, key, takeBack(await viewGet(base, key), me, personOf))
      await ctx.localDb.del(MY_MARK + key).catch(() => {})
    } else {
      const now = Date.now()
      const when = Number.isFinite(at) && at > 0 && at <= now ? at : now
      const item = await viewGet(base, wire.itemKey(String(itemId)))
      if (isAfterDone(item)) {
        const theirs = entry.zone ? clockIn(entry.zone, when) : null
        const td = theirs ? theirs.date : normYmd(tapDate)
        const ts = theirs ? slotOf(theirs.time) : String(tapSlot || '')
        if (td && /^\d{4}$/.test(ts)) {
          const tapKey = wire.logKey(td, String(itemId), ts)
          if (wire.parseLogKey(tapKey)) { key = tapKey; keyDate = td }
        }
      }
      const cur = await viewGet(base, key)
      const adhoc = isAfterDone(item) ? { adhoc: true } : {}
      if (status === 'done') await putDone(ctx, groupId, key, cur, { by: me, at: when, ...adhoc }, personOf)
      else {
        // Skip takes back one's own "done", never somebody else's.
        const own = cur?.status === 'done' && marksOf(cur).some((m) => personOf(m.by) === personOf(me))
        const left = own ? takeBack(cur, me, personOf) : cur
        if (left?.status !== 'done') await putCare(ctx, groupId, key, { status, at: when, by: me, ...adhoc, ...(left?.undone ? { undone: left.undone } : {}) })
        else if (own) await putCare(ctx, groupId, key, left)
        await ctx.localDb.del(MY_MARK + key).catch(() => {})
      }
    }
    await refreshShares(ctx, [keyDate, ymd])
    return { ok: true, key }
  },

  // The occurrences due today, with status: on the screen's local date, or for a
  // profile in another time zone on that zone's date. An answered one has `marks`
  // (who and when, src/people.js), and `twice` when two people gave it.
  'today:get': async ({ date, care, tz } = {}, ctx) => {
    if (!normYmd(date)) throw new Error('date must be yyyymmdd')
    noteClock(normYmd(date), tz)
    await keepMarks(ctx)
    const { base, entry } = await requireCare(ctx, care)
    const ymd = entry.zone ? todayIn(entry.zone) : normYmd(date)
    const items = await readItems(base)
    const { marks, rows } = await readMarks(ctx, entry, items, ymd)
    const logRows = rows[ymd] || {}
    const answered = (o) => ({ ...o, ...(o.status ? marks(wire.logKey(o.date, o.itemId, o.slot)) : {}) })
    const out = dayOccurrences(items, ymd, logRows).map(({ log, ...o }) => answered(o))
    // Things noted as they happen ("Did it") and today's afterDone completions.
    const noted = adhocEntries(items, ymd, logRows).map(answered)
    const dated = out.concat(noted).sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : String(a.name).localeCompare(String(b.name))))
    // Open afterDone items sit at the top of Today's list, soonest due first.
    const latest = await readLatestAfterDone(base, items)
    const effTz = entry.zone ? offsetIn(entry.zone, Date.now()) : Number.isFinite(tz) && Math.abs(tz) <= 16 * 60 ? tz : lastTz
    const rolling = []
    for (const it of items) {
      if (!isAfterDone(it)) continue
      const o = afterDoneOccurrence(it, { lastDoneAt: latest[it.itemId]?.at ?? null, tz: effTz, fallbackDate: ymd })
      if (o) rolling.push(o)
    }
    rolling.sort((a, b) => {
      const da = a.dueAt ?? Number.MAX_SAFE_INTEGER
      const db = b.dueAt ?? Number.MAX_SAFE_INTEGER
      return da !== db ? da - db : String(a.name).localeCompare(String(b.name))
    })
    return rolling.concat(dated)
  },

  // "Did it": note a task or medicine now (proposals/2026-11-30-pet-profile.md).
  //   date  the screen's local date (yyyymmdd)
  //   time  the screen's local time ('HH:MM')
  // For a profile in another time zone it is the date and time there.
  // Near an open set time of the item it marks that time; otherwise it is an
  // entry of its own for this minute (src/didIt.js).
  'log:did': async ({ itemId, date, time, care } = {}, ctx) => {
    if (!normYmd(date)) throw new Error('date must be yyyymmdd')
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(time))) throw new Error('time must be HH:MM')
    const { base, groupId, entry } = care ? await requireCare(ctx, care) : await careForItemOrThrow(ctx, String(itemId))
    const there = entry.zone ? clockIn(entry.zone, Date.now()) : { date: normYmd(date), time }
    const ymd = there.date
    const item = await viewGet(base, wire.itemKey(String(itemId)))
    if (!item || item.deleted) throw new Error('no such item')
    const { slot, adhoc } = decideDid({ item, date: ymd, time: there.time, logs: await readLogRows(base, ymd) })
    const key = wire.logKey(ymd, item.itemId, slot)
    const { personOf } = await readPeople(ctx, entry, null)
    await putDone(ctx, groupId, key, await viewGet(base, key), { by: pubkeyHex(ctx), at: Date.now(), ...(adhoc ? { adhoc: true } : {}) }, personOf)
    await refreshShares(ctx, [ymd])
    return { ok: true, date: ymd, slot, adhoc }
  },

  // The last `days` days of one item's entries, newest first, with `marks` and
  // `twice` as in today:get. A pill or task nobody marked within an hour is in it
  // with status null.
  //   date  the screen's local date (yyyymmdd), the last day included
  //   tz    the screen's UTC offset (Date#getTimezoneOffset)
  'item:history': async ({ itemId, date, tz, days = 14, care } = {}, ctx) => {
    if (!normYmd(date)) throw new Error('date must be yyyymmdd')
    const { base, entry } = await requireCare(ctx, care)
    const ymd = entry.zone ? todayIn(entry.zone) : normYmd(date)
    const n = Math.max(1, Math.min(60, Number(days) || 14))
    const item = await viewGet(base, wire.itemKey(String(itemId)))
    const { marks, rows } = await readMarks(ctx, entry, item ? [item] : [], ymd, n)
    const out = []
    for (let i = 0; i < n; i++) {
      const day = addDays(ymd, -i)
      for (const [key, value] of Object.entries(rows[day] || {})) {
        const k = wire.parseLogKey(key)
        if (k.itemId !== String(itemId)) continue
        out.push({ date: day, slot: k.slot, status: value.status, at: Number.isFinite(value.at) ? value.at : null, adhoc: value.adhoc === true, ...marks(key) })
      }
      for (const o of item ? dayOccurrences([item], day, rows[day]) : []) {
        const due = entry.zone || !Number.isFinite(tz) ? instantIn(entry.zone, day, o.time) : instantIn('UTC', day, o.time) + tz * 60000
        if (isLate(o, due, Date.now())) out.push({ date: day, slot: o.slot, status: null, at: null, adhoc: false })
      }
    }
    out.sort((a, b) => (a.date + a.slot < b.date + b.slot ? 1 : -1))
    return out
  },

  // What the shell needs to schedule the rolling window of reminders. The shell
  // expands it into local-time instants itself (schedule.planWindow), because
  // only it reliably knows the phone's timezone.
  //
  // Every profile that rings on this phone (remind:local, wire section 7): the
  // own profile unless turned off, a helped one only with "Remind me too".
  // Items carry `care` (their profile id); `people` has each profile's voice,
  // kind and name, and `helped` marks the ones this phone helps. The top-level
  // voice, kind and name are the own profile's (or the first), as before.
  // `zone` on a person: their times are on that clock (careProfiles.zoneFor).
  // `twice`: pills of today and yesterday that two people gave, for the notice.
  'plan:get': async ({ from, days = 3 } = {}, ctx) => {
    const fromYmd = normYmd(from)
    if (!fromYmd) throw new Error('from must be yyyymmdd')
    await keepMarks(ctx)
    const n = Math.max(1, Math.min(14, Number(days) || 3))
    const entries = await profiles.careEntries(ctx)
    const remind = await profiles.remindMap(ctx)
    const ownRow = await profiles.ownProfileRow(ctx)
    const ownVoice = ownRow ? (await prefFor(ctx, ownRow.profileId)).voice : DEFAULT_VOICE
    const out = { items: [], status: {}, lastDone: {}, voice: ownVoice, kind: ownRow?.kind || 'self', name: '', people: {}, twice: [], active: (await profiles.activeEntry(ctx, entries))?.id || null }
    let first = true
    let ownSeen = false
    for (const e of entries) {
      if (!profiles.remindOn(remind, e)) continue
      const base = ctx.bases.get(e.groupId)
      if (!base) continue
      const profile = await viewGet(base, 'profile')
      const voice = e.own ? (await prefFor(ctx, e.id)).voice : DEFAULT_VOICE
      const person = { voice, kind: profile?.kind || e.kind || 'self', name: profile?.name || '', helped: !e.own }
      if (e.zone) person.zone = e.zone
      out.people[e.id] = person
      if ((e.own && !ownSeen) || first) { out.kind = person.kind; out.name = person.name; out.voice = person.voice }
      if (e.own) ownSeen = true
      first = false
      const items = await readItems(base)
      const latest = await readLatestAfterDone(base, items)
      for (const it of items) {
        const pub = { ...publicItem(it), care: e.id }
        if (isAfterDone(it)) {
          const at = latest[it.itemId]?.at ?? null
          pub.lastDoneAt = at
          if (at != null) out.lastDone[it.itemId] = at
        }
        out.items.push(pub)
      }
      for (const [ymd, rows] of Object.entries(await readLogDays(base, addDays(fromYmd, -1), addDays(fromYmd, n)))) {
        for (const [key, row] of Object.entries(rows)) out.status[key] = row.status
        Object.assign(out.status, answeredKeys(items, ymd, rows))
      }
      const { marks, twice } = await readMarks(ctx, e, items, e.zone ? todayIn(e.zone) : fromYmd, 2)
      for (const key of Object.keys(twice)) {
        const item = items.find((it) => it.itemId === wire.parseLogKey(key).itemId)
        out.twice.push({ key, care: e.id, item: item.name, marks: marks(key).twice })
      }
    }
    return out
  },

  // --- viewer shares, owner side -------------------------------------------

  'share:list': async ({ care } = {}, ctx) => {
    const row = await profiles.ownTarget(ctx, care)
    if (!row) return []
    const out = []
    for (const share of await listShares(ctx, row.profileId)) out.push(await publicShare(ctx, share))
    return out
  },

  // Make a view base for one viewer, fill it and return the invite link.
  //   scope   'pills' | 'pills-named' | 'daily'
  //   names   'daily' only: show pill and check-in names
  //   alerts  truthy turns on "tell them if a pill is not marked"
  //           ({ graceMinutes } optional, default 120)
  //   label   who it is for, shown only on the owner's list
  //   date    the screen's local date (yyyymmdd)
  //   care    the own profile (profileId); default the one shown
  'share:create': async ({ scope, names = false, alerts = null, label = '', date, tz, care: careId } = {}, ctx) => {
    if (!viewWire.SCOPES.includes(scope)) throw new Error('unknown scope')
    const ymd = normYmd(date)
    noteClock(ymd, tz)
    const care = await requireOwnCare(ctx, careId)
    const me = pubkeyHex(ctx)
    const now = Date.now()
    const g = await ctx.createGroup({ name: 'view' })
    const share = {
      shareId: g.groupId,
      profileId: care.row.profileId,
      viewBaseKey: g.bootstrap,
      viewEncKey: g.encryptionKey,
      groupId: g.groupId,
      groupKey: g.groupKey,
      scope,
      label: cleanText(label, 40),
      createdAt: now,
    }
    if (scope === 'daily' && names === true) share.names = true
    const al = cleanAlerts(alerts)
    if (al) share.alerts = al
    share.link = encodeSeeLink({ bootstrap: g.bootstrap, encryptionKey: g.encryptionKey, groupId: g.groupId, groupKey: g.groupKey, owner: me, ts: now })
    await putPersonal(ctx, 'view', viewRowKey(care.row.profileId, g.groupId), signPersonal(ctx, share))
    const zone = profiles.zoneFor(true, await profileOf(care))
    await refreshShare(ctx, care, share, [todayIn(zone)], zone)
    return { shareId: g.groupId, link: share.link, scope, label: share.label }
  },

  // Stop sharing with one viewer (wire section 8): mark the share:meta ended so
  // a viewer still connected sees it, mark it revoked in the personal base, stop
  // announcing and close the base. A new share is a new base and key.
  // "Share again" for a share that stopped updating: a fresh share with the
  // same person, scope and alerts, then the old one stopped. Returns the new
  // invite, which the viewer has to open again.
  'share:again': async ({ shareId, date } = {}, ctx) => {
    const found = await shareOwner(ctx, shareId)
    if (!found) throw new Error('share not found')
    const old = found.share
    const made = await methods['share:create']({ scope: old.scope, names: old.names === true, alerts: old.alerts || null, label: old.label || '', date, care: found.row.profileId }, ctx)
    await methods['share:revoke']({ shareId }, ctx).catch(() => {})
    await ctx.localDb.del(STUCK + shareId).catch(() => {})
    return made
  },

  'share:revoke': async ({ shareId } = {}, ctx) => {
    const found = await shareOwner(ctx, shareId)
    if (!found) throw new Error('share not found')
    const { row, share } = found
    if (share.revoked) return { ok: true, already: true }
    const vb = ctx.bases.get(share.shareId)
    if (vb && vb.writable) {
      try {
        const cur = await viewGet(vb, viewWire.META_KEY)
        if (cur && !cur.revoked) {
          const { sig, signer, updatedAt, v, ...rest } = cur
          await putCare(ctx, share.shareId, viewWire.META_KEY, { ...rest, revoked: true, revokedAt: Date.now() })
        }
      } catch {}
    }
    const { sig, pubkey, updatedAt, v, ...keep } = share
    await putPersonal(ctx, 'view', viewRowKey(row.profileId, share.shareId), signPersonal(ctx, { ...keep, revoked: true, revokedAt: Date.now() }))
    if (share.seeder === true && vb) await dropEverywhere(ctx, b4a.toString(vb.key, 'hex')).catch(() => {})
    await ctx.localDb.del('groups:joined:' + share.shareId).catch(() => {})
    await ctx.destroyGroup(share.shareId).catch(() => {})
    return { ok: true }
  },

  // Bring every share up to date. The UI calls it when the app opens and when
  // the care log changes from another device; the care methods below call it
  // after every change made here.
  'share:refresh': async ({ date, tz } = {}, ctx) => {
    const ymd = normYmd(date)
    noteClock(ymd, tz)
    return { shares: await refreshShares(ctx, [], 1) }
  },

  // --- connection: the relay switch ("Connect anywhere") ---------------------
  // Device-local, never synced. The swarm reads it on every dial, so a change
  // applies to the next connection (proposals/2026-11-30-blind-relay-adoption.md).
  'relay:get': async () => ({ useRelay: relay.getUseRelay(), configured: !!relay.RELAY_PUBLIC_KEY }),
  'relay:set': async ({ on } = {}, ctx) => {
    const useRelay = relay.setUseRelay(on)
    await ctx.localDb.put(relay.PREF_KEY, { useRelay })
    return { useRelay }
  },
  // Whether the relay carried anything. The counters climb on the side that
  // ACCEPTED a relayed connection (hyperdht's server), so read both ends.
  'relay:stats': async (_args, ctx) => {
    const dht = ctx.swarm && ctx.swarm.dht
    const stats = (dht && dht.stats) || {}
    return {
      useRelay: relay.getUseRelay(),
      relaying: { attempts: 0, successes: 0, aborts: 0, ...(stats.relaying || {}) },
      punches: { consistent: 0, random: 0, open: 0, ...(stats.punches || {}) },
      connections: (ctx.swarm && ctx.swarm.connections && ctx.swarm.connections.size) || 0,
      randomized: !!(dht && dht.randomized),
      relayDials: relay.relayDialCount(),
      lastDirectFailure: relay.lastDirectFailure(),
    }
  },

  // --- opt-in seeder (wire protocol section 9, src/seeders.js) ------------
  // Seeders paired on this phone plus any another own device added. `inUse`:
  // the personal base and care bases back up to it.
  'seeder:list': async (_args, ctx) => {
    const s = seeders.getSeeding(ctx.engine)
    const paired = new Map((await s.paired()).map((p) => [p.seederKey, p]))
    const own = await seeders.ownSeeders(ctx.localDb)
    const keys = [...new Set([...paired.keys(), ...own])]
    return keys.map((k) => ({ seederKey: k, paired: paired.has(k), pairedAt: paired.get(k)?.pairedAt || null, inUse: own.includes(k) }))
  },

  // Pair with a seeder from its link, then back up the personal base and every
  // own care base to it on all own devices. showName sends "PearCare" so the
  // seeder's dashboard can show the app; off sends no name.
  'seeder:pair': async ({ link, showName = false } = {}, ctx) => {
    if (typeof link !== 'string' || !link.trim()) throw new Error('Paste the link the seeder shows')
    const s = seeders.getSeeding(ctx.engine)
    s.start()
    let seederKey
    try {
      ({ seederKey } = await s.pair(link.trim(), { app: showName === true ? APP_LABEL : null }))
    } catch (e) {
      try { console.warn('[pearcare trace] seeder:pair failed ' + JSON.stringify({ err: (e && e.message) || String(e), link: link.trim().slice(0, 24) })) } catch {}
      throw e
    }
    await setOwnSeeders(ctx, [...(await seeders.ownSeeders(ctx.localDb)), seederKey])
    s.sweep().catch(() => {})
    return { seederKey }
  },

  // Stop using a seeder: off the list (every own device stops), off each care
  // base's profile and every share, then ask it to drop what it holds after its
  // 7-day wait (in the background).
  'seeder:stop': async ({ seederKey } = {}, ctx) => {
    if (typeof seederKey !== 'string' || !/^[0-9a-f]{64}$/.test(seederKey)) throw new Error('seederKey required')
    const s = seeders.getSeeding(ctx.engine)
    const wasPaired = (await s.paired()).some((p) => p.seederKey === seederKey)
    const bootstraps = await seededBootstraps(ctx)
    await setOwnSeeders(ctx, (await seeders.ownSeeders(ctx.localDb)).filter((k) => k !== seederKey))
    if (wasPaired) {
      for (const b of bootstraps) s.drop(seederKey, b).catch(() => {})
      await s.forget(seederKey)
    } else s.sweep().catch(() => {})
    return { stopped: true, dropping: wasPaired ? bootstraps.length : 0 }
  },

  // The seeder for one viewer's share (default off). On lists the seeders in
  // that share's share:meta so the viewer fetches from them; off removes them
  // and asks the seeders to drop the share after the 7-day wait.
  'seeder:share:set': async ({ shareId, on } = {}, ctx) => {
    const found = await shareOwner(ctx, shareId)
    if (!found) throw new Error('share not found')
    const { row, share } = found
    if (share.revoked) throw new Error('this share has ended')
    const { sig, pubkey, updatedAt, v, ...keep } = share
    const next = { ...keep, seeder: !!on }
    if (!on) delete next.seeder
    await putPersonal(ctx, 'view', viewRowKey(row.profileId, share.shareId), signPersonal(ctx, next))
    await refreshShares(ctx)
    const vb = ctx.bases.get(share.shareId)
    if (!on && vb) await dropEverywhere(ctx, b4a.toString(vb.key, 'hex'))
    seeders.getSeeding(ctx.engine).sweep().catch(() => {})
    return { shareId, seeder: !!on }
  },

  // Two-week donation nudge (suite pattern). Device-local, never replicated.
  // The UI does not ask on iOS while donations are hidden there.
  'donation:status': async (_args, ctx) => {
    let row = (await ctx.localDb.get('donateReminder'))?.value
    if (!row) { row = { firstUseAt: Date.now(), shown: false }; await ctx.localDb.put('donateReminder', row) }
    const FOURTEEN_DAYS = 14 * 24 * 60 * 60 * 1000
    return { due: !row.shown && (Date.now() - row.firstUseAt >= FOURTEEN_DAYS), shown: !!row.shown }
  },
  'donation:dismiss': async (_args, ctx) => {
    const row = (await ctx.localDb.get('donateReminder'))?.value || { firstUseAt: Date.now() }
    await ctx.localDb.put('donateReminder', { ...row, shown: true })
    return { ok: true }
  },

  // The viewer's side of a share: follow:join | list | remove (src/follow.js).
  ...follow.methods,

  // "Can help": help:create | list | approve | decline | remove (owner),
  // help:join | mine | leave and remind:set (helper), src/helpers.js.
  ...helpers.methods,

  // The person's own devices: device:startPairing | cancelPairing |
  // consumePairLink | linkStatus | list | setNickname | remove (src/ownDevices.js).
  ...ownDevices.methods,
}

module.exports = methods
