// Reminder wording, by profile kind, reminder type and voice.
//
// LINES[kind][type][voice] is a list of strings; lineFor picks one per
// reminder and fills in {pill}, {move} and {person} (lines with {person} only
// when the person gave a first name). First draft for "Looking after
// myself" (2026-11-28), for Tim to edit. Rules for new lines: warm under the
// teasing, never shame, no medical claims, no em dashes, and each line must
// read well with any pill name ("your {pill}") or with the default "pills".
//
// Lines are app constants. None of them cross the wire; the chosen voice is in
// the personal base pref:{profileId} row.

const { partOfDay } = require('./shareProjection')
const { listNames } = require('./together')

const VOICES = [
  { id: 'caring', label: 'Caring adult child', sample: 'Just checking you took your morning pills. Love you.' },
  { id: 'nagging', label: 'Nagging best friend', sample: 'Pills. Now. I will keep asking, you know I will.' },
  { id: 'snarky', label: 'Snarky friend', sample: 'Those pills will not swallow themselves. Sadly.' },
  { id: 'plain', label: 'Plain', sample: 'Time for your morning pills.' },
]
const VOICE_IDS = VOICES.map((v) => v.id)
const DEFAULT_VOICE = 'plain'

// Built-in movement prompts. The person picks which ones to use in Settings
// (stored on the movement item as `moves`, their own ones included); with no
// pick, the first five (MOVES) take turns. Gentle, chair-safe where possible.
const MOVE_LIBRARY = [
  'Stand up and do 10 squats',
  'Lift a can of soup 10 times with each arm',
  'Walk around the room twice',
  'Stand on one leg for 20 seconds, then the other',
  'Roll your shoulders 10 times',
  'March on the spot for 30 seconds',
  'Sit down and stand up 5 times without using your hands',
  'Hold a chair and rise up on your toes 10 times',
  'Reach your arms up high and hold for 10 seconds',
  'Walk to the front door and back',
  'Turn your head slowly left and right 5 times',
  'Squeeze a rolled-up sock 10 times with each hand',
]
const MOVES = MOVE_LIBRARY.slice(0, 5)

// The eating prompt shown in Settings and used for the daily nudge.
const EAT_PROMPT = 'Had some protein today? Eggs, yogurt, beans or fish all count'

const LINES = {
  self: {
    pill: {
      caring: [
        'Time for your {pill}. I worry when you forget.',
        'Could you take your {pill} now? It would put my mind at ease.',
        'Just checking in. Time for your {pill}. Love you.',
        'Time for your {pill}, with a glass of water if you can.',
        'Thinking of you. Have you had your {pill} yet?',
        'A little reminder from someone who wants you around for a long time: your {pill}.',
        'Hi {person}. Time for your {pill}. Love you.',
        '{person}, just checking you have had your {pill}.',
      ],
      nagging: [
        '{pill}. Now please. I am not going away.',
        'Have you taken your {pill} yet? I will ask again.',
        'Your {pill}. Today, not tomorrow.',
        'I know you saw this. {pill}. Go on.',
        'Me again. {pill}. You know the drill.',
        'Tap Took it once it is done. {pill}, please.',
        '{person}. {pill}. Now, please.',
        'I see you, {person}. Your {pill}. Go on.',
      ],
      snarky: [
        'Your {pill} called. It misses you.',
        'Fun fact: pills work better swallowed than admired. Your {pill}, please.',
        'Nobody else can take your {pill} for you. I checked.',
        'Ignoring your {pill}? Bold. Very bold. Go on then.',
        'Somewhere, your {pill} feels unwanted. Fix that.',
        'Breaking news: local person remembers their {pill}. Be that person.',
        '{person}, your {pill} is getting lonely.',
        'Earth to {person}: your {pill}.',
      ],
      plain: [
        'Time to take your {pill}.',
        'Due now: {pill}.',
        'Reminder: your {pill}.',
        'Due now: your {pill}.',
        'It is time for your {pill}.',
        'Please take your {pill} now.',
        '{person}, it is time for your {pill}.',
        'Reminder for {person}: your {pill}.',
      ],
    },
    move: {
      caring: [
        'A little movement would be lovely now: {move}.',
        'Could you do something for me? {move}.',
        'Every bit helps keep you strong. {move}.',
        'Time for a little stretch. {move}. Steady as you go.',
        'Something small for your balance: {move}.',
        'I like knowing you are moving. {move}.',
        '{person}, a little movement would be lovely: {move}.',
        'Look after yourself, {person}. {move}.',
      ],
      nagging: [
        'Up you get. {move}. No excuses.',
        'Movement time. {move}. I am watching.',
        'You said you would. {move}.',
        'Chair break. {move}. Right now.',
        'Do not make me come over there. {move}.',
        'One minute, that is all I want. {move}.',
        'Up you get, {person}. {move}.',
        '{person}, you promised. {move}.',
      ],
      snarky: [
        'That chair is getting too comfortable. {move}.',
        'Your couch filed a complaint. {move}.',
        'The remote can wait. {move}.',
        'Your knees asked me to send this. {move}.',
        'Gym membership: zero dollars. {move}.',
        'Legs still work? Prove it. {move}.',
        '{person}, the couch can manage without you. {move}.',
        'Prove those legs work, {person}. {move}.',
      ],
      plain: [
        'Time to move: {move}.',
        'Movement reminder: {move}.',
        '{move}.',
        'A quick break: {move}.',
        'Time for a little exercise: {move}.',
        'When you are ready: {move}.',
        '{person}, time to move: {move}.',
        'Movement for {person}: {move}.',
      ],
    },
    eat: {
      caring: [
        'Have you had some protein today? Eggs, yogurt, beans or fish all count.',
        'Please make sure you eat something with protein today.',
        'A boiled egg or some yogurt would do you good today.',
        'Protein keeps your muscles strong. Had some today?',
        'Did you eat properly today? A bit of cheese or some beans counts.',
        'Look after yourself. Some protein with your next meal, please.',
        '{person}, have you had some protein today? An egg would do.',
        'Eat something good today, {person}. Some protein, please.',
      ],
      nagging: [
        'Protein today? Eggs, yogurt, beans, fish. Pick one.',
        'I am asking again: have you had protein today?',
        'Tea is not a meal. Protein, please.',
        'Did you eat? Real food? With protein?',
        'Peanut butter on toast. Do it.',
        'I will keep asking until you eat some protein.',
        '{person}. Protein. Today.',
        'Did you eat properly, {person}? With protein?',
      ],
      snarky: [
        'Toast is not a protein. Eggs, yogurt, beans or fish are.',
        'Biscuits do not count. Had some protein today?',
        'Your muscles called. They want an egg.',
        'A cracker is not dinner. Some protein, please.',
        'Tuna: cheap, easy and not a biscuit. Just saying.',
        'Coffee counts as a food group only in your dreams. Protein?',
        '{person}, toast is not a protein. Just saying.',
        'Your muscles miss you, {person}. Feed them some protein.',
      ],
      plain: [
        EAT_PROMPT + '.',
        'Protein check: eggs, yogurt, beans or fish.',
        'Have you had some protein today?',
        'Reminder: include protein in your next meal.',
        'Protein today? Cheese, nuts and milk count too.',
        'Time for a meal with some protein.',
        '{person}, have you had some protein today?',
        'Protein check for {person}.',
      ],
    },
  },
}

// Lines that only read well about one pill.
const FOR_ONE = /misses you|\{pill\} (feels|is) /

// Notification titles per type.
const TITLES = { pill: 'Pill time', move: 'Time to move', eat: 'Protein check', check: 'To do' }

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
//   many   {pill} is several pills, so not a line written for one
function lineFor ({ kind = 'self', type, voice = DEFAULT_VOICE, vars = {}, seed = '', many = false } = {}) {
  const byKind = LINES[kind] || LINES.self
  const byType = byKind[type] || byKind.pill
  const all = byType[voice] || byType[DEFAULT_VOICE]
  // Lines with {person} are used only when the person gave a first name.
  const lines = all.filter((l) => (vars.person || !l.includes('{person}')) && !(many && FOR_ONE.test(l)))
  let line = lines[hashIndex(seed, lines.length)]
  const pool = Array.isArray(vars.moves) && vars.moves.length ? vars.moves : MOVES
  const move = vars.move || pool[hashIndex(seed + ':move', pool.length)]
  line = line.replace(/\{pill\}/g, vars.pill || 'pills').replace(/\{move\}/g, move).replace(/\{person\}/g, vars.person || '')
  return line.charAt(0).toUpperCase() + line.slice(1)
}

// The setup preview: a real reminder line that uses the name (plain voice).
function namePreview (person, pill = 'heart pill') {
  const line = LINES.self.pill.plain.find((l) => l.includes('{person}'))
  if (!person || !line) return lineFor({ type: 'pill', voice: 'plain', vars: { pill }, seed: 'preview' })
  const out = line.replace(/\{person\}/g, person).replace(/\{pill\}/g, pill)
  return out.charAt(0).toUpperCase() + out.slice(1)
}

// A reminder on a helper's phone ("Remind me too"): the helper is not the one
// taking the pill, so it names the person plainly and uses no voice.
//   person  the helped person's first name ('' when they gave none)
function helperReminder ({ type, person = '', pill = '' } = {}) {
  const who = String(person || '').trim()
  const name = String(pill || '').trim()
  if (type === 'pill') {
    return {
      title: (who ? who + ': ' : '') + (name || 'Pills'),
      body: who ? 'Time for ' + who + "'s " + (name || 'pills') + '.' : 'Time for their ' + (name || 'pills') + '.',
    }
  }
  const title = (who ? who + ': ' : '') + (TITLES[type] || 'Reminder')
  if (type === 'move') return { title, body: who ? 'Time for ' + who + ' to move.' : 'Time for them to move.' }
  if (type === 'eat') return { title, body: who ? 'Protein check for ' + who + '.' : 'Time for their protein check.' }
  // A task: its name is the title ("Rex: Walk").
  return { title: (who ? who + ': ' : '') + (name || 'To do'), body: who ? 'Time to do this for ' + who + '.' : 'Time to do this.' }
}

// "Morning pills", for a pet "Morning medicines".
const togetherWords = (slot, kind) => partOfDay(slot) + (kind === 'pet' ? ' medicines' : ' pills')

// "Morning pills: 5", or "Mum's morning pills: 5" for someone else.
//   o    { slot, pills }
//   who  as for reminderWords
function togetherTitle (o, who) {
  const other = who.helped || (who.kind && who.kind !== 'self')
  const words = togetherWords(o.slot, who.kind)
  return (other && who.name ? who.name + "'s " + words.toLowerCase() : words) + ': ' + o.pills.length
}

// The voice's line about several pills at once.
const togetherLine = (o, who, person) => lineFor({ kind: who.kind, type: 'pill', voice: who.voice, vars: { pill: togetherWords(o.slot).toLowerCase(), person }, seed: o.id, many: true })
  .replace(/([.!?] )([a-z])/g, (_, end, c) => end + c.toUpperCase())

// Title and body of a reminder's notification.
//   o     the occurrence { id, type, name, moves }, or { id, slot, pills } (src/together.js)
//   who   the person { helped, kind, name, voice }
//   hide  name no medicine and no person ("Hide names on the lock screen")
function reminderWords (o, who, hide = false) {
  const other = who.helped || (who.kind && who.kind !== 'self')
  if (o.pills && o.pills.length > 1) {
    if (hide) return other ? { title: 'Time for some pills', body: 'Open PearCare to see who they are for.' } : { title: 'Time for your pills', body: 'Open PearCare to see which ones.' }
    return { title: togetherTitle(o, who), body: listNames(o.pills) + '.' + (other ? '' : '\n' + togetherLine(o, who, who.name)) }
  }
  if (o.pills) o = o.pills[0]
  if (hide && other) return { title: o.type === 'pill' ? 'Time for a pill' : (TITLES[o.type] || 'Reminder'), body: 'Open PearCare to see who it is for.' }
  if (hide && o.type === 'pill') return { title: 'Time for your pill', body: 'Open PearCare to see which one.' }
  if (other) return helperReminder({ type: o.type, person: who.name, pill: o.name })
  return {
    title: o.type === 'pill' ? o.name : (TITLES[o.type] || 'Reminder'),
    body: lineFor({ kind: who.kind, type: o.type, voice: who.voice, vars: { pill: o.name, person: hide ? '' : who.name, moves: o.moves }, seed: o.id }),
  }
}

module.exports = { reminderWords, togetherWords, togetherLine, helperReminder, namePreview, VOICES, VOICE_IDS, DEFAULT_VOICE, MOVES, MOVE_LIBRARY, EAT_PROMPT, LINES, TITLES, lineFor }
