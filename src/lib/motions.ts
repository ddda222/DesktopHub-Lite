/** 动态效果清单的唯一来源：仅保留 glide（丝滑流体）。 */
export const MOTION_MODES = ['glide'] as const

export type MotionMode = (typeof MOTION_MODES)[number]

export const MOTION_LABELS: Record<MotionMode, string> = {
  glide: '丝滑流体',
}

export const MOTION_DESCRIPTIONS: Record<MotionMode, string> = {
  glide: '默认流体手感：强缓出顺滑开合，轻度开关拉伸与平滑分段滑块，兼顾细腻与效率。',
}

export const MOTION_TIMINGS: Record<MotionMode, { expandMs: number; collapseMs: number }> = {
  glide: { expandMs: 240, collapseMs: 180 },
}

export const LEGACY_MOTION_MAP: Record<string, MotionMode> = {
  bounce: 'glide',
  sweep: 'glide',
  focus: 'glide',
  flicker: 'glide',
  unroll: 'glide',
  step: 'glide',
}

export function isMotionMode(value: string): value is MotionMode {
  return value === 'glide'
}

/** 历史多动效配置与备份统一平滑映射至 glide。 */
export function normalizeMotionMode(_value: string): MotionMode {
  return 'glide'
}
