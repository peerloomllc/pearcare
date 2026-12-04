# People you help or follow reach your other devices

- **Goal:** when Ben helps Rose or follows a shared day on his phone, his
  linked tablet opens Rose's care log and the shared day too, from the seeder
  alone if his phone is off. Stopping on one device stops on all of them.
- **Tier:** T3. Part 1 (opening the bases) is T2 on its own: existing rows,
  existing join paths. Part 2 (the tablet marking Rose's pills) needs a new
  admission step on the `pearcare/help/1` channel, so the proposal is T3.
- **Status:** Part 1 approved 2026-12-04 by Tim. Part 2 decided, not yet
  approved to build; T3, needs its own review.

## Today

Own profiles reach linked devices: the `profile:` and `view:` rows are in
device-link's personal base (seeded through `extraBases` in `src/seeders.js`),
and `mount`/`mountOne` in `src/ownDevices.js` join those care and view bases.

`help:join` (`src/helpers.js`) and `follow:join` (`src/follow.js`) join the
base only on the device that did it, then write a `helping:` or `follow:`
personal row. Those rows carry everything `joinGroup` needs (group key,
bootstrap key, encryption key), but nothing on another device reads them:
`mount` reads only `profile:` and `view:`, the mirror hook kicks only on
`device`, `profile` and `view`, and `collectGroups` sends only own bases. The
tablet lists nothing and opens nothing, even with both devices online.

Each linked device has its own identity key. Rose's care base admits writers
by member row (`member:{pubkey}` with `writerKey` and `inv`), and only an
owner device of Rose's may write one (`src/admission.js`). Ben's tablet is
not on that row, so the row's keys let it read Rose's log but not write.

## Proposal

**Part 1, open the bases (T2).** Approved 2026-12-04 by Tim.

1. `mount` also walks `helping:` and `follow:` rows. An active row whose base
   is not open is joined with the keys on the row. The device records each
   such mount under `local:linkedMount:{groupId}`.
2. A row marked `removed` closes its base (`destroyGroup`, drop
   `groups:joined:`). So does any `local:linkedMount:` base that no active
   row names any more (the helped profile moved, or an old row arrived
   first), except a `movedFrom` base until the move is finished, as
   `dropStale` does for own profiles.
3. The mirror hook also kicks on `helping` and `follow`.
4. Only the device that made a `helping:` row (`row.pubkey` is its own) sends
   `req`, `rejoin` or `left` for it and writes its `answer`. Without this the
   tablet would ask with Ben's spent invite, get `used` and write that
   answer over Ben's row in the personal base.
5. On the tablet `helpingInfo` reads the member row of the device that
   joined. As built: Settings > People I help says "You help Rose from your
   other device", with no Remind me too and no Stop helping. Rose is not a
   profile the tablet can open until Part 2, so there is no Took it to fail.
6. A followed share needs nothing new to write. Rose's device admits any
   device that says hello on a view base (the link is the consent), and the
   tablet writes its own `member:` row with the same display name.

7. Found while building: a device that just opened a base cannot know its
   seeders, which are named inside that base. The device that joined copies
   them onto its `helping:` or `follow:` row (`seeders`, an extra field older
   builds keep), and the others fetch from those until the base has its own.

**Part 2, let the tablet help (T3).** Decided, not yet approved to build;
T3, needs its own review.

8. The tablet adds the helped base to the writers in its `device:` row.
   Ben's phone, while it is a current helper there, signs a voucher
   `{ type: 'helpDevice', groupId, inv, pubkey, writerKey, ts, v: 1, sig }`
   and puts it on the `helping:` row as `devices: { [pubkey]: voucher }`.
9. The tablet sends `{ t: 'device', req, voucher }` on the help channel, with
   `req` signed by the tablet for the same `groupId` and `writerKey`. Ben's
   phone does not need to be online for this.
10. An owner device admits it if both signatures are good, the voucher signer
   is a current helper whose member row has that `inv`, and the invite is
   still `approved`: a member row for the tablet (role helper, the same
   `inv`, `via` = Ben's pubkey) and an addWriter with role helper. A voucher
   for any other `inv` is answered `gone`.

**What Rose sees.** Ben stays one entry on her Sharing list, "Ben (2
devices)". Her phone tells her "Ben added a device". A share shows one viewer
as today.

**Leaving and removal.**

- Ben taps Leave or Stop following on any device: the row is marked removed
  and every device closes the base on its next mount. The device that tapped
  sends `left` as today. A tablet that is a member also sends its own `left`,
  so the leave finishes if Ben's phone is lost.
- Rose's `handleLeft` and Stop helping remove every member row with that
  `inv`, revoke every writer and move with all of them left out. No device of
  Ben's gets a sealed box, so none follows the move.
- Ben removes the tablet from his devices: his phone drops its voucher and
  sends `{ t: 'deviceOff', ... }`, signed by a current helper. Rose's device
  revokes that one writer.
- Nothing comes back: removed rows are tombstones (LWW, newer wins), a
  removed member row is never re-admitted for the same `inv`, and coming back
  always takes a new invite (proposals/2026-11-30-left-message-replay.md).

## Compat

An older own device ignores the new rows' meaning and stays as today. An
older owner build skips the unknown `device` message, so the tablet reads
only. An older helper phone never writes vouchers.

## Verify

Three engines over a local DHT testnet with the real seeder (setup from
`test/seeder.test.js`, linking from `test/ownDevices.multiPeer.test.js`;
`seeder.test.js` alone does not link devices). Rose (C) uses the seeder too,
so her bases are there when she is offline.

1. Link A and B, take B offline. A adds a profile, does `help:join` (C
   approves) and `follow:join`, then A and C go offline. B comes up with only
   the seeder: all three bases open and B reads them.
2. All online: B is admitted on C's care base and marks a pill C sees.
3. Leave on A: B closes the base, C moves, B and A hold no new keys.
4. C stops helping: A and B both stop, neither follows the move.
5. Removing B on A: C revokes B's writer, A keeps helping.
6. A stale active `helping:` row arriving after the removal does not reopen
   the base.

Device check: the emulator as Rose, the TCL and a second emulator as Ben's
two devices.

## Rollback

Revert. Vouchers and the tablet's member rows stay on the bases and do
nothing.

## Decided (Tim, 2026-12-04)

1. Part 1 ships alone first. Part 2 waits for its own review.
2. Part 2: the owner's phone lets a vouched helper device in on its own,
   without asking.
3. Part 2: when a helper removes one of their devices, only that device's
   writer is revoked. No move to a fresh care log.
