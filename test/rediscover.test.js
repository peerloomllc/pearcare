const test = require('node:test')
const assert = require('node:assert/strict')
const { rediscover } = require('../src/rediscover')

test('rediscover joins every mounted base again with its announce mode', async () => {
  const joined = []
  const rows = [
    { groupId: 'a', groupKey: 'a'.repeat(64), announce: true },
    { groupId: 'b', groupKey: 'b'.repeat(64), announce: false },
    { groupId: 'c', groupKey: 'c'.repeat(64) }, // not mounted: skipped
  ]
  const ctx = {
    swarm: { join: (topic, opts) => { joined.push(opts); return {} } },
    bases: new Map([['a', {}], ['b', {}]]),
    localDb: { createReadStream: async function * () { for (const value of rows) yield { value } } },
  }
  assert.deepEqual(await rediscover(ctx), { topics: 2 })
  assert.deepEqual(joined, [{ server: true, client: true }, { server: false, client: true }])
})
