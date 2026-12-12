<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from '@/components/Icon.vue'
import type { HubApp } from '@/lib/desktop/types'
import { vGsapHover, vGsapPress } from '@/lib/gsapMotion'
import type { GsapPose } from '@/lib/motionPresets'
import { iconFor } from '@/store'
import type { AppDragState } from '../composables/useAppDragReorder'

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

const appNameTip = ref<{ text: string; x: number; y: number } | null>(null)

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
watch(() => props.expanded, visible => { if (visible) nextTick(scheduleGlide) })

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
      <div class="app-search-box">
        <Icon name="search" :size="13" />
        <input
          :ref="el => bindAppSearchEl(el as HTMLInputElement | null)"
          :value="modelValue"
          type="text"
          spellcheck="false"
          autocomplete="off"
          placeholder="打字筛选应用，回车启动首项…"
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
        :class="{ selected: activeCategoryId === category.id }"
        :aria-pressed="activeCategoryId === category.id"
        @click="emit('selectCategory', category.id)"
      >{{ category.name }}</button>
    </nav>
    <div v-if="!filteredApps.length" class="empty-guide-card" role="status">
      <span class="empty-guide-icon" aria-hidden="true">
        <Icon :name="modelValue ? 'search' : 'grid'" :size="20" />
      </span>
      <strong class="empty-guide-title">{{ modelValue ? '未找到匹配的应用' : '当前分类暂无应用' }}</strong>
      <p class="empty-guide-desc">
        {{ modelValue ? '尝试缩短搜索关键词，或清空筛选查看全部分类。' : '在应用管理中添加常用软件、目录或网址，展开灵动岛即可一键启动。' }}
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
        <span v-if="app.broken" class="broken-dot" aria-hidden="true" />
        <img v-if="iconFor(app.target)" :src="iconFor(app.target)" alt="" draggable="false" />
        <span v-else class="fallback" :style="{ background: app.color }">{{ app.initials }}</span>
        <span v-if="showAppNames" class="app-name is-inline">{{ app.name }}</span>
      </button>
    </div>
  </div>
  <Teleport v-if="ghostTarget" :to="ghostTarget">
    <div
      v-if="expanded && appDrag.active"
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
      v-if="appNameTip && !showAppNames"
      class="app-name-tip"
      :style="{ left: `${appNameTip.x}px`, top: `${appNameTip.y}px` }"
      aria-hidden="true"
    >{{ appNameTip.text }}</div>
  </Teleport>
</template>

<style scoped>
.categories {
  position: relative;
}

.categories button {
  position: relative;
  z-index: 1;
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
