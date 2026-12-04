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
//   help:decline  say no to a waiting person, or cancel an unused invite
//   help:remove   "Stop helping": member row removed plus revokeWriter, then
//                 the move to a fresh care base (src/careMove.js, step 5)
// Helper side
//   help:join     open a helper link: mount the care base and ask
//   help:mine     the people this phone helps or asked to help
//   help:leave    stop helping on this phone (or clear a refused request)
//
// The request travels over a Protomux channel 'pearcare/help/1' (id = the care
// base's group id) on the swarm connections core already has. No core change:
// core's pair hello carries only a writer key, and the owner has to know which
// invite a person used and what to call them before saying yes.

const b4a = require('b4a')
const Protomux = require('protomux')
const c = require('compact-encoding')
const { signValue } = require('@peerloom/core/records')
const { newEntityId } = require('@peerloom/core/ids')
const wire = require('./careWire')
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
  for (const r of await leavingRows(ctx)) if (now - r.at >= LEAVING_MAX_MS) await dropLeaving(ctx, r.groupId)
}
const cleanLabel = (s) => String(s == null ? '' : s).trim().slice(0, 40)

function signPersonal (ctx, value) {
  return signValue({ ...value, v: 1, pubkey: pubkeyHex(ctx), updatedAt: Date.now() }, ctx.identity.secretKey)
}
function strip (row) { const { sig, pubkey, updatedAt, v, ...keep } = row; return keep }
async function putCare (ctx, groupId, key, value) {
  const me = pubkeyHex(ctx)
  const row = signValue({ ...value, v: wire.WIRE_VERSION, signer: me, updatedAt: Date.now() }, ctx.identity.secretKey)
  await ctx.append(groupId, { type: 'put', key, value: row })
  return row
}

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
  st = { ctx, channels: new Map(), queue: Promise.resolve(), watched: new Set(), helped: new Set(), refresh: null }
  states.set(swarm, st)
  sweepLeaving(ctx).catch(() => {})
  const onConn = (conn) => attachConn(st, conn)
  if (typeof swarm.on === 'function') swarm.on('connection', onConn)
  for (const conn of swarm.connections || []) attachConn(st, conn)
  return st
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
  // ask with a spent invite and get 'used').
  if (!profiles.madeHere(ctx, row)) return IDLE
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
  if (own && own.groupId === groupId && member && wire.roleOf(member) === 'helper' && member.removed !== true && member.inv === left.inv) {
    const row = (await listPersonal(ctx.localDb, 'helper:' + own.profileId + ':')).find((r) => r.inv === left.inv && r.request && r.request.pubkey === left.pubkey && r.state === 'approved')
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
  if (st.helped.has(groupId)) return
  const base = st.ctx.bases.get(groupId)
  if (!base || typeof base.on !== 'function') return
  st.helped.add(groupId)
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
  // Never write the answer onto a row another own device made.
  if (!profiles.madeHere(ctx, row)) return
  // Only an owner of this care base (its member rows are readable here) or
  // the device that made the link may answer.
  const base = ctx.bases.get(groupId)
  const signerRole = base ? wire.roleOf(await profiles.viewGet(base, wire.memberKey(ans.pubkey))) : null
  if (signerRole !== 'owner' && ans.pubkey !== row.owner) return
  if (row.movedFrom) { checkHelped(st, groupId).catch(() => {}); return } // a rejoin answer: being a writer is what counts
  if (row.answer === ans.state) return
  await putPersonal(ctx, 'helping', helpingKey(groupId), signPersonal(ctx, { ...strip(row), answer: ans.state, answeredAt: Date.now() }))
  ctx.emit('help:changed', { groupId })
}

// The owner's care base updated (a helper marked a pill): keep what viewers see
// current, a moment later, without the owner opening the app.
function watchOwnBase (st, own, refreshShares) {
  if (!own || st.watched.has(own.groupId) || typeof refreshShares !== 'function') return
  const base = st.ctx.bases.get(own.groupId)
  if (!base || typeof base.on !== 'function') return
  st.watched.add(own.groupId)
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
  const out = {
    inv: row.inv,
    label: row.label || '',
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    state: view, // 'open' | 'expired' | 'waiting' | 'helping'
    link: view === 'open' ? row.link : null,
    name: row.request?.displayName || '',
    pubkey: row.request?.pubkey || null,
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

// --- methods --------------------------------------------------------------------

const methods = {
  // Make a helper link for one person.
  //   label  who it is for, shown on the owner's list
  //   care   the own profile (profileId); default the one shown
  'help:create': async ({ label = '', care } = {}, ctx) => {
    ensure(ctx)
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
    const { signAddWriter } = require('./admission')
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
    const m = await move.startMove(ctx, st ? deps(st) : { refreshShares: _refreshShares }, { from: own.groupId, removed: [row.request.pubkey] })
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
    // Only the device that joined can tell the owner it left.
    if (!profiles.madeHere(ctx, row)) throw new Error('You help them from your other device. Stop helping there.')
    await putPersonal(ctx, 'helping', helpingKey(row.groupId), signPersonal(ctx, { groupId: row.groupId, removed: true, removedAt: Date.now() }))
    // Tell the owner (proposals/2026-11-30-helper-leaves.md): keep the base,
    // hidden, until an owner device answers, then drop it.
    await ctx.localDb.put(LEAVING + row.groupId, { at: Date.now(), inv: row.inv, owner: row.owner })
    const st = ensure(ctx)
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
// out. Used by handleLeft above and by removing an own device
// (src/ownDevices.js).
async function moveCare (ctx, removed, profileId) {
  const st = ensure(ctx)
  const own = await requireOwn(ctx, profileId)
  const m = await move.startMove(ctx, st ? deps(st) : { refreshShares: _refreshShares }, { from: own.groupId, removed })
  if (st) watchOwnBase(st, await profiles.ownProfileById(ctx, own.profileId), _refreshShares)
  return m
}

module.exports = { methods, ensure, openChannel, moveCare }
