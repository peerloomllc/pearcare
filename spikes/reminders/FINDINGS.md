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

- **Long battery test on the TCL** off USB power, over a night, to see the
  TCL's own battery saving with the phone truly idle.

## iPhone, Simulator run (2026-11-30, PearCare itself)

Built with `SIM=1 scripts/ios-dev-install.sh` on the PearCare-iOS27
Simulator (iOS 27). `sim-drive.sh` started fine this time.

- **60 reminders.** 13 pills with two times each want 65 reminders in the
  3-day window. The app scheduled the nearest 60 and iOS accepted all 60
  with no errors (`items=13 window=60 scheduled=60 failed=0`).
- **Later after a restart.** Later on the Today card, then the Simulator was
  shut down and booted again: the repeat was still pending (`later=1`) and
  fired on time 10 minutes after the tap.
- **Took it with the app closed.** PearCare terminated, the Later repeat
  arrived, Took it pressed from the notification (swipe left, View, Took it).
  iOS started PearCare in the background, the tap was queued, drained and
  marked (`[taps] entries=1 marked=1 acked=1`) and the Later repeat was gone
  (`later=0`), all within a second.
- **Donations hidden.** About shows no Support development section on iOS.

## iPhone SE run (2026-11-30)

Development build from `scripts/ios-dev-install.sh`, PearCare swiped away
before each reminder.

- **Reminders fire on time** with the app closed, as a banner while the phone
  is in use and on the lock screen while locked.
- **Later from the notification** (app closed): the tap was queued and the
  repeat scheduled natively (`later=1` on the next open), and it came back
  10 minutes later.
- **Took it from the notification** (app closed): marked taken
  (`[taps] entries=1 marked=1`) and the Later repeat cancelled (`later=0`).
  The pill showed as taken on opening the app.
- **Not explained:** the first two reminders on this phone (9:01 and 9:05)
  were delivered (iOS logged the fire and kept them in Notification Center)
  but Tim saw no banner. Every reminder after that showed normally.
