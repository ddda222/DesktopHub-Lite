/**
 * 方案 A 一体式系统舱宽度契约（纯函数，供布局与单测共用）。
 *
 * 收起态开启系统舱后，灵动岛总宽必须全程锁死 0px 抖动：
 * 主区采用固定基准宽（覆盖 4 项遥测 + 行内 Orca 机器人 + 变体装饰），
 * 右侧系统舱固定宽（1px 发丝线 + 135px 舱体：时间 + 中/英印章 + 通知铃铛）。
 */
export const SYSTEM_BAY_BAY_WIDTH = 135
export const SYSTEM_BAY_DIVIDER_WIDTH = 1
export const SYSTEM_BAY_WIDTH = SYSTEM_BAY_DIVIDER_WIDTH + SYSTEM_BAY_BAY_WIDTH

/** 各变体收起态主区（左侧灵动内容）锁定宽度（scale=1 时的逻辑像素）。 */
export const SYSTEM_BAY_MAIN_LOCK: Readonly<Record<string, number>> = {
  standard: 352,
  telemetry: 364,
  mecha: 368,
  pixel: 368,
  blueprint: 368,
  neon: 368
}

function ceilEvenPx(value: number): number {
  return Math.ceil(value / 2) * 2
}

/**
 * 计算系统舱开启、收起态时灵动岛总宽。
 * @param variant 当前外壳变体
 * @param scale 外观缩放（appearance.scale / 100）
 * @param menuFloor 交互浮层宽度下限（右键菜单 / Orca 微卡等），保证原有浮层不裁切
 */
export function systemBayLockedWidth(variant: string, scale: number, menuFloor = 0): number {
  const lock = SYSTEM_BAY_MAIN_LOCK[variant] ?? SYSTEM_BAY_MAIN_LOCK.standard
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1
  const base = Math.round(lock * s) + SYSTEM_BAY_WIDTH
  const floor = Number.isFinite(menuFloor) && menuFloor > 0 ? menuFloor : 0
  return ceilEvenPx(Math.max(base, floor))
}
