# PearCare - Decisions

Append-only, newest on top. Per Constitution §4.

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
infant as the first profile. A senior friend's idea (2026-11-27) for pills,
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
