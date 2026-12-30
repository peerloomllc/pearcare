// PearCare RN shell. Three layers, as in the rest of the suite: this shell, the
// WebView React UI (src/ui, bundled into assets/app-ui.bundle) and the Bare
// worklet (src/bare.js, bundled into assets/bare-*.bundle).
//
// The shell starts the worklet, relays { id, method, args } from the UI to it,
// and owns everything the OS does: notifications, exact alarm checks, haptics.
// Methods starting with 'shell:' are answered here; everything else goes to the
// worklet.

import { useEffect, useRef, useState } from 'react'
import { View, Platform, StatusBar, BackHandler, AppState, NativeModules, Share, Linking, Appearance, KeyboardAvoidingView, PermissionsAndroid, PixelRatio } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { WebView } from 'react-native-webview'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Worklet } from 'react-native-bare-kit'
import b4a from 'b4a'
import { Asset } from 'expo-asset'
import * as FileSystem from 'expo-file-system/legacy'
import * as Haptics from 'expo-haptics'
import * as Notifications from 'expo-notifications'
import * as SecureStore from 'expo-secure-store'
import { uuid } from 'expo-modules-core'
import { excludeFromBackup } from '../modules/backup-exclusion'
import { requestLocalNetworkPermission } from '../modules/local-network'
import {
  setupNotifications, notificationsStatus, requestNotifications, openNotificationSettings, exactAlarmStatus,
  openExactAlarmSettings, syncReminders, remindLater, hideNames,
} from '../lib/reminders'
import { drainTaps, onTapQueued, clearTaps } from '../lib/taps'
import { sendBackup, saveBackup, pickBackup, openBackup, readBackupPassword, forgetBackupPassword, deleteBackupCopies } from '../lib/backup'
import { notifyHelpRequest } from '../lib/helpAlerts'
import { namesHidden } from '../lib/hideNames'
import { lockIsOn, saveLock, canAuthenticate, promptUnlock, LockCover, LOCK_GRACE_MS } from '../lib/appLock'
import { syncKeepConnected, stopKeepConnected, isKeepingConnected, keepConnectedInfo, setKeepConnected } from '../lib/keepConnected'

const APP_STORE_DIR = 'pearcare'
// The WebView only ever shows the app's own page (from PearNote). Android
// reports a message's sender as an origin, with no trailing slash.
const PAGE_URL = 'https://localhost/'
const isOwnPage = (url: any) => url === 'about:blank' || /^https:\/\/localhost(\/|$)/.test(String(url))
// A web link opens in the phone's browser; anything else is dropped.
const onShouldStartLoad = (req: any) => {
  if (isOwnPage(req.url)) return true
  if (req.isTopFrame !== false && /^(https?|mailto|tel):/i.test(req.url)) Linking.openURL(req.url).catch(() => {})
  return false
}
// The paper color of each theme (DESIGN.md surface-base), for the moments the
// page has not painted yet: boot, a WebView reload, the error screen. The UI
// reports the theme it shows ('shell:statusBar:set') and it is kept for the
// next start; before the first report it follows the phone, as the UI's
// default 'Phone' theme does.
const PAPER = { light: '#f4efe4', dark: '#1c1915' } as const
type Theme = keyof typeof PAPER
const BG = PAPER.light
const SHELL_THEME_KEY = 'pearcare:shellTheme'
const phoneTheme = (): Theme => (Appearance.getColorScheme() === 'dark' ? 'dark' : 'light')
// Text size, a percentage of the normal size (Settings > Text size). Android
// scales the WebView's text with textZoom; iOS with -webkit-text-size-adjust.
// Both scale text only, so boxes and buttons grow to fit it.
const TEXT_SIZE_KEY = 'pearcare:textSize'
// The default (src/textSize.js), kept only so the next start paints at that size.
const TEXT_SIZE_AUTO_KEY = 'pearcare:textSizeAuto'
// Until the person picks one, the UI applies a default from the phone's text size
// and the profile without storing it (shell:textSize:set with auto).
// Small was 80% until 2026-11-30; it took secondary text under DESIGN.md's
// 17px floor, so it is now 90% and a stored 80 reads as 90.
const TEXT_SIZES = [90, 100, 120, 140]
const cleanTextSize = (n: any) => (Number(n) === 80 ? 90 : TEXT_SIZES.includes(Number(n)) ? Number(n) : 100)
async function loadTextSize (): Promise<number> {
  try { return cleanTextSize((await AsyncStorage.getItem(TEXT_SIZE_KEY)) ?? (await AsyncStorage.getItem(TEXT_SIZE_AUTO_KEY))) } catch { return 100 }
}
async function loadShellTheme (): Promise<Theme> {
  try {
    const t = await AsyncStorage.getItem(SHELL_THEME_KEY)
    if (t === 'light' || t === 'dark') return t
  } catch {}
  return phoneTheme()
}

// --- worklet + IPC (module-scoped so it survives remounts) -----------------
let _worklet: any = null
let _workletStarted = false
let _initError: string | null = null
// The data on this phone was copied from another one, so the storage refuses it. The
// page then offers to start again (src/ui/Copied.jsx).
let _copied = false
let _initDone = false
let _webViewRef: { current: any } | null = null
const _pending = new Map<number, (msg: any) => void>()
let _nextId = 1

function sendToWorklet (msg: any) {
  // No worklet (not started, or being replaced): answer at once instead of
  // letting the call wait out its whole timeout.
  if (!_worklet) {
    const done = msg && msg.id != null ? _pending.get(msg.id) : null
    if (done) { _pending.delete(msg.id); done({ id: msg.id, error: 'the engine is not running yet' }) }
    return
  }
  try {
    _worklet.IPC.write(b4a.from(JSON.stringify(msg) + '\n'))
  } catch (e: any) {
    const done = msg && msg.id != null ? _pending.get(msg.id) : null
    if (done) { _pending.delete(msg.id); done({ id: msg.id, error: e?.message ?? String(e) }) }
  }
}
// Every worklet call is bounded, so a stalled worklet shows an error instead of
// a screen that never loads.
const IPC_TIMEOUT_MS = 20_000
const IPC_TIMEOUT_SLOW_MS = 120_000
const SLOW_METHODS = new Set(['init', 'profile:create', 'care:status', 'device:startPairing', 'device:remove', 'help:remove', 'backup:make'])
// Pairing with a seeder waits up to its 5-minute pairing window (core's
// PAIR_WINDOW_MS); answering "could not reach" after 20 s while it was still
// trying sent the person away from a pairing that might have worked.
// A long care log takes a while to open from a backup.
const PAIR_METHODS = new Set(['seeder:pair', 'backup:open'])
const IPC_TIMEOUT_PAIR_MS = 330_000
// The person has to tap Link on the other phone first. A code lasts 10 minutes.
const LINK_TIMEOUT_MS = 11 * 60_000
function callRaw (method: string, args: any = {}): Promise<any> {
  return new Promise((resolve) => {
    const id = _nextId++
    const ms = method === 'device:consumePairLink' ? LINK_TIMEOUT_MS : PAIR_METHODS.has(method) ? IPC_TIMEOUT_PAIR_MS : SLOW_METHODS.has(method) ? IPC_TIMEOUT_SLOW_MS : IPC_TIMEOUT_MS
    const timer = setTimeout(() => {
      if (!_pending.delete(id)) return
      resolve({ id, error: `the engine did not answer ${method} within ${Math.round(ms / 1000)}s` })
    }, ms)
    _pending.set(id, (msg) => { clearTimeout(timer); resolve(msg) })
    sendToWorklet({ id, method, args })
  })
}
// A plain name for this device: its name in Your devices until the person changes it,
// and in the question on the other phone while linking.
function deviceModel (): string {
  const k: any = (Platform as any).constants || {}
  if (Platform.OS !== 'android') return (Platform as any).isPad ? 'iPad' : 'iPhone'
  const model = [k.Manufacturer, k.Model].filter(Boolean).join(' ').trim() || 'Android phone'
  return model.charAt(0).toUpperCase() + model.slice(1)
}
function emitEvent (event: string, data?: any) {
  _webViewRef?.current?.injectJavaScript(`window.__pearEvent(${JSON.stringify(event)}, ${JSON.stringify(data ?? null)}); true;`)
}

// Show reminders even when the app is in front.
Notifications.setNotificationHandler({
  handleNotification: async (n) => ({
    shouldShowBanner: (n.request.content as any).interruptionLevel !== 'passive', shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false,
  }),
})

// --- the recovery phrase lives in the OS keystore ---------------------------
// The worklet cannot reach secure storage, so the shell owns it (as PearList):
// at boot it hands the stored phrase in ('device:provisionMnemonic'), and when
// the worklet mints a new one it sends it out as a 'deviceLink:mnemonic' event,
// which is written here. A read that fails is reported as unreadable, which is
// not "no phrase": the worklet then refuses to mint a replacement identity.
const MNEMONIC_STORE_KEY = 'pearcare.deviceLink.mnemonic'
async function loadStoredMnemonic (): Promise<{ readable: boolean, mnemonic: string | null }> {
  try {
    return { readable: true, mnemonic: await SecureStore.getItemAsync(MNEMONIC_STORE_KEY) }
  } catch (e: any) {
    console.warn('[pearcare] recovery phrase not readable: ' + (e?.message ?? String(e)))
    return { readable: false, mnemonic: null }
  }
}
async function storeMnemonic (mnemonic: string) {
  try {
    // Readable after the first unlock (so a background start works), never in
    // an iCloud or Android backup.
    await SecureStore.setItemAsync(MNEMONIC_STORE_KEY, mnemonic, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY })
  } catch (e: any) {
    console.warn('[pearcare] recovery phrase not stored: ' + (e?.message ?? String(e)))
  }
}

// One start at a time: a second caller (a remounted Shell during boot) waits
// for the same start instead of getting a false "started" while it runs.
let _startPromise: Promise<string | null> | null = null
function startWorklet (opts: { startOver?: boolean } = {}): Promise<string | null> {
  if (!_startPromise) {
    _startPromise = startWorkletOnce(opts).catch((e) => {
      _startPromise = null
      _workletStarted = false
      throw e
    })
  }
  return _startPromise
}

// The page's own storage, on iPhone. The folder is made when the page first loads, so
// this runs then too.
function excludePageFromBackup () {
  const documents = FileSystem.documentDirectory!.replace(/^file:\/\//, '').replace(/\/$/, '')
  return excludeFromBackup(documents.replace(/\/Documents$/, '/Library/WebKit'))
}

// startOver: only after the person tapped "Start again on this phone" (shell:startOver).
// Core then sets the copied data aside and starts empty.
async function startWorkletOnce ({ startOver = false } = {}): Promise<string | null> {
  _workletStarted = true
  const asset = Asset.fromModule(
    Platform.OS === 'ios' ? require('../assets/bare-ios.bundle') : require('../assets/bare-universal.bundle')
  )
  await asset.downloadAsync()
  const bundle = await FileSystem.readAsStringAsync(asset.localUri!, { encoding: FileSystem.EncodingType.Base64 })

  _worklet = new Worklet()
  await _worklet.start('/app.bundle', b4a.from(bundle, 'base64'))

  let buf = b4a.alloc(0)
  _worklet.IPC.on('data', (chunk: any) => {
    const bytes = typeof chunk === 'string' ? b4a.from(chunk) : chunk
    buf = buf.length ? b4a.concat([buf, bytes]) : bytes
    let nl
    while ((nl = b4a.indexOf(buf, 0x0a)) !== -1) {
      const line = b4a.toString(buf.subarray(0, nl))
      buf = buf.subarray(nl + 1)
      if (!line) continue
      try {
        const msg = JSON.parse(line)
        if (msg.id != null && _pending.has(msg.id)) { _pending.get(msg.id)!(msg); _pending.delete(msg.id) }
        else if (msg.event === 'deviceLink:mnemonic') {
          // Never forwarded to the WebView.
          if (typeof msg.data?.mnemonic === 'string') storeMnemonic(msg.data.mnemonic)
        }
        else if (msg.event === 'help:request') { notifyHelpRequest(msg.data); emitEvent(msg.event, msg.data) }
        else if (msg.event) {
          if (msg.event === 'help:changed') syncKeepConnected(call, AppState.currentState === 'active').catch(() => {})
          if (msg.event === 'group:updated' || msg.event === 'care:changed') resyncRemindersSoon()
          emitEvent(msg.event, msg.data)
        }
      } catch {}
    }
  })

  const dataDir = FileSystem.documentDirectory!.replace(/^file:\/\//, '').replace(/\/$/, '')
  // Keep the care log out of iCloud Backup (Android does this declaratively, see
  // plugins/with-android-backup-exclusion.js). Create the folder first so the flag
  // is set before any data lands in it.
  try { await FileSystem.makeDirectoryAsync(FileSystem.documentDirectory! + APP_STORE_DIR, { intermediates: true }) } catch {}
  await excludeFromBackup(`${dataDir}/${APP_STORE_DIR}`)
  await excludePageFromBackup()
  await deleteBackupCopies()
  // Have iOS ask about the local network, so phones on the same Wi-Fi connect directly
  // (modules/local-network, from PearNote). No-op off iOS.
  requestLocalNetworkPermission()
  const initRes = await callRaw('init', { dataDir, startOver })
  _copied = initRes?.code === 'DEVICE_FILE'
  // Before anything can start the personal base (care:status, the tap drain).
  try {
    const stored = await loadStoredMnemonic()
    await callRaw('device:provisionMnemonic', { mnemonic: stored.mnemonic, storeReadable: stored.readable })
  } catch (e: any) {
    console.warn('[pearcare] recovery phrase not provisioned: ' + (e?.message ?? String(e)))
  }
  _initDone = !initRes?.error
  if (initRes?.error) _initError = `dataDir=${dataDir}\n${String(initRes.error)}`
  return _initError
}

// Throw the worklet away and start a clean one, after "Set this phone up
// again" (shell:erase): its corestore is closed and its files are gone. Also after
// "Start again on this phone" (shell:startOver), with copied data.
async function restartWorklet (opts: { startOver?: boolean } = {}): Promise<string | null> {
  try { _worklet?.terminate() } catch {}
  _worklet = null
  _workletStarted = false
  _startPromise = null
  _initError = null
  _initDone = false
  // Settle every call still waiting on the old worklet, so a reminder sync or
  // tap drain in flight finishes instead of hanging until the app is closed.
  for (const resolve of [..._pending.values()]) { try { resolve({ error: 'PearCare was reset' }) } catch {} }
  _pending.clear()
  return startWorklet(opts)
}

const escapeHtml = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[c])
function errorHtml (err: string) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" /></head><body style="margin:0;background:${BG};color:#2a2620;font:20px/1.5 -apple-system,BlinkMacSystemFont,system-ui,sans-serif;padding:32px 24px"><h2 style="font-size:26px;margin:0 0 12px">PearCare could not start</h2><p>Your information is still on this phone. Close the app completely and open it again. If it keeps happening, send us the text below.</p><pre style="white-space:pre-wrap;word-break:break-word;background:#eee;border-radius:12px;padding:12px;font:13px/1.5 ui-monospace,monospace">${escapeHtml(err)}</pre></body></html>`
}

function buildHtml (jsBundle: string, bg: string, textSize = 100, scene: number | null = null) {
  const platform = JSON.stringify(Platform.OS)
  const shot = scene != null ? `window.__PEARCARE_SCREENSHOT_SCENE=${scene};` : ''
  const copied = _copied ? 'window.__pearCopied=true;' : ''
  // Only these scripts run, and the page loads nothing from the internet
  // (assets/index.html has the same policy, scripts/build-ui.mjs).
  const nonce = uuid.v4()
  const csp = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'`
  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><meta http-equiv="Content-Security-Policy" content="${csp}" /><meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" /><style>html,body,#root{height:100%;margin:0;padding:0;background:${bg}}body{-webkit-text-size-adjust:${textSize}%;-webkit-tap-highlight-color:transparent;overscroll-behavior:none}</style><script nonce="${nonce}">window.__pearPlatform=${platform};${copied}${shot}</script></head><body><div id="root"></div><script nonce="${nonce}">${jsBundle}</script></body></html>`
}
async function loadUiHtml (bg: string, textSize = 100, scene: number | null = null) {
  const asset = Asset.fromModule(require('../assets/app-ui.bundle'))
  await asset.downloadAsync()
  const js = await FileSystem.readAsStringAsync(asset.localUri!, { encoding: FileSystem.EncodingType.UTF8 })
  return buildHtml(js, bg, textSize, scene)
}

// Store screenshot mode (src/ui/screenshot-fixtures.js): a file named
// screenshot-scene in the documents folder holds a scene number. Only the
// capture scripts write it, through `adb shell run-as` (debug builds only) or
// `xcrun simctl` (Simulator). The UI then runs on canned data, and the shell
// starts no worklet and asks for no permission.
async function readScreenshotScene (): Promise<number | null> {
  try {
    const txt = await FileSystem.readAsStringAsync(FileSystem.documentDirectory + 'screenshot-scene')
    const n = parseInt(String(txt).trim(), 10)
    return Number.isInteger(n) ? n : null
  } catch { return null }
}

const call = (method: string, args?: any) => callRaw(method, args)

// Invite links, "Can see" and "Can help" (src/shareLink.js grammar). The shell
// keeps the last one that opened the app until the UI takes it
// ('shell:link:take'), so a link from a cold start waits for the UI to load,
// and one that arrives while the app runs is also announced with a
// 'link:invite' event.
// Also the own-device link (src/pairLink.js): pearcare://pair?... or
// pear://pearcare/pair?..., which opens the join screen's "Link this phone".
const INVITE_LINK_RE = /^((https:\/\/peerloomllc\.com\/care|pear:\/\/pearcare|pearcare:\/)\/(see|help)(?![a-z])|(pear:\/\/pearcare|pearcare:\/)\/pair\?)/i
let _pendingLink: string | null = null
// Read once per process: after a remount getInitialURL returns the same link,
// which must not reopen the join screen once the UI took it.
let _initialLink: Promise<void> | null = null
function readInitialLink () {
  if (!_initialLink) {
    _initialLink = Linking.getInitialURL()
      .then((url) => { if (url && INVITE_LINK_RE.test(url)) _pendingLink = url })
      .catch(() => {})
  }
  return _initialLink
}

// Look for the other phones again (src/rediscover.js): on start, on every
// return to the front and every 45 s while PearCare is in front.
const REDISCOVER_MS = 45 * 1000
let _rediscoverTimer: any = null
function rediscoverNow () { callRaw('swarm:rediscover', {}).catch(() => {}) }
function keepRediscovering (on: boolean) {
  if (_rediscoverTimer) { clearInterval(_rediscoverTimer); _rediscoverTimer = null }
  if (on) _rediscoverTimer = setInterval(rediscoverNow, REDISCOVER_MS)
}

// A change from another phone (a helper adds a pill, an own device marks one)
// reschedules this phone's reminders, and clears one already on screen for a
// pill marked elsewhere. With PearCare closed this runs only while it stays
// connected (lib/keepConnected.ts); otherwise on the next open, as before.
// Called straight away, not after a timer: React Native timers stall while the
// app is in the background, and syncReminders already folds a burst of calls
// into one more run.
function resyncRemindersSoon () {
  if (!_initDone) return
  syncReminders(call).catch(() => {})
}

// The worklet cannot see which time zone this phone is in (src/zone.js).
async function notePhone () {
  try { await call('phone:note', { zone: Intl.DateTimeFormat().resolvedOptions().timeZone }) } catch {}
}

// Drain queued notification taps into the log, then move the reminder window on
// (a drained "Took it" cancels that occurrence's reminders).
function drainAndSync () {
  notePhone()
    .then(() => drainTaps(call))
    .then((r) => { if (r?.marked) emitEvent('care:changed', { from: 'notification' }) })
    .catch(() => {})
    .finally(() => { syncReminders(call).catch(() => {}) })
}

const { WebViewRecovery } = NativeModules
const WEBVIEW_RECOVERY_MIN_BG_MS = 20_000
let _backgroundedAt = 0
let _osUiActive = false
const BOOT_WATCHDOG_MS = 45_000

export default function Shell () {
  const webViewRef = useRef<any>(null)
  const [html, setHtml] = useState<string | null>(null)
  const [webViewGen, setWebViewGen] = useState(0)
  const webViewLoaded = useRef(false)
  const canBackRef = useRef(false)
  const insets = useSafeAreaInsets()
  const [theme, setThemeState] = useState<Theme>(phoneTheme)
  const themeRef = useRef<Theme>(theme)
  const [textSize, setTextSize] = useState(100)
  // "Lock the app" (lib/appLock.tsx). `locked`: the cover is up. needsAuth: the person
  // still has to unlock; without it the cover goes again when the app is back in front.
  const [locked, setLocked] = useState(false)
  const [unlocking, setUnlocking] = useState(false)
  const lockOnRef = useRef(false)
  const lockedRef = useRef(false)
  const needsAuthRef = useRef(false)
  const unlockingRef = useRef(false)
  const leftAt = useRef(0)

  useEffect(() => { _webViewRef = webViewRef })

  const cover = (v: boolean) => { lockedRef.current = v; setLocked(v) }
  // The page itself is hidden too, also for screen readers and keyboards.
  const hidePage = () => {
    webViewRef.current?.injectJavaScript(`document.documentElement.style.visibility='${needsAuthRef.current ? 'hidden' : ''}'; true;`)
  }
  const setNeedsAuth = (v: boolean) => { needsAuthRef.current = v; hidePage() }
  const lockOff = () => { lockOnRef.current = false; leftAt.current = 0; setNeedsAuth(false); cover(false) }
  const tryUnlock = async () => {
    if (unlockingRef.current) return
    unlockingRef.current = true
    setUnlocking(true)
    try {
      if (!(await canAuthenticate())) { await saveLock(false); lockOff() } // nothing left to ask for
      else if (await promptUnlock()) { leftAt.current = 0; setNeedsAuth(false); cover(false) } // typing the code may take minutes
    } finally { unlockingRef.current = false; setUnlocking(false) }
  }
  // The cover goes up before the page has drawn anything.
  useEffect(() => {
    lockIsOn().then((on) => {
      if (!on) return
      lockOnRef.current = true
      setNeedsAuth(true)
      cover(true)
      return tryUnlock()
    }).catch(() => {})
  }, [])

  const injectInsets = () => {
    webViewRef.current?.injectJavaScript(
      `(function(){var d=document.documentElement.style;` +
      `d.setProperty('--pear-safe-top','${insets.top}px');` +
      `d.setProperty('--pear-safe-bottom','${insets.bottom}px');` +
      `d.setProperty('--pear-safe-left','${insets.left}px');` +
      `d.setProperty('--pear-safe-right','${insets.right}px');})(); true;`
    )
  }
  useEffect(() => { if (webViewLoaded.current) injectInsets() }, [insets.top, insets.bottom, insets.left, insets.right])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const scene = await readScreenshotScene()
      if (scene != null) {
        themeRef.current = 'light'
        if (!cancelled) { setThemeState('light'); setHtml(await loadUiHtml(PAPER.light, 100, scene)) }
        return
      }
      const bootTheme = await loadShellTheme()
      const bootText = await loadTextSize()
      if (!cancelled) { themeRef.current = bootTheme; setThemeState(bootTheme); setTextSize(bootText) }
      await setupNotifications()
      const initErr = await startWorklet()
      if (cancelled) return
      setHtml(initErr && !_copied ? errorHtml(initErr) : await loadUiHtml(PAPER[themeRef.current], bootText))
      if (!initErr) { drainAndSync(); rediscoverNow(); keepRediscovering(true); syncKeepConnected(call, true).catch(() => {}) }
    })().catch((e) => { if (!cancelled) setHtml(errorHtml('shell boot failed: ' + (e?.message ?? String(e)))) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (html) return undefined
    const t = setTimeout(() => {
      setHtml((cur) => cur || errorHtml('the app did not finish starting within ' + Math.round(BOOT_WATCHDOG_MS / 1000) + 's'))
    }, BOOT_WATCHDOG_MS)
    return () => clearTimeout(t)
  }, [html])

  // Invite links: from a cold start and while the app runs.
  useEffect(() => {
    readInitialLink()
    const sub = Linking.addEventListener('url', ({ url }) => {
      if (!url || !INVITE_LINK_RE.test(url)) return
      _pendingLink = url
      if (webViewLoaded.current) emitEvent('link:invite', { url })
    })
    return () => sub.remove()
  }, [])

  // Taps on "Took it" / "Later" are queued natively (even with no JS running);
  // drain them on start, on every open and whenever one lands while we are alive.
  useEffect(() => onTapQueued(() => { if (_initDone) drainAndSync() }), [])

  // Every app open: move the reminder window forward, and tell the UI so it can
  // recheck the alarms permission (the person may have just changed it).
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active' && _initDone) {
        drainAndSync()
        emitEvent('app:active')
        rediscoverNow()
        keepRediscovering(true)
        syncKeepConnected(call, true).catch(() => {})
      }
      // Staying connected (lib/keepConnected.ts): bare-kit's own AppState
      // listener has just suspended the worklet; wake it and keep looking for
      // the other phones. Otherwise stop looking while in the background.
      if (s === 'background') {
        if (isKeepingConnected()) setTimeout(() => { try { _worklet?.resume() } catch {} }, 0)
        else keepRediscovering(false)
      }
      // The cover goes up as soon as the app is no longer in front, before iPhone takes
      // the picture for the app switcher.
      if (lockOnRef.current) {
        if (s === 'background' || s === 'inactive') {
          if (leftAt.current === 0) leftAt.current = Date.now()
          cover(true)
        } else if (s === 'active') {
          const awayMs = leftAt.current ? Date.now() - leftAt.current : 0
          leftAt.current = 0
          if (awayMs >= LOCK_GRACE_MS) { setNeedsAuth(true); tryUnlock() } else if (!needsAuthRef.current) cover(false)
        }
      }
      if (Platform.OS !== 'android') return
      if (s === 'background' || s === 'inactive') {
        if (_backgroundedAt === 0) _backgroundedAt = Date.now()
      } else if (s === 'active') {
        const bgMs = _backgroundedAt ? Date.now() - _backgroundedAt : 0
        _backgroundedAt = 0
        const fromOsUi = _osUiActive
        _osUiActive = false
        // GrapheneOS WebView resume freeze, see plugins/with-android-webview-recovery.js.
        if (!fromOsUi && bgMs >= WEBVIEW_RECOVERY_MIN_BG_MS && WebViewRecovery?.terminateRenderer) {
          WebViewRecovery.terminateRenderer().catch(() => {})
        }
      }
    })
    return () => sub.remove()
  }, [])

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (lockedRef.current) return false
      if (canBackRef.current) { emitEvent('back'); return true }
      return false
    })
    return () => sub.remove()
  }, [])

  // The phone switched light or dark: tell the UI, for its 'Phone' theme.
  useEffect(() => {
    const sub = Appearance.addChangeListener(({ colorScheme }) => {
      emitEvent('shell:colorScheme', { scheme: colorScheme === 'dark' ? 'dark' : 'light' })
    })
    return () => sub.remove()
  }, [])

  const reply = (id: number, result: any) =>
    webViewRef.current?.injectJavaScript(`window.__pearResponse(${JSON.stringify({ id, result: result ?? null })}); true;`)
  const replyError = (id: number, error: any) =>
    webViewRef.current?.injectJavaScript(`window.__pearResponse(${JSON.stringify({ id, error: String(error) })}); true;`)

  const onMessage = async (e: any) => {
    if (!isOwnPage(e.nativeEvent.url)) return
    let msg: any
    try { msg = JSON.parse(e.nativeEvent.data) } catch { return }
    const { id, method, args } = msg
    try {
      switch (method) {
        case 'shell:haptic': {
          // Kinds as in PearList: light for an ordinary tap, success for
          // completing something, warn for a destructive choice.
          const k = args?.kind
          try {
            if (k === 'success') await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
            else if (k === 'warn') await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
            else if (k === 'medium') await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
            else await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
          } catch {}
          return reply(id, { ok: true })
        }
        case 'shell:openUrl': {
          if (!/^(https|mailto|lightning|bitcoin):/i.test(String(args?.url))) return replyError(id, 'this link cannot be opened')
          await Linking.openURL(String(args.url)); return reply(id, { ok: true })
        }
        case 'shell:canOpenURL': {
          // The donation sheet asks whether a Lightning wallet is installed
          // (lightning: is declared in plugins/with-android-queries.js).
          try { return reply(id, { can: !!(await Linking.canOpenURL(String(args?.url ?? ''))) }) } catch { return reply(id, { can: false }) }
        }
        case 'shell:share': {
          _osUiActive = true
          try {
            const res = await Share.share({ message: args?.text ?? '', title: args?.title ?? '' })
            if (_backgroundedAt === 0) _osUiActive = false
            return reply(id, { ok: res.action !== Share.dismissedAction })
          } catch (err) {
            _osUiActive = false
            throw err
          }
        }
        // The phone's light or dark setting, for the UI's 'Phone' theme.
        // Changes arrive as the 'shell:colorScheme' event (see above).
        // The QR scanner (src/ui/Scanner.jsx) uses the WebView's camera. Android
        // needs the app's CAMERA permission first; on iOS the WebView asks itself
        // (NSCameraUsageDescription), and mediaCapturePermissionGrantType below
        // stops a second, web-style prompt.
        // A plain name for this device, used when the person has not named it
        // (Settings > Your devices): the model on Android, iPhone or iPad on iOS.
        case 'shell:backup:password':
          return reply(id, { password: await readBackupPassword() })
        case 'shell:backup:send':
        case 'shell:backup:save':
        case 'shell:backup:pick': {
          // The page is not reloaded after these, however long the other app was open.
          _osUiActive = true
          try {
            return reply(id, method === 'shell:backup:pick' ? await pickBackup() : await (method === 'shell:backup:send' ? sendBackup : saveBackup)(call, args || {}))
          } finally { if (_backgroundedAt === 0) _osUiActive = false }
        }
        case 'shell:backup:open':
          return reply(id, await openBackup(call, String(args?.password || '')))
        case 'shell:deviceModel': return reply(id, { model: deviceModel() })
        case 'shell:camera:allow': {
          if (Platform.OS !== 'android') return reply(id, { granted: true })
          try {
            const perm = PermissionsAndroid.PERMISSIONS.CAMERA
            if (await PermissionsAndroid.check(perm)) return reply(id, { granted: true })
            _osUiActive = true
            const granted = (await PermissionsAndroid.request(perm)) === PermissionsAndroid.RESULTS.GRANTED
            if (_backgroundedAt === 0) _osUiActive = false
            return reply(id, { granted })
          } catch { _osUiActive = false; return reply(id, { granted: false }) }
        }
        case 'shell:textSize:get':
          return reply(id, { size: await loadTextSize(), stored: !!(await AsyncStorage.getItem(TEXT_SIZE_KEY).catch(() => null)), phone: PixelRatio.getFontScale() })
        case 'shell:textSize:set': {
          const size = cleanTextSize(args?.size)
          setTextSize(size)
          AsyncStorage.setItem(args?.auto ? TEXT_SIZE_AUTO_KEY : TEXT_SIZE_KEY, String(size)).catch(() => {})
          if (Platform.OS === 'ios') webViewRef.current?.injectJavaScript(`document.body.style.webkitTextSizeAdjust='${size}%'; true;`)
          return reply(id, { size })
        }
        case 'shell:colorScheme:get':
          return reply(id, { scheme: Appearance.getColorScheme() === 'dark' ? 'dark' : 'light' })
        // The theme the UI now shows: status bar icons, the background behind
        // the page, and the next start's first paint follow it.
        case 'shell:statusBar:set': {
          const t: Theme = args?.theme === 'dark' ? 'dark' : 'light'
          themeRef.current = t
          setThemeState(t)
          AsyncStorage.setItem(SHELL_THEME_KEY, t).catch(() => {})
          // iOS: pin the keyboard and other native UI to the app's theme, or with
          // null let them follow the phone. Not on Android, where it sets the
          // night mode and can recreate the activity.
          if (Platform.OS === 'ios' && args && 'override' in args) {
            Appearance.setColorScheme(args.override === 'light' || args.override === 'dark' ? args.override : null)
          }
          return reply(id, { ok: true })
        }
        case 'shell:link:take': {
          await readInitialLink()
          const url = _pendingLink
          _pendingLink = null
          return reply(id, { url })
        }
        case 'shell:navState': {
          canBackRef.current = !!args?.canGoBack
          return reply(id, { ok: true })
        }
        case 'shell:notifications:status':
          return reply(id, await notificationsStatus())
        case 'shell:notifications:request': {
          _osUiActive = true
          try {
            const r = await requestNotifications()
            if (_backgroundedAt === 0) _osUiActive = false
            if (r.granted) syncReminders(call).catch(() => {})
            return reply(id, r)
          } catch (err) {
            _osUiActive = false
            throw err
          }
        }
        case 'shell:notifications:open': {
          _osUiActive = true
          try {
            await openNotificationSettings(args?.channel === true)
            return reply(id, { ok: true })
          } catch (err) {
            _osUiActive = false
            throw err
          }
        }
        // "Set this phone up again": everything PearCare holds on this phone
        // goes, so it can be linked again with a new identity. The worklet
        // clears its database first (data:erase), then the files, the recovery
        // phrase, the shell's own settings and every reminder go, and a fresh
        // worklet and screen start on the welcome page.
        // "Start again on this phone" (src/ui/Copied.jsx) does the same with data that
        // was copied from another phone, but keeps the copy: core sets it aside.
        case 'shell:startOver':
        case 'shell:erase': {
          const startOver = method === 'shell:startOver'
          if (startOver && !_copied) return replyError(id, 'nothing to start over')
          const w = startOver ? null : await callRaw('data:erase', {})
          const erased = !(w && w.error)
          if (!erased) {
            reply(id, { ok: false, filesGone: false, reason: w?.error || 'erase failed' })
            return
          }
          await stopKeepConnected()
          let filesGone = false
          if (!startOver) try { await FileSystem.deleteAsync(FileSystem.documentDirectory + APP_STORE_DIR, { idempotent: true }); filesGone = true } catch {}
          try { await SecureStore.deleteItemAsync(MNEMONIC_STORE_KEY) } catch {}
          await forgetBackupPassword()
          await deleteBackupCopies()
          try { await AsyncStorage.clear() } catch {}
          try { await Notifications.cancelAllScheduledNotificationsAsync() } catch {}
          try { await Notifications.dismissAllNotificationsAsync() } catch {}
          try { await clearTaps() } catch {}
          lockOff()
          setTextSize(100)
          reply(id, { ok: true, filesGone, reason: null })
          const err = await restartWorklet({ startOver })
          if (!err) { rediscoverNow(); keepRediscovering(true); syncKeepConnected(call, true).catch(() => {}) }
          webViewLoaded.current = false
          setHtml(err ? errorHtml(err) : await loadUiHtml(PAPER[themeRef.current], 100))
          setWebViewGen((g) => g + 1)
          return
        }
        case 'shell:keepConnected:get':
          return reply(id, await keepConnectedInfo(call))
        case 'shell:keepConnected:set':
          return reply(id, await setKeepConnected(call, !!args?.on))
        case 'shell:hideNames:get':
          return reply(id, { on: await namesHidden() })
        case 'shell:hideNames:set':
          await hideNames(call, !!args?.on)
          return reply(id, { on: await namesHidden() })
        // `available`: this phone has a code, fingerprint or face to ask for.
        case 'shell:lock:get':
          return reply(id, { on: lockOnRef.current, available: await canAuthenticate() })
        case 'shell:lock:set': {
          const want = !!args?.on
          if (want === lockOnRef.current) return reply(id, { on: want, available: await canAuthenticate() })
          if (!(await canAuthenticate())) {
            if (!want) { await saveLock(false); lockOff() }
            return reply(id, { on: false, available: false })
          }
          // On: first see that they can get back in. Off: only for who can unlock.
          if (unlockingRef.current) return reply(id, { on: !want, available: true, refused: true })
          unlockingRef.current = true
          const ok = await promptUnlock(want ? 'Lock PearCare' : 'Turn off the lock').finally(() => { unlockingRef.current = false })
          if (!ok) return reply(id, { on: !want, available: true, refused: true })
          await saveLock(want)
          if (want) lockOnRef.current = true
          else lockOff()
          return reply(id, { on: want, available: true })
        }
        case 'shell:alarms:status':
          return reply(id, await exactAlarmStatus())
        case 'shell:alarms:open': {
          _osUiActive = true
          try {
            const opened = await openExactAlarmSettings()
            if (!opened) _osUiActive = false
            return reply(id, { opened })
          } catch (err) {
            _osUiActive = false
            throw err
          }
        }
        case 'shell:reminders:later':
          return reply(id, await remindLater(call, args || {}))
        case 'shell:reminders:sync':
          await notePhone()
          return reply(id, await syncReminders(call))
        case 'shell:reminders:pending': {
          const all = await Notifications.getAllScheduledNotificationsAsync()
          return reply(id, { count: all.length })
        }
        default: {
          const wm = await callRaw(method, method === 'device:consumePairLink' ? { ...args, phoneName: deviceModel() } : args)
          if (wm?.error) return replyError(id, wm.error)
          return reply(id, wm?.result)
        }
      }
    } catch (err: any) {
      replyError(id, err?.message ?? String(err))
    }
  }

  const onLoad = () => {
    webViewLoaded.current = true
    excludePageFromBackup()
    injectInsets()
    if (needsAuthRef.current) hidePage()
  }

  const bg = PAPER[theme]
  const barStyle = theme === 'dark' ? 'light-content' : 'dark-content'
  const lockCover = locked && <LockCover dark={theme === 'dark'} bg={bg} scale={textSize / 100} busy={unlocking} onUnlock={tryUnlock} />
  if (!html) return <View style={{ flex: 1, backgroundColor: bg }}><StatusBar barStyle={barStyle} translucent backgroundColor='transparent' />{lockCover}</View>
  // iOS does not resize a WebView for the keyboard: it scrolls the whole page
  // instead, so the heading slid under the clock and the sticky Back/Next sat
  // behind the keyboard (Simulator, 2026-11-29). Shrinking the WebView itself
  // keeps the page's own layout (100dvh, sticky footers) above the keyboard.
  // Android already resizes the window (adjustResize).
  // The WebView stays mounted under the cover, so the person finds their screen again.
  return (
    <View style={{ flex: 1, backgroundColor: bg }}>
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} enabled={Platform.OS === 'ios'} pointerEvents={locked ? 'none' : 'auto'} importantForAccessibility={locked ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={locked}>
      <StatusBar barStyle={barStyle} translucent backgroundColor='transparent' />
      <WebView
        key={webViewGen}
        ref={webViewRef}
        source={{ html, baseUrl: PAGE_URL }}
        onShouldStartLoadWithRequest={onShouldStartLoad}
        setSupportMultipleWindows={false}
        onMessage={onMessage}
        onLoad={onLoad}
        onRenderProcessGone={() => {
          // A new WebView, a reload of this one forgets textZoom.
          webViewLoaded.current = false
          setWebViewGen((g) => g + 1)
        }}
        onContentProcessDidTerminate={() => {
          webViewLoaded.current = false
          setWebViewGen((g) => g + 1)
        }}
        style={{ flex: 1, backgroundColor: bg }}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        textZoom={textSize}
        injectedJavaScript={Platform.OS === 'ios' ? `document.body.style.webkitTextSizeAdjust='${textSize}%'; true;` : undefined}
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        mediaCapturePermissionGrantType='grant'
        automaticallyAdjustContentInsets={false}
        contentInsetAdjustmentBehavior='never'
      />
    </KeyboardAvoidingView>
    {lockCover}
    </View>
  )
}
