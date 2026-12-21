/**
 * 收起态统一锁宽度量（纯函数，无 DOM / 宿主耦合，供布局与单测共用）。
 *
 * 移除了旧版一体式系统舱与按内容动态伸缩分支后，收起态在任意内容状态
 * （空闲、4 项满载硬件遥测、天气 + 时钟、邮件验证码直拷、普通邮件/微信提醒图标、
 * 音量/复制回执、任务信号）下一律锁定同一固定宽度，切换任何状态宽度差 0px，
 * 且严格 <= 展开态内壳宽 `capsuleExpandedInner(scale, availableWidth)`。
 */

/** 灵动岛外壳形态（决定左右耳翼弧形安全内边距）。 */
export type CapsuleShellShape = 'floating' | 'notch' | 'split'

/** 全主题紧凑工作台展开基准宽（100% 缩放下外框 528px，内壳 504px）。 */
export const DESK_EXPANDED_BASE_WIDTH = 528

/** 收起态 100% 缩放下统一锁宽基准（调至 484px，兼顾天气/时间/遥测/分流/外设且严格 <= expandedInner 504px）。 */
export const CAPSULE_LOCK_BASE_WIDTH = 484

/** 三段式收起态左/中/右分区之间的最小安全间距（CSS px）。 */
export const CAPSULE_ZONE_GAP = 8

/** floating 形态左右水平安全内边距（.capsule-bar 12*2 + .capsule 4*2）。 */
export const CAPSULE_FLOATING_HORIZONTAL_INSET = 32

/** notch / split 形态在耳翼内缩之外的左右水平安全内边距（.capsule-bar 14*2 + .capsule 4*2）。 */
export const CAPSULE_NOTCH_HORIZONTAL_INSET = 36

/** 各变体收起态基准锁宽（scale=1 逻辑像素）。 */
export const CAPSULE_LOCK_BY_VARIANT: Readonly<Record<string, number>> = {
  standard: CAPSULE_LOCK_BASE_WIDTH,
  telemetry: 488,
  mecha: 488,
  pixel: 488,
  blueprint: 488,
  neon: 488
}

/** 计算扣除壳体左右耳翼与安全内边距后的收起态可用净宽（CSS px）。 */
export function computeCapsuleSafeContentWidth(
  capsuleWidth: number,
  shape: CapsuleShellShape = 'floating'
): number {
  if (!Number.isFinite(capsuleWidth) || capsuleWidth <= 0) return 0
  const inset =
    shape === 'floating' ? CAPSULE_FLOATING_HORIZONTAL_INSET : CAPSULE_NOTCH_HORIZONTAL_INSET
  return Math.max(0, Math.floor(capsuleWidth - inset))
}

function normalizeScale(scale: number): number {
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}

function floorEvenPx(value: number): number {
  return Math.floor(value / 2) * 2
}

function roundEvenPx(value: number): number {
  return Math.round(value / 2) * 2
}

/** 与 useIslandLayout 展开态一致的展开内壳宽度（锁宽硬上限）。 */
export function capsuleExpandedInner(scale: number, availableWidth = 1920): number {
  const s = normalizeScale(scale)
  const avail = Number.isFinite(availableWidth) && availableWidth > 0 ? availableWidth : 1920
  const maxAvail = Math.max(280, Math.floor((avail - 24) / 2) * 2)
  const expandedWidth = Math.max(280, Math.min(roundEvenPx(DESK_EXPANDED_BASE_WIDTH * s), maxAvail))
  return Math.max(0, expandedWidth - 24)
}

/**
 * 计算收起态固定锁宽：
 * - 仅取决于 `variant`、`scale`、`menuFloor` 与 `availableWidth`，不接收任何内容/遥测/脉冲/验证码长度参数；
 * - 保证偶数像素对齐且严格不超过展开内壳宽度 `capsuleExpandedInner`。
 */
export function capsuleLockedWidth(
  variant: string,
  scale: number,
  menuFloor = 0,
  availableWidth = Infinity
): number {
  const s = normalizeScale(scale)
  const lockBase = CAPSULE_LOCK_BY_VARIANT[variant] ?? CAPSULE_LOCK_BASE_WIDTH
  const floor = Number.isFinite(menuFloor) && menuFloor > 0 ? menuFloor : 0
  const desired = roundEvenPx(Math.max(lockBase * s, floor))
  const upper = floorEvenPx(capsuleExpandedInner(s, availableWidth))
  if (upper < 40) return desired
  return Math.max(2, Math.min(desired, upper))
}
