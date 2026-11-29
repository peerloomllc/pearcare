# PearCare - Plan

A care app for looking after yourself or someone who depends on you: your own
health as you get older, a child or a pet. No account, no server, no ads, no
trackers and no Google services. Built on `@peerloom/core` and
`@peerloom/device-link` like PearList and PearPetal.

Status: planning. No code yet. The next step is the T3 wire proposal (see
"Next steps").

## Rules set by Tim (2026-11-28)

1. **One person first.** PearCare works fully for a single person on a single
   phone from the first open. Nothing asks them to invite anyone, and nothing
   is missing if they never do.
2. **Linking and sharing are optional and added later.** The person can link
   their own other devices, and can share with other people (an adult child, a
   partner, a co-parent, a pet sitter). Sharing is something they turn on, never
   a setup step.
3. **Setup starts by asking what the person needs.** The first screen asks
   which kind of care this is. The answer picks the profile, and the profile
   decides which options, words and reminders the app shows from then on.
4. **Personality voices in every profile.** The person picks the voice that
   reminds them. Every profile has its own written lines for each voice.

## Profiles

Asked on the first screen, in plain words:

| Profile | Who it is for | What it tracks |
| --- | --- | --- |
| **Looking after myself** | An older person managing their own health | Pills, movement, eating (protein), weight |
| **Caring for a child** | A parent or guardian | Feeds, sleep, meds, growth, diapers (age-dependent) |
| **Caring for a pet** | A pet owner | Meds, feeding, walks, vet visits, weight |
| **Caring for someone else** | An adult caring for a parent or partner | Pills and check-ins for the other person |

Build order: **"Looking after myself" first, built and polished on its own.**
Child, pet and caring-for-someone-else follow as further profiles on the same
engine once the first one is proven. Do not ship several half-built profiles.

A profile is a template: the list of things to track, the reminder kinds, the
vocabulary ("Took it" vs "Gave it"), icons and the voice lines. The engine
underneath (a timestamped log plus reminders) is the same for all of them.

PearCare is a care app, not a pill reminder (Tim, 2026-11-29). Onboarding
belongs to the profile too: the answer to "Who is this for?" decides the
welcome wording, the tour cards, the setup steps and the "all set" action. The
first onboarding (PR #13) is written for "Looking after myself"; make it
per-profile when the second profile type lands.

Whether one install can hold more than one profile (a parent tracking their own
pills and their dog's) is an open question for the wire proposal. The data
should allow it from the start even if the first release shows only one.

## The first profile: Looking after myself

From a senior friend of Tim's (APP-IDEAS.md, 2026-11-27). For people who use
little or no tech, so it must be very easy.

- **Pills:** enter each medicine and the times to take it. A reminder at each
  time with one big button: "Took it". Also "Later" (reminds again) and
  "Skip". A simple record of what was taken.
- **Movement:** short prompts during the day, e.g. "Stand up and do 10 squats",
  "Lift a can of soup 10 times". Chosen from a built-in list of easy
  exercises, with a choice of how often.
- **Eating, mainly protein:** a daily nudge ("Had eggs, yogurt or beans
  today?") answered with a yes/no tap. No food diary or calorie counting.
- **About me (optional):** weight and height only if the app uses them, for
  example for a rough daily protein goal. Leave them out otherwise.

Ease of use, for this profile and the rest:

- Large text and buttons, high contrast, one action per screen.
- Setup asks one question per screen and can be skipped and finished later.
- Every reminder is answered from the notification itself where the phone
  allows it.
- No menus to learn. Settings sit behind one clearly labeled button.

## Personality voices

The person picks a voice at setup and can change it later. Starting set:

- **Caring adult child** - warm, a little worried.
- **Nagging best friend** - persistent, affectionate.
- **Snarky friend** - teasing, funny.
- **Plain** - just the facts, for people who want no personality.

Every reminder kind in every profile has lines written for every voice, with
several lines per kind so the wording varies. All lines are written ahead and
shipped inside the app. No AI and no server, so it works offline and nothing
about the person's health leaves the phone. Voices are text in the first
release; spoken voice is a later idea.

## Sharing, when the person turns it on

Two kinds, both optional:

1. **My other devices** - the same person on a tablet or second phone. Full
   copy of everything. Uses `@peerloom/device-link` as PearPetal does.
2. **Other people** - e.g. an adult child who wants to see "took morning
   pills". The person chooses what each other person sees.

Following PearPetal, the person's full log stays in a private base shared
only with their own devices, and each person they share with gets a separate
shared base holding only what was chosen.

Open question for the wire proposal: can a shared person also **write**? Two
cases want it:

- An adult child setting up a parent's medicines from their own phone (the
  main improvement over competitors found on 2026-11-27).
- Two parents both logging a child's feeds.

PearPetal's partner is read-only, so this is new ground for the suite and the
main reason the proposal is T3.

## Standards

- No account, no server, no ads, no analytics, no Google services (no Firebase,
  no ML Kit), works offline.
- Reminders must be reliable. Android battery saving can delay alarms, and a
  missed pill reminder is serious. Use exact alarms where allowed and test on
  real phones, including the TCL and stock Android, before release.
- Reminders and general tips only. No dosing advice and no per-person medical
  amounts beyond simple general guidance, so the app does not become a
  regulated medical device.
- Debug builds standalone with a `.debug` app id (suite rule 5).

## Competitors (checked 2026-11-27)

- Pill reminders: Medisafe, MyTherapy, MediSimple, DoseTime, MedReminder.
  Medisafe's Android app carries 8 trackers including an ad platform, and its
  policy allows sharing health data with research partners and drug makers.
- Pills plus exercise: SeniorCare, SilverVitality AI, SteadiDay, mostly built
  on cloud AI.
- None found tracks protein or has a personality.
- Child and pet care competitors are listed under PearCare in APP-IDEAS.md.

## Next steps

1. **T3 wire proposal** (`proposals/YYYY-MM-DD-wire-protocol.md`): profiles in
   the data, the private and shared bases, whether shared people can write,
   the reminder records and how reminders are scheduled on each phone.
2. Reminder reliability spike on Android and iOS: exact alarms, actions in the
   notification, behaviour after a reboot.
3. Write the voice lines for the first profile.
4. Scaffold the app from PearPetal's structure and build the first profile.
