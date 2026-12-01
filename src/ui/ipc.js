// IPC bridge to the shell and worklet, the suite's window.pear shape. The UI
// posts { id, method, args } through ReactNativeWebView; the shell answers with
// window.__pearResponse and pushes events with window.__pearEvent.

import { SCREENSHOT_SCENE, screenshotCall, installScreenshotEnv } from './screenshot-fixtures.js'

// Store screenshot mode (see screenshot-fixtures.js): canned answers instead
// of the shell and worklet.
if (SCREENSHOT_SCENE != null) installScreenshotEnv()

const pending = new Map()
let nextId = 1
const listeners = new Map()
const earlyEvents = []

if (typeof window !== 'undefined') {
  window.__pearResponse = (msg) => {
    const p = pending.get(msg.id)
    if (!p) return
    pending.delete(msg.id)
    if (msg.error) p.reject(new Error(msg.error))
    else p.resolve(msg.result)
  }
  window.__pearEvent = (name, data) => {
    const set = listeners.get(name)
    if (set && set.size) { for (const fn of set) { try { fn(data) } catch {} } } else earlyEvents.push([name, data])
  }
}

// After any of these the reminder window is rebuilt, so a new pill rings and a
// pill marked taken stops ringing.
const RESYNC_AFTER = new Set(['profile:create', 'profile:update', 'pref:set', 'item:add', 'item:update', 'item:delete', 'log:mark'])
let _resyncTimer = null
function scheduleResync () {
  if (_resyncTimer) return
  _resyncTimer = setTimeout(() => { _resyncTimer = null; call('shell:reminders:sync', {}).catch(() => {}) }, 300)
}

const CALL_TIMEOUT_MS = 30_000
const SLOW = new Set(['profile:create', 'care:status', 'help:remove'])
// These wait on a system dialog or settings screen.
const UNBOUNDED = new Set(['shell:notifications:request', 'shell:alarms:open'])

export function call (method, args) {
  if (SCREENSHOT_SCENE != null) return screenshotCall(method, args || {})
  if (typeof window === 'undefined' || !window.ReactNativeWebView) return Promise.reject(new Error('not running inside the app'))
  return new Promise((resolve, reject) => {
    const id = nextId++
    const ms = UNBOUNDED.has(method) ? 0 : SLOW.has(method) ? 150_000 : CALL_TIMEOUT_MS
    const timer = ms > 0 ? setTimeout(() => { if (pending.delete(id)) reject(new Error(method + ' timed out')) }, ms) : null
    pending.set(id, {
      resolve: (r) => { clearTimeout(timer); if (RESYNC_AFTER.has(method)) scheduleResync(); resolve(r) },
      reject: (e) => { clearTimeout(timer); reject(e) },
    })
    window.ReactNativeWebView.postMessage(JSON.stringify({ id, method, args: args || {} }))
  })
}

export function on (event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set())
  listeners.get(event).add(fn)
  for (let i = earlyEvents.length - 1; i >= 0; i--) {
    if (earlyEvents[i][0] === event) { const [, data] = earlyEvents.splice(i, 1)[0]; try { fn(data) } catch {} }
  }
  return () => listeners.get(event)?.delete(fn)
}

export function haptic (kind = 'light') { call('shell:haptic', { kind }).catch(() => {}) }
