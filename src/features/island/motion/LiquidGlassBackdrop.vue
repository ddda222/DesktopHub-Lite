<script setup lang="ts">
/**
 * 独立「液态玻璃（Liquid Glass）」底层光学画布组件：
 * - 优先使用 WebGL2 / WebGL1 片元着色器渲染物理光学材质（SDF 边缘 10~16px 透镜折射、
 *   中心文字阅读区严格 0 扭曲、外沿极克制冷白菲涅尔高光与微色散、阻尼光标水波涟漪）；
 * - 若 WebGL 不可用或发生 webglcontextlost，自动无缝回退到独立 2D <canvas> 渲染路径，绝不黑屏或白块；
 * - 严格事件驱动按需 requestAnimationFrame：仅在脏帧、过渡动画或未衰减完毕的光标涟漪期间运行，
 *   静默态立即停帧实现 0% GPU/CPU 空转；
 * - 共享与 LiquidSkin.vue / notchPath.ts 完全同源的单路径 SVG clip-path，绝不在容器层使用 filter: blur() 或常驻 will-change。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, useId, watch } from 'vue'
import type { LiquidGlassFrame } from '@/lib/desktop/desktop'
import { buildNotchPath, resolveAutoEarTension, type NotchAnchor } from '../notchPath'
import {
  buildLiquidGlassFallbackGradient,
  computeLiquidGlassScrimAlpha,
  decodeRgbaBase64
} from '../liquidGlassMath'
import {
  createLiquidGlassShaderEngine,
  createRippleState,
  hasActiveRipples,
  pushRipple,
  resolveEffectiveGlassSlice,
  shouldRunRenderLoop,
  stepRipples,
  type LiquidGlassShaderEngine
} from '../liquidGlassShader'

export interface LiquidGlassRippleSignal {
  x: number
  y: number
  strength?: number
  seq: number
}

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
  /** 是否处于减弱动效模式（关闭水波动画，仅渲染静态光学折射帧）。 */
  reduced?: boolean
  /** 外部是否处于几何尺寸或形态过渡期（驱动过渡期间平滑重绘）。 */
  activeTransition?: boolean
  /** 外部是否处于壳体几何运动中（与 LiquidSkin 同步耳翼张力曲线）。 */
  moving?: boolean
  /** 父级透传的响应式光标水波触发信号（seq 递增触发一次水波）。 */
  rippleSignal?: LiquidGlassRippleSignal | null
}>(), {
  contourMode: 'floating',
  anchor: 'center',
  sliceX: 0,
  sliceY: 0,
  sliceW: 1,
  sliceH: 1,
  reduced: false,
  activeTransition: false,
  moving: false,
  rippleSignal: null
})

const rootEl = ref<HTMLDivElement | null>(null)
const glCanvasEl = ref<HTMLCanvasElement | null>(null)
const fallbackCanvasEl = ref<HTMLCanvasElement | null>(null)
const glSupported = ref(true)
const useWebGL = ref(true)
const clipUid = 'lg-clip-' + useId().replace(/[^a-z0-9-]/gi, '')

// 实时跟踪根容器渲染尺寸，避免动画期间提前跳到 props 终态尺寸造成肩部或底角被裁切。
const drawnSize = reactive({
  width: props.width,
  height: props.height
})

let resizeObserver: ResizeObserver | null = null
let reducedObserver: MutationObserver | null = null
let reducedMediaQuery: MediaQueryList | null = null
let hasObserved = false
let offscreenCanvas: HTMLCanvasElement | null = null
let offscreenCtx: CanvasRenderingContext2D | null = null
let decodedPixels: Uint8ClampedArray | null = null
let decodedWidth = 0
let decodedHeight = 0
let decodedSeq = -1
let decodedReady = false
let texUploadedSeq = -1
let offscreenUploadedSeq = -1
let drawFrameId = 0
let dirtyFrame = true
let lastRippleSeq = -1
let shaderEngine: LiquidGlassShaderEngine | null = null
let disposed = false
const rippleState = createRippleState()

/** 检测当前是否应进入减弱动效（reduced-motion）模式。 */
function resolveReducedMotion(): boolean {
  if (props.reduced) return true
  if (typeof document !== 'undefined' && document.documentElement?.dataset?.reducedMotion === '1') {
    return true
  }
  if (reducedMediaQuery?.matches) return true
  return false
}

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

/** 计算与当前形态一致的逻辑圆角半径（px），同时供给 SVG 裁切与 WebGL SDF 边缘折射。 */
function resolveContourRadius(
  w: number,
  h: number,
  shape: 'line' | 'compact' | 'expanded',
  contourMode: 'floating' | 'notch',
  radius?: number
): number {
  if (contourMode === 'notch') {
    const base = typeof radius === 'number' && Number.isFinite(radius) ? Math.max(0, radius) : 18
    return Math.min(base, h / 2, w / 2)
  }
  const defaultRadius = shape === 'expanded' ? 18 : shape === 'line' ? 5 : 24
  const baseRadius = typeof radius === 'number' && Number.isFinite(radius)
    ? Math.max(0, radius)
    : defaultRadius
  return Math.min(baseRadius, h / 2, w / 2)
}

/** 生成与 LiquidSkin 同源的单路径 SVG 轮廓（notch 走 buildNotchPath 并共享耳翼张力，floating 支持可选自定义 radius）。 */
function buildIslandContourPath(
  w: number,
  h: number,
  shape: 'line' | 'compact' | 'expanded',
  contourMode: 'floating' | 'notch',
  anchor: NotchAnchor,
  radius?: number,
  moving = false
): string {
  if (contourMode === 'notch') {
    const expandRatio = Math.max(0, Math.min(1, (h - 34) / 86))
    const earTension = resolveAutoEarTension({
      line: shape === 'line',
      expanded: shape === 'expanded',
      moving,
      expandRatio
    })
    return buildNotchPath({
      width: w,
      height: h,
      variant: 'liquid-glass',
      anchor,
      expandRatio,
      line: shape === 'line',
      earTension
    }).fillPath
  }
  const r = resolveContourRadius(w, h, shape, contourMode, radius)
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
    props.radius,
    props.moving
  )
)

/** 同步解码当前桌面帧，并按需上传至活跃渲染后端（WebGL 纹理或 2D 离屏画布）。 */
function syncDecodedFrame(frame: LiquidGlassFrame | null): void {
  if (disposed) return
  if (!frame || frame.mode !== 'live' || !frame.rgbaBase64 || frame.width <= 0 || frame.height <= 0) {
    decodedReady = false
    decodedPixels = null
    decodedWidth = 0
    decodedHeight = 0
    decodedSeq = frame?.seq ?? -1
    texUploadedSeq = -1
    offscreenUploadedSeq = -1
    shaderEngine?.clearTexture()
    return
  }

  if (frame.seq !== decodedSeq || !decodedReady || !decodedPixels) {
    const expected = frame.width * frame.height * 4
    const pixels = decodeRgbaBase64(frame.rgbaBase64, expected)
    if (!pixels) {
      decodedReady = false
      decodedPixels = null
      decodedWidth = 0
      decodedHeight = 0
      texUploadedSeq = -1
      offscreenUploadedSeq = -1
      shaderEngine?.clearTexture()
      return
    }
    decodedPixels = pixels
    decodedWidth = frame.width
    decodedHeight = frame.height
    decodedSeq = frame.seq
    decodedReady = true
    texUploadedSeq = -1
    offscreenUploadedSeq = -1
  }

  if (useWebGL.value && shaderEngine && !shaderEngine.isContextLost()) {
    if (texUploadedSeq !== decodedSeq && decodedPixels) {
      if (shaderEngine.uploadTexture(decodedPixels, decodedWidth, decodedHeight)) {
        texUploadedSeq = decodedSeq
      }
    }
    return
  }

  if (!useWebGL.value && offscreenUploadedSeq !== decodedSeq && decodedPixels) {
    if (!offscreenCanvas) {
      offscreenCanvas = document.createElement('canvas')
      offscreenCtx = offscreenCanvas.getContext('2d')
    }
    if (!offscreenCanvas || !offscreenCtx) return
    if (offscreenCanvas.width !== decodedWidth || offscreenCanvas.height !== decodedHeight) {
      offscreenCanvas.width = decodedWidth
      offscreenCanvas.height = decodedHeight
    }
    const imageData = new ImageData(new Uint8ClampedArray(decodedPixels), decodedWidth, decodedHeight)
    offscreenCtx.putImageData(imageData, 0, 0)
    offscreenUploadedSeq = decodedSeq
  }
}

/** 2D Canvas 高质量液态玻璃回退渲染（在 WebGL 不可用或上下文丢失时无缝接管）。 */
function paint2DFallback(
  drawW: number,
  drawH: number,
  dpr: number,
  luma: number,
  scrimAlpha: number,
  avgRgb: readonly [number, number, number],
  slice: { x: number; y: number; w: number; h: number }
): void {
  const canvas = fallbackCanvasEl.value
  if (!canvas) return
  const pixelW = Math.max(1, Math.round(drawW * dpr))
  const pixelH = Math.max(1, Math.round(drawH * dpr))
  if (canvas.width !== pixelW || canvas.height !== pixelH) {
    canvas.width = pixelW
    canvas.height = pixelH
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, pixelW, pixelH)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

  if (decodedReady && offscreenCanvas && offscreenCanvas.width > 0 && offscreenCanvas.height > 0) {
    const sx = Math.max(0, Math.min(0.98, slice.x)) * offscreenCanvas.width
    const sy = Math.max(0, Math.min(0.98, slice.y)) * offscreenCanvas.height
    const sw = Math.max(1, Math.min(offscreenCanvas.width - sx, slice.w * offscreenCanvas.width))
    const sh = Math.max(1, Math.min(offscreenCanvas.height - sy, slice.h * offscreenCanvas.height))
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(offscreenCanvas, sx, sy, sw, sh, 0, 0, drawW, drawH)
  } else {
    // 无实时采样或降级态：按壁纸色调与亮度渲染高透光学玻璃折射基底，绝不黑屏或产生白块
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

/** 切换到 2D 回退路径并立即刷新静态帧。 */
function switchToFallbackMode(): void {
  if (disposed || !useWebGL.value) return
  useWebGL.value = false
  offscreenUploadedSeq = -1
  dirtyFrame = true
  void nextTick(() => {
    if (disposed) return
    schedulePaint(true)
  })
}

/** 单帧渲染主入口（由按需 rAF 调度执行）。 */
function paintFrame(nowMs: number): void {
  drawFrameId = 0
  if (disposed) return
  const reduced = resolveReducedMotion()
  const hasRipples = stepRipples(rippleState, nowMs, reduced)

  const drawW = svgViewWidth.value
  const drawH = svgViewHeight.value
  const dpr = Math.max(1, window.devicePixelRatio || 1)
  const frame = props.frame
  syncDecodedFrame(frame)

  const luma = frame ? frame.luma : 0.24
  const scrimAlpha = frame && Number.isFinite(frame.scrimAlpha)
    ? Math.max(0.38, Math.min(0.62, frame.scrimAlpha))
    : computeLiquidGlassScrimAlpha(luma)
  const avgRgb: [number, number, number] = frame?.averageRgb ?? [30, 42, 64]
  const effectiveSlice = resolveEffectiveGlassSlice({
    sliceX: props.sliceX,
    sliceY: props.sliceY,
    sliceW: props.sliceW,
    sliceH: props.sliceH,
    drawnWidth: drawW,
    drawnHeight: drawH,
    targetWidth: props.width,
    targetHeight: props.height,
    anchor: props.anchor
  })

  if (useWebGL.value) {
    if (!shaderEngine || shaderEngine.isContextLost()) {
      switchToFallbackMode()
      return
    }
    const resolvedRadius = resolveContourRadius(drawW, drawH, props.shape, props.contourMode, props.radius)
    const rendered = shaderEngine.render({
      width: drawW,
      height: drawH,
      dpr,
      radius: resolvedRadius,
      luma,
      scrimAlpha,
      averageRgb: avgRgb,
      sliceX: effectiveSlice.x,
      sliceY: effectiveSlice.y,
      sliceW: effectiveSlice.w,
      sliceH: effectiveSlice.h,
      hasTexture: decodedReady,
      ripples: reduced ? [] : rippleState.sources
    })
    if (!rendered) {
      switchToFallbackMode()
      return
    }
  } else {
    paint2DFallback(drawW, drawH, dpr, luma, scrimAlpha, avgRgb, effectiveSlice)
  }

  dirtyFrame = false

  // 铁律性能刹车：仅当仍有活跃涟漪或处于过渡期时续订下一帧；静默态立刻停帧
  const shouldContinue = shouldRunRenderLoop({
    hasRipples,
    dirtyFrame,
    activeTransition: Boolean(props.activeTransition),
    reduced
  })
  if (shouldContinue && !drawFrameId && !disposed) {
    drawFrameId = requestAnimationFrame(paintFrame)
  }
}

/** 按需调度渲染帧；仅在存在刷新需求时申请 requestAnimationFrame。 */
function schedulePaint(markDirty = false): void {
  if (disposed) return
  if (markDirty) {
    dirtyFrame = true
  }
  if (drawFrameId) return
  const reduced = resolveReducedMotion()
  const hasRipples = !reduced && hasActiveRipples(rippleState)
  const shouldRun = shouldRunRenderLoop({
    hasRipples,
    dirtyFrame,
    activeTransition: Boolean(props.activeTransition),
    reduced
  })
  if (!shouldRun) return
  drawFrameId = requestAnimationFrame(paintFrame)
}

/**
 * 外部或父级触发一次物理阻尼光标水波涟漪。
 * @param normX 相对当前壳体宽度的归一化水平坐标 [0..1]
 * @param normY 相对当前壳体高度的归一化垂直坐标 [0..1]
 * @param strength 可选涟漪强度（默认 1）
 */
function triggerRipple(normX: number, normY: number, strength = 1): void {
  const reduced = resolveReducedMotion()
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
  if (reduced) {
    stepRipples(rippleState, now, true)
    return
  }
  if (pushRipple(rippleState, normX, normY, now, strength, false)) {
    schedulePaint(false)
  }
}

defineExpose({
  triggerRipple
})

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
  () => schedulePaint(true),
  { flush: 'post' }
)

watch(
  () => props.activeTransition,
  (active) => {
    if (active) {
      schedulePaint(true)
    }
  },
  { flush: 'post' }
)

watch(
  () => props.reduced,
  () => {
    if (resolveReducedMotion()) {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
      stepRipples(rippleState, now, true)
    }
    schedulePaint(true)
  },
  { flush: 'post' }
)

watch(
  () => props.rippleSignal,
  (signal) => {
    if (!signal || signal.seq === lastRippleSeq) return
    lastRippleSeq = signal.seq
    triggerRipple(signal.x, signal.y, signal.strength)
  },
  { deep: false, flush: 'post' }
)

function handleReducedMotionChange(): void {
  if (resolveReducedMotion()) {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    stepRipples(rippleState, now, true)
  }
  schedulePaint(true)
}

onMounted(() => {
  disposed = false
  syncDrawnSizeFromElement()

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    reducedMediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
    reducedMediaQuery.addEventListener('change', handleReducedMotionChange)
  }
  if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined' && document.documentElement) {
    reducedObserver = new MutationObserver(handleReducedMotionChange)
    reducedObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-reduced-motion']
    })
  }

  if (glCanvasEl.value) {
    shaderEngine = createLiquidGlassShaderEngine(glCanvasEl.value, {
      onContextLost: () => {
        if (disposed) return
        texUploadedSeq = -1
        switchToFallbackMode()
      },
      onContextRestored: () => {
        if (disposed || !shaderEngine || shaderEngine.isContextLost()) return
        texUploadedSeq = -1
        useWebGL.value = true
        dirtyFrame = true
        void nextTick(() => {
          if (disposed || !shaderEngine || shaderEngine.isContextLost()) return
          schedulePaint(true)
        })
      }
    })
  }

  if (!shaderEngine) {
    glSupported.value = false
    useWebGL.value = false
    void nextTick(() => {
      if (disposed) return
      schedulePaint(true)
    })
  }

  if (rootEl.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(([entry]) => {
      if (disposed || !entry) return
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

  schedulePaint(true)
})

onBeforeUnmount(() => {
  disposed = true
  resizeObserver?.disconnect()
  resizeObserver = null
  reducedObserver?.disconnect()
  reducedObserver = null
  reducedMediaQuery?.removeEventListener('change', handleReducedMotionChange)
  reducedMediaQuery = null
  if (drawFrameId) {
    cancelAnimationFrame(drawFrameId)
    drawFrameId = 0
  }
  shaderEngine?.dispose()
  shaderEngine = null
  offscreenCanvas = null
  offscreenCtx = null
  decodedPixels = null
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
      v-if="glSupported"
      v-show="useWebGL"
      ref="glCanvasEl"
      class="glass-canvas"
      :style="{ clipPath: `url(#${clipUid})` }"
    />
    <canvas
      v-if="!useWebGL"
      ref="fallbackCanvasEl"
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
