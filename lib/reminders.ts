// Shell-side reminder scheduling (wire protocol section 7, spikes/reminders).
//
// The worklet holds the plan; this file turns it into OS one-shot notifications.
// It keeps a ROLLING WINDOW: the next few days of occurrences, at most
// MAX_PENDING in all, because iOS keeps only the next 64 pending notifications
// per app. It runs again after every plan or log change and on every app open,
// so the window keeps moving forward.
//
// Every occurrence's notification id is 'occ:{yyyymmdd}:{itemId}:{slot}', so it
// can be cancelled by the occurrence it belongs to. A "Later" repeat is
// 'later:' + that id.
//
// TODO(next slice): handle "Took it" and "Later" with the app CLOSED. Today the
// buttons only act through the JS listener below, so they work while the app is
// alive (foreground or background) and do nothing when it has been closed
// (FINDINGS.md: no app code runs, and "last response" keeps only one tap). The
// fix is native: an Android receiver and an iOS notification handler that queue
// the tap, dismiss the notification and reschedule "Later", with the worklet
// reading the queue on start. Tracked in TODO.md.

import { Platform, NativeModules } from 'react-native'
import * as Notifications from 'expo-notifications'

// eslint-disable-next-line @typescript-eslint/no-var-requires
const schedule = require('../src/schedule')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const voices = require('../src/voices')

export const CHANNEL_ID = 'reminders'
const WINDOW_DAYS = 3
const MAX_PENDING = 60
const LATER_MS = 10 * 60 * 1000

type Call = (method: string, args?: any) => Promise<any>

export async function setupNotifications () {
  await Notifications.setNotificationCategoryAsync('pill', [
    { identifier: 'took', buttonTitle: 'Took it', options: { opensAppToForeground: false } },
    { identifier: 'later', buttonTitle: 'Later', options: { opensAppToForeground: false } },
  ]).catch(() => {})
  await Notifications.setNotificationCategoryAsync('nudge', [
    { identifier: 'took', buttonTitle: 'Done', options: { opensAppToForeground: false } },
    { identifier: 'later', buttonTitle: 'Later', options: { opensAppToForeground: false } },
  ]).catch(() => {})
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
      name: 'Reminders',
      importance: Notifications.AndroidImportance.MAX,
      sound: 'default',
      vibrationPattern: [0, 400, 200, 400],
    }).catch(() => {})
  }
}

export async function notificationsGranted (): Promise<boolean> {
  try { return (await Notifications.getPermissionsAsync()).status === 'granted' } catch { return false }
}

export async function requestNotifications (): Promise<boolean> {
  await setupNotifications()
  try {
    let st = (await Notifications.getPermissionsAsync()).status
    if (st !== 'granted') st = (await Notifications.requestPermissionsAsync()).status
    return st === 'granted'
  } catch { return false }
}

// Exact alarms (Android 12+). Everywhere else there is nothing to ask for.
const ExactAlarm = Platform.OS === 'android' ? NativeModules.ExactAlarm : null
export async function exactAlarmStatus (): Promise<{ applies: boolean, allowed: boolean }> {
  if (!ExactAlarm || (Platform.Version as number) < 31) return { applies: false, allowed: true }
  try { return { applies: true, allowed: !!(await ExactAlarm.canSchedule()) } } catch { return { applies: true, allowed: false } }
}
export async function openExactAlarmSettings (): Promise<boolean> {
  if (!ExactAlarm) return false
  try { return !!(await ExactAlarm.openSettings()) } catch { return false }
}

function contentFor (o: any, plan: any) {
  const body = voices.lineFor({ kind: plan.kind, type: o.type, voice: plan.voice, vars: { pill: o.name, person: plan.name }, seed: o.id })
  const title = o.type === 'pill' ? o.name : (voices.TITLES[o.type] || 'Reminder')
  return {
    title,
    body,
    sound: 'default',
    categoryIdentifier: o.type === 'pill' ? 'pill' : 'nudge',
    data: { occ: o.id, date: o.date, itemId: o.itemId, slot: o.slot, type: o.type, at: o.at },
  }
}

// One sync at a time; a request that arrives mid-run is folded into one rerun.
let _running: Promise<any> | null = null
let _again = false
export function syncReminders (call: Call): Promise<any> {
  if (_running) { _again = true; return _running }
  _running = (async () => {
    let out: any = null
    do {
      _again = false
      try { out = await syncOnce(call) } catch (e: any) { out = { error: e?.message ?? String(e) } }
    } while (_again)
    return out
  })().finally(() => { _running = null })
  return _running
}

async function syncOnce (call: Call) {
  if (!(await notificationsGranted())) return { scheduled: 0, reason: 'notifications off' }
  const now = Date.now()
  const res = await call('plan:get', { from: schedule.ymdOf(now), days: WINDOW_DAYS })
  if (res?.error) return { error: res.error }
  const plan = res?.result ?? res
  const status: Record<string, string> = plan?.status || {}
  const answered = (occId: string) => !!status['log:' + occId.slice('occ:'.length)]

  const pending = await Notifications.getAllScheduledNotificationsAsync()
  let laterCount = 0
  for (const n of pending) {
    const id = n.identifier
    if (id.startsWith('occ:')) await Notifications.cancelScheduledNotificationAsync(id).catch(() => {})
    else if (id.startsWith('later:')) {
      if (answered(id.slice('later:'.length))) await Notifications.cancelScheduledNotificationAsync(id).catch(() => {})
      else laterCount++
    }
  }
  // A reminder already on screen for something now marked goes away too.
  try {
    for (const n of await Notifications.getPresentedNotificationsAsync()) {
      const occ = (n.request.content.data as any)?.occ
      if (typeof occ === 'string' && answered(occ)) await Notifications.dismissNotificationAsync(n.request.identifier).catch(() => {})
    }
  } catch {}

  const window = schedule.planWindow(plan?.items || [], { now, days: WINDOW_DAYS, limit: Math.max(0, MAX_PENDING - laterCount), status })
  let scheduled = 0
  let failed = 0
  for (const o of window) {
    try {
      await Notifications.scheduleNotificationAsync({
        identifier: o.id,
        content: contentFor(o, plan),
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: o.at, channelId: CHANNEL_ID },
      })
      scheduled++
    } catch (e: any) {
      failed++
      console.warn('[reminders] schedule failed ' + o.id + ': ' + (e?.message ?? String(e)))
    }
  }
  console.warn('[reminders] items=' + (plan?.items || []).length + ' window=' + window.length + ' scheduled=' + scheduled + ' failed=' + failed + ' later=' + laterCount)
  return { scheduled, failed, later: laterCount }
}

// A button on a notification was tapped while the app is alive.
export async function handleResponse (resp: Notifications.NotificationResponse, call: Call) {
  const req = resp.notification.request
  const data: any = req.content.data || {}
  if (!data.occ) return { handled: false }
  const action = resp.actionIdentifier
  if (action === 'took') {
    await Notifications.dismissNotificationAsync(req.identifier).catch(() => {})
    await call('log:mark', { date: data.date, itemId: data.itemId, slot: data.slot, status: 'done' })
    await Notifications.cancelScheduledNotificationAsync('later:' + data.occ).catch(() => {})
    syncReminders(call).catch(() => {})
    return { handled: true, marked: 'done' }
  }
  if (action === 'later') {
    await Notifications.dismissNotificationAsync(req.identifier).catch(() => {})
    await Notifications.scheduleNotificationAsync({
      identifier: 'later:' + data.occ,
      content: { title: req.content.title ?? 'Reminder', body: req.content.body ?? '', sound: 'default', categoryIdentifier: req.content.categoryIdentifier ?? 'pill', data },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: Date.now() + LATER_MS, channelId: CHANNEL_ID },
    }).catch(() => {})
    return { handled: true, later: true }
  }
  return { handled: false }
}
