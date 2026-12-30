// "Hide names on the lock screen": no notification names a medicine or a person.

const test = require('node:test')
const assert = require('node:assert/strict')
const { reminderWords, VOICE_IDS } = require('../src/voices')
const { planFollowAlerts } = require('../src/followAlerts')

const NAMES = /heart|walk|rose|ben/i
const SELF = { kind: 'self', name: 'Rose' }
const OTHERS = [{ kind: 'other', name: 'Rose' }, { kind: 'pet', name: 'Rose' }, { kind: 'child', name: 'Rose' }, { helped: true, kind: 'self', name: 'Rose' }]

test('reminders: names by default, none when hidden', () => {
  const pill = { id: 'occ:1', type: 'pill', name: 'Heart pill' }
  assert.equal(reminderWords(pill, SELF).title, 'Heart pill')
  assert.equal(reminderWords(pill, OTHERS[3]).title, 'Rose: Heart pill')
  assert.deepEqual(reminderWords(pill, SELF, true), { title: 'Time for your pill', body: 'Open PearCare to see which one.' })
  for (const [who, types] of [[SELF, ['pill', 'move', 'eat']], ...OTHERS.map((o) => [o, ['pill', 'move', 'eat', 'check']])]) {
    for (const voice of VOICE_IDS) {
      for (const type of types) {
        for (let i = 0; i < 30; i++) {
          const w = reminderWords({ id: 'occ:' + i, type, name: 'Heart walk', moves: ['Stand up and sit down'] }, { ...who, voice }, true)
          assert.ok(w.title && w.body && !NAMES.test(w.title + ' ' + w.body), JSON.stringify(w))
        }
      }
    }
  }
})

test('viewer alerts: the same alerts, without names', () => {
  const now = new Date('2026-12-30T07:00:00').getTime()
  const entries = (status) => [{ label: 'Heart pill', type: 'pill', slot: '0800', status }]
  const follow = (ownerName, shareId) => ({ shareId, ownerName, alerts: { pills: true, graceMinutes: 120 }, lastUpdate: now - 3600000, latest: { date: '20261229', entries: entries('done') }, today: entries('open') })
  const words = { now, timeWords: () => '8:00', dateWords: () => '29 December' }
  for (const follows of [[follow('Rose', 'a')], [follow('Rose', 'a'), follow('Ben', 'b')]]) {
    const named = planFollowAlerts(follows, words)
    const hidden = planFollowAlerts(follows, { ...words, hideNames: true })
    assert.ok(named.length > 0 && named.every((a) => NAMES.test(a.title + a.body)))
    assert.deepEqual(hidden.map((a) => [a.id, a.at]), named.map((a) => [a.id, a.at]))
    for (const a of hidden) assert.ok(!NAMES.test(a.title + ' ' + a.body), a.body)
  }
})
