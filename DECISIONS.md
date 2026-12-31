# PearCare - Decisions

Append-only, newest on top. Per Constitution §4.

## 2026-12-30 - Pills at the same time are one reminder
Tier: T1 (one phone, nothing stored or sent changes)
Context: five pills at 8:00 were five reminders and five taps.
Choice: pills of one person at the same set time ring as one, with an id of their own
(`src/together.js`). Every pill keeps its own `log:` row: the buttons queue one tap per
pill. An answered pill leaves the reminder, on screen too, without ringing again.
"After done" pills stay on their own, their next time depends on each answer.
Alternatives: one row for the group (rejected: older versions, helpers and family read
one row per pill).
Consequence: an iPhone keeps more days ahead within its 64. Two people who both answer a
group still get one "marked twice" notice per pill.

## 2026-12-30 - Pills for certain weekdays, and what family expects on them
Tier: T2 (what a share sends)
Context: the plan could always hold `schedule.days` (1 is Monday), but no screen
set it. A viewer's phone expects tomorrow what it saw last, and a day with nothing
due sends no `day:` row, which looks the same as no news.
Choice: "Which days" in the editor. The viewer compares with the same two weekdays a
week earlier (`pillsFor` in `src/followAlerts.js`). `share:meta` has an optional
`free`, the weekdays with nothing planned (`freeDays` in `src/shareProjection.js`),
left out when there is none or when something repeats after it is done.
Alternatives: an empty `day:` row (rejected: 1.0.2 plans the next day from the latest
row, so after an empty day it would give no alert at all).
Consequence: 1.0.0 to 1.0.2 ignore `free` and keep alerting on free days. Their editor
drops `days` when it saves a pill.

## 2026-12-30 - Hiding names, erasing and locking are switches of this phone
Tier: T1.
Names stay in notifications unless the person hides them, because many people need to
read which pill it is without opening the app. The lock (from PearPetal) is off by
default and uses the phone's own unlock. PearCare has no code of its own, so nobody can
be locked out for good: when the phone's code is gone, the lock turns itself off.
The lock covers the screen only. The worklet runs, reminders ring, and "Took it" and
"Later" work without unlocking. Turning the lock on does not hide names in reminders.
Android keeps no picture of PearCare for the app switcher, also with the lock off: a
cover drawn by the app comes too late for it.

## 2026-12-30 - A helper link that ends unused changes the care log's keys
Tier: T3 (when the care log moves). Proposal approved by Tim 2026-12-30.
Context: a "Can help" link carries the keys of the care log.
Choice: when a link is cancelled, declined or runs out, the care log moves to a fresh
base, as after Stop helping. One move covers all links that ended. It waits while another
link is open or someone waits for an answer, because a move ends every link for the base. What decides is `endedLink` in `src/helpWire.js`, from the link kept
in the invite row, so there is no new field and rows from older versions count too.
Moves now happen without anyone asking for them, so a phone that was off must lose
nothing: own rows are copied from every older base, the owner copies late rows, the old
base is kept for a year and stays announced.
Not covered: a link that was used. Links without keys inside are the next step and need
their own proposal.

## 2026-12-30 - Linking a device asks first and shows the same number on both
Tier: T3 (the own-device link). Proposal approved by Tim 2026-12-29.
Decision: device-link runs with `confirmLink: true` (0.5.1). The phone with the care log
asks "Link this device?" with the other device's model, both show the same six digits,
and only a tap on Link hands anything over. Cancel closes the code for good. The link
carries `v=2`; a phone or a link without it is refused with what to update.
Consequences: both devices need this version to link. Devices that are linked already are
not affected. Linking waits for a person, so `device:consumePairLink` can take the full
10 minutes of the code; without a connection it still gives up after 90 seconds.
`LinkConfirm` is rendered in main.jsx, outside App, because the question can come on any
screen.

## 2026-12-29 - A backup file with a password the person chooses
Tier: T3 (a new file format)
Context: someone who loses their only phone lost every medicine and the whole care log.
Choice: one file, locked with a password (Argon2id, 64 MB and 4 rounds, then
XSalsa20-Poly1305). It holds what people entered and no secret keys. Opening it makes a
new care log per person, written and signed by the new phone, with only the rows that
1.0.0 and later know. People who marked something come back as removed members, so the
record still names them; helpers and family are invited again. Whoever is already on the
phone is skipped, told apart by the profile's `createdAt`. Items count from the day of
opening (`since`), so the days nobody knows about do not show as missed. A helper can
make a backup of the person they help. Today asks for one when a person has a single
phone, and it is only a card.
Alternatives: the keys in the file (two phones would write as one); five words made by
the app as the password; a copy in a cloud (Apple does not allow health data in iCloud).
Consequence: without the password nobody can open the file. The phone keeps it in its
secure storage and Settings shows it. A backup is as old as the day it was made.
Rollback: revert, but keep opening files that were already made.

## 2026-12-29 - A new phone starts again, and nothing goes into phone backups
Tier: T3 (device keys)
Context: the storage refuses data that was copied from another phone, so that two
phones never write as one. PearCare then only said it could not start.
Choice: a page explains it (`src/ui/Copied.jsx`) with "Start again on this phone".
That calls `init` with `startOver`, which sets the copy aside in `store-copied` and
never deletes it, and clears the old phone's reminders, settings and recovery phrase.
Linking to the old phone brings everything back. Nothing PearCare stores goes into
Google's backup or along in a direct move, the planned reminders included, and on
iPhone the page's own storage stays out of iCloud Backup too.
Alternatives: using the copy after a check that the old phone is gone (needs its own
proposal).
Consequence: text size and light or dark are chosen again on a new phone. Nothing
changes between phones.
Rollback: revert. A folder already set aside stays where it is.

## 2026-12-29 - The later row counts by its own dates, on every phone alike
Tier: T3 (wire amendment, sections 4 and 5 of the wire protocol)
Context: a row dated more than 5 minutes ahead of the reading phone's clock
was refused. Phones have different clocks, so one phone could take a row that
another did not, and what a phone with a wrong clock wrote could go missing.
Choice: apply no longer looks at the reading phone's clock. A row says which
one it was written over (`after`, the date of that row) and always counts as
later than it; otherwise the later `updatedAt` counts (`src/careRow.js`).
Dates past 2100-01-01 count as that date. An owner's removal of a member counts
over what the member wrote on their own row.
Alternatives: correcting the clock from other phones (they can be wrong too) or
a counter in place of dates (released versions compare dates).
Consequence: released versions store `after` without using it and keep their
5-minute rule until updated. A row written over one up to 4 minutes ahead is
dated just after it, so they take it too. The time limits on invites and
requests stay as they are. A viewer's `member:` row carries no `after`, because
released versions refuse unknown fields there.

## 2026-12-29 - Two people marking one dose are both kept
Tier: T2 (wire amendment, section 4)
Context: the second mark replaced the first and nobody was told.
Choice: the `log:` row keeps the first mark in `at` and `origBy` and the others
in `also`; marks taken back are listed in `undone`. Everyone sees "Marked
twice" with names and times, on Today and as a notice. One person's phones count
as one. Undo takes back one's own mark first, and Skip never replaces a given
dose. Two phones that were offline each write a row without the other's mark:
each phone remembers its own marks for two days and adds one back if the row
lost it and `undone` does not name it.
Alternatives: refusing the second mark (then the record hides that two were
given) or a row per person (released versions would not show those).
Consequence: released versions show one mark. An Undo or Skip from one of them
counts as meant for everybody.

## 2026-12-29 - A person's times are in their own time zone
Tier: T2 (wire amendment, section 4)
Context: "8:00" rang at 8:00 on the clock of whichever phone read it, so a
helper abroad was reminded at the wrong moment and saw another day.
Choice: `zone` on the `profile` row and in `share:meta`. "Myself" follows the
owner's phone. Someone looked after stays on their zone when that phone
travels, and Today asks whether they came along. Helpers and family get the
reminders, the day and the times on that clock, with a line saying so when it
differs from theirs. Their reminders are fixed moments, so Android's `CareZone`
and iOS's clock triggers leave them alone.
Alternatives: UTC times on the items (a pill would move with summer time and
released versions could not read it).
Consequence: without `zone` (an owner on a released version) everything is as
before.

## 2026-12-12 - Repeat X timeframe from last completed uses schedule.afterDone
Tier: T3 (wire amendment; proposal `proposals/2026-12-12-repeat-after-done.md`, approved PR #121)
Context: carers need tasks and pills that repeat a chosen interval (minutes, hours, days or weeks) from when they were last marked done rather than fixed clock times (GitHub #117).
Choice: `item.schedule` may carry `afterDone: { value, unit, firstAt? }` with `times: []`. Completions write standard `log:{yyyymmdd}:{itemId}:{hhmm}` rows with `adhoc: true` and `at`, so the next due time (`lastDoneAt + intervalMs`, or `firstAt` before any completion) is derived purely from replicated rows with no extra sync state. Open repeating items sit at the top of Today and reserve room in `planWindow` even beyond iOS's 3-day window. Native closed-app Done taps on Android (`CareTaps`) and iOS (`CareTapsDelegate`) schedule the next reminder directly using `afterDoneMs` in notification data, and Android `CareZone` leaves elapsed reminders at their fixed instant on time zone changes.
Alternatives: storing a mutable `nextDueAt` field on the item row (extra write conflicts across devices), or keeping native handlers untouched (missed alarms when the app stays closed).
Consequence: older builds accept the `item:` rows (`times: []`) and `log:` rows (`adhoc: true`) without errors, showing completions on Today and in History while ignoring the rolling deadline until updated.

## 2026-11-30 - The about row stays, with checked numbers
Tier: T3 (proposals/2026-11-30-check-about-row.md, PR #94)
Context: `about` (weight, height) was accepted from any member with no field
checks, and nothing uses it yet.
Choice: Tim kept it for a later use such as a protein goal. `weightKg` must be
a finite number above 0 and at most 1000 (pets have profiles too), `heightCm`
above 0 and at most 300; both optional, tombstones allowed, other fields left
alone as in the other rows. Removing it was the other option.
Consequence: no build ever wrote the row, so nothing stored is affected.

## 2026-11-30 - A helper's left message is bound to their admission; leftOk is signed
Tier: T3 (proposals/2026-11-30-left-message-replay.md, PR #92)
Context: the signed `left` named no invite, `leftOk` was unsigned, and a
helper sends `left` to every peer on the care base, other helpers included.
Choice: `left` carries `inv` and the owner acts only if it is the `inv` on the
helper's member row. `leftOk` is `{ t, ok }` with `ok` signed by an owner
device for that `inv`; the helper drops its copy only if the signer is an
owner member (or the device that made the link). A new link for a care base
this phone is still leaving is refused until the leave finishes. The first
draft cleared the leave on join instead; that would have let a kept `left`
remove a helper who rejoined before the owner heard, because no new admission
reaches the owner in that case. With the leave always finishing, the owner
moves to a fresh care base and an old `left` names a base no longer in use.
Consequence: a `left` without `inv` and the old unsigned `leftOk` are ignored;
no compat shim, since nothing is released. A leaving marker from an older
build (no `inv`) is dropped.

## 2026-11-30 - Opt-in PeerLoom Seeder, ported from PearPetal
Tier: T2 (builds wire protocol section 9 as approved; two additive fields)
Context: section 9 planned the seeder from the start; nothing was built.
Choice: core's seeding module (`src/seeders.js`, PearPetal's shape). The
person's list is the personal row `seeders` ({ list }). Every own device
backs up the personal base and each own care base to it. Owner devices also
put the list on each care base's `profile` row (`seeders`), so a helper's
phone fetches from the same seeders; a view base uses it only when turned on
for that viewer (`seeder: true` on the personal `view:` row, keys in
`share:meta.seeders`). An archived profile's care base is no longer backed
up. Stop using asks for drops 7 days out. The name switch sends "PearCare",
on by default (as PearPetal).
Dependencies: blind-peering 2.10.1 with npm overrides pinning
blind-peer-muxer 1.7.0 and blind-push 1.0.2 (PearPetal's versions). The
newest blind-push needs hypercore 11.40.4, which would have pulled hypercore
from 11.33.5 to 11.40.5 under every app path; that upgrade is its own task.
Consequence: older builds keep the extra fields (profile and share:meta rules
check only their own fields) and do not use them.

## 2026-11-30 - Noting things as they happen uses log rows keyed by the minute
Tier: T3 (wire amendment; proposal `proposals/2026-11-30-pet-profile.md`,
approved PR #58)
Context: pet care is mostly tasks done when they happen, sometimes several a
day ("fed at 7:15 and 18:02"). The `x` slot allows one per item per day.
Choice: an unscheduled entry is `log:{date}:{itemId}:{hhmm}` with the minute
it happened and `adhoc: true`. A "Did it" within 60 minutes of an open set
time marks that time instead. Only rows with `adhoc` (or slot `x`) count as
noted entries: a row at a time the schedule no longer has is an old answer.
Consequence: older builds accept the rows (same key pattern) and do not show
them. Two notes in one minute are one entry.

## 2026-11-30 - One phone, several own profiles
Tier: T3 (pairing hands over and admits every profile; proposal
`proposals/2026-11-30-caring-for-someone-else.md`, approved PR #53)
Context: the personal base could already hold several `profile:` rows, but
every owner path (helpers, moves, linking, sharing) used the first one only.
Choice: every `profile:` row that is not archived is an own profile.
Methods take `care` (a profileId) and default to the profile shown; invites
and shares are found by their own id when `care` is left out. Linking sends
every profile, and an owner device admits linked devices on each care base.
A move is scoped to the profile that owns the base. `profile:create` takes
`add: true` for a second profile; a second `self` is refused; `other` is
accepted, `child` and `pet` are not.
Consequence: an own device on an older build sees only the first profile
until it updates. It accepts the extra rows and overwrites nothing.

## 2026-11-30 - A partly taken pill time says how many
Tier: T2 (additive optional fields on view base day: entries)
Context: a share without pill names shows one entry per time ("Morning
pills"), open until every pill at that time is taken. With one of two taken it
read "Not yet" and looked like the share was broken (Tim's Pixel, 2026-11-30).
Choice: a grouped entry with more than one pill carries `of` (how many) and
`taken` (how many done). viewWire accepts them as optional integers; the
viewer shows "1 of 2 taken" while the time is still open. No names or counts
per pill are added, so the share still never reveals which pill is which.
Compat: older viewers ignore the fields and keep showing "Not yet"; older
owners never write them.

## 2026-11-30 - Patch Autobase's append loop at worklet start
Tier: T2 (runtime patch of a pinned dependency; no wire change)
Context: PearCare on the TCL froze at start: Today stayed "Loading...", one
thread at 100% CPU. Reproduced on a copy of its store: share:refresh appends
share:meta to a view base whose log references 85 entries from a writer this
device never downloaded (a wiped emulator's old identity). Autobase 7.28.1
`_appendBatch` re-runs `_bump()` until the append is flushed, with a safety
break only when the local writer is idle. The new node waits on the missing
entries, the writer is never idle, and every `_bump` settles in microtasks, so
the event loop never got a turn (100,000 drains in 15 s). 7.28.2 does not
change this code.
Choice: src/autobaseAppendPatch.js replaces `Autobase.prototype._appendBatch`
in src/bare.js before any base opens, with Autobase's own code except the flush
loop: a round with no progress yields (backing off to 200 ms) and after 32 such
rounds the call returns with the node still queued, as the existing safety break
does. Applied only if the installed `_appendBatch` still has the loop it fixes
(trace `autobase:appendSpinFix`). Covers device-link's personal base too.
Alternatives: patch-package (PearCare has none; a runtime patch is what
PearOffice does for hypercore); wait for an upstream fix (the phone stays frozen
meanwhile); detect the frozen worklet in the shell (cannot fix the cause).
Consequences: a write to such a base returns after about 5 s and stays queued;
the share it belongs to stops updating for the viewer until its missing data
arrives (it never will for a wiped device). Recheck on every Autobase upgrade,
and drop the patch once upstream fixes the loop.

## 2026-11-29 - Removing an own device moves the personal and care bases
Tier: T3 (proposals/2026-11-29-removed-device-stops-reading.md, approved PR #40)
Context: a removed own device kept the care base key and the personal base key,
so it read every new entry and every new personal row (including the row naming
a fresh care base).
Choice: device:remove calls device-link `removeDevice(writerKey, { move: true })`
(device-link 0.3.0): with other devices left they all move to a fresh personal
base sealed to them; with none left it rotates as before. Only then PearCare
runs the existing care move (`helpers.moveCare`, the helper-removal path) with
the removed device left out, so the new care keys go only into the profile row
on the new personal base. PearCare now passes `listRecords` to device-link (the
move copies every personal row) and `moveLegacyBases: false` (its bases are
encrypted from the start). The sheet waits ("Making a fresh private copy...")
and says family's shares are not changed. If another own device runs an older
build (no `moveOnRemove1`), nothing moves and Settings says the removed phone can
still receive new entries until the others are updated.
Alternatives and open questions: see the proposal. View bases are not rotated.
Consequences: the old personal and care bases are kept for a device that was
offline (care base: 30 days, as after a helper removal; personal base: until
deleteLegacyCopy, a later cleanup).

## 2026-11-29 - Stay connected in the background (Android), off by default
Tier: T1 (no wire change; a device-local switch and an Android service)
Context: react-native-bare-kit suspends the worklet whenever the app goes to the
background, so with PearCare closed a helper's request to help and a helper's
changes never reach the owner's phone. A "wants to help" notification is
pointless without a running worklet.
Choice (Tim, 2026-11-29): a Settings switch under Helpers, "Stay connected in
the background", off by default, offered in a pop-up when the person makes a
helper invite. While it is on and there is a helper or a live helper invite, the
shell runs a foreground service (plugins/with-android-keep-connected.js, type
dataSync, low-importance ongoing notification "PearCare is staying connected")
and resumes the worklet right after bare-kit suspends it (lib/keepConnected.ts,
app/index.tsx), and keeps rediscovering every 45 s. A request that binds while
the app is not in front shows "Al wants to help" (lib/helpAlerts.ts).
Alternatives: always on when there are helpers (battery every day without
asking); specialUse type (no daily limit, but needs a written reason for Play
review). Tim chose dataSync: on Android 15 and later it runs at most 6 hours in
24; Android then stops it and it starts again on the next open (the Settings
text says so).
Consequences: Android only; iPhone cannot keep the app running. Play Console
needs the foreground service declaration for dataSync before release. The
switch is per phone, so a linked own device needs it turned on separately.

## 2026-11-29 - Device-link 0.2.0: no fast-forward, one republish of every personal row
Tier: T2 (no wire change; adopts the device-link T3 fix)
Context: the real fix for the entry below went into @peerloom/device-link 0.2.0
(peerloom-device-link DECISIONS 2026-11-29, PR #19): personal bases open with
Autobase `fastForward: false`, so a new device applies every entry, and
`republishRecordsOnce` lets a device put its rows in again once, for phones
that fast-forwarded before 0.2.0. `autobase` is pinned to exactly 7.28.1, as
device-link requires.
Choice: once device-link starts with a personal base, PearCare calls
`republishRecordsOnce` with every personal type (profile, pref, view, follow,
helper, helping, device) and a list read from its local mirror. Fire and
forget, errors caught. Every type is safe to put in again: the mirror keeps the
newest row by updatedAt (tie-break on sig) for all of them, every row is signed
with updatedAt set when written, and each removal (a helper, a follow, a
helping row, a device, a revoked view) is a newer signed row, never a delete.
So an old copy put in again cannot undo a change or bring a removed row back.
`republishAfterLink` stays for one release, for a device still on an older
build. The test for a long personal base now asserts the new device did not
fast-forward and passes with `republishAfterLink` off.
Alternatives: republish only some types (none needs leaving out); drop
`republishAfterLink` now (an older build on the other phone still fast-forwards).
Consequences: each device appends one copy of each personal row once per
personal base. PearCare's `republishMirror` on every start already does the
same each time; whether to keep that is a separate question (TODO).

## 2026-11-29 - A linked device gets old personal rows from a republish after it indexes
Tier: T2 (no wire change; when rows are appended to the personal base)
Context: after two helper-removal moves on the TCL, the phone linked next had
the first profile row. Read from a copy of the TCL's store: its personal base
log held the rows of both moves (entries 147 and 150) well before the first
link (addWriter at 166), so the writes were fine. A fresh store opening that
base fast-forwarded from system length 3 to 338 and its apply never saw those
rows. Autobase fast-forwards a device 16 or more entries behind to the last
signed checkpoint without running apply for the skipped part, and
device-link puts personal rows into the app's local copy only from apply
(they are not in its view). Every row written before a device links is lost
to it once the log is long, not just profile rows: the voice, helper rows,
follow and helping rows too. PR #29's pairing carry covers only profile and
view rows.
Choice: when pairing is done, the showing device waits until the new device is
an indexer of the personal base and then appends every mirrored row again
(`republishAfterLink`, src/deviceLink.js). Nothing after that point is signed
without the new device, so it cannot fast-forward past them and applies them.
Republishing at once after `paired` was not enough: in tests the checkpoint
still covered those rows (1 of 3 runs passed). Also, `putPersonal` now checks
`putRecord`'s result and retries a republish every 5 s (24 tries) when the
base was not started or not writable, instead of only on the next start.
Alternatives: turning fast-forward off (device-link does not pass the option
and PearCare must not change device-link); reading the writer cores directly
on the new device (Autobase internals, and a fast-forwarded device may never
download the skipped blocks). The proper fix belongs in device-link (records
in the view, or a full mirror pass after a fast-forward); TODO.
Consequences: linking appends one copy of every personal row (tens of entries).
A device that links while the showing device goes offline before it indexes
gets old rows only from the pairing carry until the next link or move.

## 2026-11-29 - Linking own devices: device rows, owners that index, both ring
Tier: T3 (implements wire sections 3a, 4, 5, 7 and 8 for own devices;
amendments recorded in the proposal)
Context: sharing slice step 6. A person's second phone or tablet must become an
owner device of every care base and view base they own, follow a move made on
the other device and be removable. Device-link pairs the personal base and
hands over the recovery phrase, but its `grantGroupWriter` gets only a group id
and a writer key, and PearCare's admission rules need the device's core
identity (member rows are keyed by it) and an owner signature.
Choice:
- Link grammar `pearcare://pair?topic&handshake&identity&expires` (also
  `pear://pearcare/pair`), device-link's fields, built by hand in
  `src/pairLink.js`. The showing device caps it at 10 minutes and ends the
  session then; device-link ends it after one device. A phone that already has
  its own profile refuses it (its own rows would be republished into the
  person's personal base).
- groupPlugin: `collectGroups` sends the own care base and every view base still
  shared, `seedGroups` mounts them, `grantGroupWriter` only asks for a sweep on
  a later turn (appending from inside the personal base's apply asserts, as
  PearList found). Each entry also carries its signed personal row
  (`profile:{profileId}` or `view:...`), which the new phone puts in its local
  copy, and the showing phone puts all its personal rows into the personal base
  again when it shows the code. Found in the device check: on a TCL that had
  moved the profile twice, the personal base still held the first profile row
  (the later ones were only in the local copy), so the new phone opened the
  first, abandoned care base and was never admitted on the current one. A care
  base the new phone mounted that the profile no longer names is dropped.
- Identity comes from a personal row `device:{pubkey}`, self-signed by the
  device's core key, naming its writer key per base. Only own devices write the
  personal base, so that row is enough. An owner device that sees it writes the
  device's member row (role owner, writerKey) and the owner-signed addWriter
  with `role: 'owner'`. Device-link's roster rows carry `appPubkey`, which maps
  a roster entry to a member row for removal.
- Indexers: own devices index on care bases (`role: 'owner'`), so a lost phone
  can be revoked while another own device still signs, and the log never
  depends on a helper. On view bases nobody but the creating device indexes,
  own devices included. Their writer comes from core's pair hello, as a
  viewer's; their day: rows count because `share:meta.owners` is rewritten from
  the care base's owner rows.
- No extra addWriter on a view base: in tests an owner-signed addWriter for a
  device the hello path had already admitted made the viewer's Autobase
  fast-forward into the upstream "Invalid checkout N for batch, length is 0"
  assertion (pearlist DECISIONS 2026-07-31 describes it). With the hello
  admission only, the test passed every run.
- Moves: an own device follows through `profile:{profileId}` (it mounts the new
  base and announces its writer key there; the move carried its member row
  over), not through the sealed `moved` row. Until it can write on the new base
  it keeps using the old one, then copies its own rows over and drops it.
- Reminders: a linked own device rings by default (`remind:local` absent means
  on for the own profile), with "Ring on this phone" in Settings > Your devices.
  The wire said a new device asks; asking means one more screen before the
  person sees anything, and two devices ringing is the safer failure for pills.
  "Took it" writes the log row; the other device dismisses its notification at
  its next reminder sync, as before.
- Removal revokes the device's care base writer and marks its member row
  removed, revokes its view base writers (it drops out of the owners list), and
  calls device-link `removeDevice`. When that leaves one device, device-link
  moves the personal base to a fresh one, and every personal row is republished
  there. A removed device is never admitted again (to re-link, clear the app).
Alternatives: device-link's `deviceGroupWriter` alone (rejected: no identity, so
no member row could be written); owner devices as view base indexers (rejected:
a second addWriter with a different indexer flag would flip the key, and it is
the shape that hit the upstream assertion); moving to a fresh care base on every
device removal (deferred: it only stops reads when the personal base also
rotates, which device-link does only when one device is left; TODO).
Consequences: a removed device keeps what it has and, while the app is on it,
can still receive new entries; the confirm sheet says so. A device that pairs
while the other is offline gets its care log only when both are online. A plan
change made on one device reschedules the other device's reminders when it is
next opened, as with helpers today.

## 2026-11-29 - Removing a helper moves the profile to a fresh care base
Tier: T3 (implements wire section 8; amendments in the proposal: `moved` row,
`origBy`, `helpRejoin`, helping row fields)
Context: sharing slice step 5. A removed helper still holds the care base key,
so revoking their writer stops their writes but not their reads. Writer keys
are per base, so helpers who stay need new ones on the new base. The move must
survive the app being killed and must never leave the person without a
working care log.
Choice:
- `src/careMove.js` runs the move from a local marker
  `local:move:{oldGroupId}`; every step skips what is done and the marker is
  written before the revoke, so a killed app finishes on the next start
  (care:status). The old base stays the one in use until the profile row is
  switched; after that the new one.
- The whole history is copied, not a window. Rows whose signer stays keep
  their signature; the removed helper's rows are signed again by the owner
  device with the same `updatedAt`, `by` = owner and `origBy` = first writer.
  Signing is deterministic, so a resumed copy writes identical rows.
- Helpers who stay learn the new keys from a `moved` row left on the old
  base, with the keys in a libsodium sealed box per member (X25519 from their
  Ed25519 identity). The same row is pushed over `pearcare/help/1`. We sealed
  the keys rather than sending them only over the channel after a membership
  check, because the swarm key is not the identity key (core keeps them apart),
  so the owner cannot tell from a connection who is on the other end. Sealing
  also lets any peer holding the old base pass the pointer on, even the removed
  helper, who cannot open it.
- A helper who stays rejoins with a signed `helpRejoin` on the new base's
  channel. An owner device admits it only through the member row the move
  carried over: it writes the `writerKey` into that row, then appends the
  owner-signed addWriter. No invite and no tap.
- The owner stops announcing the old base at once but keeps it, joined client
  only, until everyone who stayed has rejoined (or 30 days), so a helper who
  was offline still reaches it. Then it closes it and removes it from
  `groups:joined`.
- A helper's phone keeps showing the old base until it can write on the new
  one, then copies its own rows the old base has and the new one lacks, moves
  its active choice and `remind:local` and drops the old base.
- Open or waiting helper invites end on a move (their links hold the old keys).
- View bases are refreshed from the new care base: same bases, same viewers.
Alternatives: keys over the channel only after a membership check (rejected,
see above: no identity on the connection); a window of recent log rows
(rejected, the person's history matters and a few thousand rows copy in
seconds); dropping the old base straight away (rejected, a helper whose phone
was off would be cut off and need a new invite); a fresh invite for every
helper who stays (rejected, the plan says no owner tap).
Consequences: until the old base is dropped, the owner device still connects
to the removed helper as a client of that topic; it sends them nothing new.
Owner devices other than the creator would rejoin the same way, but nothing
mounts a care base from the personal base yet (device linking, step 6), so
only the creating device is tested. A crash between creating the new base and
saving its keys in the marker leaves one unused empty base in groups:joined.

## 2026-11-29 - Helpers: invite, owner approval, writers that never index
Tier: T3 (implements wire sections 3b, 4, 5 and 7; amendments recorded in the
proposal)
Context: sharing slice step 4. A helper needs the care base key (they edit the
real plan), but must write nothing until the owner says yes, and one link must
admit one person. Core's pair hello carries only a writer key, so the owner
cannot tell from it who is asking or which invite they used.
Choice:
- Link `/care/help#...` (fragment, like the see link) with `inv`, usable for
  24 hours. The joiner mounts the care base, then asks over an app Protomux
  channel `pearcare/help/1` on the existing swarm connection with a request
  signed by its identity, naming its writer key, the invite and its name.
  No core change.
- The owner's device keeps each invite as a personal row
  `helper:{profileId}:{inv}`. The first valid request binds it; other people
  get "used", late ones "expired" (src/helpWire.js, pure).
- Approve writes the helper's member row (role helper, `writerKey`, `inv`),
  then appends the owner-signed addWriter with `role: 'helper'`. The hello
  path on a care base now mints only for a writer key named on a current
  member row, so it can repeat an approval and never makes one. Before this
  the owner device minted for any hello on a care base; nothing handed out
  care keys then, so nothing relied on it.
- `admitWriter` makes `role: 'helper'` admissions non-indexers (deterministic:
  the role is inside the owner's signature). Admissions without a role keep
  core's default, so existing care bases are unchanged.
- The helper sees the person as a second profile (`helping:{groupId}` row,
  device-local active choice, a switcher only with two or more). Item and log
  methods take an optional `care` id; a notification tap carries only the
  item, so log:mark finds the profile by item. Helper reminders are off until
  "Remind me too" (device-local `remind:local`), worded for the helper.
- "Stop helping" marks the member row removed and appends revokeWriter. The
  fresh care base (wire section 8) is step 5; the confirm sheet says the
  person's phone can still receive new entries until then.
- The owner device refreshes its view bases a moment after any care base
  update, so a pill a helper marks reaches viewers without the owner opening
  the app.
Alternatives: change core so the pair hello carries a signed payload (rejected:
core is shared by the suite and this works without it); put requests in the
care base (impossible, the joiner is not a writer); a pending list in
mintAddWriter keyed by writer key only (rejected: no name and no way to bind
the invite, so single use could not be enforced).
Consequences: only the owner device that receives a request knows about it
until its personal base row reaches the person's other devices (none yet). A
helper who leaves on their own phone stays a member on the owner's list until
the owner taps Stop helping. No notification tells the owner a request is
waiting; it shows on Today and in Settings when the app is open.

## 2026-11-29 - Viewers are writers but never indexers
Tier: T3 (consensus rule on view bases)
Context: the viewer is admitted to a view base only so their identity is bound
(wire section 2). Core admits writers as indexers by default, so every viewer
device that ever joined became a co-signer of the view; trace lines showed
three wiped emulator viewers as indexers on one share. With most indexers
offline the owner's rows cannot be confirmed.
Choice: `admitWriter` in src/admission.js admits every writer of a view base
(a base with share:meta) as a non-indexer. The owner's creating device stays
the only indexer. Care bases keep core's default until the helper slice.
Deterministic (read from share:meta). Bases made before this keep their
existing indexers; there are no released users.

## 2026-11-29 - Viewer side of "Can see": follow rows, alerts and links
Tier: T2 (additive personal base row; no change to the view base rules)
Context: sharing slice step 2. A viewer needs to remember whom they follow
across restarts, get "no sign yet" alerts and open the invite link.
Choice: a personal base row `follow:{shareId}` (wire section 4, amended), with a
tombstone on removal. The viewer joins with announce on and writes its member
row by itself once the owner's admission replicates. Alerts are scheduled on
the viewer's phone as `see:` notifications for today and tomorrow, cancelled
and rebuilt on every reminder sync; when the owner's phone has not written
today's `day:` row yet (or for tomorrow) the pill times come from the most
recent day the viewer has, every pill "not yet". They share the 60 pending
notifications with reminders. Links: Android intent filters for
`pear://pearcare/see` and `https://peerloomllc.com/care/see` (unverified until
assetlinks.json is on peerloomllc.com); iOS has no tap-to-open yet (Universal
Links are stripped from dev builds, and `pear` is already claimed by sibling
apps), so the link is pasted. No QR scanner in this step.
Alternatives: today only (rejected: a viewer who does not open the app daily
would get no alerts; plan text said "today"); registering `pear` on iOS
(rejected, ambiguous with PearPetal, PearList and PearCircle installed); an
in-WebView scanner as in PearList (deferred: needs the camera permission).
Consequences: an alert can fire after the owner did mark a pill when the
viewer's phone has not synced; the wording ("No sign yet... Last update from
their phone") says so.

## 2026-11-29 - Viewer shares, owner side ("Can see")
Tier: T3 (implements wire protocol sections 2, 3c, 4, 5, 6 and 8; small
amendments recorded in the proposal)
Context: step 1 of the sharing slice (`proposals/2026-11-29-sharing-slice.md`).
The worklet runs one engine for every base, so the apply step and the
admission hooks must tell a view base from a care base from replicated state
alone.
Choice: `src/viewWire.js` holds the view base rules. A base whose view holds
`share:meta` (or an empty base whose first row is `share:meta`) is a view base;
`applyCareOp` hands its rows to `applyViewOp`, and care rules reject
`share:meta` outright. Owner devices are the pubkeys in the signed
`share:meta.owners` list, copied from the care base's owner member rows and
rewritten when they change. Admission on a view base needs an addWriter signed
by one of them; care bases are unchanged. `src/shareProjection.js` builds the
`day:` entries per scope and is the only place care data turns into viewer
data. Owner devices refresh every active share after each item, log or name
change made on this phone and whenever the Today screen loads, writing only
rows that changed.
Wire amendments (additive): `share:meta` gains `owners`, `names` (daily scope
only), `alerts: { pills, graceMinutes }` (absent = off) and `revoked`. The
personal base row is `view:{profileId}:{shareId}` (the viewer's pubkey is not
known when the invite is made). The invite link carries its keys in the
`#fragment` plus `gid` and `topic`, which core needs to open the base.
Stopping a share writes `revoked` into `share:meta`, then closes the base and
drops it from the groups core reopens at start.
Rejected: a separate engine per base kind (two swarms and two corestores for
one person); keeping the base alive after revoke as PearPetal now does (the
approved wire says abandon it; an offline viewer therefore never sees "No
longer shared", which step 3 may revisit).

## 2026-11-29 - Only owner devices admit or remove care base writers
Tier: T3 (implements wire protocol sections 3b, 5 and 8, approved 2026-11-28)
Context: any Autobase writer can append addWriter, so a helper could have let a
third person into someone's care base. Core ignores revokeWriter unless the app
opts in.
Choice: `src/admission.js`, PearPetal's pattern keyed on PearCare's roles. An
addWriter or revokeWriter op counts only when it names a writer key, is bound
to this group and is signed by a current owner (a member row with role owner,
not removed). Helpers mint nothing. Wired into the engine in `src/bare.js`.
Checked on a real care base in tests (stranger-signed admission dropped,
owner-signed honoured) plus unit tests for each rejection.
Not yet: the owner's approval screen for a waiting helper and the fresh-base
move on helper removal; both belong to the sharing slice. A base with no owner
rows (a future view base) admits nobody until that slice adds its rule.

## 2026-11-29 - Movement items carry their own prompts
Tier: T2 (additive wire field)
Context: slice 1 rotated five built-in movement prompts; people need to pick
the ones that suit them and add their own.
Choice: an optional `moves` field on `item:` rows of type `move`: up to 20
distinct lines of at most 120 characters, stored as text so custom ones need no
lookup table. Absent or empty means the built-in five (`MOVES`). Older builds
ignore the field and keep their built-in prompts; LWW and signing unchanged.
Rejected: ids into the built-in list (custom prompts would need a second
field) and per-prompt rows (more writes for a short list).

## 2026-11-28 - The recovery phrase lives in the OS keystore
Tier: T2
Context: slice 1 kept the device-link mnemonic in localDb in plain text, as
PearPetal does. It is the whole identity and must not sit on disk before it is
ever shown to anyone.
Choice: the PearList design. The shell owns it in expo-secure-store (Android
Keystore, iOS Keychain, AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY): it hands it in at
boot with `device:provisionMnemonic` and stores a newly minted one from the
`deviceLink:mnemonic` event, which never reaches the WebView. A phrase found in
localDb is adopted and the row deleted. If secure storage cannot be read, the
personal base does not start that session (starting would mint a new identity).
Differs from PearList: PearCare writes personal rows during setup, so the local
mirror is written first and is enough for this phone; every mirrored row is put
into the personal base whenever it does start (`republishMirror`, LWW so a
repeat changes nothing). That also rebuilds the base if the keystore ever loses
the phrase.
Rejected: a worklet -> shell request path (a whole IPC direction for one
string, as PearList found).

## 2026-11-28 - Notification buttons are handled natively, with one owner
Tier: T2
Context: with the app closed, "Took it" and "Later" did nothing; the tap was
seen only at the next open, earlier taps were lost and "Later" never rang again
(spikes/reminders/FINDINGS.md).
Choice: native code owns every took/later tap, app alive or not. Android: a
subclass of expo-notifications' NotificationsService declared at a higher
priority, so expo routes every notification event to it; it handles our two
actions and passes everything else to expo. iOS: a NotificationDelegate added to
expo's NotificationCenterManager at launch. Both append the tap to a file queue,
dismiss the notification and schedule "Later" (+10 min) themselves. JS only
drains the queue into log: rows and no longer listens for responses.
Alternatives: register a listener on expo's NotificationManager (rejected: it
exists only once the React host is up, so a cold process never sees the tap);
our own BroadcastReceiver with our own action PendingIntents (rejected: would
mean building the notifications ourselves instead of through expo).
Consequences: depends on expo-notifications' receiver lookup
(findDesignatedBroadcastReceiver) and NotificationDelegate API; recheck both on
an expo-notifications upgrade. iOS compiles but is untested on a device.

## 2026-11-28 - Exact alarms: ask during setup, never USE_EXACT_ALARM
Tier: T2
Context: without the exact alarm permission Android may deliver a reminder up to
75% of its lead time late (spikes/reminders/FINDINGS.md); a missed pill matters.
On Android 14+ SCHEDULE_EXACT_ALARM is off on a fresh install.
Choice: declare SCHEDULE_EXACT_ALARM, explain it in plain words during setup and
open Android's "Alarms & reminders" page for the app; check it on every open and
show a warning banner while it is off. USE_EXACT_ALARM is blocked in the manifest.
Decided by Tim 2026-11-28.
Alternatives: USE_EXACT_ALARM (granted at install with no prompt; rejected,
Google Play allows it only for alarm and calendar apps).
Consequences: a person who skips the step gets late reminders until they turn it
on; the banner keeps telling them. Native check in plugins/with-android-exact-alarm.js.

## 2026-11-28 - Wire protocol v1 approved
Tier: T3
Context: PearCare needs data that works for one person on one phone and allows
own-device linking, helpers who can write, viewers and a seeder later.
Choice: proposals/2026-11-28-wire-protocol.md (PR #2): a device-link personal
base, one care base per profile (core group, owner and helper roles), one view
base per viewer. First implemented in the scaffold PR (slice 1). One addition
made there: every care-base row carries a `signer` field and is verified against
it, because a member row's `pubkey` names the member, not always the signer (an
owner writes a helper's row). The profile row in the personal base also keeps
core's `groupId` and `groupKey` (additive v1 fields) so the base can be rejoined.
Alternatives: see the proposal.
Consequences: data changes follow the proposal's compat rules (v: 1, additive
only). Sharing slices must add gated writer admission and revocation hooks.

## 2026-11-28 - One person first, profile chosen at setup, voices everywhere
Tier: T1 (product direction, no wire format yet)
Context: PearCare was catalogued in APP-IDEAS.md as a shared care log, with
infant as the first profile. An older person's idea (2026-11-27) for pills,
movement and protein reminders gave it a clearer first user.
Choice: PearCare works fully for one person on one phone; linking own devices
and sharing with other people are optional and added later. Setup asks what
kind of care is needed, and the chosen profile decides the options shown.
"Looking after myself" (an older person's own health) is built first; child,
pet and caring-for-someone-else follow on the same engine. Personality voices
are in every profile.
Alternatives: infant profile first (the old catalog plan; rejected, crowded
field and leans on sharing from day one); all profiles at once (rejected,
nothing would feel finished); voices only in the senior profile (rejected).
Consequences: the data must allow several profiles and later sharing from the
start, even though the first release shows one profile and no sharing is
required. Whether shared people can write is left to the T3 wire proposal.
