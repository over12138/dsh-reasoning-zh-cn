import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { compareVersion, assetSpec, canAutoUpdate, chooseRelease, createUpdater, MAIN, httpsGet, runningDshVersion, outsideHmrTransaction } from '../packages/dsh-reasoning-zh-updater/update.js'

const from = '1.1.1'
const previous = assetSpec(from)
const manifest = { schema: 1, packages: { [MAIN]: {
  '1.1.1': { compatible: true, compatibleWith: ['0.4.0-rc.1', '0.3.0-rc.5'], asset: `${MAIN}-1.1.1.tgz`, sha256: createHash('sha256').update('previous').digest('hex') },
  '1.2.0': { compatible: true, compatibleWith: ['0.4.0-rc.1'], asset: `${MAIN}-1.2.0.tgz`, sha256: createHash('sha256').update('next').digest('hex') },
  '1.3.0': { compatible: true, compatibleWith: ['0.5.0-rc.1'] },
  '1.4.0': { compatible: false, compatibleWith: ['0.4.0-rc.1'] },
  '1.5.0-rc.1': { compatible: true, compatibleWith: ['0.4.0-rc.1'] },
} } }
const bundle = { name: MAIN, version: from, installed: true, enabled: true, availability: 'profile', official: false, source: previous }
const release = { tag_name: 'v1.2.0', draft: false, prerelease: false, assets: [
  { name: 'compatibility.json', browser_download_url: 'https://github.com/over12138/dsh-reasoning-zh-cn/releases/download/v1.2.0/compatibility.json' },
  { name: `${MAIN}-1.2.0.tgz`, browser_download_url: assetSpec('1.2.0') },
] }
const fakeGet = async url => ({ body: Buffer.from(JSON.stringify(String(url).includes('api.github.com') ? release : manifest)) })
const fakeFetch = fakeGet
const fakeDownload = async url => ({ body: Buffer.from(String(url).endsWith('1.2.0.tgz') ? 'next' : 'previous') })
async function withCache(callback) {
  const cacheDir = await mkdtemp(join(tmpdir(), 'dsh-reasoning-zh-test-'))
  try { return await callback(cacheDir) } finally { await rm(cacheDir, { recursive: true, force: true }) }
}

test('semver prerelease precedence and strict stable selection', () => {
  assert.equal(compareVersion('1.2.0', '1.1.0'), 1)
  assert.equal(compareVersion('1.0.0-rc.1', '1.0.0'), -1)
  assert.equal(compareVersion('1.0.0-alpha.2', '1.0.0-alpha.1'), 1)
  assert.equal(chooseRelease(manifest, '0.4.0-rc.1', from), '1.2.0')
  assert.equal(chooseRelease(manifest, '0.4.0-rc.1', '1.2.0'), undefined)
  assert.equal(chooseRelease(manifest, '0.5.0-rc.1', from), '1.3.0')
  assert.equal(chooseRelease(manifest, '0.6.0', from), undefined)
  assert.equal(chooseRelease({ packages: { [MAIN]: { '1.1.1': { compatible: true, compatibleWith: ['0.4.0-rc.1'] }, '1.2.0': { compatible: true, compatibleWith: ['0.4.0-rc.1'] }, '1.3.0': { compatible: true, compatibleWith: ['0.4.0-rc.1'], yanked: true } } } }, '0.4.0-rc.1', from), '1.3.0')
  assert.equal(chooseRelease(null, '0.4.0-rc.1', from), undefined)
  assert.equal(assetSpec('1.2.0-rc.1'), undefined)
})

test('only our GitHub release builds and incompatible-but-saved enabled state may update', () => {
  assert.equal(canAutoUpdate(bundle), true)
  assert.equal(canAutoUpdate({ ...bundle, error: { code: 'incompatible-version' } }), true)
  assert.equal(canAutoUpdate({ ...bundle, enabled: false }), false)
  assert.equal(canAutoUpdate({ ...bundle, enabled: false, error: { code: 'incompatible-version' } }), true)
  assert.equal(canAutoUpdate({ ...bundle, source: 'link:C:/work/dsh-reasoning-zh' }), false)
  assert.equal(canAutoUpdate({ ...bundle, source: 'file:C:/Users/example/.dsh/cache/dsh-reasoning-zh-cn/dsh-reasoning-zh-cn-1.1.1.tgz' }), true)
  assert.equal(canAutoUpdate({ ...bundle, source: 'file:C:/Users/example/.dsh/cache/dsh-reasoning-zh-cn/dsh-reasoning-zh-cn-updater-1.1.1.tgz' }), false)
  assert.equal(canAutoUpdate({ ...bundle, source: `${previous}?mirror=evil` }), false)
  assert.equal(canAutoUpdate({ ...bundle, name: 'some-other-plugin' }), false)
  assert.equal(canAutoUpdate({ ...bundle, error: { code: 'unsupported-platform' } }), false)
})

test('real GitHub release response shape reaches installBundle with a tarball spec', async () => {
  await withCache(async cacheDir => {
    const calls = []
    const manager = {
      listBundles: async () => [bundle],
      removeBundle: async name => { calls.push(['remove', name]); return { application: 'applied' } },
      installBundle: async (spec, options) => { calls.push(['install', spec, options]); return { application: 'applied' } },
    }
    const result = await createUpdater(manager, { runtime: '0.4.0-rc.1', get: async url => url.endsWith('.tgz') ? fakeDownload(url) : fakeGet(url), cacheDir }).run()
    assert.equal(result.status, 'updated')
    assert.deepEqual(calls, [
      ['remove', MAIN],
      ['install', join(cacheDir, `${MAIN}-1.2.0.tgz`), { enabled: true, saveExact: true, expected: { name: MAIN, version: '1.2.0' } }],
    ])
  })
})

test('incompatible saved build is replaced even though its enabled flag is false', async () => {
  let installed = false
  const manager = {
    listBundles: async () => [{ ...bundle, enabled: false, error: { code: 'incompatible-version' } }],
    removeBundle: async () => { installed = true; return { application: 'applied' } },
    installBundle: async () => { installed = false; return { application: 'applied' } },
  }
  await withCache(async cacheDir => {
    assert.equal((await createUpdater(manager, { runtime: '0.4.0-rc.1', get: async url => url.endsWith('.tgz') ? fakeDownload(url) : fakeGet(url), cacheDir }).run()).status, 'updated')
  })
  assert.equal(installed, false)
})

test('failed install attempts to restore the original release', async () => {
  await withCache(async cacheDir => {
  const specs = []
  let installed = { ...bundle }
  const manager = {
    listBundles: async () => installed ? [installed] : [],
    removeBundle: async () => { installed = undefined; return { application: 'applied' } },
    installBundle: async spec => {
      specs.push(spec)
      if (spec.endsWith('1.2.0.tgz')) {
        // Simulate a partial target left behind when the host did not roll back.
        installed = { ...bundle, version: '1.2.0', source: assetSpec('1.2.0') }
        return { application: 'failed', error: { code: 'network' } }
      }
      installed = bundle
      return { application: 'applied' }
    },
  }
  const result = await createUpdater(manager, { runtime: '0.4.0-rc.1', get: async url => url.endsWith('.tgz') ? fakeDownload(url) : fakeGet(url), cacheDir }).run()
  assert.equal(result.status, 'restored')
  assert.deepEqual(specs, [join(cacheDir, `${MAIN}-1.2.0.tgz`), join(cacheDir, `${MAIN}-1.1.1.tgz`)])
  })
})

test('host restoration is detected and no redundant second install runs', async () => {
  await withCache(async cacheDir => {
  const specs = []
  const manager = {
    listBundles: async () => [bundle],
    removeBundle: async () => ({ application: 'applied' }),
    installBundle: async spec => { specs.push(spec); return spec.endsWith('1.2.0.tgz') ? { application: 'failed', error: { code: 'network' } } : { application: 'applied' } },
  }
  assert.equal((await createUpdater(manager, { runtime: '0.4.0-rc.1', get: async url => url.endsWith('.tgz') ? fakeDownload(url) : fakeGet(url), cacheDir }).run()).status, 'restored')
  assert.deepEqual(specs, [join(cacheDir, `${MAIN}-1.2.0.tgz`)])
  })
})

test('rolls back a cached installation to the verified previous release', async () => {
  await withCache(async cacheDir => {
    const local = name => `file:${join(cacheDir, name).replaceAll('\\', '/')}`
    const specs = []
    let installed = { ...bundle, source: local(`${MAIN}-${from}.tgz`) }
    const manager = {
      listBundles: async () => installed ? [installed] : [],
      removeBundle: async () => { installed = undefined; return { application: 'applied' } },
      installBundle: async spec => {
        specs.push(spec)
        if (spec.endsWith('1.2.0.tgz')) {
          installed = { ...bundle, version: '1.2.0', source: local(`${MAIN}-1.2.0.tgz`) }
          return { application: 'failed', error: { code: 'network' } }
        }
        installed = bundle
        return { application: 'applied' }
      },
    }
    const result = await createUpdater(manager, { runtime: '0.4.0-rc.1', get: async url => url.endsWith('.tgz') ? fakeDownload(url) : fakeGet(url), cacheDir }).run()
    assert.equal(result.status, 'restored')
    assert.deepEqual(specs, [join(cacheDir, `${MAIN}-1.2.0.tgz`), join(cacheDir, `${MAIN}-${from}.tgz`)])
  })
})

test('no matching build, offline, or ineligible source never calls removeBundle', async () => {
  await withCache(async cacheDir => {
    const manager = {
      listBundles: async () => [{ ...bundle, enabled: false }],
      removeBundle: async () => assert.fail('must not modify a manually disabled plugin'),
      installBundle: async () => assert.fail('must not install'),
    }
    assert.equal((await createUpdater(manager, { runtime: '0.4.0-rc.1', get: fakeGet, cacheDir }).run()).status, 'not-managed')
    const ineligible = { ...manager, listBundles: async () => [{ ...bundle, version: '1.2.0', source: assetSpec('1.2.0') }] }
    assert.equal((await createUpdater(ineligible, { runtime: '0.4.0-rc.1', get: fakeGet, cacheDir }).run()).status, 'up-to-date')
    assert.equal((await createUpdater(ineligible, { runtime: '0.4.0-rc.1', get: async () => { throw new Error('offline') }, cacheDir }).run()).status, 'offline')
    assert.equal(JSON.parse(await readFile(join(cacheDir, 'status.json'), 'utf8')).status, 'offline')
  })
})

test('one running check is shared by simultaneous triggers', async () => {
  let count = 0
  const manager = {
    listBundles: async () => { count++; return [bundle] },
    removeBundle: async () => ({ application: 'applied' }),
    installBundle: async () => ({ application: 'applied' }),
  }
  await withCache(async cacheDir => {
    const updater = createUpdater(manager, { runtime: '0.4.0-rc.1', get: async url => url.endsWith('.tgz') ? fakeDownload(url) : fakeGet(url), cacheDir })
    const [a, b] = await Promise.all([updater.run(), updater.run()])
    assert.equal(a, b)
    assert.equal(count, 1)
  })
})

test('rejects bad checksum before removing the installed plugin', async () => {
  await withCache(async cacheDir => {
    const manager = {
      listBundles: async () => [bundle],
      removeBundle: async () => assert.fail('must not remove before checksum validation'),
      installBundle: async () => assert.fail('must not install an unverified package'),
    }
    const result = await createUpdater(manager, { runtime: '0.4.0-rc.1', cacheDir, get: async url => url.endsWith('.tgz')
      ? { body: Buffer.from('tampered') } : fakeGet(url) }).run()
    assert.equal(result.status, 'failed')
    assert.equal(result.step, 'download')
    assert.match(result.error, /sha256 mismatch/)
    assert.deepEqual((await readdir(cacheDir)).sort(), ['status.json'])
    const status = JSON.parse(await readFile(join(cacheDir, 'status.json'), 'utf8'))
    assert.equal(status.schema, 1)
    assert.equal(status.status, 'failed')
    assert.equal(status.step, 'download')
    assert.match(status.checkedAt, /^\d{4}-\d\d-\d\dT/)
  })
})

test('reuses a previously verified tarball from the cache', async () => {
  await withCache(async cacheDir => {
    const cached = join(cacheDir, `${MAIN}-1.2.0.tgz`)
    await writeFile(cached, 'next')
    let downloads = 0
    const manager = {
      listBundles: async () => [bundle],
      removeBundle: async () => ({ application: 'applied' }),
      installBundle: async spec => { assert.equal(spec, cached); return { application: 'applied' } },
    }
    const result = await createUpdater(manager, { runtime: '0.4.0-rc.1', cacheDir, get: async url => {
      if (url.endsWith('.tgz')) { downloads++; return fakeDownload(url) }
      return fakeGet(url)
    } }).run()
    assert.equal(result.status, 'updated')
    assert.equal(downloads, 0)
  })
})

test('downloads real public assets using verified TLS', { timeout: 30000 }, async () => {
  const urls = [
    ['https://api.github.com/repos/over12138/dsh-reasoning-zh-cn/releases/latest', { accept: 'application/vnd.github+json' }],
    ['https://github.com/over12138/dsh-reasoning-zh-cn/releases/download/v1.1.3/compatibility.json', { accept: 'application/octet-stream' }],
  ]
  const results = []
  for (const [url, options] of urls) {
    try { results.push(await httpsGet(url, options)) } catch (error) { results.push(error) }
  }
  assert(results.every(item => item.body instanceof Buffer), results.map(item => item.message).join('; '))
  assert.equal(JSON.parse(results[1].body).schema, 1)
})

test('updater registration is host-only and needs only pluginManager', async () => {
  const index = await readFile(new URL('../packages/dsh-reasoning-zh-updater/index.js', import.meta.url), 'utf8')
  assert.match(index, /export const inject = \['pluginManager'\]/)
  assert.doesNotMatch(index, /from ['"]@deepseek-ai\/dsh-tools|from ['"]@deepseek-ai\/dsh-client/)
  const pkg = JSON.parse(await readFile(new URL('../packages/dsh-reasoning-zh-updater/package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.dsh.client, undefined)
  assert.deepEqual(pkg.files.sort(), ['README.md', 'cordis.patch.yml', 'icon.svg', 'index.js', 'locale/*.json', 'package.json', 'update.js'].filter(x => x !== 'package.json').sort())
})

test('runtime version prefers the running host profile and falls back to its catalog', async () => {
  assert.equal(await runningDshVersion({ profile: { runtimeVersion: '0.4.0-rc.1' }, listBundles: async () => assert.fail('must not query the catalog') }), '0.4.0-rc.1')
  const manager = { profile: { runtimeVersion: 'not-a-version' }, listBundles: async ({ names }) => names.includes('@deepseek-ai/dsh-experimental-voice-input-bundle')
    ? [{ name: names[0], installTarget: { version: '0.9.8-rc.2' } }] : [] }
  assert.equal(await runningDshVersion(manager), '0.9.8-rc.2')
  assert.equal(await runningDshVersion({ listBundles: async () => [] }), undefined)
})

test('timers start outside the HMR transaction, while hosts without HMR run them directly', async () => {
  const executing = new AsyncLocalStorage()
  const seen = []
  await executing.run(true, () => new Promise(resolve => {
    outsideHmrTransaction({ get: name => name === 'hmr' ? { executing } : undefined }, () => {
      setTimeout(() => { seen.push(executing.getStore()); resolve() }, 1)
    })
  }))
  assert.deepEqual(seen, [undefined])
  let direct = false
  outsideHmrTransaction({ get: () => undefined }, () => { direct = true })
  assert.equal(direct, true)
})
