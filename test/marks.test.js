const test = require('node:test')
const assert = require('node:assert/strict')
const { marksOf, addMark, takeBack, markState, givenTwice } = require('../src/marks')

// Ann has two phones, Ben and Cas one each.
const PERSON = { ann1: 'ann', ann2: 'ann', ben: 'ben', cas: 'cas' }
const personOf = (d) => PERSON[d] || d
const HOUR = 3600000
const T = Date.UTC(2026, 11, 29, 8, 2)
const signed = (v, after = 0) => ({ ...v, updatedAt: T, after })

test('a second person is added to the first mark, one person counts once', () => {
  const ann = addMark(null, { by: 'ann1', at: T }, personOf)
  assert.deepEqual(ann, { status: 'done', at: T, by: 'ann1' })
  const both = addMark(ann, { by: 'ben', at: T + 18 * 60000 }, personOf)
  assert.deepEqual(both, { status: 'done', at: T, by: 'ben', origBy: 'ann1', also: [{ by: 'ben', at: T + 18 * 60000 }] })
  assert.deepEqual(marksOf(both).map((m) => m.by), ['ann1', 'ben'])
  assert.equal(addMark(both, { by: 'ann2', at: T + HOUR }, personOf), null, 'her other phone changes nothing')
  assert.equal(addMark(both, { by: 'ben', at: T + HOUR }, personOf), null)
  // A tap that waited on a closed phone can be the earlier one.
  const early = addMark(both, { by: 'cas', at: T - 60000 }, personOf)
  assert.deepEqual(marksOf(early).map((m) => m.by), ['cas', 'ann1', 'ben'])
  assert.equal(early.by, 'cas')
})

test('a done mark replaces a skip', () => {
  assert.deepEqual(addMark({ status: 'skipped', at: T, by: 'ben' }, { by: 'ann1', at: T + 1 }, personOf), { status: 'done', at: T + 1, by: 'ann1' })
})

test('Undo takes back one\'s own mark, or all when none is one\'s own', () => {
  const both = addMark(addMark(null, { by: 'ann1', at: T }, personOf), { by: 'ben', at: T + 60000 }, personOf)
  const annGone = takeBack(both, 'ann2', personOf)
  assert.deepEqual(marksOf(annGone), [{ by: 'ben', at: T + 60000 }])
  assert.equal(annGone.by, 'ann2', 'signed by the phone that undid it')
  assert.deepEqual(annGone.undone, [{ by: 'ann1', at: T }])
  const all = takeBack(both, 'cas', personOf)
  assert.equal(all.deleted, true)
  assert.equal(all.undone.length, 2)
  assert.deepEqual(takeBack({ status: 'skipped', at: T, by: 'ben' }, 'ann1', personOf), { deleted: true, by: 'ann1' })
  assert.deepEqual(takeBack(null, 'ann1', personOf), { deleted: true, by: 'ann1' })
})

test('a mark another phone replaced without knowing it is found and added back', () => {
  const mine = { by: 'ann1', at: T }
  const bens = signed({ status: 'done', at: T + 60000, by: 'ben' })
  assert.equal(markState(bens, mine, personOf), 'lost')
  const back = addMark(bens, mine, personOf)
  assert.deepEqual(marksOf(back).map((m) => m.by), ['ann1', 'ben'])
  assert.equal(markState(signed(back), mine, personOf), 'kept')
  assert.equal(markState(signed(back), { by: 'ben', at: T + 60000 }, personOf), 'kept', 'and Ben\'s phone has nothing to add')
  // Taken back on purpose, by either of them.
  assert.equal(markState(signed(takeBack(back, 'ben', personOf)), mine, personOf), 'kept')
  assert.equal(markState(signed(takeBack(back, 'ann2', personOf)), mine, personOf), 'gone')
  // Marked and undone by a phone that never saw this mark.
  assert.equal(markState(signed({ deleted: true, by: 'ben', undone: [{ by: 'ben', at: T + 5 }] }), mine, personOf), 'lost')
  assert.equal(markState(signed({ status: 'skipped', at: T + 5, by: 'ben' }), mine, personOf), 'lost')
  // An older version does not say: its Undo and Skip count, a plain mark does not hide this one.
  assert.equal(markState({ deleted: true, by: 'ben', updatedAt: T }, mine, personOf), 'gone')
  assert.equal(markState({ status: 'skipped', at: T, by: 'ben', updatedAt: T }, mine, personOf), 'gone')
  assert.equal(markState({ status: 'done', at: T + 5, by: 'ben', updatedAt: T }, mine, personOf), 'lost')
})

test('a mark noted as it happened stays one when it is added back', () => {
  const back = addMark(signed({ deleted: true, by: 'ben' }), { by: 'ann1', at: T, adhoc: true }, personOf)
  assert.equal(back.adhoc, true)
})

test('odd fields from another version do no harm', () => {
  const row = { status: 'done', at: 'x', by: 'ben', also: [null, 5, { by: 'ann1' }, { by: 'cas', at: T }], undone: 'no' }
  assert.deepEqual(marksOf(row), [{ by: 'ben', at: 0 }, { by: 'cas', at: T }])
  assert.equal(takeBack(row, 'cas', personOf).undone.length, 1)
})

const DAY = '20261229'
const pill = { itemId: 'aaaaaaaa', type: 'pill', name: 'Heart pill', schedule: { times: ['08:00', '20:00'] } }
const key = (slot, day = DAY, id = 'aaaaaaaa') => 'log:' + day + ':' + id + ':' + slot
const done = (by, at, more) => ({ status: 'done', by, at, ...more })

test('given twice: two marks on one dose, only for pills and two people', () => {
  const both = addMark(done('ann1', T), { by: 'ben', at: T + 60000 }, personOf)
  assert.deepEqual(Object.keys(givenTwice([pill], DAY, { [key('0800')]: both }, personOf)), [key('0800')])
  assert.deepEqual(givenTwice([{ ...pill, type: 'check' }], DAY, { [key('0800')]: both }, personOf), {})
  assert.deepEqual(givenTwice([pill], DAY, { [key('0800')]: done('ann1', T), [key('2000')]: done('ben', T + 12 * HOUR) }, personOf), {})
})

test('given twice: noted just now after somebody else gave the planned one', () => {
  const rows = { [key('0800')]: done('ann1', T), [key('0820')]: done('ben', T + 18 * 60000, { adhoc: true }) }
  assert.deepEqual(givenTwice([pill], DAY, rows, personOf)[key('0820')].map((m) => m.by), ['ann1', 'ben'])
  assert.deepEqual(givenTwice([pill], DAY, { ...rows, [key('0820')]: done('ann2', T, { adhoc: true }) }, personOf), {}, 'the same person')
  assert.deepEqual(givenTwice([pill], DAY, { [key('0800')]: done('ann1', T), [key('1200')]: done('ben', T + 4 * HOUR, { adhoc: true }) }, personOf), {}, 'hours later')
})

test('given twice: a repeat pill given by someone else before it was due again', () => {
  const para = { ...pill, schedule: { times: [], afterDone: { value: 6, unit: 'hours' } } }
  const rows = (min, by) => ({ [key('0802')]: done('ann1', T, { adhoc: true }), [key('0900')]: done(by, T + min * 60000, { adhoc: true }) })
  assert.deepEqual(givenTwice([para], DAY, rows(18, 'ben'), personOf)[key('0900')].map((m) => m.by), ['ann1', 'ben'])
  assert.deepEqual(givenTwice([para], DAY, rows(18, 'ann2'), personOf), {}, 'her own phones')
  assert.deepEqual(givenTwice([para], DAY, rows(5 * 60 + 20, 'ben'), personOf), {}, 'a little early')
  // Across midnight.
  const night = { [key('2350', '20261228')]: done('ann1', T, { adhoc: true }), [key('0010')]: done('ben', T + 20 * 60000, { adhoc: true }) }
  assert.deepEqual(Object.keys(givenTwice([para], DAY, night, personOf)), [key('0010')])
})
