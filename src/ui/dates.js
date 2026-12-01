// Small date and time helpers shared by the screens.

export const pad2 = (n) => String(n).padStart(2, '0')

// Today on this phone as yyyymmdd.
export const todayYmd = () => { const d = new Date(); return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) }

// A moment as "8:05 am" (or the phone's own style).
export const clockWords = (ms) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
