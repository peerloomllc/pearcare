# Repeat X timeframe from last completed

T3, proposal `proposals/2026-12-12-repeat-after-done.md` (approved PR #121,
GitHub #117). Shipped: optional `schedule.afterDone` (`{ value, unit, firstAt? }`)
with `times: []` so older peers accept every row unchanged; units `minutes`,
`hours`, `days` and `weeks` validated in `src/careWire.js`. Completions write
standard `log:{yyyymmdd}:{itemId}:{hhmm}` rows with `adhoc: true` and `at`, so
`dueAt` (`lastDoneAt + intervalMs` or `firstAt`) is derived purely from
replicated rows. Open repeating items sit at the top of Today, reserve room in
`planWindow` beyond iOS's 3-day window and project into viewer `day:` and
`tasks:` rows without schema changes. Native closed-app Done taps on Android
(`CareTaps`) and iOS (`CareTapsDelegate`) schedule the next reminder directly
via `afterDoneMs`, and Android `CareZone` keeps elapsed reminders at their fixed
instant across time zone changes. Verified: `npm run verify` (215/215 tests,
bare, bare:ios and UI bundles), `tsc --noEmit`, Pixel_9a Android emulator
(add repeating task with first due time, mark done early, verify calculated due
time and rescheduled alarm, Undo restoring prior due time) and PearCare-iOS27
iPhone Simulator (add pill with separate number and unit picker, mark took,
verify calculated due time).
Sign-off: Tim, 2026-12-12, proposal PR #121.
