// Find the other phones again, now.
//
// Hyperswarm only looks a topic up again on its own slow refresh (minutes), so
// when the other phone restarted (new swarm key, old announcement stale) the
// two can sit apart for up to ten minutes: seen on Tim's Pixel 2026-11-29
// ("Waiting for their phone") and reproduced TCL + emulator (8 min after both
// apps restarted). Joining a topic that is already joined makes hyperswarm
// refresh it: announce again where this phone announces, and look up again.
// The shell calls this on start, whenever the app comes to the front and every
// 45 s while it stays there. PearCircle nudges its swarm on foreground for the
// same reason (proposal 2026-06-01 there).

const { topicForKey } = require('@peerloom/core/swarm')

async function rediscover (ctx) {
  if (!ctx || !ctx.swarm || !ctx.localDb) return { topics: 0 }
  let n = 0
  for await (const { value } of ctx.localDb.createReadStream({ gt: 'groups:joined:', lt: 'groups:joined:~' })) {
    if (!value || typeof value.groupKey !== 'string' || !ctx.bases?.get?.(value.groupId)) continue
    try {
      ctx.swarm.join(topicForKey(value.groupKey), { server: value.announce !== false, client: true })
      n++
    } catch {}
  }
  return { topics: n }
}

module.exports = { rediscover }
