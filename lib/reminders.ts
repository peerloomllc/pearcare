// Shell-side reminder scheduling (wire protocol section 7, spikes/reminders).
//
// The worklet holds the plan; this file turns it into OS one-shot notifications.
// It keeps a ROLLING WINDOW of occurrences. iOS keeps only the next 64 pending
// notifications per app, so there it is 3 days and at most 60; Android allows
// about 500 alarms per app, so there it is 14 days and at most 400. It runs again
// after every plan or log change and on every app open, so the window keeps
// moving forward. Native Took it / Later never run this code, so someone who
// only answers from notifications would run out: a last 'keep:open'
// notification, just after the last scheduled reminder, asks them to open
// PearCare (audit 2026-11-30). Each run changes only what differs, so a pending
// reminder is never cancelled and scheduled again (a late Android alarm would
// otherwise be lost).
//
// Every occurrence's notification id is 'occ:{yyyymmdd}:{itemId}:{slot}', so it
// can be cancelled by the occurrence it belongs to. A "Later" repeat is
// 'later:' + that id. Viewer alerts for people this phone follows are 'see:'
// ids, scheduled by lib/followAlerts.ts at the start of each sync; they count
// toward the same 60.
//
// "Took it" and "Later" are handled natively, with or without app code running
// (plugins/with-android-care-taps.js, modules/care-taps); lib/taps.ts drains the
// taps into log: rows. Nothing here listens for notification responses.

import { Platform, NativeModules } from 'react-native'
import * as Notifications from 'expo-notifications'
import { syncFollowAlerts } from './followAlerts'

// eslint-disable-next-line @typescript-eslint/no-var-requires
const schedule = require('../src/schedule')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const voices = require('../src/voices')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { MAX_ALERTS } = require('../src/followAlerts')

export const CHANNEL_ID = 'reminders'
const WINDOW_DAYS = Platform.OS === 'android' ? 14 : 3
const MAX_PENDING = Platform.OS === 'android' ? 400 : 60
const KEEP_OPEN_ID = 'keep:open'
const KEEP_OPEN_TEXT = 'Open PearCare so your reminders keep coming.'

type Call = (method: string, args?: any) => Promise<any>

export async function setupNotifications () {
  await Notifications.setNotificationCategoryAsync('pill', [
    { identifier: 'took', buttonTitle: 'Took it', options: { opensAppToForeground: false } },
    { identifier: 'later', buttonTitle: 'Later', options: { opensAppToForeground: false } },
  ]).catch(() => {})
  // A pill for someone this person looks after (any kind but 'self'): they give it.
  // Same action ids, so the native tap handlers need nothing new.
  await Notifications.setNotificationCategoryAsync('give', [
    { identifier: 'took', buttonTitle: 'Gave it', options: { opensAppToForeground: false } },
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

// Items carry `care` (their profile); plan.people has each profile's voice,
// kind and name. A helped person's reminder, and one for someone this person
// looks after (any kind but 'self'), is worded for the carer: plain, with the name.
function contentFor (o: any, plan: any) {
  const who = (o.care && plan.people && plan.people[o.care]) || plan
  let title: string
  let body: string
  if (who.helped || (who.kind && who.kind !== 'self')) {
    ;({ title, body } = voices.helperReminder({ type: o.type, person: who.name, pill: o.name }))
  } else {
    body = voices.lineFor({ kind: who.kind, type: o.type, voice: who.voice, vars: { pill: o.name, person: who.name, moves: o.moves }, seed: o.id })
    title = o.type === 'pill' ? o.name : (voices.TITLES[o.type] || 'Reminder')
  }
  const data: any = { occ: o.id, date: o.date, itemId: o.itemId, slot: o.slot, type: o.type, at: o.at }
  if (o.afterDoneMs > 0) data.afterDoneMs = o.afterDoneMs
  return {
    title,
    body,
    sound: 'default',
    categoryIdentifier: o.type === 'pill' ? (who.kind && who.kind !== 'self' ? 'give' : 'pill') : 'nudge',
    data,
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
  const lastDone: Record<string, number> = plan?.lastDone || {}
  const answered = (occId: string) => !!status['log:' + occId.slice('occ:'.length)]
  const activeItemIds = new Set((plan?.items || []).filter((i: any) => i && i.itemId && i.deleted !== true && i.active !== false).map((i: any) => i.itemId))
  // Current expected occurrence id for each active afterDone item (past or
  // future), so completing it early cancels stale 'later:' snoozes and
  // dismisses any delivered notification from the prior cycle.
  const currentAfterDoneOcc = new Map<string, string>()
  for (const item of plan?.items || []) {
    if (!schedule.isAfterDone(item)) continue
    const last = Number.isFinite(item.lastDoneAt) ? item.lastDoneAt : lastDone[item.itemId]
    const dueAt = schedule.afterDoneDueAt(item, last)
    if (dueAt == null) { currentAfterDoneOcc.set(item.itemId, ''); continue }
    const date = schedule.ymdOf(dueAt)
    const slot = schedule.slotOf(schedule.hhmmOf(dueAt))
    currentAfterDoneOcc.set(item.itemId, schedule.occurrenceId({ date, itemId: item.itemId, slot }))
  }
  const staleAfterDone = (occId: string, itemId: string) =>
    !!(itemId && currentAfterDoneOcc.has(itemId) && occId !== currentAfterDoneOcc.get(itemId))

  // Room first: the window this run wants, before the viewer alerts go in, so
  // iOS (64 at most) never holds more than it keeps and drops some silently.
  const pending = await Notifications.getAllScheduledNotificationsAsync()
  let laterCount = 0
  const kept = new Map<string, any>()
  for (const n of pending) {
    const id = n.identifier
    if (id.startsWith('occ:')) kept.set(id, n)
    else if (id.startsWith('later:')) {
      const occId = id.slice('later:'.length)
      const itemId = (n.content?.data as any)?.itemId || occId.split(':')[2] || ''
      if (answered(occId) || (itemId && !activeItemIds.has(itemId)) || staleAfterDone(occId, itemId)) await Notifications.cancelScheduledNotificationAsync(id).catch(() => {})
      else laterCount++
    }
  }
  const SEE_ROOM: number = MAX_ALERTS // the most viewer alerts src/followAlerts.js schedules
  const window = schedule.planWindow(plan?.items || [], { now, days: WINDOW_DAYS, limit: Math.max(0, MAX_PENDING - 1 - laterCount - SEE_ROOM), status, lastDone })
  const wanted = new Set(window.map((o: any) => o.id))
  for (const [id] of kept) {
    if (!wanted.has(id)) { await Notifications.cancelScheduledNotificationAsync(id).catch(() => {}); kept.delete(id) }
  }

  let seeCount = 0
  try { seeCount = await syncFollowAlerts(call, CHANNEL_ID) } catch (e: any) {
    console.warn('[reminders] follow alerts failed: ' + (e?.message ?? String(e)))
  }
  // A reminder already on screen for something now marked goes away too.
  try {
    for (const n of await Notifications.getPresentedNotificationsAsync()) {
      const data = (n.request.content.data as any) || {}
      const occ = data.occ
      const itemId = data.itemId || (typeof occ === 'string' ? occ.split(':')[2] || '' : '')
      if (typeof occ === 'string' && (answered(occ) || staleAfterDone(occ, itemId))) await Notifications.dismissNotificationAsync(n.request.identifier).catch(() => {})
    }
  } catch {}

  let scheduled = 0
  let unchanged = 0
  let failed = 0
  for (const o of window) {
    const content = contentFor(o, plan)
    const have = kept.get(o.id)?.content
    if (have && have.data?.at === o.at && (have.data?.afterDoneMs || 0) === (o.afterDoneMs || 0) && have.title === content.title && have.body === content.body) { unchanged++; continue }
    try {
      if (have) await Notifications.cancelScheduledNotificationAsync(o.id).catch(() => {})
      await Notifications.scheduleNotificationAsync({
        identifier: o.id,
        content,
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: o.at, channelId: CHANNEL_ID },
      })
      scheduled++
    } catch (e: any) {
      failed++
      console.warn('[reminders] schedule failed ' + o.id + ': ' + (e?.message ?? String(e)))
    }
  }
  const keepOpenAt = await syncKeepOpen(window)
  console.warn('[reminders] items=' + (plan?.items || []).length + ' window=' + window.length + ' scheduled=' + scheduled + ' unchanged=' + unchanged + ' failed=' + failed + ' later=' + laterCount + ' see=' + seeCount + ' keepOpen=' + (keepOpenAt ? new Date(keepOpenAt).toISOString() : 'none'))
  return { scheduled, unchanged, failed, later: laterCount, see: seeCount, keepOpenAt }
}

// The last notice: a minute after the last reminder this phone has scheduled.
// Every sync moves it on, so it only fires when PearCare has not been opened
// for the whole window. None when nothing is scheduled.
async function syncKeepOpen (window: any[]): Promise<number | null> {
  await Notifications.cancelScheduledNotificationAsync(KEEP_OPEN_ID).catch(() => {})
  if (!window.length) return null
  const at = window[window.length - 1].at + 60 * 1000
  try {
    await Notifications.scheduleNotificationAsync({
      identifier: KEEP_OPEN_ID,
      content: { title: 'PearCare', body: KEEP_OPEN_TEXT, sound: 'default', data: { keepOpen: true } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at, channelId: CHANNEL_ID },
    })
    return at
  } catch (e: any) {
    console.warn('[reminders] keep-open notice failed: ' + (e?.message ?? String(e)))
    return null
  }
}

// "Later" from the Today screen: the same repeat the notification's Later
// button schedules natively ('later:' + occurrence id, 10 minutes on), so a
// "Took it" on either path cancels it in syncReminders.
export const LATER_MINUTES = 10
export async function remindLater (call: Call, o: { date: string, itemId: string, slot: string }) {
  const res = await call('plan:get', { from: o.date, days: 1 })
  if (res?.error) return { error: res.error }
  const plan = res?.result ?? res
  const item = (plan?.items || []).find((i: any) => i.itemId === o.itemId)
  if (!item) return { error: 'item not found' }
  const occ = schedule.occurrenceId(o)
  const at = Date.now() + LATER_MINUTES * 60 * 1000
  const laterId = 'later:' + occ
  await Notifications.cancelScheduledNotificationAsync(laterId).catch(() => {})
  const afterDoneMs = schedule.afterDoneMs(item.schedule?.afterDone) || undefined
  await Notifications.scheduleNotificationAsync({
    identifier: laterId,
    content: contentFor({ ...o, id: occ, type: item.type, name: item.name, moves: item.moves, care: item.care, at, afterDoneMs }, plan),
    trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at, channelId: CHANNEL_ID },
  })
  return { at }
}
