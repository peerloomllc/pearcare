// About page, ported from PearPetal's AboutScreen (sections, donation sheet and
// the two-week nudge), in PearCare's large-text style. Every donation surface is
// gated by showDonations(platform), see donations.js.

import { useEffect, useState } from 'react'
import { call, haptic } from './ipc.js'
import {
  LIGHTNING_ADDRESS, STRIKE_TIP_URL, BTC_ONCHAIN_ADDRESS, BUYMEACOFFEE_URL, LIGHTNING_WALLETS, showDonations,
} from './donations.js'

// Stamped from app.json's expo.version by scripts/build-ui.mjs.
const APP_VERSION = process.env.APP_VERSION
const REPO_URL = 'https://github.com/peerloomllc/pearcare'

const openUrl = (url) => { call('shell:openUrl', { url }).catch(() => {}) }
export const donationsVisible = () => showDonations(window.__pearPlatform)

function Section ({ id, title, open, toggle, children }) {
  const on = open === id
  return (
    <div className='card' style={{ padding: 0 }}>
      <button className='choice' style={{ margin: 0, border: 'none' }} aria-expanded={on} onClick={() => toggle(id)}>
        {on ? '- ' : '+ '}{title}
      </button>
      {on && <div style={{ padding: '0 18px 12px' }}>{children}</div>}
    </div>
  )
}

function CopyField ({ value, hint }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try { await navigator.clipboard.writeText(value) } catch {
      const t = document.createElement('textarea'); t.value = value; document.body.appendChild(t); t.select()
      try { document.execCommand('copy') } catch {}
      t.remove()
    }
    setCopied(true); setTimeout(() => setCopied(false), 2000)
  }
  return (
    <div style={{ margin: '8px 0 16px' }}>
      <div style={{ wordBreak: 'break-all', fontFamily: 'ui-monospace, monospace', fontSize: 19, border: '3px solid var(--line)', borderRadius: 12, padding: 12, background: '#fff' }}>{value}</div>
      <button className='btn secondary' onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
      {hint && <p className='muted' style={{ fontSize: 19 }}>{hint}</p>}
    </div>
  )
}

// Bitcoin donation sheet. `detected`: an installed app claims lightning:, so the
// sheet leads with a one-tap handoff; otherwise it lists wallets to install.
// Either way it offers the Lightning address, the Strike page and on-chain.
export function DonationSheet ({ detected, onClose }) {
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 50, background: 'var(--bg)', overflowY: 'auto' }}>
      <div className='screen'>
        <h1>Bitcoin Lightning</h1>
        <p>Support PearCare with Bitcoin over Lightning (fast and low-fee){BTC_ONCHAIN_ADDRESS ? ' or on-chain' : ''}.</p>
        {detected && (
          <>
            <button className='btn' onClick={() => { haptic(); openUrl('lightning:' + LIGHTNING_ADDRESS); onClose() }}>Open in your Lightning wallet</button>
            <p className='muted'>Or use another way:</p>
          </>
        )}
        <h2>Lightning address</h2>
        <CopyField value={LIGHTNING_ADDRESS} hint='Paste into any Lightning, ecash or web wallet.' />
        <button className='btn secondary' onClick={() => { openUrl(STRIKE_TIP_URL); onClose() }}>Show a QR code or pay in a browser</button>
        <p className='muted' style={{ fontSize: 19 }}>Scan it from another device, or pay on a computer.</p>
        {BTC_ONCHAIN_ADDRESS && (
          <>
            <h2>On-chain Bitcoin</h2>
            <CopyField value={BTC_ONCHAIN_ADDRESS} hint='Higher fees, so Lightning is cheaper for small tips.' />
          </>
        )}
        {!detected && (
          <>
            <h2>No Lightning wallet yet?</h2>
            {LIGHTNING_WALLETS.map((w) => (
              <button key={w.name} className='choice' onClick={() => openUrl(w.url)}>
                {w.name}
                <span className='sub'>{w.desc}</span>
              </button>
            ))}
            <p className='muted'>After installing one, come back here and tap Bitcoin again.</p>
          </>
        )}
        <button className='btn plain' onClick={onClose}>Close</button>
      </div>
    </div>
  )
}

async function openDonation (setSheet) {
  let detected = false
  try { const r = await call('shell:canOpenURL', { url: 'lightning:test' }); detected = !!r?.can } catch {}
  setSheet({ detected })
}

export default function About ({ done }) {
  const [open, setOpen] = useState(null)
  const [sheet, setSheet] = useState(null)
  const toggle = (id) => setOpen((o) => (o === id ? null : id))
  const share = () => call('shell:share', { title: 'PearCare', text: 'PearCare - care reminders for you and the people you look after. No account, no server.\n\n' + REPO_URL }).catch(() => {})
  const donations = donationsVisible()

  return (
    <div className='screen'>
      <div className='topbar'>
        <h1>About</h1>
        <button className='btn secondary small' onClick={done}>Back</button>
      </div>
      <p><b>PearCare</b></p>
      <p className='muted'>Care reminders for you and the people you look after. No account, no server.</p>

      <div className='banner'>
        <b>Not medical advice.</b> PearCare gives reminders and general tips only. It is not a medical device. Follow the instructions from your doctor or pharmacist.
      </div>

      <Section id='how' title='How it works' open={open} toggle={toggle}>
        <p>PearCare keeps your pills, reminders and log on your own phone. There is no account, no server and no data collection. Later you will be able to share with your own devices and the people you choose, directly between phones.</p>
        <button className='btn secondary' onClick={() => openUrl('https://pears.com/')}>Learn about peer-to-peer</button>
      </Section>

      {donations && (
        <Section id='support' title='Support development' open={open} toggle={toggle}>
          <p>PearCare is free and open source. If it helps you, consider sending a little back.</p>
          <button className='btn' onClick={() => openDonation(setSheet)}>Bitcoin</button>
          <button className='btn secondary' onClick={() => openUrl(BUYMEACOFFEE_URL)}>US dollars</button>
        </Section>
      )}

      <Section id='btc' title='Learn about Bitcoin' open={open} toggle={toggle}>
        <p>New to Bitcoin? The Satoshi Nakamoto Institute has a free, short crash course on how it works and why it matters.</p>
        <button className='btn secondary' onClick={() => openUrl('https://nakamotoinstitute.org/crash-course/')}>Bitcoin crash course</button>
      </Section>

      <Section id='oss' title='Open source' open={open} toggle={toggle}>
        <p>PearCare is open source under the MIT license. Read the code, report a problem or help out.</p>
        <button className='btn secondary' onClick={() => openUrl(REPO_URL)}>View on GitHub</button>
      </Section>

      <Section id='share' title='Share the app' open={open} toggle={toggle}>
        <p>Know someone who would like simple, private reminders? Tell them about PearCare.</p>
        <button className='btn secondary' onClick={share}>Share PearCare</button>
      </Section>

      <p className='muted' style={{ textAlign: 'center' }}>Version {APP_VERSION}</p>

      {sheet && <DonationSheet detected={sheet.detected} onClose={() => setSheet(null)} />}
    </div>
  )
}

// The two-week "Support development" nudge. Shown once ever, never on iOS while
// SHOW_DONATIONS_IOS is off. The worklet keeps the due date device-local.
export function DonationNudge () {
  const [show, setShow] = useState(false)
  const [sheet, setSheet] = useState(null)
  useEffect(() => {
    if (!donationsVisible()) return undefined
    let live = true
    call('donation:status', {}).then((s) => {
      if (live && s?.due) { setShow(true); call('donation:dismiss', {}).catch(() => {}) }
    }).catch(() => {})
    return () => { live = false }
  }, [])
  if (sheet) return <DonationSheet detected={sheet.detected} onClose={() => setSheet(null)} />
  if (!show) return null
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 40, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div className='card' style={{ maxWidth: 480, width: '100%' }}>
        <h2 style={{ marginTop: 0 }}>Enjoying PearCare?</h2>
        <p>PearCare is free and open source, with no ads, accounts or subscriptions. If it has helped you, consider sending a little back to support development.</p>
        <button className='btn' onClick={() => { setShow(false); openDonation(setSheet) }}>Support development</button>
        <button className='btn plain' onClick={() => setShow(false)}>Maybe later</button>
        <button className='btn plain' onClick={() => setShow(false)}>Already donated</button>
      </div>
    </div>
  )
}
