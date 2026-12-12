<script setup lang="ts">
/**
 * 02 · MorphSVG + DrawSVG 灵动岛胶囊状态矢量徽标：
 * - 在闲置 / 异步任务 / 识字 / 审批 / 完成 / 等待回答 / 异常之间平滑变形与描边勾勒；
 * - 完成（pulse/success）、等待回答（question）、错误（error）采用独立描边路径一笔入场；
 * - 支持传入真实进度（0..1）实时闭合外环，或无预估时旋转呼吸；严格尊重 reduced 开关。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { gsap } from '@/lib/gsapMotion'

const props = withDefaults(defineProps<{
  kind: string
  error?: boolean
  progress?: number | null
  reduced?: boolean
}>(), {
  error: false,
  progress: null,
  reduced: false
})

const corePathEl = ref<SVGPathElement | null>(null)
const strokePathEl = ref<SVGPathElement | null>(null)
const arcPathEl = ref<SVGPathElement | null>(null)
const qDot1El = ref<SVGCircleElement | null>(null)
const qDot2El = ref<SVGCircleElement | null>(null)

const activeColor = ref('var(--accent)')
const activeStrokeD = ref('')
const activeStrokeWidth = ref(2)
const isQuestionState = ref(false)

let spinTween: gsap.core.Tween | null = null
let qDot1Tween: gsap.core.Tween | null = null
let qDot2Tween: gsap.core.Tween | null = null
let lastStateSignature = ''

interface GlyphShapeSpec {
  /** 内核填充矢量路径 */
  d: string
  /** 内核填充不透明度（带描边态降为柔和衬底） */
  coreOpacity?: number
  /** 独立描边绘制路径（用于 pulse / success / question / error 一笔勾勒） */
  stroke?: string
  /** 描边线宽 */
  strokeWidth?: number
  /** 描边入场时长（秒，保持在 0.22~0.30s） */
  strokeDur?: number
  /** 外环 DrawSVG 目标区间 */
  arc: string
  /** 是否旋转外环 */
  spin: boolean
  /** 主语义色 */
  color: string
}

const SHAPES: Record<string, GlyphShapeSpec> = {
  idle: {
    d: 'M12 8.5 A3.5 3.5 0 1 1 11.99 8.5 Z',
    coreOpacity: 1,
    arc: '0% 0%',
    spin: false,
    color: 'var(--accent)'
  },
  working: {
    d: 'M12 5 L13.8 10.2 L19 12 L13.8 13.8 L12 19 L10.2 13.8 L5 12 L10.2 10.2 Z',
    coreOpacity: 1,
    arc: '0% 42%',
    spin: true,
    color: 'var(--accent)'
  },
  'quick-ocr': {
    d: 'M7 7 H17 V17 H7 Z',
    coreOpacity: 1,
    arc: '10% 85%',
    spin: false,
    color: 'var(--accent)'
  },
  approval: {
    d: 'M12 5.5 L18.5 12 L12 18.5 L5.5 12 Z',
    coreOpacity: 1,
    arc: '0% 75%',
    spin: true,
    color: 'var(--accent)'
  },
  pulse: {
    d: 'M12 7 A5 5 0 1 1 11.99 7 Z',
    coreOpacity: 0.16,
    stroke: 'M7.5 12.4 L10.6 15.5 L16.8 9',
    strokeWidth: 2.1,
    strokeDur: 0.25,
    arc: '0% 100%',
    spin: false,
    color: 'var(--success)'
  },
  question: {
    d: 'M6.8 7.5 H17.2 A1.5 1.5 0 0 1 18.7 9 V14 A1.5 1.5 0 0 1 17.2 15.5 H11.5 L8.6 18.2 L8.9 15.5 H6.8 A1.5 1.5 0 0 1 5.3 14 V9 A1.5 1.5 0 0 1 6.8 7.5 Z',
    coreOpacity: 0.16,
    stroke: 'M6.8 7.5 H17.2 A1.5 1.5 0 0 1 18.7 9 V14 A1.5 1.5 0 0 1 17.2 15.5 H11.5 L8.6 18.2 L8.9 15.5 H6.8 A1.5 1.5 0 0 1 5.3 14 V9 A1.5 1.5 0 0 1 6.8 7.5 Z',
    strokeWidth: 1.65,
    strokeDur: 0.28,
    arc: '0% 72%',
    spin: true,
    color: 'var(--accent)'
  },
  success: {
    d: 'M12 7 A5 5 0 1 1 11.99 7 Z',
    coreOpacity: 0.16,
    stroke: 'M7.5 12.4 L10.6 15.5 L16.8 9',
    strokeWidth: 2.1,
    strokeDur: 0.25,
    arc: '0% 100%',
    spin: false,
    color: 'var(--success)'
  },
  error: {
    d: 'M12 7 A5 5 0 1 1 11.99 7 Z',
    coreOpacity: 0.16,
    stroke: 'M13.4 6.5 L8.8 12.1 H12.6 L10.6 17.5',
    strokeWidth: 2,
    strokeDur: 0.24,
    arc: '0% 100%',
    spin: false,
    color: 'var(--danger)'
  }
}

function resolveKey(): string {
  if (props.kind === 'feedback') return props.error ? 'error' : 'success'
  if (
    props.kind === 'working' ||
    props.kind === 'quick-ocr' ||
    props.kind === 'approval' ||
    props.kind === 'pulse' ||
    props.kind === 'question'
  ) {
    return props.kind
  }
  return 'idle'
}

function killQuestionDotTweens(): void {
  qDot1Tween?.kill()
  qDot1Tween = null
  qDot2Tween?.kill()
  qDot2Tween = null
  const dots = [qDot1El.value, qDot2El.value].filter((el): el is SVGCircleElement => Boolean(el))
  if (dots.length) {
    gsap.killTweensOf(dots)
    gsap.set(dots, { opacity: 0.92, clearProps: 'transform' })
  }
}

function syncQuestionDots(isQuestion: boolean): void {
  isQuestionState.value = isQuestion
  if (!isQuestion || props.reduced || !qDot1El.value || !qDot2El.value) {
    killQuestionDotTweens()
    return
  }
  if (!qDot1Tween) {
    qDot1Tween = gsap.fromTo(
      qDot1El.value,
      { opacity: 0.36, scale: 0.86, transformOrigin: '50% 50%' },
      { opacity: 1, scale: 1.08, duration: 0.65, repeat: -1, yoyo: true, ease: 'sine.inOut' }
    )
  }
  if (!qDot2Tween) {
    qDot2Tween = gsap.fromTo(
      qDot2El.value,
      { opacity: 1, scale: 1.08, transformOrigin: '50% 50%' },
      { opacity: 0.36, scale: 0.86, duration: 0.65, repeat: -1, yoyo: true, ease: 'sine.inOut' }
    )
  }
}

function syncStrokeDrawOn(cfg: GlyphShapeSpec, shouldAnimate: boolean, stateChanged: boolean): void {
  const strokeEl = strokePathEl.value
  if (!strokeEl) return
  if (!cfg.stroke) {
    gsap.killTweensOf(strokeEl)
    activeStrokeD.value = ''
    gsap.set(strokeEl, { opacity: 0, strokeDasharray: 'none', strokeDashoffset: 0 })
    return
  }

  activeStrokeD.value = cfg.stroke
  activeStrokeWidth.value = cfg.strokeWidth ?? 2
  // 同步写入 DOM 属性，确保同一帧 getTotalLength() 获取新路径真实周长
  strokeEl.setAttribute('d', cfg.stroke)

  if (!shouldAnimate) {
    gsap.killTweensOf(strokeEl)
    gsap.set(strokeEl, { opacity: 1, strokeDasharray: 'none', strokeDashoffset: 0 })
    return
  }

  if (!stateChanged) return

  gsap.killTweensOf(strokeEl)
  let totalLen = 36
  try {
    const measured = strokeEl.getTotalLength()
    if (Number.isFinite(measured) && measured > 0) totalLen = measured
  } catch {
    totalLen = 36
  }
  gsap.fromTo(
    strokeEl,
    { strokeDasharray: totalLen, strokeDashoffset: totalLen, opacity: 1 },
    {
      strokeDashoffset: 0,
      duration: cfg.strokeDur ?? 0.26,
      ease: 'power2.out',
      onComplete: () => {
        if (strokePathEl.value) {
          gsap.set(strokePathEl.value, { strokeDasharray: 'none', strokeDashoffset: 0 })
        }
      }
    }
  )
}

function syncVisual(instant = false): void {
  const core = corePathEl.value
  const arc = arcPathEl.value
  if (!core || !arc) return
  const key = resolveKey()
  const cfg = SHAPES[key] ?? SHAPES.idle
  const stateSignature = `${key}:${props.error ? 1 : 0}`
  const stateChanged = stateSignature !== lastStateSignature
  lastStateSignature = stateSignature
  const shouldAnimate = !instant && !props.reduced

  activeColor.value = key === 'pulse' && props.error ? 'var(--danger)' : cfg.color

  const hasDeterminateProgress =
    props.kind === 'working' && typeof props.progress === 'number' && Number.isFinite(props.progress)
  const targetArc = hasDeterminateProgress
    ? `0% ${Math.max(8, Math.min(100, Math.round((props.progress as number) * 100)))}%`
    : cfg.arc

  if (stateChanged || !shouldAnimate) {
    gsap.killTweensOf(core)
    if (!shouldAnimate) {
      gsap.set(core, {
        morphSVG: cfg.d,
        opacity: cfg.coreOpacity ?? 1,
        scale: 1,
        transformOrigin: '50% 50%',
        clearProps: 'transform'
      })
    } else {
      // 内核从 0.86 柔顺缩放形变，过渡完成后清理 transform 保持矢量锐利
      gsap.fromTo(
        core,
        { scale: 0.86, transformOrigin: '50% 50%' },
        {
          morphSVG: cfg.d,
          opacity: cfg.coreOpacity ?? 1,
          scale: 1,
          duration: 0.3,
          ease: 'power2.out',
          clearProps: 'transform'
        }
      )
    }
  }

  syncStrokeDrawOn(cfg, shouldAnimate, stateChanged)
  syncQuestionDots(key === 'question')

  gsap.to(arc, {
    drawSVG: targetArc,
    duration: !shouldAnimate ? 0.001 : hasDeterminateProgress ? 0.45 : 0.42,
    ease: 'power3.out'
  })

  const shouldSpin = cfg.spin && !hasDeterminateProgress && !props.reduced
  if (shouldSpin) {
    if (!spinTween) {
      spinTween = gsap.to(arc, {
        rotation: 360,
        transformOrigin: '50% 50%',
        duration: 1.25,
        repeat: -1,
        ease: 'none'
      })
    }
  } else {
    spinTween?.kill()
    spinTween = null
    gsap.set(arc, { rotation: 0, clearProps: 'transform' })
  }
}

watch(() => [props.kind, props.error, props.progress, props.reduced], () => syncVisual(false))

onMounted(() => syncVisual(true))
onBeforeUnmount(() => {
  spinTween?.kill()
  spinTween = null
  killQuestionDotTweens()
  if (corePathEl.value) gsap.killTweensOf(corePathEl.value)
  if (strokePathEl.value) gsap.killTweensOf(strokePathEl.value)
  if (arcPathEl.value) gsap.killTweensOf(arcPathEl.value)
})
</script>

<template>
  <svg
    class="capsule-morph-glyph"
    :style="{ color: activeColor }"
    viewBox="0 0 24 24"
    width="15"
    height="15"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-opacity="0.18" stroke-width="1.6" />
    <path
      ref="arcPathEl"
      d="M12 2.5 A9.5 9.5 0 1 1 11.99 2.5"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
    />
    <path
      ref="corePathEl"
      d="M12 8.5 A3.5 3.5 0 1 1 11.99 8.5 Z"
      fill="currentColor"
    />
    <path
      ref="strokePathEl"
      class="glyph-stroke"
      :d="activeStrokeD || undefined"
      fill="none"
      stroke="currentColor"
      :stroke-width="activeStrokeWidth"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <g v-show="isQuestionState" class="glyph-question-dots">
      <circle ref="qDot1El" cx="10" cy="11.5" r="1.15" fill="currentColor" />
      <circle ref="qDot2El" cx="14" cy="11.5" r="1.15" fill="currentColor" />
    </g>
  </svg>
</template>

<style scoped>
.capsule-morph-glyph {
  flex: none;
  display: block;
  transition: color var(--dur) var(--ease);
}
.glyph-stroke {
  opacity: 0;
}
</style>
