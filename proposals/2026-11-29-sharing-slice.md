# Sharing slice: plan

Status: approved by Tim 2026-11-29 (answers at the end). Builds on the approved wire protocol
(`2026-11-28-wire-protocol.md`); no wire change is planned here beyond what it
already specifies. Each step below is its own PR, checked on two devices
(emulator plus the TCL, CLAUDE.md rule 15) before the next starts.

## What the person gets

- **Can see** (viewer): a family member gets a read-only daily view: "Morning
  pills: taken at 8:05", "Movement: done", in the scope the owner picks (pills
  without names, pills with names, or the whole day). They never see the plan,
  weight or anything else.
- **Can help** (helper): a carer or partner gets the full profile and can mark
  things taken and edit the plan. The owner approves them before they can see
  anything new or change anything.
- **Stop sharing**: one tap per person. For a viewer the share ends. For a
  helper the profile moves to a fresh private copy so they stop getting new
  information; the app says plainly they keep what they already saw.

## Steps

1. **Can see, owner side.** Settings > Sharing > "Let someone see my day":
   pick the scope, PearCare creates the view base (`view:{profileId}:...`),
   writes `share:meta` and keeps `day:` rows current from the care base on
   every change and on open. Invite as a link and a QR (suite pattern), sent
   with the phone's share sheet.
2. **Can see, viewer side.** Opening the link installs-or-opens PearCare. The
   welcome screen gets "Someone shared their day with me": no setup, no
   profile, straight to a "Shared with me" screen (Kitchen Note card per
   person, today's pills and check-ins, last updated time). A person can also
   follow someone from inside their own PearCare (a "Shared with me" tab row).
3. **Stop sharing a view.** Owner: Sharing list > person > Stop. Marks it
   revoked in the personal base, stops announcing, abandons the base (PearPetal
   rule). Viewer sees "No longer shared" and can remove the card.
4. **Can help, invite and approval.** Owner: "Let someone help". Helper
   invite link (24 hours, single use, plain warning that they will see
   everything). The joiner shows as "Waiting" on the owner's Sharing list with
   Approve / Decline; Approve mints the owner-signed admission (PR #18) and the
   helper's `member:` row. The helper gets the person's Today as a second
   profile in their app (a profile switcher appears only when there is more
   than one). Helper reminders: device-local switch, off by default.
5. **Remove a helper.** Owner: Stop helping > confirm (with the "they keep
   what they saw" wording). Revoke their writer, then move to a fresh care
   base: copy plan and log, re-admit the other owner devices and helpers,
   update `profile:{profileId}`, rebuild view bases, abandon the old base.
   The riskiest step; it gets its own tests (two engines, data intact,
   removed helper's later writes ignored).
6. **Own devices (device linking).** Link a second phone or tablet of your
   own through device-link pairing (QR), the suite flow. Listed here because
   step 5 must re-admit linked devices; it can move earlier if wanted.

Seeders (opt-in backup boxes) stay a separate item after this slice.

## Testing

Two peers per rule 15: the emulator as one side and the TCL as the other (two
emulators on this host do not pair). iPhone: the Simulator for layout, the
iPhone SE for anything that needs a real second peer on the LAN.

## Viewer alerts (added on Tim's answer)

The owner can turn on, per viewer, "Tell them if a pill is not marked": a
time after which the viewer's phone says so (default 2 hours after the pill
is due).

- Wire addition (to amend the wire protocol in the step 1 PR): `share:meta`
  gets `alerts: { pills: true, graceMinutes: 120 }`, owner-written like the
  rest of `share:meta`. Absent means off.
- The viewer's phone schedules its own local notification for each pill time
  plus the grace, and cancels it when a `day:` row shows the pill taken or
  skipped. No server and nothing extra leaves the owner's phone.
- Honest wording, because the viewer's copy may be out of date when the
  owner's phone has not synced: "No sign yet that Mum marked her morning
  pills. Last update from her phone: 8:12." Never "Mum missed her pills".
- iPhone viewers only update while the app runs or when iOS gives it
  background time, so the "last update" time matters most there.

## Answers (Tim, 2026-11-29)

1. Build Can see (steps 1-3) first and ship it; helpers after.
2. Viewer alerts: yes, the owner's choice per viewer (section above).
3. Own-device linking after helpers.
