# Repeat X timeframe from last completed

- **Goal:** Let a pill, medicine or care task repeat a chosen interval (separate
  number and unit pickers) measured from when it was last marked done instead of
  fixed clock times, showing the next calculated due time at the top of Today
  with a reminder if the deadline passes (GitHub #117).
- **Tier:** T3 (wire amendment: one optional `afterDone` field on
  `item.schedule`). Older builds accept the new rows, so no peer has to update.
- **Status:** Draft for Tim's approval (PR).

Decided by Tim before the draft:

1. **Units:** minutes, hours, days and weeks.
2. **First due time:** adding a repeating item lets the person pick a first due
   time, so an initial alarm can ring before the first completion.
3. **Closed-app notification taps:** schedule the next reminder natively on
   Android and iOS when Done/Took it/Gave it is tapped, so the next alarm fires
   on time even if the app stays closed.

## Today

- `item.schedule` holds `{ times: ['08:00', ...], days?: [1..7] }`. An item has
  either fixed daily clock times or no set time (`times: []`, carer profiles).
- `src/careWire.js` checks that `schedule.times` is an array of up to 24 `HH:MM`
  strings and ignores extra fields on `schedule`.
- `log:{yyyymmdd}:{itemId}:{slot}` rows already support `adhoc: true` with an
  `hhmm` slot for entries logged at the minute they happened
  (`proposals/2026-11-30-pet-profile.md`).
- `lib/reminders.ts` schedules a rolling window of one-shot `occ:` notifications
  (3 days / 60 on iOS, 14 days / 400 on Android). Native handlers
  (`plugins/with-android-care-taps.js`, `modules/care-taps/ios/CareTapsModule.swift`)
  handle "Took it" / "Gave it" / "Done" and "Later" taps while the app is closed.

## Scope

In scope:

- Additive `schedule.afterDone` wire field and apply-rule validation in
  `src/careWire.js`.
- Pure due-time calculation and `planWindow` support in `src/schedule.js`.
- Worklet IPC support (`item:add`, `item:update`, `log:mark`, `log:did`,
  `today:get`, `plan:get`) in `src/careMethods.js`.
- Reminder syncing, stale `later:` cancellation and native closed-app
  next-reminder scheduling on Android and iOS.
- Add/Edit picker (separate number and unit inputs, first due time) and Today
  display (top of summary with calculated due time) in `src/ui/App.jsx`.
- Viewer projections in `src/shareProjection.js` (no view-base schema change).

Out of scope:

- Built-in `move` and `eat` rows in Settings (those keep fixed clock times).
- Per-item notification toggles (reminders keep following the profile setting).
- Weekday restrictions (`days`) combined with `afterDone`.

## Proposal

### 1. Wire amendment

An `item:` row's `schedule` may carry `afterDone`:

```js
schedule: {
  times: [],
  afterDone: { value: 4, unit: 'hours', firstAt: 1797100800000 }
}
```

- `times` must be `[]` when `afterDone` is present (mutually exclusive with
  fixed clock times).
- `unit` is one of `'minutes'`, `'hours'`, `'days'` or `'weeks'`.
- `value` is a positive integer within unit bounds:
  - `minutes`: 1 to 1440
  - `hours`: 1 to 168
  - `days`: 1 to 365
  - `weeks`: 1 to 52
- `firstAt` (optional): finite positive integer Unix timestamp in ms for the
  initial deadline before any completion exists.
- `src/careWire.js`: `validSchedule` checks `afterDone` when present and rejects
  bad units, out-of-range values, non-empty `times` or invalid `firstAt`.
- No change to `log:` keys, `profile`, `member:` or view-base schemas (`day:`
  and `tasks:`).

### 2. Completions and due-time calculation

- Marking an `afterDone` item done writes a standard
  `log:{yyyymmdd}:{itemId}:{hhmm}` row keyed by the local date and minute it
  happened, with `{ status: 'done', at, by, adhoc: true }`. Skipping writes
  `status: 'skipped'` the same way. Two taps in one minute settle on one row via
  LWW.
- The next due time (`dueAt`, Unix ms) is derived purely from the plan and logs,
  never stored separately:
  - Scan `log:` rows in reverse to find the latest non-deleted row for the item
    by `at` (checking one extra calendar day past the first hit so peers in
    different time zones still pick the true latest `at`).
  - If a completion exists: `dueAt = latest.at + intervalMs`, where
    `intervalMs` is `value * 60_000` (minutes), `3_600_000` (hours),
    `86_400_000` (days) or `7 * 86_400_000` (weeks).
  - If no completion exists yet: `dueAt = afterDone.firstAt` (when set), else
    ready now with no deadline.
- Undoing the latest completion tombstones its `log:` row and restores the
  previous due time (or `firstAt` if no completions remain).
- Changing the interval in Edit recalculates `dueAt` immediately from the latest
  completion.
- Because `dueAt` is derived from replicated rows only, owner devices and
  helpers always compute the same deadline with no extra sync state.

### 3. UI (Add/Edit and Today)

- **Add / Edit (`EditPill`):** works on all profiles (self, other, pet, child
  and helped) and for pills, medicines and tasks.
  - Schedule mode selector: `At set times`, `After done` (and `No set time` on
    carer profiles, as today).
  - When `After done` is chosen:
    - Separate number input and unit selector (`Minutes`, `Hours`, `Days`,
      `Weeks`).
    - `First due` picker (Today / Tomorrow / date plus time) when creating the
      item or while it has no completions yet, saved as `firstAt`. Once
      completed at least once, Edit shows the current next due time instead.
    - Plain summary line, e.g. `Due 4 hours after each time it is marked done.`
- **Today screen:**
  - Each active `afterDone` item always has one open occurrence ready to mark
    off, whether overdue, due later today, due tomorrow or days away.
  - Open `afterDone` occurrences appear at the top of Today's list (overdue
    first, then soonest `dueAt`), displaying the calculated due time (e.g.
    `Due 3:00 PM`, `Overdue, 12:00 PM`, `Tomorrow, 2:00 AM` or
    `Mon, Dec 14, 9:00 AM`).
  - `NoteCard` ("Next up") picks the soonest undone item across fixed-time and
    `afterDone` items (overdue first). Marking it done immediately logs the
    completion at now and updates the open occurrence to the new calculated due
    time.
  - Today's completed entries also appear in Today's list at their actual
    completion times with Undo via the row sheet.
  - On carer profiles, tapping the `Did it` / `Gave it` quick button also marks
    the item done now and recalculates the next due time.
- **Lists and History:**
  - Item rows show e.g. `Every 4 hours after done`.
  - History (`item:history`) shows actual completion times as before.

### 4. Reminders and native closed-app taps

- `plan:get` includes `lastDoneAt` (latest non-deleted log `at` in ms, or
  `null`) for each active `afterDone` item.
- `schedule.planWindow` emits ONE upcoming occurrence per active `afterDone`
  item whenever `dueAt > now` (not capped by `WINDOW_DAYS`, so a 7-day or
  2-week interval still schedules on iOS). It uses the standard notification id
  `occ:{dueYmd}:{itemId}:{dueHHMM}` and includes `afterDoneMs: intervalMs` in
  `content.data`.
- When marked done early (locally or synced from another device),
  `syncReminders` cancels the old `occ:` alarm, cancels any stale `later:`
  snooze for that item created before the new completion, dismisses any
  delivered notification for it and schedules the new `dueAt`.
- **Native closed-app taps** (`plugins/with-android-care-taps.js` and
  `modules/care-taps/ios/CareTapsModule.swift`):
  - When `action == 'took'` and `afterDoneMs > 0`, the native handler
    immediately schedules the next reminder at `now + afterDoneMs` (updating
    `occ`, `date`, `slot` and `at`, keeping `afterDoneMs`).
  - On Android, `CareZone` skips wall-clock timezone shifting for notifications
    with `afterDoneMs > 0`, since an elapsed interval is a fixed instant.
  - When `lib/taps.ts` drains queued taps, it passes the tap's local `tapDate`
    and `tapSlot` (from `tapAt`) to `log:mark`. For an `afterDone` item,
    `log:mark` keys the row by `tapDate` and `tapSlot` with `adhoc: true` and
    `at = tapAt`.

### 5. Sharing (helpers and viewers)

- **Helpers:** see and write the care base directly, so they see the same
  calculated due time, can mark it done and get reminders when "Remind me too"
  is on.
- **Viewers ("Can see"):** no view-base schema change.
  - `projectDay` (pills and daily shares) includes today's completed
    `afterDone` pills and, when the open `dueAt` falls on `date`, the open
    entry at that slot.
  - `projectTasks` (whole-day shares) includes today's completed `afterDone`
    tasks (via `adhoc: true`) and, when the open `dueAt` falls on `date`, the
    open entry at that slot.

## Compat

- Older peers accept `item:` rows with `schedule: { times: [], afterDone }`
  because `times` is an empty array and extra fields on `schedule` are ignored.
- Older peers accept all `log:` rows (`adhoc: true`, standard `hhmm` slot) and
  show today's completions on Today and in History.
- Older peers do not compute or schedule `afterDone` deadlines until updated.
- Older viewers accept `day:` and `tasks:` rows unchanged.
- No migration.

## Verify

- **Unit tests:**
  - `careWire`: valid and invalid `afterDone` shapes, unit bounds, rejection
    when combined with non-empty `times`, older-reader compatibility.
  - `schedule`: `intervalMs`, `firstAt` before first completion, `dueAt` after
    completion, early completion shifting the deadline, undo restoring the prior
    deadline, multi-day/week intervals beyond 3 days in `planWindow`,
    `afterDoneMs` attached to occurrences.
  - `careMethods`: `item:add` / `item:update`, `log:mark` (including
    `tapDate`/`tapSlot` from notification drain), `log:did`, `today:get`,
    `plan:get` (`lastDoneAt` across midnight and timezones).
  - `shareProjection`: `day:` and `tasks:` entries for `afterDone` items.
  - `npm run verify` passes.
- **Devices:**
  - Android emulator: create a repeating item with a first due time, verify it
    appears at the top of Today, mark it done early, confirm the new calculated
    due time replaces the old one and reschedules the alarm, test Undo, test
    closed-app notification Done scheduling the next reminder natively.
  - iPhone Simulator: add/edit picker with separate number and unit controls,
    Today display and reminder scheduling.

## Rollback

Hide the `After done` mode in `EditPill`. Existing items remain valid in the
care base with `times: []` and past completions remain visible in History.

## Open questions

None. Units, first due time and native closed-app scheduling were decided by Tim
before drafting.
