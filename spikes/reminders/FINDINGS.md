# Reminder reliability spike - findings (2026-11-28)

A throwaway Expo 54 app (`App.js` here) using `expo-notifications` 0.32, the
library the other suite apps use. It schedules test reminders with "Took it"
and "Later" buttons and logs every event to a file. Not PearCare code.

Devices: Pixel_9a emulator (Android 16), the TCL (Android 15, on USB). The
iPhone part was not run (see the end).

## Results

| Test | Device | Result |
| --- | --- | --- |
| No exact alarm permission, app in background | Emulator | Late. Android gives each alarm a window of 75% of the time until it is due: +45s on a 1 min reminder, +2m15s on a 3 min one. A reminder set 12 hours ahead could arrive 9 hours late. |
| Exact alarms allowed, phone forced into deep idle, screen off | Emulator | On time. 5 of 5, each within the 3 second polling step. |
| Exact alarms allowed, app swiped away, screen off | TCL | On time, 5 of 5. Swiping away did not remove the alarms. The TCL was on USB power, which stops deep idle, so its battery saving was not fully tested. |
| Restart with 70 reminders pending | Emulator | All restored after boot. A daily reminder fired on time without opening the app. |
| "Took it" with the app running in the background | Emulator | Worked at once. The app's handler ran and logged it 42s after the reminder. |
| "Took it" with the app closed | Emulator | Nothing happened at the tap. The tap was only seen at the next app open, through "last response", so earlier taps are lost. "Later" cannot reschedule because no app code runs. |

`expo-notifications` uses `setExactAndAllowWhileIdle` when exact alarms are
allowed and falls back to the inexact `setAndAllowWhileIdle` when not
(`ExpoSchedulingDelegate.kt`). On Android 14 and later a fresh install does
not have the exact alarm permission (`SCHEDULE_EXACT_ALARM`), which the first
test confirmed.

## What PearCare needs

1. **Exact alarms on Android.** Either declare `USE_EXACT_ALARM`, which is
   granted at install with no prompt, or ask for `SCHEDULE_EXACT_ALARM`
   during setup ("Alarms & reminders" in Android settings) and check it at
   every app open. Google Play only allows `USE_EXACT_ALARM` for apps whose
   core feature is alarms or a calendar; Zapstore and GitHub builds are not
   affected. Decision for Tim.
2. **Handle the buttons in native code.** A small Android receiver and an iOS
   notification handler (config plugins, like PearPetal's Kotlin module) that,
   with no app code running:
   - record the tap ("took", "later", "skip", the reminder id and time) in a
     small queue file;
   - dismiss the notification;
   - for "Later", schedule the repeat reminder itself.
   The worklet reads the queue when it next starts and writes the `log:` rows.
   This also keeps every tap, where "last response" keeps only one.
3. **Restore after restart.** `expo-notifications` already does this on
   Android. Keep it.
4. **iOS keeps only the next 64 pending notifications** (Apple's documented
   limit). Three pills three times a day is 63 a week, so PearCare should
   schedule a rolling window of one-shot reminders (the next two or three
   days) and top it up whenever the app opens or iOS gives it background
   time. Repeating triggers avoid the limit but cannot skip a single day when
   a pill was taken early.

## Not done

- **iPhone.** The spike built for the Simulator, but the tool that taps the
  Simulator (`sim-drive.sh`, Appium and WebDriverAgent on the Mac) failed to
  start, so the 64 limit and the buttons with the app closed were not
  measured. They need a run on the Simulator once the tool works, and the
  closed-app buttons need the iPhone SE.
- **Long battery test on the TCL** off USB power, over a night, to see the
  TCL's own battery saving with the phone truly idle.
