# Caring for a child

- **Goal:** PearCare can look after a child, a baby or an older child, using
  what pets and "someone else" already have: medicine given, tasks, Did it
  notes, history, a second parent as a helper and family who can see the day.
- **Tier:** T3 (wire amendment: one optional field on the care base
  `profile` row). Older builds accept it, so no peer has to update.
- **Status:** draft, waiting for Tim.

Decided by Tim before the draft (2026-11-30): setup asks "Baby or older
child?" and the answer changes only the quick picks. Sleep is two Did it
notes, "Asleep" and "Awake", with no timer.

## Today

- `kind: 'child'` is valid in the wire and apply rules; setup shows it as
  "Coming later" and `profile:create` refuses it.
- Every kind but `self` already gets carer wording, Gave it for medicine,
  tasks with Done, Did it with a 60-minute window, items with no set time,
  a 14-day history and tasks for whole-day viewers (PRs #55 to #61).
- The apply rules for `profile` check `kind` and `name` and keep other
  fields as they come.

## Proposal

1. **Setup:** "Caring for a child" becomes ready. Steps: Who > "What is your
   child's name?" (required) > "Baby or older child?" > notifications > All
   set with "Add their first task". No voice step.
2. **Stage:** the answer is stored on the care base `profile` row as
   `stage: 'baby' | 'older'` (optional; absent means older). Only owners write
   the profile row, so a helper cannot change it. Settings for the child
   shows it and can change it ("Now an older child").
3. **Quick picks** when adding a task:
   - baby: Feed, Diaper, Asleep, Awake
   - older child: Bath, Homework, Bedtime, Brush teeth
   Medicine is added with "Add a medicine" for both, as for a pet.
4. **Sleep:** "Asleep" and "Awake" are ordinary tasks, usually with no set
   time, noted with Did it. The history shows both with their times.
5. **Wording:** "Looking after Mia", "Mia: Feed", "Time for Mia's medicine."
   Same carer wording as the other kinds.
6. **Two parents:** the second parent joins as a helper (already built) and
   can note and mark everything. Their own phone can also ring ("Remind me
   too").

## Compat

- An older build accepts the `profile` row with `stage` (only `kind` and
  `name` are checked) and ignores the field. It shows the child like any
  profile; an older own device rings for the child with the "myself" voice
  lines until it updates, as for pets.
- No new keys, no change to log, item, member or view base rows.

## Verify

- Unit: `profile:create` with `child`, `stage` set and changed by an owner,
  refused from a helper, quick picks by stage in the UI build.
- Devices: emulator set up for a baby, Feed and Asleep / Awake noted with Did
  it, history shows them; iPhone Simulator for the setup steps.

## Rollback

Hide "Caring for a child" again. Profiles already made keep working as tasks
and medicine; `stage` is ignored.

## Open questions

1. **Baby picks:** Feed, Diaper, Asleep, Awake (as proposed), or add Bottle
   and Breastfeed as separate picks? Recommend as proposed: one Feed, with a
   note for the kind.
2. **Older child picks:** Bath, Homework, Bedtime, Brush teeth (as proposed),
   or something else? Recommend as proposed.
