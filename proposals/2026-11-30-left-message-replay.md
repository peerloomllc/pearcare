# A helper's "left" message cannot be replayed

- **Goal:** a signed "left" message only removes the helper for the time they
  were admitted when they sent it. Nobody can keep it and use it later to
  remove them after they come back.
- **Tier:** T3 (security, a message on the `pearcare/help/1` channel; no care
  base or personal base row changes).
- **Status:** approved by Tim 2026-11-30 (PR #92), all three parts.

## Today

`help:leave` makes the helper's phone send
`left = { type: 'helpLeft', groupId, pubkey, ts, v: 1, sig }` on every help
channel it opens for that care base, until an owner device answers
`{ t: 'leftOk', groupId }` (proposals/2026-11-30-helper-leaves.md). The owner
accepts any `left` whose signature is good, whose `groupId` is the current care
base and whose `pubkey` is a current helper (`src/helpWire.js` `validLeft`,
`src/helpers.js` `handleLeft`).

Problems:

1. **Replay.** `left` names no invite and has no time bound. The helper sends
   it to every peer on the care base, other helpers included, so another
   helper can keep a copy. If the leaver is admitted to the same care base
   again before an owner device handled the first `left`, the kept copy still
   matches them and removes them.
   Once an owner handles a `left`, the profile moves to a fresh care base, so
   the old `groupId` no longer matches. That keeps the window narrow.
2. **Rejoining.** `help:join` does not look at the local `local:helpLeaving:`
   marker. Today that is what keeps the window shut: the helper's own phone
   keeps sending `left` and the leave finishes anyway. Clearing the marker on
   join (the first draft of part 2) would open it, because the owner never
   sees a new admission and the old `left` still matches.
3. **`leftOk` is not signed.** Any peer on the channel, another helper for
   example, can send `leftOk` and make the leaver's phone drop its copy and
   stop telling the owner. The owner then keeps listing them as helping until
   Stop helping.

## Proposal

1. **Bind the invite.** `left` gains `inv`, the invite the helper was admitted
   through (already on their `helping:` row; a helper who stayed through a move
   keeps it). Shape: `{ type: 'helpLeft', groupId, inv, pubkey, ts, v: 1, sig }`.
   The owner acts only if `inv` is the invite on that helper's approved
   `helper:` row. Coming back always takes a new invite, so an old `left` never
   matches the new admission.
2. **A new link waits for the leave.** `help:join` for a care base this phone
   is still leaving is refused with "PearCare is still telling Rose you left.
   Once that is done, ask Rose for a new link." The leave always finishes, the
   owner moves to a fresh care base, and an old `left` names a care base that
   is no longer used.
3. **Sign `leftOk`.** An owner device answers
   `{ t: 'leftOk', ok: { type: 'helpLeftOk', groupId, inv, pubkey, ts, v: 1, sig } }`,
   signed by the owner device. The helper drops its copy only if the signature
   is good, `inv` is its own and `pubkey` has an owner member row on the care
   base it still holds.

## Compat

Nothing is released yet: every phone with PearCare is a test phone and gets
the same build, so there is no shim. A `left` without `inv` and an unsigned
`leftOk` are ignored from this build on.

## Verify

- Unit tests (`test/helpWire.test.js`): `validLeft` refuses a missing or
  wrong `inv`; `validLeftOk` refuses a bad signature, another `inv` and a
  non-owner signer.
- Two-peer test (`test/helperLeaves.twoPeer.test.js`): a new link while the
  leave is pending is refused, the leave finishes, and a kept copy of the old
  `left` sent afterwards changes nothing;
  an unsigned `leftOk` does not make the leaver drop its copy; the existing
  leave tests still pass.
- Device check: emulator as owner, the TCL as helper. Leave, the owner shows
  them as left, join again with a new link, helping.

## Rollback

Revert. Nothing stored changes shape, so phones on either build keep working
with each other except for the leave message itself.

## Decided (Tim, 2026-11-30)

- Part 3 (signed `leftOk`) is built with parts 1 and 2.
- Part 2 changed while building: a new link waits for the leave, instead of
  clearing it (clearing it would have opened the window).
