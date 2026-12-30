// What the shell and the build settings promise: no phone backup and no move to a new
// phone takes PearCare's data, and copied data is only set aside when asked.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8')
const shell = read('app/index.tsx')

test('Android: every kind of data is left out of cloud backup and of a phone-to-phone move', () => {
  const { DATA_EXTRACTION_RULES, BACKUP_RULES } = require('../plugins/with-android-backup-exclusion')
  const part = (name) => DATA_EXTRACTION_RULES.split(`<${name}>`)[1].split(`</${name}>`)[0]
  for (const rules of [part('cloud-backup'), part('device-transfer'), BACKUP_RULES]) {
    for (const d of ['root', 'file', 'database', 'sharedpref', 'external', 'device_root', 'device_file', 'device_database', 'device_sharedpref']) {
      assert.ok(rules.includes(`<exclude domain="${d}" path="." />`), d)
    }
    assert.doesNotMatch(rules, /<include/)
  }
  const plugins = JSON.parse(read('app.json')).expo.plugins
  assert.ok(plugins.includes('./plugins/with-android-backup-exclusion'))
  // Its own rules would replace these.
  assert.deepEqual(plugins.find((p) => p[0] === 'expo-secure-store'), ['expo-secure-store', { configureAndroidBackup: false }])
})

test('iPhone: the data folder is left out of the backup before the worklet opens it', () => {
  const start = shell.slice(shell.indexOf('async function startWorkletOnce'))
  assert.ok(start.indexOf('await excludeFromBackup(`${dataDir}/${APP_STORE_DIR}`)') < start.indexOf("callRaw('init'"))
  assert.equal(shell.split(' excludePageFromBackup()').length - 1, 2, 'at the start and when the page has loaded')
})

test('copied data is only set aside after the person asked for it', () => {
  assert.equal(shell.split('restartWorklet({ startOver })').length - 1, 1)
  assert.match(shell, /if \(startOver && !_copied\) return replyError/)
  assert.match(read('src/ui/Copied.jsx'), /onClick=\{start\}/)
  assert.match(read('src/ui/main.jsx'), /window\.__pearCopied \? <Copied \/> : <><App \/>/)
})

test('iPhone: the local network question has its text and the service it looks for', () => {
  const { NSLocalNetworkUsageDescription: text, NSBonjourServices: services } = JSON.parse(read('app.json')).expo.ios.infoPlist
  assert.match(text, /^PearCare /)
  const type = /serviceType = "([^"]+)"/.exec(read('modules/local-network/ios/LocalNetworkModule.swift'))[1]
  assert.ok(services.includes(type), type)
})
