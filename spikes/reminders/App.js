// PearCare reminder spike. Answers: do pill reminders arrive on time when the
// app is closed, the phone is idle or rebooted, and do "Took it" / "Later"
// buttons work from the notification without opening the app?
// Every event is appended to a log file and shown on screen.
import React, { useEffect, useState, useCallback } from 'react'
import { View, Text, Pressable, ScrollView, Platform, AppState } from 'react-native'
import * as Notifications from 'expo-notifications'
import { File, Paths } from 'expo-file-system'

const logFile = new File(Paths.document, 'spike-log.txt')
function stamp (ms) { const d = new Date(ms); return d.toTimeString().slice(0, 8) }
function appendLog (line) {
  const text = `${new Date().toISOString()} ${line}\n`
  try { const old = logFile.exists ? logFile.textSync() : ''; logFile.write(old + text) } catch (e) {}
  console.log('[spike] ' + line)
}
function readLog () { try { return logFile.exists ? logFile.textSync() : '' } catch { return '' } }

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false })
})

async function setup () {
  await Notifications.setNotificationCategoryAsync('pill', [
    { identifier: 'took', buttonTitle: 'Took it', options: { opensAppToForeground: false } },
    { identifier: 'later', buttonTitle: 'Later', options: { opensAppToForeground: false } }
  ])
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('pills', {
      name: 'Pill reminders', importance: Notifications.AndroidImportance.MAX, sound: 'default'
    })
  }
}

function content (title, due, extra = {}) {
  return {
    title, body: `Due ${stamp(due)}`, categoryIdentifier: 'pill', sound: 'default',
    data: { due, title, ...extra }
  }
}

async function handleResponse (resp, how) {
  const { actionIdentifier, notification } = resp
  const data = notification.request.content.data || {}
  const late = Math.round((Date.now() - (data.due || 0)) / 1000)
  appendLog(`RESPONSE(${how}) action=${actionIdentifier} "${data.title}" due=${stamp(data.due)} ${late}s after due`)
  await Notifications.dismissNotificationAsync(notification.request.identifier).catch(() => {})
  if (actionIdentifier === 'later') {
    const due = Date.now() + 60_000
    await Notifications.scheduleNotificationAsync({
      content: content(`${data.title} (later)`, due),
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: due, channelId: 'pills' }
    })
    appendLog(`LATER rescheduled "${data.title}" for ${stamp(due)}`)
  }
}

export default function App () {
  const [log, setLog] = useState('')
  const [pending, setPending] = useState(0)
  const refresh = useCallback(async () => {
    setLog(readLog())
    setPending((await Notifications.getAllScheduledNotificationsAsync()).length)
  }, [])

  useEffect(() => {
    appendLog('APP START')
    ;(async () => {
      await setup()
      const perm = await Notifications.requestPermissionsAsync()
      appendLog(`permission=${perm.status}`)
      const last = await Notifications.getLastNotificationResponseAsync()
      if (last) appendLog(`LAST RESPONSE at start: action=${last.actionIdentifier} "${last.notification.request.content.data?.title}"`)
      refresh()
    })()
    const r1 = Notifications.addNotificationReceivedListener(n => {
      const d = n.request.content.data || {}
      appendLog(`RECEIVED(foreground) "${d.title}" ${Math.round((Date.now() - d.due) / 1000)}s after due`)
      refresh()
    })
    const r2 = Notifications.addNotificationResponseReceivedListener(r => { handleResponse(r, 'listener').then(refresh) })
    const s = AppState.addEventListener('change', st => { if (st === 'active') refresh() })
    return () => { r1.remove(); r2.remove(); s.remove() }
  }, [refresh])

  // One-shot reminders every `gapMin` minutes, starting `firstMin` from now.
  async function oneShots (count, firstMin, gapMin, label) {
    for (let i = 0; i < count; i++) {
      const due = Date.now() + (firstMin + i * gapMin) * 60_000
      await Notifications.scheduleNotificationAsync({
        content: content(`${label} #${i + 1}`, due),
        trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: due, channelId: 'pills' }
      })
    }
    appendLog(`SCHEDULED ${count} x "${label}" first in ${firstMin} min, every ${gapMin} min`)
    refresh()
  }
  // A week of occurrences: 3 pills x 3 times a day x 7 days = 63 (iOS caps pending at 64).
  async function week () {
    const now = new Date(); let n = 0
    for (let day = 0; day < 8; day++) {
      for (const [h, m] of [[8, 0], [13, 0], [20, 0]]) {
        for (const pill of ['A', 'B', 'C']) {
          const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, h, m)
          if (d.getTime() <= Date.now()) continue
          await Notifications.scheduleNotificationAsync({
            content: content(`Pill ${pill} ${h}:00`, d.getTime()),
            trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: d.getTime(), channelId: 'pills' }
          }); n++
        }
      }
    }
    const kept = (await Notifications.getAllScheduledNotificationsAsync()).length
    appendLog(`WEEK asked for ${n}, pending now ${kept}`)
    refresh()
  }
  async function daily () {
    const d = new Date(Date.now() + 2 * 60_000)
    await Notifications.scheduleNotificationAsync({
      content: content('Daily repeat', d.getTime()),
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DAILY, hour: d.getHours(), minute: d.getMinutes(), channelId: 'pills' }
    })
    appendLog(`DAILY repeat at ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`)
    refresh()
  }
  async function clear () {
    await Notifications.cancelAllScheduledNotificationsAsync()
    try { logFile.delete() } catch {}
    appendLog('CLEARED'); refresh()
  }

  const B = ({ t, on }) => (
    <Pressable onPress={on} style={{ backgroundColor: '#2d5d7b', padding: 14, borderRadius: 10, marginBottom: 8 }}>
      <Text style={{ color: 'white', fontSize: 18, textAlign: 'center' }}>{t}</Text>
    </Pressable>
  )
  return (
    <View style={{ flex: 1, paddingTop: 50, paddingHorizontal: 14, backgroundColor: '#f4f1ea' }}>
      <Text style={{ fontSize: 22, fontWeight: 'bold', marginBottom: 6 }}>Reminder spike - {pending} pending</Text>
      <B t='5 reminders, 1 min apart' on={() => oneShots(5, 1, 1, 'Quick')} />
      <B t='6 reminders, 10 min apart (idle test)' on={() => oneShots(6, 10, 10, 'Idle')} />
      <B t='Daily repeat in 2 min' on={daily} />
      <B t='A week of pills (63)' on={week} />
      <B t='Refresh' on={refresh} />
      <B t='Clear all' on={clear} />
      <ScrollView style={{ flex: 1, marginTop: 6 }}><Text testID='log' style={{ fontSize: 12, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' }}>{log}</Text></ScrollView>
    </View>
  )
}
