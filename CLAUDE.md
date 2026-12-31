# CLAUDE.md

Constitution applies. See `/home/tim/peerloomllc/CONSTITUTION.md` for risk tiers,
the proposal gate, the DECISIONS convention and the verify gate.

## Project overview

PearCare is a private care app: pill, movement and eating reminders in a voice
the person picks. No account, no server, no ads, no Google services. Plan in
`PLAN.md`; the approved T3 wire protocol is
`proposals/2026-11-28-wire-protocol.md` (follow it for any data change).

Same three layers as the rest of the suite:
- React Native (Expo 54) shell: `app/index.tsx`, reminder scheduling in
  `lib/reminders.ts`
- WebView React UI: `src/ui/` (built into `assets/app-ui.bundle` by
  `scripts/build-ui.mjs`)
- Bare worklet: `src/bare.js` on `@peerloom/core` and `@peerloom/device-link`

`.npmrc` sets `install-links=true` and `scripts/sync-peerloom-packages.js` runs
after every install, exactly as in PearPetal: `npm install` here copies the
current `../peerloom-core` and `../peerloom-device-link`. Never run
`npm install --ignore-scripts`.

## Status

Slice 1 (one person, one phone, no sharing UI):
- `src/careWire.js` - care base apply rules (pure decision + `applyCareOp`):
  `profile`, `member:{pubkey}`, `item:{itemId}`, `log:{yyyymmdd}:{itemId}:{slot}`,
  `about`. Rows signed with a `signer` field, LWW, tombstones, owner/helper roles.
- `src/deviceLink.js` - the personal base (`profile:{profileId}`,
  `pref:{profileId}`), mirrored into localDb under `personal:`. The recovery
  phrase is in the OS keystore, owned by the shell (`device:provisionMnemonic`
  at boot, `deviceLink:mnemonic` event out); never in localDb (DECISIONS
  2026-11-28).
- `src/careMethods.js` - IPC methods: `care:status`, `profile:create|update`,
  `pref:get|set`, `item:list|add|update|delete`, `log:mark` (optional `at`),
  `today:get`, `plan:get`, `care:select`, `share:list|create|revoke|refresh`, `follow:join|list|remove`,
  `help:create|list|approve|decline|remove|join|mine|leave`, `remind:set`, `device:*`,
  `donation:status|dismiss`. Item and log methods take an optional `care`
  (profile id); without it they act on the profile the app shows.
- `src/careRow.js` - which of two rows is the later one and `putRow`, the one way
  to write a care base row (`after`; no phone's clock is trusted). DECISIONS
  2026-12-29. A viewer's `member:` row is the exception: no extra fields there.
- `src/marks.js` - who marked a dose and when (`also`, `undone`, "marked twice"),
  names from `src/people.js`; `lib/twiceNotice.ts` shows the notice.
- `src/together.js` - pills of one person at the same set time are one reminder
  (`occ:{date}:all-{care}:{slot}`, `itemIds` in its data) and one card on Today.
  Each pill keeps its own `log:` row: a tap is queued once per pill, "Later" puts off
  all that are open, an answered one leaves the reminder without ringing.
  `test/reminderSync.test.js` runs `lib/reminders.ts` against a stand-in phone.
- `src/zone.js` - clock times in a named time zone. A profile entry's `zone` is
  null when its times are on this phone's clock (`zoneFor` in
  `src/careProfiles.js`). The shell tells the worklet the phone's zone with
  `phone:note` before every reminder sync; screens use `src/ui/dates.js`.
- `src/schedule.js` - pure plan -> occurrences, local time, DST safe.
  `dayOccurrences` is one day with its answers: a dose taken before its time was
  changed stays listed and counts for the nearest open new time.
- `src/voices.js` - PLACEHOLDER voice lines (Tim writes the real ones).
- `lib/reminders.ts` - rolling window of one-shot notifications, up to 14 days
  (at most 400 on Android, 60 on iOS for its 64 limit). What to set is decided in
  `src/reminderPlan.js` (pure): each dose, one second ring 30 minutes later for an
  unanswered pill (`again:`) and a daily "Open PearCare" for a week after the last
  one (`keep:open`). The first sync after a start, or after the alarms permission
  changed, hands every reminder to Android again. Reminders follow the phone's
  clock time after travel: calendar triggers on iOS
  (`followClock` in `modules/care-taps` takes out the zone expo stores), `CareZone` in
  `plugins/with-android-care-taps.js` on Android, app closed or not.
- "Took it" / "Later" are handled natively, with or without app code running:
  `plugins/with-android-care-taps.js` (a `NotificationsService` subclass that
  expo-notifications picks first, plus the `CareTaps` module) and
  `modules/care-taps` (iOS notification center delegate). The native side
  queues each tap in a file, dismisses the notification and schedules "Later"
  itself; `lib/taps.ts` drains the queue into `log:` rows on start, on every
  open and on a `CareTapsChanged` event (decision logic `src/tapQueue.js`).
  JS never listens for notification responses. On Android the same receiver shows
  pills missed in the last 6 hours when the phone starts. Debug builds only: a file
  `files/debug-later-ms` (via `adb shell run-as`) shortens "Later" for tests.
- `plugins/with-android-exact-alarm.js` - `ExactAlarm` native module
  (`canSchedule`, `openSettings`). SCHEDULE_EXACT_ALARM is requested in setup;
  USE_EXACT_ALARM is blocked (DECISIONS 2026-11-28).
- `src/admission.js` - only owner devices admit or remove care base writers
  (mintAddWriter / authorizeWriter / authorizeRevoke in `src/bare.js`).
- Viewer shares, owner side ("Can see", sharing slice step 1): view base rules
  in `src/viewWire.js` (`share:meta`, `member:`, `day:`; `applyCareOp` hands
  view base rows to it), the scope projection in `src/shareProjection.js`, the
  invite link grammar in `src/shareLink.js`, methods `share:list|create|revoke|refresh`
  in `src/careMethods.js` (personal base rows `view:{profileId}:{shareId}`),
  and Settings > Sharing in `src/ui/Sharing.jsx`.
- Viewer side ("Shared with me", sharing slice step 2): methods
  `follow:join|list|remove` in `src/follow.js` (personal base rows
  `follow:{shareId}`; the viewer's member row is written once the owner's
  admission arrives), the join screen and cards in `src/ui/Follow.jsx`, viewer
  alerts decided in `src/followAlerts.js` and scheduled as `see:` notifications
  by `lib/followAlerts.ts` inside the reminder sync. Invite links reach the UI
  through `shell:link:take` and the `link:invite` event (`app/index.tsx`,
  `app/+native-intent.tsx`); Android intent filters for
  `https://peerloomllc.com/care/see|help` and `pear://pearcare/see|help` are in `app.json`.
- Helpers ("Can help", sharing slice step 4): link grammar in `src/shareLink.js`
  (`/care/help#...`, 24 hours, single use), request and answer rules in
  `src/helpWire.js` (pure), the `pearcare/help/1` Protomux channel and the
  `help:*` methods in `src/helpers.js` (personal base rows
  `helper:{profileId}:{inv}` on the owner, `helping:{groupId}` on the helper),
  the profiles a phone can open in `src/careProfiles.js` (own plus helped,
  device-local active choice and `remind:local`), UI in `src/ui/Helping.jsx`.
  Helpers are admitted as non-indexers (`role: 'helper'` on the owner-signed
  addWriter, `src/admission.js`).
- Removing a helper (sharing slice step 5): `src/careMove.js` revokes them and
  moves the profile to a fresh care base (whole history copied, members who
  stay carried over, view bases refreshed), resumable from the local marker
  `local:move:{oldGroupId}`. Helpers who stay follow a `moved` row on the old
  base whose new keys are sealed to each of them, then rejoin over
  `pearcare/help/1` (`helpRejoin`). Pure rules in `src/moveWire.js`.
- A "Can help" link that is cancelled, declined or runs out unused also moves the care
  base (`endedLink` in `src/helpWire.js`, `endLinks` in `src/helpers.js`, on the tick of
  `src/ownDevices.js`). DECISIONS 2026-12-30.
- Own devices (sharing slice step 6): `src/ownDevices.js` links a second phone
  or tablet through device-link (groupPlugin, roster, removal) and admits it on
  the care base as an owner that indexes (member row plus owner-signed addWriter
  with `role: 'owner'`); on view bases it joins `share:meta.owners` and writes
  through core's pair hello. Personal rows `device:{pubkey}` (rules in
  `src/deviceWire.js`), link grammar `pearcare://pair?...` in `src/pairLink.js`,
  methods `device:startPairing|cancelPairing|consumePairLink|linkStatus|list|setNickname|remove`,
  UI in `src/ui/Devices.jsx` (Settings > Your devices) and the join screen. An own
  device follows a move through the personal profile row.
- Data copied from another phone: `init` fails with code `DEVICE_FILE` and the shell
  shows `src/ui/Copied.jsx` in place of the app; `shell:startOver` sets the copy
  aside (`store-copied`) and starts empty (DECISIONS 2026-12-29). Nothing goes into
  phone backups or a direct move (`plugins/with-android-backup-exclusion.js`,
  `modules/backup-exclusion`).
- `modules/local-network` makes iPhone ask for the local network at the first start.
- Only for this phone, owned by the shell: "Hide names on the lock screen"
  (`lib/hideNames.ts`, `reminderWords` in `src/voices.js`), "Lock the app"
  (`lib/appLock.tsx`, the cover in `app/index.tsx`), "Erase PearCare from this phone"
  (`shell:erase`). DECISIONS 2026-12-30.
- About page (`src/ui/About.jsx`); donations hidden on iOS by
  `SHOW_DONATIONS_IOS` in `src/ui/donations.js`.

iPhone invite links open the app when built with `PEARCARE_ASSOCIATED_DOMAINS=1`
(website AASA lists `/care/see` and `/care/help`).

- Profiles: one phone looks after several people (`ownProfiles` in
  `src/careProfiles.js`): myself, someone else, a pet, a child (a child has
  `stage` baby or older). Carer wording, Gave it, tasks and "Did it" notes
  (`src/didIt.js`), a 14-day history, whole-day viewers get a `tasks:` row.
  Proposals 2026-11-30 (caring for someone else, pet profile, child profile).
- The owner's own name is `pref:me` (`me:get|set`).
- Setup (`src/onboarding.js`, `src/ui/App.jsx` Setup, characters in
  `src/ui/Characters.jsx`): your name, who, their name, tour, stage or voice,
  notifications, alarms, share the care, all set.

- The blind relay (`src/relay.js`, PearList's): direct first, the relay only
  after the punch fails, "Connect anywhere" switch (device-local, on by default).
  Proposal 2026-11-30.
- Opt-in PeerLoom Seeder (`src/seeders.js`, Settings > Connection in
  `src/ui/Seeder.jsx`): personal row `seeders`, profile.seeders for helpers,
  per-viewer `seeder` on the `view:` row. DECISIONS 2026-11-30.

- Backup file: `src/backupFile.js` (the locked file, Argon2id and XSalsa20-Poly1305),
  `src/backup.js` (what is in it, opening it as a new care log signed by this phone,
  when Today asks for one), methods `backup:make|done|status|later|open`, `lib/backup.ts`
  (send, save, pick, the password in the secure storage), UI in `src/ui/Backup.jsx`.
  Messages of its errors are shown as they are. DECISIONS 2026-12-29.

Not built yet: showing the recovery phrase.

## Tests with several phones

`test/support/phones.js` runs each phone in its own process with its own clock
(`shift`), time zone (`tz`) and version of `src/` (`released('v1.0.2', dir)`).
Use it for anything about dates, zones or older versions.

## Canonical verify

`npm run verify` -> `node --test test/*.test.js && build:bare && build:bare:ios && build:ui`.
Do not merge red.

## Design

Follow `DESIGN.md` (Kitchen Note on the suite style) for every screen.

## Building and installing

`android/` and `ios/` are generated by `expo prebuild` and gitignored; native
changes go in `plugins/`. `scripts/android-debug-install.sh [<serial>]` builds
the bundles, prebuilds clean, assembles and installs the standalone debug APK
(`com.peerloom.pearcare.debug`, no Metro). For an emulator build pass
`ABIS=x86_64` (the default is arm64-v8a for phones). Boot an emulator with
`../pearlist/scripts/emu.sh Pixel_9a`.

iOS: `scripts/ios-dev-install.sh` builds on the Mac Mini and installs on the
iPhone SE over USB; `SIM=1` builds a standalone Release app for the
`PearCare-iOS27` Simulator instead. Drive the Simulator with
`SIM_NAME=PearCare-iOS27 BUNDLE_ID=com.peerloom.pearcare ../pearlist/scripts/sim-drive.sh`.

Release: `scripts/release.sh [vX.Y.Z]` (ported from PearPetal, shared steps in
`../peerloom-release/release-lib.sh`, settings in `scripts/app.conf`, secrets in
`scripts/.env`). It signs Android with the `pearcare` key and stops if the APK
has any other signature; `scripts/ios-appstore.sh` builds with
`PEARCARE_ASSOCIATED_DOMAINS=1` and stops if the Universal Links entitlement is
missing. `--check-versions` publishes nothing.

## Branch strategy

Feature branches (`feature/...`, `bugfix/...`), merged through a GitHub PR.
