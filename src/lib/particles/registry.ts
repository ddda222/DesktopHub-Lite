/**
 * 微粒动效分类注册表与轻量事件总线。
 *
 * 后续新增任意动效（如番茄钟结束、下载完成、截图入舱），只需：
 * 1. 在 `effects/<category>/` 下实现 `ParticleEffectDefinition`；
 * 2. 在此处 `ISLAND_EFFECT_REGISTRY` 中注册；
 * 3. 在业务处调用 `triggerIslandParticle(id, payload)` 即可。
 */
import { copySuctionEffect } from './effects/intake/copySuction'
import { dropGravityEffect } from './effects/intake/dropGravity'
import { notifyRippleEffect } from './effects/notify/notifyRipple'
import { codeFocusEffect } from './effects/notify/codeFocus'
import { volumeTrailEffect } from './effects/flow/volumeTrail'
import { edgeSweepEffect } from './effects/flow/edgeSweep'
import type {
  ParticleEffectDefinition,
  ParticleEffectId,
  ParticleEffectPayloadMap,
  ParticleEmitContext,
} from './types'

export type IslandParticleEffectId = Exclude<ParticleEffectId, 'lifecycle.startupCoalesce'>

type RegistryMap = {
  [K in IslandParticleEffectId]: ParticleEffectDefinition<K>
}

export const ISLAND_EFFECT_REGISTRY: RegistryMap = {
  'intake.copySuction': copySuctionEffect,
  'intake.dropGravity': dropGravityEffect,
  'notify.notifyRipple': notifyRippleEffect,
  'notify.codeFocus': codeFocusEffect,
  'flow.volumeTrail': volumeTrailEffect,
  'flow.edgeSweep': edgeSweepEffect,
}

export interface IslandParticleDispatchEvent<K extends IslandParticleEffectId = IslandParticleEffectId> {
  id: K
  payload: ParticleEffectPayloadMap[K]
}

type DispatchListener = (event: IslandParticleDispatchEvent) => void

const listeners = new Set<DispatchListener>()

/** 在灵动岛主画布上触发已注册的微粒动效。 */
export function triggerIslandParticle<K extends IslandParticleEffectId>(
  id: K,
  payload: ParticleEffectPayloadMap[K]
): void {
  const event: IslandParticleDispatchEvent = { id, payload }
  for (const listener of listeners) {
    listener(event)
  }
}

/** 供 `IslandParticleLayer` 订阅全局派发的微粒特效事件。 */
export function subscribeIslandParticles(listener: DispatchListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 按 ID 在给定绘制上下文中执行对应注册特效。 */
export function emitRegisteredParticle<K extends IslandParticleEffectId>(
  ctx: ParticleEmitContext,
  id: K,
  payload: ParticleEffectPayloadMap[K]
): void {
  const def = ISLAND_EFFECT_REGISTRY[id] as ParticleEffectDefinition<K> | undefined
  if (!def) return
  def.emit(ctx, payload)
}
