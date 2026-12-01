// First run pieces: the tour cards (inline in setup, and again from About),
// the "all set" screen and the progress bar. Setup itself is in App.jsx.
// Mockup: https://claude.ai/artifact/PwE3q2Ezv9CECGJqY4Vjc4 (approved
// 2026-11-30).

import { useEffect, useState } from 'react'
import { Character } from './Characters.jsx'
import { colors as c, radius as r, SERIF } from './theme.js'

// The app icon (design/icon/pearcare.svg) with rounded corners.
export function AppIcon ({ size = 88 }) {
  return (
    <svg width={size} height={size} viewBox='0 0 100 100' aria-hidden='true'>
      <rect width='100' height='100' rx='22' fill='#1f3f2a' />
      <g transform='translate(50 51) scale(0.94) translate(-50 -51)'>
        <path d='M50 24 C 43 24 39 31 39 38 C 39 46 31 50 28 60 C 24 74 35 89 50 89 C 65 89 76 74 72 60 C 69 50 61 46 61 38 C 61 31 57 24 50 24 Z' fill='#aaca3a' />
        <path d='M50 24 C 57 24 61 31 61 38 C 61 46 69 50 72 60 C 76 74 65 89 50 89 Z' fill='#6f9a2c' />
        <path d='M50 25 C 50 19 52 15 56 12' stroke='#6b4a2b' strokeWidth='3' fill='none' strokeLinecap='round' />
        <path d='M53 18 C 58 12 66 12 69 15 C 65 20 58 21 53 18 Z' fill='#8fbf4a' />
        <path d='M50 76 C 40 69 40.5 59 46 59 C 48.5 59 50 61 50 62.5 C 50 61 51.5 59 54 59 C 59.5 59 60 69 50 76 Z' fill='#fffdf8' />
      </g>
    </svg>
  )
}

// The three tour cards, worded for the person (proposals/2026-11-30-owner-name-
// onboarding.md): reminders on time, a record of what was done, care together.
//   kind  the profile kind ('self', 'other', 'pet', 'child')
//   name  their name ('' for myself or when not given)
export function tourCards (kind, name) {
  const n = (name || '').trim()
  const self = !kind || kind === 'self'
  const whose = self ? 'your' : (n ? n + "'s" : 'their')
  const what = kind === 'pet' ? 'meals, walks and medicine' : kind === 'child' ? 'feeds, naps and medicine' : 'pills and tasks'
  return [
    { pic: 'bell', title: 'Reminders that come on time', body: self ? 'A gentle nudge for each pill, a little movement or some protein, in a voice you pick.' : 'A nudge when it is time for ' + whose + ' ' + what + ', even with the phone locked.' },
    { pic: 'log', title: 'A record of what was done', body: (self ? 'Every pill taken' : 'Every pill given') + ' and every task done is noted with the time, so anyone can see what happened today and in the last two weeks. Tap Did it for things that happen whenever.' },
    { pic: 'team', title: 'Care together', body: 'Family, a carer or a ' + (kind === 'pet' ? 'pet sitter' : 'helper') + ' can join from their own phone. Everyone sees the same record and nothing is done twice. It goes straight between your phones, locked so only you and them can read it. No account.' },
  ]
}

// One tour card: the picture, the title and the text, centred.
export function TourCard ({ card }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 12 }}>
      <Character key={card.pic} kind={card.pic} size={140} moving pop />
      <h2 style={{ margin: 0, fontSize: 26 }}>{card.title}</h2>
      <p style={{ margin: 0, color: c.text.secondary }}>{card.body}</p>
    </div>
  )
}

export function Dots ({ i, n }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'center', gap: 6 }} aria-label={'Card ' + (i + 1) + ' of ' + n}>
      {Array.from({ length: n }, (_, k) => <span key={k} style={{ width: k === i ? 22 : 10, height: 10, borderRadius: 5, background: k === i ? c.primary : c.border, transition: 'width .3s' }} />)}
    </div>
  )
}

// The tour again, from About: the same three cards over a scrim, for the
// person shown. Back and Next as an equal pair; Back stays in place, turned
// off, on the first card so Next never moves.
export function Tour ({ open, onDone, kind, name }) {
  const [i, setI] = useState(0)
  useEffect(() => { if (open) setI(0) }, [open])
  if (!open) return null
  const cards = tourCards(kind, name)
  const last = i === cards.length - 1
  return (
    <div role='dialog' aria-label='Tour' style={{ position: 'fixed', inset: 0, zIndex: 105, background: 'rgba(20,17,13,0.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 'calc(var(--pear-safe-top) + 24px) 24px calc(var(--pear-safe-bottom) + 24px)' }}>
      <div style={{ background: c.surface.card, borderRadius: r.xl, padding: '28px 24px 18px', width: '100%', maxWidth: 480, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ minHeight: 400 }}><TourCard card={cards[i]} /></div>
        <Dots i={i} n={cards.length} />
        <div className='pair'>
          <button className='btn secondary' disabled={i === 0} onClick={() => setI(i - 1)}>Back</button>
          {last
            ? <button className='btn' data-haptic='success' onClick={onDone}>Done</button>
            : <button className='btn' onClick={() => setI(i + 1)}>Next</button>}
        </div>
      </div>
    </div>
  )
}

// After setup. Adding the first pill is the one main action.
export function AllSet ({ kind, name, line, onAddPill, onLater }) {
  const n = (name || '').trim()
  const self = !kind || kind === 'self'
  const tasks = kind === 'pet' || kind === 'child'
  return (
    <div className='screen setup'>
      <div className='stage'>
        <Character kind={kind || 'self'} size={130} moving pop />
        <h1 style={{ margin: 0 }}>{self ? (n ? 'You are all set, ' + n : 'You are all set') : (n ? n + "'s" : 'Their') + ' day is ready'}</h1>
        {line && <section className='preview' style={{ width: '100%', margin: 0 }}><p className='voice' style={{ textAlign: 'center' }}>"{line}"</p></section>}
        <p style={{ margin: 0, color: c.text.secondary }}>This is how {self ? 'your' : 'their'} reminders will look. Invite family or a helper any time from Settings, Family.</p>
      </div>
      <div className='bottom'>
        <button className='btn' onClick={onAddPill}>{tasks ? 'Add their first task' : self ? 'Add my first pill' : 'Add their first pill'}</button>
        <button className='btn secondary' onClick={onLater}>I will do it later</button>
      </div>
    </div>
  )
}

// "2 of 4" with a bar, at the top of each setup step.
export function Progress ({ n, m }) {
  return (
    <div className='progress' role='progressbar' aria-valuemin={1} aria-valuemax={m} aria-valuenow={n} aria-label={'Step ' + n + ' of ' + m}>
      <div className='track'><div className='fill' style={{ width: (100 * n / m) + '%' }} /></div>
      <span className='count'>{n} of {m}</span>
    </div>
  )
}
