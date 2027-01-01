import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app, safeStorage } from 'electron'
import { DEFAULT_SETTINGS } from '@shared/defaults'
import type { Settings } from '@shared/types'

type Stored = Omit<Settings, 'hasShareToken'> & { shareTokenCipher?: string }

const file = (): string => join(app.getPath('userData'), 'settings.json')

let state: Stored = DEFAULT_SETTINGS

/** Write beside the target and swap, so a crash can't leave a half-written file. */
export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, JSON.stringify(value))
  await rename(temp, path)
}

export async function loadSettings(): Promise<void> {
  try {
    const saved = JSON.parse(await readFile(file(), 'utf8')) as Partial<Stored>
    state = {
      ...DEFAULT_SETTINGS,
      ...saved,
      lastRecording: { ...DEFAULT_SETTINGS.lastRecording, ...saved.lastRecording }
    }
  } catch {
    state = { ...DEFAULT_SETTINGS }
  }
}

export function currentSettings(): Settings {
  const { shareTokenCipher, ...rest } = state
  return { ...rest, hasShareToken: Boolean(shareTokenCipher) }
}

export async function shareToken(): Promise<string | null> {
  if (!state.shareTokenCipher) return null
  try {
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(state.shareTokenCipher, 'base64'))
    return result
  } catch {
    return null
  }
}

async function encryptToken(token: string): Promise<string> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) {
    throw new Error('Your system has no password store, so the token can’t be saved safely. On Linux, install GNOME Keyring or KWallet.')
  }
  return (await safeStorage.encryptStringAsync(token)).toString('base64')
}

export async function updateSettings(patch: Partial<Settings> & { shareToken?: string }): Promise<Settings> {
  const { shareToken: token, hasShareToken: _derived, ...rest } = patch
  // Encrypt before touching the state, so a failure leaves the old settings intact.
  const cipher = token === undefined ? state.shareTokenCipher : token ? await encryptToken(token) : undefined
  state = { ...state, ...rest, shareTokenCipher: cipher }
  await writeJson(file(), state)
  return currentSettings()
}
