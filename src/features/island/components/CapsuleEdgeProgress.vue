<script setup lang="ts">
/**
 * CapsuleEdgeProgress — 收起态胶囊沿边发丝进度环（SVG `<rect>` 叠加层）。
 *
 * 设计红线：
 * - 严格使用绝对定位、`pointer-events: none`、`inset: 0` 贴合 `.capsule` 外轮廓的 SVG `<rect>`；
 * - 通过 `ResizeObserver` 实时同步宿主 `.capsule` 宽高及计算圆角（`rx` / `ry` 自动钳制在 `min(w, h) / 2`）；
 * - `<rect>` 内缩贴合 `.capsule` 内侧 0～2px，禁用旋转 `conic-gradient` 伪元素与外溢 `box-shadow`，绝不被 Win32 HRGN 裁切；
 * - 无活跃任务时彻底不渲染 `<svg>`（零 DOM / 零动画开销），请求结束平滑收尾后立即卸载；
 * - 完整支持 8 套主题差异化质感与 `prefers-reduced-motion: reduce` 静态降级。
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue'
import {
  clampUnit,
  getEdgeProgressThemeStyle,
  type EdgeProgressState,
  type EdgeProgressThemeId,
  type EdgeProgressTone
} from '../edgeProgress'

const props = withDefaults(
  defineProps<{
    state: EdgeProgressState
    theme?: EdgeProgressThemeId
    reduced?: boolean
    visible?: boolean
    /** 贴顶形态（notch / split）整岛单路径外轮廓，与 LiquidSkin 共享 buildNotchPath().strokePath */
    customPath?: string
    /** 宿主外框逻辑宽度（px） */
    width?: number
    /** 宿主外框逻辑高度（px） */
    height?: number
    /** 悬浮形态外框圆角半径（px） */
    cornerRadius?: number
  }>(),
  {
    theme: 'dark',
    reduced: false,
    visible: true,
    customPath: '',
    width: 0,
    height: 0,
    cornerRadius: -1
  }
)

interface HostBox {
  w: number
  h: number
  rx: number
  ry: number
}

const uid = useId().replace(/[^a-z0-9-]/gi, '')
const gradientId = `capsule-edge-grad-${uid}`

const svgEl = ref<SVGSVGElement | null>(null)
const shouldRender = shallowRef(false)
const isClosing = shallowRef(false)
const systemReduced = shallowRef(
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false
)

const themeStyle = computed(() => getEdgeProgressThemeStyle(props.theme))
const box = shallowRef<HostBox>({
  w: props.width > 2 ? props.width : 160,
  h: props.height > 2 ? props.height : 32,
  rx: props.cornerRadius >= 0 ? props.cornerRadius : themeStyle.value.fallbackRadius,
  ry: props.cornerRadius >= 0 ? props.cornerRadius : themeStyle.value.fallbackRadius
})

// 保留最后一次活跃状态用于请求结束瞬间平滑淡出收尾
const snapshotState = shallowRef<EdgeProgressState>({ ...props.state })
const renderedProgress = shallowRef(clampUnit(props.state.progress))

let resizeObserver: ResizeObserver | null = null
let closeTimer: ReturnType<typeof setTimeout> | undefined
let smoothRafId = 0
let smoothLastTs = 0
let smoothTarget = clampUnit(props.state.progress)
let reducedMedia: MediaQueryList | null = null

const effectiveReduced = computed(() => props.reduced || systemReduced.value)
const effectiveActive = computed(() => props.visible && props.state.active)
const trimmedCustomPath = computed(() => props.customPath.trim())
const isCustomContour = computed(() => trimmedCustomPath.value.length > 0)
const viewBoxWidth = computed(() =>
  isCustomContour.value && props.width > 2 ? roundCoord(props.width) : roundCoord(Math.max(4, box.value.w))
)
const viewBoxHeight = computed(() =>
  isCustomContour.value && props.height > 2 ? roundCoord(props.height) : roundCoord(Math.max(4, box.value.h))
)

const activeTone = computed<EdgeProgressTone>(() =>
  effectiveActive.value ? props.state.tone : snapshotState.value.tone
)
const activeIndeterminate = computed(() =>
  effectiveActive.value ? props.state.indeterminate : snapshotState.value.indeterminate
)
const activeGradientStops = computed(() => themeStyle.value.gradientStops?.[activeTone.value] ?? null)
const useGradient = computed(() => Boolean(activeGradientStops.value))

const rectGeometry = computed(() => {
  const style = themeStyle.value
  const w = Math.max(4, box.value.w)
  const h = Math.max(4, box.value.h)
  const inset = Math.min(style.inset, Math.min(w, h) / 4)
  const rectW = Math.max(1, w - inset * 2)
  const rectH = Math.max(1, h - inset * 2)
  const maxInnerR = Math.max(0, Math.min(rectW, rectH) / 2)
  const rawRx = props.cornerRadius >= 0 ? props.cornerRadius : box.value.rx
  const rawRy = props.cornerRadius >= 0 ? props.cornerRadius : box.value.ry
  const rx = rawRx <= 0 ? 0 : Math.max(0, Math.min(rawRx - inset, maxInnerR))
  const ry = rawRy <= 0 ? 0 : Math.max(0, Math.min(rawRy - inset, maxInnerR))
  return {
    x: roundCoord(inset),
    y: roundCoord(inset),
    w: roundCoord(rectW),
    h: roundCoord(rectH),
    rx: roundCoord(rx),
    ry: roundCoord(ry)
  }
})

const arcStrokeAttrs = computed(() => {
  if (activeIndeterminate.value) {
    return {
      dasharray: '24 76',
      dashoffset: effectiveReduced.value ? '0' : undefined,
      opacity: effectiveReduced.value ? 0.78 : 1
    }
  }
  const pct = clampUnit(renderedProgress.value) * 100
  const offset = Math.max(0, Math.min(100, 100 - pct))
  return {
    dasharray: '100 104',
    dashoffset: offset.toFixed(2),
    opacity: pct <= 0.4 ? 0 : 1
  }
})

const rootStyle = computed(() => {
  const style = themeStyle.value
  const stroke = style.strokes[activeTone.value]
  const stops = activeGradientStops.value
  return {
    '--edge-track': style.trackStroke,
    '--edge-stroke': stroke,
    '--edge-grad-a': stops ? stops[0] : stroke,
    '--edge-grad-b': stops ? stops[1] : stroke,
    '--edge-indeterminate-dur': `${style.indeterminateDurationMs}ms`
  }
})

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100
}

function parseRadiusCorner(raw: string, w: number, h: number): { rx: number; ry: number } | null {
  const clean = raw.trim()
  if (!clean) return null
  const parts = clean.split(/\s+/)
  const parseToken = (token: string, span: number): number | null => {
    if (!token) return null
    if (token.endsWith('%')) {
      const pct = Number.parseFloat(token)
      return Number.isFinite(pct) && pct >= 0 ? (pct / 100) * span : null
    }
    const px = Number.parseFloat(token)
    return Number.isFinite(px) && px >= 0 ? px : null
  }
  const rx = parseToken(parts[0] ?? '', w)
  const ry = parseToken(parts[1] ?? parts[0] ?? '', h)
  if (rx === null || ry === null) return null
  return { rx, ry }
}

function readHostRadius(host: HTMLElement, w: number, h: number): { rx: number; ry: number } {
  const maxR = Math.max(0, Math.min(w, h) / 2)
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return {
      rx: Math.min(themeStyle.value.fallbackRadius, maxR),
      ry: Math.min(themeStyle.value.fallbackRadius, maxR)
    }
  }
  const cs = window.getComputedStyle(host)
  const corners = [
    cs.borderTopLeftRadius,
    cs.borderTopRightRadius,
    cs.borderBottomRightRadius,
    cs.borderBottomLeftRadius
  ]
  let bestRx = 0
  let bestRy = 0
  for (const item of corners) {
    const parsed = parseRadiusCorner(item, w, h)
    if (parsed) {
      if (parsed.rx > bestRx) bestRx = parsed.rx
      if (parsed.ry > bestRy) bestRy = parsed.ry
    }
  }
  return {
    rx: Math.max(0, Math.min(bestRx, maxR)),
    ry: Math.max(0, Math.min(bestRy, maxR))
  }
}

function syncBoxFromHost(host: HTMLElement, entry?: ResizeObserverEntry): void {
  let w = 0
  let h = 0
  if (entry) {
    const borderBox = Array.isArray(entry.borderBoxSize) ? entry.borderBoxSize[0] : entry.borderBoxSize
    w = borderBox?.inlineSize || entry.contentRect.width || host.offsetWidth || host.clientWidth
    h = borderBox?.blockSize || entry.contentRect.height || host.offsetHeight || host.clientHeight
  } else {
    const rect = host.getBoundingClientRect()
    w = rect.width || host.offsetWidth || host.clientWidth
    h = rect.height || host.offsetHeight || host.clientHeight
  }
  if (w <= 2 || h <= 2) return
  const { rx, ry } = readHostRadius(host, w, h)
  const cur = box.value
  if (
    Math.abs(w - cur.w) >= 0.25 ||
    Math.abs(h - cur.h) >= 0.25 ||
    Math.abs(rx - cur.rx) >= 0.1 ||
    Math.abs(ry - cur.ry) >= 0.1
  ) {
    box.value = { w, h, rx, ry }
  }
}

function attachObserver(el: SVGSVGElement): void {
  resizeObserver?.disconnect()
  resizeObserver = null
  const host = el.parentElement
  if (!host) return
  syncBoxFromHost(host)
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (entry) syncBoxFromHost(host, entry)
    })
    resizeObserver.observe(host)
  }
}

function detachObserver(): void {
  resizeObserver?.disconnect()
  resizeObserver = null
}

function clearCloseTimer(): void {
  if (closeTimer !== undefined) {
    clearTimeout(closeTimer)
    closeTimer = undefined
  }
}

function stopSmoothRaf(): void {
  if (smoothRafId) {
    window.cancelAnimationFrame(smoothRafId)
    smoothRafId = 0
  }
  smoothLastTs = 0
}

function tickSmooth(ts: number): void {
  smoothRafId = 0
  if (!shouldRender.value || activeIndeterminate.value || effectiveReduced.value) {
    smoothLastTs = 0
    return
  }
  const dt = smoothLastTs > 0 ? Math.min(0.05, Math.max(0.001, (ts - smoothLastTs) / 1000)) : 1 / 60
  smoothLastTs = ts
  const diff = smoothTarget - renderedProgress.value
  if (Math.abs(diff) <= 0.0015) {
    renderedProgress.value = smoothTarget
    smoothLastTs = 0
    return
  }
  renderedProgress.value = clampUnit(renderedProgress.value + diff * Math.min(1, dt * 18))
  smoothRafId = window.requestAnimationFrame(tickSmooth)
}

function updateRenderedProgress(next: number, snap = false): void {
  const target = clampUnit(next)
  smoothTarget = target
  if (snap || effectiveReduced.value || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
    stopSmoothRaf()
    renderedProgress.value = target
    return
  }
  const delta = target - renderedProgress.value
  // 连续 60fps 倒计时微步进或重设回满格时直接贴合，仅在阶跃跳变时平滑插值
  if (Math.abs(delta) <= 0.045 || (delta > 0.35 && target >= 0.9)) {
    stopSmoothRaf()
    renderedProgress.value = target
    return
  }
  if (!smoothRafId) {
    smoothLastTs = 0
    smoothRafId = window.requestAnimationFrame(tickSmooth)
  }
}

watch(
  effectiveActive,
  (isActive, wasActive) => {
    clearCloseTimer()
    if (isActive) {
      isClosing.value = false
      shouldRender.value = true
      snapshotState.value = { ...props.state }
      updateRenderedProgress(props.state.progress, !wasActive)
      return
    }
    stopSmoothRaf()
    if (!props.visible || effectiveReduced.value || !shouldRender.value) {
      isClosing.value = false
      shouldRender.value = false
      return
    }
    // 活跃状态结束时平滑淡出收尾后再彻底卸载 SVG，保持零常驻 DOM 开销
    isClosing.value = true
    const fadeMs = snapshotState.value.indeterminate ? 210 : snapshotState.value.progress > 0.01 ? 160 : 80
    closeTimer = setTimeout(() => {
      closeTimer = undefined
      isClosing.value = false
      shouldRender.value = false
    }, fadeMs)
  },
  { immediate: true, flush: 'sync' }
)

watch(
  () => [props.state.progress, props.state.indeterminate, props.state.tone] as const,
  ([progress, indeterminate, tone], [prevProgress, prevIndeterminate, prevTone]) => {
    if (!effectiveActive.value) return
    snapshotState.value = { ...props.state }
    if (indeterminate) {
      stopSmoothRaf()
      renderedProgress.value = 0
      return
    }
    const modeChanged = prevIndeterminate || tone !== prevTone
    const restarted = typeof prevProgress === 'number' && progress - prevProgress > 0.35
    updateRenderedProgress(progress, modeChanged || restarted)
  }
)

watch(
  svgEl,
  (el) => {
    if (el) attachObserver(el)
    else detachObserver()
  },
  { flush: 'post' }
)

watch(
  () => [props.theme, props.width, props.height, props.cornerRadius] as const,
  ([, w, h, cr]) => {
    const host = svgEl.value?.parentElement
    if (host) {
      syncBoxFromHost(host)
    } else if (w > 2 && h > 2) {
      const r = cr >= 0 ? cr : themeStyle.value.fallbackRadius
      box.value = { w, h, rx: r, ry: r }
    }
  },
  { flush: 'post' }
)

function onSystemReducedChange(event: MediaQueryListEvent): void {
  systemReduced.value = event.matches
}

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    reducedMedia = window.matchMedia('(prefers-reduced-motion: reduce)')
    systemReduced.value = reducedMedia.matches
    reducedMedia.addEventListener('change', onSystemReducedChange)
  }
  if (svgEl.value) attachObserver(svgEl.value)
})

onBeforeUnmount(() => {
  clearCloseTimer()
  stopSmoothRaf()
  detachObserver()
  reducedMedia?.removeEventListener('change', onSystemReducedChange)
  reducedMedia = null
})
</script>

<template>
  <svg
    v-if="shouldRender"
    ref="svgEl"
    class="capsule-edge-progress"
    :class="[
      `theme-${theme}`,
      `tone-${activeTone}`,
      {
        'is-custom-contour': isCustomContour,
        'is-indeterminate': activeIndeterminate && !effectiveReduced,
        'is-reduced': effectiveReduced,
        'is-closing': isClosing
      }
    ]"
    :style="rootStyle"
    :viewBox="`0 0 ${viewBoxWidth} ${viewBoxHeight}`"
    preserveAspectRatio="none"
    aria-hidden="true"
  >
    <defs v-if="useGradient">
      <linearGradient :id="gradientId" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" class="edge-stop-a" />
        <stop offset="100%" class="edge-stop-b" />
      </linearGradient>
    </defs>

    <!-- 贴顶形态（notch / split）：直接沿用与 LiquidSkin 同源的整岛单路径外轮廓（左右 G1 耳翼弯弧 + 整条底边，顶边贴屏不画多余顶线） -->
    <template v-if="isCustomContour">
      <path
        class="edge-track"
        :d="trimmedCustomPath"
        fill="none"
        :stroke-width="themeStyle.strokeWidth"
        :stroke-linecap="themeStyle.linecap"
        :shape-rendering="themeStyle.shapeRendering"
      />
      <path
        class="edge-arc"
        :d="trimmedCustomPath"
        pathLength="100"
        fill="none"
        :stroke="useGradient ? `url(#${gradientId})` : undefined"
        :stroke-width="themeStyle.strokeWidth"
        :stroke-linecap="themeStyle.linecap"
        :stroke-dasharray="arcStrokeAttrs.dasharray"
        :stroke-dashoffset="arcStrokeAttrs.dashoffset"
        :stroke-opacity="arcStrokeAttrs.opacity"
        :shape-rendering="themeStyle.shapeRendering"
      />
    </template>

    <!-- 悬浮形态（floating）：贴合整颗 .island 真实外框宽高与圆角绘制，严守内缩 inset 不被 Win32 HRGN 裁切 -->
    <template v-else>
      <rect
        class="edge-track"
        :x="rectGeometry.x"
        :y="rectGeometry.y"
        :width="rectGeometry.w"
        :height="rectGeometry.h"
        :rx="rectGeometry.rx"
        :ry="rectGeometry.ry"
        fill="none"
        :stroke-width="themeStyle.strokeWidth"
        :shape-rendering="themeStyle.shapeRendering"
      />
      <rect
        class="edge-arc"
        :x="rectGeometry.x"
        :y="rectGeometry.y"
        :width="rectGeometry.w"
        :height="rectGeometry.h"
        :rx="rectGeometry.rx"
        :ry="rectGeometry.ry"
        pathLength="100"
        fill="none"
        :stroke="useGradient ? `url(#${gradientId})` : undefined"
        :stroke-width="themeStyle.strokeWidth"
        :stroke-linecap="themeStyle.linecap"
        :stroke-dasharray="arcStrokeAttrs.dasharray"
        :stroke-dashoffset="arcStrokeAttrs.dashoffset"
        :stroke-opacity="arcStrokeAttrs.opacity"
        :shape-rendering="themeStyle.shapeRendering"
      />
    </template>
  </svg>
</template>

<style scoped>
.capsule-edge-progress {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 4;
  pointer-events: none;
  overflow: visible;
  opacity: 1;
  transition: opacity 180ms cubic-bezier(0.22, 1, 0.36, 1);
}

.capsule-edge-progress:not(.is-custom-contour) {
  overflow: hidden;
}

.capsule-edge-progress.is-closing {
  opacity: 0;
}

.edge-track {
  stroke: var(--edge-track);
  pointer-events: none;
}

.edge-arc {
  stroke: var(--edge-stroke);
  pointer-events: none;
}

.edge-stop-a {
  stop-color: var(--edge-grad-a);
}

.edge-stop-b {
  stop-color: var(--edge-grad-b);
}

.capsule-edge-progress.is-indeterminate:not(.is-reduced) .edge-arc {
  animation: capsule-edge-cruise var(--edge-indeterminate-dur, 1650ms) linear infinite;
}

@keyframes capsule-edge-cruise {
  from {
    stroke-dashoffset: 0;
  }
  to {
    stroke-dashoffset: -100;
  }
}

@media (prefers-reduced-motion: reduce) {
  .capsule-edge-progress {
    transition: none;
  }
  .capsule-edge-progress.is-indeterminate .edge-arc {
    animation: none;
    stroke-dashoffset: 0;
  }
}
</style>

<style>
/* 流晶主题桌面暗底折射适配（非 scoped 块防 Vue :global 后置截断） */
:root[data-theme='crystal'] :is(.island:not(.shape-split)[data-crystal-backdrop-tone='dark'], .island.shape-split .island-top-shell[data-crystal-backdrop-tone='dark']) .capsule-edge-progress {
  --edge-track: rgba(165, 243, 252, 0.2);
}

:root[data-theme='crystal'] :is(.island:not(.shape-split)[data-crystal-backdrop-tone='dark'], .island.shape-split .island-top-shell[data-crystal-backdrop-tone='dark']) .capsule-edge-progress.tone-accent {
  --edge-stroke: #38bdf8;
  --edge-grad-a: #38bdf8;
  --edge-grad-b: #a5f3fc;
}

:root[data-theme='crystal'] :is(.island:not(.shape-split)[data-crystal-backdrop-tone='dark'], .island.shape-split .island-top-shell[data-crystal-backdrop-tone='dark']) .capsule-edge-progress.tone-info {
  --edge-stroke: #67e8f9;
  --edge-grad-a: #67e8f9;
  --edge-grad-b: #38bdf8;
}

:root[data-theme='crystal'] :is(.island:not(.shape-split)[data-crystal-backdrop-tone='dark'], .island.shape-split .island-top-shell[data-crystal-backdrop-tone='dark']) .capsule-edge-progress.tone-success {
  --edge-stroke: #34d399;
}

:root[data-theme='crystal'] :is(.island:not(.shape-split)[data-crystal-backdrop-tone='dark'], .island.shape-split .island-top-shell[data-crystal-backdrop-tone='dark']) .capsule-edge-progress.tone-error {
  --edge-stroke: #fb7185;
}
</style>
