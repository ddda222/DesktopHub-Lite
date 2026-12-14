/**
 * useCapsuleEdgeProgress — 灵动岛收起态「整岛外轮廓沿边进度环」状态与倒计时 rAF Composable。
 *
 * 从 IslandCapsuleBar 抽离并提升至 IslandEntry 宿主层，使 CapsuleEdgeProgress
 * 得以挂载于外层 `.island`（floating/notch）与 `.island-top-shell`（split）同级，
 * 完整贴合整颗灵动岛外轮廓（含 G1 耳翼弯弧与底边），彻底根治此前半截绿药丸割裂问题。
 */
import { computed, onBeforeUnmount, onMounted, shallowRef, watch, type ComputedRef, type Ref } from 'vue'
import { activeThemeMode } from '@/lib/themeMotion'
import { state, type CapsuleReceipt } from '@/store'
import {
  resolveEdgeProgress,
  resolveEdgeProgressTheme,
  type EdgeProgressExplicitInput
} from '../edgeProgress'
import type { IslandVariant } from '../motion/LiquidSkin.vue'
import { GOLDEN_PULSE_MS, type NotificationPulseItem } from '../notificationPulse'
import type { CapsuleStatusView } from './useCapsuleTelemetry'

export interface UseCapsuleEdgeProgressOptions {
  expanded: ComputedRef<boolean>
  revealed: ComputedRef<boolean>
  variant: Ref<IslandVariant>
  motionReduced: ComputedRef<boolean>
  liquidChargeActive: ComputedRef<boolean>
  capsuleReceipt: ComputedRef<CapsuleReceipt | null>
  capsuleStatus: ComputedRef<CapsuleStatusView>
  activePulseBanner: ComputedRef<NotificationPulseItem | null>
  explicitProgress?: ComputedRef<EdgeProgressExplicitInput | null>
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
    variant,
    motionReduced,
    liquidChargeActive,
    capsuleReceipt,
    capsuleStatus,
    activePulseBanner,
    explicitProgress
  } = options

  const receiptAnchor = shallowRef<ReceiptCountdownAnchor | null>(null)
  const pulseAnchor = shallowRef<PulseCountdownAnchor | null>(null)
  const nowMs = shallowRef(nowStamp())

  let countdownRafId = 0

  const resolvedTheme = computed(() => {
    const prefersDark =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
        : true
    return resolveEdgeProgressTheme(activeThemeMode.value || state.settings.theme, variant.value, prefersDark)
  })

  const translationLoading = computed(() => {
    const tr = state.translation as typeof state.translation & { loading?: boolean }
    return Boolean(
      tr.loading ||
      tr.status === 'loading' ||
      tr.askStatus === 'loading' ||
      state.ui.translationPending > 0
    )
  })

  // 同步跟踪传统瞬态回执与胶囊反馈倒计时起止时刻
  watch(
    [
      () => capsuleReceipt.value ?? state.capsuleReceipt,
      () => capsuleStatus.value.kind,
      () => capsuleStatus.value.text,
      () => capsuleStatus.value.icon
    ],
    ([receipt, statusKind, statusText, statusIcon]) => {
      const stamp = nowStamp()
      if (receipt) {
        const key = `receipt:${receipt.id}:${receipt.kind}:${receipt.text}`
        if (receiptAnchor.value?.key !== key) {
          nowMs.value = stamp
          receiptAnchor.value = {
            key,
            kind: receipt.kind,
            startedAt: stamp,
            durationMs: receipt.kind === 'error' ? 2800 : 1600
          }
        }
        return
      }
      if (statusKind === 'feedback') {
        const kind: 'error' | 'success' = statusIcon === 'info' ? 'error' : 'success'
        const key = `feedback:${kind}:${statusText}`
        if (receiptAnchor.value?.key !== key) {
          nowMs.value = stamp
          receiptAnchor.value = {
            key,
            kind,
            startedAt: stamp,
            durationMs: kind === 'error' ? 3400 : 2400
          }
        }
        return
      }
      receiptAnchor.value = null
    },
    { immediate: true, flush: 'sync' }
  )

  // 同步跟踪 6.18 秒黄金通知脉冲剩余倒计时，悬停暂停期间保持静态不走表
  watch(
    [
      () => activePulseBanner.value?.id,
      () => activePulseBanner.value?.updatedAt,
      () => activePulseBanner.value?.remainingMs,
      () => activePulseBanner.value?.paused,
      () => activePulseBanner.value?.phase
    ],
    () => {
      const banner = activePulseBanner.value
      if (!banner || banner.phase !== 'pulse') {
        pulseAnchor.value = null
        return
      }
      const stamp = nowStamp()
      nowMs.value = stamp
      pulseAnchor.value = {
        remainingMs: banner.remainingMs,
        syncedAt: stamp,
        paused: banner.paused
      }
    },
    { immediate: true, flush: 'sync' }
  )

  const needsCountdownRaf = computed(() => {
    if (expanded.value || !revealed.value || liquidChargeActive.value || motionReduced.value) {
      return false
    }
    if (receiptAnchor.value) return true
    if (!translationLoading.value && pulseAnchor.value && !pulseAnchor.value.paused) {
      return true
    }
    return false
  })

  function stopCountdownRaf(): void {
    if (countdownRafId && typeof window !== 'undefined') {
      window.cancelAnimationFrame(countdownRafId)
    }
    countdownRafId = 0
  }

  function tickCountdown(): void {
    countdownRafId = 0
    if (!needsCountdownRaf.value || (typeof document !== 'undefined' && document.hidden)) {
      return
    }
    const stamp = nowStamp()
    nowMs.value = stamp
    const receipt = receiptAnchor.value
    const receiptAlive = receipt ? stamp - receipt.startedAt < receipt.durationMs : false
    const pulse = pulseAnchor.value
    const pulseAlive = pulse && !pulse.paused ? stamp - pulse.syncedAt < pulse.remainingMs : false
    if (receiptAlive || (!translationLoading.value && pulseAlive)) {
      countdownRafId = window.requestAnimationFrame(tickCountdown)
    }
  }

  function syncCountdownLoop(): void {
    if (!needsCountdownRaf.value || (typeof document !== 'undefined' && document.hidden)) {
      stopCountdownRaf()
      return
    }
    if (!countdownRafId && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      nowMs.value = nowStamp()
      countdownRafId = window.requestAnimationFrame(tickCountdown)
    }
  }

  watch(needsCountdownRaf, syncCountdownLoop, { immediate: true, flush: 'post' })

  const edgeProgressState = computed(() => {
    const now = nowMs.value
    const rAnchor = receiptAnchor.value
    const receipt = rAnchor
      ? {
          active: true,
          kind: rAnchor.kind,
          remainingMs: motionReduced.value
            ? rAnchor.durationMs
            : Math.max(0, rAnchor.durationMs - Math.max(0, now - rAnchor.startedAt)),
          durationMs: rAnchor.durationMs
        }
      : null

    const pAnchor = pulseAnchor.value
    const banner = activePulseBanner.value
    const notificationPulse =
      pAnchor && banner
        ? {
            active: true,
            phase: banner.phase,
            tone: banner.tone,
            paused: pAnchor.paused,
            remainingMs:
              pAnchor.paused || motionReduced.value
                ? pAnchor.remainingMs
                : Math.max(0, pAnchor.remainingMs - Math.max(0, now - pAnchor.syncedAt)),
            totalMs: GOLDEN_PULSE_MS
          }
        : null

    return resolveEdgeProgress({
      expanded: expanded.value,
      revealed: revealed.value,
      liquidChargeActive: liquidChargeActive.value,
      receipt,
      translation: {
        loading: translationLoading.value,
        status: state.translation.status,
        askStatus: state.translation.askStatus,
        pendingCount: state.ui.translationPending
      },
      notificationPulse,
      explicitProgress: explicitProgress?.value ?? null
    })
  })

  onMounted(() => {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', syncCountdownLoop)
    }
    syncCountdownLoop()
  })

  onBeforeUnmount(() => {
    stopCountdownRaf()
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', syncCountdownLoop)
    }
  })

  return {
    resolvedTheme,
    edgeProgressState
  }
}
