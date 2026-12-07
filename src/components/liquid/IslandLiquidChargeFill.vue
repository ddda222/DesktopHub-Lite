<script setup lang="ts">
/**
 * IslandLiquidChargeFill — 灵动岛正式「横向液态充能水波进度」渲染层。
 *
 * 设计约束：
 * - 零空转节能：仅在存在活跃进度任务或短暂完成展示窗时由父组件 `v-if` 挂载，无任务时彻底卸载 0% CPU/GPU；
 * - 严守 Win32 HRGN 三形态几何红线：
 *   - floating 形态贴合胶囊圆角内腔；
 *   - notch 与 split 母舰形态复用 `notchPath.ts` 的 `buildNotchPath` G1 连续三次贝塞尔流体耳翼，
 *     顶部 y=0 自然开放融入屏幕上沿，沿耳翼→侧壁→底角连续折光高光，绝无割裂三角耳翼；
 * - 流体物理：横向电池式左→右液柱，双层错相竖向波浪前沿 + 速度惯性 slosh 晃动 + 流动微泡 + 100% 满格柔光平息；
 * - 双层裁切反色进度文字：底层高对比文字 + 顶层按液面同步 clip-path 裁切的纯白高亮文字，波浪扫过瞬间始终锐利清晰。
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue'
import { buildNotchPath, type NotchAnchor } from '@/features/island/notchPath'

export type IslandChargeTone = 'ice' | 'amber' | 'charge'

const props = withDefaults(
  defineProps<{
    /** 目标进度（0 ~ 100） */
    progress: number
    /** 主胶囊区展示的简洁进度文案（如「在打包 · 68%」「打包完成 · 100%」） */
    label: string
    /** 液态配色：ice 冰晶蓝 / amber 构建琥珀 / charge 充能翡翠绿 */
    tone?: IslandChargeTone
    /** 是否处于 100% 完成柔光态 */
    complete?: boolean
    /** 外壳轮廓模式：floating 为悬浮圆角胶囊，notch 用于贴顶刘海与 split 母舰 */
    contourMode?: 'floating' | 'notch'
    /** 停靠位置（贴顶模式下决定靠左/靠右平直贴屏边） */
    anchor?: NotchAnchor
    /** 悬浮胶囊圆角半径（px） */
    cornerRadius?: number
    /** 顶壳目标宽度（px） */
    width: number
    /** 顶壳目标高度（px） */
    height: number
    /** 顶部主胶囊文字居中区高度（px，存在下方日志条时传主胶囊高度） */
    labelHeight?: number
    /** 是否处于深色外壳表面（用于调整底层未浸液文字颜色） */
    dark?: boolean
    /** 减弱动效模式（开启时绘制静态液面，不启动 rAF 循环） */
    reduced?: boolean
  }>(),
  {
    tone: 'amber',
    complete: false,
    contourMode: 'floating',
    anchor: 'center',
    cornerRadius: 24,
    labelHeight: undefined,
    dark: false,
    reduced: false,
  },
)

interface TonePalette {
  swatch: string
  deep: string
  mid: string
  top: string
  backWave: string
  crest: string
  glow: string
}

const PALETTES: Record<IslandChargeTone, TonePalette> = {
  ice: {
    swatch: '#3291FF',
    deep: 'rgba(29, 108, 242, 0.90)',
    mid: 'rgba(50, 145, 255, 0.84)',
    top: 'rgba(125, 211, 252, 0.78)',
    backWave: 'rgba(56, 189, 248, 0.38)',
    crest: 'rgba(224, 245, 255, 0.94)',
    glow: 'rgba(50, 145, 255, 0.44)',
  },
  amber: {
    swatch: '#F59E0B',
    deep: 'rgba(217, 119, 6, 0.90)',
    mid: 'rgba(245, 158, 11, 0.84)',
    top: 'rgba(253, 224, 71, 0.76)',
    backWave: 'rgba(251, 191, 36, 0.36)',
    crest: 'rgba(255, 251, 235, 0.94)',
    glow: 'rgba(245, 158, 11, 0.44)',
  },
  charge: {
    swatch: '#10B981',
    deep: 'rgba(5, 150, 105, 0.90)',
    mid: 'rgba(16, 185, 129, 0.84)',
    top: 'rgba(110, 231, 183, 0.78)',
    backWave: 'rgba(52, 211, 153, 0.38)',
    crest: 'rgba(236, 253, 245, 0.94)',
    glow: 'rgba(16, 185, 129, 0.44)',
  },
}

const rootRef = ref<HTMLDivElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const measured = shallowRef({
  width: Math.max(40, props.width),
  height: Math.max(24, props.height),
})

const uid = useId().replace(/[^a-z0-9-]/gi, '')
const clipId = `island-live-charge-clip-${uid}`
const innerGradId = `island-live-charge-inner-${uid}`
const hemGradId = `island-live-charge-hem-${uid}`

const isNotch = computed(() => props.contourMode === 'notch')
const activePalette = computed(() => PALETTES[props.tone])

/** 与 LiquidSkin 同源的 G1 连续三次贝塞尔贴顶轮廓，确保流体与耳翼 0px 接缝 */
const notchGeometry = computed(() => {
  const w = Math.max(40, measured.value.width)
  const h = Math.max(24, measured.value.height)
  const expandRatio = Math.max(0, Math.min(1, (h - 34) / 86))
  const outer = buildNotchPath({
    width: w,
    height: h,
    variant: 'standard',
    anchor: props.anchor,
    expandRatio,
    strokeInset: 0.5,
  })
  const inner = buildNotchPath({
    width: w,
    height: h,
    variant: 'standard',
    anchor: props.anchor,
    expandRatio,
    strokeInset: 1.65,
  })
  return {
    fillPath: outer.fillPath,
    innerHighlightPath: inner.strokePath,
    hemPath: outer.hemPath,
    earLeft: outer.metrics.earLeft,
    earRight: outer.metrics.earRight,
  }
})

const cavityStyle = computed(() => {
  if (isNotch.value) {
    return { clipPath: `url(#${clipId})` }
  }
  const r = Math.min(props.cornerRadius, measured.value.height / 2)
  return { borderRadius: `${r}px` }
})

const labelBandStyle = computed(() => {
  const bandH = props.labelHeight && props.labelHeight > 0
    ? Math.min(props.labelHeight, measured.value.height)
    : measured.value.height
  const padL = isNotch.value ? Math.round(notchGeometry.value.earLeft + 10) : 14
  const padR = isNotch.value ? Math.round(notchGeometry.value.earRight + 10) : 14
  return {
    height: `${bandH}px`,
    paddingLeft: `${padL}px`,
    paddingRight: `${padR}px`,
  }
})

// 流体物理引擎状态（平滑跟随进度 + 速度惯性 slosh + 微气泡）
const displayLevel = shallowRef(Math.min(100, Math.max(0, props.progress)))

const submergedClipStyle = computed(() => {
  const rightInset = Math.max(0, 100 - Math.min(100, Math.max(0, displayLevel.value)))
  return {
    ...labelBandStyle.value,
    clipPath: `inset(0 ${rightInset.toFixed(2)}% 0 0)`,
  }
})

interface Bubble {
  u: number
  v: number
  r: number
  speed: number
  drift: number
  phase: number
  alpha: number
}

const bubbles: Bubble[] = Array.from({ length: 12 }, (_, i) => ({
  u: ((i * 37 + 11) % 100) / 100,
  v: ((i * 53 + 19) % 100) / 100,
  r: 1.05 + (i % 3) * 0.55,
  speed: 0.14 + (i % 5) * 0.05,
  drift: 0.45 + (i % 3) * 0.3,
  phase: i * 1.23,
  alpha: 0.24 + (i % 4) * 0.11,
}))

let rafId = 0
let lastTime = 0
let elapsed = 0
let currentLevel = Math.min(100, Math.max(0, props.progress))
let prevTarget = currentLevel
let sloshEnergy = 0.28
let sloshVel = 0
let disposed = false
let resizeObserver: ResizeObserver | null = null

function isMotionReduced(): boolean {
  return (
    props.reduced ||
    document.documentElement.dataset.reducedMotion === '1' ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  )
}

function syncCanvas(): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  const canvas = canvasRef.value
  if (!canvas) return null
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const w = Math.max(40, measured.value.width)
  const h = Math.max(24, measured.value.height)
  const cw = Math.round(w * dpr)
  const ch = Math.round(h * dpr)
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw
    canvas.height = ch
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  return { ctx, w, h }
}

function drawFrame(dt: number): void {
  const ready = syncCanvas()
  if (!ready) return
  const { ctx, w, h } = ready
  const pal = activePalette.value
  const frac = Math.min(1, Math.max(0, currentLevel / 100))

  ctx.clearRect(0, 0, w, h)
  if (frac <= 0.002) return

  const reduced = isMotionReduced()
  const edgeDamp = Math.sin(frac * Math.PI)
  const calmFactor = props.complete || frac >= 0.996 ? 0 : Math.pow(edgeDamp, 0.55)
  const energy = reduced ? 0 : (0.36 + sloshEnergy * 1.15) * calmFactor

  const frontX = w * frac
  const amp1 = (2.3 + energy * 4.0) * Math.min(1, frontX / 16)
  const amp2 = (1.3 + energy * 2.2) * Math.min(1, frontX / 16)
  const steps = 26

  ctx.save()

  // 后层淡色次波（相位错开，营造液柱纵深）
  ctx.beginPath()
  ctx.moveTo(0, 0)
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const y = t * h
    const wave =
      Math.sin(t * Math.PI * 2.4 - elapsed * 3.8 + 1.4) * amp1 * 0.85 +
      Math.cos(t * Math.PI * 4.2 + elapsed * 5.2) * amp2 * 0.68
    const x = Math.min(w + 2, Math.max(0, frontX + 2.2 + wave))
    ctx.lineTo(x, y)
  }
  ctx.lineTo(0, h)
  ctx.closePath()
  ctx.fillStyle = pal.backWave
  ctx.fill()

  // 前层主体液态充能柱
  const bodyGrad = ctx.createLinearGradient(0, 0, Math.max(24, frontX), h)
  bodyGrad.addColorStop(0, pal.deep)
  bodyGrad.addColorStop(0.62, pal.mid)
  bodyGrad.addColorStop(1, pal.top)

  const frontPts: Array<{ x: number; y: number }> = []
  ctx.beginPath()
  ctx.moveTo(0, 0)
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const y = t * h
    const wave =
      Math.sin(t * Math.PI * 2.2 + elapsed * 4.6) * amp1 +
      Math.sin(t * Math.PI * 4.5 - elapsed * 6.4 + 0.8) * amp2
    const x = Math.min(w + 2, Math.max(0, frontX + wave))
    frontPts.push({ x, y })
    ctx.lineTo(x, y)
  }
  ctx.lineTo(0, h)
  ctx.closePath()
  ctx.fillStyle = bodyGrad
  ctx.fill()

  // 内部流动微气泡 + 顶部柔和反光带
  ctx.save()
  ctx.clip()
  for (const b of bubbles) {
    if (!reduced) {
      b.u = (b.u + dt * (b.speed * 0.72 + sloshEnergy * 0.16)) % 1
    }
    const bx = b.u * Math.max(8, frontX - 5)
    const by = b.v * h + Math.sin(elapsed * 2.4 + b.phase) * 2.2 * b.drift
    ctx.beginPath()
    ctx.arc(bx, by, b.r, 0, Math.PI * 2)
    ctx.fillStyle = `rgba(255, 255, 255, ${b.alpha.toFixed(2)})`
    ctx.fill()
  }

  const topBand = ctx.createLinearGradient(0, 0, 0, h * 0.46)
  topBand.addColorStop(0, isNotch.value ? 'rgba(255, 255, 255, 0.20)' : 'rgba(255, 255, 255, 0.34)')
  topBand.addColorStop(1, 'rgba(255, 255, 255, 0)')
  ctx.fillStyle = topBand
  ctx.fillRect(0, 0, w, h * 0.46)
  ctx.restore()

  // 前沿光亮液面弯月弧线（非满格时显示）
  if (frac > 0.02 && frac < 0.992 && frontPts.length) {
    ctx.beginPath()
    ctx.moveTo(frontPts[0].x, frontPts[0].y)
    for (let i = 1; i < frontPts.length; i++) {
      ctx.lineTo(frontPts[i].x, frontPts[i].y)
    }
    ctx.strokeStyle = pal.crest
    ctx.lineWidth = 1.55
    ctx.shadowColor = pal.glow
    ctx.shadowBlur = 7
    ctx.stroke()
  }

  ctx.restore()
}

function tick(ts: number): void {
  rafId = 0
  if (disposed || document.hidden) return
  if (!lastTime) lastTime = ts
  const dt = Math.min(Math.max((ts - lastTime) / 1000, 0), 0.05)
  lastTime = ts
  elapsed += dt

  const target = Math.min(100, Math.max(0, props.progress))
  const deltaTarget = Math.abs(target - prevTarget)
  if (deltaTarget > 0.05) {
    sloshEnergy = Math.min(1.25, sloshEnergy + deltaTarget * 0.038)
    prevTarget = target
  }

  const reduced = isMotionReduced()
  const diff = target - currentLevel
  if (reduced) {
    currentLevel = target
    sloshEnergy = 0
  } else {
    const step = diff * Math.min(1, dt * 10)
    currentLevel = Math.abs(diff) < 0.05 ? target : currentLevel + step
    const desiredEnergy = Math.min(1.05, Math.abs(diff) * 0.036)
    const acc = (desiredEnergy - sloshEnergy) * 5.0 - sloshVel * 3.0
    sloshVel += acc * dt
    sloshEnergy = Math.max(0, sloshEnergy + sloshVel * dt)
  }
  displayLevel.value = currentLevel

  drawFrame(dt)

  if (!reduced) {
    rafId = window.requestAnimationFrame(tick)
  }
}

function startLoop(): void {
  if (disposed || rafId || document.hidden) return
  if (isMotionReduced()) {
    currentLevel = Math.min(100, Math.max(0, props.progress))
    displayLevel.value = currentLevel
    drawFrame(0)
    return
  }
  lastTime = 0
  rafId = window.requestAnimationFrame(tick)
}

function stopLoop(): void {
  if (rafId) {
    window.cancelAnimationFrame(rafId)
    rafId = 0
  }
  lastTime = 0
}

function onVisibilityChange(): void {
  if (document.hidden) stopLoop()
  else startLoop()
}

watch(
  () => [props.width, props.height] as const,
  ([w, h]) => {
    if (w > 0 && h > 0) {
      measured.value = { width: w, height: h }
      if (isMotionReduced()) drawFrame(0)
    }
  },
)

watch(
  () => [props.progress, props.tone, props.complete, props.contourMode, props.reduced] as const,
  () => {
    if (isMotionReduced()) {
      stopLoop()
      currentLevel = Math.min(100, Math.max(0, props.progress))
      displayLevel.value = currentLevel
      drawFrame(0)
    } else {
      startLoop()
    }
  },
)

onMounted(() => {
  const el = rootRef.value
  if (el) {
    const box = el.getBoundingClientRect()
    if (box.width > 10 && box.height > 10) {
      measured.value = { width: box.width, height: box.height }
    }
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(([entry]) => {
        if (!entry) return
        const { width, height } = entry.contentRect
        if (width > 10 && height > 10) {
          measured.value = { width, height }
          if (isMotionReduced()) drawFrame(0)
        }
      })
      resizeObserver.observe(el)
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  startLoop()
})

onBeforeUnmount(() => {
  disposed = true
  stopLoop()
  resizeObserver?.disconnect()
  resizeObserver = null
  document.removeEventListener('visibilitychange', onVisibilityChange)
})
</script>

<template>
  <div
    ref="rootRef"
    class="island-charge-fill"
    :class="[
      `is-${contourMode}`,
      { 'is-dark': dark, 'is-complete': complete },
    ]"
    :style="{ '--charge-glow': activePalette.glow }"
    aria-hidden="true"
  >
    <svg v-if="isNotch" class="charge-notch-defs" width="0" height="0">
      <defs>
        <clipPath :id="clipId" clipPathUnits="userSpaceOnUse">
          <path :d="notchGeometry.fillPath" />
        </clipPath>
      </defs>
    </svg>

    <div class="charge-cavity" :style="cavityStyle">
      <canvas ref="canvasRef" class="charge-canvas" />

      <!-- 悬浮胶囊顶部镜面弧光；贴顶刘海采用整宽环境柔光，绝不割裂左右耳翼 -->
      <div v-if="!isNotch" class="charge-floating-specular" />
      <div v-else class="charge-notch-ambient" />

      <!-- 双层反色清晰进度文字（精准对齐顶部主胶囊行，液面扫过自动黑白切割） -->
      <div class="charge-label-band is-base" :style="labelBandStyle">
        <span class="charge-dot" :style="{ background: activePalette.swatch }" />
        <span class="charge-copy">{{ label }}</span>
      </div>
      <div class="charge-label-band is-submerged" :style="submergedClipStyle">
        <span class="charge-dot is-bright" />
        <span class="charge-copy">{{ label }}</span>
      </div>
    </div>

    <!-- 贴顶刘海连续折光高光边与底部弧形反射带（顶部 y=0 开放融入屏幕上沿） -->
    <svg
      v-if="isNotch"
      class="charge-notch-rim"
      :viewBox="`0 0 ${measured.width} ${measured.height}`"
    >
      <defs>
        <linearGradient :id="innerGradId" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#ffffff" stop-opacity="0.16" />
          <stop offset="38%" stop-color="#ffffff" stop-opacity="0.54" />
          <stop offset="100%" stop-color="#ffffff" stop-opacity="0.82" />
        </linearGradient>
        <linearGradient :id="hemGradId" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#ffffff" stop-opacity="0" />
          <stop offset="28%" stop-color="#ffffff" stop-opacity="0.65" />
          <stop offset="72%" stop-color="#ffffff" stop-opacity="0.65" />
          <stop offset="100%" stop-color="#ffffff" stop-opacity="0" />
        </linearGradient>
      </defs>
      <path class="charge-notch-inner" :stroke="`url(#${innerGradId})`" :d="notchGeometry.innerHighlightPath" />
      <path v-if="notchGeometry.hemPath" class="charge-notch-hem" :stroke="`url(#${hemGradId})`" :d="notchGeometry.hemPath" />
    </svg>
  </div>
</template>

<style scoped>
.island-charge-fill {
  position: absolute;
  inset: 0;
  z-index: 2;
  pointer-events: none;
  overflow: hidden;
  transition: filter 280ms ease;
}

.island-charge-fill.is-complete {
  filter: drop-shadow(0 0 10px var(--charge-glow));
}

.charge-notch-defs {
  position: absolute;
  width: 0;
  height: 0;
  pointer-events: none;
}

.charge-cavity {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.charge-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}

.charge-floating-specular {
  position: absolute;
  left: 12px;
  right: 12px;
  top: 2px;
  height: 44%;
  border-radius: 999px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.52) 0%, rgba(255, 255, 255, 0.08) 58%, rgba(255, 255, 255, 0) 100%);
}

.island-charge-fill.is-dark .charge-floating-specular {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.28) 0%, rgba(255, 255, 255, 0.04) 58%, rgba(255, 255, 255, 0) 100%);
}

.charge-notch-ambient {
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.22) 0%, rgba(255, 255, 255, 0.04) 38%, rgba(255, 255, 255, 0) 68%, rgba(255, 255, 255, 0.12) 100%);
}

.island-charge-fill.is-dark .charge-notch-ambient {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.10) 0%, rgba(255, 255, 255, 0) 48%, rgba(255, 255, 255, 0.07) 100%);
}

/* 双层反色清晰进度文字 */
.charge-label-band {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 650;
  letter-spacing: 0.01em;
  font-variant-numeric: tabular-nums;
  user-select: none;
  overflow: hidden;
}

.charge-label-band.is-base {
  color: #141923;
}

.island-charge-fill.is-dark .charge-label-band.is-base {
  color: #f1f5f9;
}

.charge-label-band.is-submerged {
  color: #ffffff;
  text-shadow: 0 1px 4px rgba(15, 23, 42, 0.3);
}

.charge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  box-shadow: 0 0 6px currentColor;
}

.charge-dot.is-bright {
  background: #ffffff;
  box-shadow: 0 0 7px rgba(255, 255, 255, 0.9);
}

.charge-copy {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.charge-notch-rim {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
}

.charge-notch-inner {
  fill: none;
  stroke-width: 1.25px;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.island-charge-fill.is-dark .charge-notch-inner {
  opacity: 0.45;
}

.charge-notch-hem {
  fill: none;
  stroke-width: 1.5px;
  stroke-linecap: round;
  opacity: 0.72;
}
</style>
