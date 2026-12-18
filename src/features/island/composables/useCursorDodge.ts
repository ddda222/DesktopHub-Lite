import { useCallback, useEffect, useMemo, useRef, useState, type RefObject, type TransitionEvent as ReactTransitionEvent } from 'react'
import { onCursorDodgeState, syncCursorDodgeContext } from '@/lib/desktop/desktop'
import { useHubStore } from '@/store'
import {
  clampDodgeOffsetPx,
  computeCapsuleBaseRect,
  computeDodgeStageMinWidth,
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
  isSplit: boolean
  notchAnchor: NotchAnchor
  availableWidth: number
  topShellWidth: number
  splitTopHeight: number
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
  isTrayDrawerOpen?: () => boolean
  orcaAccountCardOpen: boolean
  blockingApproval: unknown
  viewingOrcaActivity: boolean
  activePulseBanner: unknown
  questionCapsulePrompt: unknown
  showQuickOcr: boolean
  showQuickCode: boolean
  showPackStrip: boolean
  chargeActive?: boolean
  hasHoverTimer: () => boolean
  cancelHover: () => void
  scheduleHoverOpen: () => void
  clearRestingLayerProps: (el: HTMLElement | null | undefined, opacity?: number) => void
  queueGeometry: () => void
}

/**
 * 方案 A 鼠标横向避让状态机与宿主上下文同步。
 */
export function useCursorDodge(options: UseCursorDodgeOptions) {
  const optsRef = useRef(options)
  optsRef.current = options

  const avoidFullscreen = useHubStore((s) => s.ui.islandAppearance.avoidFullscreen)
  const panel = useHubStore((s) => s.ui.panel)
  const trayDrawerOpening = useHubStore((s) => s.trayDrawerOpening)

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
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const lastDodgeOffsetPxRef = useRef(0)
  const lastAppliedDodgeSeqRef = useRef(0)
  const lastDomPointerRef = useRef<LogicalPoint | null>(null)
  const lastDomApproachRef = useRef<ApproachSide>('none')
  const lastContextKeyRef = useRef('')
  const contextSeqRef = useRef(0)

  const hasCollapsedInteractiveSurface = Boolean(
    options.activePulseBanner ||
    options.questionCapsulePrompt ||
    options.showQuickOcr ||
    options.showQuickCode ||
    options.showPackStrip ||
    options.chargeActive
  )

  const dodgeEnabled = shouldEnableCursorDodge({
    avoidFullscreen,
    expanded: options.expanded,
    tucked: options.tucked,
    dragging: options.windowDragging || options.isAppDragging() || options.receivingFiles,
    modalOpen: Boolean(
      options.isContextMenuOpen() ||
      options.orcaAccountCardOpen ||
      options.blockingApproval ||
      options.viewingOrcaActivity ||
      options.isTrayDrawerOpen?.() ||
      panel === 'tray' ||
      trayDrawerOpening
    ),
    interactiveOverlay: hasCollapsedInteractiveSurface,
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
        capsuleHeight: options.isSplit ? options.splitTopHeight : options.visibleHeight,
        anchor: options.notchAnchor,
        topInset: options.isDockedTop || options.suppressed ? 0 : 2
      }),
    [
      vp.width,
      options.topShellWidth,
      options.isSplit,
      options.splitTopHeight,
      options.visibleHeight,
      options.notchAnchor,
      options.isDockedTop,
      options.suppressed
    ]
  )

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

  const finishDodgeSlideOutSettle = useCallback(() => {
    clearTimeout(settleTimerRef.current)
    settleTimerRef.current = undefined
    if (disposedRef.current || !dodgeSlidingOutRef.current) return
    setDodgeSlidingOut(false)
    optsRef.current.queueGeometry()
  }, [])

  const finishDodgeReturnSettle = useCallback(() => {
    clearTimeout(settleTimerRef.current)
    settleTimerRef.current = undefined
    if (disposedRef.current || effectiveOffsetRef.current !== 0) return
    setDodgeSlidingOut(false)
    setDodgeVisualActive(false)
    lastDodgeOffsetPxRef.current = 0
    optsRef.current.clearRestingLayerProps(optsRef.current.elementRef.current)
    optsRef.current.queueGeometry()
    requestAnimationFrame(() => optsRef.current.queueGeometry())
  }, [])

  const onDodgeTransitionEnd = useCallback(
    (event: ReactTransitionEvent<HTMLElement>) => {
      if (event.target !== optsRef.current.elementRef.current || event.propertyName !== 'transform') {
        return
      }
      if (dodgeSlidingOutRef.current && effectiveOffsetRef.current !== 0) {
        finishDodgeSlideOutSettle()
        return
      }
      if (dodgeVisualActiveRef.current && effectiveOffsetRef.current === 0) {
        finishDodgeReturnSettle()
      }
    },
    [finishDodgeSlideOutSettle, finishDodgeReturnSettle]
  )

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
      clearTimeout(settleTimerRef.current)
      settleTimerRef.current = undefined

      const cur = optsRef.current
      if (next.mode === 'slide-away' || next.mode === 'passthrough') {
        cur.cancelHover()
        cur.setHovering(false)
        lastDomPointerRef.current = null
        lastDomApproachRef.current = 'none'
        const offsetChanged = next.offsetPx !== prev.offsetPx
        if (next.offsetPx !== 0) {
          lastDodgeOffsetPxRef.current = next.offsetPx
          setDodgeVisualActive(true)
          setDodgeSlidingOut(!cur.motionReduced && offsetChanged)
        } else {
          setDodgeSlidingOut(false)
        }
        cur.queueGeometry()
        const settleDelay = cur.motionReduced ? 0 : 195
        settleTimerRef.current = setTimeout(() => {
          settleTimerRef.current = undefined
          if (disposedRef.current) return
          setDodgeSlidingOut(false)
          optsRef.current.queueGeometry()
        }, settleDelay)
        return
      }

      setDodgeSlidingOut(false)
      if (prev.offsetPx !== 0 || dodgeVisualActiveRef.current || lastDodgeOffsetPxRef.current !== 0) {
        if (prev.offsetPx !== 0) lastDodgeOffsetPxRef.current = prev.offsetPx
        if (cur.motionReduced) {
          finishDodgeReturnSettle()
        } else {
          setDodgeVisualActive(true)
          cur.queueGeometry()
          settleTimerRef.current = setTimeout(finishDodgeReturnSettle, 220)
        }
      } else if (prev.passthrough !== next.passthrough) {
        cur.queueGeometry()
      }

      if (
        next.mode === 'bottom-hover-allowed' &&
        cur.hovering &&
        !cur.hostExpanded &&
        !cur.expanded &&
        !cur.hasHoverTimer() &&
        !cur.orcaAccountCardOpen &&
        !cur.hoveringQuickAction &&
        !cur.activePulseBanner &&
        !cur.questionCapsulePrompt
      ) {
        cur.scheduleHoverOpen()
      }
    },
    [finishDodgeReturnSettle]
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
        lastDodgeOffsetPxRef.current !== 0)
    ) {
      clearTimeout(settleTimerRef.current)
      settleTimerRef.current = undefined
      const idle = idleDodgeState()
      dodgeStateRef.current = idle
      setDodgeState(idle)
      setDodgeSlidingOut(false)
      setDodgeVisualActive(false)
      lastDodgeOffsetPxRef.current = 0
      lastDomPointerRef.current = null
      lastDomApproachRef.current = 'none'
      optsRef.current.clearRestingLayerProps(optsRef.current.elementRef.current)
      optsRef.current.queueGeometry()
      requestAnimationFrame(() => optsRef.current.queueGeometry())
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
    options.notchAnchor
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
      clearTimeout(settleTimerRef.current)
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
  }, [applyIncomingDodgeState])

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
    lastDomPointerRef,
    lastDomApproachRef,
    onDodgeTransitionEnd,
    applyIncomingDodgeState
  }
}
