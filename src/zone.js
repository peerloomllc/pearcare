// Clock times in a named time zone ('Europe/London'), for a profile whose person
// lives in another one than this phone. Pure. Without a zone every function uses
// the phone's own clock, which only the shell and the screen can rely on: the
// worklet always passes a zone or an offset.

const pad2 = (n) => String(n).padStart(2, '0')

const formats = new Map() // zone -> Intl.DateTimeFormat, or null when unknown
function formatFor (zone) {
  if (formats.has(zone)) return formats.get(zone)
  let f = null
  try {
    if (typeof zone === 'string' && zone && zone.length <= 64) {
      f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour12: false, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    }
  } catch {}
  if (formats.size > 200) formats.clear()
  formats.set(zone, f)
  return f
}

const isZone = (zone) => !!formatFor(zone)

// Minutes from this zone's clock to UTC at a moment, as Date#getTimezoneOffset
// gives them (New York in winter: 300).
const QUARTER = 15 * 60 * 1000 // no zone changes its clock in between
const offsets = new Map()
function offsetIn (zone, ms) {
  const f = zone ? formatFor(zone) : null
  if (!f) return new Date(ms).getTimezoneOffset()
  const quarter = Math.floor(ms / QUARTER)
  const key = zone + '|' + quarter
  if (offsets.has(key)) return offsets.get(key)
  const at = quarter * QUARTER
  const p = {}
  for (const { type, value } of f.formatToParts(new Date(at))) p[type] = Number(value)
  const out = Math.round((at - Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second)) / 60000)
  if (offsets.size > 5000) offsets.clear()
  offsets.set(key, out)
  return out
}

// The zone's date (yyyymmdd) and time (HH:MM) at a moment.
function clockIn (zone, ms) {
  const x = new Date(ms - offsetIn(zone, ms) * 60000)
  return {
    date: String(x.getUTCFullYear()) + pad2(x.getUTCMonth() + 1) + pad2(x.getUTCDate()),
    time: pad2(x.getUTCHours()) + ':' + pad2(x.getUTCMinutes()),
  }
}

// The moment a clock time on a date happens in the zone. A time that is skipped
// when the clock goes forward comes an hour later; of a time that happens twice
// it is the first. The same as new Date(y, m, d, h, min) on the phone's own clock.
function instantIn (zone, ymd, time) {
  const y = Number(ymd.slice(0, 4))
  const mo = Number(ymd.slice(4, 6)) - 1
  const d = Number(ymd.slice(6, 8))
  const [h, min] = String(time).split(':').map(Number)
  if (!zone || !formatFor(zone)) return new Date(y, mo, d, h, min, 0, 0).getTime()
  const wall = Date.UTC(y, mo, d, h, min)
  const before = wall + offsetIn(zone, wall - 86400000) * 60000
  const after = wall + offsetIn(zone, wall + 86400000) * 60000
  const fits = [before, after].filter((ms) => ms - offsetIn(zone, ms) * 60000 === wall)
  return fits.length ? Math.min(...fits) : before
}

// 'America/New_York' -> 'New York'
const cityOf = (zone) => String(zone || '').split('/').pop().replace(/_/g, ' ')

module.exports = { isZone, offsetIn, clockIn, instantIn, cityOf }
