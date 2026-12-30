// The own-device link (wire protocol section 3a, amended 2026-11-29). Pure, so
// the phone that shows the QR and the one that reads it share one grammar.
//
//   pearcare://pair?topic={hex}&handshake={hex}&identity={hex}&expires={ms}&v=2
//   pear://pearcare/pair?...   (same fields, the suite's fallback scheme)
//
// The fields are device-link's pair link fields (peerloom-device-link
// src/pair-link.js): `topic` the short-lived pairing topic, `handshake` the
// one-time token, `identity` the person's identity key and `expires` when the
// link stops working. `v` is 2: the phone that shows the code asks first and both
// show the same number. A code from before that has no `v`. Built and read by hand here (no URL global needed), so
// the worklet and the WebView both run it.
//
// The link hands over the person's identity, so it is shown as a QR between two
// of their own devices and never sent to anyone. It works for 10 minutes
// (PAIR_TTL_MS) and once: the showing phone ends the session after one device
// links.

const PAIR_BASE = 'pearcare://pair'
const PAIR_FALLBACK = 'pear://pearcare/pair'
const FIELDS = ['topic', 'handshake', 'identity', 'expires']
const PAIR_TTL_MS = 10 * 60 * 1000

const isHex64 = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)

function encodePairLink ({ topic, handshake, identity, expiresMs, v: version }) {
  const v = { topic, handshake, identity, expires: String(expiresMs) }
  if (!isHex64(v.topic) || !isHex64(v.handshake) || !isHex64(v.identity) || !/^\d+$/.test(v.expires)) {
    throw new Error('bad pair link')
  }
  return PAIR_BASE + '?' + FIELDS.map((k) => k + '=' + v[k]).join('&') + (version ? '&v=' + version : '')
}

// Is this text an own-device link (either scheme)?
function isPairLink (text) {
  const s = String(text || '').trim().toLowerCase()
  return s.startsWith(PAIR_BASE + '?') || s.startsWith(PAIR_FALLBACK + '?')
}

// { topic, handshake, identity, expiresMs, v? } or a thrown Error.
function parsePairLink (text) {
  const s = String(text || '').trim()
  if (!isPairLink(s)) throw new Error('not a pair link')
  const q = s.slice(s.indexOf('?') + 1).split('#')[0]
  const v = {}
  for (const part of q.split('&')) {
    const i = part.indexOf('=')
    if (i <= 0) continue
    const k = part.slice(0, i)
    if (!(FIELDS.includes(k) || k === 'v') || k in v) continue
    v[k] = part.slice(i + 1).toLowerCase()
  }
  if (!isHex64(v.topic) || !isHex64(v.handshake) || !isHex64(v.identity)) throw new Error('bad pair link')
  if (!/^\d+$/.test(v.expires || '')) throw new Error('bad pair link')
  return { topic: v.topic, handshake: v.handshake, identity: v.identity, expiresMs: Number(v.expires), ...(/^\d+$/.test(v.v || '') ? { v: Number(v.v) } : {}) }
}

function pairLinkExpired (parsed, now = Date.now()) {
  return !parsed || !(parsed.expiresMs > now)
}

module.exports = { encodePairLink, parsePairLink, isPairLink, pairLinkExpired, PAIR_BASE, PAIR_FALLBACK, PAIR_TTL_MS }
