# Removing a helper's device from another of their devices

- **Goal:** when Ben removes one of his devices from any other, the removed
  device stops writing on every care log he helps with, and his other devices
  keep helping without a new invite.
- **Tier:** T3 (a new message on `pearcare/help/1`, a new way to change which
  device the owner treats as the approved helper).
- **Status:** Proposed, awaiting Tim's approval.
- **Background:** follows proposals/2026-12-04-helper-linked-device-writes.md
  (Part 2, PR #107). Ben's phone A joined Rose's care log by invite, his tablet
  B was admitted on A's voucher (`via: A`), Rose's phone is C.

## Today

`device:remove` (src/ownDevices.js:610-678) works on Ben's own profiles only:
it loops over `ownProfiles` (:622) and never reads `helping:` rows. Any own
device may run it (`requireOwnOwner`, :516-526), so B can remove A.

**B removes A.** C hears nothing:
- A keeps its member row and writer on Rose's base. It is still the approved
  helper, so it can still send `deviceOff` for B (helpWire.js:305-311) or
  `left`, which removes every device on the invite (moveWire.js:206-219).
- A cannot fix anything from its side: Ben's own base moved away from it, so
  `requireOwnOwner` throws (:522) and `device:remove` is refused there.
- B keeps its own writer. A's `helping:` row (signed by A) is copied into the
  new personal base, because personal rows are checked only by their own
  signature (deviceLink.js:91). B and any third device D still treat A as the
  maker (careProfiles.js:87-89).
- A can no longer write the personal base, so it can renew no voucher (a new
  device D never gets admitted) and write no new `helping:` row after a move.
  Only the maker follows a move (careMove.js:395-399), so at Rose's next move
  B and D lose the care log.
- If C ever removed A's row, B and D would close the base for good
  (ownDevices.js:216-224, `LINKED_GONE`), and C's `sweepVouched` would revoke
  them (helpers.js:503-526).

**Any device removes a vouched device** (A, B or D removes B). This works
when A is on: A's `vouch` sees B gone from the device rows and sends
`deviceOff` (helpers.js:427-445). Gap: `devices` is stripped when A follows a
move (careMove.js:415), so a device removed between the move and its rejoin
is not in A's row and gets no `deviceOff`.

**Also found:** `helperChecks` (helpWire.js:264-269) does not check that the
voucher signer has no `via`, so an admitted B can vouch for four more devices.

## The change

1. **Who signs.** When the maker of a `helping:` row has a removed `device:`
   row, each remaining own device checks the care base. The one that is an
   admitted helper with `via === maker` and the earliest `addedAt` (pubkey
   breaks a tie) becomes the new anchor and sends `anchorOff`. This fires
   whichever device did the removing, including a third one.
2. **C re-anchors on B**, in this order so a sweep in between sees a
   consistent state: B's member row loses `via` and gains `anchoredFrom: A`;
   every active member with `via: A` gets `via: B`; A's row is marked
   `removed` with `replacedBy: B`; A's writer is revoked; the invite row gets
   `anchor: B`, which `handleLeft` uses in place of `request.pubkey`. No move,
   as for `deviceOff`.
3. **B adopts the row.** Seeing `replacedBy === me` on A's member row, B
   writes `helping:{groupId}` signed by itself (A's fields, `devices` empty,
   `anchoredFrom: A`). From then on B vouches, follows moves and can leave.
4. **D waits.** `mountLinked` does not set `LINKED_GONE` when the maker's row
   names `replacedBy` an active own device, and it clears an old `LINKED_GONE`
   once the row's maker changes.
5. **No member left.** If no remaining device is an admitted helper, nothing
   can be signed. `help:mine` shows "Ask Rose to stop and invite you again",
   and `help:leave` on such a device just removes the row (no message).
6. **Smaller fixes:** A sends `deviceOff` for every active `via: A` member
   whose `device:` row is removed, not only those in `devices`. `helperChecks`
   refuses a signer that has `via`.

## Wire

```
{ t: 'anchorOff', off }
off = { type: 'helpAnchorOff', v: 1, groupId, inv, removed: <A>, by: <B>, ts, sig }   signed by B
{ t: 'anchorOffOk', ok }   signed by an owner device, as deviceOffOk
```

B keeps a local marker and resends as for `deviceOff` (on open, spaced, up to
30 days). C checks, else logs the reason and writes nothing:
1. Signature, `groupId` is this channel and C's current base, `ts` not more
   than 5 minutes ahead.
2. A: role helper, not removed, no `via`, `inv === off.inv`; invite approved.
3. B: role helper, not removed, `via === A`, same `inv`, has a `writerKey`.
4. A already removed with `replacedBy` set: answer ok, change nothing.

## Abuse cases

| Case | Result |
| --- | --- |
| Stolen A, Ben removes it from B | A loses its writer on every helped base; `deviceOff` and `left` from A then fail check 2. A keeps what it read and can read new rows until Rose next moves (as accepted for B in Part 2). |
| Stolen B removes A | B takes over as anchor and A stops writing. Today the thief on B already keeps writing, and Ben cannot remove B from A, so the thief gains no new writing power; Ben's real phone loses its writer. The fix for both is Rose removing Ben. Rose's Sharing list shows "Ben's phone replaced by his tablet" with the date. |
| Stolen A acts first (`deviceOff` for B, D or `left`) | Unchanged from Part 2: the anchor has that power today. |
| Both remove each other at once | C applies whichever arrives first; the other signer then fails check 2 or 3. |
| B tries to make Ben stop helping | Still refused: `left` from a `via` device is ignored (helpers.js:548-550), and `anchorOff` cannot name B itself. |
| Replayed `anchorOff` | Bound to one `inv` and to A being active: a replay after a new invite or after the re-anchor changes nothing. |
| Chained vouching | Closed by the `helperChecks` fix. |

## Compatibility

- **Older owner (C):** ignores `anchorOff`; B resends, nothing changes, as today.
- **Mixed owner devices:** the write order in step 2 keeps an older device's
  `sweepVouched` from revoking B or D, since neither has `via: A` by the time
  A's row is removed.
- **Older D:** sees A removed before B's new row and sets `LINKED_GONE`; once
  updated, step 4 clears it.
- **Older peers on the base:** `replacedBy`, `anchoredFrom` and a missing
  `via` pass `careDecision` (careWire.js:131-155); a helper still cannot
  change its own `via`.

## Rollback

`HELPER_REANCHOR` in src/helpWire.js. Off: no device sends `anchorOff`, owners
ignore it. Re-anchored rows stay valid: B is a plain helper, the others are
`via: B`. Reverting the code also works.

## RCA lines

Owner: `[pearcare] helpAnchor <reanchor|refuse:reason> g=<8> old=<8> new=<8>`.
Helper: `anchor <sent|adopted|lost> g=<8> old=<8>`. The member rows keep
`replacedBy` and `anchoredFrom`, so the base shows who replaced whom.

## Test plan

- **Unit** (`test/helpWire.test.js`): `decideAnchorOff` for every check and
  abuse row; anchor choice among several devices; `helperChecks` refuses a
  `via` signer; `careDecision` keeps the new fields.
- **Multi-peer** (extend `test/helperDevices.multiPeer.test.js`): A, B, D and
  C. B removes A: A's writes are refused, A's `deviceOff` and `left` fail, B
  marks a pill C sees, D stays open with `via: B`. B vouches for a new device
  E, which is admitted. Rose removes someone else: B follows the move and D
  rejoins. Rose removes Ben: all go. Also: D removes B with A on; both remove
  each other at once (one wins); no admitted device left shows the new state.
- **Device check:** the emulator as B, host engines on the real DHT as A and
  C, as for Part 2.

## Open questions for Tim

1. **Re-anchor on its own, or ask Rose?** Recommend on its own, with the quiet
   Sharing line. Asking Rose would leave a stolen A writing until she answers,
   and a thief on B already keeps writing today.
2. **Move Rose's care log when the anchor is removed?** Recommend no, as
   decided for `deviceOff`. Rose removing Ben cuts a stolen device off fully.
3. **Notify Rose when a device replaces another?** Recommend no, the quiet line
   only, as for Part 2's "2 devices".
4. **Ship the two smaller fixes here?** Recommend yes: both are a few lines
   and close holes the same tests cover.
