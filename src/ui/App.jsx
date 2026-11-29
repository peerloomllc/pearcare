// PearCare UI, slice 1: one person, one phone, "Looking after myself".
// One action per screen, large text, plain words. Screens:
//   setup (who, name, voice, notifications, alarms) -> today -> pill editor,
//   settings.

import { useCallback, useEffect, useRef, useState } from 'react'
import { call, on, haptic } from './ipc.js'
import { VOICES, MOVES, EAT_PROMPT, lineFor } from '../voices.js'
import About, { DonationNudge } from './About.jsx'

const SETUP_KEY = 'pearcare:setupStep'
const store = {
  get (k) { try { return window.localStorage.getItem(k) } catch { return null } },
  set (k, v) { try { window.localStorage.setItem(k, v) } catch {} },
}

const pad2 = (n) => String(n).padStart(2, '0')
const todayYmd = () => { const d = new Date(); return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) }
const todayWords = () => new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })

// 08:00 -> "8:00 am" (or the phone's own style).
function timeWords (hhmm) {
  const [h, m] = hhmm.split(':').map(Number)
  const d = new Date(2000, 0, 1, h, m)
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

const isAndroid = () => window.__pearPlatform === 'android'

export default function App () {
  const [status, setStatus] = useState(null)
  const [error, setError] = useState(null)
  const [screen, setScreen] = useState({ name: 'loading' })

  const loadStatus = useCallback(async () => {
    try {
      const st = await call('care:status', {})
      setStatus(st)
      return st
    } catch (e) { setError(e.message); return null }
  }, [])

  useEffect(() => {
    (async () => {
      const st = await loadStatus()
      if (!st) return
      if (!st.hasProfile) setScreen({ name: 'setup', step: 'who' })
      else {
        const step = store.get(SETUP_KEY)
        if (step && step !== 'done') setScreen({ name: 'setup', step })
        else setScreen({ name: 'today' })
      }
    })()
  }, [loadStatus])

  // Hardware back: anything but Today goes back to Today.
  useEffect(() => {
    const canGoBack = screen.name === 'edit' || screen.name === 'settings' || screen.name === 'about'
    call('shell:navState', { canGoBack }).catch(() => {})
    return on('back', () => setScreen({ name: 'today' }))
  }, [screen.name])

  if (error) return <div className='screen'><h1>Something went wrong</h1><p>{error}</p><button className='btn' onClick={() => window.location.reload()}>Try again</button></div>
  if (screen.name === 'loading') return <div className='screen'><p className='muted'>Opening...</p></div>
  if (screen.name === 'setup') {
    return (
      <Setup
        step={screen.step}
        status={status}
        go={(step) => { store.set(SETUP_KEY, step); setScreen(step === 'done' ? { name: 'today' } : { name: 'setup', step }) }}
        reload={loadStatus}
      />
    )
  }
  if (screen.name === 'edit') return <EditPill item={screen.item} done={() => setScreen({ name: 'today' })} />
  if (screen.name === 'settings') return <Settings status={status} reload={loadStatus} done={() => setScreen({ name: 'today' })} about={() => setScreen({ name: 'about' })} />
  if (screen.name === 'about') return <About done={() => setScreen({ name: 'settings' })} />
  return <><Today status={status} open={setScreen} /><DonationNudge /></>
}

// --- setup --------------------------------------------------------------------

const KINDS = [
  { kind: 'self', label: 'Looking after myself', ready: true },
  { kind: 'child', label: 'Caring for a child' },
  { kind: 'pet', label: 'Caring for a pet' },
  { kind: 'other', label: 'Caring for someone else' },
]

function Setup ({ step, status, go, reload }) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [name, setName] = useState(status?.name || '')
  const [voice, setVoice] = useState(status?.pref?.voice || 'plain')

  const afterNotifications = async () => {
    if (!isAndroid()) return go('done')
    const a = await call('shell:alarms:status', {}).catch(() => ({ applies: false }))
    go(a.applies && !a.allowed ? 'alarms' : 'done')
  }

  if (step === 'who') {
    return (
      <div className='screen'>
        <p className='step'>Step 1 of 5</p>
        <h1>Who is this for?</h1>
        {KINDS.map((k) => (
          <button
            key={k.kind}
            className='choice'
            disabled={!k.ready || busy}
            onClick={async () => {
              setBusy(true); setMsg('')
              try { await call('profile:create', { kind: k.kind }); await reload(); go('name') } catch (e) { setMsg(e.message) }
              setBusy(false)
            }}
          >
            {k.label}
            {!k.ready && <span className='sub'>Coming later</span>}
          </button>
        ))}
        {busy && <p className='muted'>Getting things ready...</p>}
        {msg && <p className='banner'>{msg}</p>}
      </div>
    )
  }

  if (step === 'name') {
    return (
      <div className='screen'>
        <p className='step'>Step 2 of 5</p>
        <h1>What is your first name?</h1>
        <p className='muted'>Reminders can use it. You can leave it out.</p>
        <label htmlFor='name'>First name</label>
        <input id='name' type='text' value={name} autoComplete='off' onChange={(e) => setName(e.target.value)} />
        <button className='btn' onClick={async () => { await call('profile:update', { name }).catch(() => {}); go('voice') }}>Next</button>
        <button className='btn plain' onClick={() => go('voice')}>Skip</button>
      </div>
    )
  }

  if (step === 'voice') {
    return (
      <div className='screen'>
        <p className='step'>Step 3 of 5</p>
        <h1>Who should remind you?</h1>
        <p className='muted'>Pick the voice of your reminders. You can change it later.</p>
        {VOICES.map((v) => (
          <button key={v.id} className={'choice' + (voice === v.id ? ' on' : '')} onClick={() => setVoice(v.id)}>
            {v.label}
            <span className='sub'>"{v.sample}"</span>
          </button>
        ))}
        <div className='foot'>
          <button className='btn' onClick={async () => { await call('pref:set', { voice }).catch(() => {}); go('notify') }}>Next</button>
          <button className='btn plain' onClick={() => go('notify')}>Skip</button>
        </div>
      </div>
    )
  }

  if (step === 'notify') return <NotifyStep next={afterNotifications} />

  if (step === 'alarms') return <AlarmsStep go={go} />
  return <FinishSetup go={go} />
}

function FinishSetup ({ go }) {
  useEffect(() => { go('done') }, [go])
  return null
}

function NotifyStep ({ next }) {
  const [asked, setAsked] = useState(false)
  const moved = useRef(false)
  const go = () => { if (moved.current) return; moved.current = true; next() }
  // Belt and braces: once seen on the emulator, the answer to the very first
  // permission request never came back. Coming back to the app after the
  // system dialog also moves on.
  useEffect(() => {
    if (!asked) return undefined
    return on('app:active', () => go())
  }, [asked])
  return (
    <div className='screen'>
      <p className='step'>Step 4 of 5</p>
      <h1>Can PearCare remind you?</h1>
      <p>PearCare reminds you when it is time for a pill, a little movement or some protein. Your phone will ask if that is OK.</p>
      <button className='btn' onClick={async () => { setAsked(true); await call('shell:notifications:request', {}).catch(() => {}); go() }}>Allow reminders</button>
      <button className='btn plain' onClick={go}>Not now</button>
    </div>
  )
}

function AlarmsStep ({ go }) {
  const [opened, setOpened] = useState(false)
  // Check on mount too: if Android closed PearCare while the person was in
  // Settings, the app restarts straight into this step and no 'app:active'
  // event comes (seen on the TCL).
  useEffect(() => {
    const check = async () => {
      const a = await call('shell:alarms:status', {}).catch(() => null)
      if (a && (a.allowed || !a.applies)) go('done')
    }
    check()
    return on('app:active', check)
  }, [go])
  return (
    <div className='screen'>
      <p className='step'>Step 5 of 5</p>
      <h1>One more switch, so reminders come on time</h1>
      <p>To save battery, Android can hold reminders back, sometimes for hours. A missed pill matters, so PearCare asks Android to ring on the minute.</p>
      <p>On the next screen, turn on <b>Allow setting alarms and reminders</b>. Then come back here.</p>
      <button className='btn' onClick={async () => { setOpened(true); await call('shell:alarms:open', {}).catch(() => {}) }}>Open the setting</button>
      {opened && <p className='muted'>Turned it on? Come back to PearCare and this step finishes by itself.</p>}
      <button className='btn plain' onClick={() => go('done')}>Not now</button>
    </div>
  )
}

// --- today ----------------------------------------------------------------------

function Today ({ status, open }) {
  const [list, setList] = useState(null)
  const [pills, setPills] = useState([])
  const [notifOk, setNotifOk] = useState(true)
  const [alarmOk, setAlarmOk] = useState(true)
  const [day, setDay] = useState(todayYmd())

  const refresh = useCallback(async () => {
    const d = todayYmd()
    setDay(d)
    try {
      const [occ, items] = await Promise.all([call('today:get', { date: d }), call('item:list', {})])
      setList(occ)
      setPills(items.filter((i) => i.type === 'pill'))
    } catch (e) { setList([]) }
    const n = await call('shell:notifications:status', {}).catch(() => ({ granted: true }))
    setNotifOk(!!n.granted)
    const a = await call('shell:alarms:status', {}).catch(() => ({ allowed: true }))
    setAlarmOk(!a.applies || !!a.allowed)
  }, [])

  useEffect(() => {
    refresh()
    const offs = ['care:changed', 'group:updated', 'app:active'].map((ev) => on(ev, refresh))
    // Roll over at midnight.
    const t = setInterval(() => { if (todayYmd() !== day) refresh() }, 60_000)
    return () => { offs.forEach((f) => f()); clearInterval(t) }
  }, [refresh, day])

  const mark = async (o, st) => {
    haptic()
    setList((cur) => cur.map((x) => (x === o ? { ...x, status: st } : x)))
    await call('log:mark', { date: o.date, itemId: o.itemId, slot: o.slot, status: st }).catch(() => {})
    refresh()
  }

  const who = status?.name ? ', ' + status.name : ''
  return (
    <div className='screen'>
      <div className='topbar'>
        <h1>Today{who}</h1>
        <button className='btn secondary small' onClick={() => open({ name: 'settings' })}>Settings</button>
      </div>
      <p className='muted'>{todayWords()}</p>

      {!notifOk && (
        <div className='banner'>
          Reminders are turned off, so PearCare cannot remind you.
          <button className='btn' onClick={async () => { await call('shell:notifications:request', {}).catch(() => {}); refresh() }}>Turn reminders on</button>
        </div>
      )}
      {notifOk && !alarmOk && (
        <div className='banner'>
          Reminders may come late. Android needs "Alarms and reminders" turned on for PearCare.
          <button className='btn' onClick={() => call('shell:alarms:open', {}).catch(() => {})}>Fix this</button>
        </div>
      )}

      {list === null && <p className='muted'>Loading...</p>}
      {list && list.length === 0 && <p>Nothing due today yet. Add your first pill below.</p>}
      {list && list.map((o) => <OccurrenceCard key={o.itemId + o.slot} o={o} mark={mark} status={status} />)}

      <button className='btn' onClick={() => open({ name: 'edit', item: null })}>Add a pill</button>

      {pills.length > 0 && (
        <>
          <h2>My pills</h2>
          {pills.map((p) => (
            <button key={p.itemId} className='choice' onClick={() => open({ name: 'edit', item: p })}>
              {p.name}
              <span className='sub'>{p.schedule.times.map(timeWords).join(', ')}{p.detail ? ' - ' + p.detail : ''}</span>
            </button>
          ))}
        </>
      )}
    </div>
  )
}

function OccurrenceCard ({ o, mark, status }) {
  const isPill = o.type === 'pill'
  const title = isPill ? o.name : o.type === 'move' ? 'Time to move' : o.type === 'eat' ? 'Protein check' : o.name
  // The same line the notification uses (same seed), so the card and the
  // reminder say the same thing.
  const line = lineFor({ kind: status?.kind || 'self', type: o.type, voice: status?.pref?.voice, vars: { pill: o.name, person: status?.name }, seed: 'occ:' + o.date + ':' + o.itemId + ':' + o.slot })
  const sub = isPill ? [o.detail, line].filter(Boolean).join('. ') : line
  const doneWord = isPill ? 'Taken' : 'Done'
  return (
    <div className={'card' + (o.status === 'done' ? ' done' : '')}>
      <div className='time'>{timeWords(o.time)}</div>
      <div className='name'>{title}</div>
      {sub && <p className='muted'>{sub}</p>}
      {o.status === 'done' && <p className='status'>{doneWord}</p>}
      {o.status === 'skipped' && <p className='status' style={{ color: 'var(--muted)' }}>Skipped</p>}
      {!o.status && (
        <>
          <button className='btn' onClick={() => mark(o, 'done')}>{isPill ? 'Took it' : 'Done'}</button>
          <button className='btn plain' onClick={() => mark(o, 'skipped')}>Skip this one</button>
        </>
      )}
      {o.status && <button className='btn plain' onClick={() => mark(o, null)}>Undo</button>}
    </div>
  )
}

// --- add / edit a pill ---------------------------------------------------------

function EditPill ({ item, done }) {
  const [name, setName] = useState(item?.name || '')
  const [detail, setDetail] = useState(item?.detail || '')
  const [times, setTimes] = useState(item?.schedule?.times?.length ? item.schedule.times : ['08:00'])
  const [msg, setMsg] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)

  const save = async () => {
    const t = times.filter(Boolean)
    if (!name.trim()) return setMsg('Please type the name of the pill.')
    if (!t.length) return setMsg('Please add at least one time.')
    try {
      if (item) await call('item:update', { itemId: item.itemId, name, detail, schedule: { times: t } })
      else await call('item:add', { type: 'pill', name, detail, schedule: { times: t } })
      haptic()
      done()
    } catch (e) { setMsg(e.message) }
  }

  return (
    <div className='screen'>
      <h1>{item ? 'Change a pill' : 'Add a pill'}</h1>
      <label htmlFor='pname'>Name of the pill</label>
      <input id='pname' type='text' value={name} autoComplete='off' onChange={(e) => setName(e.target.value)} />
      <label htmlFor='pnote'>Note (optional)</label>
      <input id='pnote' type='text' value={detail} autoComplete='off' placeholder='For example: with food' onChange={(e) => setDetail(e.target.value)} />
      <label>When to take it</label>
      {times.map((t, i) => (
        <div key={i} className='row' style={{ margin: '10px 0' }}>
          <input type='time' aria-label={'Time ' + (i + 1)} value={t} onChange={(e) => setTimes(times.map((x, j) => (j === i ? e.target.value : x)))} />
          {times.length > 1 && <button className='btn secondary small' onClick={() => setTimes(times.filter((_, j) => j !== i))}>Remove</button>}
        </div>
      ))}
      <button className='btn secondary' onClick={() => setTimes([...times, '20:00'])}>Add another time</button>
      {msg && <p className='banner'>{msg}</p>}
      <button className='btn' onClick={save}>Save</button>
      <button className='btn plain' onClick={done}>Cancel</button>
      {item && !confirmDelete && <button className='btn danger' onClick={() => setConfirmDelete(true)}>Delete this pill</button>}
      {item && confirmDelete && (
        <div className='banner'>
          Delete {item.name}? Its reminders stop.
          <button className='btn danger' onClick={async () => { await call('item:delete', { itemId: item.itemId }).catch(() => {}); done() }}>Yes, delete it</button>
          <button className='btn plain' onClick={() => setConfirmDelete(false)}>No, keep it</button>
        </div>
      )}
    </div>
  )
}

// --- settings ---------------------------------------------------------------------

const BUILT_IN = {
  move: { name: 'Movement', times: ['10:00', '15:00'] },
  eat: { name: 'Protein check', times: ['12:30'] },
}

function Settings ({ status, reload, done, about }) {
  const [voice, setVoice] = useState(status?.pref?.voice || 'plain')
  const [items, setItems] = useState([])
  const [notifOk, setNotifOk] = useState(null)
  const [alarm, setAlarm] = useState(null)
  const [name, setName] = useState(status?.name || '')

  const refresh = useCallback(async () => {
    setItems(await call('item:list', {}).catch(() => []))
    setNotifOk(!!(await call('shell:notifications:status', {}).catch(() => ({}))).granted)
    setAlarm(await call('shell:alarms:status', {}).catch(() => null))
  }, [])
  useEffect(() => { refresh(); return on('app:active', refresh) }, [refresh])

  const pickVoice = async (v) => { setVoice(v); await call('pref:set', { voice: v }).catch(() => {}); reload() }

  return (
    <div className='screen'>
      <div className='topbar'>
        <h1>Settings</h1>
        <button className='btn secondary small' onClick={done}>Back</button>
      </div>

      <h2>Voice</h2>
      {VOICES.map((v) => (
        <button key={v.id} className={'choice' + (voice === v.id ? ' on' : '')} onClick={() => pickVoice(v.id)}>
          {v.label}
          <span className='sub'>"{v.sample}"</span>
        </button>
      ))}

      <h2>Movement</h2>
      <p className='muted'>Short, easy prompts, such as "{MOVES[0]}".</p>
      <BuiltInReminder type='move' items={items} refresh={refresh} />

      <h2>Eating</h2>
      <p className='muted'>"{EAT_PROMPT}"</p>
      <BuiltInReminder type='eat' items={items} refresh={refresh} />

      <h2>Reminders</h2>
      <p>Reminders: <b>{notifOk === null ? '...' : notifOk ? 'On' : 'Off'}</b></p>
      {notifOk === false && <button className='btn' onClick={async () => { await call('shell:notifications:request', {}).catch(() => {}); refresh() }}>Turn reminders on</button>}
      {alarm && alarm.applies && (
        <>
          <p>Ring on time (Alarms and reminders): <b>{alarm.allowed ? 'On' : 'Off'}</b></p>
          {!alarm.allowed && <p className='muted'>Without it, Android can hold reminders back to save battery.</p>}
          <button className='btn secondary' onClick={() => call('shell:alarms:open', {}).catch(() => {})}>{alarm.allowed ? 'Open the alarms setting' : 'Turn it on'}</button>
        </>
      )}

      <h2>Your name</h2>
      <input type='text' aria-label='First name' value={name} autoComplete='off' onChange={(e) => setName(e.target.value)} />
      <button className='btn secondary' onClick={async () => { await call('profile:update', { name }).catch(() => {}); reload() }}>Save name</button>

      <h2>About PearCare</h2>
      <button className='btn secondary' onClick={about}>About</button>
    </div>
  )
}

function BuiltInReminder ({ type, items, refresh }) {
  const item = items.find((i) => i.type === type)
  const on = !!(item && item.active)
  const [times, setTimes] = useState(item?.schedule?.times || BUILT_IN[type].times)
  useEffect(() => { if (item?.schedule?.times) setTimes(item.schedule.times) }, [item?.itemId, item?.schedule?.times?.join(',')])

  const toggle = async () => {
    if (item) await call('item:update', { itemId: item.itemId, active: !on }).catch(() => {})
    else await call('item:add', { type, name: BUILT_IN[type].name, schedule: { times } }).catch(() => {})
    refresh()
  }
  const saveTimes = async (next) => {
    setTimes(next)
    if (item && next.every(Boolean) && next.length) await call('item:update', { itemId: item.itemId, schedule: { times: next } }).catch(() => {})
  }

  return (
    <div className='card'>
      <div className='toggle'>
        <span>{on ? 'On' : 'Off'}</span>
        <button className={'btn small ' + (on ? 'secondary' : '')} onClick={toggle}>{on ? 'Turn off' : 'Turn on'}</button>
      </div>
      {on && (
        <>
          {times.map((t, i) => (
            <div key={i} className='row' style={{ margin: '10px 0' }}>
              <input type='time' aria-label={'Time ' + (i + 1)} value={t} onChange={(e) => saveTimes(times.map((x, j) => (j === i ? e.target.value : x)))} />
              {times.length > 1 && <button className='btn secondary small' onClick={() => saveTimes(times.filter((_, j) => j !== i))}>Remove</button>}
            </div>
          ))}
          {type === 'move' && <button className='btn secondary' onClick={() => saveTimes([...times, '17:00'])}>Add another time</button>}
        </>
      )}
    </div>
  )
}
