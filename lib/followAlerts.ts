// Viewer alerts on this phone ("Tell them if a pill is not marked",
// proposals/2026-11-29-sharing-slice.md). For each person this phone follows
// whose share has alerts on, one local notification per pill time plus the
// grace, for today and tomorrow, then one "please check" a day for two weeks.
// Every run cancels all 'see:' notifications and schedules them again from
// follow:list, so a pill that has since been marked (or a share that ended)
// loses its alert. Nothing leaves this phone.
//
// Runs inside syncReminders (lib/reminders.ts), so it happens on every app
// open, after every plan change and whenever the UI sees a followed share
// change. Which alerts to schedule is decided in src/followAlerts.js (pure,
// tested); this file only talks to expo-notifications.

import * as Notifications from 'expo-notifications'

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { planFollowAlerts, ID_PREFIX } = require('../src/followAlerts')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const schedule = require('../src/schedule')

type Call = (method: string, args?: any) => Promise<any>

const timeWords = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
const dateWords = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })

// The alerts this phone should have, or null when the worklet did not answer:
// then what is pending is left alone.
export async function planAlerts (call: Call, hideNames = false): Promise<any[] | null> {
  const now = Date.now()
  const res = await call('follow:list', { date: schedule.ymdOf(now) })
  if (res?.error) return null
  const follows = res?.result ?? res ?? []
  return planFollowAlerts(Array.isArray(follows) ? follows : [], { now, timeWords, dateWords, hideNames })
}

// Returns how many are now pending.
export async function setAlerts (plan: any[], channelId: string): Promise<number> {
  for (const n of await Notifications.getAllScheduledNotificationsAsync()) {
    if (n.identifier.startsWith(ID_PREFIX)) await Notifications.cancelScheduledNotificationAsync(n.identifier).catch(() => {})
  }
  let scheduled = 0
  for (const a of plan) {
    try {
      await Notifications.scheduleNotificationAsync({
        identifier: a.id,
        content: { title: a.title, body: a.body, sound: 'default', data: { see: a.shareId } },
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: a.at, channelId },
      })
      scheduled++
    } catch (e: any) {
      console.warn('[follow alerts] schedule failed ' + a.id + ': ' + (e?.message ?? String(e)))
    }
  }
  return scheduled
}

export async function countPending (): Promise<number> {
  try {
    return (await Notifications.getAllScheduledNotificationsAsync()).filter((n) => n.identifier.startsWith(ID_PREFIX)).length
  } catch { return 0 }
}
