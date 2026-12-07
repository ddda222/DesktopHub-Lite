<script lang="ts">
import { getGlassEngine, TEMPO_CSS } from '@/lib/liquidGlass/vendor/engine'

export type GlassMaterial = 'clear' | 'tinted'
export type GlassDroplet = 'none' | 'apart' | 'merged'

const STYLE_ID = 'liquid-glass-exact-styles'

const GLASS_EXACT_CSS = `
${TEMPO_CSS}
[data-glass-layer-host]{position:relative;isolation:isolate;-webkit-tap-highlight-color:transparent}
[data-glass-layer-host][data-glass-layer-ready]{background:transparent!important;border-color:transparent!important;box-shadow:none!important;-webkit-backdrop-filter:none!important;backdrop-filter:none!important}
[data-glass-layer-ready] [data-glass-fallback]{visibility:hidden}
@keyframes glass-in{from{opacity:0;filter:blur(3px);transform:translateY(4px)}}
[data-glass-in]{animation:glass-in var(--glass-swap-time,.38s) var(--glass-swap-ease,cubic-bezier(.2,.8,.2,1)) both}
@keyframes glass-letter{from{opacity:0;filter:blur(10px) brightness(0)}}
[data-glass-letter]{animation:glass-letter var(--glass-letter-time,.25s) var(--glass-letter-ease,ease-out) both;animation-delay:calc(var(--glass-c,0) * .01s)}
@keyframes glass-draw{from{stroke-dashoffset:25}}
[data-glass-draw]{stroke-dasharray:25;animation:glass-draw .42s cubic-bezier(.65,0,.35,1) .12s both}
@keyframes glass-spin{to{transform:rotate(1turn)}}
[data-glass-spin]{animation:glass-spin .8s linear infinite}
@keyframes glass-fade{from{opacity:0}}
@keyframes glass-breathe{50%{opacity:.35}}
@media (prefers-reduced-motion:reduce){[data-glass-draw]{animation:none}[data-glass-in],[data-glass-letter]{animation:glass-fade .15s ease-out both}[data-glass-spin]{animation:glass-breathe 1.6s ease-in-out infinite}}
`

/** 仅向文档注入一次液态玻璃图层与文字动画关键帧样式。 */
export function ensureGlassTestStyles(): void {
  if (typeof document === 'undefined') return
  if (document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = GLASS_EXACT_CSS
  document.head.appendChild(style)
}

const followedRoots = new WeakSet<Element>()

/**
 * 1:1 复刻官网 `followGlass(root)`：当按钮组 `reveal` 展字改变宽度时，
 * 逐帧通过 `engine.drive` 检测宿主几何并派发 `glass-measure` 使玻璃外框严丝合缝跟随伸缩。
 */
export function followGlass(root: Element): void {
  const engine = getGlassEngine()
  if (!engine || followedRoots.has(root)) return
  followedRoots.add(root)
  const placed = new Map<Element, string>()
  let still = 0
  engine.drive((dt) => {
    let moved = false
    const hosts = root.querySelectorAll('[data-glass-layer-host]')
    const list = root.matches('[data-glass-layer-host]') ? [root, ...hosts] : [...hosts]
    for (const el of list) {
      const box = el.getBoundingClientRect()
      const at = `${box.left.toFixed(2)}|${box.top.toFixed(2)}|${box.width.toFixed(2)}|${box.height.toFixed(2)}`
      if (at === placed.get(el)) continue
      placed.set(el, at)
      el.dispatchEvent(new Event('glass-measure'))
      moved = true
    }
    still = moved ? 0 : still + dt
    if (still < 0.25 && root.isConnected) return true
    followedRoots.delete(root)
    return false
  })
}
</script>

<script setup lang="ts">
/**
 * GlassLayerExact — 官网 `glass-layer.tsx` 的 1:1 Vue 3 忠实翻译版。
 *
 * 完整还原上游全部物理与光学能力：
 * - 悬停双轴异相果冻晃动（SPRINGS.hoverX / hoverY）与按压鼓胀（PRESS_SCALE = 1.08）
 * - 橡胶绳拖拽牵引（PULL：画布自动反向抵消宿主 CSS scale，由 WebGL2 真实拉伸圆角）
 * - 独立玻璃小水滴分离与 SDF 融汇（droplet = 'apart' | 'merged'、bridge / dip / nod）
 * - 成功脉冲轻胀（pulse / pulseHold / --glass-bend）与内光（LIGHT / GLOW）
 * - 实时消费统一 `opticsConfig` 全部 8 项光学参数，单帧重绘、停手 0% GPU 休眠。
 */
import { nextTick, onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'
import { drawAround, drawDom } from '@/lib/liquidGlass/vendor/dom-snapshot'
import {
  DESIGN_HEIGHT,
  PULL,
  SPRINGS,
  clamp,
  cohesionSoftness,
  lerp,
  mixRgb,
  rgbCss,
  smooth,
  stepSpring,
  surfaceColorOf,
  type GlassView,
  type Rgb,
  type Spring,
} from '@/lib/liquidGlass/vendor/engine'
import { acquireGlassTestLab, releaseGlassTestLab } from '@/lib/liquidGlass/lifecycle'
import { glassOptics, resolveGlassOptics, type GlassOpticsConfig } from '@/lib/liquidGlass/opticsConfig'

const props = withDefaults(
  defineProps<{
    material?: GlassMaterial
    droplet?: GlassDroplet
    /** 清透材质基础遮色（默认 0.16，突出真实液态玻璃折射与高光，同时保证字面可读）。 */
    tint?: number
    blur?: number
    swell?: boolean
    pull?: boolean
    pulse?: number
    pulseHold?: number
    disabled?: boolean
    shadowScale?: number
    optics?: Partial<GlassOpticsConfig>
  }>(),
  {
    material: 'clear',
    droplet: 'none',
    tint: 0.16,
    blur: 0,
    swell: true,
    pull: true,
    pulse: 0,
    pulseHold: 0.16,
    disabled: false,
    shadowScale: 1,
  },
)

// 1:1 官网 glass-layer.tsx 物理常数
const PRESS_SCALE = 1.08
const HOVER_SCALE = 1.04
const HOVER_GROW = 0.08
const MAX_GROW_PX = 6
const DROPLET_GAP = 0.25
const PULSE = 0.16
const NOD_AT = 0.15
const PULSE_KICK = { x: 24, y: 20 }
const PULSE_BEND = { amount: 0.5, in: 30, out: 5, even: 4, back: 12 }

const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')

let pokeRef: ((fullRefresh?: boolean) => void) | null = null
let nodRef: (() => void) | null = null
let pulseRef: (() => void) | null = null
let cleanup: (() => void) | null = null

function setup() {
  teardown()
  ensureGlassTestStyles()
  const canvas = canvasRef.value
  const host = canvas?.parentElement
  const ctx = canvas?.getContext('2d')
  if (!canvas || !host || !ctx || props.disabled) return

  acquireGlassTestLab()
  const engine = getGlassEngine()
  if (!engine) {
    releaseGlassTestLab()
    return
  }

  const clear = props.material === 'clear'
  let w = 0
  let h = 0
  let hasDroplet = false
  let corner: number | null = null
  let corners: [number, number, number, number] | null = null
  let surface: Rgb = [1, 1, 1]
  let color: [Rgb, Rgb] = [
    [1, 1, 1],
    [1, 1, 1],
  ]
  let border: [Rgb, Rgb] | null = null
  let colorT = 1
  let unpaintable = false
  let sampled = false
  let pressed = false
  let hovered = false
  let ready = false
  let lastMirror = resolveGlassOptics(props.optics).mirror

  const page = {
    canvas: document.createElement('canvas'),
    ctx: null as CanvasRenderingContext2D | null,
    key: '',
    at: 0,
    stale: true,
    fill: '',
    read: '',
  }

  const press: Spring = { x: 0, v: 0 }
  const growX: Spring = { x: 0, v: 0 }
  const growY: Spring = { x: 0, v: 0 }
  const scale: Spring = { x: 1, v: 0 }
  const drop: Spring = { x: props.droplet === 'apart' ? 1 : 0, v: 0 }

  let closing = props.droplet === 'apart' ? 0 : 1
  let settle = 0
  let nod = 0
  let nodDue = false
  let bend = 0
  let bendFrom = 0
  let bent = ''
  let unstretched = ''
  let unstretchedAt = ''
  let deferredRefreshTimer = 0

  const playNod = () => {
    nodDue = false
    if (hovered) {
      growX.v += PULSE_KICK.x
      growY.v += PULSE_KICK.y
    } else {
      nod = PULSE
    }
  }

  const setBend = (next: string) => {
    if (bent === next) return
    bent = next
    if (next) host.style.setProperty('--glass-bend', next)
    else host.style.removeProperty('--glass-bend')
  }

  const maxScale = () => 1 + (2 * MAX_GROW_PX) / Math.max(w, 1)

  const view: GlassView = {
    canvas,
    ctx,
    dirty: true,
    visible: true,
    button: props.swell,
    pull: props.pull && props.swell,
    grow: 1,
    step: (dt, still) => {
      if (still) {
        press.x = growX.x = growY.x = press.v = growX.v = growY.v = 0
        drop.x = hasDroplet && props.droplet === 'apart' ? 1 : 0
        drop.v = 0
        closing = drop.x ? 0 : 1
        bendFrom = hovered ? 1 : 0
        settle = nod = bend = 0
        nodDue = false
        setBend('')
        scale.x = 1
        view.grow = 1
        if (colorT !== 1) view.dirty = true
        colorT = 1
        return false
      }
      const greeting = settle > 0
      settle = Math.max(0, settle - dt)
      const nodding = nod > 0
      nod = Math.max(0, nod - dt)
      const hov = hovered || greeting || nodding ? 1 : 0
      const down = pressed || (props.swell && view.held === true) || greeting
      const targetScale = down ? Math.min(PRESS_SCALE, maxScale()) : hov ? Math.min(HOVER_SCALE, maxScale()) : 1
      const a = stepSpring(press, down ? 1 : 0, SPRINGS.press, dt)
      const b = stepSpring(growX, hov, SPRINGS.hoverX, dt)
      const c = stepSpring(growY, hov, SPRINGS.hoverY, dt)
      const d = stepSpring(scale, targetScale, SPRINGS.press, dt)
      const apart = props.droplet === 'apart' && view.visible && !pressed
      const e = hasDroplet
        ? stepSpring(drop, apart ? 1 : 0, apart ? SPRINGS.dropletOut : SPRINGS.dropletIn, dt)
        : false
      closing = clamp(closing + (apart ? -1 : 1) * dt * 12)
      if (nodDue && (apart || drop.x < NOD_AT)) playNod()
      bend = clamp(bend + ((greeting ? 1 : 0) - bend) * Math.min(1, dt * (greeting ? PULSE_BEND.in : PULSE_BEND.out)))
      if (!greeting && bend < 0.004) bend = 0
      bendFrom = clamp(bendFrom + (hov - bendFrom) * Math.min(1, dt * (hov > bendFrom ? PULSE_BEND.even : PULSE_BEND.back)))
      const by = bend * PULSE_BEND.amount * 2 * HOVER_GROW
      setBend(
        bend
          ? `${(1 + (by * (growX.x - bendFrom) * h) / Math.max(w, 1)).toFixed(4)} ${(1 + by * (growY.x - bendFrom)).toFixed(4)}`
          : '',
      )
      view.grow = scale.x
      const fading = 1 - colorT > 0.004
      colorT = fading ? colorT + (1 - colorT) * Math.min(1, dt * 14) : 1
      return a || b || c || d || e || greeting || nodding || nodDue || bend > 0 || fading
    },
    lens: (refresh) => {
      if (refresh) {
        w = host.offsetWidth
        h = host.offsetHeight
        const style = getComputedStyle(host)
        const pxOf = (rounding: string) =>
          rounding.endsWith('%') ? (Math.min(w, h) * parseFloat(rounding)) / 100 : parseFloat(rounding) || 0
        const px = pxOf(style.borderTopLeftRadius)
        corner = px >= Math.min(w, h) / 2 - 0.5 ? null : px
        const four: [number, number, number, number] = [
          px,
          pxOf(style.borderTopRightRadius),
          pxOf(style.borderBottomRightRadius),
          pxOf(style.borderBottomLeftRadius),
        ]
        corners = corner !== null && four.some((r) => Math.abs(r - px) > 0.01) ? four : null
        const had = hasDroplet
        hasDroplet =
          props.droplet !== 'none' && [...host.children].some((child) => child.hasAttribute('data-glass-drop'))
        if (hasDroplet !== had) engine.wake()
        const s = engine.resolveColor(surfaceColorOf(host.parentElement))
        surface = [s[0], s[1], s[2]]
        if (clear) {
          const luminance = 0.2126 * surface[0] + 0.7152 * surface[1] + 0.0722 * surface[2]
          const tc: Rgb = luminance > 0.5 ? [1, 1, 1] : [0, 0, 0]
          const tone = luminance > 0.5 ? 'light' : 'dark'
          if (host.dataset.glassTone !== tone) host.dataset.glassTone = tone
          color = [tc, tc]
          border = null
          colorT = 1
          sampled = true
          page.stale = true
        } else {
          const hadReady = 'glassLayerReady' in host.dataset
          const transition = host.style.transition
          host.style.transition = 'none'
          if (hadReady) delete host.dataset.glassLayerReady
          const st = getComputedStyle(host)
          const fill = engine.resolveColor(st.backgroundColor)
          const bw = st.borderTopStyle === 'solid' ? parseFloat(st.borderTopWidth) || 0 : 0
          const bc = engine.resolveColor(st.borderTopColor)
          if (hadReady) {
            host.dataset.glassLayerReady = ''
            void getComputedStyle(host).backgroundColor
          }
          host.style.transition = transition
          const next = mixRgb(surface, [fill[0], fill[1], fill[2]], fill[3])
          const nextBorder: Rgb | null = bw > 0 && bc[3] > 0.02 ? mixRgb(next, [bc[0], bc[1], bc[2]], bc[3]) : null
          unpaintable = fill[3] < 0.02 && !nextBorder
          const now = sampled ? mixRgb(color[0], color[1], colorT) : next
          const nowBorder = sampled && border ? mixRgb(border[0], border[1], colorT) : (nextBorder ?? next)
          const changed = sampled && (now.some((v, i) => Math.abs(v - next[i]) > 0.004) || !!border !== !!nextBorder)
          color = [now, next]
          border = nextBorder ? [nowBorder, nextBorder] : null
          colorT = changed ? 0 : 1
          sampled = true
          if (changed) engine.wake()
        }
      }
      if (w < 2 || h < 2) return null
      if (unpaintable) {
        if (ready) {
          ready = false
          delete host.dataset.glassLayerReady
        }
        return null
      }

      const cfg = resolveGlassOptics(props.optics)
      const p = clamp(press.x, -0.12, 1.15)
      const s = Math.max(0.5, scale.x)
      const k = lerp(1, Math.min(PRESS_SCALE, maxScale()), p) / s
      const grow = (h * HOVER_GROW) / s
      const t = hasDroplet ? clamp(drop.x, 0, 1.06) : 0
      const pullDist = h * (1 + DROPLET_GAP) * t
      const hy = (h / 2) * k + grow * growY.x
      const dropX = (w / 2 - h / 2) * k + grow * lerp(growX.x - growY.x, growX.x * 0.5, smooth(0, 0.15, t))
      const reach = Math.max((w / 2) * k + grow * growX.x, t > 0.001 ? dropX + hy : 0)
      const px = view.pulled?.sx ?? 1
      const py = view.pulled?.sy ?? 1
      const most = px === 1 && py === 1 ? 0 : Math.max(w, h) <= PULL.smallUntil ? PULL.smallStretchMax : PULL.stretchMax
      const melt = props.swell ? Math.ceil(cohesionSoftness(h) / 4) + 3 : 0
      const padX = Math.max(8, Math.ceil(reach * (1 + most) - w / 2 + 2), melt)
      const padTop = Math.max(10, Math.ceil(hy * (1 + most) - h / 2 + 2), melt)
      const padBottom = Math.max(padTop, Math.round(h * 0.9 + 6))
      const origin = `${padX + w / 2}px ${padTop + h / 2}px`
      const undo = px === 1 && py === 1 ? '' : `${(1 / px).toFixed(6)} ${(1 / py).toFixed(6)}`
      if (undo !== unstretched || (undo && origin !== unstretchedAt)) {
        canvas.style.transformOrigin = unstretchedAt = origin
        canvas.style.scale = unstretched = undo
      }

      const rect = host.getBoundingClientRect()
      const pc = clamp(press.x)
      const unit = h / DESIGN_HEIGHT
      const bevelScale = clamp(cfg.bevel / 54, 0.25, 1.6)
      const bevel = lerp(DESIGN_HEIGHT * 0.42, 62, pc) * bevelScale
      const radius = corner === null ? 999 : corner * (hy / (h / 2))
      const each = corners ? (corners.map((r) => r * (hy / (h / 2))) as [number, number, number, number]) : undefined
      const bridge = h * 0.34 * py * smooth(0, 0.15, t) * (1 - smooth(0.8, 1, t))
      const dip = Math.hypot(hy * py, (pullDist * k * px) / 2) - hy * py
      const baseFrost = clamp(cfg.frost, 0, 0.6)
      const effectiveBlur = baseFrost > 0.001 ? baseFrost * 5.2 : props.blur

      return {
        left: -padX - host.clientLeft,
        top: -padTop - host.clientTop,
        width: w + 2 * padX,
        height: h + padTop + padBottom,
        unit,
        cx: padX + w / 2,
        cy: padTop + h / 2,
        hx: ((w / 2 - pullDist / 2) * k + grow * growX.x) * px,
        hy: hy * py,
        radius,
        corners: each,
        bodyX: (-pullDist / 2) * k * px,
        droplet:
          t > 0.001
            ? {
                x: dropX * px,
                r: hy * py,
                k: lerp(bridge, Math.min(bridge, 4 * dip), closing),
              }
            : undefined,
        bevel: corner === null ? bevel : Math.min(bevel, (radius / unit) * 1.2),
        band: corner === null || hasDroplet ? undefined : bevel * 0.35,
        shadow: 0.12 * lerp(0.55, 1, pc),
        shadowSoftness: 34 * lerp(0.6, 1, pc) * props.shadowScale,
        shadowOffset: 22 * lerp(0.5, 1, pc) * props.shadowScale,
        strength: 1,
        tune: {
          mirror: cfg.mirror,
          rim: cfg.specular,
          fresnel: cfg.specular,
          reflection: cfg.specular,
          caustic: cfg.caustic,
          frostEdge: baseFrost > 0.001 ? 1.65 : 1,
        },
        color: mixRgb(color[0], color[1], colorT),
        border: border ? mixRgb(border[0], border[1], colorT) : undefined,
        surface,
        edgeClear: 0.2,
        cursorLight: true,
        pointerLight: true,
        reflection: !clear
          ? undefined
          : {
              height: h,
              paint: (around, reachPx) => {
                const r = host.getBoundingClientRect()
                const box = {
                  left: r.left + (r.width - w) / 2 - padX,
                  top: r.top + (r.height - h) / 2 - padTop,
                  width: w + 2 * padX,
                  height: h + padTop + padBottom,
                }
                drawAround(around, document.body, box, reachPx, {
                  skip: (el) => el === host || el.hasAttribute('data-glass-skip'),
                  onStale: () => {
                    page.stale = true
                    view.dirty = true
                    engine.wake()
                  },
                })
              },
            },
        refraction: clear
          ? {
              paint: (back) => {
                const fill = rgbCss(surface)
                const recoloured = fill !== page.fill
                page.fill = fill
                const r = host.getBoundingClientRect()
                const lx = r.left + (r.width - w) / 2
                const ly = r.top + (r.height - h) / 2
                const targetCanvas = back.canvas
                const key = `${targetCanvas.width}:${targetCanvas.height}:${Math.round(lx * 2)}:${Math.round(ly * 2)}`
                const moved = key !== page.key
                const again = page.stale || moved || recoloured
                if (!again && page.read === key) return false
                if (!page.ctx) page.ctx = page.canvas.getContext('2d')
                if (page.ctx && again) {
                  page.stale = false
                  page.key = key
                  page.at = performance.now()
                  if (page.canvas.width !== targetCanvas.width || page.canvas.height !== targetCanvas.height) {
                    page.canvas.width = targetCanvas.width
                    page.canvas.height = targetCanvas.height
                  }
                  const at = back.getTransform()
                  const pc2 = page.ctx
                  pc2.setTransform(1, 0, 0, 1, 0, 0)
                  pc2.clearRect(0, 0, page.canvas.width, page.canvas.height)
                  pc2.setTransform(at.a, at.b, at.c, at.d, at.e, at.f)
                  pc2.translate(padX, padTop)
                  pc2.fillStyle = fill
                  pc2.fillRect(-padX, -padTop, w + 2 * padX, h + padTop + padBottom)
                  const region = { left: lx - padX, top: ly - padTop, right: lx + w + padX, bottom: ly + h + padBottom }
                  drawDom(pc2, document.body, {
                    origin: { left: lx, top: ly },
                    region,
                    skip: (el) => el === host || el.hasAttribute('data-glass-skip') || !!view.near?.includes(el),
                    onStale: () => {
                      page.stale = true
                      view.dirty = true
                      engine.wake()
                    },
                  })
                }
                back.save()
                back.setTransform(1, 0, 0, 1, 0, 0)
                back.drawImage(page.canvas, 0, 0)
                back.restore()
                page.read = key
                return true
              },
              refract: lerp(44, 37, pc) * (cfg.refract / 28),
              magnify: cfg.magnify,
              dispersion: cfg.dispersion,
              blurCenter: 0.25,
              blurEdge: 2.0 + baseFrost * 2.2,
              frost: clamp(props.tint + baseFrost * 0.25, 0, 0.85),
              blur: effectiveBlur,
              blurMix: baseFrost > 0.001 ? clamp(baseFrost * 1.55, 0, 0.85) : 1,
            }
          : undefined,
        screenX: rect.left + rect.width / 2,
        screenY: rect.top + rect.height / 2,
        scale: rect.width / Math.max(w * px, 1e-3),
      }
    },
    drawn: () => {
      if (ready) return
      ready = true
      host.dataset.glassLayerReady = ''
    },
    lost: () => {
      ready = false
      delete host.dataset.glassLayerReady
      view.grow = 1
    },
  }

  const isDisabled = () => host.matches(":disabled, [aria-disabled='true']")
  const markDirty = (full = true) => {
    if (full) {
      page.stale = true
      view.dirty = true
    } else {
      const nextMirror = resolveGlassOptics(props.optics).mirror
      if (lastMirror <= 0.001 && nextMirror > 0.001) view.dirty = true
      lastMirror = nextMirror
      view.repaint = true
    }
    engine.wake()
  }

  pokeRef = markDirty

  nodRef = () => {
    if (!props.swell || host.matches(':disabled')) return
    if (hasDroplet && props.droplet === 'merged' && drop.x >= NOD_AT) nodDue = true
    else playNod()
    markDirty(true)
  }

  pulseRef = () => {
    if (!props.swell || host.matches(':disabled')) return
    if (hovered) {
      growX.v += PULSE_KICK.x
      growY.v += PULSE_KICK.y
    }
    settle = Math.max(0, props.pulseHold ?? PULSE)
    engine.light(view)
    markDirty(true)
  }

  const onDown = () => {
    if (!props.swell || isDisabled()) return
    pressed = true
    engine.wake()
  }
  const onUp = () => {
    pressed = false
    engine.wake()
  }
  const onEnter = (e: PointerEvent) => {
    if (!props.swell || e.pointerType !== 'mouse' || isDisabled()) return
    hovered = true
    markDirty(false)
  }
  const onLeave = () => {
    pressed = false
    hovered = false
    markDirty(false)
  }

  host.addEventListener('pointerdown', onDown)
  host.addEventListener('pointerup', onUp)
  host.addEventListener('pointercancel', onUp)
  host.addEventListener('pointerenter', onEnter)
  host.addEventListener('pointerleave', onLeave)

  const onMeasure = () => markDirty(true)
  host.addEventListener('glass-measure', onMeasure)

  const io = new IntersectionObserver(([entry]) => {
    view.visible = entry.isIntersecting
    if (view.visible) markDirty(true)
  })
  io.observe(host)

  const ro = new ResizeObserver(() => markDirty(true))
  ro.observe(host)

  const onThemeOrStageChange = () => {
    markDirty(true)
    clearTimeout(deferredRefreshTimer)
    deferredRefreshTimer = window.setTimeout(() => markDirty(true), 220)
  }
  const mo = new MutationObserver(onThemeOrStageChange)
  mo.observe(host, {
    childList: true,
    attributes: true,
    attributeFilter: ['class', 'disabled', 'aria-disabled', 'data-state'],
  })
  mo.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'class', 'style'],
  })
  const stageEl = host.closest('.lg-stage') ?? host.parentElement
  if (stageEl && stageEl !== document.documentElement && stageEl !== host) {
    mo.observe(stageEl, {
      attributes: true,
      attributeFilter: ['class', 'style'],
    })
  }

  const onResize = () => markDirty(true)
  window.addEventListener('resize', onResize, { passive: true })

  engine.add(view)
  markDirty(true)

  cleanup = () => {
    engine.remove(view)
    clearTimeout(deferredRefreshTimer)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    io.disconnect()
    ro.disconnect()
    mo.disconnect()
    window.removeEventListener('resize', onResize)
    host.removeEventListener('glass-measure', onMeasure)
    host.removeEventListener('pointerdown', onDown)
    host.removeEventListener('pointerup', onUp)
    host.removeEventListener('pointercancel', onUp)
    host.removeEventListener('pointerenter', onEnter)
    host.removeEventListener('pointerleave', onLeave)
    delete host.dataset.glassLayerReady
    delete host.dataset.glassTone
    host.style.removeProperty('--glass-bend')
    canvas.style.scale = ''
    pokeRef = null
    nodRef = null
    pulseRef = null
    releaseGlassTestLab()
  }
}

function teardown() {
  if (cleanup) {
    cleanup()
    cleanup = null
  }
}

watch(
  () => [props.material, props.disabled, props.swell, props.pull],
  () => {
    void nextTick(setup)
  },
)

watch(
  () => props.droplet,
  (next, prev) => {
    if (prev && prev !== 'none' && next !== 'none' && prev !== next) {
      nodRef?.()
    } else {
      pokeRef?.(true)
    }
  },
)

watch(
  () => props.pulse,
  (next, prev) => {
    if (next !== prev && next > 0) {
      pulseRef?.()
    }
  },
)

watch(
  [() => props.tint, () => props.blur, () => props.optics, () => ({ ...glassOptics })],
  () => {
    pokeRef?.(false)
  },
  { deep: true },
)

onMounted(() => {
  void nextTick(setup)
})

onBeforeUnmount(teardown)
</script>

<template>
  <canvas
    ref="canvas"
    aria-hidden="true"
    class="glass-layer-exact-canvas"
  />
</template>

<style scoped>
.glass-layer-exact-canvas {
  position: absolute;
  z-index: -1;
  max-width: none;
  pointer-events: none;
  width: 0;
  height: 0;
}
</style>
