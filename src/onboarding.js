// First-run flow, as pure functions so it can be tested: which screen to open
// on start, which setup steps this phone gets and how far along a step is.
//
// The flow: welcome -> tour -> setup steps -> all set -> Today. Progress is kept
// in one localStorage value (SETUP_KEY in App.jsx). Its values are the setup
// step names, plus 'welcome', 'tour', 'allset' and 'done'.

const BASE_STEPS = ['who', 'name', 'voice', 'notify']
const SETUP_STEPS = [...BASE_STEPS, 'alarms']

// The alarms step only shows on Android when exact alarms are not allowed yet.
// `alarms` is the reply to shell:alarms:status ({ applies, allowed }) or null.
function setupSteps ({ platform, alarms } = {}) {
  const needsAlarms = platform === 'android' && !!alarms && !!alarms.applies && !alarms.allowed
  return needsAlarms ? SETUP_STEPS.slice() : BASE_STEPS.slice()
}

// { n, m } for "n of m". A step missing from the list (alarms turned out to be
// needed after all) is counted as one more at the end.
function stepProgress (step, steps) {
  const list = steps.includes(step) ? steps : [...steps, step]
  return { n: list.indexOf(step) + 1, m: list.length }
}

// The screen to open on start. Someone who already has a profile and finished
// setup (or set up before this flow existed, so nothing is stored) goes
// straight to Today and never sees the welcome again.
function startScreen ({ hasProfile, stored }) {
  if (!hasProfile) {
    if (stored === 'tour') return { name: 'welcome', tour: true }
    if (SETUP_STEPS.includes(stored)) return { name: 'setup', step: 'who' }
    return { name: 'welcome' }
  }
  if (SETUP_STEPS.includes(stored)) return { name: 'setup', step: stored }
  if (stored === 'allset') return { name: 'allset' }
  return { name: 'today' }
}

module.exports = { SETUP_STEPS, setupSteps, stepProgress, startScreen }
