<script setup lang="ts">
import { islandPageStatus } from '../pageStatus'
/**
 * 灵动岛顶栏组件（统一承载三种零突变导航形态）：
 * - dock（默认 · 图标坞）：左 7 枚等宽 28px 图标槽 + 滑动背板与底部 10px 强调灯 + 定宽当前视图短名，右精简工具区；
 * - dual（双层均分）：上层 24px 标题控制条 + 下层 7 等分全宽分段栏（带平滑滑动背板，极窄自动隐字保图标）；
 * - rail（左侧竖轨）：顶部仅留 28px 极净标题控制条，7 项主导航由左侧 36px 固定竖轨承载。
 * 右侧工具区严格克制：状态信号组（按需显隐）+ 细分割线 + 截图识字 + 细分割线 + 窗口控制组（常驻/钉住/设置/收起）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from '@/components/Icon.vue'
import LiquidGlassButtonGroup from '@/components/liquid/LiquidGlassButtonGroup.vue'
import LiquidGlassLens from '@/components/liquid/LiquidGlassLens.vue'
import type { IconName } from '@/components/icon-data'
import type { TaskState } from '@/features/pack/useTaskRunner'
import { vGsapPress } from '@/lib/gsapMotion'
import type { IslandNavLayout } from '@/lib/islandNavLayouts'
import { useCrystalThemeActive } from '@/lib/liquidGlass/useGlassHost'
import type { GsapPose } from '@/lib/motionPresets'

export type IslandSectionValue =
  | 'applications'
  | 'clipboard'
  | 'translation'
  | 'files'
  | 'audio'
  | 'pack'
  | 'routing'
  | 'sticky'

export interface ToolbarSectionItem {
  readonly value: IslandSectionValue
  readonly label: string
  readonly shortLabel: string
  readonly icon: IconName
}

const props = defineProps<{
  blockingApproval: boolean
  isSplit: boolean
  expanded: boolean
  navLayout: IslandNavLayout
  compactToolbarSignals: boolean
  compactModeNavLabels: boolean
  isTightPack: boolean
  sections: ReadonlyArray<ToolbarSectionItem>
  page: IslandSectionValue
  /** 当前指针悬停的主导航项（仅用于 dock 旁侧文字槽与 rail 顶部标题位原位轻预览）。 */
  hoveredSection?: IslandSectionValue | null
  viewingMail: boolean
  viewingOrcaActivity: boolean
  ocrPanelOpen: boolean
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
  /** 同步绑定导航栏容器 DOM 引用（dock / dual / segment 形态使用，携带槽位标识避免切形态卸载误清零）。 */
  bindModeNavEl: (el: HTMLElement | null, slot?: 'dock' | 'dual' | 'segment') => void
}>()

const emit = defineEmits<{
  splitPointerDown: [event: PointerEvent]
  splitClick: [event: MouseEvent]
  tabHoverEnter: [page: IslandSectionValue]
  tabHoverCancel: []
  navHoverChange: [page: IslandSectionValue | null]
  tabClick: [page: IslandSectionValue]
  openPackConsole: []
  openQuestionCard: []
  toggleOrcaActivity: []
  toggleMail: []
  ocrClick: []
  ocrContextMenu: []
  toggleKeepCapsule: []
  togglePinned: []
  openTrayDrawer: []
  openSettings: []
  collapse: []
}>()

const isCrystal = useCrystalThemeActive()
const auxiliaryActive = computed(
  () => props.viewingMail || props.viewingOrcaActivity || props.ocrPanelOpen
)

const activeSectionIndex = computed(() => {
  if (auxiliaryActive.value) return -1
  return props.sections.findIndex(sec => sec.value === props.page)
})

/**
 * 当前页实时状态完整句子：仅 dual / rail / segment 顶标题与悬停提示使用。
 * dock（图标坞）顶部不显示实时状态，52px 定宽槽只显示当前分类名。
 * 辅助面板（截图识字 / Orca 动态 / 邮件）打开时不显示页面状态。
 */
const liveStatusFull = computed(() =>
  auxiliaryActive.value ? '' : (islandPageStatus as Record<string, string>)[props.page] || ''
)

const currentViewTitle = computed(() => {
  if (props.ocrPanelOpen) return '截图识字'
  if (props.viewingOrcaActivity) return 'Orca 动态'
  if (props.viewingMail) return '最近邮件'
  if (liveStatusFull.value) return liveStatusFull.value
  return props.sections.find(sec => sec.value === props.page)?.label ?? '应用'
})

const currentViewShortTitle = computed(() => {
  if (props.ocrPanelOpen) return '识字'
  if (props.viewingOrcaActivity) return '动态'
  if (props.viewingMail) return '邮件'
  return props.sections.find(sec => sec.value === props.page)?.label ?? '应用'
})

/** 当前悬停项对应的导航元数据（仅 dock / rail 形态原位轻预览使用）。 */
const hoveredSectionItem = computed(() => {
  if (!props.hoveredSection || (props.navLayout !== 'dock' && props.navLayout !== 'rail')) return null
  return props.sections.find(sec => sec.value === props.hoveredSection) ?? null
})

/** 悬停非当前项时启用轻微柔化色；悬停当前项时保持原样不变。 */
const isNavHoverPreview = computed(() => {
  if (!hoveredSectionItem.value) return false
  return auxiliaryActive.value || hoveredSectionItem.value.value !== props.page
})

const displayViewTitle = computed(() =>
  props.navLayout === 'rail' && hoveredSectionItem.value
    ? hoveredSectionItem.value.label
    : currentViewTitle.value
)

const displayDockTitle = computed(() =>
  props.navLayout === 'dock' && hoveredSectionItem.value
    ? hoveredSectionItem.value.label
    : currentViewShortTitle.value
)

/** dock 顶部不显示实时状态：不显示状态点（非 dock 形态不消费此值）。 */
const dockShowsStatusDot = computed(() => props.navLayout !== 'dock' && !!liveStatusFull.value)
/** dock 定宽槽悬停提示只给分类名，不放状态句子；悬停预览其他分类时不放提示。 */
const dockPillTooltip = computed(() =>
  props.navLayout === 'dock' && hoveredSectionItem.value ? undefined : currentViewShortTitle.value
)
const statusTooltip = computed(() => liveStatusFull.value || undefined)

const sliderStyle = computed(() => {
  const idx = activeSectionIndex.value
  return {
    '--active-idx': idx >= 0 ? idx : 0,
    opacity: idx >= 0 ? 1 : 0
  }
})

function onChromePointerDown(event: PointerEvent): void {
  // 全形态展开态按住顶栏空白区均可拖动窗口（useWindowDrag 内部会自动放行所有按钮与输入控件）
  emit('splitPointerDown', event)
}

function onChromeClick(event: MouseEvent): void {
  emit('splitClick', event)
}

/** 稳定的模板 ref 回调，避免重渲染期 inline 匿名函数触发冗余 null 抖动。 */
function setChromeRef(el: unknown): void {
  props.bindChromeEl(el as HTMLElement | null)
}

function setDockModeNavRef(el: unknown): void {
  props.bindModeNavEl(el as HTMLElement | null, 'dock')
}

function setDualModeNavRef(el: unknown): void {
  props.bindModeNavEl(el as HTMLElement | null, 'dual')
}

function setSegmentModeNavRef(el: unknown): void {
  props.bindModeNavEl(el as HTMLElement | null, 'segment')
}

/* ---------- 新版图标坞：8 分类 + 末格「⋯」菜单（键盘可访问） ---------- */
const moreMenuOpen = ref(false)
const moreBtnEl = ref<HTMLElement | null>(null)
const moreMenuEl = ref<HTMLElement | null>(null)
const dockTabStopIndex = computed(() => (activeSectionIndex.value >= 0 ? activeSectionIndex.value : 0))

function closeMoreMenu(restoreFocus = false): void {
  if (!moreMenuOpen.value) return
  moreMenuOpen.value = false
  if (restoreFocus) {
    void nextTick(() => moreBtnEl.value?.focus({ preventScroll: true }))
  }
}

defineExpose({ closeMoreMenu })

async function openMoreMenu(): Promise<void> {
  moreMenuOpen.value = true
  await nextTick()
  const first = moreMenuEl.value?.querySelector<HTMLElement>('.more-item')
  first?.focus({ preventScroll: true })
}

function toggleMoreMenu(): void {
  if (moreMenuOpen.value) closeMoreMenu(false)
  else void openMoreMenu()
}

function onDockTabClick(value: IslandSectionValue): void {
  closeMoreMenu(false)
  emit('tabClick', value)
}

function onDockKeydown(event: KeyboardEvent): void {
  const nav = event.currentTarget as HTMLElement | null
  if (!nav) return
  // 菜单关闭后焦点回到 ⋯ 触发按钮，长按 Enter/Space 的自动重复不能再次触发点击把菜单重新掀开
  if (event.repeat && (event.key === 'Enter' || event.key === ' ') && event.target === moreBtnEl.value) {
    event.preventDefault()
    return
  }
  const items = Array.from(nav.querySelectorAll<HTMLElement>('button'))
  const at = items.indexOf(document.activeElement as HTMLElement)
  let next = -1
  if (event.key === 'ArrowRight') next = at < 0 ? 0 : (at + 1) % items.length
  else if (event.key === 'ArrowLeft') next = at < 0 ? 0 : (at - 1 + items.length) % items.length
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = items.length - 1
  else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && document.activeElement === moreBtnEl.value) {
    event.preventDefault()
    void openMoreMenu()
    return
  }
  if (next >= 0) {
    event.preventDefault()
    items[next]?.focus({ preventScroll: true })
  }
}

function onMenuKeydown(event: KeyboardEvent): void {
  const menu = event.currentTarget as HTMLElement | null
  if (!menu) return
  const items = Array.from(menu.querySelectorAll<HTMLElement>('.more-item:not([disabled])'))
  const at = items.indexOf(document.activeElement as HTMLElement)
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    items[(at + 1) % items.length]?.focus({ preventScroll: true })
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    items[(at - 1 + items.length) % items.length]?.focus({ preventScroll: true })
  } else if (event.key === 'Home') {
    event.preventDefault()
    items[0]?.focus({ preventScroll: true })
  } else if (event.key === 'End') {
    event.preventDefault()
    items[items.length - 1]?.focus({ preventScroll: true })
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeMoreMenu(true)
  } else if (event.key === 'Tab') {
    // 显式把焦点交还给触发按钮，避免 Tab 落进 110ms 退场动画里的旧菜单项后掉到 body
    event.preventDefault()
    event.stopPropagation()
    closeMoreMenu(true)
  }
}

function chooseOcr(): void {
  if (!moreMenuOpen.value) return
  closeMoreMenu(true)
  emit('ocrClick')
}

function chooseOcrContext(): void {
  if (!moreMenuOpen.value) return
  closeMoreMenu(false)
  emit('ocrContextMenu')
}

function chooseKeepCapsule(): void {
  if (!moreMenuOpen.value || props.togglingKeepCapsule) return
  closeMoreMenu(true)
  emit('toggleKeepCapsule')
}

function choosePinned(): void {
  if (!moreMenuOpen.value) return
  closeMoreMenu(true)
  emit('togglePinned')
}

function chooseTrayDrawer(): void {
  if (!moreMenuOpen.value) return
  closeMoreMenu(false)
  emit('openTrayDrawer')
}

function chooseSettings(): void {
  if (!moreMenuOpen.value) return
  closeMoreMenu(true)
  emit('openSettings')
}

function onDocPointerDown(event: PointerEvent): void {
  if (!moreMenuOpen.value) return
  const target = event.target as Node | null
  if (!target) return
  if (moreMenuEl.value?.contains(target) || moreBtnEl.value?.contains(target)) return
  closeMoreMenu(false)
}

function onDocKeydown(event: KeyboardEvent): void {
  if (!moreMenuOpen.value || event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  closeMoreMenu(true)
}

watch(
  () => props.expanded,
  expandedNow => {
    if (!expandedNow) closeMoreMenu(false)
  }
)

watch(
  () => [props.page, props.viewingMail, props.viewingOrcaActivity, props.ocrPanelOpen, props.blockingApproval, props.isSplit, props.navLayout],
  () => closeMoreMenu(false)
)

onMounted(() => {
  document.addEventListener('pointerdown', onDocPointerDown, true)
  document.addEventListener('keydown', onDocKeydown, true)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  document.removeEventListener('keydown', onDocKeydown, true)
})
</script>

<template>
  <div
    :ref="setChromeRef"
    v-show="!blockingApproval"
    class="island-chrome"
    :class="[
      `nav-layout-${navLayout}`,
      { 'is-split-chrome': isSplit }
    ]"
    :inert="!expanded"
    @pointerdown="onChromePointerDown"
    @click="onChromeClick"
  >
    <header
      class="toolbar choreo-tier-1"
      :class="[
        `layout-${navLayout}`,
        {
          'is-dense-signals': compactToolbarSignals,
          'is-compact-nav': compactModeNavLabels,
          'is-tight-pack': isTightPack
        }
      ]"
    >
      <!-- ==================== 方案 A（dock · 单行铺满图标坞 + ⋯ 菜单） ==================== -->
      <template v-if="navLayout === 'dock'">
        <div class="topbar" :class="{ 'is-more-open': moreMenuOpen }">
          <nav
            :ref="setDockModeNavRef"
            class="drow"
            aria-label="灵动岛功能"
            @keydown="onDockKeydown"
            @mouseleave="emit('tabHoverCancel'); emit('navHoverChange', null)"
          >
            <button
              v-for="(section, index) in sections"
              :key="section.value"
              v-gsap-press="actionTapPose"
              type="button"
              class="d-item"
              :class="{ selected: !auxiliaryActive && page === section.value }"
              :tabindex="index === dockTabStopIndex ? 0 : -1"
              :aria-label="section.label"
              :aria-pressed="!auxiliaryActive && page === section.value"
              @mouseenter="emit('tabHoverEnter', section.value); emit('navHoverChange', section.value)"
              @mouseleave="emit('tabHoverCancel')"
              @click="onDockTabClick(section.value)"
            >
              <Icon :name="section.icon" :size="14" :stroke="1.75" />
            </button>
            <button
              id="island-more-trigger"
              ref="moreBtnEl"
              v-gsap-press="actionTapPose"
              type="button"
              class="d-item more-slot"
              aria-label="更多操作"
              aria-haspopup="menu"
              aria-controls="island-more-menu"
              :aria-expanded="moreMenuOpen"
              @click.stop="toggleMoreMenu"
            >
              <Icon name="more" :size="14" :stroke="1.75" />
            </button>
          </nav>

          <Transition name="more-menu">
            <div
              v-if="moreMenuOpen"
              id="island-more-menu"
              ref="moreMenuEl"
              class="more-menu"
              role="menu"
              aria-labelledby="island-more-trigger"
              @keydown="onMenuKeydown"
              @pointerdown.stop
              @click.stop
              @contextmenu.stop.prevent
            >
              <button
                type="button"
                class="more-item"
                role="menuitem"
                @click="chooseOcr"
                @contextmenu.stop.prevent="chooseOcrContext"
              >
                <span class="mi"><Icon name="scan-text" :size="15" :stroke="1.75" /></span>
                <span>截图识字</span>
                <span class="sc">{{ ocrShortcut || 'Ctrl+Shift+O' }}</span>
              </button>
              <button
                type="button"
                class="more-item"
                :class="{ on: keepCapsuleVisible }"
                role="menuitemcheckbox"
                :aria-checked="keepCapsuleVisible"
                :disabled="togglingKeepCapsule"
                @click="chooseKeepCapsule"
              >
                <span class="mi"><Icon name="eye" :size="15" :stroke="1.75" /></span>
                <span>胶囊常驻</span>
                <span class="tick"><Icon name="check" :size="15" :stroke="1.75" /></span>
              </button>
              <button
                type="button"
                class="more-item"
                :class="{ on: pinned }"
                role="menuitemcheckbox"
                :aria-checked="pinned"
                @click="choosePinned"
              >
                <span class="mi"><Icon name="pin" :size="15" :stroke="1.75" /></span>
                <span>钉住展开</span>
                <span class="tick"><Icon name="check" :size="15" :stroke="1.75" /></span>
              </button>
              <div class="more-sep" role="separator"></div>
              <button
                type="button"
                class="more-item"
                role="menuitem"
                @click="chooseTrayDrawer"
              >
                <span class="mi"><Icon name="tray" :size="15" :stroke="1.75" /></span>
                <span>系统托盘</span>
              </button>
              <button
                type="button"
                class="more-item"
                role="menuitem"
                @click="chooseSettings"
              >
                <span class="mi"><Icon name="settings" :size="15" :stroke="1.75" /></span>
                <span>设置…</span>
              </button>
            </div>
          </Transition>
        </div>
      </template>
      <!-- ==================== 方案 B（dual · 双层均分） & 方案 C（rail · 顶标题控制条） ==================== -->
      <template v-else>
        <div class="dual-top-row" :class="{ 'is-rail-topbar': navLayout === 'rail' }">
          <div
            class="view-title-pill"
            :class="{ 'is-preview': navLayout === 'rail' && isNavHoverPreview }"
            :title="navLayout === 'rail' && hoveredSectionItem ? undefined : statusTooltip"
          >
            <span class="view-title-dot" aria-hidden="true" />
            <span class="view-title-text">{{ displayViewTitle }}</span>
          </div>

          <div class="tools">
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
                  :title="`${runTaskName || '控制台'}：${packLiveSummary}（点击切回控制台）`"
                  @click="emit('openPackConsole')"
                >
                  <span class="pill-dot" aria-hidden="true" />
                  <span class="pill-text">{{ packPhaseLabel || '任务' }}</span>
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

            <div class="tool-group is-actions" role="group" aria-label="快捷动作">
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
            </div>
            <span class="tool-divider" aria-hidden="true" />

            <LiquidGlassButtonGroup
              class="tool-group is-controls"
              compact
              aria-label="窗口控制"
            >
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
            </LiquidGlassButtonGroup>
          </div>
        </div>

        <!-- 方案 B 第二层：全宽 7 等分分段栏（零突变） -->
        <nav
          v-if="navLayout === 'dual'"
          :ref="setDualModeNavRef"
          class="mode-nav is-dual"
          aria-label="灵动岛功能"
          @mouseleave="emit('tabHoverCancel')"
        >
          <LiquidGlassLens
            v-if="isCrystal"
            :value="auxiliaryActive ? null : page"
            orientation="horizontal"
            compact
            ice
            restrained
            :tight-pack="isTightPack"
            item-selector="button"
            highlight-selector="button.selected"
          />
          <span class="dual-seg-thumb" :style="sliderStyle" aria-hidden="true" />
          <button
            v-for="section in sections"
            :key="section.value"
            v-gsap-press="actionTapPose"
            type="button"
            :aria-label="section.label"
            :aria-pressed="!auxiliaryActive && page === section.value"
            :class="{ selected: !auxiliaryActive && page === section.value }"
            @mouseenter="emit('tabHoverEnter', section.value)"
            @mouseleave="emit('tabHoverCancel')"
            @click="emit('tabClick', section.value)"
          >
            <Icon :name="section.icon" :size="13" :stroke="1.75" />
            <span class="dual-short-label">{{ section.shortLabel }}</span>
          </button>
        </nav>

        <!-- 方案 D：segment 文字分段（复用 dual 第二层的同一外壳高度，仅文字、7 列等分、零描边零发光） -->
        <nav
          v-else-if="navLayout === 'segment'"
          :ref="setSegmentModeNavRef"
          class="mode-nav is-segment"
          aria-label="灵动岛功能"
          @mouseleave="emit('tabHoverCancel')"
        >
          <LiquidGlassLens
            v-if="isCrystal"
            :value="auxiliaryActive ? null : page"
            orientation="horizontal"
            compact
            restrained
            tint
            :tight-pack="isTightPack"
            item-selector="button"
            highlight-selector="button.selected"
          />
          <span class="segment-thumb" :style="sliderStyle" aria-hidden="true" />
          <button
            v-for="section in sections"
            :key="section.value"
            v-gsap-press="actionTapPose"
            type="button"
            :aria-label="section.label"
            :aria-pressed="!auxiliaryActive && page === section.value"
            :class="{ selected: !auxiliaryActive && page === section.value }"
            @mouseenter="emit('tabHoverEnter', section.value)"
            @mouseleave="emit('tabHoverCancel')"
            @click="emit('tabClick', section.value)"
          >
            <span class="segment-label">{{ section.shortLabel }}</span>
          </button>
        </nav>
      </template>
    </header>
  </div>
</template>
