# A helper who leaves tells the owner

- **Goal:** when a helper taps Leave on their own phone, the owner's list stops
  showing them as helping, without the owner doing anything.
- **Tier:** T2 (two new messages on the existing `pearcare/help/1` channel; no
  care base or personal base row changes).
- **Status:** draft, 2026-11-30. Approval = Tim merges this file.

## Today

`help:leave` marks the helper's own `helping:` row removed and drops the care
base at once. Nothing reaches the owner, whose list shows "Helping" until they
tap Stop helping. The helper's phone still holds the care base key.

## Proposal

1. **Helper, on Leave:** sends `{ t: 'left', left }` on the help channel, where
   `left` is `{ groupId, pubkey, at }` signed by the helper's identity (as
   requests and rejoins are). The base is no longer shown or announced, but it
   stays joined as a client, and the message is sent again on every connection,
   until the owner answers `{ t: 'leftOk', groupId }` or 30 days pass. Then the
   base is dropped as today.
2. **Owner, on a valid `left`** from a current helper of their care base:
   answers `leftOk`, then runs the same path as Stop helping (revoke the writer,
   mark the member row removed, move to a fresh care base so the helper's copy
   gets nothing new). The invite row ends as `left` so the list can say
   "Ben stopped helping" until dismissed.
3. A `left` from anyone who is not a current helper, or with a bad signature, is
   ignored. A repeat after the move is answered `leftOk` and nothing else.

## Compat

An older owner build ignores the unknown message type (the channel handler
skips unknown `t`), so the helper keeps resending until 30 days and then drops
the base, as today but later. An older helper build never sends `left`;
nothing changes for it.

## Verify

Two-peer test: helper leaves while the owner is online (owner's list updates,
the care base moves, the helper drops its base after `leftOk`); helper leaves
while the owner is offline, owner comes back later (same result). Device check
on the TCL and the emulator.

## Rollback

Revert both sides. Bases already moved keep working (the move is the existing
helper-removal path).

## Open questions

1. Should the owner's phone move to a fresh care log by itself (as above), or
   only show "Ben stopped helping" and leave Stop helping to the owner?
