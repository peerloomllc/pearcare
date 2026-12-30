// Removing a helper moves the profile to a fresh care base (sharing slice step
// 5; wire section 8, amended 2026-11-29). Pure rules in src/moveWire.js; the
// help channel that carries the pointer and the rejoin requests is in
// src/helpers.js.
//
// Owner device (startMove, resumeMoves, checkMovesDone)
//   1. a local marker local:move:{oldGroupId} { state: 'copying', ... }
//   2. the removed helper's member row marked removed, their writer revoked
//   3. create the new base (its keys go into the marker at once)
//   4. member rows on the new base: this device as bootstrap owner, then every
//      other owner device and every helper who stays (no writer key yet)
//   5. copy profile, item:, log: and about rows, all of them (moveWire.copiedRow)
//   6. point profile:{profileId} in the personal base at the new base (from here
//      on every method uses it), then copy once more for anything written to
//      the old base meanwhile and move the invite rows
//   7. marker state 'waiting' with the pubkeys that stayed
//   8. the signed `moved` pointer on the old base, new keys sealed to each one
//      who stayed, also pushed over the help channel
//   9. refresh every view base from the new one. The old base stays announced,
//      so a helper who was offline finds this phone and gets the pointer
//  10. once everyone who stayed has rejoined (or after a year) drop the old
//      base: close it and remove it from groups:joined
// Every step checks what is already done, so a move cut short by the app being
// killed finishes on the next start (resumeMoves, from care:status). Until
// step 6 the person keeps using the old base, which still works; after it, the
// new one. There is always one working care base.
//
// Helper device (followMove, finishFollow)
//   a. sees the pointer (replicated on the old base, or pushed on the channel),
//      opens its sealed box: no box means it was the one removed, nothing to do
//   b. mounts the new base and writes helping:{newGroupId} with movedFrom; keeps
//      showing the old base meanwhile
//   c. asks to write (rejoin, helpers.js) until it is a writer
//   d. then copies its own rows the old base has and the new one lacks (marked
//      while offline), moves the active profile and remind:local, marks
//      helping:{oldGroupId} moved, drops the old base and clears movedFrom.
//      After several moves (alsoFrom) it does so for every older base

const b4a = require('b4a')
const { signValue, verifyValueWithSigner } = require('@peerloom/core/records')
const wire = require('./careWire')
const { putRow: putCare } = require('./careRow')
const mw = require('./moveWire')
const { signAddWriter, mintRevokeWriter } = require('./admission')
const { toInviteKey } = require('./shareLink')
const { inviteView } = require('./helpWire')
const { putPersonal, getPersonal, listPersonal } = require('./deviceLink')
const profiles = require('./careProfiles')

const MARKER = 'local:move:'
// A helper's local marker local:helpDeviceOff:{groupId}:{device}: tell the
// owner one of the helper's other devices is off (src/helpers.js). Kept here
// so following a move can carry it to the new base.
const DEVICE_OFF = 'local:helpDeviceOff:'
const BATCH = 100
const pubkeyHex = (ctx) => b4a.toString(ctx.identity.publicKey, 'hex')
const markerKey = (from) => MARKER + from

// Test hook: a test sets afterStep to throw at a named step, as if the app had
// been killed there.
const _hooks = { afterStep: null }
function step (name) { if (_hooks.afterStep) _hooks.afterStep(name) }

function signPersonal (ctx, value) {
  return signValue({ ...value, v: 1, pubkey: pubkeyHex(ctx), updatedAt: Date.now() }, ctx.identity.secretKey)
}
function stripPersonal (row) { const { sig, pubkey, updatedAt, v, ...keep } = row; return keep }
function stripCare (row) { const { sig, signer, updatedAt, v, ...keep } = row; return keep }
const viewGet = profiles.viewGet

// One move at a time per phone.
const queues = new WeakMap() // localDb -> promise
function serial (ctx, fn) {
  const prev = queues.get(ctx.localDb) || Promise.resolve()
  const next = prev.catch(() => {}).then(fn)
  queues.set(ctx.localDb, next.catch(() => {}))
  return next
}

async function getMarker (ctx, from) { return (await ctx.localDb.get(markerKey(from)).catch(() => null))?.value ?? null }
async function putMarker (ctx, m) { await ctx.localDb.put(markerKey(m.from), { ...m, updatedAt: Date.now() }) }
async function listMarkers (ctx) {
  const out = []
  for await (const { value } of ctx.localDb.createReadStream({ gt: MARKER, lt: MARKER + '~' })) if (value) out.push(value)
  return out
}

async function readRange (base, range) {
  const out = []
  for await (const { key, value } of base.view.createReadStream(range)) out.push({ key, value })
  return out
}

// The base a row's care log moved from, then the ones before it.
const olderBases = (row) => [row?.movedFrom, ...(Array.isArray(row?.alsoFrom) ? row.alsoFrom : [])].filter(Boolean)

// Rows an old base has and the new one lacks (marked while the move ran or while
// a phone was off), written by `signers`: this phone, or on an owner device
// everyone who is a member on the new base. They keep their signature.
async function copyMissed (ctx, oldBase, newBase, signers = new Set([pubkeyHex(ctx)])) {
  const ops = []
  for (const range of [wire.ITEM_RANGE, { gt: 'log:', lt: 'log:~' }, { gte: 'about', lte: 'about' }]) {
    for (const { key, value } of await readRange(oldBase, range)) {
      if (!value || !signers.has(value.signer)) continue
      const out = mw.copiedRow(key, value, { carried: signers, identity: ctx.identity, existing: await viewGet(newBase, key) })
      if (out) ops.push({ type: 'put', key, value: out })
    }
  }
  for (let i = 0; i < ops.length; i += BATCH) await newBase.append(ops.slice(i, i + BATCH))
}

// --- owner: the move ------------------------------------------------------------

// The removed helpers on the old base: member row removed (every row they sign
// from now on is ignored) and their writer revoked. Skips what is done.
async function revokeRemoved (ctx, m) {
  const base = ctx.bases.get(m.from)
  for (const pk of m.removed || []) {
    const cur = await viewGet(base, wire.memberKey(pk))
    if (!cur || wire.roleOf(cur) !== 'helper') continue
    await putCare(ctx, m.from, wire.memberKey(pk), { ...stripCare(cur), removed: true })
    if (cur.writerKey) await ctx.append(m.from, mintRevokeWriter(cur.writerKey, { groupId: m.from, identity: ctx.identity }))
  }
}

// Member rows on the new base for everyone who stays. Returns their pubkeys
// with roles, this device first.
async function writeMembers (ctx, oldBase, newGroupId, m) {
  const me = pubkeyHex(ctx)
  const nb = ctx.bases.get(newGroupId)
  if (!(await viewGet(nb, wire.memberKey(me)))) {
    await putCare(ctx, newGroupId, wire.memberKey(me), { pubkey: me, role: 'owner', addedBy: me, addedAt: Date.now() })
  }
  const stay = [{ pubkey: me, role: 'owner' }]
  for (const { value } of await readRange(oldBase, wire.MEMBER_RANGE)) {
    const role = wire.roleOf(value)
    if (!role || value.pubkey === me || (m.removed || []).includes(value.pubkey)) continue
    stay.push({ pubkey: value.pubkey, role })
    if (await viewGet(nb, wire.memberKey(value.pubkey))) continue
    const row = { pubkey: value.pubkey, role, addedBy: me, addedAt: typeof value.addedAt === 'number' ? value.addedAt : Date.now() }
    if (value.displayName) row.displayName = value.displayName
    if (value.inv) row.inv = value.inv
    // A helper's other device stays one (proposals/2026-12-04-helper-linked-
    // device-writes.md); it rejoins with its own sealed box.
    if (value.via) row.via = value.via
    if (value.anchoredFrom) row.anchoredFrom = value.anchoredFrom
    await putCare(ctx, newGroupId, wire.memberKey(value.pubkey), row)
  }
  return stay
}

// Copy every profile, item:, log: and about row that the new base lacks or has
// older. Safe to run again.
async function copyRows (ctx, oldBase, newGroupId, carried) {
  const nb = ctx.bases.get(newGroupId)
  const ranges = [{ gte: 'about', lte: 'about' }, { gte: 'profile', lte: 'profile' }, wire.ITEM_RANGE, { gt: 'log:', lt: 'log:~' }]
  let ops = []
  let n = 0
  const flush = async () => { if (ops.length) { await nb.append(ops); n += ops.length; ops = [] } }
  for (const range of ranges) {
    for (const { key, value } of await readRange(oldBase, range)) {
      const row = mw.copiedRow(key, value, { carried, identity: ctx.identity, existing: await viewGet(nb, key) })
      if (!row) continue
      ops.push({ type: 'put', key, value: row })
      if (ops.length >= BATCH) await flush()
    }
  }
  await flush()
  return n
}

// Start moving the own profile on care base `from` away from it, leaving out the
// pubkeys in `removed`. Returns when the new base is in use.
//   linkUntil  a helper link for the old base ended: until this time someone may
//              still open it, and hears from the old base that it is cancelled
function startMove (ctx, deps, { from, removed = [], linkUntil = 0 }) {
  return serial(ctx, async () => {
    const own = await profiles.ownProfileFor(ctx, from)
    let m = await getMarker(ctx, from)
    // A helper goes with every device admitted through their invite.
    const base = ctx.bases.get(from)
    if (base) removed = mw.expandRemoved((await readRange(base, wire.MEMBER_RANGE)).map((r) => r.value), removed)
    if (!m) {
      if (!own) throw new Error('no profile yet')
      if (own.groupId !== from) throw new Error('this is not the current care log')
      m = { from, profileId: own.profileId, removed: [...new Set(removed)], state: 'copying', startedAt: Date.now(), to: null, linkUntil }
      await putMarker(ctx, m)
    } else if (removed.some((r) => !m.removed.includes(r))) {
      m = { ...m, removed: [...new Set([...m.removed, ...removed])] }
      await putMarker(ctx, m)
    }
    return runMove(ctx, deps, m)
  })
}

async function runMove (ctx, deps, m) {
  if (m.state === 'copying') m = await copyPhase(ctx, deps, m)
  if (m.state === 'waiting') await pointerPhase(ctx, deps, m)
  return m
}

// Care bases this phone made for this move after `creatingSince` that nothing
// points at: the move was killed between createGroup and saving the keys in
// the marker. The newest is adopted; any older ones (killed more than once)
// are closed and forgotten.
async function adoptOrphan (ctx, m) {
  if (!m.creatingSince) return null
  const used = new Set([m.from])
  for await (const { value } of ctx.localDb.createReadStream({ gt: 'personal:profile:', lt: 'personal:profile:~' })) {
    if (!value) continue
    if (value.groupId) used.add(value.groupId)
    if (value.movedFrom) used.add(value.movedFrom)
    if (Array.isArray(value.alsoFrom)) for (const g of value.alsoFrom) if (g) used.add(g)
  }
  for await (const { key, value } of ctx.localDb.createReadStream({ gt: 'personal:helping:', lt: 'personal:helping:~' })) {
    if (value && value.groupId) used.add(value.groupId)
    used.add(String(key).slice('personal:helping:'.length))
  }
  for await (const { value } of ctx.localDb.createReadStream({ gt: MARKER, lt: MARKER + '~' })) {
    if (value && value.from) used.add(value.from)
    if (value && value.to) used.add(value.to.groupId)
  }
  const found = []
  for await (const { value } of ctx.localDb.createReadStream({ gt: 'groups:joined:', lt: 'groups:joined:~' })) {
    if (!value || value.name !== 'care' || used.has(value.groupId)) continue
    if (!(value.joinedAt >= m.creatingSince)) continue
    found.push(value)
  }
  if (!found.length) return null
  found.sort((a, b) => b.joinedAt - a.joinedAt)
  for (const extra of found.slice(1)) {
    try { await ctx.destroyGroup(extra.groupId) } catch {}
    await ctx.localDb.del('groups:joined:' + extra.groupId).catch(() => {})
  }
  const g = found[0]
  if (!ctx.bases.get(g.groupId)) return null
  return { groupId: g.groupId, groupKey: g.groupKey, bootstrap: g.bootstrap, encryptionKey: g.encryptionKey }
}

async function copyPhase (ctx, deps, m) {
  const own = await getPersonal(ctx.localDb, 'profile:' + m.profileId)
  if (!own) throw new Error('no profile yet')
  const switched = !!(m.to && own.groupId === m.to.groupId)
  const oldBase = ctx.bases.get(m.from)
  if (!oldBase && !switched) throw new Error('the old care log is not open yet')
  if (oldBase && !switched) await revokeRemoved(ctx, m)
  step('revoked')
  if (!m.to) {
    // A killed app can leave a base made here whose keys never reached the
    // marker. Adopt it rather than making another.
    const orphan = await adoptOrphan(ctx, m)
    if (orphan) {
      m = { ...m, to: orphan }
    } else {
      if (!m.creatingSince) { m = { ...m, creatingSince: Date.now() }; await putMarker(ctx, m) }
      const g = await ctx.createGroup({ name: 'care' })
      step('base-made')
      m = { ...m, to: { groupId: g.groupId, groupKey: g.groupKey, bootstrap: g.bootstrap, encryptionKey: g.encryptionKey } }
    }
    await putMarker(ctx, m)
  }
  step('created')
  const to = m.to.groupId
  if (!ctx.bases.get(to)) throw new Error('the new care log is not open yet')
  let stay = m.stay
  if (oldBase) {
    stay = await writeMembers(ctx, oldBase, to, m)
    m = { ...m, stay }
    await putMarker(ctx, m)
    step('members')
    await copyRows(ctx, oldBase, to, new Set(stay.map((s) => s.pubkey)))
    step('copied')
  }
  if (!switched) {
    // An own device that was off during several moves finds its rows by these.
    const older = olderBases(own).filter((g) => g !== m.from && g !== to).slice(0, 20)
    await putPersonal(ctx, 'profile', 'profile:' + m.profileId, signPersonal(ctx, {
      ...stripPersonal(own), careBaseKey: m.to.bootstrap, careEncKey: m.to.encryptionKey, groupId: to, groupKey: m.to.groupKey, movedFrom: m.from, ...(older.length ? { alsoFrom: older } : {}),
    }))
  }
  step('switched')
  // Anything this phone wrote to the old base while the copy ran.
  if (oldBase) await copyRows(ctx, oldBase, to, new Set(stay.map((s) => s.pubkey)))
  await moveInvites(ctx, m)
  const me = pubkeyHex(ctx)
  m = { ...m, stay, pending: (stay || []).filter((s) => s.pubkey !== me).map((s) => s.pubkey), state: 'waiting', movedAt: Date.now() }
  await putMarker(ctx, m)
  ctx.emit('care:changed', { moved: true })
  return m
}

// The owner's invite rows: helpers who stay now help on the new base; open or
// waiting invites carry the old base's keys in their link, so they end.
async function moveInvites (ctx, m) {
  for (const row of await listPersonal(ctx.localDb, 'helper:' + m.profileId + ':')) {
    if (row.groupId !== m.from) continue
    let next = null
    // row.anchor: another of the helper's devices took over (proposals/
    // 2026-12-04-removing-a-helper-device-from-another.md).
    if (row.request && ((m.removed || []).includes(row.request.pubkey) || (row.anchor && (m.removed || []).includes(row.anchor)))) {
      if (row.state !== 'removed') next = { ...stripPersonal(row), state: 'removed', endedAt: Date.now() }
    } else if (row.state === 'approved') next = { ...stripPersonal(row), groupId: m.to.groupId }
    else if (inviteView(row) === 'expired') next = { ...stripPersonal(row), groupId: m.to.groupId } // still shown as run out
    else if (row.state === 'open' || row.state === 'waiting') next = { ...stripPersonal(row), groupId: m.to.groupId, state: 'declined', endedAt: Date.now() }
    if (next) await putPersonal(ctx, 'helper', 'helper:' + m.profileId + ':' + row.inv, signPersonal(ctx, next))
  }
}

async function pointerPhase (ctx, deps, m) {
  const oldBase = ctx.bases.get(m.from)
  if (oldBase && m.pending && m.pending.length) {
    let row = await viewGet(oldBase, mw.MOVED_KEY)
    if (!row || row.movedAt !== m.movedAt) {
      const value = mw.buildMoved({ from: m.from, to: m.to, recipients: m.pending, movedAt: m.movedAt })
      row = await putCare(ctx, m.from, mw.MOVED_KEY, value)
    }
    step('pointer')
    try { deps.push && deps.push(m.from, { t: 'moved', row }) } catch {}
  }
  if (deps.refreshShares) await deps.refreshShares(ctx).catch(() => 0)
  step('shares')
  await checkDone(ctx, m)
}

// What reached the old base after the move, from a phone that was off: a helper
// copies their own rows too, but with 1.0.2 only from the last old base.
async function copyLate (ctx, m, own) {
  const ob = ctx.bases.get(m.from)
  const nb = ctx.bases.get(own.groupId)
  if (!ob || !nb.writable) return m
  await ob.update()
  const seen = ob.view.version
  if (m.seen === seen) return m
  const members = (await readRange(nb, wire.MEMBER_RANGE)).filter((r) => wire.roleOf(r.value)).map((r) => r.value.pubkey)
  await copyMissed(ctx, ob, nb, new Set(members))
  m = { ...m, seen }
  await putMarker(ctx, m)
  return m
}

// Drop the old base once nobody is waited on. Also called on every tick
// (src/ownDevices.js).
async function checkDone (ctx, m) {
  const own = await getPersonal(ctx.localDb, 'profile:' + m.profileId)
  if (!own || own.archived) {
    await ctx.localDb.del('groups:joined:' + m.from).catch(() => {})
    await ctx.destroyGroup(m.from).catch(() => {})
    await ctx.localDb.del(markerKey(m.from)).catch(() => {})
    return true
  }
  const cur = ctx.bases.get(own.groupId)
  if (!cur) return false
  m = await copyLate(ctx, m, own)
  const members = {}
  for (const pk of m.pending || []) members[pk] = await viewGet(cur, wire.memberKey(pk))
  const left = mw.stillPending(m.pending, members, m.movedAt)
  if (left.length || m.linkUntil > Date.now()) {
    if (left.length !== (m.pending || []).length) await putMarker(ctx, { ...m, pending: left })
    return false
  }
  await ctx.localDb.del('groups:joined:' + m.from).catch(() => {})
  await ctx.destroyGroup(m.from).catch(() => {})
  await ctx.localDb.del(markerKey(m.from)).catch(() => {})
  ctx.emit('care:changed', { moved: true })
  return true
}

// Finish any move a killed app left half done, and drop old bases nobody is
// waited on any more. Called at every start.
function resumeMoves (ctx, deps) {
  return serial(ctx, async () => {
    for (const m of await listMarkers(ctx)) {
      try { await runMove(ctx, deps, m) } catch (e) {
        try { console.warn('[pearcare] move not finished yet: ' + e.message) } catch {}
      }
    }
  })
}

function checkMovesDone (ctx) {
  return serial(ctx, async () => {
    for (const m of await listMarkers(ctx)) if (m.state === 'waiting') await checkDone(ctx, m).catch(() => {})
  })
}

// The pointer to send on a help channel for this old base, if this phone made one.
async function pointerFor (ctx, groupId) {
  const m = await getMarker(ctx, groupId)
  if (!m || m.state !== 'waiting') return null
  const base = ctx.bases.get(groupId)
  return base ? viewGet(base, mw.MOVED_KEY) : null
}

// --- owner: a member who stayed asks to write on the new base ----------------------

// Returns { answer, inv } to send back, or null to say nothing.
async function handleRejoin (ctx, groupId, req) {
  if (!mw.validRejoin(req, groupId)) return null
  const own = await profiles.ownProfileFor(ctx, groupId)
  if (!own || own.groupId !== groupId) return null // only the base in use admits anyone
  const base = ctx.bases.get(groupId)
  const me = pubkeyHex(ctx)
  if (!base || wire.roleOf(await viewGet(base, wire.memberKey(me))) !== 'owner') return null
  if (req.pubkey === me) return null
  const member = await viewGet(base, wire.memberKey(req.pubkey))
  const d = mw.decideRejoin(member, req)
  if (d.write) {
    await putCare(ctx, groupId, wire.memberKey(req.pubkey), { ...stripCare(member), writerKey: req.writerKey })
    await ctx.append(groupId, signAddWriter(req.writerKey, { groupId, identity: ctx.identity, role: member.role }))
    ctx.emit('help:changed', { groupId })
    checkMovesDone(ctx).catch(() => {})
  }
  return { answer: d.answer, inv: member?.inv || null }
}

// --- helper: following a move -------------------------------------------------------

// A pointer row arrived for care base `from` (replicated or over the channel).
// Returns the new group id when this phone follows it, else null.
const following = new WeakMap() // localDb -> Set(from)
async function followMove (ctx, deps, from, row) {
  const busy = following.get(ctx.localDb) || new Set()
  following.set(ctx.localDb, busy)
  if (busy.has(from)) return null
  busy.add(from)
  try { return await _followMove(ctx, deps, from, row) } finally { busy.delete(from) }
}

async function _followMove (ctx, deps, from, row) {
  const helping = await profiles.helpingRow(ctx, from)
  // Only the device that joined follows a move; another own device follows
  // the helping: row that one writes (src/ownDevices.js).
  if (!helping || !profiles.madeHere(ctx, helping)) return null
  const base = ctx.bases.get(from)
  if (!base || !row || !verifyValueWithSigner(row, 'signer')) return null
  // Only an owner of the old base may move it.
  const signerRole = wire.roleOf(await viewGet(base, wire.memberKey(row.signer)))
  if (signerRole !== 'owner') return null
  const keys = mw.readMoved(row, from, ctx.identity)
  if (!keys) return null // not for this phone: it was the one removed
  const to = keys.groupId
  if (!ctx.bases.get(to)) {
    await ctx.joinGroup({ inviteKey: toInviteKey({ groupId: to, groupKey: keys.groupKey, encryptionKey: keys.careEncKey, bootstrap: keys.careBaseKey }), announce: true })
  }
  const cur = await getPersonal(ctx.localDb, 'helping:' + to)
  if (!cur || cur.removed) {
    // Vouchers name the old base: signed again for the new one
    // (src/helpers.js) once this phone helps there.
    const { answer, answeredAt, movedFrom, alsoFrom, devices, ...keep } = stripPersonal(helping)
    const next = { ...keep, groupId: to, groupKey: keys.groupKey, careBaseKey: keys.careBaseKey, careEncKey: keys.careEncKey, movedFrom: from }
    // A second move before this phone finished the first: drop both old bases
    // once it is a writer on the newest.
    const older = olderBases(helping).filter((g) => g !== from && g !== to)
    if (older.length) next.alsoFrom = older
    await putPersonal(ctx, 'helping', 'helping:' + to, signPersonal(ctx, next))
  }
  try { deps.openChannels && deps.openChannels(to) } catch {}
  ctx.emit('help:changed', { groupId: to })
  return to
}

// This phone followed a move into `row.groupId` and may now be a writer there.
const finishing = new WeakMap() // localDb -> Set(groupId)
async function finishFollow (ctx, row) {
  if (!row || !row.movedFrom) return false
  const busy = finishing.get(ctx.localDb) || new Set()
  finishing.set(ctx.localDb, busy)
  if (busy.has(row.groupId)) return false
  busy.add(row.groupId)
  try { return await _finishFollow(ctx, row) } finally { busy.delete(row.groupId) }
}

async function _finishFollow (ctx, row) {
  if (!profiles.madeHere(ctx, row)) return false
  const to = row.groupId
  const nb = ctx.bases.get(to)
  if (!nb || !nb.writable) return false
  for (const g of olderBases(row)) {
    const ob = ctx.bases.get(g)
    if (ob) await copyMissed(ctx, ob, nb)
    // Device-local choices follow the person.
    if ((await ctx.localDb.get('local:active').catch(() => null))?.value?.id === g) await profiles.setActive(ctx, to)
    const map = await profiles.remindMap(ctx)
    if (map[g] && !map[to]) await profiles.setRemind(ctx, to, !!map[g].on)
    const old = await getPersonal(ctx.localDb, 'helping:' + g)
    if (old && !old.removed) await putPersonal(ctx, 'helping', 'helping:' + g, signPersonal(ctx, { groupId: g, removed: true, removedAt: Date.now(), movedTo: to }))
    await ctx.localDb.del('groups:joined:' + g).catch(() => {})
    await ctx.destroyGroup(g).catch(() => {})
    // A device-off not answered on the old base is sent on the new one.
    for await (const { key, value } of ctx.localDb.createReadStream({ gt: DEVICE_OFF + g + ':', lt: DEVICE_OFF + g + ':~' })) {
      await ctx.localDb.put(DEVICE_OFF + to + String(key).slice(DEVICE_OFF.length + g.length), value)
      await ctx.localDb.del(key).catch(() => {})
    }
  }
  const { movedFrom, alsoFrom, ...keep } = stripPersonal(row)
  await putPersonal(ctx, 'helping', 'helping:' + to, signPersonal(ctx, keep))
  ctx.emit('help:changed', { groupId: to })
  ctx.emit('care:changed', { moved: true })
  return true
}

module.exports = {
  startMove,
  resumeMoves,
  checkMovesDone,
  pointerFor,
  handleRejoin,
  followMove,
  finishFollow,
  olderBases,
  copyMissed,
  _hooks,
  MARKER,
  DEVICE_OFF,
}
