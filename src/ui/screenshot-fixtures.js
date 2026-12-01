// Store screenshot mode. The shell sets window.__PEARCARE_SCREENSHOT_SCENE (a
// scene number) before this bundle runs, when the app's documents folder holds
// a file named screenshot-scene. Only the capture scripts write that file:
// scripts/android-screenshots.sh through `adb shell run-as` (debug builds
// only) and scripts/ios-screenshots.sh through `xcrun simctl` (Simulator).
//
// With a scene set, ipc.js answers every call from the canned data below
// instead of the worklet and the shell, the theme is light and the clock is
// frozen at 9:41, so each capture is the same every time. App.jsx opens the
// screen SCREENSHOT_ROUTE names. Everyone here is made up.
//
// Scenes:
//   1  Today for yourself (Ann), the note in her chosen voice
//   2  Looking after Mum, with Gave it
//   3  Rex the dog, with walks and meals noted
//   4  What family sees: Ann's dad Joe's day, shared with her
//   5  Setup: choosing a voice
//   6  Setup: who are you caring for (picture cards)

const NOW = new Date(2026, 11, 1, 9, 41).getTime()
const DATE = '20261201'
const at = (h, m) => new Date(2026, 11, 1, h, m).getTime()
const slot = (t) => t.replace(':', '')

const ANN = { id: 'p-ann', own: true, name: 'Ann', kind: 'self' }
const MUM = { id: 'p-mum', own: true, name: 'Mum', kind: 'other' }
const REX = { id: 'p-rex', own: true, name: 'Rex', kind: 'pet' }
const PROFILES = [ANN, MUM, REX]

// Items per profile: [itemId, type, name, times]
const ITEMS = {
  'p-ann': [
    ['a1', 'pill', 'Blood pressure', ['08:00']],
    ['a2', 'pill', 'Vitamin D', ['09:30']],
    ['a3', 'check', 'Short walk', ['11:00']],
    ['a4', 'pill', 'Evening pills', ['20:00']],
  ],
  'p-mum': [
    ['m1', 'pill', 'Heart pill', ['08:00']],
    ['m2', 'pill', 'Water pill', ['09:00']],
    ['m3', 'check', 'Lunch together', ['12:30']],
    ['m4', 'pill', 'Heart pill, evening', ['19:00']],
  ],
  'p-rex': [
    ['r1', 'check', 'Walk', ['07:30', '17:30']],
    ['r2', 'check', 'Feed', ['08:00', '18:00']],
    ['r3', 'pill', 'Joint tablet', ['09:30']],
    ['r4', 'check', 'Water bowl', []],
  ],
}
// Today's answers: itemId:time -> status, plus noted entries (adhoc).
const DONE = { 'a1:08:00': 'done', 'm1:08:00': 'done', 'r1:07:30': 'done', 'r2:08:00': 'done' }
const NOTED = { 'p-rex': [['r4', '07:52'], ['r1', '09:10']] }

const itemList = (pid) => (ITEMS[pid] || []).map(([itemId, type, name, times]) => ({ itemId, type, name, detail: '', schedule: { times }, active: true }))
function today (pid) {
  const out = []
  for (const [itemId, type, name, times] of ITEMS[pid] || []) {
    for (const time of times) out.push({ itemId, type, name, detail: '', date: DATE, time, slot: slot(time), status: DONE[itemId + ':' + time] || null })
  }
  for (const [itemId, time] of NOTED[pid] || []) {
    const [, type, name] = ITEMS[pid].find((i) => i[0] === itemId)
    out.push({ itemId, type, name, detail: '', date: DATE, time, slot: slot(time), adhoc: true, status: 'done' })
  }
  return out.sort((a, b) => (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0))
}

function status (active, extra = {}) {
  return {
    hasProfile: true, me: 'Ann', following: 0, helping: 0, profiles: PROFILES,
    active: { ...active, stage: null, ready: true, remind: true },
    profileId: active.id, kind: active.kind, name: active.name, stage: null, ready: true,
    pref: { voice: 'caring' }, ownRemind: true, ...extra,
  }
}

// Joe shares his whole day with names (scene 4).
const JOE_DAY = [
  { label: 'Heart pill', type: 'pill', slot: '0800', status: 'done', at: at(8, 6) },
  { label: 'Water pill', type: 'pill', slot: '0900', status: 'done', at: at(9, 12) },
  { label: 'Evening pills', type: 'pill', slot: '1900', status: null },
]
const JOE_TASKS = [
  { label: 'Morning walk', type: 'check', slot: '0830', status: 'done', at: at(8, 41) },
  { label: 'Breakfast', type: 'check', slot: '0715', status: 'done', at: at(7, 15), adhoc: true },
]
const FOLLOW = [{
  shareId: 'sh-joe', ownerName: 'Joe', displayName: 'Ann', joinedAt: NOW - 20 * 86400000, mounted: true, joined: true,
  scope: 'daily', names: true, alerts: { graceMinutes: 120 }, revoked: false, revokedAt: null,
  today: JOE_DAY, tasks: JOE_TASKS, latest: { date: DATE, entries: JOE_DAY }, lastUpdate: at(9, 12),
}]

const SCENES = {
  1: { status: status(ANN), route: { name: 'today' } },
  2: { status: status(MUM), route: { name: 'today' } },
  3: { status: status(REX), route: { name: 'today' } },
  4: { status: { hasProfile: false, me: 'Ann', following: 1, helping: 0, profiles: [], active: null, pref: {} }, route: { name: 'shared' } },
  5: { status: status(ANN, { pref: { voice: 'caring' } }), route: { name: 'setup', step: 'voice' } },
  6: { status: { hasProfile: false, me: '', following: 0, helping: 0, profiles: [], active: null, pref: {} }, route: { name: 'setup', step: 'who' } },
}

export const SCREENSHOT_SCENE =
  (typeof window !== 'undefined' && Number.isInteger(window.__PEARCARE_SCREENSHOT_SCENE) && SCENES[window.__PEARCARE_SCREENSHOT_SCENE])
    ? window.__PEARCARE_SCREENSHOT_SCENE
    : null
const scene = SCREENSHOT_SCENE != null ? SCENES[SCREENSHOT_SCENE] : null
export const SCREENSHOT_ROUTE = scene ? scene.route : null

const P = (v) => Promise.resolve(v == null ? v : JSON.parse(JSON.stringify(v)))

// Answers every call in screenshot mode. Reads get the canned data; anything
// that would change something resolves quietly.
export function screenshotCall (method, args = {}) {
  const pid = args.care || scene.status.profileId
  switch (method) {
    case 'care:status': return P(scene.status)
    case 'today:get': return P(today(pid))
    case 'item:list': return P(itemList(pid))
    case 'item:history': return P([])
    case 'follow:list': return P(scene.status.following ? FOLLOW : [])
    case 'help:list': case 'help:mine': case 'share:list': case 'seeder:list': return P([])
    case 'device:list': return P([{ pubkey: 'self', self: true, name: 'This phone', linkedAt: NOW }])
    case 'share:refresh': return P({ shares: 0 })
    case 'relay:get': return P({ on: true })
    case 'donation:status': return P({ due: false, shown: true })
    case 'shell:textSize:get': return P({ size: 100, stored: true })
    case 'shell:notifications:status': return P({ granted: true })
    case 'shell:alarms:status': return P({ applies: true, allowed: true })
    case 'shell:keepConnected:get': return P({ supported: true, on: false, needed: false, timedOut: false, running: false })
    case 'shell:colorScheme:get': return P({ scheme: 'light' })
    case 'shell:link:take': return P(null)
    default: return P(null)
  }
}

function freezeDate () {
  const OrigDate = window.Date
  const FrozenDate = function (...a) { return a.length === 0 ? new OrigDate(NOW) : new OrigDate(...a) }
  FrozenDate.now = () => NOW
  FrozenDate.parse = OrigDate.parse
  FrozenDate.UTC = OrigDate.UTC
  FrozenDate.prototype = OrigDate.prototype
  window.Date = FrozenDate
}

// Light theme, the owner's name for setup's heading, no snoozed reminders left
// over from another scene, and the frozen clock. Called once by ipc.js.
export function installScreenshotEnv () {
  try {
    const ls = window.localStorage
    ls.setItem('pearcare:theme', 'light')
    ls.setItem('pearcare:ownerName', 'Ann')
    ls.removeItem('pearcare:snoozed')
    ls.setItem('pearcare:setupStep', 'done')
  } catch {}
  freezeDate()
}
