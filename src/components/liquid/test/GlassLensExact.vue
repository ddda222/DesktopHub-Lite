<script lang="ts">
/** 可实时调节的 GlassTabs 光学参数配置（均为直观标量，可直接 JSON 导出锁定）。 */
export interface GlassOpticsConfig {
  /** 边缘折射强度（设计单位，原版静止 28；0 = 无边缘折弯） */
  refract: number
  /** 彩虹色散强度（0 = 彻底消除 RGB 彩虹锯齿点；原版 0.09） */
  dispersion: number
  /** 边缘环境反光倍率（tune.mirror：0 = 关闭镜像，1 = 官网默认） */
  mirror: number
  /** 边缘高光与亮线倍率（同步控制 rim / fresnel / reflection：0~2，默认 1） */
  specular: number
  /** 斜面厚度 Bevel（设计单位，原版静止 54） */
  bevel: number
  /** 中心放大率（refraction.magnify：0 = 不放大，原版静止 0.04） */
  magnify: number
  /** 轻微磨砂（0 = 纯清透；>0 柔化边缘文字锯齿并带轻微磨砂柔焦） */
  frost: number
  /** 底部焦散倍率（tune.caustic：0 = 关闭，1 = 官网默认） */
  caustic: number
}

/** 官网原版常驻清透透镜的默认光学参数。 */
export const DEFAULT_GLASS_OPTICS: Readonly<GlassOpticsConfig> = {
  refract: 28,
  dispersion: 0.09,
  mirror: 1,
  specular: 1,
  bevel: 54,
  magnify: 0.04,
  frost: 0,
  caustic: 1,
}
</script>

<script setup lang="ts">
/**
 * GlassLensExact — 官网 bilalgursen/liquid-glass `glass-lens.tsx` 的 Vue 3 精调版（常驻通透玻璃态）。
 *
 * 在完整保留原版物理与光学常数的前提下，将选中静止态升级为常驻清透液态玻璃折射透镜：
 * - OPTION_UNITS = 80, OPTICS = (80 * 1.35) / 120 = 0.9
 * - TRAVEL_W = 0.12 (+12%), TRAVEL_H = 0.35 (+35%), HOLD = 100ms
 * - WebGL2 可用时常驻清透玻璃态（frost = 0），永不回退不透明实白底；仅在 WebGL2 不可用时交回 CSS 兜底。
 * - 静止落位时自然贴合选中项并自动停帧（0% GPU 休眠），保持最后一帧清透玻璃画面不清空；
 *   按下 / 拖动 / 点击切换时触发原版弹簧膨胀折射与归位微光，收敛后平滑回落到静止清透玻璃态。
 * - 背景切换（浅底 / 深底 / 渐变彩底）、窗口 resize 或外部主题变化时自动重拍真实底层与周边环境并即时重绘。
 */
import { nextTick, onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'
import { drawAround, drawDom } from '@/lib/liquidGlass/vendor/dom-snapshot'
import {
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
import { acquireGlassTestLab, releaseGlassTestLab } from '@/lib/liquidGlass/lifecycle'

const props = withDefaults(
  defineProps<{
    /** 当前选中值（任意变化触发透镜滑行）；null 表示无选中项。 */
    value: string | number | null
    /** 显式禁用透镜（默认 false）。 */
    disabled?: boolean
    /** 可选实时光学覆盖参数（未传入的项回落至官网默认）。 */
    optics?: Partial<GlassOpticsConfig>
  }>(),
  {
    disabled: false,
  },
)

function resolveOptics(): GlassOpticsConfig {
  const o = props.optics
  return {
    refract: o?.refract ?? DEFAULT_GLASS_OPTICS.refract,
    dispersion: o?.dispersion ?? DEFAULT_GLASS_OPTICS.dispersion,
    mirror: o?.mirror ?? DEFAULT_GLASS_OPTICS.mirror,
    specular: o?.specular ?? DEFAULT_GLASS_OPTICS.specular,
    bevel: o?.bevel ?? DEFAULT_GLASS_OPTICS.bevel,
    magnify: o?.magnify ?? DEFAULT_GLASS_OPTICS.magnify,
    frost: o?.frost ?? DEFAULT_GLASS_OPTICS.frost,
    caustic: o?.caustic ?? DEFAULT_GLASS_OPTICS.caustic,
  }
}

/** 与官网 glass-lens.tsx 完全一致的光学与交互常数。 */
const OPTION_UNITS = 80
const OPTICS = (OPTION_UNITS * 1.35) / 120
const TRAVEL_W = 0.12
const TRAVEL_H = 0.35
const HOLD = 100

type Box = { x: number; y: number; w: number; h: number; r: number | null }

function cornerOf(el: Element, w: number, h: number): number {
  const v = getComputedStyle(el).borderTopLeftRadius
  return v.endsWith('%') ? (Math.min(w, h) * parseFloat(v)) / 100 : parseFloat(v) || 0
}

const svgCache = new WeakMap<Element, Map<string, HTMLImageElement>>()

function drawSvg(
  ctx: CanvasRenderingContext2D,
  el: SVGSVGElement,
  color: string,
  x: number,
  y: number,
  w: number,
  h: number,
  redraw: () => void,
) {
  let byColor = svgCache.get(el)
  if (!byColor) svgCache.set(el, (byColor = new Map()))
  let img = byColor.get(color)
  if (!img) {
    const clone = el.cloneNode(true) as SVGSVGElement
    clone.removeAttribute('class')
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    clone.setAttribute('width', String(w))
    clone.setAttribute('height', String(h))
    clone.style.color = color
    img = new Image()
    img.onload = redraw
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(clone))}`
    byColor.set(color, img)
  }
  if (img.complete && img.naturalWidth) ctx.drawImage(img, x, y, w, h)
}

const visibleColor = (c: string) =>
  !!c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c) && !/\/\s*0\)$/.test(c)

/**
 * 与官网 paintOptions 1:1 一致：将容器底层绘入 back，并将文字/图标按选中色绘入 front。
 */
function paintOptions(
  back: CanvasRenderingContext2D,
  front: CanvasRenderingContext2D,
  root: HTMLElement,
  selectedColor: string,
  through: (own: string) => string,
  redraw: () => void,
) {
  const o = root.getBoundingClientRect()
  let lang: string | undefined
  try {
    lang = Intl.getCanonicalLocales(document.documentElement.lang)[0]
  } catch {
    // 非法语言标签时使用系统默认规则
  }
  const walk = (el: Element) => {
    if (el instanceof HTMLCanvasElement || el.hasAttribute('data-glass-highlight')) return
    const st = getComputedStyle(el)
    if (st.display === 'none' || st.visibility === 'hidden') return
    const r = el.getBoundingClientRect()
    const x = r.left - o.left
    const y = r.top - o.top
    if (el instanceof SVGSVGElement) {
      if (r.width < 1 || r.height < 1) return
      drawSvg(back, el, through(st.color), x, y, r.width, r.height, redraw)
      drawSvg(front, el, selectedColor, x, y, r.width, r.height, redraw)
      return
    }
    if (st.display !== 'contents' && r.width > 1 && r.height > 1) {
      const radius = Math.min(parseFloat(st.borderTopLeftRadius) || 0, r.width / 2, r.height / 2)
      if (visibleColor(st.backgroundColor)) {
        back.beginPath()
        back.roundRect(x, y, r.width, r.height, radius)
        back.fillStyle = st.backgroundColor
        back.fill()
      }
      const bw = parseFloat(st.borderTopWidth) || 0
      if (bw > 0 && st.borderTopStyle !== 'none' && visibleColor(st.borderTopColor)) {
        back.beginPath()
        back.roundRect(x + bw / 2, y + bw / 2, r.width - bw, r.height - bw, Math.max(0, radius - bw / 2))
        back.lineWidth = bw
        back.strokeStyle = st.borderTopColor
        back.stroke()
      }
    }
    for (const n of el.childNodes) {
      if (n instanceof Element) {
        walk(n)
      } else if (n.nodeType === Node.TEXT_NODE && n.textContent?.trim()) {
        const range = document.createRange()
        range.selectNodeContents(n)
        const m = range.getBoundingClientRect()
        if (m.width < 1) continue
        const raw = n.textContent.trim()
        const text =
          st.textTransform === 'uppercase'
            ? raw.toLocaleUpperCase(lang)
            : st.textTransform === 'lowercase'
              ? raw.toLocaleLowerCase(lang)
              : raw
        for (const [ctx, color] of [
          [back, through(st.color)],
          [front, selectedColor],
        ] as const) {
          ctx.font = `${st.fontStyle} ${st.fontWeight} ${st.fontSize} ${st.fontFamily}`
          if ('letterSpacing' in ctx) {
            ctx.letterSpacing = st.letterSpacing === 'normal' ? '0px' : st.letterSpacing
          }
          ctx.textAlign = 'left'
          ctx.textBaseline = 'alphabetic'
          const mt = ctx.measureText(text)
          ctx.fillStyle = color
          ctx.fillText(
            text,
            m.left - o.left,
            m.top - o.top + (m.height - mt.fontBoundingBoxAscent - mt.fontBoundingBoxDescent) / 2 + mt.fontBoundingBoxAscent,
          )
        }
      }
    }
  }
  walk(root)
}

const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')
let syncRef: ((slide: boolean) => void) | null = null
let refreshRef: (() => void) | null = null
let repaintOpticsRef: (() => void) | null = null
let cleanup: (() => void) | null = null

function setup() {
  teardown()
  const canvas = canvasRef.value
  const root = canvas?.parentElement
  const ctx = canvas?.getContext('2d')
  if (!canvas || !root || !ctx || props.disabled) return

  acquireGlassTestLab()
  const engine = getGlassEngine()
  if (!engine) {
    releaseGlassTestLab()
    return
  }

  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  const isReduced = () => reduced.matches || document.documentElement.dataset.reducedMotion === '1'

  let target: Box | null = null
  /** 弹簧或手势是否处于活动状态（false 时 step 返回 false，实现静止 0% GPU 休眠但保留画布）。 */
  let animating = false
  let pressed = false
  let finger = -1
  let byKey = false
  let dragX: number | null = null
  let dragY: number | null = null
  let holdTimer = 0
  let settleColorTimer = 0
  let deferredRefreshTimer = 0
  let color: Rgb = [1, 1, 1]
  let surface: Rgb = [1, 1, 1]
  let selectedColor = '#171717'
  let track: Rgb = [1, 1, 1]
  /** 仅当 DOM/背景/文字/尺寸变化时才重跑 drawDom + paintOptions；纯调参滑动直接复用纹理实现零开销单帧重绘。 */
  let layersDirty = true
  let lastPaintW = 0
  let lastPaintH = 0
  let lastMirror = resolveOptics().mirror

  const luminance = (c: readonly number[]) => {
    const [r, g, b] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const reads = (css: string) => {
    const c = engine.resolveColor(css)
    const a = luminance([0, 1, 2].map((i) => lerp(track[i], c[i], c[3])))
    const b = luminance(track)
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  }
  const through = (own: string) => (reads(selectedColor) >= reads(own) ? selectedColor : own)

  const mx: Spring = { x: 0, v: 0 }
  const my: Spring = { x: 0, v: 0 }
  const mw: Spring = { x: 0, v: 0 }
  const mh: Spring = { x: 0, v: 0 }
  const mr: Spring = { x: 0, v: 0 }
  const press: Spring = { x: 0, v: 0 }

  const place = (b: Box) => {
    mx.x = b.x
    my.x = b.y
    mw.x = b.w
    mh.x = b.h
    mr.x = b.r ?? Math.min(b.w, b.h) / 2
    mx.v = my.v = mw.v = mh.v = mr.v = 0
  }

  const options = () =>
    [...root.querySelectorAll<HTMLElement>('[role="radio"], [role="tab"]')].map((el) => {
      const a = root.getBoundingClientRect()
      const b = el.getBoundingClientRect()
      return { el, x: b.left - a.left + b.width / 2, y: b.top - a.top + b.height / 2, w: b.width, h: b.height }
    })

  const nearest = (x: number, y: number) => {
    let best: ReturnType<typeof options>[number] | null = null
    let d = Infinity
    for (const o of options()) {
      const dd = Math.abs(o.x - x) + Math.abs(o.y - y) * 4
      if (dd < d) {
        d = dd
        best = o
      }
    }
    return best
  }

  /** 读取当前选中项文字颜色（优先使用显式 CSS 变量，避免滑行态淡色干扰）。 */
  const readSelectedInk = (el: Element) => {
    const st = getComputedStyle(el)
    const token = st.getPropertyValue('--gt-selected-ink').trim()
    return token || st.color
  }

  /**
   * 弹簧与交互全部收敛后进入静止休眠态：
   * - 不清空 canvas、不移除 data-glass-ready，让最后一帧清透液态玻璃透镜常驻显示；
   * - 将 animating 置为 false，使引擎不再继续调度 rAF（0% GPU 休眠）。
   */
  const settle = () => {
    animating = false
    press.x = press.v = 0
    if (target) place(target)
    delete root.dataset.glassMoving
    delete root.dataset.glassTraveling
    clearTimeout(settleColorTimer)
    settleColorTimer = window.setTimeout(() => {
      const el = root.querySelector('[data-glass-highlight]')?.parentElement
      if (!animating && el) {
        const nextInk = readSelectedInk(el)
        if (nextInk !== selectedColor) {
          selectedColor = nextInk
          layersDirty = true
          view.dirty = true
          view.repaint = true
          engine.wake()
        }
      }
    }, 120)
  }

  let wasTraveling = false
  const startMotion = () => {
    if (!target) return
    if (!animating) {
      place(target)
      animating = true
    }
    root.dataset.glassMoving = ''
  }

  const view: GlassView = {
    canvas,
    ctx,
    dirty: false,
    visible: true,
    step: (dt, still) => {
      if (!target) return false
      if (!animating) return false
      if (still) {
        settle()
        view.dirty = true
        view.repaint = true
        return false
      }
      let goal: Box = target
      if (dragX !== null) {
        const all = options()
        const near = nearest(dragX, dragY ?? my.x)
        if (near && all.length) {
          const xs = all.map((o) => o.x)
          goal = { x: clamp(dragX, Math.min(...xs), Math.max(...xs)), y: near.y, w: near.w, h: near.h, r: target.r }
        }
      }
      const spring = dragX !== null ? SPRINGS.drag : SPRINGS.slide
      const a = stepSpring(mx, goal.x, spring, dt)
      const b = stepSpring(my, goal.y, spring, dt)
      const c = stepSpring(mw, goal.w, spring, dt)
      const d = stepSpring(mh, goal.h, spring, dt)
      const f = goal.r !== null && stepSpring(mr, goal.r, spring, dt)
      const traveling = dragX === null && Math.hypot(mx.x - goal.x, my.x - goal.y) > target.w * 0.06
      if (wasTraveling && !traveling && !pressed) engine.light(view, { brief: true })
      wasTraveling = traveling
      const open = pressed || traveling
      if (!open) delete root.dataset.glassTraveling
      else root.dataset.glassTraveling = ''
      const e = stepSpring(press, open ? 1 : 0, SPRINGS.press, dt)
      const moving = a || b || c || d || e || f
      if (!moving && !pressed && !engine.lit(view)) {
        settle()
        // 再补一帧将最终静止对齐后的清透态定格在画布上，随后彻底休眠
        view.repaint = true
        return false
      }
      return moving || pressed
    },
    lens: (refresh) => {
      if (!target) return null
      if (refresh) layersDirty = true
      const opt = resolveOptics()
      const p = clamp(press.x, -0.12, 1.15)
      const pc = clamp(press.x)
      const padX = 16
      const tall = Math.max(target.h, mh.x)
      const padTop = Math.round(tall * 0.3 + 6)
      const padBottom = Math.round(tall * 1.1 + 8)
      const box = root.getBoundingClientRect()
      const unit = mh.x / OPTION_UNITS
      const swell = 1 + TRAVEL_H * p
      const hx = (mw.x / 2) * (1 + TRAVEL_W * p)
      const hy = (mh.x / 2) * swell
      // 斜面厚度随用户调参实时更新，按下拖动时再柔和增厚
      const baseBevel = clamp(opt.bevel, 8, 80)
      const bevel = lerp(baseBevel, Math.min(80, baseBevel * 1.14), pc) * OPTICS
      const pill = target.r === null
      const radius = pill ? 999 : Math.min(mr.x * swell, hx, hy)
      const baseRefract = clamp(opt.refract, 0, 56)
      const baseDispersion = clamp(opt.dispersion, 0, 0.4)
      const baseMagnify = clamp(opt.magnify, 0, 0.28)
      const baseFrost = clamp(opt.frost, 0, 0.6)
      const specular = clamp(opt.specular, 0, 2.5)
      const mirror = clamp(opt.mirror, 0, 2.5)
      const caustic = clamp(opt.caustic, 0, 2.5)
      return {
        left: -padX,
        top: -padTop,
        width: root.offsetWidth + 2 * padX,
        height: root.offsetHeight + padTop + padBottom,
        unit,
        cx: padX + mx.x,
        cy: padTop + my.x,
        hx,
        hy,
        radius,
        bodyX: 0,
        bevel: pill ? bevel : Math.min(bevel, (radius / unit) * 1.2),
        band: pill ? undefined : bevel * 0.35,
        // 静止态保留轻盈悬浮阴影与完整镜面菲涅尔亮边，拖动时再抬升层次感
        shadow: 0.12 * lerp(0.74, 1, pc),
        shadowSoftness: 34 * OPTICS * lerp(0.78, 1, pc),
        shadowOffset: 22 * OPTICS * lerp(0.62, 1, pc),
        strength: lerp(0.9, 1, pc),
        color,
        surface,
        edgeClear: 0,
        refraction: {
          paint: (back, front) => {
            if (!layersDirty && lastPaintW === canvas.width && lastPaintH === canvas.height) {
              return false
            }
            layersDirty = false
            lastPaintW = canvas.width
            lastPaintH = canvas.height
            const paintBox = {
              left: box.left - padX,
              top: box.top - padTop,
              width: root.offsetWidth + 2 * padX,
              height: root.offsetHeight + padTop + padBottom,
            }
            // 先捕获宿主背后的真实舞台底板（浅底 / 深底 / 渐变彩底），跳过自身避免重复绘制
            drawDom(back, document.body, {
              origin: paintBox,
              region: {
                left: paintBox.left,
                top: paintBox.top,
                right: paintBox.left + paintBox.width,
                bottom: paintBox.top + paintBox.height,
              },
              skip: (el) => el === root || el === canvas || el.hasAttribute('data-glass-skip'),
              onStale: () => {
                layersDirty = true
                view.dirty = true
                engine.wake()
              },
            })
            back.save()
            back.translate(padX, padTop)
            front.translate(padX, padTop)
            paintOptions(back, front, root, selectedColor, through, () => {
              layersDirty = true
              view.dirty = true
              engine.wake()
            })
            back.restore()
          },
          // 静止态直取当前光学参数，拖动时按比例动态放大增强层次
          refract: lerp(baseRefract, Math.min(56, baseRefract * 1.28), pc) * OPTICS,
          magnify: lerp(baseMagnify, Math.min(0.32, baseMagnify * 1.8), pc),
          dispersion: lerp(baseDispersion, Math.min(0.45, baseDispersion * 1.25), pc),
          blurCenter: lerp(0.14, 0.35, pc),
          blurEdge: lerp(1.65 + baseFrost * 2.2, 2.2 + baseFrost * 2.2, pc),
          // 轻微磨砂：使用高斯柔化（blur/blurMix）柔和边缘折弯锯齿，同时保持清透玻璃感不发白
          blur: baseFrost > 0.001 ? baseFrost * 5.2 : 0,
          blurMix: baseFrost > 0.001 ? clamp(baseFrost * 1.55, 0, 0.85) : 0,
          frost: baseFrost * 0.2,
        },
        tune: {
          mirror,
          rim: specular,
          fresnel: specular,
          reflection: specular,
          caustic,
          frostEdge: baseFrost > 0.001 ? 1.65 : 1,
        },
        cursorLight: true,
        pointerLight: true,
        reflection: {
          height: tall,
          paint: (around, reach) => {
            drawAround(
              around,
              document.body,
              {
                left: box.left - padX,
                top: box.top - padTop,
                width: root.offsetWidth + 2 * padX,
                height: root.offsetHeight + padTop + padBottom,
              },
              reach,
              {
                skip: (el) => el === canvas || el.hasAttribute('data-glass-skip'),
                onStale: () => {
                  layersDirty = true
                  view.dirty = true
                  engine.wake()
                },
              },
            )
          },
        },
        screenX: box.left + mx.x,
        screenY: box.top + my.x,
      }
    },
    drawn: () => {
      if (!target) return
      // 首帧真实清透透镜上屏后立刻隐藏静态白底兜底
      if (!('glassReady' in root.dataset)) root.dataset.glassReady = ''
      if (animating && !('glassMoving' in root.dataset)) root.dataset.glassMoving = ''
    },
    lost: () => {
      clearTimeout(holdTimer)
      clearTimeout(settleColorTimer)
      clearTimeout(deferredRefreshTimer)
      pressed = false
      finger = -1
      dragX = dragY = null
      animating = false
      delete root.dataset.glassReady
      delete root.dataset.glassMoving
      delete root.dataset.glassTraveling
    },
  }

  const measure = (): Box | null => {
    const hl = root.querySelector<HTMLElement>('[data-glass-highlight]')
    const el = hl?.parentElement
    if (!hl || !el) return null
    const a = root.getBoundingClientRect()
    const b = el.getBoundingClientRect()
    if (b.width < 2 || b.height < 2) return null
    const c = engine.resolveColor(getComputedStyle(hl).backgroundColor)
    color = [c[0], c[1], c[2]]
    const s = engine.resolveColor(surfaceColorOf(root.parentElement))
    surface = [s[0], s[1], s[2]]
    const t = engine.resolveColor(getComputedStyle(root).backgroundColor)
    track = [lerp(s[0], t[0], t[3]), lerp(s[1], t[1], t[3]), lerp(s[2], t[2], t[3])]
    const st = getComputedStyle(el)
    selectedColor = readSelectedInk(el)
    let r = cornerOf(hl, b.width, b.height)
    if (st.overflowX !== 'visible' || st.overflowY !== 'visible') r = Math.max(r, cornerOf(el, b.width, b.height))
    const w = b.width
    const h = b.height
    return { x: b.left - a.left + w / 2, y: b.top - a.top + h / 2, w, h, r: r >= Math.min(w, h) / 2 - 0.5 ? null : r }
  }

  /**
   * 主动重测几何与底层配色，并强制重拍真实背景（drawDom）与周边反射（drawAround）后重绘一帧。
   * 适用于测试台切换浅底/深底/彩底、窗口 resize 或外部全局主题切换。
   */
  const refreshBackdrop = (withFollowUp = false) => {
    const next = measure()
    if (next) {
      target = next
      if (!animating) place(next)
    }
    layersDirty = true
    view.dirty = true
    view.repaint = true
    engine.wake()
    if (withFollowUp) {
      clearTimeout(deferredRefreshTimer)
      // 兜底应对外部主题带 CSS 过渡的场景，过渡落定后再补采一次确保无旧底色残留
      deferredRefreshTimer = window.setTimeout(() => {
        const latest = measure()
        if (latest) {
          target = latest
          if (!animating) place(latest)
        }
        layersDirty = true
        view.dirty = true
        view.repaint = true
        engine.wake()
      }, 240)
    }
  }

  /**
   * 仅更新光学 uniform 重绘单帧（不重跑 DOM 快照），静止拖动滑块时丝滑实时预览且松手自动 0% 休眠。
   */
  const repaintOptics = () => {
    const nextMirror = resolveOptics().mirror
    const mirrorWoke = lastMirror <= 0.001 && nextMirror > 0.001
    lastMirror = nextMirror
    if (mirrorWoke) {
      // 环境反光从 0 重新开启时触发一次 around 采集
      view.dirty = true
    }
    view.repaint = true
    engine.wake()
  }

  const sync = (slide: boolean) => {
    const old = target
    const next = measure()
    if (!next) {
      target = null
      animating = false
      delete root.dataset.glassReady
      delete root.dataset.glassMoving
      delete root.dataset.glassTraveling
      view.dirty = true
      engine.wake()
      return
    }
    const same =
      !!old &&
      Math.abs(next.x - old.x) < 0.5 &&
      Math.abs(next.y - old.y) < 0.5 &&
      Math.abs(next.w - old.w) < 0.5 &&
      Math.abs(next.h - old.h) < 0.5 &&
      next.r === old.r
    if (same) {
      // 几何未变时也刷新底色/文字色并重绘一帧，避免主题或文字变更后画面陈旧
      layersDirty = true
      view.dirty = true
      view.repaint = true
      engine.wake()
      return
    }
    if (!slide || byKey || !old || !view.visible || isReduced()) {
      target = next
      if (!pressed) {
        place(next)
        settle()
      }
      layersDirty = true
      view.dirty = true
      view.repaint = true
      engine.wake()
      return
    }
    startMotion()
    target = next
    layersDirty = true
    view.dirty = true
    engine.wake()
  }
  syncRef = sync
  refreshRef = () => refreshBackdrop(true)
  repaintOpticsRef = repaintOptics
  sync(false)

  let downX = 0
  let downY = 0
  let moved = false
  const localX = (e: PointerEvent) => e.clientX - root.getBoundingClientRect().left

  /** 按住未选中项超时或产生拖拽时，直接将常驻清透透镜拉向指针并膨胀跟随。 */
  const engageDrag = () => {
    holdTimer = 0
    if (!pressed || !target || !view.visible) return
    const x = dragX ?? downX
    dragX = x
    dragY = downY
    startMotion()
    root.dataset.glassTraveling = ''
    engine.wake()
  }

  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== finger) return
    const x = localX(e)
    if (!moved && Math.abs(x - downX) < 4) return
    moved = true
    dragX = x
    dragY = e.clientY - root.getBoundingClientRect().top
    if (holdTimer) {
      clearTimeout(holdTimer)
      engageDrag()
    } else if (!animating) {
      startMotion()
    }
    engine.wake()
  }

  const onUp = (e: PointerEvent) => {
    if (e.pointerId !== finger) return
    finger = -1
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    clearTimeout(holdTimer)
    holdTimer = 0
    pressed = false
    if (moved && dragX !== null && e.type === 'pointerup') {
      const near = nearest(dragX, dragY ?? my.x)
      if (near && !near.el.querySelector('[data-glass-highlight]')) {
        near.el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
        near.el.click()
      }
    }
    dragX = dragY = null
    if (animating) engine.wake()
  }

  const onDown = (e: PointerEvent) => {
    byKey = false
    if (e.button !== 0 || finger !== -1 || isReduced() || !target || !view.visible) return
    const option = e.target instanceof Element ? e.target.closest('[role="radio"], [role="tab"]') : null
    if (!option) return
    clearTimeout(holdTimer)
    // 按下前实时重测表面与色板，确保背景切换后交互即时准确
    const fresh = measure()
    if (fresh && !animating) {
      target = fresh
      place(fresh)
    }
    pressed = true
    finger = e.pointerId
    moved = false
    downX = localX(e)
    downY = e.clientY - root.getBoundingClientRect().top
    const other =
      !option.querySelector('[data-glass-highlight]') &&
      !option.matches(':disabled, [aria-disabled="true"], [data-disabled]')
    if (other) {
      // 短按未选中项留给 click 触发完整飞跃滑行；长按超过 HOLD 或开始拖动则直接拉起透镜跟手
      holdTimer = window.setTimeout(engageDrag, HOLD)
    } else {
      startMotion()
      root.dataset.glassTraveling = ''
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    engine.wake()
  }

  const onKey = () => {
    byKey = true
  }

  const onViewportResize = () => {
    if (!animating) refreshBackdrop(false)
  }

  root.addEventListener('pointerdown', onDown)
  root.addEventListener('keydown', onKey, { capture: true })
  window.addEventListener('resize', onViewportResize, { passive: true })
  const touchAction = root.style.touchAction
  root.style.touchAction = 'pan-y'
  const io = new IntersectionObserver(([entry]) => {
    const becameVisible = !view.visible && entry.isIntersecting
    view.visible = entry.isIntersecting
    if (becameVisible) refreshBackdrop(false)
  })
  io.observe(root)
  const ro = new ResizeObserver(() => {
    if (!animating) refreshBackdrop(false)
  })
  ro.observe(root)

  // 自动感知外部全局主题或测试台背景类名变化，触发即时背景重拍与重绘
  const stageEl = root.closest('.lg-stage') ?? root.parentElement
  const mo = new MutationObserver(() => {
    refreshBackdrop(true)
  })
  mo.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'class', 'style'],
  })
  mo.observe(root, {
    attributes: true,
    attributeFilter: ['class', 'style'],
  })
  if (stageEl && stageEl !== document.documentElement && stageEl !== root) {
    mo.observe(stageEl, {
      attributes: true,
      attributeFilter: ['class', 'style'],
    })
  }

  engine.add(view)
  refreshBackdrop(false)

  cleanup = () => {
    engine.remove(view)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    io.disconnect()
    ro.disconnect()
    mo.disconnect()
    root.removeEventListener('pointerdown', onDown)
    root.removeEventListener('keydown', onKey, { capture: true })
    window.removeEventListener('resize', onViewportResize)
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    clearTimeout(holdTimer)
    clearTimeout(settleColorTimer)
    clearTimeout(deferredRefreshTimer)
    root.style.touchAction = touchAction
    syncRef = null
    refreshRef = null
    repaintOpticsRef = null
    delete root.dataset.glassReady
    delete root.dataset.glassMoving
    delete root.dataset.glassTraveling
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
  () => props.disabled,
  () => {
    void nextTick(setup)
  },
)

watch(
  () => props.value,
  () => {
    void nextTick(() => {
      syncRef?.(true)
    })
  },
)

watch(
  () => props.optics,
  () => {
    repaintOpticsRef?.()
  },
  { deep: true },
)

/** 供父组件在切换测试背景明暗或尺寸时主动重拍背景并重绘静止清透透镜。 */
function remeasure() {
  void nextTick(() => {
    refreshRef?.()
  })
}

defineExpose({ remeasure })

onMounted(() => {
  void nextTick(setup)
})

onBeforeUnmount(teardown)
</script>

<template>
  <canvas
    ref="canvas"
    class="glass-lens-exact-canvas"
    aria-hidden="true"
  />
</template>

<style scoped>
.glass-lens-exact-canvas {
  position: absolute;
  z-index: 30;
  max-width: none;
  pointer-events: none;
  width: 0;
  height: 0;
}
</style>
