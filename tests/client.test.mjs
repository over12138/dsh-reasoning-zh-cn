import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const source = await readFile(new URL('../packages/dsh-reasoning-zh-cn/client.js', import.meta.url), 'utf8')
const SLOT = 'conversation.input.model'
const NATIVE = '@deepseek-ai/dsh-client-ui-model-selection'

// The browser's React module is supplied by DSH. These hooks are enough to
// execute the wrapper's real localization logic without a browser.
const react = {
  useSyncExternalStore: (subscribe, getSnapshot) => getSnapshot(),
  useMemo: factory => factory(),
  useCallback: callback => callback,
  createElement: (type, props) => ({ type, props }),
}

function loadClient() {
  let definition
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
  }, { filename: 'dsh-reasoning-zh-cn/client.js' })
  assert.equal(definition.id, 'dsh-reasoning-zh-cn')
  return definition.factory(name => {
    assert.equal(name, 'react')
    return react
  })
}

function directoryFixture() {
  const snapshot = {
    groups: [{
      id: 'deepseek',
      name: 'DeepSeek',
      models: [{
        id: 'model-a',
        name: 'Model A',
        reasoning: {
          defaultEffort: 'high',
          efforts: [
            { id: 'low', name: 'low' },
            { id: 'high', name: 'high' },
            { id: 'max', name: 'max' },
            { id: 'custom', name: 'custom label' },
          ],
        },
      }],
    }],
    current: { provider: 'deepseek', model: 'model-a', reasoningEffort: 'high' },
    retainedEffort: 'high',
    pending: null,
    failures: [],
  }
  let unsubscribed = 0
  return {
    snapshot,
    directory: {
      getSnapshot: () => snapshot,
      subscribe: () => () => { unsubscribed++ },
    },
    unsubscribed: () => unsubscribed,
  }
}

function renderWrapped(entry, original, fixture) {
  assert.notEqual(entry.component, original)
  assert.equal(typeof entry.component, 'function')
  const select = () => Promise.resolve(undefined)
  const load = () => {}
  const tree = entry.component({
    directory: fixture.directory,
    load,
    locked: false,
    t: key => key === 'effort.providerDefault' ? 'Default' : `native:${key}`,
    select,
  })
  assert.equal(tree.type, original)
  assert.equal(tree.props.locked, false)
  assert.equal(tree.props.load, load)
  assert.equal(tree.props.select, select)
  return tree.props
}

/**
 * Minimal DSH slot lifecycle model. A declaration wakes inject() callbacks;
 * entry writes and removals notify subscribers in a microtask, as DSH's core
 * does. Both orders are exercised: native declaration with its entry, and
 * declaration followed by registration.
 */
function createHarness(legacy = false) {
  const record = {
    spec: undefined,
    entries: [],
    version: 0,
    listeners: new Set(),
  }
  const records = new Map([[SLOT, record]])
  const declarationWaiters = new Set()
  const disposers = []
  let declared = false
  let notificationPending = false

  const effect = callback => {
    const cleanup = callback()
    if (typeof cleanup === 'function') disposers.push(cleanup)
    return () => cleanup?.()
  }
  const core = {
    records,
    markDirty(key, target) {
      target.version++
      if (notificationPending) return
      notificationPending = true
      queueMicrotask(() => {
        notificationPending = false
        for (const listener of [...target.listeners]) listener()
      })
    },
    isLive(entry) {
      return record.entries.includes(entry)
    },
  }
  const slots = {
    _core: core,
    entriesOfSlot(key) {
      return declared && key === SLOT ? [...record.entries] : []
    },
  }
  if (!legacy) {
    slots.subscribe = (key, listener) => {
      record.listeners.add(listener)
      return () => record.listeners.delete(listener)
    }
    slots.inject = (key, callback) => effect(() => {
      let active
      let stopped = false
      const reconcile = () => {
        if (stopped) return
        if (declared && key === SLOT && active === undefined) {
          active = callback()
        } else if (!declared && active !== undefined) {
          const dispose = active
          active = undefined
          dispose?.()
        }
      }
      declarationWaiters.add(reconcile)
      try { reconcile() } catch (error) {
        declarationWaiters.delete(reconcile)
        throw error
      }
      return () => {
        stopped = true
        declarationWaiters.delete(reconcile)
        const dispose = active
        active = undefined
        dispose?.()
      }
    })
  }

  const dictionaries = new Map()
  const ctx = {
    slots,
    locale: {
      register(namespace, dictionariesByLocale) { dictionaries.set(namespace, dictionariesByLocale); return () => dictionaries.delete(namespace) },
      bind(namespace) { return key => dictionaries.get(namespace)?.zh?.[key] ?? key },
    },
    effect,
  }
  const client = loadClient()
  const apply = () => { client.apply(ctx) }
  const declare = () => {
    declared = true
    record.spec = { kind: 'single', scope: 'session' }
    for (const reconcile of [...declarationWaiters]) reconcile()
  }
  const addNative = (component, { withDeclaration = false } = {}) => {
    const entry = { module: NATIVE, component, options: {} }
    record.entries.push(entry)
    core.markDirty(SLOT, record)
    if (withDeclaration) declare()
    return entry
  }
  const removeNative = entry => {
    record.entries = record.entries.filter(item => item !== entry)
    core.markDirty(SLOT, record)
  }
  const dispose = () => {
    for (const cleanup of disposers.reverse()) cleanup()
    disposers.length = 0
  }
  const replaceNative = (entry, component) => {
    entry.component = component
    core.markDirty(SLOT, record)
  }
  const flush = () => new Promise(resolve => queueMicrotask(resolve))
  return { ctx, record, apply, declare, addNative, removeNative, replaceNative, dispose, dictionaries, flush }
}

function nativeComponent() {
  function Original() {}
  return Original
}

test('cold start waits for a native declaration and wraps its selector when it registers', async () => {
  const h = createHarness()
  h.apply() // Our client module can run before the built-in model selector.
  assert.equal(h.record.entries.length, 0)
  const Original = nativeComponent()
  const entry = h.addNative(Original, { withDeclaration: true })
  await h.flush()
  const fixture = directoryFixture()
  const props = renderWrapped(entry, Original, fixture)
  const presented = props.directory.getSnapshot()
  assert.deepEqual(presented.groups[0].models[0].reasoning.efforts.map(level => [level.id, level.name]), [
    ['low', '低'], ['high', '高'], ['max', '最高'], ['custom', 'custom label'],
  ])
  assert.equal(presented.retainedEffort, '高')
  assert.equal(props.t('effort.providerDefault'), '默认')
  assert.equal(props.t('menu.effort'), 'native:menu.effort')
  // Only display data changes; the original catalog and write paths stay intact.
  assert.equal(fixture.snapshot.groups[0].models[0].reasoning.efforts[1].name, 'high')
  assert.equal(fixture.snapshot.retainedEffort, 'high')
  assert.equal(fixture.unsubscribed(), 0)

  h.dispose()
  assert.equal(entry.component, Original)
  assert.equal(h.dictionaries.size, 0)
  assert.equal(h.record.listeners.size, 0)
})

test('slot declaration before plugin load and native registration after plugin load both work', async () => {
  const h = createHarness()
  h.apply()
  h.declare() // The parent already declared the slot, but native has not registered yet.
  assert.equal(h.record.entries.length, 0)
  const Original = nativeComponent()
  const entry = h.addNative(Original)
  await h.flush()
  assert.notEqual(entry.component, Original)
  renderWrapped(entry, Original, directoryFixture())
  h.dispose()
  assert.equal(entry.component, Original)

  const h2 = createHarness()
  const First = nativeComponent()
  const registered = h2.addNative(First, { withDeclaration: true })
  h2.apply()
  await h2.flush()
  assert.notEqual(registered.component, First)
  renderWrapped(registered, First, directoryFixture())
  h2.dispose()
  assert.equal(registered.component, First)
})

test('native selector reload is re-wrapped without stacking wrappers, and disposal restores only its own layer', async () => {
  const h = createHarness()
  const firstOriginal = nativeComponent()
  const first = h.addNative(firstOriginal, { withDeclaration: true })
  h.apply()
  await h.flush()
  const firstWrapper = first.component
  h.removeNative(first)
  await h.flush()
  assert.equal(first.component, firstOriginal)
  const secondOriginal = nativeComponent()
  const second = h.addNative(secondOriginal)
  await h.flush()
  assert.notEqual(second.component, secondOriginal)
  assert.notEqual(second.component, firstWrapper)
  const fixture = directoryFixture()
  renderWrapped(second, secondOriginal, fixture)
  h.dispose()
  assert.equal(second.component, secondOriginal)
  assert.equal(h.record.listeners.size, 0)
})

test('replacing the native component on the same entry re-wraps once and restores the replacement', async () => {
  const h = createHarness()
  const firstOriginal = nativeComponent()
  const entry = h.addNative(firstOriginal, { withDeclaration: true })
  h.apply()
  await h.flush()
  const firstWrapper = entry.component
  assert.notEqual(firstWrapper, firstOriginal)
  const replacement = nativeComponent()
  h.replaceNative(entry, replacement) // Updates the same entry in place and announces the change.
  await h.flush()
  const secondWrapper = entry.component
  assert.notEqual(secondWrapper, replacement)
  assert.notEqual(secondWrapper, firstWrapper)
  renderWrapped(entry, replacement, directoryFixture())
  h.dispose()
  assert.equal(entry.component, replacement)
  assert.equal(h.record.listeners.size, 0)
})

test('older hosts without reactive slot APIs keep the one-shot fallback and restore on unload', async () => {
  const h = createHarness(true)
  const Original = nativeComponent()
  const entry = h.addNative(Original, { withDeclaration: true })
  h.apply()
  await h.flush()
  renderWrapped(entry, Original, directoryFixture())
  h.dispose()
  assert.equal(entry.component, Original)

  const absent = createHarness(true)
  assert.doesNotThrow(() => absent.apply())
  assert.equal(absent.record.entries.length, 0)
  absent.dispose()
})
