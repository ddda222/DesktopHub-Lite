<script setup lang="ts">
/**
 * IslandLiquidChargeDemo — 灵动岛透明玻璃「液态充能波浪进度」预览演示组件。
 *
 * 1:1 复刻清透玻璃灵动岛胶囊在打包 / 传输 / 充能等持续进度场景下的物理流体视觉：
 * - 支持双形态壳体切换：悬浮胶囊（floating） / 贴顶刘海（notch，含顶沿无缝内凹耳翼）；
 * - 支持双液态推进模式：
 *   1. 横向充能（horizontal）：电池式左→右流动液柱，前沿垂直双相位波浪 + 亮弧弯月面 + 悬浮气泡；
 *   2. 纵向蓄水（vertical）：液位式底→顶平滑蓄水，双频双相位波纹 + 速度惯性晃动（slosh）+ 表面反光高光与上升气泡；
 * - 支持 0%~100% 手动拖动、「模拟充能 0→100%」自动演示（满格柔和流光收平）、3 套配色（冰晶蓝 / 充能绿 / 构建琥珀）；
 * - 双层裁切反色进度文字（如「打包构建中 · 68%」），液面掠过文字时自动高对比切割，始终清晰可读。
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue'
import { buildNotchPath } from '@/features/island/notchPath'

type ShellMode = 'floating' | 'notch'
type FillMode = 'horizontal' | 'vertical'
type LiquidTone = 'ice' | 'charge' | 'amber'

const props = withDefaults(
  defineProps<{
    appearance?: 'light' | 'dark'
  }>(),
  {
    appearance: 'light',
  },
)

interface TonePalette {
  id: LiquidTone
  label: string
  swatch: string
  deep: string
  mid: string
  top: string
  backWave: string
  crest: string
  glow: string
  rim: string
}

const TONE_PALETTES: Record<LiquidTone, TonePalette> = {
  ice: {
    id: 'ice',
    label: '冰晶蓝',
    swatch: '#3291FF',
    deep: 'rgba(29, 108, 242, 0.90)',
    mid: 'rgba(50, 145, 255, 0.84)',
    top: 'rgba(125, 211, 252, 0.78)',
    backWave: 'rgba(56, 189, 248, 0.38)',
    crest: 'rgba(224, 245, 255, 0.92)',
    glow: 'rgba(50, 145, 255, 0.42)',
    rim: 'rgba(96, 176, 255, 0.65)',
  },
  charge: {
    id: 'charge',
    label: '充能绿',
    swatch: '#10B981',
    deep: 'rgba(5, 150, 105, 0.90)',
    mid: 'rgba(16, 185, 129, 0.84)',
    top: 'rgba(110, 231, 183, 0.78)',
    backWave: 'rgba(52, 211, 153, 0.36)',
    crest: 'rgba(236, 253, 245, 0.92)',
    glow: 'rgba(16, 185, 129, 0.42)',
    rim: 'rgba(52, 211, 153, 0.65)',
  },
  amber: {
    id: 'amber',
    label: '构建琥珀',
    swatch: '#F59E0B',
    deep: 'rgba(217, 119, 6, 0.90)',
    mid: 'rgba(245, 158, 11, 0.84)',
    top: 'rgba(253, 224, 71, 0.76)',
    backWave: 'rgba(251, 191, 36, 0.36)',
    crest: 'rgba(255, 251, 235, 0.92)',
    glow: 'rgba(245, 158, 11, 0.42)',
    rim: 'rgba(251, 191, 36, 0.68)',
  },
}

const TONE_LIST: readonly TonePalette[] = [TONE_PALETTES.ice, TONE_PALETTES.charge, TONE_PALETTES.amber]
const QUICK_STOPS = [0, 32, 68, 100] as const

const shellMode = shallowRef<ShellMode>('floating')
const fillMode = shallowRef<FillMode>('horizontal')
const tone = shallowRef<LiquidTone>('ice')
const progress = shallowRef(68)
const autoCharging = shallowRef(false)
const completionGlow = shallowRef(false)

const stageRef = ref<HTMLDivElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)

const activePalette = computed(() => TONE_PALETTES[tone.value])
const clampedProgress = computed(() => Math.min(100, Math.max(0, Math.round(progress.value))))

const stageLabel = computed(() => {
  const p = clampedProgress.value
  if (p <= 0) return '等待充能'
  if (p >= 100) return '构建完成'
  if (tone.value === 'charge') return '快充进行中'
  if (tone.value === 'amber') return p < 40 ? '编译资源中' : p < 82 ? '打包构建中' : '封装校验中'
  return p < 35 ? '同步流晶模块' : p < 85 ? '打包构建中' : '即将就绪'
})

const progressText = computed(() => `${stageLabel.value} · ${clampedProgress.value}%`)

/** 贴顶刘海与悬浮胶囊统一画布尺寸（CSS px）；刘海严格复用项目 notchPath G1 连续三次贝塞尔流体耳翼 */
const CAPSULE_W = computed(() => (shellMode.value === 'notch' ? 316 : 288))
const CAPSULE_H = computed(() => (shellMode.value === 'notch' ? 48 : 48))

const uid = useId().replace(/[^a-z0-9-]/gi, '')
const notchClipId = `island-charge-notch-clip-${uid}`
const notchInnerGradId = `island-charge-inner-grad-${uid}`
const notchHemGradId = `island-charge-hem-grad-${uid}`

/** 贴顶刘海零接缝单路径几何（外轮廓、共线外描边、等距内缩玻璃折光高光边与底部弧形反射带） */
const notchGeometry = computed(() => {
  const w = CAPSULE_W.value
  const h = CAPSULE_H.value
  const outer = buildNotchPath({
    width: w,
    height: h,
    variant: 'standard',
    anchor: 'center',
    expandRatio: 0.42,
    earTension: 0.58,
    strokeInset: 0.5,
  })
  const inner = buildNotchPath({
    width: w,
    height: h,
    variant: 'standard',
    anchor: 'center',
    expandRatio: 0.42,
    earTension: 0.58,
    strokeInset: 1.75,
  })
  return {
    fillPath: outer.fillPath,
    strokePath: outer.strokePath,
    innerHighlightPath: inner.strokePath,
    hemPath: outer.hemPath,
  }
})

/** 反色顶层文字裁切区域：与液面位置实时同步，确保液面穿越文字时依然高对比锐利 */
const liquidClipStyle = computed(() => {
  const pct = Math.min(100, Math.max(0, displayLevel.value))
  if (fillMode.value === 'horizontal') {
    const rightInset = Math.max(0, 100 - pct)
    return { clipPath: `inset(0 ${rightInset.toFixed(2)}% 0 0)` }
  }
  const topInset = Math.max(0, 100 - pct)
  return { clipPath: `inset(${topInset.toFixed(2)}% 0 0 0)` }
})

// 流体物理模拟状态（平滑跟踪进度 + 速度惯性 slosh 弹簧 + 微气泡粒子）
const displayLevel = shallowRef(progress.value)

interface Bubble {
  u: number
  v: number
  r: number
  speed: number
  drift: number
  phase: number
  alpha: number
}

const bubbles: Bubble[] = Array.from({ length: 14 }, (_, i) => ({
  u: ((i * 37) % 100) / 100,
  v: ((i * 53 + 17) % 100) / 100,
  r: 1.2 + (i % 4) * 0.65,
  speed: 0.14 + (i % 5) * 0.055,
  drift: 0.5 + (i % 3) * 0.35,
  phase: i * 1.17,
  alpha: 0.25 + (i % 4) * 0.12,
}))

let rafId = 0
let lastTime = 0
let elapsed = 0
let currentLevel = progress.value
let prevTarget = progress.value
let sloshEnergy = 0.22
let sloshVel = 0
let isInViewport = true
let reducedMotion = false
let autoStartTs = 0
let completionGlowTimer = 0
let io: IntersectionObserver | null = null

function triggerCompletionGlow(): void {
  completionGlow.value = true
  clearTimeout(completionGlowTimer)
  completionGlowTimer = window.setTimeout(() => {
    completionGlow.value = false
  }, 1500)
}

function toggleAutoCharge(): void {
  if (autoCharging.value) {
    autoCharging.value = false
    return
  }
  completionGlow.value = false
  progress.value = 0
  currentLevel = 0
  displayLevel.value = 0
  sloshEnergy = 0.72
  autoStartTs = 0
  autoCharging.value = true
  ensureLoop()
}

function setQuickStop(val: number): void {
  autoCharging.value = false
  progress.value = val
  if (val === 100) triggerCompletionGlow()
}

function onSliderInput(event: Event): void {
  autoCharging.value = false
  const val = Number((event.target as HTMLInputElement).value)
  progress.value = Math.min(100, Math.max(0, val))
}

function syncCanvasSize(): { ctx: CanvasRenderingContext2D; w: number; h: number } | null {
  const canvas = canvasRef.value
  if (!canvas) return null
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const w = CAPSULE_W.value
  const h = CAPSULE_H.value
  const targetW = Math.round(w * dpr)
  const targetH = Math.round(h * dpr)
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  return { ctx, w, h }
}

function drawLiquidFrame(dt: number): void {
  const ready = syncCanvasSize()
  if (!ready) return
  const { ctx, w, h } = ready
  const pal = activePalette.value
  const frac = Math.min(1, Math.max(0, currentLevel / 100))

  ctx.clearRect(0, 0, w, h)
  if (frac <= 0.002) return

  // 在 0% 和 100% 端自动收敛波幅，满格时完全平息
  const edgeDamp = Math.sin(Math.min(1, Math.max(0, frac)) * Math.PI)
  const calmFactor = frac >= 0.996 ? 0 : Math.pow(edgeDamp, 0.55)
  const energy = reducedMotion ? 0 : (0.34 + sloshEnergy * 1.15) * calmFactor

  ctx.save()

  if (fillMode.value === 'horizontal') {
    const frontX = w * frac
    const amp1 = (2.6 + energy * 4.4) * Math.min(1, frontX / 18)
    const amp2 = (1.5 + energy * 2.5) * Math.min(1, frontX / 18)
    const steps = 28

    // 后层淡色次波（相位错开，营造流体纵深与折射折射感）
    ctx.beginPath()
    ctx.moveTo(0, 0)
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const y = t * h
      const wave =
        Math.sin(t * Math.PI * 2.4 - elapsed * 3.8 + 1.4) * amp1 * 0.85 +
        Math.cos(t * Math.PI * 4.2 + elapsed * 5.2) * amp2 * 0.7
      const x = Math.min(w + 2, Math.max(0, frontX + 2.5 + wave))
      ctx.lineTo(x, y)
    }
    ctx.lineTo(0, h)
    ctx.closePath()
    ctx.fillStyle = pal.backWave
    ctx.fill()

    // 前层主体液态充能体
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

    // 内部液态气泡（向右微漂浮 + 轻微上下摆动）
    ctx.save()
    ctx.clip()
    for (const b of bubbles) {
      if (!reducedMotion) {
        b.u = (b.u + dt * (b.speed * 0.75 + sloshEnergy * 0.18)) % 1
      }
      const bx = b.u * Math.max(8, frontX - 6)
      const by = b.v * h + Math.sin(elapsed * 2.4 + b.phase) * 2.6 * b.drift
      ctx.beginPath()
      ctx.arc(bx, by, b.r, 0, Math.PI * 2)
      ctx.fillStyle = `rgba(255, 255, 255, ${b.alpha.toFixed(2)})`
      ctx.fill()
    }
    // 顶部柔和流光反射带（贴顶刘海态放轻顶部白度，保持与耳翼无缝过渡）
    const topBand = ctx.createLinearGradient(0, 0, 0, h * 0.46)
    topBand.addColorStop(0, shellMode.value === 'notch' ? 'rgba(255, 255, 255, 0.20)' : 'rgba(255, 255, 255, 0.34)')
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
      ctx.lineWidth = 1.65
      ctx.shadowColor = pal.glow
      ctx.shadowBlur = 7
      ctx.stroke()
    }
  } else {
    // 纵向蓄水（液位式底→顶）
    const surfaceY = h * (1 - frac)
    const amp1 = 2.0 + energy * 4.0
    const amp2 = 1.1 + energy * 2.2
    const tilt = reducedMotion ? 0 : Math.sin(elapsed * 5.2) * sloshEnergy * 2.2 * calmFactor
    const steps = 44

    // 后层延迟相位波浪
    ctx.beginPath()
    ctx.moveTo(0, h)
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const x = t * w
      const slope = (t - 0.5) * -tilt * 0.8
      const wave =
        Math.sin(t * Math.PI * 3.1 - elapsed * 3.4 + 1.7) * amp1 * 0.9 +
        Math.cos(t * Math.PI * 5.6 + elapsed * 4.8) * amp2 * 0.7
      const y = Math.min(h + 2, Math.max(-2, surfaceY - 1.5 + slope + wave))
      ctx.lineTo(x, y)
    }
    ctx.lineTo(w, h)
    ctx.closePath()
    ctx.fillStyle = pal.backWave
    ctx.fill()

    // 主体蓄水液层
    const bodyGrad = ctx.createLinearGradient(0, Math.max(0, surfaceY - 4), 0, h)
    bodyGrad.addColorStop(0, pal.top)
    bodyGrad.addColorStop(0.42, pal.mid)
    bodyGrad.addColorStop(1, pal.deep)

    const crestPts: Array<{ x: number; y: number }> = []
    ctx.beginPath()
    ctx.moveTo(0, h)
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      const x = t * w
      const slope = (t - 0.5) * tilt
      const wave =
        Math.sin(t * Math.PI * 2.6 + elapsed * 4.2) * amp1 +
        Math.sin(t * Math.PI * 5.2 - elapsed * 6.0 + 0.6) * amp2
      const y = Math.min(h + 2, Math.max(-2, surfaceY + slope + wave))
      crestPts.push({ x, y })
      ctx.lineTo(x, y)
    }
    ctx.lineTo(w, h)
    ctx.closePath()
    ctx.fillStyle = bodyGrad
    ctx.fill()

    // 液层内部缓缓上升的微气泡
    ctx.save()
    ctx.clip()
    const fillH = Math.max(6, h - surfaceY)
    for (const b of bubbles) {
      if (!reducedMotion) {
        b.v = (b.v - dt * (b.speed * 0.9 + sloshEnergy * 0.16) + 1) % 1
      }
      const bx = b.u * w + Math.sin(elapsed * 2.6 + b.phase) * 3.2 * b.drift
      const by = surfaceY + 4 + b.v * fillH
      ctx.beginPath()
      ctx.arc(bx, by, b.r, 0, Math.PI * 2)
      ctx.fillStyle = `rgba(255, 255, 255, ${b.alpha.toFixed(2)})`
      ctx.fill()
    }
    ctx.restore()

    // 水面表层反光高光弧
    if (frac > 0.02 && frac < 0.992 && crestPts.length) {
      ctx.beginPath()
      ctx.moveTo(crestPts[0].x, crestPts[0].y)
      for (let i = 1; i < crestPts.length; i++) {
        ctx.lineTo(crestPts[i].x, crestPts[i].y)
      }
      ctx.strokeStyle = pal.crest
      ctx.lineWidth = 1.65
      ctx.shadowColor = pal.glow
      ctx.shadowBlur = 8
      ctx.stroke()
    }
  }

  ctx.restore()
}

function tick(ts: number): void {
  rafId = 0
  if (!isInViewport) return
  if (!lastTime) lastTime = ts
  const dt = Math.min(Math.max((ts - lastTime) / 1000, 0), 0.05)
  lastTime = ts
  elapsed += dt

  // 自动充能 0 -> 100% 缓动曲线（约 3.8s 完成，含拟真增速与末尾收平）
  if (autoCharging.value) {
    if (!autoStartTs) autoStartTs = ts
    const raw = Math.min(1, (ts - autoStartTs) / 3800)
    const eased = raw < 0.5 ? 2 * raw * raw : 1 - Math.pow(-2 * raw + 2, 2) / 2
    progress.value = Math.round(eased * 100)
    if (raw >= 1) {
      progress.value = 100
      autoCharging.value = false
      triggerCompletionGlow()
    }
  }

  // 目标值变化速率注入速度惯性 slosh 能量
  const target = progress.value
  const deltaTarget = Math.abs(target - prevTarget)
  if (deltaTarget > 0.01) {
    sloshEnergy = Math.min(1.35, sloshEnergy + deltaTarget * 0.045)
    prevTarget = target
  }

  // 平滑追随进度并驱动阻尼晃动回落
  const diff = target - currentLevel
  if (reducedMotion) {
    currentLevel = target
    sloshEnergy = 0
  } else {
    const step = diff * Math.min(1, dt * 11)
    currentLevel = Math.abs(diff) < 0.05 ? target : currentLevel + step
    // 当液位正在高速移动时持续补充少量流体扰动，静置时阻尼衰减
    const moveSpeed = Math.abs(diff)
    const desiredEnergy = Math.min(1.15, moveSpeed * 0.04)
    const acc = (desiredEnergy - sloshEnergy) * 5.2 - sloshVel * 3.1
    sloshVel += acc * dt
    sloshEnergy = Math.max(0, sloshEnergy + sloshVel * dt)
  }
  displayLevel.value = currentLevel

  drawLiquidFrame(dt)

  if (!reducedMotion) {
    rafId = window.requestAnimationFrame(tick)
  }
}

function ensureLoop(): void {
  if (rafId || !isInViewport) return
  if (reducedMotion) {
    currentLevel = progress.value
    displayLevel.value = currentLevel
    drawLiquidFrame(0)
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

watch([shellMode, fillMode, tone, progress, () => props.appearance], () => {
  if (reducedMotion) {
    currentLevel = progress.value
    displayLevel.value = currentLevel
    drawLiquidFrame(0)
  } else {
    sloshEnergy = Math.min(1.3, sloshEnergy + 0.35)
    ensureLoop()
  }
})

onMounted(() => {
  reducedMotion =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches

  if (stageRef.value && typeof IntersectionObserver !== 'undefined') {
    io = new IntersectionObserver(([entry]) => {
      isInViewport = Boolean(entry?.isIntersecting)
      if (isInViewport) ensureLoop()
      else stopLoop()
    })
    io.observe(stageRef.value)
  }
  ensureLoop()
})

onBeforeUnmount(() => {
  stopLoop()
  clearTimeout(completionGlowTimer)
  io?.disconnect()
  io = null
})
</script>

<template>
  <div ref="stageRef" class="charge-demo" :class="`is-${appearance}`">
    <!-- 顶部模拟屏幕边界与 1:1 透明玻璃灵动岛胶囊预览舞台 -->
    <div
      class="charge-stage"
      :class="[`shell-${shellMode}`, { 'is-complete-glow': completionGlow || clampedProgress === 100 }]"
      :style="{ '--tone-glow': activePalette.glow, '--tone-rim': activePalette.rim }"
    >
      <div class="charge-screen-bezel" aria-hidden="true">
        <span class="bezel-caption">{{ shellMode === 'notch' ? '屏幕顶沿 · 贴顶刘海' : '悬浮胶囊 · 居中停靠' }}</span>
        <span class="bezel-mode-tag">{{ fillMode === 'horizontal' ? '横向充能' : '纵向蓄水' }}</span>
      </div>

      <div
        class="island-glass-shell"
        :class="[`is-${shellMode}`, { 'is-full': clampedProgress >= 100, 'is-burst': completionGlow }]"
        :style="{ width: `${CAPSULE_W}px`, height: `${CAPSULE_H}px` }"
        role="progressbar"
        :aria-valuenow="clampedProgress"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-label="progressText"
      >
        <!-- 贴顶刘海使用内联 SVG clipPath（与 notchPath 同源 G1 贝塞尔耳翼），确保液面与轮廓零接缝 -->
        <svg v-if="shellMode === 'notch'" class="notch-defs" width="0" height="0" aria-hidden="true">
          <defs>
            <clipPath :id="notchClipId" clipPathUnits="userSpaceOnUse">
              <path :d="notchGeometry.fillPath" />
            </clipPath>
          </defs>
        </svg>

        <!-- 玻璃内腔（被圆角或刘海轮廓裁切）：液态画布 + 双层反色文字 + 匹配形态的玻璃高光层 -->
        <div
          class="island-glass-cavity"
          :style="shellMode === 'notch' ? { clipPath: `url(#${notchClipId})` } : undefined"
        >
          <canvas ref="canvasRef" class="island-liquid-canvas" aria-hidden="true" />

          <!-- 双层反色清晰进度文字：底层深/浅高对比字 + 顶层按液面实时裁切的纯白高亮字 -->
          <div class="island-label-layer is-base">
            <span class="island-status-dot" :style="{ background: activePalette.swatch }" />
            <span class="island-status-copy">{{ progressText }}</span>
          </div>
          <div class="island-label-layer is-submerged" :style="liquidClipStyle" aria-hidden="true">
            <span class="island-status-dot is-bright" />
            <span class="island-status-copy">{{ progressText }}</span>
          </div>

          <!-- 悬浮胶囊专属顶部镜面弧光与内折射边缘；贴顶刘海禁用矩形顶白边，彻底消除耳翼断层 -->
          <template v-if="shellMode === 'floating'">
            <div class="island-specular-arc" aria-hidden="true" />
            <div class="island-inner-refract" aria-hidden="true" />
          </template>
          <div v-else class="notch-ambient-sheen" aria-hidden="true" />
        </div>

        <!-- 贴顶刘海专属单路径连续光学描边层：顶沿自然开放，沿 G1 耳翼→侧壁→底角连续折射 -->
        <svg
          v-if="shellMode === 'notch'"
          class="notch-rim-svg"
          :viewBox="`0 0 ${CAPSULE_W} ${CAPSULE_H}`"
          aria-hidden="true"
        >
          <defs>
            <linearGradient :id="notchInnerGradId" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stop-color="#ffffff" stop-opacity="0.16" />
              <stop offset="38%" stop-color="#ffffff" stop-opacity="0.58" />
              <stop offset="100%" stop-color="#ffffff" stop-opacity="0.86" />
            </linearGradient>
            <linearGradient :id="notchHemGradId" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stop-color="#ffffff" stop-opacity="0" />
              <stop offset="28%" stop-color="#ffffff" stop-opacity="0.68" />
              <stop offset="72%" stop-color="#ffffff" stop-opacity="0.68" />
              <stop offset="100%" stop-color="#ffffff" stop-opacity="0" />
            </linearGradient>
          </defs>
          <path class="notch-inner-sheen" :stroke="`url(#${notchInnerGradId})`" :d="notchGeometry.innerHighlightPath" />
          <path v-if="notchGeometry.hemPath" class="notch-hem-glow" :stroke="`url(#${notchHemGradId})`" :d="notchGeometry.hemPath" />
          <path class="notch-rim-stroke" :d="notchGeometry.strokePath" />
        </svg>
      </div>
    </div>

    <!-- 底部交互控制台：壳体形态 / 推进方向 / 液态配色 / 手动滑块 + 一键模拟充能 -->
    <div class="charge-controls">
      <div class="charge-control-row">
        <div class="charge-pill-group" role="group" aria-label="灵动岛壳体形态">
          <button
            type="button"
            class="charge-pill-btn"
            :class="{ 'is-active': shellMode === 'floating' }"
            @click="shellMode = 'floating'"
          >
            悬浮胶囊
          </button>
          <button
            type="button"
            class="charge-pill-btn"
            :class="{ 'is-active': shellMode === 'notch' }"
            @click="shellMode = 'notch'"
          >
            贴顶刘海
          </button>
        </div>

        <div class="charge-pill-group" role="group" aria-label="液态充能方向">
          <button
            type="button"
            class="charge-pill-btn"
            :class="{ 'is-active': fillMode === 'horizontal' }"
            @click="fillMode = 'horizontal'"
          >
            横向充能（左→右）
          </button>
          <button
            type="button"
            class="charge-pill-btn"
            :class="{ 'is-active': fillMode === 'vertical' }"
            @click="fillMode = 'vertical'"
          >
            纵向蓄水（底→顶）
          </button>
        </div>

        <div class="charge-tone-group" role="group" aria-label="液态色彩">
          <button
            v-for="item in TONE_LIST"
            :key="item.id"
            type="button"
            class="charge-tone-btn"
            :class="{ 'is-active': tone === item.id }"
            @click="tone = item.id"
          >
            <span class="charge-tone-swatch" :style="{ background: item.swatch }" />
            {{ item.label }}
          </button>
        </div>
      </div>

      <div class="charge-slider-row">
        <label class="charge-slider-wrap">
          <span class="charge-slider-label">充能进度</span>
          <input
            type="range"
            class="charge-range"
            min="0"
            max="100"
            step="1"
            :value="progress"
            :style="{ accentColor: activePalette.swatch }"
            @input="onSliderInput"
          />
          <span class="charge-slider-pct">{{ clampedProgress }}%</span>
        </label>

        <div class="charge-quick-actions">
          <button
            v-for="stop in QUICK_STOPS"
            :key="stop"
            type="button"
            class="charge-stop-btn"
            :class="{ 'is-active': clampedProgress === stop && !autoCharging }"
            @click="setQuickStop(stop)"
          >
            {{ stop }}%
          </button>
          <button
            type="button"
            class="charge-auto-btn"
            :class="{ 'is-running': autoCharging }"
            @click="toggleAutoCharge"
          >
            {{ autoCharging ? '停止充能' : '模拟充能 0→100%' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.charge-demo {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.charge-stage {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 144px;
  padding: 26px 18px 28px;
  border-radius: 14px;
  border: 1px solid color-mix(in srgb, currentColor 11%, transparent);
  background:
    radial-gradient(circle at 22% 20%, rgba(56, 189, 248, 0.14), transparent 52%),
    radial-gradient(circle at 80% 82%, rgba(167, 139, 250, 0.12), transparent 54%),
    color-mix(in srgb, currentColor 3%, transparent);
  overflow: hidden;
}

.charge-stage.shell-notch {
  justify-content: flex-start;
  padding-top: 0;
  padding-bottom: 34px;
}

.charge-screen-bezel {
  position: absolute;
  inset: auto 14px 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 10.5px;
  opacity: 0.58;
  pointer-events: none;
}

/* 1:1 透明玻璃灵动岛胶囊壳体 */
.island-glass-shell {
  position: relative;
  flex: none;
  transition: filter 320ms ease, transform 240ms ease;
}

.island-glass-shell.is-floating {
  border-radius: 999px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.62) 0%, rgba(242, 247, 254, 0.42) 100%);
  backdrop-filter: blur(18px) saturate(165%);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.94),
    inset 0 -1px 0 rgba(255, 255, 255, 0.42),
    inset 0 0 0 1px rgba(15, 23, 42, 0.12),
    0 12px 30px rgba(15, 23, 42, 0.14),
    0 2px 8px rgba(15, 23, 42, 0.08);
}

.charge-demo.is-dark .island-glass-shell.is-floating {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.14) 0%, rgba(255, 255, 255, 0.06) 100%);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.42),
    inset 0 -1px 0 rgba(255, 255, 255, 0.14),
    inset 0 0 0 1px rgba(255, 255, 255, 0.2),
    0 14px 32px rgba(0, 0, 0, 0.45);
}

.island-glass-shell.is-floating.is-full {
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.96),
    inset 0 0 0 1px var(--tone-rim),
    0 0 22px var(--tone-glow),
    0 10px 26px rgba(15, 23, 42, 0.14);
}

.island-glass-shell.is-notch {
  filter: drop-shadow(0 10px 22px rgba(15, 23, 42, 0.16));
}

.island-glass-shell.is-notch.is-full {
  filter: drop-shadow(0 8px 22px var(--tone-glow));
}

.island-glass-shell.is-burst {
  transform: scale(1.018);
}

.notch-defs {
  position: absolute;
  width: 0;
  height: 0;
  pointer-events: none;
}

.island-glass-cavity {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: inherit;
}

.island-glass-shell.is-notch .island-glass-cavity {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.78) 0%, rgba(244, 248, 255, 0.62) 60%, rgba(238, 245, 254, 0.56) 100%);
  backdrop-filter: blur(18px) saturate(160%);
}

.charge-demo.is-dark .island-glass-shell.is-notch .island-glass-cavity {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.16) 0%, rgba(255, 255, 255, 0.08) 100%);
}

/* 贴顶刘海整宽无折角环境漫射柔光（铺满左右耳翼，绝无圆角断层） */
.notch-ambient-sheen {
  position: absolute;
  inset: 0;
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.28) 0%, rgba(255, 255, 255, 0.05) 36%, rgba(255, 255, 255, 0) 64%, rgba(255, 255, 255, 0.14) 100%);
  pointer-events: none;
}

.charge-demo.is-dark .notch-ambient-sheen {
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.12) 0%, rgba(255, 255, 255, 0) 48%, rgba(255, 255, 255, 0.08) 100%);
}

.island-liquid-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  pointer-events: none;
}

/* 双层反色清晰进度文字 */
.island-label-layer {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 0 22px;
  font-size: 13px;
  font-weight: 650;
  letter-spacing: 0.01em;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
  user-select: none;
}

.island-label-layer.is-base {
  color: #141923;
}

.charge-demo.is-dark .island-label-layer.is-base {
  color: #f1f5f9;
}

.island-label-layer.is-submerged {
  color: #ffffff;
  text-shadow: 0 1px 4px rgba(15, 23, 42, 0.28);
}

.island-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  box-shadow: 0 0 8px currentColor;
}

.island-status-dot.is-bright {
  background: #ffffff;
  box-shadow: 0 0 8px rgba(255, 255, 255, 0.9);
}

.island-status-copy {
  white-space: nowrap;
}

/* 顶部清透玻璃镜面弧光与内折射边缘 */
.island-specular-arc {
  position: absolute;
  left: 14px;
  right: 14px;
  top: 2px;
  height: 44%;
  border-radius: 999px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.62) 0%, rgba(255, 255, 255, 0.12) 55%, rgba(255, 255, 255, 0) 100%);
  pointer-events: none;
}

.charge-demo.is-dark .island-specular-arc {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.34) 0%, rgba(255, 255, 255, 0.06) 55%, rgba(255, 255, 255, 0) 100%);
}

.island-inner-refract {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  box-shadow:
    inset 0 2px 5px rgba(255, 255, 255, 0.35),
    inset 0 -3px 8px rgba(15, 23, 42, 0.08);
  pointer-events: none;
}

.notch-rim-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  overflow: visible;
}

.notch-inner-sheen {
  fill: none;
  stroke-width: 1.35px;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.charge-demo.is-dark .notch-inner-sheen {
  opacity: 0.48;
}

.notch-hem-glow {
  fill: none;
  stroke-width: 1.6px;
  stroke-linecap: round;
  opacity: 0.75;
}

.notch-rim-stroke {
  fill: none;
  stroke: rgba(15, 23, 42, 0.15);
  stroke-width: 1px;
  stroke-linejoin: round;
  stroke-linecap: butt;
}

.charge-demo.is-dark .notch-rim-stroke {
  stroke: rgba(255, 255, 255, 0.24);
}

/* 底部控制区 */
.charge-controls {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.charge-control-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
}

.charge-pill-group,
.charge-tone-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px;
  padding: 2px;
  border-radius: 9px;
  border: 1px solid color-mix(in srgb, currentColor 12%, transparent);
  background: color-mix(in srgb, currentColor 4%, transparent);
}

.charge-pill-btn,
.charge-tone-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 25px;
  padding: 0 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  font-size: 11.5px;
  font-weight: 500;
  opacity: 0.76;
  cursor: pointer;
  transition: background 140ms ease, opacity 140ms ease;
}

.charge-pill-btn:hover,
.charge-tone-btn:hover {
  opacity: 1;
}

.charge-pill-btn.is-active,
.charge-tone-btn.is-active {
  opacity: 1;
  font-weight: 600;
  background: color-mix(in srgb, currentColor 12%, transparent);
}

.charge-tone-swatch {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
}

.charge-slider-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  padding: 9px 12px;
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, currentColor 10%, transparent);
  background: color-mix(in srgb, currentColor 3.5%, transparent);
}

.charge-slider-wrap {
  flex: 1 1 220px;
  display: flex;
  align-items: center;
  gap: 10px;
}

.charge-slider-label {
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
}

.charge-range {
  flex: 1;
  min-width: 110px;
  cursor: pointer;
}

.charge-slider-pct {
  min-width: 38px;
  text-align: right;
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}

.charge-quick-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}

.charge-stop-btn {
  height: 25px;
  padding: 0 8px;
  border-radius: 7px;
  border: 1px solid color-mix(in srgb, currentColor 14%, transparent);
  background: transparent;
  color: inherit;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 550;
  opacity: 0.78;
  cursor: pointer;
}

.charge-stop-btn:hover,
.charge-stop-btn.is-active {
  opacity: 1;
  background: color-mix(in srgb, currentColor 11%, transparent);
  font-weight: 650;
}

.charge-auto-btn {
  height: 26px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid rgba(50, 145, 255, 0.38);
  background: linear-gradient(180deg, #429bff 0%, #2482f6 100%);
  color: #ffffff;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35), 0 2px 6px rgba(50, 145, 255, 0.24);
}

.charge-auto-btn.is-running {
  background: linear-gradient(180deg, #f43f5e 0%, #e11d48 100%);
  border-color: rgba(225, 29, 72, 0.42);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.3), 0 2px 6px rgba(225, 29, 72, 0.24);
}
</style>
