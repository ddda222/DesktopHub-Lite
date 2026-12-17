<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import GsapPresence from '@/components/GsapPresence.vue'
import Icon from '@/components/Icon.vue'
import type { MailNotice } from '@/features/mail/mail'
import type { TaskState } from '@/features/pack/useTaskRunner'
import type { OrcaAccountItem } from '@/lib/desktop/desktop'
import { vGsapPress } from '@/lib/gsapMotion'
import type { GsapPose, GsapTransitionSpec } from '@/lib/motionPresets'
import { activeThemeMode } from '@/lib/themeMotion'
import { state, toggleTrayDrawer, type CapsuleReceipt } from '@/store'
import CapsuleMorphGlyph from '../CapsuleMorphGlyph.vue'
import OrcaAccountRing from '../OrcaAccountRing.vue'
import TelemetryCapsuleReadout from '../TelemetryCapsuleReadout.vue'
import { resolveEdgeProgressTheme } from '../edgeProgress'
import type { IslandVariant } from '../motion/LiquidSkin.vue'
import type { NotificationPulseItem } from '../notificationPulse'
import { fitTelemetryReadout, type TelemetryReadout, type TelemetryStyle } from '../telemetryReadout'
import type { CapsuleBadgeItem, CapsuleStatusView } from '../composables/useCapsuleTelemetry'
import type { QuickImageOcrPayload } from '../composables/useIslandInteraction'
import type { ActiveSiteExitContext, LivingReceipt } from '../livingMotion'
import MorphIconSwap from './MorphIconSwap.vue'
import OdometerText from './OdometerText.vue'
import PeripheralBatteryChip from './PeripheralBatteryChip.vue'
import { ensureSystemBayReady, systemBay as systemBayState, toggleImeMode } from '@/features/systemBay/systemBayStore'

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
  /** 收起态常驻时钟文本（HH:mm），与遥测及外设微电槽并排常驻，仅被瞬态高优回执临时替换 */
  clockText?: string
  /** 方案 A 一体式系统舱：收起态右侧接出固定宽度系统舱（时间 / 中英印章 / 通知铃铛），左侧不再重复显示时间 */
  systemBay?: boolean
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
  /** 收起常态下岛内紧凑微信翠绿 wx 待关注微图标按钮 */
  showInlineWechatAttention?: boolean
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
  openWechat: []
  systemBayHoverEnter: []
  systemBayHoverLeave: []
}>()

const bellPulseOn = ref(false)
let bayHovered = false
let clockHovered = false
let emittedBayHover = false
let bellPulseTimer: ReturnType<typeof setTimeout> | null = null

/** 统一管理右侧系统舱与左侧时钟的悬停隔离，确保卸载或状态切换时绝不残留 hoveringQuickAction = true。 */
function syncSystemBayHover(): void {
  const active = Boolean(props.systemBay && !props.expanded) && (bayHovered || clockHovered)
  if (active === emittedBayHover) return
  emittedBayHover = active
  if (active) emit('systemBayHoverEnter')
  else emit('systemBayHoverLeave')
}

function onBayPointerEnter(): void {
  bayHovered = true
  syncSystemBayHover()
}

function onBayPointerLeave(): void {
  bayHovered = false
  syncSystemBayHover()
}

function onClockPointerEnter(): void {
  if (!props.systemBay) return
  clockHovered = true
  syncSystemBayHover()
}

function onClockPointerLeave(): void {
  clockHovered = false
  syncSystemBayHover()
}

function onClockPointerDown(event: PointerEvent): void {
  if (!props.systemBay) return
  event.stopPropagation()
}

function onClockClick(event: MouseEvent): void {
  if (!props.systemBay) return
  event.stopPropagation()
  void toggleTrayDrawer()
}

/** 新通知到达时让铃铛轻摆一下（先复位再触发，确保连续通知也能重新摆动）。 */
watch(
  () => systemBayState.bellPulse,
  async () => {
    if (bellPulseTimer !== null) {
      clearTimeout(bellPulseTimer)
      bellPulseTimer = null
    }
    bellPulseOn.value = false
    await nextTick()
    bellPulseOn.value = true
    bellPulseTimer = setTimeout(() => {
      bellPulseOn.value = false
      bellPulseTimer = null
    }, 700)
  }
)

// 系统舱因主岛展开、细线态或设置关闭而卸载时主动复位悬停态，避免父组件残留 hoveringQuickAction = true。
watch(
  () => Boolean(props.systemBay && !props.expanded),
  visible => {
    if (!visible) {
      bayHovered = false
      clockHovered = false
      syncSystemBayHover()
    }
  },
  { flush: 'sync' }
)

onMounted(() => {
  ensureSystemBayReady()
})

onBeforeUnmount(() => {
  if (bellPulseTimer !== null) {
    clearTimeout(bellPulseTimer)
    bellPulseTimer = null
  }
  bayHovered = false
  clockHovered = false
  syncSystemBayHover()
})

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
const isWechatPulse = computed(() =>
  props.capsuleStatus.kind === 'pulse' && props.activePulseBanner?.source === 'wechat'
)
/** 按当前主胶囊剩余逻辑宽整项裁剪遥测指标（绝不靠 overflow: hidden 把字符从中间腰斩）。 */
const fittedTelemetryReadout = computed<TelemetryReadout | null>(() => {
  const raw = props.telemetryReadout
  if (!raw) return null
  if (props.expanded) return raw
  const periphCount = props.capsuleBadges.filter(b => Boolean(b.peripheral)).length
  const otherCount = props.capsuleBadges.length - periphCount
  const hasSiteChip = Boolean(props.showSiteExitChip && props.activeSiteExit)
  const compactBarHidden = Boolean(props.systemBay && periphCount > 0 && hasSiteChip)
  return fitTelemetryReadout(raw, {
    capsuleWidth: props.capsuleWidth,
    variant: props.variant,
    styleMode: props.telemetryStyle,
    compactBarHidden,
    hasSystemBay: Boolean(props.systemBay),
    hasClock: Boolean(props.clockText),
    hasEq: Boolean(props.showInlineAudioEqualizer),
    hasWechat: Boolean(props.showInlineWechatAttention),
    hasOrcaBot: Boolean(props.showInlineOrcaBot),
    hasSiteChip,
    siteChipDomainLen: props.activeSiteExit?.domain?.length ?? 0,
    siteChipTargetLen: props.activeSiteExit?.currentTarget?.length ?? 0,
    hasOrcaRing: Boolean(props.showOrcaAccountRing),
    peripheralBadgeCount: periphCount,
    otherBadgeCount: otherCount
  })
})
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

/**
 * 右键/中键按下时不让左半胶囊抢到焦点：避免触发右键菜单时 `.capsule` 留下被系统舱分隔线截断的粗焦点框；
 * 键盘 Tab 仍保留原生 `:focus-visible` 焦点环。
 */
function onCapsuleMouseDown(event: MouseEvent): void {
  if (event.button === 0) return
  event.preventDefault()
  const el = event.currentTarget as HTMLElement | null
  el?.blur()
}

function onCapsuleContextMenu(event: MouseEvent): void {
  const el = event.currentTarget as HTMLElement | null
  if (el && typeof document !== 'undefined' && document.activeElement === el) el.blur()
}
</script>

<template>
  <div
    class="capsule-bar"
    :class="{
      'has-quick-code': showQuickOcr || showQuickCode,
      'has-expanded-receipt': expanded && hasExpandedReceipt,
      'has-system-bay': systemBay && !expanded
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
      @mousedown="onCapsuleMouseDown"
      @contextmenu="onCapsuleContextMenu"
      @click="emit('activateCapsule', $event)"
    >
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
              <template v-if="capsuleStatus.kind === 'telemetry' && fittedTelemetryReadout">
                <span
                  v-if="clockText"
                  class="capsule-pinned-clock tnum"
                  :class="{ 'is-clickable': systemBay }"
                  @pointerdown="onClockPointerDown"
                  @pointerenter.stop="onClockPointerEnter"
                  @pointerleave.stop="onClockPointerLeave"
                  @click="onClockClick"
                >{{ clockText }}</span>
                <span v-if="clockText && (fittedTelemetryReadout.segments?.length ?? 0)" class="capsule-clock-sep" aria-hidden="true">·</span>
                <TelemetryCapsuleReadout
                  v-if="fittedTelemetryReadout.segments?.length ?? 0"
                  :readout="fittedTelemetryReadout"
                  :style-mode="telemetryStyle"
                  :reduced="motionReduced"
                />
              </template>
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
                <span
                  v-if="isWechatPulse"
                  class="capsule-wechat-pulse-glyph"
                  data-pulse-icon="wechat"
                  aria-hidden="true"
                >
                  <Icon name="wechat" :size="14" :stroke="1.75" />
                </span>
                <svg
                  v-else-if="capsuleStatus.kind === 'feedback' && capsuleReceipt?.kind === 'info' && capsuleReceipt.text === capsuleStatus.text"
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
                  :error="capsuleStatus.kind === 'feedback' && capsuleStatus.icon === 'info'"
                  :progress="runTaskStage === 'running' ? runProgress : null"
                  :reduced="motionReduced"
                />
                <template v-if="clockText && capsuleStatus.kind === 'idle'">
                  <span
                    class="capsule-pinned-clock tnum"
                    :class="{ 'is-clickable': systemBay }"
                    @pointerdown="onClockPointerDown"
                    @pointerenter.stop="onClockPointerEnter"
                    @pointerleave.stop="onClockPointerLeave"
                    @click="onClockClick"
                  >{{ clockText }}</span>
                  <span class="capsule-clock-sep" aria-hidden="true">·</span>
                </template>
                <span :ref="el => bindCapsuleStatusLabelEl(el as HTMLElement | null)" class="capsule-status-text">{{ systemBay && capsuleStatus.kind === 'idle' ? '就绪' : capsuleStatus.text }}</span>
                <span v-if="runTaskStage === 'running' && runPercentText" class="capsule-pct">{{ runPercentText }}</span>
              </template>
            </span>
            <!-- 收起常态下岛内紧凑翠绿 wx 微信待关注微图标按钮：点击切回微信并清除待关注 -->
            <button
              v-if="!expanded && showInlineWechatAttention"
              type="button"
              class="living-inline-wechat-btn"
              :class="{ 'is-reduced': motionReduced }"
              title="微信有待关注提醒 · 点击切回微信查看"
              aria-label="微信有待关注提醒，点击切回微信查看"
              @pointerdown.stop
              @click.stop="emit('openWechat')"
            >
              <span class="wechat-inline-core" aria-hidden="true">
                <Icon name="wechat" :size="13" :stroke="1.75" />
                <span class="wechat-pulse-ring" />
              </span>
            </button>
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
            <!-- 右侧副舱微徽标：外设采用轻盈透明微电槽，其余与时钟/微读数和平并存 -->
            <span v-if="capsuleBadges.length && !expanded" class="capsule-badges">
              <template v-for="badge in capsuleBadges" :key="badge.id">
                <PeripheralBatteryChip
                  v-if="badge.peripheral"
                  :kind="badge.peripheral.kind"
                  :percent="badge.peripheral.percent"
                  :charging="badge.peripheral.charging"
                  :low="badge.peripheral.low"
                  :title="badge.title"
                  :reduced="motionReduced"
                />
                <span
                  v-else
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
              </template>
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
    <!-- 方案 A 一体式系统舱：收起态右侧固定宽度系统舱（1px 发丝线 + 中/英印章 + 托盘图标 + 通知铃铛） -->
    <template v-if="systemBay && !expanded">
      <span class="sb-divider" aria-hidden="true"></span>
      <div
        class="sb-bay"
        @pointerenter="onBayPointerEnter"
        @pointerleave="onBayPointerLeave"
      >
        <button
          type="button"
          class="sb-ime"
          :class="{ 'is-en': !systemBayState.ime.zh }"
          :aria-label="systemBayState.ime.zh ? '输入法中文，点击切到英文' : '输入法英文，点击切到中文'"
          @pointerdown.stop
          @click.stop="toggleImeMode()"
        >{{ systemBayState.ime.zh ? '中' : '英' }}</button>
        <button
          type="button"
          class="sb-tray"
          aria-label="打开系统托盘"
          @pointerdown.stop
          @click.stop="toggleTrayDrawer()"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m7 11 5-5 5 5" />
            <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
          </svg>
        </button>
        <button
          type="button"
          class="sb-bell"
          :class="{ 'has-unread': systemBayState.unread, pulse: bellPulseOn }"
          aria-label="打开通知托盘"
          @pointerdown.stop
          @click.stop="toggleTrayDrawer()"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M6.5 16.5h11c-.9-1.1-1.3-2.3-1.3-4.1 0-2.8-1.7-4.8-4.2-4.8s-4.2 2-4.2 4.8c0 1.8-.4 3-1.3 4.1Z" />
            <path d="M10 19a2.2 2.2 0 0 0 4 0" />
            <path d="M12 5.8V4.5" />
          </svg>
          <span class="sb-dot" aria-hidden="true"></span>
        </button>
      </div>
    </template>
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
  box-sizing: border-box;
  border-radius: 999px;
  background: var(--fill-1);
  border: 1px solid var(--line);
  cursor: pointer;
  flex: 0 0 auto;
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
  margin-left: 1px;
  box-sizing: border-box;
  border-radius: 999px;
  background: var(--fill-2);
  border: 1px solid var(--line);
  font-size: 11px;
  line-height: 1.25;
  color: var(--text);
  white-space: nowrap;
  transition: background-color 140ms ease, transform 90ms ease-out;
  flex: 0 0 auto;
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

.capsule-pinned-clock {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  font-weight: 650;
  letter-spacing: 0.01em;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: var(--text);
}

.capsule-clock-sep {
  flex-shrink: 0;
  opacity: 0.55;
  line-height: 1;
}

.living-site-exit {
  color: var(--accent-ink, var(--accent));
  font-weight: 600;
  flex-shrink: 0;
}

/* 微信新消息脉冲专属翠绿双气泡图标（彻底根除红圈错色） */
.capsule-wechat-pulse-glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  color: var(--wechat-brand);
}

/* 收起常态岛内紧凑翠绿 wx 待关注微图标按钮 + 克制 2.2s 翠绿呼吸微环 */
.living-inline-wechat-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 20px;
  padding: 0;
  box-sizing: border-box;
  border-radius: 999px;
  background: color-mix(in srgb, var(--wechat-brand) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--wechat-brand) 42%, transparent);
  color: var(--wechat-brand);
  cursor: pointer;
  flex: 0 0 auto;
  transition: background-color 140ms ease, border-color 140ms ease, transform 90ms ease-out;
}

.living-inline-wechat-btn:hover {
  background: color-mix(in srgb, var(--wechat-brand) 22%, transparent);
  border-color: var(--wechat-brand);
}

.living-inline-wechat-btn:active {
  transform: scale(0.94);
}

.wechat-inline-core {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
}

.wechat-pulse-ring {
  position: absolute;
  inset: -1px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--wechat-brand) 72%, transparent);
  opacity: 0;
  pointer-events: none;
  animation: wechat-breathe-ring 2.2s cubic-bezier(0.22, 1, 0.36, 1) infinite;
}

.living-inline-wechat-btn.is-reduced .wechat-pulse-ring {
  animation: none;
  opacity: 0;
}

@keyframes wechat-breathe-ring {
  0% {
    opacity: 0.56;
    transform: scale(0.84);
  }
  72% {
    opacity: 0;
    transform: scale(1.12);
  }
  100% {
    opacity: 0;
    transform: scale(1.12);
  }
}

@media (prefers-reduced-motion: reduce) {
  .wechat-pulse-ring {
    animation: none !important;
    opacity: 0;
  }
}

/* ── 方案 A 一体式系统舱（收起态右侧固定舱体） ── */
.capsule-bar.has-system-bay,
.capsule-bar.has-system-bay.has-quick-code {
  justify-content: flex-start;
  gap: 0;
}

.capsule-bar.has-system-bay .capsule {
  flex: 1 1 auto;
  width: auto;
  min-width: 0;
  margin: 0;
  overflow: hidden;
}

.capsule-bar.has-system-bay .capsule-resting-layer {
  padding: 0 8px;
}

.sb-divider {
  flex: none;
  width: 1px;
  height: 18px;
  background: var(--sb-divider, var(--line-strong, rgba(255, 255, 255, 0.14)));
}

.capsule:focus:not(:focus-visible) {
  outline: none;
}

.sb-bay {
  flex: 0 0 calc(var(--sb-bay-w, 136px) - 1px);
  width: calc(var(--sb-bay-w, 136px) - 1px);
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: calc(2px * var(--sb-bay-scale, 1));
  height: 100%;
  padding: 0 calc(7px * var(--sb-bay-scale, 1)) 0 calc(5px * var(--sb-bay-scale, 1));
  cursor: pointer;
}

.sb-time {
  flex: 1 1 auto;
  min-width: 0;
  height: calc(32px * var(--sb-bay-scale, 1));
  padding: 0 calc(4px * var(--sb-bay-scale, 1));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  border-radius: var(--sb-chip-radius, var(--r-chip, 6px));
  color: currentColor;
  font-family: inherit;
  font-size: calc(12.5px * var(--sb-bay-scale, 1));
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
  line-height: 1;
  cursor: pointer;
  transition: background 180ms ease;
}

.sb-time:hover {
  background: var(--sb-tile-hover, var(--hover, rgba(255, 255, 255, 0.08)));
}

.sb-ime {
  flex: none;
  min-width: calc(27px * var(--sb-bay-scale, 1));
  height: calc(27px * var(--sb-bay-scale, 1));
  padding: 0 calc(6px * var(--sb-bay-scale, 1));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  border-radius: var(--sb-chip-radius, var(--r-chip, 6px));
  background: var(--sb-ime-bg);
  border: 1px solid var(--sb-ime-border);
  color: var(--sb-ime-ink);
  font-family: inherit;
  font-size: calc(12px * var(--sb-bay-scale, 1));
  font-weight: 700;
  line-height: 1;
  cursor: pointer;
  transition: background 200ms ease, color 200ms ease, transform 120ms ease;
}

.sb-ime:active {
  transform: scale(0.94);
}

.sb-bell {
  position: relative;
  flex: none;
  width: calc(32px * var(--sb-bay-scale, 1));
  height: calc(32px * var(--sb-bay-scale, 1));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  border-radius: var(--sb-chip-radius, var(--r-chip, 6px));
  color: currentColor;
  opacity: 0.92;
  cursor: pointer;
  transition: background 180ms ease;
}

.sb-bell:hover {
  background: var(--sb-tile-hover, var(--hover, rgba(255, 255, 255, 0.08)));
}

.sb-bell svg {
  width: calc(17px * var(--sb-bay-scale, 1));
  height: calc(17px * var(--sb-bay-scale, 1));
  display: block;
}

.sb-dot {
  position: absolute;
  top: calc(6px * var(--sb-bay-scale, 1));
  right: calc(6px * var(--sb-bay-scale, 1));
  width: calc(7px * var(--sb-bay-scale, 1));
  height: calc(7px * var(--sb-bay-scale, 1));
  border-radius: 50%;
  background: var(--sb-badge, var(--danger, #ff4d4f));
  border: 1.5px solid var(--sb-dot-ring, var(--surface, #1a1a1f));
  display: none;
  pointer-events: none;
}

.sb-bell.has-unread .sb-dot {
  display: block;
}

.sb-bell.pulse svg {
  animation: sbBellSwing 650ms var(--ease, cubic-bezier(0.23, 1, 0.32, 1));
}

/* 呼吸感：系统舱在不改变锁定外框宽度的前提下，拉开内部间距、柔化分隔线与控件质感 */
.capsule-bar.has-system-bay .sb-bay {
  gap: calc(3px * var(--sb-bay-scale, 1));
  padding: 0 calc(8px * var(--sb-bay-scale, 1));
}

.capsule-bar.has-system-bay .sb-divider {
  background: color-mix(in srgb, var(--sb-divider, var(--line-strong, rgba(255, 255, 255, 0.14))) 72%, transparent);
}

.capsule-bar.has-system-bay .sb-time {
  transition: background 180ms ease;
}

.capsule-bar.has-system-bay .sb-ime {
  box-shadow: inset 0 1px 0 color-mix(in srgb, #fff 18%, transparent);
  transition: background 200ms ease, color 200ms ease, transform 120ms ease, box-shadow 200ms ease;
}

.capsule-bar.has-system-bay .sb-bell {
  opacity: 0.78;
  transition: background 180ms ease, opacity 160ms ease;
}

.capsule-bar.has-system-bay .sb-bell:hover,
.capsule-bar.has-system-bay .sb-bell:focus-visible {
  opacity: 1;
}

.capsule-bar.has-system-bay .sb-time:focus-visible,
.capsule-bar.has-system-bay .sb-ime:focus-visible,
.capsule-bar.has-system-bay .sb-bell:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 62%, transparent);
  outline-offset: -2px;
}

</style>
