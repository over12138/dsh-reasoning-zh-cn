export const RELEASES = 'https://api.github.com/repos/over12138/dsh-reasoning-zh-cn/releases/latest'
export const MAIN = 'dsh-reasoning-zh-cn'
export const UPDATER = 'dsh-reasoning-zh-cn-updater'
export const RELEASE_PREFIX = 'https://github.com/over12138/dsh-reasoning-zh-cn/releases/download/'
const MAX_BYTES = 2 * 1024 * 1024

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

/** The only install spec this updater may use: a stable package asset in our repository's releases. */
export function assetSpec(version) {
  if (typeof version !== 'string' || semver(version) === null || version.includes('-')) return undefined
  return `${RELEASE_PREFIX}v${version}/${MAIN}-${version}.tgz`
}

function isReleaseSource(source, version) {
  if (typeof source !== 'string') return false
  try {
    const actual = new URL(source), expected = new URL(assetSpec(version))
    return actual.protocol === 'https:' && actual.hostname === 'github.com'
      && actual.pathname === expected.pathname && actual.search === '' && actual.hash === ''
  } catch { return false }
}

/** Do not touch local links, other plugins, registry installs, or an update the user deliberately turned off. */
export function canAutoUpdate(bundle) {
  if (!bundle || bundle.name !== MAIN || bundle.installed !== true || bundle.availability !== 'profile' || bundle.official === true) return false
  if (!isReleaseSource(bundle.source, bundle.version)) return false
  if (bundle.error && bundle.error.code !== 'incompatible-version') return false
  if (bundle.enabled === false && bundle.error?.code !== 'incompatible-version') return false
  return true
}

/** Choose the newest stable published version declared compatible with the exact running DSH version. */
export function chooseRelease(manifest, runtime, installed) {
  if (typeof runtime !== 'string' || semver(runtime) === null) return undefined
  const entries = manifest?.packages?.[MAIN]
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return undefined
  return Object.entries(entries)
    .filter(([version, info]) => semver(version) !== null && !version.includes('-') && compareVersion(version, installed) === 1)
    .filter(([, info]) => info && typeof info === 'object' && info.compatible === true
      && Array.isArray(info.compatibleWith) && info.compatibleWith.includes(runtime))
    .map(([version]) => version)
    .sort((a, b) => compareVersion(b, a))[0]
}

async function readJson(response) {
  const text = await response.text()
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error('release response too large')
  return JSON.parse(text)
}

async function latestRelease(fetchImpl) {
  const response = await fetchImpl(RELEASES, { headers: { accept: 'application/vnd.github+json', 'user-agent': UPDATER }, signal: AbortSignal.timeout(20_000) })
  if (!response.ok) throw new Error(`GitHub releases HTTP ${response.status}`)
  const release = await readJson(response)
  if (!release || typeof release !== 'object' || release.draft === true || release.prerelease === true) return undefined
  if (typeof release.tag_name !== 'string' || !/^v\d+\.\d+\.\d+$/.test(release.tag_name)) return undefined
  return release
}

async function readManifest(release, fetchImpl) {
  const asset = release?.assets?.find(item => item.name === 'compatibility.json')
  if (!asset || typeof asset.browser_download_url !== 'string') throw new Error('missing compatibility manifest')
  const url = new URL(asset.browser_download_url)
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || !url.pathname.startsWith(`${new URL(RELEASE_PREFIX).pathname}${release.tag_name}/`)) {
    throw new Error('unexpected compatibility manifest URL')
  }
  const response = await fetchImpl(url.href, { headers: { accept: 'application/json', 'user-agent': UPDATER }, signal: AbortSignal.timeout(20_000) })
  if (!response.ok) throw new Error(`compatibility manifest HTTP ${response.status}`)
  const manifest = await readJson(response)
  if (!manifest || manifest.schema !== 1 || !manifest.packages || typeof manifest.packages !== 'object') throw new Error('invalid compatibility manifest')
  return manifest
}

/** Resolve the runtime version without requiring a package-manager or build tool in the profile. */
export async function runningDshVersion() {
  try {
    const boot = await import('@deepseek-ai/dsh-app-boot')
    if (typeof boot.getDshRuntimeVersion === 'function') return boot.getDshRuntimeVersion()
  } catch { /* packaged runtime may resolve through its own loader instead */ }
  try {
    const { readFile } = await import('node:fs/promises')
    const { join } = await import('node:path')
    if (typeof process.env.DSH_INSTALL_DIR === 'string') {
      const manifest = JSON.parse(await readFile(join(process.env.DSH_INSTALL_DIR, 'package.json'), 'utf8'))
      if (typeof manifest.version === 'string') return manifest.version
    }
  } catch { /* caller reports runtime-unavailable */ }
  return undefined
}

function succeeded(result) {
  return result?.application === 'applied' || result?.application === 'restart-required'
}

function errorText(value) {
  return String(value?.diagnostic ?? value?.message ?? value ?? 'unknown error').slice(0, 800)
}

export function createUpdater(manager, options = {}) {
  let active
  let last
  let stopped = false
  const log = options.log ?? (() => {})
  async function run() {
    const runtime = options.runtime ?? await runningDshVersion()
    if (!runtime) return { status: 'runtime-unavailable' }
    const bundles = await manager.listBundles({ names: [MAIN] })
    const bundle = bundles.find(item => item.name === MAIN)
    if (!bundle?.installed) return { status: 'not-installed', runtime }
    if (!canAutoUpdate(bundle)) return { status: 'not-managed', runtime, installed: bundle.version }
    const from = bundle.version
    let release, manifest
    try {
      release = await latestRelease(options.fetch ?? fetch)
      if (!release) return { status: 'no-stable-release', runtime, installed: from }
      manifest = await readManifest(release, options.fetch ?? fetch)
    } catch (error) { return { status: 'offline', runtime, installed: from, error: errorText(error) } }
    let to = chooseRelease(manifest, runtime, from)
    // The latest manifest advertises supported builds for this DSH release.
    // If none is declared compatible, report no update rather than guessing.
    if (!to) return { status: 'up-to-date', runtime, installed: from, release: release.tag_name }
    const target = assetSpec(to)
    if (!target) return { status: 'no-asset', runtime, installed: from, target: to }
    if (stopped) return { status: 'stopped', runtime }
    const previous = bundle.source
    log('update started', MAIN, from, to)
    let removal
    try { removal = await manager.removeBundle(MAIN) } catch (error) { return { status: 'failed', step: 'remove', runtime, from, to, error: errorText(error) } }
    if (!succeeded(removal)) return { status: 'failed', step: 'remove', runtime, from, to, application: removal?.application, error: errorText(removal?.error) }
    let installed
    try {
      installed = await manager.installBundle(target, { enabled: true, saveExact: true, expected: { name: MAIN, version: to } })
    } catch (error) { installed = { application: 'failed', error: { message: errorText(error) } } }
    if (succeeded(installed)) {
      return { status: 'updated', runtime, from, to, application: installed.application }
    }
    // A failed install may have left a partial target; restore the last known good release.
    log('update failed, restoring', from, errorText(installed?.error))
    let rollback
    try {
      const remaining = await manager.listBundles({ names: [MAIN] })
      const present = remaining.find(item => item.name === MAIN && item.installed)
      if (present?.version === from) {
        // The host's own failed-install recovery already put the original build back.
        return { status: 'restored', runtime, from, to, error: errorText(installed?.error), application: present.enabled ? 'applied' : 'restored-by-host' }
      }
      if (present) await manager.removeBundle(MAIN)
      rollback = await manager.installBundle(previous, { enabled: true, saveExact: true, expected: { name: MAIN, version: from } })
    } catch (error) { rollback = { application: 'failed', error: { message: errorText(error) } } }
    if (succeeded(rollback)) return { status: 'restored', runtime, from, to, error: errorText(installed?.error), application: rollback.application }
    return { status: 'rollback-failed', runtime, from, to, error: errorText(installed?.error), restoreError: errorText(rollback?.error) }
  }
  return {
    run() {
      if (!active) active = run().catch(error => ({ status: 'failed', error: errorText(error) })).then(result => { last = result; return result }).finally(() => { active = undefined })
      return active
    },
    get last() { return last },
    stop() { stopped = true },
  }
}
