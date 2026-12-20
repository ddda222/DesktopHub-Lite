/**
 * 方案 A 一体式系统舱宽度契约（纯函数，供布局与单测共用）。
 *
 * 收起态开启系统舱后，灵动岛总宽必须全程锁死 0px 抖动：
 * 主区采用固定基准宽（覆盖 4 项遥测 + 行内 Orca 机器人 + 变体装饰），
 * 右侧系统舱宽度随外观缩放（1px 发丝线 + 135px 舱体 @ scale=1：时间 + 中/英印章 + 通知铃铛），
 * 且锁宽永远不超过展开态内壳宽与可用宽度，任何缩放档位下收起态都不会反超展开态。
 */
export const SYSTEM_BAY_BAY_WIDTH = 135
export const SYSTEM_BAY_DIVIDER_WIDTH = 1
export const SYSTEM_BAY_WIDTH = SYSTEM_BAY_DIVIDER_WIDTH + SYSTEM_BAY_BAY_WIDTH

/** 全主题紧凑工作台（A 档）：展开基准 528px（内壳 504px，约原版 90% 紧凑比例）。 */
export const DESK_EXPANDED_BASE_WIDTH = 528
export const DESK_SYSTEM_BAY_BAY_WIDTH = 89
export const DESK_SYSTEM_BAY_WIDTH = SYSTEM_BAY_DIVIDER_WIDTH + DESK_SYSTEM_BAY_BAY_WIDTH
export const DESK_SYSTEM_BAY_MAIN_LOCK = 398

/** A 档工作台分变体收起态主区锁宽（scale=1 逻辑像素，加上 90px 系统舱后总宽 488~530px 均 <= 532px 展开内壳）。 */
export const DESK_SYSTEM_BAY_MAIN_LOCK_BY_VARIANT: Readonly<Record<string, number>> = {
  standard: DESK_SYSTEM_BAY_MAIN_LOCK,
  telemetry: 410,
  mecha: 436,
  pixel: 440,
  blueprint: 440,
  neon: 440
}

/** 各变体收起态主区（左侧灵动内容）锁定宽度（scale=1 时的逻辑像素）。 */
export const SYSTEM_BAY_MAIN_LOCK: Readonly<Record<string, number>> = {
  standard: 352,
  telemetry: 364,
  mecha: 368,
  pixel: 368,
  blueprint: 368,
  neon: 368
}

function normalizeScale(scale: number): number {
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}

function ceilEvenPx(value: number): number {
  return Math.ceil(value / 2) * 2
}

function floorEvenPx(value: number): number {
  return Math.floor(value / 2) * 2
}

function roundEvenPx(value: number): number {
  return Math.round(value / 2) * 2
}

/** 系统舱随外观缩放后的实际逻辑宽度（偶数 px，含 1px 分隔线）。 */
export function systemBayWidthFor(scale: number, desk = false): number {
  const s = normalizeScale(scale)
  return ceilEvenPx((desk ? DESK_SYSTEM_BAY_WIDTH : SYSTEM_BAY_WIDTH) * s)
}

/** 与 useIslandLayout 展开态一致的展开内壳宽度（锁宽上限）。 */
export function systemBayExpandedInner(scale: number, availableWidth = 1920, desk = false): number {
  const s = normalizeScale(scale)
  const avail = Number.isFinite(availableWidth) && availableWidth > 0 ? availableWidth : 1920
  const maxAvail = Math.max(280, Math.floor((avail - 24) / 2) * 2)
  const base = desk ? DESK_EXPANDED_BASE_WIDTH : 528
  const expandedWidth = Math.max(280, Math.min(roundEvenPx(base * s), maxAvail))
  return Math.max(0, expandedWidth - 24)
}

/**
 * 计算系统舱开启、收起态时灵动岛总宽。
 * @param variant 当前外壳变体
 * @param scale 外观缩放（appearance.scale / 100）
 * @param menuFloor 交互浮层宽度下限（右键菜单 / Orca 微卡等），保证原有浮层不裁切
 * @param availableWidth 当前屏幕可用逻辑宽度；传入时锁宽仅受可用宽度 - 24 上限约束，避免低缩放下把已开启的指标静默吞掉
 * @param desk 是否工作台紧凑主题
 * @param requiredMainWidth 已开启的遥测与徽章实际所需主区最小宽度（CSS px）
 */
export function systemBayLockedWidth(
  variant: string,
  scale: number,
  menuFloor = 0,
  availableWidth = Infinity,
  desk = false,
  requiredMainWidth = 0
): number {
  const lock = desk
    ? (DESK_SYSTEM_BAY_MAIN_LOCK_BY_VARIANT[variant] ?? DESK_SYSTEM_BAY_MAIN_LOCK)
    : (SYSTEM_BAY_MAIN_LOCK[variant] ?? SYSTEM_BAY_MAIN_LOCK.standard)
  const s = normalizeScale(scale)
  const reqMain = Number.isFinite(requiredMainWidth) && requiredMainWidth > 0 ? Math.ceil(requiredMainWidth) : 0
  const base = Math.max(Math.round(lock * s), reqMain) + systemBayWidthFor(s, desk)
  const floor = Number.isFinite(menuFloor) && menuFloor > 0 ? menuFloor : 0
  const desired = ceilEvenPx(Math.max(base, floor))
  if (!Number.isFinite(availableWidth)) return desired
  const maxByScreen = floorEvenPx(Math.max(0, availableWidth - 24))
  if (maxByScreen < 40) return desired
  return Math.max(2, Math.min(desired, maxByScreen))
}
