<script setup lang="ts">
/**
 * LiquidGlassLens — 流晶主题主角机关 #1（常驻清透液态玻璃透镜）
 *
 * 与试验台 `GlassLensExact` 完全对齐：
 * - 非紧凑态（设置页 SegmentedControl 等）常驻清透液态玻璃折射透镜（frost 随 opticsConfig），
 *   WebGL2 渲染就绪后在宿主标记 `data-glass-ready` 彻底隐藏静态白块，静止自动 0% GPU 休眠；
 * - 紧凑态 / 竖轨态（灵动岛 28px 顶栏槽、36px 左侧竖轨、75% tightPack）自动收敛外扩余量，
 *   防止越界被 Win32 HRGN 裁切；
 * - 接入 `drawDom` 实时捕获底层真实浅色渐变背景，并订阅全局 `glassOptics` 8 项光学参数，
 *   滑块微调时走纹理复用快路径实现零开销实时预览。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'
import { drawAround, drawDom } from '@/lib/liquidGlass/vendor/dom-snapshot'
import {
  SPRINGS,
  clamp,
  getGlassEngine,
  lerp,
  stepSpring,
  surfaceColorOf,
  type GlassEngine,
  type GlassView,
  type Rgb,
  type Spring,
} from '@/lib/liquidGlass/vendor/engine'
import { desktopBackdropToneRevision, isHostInDarkBackdrop } from '@/lib/liquidGlass/desktopBackdrop'
import { isGlassReducedMotion } from '@/lib/liquidGlass/lifecycle'
import { glassOptics, resolveGlassOptics, type GlassOpticsConfig } from '@/lib/liquidGlass/opticsConfig'
import { useCrystalThemeActive, useGlassReducedMotion } from '@/lib/liquidGlass/useGlassHost'

interface LensBox {
  x: number
  y: number
  w: number
  h: number
  r: number | null
}

const props = withDefaults(
  defineProps<{
    /** 当前选中值（变化时触发透镜滑行）；为 null 时隐藏高亮透镜。 */
    value: string | number | null | undefined
    /** 滑行轴向：horizontal 用于横向分段器与导航栏，vertical 用于 36px 左侧竖轨。 */
    orientation?: 'horizontal' | 'vertical'
    /** 紧凑模式（用于灵动岛 28px 顶栏槽与 36px 竖轨，收紧外扩余量防 HRGN 裁切）。 */
    compact?: boolean
    /** 75% 低缩放紧打包模式：膨胀幅度收敛至 <= 9%。 */
    tightPack?: boolean
    /** 显式禁用 WebGL2 透镜渲染。 */
    disabled?: boolean
    /** 冰晶高光模式：亮底强制低饱和冰白表面并收敛透镜强度，避免蓝色桌面把选中态染成实心青块。 */
    ice?: boolean
    /** 淡强调色调：把宿主 --accent-weak 按其自身透明度叠到透镜本体色上，选中墨色取 --accent-ink（v2 分段统一规格）。 */
    tint?: boolean
    /** 克制滑行：临界阻尼弹簧（约 240ms 落稳），用于灵动岛顶栏导航，禁止过冲回晃。 */
    restrained?: boolean
    /** 选项元素选择器。 */
    itemSelector?: string
    /** 静态高亮背板选择器（WebGL2 就绪后作为测量锚点，降级时作为 CSS 兜底）。 */
    highlightSelector?: string
    /** 可选局部光学覆盖，缺省自动跟随全局共享 glassOptics。 */
    optics?: Partial<GlassOpticsConfig>
  }>(),
  {
    orientation: 'horizontal',
    compact: false,
    tightPack: false,
    disabled: false,
    ice: false,
    tint: false,
    restrained: false,
    itemSelector: '[role="radio"], [role="tab"], button, .seg-item',
    highlightSelector: '[data-glass-highlight], .seg-thumb',
  },
)

const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')
const isCrystal = useCrystalThemeActive()
const reducedMotion = useGlassReducedMotion()
const enabled = computed(() => isCrystal.value && !reducedMotion.value && !props.disabled)

const OPTION_UNITS = 80
const OPTICS = (OPTION_UNITS * 1.35) / 120
const HOLD_MS = 100
/** 顶栏导航专用临界阻尼滑行：约 240ms 落稳，无过冲、无尾段回晃。 */
const RESTRAINED_SLIDE = { omega: 18, zeta: 1 }

const svgCache = new WeakMap<Element, Map<string, HTMLImageElement>>()

function cornerOf(el: Element, w: number, h: number): number {
  const v = getComputedStyle(el).borderTopLeftRadius
  return v.endsWith('%') ? (Math.min(w, h) * parseFloat(v)) / 100 : parseFloat(v) || 0
}

function isColorVisible(c: string): boolean {
  return !!c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c) && !/\/\s*0\)$/.test(c)
}

function drawSvgIcon(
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
  if (!byColor) {
    byColor = new Map()
    svgCache.set(el, byColor)
  }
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

function paintOptions(
  back: CanvasRenderingContext2D,
  front: CanvasRenderingContext2D,
  root: HTMLElement,
  selectedColor: string,
  through: (own: string) => string,
  redraw: () => void,
) {
  const origin = root.getBoundingClientRect()
  const walk = (el: Element) => {
    if (
      el instanceof HTMLCanvasElement ||
      el.hasAttribute('data-glass-highlight') ||
      el.classList.contains('seg-thumb') ||
      el.classList.contains('dock-slider') ||
      el.classList.contains('dual-seg-thumb')
    ) {
      return
    }
    const st = getComputedStyle(el)
    if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') return
    const r = el.getBoundingClientRect()
    const x = r.left - origin.left
    const y = r.top - origin.top
    if (el instanceof SVGSVGElement) {
      if (r.width < 1 || r.height < 1) return
      drawSvgIcon(back, el, through(st.color), x, y, r.width, r.height, redraw)
      drawSvgIcon(front, el, selectedColor, x, y, r.width, r.height, redraw)
      return
    }
    // 跳过 root 外轨道与选中项自身的背景/边框重绘，避免被透镜折射放大形成「多层灰框套娃」
    const isHostOrSelected =
      el === root ||
      el.classList.contains('is-on') ||
      el.classList.contains('is-active') ||
      el.classList.contains('selected')
    if (!isHostOrSelected && st.display !== 'contents' && r.width > 1 && r.height > 1) {
      const radius = Math.min(parseFloat(st.borderTopLeftRadius) || 0, r.width / 2, r.height / 2)
      if (isColorVisible(st.backgroundColor)) {
        back.beginPath()
        back.roundRect(x, y, r.width, r.height, radius)
        back.fillStyle = st.backgroundColor
        back.fill()
      }
      const bw = parseFloat(st.borderTopWidth) || 0
      if (bw > 0 && st.borderTopStyle !== 'none' && isColorVisible(st.borderTopColor)) {
        back.beginPath()
        back.roundRect(x + bw / 2, y + bw / 2, r.width - bw, r.height - bw, Math.max(0, radius - bw / 2))
        back.lineWidth = bw
        back.strokeStyle = st.borderTopColor
        back.stroke()
      }
    }
    for (const node of el.childNodes) {
      if (node instanceof Element) {
        walk(node)
      } else if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) {
        const range = document.createRange()
        range.selectNodeContents(node)
        const m = range.getBoundingClientRect()
        if (m.width < 1) continue
        const text = node.textContent.trim()
        for (const [ctx, color] of [
          [back, through(st.color)],
          [front, selectedColor],
        ] as const) {
          ctx.font = `${st.fontStyle} ${st.fontWeight} ${st.fontSize} ${st.fontFamily}`
          ctx.textAlign = 'left'
          ctx.textBaseline = 'alphabetic'
          const mt = ctx.measureText(text)
          ctx.fillStyle = color
          ctx.fillText(
            text,
            m.left - origin.left,
            m.top - origin.top + (m.height - mt.fontBoundingBoxAscent - mt.fontBoundingBoxDescent) / 2 + mt.fontBoundingBoxAscent,
          )
        }
      }
    }
  }
  walk(root)
}

let teardown: (() => void) | null = null
let syncFn: ((slide: boolean) => void) | null = null
let refreshFn: (() => void) | null = null
let repaintOpticsFn: (() => void) | null = null

function mountLens() {
  unmountLens()
  if (!enabled.value) return
  const canvas = canvasRef.value
  const root = canvas?.parentElement
  const ctx = canvas?.getContext('2d')
  const engine: GlassEngine | null = getGlassEngine()
  if (!canvas || !root || !ctx || !engine) return

  const vertical = () => props.orientation === 'vertical'
  const travelW = () => {
    if (vertical()) return props.tightPack ? 0.05 : 0.08
    if (props.tightPack) return 0.06
    if (props.compact) return 0.1
    return 0.12
  }
  const travelH = () => {
    if (props.tightPack) return 0.09
    if (props.compact) return 0.16
    return 0.32
  }

  let target: LensBox | null = null
  let animating = false
  let pressed = false
  let finger = -1
  let byKey = false
  let dragX: number | null = null
  let dragY: number | null = null
  let holdTimer = 0
  let deferredRefreshTimer = 0
  let color: Rgb = [1, 1, 1]
  let surface: Rgb = [0.95, 0.96, 0.98]
  let track: Rgb = [0.92, 0.94, 0.97]
  let selectedColor = '#141923'
  let darkBackdrop = false
  let wasTraveling = false
  let layersDirty = true
  let lastPaintW = 0
  let lastPaintH = 0
  let lastBoxL = Number.NaN
  let lastBoxT = Number.NaN
  let lastBoxW = 0
  let lastBoxH = 0
  let lastMirror = resolveGlassOptics(props.optics).mirror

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

  const place = (b: LensBox) => {
    mx.x = b.x
    my.x = b.y
    mw.x = b.w
    mh.x = b.h
    mr.x = b.r ?? Math.min(b.w, b.h) / 2
    mx.v = my.v = mw.v = mh.v = mr.v = 0
  }

  const options = () =>
    [...root.querySelectorAll<HTMLElement>(props.itemSelector)].map((el) => {
      const a = root.getBoundingClientRect()
      const b = el.getBoundingClientRect()
      return { el, x: b.left - a.left + b.width / 2, y: b.top - a.top + b.height / 2, w: b.width, h: b.height }
    })

  const nearest = (x: number, y: number) => {
    let best: ReturnType<typeof options>[number] | null = null
    let d = Infinity
    for (const o of options()) {
      const dd = vertical() ? Math.abs(o.y - y) + Math.abs(o.x - x) * 4 : Math.abs(o.x - x) + Math.abs(o.y - y) * 4
      if (dd < d) {
        d = dd
        best = o
      }
    }
    return best
  }

  const findActiveHost = (): { hl: HTMLElement; el: HTMLElement } | null => {
    const hl = root.querySelector<HTMLElement>(props.highlightSelector)
    if (hl) {
      const isDockSlider = hl.classList.contains('dock-slider') || hl.classList.contains('dual-seg-thumb')
      if (isDockSlider) {
        const selectedBtn = root.querySelector<HTMLElement>('button.selected, button[aria-selected="true"], .seg-item.is-on')
        if (selectedBtn) return { hl, el: selectedBtn }
      }
      // 当 highlightSelector 直接命中选项按钮本身（如 .nav-item.is-active / button.selected）时，不再向上误取分组容器
      if (hl.matches(props.itemSelector)) return { hl, el: hl }
      const parent = hl.parentElement
      if (parent && parent !== root) return { hl, el: parent }
    }
    const selected = root.querySelector<HTMLElement>(
      '.seg-item.is-on, .nav-item.is-active, button.selected, [aria-current="page"], [aria-selected="true"], [aria-checked="true"]',
    )
    if (selected) return { hl: selected, el: selected }
    return null
  }

  const readSelectedInk = (el: HTMLElement) => {
    const st = getComputedStyle(el)
    const token = st.getPropertyValue('--w-text').trim() || st.getPropertyValue('--text').trim()
    return token || st.color
  }

  const settle = () => {
    animating = false
    press.x = press.v = 0
    if (target) place(target)
    delete root.dataset.glassMoving
    delete root.dataset.glassTraveling
  }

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
      if (!target || !animating) return false
      if (still || isGlassReducedMotion()) {
        settle()
        layersDirty = true
        view.dirty = true
        view.repaint = true
        return false
      }
      let goal: LensBox = target
      if (dragX !== null || dragY !== null) {
        const all = options()
        const near = nearest(dragX ?? mx.x, dragY ?? my.x)
        if (near && all.length) {
          if (vertical()) {
            const ys = all.map((o) => o.y)
            goal = {
              x: near.x,
              y: clamp(dragY ?? near.y, Math.min(...ys), Math.max(...ys)),
              w: near.w,
              h: near.h,
              r: target.r,
            }
          } else {
            const xs = all.map((o) => o.x)
            goal = {
              x: clamp(dragX ?? near.x, Math.min(...xs), Math.max(...xs)),
              y: near.y,
              w: near.w,
              h: near.h,
              r: target.r,
            }
          }
        }
      }
      const spring = dragX !== null || dragY !== null
        ? SPRINGS.drag
        : props.restrained
          ? RESTRAINED_SLIDE
          : SPRINGS.slide
      const a = stepSpring(mx, goal.x, spring, dt)
      const b = stepSpring(my, goal.y, spring, dt)
      const c = stepSpring(mw, goal.w, spring, dt)
      const d = stepSpring(mh, goal.h, spring, dt)
      const f = goal.r !== null && stepSpring(mr, goal.r, spring, dt)
      const span = vertical() ? target.h : target.w
      const traveling = dragX === null && dragY === null && Math.hypot(mx.x - goal.x, my.x - goal.y) > span * 0.06
      if (wasTraveling && !traveling && !pressed) engine.light(view, { brief: true })
      wasTraveling = traveling
      const open = pressed || traveling
      if (!open) delete root.dataset.glassTraveling
      else root.dataset.glassTraveling = ''
      const e = stepSpring(press, open ? 1 : 0, SPRINGS.press, dt)
      const moving = a || b || c || d || e || f
      if (!moving && !pressed && !engine.lit(view)) {
        settle()
        view.repaint = true
        return false
      }
      return moving || pressed
    },
    lens: (refresh) => {
      if (!target) return null
      if (refresh) layersDirty = true
      const opt = resolveGlassOptics(props.optics)
      const p = clamp(press.x, -0.1, 1.15)
      const pc = clamp(press.x)
      const padX = props.compact ? 6 : 14
      const tall = Math.max(target.h, mh.x)
      const padTop = props.compact ? Math.round(tall * 0.14 + 3) : Math.round(tall * 0.3 + 6)
      const padBottom = props.compact ? Math.round(tall * 0.24 + 4) : Math.round(tall * 0.85 + 6)
      const box = root.getBoundingClientRect()
      const unit = Math.max(8, mh.x) / OPTION_UNITS
      const swellH = 1 + travelH() * p
      const swellW = 1 + travelW() * p
      const hx = (mw.x / 2) * swellW
      const hy = (mh.x / 2) * swellH
      const baseBevel = clamp(opt.bevel, 8, 80)
      // 静止态收敛斜面宽度与折射/阴影，呈现轻盈洁净薄透水晶片；按压拖移时再鼓胀增强折射
      const bevel = lerp(baseBevel * 0.56, Math.min(80, baseBevel * 0.96), pc) * OPTICS
      const pill = target.r === null
      const radius = pill ? 999 : Math.min(mr.x * Math.max(swellW, swellH), hx, hy)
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
        bevel: pill ? bevel : Math.min(bevel, (radius / unit) * 1.1),
        band: pill ? undefined : bevel * 0.32,
        shadow: (props.compact ? 0.014 : 0.04) * lerp(0.55, 1, pc),
        shadowSoftness: (props.compact ? 9 : 19) * OPTICS * lerp(0.72, 1, pc),
        shadowOffset: (props.compact ? 2.5 : 6) * OPTICS * lerp(0.5, 1, pc),
        strength: props.ice
          ? (props.compact ? lerp(0.48, 0.8, pc) : lerp(0.58, 0.88, pc))
          : (props.compact ? lerp(0.7, 0.97, pc) : lerp(0.78, 1, pc)),
        color: darkBackdrop ? [0.28, 0.35, 0.46] : [1, 1, 1],
        surface,
        edgeClear: 0,
        border: [1, 1, 1],
        borderAlpha: darkBackdrop
          ? lerp(0.42, 0.78, pc)
          : props.ice
            ? lerp(0.4, 0.68, pc)
            : lerp(0.6, 0.9, pc),
        borderWidth: 0.9,
        refraction: {
          paint: (back, front) => {
            const moved =
              Number.isNaN(lastBoxL) ||
              Math.abs(box.left - lastBoxL) > 0.5 ||
              Math.abs(box.top - lastBoxT) > 0.5 ||
              box.width !== lastBoxW ||
              box.height !== lastBoxH
            if (!layersDirty && !moved && lastPaintW === canvas.width && lastPaintH === canvas.height) {
              return false
            }
            layersDirty = false
            lastPaintW = canvas.width
            lastPaintH = canvas.height
            lastBoxL = box.left
            lastBoxT = box.top
            lastBoxW = box.width
            lastBoxH = box.height
            const paintBox = {
              left: box.left - padX,
              top: box.top - padTop,
              width: root.offsetWidth + 2 * padX,
              height: root.offsetHeight + padTop + padBottom,
            }
            // 深底不再铺实心暗块，避免选中图标周围出现一整块发灰方底；
            // 直接捕获岛体玻璃作为透镜底板，让边缘亮环与色散自己立起来。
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
          refract: lerp(baseRefract * 0.52, Math.min(56, baseRefract * 1.15), pc) * OPTICS,
          magnify: lerp(baseMagnify * 0.65, Math.min(0.32, baseMagnify * 1.45), pc),
          dispersion: lerp(baseDispersion * 0.65, Math.min(0.45, baseDispersion * 1.15), pc),
          blurCenter: lerp(0.08, 0.24, pc),
          blurEdge: lerp(1.1 + baseFrost * 1.6, 1.8 + baseFrost * 2.0, pc),
          blur: baseFrost > 0.001 ? baseFrost * 3.6 : 0,
          blurMix: baseFrost > 0.001 ? clamp(baseFrost * 1.1, 0, 0.65) : 0,
          frost: baseFrost * 0.14,
        },
        tune: {
          mirror: mirror * lerp(0.28, 0.85, pc),
          rim: specular * lerp(0.82, 1.05, pc),
          fresnel: specular * lerp(0.68, 0.96, pc),
          inner: lerp(0.14, 0.32, pc),
          reflection: specular * lerp(0.72, 1.0, pc),
          caustic: caustic * lerp(0.52, 0.9, pc),
          frostEdge: baseFrost > 0.001 ? 1.25 : 0.85,
        },
        cursorLight: true,
        pointerLight: true,
        reflection: props.compact
          ? undefined
          : {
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
      if (!('glassReady' in root.dataset)) root.dataset.glassReady = ''
      if (animating && !('glassMoving' in root.dataset)) root.dataset.glassMoving = ''
    },
    lost: () => {
      clearTimeout(holdTimer)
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

  const measure = (): LensBox | null => {
    const found = findActiveHost()
    if (!found) return null
    const { hl, el } = found
    const a = root.getBoundingClientRect()
    const b = el.getBoundingClientRect()
    if (b.width < 2 || b.height < 2) return null
    darkBackdrop = isHostInDarkBackdrop(root)
    const c = engine.resolveColor(getComputedStyle(hl).backgroundColor)
    if (darkBackdrop) {
      color = [0.28, 0.35, 0.46]
      surface = [0.16, 0.19, 0.24]
      track = [0.18, 0.22, 0.28]
      selectedColor = '#ffffff'
    } else {
      // 当选中项通过 transparent 隐藏静态高亮背板时，回落为纯净清透光学白，避免采样到透明黑底；
      // 冰晶模式下不再采样选中态蓝色底，统一纯白高光，杜绝蓝色桌面把导航圆点染成实心青块。
      color = props.ice ? [1, 1, 1] : c[3] > 0.05 ? [c[0], c[1], c[2]] : [1, 1, 1]
      const s = engine.resolveColor(surfaceColorOf(root.parentElement))
      const rawLum = 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2]
      surface = rawLum < 0.25
        ? [0.95, 0.97, 0.99]
        : props.ice
          ? [lerp(s[0], 0.96, 0.7), lerp(s[1], 0.97, 0.7), lerp(s[2], 0.99, 0.7)]
          : [s[0], s[1], s[2]]
      const t = engine.resolveColor(getComputedStyle(root).backgroundColor)
      track = [lerp(s[0], t[0], t[3]), lerp(s[1], t[1], t[3]), lerp(s[2], t[2], t[3])]
      selectedColor = readSelectedInk(el)
    }
    if (props.tint) {
      // 直接读 token 而非静态背板背景：背板在 data-glass-ready 后被置透明，仍需保持同一淡强调色调
      const hostStyle = getComputedStyle(el)
      const weak = engine.resolveColor(hostStyle.getPropertyValue('--accent-weak').trim() || 'transparent')
      const a = Math.min(1, Math.max(0, weak[3]))
      color = [lerp(color[0], weak[0], a), lerp(color[1], weak[1], a), lerp(color[2], weak[2], a)]
      if (!darkBackdrop) selectedColor = hostStyle.getPropertyValue('--accent-ink').trim() || selectedColor
    }
    const st = getComputedStyle(el)
    let r = cornerOf(hl, b.width, b.height)
    if (st.overflowX !== 'visible' || st.overflowY !== 'visible') r = Math.max(r, cornerOf(el, b.width, b.height))
    const w = b.width
    const h = b.height
    return { x: b.left - a.left + w / 2, y: b.top - a.top + h / 2, w, h, r: r >= Math.min(w, h) / 2 - 0.5 ? null : r }
  }

  const refreshBackdrop = (withFollowUp = false) => {
    const next = measure()
    if (next) {
      target = next
      if (!animating) place(next)
    } else {
      target = null
      delete root.dataset.glassReady
    }
    layersDirty = true
    view.dirty = true
    view.repaint = true
    engine.wake()
    if (withFollowUp) {
      clearTimeout(deferredRefreshTimer)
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
      }, 220)
    }
  }

  const repaintOptics = () => {
    const nextMirror = resolveGlassOptics(props.optics).mirror
    const mirrorWoke = lastMirror <= 0.001 && nextMirror > 0.001
    lastMirror = nextMirror
    if (mirrorWoke) view.dirty = true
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
      layersDirty = true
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
      layersDirty = true
      view.dirty = true
      view.repaint = true
      engine.wake()
      return
    }
    if (!slide || byKey || !old || !view.visible || isGlassReducedMotion()) {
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

  syncFn = sync
  refreshFn = () => refreshBackdrop(true)
  repaintOpticsFn = repaintOptics
  sync(false)

  let downX = 0
  let downY = 0
  let moved = false
  const localCoord = (e: PointerEvent) => {
    const rect = root.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  const engageDrag = () => {
    holdTimer = 0
    if (!pressed || !target || !view.visible) return
    dragX = dragX ?? downX
    dragY = dragY ?? downY
    startMotion()
    root.dataset.glassTraveling = ''
    engine.wake()
  }

  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== finger) return
    const pt = localCoord(e)
    const dist = vertical() ? Math.abs(pt.y - downY) : Math.abs(pt.x - downX)
    if (!moved && dist < 4) return
    moved = true
    dragX = pt.x
    dragY = pt.y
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
    if (moved && (dragX !== null || dragY !== null) && e.type === 'pointerup') {
      const near = nearest(dragX ?? mx.x, dragY ?? my.x)
      if (near && !near.el.classList.contains('is-on') && !near.el.classList.contains('selected')) {
        const input = near.el.querySelector<HTMLInputElement>('input[type="radio"]')
        if (input) input.click()
        else near.el.click()
      }
    }
    dragX = dragY = null
    if (animating) engine.wake()
  }

  const onDown = (e: PointerEvent) => {
    byKey = false
    if (e.button !== 0 || finger !== -1 || isGlassReducedMotion() || !target || !view.visible) return
    const option = e.target instanceof Element ? e.target.closest<HTMLElement>(props.itemSelector) : null
    if (!option) return
    clearTimeout(holdTimer)
    const fresh = measure()
    if (fresh && !animating) {
      target = fresh
      place(fresh)
    }
    pressed = true
    finger = e.pointerId
    moved = false
    const pt = localCoord(e)
    downX = pt.x
    downY = pt.y
    const isCurrent =
      option.classList.contains('is-on') ||
      option.classList.contains('is-active') ||
      option.classList.contains('selected') ||
      option.getAttribute('aria-current') === 'page' ||
      option.getAttribute('aria-selected') === 'true' ||
      option.getAttribute('aria-checked') === 'true'
    if (!isCurrent) {
      holdTimer = window.setTimeout(engageDrag, HOLD_MS)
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

  const onResize = () => {
    if (!animating) refreshBackdrop(false)
  }

  // 查找最近的可滚动祖先，在列表滚动或上方折叠条（如会议隐身提示条）引起纵向位移时同步重拍折射底图
  const findScrollHost = (): HTMLElement | null => {
    let cur = root.parentElement
    while (cur && cur !== document.body) {
      const ov = getComputedStyle(cur).overflowY
      if (ov === 'auto' || ov === 'scroll' || ov === 'overlay') return cur
      cur = cur.parentElement
    }
    return null
  }
  const scrollHost = findScrollHost()
  let scrollRaf = 0
  const onAncestorScroll = () => {
    if (scrollRaf || animating) return
    scrollRaf = window.requestAnimationFrame(() => {
      scrollRaf = 0
      if (!animating) refreshBackdrop(false)
    })
  }

  root.addEventListener('pointerdown', onDown)
  root.addEventListener('keydown', onKey, { capture: true })
  window.addEventListener('resize', onResize, { passive: true })
  scrollHost?.addEventListener('scroll', onAncestorScroll, { passive: true })

  const io = new IntersectionObserver(([entry]) => {
    const becameVisible = !view.visible && entry.isIntersecting
    view.visible = entry.isIntersecting
    if (becameVisible) refreshBackdrop(false)
  })
  io.observe(root)

  let lastTop = root.getBoundingClientRect().top
  const ro = new ResizeObserver(() => {
    if (!animating) {
      lastTop = root.getBoundingClientRect().top
      refreshBackdrop(false)
    }
  })
  ro.observe(root)
  // 观察内容面板高度变化（如上方插入 .privacy-thin-bar 或展开折叠组），位置偏移时及时重拍底层像素
  const panelHost = root.closest<HTMLElement>('.panel, .list-box')
  const layoutRo = panelHost && panelHost !== root
    ? new ResizeObserver(() => {
        if (animating) return
        const nextTop = root.getBoundingClientRect().top
        if (Math.abs(nextTop - lastTop) >= 1) {
          lastTop = nextTop
          refreshBackdrop(false)
        }
      })
    : null
  if (panelHost && layoutRo) layoutRo.observe(panelHost)

  const mo = new MutationObserver(() => {
    refreshBackdrop(true)
  })
  mo.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'class', 'style'],
  })

  engine.add(view)
  refreshBackdrop(false)

  teardown = () => {
    engine.remove(view)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    io.disconnect()
    ro.disconnect()
    layoutRo?.disconnect()
    mo.disconnect()
    if (scrollRaf) {
      window.cancelAnimationFrame(scrollRaf)
      scrollRaf = 0
    }
    scrollHost?.removeEventListener('scroll', onAncestorScroll)
    root.removeEventListener('pointerdown', onDown)
    root.removeEventListener('keydown', onKey, { capture: true })
    window.removeEventListener('resize', onResize)
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    clearTimeout(holdTimer)
    clearTimeout(deferredRefreshTimer)
    delete root.dataset.glassReady
    delete root.dataset.glassMoving
    delete root.dataset.glassTraveling
    syncFn = null
    refreshFn = null
    repaintOpticsFn = null
  }
}

function unmountLens() {
  if (teardown) {
    teardown()
    teardown = null
  }
}

watch(enabled, () => {
  void nextTick(mountLens)
})

watch(
  () => props.value,
  () => {
    void nextTick(() => {
      syncFn?.(true)
    })
  },
)

watch(
  [() => props.optics, () => ({ ...glassOptics })],
  () => {
    repaintOpticsFn?.()
  },
  { deep: true },
)

watch(desktopBackdropToneRevision, () => {
  void nextTick(() => {
    refreshFn?.()
  })
})

defineExpose({
  remeasure: () => {
    void nextTick(() => {
      refreshFn?.()
    })
  },
})

onMounted(() => {
  void nextTick(mountLens)
})

onBeforeUnmount(unmountLens)
</script>

<template>
  <canvas
    v-if="enabled"
    ref="canvas"
    class="liquid-glass-lens-canvas"
    aria-hidden="true"
  />
</template>

<style scoped>
.liquid-glass-lens-canvas {
  position: absolute;
  z-index: 30;
  max-width: none;
  pointer-events: none;
  width: 0;
  height: 0;
}
</style>
