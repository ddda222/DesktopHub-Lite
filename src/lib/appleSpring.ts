/**
 * Apple WWDC 2023 阻尼弹簧模型与对数橡皮筋物理工具（支持随时中断并继承当前速度）。
 *
 * 设计要点：
 * - `(duration, bounce) -> (stiffness, damping)` 直观标定物理手感，杜绝生硬关键帧；
 * - 所有推进函数对 `dt` 做安全钳位，避免后台标签页恢复瞬间数值爆炸；
 * - 完整支持 `reduced`（减弱动效）模式瞬间贴合目标值，零多余帧循环。
 */

export interface AppleSpring {
  /** 当前位置 */
  x: number
  /** 当前速度（单位/秒） */
  v: number
  /** 目标位置 */
  target: number
  /** 弹簧刚度 stiffness */
  k: number
  /** 阻尼系数 damping */
  d: number
}

/** 弹簧步进单帧最大时间跨度（秒），防止切屏回来出现单步过冲发散。 */
const MAX_DT_SECONDS = 0.036

/** 根据 Apple (duration, bounce) 标定创建阻尼弹簧实例。 */
export function createAppleSpring(initial: number, duration = 0.44, bounce = 0.18): AppleSpring {
  const safeDuration = Number.isFinite(duration) && duration > 0.04 ? duration : 0.44
  const safeBounce = Number.isFinite(bounce) ? Math.max(-0.5, Math.min(0.85, bounce)) : 0.18
  const omega = (2 * Math.PI) / safeDuration
  const stiffness = omega * omega
  const zeta = Math.max(0.15, 1 - safeBounce)
  const damping = 2 * zeta * omega
  const start = Number.isFinite(initial) ? initial : 0
  return {
    x: start,
    v: 0,
    target: start,
    k: stiffness,
    d: damping
  }
}

/** 在不丢失当前位置与速度的前提下动态调整弹簧刚度与阻尼（用于展开/收起/按压切换）。 */
export function retuneAppleSpring(spring: AppleSpring, duration = 0.44, bounce = 0.18): void {
  const safeDuration = Number.isFinite(duration) && duration > 0.04 ? duration : 0.44
  const safeBounce = Number.isFinite(bounce) ? Math.max(-0.5, Math.min(0.85, bounce)) : 0.18
  const omega = (2 * Math.PI) / safeDuration
  const zeta = Math.max(0.15, 1 - safeBounce)
  spring.k = omega * omega
  spring.d = 2 * zeta * omega
}

/** 更新弹簧目标值；`immediate=true`（如减弱动效态）时立刻贴合目标并清零速度。 */
export function setAppleSpringTarget(spring: AppleSpring, target: number, immediate = false): void {
  const safeTarget = Number.isFinite(target) ? target : spring.target
  spring.target = safeTarget
  if (immediate) {
    spring.x = safeTarget
    spring.v = 0
  }
}

/** 为弹簧叠加瞬时速度冲量（用于动量守恒挤出后坐力、吞咽回弹或甩手速度继承）。 */
export function impulseAppleSpring(spring: AppleSpring, deltaVelocity: number, reduced = false): void {
  if (reduced || !Number.isFinite(deltaVelocity)) return
  spring.v += deltaVelocity
}

/**
 * 推进弹簧一步。
 * @returns `true` 表示仍在运动（需继续 rAF）；`false` 表示已稳定静止在目标值。
 */
export function stepAppleSpring(
  spring: AppleSpring,
  dtSeconds: number,
  options?: { reduced?: boolean; positionEpsilon?: number; velocityEpsilon?: number }
): boolean {
  if (options?.reduced) {
    spring.x = spring.target
    spring.v = 0
    return false
  }
  const posEps = options?.positionEpsilon ?? 0.025
  const velEps = options?.velocityEpsilon ?? 0.015
  if (Math.abs(spring.v) < velEps && Math.abs(spring.x - spring.target) < posEps) {
    spring.x = spring.target
    spring.v = 0
    return false
  }
  const dt = Number.isFinite(dtSeconds) && dtSeconds > 0
    ? Math.min(MAX_DT_SECONDS, dtSeconds)
    : 1 / 60
  // 半隐式欧拉积分（Symplectic Euler），在 60fps~120fps 下能量守恒且数值稳定
  const accel = -spring.k * (spring.x - spring.target) - spring.d * spring.v
  spring.v += accel * dt
  spring.x += spring.v * dt

  if (Math.abs(spring.v) < velEps && Math.abs(spring.x - spring.target) < posEps) {
    spring.x = spring.target
    spring.v = 0
    return false
  }
  return true
}

/** 判断弹簧是否处于静止收敛态。 */
export function isAppleSpringSettled(
  spring: AppleSpring,
  positionEpsilon = 0.025,
  velocityEpsilon = 0.015
): boolean {
  return Math.abs(spring.v) < velocityEpsilon && Math.abs(spring.x - spring.target) < positionEpsilon
}

/**
 * Apple 原生对数橡皮筋函数（rubberBand）：
 * 拖拽超出 0% / 100% 或展开/收起极限边界时提供真实渐增阻力，永不突破 `dimension` 上限。
 */
export function rubberBand(overshoot: number, dimension: number, coefficient = 0.55): number {
  if (!Number.isFinite(overshoot) || overshoot === 0) return 0
  const dim = Number.isFinite(dimension) && dimension > 0 ? dimension : 1
  const coeff = Number.isFinite(coefficient) && coefficient > 0 ? coefficient : 0.55
  const sign = overshoot < 0 ? -1 : 1
  const absX = Math.abs(overshoot)
  return sign * (1 - 1 / ((absX * coeff) / dim + 1)) * dim
}

/**
 * 指针释放速度投影（Velocity Projection）：
 * 根据当前位移与松手瞬间速度预测自然滑行落点，用于 1:1 拖拽展开/收起落位判定。
 */
export function projectVelocity(
  displacement: number,
  velocityPxPerSec: number,
  projectionSeconds = 0.14
): number {
  const disp = Number.isFinite(displacement) ? displacement : 0
  const vel = Number.isFinite(velocityPxPerSec) ? velocityPxPerSec : 0
  const sec = Number.isFinite(projectionSeconds) && projectionSeconds >= 0 ? projectionSeconds : 0.14
  return disp + vel * sec
}
