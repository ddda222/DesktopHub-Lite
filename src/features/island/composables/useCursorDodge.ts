import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { createAppleSpring, retuneAppleSpring, setAppleSpringTarget, stepAppleSpring } from '@/lib/appleSpring'
import { onCursorDodgeState, syncCursorDodgeContext } from '@/lib/desktop/desktop'
import { useHubStore } from '@/store'
import {
  clampDodgeOffsetPx,
  computeCapsuleBaseRect,
  computeDodgeStageMinWidth,
  DODGE_FLEE_SPRING,
  DODGE_RETURN_SPRING,
  idleDodgeState,
  shouldAcceptDodgeStateSeq,
  shouldEnableCursorDodge,
  type ApproachSide,
  type DodgeStatePayload,
  type LogicalPoint
} from '../cursorDodge'
import type { NotchAnchor } from '../notchPath'

export interface UseCursorDodgeOptions {
  elementRef: RefObject<HTMLElement | null>
  expanded: boolean
  hostExpanded: boolean
  tucked: boolean
  suppressed: boolean
  isDockedTop: boolean
  notchAnchor: NotchAnchor
  availableWidth: number
  topShellWidth: number
  visibleHeight: number
  getViewportSize: () => { width: number; height: number }
  motionReduced: boolean
  hovering: boolean
  setHovering: (value: boolean) => void
  hoveringQuickAction: boolean
  windowDragging: boolean
  receivingFiles: boolean
  barWindowVisible: boolean
  isAppDragging: () => boolean
  isContextMenuOpen: () => boolean
  blockingApproval: unknown
  viewingOrcaActivity: boolean
  activePulseBanner: unknown
  questionCapsulePrompt: unknown
  orcaQuickCardOpen?: boolean
  dropZoneMorphActive?: boolean
  coalesceActive?: boolean
  hasHoverTimer: () => boolean
  cancelHover: () => void
  scheduleHoverOpen: () => void
  clearRestingLayerProps: (el: HTMLElement | null | undefined, opacity?: number) => void
  queueGeometry: () => void
}

/**
 * 方案 A 鼠标横向避让状态机与宿主上下文同步（AppleSpring 180Hz 命令式 GPU 驱动）：
 * - 闪开采用 290ms 零回弹丝滑曲线，归位采用 440ms 微阻尼回弹曲线（参考 React Bits DodgeField）；
 * - 直接写入 elementRef.style.transform，彻底消除 React 渲染滞后与 CSS 过渡竞态导致的硬切；
 * - 动画全程实时更新包络 refs 供 HRGN 同帧扩展，落稳立即停 rAF、清 will-change，保持静息 0 功耗。
 */
export function useCursorDodge(options: UseCursorDodgeOptions) {
  const optsRef = useRef(options)
  optsRef.current = options

  const avoidFullscreen = useHubStore((s) => s.ui.islandAppearance.avoidFullscreen)

  const [dodgeState, setDodgeState] = useState<DodgeStatePayload>(() => idleDodgeState())
  const [dodgeVisualActive, setDodgeVisualActive] = useState(false)
  const [dodgeSlidingOut, setDodgeSlidingOut] = useState(false)

  const dodgeStateRef = useRef(dodgeState)
  dodgeStateRef.current = dodgeState
  const dodgeVisualActiveRef = useRef(dodgeVisualActive)
  dodgeVisualActiveRef.current = dodgeVisualActive
  const dodgeSlidingOutRef = useRef(dodgeSlidingOut)
  dodgeSlidingOutRef.current = dodgeSlidingOut

  const disposedRef = useRef(false)
  const dodgeSpringRef = useRef(createAppleSpring(0, DODGE_RETURN_SPRING.duration, DODGE_RETURN_SPRING.bounce))
  const dodgeRafRef = useRef(0)
  const dodgeLastTsRef = useRef(0)
  const envelopeFromOffsetRef = useRef(0)
  const lastDodgeOffsetPxRef = useRef(0)
  const lastAppliedDodgeSeqRef = useRef(0)
  const lastDomPointerRef = useRef<LogicalPoint | null>(null)
  const lastDomApproachRef = useRef<ApproachSide>('none')
  const lastContextKeyRef = useRef('')
  const contextSeqRef = useRef(0)

  // 仅当用户主动打开收起态交互浮卡（如 Orca 任务速览微卡）时暂停光标避让；
  // 打包进度条、通知脉冲、待审批/等待回答、验证码、截屏识字等被动状态一律允许左右移入平滑避让。
  const hasUserOpenedCollapsedOverlay = Boolean(options.orcaQuickCardOpen)

  const dodgeEnabled = shouldEnableCursorDodge({
    avoidFullscreen,
    expanded: options.expanded,
    tucked: options.tucked,
    dragging:
      options.windowDragging ||
      options.isAppDragging() ||
      options.receivingFiles ||
      Boolean(options.dropZoneMorphActive),
    modalOpen: Boolean(
      options.isContextMenuOpen() ||
      options.blockingApproval ||
      options.viewingOrcaActivity ||
      options.coalesceActive
    ),
    interactiveOverlay: hasUserOpenedCollapsedOverlay,
    barVisible: options.barWindowVisible
  })

  const dodgeEnabledRef = useRef(dodgeEnabled)
  dodgeEnabledRef.current = dodgeEnabled

  const vp = options.getViewportSize()
  const capsuleBaseRect = useMemo(
    () =>
      computeCapsuleBaseRect({
        stageWidth: vp.width,
        capsuleWidth: options.topShellWidth,
        capsuleHeight: options.visibleHeight,
        anchor: options.notchAnchor,
        topInset: options.isDockedTop || options.suppressed ? 0 : 2
      }),
    [
      vp.width,
      options.topShellWidth,
      options.visibleHeight,
      options.notchAnchor,
      options.isDockedTop,
      options.suppressed
    ]
  )
  const capsuleBaseRectRef = useRef(capsuleBaseRect)
  capsuleBaseRectRef.current = capsuleBaseRect
  const stageWidthRef = useRef(vp.width)
  stageWidthRef.current = vp.width

  const computeClampedOffset = useCallback((rawOffsetPx: number): number => {
    if (rawOffsetPx === 0) return 0
    const base = capsuleBaseRectRef.current
    return clampDodgeOffsetPx(base.x, base.width, stageWidthRef.current, rawOffsetPx)
  }, [])

  const effectiveDodgeOffsetPx = useMemo(() => {
    if (!dodgeEnabled) return 0
    if (dodgeState.mode === 'slide-away' || dodgeState.mode === 'passthrough') {
      return clampDodgeOffsetPx(
        capsuleBaseRect.x,
        capsuleBaseRect.width,
        vp.width,
        dodgeState.offsetPx
      )
    }
    return 0
  }, [dodgeEnabled, dodgeState.mode, dodgeState.offsetPx, capsuleBaseRect.x, capsuleBaseRect.width, vp.width])

  const effectiveOffsetRef = useRef(effectiveDodgeOffsetPx)
  effectiveOffsetRef.current = effectiveDodgeOffsetPx

  const dodgePassthrough = dodgeEnabled && dodgeState.passthrough

  const dodgeStageMinWidth = useMemo(() => {
    if (avoidFullscreen || options.expanded || options.tucked) return 0
    return computeDodgeStageMinWidth({
      avoidFullscreen: false,
      capsuleWidth: options.topShellWidth,
      anchor: options.notchAnchor,
      availableWidth: options.availableWidth,
      maxStageWidth: 2400
    })
  }, [avoidFullscreen, options.expanded, options.tucked, options.topShellWidth, options.notchAnchor, options.availableWidth])

  const stopDodgeRaf = useCallback(() => {
    if (dodgeRafRef.current) {
      cancelAnimationFrame(dodgeRafRef.current)
      dodgeRafRef.current = 0
    }
    dodgeLastTsRef.current = 0
  }, [])

  const applyElementTransform = useCallback((x: number, animating: boolean) => {
    const el = optsRef.current.elementRef.current
    if (!el) return
    if (animating) {
      el.style.willChange = 'transform'
      el.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`
      return
    }
    el.style.willChange = ''
    if (Math.abs(x) <= 0.05) {
      el.style.transform = ''
    } else {
      el.style.transform = `translate3d(${Math.round(x)}px, 0, 0)`
    }
  }, [])

  const settleDodgeSpring = useCallback(
    (finalTarget: number) => {
      stopDodgeRaf()
      const spring = dodgeSpringRef.current
      setAppleSpringTarget(spring, finalTarget, true)
      envelopeFromOffsetRef.current = finalTarget
      dodgeSlidingOutRef.current = false
      setDodgeSlidingOut(false)

      if (finalTarget === 0) {
        dodgeVisualActiveRef.current = false
        setDodgeVisualActive(false)
        lastDodgeOffsetPxRef.current = 0
        applyElementTransform(0, false)
        optsRef.current.clearRestingLayerProps(optsRef.current.elementRef.current)
      } else {
        dodgeVisualActiveRef.current = true
        setDodgeVisualActive(true)
        lastDodgeOffsetPxRef.current = finalTarget
        applyElementTransform(finalTarget, false)
      }
      optsRef.current.queueGeometry()
      requestAnimationFrame(() => {
        if (!disposedRef.current) optsRef.current.queueGeometry()
      })
    },
    [applyElementTransform, stopDodgeRaf]
  )

  const stepDodgeSpringFrame = useCallback(
    (now: number) => {
      dodgeRafRef.current = 0
      if (disposedRef.current) return
      const cur = optsRef.current
      const spring = dodgeSpringRef.current
      const dt =
        dodgeLastTsRef.current > 0
          ? Math.min(0.036, Math.max(0.001, (now - dodgeLastTsRef.current) / 1000))
          : 1 / 60
      dodgeLastTsRef.current = now

      const moving = stepAppleSpring(spring, dt, {
        reduced: cur.motionReduced,
        positionEpsilon: 0.12,
        velocityEpsilon: 0.35
      })

      if (moving) {
        applyElementTransform(spring.x, true)
        dodgeRafRef.current = requestAnimationFrame(stepDodgeSpringFrame)
      } else {
        settleDodgeSpring(spring.target)
      }
    },
    [applyElementTransform, settleDodgeSpring]
  )

  /** 启动或无缝转向非对称物理滑移（绝不重置当前 x 与 v，保持途中反向丝滑打断）。 */
  const startDodgeSpring = useCallback(
    (targetOffsetPx: number) => {
      const cur = optsRef.current
      const spring = dodgeSpringRef.current

      if (cur.motionReduced || typeof requestAnimationFrame !== 'function') {
        settleDodgeSpring(targetOffsetPx)
        return
      }

      if (
        Math.abs(spring.target - targetOffsetPx) <= 0.05 &&
        !dodgeRafRef.current &&
        Math.abs(spring.x - targetOffsetPx) <= 0.15
      ) {
        return
      }

      const prevX = spring.x
      envelopeFromOffsetRef.current =
        Math.abs(prevX) >= Math.abs(lastDodgeOffsetPxRef.current) ? prevX : lastDodgeOffsetPxRef.current

      if (targetOffsetPx !== 0) {
        retuneAppleSpring(spring, DODGE_FLEE_SPRING.duration, DODGE_FLEE_SPRING.bounce)
        lastDodgeOffsetPxRef.current = targetOffsetPx
      } else {
        retuneAppleSpring(spring, DODGE_RETURN_SPRING.duration, DODGE_RETURN_SPRING.bounce)
      }
      spring.target = targetOffsetPx

      dodgeVisualActiveRef.current = true
      dodgeSlidingOutRef.current = true
      setDodgeVisualActive(true)
      setDodgeSlidingOut(true)

      // 先同步排入 HRGN 并集包络再起步下一帧，彻底杜绝滑行被原生裁切区域削边
      cur.queueGeometry()
      if (!dodgeRafRef.current) {
        dodgeLastTsRef.current = performance.now()
        applyElementTransform(spring.x, true)
        dodgeRafRef.current = requestAnimationFrame(stepDodgeSpringFrame)
      }
    },
    [applyElementTransform, settleDodgeSpring, stepDodgeSpringFrame]
  )

  // 当舞台宽或胶囊宽在偏移途中变化导致钳制值更新时，实时平滑跟进新目标偏移量
  useEffect(() => {
    if (!dodgeEnabledRef.current) return
    const spring = dodgeSpringRef.current
    if (Math.abs(spring.target - effectiveDodgeOffsetPx) > 0.5) {
      startDodgeSpring(effectiveDodgeOffsetPx)
    }
  }, [effectiveDodgeOffsetPx, startDodgeSpring])

  const applyIncomingDodgeState = useCallback(
    (next: DodgeStatePayload) => {
      if (!shouldAcceptDodgeStateSeq(next.stateSeq, lastAppliedDodgeSeqRef.current)) return
      if (next.stateSeq && next.stateSeq > lastAppliedDodgeSeqRef.current) {
        lastAppliedDodgeSeqRef.current = next.stateSeq
      }
      if (!dodgeEnabledRef.current && next.mode !== 'idle') {
        return
      }
      const prev = dodgeStateRef.current
      dodgeStateRef.current = next
      setDodgeState(next)

      const cur = optsRef.current
      if (next.mode === 'slide-away' || next.mode === 'passthrough') {
        cur.cancelHover()
        cur.setHovering(false)
        lastDomPointerRef.current = null
        lastDomApproachRef.current = 'none'
        const clampedTarget = computeClampedOffset(next.offsetPx)
        effectiveOffsetRef.current = clampedTarget
        startDodgeSpring(clampedTarget)
        if (clampedTarget === 0 && prev.passthrough !== next.passthrough) {
          cur.queueGeometry()
        }
        return
      }

      effectiveOffsetRef.current = 0
      const hasVisualOffset =
        prev.offsetPx !== 0 ||
        dodgeVisualActiveRef.current ||
        lastDodgeOffsetPxRef.current !== 0 ||
        Math.abs(dodgeSpringRef.current.x) > 0.1
      if (hasVisualOffset) {
        startDodgeSpring(0)
      } else if (prev.passthrough !== next.passthrough) {
        cur.queueGeometry()
      }

      if (
        next.mode === 'bottom-hover-allowed' &&
        cur.hovering &&
        !cur.hostExpanded &&
        !cur.expanded &&
        !cur.hasHoverTimer() &&
        !cur.hoveringQuickAction &&
        !cur.activePulseBanner &&
        !cur.questionCapsulePrompt
      ) {
        cur.scheduleHoverOpen()
      }
    },
    [computeClampedOffset, startDodgeSpring]
  )

  useEffect(() => {
    const context = {
      enabled: dodgeEnabled,
      capsuleX: capsuleBaseRect.x,
      capsuleY: capsuleBaseRect.y,
      capsuleWidth: capsuleBaseRect.width,
      capsuleHeight: capsuleBaseRect.height,
      stageWidth: vp.width,
      stageHeight: vp.height,
      anchor: options.notchAnchor
    }
    if (
      !context.enabled &&
      (dodgeStateRef.current.mode !== 'idle' ||
        dodgeVisualActiveRef.current ||
        dodgeSlidingOutRef.current ||
        lastDodgeOffsetPxRef.current !== 0 ||
        dodgeRafRef.current !== 0 ||
        Math.abs(dodgeSpringRef.current.x) > 0.05)
    ) {
      stopDodgeRaf()
      setAppleSpringTarget(dodgeSpringRef.current, 0, true)
      envelopeFromOffsetRef.current = 0
      const idle = idleDodgeState()
      dodgeStateRef.current = idle
      setDodgeState(idle)
      dodgeSlidingOutRef.current = false
      dodgeVisualActiveRef.current = false
      setDodgeSlidingOut(false)
      setDodgeVisualActive(false)
      lastDodgeOffsetPxRef.current = 0
      effectiveOffsetRef.current = 0
      lastDomPointerRef.current = null
      lastDomApproachRef.current = 'none'
      applyElementTransform(0, false)
      optsRef.current.clearRestingLayerProps(optsRef.current.elementRef.current)
      optsRef.current.queueGeometry()
      requestAnimationFrame(() => {
        if (!disposedRef.current) optsRef.current.queueGeometry()
      })
    }
    const key = JSON.stringify(context)
    if (key === lastContextKeyRef.current) return
    lastContextKeyRef.current = key
    contextSeqRef.current += 1
    void syncCursorDodgeContext({ ...context, seq: contextSeqRef.current })
  }, [
    dodgeEnabled,
    capsuleBaseRect.x,
    capsuleBaseRect.y,
    capsuleBaseRect.width,
    capsuleBaseRect.height,
    vp.width,
    vp.height,
    options.notchAnchor,
    applyElementTransform,
    stopDodgeRaf
  ])

  useEffect(() => {
    disposedRef.current = false
    let stop: (() => void) | undefined
    void onCursorDodgeState((next) => {
      if (disposedRef.current) return
      applyIncomingDodgeState(next)
    })
      .then((off) => {
        if (disposedRef.current) off()
        else stop = off
      })
      .catch(() => {})

    return () => {
      disposedRef.current = true
      stop?.()
      stopDodgeRaf()
      applyElementTransform(0, false)
      void syncCursorDodgeContext({
        enabled: false,
        capsuleX: 0,
        capsuleY: 0,
        capsuleWidth: 0,
        capsuleHeight: 0,
        stageWidth: 0,
        stageHeight: 0,
        anchor: optsRef.current.notchAnchor,
        seq: 0
      })
    }
  }, [applyIncomingDodgeState, applyElementTransform, stopDodgeRaf])

  return {
    dodgeState,
    dodgeVisualActive,
    dodgeSlidingOut,
    effectiveDodgeOffsetPx,
    dodgePassthrough,
    dodgeStageMinWidth,
    capsuleBaseRect,
    dodgeEnabled,
    getLastDodgeOffsetPx: () => lastDodgeOffsetPxRef.current,
    isDodgeSlidingOut: () => dodgeSlidingOutRef.current,
    getDodgeEnvelopeOffsetPx: () => {
      const x = dodgeSpringRef.current.x
      const prev = envelopeFromOffsetRef.current
      return Math.abs(x) >= Math.abs(prev) ? x : prev
    },
    getDodgeEnvelopeBounds: () => {
      const x = dodgeSpringRef.current.x
      const target = effectiveOffsetRef.current
      const prev = envelopeFromOffsetRef.current
      return {
        minOffsetPx: Math.min(0, x, target, prev),
        maxOffsetPx: Math.max(0, x, target, prev)
      }
    },
    lastDomPointerRef,
    lastDomApproachRef,
    applyIncomingDodgeState
  }
}
