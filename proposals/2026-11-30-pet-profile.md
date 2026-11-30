# Caring for a pet, and noting things as they happen

- **Goal:** PearCare can look after a pet: medicine and tasks at set times
  (feed, walk), and a "Did it" button that notes a task when it happens
  ("walked Rex at 3:40"), with a short history.
- **Tier:** T3 (wire amendment: a new use of the `log:` slot and one optional
  field). Older builds accept every new row, so no peer has to update.
- **Status:** approved by Tim 2026-11-30 (PR #58).

Decided by Tim before the draft (2026-11-30): pet before child, and the first
version also notes things as they happen. Not everything is a pill: pet and
child care are mostly tasks, worded "Done" / "Did it".

## Today

- `kind: 'pet'` is a valid profile kind in the wire and apply rules, but setup
  shows it as "Coming later" and `profile:create` refuses it.
- Someone looked after (`kind: 'other'`) already has what a pet needs for set
  times: pills given ("Gave it"), tasks ("Done"), plain reminders with the
  name, no voice step (PRs #55 to #57).
- An item's schedule may have no times (the apply rules allow `times: []`).
- A `log:{date}:{itemId}:{slot}` row's slot is `hhmm` (a scheduled time) or
  `x` (one unscheduled entry per item per day). Nothing writes `x` yet.

## Proposal

### 1. The pet profile

- Setup: "Caring for a pet" becomes ready. "What is your pet's name?"
  (required), no voice step, notifications, then All set with "Add their
  first task".
- Today and reminders use the same carer wording as for Mum: "Looking after
  Rex", "Rex: Walk", "Time for Rex's heart pill." Medicine is added with "Add
  a medicine" (the `pill` type, "Gave it" / "Given"). Tasks use "Add a task"
  (the `check` type, "Done").
- Adding a task offers quick picks for a pet (Feed, Walk, Brush, Vet visit)
  next to typing a name. Each is just a task name.
- Settings for a pet hides voice, movement and eating, as for Mum.

### 2. Noting things as they happen (every profile that has tasks)

- A task or medicine can have set times, or none ("Only when I note it").
- Each task and medicine gets a **Did it** button on Today (for a medicine,
  **Gave it now**). It writes a log row for now:
  - If an open scheduled time of that item is within 60 minutes either side,
    the tap marks that time (the same row as Done), so the reminder for it
    does not ring as well.
  - Otherwise it writes `log:{date}:{itemId}:{hhmm}` where `hhmm` is the
    time it happened, with `{ status: 'done', at, by, adhoc: true }`. Two taps
    in the same minute are one entry.
- Today's list shows the day's noted entries with their times ("Walk, 3:40
  PM, Done"); tapping one offers Undo, as for a scheduled one.
- The item's page shows the last 14 days of entries, newest first.

### 3. Wire amendment

- `log:` slot: `hhmm` is now either a scheduled time or the time an
  unscheduled entry happened. The key pattern is unchanged (`\d{4}|x`).
- `log:` rows may carry `adhoc: true` (optional, additive), set on an
  unscheduled entry. Readers use it to tell the two apart. A row without it
  whose slot is not in the schedule is an old answer to a time that was
  changed, not a noted entry (amended while building, 2026-11-30).
- No change to `item:`, `profile`, members or helpers. View bases get the
  new `tasks:{yyyymmdd}` row (section 4).

### 4. Who sees what

- Helpers (a pet sitter) see and write everything, as they do now.
- Viewers ("Can see") with the whole-day scope (`daily`) also see tasks and
  noted entries (Tim, 2026-11-30). They go in a new view base row,
  `tasks:{yyyymmdd}`, `{ date, entries: [{ label, type: 'check'|'pill', slot,
  status, at?, adhoc? }], updatedAt, v: 1, signer, sig }`, written by owner
  devices like `day:`. Labels follow the share's `names` choice ("Task" or
  "Medicine" without names). The `day:` row stays exactly as it is.
- Why a separate row: an older viewer's apply rules accept only `pill`,
  `move` and `eat` entries in `day:`, so one task there would make it reject
  the whole day. An older viewer rejects the unknown `tasks:` key and keeps
  seeing the day as before.

## Compat

- An older build accepts the new rows (the slot pattern and LWW rules are
  unchanged and extra fields are kept). Its Today shows scheduled times only,
  so noted entries are invisible there, and an item with no times shows
  nothing. A noted entry inside the 60-minute window is a normal scheduled
  `done` and shows everywhere.
- An older own device that rings for the pet uses the voice lines for
  "myself" (it has no carer wording for `pet`). Both phones belong to one
  person, so this lasts until it updates.
- No migration.

## Verify

- Unit: the "Did it" decision (inside the window marks the occurrence,
  outside writes an `adhoc` row, the same minute twice is one row), the
  history read, `profile:create` with `pet`, an item with no times never
  scheduled.
- Apply-rule test: an older-shaped reader accepts an `adhoc` row.
- Devices: emulator set up for a pet, a task with no times noted twice, a
  medicine given from the notification, history shows both; iPhone Simulator
  for setup and Did it.

## Rollback

Hide "Caring for a pet" and the Did it button. Rows already written stay
valid and keep showing in the history of a build that has it.

## Decided (Tim, 2026-11-30)

1. **The 60-minute window:** a Did it near a set time counts for that time.
2. **Viewers:** whole-day viewers see tasks and noted entries (section 4).
3. **Quick picks for a pet:** Feed, Walk, Brush, Vet visit.
