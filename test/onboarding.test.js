const test = require('node:test')
const assert = require('node:assert')
const { setupSteps, stepsFor, stepProgress, startScreen } = require('../src/onboarding.js')

test('alarms step only on Android when exact alarms are not allowed', () => {
  assert.deepStrictEqual(setupSteps({ platform: 'android', alarms: { applies: true, allowed: false } }), ['who', 'name', 'voice', 'notify', 'alarms'])
  assert.deepStrictEqual(setupSteps({ platform: 'android', alarms: { applies: true, allowed: true } }), ['who', 'name', 'voice', 'notify'])
  assert.deepStrictEqual(setupSteps({ platform: 'android', alarms: { applies: false } }), ['who', 'name', 'voice', 'notify'])
  assert.deepStrictEqual(setupSteps({ platform: 'android', alarms: null }), ['who', 'name', 'voice', 'notify'])
  assert.deepStrictEqual(setupSteps({ platform: 'ios', alarms: { applies: true, allowed: false } }), ['who', 'name', 'voice', 'notify'])
})

test('step progress counts the real steps', () => {
  const four = setupSteps({ platform: 'ios' })
  assert.deepStrictEqual(stepProgress('who', four), { n: 1, m: 4 })
  assert.deepStrictEqual(stepProgress('notify', four), { n: 4, m: 4 })
  const five = setupSteps({ platform: 'android', alarms: { applies: true, allowed: false } })
  assert.deepStrictEqual(stepProgress('alarms', five), { n: 5, m: 5 })
  // Alarms needed after all, though the start said no: one more step.
  assert.deepStrictEqual(stepProgress('alarms', four), { n: 5, m: 5 })
})

test('first run opens the welcome, and resumes the tour', () => {
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: null }), { name: 'welcome' })
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'welcome' }), { name: 'welcome' })
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'tour' }), { name: 'welcome', tour: true })
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'who' }), { name: 'setup', step: 'who' })
  // A later step with no profile means the profile was never made: start at who.
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'voice' }), { name: 'setup', step: 'who' })
})

test('setup resumes where it stopped', () => {
  for (const step of ['who', 'name', 'voice', 'notify', 'alarms']) {
    assert.deepStrictEqual(startScreen({ hasProfile: true, stored: step }), { name: 'setup', step })
  }
  assert.deepStrictEqual(startScreen({ hasProfile: true, stored: 'allset' }), { name: 'allset' })
})

test('someone who already finished setup never sees the welcome', () => {
  assert.deepStrictEqual(startScreen({ hasProfile: true, stored: 'done' }), { name: 'today' })
  // Set up before this flow existed and nothing stored.
  assert.deepStrictEqual(startScreen({ hasProfile: true, stored: null }), { name: 'today' })
  assert.deepStrictEqual(startScreen({ hasProfile: true, stored: 'welcome' }), { name: 'today' })
  assert.deepStrictEqual(startScreen({ hasProfile: true, stored: 'tour' }), { name: 'today' })
})

test('someone who only follows opens on Shared with me and never sees setup', () => {
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'follow', following: 0 }), { name: 'shared' })
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: null, following: 1 }), { name: 'shared' })
  // Gave up on the tour for their own reminders: back to who they follow.
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'tour', following: 2 }), { name: 'shared' })
  // Part way through setting up their own reminders: carry on.
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'name', following: 1 }), { name: 'setup', step: 'who' })
  // With a profile, following changes nothing.
  assert.deepStrictEqual(startScreen({ hasProfile: true, stored: 'done', following: 1 }), { name: 'today' })
})

test('a helper with no profile of their own opens on Today', () => {
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: null, helping: 1 }), { name: 'today' })
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'help', helping: 0 }), { name: 'today' })
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'follow', following: 1, helping: 1 }), { name: 'today' })
  // Part way through setting up their own reminders: back to setup.
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'who', helping: 1 }), { name: 'setup', step: 'who' })
})

test('caring for someone else has no voice step', () => {
  const four = setupSteps({ platform: 'ios' })
  assert.deepStrictEqual(stepsFor(four, 'other'), ['who', 'name', 'notify'])
  assert.deepStrictEqual(stepsFor(four, 'self'), four)
  assert.deepStrictEqual(stepsFor(four, undefined), four)
  assert.deepStrictEqual(stepProgress('notify', stepsFor(four, 'other')), { n: 3, m: 3 })
})

test('a child gets a stage step after the name', () => {
  const four = setupSteps({ platform: 'ios' })
  assert.deepStrictEqual(stepsFor(four, 'child'), ['who', 'name', 'stage', 'notify'])
  assert.deepStrictEqual(stepsFor(four, 'pet'), ['who', 'name', 'notify'])
})
