<script setup lang="ts">
/**
 * LiquidGlassActionButton — 流晶主题主角机关 #4（Merge 液滴归巢主按钮）
 *
 * 接入 `engine.ts` 单液滴 SDF 融汇（droplet melt）：
 * - 待机态（idle）：右侧图标作为独立小水滴浮出（主体左收 + 液滴右浮）；
 * - 执行态（pending）：点击后小水滴经由粘滞桥平滑融汇吸入主体，图标切换为旋转加载圈；
 * - 完成态（success）：保持归巢态并触发轻胀脉冲，流畅绘出对勾；
 * - 灵动岛内部默认禁用 `pull` 拖拽与 `halo` 外溢光晕，防止贴边被 Win32 HRGN 一刀切平。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import {
  SPRINGS,
  clamp,
  getGlassEngine,
  lerp,
  mixRgb,
  smooth,
  stepSpring,
  surfaceColorOf,
  type GlassEngine,
  type GlassView,
  type Rgb,
  type Spring,
} from '@/lib/liquidGlass/vendor/engine'
import { isGlassReducedMotion } from '@/lib/liquidGlass/lifecycle'
import { glassOptics, resolveGlassOptics } from '@/lib/liquidGlass/opticsConfig'
import { useCrystalThemeActive, useGlassReducedMotion } from '@/lib/liquidGlass/useGlassHost'

export type LiquidActionStatus = 'idle' | 'pending' | 'success'

const props = withDefaults(
  defineProps<{
    /** 受控状态：idle / pending / success。 */
    status?: LiquidActionStatus
    /** 待机态文案。 */
    label?: string
    /** 执行中文案（默认沿用 label）。 */
    pendingLabel?: string
    /** 成功态文案（默认沿用 label）。 */
    successLabel?: string
    /** 是否禁用。 */
    disabled?: boolean
    /** 紧凑高度（28px），适用于灵动岛工具栏与行内提交。 */
    compact?: boolean
    /** 是否位于灵动岛内：默认开启以禁用 pull 拖拽与外溢 halo 光晕，避免 HRGN 裁边。 */
    insideIsland?: boolean
    /** 原生按钮类型。 */
    type?: 'button' | 'submit' | 'reset'
    /** 无障碍标题。 */
    ariaLabel?: string
  }>(),
  {
    status: 'idle',
    label: '保存',
    disabled: false,
    compact: false,
    insideIsland: true,
    type: 'button',
  },
)

const emit = defineEmits<{
  click: [event: MouseEvent]
}>()

const hostRef = useTemplateRef<HTMLButtonElement>('host')
const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')
const isCrystal = useCrystalThemeActive()
const reducedMotion = useGlassReducedMotion()
const webglReady = shallowRef(false)
const enabled = computed(() => isCrystal.value && !props.disabled)

const displayLabel = computed(() => {
  if (props.status === 'pending') return props.pendingLabel ?? props.label
  if (props.status === 'success') return props.successLabel ?? props.label
  return props.label
})

const merged = computed(() => props.status !== 'idle')
const dropCapPx = computed(() => (props.compact ? 26 : 30))
const apartSpacerPx = computed(() => (props.compact ? 14 : 18))

// 上游 GlassLayer 液滴融汇物理常数
const DESIGN_HEIGHT = 120
const DROPLET_GAP = 0.24
const HOVER_GROW = 0.04
const HOVER_SCALE = 1.022
const PRESS_SCALE = 1.045
const MAX_GROW_PX = 3
const PULSE_KICK = { x: 18, y: 12 }

let teardown: (() => void) | null = null
let wakeView: (() => void) | null = null
let kickPulse: (() => void) | null = null

function mountDropletGlass() {
  unmountDropletGlass()
  if (!enabled.value) return
  const host = hostRef.value
  const canvas = canvasRef.value
  const ctx = canvas?.getContext('2d')
  const engine: GlassEngine | null = getGlassEngine()
  if (!host || !canvas || !ctx || !engine) {
    webglReady.value = false
    return
  }

  let w = 0
  let h = 0
  let hovered = false
  let pressed = false
  let wasExpanded = false
  let closing = merged.value ? 1 : 0
  let settle = 0
  let surface: Rgb = [0.95, 0.96, 0.98]
  let color: Rgb = [0.2, 0.57, 1]
  let border: Rgb = [1, 1, 1]

  const press: Spring = { x: 0, v: 0 }
  const growX: Spring = { x: 0, v: 0 }
  const growY: Spring = { x: 0, v: 0 }
  const scale: Spring = { x: 1, v: 0 }
  const drop: Spring = { x: merged.value ? 0 : 1, v: 0 }

  const maxScale = () => 1 + (2 * MAX_GROW_PX) / Math.max(w, 1)

  const readColors = () => {
    w = host.offsetWidth
    h = host.offsetHeight
    const s = engine.resolveColor(surfaceColorOf(host.parentElement))
    surface = [s[0], s[1], s[2]]
    const accentCss = getComputedStyle(host).getPropertyValue('--crystal-action-tint').trim() || '#3291ff'
    const a = engine.resolveColor(accentCss)
    color = mixRgb(surface, [a[0], a[1], a[2]], props.status === 'success' ? 0.92 : 0.9)
    const rim = engine.resolveColor(props.status === 'success' ? '#a7f3d0' : '#ffffff')
    border = [rim[0], rim[1], rim[2]]
  }

  const view: GlassView = {
    canvas,
    ctx,
    dirty: true,
    visible: true,
    button: !props.insideIsland,
    pull: false,
    grow: 1,
    step: (dt, still) => {
      const apart = props.status === 'idle' && !pressed
      if (still || reducedMotion.value) {
        press.x = growX.x = growY.x = press.v = growX.v = growY.v = 0
        drop.x = apart ? 1 : 0
        drop.v = 0
        closing = apart ? 0 : 1
        settle = 0
        scale.x = 1
        view.grow = 1
        if (wasExpanded) {
          wasExpanded = false
          view.dirty = true
        }
        return false
      }
      const pulsing = settle > 0
      settle = Math.max(0, settle - dt)
      const hov = hovered || pulsing ? 1 : 0
      const down = pressed || pulsing
      const targetScale = down ? Math.min(PRESS_SCALE, maxScale()) : hov ? Math.min(HOVER_SCALE, maxScale()) : 1
      const a = stepSpring(press, down ? 1 : 0, SPRINGS.press, dt)
      const b = stepSpring(growX, hov, SPRINGS.hoverX, dt)
      const c = stepSpring(growY, hov, SPRINGS.hoverY, dt)
      const d = stepSpring(scale, targetScale, SPRINGS.press, dt)
      const e = stepSpring(drop, apart ? 1 : 0, apart ? SPRINGS.dropletOut : SPRINGS.dropletIn, dt)
      closing = clamp(closing + (apart ? -1 : 1) * dt * 12)
      view.grow = scale.x
      const moving = a || b || c || d || e || pulsing
      const nowExpanded = hovered || pressed || settle > 0 || Math.abs(press.x) > 0.01 || Math.abs(growX.x) > 0.01 || Math.abs(scale.x - 1) > 0.002
      if (nowExpanded !== wasExpanded) {
        wasExpanded = nowExpanded
        view.dirty = true
      }
      return moving
    },
    lens: (refresh) => {
      if (refresh || w < 2 || h < 2) readColors()
      if (w < 2 || h < 2) return null
      const p = clamp(press.x, -0.1, 1.12)
      const pc = clamp(press.x)
      const s = Math.max(0.6, scale.x)
      const k = lerp(1, Math.min(PRESS_SCALE, maxScale()), p) / s
      const grow = (h * HOVER_GROW) / s
      const t = clamp(drop.x, 0, 1.06)
      const pullDist = h * (1 + DROPLET_GAP) * t
      const hy = (h / 2) * k + grow * growY.x
      const dropX = (w / 2 - h / 2) * k + grow * lerp(growX.x - growY.x, growX.x * 0.5, smooth(0, 0.15, t))
      // 静止态收紧水平画布余量（1px），悬停/按压/弹性脉冲时自动扩至完整边距，避免静息按钮撑大父容器 scrollWidth
      const activeMotion = hovered || pressed || settle > 0 || Math.abs(press.x) > 0.01 || Math.abs(growX.x) > 0.01 || Math.abs(scale.x - 1) > 0.002
      const padX = activeMotion ? (props.insideIsland ? 6 : 10) : 1
      const padTop = props.insideIsland ? 6 : 10
      const padBottom = props.insideIsland ? 10 : Math.round(h * 0.6 + 6)
      const cfg = resolveGlassOptics()
      const rect = host.getBoundingClientRect()
      const unit = h / DESIGN_HEIGHT
      const bevel = lerp(DESIGN_HEIGHT * 0.42, 62, pc) * clamp(cfg.bevel / 54, 0.25, 1.6)
      // 液滴分离/融汇时的粘滞 SDF 桥软度
      const bridge = h * 0.34 * smooth(0, 0.15, t) * (1 - smooth(0.8, 1, t))
      const dip = Math.hypot(hy, (pullDist * k) / 2) - hy
      return {
        left: -padX,
        top: -padTop,
        width: w + 2 * padX,
        height: h + padTop + padBottom,
        unit,
        cx: padX + w / 2,
        cy: padTop + h / 2,
        hx: (w / 2 - pullDist / 2) * k + grow * growX.x,
        hy,
        radius: 999,
        bodyX: (-pullDist / 2) * k,
        droplet:
          t > 0.001
            ? {
                x: dropX,
                r: hy,
                k: lerp(bridge, Math.min(bridge, 4 * dip), closing),
              }
            : undefined,
        bevel,
        shadow: props.insideIsland ? 0.08 : 0.12 * lerp(0.55, 1, pc),
        shadowSoftness: props.insideIsland ? 18 : 30 * lerp(0.6, 1, pc),
        shadowOffset: props.insideIsland ? 10 : 18 * lerp(0.5, 1, pc),
        strength: 1,
        tune: {
          mirror: cfg.mirror,
          rim: cfg.specular,
          fresnel: cfg.specular,
          reflection: cfg.specular,
          caustic: cfg.caustic,
        },
        color,
        border,
        borderAlpha: 0.42,
        surface,
        edgeClear: 0.2,
        cursorLight: true,
        pointerLight: !props.insideIsland,
        screenX: rect.left + w / 2,
        screenY: rect.top + h / 2,
      }
    },
    drawn: () => {
      if (!webglReady.value) webglReady.value = true
    },
    lost: () => {
      webglReady.value = false
    },
  }

  const onEnter = () => {
    hovered = true
    engine.wake()
  }
  const onLeave = () => {
    hovered = false
    pressed = false
    engine.wake()
  }
  const onDown = (e: PointerEvent) => {
    if (props.disabled || e.button !== 0) return
    pressed = true
    engine.wake()
  }
  const onUp = () => {
    pressed = false
    engine.wake()
  }

  host.addEventListener('pointerenter', onEnter)
  host.addEventListener('pointerleave', onLeave)
  host.addEventListener('pointerdown', onDown)
  window.addEventListener('pointerup', onUp, { passive: true })
  window.addEventListener('pointercancel', onUp, { passive: true })

  const io = new IntersectionObserver(([entry]) => {
    view.visible = entry.isIntersecting
    if (view.visible) {
      view.dirty = true
      engine.wake()
    }
  })
  io.observe(host)

  const ro = new ResizeObserver(() => {
    view.dirty = true
    engine.wake()
  })
  ro.observe(host)

  engine.add(view)

  wakeView = () => {
    view.dirty = true
    engine.wake()
  }
  kickPulse = () => {
    if (isGlassReducedMotion()) return
    settle = 0.55
    growX.v += PULSE_KICK.x
    growY.v += PULSE_KICK.y
    view.dirty = true
    engine.wake()
  }

  teardown = () => {
    engine.remove(view)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    io.disconnect()
    ro.disconnect()
    host.removeEventListener('pointerenter', onEnter)
    host.removeEventListener('pointerleave', onLeave)
    host.removeEventListener('pointerdown', onDown)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    wakeView = null
    kickPulse = null
    webglReady.value = false
  }
}

function unmountDropletGlass() {
  if (teardown) {
    teardown()
    teardown = null
  }
}

watch(
  () => props.status,
  (next, prev) => {
    if (next === 'success' && prev !== 'success') kickPulse?.()
    else wakeView?.()
  },
)

watch(enabled, (on) => {
  if (on) void nextTick(mountDropletGlass)
  else unmountDropletGlass()
})

watch(
  [() => props.compact, () => props.insideIsland, () => ({ ...glassOptics })],
  () => {
    wakeView?.()
  },
  { deep: true },
)

onMounted(() => {
  if (enabled.value) void nextTick(mountDropletGlass)
})

onBeforeUnmount(unmountDropletGlass)

function onClick(e: MouseEvent) {
  if (props.disabled || props.status === 'pending') return
  emit('click', e)
}
</script>

<template>
  <button
    ref="host"
    :type="type"
    class="liquid-action-btn"
    :class="[
      `is-${status}`,
      {
        'is-compact': compact,
        'is-glass-ready': webglReady && enabled,
      },
    ]"
    :style="{ paddingRight: `${dropCapPx + 2}px` }"
    :disabled="disabled || status === 'pending'"
    :aria-busy="status === 'pending' || undefined"
    :aria-label="ariaLabel ?? displayLabel"
    @click="onClick"
  >
    <canvas
      v-if="enabled"
      ref="canvas"
      class="liquid-action-canvas"
      aria-hidden="true"
    />
    <span class="liquid-action-label">
      <slot>{{ displayLabel }}</slot>
    </span>
    <span
      class="liquid-action-spacer"
      :style="{ width: merged ? '0px' : `${apartSpacerPx}px` }"
      aria-hidden="true"
    />
    <span
      v-if="!merged && !webglReady"
      class="liquid-action-divider"
      :style="{ right: `${dropCapPx}px` }"
      aria-hidden="true"
    />
    <span
      class="liquid-action-drop"
      :style="{
        width: `${dropCapPx}px`,
        height: `${dropCapPx}px`,
        transform: merged ? 'translateX(-2px)' : 'translateX(0)',
      }"
      aria-hidden="true"
    >
      <svg
        v-if="status === 'pending'"
        class="liquid-action-svg is-spin"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.4"
        stroke-linecap="round"
      >
        <path d="M21 12a9 9 0 1 1-6.22-8.56" />
      </svg>
      <svg
        v-else-if="status === 'success'"
        class="liquid-action-svg is-check"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M4.5 12.75l6 6 9-13.5" />
      </svg>
      <slot v-else name="icon">
        <svg
          class="liquid-action-svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.1"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M5 12h13" />
          <path d="m12 6 6 6-6 6" />
        </svg>
      </slot>
    </span>
  </button>
</template>

<style scoped>
.liquid-action-btn {
  --crystal-action-tint: #155bc4;
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  height: 32px;
  padding: 0 34px 0 14px;
  border-radius: 999px;
  border: 1px solid rgba(29, 78, 216, 0.24);
  background: linear-gradient(180deg, #2778eb 0%, #165ecc 100%);
  color: #ffffff;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  outline: none;
  transition: background 180ms ease, border-color 180ms ease, opacity 140ms ease;
}

.liquid-action-btn.is-compact {
  height: 28px;
  padding-left: 12px;
  font-size: 11.5px;
}

.liquid-action-btn.is-success {
  --crystal-action-tint: #047857;
  border-color: rgba(5, 150, 105, 0.25);
  background: linear-gradient(180deg, #10b981 0%, #047857 100%);
}

.liquid-action-btn.is-glass-ready {
  background: transparent;
  border-color: transparent;
  box-shadow: none;
}

.liquid-action-btn:disabled {
  opacity: 1;
  background: rgba(15, 23, 42, 0.08);
  border-color: rgba(15, 23, 42, 0.14);
  color: #4b576d;
  cursor: not-allowed;
}

.liquid-action-btn:focus-visible {
  outline: 2px solid var(--accent, #7dd3fc);
  outline-offset: 2px;
}

.liquid-action-canvas {
  position: absolute;
  z-index: 0;
  max-width: none;
  pointer-events: none;
  width: 0;
  height: 0;
}

.liquid-action-label {
  position: relative;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.liquid-action-spacer {
  position: relative;
  z-index: 1;
  flex: none;
  transition: width 240ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.liquid-action-divider {
  position: absolute;
  top: 6px;
  bottom: 6px;
  width: 1px;
  background: rgba(224, 242, 254, 0.26);
  pointer-events: none;
  z-index: 2;
}

.liquid-action-drop {
  position: absolute;
  top: 50%;
  right: 0;
  margin-top: 0;
  transform-origin: center;
  translate: 0 -50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  z-index: 2;
  pointer-events: none;
  transition: transform 240ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.liquid-action-svg {
  width: 14px;
  height: 14px;
  flex: none;
}

.liquid-action-svg.is-spin {
  animation: liquid-action-spin 0.85s linear infinite;
}

.liquid-action-svg.is-check path {
  stroke-dasharray: 26;
  stroke-dashoffset: 0;
  animation: liquid-action-check 0.34s cubic-bezier(0.2, 0.8, 0.2, 1);
}

@keyframes liquid-action-spin {
  to {
    transform: rotate(360deg);
  }
}

@keyframes liquid-action-check {
  from {
    stroke-dashoffset: 26;
  }
  to {
    stroke-dashoffset: 0;
  }
}
</style>
