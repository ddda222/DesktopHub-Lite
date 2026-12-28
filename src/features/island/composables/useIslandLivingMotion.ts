/**
 * useIslandLivingMotion — 灵动岛四维日常生命感与克制物理驱动 Hook（纯 Tauri 桌面端）。
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject
} from 'react'
import {
  createAppleSpring,
  impulseAppleSpring,
  projectVelocity,
  rubberBand,
  setAppleSpringTarget,
  stepAppleSpring
} from '@/lib/appleSpring'
import { invokeHost, listenHost, type OrcaStatusSnapshot } from '@/lib/desktop/desktop'
import {
  applyActiveDownloadsSnapshot,
  registerOpenRoutingTrafficHandler,
  requestRoutingSubTab
} from '@/features/routing/activeDownloadsStore'
import type {
  FlClashActiveDownloadsSnapshot,
  RoutingHealthSnapshot
} from '@/features/routing/types'
import { evaluateCapsuleRoutingAlert } from '@/features/routing/routingHealth'
import { applyRoutingHealthSnapshot } from '@/features/routing/routingHealthStore'
import { useHubStore } from '@/store'
import {
  cycleNextSiteTarget,
  formatStopwatch,
  formatVolumePercent,
  resolveOrcaActivitySummary,
  shouldShowLivingReceipt,
  type ActiveSiteExitContext,
  type LivingReceipt,
  type ResolvedLivingState
} from '../livingMotion'
import type { QuickImageOcrPayload } from './useIslandInteraction'

interface SystemVolumeFeedbackPayload {
  volume: number
  muted: boolean
  source?: string
}

interface AudioPlaybackPayload {
  playing?: boolean
  muted: boolean
  peak?: number
}

interface CopyFeedbackPayload {
  charCount: number
  isUrl: boolean
  preview: string
}

interface SystemAudioOverview {
  volume: number
  muted: boolean
  playing: boolean
}

export interface UseIslandLivingMotionOptions {
  panelRef: RefObject<HTMLElement | null>
  expanded: boolean
  tucked: boolean
  barWindowVisible: boolean
  motionReduced: boolean
  showQuickOcr: boolean
  quickOcrClip: QuickImageOcrPayload | null
  orcaQuickCardOpen: boolean
  setOrcaQuickCardOpen: (value: boolean) => void
  livingReceipt: LivingReceipt | null
  setLivingReceipt: (value: LivingReceipt | null) => void
  activeSiteExit: ActiveSiteExitContext | null
  setActiveSiteExit: (value: ActiveSiteExitContext | null) => void
  livingState: ResolvedLivingState
  orcaStatus: OrcaStatusSnapshot
  getCurrentCapsuleWidth: () => number
  onRequestQueueGeometry: () => void
  onOpenRoutingPanel: () => void
  onFocusOrca: () => void
  onOpenQuestionCard: () => void
  /** 复制回执触发时清理截图快捷操作与传统 feedback 文案，确保最新复制立即可见。 */
  onClearQuickOcr?: () => void
  onClearFeedback?: () => void
}

export function useIslandLivingMotion(options: UseIslandLivingMotionOptions) {
  const optsRef = useRef(options)
  optsRef.current = options

  const livingEnabled = useHubStore((s) => s.ui.islandAppearance.livingMotion !== false)
  const livingEnabledRef = useRef(livingEnabled)
  livingEnabledRef.current = livingEnabled

  const [audioMuted, setAudioMuted] = useState(false)
  const [systemVolume, setSystemVolume] = useState(64)
  const [orcaElapsedSeconds, setOrcaElapsedSeconds] = useState(0)
  const [cyclingSiteExit, setCyclingSiteExit] = useState(false)

  const [volFill, setVolFill] = useState(64)
  const [volumeDragging, setVolumeDragging] = useState(false)
  const [quickCardDragging, setQuickCardDragging] = useState(false)
  const [quickCardPullY, setQuickCardPullY] = useState(0)

  const audioMutedRef = useRef(audioMuted)
  audioMutedRef.current = audioMuted
  const systemVolumeRef = useRef(systemVolume)
  systemVolumeRef.current = systemVolume
  const volumeDraggingRef = useRef(volumeDragging)
  volumeDraggingRef.current = volumeDragging
  const quickCardDraggingRef = useRef(quickCardDragging)
  quickCardDraggingRef.current = quickCardDragging
  const hasMainMotionRef = useRef(false)
  const lastVolFillRef = useRef(64)

  const spShiftXRef = useRef(createAppleSpring(0, 0.38, 0.28))
  const spStretchXRef = useRef(createAppleSpring(1, 0.36, 0.26))
  const spVolFillRef = useRef(createAppleSpring(64, 0.26, 0.08))

  const volDragRef = useRef({ pointerId: null as number | null, startX: 0, startVol: 64, lastInvokeTs: 0 })
  const volInvokeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const cardDragRef = useRef({ pointerId: null as number | null, startY: 0, lastY: 0, lastT: 0, velY: 0 })

  const receiptTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const receiptSeqRef = useRef(0)
  const orcaStopwatchTimerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  const sitePollTimerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined)
  const hoverLeaveQuickCardTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const physicsRafRef = useRef(0)
  const lastFrameTsRef = useRef(0)
  const prevOrcaBusyRef = useRef(false)
  const lastKnownOrcaCountRef = useRef(0)
  const prevRoutingHealthRef = useRef<RoutingHealthSnapshot | null>(null)
  const routingAlertCooldownRef = useRef<Map<string, number>>(new Map())
  const disposedRef = useRef(false)

  const orcaStopwatchText = formatStopwatch(orcaElapsedSeconds)
  const volumePercentText = formatVolumePercent(systemVolume, audioMuted)

  const syncMainMotionTransform = useCallback((sx: number) => {
    const cur = optsRef.current
    const el = cur.panelRef.current
    const isMoving = Boolean(el?.parentElement?.classList.contains('moving'))
    const active = !cur.motionReduced && !cur.expanded && !cur.tucked && !isMoving && Math.abs(sx) >= 0.08
    if (!active) {
      if (hasMainMotionRef.current && !isMoving && el) {
        el.style.removeProperty('transform')
        el.style.removeProperty('will-change')
        hasMainMotionRef.current = false
      }
      return
    }
    if (el) {
      el.style.willChange = 'transform'
      el.style.transform = `translate3d(${sx.toFixed(2)}px, 0, 0)`
      hasMainMotionRef.current = true
    }
  }, [])

  const stepPhysicsFrame = useCallback(
    (now: number) => {
      physicsRafRef.current = 0
      if (disposedRef.current) return
      const dt =
        lastFrameTsRef.current > 0
          ? Math.min(0.036, Math.max(0.001, (now - lastFrameTsRef.current) / 1000))
          : 1 / 60
      lastFrameTsRef.current = now
      const cur = optsRef.current
      const reduced = cur.motionReduced

      const m1 = stepAppleSpring(spShiftXRef.current, dt, {
        reduced,
        positionEpsilon: 0.05,
        velocityEpsilon: 0.08
      })
      const m2 = stepAppleSpring(spStretchXRef.current, dt, {
        reduced,
        positionEpsilon: 0.002,
        velocityEpsilon: 0.005
      })
      const m3 = stepAppleSpring(spVolFillRef.current, dt, {
        reduced,
        positionEpsilon: 0.08,
        velocityEpsilon: 0.1
      })

      syncMainMotionTransform(spShiftXRef.current.x)
      const nextVol = Math.max(0, Math.min(100, spVolFillRef.current.x))
      if (m3 || Math.abs(nextVol - lastVolFillRef.current) >= 0.05) {
        lastVolFillRef.current = nextVol
        setVolFill(nextVol)
      }

      if (m1 || m2 || m3) {
        physicsRafRef.current = window.requestAnimationFrame(stepPhysicsFrame)
      } else {
        lastFrameTsRef.current = 0
        cur.onRequestQueueGeometry()
      }
    },
    [syncMainMotionTransform]
  )

  const ensurePhysicsRaf = useCallback(() => {
    if (disposedRef.current) return
    if (optsRef.current.motionReduced) {
      stepPhysicsFrame(performance.now())
      return
    }
    if (!physicsRafRef.current) {
      lastFrameTsRef.current = performance.now()
      physicsRafRef.current = window.requestAnimationFrame(stepPhysicsFrame)
    }
  }, [stepPhysicsFrame])

  const kickImpulse = useCallback(
    (dir: number, strength = 1) => {
      if (optsRef.current.motionReduced) return
      impulseAppleSpring(spShiftXRef.current, dir * 120 * strength, false)
      ensurePhysicsRaf()
    },
    [ensurePhysicsRaf]
  )

  const clearReceiptTimer = useCallback(() => {
    clearTimeout(receiptTimerRef.current)
    receiptTimerRef.current = undefined
  }, [])

  const clearLivingReceipt = useCallback(() => {
    clearReceiptTimer()
    optsRef.current.setLivingReceipt(null)
  }, [clearReceiptTimer])

  const showLivingReceipt = useCallback(
    (receipt: LivingReceipt, durationMs: number) => {
      const cur = optsRef.current
      const alwaysShow = Boolean('fromTakeover' in receipt && receipt.fromTakeover)
      if (
        !shouldShowLivingReceipt({
          kind: receipt.kind,
          livingEnabled: livingEnabledRef.current,
          expanded: cur.expanded,
          tucked: cur.tucked,
          alwaysShow
        })
      ) {
        return
      }
      cur.setLivingReceipt({ ...receipt, durationMs })
      cur.setOrcaQuickCardOpen(false)
      clearReceiptTimer()
      if (!volumeDraggingRef.current) {
        receiptTimerRef.current = setTimeout(() => {
          receiptTimerRef.current = undefined
          if (!volumeDraggingRef.current) {
            optsRef.current.setLivingReceipt(null)
          }
        }, durationMs)
      }
      if (receipt.kind === 'volume') {
        setAppleSpringTarget(
          spVolFillRef.current,
          receipt.muted ? 0 : receipt.volume,
          cur.motionReduced
        )
        setVolFill(spVolFillRef.current.x)
        ensurePhysicsRaf()
      } else if (
        Math.abs(spShiftXRef.current.x) >= 0.05 ||
        Math.abs(spShiftXRef.current.v) >= 0.08
      ) {
        ensurePhysicsRaf()
      }
      if (receipt.kind !== 'copy') {
        cur.onRequestQueueGeometry()
      }
    },
    [clearReceiptTimer, ensurePhysicsRaf]
  )

  const resolveCopyLockedWidth = useCallback((): number => {
    const existing = optsRef.current.livingReceipt
    if (existing?.kind === 'copy' && typeof existing.lockedWidth === 'number' && existing.lockedWidth > 0) {
      return existing.lockedWidth
    }
    const width = optsRef.current.getCurrentCapsuleWidth()
    return Number.isFinite(width) && width > 0 ? Math.round(width) : 0
  }, [])

  const triggerVolumeReceipt = useCallback(
    (volume: number, muted = false, dir = 0, opts?: { durationMs?: number; fromTakeover?: boolean }) => {
      const clamped = Math.max(0, Math.min(100, Math.round(volume)))
      const nextMuted = muted || clamped === 0
      systemVolumeRef.current = clamped
      audioMutedRef.current = nextMuted
      setSystemVolume(clamped)
      setAudioMuted(nextMuted)
      if (volume >= 100 && dir > 0) kickImpulse(1, 0.95)
      else if (volume <= 0 && dir < 0) kickImpulse(-1, 0.95)
      else if (dir !== 0) {
        impulseAppleSpring(spShiftXRef.current, dir * 48, optsRef.current.motionReduced)
      }
      showLivingReceipt(
        {
          kind: 'volume',
          key: 'volume',
          volume: clamped,
          muted: nextMuted,
          fromTakeover: opts?.fromTakeover
        },
        opts?.durationMs ?? 1450
      )
    },
    [kickImpulse, showLivingReceipt]
  )

  const triggerTakeoverNotificationReceipt = useCallback(
    (item: { id: number; appName: string; title: string; body: string }) => {
      optsRef.current.onClearQuickOcr?.()
      optsRef.current.onClearFeedback?.()
      showLivingReceipt(
        {
          kind: 'notification',
          key: `takeover-notif-${item.id}-${++receiptSeqRef.current}`,
          appName: item.appName || '系统通知',
          title: item.title || '',
          body: item.body || '',
          fromTakeover: true
        },
        2600
      )
    },
    [showLivingReceipt]
  )

  const triggerCopyReceipt = useCallback(
    (text: string) => {
      const cur = optsRef.current
      const trimmed = text.trim()
      if (!trimmed) return
      cur.onClearQuickOcr?.()
      cur.onClearFeedback?.()
      const charCount = Array.from(trimmed).length
      const isUrl = /^https?:\/\//i.test(trimmed)
      const collapsed = trimmed.replace(/\s+/g, ' ')
      const chars = Array.from(collapsed)
      const preview = chars.length > 16 ? `${chars.slice(0, 16).join('')}…` : collapsed
      showLivingReceipt(
        {
          kind: 'copy',
          key: `copy-${Date.now()}-${++receiptSeqRef.current}`,
          charCount,
          isUrl,
          preview,
          lockedWidth: resolveCopyLockedWidth()
        },
        1650
      )
    },
    [resolveCopyLockedWidth, showLivingReceipt]
  )

  /** 邮件验证码一键复制后的 1.65s 锁宽原地回执。 */
  const triggerMailCodeCopiedReceipt = useCallback(
    (code: string) => {
      const clean = code.trim()
      if (!clean) return
      optsRef.current.onClearQuickOcr?.()
      optsRef.current.onClearFeedback?.()
      showLivingReceipt(
        {
          kind: 'copy',
          key: `copy-code-${Date.now()}-${++receiptSeqRef.current}`,
          charCount: clean.length,
          isUrl: false,
          preview: clean,
          label: `验证码 ${clean} 已复制`,
          lockedWidth: resolveCopyLockedWidth()
        },
        1650
      )
    },
    [resolveCopyLockedWidth, showLivingReceipt]
  )

  const triggerRouteReceipt = useCallback(
    (domain: string, target: string, closedCount = 0) => {
      showLivingReceipt(
        { kind: 'route', key: `route-${Date.now()}`, domain, target, closedCount },
        1850
      )
    },
    [showLivingReceipt]
  )

  const triggerOrcaDoneReceipt = useCallback(
    (subtitle = '后台任务已收工') => {
      showLivingReceipt(
        { kind: 'done', key: `done-${Date.now()}`, title: 'Orca 任务已完成', subtitle },
        2200
      )
    },
    [showLivingReceipt]
  )

  const triggerPeripheralReceipt = useCallback(
    (title: string, subtitle = '已就绪') => {
      showLivingReceipt(
        { kind: 'peripheral', key: `periph-${Date.now()}`, title, subtitle },
        1750
      )
    },
    [showLivingReceipt]
  )

  const commitDesktopVolume = useCallback((nextVolume: number, nextMuted: boolean, immediate = false) => {
    const now = performance.now()
    const run = () => {
      volDragRef.current.lastInvokeTs = performance.now()
      void invokeHost<SystemVolumeFeedbackPayload>('set_system_volume', {
        volume: nextVolume,
        muted: nextMuted
      }).catch(() => {})
    }
    clearTimeout(volInvokeTimerRef.current)
    if (immediate || now - volDragRef.current.lastInvokeTs >= 45) {
      run()
    } else {
      volInvokeTimerRef.current = setTimeout(run, 45)
    }
  }, [])

  const onVolumeTrackPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0 || optsRef.current.livingReceipt?.kind !== 'volume') return
      event.stopPropagation()
      const target = event.currentTarget
      volumeDraggingRef.current = true
      setVolumeDragging(true)
      volDragRef.current.pointerId = event.pointerId
      volDragRef.current.startX = event.clientX
      volDragRef.current.startVol = audioMutedRef.current ? 0 : systemVolumeRef.current
      clearReceiptTimer()
      try {
        target.setPointerCapture(event.pointerId)
      } catch {
        // 忽略
      }
      const rect = target.getBoundingClientRect()
      if (rect.width > 12) {
        const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
        const clickedVol = Math.round(ratio * 100)
        volDragRef.current.startVol = clickedVol
        volDragRef.current.startX = event.clientX
        systemVolumeRef.current = clickedVol
        audioMutedRef.current = clickedVol === 0
        setSystemVolume(clickedVol)
        setAudioMuted(clickedVol === 0)
        optsRef.current.setLivingReceipt({
          kind: 'volume',
          key: 'volume',
          volume: clickedVol,
          muted: clickedVol === 0
        })
        setAppleSpringTarget(spVolFillRef.current, clickedVol, optsRef.current.motionReduced)
        commitDesktopVolume(clickedVol, clickedVol === 0, true)
        ensurePhysicsRaf()
      }
    },
    [clearReceiptTimer, commitDesktopVolume, ensurePhysicsRaf]
  )

  const onVolumeTrackPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!volumeDraggingRef.current || event.pointerId !== volDragRef.current.pointerId) return
      event.stopPropagation()
      const dx = event.clientX - volDragRef.current.startX
      const rawVol = volDragRef.current.startVol + dx * 0.78
      let nextVol: number
      let nextMuted: boolean
      let rubberX = 0
      if (rawVol > 100) {
        nextVol = 100
        nextMuted = false
        rubberX = rubberBand(rawVol - 100, 20)
      } else if (rawVol < 0) {
        nextVol = 0
        nextMuted = true
        rubberX = rubberBand(rawVol, 20)
      } else {
        nextVol = Math.round(rawVol)
        nextMuted = nextVol === 0
      }
      systemVolumeRef.current = nextVol
      audioMutedRef.current = nextMuted
      setSystemVolume(nextVol)
      setAudioMuted(nextMuted)
      optsRef.current.setLivingReceipt({
        kind: 'volume',
        key: 'volume',
        volume: nextVol,
        muted: nextMuted
      })
      setAppleSpringTarget(spShiftXRef.current, rubberX, optsRef.current.motionReduced)
      setAppleSpringTarget(spStretchXRef.current, 1, optsRef.current.motionReduced)
      setAppleSpringTarget(spVolFillRef.current, nextMuted ? 0 : nextVol, optsRef.current.motionReduced)
      commitDesktopVolume(nextVol, nextMuted, false)
      ensurePhysicsRaf()
    },
    [commitDesktopVolume, ensurePhysicsRaf]
  )

  const onVolumeTrackPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!volumeDraggingRef.current || event.pointerId !== volDragRef.current.pointerId) return
      event.stopPropagation()
      volumeDraggingRef.current = false
      setVolumeDragging(false)
      volDragRef.current.pointerId = null
      try {
        event.currentTarget.releasePointerCapture(event.pointerId)
      } catch {
        // 忽略
      }
      setAppleSpringTarget(spShiftXRef.current, 0, optsRef.current.motionReduced)
      setAppleSpringTarget(spStretchXRef.current, 1, optsRef.current.motionReduced)
      commitDesktopVolume(systemVolumeRef.current, audioMutedRef.current, true)
      clearReceiptTimer()
      receiptTimerRef.current = setTimeout(() => {
        receiptTimerRef.current = undefined
        optsRef.current.setLivingReceipt(null)
      }, 1400)
      ensurePhysicsRaf()
    },
    [clearReceiptTimer, commitDesktopVolume, ensurePhysicsRaf]
  )

  const adjustMasterVolumeByStep = useCallback(
    async (deltaY: number) => {
      const dir = deltaY < 0 ? 1 : -1
      const step = dir * 5
      const nextVol = Math.max(
        0,
        Math.min(100, (audioMutedRef.current ? 0 : systemVolumeRef.current) + step)
      )
      const nextMuted = nextVol === 0
      triggerVolumeReceipt(nextVol, nextMuted, dir)
      try {
        const res = await invokeHost<SystemVolumeFeedbackPayload>('set_system_volume', {
          volume: nextVol,
          muted: nextMuted
        })
        systemVolumeRef.current = res.volume
        audioMutedRef.current = res.muted
        setSystemVolume(res.volume)
        setAudioMuted(res.muted)
        if (optsRef.current.livingReceipt?.kind === 'volume') {
          optsRef.current.setLivingReceipt({
            kind: 'volume',
            key: 'volume',
            volume: res.volume,
            muted: res.muted
          })
          setAppleSpringTarget(
            spVolFillRef.current,
            res.muted ? 0 : res.volume,
            optsRef.current.motionReduced
          )
        }
      } catch {
        // 静默回退
      }
    },
    [triggerVolumeReceipt]
  )

  const toggleOrcaQuickCard = useCallback(() => {
    const cur = optsRef.current
    if (!cur.livingState.orcaBusy) return
    clearTimeout(hoverLeaveQuickCardTimerRef.current)
    if (!cur.orcaQuickCardOpen) {
      clearLivingReceipt()
      cur.setOrcaQuickCardOpen(true)
    } else {
      cur.setOrcaQuickCardOpen(false)
    }
    cur.onRequestQueueGeometry()
  }, [clearLivingReceipt])

  const closeOrcaQuickCard = useCallback(() => {
    clearTimeout(hoverLeaveQuickCardTimerRef.current)
    if (!optsRef.current.orcaQuickCardOpen) return
    optsRef.current.setOrcaQuickCardOpen(false)
    setQuickCardPullY(0)
    optsRef.current.onRequestQueueGeometry()
  }, [])

  const onQuickCardHoverEnter = useCallback(() => {
    clearTimeout(hoverLeaveQuickCardTimerRef.current)
    hoverLeaveQuickCardTimerRef.current = undefined
  }, [])

  const onQuickCardHoverLeave = useCallback(() => {
    clearTimeout(hoverLeaveQuickCardTimerRef.current)
    hoverLeaveQuickCardTimerRef.current = setTimeout(() => {
      hoverLeaveQuickCardTimerRef.current = undefined
      if (optsRef.current.orcaQuickCardOpen && !quickCardDraggingRef.current) {
        optsRef.current.setOrcaQuickCardOpen(false)
        optsRef.current.onRequestQueueGeometry()
      }
    }, 360)
  }, [])

  const onQuickCardDragStart = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !optsRef.current.orcaQuickCardOpen) return
    event.stopPropagation()
    quickCardDraggingRef.current = true
    setQuickCardDragging(true)
    cardDragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      lastY: event.clientY,
      lastT: performance.now(),
      velY: 0
    }
    setQuickCardPullY(0)
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // 忽略
    }
  }, [])

  const onQuickCardDragMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (!quickCardDraggingRef.current || event.pointerId !== cardDragRef.current.pointerId) return
    event.stopPropagation()
    const now = performance.now()
    const dtMs = Math.max(4, now - cardDragRef.current.lastT)
    cardDragRef.current.velY = (event.clientY - cardDragRef.current.lastY) / (dtMs / 1000)
    cardDragRef.current.lastY = event.clientY
    cardDragRef.current.lastT = now
    const dy = event.clientY - cardDragRef.current.startY
    setQuickCardPullY(dy < 0 ? rubberBand(dy, 52) : rubberBand(dy, 14))
  }, [])

  const onQuickCardDragEnd = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!quickCardDraggingRef.current || event.pointerId !== cardDragRef.current.pointerId) return
      event.stopPropagation()
      quickCardDraggingRef.current = false
      setQuickCardDragging(false)
      cardDragRef.current.pointerId = null
      try {
        event.currentTarget.releasePointerCapture(event.pointerId)
      } catch {
        // 忽略
      }
      const rawDy = event.clientY - cardDragRef.current.startY
      const projected = projectVelocity(rawDy, cardDragRef.current.velY, 0.14)
      setQuickCardPullY(0)
      if (projected < -26) {
        closeOrcaQuickCard()
      }
    },
    [closeOrcaQuickCard]
  )

  const handleCycleSiteExit = useCallback(async () => {
    const ctx = optsRef.current.activeSiteExit
    if (!ctx || cyclingSiteExit) return
    const nextTarget = cycleNextSiteTarget(ctx)
    if (!nextTarget || nextTarget === (ctx.configuredTarget || ctx.currentTarget)) {
      optsRef.current.onOpenRoutingPanel()
      return
    }
    setCyclingSiteExit(true)
    try {
      const res = await invokeHost<{ closedConnections?: number }>('flclash_quick_assign_domain', {
        domain: ctx.domain,
        target: nextTarget,
        label: ctx.label || null,
        closeMatching: true
      })
      optsRef.current.setActiveSiteExit({
        ...ctx,
        currentTarget: nextTarget,
        configuredTarget: nextTarget
      })
      triggerRouteReceipt(ctx.domain, nextTarget, res?.closedConnections ?? ctx.connectionCount)
    } catch {
      optsRef.current.onOpenRoutingPanel()
    } finally {
      setCyclingSiteExit(false)
    }
  }, [cyclingSiteExit, triggerRouteReceipt])

  useEffect(() => {
    if (
      options.livingReceipt?.kind === 'volume' ||
      Math.abs(spShiftXRef.current.x) >= 0.05 ||
      Math.abs(spShiftXRef.current.v) >= 0.08
    ) {
      ensurePhysicsRaf()
    }
  }, [options.livingReceipt?.kind, audioMuted, options.motionReduced, ensurePhysicsRaf])

  useEffect(() => {
    const summary = resolveOrcaActivitySummary(options.orcaStatus)
    if (summary.busy) {
      if (!prevOrcaBusyRef.current) setOrcaElapsedSeconds(0)
      lastKnownOrcaCountRef.current = summary.count
      if (options.orcaQuickCardOpen && options.barWindowVisible && !orcaStopwatchTimerRef.current) {
        orcaStopwatchTimerRef.current = setInterval(() => {
          if (!disposedRef.current) setOrcaElapsedSeconds((prev) => prev + 1)
        }, 1000)
      } else if ((!options.orcaQuickCardOpen || !options.barWindowVisible) && orcaStopwatchTimerRef.current) {
        clearInterval(orcaStopwatchTimerRef.current)
        orcaStopwatchTimerRef.current = undefined
      }
    } else {
      if (orcaStopwatchTimerRef.current) {
        clearInterval(orcaStopwatchTimerRef.current)
        orcaStopwatchTimerRef.current = undefined
      }
      if (
        prevOrcaBusyRef.current &&
        livingEnabledRef.current &&
        !optsRef.current.expanded &&
        !optsRef.current.tucked
      ) {
        optsRef.current.setOrcaQuickCardOpen(false)
        triggerOrcaDoneReceipt(
          lastKnownOrcaCountRef.current > 1
            ? `${lastKnownOrcaCountRef.current} 项后台任务已收工`
            : '后台任务已收工'
        )
      }
      setOrcaElapsedSeconds(0)
    }
    prevOrcaBusyRef.current = summary.busy
  }, [options.orcaStatus, options.orcaQuickCardOpen, options.barWindowVisible, triggerOrcaDoneReceipt])

  useEffect(() => {
    if (options.expanded || options.tucked) {
      options.setOrcaQuickCardOpen(false)
      clearLivingReceipt()
      spShiftXRef.current.x = 0
      spShiftXRef.current.v = 0
      spShiftXRef.current.target = 0
      syncMainMotionTransform(0)
    }
  }, [options.expanded, options.tucked, clearLivingReceipt, syncMainMotionTransform])

  // 减弱动画模式下仅清零位移弹簧，不误清已触发的复制微回执。
  useEffect(() => {
    if (options.motionReduced) {
      spShiftXRef.current.x = 0
      spShiftXRef.current.v = 0
      spShiftXRef.current.target = 0
      syncMainMotionTransform(0)
    }
  }, [options.motionReduced, syncMainMotionTransform])

  useEffect(() => {
    clearInterval(sitePollTimerRef.current)
    sitePollTimerRef.current = undefined
    if (!livingEnabled || options.expanded || options.tucked || !options.barWindowVisible) {
      return
    }
    const poll = async () => {
      if (disposedRef.current || document.hidden) return
      try {
        const next = (await invokeHost<ActiveSiteExitContext | null>('flclash_get_active_site_context')) ?? null
        if (disposedRef.current) return
        const prev = optsRef.current.activeSiteExit
        const unchanged =
          prev === next ||
          (prev !== null &&
            next !== null &&
            prev.domain === next.domain &&
            prev.label === next.label &&
            prev.currentTarget === next.currentTarget &&
            prev.configuredTarget === next.configuredTarget &&
            prev.browser === next.browser &&
            prev.availableTargets.length === next.availableTargets.length &&
            prev.availableTargets.every((item, idx) => item === next.availableTargets[idx]))
        if (!unchanged) {
          optsRef.current.setActiveSiteExit(next)
        }
      } catch {
        // FlClash 未运行时静默忽略
      }
    }
    void poll()
    sitePollTimerRef.current = setInterval(() => {
      void poll()
    }, 6000)
    return () => {
      clearInterval(sitePollTimerRef.current)
      sitePollTimerRef.current = undefined
    }
  }, [livingEnabled, options.expanded, options.tucked, options.barWindowVisible])

  useEffect(() => {
    disposedRef.current = false
    const unlisteners: Array<() => void> = []

    void invokeHost<SystemAudioOverview>('get_system_audio_state')
      .then((overview) => {
        if (disposedRef.current) return
        systemVolumeRef.current = overview.volume
        audioMutedRef.current = overview.muted
        setSystemVolume(overview.volume)
        setAudioMuted(overview.muted)
        setAppleSpringTarget(spVolFillRef.current, overview.muted ? 0 : overview.volume, true)
        setVolFill(spVolFillRef.current.x)
      })
      .catch(() => {})

    const listen = <T,>(event: string, cb: (payload: T) => void) => {
      void listenHost<T>(event, cb)
        .then((off) => {
          if (disposedRef.current) off()
          else unlisteners.push(off)
        })
        .catch(() => {})
    }

    listen<SystemVolumeFeedbackPayload>('island-volume-feedback', (payload) => {
      if (disposedRef.current || !livingEnabledRef.current) return
      const dir =
        payload.volume > systemVolumeRef.current
          ? 1
          : payload.volume < systemVolumeRef.current
            ? -1
            : 0
      triggerVolumeReceipt(payload.volume, payload.muted, dir)
    })

    listen<{ volume: number; muted: boolean }>('takeover-volume-feedback', (payload) => {
      if (disposedRef.current || !payload) return
      const dir =
        payload.volume > systemVolumeRef.current
          ? 1
          : payload.volume < systemVolumeRef.current
            ? -1
            : 0
      triggerVolumeReceipt(payload.volume, payload.muted, dir, {
        durationMs: 1800,
        fromTakeover: true
      })
    })

    listen<AudioPlaybackPayload>('island-audio-playback', (payload) => {
      if (disposedRef.current) return
      audioMutedRef.current = Boolean(payload.muted)
      setAudioMuted(Boolean(payload.muted))
    })

    listen<CopyFeedbackPayload>('island-copy-feedback', (payload) => {
      if (disposedRef.current || !payload) return
      optsRef.current.onClearQuickOcr?.()
      optsRef.current.onClearFeedback?.()
      showLivingReceipt(
        {
          kind: 'copy',
          key: `copy-${Date.now()}-${++receiptSeqRef.current}`,
          charCount: Number.isFinite(payload.charCount) ? payload.charCount : 0,
          isUrl: Boolean(payload.isUrl),
          preview: typeof payload.preview === 'string' ? payload.preview : '',
          lockedWidth: resolveCopyLockedWidth()
        },
        1650
      )
    })

    // 始终接收后台按需探测推送的高速下载应用快照（不受日常微动开关限制）
    listen<FlClashActiveDownloadsSnapshot>('flclash-active-downloads', (payload) => {
      if (disposedRef.current || !payload) return
      applyActiveDownloadsSnapshot(payload)
    })

    // 接收后台分流健康与请求报错事件：同步顶栏告警红点，并在首次严重异常跃迁时锁宽微回执提醒一次
    const handleHealthSnapshot = (payload: RoutingHealthSnapshot | null | undefined) => {
      if (disposedRef.current || !payload) return
      const prev = prevRoutingHealthRef.current
      prevRoutingHealthRef.current = payload
      applyRoutingHealthSnapshot(payload)
      const alert = evaluateCapsuleRoutingAlert(
        prev,
        payload,
        routingAlertCooldownRef.current,
        Date.now()
      )
      if (alert && livingEnabledRef.current && !optsRef.current.expanded && !optsRef.current.tucked) {
        showLivingReceipt(
          {
            kind: 'route-alert',
            key: `route-alert-${alert.signature}-${Date.now()}`,
            title: alert.title,
            subtitle: alert.subtitle,
            severity: alert.severity,
            lockedWidth: resolveCopyLockedWidth()
          },
          2400
        )
      }
    }

    listen<RoutingHealthSnapshot>('flclash-routing-health', handleHealthSnapshot)

    const initHealthTimer = setTimeout(() => {
      if (disposedRef.current) return
      void invokeHost<RoutingHealthSnapshot>('flclash_get_health', { forceRefresh: false })
        .then((snap) => handleHealthSnapshot(snap))
        .catch(() => {})
    }, 3000)

    registerOpenRoutingTrafficHandler(() => {
      requestRoutingSubTab('traffic')
      optsRef.current.onOpenRoutingPanel()
    })

    return () => {
      disposedRef.current = true
      registerOpenRoutingTrafficHandler(null)
      clearTimeout(initHealthTimer)
      clearReceiptTimer()
      clearTimeout(volInvokeTimerRef.current)
      clearTimeout(hoverLeaveQuickCardTimerRef.current)
      clearInterval(orcaStopwatchTimerRef.current)
      clearInterval(sitePollTimerRef.current)
      if (physicsRafRef.current) {
        window.cancelAnimationFrame(physicsRafRef.current)
        physicsRafRef.current = 0
      }
      for (const off of unlisteners) off()
      syncMainMotionTransform(0)
    }
  }, [clearReceiptTimer, ensurePhysicsRaf, resolveCopyLockedWidth, showLivingReceipt, syncMainMotionTransform, triggerVolumeReceipt])

  return {
    livingEnabled,
    audioMuted,
    systemVolume,
    orcaElapsedSeconds,
    orcaStopwatchText,
    volumePercentText,
    cyclingSiteExit,
    stretchX: 1,
    volFill,
    volumeDragging,
    quickCardPullY,
    quickCardDragging,
    triggerVolumeReceipt,
    triggerTakeoverNotificationReceipt,
    triggerCopyReceipt,
    triggerMailCodeCopiedReceipt,
    triggerRouteReceipt,
    triggerOrcaDoneReceipt,
    triggerPeripheralReceipt,
    clearLivingReceipt,
    adjustMasterVolumeByStep,
    onVolumeTrackPointerDown,
    onVolumeTrackPointerMove,
    onVolumeTrackPointerUp,
    toggleOrcaQuickCard,
    closeOrcaQuickCard,
    onQuickCardHoverEnter,
    onQuickCardHoverLeave,
    onQuickCardDragStart,
    onQuickCardDragMove,
    onQuickCardDragEnd,
    handleCycleSiteExit,
    onFocusOrca: options.onFocusOrca,
    onOpenQuestionCard: options.onOpenQuestionCard
  }
}
