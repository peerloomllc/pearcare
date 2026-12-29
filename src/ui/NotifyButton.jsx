// "Turn reminders on". Once refused, the phone no longer shows its question, so
// then the button says what to switch on and opens the phone's settings.

import { useState } from 'react'
import { call } from './ipc.js'
import { BottomSheet } from './components.jsx'

// onDone(granted) after the phone answered. Coming back from the settings is an
// 'app:active' event, which every screen with this button already follows.
export default function NotifyButton ({ onDone, children }) {
  const [help, setHelp] = useState(false)
  const ask = async () => {
    const r = await call('shell:notifications:request', {}).catch(() => null)
    if (r?.blocked) setHelp(true)
    onDone(!!r?.granted)
  }
  const openSettings = () => { setHelp(false); call('shell:notifications:open', {}).catch(() => {}) }
  return (
    <>
      <button className='btn' onClick={ask}>{children}</button>
      <BottomSheet open={help} onClose={() => setHelp(false)} title='Turn on notifications'>
        <p style={{ textAlign: 'center' }}>
          {window.__pearPlatform === 'ios'
            ? <>On the next screen, tap <b>Notifications</b> and turn on <b>Allow Notifications</b>. Then come back here.</>
            : <>On the next screen, turn on <b>notifications</b> for PearCare. Then come back here.</>}
        </p>
        <button className='btn' onClick={openSettings}>Open the setting</button>
        <button className='btn secondary' onClick={() => setHelp(false)}>Not now</button>
      </BottomSheet>
    </>
  )
}
