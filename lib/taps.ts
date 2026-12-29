// Drain the native tap queue into log: rows.
//
// The native notification handler owns every "Took it" and "Later" tap, with or
// without app code running (plugins/with-android-care-taps.js on Android,
// modules/care-taps on iOS). It queues the tap, dismisses the notification and
// schedules "Later" itself. This file only drains: on start, on every app open,
// and when the native side says a tap landed while JS is alive. The decision
// logic is src/tapQueue.js (pure, tested).

import { Platform, NativeModules, DeviceEventEmitter } from 'react-native'
import { requireOptionalNativeModule } from 'expo-modules-core'

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { planDrain, parseQueue } = require('../src/tapQueue')
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { ymdOf, hhmmOf, slotOf } = require('../src/schedule')

type Call = (method: string, args?: any) => Promise<any>
type Native = { read(): Promise<string>, ack(ids: string[]): Promise<number>, followClock?: () => Promise<number>, addListener?: (ev: string, fn: () => void) => { remove(): void } }

const native: Native | null = Platform.OS === 'android'
  ? (NativeModules.CareTaps ?? null)
  : (requireOptionalNativeModule('CareTaps') as any)

let _running: Promise<any> | null = null
let _again = false

// Returns { marked, acked, dropped } or { error }.
export function drainTaps (call: Call): Promise<any> {
  if (!native) return Promise.resolve({ marked: 0, acked: 0, dropped: 0 })
  if (_running) { _again = true; return _running }
  _running = (async () => {
    let total = { marked: 0, acked: 0, dropped: 0 }
    do {
      _again = false
      try {
        const r = await drainOnce(call)
        total = { marked: total.marked + r.marked, acked: total.acked + r.acked, dropped: total.dropped + r.dropped }
      } catch (e: any) {
        return { ...total, error: e?.message ?? String(e) }
      }
    } while (_again)
    return total
  })().finally(() => { _running = null })
  return _running
}

async function drainOnce (call: Call) {
  const entries = parseQueue(await native!.read())
  if (!entries.length) return { marked: 0, acked: 0, dropped: 0 }
  const plan = planDrain(entries)
  const ack: string[] = [...plan.ack]
  let marked = 0
  for (const m of plan.marks) {
    const tapDate = m.at != null ? ymdOf(m.at) : undefined
    const tapSlot = m.at != null ? slotOf(hhmmOf(m.at)) : undefined
    const res = await call('log:mark', { date: m.date, itemId: m.itemId, slot: m.slot, status: 'done', at: m.at ?? undefined, tapDate, tapSlot })
    // A failed write keeps its entries for the next drain, except a tap for an
    // item that no longer exists anywhere (deleted, or its profile stopped or
    // left): that one can never be written, so it is dropped.
    if (!res?.error) { ack.push(...m.ids); marked++ }
    else if (/no such item/.test(String(res.error))) { ack.push(...m.ids); plan.dropped++ }
  }
  if (ack.length) await native!.ack(ack)
  console.warn('[taps] entries=' + entries.length + ' marked=' + marked + ' acked=' + ack.length + ' dropped=' + plan.dropped)
  return { marked, acked: ack.length, dropped: plan.dropped }
}

// Call fn whenever the native side queues a tap while JS is alive.
export function onTapQueued (fn: () => void): () => void {
  if (!native) return () => {}
  if (Platform.OS === 'android') {
    const sub = DeviceEventEmitter.addListener('CareTapsChanged', fn)
    return () => sub.remove()
  }
  try {
    const sub = native.addListener?.('CareTapsChanged', fn)
    return () => sub?.remove()
  } catch { return () => {} }
}

// iPhone: let the clock reminders follow the phone to a new time zone (the iOS
// half of CareZone, modules/care-taps).
export async function followClock (): Promise<number> {
  if (Platform.OS !== 'ios' || !native?.followClock) return 0
  return native.followClock()
}

// "Set this phone up again": drop every queued tap, so none is written into the
// next profile set up on this phone.
export async function clearTaps (): Promise<number> {
  if (!native) return 0
  try {
    const ids = parseQueue(await native.read()).map((e: any) => e && e.id).filter((x: any) => typeof x === 'string' && x)
    if (ids.length) await native.ack(ids)
    return ids.length
  } catch { return 0 }
}
