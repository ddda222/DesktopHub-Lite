/**
 * `notify.codeFocus` —— 验证码直拷「银白六角锁框与原位刷写」兼容入口。
 *
 * 保留既有注册 ID 兼容，内部统一委托至场景 4 `receipt.inPlaceWipe`：
 * - `arrive`：右侧验证码按钮收束银白微型六角锁框；
 * - `copy`：点击复制瞬间向内微缩咬合并闪出暖珍珠白焊点（彻底移除科技蓝）。
 */
import { receiptInPlaceWipeEffect } from '../flow/inPlaceWipe'
import type { CodeFocusPayload, ParticleEffectDefinition } from '../../types'

export const codeFocusEffect: ParticleEffectDefinition<'notify.codeFocus'> = {
  id: 'notify.codeFocus',
  category: 'notify',
  label: '验证码微晶锁框聚焦',
  emit(ctx, payload: CodeFocusPayload) {
    receiptInPlaceWipeEffect.emit(ctx, {
      kind: payload.phase === 'copy' ? 'code-copy' : 'code-arrive',
      safeRect: ctx.safeRect,
      focusX: payload.focusX,
      focusY: payload.focusY,
      direction: 'ltr',
    })
  },
}
