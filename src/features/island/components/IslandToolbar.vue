<script setup lang="ts">
import Icon from '@/components/Icon.vue'
import type { IconName } from '@/components/icon-data'
import type { TaskState } from '@/features/pack/useTaskRunner'
import { vGsapPress } from '@/lib/gsapMotion'
import type { GsapPose } from '@/lib/motionPresets'

export type IslandSectionValue = 'applications' | 'clipboard' | 'translation' | 'files' | 'audio' | 'pack'

export interface ToolbarSectionItem {
  readonly value: IslandSectionValue
  readonly label: string
  readonly icon: IconName
}

const props = defineProps<{
  blockingApproval: boolean
  isSplit: boolean
  expanded: boolean
  compactToolbarSignals: boolean
  compactModeNavLabels: boolean
  isTightPack: boolean
  sections: ReadonlyArray<ToolbarSectionItem>
  page: IslandSectionValue
  viewingMail: boolean
  viewingOrcaActivity: boolean
  ocrPanelOpen: boolean
  stickyPanelOpen: boolean
  hasToolbarSignals: boolean
  runTaskStage: TaskState['stage']
  runTaskName: string
  packHighlightTone: 'success' | 'error' | null
  packPhaseLabel: string
  packLiveSummary: string
  runElapsedText: string
  pendingPromptCount: number
  orcaActivityCount: number
  unreadOrcaActivityCount: number
  mailNoticeCount: number
  mailSummary: string
  hasOcrCache: boolean
  ocrShortcut: string
  togglingKeepCapsule: boolean
  keepCapsuleVisible: boolean
  pinned: boolean
  actionTapPose?: GsapPose
  /** 同步绑定顶栏容器 DOM 引用，供尺寸观察器与展开过渡动画使用。 */
  bindChromeEl: (el: HTMLElement | null) => void
  /** 同步绑定导航栏容器 DOM 引用，供 Flip 选片动画与宽度预算测量使用。 */
  bindModeNavEl: (el: HTMLElement | null) => void
}>()

const emit = defineEmits<{
  splitPointerDown: [event: PointerEvent]
  splitClick: [event: MouseEvent]
  tabHoverEnter: [page: IslandSectionValue]
  tabHoverCancel: []
  tabClick: [page: IslandSectionValue]
  openPackConsole: []
  openQuestionCard: []
  toggleOrcaActivity: []
  toggleMail: []
  ocrClick: []
  ocrContextMenu: []
  toggleSticky: []
  openSeparateTranslation: []
  toggleKeepCapsule: []
  togglePinned: []
  openSettings: []
  collapse: []
}>()

function onChromePointerDown(event: PointerEvent): void {
  if (props.isSplit) emit('splitPointerDown', event)
}

function onChromeClick(event: MouseEvent): void {
  if (props.isSplit) emit('splitClick', event)
}
</script>

<template>
  <div
    :ref="el => bindChromeEl(el as HTMLElement | null)"
    v-show="!blockingApproval"
    class="island-chrome"
    :class="{ 'is-split-chrome': isSplit }"
    :inert="!expanded"
    @pointerdown="onChromePointerDown"
    @click="onChromeClick"
  >
    <header
      class="toolbar choreo-tier-1"
      :class="{
        'is-dense-signals': compactToolbarSignals,
        'is-compact-nav': compactModeNavLabels,
        'is-tight-pack': isTightPack
      }"
    >
      <nav
        :ref="el => bindModeNavEl(el as HTMLElement | null)"
        class="mode-nav"
        aria-label="灵动岛功能"
        @mouseleave="emit('tabHoverCancel')"
      >
        <button
          v-for="(section, idx) in sections"
          :key="section.value"
          v-gsap-press="actionTapPose"
          type="button"
          :title="`${section.label}（Alt+${idx + 1}）`"
          :aria-label="section.label"
          :aria-pressed="!viewingMail && !viewingOrcaActivity && !ocrPanelOpen && !stickyPanelOpen && page === section.value"
          :class="{ selected: !viewingMail && !viewingOrcaActivity && !ocrPanelOpen && !stickyPanelOpen && page === section.value }"
          @mouseenter="emit('tabHoverEnter', section.value)"
          @mouseleave="emit('tabHoverCancel')"
          @click="emit('tabClick', section.value)"
        >
          <span
            v-if="!viewingMail && !viewingOrcaActivity && !ocrPanelOpen && !stickyPanelOpen && page === section.value"
            data-flip-id="island-nav-pill"
            class="mode-selection"
            aria-hidden="true"
          />
          <Icon :name="section.icon" :size="14" :stroke="1.75" />
          <span class="mode-label">{{ section.label }}</span>
        </button>
      </nav>
      <div class="tools">
        <!-- 分组 1：状态信号组（带 6px 彩点暗底胶囊：打包 / 待答 / Orca / 邮件） -->
        <template v-if="hasToolbarSignals">
          <div
            class="tool-group is-signals"
            :class="{ 'is-compact': compactToolbarSignals }"
            role="group"
            aria-label="状态信号"
          >
            <button
              v-if="(runTaskStage === 'running' || packHighlightTone !== null) && (viewingMail || ocrPanelOpen || page !== 'pack')"
              v-gsap-press="actionTapPose"
              class="toolbar-pack-pill"
              :class="runTaskStage === 'error' ? 'is-err' : runTaskStage === 'done' ? 'is-done' : 'is-run'"
              type="button"
              :title="`${runTaskName || '打包'}：${packLiveSummary}（点击切回打包台）`"
              @click="emit('openPackConsole')"
            >
              <span class="pill-dot" aria-hidden="true" />
              <span class="pill-text">{{ packPhaseLabel || '打包' }}</span>
              <span v-if="runTaskStage === 'running'" class="pill-time">{{ runElapsedText }}</span>
            </button>
            <button
              v-if="pendingPromptCount > 0"
              v-gsap-press="actionTapPose"
              class="signal-pill is-prompt"
              type="button"
              :title="`有 ${pendingPromptCount} 条待回答提问，点击展开直答卡`"
              :aria-label="`有 ${pendingPromptCount} 条待回答提问`"
              @click="emit('openQuestionCard')"
            >
              <span class="signal-dot is-warn" aria-hidden="true" />
              <Icon name="info" :size="13" />
              <span class="signal-count">{{ pendingPromptCount > 9 ? '9+' : pendingPromptCount }}</span>
            </button>
            <button
              v-if="orcaActivityCount > 0"
              v-gsap-press="actionTapPose"
              class="signal-pill is-orca"
              :class="{ 'has-unread': unreadOrcaActivityCount > 0 }"
              type="button"
              :title="viewingOrcaActivity ? '返回当前功能' : `查看 Orca 任务动态（${orcaActivityCount} 条）`"
              aria-label="Orca 任务动态"
              :aria-pressed="viewingOrcaActivity"
              @click="emit('toggleOrcaActivity')"
            >
              <span v-if="unreadOrcaActivityCount > 0" class="signal-dot is-accent" aria-hidden="true" />
              <Icon name="bot" :size="14" />
              <span v-if="unreadOrcaActivityCount > 0" class="signal-count">{{ unreadOrcaActivityCount > 9 ? '9+' : unreadOrcaActivityCount }}</span>
            </button>
            <button
              v-if="mailNoticeCount"
              v-gsap-press="actionTapPose"
              class="signal-pill is-mail"
              type="button"
              :title="viewingMail ? '返回当前功能' : mailSummary || '查看最近邮件'"
              aria-label="最近邮件"
              :aria-pressed="viewingMail"
              @click="emit('toggleMail')"
            >
              <span class="signal-dot is-success" aria-hidden="true" />
              <Icon name="mail" :size="14" />
              <span class="signal-count">{{ mailNoticeCount > 9 ? '9+' : mailNoticeCount }}</span>
            </button>
          </div>
          <span class="tool-divider" aria-hidden="true" />
        </template>

        <!-- 分组 2：快捷动作组（周期便签草稿纸、截图识字、独立翻译窗，常驻切页零位移） -->
        <div class="tool-group is-actions" role="group" aria-label="快捷动作">
          <button
            v-gsap-press="actionTapPose"
            class="round-action"
            type="button"
            :title="stickyPanelOpen ? '关闭周期汇报便签' : '便签 / 周期汇报草稿纸'"
            aria-label="便签草稿纸"
            :aria-pressed="stickyPanelOpen"
            @click="emit('toggleSticky')"
          >
            <Icon name="sticky-note" :size="14" :stroke="1.75" />
          </button>
          <button
            v-gsap-press="actionTapPose"
            class="round-action"
            :class="{ 'has-ocr-cache': hasOcrCache }"
            type="button"
            :title="hasOcrCache ? `点击回看上次识字结果，右键或按 ${ocrShortcut || 'Ctrl+Shift+O'} 重新截图识字` : `截图识字（${ocrShortcut || 'Ctrl+Shift+O'}）`"
            :aria-label="hasOcrCache ? '回看上次识字结果或重新截图识字' : '截图识字'"
            :aria-pressed="ocrPanelOpen"
            @click="emit('ocrClick')"
            @contextmenu.prevent="emit('ocrContextMenu')"
          >
            <Icon name="scan-text" :size="14" :stroke="1.75" />
            <i v-if="hasOcrCache" class="ocr-cache-dot" aria-hidden="true" />
          </button>
          <button
            v-gsap-press="actionTapPose"
            class="round-action"
            type="button"
            title="独立翻译窗口"
            aria-label="独立翻译窗口"
            @click="emit('openSeparateTranslation')"
          >
            <Icon name="external" :size="14" :stroke="1.75" />
          </button>
        </div>
        <span class="tool-divider" aria-hidden="true" />

        <!-- 分组 3：窗口控制组（常驻 / 钉住 / 设置 / 收起，弱一级低饱和灰、悬停提亮） -->
        <div class="tool-group is-controls" role="group" aria-label="窗口控制">
          <button
            v-gsap-press="actionTapPose"
            class="round-action keep-capsule-action"
            type="button"
            :disabled="togglingKeepCapsule"
            :title="keepCapsuleVisible ? '胶囊常驻：开（点击恢复闲置自动缩成细线）' : '胶囊常驻：关（点击让收起胶囊常驻顶部）'"
            aria-label="收起态胶囊常驻显示"
            :aria-pressed="keepCapsuleVisible"
            @click="emit('toggleKeepCapsule')"
          >
            <Icon name="eye" :size="14" :stroke="1.75" />
          </button>
          <button
            v-gsap-press="actionTapPose"
            class="round-action pin-action"
            type="button"
            :title="pinned ? '已钉住展开（点击或按 Esc 取消）' : '钉住展开，移开鼠标不自动收起（Alt+P）'"
            aria-label="钉住灵动岛"
            :aria-pressed="pinned"
            @click="emit('togglePinned')"
          >
            <Icon name="pin" :size="14" :stroke="1.75" />
          </button>
          <button
            v-gsap-press="actionTapPose"
            class="round-action"
            type="button"
            title="设置"
            aria-label="设置"
            @click="emit('openSettings')"
          >
            <Icon name="settings" :size="14" :stroke="1.75" />
          </button>
          <button
            v-gsap-press="actionTapPose"
            class="round-action collapse-action"
            type="button"
            title="收起（Esc）"
            aria-label="收起灵动岛"
            @click="emit('collapse')"
          >
            <Icon name="chevron-down" :size="14" :stroke="1.75" />
          </button>
        </div>
      </div>
    </header>
  </div>
</template>
