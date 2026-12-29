// Build release assets locally. No registry or remote CI is involved.
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { gzipSync } from 'node:zlib'
import { compareVersion } from '../packages/dsh-reasoning-zh-updater/update.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = resolve(process.argv[2] ?? join(root, 'dist'))
const packages = [
  ['dsh-reasoning-zh-cn', 'packages/dsh-reasoning-zh-cn'],
  ['dsh-reasoning-zh-cn-updater', 'packages/dsh-reasoning-zh-updater'],
]
const version = (await readFile(join(root, 'VERSION'), 'utf8')).trim()
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('VERSION must be x.y.z')
const tag = `v${version}`
if (process.env.GITHUB_REF_NAME && process.env.GITHUB_REF_NAME !== tag) throw new Error(`tag ${process.env.GITHUB_REF_NAME} != ${tag}`)
if (out === root || root.startsWith(`${out}\\`) || root.startsWith(`${out}/`)) throw new Error('output must be outside the repository')
const prior = JSON.parse(await readFile(process.argv[3] ? resolve(process.argv[3]) : join(root, 'compatibility.json'), 'utf8'))
await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })

// A minimal ustar writer for our static ESM package files. Every release is
// round-tripped through the standard tar reader by tests/release.test.mjs.
// Fixed header timestamps make rebuilding the same sources byte-identical;
// the Git tag and GitHub Release, not file mtimes, record when it shipped.
const ARCHIVE_MTIME = 499162500n
function tar(files) {
  const blocks = []
  for (const { name, data } of files) {
    const path = `package/${name}`
    if (Buffer.byteLength(path) > 100 || path.includes('\\')) throw new Error(`invalid package path: ${name}`)
    const header = Buffer.alloc(512)
    header.write(path, 0, 100, 'utf8')
    header.write('0000644\0', 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
    header.write(`${ARCHIVE_MTIME.toString(8).padStart(11, '0')}\0`, 136, 12, 'ascii')
    header.fill(32, 148, 156)
    header.write('0', 156, 1, 'ascii')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    // The checksum field is eight ASCII spaces while summing the header.
    const checksum = [...header].reduce((sum, byte) => sum + byte, 0)
    header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512))
  }
  blocks.push(Buffer.alloc(1024))
  return Buffer.concat(blocks)
}

async function walk(dir, prefix = '') {
  return (await Promise.all((await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name)).map(async item => {
    const name = prefix ? `${prefix}/${item.name}` : item.name
    return item.isDirectory() ? walk(join(dir, item.name), name) : [{ name, path: join(dir, item.name) }]
  }))).flat()
}

const tested = ['0.4.0-rc.1', '0.3.0-rc.5']
const manifest = { schema: 1, version, dsh: tested, packages: {} }
// Preserve compatibility declarations of older releases from an existing manifest.
// Each new package advertises only the tested DSH releases accepted by its
// engines.dsh; bump engines and add a tested release when supporting a new DSH.
if (prior && prior.packages) {
  for (const [name, releases] of Object.entries(prior.packages)) {
    if (manifest.packages[name] === undefined) manifest.packages[name] = {}
    for (const [v, info] of Object.entries(releases)) {
      if (!manifest.packages[name][v]) manifest.packages[name][v] = info
    }
  }
}
function satisfies(version, range) {
  if (typeof range !== 'string' || range.trim() === '') return false
  return range.trim().split(/\s+/).every(part => {
    const m = /^(>=|<=|>|<|=)?(.+)$/.exec(part)
    const cmp = m && compareVersion(version, m[2])
    if (cmp === null) throw new Error(`unsupported engines.dsh range: ${range}`)
    return ({ '>=': cmp >= 0, '<=': cmp <= 0, '>': cmp > 0, '<': cmp < 0, '=': cmp === 0, undefined: cmp === 0 })[m[1]]
  })
}
for (const [name, dir] of packages) {
  const manifestPath = join(root, dir, 'package.json')
  const pkg = JSON.parse(await readFile(manifestPath, 'utf8'))
  if (pkg.name !== name || pkg.version !== version || pkg.private !== true) throw new Error(`manifest mismatch: ${name}`)
  if (pkg.dsh?.bundle?.patch === undefined) throw new Error(`missing bundle declaration: ${name}`)
  for (const file of (await walk(join(root, dir))).filter(item => /\.(?:m?js)$/.test(item.name))) {
    execFileSync(process.execPath, ['--check', file.path], { stdio: 'inherit' })
  }
  const files = await Promise.all((await walk(join(root, dir))).map(async ({ name: relativeName, path }) => ({
    name: relativeName, data: await readFile(path),
  })))
  const archive = gzipSync(tar(files), { level: 9 })
  const asset = `${name}-${version}.tgz`
  await writeFile(join(out, asset), archive)
  const compatibleWith = tested.filter(dsh => satisfies(dsh, pkg.engines?.dsh))
  if (compatibleWith.length === 0) throw new Error(`no tested DSH release satisfies ${name} engines.dsh`)
  const info = { compatible: true, compatibleWith, asset, sha256: createHash('sha256').update(archive).digest('hex') }
  if (prior?.packages?.[name]?.[version] && JSON.stringify(prior.packages[name][version]) !== JSON.stringify(info)) {
    throw new Error(`published ${name}@${version} differs; bump VERSION instead of replacing a release`)
  }
  manifest.packages[name] ??= {}
  manifest.packages[name][version] = info
  console.log(`Built ${asset}: ${archive.length} bytes, ${files.length} files`)
}
const manifestText = JSON.stringify(manifest, null, 2) + '\n'
await writeFile(join(out, 'compatibility.json'), manifestText)
// The standard dist build also refreshes the checked-in history seed so the
// next release carries every earlier compatibility declaration forward.
if (out === join(root, 'dist')) await writeFile(join(root, 'compatibility.json'), manifestText)
await writeFile(join(out, 'SHA256SUMS.txt'), await Promise.all((await readdir(out)).sort().map(async name => {
  const bytes = await readFile(join(out, name))
  return `${createHash('sha256').update(bytes).digest('hex')}  ${name}`
})).then(lines => lines.join('\n') + '\n'))
console.log(`Release ${tag}: ${relative(root, out)}`)
