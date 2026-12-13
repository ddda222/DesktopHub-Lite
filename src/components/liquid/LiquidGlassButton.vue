<script setup lang="ts">
/**
 * LiquidGlassButton — 流晶主题正式业务版清透液态玻璃按钮。
 *
 * 严格遵循桌面端与 HRGN 防回归红线：
 * - 仅在流晶主题（crystal）激活且未开启减少动画时接入共享 WebGL2 `engine.ts`，退出即刻销毁释放；
 * - 默认 `pull = false`、`halo = 0`，画布紧凑包裹按钮，严防贴边越界裁切；
 * - 沿用洁净薄透水晶光学参数（极轻内影 `inner: 0.14` + 纯白细边），杜绝脏灰发暗或套娃边框；
 * - 支持悬停双轴轻胀、按压果冻回弹与指针追光，并实时订阅全局 `glassOptics`。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'
import { drawDom } from '@/lib/liquidGlass/vendor/dom-snapshot'
import {
  DESIGN_HEIGHT,
  SPRINGS,
  clamp,
  getGlassEngine,
  lerp,
  stepSpring,
  surfaceColorOf,
  type GlassView,
  type Rgb,
  type Spring,
} from '@/lib/liquidGlass/vendor/engine'
import { glassOptics, resolveGlassOptics, type GlassOpticsConfig } from '@/lib/liquidGlass/opticsConfig'
import { useCrystalThemeActive, useGlassReducedMotion } from '@/lib/liquidGlass/useGlassHost'

const props = withDefaults(
  defineProps<{
    tone?: 'clear' | 'accent' | 'danger'
    size?: 'sm' | 'md'
    type?: 'button' | 'submit' | 'reset'
    disabled?: boolean
    active?: boolean
    optics?: Partial<GlassOpticsConfig>
  }>(),
  {
    tone: 'clear',
    size: 'sm',
    type: 'button',
    disabled: false,
    active: false,
  },
)

const emit = defineEmits<{
  click: [event: MouseEvent]
}>()

const btnRef = useTemplateRef<HTMLButtonElement>('btn')
const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')
const isCrystal = useCrystalThemeActive()
const reducedMotion = useGlassReducedMotion()
const enabled = computed(() => isCrystal.value && !reducedMotion.value && !props.disabled)

let teardown: (() => void) | null = null
let repaintOpticsFn: (() => void) | null = null

function mountGlass() {
  unmountGlass()
  if (!enabled.value) return
  const host = btnRef.value
  const canvas = canvasRef.value
  const ctx = canvas?.getContext('2d')
  const engine = getGlassEngine()
  if (!host || !canvas || !ctx || !engine) return

  let hovered = false
  let pressed = false
  let layersDirty = true
  let lastW = 0
  let lastH = 0
  const hxSpring: Spring = { x: 0, v: 0 }
  const hySpring: Spring = { x: 0, v: 0 }
  const pSpring: Spring = { x: 0, v: 0 }
  let surface: Rgb = [0.96, 0.97, 0.99]

  const refreshSurface = () => {
    const s = engine.resolveColor(surfaceColorOf(host.parentElement))
    surface = [s[0], s[1], s[2]]
    layersDirty = true
    view.dirty = true
    view.repaint = true
    engine.wake()
  }

  const view: GlassView = {
    canvas,
    ctx,
    dirty: true,
    visible: true,
    step: (dt, still) => {
      if (still) {
        hxSpring.x = hySpring.x = pSpring.x = 0
        hxSpring.v = hySpring.v = pSpring.v = 0
        return false
      }
      const a = stepSpring(hxSpring, hovered ? 1 : 0, SPRINGS.hoverX, dt)
      const b = stepSpring(hySpring, hovered ? 1 : 0, SPRINGS.hoverY, dt)
      const c = stepSpring(pSpring, pressed ? 1 : 0, SPRINGS.press, dt)
      return a || b || c
    },
    lens: (refresh) => {
      if (refresh) layersDirty = true
      const rect = host.getBoundingClientRect()
      if (rect.width < 6 || rect.height < 6) return null
      const opt = resolveGlassOptics(props.optics)
      const pad = 4
      const unit = Math.max(8, rect.height) / DESIGN_HEIGHT
      const sx = 1 + 0.028 * clamp(hxSpring.x, -0.2, 1.3) + 0.032 * clamp(pSpring.x, -0.1, 1.2)
      const sy = 1 + 0.028 * clamp(hySpring.x, -0.2, 1.3) + 0.032 * clamp(pSpring.x, -0.1, 1.2)
      const pc = clamp(pSpring.x)
      const baseBevel = clamp(opt.bevel, 8, 80)
      const radius = Math.min(parseFloat(getComputedStyle(host).borderTopLeftRadius) || 999, rect.height / 2)
      const tintColor: Rgb =
        props.tone === 'accent'
          ? [0.2, 0.57, 1]
          : props.tone === 'danger'
            ? [0.88, 0.11, 0.28]
            : [1, 1, 1]

      return {
        left: -pad,
        top: -pad,
        width: rect.width + pad * 2,
        height: rect.height + pad * 2,
        unit,
        cx: pad + rect.width / 2,
        cy: pad + rect.height / 2,
        hx: (rect.width / 2) * sx,
        hy: (rect.height / 2) * sy,
        radius: radius >= rect.height / 2 - 1 ? 999 : radius,
        bodyX: 0,
        bevel: lerp(baseBevel * 0.52, baseBevel * 0.85, pc) * 0.65,
        shadow: 0.038 * lerp(0.6, 1, pc),
        shadowSoftness: 14 * 0.65,
        shadowOffset: 4 * 0.65,
        strength: lerp(0.76, 0.96, pc),
        color: tintColor,
        surface,
        edgeClear: props.tone === 'clear' ? 0 : 0.14,
        border: [1, 1, 1],
        borderAlpha: props.tone === 'clear' ? lerp(0.76, 0.94, pc) : 0.45,
        borderWidth: 0.9,
        refraction: {
          paint: (back) => {
            if (!layersDirty && lastW === canvas.width && lastH === canvas.height) return false
            layersDirty = false
            lastW = canvas.width
            lastH = canvas.height
            const paintBox = {
              left: rect.left - pad,
              top: rect.top - pad,
              width: rect.width + pad * 2,
              height: rect.height + pad * 2,
            }
            drawDom(back, document.body, {
              origin: paintBox,
              region: {
                left: paintBox.left,
                top: paintBox.top,
                right: paintBox.left + paintBox.width,
                bottom: paintBox.top + paintBox.height,
              },
              skip: (el) => el === host || host.contains(el) || el.hasAttribute('data-glass-skip'),
              onStale: () => {
                layersDirty = true
                view.dirty = true
                engine.wake()
              },
            })
          },
          refract: clamp(opt.refract, 0, 48) * lerp(0.45, 0.95, pc) * 0.55,
          magnify: clamp(opt.magnify, 0, 0.24) * 0.55,
          dispersion: clamp(opt.dispersion, 0, 0.35) * 0.6,
          blurCenter: 0.08,
          blurEdge: 1.05 + clamp(opt.frost, 0, 0.5) * 1.4,
          blur: opt.frost > 0.001 ? opt.frost * 3.2 : 0,
          blurMix: opt.frost > 0.001 ? clamp(opt.frost, 0, 0.55) : 0,
          frost: props.tone === 'clear' ? clamp(opt.frost, 0, 0.5) * 0.12 : 0.72,
        },
        tune: {
          mirror: clamp(opt.mirror, 0, 2) * 0.24,
          rim: clamp(opt.specular, 0, 2) * 0.85,
          fresnel: clamp(opt.specular, 0, 2) * 0.68,
          inner: lerp(0.14, 0.28, pc),
          reflection: clamp(opt.specular, 0, 2) * 0.72,
          caustic: clamp(opt.caustic, 0, 2) * 0.45,
          frostEdge: 0.85,
        },
        cursorLight: true,
        pointerLight: true,
        screenX: rect.left + rect.width / 2,
        screenY: rect.top + rect.height / 2,
      }
    },
    drawn: () => {
      if (!('glassBtnReady' in host.dataset)) host.dataset.glassBtnReady = ''
    },
    lost: () => {
      delete host.dataset.glassBtnReady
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
    if (e.button !== 0 || props.disabled) return
    pressed = true
    engine.light(view, { brief: true })
    engine.wake()
  }
  const onUp = () => {
    if (!pressed) return
    pressed = false
    engine.wake()
  }

  host.addEventListener('pointerenter', onEnter)
  host.addEventListener('pointerleave', onLeave)
  host.addEventListener('pointerdown', onDown)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)

  const io = new IntersectionObserver(([entry]) => {
    const becameVisible = !view.visible && Boolean(entry?.isIntersecting)
    view.visible = Boolean(entry?.isIntersecting)
    if (becameVisible) refreshSurface()
  })
  io.observe(host)

  const ro = new ResizeObserver(() => refreshSurface())
  ro.observe(host)

  repaintOpticsFn = () => {
    view.dirty = true
    view.repaint = true
    engine.wake()
  }

  engine.add(view)
  refreshSurface()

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
    delete host.dataset.glassBtnReady
    repaintOpticsFn = null
  }
}

function unmountGlass() {
  if (teardown) {
    teardown()
    teardown = null
  }
}

watch(enabled, () => {
  void nextTick(mountGlass)
})

watch(
  [() => props.tone, () => props.active, () => props.optics, () => ({ ...glassOptics })],
  () => {
    repaintOpticsFn?.()
  },
  { deep: true },
)

onMounted(() => {
  void nextTick(mountGlass)
})

onBeforeUnmount(unmountGlass)
</script>

<template>
  <button
    ref="btn"
    :type="type"
    class="lg-biz-btn"
    :class="[`is-${tone}`, `is-${size}`, { 'is-active': active }]"
    :disabled="disabled"
    @click="emit('click', $event)"
  >
    <canvas v-if="enabled" ref="canvas" class="lg-biz-btn-canvas" aria-hidden="true" />
    <span class="lg-biz-btn-content"><slot /></span>
  </button>
</template>

<style scoped>
.lg-biz-btn {
  position: relative;
  isolation: isolate;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: 9999px;
  font-family: inherit;
  font-weight: 560;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  border: 1px solid rgba(15, 23, 42, 0.09);
  background: rgba(255, 255, 255, 0.64);
  color: #141923;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 1px 3px rgba(15, 23, 42, 0.04);
  transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
}

.lg-biz-btn.is-sm {
  height: 28px;
  padding: 0 12px;
  font-size: 12px;
}

.lg-biz-btn.is-md {
  height: 32px;
  padding: 0 14px;
  font-size: 12.5px;
}

.lg-biz-btn.is-accent {
  background: linear-gradient(180deg, #2778eb 0%, #165ecc 100%);
  border-color: rgba(29, 78, 216, 0.28);
  color: #ffffff;
}

.lg-biz-btn.is-danger {
  background: rgba(225, 29, 72, 0.1);
  border-color: rgba(225, 29, 72, 0.26);
  color: #be123c;
}

.lg-biz-btn.is-active {
  color: #1d4ed8;
}

.lg-biz-btn:disabled {
  opacity: 1;
  background: rgba(15, 23, 42, 0.08);
  border-color: rgba(15, 23, 42, 0.14);
  color: #4b576d;
  cursor: not-allowed;
}

.lg-biz-btn[data-glass-btn-ready] {
  background: transparent !important;
  border-color: transparent !important;
  box-shadow: none !important;
}

.lg-biz-btn-canvas {
  position: absolute;
  pointer-events: none;
  z-index: 0;
}

.lg-biz-btn-content {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
</style>
