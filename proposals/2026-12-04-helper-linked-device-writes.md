# A helper's other devices can mark things too

- **Goal:** when Ben helps Rose, his linked tablet can mark Rose's pills,
  without Rose approving each device and without Ben's phone being online.
- **Tier:** T3 (two new messages on `pearcare/help/1`, a signed voucher, a new
  way to admit a care base writer).
- **Status:** Approved 2026-12-04 by Tim.
- **Background:** Part 2 of proposals/2026-12-04-helping-follows-your-devices.md.
  Part 1 (merged, PR #105) opens the helped base on Ben's other devices, read
  only. Tim decided 2026-12-04: the owner admits a vouched device on its own,
  and removing one device revokes only its writer, with no move.

## Wire

Ben's phone is A (the device Rose approved), his tablet is B. Every
signature uses the signing device's identity key (`ctx.identity`, the key on
its `member:` row), as `helpRequest` and `helpLeft` do today.

**Voucher**, signed by A, kept on A's `helping:{groupId}` row as
`devices: { [B pubkey]: voucher }`:

```
{ type: 'helpVoucher', v: 1, groupId, inv, helper: <A pubkey>,
  device: <B pubkey>, writerKey: <B's writer key on this base>,
  ts, exp: ts + 30 days, sig }
```

A writes it when it sees B's `device:` row name a writer key for the base and
A is a current helper there. B adds that key to its `device:` row `writers`
map, as it already does for own bases. A signs again when `exp` is under 15
days away and B is still not admitted.

**Request**, B to an owner device, on the help channel for that base:

```
{ t: 'device', req, voucher }
req = { type: 'helpDevice', v: 1, groupId, inv, pubkey: <B>, writerKey, ts, sig }
```

It is signed by B and sent like `req`: on open and every 10 s while it gets
no final answer, then every 10 minutes after 30 tries. The answer is the
existing signed `{ t: 'ans', ans }` with state `approved`, `gone`, `used` or
the new `full`.

**Device off**, A to an owner device, when Ben removes B from his devices:

```
{ t: 'deviceOff', off }
off = { type: 'helpDeviceOff', v: 1, groupId, inv, helper: <A>, device: <B>, ts, sig }
```

A also drops B's voucher from its row. Like `left`, A keeps a local marker
and resends until an owner device answers with a signed
`{ t: 'deviceOffOk', ok }`, or 30 days pass.

## What the owner checks

For `device`, all must hold, else the answer and the reason are logged and
nothing is written:

1. Both signatures verify. `voucher.device === req.pubkey` and the writer
   keys match. Both name this channel's `groupId` and the same `inv`.
2. `groupId` is the owner's current care base (not one it moved away from).
3. `now < exp` and `ts` is not more than 5 minutes ahead.
4. `voucher.helper` has a `member:` row with role helper and
   `inv === voucher.inv` that is not removed. The `helper:` invite row is
   `approved`.
5. B is not the helper itself and not an owner member.
6. B's `member:` row: none, so admit; removed, so answer `gone` and never
   admit again; present with the same writer key, so answer `approved`;
   present with another key, so answer `used`.
7. Fewer than 4 active members with `via === voucher.helper` (A plus 4
   devices), else `full`.

**Admitting** writes `member:{B}` = `{ pubkey: B, role: 'helper', addedBy:
<owner device>, addedAt, writerKey, inv, displayName: <A's>, via: <A> }`, then
the owner-signed addWriter with `role: 'helper'` (B writes and never indexes).
No prompt. Rose's Sharing list shows Ben once, as "Ben, 2 devices". Every
device's member row is listed under him. No notification.

For `deviceOff`, checks 1 to 4 apply to `off`. If B's member row has
`via === off.helper`, it is marked removed and its writer revoked. There is
no move: B keeps what it already read.

## Removal and moves

- **Rose removes Ben, or Ben leaves:** `help:remove` and `handleLeft` remove
  every helper member with that `inv` (A and its devices), revoke every
  writer and move with all of them left out. None gets a sealed box.
- **A move that keeps Ben:** `writeMembers` already carries every helper
  member over with role and `inv`; it also carries `via`. B gets its own
  sealed box and rejoins on the new base. Part 1 lets only the joining
  device send `rejoin`; from now on a device with its own member row sends
  `rejoin` for itself too.
- **A lost or stolen B:** its writes stop when an owner device handles
  `deviceOff`. It keeps everything it already read, and it can read new rows
  until Rose next moves to a fresh care base. Accepted, as decided. Rose
  removing Ben cuts it off fully.

## Abuse cases

| Case | Result |
| --- | --- |
| Forged voucher | Signature or signer check fails (1, 4). |
| Replayed voucher | Bound to one device, key, base and invite: it can only re-admit that same device, and not after removal (6) or after `exp` (3). |
| Voucher for a device later removed | Its member row is removed, so `gone` (6). A also drops the voucher. |
| Removed helper's device rejoining | Helper row removed (4), and the move put Rose on a new `groupId` (2). |
| Voucher sent to another group | `groupId` must match the channel and the current base (1, 2). |
| Helper vouching for many devices | Cap of 4 (7). A helper can already write anything a vouched device can, so the cap limits noise, not power. |

## Compat

- **Older owner build:** skips unknown `t` (today's `onMessage`), so B gets
  no answer and stays read only, as in Part 1, resending every 10 minutes.
- **Mixed owner builds:** an older owner device removing Ben removes only A
  and would carry B over in a move. B stays a writer until a new owner device
  sees it. Rose's other devices then remove members with `inv` matching a
  removed helper on their next sweep, which closes the gap once one of them
  is updated.
- **Older helper build (A):** writes no vouchers; B stays read only.
- **Older B:** ignores the `devices` field on the row.
- **Older peers on the base:** `member:` rules check named fields only, so
  the extra `via` is kept (unit test below).

## Rollback

`HELPER_DEVICES` in `src/helpWire.js`. Off: owners ignore `device`, helpers
write no vouchers, B does not ask. `deviceOff` and removal by `inv` stay on.
Devices already admitted stay members. To take them away, an owner-side
sweep marks every member with `via` removed and revokes it (no move).
Reverting the code also works: their member rows stay valid helper rows.

## RCA readiness

One line per decision, no keys beyond 8-character prefixes:
`[pearcare] helpDevice <admit|refuse:reason|off|off-refuse:reason> g=<8> helper=<8> device=<8>`
on the owner, `voucher <signed|dropped>` on A, `device <sent|answer:state>`
on B. The member row keeps `via`, `addedBy` and `addedAt`, so the base itself
shows who admitted which device and when.

## Verify

- **Unit** (`test/helpWire.test.js`): sign and check a voucher, request and
  off; each abuse case above returns its answer; the cap; an expired voucher;
  `careDecision` keeps `via` on a member row.
- **Multi-peer** (new test, the Part 1 setup): A vouches; B is admitted with
  no owner action; B marks Took it and C sees it; A removes B, B's later
  writes are refused and C's list shows one device; then C removes A and
  neither A nor B can write or follow the move. Also: an older-owner
  simulation (flag off on C) leaves B read only.
- **Device check:** the emulator as B, host engines on the real DHT as A and
  C, as for Part 1.

## Decided (Tim, 2026-12-04)

1. The cap is 4 extra devices per helper.
2. The person helped is told by a quiet line on their Sharing list ("2
   devices"), with no notification.
3. Rollback keeps devices already admitted. The sweep that removes them runs
   only if a real problem shows up.
