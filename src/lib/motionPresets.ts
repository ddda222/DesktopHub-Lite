import { MOTION_TIMINGS, type MotionMode } from './motions'
import { applyThemeMotionPreset, readActiveThemeMotionOverride } from './themeMotion'

export interface GsapTransitionSpec {
  duration: number
  ease: string
  delay?: number
}

export interface GsapPose {
  opacity?: number
  x?: number
  y?: number
  scale?: number
  scaleX?: number
  scaleY?: number
  rotate?: number
  filter?: string
  boxShadow?: string
}

export interface MotionPreset {
  mode: MotionMode
  shellExpand: GsapTransitionSpec
  shellExpandHeightDelay?: number
  shellCollapse: GsapTransitionSpec
  shellResize: GsapTransitionSpec
  pill: GsapTransitionSpec
  switchKnob: GsapTransitionSpec
  switchPressScale: GsapPose
  tileHover: GsapPose
  buttonTap: GsapPose
  tileTap: GsapPose
  popEnter: GsapPose
  popExit: GsapPose
  popTransition: GsapTransitionSpec
  paneTransition: GsapTransitionSpec
  paneOffsetX: number
  paneOffsetY: number
  paneInitialScale: number
  paneScaleX: number
  paneScaleY: number
  paneBlurPx: number
  contentRevealTransition: GsapTransitionSpec
  contentOffsetY: number
  contentScaleX: number
  contentScaleY: number
  contentBlurPx: number
  dismissSnap: GsapTransitionSpec
  bounceHeadroom: number
}

const EASE_GLIDE = 'power3.out'

const GLIDE_PRESET: MotionPreset = {
  mode: 'glide',
  shellExpand: { duration: MOTION_TIMINGS.glide.expandMs / 1000, ease: EASE_GLIDE },
  shellCollapse: { duration: MOTION_TIMINGS.glide.collapseMs / 1000, ease: EASE_GLIDE },
  shellResize: { duration: 0.2, ease: EASE_GLIDE },
  pill: { duration: 0.24, ease: EASE_GLIDE },
  switchKnob: { duration: 0.2, ease: EASE_GLIDE },
  switchPressScale: { scaleX: 1.08, scaleY: 0.94 },
  tileHover: { scale: 1.02, y: -1 },
  buttonTap: { scale: 0.97 },
  tileTap: { scale: 0.97 },
  popEnter: { opacity: 1, y: 0, scale: 1 },
  popExit: { opacity: 0, y: 5, scale: 0.97 },
  popTransition: { duration: 0.18, ease: EASE_GLIDE },
  paneTransition: { duration: 0.18, ease: EASE_GLIDE },
  paneOffsetX: 10,
  paneOffsetY: 0,
  paneInitialScale: 0.99,
  paneScaleX: 1,
  paneScaleY: 1,
  paneBlurPx: 0,
  contentRevealTransition: { duration: 0.18, delay: 0.02, ease: EASE_GLIDE },
  contentOffsetY: 5,
  contentScaleX: 0.99,
  contentScaleY: 0.99,
  contentBlurPx: 0,
  dismissSnap: { duration: 0.22, ease: EASE_GLIDE },
  bounceHeadroom: 0,
}

export const MOTION_PRESETS: Record<MotionMode, MotionPreset> = {
  glide: GLIDE_PRESET,
}

export const INSTANT_TRANSITION: GsapTransitionSpec = { duration: 0.001, ease: 'none' }

export function getMotionPreset(_mode: string | MotionMode = 'glide'): MotionPreset {
  return GLIDE_PRESET
}

/** 按当前主题覆盖解析最终生效的丝滑流体动效预设。 */
export function resolveActiveMotionPreset(_mode: string | MotionMode = 'glide'): MotionPreset {
  return applyThemeMotionPreset(GLIDE_PRESET, readActiveThemeMotionOverride())
}
