# Removing a helper's device from another of their devices

T3, proposal `proposals/2026-12-04-removing-a-helper-device-from-another.md`
(follows Part 2, `proposals/2026-12-04-helper-linked-device-writes.md`).
Shipped: when the helper's first device (A) is removed from the person's
devices on any other device, the remaining device admitted earliest on A's
voucher (B) sends `{ t: 'anchorOff' }` over `pearcare/help/1`. The owner checks
it (`decideAnchorOff`) and makes B the helper: B's member row loses `via`, the
other devices on A's voucher get `via: B`, A's row is removed with
`replacedBy: B` and A's writer revoked, and the invite row names `anchor: B`.
No move. B then writes the `helping:` row as its own and keeps the base open;
the other devices stay open and keep writing. With no admitted device left,
the others show "lost" and can forget the care log. The owner's Sharing list
shows a quiet line ("They removed a device on 4 Dec. Another of their devices
took over."), with no notification. The two smaller fixes are in: A sends a
`deviceOff` for any device on its voucher that the person removed, even when it
is not on A's row, and a device on a voucher can no longer vouch or send an
off. Rollback switch `HELPER_REANCHOR` in `src/helpWire.js`. Tests: unit tests
for the message and every abuse case in `test/helpWire.test.js`, and
`test/helperReanchor.multiPeer.test.js` (its main test fails on main).
`npm run verify` green three times, 206 tests. Checked on the Pixel_8a
emulator as the tablet, with two host engines on the real DHT and a local
seeder: B admitted, B removed A, the owner swapped within a second, B's Took it
reached the owner, A's next write was refused and the owner's list carried the
swap date (all five steps passed).
Sign-off: Tim, 2026-12-04, by merging PR #109.
