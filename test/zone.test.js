const test = require('node:test')
const assert = require('node:assert/strict')
const { isZone, offsetIn, clockIn, instantIn, cityOf } = require('../src/zone')

test('knows real zones and refuses anything else', () => {
  assert.equal(isZone('Europe/London'), true)
  assert.equal(isZone('Asia/Kolkata'), true)
  for (const z of [null, undefined, '', 'Moon/Base', 5, {}, 'x'.repeat(200)]) assert.equal(isZone(z), false)
  assert.equal(cityOf('America/New_York'), 'New York')
  assert.equal(cityOf('America/Argentina/Buenos_Aires'), 'Buenos Aires')
})

test('the clock of a zone at a moment', () => {
  const ms = Date.UTC(2026, 11, 30, 1, 5)
  assert.deepEqual(clockIn('Europe/London', ms), { date: '20261230', time: '01:05' })
  assert.deepEqual(clockIn('America/New_York', ms), { date: '20261229', time: '20:05' })
  assert.deepEqual(clockIn('Asia/Kolkata', ms), { date: '20261230', time: '06:35' })
  assert.equal(offsetIn('America/New_York', ms), 300)
  assert.deepEqual(clockIn('Europe/London', Date.UTC(2027, 0, 1, 0, 0)), { date: '20270101', time: '00:00' })
})

test('the moment of a clock time, also when the clock changes', () => {
  assert.equal(instantIn('Europe/London', '20261230', '08:00'), Date.UTC(2026, 11, 30, 8))
  assert.equal(instantIn('America/New_York', '20261230', '08:00'), Date.UTC(2026, 11, 30, 13))
  assert.equal(instantIn('America/New_York', '20260701', '08:00'), Date.UTC(2026, 6, 1, 12))
  // London goes forward on 2027-03-28 at 01:00: 01:30 does not exist and comes at 02:30.
  assert.equal(instantIn('Europe/London', '20270328', '01:30'), Date.UTC(2027, 2, 28, 1, 30))
  assert.equal(instantIn('Europe/London', '20270328', '08:00'), Date.UTC(2027, 2, 28, 7))
  // And back on 2026-10-25 at 02:00: 01:30 happens twice, the first one counts.
  assert.equal(instantIn('Europe/London', '20261025', '01:30'), Date.UTC(2026, 9, 25, 0, 30))
  // Far from Greenwich, on both sides of the date line.
  assert.equal(instantIn('Pacific/Auckland', '20261230', '08:00'), Date.UTC(2026, 11, 29, 19))
  assert.equal(instantIn('Pacific/Honolulu', '20261230', '20:00'), Date.UTC(2026, 11, 31, 6))
})

test('a named zone gives the same answers as the phone\'s own clock in that zone', () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  for (let d = 1; d <= 365; d += 1) {
    const x = new Date(2026, 0, d)
    const ymd = String(x.getFullYear()) + String(x.getMonth() + 1).padStart(2, '0') + String(x.getDate()).padStart(2, '0')
    for (const t of ['00:30', '01:30', '02:30', '03:30', '12:00', '23:59']) {
      assert.equal(instantIn(zone, ymd, t), instantIn(null, ymd, t), ymd + ' ' + t)
    }
  }
})

test('without a zone it is the phone\'s own clock', () => {
  const now = new Date(2026, 11, 29, 8, 5).getTime()
  assert.deepEqual(clockIn(null, now), { date: '20261229', time: '08:05' })
  assert.equal(instantIn(null, '20261229', '08:05'), now)
})
