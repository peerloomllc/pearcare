// "Heart pill was marked twice": a notice when two people gave the same pill
// (src/marks.js), once per pill, on phones that ring for this person. Not while
// Today is open on them, it says so itself. Runs inside syncReminders. A phone
// where PearCare is closed hears of it on the next open, or in the background
// while it stays connected (lib/keepConnected.ts).

import { AppState } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Notifications from 'expo-notifications'

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { twiceWords } = require('../src/marks')

const SEEN_KEY = 'pearcare:twiceSeen' // { log key: how many marks were told }
const RECENT_MS = 12 * 60 * 60 * 1000
const timeWords = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

export async function noticeTwice (plan: any, channelId: string): Promise<number> {
  const twice: any[] = plan?.twice || []
  const before = (await AsyncStorage.getItem(SEEN_KEY).catch(() => null)) || '{}'
  const seen: Record<string, number> = JSON.parse(before)
  const next: Record<string, number> = {}
  let shown = 0
  for (const t of twice) {
    next[t.key] = t.marks.length
    if (seen[t.key] >= t.marks.length || t.marks[t.marks.length - 1].at < Date.now() - RECENT_MS) continue
    if (AppState.currentState === 'active' && t.care === plan.active) continue
    // Whose pill, as the reminders say it.
    const who = plan.people?.[t.care]
    const name = who && (who.helped || who.kind !== 'self') && who.name ? who.name + ': ' : ''
    await Notifications.scheduleNotificationAsync({
      identifier: 'twice:' + t.key,
      content: { title: plan.hideNames ? 'A pill was marked twice' : name + t.item + ' was marked twice', body: plan.hideNames ? 'Open PearCare to see which one.' : twiceWords(t.marks, timeWords), sound: 'default', data: { twice: t.key } },
      trigger: { channelId } as any,
    })
    shown++
  }
  // One of them took it back.
  for (const key of Object.keys(seen)) if (!next[key]) await Notifications.dismissNotificationAsync('twice:' + key).catch(() => {})
  const after = JSON.stringify(next)
  if (after !== before) await AsyncStorage.setItem(SEEN_KEY, after)
  return shown
}
