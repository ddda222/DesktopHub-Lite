/**
 * useCapsuleEdgeProgress — 灵动岛收起态「整岛外轮廓沿边进度环」状态与倒计时 rAF Hook。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useHubStore, type CapsuleReceipt } from '@/store'
import {
  resolveEdgeProgress,
  resolveEdgeProgressTheme,
  type EdgeProgressExplicitInput
} from '../edgeProgress'
import type { IslandVariant } from '../motion/LiquidSkin'
import { GOLDEN_PULSE_MS, type NotificationPulseItem } from '../notificationPulse'
import type { CapsuleStatusView } from './useCapsuleTelemetry'

export interface UseCapsuleEdgeProgressOptions {
  expanded: boolean
  revealed: boolean
  barWindowVisible?: boolean
  variant: IslandVariant
  motionReduced: boolean
  liquidChargeActive: boolean
  capsuleReceipt: CapsuleReceipt | null
  capsuleStatus: CapsuleStatusView
  activePulseBanner: NotificationPulseItem | null
  /** 开启纳米微粒时抑制旧版全圈青绿/琥珀通知脉冲描边，避免双重描边冲突 */
  suppressNotificationPulse?: boolean
  explicitProgress?: EdgeProgressExplicitInput | null
}

interface ReceiptCountdownAnchor {
  key: string
  kind: 'info' | 'success' | 'error'
  startedAt: number
  durationMs: number
}

interface PulseCountdownAnchor {
  remainingMs: number
  syncedAt: number
  paused: boolean
}

function nowStamp(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

export function useCapsuleEdgeProgress(options: UseCapsuleEdgeProgressOptions) {
  const {
    expanded,
    revealed,
    barWindowVisible = true,
    variant,
    motionReduced,
    liquidChargeActive,
    capsuleReceipt,
    capsuleStatus,
    activePulseBanner,
    suppressNotificationPulse = false,
    explicitProgress = null
  } = options

  const storeReceipt = useHubStore((s) => s.capsuleReceipt)
  const translationStatus = useHubStore((s) => s.translation.status)
  const translationAskStatus = useHubStore((s) => s.translation.askStatus)
  const translationPending = useHubStore((s) => s.ui.translationPending)

  const [receiptAnchor, setReceiptAnchor] = useState<ReceiptCountdownAnchor | null>(null)
  const [pulseAnchor, setPulseAnchor] = useState<PulseCountdownAnchor | null>(null)
  const [nowMs, setNowMs] = useState(() => nowStamp())

  const receiptAnchorRef = useRef(receiptAnchor)
  receiptAnchorRef.current = receiptAnchor
  const pulseAnchorRef = useRef(pulseAnchor)
  pulseAnchorRef.current = pulseAnchor

  const resolvedTheme = useMemo(
    () => resolveEdgeProgressTheme('light', variant, false),
    [variant]
  )

  const translationLoading = Boolean(
    translationStatus === 'loading' ||
    translationAskStatus === 'loading' ||
    translationPending > 0
  )

  const effectiveReceipt = capsuleReceipt ?? storeReceipt

  useEffect(() => {
    const stamp = nowStamp()
    if (effectiveReceipt) {
      const key = `receipt:${effectiveReceipt.id}:${effectiveReceipt.kind}:${effectiveReceipt.text}`
      if (receiptAnchorRef.current?.key !== key) {
        setNowMs(stamp)
        setReceiptAnchor({
          key,
          kind: effectiveReceipt.kind,
          startedAt: stamp,
          durationMs: effectiveReceipt.kind === 'error' ? 2800 : 1600
        })
      }
      return
    }
    if (capsuleStatus.kind === 'feedback') {
      const kind: 'error' | 'success' = capsuleStatus.icon === 'info' ? 'error' : 'success'
      const key = `feedback:${kind}:${capsuleStatus.text}`
      if (receiptAnchorRef.current?.key !== key) {
        setNowMs(stamp)
        setReceiptAnchor({
          key,
          kind,
          startedAt: stamp,
          durationMs: kind === 'error' ? 3400 : 2400
        })
      }
      return
    }
    setReceiptAnchor(null)
  }, [effectiveReceipt, capsuleStatus.kind, capsuleStatus.text, capsuleStatus.icon])

  useEffect(() => {
    if (!activePulseBanner || activePulseBanner.phase !== 'pulse') {
      setPulseAnchor(null)
      return
    }
    const stamp = nowStamp()
    setNowMs(stamp)
    setPulseAnchor({
      remainingMs: activePulseBanner.remainingMs,
      syncedAt: stamp,
      paused: activePulseBanner.paused
    })
  }, [
    activePulseBanner?.id,
    activePulseBanner?.updatedAt,
    activePulseBanner?.remainingMs,
    activePulseBanner?.paused,
    activePulseBanner?.phase
  ])

  const needsCountdownRaf =
    !expanded &&
    revealed &&
    barWindowVisible &&
    !liquidChargeActive &&
    !motionReduced &&
    Boolean(receiptAnchor || (!translationLoading && pulseAnchor && !pulseAnchor.paused))

  useEffect(() => {
    if (!needsCountdownRaf) return
    let rafId = 0

    const stop = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId)
        rafId = 0
      }
    }

    const tick = () => {
      rafId = 0
      if (document.hidden) return
      const stamp = nowStamp()
      setNowMs(stamp)
      const r = receiptAnchorRef.current
      const receiptAlive = r ? stamp - r.startedAt < r.durationMs : false
      const p = pulseAnchorRef.current
      const pulseAlive = p && !p.paused ? stamp - p.syncedAt < p.remainingMs : false
      if (receiptAlive || (!translationLoading && pulseAlive)) {
        rafId = window.requestAnimationFrame(tick)
      }
    }

    const syncLoop = () => {
      if (document.hidden) {
        stop()
        return
      }
      if (!rafId) {
        setNowMs(nowStamp())
        rafId = window.requestAnimationFrame(tick)
      }
    }

    document.addEventListener('visibilitychange', syncLoop)
    syncLoop()
    return () => {
      stop()
      document.removeEventListener('visibilitychange', syncLoop)
    }
  }, [needsCountdownRaf, translationLoading])

  const edgeProgressState = useMemo(() => {
    const now = nowMs
    const receipt = receiptAnchor
      ? {
          active: true,
          kind: receiptAnchor.kind,
          remainingMs: motionReduced
            ? receiptAnchor.durationMs
            : Math.max(0, receiptAnchor.durationMs - Math.max(0, now - receiptAnchor.startedAt)),
          durationMs: receiptAnchor.durationMs
        }
      : null

    const notificationPulse =
      !suppressNotificationPulse && pulseAnchor && activePulseBanner
        ? {
            active: true,
            phase: activePulseBanner.phase,
            tone: activePulseBanner.tone,
            paused: pulseAnchor.paused,
            remainingMs:
              pulseAnchor.paused || motionReduced
                ? pulseAnchor.remainingMs
                : Math.max(0, pulseAnchor.remainingMs - Math.max(0, now - pulseAnchor.syncedAt)),
            totalMs: GOLDEN_PULSE_MS
          }
        : null

    return resolveEdgeProgress({
      expanded,
      revealed,
      liquidChargeActive,
      receipt,
      translation: {
        loading: translationLoading,
        status: translationStatus,
        askStatus: translationAskStatus,
        pendingCount: translationPending
      },
      notificationPulse,
      explicitProgress
    })
  }, [
    nowMs,
    receiptAnchor,
    pulseAnchor,
    activePulseBanner,
    suppressNotificationPulse,
    motionReduced,
    expanded,
    revealed,
    liquidChargeActive,
    translationLoading,
    translationStatus,
    translationAskStatus,
    translationPending,
    explicitProgress
  ])

  return {
    resolvedTheme,
    edgeProgressState
  }
}
