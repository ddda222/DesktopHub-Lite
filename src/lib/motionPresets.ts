import { MOTION_TIMINGS, normalizeMotionMode, type MotionMode } from './motions'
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
const EASE_BOUNCE = 'back.out(1.65)'
const EASE_SWEEP = 'elastic.out(0.95, 0.62)'
const EASE_FOCUS = 'expo.out'
const EASE_FLICKER = 'none'

export const MOTION_PRESETS: Record<MotionMode, MotionPreset> = {
  glide: {
    mode: 'glide',
    shellExpand: { duration: MOTION_TIMINGS.glide.expandMs / 1000, ease: EASE_GLIDE },
    shellCollapse: { duration: MOTION_TIMINGS.glide.collapseMs / 1000, ease: 'power3.out' },
    shellResize: { duration: 0.2, ease: EASE_GLIDE },
    pill: { duration: 0.24, ease: EASE_GLIDE },
    switchKnob: { duration: 0.2, ease: EASE_GLIDE },
    switchPressScale: { scaleX: 1.08, scaleY: 0.94 },
    tileHover: { scale: 1.02, y: -1 },
    buttonTap: { scale: 0.96 },
    tileTap: { scale: 0.96 },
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
    bounceHeadroom: 0
  },
  bounce: {
    mode: 'bounce',
    shellExpand: { duration: MOTION_TIMINGS.bounce.expandMs / 1000, ease: EASE_BOUNCE },
    shellCollapse: { duration: MOTION_TIMINGS.bounce.collapseMs / 1000, ease: 'power3.out' },
    shellResize: { duration: 0.36, ease: EASE_BOUNCE },
    pill: { duration: 0.34, ease: EASE_BOUNCE },
    switchKnob: { duration: 0.32, ease: EASE_BOUNCE },
    switchPressScale: { scaleX: 1.18, scaleY: 0.86 },
    tileHover: { scale: 1.045, y: -2 },
    buttonTap: { scale: 0.91, scaleX: 1.04, scaleY: 0.9 },
    tileTap: { scale: 0.92, y: 1 },
    popEnter: { opacity: 1, y: 0, scale: 1 },
    popExit: { opacity: 0, y: 10, scale: 0.91 },
    popTransition: { duration: 0.32, ease: EASE_BOUNCE },
    paneTransition: { duration: 0.3, ease: EASE_BOUNCE },
    paneOffsetX: 14,
    paneOffsetY: 4,
    paneInitialScale: 0.94,
    paneScaleX: 0.96,
    paneScaleY: 0.94,
    paneBlurPx: 0,
    contentRevealTransition: { duration: 0.28, delay: 0.03, ease: EASE_BOUNCE },
    contentOffsetY: 10,
    contentScaleX: 0.95,
    contentScaleY: 0.95,
    contentBlurPx: 0,
    dismissSnap: { duration: 0.38, ease: EASE_BOUNCE },
    bounceHeadroom: 14
  },
  sweep: {
    mode: 'sweep',
    shellExpand: { duration: MOTION_TIMINGS.sweep.expandMs / 1000, ease: EASE_SWEEP },
    shellExpandHeightDelay: 0.055,
    shellCollapse: { duration: MOTION_TIMINGS.sweep.collapseMs / 1000, ease: 'power3.inOut' },
    shellResize: { duration: 0.34, ease: EASE_SWEEP },
    pill: { duration: 0.38, ease: EASE_SWEEP },
    switchKnob: { duration: 0.34, ease: EASE_SWEEP },
    switchPressScale: { scaleX: 1.24, scaleY: 0.84 },
    tileHover: { scale: 1.03, y: -1.5 },
    buttonTap: { scale: 0.94, scaleX: 1.06, scaleY: 0.92 },
    tileTap: { scale: 0.94, scaleX: 1.04, scaleY: 0.94 },
    popEnter: { opacity: 1, y: 0, scale: 1 },
    popExit: { opacity: 0, y: 8, scale: 0.94 },
    popTransition: { duration: 0.28, ease: 'power3.out' },
    paneTransition: { duration: 0.26, ease: 'power3.out' },
    paneOffsetX: 20,
    paneOffsetY: 0,
    paneInitialScale: 0.96,
    paneScaleX: 1.04,
    paneScaleY: 0.96,
    paneBlurPx: 0,
    contentRevealTransition: { duration: 0.24, delay: 0.04, ease: 'power3.out' },
    contentOffsetY: 6,
    contentScaleX: 1.02,
    contentScaleY: 0.97,
    contentBlurPx: 0,
    dismissSnap: { duration: 0.36, ease: EASE_SWEEP },
    bounceHeadroom: 8
  },
  focus: {
    mode: 'focus',
    shellExpand: { duration: MOTION_TIMINGS.focus.expandMs / 1000, ease: EASE_FOCUS },
    shellCollapse: { duration: MOTION_TIMINGS.focus.collapseMs / 1000, ease: 'power3.out' },
    shellResize: { duration: 0.24, ease: EASE_FOCUS },
    pill: { duration: 0.24, ease: EASE_FOCUS },
    switchKnob: { duration: 0.22, ease: EASE_FOCUS },
    switchPressScale: { scaleX: 1.06, scaleY: 0.95 },
    tileHover: { scale: 1.025, y: -1 },
    buttonTap: { scale: 0.94 },
    tileTap: { scale: 0.94, y: 1 },
    popEnter: { opacity: 1, y: 0, scale: 1 },
    popExit: { opacity: 0, y: 4, scale: 0.93 },
    popTransition: { duration: 0.22, ease: EASE_FOCUS },
    paneTransition: { duration: 0.24, ease: EASE_FOCUS },
    paneOffsetX: 0,
    paneOffsetY: 10,
    paneInitialScale: 0.93,
    paneScaleX: 0.93,
    paneScaleY: 0.93,
    paneBlurPx: 6,
    contentRevealTransition: { duration: 0.24, delay: 0.02, ease: EASE_FOCUS },
    contentOffsetY: 10,
    contentScaleX: 0.94,
    contentScaleY: 0.94,
    contentBlurPx: 5,
    dismissSnap: { duration: 0.24, ease: EASE_FOCUS },
    bounceHeadroom: 0
  },
  flicker: {
    mode: 'flicker',
    shellExpand: { duration: MOTION_TIMINGS.flicker.expandMs / 1000, ease: EASE_FLICKER },
    shellCollapse: { duration: MOTION_TIMINGS.flicker.collapseMs / 1000, ease: EASE_FLICKER },
    shellResize: { duration: 0.035, ease: EASE_FLICKER },
    pill: { duration: 0.04, ease: EASE_FLICKER },
    switchKnob: { duration: 0.04, ease: EASE_FLICKER },
    switchPressScale: { scaleX: 1, scaleY: 1 },
    tileHover: { scale: 1 },
    buttonTap: { scale: 0.975 },
    tileTap: { scale: 0.975 },
    popEnter: { opacity: 1, y: 0, scale: 1 },
    popExit: { opacity: 0, y: 0, scale: 1 },
    popTransition: { duration: 0.04, ease: EASE_FLICKER },
    paneTransition: { duration: 0.045, ease: EASE_FLICKER },
    paneOffsetX: 0,
    paneOffsetY: 0,
    paneInitialScale: 1,
    paneScaleX: 1,
    paneScaleY: 1,
    paneBlurPx: 0,
    contentRevealTransition: { duration: 0.04, delay: 0, ease: EASE_FLICKER },
    contentOffsetY: 0,
    contentScaleX: 1,
    contentScaleY: 1,
    contentBlurPx: 0,
    dismissSnap: { duration: 0.045, ease: EASE_FLICKER },
    bounceHeadroom: 0
  }
}

export const INSTANT_TRANSITION: GsapTransitionSpec = { duration: 0.001, ease: 'none' }

export function getMotionPreset(mode: string | MotionMode = 'glide'): MotionPreset {
  return MOTION_PRESETS[normalizeMotionMode(mode)]
}

/** 按指定动效模式 + 当前主题覆盖解析最终生效的动效预设。 */
export function resolveActiveMotionPreset(mode: string | MotionMode = 'glide'): MotionPreset {
  return applyThemeMotionPreset(
    MOTION_PRESETS[normalizeMotionMode(mode)],
    readActiveThemeMotionOverride()
  )
}
