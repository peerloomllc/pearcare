# Wire protocol - PearCare v1

**Status**: Open questions answered by Tim 2026-11-28 (see the end). Approval
per Constitution §3 = Tim merges this proposal. No code exists and no peers exist, so v1 is the forward-compat floor.

**Goal**: Define how PearCare stores, links and shares care data so that it
works fully for one person on one phone, and so that linking own devices,
sharing with family ("Can see" or "Can help") and an opt-in seeder can be
turned on later without changing the data.

**Tier**: T3. New protocol, new pairing surfaces, key management (mnemonic
identity) and the first share in the suite where someone other than the owner
can write. Built on `@peerloom/core` and `@peerloom/device-link`.

**Inputs**: `PLAN.md`, `DECISIONS.md` 2026-11-28, and Tim's answers of
2026-11-28: sharing has two roles (See and Help), recovery is optional and
lives in Settings and the PeerLoom Seeder is supported from the start, off by
default.

---

## The design in brief

Three kinds of base, each its own Autobase with its own encryption key:

1. **Personal base** (device-link). One per person. Replicated only across
   that person's own devices. Holds the list of their profiles and their own
   settings that should follow them to a new phone.
2. **Care base**. One per profile (myself, a child, a pet). Holds the care plan
   (pills, movement, eating) and the log of what was done. Writers are the
   owner's own devices and anyone given **Can help**.
3. **View base**. One per **Can see** person per profile. Holds only what the
   owner chose to show that person. Only the owner's devices write to it. The
   viewer never gets the care base key.

With no sharing turned on, a person has a personal base and one care base,
both on one phone, and nothing is announced to anyone except their own devices.

Why two sharing shapes: a helper has to edit the real plan (an adult child
entering a parent's pills), so they must be inside the care base. A viewer
should see "took morning pills" without seeing weight or notes, and the only
way to keep data from a peer is to never give them the key. This is PearPetal's
proven shape (private base plus owner-written projection) with a writer role
added.

---

## Scope

In scope:
- The three base kinds, how each is created, encrypted, found and joined.
- Invite grammars: own-device link, helper invite, viewer invite.
- Hyperbee keys and apply rules for each base kind.
- Member roles and who may add, change or remove them.
- How each device turns the plan into reminders.
- Recovery, backup file and the opt-in seeder at the level the data needs.

Out of scope for v1:
- Profiles other than "Looking after myself" in the UI. The data carries a
  profile kind from the start so child, pet and someone-else profiles are
  additive.
- Alerts to family when a dose is missed. Possible later without a server
  (the family member's phone can see the plan and the log), but not in v1.
- Photos, documents and free-text notes shared with viewers.
- Health platform import (Apple Health, Health Connect).
- Medical advice of any kind. Reminders and general tips only.

---

## Compat

No prior peers. Every replicated row carries `v: 1`. Additive changes within
v1 (new optional fields, new row families) are free. A new required field or a
change to apply rules bumps to `v: 2` with translation in the apply step. The
base keys and encryption keys are the breaking layer under the rows: changing
them is a migration to new bases, not a version bump.

---

## Design

### 1. Identity

- `@peerloom/device-link` provides the person's identity: a SLIP-48 mnemonic
  root, created silently at first open. Setup never shows the phrase.
- Rows in care and view bases are signed with `@peerloom/core`'s per-device
  keypair, the same "coexist" shape PearPetal and PearList use
  (`pearpetal/proposals/2026-07-12-adopt-device-link.md`). Each device is a
  separate writer and a separate member row.
- The owner's devices are tied together by the personal base, so the app can
  show "Mom's phone" and "Mom's tablet" as one person.

### 2. The bases

**Personal base**: device-link's personal Autobase, namespaced `personal`.
Created at first open. Own devices join through device-link pairing (§3a).

**Care base** (`care:{profileId}`): a core group, created when the person
finishes the first setup question. Encrypted with a random 32-byte key made at
creation. The creating device is the bootstrap writer. Own devices are added
through device-link's `groupPlugin` (the PearList shape: linking a device
makes it a writer on every care base the person owns). Helpers are added
through a helper invite (§3b).

**View base** (`view:{profileId}:{viewerPubkey}`): a core group created when
the owner invites a viewer. Its own random 32-byte encryption key, not derived
from anything else. Owner devices write; the viewer is admitted as a writer at
the Autobase layer only so their identity is bound, and every viewer-authored
row except their own `member:` row is rejected (§5).

### 3. Invites

All links use the `/care/` path prefix on `peerloomllc.com`, with a
`pear://pearcare/...` fallback scheme.

**a. Own-device link** (device-link pair link)
```
pear://pearcare/pair?...   (device-link's pair link grammar)
```
- Shown as a QR between two of the person's own devices, never forwarded.
- Hands over the identity, so it is short-lived (10 minutes) and single use.
- After pairing, `groupPlugin` admits the new device to every care base and
  every view base the person owns.
- Amended 2026-11-29 (sharing slice step 6), grammar in `src/pairLink.js`:
  ```
  pearcare://pair?topic={hex}&handshake={hex}&identity={hex}&expires={ms}
  pear://pearcare/pair?...   (same fields)
  ```
  device-link's pair link fields. The showing device builds the link with
  `expires` at most 10 minutes ahead and ends the pairing session then (the
  library's own session is 15 minutes); the library ends it after one device
  links. A phone that already has its own profile refuses the link.
- Amended 2026-12-30: the link carries `&v=2`. The showing device asks before it
  hands anything over, and both devices show the same six digits (device-link's
  `confirmLink`). A link or a device without it is refused.
- Admission (amended 2026-11-29, `src/ownDevices.js`): during the handshake
  `collectGroups` hands the new device the keys of the own care base (the one
  `profile:{profileId}` names now) and every view base still shared, each with
  its signed personal row, which the new device keeps (LWW, so an older row
  arriving later through the personal base does not win), and `seedGroups`
  mounts them. The new device then
  writes a self-signed personal row `device:{pubkey}` naming its writer key on
  each (section 4) and device-link's `deviceGroupWriter` op. An owner device
  that sees the row writes, on the care base, the device's `member:` row
  (role `owner`, with `writerKey`) and then an owner-signed `addWriter` with
  `role: 'owner'`, which makes it an indexer (section 5). On a view base it
  rewrites `share:meta.owners` from the care base's owner rows; the device's
  writer there comes from core's pair hello, as a viewer's does, and never
  indexes.
- Removing a device (amended 2026-11-29): an owner device marks its care base
  member row removed and appends `revokeWriter` for its writer key, revokes
  its writer on every view base (it leaves `share:meta.owners` on the next
  refresh), writes `device:{pubkey}` as removed and calls device-link's
  `removeDevice` (roster hidden, personal base writer revoked; when that leaves
  one device, device-link moves the personal base to a fresh one and every
  personal row is put there again). A removed device is never admitted again.
  It keeps what it already has and, while the app is on it, can still receive
  new entries; the UI says so.

**b. Helper invite** (Can help)
```
https://peerloomllc.com/care/help?base={hex(careBaseKey)}&enc={hex(careEncKey)}&inv={hex(inviteId)}&owner={hex(pubkey)}&ts={issuedMs}
```
- Gives full read access to the care base, so the app says so plainly before
  making it: "They will see everything in this profile and can change it."
- Single use (`inv`) and short-lived (24 hours). A second join with the same
  `inv` is rejected.
- Admission needs the owner's confirmation: the joiner appears as "waiting"
  and an owner device must approve before core's `addWriter` runs
  (the gated admission PearPetal adopted, `2026-07-09-addwriter-gating.md`).
  Until then the joiner can read nothing new beyond what the link already
  allows, and can write nothing.
- Amended 2026-11-29 (sharing slice step 4), grammar in `src/shareLink.js`:
  ```
  https://peerloomllc.com/care/help#base={hex}&enc={hex}&gid={groupId}&topic={hex}&inv={hex(16 bytes)}&owner={hex}&ts={issuedMs}
  pear://pearcare/help#...   pearcare://help#...   (same fields)
  ```
  The fields ride in the `#fragment` and carry `gid` and `topic`, as the
  viewer link does. The joining phone refuses a link older than 24 hours.
- Asking (amended 2026-11-29, rules in `src/helpWire.js`): core's pair hello
  carries only a writer key, so the joiner sends the owner's device a signed
  request on a Protomux channel `pearcare/help/1` (id = the care base's group
  id) over the swarm connection core already has:
  `{ type: 'helpRequest', groupId, inv, writerKey, pubkey, displayName, ts, v: 1, sig }`,
  signed by the joiner's `pubkey`. The owner's device answers
  `{ type: 'helpAnswer', groupId, inv, state, pubkey, ts, v: 1, sig }` with
  state `waiting | approved | declined | expired | used | gone`. The first
  valid request binds the invite (`inv`) to that joiner; any other pubkey or
  writer key with the same `inv` gets `used`; a request after 24 hours gets
  `expired`. A request that arrived in time stays waiting until the owner
  answers. Nothing is written to the care base before approval.
- Approval: an owner device writes the helper's `member:` row (role
  `helper`, with `writerKey` and `inv`), then appends an owner-signed
  `addWriter` op carrying `role: 'helper'`. After a move (section 8) a helper
  who stays rejoins with a `helpRejoin` message instead, no invite. On a care base core's pair hello
  path admits only a writer key named on a current member row, so anyone else
  with the link is declined there too.

**c. Viewer invite** (Can see)
```
https://peerloomllc.com/care/see#base={hex(viewBaseKey)}&enc={hex(viewEncKey)}&gid={groupId}&topic={hex(groupKey)}&owner={hex(pubkey)}&ts={issuedMs}
```
- Amended 2026-11-29 (sharing slice step 1): the fields ride in the
  `#fragment`, so a browser that opens the link never sends the keys to
  peerloomllc.com, and the link also carries `gid` (the core group id) and
  `topic` (the core group key the swarm topic comes from), which core needs to
  open the base. `pear://pearcare/see#...` is the fallback. A link carrying a
  helper or care base field (`inv`, `careBaseKey`, `careEncKey`) is refused.
  Grammar in `src/shareLink.js`.
- Carries the view base only. The absence of the care base key is the privacy
  boundary.
- What the viewer sees is set by the scope the owner chose (§6), enforced by
  what owner devices write, not by the viewer's app.

### 4. Hyperbee keys

**Local only (never replicated):**

| Key | Value |
| --- | --- |
| `identity` | core per-device keypair |
| `remind:local` | `{ [profileId]: { on: boolean, quietStart?, quietEnd? }, updatedAt }` whether THIS device rings for each profile |
| `schedule:cache` | the OS notification ids this device scheduled, so they can be cancelled |

**Personal base (own devices):**

| Key | Value |
| --- | --- |
| `profile:{profileId}` | `{ profileId, kind, careBaseKey, careEncKey, groupId, groupKey, createdAt, archived?, movedFrom?, v: 1, sig }`. `groupId` and `groupKey` are what core needs to reopen the base. After a move (section 8) the keys are the new base's and `movedFrom` names the old one |
| `pref:{profileId}` | `{ voice: 'caring'|'nagging'|'snarky'|'plain', textSize?, updatedAt, v: 1, sig }` |
| `view:{profileId}:{shareId}` | `{ shareId, profileId, viewBaseKey, viewEncKey, groupId, groupKey, scope, names?, alerts?, label?, link, createdAt, revoked?, revokedAt?, v: 1, sig }` the owner's list of viewers. Amended 2026-11-29: keyed by `shareId` (the view base's group id) because the viewer's pubkey is not known when the invite is made |
| `follow:{shareId}` | `{ shareId, groupId, groupKey, viewBaseKey, viewEncKey, owner, displayName, ownerName, joinedAt, removed?, removedAt?, v: 1, sig }` the shares this person follows (viewer side). Added 2026-11-29 (sharing slice step 2). `ownerName` is a copy from `share:meta` so the card keeps a name if the base never opens again. Removing writes `{ shareId, removed: true, removedAt }` so another device cannot bring it back by LWW |
| `helper:{profileId}:{inv}` | `{ inv, profileId, groupId, label, createdAt, expiresAt, link, state: 'open'|'waiting'|'approved'|'declined'|'removed', request?: { pubkey, writerKey, displayName, requestedAt }, approvedAt?, endedAt?, v: 1, sig }` the owner's helper invites (§3b). Added 2026-11-29 (sharing slice step 4) |
| `helping:{groupId}` | `{ groupId, groupKey, careBaseKey, careEncKey, owner, inv, ts, displayName, joinedAt, answer?, answeredAt?, removed?, removedAt?, movedFrom?, alsoFrom?, movedTo?, v: 1, sig }` the people this person helps or asked to help. Added 2026-11-29. Leaving writes `{ groupId, removed: true, removedAt }`. Amended 2026-11-29 (step 5): after following a move the row for the new base carries `movedFrom` (the old group id; `alsoFrom` lists older ones if a second move came first) until this phone can write there; the old row then becomes `{ groupId, removed: true, removedAt, movedTo }` |
| `device:{pubkey}` | `{ device, writers: { [groupId]: writerKey }, linkedAt, v: 1, pubkey, updatedAt, sig }` one of the person's devices (`pubkey` = `device`, its core identity key) and its writer key on each care and view base it has mounted. Removal writes `{ device, removed: true, removedAt }` signed by the removing device. Added 2026-11-29 (sharing slice step 6, `src/deviceWire.js`) |
| `seeders` | `{ list: [...], updatedAt, v: 1, sig }` seeders this person chose (§9) |

**Care base (owner devices and helpers):**

| Key | Value |
| --- | --- |
| `profile` | `{ kind: 'self'|'child'|'pet'|'other', name, createdAt, updatedAt, v: 1, sig }` singleton |
| `member:{pubkey}` | `{ pubkey, role: 'owner'|'helper', displayName?, addedBy, addedAt, updatedAt, removed?, writerKey?, inv?, v: 1, sig }`. `writerKey` (the helper's Autobase writer key on this base) and `inv` (the invite they came with) added 2026-11-29, owner-written; a member's own displayName update must keep both unchanged |
| `item:{itemId}` | `{ itemId, type: 'pill'|'move'|'eat'|'check', name, detail?, schedule, active, moves?, updatedAt, deleted?, by, v: 1, sig }` a thing in the care plan. `moves` (added 2026-11-29, `move` items only): up to 20 prompt lines that take turns; absent means the built-in ones |
| `log:{yyyymmdd}:{itemId}:{slot}` | `{ status: 'done'|'skipped', at, by, updatedAt, deleted?, v: 1, sig }` one row per reminder occurrence |
| `about` | `{ weightKg?, heightCm?, updatedAt, v: 1, sig }` singleton, optional. Checked from 2026-11-30 (proposals/2026-11-30-check-about-row.md): `weightKg` above 0 and at most 1000, `heightCm` above 0 and at most 300, each a finite number when present |
| `moved` | `{ from, movedAt, keys: { [pubkey]: sealedHex }, updatedAt, v: 1, signer, sig }` singleton, owner only. Added 2026-11-29 (section 8): the profile moved to a fresh care base. `keys` has one libsodium sealed box per member who stays, sealed to that member's identity key (X25519 from Ed25519), opening to `{ from, to, groupKey, careBaseKey, careEncKey, for }`. Nothing about the new base is in the clear |

`schedule` is `{ times: ['08:00', '20:00'], days?: [1..7], afterDone?: { value, unit, firstAt? }, start?, end? }`
in the profile's local time. `afterDone` (added 2026-12-12, `proposals/2026-12-12-repeat-after-done.md`)
repeats a chosen interval (`minutes`, `hours`, `days` or `weeks`) from the latest
completion (`log:` row with `adhoc: true` and `at`), requiring `times: []` so
older peers accept the row unchanged. `slot` is the scheduled time (`0800`), the
completion minute (`hhmm` with `adhoc: true`) or `x` for an unscheduled entry.
Keying the log by occurrence means two devices (or the owner and a helper)
marking the same 8:00 pill write the same key and settle by last-writer-wins,
with no duplicate.

Amended 2026-12-29 (DECISIONS, three entries), all additive; versions before it
store these fields and do not use them:
- Every row on a care base, and an owner's rows on a view base, carry `after`:
  the date of the row they were written over, 0 when there was none (section 5).
- `log:` rows hold the marks of several people: the first in `at` and `origBy`
  (or `by`), the others in `also: [{ by, at }]`. `undone: [{ by, at }]` lists the
  marks taken back, also on a tombstone. At most 8 each. A device keeps its own
  marks for two days as `local:mark:{log key}` and adds one back when the row
  lost it without `undone` naming it (`src/marks.js`).
- `item:` rows carry `since`: when their times or `active` last changed. A pill or
  task without an answer an hour after its time is "Not marked", from then on.
- `profile` carries `zone` ('Europe/London'): the clock the times are on
  (`src/zone.js`). `share:meta` has a copy.
- An owner device's own `member:` row has `displayName` on the record of someone
  they look after, so helpers see who marked something.

`itemId` is random (`ids` module). Dates are fixed-width so scans come back in
order.

`item:` and `log:` rows may carry `origBy` (added 2026-11-29): when a move
copies a row whose writer does not come along (the removed helper), an owner
device signs it again with `by` set to itself and `origBy` keeping who first
wrote it.

Local only, added 2026-11-29: `local:move:{oldGroupId}` on the owner device
that runs a move, `{ from, profileId, removed, state: 'copying'|'waiting', to,
stay, pending, startedAt, movedAt }`, so a move cut short finishes on the next
start.

**View base (owner devices write):**

| Key | Value |
| --- | --- |
| `share:meta` | `{ ownerName, profileKind, scope, names?, owners: [pubkey], alerts?, createdAt, revoked?, revokedAt?, updatedAt, v: 1, signer, sig }` singleton |
| `member:{pubkey}` | viewer's self-signed `{ pubkey, displayName?, updatedAt, v: 1, signer, sig }` |
| `day:{yyyymmdd}` | `{ date, entries: [{ label, type: 'pill'|'move'|'eat', slot, status: 'done'|'skipped'|'open', at? }], updatedAt, v: 1, signer, sig }` |

Added 2026-11-29 (sharing slice step 1), all additive and owner-written:
- `owners`: the care base's current owner device pubkeys (the list section 5
  checks against).
- `names`: `daily` scope only, true when the owner chose to show pill and
  check-in names. Absent means no names.
- `alerts: { pills: true, graceMinutes: 120 }`: "tell them if a pill is not
  marked". The viewer's phone schedules its own local notification at each
  pill time plus `graceMinutes` (15 to 720) and cancels it when a `day:` entry
  shows the pill done or skipped. Absent means off.
- `revoked`, `revokedAt`: the share has ended (section 8). Written once, never
  undone.
- `day:` entries: `status: 'open'` is "not yet", never "missed". `at` is when
  it was marked, present once marked. In `pills` scope one entry stands for
  every pill due at that time (label "Morning pills"): `open` while any is
  unmarked, `skipped` only if all were skipped, otherwise `done`.

`day:` rows are built by owner devices from the care base and contain only
what the scope allows. Raw `item:`, `log:` and `about` rows never appear in a
view base.

### 5. Apply rules

**Care base:**

- LWW, amended 2026-12-29: a row's place is the later of `updatedAt` and `after`
  plus 1, at most 2100-01-01; the higher one counts, equal ones go by signature
  (`src/careRow.js`). The reading device's clock plays no part. An owner's
  `removed: true` counts over a row the member signed themselves.
- `profile`: owner role only. LWW on `updatedAt`.
- `member:{pubkey}`:
  - Adding, changing a role or setting `removed`: owner role only.
  - A member may update only `displayName` on their own row.
  - The bootstrap device is `owner` from creation. Devices added through
    `groupPlugin` are written as `owner` by an existing owner device.
  - Helpers can never write `role: 'owner'`, so a helper cannot promote
    themselves or remove the owner.
  - Setting `removed` also drives core's `revokeWriter` through
    `authorizeRevoke` (owner role only).
  - Amended 2026-11-29: `writerKey` must be 64 hex and `inv` 32 hex when
    present; a non-owner updating its own row must keep both unchanged.
- Writer admission (amended 2026-11-29): an `addWriter` counts only when an
  owner device signed it (`src/admission.js`). One with `role: 'helper'`
  (inside the signature) admits a writer that does NOT index, so a helper's
  phone being off never holds up the owner's log; any other admission keeps
  core's default, so care bases made before this are unchanged.
  Amended 2026-11-29 (step 6): an own device is admitted with
  `role: 'owner'` and indexes, so a lost phone can be revoked while another
  own device still signs. `helpRejoin` after a move carries the member's role
  the same way.
- `item:` and `log:`: owner and helper roles. LWW on `updatedAt`. `deleted:
  true` is a tombstone; a newer non-deleted write un-deletes, the suite rule.
  `by` must equal the signing pubkey.
- `about`: owner and helper roles (a helper sees it anyway).
- `moved` (added 2026-11-29): owner role only, shape checked
  (`src/moveWire.js`), LWW.
- `origBy` (added 2026-11-29), when present on `item:` or `log:`, must be 64 hex.
- Any row from a pubkey with no current member row, or a removed one, is
  ignored.

**View base:**

- `share:meta` and `day:`: owner devices only (a pubkey listed as `owner` in the
  care base the view comes from, checked through the signed owner device list
  copied into `share:meta` at creation and kept current by owner devices).
- The first `share:meta` must list its own signer in `owners`; after that
  only a listed owner may write it. Once `revoked` it stays revoked and no
  further `day:` rows are accepted.
- `member:{pubkey}`: self-written by that pubkey only, `displayName` only.
- Everything else from the viewer is rejected.
- Writer admission: the viewer becomes an Autobase writer only through an
  addWriter op signed by a pubkey in `share:meta.owners` (`src/admission.js`).
  An ended share admits nobody.

All rows are canonical-JSON signed and checked in apply before the view is
updated (`@peerloom/core` `records`). Until 2026-12-29 `updatedAt` more than 5
minutes in the future by the local clock was rejected.

### 6. What a viewer sees (scope)

Chosen per viewer when the invite is made:

| Scope | Shows |
| --- | --- |
| `pills` | Each pill time as "Morning pills: taken / not yet / skipped". No pill names. |
| `pills-named` | The same with pill names. |
| `daily` | Pills (named or not, the owner picks) plus movement and eating check-ins. |

Weight, height and the full plan are never in a view base in v1. Widening a
scope makes a new view base and a new invite; narrowing or revoking is §8.

### 7. Reminders

- Each device turns the care plan into OS-scheduled local notifications. There
  is no server and no push. Scheduling is shell-side; the worklet tells the
  shell what to schedule after every plan change it applies.
- Only devices with `remind:local[profileId].on` ring. The first owner device
  is on. A newly linked own device asks. Amended 2026-11-29 (step 6): a newly
  linked own device rings too, without asking (absent `remind:local` means on
  for the own profile); Settings > Your devices has "Ring on this phone" to
  turn it off on that device. A helper's device is off by default,
  since the helper is not the one taking the pills, and the helper can turn it
  on for their own phone.
- Amended 2026-11-29: on a helper's phone `remind:local` is keyed by the care
  base's group id (the helper has no `profileId` for it). Its reminders name
  the person plainly ("Time for Rose's heart pill.") and use no voice.
- "Took it" on any device writes the `log:` row; every other device cancels
  that reminder when the row arrives.
- Voice lines are app constants keyed by profile kind, reminder type and voice.
  The chosen voice is in `pref:{profileId}`. No lines cross the wire.
- How exact alarms behave on Android (battery saving, the TCL against stock
  Android) and what iOS allows is the reminder spike in `TODO.md`. This
  proposal fixes only the data the scheduler reads.

### 8. Removing people and its limits

**Viewer**: mark `revoked` in the personal base, stop announcing that view
base and abandon it (PearPetal's rule). A new share makes a fresh base and key.
First the owner device writes `revoked: true` into `share:meta` (added
2026-11-29), so a viewer connected at that moment can show "No longer
shared". A viewer offline then never gets it, because the base is abandoned
straight after.

**Helper**: an owner device sets `removed` on their member row, which drives
`revokeWriter`. Their later writes are ignored.

What removal cannot do, and the UI must say plainly: take back what the person
already copied. A removed helper still holds the care base key, so they could
keep reading new data replicated to them until the base is moved. So removing
a helper always starts fresh: owner devices create a new care base with a new
key, copy the current plan and log into it, re-admit the remaining owner
devices and helpers, update `profile:{profileId}` in the personal base, then
abandon the old one. View bases are rebuilt from the new care base. The removed
helper keeps whatever they had copied before removal, and the UI says so.

Amended 2026-11-29 (sharing slice step 5, `src/careMove.js`, rules in
`src/moveWire.js`). The owner device that taps Stop helping:

1. writes a local marker `local:move:{oldGroupId}`, then marks the helper's
   member row removed and appends the revokeWriter (as before);
2. creates the new care base (new key, new encryption key) and keeps its keys
   in the marker;
3. writes member rows there: itself as the bootstrap owner, then every other
   owner device and every helper who stays, with their `displayName` and
   `inv` and no `writerKey` (their writer key on the new base is new);
4. copies `profile`, every `item:`, every `log:` (the whole history) and
   `about`. A row whose signer stays is copied as it is; any other row is
   signed again by this device with the same fields and `updatedAt`, `by` set
   to itself and `origBy` keeping the first writer;
5. points `profile:{profileId}` at the new base, copies again whatever was
   written to the old base meanwhile, moves approved invite rows to the new
   group id and ends open or waiting invites (their links hold the old keys);
6. writes the `moved` row on the old base, sealed to each member who stays,
   and sends it over `pearcare/help/1` (id = old group id) to every peer on
   that channel and again to each one that opens it later;
7. keeps announcing the old base, so a helper who was offline finds it and
   gets the pointer (until 2026-12-30 it was joined client only, and a helper
   who opened the app second could wait 10 minutes);
8. refreshes every view base from the new care base (same view bases, same
   viewers, no new invites);
9. drops the old base (closes it, removes it from `groups:joined`) once every
   member who stayed has a `writerKey` on the new base, is no longer a
   member or a year has passed (30 days until 2026-12-30). Rows that reach the
   old base meanwhile are copied first.

Since 2026-12-30 the same move also runs when a "Can help" link ends without
letting anyone in: cancelled or declined (at once), or run out (the next time
PearCare runs on the device that made it, any own device after an hour). It waits
while another link for the same base is open or someone waits for an answer. The
old base is then kept until the ended link's 24 hours are over, so whoever opens
it is told it was cancelled. The personal `profile:` row and the helper's
`helping:` row name older bases in `alsoFrom`, so a phone that was off during
several moves copies its own rows from each of them.

Each step skips what is already done, so the marker lets a killed app finish
the move on the next start. Until step 5 the old base is the one in use and
still works; from step 5 on, the new one.

A member who stays sees `moved` (replicated on the old base, or over the
channel), checks that an owner of the old base signed it, opens its box,
mounts the new base and sends, on `pearcare/help/1` with id = the new group
id:

```
{ type: 'helpRejoin', groupId, writerKey, pubkey, ts, v: 1, sig }   signed by pubkey
```

An owner device on the base in use admits it only if that base carries a
current member row for `pubkey` with no `writerKey` (or the same one): it
writes the `writerKey` into the row (owner-signed) and appends the
owner-signed addWriter, `role: 'helper'` for a helper. It answers with the
usual `helpAnswer` (`approved`, `used` for a different writer key, `gone` for
no row). No invite and no owner tap. Once the phone can write there it copies
its own rows the old base has and the new one lacks (marked while offline),
moves its active profile and `remind:local` entry to the new id, writes the
old `helping:` row as moved and drops the old base.

The removed helper can read the `moved` row but holds no box in it, is not a
member of the new base and is never sent the new keys any other way, so it
cannot mount the new base. Its rows on the old base after removal were already
ignored; it receives nothing written after the move.

Amended 2026-11-29 (sharing slice step 6): another own device follows a move
through the personal base instead of the `moved` row. `profile:{profileId}`
now names the new base, so it mounts it, names its new writer key in its
`device:{pubkey}` row and an owner device on the new base writes that key into
the member row the move carried over and appends the owner-signed addWriter
(`role: 'owner'`). Until it can write there it keeps using the old base; then
it copies its own rows the old base has and the new one lacks and drops the old
base. That writer key in the member row is also what lets the moving device drop
the old base (step 9 above).

### 9. Swarm topics and seeders

- Every base's topic is `blake2b(baseKey)` (core standard), with the encryption
  key kept separate so a blind seeder can hold the data without reading it.
- The personal base is announced only by own devices. A care base is announced
  by its members' devices. A view base by owner devices and its viewer.
- No global topic and no directory.
- Seeders: off by default. In Settings the person can pair a PeerLoom Seeder
  they choose, after one plain warning about what its owner can see (that the
  bases exist and grow, and device addresses, but not the data). The chosen
  seeders are listed in the personal base `seeders` row and back up the
  personal base and the person's care bases through core's `seeding` module.
  A view base is backed up only if the owner turns it on for that viewer,
  which lets family get check-ins when the owner's phone is off.
- Whether the app name is sent to the seeder: same switch as PearPetal, default
  on (DECISIONS 2026-10-14 there).

### 10. Recovery and backup

Per Tim's answer: setup never asks. In Settings:

- **Recovery phrase**: device-link's mnemonic, shown on request with a plain
  explanation. Restoring it on a new phone recovers the personal base and,
  through it, every care base, as long as some copy still exists (another own
  device, a helper's device or a seeder).
- **Backup file**: JSON export of every profile's plan and log, optional
  password (PearPetal's Argon2id + secretbox format,
  `2026-07-10-encrypted-backups.md`). Saved where the person chooses, never
  uploaded.

A helper's device or a second own device already holds a full copy, so for
many people a lost phone loses nothing even without the phrase.

---

## Verify

- `node --test` round trips for the three invite grammars, including stale
  `ts`, reused `inv`, missing fields and a viewer link that carries any care
  base field.
- Apply rule tests:
  - helper cannot write `role: 'owner'`, change another member or `profile`;
  - removed member's rows are ignored;
  - viewer-authored rows other than its own `member:` are rejected;
  - `day:` rows in a view base never carry weight, height or fields outside
    the scope;
  - two writers marking the same `log:` occurrence settle to one row.
- Reminder plan tests: a plan with times and days produces the expected
  occurrences across a daylight saving change.
- One-phone smoke: set up "Looking after myself" with no network and confirm
  every feature works.
- Own-device smoke: link a second device, confirm it joins every care base and
  asks before ringing.
- Helper smoke (emulator plus the TCL, rule 15): helper joins, owner approves,
  helper adds a pill, the owner's phone schedules it; owner removes the helper
  with "start fresh" and the helper stops receiving data.
- Viewer smoke: each scope shows only what it should; revoke stops updates.
- Seeder smoke: with the owner's phone off, a viewer gets the day's check-ins
  through a paired seeder.

`npm run verify` is defined in the app's `CLAUDE.md` when it is scaffolded,
matching PearPetal and PearList.

## Rollback

Unshipped, so rollback is a code revert until the first public build. After
that, row changes need `v: 2` translation, and key or base changes need a
migration to new bases.

## Open questions

All answered by Tim 2026-11-28, each as recommended:

1. **Helper removal starts fresh: yes, always.** Removing a helper moves the
   profile to a new care base (§8). No separate button.
2. **Helpers inviting others: no.** Only owner devices add helpers and
   viewers. Enforced in apply: `member:` rows with a new pubkey are accepted
   only from owner role.
3. **Helper reminders: yes, off by default.** A device-local switch on the
   helper's phone (§7). No wire change.
4. **Profiles in the first release: one.** Only "Looking after myself" is
   built, so the UI shows one profile. The data allows several from v1, so
   adding the picker later needs no migration.
