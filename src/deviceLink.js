// PearCare <-> @peerloom/device-link: the personal base (wire protocol section 2).
//
// One personal base per person, replicated only across that person's own
// devices. It holds profile:{profileId} (which care bases this person owns, with
// their keys) and pref:{profileId} (the chosen voice), so both follow the person
// to a new phone once linking exists. Slice 1 has no linking UI: the base is
// created silently at the first setup step and only this phone writes to it.
//
// Identity model, as PearPetal and PearList ("coexist"): core's per-device
// keypair signs every row; the device-link mnemonic is only the recovery and
// device-pairing anchor.
//
// Applied rows are mirrored into localDb under 'personal:' + key, which is the
// surface the methods read.
//
// TODO(later slice): the mnemonic sits in localDb here, as in PearPetal. PearList
// moved it to the OS keystore through the shell; do the same before the recovery
// phrase is ever shown.

const b4a = require('b4a')
const { createDeviceLink } = require('@peerloom/device-link/personal')
const { verifyValue } = require('@peerloom/core/records')

const PAIR_CHANNEL = {
  protocol: 'pearcare/device-link/1',
  id: b4a.from('pearcare-device-link-v1'),
  linkScheme: 'pearcare',
}

const MNEMONIC_KEY = 'deviceLink:mnemonic'
function makeKeystore (localDb) {
  return {
    hasMnemonic: async () => !!((await localDb.get(MNEMONIC_KEY).catch(() => null))?.value?.mnemonic),
    getMnemonic: async () => (await localDb.get(MNEMONIC_KEY).catch(() => null))?.value?.mnemonic ?? null,
    setMnemonic: async (m) => { await localDb.put(MNEMONIC_KEY, { mnemonic: m, createdAt: Date.now() }) },
  }
}

const MIRROR_PREFIX = 'personal:'

// A personal row is signed by one of the person's devices and carries v: 1.
function validPersonalRow (v) {
  return !!(v && typeof v === 'object' && v.v === 1 && typeof v.updatedAt === 'number' && verifyValue(v))
}

function makeRecords () {
  return {
    profile: { validate: validPersonalRow },
    pref: { validate: validPersonalRow },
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

function makeMirror (localDb) {
  return async (type, key, value) => {
    if (type !== 'profile' && type !== 'pref') return
    if (value == null) { await localDb.del(MIRROR_PREFIX + key).catch(() => {}); return }
    await mirrorPut(localDb, key, value).catch(() => {})
  }
}

let _dlPromise = null
function getDeviceLink (ctx) {
  if (_dlPromise) return _dlPromise
  if (!ctx || !ctx.store || !ctx.swarm || !ctx.localDb) return Promise.reject(new Error('the engine is still starting'))
  _dlPromise = (async () => {
    const dl = createDeviceLink({
      store: ctx.store,
      swarm: ctx.swarm,
      localDb: ctx.localDb,
      keystore: makeKeystore(ctx.localDb),
      records: makeRecords(),
      mirror: makeMirror(ctx.localDb),
      channel: PAIR_CHANNEL,
      platform: '',
      onEvent: (event, data) => {
        try {
          if (event === 'personalUpdated') ctx.emit('care:changed', { personal: true })
          else ctx.emit(event, data)
        } catch {}
      },
    })
    await dl.start()
    return dl
  })()
  _dlPromise.catch(() => { _dlPromise = null })
  return _dlPromise
}

function _resetForTest () { _dlPromise = null }

// Write a personal row: into the personal base for the person's other devices,
// and straight into the local mirror so this device reads it at once.
async function putPersonal (ctx, type, key, value) {
  const dl = await getDeviceLink(ctx)
  await dl.enable()
  await mirrorPut(ctx.localDb, key, value)
  await dl.putRecord(type, key, value)
  return value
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

module.exports = { getDeviceLink, putPersonal, getPersonal, listPersonal, makeRecords, makeMirror, makeKeystore, validPersonalRow, _resetForTest, MIRROR_PREFIX }
