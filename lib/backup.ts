// The shell's part of the backup file (src/backup.js): sending, saving and picking it.
// The password stays in the phone's secure storage, so the next backup takes one tap and
// Settings can show it again. It never leaves this phone.
import { Platform } from 'react-native'
import * as DocumentPicker from 'expo-document-picker'
import * as FileSystem from 'expo-file-system/legacy'
import * as SecureStore from 'expo-secure-store'
import * as Sharing from 'expo-sharing'

type Call = (method: string, args?: any) => Promise<any>
type Args = { password?: string, care?: string }

const PASSWORD_KEY = 'pearcare.backup.password'
const MAX_FILE_BYTES = 20 * 1024 * 1024
const COPIES = [FileSystem.cacheDirectory + 'backup/', FileSystem.cacheDirectory + 'DocumentPicker/']
const UTF8 = { encoding: FileSystem.EncodingType.UTF8 }

export const readBackupPassword = () => SecureStore.getItemAsync(PASSWORD_KEY).catch(() => null)
export const forgetBackupPassword = () => SecureStore.deleteItemAsync(PASSWORD_KEY).catch(() => {})

const warn = (e: any) => console.warn('[pearcare] backup: ' + (e?.message ?? String(e)))

// The app's own copies of backup files. Also at every start.
export async function deleteBackupCopies () {
  for (const dir of COPIES) { try { await FileSystem.deleteAsync(dir, { idempotent: true }) } catch {} }
}

async function makeFile (call: Call, { password, care }: Args) {
  const pw = String(password || (await readBackupPassword()) || '').trim()
  const r = await call('backup:make', { password: pw, care })
  if (r?.error) throw new Error(r.error)
  // Not worth losing the backup over: the page asks for the password again next time.
  await SecureStore.setItemAsync(PASSWORD_KEY, pw, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }).catch(warn)
  const d = new Date()
  const two = (n: number) => String(n).padStart(2, '0')
  return { text: r.result.text as string, name: `PearCare backup ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` }
}

let _cleanup: any = null
// The phone's share screen. It does not tell whether the file was sent, so the page asks.
export async function sendBackup (call: Call, args: Args) {
  const { text, name } = await makeFile(call, args)
  clearTimeout(_cleanup)
  await deleteBackupCopies()
  const path = COPIES[0] + name + '.json'
  try {
    await FileSystem.makeDirectoryAsync(COPIES[0], { intermediates: true })
    await FileSystem.writeAsStringAsync(path, text, UTF8)
    await Sharing.shareAsync(path, { mimeType: 'application/json', UTI: 'public.json', dialogTitle: 'Send the backup' })
  } catch (e) {
    warn(e)
    throw new Error('The backup could not be sent. Try again.')
  } finally {
    // On Android the other app can still be reading the file when the share screen closes.
    if (Platform.OS === 'ios') await deleteBackupCopies()
    else _cleanup = setTimeout(deleteBackupCopies, 10 * 60 * 1000)
  }
  return { ok: true }
}

// Android: a folder the person picks. Android never writes over a file of the same name.
export async function saveBackup (call: Call, args: Args) {
  const { text, name } = await makeFile(call, args)
  const SAF = FileSystem.StorageAccessFramework
  const folder = await SAF.requestDirectoryPermissionsAsync()
  if (!folder.granted) return { ok: false }
  let uri = ''
  try {
    uri = await SAF.createFileAsync(folder.directoryUri, name, 'application/json')
    await FileSystem.writeAsStringAsync(uri, text, UTF8)
    if (await FileSystem.readAsStringAsync(uri, UTF8) !== text) throw new Error('not the same')
  } catch (e) {
    warn(e)
    if (uri) await SAF.deleteAsync(uri).catch(() => {})
    throw new Error('The backup could not be saved there. Choose another folder or send it.')
  }
  return { ok: true }
}

// Picking and opening are two steps: a wrong password can be typed again without
// picking the file again.
let _picked: string | null = null
export async function pickBackup () {
  const r = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true })
    .catch((e) => { warn(e); throw new Error('The file could not be opened. Try again.') })
  const file = r.assets?.[0]
  if (r.canceled || !file) return { name: null }
  try {
    if ((file.size || 0) > MAX_FILE_BYTES) throw new Error('This file is too large for a PearCare backup. Choose the file called "PearCare backup".')
    _picked = await FileSystem.readAsStringAsync(file.uri, UTF8).catch(() => '')
  } finally {
    await deleteBackupCopies()
  }
  return { name: file.name }
}

export async function openBackup (call: Call, password: string) {
  const r = await call('backup:open', { text: _picked, password })
  if (r?.error) throw new Error(r.error)
  _picked = null
  return r.result
}
