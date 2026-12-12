<script setup lang="ts">
import GsapPresence from '@/components/GsapPresence.vue'
import Icon from '@/components/Icon.vue'
import type { MailNotice } from '@/features/mail/mail'
import type { TaskState } from '@/features/pack/useTaskRunner'
import type { OrcaAccountItem } from '@/lib/desktop/desktop'
import { vGsapPress } from '@/lib/gsapMotion'
import type { GsapPose, GsapTransitionSpec } from '@/lib/motionPresets'
import CapsuleMorphGlyph from '../CapsuleMorphGlyph.vue'
import OrcaAccountRing from '../OrcaAccountRing.vue'
import TelemetryCapsuleReadout from '../TelemetryCapsuleReadout.vue'
import type { IslandVariant } from '../motion/LiquidSkin.vue'
import type { NotificationPulseItem } from '../notificationPulse'
import type { TelemetryReadout, TelemetryStyle } from '../telemetryReadout'
import type { CapsuleBadgeItem, CapsuleStatusView } from '../composables/useCapsuleTelemetry'
import type { QuickImageOcrPayload } from '../composables/useIslandInteraction'

defineProps<{
  expanded: boolean
  revealed: boolean
  telemetry: boolean
  variant: IslandVariant
  motionReduced: boolean
  /** 收起态横向液态充能水波激活时隐藏默认胶囊文字，由液态层双层反色文字承接，避免重影 */
  liquidChargeActive?: boolean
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
}>()
</script>

<template>
  <div class="capsule-bar" :class="{ 'has-quick-code': showQuickOcr || showQuickCode }">
    <button
      class="capsule"
      :class="{ 'has-feedback': !expanded && isNoticeStatus }"
      type="button"
      :aria-expanded="expanded"
      :title="expanded ? undefined : (capsuleStatus.kind === 'telemetry' ? '单击展开 · 滚轮调音' : (capsuleStatus.tooltip || '单击展开 · 滚轮调音'))"
      :aria-label="blockingApprovalTitle !== null ? blockingApprovalTitle : `${capsuleStatus.ariaText || capsuleStatus.text}，${expanded ? '收起面板' : '展开面板'}`"
      :inert="!revealed"
      aria-description="按住拖动位置，单击展开或收起"
      @pointerdown.stop="emit('beginWindowDrag', $event)"
      @click="emit('activateCapsule', $event)"
    >
      <span
        :ref="el => bindCapsuleTextEl(el as HTMLElement | null)"
        class="capsule-text"
        :class="{
          feedback: !expanded && isNoticeStatus,
          'is-transient': !expanded && (capsuleStatus.kind === 'quick-ocr' || capsuleStatus.kind === 'feedback'),
          'is-liquid-charge-hidden': !expanded && liquidChargeActive
        }"
        aria-hidden="true"
      >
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
            <CapsuleMorphGlyph
              v-if="capsuleStatus.kind !== 'idle'"
              :kind="capsuleStatus.kind"
              :error="capsuleStatus.icon === 'info'"
              :progress="runTaskStage === 'running' ? runProgress : null"
              :reduced="motionReduced"
            />
            <span :ref="el => bindCapsuleStatusLabelEl(el as HTMLElement | null)" class="capsule-status-text">{{ capsuleStatus.text }}</span>
            <span v-if="runTaskStage === 'running' && runPercentText" class="capsule-pct">{{ runPercentText }}</span>
          </template>
        </span>
        <!-- 纯 Orca 无头双账号双层微缩同心环：点击/悬停展开岛内双账号一键切号微卡 -->
        <span
          v-if="showOrcaAccountRing"
          class="orca-ring-trigger"
          :class="{ 'is-open': orcaAccountCardOpen }"
          role="button"
          tabindex="-1"
          :title="`Orca 账号：${activeOrcaAccount?.email || '托管账号'}（点击或悬停快速无头切号）`"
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
