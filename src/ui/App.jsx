// PearCare UI. One action per screen, large text, plain words. Screens:
//   setup (your name, who, their name, tour, stage or voice, notifications,
//   alarms, share the care; src/onboarding.js) -> all set -> today -> editor,
//   settings, about. Today, Settings and About are tabs; setup and the editor
//   have no tab bar. Look and feel: DESIGN.md (Kitchen Note).
//   Following someone else's day (src/ui/Follow.jsx): your name step or Settings -> join -> shared
//   with me. Someone with no profile of their own has "Shared with me" in place of Today.
//   Own devices (src/ui/Devices.jsx): Settings > Your devices shows a QR; the new device reads it on the
//   join screen ("I already use PearCare on another phone" on the first setup step) and goes straight to Today.
//   Helping someone (src/ui/Helping.jsx): the same join screen with a "Can help" link; once
//   approved the person helped is a profile on Today, with a switcher when there are two.

import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckSquare, Square, MinusSquare, CaretRight, Plus, Check, Bell, Warning, BellRinging, UsersThree, TextAa, HandHeart, DeviceMobile, X, HardDrives, LockKey, Lock } from '@phosphor-icons/react'
import { call, on, haptic, plainError } from './ipc.js'
import { SCREENSHOT_ROUTE } from './screenshot-fixtures.js'
import { VOICES, MOVES, MOVE_LIBRARY, EAT_PROMPT, lineFor, namePreview, helperReminder, togetherLine, togetherWords } from '../voices.js'
import About, { DonationNudge } from './About.jsx'
import WhatsNew, { readWhatsNew } from './WhatsNew.jsx'
import Sharing, { NewShare, Invite } from './Sharing.jsx'
import SeederSection from './Seeder.jsx'
import BackupSection, { BackupCard, OpenBackup } from './Backup.jsx'
import YourDevices, { nameSelfOnce } from './Devices.jsx'
import { HelpRequests, HelperList, MyHelpCards, PeopleIHelp, NewHelper, HelpInvite } from './Helping.jsx'
import { SharedWithMe, JoinFollow, FollowList, useFollows } from './Follow.jsx'
import { Tour, AllSet, Progress, AppIcon, TourCard, tourCards, Dots } from './Onboarding.jsx'
import { Character } from './Characters.jsx'
import { setupSteps, stepsFor, stepProgress, startScreen } from '../onboarding.js'
import NotifyButton from './NotifyButton.jsx'
import { BottomSheet, TabBar, Toggle, ThemePicker, TopBar, Collapsible, RoundIcon, getBackDepth, subscribeBackDepth, popBackLayer } from './components.jsx'
import { colors as c, setTheme, loadTheme, setSystemScheme, currentTheme } from './theme.js'
import { todayYmd, clockWords, phoneZone, otherClock, setShownZone, shownZone, clockThere, whoseTime, zoneLine } from './dates.js'
import { isZone, clockIn, instantIn, cityOf } from '../zone.js'
import { addDays, isLate } from '../schedule.js'
import { togetherId } from '../together.js'
import { twiceWords } from '../marks.js'
import { defaultTextSize } from '../textSize.js'

// Where first run got to: a setup step name, or 'allset', 'done', 'follow' or
// 'help' (see src/onboarding.js).
const SETUP_KEY = 'pearcare:setupStep'
const store = {
  get (k) { try { return window.localStorage.getItem(k) } catch { return null } },
  set (k, v) { try { window.localStorage.setItem(k, v) } catch {} },
}

const todayDate = () => new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', timeZone: shownZone() || undefined })
const todayWeekday = () => new Date().toLocaleDateString(undefined, { weekday: 'long', timeZone: shownZone() || undefined })

// 08:00 -> "8:00 am" (or the phone's own style).
function timeWords (hhmm) {
  if (!hhmm || !hhmm.includes(':')) return ''
  const [h, m] = hhmm.split(':').map(Number)
  const d = new Date(2000, 0, 1, h, m)
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

const AFTER_DONE_UNITS = [
  ['minutes', 'Minutes'],
  ['hours', 'Hours'],
  ['days', 'Days'],
  ['weeks', 'Weeks'],
]
const AFTER_DONE_LIMITS = { minutes: 1440, hours: 168, days: 365, weeks: 52 }
const AFTER_DONE_MS = { minutes: 60 * 1000, hours: 60 * 60 * 1000, days: 86400000, weeks: 7 * 86400000 }

function unitWord (value, unit) {
  const n = Number(value) || 0
  const singular = unit.endsWith('s') ? unit.slice(0, -1) : unit
  return n + ' ' + (n === 1 ? singular : unit)
}

function afterDoneWords (a) {
  if (!a || !a.unit) return ''
  return 'Every ' + unitWord(a.value, a.unit) + ' after done'
}

function scheduleSummary (s) {
  if (s?.afterDone) return afterDoneWords(s.afterDone)
  if (s?.times?.length) return s.times.map(timeWords).join(', ')
  return 'When noted'
}

// ISO weekday 1 (Monday) to 7 in the phone's language. January 1, 2024 was a Monday.
const weekdayWord = (n, weekday = 'short') => new Date(2024, 0, n).toLocaleDateString(undefined, { weekday })
// "Mon, Thu", or null for every day.
const daysSummary = (s) => (s?.times?.length && s.days?.length ? s.days.map((n) => weekdayWord(n)).join(', ') : null)

// `from`: the day it is said on (yyyymmdd), today unless given.
function dueMomentWords (ms, from) {
  if (!Number.isFinite(ms)) return 'Ready'
  const zone = shownZone()
  const ymd = clockIn(zone, ms).date
  const today = clockThere().date
  const t = clockWords(ms, zone)
  if (ymd === (from || today)) return t
  if (ymd === addDays(today, 1)) return 'Tomorrow, ' + t
  if (ymd === addDays(today, -1)) return 'Yesterday, ' + t
  return new Date(ms).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: zone || undefined }) + ', ' + t
}

function isOverdue (o, nowMs) {
  return !!(o && o.afterDone && !o.status && Number.isFinite(o.dueAt) && o.dueAt <= nowMs)
}

function dueMsOf (o) {
  if (o.afterDone) return Number.isFinite(o.dueAt) ? o.dueAt : 0
  if (o.date && o.time && o.time.includes(':')) return instantIn(shownZone(), o.date, o.time)
  return Number.MAX_SAFE_INTEGER
}
const notMarked = (o, nowMs) => isLate(o, dueMsOf(o), nowMs)

// "Taken at 8:12 AM by Ben" for one mark of a dose ({ at, me, name }). `me` is
// there when more than one person uses the record. A moment still to come is a
// phone whose clock runs ahead, so it is left out.
function markWords (done, m, date) {
  const by = m.me ? 'you' : m.me === false ? (m.name || 'someone else') : ''
  return done + (m.at > 0 && m.at < Date.now() + 60_000 ? ' at ' + dueMomentWords(m.at, date) : '') + (by ? ' by ' + by : '')
}
const twiceTime = (ms) => clockWords(ms, shownZone())

// A pill whose time is more than an hour away: taking it now is asked about first.
const EARLY_MS = 60 * 60 * 1000
const isEarly = (o, nowMs) => o.type === 'pill' && !o.status && dueMsOf(o) - nowMs > EARLY_MS

const isAndroid = () => window.__pearPlatform === 'android'

// The phone's light or dark setting for the 'Phone' theme, and the status bar
// and pre-JS background in the shell to match whatever is showing.
function useTheme () {
  const [mode, setMode] = useState(loadTheme)
  const [system, setSystem] = useState(null)
  useEffect(() => {
    const take = (res) => { const s = res?.scheme === 'dark' ? 'dark' : res?.scheme === 'light' ? 'light' : null; if (s) { setSystemScheme(s); setSystem(s) } }
    const off = on('shell:colorScheme', take)
    call('shell:colorScheme:get', {}).then(take).catch(() => {})
    return off
  }, [])
  useEffect(() => {
    const t = currentTheme()
    // `override` keeps the iOS keyboard on the app's theme. Phone sends null.
    call('shell:statusBar:set', { theme: t, override: mode === 'auto' ? null : t }).catch(() => {})
  }, [mode, system])
  const pick = (m) => { setTheme(m); setMode(m) }
  return [mode, pick]
}

export default function App () {
  // Own devices name themselves after their model (Settings > Your devices).
  useEffect(() => {
    // Also every 30 s, so a save that went nowhere (made before linking) is
    // retried; nameSelfOnce does nothing once the name shows.
    const t = setTimeout(() => { nameSelfOnce().catch(() => {}) }, 4000)
    const iv = setInterval(() => { nameSelfOnce().catch(() => {}) }, 30000)
    const offs = ['app:active', 'care:changed', 'paired'].map((ev) => on(ev, () => { nameSelfOnce().catch(() => {}) }))
    return () => { clearTimeout(t); clearInterval(iv); offs.forEach((f) => f()) }
  }, [])
  useEffect(() => { call('shell:textSize:get', {}).then((r) => markTextSize(r?.size || 100)).catch(() => {}) }, [])
  // Global haptics, as in PearList: one listener buzzes on every tap of a
  // button or tappable, so no control needs its own call. `data-haptic` asks
  // for a stronger cue: 'success' for completing, 'warn' for destructive.
  useEffect(() => {
    const onTap = (e) => {
      const el = e.target?.closest?.('button, a, [role="button"], [role="radio"], label, input[type="checkbox"], input[type="radio"]')
      if (!el || el.disabled) return
      haptic(el.dataset?.haptic || 'light')
    }
    document.addEventListener('click', onTap, true)
    return () => document.removeEventListener('click', onTap, true)
  }, [])
  const [status, setStatus] = useState(null)
  // No size picked yet: follow the phone's text size (src/textSize.js).
  useEffect(() => {
    if (!status) return
    const follow = () => call('shell:textSize:get', {}).then((r) => {
      if (r?.stored) return
      const want = defaultTextSize(status, r?.phone)
      if (r?.size !== want) { markTextSize(want); call('shell:textSize:set', { size: want, auto: true }).catch(() => {}) }
    }).catch(() => {})
    follow()
    return on('app:active', follow)
  }, [status])
  setShownZone(status?.active?.zone)
  // Their time zone can change, or arrive, while PearCare is open.
  useEffect(() => {
    const check = () => call('care:status', {}).then((st) => setStatus((cur) => (cur && st && cur.active?.id === st.active?.id && cur.active?.zone !== st.active?.zone ? st : cur))).catch(() => {})
    const offs = ['app:active', 'care:changed', 'group:updated'].map((ev) => on(ev, check))
    return () => offs.forEach((f) => f())
  }, [])
  const [error, setError] = useState(null)
  const [screen, setScreen] = useState({ name: 'loading' })
  const [themeMode, setThemeMode] = useTheme()
  // The tour again, from About.
  const [tour, setTour] = useState(false)
  // The notes to show after an update, or null, and whether their sheet is open.
  const [notes, setNotes] = useState(null)
  const [notesOpen, setNotesOpen] = useState(false)
  // Asked once when the app opens, so setup knows up front whether this phone
  // gets the alarms step, and "N of M" counts the right number of steps.
  const [steps, setSteps] = useState(() => setupSteps({ platform: window.__pearPlatform }))

  const loadStatus = useCallback(async () => {
    try {
      const st = await call('care:status', {})
      setStatus(st)
      return st
    } catch (e) { setError(plainError(e, 'PearCare could not open. Close it and open it again.')); return null }
  }, [])

  useEffect(() => {
    (async () => {
      const [st, alarms] = await Promise.all([
        loadStatus(),
        isAndroid() ? call('shell:alarms:status', {}).catch(() => null) : null,
      ])
      if (!st) return
      setNotes(readWhatsNew(!!(st.hasProfile || st.following > 0 || st.helping > 0)))
      setSteps(setupSteps({ platform: window.__pearPlatform, alarms }))
      // Store screenshot mode opens the scene's screen (screenshot-fixtures.js).
      if (SCREENSHOT_ROUTE) { setScreen(SCREENSHOT_ROUTE); return }
      const start = startScreen({ hasProfile: st.hasProfile, stored: store.get(SETUP_KEY), following: st.following || 0, helping: st.helping || 0 })
      // Opened from a "Can see" link: the join screen first, with it filled in.
      const link = (await call('shell:link:take', {}).catch(() => null))?.url
      if (link) { setScreen({ name: 'join', link, back: start }); return }
      setScreen(start)
    })()
  }, [loadStatus])

  // A link opened while the app runs.
  const screenRef = useRef(screen)
  screenRef.current = screen
  useEffect(() => on('link:invite', async () => {
    const link = (await call('shell:link:take', {}).catch(() => null))?.url
    if (!link) return
    setTour(false)
    const cur = screenRef.current
    setScreen({ name: 'join', link, back: cur.name === 'join' ? cur.back : cur })
  }), [])

  // Linked while the page was loaded again, so the join screen that waited for it is gone.
  useEffect(() => on('paired', (d) => {
    if (d?.role === 'secondary' && screenRef.current.name !== 'join') setScreen({ name: 'join', mode: 'pair', linked: true })
  }), [])

  // Home: Today, or "Shared with me" for someone who only follows.
  const home = status && !status.hasProfile && !(status.helping > 0) ? 'shared' : 'today'

  // Hardware back: close open overlays (sheets, scanner, tour) first; otherwise
  // the join screen goes back where it came from and anything else goes home.
  const [backDepth, setBackDepth] = useState(() => getBackDepth())
  useEffect(() => subscribeBackDepth(setBackDepth), [])
  useEffect(() => {
    const canGoBack = backDepth > 0 || tour || screen.name === 'edit' || screen.name === 'settings' || screen.name === 'about' || screen.name === 'join' || screen.name === 'backup'
    call('shell:navState', { canGoBack }).catch(() => {})
    return on('back', () => {
      if (popBackLayer()) return
      if (tour) { setTour(false); return }
      setScreen(screen.back || { name: home })
    })
  }, [backDepth, tour, screen, home])

  // The notes wait until the home screen has nothing else open over it.
  const atHome = screen.name === 'today' || screen.name === 'shared'
  useEffect(() => { if (notes && !notesOpen && atHome && !tour && backDepth === 0) setNotesOpen(true) }, [notes, notesOpen, atHome, tour, backDepth])
  const closeNotes = () => { setNotesOpen(false); setNotes(null) }

  const tourOverlay = <Tour open={tour} kind={status?.active?.kind || status?.kind} name={status?.active?.own === false ? status?.active?.name : status?.name} onDone={() => setTour(false)} />
  // Start setup (no profile of their own yet) at your name.
  const startSetup = () => { store.set(SETUP_KEY, 'me'); setScreen({ name: 'setup', step: 'me' }) }
  const finish = (next) => { store.set(SETUP_KEY, 'done'); setScreen(next) }

  if (error) return <div className='screen'><h1>Something went wrong</h1><p>{error}</p><button className='btn' onClick={() => { setError(null); setScreen({ name: 'loading' }); loadStatus().catch(() => {}) }}>Try again</button></div>
  if (screen.name === 'loading') return <div className='screen'><p className='muted'>Opening...</p></div>
  if (screen.name === 'join') {
    return (
      <JoinFollow
        key={screen.link || 'paste'}
        link={screen.link}
        mode={screen.mode}
        linked={screen.linked}
        defaultName={status?.me || status?.name || ''}
        onBack={() => setScreen(screen.back || { name: home })}
        onJoined={async (r) => {
          const st = await loadStatus()
          if (r && r.pair) {
            // Linked to the person's other phone: their profile, no setup.
            store.set(SETUP_KEY, 'done')
            call('shell:reminders:sync', {}).catch(() => {})
            setScreen({ name: 'today' })
          } else if (r && r.help) {
            if (st && !st.hasProfile && (!store.get(SETUP_KEY) || ['me', 'follow'].includes(store.get(SETUP_KEY)))) store.set(SETUP_KEY, 'help')
            setScreen({ name: 'today' })
          } else if (st && !st.hasProfile && !(st.helping > 0)) {
            // Mid-setup of their own reminders stays where it was; otherwise this
            // phone now only follows.
            if (!store.get(SETUP_KEY) || store.get(SETUP_KEY) === 'me') store.set(SETUP_KEY, 'follow')
            setScreen({ name: 'shared' })
          } else setScreen({ name: 'today' })
        }}
      />
    )
  }
  if (screen.name === 'backup') {
    return (
      <OpenBackup
        onBack={() => setScreen(screen.back)}
        onDone={async (r) => {
          await loadStatus()
          if (!r.added.length) return setScreen(screen.back)
          store.set(SETUP_KEY, 'done')
          await call('shell:notifications:request', {}).catch(() => {})
          call('shell:reminders:sync', {}).catch(() => {})
          setScreen({ name: 'today' })
        }}
      />
    )
  }
  if (screen.name === 'setup') {
    return (
      <Setup
        step={screen.step}
        steps={steps}
        status={status}
        go={(step) => {
          // Setup's 'done' is the "all set" screen.
          const to = step === 'done' ? 'allset' : step
          store.set(SETUP_KEY, to)
          setScreen(to === 'allset' ? { name: 'allset' } : { name: 'setup', step: to })
        }}
        reload={loadStatus}
        onFollow={() => setScreen({ name: 'join', back: { name: 'setup', step: 'me' } })}
        onLink={() => setScreen({ name: 'join', mode: 'pair', back: { name: 'setup', step: 'me' } })}
        onBackup={() => setScreen({ name: 'backup', back: { name: 'setup', step: 'me' } })}
      />
    )
  }
  if (screen.name === 'allset') {
    return <AllSet kind={status?.kind} name={status?.name} line={firstLine(status)} onAddPill={() => finish({ name: 'edit', item: null, type: hasMedicine(status?.kind) ? 'check' : undefined })} onLater={() => finish({ name: 'today' })} />
  }
  if (screen.name === 'edit') return <EditPill item={screen.item} type={screen.type} medicine={hasMedicine(status?.active?.kind)} picks={quickPicks(status?.active?.kind, status?.active?.stage)} carer={!!status?.active?.kind && status.active.kind !== 'self'} who={status?.active?.name} done={() => setScreen({ name: 'today' })} />

  // Top-level screens: scrolling content over the tab bar.
  let body
  const join = () => setScreen({ name: 'join', back: screen })
  if (screen.name === 'settings') body = <Settings key={status?.profileId || 'none'} status={status} reload={loadStatus} themeMode={themeMode} setThemeMode={setThemeMode} onFollow={join} onBackup={() => setScreen({ name: 'backup', back: screen })} onSetUp={status && !status.hasProfile ? startSetup : null} />
  else if (screen.name === 'about') body = <About onTour={status?.hasProfile || status?.helping > 0 ? () => setTour(true) : null} />
  else if (home === 'shared') {
    body = <SharedWithMe onAdd={join} onSetUp={startSetup} />
  } else body = <Today status={status} open={setScreen} reload={loadStatus} onSetUp={status && !status.hasProfile ? startSetup : null} />
  const tab = screen.name === 'settings' || screen.name === 'about' ? screen.name : home
  return (
    <div className='app'>
      <div className='scroll' key={tab}>{body}</div>
      <TabBar active={tab} home={home} onChange={(key) => setScreen({ name: key })} />
      {tab === 'today' && !notes && <DonationNudge />}
      {notes && <WhatsNew open={notesOpen} sections={notes} onClose={closeNotes} />}
      {tourOverlay}
    </div>
  )
}

// --- setup --------------------------------------------------------------------

// Words for the name of someone looked after, by kind.
const NAME_WORDS = {
  other: { title: 'What is their name?', label: 'Their first name', placeholder: 'For example: Mum', ask: 'Please type their first name.' },
  pet: { title: 'What is your pet\'s name?', label: 'Your pet\'s name', placeholder: 'For example: Rex', ask: 'Please type your pet\'s name.' },
  child: { title: 'What is your child\'s name?', label: 'Your child\'s name', placeholder: 'For example: Mia', ask: 'Please type your child\'s name.' },
}
const nameWords = (kind) => NAME_WORDS[kind] || NAME_WORDS.other

// A child's stage only changes the quick picks (proposals/2026-11-30-child-profile.md).
const STAGES = [['baby', 'Baby'], ['older', 'Older child']]

// Quick picks when adding a task: one tap fills the name.
function quickPicks (kind, stage) {
  if (kind === 'pet') return ['Feed', 'Walk', 'Brush', 'Vet visit']
  if (kind === 'child') return stage === 'baby' ? ['Feed', 'Diaper', 'Asleep', 'Awake'] : ['Bath', 'Homework', 'Bedtime', 'Brush teeth']
  return []
}
// Pets and children have medicine, not pills.
const hasMedicine = (kind) => kind === 'pet' || kind === 'child'


// One voice as a choice: label, sample line, a tick when picked (so the choice
// never shows by color alone).
function VoiceChoice ({ v, on: isOn, onPick }) {
  return (
    <button className={'choice' + (isOn ? ' on' : '')} aria-pressed={isOn} onClick={onPick}>
      <span className='body'>
        {v.label}
        <span className='sub'>"{v.sample}"</span>
      </span>
      {isOn && <Check size={28} weight='bold' color={c.primary} />}
    </button>
  )
}

// One setup step: the progress bar, the heading, the step's own content and a
// footer with Back and Next as an equal pair, plus Skip or Not now where the
// step has one. The footer sticks to the bottom of the screen.
// The reminder a person's first one will look like, for the name step and
// "all set": plain carer wording for anyone but myself.
function sampleLine (kind, name) {
  const n = (name || '').trim()
  if (!kind || kind === 'self') return namePreview(n)
  if (kind === 'pet' || kind === 'child') {
    const t = helperReminder({ type: 'check', person: n, pill: kind === 'child' ? 'Feed' : 'Walk' })
    return t.title + '. ' + t.body
  }
  return helperReminder({ type: 'pill', person: n, pill: 'heart pill' }).body
}
const firstLine = (status) => sampleLine(status?.kind, status?.name)

// The phone owner's name before the personal base exists (step 1 of setup):
// kept here until "who" makes the profile, then written as pref:me.
const OWNER_KEY = 'pearcare:ownerName'

// One setup step: progress (or, on the first step, the app's name), an
// optional picture, the heading, the step's own content and a footer with
// Back and Next as an equal pair, plus Skip or Not now where the step has one.
// Text under a centred picture is centred (DESIGN.md); form labels stay left.
function StepPage ({ step, steps, title, lead, hero, children, back, next, nextLabel, nextDisabled, skip, skipLabel = 'Skip', foot, brand }) {
  const { n, m } = stepProgress(step, steps)
  return (
    <div className='screen setup'>
      {brand
        ? <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10, marginBottom: 4 }}><AppIcon size={40} /><b style={{ fontFamily: 'var(--serif, Literata), Georgia, serif', fontSize: 22 }}>PearCare</b></div>
        : <Progress n={n} m={m} />}
      {hero && <div style={{ display: 'flex', justifyContent: 'center', margin: '8px 0 4px' }}>{hero}</div>}
      {title && <h1 style={{ textAlign: 'center' }}>{title}</h1>}
      {lead && <p className='muted' style={{ textAlign: 'center', marginTop: 0 }}>{lead}</p>}
      {children}
      <div className='foot'>
        {foot || (
          <>
            <div className='pair'>
              <button className='btn secondary' disabled={!back} onClick={back || undefined}>Back</button>
              <button className='btn' disabled={nextDisabled} onClick={next}>{nextLabel || 'Next'}</button>
            </div>
            {skip ? <button className='btn plain' onClick={skip}>{skipLabel}</button> : <div className='btn plain' aria-hidden='true' style={{ visibility: 'hidden' }} />}
          </>
        )}
      </div>
    </div>
  )
}

// The four kinds as picture cards (who are you caring for?).
const KIND_CARDS = [
  { kind: 'self', label: 'Myself', sub: 'My own pills and a little movement' },
  { kind: 'other', label: 'Someone else', sub: 'Mum, Dad or a partner' },
  { kind: 'pet', label: 'A pet', sub: 'Meals, walks and medicine' },
  { kind: 'child', label: 'A child', sub: 'Feeds, naps and medicine' },
]

// A picture card: the character, a label and a line under it. Equal rows so
// labels line up across the grid.
function PictureCard ({ pic, label, sub, on: isOn, onPick, size = 88 }) {
  return (
    <button className={'pic-card' + (isOn ? ' on' : '')} aria-pressed={isOn} onClick={onPick}>
      <Character kind={pic} size={size} moving={isOn} />
      <span className='pic-label'>{label}</span>
      <span className='pic-sub'>{sub}</span>
      {isOn && <span className='pic-tick' aria-hidden='true'><Check size={18} weight='bold' /></span>}
    </button>
  )
}

function Setup ({ step, steps, status, go, reload, onFollow, onLink, onBackup }) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [kind, setKind] = useState(status?.hasProfile ? status.kind : null)
  const [me, setMe] = useState(() => status?.me || store.get(OWNER_KEY) || '')
  const [name, setName] = useState(status?.kind && status.kind !== 'self' ? (status?.name || '') : '')
  const [stage, setStage] = useState(status?.stage || null)
  const [voice, setVoice] = useState(status?.pref?.voice || null)
  const [slide, setSlide] = useState(0)
  const [sheet, setSheet] = useState(null) // share step: { mode: 'newHelp' | 'help' | 'newSee' | 'see', item }
  const k = status?.hasProfile ? status.kind : kind
  const list = stepsFor(steps, k)
  const nextOf = (s) => list[list.indexOf(s) + 1] || 'done'
  const prevOf = (s) => list[list.indexOf(s) - 1] || null
  const person = k && k !== 'self' ? (status?.name || name || '') : ''

  if (step === 'me') {
    const save = () => {
      const n = me.trim()
      store.set(OWNER_KEY, n)
      if (status?.hasProfile) call('me:set', { name: n }).then(reload).catch(() => {})
      go('who')
    }
    return (
      <StepPage
        step='me' steps={list} brand
        hero={<Character kind='me' size={120} moving pop />}
        title='First, what is your name?'
        lead='Reminders, a record of what was done, and everyone who helps, in step. Your name is how family and helpers see you.'
        foot={(
          <>
            <button className='btn' disabled={!me.trim()} onClick={save}>Next</button>
            <button className='btn plain' onClick={onFollow}>Someone sent me a PearCare link</button>
            <button className='btn plain' onClick={onLink}>I already use PearCare on another phone</button>
            <button className='btn plain' onClick={onBackup}>I have a backup file</button>
          </>
        )}
      >
        <label htmlFor='me'>Your first name</label>
        <input id='me' type='text' value={me} autoComplete='off' placeholder='For example: Rose' onChange={(e) => setMe(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && me.trim()) save() }} />
      </StepPage>
    )
  }

  if (step === 'who') {
    const create = async () => {
      setBusy(true); setMsg('')
      try {
        // Back in setup with a profile made: change who it is for instead.
        if (status?.hasProfile) { if (kind !== status.kind) await call('profile:update', { kind }) } else await call('profile:create', { kind })
        const owner = (store.get(OWNER_KEY) || me || '').trim()
        if (owner) await call('me:set', { name: owner }).catch(() => {})
        if (kind === 'self' && owner) await call('profile:update', { name: owner }).catch(() => {})
        await reload()
        go(stepsFor(steps, kind)[stepsFor(steps, kind).indexOf('who') + 1])
      } catch (e) { setMsg(plainError(e)) }
      setBusy(false)
    }
    return (
      <StepPage
        step='who' steps={stepsFor(steps, kind)}
        title={'Who are you caring for' + (me.trim() ? ', ' + me.trim() : '') + '?'}
        lead='You can add more people later.'
        back={status?.hasProfile ? null : () => go('me')} next={create} nextDisabled={busy || !kind}
      >
        <div className='pic-grid'>
          {KIND_CARDS.map((x) => <PictureCard key={x.kind} pic={x.kind} label={x.label} sub={x.sub} on={kind === x.kind} onPick={() => setKind(x.kind)} />)}
        </div>
        {busy && <p className='muted' style={{ textAlign: 'center' }}>Getting things ready...</p>}
        {msg && <p className='banner'>{msg}</p>}
      </StepPage>
    )
  }

  if (step === 'name') {
    const nw = nameWords(k)
    const first = name.trim()
    return (
      <StepPage
        step='name' steps={list}
        hero={<Character kind={k || 'other'} size={120} moving pop />}
        title={nw.title}
        back={() => go(prevOf('name'))}
        next={async () => { await call('profile:update', { name }).catch(() => {}); await reload(); go(nextOf('name')) }}
        nextDisabled={!first}
      >
        <label htmlFor='name'>{nw.label}</label>
        <input id='name' type='text' value={name} autoComplete='off' placeholder={nw.placeholder} onChange={(e) => setName(e.target.value)} />
        <section className='preview' aria-label='Preview'>
          <p className='voice' style={{ textAlign: 'center', margin: 0 }}>"{sampleLine(k, first)}"</p>
        </section>
      </StepPage>
    )
  }

  if (step === 'tour') {
    const cards = tourCards(k, person)
    const last = slide === cards.length - 1
    return (
      <StepPage
        step='tour' steps={list} title=''
        foot={(
          <>
            <Dots i={slide} n={cards.length} />
            <div className='pair' style={{ marginTop: 12 }}>
              <button className='btn secondary' onClick={() => (slide > 0 ? setSlide(slide - 1) : go(prevOf('tour')))}>Back</button>
              <button className='btn' onClick={() => (last ? go(nextOf('tour')) : setSlide(slide + 1))}>{last ? 'Continue' : 'Next'}</button>
            </div>
            <button className='btn plain' style={{ visibility: last ? 'hidden' : 'visible' }} onClick={() => go(nextOf('tour'))}>Skip</button>
          </>
        )}
      >
        <TourCard card={cards[slide]} />
      </StepPage>
    )
  }

  if (step === 'stage') {
    return (
      <StepPage
        step='stage' steps={list} title='Baby or older child?'
        lead='It picks the quick choices when you add a task. You can change it later.'
        back={() => go(prevOf('stage'))}
        next={async () => { await call('profile:update', { stage }).catch(() => {}); await reload(); go(nextOf('stage')) }}
        nextDisabled={!stage}
      >
        <div className='pic-grid'>
          {STAGES.map(([sk, label]) => <PictureCard key={sk} pic='child' size={sk === 'baby' ? 72 : 88} label={label} sub={quickPicks('child', sk).join(', ')} on={stage === sk} onPick={() => setStage(sk)} />)}
        </div>
      </StepPage>
    )
  }

  if (step === 'voice') {
    return (
      <StepPage
        step='voice' steps={list} title='Who should remind you?'
        lead='Pick the voice of your reminders. You can change it later.'
        back={() => go(prevOf('voice'))}
        next={async () => { await call('pref:set', { voice }).catch(() => {}); await reload(); go(nextOf('voice')) }}
        nextDisabled={!voice}
        skip={() => go(nextOf('voice'))}
      >
        {VOICES.map((v) => <VoiceChoice key={v.id} v={v} on={voice === v.id} onPick={() => setVoice(v.id)} />)}
      </StepPage>
    )
  }

  if (step === 'notify') {
    const after = async () => {
      if (!isAndroid()) return go('share')
      const a = await call('shell:alarms:status', {}).catch(() => ({ applies: false }))
      go(a.applies && !a.allowed ? 'alarms' : 'share')
    }
    return <NotifyStep steps={list} kind={k} person={person} back={() => go(prevOf('notify'))} next={after} />
  }

  if (step === 'alarms') return <AlarmsStep steps={list} go={(to) => go(to === 'done' ? 'share' : to)} />

  if (step === 'share') {
    const whom = k === 'self' ? 'you' : (person || 'them')
    const helpers = k === 'pet' ? 'A partner or a pet sitter.' : k === 'child' ? 'The other parent or a sitter.' : k === 'self' ? 'A son or daughter.' : 'A sibling or a carer.'
    const close = () => setSheet(null)
    return (
      <StepPage
        step='share' steps={list} title={'Who else cares for ' + whom + '?'}
        lead='Share the care from their own phone. You can do this later in Settings, Family.'
        foot={<button className='btn plain' onClick={() => go('done')}>Not now</button>}
      >
        <div style={{ display: 'grid', gap: 12 }}>
          <button className='pic-row' onClick={() => setSheet({ mode: 'newHelp' })}>
            <Character kind='team' size={72} moving />
            <span><b>Can help</b><span className='pic-sub'>They see everything, mark {k === 'self' ? 'pills' : 'tasks'} done and can get the reminders too. {helpers}</span></span>
          </button>
          <button className='pic-row' onClick={() => setSheet({ mode: 'newSee' })}>
            <Character kind='eye' size={72} moving />
            <span><b>Can see</b><span className='pic-sub'>They see what was done today. They cannot change anything.</span></span>
          </button>
        </div>
        <BottomSheet open={!!sheet} onClose={close} title={sheet?.mode === 'help' ? 'Invite ' + (sheet.item.label || 'them') : sheet?.mode === 'see' ? 'Invite ' + (sheet.item.label || 'them') : sheet?.mode === 'newHelp' ? 'Let someone help' : 'Let someone see ' + (k === 'self' ? 'your day' : (person ? person + "'s" : 'their') + ' day')}>
          {sheet?.mode === 'newHelp' && <NewHelper myName={status?.me || status?.name} person={k === 'self' ? undefined : person} onNamed={reload} onMade={(made) => setSheet({ mode: 'help', item: made })} />}
          {sheet?.mode === 'help' && <HelpInvite invite={sheet.item} person={k === 'self' ? undefined : person} onDone={close} />}
          {sheet?.mode === 'newSee' && <NewShare myName={status?.name} person={k === 'self' ? undefined : person} kind={k} onNamed={reload} onMade={(made) => setSheet({ mode: 'see', item: made })} />}
          {sheet?.mode === 'see' && <Invite share={sheet.item} person={k === 'self' ? undefined : person} onDone={close} />}
        </BottomSheet>
      </StepPage>
    )
  }
  return <FinishSetup go={go} />
}

function FinishSetup ({ go }) {
  useEffect(() => { go('done') }, [go])
  return null
}

function NotifyStep ({ steps, back, next, kind, person }) {
  const [asked, setAsked] = useState(false)
  const moved = useRef(false)
  const go = () => { if (moved.current) return; moved.current = true; next() }
  // Belt and braces: once seen on the emulator, the answer to the very first
  // permission request never came back. Coming back to the app after the
  // system dialog also moves on.
  useEffect(() => {
    if (!asked) return undefined
    return on('app:active', () => go())
  }, [asked])
  const whose = person ? person + "'s" : 'their'
  const what = kind === 'pet' || kind === 'child' ? 'tasks and medicine' : 'pills and tasks'
  return (
    <StepPage
      step='notify' steps={steps} title='Can PearCare remind you?'
      hero={<Character kind='bell' size={120} moving pop />}
      lead={(!kind || kind === 'self'
        ? 'A reminder comes when it is time for a pill, a little movement or some protein.'
        : 'A reminder comes when it is time for ' + whose + ' ' + what + '.') + ' Your phone will ask if that is OK.'}
      back={back}
      next={async () => { setAsked(true); await call('shell:notifications:request', {}).catch(() => {}); go() }}
      nextLabel={<><Bell size={26} />Allow</>}
      skip={go} skipLabel='Not now'
    >
      {!isAndroid() && (
        <>
          <p className='muted' style={{ textAlign: 'center' }}>Open PearCare every few days, so the reminders keep coming.</p>
          <p className='muted' style={{ textAlign: 'center' }}>If you use a Focus like Do Not Disturb, turn on Time Sensitive Notifications in your iPhone's Settings &gt; Focus &gt; Do Not Disturb &gt; Apps so pill reminders still come through.</p>
        </>
      )}
    </StepPage>
  )
}

function AlarmsStep ({ steps, go }) {
  const [opened, setOpened] = useState(false)
  // Check on mount too: if Android closed PearCare while the person was in
  // Settings, the app restarts straight into this step and no 'app:active'
  // event comes (seen on the TCL).
  useEffect(() => {
    const check = async () => {
      const a = await call('shell:alarms:status', {}).catch(() => null)
      if (a && (a.allowed || !a.applies)) go('done')
    }
    check()
    return on('app:active', check)
  }, [go])
  return (
    <StepPage
      step='alarms' steps={steps} title='One more switch, so reminders come on time'
      back={() => go('notify')}
      next={async () => { setOpened(true); await call('shell:alarms:open', {}).catch(() => {}) }}
      nextLabel='Open the setting'
      skip={() => go('done')} skipLabel='Not now'
    >
      <p>To save battery, Android can hold reminders back, sometimes for hours. A missed pill matters, so PearCare asks Android to ring on the minute.</p>
      <p>On the next screen, turn on <b>Allow setting alarms and reminders</b>. Then come back here.</p>
      {opened && <p className='muted'>Turned it on? Come back to PearCare and this step finishes by itself.</p>}
    </StepPage>
  )
}

// --- today ----------------------------------------------------------------------

// A pill for someone looked after (kind 'other') is given, not taken.
const pillWords = (give) => (give
  ? { act: 'Gave it', done: 'Given', early: 'Give it early', earlyYes: 'Yes, I gave it' }
  : { act: 'Took it', done: 'Taken', early: 'Take it early', earlyYes: 'Yes, I took it' })
// The same for several pills at once.
const allWords = (give) => (give
  ? { act: 'Gave them all', done: 'Given', early: 'Give them early', earlyYes: 'Yes, I gave them' }
  : { act: 'Took them all', done: 'Taken', early: 'Take them early', earlyYes: 'Yes, I took them' })

const titleOf = (o) => (o.type === 'pill' ? o.name : o.type === 'move' ? 'Time to move' : o.type === 'eat' ? 'Protein check' : o.name)

// The same line the notification uses (same seed), so the note and the
// reminder say the same thing.
// For someone this person helps or looks after, the plain carer wording
// instead (no voice).
const voiceLine = (o, status) => {
  const a = status?.active
  if (a && (!a.own || (a.kind && a.kind !== 'self'))) return helperReminder({ type: o.type, person: a.name, pill: o.name }).body
  return lineFor({ kind: status?.kind || 'self', type: o.type, voice: status?.pref?.voice, vars: { pill: o.name, person: status?.name, moves: o.moves }, seed: 'occ:' + o.date + ':' + o.itemId + ':' + o.slot })
}

// What the note shows: one thing, or the open pills at one time (src/together.js),
// as the reminder has them. `head` is "Morning pills: 5".
function noteOf (os, status) {
  const o = os[0]
  if (os.length < 2) return { head: titleOf(o), count: titleOf(o), line: voiceLine(o, status) }
  const a = status?.active
  const other = a && (!a.own || (a.kind && a.kind !== 'self'))
  const kind = other ? a.kind : status?.kind || 'self'
  const words = togetherWords(o.slot, kind)
  return {
    head: words + ': ' + os.length,
    count: os.length + (kind === 'pet' ? ' medicines' : ' pills'),
    line: other
      ? helperReminder({ type: 'pill', person: a.name, pill: words.toLowerCase() }).body
      : togetherLine({ id: togetherId({ ...o, care: a?.id }), slot: o.slot }, { kind, voice: status?.pref?.voice }, status?.name),
  }
}

// Switch between the person's own profile and the people they help. Shown
// only when there is more than one.
function ProfileSwitch ({ status, reload }) {
  const list = status?.profiles || []
  if (list.length < 2) return null
  const pick = async (id) => { await call('care:select', { id }).catch(() => {}); reload() }
  return (
    <div style={{ marginBottom: 16 }}>
      <ThemePicker label='Whose day' value={status.active?.id} onChange={pick} choices={list.map((p) => [p.id, p.own && p.kind === 'self' ? 'Me' : (p.name || 'Someone')])} />
    </div>
  )
}

function Today ({ status, open, reload, onSetUp }) {
  const active = status?.active || null
  const helped = !!(active && !active.own)
  // Someone this person looks after (kind 'other'): worded for the carer.
  const forOther = !!(active && active.own && active.kind && active.kind !== 'self')
  const give = !!(active && active.kind && active.kind !== 'self')
  const pet = !!(active && hasMedicine(active.kind))
  // Anyone but oneself, own or helped: medicines and tasks, each with Did it.
  const lookAfter = give
  const careId = active?.id || null
  const [list, setList] = useState(null)
  const [pills, setPills] = useState([])
  const [checks, setChecks] = useState([])
  const [notifOk, setNotifOk] = useState(true)
  const [quiet, setQuiet] = useState(false)
  const [alarmOk, setAlarmOk] = useState(true)
  const [day, setDay] = useState(clockThere().date)
  const [sheetFor, setSheetFor] = useState(null)
  // Was this device removed from the person's own devices? (Settings > Your devices)
  const [removedHere, setRemovedHere] = useState(false)
  // "Set this phone up again": a removed phone is never admitted again with
  // its old identity, so it clears PearCare and starts fresh (shell:erase).
  const [resetAsk, setResetAsk] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [resetErr, setResetErr] = useState('')
  const resetPhone = async () => {
    setResetting(true); setResetErr('')
    if (!(await erasePhone())) { setResetting(false); setResetErr('PearCare could not clear this phone. Close it and try again.') }
  }
  useEffect(() => {
    const check = () => call('device:list', {}).then((l) => setRemovedHere(Array.isArray(l) && l.some((d) => d.self && d.removed))).catch(() => {})
    check()
    // Also when the base changes, so a phone removed while open says so
    // straight away instead of at its next open.
    const offs = ['app:active', 'care:changed', 'group:updated'].map((ev) => on(ev, check))
    return () => offs.forEach((f) => f())
  }, [])

  const refreshSeqRef = useRef(0)
  const careIdRef = useRef(careId)
  careIdRef.current = careId

  const refresh = useCallback(async () => {
    const seq = ++refreshSeqRef.current
    const d = todayYmd()
    setDay(clockThere().date)
    if (!careId) { setList([]); return }
    try {
      const [occ, items] = await Promise.all([call('today:get', { date: d, care: careId, tz: new Date().getTimezoneOffset() }), call('item:list', { care: careId })])
      if (seq !== refreshSeqRef.current || careIdRef.current !== careId) return
      // Keep what family can see current (changes from other devices, a new day).
      call('share:refresh', { date: d, tz: new Date().getTimezoneOffset() }).catch(() => {})
      setList(occ)
      setPills(items.filter((i) => i.type === 'pill'))
      setChecks(items.filter((i) => i.type === 'check'))
      setLoadErr(false)
    } catch (e) {
      if (seq === refreshSeqRef.current && careIdRef.current === careId) setLoadErr(true)
    }
    const n = await call('shell:notifications:status', {}).catch(() => ({ granted: true }))
    if (seq !== refreshSeqRef.current) return
    setNotifOk(!!n.granted)
    setQuiet(!!n.quiet)
    const a = await call('shell:alarms:status', {}).catch(() => ({ allowed: true }))
    if (seq !== refreshSeqRef.current) return
    setAlarmOk(!a.applies || !!a.allowed)
  }, [careId])

  useEffect(() => {
    refresh()
    const offs = ['care:changed', 'group:updated', 'app:active'].map((ev) => on(ev, refresh))
    // Roll over at midnight.
    const t = setInterval(() => { if (clockThere().date !== day) refresh() }, 60_000)
    return () => { offs.forEach((f) => f()); clearInterval(t) }
  }, [refresh, day])

  // Why a tap did not stick, shown above the list until the next tap.
  const [markMsg, setMarkMsg] = useState(null)
  // Today could not be read: say so instead of showing an empty day.
  const [loadErr, setLoadErr] = useState(false)
  // Just marked from the note: { os, reqs, saved, since }. It stays on the note
  // with Undo for a few seconds, so a second tap cannot mark the next thing.
  const [held, setHeld] = useState(null)
  useEffect(() => {
    if (!held) return undefined
    const t = setTimeout(() => setHeld(null), HOLD_MS)
    return () => clearTimeout(t)
  }, [held])
  useEffect(() => { setHeld(null) }, [careId])
  // One thing after another, so what the family sees is written in order.
  const markAll = async (reqs) => { for (const r of reqs) await call('log:mark', r) }
  const mark = async (os, st, hold = false) => {
    // A removed phone cannot save; bring the banner that says so into view.
    if (removedHere && !helped) {
      document.getElementById('removed-banner')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      return
    }
    setMarkMsg(null)
    const o = os[0]
    let reqs
    if (o.afterDone && st != null) {
      // Completing or skipping a repeating item logs it at the current clock
      // minute; refresh() then brings back both the done row and the new due time.
      reqs = [{ date: clockThere().date, itemId: o.itemId, slot: clockThere().time.replace(':', ''), status: st, care: careId }]
    } else {
      setList((cur) => cur.map((x) => (os.includes(x) ? { ...x, status: st } : x)))
      reqs = os.map((x) => ({ date: x.date, itemId: x.itemId, slot: x.slot, status: st, care: careId }))
    }
    const saved = markAll(reqs).then(() => true).catch(() => false)
    setHeld(hold ? { os, reqs, saved, since: Date.now() } : null)
    if (!(await saved)) { setHeld(null); setMarkMsg('PearCare could not save that. Try again in a moment.') }
    refresh()
  }
  const undoHeld = async () => {
    // The second half of a double tap on "Took it" can land here.
    if (!held || Date.now() - held.since < 1000) return
    const { reqs, saved } = held
    setHeld(null)
    if (await saved) {
      const ok = await markAll(reqs.map((r) => ({ ...r, status: null }))).then(() => true).catch(() => false)
      if (!ok) setMarkMsg('PearCare could not undo that. Try again in a moment.')
    }
    refresh()
  }
  // "Marked twice" notes answered with OK, on this phone.
  const [twiceSeen, setTwiceSeen] = useState(loadTwiceSeen)
  const sawTwice = (o) => {
    const next = [...twiceSeen, twiceKey(o)].slice(-50)
    setTwiceSeen(next)
    store.set(TWICE_KEY, JSON.stringify(next))
  }
  // A pill far ahead asks first.
  const [early, setEarly] = useState(null)
  const done = (os, hold) => { if (isEarly(os[0], Date.now())) setEarly(os); else mark(os, 'done', hold) }

  // "Later" from the note: remember until when, on this phone, so the note
  // moves on to the next thing meanwhile. The reminder itself comes back as a
  // notification (shell:reminders:later), with every open pill of that time.
  const [snoozed, setSnoozed] = useState(loadSnoozed)
  const [now, setNow] = useState(Date.now)
  const later = async (os) => {
    const o = os[0]
    const r = await call('shell:reminders:later', { date: o.date, itemId: o.itemId, slot: o.slot }).catch(() => null)
    const at = r && r.at ? r.at : Date.now() + 10 * 60 * 1000
    const nextSnoozed = { ...pruneSnoozed(snoozed), ...Object.fromEntries(os.map((x) => [occKey(x), at])) }
    setSnoozed(nextSnoozed)
    saveSnoozed(nextSnoozed)
  }
  // Show the note again once the time has passed and refresh overdue labels.
  useEffect(() => {
    const t = setInterval(() => { setNow(Date.now()); setSnoozed((cur) => pruneSnoozed(cur)) }, 30_000)
    return () => clearInterval(t)
  }, [])

  // The note shows the soonest thing still to do that is not put off.
  const openList = list ? list.filter((o) => !o.status && !(snoozed[occKey(o)] > now)).sort((a, b) => dueMsOf(a) - dueMsOf(b)) : []
  // Pills at the same time are one note, as they are one reminder.
  const withFirst = (l) => l.filter((o, i) => i === 0 || (o.type === 'pill' && l[0].type === 'pill' && !o.afterDone && !l[0].afterDone && o.date === l[0].date && o.slot === l[0].slot))
  const next = openList.length ? withFirst(openList) : null
  const waiting = list ? list.filter((o) => !o.status && snoozed[occKey(o)] > now).sort((a, b) => dueMsOf(a) - dueMsOf(b)) : []
  const sheetO = sheetFor && list ? list.find((o) => o.date === sheetFor.date && o.itemId === sheetFor.itemId && o.slot === sheetFor.slot && !!o.afterDone === !!sheetFor.afterDone) : null

  const header = (
    <header style={{ padding: '0 4px', marginBottom: 16 }}>
      <span className='kicker'>{todayDate()}{helped ? ' \u00b7 Helping ' + (active.name || 'someone') : forOther ? ' \u00b7 Looking after ' + (active.name || 'someone') : ''}</span>
      <h1 style={{ margin: 0 }}>{todayWeekday()}</h1>
      {otherClock(active?.zone, now) && <p className='muted' style={{ margin: '4px 0 0' }}>{zoneLine(active.zone, active.name, now)}</p>}
    </header>
  )

  // A phone that only helps (or asked to) and has nobody to show yet.
  if (!active) {
    return (
      <div className='screen'>
        {header}
        <MyHelpCards onChange={reload} />
        {status?.following > 0 && <SharedSection />}
        {onSetUp && <button className='btn plain' onClick={onSetUp}>Set up reminders for myself</button>}
      </div>
    )
  }
  // Reminders on this phone: always for one's own; for a helped person only
  // with "Remind me too", so the banners are about that.
  const ringsHere = !helped || !!active.remind

  return (
    <div className='screen'>
      {header}
      <ProfileSwitch status={status} reload={reload} />
      {!helped && <HelpRequests person={forOther ? (active?.name || '') : undefined} />}
      <MyHelpCards onChange={reload} activeId={helped ? active.id : null} />

      {removedHere && (
        <div className='banner' id='removed-banner'>
          This phone was removed from your PearCare on another device, so it cannot change anything. Use your other phone.
          <button className='btn secondary' style={{ marginTop: 12, marginBottom: 0 }} onClick={() => setResetAsk(true)}>Set this phone up again</button>
        </div>
      )}
      {markMsg && <div className='banner'>{markMsg}</div>}
      {active.own && <WithYou key={'with:' + active.id} active={active} now={now} reload={reload} />}
      {list && list.filter((o) => o.twice && !twiceSeen.includes(twiceKey(o))).map((o) => (
        <div className='banner' role='alert' key={twiceKey(o)}>
          <b>{o.name} was marked twice</b><br />{twiceWords(o.twice, twiceTime)}
          <button className='btn secondary' style={{ marginTop: 12, marginBottom: 0 }} onClick={() => sawTwice(o)}>OK</button>
        </div>
      ))}
      <BottomSheet open={resetAsk} onClose={() => { if (!resetting) setResetAsk(false) }} title='Set this phone up again?'>
        <p style={{ textAlign: 'center' }}>This clears PearCare from this phone: the care log, reminders and settings. Your other phone keeps everything.</p>
        <p className='muted' style={{ textAlign: 'center' }}>Then link it again from your other phone, in Settings, Your devices.</p>
        {resetErr && <p className='banner'>{resetErr}</p>}
        <button className='btn danger solid' data-haptic='warn' disabled={resetting} onClick={resetPhone}>{resetting ? 'Clearing...' : 'Yes, clear this phone'}</button>
        <button className='btn secondary' disabled={resetting} onClick={() => setResetAsk(false)}>No, keep it</button>
      </BottomSheet>
      {ringsHere && !notifOk && (
        <div className='banner'>
          Reminders are turned off, so PearCare cannot remind you.
          <NotifyButton onDone={refresh}>Turn reminders on</NotifyButton>
        </div>
      )}
      {ringsHere && notifOk && quiet && (
        <div className='banner'>
          PearCare's reminders are set to silent or off on this phone, so you may miss them.
          <button className='btn' onClick={() => call('shell:notifications:open', { channel: true }).catch(() => {})}>Fix this</button>
        </div>
      )}
      {ringsHere && notifOk && !alarmOk && (
        <div className='banner'>
          Reminders may come late. Android needs "Alarms and reminders" turned on for PearCare.
          <button className='btn' onClick={() => call('shell:alarms:open', {}).catch(() => {})}>Fix this</button>
        </div>
      )}

      {loadErr && (
        <div className='banner' role='alert'>
          PearCare could not load today's list.
          <button className='btn secondary' style={{ marginTop: 12, marginBottom: 0 }} onClick={refresh}>Try again</button>
        </div>
      )}
      {list === null && !loadErr && <p className='muted'>Loading...</p>}
      {!loadErr && list && list.length === 0 && (
        <section className='note'>
          <p className='voice'>{pills.length + checks.length > 0 ? 'Nothing due today.' : 'Nothing due today yet.'}</p>
          {pills.length + checks.length === 0 && <span className='due'>{pet ? 'You can add their tasks below.' : helped || forOther ? 'You can add their pills below.' : 'Add your first pill below.'}</span>}
        </section>
      )}
      {held && <MarkedCard os={held.os} status={status} give={give} undo={undoHeld} />}
      {!held && list && list.length > 0 && !next && waiting.length === 0 && (
        <section className='note'>
          <p className='voice'>All done for today.</p>
        </section>
      )}
      {!held && list && !next && waiting.length > 0 && (
        <section className='note'>
          <p className='voice'>I will remind you again at {clockWords(snoozed[occKey(waiting[0])])}.</p>
          <span className='due'>{noteOf(withFirst(waiting), status).count} {waiting[0].afterDone ? 'due ' + dueMomentWords(waiting[0].dueAt) : 'at ' + timeWords(waiting[0].time)}</span>
        </section>
      )}
      {!held && next && <NoteCard os={next} status={status} give={give} now={now} done={done} later={later} />}

      {list && list.length > 0 && (
        <>
          <h2>Today's list</h2>
          <div className='card flush'>
            {list.map((o) => <OccurrenceRow key={occKey(o) + (o.afterDone ? ':next' : '')} o={o} give={give} now={now} onOpen={() => setSheetFor({ date: o.date, itemId: o.itemId, slot: o.slot, afterDone: !!o.afterDone })} />)}
          </div>
        </>
      )}

      {!removedHere && <BackupCard key={'backup:' + active.id} active={active} onLink={() => { store.set(SETTINGS_OPEN_KEY, 'devices'); open({ name: 'settings' }) }} />}

      {lookAfter
        ? (
          <div className='pair'>
            <button className='btn secondary' aria-label={pet ? 'Add a medicine' : 'Add a pill'} onClick={() => open({ name: 'edit', item: null })}><Plus size={24} weight='bold' />{pet ? 'Medicine' : 'Pill'}</button>
            <button className='btn secondary' aria-label='Add a task' onClick={() => open({ name: 'edit', item: null, type: 'check' })}><Plus size={24} weight='bold' />Task</button>
          </div>
          )
        : <button className='btn secondary' onClick={() => open({ name: 'edit', item: null })}><Plus size={24} weight='bold' />Add a pill</button>}

      {/* Someone looked after: one list of medicines and tasks, each with its
          own Did it (or Gave it) button; the row opens it to change. */}
      {lookAfter && (pills.length + checks.length) > 0 && (
        <DidIt key={careId || 'none'} title={(pet ? 'Medicines' : 'Pills') + ' and tasks'} items={[...checks, ...pills]} careId={careId} onDone={refresh} onOpen={(p) => open({ name: 'edit', item: p, type: p.type })} />
      )}

      {!lookAfter && pills.length > 0 && (
        <>
          <h2>{(helped || forOther ? (active.name ? active.name + "'s " : 'Their ') : 'My ') + (pet ? 'medicines' : 'pills')}</h2>
          <div className='card flush'>
            {pills.map((p) => (
              <button key={p.itemId} className='list-row' onClick={() => open({ name: 'edit', item: p })}>
                <span className='label'>
                  <span className='name'>{p.name}</span>
                  {p.detail && <span className='sub'>{p.detail}</span>}
                  {daysSummary(p.schedule) && <span className='sub'>{daysSummary(p.schedule)}</span>}
                </span>
                <span className='when'>{scheduleSummary(p.schedule)}</span>
                <CaretRight size={22} color={c.text.secondary} style={{ flexShrink: 0 }} />
              </button>
            ))}
          </div>
        </>
      )}

      {!lookAfter && checks.length > 0 && (
        <>
          <h2>Tasks</h2>
          <div className='card flush'>
            {checks.map((p) => (
              <button key={p.itemId} className='list-row' onClick={() => open({ name: 'edit', item: p, type: 'check' })}>
                <span className='label'>
                  <span className='name'>{p.name}</span>
                  {p.detail && <span className='sub'>{p.detail}</span>}
                  {daysSummary(p.schedule) && <span className='sub'>{daysSummary(p.schedule)}</span>}
                </span>
                <span className='when'>{scheduleSummary(p.schedule)}</span>
                <CaretRight size={22} color={c.text.secondary} style={{ flexShrink: 0 }} />
              </button>
            ))}
          </div>
        </>
      )}

      {status?.following > 0 && <SharedSection />}
      {onSetUp && <button className='btn plain' onClick={onSetUp}>Set up reminders for myself</button>}

      <OccurrenceSheet o={sheetO} status={status} give={give} now={now} mark={mark} done={done} onClose={() => setSheetFor(null)} />
      <EarlySheet os={early} status={status} give={give} onYes={(os) => { setEarly(null); mark(os, 'done', true) }} onClose={() => setEarly(null)} />
    </div>
  )
}

const TWICE_KEY = 'pearcare:twiceSeen'
const twiceKey = (o) => occKey(o) + ':' + o.twice.length
function loadTwiceSeen () {
  try { return JSON.parse(store.get(TWICE_KEY) || '[]') } catch { return [] }
}

// Someone looked after stays on their own time when this phone travels, until
// this is answered with yes. "No" is remembered for these two places.
const KEPT_KEY = 'pearcare:zoneKept' // { profile id: 'their zone>this phone's zone' }
function loadKept () {
  try { return JSON.parse(store.get(KEPT_KEY) || '{}') } catch { return {} }
}
function WithYou ({ active, now, reload }) {
  const [kept, setKept] = useState(loadKept)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const here = phoneZone()
  const both = active.zone + '>' + here
  if (!otherClock(active.zone, now) || !isZone(here) || kept[active.id] === both) return null
  const name = active.name || 'the person you look after'
  const yes = async () => {
    setBusy(true); setErr('')
    try { await call('profile:update', { care: active.id, zone: here }); await reload() } catch (e) { setErr(plainError(e)) }
    setBusy(false)
  }
  const no = () => {
    const next = { ...loadKept(), [active.id]: both }
    store.set(KEPT_KEY, JSON.stringify(next))
    setKept(next)
  }
  return (
    <div className='banner'>
      <b>Is {name} with you?</b><br />This phone is on {cityOf(here)} time. Their reminders still ring at {cityOf(active.zone)} time.
      {err && <p style={{ margin: '8px 0 0' }}>{err}</p>}
      <button className='btn' style={{ marginTop: 12 }} disabled={busy} onClick={yes}>Yes, use {cityOf(here)} time</button>
      <button className='btn secondary' style={{ marginBottom: 0 }} disabled={busy} onClick={no}>No, keep {cityOf(active.zone)} time</button>
    </div>
  )
}

// "Did it just now?": one button per task and medicine of someone looked
// after. A tap notes it now (log:did); near a set time it counts for that
// time. The answer shows with Undo until the next tap.
function DidIt ({ title, items, careId, onDone, onOpen }) {
  const [last, setLast] = useState(null) // { item, slot, date, time }
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const note = async (item) => {
    setBusy(true)
    setErr('')
    const time = clockThere().time
    const r = await call('log:did', { itemId: item.itemId, date: todayYmd(), time, care: careId }).catch((e) => ({ error: e }))
    setBusy(false)
    if (r && r.ok) { setLast({ item, slot: r.slot, date: r.date, time }); onDone() } else setErr(item.name + ' was not noted. ' + plainError(r && r.error))
  }
  const undo = async () => {
    const l = last
    setErr('')
    try {
      await call('log:mark', { date: l.date, itemId: l.item.itemId, slot: l.slot, status: null, care: careId })
    } catch (e) {
      setErr('Could not undo. ' + plainError(e))
      return
    }
    setLast(null)
    onDone()
  }
  return (
    <>
      <h2>{title}</h2>
      {err && <div className='banner' role='alert'>{err}</div>}
      {last && (
        <div className='banner' role='status'>
          {last.item.name} noted at {timeWords(last.time)}.
          <button className='btn secondary' style={{ marginTop: 12, marginBottom: 0 }} onClick={undo}>Undo</button>
        </div>
      )}
      <div className='card flush'>
        {items.map((p) => (
          <div key={p.itemId} className='list-row' style={{ cursor: 'default', gap: 8 }}>
            <button className='label' onClick={() => onOpen(p)} style={{ background: 'none', border: 'none', padding: 0, textAlign: 'left', color: 'inherit', font: 'inherit', cursor: 'pointer', display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }} aria-label={p.name + '. Change'}>
              <span className='name'>{p.name}</span>
              <span className='sub'>{[daysSummary(p.schedule), scheduleSummary(p.schedule)].filter(Boolean).join(' \u00b7 ')}</span>
            </button>
            <RoundIcon icon={Check} label={(p.type === 'pill' ? 'Gave ' : 'Did ') + p.name + ' just now'} haptic='success' disabled={busy} onClick={() => note(p)} />
          </div>
        ))}
      </div>
    </>
  )
}

// The people this person follows, under their own day.
function SharedSection () {
  const [list, refresh] = useFollows()
  if (!list || !list.length) return null
  return (
    <>
      <h2>Shared with me</h2>
      <FollowList list={list} refresh={refresh} askNotifications={false} />
    </>
  )
}

// Notes put off with "Later": { occKey: until (ms) }, kept in localStorage.
const SNOOZE_KEY = 'pearcare:snoozed'
const occKey = (o) => o.date + ':' + o.itemId + ':' + o.slot
function pruneSnoozed (m) {
  const now = Date.now()
  const out = {}
  for (const k of Object.keys(m || {})) if (m[k] > now) out[k] = m[k]
  return out
}
function loadSnoozed () {
  try { return pruneSnoozed(JSON.parse(localStorage.getItem(SNOOZE_KEY) || '{}')) } catch { return {} }
}
function saveSnoozed (m) {
  try { localStorage.setItem(SNOOZE_KEY, JSON.stringify(m)) } catch {}
}

// The note on the fridge: the voice line and the two answers.
//   os  one thing, or the pills open at one time
function NoteCard ({ os, status, give, now, done, later }) {
  const o = os[0]
  const isPill = o.type === 'pill'
  const several = os.length > 1
  const words = several ? allWords(give) : pillWords(give)
  const { head, count, line } = noteOf(os, status)
  const late = notMarked(o, now)
  const overdue = isOverdue(o, now) || late
  const whenPart = o.afterDone
    ? (o.dueAt != null ? (overdue ? 'Overdue \u00b7 Due ' + dueMomentWords(o.dueAt) : 'Due ' + dueMomentWords(o.dueAt)) : afterDoneWords(o.afterDone))
    : ('at ' + timeWords(o.time) + (otherClock(shownZone(), now) ? ' ' + whoseTime(status?.active?.name) : ''))
  const due = [count + (o.afterDone ? ' \u00b7 ' : ' ') + whenPart, late ? 'Not marked' : null, isPill && !several ? o.detail : null].filter(Boolean).join(' \u00b7 ')
  const names = several && <ul className='names'>{os.map((x) => <li key={occKey(x)}>{x.name}{x.detail && <span className='due'> {'\u00b7 ' + x.detail}</span>}</li>)}</ul>
  if (isEarly(o, now)) {
    return (
      <section className='note' aria-label='Next up'>
        <p className='voice'>Next: {o.afterDone ? dueMomentWords(o.dueAt) : timeWords(o.time)}</p>
        <span className='due'>{[head, several ? null : o.detail].filter(Boolean).join(' \u00b7 ')}</span>
        {names}
        <div className='acts'>
          <button className='btn secondary' onClick={() => done(os, true)}>{words.early}</button>
        </div>
      </section>
    )
  }
  return (
    <section className='note' aria-label='Next up'>
      <p className='voice'>{line || head}</p>
      <span className='due' style={overdue ? { color: c.warn, fontWeight: 700 } : undefined}>{due}</span>
      {names}
      <div className='acts'>
        <button className='btn' data-haptic='success' onClick={() => done(os, true)}>{isPill ? words.act : 'Done'}</button>
        {/* Not due yet: it rings by itself at its time. */}
        {dueMsOf(o) <= now && <button className='btn secondary later' onClick={() => later(os)}>Later</button>}
      </div>
      {several && <span className='due' style={{ textAlign: 'center' }}>Not all of them? Tap a {give && status?.active?.kind === 'pet' ? 'medicine' : 'pill'} in the list below.</span>}
    </section>
  )
}

// The note for a few seconds after an answer.
const HOLD_MS = 6000
function MarkedCard ({ os, status, give, undo }) {
  const o = os[0]
  return (
    <section className='note' role='status'>
      <p className='voice'>{noteOf(os, status).head}</p>
      <div className='acts' style={{ alignItems: 'center' }}>
        <span style={{ flex: '1 1 0', fontWeight: 700, color: c.success }}><CheckSquare size={24} style={{ verticalAlign: '-5px', marginRight: 8 }} />{o.type === 'pill' ? pillWords(give).done : 'Done'}</span>
        <button className='btn secondary' onClick={undo}>Undo</button>
      </div>
    </section>
  )
}

// "Take it early?" for a pill whose time is more than an hour away.
function EarlySheet ({ os, status, give, onYes, onClose }) {
  const last = useRef(os)
  if (os) last.current = os
  const xs = os || last.current
  if (!xs) return null
  const x = xs[0]
  const several = xs.length > 1
  const words = several ? allWords(give) : pillWords(give)
  return (
    <BottomSheet open={!!os} onClose={onClose} title={words.early + '?'}>
      <p style={{ textAlign: 'center' }}>{several ? 'These ' + noteOf(xs, status).count + ' are' : titleOf(x) + ' is'} planned for {x.afterDone ? dueMomentWords(x.dueAt) : timeWords(x.time)}.</p>
      <button className='btn' data-haptic='success' onClick={() => { if (os) onYes(os) }}>{words.earlyYes}</button>
      <button className='btn secondary' onClick={onClose}>Not yet</button>
    </BottomSheet>
  )
}

// One row of Today's list. Done is a ticked box and a line through the text,
// skipped a dash and the word, so neither relies on color.
function OccurrenceRow ({ o, give, now, onOpen }) {
  const done = o.status === 'done'
  const skipped = o.status === 'skipped'
  const late = notMarked(o, now)
  const overdue = isOverdue(o, now) || late
  const Icon = done ? CheckSquare : skipped ? MinusSquare : Square
  const state = done ? (o.type === 'pill' ? pillWords(give).done : 'Done') : skipped ? 'Skipped' : late ? 'Not marked' : overdue ? 'Overdue' : 'To do'
  const when = o.afterDone ? dueMomentWords(o.dueAt) : timeWords(o.time)
  let sub = null
  if (o.twice) sub = <span className='sub' style={{ color: c.warn, fontWeight: 700 }}>Marked twice</span>
  else if (skipped) sub = <span className='sub'>Skipped</span>
  else if (late) sub = <span className='sub' style={{ color: c.warn, fontWeight: 700 }}>Not marked</span>
  else if (o.afterDone) {
    if (overdue) sub = <span className='sub' style={{ color: c.warn, fontWeight: 700 }}>Overdue</span>
    else if (Number.isFinite(o.lastDoneAt)) sub = <span className='sub'>Last done {dueMomentWords(o.lastDoneAt)}</span>
    else sub = <span className='sub'>{afterDoneWords(o.afterDone)}</span>
  }
  return (
    <button className={'list-row' + (done ? ' done' : skipped ? ' skipped' : '')} onClick={onOpen} aria-label={titleOf(o) + ', ' + (o.afterDone ? 'Due ' : '') + when + ', ' + (o.twice ? 'Marked twice' : state)}>
      <Icon size={30} weight='regular' color={done ? c.primary : overdue ? c.warn : c.text.secondary} style={{ flexShrink: 0 }} />
      <span className='label'>
        <span className='name'>{titleOf(o)}</span>
        {sub}
      </span>
      <span className='when' style={overdue ? { color: c.warn, fontWeight: 700 } : undefined}>{when}</span>
    </button>
  )
}

// Tap a row: mark it, skip it or undo, the same choices the old cards had.
function OccurrenceSheet ({ o, status, give, now, mark, done, onClose }) {
  const last = useRef(o)
  if (o) last.current = o
  const x = o || last.current
  if (!x) return null
  const isPill = x.type === 'pill'
  const words = pillWords(give)
  const line = voiceLine(x, status)
  const late = notMarked(x, now)
  const overdue = isOverdue(x, now) || late
  const marks = x.twice || x.marks || []
  const mine = marks.length > 1 && marks.some((m) => m.me)
  const act = (st) => { mark([x], st); onClose() }
  return (
    <BottomSheet open={!!o} onClose={onClose} title={titleOf(x)}>
      <p className='muted' style={{ textAlign: 'center', color: overdue ? c.warn : undefined, fontWeight: overdue ? 700 : undefined }}>
        {x.afterDone ? (overdue ? 'Overdue \u00b7 Due ' + dueMomentWords(x.dueAt) : x.dueAt != null ? 'Due ' + dueMomentWords(x.dueAt) : 'Ready') : timeWords(x.time) + (late ? ' \u00b7 Not marked' : '')}
      </p>
      {x.afterDone && <p className='muted' style={{ textAlign: 'center' }}>{afterDoneWords(x.afterDone)}</p>}
      {isPill && x.detail && <p className='muted' style={{ textAlign: 'center' }}>{x.detail}</p>}
      {line && <p style={{ textAlign: 'center' }}>{line}</p>}
      {x.twice && <p style={{ textAlign: 'center', fontWeight: 700, color: c.warn }}>Marked twice</p>}
      {x.status === 'done' && (marks.length ? marks : [{}]).map((m, i) => <p key={i} style={{ fontWeight: 700, color: c.success }}><CheckSquare size={24} style={{ verticalAlign: '-5px', marginRight: 8 }} />{markWords(isPill ? words.done : 'Done', m, x.date)}</p>)}
      {x.status === 'skipped' && <p className='muted' style={{ fontWeight: 700 }}><MinusSquare size={24} style={{ verticalAlign: '-5px', marginRight: 8 }} />{markWords('Skipped', marks[0] || {}, x.date)}</p>}
      {!x.status && (
        <>
          <button className='btn' data-haptic='success' onClick={() => { done([x]); onClose() }}>{isPill ? words.act : 'Done'}</button>
          <button className='btn secondary' onClick={() => act('skipped')}>Skip this one</button>
        </>
      )}
      {x.status && <button className='btn secondary' onClick={() => act(null)}>{mine ? 'Undo mine' : 'Undo'}</button>}
    </BottomSheet>
  )
}

// --- add / edit a pill or a check-in --------------------------------------------

// A task ('check' in the data) is something to do at set times for someone looked
// after, such as "Call Mum".
const EDIT_WORDS = {
  pill: { add: 'Add a pill', change: 'Change a pill', name: 'Name of the pill', when: 'When to take it', ask: 'Please type the name of the pill.', del: 'Delete this pill', placeholder: '' },
  medicine: { add: 'Add a medicine', change: 'Change a medicine', name: 'Name of the medicine', when: 'When to give it', ask: 'Please type the name of the medicine.', del: 'Delete this medicine', placeholder: '' },
  check: { add: 'Add a task', change: 'Change a task', name: 'What to do', when: 'When', ask: 'Please type what to do.', del: 'Delete this task', placeholder: 'For example: Call Mum' },
}


// "Today", "Yesterday" or "Mon, Nov 29" for a yyyymmdd date.
function dayWords (ymd) {
  const today = clockThere().date
  if (ymd === today) return 'Today'
  if (ymd === addDays(today, -1)) return 'Yesterday'
  const d = new Date(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)))
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}

// The last two weeks of one item, newest first (item:history).
function History ({ item, give }) {
  const word = item.type === 'pill' ? pillWords(give).done : 'Done'
  const [list, setList] = useState(null)
  useEffect(() => { call('item:history', { itemId: item.itemId, date: todayYmd(), tz: new Date().getTimezoneOffset() }).then(setList).catch(() => setList([])) }, [item.itemId])
  if (!list) return null
  return (
    <>
      <h2>Last two weeks</h2>
      {list.length === 0 && <p className='muted'>Nothing yet.</p>}
      {list.length > 0 && (
        <div className='card flush'>
          {list.map((h) => (
            <div key={h.date + h.slot} className='list-row'>
              <span className='label'>
                <span className='name'>{dayWords(h.date)}</span>
                {!h.status && <span className='sub' style={{ color: c.warn, fontWeight: 700 }}>Not marked</span>}
                {h.twice && <span className='sub' style={{ color: c.warn, fontWeight: 700 }}>Marked twice</span>}
                {h.status && (h.twice || h.marks || []).map((m, i) => <span key={i} className='sub'>{markWords(h.status === 'skipped' ? 'Skipped' : word, m, h.date)}</span>)}
                {h.adhoc && !item.schedule?.afterDone && <span className='sub'>Noted when it happened</span>}
              </span>
              <span className='when'>{h.slot === 'x' ? '' : timeWords(h.slot.slice(0, 2) + ':' + h.slot.slice(2))}</span>
            </div>
          ))}
        </div>
      )}
    </>
  )
}

function dateInputOf (ms) {
  return clockIn(shownZone(), ms).date.replace(/(....)(..)(..)/, '$1-$2-$3')
}
function timeInputOf (ms) {
  return clockIn(shownZone(), ms).time
}
function defaultFirstAt () {
  const { date, time } = clockThere()
  return instantIn(shownZone(), date, time.slice(0, 2) + ':00') + 60 * 60 * 1000
}
function parseFirstAt (dateStr, timeStr) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''))
  const tm = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(timeStr || ''))
  if (!dm || !tm) return null
  const ms = instantIn(shownZone(), dm[1] + dm[2] + dm[3], timeStr)
  return Number.isFinite(ms) && ms > 0 ? ms : null
}

// "Which days" under the set times: every day, or the days that are ticked.
function WhichDays ({ days, setDays, some, setSome }) {
  const names = days.map((n) => weekdayWord(n, 'long'))
  return (
    <>
      <label>Which days</label>
      <div style={{ margin: '8px 0 12px' }}>
        <ThemePicker label='Which days' value={some ? 'some' : 'all'} onChange={(v) => setSome(v === 'some')} choices={[['all', 'Every day'], ['some', 'Certain days']]} />
      </div>
      {some && (
        <>
          <div className='days'>
            {[1, 2, 3, 4, 5, 6, 7].map((n) => {
              const on = days.includes(n)
              return (
                <button key={n} role='checkbox' aria-checked={on} aria-label={weekdayWord(n, 'long')} className={on ? 'on' : ''} onClick={() => setDays(on ? days.filter((x) => x !== n) : [...days, n].sort())}>
                  {on ? <CheckSquare size={26} weight='fill' /> : <Square size={26} />}{weekdayWord(n)}
                </button>
              )
            })}
          </div>
          <p className='muted' role='status'>{names.length === 7 ? 'Rings every day.' : names.length ? 'Rings on ' + [names.slice(0, -1).join(', '), names[names.length - 1]].filter(Boolean).join(' and ') + '.' : 'Tap the days it should ring.'}</p>
        </>
      )}
    </>
  )
}

function EditPill ({ item, type: kind, medicine, picks = [], carer, who, done }) {
  const type = item?.type || kind || 'pill'
  const w = (medicine && type === 'pill' ? EDIT_WORDS.medicine : EDIT_WORDS[type]) || EDIT_WORDS.pill
  const [name, setName] = useState(item?.name || '')
  const [detail, setDetail] = useState(item?.detail || '')
  const [times, setTimes] = useState(item?.schedule?.times?.length ? item.schedule.times : ['08:00'])
  const initMode = item?.schedule?.afterDone ? 'afterDone' : (item && !item.schedule?.times?.length ? 'none' : 'times')
  const [mode, setMode] = useState(initMode)
  const [days, setDays] = useState(item?.schedule?.days || [])
  const [someDays, setSomeDays] = useState(days.length > 0)
  const [afterVal, setAfterVal] = useState(String(item?.schedule?.afterDone?.value ?? 4))
  const [afterUnit, setAfterUnit] = useState(item?.schedule?.afterDone?.unit || 'hours')
  const initFirst = item?.schedule?.afterDone?.firstAt || defaultFirstAt()
  const [firstDate, setFirstDate] = useState(() => dateInputOf(initFirst))
  const [firstTime, setFirstTime] = useState(() => timeInputOf(initFirst))
  const hasDone = Number.isFinite(item?.lastDoneAt) && item.lastDoneAt > 0
  const [msg, setMsg] = useState('')
  const [delMsg, setDelMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const parsedVal = parseInt(afterVal, 10)
  const validVal = Number.isInteger(parsedVal) && parsedVal >= 1 && parsedVal <= (AFTER_DONE_LIMITS[afterUnit] || 1)
  const previewNextDue = hasDone && validVal ? item.lastDoneAt + parsedVal * AFTER_DONE_MS[afterUnit] : null

  const modeChoices = carer
    ? [['times', 'Set times'], ['afterDone', 'After done'], ['none', 'No set time']]
    : [['times', 'Set times'], ['afterDone', 'After done']]

  const save = async () => {
    if (busy) return
    if (!name.trim()) return setMsg(w.ask)
    let schedule
    if (mode === 'afterDone') {
      const max = AFTER_DONE_LIMITS[afterUnit] || 1
      if (!validVal) return setMsg('Please enter a whole number from 1 to ' + max + '.')
      const afterDone = { value: parsedVal, unit: afterUnit }
      if (!hasDone) {
        const firstAt = parseFirstAt(firstDate, firstTime)
        if (!firstAt) return setMsg('Please choose a first due date and time.')
        afterDone.firstAt = firstAt
      } else if (Number.isFinite(item?.schedule?.afterDone?.firstAt)) {
        afterDone.firstAt = item.schedule.afterDone.firstAt
      }
      schedule = { times: [], afterDone }
    } else if (mode === 'none') {
      schedule = { times: [] }
    } else {
      const t = times.filter(Boolean)
      if (!t.length) return setMsg('Please add at least one time.')
      if (someDays && !days.length) return setMsg('Please tap at least one day.')
      schedule = { times: t }
      if (someDays && days.length < 7) schedule.days = days
    }
    setBusy(true)
    setMsg('')
    try {
      if (item) await call('item:update', { itemId: item.itemId, name, detail, schedule })
      else await call('item:add', { type, name, detail, schedule })
      done()
    } catch (e) {
      setMsg(plainError(e))
      setBusy(false)
    }
  }

  return (
    <>
      <TopBar title={item ? w.change : w.add} onBack={done} />
      <div className='screen' style={{ paddingTop: 8 }}>
        {picks.length > 0 && type === 'check' && !item && (
          <div className='pair' style={{ flexWrap: 'wrap' }}>
            {picks.map((t) => <button key={t} className={'btn secondary inline' + (name === t ? ' on' : '')} aria-pressed={name === t} onClick={() => setName(t)}>{name === t && <Check size={20} weight='bold' aria-hidden='true' />}{t}</button>)}
          </div>
        )}
        <label htmlFor='pname'>{w.name}</label>
        <input id='pname' type='text' value={name} autoComplete='off' placeholder={(picks.length && type === 'check' ? 'For example: ' + picks[0] : w.placeholder) || undefined} onChange={(e) => setName(e.target.value)} />
        <label htmlFor='pnote'>Note (optional)</label>
        <input id='pnote' type='text' value={detail} autoComplete='off' placeholder='For example: with food' onChange={(e) => setDetail(e.target.value)} />
        <label>{w.when}</label>
        <div style={{ margin: '8px 0 12px' }}>
          <ThemePicker label={w.when} value={mode} onChange={setMode} choices={modeChoices} />
        </div>
        {mode !== 'none' && otherClock(shownZone()) && <p className='muted'>{zoneLine(shownZone(), who, Date.now())}</p>}
        {mode === 'none' && (
          <p className='muted' style={{ marginTop: 4 }}>No set time. You can note it from Today whenever it happens.</p>
        )}
        {mode === 'afterDone' && (
          <div style={{ margin: '8px 0' }}>
            <label htmlFor='after-val' style={{ marginTop: 8 }}>Repeat after marked done</label>
            <div className='row' style={{ gap: 10 }}>
              <input
                id='after-val'
                type='number'
                inputMode='numeric'
                min='1'
                max={AFTER_DONE_LIMITS[afterUnit]}
                aria-label='Repeat number'
                value={afterVal}
                onChange={(e) => setAfterVal(e.target.value.replace(/[^\d]/g, ''))}
                style={{ flex: '0 0 110px' }}
              />
              <select
                id='after-unit'
                aria-label='Repeat unit'
                value={afterUnit}
                onChange={(e) => setAfterUnit(e.target.value)}
                style={{ flex: 1 }}
              >
                {AFTER_DONE_UNITS.map(([val, label]) => <option key={val} value={val}>{label}</option>)}
              </select>
            </div>
            {!hasDone && (
              <>
                <label htmlFor='first-date'>First due</label>
                <div className='row' style={{ gap: 10, flexWrap: 'wrap' }}>
                  <input id='first-date' type='date' aria-label='First due date' value={firstDate} onChange={(e) => setFirstDate(e.target.value)} style={{ flex: '1 1 160px' }} />
                  <input id='first-time' type='time' aria-label='First due time' value={firstTime} onChange={(e) => setFirstTime(e.target.value)} style={{ flex: '1 1 130px' }} />
                </div>
                {validVal && (
                  <p className='muted' style={{ marginTop: 10 }}>
                    First reminder rings then. Each time you mark it done, the next one is due {unitWord(parsedVal, afterUnit)} later.
                  </p>
                )}
              </>
            )}
            {hasDone && previewNextDue && (
              <p className='muted' style={{ marginTop: 10 }}>
                Next due {dueMomentWords(previewNextDue)} ({unitWord(parsedVal, afterUnit)} after last done).
              </p>
            )}
          </div>
        )}
        {mode === 'times' && times.map((t, i) => (
          <div key={i} className='row' style={{ margin: '10px 0' }}>
            <input type='time' aria-label={'Time ' + (i + 1)} value={t} onChange={(e) => setTimes(times.map((x, j) => (j === i ? e.target.value : x)))} />
            {times.length > 1 && <RoundIcon icon={X} label={'Remove ' + timeWords(t)} tone='danger' onClick={() => setTimes(times.filter((_, j) => j !== i))} />}
          </div>
        ))}
        {mode === 'times' && <button className='btn secondary' onClick={() => setTimes([...times, '20:00'])}><Plus size={24} weight='bold' />Add another time</button>}
        {mode === 'times' && <WhichDays days={days} setDays={(d) => { setDays(d); setMsg('') }} some={someDays} setSome={setSomeDays} />}
        {msg && <p className='banner'>{msg}</p>}
        <button className='btn' data-haptic='success' disabled={busy} onClick={save}>{busy ? 'Saving...' : 'Save'}</button>
        <button className='btn plain' disabled={busy} onClick={done}>Cancel</button>
        {item && <button className='btn danger' data-haptic='warn' disabled={busy} onClick={() => { setDelMsg(''); setConfirmDelete(true) }}>{w.del}</button>}
        {item && <History item={item} give={carer} />}
      </div>
      {item && (
        <BottomSheet open={confirmDelete} onClose={() => { if (!busy) setConfirmDelete(false) }} title={'Delete ' + item.name + '?'}>
          <p style={{ textAlign: 'center' }}>Its reminders stop.</p>
          {delMsg && <p className='banner' role='alert'>{delMsg}</p>}
          <button className='btn danger solid' data-haptic='warn' disabled={busy} onClick={async () => {
            if (busy) return
            setBusy(true)
            setDelMsg('')
            try { await call('item:delete', { itemId: item.itemId }) }
            catch (e) { setDelMsg(plainError(e)); setBusy(false); return }
            done()
          }}>{busy ? 'Deleting...' : 'Yes, delete it'}</button>
          <button className='btn secondary' disabled={busy} onClick={() => setConfirmDelete(false)}>No, keep it</button>
        </BottomSheet>
      )}
    </>
  )
}

// --- settings ---------------------------------------------------------------------

const BUILT_IN = {
  move: { name: 'Movement', times: ['10:00', '15:00'] },
  eat: { name: 'Protein check', times: ['12:30'] },
}

// The page knows the text size so CSS can adapt the layout (theme.js).
function markTextSize (size) { try { document.documentElement.dataset.textsize = String(size) } catch {} }

const TEXT_SIZE_CHOICES = [[90, 'Small'], [100, 'Medium'], [120, 'Large'], [140, 'Larger']]

const SETTINGS_OPEN_KEY = 'pearcare:settingsOpen'

function Settings ({ status, reload, themeMode, setThemeMode, onFollow, onBackup, onSetUp }) {
  const [voice, setVoice] = useState(status?.pref?.voice || 'plain')
  const [items, setItems] = useState([])
  const [notifOk, setNotifOk] = useState(null)
  const [quiet, setQuiet] = useState(false)
  const [alarm, setAlarm] = useState(null)
  const [voiceSheet, setVoiceSheet] = useState(false)

  // Settings change the person's own plan, whichever profile Today shows.
  const ownId = status?.hasProfile ? status.profileId : null
  const refresh = useCallback(async () => {
    setItems(ownId ? await call('item:list', { care: ownId }).catch(() => []) : [])
    const n = await call('shell:notifications:status', {}).catch(() => ({}))
    setNotifOk(!!n.granted)
    setQuiet(!!n.quiet)
    setAlarm(await call('shell:alarms:status', {}).catch(() => null))
  }, [ownId])
  useEffect(() => { refresh(); return on('app:active', refresh) }, [refresh])

  const [textSize, setTextSize] = useState(100)
  useEffect(() => { call('shell:textSize:get', {}).then((r) => setTextSize(r?.size || 100)).catch(() => {}) }, [])
  const pickTextSize = async (size) => { setTextSize(size); markTextSize(size); await call('shell:textSize:set', { size }).catch(() => {}) }
  const [hidden, setHidden] = useState(false)
  useEffect(() => { call('shell:hideNames:get', {}).then((r) => setHidden(!!r?.on)).catch(() => {}) }, [])
  const hideNames = async (on) => { setHidden(on); await call('shell:hideNames:set', { on }).then((r) => setHidden(!!r?.on)).catch(() => setHidden(!on)) }
  const pickVoice = async (v) => {
    const prev = voice
    setVoice(v)
    try { await call('pref:set', { voice: v }) }
    catch { setVoice(prev) }
    reload()
  }
  const current = VOICES.find((v) => v.id === voice) || VOICES[0]
  // Someone who only follows other people has no reminders of their own.
  const own = !!status?.hasProfile
  // Someone this person looks after: no voice, movement or eating for now.
  const forOther = own && !!status?.kind && status.kind !== 'self'

  // One section open at a time, remembered on this phone (as in PearList).
  const [openKey, setOpenKey] = useState(() => { try { return localStorage.getItem(SETTINGS_OPEN_KEY) || null } catch { return null } })
  const sec = (key) => ({ open: openKey === key, onToggle: () => { const next = openKey === key ? null : key; setOpenKey(next); try { next ? localStorage.setItem(SETTINGS_OPEN_KEY, next) : localStorage.removeItem(SETTINGS_OPEN_KEY) } catch {} } })
  const person = forOther ? (status?.name || '') : undefined

  return (
    <div className='screen'>
      <h1>Settings</h1>

      {own && <People status={status} reload={reload} part='head' />}

      {own && !forOther && (
        <Collapsible title='Reminders' icon={BellRinging} {...sec('reminders')}>
          <label>Voice</label>
          <button className='choice' onClick={() => setVoiceSheet(true)} aria-label={'Voice: ' + current.label + '. Change'}>
            <span className='body'>
              {current.label}
              <span className='sub'>"{current.sample}"</span>
            </span>
            <CaretRight size={24} color={c.text.secondary} />
          </button>
          <label>Movement</label>
          <p className='muted'>Short, easy prompts, such as "{MOVES[0]}".</p>
          <BuiltInReminder type='move' items={items} refresh={refresh} care={ownId} />
          <label>Eating</label>
          <p className='muted'>"{EAT_PROMPT}"</p>
          <BuiltInReminder type='eat' items={items} refresh={refresh} care={ownId} />
        </Collapsible>
      )}

      {own && (
        <Collapsible title='Family' icon={UsersThree} {...sec('family')}>
          {forOther && <OwnerName status={status} reload={reload} />}
          <label>Can see {forOther ? (person ? person + "'s" : 'their') + ' day' : 'your day'}</label>
          <Sharing myName={status?.name} person={person} kind={status?.kind} onNamed={reload} />
          <label>Can help</label>
          <HelperList myName={status?.name} person={person} onNamed={reload} />
        </Collapsible>
      )}

      <Collapsible title='Notifications' icon={Bell} {...sec('notify')}>
        <div className='setting-row'><span>{own ? 'Reminders' : 'Notifications'}</span><b>{notifOk === null ? '...' : !notifOk ? 'Off' : quiet ? 'Silent or off' : 'On'}</b></div>
        {notifOk === false && <NotifyButton onDone={refresh}>{own ? 'Turn reminders on' : 'Turn notifications on'}</NotifyButton>}
        {notifOk && quiet && <button className='btn' onClick={() => call('shell:notifications:open', { channel: true }).catch(() => {})}>Fix this</button>}
        {own && !isAndroid() && (
          <p className='muted' style={{ borderTop: `1px solid ${c.divider}`, paddingTop: 8 }}>If you use a Focus like Do Not Disturb, turn on Time Sensitive Notifications in your iPhone's Settings &gt; Focus &gt; Do Not Disturb &gt; Apps so pill reminders still come through.</p>
        )}
        {own && alarm && alarm.applies && (
          <>
            <div className='setting-row' style={{ borderTop: `1px solid ${c.divider}`, paddingTop: 8 }}><span>Ring on time (Alarms and reminders)</span><b>{alarm.allowed ? 'On' : 'Off'}</b></div>
            {!alarm.allowed && <p className='muted' style={{ display: 'flex', gap: 8 }}><Warning size={24} style={{ flexShrink: 0, marginTop: 2 }} />Without it, Android can hold reminders back to save battery.</p>}
            <button className='btn secondary' onClick={() => call('shell:alarms:open', {}).catch(() => {})}>{alarm.allowed ? 'Open the alarms setting' : 'Turn it on'}</button>
          </>
        )}
        <div className='setting-row' style={{ borderTop: `1px solid ${c.divider}`, paddingTop: 8 }}>
          <span>Hide names on the lock screen</span>
          <Toggle on={hidden} onChange={hideNames} label='Hide names on the lock screen' />
        </div>
        <p className='muted'>{hidden ? 'Notifications say "Time for your pill". You see which one when you open PearCare.' : 'Notifications show the names of medicines and people, also while your phone is locked.'}</p>
      </Collapsible>

      <Collapsible title='Lock the app' icon={Lock} {...sec('lock')}>
        <AppLock />
      </Collapsible>

      <Collapsible title='Appearance' icon={TextAa} {...sec('look')}>
        <label>Text size</label>
        <ThemePicker label='Text size' value={textSize} onChange={pickTextSize} choices={TEXT_SIZE_CHOICES} />
        <label>Light or dark</label>
        <ThemePicker value={themeMode} onChange={setThemeMode} />
        <p className='muted'>Phone matches the light or dark setting on this phone.</p>
      </Collapsible>

      <Collapsible title='People I help' icon={HandHeart} {...sec('helping')}>
        <PeopleIHelp onChange={reload} />
        <button className='btn secondary' onClick={onFollow}>Someone sent me a PearCare link</button>
      </Collapsible>

      {own && (
        <Collapsible title='Your devices' icon={DeviceMobile} {...sec('devices')}>
          <YourDevices status={status} reload={reload} />
        </Collapsible>
      )}

      <Collapsible title='Backup' icon={LockKey} {...sec('backup')}>
        <BackupSection status={status} onOpenFile={onBackup} />
      </Collapsible>

      {own && (
        <Collapsible title='Connection' icon={HardDrives} {...sec('connection')}>
          <SeederSection />
        </Collapsible>
      )}

      {own && <People status={status} reload={reload} part='foot' />}
      {!own && onSetUp && <button className='btn secondary' onClick={onSetUp}>Set up reminders for myself</button>}
      <ErasePhone onBackup={openKey === 'backup' ? null : sec('backup').onToggle} />

      <BottomSheet open={voiceSheet} onClose={() => setVoiceSheet(false)} title='Who should remind you?'>
        {VOICES.map((v) => <VoiceChoice key={v.id} v={v} on={voice === v.id} onPick={() => { pickVoice(v.id); setVoiceSheet(false) }} />)}
      </BottomSheet>
    </div>
  )
}

// The phone's own unlock before PearCare opens. The shell owns it (lib/appLock.tsx),
// because it can cover the screen before this page has drawn anything.
function AppLock () {
  const [lock, setLock] = useState({ on: false, available: true })
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const check = () => call('shell:lock:get', {}).then((r) => { if (r) setLock(r) }).catch(() => {})
  useEffect(() => { check(); return on('app:active', check) }, [])
  const change = async (want) => {
    if (busy) return
    setBusy(true)
    setNote('')
    const r = await call('shell:lock:set', { on: want }).catch(() => null)
    if (r) setLock(r)
    if (!r || r.refused) setNote(want ? 'The lock is not on, because the phone was not unlocked.' : 'The lock is still on. Unlock with your phone to turn it off.')
    setBusy(false)
  }
  return (
    <>
      <div className='setting-row'><span>Lock PearCare</span><Toggle on={lock.on} onChange={change} label='Lock PearCare' /></div>
      {note && <p className='banner' role='alert'>{note}</p>}
      <p className='muted'>PearCare then asks for your face, your fingerprint or your phone's code before it opens.</p>
      {!lock.available && <p className='banner'>Your phone has no lock yet. Set a code, fingerprint or face in your phone's settings first.</p>}
      {lock.on && <p className='muted'>It asks again when PearCare was closed for a minute. Reminders still ring, and "Took it" and "Later" work without unlocking. To hide names in reminders, open Notifications above.</p>}
    </>
  )
}

// Everything PearCare holds on this phone goes, this page's own settings too.
// The shell then opens the welcome page.
async function erasePhone () {
  const r = await call('shell:erase', {}).catch(() => null)
  if (!r || !r.ok) return false
  try { localStorage.clear() } catch {}
  return true
}

function ErasePhone ({ onBackup }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const erase = async () => {
    setBusy(true)
    setFailed(false)
    if (!(await erasePhone())) { setBusy(false); setFailed(true) }
  }
  return (
    <>
      <button className='btn danger' data-haptic='warn' onClick={() => { setFailed(false); setOpen(true) }}>Erase PearCare from this phone</button>
      <BottomSheet open={open} onClose={() => { if (!busy) setOpen(false) }} title='Erase PearCare from this phone?'>
        <p style={{ textAlign: 'center' }}>All medicines, reminders and records go from this phone. You cannot undo this.</p>
        <p style={{ textAlign: 'center' }}>Is this your only phone with PearCare? Then make a backup first, or everything is lost.</p>
        {failed && <p className='banner' role='alert'>PearCare could not erase this phone. Close it and try again.</p>}
        <button className='btn secondary' disabled={busy} onClick={() => { setOpen(false); if (onBackup) onBackup() }}>Make a backup first</button>
        <button className='btn danger solid' data-haptic='warn' disabled={busy} onClick={erase}>{busy ? 'Erasing...' : 'Yes, erase everything'}</button>
        <button className='btn secondary' disabled={busy} onClick={() => setOpen(false)}>No, keep it</button>
      </BottomSheet>
    </>
  )
}

// The people this phone looks after (its own profiles). The settings below
// are for the one picked here, the same choice as "Whose day" on Today.
// "Look after someone else too" adds one; "Stop looking after" archives one
// (proposals/2026-11-30-caring-for-someone-else.md).
const personLabel = (p) => (p.kind !== 'self' ? (p.name || 'Someone') : 'Me')

// The shown person's name, saved when the field is left (no Save button).
function PersonName ({ status, reload }) {
  const [name, setName] = useState(status?.name || '')
  useEffect(() => { setName(status?.name || '') }, [status?.name, status?.profileId])
  const save = async () => {
    if (name.trim() !== (status?.name || '')) {
      try { await call('profile:update', { name }) }
      catch { setName(status?.name || '') }
      reload()
    }
  }
  const other = !!status?.kind && status.kind !== 'self'
  return (
    <>
      <label htmlFor='person-name'>{other ? nameWords(status.kind).label : 'Your first name'}</label>
      <input id='person-name' type='text' value={name} autoComplete='off' onChange={(e) => setName(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur() }} />
    </>
  )
}

// The phone owner's own name (me:set), when the person shown is someone else.
function OwnerName ({ status, reload }) {
  const [name, setName] = useState(status?.me || '')
  useEffect(() => { setName(status?.me || '') }, [status?.me])
  const save = async () => {
    if (name.trim() !== (status?.me || '')) {
      try { await call('me:set', { name }) }
      catch { setName(status?.me || '') }
      reload()
    }
  }
  return (
    <>
      <label htmlFor='owner-name'>Your name</label>
      <input id='owner-name' type='text' value={name} autoComplete='off' onChange={(e) => setName(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur() }} />
      <p className='muted'>How family and helpers see you.</p>
    </>
  )
}

// The time zone of someone looked after. Your own reminders follow your phone.
function TheirZone ({ status, reload }) {
  const zones = [...new Set([...(Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : []), phoneZone(), status.zone])].filter(Boolean)
    .map((z) => [z, cityOf(z) + (z.includes('/') ? ' (' + z.split('/')[0].replace(/_/g, ' ') + ')' : '')]).sort((a, b) => a[1].localeCompare(b[1]))
  return (
    <>
      <label htmlFor='their-zone'>{status.name ? status.name + "'s time zone" : 'Their time zone'}</label>
      <select id='their-zone' value={status.zone} onChange={async (e) => { await call('profile:update', { zone: e.target.value }).catch(() => {}); reload() }}>
        {zones.map(([z, label]) => <option key={z} value={z}>{label}</option>)}
      </select>
      <p className='muted'>Their reminders ring at this time, wherever your phone is.</p>
    </>
  )
}

function People ({ status, reload, part }) {
  const own = (status?.profiles || []).filter((p) => p.own)
  const cur = own.find((p) => p.id === status?.profileId) || own[0]
  const hasSelf = own.some((p) => p.kind === 'self')
  const [adding, setAdding] = useState(false)
  const [kind, setKind] = useState('other')
  const [stage, setStage] = useState('baby')
  const [name, setName] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [stopping, setStopping] = useState(false)
  const pick = async (id) => { await call('care:select', { id }).catch(() => {}); reload() }
  const startAdd = () => { setKind(hasSelf ? 'other' : 'self'); setName(''); setMsg(''); setAdding(true) }
  const add = async () => {
    if (kind !== 'self' && !name.trim()) return setMsg(nameWords(kind).ask)
    setBusy(true); setMsg('')
    try {
      const r = await call('profile:create', { kind, add: true })
      if (name.trim() || kind === 'child') await call('profile:update', { name, ...(kind === 'child' ? { stage } : {}), care: r.profileId })
      await reload()
      call('shell:reminders:sync', {}).catch(() => {})
      setAdding(false)
    } catch (e) { setMsg(plainError(e)) }
    setBusy(false)
  }
  const stop = async () => {
    setBusy(true)
    setMsg('')
    try {
      await call('profile:archive', { care: cur.id })
    } catch (e) {
      setMsg(plainError(e))
      setBusy(false)
      return
    }
    await reload()
    call('shell:reminders:sync', {}).catch(() => {})
    setBusy(false); setStopping(false)
  }
  const stopWho = cur ? (cur.kind !== 'self' ? (cur.name || 'them') : 'myself') : ''
  // Top of Settings: whose settings these are, their name and (a child) stage.
  if (part === 'head') {
    return (
      <>
        {own.length > 1 && <ThemePicker label='Settings for' value={cur?.id} onChange={pick} choices={own.map((p) => [p.id, personLabel(p)])} />}
        <PersonName key={cur?.id} status={status} reload={reload} />
        {status?.kind === 'child' && (
          <>
            <label>Baby or older child</label>
            <ThemePicker label='Baby or older child' value={status?.stage || 'older'} onChange={async (v) => { await call('profile:update', { stage: v }).catch(() => {}); reload() }} choices={STAGES} />
            <p className='muted'>It picks the quick choices when you add a task.</p>
          </>
        )}
        {status?.zone && <TheirZone status={status} reload={reload} />}
      </>
    )
  }
  return (
    <>
      <button className='btn secondary' onClick={startAdd}><Plus size={24} weight='bold' />{hasSelf ? 'Look after someone else too' : 'Add someone to look after'}</button>
      {own.length > 1 && cur && <button className='btn danger' data-haptic='warn' onClick={() => { setMsg(''); setStopping(true) }}>{'Stop looking after ' + stopWho}</button>}

      <BottomSheet open={adding} onClose={() => { if (!busy) setAdding(false) }} title='Who is this for?'>
        {[...(hasSelf ? [] : [['self', 'Looking after myself']]), ['other', 'Caring for someone else'], ['pet', 'Caring for a pet'], ['child', 'Caring for a child']].map(([k, label]) => (
          <button key={k} className={'choice' + (kind === k ? ' on' : '')} aria-pressed={kind === k} onClick={() => setKind(k)}>
            <span className='body'>{label}</span>
            {kind === k && <Check size={28} weight='bold' color={c.primary} />}
          </button>
        ))}
        {kind !== 'self' && (
          <>
            <label htmlFor='newname'>{nameWords(kind).label}</label>
            <input id='newname' type='text' value={name} autoComplete='off' placeholder={nameWords(kind).placeholder} onChange={(e) => setName(e.target.value)} />
            {kind === 'child' && <ThemePicker label='Baby or older child' value={stage} onChange={setStage} choices={STAGES} />}
          </>
        )}
        {msg && <p className='banner'>{msg}</p>}
        <button className='btn' data-haptic='success' disabled={busy} onClick={add}>{busy ? 'Getting things ready...' : 'Add'}</button>
        <button className='btn secondary' disabled={busy} onClick={() => setAdding(false)}>Cancel</button>
      </BottomSheet>

      <BottomSheet open={stopping} onClose={() => { if (!busy) setStopping(false) }} title={'Stop looking after ' + stopWho + '?'}>
        <p style={{ textAlign: 'center' }}>{cur?.kind !== 'self' ? 'Their' : 'Your'} reminders stop on this phone and your other phones. Family who can see {cur?.kind !== 'self' ? 'their' : 'your'} day stop getting updates, and helpers can no longer change anything.</p>
        <p style={{ textAlign: 'center' }}>The record stays on this phone.</p>
        {msg && <p className='banner'>{msg}</p>}
        <button className='btn danger solid' data-haptic='warn' disabled={busy} onClick={stop}>Yes, stop</button>
        <button className='btn secondary' disabled={busy} onClick={() => setStopping(false)}>No, keep it</button>
      </BottomSheet>
    </>
  )
}

function BuiltInReminder ({ type, items, refresh, care }) {
  const item = items.find((i) => i.type === type)
  const on = !!(item && item.active)
  const [times, setTimes] = useState(item?.schedule?.times || BUILT_IN[type].times)
  useEffect(() => { if (item?.schedule?.times) setTimes(item.schedule.times) }, [item?.itemId, item?.schedule?.times?.join(',')])

  const toggle = async () => {
    if (item) await call('item:update', { itemId: item.itemId, active: !on, care }).catch(() => {})
    else await call('item:add', { type, name: BUILT_IN[type].name, schedule: { times }, care }).catch(() => {})
    refresh()
  }
  const saveTimes = async (next) => {
    setTimes(next)
    if (item && next.every(Boolean) && next.length) {
      await call('item:update', { itemId: item.itemId, schedule: { times: next }, care }).catch(() => {})
      refresh()
    }
  }

  return (
    <div className='card'>
      <div className='toggle-row'>
        <span>{BUILT_IN[type].name} reminders: <b>{on ? 'On' : 'Off'}</b></span>
        <Toggle on={on} onChange={toggle} label={BUILT_IN[type].name + ' reminders'} />
      </div>
      {on && (
        <>
          {times.map((t, i) => (
            <div key={i} className='row' style={{ margin: '10px 0' }}>
              <input type='time' aria-label={'Time ' + (i + 1)} value={t} onChange={(e) => saveTimes(times.map((x, j) => (j === i ? e.target.value : x)))} />
              {times.length > 1 && <RoundIcon icon={X} label={'Remove ' + timeWords(t)} tone='danger' onClick={() => saveTimes(times.filter((_, j) => j !== i))} />}
            </div>
          ))}
          {type === 'move' && <button className='btn secondary' onClick={() => saveTimes([...times, '17:00'])}><Plus size={24} weight='bold' />Add another time</button>}
          {type === 'move' && item && <MovesPicker item={item} refresh={refresh} care={care} />}
        </>
      )}
    </div>
  )
}

// Which movement prompts take turns. Built-in ones plus the person's own; with
// nothing saved, the first five built-in ones are used (MOVES).
function MovesPicker ({ item, refresh, care }) {
  const [open, setOpen] = useState(false)
  const [own, setOwn] = useState('')
  const picked = Array.isArray(item.moves) && item.moves.length ? item.moves : MOVES
  const custom = picked.filter((m) => !MOVE_LIBRARY.includes(m))
  const all = [...MOVE_LIBRARY, ...custom]
  const save = async (next) => {
    await call('item:update', { itemId: item.itemId, moves: next, care }).catch(() => {})
    refresh()
  }
  const toggle = (m) => {
    const on = picked.includes(m)
    if (on && picked.length === 1) return // keep at least one
    save(on ? picked.filter((x) => x !== m) : [...picked, m])
  }
  const addOwn = () => {
    const t = own.trim()
    if (!t) return
    setOwn('')
    if (!picked.includes(t)) save([...picked, t])
  }
  return (
    <>
      <button className='choice' onClick={() => setOpen(true)} aria-label={'Exercises: ' + picked.length + ' picked. Change'}>
        <span className='body'>
          Exercises
          <span className='sub'>{picked.length} picked, they take turns</span>
        </span>
        <CaretRight size={24} color={c.text.secondary} />
      </button>
      <BottomSheet open={open} onClose={() => setOpen(false)} title='Which exercises?'>
        <p className='muted' style={{ textAlign: 'center', marginTop: 0 }}>Pick the ones that suit you. Each reminder uses one of them.</p>
        <div className='card flush'>
          {all.map((m) => {
            const on = picked.includes(m)
            return (
              <button key={m} className='list-row' role='checkbox' aria-checked={on} onClick={() => toggle(m)}>
                {on ? <CheckSquare size={30} weight='fill' color={c.primary} style={{ flexShrink: 0 }} /> : <Square size={30} color={c.text.secondary} style={{ flexShrink: 0 }} />}
                <span className='label'><span className='name'>{m}</span></span>
              </button>
            )
          })}
        </div>
        <label htmlFor='ownmove'>Add your own</label>
        <input id='ownmove' type='text' value={own} autoComplete='off' placeholder='Water the plants' onChange={(e) => setOwn(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addOwn() }} />
        <button className='btn secondary' disabled={!own.trim()} onClick={addOwn}><Plus size={24} weight='bold' />Add it</button>
        <button className='btn' data-haptic='success' onClick={() => setOpen(false)}>Done</button>
      </BottomSheet>
    </>
  )
}
