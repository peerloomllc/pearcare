const test = require('node:test')
const assert = require('node:assert')
const deviceLink = require('../src/deviceLink')

// A Map-backed stand-in for the local Hyperbee: get, put, del and ordered reads.
function memDb () {
  const m = new Map()
  return {
    m,
    async get (k) { return m.has(k) ? { key: k, value: m.get(k) } : null },
    async put (k, v) { m.set(k, v) },
    async del (k) { m.delete(k) },
    async * createReadStream ({ gt, lt }) {
      for (const k of [...m.keys()].sort()) if (k > gt && k < lt) yield { key: k, value: m.get(k) }
    },
  }
}

function fakeDl (baseKey) {
  const puts = []
  return {
    puts,
    personalBase: { key: Buffer.from(baseKey.padEnd(64, '0'), 'hex') },
    async enable () {},
    async putRecord (type, key, value) { puts.push(key); return true },
  }
}

const row = (n, sig) => ({ profileId: 'p' + n, updatedAt: n, sig })

test('republishMirror: a second start puts nothing in again', async () => {
  deviceLink._resetForTest()
  const db = memDb()
  await db.put(deviceLink.MIRROR_PREFIX + 'profile:p1', row(1, 'a'))
  await db.put(deviceLink.MIRROR_PREFIX + 'pref:p1', row(2, 'b'))
  const dl = fakeDl('aa')
  assert.deepStrictEqual(await deviceLink.republishMirror(db, dl), { put: 2, skipped: 0 })
  assert.deepStrictEqual(await deviceLink.republishMirror(db, dl), { put: 0, skipped: 2 })
  assert.deepStrictEqual(dl.puts, ['pref:p1', 'profile:p1'])
})

test('republishMirror: a newer copy of a row goes in, the others do not', async () => {
  deviceLink._resetForTest()
  const db = memDb()
  await db.put(deviceLink.MIRROR_PREFIX + 'profile:p1', row(1, 'a'))
  await db.put(deviceLink.MIRROR_PREFIX + 'pref:p1', row(2, 'b'))
  const dl = fakeDl('aa')
  await deviceLink.republishMirror(db, dl)
  await db.put(deviceLink.MIRROR_PREFIX + 'pref:p1', row(3, 'c'))
  dl.puts.length = 0
  assert.deepStrictEqual(await deviceLink.republishMirror(db, dl), { put: 1, skipped: 1 })
  assert.deepStrictEqual(dl.puts, ['pref:p1'])
})

test('republishMirror: a new personal base gets every row; all:true always does', async () => {
  deviceLink._resetForTest()
  const db = memDb()
  await db.put(deviceLink.MIRROR_PREFIX + 'profile:p1', row(1, 'a'))
  await deviceLink.republishMirror(db, fakeDl('aa'))
  const rotated = fakeDl('bb')
  assert.deepStrictEqual(await deviceLink.republishMirror(db, rotated), { put: 1, skipped: 0 })
  assert.deepStrictEqual(await deviceLink.republishMirror(db, rotated, { all: true }), { put: 1, skipped: 0 })
})

test('republishMirror: a row the base did not take is tried again next time', async () => {
  deviceLink._resetForTest()
  const db = memDb()
  await db.put(deviceLink.MIRROR_PREFIX + 'profile:p1', row(1, 'a'))
  const dl = fakeDl('aa')
  dl.putRecord = async () => false
  assert.deepStrictEqual(await deviceLink.republishMirror(db, dl), { put: 0, skipped: 0 })
  dl.putRecord = async (t, k) => { dl.puts.push(k); return true }
  assert.deepStrictEqual(await deviceLink.republishMirror(db, dl), { put: 1, skipped: 0 })
})
