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

/** 主题级动效覆盖表：未列出的主题即「无覆盖」。 */
export const THEME_MOTION_OVERRIDES: Partial<Record<ThemeMode, ThemeMotionOverride>> = {
  // [theme:letterpress] begin
  // 活字铅印：展开 320ms「压印」曲线（瞬间落位、无回弹），收起 200ms power3.in（先慢后快，像揭纸），
  // 零回弹；开关按住只下沉不横向拉伸；磁吸高阻尼几乎不晃（design 1.6）。
  letterpress: {
    preset: {
      shellExpand: { duration: 0.32, ease: 'power4.out' },
      shellCollapse: { duration: 0.2, ease: 'power3.in' },
      shellResize: { duration: 0.2, ease: 'power3.out' },
      pill: { duration: 0.18, ease: 'power2.out' },
      switchKnob: { duration: 0.16, ease: 'power2.out' },
      switchPressScale: { scaleX: 1, scaleY: 0.9 },
      tileHover: { scale: 1, y: 1 },
      buttonTap: { scaleX: 1, scaleY: 0.94 },
      tileTap: { scale: 0.97 },
      popEnter: { opacity: 1, y: 0, scale: 1 },
      popExit: { opacity: 0, y: 4, scale: 0.99 },
      popTransition: { duration: 0.16, ease: 'power2.out' },
      paneTransition: { duration: 0.18, ease: 'power3.out' },
      paneOffsetX: 0,
      paneOffsetY: 6,
      paneInitialScale: 0.99,
      paneScaleX: 1,
      paneScaleY: 0.99,
      paneBlurPx: 0,
      contentRevealTransition: { duration: 0.18, delay: 0.02, ease: 'power3.out' },
      contentOffsetY: 4,
      contentScaleX: 1,
      contentScaleY: 0.99,
      contentBlurPx: 0,
      dismissSnap: { duration: 0.2, ease: 'power3.out' },
      bounceHeadroom: 0
    },
    threeStageSpring: {
      expand: { duration: 0.32, ease: 'power4.out', overshoot: false },
      collapse: { duration: 0.2, ease: 'power3.in', overshoot: false },
      pulse: { duration: 0.24, ease: 'power3.out', overshoot: false },
      'direct-jump': { duration: 0.24, ease: 'power3.out', overshoot: false }
    },
    physics: { damping: 42, omega: 5.2 }
  },
  // [theme:letterpress] end
  // [theme:clay] begin
  clay: {
    preset: {
      shellExpand: { duration: 0.46, ease: 'elastic.out(1, 0.55)' },
      shellExpandHeightDelay: 0.06,
      shellCollapse: { duration: 0.26, ease: 'power2.inOut' },
      bounceHeadroom: 6,
      switchKnob: { duration: 0.26, ease: 'elastic.out(1, 0.5)' },
      switchPressScale: { scaleX: 1.1, scaleY: 0.88 }
    },
    threeStageSpring: {
      expand: { duration: 0.46, ease: 'elastic.out(1, 0.55)', overshoot: true },
      pulse: { duration: 0.3, ease: 'back.out(1.3)' },
      'direct-jump': { duration: 0.3, ease: 'back.out(1.2)' },
      collapse: { duration: 0.26, ease: 'power2.inOut' }
    },
    physics: { damping: 16, omega: 5.6 }
  },
  // [theme:clay] end
  // [theme:cassette] begin
  // 磁带随身听（设计文档 3.6）：展开先 140ms 宽度弹开（back.out(2.2)）再 240ms 高度垂落（power3.out），间隔 40ms；
  // 收起 220ms power2.in 零回弹；磁吸 damping 24 / omega 7.4；三段式弹簧按 3.6 节取值。
  cassette: {
    preset: {
      shellExpand: { duration: 0.38, ease: 'back.out(2.2)' },
      shellExpandHeightDelay: 0.04,
      shellCollapse: { duration: 0.22, ease: 'power2.in' },
      switchPressScale: { scaleX: 0.94, scaleY: 0.94 },
      switchKnob: { duration: 0.2, ease: 'back.out(1.6)' },
      bounceHeadroom: 4
    },
    threeStageSpring: {
      expand: { duration: 0.38, ease: 'back.out(1.4)', overshoot: true },
      pulse: { duration: 0.26, ease: 'back.out(1.2)', overshoot: true },
      'direct-jump': { duration: 0.26, ease: 'back.out(1.15)', overshoot: true },
      collapse: { duration: 0.22, ease: 'power2.in', overshoot: false }
    },
    physics: { damping: 24, omega: 7.4 }
  },
  // [theme:cassette] end
  // [theme:bamboo] begin
  // 竹简（设计文档 4.6）：展开 300ms power2.inOut（像展开简册，无过冲）；收起 240ms power3.out 零回弹；
  // 磁吸最「稳」的一套（damping 36 / omega 4.6）；三段式 expand / pulse / direct-jump / collapse 全部无过冲。
  bamboo: {
    preset: {
      shellExpand: { duration: 0.3, ease: 'power2.inOut' },
      shellCollapse: { duration: 0.24, ease: 'power3.out' },
      shellResize: { duration: 0.24, ease: 'power2.inOut' },
      pill: { duration: 0.18, ease: 'power2.inOut' },
      switchKnob: { duration: 0.2, ease: 'power2.inOut' },
      switchPressScale: { scaleX: 1.04, scaleY: 0.94 },
      paneTransition: { duration: 0.18, ease: 'power2.inOut' },
      dismissSnap: { duration: 0.24, ease: 'power2.out' },
      bounceHeadroom: 0
    },
    threeStageSpring: {
      expand: { duration: 0.3, ease: 'power2.inOut', overshoot: false },
      pulse: { duration: 0.24, ease: 'power2.out', overshoot: false },
      'direct-jump': { duration: 0.24, ease: 'power2.inOut', overshoot: false },
      collapse: { duration: 0.24, ease: 'power3.out', overshoot: false }
    },
    physics: { damping: 36, omega: 4.6 }
  },
  // [theme:bamboo] end
  // [theme:racing] begin
  // 疾速赛车：展开瞬间冲出（宽 180ms expo.out / 高 220ms power4.out，高延后 30ms），收起急刹零回弹；
  // 磁吸高刚度（damping 34 / omega 9）；三段式全部 expo.out / 急刹 power3.in。
  racing: {
    preset: {
      shellExpand: { duration: 0.18, ease: 'expo.out' },
      shellExpandHeightDelay: 0.03,
      shellCollapse: { duration: 0.16, ease: 'power3.in' },
      switchKnob: { duration: 0.07, ease: 'power4.out' },
      switchPressScale: { scaleX: 1.16, scaleY: 0.86 },
      bounceHeadroom: 0
    },
    threeStageSpring: {
      expand: { duration: 0.2, ease: 'expo.out', overshoot: false },
      pulse: { duration: 0.18, ease: 'expo.out', overshoot: false },
      'direct-jump': { duration: 0.18, ease: 'expo.out', overshoot: false },
      collapse: { duration: 0.16, ease: 'power3.in', overshoot: false }
    },
    physics: { damping: 34, omega: 9 }
  }
  // [theme:racing] end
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

/** 把主题覆盖合并到 motionMode 预设上（浅合并，主题字段优先；mode 恒为用户所选 motionMode）。 */
export function applyThemeMotionPreset(base: MotionPreset, override?: ThemeMotionOverride): MotionPreset {
  return override?.preset ? { ...base, ...override.preset } : base
}

/** 取某阶段的主题弹簧覆盖（无覆盖返回 undefined，调用方沿用 motionMode 结果）。 */
export function readThemeThreeStageSpring(
  stage: 'expand' | 'collapse' | 'pulse' | 'direct-jump',
  override?: ThemeMotionOverride
): ThemeThreeStageSpringOverride | undefined {
  return override?.threeStageSpring?.[stage]
}
