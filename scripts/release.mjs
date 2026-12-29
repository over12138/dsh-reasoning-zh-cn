// Build release assets locally and in GitHub Actions. No registry is involved.
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { gzipSync } from 'node:zlib'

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
await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })

// A minimal deterministic ustar writer. Package contents are already static ESM;
// no transpilation or dependency installation is required on CI or by users.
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
    header.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`, 136, 12, 'ascii')
    header.fill(32, 148, 156)
    header.write('0', 156, 1, 'ascii')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    header.write(`${[...header.subarray(148, 156)].reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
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

const manifest = { schema: 1, version, dsh: ['0.4.0-rc.1', '0.3.0-rc.5'], packages: {} }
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
  manifest.packages[name] = {
    [version]: {
      compatible: true,
      compatibleWith: manifest.dsh,
      asset,
      sha256: createHash('sha256').update(archive).digest('hex'),
    },
  }
  console.log(`Built ${asset}: ${archive.length} bytes, ${files.length} files`)
}
await writeFile(join(out, 'compatibility.json'), JSON.stringify(manifest, null, 2) + '\n')
await writeFile(join(out, 'SHA256SUMS.txt'), await Promise.all((await readdir(out)).sort().map(async name => {
  const bytes = await readFile(join(out, name))
  return `${createHash('sha256').update(bytes).digest('hex')}  ${name}`
})).then(lines => lines.join('\n') + '\n'))
console.log(`Release ${tag}: ${relative(root, out)}`)
