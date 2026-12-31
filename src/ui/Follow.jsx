// The viewer's side of "Can see" (proposals/2026-11-29-sharing-slice.md step 2):
// the join screen for an invite link and the cards of the people this phone
// follows. A person who only follows never sets up a profile; their tab bar
// shows "Shared with me" in place of Today. A person with their own profile
// sees the same cards at the bottom of Today.

import { useCallback, useEffect, useRef, useState } from 'react'
import { CheckSquare, Square, MinusSquare, Plus, QrCode, Trash } from '@phosphor-icons/react'
import { call, on, plainError } from './ipc.js'
import { BottomSheet, RoundIcon, useBackLayer } from './components.jsx'
import { colors as c } from './theme.js'
import { entryState, lastUpdateWords } from '../followAlerts.js'
import { weekdayOf } from '../schedule.js'
import { clockIn } from '../zone.js'
import Scanner from './Scanner.jsx'
import NotifyButton from './NotifyButton.jsx'
import { todayYmd, clockWords, otherClock, zoneLine } from './dates.js'

const dateWords = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })
// Shown before any text is pasted, so the person knows what to look for.
const LINK_HINT = 'https://peerloomllc.com/care/...'
// A "Can see" or a "Can help" link (src/shareLink.js), or a link from the
// person's own other phone (src/pairLink.js).
const isPairText = (s) => /^(pearcare:\/\/pair|pear:\/\/pearcare\/pair)\?/i.test(String(s || '').trim())
const looksLikeLink = (s) => isPairText(s) || /^(https:\/\/peerloomllc\.com\/care|pear:\/\/pearcare|pearcare:\/)\/(see|help)/i.test(String(s || '').trim())
const isHelpText = (s) => /^(https:\/\/peerloomllc\.com\/care|pear:\/\/pearcare|pearcare:\/)\/help/i.test(String(s || '').trim())

// --- the people this phone follows ------------------------------------------

// follow:list, kept current. When the list changes the shell resyncs the
// alerts (lib/followAlerts.ts runs inside the reminder sync).
export function useFollows () {
  const [list, setList] = useState(null)
  const last = useRef('')
  const refresh = useCallback(async () => {
    const next = await call('follow:list', { date: todayYmd() }).catch(() => null)
    if (!next) return
    setList(next)
    const sig = JSON.stringify(next)
    if (sig !== last.current) {
      const first = last.current === ''
      last.current = sig
      if (!first || next.some((f) => f.alerts)) call('shell:reminders:sync', {}).catch(() => {})
    }
  }, [])
  useEffect(() => {
    refresh()
    const offs = ['group:updated', 'app:active', 'care:changed'].map((ev) => on(ev, refresh))
    // A new day, and the "not yet" lines moving on, without a tap.
    const t = setInterval(refresh, 60_000)
    return () => { offs.forEach((f) => f()); clearInterval(t) }
  }, [refresh])
  return [list, refresh]
}

function EntryRow ({ e, zone }) {
  const done = e.status === 'done'
  const skipped = e.status === 'skipped'
  const Icon = done ? CheckSquare : skipped ? MinusSquare : Square
  const state = entryState(e, (ms) => clockWords(ms, zone))
  return (
    <div className={'list-row' + (done ? ' done' : skipped ? ' skipped' : '')} style={{ cursor: 'default', padding: '12px 0' }} aria-label={e.label + ': ' + state}>
      <Icon size={30} weight='regular' color={done ? c.primary : c.text.secondary} style={{ flexShrink: 0 }} />
      <span className='label'><span className='name'>{e.label}</span></span>
      <span className='when'>{state}</span>
    </div>
  )
}

// One followed person, as a note on the fridge.
function FollowCard ({ f, onRemove, onStop }) {
  const name = f.ownerName || 'Someone'
  // Pills and set times, then tasks and noted entries, in time order.
  const free = f.free?.includes(weekdayOf(clockIn(f.zone, Date.now()).date))
  const day = f.today || f.tasks || free ? [...(f.today || []), ...(f.tasks || [])].sort((a, b) => (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : 0)) : null
  const last = lastUpdateWords(f.lastUpdate, { timeWords: (ms) => clockWords(ms), dateWords })
  return (
    <section className='note' aria-label={name}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <h2 style={{ margin: 0, flex: 1, minWidth: 0 }}>{name}</h2>
        {f.revoked && <RoundIcon icon={Trash} label={'Remove ' + name} tone='danger' onClick={() => onRemove(f)} />}
      </div>
      {f.revoked && <p style={{ margin: 0 }}>No longer shared. {name} stopped sharing their day with you.</p>}
      {!f.revoked && !f.joined && (
        <p className='muted' style={{ margin: 0 }}>Waiting for {name === 'Someone' ? 'their' : name + "'s"} phone. This can take a minute while both phones are online.</p>
      )}
      {!f.revoked && f.joined && !day && (
        <p className='muted' style={{ margin: 0 }}>Nothing from their phone yet today.</p>
      )}
      {!f.revoked && day && day.length === 0 && (
        <p className='muted' style={{ margin: 0 }}>Nothing due today.</p>
      )}
      {!f.revoked && day && day.length > 0 && (
        <div>{day.map((e, i) => <EntryRow key={e.slot + ':' + i} e={e} zone={f.zone} />)}</div>
      )}
      {!f.revoked && day && day.length > 0 && otherClock(f.zone) && <span className='due'>{zoneLine(f.zone, f.ownerName, Date.now())}</span>}
      {f.joined && !f.revoked && <span className='due'>Last update from their phone: {last || 'none yet'}</span>}
      {!f.revoked && f.alerts && f.alerts.pills && (
        <span className='due'>You are told if a pill is not marked {graceWords(f.alerts.graceMinutes)} after its time. If you do not open PearCare for two days, it asks you once a day to check, for two weeks.</span>
      )}
      {!f.revoked && <button className='btn plain' style={{ margin: 0 }} onClick={() => onStop(f)}>Stop seeing their day</button>}
    </section>
  )
}

function graceWords (min) {
  const m = Number.isInteger(min) ? min : 120
  if (m % 60 === 0) return m === 60 ? '1 hour' : (m / 60) + ' hours'
  return m + ' minutes'
}

// The cards plus the confirm sheet and, on "Shared with me", the notifications
// banner (Today has its own).
export function FollowList ({ list, refresh, askNotifications = true }) {
  const [stopping, setStopping] = useState(null)
  const [stopErr, setStopErr] = useState('')
  const [notifOk, setNotifOk] = useState(true)
  const wantsAlerts = askNotifications && (list || []).some((f) => !f.revoked && f.alerts && f.alerts.pills)
  useEffect(() => {
    if (!wantsAlerts) return undefined
    const check = () => call('shell:notifications:status', {}).then((r) => setNotifOk(!!r?.granted)).catch(() => {})
    check()
    return on('app:active', check)
  }, [wantsAlerts])

  const [stopBusy, setStopBusy] = useState(false)
  const remove = async (f) => {
    if (!f || stopBusy) return
    setStopBusy(true)
    setStopErr('')
    try {
      await call('follow:remove', { shareId: f.shareId })
    } catch (e) {
      setStopErr(plainError(e))
      if (!stopping) setStopping(f) // a removed share's bin has no sheet; show the message in one
      setStopBusy(false)
      return
    }
    setStopBusy(false)
    setStopping(null)
    await refresh()
    call('shell:reminders:sync', {}).catch(() => {})
  }

  return (
    <>
      {wantsAlerts && !notifOk && (
        <div className='banner'>
          Notifications are off, so PearCare cannot tell you if a pill is not marked.
          <NotifyButton onDone={setNotifOk}>Turn notifications on</NotifyButton>
        </div>
      )}
      {(list || []).map((f) => <FollowCard key={f.shareId} f={f} onRemove={remove} onStop={(f) => { setStopErr(''); setStopping(f) }} />)}
      <BottomSheet open={!!stopping} onClose={() => setStopping(null)} title={'Stop seeing ' + (stopping?.ownerName || 'their') + (stopping?.ownerName ? "'s day?" : ' day?')}>
        <p style={{ textAlign: 'center' }}>Their day goes from this phone. To see it again you need a new link from them.</p>
        {stopErr && <p className='banner' role='alert'>{stopErr}</p>}
        <button className='btn danger solid' data-haptic='warn' disabled={stopBusy || !stopping} onClick={() => remove(stopping)}>{stopBusy ? 'Stopping...' : 'Yes, stop'}</button>
        <button className='btn secondary' disabled={stopBusy} onClick={() => setStopping(null)}>No, keep it</button>
      </BottomSheet>
    </>
  )
}

// The "Shared with me" screen: the home screen of someone who only follows.
export function SharedWithMe ({ onAdd, onSetUp }) {
  const [list, refresh] = useFollows()
  return (
    <div className='screen'>
      <h1>Shared with me</h1>
      {list === null && <p className='muted'>Loading...</p>}
      {list && list.length === 0 && (
        <section className='note'>
          <p className='voice'>Nobody is sharing their day with you yet.</p>
          <span className='due'>Ask them to send you their PearCare link, then add it here.</span>
        </section>
      )}
      <FollowList list={list} refresh={refresh} />
      <button className='btn secondary' onClick={onAdd}><Plus size={24} weight='bold' />Add someone</button>
      {onSetUp && <button className='btn plain' onClick={onSetUp}>Set up reminders for myself</button>}
    </div>
  )
}

// --- joining ------------------------------------------------------------------

// Paste the link (skipped when it came from opening a link), then their own
// name. A "Can see" link goes on to the cards; a "Can help" link (sharing
// slice step 4) asks the owner and goes to Today, where the request waits.
// `linked`: this phone was just linked and only waits for the care log.
export function JoinFollow ({ link: given, defaultName = '', mode, linked = false, onBack, onJoined }) {
  const [step, setStep] = useState(linked ? 'pair' : given ? (isPairText(given) ? 'pair' : 'name') : 'link')
  const [link, setLink] = useState(given || '')
  const [name, setName] = useState(defaultName)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [scanning, setScanning] = useState(false)

  const toName = () => {
    if (!looksLikeLink(link)) return setMsg('This is not a PearCare invite link. It starts with peerloomllc.com/care. Check you copied all of it.')
    setMsg('')
    setStep(isPairText(link) ? 'pair' : 'name')
  }
  // Link this phone to the person's other phone, then wait until the profile
  // has arrived and this phone can open it.
  const [linking, setLinking] = useState(false)
  useBackLayer(linking, () => {})
  const aliveRef = useRef(true)
  useEffect(() => () => { aliveRef.current = false }, [])
  // Linked, but the care log did not arrive within 2 minutes: say so and let
  // them go on when they have read it.
  const [late, setLate] = useState(false)
  const pair = async () => {
    setBusy(true)
    setMsg('')
    try {
      if (!linked) {
        const r = await call('device:consumePairLink', { url: link.trim() })
        if (!aliveRef.current) return
        if (r?.cancelled) { setBusy(false); return }
      }
      setLinking(true)
      const start = Date.now()
      while (aliveRef.current && Date.now() - start < 120_000) {
        const s = await call('device:linkStatus', {}).catch(() => null)
        if (!aliveRef.current) return
        if (s && s.hasProfile && s.named) { onJoined({ pair: true }); return }
        await new Promise((r) => setTimeout(r, 1000))
      }
      if (!aliveRef.current) return
      setMsg('Linked, but your care log has not arrived yet. Keep both phones open and online; it shows up on Today as soon as it does.')
      setLinking(false)
      setLate(true)
    } catch (e) {
      if (!aliveRef.current) return
      setMsg(plainError(e))
      setLinking(false)
      if (!given) setStep('link')
    }
    if (aliveRef.current) setBusy(false)
  }
  useEffect(() => { if (linked) pair() }, [])
  const join = async () => {
    setBusy(true)
    setMsg('')
    try {
      const help = isHelpText(link)
      const r = await call(help ? 'help:join' : 'follow:join', { link: link.trim(), displayName: name })
      onJoined({ ...r, help })
    } catch (e) {
      setMsg(plainError(e))
      if (!given) setStep('link')
    }
    setBusy(false)
  }

  return (
    <div className='screen setup'>
      {step === 'link' && mode === 'pair' && (
        <>
          <h1>Link to your other phone</h1>
          <p>On your other phone, open Settings, then Your devices, then <b>Link another phone or tablet</b>. Scan the code it shows.</p>
        </>
      )}
      {step === 'link' && mode !== 'pair' && (
        <>
          <h1>Open an invite</h1>
          <p>Scan the QR code on their phone, or paste the link they sent you.</p>
        </>
      )}
      {step === 'link' && (
        <>
          <button className='btn' onClick={() => setScanning(true)}><QrCode size={26} />{mode === 'pair' ? 'Scan the code' : 'Scan their QR code'}</button>
          <Scanner open={scanning} onClose={() => setScanning(false)} onDecode={(txt) => {
            setScanning(false)
            setLink(txt)
            if (looksLikeLink(txt)) { setMsg(''); setStep(isPairText(txt) ? 'pair' : 'name') } else setMsg('That QR code is not a PearCare invite.')
          }} />
          <label htmlFor='seelink'>{mode === 'pair' ? 'Or paste the link' : 'Their link'}</label>
          <textarea id='seelink' rows={4} value={link} autoComplete='off' autoCapitalize='off' spellCheck={false} placeholder={mode === 'pair' ? 'pearcare://pair?...' : LINK_HINT} onChange={(e) => setLink(e.target.value)} style={{ boxSizing: 'border-box', fontSize: 19, wordBreak: 'break-all', resize: 'none' }} />
        </>
      )}
      {step === 'pair' && (
        <>
          <h1>Link this phone</h1>
          <p>This phone becomes yours too: the same care log and the same reminders as your other phone.</p>
          <p className='muted'>Only use a code from your own phone. Keep both phones open and close together. Both then show a number to compare.</p>
          {linking && <p className='voice' style={{ textAlign: 'center' }}>Linking. Your care log is on its way...</p>}
        </>
      )}
      {step === 'name' && !isHelpText(link) && (
        <>
          <h1>What should they call you?</h1>
          <p>They see this name in their list of people who can see their day.</p>
          <input type='text' aria-label='Your name' value={name} autoComplete='off' placeholder='For example: Anna' onChange={(e) => setName(e.target.value)} />
          <p className='muted' style={{ marginTop: 16 }}>You can only see their day. You cannot change anything, and they can stop sharing at any time.</p>
        </>
      )}
      {step === 'name' && isHelpText(link) && (
        <>
          <h1>They asked you to help</h1>
          <p>What should they call you? They see this name when they decide.</p>
          <input type='text' aria-label='Your name' value={name} autoComplete='off' placeholder='For example: Ben' onChange={(e) => setName(e.target.value)} />
          <p className='muted' style={{ marginTop: 16 }}>Once they say yes, you see everything in their care log and can change it, such as marking pills taken. They can stop your help at any time.</p>
        </>
      )}
      {msg && <p className='banner'>{msg}</p>}
      <div className='foot'>
        {late
          ? <button className='btn' data-haptic='success' onClick={() => onJoined({ pair: true })}>Continue</button>
          : (
        <div className='pair'>
          <button className='btn secondary' disabled={linking} onClick={() => ((step === 'name' || step === 'pair') && !given ? setStep('link') : onBack())}>Back</button>
          {step === 'link'
            ? <button className='btn' disabled={!link.trim()} onClick={toName}>Next</button>
            : step === 'pair'
              ? <button className='btn' data-haptic='success' disabled={busy} onClick={pair}>{busy ? 'Linking...' : 'Link this phone'}</button>
              : <button className='btn' data-haptic='success' disabled={busy || !name.trim()} onClick={join}>{busy ? 'Opening...' : isHelpText(link) ? 'Ask to help' : 'See their day'}</button>}
        </div>
            )}
        <div className='btn plain' aria-hidden='true' style={{ visibility: 'hidden' }} />
      </div>
    </div>
  )
}
