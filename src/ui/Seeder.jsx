// Settings > Connection: "Connect anywhere" (the relay switch,
// proposals/2026-11-30-blind-relay-adoption.md) and the opt-in PeerLoom Seeder (wire protocol section 9,
// src/seeders.js; same flow as PearPetal's). Off until the person adds one:
// a plain warning first (with the switch for showing PearCare's name), then
// the seeder's QR code or its link. Each seeder can be stopped (it is asked to
// delete what it holds after 7 days).

import { useCallback, useEffect, useState } from 'react'
import { Trash } from '@phosphor-icons/react'
import { call, on, plainError } from './ipc.js'
import { BottomSheet, Toggle, RoundIcon, CardHead } from './components.jsx'
import Scanner from './Scanner.jsx'

const WARNING = 'A seeder can never read your care logs or what you share. Whoever runs it can see that your logs exist and when they grow, which shows roughly when you mark things, and the internet addresses of your phones when they connect. Add only a seeder you run or trust.'

export function useSeeders () {
  const [list, setList] = useState(null)
  const refresh = useCallback(async () => { setList(await call('seeder:list', {}).catch(() => [])) }, [])
  useEffect(() => {
    refresh()
    const offs = ['care:changed', 'app:active'].map((ev) => on(ev, refresh))
    return () => offs.forEach((f) => f())
  }, [refresh])
  return [list, refresh]
}

function errorWords (e) {
  const m = String((e && e.message) || e || '')
  if (/link|parse|invalid|pairing code/i.test(m)) return 'That is not a seeder code. Open "Add a phone" on the seeder and try its new code.'
  return 'Could not reach the seeder. Check it is on and showing its code, then try again.'
}

// "Connect anywhere": on by default. Off means direct connections only.
function ConnectAnywhere () {
  const [useRelay, setUseRelay] = useState(null)
  useEffect(() => { call('relay:get', {}).then((r) => setUseRelay(!!r?.useRelay)).catch(() => setUseRelay(true)) }, [])
  const flip = async () => {
    const next = !useRelay
    setUseRelay(next)
    try { await call('relay:set', { on: next }) }
    catch { setUseRelay(!next) }
  }
  return (
    <>
      <div className='toggle-row'>
        <span>Connect anywhere</span>
        <Toggle on={!!useRelay} onChange={flip} label='Connect anywhere' disabled={useRelay === null} />
      </div>
      <p className='muted'>Your phones normally connect straight to each other. Some networks block that, and then nothing reaches your family or helpers. With this on, PearCare sends the locked data through a PeerLoom relay instead. The relay cannot read anything and keeps nothing. It only sees that two devices are talking and how much data passed. With this off, your phones only connect directly.</p>
    </>
  )
}

export default function SeederSection () {
  const [list, refresh] = useSeeders()
  const [sheet, setSheet] = useState(null) // null | 'warn' | 'busy' | { done } | { error }
  const [showName, setShowName] = useState(true)
  const [link, setLink] = useState('')
  const [scanning, setScanning] = useState(false)
  const [stopping, setStopping] = useState(null)
  const [stopErr, setStopErr] = useState('')

  const pair = async (text) => {
    setSheet('busy')
    try {
      await call('seeder:pair', { link: String(text || '').trim(), showName })
      setLink('')
      setSheet({ done: true })
    } catch (e) { setSheet({ error: errorWords(e) }) }
    refresh()
  }
  const [stopBusy, setStopBusy] = useState(false)
  const stop = async () => {
    const s = stopping
    if (!s || stopBusy) return
    setStopBusy(true)
    setStopErr('')
    try {
      await call('seeder:stop', { seederKey: s.seederKey })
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
      <ConnectAnywhere />
      <label>Seeder</label>
      <p className='muted'>A PeerLoom Seeder is a small computer that stays on, run by you or someone you trust. It keeps a locked copy of your care logs, so helpers and family get updates while your phone is off. It cannot bring your care logs back if you lose this phone, a backup can. Off unless you add one.</p>
      {(list || []).map((s) => (
        <div className='card' key={s.seederKey}>
          <CardHead title={list.length > 1 ? 'Seeder ' + (list.indexOf(s) + 1) : 'Your seeder'}>
            <RoundIcon icon={Trash} label='Stop using this seeder' tone='danger' onClick={() => { setStopErr(''); setStopping(s) }} />
          </CardHead>
          <div className='muted'>{s.paired ? 'Keeps your phones in step when they are not online together' : 'Added on another of your phones'}</div>
        </div>
      ))}
      <button className='btn secondary' onClick={() => { setLink(''); setSheet('warn') }}>Add a seeder</button>
      <button className='btn plain' onClick={() => call('shell:openUrl', { url: 'https://peerloomllc.com/seeder' }).catch(() => {})}>Get PeerLoom Seeder</button>

      <BottomSheet open={!!sheet} onClose={() => { if (sheet !== 'busy') setSheet(null) }} title={sheet && sheet.done ? 'Seeder added' : sheet && sheet.error ? 'Not added' : 'Add a seeder'}>
        {sheet === 'warn' && (
          <>
            <p style={{ textAlign: 'center' }}>{WARNING}</p>
            <div className='toggle-row'>
              <span>Show PearCare's name on the seeder. Turn it off if someone else runs it.</span>
              <Toggle on={showName} onChange={() => setShowName(!showName)} label="Show PearCare's name on the seeder" />
            </div>
            <button className='btn' onClick={() => { setSheet(null); setScanning(true) }}>Scan the seeder's code</button>
            <label htmlFor='seeder-link'>Or paste its link</label>
            <input id='seeder-link' type='text' value={link} autoComplete='off' placeholder='peerloom://seeder?...' onChange={(e) => setLink(e.target.value)} />
            <button className='btn secondary' disabled={!link.trim()} onClick={() => pair(link)}>Add with this link</button>
          </>
        )}
        {sheet === 'busy' && <p className='muted' style={{ textAlign: 'center' }}>Talking to the seeder. This can take a minute or two.</p>}
        {sheet && sheet.done && (
          <>
            <p style={{ textAlign: 'center' }}>It now keeps your phones, helpers and family in step when they are not online together. It cannot bring your care logs back if you lose this phone, a backup can (Settings, Backup).</p>
            <button className='btn' onClick={() => setSheet(null)}>Done</button>
          </>
        )}
        {sheet && sheet.error && (
          <>
            <p style={{ textAlign: 'center' }}>{sheet.error}</p>
            <button className='btn' onClick={() => setSheet('warn')}>Try again</button>
          </>
        )}
      </BottomSheet>

      <Scanner open={scanning} onClose={() => setScanning(false)} onDecode={(txt) => { setScanning(false); pair(txt) }} />

      <BottomSheet open={!!stopping} onClose={() => { if (!stopBusy) setStopping(null) }} title='Stop using this seeder?'>
        <p style={{ textAlign: 'center' }}>Your phones stop using it, and it is asked to delete what it holds in 7 days.</p>
        {stopErr && <p className='banner' role='alert'>{stopErr}</p>}
        <button className='btn danger solid' data-haptic='warn' disabled={stopBusy || !stopping} onClick={stop}>{stopBusy ? 'Stopping...' : 'Yes, stop using it'}</button>
        <button className='btn secondary' disabled={stopBusy} onClick={() => setStopping(null)}>No, keep it</button>
      </BottomSheet>
    </>
  )
}
