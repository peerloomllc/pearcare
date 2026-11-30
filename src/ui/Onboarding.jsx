// First run: the welcome screen, the tour (also opened from About) and the
// "all set" screen after setup. Setup itself is in App.jsx. Mockups:
// OnbWelcome, OnbTour, OnbSetup and OnbDone (approved 2026-11-29).

import { useEffect, useState } from 'react'
import { Alarm, ChatCircleText, BellRinging, ShieldCheck, Check } from '@phosphor-icons/react'
import { VOICES } from '../voices.js'
import { colors as c, radius as r, SERIF } from './theme.js'

// The app icon (design/icon/pearcare.svg) with rounded corners.
function AppIcon ({ size = 88 }) {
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

export function Welcome ({ onStart, onFollow, onLink }) {
  return (
    <div className='screen setup'>
      <div className='stage'>
        <AppIcon />
        <h1 style={{ margin: 0, fontSize: 40 }}>PearCare</h1>
        <p style={{ margin: 0, fontSize: 21 }}>Reminders for your pills, a little movement and a good meal, in a voice you choose.</p>
        <section className='note' style={{ width: '100%', transform: 'rotate(-1deg)', marginTop: 10 }}>
          <p className='voice' style={{ fontSize: 21 }}>"Thinking of you. Have you had your heart pill yet?"</p>
        </section>
        <p className='muted small' style={{ margin: '6px 0 0' }}>Private: no account, no server, no ads.</p>
      </div>
      <div className='bottom'>
        <button className='btn' onClick={onStart}>Get started</button>
        <button className='btn plain' onClick={onFollow}>Someone sent me a PearCare link</button>
        {onLink && <button className='btn plain' onClick={onLink}>I already use PearCare on another phone</button>}
      </div>
    </div>
  )
}

const TOUR = [
  { Icon: Alarm, title: 'Reminders that come on time', body: <>PearCare reminds you when it is time for a pill, a little movement or some protein.</> },
  {
    Icon: ChatCircleText,
    title: 'A voice you choose',
    body: <>Pick who reminds you: a caring child, a nagging friend, a snarky friend or plain words.</>,
    sample: (VOICES.find((v) => v.id === 'caring') || VOICES[0]).sample,
  },
  { Icon: BellRinging, title: 'Answer right from the reminder', body: <>Tap <b style={{ color: c.text.primary }}>Took it</b> or <b style={{ color: c.text.primary }}>Later</b> on the notification, even with your phone locked. Later asks again in 10 minutes.</> },
  { Icon: ShieldCheck, title: 'Private by design', body: <>Everything stays on your phone. If you want, family can see your day, and only what you choose.</> },
]

// The tour, in the suite's GuidedTour shape: one card at a time over a scrim,
// dots, Back and Next as an equal pair. Back stays in place on the first card
// (turned off) so Next never moves. `lastLabel` is "Set it up" on first run and
// "Done" from About.
export function Tour ({ open, onDone, lastLabel }) {
  const [i, setI] = useState(0)
  useEffect(() => { if (open) setI(0) }, [open])
  if (!open) return null
  const step = TOUR[i]
  const last = i === TOUR.length - 1
  return (
    <div role='dialog' aria-label='Tour' style={{ position: 'fixed', inset: 0, zIndex: 105, background: 'rgba(20,17,13,0.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 'calc(var(--pear-safe-top) + 24px) 24px calc(var(--pear-safe-bottom) + 24px)' }}>
      <div style={{ background: c.surface.card, borderRadius: r.xl, padding: '28px 24px 18px', width: '100%', maxWidth: 480, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14, textAlign: 'center' }}>
        <div className='disc' style={{ width: 76, height: 76 }}><step.Icon size={40} weight='regular' /></div>
        <h2 style={{ margin: 0, fontSize: 26, minHeight: 68, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{step.title}</h2>
        <div style={{ minHeight: 236, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <p style={{ margin: 0, color: c.text.secondary }}>{step.body}</p>
          {step.sample && <p style={{ margin: 0, fontFamily: SERIF, fontWeight: 500, fontSize: 21, lineHeight: 1.4 }}>"{step.sample}"</p>}
        </div>
        <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }} aria-label={'Card ' + (i + 1) + ' of ' + TOUR.length}>
          {TOUR.map((_, k) => <span key={k} style={{ width: 10, height: 10, borderRadius: '50%', background: k === i ? c.primary : c.border }} />)}
        </div>
        <div className='pair' style={{ width: '100%', marginTop: 4 }}>
          <button className='btn secondary' disabled={i === 0} onClick={() => setI(i - 1)}>Back</button>
          {last
            ? <button className='btn' data-haptic='success' onClick={onDone}>{lastLabel}</button>
            : <button className='btn' onClick={() => setI(i + 1)}>Next</button>}
        </div>
        {/* Hidden, not removed, on the last card, so the card keeps its height. */}
        <button className='btn plain' style={{ margin: 0, visibility: last ? 'hidden' : 'visible' }} onClick={onDone}>Skip the tour</button>
      </div>
    </div>
  )
}

// After setup. Adding the first pill is the one main action.
export function AllSet ({ name, other, pet, child, onAddPill, onLater }) {
  const n = (name || '').trim()
  return (
    <div className='screen setup'>
      <div className='stage'>
        <div className='disc' style={{ width: 96, height: 96 }}><Check size={52} weight='bold' /></div>
        <h1 style={{ margin: 0 }}>{n && !other ? 'You are all set, ' + n : 'You are all set'}</h1>
        <p style={{ margin: 0, fontSize: 21 }}>{pet
          ? 'Now add ' + (n ? n + "'s" : 'their') + (child ? ' first task, such as a feed or a bath: its name and when.' : ' first task, such as a walk or a meal: its name and when.')
          : other
          ? 'Now add ' + (n ? n + "'s" : 'their') + ' first pill. It takes a few seconds: its name and when they take it.'
          : 'Now add your first pill. It takes a few seconds: its name and when you take it.'}</p>
      </div>
      <div className='bottom'>
        <button className='btn' onClick={onAddPill}>{pet ? 'Add their first task' : other ? 'Add their first pill' : 'Add my first pill'}</button>
        <button className='btn plain' onClick={onLater}>I will do it later</button>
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
