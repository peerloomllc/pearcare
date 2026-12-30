// "Can help": helper invites, the owner's approval and the helper's side
// (proposals/2026-11-29-sharing-slice.md step 4; wire sections 3b, 5 and 7).
// The pure rules are in src/helpWire.js.
//
// Owner side
//   help:create   make a single-use link for one person (24 hours)
//   help:list     the invites and helpers, for Settings > Sharing
//   help:approve  admit the waiting person: their member row (role helper,
//                 with their writer key), then the owner-signed addWriter
//                 with role helper, so they write but never index
//   help:decline  say no to a waiting person, or cancel an unused invite; the
//                 link's keys then end too (endLinks)
//   help:remove   "Stop helping": member row removed plus revokeWriter, then
//                 the move to a fresh care base (src/careMove.js, step 5)
// Helper side
//   help:join     open a helper link: mount the care base and ask
//   help:mine     the people this phone helps or asked to help
//   help:leave    stop helping on this phone (or clear a refused request)
//
// A helper's other devices (proposals/2026-12-04-helper-linked-device-
// writes.md): the device that joined (A) vouches for each other own device
// (B) on its helping: row; B sends the voucher to an owner device, which
// admits B as a helper with the same inv and `via: A`, no prompt, at most 4
// per helper. When the person removes B from their devices, A tells the owner
// (deviceOff) and B's writer is revoked, with no move. deviceWork below runs
// from src/ownDevices.js on every tick.
//
// When the person removes the device that joined (A) from another of their
// devices (proposals/2026-12-04-removing-a-helper-device-from-another.md),
// the remaining device admitted earliest on A's voucher (B) sends
// { t: 'anchorOff' }. The owner makes B the helper (B loses `via`, the other
// devices get `via: B`, A is removed with `replacedBy: B` and its writer
// revoked, no move). B then writes the helping: row as its own.
//
// The request travels over a Protomux channel 'pearcare/help/1' (id = the care
// base's group id) on the swarm connections core already has. No core change:
// core's pair hello carries only a writer key, and the owner has to know which
// invite a person used and what to call them before saying yes.

const b4a = require('b4a')
const Protomux = require('protomux')
const c = require('compact-encoding')
const { signValue } = require('@peerloom/core/records')
const dw = require('./deviceWire')
const { signAddWriter, mintRevokeWriter } = require('./admission')
const { newEntityId } = require('@peerloom/core/ids')
const wire = require('./careWire')
const { putRow: putCare } = require('./careRow')
const hw = require('./helpWire')
const { encodeHelpLink, parseHelpLink, helpLinkExpired, toInviteKey } = require('./shareLink')
const { putPersonal, getPersonal, listPersonal } = require('./deviceLink')
const profiles = require('./careProfiles')
const move = require('./careMove')
const mw = require('./moveWire')

const RESEND_MS = 10_000
const pubkeyHex = (ctx) => b4a.toString(ctx.identity.publicKey, 'hex')
const inviteKey = (profileId, inv) => 'helper:' + profileId + ':' + inv
const helpingKey = (groupId) => 'helping:' + groupId
// A helper who tapped Leave keeps the care base, hidden, until an owner device
// answers 'leftOk' or 30 days pass (proposals/2026-11-30-helper-leaves.md).
const LEAVING = 'local:helpLeaving:'
const LEAVING_MAX_MS = 30 * 24 * 60 * 60 * 1000
// B owes the owner an anchorOff for this care base: { at, inv, removed }.
const ANCHOR = 'local:helpAnchor:'
// The marker is { at, inv, owner }: the invite the helper was admitted through
// and the device that made the link, for signing left and checking leftOk.
async function leavingRows (ctx) {
  const out = []
  for await (const { key, value } of ctx.localDb.createReadStream({ gt: LEAVING, lt: LEAVING + '~' })) out.push({ groupId: String(key).slice(LEAVING.length), at: value?.at || 0 })
  return out
}
async function dropLeaving (ctx, groupId) {
  await ctx.localDb.del(LEAVING + groupId).catch(() => {})
  await ctx.localDb.del('groups:joined:' + groupId).catch(() => {})
  await ctx.destroyGroup(groupId).catch(() => {})
}
async function sweepLeaving (ctx, now = Date.now()) {
  for (const r of await leavingRows(ctx)) {
    if (now - r.at >= LEAVING_MAX_MS || await removedHere(ctx, r.groupId)) await dropLeaving(ctx, r.groupId)
  }
}
// The owner removed this device as a helper on this care base and did not
// hand it to another of the person's devices (no replacedBy). Removing always
// moves the profile to a fresh base, so no owner device is left on this one to
// answer a leave: the copy can go at once.
async function removedHere (ctx, groupId) {
  const base = ctx.bases.get(groupId)
  if (!base) return false
  const mine = await profiles.viewGet(base, wire.memberKey(pubkeyHex(ctx))).catch(() => null)
  return !!mine && mine.role === 'helper' && mine.removed === true && !dw.isHex64(mine.replacedBy)
}
// RCA: one line per decision, keys cut to 8 characters.
function rca (line) { try { console.log('[pearcare] ' + line) } catch {} }
const short = hw.short
// After 30 tries a device asks every 10 minutes (the proposal's resend rule).
const DEVICE_FAST_TRIES = 30
const DEVICE_SLOW_MS = 10 * 60 * 1000
// The 10 s resend, the 15 s tick and every base update can each call these
// senders; on one connection they send at most once per this gap.
const DEVICE_GAP_MS = 5000
function spaced (entry, kind, now = Date.now()) {
  const k = 'last' + kind
  if (entry[k] && now - entry[k] < DEVICE_GAP_MS) return false
  entry[k] = now
  return true
}
const isHex32 = (s) => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s)
const cleanLabel = (s) => String(s == null ? '' : s).trim().slice(0, 40)

function signPersonal (ctx, value) {
  return signValue({ ...value, v: 1, pubkey: pubkeyHex(ctx), updatedAt: Date.now() }, ctx.identity.secretKey)
}
function strip (row) { const { sig, pubkey, updatedAt, v, ...keep } = row; return keep }
function stripCare (row) { const { sig, signer, updatedAt, v, ...keep } = row; return keep }

// --- the request channel -------------------------------------------------------
//
// One state per swarm (a test runs two phones in one process). Every connection
// gets a pair listener, so a channel the other side opens for a care base this
// phone has mounted is accepted. A joiner opens the channel itself for each
// request still waiting, sends the request on open and again every RESEND_MS
// until it has an answer that ends it. An owner device answers each request.

const states = new WeakMap() // swarm -> state

function stateFor (ctx) {
  const swarm = ctx.swarm
  if (!swarm) return null
  let st = states.get(swarm)
  if (st) return st
  st = { ctx, channels: new Map(), queue: Promise.resolve(), watched: new WeakSet(), helped: new WeakSet(), refresh: null, asks: new Map(), rows: Promise.resolve() }
  states.set(swarm, st)
  sweepLeaving(ctx).catch(() => {})
  const onConn = (conn) => attachConn(st, conn)
  if (typeof swarm.on === 'function') swarm.on('connection', onConn)
  for (const conn of swarm.connections || []) attachConn(st, conn)
  return st
}

// One read-modify-write of a helping: row at a time on this phone (an answer
// and a voucher can arrive together).
function rowLock (st, fn) {
  const next = st.rows.catch(() => {}).then(fn)
  st.rows = next.catch(() => {})
  return next
}

function attachConn (st, conn) {
  let mux
  try { mux = Protomux.from(conn) } catch { return }
  try { mux.pair({ protocol: hw.PROTOCOL }, (id) => openChannel(st, conn, b4a.toString(id))) } catch {}
  // Requests this phone may still be waiting on (sendRequest checks).
  profiles.helpingRows(st.ctx).then((rows) => {
    for (const r of rows) openChannel(st, conn, r.groupId)
  }).catch(() => {})
  leavingRows(st.ctx).then((rows) => {
    for (const r of rows) openChannel(st, conn, r.groupId)
  }).catch(() => {})
}

function openChannel (st, conn, groupId) {
  const { ctx } = st
  if (!ctx.bases.get(groupId)) return null
  let mux
  try { mux = Protomux.from(conn) } catch { return null }
  let msg = null
  let timer = null
  const entry = { send: (m) => { try { msg.send(m); return true } catch { return false } } }
  const ch = mux.createChannel({
    protocol: hw.PROTOCOL,
    id: b4a.from(groupId),
    onopen () {
      if (!st.channels.has(groupId)) st.channels.set(groupId, new Set())
      st.channels.get(groupId).add(entry)
      sendRequest(st, groupId, entry).catch(() => {})
      // Owner: this base was moved; a member who stayed may be on the other end.
      move.pointerFor(ctx, groupId).then((row) => { if (row) entry.send({ t: 'moved', row }) }).catch(() => {})
      // Resend while a request is open; stop once there is nothing to ask on
      // this base (an owner's own base, or a helper already answered), so an
      // idle connection does not wake the worklet every 10 s. help:leave sends
      // on open channels itself.
      timer = setInterval(() => {
        sendRequest(st, groupId, entry).then((r) => { if (r === IDLE && timer) { clearInterval(timer); timer = null } }).catch(() => {})
      }, RESEND_MS)
      if (timer && typeof timer.unref === 'function') timer.unref()
    },
    onclose () {
      if (timer) clearInterval(timer)
      st.channels.get(groupId)?.delete(entry)
    },
  })
  if (!ch) return null // already open on this connection
  msg = ch.addMessage({
    encoding: c.json,
    onmessage: (m) => { onMessage(st, groupId, entry, m).catch(() => {}) },
  })
  ch.open()
  return ch
}

// Joiner: send our request if this care base has one still waiting.
// sendRequest's answer when this base has nothing to ask, now or later on this
// connection.
const IDLE = 'idle'

async function sendRequest (st, groupId, entry) {
  // Devices the person removed: tell the owner until an owner device answers.
  const offs = (await sendDeviceOffs(st, groupId, entry).catch(() => 0)) + (await sendAnchorOff(st, groupId, entry).catch(() => 0))
  const r = await sendMain(st, groupId, entry)
  return offs && r === IDLE ? false : r
}

async function sendMain (st, groupId, entry) {
  const { ctx } = st
  // Left on this phone: say so until an owner device answers.
  const leaving = (await ctx.localDb.get(LEAVING + groupId).catch(() => null))?.value
  if (leaving) {
    // A marker from before the invite was kept cannot be answered; drop it.
    if (!leaving.inv) { await dropLeaving(ctx, groupId); return IDLE }
    return entry.send({ t: 'left', left: hw.signLeft({ groupId, inv: leaving.inv }, ctx.identity, pubkeyHex(ctx)) })
  }
  const row = await profiles.helpingRow(ctx, groupId)
  if (!row) return IDLE
  // Joined on another own device: that device asks, never this one (it would
  // ask with a spent invite and get 'used'). This one may ask to write with
  // the voucher that device signed for it.
  if (!profiles.madeHere(ctx, row)) return sendDevice(st, groupId, entry, row)
  const base = ctx.bases.get(groupId)
  if (!base || !base.local) return false
  // Followed a move: ask to write on the new base, bound to the member row
  // the owner carried over (no invite).
  if (row.movedFrom) {
    if (base.writable) { move.finishFollow(ctx, row).catch(() => {}); return false }
    return entry.send({ t: 'rejoin', req: mw.signRejoin({ groupId, writerKey: b4a.toString(base.local.key, 'hex') }, ctx.identity) })
  }
  const info = await profiles.helpingInfo(ctx, row)
  if (info.state !== 'waiting') return IDLE // helping, refused or removed: nothing to ask
  const req = hw.signRequest({ groupId, inv: row.inv, writerKey: b4a.toString(base.local.key, 'hex'), displayName: row.displayName }, ctx.identity, pubkeyHex(ctx))
  return entry.send({ t: 'req', req })
}

async function onMessage (st, groupId, entry, m) {
  if (!m || typeof m !== 'object') return
  if (m.t === 'req') {
    // One request at a time, so two people with one link cannot both bind it.
    st.queue = st.queue.then(() => handleRequest(st, groupId, entry, m.req)).catch(() => {})
    return st.queue
  }
  if (m.t === 'ans') return handleAnswer(st, groupId, m.ans)
  if (m.t === 'rejoin') {
    st.queue = st.queue.then(async () => {
      const r = await move.handleRejoin(st.ctx, groupId, m.req)
      if (r && r.inv) entry.send({ t: 'ans', ans: hw.signAnswer({ groupId, inv: r.inv, state: r.answer }, st.ctx.identity, pubkeyHex(st.ctx)) })
    }).catch(() => {})
    return st.queue
  }
  if (m.t === 'moved') return move.followMove(st.ctx, deps(st), groupId, m.row)
  if (m.t === 'left') {
    st.queue = st.queue.then(() => handleLeft(st, groupId, entry, m.left)).catch(() => {})
    return st.queue
  }
  if (m.t === 'leftOk') {
    st.queue = st.queue.then(() => handleLeftOk(st, groupId, m.ok)).catch(() => {})
    return st.queue
  }
  if (m.t === 'device') {
    st.queue = st.queue.then(() => handleDevice(st, groupId, entry, m)).catch(() => {})
    return st.queue
  }
  if (m.t === 'deviceOff') {
    st.queue = st.queue.then(() => handleDeviceOff(st, groupId, entry, m.off)).catch(() => {})
    return st.queue
  }
  if (m.t === 'deviceOffOk') {
    st.queue = st.queue.then(() => handleDeviceOffOk(st, groupId, m.ok)).catch(() => {})
    return st.queue
  }
  if (m.t === 'anchorOff') {
    st.queue = st.queue.then(() => handleAnchorOff(st, groupId, entry, m.off)).catch(() => {})
    return st.queue
  }
  if (m.t === 'anchorOffOk') {
    st.queue = st.queue.then(() => handleAnchorOffOk(st, groupId, m.ok)).catch(() => {})
    return st.queue
  }
}

// --- a helper's other devices ---------------------------------------------------

// Active helper members admitted on `helper`'s voucher.
async function viaCount (base, helper) {
  let n = 0
  for await (const { value } of base.view.createReadStream(wire.MEMBER_RANGE)) {
    if (value && wire.roleOf(value) === 'helper' && value.via === helper) n++
  }
  return n
}

// Owner: B asks to write, with A's voucher. Checks in hw.decideDevice; on
// admit the member row (role helper, A's inv and name, via A), then the
// owner-signed addWriter with role helper. No prompt, no notification.
async function handleDevice (st, groupId, entry, m) {
  const { ctx } = st
  if (!hw.HELPER_DEVICES) return // rollback: as an older owner, no answer
  const req = m && m.req
  const voucher = m && m.voucher
  if (!req || typeof req !== 'object' || !voucher || typeof voucher !== 'object') return
  if (!(await amOwner(ctx, groupId))) return
  const own = await profiles.ownProfileFor(ctx, groupId)
  const base = ctx.bases.get(groupId)
  if (!own || !base) return
  const helper = dw.isHex64(voucher.helper) ? voucher.helper : null
  const device = dw.isHex64(req.pubkey) ? req.pubkey : null
  const d = hw.decideDevice({
    req,
    voucher,
    groupId,
    currentGroupId: own.groupId,
    helperMember: helper ? await profiles.viewGet(base, wire.memberKey(helper)) : null,
    invite: isHex32(voucher.inv) ? await getPersonal(ctx.localDb, inviteKey(own.profileId, voucher.inv)) : null,
    deviceMember: device ? await profiles.viewGet(base, wire.memberKey(device)) : null,
    viaCount: helper ? await viaCount(base, helper) : 0,
  })
  if (d.admit) {
    const helperMember = await profiles.viewGet(base, wire.memberKey(helper))
    const member = { pubkey: device, role: 'helper', addedBy: pubkeyHex(ctx), addedAt: Date.now(), writerKey: req.writerKey, inv: voucher.inv, via: helper }
    if (helperMember && helperMember.displayName) member.displayName = helperMember.displayName
    await putCare(ctx, groupId, wire.memberKey(device), member)
    await ctx.append(groupId, signAddWriter(req.writerKey, { groupId, identity: ctx.identity, role: 'helper' }))
    ctx.emit('help:changed', { groupId })
  }
  rca('helpDevice ' + (d.admit ? 'admit' : 'refuse:' + d.reason) + ' g=' + short(groupId) + ' helper=' + short(helper) + ' device=' + short(device))
  if (d.answer) entry.send({ t: 'ans', ans: hw.signAnswer({ groupId, inv: voucher.inv, state: d.answer }, ctx.identity, pubkeyHex(ctx)) })
}

// Owner: A says the person removed device B. B's member row is marked removed
// and its writer revoked. No move: B keeps what it already read.
async function handleDeviceOff (st, groupId, entry, off) {
  const { ctx } = st
  if (!off || typeof off !== 'object') return
  if (!(await amOwner(ctx, groupId))) return
  const own = await profiles.ownProfileFor(ctx, groupId)
  const base = ctx.bases.get(groupId)
  if (!own || !base) return
  const helper = dw.isHex64(off.helper) ? off.helper : null
  const device = dw.isHex64(off.device) ? off.device : null
  const deviceMember = device ? await profiles.viewGet(base, wire.memberKey(device)) : null
  const d = hw.decideDeviceOff({
    off,
    groupId,
    currentGroupId: own.groupId,
    helperMember: helper ? await profiles.viewGet(base, wire.memberKey(helper)) : null,
    invite: isHex32(off.inv) ? await getPersonal(ctx.localDb, inviteKey(own.profileId, off.inv)) : null,
    deviceMember,
  })
  if (d.revoke) {
    await putCare(ctx, groupId, wire.memberKey(device), { ...stripCare(deviceMember), removed: true })
    if (dw.isHex64(deviceMember.writerKey)) await ctx.append(groupId, mintRevokeWriter(deviceMember.writerKey, { groupId, identity: ctx.identity }))
    ctx.emit('help:changed', { groupId })
  }
  rca('helpDevice ' + (d.revoke ? 'off' : 'off-refuse:' + d.reason) + ' g=' + short(groupId) + ' helper=' + short(helper) + ' device=' + short(device))
  if (d.ok) entry.send({ t: 'deviceOffOk', ok: hw.signDeviceOffOk({ groupId, inv: off.inv, device: off.device }, ctx.identity, pubkeyHex(ctx)) })
}

// Helper (A): the device-offs this phone still owes on this care base.
async function deviceOffMarkers (ctx, groupId) {
  const prefix = move.DEVICE_OFF + groupId + ':'
  const out = []
  for await (const { key, value } of ctx.localDb.createReadStream({ gt: prefix, lt: prefix + '~' })) if (value) out.push({ key, ...value })
  return out
}

async function sendDeviceOffs (st, groupId, entry) {
  const { ctx } = st
  const now = Date.now()
  const live = []
  for (const mk of await deviceOffMarkers(ctx, groupId)) {
    if (now - (mk.at || 0) >= hw.DEVICE_OFF_MAX_MS || !isHex32(mk.inv) || !dw.isHex64(mk.device)) { await ctx.localDb.del(mk.key).catch(() => {}); continue }
    live.push(mk)
  }
  if (!live.length || !spaced(entry, 'Off', now)) return live.length
  for (const mk of live) entry.send({ t: 'deviceOff', off: hw.signDeviceOff({ groupId, inv: mk.inv, device: mk.device }, ctx.identity, pubkeyHex(ctx)) })
  return live.length
}

// Helper (A): an owner device handled our device-off.
async function handleDeviceOffOk (st, groupId, ok) {
  const { ctx } = st
  if (!ok || typeof ok !== 'object' || !dw.isHex64(ok.device)) return
  const key = move.DEVICE_OFF + groupId + ':' + ok.device
  const mk = (await ctx.localDb.get(key).catch(() => null))?.value
  if (!mk || !hw.validDeviceOffOk(ok, groupId, mk.inv, mk.device)) return
  const base = ctx.bases.get(groupId)
  const signer = base ? await profiles.viewGet(base, wire.memberKey(ok.pubkey)) : null
  const row = await profiles.helpingRow(ctx, groupId)
  if (wire.roleOf(signer) !== 'owner' && !(row && ok.pubkey === row.owner)) return
  await ctx.localDb.del(key).catch(() => {})
}

// --- removing the helper's device from another of their devices -------------------
//
// proposals/2026-12-04-removing-a-helper-device-from-another.md.

// Owner: B says the person removed A, the helper this owner approved, from
// their devices. Checks in hw.decideAnchorOff; then B becomes the helper. The
// writes go in this order so a sweep in between (sweepVouched, here or on an
// older owner device) never sees a device on A's voucher while A is removed.
// No move: A keeps what it already read.
async function handleAnchorOff (st, groupId, entry, off) {
  const { ctx } = st
  if (!hw.HELPER_REANCHOR) return // rollback: as an older owner, no answer
  if (!off || typeof off !== 'object') return
  if (!(await amOwner(ctx, groupId))) return
  const own = await profiles.ownProfileFor(ctx, groupId)
  const base = ctx.bases.get(groupId)
  if (!own || !base) return
  const removed = dw.isHex64(off.removed) ? off.removed : null
  const by = dw.isHex64(off.by) ? off.by : null
  const removedMember = removed ? await profiles.viewGet(base, wire.memberKey(removed)) : null
  const byMember = by ? await profiles.viewGet(base, wire.memberKey(by)) : null
  const d = hw.decideAnchorOff({
    off,
    groupId,
    currentGroupId: own.groupId,
    removedMember,
    byMember,
    invite: isHex32(off.inv) ? await getPersonal(ctx.localDb, inviteKey(own.profileId, off.inv)) : null,
  })
  if (d.reanchor) {
    const now = Date.now()
    const { via, ...keep } = stripCare(byMember)
    await putCare(ctx, groupId, wire.memberKey(by), { ...keep, anchoredFrom: removed, anchoredAt: now })
    for (const { value } of await readMembers(base)) {
      if (!value || value.pubkey === by || value.via !== removed || wire.roleOf(value) !== 'helper') continue
      await putCare(ctx, groupId, wire.memberKey(value.pubkey), { ...stripCare(value), via: by })
    }
    await putCare(ctx, groupId, wire.memberKey(removed), { ...stripCare(removedMember), removed: true, replacedBy: by, replacedAt: now })
    if (dw.isHex64(removedMember.writerKey)) await ctx.append(groupId, mintRevokeWriter(removedMember.writerKey, { groupId, identity: ctx.identity }))
    // The invite now names B: help:remove, Leave and the Sharing list use it.
    const cur = await getPersonal(ctx.localDb, inviteKey(own.profileId, off.inv))
    if (cur) await putPersonal(ctx, 'helper', inviteKey(own.profileId, off.inv), signPersonal(ctx, { ...strip(cur), anchor: by, replacedAt: now }))
    ctx.emit('help:changed', { groupId })
  }
  rca('helpAnchor ' + (d.reanchor ? 'reanchor' : 'refuse:' + d.reason) + ' g=' + short(groupId) + ' old=' + short(removed) + ' new=' + short(by))
  if (d.ok) entry.send({ t: 'anchorOffOk', ok: hw.signAnchorOk({ groupId, inv: off.inv, removed: off.removed }, ctx.identity, pubkeyHex(ctx)) })
}

// Helper's device (B): tell the owner, until it answers or 30 days pass.
async function sendAnchorOff (st, groupId, entry) {
  const { ctx } = st
  const key = ANCHOR + groupId
  const mk = (await ctx.localDb.get(key).catch(() => null))?.value
  if (!mk) return 0
  if (!hw.HELPER_REANCHOR || Date.now() - (mk.at || 0) >= hw.ANCHOR_OFF_MAX_MS || !isHex32(mk.inv) || !dw.isHex64(mk.removed)) {
    await ctx.localDb.del(key).catch(() => {})
    return 0
  }
  if (!spaced(entry, 'Anchor')) return 1
  if (!st.anchorLog) st.anchorLog = new Set()
  if (!st.anchorLog.has('sent' + groupId)) {
    st.anchorLog.add('sent' + groupId)
    rca('anchor sent g=' + short(groupId) + ' old=' + short(mk.removed))
  }
  entry.send({ t: 'anchorOff', off: hw.signAnchorOff({ groupId, inv: mk.inv, removed: mk.removed }, ctx.identity, pubkeyHex(ctx)) })
  return 1
}

// Helper's device (B): an owner device handled our anchorOff.
async function handleAnchorOffOk (st, groupId, ok) {
  const { ctx } = st
  if (!ok || typeof ok !== 'object') return
  const key = ANCHOR + groupId
  const mk = (await ctx.localDb.get(key).catch(() => null))?.value
  if (!mk || !hw.validAnchorOk(ok, groupId, mk.inv, mk.removed)) return
  const base = ctx.bases.get(groupId)
  const signer = base ? await profiles.viewGet(base, wire.memberKey(ok.pubkey)) : null
  const row = await profiles.helpingRow(ctx, groupId)
  if (wire.roleOf(signer) !== 'owner' && !(row && ok.pubkey === row.owner)) return
  await ctx.localDb.del(key).catch(() => {})
}

// Another own device, for a helping: row made on a device the person has since
// removed (`gone`). If the owner made this device the helper (`replacedBy`),
// write the row as our own. Else, if this device is the one to take over
// (hw.pickAnchor among `own`, the active devices), keep the anchorOff marker.
// Returns 'adopted', 'anchor', 'lost' or null.
async function anchorWork (st, row, own, gone) {
  const { ctx } = st
  const me = pubkeyHex(ctx)
  const g = row.groupId
  const base = ctx.bases.get(g)
  if (!base || !dw.isHex64(row.pubkey) || row.pubkey === me) return null
  const maker = await profiles.viewGet(base, wire.memberKey(row.pubkey))
  if (maker && maker.removed === true && maker.replacedBy === me) {
    const wrote = await rowLock(st, async () => {
      const fresh = await profiles.helpingRow(ctx, g)
      if (!fresh || fresh.pubkey !== row.pubkey) return false
      const { devices, ...keep } = strip(fresh)
      await putPersonal(ctx, 'helping', helpingKey(g), signPersonal(ctx, { ...keep, devices: {}, anchoredFrom: row.pubkey }))
      return true
    })
    await ctx.localDb.del(ANCHOR + g).catch(() => {})
    if (!wrote) return null
    rca('anchor adopted g=' + short(g) + ' old=' + short(row.pubkey))
    ctx.emit('help:changed', { groupId: g })
    return 'adopted'
  }
  if (!hw.HELPER_REANCHOR || !gone.has(row.pubkey)) return null
  if (!maker || wire.roleOf(maker) !== 'helper' || maker.via || maker.inv !== row.inv) return null
  const members = (await readMembers(base)).map((r) => r.value)
  const pick = hw.pickAnchor({ maker: row.pubkey, inv: row.inv, members, own })
  if (!st.anchorLog) st.anchorLog = new Set()
  if (!pick) {
    if (!st.anchorLog.has('lost' + g)) { st.anchorLog.add('lost' + g); rca('anchor lost g=' + short(g) + ' old=' + short(row.pubkey)) }
    return 'lost'
  }
  if (pick !== me) return null
  const key = ANCHOR + g
  if (!(await ctx.localDb.get(key).catch(() => null))?.value) await ctx.localDb.put(key, { at: Date.now(), inv: row.inv, removed: row.pubkey })
  return 'anchor'
}

// Another own device (B): ask an owner device to write, with the voucher the
// device that joined (A) put on its row for this one. A member row carried
// over by a move (no writer key yet) asks with rejoin instead.
async function sendDevice (st, groupId, entry, row) {
  const { ctx } = st
  const me = pubkeyHex(ctx)
  const base = ctx.bases.get(groupId)
  if (!base || !base.local || base.writable) return IDLE
  const writerKey = b4a.toString(base.local.key, 'hex')
  const mine = await profiles.viewGet(base, wire.memberKey(me))
  if (mine && mine.removed === true) return IDLE
  if (wire.roleOf(mine) === 'helper' && !mine.writerKey && mine.via === row.pubkey) {
    if (!spaced(entry, 'Device')) return false
    return entry.send({ t: 'rejoin', req: mw.signRejoin({ groupId, writerKey }, ctx.identity) })
  }
  if (!hw.HELPER_DEVICES) return IDLE
  const voucher = row.devices && typeof row.devices === 'object' ? row.devices[me] : null
  if (!hw.validVoucher(voucher, groupId) || voucher.device !== me || voucher.writerKey !== writerKey || voucher.helper !== row.pubkey) return IDLE
  let a = st.asks.get(groupId)
  if (!a || a.sig !== voucher.sig) { a = { sig: voucher.sig, tries: 0, last: 0, final: false, answer: null }; st.asks.set(groupId, a) }
  if (a.final) return IDLE
  const now = Date.now()
  if (a.tries >= DEVICE_FAST_TRIES && now - a.last < DEVICE_SLOW_MS) return false
  if (!spaced(entry, 'Device', now)) return false
  if (a.tries === 0) rca('device sent g=' + short(groupId) + ' helper=' + short(voucher.helper) + ' device=' + short(me))
  a.tries++
  a.last = now
  const req = hw.signDeviceRequest({ groupId, inv: voucher.inv, writerKey }, ctx.identity, me)
  return entry.send({ t: 'device', req, voucher })
}

// Another own device (B): an owner device answered our device request.
async function handleDeviceAnswer (st, groupId, row, ans) {
  const { ctx } = st
  const base = ctx.bases.get(groupId)
  const signer = base ? await profiles.viewGet(base, wire.memberKey(ans.pubkey)) : null
  if (wire.roleOf(signer) !== 'owner' && ans.pubkey !== row.owner) return
  const a = st.asks.get(groupId)
  if (!a) return
  if (a.answer !== ans.state) rca('device answer:' + ans.state + ' g=' + short(groupId) + ' helper=' + short(row.pubkey) + ' device=' + short(pubkeyHex(ctx)))
  a.answer = ans.state
  // approved: the addWriter arrives next. gone, used, expired: nothing more
  // to do with this voucher (a new one asks again). full: ask slowly.
  if (['approved', 'gone', 'used', 'expired', 'declined'].includes(ans.state)) a.final = true
  else if (ans.state === 'full') a.tries = Math.max(a.tries, DEVICE_FAST_TRIES)
  ctx.emit('help:changed', { groupId })
}

// Helper (A): vouch for each other own device that names a writer key on a
// care base this phone helps on, and drop the vouchers of devices the person
// removed (then tell the owner). Returns the groups whose row changed.
async function vouch (st, row, active, gone = new Set()) {
  const { ctx } = st
  const me = pubkeyHex(ctx)
  const g = row.groupId
  const base = ctx.bases.get(g)
  const cur = row.devices && typeof row.devices === 'object' && !Array.isArray(row.devices) ? row.devices : {}
  const next = { ...cur }
  let changed = false
  let offs = 0
  for (const pk of Object.keys(cur)) {
    if (active.has(pk)) continue
    delete next[pk]
    changed = true
    if (dw.isHex64(pk) && isHex32(row.inv)) {
      await ctx.localDb.put(move.DEVICE_OFF + g + ':' + pk, { at: Date.now(), inv: row.inv, device: pk })
      offs++
    }
    rca('voucher dropped g=' + short(g) + ' helper=' + short(me) + ' device=' + short(pk))
  }
  // A device on this phone's voucher that the person removed but that is not
  // on the row (vouchers are dropped when a move is followed): tell the owner
  // too (proposals/2026-12-04-removing-a-helper-device-from-another.md).
  if (base && isHex32(row.inv) && gone.size) {
    for (const { value } of await readMembers(base)) {
      if (!value || wire.roleOf(value) !== 'helper' || value.via !== me || value.inv !== row.inv || !gone.has(value.pubkey)) continue
      const key = move.DEVICE_OFF + g + ':' + value.pubkey
      if ((await ctx.localDb.get(key).catch(() => null))?.value) continue
      await ctx.localDb.put(key, { at: Date.now(), inv: row.inv, device: value.pubkey })
      offs++
      rca('voucher dropped g=' + short(g) + ' helper=' + short(me) + ' device=' + short(value.pubkey) + ' member')
    }
  }
  if (hw.HELPER_DEVICES && base && base.writable && !row.movedFrom && isHex32(row.inv)) {
    const mine = await profiles.viewGet(base, wire.memberKey(me))
    if (wire.roleOf(mine) === 'helper' && mine.inv === row.inv) {
      for (const d of active.values()) {
        const wk = d.writers[g]
        if (!wk) continue
        const m = await profiles.viewGet(base, wire.memberKey(d.pubkey))
        if (m && (m.removed === true || m.role === 'owner')) continue
        const admitted = !!(m && wire.roleOf(m) === 'helper' && m.writerKey === wk)
        if (!hw.needsVoucher(cur[d.pubkey], { groupId: g, inv: row.inv, writerKey: wk, admitted })) continue
        next[d.pubkey] = hw.signVoucher({ groupId: g, inv: row.inv, device: d.pubkey, writerKey: wk }, ctx.identity, me)
        changed = true
        rca('voucher signed g=' + short(g) + ' helper=' + short(me) + ' device=' + short(d.pubkey))
      }
    }
  }
  if (changed) {
    // Read again just before writing: another method may have written it.
    await rowLock(st, async () => {
      const fresh = await profiles.helpingRow(ctx, g)
      if (fresh && fresh.updatedAt === row.updatedAt) {
        await putPersonal(ctx, 'helping', helpingKey(g), signPersonal(ctx, { ...strip(fresh), devices: next }))
      }
    })
  }
  return offs
}

// Called from src/ownDevices.js on every run: vouch and drop on the device
// that joined, ask on the others. Returns how many rows it acted on.
async function deviceWork (ctx) {
  const st = stateFor(ctx)
  if (!st) return 0
  const me = pubkeyHex(ctx)
  const rows = await listPersonal(ctx.localDb, 'device:')
  const active = new Map(dw.otherDevices(rows, me).map((d) => [d.pubkey, d]))
  const gone = new Set(rows.filter((r) => dw.deviceState(r) === 'removed' && r.device !== me).map((r) => r.device))
  const own = new Set([me, ...active.keys()])
  let n = 0
  for (const row of await profiles.helpingRows(ctx)) {
    const g = row.groupId
    let send = false
    if (profiles.madeHere(ctx, row)) {
      await vouch(st, row, active, gone).catch(() => 0)
      if ((await deviceOffMarkers(ctx, g)).length) send = true
    } else if (ctx.bases.get(g)) {
      await anchorWork(st, row, own, gone).catch(() => null)
      send = true
    }
    if (!send) continue
    n++
    for (const conn of ctx.swarm?.connections || []) openChannel(st, conn, g)
    for (const e of st.channels.get(g) || []) sendRequest(st, g, e).catch(() => {})
  }
  return n
}

// Owner: helper members admitted on a voucher that should be gone. Run on
// every tick for the case an older owner device removed the helper and
// carried their devices into the move: a device whose invite is no longer
// approved, or whose helper is removed here, is removed (writer revoked, no
// move). With { all: true } every such device goes: the rollback sweep, run
// only if a real problem shows up (proposal, Rollback).
async function sweepVouched (ctx, own, { all = false } = {}) {
  const base = own && ctx.bases.get(own.groupId)
  if (!base || !base.writable || !(await amOwner(ctx, own.groupId))) return 0
  let n = 0
  for (const { value } of await readMembers(base)) {
    if (!value || wire.roleOf(value) !== 'helper' || !dw.isHex64(value.via)) continue
    let gone = all
    if (!gone && isHex32(value.inv)) {
      const invite = await getPersonal(ctx.localDb, inviteKey(own.profileId, value.inv))
      if (invite && ['removed', 'left', 'declined'].includes(invite.state)) gone = true
    }
    if (!gone) {
      const helper = await profiles.viewGet(base, wire.memberKey(value.via))
      if (helper && helper.removed === true) {
        // The helper's device was replaced by another of theirs: this device
        // stays, on the new helper (proposals/2026-12-04-removing-a-helper-
        // device-from-another.md).
        const nb = dw.isHex64(helper.replacedBy) ? await profiles.viewGet(base, wire.memberKey(helper.replacedBy)) : null
        if (nb && wire.roleOf(nb) === 'helper' && !nb.via && nb.inv === value.inv) {
          if (nb.pubkey !== value.pubkey) {
            await putCare(ctx, own.groupId, wire.memberKey(value.pubkey), { ...stripCare(value), via: nb.pubkey })
            rca('helpAnchor repoint g=' + short(own.groupId) + ' old=' + short(value.via) + ' new=' + short(nb.pubkey) + ' device=' + short(value.pubkey))
            n++
          }
          continue
        }
        gone = true
      }
    }
    if (!gone) continue
    await putCare(ctx, own.groupId, wire.memberKey(value.pubkey), { ...stripCare(value), removed: true })
    if (dw.isHex64(value.writerKey)) await ctx.append(own.groupId, mintRevokeWriter(value.writerKey, { groupId: own.groupId, identity: ctx.identity }))
    rca('helpDevice off g=' + short(own.groupId) + ' helper=' + short(value.via) + ' device=' + short(value.pubkey) + (all ? ' rollback' : ' sweep'))
    n++
  }
  if (n) ctx.emit('help:changed', { groupId: own.groupId })
  return n
}

async function readMembers (base) {
  const out = []
  for await (const r of base.view.createReadStream(wire.MEMBER_RANGE)) out.push(r)
  return out
}

// Owner: a helper left on their own phone. Same as Stop helping (their writer
// revoked, a fresh care base they cannot read), then the invite shows "left".
// Only for the admission the left names (its inv is on their member row): a
// kept copy from an earlier admission changes nothing. Answered with a signed
// 'leftOk' for that inv once handled, or straight away if it does not match,
// so their phone can drop its copy; a helper who came back holds another inv
// and ignores it.
async function handleLeft (st, groupId, entry, left) {
  const { ctx } = st
  if (!hw.validLeft(left, groupId)) return
  if (!(await amOwner(ctx, groupId))) return
  const own = await profiles.ownProfileFor(ctx, groupId)
  const base = ctx.bases.get(groupId)
  const member = base ? await profiles.viewGet(base, wire.memberKey(left.pubkey)) : null
  // A device admitted on a helper's voucher (`via`) cannot leave for the
  // helper: only the helper the owner approved can.
  if (own && own.groupId === groupId && member && wire.roleOf(member) === 'helper' && member.removed !== true && member.inv === left.inv && !member.via) {
    const row = (await listPersonal(ctx.localDb, 'helper:' + own.profileId + ':')).find((r) => r.inv === left.inv && r.request && (r.anchor || r.request.pubkey) === left.pubkey && r.state === 'approved')
    await moveCare(ctx, [left.pubkey], own.profileId)
    if (row) {
      const cur = await getPersonal(ctx.localDb, inviteKey(own.profileId, row.inv))
      await putPersonal(ctx, 'helper', inviteKey(own.profileId, row.inv), signPersonal(ctx, { ...strip(cur || row), state: 'left', endedAt: Date.now() }))
    }
    ctx.emit('help:changed', { groupId })
  }
  entry.send({ t: 'leftOk', ok: hw.signLeftOk({ groupId, inv: left.inv }, ctx.identity, pubkeyHex(ctx)) })
}

// Helper: an owner device handled our left. Drop the copy only for a leftOk
// signed by an owner of this care base (or the device that made the link) for
// the invite we left.
async function handleLeftOk (st, groupId, ok) {
  const { ctx } = st
  const leaving = (await ctx.localDb.get(LEAVING + groupId).catch(() => null))?.value
  if (!leaving || !hw.validLeftOk(ok, groupId, leaving.inv)) return
  const base = ctx.bases.get(groupId)
  const signer = base ? await profiles.viewGet(base, wire.memberKey(ok.pubkey)).catch(() => null) : null
  const isOwner = signer && wire.roleOf(signer) === 'owner' && signer.removed !== true
  if (!isOwner && ok.pubkey !== leaving.owner) return
  await dropLeaving(ctx, groupId)
}

// What src/careMove.js needs from this file.
function deps (st) {
  return {
    refreshShares: _refreshShares,
    push: (groupId, msg) => { for (const e of st.channels.get(groupId) || []) e.send(msg) },
    openChannels: (groupId) => {
      for (const conn of st.ctx.swarm?.connections || []) openChannel(st, conn, groupId)
      for (const e of st.channels.get(groupId) || []) sendRequest(st, groupId, e).catch(() => {})
      watchHelpedBase(st, groupId)
    },
  }
}

// Helper: watch a care base this phone helps on for a `moved` pointer (the
// owner removed someone) and, after following one, for becoming a writer on
// the new base.
function watchHelpedBase (st, groupId) {
  const base = st.ctx.bases.get(groupId)
  if (!base || typeof base.on !== 'function' || st.helped.has(base)) return
  st.helped.add(base)
  let t = null
  const check = () => { checkHelped(st, groupId).catch(() => {}) }
  base.on('update', () => {
    if (t) return
    t = setTimeout(() => { t = null; check() }, 300)
    if (typeof t.unref === 'function') t.unref()
  })
  check()
}

async function checkHelped (st, groupId) {
  const { ctx } = st
  const row = await profiles.helpingRow(ctx, groupId)
  if (!row || !profiles.madeHere(ctx, row)) return
  const base = ctx.bases.get(groupId)
  if (!base) return
  if (row.movedFrom && base.writable) await move.finishFollow(ctx, row)
  const pointer = await profiles.viewGet(base, mw.MOVED_KEY)
  if (pointer) await move.followMove(ctx, deps(st), groupId, pointer)
}

// The invite row for this care base and inv, on an owner device.
async function findInvite (ctx, groupId, inv) {
  const own = await profiles.ownProfileFor(ctx, groupId)
  if (!own || own.groupId !== groupId) return null
  return getPersonal(ctx.localDb, inviteKey(own.profileId, inv))
}

async function amOwner (ctx, groupId) {
  const base = ctx.bases.get(groupId)
  if (!base) return false
  return wire.roleOf(await profiles.viewGet(base, wire.memberKey(pubkeyHex(ctx)))) === 'owner'
}

// Owner: a request arrived.
async function handleRequest (st, groupId, entry, req) {
  const { ctx } = st
  if (!hw.validRequest(req, groupId)) return
  if (req.pubkey === pubkeyHex(ctx)) return
  if (!(await amOwner(ctx, groupId))) return
  const invite = await findInvite(ctx, groupId, req.inv)
  const d = hw.decideRequest(invite, req)
  if (d.bind) {
    const next = { ...strip(invite), state: 'waiting', request: { pubkey: req.pubkey, writerKey: req.writerKey, displayName: req.displayName, requestedAt: Date.now() } }
    await putPersonal(ctx, 'helper', inviteKey(invite.profileId, invite.inv), signPersonal(ctx, next))
    ctx.emit('help:changed', { groupId })
    // The shell turns this into "Al wants to help" when the app is not in front.
    // Only on the first bind: a request sent again gets 'waiting' without binding.
    ctx.emit('help:request', { groupId, inv: invite.inv, name: req.displayName || '' })
  }
  entry.send({ t: 'ans', ans: hw.signAnswer({ groupId, inv: req.inv, state: d.answer }, ctx.identity, pubkeyHex(ctx)) })
}

// Owner: tell a waiting joiner on any open channel (after Decline).
async function pushAnswer (ctx, groupId, inv, state) {
  const st = stateFor(ctx)
  if (!st) return
  const ans = hw.signAnswer({ groupId, inv, state }, ctx.identity, pubkeyHex(ctx))
  for (const e of st.channels.get(groupId) || []) e.send({ t: 'ans', ans })
}

// Joiner: an owner device answered.
async function handleAnswer (st, groupId, ans) {
  const { ctx } = st
  const row = await profiles.helpingRow(ctx, groupId)
  if (!row || !hw.validAnswer(ans, groupId, row.inv)) return
  // Never write the answer onto a row another own device made. On such a
  // device it answers this device's own request (sendDevice).
  if (!profiles.madeHere(ctx, row)) return handleDeviceAnswer(st, groupId, row, ans)
  // Only an owner of this care base (its member rows are readable here) or
  // the device that made the link may answer.
  const base = ctx.bases.get(groupId)
  const signerRole = base ? wire.roleOf(await profiles.viewGet(base, wire.memberKey(ans.pubkey))) : null
  if (signerRole !== 'owner' && ans.pubkey !== row.owner) return
  if (row.movedFrom) { checkHelped(st, groupId).catch(() => {}); return } // a rejoin answer: being a writer is what counts
  const wrote = await rowLock(st, async () => {
    const cur = await profiles.helpingRow(ctx, groupId)
    if (!cur || cur.inv !== row.inv || cur.answer === ans.state) return false
    await putPersonal(ctx, 'helping', helpingKey(groupId), signPersonal(ctx, { ...strip(cur), answer: ans.state, answeredAt: Date.now() }))
    return true
  })
  if (wrote) ctx.emit('help:changed', { groupId })
}

// The owner's care base updated (a helper marked a pill): keep what viewers see
// current, a moment later, without the owner opening the app.
function watchOwnBase (st, own, refreshShares) {
  if (!own || typeof refreshShares !== 'function') return
  const base = st.ctx.bases.get(own.groupId)
  if (!base || typeof base.on !== 'function' || st.watched.has(base)) return
  st.watched.add(base)
  let t = null
  base.on('update', () => {
    if (t) return
    t = setTimeout(() => { t = null; refreshShares(st.ctx).catch(() => {}) }, 2000)
    if (typeof t.unref === 'function') t.unref()
  })
}

function watchOwnBases (st) {
  return profiles.ownProfiles(st.ctx).then((rows) => { for (const own of rows) watchOwnBase(st, own, _refreshShares) }).catch(() => {})
}

// Start listening for requests (owner) and asking (joiner). Called from
// care:status at boot and from every help: method. refreshShares comes from
// careMethods, which requires this file.
let _refreshShares = null
function ensure (ctx, refreshShares) {
  if (refreshShares) _refreshShares = refreshShares
  const st = stateFor(ctx)
  if (!st) return null
  watchOwnBases(st)
  profiles.helpingRows(ctx).then((rows) => { for (const r of rows) watchHelpedBase(st, r.groupId) }).catch(() => {})
  if (!st.resumed) {
    // Once per start: finish a move the app was killed in the middle of.
    st.resumed = true
    move.resumeMoves(ctx, deps(st)).then(() => watchOwnBases(st)).catch(() => {})
  }
  return st
}

// --- what the lists show --------------------------------------------------------

async function publicInvite (ctx, row, now = Date.now()) {
  const view = hw.inviteView(row, now)
  // A helper with other devices shows once, with "2 devices" (the helper's
  // own device plus those admitted on its voucher).
  // The helper is the device the owner approved, or the one that took over
  // from it (row.anchor).
  const helperPk = row.anchor || row.request?.pubkey || null
  let devices = 1
  const base = view === 'helping' && helperPk ? ctx.bases.get(row.groupId) : null
  if (base) devices += await viaCount(base, helperPk).catch(() => 0)
  const out = {
    inv: row.inv,
    label: row.label || '',
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    state: view, // 'open' | 'expired' | 'waiting' | 'helping'
    link: view === 'open' ? row.link : null,
    name: row.request?.displayName || '',
    pubkey: helperPk,
    devices,
    // When another of the helper's devices took over (the quiet Sharing line).
    replacedAt: view === 'helping' && typeof row.replacedAt === 'number' ? row.replacedAt : null,
  }
  return out
}

async function publicHelping (ctx, row) {
  const info = await profiles.helpingInfo(ctx, row)
  const map = await profiles.remindMap(ctx)
  return {
    id: info.id,
    groupId: info.groupId,
    state: info.state, // 'waiting' | 'helping' | 'declined' | 'expired' | 'used' | 'gone' | 'removed'
    name: info.name,
    displayName: info.displayName,
    linked: !!info.linked,
    joinedAt: row.joinedAt || null,
    remind: profiles.remindOn(map, { id: info.id, own: false }),
  }
}

// The own profile a helper method acts on (`care`, else the one shown).
async function requireOwn (ctx, care) {
  const own = await profiles.ownTarget(ctx, care)
  if (!own) throw new Error('no profile yet')
  if (!ctx.bases.get(own.groupId)) throw new Error('the care log is not open yet')
  if (!(await amOwner(ctx, own.groupId))) throw new Error('only the person themselves can do this')
  return own
}

// The invite `inv` and the own profile it belongs to. An invite id is unique,
// so without `care` every own profile is searched.
async function findOwnInvite (ctx, inv, care) {
  const list = care ? [await requireOwn(ctx, care)] : await profiles.ownProfiles(ctx)
  for (const own of list) {
    const row = await getPersonal(ctx.localDb, inviteKey(own.profileId, String(inv)))
    if (row) {
      const ready = care ? own : await requireOwn(ctx, own.profileId)
      return { own: ready, row }
    }
  }
  if (!list.length) throw new Error('no profile yet')
  throw new Error('invite not found')
}

// A helper link that ended unused has the care log's keys inside, so the log
// moves to new ones (hw.endedLink says when). Called on every tick
// (src/ownDevices.js), after Cancel and Decline and before a new link is made.
async function endLinks (ctx, own) {
  const base = ctx.bases.get(own.groupId)
  if (!base || !base.writable || !(await amOwner(ctx, own.groupId))) return false
  const end = hw.endedLink(await listPersonal(ctx.localDb, 'helper:' + own.profileId + ':'), { groupId: own.groupId, me: pubkeyHex(ctx) })
  if (!end) return false
  rca('link ' + end.why + ', new keys, g=' + short(own.groupId))
  await moveCare(ctx, [], own.profileId, end.linkUntil)
  return true
}

// --- methods --------------------------------------------------------------------

const methods = {
  // Make a helper link for one person.
  //   label  who it is for, shown on the owner's list
  //   care   the own profile (profileId); default the one shown
  'help:create': async ({ label = '', care } = {}, ctx) => {
    ensure(ctx)
    await endLinks(ctx, await requireOwn(ctx, care)).catch(() => {})
    const own = await requireOwn(ctx, care)
    const inv = newEntityId()
    const now = Date.now()
    const link = encodeHelpLink({ bootstrap: own.careBaseKey, encryptionKey: own.careEncKey, groupId: own.groupId, groupKey: own.groupKey, inv, owner: pubkeyHex(ctx), ts: now })
    const row = { inv, profileId: own.profileId, groupId: own.groupId, label: cleanLabel(label), createdAt: now, expiresAt: now + hw.INVITE_TTL_MS, link, state: 'open' }
    await putPersonal(ctx, 'helper', inviteKey(own.profileId, inv), signPersonal(ctx, row))
    return { inv, link, label: row.label, expiresAt: row.expiresAt }
  },

  // Invites still open or waiting, and current helpers.
  'help:list': async ({ care } = {}, ctx) => {
    ensure(ctx)
    const own = await profiles.ownTarget(ctx, care)
    if (!own) return []
    const rows = await listPersonal(ctx.localDb, 'helper:' + own.profileId + ':')
    rows.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
    const out = []
    for (const r of rows) {
      const p = await publicInvite(ctx, r)
      if (p.state !== 'ended') out.push(p)
    }
    return out
  },

  'help:approve': async ({ inv, care } = {}, ctx) => {
    ensure(ctx)
    const { own, row } = await findOwnInvite(ctx, inv, care)
    if (row.state === 'approved') return { ok: true, already: true }
    if (row.state !== 'waiting' || !row.request) throw new Error('nobody is waiting on this invite')
    const me = pubkeyHex(ctx)
    const req = row.request
    const base = ctx.bases.get(own.groupId)
    const cur = await profiles.viewGet(base, wire.memberKey(req.pubkey))
    if (wire.roleOf(cur) === 'owner') throw new Error('this is one of your own devices')
    // Member row first: the apply step reads the writer key from it, and the
    // pair hello path (src/admission.js) admits only keys named on one.
    const member = { pubkey: req.pubkey, role: 'helper', addedBy: me, addedAt: Date.now(), writerKey: req.writerKey, inv: row.inv }
    if (req.displayName) member.displayName = req.displayName
    await putCare(ctx, own.groupId, wire.memberKey(req.pubkey), member)
    await ctx.append(own.groupId, signAddWriter(req.writerKey, { groupId: own.groupId, identity: ctx.identity, role: 'helper' }))
    await putPersonal(ctx, 'helper', inviteKey(own.profileId, row.inv), signPersonal(ctx, { ...strip(row), state: 'approved', approvedAt: Date.now() }))
    pushAnswer(ctx, own.groupId, row.inv, 'approved').catch(() => {})
    return { ok: true }
  },

  // No to a waiting person, or cancel an invite nobody used.
  'help:decline': async ({ inv, care } = {}, ctx) => {
    ensure(ctx)
    const { own, row } = await findOwnInvite(ctx, inv, care)
    if (row.state === 'approved') throw new Error('they are helping already; use Stop helping')
    if (row.state === 'declined') return { ok: true, already: true }
    await putPersonal(ctx, 'helper', inviteKey(own.profileId, row.inv), signPersonal(ctx, { ...strip(row), state: 'declined', endedAt: Date.now() }))
    if (row.request) pushAnswer(ctx, own.groupId, row.inv, 'declined').catch(() => {})
    endLinks(ctx, own).catch(() => {}) // the next tick tries again
    return { ok: true }
  },

  // "Stop helping": they can no longer write. Their member row is marked
  // removed (so every row they sign from now on is ignored) and their writer
  // is revoked. Then the profile moves to a fresh care base (src/careMove.js),
  // so they stop receiving new entries too. Returns once the new base is in
  // use; the old one is dropped when everyone who stayed has moved over.
  'help:remove': async ({ inv, care } = {}, ctx) => {
    const st = ensure(ctx)
    const { own, row } = await findOwnInvite(ctx, inv, care)
    if (row.state !== 'approved' || !row.request) throw new Error('they are not helping')
    // The marker goes down first, then the revoke and the move: a move cut
    // short anywhere finishes on the next start (src/careMove.js).
    const m = await move.startMove(ctx, st ? deps(st) : { refreshShares: _refreshShares }, { from: own.groupId, removed: [row.anchor || row.request.pubkey] })
    if (st) watchOwnBase(st, await profiles.ownProfileById(ctx, own.profileId), _refreshShares)
    return { ok: true, movedTo: m.to?.groupId || null }
  },

  // Open a helper link and ask to help.
  //   link         https://peerloomllc.com/care/help#... (or pear:// / pearcare://)
  //   displayName  what the owner should call them
  'help:join': async ({ link, displayName = '' } = {}, ctx) => {
    let parsed
    try { parsed = parseHelpLink(link) } catch {
      throw new Error('This is not a PearCare helper link. Check you copied all of it.')
    }
    const own = await profiles.ownProfileFor(ctx, parsed.groupId)
    if (own) throw new Error('This is your own helper link. Send it to the person who will help you.')
    const cur = await getPersonal(ctx.localDb, helpingKey(parsed.groupId))
    if (cur && !cur.removed && !profiles.madeHere(ctx, cur)) throw new Error('You already help them from your other device.')
    const same = cur && !cur.removed && cur.inv === parsed.inv
    if (!same && helpLinkExpired(parsed)) throw new Error('This invite is more than a day old. Ask them for a new one.')
    const name = hw.cleanName(displayName)
    // Left this care log and the owner has not answered yet: the leave
    // finishes first, so a kept copy of it can never undo a later join
    // (proposals/2026-11-30-left-message-replay.md, part 2).
    if (await ctx.localDb.get(LEAVING + parsed.groupId).catch(() => null)) {
      const base = ctx.bases.get(parsed.groupId)
      const who = (base ? (await profiles.viewGet(base, 'profile').catch(() => null))?.name : '') || 'them'
      throw new Error('PearCare is still telling ' + who + ' you left. Once that is done, ask ' + who + ' for a new link.')
    }
    if (!ctx.bases.get(parsed.groupId)) await ctx.joinGroup({ inviteKey: toInviteKey(parsed), announce: true })
    const row = {
      groupId: parsed.groupId,
      groupKey: parsed.groupKey,
      careBaseKey: parsed.bootstrap,
      careEncKey: parsed.encryptionKey,
      owner: parsed.owner,
      inv: parsed.inv,
      ts: parsed.ts,
      displayName: name,
      joinedAt: same && cur.joinedAt ? cur.joinedAt : Date.now(),
    }
    await putPersonal(ctx, 'helping', helpingKey(parsed.groupId), signPersonal(ctx, row))
    const st = ensure(ctx)
    if (st) for (const conn of ctx.swarm.connections || []) openChannel(st, conn, parsed.groupId)
    // Already open on a connection: send at once rather than at the next resend.
    if (st) for (const e of st.channels.get(parsed.groupId) || []) sendRequest(st, parsed.groupId, e).catch(() => {})
    return { groupId: parsed.groupId, already: !!same }
  },

  // The people this phone helps or asked to help.
  'help:mine': async (_args, ctx) => {
    ensure(ctx)
    const out = []
    for (const row of await profiles.helpingRows(ctx)) out.push(await publicHelping(ctx, row))
    return out
  },

  // Stop helping on this phone: forget the care base. Also clears a request
  // that was declined, ran out or was refused.
  'help:leave': async ({ groupId } = {}, ctx) => {
    const row = await profiles.helpingRow(ctx, String(groupId))
    if (!row) return { ok: true, already: true }
    const st = ensure(ctx)
    // After an answer that is being saved right now, which would bring the row back.
    const save = () => putPersonal(ctx, 'helping', helpingKey(row.groupId), signPersonal(ctx, { groupId: row.groupId, removed: true, removedAt: Date.now() }))
    const forget = () => st ? rowLock(st, save) : save()
    if (!profiles.madeHere(ctx, row)) {
      // The device that joined was removed and none of the others can take
      // over: there is nobody to tell, so just forget it (proposals/2026-12-
      // 04-removing-a-helper-device-from-another.md).
      if ((await profiles.helpingInfo(ctx, row)).state === 'lost') {
        await forget()
        return { ok: true }
      }
      // Only the device that joined can tell the owner it left.
      throw new Error('You help them from your other device. Stop helping there.')
    }
    const gone = await removedHere(ctx, row.groupId)
    const info = await profiles.helpingInfo(ctx, row)
    const noLeave = gone || ['declined', 'expired', 'used', 'gone', 'removed'].includes(info.state)
    await forget()
    // Already removed or refused: nobody will answer a leave, so forget the base now.
    if (noLeave) { await dropLeaving(ctx, row.groupId); return { ok: true } }
    // Tell the owner (proposals/2026-11-30-helper-leaves.md): keep the base,
    // hidden, until an owner device answers, then drop it.
    await ctx.localDb.put(LEAVING + row.groupId, { at: Date.now(), inv: row.inv, owner: row.owner })
    if (st) {
      for (const conn of ctx.swarm?.connections || []) openChannel(st, conn, row.groupId)
      for (const e of st.channels.get(row.groupId) || []) sendRequest(st, row.groupId, e).catch(() => {})
    }
    return { ok: true }
  },

  // "Remind me too" on this phone, for one profile (device-local, wire section 7).
  'remind:set': async ({ id, on } = {}, ctx) => {
    const entries = await profiles.careEntries(ctx)
    const e = await profiles.entryById(ctx, entries, id)
    if (!e) throw new Error('unknown profile')
    await profiles.setRemind(ctx, String(e.id), !!on)
    return { ok: true, on: !!on }
  },
}

// Move one own profile (profileId) to a fresh care base with `removed` left
// out. Used by handleLeft and endLinks above and by removing an own device
// (src/ownDevices.js).
async function moveCare (ctx, removed, profileId, linkUntil) {
  const st = ensure(ctx)
  const own = await requireOwn(ctx, profileId)
  const m = await move.startMove(ctx, st ? deps(st) : { refreshShares: _refreshShares }, { from: own.groupId, removed, linkUntil })
  if (st) watchOwnBase(st, await profiles.ownProfileById(ctx, own.profileId), _refreshShares)
  return m
}

module.exports = { methods, ensure, openChannel, moveCare, deviceWork, sweepVouched, endLinks }
