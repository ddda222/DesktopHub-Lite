/**
 * useCapsuleEdgeProgress — 灵动岛收起态「沿边发丝进度环」状态与纯 CSS 合成层倒计时配置 Hook。
 * - 零顶层 rAF setState：仅在事件到达、更新或超时结束时更新一次状态；
 * - 连续倒计时交由子组件 CapsuleEdgeProgress 通过纯 CSS @keyframes (transform: scaleX) 在合成层驱动。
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

/** 下发给 CapsuleEdgeProgress 的纯 CSS 倒计时规格（零 JS 逐帧轮询）。 */
export interface EdgeProgressCountdownSpec {
  key: string
  startedAt: number
  durationMs: number
  initialRatio: number
  paused: boolean
}

interface ReceiptCountdownAnchor {
  key: string
  kind: 'info' | 'success' | 'error'
  startedAt: number
  durationMs: number
}

interface PulseCountdownAnchor {
  key: string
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
    const key = `pulse:${activePulseBanner.id}:${activePulseBanner.updatedAt}:${activePulseBanner.paused ? 'p' : 'r'}:${Math.round(activePulseBanner.remainingMs)}`
    if (pulseAnchorRef.current?.key !== key) {
      setPulseAnchor({
        key,
        remainingMs: activePulseBanner.remainingMs,
        syncedAt: stamp,
        paused: activePulseBanner.paused
      })
    }
  }, [
    activePulseBanner?.id,
    activePulseBanner?.updatedAt,
    activePulseBanner?.remainingMs,
    activePulseBanner?.paused,
    activePulseBanner?.phase
  ])

  // 单次到期定时器：回执结束时清零一次状态（绝不启动每帧 rAF 循环）
  useEffect(() => {
    if (!receiptAnchor || expanded || !revealed || !barWindowVisible || liquidChargeActive) {
      return
    }
    const elapsed = Math.max(0, nowStamp() - receiptAnchor.startedAt)
    const waitMs = Math.max(0, receiptAnchor.durationMs - elapsed)
    const timer = window.setTimeout(() => {
      setReceiptAnchor((cur) => (cur?.key === receiptAnchor.key ? null : cur))
    }, waitMs)
    return () => window.clearTimeout(timer)
  }, [receiptAnchor, expanded, revealed, barWindowVisible, liquidChargeActive])

  // 单次到期定时器：通知脉冲倒计时结束时清零一次状态
  useEffect(() => {
    if (
      !pulseAnchor ||
      pulseAnchor.paused ||
      suppressNotificationPulse ||
      expanded ||
      !revealed ||
      !barWindowVisible ||
      liquidChargeActive
    ) {
      return
    }
    const waitMs = Math.max(0, pulseAnchor.remainingMs)
    const timer = window.setTimeout(() => {
      setPulseAnchor((cur) => (cur?.key === pulseAnchor.key ? null : cur))
    }, waitMs)
    return () => window.clearTimeout(timer)
  }, [
    pulseAnchor,
    suppressNotificationPulse,
    expanded,
    revealed,
    barWindowVisible,
    liquidChargeActive
  ])

  const edgeProgressState = useMemo(() => {
    const receipt = receiptAnchor
      ? {
          active: true,
          kind: receiptAnchor.kind,
          remainingMs: receiptAnchor.durationMs,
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
            remainingMs: pulseAnchor.remainingMs,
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
    receiptAnchor,
    pulseAnchor,
    activePulseBanner,
    suppressNotificationPulse,
    expanded,
    revealed,
    liquidChargeActive,
    translationLoading,
    translationStatus,
    translationAskStatus,
    translationPending,
    explicitProgress
  ])

  const countdown = useMemo<EdgeProgressCountdownSpec | null>(() => {
    if (!edgeProgressState.active || edgeProgressState.indeterminate) return null
    if (receiptAnchor) {
      return {
        key: receiptAnchor.key,
        startedAt: receiptAnchor.startedAt,
        durationMs: receiptAnchor.durationMs,
        initialRatio: 1,
        paused: false
      }
    }
    if (!suppressNotificationPulse && pulseAnchor && activePulseBanner && pulseAnchor.remainingMs > 0) {
      return {
        key: pulseAnchor.key,
        startedAt: pulseAnchor.syncedAt,
        durationMs: pulseAnchor.remainingMs,
        initialRatio: Math.max(0, Math.min(1, pulseAnchor.remainingMs / GOLDEN_PULSE_MS)),
        paused: pulseAnchor.paused
      }
    }
    return null
  }, [
    edgeProgressState.active,
    edgeProgressState.indeterminate,
    receiptAnchor,
    suppressNotificationPulse,
    pulseAnchor,
    activePulseBanner
  ])

  return {
    resolvedTheme,
    edgeProgressState,
    countdown
  }
}
