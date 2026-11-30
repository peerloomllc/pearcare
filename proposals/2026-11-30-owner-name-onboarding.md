# Your own name first, and the new onboarding

- **Goal:** setup starts with the name of the person holding the phone, then
  asks who they care for, explains reminders, the shared record and caring
  together, and offers to share the care before it ends. Mockup (approved by
  Tim 2026-11-30): https://claude.ai/artifact/PwE3q2Ezv9CECGJqY4Vjc4
- **Tier:** T2 (one new personal base key under an existing row type; no new
  row type, no change to care or view bases).
- **Status:** draft, waiting for Tim.

## Today

- The phone's owner has no name of their own. "Myself" keeps it as the
  profile name; a phone set up only for Mum, a pet or a child has none, so
  the screens that ask "what should they call you?" (joining as a helper or
  viewer) start empty, and nothing else knows it.
- Setup: welcome, tour, then who, name, voice, notifications, alarms, all set.

## Proposal

### 1. The owner's name

- Stored in the personal base as `pref:me` = `{ name, v: 1, pubkey,
  updatedAt, sig }`, type `pref` (already in `PERSONAL_TYPES`, signed and
  mirrored like every personal row). All own devices get it.
- Methods: `me:get` returns `{ name }` (from `pref:me`, else the "Myself"
  profile's name, else ''); `me:set({ name })` writes it. When the person has
  a "Myself" profile, changing either name changes both, so they never
  disagree.
- Used as the default for "what should they call you?" when joining as a
  helper or viewer, and shown in Settings > Family as "Your name: how family
  and helpers see you".

### 2. Onboarding (as in the mockup)

1. **Your name** (required), with "Someone sent me a PearCare link" and "I
   already use PearCare on another phone" on the same screen. Kept on the
   phone until step 2 makes the personal base, then written as `pref:me`.
2. **Who are you caring for?** Four illustrated cards (Myself, Someone else,
   A pet, A child), each with its own small animation when picked. Creates
   the profile (`profile:create`); "Myself" takes the owner's name.
3. **Their name** (not for Myself), with a live reminder preview.
4. **Tour, three cards** about that person: reminders on time, a record of
   what was done, care together.
5. **Baby or older child** (a child) or **voice** (Myself).
6. **Notifications**, then **alarms** on Android when needed.
7. **Who else cares for them?** (optional): "Help care" opens the helper
   invite, "Keep an eye on" opens the share invite, both as they work in
   Settings > Family. "Not now" skips.
8. **All set:** the character, the first reminder as it will look, and "Add
   their first task" or "Add my first pill".

The old welcome page and separate tour go away; About > Take the tour again
shows the three tour cards for the person shown. Icons are inline SVG in
`src/ui/` (no image files), animations are CSS and stop under "reduce
motion". Layout follows DESIGN.md: centred text under centred pictures,
equal button pairs, full-width stacked buttons.

## Compat

- An older own device keeps the `pref:me` row (valid signed `pref` row) and
  never reads it: it only reads `pref:{profileId}`.
- A phone already set up has no `pref:me`; `me:get` falls back to the
  Myself profile's name. Nothing asks them to set up again.
- No change to care bases, view bases, helpers or links.

## Verify

- Unit: `me:get` fallbacks, `me:set` keeping the Myself profile in step, the
  step list for each kind (src/onboarding.js).
- Devices: emulator, a fresh copy (`PEARCARE_DEBUG_SUFFIX`) through every
  kind; TCL fresh copy once; iPhone Simulator once for layout and motion.

## Rollback

Put the old setup back. `pref:me` rows stay and are ignored.

## Open questions

1. **Skip the tour?** A "Skip" on the tour cards (as now), or always show the
   three cards? Recommend a Skip link, as now.
2. **Existing phones:** ask an already set-up carer for their own name once
   (a card on Today), or only in Settings? Recommend only in Settings.
