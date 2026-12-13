<script setup lang="ts">
/**
 * LiquidGlassCard — 忠实移植自官网 `glass-card.tsx` + `glass-layer.tsx` + `engine.ts` 的 Vue 3 液态玻璃卡片。
 *
 * 核心光学特性（严格对齐上游源码常数）：
 * 1. 径向边缘折射（`bendMode: 'radial'` → `refraction.radial = 0.065 * scale`），
 *    折射随 `(1 - d / (bendDepth * half))^bendCurve`（默认 `bendDepth: 0.7`, `bendCurve: 12`）向内衰减，
 *    将边缘折射严格收束在玻璃轮廓附近，保证卡片中央文字始终锐利无重影；
 * 2. 32-tap 螺旋磨砂（`engine.ts` 的 `frostedRadial` + FBO 降采样优化，默认 `blur = 3px`）+ `1.5×` 鲜活饱和度；
 * 3. 与全局 `glassOptics`（收起底透度 / 展开底透度 / 8 项核心光学参数）实时联动；
 * 4. 共享全局唯一 WebGL2 上下文（`getGlassEngine()`），静止自动停帧 0% GPU 休眠；
 * 5. 支持双形态使用：
 *    - 默认模式（`surfaceOnly = false`）：作为完整 `<LiquidGlassCard>` 容器渲染包裹层、CSS 柔影与插槽；
 *    - 表面层模式（`surfaceOnly = true`）：直接作为宿主壳体（灵动岛 `.island` / `.island-top-shell` / `.is-split-card`）
 *      的底层 WebGL2 玻璃膜，支持按实时宽高动态生成贴顶 G1 耳翼裁切路径，不改变宿主 DOM 布局。
 */
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { buildNotchPath, type NotchAnchor } from '@/features/island/notchPath'
import { drawAround, drawDom } from '@/lib/liquidGlass/vendor/dom-snapshot'
import {
  DESIGN_HEIGHT,
  clamp,
  getGlassEngine,
  rgbCss,
  surfaceColorOf,
  type GlassEngine,
  type GlassLens,
  type GlassView,
  type Rgb,
} from '@/lib/liquidGlass/vendor/engine'
import { acquireGlassTestLab, releaseGlassTestLab } from '@/lib/liquidGlass/lifecycle'
import { isDesktop } from '@/lib/desktop/desktop'
import {
  desktopBackdropRevision,
  paintDesktopBackdropRegion,
} from '@/lib/liquidGlass/desktopBackdrop'
import { glassOptics, resolveGlassOptics, type GlassOpticsConfig } from '@/lib/liquidGlass/opticsConfig'
import { useCrystalThemeActive, useGlassReducedMotion } from '@/lib/liquidGlass/useGlassHost'

/** 官网 `glass-card.tsx` 原始核心光学常数（作为基准倍率，支持外部与 opticsConfig 联动）。 */
const CARD_DEFAULTS = {
  radialBase: 0.065,
  bendDepth: 0.7,
  bendCurve: 12,
  blur: 3,
  frostMix: 1,
  frostEdge: 1,
  saturation: 1.5,
  tintLight: 0.85,
  tintDark: 0.62,
  darkColor: [40 / 255, 40 / 255, 40 / 255] as Rgb,
  darkDesktopColor: [26 / 255, 31 / 255, 42 / 255] as Rgb,
  borderWidth: 0.95,
  outlineWidth: 0.85,
} as const

/** 画布尺寸步进增长单位，避免连续缩放期间每帧重建纹理。 */
const GROW_STEP_Y = 24
const GROW_STEP_X = 64

const props = withDefaults(
  defineProps<{
    /** 仅作为宿主元素的 WebGL2 表面膜（挂载到父级壳体，不额外包裹内容）。 */
    surfaceOnly?: boolean
    /** 是否强制启用（例如在试验台非 crystal 主题下演示原味 GlassCard）。 */
    forceEnable?: boolean
    /** 显式禁用 WebGL2 玻璃渲染，保留宿主 CSS 样式。 */
    disabled?: boolean
    /** 覆盖透明底色遮罩比例（0~1）；缺省按浅/深色自动采用 0.85 / 0.62。 */
    tint?: number
    /** 覆盖背景磨砂半径（CSS px，默认 3；0 为纯清透无磨砂）。 */
    blur?: number
    /** 覆盖径向边缘折射倍率（默认跟随 `glassOptics.refract / 20`）。 */
    refractionScale?: number
    /** 覆盖边缘衰减曲线指数（默认 12）。 */
    bendCurve?: number
    /** 覆盖折射渗透深度比例（默认 0.7）。 */
    bendDepth?: number
    /** 覆盖透过玻璃的色彩饱和度（默认 1.5）。 */
    saturation?: number
    /** 背景元素持续动画时置为 true，每帧刷新背景快照。 */
    live?: boolean
    /** 跳过背景快照采样的 CSS 选择器（例如 `.island-hit-area` 防止灵动岛自采样重影）。 */
    except?: string
    /** 贴顶 G1 耳翼停靠锚点；传入时按实时尺寸生成零滞后 G1 耳翼裁切路径。 */
    notchAnchor?: NotchAnchor | null
    /** 显式圆角半径（px）；未传时自动读取宿主计算样式 `borderTopLeftRadius`。 */
    radius?: number
    /** 强制指定浅色/深色玻璃色调（auto 时自动检测背景亮度）。 */
    tone?: 'auto' | 'light' | 'dark'
    /** 为宿主尺寸补间预留快照余量（px），确保展开/收起过渡期间零重拍不卡顿。 */
    slack?: number
    /** 外部提示宿主正在执行几何动画，放宽快照重采样节流并追踪每帧尺寸。 */
    moving?: boolean
    /** 局部光学覆盖参数，缺省自动订阅全局 `glassOptics`。 */
    optics?: Partial<GlassOpticsConfig>
    /** 是否暂时挂起绘制（例如由 Popup 展开动画接管绘制期间，杜绝双层重叠）。 */
    suspended?: boolean
    /** 外部背景版本号（如切换预览壁纸明暗时递增，立即刷新底层折射图）。 */
    backdropRevision?: number
    /** 启用彩光折射底板（官网图 1 柔彩光斑胶囊 + 实底遮蔽底层杂乱窗口文字）。 */
    auroraMode?: boolean
    /** 覆盖彩光折射光斑浓度（0~1），缺省联动全局 `glassOptics.auroraIntensity`。 */
    auroraIntensity?: number
    /** 启用路线 1B 真实桌面穿透折射毛玻璃（桌面端采样 Magnification 捕获帧；Web 预览折射模拟桌面背景）。 */
    desktopBackdropMode?: boolean
  }>(),
  {
    surfaceOnly: false,
    forceEnable: false,
    disabled: false,
    tint: undefined,
    blur: undefined,
    refractionScale: undefined,
    bendCurve: undefined,
    bendDepth: undefined,
    saturation: undefined,
    live: false,
    except: undefined,
    notchAnchor: null,
    radius: undefined,
    tone: 'auto',
    slack: 48,
    moving: false,
    optics: undefined,
    suspended: false,
    backdropRevision: 0,
    auroraMode: false,
    auroraIntensity: undefined,
    desktopBackdropMode: false,
  },
)

const emit = defineEmits<{
  ready: [value: boolean]
}>()

const rootRef = useTemplateRef<HTMLElement>('rootEl')
const surfaceLayerRef = useTemplateRef<HTMLElement>('surfaceLayerEl')
const canvasRef = useTemplateRef<HTMLCanvasElement>('canvasEl')
const isCrystal = useCrystalThemeActive()
const reducedMotion = useGlassReducedMotion()
const webglReady = ref(false)

/** 静态玻璃卡片即使开启「减弱动效」也保持清晰的静态折射，仅停止动态帧循环。 */
const enabled = computed(() => (props.forceEnable || isCrystal.value) && !props.disabled)

let teardown: (() => void) | null = null
let repaintFn: ((forceSnapshot?: boolean) => void) | null = null
let labHeld = false

const fallbackStyle = computed(() => {
  const t = clamp(props.tint ?? CARD_DEFAULTS.tintLight, 0.05, 0.99)
  const b = Math.max(0, props.blur ?? glassOptics.cardFrost * 14)
  return {
    '--lg-card-tint': `${(t * 100).toFixed(1)}%`,
    '--lg-card-blur': `${b.toFixed(1)}px`,
  }
})

/**
 * 绘制「彩光折射」模式专属底层画布：
 * - 100% 不透明亮瓷白底色彻底隔绝底层杂乱桌面与第三方窗口文字；
 * - 叠加柔蓝紫 / 柔暖琥珀 / 柔青白 / 柔薰衣草光斑与贴边柔彩胶囊，
 *   交由 WebGL2 径向边缘折弯 + 32-tap 螺旋磨砂 + 1.5× 饱和度真实折射出官网图 1 质感；
 * - 中央叠柔白明净罩层，确保暗墨正文在任意彩光浓度下均保持高对比度锐利可读。
 */
function paintAuroraBackdrop(
  back: CanvasRenderingContext2D,
  padX: number,
  effPadTop: number,
  w: number,
  h: number,
  spareX: number,
  padBottom: number,
  intensity: number,
  phase: number,
  darkMode = false,
): void {
  const totalW = w + 2 * padX + spareX
  const totalH = h + effPadTop + padBottom
  const a = clamp(intensity, 0, 1)

  // 1. 按当前明暗极性选择实底基底（暗底深邃烟熏，亮底洁净瓷白，杜绝背后窗口穿透重影或暗底闪白）
  const baseGrad = back.createLinearGradient(-padX, -effPadTop, w + padX, h + padBottom)
  if (darkMode) {
    baseGrad.addColorStop(0, '#121723')
    baseGrad.addColorStop(0.5, '#0f1420')
    baseGrad.addColorStop(1, '#141322')
  } else {
    baseGrad.addColorStop(0, '#f7faff')
    baseGrad.addColorStop(0.5, '#f3f6fc')
    baseGrad.addColorStop(1, '#f8f5fb')
  }
  back.fillStyle = baseGrad
  back.fillRect(-padX, -effPadTop, totalW, totalH)

  if (a > 0.01) {
    const dx1 = Math.sin(phase) * w * 0.045
    const dy1 = Math.cos(phase * 0.82) * h * 0.06
    const dx2 = Math.cos(phase * 0.68) * w * 0.05
    const dy2 = Math.sin(phase * 0.92) * h * 0.05
    const maxSpan = Math.max(w, h)

    const blobs: Array<{ x: number; y: number; r: number; c0: string; c1: string }> = [
      // 左上柔蓝紫光斑
      {
        x: w * 0.14 + dx1,
        y: h * 0.18 + dy1,
        r: maxSpan * 0.58,
        c0: `rgba(96, 165, 250, ${(0.58 * a).toFixed(3)})`,
        c1: `rgba(129, 140, 248, ${(0.28 * a).toFixed(3)})`,
      },
      // 右上柔暖琥珀光斑
      {
        x: w * 0.86 - dx2,
        y: h * 0.16 + dy2,
        r: maxSpan * 0.54,
        c0: `rgba(251, 191, 36, ${(0.46 * a).toFixed(3)})`,
        c1: `rgba(251, 146, 60, ${(0.22 * a).toFixed(3)})`,
      },
      // 左下柔青白光斑
      {
        x: w * 0.26 - dx1,
        y: h * 0.9 - dy2,
        r: maxSpan * 0.56,
        c0: `rgba(56, 189, 248, ${(0.5 * a).toFixed(3)})`,
        c1: `rgba(45, 212, 191, ${(0.22 * a).toFixed(3)})`,
      },
      // 右下柔薰衣草光斑
      {
        x: w * 0.82 + dx2,
        y: h * 0.88 - dy1,
        r: maxSpan * 0.56,
        c0: `rgba(167, 139, 250, ${(0.52 * a).toFixed(3)})`,
        c1: `rgba(232, 121, 249, ${(0.24 * a).toFixed(3)})`,
      },
    ]

    for (const blob of blobs) {
      const grad = back.createRadialGradient(blob.x, blob.y, 0, blob.x, blob.y, Math.max(24, blob.r))
      grad.addColorStop(0, blob.c0)
      grad.addColorStop(0.52, blob.c1)
      grad.addColorStop(1, 'rgba(255, 255, 255, 0)')
      back.fillStyle = grad
      back.fillRect(-padX, -effPadTop, totalW, totalH)
    }

    // 2. 贴近边缘的柔彩渐变胶囊带：让 WebGL2 径向斜面与轻微色散在上下左右边缘折射出通透流光
    back.save()
    back.lineCap = 'round'
    const ribbonW = Math.max(8, Math.min(20, h * 0.3))
    back.lineWidth = ribbonW

    const topRibbon = back.createLinearGradient(0, 0, w, 0)
    topRibbon.addColorStop(0, `rgba(99, 102, 241, ${(0.34 * a).toFixed(3)})`)
    topRibbon.addColorStop(0.42, `rgba(56, 189, 248, ${(0.32 * a).toFixed(3)})`)
    topRibbon.addColorStop(0.78, `rgba(251, 191, 36, ${(0.32 * a).toFixed(3)})`)
    topRibbon.addColorStop(1, `rgba(192, 132, 252, ${(0.3 * a).toFixed(3)})`)
    back.strokeStyle = topRibbon
    back.beginPath()
    back.moveTo(w * 0.06, Math.min(10, h * 0.14))
    back.lineTo(w * 0.94, Math.min(10, h * 0.14))
    back.stroke()

    const bottomRibbon = back.createLinearGradient(0, h, w, h)
    bottomRibbon.addColorStop(0, `rgba(56, 189, 248, ${(0.32 * a).toFixed(3)})`)
    bottomRibbon.addColorStop(0.5, `rgba(167, 139, 250, ${(0.34 * a).toFixed(3)})`)
    bottomRibbon.addColorStop(1, `rgba(251, 146, 60, ${(0.3 * a).toFixed(3)})`)
    back.strokeStyle = bottomRibbon
    back.beginPath()
    back.moveTo(w * 0.08, h - Math.min(10, h * 0.14))
    back.lineTo(w * 0.92, h - Math.min(10, h * 0.14))
    back.stroke()
    back.restore()

    // 3. 中央洁净保护晕：仅在亮底叠加柔白晕，暗底绝不加中央白光斑
    if (!darkMode) {
      const centerVeil = back.createRadialGradient(
        w * 0.5,
        h * 0.5,
        Math.min(w, h) * 0.08,
        w * 0.5,
        h * 0.5,
        Math.max(w, h) * 0.56,
      )
      centerVeil.addColorStop(0, 'rgba(255, 255, 255, 0.44)')
      centerVeil.addColorStop(0.62, 'rgba(255, 255, 255, 0.16)')
      centerVeil.addColorStop(1, 'rgba(255, 255, 255, 0)')
      back.fillStyle = centerVeil
      back.fillRect(-padX, -effPadTop, totalW, totalH)
    }
  }
}

/**
 * 绘制「纯净丝纸（caustic）」模式专属底层丝纸光学折射场（仅用于透明桌面灵动岛壳体）：
 * 彻底替代死板的纯平单色填充，在保持 100% 亮瓷白高对比不透黑底的同时，
 * 让 4 组「光学质感」预设（色散/折射/焦散/柔雾）产生清晰可辨的棱镜珠光与丝纸肌理差异。
 */
function paintSilkPaperBackdrop(
  back: CanvasRenderingContext2D,
  padX: number,
  effPadTop: number,
  w: number,
  h: number,
  spareX: number,
  padBottom: number,
  opt: GlassOpticsConfig,
): void {
  const totalW = w + 2 * padX + spareX
  const totalH = h + effPadTop + padBottom
  const prism = clamp(opt.dispersion / 0.18, 0, 1.3) * clamp(opt.refract / 24, 0.35, 1.5)
  const frostLevel = clamp(opt.cardFrost, 0, 1)
  const causticLevel = clamp(opt.caustic * 0.6 + (opt.causticIntensity - 0.4) * 0.35, 0, 1.6)

  // 1. 丝纸珠光主基底：纯净无彩虹偏高对比暖瓷白，极柔通透偏清凉冰蓝雾白
  const baseGrad = back.createLinearGradient(-padX, -effPadTop, w + padX, h + padBottom)
  if (prism >= 0.7) {
    baseGrad.addColorStop(0, '#eef5ff')
    baseGrad.addColorStop(0.5, '#f7f9ff')
    baseGrad.addColorStop(1, '#f3ecff')
  } else if (frostLevel >= 0.7) {
    baseGrad.addColorStop(0, '#e8f3ff')
    baseGrad.addColorStop(0.55, '#eef6ff')
    baseGrad.addColorStop(1, '#e6f0fc')
  } else if (prism <= 0.05) {
    baseGrad.addColorStop(0, '#ffffff')
    baseGrad.addColorStop(1, '#f9fafc')
  } else {
    baseGrad.addColorStop(0, '#f5f9ff')
    baseGrad.addColorStop(0.5, '#f9fbff')
    baseGrad.addColorStop(1, '#f2f6fd')
  }
  back.fillStyle = baseGrad
  back.fillRect(-padX, -effPadTop, totalW, totalH)

  // 2. 棱镜色散光带（受 dispersion + refract 控制：纯净无彩虹归 0 彻底消失，官网原版晶莹鲜明）
  if (prism > 0.04) {
    const pAlpha = clamp(0.16 + prism * 0.34, 0, 0.62)
    back.save()
    back.lineCap = 'round'
    back.lineWidth = Math.max(7, Math.min(18, h * 0.28))

    const topPrism = back.createLinearGradient(0, 0, w, 0)
    topPrism.addColorStop(0, `rgba(56, 189, 248, ${(pAlpha * 0.85).toFixed(3)})`)
    topPrism.addColorStop(0.35, `rgba(129, 140, 248, ${(pAlpha * 0.75).toFixed(3)})`)
    topPrism.addColorStop(0.7, `rgba(251, 191, 36, ${(pAlpha * 0.65).toFixed(3)})`)
    topPrism.addColorStop(1, `rgba(192, 132, 252, ${(pAlpha * 0.8).toFixed(3)})`)
    back.strokeStyle = topPrism
    back.beginPath()
    back.moveTo(w * 0.04, Math.min(9, h * 0.15))
    back.lineTo(w * 0.96, Math.min(9, h * 0.15))
    back.stroke()

    const bottomPrism = back.createLinearGradient(0, h, w, h)
    bottomPrism.addColorStop(0, `rgba(125, 211, 252, ${(pAlpha * 0.72).toFixed(3)})`)
    bottomPrism.addColorStop(0.5, `rgba(167, 139, 250, ${(pAlpha * 0.68).toFixed(3)})`)
    bottomPrism.addColorStop(1, `rgba(251, 146, 60, ${(pAlpha * 0.58).toFixed(3)})`)
    back.strokeStyle = bottomPrism
    back.beginPath()
    back.moveTo(w * 0.06, h - Math.min(9, h * 0.15))
    back.lineTo(w * 0.94, h - Math.min(9, h * 0.15))
    back.stroke()
    back.restore()
  }

  // 3. 底部柔焦散水光微晕（受 caustic + causticIntensity 控制）
  if (causticLevel > 0.15) {
    const cAlpha = clamp(causticLevel * 0.22, 0.04, 0.36)
    const sheen = back.createRadialGradient(
      w * 0.5,
      h * 0.92,
      Math.min(w, h) * 0.06,
      w * 0.5,
      h * 0.92,
      Math.max(w, h) * 0.52,
    )
    sheen.addColorStop(0, `rgba(147, 197, 253, ${cAlpha.toFixed(3)})`)
    sheen.addColorStop(0.55, `rgba(224, 242, 254, ${(cAlpha * 0.45).toFixed(3)})`)
    sheen.addColorStop(1, 'rgba(255, 255, 255, 0)')
    back.fillStyle = sheen
    back.fillRect(-padX, -effPadTop, totalW, totalH)
  }
}

function mountCard(): void {
  unmountCard()
  if (!enabled.value) return
  const canvas = canvasRef.value
  const layerEl = surfaceLayerRef.value
  const host = props.surfaceOnly ? layerEl?.parentElement ?? null : rootRef.value
  const ctx = canvas?.getContext('2d')
  if (!canvas || !host || !ctx) return

  if (props.forceEnable && !labHeld) {
    acquireGlassTestLab()
    labHeld = true
  }

  const engine: GlassEngine | null = getGlassEngine()
  if (!engine) return

  // WebGL2 引擎可用时挂载第 0 帧即标记宿主就绪，杜绝等待异步 rAF drawn() 期间闪现 CSS 降级亮白实底
  host.dataset.glassCardReady = ''

  let w = 0
  let h = 0
  let corner: number | null = null
  let corners: [number, number, number, number] | null = null
  let surface: Rgb = [0.95, 0.96, 0.98]
  let darkGlass = false
  let ready = false
  let lastClipKey = ''

  /** 背景 DOM 快照缓存（对齐上游 glass-layer.tsx 的 page 缓存策略，静止零开销、缩放零重绘）。 */
  const page = {
    canvas: document.createElement('canvas'),
    ctx: null as CanvasRenderingContext2D | null,
    key: '',
    at: 0,
    stale: true,
    fill: '',
    lx: 0,
    ly: 0,
    sx: 0,
    sy: 0,
    ex: 0,
    ey: 0,
    a: 1,
    d: 1,
    e: 0,
    f: 0,
    box: { left: 0, top: 0, right: 0, bottom: 0 },
    read: '',
    settleTimer: 0,
  }

  const shouldSkipEl = (el: Element): boolean => {
    if (el === host || el === canvas || el === layerEl || el.hasAttribute('data-glass-skip')) return true
    if (props.except && el.matches(props.except)) return true
    return false
  }

  const syncNotchClip = (width: number, height: number) => {
    if (!layerEl) return
    if (!props.notchAnchor || width < 8 || height < 8) {
      if (lastClipKey) {
        lastClipKey = ''
        layerEl.style.clipPath = ''
      }
      return
    }
    const key = `${props.notchAnchor}:${width.toFixed(1)}:${height.toFixed(1)}`
    if (key === lastClipKey) return
    lastClipKey = key
    const expandRatio = clamp((height - 34) / 86, 0, 1)
    const { fillPath } = buildNotchPath({
      width,
      height,
      variant: 'standard',
      anchor: props.notchAnchor,
      expandRatio,
      strokeInset: 0,
    })
    layerEl.style.clipPath = `path('${fillPath}')`
  }

  const readHostGeometry = () => {
    w = host.offsetWidth
    h = host.offsetHeight
    syncNotchClip(w, h)
    if (props.notchAnchor) {
      // 贴顶 G1 轮廓由外层精确裁切，内部 WebGL2 玻璃底部维持自然圆角径向折射
      const bottomR = Math.min(props.radius ?? (h > 64 ? 14 : 12), w / 2, h / 2)
      corner = bottomR
      corners = [0, 0, bottomR, bottomR]
    } else if (typeof props.radius === 'number' && Number.isFinite(props.radius)) {
      const clampedR = Math.max(0, props.radius)
      corner = clampedR >= Math.min(w, h) / 2 - 0.5 ? null : clampedR
      corners = null
    } else {
      const style = getComputedStyle(host)
      const pxOf = (raw: string) => (raw.endsWith('%') ? (Math.min(w, h) * parseFloat(raw)) / 100 : parseFloat(raw) || 0)
      const tl = pxOf(style.borderTopLeftRadius)
      corner = tl >= Math.min(w, h) / 2 - 0.5 ? null : tl
      const four: [number, number, number, number] = [
        tl,
        pxOf(style.borderTopRightRadius),
        pxOf(style.borderBottomRightRadius),
        pxOf(style.borderBottomLeftRadius),
      ]
      corners = corner !== null && four.some((r) => Math.abs(r - tl) > 0.01) ? four : null
    }
    const s = engine.resolveColor(surfaceColorOf(host.parentElement))
    const rawLum = 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2]
    // 桌面透明窗口：浅底模式回退亮冰白防黑灰穿透；深底自适应模式采用深烟熏基底衬托亮白高光与纯白前景
    surface =
      props.tone === 'dark'
        ? [0.14, 0.16, 0.21]
        : props.tone === 'light' && rawLum < 0.25
          ? [0.95, 0.97, 0.99]
          : [s[0], s[1], s[2]]
    const lum = 0.2126 * surface[0] + 0.7152 * surface[1] + 0.0722 * surface[2]
    darkGlass = props.tone === 'dark' ? true : props.tone === 'light' ? false : lum <= 0.45
    const toneVal = darkGlass ? 'dark' : 'light'
    if (host.dataset.glassTone !== toneVal) host.dataset.glassTone = toneVal
  }

  const view: GlassView = {
    canvas,
    ctx,
    dirty: true,
    visible: true,
    button: false,
    pull: false,
    grow: 1,
    step: () => {
      if (props.suspended) return false
      return (props.live || props.moving) && view.visible && !reducedMotion.value
    },
    lens: (refresh): GlassLens | null => {
      if (props.suspended) return null
      const liveW = host.offsetWidth
      const liveH = host.offsetHeight
      if (refresh || props.moving || liveW !== w || liveH !== h || w < 2 || h < 2) {
        readHostGeometry()
      }
      if (w < 2 || h < 2) return null

      const opt = resolveGlassOptics(props.optics)
      const padX = 8
      // 贴顶刘海形态：把 SDF 矩形顶边向 y = 0 之上延伸 topExtend，使顶沿完全处于玻璃内部（零顶部白线与水平折痕），
      // 外轮廓仅由 LiquidSkin 开放顶边的 G1 连续描边承接。
      const topExtend = props.notchAnchor ? 22 : 0
      const padTop = 8 + topExtend
      const padBottom = 8
      const room = Math.max(0, props.slack)
      const spareY = room > 0 ? (GROW_STEP_Y - ((Math.ceil(h) + padTop + padBottom) % GROW_STEP_Y)) % GROW_STEP_Y : 0
      const spareX = room > 0 ? (GROW_STEP_X - ((Math.ceil(w) + 2 * padX) % GROW_STEP_X)) % GROW_STEP_X : 0
      const effPadTop = padTop + spareY

      const rect = host.getBoundingClientRect()
      const sh = Math.max(24, h)
      const unit = sh / DESIGN_HEIGHT
      const radius = corner === null ? 999 : corner

      // 真琉璃光学：桌面折射模式下强化真实边缘透镜折弯、斜面厚度与棱镜色散，
      // 并按时辰桌面极性分流 —— 暗底深烟熏、亮底清透水晶，而非统一灰白毛玻璃。
      const desk = props.desktopBackdropMode
      const refractScale =
        props.refractionScale !== undefined
          ? Math.max(0, props.refractionScale)
          : clamp((opt.refract / 20) * (desk ? 1.26 : 1), 0, 2.6)
      const radialStrength = CARD_DEFAULTS.radialBase * refractScale
      const bendCurve = props.bendCurve ?? CARD_DEFAULTS.bendCurve
      const bendDepth =
        props.bendDepth ??
        clamp(CARD_DEFAULTS.bendDepth * (opt.bevel / 54) * (desk ? 1.12 : 1), 0.35, 1.25)
      // 官网/桌面折射底板保持 1.30~1.45 的克制饱和增强，色散与折弯靠光学而非艳色堆叠。
      const saturation =
        props.saturation ??
        (props.auroraMode || desk ? 1.4 : CARD_DEFAULTS.saturation)
      const blurPx =
        props.blur !== undefined
          ? Math.max(0, props.blur)
          : desk
            ? clamp(1.9 + opt.cardFrost * 12 + opt.frost * 9, 0.8, 18)
            : Math.max(0, opt.cardFrost * 14 + opt.frost * 10)
      const auroraLevel = clamp(props.auroraIntensity ?? opt.auroraIntensity, 0, 1)
      const requestedTint = clamp(
        props.tint ??
          (props.auroraMode
            ? 0.18 + (1 - auroraLevel) * 0.22 + opt.cardFrost * 0.14
            : darkGlass
              ? CARD_DEFAULTS.tintDark
              : CARD_DEFAULTS.tintLight),
        0.04,
        0.99,
      )
      // 双极性玻璃基底：暗底加深烟熏遮罩托住亮白前景；亮底用乳白托底保证正文可读。
      //
      // 亮色桌面折射原先压到 `requestedTint * 0.26`（极柔通透下仅 ≈0.10）的清透层，
      // 实测深色正文压在深色窗口/模糊灰带上对比度只有 1.8~2.5:1（剪贴板、便签、音频面板
      // 下半区几乎不可读）。玻璃覆盖度必须给文字一个与背景无关的亮度地板：
      // 白色覆盖 a 与背景 sRGB 合成后，a=0.52 时最差（纯黑背景）仍有 ≈5:1，浅灰/亮壁纸更高。
      // 因此亮色覆盖度直接由 acrylicTintAlpha 联动到 0.34~0.70，滑块仍能调节通透度。
      const tintCover = desk
        ? darkGlass
          ? clamp(0.32 + requestedTint * 0.42, 0.36, 0.66)
          : clamp(0.34 + requestedTint * 0.5, 0.34, 0.7)
        : requestedTint
      const specular = clamp(opt.specular, 0, 2.2)
      const mirror = clamp(opt.mirror, 0, 2)
      const caustic = clamp(opt.caustic, 0, 2.2)
      const tintColor: Rgb = darkGlass
        ? (props.desktopBackdropMode ? CARD_DEFAULTS.darkDesktopColor : CARD_DEFAULTS.darkColor)
        : [1, 1, 1]

      // 真玻璃外沿：贴顶刘海关闭 WebGL 矩形四周白边；暗底收敛为 1px 低透明度细微暗边，严禁在黑底上产生刺眼粗亮大白框。
      const borderCol: Rgb = [1, 1, 1]
      const borderAlpha = props.notchAnchor
        ? 0
        : darkGlass
          ? clamp(0.16 * specular, 0.06, 0.24)
          : clamp(0.56 * specular * (desk ? 1.04 : 1), 0, 0.78)
      const outlineCol: Rgb = darkGlass ? [255 / 255, 255 / 255, 255 / 255] : [15 / 255, 23 / 255, 42 / 255]
      const outlineAlpha = props.notchAnchor ? 0 : darkGlass ? 0.07 : desk ? 0.12 : 0.11

      // 当极柔通透调低收起底透度时，在安全高对比区间（0.82~1.0）内同步轻柔调节玻璃面通透感；
      // 桌面折射模式已由 WebGL2 真实穿透纹理 + tintCover 合成透明质感，保持 layerEl 不透明度为 1 以确保锐利内高光边。
      if (layerEl && props.surfaceOnly) {
        if (props.desktopBackdropMode || props.tone !== 'light') {
          layerEl.style.opacity = ''
        } else {
          const refAlpha = h <= 56 ? opt.collapsedAlpha : opt.expandedAlpha
          const surfaceOpacity = clamp(0.62 + refAlpha * 0.46, 0.82, 1)
          layerEl.style.opacity = surfaceOpacity < 0.995 ? surfaceOpacity.toFixed(3) : ''
        }
      }

      return {
        left: -padX - (props.surfaceOnly ? 0 : host.clientLeft),
        top: -effPadTop - (props.surfaceOnly ? 0 : host.clientTop),
        width: w + 2 * padX + spareX,
        height: h + effPadTop + padBottom,
        unit,
        cx: padX + w / 2,
        cy: effPadTop + (h - topExtend) / 2,
        hx: w / 2,
        hy: (h + topExtend) / 2,
        radius,
        corners: corners ?? undefined,
        bodyX: 0,
        bevel: Math.min(DESIGN_HEIGHT * (desk ? 0.46 : 0.42), (Math.min(radius, w / 2, h / 2) / Math.max(unit, 0.05)) * (desk ? 1.32 : 1.15)),
        band: DESIGN_HEIGHT * 0.16 * bendDepth,
        shadow: 0,
        shadowSoftness: 18,
        shadowOffset: 8,
        strength: Math.max(0.16 * specular * (desk ? 1.12 : 1), 0.01),
        color: tintColor,
        surface,
        edgeClear: desk ? 0.22 : 0.18,
        border: borderCol,
        borderAlpha,
        borderWidth: CARD_DEFAULTS.borderWidth,
        outline: outlineAlpha > 0 ? { color: outlineCol, alpha: outlineAlpha, width: CARD_DEFAULTS.outlineWidth } : undefined,
        cursorLight: false,
        pointerLight: !props.surfaceOnly,
        tune: {
          rim: (darkGlass ? 0.24 : 0.72) * specular,
          rimWidth: 1,
          fresnel: (darkGlass ? 0.18 : 0.46) * specular,
          inner: darkGlass ? 0.08 : 0.14,
          reflection: (darkGlass ? 0.2 : 0.48) * specular,
          caustic: 0.28 * caustic,
          mirror: 0.45 * mirror,
          bendCurve,
          bendDepth,
          saturation,
          frostEdge: CARD_DEFAULTS.frostEdge,
        },
        reflection:
          mirror > 0.02
            ? {
                height: sh,
                live: props.live,
                paint: (around, reach) => {
                  const r = host.getBoundingClientRect()
                  const box = {
                    left: r.left + (r.width - w) / 2 - padX,
                    top: r.top + (r.height - h) / 2 - effPadTop,
                    width: w + 2 * padX + spareX,
                    height: h + effPadTop + padBottom,
                  }
                  drawAround(around, document.body, box, reach, {
                    skip: shouldSkipEl,
                    onStale: () => {
                      page.stale = true
                      view.dirty = true
                      engine.wake()
                    },
                  })
                },
              }
            : undefined,
        refraction: {
          paint: (back) => {
            back.translate(padX, effPadTop)
            if (props.auroraMode) {
              const target = back.canvas
              const phaseBucket =
                props.live && !reducedMotion.value ? Math.floor(performance.now() / 42) : 0
              const phase = props.live && !reducedMotion.value ? phaseBucket * 0.018 : 0.65
              const auroraKey = `aurora:${darkGlass ? 'd' : 'l'}:${target.width}:${target.height}:${w}:${h}:${auroraLevel.toFixed(3)}:${tintCover.toFixed(3)}:${opt.refract.toFixed(1)}:${opt.dispersion.toFixed(3)}:${opt.cardFrost.toFixed(2)}:${phaseBucket}`
              paintAuroraBackdrop(back, padX, effPadTop, w, h, spareX, padBottom, auroraLevel, phase, darkGlass)
              const changed = auroraKey !== page.read
              page.read = auroraKey
              return changed
            }

            if (props.desktopBackdropMode && isDesktop) {
              const r = host.getBoundingClientRect()
              const lx = r.left + (r.width - w) / 2
              const ly = r.top + (r.height - h) / 2
              const target = back.canvas
              const rev = desktopBackdropRevision.value
              const deskKey = `desktop1b:${rev}:${darkGlass ? 'd' : 'l'}:${target.width}:${target.height}:${Math.round(lx)}:${Math.round(ly)}:${w}:${h}:${opt.acrylicTintAlpha}:${opt.cardFrost.toFixed(2)}:${opt.refract.toFixed(1)}:${opt.dispersion.toFixed(3)}`
              paintDesktopBackdropRegion(
                back,
                { left: lx, top: ly, width: w, height: h },
                padX,
                effPadTop,
                w,
                h,
                spareX,
                padBottom,
                darkGlass,
              )
              const changed = deskKey !== page.read
              page.read = deskKey
              return changed
            }

            if (props.surfaceOnly && props.tone === 'light' && !props.desktopBackdropMode) {
              const target = back.canvas
              const silkKey = `silk:${target.width}:${target.height}:${w}:${h}:${opt.refract.toFixed(1)}:${opt.dispersion.toFixed(3)}:${opt.cardFrost.toFixed(2)}:${opt.caustic.toFixed(2)}:${opt.causticIntensity.toFixed(2)}:${tintCover.toFixed(3)}`
              paintSilkPaperBackdrop(back, padX, effPadTop, w, h, spareX, padBottom, opt)
              const changed = silkKey !== page.read
              page.read = silkKey
              return changed
            }

            const fill = rgbCss(surface)
            const recoloured = fill !== page.fill
            page.fill = fill
            back.fillStyle = fill
            back.fillRect(-padX, -effPadTop, w + 2 * padX + spareX, h + effPadTop + padBottom)

            const r = host.getBoundingClientRect()
            const lx = r.left + (r.width - w) / 2
            const ly = r.top + (r.height - h) / 2
            const target = back.canvas
            const key = `${target.width}:${target.height}:${Math.round(lx * 2)}:${Math.round(ly * 2)}:${Math.round(scrollX)}:${Math.round(scrollY)}`
            const now = performance.now()
            if (!page.ctx) page.ctx = page.canvas.getContext('2d')

            const region = {
              left: lx - padX,
              top: ly - effPadTop,
              right: lx + w + padX + spareX,
              bottom: ly + h + padBottom,
            }
            const dx = lx - page.lx + scrollX - page.sx
            const dy = ly - page.ly + scrollY - page.sy
            const at = back.getTransform()
            const holds =
              !props.live &&
              page.ex + page.ey > 0 &&
              at.a === page.a &&
              at.d === page.d &&
              dx - padX > page.box.left - 0.5 &&
              dy - effPadTop > page.box.top - 0.5 &&
              dx + w + padX + spareX < page.box.right + 0.5 &&
              dy + h + padBottom < page.box.bottom + 0.5

            const aged = now - page.at > (props.live ? 16 : 220)
            const moved = key !== page.key
            const again = !!page.ctx && (page.stale || (holds ? recoloured : moved || (!props.moving && aged)))

            if (page.ctx && again) {
              page.stale = false
              page.key = key
              page.at = now
              page.lx = lx
              page.ly = ly
              page.sx = scrollX
              page.sy = scrollY
              const rx = props.live ? 0 : room
              const ry = props.live ? 0 : room
              const ex = Math.round(rx * at.a)
              const ey = Math.round(ry * at.d)
              page.ex = ex
              page.ey = ey
              page.a = at.a
              page.d = at.d
              page.e = at.e
              page.f = at.f
              page.box = {
                left: -padX - rx,
                top: -effPadTop - ry,
                right: w + padX + spareX + rx,
                bottom: h + padBottom + ry,
              }
              const reach = {
                left: region.left - rx,
                top: region.top - ry,
                right: region.right + rx,
                bottom: region.bottom + ry,
              }
              if (page.canvas.width !== target.width + 2 * ex || page.canvas.height !== target.height + 2 * ey) {
                page.canvas.width = target.width + 2 * ex
                page.canvas.height = target.height + 2 * ey
              }
              const pc = page.ctx
              pc.setTransform(1, 0, 0, 1, 0, 0)
              pc.clearRect(0, 0, page.canvas.width, page.canvas.height)
              pc.setTransform(at.a, at.b, at.c, at.d, at.e + ex, at.f + ey)
              drawDom(pc, document.body, {
                origin: { left: lx, top: ly },
                region: reach,
                pinnedIn: region,
                skip: shouldSkipEl,
                onStale: () => {
                  page.stale = true
                  view.dirty = true
                  engine.wake()
                },
              })
            }

            back.save()
            back.setTransform(1, 0, 0, 1, 0, 0)
            const kept = holds && !again
            const ox = kept ? -Math.round(page.ex + page.a * dx + page.e - at.e) : -page.ex
            const oy = kept ? -Math.round(page.ey + page.d * dy + page.f - at.f) : -page.ey
            back.drawImage(page.canvas, ox, oy)
            back.restore()

            const read = `${target.width}:${target.height}:${ox}:${oy}`
            const shifted = read !== page.read
            page.read = read
            return again || recoloured || shifted
          },
          refract: clamp(opt.refract * (desk ? 1.24 : 1), 0, 56),
          magnify: clamp(opt.magnify * 0.4, 0, 0.12),
          dispersion: clamp(opt.dispersion * 0.45 * (desk ? 1.7 : 1), 0, 0.3),
          blurCenter: desk ? 0.28 : 0.25,
          blurEdge: desk ? 1.7 : 1.6,
          frost: tintCover,
          blur: blurPx,
          blurMix: CARD_DEFAULTS.frostMix,
          radial: radialStrength > 0.0005 ? radialStrength : undefined,
        },
        screenX: rect.left + rect.width / 2,
        screenY: rect.top + rect.height / 2,
      }
    },
    drawn: () => {
      if (!ready) {
        ready = true
        webglReady.value = true
        host.dataset.glassCardReady = ''
        emit('ready', true)
      }
    },
    lost: () => {
      ready = false
      webglReady.value = false
      delete host.dataset.glassCardReady
      emit('ready', false)
      // 若上下文丢失或冷启动曾发生引擎重建，但组件仍处于启用态，自动延迟重挂自愈
      if (enabled.value) {
        window.setTimeout(() => {
          if (enabled.value && !webglReady.value && !disposed) {
            mountCard()
          }
        }, 120)
      }
    },
  }

  let disposed = false
  const repaint = (forceSnapshot = false) => {
    if (forceSnapshot) page.stale = true
    view.dirty = true
    if (forceSnapshot) view.repaint = true
    engine.wake()
  }
  repaintFn = repaint

  const ro = new ResizeObserver(() => {
    view.dirty = true
    engine.wake()
  })
  ro.observe(host)

  // surfaceOnly 专用于顶部常驻灵动岛壳体（已由 v-if="!tucked" 与 setGlassPaused 严格管控休眠）；
  // 在 WebView2 透明窗口冷启动缩放（140×14→452×32→504×522）时跳过 IntersectionObserver，杜绝误判不可见导致尺寸卡死 128×32。
  let io: IntersectionObserver | null = null
  if (!props.surfaceOnly) {
    io = new IntersectionObserver(([entry]) => {
      view.visible = entry?.isIntersecting ?? true
      if (view.visible) {
        view.dirty = true
        engine.wake()
      }
    })
    io.observe(host)
  }

  const onScroll = () => {
    page.stale = true
    view.repaint = true
    engine.wake()
  }
  window.addEventListener('scroll', onScroll, { passive: true, capture: true })

  // 监听预览台深浅壁纸切换（`.preview.dark` 类变化），毫秒级刷新背景折射图
  const previewRoot = host.closest('.preview')
  let previewMo: MutationObserver | null = null
  if (previewRoot) {
    previewMo = new MutationObserver(() => {
      page.stale = true
      view.dirty = true
      view.repaint = true
      engine.wake()
    })
    previewMo.observe(previewRoot, { attributes: true, attributeFilter: ['class'] })
  }

  engine.add(view)
  engine.wake()

  teardown = () => {
    disposed = true
    clearTimeout(page.settleTimer)
    ro.disconnect()
    io?.disconnect()
    previewMo?.disconnect()
    window.removeEventListener('scroll', onScroll, { capture: true })
    engine.remove(view)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    if (layerEl) {
      layerEl.style.clipPath = ''
      layerEl.style.opacity = ''
    }
    delete host.dataset.glassCardReady
    delete host.dataset.glassTone
    webglReady.value = false
    emit('ready', false)
    repaintFn = null
  }
}

function unmountCard(): void {
  teardown?.()
  teardown = null
  if (labHeld) {
    releaseGlassTestLab()
    labHeld = false
  }
}

watch(enabled, (on) => {
  if (on) mountCard()
  else unmountCard()
})

watch(
  () => [
    glassOptics.glassBackdropMode,
    glassOptics.cardFrost,
    glassOptics.auroraIntensity,
    glassOptics.acrylicTintAlpha,
    glassOptics.collapsedAlpha,
    glassOptics.expandedAlpha,
    glassOptics.refract,
    glassOptics.dispersion,
    glassOptics.mirror,
    glassOptics.specular,
    glassOptics.bevel,
    glassOptics.magnify,
    glassOptics.frost,
    glassOptics.caustic,
    glassOptics.causticIntensity,
    props.tint,
    props.blur,
    props.refractionScale,
    props.bendCurve,
    props.bendDepth,
    props.saturation,
    props.radius,
    props.notchAnchor,
    props.tone,
    props.suspended,
    props.moving,
    props.auroraMode,
    props.auroraIntensity,
    props.desktopBackdropMode,
    props.live,
  ],
  () => {
    repaintFn?.(true)
  },
)

watch(desktopBackdropRevision, () => {
  if (props.desktopBackdropMode && isDesktop && !props.suspended) {
    repaintFn?.(true)
  }
})

/**
 * 解除挂起时的显式淡入。
 *
 * 流晶 split 结算交接会把静止玻璃从挂起状态放出来，但它重绘要重新抓取桌面背景（acrylic，
 * 实测 ~90ms 才收敛），第一帧是又暗又饱和的错误材质。而 `visibility: hidden` → 可见 时
 * 浏览器不会补 opacity 过渡（元素此前从未参与渲染，没有起始值），CSS 里的 transition 因此
 * 不生效，材质会硬切 —— 整壳掉一档亮度。
 *
 * 所以这里自己走两步：先以 opacity: 0 渲染两帧建立起始值，再用 200ms 淡入，让那 90ms 的
 * 收敛期只占很低的不透明度，视觉上是连续爬升而不是塌陷。
 */
let unsuspendRaf = 0
let unsuspendTimer: ReturnType<typeof setTimeout> | null = null

function clearUnsuspendFade() {
  if (unsuspendRaf) {
    cancelAnimationFrame(unsuspendRaf)
    unsuspendRaf = 0
  }
  if (unsuspendTimer) {
    clearTimeout(unsuspendTimer)
    unsuspendTimer = null
  }
  const el = surfaceLayerRef.value
  if (!el) return
  el.style.transition = ''
  el.style.opacity = ''
  el.style.visibility = ''
}

watch(
  () => props.suspended,
  (suspended, wasSuspended) => {
    clearUnsuspendFade()
    if (suspended || !wasSuspended) return
    const el = surfaceLayerRef.value
    if (!el) return
    el.style.transition = 'none'
    el.style.opacity = '0'
    el.style.visibility = 'visible'
    unsuspendRaf = requestAnimationFrame(() => {
      unsuspendRaf = requestAnimationFrame(() => {
        unsuspendRaf = 0
        el.style.transition = 'opacity 200ms cubic-bezier(0.33, 0, 0.2, 1)'
        el.style.opacity = '1'
        unsuspendTimer = setTimeout(() => {
          clearUnsuspendFade()
        }, 260)
      })
    })
  },
)

watch(
  () => props.backdropRevision,
  () => {
    repaintFn?.(true)
  },
)

onMounted(() => {
  if (enabled.value) mountCard()
})

onBeforeUnmount(() => {
  clearUnsuspendFade()
  unmountCard()
})

defineExpose({
  repaint: (forceSnapshot = true) => repaintFn?.(forceSnapshot),
  syncFrame: () => repaintFn?.(false),
  ready: webglReady,
})
</script>

<template>
  <div
    v-if="surfaceOnly"
    ref="surfaceLayerEl"
    class="lg-card-surface-layer"
    :class="{ 'is-suspended': suspended }"
    aria-hidden="true"
  >
    <canvas ref="canvasEl" class="lg-card-canvas is-surface-only" aria-hidden="true" />
  </div>
  <div
    v-else
    ref="rootEl"
    class="lg-card"
    :class="{ 'is-ready': webglReady }"
    :style="fallbackStyle"
    data-glass-host=""
  >
    <canvas ref="canvasEl" class="lg-card-canvas" aria-hidden="true" />
    <span class="lg-card-shadow" aria-hidden="true" />
    <div class="lg-card-content">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.lg-card {
  position: relative;
  isolation: isolate;
  border-radius: 24px;
  background: color-mix(in srgb, #ffffff var(--lg-card-tint, 85%), transparent);
  backdrop-filter: blur(var(--lg-card-blur, 3px)) saturate(150%);
  -webkit-backdrop-filter: blur(var(--lg-card-blur, 3px)) saturate(150%);
  border: 1px solid rgba(15, 23, 42, 0.1);
  color: #141923;
}

.lg-card[data-glass-tone='dark'] {
  background: color-mix(in srgb, #282828 var(--lg-card-tint, 62%), transparent);
  border-color: rgba(255, 255, 255, 0.36);
  color: #f8fafc;
}

.lg-card.is-ready,
.lg-card[data-glass-card-ready] {
  background: transparent !important;
  border-color: transparent !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}

.lg-card-surface-layer {
  position: absolute;
  inset: 0;
  z-index: 0;
  border-radius: inherit;
  pointer-events: none;
  overflow: hidden;
}

.lg-card-surface-layer.is-suspended {
  opacity: 0;
  visibility: hidden;
  /* 只保留挂起方向的 80ms 淡出（visibility 同时隐藏，肉眼不可见）；解除挂起时必须原子恢复，
     否则流晶 split 展开收尾时拉伸画布已清空、静态玻璃仍从 0 淡入，整壳会暗闪 1~2 帧。 */
  transition: opacity 80ms ease;
}

.lg-card-canvas {
  position: absolute;
  z-index: 0;
  max-width: none;
  pointer-events: none;
  width: 0;
  height: 0;
}

.lg-card-shadow {
  position: absolute;
  inset: 0;
  z-index: -2;
  border-radius: inherit;
  pointer-events: none;
  box-shadow:
    0 16.5px 36px rgba(0, 0, 0, 0.08),
    0 26.4px 55.9px rgba(0, 0, 0, 0.08);
}

.lg-card-content {
  position: relative;
  z-index: 1;
}
</style>
