import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { compareVersion, assetSpec, canAutoUpdate, chooseRelease, createUpdater, MAIN } from '../packages/dsh-reasoning-zh-updater/update.js'

const from = '1.1.0'
const previous = assetSpec(from)
const manifest = { schema: 1, packages: { [MAIN]: {
  '1.1.0': { compatible: true, compatibleWith: ['0.4.0-rc.1'] },
  '1.2.0': { compatible: true, compatibleWith: ['0.4.0-rc.1'] },
  '1.3.0': { compatible: true, compatibleWith: ['0.5.0-rc.1'] },
  '1.4.0': { compatible: false, compatibleWith: ['0.4.0-rc.1'] },
  '1.5.0-rc.1': { compatible: true, compatibleWith: ['0.4.0-rc.1'] },
} } }
const bundle = { name: MAIN, version: from, installed: true, enabled: true, availability: 'profile', official: false, source: previous }
const release = { tag_name: 'v1.2.0', draft: false, prerelease: false, assets: [
  { name: 'compatibility.json', browser_download_url: 'https://github.com/over12138/dsh-reasoning-zh-cn/releases/download/v1.2.0/compatibility.json' },
  { name: `${MAIN}-1.2.0.tgz`, browser_download_url: assetSpec('1.2.0') },
] }
const json = value => ({ ok: true, status: 200, text: async () => JSON.stringify(value) })
const fakeFetch = async url => json(String(url).includes('api.github.com') ? release : manifest)

test('semver prerelease precedence and strict stable selection', () => {
  assert.equal(compareVersion('1.2.0', '1.1.0'), 1)
  assert.equal(compareVersion('1.0.0-rc.1', '1.0.0'), -1)
  assert.equal(compareVersion('1.0.0-alpha.2', '1.0.0-alpha.1'), 1)
  assert.equal(chooseRelease(manifest, '0.4.0-rc.1', from), '1.2.0')
  assert.equal(chooseRelease(manifest, '0.4.0-rc.1', '1.2.0'), undefined)
  assert.equal(chooseRelease(manifest, '0.5.0-rc.1', from), '1.3.0')
  assert.equal(chooseRelease(manifest, '0.6.0', from), undefined)
  assert.equal(chooseRelease({ packages: { [MAIN]: { '1.2.0': { compatible: true, compatibleWith: ['0.4.0-rc.1'] }, '1.3.0': { compatible: true, compatibleWith: ['0.4.0-rc.1'], yanked: true } } } }, '0.4.0-rc.1', from), '1.3.0')
  assert.equal(chooseRelease(null, '0.4.0-rc.1', from), undefined)
  assert.equal(assetSpec('1.2.0-rc.1'), undefined)
})

test('only our GitHub release builds and incompatible-but-saved enabled state may update', () => {
  assert.equal(canAutoUpdate(bundle), true)
  assert.equal(canAutoUpdate({ ...bundle, error: { code: 'incompatible-version' } }), true)
  assert.equal(canAutoUpdate({ ...bundle, enabled: false }), false)
  assert.equal(canAutoUpdate({ ...bundle, enabled: false, error: { code: 'incompatible-version' } }), true)
  assert.equal(canAutoUpdate({ ...bundle, source: 'link:C:/work/dsh-reasoning-zh' }), false)
  assert.equal(canAutoUpdate({ ...bundle, source: `${previous}?mirror=evil` }), false)
  assert.equal(canAutoUpdate({ ...bundle, name: 'some-other-plugin' }), false)
  assert.equal(canAutoUpdate({ ...bundle, error: { code: 'unsupported-platform' } }), false)
})

test('real GitHub release response shape reaches installBundle with a tarball spec', async () => {
  const calls = []
  const manager = {
    listBundles: async () => [bundle],
    removeBundle: async name => { calls.push(['remove', name]); return { application: 'applied' } },
    installBundle: async (spec, options) => { calls.push(['install', spec, options]); return { application: 'applied' } },
  }
  const result = await createUpdater(manager, { runtime: '0.4.0-rc.1', fetch: fakeFetch }).run()
  assert.equal(result.status, 'updated')
  assert.deepEqual(calls, [
    ['remove', MAIN],
    ['install', assetSpec('1.2.0'), { enabled: true, saveExact: true, expected: { name: MAIN, version: '1.2.0' } }],
  ])
})

test('incompatible saved build is replaced even though its enabled flag is false', async () => {
  let installed = false
  const manager = {
    listBundles: async () => [{ ...bundle, enabled: false, error: { code: 'incompatible-version' } }],
    removeBundle: async () => { installed = true; return { application: 'applied' } },
    installBundle: async () => { installed = false; return { application: 'applied' } },
  }
  assert.equal((await createUpdater(manager, { runtime: '0.4.0-rc.1', fetch: fakeFetch }).run()).status, 'updated')
  assert.equal(installed, false)
})

test('failed install attempts to restore the original release', async () => {
  const specs = []
  let installed = { ...bundle }
  const manager = {
    listBundles: async () => installed ? [installed] : [],
    removeBundle: async () => { installed = undefined; return { application: 'applied' } },
    installBundle: async spec => {
      specs.push(spec)
      if (spec === assetSpec('1.2.0')) {
        // Simulate a partial target left behind when the host did not roll back.
        installed = { ...bundle, version: '1.2.0', source: assetSpec('1.2.0') }
        return { application: 'failed', error: { code: 'network' } }
      }
      installed = bundle
      return { application: 'applied' }
    },
  }
  const result = await createUpdater(manager, { runtime: '0.4.0-rc.1', fetch: fakeFetch }).run()
  assert.equal(result.status, 'restored')
  assert.deepEqual(specs, [assetSpec('1.2.0'), previous])
})

test('host restoration is detected and no redundant second install runs', async () => {
  const specs = []
  const manager = {
    listBundles: async () => [bundle],
    removeBundle: async () => ({ application: 'applied' }),
    installBundle: async spec => { specs.push(spec); return { application: 'failed', error: { code: 'network' } } },
  }
  assert.equal((await createUpdater(manager, { runtime: '0.4.0-rc.1', fetch: fakeFetch }).run()).status, 'restored')
  assert.deepEqual(specs, [assetSpec('1.2.0')])
})

test('no matching build, offline, or ineligible source never calls removeBundle', async () => {
  const manager = {
    listBundles: async () => [{ ...bundle, enabled: false }],
    removeBundle: async () => assert.fail('must not modify a manually disabled plugin'),
    installBundle: async () => assert.fail('must not install'),
  }
  assert.equal((await createUpdater(manager, { runtime: '0.4.0-rc.1', fetch: fakeFetch }).run()).status, 'not-managed')
  const ineligible = { ...manager, listBundles: async () => [{ ...bundle, version: '1.2.0', source: assetSpec('1.2.0') }] }
  assert.equal((await createUpdater(ineligible, { runtime: '0.4.0-rc.1', fetch: fakeFetch }).run()).status, 'up-to-date')
  assert.equal((await createUpdater(ineligible, { runtime: '0.4.0-rc.1', fetch: async () => ({ ok: false, status: 503 }) }).run()).status, 'offline')
})

test('one running check is shared by simultaneous triggers', async () => {
  let count = 0
  const manager = {
    listBundles: async () => { count++; return [bundle] },
    removeBundle: async () => ({ application: 'applied' }),
    installBundle: async () => ({ application: 'applied' }),
  }
  const updater = createUpdater(manager, { runtime: '0.4.0-rc.1', fetch: fakeFetch })
  const [a, b] = await Promise.all([updater.run(), updater.run()])
  assert.equal(a, b)
  assert.equal(count, 1)
})

test('updater registration is host-only and needs only pluginManager', async () => {
  const index = await readFile(new URL('../packages/dsh-reasoning-zh-updater/index.js', import.meta.url), 'utf8')
  assert.match(index, /export const inject = \['pluginManager'\]/)
  assert.doesNotMatch(index, /from ['"]@deepseek-ai\/dsh-tools|from ['"]@deepseek-ai\/dsh-client/)
  const pkg = JSON.parse(await readFile(new URL('../packages/dsh-reasoning-zh-updater/package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.dsh.client, undefined)
  assert.deepEqual(pkg.files.sort(), ['README.md', 'cordis.patch.yml', 'icon.svg', 'index.js', 'locale/*.json', 'package.json', 'update.js'].filter(x => x !== 'package.json').sort())
})
