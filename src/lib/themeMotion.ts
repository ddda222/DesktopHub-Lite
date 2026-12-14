/**
 * 第十二轮：主题级动效覆盖表。
 *
 * 设计文档第 7 节拍板：动效按主题覆盖，不扩展 `MotionMode`（设置页「动态节奏」保持 5 项）。
 * 读取顺序固定为「先按 motionMode 查，再按当前主题覆盖」：
 *   1. `motionPresets.ts` 的 `activeMotionPreset`
 *   2. `motionEnvelope.ts` 的 `resolveThreeStageSpring`
 *   3. `motion/physics.ts` 的 `MOTION_PROFILES`
 *
 * 第 0 步只放空表骨架：5 套新主题此刻没有任何覆盖，外观与 standard 完全一致。
 * 第 1 步各主题 worker 只在自己标记块内填写参数（数值取设计文档各主题 x.6 节），不要动类型与读取点。
 */
import { ref } from 'vue'
import type { ThemeMode } from './themes'
import type { MotionMode } from './motions'
import type { MotionPreset } from './motionPresets'

/** 三段差异化弹簧的单阶段覆盖（缺省字段沿用 motionMode 算出的结果）。 */
export type ThemeThreeStageSpringOverride = Partial<{
  duration: number
  ease: string
  overshoot: boolean
}>

/** 磁吸弹簧 / 3D 微倾物理参数覆盖。 */
export interface ThemePhysicsProfileOverride {
  damping: number
  omega: number
}

/** 单个主题的全部动效覆盖；所有字段均可缺省，缺省即沿用用户所选 motionMode 的结果。 */
export interface ThemeMotionOverride {
  /** 合并进 `activeMotionPreset` 的预设补丁（展开 / 收起 / 开关 / 切页等曲线）。 */
  preset?: Partial<Omit<MotionPreset, 'mode'>>
  /** `resolveThreeStageSpring` 各阶段的弹簧覆盖。 */
  threeStageSpring?: Partial<Record<'expand' | 'collapse' | 'pulse' | 'direct-jump', ThemeThreeStageSpringOverride>>
  /** `MOTION_PROFILES` 的磁吸物理覆盖。 */
  physics?: ThemePhysicsProfileOverride
}

/** 深浅色「舒服底座」克制动效覆盖：展开/直跳/收起干脆无过冲，磁贴仅亮面微浮 + 轻按压。 */
const CRISP_STANDARD_MOTION: ThemeMotionOverride = {
  preset: {
    tileHover: { scale: 1, y: -0.5 },
    buttonTap: { scale: 0.98 },
    tileTap: { scale: 0.98 }
  },
  threeStageSpring: {
    expand: { duration: 0.22, ease: 'power3.out', overshoot: false },
    collapse: { duration: 0.17, ease: 'power3.out', overshoot: false },
    'direct-jump': { duration: 0.19, ease: 'power3.out', overshoot: false }
  }
}

/** 流晶玻璃克制流体动效覆盖：平滑起落、无过冲晃动，与 WebGL2 透镜阻尼弹簧一致。 */
const CRYSTAL_MOTION: ThemeMotionOverride = {
  preset: {
    tileHover: { scale: 1.01, y: -1 },
    buttonTap: { scale: 0.975 },
    tileTap: { scale: 0.975 }
  },
  threeStageSpring: {
    expand: { duration: 0.24, ease: 'power3.out', overshoot: false },
    collapse: { duration: 0.18, ease: 'power3.out', overshoot: false },
    'direct-jump': { duration: 0.2, ease: 'power3.out', overshoot: false }
  }
}

/** 墨融（ink）克制水墨流动动效覆盖：平滑无过冲，与边缘液态消融脉冲和谐呼应。 */
const INK_MOTION: ThemeMotionOverride = {
  preset: {
    tileHover: { scale: 1.008, y: -0.8 },
    buttonTap: { scale: 0.978 },
    tileTap: { scale: 0.978 }
  },
  threeStageSpring: {
    expand: { duration: 0.24, ease: 'power3.out', overshoot: false },
    collapse: { duration: 0.18, ease: 'power3.out', overshoot: false },
    'direct-jump': { duration: 0.2, ease: 'power3.out', overshoot: false }
  }
}

/** 主题级动效覆盖表：未列出的主题即「无覆盖」。 */
export const THEME_MOTION_OVERRIDES: Partial<Record<ThemeMode, ThemeMotionOverride>> = {
  dark: CRISP_STANDARD_MOTION,
  light: CRISP_STANDARD_MOTION,
  crystal: CRYSTAL_MOTION,
  ink: INK_MOTION
}

/**
 * 当前生效主题 id 的响应式来源（第十二轮接线修复）。
 *
 * `data-theme` 只是 DOM 属性，主题切换不经过任何 Vue 响应式源，所以原先只在 motionMode 变化时重算的
 * `activeMotionPreset` / `motionPreset` 在切主题后不会更新。store 的 `applyTheme()` 末尾写入本 ref，
 * 依赖它的 computed 即可随主题切换重算。这里不 import `@/store`（会与 motionPresets 形成循环依赖）。
 */
export const activeThemeMode = ref<string>('')

/**
 * 读取当前生效主题的覆盖条目。
 * 优先读响应式 `activeThemeMode`（store 的 applyTheme 已解析 system / 旧值）；
 * 未写入时（SSR / 单测 / 脚本离线加载）退回根元素 `data-theme`，再失败即「无覆盖」。
 */
export function readActiveThemeMotionOverride(): ThemeMotionOverride | undefined {
  const theme =
    activeThemeMode.value ||
    (typeof document === 'undefined' ? undefined : document.documentElement?.dataset?.theme)
  return theme ? THEME_MOTION_OVERRIDES[theme as ThemeMode] : undefined
}

/**
 * 把主题覆盖合并到 motionMode 预设上。
 * 仅在默认节奏（glide）下套用主题的克制基准覆盖；用户主动切换到弹簧/粘液/聚拢/瞬切时，
 * 必须完整保留所选动效节奏的按钮按压、悬停抬升与弹跳特征，绝不让主题覆写压死动效切换。
 */
export function applyThemeMotionPreset(base: MotionPreset, override?: ThemeMotionOverride): MotionPreset {
  if (!override?.preset || base.mode !== 'glide') return base
  return { ...base, ...override.preset }
}

/** 取某阶段的主题弹簧覆盖（无覆盖返回 undefined，调用方沿用 motionMode 结果）。 */
export function readThemeThreeStageSpring(
  stage: 'expand' | 'collapse' | 'pulse' | 'direct-jump',
  override?: ThemeMotionOverride
): ThemeThreeStageSpringOverride | undefined {
  return override?.threeStageSpring?.[stage]
}
