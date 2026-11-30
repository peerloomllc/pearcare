// First-run flow, as pure functions so it can be tested: which screen to open
// on start, which setup steps this phone gets and how far along a step is.
//
// The flow: welcome -> tour -> setup steps -> all set -> Today. Progress is kept
// in one localStorage value (SETUP_KEY in App.jsx). Its values are the setup
// step names, plus 'welcome', 'tour', 'allset', 'done' and 'follow'.
//
// 'follow' is someone who only follows other people ("Someone shared their day
// with me"): no profile, no setup, and "Shared with me" in place of Today.

const BASE_STEPS = ['who', 'name', 'voice', 'notify']
const SETUP_STEPS = [...BASE_STEPS, 'alarms']

// The alarms step only shows on Android when exact alarms are not allowed yet.
// `alarms` is the reply to shell:alarms:status ({ applies, allowed }) or null.
function setupSteps ({ platform, alarms } = {}) {
  const needsAlarms = platform === 'android' && !!alarms && !!alarms.applies && !alarms.allowed
  return needsAlarms ? SETUP_STEPS.slice() : BASE_STEPS.slice()
}

// The steps for one kind of profile. Caring for someone else or a pet has no voice
// step: their reminders use plain wording for now
// (proposals/2026-11-30-caring-for-someone-else.md).
function stepsFor (steps, kind) {
  if (!kind || kind === 'self') return steps
  const out = steps.filter((s) => s !== 'voice')
  // A child: baby or older child, right after the name.
  if (kind === 'child') out.splice(out.indexOf('name') + 1, 0, 'stage')
  return out
}

// { n, m } for "n of m". A step missing from the list (alarms turned out to be
// needed after all) is counted as one more at the end.
function stepProgress (step, steps) {
  const list = steps.includes(step) ? steps : [...steps, step]
  return { n: list.indexOf(step) + 1, m: list.length }
}

// The screen to open on start. Someone who already has a profile and finished
// setup (or set up before this flow existed, so nothing is stored) goes
// straight to Today and never sees the welcome again. Someone with no profile
// who follows a person (or chose to) opens on "Shared with me", unless they
// were part way through setting up their own reminders. Someone with no
// profile who helps a person opens on Today, which shows that person.
function startScreen ({ hasProfile, stored, following = 0, helping = 0 }) {
  if (!hasProfile) {
    if (SETUP_STEPS.includes(stored)) return { name: 'setup', step: 'who' }
    // Someone who helps (or asked to help) another person, with no profile of
    // their own: Today shows that person.
    if (helping > 0 || stored === 'help') return { name: 'today' }
    if (following > 0 || stored === 'follow') return { name: 'shared' }
    if (stored === 'tour') return { name: 'welcome', tour: true }
    return { name: 'welcome' }
  }
  if (SETUP_STEPS.includes(stored)) return { name: 'setup', step: stored }
  if (stored === 'allset') return { name: 'allset' }
  return { name: 'today' }
}

module.exports = { SETUP_STEPS, setupSteps, stepsFor, stepProgress, startScreen }
