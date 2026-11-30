// First-run flow, as pure functions so it can be tested: which screen to open
// on start, which setup steps this phone gets and how far along a step is.
//
// The flow (proposals/2026-11-30-owner-name-onboarding.md): your name -> who
// you care for -> their name -> a three-card tour -> stage (a child) or voice
// (myself) -> notifications -> alarms (Android, when needed) -> share the care
// -> all set -> Today. Progress is kept in one localStorage value (SETUP_KEY in
// App.jsx): a setup step name, or 'allset', 'done', 'follow' or 'help'.
//
// 'follow' is someone who only follows other people ("Someone shared their day
// with me"): no profile, no setup, and "Shared with me" in place of Today.

const ALL_STEPS = ['me', 'who', 'name', 'tour', 'stage', 'voice', 'notify', 'alarms', 'share']
const BASE_STEPS = ALL_STEPS.filter((s) => s !== 'alarms')
const SETUP_STEPS = ALL_STEPS.slice()
// Steps that need the profile to exist (everything after "who").
const AFTER_WHO = ALL_STEPS.slice(ALL_STEPS.indexOf('who') + 1)

// The alarms step only shows on Android when exact alarms are not allowed yet.
// `alarms` is the reply to shell:alarms:status ({ applies, allowed }) or null.
function setupSteps ({ platform, alarms } = {}) {
  const needsAlarms = platform === 'android' && !!alarms && !!alarms.applies && !alarms.allowed
  return needsAlarms ? SETUP_STEPS.slice() : BASE_STEPS.slice()
}

// The steps for one kind of profile:
//   myself       no "their name" (your name is theirs), a voice step
//   someone else, a pet, a child   their name, no voice (plain wording for now)
//   a child      baby or older child, after the tour
// Before the kind is known, counted as someone else.
function stepsFor (steps, kind) {
  return steps.filter((s) => {
    if (s === 'name') return kind !== 'self'
    if (s === 'voice') return kind === 'self'
    if (s === 'stage') return kind === 'child'
    return true
  })
}

// { n, m } for "n of m". A step missing from the list (alarms turned out to be
// needed after all) is counted as one more at the end.
function stepProgress (step, steps) {
  const list = steps.includes(step) ? steps : [...steps, step]
  return { n: list.indexOf(step) + 1, m: list.length }
}

// The screen to open on start. Someone who already has a profile and finished
// setup (or set up before this flow existed, so nothing is stored) goes
// straight to Today. Someone with no profile who follows a person (or chose
// to) opens on "Shared with me", and someone with no profile who helps a
// person opens on Today, unless they were part way through setting up.
// Without a profile, setup resumes at your name or at "who" (a later step
// needs the profile, so it starts again there).
function startScreen ({ hasProfile, stored, following = 0, helping = 0 }) {
  if (!hasProfile) {
    if (stored === 'who' || AFTER_WHO.includes(stored)) return { name: 'setup', step: 'who' }
    if (helping > 0 || stored === 'help') return { name: 'today' }
    if (following > 0 || stored === 'follow') return { name: 'shared' }
    return { name: 'setup', step: 'me' }
  }
  if (SETUP_STEPS.includes(stored) && stored !== 'me' && stored !== 'who') return { name: 'setup', step: stored }
  if (stored === 'allset') return { name: 'allset' }
  return { name: 'today' }
}

module.exports = { SETUP_STEPS, setupSteps, stepsFor, stepProgress, startScreen }
