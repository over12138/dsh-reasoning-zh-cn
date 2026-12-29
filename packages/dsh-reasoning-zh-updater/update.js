import https from 'node:https'
import tls from 'node:tls'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const RELEASES = 'https://api.github.com/repos/over12138/dsh-reasoning-zh-cn/releases/latest'
export const MAIN = 'dsh-reasoning-zh-cn'
export const UPDATER = 'dsh-reasoning-zh-cn-updater'
export const RELEASE_PREFIX = 'https://github.com/over12138/dsh-reasoning-zh-cn/releases/download/'
const ALLOWED_HOSTS = new Set(['api.github.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'])
const MAX_JSON = 2 * 1024 * 1024
const MAX_TARBALL = 10 * 1024 * 1024

function semver(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value ?? '')
  return match ? { nums: match.slice(1, 4).map(Number), pre: match[4] ? match[4].split('.') : [] } : null
}

/** SemVer precedence, including prerelease identifiers. */
export function compareVersion(a, b) {
  const left = semver(a), right = semver(b)
  if (!left || !right) return null
  for (let i = 0; i < 3; i++) if (left.nums[i] !== right.nums[i]) return Math.sign(left.nums[i] - right.nums[i])
  if (!left.pre.length || !right.pre.length) return Math.sign(right.pre.length - left.pre.length)
  for (let i = 0; i < Math.max(left.pre.length, right.pre.length); i++) {
    if (left.pre[i] === undefined) return -1
    if (right.pre[i] === undefined) return 1
    if (left.pre[i] === right.pre[i]) continue
    const x = /^\d+$/.test(left.pre[i]), y = /^\d+$/.test(right.pre[i])
    if (x && y) return Math.sign(Number(left.pre[i]) - Number(right.pre[i]))
    if (x !== y) return x ? -1 : 1
    return left.pre[i] < right.pre[i] ? -1 : 1
  }
  return 0
}

/** The only install asset this updater may fetch: a stable package in our repository's Releases. */
export function assetSpec(version) {
  if (typeof version !== 'string' || semver(version) === null || version.includes('-')) return undefined
  return `${RELEASE_PREFIX}v${version}/${MAIN}-${version}.tgz`
}

/** Read GitHub with the system trust store plus Node's built-in roots. Verification is never disabled. */
export function httpsGet(url, options = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    let parsed
    try { parsed = new URL(url) } catch (error) { reject(error); return }
    if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.has(parsed.hostname)) { reject(new Error(`unexpected release host: ${parsed.hostname}`)); return }
    let ca
    try { ca = [...tls.getCACertificates('default'), ...tls.getCACertificates('system')] } catch { /* use Node's default roots */ }
    const request = https.get(parsed, {
      headers: { 'user-agent': UPDATER, accept: options.accept ?? 'application/octet-stream' },
      ...(ca === undefined ? {} : { ca }),
      timeout: options.timeoutMs ?? 20_000,
    }, response => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        response.resume()
        if (redirects >= 5) { reject(new Error('too many GitHub redirects')); return }
        let next
        try { next = new URL(response.headers.location, parsed) } catch (error) { reject(error); return }
        resolve(httpsGet(next.href, options, redirects + 1))
        return
      }
      if (response.statusCode !== 200) { response.resume(); reject(new Error(`GitHub HTTP ${response.statusCode}`)); return }
      const chunks = []
      let size = 0
      const limit = options.limit ?? MAX_JSON
      response.on('data', chunk => {
        size += chunk.length
        if (size > limit) { request.destroy(new Error('release response too large')); return }
        chunks.push(chunk)
      })
      response.on('end', () => resolve({ body: Buffer.concat(chunks), headers: response.headers }))
      response.on('error', reject)
    })
    request.on('timeout', () => request.destroy(new Error('release request timed out')))
    request.on('error', reject)
  })
}

function sourcePath(source) {
  if (source.startsWith('file:')) {
    try { return fileURLToPath(source) } catch { return decodeURIComponent(source.slice(5)) }
  }
  return source
}

function isReleaseSource(source, version) {
  if (typeof source !== 'string') return false
  try {
    const actual = new URL(source), expected = new URL(assetSpec(version))
    return actual.protocol === 'https:' && actual.hostname === 'github.com'
      && actual.pathname === expected.pathname && actual.search === '' && actual.hash === ''
  } catch { return false }
}

function isLocalReleaseTarball(source, version) {
  if (typeof source !== 'string' || !source) return false
  const path = sourcePath(source).replaceAll('\\', '/')
  if (!/^(?:[A-Za-z]:\/|\/|\\\\)/.test(path)) return false
  return basename(path) === `${MAIN}-${version}.tgz`
}

/** Do not touch local source links, other plugins, registry installs, or a plugin the user deliberately disabled. */
export function canAutoUpdate(bundle) {
  if (!bundle || bundle.name !== MAIN || bundle.installed !== true || bundle.availability !== 'profile' || bundle.official === true) return false
  if (!isReleaseSource(bundle.source, bundle.version) && !isLocalReleaseTarball(bundle.source, bundle.version)) return false
  if (bundle.error && bundle.error.code !== 'incompatible-version') return false
  if (bundle.enabled === false && bundle.error?.code !== 'incompatible-version') return false
  return true
}

/** Newest stable published version explicitly declared compatible with the exact running DSH version. */
export function chooseRelease(manifest, runtime, installed) {
  if (typeof runtime !== 'string' || semver(runtime) === null) return undefined
  const entries = manifest?.packages?.[MAIN]
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return undefined
  if (!entries[installed] || typeof entries[installed] !== 'object' || typeof runtime !== 'string') return undefined
  return Object.entries(entries)
    .filter(([version]) => semver(version) !== null && !version.includes('-') && compareVersion(version, installed) === 1)
    .filter(([, info]) => info && typeof info === 'object' && info.compatible === true
      && Array.isArray(info.compatibleWith) && info.compatibleWith.includes(runtime))
    .map(([version]) => version)
    .sort((a, b) => compareVersion(b, a))[0]
}

function parseJson(buffer) {
  return JSON.parse(buffer.toString('utf8'))
}

async function latestRelease(get) {
  const { body } = await get(RELEASES, { accept: 'application/vnd.github+json' })
  if (body.length > MAX_JSON) throw new Error('release response too large')
  const release = parseJson(body)
  if (!release || typeof release !== 'object' || release.draft === true || release.prerelease === true) return undefined
  if (typeof release.tag_name !== 'string' || !/^v\d+\.\d+\.\d+$/.test(release.tag_name)) return undefined
  return release
}

function manifestUrl(release) {
  const asset = release?.assets?.find(item => item.name === 'compatibility.json')
  if (!asset || typeof asset.browser_download_url !== 'string') throw new Error('missing compatibility manifest')
  const expected = `${RELEASE_PREFIX}${release.tag_name}/compatibility.json`
  if (asset.browser_download_url !== expected) throw new Error('unexpected compatibility manifest URL')
  return expected
}

async function readManifest(release, get) {
  const { body } = await get(manifestUrl(release), { accept: 'application/json' })
  if (body.length > MAX_JSON) throw new Error('manifest too large')
  const manifest = parseJson(body)
  if (!manifest || manifest.schema !== 1 || !manifest.packages || typeof manifest.packages !== 'object') throw new Error('invalid compatibility manifest')
  return manifest
}

/** Read the exact running core version reported by the Host that owns this updater. */
export async function runningDshVersion(manager) {
  // The desktop Host exposes its profile context on the live pluginManager.
  // Its version comes from the running app rather than this plugin or the profile.
  const reported = manager?.profile?.runtimeVersion
  if (typeof reported === 'string' && semver(reported) !== null) return reported
  const candidates = []
  if (typeof process.env.DSH_INSTALL_DIR === 'string' && process.env.DSH_INSTALL_DIR !== '') {
    candidates.push(join(process.env.DSH_INSTALL_DIR, 'package.json'))
    candidates.push(join(dirname(process.env.DSH_INSTALL_DIR), 'package.json'))
  }
  for (const manifestPath of candidates) {
    try {
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
      if ((manifest.name === '@deepseek-ai/dsh' || manifest.name === '@deepseek-ai/dsh-desktop-runtime') && semver(manifest.version) !== null) return manifest.version
    } catch { /* try the next host-owned source */ }
  }
  try {
    const offered = await manager.listBundles({ names: ['@deepseek-ai/dsh-experimental-voice-input-bundle'] })
    const version = offered?.[0]?.installTarget?.version
    if (semver(version) !== null) return version
  } catch { /* caller reports runtime-unavailable */ }
  return undefined
}

function succeeded(result) {
  return result?.application === 'applied' || result?.application === 'restart-required'
}

function errorText(value) {
  return String(value?.diagnostic ?? value?.message ?? value ?? 'unknown error').slice(0, 800)
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Materialize a verified tarball in our persistent cache. Never install an unverified asset. */
async function materialize(version, info, get, cacheDir) {
  const name = `${MAIN}-${version}.tgz`
  if (!info || info.asset !== name || !/^[a-f0-9]{64}$/i.test(info.sha256 ?? '')) throw new Error('invalid asset declaration')
  const expected = info.sha256.toLowerCase()
  const path = join(cacheDir, name)
  try {
    const existing = await readFile(path)
    if (sha256(existing) === expected) return path
  } catch { /* download the verified asset below */ }
  const { body } = await get(assetSpec(version), { limit: MAX_TARBALL })
  if (sha256(body) !== expected) throw new Error('release sha256 mismatch')
  await mkdir(cacheDir, { recursive: true })
  await writeFile(path, body)
  return path
}

export function createUpdater(manager, options = {}) {
  let active
  let last
  let stopped = false
  const log = options.log ?? (() => {})
  const get = options.get ?? httpsGet
  const cacheDir = options.cacheDir ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'cache', 'dsh-reasoning-zh-cn')
  const statusFile = options.statusFile ?? join(cacheDir, 'status.json')
  async function record(result) {
    try {
      await mkdir(dirname(statusFile), { recursive: true })
      await writeFile(statusFile, JSON.stringify({ schema: 1, checkedAt: new Date().toISOString(), ...result }, null, 2) + '\n')
    } catch { /* the status file is diagnostic only; it never decides an update */ }
    return result
  }
  async function run() {
    const bundles = await manager.listBundles({ names: [MAIN] })
    const bundle = bundles.find(item => item.name === MAIN)
    if (!bundle?.installed) return { status: 'not-installed' }
    if (!canAutoUpdate(bundle)) return { status: 'not-managed', installed: bundle.version }
    const runtime = options.runtime ?? await runningDshVersion(manager)
    if (!runtime) return { status: 'runtime-unavailable', installed: bundle.version }
    const from = bundle.version
    let release, manifest
    try {
      release = await latestRelease(get)
      if (!release) return { status: 'no-stable-release', runtime, installed: from }
      manifest = await readManifest(release, get)
    } catch (error) { return { status: 'offline', runtime, installed: from, error: errorText(error) } }
    const to = chooseRelease(manifest, runtime, from)
    if (!to) return { status: 'up-to-date', runtime, installed: from, release: release.tag_name }
    const info = manifest.packages[MAIN][to]
    let target
    try {
      target = await materialize(to, info, get, cacheDir)
    } catch (error) { return { status: 'failed', step: 'download', runtime, installed: from, to, error: errorText(error) } }
    if (stopped) return { status: 'stopped', runtime }
    log('update started', MAIN, from, to)
    let removal
    try { removal = await manager.removeBundle(MAIN) } catch (error) { return { status: 'failed', step: 'remove', runtime, from, to, error: errorText(error) } }
    if (!succeeded(removal)) return { status: 'failed', step: 'remove', runtime, from, to, application: removal?.application, error: errorText(removal?.error) }
    let installed
    try {
      installed = await manager.installBundle(target, { enabled: true, saveExact: true, expected: { name: MAIN, version: to } })
    } catch (error) { installed = { application: 'failed', error: { message: errorText(error) } } }
    if (succeeded(installed)) return { status: 'updated', runtime, from, to, application: installed.application }
    log('update failed, restoring', from, errorText(installed?.error))
    let rollback
    try {
      const remaining = await manager.listBundles({ names: [MAIN] })
      const present = remaining.find(item => item.name === MAIN && item.installed)
      if (present?.version === from) {
        return { status: 'restored', runtime, from, to, error: errorText(installed?.error), application: present.enabled ? 'applied' : 'restored-by-host' }
      }
      if (present) await manager.removeBundle(MAIN)
      const previousTarball = isReleaseSource(bundle.source, from) || isLocalReleaseTarball(bundle.source, from)
        ? await materialize(from, manifest.packages[MAIN][from], get, cacheDir)
        : bundle.source
      rollback = await manager.installBundle(previousTarball, { enabled: true, saveExact: true, expected: { name: MAIN, version: from } })
    } catch (error) { rollback = { application: 'failed', error: { message: errorText(error) } } }
    if (succeeded(rollback)) return { status: 'restored', runtime, from, to, error: errorText(installed?.error), application: rollback.application }
    return { status: 'rollback-failed', runtime, from, to, error: errorText(installed?.error), restoreError: errorText(rollback?.error) }
  }
  return {
    run() {
      if (!active) active = run().catch(error => ({ status: 'failed', error: errorText(error) })).then(record).then(result => { last = result; return result }).finally(() => { active = undefined })
      return active
    },
    get last() { return last },
    stop() { stopped = true },
  }
}

/**
 * Start a timer from the same root context DSH's own Plugin Manager callers use.
 * HMR loads plugins inside its AsyncLocalStorage transaction. Timers created there
 * inherit that store; calling Plugin Manager from them later fails with
 * "HMR transactions cannot be nested". The HMR service uses executing.exit() for
 * this (see watchConfig); without HMR, run the timer directly.
 */
export function outsideHmrTransaction(ctx, startTimer) {
  const executing = ctx.get?.('hmr')?.executing
  return typeof executing?.exit === 'function' ? executing.exit(startTimer) : startTimer()
}
