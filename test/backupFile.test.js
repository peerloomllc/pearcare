// The locked backup file (src/backupFile.js).

const test = require('node:test')
const assert = require('node:assert/strict')
const { seal, open } = require('../src/backupFile')

const PAYLOAD = { app: 'pearcare', version: 1, madeAt: 1, me: 'Ann', profiles: [{ name: 'Mum', items: [{ name: 'Warfarin é' }] }] }
const PASSWORD = 'river lemon'
const text = seal(PAYLOAD, PASSWORD)
const changed = (fn) => { const f = JSON.parse(text); fn(f); return JSON.stringify(f) }

test('what goes in comes out, and nothing can be read without the password', () => {
  assert.deepEqual(open(text, PASSWORD), PAYLOAD)
  assert.doesNotMatch(text, /Warfarin|Mum|Ann|madeAt/)
  assert.notEqual(seal(PAYLOAD, PASSWORD), text, 'never locked the same way twice')
})

test('a space around the password does not count, anything else does', () => {
  assert.deepEqual(open(text, ' river lemon  '), PAYLOAD)
  assert.deepEqual(open(seal(PAYLOAD, 'river lemon '), PASSWORD), PAYLOAD)
  for (const p of ['River lemon', 'riverlemon', '', null]) assert.throws(() => open(text, p), { code: 'WRONG_PASSWORD' })
  assert.throws(() => seal(PAYLOAD, '1234567 '), { code: 'SHORT_PASSWORD' })
})

test('another file, half a file and a newer file each say so', () => {
  for (const t of ['', 'hello', '[]', 'null', '{"app":"pearpetal","version":1}', null]) assert.throws(() => open(t, PASSWORD), { code: 'NOT_A_BACKUP' })
  assert.throws(() => open(text.slice(0, -20), PASSWORD), { code: 'DAMAGED' })
  assert.throws(() => open(changed((f) => { f.enc.ct = f.enc.ct.slice(4) }), PASSWORD), { code: 'WRONG_PASSWORD' })
  assert.throws(() => open(changed((f) => { f.version = 2 }), PASSWORD), { code: 'NEWER' })
})

test('a file cannot ask for more memory or work than a phone has', () => {
  for (const bad of [{ memlimit: 2 ** 32 }, { memlimit: 1 }, { opslimit: 1e6 }, { opslimit: 1.5 }, { memlimit: '64' }]) {
    assert.throws(() => open(changed((f) => Object.assign(f.enc, bad)), PASSWORD), { code: 'DAMAGED' }, JSON.stringify(bad))
  }
})
