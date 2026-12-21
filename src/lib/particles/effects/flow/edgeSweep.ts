/**
 * `flow.edgeSweep` —— FlClash 节点/分流切换「钛银原位微晶掠光」兼容入口。
 *
 * 保留既有注册 ID 兼容，内部统一委托至场景 4 `receipt.inPlaceWipe`，
 * 贴合安全框单次掠过，与整体纳米微晶风格完全一致。
 */
import { receiptInPlaceWipeEffect } from './inPlaceWipe'
import type { EdgeSweepPayload, ParticleEffectDefinition } from '../../types'

export const edgeSweepEffect: ParticleEffectDefinition<'flow.edgeSweep'> = {
  id: 'flow.edgeSweep',
  category: 'flow',
  label: '沿边钛银微晶掠光',
  emit(ctx, payload: EdgeSweepPayload) {
    receiptInPlaceWipeEffect.emit(ctx, {
      kind: 'route',
      safeRect: ctx.safeRect,
      direction: payload.direction ?? 'ltr',
    })
  },
}
