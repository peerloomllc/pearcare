const test = require('node:test')
const assert = require('node:assert')
const { VOICE_IDS, LINES, MOVES, lineFor } = require('../src/voices.js')

test('every voice has at least 5 lines for every reminder type', () => {
  for (const type of ['pill', 'move', 'eat']) {
    for (const voice of VOICE_IDS) {
      const lines = LINES.self[type][voice]
      assert.ok(Array.isArray(lines) && lines.length >= 5, type + '/' + voice)
    }
  }
})

test('lines use only known placeholders and no em dashes', () => {
  for (const byType of Object.values(LINES.self)) {
    for (const lines of Object.values(byType)) {
      for (const l of lines) {
        assert.ok(!l.includes('—'), l)
        for (const m of l.match(/\{[a-z]+\}/g) || []) assert.ok(['{pill}', '{move}', '{person}'].includes(m), l)
      }
    }
  }
})

test('lineFor fills placeholders and is stable per occurrence', () => {
  const a = lineFor({ type: 'pill', voice: 'snarky', vars: { pill: 'blood pressure pill' }, seed: 'occ:1' })
  assert.strictEqual(a, lineFor({ type: 'pill', voice: 'snarky', vars: { pill: 'blood pressure pill' }, seed: 'occ:1' }))
  assert.ok(!/\{/.test(a))
  const m = lineFor({ type: 'move', voice: 'plain', seed: 'occ:2' })
  assert.ok(MOVES.some((x) => m.includes(x) || m.toLowerCase().includes(x.toLowerCase())), m)
})

test('movement lines use the picked prompts when given', () => {
  const { lineFor: lf } = require('../src/voices.js')
  for (let i = 0; i < 20; i++) {
    const l = lf({ type: 'move', voice: 'plain', vars: { moves: ['Water the plants'] }, seed: 'occ:' + i })
    assert.ok(l.includes('Water the plants'), l)
  }
})
