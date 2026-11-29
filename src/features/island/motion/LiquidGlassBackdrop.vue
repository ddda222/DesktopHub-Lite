<script setup lang="ts">
/**
 * 独立「液态玻璃（Liquid Glass）」底层光学画布组件：
 * - 严格渲染在独立底层 <canvas>（z-index: 0，pointer-events: none），与 DOM 文字/图标层彻底隔离，
 *   绝不在内容容器上常驻 will-change / filter: blur()，严守 100% 亚像素锐利度防模糊铁律；
 * - 共享与 LiquidSkin.vue / notchPath.ts 完全同源的单路径 SVG clip-path（支持 floating / notch / split 双壳体独立裁切，
 *   split 模式下严格按比例裁取背后采样帧的对应空间切片，中间 8px 透明缝隙彻底镂空无残影）；
 * - 按实时背景相对亮度 luma 动态调节暗罩透明度（深底 0.38 → 纯白网页 0.62），叠加顶部柔光折射层确保文字可读性。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, useId, watch } from 'vue'
import type { LiquidGlassFrame } from '@/lib/desktop/desktop'
import { buildNotchPath, type NotchAnchor } from '../notchPath'
import {
  buildLiquidGlassFallbackGradient,
  computeLiquidGlassScrimAlpha,
  decodeRgbaBase64
} from '../liquidGlassMath'

const props = withDefaults(defineProps<{
  width: number
  height: number
  shape: 'line' | 'compact' | 'expanded'
  contourMode?: 'floating' | 'notch'
  anchor?: NotchAnchor
  /** 可选自定义圆角半径（px）；未传时沿用 shape/contourMode 默认圆角，用于 quickMenuOpen 等场景与 LiquidSkin 对齐。 */
  radius?: number
  frame: LiquidGlassFrame | null
  /** 空间切片归一化坐标 [0..1]：floating/notch 为整幅 0..1；split 顶栏与分体卡片按各自在整窗中的位置精准切片。 */
  sliceX?: number
  sliceY?: number
  sliceW?: number
  sliceH?: number
}>(), {
  contourMode: 'floating',
  anchor: 'center',
  sliceX: 0,
  sliceY: 0,
  sliceW: 1,
  sliceH: 1
})

const rootEl = ref<HTMLDivElement | null>(null)
const canvasEl = ref<HTMLCanvasElement | null>(null)
const clipUid = 'lg-clip-' + useId().replace(/[^a-z0-9-]/gi, '')
// 实时跟踪根容器渲染尺寸，避免动画期间提前跳到 props 终态尺寸造成肩部或底角被裁切。
const drawnSize = reactive({
  width: props.width,
  height: props.height
})
let resizeObserver: ResizeObserver | null = null
let hasObserved = false
let offscreenCanvas: HTMLCanvasElement | null = null
let offscreenCtx: CanvasRenderingContext2D | null = null
let decodedSeq = -1
let decodedReady = false
let drawFrameId = 0

function syncDrawnSizeFromElement(): boolean {
  const el = rootEl.value
  if (!el) return false
  const rect = el.getBoundingClientRect()
  if (rect.width > 0 && rect.height > 0) {
    hasObserved = true
    if (Math.abs(rect.width - drawnSize.width) >= 0.01 || Math.abs(rect.height - drawnSize.height) >= 0.01) {
      drawnSize.width = rect.width
      drawnSize.height = rect.height
    }
    return true
  }
  return false
}

/** 生成与 LiquidSkin 同源的单路径 SVG 轮廓（notch 走 buildNotchPath，floating 支持可选自定义 radius）。 */
function buildIslandContourPath(
  w: number,
  h: number,
  shape: 'line' | 'compact' | 'expanded',
  contourMode: 'floating' | 'notch',
  anchor: NotchAnchor,
  radius?: number
): string {
  if (contourMode === 'notch') {
    const expandRatio = Math.max(0, Math.min(1, (h - 34) / 86))
    return buildNotchPath({
      width: w,
      height: h,
      variant: 'liquid-glass',
      anchor,
      expandRatio,
      line: shape === 'line'
    }).fillPath
  }
  const defaultRadius = shape === 'expanded' ? 18 : shape === 'line' ? 5 : 24
  const baseRadius = typeof radius === 'number' && Number.isFinite(radius)
    ? Math.max(0, radius)
    : defaultRadius
  const r = Math.min(baseRadius, h / 2, w / 2)
  const right = Math.max(r, w - r)
  const bottom = Math.max(r, h - r)
  return `M ${r} 0 H ${right} Q ${w} 0 ${w} ${r} V ${bottom} Q ${w} ${h} ${right} ${h} H ${r} Q 0 ${h} 0 ${bottom} V ${r} Q 0 0 ${r} 0 Z`
}

const svgViewWidth = computed(() => (Number.isFinite(drawnSize.width) ? Math.max(4, drawnSize.width) : 4))
const svgViewHeight = computed(() => (Number.isFinite(drawnSize.height) ? Math.max(4, drawnSize.height) : 4))

const clipPathD = computed(() =>
  buildIslandContourPath(
    svgViewWidth.value,
    svgViewHeight.value,
    props.shape,
    props.contourMode,
    props.anchor,
    props.radius
  )
)

function syncDecodedFrame(frame: LiquidGlassFrame | null): void {
  if (!frame || frame.mode !== 'live' || !frame.rgbaBase64 || frame.width <= 0 || frame.height <= 0) {
    decodedReady = false
    decodedSeq = frame?.seq ?? -1
    return
  }
  if (frame.seq === decodedSeq && decodedReady) return
  const expected = frame.width * frame.height * 4
  const pixels = decodeRgbaBase64(frame.rgbaBase64, expected)
  if (!pixels) {
    decodedReady = false
    return
  }
  if (!offscreenCanvas) {
    offscreenCanvas = document.createElement('canvas')
    offscreenCtx = offscreenCanvas.getContext('2d')
  }
  if (!offscreenCanvas || !offscreenCtx) return
  if (offscreenCanvas.width !== frame.width || offscreenCanvas.height !== frame.height) {
    offscreenCanvas.width = frame.width
    offscreenCanvas.height = frame.height
  }
  const imageData = new ImageData(new Uint8ClampedArray(pixels), frame.width, frame.height)
  offscreenCtx.putImageData(imageData, 0, 0)
  decodedSeq = frame.seq
  decodedReady = true
}

function paintCanvas(): void {
  drawFrameId = 0
  const canvas = canvasEl.value
  if (!canvas) return
  const drawW = svgViewWidth.value
  const drawH = svgViewHeight.value
  const dpr = Math.max(1, window.devicePixelRatio || 1)
  const pixelW = Math.max(1, Math.round(drawW * dpr))
  const pixelH = Math.max(1, Math.round(drawH * dpr))
  if (canvas.width !== pixelW || canvas.height !== pixelH) {
    canvas.width = pixelW
    canvas.height = pixelH
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const frame = props.frame
  syncDecodedFrame(frame)

  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, pixelW, pixelH)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

  const luma = frame ? frame.luma : 0.24
  const scrimAlpha = frame && Number.isFinite(frame.scrimAlpha)
    ? Math.max(0.38, Math.min(0.62, frame.scrimAlpha))
    : computeLiquidGlassScrimAlpha(luma)
  const avgRgb: [number, number, number] = frame?.averageRgb ?? [30, 42, 64]

  if (decodedReady && offscreenCanvas && offscreenCanvas.width > 0 && offscreenCanvas.height > 0) {
    const sx = Math.max(0, Math.min(0.98, props.sliceX)) * offscreenCanvas.width
    const sy = Math.max(0, Math.min(0.98, props.sliceY)) * offscreenCanvas.height
    const sw = Math.max(1, Math.min(offscreenCanvas.width - sx, props.sliceW * offscreenCanvas.width))
    const sh = Math.max(1, Math.min(offscreenCanvas.height - sy, props.sliceH * offscreenCanvas.height))
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(offscreenCanvas, sx, sy, sw, sh, 0, 0, drawW, drawH)
  } else {
    // 无实时采样或降级态：按壁纸色调与亮度渲染高透光学玻璃折射基底，绝不黑屏或自拍鬼影
    const fallback = buildLiquidGlassFallbackGradient(avgRgb, luma)
    const baseGrad = ctx.createLinearGradient(0, 0, drawW * 0.28, drawH)
    baseGrad.addColorStop(0, fallback.topColor)
    baseGrad.addColorStop(0.52, fallback.midColor)
    baseGrad.addColorStop(1, fallback.bottomColor)
    ctx.fillStyle = baseGrad
    ctx.fillRect(0, 0, drawW, drawH)
  }

  // 自适应亮度暗罩：暗色编辑器底轻透 0.38，纯白网页底自动压深至 0.62，保障所有文字清晰可读
  ctx.fillStyle = `rgba(10, 14, 24, ${scrimAlpha.toFixed(3)})`
  ctx.fillRect(0, 0, drawW, drawH)

  // Apple Liquid Glass 光学内反射：顶部微斜冷白高光 + 底部柔和漫反射
  const optics = ctx.createLinearGradient(0, 0, 0, drawH)
  optics.addColorStop(0, 'rgba(255, 255, 255, 0.22)')
  optics.addColorStop(0.18, 'rgba(255, 255, 255, 0.06)')
  optics.addColorStop(0.76, 'rgba(180, 214, 255, 0.02)')
  optics.addColorStop(1, 'rgba(255, 255, 255, 0.10)')
  ctx.fillStyle = optics
  ctx.fillRect(0, 0, drawW, drawH)

  // 左上角菲涅尔斜向柔光带，赋予真实液态玻璃折射层次
  const caustic = ctx.createRadialGradient(drawW * 0.24, 0, 2, drawW * 0.24, 0, Math.max(drawW * 0.55, drawH * 0.7))
  caustic.addColorStop(0, 'rgba(255, 255, 255, 0.16)')
  caustic.addColorStop(0.45, 'rgba(166, 212, 255, 0.05)')
  caustic.addColorStop(1, 'rgba(255, 255, 255, 0)')
  ctx.fillStyle = caustic
  ctx.fillRect(0, 0, drawW, drawH)
}

function schedulePaint(): void {
  if (drawFrameId) return
  drawFrameId = requestAnimationFrame(paintCanvas)
}

watch(
  () => [props.width, props.height] as const,
  ([w, h]) => {
    // props 变更时优先与实际渲染容器同步，避免动画未结束就提前跳到终态尺寸。
    if (!syncDrawnSizeFromElement() && !hasObserved) {
      if (Number.isFinite(w) && w > 0) drawnSize.width = w
      if (Number.isFinite(h) && h > 0) drawnSize.height = h
    }
  },
  { flush: 'post' }
)

watch(
  () => [
    props.width,
    props.height,
    props.shape,
    props.contourMode,
    props.anchor,
    props.radius,
    drawnSize.width,
    drawnSize.height,
    props.frame?.seq,
    props.frame?.mode,
    props.frame?.luma,
    props.frame?.scrimAlpha,
    props.frame?.averageRgb?.join(','),
    props.sliceX,
    props.sliceY,
    props.sliceW,
    props.sliceH
  ],
  schedulePaint,
  { flush: 'post' }
)

onMounted(() => {
  syncDrawnSizeFromElement()
  if (rootEl.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(([entry]) => {
      if (!entry) return
      const { width, height } = entry.contentRect
      if (width > 0 && height > 0) {
        hasObserved = true
        if (Math.abs(width - drawnSize.width) >= 0.01 || Math.abs(height - drawnSize.height) >= 0.01) {
          drawnSize.width = width
          drawnSize.height = height
        }
      }
    })
    resizeObserver.observe(rootEl.value)
  }
  schedulePaint()
})
onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
  if (drawFrameId) {
    cancelAnimationFrame(drawFrameId)
    drawFrameId = 0
  }
  offscreenCanvas = null
  offscreenCtx = null
})
</script>

<template>
  <div ref="rootEl" class="liquid-glass-backdrop" aria-hidden="true">
    <svg
      class="clip-defs"
      width="0"
      height="0"
      :viewBox="`0 0 ${svgViewWidth} ${svgViewHeight}`"
      preserveAspectRatio="none"
      focusable="false"
    >
      <defs>
        <clipPath :id="clipUid" clipPathUnits="userSpaceOnUse">
          <path :d="clipPathD" />
        </clipPath>
      </defs>
    </svg>
    <canvas
      ref="canvasEl"
      class="glass-canvas"
      :style="{ clipPath: `url(#${clipUid})` }"
    />
  </div>
</template>

<style scoped>
.liquid-glass-backdrop {
  position: absolute;
  inset: 0;
  z-index: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  overflow: hidden;
}
.clip-defs {
  position: absolute;
  width: 0;
  height: 0;
  pointer-events: none;
}
.glass-canvas {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
</style>
