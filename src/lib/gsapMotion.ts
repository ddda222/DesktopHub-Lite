import { useEffect, useRef, type RefObject } from 'react'
import gsap from 'gsap'
import { CustomEase } from 'gsap/CustomEase'
import { CustomWiggle } from 'gsap/CustomWiggle'
import { DrawSVGPlugin } from 'gsap/DrawSVGPlugin'
import { Flip } from 'gsap/Flip'
import { MorphSVGPlugin } from 'gsap/MorphSVGPlugin'
import { MotionPathPlugin } from 'gsap/MotionPathPlugin'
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
      MotionPathPlugin,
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
  MotionPathPlugin,
  ScrambleTextPlugin
}

function isReducedMotionDom(): boolean {
  if (typeof document === 'undefined') return false
  if (document.documentElement.dataset.reducedMotion === '1') return true
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

/** 绑定元素按压反馈的纯 DOM 辅助函数，返回清理函数。 */
export function attachGsapPress(el: HTMLElement, pose?: GsapPose): () => void {
  let pressed = false
  const hasAxisScale = pose?.scaleX !== undefined || pose?.scaleY !== undefined
  const down = () => {
    if (isReducedMotionDom() || (el as HTMLButtonElement).disabled) return
    pressed = true
    gsap.to(el, {
      ...(hasAxisScale ? { scaleX: pose?.scaleX, scaleY: pose?.scaleY } : { scale: pose?.scale ?? 0.97 }),
      y: pose?.y ?? 0,
      duration: 0.1,
      ease: 'power2.out',
      overwrite: 'auto'
    })
  }
  const up = () => {
    if (!pressed) return
    pressed = false
    gsap.to(el, {
      scale: 1,
      scaleX: 1,
      scaleY: 1,
      y: 0,
      duration: 0.22,
      ease: 'power3.out',
      overwrite: 'auto',
      clearProps: 'transform'
    })
  }
  el.addEventListener('pointerdown', down)
  el.addEventListener('pointerup', up)
  el.addEventListener('pointercancel', up)
  el.addEventListener('pointerleave', up)
  return () => {
    el.removeEventListener('pointerdown', down)
    el.removeEventListener('pointerup', up)
    el.removeEventListener('pointercancel', up)
    el.removeEventListener('pointerleave', up)
    gsap.killTweensOf(el)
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

/** 绑定元素悬停微浮的纯 DOM 辅助函数，返回清理函数。 */
export function attachGsapHover(el: HTMLElement, pose?: GsapPose): () => void {
  const enter = () => {
    if (isReducedMotionDom() || (el as HTMLButtonElement).disabled) return
    gsap.to(el, {
      scale: pose?.scale ?? 1.01,
      y: pose?.y ?? -0.5,
      duration: 0.18,
      ease: 'power2.out',
      overwrite: 'auto'
    })
  }
  const leave = () => {
    gsap.to(el, {
      scale: 1,
      y: 0,
      duration: 0.2,
      ease: 'power3.out',
      overwrite: 'auto',
      clearProps: 'transform'
    })
  }
  el.addEventListener('pointerenter', enter)
  el.addEventListener('pointerleave', leave)
  return () => {
    el.removeEventListener('pointerenter', enter)
    el.removeEventListener('pointerleave', leave)
    gsap.killTweensOf(el)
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
      gsap.set(targets, { clearProps: 'transform' })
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
      gsap.set(targets, { clearProps: 'transform,translate,x,y,scale,scaleX,scaleY,filter,willChange' })
    },
    onEnter: (els) =>
      gsap.fromTo(
        els,
        { opacity: 0, scale: 0.9 },
        { opacity: 1, scale: 1, duration: 0.22, clearProps: 'transform,opacity,filter,willChange' }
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
        gsap.set(el, { clearProps: 'transform,opacity' })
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
      gsap.set(el, { clearProps: 'transform,opacity' })
    }
  }, [ref, key])
}
