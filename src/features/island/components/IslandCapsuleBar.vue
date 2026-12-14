<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import GsapPresence from '@/components/GsapPresence.vue'
import Icon from '@/components/Icon.vue'
import type { MailNotice } from '@/features/mail/mail'
import type { TaskState } from '@/features/pack/useTaskRunner'
import type { OrcaAccountItem } from '@/lib/desktop/desktop'
import { vGsapPress } from '@/lib/gsapMotion'
import type { GsapPose, GsapTransitionSpec } from '@/lib/motionPresets'
import { activeThemeMode } from '@/lib/themeMotion'
import { state, type CapsuleReceipt } from '@/store'
import CapsuleMorphGlyph from '../CapsuleMorphGlyph.vue'
import OrcaAccountRing from '../OrcaAccountRing.vue'
import TelemetryCapsuleReadout from '../TelemetryCapsuleReadout.vue'
import {
  resolveEdgeProgress,
  resolveEdgeProgressTheme,
  type EdgeProgressExplicitInput
} from '../edgeProgress'
import type { IslandVariant } from '../motion/LiquidSkin.vue'
import { GOLDEN_PULSE_MS, type NotificationPulseItem } from '../notificationPulse'
import type { TelemetryReadout, TelemetryStyle } from '../telemetryReadout'
import type { CapsuleBadgeItem, CapsuleStatusView } from '../composables/useCapsuleTelemetry'
import type { QuickImageOcrPayload } from '../composables/useIslandInteraction'
import type { ActiveSiteExitContext, LivingReceipt, RimGlowMode } from '../livingMotion'
import CapsuleEdgeProgress from './CapsuleEdgeProgress.vue'
import MorphIconSwap from './MorphIconSwap.vue'
import OdometerText from './OdometerText.vue'

const props = defineProps<{
  expanded: boolean
  revealed: boolean
  telemetry: boolean
  variant: IslandVariant
  motionReduced: boolean
  /** 收起态横向液态充能水波激活时隐藏默认胶囊文字，由液态层双层反色文字承接，避免重影 */
  liquidChargeActive?: boolean
  /** 胶囊瞬态回执（普通/成功 1600ms，错误 2800ms），供收起态区分布局与信息图标描边动画 */
  capsuleReceipt?: CapsuleReceipt | null
  /** 展开态顶部内联回执激活时隐去抓手横线，避免重叠 */
  hasExpandedReceipt?: boolean
  isNoticeStatus: boolean
  capsuleStatus: CapsuleStatusView
  blockingApprovalTitle: string | null
  telemetryReadout: TelemetryReadout | null
  telemetryStyle: TelemetryStyle
  questionPromptCount: number
  activePulseBanner: NotificationPulseItem | null
  silentPulseBadge: NotificationPulseItem | null
  runTaskStage: TaskState['stage']
  runProgress: number | null
  runPercentText: string
  neonSign: string
  showOrcaAccountRing: boolean
  orcaAccountCardOpen: boolean
  activeOrcaAccount: OrcaAccountItem | null
  standbyOrcaAccount: OrcaAccountItem | null
  switchingOrcaAccountId: string | null
  capsuleBadges: CapsuleBadgeItem[]
  showQuickOcr: boolean
  quickOcrClip: QuickImageOcrPayload | null
  showQuickCode: boolean
  quickMailCode: MailNotice | null
  copyingQuickCode: boolean
  pillTransition: GsapTransitionSpec
  actionTapPose?: GsapPose
  /** 同步绑定胶囊文本容器 DOM 引用，供宽度与文本切场动画使用。 */
  bindCapsuleTextEl: (el: HTMLElement | null) => void
  /** 同步绑定胶囊状态标签 DOM 引用，供 ScrambleText 动效使用。 */
  bindCapsuleStatusLabelEl: (el: HTMLElement | null) => void
  /** 同步绑定验证码文本 DOM 引用，供 ScrambleText 动效使用。 */
  bindQuickCodeTextEl: (el: HTMLElement | null) => void
  /** 可选外部显式进度源扩展口（供番茄钟/下载/媒体进度接入）。 */
  explicitProgress?: EdgeProgressExplicitInput | null
  /** 四维日常生命感：收起态原地瞬态微回执（音量/复制/分流/任务完成/外设） */
  livingReceipt?: LivingReceipt | null
  /** 当前收起态锁定的胶囊逻辑宽度（用于窄胶囊内自适应隐藏辅助标签防溢出） */
  capsuleWidth?: number
  /** 音量条是否正在被用户 1:1 拖拽（拖拽期间暂停底缘静默倒计时微线） */
  volumeDragging?: boolean
  /** 音量条弹簧填充值 0..100 */
  volumeFillPercent?: number
  /** 音量等宽滚轮显示字符串（如 64%） */
  volumePercentText?: string
  /** 主胶囊内紧凑眨眼 Orca 小机器人图标（不遮挡原有 CPU/GPU/内存遥测，点击展开任务速览微卡） */
  showInlineOrcaBot?: boolean
  /** Orca 任务速览微卡当前是否展开（用于给小机器人按钮提供克制激活态与再次点击收起语义） */
  orcaQuickCardOpen?: boolean
  orcaWaiting?: boolean
  orcaCount?: number
  /** 浏览器重点站点出口标签（联动 FlClash 分流） */
  showSiteExitChip?: boolean
  activeSiteExit?: ActiveSiteExitContext | null
  /** 主胶囊内紧凑 4 柱音频声波小图标 */
  showInlineAudioEqualizer?: boolean
  audioMuted?: boolean
  eqScales?: readonly [number, number, number, number]
  /** 底缘余光模式 */
  rimGlowMode?: RimGlowMode
}>()

const emit = defineEmits<{
  beginWindowDrag: [event: PointerEvent]
  activateCapsule: [event: MouseEvent]
  orcaRingHoverEnter: []
  orcaRingHoverLeave: []
  toggleOrcaAccountCard: []
  focusOrcaFromBadge: []
  pulseBadgeAction: []
  quickOcrHoverEnter: []
  quickOcrHoverLeave: []
  triggerQuickImageOcr: []
  triggerQuickImagePin: []
  clearQuickOcr: []
  copyQuickMailCode: []
  volumeTrackPointerDown: [event: PointerEvent]
  volumeTrackPointerMove: [event: PointerEvent]
  volumeTrackPointerUp: [event: PointerEvent]
  toggleAudioMute: []
  cycleSiteExit: []
  openOrcaQuickCard: []
}>()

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

const receiptAnchor = shallowRef<ReceiptCountdownAnchor | null>(null)
const pulseAnchor = shallowRef<PulseCountdownAnchor | null>(null)
const nowMs = shallowRef(nowStamp())

let countdownRafId = 0

const resolvedTheme = computed(() => {
  const prefersDark =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : true
  return resolveEdgeProgressTheme(activeThemeMode.value || state.settings.theme, props.variant, prefersDark)
})

const hasLivingReceipt = computed(() => !props.expanded && Boolean(props.livingReceipt))
const compactVolumeReceipt = computed(() => (props.capsuleWidth ?? 280) < 252)
const showCopyPreview = computed(() => (props.capsuleWidth ?? 280) >= 204)
const isSpreadVariant = computed(() =>
  props.variant === 'mecha' ||
  props.variant === 'pixel' ||
  props.variant === 'blueprint' ||
  props.variant === 'neon'
)
const livingTimerKey = computed(() => {
  const r = props.livingReceipt
  if (!r) return 'none'
  if (r.kind === 'volume') return `vol-${r.muted ? 'm' : r.volume}`
  return r.key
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

// 同步跟踪瞬态回执与胶囊反馈倒计时起止时刻
watch(
  [
    () => props.capsuleReceipt ?? state.capsuleReceipt,
    () => props.capsuleStatus.kind,
    () => props.capsuleStatus.text,
    () => props.capsuleStatus.icon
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
    () => props.activePulseBanner?.id,
    () => props.activePulseBanner?.updatedAt,
    () => props.activePulseBanner?.remainingMs,
    () => props.activePulseBanner?.paused,
    () => props.activePulseBanner?.phase
  ],
  () => {
    const banner = props.activePulseBanner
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
  if (props.expanded || !props.revealed || props.liquidChargeActive || props.motionReduced) {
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
        remainingMs: props.motionReduced
          ? rAnchor.durationMs
          : Math.max(0, rAnchor.durationMs - Math.max(0, now - rAnchor.startedAt)),
        durationMs: rAnchor.durationMs
      }
    : null

  const pAnchor = pulseAnchor.value
  const banner = props.activePulseBanner
  const notificationPulse =
    pAnchor && banner
      ? {
          active: true,
          phase: banner.phase,
          tone: banner.tone,
          paused: pAnchor.paused,
          remainingMs:
            pAnchor.paused || props.motionReduced
              ? pAnchor.remainingMs
              : Math.max(0, pAnchor.remainingMs - Math.max(0, now - pAnchor.syncedAt)),
          totalMs: GOLDEN_PULSE_MS
        }
      : null

  return resolveEdgeProgress({
    expanded: props.expanded,
    revealed: props.revealed,
    liquidChargeActive: props.liquidChargeActive,
    receipt,
    translation: {
      loading: translationLoading.value,
      status: state.translation.status,
      askStatus: state.translation.askStatus,
      pendingCount: state.ui.translationPending
    },
    notificationPulse,
    explicitProgress: props.explicitProgress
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
</script>

<template>
  <div
    class="capsule-bar"
    :class="{
      'has-quick-code': showQuickOcr || showQuickCode,
      'has-expanded-receipt': expanded && hasExpandedReceipt
    }"
  >
    <button
      class="capsule"
      :class="[`edge-theme-${resolvedTheme}`, { 'has-feedback': !expanded && isNoticeStatus }]"
      type="button"
      :aria-expanded="expanded"
      :title="expanded ? undefined : (capsuleStatus.kind === 'telemetry' ? '单击展开 · 滚轮调音' : (capsuleStatus.tooltip || '单击展开 · 滚轮调音'))"
      :aria-label="blockingApprovalTitle !== null ? blockingApprovalTitle : `${capsuleStatus.ariaText || capsuleStatus.text}，${expanded ? '收起面板' : '展开面板'}`"
      :inert="!revealed"
      aria-description="按住拖动位置，单击展开或收起"
      @pointerdown.stop="emit('beginWindowDrag', $event)"
      @click="emit('activateCapsule', $event)"
    >
      <CapsuleEdgeProgress
        :state="edgeProgressState"
        :theme="resolvedTheme"
        :reduced="motionReduced"
        :visible="!expanded && revealed"
        :rim-glow-mode="rimGlowMode ?? 'none'"
      />
      <!-- 瞬态回执入场柔和掠光微扫：14% 语义柔光，360ms 丝滑掠过，零闪白 -->
      <span
        v-if="hasLivingReceipt && revealed && !motionReduced && livingReceipt"
        :key="`sheen-${livingReceipt.key}`"
        class="living-receipt-sheen"
        aria-hidden="true"
      />
      <!-- 瞬态回执底缘 1.5px 极细静默倒计时微线：纯 GPU scaleX 平滑缩至 0%，拖拽音量时暂停 -->
      <span
        v-if="hasLivingReceipt && revealed && livingReceipt"
        :key="`timer-${livingTimerKey}`"
        class="living-receipt-timer"
        :class="[`kind-${livingReceipt.kind}`, { 'is-paused': volumeDragging, 'is-reduced': motionReduced }]"
        aria-hidden="true"
      >
        <span
          class="living-receipt-timer-fill"
          :style="{ '--receipt-dur': `${Math.max(400, livingReceipt.durationMs ?? 1600)}ms` }"
        />
      </span>
      <span
        :ref="el => bindCapsuleTextEl(el as HTMLElement | null)"
        class="capsule-text"
        :class="{
          feedback: !expanded && (isNoticeStatus || Boolean(livingReceipt)),
          'is-transient': !expanded && (capsuleStatus.kind === 'quick-ocr' || capsuleStatus.kind === 'feedback' || Boolean(livingReceipt)),
          'is-copy-locked': !expanded && Boolean(livingReceipt),
          'is-liquid-charge-hidden': !expanded && liquidChargeActive
        }"
        aria-hidden="true"
      >
        <!-- 同槽双层重叠景深舞台（grid-area: 1 / 1）：彻底告别 v-if 硬切与 0px 宽跳，全程可随时打断 -->
        <span class="capsule-depth-stage" :class="{ 'has-living-receipt': hasLivingReceipt }">
          <!-- 第 1 层：常驻日常层（回执激活时整层轻推微糊退入景深，退场时同步对焦回弹归位） -->
          <span
            class="capsule-resting-layer"
            :class="{
              'is-recessed': hasLivingReceipt,
              'is-reduced': motionReduced,
              'is-spread': isSpreadVariant && !expanded,
              'is-quick-code': showQuickOcr || showQuickCode
            }"
            :aria-hidden="hasLivingReceipt"
          >
            <!-- 主胶囊内紧凑 4 柱动态声波图标：播放音频时平滑浮现，点击静音，停播 ~2.5s 自动收回 -->
            <GsapPresence
              :initial="motionReduced ? false : { opacity: 0, scale: 0.72 }"
              :animate="{ opacity: 1, scale: 1 }"
              :exit="motionReduced ? { opacity: 0 } : { opacity: 0, scale: 0.72 }"
              :transition="pillTransition"
            >
              <button
                v-if="!expanded && showInlineAudioEqualizer"
                key="inline-audio-eq"
                type="button"
                class="living-inline-eq-btn"
                :class="{ 'is-muted': audioMuted }"
                :title="audioMuted ? '已静音 · 点击恢复系统声音' : '正在播放音频 · 点击快速静音'"
                :aria-label="audioMuted ? '恢复系统音量' : '快速静音'"
                @pointerdown.stop
                @click.stop="emit('toggleAudioMute')"
              >
                <span class="living-inline-eq" :class="{ 'is-muted': audioMuted }" aria-hidden="true">
                  <span
                    v-for="(sc, idx) in (eqScales ?? [0.35, 0.72, 0.54, 0.42])"
                    :key="idx"
                    class="living-inline-eq-col"
                    :style="{ transform: `scaleY(${sc.toFixed(3)})` }"
                  />
                </span>
              </button>
            </GsapPresence>
            <span v-if="telemetry && !expanded" class="telemetry-led" :class="capsuleStatus.kind" />
            <span v-else-if="variant === 'mecha' && !expanded" class="mecha-badge">U·06</span>
            <span v-else-if="variant === 'pixel' && !expanded" class="pixel-hp">♥HP</span>
            <span v-else-if="variant === 'blueprint' && !expanded" class="bp-tag">图 01</span>
            <span v-else-if="variant === 'neon' && !expanded" class="neon-sign">{{ neonSign }}</span>
            <span
              class="capsule-label"
              :class="{
                'is-telemetry': capsuleStatus.kind === 'telemetry',
                'is-pulse': capsuleStatus.kind === 'pulse',
                'is-question': capsuleStatus.kind === 'question'
              }"
            >
              <TelemetryCapsuleReadout
                v-if="capsuleStatus.kind === 'telemetry' && telemetryReadout"
                :readout="telemetryReadout"
                :style-mode="telemetryStyle"
                :reduced="motionReduced"
              />
              <template v-else-if="capsuleStatus.kind === 'question' && capsuleStatus.projectName">
                <CapsuleMorphGlyph
                  kind="question"
                  :reduced="motionReduced"
                />
                <span class="capsule-prompt-dot" :class="{ 'is-reduced': motionReduced }" aria-hidden="true" />
                <strong class="capsule-project-name">{{ capsuleStatus.projectName }}</strong>
                <span class="capsule-sep" aria-hidden="true">·</span>
                <span class="capsule-prompt-tail">等待回答 · {{ questionPromptCount }}</span>
              </template>
              <template v-else-if="capsuleStatus.kind === 'pulse' && capsuleStatus.projectName">
                <CapsuleMorphGlyph
                  kind="pulse"
                  :error="activePulseBanner?.tone === 'warning'"
                  :reduced="motionReduced"
                />
                <strong class="capsule-project-name">{{ capsuleStatus.projectName }}</strong>
                <span class="capsule-sep" aria-hidden="true">·</span>
                <span class="capsule-pulse-status" :class="{ 'is-warn': activePulseBanner?.tone === 'warning' }">{{ capsuleStatus.statusLabel || '已完成' }}</span>
                <template v-if="capsuleStatus.oneLineSummary">
                  <span class="capsule-sep" aria-hidden="true">·</span>
                  <span class="capsule-pulse-summary">{{ capsuleStatus.oneLineSummary }}</span>
                </template>
              </template>
              <template v-else>
                <svg
                  v-if="capsuleStatus.kind === 'feedback' && capsuleReceipt?.kind === 'info' && capsuleReceipt.text === capsuleStatus.text"
                  class="capsule-receipt-info-svg"
                  :class="{ 'is-reduced': motionReduced }"
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <circle class="receipt-info-ring" cx="12" cy="12" r="9.2" />
                  <path class="receipt-info-stem" d="M12 11.2 V16" />
                  <circle cx="12" cy="8" r="1" fill="currentColor" stroke="none" />
                </svg>
                <CapsuleMorphGlyph
                  v-else-if="capsuleStatus.kind !== 'idle'"
                  :kind="capsuleStatus.kind"
                  :error="capsuleStatus.icon === 'info'"
                  :progress="runTaskStage === 'running' ? runProgress : null"
                  :reduced="motionReduced"
                />
                <span :ref="el => bindCapsuleStatusLabelEl(el as HTMLElement | null)" class="capsule-status-text">{{ capsuleStatus.text }}</span>
                <span v-if="runTaskStage === 'running' && runPercentText" class="capsule-pct">{{ runPercentText }}</span>
              </template>
            </span>
            <!-- 主胶囊内紧凑动态 Orca 小机器人图标：与 CPU/GPU/内存遥测和平共存绝不遮挡，点击展开/收起速览微卡 -->
            <button
              v-if="!expanded && showInlineOrcaBot"
              type="button"
              class="living-inline-orca-btn"
              :class="{ 'is-waiting': orcaWaiting, 'is-active': orcaQuickCardOpen }"
              :aria-expanded="Boolean(orcaQuickCardOpen)"
              :title="orcaQuickCardOpen ? 'Orca 任务速览已展开 · 再次点击收起' : (orcaWaiting ? `Orca 等你拍板 (${orcaCount || 1}) · 点击展开任务速览` : `Orca 正在后台运行 (${orcaCount || 1}) · 点击展开任务速览`)"
              :aria-label="orcaQuickCardOpen ? '收起 Orca 任务速览' : (orcaWaiting ? 'Orca 等待确认，点击展开任务速览' : 'Orca 后台运行中，点击展开任务速览')"
              @pointerdown.stop
              @click.stop="emit('openOrcaQuickCard')"
            >
              <MorphIconSwap
                kind="bot"
                :waiting="orcaWaiting"
                :size="18"
                bare
                :reduced="motionReduced"
              />
            </button>
            <!-- 浏览器重点站点出口轻标签（联动 FlClash 分流，点击快捷切出口并弹路径绘制回执） -->
            <button
              v-if="!expanded && showSiteExitChip && activeSiteExit"
              type="button"
              class="living-site-chip"
              :title="`当前前台站点 ${activeSiteExit.domain} 出口：${activeSiteExit.currentTarget}（点击快捷切换出口）`"
              @pointerdown.stop
              @click.stop="emit('cycleSiteExit')"
            >
              <span class="living-site-domain">{{ activeSiteExit.domain }}</span>
              <span class="living-site-exit">{{ activeSiteExit.currentTarget }}</span>
            </button>
            <!-- 纯 Orca 无头双账号剩余额度直读徽章：微环 + 清晰剩余百分比，点击/悬停展开岛内切号微卡 -->
            <span
              v-if="showOrcaAccountRing"
              class="orca-ring-trigger"
              :class="{ 'is-open': orcaAccountCardOpen }"
              role="button"
              tabindex="-1"
              :title="`Orca 账号：${activeOrcaAccount?.email || '托管账号'}${activeOrcaAccount?.quota.fiveHourPercent != null ? ` · 5h 剩 ${Math.max(0, Math.round(100 - activeOrcaAccount.quota.fiveHourPercent))}%` : ''}${activeOrcaAccount?.quota.sevenDayPercent != null ? ` · 7d 剩 ${Math.max(0, Math.round(100 - activeOrcaAccount.quota.sevenDayPercent))}%` : ''}（点击或悬停快速切号）`"
              @pointerdown.stop
              @pointerenter.stop="emit('orcaRingHoverEnter')"
              @pointerleave.stop="emit('orcaRingHoverLeave')"
              @click.stop="emit('toggleOrcaAccountCard')"
            >
              <OrcaAccountRing
                :primary="activeOrcaAccount"
                :secondary="standbyOrcaAccount"
                :switching="!!switchingOrcaAccountId"
                :active="orcaAccountCardOpen"
                :reduced="motionReduced"
                show-percent
              />
            </span>
            <!-- 右侧副舱微徽标：与时钟/微读数和平并存 -->
            <span v-if="capsuleBadges.length && !expanded" class="capsule-badges">
              <span
                v-for="badge in capsuleBadges"
                :key="badge.id"
                class="capsule-badge"
                :class="[
                  badge.tone ? `tone-${badge.tone}` : '',
                  {
                    'is-clickable': badge.action === 'focus-orca' || badge.action === 'pulse-badge',
                    'is-orca-indicator': !!badge.compactIndicator,
                    'is-reduced': motionReduced
                  }
                ]"
                :title="badge.title"
                :aria-label="badge.ariaLabel || badge.title"
                @pointerdown="badge.action ? $event.stopPropagation() : undefined"
                @click="badge.action === 'focus-orca' ? ($event.stopPropagation(), emit('focusOrcaFromBadge')) : badge.action === 'pulse-badge' ? ($event.stopPropagation(), emit('pulseBadgeAction')) : undefined"
              >
                <template v-if="badge.compactIndicator">
                  <span class="orca-indicator-core" aria-hidden="true">
                    <Icon :name="badge.icon" :size="12" />
                    <span class="orca-pulse-ring" />
                  </span>
                  <span v-if="badge.count && badge.count > 1" class="orca-indicator-count">{{ badge.count > 99 ? '99+' : badge.count }}</span>
                </template>
                <template v-else>
                  <Icon :name="badge.icon" :size="11" />{{ badge.text }}
                </template>
              </span>
            </span>
            <span v-if="variant === 'mecha' && !expanded && !capsuleBadges.length" class="mecha-ribs"><i /><i /><i /></span>
            <span v-else-if="variant === 'pixel' && !expanded && !capsuleBadges.length" class="pixel-lv">1UP</span>
            <span v-else-if="variant === 'blueprint' && !expanded && !capsuleBadges.length" class="bp-scale">1:1</span>
            <span v-else-if="variant === 'neon' && !expanded && !capsuleBadges.length" class="neon-hours">24H</span>
          </span>

          <!-- 第 2 层：瞬态回执层（与常驻层同格重叠过渡，入场从下方轻盈上浮对焦、退场向上微糊淡出，零黑屏空档） -->
          <Transition :name="motionReduced ? 'living-depth-reduced' : 'living-depth'">
            <span
              v-if="hasLivingReceipt && livingReceipt"
              :key="livingReceipt.key"
              class="capsule-receipt-layer"
              :class="[`kind-${livingReceipt.kind}`, { 'is-reduced': motionReduced }]"
            >
              <span class="living-receipt-row" :class="`kind-${livingReceipt.kind}`">
                <template v-if="livingReceipt.kind === 'volume'">
                  <MorphIconSwap
                    kind="speaker"
                    :volume="livingReceipt.volume"
                    :muted="livingReceipt.muted"
                    :size="20"
                    :reduced="motionReduced"
                  />
                  <span v-if="!compactVolumeReceipt" class="living-receipt-main living-vol-label">{{ livingReceipt.muted ? '已静音' : '系统音量' }}</span>
                  <span
                    class="living-vol-track"
                    role="slider"
                    aria-label="系统音量调节"
                    :aria-valuenow="livingReceipt.muted ? 0 : livingReceipt.volume"
                    aria-valuemin="0"
                    aria-valuemax="100"
                    @pointerdown.stop="emit('volumeTrackPointerDown', $event)"
                    @pointermove.stop="emit('volumeTrackPointerMove', $event)"
                    @pointerup.stop="emit('volumeTrackPointerUp', $event)"
                    @pointercancel.stop="emit('volumeTrackPointerUp', $event)"
                    @click.stop
                  >
                    <span
                      class="living-vol-fill"
                      :class="{ 'is-muted': livingReceipt.muted }"
                      :style="{ width: `${Math.max(0, Math.min(100, volumeFillPercent ?? (livingReceipt.muted ? 0 : livingReceipt.volume))).toFixed(2)}%` }"
                    />
                  </span>
                  <strong class="living-receipt-val">
                    <OdometerText :value="volumePercentText || '00%'" :reduced="motionReduced" />
                  </strong>
                </template>
                <template v-else-if="livingReceipt.kind === 'copy'">
                  <MorphIconSwap kind="copy-done" :size="20" :reduced="motionReduced" />
                  <span class="living-receipt-main">
                    {{ livingReceipt.isUrl ? '已复制链接' : `已复制 · ${livingReceipt.charCount} 字` }}
                  </span>
                  <span
                    v-if="livingReceipt.preview && showCopyPreview"
                    class="living-receipt-sub"
                  >
                    “{{ livingReceipt.preview }}”
                  </span>
                </template>
                <template v-else-if="livingReceipt.kind === 'route'">
                  <MorphIconSwap kind="route" :size="20" :reduced="motionReduced" />
                  <span class="living-receipt-main">{{ livingReceipt.domain }} → {{ livingReceipt.target }}</span>
                  <span v-if="livingReceipt.closedCount > 0" class="living-receipt-sub">重连 {{ livingReceipt.closedCount }} 条</span>
                </template>
                <template v-else-if="livingReceipt.kind === 'done'">
                  <MorphIconSwap kind="task-done" :size="20" :reduced="motionReduced" />
                  <span class="living-receipt-main">{{ livingReceipt.title }}</span>
                  <span v-if="livingReceipt.subtitle" class="living-receipt-sub">{{ livingReceipt.subtitle }}</span>
                </template>
                <template v-else>
                  <MorphIconSwap kind="peripheral" :size="20" :reduced="motionReduced" />
                  <span class="living-receipt-main">{{ livingReceipt.title }}</span>
                  <span v-if="livingReceipt.subtitle" class="living-receipt-sub">{{ livingReceipt.subtitle }}</span>
                </template>
              </span>
            </span>
          </Transition>
        </span>
      </span>
      <span class="grip" aria-hidden="true" />
    </button>
    <!-- 检测到 Win+Shift+S 等新截图进入剪贴板时：收起态浮现一键识字按钮 -->
    <GsapPresence
      :initial="motionReduced ? false : { opacity: 0, x: -4, scale: 0.94 }"
      :animate="{ opacity: 1, x: 0, scale: 1 }"
      :exit="motionReduced ? { opacity: 0 } : { opacity: 0, x: -4, scale: 0.94 }"
      :transition="pillTransition"
    >
      <div
        v-if="showQuickOcr && quickOcrClip"
        key="quick-ocr"
        class="capsule-ocr-actions"
        @pointerenter="emit('quickOcrHoverEnter')"
        @pointerleave="emit('quickOcrHoverLeave')"
      >
        <button
          v-gsap-press="actionTapPose"
          class="capsule-code-btn capsule-ocr-btn"
          type="button"
          title="识别刚刚截取的图片中的文字"
          @click.stop="emit('triggerQuickImageOcr')"
        >
          <Icon name="scan-text" :size="11" />
          <span>识字</span>
        </button>
        <button
          v-gsap-press="actionTapPose"
          class="capsule-code-btn capsule-ocr-btn capsule-pin-btn"
          type="button"
          title="将刚刚截取的图片贴在屏幕最前（Snipaste 置顶浮图）"
          @click.stop="emit('triggerQuickImagePin')"
        >
          <Icon name="pin" :size="11" />
          <span>贴图</span>
        </button>
        <button
          v-gsap-press="actionTapPose"
          class="capsule-ocr-dismiss"
          type="button"
          title="关闭提示"
          aria-label="关闭截图识字提示"
          @click.stop="emit('clearQuickOcr')"
        >
          <Icon name="close" :size="10" />
        </button>
      </div>
    </GsapPresence>
    <!-- 检测到新邮件验证码时：收起态直接露出一键直拷按钮 -->
    <GsapPresence
      :initial="motionReduced ? false : { opacity: 0, x: -4, scale: 0.94 }"
      :animate="{ opacity: 1, x: 0, scale: 1 }"
      :exit="motionReduced ? { opacity: 0 } : { opacity: 0, x: -4, scale: 0.94 }"
      :transition="pillTransition"
    >
      <button
        v-if="showQuickCode && quickMailCode"
        key="quick-code"
        v-gsap-press="actionTapPose"
        class="capsule-code-btn"
        type="button"
        :disabled="copyingQuickCode"
        :title="`一键复制来自 ${quickMailCode.sender || '邮件'} 的验证码`"
        @click.stop="emit('copyQuickMailCode')"
      >
        <Icon name="copy" :size="11" />
        <span :ref="el => bindQuickCodeTextEl(el as HTMLElement | null)">{{ quickMailCode.code }}</span>
      </button>
    </GsapPresence>
  </div>
</template>

<style scoped>
/* 统一收起态胶囊圆角基线，供 CapsuleEdgeProgress 精确同步 8 套主题外轮廓而不影响焦点环 */
.capsule:not(:focus-visible) {
  position: relative;
  border-radius: 999px;
}

.capsule.edge-theme-midnight:not(:focus-visible) {
  border-radius: 10px;
}

.capsule.edge-theme-mecha:not(:focus-visible) {
  border-radius: 4px;
}

.capsule.edge-theme-blueprint:not(:focus-visible) {
  border-radius: 2px;
}

.capsule.edge-theme-pixel:not(:focus-visible) {
  border-radius: 0px;
}

.capsule-bar.has-expanded-receipt .grip {
  opacity: 0 !important;
}

.capsule-receipt-info-svg {
  flex: none;
  display: block;
  color: var(--accent);
}

.capsule-receipt-info-svg:not(.is-reduced) .receipt-info-ring {
  stroke-dasharray: 60;
  stroke-dashoffset: 60;
  animation: capsule-receipt-draw 0.28s cubic-bezier(0.22, 1, 0.36, 1) forwards;
}

.capsule-receipt-info-svg:not(.is-reduced) .receipt-info-stem {
  stroke-dasharray: 10;
  stroke-dashoffset: 10;
  animation: capsule-receipt-draw 0.2s cubic-bezier(0.22, 1, 0.36, 1) 0.08s forwards;
}

@keyframes capsule-receipt-draw {
  to {
    stroke-dashoffset: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .capsule-receipt-info-svg .receipt-info-ring,
  .capsule-receipt-info-svg .receipt-info-stem {
    stroke-dasharray: none;
    stroke-dashoffset: 0;
    animation: none;
  }
}

/* 四维日常生命感：同槽双层重叠景深切场、14% 柔和掠光微扫、1.5px 底缘倒计时微线与严格锁宽弹性排版 */
.capsule-text {
  width: 100%;
  height: 100%;
  box-sizing: border-box;
}

.capsule-depth-stage {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: center;
  width: 100%;
  height: 100%;
  min-width: 0;
  overflow: hidden;
}

.capsule-resting-layer {
  grid-area: 1 / 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 100%;
  min-width: 0;
  max-width: 100%;
  padding: 0 10px;
  box-sizing: border-box;
  overflow: hidden;
  opacity: 1;
  transform: translateY(0) scale(1);
  filter: none;
  transition:
    transform 260ms cubic-bezier(0.22, 1, 0.36, 1) 40ms,
    opacity 230ms ease-out 40ms,
    filter 250ms ease-out 40ms;
}

.capsule-resting-layer.is-spread {
  justify-content: space-between;
  padding: 0;
}

.capsule-resting-layer.is-quick-code {
  justify-content: flex-start;
  padding: 0 4px 0 0;
}

.capsule-resting-layer.is-recessed {
  opacity: 0;
  transform: translateY(-7px) scale(0.96);
  filter: blur(4px);
  pointer-events: none;
  transition:
    transform 220ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 195ms ease-out,
    filter 220ms ease-out;
}

.capsule-resting-layer.is-reduced {
  transform: none;
  filter: none;
  transition: opacity 140ms ease-out;
}

.capsule-resting-layer.is-reduced.is-recessed {
  transform: none;
  filter: none;
  opacity: 0;
}

.capsule-receipt-layer {
  grid-area: 1 / 1;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  min-width: 0;
  padding: 0 12px;
  box-sizing: border-box;
  overflow: hidden;
}

/* 瞬态回执纵深对焦切场：入场从下方轻盈上浮对焦（与常驻层退场重叠 ~60%），退场向上轻飘微糊淡出 */
.living-depth-enter-active {
  transition:
    transform 280ms cubic-bezier(0.22, 1, 0.36, 1) 35ms,
    opacity 240ms ease-out 35ms,
    filter 280ms ease-out 35ms;
}

.living-depth-leave-active {
  pointer-events: none;
  transition:
    transform 240ms cubic-bezier(0.32, 0, 0.67, 0),
    opacity 200ms ease-out,
    filter 240ms ease-out;
}

.living-depth-enter-from {
  opacity: 0;
  transform: translateY(8px) scale(0.96);
  filter: blur(5px);
}

.living-depth-leave-to {
  opacity: 0;
  transform: translateY(-6px) scale(0.97);
  filter: blur(4px);
}

/* 减弱动效模式：优雅降级为纯透明度交叉淡入淡出 */
.living-depth-reduced-enter-active,
.living-depth-reduced-leave-active {
  transition: opacity 140ms ease-out;
}

.living-depth-reduced-leave-active {
  pointer-events: none;
}

.living-depth-reduced-enter-from,
.living-depth-reduced-leave-to {
  opacity: 0;
}

/* 入场柔和掠光微扫：极轻 14% 语义高光横扫，全主题柔和克制零闪白 */
.living-receipt-sheen {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  overflow: hidden;
  pointer-events: none;
  z-index: 2;
}

.living-receipt-sheen::after {
  content: '';
  position: absolute;
  top: -18%;
  bottom: -18%;
  left: 0;
  width: 42%;
  background: linear-gradient(
    105deg,
    transparent 0%,
    color-mix(in srgb, var(--text) 14%, transparent) 50%,
    transparent 100%
  );
  transform: translateX(-140%);
  animation: living-sheen-sweep 360ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}

@keyframes living-sheen-sweep {
  0% {
    transform: translateX(-140%);
    opacity: 0;
  }
  22% {
    opacity: 1;
  }
  100% {
    transform: translateX(340%);
    opacity: 0;
  }
}

/* 胶囊最底缘 1.5px 极细静默倒计时微线：从 100% 平滑缩至 0%，暗示即将优雅退场 */
.living-receipt-timer {
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: 0;
  height: 1.5px;
  border-radius: 999px;
  overflow: hidden;
  pointer-events: none;
  z-index: 3;
  opacity: 0.82;
}

.living-receipt-timer-fill {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: inherit;
  transform-origin: left center;
  background: color-mix(in srgb, var(--accent) 68%, transparent);
  animation: living-receipt-countdown var(--receipt-dur, 1600ms) linear forwards;
}

.living-receipt-timer.kind-copy .living-receipt-timer-fill,
.living-receipt-timer.kind-done .living-receipt-timer-fill {
  background: color-mix(in srgb, var(--success) 72%, transparent);
}

.living-receipt-timer.is-paused .living-receipt-timer-fill {
  animation-play-state: paused;
}

.living-receipt-timer.is-reduced .living-receipt-timer-fill {
  animation: none;
  opacity: 0.45;
}

@keyframes living-receipt-countdown {
  from {
    transform: scaleX(1);
  }
  to {
    transform: scaleX(0);
  }
}

.living-inline-eq-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 20px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--fill-1);
  border: 1px solid var(--line);
  color: var(--text);
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 140ms ease, border-color 140ms ease, transform 90ms ease-out;
}

.living-inline-eq-btn:hover {
  background: var(--fill-2);
  border-color: var(--line-strong);
}

.living-inline-eq-btn:active {
  transform: scale(0.94);
}

.living-inline-eq {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 12px;
}

.living-inline-eq-col {
  width: 2px;
  height: 11px;
  border-radius: 999px;
  background: var(--success, #34d399);
  transform-origin: center;
  will-change: transform;
}

.living-inline-eq.is-muted .living-inline-eq-col {
  background: var(--text-3, #94a3b8);
}

.living-receipt-row {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-width: 0;
  max-width: 100%;
  white-space: nowrap;
  overflow: hidden;
}

.living-receipt-row.kind-volume {
  width: 100%;
  max-width: 268px;
}

.living-receipt-row.kind-copy {
  overflow: hidden;
  justify-content: center;
}

.living-receipt-main {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.living-vol-label {
  flex-shrink: 0;
}

.living-receipt-sub {
  font-size: 11px;
  color: var(--text-2);
  white-space: nowrap;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 148px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.living-receipt-row.kind-copy .living-receipt-sub {
  max-width: none;
}

.living-receipt-val {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  min-width: 30px;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.living-vol-track {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: 1 1 76px;
  min-width: 42px;
  max-width: 112px;
  height: 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text) 16%, transparent);
  overflow: hidden;
  cursor: ew-resize;
  touch-action: none;
}

.living-vol-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--accent, #60a5fa), var(--success, #34d399));
  will-change: width;
}

.living-vol-fill.is-muted {
  background: var(--text-3, #64748b);
}

.living-inline-orca-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 20px;
  padding: 0;
  border-radius: 999px;
  background: var(--fill-1);
  border: 1px solid var(--line);
  cursor: pointer;
  flex-shrink: 0;
  transition: background-color 140ms ease, border-color 140ms ease, transform 90ms ease-out;
}

.living-inline-orca-btn:hover {
  background: var(--fill-2);
  border-color: var(--accent, var(--line-strong));
}

.living-inline-orca-btn:active {
  transform: scale(0.94);
}

.living-inline-orca-btn.is-waiting {
  background: var(--warning-weak);
  border-color: color-mix(in srgb, var(--warning) 48%, transparent);
}

.living-inline-orca-btn.is-active {
  background: var(--fill-2);
  border-color: var(--accent, var(--line-strong));
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent, var(--line-strong)) 28%, transparent);
}

.living-inline-orca-btn.is-waiting.is-active {
  background: var(--warning-weak);
  border-color: var(--warning);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--warning) 32%, transparent);
}

.living-site-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--fill-2);
  border: 1px solid var(--line);
  font-size: 11px;
  line-height: 1.25;
  color: var(--text);
  white-space: nowrap;
  transition: background-color 140ms ease, transform 90ms ease-out;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 96px;
  overflow: hidden;
}

.living-site-chip:hover {
  background: var(--fill-3);
}

.living-site-chip:active {
  transform: scale(0.95);
}

.living-site-domain {
  color: var(--text-2);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.living-site-exit {
  color: var(--accent-ink, var(--accent));
  font-weight: 600;
  flex-shrink: 0;
}
</style>
