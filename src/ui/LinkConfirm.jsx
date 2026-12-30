// Linking another phone or tablet (src/ownDevices.js). The device with the care log
// asks before it hands anything over, and both devices show the same number. Rendered
// once in main.jsx: the question can come on any screen, and the page may have been
// loaded again since (device:pairingStatus).

import { useEffect, useState } from 'react'
import { call, on, haptic } from './ipc.js'
import { useBackLayer } from './components.jsx'

const FAILED = {
  update: 'Update PearCare on your other device, then try again with a new code. Nothing was shared.',
  tries: 'That code was tried too many times, so it no longer works. Try again with a new code.',
  lost: 'The connection was lost. Try again with a new code.',
}

function Modal ({ title, text, number, onClose, children }) {
  useBackLayer(true, onClose)
  return (
    <div data-testid='link-modal' style={{ position: 'fixed', inset: 0, zIndex: 140, background: 'var(--scrim)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div role='alertdialog' aria-modal='true' aria-label={title} className='note' style={{ maxWidth: 480, width: '100%', transform: 'none', textAlign: 'center' }}>
        <h2 style={{ margin: 0 }}>{title}</h2>
        <p style={{ margin: 0 }}>{text}</p>
        {number && <div style={{ fontSize: 42, lineHeight: 1.2, fontWeight: 700, letterSpacing: 2, fontVariantNumeric: 'tabular-nums' }}>{number.slice(0, 3)} {number.slice(3)}</div>}
        <div className='pair'>{children}</div>
      </div>
    </div>
  )
}

export default function LinkConfirm () {
  const [ask, setAsk] = useState(null) // the device with the care log: { id, name, number }
  const [number, setNumber] = useState(null) // the new device
  const [info, setInfo] = useState(null)
  useEffect(() => {
    call('device:pairingStatus', {}).then((s) => { if (s?.confirm) setAsk(s.confirm); if (s?.number) setNumber(s.number) }).catch(() => {})
    const offs = [
      on('pairingConfirm', (q) => { haptic('light'); setInfo(null); setAsk(q) }),
      on('pairingConfirmGone', (d) => setAsk((a) => (a && a.id === d.id ? null : a))),
      on('pairingNumber', (d) => setNumber(d.number)),
      on('pairingFailed', (d) => { if (FAILED[d?.code]) setInfo({ title: 'Could not link', text: FAILED[d.code] }) }),
    ]
    return () => offs.forEach((off) => off())
  }, [])
  const answer = async (yes) => {
    const { id } = ask
    setAsk(null)
    const res = await call('device:answerPairing', { id, yes }).catch(() => null)
    if (!yes) setInfo({ title: 'Code closed', text: 'Nothing was shared. Someone else may have seen the code, so it no longer works. Make a new one if you want to link a device.' })
    else if (!res?.ok) setInfo({ title: 'Could not link', text: 'The other device is no longer waiting. Try again.' })
  }
  const cancel = () => { setNumber(null); call('device:cancelPairing', {}).catch(() => {}) }
  if (ask) {
    return (
      <Modal title='Link this device?' text={(ask.name || 'Another device') + ' wants to join your PearCare. Only tap Link if it shows the same number:'} number={ask.number} onClose={() => answer(false)}>
        <button className='btn secondary' onClick={() => answer(false)}>Cancel</button>
        <button className='btn' data-haptic='success' onClick={() => answer(true)}>Link</button>
      </Modal>
    )
  }
  if (number) {
    return (
      <Modal title='Almost done' text='Check that your other phone shows the same number, then tap Link there.' number={number} onClose={cancel}>
        <button className='btn secondary' onClick={cancel}>Cancel</button>
      </Modal>
    )
  }
  if (info) return <Modal {...info} onClose={() => setInfo(null)}><button className='btn' onClick={() => setInfo(null)}>OK</button></Modal>
  return null
}
