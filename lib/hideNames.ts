// "Hide names on the lock screen" in Settings: notifications say "Time for your
// pill" and name no medicine and no person. Only for this phone, off by default.

import AsyncStorage from '@react-native-async-storage/async-storage'

const KEY = 'pearcare:hideNames'

export async function namesHidden (): Promise<boolean> {
  return (await AsyncStorage.getItem(KEY).catch(() => null)) === '1'
}
export async function setNamesHidden (on: boolean): Promise<void> {
  await AsyncStorage.setItem(KEY, on ? '1' : '0')
}
