window.__ModuleLoader__.load({
  id: 'dsh-reasoning-zh-cn',
  factory(require) {
    const React = require('react');
    const { useSyncExternalStore, useMemo, useCallback } = React;
    const SLOT = 'conversation.input.model';
    const MODEL_SELECTOR = '@deepseek-ai/dsh-client-ui-model-selection';

    // Catalog IDs are protocol values. Translate display names only.
    const labels = Object.freeze({
      none: '无',
      off: '关闭',
      minimal: '最低',
      low: '低',
      medium: '中',
      high: '高',
      xhigh: '超高',
      'extra high': '超高',
      'extra-high': '超高',
      max: '最高',
      'extra low': '最低',
      'extra-low': '最低',
    });

    function label(value, defaultText) {
      if (typeof value !== 'string') return value;
      const key = value.trim().toLowerCase();
      if (key === 'default') return defaultText;
      return Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : value;
    }

    function localizeModel(model, defaultText) {
      const reasoning = model.reasoning;
      if (!reasoning?.efforts?.length) return model;
      let changed = false;
      const efforts = reasoning.efforts.map(level => {
        const name = label(level.name, defaultText);
        if (name === level.name) return level;
        changed = true;
        return { ...level, name };
      });
      return changed ? { ...model, reasoning: { ...reasoning, efforts } } : model;
    }

    function makeWrapper(Original, defaultText) {
      function LocalizedModelSelect(props) {
        const directory = props.directory;
        const state = useSyncExternalStore(
          listener => directory.subscribe(listener),
          () => directory.getSnapshot(),
        );
        const groups = useMemo(() => state.groups.map(group => ({
          ...group,
          models: group.models.map(model => localizeModel(model, defaultText)),
        })), [state.groups]);
        const retainedEffort = typeof state.retainedEffort === 'string'
          ? label(state.retainedEffort, defaultText)
          : state.retainedEffort;
        const localizedState = useMemo(
          () => ({ ...state, groups, retainedEffort }),
          [state, groups, retainedEffort],
        );
        // The original selector reads and subscribes to its injected directory.
        // Keep every write path untouched; only present translated display state.
        const localizedDirectory = useMemo(() => ({
          subscribe: listener => directory.subscribe(listener),
          getSnapshot: () => localizedState,
        }), [directory, localizedState]);
        const render = props.t;
        const translate = useCallback((key, params) => {
          if (key === 'effort.providerDefault') return defaultText;
          return render(key, params);
        }, [render]);
        return React.createElement(Original, {
          ...props,
          directory: localizedDirectory,
          t: translate,
        });
      }
      return LocalizedModelSelect;
    }

    function install(ctx, defaultText) {
      const slots = ctx.slots;
      const core = slots?._core;
      if (!slots || !core || typeof slots.entriesOfSlot !== 'function') return;

      const invalidate = () => {
        const record = core.records?.get(SLOT);
        if (record && typeof core.markDirty === 'function') core.markDirty(SLOT, record);
      };
      const isNative = entry => typeof entry?.component === 'function'
        && (entry.module ?? entry.options?.module) === MODEL_SELECTOR;

      // `slots.inject` runs synchronously when the slot is already declared and
      // otherwise waits for the declaration, following the caller's lifetime.
      // The subscription handles the native entry arriving after the declaration.
      function watch() {
        let wrappedEntry;
        let original;
        let wrapper;

        const detach = () => {
          const entry = wrappedEntry;
          const previousOriginal = original;
          const previousWrapper = wrapper;
          wrappedEntry = original = wrapper = undefined;
          if (!entry) return;
          if (entry.component === previousWrapper) entry.component = previousOriginal;
          if (core.isLive?.(entry) !== false) invalidate();
        };
        const sync = () => {
          const native = slots.entriesOfSlot(SLOT).find(isNative) ?? null;
          if (wrappedEntry && (wrappedEntry !== native || native?.component !== wrapper)) detach();
          if (!native) return;
          if (wrappedEntry === native && native.component === wrapper) return;
          original = native.component;
          wrapper = makeWrapper(original, defaultText);
          wrappedEntry = native;
          native.component = wrapper;
          invalidate();
        };

        const unsubscribe = typeof slots.subscribe === 'function' ? slots.subscribe(SLOT, sync) : undefined;
        sync();
        return () => {
          unsubscribe?.();
          detach();
        };
      }

      if (typeof slots.inject === 'function' && typeof slots.subscribe === 'function') {
        slots.inject(SLOT, watch);
        return;
      }

      // Older DSH releases without the reactive slot lifecycle: retain the
      // previous one-shot binding so that manual enable continues to work.
      const record = core.records?.get(SLOT);
      const native = record && slots.entriesOfSlot(SLOT).find(isNative);
      if (!native) return;
      const original = native.component;
      const wrapper = makeWrapper(original, defaultText);
      native.component = wrapper;
      invalidate();
      ctx.effect(() => () => {
        if (native.component === wrapper) native.component = original;
        invalidate();
      });
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const namespace = 'reasoning-zh';
        ctx.effect(() => ctx.locale.register(namespace, {
          zh: { default: '默认' },
          en: { default: '默认' },
        }));
        const t = ctx.locale.bind(namespace);
        install(ctx, t('default'));
      },
    };
  },
});
