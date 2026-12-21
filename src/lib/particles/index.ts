export * from './types'
export * from './colors'
export * from './engine'
export * from './registry'
export {
  runNanoArmorCoalesce,
  runStartupCoalesce,
  type NanoArmorCoalesceHandle,
  type NanoArmorCoalesceOptions,
  type NanoCoalescePerfMetrics,
  type NanoCoalesceSolidifyState,
  type StartupCoalesceOptions,
} from './effects/lifecycle/startupCoalesce'
export { createDropGravityField } from './effects/intake/dropGravity'
export { createNotifyEmberHook, resolveNotifyColorSlot } from './effects/notify/notifyRipple'
