import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const node = process.execPath

/** Strict tar header validation plus extraction. Any checksum mismatch fails. */
function untar(gz) {
  const tar = gunzipSync(gz)
  const files = new Map()
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    const field = (start, end) => header.subarray(start, end).toString('ascii').replace(/\0.*$/, '').trim()
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    assert.equal(header.subarray(257, 262).toString('ascii'), 'ustar')
    const stored = parseInt(field(148, 156), 8)
    const actual = [...header].reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0)
    assert.equal(stored, actual, `tar checksum for ${name}`)
    const size = parseInt(field(124, 136), 8)
    assert(Number.isSafeInteger(size) && size >= 0)
    const start = offset + 512
    files.set(name, tar.subarray(start, start + size))
    offset = start + Math.ceil(size / 512) * 512
  }
  assert(tar.subarray(offset).every(byte => byte === 0), 'only zero end-of-archive blocks may follow the entries')
  return files
}

async function walk(dir, prefix = '') {
  return (await Promise.all((await readdir(dir, { withFileTypes: true })).map(async item => {
    const name = prefix ? `${prefix}/${item.name}` : item.name
    return item.isDirectory() ? walk(join(dir, item.name), name) : [name]
  }))).flat().sort()
}

test('release archives pass checksum validation and contain exactly the checked-in source', { timeout: 30000 }, async () => {
  const out = await mkdtemp(join(tmpdir(), 'dsh-reasoning-zh-release-'))
  try {
    execFileSync(node, [join(root, 'scripts/release.mjs'), out], { stdio: 'inherit' })
    const version = (await readFile(join(root, 'VERSION'), 'utf8')).trim()
    const manifest = JSON.parse(await readFile(join(out, 'compatibility.json'), 'utf8'))
    for (const [name, dir] of [['dsh-reasoning-zh-cn', 'dsh-reasoning-zh-cn'], ['dsh-reasoning-zh-cn-updater', 'dsh-reasoning-zh-updater']]) {
      const asset = `${name}-${version}.tgz`
      const info = manifest.packages[name][version]
      assert.deepEqual(info.compatibleWith, name === 'dsh-reasoning-zh-cn-updater' ? ['0.4.0-rc.1'] : ['0.4.0-rc.1', '0.3.0-rc.5'])
      const gz = await readFile(join(out, asset))
      const digest = createHash('sha256').update(gz).digest('hex')
      assert.equal(digest, info.sha256)
      const files = untar(gz)
      const originals = await walk(join(root, 'packages', dir))
      assert.deepEqual([...files.keys()].sort(), originals.map(file => `package/${file}`))
      for (const file of originals) {
        assert(files.get(`package/${file}`).equals(await readFile(join(root, 'packages', dir, file))), file)
      }
      const checksums = await readFile(join(out, 'SHA256SUMS.txt'), 'utf8')
      assert(checksums.includes(`${digest}  ${asset}`))
    }
  } finally { await rm(out, { recursive: true, force: true }) }
})

test('rebuilding the same release version produces byte-identical archives and manifest', { timeout: 30000 }, async () => {
  const first = await mkdtemp(join(tmpdir(), 'dsh-reasoning-zh-release-a-'))
  const second = await mkdtemp(join(tmpdir(), 'dsh-reasoning-zh-release-b-'))
  try {
    execFileSync(node, [join(root, 'scripts/release.mjs'), first], { stdio: 'inherit' })
    await new Promise(resolve => setTimeout(resolve, 1100)) // A clock-based archive timestamp would now differ.
    execFileSync(node, [join(root, 'scripts/release.mjs'), second], { stdio: 'inherit' })
    for (const name of await readdir(first)) {
      assert((await readFile(join(first, name))).equals(await readFile(join(second, name))), `${name} must be reproducible`)
    }
  } finally {
    await rm(first, { recursive: true, force: true })
    await rm(second, { recursive: true, force: true })
  }
})
