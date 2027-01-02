import { useEffect, useRef, type RefObject } from 'react'
import gsap from 'gsap'
import { CustomEase } from 'gsap/CustomEase'
import { CustomWiggle } from 'gsap/CustomWiggle'
import { DrawSVGPlugin } from 'gsap/DrawSVGPlugin'
import { Flip } from 'gsap/Flip'
import { MorphSVGPlugin } from 'gsap/MorphSVGPlugin'
import { ScrambleTextPlugin } from 'gsap/ScrambleTextPlugin'
import type { GsapPose, GsapTransitionSpec } from './motionPresets'

let registered = false

/** 全局注册 GSAP 核心与当前项目实际使用的官方插件。 */
export function ensureGsapRegistered(): typeof gsap {
  if (!registered) {
    gsap.registerPlugin(
      CustomEase,
      CustomWiggle,
      DrawSVGPlugin,
      Flip,
      MorphSVGPlugin,
      ScrambleTextPlugin
    )
    CustomWiggle.create('hubWiggleReject', { wiggles: 6, type: 'anticipate' })
    CustomWiggle.create('hubWiggleJitter', { wiggles: 5, type: 'easeOut' })
    gsap.ticker.lagSmoothing(120, 16)
    registered = true
  }
  return gsap
}

ensureGsapRegistered()

export {
  gsap,
  CustomEase,
  CustomWiggle,
  DrawSVGPlugin,
  Flip,
  MorphSVGPlugin,
  ScrambleTextPlugin
}

import {
  createAppleSpring,
  impulseAppleSpring,
  retuneAppleSpring,
  stepAppleSpring
} from './appleSpring'

function isReducedMotionDom(): boolean {
  if (typeof document === 'undefined') return false
  if (document.documentElement.dataset.reducedMotion === '1') return true
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

/** 绑定元素按压反馈的物理弹簧辅助函数（支持快速连点打断并继承速度），返回清理函数。 */
export function attachGsapPress(el: HTMLElement, pose?: GsapPose): () => void {
  let pressed = false
  let rafId = 0
  let lastTs = 0
  let disposed = false
  const hasAxisScale = pose?.scaleX !== undefined || pose?.scaleY !== undefined
  const targetDownX = hasAxisScale ? (pose?.scaleX ?? 1) : (pose?.scale ?? 0.955)
  const targetDownY = hasAxisScale ? (pose?.scaleY ?? 1) : (pose?.scale ?? 0.955)
  const targetDownShiftY = pose?.y ?? 0

  const spScaleX = createAppleSpring(1, 0.24, 0.18)
  const spScaleY = createAppleSpring(1, 0.24, 0.18)
  const spY = createAppleSpring(0, 0.24, 0.14)

  const applyTransform = () => {
    const sx = spScaleX.x
    const sy = spScaleY.x
    const ty = spY.x
    if (
      !pressed &&
      Math.abs(sx - 1) < 0.0008 &&
      Math.abs(sy - 1) < 0.0008 &&
      Math.abs(ty) < 0.02
    ) {
      el.style.transform = ''
      return
    }
    el.style.transform =
      Math.abs(ty) >= 0.02
        ? `translate3d(0, ${ty.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`
        : `scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`
  }

  const tick = (now: number) => {
    rafId = 0
    if (disposed) return
    const dt = lastTs > 0 ? Math.min(0.032, Math.max(0.001, (now - lastTs) / 1000)) : 1 / 60
    lastTs = now
    const m1 = stepAppleSpring(spScaleX, dt, { positionEpsilon: 0.0008, velocityEpsilon: 0.002 })
    const m2 = stepAppleSpring(spScaleY, dt, { positionEpsilon: 0.0008, velocityEpsilon: 0.002 })
    const m3 = stepAppleSpring(spY, dt, { positionEpsilon: 0.02, velocityEpsilon: 0.04 })
    applyTransform()
    if (m1 || m2 || m3) {
      rafId = window.requestAnimationFrame(tick)
    } else {
      lastTs = 0
    }
  }

  const startLoop = () => {
    if (disposed || rafId || typeof window === 'undefined') return
    lastTs = performance.now()
    rafId = window.requestAnimationFrame(tick)
  }

  const down = (ev: PointerEvent) => {
    if (ev.button !== 0 || isReducedMotionDom() || (el as HTMLButtonElement).disabled) return
    pressed = true
    retuneAppleSpring(spScaleX, 0.19, 0.05)
    retuneAppleSpring(spScaleY, 0.19, 0.05)
    retuneAppleSpring(spY, 0.19, 0.05)
    spScaleX.target = targetDownX
    spScaleY.target = targetDownY
    spY.target = targetDownShiftY
    startLoop()
  }

  const up = (withImpulse: boolean) => {
    if (!pressed) return
    pressed = false
    retuneAppleSpring(spScaleX, 0.28, 0.2)
    retuneAppleSpring(spScaleY, 0.28, 0.2)
    retuneAppleSpring(spY, 0.28, 0.16)
    spScaleX.target = 1
    spScaleY.target = 1
    spY.target = 0
    if (withImpulse && !isReducedMotionDom()) {
      impulseAppleSpring(spScaleX, 0.34)
      impulseAppleSpring(spScaleY, 0.34)
    }
    startLoop()
  }

  const onPointerUp = () => up(true)
  const onPointerCancel = () => up(false)

  el.addEventListener('pointerdown', down)
  el.addEventListener('pointerup', onPointerUp)
  el.addEventListener('pointercancel', onPointerCancel)
  el.addEventListener('pointerleave', onPointerCancel)
  return () => {
    disposed = true
    el.removeEventListener('pointerdown', down)
    el.removeEventListener('pointerup', onPointerUp)
    el.removeEventListener('pointercancel', onPointerCancel)
    el.removeEventListener('pointerleave', onPointerCancel)
    if (rafId) cancelAnimationFrame(rafId)
    el.style.transform = ''
  }
}

function isRefObject<T>(val: unknown): val is RefObject<T | null> {
  return typeof val === 'object' && val !== null && 'current' in val
}

/** React Hook：为元素附加按压微交互（支持传入外部 ref 或自动创建并返回 ref）。 */
export function useGsapPress<T extends HTMLElement = HTMLElement>(pose?: GsapPose): RefObject<T | null>
export function useGsapPress(ref: RefObject<HTMLElement | null>, pose?: GsapPose): void
export function useGsapPress<T extends HTMLElement = HTMLElement>(
  refOrPose?: RefObject<HTMLElement | null> | GsapPose,
  maybePose?: GsapPose
): RefObject<T | null> | void {
  const internalRef = useRef<T | null>(null)
  const hasExternalRef = isRefObject<HTMLElement>(refOrPose)
  const targetRef = hasExternalRef ? refOrPose : internalRef
  const pose = hasExternalRef ? maybePose : (refOrPose as GsapPose | undefined)

  useEffect(() => {
    const el = targetRef.current
    if (!el) return
    return attachGsapPress(el, pose)
  }, [targetRef, pose?.scale, pose?.scaleX, pose?.scaleY, pose?.y])

  if (!hasExternalRef) return internalRef
}

/** 绑定元素悬停微浮的物理弹簧辅助函数（快速掠过平滑回弹），返回清理函数。 */
export function attachGsapHover(el: HTMLElement, pose?: GsapPose): () => void {
  let rafId = 0
  let lastTs = 0
  let disposed = false
  const hoverScale = pose?.scale ?? 1.018
  const hoverY = pose?.y ?? -1

  const spScale = createAppleSpring(1, 0.26, 0.18)
  const spY = createAppleSpring(0, 0.26, 0.16)

  const tick = (now: number) => {
    rafId = 0
    if (disposed) return
    const dt = lastTs > 0 ? Math.min(0.032, Math.max(0.001, (now - lastTs) / 1000)) : 1 / 60
    lastTs = now
    const m1 = stepAppleSpring(spScale, dt, { positionEpsilon: 0.0008, velocityEpsilon: 0.002 })
    const m2 = stepAppleSpring(spY, dt, { positionEpsilon: 0.02, velocityEpsilon: 0.04 })
    if (!m1 && !m2 && Math.abs(spScale.x - 1) < 0.0008 && Math.abs(spY.x) < 0.02) {
      el.style.transform = ''
      lastTs = 0
      return
    }
    el.style.transform = `translate3d(0, ${spY.x.toFixed(2)}px, 0) scale(${spScale.x.toFixed(4)})`
    if (m1 || m2) {
      rafId = window.requestAnimationFrame(tick)
    } else {
      lastTs = 0
    }
  }

  const startLoop = () => {
    if (disposed || rafId || typeof window === 'undefined') return
    lastTs = performance.now()
    rafId = window.requestAnimationFrame(tick)
  }

  const enter = () => {
    if (isReducedMotionDom() || (el as HTMLButtonElement).disabled) return
    spScale.target = hoverScale
    spY.target = hoverY
    startLoop()
  }
  const leave = () => {
    spScale.target = 1
    spY.target = 0
    startLoop()
  }
  el.addEventListener('pointerenter', enter)
  el.addEventListener('pointerleave', leave)
  return () => {
    disposed = true
    el.removeEventListener('pointerenter', enter)
    el.removeEventListener('pointerleave', leave)
    if (rafId) cancelAnimationFrame(rafId)
    el.style.transform = ''
  }
}

/** React Hook：为元素附加悬停微交互。 */
export function useGsapHover<T extends HTMLElement = HTMLElement>(pose?: GsapPose): RefObject<T | null>
export function useGsapHover(ref: RefObject<HTMLElement | null>, pose?: GsapPose): void
export function useGsapHover<T extends HTMLElement = HTMLElement>(
  refOrPose?: RefObject<HTMLElement | null> | GsapPose,
  maybePose?: GsapPose
): RefObject<T | null> | void {
  const internalRef = useRef<T | null>(null)
  const hasExternalRef = isRefObject<HTMLElement>(refOrPose)
  const targetRef = hasExternalRef ? refOrPose : internalRef
  const pose = hasExternalRef ? maybePose : (refOrPose as GsapPose | undefined)

  useEffect(() => {
    const el = targetRef.current
    if (!el) return
    return attachGsapHover(el, pose)
  }, [targetRef, pose?.scale, pose?.y])

  if (!hasExternalRef) return internalRef
}

function clearInlinePropsZeroReflow(el: Element | null | undefined, clearOpacity = false): void {
  if (!(el instanceof HTMLElement || el instanceof SVGElement)) return
  const st = el.style
  if (st.transform) st.transform = ''
  if (st.translate) st.translate = ''
  if (st.rotate) st.rotate = ''
  if (st.scale) st.scale = ''
  if (st.filter) st.filter = ''
  if (st.willChange) st.willChange = ''
  if (clearOpacity && st.opacity) st.opacity = ''
  const gs = (el as HTMLElement & { _gsap?: { uncache?: number } })._gsap
  if (gs) gs.uncache = 1
}

export function animateFlipFromState(
  prevState: Flip.FlipState | null | undefined,
  targets: Element | Element[] | string,
  spec: GsapTransitionSpec,
  reducedOrOptions: boolean | { absolute?: boolean; reduced?: boolean } = false
): gsap.core.Timeline | null {
  if (!prevState) return null
  const reduced = typeof reducedOrOptions === 'boolean' ? reducedOrOptions : Boolean(reducedOrOptions.reduced)
  const absolute = typeof reducedOrOptions === 'object' && reducedOrOptions !== null ? Boolean(reducedOrOptions.absolute) : false
  if (reduced) return null
  return Flip.from(prevState, {
    targets,
    duration: Math.max(0.06, spec.duration),
    ease: spec.ease === 'none' ? 'power2.out' : spec.ease,
    absolute,
    prune: true,
    onComplete: () => {
      if (typeof targets === 'string') {
        document.querySelectorAll(targets).forEach((node) => clearInlinePropsZeroReflow(node))
      } else if (Array.isArray(targets)) {
        targets.forEach((node) => clearInlinePropsZeroReflow(node))
      } else {
        clearInlinePropsZeroReflow(targets)
      }
    }
  })
}

export function animateScrambleText(
  el: HTMLElement | null | undefined,
  nextText: string,
  reduced: boolean,
  options: { chars?: string; duration?: number; speed?: number } = {}
): void {
  if (!el) return
  gsap.killTweensOf(el)
  if (reduced || !nextText) {
    el.textContent = nextText
    return
  }
  gsap.to(el, {
    duration: options.duration ?? 0.42,
    scrambleText: {
      text: nextText,
      chars: options.chars ?? '0123456789ABCDEF#*',
      speed: options.speed ?? 0.72,
      revealDelay: 0.04
    },
    ease: 'none'
  })
}

export function captureFlipSnapshot(
  container: HTMLElement | null | undefined,
  selector: string,
  reduced: boolean,
  maxItems = 36
): Flip.FlipState | null {
  if (!container || reduced) return null
  const targets = Array.from(container.querySelectorAll<HTMLElement>(selector))
  if (!targets.length || targets.length > maxItems) return null
  return Flip.getState(targets)
}

export function playFlipSnapshot(
  prevState: Flip.FlipState | null | undefined,
  container: HTMLElement | null | undefined,
  selector: string,
  spec: GsapTransitionSpec,
  options: { absolute?: boolean; nested?: boolean; stagger?: number; maxItems?: number } = {}
): void {
  if (!prevState || !container) return
  const targets = Array.from(container.querySelectorAll<HTMLElement>(selector))
  if (!targets.length || targets.length > (options.maxItems ?? 36)) return
  Flip.from(prevState, {
    targets,
    duration: Math.max(0.08, Math.min(0.45, spec.duration)),
    ease: spec.ease === 'none' ? 'power2.out' : spec.ease,
    stagger: options.stagger ?? 0.014,
    absolute: options.absolute ?? false,
    nested: options.nested ?? false,
    prune: true,
    onComplete: () => {
      targets.forEach((node) => clearInlinePropsZeroReflow(node))
    },
    onEnter: (els) =>
      gsap.fromTo(
        els,
        { opacity: 0, scale: 0.9 },
        {
          opacity: 1,
          scale: 1,
          duration: 0.22,
          onComplete: () => {
            els.forEach((node) => clearInlinePropsZeroReflow(node, true))
          }
        }
      )
  })
}

export interface GsapPulseConfig {
  opacity?: [number, number]
  scale?: [number, number]
  scaleY?: [number, number]
  duration?: number
  delay?: number
}

export function startPulseLoop(
  el: HTMLElement | null | undefined,
  vars: GsapPulseConfig
): gsap.core.Tween | null {
  if (!el) return null
  const fromVars: gsap.TweenVars = {}
  const toVars: gsap.TweenVars = {
    duration: (vars.duration ?? 1.2) * 0.5,
    repeat: -1,
    yoyo: true,
    ease: 'sine.inOut',
    delay: vars.delay ?? 0
  }
  if (vars.opacity) {
    fromVars.opacity = vars.opacity[0]
    toVars.opacity = vars.opacity[1]
  }
  if (vars.scale) {
    fromVars.scale = vars.scale[0]
    toVars.scale = vars.scale[1]
  }
  if (vars.scaleY) {
    fromVars.scaleY = vars.scaleY[0]
    toVars.scaleY = vars.scaleY[1]
  }
  return gsap.fromTo(el, fromVars, toVars)
}

/** React Hook：脉冲呼吸动画（实时响应减少动画标记，开启时立即停止）。 */
export function useGsapPulse(
  ref: RefObject<HTMLElement | null>,
  cfg: GsapPulseConfig | false | null | undefined
): void {
  const key = cfg ? JSON.stringify(cfg) : ''
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let activeTween: gsap.core.Tween | null = null

    const sync = () => {
      if (!cfg || isReducedMotionDom()) {
        activeTween?.kill()
        activeTween = null
        clearInlinePropsZeroReflow(el, true)
        return
      }
      if (!activeTween) {
        activeTween = startPulseLoop(el, cfg)
      }
    }

    sync()

    const observer =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(sync)
        : null
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-reduced-motion']
    })
    const mql =
      typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : null
    mql?.addEventListener('change', sync)

    return () => {
      observer?.disconnect()
      mql?.removeEventListener('change', sync)
      activeTween?.kill()
      clearInlinePropsZeroReflow(el, true)
    }
  }, [ref, key])
}
