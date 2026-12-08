<script setup lang="ts">
/**
 * LiquidGlassButtonGroup — 流晶主题正式业务版「共享单透镜按钮组」。
 *
 * 整组子按钮共享一块清透 WebGL2 液态玻璃底板：
 * - 仅在流晶主题（crystal）激活且未开启减少动画时挂载 WebGL2 视图，退出即刻销毁释放；
 * - 严格默认 `pull = false`、`halo = 0`、紧凑外扩（pad = 3px），严守灵动岛 75% 缩放与 Win32 HRGN 防裁切红线；
 * - 悬停或按压组内任意按钮时整块玻璃微胀并激发内光，非流晶主题零渲染、完全透传原布局。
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
import { desktopBackdropToneRevision, isHostInDarkBackdrop } from '@/lib/liquidGlass/desktopBackdrop'
import { glassOptics, resolveGlassOptics, type GlassOpticsConfig } from '@/lib/liquidGlass/opticsConfig'
import { useCrystalThemeActive, useGlassReducedMotion } from '@/lib/liquidGlass/useGlassHost'

const props = withDefaults(
  defineProps<{
    ariaLabel?: string
    compact?: boolean
    disabled?: boolean
    optics?: Partial<GlassOpticsConfig>
  }>(),
  {
    ariaLabel: undefined,
    compact: false,
    disabled: false,
  },
)

const rootRef = useTemplateRef<HTMLDivElement>('root')
const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')
const isCrystal = useCrystalThemeActive()
const reducedMotion = useGlassReducedMotion()
const enabled = computed(() => isCrystal.value && !reducedMotion.value && !props.disabled)

let teardown: (() => void) | null = null
let repaintOpticsFn: (() => void) | null = null
let refreshSurfaceFn: (() => void) | null = null

function mountGlass() {
  unmountGlass()
  if (!enabled.value) return
  const host = rootRef.value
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
  let darkBackdrop = false

  const refreshSurface = () => {
    darkBackdrop = isHostInDarkBackdrop(host)
    if (darkBackdrop) {
      surface = [0.16, 0.19, 0.24]
    } else {
      const s = engine.resolveColor(surfaceColorOf(host.parentElement))
      surface = [s[0], s[1], s[2]]
    }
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
      if (rect.width < 12 || rect.height < 12) return null
      const opt = resolveGlassOptics(props.optics)
      const pad = props.compact ? 2 : 3
      const unit = Math.max(8, rect.height) / DESIGN_HEIGHT
      const swellScale = props.compact ? 0.018 : 0.024
      const sx = 1 + swellScale * clamp(hxSpring.x, -0.2, 1.25) + 0.022 * clamp(pSpring.x, -0.1, 1.15)
      const sy = 1 + swellScale * clamp(hySpring.x, -0.2, 1.25) + 0.022 * clamp(pSpring.x, -0.1, 1.15)
      const pc = clamp(pSpring.x)
      const baseBevel = clamp(opt.bevel, 8, 80)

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
        radius: 999,
        bodyX: 0,
        bevel: lerp(baseBevel * 0.46, baseBevel * 0.78, pc) * 0.58,
        shadow: (props.compact ? 0.024 : 0.036) * lerp(0.6, 1, pc),
        shadowSoftness: (props.compact ? 10 : 14) * 0.65,
        shadowOffset: (props.compact ? 3 : 4) * 0.65,
        strength: lerp(0.72, 0.94, pc),
        color: darkBackdrop ? [0.22, 0.27, 0.36] : [1, 1, 1],
        surface,
        edgeClear: 0,
        border: [1, 1, 1],
        borderAlpha: darkBackdrop ? lerp(0.46, 0.72, pc) : lerp(0.72, 0.9, pc),
        borderWidth: 0.85,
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
            if (darkBackdrop) {
              back.fillStyle = 'rgba(24, 30, 42, 0.68)'
              back.fillRect(0, 0, paintBox.width, paintBox.height)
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
          refract: clamp(opt.refract, 0, 48) * lerp(0.42, 0.88, pc) * 0.52,
          magnify: clamp(opt.magnify, 0, 0.24) * 0.45,
          dispersion: clamp(opt.dispersion, 0, 0.35) * 0.55,
          blurCenter: 0.06,
          blurEdge: 0.95 + clamp(opt.frost, 0, 0.5) * 1.2,
          blur: opt.frost > 0.001 ? opt.frost * 2.8 : 0,
          blurMix: opt.frost > 0.001 ? clamp(opt.frost, 0, 0.5) : 0,
          frost: clamp(opt.frost, 0, 0.5) * 0.1,
        },
        tune: {
          mirror: clamp(opt.mirror, 0, 2) * 0.22,
          rim: clamp(opt.specular, 0, 2) * 0.8,
          fresnel: clamp(opt.specular, 0, 2) * 0.62,
          inner: lerp(0.12, 0.26, pc),
          reflection: clamp(opt.specular, 0, 2) * 0.68,
          caustic: clamp(opt.caustic, 0, 2) * 0.4,
          frostEdge: 0.8,
        },
        cursorLight: true,
        pointerLight: true,
        screenX: rect.left + rect.width / 2,
        screenY: rect.top + rect.height / 2,
      }
    },
    drawn: () => {
      if (!('glassGroupReady' in host.dataset)) host.dataset.glassGroupReady = ''
    },
    lost: () => {
      delete host.dataset.glassGroupReady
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
  refreshSurfaceFn = refreshSurface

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
    delete host.dataset.glassGroupReady
    repaintOpticsFn = null
    refreshSurfaceFn = null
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
  [() => props.compact, () => props.optics, () => ({ ...glassOptics })],
  () => {
    repaintOpticsFn?.()
  },
  { deep: true },
)

watch(desktopBackdropToneRevision, () => {
  void nextTick(() => {
    refreshSurfaceFn?.()
  })
})

onMounted(() => {
  void nextTick(mountGlass)
})

onBeforeUnmount(unmountGlass)
</script>

<template>
  <div
    ref="root"
    class="lg-biz-group"
    :class="{ 'is-crystal': isCrystal, 'is-compact': compact }"
    :role="ariaLabel ? 'group' : undefined"
    :aria-label="ariaLabel"
  >
    <canvas v-if="enabled" ref="canvas" class="lg-biz-group-canvas" aria-hidden="true" />
    <div class="lg-biz-group-items">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.lg-biz-group {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: none;
}

.lg-biz-group.is-crystal {
  isolation: isolate;
  padding: 2.5px;
  border-radius: 9999px;
  border: 1px solid rgba(15, 23, 42, 0.065);
  background: rgba(255, 255, 255, 0.46);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.88);
}

.lg-biz-group.is-crystal.is-compact {
  padding: 2px;
}

/* 遵循 R_内 = R_外 - padding 数学同心圆角法则：大胶囊内全部子按钮及激活态统一全圆胶囊 */
.lg-biz-group.is-crystal :deep(button),
.lg-biz-group.is-crystal :deep(a) {
  border-radius: 9999px;
}

.lg-biz-group.is-crystal[data-glass-group-ready] {
  background: transparent !important;
  border-color: transparent !important;
  box-shadow: none !important;
}

.lg-biz-group-canvas {
  position: absolute;
  pointer-events: none;
  z-index: 0;
}

.lg-biz-group-items {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
</style>
