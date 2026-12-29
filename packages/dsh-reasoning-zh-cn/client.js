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

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const core = ctx.slots._core;
        const record = core?.records?.get(SLOT);
        const entries = ctx.slots.entriesOfSlot(SLOT);
        const originalEntry = entries
          .find(entry => (entry.module ?? entry.options?.module) === MODEL_SELECTOR);
        const Original = originalEntry?.component;
        if (!record || typeof Original !== 'function') return;

        const namespace = 'reasoning-zh';
        ctx.effect(() => ctx.locale.register(namespace, {
          zh: { default: '默认' },
          en: { default: '默认' },
        }));
        const t = ctx.locale.bind(namespace);

        function LocalizedModelSelect(props) {
          const directory = props.directory;
          const state = useSyncExternalStore(
            listener => directory.subscribe(listener),
            () => directory.getSnapshot(),
          );
          const defaultText = t('default');
          const groups = useMemo(() => state.groups.map(group => ({
            ...group,
            models: group.models.map(model => localizeModel(model, defaultText)),
          })), [state.groups, defaultText]);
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
          }, [render, defaultText]);
          return React.createElement(Original, {
            ...props,
            directory: localizedDirectory,
            t: translate,
          });
        }

        originalEntry.component = LocalizedModelSelect;
        core.markDirty(SLOT, record);
        ctx.effect(() => () => {
          if (originalEntry.component === LocalizedModelSelect) {
            originalEntry.component = Original;
          }
          core.markDirty(SLOT, record);
        });
      },
    };
  },
});
