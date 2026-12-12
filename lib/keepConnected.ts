// "Stay connected in the background" (Android only).
//
// react-native-bare-kit suspends the worklet whenever the app goes to the
// background, so with PearCare closed a helper's request or changes never reach
// the owner's phone. When the person turns this on in Settings and has at least
// one helper or open helper invite, the shell runs a foreground service
// (plugins/with-android-keep-connected.js) to keep the process and resumes the
// worklet right after bare-kit suspends it (app/index.tsx).
//
// The switch is device-local (AsyncStorage), off by default. The service can be
// started only while PearCare is in front (Android 12+), so it is started on
// open and on each return to the front, and stopped as soon as it is not wanted.

import { Platform, NativeModules } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'

type Call = (method: string, args?: any) => Promise<any>

const PREF_KEY = 'pearcare:keepConnected'
const { KeepConnected } = NativeModules

export const keepConnectedSupported = Platform.OS === 'android' && !!KeepConnected

let _running = false
export function isKeepingConnected (): boolean { return _running }

export async function keepConnectedPref (): Promise<boolean> {
  return (await AsyncStorage.getItem(PREF_KEY).catch(() => null)) === '1'
}

async function setPref (on: boolean): Promise<void> {
  await AsyncStorage.setItem(PREF_KEY, on ? '1' : '0').catch(() => {})
}

// Helpers or helper invites that are still live: the reason to stay connected.
async function needed (call: Call): Promise<boolean> {
  const res = await call('help:list', {}).catch(() => null)
  const list = res?.result ?? []
  return Array.isArray(list) && list.some((h: any) => ['open', 'waiting', 'helping'].includes(h?.state))
}

async function status (): Promise<{ running: boolean, timedOut: boolean }> {
  try { return await KeepConnected.status() } catch { return { running: false, timedOut: false } }
}

export async function stopKeepConnected (): Promise<void> {
  _running = false
  if (!keepConnectedSupported) return
  try { await KeepConnected.stop() } catch {}
}

// Start or stop the service to match the switch and the helper list.
// `inFront`: Android refuses to start a foreground service from the background.
export async function syncKeepConnected (call: Call, inFront: boolean): Promise<void> {
  if (!keepConnectedSupported) return
  const want = (await keepConnectedPref()) && (await needed(call))
  const st = await status()
  let started = false
  if (want && !st.running && inFront) {
    try { await KeepConnected.start(); started = true } catch {}
  } else if (!want && st.running) {
    try { await KeepConnected.stop() } catch {}
  }
  if (!want) {
    _running = false
    await call('swarm:keepAwake', { on: false }).catch(() => {})
    return
  }
  _running = (await status()).running || started
  // Tell the worklet to leave its swarm up when the app goes to the background.
  // Follows `_running`: right after start() the service may not have reported
  // running yet, while a failed start() leaves it false.
  await call('swarm:keepAwake', { on: _running }).catch(() => {})
}

export async function keepConnectedInfo (call: Call) {
  if (!keepConnectedSupported) return { supported: false, on: false, needed: false, running: false, timedOut: false }
  const st = await status()
  return { supported: true, on: await keepConnectedPref(), needed: await needed(call), ...st }
}

export async function setKeepConnected (call: Call, on: boolean) {
  await setPref(on)
  await syncKeepConnected(call, true)
  return keepConnectedInfo(call)
}
