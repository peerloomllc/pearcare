const test = require('node:test')
const assert = require('node:assert')
const { setupSteps, stepsFor, stepProgress, startScreen } = require('../src/onboarding.js')

test('alarms step only on Android when exact alarms are not allowed', () => {
  assert.ok(setupSteps({ platform: 'android', alarms: { applies: true, allowed: false } }).includes('alarms'))
  for (const a of [{ applies: true, allowed: true }, { applies: false }, null]) assert.ok(!setupSteps({ platform: 'android', alarms: a }).includes('alarms'))
  assert.ok(!setupSteps({ platform: 'ios', alarms: { applies: true, allowed: false } }).includes('alarms'))
})

test('the steps for each kind', () => {
  const s = setupSteps({ platform: 'ios' })
  assert.deepStrictEqual(stepsFor(s, 'self'), ['me', 'who', 'tour', 'voice', 'notify', 'share'])
  assert.deepStrictEqual(stepsFor(s, 'other'), ['me', 'who', 'name', 'tour', 'notify', 'share'])
  assert.deepStrictEqual(stepsFor(s, 'pet'), ['me', 'who', 'name', 'tour', 'notify', 'share'])
  assert.deepStrictEqual(stepsFor(s, 'child'), ['me', 'who', 'name', 'tour', 'stage', 'notify', 'share'])
  assert.deepStrictEqual(stepsFor(s, null), ['me', 'who', 'name', 'tour', 'notify', 'share'])
  const a = setupSteps({ platform: 'android', alarms: { applies: true, allowed: false } })
  assert.deepStrictEqual(stepsFor(a, 'pet'), ['me', 'who', 'name', 'tour', 'notify', 'alarms', 'share'])
})

test('step progress counts the real steps', () => {
  const pet = stepsFor(setupSteps({ platform: 'ios' }), 'pet')
  assert.deepStrictEqual(stepProgress('me', pet), { n: 1, m: 6 })
  assert.deepStrictEqual(stepProgress('share', pet), { n: 6, m: 6 })
  // Alarms needed after all, though the start said no: one more step.
  assert.deepStrictEqual(stepProgress('alarms', pet), { n: 7, m: 7 })
})

test('first run opens your name; setup without a profile resumes at who', () => {
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: null }), { name: 'setup', step: 'me' })
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'me' }), { name: 'setup', step: 'me' })
  // Older stored values from the old flow.
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'welcome' }), { name: 'setup', step: 'me' })
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'tour' }), { name: 'setup', step: 'who' })
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'who' }), { name: 'setup', step: 'who' })
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'notify' }), { name: 'setup', step: 'who' })
})

test('with a profile: resume a later step, all set, or Today', () => {
  assert.deepStrictEqual(startScreen({ hasProfile: true, stored: 'notify' }), { name: 'setup', step: 'notify' })
  assert.deepStrictEqual(startScreen({ hasProfile: true, stored: 'share' }), { name: 'setup', step: 'share' })
  assert.deepStrictEqual(startScreen({ hasProfile: true, stored: 'allset' }), { name: 'allset' })
  assert.deepStrictEqual(startScreen({ hasProfile: true, stored: 'done' }), { name: 'today' })
  assert.deepStrictEqual(startScreen({ hasProfile: true, stored: null }), { name: 'today' })
})

test('followers and helpers without a profile', () => {
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'follow' }), { name: 'shared' })
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: null, following: 1 }), { name: 'shared' })
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'help' }), { name: 'today' })
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: null, helping: 1 }), { name: 'today' })
  // Part way through setting up still wins over following.
  assert.deepStrictEqual(startScreen({ hasProfile: false, stored: 'who', following: 1 }), { name: 'setup', step: 'who' })
})
