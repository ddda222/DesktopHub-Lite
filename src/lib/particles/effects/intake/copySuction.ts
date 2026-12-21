/**
 * `intake.copySuction` —— 复制回执「原位微晶刷写」兼容入口。
 *
 * 保留既有注册 ID 兼容，内部统一委托至场景 4 `receipt.inPlaceWipe`，
 * 彻底杜绝科技蓝整束染色，遵循中性钛银微晶体系。
 */
import { receiptInPlaceWipeEffect } from '../flow/inPlaceWipe'
import type { CopySuctionPayload, ParticleEffectDefinition } from '../../types'

export const copySuctionEffect: ParticleEffectDefinition<'intake.copySuction'> = {
  id: 'intake.copySuction',
  category: 'intake',
  label: '复制底缘微晶刷写',
  emit(ctx, payload: CopySuctionPayload) {
    receiptInPlaceWipeEffect.emit(ctx, {
      kind: 'copy',
      preview: payload.preview,
      safeRect: ctx.safeRect,
      direction: 'ltr',
    })
  },
}
