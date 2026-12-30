// Settings > Sharing, owner side of "Can see" (proposals/2026-11-29-sharing-slice.md
// step 1). Make an invite for one person, show it as a QR and send it with the
// phone's share sheet; list current shares with "Stop sharing".

import { useCallback, useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { call, on, haptic, plainError } from './ipc.js'
import { Check, QrCode, Trash } from '@phosphor-icons/react'
import { BottomSheet, Toggle, RoundIcon, CardHead } from './components.jsx'
import { useSeeders } from './Seeder.jsx'
import { radius as r } from './theme.js'
import { todayYmd } from './dates.js'


const SCOPES = [
  { id: 'pills', label: 'Pills, without names', sample: '"Morning pills: taken at 8:05"' },
  { id: 'pills-named', label: 'Pills, with names', sample: '"Heart pill: taken at 8:05"' },
  { id: 'daily', label: 'My whole day', sample: '"Morning pills: taken. Movement: done."' },
]
// The same choices worded for someone looked after: "given", "their whole day",
// and "medicine" for a pet or a child.
function scopesFor (person, kind) {
  if (person === undefined) return SCOPES
  const med = kind === 'pet' || kind === 'child'
  const noun = med ? 'Medicine' : 'Pills'
  const whose = person ? person + "'s" : 'Their'
  return [
    { id: 'pills', label: noun + ', without names', sample: '"' + (med ? 'Morning medicine' : 'Morning pills') + ': given at 8:05"' },
    { id: 'pills-named', label: noun + ', with names', sample: '"' + (med ? 'Joint tablet' : 'Heart pill') + ': given at 8:05"' },
    { id: 'daily', label: whose + ' whole day', sample: '"' + (med ? 'Morning medicine' : 'Morning pills') + ': given. ' + (kind === 'pet' ? 'Walk' : 'Lunch') + ': done."' },
  ]
}
const scopeWords = (s, person, kind) => (scopesFor(person, kind).find((x) => x.id === s.scope)?.label || '') + (s.scope === 'daily' && s.names ? ', with names' : '')

// Who opened the link, by the name they typed. Several devices with the same
// name count as one person.
function whoJoined (viewers) {
  const byName = new Map()
  for (const v of viewers || []) byName.set(v.name, (byName.get(v.name) || 0) + 1)
  return [...byName].map(([name, n]) => (name || 'someone without a name') + (n > 1 ? ' (' + n + ' devices)' : ''))
}
function joinedWords (people) {
  if (!people.length) return 'Has not joined yet'
  if (people.length === 1) return 'Joined: ' + people[0]
  return people.length + ' people have joined: ' + people.slice(0, -1).join(', ') + ' and ' + people[people.length - 1]
}

// QR of the invite, on a white box so it scans in dark mode (PearList's QrImage).
export function QrImage ({ text, size = 220 }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    let alive = true
    QRCode.toString(text || '', { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
      .then((svg) => { if (alive) setUrl('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)) }).catch(() => {})
    return () => { alive = false }
  }, [text])
  return (
    <div style={{ width: size, height: size, background: '#fff', borderRadius: r.md, padding: 10, boxSizing: 'content-box', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '8px auto' }}>
      {url ? <img src={url} width={size} height={size} alt='Invite QR code' /> : null}
    </div>
  )
}

function sendInvite (link, person) {
  const whose = person ? person + "'s day" : 'my day'
  const text = 'I would like you to see ' + whose + ' in PearCare. Open this link on your phone: ' + link
  return call('shell:share', { text, title: 'PearCare invite' }).catch(() => {})
}

// While the invite is on screen, watch for the person joining: then say so and
// close by itself (found on the TCL 2026-11-29: the QR stayed up after the
// family member had joined).
export function Invite ({ share, onDone, person }) {
  const who = share.label || 'them'
  const [joined, setJoined] = useState(null)
  useEffect(() => {
    let alive = true
    let before = null
    const check = async () => {
      const list = await call('share:list', {}).catch(() => null)
      const me = Array.isArray(list) ? list.find((x) => x.shareId === share.shareId) : null
      if (!alive || !me) return
      if (!before) { before = new Set(me.viewers.map((v) => v.pubkey)); return }
      const added = me.viewers.find((v) => !before.has(v.pubkey))
      if (added) {
        setJoined(added.name || who)
        haptic('success')
        setTimeout(() => { if (alive) onDone() }, 4000)
      }
    }
    check()
    const off = on('group:updated', check)
    const t = setInterval(check, 3000)
    return () => { alive = false; off(); clearInterval(t) }
  }, [share.shareId])
  if (joined) {
    return (
      <div style={{ textAlign: 'center' }}>
        <div className='disc' style={{ width: 76, height: 76, margin: '8px auto 12px' }}><Check size={40} weight='bold' /></div>
        <p style={{ fontWeight: 700 }}>{joined} has joined.</p>
        <p>They can see {person !== undefined ? (person ? person + "'s" : 'their') : 'your'} day now.</p>
        <button className='btn' onClick={onDone}>Done</button>
      </div>
    )
  }
  return (
    <>
      <p style={{ textAlign: 'center' }}>Ask {who} to scan this with their phone camera, or send them the link.</p>
      <p style={{ textAlign: 'center' }}>Only send it to {who}: whoever has this link can see {person !== undefined ? (person ? person + "'s" : 'their') : 'your'} day until you stop sharing.</p>
      <QrImage text={share.link} />
      <button className='btn' onClick={() => sendInvite(share.link, person)}>Send the invite</button>
      <button className='btn plain' data-haptic='success' onClick={onDone}>Done</button>
    </>
  )
}

export function NewShare ({ myName, onNamed, onMade, person, kind }) {
  const alertWords = 'Tell them if ' + ((kind === 'pet' || kind === 'child') && person !== undefined ? 'a medicine' : 'a pill') + ' is not marked'
  const [label, setLabel] = useState('')
  // Without a first name the family member's card says "Someone", so ask for
  // it here when the person skipped it in setup. Saved to the profile.
  const askName = !String(myName || '').trim()
  const [me, setMe] = useState('')
  const [scope, setScope] = useState('pills')
  const [names, setNames] = useState(false)
  const [alerts, setAlerts] = useState(false)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  const make = async () => {
    if (askName && !me.trim()) return setMsg('Please type your first name, so they know whose day it is.')
    if (!label.trim()) return setMsg('Please type who this is for.')
    setBusy(true)
    try {
      if (askName) { await call('profile:update', { name: me.trim() }); onNamed && onNamed() }
      const r = await call('share:create', { scope, names: scope === 'daily' && names, alerts: alerts ? { graceMinutes: 120 } : null, label, date: todayYmd(), tz: new Date().getTimezoneOffset() })
      onMade(r)
    } catch (e) { setMsg(plainError(e)) }
    setBusy(false)
  }

  return (
    <>
      {askName && (
        <>
          <label htmlFor='shareme'>Your first name</label>
          <input id='shareme' type='text' value={me} autoComplete='off' placeholder='For example: Rose' onChange={(e) => setMe(e.target.value)} />
          <p className='muted' style={{ marginTop: 4 }}>They see it on your card. You can change it later in Settings, Family.</p>
        </>
      )}
      <label htmlFor='sharewho'>Who is this for?</label>
      <input id='sharewho' type='text' value={label} autoComplete='off' placeholder='For example: Anna' onChange={(e) => setLabel(e.target.value)} />
      <label>What can they see?</label>
      {scopesFor(person, kind).map((s) => (
        <button key={s.id} className={'choice' + (scope === s.id ? ' on' : '')} role='radio' aria-checked={scope === s.id} onClick={() => setScope(s.id)}>
          <span className='body'>{s.label}<span className='sub'>{s.sample}</span></span>
          {scope === s.id && <Check size={28} weight='bold' aria-hidden='true' />}
        </button>
      ))}
      {scope === 'daily' && (
        <div className='setting-row'>
          <span>Show pill names</span>
          <Toggle on={names} onChange={setNames} label='Show pill names' />
        </div>
      )}
      <div className='setting-row'>
        <span>{alertWords}</span>
        <Toggle on={alerts} onChange={setAlerts} label={alertWords} />
      </div>
      {alerts && <p className='muted'>Their phone tells them if a pill is still not marked 2 hours after its time. If they do not open PearCare for two days, it asks them once a day to check, for two weeks.</p>}
      <p className='muted'>They never see {person ? 'the' : 'your'} plan, notes or weight, and they cannot change anything.</p>
      {msg && <p className='banner'>{msg}</p>}
      <button className='btn' data-haptic='success' disabled={busy} onClick={make}>Make the invite</button>
    </>
  )
}

// `person`: the name of someone this person looks after (kind 'other'), so
// the words are about them; undefined for one's own profile.
export default function Sharing ({ myName = '', onNamed, person, kind }) {
  const whose = person !== undefined ? (person ? person + "'s" : 'their') + ' day' : 'my day'
  const [shares, setShares] = useState([])
  const [sheet, setSheet] = useState(null) // null | { mode: 'new' } | { mode: 'invite', share }
  const [stopping, setStopping] = useState(null)
  const [stopErr, setStopErr] = useState('')
  const [seederList] = useSeeders()
  const hasSeeder = (seederList || []).some((x) => x.inUse)
  const setSeeder = async (s, onOff) => { await call('seeder:share:set', { shareId: s.shareId, on: onOff }).catch(() => {}); refresh() }

  const refresh = useCallback(async () => {
    setShares(await call('share:list', {}).catch(() => []))
  }, [])
  useEffect(() => {
    refresh()
    const offs = ['group:updated', 'app:active'].map((ev) => on(ev, refresh))
    return () => offs.forEach((f) => f())
  }, [refresh])

  const active = shares.filter((s) => !s.revoked)
  const [stopBusy, setStopBusy] = useState(false)
  const [againBusy, setAgainBusy] = useState(null)
  const [againErr, setAgainErr] = useState('')
  const stop = async () => {
    const s = stopping
    if (!s || stopBusy) return
    setStopBusy(true)
    setStopErr('')
    try {
      await call('share:revoke', { shareId: s.shareId })
    } catch (e) {
      setStopErr(plainError(e))
      setStopBusy(false)
      return
    }
    setStopBusy(false)
    setStopping(null)
    refresh()
  }

  return (
    <>
      <p className='muted'>{person !== undefined ? 'Family can see if ' + (person ? person + "'s" : 'their') + ((kind === 'pet' || kind === 'child') ? ' medicine was' : ' pills were') + ' given. They cannot change anything.' : 'Family can see if you took your pills. They cannot change anything.'}</p>
      {active.map((s) => (
        <div className='card' key={s.shareId}>
          <CardHead title={s.label || 'Someone'}>
            <RoundIcon icon={QrCode} label={'Invite ' + (s.label || 'them') + ' again'} onClick={() => setSheet({ mode: 'invite', share: s })} />
            <RoundIcon icon={Trash} label={'Stop sharing with ' + (s.label || 'them')} tone='danger' onClick={() => { setStopErr(''); setStopping(s) }} />
          </CardHead>
          <div className='muted'>{scopeWords(s, person, kind)}</div>
          <div className='muted'>{joinedWords(whoJoined(s.viewers))}{s.alerts ? '. Told if a pill is not marked' : ''}</div>
          {whoJoined(s.viewers).length > 1 && <p className='muted'>Should someone here not see this? Stop sharing, then invite the others again.</p>}
          {hasSeeder && (
            <div className='toggle-row'>
              <span>Updates through your seeder, even when your phone is off</span>
              <Toggle on={!!s.seeder} onChange={() => setSeeder(s, !s.seeder)} label={'Use the seeder for ' + (s.label || 'them')} />
            </div>
          )}
          {s.stuck && (
            <>
              <p className='banner' style={{ marginTop: 12 }}>{(s.label || 'Their') + (s.label ? "'s" : '')} view is not updating. A phone that was removed or cleared left it waiting.</p>
              {againErr && <p className='banner' role='alert'>{againErr}</p>}
              <button className='btn' disabled={againBusy === s.shareId} onClick={async () => {
                if (againBusy) return
                setAgainBusy(s.shareId)
                setAgainErr('')
                try {
                  const made = await call('share:again', { shareId: s.shareId, date: todayYmd() })
                  refresh()
                  if (made) setSheet({ mode: 'invite', share: made })
                } catch (e) {
                  setAgainErr(plainError(e))
                } finally {
                  setAgainBusy(null)
                }
              }}>{againBusy === s.shareId ? 'Making link...' : 'Share again'}</button>
              <p className='muted' style={{ textAlign: 'center' }}>Makes a new link for {s.label || 'them'} to open.</p>
            </>
          )}
        </div>
      ))}
      <button className='btn secondary' onClick={() => setSheet({ mode: 'new' })}>Let someone see {whose}</button>

      <BottomSheet open={!!sheet} onClose={() => { setSheet(null); refresh() }} title={sheet?.mode === 'invite' ? 'Invite ' + (sheet.share.label || 'them') : 'Let someone see ' + whose}>
        {sheet?.mode === 'new' && <NewShare myName={myName} person={person} kind={kind} onNamed={onNamed} onMade={(made) => { refresh(); setSheet({ mode: 'invite', share: made }) }} />}
        {sheet?.mode === 'invite' && <Invite share={sheet.share} person={person} onDone={() => { setSheet(null); refresh() }} />}
      </BottomSheet>

      <BottomSheet open={!!stopping} onClose={() => { if (!stopBusy) setStopping(null) }} title={'Stop sharing with ' + (stopping?.label || 'them') + '?'}>
        <p style={{ textAlign: 'center' }}>They will not get any more updates. They keep what they already saw.</p>
        {stopErr && <p className='banner' role='alert'>{stopErr}</p>}
        <button className='btn danger solid' data-haptic='warn' disabled={stopBusy || !stopping} onClick={stop}>{stopBusy ? 'Stopping...' : 'Yes, stop sharing'}</button>
        <button className='btn secondary' disabled={stopBusy} onClick={() => setStopping(null)}>No, keep sharing</button>
      </BottomSheet>
    </>
  )
}
