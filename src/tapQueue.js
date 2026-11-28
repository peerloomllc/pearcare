// What to do with the taps the native side queued while no app code was running.
// Pure, so it unit-tests under node.
//
// The native notification handler (Android: PearCareNotificationsService from
// plugins/with-android-care-taps.js; iOS: modules/care-taps) is the ONLY owner of
// a "Took it" or "Later" tap, alive app or not. It appends one entry per tap,
// dismisses the notification and, for "Later", schedules the repeat itself. JS
// never handles the tap directly; it only drains this queue:
//   entry = { id, action: 'took'|'later', notificationId, occ, date, itemId, slot, tapAt }
//
// planDrain decides, for a batch of entries:
//   marks  one log:mark 'done' per occurrence that got a "Took it" (several taps
//          on the same occurrence collapse into one; the earliest tap time wins),
//          each with the queue ids it consumes
//   ack    ids to remove straight away: "Later" taps (already rescheduled
//          natively, nothing to log) and malformed entries
//   dropped how many malformed entries were thrown away
// The caller acks a mark's ids only after the log:mark succeeded, so a failed
// write is retried on the next drain. Marking the same occurrence twice is
// harmless: the log row is last-writer-wins.

const DATE_RE = /^\d{8}$/
const ITEM_RE = /^[0-9a-f]{8,64}$/
const SLOT_RE = /^(\d{4}|x)$/

function validEntry (e) {
  return !!(e && typeof e === 'object' &&
    typeof e.id === 'string' && e.id &&
    (e.action === 'took' || e.action === 'later') &&
    DATE_RE.test(String(e.date)) && ITEM_RE.test(String(e.itemId)) && SLOT_RE.test(String(e.slot)))
}

function planDrain (entries) {
  const marks = new Map()
  const ack = []
  let dropped = 0
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!validEntry(e)) {
      dropped++
      if (e && typeof e.id === 'string' && e.id) ack.push(e.id)
      continue
    }
    if (e.action === 'later') { ack.push(e.id); continue }
    const key = 'log:' + e.date + ':' + e.itemId + ':' + e.slot
    const at = Number.isFinite(e.tapAt) ? e.tapAt : null
    const cur = marks.get(key)
    if (!cur) marks.set(key, { key, date: e.date, itemId: e.itemId, slot: e.slot, at, ids: [e.id] })
    else {
      cur.ids.push(e.id)
      if (at != null && (cur.at == null || at < cur.at)) cur.at = at
    }
  }
  return { marks: [...marks.values()], ack, dropped }
}

// Parse what the native read() hands back: a JSON array, or one JSON object per
// line. Unparseable lines are skipped here; the native ack drops them from the file.
function parseQueue (text) {
  if (!text) return []
  const s = String(text).trim()
  if (s.startsWith('[')) { try { const a = JSON.parse(s); return Array.isArray(a) ? a : [] } catch { return [] } }
  const out = []
  for (const line of s.split('\n')) {
    if (!line.trim()) continue
    try { out.push(JSON.parse(line)) } catch {}
  }
  return out
}

module.exports = { planDrain, parseQueue, validEntry }
