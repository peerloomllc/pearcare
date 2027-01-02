// "Can help" (proposals/2026-11-29-sharing-slice.md step 4).
//   Owner side: the requests waiting for an answer (on Today and in Settings >
//   Sharing), the helper list with its invites and the invite panel.
//   Helper side: where each request stands, and the people they help in Settings
//   with "Remind me too".

import { useCallback, useEffect, useState } from 'react'
import { Check, QrCode, Trash } from '@phosphor-icons/react'
import { call, on, haptic, plainError } from './ipc.js'
import { BottomSheet, Toggle, RoundIcon, CardHead } from './components.jsx'
import { QrImage } from './Sharing.jsx'
import { clockWords } from './dates.js'

const untilWords = (ms) => {
  const d = new Date(ms)
  const today = new Date()
  const sameDay = d.toDateString() === today.toDateString()
  return (sameDay ? 'today' : 'tomorrow') + ' at ' + clockWords(ms)
}
const nameOf = (h) => h.name || h.label || 'Someone'
// "4 Dec": the quiet line when another of a helper's devices took over.
const dayMonth = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

// help:list (owner), kept current while shown.
export function useHelpers () {
  const [list, setList] = useState(null)
  const refresh = useCallback(async () => {
    setList(await call('help:list', {}).catch(() => []))
  }, [])
  useEffect(() => {
    refresh()
    const offs = ['help:changed', 'group:updated', 'app:active'].map((ev) => on(ev, refresh))
    const t = setInterval(refresh, 15_000)
    return () => { offs.forEach((f) => f()); clearInterval(t) }
  }, [refresh])
  return [list, refresh]
}

// help:mine (helper), kept current while shown. When one turns into
// "helping" or ends, onChange lets the app reload its profiles.
export function useMyHelp (onChange) {
  const [list, setList] = useState(null)
  const refresh = useCallback(async () => {
    const next = await call('help:mine', {}).catch(() => null)
    if (!next) return
    setList((cur) => {
      // A state change, or a care log that moved (a new id): the profile list
      // and the reminders change with it.
      const sig = (l) => JSON.stringify(l.map((x) => [x.groupId, x.state]))
      if (cur && sig(cur) !== sig(next)) {
        if (onChange) setTimeout(onChange, 0)
        call('shell:reminders:sync', {}).catch(() => {})
      }
      return next
    })
  }, [onChange])
  useEffect(() => {
    refresh()
    const offs = ['help:changed', 'group:updated', 'app:active', 'care:changed'].map((ev) => on(ev, refresh))
    const t = setInterval(refresh, 5_000)
    return () => { offs.forEach((f) => f()); clearInterval(t) }
  }, [refresh])
  return [list, refresh]
}

// Approve and Decline, side by side and the same size (DESIGN.md rule 6).
function Answer ({ h, onDone, disabled }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const act = async (method) => {
    setBusy(true)
    setErr('')
    try {
      await call(method, { inv: h.inv })
    } catch (e) {
      setBusy(false)
      setErr(plainError(e))
      return
    }
    setBusy(false)
    onDone && onDone(method)
  }
  return (
    <>
    {err && <p className='banner' role='alert'>{err}</p>}
    <div className='pair' style={{ marginTop: 12 }}>
      <button className='btn' data-haptic='success' disabled={busy || disabled} onClick={() => act('help:approve')}>Approve</button>
      <button className='btn secondary' disabled={busy || disabled} onClick={() => act('help:decline')}>Decline</button>
    </div>
    </>
  )
}

function WaitingCard ({ h, onDone, person }) {
  return (
    <section className='note' aria-label={nameOf(h) + ' wants to help'}>
      <p className='voice' style={{ margin: 0 }}>{nameOf(h)} wants to help.</p>
      {h.label && h.name && h.label !== h.name && <span className='due'>Invite made for {h.label}</span>}
      <span className='due'>If you approve, they see everything in {(person !== undefined ? (person ? person + "'s" : 'their') : 'your')} care log and can change it.</span>
      <Answer h={h} onDone={onDone} />
    </section>
  )
}

// Owner, on Today: the people waiting for an answer.
export function HelpRequests ({ person } = {}) {
  const [list, refresh] = useHelpers()
  const waiting = (list || []).filter((h) => h.state === 'waiting')
  if (!waiting.length) return null
  return <>{waiting.map((h) => <WaitingCard key={h.inv} h={h} person={person} onDone={refresh} />)}</>
}

function sendHelpInvite (link, person) {
  const what = person ? 'help me look after ' + person + ' with PearCare' : 'help me with PearCare'
  const text = 'I would like you to ' + what + '. Open this link on your phone within a day: ' + link
  return call('shell:share', { text, title: 'PearCare invite' }).catch(() => {})
}

// The invite on screen. When the person opens it, ask for the answer right
// here; after Approve say so and close by itself.
export function HelpInvite ({ invite, onDone, person }) {
  const who = invite.label || 'them'
  const [list, refresh] = useHelpers()
  const [approved, setApproved] = useState(false)
  const [ready, setReady] = useState(false)
  const me = (list || []).find((x) => x.inv === invite.inv)
  const waiting = Boolean(me && me.state === 'waiting')
  useEffect(() => {
    if (!waiting) { setReady(false); return undefined }
    setReady(false)
    const t = setTimeout(() => setReady(true), 1000)
    return () => clearTimeout(t)
  }, [waiting])
  useEffect(() => {
    if (!approved) return undefined
    haptic('success')
    const t = setTimeout(onDone, 4000)
    return () => clearTimeout(t)
  }, [approved])
  if (approved) {
    return (
      <div style={{ textAlign: 'center' }}>
        <div className='disc' style={{ width: 76, height: 76, margin: '8px auto 12px' }}><Check size={40} weight='bold' /></div>
        <p style={{ fontWeight: 700 }}>{me ? nameOf(me) : who} can help now.</p>
        <button className='btn' onClick={onDone}>Done</button>
      </div>
    )
  }
  if (waiting) {
    return (
      <>
        <p style={{ textAlign: 'center', fontWeight: 700 }}>{nameOf(me)} wants to help.</p>
        <p style={{ textAlign: 'center' }}>If you approve, they see everything in {(person !== undefined ? (person ? person + "'s" : 'their') : 'your')} care log and can change it.</p>
        <Answer h={me} disabled={!ready} onDone={(m) => { refresh(); if (m === 'help:approve') setApproved(true); else onDone() }} />
      </>
    )
  }
  return (
    <>
      <p style={{ textAlign: 'center' }}>Ask {who} to scan this with their phone camera, or send them the link. It works for one person, until {untilWords(invite.expiresAt)}.</p>
      <p style={{ textAlign: 'center' }}>Only send it to {who}: whoever has this link can read the care log.</p>
      <QrImage text={invite.link} />
      <button className='btn' onClick={() => sendHelpInvite(invite.link, person)}>Send the invite</button>
      <button className='btn plain' data-haptic='success' onClick={onDone}>Done</button>
    </>
  )
}

export function NewHelper ({ myName, onNamed, onMade, person }) {
  const [label, setLabel] = useState('')
  const askName = !String(myName || '').trim()
  const [me, setMe] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const make = async () => {
    if (askName && !me.trim()) return setMsg('Please type your first name, so they know who asked.')
    if (!label.trim()) return setMsg('Please type who this is for.')
    setBusy(true)
    try {
      if (askName) { await call('profile:update', { name: me.trim() }); onNamed && onNamed() }
      onMade(await call('help:create', { label }))
    } catch (e) { setMsg(plainError(e)) }
    setBusy(false)
  }
  return (
    <>
      <p className='banner' style={{ textAlign: 'center' }}>They will see everything in {(person !== undefined ? (person ? person + "'s" : 'their') : 'your')} care log and can change it.</p>
      <p className='muted'>{person !== undefined ? 'For example, they can mark a task done for ' + (person || 'them') + ' and change the plan.' : 'For example, they can mark your pills taken and change your plan.'} You approve them before they can.</p>
      {askName && (
        <>
          <label htmlFor='helpme'>Your first name</label>
          <input id='helpme' type='text' value={me} autoComplete='off' placeholder='For example: Rose' onChange={(e) => setMe(e.target.value)} />
        </>
      )}
      <label htmlFor='helpwho'>Who is this for?</label>
      <input id='helpwho' type='text' value={label} autoComplete='off' placeholder='For example: Ben' onChange={(e) => setLabel(e.target.value)} />
      {msg && <p className='banner'>{msg}</p>}
      <button className='btn' data-haptic='success' disabled={busy} onClick={make}>Make the invite</button>
    </>
  )
}

// "Stay connected in the background" (Android only, lib/keepConnected.ts).
// PearCare pauses when it is closed, so a helper's request or changes reach
// the owner only while it is open unless this is on.
function useKeepConnected () {
  const [info, setInfo] = useState(null)
  const refresh = useCallback(async () => { setInfo(await call('shell:keepConnected:get', {}).catch(() => null)) }, [])
  useEffect(() => {
    refresh()
    const offs = ['help:changed', 'app:active'].map((ev) => on(ev, refresh))
    return () => offs.forEach((f) => f())
  }, [refresh])
  const set = async (v) => { setInfo(await call('shell:keepConnected:set', { on: v }).catch(() => info)) }
  return [info, set]
}

const STAY_WHY = 'PearCare pauses when it is closed. To hear when someone asks to help, and to get their changes straight away, it needs to stay connected in the background. A small notification shows while it does, and it uses a little more battery.'

function StayConnectedRow ({ info, set }) {
  if (!info?.supported) return null
  return (
    <>
      <div className='setting-row'>
        <span>Stay connected in the background</span>
        <Toggle on={!!info.on} onChange={set} label='Stay connected in the background' />
      </div>
      <p className='muted'>{info.on
        ? (info.timedOut ? 'Android paused it for today. It starts again when you open PearCare.' : 'Your helpers\' changes and requests reach this phone even when PearCare is closed.')
        : 'Off: your helpers\' changes and requests arrive when you open PearCare.'}</p>
    </>
  )
}

function StayConnectedAsk ({ who, onYes, onNo }) {
  return (
    <>
      <p style={{ textAlign: 'center' }}>{STAY_WHY}</p>
      <p className='muted' style={{ textAlign: 'center' }}>You can change this later in Settings, Family.</p>
      <button className='btn' data-haptic='success' onClick={onYes}>Stay connected</button>
      <button className='btn secondary' onClick={onNo}>Not now</button>
    </>
  )
}

// Owner, in Settings > Sharing: helpers and invites.
export function HelperList ({ myName, onNamed, person }) {
  const [list, refresh] = useHelpers()
  const [sheet, setSheet] = useState(null) // null | { mode: 'new' } | { mode: 'stay', invite } | { mode: 'invite', invite }
  const [stay, setStay] = useKeepConnected()
  const [stopping, setStopping] = useState(null)
  const [moving, setMoving] = useState(false)
  const [stopErr, setStopErr] = useState('')
  const [cancelling, setCancelling] = useState(null)
  const close = () => { setSheet(null); refresh() }
  // Stop helping also moves the care log to a fresh private copy, which can
  // take a little while with a long history.
  const stop = async () => {
    const h = stopping
    setMoving(true)
    setStopErr('')
    try {
      await call('help:remove', { inv: h.inv })
    } catch (e) {
      setMoving(false)
      setStopErr(plainError(e))
      return
    }
    setMoving(false)
    setStopping(null)
    refresh()
  }
  return (
    <>
      <p className='muted'>{person !== undefined ? 'Helpers see everything and can change it, such as marking a task done for ' + (person || 'them') + '.' : 'Helpers see everything and can change it, such as marking your pills taken.'}</p>
      {(list || []).map((h) => (
        <div className='card' key={h.inv}>
          {h.state === 'waiting' && (
            <>
              <div style={{ fontWeight: 700 }}>{nameOf(h)} wants to help</div>
              <Answer h={h} onDone={refresh} />
            </>
          )}
          {h.state === 'helping' && (
            <>
              <CardHead title={nameOf(h)}>
                <RoundIcon icon={Trash} label={'Stop ' + nameOf(h) + ' helping'} tone='danger' onClick={() => { setStopErr(''); setStopping(h) }} />
              </CardHead>
              <div className='muted'>{h.devices > 1 ? 'Helping, ' + h.devices + ' devices' : 'Helping'}</div>
              {/* proposals/2026-12-04-removing-a-helper-device-from-another.md */}
              {h.replacedAt && <div className='muted'>They removed a device on {dayMonth(h.replacedAt)}. Another of their devices took over.</div>}
            </>
          )}
          {h.state === 'open' && (
            <>
              <CardHead title={h.label || 'Someone'}>
                <RoundIcon icon={QrCode} label={'Show the invite for ' + (h.label || 'them')} onClick={() => setSheet({ mode: 'invite', invite: h })} />
                <RoundIcon icon={Trash} label={'Cancel the invite for ' + (h.label || 'them')} tone='danger' onClick={() => setCancelling(h)} />
              </CardHead>
              <div className='muted'>Has not opened the invite yet. It works until {untilWords(h.expiresAt)}.</div>
            </>
          )}
          {h.state === 'left' && (
            <>
              <div style={{ fontWeight: 700 }}>{nameOf(h)} stopped helping</div>
              <div className='muted'>They left on their phone. PearCare moved your care log to a new one, so they see nothing new.</div>
              <button className='btn secondary' style={{ marginBottom: 0 }} onClick={async () => { await call('help:decline', { inv: h.inv }).catch(() => {}); refresh() }}>OK</button>
            </>
          )}
          {h.state === 'expired' && (
            <>
              <CardHead title={h.label || 'Someone'}>
                <RoundIcon icon={Trash} label={'Remove the invite for ' + (h.label || 'them')} tone='danger' onClick={async () => { await call('help:decline', { inv: h.inv }).catch(() => {}); refresh() }} />
              </CardHead>
              <div className='muted'>The invite ran out before they opened it.</div>
            </>
          )}
        </div>
      ))}
      <button className='btn secondary' onClick={() => setSheet({ mode: 'new' })}>Let someone help</button>
      <StayConnectedRow info={stay} set={setStay} />

      <BottomSheet open={!!sheet} onClose={close} title={sheet?.mode === 'invite' ? 'Invite ' + (sheet.invite.label || 'them') : sheet?.mode === 'stay' ? 'Stay connected?' : 'Let someone help'}>
        {sheet?.mode === 'new' && <NewHelper myName={myName} person={person} onNamed={onNamed} onMade={(made) => { refresh(); setSheet({ mode: stay?.supported && !stay.on ? 'stay' : 'invite', invite: made }) }} />}
        {sheet?.mode === 'stay' && <StayConnectedAsk who={sheet.invite.label} onYes={async () => { await setStay(true); setSheet({ mode: 'invite', invite: sheet.invite }) }} onNo={() => setSheet({ mode: 'invite', invite: sheet.invite })} />}
        {sheet?.mode === 'invite' && <HelpInvite invite={sheet.invite} person={person} onDone={close} />}
      </BottomSheet>

      <BottomSheet open={!!stopping} onClose={() => { if (!moving) setStopping(null) }} title={'Stop ' + (stopping ? nameOf(stopping) : 'them') + ' helping?'}>
        <p style={{ textAlign: 'center' }}>They can no longer change anything or see anything new. They keep what they already saw.</p>
        <p className='muted' style={{ textAlign: 'center' }}>PearCare moves your care log to a new one they cannot open. Anyone else who helps you moves with it.</p>
        {stopErr && <p className='banner' role='alert'>{stopErr}</p>}
        <button className='btn danger solid' data-haptic='warn' disabled={moving} onClick={stop}>{moving ? 'Moving the care log...' : 'Yes, stop'}</button>
        <button className='btn secondary' disabled={moving} onClick={() => setStopping(null)}>No, keep them</button>
      </BottomSheet>

      <BottomSheet open={!!cancelling} onClose={() => setCancelling(null)} title={'Cancel the invite for ' + (cancelling?.label || 'them') + '?'}>
        <p style={{ textAlign: 'center' }}>The link stops working. Whoever has it sees nothing new.</p>
        <button className='btn danger solid' data-haptic='warn' onClick={async () => { await call('help:decline', { inv: cancelling.inv }).catch(() => {}); setCancelling(null); refresh() }}>Yes, cancel it</button>
        <button className='btn secondary' onClick={() => setCancelling(null)}>No, keep it</button>
      </BottomSheet>
    </>
  )
}

// Helper, on Today: requests that are not "helping" yet, or have ended.
const ENDED = {
  declined: (n) => n + ' said no.',
  expired: () => 'This invite ran out before it reached their phone. Ask them for a new one.',
  used: () => 'Someone else already used this invite. Ask them for a new one.',
  gone: () => 'This invite was cancelled. Ask them for a new one.',
  removed: (n) => n + ' stopped your help. You can no longer change anything.',
  // The device you joined on was removed and no other device can take over.
  lost: (n) => 'The device you joined on was removed. To help ' + (n === 'They' ? 'them' : n) + ' again, ask them to stop your help and send you a new invite.',
}
// 'moving' is not shown: the old care log stays on screen until the new one
// is ready.
//   activeId  the profile Today shows. If it has ended here, Today's status is
//             out of date (it still says "Helping Rose"), so reload it.
export function MyHelpCards ({ onChange, activeId }) {
  const [list, refresh] = useMyHelp(onChange)
  // 'other' and 'other-pending': joined on another own device, which shows
  // these cards and their buttons itself.
  const shown = (list || []).filter((h) => h.state !== 'helping' && h.state !== 'moving' && h.state !== 'other' && h.state !== 'other-pending')
  const stale = !!activeId && shown.some((h) => h.groupId === activeId)
  useEffect(() => { if (stale && onChange) onChange() }, [stale])
  if (!shown.length) return null
  const remove = async (h) => {
    await call('help:leave', { groupId: h.groupId }).catch(() => {})
    await refresh()
    onChange && onChange()
  }
  return (
    <>
      {shown.map((h) => {
        const n = h.name || 'They'
        return (
          <section className='note' key={h.groupId} aria-label={h.state === 'waiting' ? 'Asking to help ' + (h.name || 'someone') : (h.name || 'Someone')}>
            {h.state === 'waiting' && (
              <>
                <p className='voice' style={{ margin: 0 }}>Waiting for {h.name || 'them'} to say yes.</p>
                <span className='due'>Both phones need to be online. This can take a minute.</span>
                <button className='btn plain' style={{ margin: 0 }} onClick={() => remove(h)}>Cancel my request</button>
              </>
            )}
            {h.state !== 'waiting' && (
              <>
                <p style={{ margin: 0 }}>{(ENDED[h.state] || ENDED.gone)(n)}</p>
                <button className='btn danger' data-haptic='warn' style={{ margin: 0 }} onClick={() => remove(h)}>Remove</button>
              </>
            )}
          </section>
        )
      })}
    </>
  )
}

// Helper, in Settings: the people they help, with "Remind me too".
export function PeopleIHelp ({ onChange }) {
  const [list, refresh] = useMyHelp(onChange)
  const [leaving, setLeaving] = useState(null)
  const [leaveBusy, setLeaveBusy] = useState(false)
  const [leaveErr, setLeaveErr] = useState('')
  const helping = (list || []).filter((h) => h.state === 'helping')
  // Helping from another own device: this one reads only, so no Remind me too
  // and no Stop helping here (proposals/2026-12-04-helping-follows-your-devices.md).
  const elsewhere = (list || []).filter((h) => h.state === 'other')
  if (!helping.length && !elsewhere.length) return null
  const setRemind = async (h, v) => {
    if (v) await call('shell:notifications:request', {}).catch(() => {})
    await call('remind:set', { id: h.id, on: v }).catch(() => {})
    await refresh()
    call('shell:reminders:sync', {}).catch(() => {})
    onChange && onChange()
  }
  const leave = async () => {
    const h = leaving
    if (!h || leaveBusy) return
    setLeaveBusy(true)
    setLeaveErr('')
    try {
      await call('help:leave', { groupId: h.groupId })
    } catch (e) {
      setLeaveErr(plainError(e))
      setLeaveBusy(false)
      return
    }
    setLeaveBusy(false)
    setLeaving(null)
    await refresh()
    call('shell:reminders:sync', {}).catch(() => {})
    onChange && onChange()
  }
  return (
    <>
      {helping.map((h) => (
        <div className='card' key={h.groupId}>
          <div style={{ fontWeight: 700 }}>{h.name || 'Someone'}</div>
          <div className='setting-row'>
            <span>Remind me too</span>
            <Toggle on={h.remind} onChange={(v) => setRemind(h, v)} label={'Remind me too, for ' + (h.name || 'them')} />
          </div>
          <p className='muted' style={{ marginTop: 0 }}>{h.remind ? 'This phone rings for their reminders too.' : 'Only their phone rings. Turn this on to get their reminders here too.'}</p>
          {/* Admitted through the device that joined: stopping is done there
              (proposals/2026-12-04-helper-linked-device-writes.md). */}
          {h.linked
            ? <p className='muted' style={{ marginBottom: 0 }}>You joined on your other device. To stop helping, use that one.</p>
            : <button className='btn plain' style={{ marginBottom: 0 }} onClick={() => { setLeaveErr(''); setLeaving(h) }}>Stop helping {h.name || 'them'}</button>}
        </div>
      ))}
      {elsewhere.map((h) => (
        <div className='card' key={h.groupId}>
          <div style={{ fontWeight: 700 }}>{h.name || 'Someone'}</div>
          <p className='muted' style={{ marginBottom: 0 }}>You help {h.name || 'them'} from your other device. Use that device to mark things for them or to stop helping.</p>
        </div>
      ))}
      <BottomSheet open={!!leaving} onClose={() => { if (!leaveBusy) setLeaving(null) }} title={'Stop helping ' + (leaving?.name || 'them') + '?'}>
        <p style={{ textAlign: 'center' }}>Their care log goes from this phone. To help again you need a new invite from them.</p>
        {leaveErr && <p className='banner' role='alert'>{leaveErr}</p>}
        <button className='btn danger solid' data-haptic='warn' disabled={leaveBusy || !leaving} onClick={leave}>{leaveBusy ? 'Stopping...' : 'Yes, stop'}</button>
        <button className='btn secondary' disabled={leaveBusy} onClick={() => setLeaving(null)}>No, keep helping</button>
      </BottomSheet>
    </>
  )
}
