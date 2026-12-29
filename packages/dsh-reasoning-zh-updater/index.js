import { createUpdater, MAIN, outsideHmrTransaction } from './update.js'

/** Only this bundle's companion plugin; no UI, no dependency installation, no other plugins. */
export const inject = ['pluginManager']
export const name = 'dsh-reasoning-zh-cn-updater'

export function apply(ctx, config = {}) {
  if (config.enabled === false) return
  const updater = createUpdater(ctx.pluginManager, {
    log: (...args) => ctx.logger?.info?.(args.join(' ')),
  })
  let timer
  let running = false
  const tick = () => {
    if (running) return
    if (!ctx.pluginManager) return
    running = true
    updater.run().then(result => {
      if (result.status === 'offline' || result.status === 'failed' || result.status === 'rollback-failed' || result.status === 'restored') {
        ctx.logger?.warn?.(`${name}: ${JSON.stringify(result)}`)
      }
    }).catch(error => {
      ctx.logger?.warn?.(`${name}: ${String(error?.message ?? error)}`)
    }).finally(() => { running = false })
  }
  // A fresh start checks once. Never block startup; an offline check simply skips.
  const delay = Number.isFinite(config.delayMs) && config.delayMs >= 0 ? Math.min(config.delayMs, 120_000) : 15_000
  // Never run Plugin Manager inside HMR's startup transaction. Timers inherit
  // it, so start them outside; otherwise the manager rejects remove/install.
  outsideHmrTransaction(ctx, () => {
    timer = setTimeout(tick, delay)
    timer.unref?.()
  })
  if (config.intervalMs !== false && config.intervalMs !== undefined) {
    const interval = Number.isFinite(config.intervalMs) && config.intervalMs >= 60_000 ? Math.min(config.intervalMs, 86_400_000) : 3_600_000
    let periodic
    outsideHmrTransaction(ctx, () => {
      periodic = setInterval(tick, interval)
      periodic.unref?.()
    })
    ctx.effect(() => () => clearInterval(periodic), `${name}: periodic check`)
  }
  ctx.effect(() => () => {
    clearTimeout(timer)
    updater.stop()
  }, `${name}: startup check`)
}

export { MAIN }
