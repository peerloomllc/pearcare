# A removed own device stops reading new entries

- **Goal:** after "Remove this device", the removed phone gets nothing new: no
  new care log entries and no new personal rows.
- **Tier:** T3 (key management and removal semantics, in PearCare and in
  `@peerloom/device-link`).
- **Status:** draft, 2026-11-29. Approval = Tim merges this file.

## Today

PR #29 removes an own device by revoking its writer on the care base, the view
bases and the personal base. Its writes stop everywhere. But it still holds:

| What | Key it keeps | What it can still read |
| --- | --- | --- |
| Care base | care base key | every new entry, as long as PearCare runs on it |
| Personal base | personal base key | every new personal row, including a new `profile:` row that names a new care base |
| View bases | each share's key | the projection sent to family (scope of each share) |

device-link moves the personal base to a fresh one only when removal leaves a
single device. With two or more left, the removed phone keeps reading the
personal base, so moving the care base alone would not help: the new care keys
land in a `profile:` row the removed phone can read.

## Proposal

Two steps, in this order, each one already proven for a neighbouring case.

### 1. device-link: move the personal base on every removal (T3)

Generalize the `personalMove` path (`src/move.js`, built for PearPetal's move to
an encrypted base) so `removeDevice(writerKey, { move: true })`:

1. revokes the writer as today;
2. founds a fresh encrypted personal base and appends `personalMove` to the old
   one, with the new bootstrap and key sealed to each remaining writer's
   `sealKey`. The removed device gets no entry and cannot open the others;
3. copies every app record across (`listRecords`, as the encryption move does);
4. the other devices follow through their sealed entry, exactly as now.

Changes needed in device-link: allow a move from a base that is already
encrypted (today `moveCheck` returns early once `personalEncKeyHex` is set),
allow more than one move over a base's life (each move leaves its old base as
`legacyBase`; only the newest is followed), and make the one-device-left
rotation use the same path so there is one way to do it.

### 2. PearCare: move the care base once the personal base has moved

When the personal move is done, PearCare runs the existing `careMove`
(PR #27, helper removal) with the removed device's member row marked removed:
whole history copied, helpers who stay follow through sealed `moved` rows,
viewers keep their view bases (refreshed from the new care base). The new keys
go only into the `profile:` row on the new personal base, which the removed
device cannot read. Own devices that stay follow through that row, as today.

### View bases: not in this change

The removed phone keeps each share's key and can keep reading what family
sees. Closing that needs every share re-made and every viewer re-invited, a
cost the person should choose. Proposed: the removal sheet says "Family's shares
are not changed; stop and re-make a share in Sharing to close it to that phone."
Revisit if a lost phone turns out to be the common case.

## Compat

- An own device on an older build never follows a `personalMove` it does not
  understand for an encrypted base, and stays on the old base. It keeps working
  there but stops syncing with the others. All own devices are the same
  person's; the release notes say to update all of them. device-link already
  waits for every roster device to advertise a capability before an encryption
  move (`encBase1`); the removal move would check a new cap (`moveOnRemove1`) on
  the devices that stay, and fall back to today's behaviour (writer revoke only)
  with a note in the UI if one of them lacks it.
- Viewers and helpers are unaffected beyond what helper removal already does.
- Old bases stay on disk until the next cleanup, as after a helper removal.

## Verify

- device-link integration test: three devices, remove C; A and B end on a new
  base, C's view of the old base gets no `personalMove` entry it can open, and a
  record written on A after the move never reaches C.
- PearCare multi-peer test: owner A, own device B, removed device C, helper H,
  viewer V. After removal A, B and H write on the new care base, V's day still
  updates, C's care base and personal base see nothing new.
- Device check: TCL owner, emulator as the removed device. Two emulators do not
  pair, so the three-device case is covered by the multi-peer test.
- Re-run `records-survive-fast-forward.integration.js` in device-link.

## Rollback

`{ move: true }` is opt-in per call. Reverting the PearCare change returns to
writer-revoke-only removal; bases already moved keep working, since following a
move is unchanged code.

## Open questions

1. View bases: leave them as above, or re-make shares automatically (viewers
   would need a new invite)?
2. Should removal wait for the moves before the sheet closes ("Making a fresh
   private copy...", as Stop helping does), or run in the background?
3. A device that is offline during the removal follows the sealed entry later.
   Keep the old personal base around for 30 days, as the care move does for
   helpers?
