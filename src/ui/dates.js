// Small date and time helpers shared by the screens.

import { offsetIn, clockIn, cityOf } from '../zone.js'

export const pad2 = (n) => String(n).padStart(2, '0')

// Today on this phone as yyyymmdd.
export const todayYmd = () => { const d = new Date(); return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) }

// A moment as "8:05 am" (or the phone's own style), on this phone's clock or in
// `zone`.
export const clockWords = (ms, zone) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: zone || undefined })

// --- a person whose times are on the clock of another time zone (src/zone.js) ---

export const phoneZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
// Does the clock in `zone` show another time than this phone now?
export const otherClock = (zone, now = Date.now()) => !!zone && offsetIn(zone, now) !== offsetIn(null, now)

// The zone of the person Today shows, null for this phone's clock. Set by App
// before it draws.
let shown = null
export const setShownZone = (zone) => { shown = zone || null }
export const shownZone = () => shown
// The date (yyyymmdd) and time (HH:MM) there now.
export const clockThere = () => clockIn(shown, Date.now())

export const whoseTime = (name) => (name ? name + "'s" : 'their') + ' time'
// "All times here are Mum's time (London). It is 1:05 AM there now."
export const zoneLine = (zone, name, now) => 'All times here are ' + whoseTime(name) + ' (' + cityOf(zone) + '). It is ' + clockWords(now, zone) + ' there now.'
