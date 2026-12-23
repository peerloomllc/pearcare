// What's new (../proposals/2026-12-22-whats-new.md in the suite folder): the
// notes since the last version this phone saw, once after an update, and every
// version from About. whats-new.json is written by scripts/release.sh,
// whatsNew.js decides what to show.

import { Fragment, useEffect } from 'react'
import { BottomSheet } from './components.jsx'
import { SCREENSHOT_ROUTE } from './screenshot-fixtures.js'
import { whatsNew, boldParts } from './whatsNew.js'
import RELEASE_NOTES from '../../whats-new.json'

const APP_VERSION = process.env.APP_VERSION
const WHATS_NEW_KEY = 'pearcare:whatsNewSeen'

// The sections to show after an update, or null. `used`: this phone was in use
// before this start.
export function readWhatsNew (used) {
  if (SCREENSHOT_ROUTE) return null
  try {
    const seen = localStorage.getItem(WHATS_NEW_KEY)
    const next = whatsNew(RELEASE_NOTES, { version: APP_VERSION, seen, used })
    if (!next.sections && next.seen) localStorage.setItem(WHATS_NEW_KEY, next.seen)
    return next.sections
  } catch { return null }
}

function Sections ({ sections }) {
  return sections.map((s) => (
    <Fragment key={s.title}>
      <h3>{s.title}</h3>
      <ul>
        {s.items.map((item, i) => (
          <li key={i}>{boldParts(item).map((p, j) => (p.bold ? <b key={j}>{p.text}</b> : p.text))}</li>
        ))}
      </ul>
    </Fragment>
  ))
}

// Without sections: every version, for About.
export default function WhatsNew ({ open, sections, onClose }) {
  // Seen once it is on screen.
  useEffect(() => { if (open) try { localStorage.setItem(WHATS_NEW_KEY, APP_VERSION) } catch {} }, [open])
  return (
    <BottomSheet open={open} onClose={onClose} title={'What\'s new'}>
      <div className='notes'>
        {sections
          ? <Sections sections={sections} />
          : RELEASE_NOTES.map((e) => <Fragment key={e.version}><h2>{e.version}</h2><Sections sections={e.sections} /></Fragment>)}
      </div>
      <button className='btn' onClick={onClose}>OK</button>
    </BottomSheet>
  )
}
