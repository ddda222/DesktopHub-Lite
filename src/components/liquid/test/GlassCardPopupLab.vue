<script setup lang="ts">
/**
 * GlassCardPopupLab — 官网 `GlassCard` / `GlassSelect(stretch)` / `GlassMenu(grow)` 原味物理对比试验台。
 *
 * 严格使用官网 `glass-card.tsx`、`glass-select.tsx`、`glass-menu.tsx`、`glass-popup.tsx` 原始物理常数：
 * 1. GlassCard：radial 边缘折射 (0.065, bendDepth 0.7, bendCurve 12) + 3px 32-tap 螺旋磨砂 + 1.5x 饱和度；
 * 2. GlassSelect (stretch)：GOOEY 常数 + uBlob / uBlobNeck 缩颈拉断分裂 + 展开帧录制与倒带吸回；
 * 3. GlassMenu (grow)：MENU 常数单轮廓单弹簧倾泻生长（lead 1.6 / follow 1.4 / round 0.34），支持半途打断掉头；
 * 全部共享全局唯一 WebGL2 上下文（`getGlassEngine()`），静止 0% GPU 休眠。
 */
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import LiquidGlassCard from '../LiquidGlassCard.vue'
import { drawAround, drawDom } from '@/lib/liquidGlass/vendor/dom-snapshot'
import {
  DESIGN_HEIGHT,
  GOOEY,
  MENU,
  QUICK,
  clamp,
  getGlassEngine,
  lerp,
  rgbCss,
  smooth,
  stepSpring,
  surfaceColorOf,
  type GlassLens,
  type GlassTempo,
  type GlassView,
  type Rgb,
  type Spring,
} from '@/lib/liquidGlass/vendor/engine'
import { acquireGlassTestLab, releaseGlassTestLab } from '@/lib/liquidGlass/lifecycle'
import { glassOptics } from '@/lib/liquidGlass/opticsConfig'

const props = withDefaults(
  defineProps<{
    appearance?: 'light' | 'dark'
  }>(),
  { appearance: 'light' },
)

const tempo = ref<GlassTempo>('default')
const cardVariant = ref<'frosted' | 'clear'>('frosted')

// 01 · GlassSelect (stretch) 状态
const SELECT_OPTIONS = [
  { value: 'floating', label: '悬浮胶囊 · Menu grow' },
  { value: 'notch', label: '贴顶刘海 · Menu grow' },
  { value: 'split', label: '贴顶分层 · Select stretch' },
  { value: 'crystal', label: '流晶光学 · GlassCard' },
] as const
const selectedVal = ref<string>('split')
const selectOpen = ref(false)
const selectMounted = ref(false)
const selectWrapRef = useTemplateRef<HTMLElement>('selectWrap')
const selectTriggerRef = useTemplateRef<HTMLElement>('selectTrigger')
const selectPanelRef = useTemplateRef<HTMLElement>('selectPanel')
const selectCanvasRef = useTemplateRef<HTMLCanvasElement>('selectCanvas')
const selectShadowRef = useTemplateRef<HTMLElement>('selectShadow')
const selectedLabel = computed(
  () => SELECT_OPTIONS.find((o) => o.value === selectedVal.value)?.label ?? '选择形态',
)

// 02 · GlassMenu (grow) 状态
const MENU_ACTIONS = [
  { id: 'pin', label: '置顶保持展开', shortcut: '⌘P' },
  { id: 'ocr', label: '截图识字', shortcut: '⌘O' },
  { id: 'translate', label: '划词翻译', shortcut: '⌘F' },
  { id: 'settings', label: '光学微调', shortcut: '⌘,' },
] as const
const menuOpen = ref(false)
const menuMounted = ref(false)
const lastMenuAction = ref('点击左侧按钮体验单轮廓倾泻生长')
const menuWrapRef = useTemplateRef<HTMLElement>('menuWrap')
const menuTriggerRef = useTemplateRef<HTMLElement>('menuTrigger')
const menuPanelRef = useTemplateRef<HTMLElement>('menuPanel')
const menuCanvasRef = useTemplateRef<HTMLCanvasElement>('menuCanvas')
const menuShadowRef = useTemplateRef<HTMLElement>('menuShadow')

let labHeld = false
let teardownSelect: (() => void) | null = null
let teardownMenu: (() => void) | null = null
let wakeSelect: ((open: boolean) => void) | null = null
let wakeMenu: ((open: boolean) => void) | null = null

const isDark = computed(() => props.appearance === 'dark')

function toggleSelect(): void {
  if (!selectOpen.value) {
    selectMounted.value = true
    selectOpen.value = true
  } else {
    selectOpen.value = false
  }
}

function chooseSelect(val: string): void {
  selectedVal.value = val
  selectOpen.value = false
}

function toggleMenu(): void {
  if (!menuOpen.value) {
    menuMounted.value = true
    menuOpen.value = true
  } else {
    menuOpen.value = false
  }
}

function pickMenu(label: string): void {
  lastMenuAction.value = `已触发：${label}`
  menuOpen.value = false
}

/** 挂载官网原味 GlassSelect (`stretch` 缩颈拉断 + 倒带回放) WebGL2 视图。 */
function mountSelectStretch(): void {
  const wrap = selectWrapRef.value
  const trigger = selectTriggerRef.value
  const canvas = selectCanvasRef.value
  const ctx = canvas?.getContext('2d')
  const engine = getGlassEngine()
  if (!wrap || !trigger || !canvas || !ctx || !engine) return

  const open: Spring = { x: 0, v: 0 }
  const bridge: Spring = { x: 0, v: 0 }
  const recoil: Spring = { x: 0, v: 0 }
  const ATTACH = { omega: 28, zeta: 1 }
  const LET_GO = { omega: 16, zeta: 1 }
  const LIST_OUT = 0.07

  let goal = 0
  let moving = false
  let joined = false
  let wasJoined = false
  let pushed = false
  let snapped = false
  let listOut = 0
  let reveal = 0
  let rec: { t: number; open: number; bridge: number; rc: number; reveal: number; snapped: boolean }[] = []
  let recT = 0
  let rewind: number | null = null
  let surface: Rgb = [0.95, 0.96, 0.98]

  const page = { canvas: document.createElement('canvas'), ctx: null as CanvasRenderingContext2D | null, key: '', stale: true, fill: '' }

  const updateListCss = () => {
    const panel = selectPanelRef.value
    if (!panel) return
    panel.style.setProperty('--lab-out', listOut.toFixed(3))
    panel.style.setProperty('--lab-reveal', reveal.toFixed(3))
    panel.style.setProperty('--lab-gap', String(GOOEY.itemsGap))
    panel.style.setProperty('--lab-fade', String(GOOEY.itemsFade))
  }

  const view: GlassView = {
    canvas,
    ctx,
    dirty: true,
    visible: true,
    button: false,
    pull: false,
    step: (dt, still) => {
      if (still) {
        open.x = goal
        open.v = bridge.x = bridge.v = recoil.x = recoil.v = 0
        listOut = goal
        reveal = goal ? 99 : 0
        updateListCss()
        if (!goal) selectMounted.value = false
        moving = false
        return false
      }
      const isQuick = tempo.value === 'quick'
      const sdt = Math.min(dt, 0.05) * (isQuick ? (goal ? QUICK.stretch.open : QUICK.stretch.close) : 1)

      if (!goal && rewind === null && rec.length > 1 && open.x > 0.005) {
        let i = rec.length - 1
        while (i > 0 && rec[i].open >= 0.995 && rec[i].bridge <= 0.02) i--
        rewind = rec[Math.min(i + 1, rec.length - 1)].t
      }
      if (goal && rewind !== null) {
        const at = rewind
        rec = rec.filter((f) => f.t <= at)
        recT = at
        rewind = null
        open.v = bridge.v = recoil.v = 0
        pushed = open.x > 0.02
      }
      if (rewind !== null) {
        rewind -= sdt * (GOOEY.closeSpeed / Math.max(GOOEY.openSpeed, 0.1))
        listOut = Math.max(0, listOut - dt / LIST_OUT)
        if (rewind <= 0) {
          rewind = null
          rec = []
          open.x = open.v = bridge.x = bridge.v = recoil.x = recoil.v = 0
          pushed = snapped = wasJoined = false
          listOut = 0
          reveal = 0
          updateListCss()
          selectMounted.value = false
          moving = false
          view.dirty = true
          return false
        }
        let j = rec.length - 2
        while (j > 0 && rec[j].t > rewind) j--
        const f0 = rec[j]
        const f1 = rec[j + 1]
        const u = clamp((rewind - f0.t) / Math.max(f1.t - f0.t, 1e-4))
        open.x = lerp(f0.open, f1.open, u)
        bridge.x = lerp(f0.bridge, f1.bridge, u)
        recoil.x = lerp(f0.rc, f1.rc, u)
        reveal = lerp(f0.reveal, f1.reveal, u)
        snapped = f0.snapped
        wasJoined = joined
        updateListCss()
        return true
      }

      const panel = selectPanelRef.value
      const live = !!panel && panel.getBoundingClientRect().height > 4
      const weight = Math.max(GOOEY.weight, 0.1)
      const kick = GOOEY.kick / weight
      const m1 = stepSpring(open, goal, goal ? { omega: GOOEY.openSpeed, zeta: GOOEY.openDamping } : { omega: GOOEY.closeSpeed, zeta: 0.7 }, sdt)
      const attached = live && (goal ? open.x < GOOEY.detachAt : true)
      const m2 = stepSpring(bridge, attached ? 1 : 0, attached || !goal ? ATTACH : snapped ? LET_GO : { omega: GOOEY.snapSpeed, zeta: 1 }, sdt)

      if (goal && !pushed && open.x > 0.02) {
        pushed = true
        recoil.v += kick * 0.5
      }
      if (!goal) pushed = snapped = false
      if (wasJoined && !joined && goal && !snapped) {
        snapped = true
        recoil.v += kick
      }
      if (!wasJoined && joined && !goal) recoil.v += kick * 0.5
      wasJoined = joined
      let m3 = stepSpring(recoil, 0, { omega: GOOEY.recoilSpeed / Math.sqrt(weight), zeta: Math.min(GOOEY.recoilDamping, 0.999) }, sdt)
      if (m3 && Math.abs(recoil.x) < 0.006 && Math.abs(recoil.v) < 0.02) {
        recoil.x = recoil.v = 0
        m3 = false
      }
      if (goal) {
        listOut = 1
        if (open.x > GOOEY.itemsAt) reveal = Math.min(reveal + dt, 99)
      } else {
        listOut = Math.max(0, listOut - dt / LIST_OUT)
        if (!listOut) reveal = 0
      }
      updateListCss()
      const itemsStill = goal ? reveal < SELECT_OPTIONS.length * GOOEY.itemsGap + GOOEY.itemsFade : listOut > 0
      if (!goal && open.x < 0.005) selectMounted.value = false
      moving = m1 || m2 || m3 || itemsStill
      if (goal && moving && rec.length < 1200) {
        recT += sdt
        rec.push({ t: recT, open: open.x, bridge: bridge.x, rc: recoil.x, reveal, snapped })
      }
      return moving
    },
    lens: (refresh): GlassLens | null => {
      const a = trigger.getBoundingClientRect()
      const wRect = wrap.getBoundingClientRect()
      if (a.width < 8 || a.height < 8) return null
      if (refresh || page.stale) {
        const s = engine.resolveColor(surfaceColorOf(wrap.parentElement))
        surface = [s[0], s[1], s[2]]
      }
      const panel = selectPanelRef.value
      const c = panel && selectMounted.value ? panel.getBoundingClientRect() : null
      const y = clamp(open.x, -0.04, 1.08)
      const t = clamp(y)
      const b = clamp(bridge.x, 0, 1.1)
      const rc = Math.round(recoil.x * 128) / 128
      const hold = c ? b * smooth(0, 0.6, t) : 0
      const bodyCx = a.left + a.width / 2
      const bodyCy = a.top + a.height / 2 + GOOEY.triggerSag * hold
      const bodyHx = a.width / 2 - 1.5 * hold + 2.4 * rc
      const bodyHy = a.height / 2 + hold - 1.8 * rc

      let blob: GlassLens['blob']
      let outShadow = 0
      joined = false
      if (c && (open.x > 0.003 || goal === 1)) {
        const edge = a.bottom
        const near = lerp(edge - 6, c.top - GOOEY.neckPull * b, smooth(0, 0.3, t))
        const far = lerp(edge - 1, c.bottom, y)
        const hx = Math.max(16, lerp(a.width * 0.3, c.width / 2, y))
        const hy = Math.max(Math.abs(far - near) / 2, 1)
        outShadow = smooth(0, 48, Math.max(0, far - edge))
        const k = Math.max(GOOEY.neckSoftness * b * smooth(0, 90, Math.max(0, far - edge)), 0.05)
        joined = k > 2 * Math.max(near - (bodyCy + bodyHy), 0)
        const r = Math.min(lerp(20, 34, b), hx, hy)
        const bx = lerp(bodyCx, c.left + c.width / 2, t)
        const by = (near + far) / 2
        if (selectShadowRef.value) {
          selectShadowRef.value.style.left = `${(bx - hx - wRect.left).toFixed(1)}px`
          selectShadowRef.value.style.top = `${(by - hy - wRect.top).toFixed(1)}px`
          selectShadowRef.value.style.width = `${(hx * 2).toFixed(1)}px`
          selectShadowRef.value.style.height = `${(hy * 2).toFixed(1)}px`
          selectShadowRef.value.style.borderRadius = `${r.toFixed(1)}px`
          selectShadowRef.value.style.opacity = outShadow.toFixed(3)
        }
        blob = {
          x: bx - bodyCx,
          y: by - bodyCy,
          hx,
          hy,
          r,
          k,
          neck: { x: 0, w: Math.max(24, a.width * lerp(0.2, 0.6, clamp(b))) },
          material: {
            frost: isDark.value ? 0.6 : 0.72,
            blur: 8.5,
            bendCurve: 12,
            bendDepth: 0.7,
            borderAlpha: isDark.value ? 0.65 : 0.14,
            borderWidth: 0.6,
            color: isDark.value ? [0, 0, 0] : [1, 1, 1],
            saturation: 1.5,
            borderShade: isDark.value ? 1 : 0,
          },
        }
      } else if (selectShadowRef.value) {
        selectShadowRef.value.style.opacity = '0'
      }

      const pad = 22
      const L = Math.floor(Math.min(a.left, c ? c.left : a.left) - pad)
      const T = Math.floor(a.top - pad)
      const R = Math.ceil(Math.max(a.right, c ? c.right : a.right) + pad)
      const B = Math.ceil(Math.max(a.bottom, c ? c.bottom : a.bottom) + 34)
      const W = Math.max(32, R - L)
      const H = Math.max(32, B - T)

      const tintRgb: Rgb = isDark.value ? [0.1, 0.12, 0.16] : [1, 1, 1]
      return {
        left: L - wRect.left,
        top: T - wRect.top,
        width: W,
        height: H,
        unit: a.height / DESIGN_HEIGHT,
        cx: bodyCx - L,
        cy: bodyCy - T,
        hx: bodyHx,
        hy: bodyHy,
        radius: 999,
        bodyX: 0,
        blob,
        bevel: DESIGN_HEIGHT * 0.42,
        shadow: 0.08,
        shadowSoftness: 24,
        shadowOffset: 14,
        strength: 0.78,
        color: tintRgb,
        surface,
        edgeClear: 0.2,
        border: [1, 1, 1],
        borderAlpha: isDark.value ? 0.45 : 0.85,
        borderWidth: 0.9,
        cursorLight: false,
        pointerLight: true,
        tune: {
          bendCurve: 8,
          bendDepth: 0.75,
          saturation: 1.5,
          frostEdge: 1.12,
          mirror: clamp(glassOptics.mirror, 0, 2) * 0.65,
        },
        reflection: {
          height: a.height,
          paint: (around, reach) => {
            drawAround(around, document.body, { left: L, top: T, width: W, height: H }, reach, {
              skip: (el) => el === wrap || wrap.contains(el) || el.hasAttribute('data-glass-skip'),
              onStale: () => {
                page.stale = true
                view.dirty = true
                engine.wake()
              },
            })
          },
        },
        refraction: {
          paint: (back) => {
            const fill = rgbCss(surface)
            const recoloured = fill !== page.fill
            page.fill = fill
            back.fillStyle = fill
            back.fillRect(0, 0, W, H)
            const target = back.canvas
            const key = `${target.width}:${target.height}:${L}:${T}`
            if (!page.ctx) page.ctx = page.canvas.getContext('2d')
            const again = !!page.ctx && (page.stale || key !== page.key)
            if (page.ctx && again) {
              page.stale = false
              page.key = key
              page.canvas.width = target.width
              page.canvas.height = target.height
              page.ctx.setTransform(1, 0, 0, 1, 0, 0)
              page.ctx.clearRect(0, 0, target.width, target.height)
              page.ctx.setTransform(back.getTransform())
              drawDom(page.ctx, document.body, {
                origin: { left: L, top: T },
                region: { left: L, top: T, right: L + W, bottom: T + H },
                skip: (el) => el === wrap || wrap.contains(el) || el.hasAttribute('data-glass-skip'),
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
            return again || recoloured
          },
          refract: clamp(glassOptics.refract * 1.6, 8, 52),
          magnify: 0,
          dispersion: clamp(glassOptics.dispersion * 0.6, 0, 0.25),
          blurCenter: 0.3,
          blurEdge: 2.0,
          frost: isDark.value ? 0.56 : 0.64,
          blur: 2.5,
          blurMix: 0.89,
        },
        screenX: bodyCx,
        screenY: bodyCy,
      }
    },
    lost: () => {
      selectMounted.value = false
    },
  }

  engine.add(view)
  wakeSelect = (isOpenGoal: boolean) => {
    goal = isOpenGoal ? 1 : 0
    if (isOpenGoal && open.x < 0.01) {
      rec = []
      recT = 0
      rewind = null
      page.stale = true
    }
    view.dirty = true
    engine.wake()
  }
  teardownSelect = () => {
    wakeSelect = null
    engine.remove(view)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
  }
}

/** 挂载官网原味 GlassMenu (`grow` 单轮廓单弹簧倾泻生长) WebGL2 视图。 */
function mountMenuGrow(): void {
  const wrap = menuWrapRef.value
  const trigger = menuTriggerRef.value
  const canvas = menuCanvasRef.value
  const ctx = canvas?.getContext('2d')
  const engine = getGlassEngine()
  if (!wrap || !trigger || !canvas || !ctx || !engine) return

  const open: Spring = { x: 0, v: 0 }
  let goal = 0
  let out = 0
  let surface: Rgb = [0.95, 0.96, 0.98]
  const page = { canvas: document.createElement('canvas'), ctx: null as CanvasRenderingContext2D | null, key: '', stale: true, fill: '' }

  const view: GlassView = {
    canvas,
    ctx,
    dirty: true,
    visible: true,
    button: false,
    pull: false,
    step: (dt, still) => {
      if (still) {
        open.x = goal
        open.v = 0
        out = goal
        if (!goal) menuMounted.value = false
        return false
      }
      const isQuick = tempo.value === 'quick'
      const spring = goal
        ? { omega: (2 * Math.PI) / Math.max(isQuick ? QUICK.menu.open : MENU.open, 0.05), zeta: 1 - clamp(MENU.openBounce, 0, 0.95) }
        : { omega: (2 * Math.PI) / Math.max(isQuick ? QUICK.menu.close : MENU.close, 0.05), zeta: 1 - clamp(MENU.closeBounce, 0, 0.95) }
      const moving = stepSpring(open, goal, spring, Math.min(dt, 0.05))
      const follows = smooth(MENU.contentFrom, MENU.contentTo, clamp(open.x))
      out = !goal ? Math.min(follows, Math.max(0, out - dt / MENU.closeFade)) : follows
      if (!goal && open.x <= 0.012 && Math.abs(open.v) <= 0.15) {
        open.x = open.v = 0
        out = 0
        menuMounted.value = false
        view.dirty = true
        return false
      }
      return moving
    },
    lens: (refresh): GlassLens | null => {
      const a = trigger.getBoundingClientRect()
      const wRect = wrap.getBoundingClientRect()
      if (a.width < 8 || a.height < 8) return null
      if (refresh || page.stale) {
        const s = engine.resolveColor(surfaceColorOf(wrap.parentElement))
        surface = [s[0], s[1], s[2]]
      }
      const panel = menuPanelRef.value
      const c = panel && menuMounted.value ? panel.getBoundingClientRect() : null
      const p = open.x
      const far = clamp(p)
      const ease = (leads: boolean) => (p >= 1 ? p : leads ? 1 - (1 - Math.max(p, 0)) ** MENU.lead : Math.max(p, 0) ** MENU.follow)

      let cx = a.left + a.width / 2
      let cy = a.top + a.height / 2
      let hx = a.width / 2
      let hy = a.height / 2
      let r = Math.min(hx, hy)

      if (c && (p > 0.002 || goal === 1)) {
        const py = ease(true)
        const px = ease(false)
        hx = Math.max(lerp(a.width / 2, c.width / 2, px), 2)
        hy = Math.max(lerp(a.height / 2, c.height / 2, py), 2)
        cx = lerp(a.left + a.width / 2, c.left + c.width / 2, px)
        cy = lerp(a.top + a.height / 2, c.top + c.height / 2, py)
        const half = Math.min(hx, hy)
        const own = lerp(Math.min(a.width, a.height) / 2, Math.min(20, half), far)
        const round = Math.min(half, Math.max(own, 2 * MENU.round * half))
        r = Math.min(half, lerp(own, round, 1 - smooth(MENU.roundFrom, MENU.roundUntil, far)))
      }

      // 同步按钮文字柔焦淡出与菜单项顺着玻璃轮廓裁剪显现（对齐 glass-popup.tsx:768-787）
      const away = c ? smooth(MENU.labelFrom, MENU.labelTo, far) : 0
      const trigLabel = trigger.querySelector<HTMLElement>('.lab-menu-trigger-label')
      if (trigLabel) {
        trigLabel.style.opacity = (1 - away).toFixed(3)
        trigLabel.style.filter = away > 0.05 ? `blur(${(MENU.labelBlur * away).toFixed(1)}px)` : ''
      }
      if (panel) {
        panel.style.opacity = out.toFixed(3)
        const blur = out > 0 && out < 0.99 ? MENU.contentBlur * (1 - out) : 0
        panel.style.filter = blur >= 0.8 ? `blur(${blur.toFixed(1)}px)` : ''
      }
      if (menuShadowRef.value) {
        menuShadowRef.value.style.left = `${(cx - hx - wRect.left).toFixed(1)}px`
        menuShadowRef.value.style.top = `${(cy - hy - wRect.top).toFixed(1)}px`
        menuShadowRef.value.style.width = `${(hx * 2).toFixed(1)}px`
        menuShadowRef.value.style.height = `${(hy * 2).toFixed(1)}px`
        menuShadowRef.value.style.borderRadius = `${r.toFixed(1)}px`
        menuShadowRef.value.style.opacity = smooth(0, 0.35, far).toFixed(3)
      }

      const card = smooth(MENU.frostFrom, MENU.frostTo, far)
      const pad = 22
      const L = Math.floor(Math.min(a.left, c ? c.left : a.left, cx - hx) - pad)
      const T = Math.floor(Math.min(a.top, cy - hy) - pad)
      const R = Math.ceil(Math.max(a.right, c ? c.right : a.right, cx + hx) + pad)
      const B = Math.ceil(Math.max(a.bottom, c ? c.bottom : a.bottom, cy + hy) + 34)
      const W = Math.max(32, R - L)
      const H = Math.max(32, B - T)
      const tintRgb: Rgb = isDark.value ? [0.1, 0.12, 0.16] : [1, 1, 1]

      return {
        left: L - wRect.left,
        top: T - wRect.top,
        width: W,
        height: H,
        unit: a.height / DESIGN_HEIGHT,
        cx: cx - L,
        cy: cy - T,
        hx,
        hy,
        radius: r,
        bodyX: 0,
        bevel: DESIGN_HEIGHT * 0.42,
        shadow: 0.08 * (1 - card),
        shadowSoftness: 24,
        shadowOffset: 14,
        strength: lerp(0.85, 0.25, card),
        color: tintRgb,
        surface,
        edgeClear: 0.2,
        border: [1, 1, 1],
        borderAlpha: isDark.value ? 0.55 : 0.82,
        borderWidth: 0.9,
        outline: { color: [15 / 255, 23 / 255, 42 / 255], alpha: isDark.value ? 0.25 : 0.1, width: 0.8 },
        cursorLight: false,
        pointerLight: true,
        tune: {
          bendCurve: lerp(2.2, 12, card),
          bendDepth: lerp(0.9, 0.7, card),
          saturation: lerp(1.15, 1.5, card),
          frostEdge: 1.12,
          mirror: clamp(glassOptics.mirror, 0, 2) * 0.65,
        },
        refraction: {
          paint: (back) => {
            const fill = rgbCss(surface)
            const recoloured = fill !== page.fill
            page.fill = fill
            back.fillStyle = fill
            back.fillRect(0, 0, W, H)
            const target = back.canvas
            const key = `${target.width}:${target.height}:${L}:${T}`
            if (!page.ctx) page.ctx = page.canvas.getContext('2d')
            const again = !!page.ctx && (page.stale || key !== page.key)
            if (page.ctx && again) {
              page.stale = false
              page.key = key
              page.canvas.width = target.width
              page.canvas.height = target.height
              page.ctx.setTransform(1, 0, 0, 1, 0, 0)
              page.ctx.clearRect(0, 0, target.width, target.height)
              page.ctx.setTransform(back.getTransform())
              drawDom(page.ctx, document.body, {
                origin: { left: L, top: T },
                region: { left: L, top: T, right: L + W, bottom: T + H },
                skip: (el) => el === wrap || wrap.contains(el) || el.hasAttribute('data-glass-skip'),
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
            return again || recoloured
          },
          refract: clamp(glassOptics.refract * 1.6, 8, 52),
          magnify: 0,
          dispersion: lerp(clamp(glassOptics.dispersion * 0.6, 0, 0.25), 0, card),
          blurCenter: 0.3,
          blurEdge: 2.0,
          frost: lerp(isDark.value ? 0.56 : 0.64, isDark.value ? 0.62 : 0.78, card),
          blur: lerp(2, 8.5, card),
          blurMix: 0.9,
        },
        screenX: cx,
        screenY: cy,
      }
    },
    lost: () => {
      menuMounted.value = false
    },
  }

  engine.add(view)
  wakeMenu = (isOpenGoal: boolean) => {
    goal = isOpenGoal ? 1 : 0
    if (isOpenGoal) page.stale = true
    view.dirty = true
    engine.wake()
  }
  teardownMenu = () => {
    wakeMenu = null
    engine.remove(view)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
  }
}

watch(selectOpen, (next) => {
  wakeSelect?.(next)
}, { flush: 'post' })

watch(menuOpen, (next) => {
  wakeMenu?.(next)
}, { flush: 'post' })

onMounted(() => {
  acquireGlassTestLab()
  labHeld = true
  mountSelectStretch()
  mountMenuGrow()
})

onBeforeUnmount(() => {
  teardownSelect?.()
  teardownMenu?.()
  if (labHeld) {
    releaseGlassTestLab()
    labHeld = false
  }
})
</script>

<template>
  <div class="lab-popup-compare" :class="{ 'is-dark': isDark }">
    <div class="lab-compare-head">
      <div class="lab-compare-hint">
        同步官网 <code>GlassCard</code> / <code>GlassSelect (stretch)</code> / <code>GlassMenu (grow)</code> 物理常数，与顶部「流晶」灵动岛三形态同源对照
      </div>
      <div class="lab-tempo-pills" role="group" aria-label="官网弹层物理节奏">
        <button
          type="button"
          class="lab-pill-btn"
          :class="{ 'is-active': tempo === 'default' }"
          @click="tempo = 'default'"
        >
          官网原味 (default)
        </button>
        <button
          type="button"
          class="lab-pill-btn"
          :class="{ 'is-active': tempo === 'quick' }"
          @click="tempo = 'quick'"
        >
          利落快节 (quick)
        </button>
      </div>
    </div>

    <div class="lab-compare-grid">
      <!-- 列 1：原味 GlassCard -->
      <div class="lab-col">
        <div class="lab-col-head">
          <span class="lab-col-title">GlassCard · 径向折光卡</span>
          <div class="lab-mini-switch">
            <button type="button" :class="{ 'is-active': cardVariant === 'frosted' }" @click="cardVariant = 'frosted'">磨砂</button>
            <button type="button" :class="{ 'is-active': cardVariant === 'clear' }" @click="cardVariant = 'clear'">清透</button>
          </div>
        </div>
        <div class="lab-card-stage">
          <div class="lab-stage-decor" aria-hidden="true">
            <span class="decor-orb orb-a" />
            <span class="decor-orb orb-b" />
            <span class="decor-stripe" />
          </div>
          <LiquidGlassCard
            force-enable
            :tone="appearance"
            :tint="cardVariant === 'frosted' ? (isDark ? 0.62 : 0.82) : (isDark ? 0.36 : 0.42)"
            :blur="cardVariant === 'frosted' ? 3 : 0"
            class="lab-demo-card"
          >
            <div class="lab-card-body">
              <span class="lab-card-kicker">RADIAL · 32-TAP · 1.5× SAT</span>
              <strong>流晶玻璃物理卡</strong>
              <p>边缘 6.5% 径向折射收敛，中央文字高对比锐利，静止自动停帧 0% GPU。</p>
            </div>
          </LiquidGlassCard>
        </div>
      </div>

      <!-- 列 2：原味 GlassSelect (stretch 缩颈拉断) -->
      <div class="lab-col">
        <div class="lab-col-head">
          <span class="lab-col-title">GlassSelect · stretch 缩颈拉断</span>
          <span class="lab-col-tag">对应「贴顶分层」</span>
        </div>
        <div ref="selectWrap" class="lab-popup-stage">
          <canvas ref="selectCanvas" class="lab-popup-canvas" aria-hidden="true" />
          <span ref="selectShadow" class="lab-popup-shadow" aria-hidden="true" />
          <button
            ref="selectTrigger"
            type="button"
            class="lab-glass-trigger"
            :aria-expanded="selectOpen"
            @click="toggleSelect"
          >
            <span>{{ selectedLabel }}</span>
            <span class="lab-caret" :class="{ 'is-open': selectOpen }">▾</span>
          </button>
          <div
            v-if="selectMounted"
            ref="selectPanel"
            class="lab-select-panel"
            :class="{ 'is-open': selectOpen }"
            role="listbox"
          >
            <button
              v-for="(opt, idx) in SELECT_OPTIONS"
              :key="opt.value"
              type="button"
              role="option"
              class="lab-select-item"
              :class="{ 'is-selected': selectedVal === opt.value }"
              :style="{ '--lab-i': idx }"
              @click="chooseSelect(opt.value)"
            >
              <span>{{ opt.label }}</span>
              <span v-if="selectedVal === opt.value" class="lab-check">✓</span>
            </button>
          </div>
        </div>
      </div>

      <!-- 列 3：原味 GlassMenu (grow 单轮廓单弹簧倾泻生长) -->
      <div class="lab-col">
        <div class="lab-col-head">
          <span class="lab-col-title">GlassMenu · grow 倾泻生长</span>
          <span class="lab-col-tag">对应「悬浮 / 刘海」</span>
        </div>
        <div ref="menuWrap" class="lab-popup-stage">
          <canvas ref="menuCanvas" class="lab-popup-canvas" aria-hidden="true" />
          <span ref="menuShadow" class="lab-popup-shadow" aria-hidden="true" />
          <button
            ref="menuTrigger"
            type="button"
            class="lab-glass-trigger is-compact"
            :aria-expanded="menuOpen"
            @click="toggleMenu"
          >
            <span class="lab-menu-trigger-label">快捷操作 ▾</span>
          </button>
          <div
            v-if="menuMounted"
            ref="menuPanel"
            class="lab-menu-panel"
            :class="{ 'is-open': menuOpen }"
            role="menu"
          >
            <button
              v-for="item in MENU_ACTIONS"
              :key="item.id"
              type="button"
              role="menuitem"
              class="lab-menu-item"
              @click="pickMenu(item.label)"
            >
              <span>{{ item.label }}</span>
              <kbd>{{ item.shortcut }}</kbd>
            </button>
          </div>
          <p class="lab-menu-status">{{ lastMenuAction }}</p>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.lab-popup-compare {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.lab-compare-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.lab-compare-hint {
  font-size: 12px;
  color: var(--text-2);
}

.lab-compare-hint code {
  padding: 1px 5px;
  border-radius: 5px;
  background: rgba(15, 23, 42, 0.06);
  font-size: 11px;
}

.is-dark .lab-compare-hint code {
  background: rgba(255, 255, 255, 0.1);
}

.lab-tempo-pills,
.lab-mini-switch {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.06);
}

.is-dark .lab-tempo-pills,
.is-dark .lab-mini-switch {
  background: rgba(255, 255, 255, 0.09);
}

.lab-pill-btn,
.lab-mini-switch button {
  height: 22px;
  padding: 0 9px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: inherit;
  font-size: 11px;
  opacity: 0.72;
  cursor: pointer;
}

.lab-pill-btn.is-active,
.lab-mini-switch button.is-active {
  background: #ffffff;
  color: #0f172a;
  opacity: 1;
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.1);
}

.lab-compare-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}

@media (max-width: 920px) {
  .lab-compare-grid {
    grid-template-columns: 1fr;
  }
}

.lab-col {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 254px;
  padding: 12px;
  border-radius: 16px;
  border: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(255, 255, 255, 0.34);
}

.is-dark .lab-col {
  border-color: rgba(255, 255, 255, 0.12);
  background: rgba(15, 23, 42, 0.34);
}

.lab-col-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.lab-col-title {
  font-size: 12.5px;
  font-weight: 600;
}

.lab-col-tag {
  font-size: 10.5px;
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(50, 145, 255, 0.12);
  color: #2563eb;
}

.is-dark .lab-col-tag {
  background: rgba(56, 189, 248, 0.18);
  color: #7dd3fc;
}

.lab-card-stage {
  position: relative;
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px 10px;
  border-radius: 12px;
  overflow: hidden;
  background: linear-gradient(135deg, rgba(56, 189, 248, 0.16), rgba(167, 139, 250, 0.16) 52%, rgba(251, 146, 60, 0.14));
}

.lab-stage-decor {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.decor-orb {
  position: absolute;
  border-radius: 50%;
}

.orb-a {
  width: 86px;
  height: 86px;
  top: -12px;
  left: -10px;
  background: radial-gradient(circle, rgba(56, 189, 248, 0.72), transparent 70%);
}

.orb-b {
  width: 96px;
  height: 96px;
  right: -14px;
  bottom: -18px;
  background: radial-gradient(circle, rgba(244, 114, 182, 0.65), transparent 70%);
}

.decor-stripe {
  position: absolute;
  left: -20%;
  right: -20%;
  top: 48%;
  height: 18px;
  transform: rotate(-11deg);
  background: linear-gradient(90deg, #0ea5e9, #8b5cf6, #f43f5e);
  opacity: 0.45;
}

.lab-demo-card {
  width: 100%;
  max-width: 240px;
  border-radius: 22px;
}

.lab-card-body {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.lab-card-kicker {
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: #0284c7;
}

.is-dark .lab-card-kicker {
  color: #7dd3fc;
}

.lab-card-body strong {
  font-size: 14px;
}

.lab-card-body p {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  opacity: 0.82;
}

.lab-popup-stage {
  position: relative;
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  padding: 8px 6px 12px;
  isolation: isolate;
}

.lab-popup-canvas {
  position: absolute;
  z-index: 0;
  max-width: none;
  pointer-events: none;
  width: 0;
  height: 0;
}

.lab-popup-shadow {
  position: absolute;
  z-index: -1;
  pointer-events: none;
  opacity: 0;
  box-shadow:
    0 18px 40px rgba(15, 23, 42, 0.12),
    0 3px 10px rgba(15, 23, 42, 0.05);
}

.lab-glass-trigger {
  position: relative;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  height: 38px;
  padding: 0 14px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

.lab-glass-trigger.is-compact {
  width: auto;
  min-width: 116px;
  justify-content: center;
}

.lab-caret {
  font-size: 11px;
  opacity: 0.65;
  transition: transform 180ms ease;
}

.lab-caret.is-open {
  transform: rotate(180deg);
}

.lab-select-panel {
  position: relative;
  z-index: 2;
  width: 100%;
  margin-top: 12px;
  padding: 5px;
  border-radius: 20px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  opacity: var(--lab-out, 0);
  pointer-events: none;
}

.lab-select-panel.is-open {
  pointer-events: auto;
}

.lab-select-item {
  --lab-in: clamp(0, calc((var(--lab-reveal, 0) - var(--lab-i, 0) * var(--lab-gap, 0.06)) / var(--lab-fade, 0.22)), 1);
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 32px;
  padding: 0 11px;
  border: 0;
  border-radius: 13px;
  background: transparent;
  color: inherit;
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  opacity: var(--lab-in);
  transform: translateY(calc((1 - var(--lab-in)) * 6px));
}

.lab-select-item:hover {
  background: rgba(15, 23, 42, 0.07);
}

.is-dark .lab-select-item:hover {
  background: rgba(255, 255, 255, 0.12);
}

.lab-select-item.is-selected {
  font-weight: 700;
}

.lab-check {
  color: #2563eb;
}

.lab-menu-panel {
  position: relative;
  z-index: 2;
  width: 100%;
  margin-top: 8px;
  padding: 5px;
  border-radius: 20px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  opacity: 0;
  pointer-events: none;
}

.lab-menu-panel.is-open {
  pointer-events: auto;
}

.lab-menu-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 32px;
  padding: 0 11px;
  border: 0;
  border-radius: 13px;
  background: transparent;
  color: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.lab-menu-item:hover {
  background: rgba(15, 23, 42, 0.07);
}

.is-dark .lab-menu-item:hover {
  background: rgba(255, 255, 255, 0.12);
}

.lab-menu-item kbd {
  font-family: var(--font-mono);
  font-size: 10.5px;
  opacity: 0.55;
}

.lab-menu-status {
  margin: auto 0 0;
  padding-top: 10px;
  font-size: 11px;
  opacity: 0.68;
}
</style>
