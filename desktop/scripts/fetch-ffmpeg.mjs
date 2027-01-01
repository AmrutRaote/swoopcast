// Downloads the FFmpeg build that does the screen capture on Windows.
//
// It's the LGPL build on purpose: shipping it as a separate program doesn't put
// any licence conditions on the rest of the app. macOS records through Chromium
// and Linux uses the distribution's own FFmpeg, so neither needs a download.
import { spawnSync } from 'node:child_process'
import { createWriteStream, existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const ASSETS = {
  'win32-x64': 'ffmpeg-n8.1-latest-win64-lgpl-8.1.zip',
  'win32-arm64': 'ffmpeg-n8.1-latest-winarm64-lgpl-8.1.zip'
}
const BASE = 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest'

// `--target=win32-x64` fetches for another platform when cross-packaging.
const target = process.argv.find((a) => a.startsWith('--target='))?.slice(9) ?? `${process.platform}-${process.arch}`
const asset = ASSETS[target]
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'vendor', target)

if (!asset || existsSync(join(out, 'ffmpeg.exe'))) process.exit(0)

async function find(dir, name) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      const hit = await find(path, name)
      if (hit) return hit
    } else if (entry.name === name) return path
  }
  return null
}

const work = await mkdtemp(join(tmpdir(), 'swoopcast-ffmpeg-'))
try {
  console.log(`Downloading the capture engine for ${target} (about 165 MB, once)…`)
  const response = await fetch(`${BASE}/${asset}`)
  if (!response.ok) throw new Error(`Download failed with status ${response.status}`)
  const zip = join(work, 'ffmpeg.zip')
  await pipeline(Readable.fromWeb(response.body), createWriteStream(zip))

  // Windows 10 and later ship bsdtar, which reads zip files. It needs the full
  // path: inside Git Bash, plain `tar` is GNU tar, which can't.
  const bsdtar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
  const unpack = process.platform === 'win32' ? [bsdtar, ['-xf', zip, '-C', work]] : ['unzip', ['-q', zip, '-d', work]]
  const result = spawnSync(unpack[0], unpack[1], { stdio: 'inherit' })
  if (result.status !== 0) throw new Error('The download couldn’t be unpacked')

  await mkdir(out, { recursive: true })
  for (const name of ['LICENSE.txt', 'ffmpeg.exe']) {
    const from = await find(work, name)
    if (!from) throw new Error(`${name} is missing from the download`)
    await copyFile(from, join(out, name))
  }
  console.log('Capture engine ready.')
} catch (error) {
  // Without it the app still records, with the system cursor in the picture, so don't fail the install.
  console.warn(`Couldn't fetch the capture engine: ${error.message}\nRun "npm run postinstall" to try again.`)
} finally {
  await rm(work, { recursive: true, force: true })
}
