// The "Can see" invite link (wire protocol section 3c). Pure, so the worklet
// (which makes the link) and the viewer side (which reads it) share one grammar.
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

const { defaultEncodeInvite } = require('@peerloom/core/engine')

const SEE_BASE = 'https://peerloomllc.com/care/see'
const SEE_FALLBACK = 'pear://pearcare/see'
const FIELDS = ['base', 'enc', 'gid', 'topic', 'owner', 'ts']
// Fields that belong to a helper invite or a care base. Never in a viewer link.
const FORBIDDEN = ['inv', 'care', 'careBaseKey', 'careEncKey']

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

// Read a viewer invite. Throws on anything that is not a complete, clean one.
function parseSeeLink (text) {
  const s = String(text || '').trim()
  if (!isSeeLink(s)) throw new Error('not a PearCare sharing link')
  const at = s.search(/[#?]/)
  if (at === -1) throw new Error('the link is incomplete')
  // Parsed by hand: the Bare worklet has no URLSearchParams.
  const params = new Map()
  for (const part of s.slice(at + 1).split(/[&#?]/)) {
    if (!part) continue
    const eq = part.indexOf('=')
    const k = eq === -1 ? part : part.slice(0, eq)
    let val = eq === -1 ? '' : part.slice(eq + 1)
    try { val = decodeURIComponent(val) } catch { throw new Error('the link is incomplete') }
    params.set(k, val)
  }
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

// The engine's joinGroup invite for a parsed link (viewer side).
function toInviteKey (parsed) {
  return defaultEncodeInvite({ groupId: parsed.groupId, groupKey: parsed.groupKey, encryptionKey: parsed.encryptionKey, bootstrap: parsed.bootstrap })
}

module.exports = { encodeSeeLink, parseSeeLink, isSeeLink, toInviteKey, SEE_BASE, SEE_FALLBACK }
