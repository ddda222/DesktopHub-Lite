/**
 * 纳米微晶微粒动效分类注册表与轻量事件总线。
 *
 * 完整覆盖六大统一场景与旧 ID 兼容：
 * - 场景 1：`shell.morph`（展开/收起纳米延展与退甲）
 * - 场景 2：`nav.tabSweep`（顶栏 9 分类微晶扫掠重组）
 * - 场景 3：`intake.dropGravity`（文件拖放纳米捕获舱与坍缩封口）
 * - 场景 4：`receipt.inPlaceWipe` + 兼容 `intake.copySuction` / `notify.codeFocus` / `flow.volumeTrail` / `flow.edgeSweep`
 * - 场景 5：`notify.edgeLock` + 兼容 `notify.notifyRipple`
 * - 场景 6：`agent.orbitStream`（智能体后台轨道充能流与完成封光）
 */
import { shellMorphEffect } from './effects/lifecycle/shellMorph'
import { navTabSweepEffect } from './effects/nav/tabSweep'
import { receiptInPlaceWipeEffect } from './effects/flow/inPlaceWipe'
import { agentOrbitStreamEffect } from './effects/flow/agentOrbit'
import { copySuctionEffect } from './effects/intake/copySuction'
import { dropGravityEffect } from './effects/intake/dropGravity'
import { notifyEdgeLockEffect, notifyRippleEffect } from './effects/notify/notifyRipple'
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
  'shell.morph': shellMorphEffect,
  'nav.tabSweep': navTabSweepEffect,
  'receipt.inPlaceWipe': receiptInPlaceWipeEffect,
  'notify.edgeLock': notifyEdgeLockEffect,
  'agent.orbitStream': agentOrbitStreamEffect,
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
