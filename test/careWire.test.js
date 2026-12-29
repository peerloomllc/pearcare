const test = require('node:test')
const assert = require('node:assert/strict')
const b4a = require('b4a')
const { generateKeypair } = require('@peerloom/core/identity')
const { signValue } = require('@peerloom/core/records')
const wire = require('../src/careWire')
const { datesOver } = require('../src/careRow')

const hex = (k) => b4a.toString(k.publicKey, 'hex')
const owner = generateKeypair()
const helper = generateKeypair()
const stranger = generateKeypair()
const OWNER = hex(owner)
const HELPER = hex(helper)

let clock = 1_700_000_000_000
function row (kp, value, at) {
  return signValue({ ...value, v: 1, signer: hex(kp), updatedAt: at ?? ++clock }, kp.secretKey)
}
const ownerMember = row(owner, { pubkey: OWNER, role: 'owner', addedBy: OWNER, addedAt: 1 })
const helperMember = row(owner, { pubkey: HELPER, role: 'helper', addedBy: OWNER, addedAt: 2 })
const NOW = 1_800_000_000_000
const ctxFor = (signerMember, anyMember = true) => ({ signerMember, anyMember, now: NOW })

const ITEM_ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
const pill = (kp, extra = {}, at) => row(kp, { itemId: ITEM_ID, type: 'pill', name: 'Blood pressure', schedule: { times: ['08:00'] }, active: true, by: hex(kp), ...extra }, at)

test('bootstrap: the first member row must be a self-signed owner', () => {
  assert.equal(wire.careDecision('member:' + OWNER, ownerMember, undefined, ctxFor(undefined, false)), 'accept')
  // Someone else claiming to be the first owner of my key.
  const forged = row(stranger, { pubkey: OWNER, role: 'owner', addedBy: OWNER, addedAt: 1 })
  assert.equal(wire.careDecision('member:' + OWNER, forged, undefined, ctxFor(undefined, false)), 'reject')
  // A self-signed bootstrap as helper is not a bootstrap.
  const asHelper = row(owner, { pubkey: OWNER, role: 'helper', addedBy: OWNER, addedAt: 1 })
  assert.equal(wire.careDecision('member:' + OWNER, asHelper, undefined, ctxFor(undefined, false)), 'reject')
})

test('after bootstrap a stranger cannot add itself', () => {
  const self = row(stranger, { pubkey: hex(stranger), role: 'owner', addedBy: hex(stranger), addedAt: 3 })
  assert.equal(wire.careDecision('member:' + hex(stranger), self, undefined, ctxFor(undefined)), 'reject')
})

test('an owner can add a helper', () => {
  assert.equal(wire.careDecision('member:' + HELPER, helperMember, undefined, ctxFor(ownerMember)), 'accept')
})

test('a helper cannot write role owner, for itself or anyone', () => {
  const promote = row(helper, { pubkey: HELPER, role: 'owner', addedBy: OWNER, addedAt: 2 })
  assert.equal(wire.careDecision('member:' + HELPER, promote, helperMember, ctxFor(helperMember)), 'reject')
  const newOwner = row(helper, { pubkey: hex(stranger), role: 'owner', addedBy: HELPER, addedAt: 5 })
  assert.equal(wire.careDecision('member:' + hex(stranger), newOwner, undefined, ctxFor(helperMember)), 'reject')
  const removeOwner = row(helper, { pubkey: OWNER, role: 'owner', addedBy: OWNER, addedAt: 1, removed: true })
  assert.equal(wire.careDecision('member:' + OWNER, removeOwner, ownerMember, ctxFor(helperMember)), 'reject')
})

test('a helper may change only its own displayName', () => {
  const rename = row(helper, { pubkey: HELPER, role: 'helper', addedBy: OWNER, addedAt: 2, displayName: 'Sam' })
  assert.equal(wire.careDecision('member:' + HELPER, rename, helperMember, ctxFor(helperMember)), 'accept')
})

test('a helper cannot change the profile row', () => {
  const p = row(helper, { kind: 'self', name: 'Mum', createdAt: 1 })
  assert.equal(wire.careDecision('profile', p, undefined, ctxFor(helperMember)), 'reject')
  const o = row(owner, { kind: 'self', name: 'Mum', createdAt: 1 })
  assert.equal(wire.careDecision('profile', o, undefined, ctxFor(ownerMember)), 'accept')
})

test('a child profile may carry a stage: baby or older, owner only', () => {
  assert.equal(wire.careDecision('profile', row(owner, { kind: 'child', name: 'Mia', stage: 'baby', createdAt: 1 }), undefined, ctxFor(ownerMember)), 'accept')
  assert.equal(wire.careDecision('profile', row(owner, { kind: 'child', name: 'Mia', stage: 'teen', createdAt: 1 }), undefined, ctxFor(ownerMember)), 'reject')
  assert.equal(wire.careDecision('profile', row(helper, { kind: 'child', name: 'Mia', stage: 'older', createdAt: 1 }), undefined, ctxFor(helperMember)), 'reject')
})

test('owner and helper can write items; by must equal the signer', () => {
  assert.equal(wire.careDecision('item:' + ITEM_ID, pill(owner), undefined, ctxFor(ownerMember)), 'accept')
  assert.equal(wire.careDecision('item:' + ITEM_ID, pill(helper), undefined, ctxFor(helperMember)), 'accept')
  assert.equal(wire.careDecision('item:' + ITEM_ID, pill(helper, { by: OWNER }), undefined, ctxFor(helperMember)), 'reject')
})

test('a removed member and a non-member are ignored', () => {
  const removed = { ...helperMember, removed: true }
  assert.equal(wire.careDecision('item:' + ITEM_ID, pill(helper), undefined, ctxFor(removed)), 'reject')
  assert.equal(wire.careDecision('item:' + ITEM_ID, pill(stranger), undefined, ctxFor(undefined)), 'reject')
})

test('a tampered row is rejected', () => {
  const r = pill(owner)
  assert.equal(wire.careDecision('item:' + ITEM_ID, { ...r, name: 'Something else' }, undefined, ctxFor(ownerMember)), 'reject')
})

test('a row from a phone whose clock runs ahead counts, and can be changed again', () => {
  const key = wire.logKey('20261128', ITEM_ID, '0800')
  const now = Date.now()
  for (const ahead of [10 * 60 * 1000, 24 * 60 * 60 * 1000, 400 * 365 * 24 * 60 * 60 * 1000]) {
    const fast = row(helper, { status: 'done', at: now + ahead, by: HELPER }, now + ahead)
    assert.equal(wire.careDecision(key, fast, undefined, ctxFor(helperMember)), 'accept')
    // Undo on a phone with the right time.
    const undo = signValue({ deleted: true, by: OWNER, v: 1, signer: OWNER, ...datesOver(fast, now) }, owner.secretKey)
    assert.equal(wire.careDecision(key, undo, fast, ctxFor(ownerMember)), 'accept')
    if (ahead < 100 * 365 * 24 * 60 * 60 * 1000) assert.equal(wire.careDecision(key, fast, undo, ctxFor(helperMember)), 'reject')
    // And a mark after the undo.
    const again = signValue({ status: 'done', at: now, by: OWNER, v: 1, signer: OWNER, ...datesOver(undo, now + 1000) }, owner.secretKey)
    assert.equal(wire.careDecision(key, again, undo, ctxFor(ownerMember)), 'accept')
  }
  const bad = signValue({ status: 'done', at: 1, by: OWNER, v: 1, signer: OWNER, updatedAt: now, after: 'x' }, owner.secretKey)
  assert.equal(wire.careDecision(key, bad, undefined, ctxFor(ownerMember)), 'reject')
})

test('a row written over a slightly later one is dated just after it, so older versions take it too', () => {
  const now = 1000000
  assert.deepEqual(datesOver(null, now), { updatedAt: now, after: 0 })
  assert.deepEqual(datesOver({ updatedAt: now - 5 }, now), { updatedAt: now, after: now - 5 })
  assert.deepEqual(datesOver({ updatedAt: now + 60000 }, now), { updatedAt: now + 60001, after: now + 60000 })
  // Further ahead an older version never took that row: its own date is right for them.
  assert.deepEqual(datesOver({ updatedAt: now + 600000 }, now), { updatedAt: now, after: now + 600000 })
})

test('removing a helper counts over a change to their own name', () => {
  const now = Date.now()
  const mine = row(helper, { ...helperMember, displayName: 'Ben' }, now + 10 * 60 * 1000)
  const gone = row(owner, { ...helperMember, removed: true }, now)
  assert.equal(wire.careDecision('member:' + HELPER, gone, mine, ctxFor(ownerMember)), 'accept')
  assert.equal(wire.careDecision('member:' + HELPER, mine, gone, ctxFor({ ...helperMember, removed: true })), 'reject')
  // The owner's own later row stays: an older removal does not undo a new approval.
  const back = row(owner, { ...helperMember }, now + 5000)
  assert.equal(wire.careDecision('member:' + HELPER, gone, back, ctxFor(ownerMember)), 'reject')
})

test('log occurrences settle by last writer wins', () => {
  const key = wire.logKey('20261128', ITEM_ID, '0800')
  const early = row(owner, { status: 'done', at: 1, by: OWNER }, 1000)
  const late = row(helper, { status: 'skipped', at: 2, by: HELPER }, 2000)
  assert.equal(wire.careDecision(key, late, early, ctxFor(helperMember)), 'accept')
  assert.equal(wire.careDecision(key, early, late, ctxFor(ownerMember)), 'reject')
  // Equal timestamps: the higher signature wins on every peer.
  const a = row(owner, { status: 'done', at: 1, by: OWNER }, 3000)
  const b = row(helper, { status: 'done', at: 1, by: HELPER }, 3000)
  const [lo, hi] = String(a.sig) < String(b.sig) ? [a, b] : [b, a]
  assert.equal(wire.careDecision(key, hi, lo, ctxFor(hi === a ? ownerMember : helperMember)), 'accept')
  assert.equal(wire.careDecision(key, lo, hi, ctxFor(lo === a ? ownerMember : helperMember)), 'reject')
})

test('malformed log keys and statuses are rejected', () => {
  const r = row(owner, { status: 'done', at: 1, by: OWNER })
  assert.equal(wire.careDecision('log:2026-11-28:' + ITEM_ID + ':0800', r, undefined, ctxFor(ownerMember)), 'reject')
  const bad = row(owner, { status: 'maybe', at: 1, by: OWNER })
  assert.equal(wire.careDecision(wire.logKey('20261128', ITEM_ID, '0800'), bad, undefined, ctxFor(ownerMember)), 'reject')
})

test('tombstones: a delete wins over older, a newer write un-deletes', () => {
  const key = 'item:' + ITEM_ID
  const v1 = pill(owner, {}, 1000)
  const del = row(owner, { itemId: ITEM_ID, deleted: true, by: OWNER }, 2000)
  const v3 = row(owner, { itemId: ITEM_ID, type: 'pill', name: 'Back again', schedule: { times: ['09:00'] }, active: true, by: OWNER }, 3000)
  assert.equal(wire.careDecision(key, del, v1, ctxFor(ownerMember)), 'accept')
  assert.equal(wire.careDecision(key, v1, del, ctxFor(ownerMember)), 'reject')
  assert.equal(wire.careDecision(key, v3, del, ctxFor(ownerMember)), 'accept')
})

test('unknown keys are rejected', () => {
  assert.equal(wire.careDecision('share:meta', row(owner, {}), undefined, ctxFor(ownerMember)), 'reject')
})

// The apply wrapper against an in-memory view, so the role lookup and bootstrap
// detection are exercised the way the engine drives them.
function memView () {
  const m = new Map()
  return {
    async get (k) { return m.has(k) ? { key: k, value: m.get(k) } : null },
    async put (k, v) { m.set(k, v) },
    async * createReadStream ({ gt, lt, limit = Infinity }) {
      let n = 0
      for (const k of [...m.keys()].sort()) { if (k > gt && k < lt && n++ < limit) yield { key: k, value: m.get(k) } }
    },
    m,
  }
}

test('applyCareOp: bootstrap, helper add, then helper removal stops its writes', async () => {
  const view = memView()
  const put = (key, value) => wire.applyCareOp({ type: 'put', key, value }, { view })
  await put('member:' + OWNER, ownerMember)
  await put('member:' + HELPER, helperMember)
  await put('item:' + ITEM_ID, pill(helper, {}, Date.now()))
  assert.equal(view.m.get('item:' + ITEM_ID).by, HELPER)
  await put('member:' + HELPER, row(owner, { pubkey: HELPER, role: 'helper', addedBy: OWNER, addedAt: 2, removed: true }, Date.now()))
  await put('item:' + ITEM_ID, pill(helper, { name: 'Changed' }, Date.now() + 1))
  assert.equal(view.m.get('item:' + ITEM_ID).name, 'Blood pressure')
})

// Helpers (sharing slice step 4): the member row names their writer key.
test('an owner sets a helper writer key; the helper cannot change it or its invite', () => {
  const withKey = row(owner, { pubkey: HELPER, role: 'helper', addedBy: OWNER, addedAt: 2, writerKey: 'e'.repeat(64), inv: 'ab'.repeat(16) })
  assert.equal(wire.careDecision('member:' + HELPER, withKey, undefined, ctxFor(ownerMember)), 'accept')
  const bad = row(owner, { pubkey: HELPER, role: 'helper', addedBy: OWNER, addedAt: 2, writerKey: 'nope' })
  assert.equal(wire.careDecision('member:' + HELPER, bad, undefined, ctxFor(ownerMember)), 'reject')
  const badInv = row(owner, { pubkey: HELPER, role: 'helper', addedBy: OWNER, addedAt: 2, inv: 'xyz' })
  assert.equal(wire.careDecision('member:' + HELPER, badInv, undefined, ctxFor(ownerMember)), 'reject')
  const swap = row(helper, { pubkey: HELPER, role: 'helper', addedBy: OWNER, addedAt: 2, writerKey: 'f'.repeat(64), inv: 'ab'.repeat(16) })
  assert.equal(wire.careDecision('member:' + HELPER, swap, withKey, ctxFor(withKey)), 'reject')
  const dropInv = row(helper, { pubkey: HELPER, role: 'helper', addedBy: OWNER, addedAt: 2, writerKey: 'e'.repeat(64) })
  assert.equal(wire.careDecision('member:' + HELPER, dropInv, withKey, ctxFor(withKey)), 'reject')
  const rename = row(helper, { pubkey: HELPER, role: 'helper', addedBy: OWNER, addedAt: 2, writerKey: 'e'.repeat(64), inv: 'ab'.repeat(16), displayName: 'Ben' })
  assert.equal(wire.careDecision('member:' + HELPER, rename, withKey, ctxFor(withKey)), 'accept')
})

test('a helper writes item and log rows; a removed helper writes nothing', () => {
  assert.equal(wire.careDecision('item:' + ITEM_ID, pill(helper), undefined, ctxFor(helperMember)), 'accept')
  const log = row(helper, { status: 'done', at: 1, by: HELPER })
  assert.equal(wire.careDecision('log:20261129:' + ITEM_ID + ':0800', log, undefined, ctxFor(helperMember)), 'accept')
  const gone = { ...helperMember, removed: true }
  assert.equal(wire.careDecision('item:' + ITEM_ID, pill(helper), undefined, ctxFor(gone)), 'reject')
  assert.equal(wire.careDecision('log:20261129:' + ITEM_ID + ':0800', log, undefined, ctxFor(gone)), 'reject')
  // A waiting joiner has no member row at all.
  assert.equal(wire.careDecision('log:20261129:' + ITEM_ID + ':0800', row(stranger, { status: 'done', at: 1, by: hex(stranger) }), undefined, ctxFor(undefined)), 'reject')
})

test('about: owner and helper may write sensible weight and height, nothing else in those fields', () => {
  const about = (kp, v) => row(kp, v)
  const ok = (kp, v, m) => wire.careDecision('about', about(kp, v), undefined, ctxFor(m))
  assert.equal(ok(owner, { weightKg: 72.5, heightCm: 168 }, ownerMember), 'accept')
  assert.equal(ok(helper, { weightKg: 0.1 }, helperMember), 'accept', 'a hamster, by a helper')
  assert.equal(ok(owner, { heightCm: 300 }, ownerMember), 'accept', 'at the height limit')
  assert.equal(ok(owner, { weightKg: 1000 }, ownerMember), 'accept', 'at the weight limit')
  assert.equal(ok(owner, {}, ownerMember), 'accept', 'both optional')
  assert.equal(ok(owner, { deleted: true }, ownerMember), 'accept', 'tombstone')
  for (const bad of ['72', -1, 0, Infinity, NaN, 1000.5, { kg: 70 }, null]) {
    assert.equal(ok(owner, { weightKg: bad }, ownerMember), 'reject', 'weightKg ' + String(bad))
  }
  for (const bad of ['168', -5, 0, 301, Infinity]) {
    assert.equal(ok(owner, { heightCm: bad }, ownerMember), 'reject', 'heightCm ' + String(bad))
  }
  assert.equal(ok(stranger, { weightKg: 70 }, undefined), 'reject', 'not a member')
})

test('schedule.afterDone: accepts valid units, bounds and firstAt; rejects bad shapes and mixing with times', () => {
  const mk = (schedule) => wire.careDecision('item:' + ITEM_ID, pill(owner, { schedule }), undefined, ctxFor(ownerMember))
  assert.equal(mk({ times: [], afterDone: { value: 30, unit: 'minutes' } }), 'accept')
  assert.equal(mk({ times: [], afterDone: { value: 4, unit: 'hours', firstAt: Date.now() } }), 'accept')
  assert.equal(mk({ times: [], afterDone: { value: 2, unit: 'days' } }), 'accept')
  assert.equal(mk({ times: [], afterDone: { value: 2, unit: 'weeks' } }), 'accept')
  assert.equal(mk({ times: [], afterDone: { value: 1440, unit: 'minutes' } }), 'accept')
  assert.equal(mk({ times: [], afterDone: { value: 168, unit: 'hours' } }), 'accept')
  assert.equal(mk({ times: [], afterDone: { value: 365, unit: 'days' } }), 'accept')
  assert.equal(mk({ times: [], afterDone: { value: 52, unit: 'weeks' } }), 'accept')
  // Reject invalid unit, bounds, firstAt or mixing with fixed times/days.
  assert.equal(mk({ times: ['08:00'], afterDone: { value: 4, unit: 'hours' } }), 'reject')
  assert.equal(mk({ times: [], days: [1], afterDone: { value: 4, unit: 'hours' } }), 'reject')
  assert.equal(mk({ times: [], afterDone: { value: 0, unit: 'hours' } }), 'reject')
  assert.equal(mk({ times: [], afterDone: { value: 1.5, unit: 'hours' } }), 'reject')
  assert.equal(mk({ times: [], afterDone: { value: 1441, unit: 'minutes' } }), 'reject')
  assert.equal(mk({ times: [], afterDone: { value: 169, unit: 'hours' } }), 'reject')
  assert.equal(mk({ times: [], afterDone: { value: 366, unit: 'days' } }), 'reject')
  assert.equal(mk({ times: [], afterDone: { value: 53, unit: 'weeks' } }), 'reject')
  assert.equal(mk({ times: [], afterDone: { value: 1, unit: 'months' } }), 'reject')
  assert.equal(mk({ times: [], afterDone: { value: 4, unit: 'hours', firstAt: -5 } }), 'reject')
  assert.equal(mk({ times: [], afterDone: { value: 4, unit: 'hours', firstAt: '2026' } }), 'reject')
  assert.equal(mk({ times: [], afterDone: null }), 'reject')
})
