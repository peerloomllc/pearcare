// The backup file on the screens (src/backup.js, lib/backup.ts): Settings > Backup, the
// card on Today that asks for one and the page that opens one.

import { useCallback, useEffect, useState } from 'react'
import { Eye, EyeSlash } from '@phosphor-icons/react'
import { call, on, haptic, plainError } from './ipc.js'
import { BottomSheet, TopBar } from './components.jsx'

const MIN_PASSWORD = 8
const dayWords = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'long', ...(new Date(ms).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })
const listWords = (names) => (names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0])

function PasswordInput ({ id, label, value, onChange, shown }) {
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input id={id} type={shown ? 'text' : 'password'} value={value} autoComplete='off' autoCapitalize='none' autoCorrect='off' spellCheck={false} onChange={(e) => onChange(e.target.value)} />
    </>
  )
}
const ShowButton = ({ shown, onClick }) => (
  <button className='btn plain' onClick={onClick}>{shown ? <EyeSlash size={24} /> : <Eye size={24} />}{shown ? 'Hide the password' : 'Show the password'}</button>
)

// Make a backup: the password (once), then send or save it.
//   care  a person this phone helps. Without it, everyone looked after here.
function MakeSheet ({ open, onClose, care, onDone }) {
  const [step, setStep] = useState(null)
  const [password, setPassword] = useState('')
  const [again, setAgain] = useState('')
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  useEffect(() => {
    if (!open) return
    setPassword(''); setAgain(''); setShown(false); setMsg(''); setStep(null)
    call('shell:backup:password', {}).then((r) => setStep(r?.password ? 'how' : 'password')).catch(() => setStep('password'))
  }, [open])

  const next = () => {
    if (password.trim().length < MIN_PASSWORD) return setMsg('Use at least ' + MIN_PASSWORD + ' letters or numbers.')
    if (password.trim() !== again.trim()) return setMsg('The two passwords are not the same.')
    setMsg(''); setStep('how')
  }
  const done = async () => {
    await call('backup:done', { care }).catch(() => {})
    haptic('success')
    setStep('done')
    onDone()
  }
  const make = async (how) => {
    setBusy(true); setMsg('')
    try {
      const r = await call('shell:backup:' + how, { password, care })
      if (r?.ok) { if (how === 'save') await done(); else setStep('sent') }
    } catch (e) { setMsg(plainError(e)) }
    setBusy(false)
  }

  return (
    <BottomSheet open={open} onClose={() => { if (!busy) onClose() }} title={step === 'done' ? 'Backup made' : step === 'sent' ? 'Did you send it?' : 'Make a backup'}>
      {step === 'password' && (
        <>
          <p>Choose a password. Use one you do not use anywhere else.</p>
          <PasswordInput id='backup-password' label='Password' value={password} onChange={setPassword} shown={shown} />
          <PasswordInput id='backup-again' label='The same password again' value={again} onChange={setAgain} shown={shown} />
          <ShowButton shown={shown} onClick={() => setShown(!shown)} />
          <p><b>Write the password down and keep it with your important papers.</b> Without it nobody can open the backup, not even us.</p>
          {msg && <p className='banner' role='alert'>{msg}</p>}
          <button className='btn' onClick={next}>Next</button>
        </>
      )}
      {step === 'how' && (
        <>
          <p>Send it to yourself or to someone you trust. A backup that is only on this phone is lost with the phone.</p>
          <p>Do not send the password along with it.</p>
          {msg && <p className='banner' role='alert'>{msg}</p>}
          <button className='btn' disabled={busy} onClick={() => make('send')}>{busy ? 'One moment...' : 'Send it'}</button>
          {window.__pearPlatform !== 'ios' && <button className='btn secondary' disabled={busy} onClick={() => make('save')}>Save to a folder</button>}
          <button className='btn plain' disabled={busy} onClick={() => { setMsg(''); setStep('password') }}>Use another password</button>
        </>
      )}
      {step === 'sent' && (
        <>
          <p style={{ textAlign: 'center' }}>PearCare cannot see whether it was sent.</p>
          <button className='btn' onClick={done}>Yes, it is sent</button>
          <button className='btn secondary' onClick={() => setStep('how')}>No, go back</button>
        </>
      )}
      {step === 'done' && (
        <>
          <p style={{ textAlign: 'center' }}>On a new phone, choose "I have a backup file" and type the password.</p>
          <button className='btn' onClick={onClose}>Done</button>
        </>
      )}
    </BottomSheet>
  )
}

// Everyone looked after on this phone, or one person it helps (care, name).
function BackupOf ({ care, name, id }) {
  const [last, setLast] = useState(null)
  const [making, setMaking] = useState(false)
  const refresh = useCallback(async () => { setLast((await call('backup:status', { care: id }).catch(() => null))?.lastAt || null) }, [id])
  useEffect(() => { refresh() }, [refresh])
  return (
    <>
      <div className='setting-row'><span>{name ? name + "'s last backup" : 'Last backup'}</span><b>{last ? dayWords(last) : 'None yet'}</b></div>
      <button className='btn' onClick={() => setMaking(true)}>{name ? 'Back up ' + name + "'s care log" : 'Make a backup'}</button>
      <MakeSheet open={making} onClose={() => { setMaking(false); refresh() }} care={care} onDone={refresh} />
    </>
  )
}

export default function BackupSection ({ status, onOpenFile }) {
  const [password, setPassword] = useState(null)
  const [shown, setShown] = useState(false)
  const showPassword = async () => {
    if (!shown) setPassword((await call('shell:backup:password', {}).catch(() => null))?.password || '')
    setShown(!shown)
  }
  const helped = status?.active && !status.active.own ? status.active : null
  return (
    <>
      <p className='muted'>A backup is one locked file with the medicines, the times and the whole care log. On a new phone you open it and everything is back. PearCare never gets the file.</p>
      {status?.hasProfile && <BackupOf id={status.profileId} />}
      {helped && <BackupOf id={helped.id} care={helped.id} name={helped.name || 'Someone'} />}
      {(status?.hasProfile || helped) && <ShowButton shown={shown} onClick={showPassword} />}
      {shown && <p id='backup-password-shown'>{password ? <>Your password: <b style={{ userSelect: 'text', WebkitUserSelect: 'text' }}>{password}</b></> : 'You choose one with your first backup.'}</p>}
      <button className='btn secondary' onClick={onOpenFile}>Open a backup file</button>
    </>
  )
}

// On Today, never as a notification. When it asks: status() in src/backup.js.
export function BackupCard ({ active, onLink }) {
  const [st, setSt] = useState(null)
  const [making, setMaking] = useState(false)
  const refresh = useCallback(async () => { setSt(await call('backup:status', { care: active.id }).catch(() => null)) }, [active.id])
  useEffect(() => { refresh(); return on('app:active', refresh) }, [refresh])
  if (!st?.ask) return null
  const mine = active.own && active.kind === 'self'
  const whose = active.name ? active.name + "'s" : 'Their'
  return (
    <section className='card' id='backup-card'>
      <h2 style={{ marginTop: 0 }}>
        {st.ask === 'again' ? 'Your last backup is from ' + dayWords(st.lastAt)
          : !active.own ? whose + ' care log has no backup from this phone'
            : (mine ? 'Your' : whose) + ' medicines are only on this phone'}
      </h2>
      <p>{st.ask === 'again' ? 'What changed since then is not in it.' : active.own ? 'If it breaks or gets lost, they are gone.' : 'With one, nothing is lost when a phone breaks or gets lost.'}</p>
      <button className='btn' onClick={() => setMaking(true)}>Make a backup</button>
      {active.own && <button className='btn secondary' onClick={onLink}>Link a second phone</button>}
      <button className='btn plain' onClick={async () => { await call('backup:later', { care: active.id }).catch(() => {}); refresh() }}>Later</button>
      <MakeSheet open={making} onClose={() => { setMaking(false); refresh() }} care={active.own ? undefined : active.id} onDone={() => {}} />
    </section>
  )
}

// The page that opens a backup file, from the welcome page or Settings.
export function OpenBackup ({ onBack, onDone }) {
  const [file, setFile] = useState(null)
  const [password, setPassword] = useState('')
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [r, setR] = useState(null)
  const pick = async () => {
    setMsg('')
    try { const p = await call('shell:backup:pick', {}); if (p?.name) setFile(p.name) } catch (e) { setMsg(plainError(e)) }
  }
  const open = async () => {
    setBusy(true); setMsg('')
    try { setR(await call('shell:backup:open', { password })); haptic('success') } catch (e) { setMsg(plainError(e)) }
    setBusy(false)
  }

  if (r) {
    const here = r.here.map((p) => p.name).filter(Boolean)
    return (
      <div className='screen setup' id='backup-opened'>
        <h1>{r.added.length ? 'Your care log is back' : 'Nothing was changed'}</h1>
        {r.added.length > 0 && <p>This backup is from {dayWords(r.madeAt)}. PearCare does not know what was given after that. <b>Check before you take or give today's medicines.</b></p>}
        {r.added.length > 0 && r.connected.length > 0 && <p>{listWords(r.connected)} {r.connected.length > 1 ? 'were' : 'was'} connected. Invite them again in Settings, Family.</p>}
        {r.here.length > 0 && <p>{here.length ? listWords(here) : 'Everyone in it'} {here.length > 1 ? 'are' : 'is'} already on this phone. Nothing changed there.</p>}
        <div className='foot' style={{ position: 'sticky' }}><button className='btn' onClick={() => onDone(r)}>{r.added.length ? "Go to today's list" : 'Done'}</button></div>
      </div>
    )
  }
  return (
    <>
      <TopBar title='Open a backup' onBack={onBack} />
      <div className='screen' style={{ paddingTop: 8 }} id='open-backup'>
        <p>Choose the file "PearCare backup" with its date, for example from your email or your files.</p>
        <p className='muted'>Does the old phone or another linked phone still work? Then link this one instead, and nothing is missing.</p>
        <button className={file ? 'btn secondary' : 'btn'} disabled={busy} onClick={pick}>{file ? 'Choose another file' : 'Choose the file'}</button>
        {file && (
          <>
            <p style={{ overflowWrap: 'anywhere' }}><b>{file}</b></p>
            <PasswordInput id='open-password' label='The password of this backup' value={password} onChange={setPassword} shown={shown} />
            <ShowButton shown={shown} onClick={() => setShown(!shown)} />
          </>
        )}
        {msg && <p className='banner' role='alert'>{msg}</p>}
        {file && <button className='btn' disabled={busy || !password.trim()} onClick={open}>{busy ? 'Opening, this can take a minute...' : 'Open it'}</button>}
      </div>
    </>
  )
}
