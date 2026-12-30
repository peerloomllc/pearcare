// "Lock the app" in Settings (from PearPetal): the phone's own unlock before PearCare
// shows anything. Only for this phone, off by default. There is no code of our own, so
// nobody can be locked out for good, and whoever knows the phone's code gets in.
// Reminders, "Took it" and "Later" do not need it: they are handled natively.

import { View, Text, Pressable } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as LocalAuthentication from 'expo-local-authentication'

const LOCK_KEY = 'pearcare:appLock'
// The share sheet, the camera or the file picker must not ask again.
export const LOCK_GRACE_MS = 60_000

export const lockIsOn = async () => (await AsyncStorage.getItem(LOCK_KEY).catch(() => null)) === '1'
export const saveLock = (on: boolean) => AsyncStorage.setItem(LOCK_KEY, on ? '1' : '0').catch(() => {})

// Can this phone ask at all? The person can remove the phone's code after turning the
// lock on, and a lock nobody can open would keep them from their reminders. So every
// place that holds someone out checks this first.
export async function canAuthenticate (): Promise<boolean> {
  try { return (await LocalAuthentication.getEnrolledLevelAsync()) !== LocalAuthentication.SecurityLevel.NONE } catch { return false }
}

export async function promptUnlock (promptMessage = 'Unlock PearCare'): Promise<boolean> {
  try {
    // disableDeviceFallback false: the phone's code is offered when a face or finger fails.
    return !!(await LocalAuthentication.authenticateAsync({ promptMessage, cancelLabel: 'Cancel', disableDeviceFallback: false }))?.success
  } catch { return false }
}

// What covers the app while it is locked. It names nothing from the care log: on
// iPhone it is also the picture in the app switcher (on Android there is none,
// plugins/with-android-no-recents-picture.js).
export function LockCover ({ dark, bg, scale, busy, onUnlock }: { dark: boolean, bg: string, scale: number, busy: boolean, onUnlock: () => void }) {
  const text = dark ? '#f1ece2' : '#2a2620'
  return (
    <View accessibilityViewIsModal style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: bg, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      <Text allowFontScaling={false} style={{ color: text, fontSize: 30 * scale, fontWeight: '700', textAlign: 'center' }}>PearCare is locked</Text>
      <Text allowFontScaling={false} style={{ color: text, fontSize: 20 * scale, marginTop: 12, textAlign: 'center' }}>Your reminders still ring.</Text>
      <Pressable
        accessibilityRole='button'
        onPress={onUnlock}
        disabled={busy}
        style={{ marginTop: 32, minHeight: 64, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center', borderRadius: 16, backgroundColor: dark ? '#93cfa0' : '#2f5a3e', opacity: busy ? 0.6 : 1 }}
      >
        <Text allowFontScaling={false} style={{ color: dark ? '#10261a' : '#ffffff', fontSize: 22 * scale, fontWeight: '700' }}>{busy ? 'Unlocking...' : 'Unlock'}</Text>
      </Pressable>
    </View>
  )
}
