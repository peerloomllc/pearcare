# Caring for someone else, and more than one profile per phone

- **Goal:** a person can set PearCare up for someone else (a parent or partner
  with no phone of their own), and one phone can look after several people,
  for example their own pills plus Mum's.
- **Tier:** T3. No new row kinds and no change to any row's shape, but the
  meaning of the personal base changes (several `profile:` rows instead of at
  most one), and linking another own phone and admitting it now cover every
  profile. That is pairing behavior.
- **Status:** draft, waiting for Tim.

Decided by Tim before the draft (2026-11-30): "Caring for someone else" is the
first new profile, and one phone may hold more than one profile.

## Today

- The wire protocol already carries `kind: 'self'|'child'|'pet'|'other'` on the
  care base `profile` row and on the personal `profile:{profileId}` row. Voice
  prefs are per profile (`pref:{profileId}`), as are shares
  (`view:{profileId}:{shareId}`) and helper invites (`helper:{profileId}:{inv}`).
- `profile:create` refuses every kind except `self`, and setup shows the other
  three as "Coming later".
- `ownProfileRow` (src/careProfiles.js) returns the first profile that is not
  archived, and 25 call sites in helpers, own devices, moves and sharing use it
  as "the" profile. A second `profile:` row would be ignored everywhere.
- The app already switches between profiles ("Whose day", care:select) and
  reminders already name the person for a helped profile
  (`voices.helperReminder`).

## Proposal

### 1. Many own profiles (engine)

- Every `profile:` row that is not archived is an own profile. `ownProfileRow`
  is replaced by `ownProfiles(ctx)` (all of them, oldest first) and
  `ownProfileFor(ctx, groupId)` (the one whose care base, or the base it moved
  from, is `groupId`).
- Each call site acts per profile:
  - **Helpers:** `help:create|list|approve|decline|remove` take the profile
    (`care`, as item methods already do; default the active one). Requests,
    leaves and rejoins find their profile by `groupId`.
  - **Moves:** `startMove` and `handleRejoin` work on the profile that owns
    `from` / `groupId`. Markers are already per base.
  - **Own devices:** `collectGroups` sends every own profile's care base and
    shares; `sweep` admits a linked device on every own care base; `mount`,
    `myWriters` and `finishOwnMove` loop over all profiles.
    `device:consumePairLink` still refuses a phone that has any own profile.
  - **Sharing:** `share:*` take the profile (default the active one).
- `careEntries` lists all own profiles first, then helped ones. The switcher
  shows each own profile by name ("Me" for `self`).

### 2. The "Caring for someone else" profile (`kind: 'other'`)

- `profile:create` accepts `other`. The name step asks "What is their name?"
  and the name is required, because every screen and reminder uses it.
- What it tracks: pills and check-ins. Check-ins are an item type the wire
  already has (`check`) with no UI yet: a named thing at set times ("Call Mum",
  "Check Dad has eaten") answered Done or Later. Movement and protein are not
  offered for this profile in the first version.
- Wording: the person using the phone is the carer. Reminders use the
  `helperReminder` form ("Mum: heart pill. Time for Mum's heart pill."), and
  the pill button says **Gave it** on the Today screen and on the notification
  (a new notification category, `give`, next to `pill` and `nudge`). The log
  row is the same `done` as "Took it".
- Voices: none in the first version, plain wording only. The voice step is
  skipped for this profile. Voice lines for carers can follow once Tim writes
  them.
- Onboarding for this profile: the welcome and tour cards stay as they are
  until "Who is this for?" is answered, then the steps are Who > Their name >
  Notifications > All set, and All set offers "Add their first pill".

### 3. Adding a profile later

- Settings gets **Look after someone else too**, which runs the same Who >
  name steps for a new profile (any kind that is ready, `self` only if the
  phone has none yet).
- Settings > the profile's own section gets **Stop looking after {name}**,
  behind a confirm. It marks the personal `profile:` row `archived` (the field
  exists), cancels its reminders, stops its shares and drops its helpers'
  access the way Stop helping does. The care base stays on the phone, unused;
  bringing a profile back is not in this proposal.
- The last own profile cannot be archived (the phone would be back at setup).

## Compat

- **An own device on an older build** keeps using the first profile only, as
  it does today, and never sees a second one. It does not reject or overwrite
  anything: the extra `profile:` rows are valid rows it already accepts. Once
  it updates, the second profile appears. Not mixed for long, since both phones
  belong to one person.
- **An older build that links** to a phone with two profiles receives only
  what its older `collectGroups` peer sends; the newer side sends every
  profile, and an older receiver mounts only the first. Same outcome as above.
- **Helpers and viewers on older builds** already handle `kind: 'other'`
  (helpingInfo and share:meta carry the kind as a string; nothing switches on
  it except voices, which fall back to `self`). A viewer of Mum's share sees
  her day under her name as with any share.
- No migration: a phone with one `self` profile has exactly the state it has
  now.

## Verify

- Unit: `ownProfiles` / `ownProfileFor`, `profile:create` for `other`, each
  method with an explicit `care`, archive rules (last profile refused).
- Multi-peer tests: linking a second own device with two profiles admits it on
  both care bases; a helper on the second profile can be added and removed
  (move) without touching the first; a share of each profile shows only that
  profile's day.
- Devices: TCL with "Me" plus "Mum", reminders for both ring, Gave it from the
  notification with the app closed; emulator linked as the second own device
  shows both; iPhone Simulator for the Gave it button and the setup steps.

## Rollback

Hide the "Caring for someone else" choice and "Look after someone else too"
again and keep the per-profile code. A phone that already made a second
profile keeps it: the switcher still lists it, its reminders still ring and
nothing is lost. A full revert of the code would leave that phone's second
profile invisible (as on an older build) but intact.

## Open questions

1. **Button wording:** "Gave it" for the carer, or keep "Took it" everywhere?
   Recommend Gave it.
2. **Voices for carers:** plain wording first and voices later (as proposed),
   or write carer voice lines before shipping? Recommend plain first.
3. **Movement and protein for someone else:** left out of the first version
   (as proposed), or offered as for "Looking after myself"? Recommend left
   out.
