// The invite links (wire protocol sections 3b and 3c). Pure, so the worklet
// (which makes a link) and the joining side (which reads it) share one grammar.
//
// "Can see" (viewer) link:
//
//   https://peerloomllc.com/care/see#base={hex}&enc={hex}&gid={groupId}&topic={hex}&owner={hex}&ts={ms}
//   pear://pearcare/see#...   (same fields)
//   pearcare://see#...        (same fields; PearCare's own scheme, which the
//                             peerloomllc.com/care/see page forwards to, since
//                             pear:// is shared with other apps on iOS)
//
//   base   the view base key (Autobase bootstrap)
//   enc    the view base encryption key
//   gid    the core group id, which names the base on the joining device
//   topic  the core group key the swarm topic comes from
//   owner  the inviting owner device's pubkey
//   ts     when the link was made (ms)
//
// The fields ride in the #fragment, so a browser never sends the keys to
// peerloomllc.com. A link that carries any care base or helper field is refused:
// a viewer link must never be able to open the care base.
//
// "Can help" (helper) link, amended 2026-11-29 (sharing slice step 4): the same
// fields as a viewer link, for the CARE base, plus `inv`:
//
//   https://peerloomllc.com/care/help#base={hex}&enc={hex}&gid={groupId}&topic={hex}&inv={hex32}&owner={hex}&ts={ms}
//   pear://pearcare/help#...   pearcare://help#...   (same fields)
//
//   inv    the invite id (16 random bytes, hex): single use, bound to the first
//          person who asks to help with it (src/helpWire.js)
//   ts     when the link was made; it can be used for 24 hours (HELP_TTL_MS)

const { defaultEncodeInvite } = require('@peerloom/core/engine')

const SEE_BASE = 'https://peerloomllc.com/care/see'
const SEE_FALLBACK = 'pear://pearcare/see'
const FIELDS = ['base', 'enc', 'gid', 'topic', 'owner', 'ts']
// Fields that belong to a helper invite or a care base. Never in a viewer link.
const FORBIDDEN = ['inv', 'care', 'careBaseKey', 'careEncKey']

const HELP_BASE = 'https://peerloomllc.com/care/help'
const HELP_FALLBACK = 'pear://pearcare/help'
const HELP_FIELDS = ['base', 'enc', 'gid', 'topic', 'inv', 'owner', 'ts']
// A helper link can be used for 24 hours after it was made.
const HELP_TTL_MS = 24 * 60 * 60 * 1000

const isHex32 = (s) => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s)
const isHex64 = (s) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
const isGroupId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(s)

function encodeSeeLink ({ bootstrap, encryptionKey, groupId, groupKey, owner, ts }, base = SEE_BASE) {
  const v = { base: bootstrap, enc: encryptionKey, gid: groupId, topic: groupKey, owner, ts: String(ts) }
  if (!isHex64(v.base) || !isHex64(v.enc) || !isGroupId(v.gid) || !isHex64(v.topic) || !isHex64(v.owner) || !/^\d+$/.test(v.ts)) {
    throw new Error('bad view invite')
  }
  return base + '#' + FIELDS.map((k) => k + '=' + encodeURIComponent(v[k])).join('&')
}

// Is this text a viewer invite link (either scheme)?
function isSeeLink (text) {
  return /^(https:\/\/peerloomllc\.com\/care|pear:\/\/pearcare|pearcare:\/)\/see(?![a-z])/i.test(String(text || '').trim())
}

// The fields of a link, parsed by hand: the Bare worklet has no URLSearchParams.
function linkParams (s) {
  const at = s.search(/[#?]/)
  if (at === -1) throw new Error('the link is incomplete')
  const params = new Map()
  for (const part of s.slice(at + 1).split(/[&#?]/)) {
    if (!part) continue
    const eq = part.indexOf('=')
    const k = eq === -1 ? part : part.slice(0, eq)
    let val = eq === -1 ? '' : part.slice(eq + 1)
    try { val = decodeURIComponent(val) } catch { throw new Error('the link is incomplete') }
    params.set(k, val)
  }
  return params
}

// Read a viewer invite. Throws on anything that is not a complete, clean one.
function parseSeeLink (text) {
  const s = String(text || '').trim()
  if (!isSeeLink(s)) throw new Error('not a PearCare sharing link')
  const params = linkParams(s)
  for (const f of FORBIDDEN) if (params.has(f)) throw new Error('this link is not a viewer link')
  const get = (k) => params.get(k)
  const out = {
    bootstrap: get('base'),
    encryptionKey: get('enc'),
    groupId: get('gid'),
    groupKey: get('topic'),
    owner: get('owner'),
    ts: Number(get('ts')),
  }
  if (!isHex64(out.bootstrap) || !isHex64(out.encryptionKey) || !isGroupId(out.groupId) || !isHex64(out.groupKey) || !isHex64(out.owner)) {
    throw new Error('the link is incomplete')
  }
  if (!Number.isInteger(out.ts) || out.ts <= 0) throw new Error('the link is incomplete')
  return out
}

function encodeHelpLink ({ bootstrap, encryptionKey, groupId, groupKey, inv, owner, ts }, base = HELP_BASE) {
  const v = { base: bootstrap, enc: encryptionKey, gid: groupId, topic: groupKey, inv, owner, ts: String(ts) }
  if (!isHex64(v.base) || !isHex64(v.enc) || !isGroupId(v.gid) || !isHex64(v.topic) || !isHex32(v.inv) || !isHex64(v.owner) || !/^\d+$/.test(v.ts)) {
    throw new Error('bad helper invite')
  }
  return base + '#' + HELP_FIELDS.map((k) => k + '=' + encodeURIComponent(v[k])).join('&')
}

// Is this text a helper invite link (any scheme)?
function isHelpLink (text) {
  return /^(https:\/\/peerloomllc\.com\/care|pear:\/\/pearcare|pearcare:\/)\/help(?![a-z])/i.test(String(text || '').trim())
}

// Read a helper invite. Throws on anything that is not a complete one. Does not
// check its age; helpLinkExpired does, so the caller can word it.
function parseHelpLink (text) {
  const s = String(text || '').trim()
  if (!isHelpLink(s)) throw new Error('not a PearCare helper link')
  const params = linkParams(s)
  const get = (k) => params.get(k)
  const out = {
    bootstrap: get('base'),
    encryptionKey: get('enc'),
    groupId: get('gid'),
    groupKey: get('topic'),
    inv: get('inv'),
    owner: get('owner'),
    ts: Number(get('ts')),
  }
  if (!isHex64(out.bootstrap) || !isHex64(out.encryptionKey) || !isGroupId(out.groupId) || !isHex64(out.groupKey) || !isHex32(out.inv) || !isHex64(out.owner)) {
    throw new Error('the link is incomplete')
  }
  if (!Number.isInteger(out.ts) || out.ts <= 0) throw new Error('the link is incomplete')
  return out
}

// More than 24 hours old (or made more than 5 minutes in the future).
function helpLinkExpired (parsed, now = Date.now()) {
  return !(parsed && parsed.ts > 0) || now > parsed.ts + HELP_TTL_MS || parsed.ts > now + 5 * 60 * 1000
}

// The engine's joinGroup invite for a parsed link (viewer side).
function toInviteKey (parsed) {
  return defaultEncodeInvite({ groupId: parsed.groupId, groupKey: parsed.groupKey, encryptionKey: parsed.encryptionKey, bootstrap: parsed.bootstrap })
}

module.exports = { encodeSeeLink, parseSeeLink, isSeeLink, encodeHelpLink, parseHelpLink, isHelpLink, helpLinkExpired, toInviteKey, SEE_BASE, SEE_FALLBACK, HELP_BASE, HELP_FALLBACK, HELP_TTL_MS }
