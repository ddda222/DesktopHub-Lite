<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from '@/components/Icon.vue'
import type { HubApp } from '@/lib/desktop/types'
import { vGsapHover, vGsapPress } from '@/lib/gsapMotion'
import type { GsapPose } from '@/lib/motionPresets'
import { iconFor } from '@/store'
import type { AppDragState } from '../composables/useAppDragReorder'

// 延迟加载桌面文件视图，既保持应用页首帧轻量化，也兼容离线单测的隔离编译沙盒。
const DesktopFilesTab = defineAsyncComponent(() => import('./DesktopFilesTab.vue'))

export interface AppCategoryItem {
  id: string
  name: string
}

const props = defineProps<{
  modelValue: string
  categories: ReadonlyArray<AppCategoryItem>
  activeCategoryId: string
  filteredApps: ReadonlyArray<HubApp>
  showAppNames: boolean
  canDragApps: boolean
  appDrag: AppDragState
  expanded: boolean
  /** 拖拽幽灵卡片的挂载宿主（cardShellEl），确保不被 expanded-content 裁切且坐标系一致。 */
  ghostTarget: HTMLElement | null
  actionTapPose?: GsapPose
  actionHoverPose?: GsapPose
  tileTapPose?: GsapPose
  /** 获取当前灵动岛表面元素，用于计算紧凑无字态应用浮标的安全边界。 */
  getDismissSurface: () => HTMLElement | null
  /** 同步绑定应用搜索框 DOM 引用，供键盘直搜聚焦使用。 */
  bindAppSearchEl: (el: HTMLInputElement | null) => void
  /** 同步绑定应用网格 DOM 引用，供拖拽排序与 Flip 动画使用。 */
  bindAppGridEl: (el: HTMLElement | null) => void
  /** 当前是否为流晶主题（分类共享滑行药丸仅在流晶下启用）。 */
  crystal?: boolean
  /** 是否减弱动效（药丸改为即时定位，不做滑行）。 */
  reducedMotion?: boolean
  /** 跨分类搜索命中的优先推荐分类 ID（供分类条高亮引导）。 */
  matchedCategoryId?: string | null
  /** 当前是否处于应用搜索激活态（用于按需显示跨分类高亮与原分类角标）。 */
  searchActive?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  launchFirst: []
  selectCategory: [categoryId: string]
  openAppsSettings: []
  closeContextMenu: []
  tilePointerDown: [event: PointerEvent, app: HubApp]
  tileLostPointerCapture: [event: PointerEvent]
  tileClick: [appId: string, event: MouseEvent]
}>()

const activeTab = ref<'apps' | 'files'>('apps')
const appNameTip = ref<{ text: string; x: number; y: number } | null>(null)

const isSearchActive = computed(() =>
  props.searchActive !== undefined ? props.searchActive : Boolean(props.modelValue.trim())
)

const categoryNameMap = computed(() => {
  const map = new Map<string, string>()
  for (const cat of props.categories) {
    map.set(cat.id, cat.name)
  }
  return map
})

const searchMatchedCategoryIds = computed(() => {
  const set = new Set<string>()
  if (!isSearchActive.value) return set
  if (props.matchedCategoryId) set.add(props.matchedCategoryId)
  for (const app of props.filteredApps) {
    if (app.categoryId) set.add(app.categoryId)
  }
  return set
})

function isCategorySearchMatched(categoryId: string): boolean {
  if (!isSearchActive.value || categoryId === props.activeCategoryId) return false
  if (props.matchedCategoryId === categoryId) return true
  if (categoryId === 'all') return false
  return searchMatchedCategoryIds.value.has(categoryId)
}

function isPrimaryMatchedCategory(categoryId: string): boolean {
  return isSearchActive.value && categoryId !== props.activeCategoryId && props.matchedCategoryId === categoryId
}

function cardCategoryLabel(app: HubApp): string {
  if (!isSearchActive.value) return ''
  if (!app.categoryId || app.categoryId === 'all') return ''
  if (app.categoryId === props.activeCategoryId) return ''
  return categoryNameMap.value.get(app.categoryId) ?? ''
}

function switchTab(tab: 'apps' | 'files'): void {
  if (activeTab.value === tab) return
  activeTab.value = tab
}

const categoriesNav = ref<HTMLElement | null>(null)
/** 分类共享滑行药丸：translate3d + 宽高插值，240ms 强缓出，纯 GPU 合成。 */
const glide = ref({ x: 0, y: 0, w: 0, h: 0, ready: false })
let glideRaf = 0
let glideRo: ResizeObserver | null = null

function measureGlide(): void {
  const nav = categoriesNav.value
  if (!nav) return
  const selected = nav.querySelector<HTMLElement>('button.selected')
  if (!selected) {
    if (glide.value.ready) glide.value = { ...glide.value, ready: false }
    return
  }
  const a = nav.getBoundingClientRect()
  const b = selected.getBoundingClientRect()
  glide.value = {
    x: b.left - a.left + nav.scrollLeft,
    y: b.top - a.top + nav.scrollTop,
    w: b.width,
    h: b.height,
    ready: true
  }
}

function scheduleGlide(): void {
  if (typeof requestAnimationFrame !== 'function') return
  cancelAnimationFrame(glideRaf)
  glideRaf = requestAnimationFrame(measureGlide)
}

watch(() => props.activeCategoryId, () => nextTick(scheduleGlide))
watch(() => props.categories, () => nextTick(scheduleGlide))
watch(() => props.expanded, visible => { if (visible && activeTab.value === 'apps') nextTick(scheduleGlide) })
watch(activeTab, tab => {
  if (tab === 'files') {
    hideAppNameTip()
    emit('closeContextMenu')
    props.bindAppSearchEl(null)
    props.bindAppGridEl(null)
  } else {
    nextTick(scheduleGlide)
  }
})

function showAppNameTip(app: HubApp, event: MouseEvent | FocusEvent): void {
  if (props.showAppNames) return
  const target = event.currentTarget
  if (!(target instanceof HTMLElement)) return
  const rect = target.getBoundingClientRect()
  const surface = props.getDismissSurface()
  const surfaceRect = surface?.getBoundingClientRect()
  const radius = surface ? parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 16 : 16
  // 垂直方向按圆角半径留白；水平方向只在贴边时用极小安全距，保证常规图标下方精确居中。
  const vPad = Math.max(12, radius)
  const hPad = 4
  const left = surfaceRect?.left ?? 0
  const right = surfaceRect?.right ?? window.innerWidth
  const top = surfaceRect?.top ?? 0
  const bottom = surfaceRect?.bottom ?? window.innerHeight
  const textWidth = Array.from(app.name).reduce((w, ch) => w + (ch.charCodeAt(0) > 127 ? 12 : 6.6), 0)
  const tipWidth = Math.min(160, textWidth + 18)
  const tipHeight = 24.5
  const half = tipWidth / 2
  const centerX = rect.left + rect.width / 2
  const minX = left + hPad + half
  const maxX = right - hPad - half
  const x = minX <= maxX ? Math.min(Math.max(centerX, minX), maxX) : (left + right) / 2
  // 优先显示在图标下方；空间不足翻到上方；仍不足则夹紧在面板内边距内。
  const below = rect.bottom + 6
  const above = rect.top - tipHeight - 6
  const y = below + tipHeight <= bottom - vPad
    ? below
    : above >= top + vPad
      ? above
      : Math.min(Math.max(below, top + vPad), bottom - vPad - tipHeight)
  appNameTip.value = { text: app.name, x, y }
}

function hideAppNameTip(): void {
  appNameTip.value = null
}

watch(() => props.showAppNames, visible => {
  if (visible) hideAppNameTip()
})

function onSearchInput(event: Event): void {
  const target = event.target as HTMLInputElement | null
  emit('update:modelValue', target?.value ?? '')
}

function onGridScroll(): void {
  emit('closeContextMenu')
  hideAppNameTip()
}

onMounted(() => {
  if (typeof document === 'undefined') return
  nextTick(scheduleGlide)
  // 字体/分类文案变化会改变按钮宽度，尺寸观察器保证药丸始终贴合真实选中项。
  if (categoriesNav.value && typeof ResizeObserver !== 'undefined') {
    glideRo = new ResizeObserver(scheduleGlide)
    glideRo.observe(categoriesNav.value)
  }
  void document.fonts?.ready.then(scheduleGlide)
})

onBeforeUnmount(() => {
  hideAppNameTip()
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(glideRaf)
  glideRo?.disconnect()
  glideRo = null
})

defineExpose({ hideAppNameTip })
</script>

<template>
  <div class="applications">
    <div class="app-toolbar">
      <div class="launcher-mode-seg" role="tablist" aria-label="应用面板视图切换">
        <button
          v-gsap-press="actionTapPose"
          type="button"
          role="tab"
          class="launcher-mode-btn"
          :class="{ 'is-active': activeTab === 'apps' }"
          :aria-selected="activeTab === 'apps'"
          @click="switchTab('apps')"
        >
          <Icon name="grid" :size="14" />
          <span>应用</span>
        </button>
        <button
          v-gsap-press="actionTapPose"
          type="button"
          role="tab"
          class="launcher-mode-btn"
          :class="{ 'is-active': activeTab === 'files' }"
          :aria-selected="activeTab === 'files'"
          @click="switchTab('files')"
        >
          <Icon name="folder" :size="14" />
          <span>桌面文件</span>
        </button>
      </div>
      <div v-if="activeTab === 'files'" class="launcher-files-hint">
        <span>当前用户桌面 · 自动过滤快捷方式</span>
      </div>
    </div>

    <template v-if="activeTab === 'apps'">
      <div class="app-filter-row">
        <div class="app-search-box">
          <Icon name="search" :size="13" />
          <input
            :ref="el => bindAppSearchEl(el as HTMLInputElement | null)"
            :value="modelValue"
            type="text"
            spellcheck="false"
            autocomplete="off"
            placeholder="筛选应用 / 拼音，回车启动…"
            aria-label="筛选应用"
            @input="onSearchInput"
            @keydown.enter.prevent="emit('launchFirst')"
          />
          <button
            v-if="modelValue"
            class="app-search-clear"
            type="button"
            aria-label="清空应用搜索"
            @click="emit('update:modelValue', '')"
          >
            <Icon name="close" :size="12" />
          </button>
        </div>
        <nav
          ref="categoriesNav"
          class="categories"
          :class="{ 'is-glide-ready': crystal && glide.ready && !reducedMotion }"
          aria-label="应用分类"
        >
          <span
            v-if="crystal && glide.ready && !reducedMotion"
            class="categories-glide"
            :class="{ 'is-ready': glide.ready }"
            :style="{ transform: `translate3d(${glide.x}px, ${glide.y}px, 0)`, width: `${glide.w}px`, height: `${glide.h}px` }"
            aria-hidden="true"
          />
          <button
            v-for="category in categories"
            :key="category.id"
            v-gsap-press="actionTapPose"
            type="button"
            :class="{
              selected: activeCategoryId === category.id,
              'is-search-match': isCategorySearchMatched(category.id),
              'is-primary-match': isPrimaryMatchedCategory(category.id)
            }"
            :aria-pressed="activeCategoryId === category.id"
            @click="emit('selectCategory', category.id)"
          >
            <span v-if="isCategorySearchMatched(category.id)" class="category-match-dot" aria-hidden="true" />
            <span>{{ category.name }}</span>
          </button>
        </nav>
      </div>
      <div v-if="!filteredApps.length" class="empty-guide-card" role="status">
        <span class="empty-guide-icon" aria-hidden="true">
          <Icon :name="modelValue ? 'search' : 'grid'" :size="20" />
        </span>
        <strong class="empty-guide-title">{{ modelValue ? '未找到匹配的应用' : '当前分类暂无应用' }}</strong>
        <p class="empty-guide-desc">
          {{ modelValue ? '尝试缩短搜索关键词或拼音首字母，或清空筛选查看全部分类。' : '在应用管理中添加常用软件、目录或网址，展开灵动岛即可一键启动。' }}
        </p>
        <button
          v-gsap-press="actionTapPose"
          type="button"
          class="empty-guide-cta"
          @click="modelValue ? emit('update:modelValue', '') : emit('openAppsSettings')"
        >
          <Icon :name="modelValue ? 'close' : 'plus'" :size="13" />
          <span>{{ modelValue ? '清空筛选' : '添加常用应用' }}</span>
        </button>
      </div>
      <div
        v-else
        :ref="el => bindAppGridEl(el as HTMLElement | null)"
        class="app-grid scroll-y"
        :class="{ 'with-names': showAppNames, 'is-reordering': appDrag.active }"
        @scroll.passive="onGridScroll"
      >
        <button
          v-for="app in filteredApps"
          :key="app.id"
          v-gsap-hover="appDrag.active ? undefined : actionHoverPose"
          v-gsap-press="appDrag.active ? undefined : tileTapPose"
          :data-app-id="app.id"
          draggable="false"
          class="app-tile"
          :class="{
            'is-broken': !!app.broken,
            'is-draggable': canDragApps,
            'is-drag-source': appDrag.active && appDrag.appId === app.id,
            'is-drag-over-before': appDrag.active && appDrag.overId === app.id && appDrag.overEdge === 'before',
            'is-drag-over-after': appDrag.active && appDrag.overId === app.id && appDrag.overEdge === 'after'
          }"
          type="button"
          :aria-label="app.broken ? `${app.name}（目标已失效）` : app.name"
          @pointerdown="emit('tilePointerDown', $event, app)"
          @lostpointercapture="emit('tileLostPointerCapture', $event)"
          @mouseenter="showAppNameTip(app, $event)"
          @mouseleave="hideAppNameTip"
          @focus="showAppNameTip(app, $event)"
          @blur="hideAppNameTip"
          @dragstart.prevent
          @click="emit('tileClick', app.id, $event)"
        >
          <span v-if="cardCategoryLabel(app)" class="app-cat-badge" aria-hidden="true">{{ cardCategoryLabel(app) }}</span>
          <span v-if="app.broken" class="broken-dot" aria-hidden="true" />
          <img v-if="iconFor(app.target)" :src="iconFor(app.target)" alt="" draggable="false" />
          <span v-else class="fallback" :style="{ background: app.color }">{{ app.initials }}</span>
          <span v-if="showAppNames" class="app-name is-inline">{{ app.name }}</span>
        </button>
      </div>
    </template>
    <DesktopFilesTab
      v-else
      :action-tap-pose="actionTapPose"
      :reduced-motion="reducedMotion"
    />
  </div>
  <Teleport v-if="ghostTarget" :to="ghostTarget">
    <div
      v-if="expanded && activeTab === 'apps' && appDrag.active"
      class="app-drag-ghost"
      :style="{ left: `${appDrag.ghostX}px`, top: `${appDrag.ghostY}px` }"
      aria-hidden="true"
    >
      <img v-if="iconFor(appDrag.appTarget)" :src="iconFor(appDrag.appTarget)" alt="" draggable="false" />
      <span v-else class="fallback" :style="{ background: appDrag.appColor }">{{ appDrag.appInitials }}</span>
      <span class="app-drag-ghost-name">{{ appDrag.appName }}</span>
    </div>
  </Teleport>
  <Teleport to="body">
    <div
      v-if="appNameTip && !showAppNames && activeTab === 'apps'"
      class="app-name-tip"
      :style="{ left: `${appNameTip.x}px`, top: `${appNameTip.y}px` }"
      aria-hidden="true"
    >{{ appNameTip.text }}</div>
  </Teleport>
</template>

<style scoped>
.app-toolbar {
  flex-wrap: wrap;
  gap: 6px;
}

.launcher-mode-seg {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 32px;
  padding: 3px;
  border-radius: var(--r-tile, 8px);
  background: var(--well-bg);
  border: 1px solid var(--line);
  box-shadow: var(--well-shadow);
}

.launcher-mode-btn {
  height: 24px;
  padding: 0 9px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background var(--dur-fast) var(--ease),
    border-color var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease),
    box-shadow var(--dur-fast) var(--ease);
}

.launcher-mode-btn:hover:not(.is-active) {
  color: var(--text);
  background: var(--hover);
}

.launcher-mode-btn.is-active {
  background: var(--tile-surface);
  color: var(--accent-ink, var(--accent));
  font-weight: 600;
  border-color: color-mix(in srgb, var(--accent) 28%, var(--line));
  box-shadow: var(--seg-thumb-shadow, 0 1px 2px rgb(0 0 0 / 0.14));
}

.launcher-mode-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.launcher-files-hint {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  height: 32px;
  padding: 0 4px;
  color: var(--text-3);
  font-size: 11px;
}

.launcher-files-hint span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.categories {
  position: relative;
}

.categories button {
  position: relative;
  z-index: 1;
  gap: 5px;
}

.category-match-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex: none;
  background: var(--accent);
}

.app-cat-badge {
  position: absolute;
  top: 2px;
  left: 2px;
  z-index: 2;
  max-width: calc(100% - 10px);
  height: 12px;
  padding: 0 3px;
  border-radius: 3px;
  border: 1px solid color-mix(in srgb, var(--accent) 38%, var(--line-strong));
  background: var(--surface);
  color: var(--accent-ink, var(--accent));
  font-size: 8.5px;
  font-weight: 600;
  line-height: 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.14);
}

/* 分类共享滑行药丸：仅 transform/width/height 变化，240ms 强缓出，GPU 合成不触发重绘。 */
.categories-glide {
  position: absolute;
  left: 0;
  top: 0;
  z-index: 0;
  box-sizing: border-box;
  border-radius: 999px;
  pointer-events: none;
  opacity: 0;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.4) 0%, rgba(226, 241, 255, 0.2) 100%);
  border: 1px solid rgba(255, 255, 255, 0.54);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.62),
    0 2px 8px rgba(15, 23, 42, 0.05);
  transition:
    transform 240ms cubic-bezier(0.23, 1, 0.32, 1),
    width 240ms cubic-bezier(0.23, 1, 0.32, 1),
    height 240ms cubic-bezier(0.23, 1, 0.32, 1),
    opacity var(--dur-fast) var(--ease);
  will-change: transform, width, height;
}

.categories-glide.is-ready {
  opacity: 1;
}

@media (prefers-reduced-motion: reduce) {
  .categories-glide {
    transition: opacity var(--dur-fast) var(--ease);
  }
}
</style>

<style>
/* ==================== 特色主题细分适配（非 scoped 块防 Vue :global 后置截断） ==================== */
.island .applications .categories button.is-search-match {
  border-color: color-mix(in srgb, var(--accent) 46%, var(--line));
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  color: var(--text);
}

.island .applications .categories button.is-primary-match {
  border-color: color-mix(in srgb, var(--accent) 72%, var(--line));
  background: color-mix(in srgb, var(--accent) 16%, transparent);
  font-weight: 600;
}

:root[data-theme='crystal'] .island .applications .categories button.is-search-match {
  border-color: rgba(29, 111, 230, 0.42);
  background: rgba(29, 111, 230, 0.12);
  color: var(--text);
}

:root[data-theme='crystal'] .island .applications .categories button.is-primary-match {
  border-color: rgba(29, 111, 230, 0.65);
  background: rgba(29, 111, 230, 0.18);
  color: var(--accent-ink, #1746b3);
  font-weight: 600;
}

.island.variant-pixel .applications .categories button.is-search-match {
  border-color: #facc15;
  color: #fef08a;
}

.island.variant-blueprint .applications .categories button.is-search-match {
  border-style: solid;
  border-color: #fde047;
  color: #fde047;
}

.island.variant-neon .applications .categories button.is-search-match {
  border-color: #00f0ff;
  color: #00f0ff;
}

.island.variant-pixel .applications .launcher-mode-seg {
  border-radius: 0;
  border: 2px solid #0f0d1a;
  background: #252e27;
}

.island.variant-pixel .applications .launcher-mode-btn {
  border-radius: 0;
  color: #cbd5e1;
  font-family: var(--font-mono);
}

.island.variant-pixel .applications .launcher-mode-btn.is-active {
  background: #facc15;
  color: #0f0d1a;
  border-color: #0f0d1a;
  box-shadow: none;
}

.island.variant-pixel .applications .app-cat-badge {
  border-radius: 0;
  background: #0f0d1a;
  color: #facc15;
  border-color: #facc15;
}

.island.variant-blueprint .applications .launcher-mode-seg {
  border-radius: 1px;
  border: 1px dashed rgba(186, 230, 253, 0.45);
  background: rgba(8, 33, 63, 0.65);
}

.island.variant-blueprint .applications .launcher-mode-btn {
  border-radius: 1px;
  font-family: var(--font-mono);
}

.island.variant-blueprint .applications .launcher-mode-btn.is-active {
  background: #fde047;
  color: #092241;
  border-color: #fef08a;
  box-shadow: none;
}

.island.variant-blueprint .applications .app-cat-badge {
  border-radius: 1px;
  background: #08203e;
  color: #fde047;
  border-color: rgba(253, 224, 71, 0.72);
}

.island.variant-mecha .applications .launcher-mode-seg {
  border-radius: 3px;
}

.island.variant-mecha .applications .launcher-mode-btn {
  border-radius: 2px;
  font-family: var(--font-mono);
}

.island.variant-mecha .applications .launcher-mode-btn.is-active {
  background: var(--accent);
  color: #111318;
  border-color: var(--accent);
  box-shadow: none;
}

.island.variant-neon .applications .launcher-mode-seg {
  border-radius: 9px;
  border-color: rgba(255, 43, 214, 0.34);
  background: rgba(16, 8, 30, 0.78);
}

.island.variant-neon .applications .launcher-mode-btn.is-active {
  background: linear-gradient(90deg, rgba(255, 43, 214, 0.36), rgba(0, 240, 255, 0.24));
  color: var(--text);
  border-color: #00f0ff;
}

:root[data-theme='crystal'] .applications .launcher-mode-btn.is-active {
  background: rgba(255, 255, 255, 0.9);
  color: #1d4ed8;
  border-color: rgba(29, 111, 230, 0.34);
}

:root[data-theme='crystal'] :is(
  .island:not(.shape-split)[data-crystal-backdrop-tone='dark'],
  .island.shape-split .is-split-card[data-crystal-backdrop-tone='dark']
) .applications .launcher-mode-seg {
  background: rgba(255, 255, 255, 0.1);
  border-color: rgba(255, 255, 255, 0.2);
}

:root[data-theme='crystal'] :is(
  .island:not(.shape-split)[data-crystal-backdrop-tone='dark'],
  .island.shape-split .is-split-card[data-crystal-backdrop-tone='dark']
) .applications .launcher-mode-btn {
  color: rgba(241, 245, 249, 0.84);
}

:root[data-theme='crystal'] :is(
  .island:not(.shape-split)[data-crystal-backdrop-tone='dark'],
  .island.shape-split .is-split-card[data-crystal-backdrop-tone='dark']
) .applications .launcher-mode-btn:hover:not(.is-active) {
  color: #ffffff;
}

:root[data-theme='crystal'] :is(
  .island:not(.shape-split)[data-crystal-backdrop-tone='dark'],
  .island.shape-split .is-split-card[data-crystal-backdrop-tone='dark']
) .applications .launcher-mode-btn.is-active {
  background: rgba(96, 165, 250, 0.32);
  color: #ffffff;
  border-color: rgba(147, 197, 253, 0.56);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.26);
}

:root[data-theme='crystal'] :is(
  .island:not(.shape-split)[data-crystal-backdrop-tone='dark'],
  .island.shape-split .is-split-card[data-crystal-backdrop-tone='dark']
) .applications .categories-glide {
  background: linear-gradient(180deg, rgba(96, 165, 250, 0.34) 0%, rgba(59, 130, 246, 0.26) 100%);
  border-color: rgba(147, 197, 253, 0.58);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.32),
    0 2px 8px rgba(0, 0, 0, 0.24);
}
</style>
