const test = require('node:test')
const assert = require('node:assert/strict')
const { decideDid, adhocEntries } = require('../src/didIt')

const walk = { itemId: 'aaaaaaaa', type: 'check', name: 'Walk', schedule: { times: ['08:00', '16:00'] }, active: true }
const feed = { itemId: 'bbbbbbbb', type: 'check', name: 'Feed', schedule: { times: [] }, active: true }
const D = '20261201'

test('Did it near an open set time marks that time', () => {
  assert.deepEqual(decideDid({ item: walk, date: D, time: '15:40' }), { slot: '1600', adhoc: false })
  assert.deepEqual(decideDid({ item: walk, date: D, time: '16:59' }), { slot: '1600', adhoc: false })
  assert.deepEqual(decideDid({ item: walk, date: D, time: '08:30' }), { slot: '0800', adhoc: false })
})

test('Did it far from a set time, or after it was answered, is its own entry', () => {
  assert.deepEqual(decideDid({ item: walk, date: D, time: '12:05' }), { slot: '1205', adhoc: true })
  const logs = { ['log:' + D + ':aaaaaaaa:1600']: { status: 'done', at: 1 } }
  assert.deepEqual(decideDid({ item: walk, date: D, time: '15:40', logs }), { slot: '1540', adhoc: true })
  // An undone time is open again.
  const undone = { ['log:' + D + ':aaaaaaaa:1600']: { deleted: true } }
  assert.deepEqual(decideDid({ item: walk, date: D, time: '15:40', logs: undone }), { slot: '1600', adhoc: false })
})

test('a task with no set times is always noted as it happens', () => {
  assert.deepEqual(decideDid({ item: feed, date: D, time: '07:15' }), { slot: '0715', adhoc: true })
})

test('the day lists noted entries but not scheduled ones', () => {
  const logs = {
    ['log:' + D + ':aaaaaaaa:0800']: { status: 'done', at: 1 },
    ['log:' + D + ':aaaaaaaa:1205']: { status: 'done', at: 2, adhoc: true },
    ['log:' + D + ':bbbbbbbb:0715']: { status: 'done', at: 3, adhoc: true },
    ['log:' + D + ':bbbbbbbb:0930']: { deleted: true },
    // An answer left at a time the schedule no longer has.
    ['log:' + D + ':aaaaaaaa:2000']: { status: 'skipped', at: 4 },
  }
  const out = adhocEntries([walk, feed], D, logs)
  assert.deepEqual(out.map((o) => [o.name, o.time, o.adhoc]).sort(), [['Feed', '07:15', true], ['Walk', '12:05', true]])
})
