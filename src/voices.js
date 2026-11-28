// Reminder wording, by profile kind, reminder type and voice.
//
// PLACEHOLDER LINES. Tim is writing the real set (several lines per kind for
// every voice). Keep the shape when replacing them: LINES[kind][type][voice] is
// a list of strings, and {pill}, {person} and {move} are filled in by lineFor.
//
// Lines are app constants. None of them cross the wire; the chosen voice is in
// the personal base pref:{profileId} row.

const VOICES = [
  { id: 'caring', label: 'Caring adult child', sample: 'Just checking you took your morning pills. Love you.' },
  { id: 'nagging', label: 'Nagging best friend', sample: 'Pills. Now. I will keep asking, you know I will.' },
  { id: 'snarky', label: 'Snarky friend', sample: 'Those pills will not swallow themselves. Sadly.' },
  { id: 'plain', label: 'Plain', sample: 'Time for your morning pills.' },
]
const VOICE_IDS = VOICES.map((v) => v.id)
const DEFAULT_VOICE = 'plain'

// Built-in movement prompts, picked in turn for each movement reminder.
const MOVES = [
  'Stand up and do 10 squats',
  'Lift a can of soup 10 times with each arm',
  'Walk around the room twice',
  'Stand on one leg for 20 seconds, then the other',
  'Roll your shoulders 10 times',
]

// The eating prompt shown in Settings and used for the daily nudge.
const EAT_PROMPT = 'Had some protein today? Eggs, yogurt, beans or fish all count'

const LINES = {
  self: {
    pill: {
      caring: ['Time for your {pill}. I worry when you forget.', 'Could you take your {pill} now? It would put my mind at ease.'],
      nagging: ['{pill}. Now please. I am not going away.', 'Have you taken your {pill} yet? I will ask again.'],
      snarky: ['Your {pill} called. It misses you.', 'Fun fact: {pill} works better when you actually take it.'],
      plain: ['Time to take your {pill}.', '{pill} is due now.'],
    },
    move: {
      caring: ['A little movement would be lovely now: {move}.', 'Could you do something for me? {move}.'],
      nagging: ['Up you get. {move}. No excuses.', 'Movement time. {move}. I am watching.'],
      snarky: ['That chair is getting too comfortable. {move}.', 'Your couch filed a complaint. {move}.'],
      plain: ['Time to move: {move}.', 'Movement reminder: {move}.'],
    },
    eat: {
      caring: ['Have you had some protein today? Eggs, yogurt, beans or fish all count.', 'Please make sure you eat something with protein today.'],
      nagging: ['Protein today? Eggs, yogurt, beans, fish. Pick one.', 'I am asking again: have you had protein today?'],
      snarky: ['Toast is not a protein. Eggs, yogurt, beans or fish are.', 'Biscuits do not count. Had some protein today?'],
      plain: [EAT_PROMPT + '?', 'Protein check: eggs, yogurt, beans or fish.'],
    },
  },
}

// Notification titles per type.
const TITLES = { pill: 'Pill time', move: 'Time to move', eat: 'Protein check', check: 'Check in' }

// A stable index so the wording varies across occurrences but the same
// occurrence always gets the same line.
function hashIndex (seed, n) {
  let h = 0
  const s = String(seed)
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return n > 0 ? h % n : 0
}

// The line for one reminder.
//   kind   profile kind ('self')
//   type   item type ('pill', 'move', 'eat')
//   voice  voice id
//   vars   { pill?, person?, move? }
//   seed   anything stable for the occurrence (its id), picks among the lines
function lineFor ({ kind = 'self', type, voice = DEFAULT_VOICE, vars = {}, seed = '' } = {}) {
  const byKind = LINES[kind] || LINES.self
  const byType = byKind[type] || byKind.pill
  const lines = byType[voice] || byType[DEFAULT_VOICE]
  let line = lines[hashIndex(seed, lines.length)]
  const move = vars.move || MOVES[hashIndex(seed + ':move', MOVES.length)]
  line = line.replace(/\{pill\}/g, vars.pill || 'pills').replace(/\{move\}/g, move).replace(/\{person\}/g, vars.person || '')
  return line.charAt(0).toUpperCase() + line.slice(1)
}

module.exports = { VOICES, VOICE_IDS, DEFAULT_VOICE, MOVES, EAT_PROMPT, LINES, TITLES, lineFor }
