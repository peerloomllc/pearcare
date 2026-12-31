// The viewer's side of "Can see" (proposals/2026-11-29-sharing-slice.md step 2):
// follow someone's shared day from their invite link. IPC methods
// follow:join | list | remove, merged into the method table by careMethods.js.
//
// Joining opens the owner's view base through core (announce on, wire section
// 9). The owner's device admits this phone automatically over the pair channel
// (src/admission.js); once this phone can write it adds its own member row, the
// only row a viewer may write (src/viewWire.js). The follow is remembered in the
// personal base as follow:{shareId}, so it survives a restart and later follows
// the person to their other devices. A removed follow is a tombstone row, so it
// does not come back from another device.

const b4a = require('b4a')
const { signValue } = require('@peerloom/core/records')
const viewWire = require('./viewWire')
const { parseSeeLink, toInviteKey } = require('./shareLink')
const { ymdOf, addDays } = require('./schedule')
const { isZone, clockIn } = require('./zone')
const { putPersonal, listPersonal, getPersonal } = require('./deviceLink')

const pubkeyHex = (ctx) => b4a.toString(ctx.identity.publicKey, 'hex')
const followKey = (shareId) => 'follow:' + shareId
const cleanName = (s) => String(s == null ? '' : s).trim().slice(0, 80)
const normYmd = (s) => {
  const t = String(s || '').replace(/-/g, '')
  return /^\d{8}$/.test(t) ? t : null
}
// How far back follow:list looks for the most recent day (for the alert times).
const LOOKBACK_DAYS = 7

function signPersonal (ctx, value) {
  return signValue({ ...value, v: 1, pubkey: pubkeyHex(ctx), updatedAt: Date.now() }, ctx.identity.secretKey)
}

async function viewGet (base, key) {
  try { return (await base.view.get(key))?.value ?? null } catch { return null }
}

async function activeFollows (ctx) {
  const rows = await listPersonal(ctx.localDb, 'follow:')
  rows.sort((a, b) => (a.joinedAt || 0) - (b.joinedAt || 0))
  return rows.filter((r) => r && r.shareId && !r.removed)
}

// --- the viewer's member row -------------------------------------------------
//
// It can only be written once the owner's admission has replicated here (the
// base turns writable) and share:meta has arrived (the apply rule needs it). So
// it is tried now, on every view update until it lands, and again on every
// follow:list (which covers a restart).

const pendingMember = new Map() // shareId -> detach()

async function writeMemberIfNeeded (ctx, shareId, displayName) {
  const base = ctx.bases.get(shareId)
  if (!base || !base.writable) return false
  const meta = await viewGet(base, viewWire.META_KEY)
  if (!meta || meta.revoked) return false
  const me = pubkeyHex(ctx)
  const cur = await viewGet(base, viewWire.viewMemberKey(me))
  const name = cleanName(displayName)
  if (cur && (cur.displayName || '') === name) return true
  const row = { pubkey: me }
  if (name) row.displayName = name
  const signed = signValue({ ...row, v: 1, signer: me, updatedAt: Date.now() }, ctx.identity.secretKey)
  await ctx.append(shareId, { type: 'put', key: viewWire.viewMemberKey(me), value: signed })
  return true
}

function ensureMember (ctx, shareId, displayName) {
  const attempt = () => writeMemberIfNeeded(ctx, shareId, displayName).catch(() => false)
  if (pendingMember.has(shareId)) return attempt()
  const base = ctx.bases.get(shareId)
  if (!base || typeof base.on !== 'function') return attempt()
  let busy = false
  const onChange = async () => {
    if (busy) return
    busy = true
    try { if (await attempt()) detach() } finally { busy = false }
  }
  const detach = () => {
    pendingMember.delete(shareId)
    try { base.off('update', onChange); base.off('writable', onChange) } catch {}
  }
  pendingMember.set(shareId, detach)
  base.on('update', onChange)
  base.on('writable', onChange)
  return attempt().then((ok) => { if (ok) detach(); return ok })
}

// --- what the card shows ----------------------------------------------------

// `date` is this phone's; a share that says its time zone gets today's date there.
async function publicFollow (ctx, row, date) {
  const base = ctx.bases.get(row.shareId)
  const out = {
    shareId: row.shareId,
    ownerName: row.ownerName || '',
    displayName: row.displayName || '',
    joinedAt: row.joinedAt || null,
    mounted: !!base,
    joined: false, // share:meta has arrived from their phone
    scope: null,
    names: false,
    alerts: null,
    revoked: false,
    revokedAt: null,
    today: null, // today's entries, or null when their phone has not written today
    tasks: null, // today's tasks and noted entries (whole-day shares), or null
    latest: null, // { date, entries } the most recent day this phone has
    days: {}, // { date: [{ label, slot }] } their pills on the days of the last two weeks (for the alerts)
    lastUpdate: null, // the newest updatedAt from their phone
    zone: null, // the clock their times are on, when their phone says so
    free: [], // weekdays (1 is Monday) on which they have nothing due
  }
  if (!base) return out
  const meta = await viewGet(base, viewWire.META_KEY)
  if (meta) {
    out.joined = true
    if (meta.ownerName) out.ownerName = meta.ownerName
    out.scope = meta.scope
    out.names = meta.names === true
    out.alerts = meta.alerts || null
    out.revoked = meta.revoked === true
    out.revokedAt = meta.revokedAt || null
    out.lastUpdate = meta.updatedAt || null
    if (isZone(meta.zone)) out.zone = meta.zone
    if (Array.isArray(meta.free)) out.free = meta.free
  }
  if (out.zone) date = clockIn(out.zone, Date.now()).date
  const from = addDays(date, -LOOKBACK_DAYS)
  try {
    for await (const { value } of base.view.createReadStream({ gte: viewWire.dayKey(addDays(from, -LOOKBACK_DAYS)), lte: viewWire.dayKey(date) })) {
      if (!value || !Array.isArray(value.entries)) continue
      out.days[value.date] = value.entries.filter((e) => e.type === 'pill').map(({ label, slot }) => ({ label, slot }))
      if (value.date < from) continue
      if (value.updatedAt > (out.lastUpdate || 0)) out.lastUpdate = value.updatedAt
      if (value.date === date) out.today = value.entries
      out.latest = { date: value.date, entries: value.entries }
    }
  } catch {}
  try {
    for await (const { value } of base.view.createReadStream({ gte: viewWire.tasksKey(addDays(from, -LOOKBACK_DAYS)), lte: viewWire.tasksKey(date) })) {
      if (!value || !Array.isArray(value.entries)) continue
      if (value.date === date) out.tasks = value.entries
      // Tasks and no day: row, so no pills on that day.
      out.days[value.date] ||= []
    }
  } catch {}
  return out
}

// --- methods ------------------------------------------------------------------

const methods = {
  // Follow someone from their "Can see" link.
  //   link         the https://peerloomllc.com/care/see#... or pear://pearcare/see#... link
  //   displayName  what they should call this person (shown on their Sharing list)
  'follow:join': async ({ link, displayName = '' } = {}, ctx) => {
    let parsed
    try { parsed = parseSeeLink(link) } catch (e) {
      throw new Error('This is not a PearCare sharing link. Check you copied all of it.')
    }
    const shareId = parsed.groupId
    // A link this phone made itself (its own share).
    const own = await listPersonal(ctx.localDb, 'view:')
    if (own.some((v) => v.shareId === shareId)) throw new Error('This is your own sharing link. Send it to the person who wants to see your day.')

    const name = cleanName(displayName)
    const cur = await getPersonal(ctx.localDb, followKey(shareId))
    if (!ctx.bases.get(shareId)) await ctx.joinGroup({ inviteKey: toInviteKey(parsed), announce: true })

    const row = {
      shareId,
      groupId: parsed.groupId,
      groupKey: parsed.groupKey,
      viewBaseKey: parsed.bootstrap,
      viewEncKey: parsed.encryptionKey,
      owner: parsed.owner,
      displayName: name,
      ownerName: cur && !cur.removed ? cur.ownerName || '' : '',
      joinedAt: cur && !cur.removed && cur.joinedAt ? cur.joinedAt : Date.now(),
    }
    await putPersonal(ctx, 'follow', followKey(shareId), signPersonal(ctx, row))
    ensureMember(ctx, shareId, name).catch(() => {})
    return { shareId, already: !!(cur && !cur.removed) }
  },

  // Everyone this phone follows, with today's entries as their phone last wrote them.
  //   date  the screen's local date (yyyymmdd)
  'follow:list': async ({ date } = {}, ctx) => {
    const ymd = normYmd(date) || ymdOf(Date.now())
    const out = []
    for (const row of await activeFollows(ctx)) {
      const f = await publicFollow(ctx, row, ymd)
      if (!f.revoked) ensureMember(ctx, row.shareId, row.displayName).catch(() => {})
      // Remember their name, so the card still has it if the base never opens again.
      // Only the device that followed writes its row: a copy written here from
      // an older row could bring back a follow removed on another device.
      if (f.ownerName && f.ownerName !== (row.ownerName || '') && (!row.pubkey || row.pubkey === pubkeyHex(ctx))) {
        const { sig, pubkey, updatedAt, v, ...keep } = row
        await putPersonal(ctx, 'follow', followKey(row.shareId), signPersonal(ctx, { ...keep, ownerName: f.ownerName })).catch(() => {})
      }
      out.push(f)
    }
    return out
  },

  // Stop following: leave the view base and forget it on this phone.
  'follow:remove': async ({ shareId } = {}, ctx) => {
    const row = await getPersonal(ctx.localDb, followKey(String(shareId)))
    if (!row || row.removed) return { ok: true, already: true }
    pendingMember.get(row.shareId)?.()
    await putPersonal(ctx, 'follow', followKey(row.shareId), signPersonal(ctx, { shareId: row.shareId, removed: true, removedAt: Date.now() }))
    await ctx.localDb.del('groups:joined:' + row.shareId).catch(() => {})
    await ctx.destroyGroup(row.shareId).catch(() => {})
    return { ok: true }
  },
}

module.exports = { methods, activeFollows }
