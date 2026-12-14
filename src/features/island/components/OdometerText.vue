<script setup lang="ts">
/**
 * OdometerText — 机械滚轮翻字组件（Apple 弹簧驱动，按需 rAF、静止后 0% CPU）。
 *
 * 设计要点：
 * - 每位数字 `0-9` 拥有独立竖向滚动槽（`height: 1.2em; overflow: hidden`），绝不半截裁切；
 * - 等宽数字（`tabular-nums`）确保音量 `00%`–`100%`、Orca 秒表 `01:42`、额度百分比翻滚零水平抖动；
 * - 支持随时中断并继承当前速度；减弱动效模式（`reduced`）直接静态渲染目标值，零 rAF 开销。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { createAppleSpring, setAppleSpringTarget, stepAppleSpring, type AppleSpring } from '@/lib/appleSpring'

const props = withDefaults(
  defineProps<{
    value: string
    reduced?: boolean
    duration?: number
    bounce?: number
  }>(),
  {
    reduced: false,
    duration: 0.36,
    bounce: 0.14
  }
)

interface CharToken {
  index: number
  isDigit: boolean
  char: string
  digit: number
}

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'] as const

const tokens = computed<CharToken[]>(() => {
  const chars = Array.from(props.value ?? '')
  return chars.map((char, index) => {
    const isDigit = char >= '0' && char <= '9'
    return {
      index,
      isDigit,
      char,
      digit: isDigit ? Number(char) : 0
    }
  })
})

const springs = ref<AppleSpring[]>([])
const renderedOffsets = ref<number[]>([])

let rafId = 0
let lastTs = 0

function stopRaf(): void {
  if (rafId && typeof window !== 'undefined') {
    window.cancelAnimationFrame(rafId)
  }
  rafId = 0
  lastTs = 0
}

function syncSpringsToTokens(snap = false): void {
  const list = tokens.value
  const prev = springs.value
  const next: AppleSpring[] = []
  const offsets: number[] = []
  let anyMoving = false

  for (let i = 0; i < list.length; i++) {
    const token = list[i]
    if (!token.isDigit) {
      const dummy = createAppleSpring(0, props.duration, props.bounce)
      next.push(dummy)
      offsets.push(0)
      continue
    }
    const existing = prev[i]
    if (existing && !snap && !props.reduced) {
      setAppleSpringTarget(existing, token.digit, false)
      next.push(existing)
      offsets.push(existing.x)
      if (Math.abs(existing.x - existing.target) > 0.005 || Math.abs(existing.v) > 0.005) {
        anyMoving = true
      }
    } else {
      const fresh = createAppleSpring(token.digit, props.duration, props.bounce)
      next.push(fresh)
      offsets.push(fresh.x)
    }
  }

  springs.value = next
  renderedOffsets.value = offsets

  if (anyMoving && !props.reduced && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    startRaf()
  } else {
    stopRaf()
  }
}

function tick(now: number): void {
  rafId = 0
  if (props.reduced) {
    syncSpringsToTokens(true)
    return
  }
  const dt = lastTs > 0 ? Math.min(0.036, Math.max(0.001, (now - lastTs) / 1000)) : 1 / 60
  lastTs = now

  const list = springs.value
  const nextOffsets = new Array<number>(list.length)
  let stillMoving = false

  for (let i = 0; i < list.length; i++) {
    const s = list[i]
    const moving = stepAppleSpring(s, dt, { positionEpsilon: 0.004, velocityEpsilon: 0.008 })
    nextOffsets[i] = s.x
    if (moving) stillMoving = true
  }

  renderedOffsets.value = nextOffsets
  if (stillMoving) {
    rafId = window.requestAnimationFrame(tick)
  } else {
    lastTs = 0
  }
}

function startRaf(): void {
  if (rafId || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return
  lastTs = performance.now()
  rafId = window.requestAnimationFrame(tick)
}

watch(() => props.value, () => syncSpringsToTokens(false), { immediate: true, flush: 'sync' })
watch(() => props.reduced, (isReduced) => {
  if (isReduced) syncSpringsToTokens(true)
})

onMounted(() => {
  syncSpringsToTokens(true)
})

onBeforeUnmount(() => {
  stopRaf()
})
</script>

<template>
  <span class="odo" :aria-label="value">
    <template v-for="(token, idx) in tokens" :key="`${idx}-${token.isDigit ? 'd' : token.char}`">
      <span v-if="token.isDigit" class="odo-slot" aria-hidden="true">
        <span
          class="odo-reel"
          :style="{ transform: `translate3d(0, ${-((renderedOffsets[idx] ?? token.digit) * 1.2).toFixed(4)}em, 0)` }"
        >
          <span v-for="d in DIGITS" :key="d" class="odo-digit">{{ d }}</span>
        </span>
      </span>
      <span v-else class="odo-static" aria-hidden="true">{{ token.char }}</span>
    </template>
  </span>
</template>

<style scoped>
.odo {
  display: inline-flex;
  align-items: center;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}

.odo-slot {
  display: inline-block;
  height: 1.2em;
  overflow: hidden;
  vertical-align: bottom;
}

.odo-reel {
  display: flex;
  flex-direction: column;
  align-items: center;
  will-change: transform;
}

.odo-digit {
  display: block;
  height: 1.2em;
  line-height: 1.2em;
}

.odo-static {
  display: inline-block;
  line-height: 1.2em;
}
</style>
