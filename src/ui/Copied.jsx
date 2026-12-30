// Shown instead of the app when its data was copied from another phone: the storage
// refuses such a copy, so two phones never write as one (DECISIONS.md 2026-12-29). The
// button sets the copy aside, never deletes it, and opens the welcome page. After
// PearOffice's page.

import { useState } from 'react'
import { call } from './ipc.js'
import { AppIcon } from './Onboarding.jsx'

export default function Copied () {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  // The shell loads the page again once the new, empty data is open.
  const start = async () => {
    setBusy(true)
    setFailed(false)
    // What this page kept on the old phone, such as how far setup was.
    try { window.localStorage.clear() } catch {}
    try { await call('shell:startOver', {}) } catch { setFailed(true); setBusy(false) }
  }

  return (
    <div className='screen setup' id='copied-data'>
      <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 8 }}><AppIcon size={64} /></div>
      <h1 style={{ textAlign: 'center' }}>Your PearCare data was copied from another phone</h1>
      <p style={{ textAlign: 'center' }}>A copy cannot be used here, so this phone has to start again.</p>
      <div className='card'>
        <b>You still have the old phone, or another linked phone</b>
        <p>Your medicines, reminders and care log come back. Tap the button below, then "I already use PearCare on another phone".</p>
        <p style={{ marginBottom: 0 }}>Do not clear the old phone before that.</p>
      </div>
      <div className='card'>
        <b>You have a backup file</b>
        <p style={{ marginBottom: 0 }}>What is in it comes back. Tap the button below, then "I have a backup file".</p>
      </div>
      <div className='card'>
        <b>You have neither</b>
        <p>Your medicines, reminders and care log do not come back. You add them again and invite your helpers and family again.</p>
        <p style={{ marginBottom: 0 }}>For people you help, ask for a new invite.</p>
      </div>
      <p className='muted'>The copy stays on this phone, but PearCare cannot open it.</p>
      {failed && <p className='banner' role='alert'>PearCare could not start again. Close it completely and open it again.</p>}
      {/* Always in view: the page is longer than the screen, and nothing else says there is a button. */}
      <div className='foot' style={{ position: 'sticky' }}>
        <button className='btn' disabled={busy} onClick={start}>{busy ? 'Starting...' : 'Start again on this phone'}</button>
      </div>
    </div>
  )
}
