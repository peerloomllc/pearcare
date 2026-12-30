// "Al wants to help": a local notification on the owner's phone when a helper's
// request arrives while PearCare is not in front. In front, Today and Settings
// already show the request with Approve and Decline.
//
// It is shown at once (no trigger), so the reminder sync, which only cancels
// scheduled reminders and dismisses answered ones by `occ`, leaves it alone. A
// tap opens the app, where the request is waiting.

import { AppState } from 'react-native'
import * as Notifications from 'expo-notifications'
import { CHANNEL_ID } from './reminders'
import { namesHidden } from './hideNames'

export async function notifyHelpRequest (data: any): Promise<void> {
  if (AppState.currentState === 'active') return
  const inv = typeof data?.inv === 'string' ? data.inv : ''
  const name = typeof data?.name === 'string' && data.name.trim() && !(await namesHidden()) ? data.name.trim().slice(0, 40) : 'Someone'
  try {
    if ((await Notifications.getPermissionsAsync()).status !== 'granted') return
    await Notifications.scheduleNotificationAsync({
      identifier: 'help:' + inv,
      content: { title: name + ' wants to help', body: 'Open PearCare to say yes or no.', sound: 'default', data: { help: inv } },
      trigger: { channelId: CHANNEL_ID } as any,
    })
  } catch {}
}
