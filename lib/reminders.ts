// Shell-side reminder scheduling (wire protocol section 7, spikes/reminders).
//
// The worklet holds the plan; this file turns it into OS one-shot notifications.
// It keeps a ROLLING WINDOW of up to 14 days. iOS keeps only the next 64 pending
// notifications per app, so there it is at most 60 in all, which is 14 days for
// two pills a day and about 3 for many; Android allows about 500 alarms per app,
// so there it is at most 400. What to set is decided in src/reminderPlan.js
// (pure, tested). It runs again after every plan or log change and on every app
// open, so the window keeps moving forward. Native Took it / Later never run this
// code, so someone who only answers from notifications would run out: after the
// last scheduled reminder a 'keep:open' notice asks them to open PearCare, once
// a day for a week (audit 2026-11-30 and 2026-12-29).
//
// Each run changes only what differs, except the first one after PearCare
// starts, and one after the "Alarms and reminders" permission changed: Android
// drops the alarms on a force stop or when that permission goes, while
// expo-notifications still lists them. Those runs hand every reminder over again.
//
// Every occurrence's notification id is 'occ:{yyyymmdd}:{itemId}:{slot}', so it
// can be cancelled by the occurrence it belongs to. A "Later" repeat is
// 'later:' + that id, the second ring of an unanswered pill 'again:' + it.
// Pills of one person at the same time are one reminder with an id of its own
// (src/together.js) and `itemIds` in its data, comma separated: "Took them all"
// marks each of them. One that is answered leaves the reminder, on screen too.
// Viewer alerts for people this phone follows are 'see:' ids (lib/followAlerts.ts);
// they count toward the same 60.
//
// "Took it" and "Later" are handled natively, with or without app code running
// (plugins/with-android-care-taps.js, modules/care-taps); lib/taps.ts drains the
// taps into log: rows. Nothing here listens for notification responses.

import { Platform, NativeModules, Linking } from 'react-native'
import * as Notifications from 'expo-notifications'
import { planAlerts, setAlerts, countPending } from './followAlerts'
import { followClock } from './taps'
import { noticeTwice } from './twiceNotice'
import { namesHidden, setNamesHidden } from './hideNames'

// eslint-disable-next-line @typescript-eslint/no-var-requires
const schedule = require('../src/schedule')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const voices = require('../src/voices')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { clockIn, instantIn } = require('../src/zone')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { togetherId, pillsAt, openPillsAt } = require('../src/together')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { planReminders, keepOpenTimes, parseReminderId, pendingState, AGAIN_MS, KEEP_OPEN_DAYS, KEEP_OPEN_ID } = require('../src/reminderPlan')

export const CHANNEL_ID = 'reminders'
const WINDOW_DAYS = 14
const MAX_PENDING = Platform.OS === 'android' ? 400 : 60
// How a reminder is set. Raise it when that changes, so an update sets the
// pending ones again.
const SET_VERSION = 2
const KEEP_OPEN_TEXT = 'Open PearCare so your reminders keep coming.'

// plugins/with-android-exact-alarm.js: the alarms permission and the phone's
// settings pages for it and for notifications.
const ExactAlarm = Platform.OS === 'android' ? NativeModules.ExactAlarm : null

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
  // Several pills at once (src/together.js).
  await Notifications.setNotificationCategoryAsync('pills', [
    { identifier: 'took', buttonTitle: 'Took them all', options: { opensAppToForeground: false } },
    { identifier: 'later', buttonTitle: 'Later', options: { opensAppToForeground: false } },
  ]).catch(() => {})
  await Notifications.setNotificationCategoryAsync('giveall', [
    { identifier: 'took', buttonTitle: 'Gave them all', options: { opensAppToForeground: false } },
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

// `quiet`: the Reminders channel was set to silent or turned off on its own
// (Android, a long press on a reminder), so reminders do not ring.
export async function notificationsStatus (): Promise<{ granted: boolean, quiet: boolean }> {
  const granted = await notificationsGranted()
  if (!granted || Platform.OS !== 'android') return { granted, quiet: false }
  const ch = await Notifications.getNotificationChannelAsync(CHANNEL_ID).catch(() => null)
  return { granted, quiet: !!ch && ch.importance <= Notifications.AndroidImportance.LOW }
}

// `blocked`: refused before, so the phone does not ask again and only its
// settings can turn notifications on.
export async function requestNotifications (): Promise<{ granted: boolean, blocked: boolean }> {
  await setupNotifications()
  try {
    const cur = await Notifications.getPermissionsAsync()
    if (cur.status === 'granted') return { granted: true, blocked: false }
    if (!cur.canAskAgain) return { granted: false, blocked: true }
    return { granted: (await Notifications.requestPermissionsAsync()).status === 'granted', blocked: false }
  } catch { return { granted: false, blocked: false } }
}

// PearCare's notification page in the phone's settings; with `channel` the
// Reminders channel's own page (Android).
export async function openNotificationSettings (channel: boolean): Promise<void> {
  if (ExactAlarm) {
    try { if (await ExactAlarm.openNotifications(channel ? CHANNEL_ID : null)) return } catch {}
  }
  if (Platform.OS === 'ios') {
    // UIApplication.openNotificationSettingsURLString
    try { await Linking.openURL('app-settings:notifications'); return } catch {}
  }
  await Linking.openSettings()
}

// Exact alarms (Android 12+). Everywhere else there is nothing to ask for.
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
  const { title, body } = voices.reminderWords(o, who, plan.hideNames)
  const give = who.kind && who.kind !== 'self'
  const data: any = { occ: o.id, date: o.date, slot: o.slot, type: o.type, at: o.at, v: SET_VERSION }
  if (o.pills) data.itemIds = o.pills.map((p: any) => p.itemId).join(',')
  else data.itemId = o.itemId
  if (o.afterDoneMs > 0) data.afterDoneMs = o.afterDoneMs
  if (o.zone) data.zone = o.zone
  return {
    title,
    body,
    sound: 'default',
    categoryIdentifier: o.type !== 'pill' ? 'nudge' : o.pills && o.pills.length > 1 ? (give ? 'giveall' : 'pills') : give ? 'give' : 'pill',
    data,
    // iPhone: a pill comes through Focus, Sleep and the Scheduled Summary
    // (needs the time-sensitive entitlement in app.json).
    ...(Platform.OS === 'ios' && o.type === 'pill' ? { interruptionLevel: 'timeSensitive' as const } : {}),
  }
}

// The occurrence a reminder belongs to, from the plan's items: one of them, or the
// pills still open at one time.
function occurrenceOf (k: any, at: number, plan: any, answered: (occId: string) => boolean) {
  if (!k.itemId) return { id: k.occId, zone: plan.people?.[k.care]?.zone, date: k.date, slot: k.slot, at, type: 'pill', care: k.care, pills: openPillsAt(plan.items, k, answered) }
  const item = plan.items.find((i: any) => i.itemId === k.itemId)
  return { id: k.occId, zone: plan.people?.[item.care]?.zone, date: k.date, itemId: item.itemId, slot: k.slot, at, type: item.type, name: item.name, moves: item.moves, care: item.care, afterDoneMs: schedule.afterDoneMs(item.schedule?.afterDone) || undefined }
}

// `clock`: a wall-clock time, which on iPhone follows the phone to another time
// zone (on Android CareZone moves them, plugins/with-android-care-taps.js).
// Otherwise a fixed moment, also for a person whose times are on the clock of a
// zone of their own (`zone`, src/zone.js).
function triggerFor (at: number, clock: boolean): any {
  if (Platform.OS === 'ios' && clock) {
    const d = new Date(at)
    return { type: Notifications.SchedulableTriggerInputTypes.CALENDAR, repeats: false, year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds() }
  }
  return { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at, channelId: CHANNEL_ID }
}

// One sync at a time; a request that arrives mid-run is folded into one rerun.
let _running: Promise<any> | null = null
let _again = false
// The "Alarms and reminders" permission when the reminders were last all handed
// over; null until the first run after PearCare starts.
let _exactSeen: boolean | null = null
// "Hide names on the lock screen" changed: every reminder gets its new words.
export async function hideNames (call: Call, on: boolean) {
  await setNamesHidden(on)
  _exactSeen = null
  return syncReminders(call)
}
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

const answeredIn = (plan: any) => (occId: string) => !!plan?.status?.['log:' + occId.slice('occ:'.length)]

// A reminder shown again without ringing. On Android the immediate trigger says so
// (plugins/with-android-care-taps.js), in front of PearCare on iPhone 'passive'
// (app/index.tsx).
const QUIET: any = Platform.OS === 'ios' ? { sound: false, interruptionLevel: 'passive' } : {}

async function syncOnce (call: Call) {
  if (!(await notificationsGranted())) return { scheduled: 0, reason: 'notifications off' }
  const now = Date.now()
  const res = await call('plan:get', { from: schedule.ymdOf(now), days: WINDOW_DAYS })
  if (res?.error) return { error: res.error }
  const plan = res?.result ?? res
  if (plan) plan.hideNames = await namesHidden()
  const status: Record<string, string> = plan?.status || {}
  const lastDone: Record<string, number> = plan?.lastDone || {}
  const answered = answeredIn(plan)
  // Current expected occurrence id for each active afterDone item (past or
  // future), so completing it early cancels stale 'later:' snoozes and
  // dismisses any delivered notification from the prior cycle.
  const currentAfterDoneOcc = new Map<string, string>()
  for (const item of plan?.items || []) {
    if (!schedule.isAfterDone(item)) continue
    const last = Number.isFinite(item.lastDoneAt) ? item.lastDoneAt : lastDone[item.itemId]
    const dueAt = schedule.afterDoneDueAt(item, last)
    if (dueAt == null) { currentAfterDoneOcc.set(item.itemId, ''); continue }
    const { date, time } = clockIn(plan.people?.[item.care]?.zone, dueAt)
    currentAfterDoneOcc.set(item.itemId, schedule.occurrenceId({ date, itemId: item.itemId, slot: schedule.slotOf(time) }))
  }
  const staleAfterDone = (occId: string, itemId: string) =>
    !!(itemId && currentAfterDoneOcc.has(itemId) && occId !== currentAfterDoneOcc.get(itemId))

  // Android dropped the alarms, or sets them differently from now on: hand
  // every reminder over again (see the top of this file).
  const exact = (await exactAlarmStatus()).allowed
  const rearm = Platform.OS === 'android' && _exactSeen !== exact

  // Room first: what this run no longer wants goes before anything is added, so
  // iOS (64 at most) never holds more than it keeps and drops some silently.
  const alerts = await planAlerts(call, plan?.hideNames).catch(() => null)
  const items: any[] = plan?.items || []
  const have = new Map<string, any>() // still ahead: the plan below decides
  const open = new Set<string>() // due and unanswered, or put off: left as they are
  for (const n of await Notifications.getAllScheduledNotificationsAsync()) {
    const id = n.identifier
    if (!parseReminderId(id)) continue
    const at = (n.content?.data as any)?.at
    const state = pendingState(id, at, { now, items, answered, stale: staleAfterDone })
    if (state === 'window') have.set(id, n)
    else if (state === 'cancel') await Notifications.cancelScheduledNotificationAsync(id).catch(() => {})
    else {
      open.add(id)
      // iPhone does not say when a reminder rings. One put off has it in its data.
      const was = n.content.data as any
      const ringsAt = (n.trigger as any)?.value ?? was.ringsAt ?? (id.startsWith('again:') ? at + AGAIN_MS : 0)
      if (!(ringsAt > now)) continue
      const content = contentFor(occurrenceOf(parseReminderId(id), at, plan, answered), plan)
      if (!rearm && was.itemIds === content.data.itemIds) continue
      content.data.ringsAt = ringsAt
      await Notifications.scheduleNotificationAsync({ identifier: id, content, trigger: triggerFor(ringsAt, false) }).catch(() => {})
    }
  }
  const seeRoom = alerts ? alerts.length : await countPending()
  const zones = Object.fromEntries(Object.entries(plan?.people || {}).map(([id, p]: any) => [id, p.zone]))
  const { occ, again } = planReminders(items, { now, days: WINDOW_DAYS, status, lastDone, zones, limit: MAX_PENDING - KEEP_OPEN_DAYS - open.size - seeRoom })
  const wanted: { id: string, at: number, o: any }[] = [...occ.map((o: any) => ({ id: o.id, at: o.at, o })), ...again]
  const wantedIds = new Set(wanted.map((w) => w.id))
  for (const id of have.keys()) {
    if (!wantedIds.has(id)) await Notifications.cancelScheduledNotificationAsync(id).catch(() => {})
  }

  let seeCount = seeRoom
  try { if (alerts) seeCount = await setAlerts(alerts, CHANNEL_ID) } catch (e: any) {
    console.warn('[reminders] follow alerts failed: ' + (e?.message ?? String(e)))
  }
  // A reminder already on screen for something now marked goes away too. One for
  // several pills stays with the ones still open, and does not ring again.
  try {
    for (const n of await Notifications.getPresentedNotificationsAsync()) {
      const data = (n.request.content.data as any) || {}
      const occ = data.occ
      if (data.itemIds) {
        const o = occurrenceOf(parseReminderId(occ), data.at, plan, answered)
        const shown = data.itemIds.split(',')
        o.pills = o.pills!.filter((p: any) => shown.includes(p.itemId))
        if (!o.pills.length) await Notifications.dismissNotificationAsync(n.request.identifier).catch(() => {})
        else if (o.pills.length < shown.length) await Notifications.scheduleNotificationAsync({ identifier: n.request.identifier, content: { ...contentFor(o, plan), ...QUIET }, trigger: Platform.OS === 'android' ? { channelId: CHANNEL_ID } : null }).catch(() => {})
        continue
      }
      const itemId = data.itemId || (typeof occ === 'string' ? occ.split(':')[2] || '' : '')
      if (typeof occ === 'string' && (answered(occ) || staleAfterDone(occ, itemId))) await Notifications.dismissNotificationAsync(n.request.identifier).catch(() => {})
    }
  } catch {}

  await noticeTwice(plan, CHANNEL_ID).catch((e: any) => console.warn('[reminders] marked twice notice failed: ' + (e?.message ?? String(e))))

  let scheduled = 0
  let unchanged = 0
  let failed = 0
  for (const { id, at, o } of wanted) {
    if (open.has(id)) continue // "Later" moved it
    const content = contentFor(o, plan)
    const was = have.get(id)?.content
    const same = was && was.data?.v === SET_VERSION && was.data?.at === o.at && was.data?.itemIds === content.data.itemIds && (was.data?.afterDoneMs || 0) === (o.afterDoneMs || 0) && (was.data?.zone || '') === (o.zone || '') && was.title === content.title && was.body === content.body
    if (same && !rearm) { unchanged++; continue }
    try {
      // The same id replaces the one that is set, with no gap in between.
      await Notifications.scheduleNotificationAsync({ identifier: id, content, trigger: triggerFor(at, !o.afterDoneMs && !o.zone) })
      scheduled++
    } catch (e: any) {
      failed++
      console.warn('[reminders] schedule failed ' + id + ': ' + (e?.message ?? String(e)))
    }
  }
  const keepOpenAt = await syncKeepOpen(occ, rearm)
  const clock = await followClock().catch((e: any) => { console.warn('[reminders] follow clock failed: ' + (e?.message ?? String(e))); return -1 })
  if (!failed) _exactSeen = exact
  console.warn('[reminders] items=' + items.length + ' occ=' + occ.length + ' again=' + again.length + ' scheduled=' + scheduled + ' unchanged=' + unchanged + ' failed=' + failed + ' open=' + open.size + ' see=' + seeCount + ' rearm=' + rearm + ' clock=' + clock + ' keepOpen=' + (keepOpenAt ? new Date(keepOpenAt).toISOString() : 'none'))
  return { scheduled, unchanged, failed, open: open.size, see: seeCount, keepOpenAt }
}

// The "Open PearCare" notices after the last reminder this phone has set.
// Every sync moves them on, so they only ring when PearCare has not been opened
// for the whole window. None when nothing is scheduled.
async function syncKeepOpen (occ: any[], rearm: boolean): Promise<number | null> {
  const want = keepOpenTimes(occ) as { id: string, at: number }[]
  const set = new Map<string, any>()
  for (const n of await Notifications.getAllScheduledNotificationsAsync()) {
    if (!n.identifier.startsWith(KEEP_OPEN_ID)) continue
    if (want.some((k) => k.id === n.identifier)) set.set(n.identifier, n.content?.data)
    else await Notifications.cancelScheduledNotificationAsync(n.identifier).catch(() => {})
  }
  try {
    for (const k of want) {
      const data = { keepOpen: true, at: k.at, v: SET_VERSION }
      const was = set.get(k.id)
      if (!rearm && was && was.at === data.at && was.v === data.v) continue
      await Notifications.scheduleNotificationAsync({
        identifier: k.id,
        content: { title: 'PearCare', body: KEEP_OPEN_TEXT, sound: 'default', data },
        trigger: triggerFor(k.at, true),
      })
    }
    return want.length ? want[0].at : null
  } catch (e: any) {
    console.warn('[reminders] keep-open notice failed: ' + (e?.message ?? String(e)))
    return null
  }
}

// "Later" from the Today screen: the same repeat the notification's Later
// button schedules natively ('later:' + occurrence id, 10 minutes on), so a
// "Took it" on either path cancels it in syncReminders. A pill that rings with
// others is put off with all of them that are open.
export const LATER_MINUTES = 10
export async function remindLater (call: Call, o: { date: string, itemId: string, slot: string }) {
  const res = await call('plan:get', { from: o.date, days: 1 })
  if (res?.error) return { error: res.error }
  const plan = res?.result ?? res
  if (plan) plan.hideNames = await namesHidden()
  const item = (plan?.items || []).find((i: any) => i.itemId === o.itemId)
  if (!item) return { error: 'item not found' }
  const k = { date: o.date, slot: o.slot, care: item.care }
  const several = item.type === 'pill' && !schedule.isAfterDone(item) && pillsAt(plan.items, k).length > 1
  const occ = several ? togetherId(k) : schedule.occurrenceId(o)
  const at = Date.now() + LATER_MINUTES * 60 * 1000
  const plannedAt = /^\d{4}$/.test(o.slot) ? instantIn(plan.people?.[item.care]?.zone, o.date, schedule.timeOfSlot(o.slot)) : Date.now()
  const content = contentFor(occurrenceOf(parseReminderId(occ), plannedAt, plan, answeredIn(plan)), plan)
  const put = (id: string, ringsAt: number) => Notifications.scheduleNotificationAsync({ identifier: id, content: { ...content, data: { ...content.data, ringsAt } }, trigger: triggerFor(ringsAt, false) })
  await put('later:' + occ, at)
  // The second ring moves with it.
  if (item.type === 'pill') await put('again:' + occ, at + AGAIN_MS)
  return { at }
}
