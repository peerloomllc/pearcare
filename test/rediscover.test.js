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

function rowsCtx (swarm, rows) {
  return {
    swarm,
    bases: new Map(rows.map((r) => [r.groupId, {}])),
    localDb: { createReadStream: async function * () { for (const value of rows) yield { value } } },
  }
}

test('rediscover many times keeps one swarm session per topic', async () => {
  const Hyperswarm = require('hyperswarm')
  const { topicForKey } = require('@peerloom/core/swarm')
  // No bootstrap nodes: joins and refreshes stay local, nothing goes online.
  const swarm = new Hyperswarm({ bootstrap: [] })
  try {
    const rows = [
      { groupId: 'a', groupKey: 'a'.repeat(64), announce: true },
      { groupId: 'b', groupKey: 'b'.repeat(64), announce: false },
    ]
    const ctx = rowsCtx(swarm, rows)
    for (let i = 0; i < 20; i++) await rediscover(ctx)
    assert.equal(swarm.status(topicForKey(rows[0].groupKey))._sessions.length, 1)
    assert.equal(swarm.status(topicForKey(rows[1].groupKey))._sessions.length, 1)
  } finally {
    await swarm.destroy()
  }
})

test('rediscover joins again only to start announcing on a client-only topic', async () => {
  let joins = 0
  let refreshes = 0
  const discovery = { _serverSessions: 0, refresh: async () => { refreshes++ } }
  const swarm = {
    status: () => discovery,
    join: (topic, opts) => { joins++; if (opts.server) discovery._serverSessions++; return {} },
  }
  const ctx = rowsCtx(swarm, [{ groupId: 'a', groupKey: 'a'.repeat(64), announce: true }])
  for (let i = 0; i < 5; i++) await rediscover(ctx)
  assert.equal(joins, 1)
  assert.equal(refreshes, 4)
})
