# Adopting the PeerLoom blind relay

- **Goal:** when two devices cannot connect directly (a carrier or
  home-network setup that blocks the hole punch), PearCare connects them
  through the suite's blind relay, as PearList and PearPetal already do. This
  covers phone to phone (owner, helper, viewer, own devices) and phone to a
  PeerLoom Seeder.
- **Tier:** T2. No wire, pairing or data change; only how a connection is
  made, and only after the direct attempt fails. The relay node, its design and
  its privacy posture were approved and shipped by PearTune
  (`../peartune/proposals/2026-07-23-blind-relay.md`) and adopted by PearList
  (`../pearlist/proposals/2026-07-23-blind-relay-adoption.md`) and PearPetal.
- **Status:** draft, waiting for Tim.

## Why now

On 2026-11-30 the TCL could not pair with Tim's Start9 PeerLoom Seeder: the
pairing tried for its whole 5-minute window and never connected ("Could not
reach the seeder" from core's seeder client), while Tim's Pixel uses the same
seeder through PearList and PearCal, whose swarms fall back to the relay.
PearCare's swarm is core's default with no relay, so a pair of devices that
cannot punch has no path at all. Helpers and family away from home wifi are
the same case.

## Today

- `src/bare.js` creates the engine with core's default swarm.
- `src/seeders.js` uses the swarm's DHT as it is (`dhtOf` default).

## Proposal

1. **Port `src/relay.js` from PearList** (the shared relay key, the
   direct-first policy, `relayingDht`, the device-local switch). Unchanged
   apart from names and comments.
2. **Swarm:** `createSwarm` builds Hyperswarm with
   `relayThrough: relay.swarmRelayThrough` and wraps its DHT with
   `relay.relayingDht`, exactly as PearList's `src/bare.js`. Direct is always
   tried first; the relay is used only after the punch fails.
3. **Seeder:** `src/seeders.js` passes `dhtOf` = `relayingDht`, as
   PearPetal's, so seeder pairing and backup get the same fallback.
4. **Switch:** "Connect anywhere", device-local (localDb, never synced), on
   by default, with PearList's plain explanation: the relay cannot read
   anything and keeps nothing; it sees that two devices are talking and how
   much data passed. Off means direct connections only.
5. **Settings:** the "Seeder" section becomes **Connection**, holding
   "Connect anywhere" and the seeder, the same grouping as PearList.
6. **Methods:** `relay:get`, `relay:set`, `relay:stats` (as PearList).
7. **Privacy page:** add one plain line about the relay when PearCare's
   privacy page is written (none exists yet).

## Compat

Nothing on the wire changes. A relayed connection is the same encrypted
stream; older builds connect to it like any other. Older builds without the
relay simply cannot reach a device that needs it, as today.

## Verify

- Unit: relay policy (copied tests from PearList, `relay.test.js`), switch
  saved device-local, `relay:get|set`.
- Existing two- and three-phone tests stay green (direct on the testnet).
- Device: the TCL pairs with the Start9 seeder; `relay:stats` shows whether
  the relay carried it.

## Rollback

Turn the switch off by default, or set the relay key to null in
`src/relay.js` to build an app that never relays.

## Open questions

1. **Default:** "Connect anywhere" on by default (as PearList), or off until
   the person turns it on? Recommend on: without it, people on such networks
   see nothing sync and do not know why.
