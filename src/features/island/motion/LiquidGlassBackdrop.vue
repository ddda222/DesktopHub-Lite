<script setup lang="ts">
/**
 * 独立「液态玻璃（Liquid Glass）」底层光学画布组件：
 * - 严格渲染在独立底层 <canvas>（z-index: 0，pointer-events: none），与 DOM 文字/图标层彻底隔离，
 *   绝不在内容容器上常驻 will-change / filter: blur()，严守 100% 亚像素锐利度防模糊铁律；
 * - 共享与 LiquidSkin.vue / notchPath.ts 完全同源的单路径 SVG clip-path（支持 floating / notch / split 双壳体独立裁切，
 *   split 模式下严格按比例裁取背后采样帧的对应空间切片，中间 8px 透明缝隙彻底镂空无残影）；
 * - 按实时背景相对亮度 luma 动态调节暗罩透明度（深底 0.38 → 纯白网页 0.62），叠加顶部柔光折射层确保文字可读性。
 */
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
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

const canvasEl = ref<HTMLCanvasElement | null>(null)
const clipUid = 'lg-clip-' + useId().replace(/[^a-z0-9-]/gi, '')
let offscreenCanvas: HTMLCanvasElement | null = null
let offscreenCtx: CanvasRenderingContext2D | null = null
let decodedSeq = -1
let decodedReady = false
let drawFrameId = 0

function buildFloatingClipPath(w: number, h: number, shape: 'line' | 'compact' | 'expanded'): string {
  const baseRadius = shape === 'expanded' ? 18 : shape === 'line' ? 5 : 24
  const r = Math.min(baseRadius, h / 2, w / 2)
  const right = Math.max(r, w - r)
  const bottom = Math.max(r, h - r)
  return `M ${r} 0 H ${right} Q ${w} 0 ${w} ${r} V ${bottom} Q ${w} ${h} ${right} ${h} H ${r} Q 0 ${h} 0 ${bottom} V ${r} Q 0 0 ${r} 0 Z`
}

const clipPathD = computed(() => {
  const w = Math.max(4, Math.round(props.width))
  const h = Math.max(4, Math.round(props.height))
  if (props.contourMode === 'notch') {
    const expandRatio = Math.max(0, Math.min(1, (h - 34) / 86))
    return buildNotchPath({
      width: w,
      height: h,
      variant: 'liquid-glass',
      anchor: props.anchor,
      expandRatio,
      line: props.shape === 'line'
    }).fillPath
  }
  return buildFloatingClipPath(w, h, props.shape)
})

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
  const w = Math.max(4, Math.round(props.width))
  const h = Math.max(4, Math.round(props.height))
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const frame = props.frame
  syncDecodedFrame(frame)

  ctx.clearRect(0, 0, w, h)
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
    ctx.drawImage(offscreenCanvas, sx, sy, sw, sh, 0, 0, w, h)
  } else {
    // 无实时采样或降级态：按壁纸色调与亮度渲染高透光学玻璃折射基底，绝不黑屏或自拍鬼影
    const fallback = buildLiquidGlassFallbackGradient(avgRgb, luma)
    const baseGrad = ctx.createLinearGradient(0, 0, w * 0.28, h)
    baseGrad.addColorStop(0, fallback.topColor)
    baseGrad.addColorStop(0.52, fallback.midColor)
    baseGrad.addColorStop(1, fallback.bottomColor)
    ctx.fillStyle = baseGrad
    ctx.fillRect(0, 0, w, h)
  }

  // 自适应亮度暗罩：暗色编辑器底轻透 0.38，纯白网页底自动压深至 0.62，保障所有文字清晰可读
  ctx.fillStyle = `rgba(10, 14, 24, ${scrimAlpha.toFixed(3)})`
  ctx.fillRect(0, 0, w, h)

  // Apple Liquid Glass 光学内反射：顶部微斜冷白高光 + 底部柔和漫反射
  const optics = ctx.createLinearGradient(0, 0, 0, h)
  optics.addColorStop(0, 'rgba(255, 255, 255, 0.22)')
  optics.addColorStop(0.18, 'rgba(255, 255, 255, 0.06)')
  optics.addColorStop(0.76, 'rgba(180, 214, 255, 0.02)')
  optics.addColorStop(1, 'rgba(255, 255, 255, 0.10)')
  ctx.fillStyle = optics
  ctx.fillRect(0, 0, w, h)

  // 左上角菲涅尔斜向柔光带，赋予真实液态玻璃折射层次
  const caustic = ctx.createRadialGradient(w * 0.24, 0, 2, w * 0.24, 0, Math.max(w * 0.55, h * 0.7))
  caustic.addColorStop(0, 'rgba(255, 255, 255, 0.16)')
  caustic.addColorStop(0.45, 'rgba(166, 212, 255, 0.05)')
  caustic.addColorStop(1, 'rgba(255, 255, 255, 0)')
  ctx.fillStyle = caustic
  ctx.fillRect(0, 0, w, h)
}

function schedulePaint(): void {
  if (drawFrameId) return
  drawFrameId = requestAnimationFrame(paintCanvas)
}

watch(
  () => [props.width, props.height, props.shape, props.frame?.seq, props.frame?.mode, props.sliceX, props.sliceY, props.sliceW, props.sliceH],
  schedulePaint,
  { flush: 'post' }
)

onMounted(schedulePaint)
onBeforeUnmount(() => {
  if (drawFrameId) {
    cancelAnimationFrame(drawFrameId)
    drawFrameId = 0
  }
  offscreenCanvas = null
  offscreenCtx = null
})
</script>

<template>
  <div class="liquid-glass-backdrop" aria-hidden="true">
    <svg class="clip-defs" width="0" height="0" focusable="false">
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
