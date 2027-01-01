// Cuts a release:
//
//   node scripts/release.mjs patch    (or minor, major)
//   git push --follow-tags
//
// Pushing the tag is what publishes it: GitHub Actions builds the Windows
// installer and attaches it to a new release. Nothing here touches the network.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const changelog = join(root, 'CHANGELOG.md')
// The app and the share server talk to each other, so they carry one version.
const packages = ['desktop', 'share-server']

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))
const stop = (message) => {
  console.error(message)
  process.exit(1)
}

/** The text under one `## heading`, up to the next one. */
function section(text, heading) {
  const lines = text.split('\n')
  const start = lines.findIndex((l) => l === `## ${heading}` || l.startsWith(`## ${heading} - `))
  if (start < 0) return null
  const length = lines.slice(start + 1).findIndex((l) => l.startsWith('## '))
  return lines.slice(start + 1, length < 0 ? undefined : start + 1 + length).join('\n').trim()
}

function bump(version, level) {
  const [major, minor, patch] = version.split('.').map(Number)
  if (level === 'major') return `${major + 1}.0.0`
  if (level === 'minor') return `${major}.${minor + 1}.0`
  return `${major}.${minor}.${patch + 1}`
}

const [command] = process.argv.slice(2)

// Used by the release workflow to fill in the release page.
if (command === 'notes') {
  const tag = process.argv[3] ?? ''
  const version = tag.replace(/^v/, '')
  const built = readJson(join(root, 'desktop', 'package.json')).version
  if (version !== built) stop(`The tag says ${version} but desktop/package.json says ${built}.`)
  const notes = section(readFileSync(changelog, 'utf8'), version)
  if (!notes) stop(`CHANGELOG.md has nothing for ${version}.`)
  console.log(notes)
  process.exit(0)
}

if (!['major', 'minor', 'patch'].includes(command)) stop('Usage: node scripts/release.mjs <major|minor|patch>')
if (git('status', '--porcelain')) stop('Commit or stash your changes first.')
if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') stop('Releases are made from the main branch.')

const text = readFileSync(changelog, 'utf8')
const pending = section(text, 'Unreleased')
if (!pending) stop('CHANGELOG.md has nothing under Unreleased, so there is nothing to release.')

const next = bump(readJson(join(root, 'desktop', 'package.json')).version, command)
const today = new Date().toISOString().slice(0, 10)
writeFileSync(changelog, text.replace('## Unreleased\n', `## Unreleased\n\n## ${next} - ${today}\n`))

const files = ['CHANGELOG.md']
for (const name of packages) {
  for (const file of ['package.json', 'package-lock.json']) {
    const path = join(root, name, file)
    const json = readJson(path)
    json.version = next
    if (json.packages?.['']) json.packages[''].version = next
    writeFileSync(path, `${JSON.stringify(json, null, 2)}\n`)
    files.push(`${name}/${file}`)
  }
}

git('add', ...files)
git('commit', '-m', `Release ${next}`)
git('tag', '-a', `v${next}`, '-m', `Swoopcast ${next}`)
console.log(`Swoopcast ${next} is committed and tagged. Publish it with:\n\n  git push --follow-tags`)
