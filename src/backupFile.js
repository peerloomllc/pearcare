// The locked backup file: a JSON payload sealed with a password (from PearPetal's
// encrypted backups). Argon2id turns the password into a key, XSalsa20-Poly1305 locks
// the payload. The settings travel in the file, within limits, so they can be raised
// later without losing older files. What is in the payload: src/backup.js.

const b4a = require('b4a')
const sodium = require('sodium-universal')

const FILE_VERSION = 1
const MAX_FILE_CHARS = 20 * 1024 * 1024
const MIN_PASSWORD = 8
const OPS = 4
const MEM = 64 * 1024 * 1024
const MAX_OPS = 10
const MAX_MEM = 256 * 1024 * 1024

// The screens show these messages as they are.
const fail = (code, message) => Object.assign(new Error(message), { code })
const NEWER = 'This backup was made with a newer PearCare. Update PearCare first, then open it again.'
const NOT_A_BACKUP = 'This is not a PearCare backup. Choose the file called "PearCare backup".'
const DAMAGED = 'This backup is damaged and cannot be opened. Use another one if you have it.'

// A keyboard can add a space after a password, so the ends do not count.
const cleanPassword = (p) => String(p == null ? '' : p).trim()

function keyFor (password, salt, ops, mem) {
  const key = b4a.alloc(sodium.crypto_secretbox_KEYBYTES)
  sodium.crypto_pwhash(key, b4a.from(cleanPassword(password), 'utf8'), salt, ops, mem, sodium.crypto_pwhash_ALG_ARGON2ID13)
  return key
}

// Returns the file's text.
function seal (payload, password) {
  if (cleanPassword(password).length < MIN_PASSWORD) throw fail('SHORT_PASSWORD', 'Use at least 8 letters or numbers.')
  const salt = b4a.alloc(sodium.crypto_pwhash_SALTBYTES)
  const nonce = b4a.alloc(sodium.crypto_secretbox_NONCEBYTES)
  sodium.randombytes_buf(salt)
  sodium.randombytes_buf(nonce)
  const plain = b4a.from(JSON.stringify(payload), 'utf8')
  const box = b4a.alloc(plain.length + sodium.crypto_secretbox_MACBYTES)
  sodium.crypto_secretbox_easy(box, plain, nonce, keyFor(password, salt, OPS, MEM))
  return JSON.stringify({
    app: 'pearcare',
    version: FILE_VERSION,
    enc: {
      kdf: 'argon2id',
      opslimit: OPS,
      memlimit: MEM,
      salt: b4a.toString(salt, 'base64'),
      nonce: b4a.toString(nonce, 'base64'),
      cipher: 'xsalsa20poly1305',
      ct: b4a.toString(box, 'base64'),
    },
  })
}

// Returns the payload, or throws with a code:
//   NOT_A_BACKUP  another kind of file     NEWER  made by a later PearCare
//   DAMAGED       not complete             WRONG_PASSWORD
function open (text, password) {
  if (typeof text !== 'string' || text.length > MAX_FILE_CHARS) throw fail('NOT_A_BACKUP', NOT_A_BACKUP)
  let file = null
  try { file = JSON.parse(text) } catch {}
  if (!file || typeof file !== 'object' || file.app !== 'pearcare') throw /^\{"app":"pearcare"/.test(text) ? fail('DAMAGED', DAMAGED) : fail('NOT_A_BACKUP', NOT_A_BACKUP)
  if (file.version > FILE_VERSION) throw fail('NEWER', NEWER)
  const e = file.enc
  const within = (n, max) => Number.isInteger(n) && n >= 1 && n <= max
  if (!e || e.kdf !== 'argon2id' || e.cipher !== 'xsalsa20poly1305' || !within(e.opslimit, MAX_OPS) || !within(e.memlimit, MAX_MEM) || e.memlimit < sodium.crypto_pwhash_MEMLIMIT_MIN) throw fail('DAMAGED', DAMAGED)
  const [salt, nonce, box] = [e.salt, e.nonce, e.ct].map((s) => b4a.from(String(s), 'base64'))
  if (salt.length !== sodium.crypto_pwhash_SALTBYTES || nonce.length !== sodium.crypto_secretbox_NONCEBYTES || box.length <= sodium.crypto_secretbox_MACBYTES) throw fail('DAMAGED', DAMAGED)
  const plain = b4a.alloc(box.length - sodium.crypto_secretbox_MACBYTES)
  if (!sodium.crypto_secretbox_open_easy(plain, box, nonce, keyFor(password, salt, e.opslimit, e.memlimit))) throw fail('WRONG_PASSWORD', 'That is not the password of this backup. Capital letters count.')
  return JSON.parse(b4a.toString(plain, 'utf8'))
}

module.exports = { seal, open, fail, NEWER, DAMAGED, MIN_PASSWORD, MAX_FILE_CHARS }
