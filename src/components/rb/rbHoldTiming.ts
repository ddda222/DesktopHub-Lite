/**
 * RbHoldButton 的蓄力时序（纯函数，便于单测）。
 * 减弱动效只关掉填充动画，蓄力计时照常：按住满 holdDurationMs 才完成，短按松手不触发。
 */

export type HoldDrivePlan =
  /** 正常：rAF 动画到目标值，结束时回调 */
  | 'animate'
  /** 立即落到目标值并回调（减弱动效下的回退 / 复位） */
  | 'instant'
  /** 减弱动效下的蓄力：进度条不动、不回调，完成交给计时器 */
  | 'defer'

export function planHoldDrive(reduced: boolean, from: number, to: number): HoldDrivePlan {
  if (!reduced) return 'animate'
  return to > from ? 'defer' : 'instant'
}

/** 蓄力完成计时器时长：动画模式多留 90ms 给最后一帧，减弱动效下精确等于蓄力时长。 */
export function holdCompleteDelayMs(reduced: boolean, holdDurationMs: number): number {
  return reduced ? holdDurationMs : holdDurationMs + 90
}
