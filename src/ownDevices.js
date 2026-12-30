// Own devices: linking the person's second phone or tablet (sharing slice step
// 6; wire sections 3a, 4, 5 and 7, amended 2026-11-29). Pure rules are in
// src/deviceWire.js, the link grammar in src/pairLink.js.
//
// Linking uses @peerloom/device-link (src/deviceLink.js):
//   1. The phone that has the profile shows a pair link as a QR (10 minutes,
//      one device). The new phone reads it; device-link hands over the
//      recovery phrase and the personal base, so every personal row (profile,
//      voice, shares, helpers) reaches the new phone.
//   2. groupPlugin.collectGroups / seedGroups: during the handshake the new
//      phone also gets the keys of every care and view base the person owns
//      and mounts them, so it can read at once. mount() does the same later
//      from the personal rows, which is also how an own device follows a move
//      (src/careMove.js): it mounts the base the profile row now names.
//   3. The new phone announces itself in the personal base: a self-signed
//      device:{pubkey} row naming its writer key on each of those bases, plus
//      device-link's deviceGroupWriter op (which calls grantGroupWriter on the
//      other devices).
//   4. An owner device that sees the row admits it (sweep): on the care base an
//      owner-signed member row with role owner and the writer key, then an
//      owner-signed addWriter with role owner, so it indexes
//      (src/admission.js); on each view base share:meta.owners is rewritten
//      from the care base's owner rows, so its day: rows count. Its writer on a
//      view base comes from core's pair hello, as a viewer's does (never an
//      indexer there).
//
// Removing a device (device:remove) revokes it everywhere it can: its care
// base member row is marked removed and its writer revoked, its view base
// writers are revoked and it drops out of share:meta.owners, its personal base
// writer is revoked and its roster row hidden (device-link removeDevice). What
// this cannot take back is said plainly in the UI: what is already on it, and
// new entries it can still receive while PearCare is on it.

const b4a = require('b4a')
const { signValue } = require('@peerloom/core/records')
const { defaultEncodeInvite } = require('@peerloom/core/engine')
const wire = require('./careWire')
const { putRow: putCare } = require('./careRow')
const dw = require('./deviceWire')
const mw = require('./moveWire')
const { signAddWriter, mintRevokeWriter } = require('./admission')
const { toInviteKey } = require('./shareLink')
const { encodePairLink, parsePairLink, pairLinkExpired, PAIR_TTL_MS } = require('./pairLink')
const deviceLink = require('./deviceLink')
const { getDeviceLink, currentDeviceLink, setPhoneName, putPersonal, getPersonal, listPersonal, republishMirror, adoptPersonalRow } = deviceLink
const profiles = require('./careProfiles')
const move = require('./careMove')
const helpers = require('./helpers')
const seeders = require('./seeders')

const TICK_MS = 15_000
const CONSUME_TIMEOUT_MS = 90_000
const BATCH = 100
const pubkeyHex = (ctx) => b4a.toString(ctx.identity.publicKey, 'hex')
// A care base this phone mounted for the own profile (seedGroups or mount), so
// one the profile has since moved away from can be dropped.
const OWN_MOUNT = 'local:ownbase:'
// A care base another own device helps on, or a view base another own device
// follows, opened here from the personal row (proposals/2026-12-04-helping-
// follows-your-devices.md, part 1). LINKED_GONE: the helper this person was
// there was removed, so this phone never opens that base again.
const LINKED_MOUNT = 'local:linkedMount:'
const LINKED_GONE = 'local:linkedGone:'
const viewGet = profiles.viewGet

function signPersonal (ctx, value) {
  return signValue({ ...value, v: 1, pubkey: pubkeyHex(ctx), updatedAt: Date.now() }, ctx.identity.secretKey)
}
function stripCare (row) { const { sig, signer, updatedAt, v, ...keep } = row; return keep }

// The view base shares of the own profile that are still on.
async function activeShares (ctx, own) {
  if (!own) return []
  return (await listPersonal(ctx.localDb, 'view:' + own.profileId + ':')).filter((s) => s && s.shareId && !s.revoked)
}

async function deviceRows (ctx) { return listPersonal(ctx.localDb, 'device:') }

async function amCareOwner (ctx, base) {
  return !!base && wire.roleOf(await viewGet(base, wire.memberKey(pubkeyHex(ctx)))) === 'owner'
}

// --- one queue and one timer per phone --------------------------------------

const states = new WeakMap() // localDb -> state
function stateFor (ctx) {
  let st = states.get(ctx.localDb)
  if (!st) {
    st = { ctx, queue: Promise.resolve(), timer: null, tick: null, watched: new WeakSet(), refreshShares: null, pairing: null }
    states.set(ctx.localDb, st)
  }
  return st
}
function serial (st, fn) {
  const next = st.queue.catch(() => {}).then(fn)
  st.queue = next.catch(() => {})
  return next
}

// Run mount, follow, announce and sweep soon (debounced).
function kick (ctx, delay = 300) {
  if (!ctx || !ctx.localDb || !ctx.identity) return
  const st = stateFor(ctx)
  if (st.timer) return
  st.timer = setTimeout(() => {
    st.timer = null
    serial(st, () => runOnce(st)).catch((e) => { try { console.warn('[pearcare] own devices: ' + e.message) } catch {} })
  }, delay)
  if (typeof st.timer.unref === 'function') st.timer.unref()
}

async function runOnce (st) {
  const { ctx } = st
  await mount(ctx)
  await stampSeeders(ctx).catch(() => 0)
  watchBases(st)
  await finishOwnMove(ctx)
  const announced = await announce(ctx).catch(() => false)
  const admitted = await sweep(st).catch(() => 0)
  // A helper's other devices (proposals/2026-12-04-helper-linked-device-
  // writes.md): vouch, ask and tell the owner about removed devices; on an
  // owner device, remove vouched devices whose helper is gone.
  await helpers.deviceWork(ctx).catch(() => 0)
  for (const own of await profiles.ownProfiles(ctx).catch(() => [])) await helpers.sweepVouched(ctx, own).catch(() => 0)
  // Not a writer on the personal base yet (just linked): ask again soon, for
  // a minute or so; after that the 15 s tick keeps trying.
  if (announced) st.retries = 0
  else if ((st.retries = (st.retries || 0) + 1) <= 40) kick(ctx, 1500)
  return { announced, admitted }
}

// Kick again when a base this phone owns changes (a writer key admitted here,
// a member row arriving).
function watchBases (st) {
  const { ctx } = st
  for (const [, base] of ctx.bases || []) {
    if (!base || typeof base.on !== 'function' || st.watched.has(base)) continue
    st.watched.add(base)
    let t = null
    base.on('update', () => {
      if (t) return
      t = setTimeout(() => { t = null; kick(ctx) }, 500)
      if (typeof t.unref === 'function') t.unref()
    })
  }
}

// --- the new phone (and any own device): mount, follow, announce --------------

const inviteFor = (g) => toInviteKey({ groupId: g.groupId, groupKey: g.groupKey, encryptionKey: g.encryptionKey, bootstrap: g.bootstrap })

// Mount the own care base and every view base the personal rows name; close a
// view base whose share was stopped on another device.
async function mount (ctx) {
  const all = await profiles.ownProfiles(ctx)
  let n = 0
  if (all.length) {
    await dropStale(ctx, all)
    for (const own of all) n += await mountOne(ctx, own)
  }
  const activeIds = new Set(all.map((o) => o.profileId))
  for (const p of await listPersonal(ctx.localDb, 'profile:')) {
    if (!p || !p.profileId || activeIds.has(p.profileId)) continue
    for (const s of await listPersonal(ctx.localDb, 'view:' + p.profileId + ':')) {
      if (!s || !s.shareId || !ctx.bases.get(s.shareId)) continue
      await ctx.localDb.del('groups:joined:' + s.shareId).catch(() => {})
      await ctx.destroyGroup(s.shareId).catch(() => {})
    }
  }
  n += await mountLinked(ctx, all).catch(() => 0)
  return n
}

// The people this person helps and the shares they follow, joined on another
// own device: open each base here too, read only (src/careProfiles.js
// madeHere), and close it once the row is removed or no row names it.
// Following a move is the joining device's job: this one follows the new
// helping: row it writes, and closes the old base once that row is removed.
async function mountLinked (ctx, own) {
  const me = pubkeyHex(ctx)
  const mine = new Set()
  for (const o of own) { mine.add(o.groupId); if (o.movedFrom) mine.add(o.movedFrom) }
  const keep = new Set()
  const drop = new Set()
  const want = []
  const madeHere = new Set()
  for (const r of await listPersonal(ctx.localDb, 'helping:')) {
    // Rows made here are handled by src/helpers.js (a Leave keeps the base
    // until the owner answers).
    if (r && r.groupId && !r.removed && profiles.madeHere(ctx, r)) madeHere.add(r.groupId)
    if (!r || !r.groupId || profiles.madeHere(ctx, r)) continue
    if (r.removed) { drop.add(r.groupId); continue }
    keep.add(r.groupId)
    for (const g of [r.movedFrom, ...(Array.isArray(r.alsoFrom) ? r.alsoFrom : [])]) if (g) keep.add(g)
    if (r.groupKey && r.careBaseKey && r.careEncKey) want.push({ id: r.groupId, maker: r.pubkey, inv: { groupId: r.groupId, groupKey: r.groupKey, encryptionKey: r.careEncKey, bootstrap: r.careBaseKey } })
  }
  for (const r of await listPersonal(ctx.localDb, 'follow:')) {
    if (!r || !r.shareId) continue
    if (r.removed) { drop.add(r.shareId); continue }
    keep.add(r.shareId)
    if (r.groupKey && r.viewBaseKey && r.viewEncKey) want.push({ id: r.shareId, maker: null, inv: { groupId: r.shareId, groupKey: r.groupKey, encryptionKey: r.viewEncKey, bootstrap: r.viewBaseKey } })
  }
  for await (const { key } of ctx.localDb.createReadStream({ gt: LINKED_MOUNT, lt: LINKED_MOUNT + '~' })) {
    const g = String(key).slice(LINKED_MOUNT.length)
    // This device took over as the helper and wrote the row as its own
    // (proposals/2026-12-04-removing-a-helper-device-from-another.md): the
    // base stays open, now src/helpers.js's to look after.
    if (madeHere.has(g)) { await ctx.localDb.del(key).catch(() => {}); continue }
    if (!keep.has(g)) drop.add(g)
  }
  let n = 0
  for (const g of drop) {
    if (keep.has(g) || mine.has(g)) continue
    if (await closeLinked(ctx, g)) n++
  }
  // This device and the other active ones: a helper replaced by one of them
  // is not gone (proposals/2026-12-04-removing-a-helper-device-from-another.md).
  const ownSet = new Set([me])
  for (const r of await deviceRows(ctx)) if (dw.deviceState(r) === 'active') ownSet.add(r.device)
  for (const w of want) {
    if (mine.has(w.id)) continue
    const goneMark = (await ctx.localDb.get(LINKED_GONE + w.id).catch(() => null))?.value
    if (goneMark) {
      // Closed for the helper this row named. A row another device wrote since
      // (it took over) opens the base again; the check below closes it again
      // if that helper is gone too.
      if (goneMark.maker === w.maker) { await closeLinked(ctx, w.id); continue }
      await ctx.localDb.del(LINKED_GONE + w.id).catch(() => {})
    }
    let base = ctx.bases.get(w.id)
    if (!base) {
      await ctx.localDb.put(LINKED_MOUNT + w.id, { at: Date.now() })
      try { await ctx.joinGroup({ inviteKey: inviteFor(w.inv), announce: true }) } catch { continue }
      base = ctx.bases.get(w.id)
      n++
      ctx.emit(w.maker ? 'help:changed' : 'care:changed', { groupId: w.id })
    }
    // The helper this person was there has been removed: the owner moved on
    // without them. Close it here and never open it again.
    if (w.maker && base && w.maker !== me) {
      const m = await viewGet(base, wire.memberKey(w.maker))
      if (m && m.role === 'helper' && m.removed === true && !(dw.isHex64(m.replacedBy) && ownSet.has(m.replacedBy))) {
        await ctx.localDb.put(LINKED_GONE + w.id, { at: Date.now(), maker: w.maker })
        await closeLinked(ctx, w.id)
      }
    }
  }
  return n
}

async function closeLinked (ctx, g) {
  await ctx.localDb.del(LINKED_MOUNT + g).catch(() => {})
  if (!ctx.bases.get(g)) return false
  await ctx.localDb.del('groups:joined:' + g).catch(() => {})
  await ctx.destroyGroup(g).catch(() => {})
  ctx.emit('help:changed', { groupId: g })
  ctx.emit('care:changed', { groupId: g })
  return true
}

// The device that joined: copy the seeders the owner names onto its
// helping: or follow: row, so the person's other devices can fetch from them
// before the base has anything (src/seeders.js).
async function stampSeeders (ctx) {
  let n = 0
  for (const [type, idOf] of [['helping', (r) => r.groupId], ['follow', (r) => r.shareId]]) {
    for (const r of await listPersonal(ctx.localDb, type + ':')) {
      if (!r || r.removed || !r.pubkey || !profiles.madeHere(ctx, r)) continue
      const id = idOf(r)
      const base = id && ctx.bases.get(id)
      if (!base) continue
      const list = await seeders.namedSeeders(base)
      if (!list || list.join(',') === seeders.cleanKeys(r.seeders).join(',')) continue
      // Read again just before writing: another method may have written it.
      const cur = await getPersonal(ctx.localDb, type + ':' + id)
      if (!cur || cur.removed || cur.updatedAt !== r.updatedAt) continue
      const { sig, pubkey, updatedAt, v, ...keep } = cur
      await putPersonal(ctx, type, type + ':' + id, signPersonal(ctx, { ...keep, seeders: list }))
      n++
    }
  }
  return n
}

async function mountOne (ctx, own) {
  let n = 0
  if (own.groupId && !ctx.bases.get(own.groupId) && own.groupKey && own.careBaseKey && own.careEncKey) {
    await ctx.localDb.put(OWN_MOUNT + own.groupId, { at: Date.now() })
    await ctx.joinGroup({ inviteKey: inviteFor({ groupId: own.groupId, groupKey: own.groupKey, encryptionKey: own.careEncKey, bootstrap: own.careBaseKey }), announce: true })
    n++
  }
  for (const s of await listPersonal(ctx.localDb, 'view:' + own.profileId + ':')) {
    if (!s || !s.shareId) continue
    if (s.revoked) {
      if (ctx.bases.get(s.shareId)) {
        await ctx.localDb.del('groups:joined:' + s.shareId).catch(() => {})
        await ctx.destroyGroup(s.shareId).catch(() => {})
      }
      continue
    }
    if (ctx.bases.get(s.shareId) || !s.groupKey || !s.viewBaseKey || !s.viewEncKey) continue
    try {
      await ctx.joinGroup({ inviteKey: inviteFor({ groupId: s.shareId, groupKey: s.groupKey, encryptionKey: s.viewEncKey, bootstrap: s.viewBaseKey }), announce: true })
      n++
    } catch {}
  }
  return n
}

// A care base this phone mounted for an own profile that no own profile
// names any more (an older row arrived first, or the profile moved again):
// drop it. The base the profile moved from is left to finishOwnMove, and a base this
// phone is moving away from itself to careMove.
async function dropStale (ctx, all) {
  const keep = new Set()
  for (const own of all) { keep.add(own.groupId); if (own.movedFrom) keep.add(own.movedFrom) }
  for await (const { key } of ctx.localDb.createReadStream({ gt: OWN_MOUNT, lt: OWN_MOUNT + '~' })) {
    const g = key.slice(OWN_MOUNT.length)
    if (keep.has(g)) continue
    if ((await ctx.localDb.get(move.MARKER + g).catch(() => null))?.value) continue
    await ctx.localDb.del(key).catch(() => {})
    if (!ctx.bases.get(g)) continue
    await ctx.localDb.del('groups:joined:' + g).catch(() => {})
    await ctx.destroyGroup(g).catch(() => {})
    ctx.emit('care:changed', { moved: true })
  }
}

// Another own device moved the profile to a fresh care base (helper removal).
// Once this phone may write there, copy its own rows the old base has and the
// new one lacks (marked while it was still on the old one), then drop the old
// base. The device that ran the move keeps its own marker and drops it itself.
async function finishOwnMove (ctx) {
  let done = false
  for (const own of await profiles.ownProfiles(ctx)) if (await finishOneMove(ctx, own)) done = true
  return done
}

async function finishOneMove (ctx, own) {
  if (!own || !own.movedFrom) return false
  const ob = ctx.bases.get(own.movedFrom)
  const nb = ctx.bases.get(own.groupId)
  if (!ob || !nb || !nb.writable) return false
  if ((await ctx.localDb.get(move.MARKER + own.movedFrom).catch(() => null))?.value) return false
  const me = pubkeyHex(ctx)
  const ops = []
  for (const range of [wire.ITEM_RANGE, { gt: 'log:', lt: 'log:~' }, { gte: 'about', lte: 'about' }]) {
    for await (const { key, value } of ob.view.createReadStream(range)) {
      if (!value || value.signer !== me) continue
      const out = mw.copiedRow(key, value, { carried: new Set([me]), identity: ctx.identity, existing: await viewGet(nb, key) })
      if (out) ops.push({ type: 'put', key, value: out })
    }
  }
  for (let i = 0; i < ops.length; i += BATCH) await nb.append(ops.slice(i, i + BATCH))
  await ctx.localDb.del('groups:joined:' + own.movedFrom).catch(() => {})
  await ctx.localDb.del(OWN_MOUNT + own.movedFrom).catch(() => {})
  await ctx.destroyGroup(own.movedFrom).catch(() => {})
  ctx.emit('care:changed', { moved: true })
  return true
}

// This phone's writer keys on the bases the person owns, and on the care
// bases another own device helps on, so that device can vouch for it
// (proposals/2026-12-04-helper-linked-device-writes.md).
async function myWriters (ctx) {
  const out = {}
  const ids = []
  for (const own of await profiles.ownProfiles(ctx)) {
    ids.push(own.groupId, ...(await activeShares(ctx, own)).map((s) => s.shareId))
  }
  for (const r of await profiles.helpingRows(ctx)) if (!profiles.madeHere(ctx, r)) ids.push(r.groupId)
  for (const g of ids) {
    const base = ctx.bases.get(g)
    if (base && base.local) out[g] = b4a.toString(base.local.key, 'hex')
  }
  return out
}

// Write (or refresh) this phone's device:{pubkey} row. False while this phone
// cannot write to the personal base yet.
async function announce (ctx) {
  if (!(await profiles.ownProfileRow(ctx))) return true // nothing to announce
  let dl
  try { dl = await getDeviceLink(ctx) } catch { return false }
  if (!dl.isEnabled || !dl.isWritable()) return false
  const me = pubkeyHex(ctx)
  const cur = await getPersonal(ctx.localDb, dw.deviceKey(me))
  if (cur && dw.deviceState(cur) === 'removed') return true // removed: never announce again
  const writers = await myWriters(ctx)
  if (cur && dw.deviceState(cur) === 'active' && dw.sameWriters(cur.writers, writers)) return true
  await putPersonal(ctx, 'device', dw.deviceKey(me), signPersonal(ctx, { device: me, writers, linkedAt: cur?.linkedAt || Date.now() }))
  // The group plugin's signal on the other devices (grantGroupWriter).
  const before = dw.cleanWriters(cur?.writers)
  for (const [g, k] of Object.entries(writers)) {
    if (before[g] !== k && typeof dl.announceGroupWriter === 'function') await dl.announceGroupWriter(g, k).catch(() => {})
  }
  return true
}

// --- an owner device: admit the person's other devices ------------------------

// Every own profile's care base, one after the other.
async function sweep (st) {
  const { ctx } = st
  const devices = dw.otherDevices(await deviceRows(ctx), pubkeyHex(ctx))
  if (!devices.length) return 0
  let n = 0
  for (const own of await profiles.ownProfiles(ctx)) n += await sweepOne(st, own, devices).catch(() => 0)
  return n
}

async function sweepOne (st, own, devices) {
  const { ctx } = st
  const care = ctx.bases.get(own.groupId)
  if (!care || !care.writable || !(await amCareOwner(ctx, care))) return 0
  const me = pubkeyHex(ctx)
  let n = 0
  // Care base first: the member row is what makes it an owner device, which
  // share:meta.owners is copied from.
  for (const d of devices) {
    const wk = d.writers[own.groupId]
    const member = await viewGet(care, wire.memberKey(d.pubkey))
    if (dw.decideAdmit(member, wk) !== 'admit') continue
    const row = member ? { ...stripCare(member), role: 'owner', writerKey: wk } : { pubkey: d.pubkey, role: 'owner', addedBy: me, addedAt: Date.now(), writerKey: wk }
    await putCare(ctx, own.groupId, wire.memberKey(d.pubkey), row)
    await ctx.append(own.groupId, signAddWriter(wk, { groupId: own.groupId, identity: ctx.identity, role: 'owner' }))
    n++
  }
  if (n) {
    ctx.emit('care:changed', { devices: true })
    move.checkMovesDone(ctx).catch(() => {})
  }
  // View bases: share:meta.owners is rewritten from the care base's owner
  // rows, so the new device's day: rows count. Its writer there comes from
  // core's pair hello, as a viewer's does (mintAddWriter admits any device of a
  // view base that says hello, never as an indexer). No second addWriter is
  // sent: one for a key already admitted made the viewer's Autobase fast-forward
  // into the upstream 'Invalid checkout' assertion in tests (DECISIONS
  // 2026-11-29, device linking).
  if (n && st.refreshShares && (await activeShares(ctx, own)).length) await st.refreshShares(ctx).catch(() => 0)
  return n
}

// --- device-link's group plugin -------------------------------------------------

function makeGroupPlugin (ctx) {
  return {
    // Primary: every base the person owns, with what joinGroup needs. Rides the
    // pair channel, which already carries the recovery phrase.
    async collectGroups () {
      // For every own profile, only the care base its row names now and the
      // shares still on, each with its signed personal row, so the new phone
      // knows which base is current even if the personal base reaches it with
      // an older row.
      const list = []
      for (const own of await profiles.ownProfiles(ctx)) {
        list.push({ id: own.groupId, care: true, rowKey: 'profile:' + own.profileId, row: own })
        for (const sh of await activeShares(ctx, own)) list.push({ id: sh.shareId, care: false, rowKey: 'view:' + own.profileId + ':' + sh.shareId, row: sh })
      }
      const out = []
      for (const { id, care, rowKey, row } of list) {
        const rec = (await ctx.localDb.get('groups:joined:' + id).catch(() => null))?.value
        if (rec && rec.groupId && rec.groupKey && rec.encryptionKey && rec.bootstrap) {
          out.push({ groupId: rec.groupId, groupKey: rec.groupKey, encryptionKey: rec.encryptionKey, bootstrap: rec.bootstrap, name: rec.name || '', care, rowKey, row })
        }
      }
      return out
    },
    // New phone: mount each one now, so it can read before the personal rows
    // arrive. Skips a base already mounted.
    async seedGroups (groups) {
      for (const g of groups || []) {
        if (!g || !g.groupId || !g.groupKey || !g.encryptionKey || !g.bootstrap) continue
        // The signed row must name this very base; anything else is ignored.
        const names = g.row && (g.care ? g.row.groupId === g.groupId && g.rowKey === 'profile:' + g.row.profileId : g.row.shareId === g.groupId)
        if (names) await adoptPersonalRow(ctx.localDb, g.rowKey, g.row).catch(() => false)
        if (ctx.bases.get(g.groupId)) continue
        if (g.care) await ctx.localDb.put(OWN_MOUNT + g.groupId, { at: Date.now() }).catch(() => {})
        try { await ctx.joinGroup({ inviteKey: defaultEncodeInvite({ groupId: g.groupId, groupKey: g.groupKey, encryptionKey: g.encryptionKey, bootstrap: g.bootstrap, name: g.name }), announce: true }) } catch {}
      }
      kick(ctx, 500)
    },
    // Runs inside the personal base's apply: never append from here, only ask
    // for a sweep on a later turn.
    grantGroupWriter () { kick(ctx, 300) },
  }
}

deviceLink.setGroupPluginFactory(makeGroupPlugin)
deviceLink.setMirrorHook((ctx, type) => {
  if (type === 'device' || type === 'profile' || type === 'view' || type === 'helping' || type === 'follow') kick(ctx)
})

// Called from care:status (boot) and every device: method.
function ensure (ctx, refreshShares) {
  if (!ctx || !ctx.localDb || !ctx.identity) return null
  const st = stateFor(ctx)
  if (refreshShares) st.refreshShares = refreshShares
  if (!st.tick) {
    st.tick = setInterval(() => kick(ctx, 0), TICK_MS)
    if (typeof st.tick.unref === 'function') st.tick.unref()
  }
  kick(ctx)
  return st
}

// --- what the device list shows ---------------------------------------------------

async function listDevices (ctx) {
  const me = pubkeyHex(ctx)
  let roster = []
  let dl = null
  try { dl = await getDeviceLink(ctx); roster = await dl.listLinkedDevices() } catch {}
  const rows = await deviceRows(ctx)
  const removed = new Set(rows.filter((r) => dw.deviceState(r) === 'removed').map((r) => r.device))
  const byPk = new Map()
  const add = (pk, extra) => {
    if (!dw.isHex64(pk) || (removed.has(pk) && pk !== me)) return
    const cur = byPk.get(pk) || { pubkey: pk, self: pk === me, name: '', linkedAt: null, writerKey: null }
    byPk.set(pk, { ...cur, ...extra })
  }
  add(me, removed.has(me) ? { removed: true } : {})
  for (const r of rows) if (dw.deviceState(r) === 'active') add(r.device, { linkedAt: r.linkedAt || null })
  for (const r of roster) {
    const pk = typeof r.appPubkey === 'string' ? r.appPubkey : null
    if (!pk) continue
    add(pk, { name: dw.cleanNickname(r.nickname), writerKey: r.writerKey || null })
  }
  const out = [...byPk.values()]
  out.sort((a, b) => (b.self - a.self) || ((a.linkedAt || 0) - (b.linkedAt || 0)))
  return out
}

// --- methods ----------------------------------------------------------------------

// This phone is an owner device: checked on the first own profile, which every
// own device has (pairing hands over all of them).
async function requireOwnOwner (ctx) {
  const own = await profiles.ownProfileRow(ctx)
  if (!own) throw new Error('Set up PearCare on this phone first.')
  const care = ctx.bases.get(own.groupId)
  if (!care || !(await amCareOwner(ctx, care))) {
    const mine = care ? await viewGet(care, wire.memberKey(pubkeyHex(ctx))) : null
    if (mine && mine.removed === true) throw new Error('This phone was removed from your PearCare. To link it again, clear PearCare\'s data on it first.')
    throw new Error('This phone is not linked yet. Wait a moment and try again.')
  }
  return { own, care }
}

const methods = {
  // The phone that has the profile: a pair link to show as a QR. Ten minutes,
  // one device (device-link ends the session once a device links). This phone asks
  // before it links: 'pairingConfirm', answered with device:answerPairing.
  'device:startPairing': async (_args, ctx) => {
    const st = ensure(ctx)
    await requireOwnOwner(ctx)
    const dl = await getDeviceLink(ctx)
    if (!dl.isEnabled) await dl.enable()
    // Put every personal row this phone holds into the personal base, so the
    // new phone gets the current ones even if a write never reached it (seen
    // on the TCL: the rows two moves wrote were only in the local copy, and
    // the new phone opened the first care base).
    await republishMirror(ctx.localDb, dl, { all: true }).catch(() => {})
    const now = Date.now()
    if (st.pairing && st.pairing.expiresMs <= now) { try { dl.cancelPairing() } catch {} st.pairing = null }
    const inv = await dl.startPairing()
    if (!st.pairing || st.pairing.topic !== inv.topicHex) {
      if (st.pairing?.timer) clearTimeout(st.pairing.timer)
      const expiresMs = Math.min(Number(inv.expiresAt) || Infinity, now + PAIR_TTL_MS)
      const timer = setTimeout(() => {
        try { if (dl.getPairingStatus().active) dl.cancelPairing() } catch {}
        if (st.pairing && st.pairing.topic === inv.topicHex) st.pairing = null
      }, Math.max(0, expiresMs - now))
      if (typeof timer.unref === 'function') timer.unref()
      st.pairing = { topic: inv.topicHex, expiresMs, timer }
    }
    const url = encodePairLink({ topic: inv.topicHex, handshake: inv.handshakeHex, identity: inv.identityHex, expiresMs: st.pairing.expiresMs, v: inv.v })
    return { url, expiresAt: st.pairing.expiresMs }
  },

  'device:cancelPairing': async (_args, ctx) => {
    const st = stateFor(ctx)
    try { const dl = await getDeviceLink(ctx); if (dl.getPairingStatus().active) dl.cancelPairing() } catch {}
    if (st.pairing?.timer) clearTimeout(st.pairing.timer)
    st.pairing = null
    return { ok: true }
  },

  // What LinkConfirm shows when the page was loaded again: the open question (this
  // phone has the care log) or the number (this is the new phone).
  'device:pairingStatus': async () => {
    const dl = currentDeviceLink()
    const { confirm = null, number = null } = dl ? dl.getPairingStatus() : {}
    return { confirm, number }
  },

  // The person's answer to 'pairingConfirm'. No closes the code for good.
  'device:answerPairing': async ({ id, yes } = {}, ctx) => {
    const dl = await getDeviceLink(ctx)
    const ok = await dl.answerPairing(id, yes === true)
    if (yes !== true) ctx.emit('pairingFailed', { code: 'cancelled' })
    return { ok }
  },

  // The new phone: read the link and link. The other phone asks first and shows
  // `phoneName` there. Resolves once device-link has the personal base; the profile,
  // the plan and the log follow as they sync. { cancelled: true } when the person
  // cancels here.
  'device:consumePairLink': async ({ url, phoneName } = {}, ctx) => {
    let parsed
    try { parsed = parsePairLink(url) } catch { throw new Error('This is not a PearCare link from your other phone. Check you copied all of it.') }
    if (pairLinkExpired(parsed)) throw new Error('This code has run out. Make a new one on your other phone.')
    if (await profiles.ownProfileRow(ctx)) throw new Error('This phone already has its own PearCare. Only a phone that has not been set up can be linked.')
    const dl = await getDeviceLink(ctx)
    // device-link waits until the link runs out; give up sooner and end the session
    // so a retry can start. Not while the number shows: then the other phone waits
    // for the person.
    let timer = null
    const timeout = new Promise((_resolve, reject) => {
      const check = () => {
        if (dl.getPairingStatus().number) { timer = setTimeout(check, CONSUME_TIMEOUT_MS); return }
        reject(new Error('Could not reach your other phone. Check that PearCare is open on both and that both are online, then try again.'))
        try { dl.cancelPairing() } catch {}
      }
      timer = setTimeout(check, CONSUME_TIMEOUT_MS)
    })
    setPhoneName(phoneName)
    try {
      await Promise.race([dl.consumePairLink(parsed), timeout])
    } catch (e) {
      if (e?.code === 'stopped') return { cancelled: true }
      if (/expired/.test(e?.message)) throw new Error('This code has run out. Make a new one on your other phone.')
      throw e
    } finally {
      clearTimeout(timer)
      ctx.emit('pairingNumber', { number: null })
    }
    ensure(ctx)
    return { ok: true }
  },

  // Is the profile here yet, and can this phone write to it?
  'device:linkStatus': async (_args, ctx) => {
    const own = await profiles.ownProfileRow(ctx)
    const base = own ? ctx.bases.get(own.groupId) : null
    const profile = base ? await viewGet(base, 'profile') : null
    return { hasProfile: !!own, mounted: !!base, named: !!profile, writable: !!(base && base.writable) }
  },

  'device:list': async (_args, ctx) => {
    ensure(ctx)
    return listDevices(ctx)
  },

  // Names THIS device (device-link only lets a device name itself).
  'device:setNickname': async ({ nickname } = {}, ctx) => {
    const dl = await getDeviceLink(ctx)
    const saved = await dl.setDeviceNickname(dw.cleanNickname(nickname))
    return { ok: !!saved }
  },

  // "Remove this device": revoke it on every base this phone can reach, hide it
  // from the roster and revoke its personal base writer.
  'device:remove': async ({ pubkey } = {}, ctx) => {
    const st = ensure(ctx)
    const pk = String(pubkey || '')
    if (!dw.isHex64(pk)) throw new Error('unknown device')
    const me = pubkeyHex(ctx)
    if (pk === me) throw new Error('This is the phone you are holding. Remove it from your other phone.')
    await requireOwnOwner(ctx)
    return serial(st, async () => {
      const rows = await deviceRows(ctx)
      const row = rows.find((r) => r.device === pk)
      const writers = dw.cleanWriters(row?.writers)
      const out = { ok: true, personal: false, care: false, views: 0 }
      const owns = await profiles.ownProfiles(ctx)
      for (const own of owns) {
        // Care base: member row removed (every row it signs from now on is
        // ignored) and its writer revoked.
        const care = ctx.bases.get(own.groupId)
        if (care && care.writable && await amCareOwner(ctx, care)) {
          const member = await viewGet(care, wire.memberKey(pk))
          if (member && wire.roleOf(member) === 'owner') {
            await putCare(ctx, own.groupId, wire.memberKey(pk), { ...stripCare(member), removed: true })
            const wk = member.writerKey || writers[own.groupId]
            if (dw.isHex64(wk)) await ctx.append(own.groupId, mintRevokeWriter(wk, { groupId: own.groupId, identity: ctx.identity }))
            out.care = true
          }
        }
        // View bases: its writer revoked; the owners list drops it on refresh.
        for (const s of await activeShares(ctx, own)) {
          const vb = ctx.bases.get(s.shareId)
          const wk = writers[s.shareId]
          if (!vb || !vb.writable || !dw.isHex64(wk)) continue
          await ctx.append(s.shareId, mintRevokeWriter(wk, { groupId: s.shareId, identity: ctx.identity }))
          out.views++
        }
      }
      if (st.refreshShares) await st.refreshShares(ctx).catch(() => 0)
      // Personal base: the removal row, then device-link's roster removal.
      await putPersonal(ctx, 'device', dw.deviceKey(pk), signPersonal(ctx, { device: pk, removed: true, removedAt: Date.now() }))
      try {
        const dl = await getDeviceLink(ctx)
        const r = (await dl.listLinkedDevices().catch(() => [])).find((x) => x && x.appPubkey === pk)
        if (r && r.writerKey) {
          // { move: true }: with other devices left, device-link moves them all
          // to a fresh personal base the removed phone cannot open; with none
          // left it rotates as before (proposals/2026-11-29-removed-device-
          // stops-reading.md).
          const res = await dl.removeDevice(r.writerKey, { move: true })
          out.personal = !!res?.revoked
          out.personalMoved = !!res?.rotated?.rotated
          if (!out.personalMoved && res?.rotated?.why) out.why = res.rotated.why
          // A rotation alone carries nothing; a move copies the rows itself.
          if (res?.rotated?.rotated && !res.rotated.moved) await republishMirror(ctx.localDb, dl, { all: true }).catch(() => {})
        }
      } catch {}
      // Then the care base: a fresh one whose keys go only into the new
      // personal base. Done after the personal move, or the removed phone would
      // read the new keys in the profile row.
      if (out.personalMoved) {
        for (const own of owns) {
          try {
            const m = await helpers.moveCare(ctx, [pk], own.profileId)
            if (m?.to) out.careMoved = true
          } catch (e) { out.careMoveError = e.message }
        }
      }
      ctx.emit('care:changed', { devices: true })
      // A helped care log where the removed device was the helper: another
      // device takes over on the next run (src/helpers.js anchorWork).
      kick(ctx)
      return out
    })
  },
}

module.exports = { methods, ensure, kick, mount, announce, listDevices, makeGroupPlugin, _runOnce: (ctx) => serial(stateFor(ctx), () => runOnce(stateFor(ctx))) }
