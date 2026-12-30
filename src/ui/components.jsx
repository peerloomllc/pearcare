// Shared pieces in the suite's shape (ported from PearList's App.jsx), sized up
// for PearCare: tap targets at least 48px, text at least 17px.

import { useEffect, useRef, useState } from 'react'
import { House, Users, GearSix, Info, X, CaretLeft, CaretRight } from '@phosphor-icons/react'
import { colors as c, spacing as sp, radius as r, SERIF } from './theme.js'

export function IconButton ({ children, label, style, ...rest }) {
  return <button aria-label={label} style={{ width: 48, height: 48, padding: 0, background: 'none', color: c.text.secondary, border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, ...style }} {...rest}>{children}</button>
}

// Header for a drill-down screen (an editor): back on the left, title in the
// middle. Top-level screens use the TabBar instead.
export function TopBar ({ title, onBack }) {
  return (
    <header style={{ display: 'flex', alignItems: 'center', gap: sp.sm, padding: `calc(var(--pear-safe-top) + ${sp.sm}px) calc(var(--pear-safe-right) + ${sp.sm}px) ${sp.sm}px calc(var(--pear-safe-left) + ${sp.sm}px)`, borderBottom: `1px solid ${c.border}`, background: c.surface.base, position: 'sticky', top: 0, zIndex: 5 }}>
      <IconButton label='Back' onClick={onBack} style={{ color: c.text.primary }}><CaretLeft size={28} weight='regular' /></IconButton>
      <h1 style={{ flex: 1, textAlign: 'center', fontSize: 24, margin: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</h1>
      <div style={{ width: 48 }} />
    </header>
  )
}

// Bottom navigation, suite standard: icon over label, filled icon in the
// primary color when selected. Only on top-level screens. Someone who only
// follows other people (no profile of their own) gets "Shared with me" in
// place of Today: home = 'shared'.
const TABS = [
  { key: 'today', label: 'Today', Icon: House },
  { key: 'settings', label: 'Settings', Icon: GearSix },
  { key: 'about', label: 'About', Icon: Info },
]
const SHARED_TAB = { key: 'shared', label: 'Shared with me', Icon: Users }
export function TabBar ({ active, onChange, home = 'today' }) {
  const tabs = home === 'shared' ? [SHARED_TAB, ...TABS.slice(1)] : TABS
  return (
    <nav style={{ display: 'flex', borderTop: `1px solid ${c.border}`, background: c.surface.card, paddingBottom: 'var(--pear-safe-bottom)', paddingLeft: 'var(--pear-safe-left)', paddingRight: 'var(--pear-safe-right)' }}>
      {tabs.map(({ key, label, Icon }) => {
        const on = active === key
        return (
          <button key={key} onClick={() => onChange(key)} aria-current={on ? 'page' : undefined} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, minHeight: 68, padding: `${sp.sm}px 0`, border: 'none', background: 'none', cursor: 'pointer', color: on ? c.primary : c.text.secondary }}>
            <Icon size={28} weight={on ? 'fill' : 'regular'} />
            <span style={{ fontSize: 19, fontWeight: on ? 700 : 500 }}>{label}</span>
          </button>
        )
      })}
    </nav>
  )
}

// Back stack for sheets, scanner and modal overlays so Android hardware Back
// closes the top-most overlay first instead of leaving the screen or exiting.
const _backStack = []
const _backListeners = new Set()
function notifyBackDepth () { for (const fn of _backListeners) { try { fn(_backStack.length) } catch {} } }
export function getBackDepth () { return _backStack.length }
export function subscribeBackDepth (fn) { _backListeners.add(fn); return () => _backListeners.delete(fn) }
export function popBackLayer () {
  if (_backStack.length === 0) return false
  const top = _backStack[_backStack.length - 1]
  top.close()
  return true
}
export function useBackLayer (active, onClose) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!active) return
    const entry = { close: () => closeRef.current?.() }
    _backStack.push(entry)
    notifyBackDepth()
    return () => {
      const idx = _backStack.lastIndexOf(entry)
      if (idx !== -1) _backStack.splice(idx, 1)
      notifyBackDepth()
    }
  }, [active])
}

// Tap outside, the X or drag down to close. The drag only starts on a downward
// move while the sheet is scrolled to the top, so it never fights scrolling.
// Listeners are native because React's touch handlers are passive.
const SHEET_EASE = 'transform 280ms cubic-bezier(0.32,0.72,0,1)'
export function BottomSheet ({ open, onClose, title, children, z = 100 }) {
  const [render, setRender] = useState(open)
  const [shown, setShown] = useState(false)
  const sheetRef = useRef(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useBackLayer(open, () => onCloseRef.current?.())
  useEffect(() => {
    if (open) { setRender(true); const t = setTimeout(() => setShown(true), 20); return () => clearTimeout(t) }
    setShown(false); const t = setTimeout(() => setRender(false), 280); return () => clearTimeout(t)
  }, [open])
  useEffect(() => {
    const el = sheetRef.current
    if (!render || !el) return
    let start = null
    let dy = 0
    const scrolledUnder = (node) => {
      for (let n = node; n && n !== el; n = n.parentElement) if (n.scrollTop > 0) return true
      return el.scrollTop > 0
    }
    const onStart = (e) => {
      const t = e.touches[0]
      start = t && e.touches.length === 1 ? { x: t.clientX, y: t.clientY, t: Date.now(), active: false, decided: false } : null
      dy = 0
    }
    const onMove = (e) => {
      const t = e.touches[0]
      if (!start || !t) return
      const mx = t.clientX - start.x
      const my = t.clientY - start.y
      if (!start.decided) {
        if (Math.abs(mx) < 8 && Math.abs(my) < 8) return
        start.decided = true
        start.active = my > 0 && my > Math.abs(mx) && !scrolledUnder(e.target)
        if (start.active) { start.y = t.clientY; start.t = Date.now(); el.style.transition = 'none' }
      }
      if (!start.active) return
      e.preventDefault()
      dy = Math.max(0, t.clientY - start.y)
      el.style.transform = `translateY(${dy}px)`
    }
    const onEnd = () => {
      if (start?.active) {
        const speed = dy / Math.max(1, Date.now() - start.t)
        const dismiss = dy > Math.min(120, el.offsetHeight * 0.3) || (speed > 0.5 && dy > 24)
        el.style.transition = SHEET_EASE
        el.style.transform = dismiss ? 'translateY(100%)' : 'translateY(0)'
        if (dismiss) onCloseRef.current?.()
      }
      start = null
    }
    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd)
    el.addEventListener('touchcancel', onEnd)
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onEnd)
    }
  }, [render])
  if (!render) return null
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: z, background: shown ? 'var(--scrim)' : 'rgba(0,0,0,0)', transition: 'background 280ms ease', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
      <div ref={sheetRef} role='dialog' aria-label={title} onClick={(e) => e.stopPropagation()} style={{ position: 'relative', width: '100%', maxWidth: 640, background: c.surface.card, borderRadius: `${r.sheet}px ${r.sheet}px 0 0`, maxHeight: '88dvh', overflowY: 'auto', overscrollBehavior: 'contain', transform: shown ? 'translateY(0)' : 'translateY(100%)', transition: SHEET_EASE, padding: `${sp.sm}px ${sp.lg}px calc(var(--pear-safe-bottom) + ${sp.xl}px)` }}>
        <div style={{ width: 40, height: 5, borderRadius: 3, background: c.edge, margin: '6px auto 12px' }} />
        <IconButton label='Close' onClick={onClose} style={{ position: 'absolute', top: sp.xs, right: sp.xs }}><X size={26} weight='regular' /></IconButton>
        {title ? <h2 style={{ textAlign: 'center', fontFamily: SERIF, fontSize: 24, margin: `0 0 ${sp.base}px`, padding: '0 48px' }}>{title}</h2> : null}
        {children}
      </div>
    </div>
  )
}

// On/off switch. The track is 60x34; the button around it is the 48px target.
export function Toggle ({ on: isOn, onChange, label, disabled }) {
  return (
    <button role='switch' aria-checked={!!isOn} aria-label={label} disabled={disabled} onClick={() => { if (!disabled) onChange(!isOn) }} style={{ minWidth: 72, minHeight: 48, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'none', border: 'none', padding: 0, cursor: disabled ? 'default' : 'pointer', flexShrink: 0, opacity: disabled ? 0.5 : 1 }}>
      <span style={{ position: 'relative', width: 60, height: 34, borderRadius: r.full, background: isOn ? c.primary : c.edge, transition: 'background 160ms' }}>
        <span style={{ position: 'absolute', top: 3, left: isOn ? 29 : 3, width: 28, height: 28, borderRadius: '50%', background: c.text.onPrimary, boxShadow: '0 1px 3px rgba(0,0,0,0.35)', transition: 'left 160ms' }} />
      </span>
    </button>
  )
}

// Phone / Light / Dark as one segmented control, as in PearList. 'auto' follows
// the phone. Choices whose words do not fit next to each other go on a second row.
const THEME_CHOICES = [['auto', 'Phone'], ['light', 'Light'], ['dark', 'Dark']]
export function ThemePicker ({ value, onChange, choices = THEME_CHOICES, label = 'Theme' }) {
  return (
    <div role='radiogroup' aria-label={label} className='segmented' style={{ display: 'flex', flexWrap: 'wrap', gap: 4, padding: 4, borderRadius: r.xl, background: c.surface.input, border: `1px solid ${c.border}` }}>
      {choices.map(([key, text]) => {
        const on = value === key
        return (
          <button key={key} role='radio' aria-checked={on} onClick={() => onChange(key)}
            style={{ flex: '1 1 0', minWidth: 'min-content', padding: '6px 8px', minHeight: 52, borderRadius: r.lg, border: 'none', background: on ? c.primary : 'none', color: on ? c.text.onPrimary : c.text.primary, fontSize: 19, fontWeight: on ? 700 : 500, cursor: 'pointer' }}>{text}</button>
        )
      })}
    </div>
  )
}

// The suite's accordion card (PearList, PearCal, PearCircle): icon, title and a
// caret that turns when open, with a max-height body. `maxHeight` is only the
// animation's open bound; Settings sections grow with their content (devices,
// shares), so the default is generous.
export function Collapsible ({ title, icon: Icon, open, onToggle, maxHeight = 6000, children }) {
  return (
    <div style={{ background: c.surface.card, border: `1px solid ${c.border}`, borderRadius: r.lg, overflow: 'hidden', margin: '0 0 12px' }}>
      <button onClick={onToggle} aria-expanded={!!open} style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '16px 18px', minHeight: 60, background: 'none', border: 'none', cursor: 'pointer', color: c.text.primary, fontSize: 20, fontWeight: 600, textAlign: 'left' }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
          {Icon ? <Icon size={26} weight='regular' color={c.text.secondary} style={{ flexShrink: 0 }} /> : null}
          <span>{title}</span>
        </span>
        <CaretRight size={22} color={c.text.secondary} style={{ flexShrink: 0, transition: 'transform 0.3s', transform: open ? 'rotate(90deg)' : 'rotate(0deg)' }} />
      </button>
      {/* Closed: hidden from screen readers and keyboard focus too, not only from view. */}
      <div aria-hidden={!open} inert={!open} style={{ maxHeight: open ? maxHeight : 0, overflow: 'hidden', transition: 'max-height 0.35s cubic-bezier(0.4,0,0.2,1)' }}>
        <div style={{ padding: '0 18px 16px' }}>{children}</div>
      </div>
    </div>
  )
}

// A round icon button for an action on a row or card (the suite's preference:
// icons keep buttons the same size). `label` is what a screen reader says.
// tone 'danger' for removing something (red outline, warn haptic).
export function RoundIcon ({ icon: Icon, label, onClick, tone, disabled, haptic: cue }) {
  const color = tone === 'danger' ? 'var(--color-error)' : c.primary
  return (
    <button aria-label={label} title={label} disabled={disabled} onClick={onClick} data-haptic={cue || (tone === 'danger' ? 'warn' : undefined)}
      style={{ width: 52, height: 52, flexShrink: 0, borderRadius: '50%', border: `2px solid ${color}`, background: 'none', color, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1, padding: 0 }}>
      <Icon size={26} weight='bold' />
    </button>
  )
}

// A card's title with its actions (RoundIcon buttons) on the right.
export function CardHead ({ title, children }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <div style={{ flex: 1, minWidth: 0, fontWeight: 700 }}>{title}</div>
      {children}
    </div>
  )
}
