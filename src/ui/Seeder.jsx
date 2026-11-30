// Settings > Seeder: the opt-in PeerLoom Seeder (wire protocol section 9,
// src/seeders.js; same flow as PearPetal's). Off until the person adds one:
// a plain warning first (with the switch for showing PearCare's name), then
// the seeder's QR code or its link. Each seeder can be stopped (it is asked to
// delete what it holds after 7 days).

import { useCallback, useEffect, useState } from 'react'
import { Trash } from '@phosphor-icons/react'
import { call, on } from './ipc.js'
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

export default function SeederSection () {
  const [list, refresh] = useSeeders()
  const [sheet, setSheet] = useState(null) // null | 'warn' | 'busy' | { done } | { error }
  const [showName, setShowName] = useState(true)
  const [link, setLink] = useState('')
  const [scanning, setScanning] = useState(false)
  const [stopping, setStopping] = useState(null)

  const pair = async (text) => {
    setSheet('busy')
    try {
      await call('seeder:pair', { link: String(text || '').trim(), showName })
      setLink('')
      setSheet({ done: true })
    } catch (e) { setSheet({ error: errorWords(e) }) }
    refresh()
  }
  const stop = async () => {
    const s = stopping
    setStopping(null)
    await call('seeder:stop', { seederKey: s.seederKey }).catch(() => {})
    refresh()
  }

  return (
    <>
      <p className='muted'>A PeerLoom Seeder is a small computer that stays on, run by you or someone you trust. It keeps a locked copy of your care logs, so helpers and family get updates while your phone is off. Off unless you add one.</p>
      {(list || []).map((s) => (
        <div className='card' key={s.seederKey}>
          <CardHead title={'Seeder ' + s.seederKey.slice(0, 8)}>
            <RoundIcon icon={Trash} label='Stop using this seeder' tone='danger' onClick={() => setStopping(s)} />
          </CardHead>
          <div className='muted'>{s.paired ? 'Backs up your care logs' : 'Added on another of your phones'}</div>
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
            <p style={{ textAlign: 'center' }}>Your care logs now back up to it, on this phone and your other phones.</p>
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

      <BottomSheet open={!!stopping} onClose={() => setStopping(null)} title='Stop using this seeder?'>
        <p style={{ textAlign: 'center' }}>Your phones stop backing up to it, and it is asked to delete what it holds in 7 days.</p>
        <button className='btn danger solid' data-haptic='warn' onClick={stop}>Yes, stop using it</button>
        <button className='btn secondary' onClick={() => setStopping(null)}>No, keep it</button>
      </BottomSheet>
    </>
  )
}
