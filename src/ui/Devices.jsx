// Settings > Your devices (sharing slice step 6): the person's own phones and
// tablets. Link another one with a QR (src/ownDevices.js, 10 minutes, one
// device), name this one, remove another and choose whether this one rings.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, PencilSimple, Trash } from '@phosphor-icons/react'
import { call, on, haptic, plainError } from './ipc.js'
import { BottomSheet, Toggle, RoundIcon, CardHead } from './components.jsx'
import { QrImage } from './Sharing.jsx'
import { MONO } from './theme.js'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayWords = (ms) => { const d = new Date(ms); return d.getDate() + ' ' + MONTHS[d.getMonth()] }
// Every device names itself after its model when it has no name (see
// nameSelfOnce), so names normally show. Until that row arrives, fall back to
// when it was linked, so two unnamed devices can still be told apart.
const nameOf = (d) => d.name || (d.self ? 'This phone' : (d.linkedAt ? 'Phone or tablet linked ' + dayWords(d.linkedAt) : 'Another phone or tablet'))

// Give this device its model as a name if it has none. Done only once the list
// shows the name: a phone on the welcome screen is in the list too (as itself),
// and a name saved then goes to a personal base that linking replaces, so a
// newly linked phone stayed unnamed until a restart. A save is retried at most
// every 30 s while the name has not shown up.
let _named = false
let _savedAt = 0
let _busy = false
export async function nameSelfOnce () {
  if (_named || _busy || Date.now() - _savedAt < 30000) return
  _busy = true
  try {
    const list = await call('device:list', {}).catch(() => null)
    const me = Array.isArray(list) ? list.find((d) => d.self) : null
    if (!me) return
    if (me.name || me.removed) { _named = true; return }
    const r = await call('shell:deviceModel', {}).catch(() => null)
    if (!r || !r.model) return
    const res = await call('device:setNickname', { nickname: r.model }).catch(() => null)
    if (res?.ok) _savedAt = Date.now()
  } finally { _busy = false }
}
const minutesLeft = (ms) => Math.max(0, Math.ceil((ms - Date.now()) / 60000))

function useDevices () {
  const [list, setList] = useState(null)
  const refresh = useCallback(async () => {
    setList(await call('device:list', {}).catch(() => null))
  }, [])
  useEffect(() => {
    refresh()
    const offs = ['care:changed', 'paired', 'app:active'].map((ev) => on(ev, refresh))
    return () => offs.forEach((f) => f())
  }, [refresh])
  return [list, refresh]
}

// The QR for the other device. Asks first: the other device becomes this
// person's, so the warning comes before the code.
function LinkSheet ({ onDone }) {
  const [code, setCode] = useState(null)
  const [msg, setMsg] = useState('')
  const [linked, setLinked] = useState(false)
  const linkedRef = useRef(false)
  const [showText, setShowText] = useState(false)
  const [, setTick] = useState(0)

  useEffect(() => {
    const offs = [
      on('paired', () => { linkedRef.current = true; setLinked(true); haptic('success') }),
      // LinkConfirm says why. The code no longer works, so back to "Show the code".
      on('pairingFailed', () => setCode(null)),
    ]
    const t = setInterval(() => setTick((n) => n + 1), 15_000)
    return () => { offs.forEach((f) => f()); clearInterval(t); if (!linkedRef.current) call('device:cancelPairing', {}).catch(() => {}) }
  }, [])

  const show = async () => {
    setMsg('')
    try { setCode(await call('device:startPairing', {})) } catch (e) { setMsg(plainError(e)) }
  }

  if (linked) {
    return (
      <div style={{ textAlign: 'center' }}>
        <div className='disc' style={{ width: 76, height: 76, margin: '8px auto 12px' }}><Check size={40} weight='bold' /></div>
        <p style={{ fontWeight: 700 }}>Linked.</p>
        <p>Your other device is getting your care log now. Keep both open for a minute.</p>
        <button className='btn' onClick={onDone}>Done</button>
      </div>
    )
  }
  const expired = code && code.expiresAt <= Date.now()
  if (!code || expired) {
    return (
      <>
        <p style={{ textAlign: 'center' }}>The other phone or tablet becomes yours: the same care log and the same reminders as this phone. Only link your own devices.</p>
        {expired && <p className='banner'>That code ran out. Make a new one.</p>}
        {msg && <p className='banner'>{msg}</p>}
        <button className='btn' onClick={show}>Show the code</button>
        <button className='btn secondary' onClick={onDone}>Not now</button>
      </>
    )
  }
  const left = minutesLeft(code.expiresAt)
  return (
    <>
      <p style={{ textAlign: 'center' }}>Open PearCare on the other device, tap <b>I already use PearCare on another phone</b> and scan this code. Both then show a number to compare.</p>
      <QrImage text={code.url} />
      <p className='muted' style={{ textAlign: 'center' }}>It works for {left} more {left === 1 ? 'minute' : 'minutes'}, for one device. Do not send it to anyone.</p>
      {msg && <p className='banner'>{msg}</p>}
      {!showText && <button className='btn plain' onClick={() => setShowText(true)}>The other device cannot scan</button>}
      {showText && (
        <>
          <p className='muted' style={{ textAlign: 'center' }}>Type or paste this on the other device instead.</p>
          <div style={{ fontFamily: MONO, fontSize: 19, wordBreak: 'break-all', userSelect: 'text', WebkitUserSelect: 'text', padding: 12, border: '1px solid var(--color-border)', borderRadius: 10 }}>{code.url}</div>
        </>
      )}
      <button className='btn secondary' onClick={onDone}>Cancel</button>
    </>
  )
}

export default function YourDevices ({ status, reload }) {
  const [list, refresh] = useDevices()
  const [linking, setLinking] = useState(false)
  const [removing, setRemoving] = useState(null)
  const [renaming, setRenaming] = useState(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  // A removal can wait up to 20 s for a device that has not finished joining
  // (device-link 0.4.0), so after a few seconds say why it is still going.
  const [slow, setSlow] = useState(false)
  const [msg, setMsg] = useState('')
  const [note, setNote] = useState('')
  const rings = status?.ownRemind !== false

  const remove = async () => {
    const d = removing
    setBusy(true)
    setMsg('')
    setSlow(false)
    const slowTimer = setTimeout(() => setSlow(true), 4000)
    try {
      const res = await call('device:remove', { pubkey: d.pubkey })
      setRemoving(null)
      // Removed, but the others could not move to a fresh copy (one of them runs
      // an older PearCare): it still receives new entries until they can.
      setNote(res && res.personal && !res.personalMoved
        ? 'Removed. It can no longer change anything, but it can still receive new entries until your other devices have the newest PearCare. Update them, then remove it again.'
        : '')
    } catch (e) { setMsg(plainError(e)) }
    clearTimeout(slowTimer)
    setSlow(false)
    setBusy(false)
    refresh()
  }
  const saveName = async () => {
    if (busy) return
    setBusy(true)
    setMsg('')
    try {
      await call('device:setNickname', { nickname: name })
      setRenaming(null)
    } catch (e) {
      setMsg(plainError(e))
    }
    setBusy(false)
    refresh()
  }
  const setRing = async (on) => {
    await call('remind:set', { id: status.profileId, on }).catch(() => {})
    await reload()
    call('shell:reminders:sync', {}).catch(() => {})
  }

  return (
    <>
      <p className='muted'>Use PearCare on your own phone and tablet. They share one care log and stay in step.</p>
      {list && list.length === 1 && <p id='only-phone'><b>PearCare is only on this phone.</b> If it gets lost or breaks, the medicines and the care log are gone. Link a second phone or tablet and both have everything, or make a backup in Settings, Backup.</p>}
      <p className='muted'>Getting a new phone? Link it here before you clear the old one.</p>
      {(list || []).map((d) => (
        <div className='card' key={d.pubkey}>
          <CardHead title={nameOf(d)}>
            {d.self && !d.removed && <RoundIcon icon={PencilSimple} label='Name this phone' onClick={() => { setMsg(''); setName(d.name || ''); setRenaming(d) }} />}
            {!d.self && <RoundIcon icon={Trash} label='Remove this device' tone='danger' onClick={() => { setMsg(''); setRemoving(d) }} />}
          </CardHead>
          {d.self && d.name && <div className='muted'>This phone</div>}
          {!d.self && d.linkedAt && d.name && <div className='muted'>Linked {dayWords(d.linkedAt)}</div>}
          {d.self && d.removed && <div className='muted'>Removed from your PearCare on another device. It can no longer change anything.</div>}
        </div>
      ))}
      <div className='setting-row'>
        <span>Ring on this phone</span>
        <Toggle on={rings} onChange={setRing} label='Ring on this phone' />
      </div>
      {!rings && <p className='muted'>Your other devices still ring. Marking a pill on any of them marks it on all.</p>}
      {note && <p className='banner'>{note}</p>}
      <button className='btn secondary' onClick={() => setLinking(true)}>Link another phone or tablet</button>

      <BottomSheet open={linking} onClose={() => { setLinking(false); refresh() }} title='Link another phone or tablet'>
        {linking && <LinkSheet onDone={() => { setLinking(false); refresh() }} />}
      </BottomSheet>

      <BottomSheet open={!!renaming} onClose={() => { if (!busy) setRenaming(null) }} title='Name this phone'>
        <input type='text' aria-label='Name of this phone' value={name} autoComplete='off' placeholder='For example: Kitchen tablet' onChange={(e) => setName(e.target.value)} />
        {msg && <p className='banner' role='alert'>{msg}</p>}
        <button className='btn' data-haptic='success' disabled={busy} onClick={saveName}>{busy ? 'Saving...' : 'Save'}</button>
      </BottomSheet>

      <BottomSheet open={!!removing} onClose={() => { if (!busy) setRemoving(null) }} title={removing && removing.name ? 'Remove ' + removing.name + '?' : 'Remove this device?'}>
        <p style={{ textAlign: 'center' }}>It can no longer change anything or see anything new. It keeps what is already on it. PearCare moves your care log to a new one it cannot open.</p>
        <p className='muted' style={{ textAlign: 'center' }}>Family's shares are not changed. To close one to that phone, stop it and share again in Settings, Family. To link the phone again later, clear PearCare's data on it first.</p>
        {msg && <p className='banner'>{msg}</p>}
        {busy && slow && <p className='muted' style={{ textAlign: 'center' }}>Waiting for your other devices to catch up. This can take up to half a minute.</p>}
        <button className='btn danger solid' data-haptic='warn' disabled={busy} onClick={remove}>{busy ? 'Moving the care log...' : 'Yes, remove it'}</button>
        <button className='btn secondary' disabled={busy} onClick={() => setRemoving(null)}>No, keep it</button>
      </BottomSheet>
    </>
  )
}
