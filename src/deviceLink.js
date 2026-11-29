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
const PERSONAL_TYPES = ['profile', 'pref', 'view', 'follow', 'helper', 'helping', 'device']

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
    if (changed && _mirrorHook && ctx) {
      const t = setTimeout(() => { try { Promise.resolve(_mirrorHook(ctx, type, key, value)).catch(() => {}) } catch {} }, 0)
      if (t && typeof t.unref === 'function') t.unref()
    }
  }
}

let _dlPromise = null
function getDeviceLink (ctx) {
  if (_dlPromise) return _dlPromise
  if (!ctx || !ctx.store || !ctx.swarm || !ctx.localDb) return Promise.reject(new Error('the engine is still starting'))
  if (!_provisioned) return Promise.reject(new Error('the recovery phrase is not loaded yet'))
  if (_keystoreUnreadable) return Promise.reject(new Error('secure storage is unavailable, so the personal base is off this session'))
  _dlPromise = (async () => {
    _emitMnemonic = (m) => { try { ctx.emit('deviceLink:mnemonic', { mnemonic: m }) } catch {} }
    await migrateLegacyMnemonic(ctx.localDb)
    const dl = createDeviceLink({
      store: ctx.store,
      swarm: ctx.swarm,
      localDb: ctx.localDb,
      keystore: makeKeystore(),
      records: makeRecords(),
      mirror: makeMirror(ctx.localDb, ctx),
      channel: PAIR_CHANNEL,
      platform: '',
      // This device's core identity key on its roster row, so "Remove this
      // device" can find its member rows on the care and view bases.
      appPubkey: () => { try { return ctx.identity?.publicKey ? b4a.toString(ctx.identity.publicKey, 'hex') : null } catch { return null } },
      groupPlugin: _groupPluginFactory ? _groupPluginFactory(ctx) : null,
      onEvent: (event, data) => {
        try {
          if (event === 'personalUpdated') ctx.emit('care:changed', { personal: true })
          else ctx.emit(event, data)
        } catch {}
      },
    })
    await dl.start()
    await republishMirror(ctx.localDb, dl)
    return dl
  })()
  _dlPromise.catch(() => { _dlPromise = null })
  return _dlPromise
}

function isDeviceLinkStarted () { return !!_dlPromise }

function _resetForTest () { _dlPromise = null; _mnemonic = null; _provisioned = false; _keystoreUnreadable = false; _emitMnemonic = () => {} }

// Write a personal row: into the personal base for the person's other devices,
// and straight into the local mirror so this device reads it at once.
//
// The local mirror is what this phone reads, so it is written first and is
// enough on its own: if the personal base cannot start (secure storage
// unreadable this boot), the row still lands here and republishMirror puts it
// into the base on a later start.
async function putPersonal (ctx, type, key, value) {
  await mirrorPut(ctx.localDb, key, value)
  let dl
  try { dl = await getDeviceLink(ctx) } catch (e) {
    try { console.warn('[pearcare] personal base not started, kept on this phone: ' + e.message) } catch {}
    return value
  }
  await dl.enable()
  await dl.putRecord(type, key, value)
  return value
}

// Put every mirrored row into the personal base. Rows are signed and LWW, so a
// row already there changes nothing. Covers rows written while the base could
// not start, and a phone whose keystore lost the phrase (new identity, new base).
async function republishMirror (localDb, dl) {
  const rows = []
  for await (const { key, value } of localDb.createReadStream({ gt: MIRROR_PREFIX, lt: MIRROR_PREFIX + '~' })) {
    const k = key.slice(MIRROR_PREFIX.length)
    const type = k.split(':')[0]
    if (PERSONAL_TYPES.includes(type) && value) rows.push([type, k, value])
  }
  if (!rows.length) return
  await dl.enable()
  for (const [type, k, value] of rows) await dl.putRecord(type, k, value).catch(() => {})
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

module.exports = { adoptPersonalRow, setMirrorHook, setGroupPluginFactory, isDeviceLinkStarted, getDeviceLink, provisionMnemonic, republishMirror, putPersonal, getPersonal, listPersonal, makeRecords, makeMirror, makeKeystore, validPersonalRow, _resetForTest, MIRROR_PREFIX }
