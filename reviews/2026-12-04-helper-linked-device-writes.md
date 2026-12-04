# A helper's other devices can mark things too

T3, proposal `proposals/2026-12-04-helper-linked-device-writes.md` (Part 2 of
`proposals/2026-12-04-helping-follows-your-devices.md`). Shipped: the device
that joined as a helper signs a voucher for each other own device on its
`helping:` row; that device sends it to an owner device over `pearcare/help/1`
(`{ t: 'device' }`), which checks it and admits the device as a helper with the
same invite and `via` on its member row, no prompt, at most 4 per helper.
Removing a device from the helper's devices sends `{ t: 'deviceOff' }` and
revokes only that writer, with no move; removing the helper, or the helper
leaving, removes every device on that invite. A device carried over by a move
rejoins for itself. The owner's Sharing list shows "Helping, 2 devices".
Rollback switch `HELPER_DEVICES` in `src/helpWire.js`. Tests: unit tests for
the voucher, request, off and every abuse case, and
`test/helperDevices.multiPeer.test.js` (fails on main). Checked on the Pixel_8a emulator
as the tablet with two engines and a seeder (all four steps passed).
Sign-off: Tim, 2026-12-04, by merging PR #107.
