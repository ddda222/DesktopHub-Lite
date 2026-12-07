<script setup lang="ts">
/**
 * LiquidGlassLens — 流晶主题主角机关 #1（Travel 透镜滑行）
 *
 * 直连上游 `engine.ts` WebGL2 共享引擎与 `dom-snapshot.ts`，实现：
 * - 横向（dock / dual 导航条、设置页 SegmentedControl）与纵向 Y 轴（rail 左侧 36px 竖轨）双向透镜滑行；
 * - 静止为克制冰晶背板，切换瞬间隆起为清透放大透镜，沿弹簧物理掠过沿途选项并折射放大文字/图标，落位自然收实；
 * - 紧凑安全裁切：TRAVEL_H 收敛至 +16%~+18%（tightPack 75% 缩放下 <= +9%），严防撞破 28px/22px 顶栏槽被 Win32 HRGN 裁切；
 * - 仅在 `crystal` 主题激活且未开启减弱动效时挂载 WebGL2 视图，退出或卸载立即 `engine.remove(view)`。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'
import { drawAround } from '@/lib/liquidGlass/vendor/dom-snapshot'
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
import { isGlassReducedMotion } from '@/lib/liquidGlass/lifecycle'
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
    /** 当前选中值（变化时触发透镜滑行）；为 null 时不显示高亮透镜。 */
    value: string | number | null | undefined
    /** 滑行轴向：horizontal 用于横向栏与分段器，vertical 用于 36px 左侧竖轨。 */
    orientation?: 'horizontal' | 'vertical'
    /** 紧凑模式（用于灵动岛 28px 顶栏槽与 36px 竖轨，进一步收紧外扩余量）。 */
    compact?: boolean
    /** 75% 低缩放紧打包模式：膨胀幅度收敛至 <= 9%，杜绝 HRGN 裁切。 */
    tightPack?: boolean
    /** 显式禁用 WebGL2 透镜渲染。 */
    disabled?: boolean
    /** 选项元素选择器。 */
    itemSelector?: string
    /** 静态高亮背板选择器（透镜静止时由其承接展示）。 */
    highlightSelector?: string
  }>(),
  {
    orientation: 'horizontal',
    compact: false,
    tightPack: false,
    disabled: false,
    itemSelector: '[role="radio"], [role="tab"], button, .seg-item',
    highlightSelector: '[data-glass-highlight], .seg-thumb',
  },
)

const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')
const isCrystal = useCrystalThemeActive()
const reducedMotion = useGlassReducedMotion()
const enabled = computed(() => isCrystal.value && !reducedMotion.value && !props.disabled)

const OPTION_UNITS = 80
const OPTICS = (OPTION_UNITS * 1.2) / 120
const HOLD_MS = 100
const GRACE_MS = 80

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
    if (el instanceof HTMLCanvasElement || el.hasAttribute('data-glass-highlight') || el.classList.contains('seg-thumb') || el.classList.contains('dock-slider') || el.classList.contains('dual-seg-thumb')) {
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
    if (st.display !== 'contents' && r.width > 1 && r.height > 1) {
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
    return props.tightPack ? 0.06 : 0.1
  }
  const travelH = () => {
    if (props.tightPack) return 0.09
    if (props.compact) return 0.16
    return 0.18
  }

  let target: LensBox | null = null
  let active = false
  let pressed = false
  let finger = -1
  let byKey = false
  let dragX: number | null = null
  let dragY: number | null = null
  let apart = false
  let leaving = false
  let holdTimer = 0
  let graceTimer = 0
  let color: Rgb = [0.49, 0.83, 0.99]
  let surface: Rgb = [0.05, 0.08, 0.12]
  let track: Rgb = [0.04, 0.06, 0.1]
  let selectedColor = '#f2f7fc'
  let wasTraveling = false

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
  const bud: Spring = { x: 1, v: 0 }

  const place = (b: LensBox) => {
    mx.x = b.x
    my.x = b.y
    mw.x = b.w
    mh.x = b.h
    mr.x = b.r ?? Math.min(b.w, b.h) / 2
    mx.v = my.v = mw.v = mh.v = mr.v = 0
  }

  const getOptionBoxes = () => {
    const a = root.getBoundingClientRect()
    return [...root.querySelectorAll<HTMLElement>(props.itemSelector)]
      .filter((el) => el.offsetWidth >= 2 && el.offsetHeight >= 2)
      .map((el) => {
        const b = el.getBoundingClientRect()
        return {
          el,
          x: b.left - a.left + b.width / 2,
          y: b.top - a.top + b.height / 2,
          w: b.width,
          h: b.height,
        }
      })
  }

  const nearestOption = (x: number, y: number) => {
    let best: ReturnType<typeof getOptionBoxes>[number] | null = null
    let bestDist = Infinity
    const isVert = vertical()
    for (const opt of getOptionBoxes()) {
      const dist = isVert
        ? Math.abs(opt.y - y) + Math.abs(opt.x - x) * 4
        : Math.abs(opt.x - x) + Math.abs(opt.y - y) * 4
      if (dist < bestDist) {
        bestDist = dist
        best = opt
      }
    }
    return best
  }

  const stop = () => {
    active = false
    press.x = press.v = 0
    apart = leaving = false
    bud.x = 1
    bud.v = 0
    if (target) place(target)
    delete root.dataset.glassMoving
    delete root.dataset.glassTraveling
    view.dirty = true
  }

  const start = () => {
    if (active || !target) return
    place(target)
    active = true
  }

  const view: GlassView = {
    canvas,
    ctx,
    dirty: false,
    visible: true,
    step: (dt, still) => {
      if (!active || !target) return false
      if (still) {
        stop()
        return false
      }
      let goal: LensBox = target
      if (dragX !== null || dragY !== null) {
        const all = getOptionBoxes()
        const cx = dragX ?? mx.x
        const cy = dragY ?? my.x
        const near = nearestOption(cx, cy)
        if (near && all.length) {
          if (vertical()) {
            const ys = all.map((o) => o.y)
            goal = { x: near.x, y: clamp(cy, Math.min(...ys), Math.max(...ys)), w: near.w, h: near.h, r: target.r }
          } else {
            const xs = all.map((o) => o.x)
            goal = { x: clamp(cx, Math.min(...xs), Math.max(...xs)), y: near.y, w: near.w, h: near.h, r: target.r }
          }
        }
      } else if (apart) {
        goal = { x: mx.x, y: my.x, w: mw.x, h: mh.x, r: target.r }
      }
      const spring = dragX !== null || dragY !== null ? SPRINGS.drag : SPRINGS.slide
      const a = stepSpring(mx, goal.x, spring, dt)
      const b = stepSpring(my, goal.y, spring, dt)
      const c = stepSpring(mw, goal.w, spring, dt)
      const d = stepSpring(mh, goal.h, spring, dt)
      const f = goal.r !== null && stepSpring(mr, goal.r, spring, dt)
      const span = vertical() ? target.h : target.w
      const traveling = dragX === null && dragY === null && Math.hypot(mx.x - goal.x, my.x - goal.y) > span * 0.06
      if (wasTraveling && !traveling && !pressed && !apart && !leaving) engine.light(view, { brief: true })
      wasTraveling = traveling
      const open = pressed || traveling || apart
      if (!open || leaving) delete root.dataset.glassTraveling
      else if ('glassMoving' in root.dataset) root.dataset.glassTraveling = ''
      const e = stepSpring(press, open ? 1 : 0, SPRINGS.press, dt)
      const g = stepSpring(bud, leaving ? 0 : 1, SPRINGS.press, dt)
      if (leaving && bud.x < 0.02) {
        stop()
        return false
      }
      const moving = a || b || c || d || e || f || g
      if (!moving && !pressed && !apart && !engine.lit(view)) stop()
      return moving
    },
    lens: () => {
      if (!active || !target) return null
      const s = clamp(bud.x, 0, 1.12)
      if (s < 0.02) return null
      const p = clamp(press.x, -0.1, 1.12)
      const pc = clamp(press.x)
      const frost = 1 - pc
      // 严格约束紧凑槽外扩，防止灵动岛顶栏或 36px 竖轨越界触发 HRGN 裁切
      const padX = props.compact ? (vertical() ? 4 : 8) : 12
      const tall = Math.max(target.h, mh.x)
      const padTop = props.compact ? Math.round(tall * 0.18 + 3) : Math.round(tall * 0.24 + 5)
      const padBottom = props.compact ? Math.round(tall * 0.36 + 4) : Math.round(tall * 0.72 + 6)
      const box = root.getBoundingClientRect()
      const unit = (Math.max(12, mh.x) / OPTION_UNITS) * s
      const swellH = 1 + travelH() * p
      const swellW = 1 + travelW() * p
      const hx = (mw.x / 2) * swellW * s
      const hy = (mh.x / 2) * swellH * s
      const bevel = lerp(OPTION_UNITS * 0.42, 62 * OPTICS, pc)
      const pill = target.r === null
      const radius = pill ? 999 : Math.min(mr.x * swellH * s, hx, hy)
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
        shadow: 0.11 * lerp(0.55, 1, pc),
        shadowSoftness: 28 * OPTICS * lerp(0.6, 1, pc),
        shadowOffset: 16 * OPTICS * lerp(0.5, 1, pc),
        strength: pc,
        color,
        surface,
        edgeClear: 0,
        refraction: {
          paint: (back, front) => {
            back.translate(padX, padTop)
            front.translate(padX, padTop)
            paintOptions(back, front, root, selectedColor, through, () => {
              view.dirty = true
              engine.wake()
            })
          },
          refract: lerp(6, 32, pc) * OPTICS * lerp(0.06, 1, pc),
          magnify: 0.1 * pc,
          dispersion: 0.11 * pc,
          blurCenter: lerp(0.35, 3.6, frost),
          blurEdge: lerp(2.0, 3.6, frost),
          frost,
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
      if (!active || 'glassMoving' in root.dataset) return
      root.dataset.glassMoving = ''
      root.dataset.glassTraveling = ''
    },
    lost: () => {
      clearTimeout(holdTimer)
      clearTimeout(graceTimer)
      pressed = false
      finger = -1
      dragX = dragY = null
      stop()
    },
  }

  const measure = (): LensBox | null => {
    const hl = root.querySelector<HTMLElement>(props.highlightSelector)
    let el: HTMLElement | null = null
    let radiusEl: HTMLElement | null = null
    if (hl) {
      el = hl.matches(props.itemSelector) ? hl : hl.parentElement
      radiusEl = hl
    } else {
      el = root.querySelector<HTMLElement>('.selected, .is-on, [aria-selected="true"], [aria-checked="true"]')
      radiusEl = el
    }
    if (!el || !radiusEl) return null
    const a = root.getBoundingClientRect()
    const b = el.getBoundingClientRect()
    if (b.width < 2 || b.height < 2) return null
    const hlBg = getComputedStyle(radiusEl).backgroundColor
    const c = engine.resolveColor(isColorVisible(hlBg) ? hlBg : 'rgba(125, 211, 252, 0.24)')
    color = [c[0], c[1], c[2]]
    const s = engine.resolveColor(surfaceColorOf(root.parentElement))
    surface = [s[0], s[1], s[2]]
    const t = engine.resolveColor(getComputedStyle(root).backgroundColor)
    track = [lerp(s[0], t[0], t[3]), lerp(s[1], t[1], t[3]), lerp(s[2], t[2], t[3])]
    const st = getComputedStyle(el)
    if (!active) selectedColor = st.color
    let r = cornerOf(radiusEl, b.width, b.height)
    if (st.overflowX !== 'visible' || st.overflowY !== 'visible') r = Math.max(r, cornerOf(el, b.width, b.height))
    return {
      x: b.left - a.left + b.width / 2,
      y: b.top - a.top + b.height / 2,
      w: b.width,
      h: b.height,
      r: r >= Math.min(b.width, b.height) / 2 - 0.5 ? null : r,
    }
  }

  const sync = (slide: boolean) => {
    const keepColor = selectedColor
    const old = target
    const next = measure()
    const same =
      !!next &&
      !!old &&
      Math.abs(next.x - old.x) < 0.5 &&
      Math.abs(next.y - old.y) < 0.5 &&
      Math.abs(next.w - old.w) < 0.5 &&
      Math.abs(next.h - old.h) < 0.5 &&
      next.r === old.r
    if (same) return
    if (apart) {
      apart = leaving = false
      clearTimeout(graceTimer)
    }
    if (!slide || byKey || !next || !old || !view.visible || isGlassReducedMotion()) {
      target = next
      if (active && !pressed) stop()
      return
    }
    selectedColor = keepColor
    start()
    target = next
    engine.wake()
  }

  syncFn = sync
  sync(false)

  let downX = 0
  let downY = 0
  let moved = false
  const localPos = (e: PointerEvent) => {
    const rect = root.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }
  const appear = () => {
    holdTimer = 0
    if (!pressed || active || !target || !view.visible) return
    const cx = dragX ?? downX
    const cy = dragY ?? downY
    const near = nearestOption(cx, cy)
    if (!near) return
    const all = getOptionBoxes()
    if (vertical()) {
      const ys = all.map((o) => o.y)
      place({ x: near.x, y: clamp(cy, Math.min(...ys), Math.max(...ys)), w: near.w, h: near.h, r: target.r })
    } else {
      const xs = all.map((o) => o.x)
      place({ x: clamp(cx, Math.min(...xs), Math.max(...xs)), y: near.y, w: near.w, h: near.h, r: target.r })
    }
    bud.x = bud.v = 0
    press.x = 1
    press.v = 0
    apart = active = true
    dragX = cx
    dragY = cy
    engine.wake()
  }
  const leave = () => {
    graceTimer = 0
    if (!apart || pressed) return
    leaving = true
    engine.wake()
  }
  const onMove = (e: PointerEvent) => {
    if (e.pointerId !== finger) return
    const pos = localPos(e)
    const delta = vertical() ? Math.abs(pos.y - downY) : Math.abs(pos.x - downX)
    if (!moved && delta < 4) return
    moved = true
    dragX = pos.x
    dragY = pos.y
    if (holdTimer) {
      clearTimeout(holdTimer)
      appear()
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
      const near = nearestOption(dragX ?? mx.x, dragY ?? my.x)
      if (near && !near.el.classList.contains('selected') && !near.el.classList.contains('is-on')) {
        near.el.click()
      } else {
        apart = false
      }
    }
    if (apart) {
      if (e.type === 'pointercancel') leave()
      else graceTimer = window.setTimeout(leave, GRACE_MS)
    }
    dragX = dragY = null
    engine.wake()
  }
  const onDown = (e: PointerEvent) => {
    byKey = false
    if (e.button !== 0 || finger !== -1 || isGlassReducedMotion() || !target || !view.visible) return
    const option = e.target instanceof Element ? e.target.closest<HTMLElement>(props.itemSelector) : null
    if (!option || !root.contains(option)) return
    clearTimeout(holdTimer)
    clearTimeout(graceTimer)
    if (leaving) stop()
    pressed = true
    finger = e.pointerId
    moved = false
    const pos = localPos(e)
    downX = pos.x
    downY = pos.y
    const isCurrent =
      option.classList.contains('selected') ||
      option.classList.contains('is-on') ||
      option.getAttribute('aria-selected') === 'true' ||
      option.getAttribute('aria-checked') === 'true' ||
      !!option.querySelector(props.highlightSelector)
    if (!active && !isCurrent && !option.matches(':disabled, [aria-disabled="true"], [data-disabled]')) {
      holdTimer = window.setTimeout(appear, HOLD_MS)
    } else {
      start()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    engine.wake()
  }
  const onKey = () => {
    byKey = true
  }

  root.addEventListener('pointerdown', onDown)
  root.addEventListener('keydown', onKey, { capture: true })
  const io = new IntersectionObserver(([entry]) => {
    view.visible = entry.isIntersecting
  })
  io.observe(root)
  const ro = new ResizeObserver(() => {
    if (!active) sync(false)
  })
  ro.observe(root)
  engine.add(view)

  teardown = () => {
    engine.remove(view)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    io.disconnect()
    ro.disconnect()
    root.removeEventListener('pointerdown', onDown)
    root.removeEventListener('keydown', onKey, { capture: true })
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onUp)
    clearTimeout(holdTimer)
    clearTimeout(graceTimer)
    syncFn = null
    delete root.dataset.glassMoving
    delete root.dataset.glassTraveling
  }
}

function unmountLens() {
  if (teardown) {
    teardown()
    teardown = null
  }
}

watch(enabled, (on) => {
  if (on) void nextTick(mountLens)
  else unmountLens()
})

watch(
  () => props.value,
  () => {
    if (!enabled.value) return
    void nextTick(() => {
      syncFn?.(true)
    })
  },
)

onMounted(() => {
  if (enabled.value) void nextTick(mountLens)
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
