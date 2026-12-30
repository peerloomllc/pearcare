// Phones for tests, each in its own process (test/support/phone.js) on a local
// test network.
//   const net = await testNet(t)
//   const ann = await net.phone({ shift, tz, src })   shift: clock error in ms
//   net.phone({ dataDir, startOver })   opens a data folder the way the app does
//   await ann.call(method, args)

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { fork, execFileSync } = require('node:child_process')
const createTestnet = require('@hyperswarm/testnet')

// The test and its phones are on the same day, whatever time it is here.
process.env.TZ = 'Europe/London'

const ROOT = path.join(__dirname, '..', '..')
const MINUTE = 60 * 1000

async function waitFor (label, fn, ms = 20000) {
  const start = Date.now()
  let last = null
  while (Date.now() - start < ms) {
    try { const r = await fn(); if (r) return r } catch (e) { last = e }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error('timed out waiting for: ' + label + (last ? ' (' + last.message + ')' : ''))
}

async function testNet (t) {
  const testnet = await createTestnet(3)
  const dirs = []
  const phones = []
  const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'pearcare-phone-')); dirs.push(d); return d }
  t.after(async () => {
    await Promise.all(phones.map((p) => p.stop()))
    await testnet.destroy().catch(() => {})
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
  })

  async function phone ({ shift = 0, tz = 'Europe/London', src = path.join(ROOT, 'src'), dataDir = null, startOver = false } = {}) {
    const child = fork(path.join(__dirname, 'phone.js'), [], {
      env: { ...process.env, TZ: tz, PHONE_SRC: src, PHONE_DIR: dataDir ? '' : tmp(), PHONE_NET: JSON.stringify(testnet.bootstrap), PHONE_SHIFT: String(shift) },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    })
    const pending = new Map()
    let id = 1
    let gone = false
    child.on('message', (m) => { const p = pending.get(m.id); if (p) { pending.delete(m.id); if (m.error) p.reject(Object.assign(new Error(m.error), { code: m.code })); else p.resolve(m.result) } })
    child.on('exit', () => { gone = true; for (const p of pending.values()) p.reject(new Error('the phone stopped')); pending.clear() })
    const call = (method, args = {}) => new Promise((resolve, reject) => {
      if (gone) return reject(new Error('the phone stopped'))
      pending.set(id, { resolve, reject })
      child.send({ id: id++, method, args })
    })
    const out = {
      call,
      now: () => Date.now() + shift,
      setClock: (ms) => { shift = ms; return call('clock', { shift: ms }) },
      online: (on) => call('online', { on }),
      stop: async () => { if (gone) return; await Promise.race([call('stop').catch(() => {}), new Promise((resolve) => setTimeout(resolve, 1500))]); child.kill('SIGKILL') },
    }
    phones.push(out)
    await call('init', dataDir ? { dataDir, startOver } : {})
    await call('device:provisionMnemonic', { mnemonic: null })
    return out
  }
  return { phone, tmp }
}

// `helper` helps with the profile `care` of `owner`. Returns { groupId, inv }.
async function letHelp (owner, helper, name, care) {
  await owner.call('care:status')
  const { link, inv } = await owner.call('help:create', { label: name, care })
  await helper.call('help:join', { link, displayName: name })
  await waitFor(name + ' asks to help', async () => (await owner.call('help:list', { care })).find((x) => x.inv === inv)?.state === 'waiting')
  await owner.call('help:approve', { inv, care })
  const mine = await waitFor(name + ' may help', async () => (await helper.call('care:status')).profiles.find((p) => !p.own))
  return { groupId: mine.id, inv }
}

// The src folder of a released version, or null when this clone has no such tag.
function released (tag, dir) {
  try {
    execFileSync('sh', ['-c', 'git -C "$1" archive "$2" src | tar -x -C "$3"', 'sh', ROOT, tag, dir], { stdio: 'ignore' })
    if (!fs.existsSync(path.join(dir, 'src', 'careWire.js'))) return null
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'))
    return path.join(dir, 'src')
  } catch { return null }
}

module.exports = { testNet, letHelp, waitFor, released, MINUTE }
