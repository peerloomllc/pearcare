// PearCare <-> @peerloom/device-link: the personal base (wire protocol section 2).
//
// One personal base per person, replicated only across that person's own
// devices. It holds profile:{profileId} (which care bases this person owns, with
// their keys), pref:{profileId} (the chosen voice), view:{profileId}:{shareId}
// (who can see their day, with the view base keys) and follow:{shareId} (whose
// day they see, with that view base's keys), so all follow the person
// to the person's other phone or tablet. The base is created silently at the
// first setup step; linking another device (src/ownDevices.js, the groupPlugin
// and the device:{pubkey} rows) makes it a writer here too.
//
// Identity model, as PearPetal and PearList ("coexist"): core's per-device
// keypair signs every row; the device-link mnemonic is only the recovery and
// device-pairing anchor.
//
// Applied rows are mirrored into localDb under 'personal:' + key, which is the
// surface the methods read.
//
// The mnemonic (the recovery phrase) lives in the OS keystore, never in localDb.
// See makeKeystore below.

const b4a = require('b4a')
const { createDeviceLink } = require('@peerloom/device-link/personal')
const { verifyValue } = require('@peerloom/core/records')
const { validateMnemonic } = require('bip39-mnemonic')

const PAIR_CHANNEL = {
  protocol: 'pearcare/device-link/1',
  id: b4a.from('pearcare-device-link-v1'),
  linkScheme: 'pearcare',
}

// Where the recovery phrase lives: the shell's secure storage (Android Keystore,
// iOS Keychain), as in PearList. The worklet cannot reach secure storage and the
// IPC has no worklet -> shell request, so it uses the two directions that exist:
//
//   shell -> worklet   'device:provisionMnemonic' at boot, with what secure
//                      storage held (null on a fresh phone), and whether the
//                      shell could read it at all.
//   worklet -> shell   a 'deviceLink:mnemonic' event when device-link mints a
//                      new phrase; the shell writes it to secure storage.
//
// So the phrase is in memory here and on disk only inside the OS keystore.
let _mnemonic = null
let _provisioned = false
let _keystoreUnreadable = false
let _emitMnemonic = () => {}

function makeKeystore () {
  return {
    hasMnemonic: async () => !!_mnemonic,
    getMnemonic: async () => _mnemonic,
    setMnemonic: async (m) => { _mnemonic = m; _emitMnemonic(m) },
  }
}

// `storeReadable: false` means the shell could not read secure storage, which
// is not the same as "no phrase yet": device-link must not start then, because
// starting with no phrase mints a new identity and would replace the person.
function provisionMnemonic (m, storeReadable = true) {
  _mnemonic = (typeof m === 'string' && m.trim()) ? m.trim() : null
  _keystoreUnreadable = storeReadable === false && !_mnemonic
  _provisioned = true
  return !!_mnemonic
}

// Builds before this one kept the phrase in localDb in plain text. Adopt it
// (unless the keystore already had one), hand it to the shell and delete the row.
const LEGACY_MNEMONIC_KEY = 'deviceLink:mnemonic'
async function migrateLegacyMnemonic (localDb) {
  const legacy = (await localDb.get(LEGACY_MNEMONIC_KEY).catch(() => null))?.value?.mnemonic
  if (typeof legacy !== 'string' || !legacy.trim()) return false
  if (!_mnemonic && validateMnemonic(legacy.trim())) _mnemonic = legacy.trim()
  if (_mnemonic) _emitMnemonic(_mnemonic)
  await localDb.del(LEGACY_MNEMONIC_KEY).catch(() => {})
  return true
}

const MIRROR_PREFIX = 'personal:'
// Personal row families: profile:{profileId}, pref:{profileId},
// view:{profileId}:{shareId} (the owner's list of viewers, wire section 4) and
// follow:{shareId} (the shares this person follows, src/follow.js).
// helper:{profileId}:{inv} (the owner's helper invites) and helping:{groupId}
// (whom this person helps) were added 2026-11-29 (src/helpers.js).
// device:{pubkey} (each linked device and its writer keys, src/ownDevices.js)
// was added 2026-11-29 with device linking.
const PERSONAL_TYPES = ['profile', 'pref', 'view', 'follow', 'helper', 'helping', 'device', 'seeders']

// A personal row is signed by one of the person's devices and carries v: 1.
function validPersonalRow (v) {
  return !!(v && typeof v === 'object' && v.v === 1 && typeof v.updatedAt === 'number' && verifyValue(v))
}

function makeRecords () {
  return {
    profile: { validate: validPersonalRow },
    pref: { validate: validPersonalRow },
    view: { validate: validPersonalRow },
    follow: { validate: validPersonalRow },
    helper: { validate: validPersonalRow },
    helping: { validate: validPersonalRow },
    device: { validate: validPersonalRow },
    // The seeders this person chose (wire section 9): row 'seeders' = { list }.
    seeders: { validate: validPersonalRow },
  }
}

// LWW by updatedAt, tie-break on sig, the same rule as the care base.
async function mirrorPut (localDb, key, value) {
  const k = MIRROR_PREFIX + key
  const cur = (await localDb.get(k).catch(() => null))?.value
  if (cur && typeof cur.updatedAt === 'number') {
    if (value.updatedAt < cur.updatedAt) return false
    if (value.updatedAt === cur.updatedAt && String(value.sig) <= String(cur.sig)) return false
  }
  await localDb.put(k, value)
  return true
}

// Told after a row from another device lands in the mirror (src/ownDevices.js
// mounts bases and admits devices from them). Called on a later turn, never
// inside the personal base's apply: appending to a care base from inside it
// asserts in Hyperbee (PearList, 2026-07-30).
let _mirrorHook = null
function setMirrorHook (fn) { _mirrorHook = typeof fn === 'function' ? fn : null }
// Builds device-link's groupPlugin for a ctx (src/ownDevices.js registers it,
// since it requires this file).
let _groupPluginFactory = null
function setGroupPluginFactory (fn) { _groupPluginFactory = typeof fn === 'function' ? fn : null }

function makeMirror (localDb, ctx) {
  return async (type, key, value) => {
    if (!PERSONAL_TYPES.includes(type)) return
    if (value == null) { await localDb.del(MIRROR_PREFIX + key).catch(() => {}); return }
    const changed = await mirrorPut(localDb, key, value).catch(() => false)
    // It came from the personal base, so the base holds it.
    await markPut(localDb, _baseKeyHex, key, value)
    if (changed && _mirrorHook && ctx) {
      const t = setTimeout(() => { try { Promise.resolve(_mirrorHook(ctx, type, key, value)).catch(() => {}) } catch {} }, 0)
      if (t && typeof t.unref === 'function') t.unref()
    }
  }
}

// This phone's name for the question on the other one, from the shell with
// device:consumePairLink.
let _phoneName = ''
function setPhoneName (name) { _phoneName = typeof name === 'string' ? name : '' }

let _dlPromise = null
let _dl = null
function getDeviceLink (ctx) {
  if (_dlPromise) return _dlPromise
  if (!ctx || !ctx.store || !ctx.swarm || !ctx.localDb) return Promise.reject(new Error('the engine is still starting'))
  if (!_provisioned) return Promise.reject(new Error('the recovery phrase is not loaded yet'))
  if (_keystoreUnreadable) return Promise.reject(new Error('secure storage is unavailable, so the personal base is off this session'))
  let dl = null
  let closed = false
  const p = _dlPromise = (async () => {
    _emitMnemonic = (m) => { try { ctx.emit('deviceLink:mnemonic', { mnemonic: m }) } catch {} }
    await migrateLegacyMnemonic(ctx.localDb)
    dl = createDeviceLink({
      store: ctx.store,
      swarm: ctx.swarm,
      localDb: ctx.localDb,
      keystore: makeKeystore(),
      records: makeRecords(),
      mirror: makeMirror(ctx.localDb, ctx),
      // Removing an own device moves the others to a fresh personal base and
      // carries every personal row across (proposals/2026-11-29-removed-device-
      // stops-reading.md). PearCare's personal bases are encrypted from the
      // start, so the move onto an encrypted base is never wanted.
      listRecords: () => listMirrorRecords(ctx.localDb),
      moveLegacyBases: false,
      channel: PAIR_CHANNEL,
      platform: '',
      // The phone with the care log asks before it links, and both show the same
      // number (src/ui/LinkConfirm.jsx).
      confirmLink: true,
      deviceName: () => _phoneName,
      // This device's core identity key on its roster row, so "Remove this
      // device" can find its member rows on the care and view bases.
      appPubkey: () => { try { return ctx.identity?.publicKey ? b4a.toString(ctx.identity.publicKey, 'hex') : null } catch { return null } },
      groupPlugin: _groupPluginFactory ? _groupPluginFactory(ctx) : null,
      onEvent: (event, data) => {
        // A device just linked: put every personal row in again, after it.
        // See republishAfterLink.
        if (event === 'paired' && _republishAfterLinkOn) republishAfterLink(ctx, data)
        try {
          if (event === 'personalUpdated') ctx.emit('care:changed', { personal: true })
          else ctx.emit(event, data)
        } catch {}
      },
    })
    await dl.start()
    // The engine closed while this was starting: stop what start opened.
    if (closed) { try { await dl.stop() } catch {} throw new Error('the engine closed') }
    _dl = dl
    _baseKeyHex = baseKeyOf(dl)
    scheduleLegacyCleanup(ctx, dl)
    const rp = await republishMirror(ctx.localDb, dl)
    try { console.warn('[pearcare trace] personal:republish ' + JSON.stringify(rp)) } catch {}
    // Fire and forget: it waits until this device is a writer.
    if (dl.personalBase) republishRecordsOnce(ctx, dl).catch(() => {})
    return dl
  })()
  p.catch(() => { if (_dlPromise === p) _dlPromise = null })
  // Stop device-link before the engine closes the store it shares. Left
  // running, its personal base outlives the store: a later append then loops
  // in Autobase's _appendBatch at 100% CPU, because a base on a closed store
  // never flushes and is not closing (found in PearPetal, PR #195).
  const engine = ctx.engine
  if (engine && typeof engine.close === 'function') {
    const close = engine.close
    engine.close = async (...args) => {
      engine.close = close
      closed = true
      if (_dlPromise === p) { _dlPromise = null; _dl = null }
      if (dl) { try { await dl.stop() } catch {} }
      return close(...args)
    }
  }
  return p
}

function isDeviceLinkStarted () { return !!_dlPromise }

// The running device-link, or null. Never starts it (the seeder sweep asks
// often and must not start device-link before the shell provisions it).
function currentDeviceLink () { return _dl }

// Device-link 0.2.0 turned fast-forward off, so a device linked from now on
// applies every personal row. A device linked before that may still lack rows
// it skipped. Once per device and personal base, device-link appends every row
// this device holds again, so the person's other devices get back what they
// missed (DECISIONS 2026-11-29, device-link). Safe for every personal type: the
// mirror keeps the newest row by updatedAt (mirrorPut), and each removal is a
// newer signed row with removed or revoked set, never a delete, so an old row
// put in again cannot undo a change or bring a removed row back.
async function republishRecordsOnce (ctx, dl) {
  try {
    const out = await dl.republishRecordsOnce({ types: PERSONAL_TYPES, list: () => listMirrorRecords(ctx.localDb) })
    if (out && out.ok === false && out.why !== 'stopped') { try { console.warn('[pearcare] personal rows not put in again: ' + out.why) } catch {} }
    return out
  } catch (e) {
    try { console.warn('[pearcare] personal rows not put in again: ' + (e && e.message)) } catch {}
    return { ok: false, why: 'error' }
  }
}

// Every mirrored personal row as { type, key, value }.
async function listMirrorRecords (localDb) {
  const rows = []
  for await (const { key, value } of localDb.createReadStream({ gt: MIRROR_PREFIX, lt: MIRROR_PREFIX + '~' })) {
    const k = key.slice(MIRROR_PREFIX.length)
    const type = k.split(':')[0]
    if (PERSONAL_TYPES.includes(type) && value) rows.push({ type, key: k, value })
  }
  return rows
}

// Kept for one release beside republishRecordsOnce. Tests turn it off to show
// that device-link alone gets a new device every row.
let _republishAfterLinkOn = true
function _setRepublishAfterLinkForTest (on) { _republishAfterLinkOn = !!on }

// A newly linked device must get every personal row from the personal base.
// It does not get the ones written before it linked: Autobase fast-forwards a
// device that is 16 or more entries behind straight to the last signed
// checkpoint and does not run apply for what it skips, and device-link puts
// personal rows into the local copy only from apply (they are not in its
// view). Seen on the TCL 2026-11-29: its personal base held the profile rows
// of two moves, but the phone linked next fast-forwarded past them and kept
// the first one. Rows appended once the new device indexes cannot be skipped
// that way (nothing after that is signed without it), so the showing device
// puts every row it holds in again as soon as the new one is an indexer, and
// the new device puts in the rows pairing handed it. Rows are signed and LWW,
// so a repeat changes nothing. A later turn, never inside the handshake.
const LINK_WAIT_MS = 500
const LINK_WAIT_MAX = 240
function republishAfterLink (ctx, data) {
  const writerKey = data && data.role === 'primary' && typeof data.writerKey === 'string' ? data.writerKey.toLowerCase() : null
  let tries = 0
  const tick = async () => {
    let dl
    try { dl = await getDeviceLink(ctx) } catch { return }
    const base = dl.personalBase
    if (!base) return
    // The showing device waits until the new one indexes; a row appended
    // before that can still be signed without it.
    if (writerKey && tries++ < LINK_WAIT_MAX) {
      let indexes = false
      try { indexes = base.system.indexers.some((i) => b4a.toString(i.key, 'hex') === writerKey) } catch {}
      if (!indexes) {
        const t = setTimeout(tick, LINK_WAIT_MS)
        if (t && typeof t.unref === 'function') t.unref()
        return
      }
    }
    await republishMirror(ctx.localDb, dl, { all: true }).catch(() => {})
  }
  const t = setTimeout(tick, 0)
  if (t && typeof t.unref === 'function') t.unref()
}

// A row putPersonal could not put into the personal base (not started, or not
// writable yet) is put in again by a republish a little later, until one runs
// on a writable base. Bounded, so a phone whose base never starts stops trying;
// the next start republishes anyway.
const RETRY_MS = 5000
const RETRY_MAX = 24
let _retry = null
function scheduleRepublish (ctx) {
  if (_retry) return
  let tries = 0
  const tick = async () => {
    _retry.timer = null
    let done = false
    try {
      const dl = await getDeviceLink(ctx)
      if (dl.isWritable()) { await republishMirror(ctx.localDb, dl); done = true }
    } catch {}
    if (done || ++tries >= RETRY_MAX) { _retry = null; return }
    _retry.timer = setTimeout(tick, RETRY_MS)
    if (_retry.timer.unref) _retry.timer.unref()
  }
  _retry = { timer: setTimeout(tick, RETRY_MS) }
  if (_retry.timer.unref) _retry.timer.unref()
}

function _resetForTest () {
  if (_retry && _retry.timer) clearTimeout(_retry.timer)
  _retry = null
  _baseKeyHex = null
  if (_legacyTimer) { clearInterval(_legacyTimer); _legacyTimer = null }
  _republishAfterLinkOn = true
  _dlPromise = null; _dl = null; _mnemonic = null; _provisioned = false; _keystoreUnreadable = false; _emitMnemonic = () => {}
}

// Write a personal row: into the personal base for the person's other devices,
// and straight into the local mirror so this device reads it at once.
//
// The local mirror is what this phone reads, so it is written first and is
// enough on its own: if the personal base cannot start (secure storage
// unreadable this boot), the row still lands here and republishMirror puts it
// into the base on a later start. A row the base did not take (not started,
// or this device is not a writer yet) is retried by scheduleRepublish.
async function putPersonal (ctx, type, key, value) {
  await mirrorPut(ctx.localDb, key, value)
  let dl
  try { dl = await getDeviceLink(ctx) } catch (e) {
    try { console.warn('[pearcare] personal base not started, kept on this phone: ' + e.message) } catch {}
    scheduleRepublish(ctx)
    return value
  }
  await dl.enable()
  if (await dl.putRecord(type, key, value)) await markPut(ctx.localDb, baseKeyOf(dl), key, value)
  else {
    try { console.warn('[pearcare] personal base did not take ' + type + ' (not writable yet), kept on this phone') } catch {}
    scheduleRepublish(ctx)
  }
  return value
}

// After a removal move (proposals/2026-11-29-removed-device-stops-reading.md)
// device-link keeps the old personal base for devices still to follow. Delete
// it once every device that stayed has moved, or 30 days after this device
// moved, as the care move does with an old care base. Pure decision:
//   status  dl.moveStatus(); since  when this device first saw the old copy
const LEGACY_SINCE = 'local:personalLegacySince'
const LEGACY_MAX_MS = 30 * 24 * 60 * 60 * 1000
function decideLegacyCleanup (status, since, now) {
  if (!status || status.state !== 'moved' || !status.legacyPresent) return 'none'
  if (status.canDeleteLegacy) return 'delete'
  if (typeof since === 'number' && now - since >= LEGACY_MAX_MS) return 'force'
  return 'wait'
}
async function cleanupOldPersonal (ctx, dl, now = Date.now()) {
  const status = await dl.moveStatus().catch(() => null)
  let since = (await ctx.localDb.get(LEGACY_SINCE).catch(() => null))?.value?.at
  const d = decideLegacyCleanup(status, since, now)
  if (d === 'none') { if (since) await ctx.localDb.del(LEGACY_SINCE).catch(() => {}); return { deleted: false, decision: d } }
  if (typeof since !== 'number') { since = now; await ctx.localDb.put(LEGACY_SINCE, { at: now }).catch(() => {}) }
  if (d === 'wait') return { deleted: false, decision: d, pendingDevices: status.pendingDevices }
  const r = await dl.deleteLegacyCopy({ force: d === 'force' }).catch((e) => ({ deleted: false, why: e.message }))
  if (r && r.deleted) await ctx.localDb.del(LEGACY_SINCE).catch(() => {})
  try { console.warn('[pearcare trace] personal:legacyCleanup ' + JSON.stringify({ decision: d, deleted: !!(r && r.deleted) })) } catch {}
  return { ...r, decision: d }
}
let _legacyTimer = null
function scheduleLegacyCleanup (ctx, dl) {
  const run = () => { cleanupOldPersonal(ctx, dl).catch(() => {}) }
  const first = setTimeout(run, 20000)
  if (first.unref) first.unref()
  if (_legacyTimer) clearInterval(_legacyTimer)
  _legacyTimer = setInterval(run, 60 * 60 * 1000)
  if (_legacyTimer.unref) _legacyTimer.unref()
}

// Which rows this phone knows are in the personal base: a local note per base,
// 'personalPut:{baseKey}:{key}' -> the row's sig. Written when putRecord takes a
// row and when a row arrives from the base (makeMirror). A new base (a rotation,
// or a lost phrase) has no notes, so everything goes in again there.
const PUT_PREFIX = 'personalPut:'
let _baseKeyHex = null
function baseKeyOf (dl) {
  try { const k = dl && dl.personalBase && dl.personalBase.key; return k ? b4a.toString(k, 'hex') : null } catch { return null }
}
async function markPut (localDb, baseKey, key, value) {
  if (!baseKey || !value || value.sig == null) return
  await localDb.put(PUT_PREFIX + baseKey + ':' + key, String(value.sig)).catch(() => {})
}
async function isPut (localDb, baseKey, key, value) {
  if (!baseKey || !value || value.sig == null) return false
  const v = (await localDb.get(PUT_PREFIX + baseKey + ':' + key).catch(() => null))?.value
  return v === String(value.sig)
}

// Put mirrored rows into the personal base. Rows are signed and LWW, so a row
// already there changes nothing, but each put appends to the log. By default
// only rows the base is not known to hold (no note, or an older copy) go in:
// rows written while the base could not start, or that it did not take. `all`
// puts every row in again, for when another device must apply them after it
// links (republishAfterLink, the pairing code, a rotation).
async function republishMirror (localDb, dl, { all = false } = {}) {
  const rows = await listMirrorRecords(localDb)
  if (!rows.length) return { put: 0, skipped: 0 }
  await dl.enable()
  const baseKey = baseKeyOf(dl)
  if (baseKey) _baseKeyHex = baseKey
  let put = 0
  let skipped = 0
  for (const { type, key, value } of rows) {
    if (!all && await isPut(localDb, baseKey, key, value)) { skipped++; continue }
    const ok = await dl.putRecord(type, key, value).catch(() => false)
    if (ok) { put++; await markPut(localDb, baseKey, key, value) }
  }
  return { put, skipped }
}

// Put a personal row another device handed over (the pairing handshake, see
// src/ownDevices.js) into the local mirror only. Signed and LWW, like a row
// that arrives through the personal base.
async function adoptPersonalRow (localDb, key, value) {
  const type = String(key || '').split(':')[0]
  if (!PERSONAL_TYPES.includes(type) || !validPersonalRow(value)) return false
  return mirrorPut(localDb, key, value)
}

async function getPersonal (localDb, key) {
  return (await localDb.get(MIRROR_PREFIX + key).catch(() => null))?.value ?? null
}

async function listPersonal (localDb, prefix) {
  const out = []
  const gt = MIRROR_PREFIX + prefix
  for await (const { value } of localDb.createReadStream({ gt, lt: gt + '~' })) if (value) out.push(value)
  return out
}

module.exports = { currentDeviceLink, setPhoneName, decideLegacyCleanup, cleanupOldPersonal, adoptPersonalRow, republishRecordsOnce, listMirrorRecords, _setRepublishAfterLinkForTest, PERSONAL_TYPES, setMirrorHook, setGroupPluginFactory, isDeviceLinkStarted, getDeviceLink, provisionMnemonic, republishMirror, putPersonal, getPersonal, listPersonal, makeRecords, makeMirror, makeKeystore, validPersonalRow, _resetForTest, MIRROR_PREFIX }
