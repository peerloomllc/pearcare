const test = require('node:test')
const assert = require('node:assert/strict')
const { planDrain, parseQueue } = require('../src/tapQueue')

const ITEM = 'ab'.repeat(16)
const tap = (id, action, over = {}) => ({ id, action, notificationId: 'occ:20261128:' + ITEM + ':0800', occ: 'occ:20261128:' + ITEM + ':0800', date: '20261128', itemId: ITEM, slot: '0800', tapAt: 1000, ...over })

test('a Took it tap becomes one done mark', () => {
  const p = planDrain([tap('a', 'took')])
  assert.equal(p.marks.length, 1)
  assert.deepEqual(p.marks[0], { key: 'log:20261128:' + ITEM + ':0800', date: '20261128', itemId: ITEM, slot: '0800', at: 1000, ids: ['a'] })
  assert.deepEqual(p.ack, [])
})

test('two taps on the same occurrence collapse; the earliest time wins', () => {
  const p = planDrain([tap('a', 'took', { tapAt: 5000 }), tap('b', 'took', { tapAt: 3000 })])
  assert.equal(p.marks.length, 1)
  assert.deepEqual(p.marks[0].ids, ['a', 'b'])
  assert.equal(p.marks[0].at, 3000)
})

test('taps on two different notifications both land', () => {
  const p = planDrain([tap('a', 'took'), tap('b', 'took', { slot: '2000' })])
  assert.deepEqual(p.marks.map((m) => m.slot), ['0800', '2000'])
})

test('Later never marks done, it is only acknowledged', () => {
  const p = planDrain([tap('a', 'later')])
  assert.equal(p.marks.length, 0)
  assert.deepEqual(p.ack, ['a'])
})

test('Later then Took it on the same occurrence marks it done', () => {
  const p = planDrain([tap('a', 'later'), tap('b', 'took')])
  assert.equal(p.marks.length, 1)
  assert.deepEqual(p.marks[0].ids, ['b'])
  assert.deepEqual(p.ack, ['a'])
})

test('malformed entries are dropped, and acked when they have an id', () => {
  const p = planDrain([
    null,
    { action: 'took' },
    tap('c', 'took', { date: '2026-11-28' }),
    tap('d', 'snooze'),
    tap('e', 'took', { itemId: 'NOT-HEX' }),
    tap('f', 'took', { slot: '8am' }),
  ])
  assert.equal(p.marks.length, 0)
  assert.equal(p.dropped, 6)
  assert.deepEqual(p.ack, ['c', 'd', 'e', 'f'])
})

test('a missing tap time still marks; the mark has no time', () => {
  const p = planDrain([tap('a', 'took', { tapAt: undefined })])
  assert.equal(p.marks[0].at, null)
})

test('parseQueue reads a JSON array or JSON lines and skips junk', () => {
  assert.deepEqual(parseQueue('[{"id":"a"}]'), [{ id: 'a' }])
  assert.deepEqual(parseQueue('{"id":"a"}\nnot json\n\n{"id":"b"}\n'), [{ id: 'a' }, { id: 'b' }])
  assert.deepEqual(parseQueue(''), [])
  assert.deepEqual(parseQueue('[broken'), [])
})
