/**
 * 流晶「桌面折射（路线 1B）」前端穿透帧管理与 WebGL2 像素对齐桥接层。
 *
 * 职责：
 * 1. 通过 Tauri 二进制 IPC (`capture_crystal_backdrop`) 拉取 Rust Magnification API 捕获的
 *    灵动岛正背后真实桌面 RGBA 帧（28 字节小端头 + RGBA 负载），静态桌面仅回 28 字节零 GPU 上传；
 * 2. 严格单飞（in-flight guard）自适应帧率：展开/移动期 ~20fps，收起待机 ~12fps；
 *    切离模式/主题、隐藏窗口或组件卸载时立即停机并通知 Rust 释放放大镜线程（0% CPU）；
 * 3. 提供像素级精确坐标映射 `paintDesktopBackdropRegion`，确保 `floating` / `notch` / `split`
 *    （顶栏母舰与下方悬浮卡）以及 100%/125%/150% DPI 下玻璃内折射画面与背后真实桌面 0px 错位。
 */
import { ref } from 'vue'
import { invokeHost, isDesktop } from '@/lib/desktop/desktop'

const HEADER_BYTES = 28
const DEFAULT_PAD_CSS = 24
const DEFAULT_MAX_EDGE = 768

/** 流晶桌面折射自适应前景极性：light = 浅底深墨字；dark = 深底高对比亮白字。 */
export type CrystalBackdropTone = 'light' | 'dark'

/** 滞回判定阈值：避免中灰桌面窗口边缘引起明暗高频闪烁。 */
export const BACKDROP_TONE_DARK_THRESHOLD = 0.48
export const BACKDROP_TONE_LIGHT_THRESHOLD = 0.56

/**
 * 明暗极性采样带的最大高度（CSS px）。
 *
 * 灵动岛/下卡的高度会随页面内容做弹簧流形变化（例如「应用」较高、「剪贴板」较矮）。
 * 若按整个宿主矩形取平均亮度，跨亮暗交界桌面时页面长高会瞬间把亮区占比压下去，
 * 极性被误判为 dark，顶部玻璃立刻压成近黑块；切回矮页又翻回 light——即高频闪黑。
 * 因此极性只采样锚定在宿主顶部的固定高度带：顶栏/卡头所在的区域才是用户视线落点，
 * 且该带不随页面高度变化，彻底消除「高度→亮度→极性」的耦合。
 */
export const BACKDROP_TONE_SAMPLE_BAND_CSS = 96

/** 将极性采样矩形裁剪为锚定顶部、最多 {@link BACKDROP_TONE_SAMPLE_BAND_CSS} 高的稳定带。 */
export function clampBackdropToneSampleRect(rect: DesktopBackdropRect): DesktopBackdropRect {
  if (!(rect.width > 0) || !(rect.height > 0)) return rect
  if (rect.height <= BACKDROP_TONE_SAMPLE_BAND_CSS) return rect
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: BACKDROP_TONE_SAMPLE_BAND_CSS,
  }
}

/** 正文带起点（CSS px）：顶带之下、列表/正文真正落笔的区域。 */
export const BACKDROP_TONE_CONTENT_BAND_TOP_CSS = 96

/** 正文带高度（CSS px）：覆盖剪贴板/便签/音频等面板的主要文字行。 */
export const BACKDROP_TONE_CONTENT_BAND_HEIGHT_CSS = 240

/**
 * 正文带采样矩形：与顶带一样**锚定宿主顶部**（96~336px 固定区间），
 * 因此不会像整矩形取平均那样随页面高度变化而抖动极性。
 *
 * 背景：只采样顶带时，面板顶部落在亮桌面/亮壁纸、正文区落在深色窗口上（真实桌面
 * 剪贴板实测：顶带亮青色壁纸 + 下半屏深色终端），极性被判成 light，深色正文压在
 * 深色玻璃上几乎不可读。正文带用于把「文字真正所在区域」的亮度纳入判定。
 */
export function clampBackdropToneContentRect(rect: DesktopBackdropRect): DesktopBackdropRect {
  if (!(rect.width > 0) || !(rect.height > 0)) return rect
  const top = rect.top + BACKDROP_TONE_CONTENT_BAND_TOP_CSS
  const available = rect.top + rect.height - top
  if (available < 48) return clampBackdropToneSampleRect(rect)
  return {
    left: rect.left,
    top,
    width: rect.width,
    height: Math.min(BACKDROP_TONE_CONTENT_BAND_HEIGHT_CSS, available),
  }
}

export interface DesktopBackdropRect {
  left: number
  top: number
  width: number
  height: number
}

/**
 * 桌面折射抓帧的稳定最小高度（CSS px）。
 *
 * 灵动岛各页展开态最大包络实测约 522 CSS（应用 375 / 剪贴板 522）。
 * 若抓帧区域高度跟随当前页收缩，从矮页切到高页的瞬间，卡片向下新撑出的
 * 底部像素不在上一帧纹理内：WebGL 底图该区域仍为透明，会露出宿主的浅色
 * 玻璃底，形成 100~250ms 的白色底块/白晕，直到下一次 Rust 抓帧回传。
 * 因此抓帧高度恒定取「展开态最大高度 + 余量」，矮页时不收缩，高页增长
 * 始终落在已就绪的桌面像素内。
 */
export const CRYSTAL_CAPTURE_MIN_HEIGHT_CSS = 640

/** 将抓帧矩形的高度抬升到稳定下限（不缩小当前高度，且不越过屏幕底沿）。 */
export function stabilizeBackdropCaptureRect(
  rect: DesktopBackdropRect,
  minHeight: number = CRYSTAL_CAPTURE_MIN_HEIGHT_CSS,
  maxBottom: number = Number.POSITIVE_INFINITY,
): DesktopBackdropRect {
  if (!(rect.width > 0) || !(rect.height > 0) || !(minHeight > 0)) return rect
  const room = maxBottom - rect.top
  const target = Number.isFinite(room) && room > 0 ? Math.min(minHeight, room) : minHeight
  if (rect.height >= target) return rect
  return { ...rect, height: target }
}

/** 纹理边缘延展的一次绘制：把帧的最外行/列拉伸到未覆盖区域，严禁露白或回绕。 */
export interface BackdropEdgeFill {
  sx: number
  sy: number
  sw: number
  sh: number
  dx: number
  dy: number
  dw: number
  dh: number
}

export interface BackdropPaintFrame {
  destX: number
  destY: number
  destW: number
  destH: number
  pixelWidth: number
  pixelHeight: number
}

export interface BackdropPaintCanvas {
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * 纯函数：计算「帧未覆盖的画布区域」如何用帧的最外行/列（CLAMP_TO_EDGE 语义）补齐。
 * 卡片高度瞬增超过旧帧高度时，底部缺口会用帧底行真实桌面像素延展，而不是透明/白色。
 */
export function computeBackdropEdgeFills(
  frame: BackdropPaintFrame,
  canvas: BackdropPaintCanvas,
): BackdropEdgeFill[] {
  const fills: BackdropEdgeFill[] = []
  if (
    !(frame.destW > 0) ||
    !(frame.destH > 0) ||
    frame.pixelWidth < 1 ||
    frame.pixelHeight < 1 ||
    !(canvas.right > canvas.left) ||
    !(canvas.bottom > canvas.top)
  ) {
    return fills
  }
  const frameRight = frame.destX + frame.destW
  const frameBottom = frame.destY + frame.destH
  if (frame.destY > canvas.top) {
    const dh = Math.ceil(frame.destY - canvas.top) + 1
    fills.push({
      sx: 0,
      sy: 0,
      sw: frame.pixelWidth,
      sh: Math.max(1, Math.min(2, frame.pixelHeight)),
      dx: frame.destX,
      dy: canvas.top,
      dw: frame.destW,
      dh,
    })
  }
  if (frameBottom < canvas.bottom) {
    const sy = Math.max(0, frame.pixelHeight - 2)
    fills.push({
      sx: 0,
      sy,
      sw: frame.pixelWidth,
      sh: frame.pixelHeight - sy,
      dx: frame.destX,
      dy: frameBottom,
      dw: frame.destW,
      dh: canvas.bottom - frameBottom,
    })
  }
  if (frame.destX > canvas.left) {
    fills.push({
      sx: 0,
      sy: 0,
      sw: Math.max(1, Math.min(2, frame.pixelWidth)),
      sh: frame.pixelHeight,
      dx: canvas.left,
      dy: canvas.top,
      dw: frame.destX - canvas.left,
      dh: canvas.bottom - canvas.top,
    })
  }
  if (frameRight < canvas.right) {
    const sx = Math.max(0, frame.pixelWidth - 2)
    fills.push({
      sx,
      sy: 0,
      sw: frame.pixelWidth - sx,
      sh: frame.pixelHeight,
      dx: frameRight,
      dy: canvas.top,
      dw: canvas.right - frameRight,
      dh: canvas.bottom - canvas.top,
    })
  }
  return fills
}

/**
 * 抓帧异常保护：Magnifier 在窗口尺寸/源矩形突变后的极少数帧会把顶部一段渲染成
 * 纯黑（实测整宽、约 100px，桌面本身仍是亮色）。若直接应用，玻璃顶部会瞬间压黑、
 * 明暗极性也会被误翻转。这里用「上一帧顶部很亮 + 新帧顶部纯黑」的突变特征识别
 * 这类瞬时坏帧并丢弃，保留上一帧继续显示；连续丢弃超过上限后强制接受，
 * 保证真实切换到黑底桌面时不会永久卡住。
 */
export const BACKDROP_TOP_BAND_RATIO = 0.1
export const BACKDROP_TOP_BAND_BRIGHT_LUMA = 0.25
export const BACKDROP_TOP_BAND_BLACK_LUMA = 0.03
export const BACKDROP_TOP_BAND_MAX_DROPS = 8

/** 采样 RGBA 帧顶部 {@link BACKDROP_TOP_BAND_RATIO} 区域的平均相对亮度（0..1）。 */
export function computeTopBandLumaFromRgba(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
): number | null {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return null
  const bandRows = Math.max(1, Math.floor(height * BACKDROP_TOP_BAND_RATIO))
  const cols = Math.min(width, 16)
  const stepX = Math.max(1, Math.floor(width / cols))
  const stepY = Math.max(1, Math.floor(bandRows / 8))
  let sum = 0
  let count = 0
  for (let row = 0; row < bandRows; row += stepY) {
    const offset = row * width
    for (let col = 0; col < width; col += stepX) {
      const i = (offset + col) * 4
      sum += 0.2126 * (rgba[i] / 255) + 0.7152 * (rgba[i + 1] / 255) + 0.0722 * (rgba[i + 2] / 255)
      count += 1
    }
  }
  return count > 0 ? sum / count : null
}

/** 纯函数：判断新帧是否为「亮→纯黑」的瞬时抓帧坏帧。 */
export function shouldDropBackdropFrame(
  previousTopLuma: number | null,
  nextTopLuma: number | null,
  consecutiveDrops: number,
): boolean {
  if (previousTopLuma === null || nextTopLuma === null) return false
  if (consecutiveDrops >= BACKDROP_TOP_BAND_MAX_DROPS) return false
  return previousTopLuma > BACKDROP_TOP_BAND_BRIGHT_LUMA && nextTopLuma < BACKDROP_TOP_BAND_BLACK_LUMA
}

export interface DesktopBackdropFrameState {
  canvas: HTMLCanvasElement | null
  ctx: CanvasRenderingContext2D | null
  imageData: ImageData | null
  pixelWidth: number
  pixelHeight: number
  originCssX: number
  originCssY: number
  cssWidth: number
  cssHeight: number
  hasFrame: boolean
  /** 最近一帧顶部采样带的平均亮度，用于识别「亮→纯黑」的瞬时坏帧。 */
  topBandLuma: number | null
  /** 连续丢弃的疑似坏帧数量。 */
  suspectDrops: number
}

const frameState: DesktopBackdropFrameState = {
  canvas: null,
  ctx: null,
  imageData: null,
  pixelWidth: 0,
  pixelHeight: 0,
  originCssX: 0,
  originCssY: 0,
  cssWidth: 0,
  cssHeight: 0,
  hasFrame: false,
  topBandLuma: null,
  suspectDrops: 0,
}

/** 仅当 Rust 返回 `changed = 1` 的新像素帧时自增，驱动挂载的 WebGL2 玻璃卡刷新底图。 */
export const desktopBackdropRevision = ref(0)

/** 最近一帧端到端 IPC + 解码耗时（ms，供调试/实机验收查询）。 */
export const desktopBackdropLastFrameMs = ref(0)

/** 桌面折射自适应明暗极性切换版本号，用于零开销唤醒岛内 LiquidGlassLens / ButtonGroup 刷新底色。 */
export const desktopBackdropToneRevision = ref(0)

export function notifyDesktopBackdropToneChanged(): void {
  desktopBackdropToneRevision.value += 1
}

/** 判定元素当前是否位于桌面折射深底自适应作用域内（支持 split 顶栏与下卡独立极性）。 */
export function isHostInDarkBackdrop(el: Element | null | undefined): boolean {
  if (!el) return false
  const host = el.closest<HTMLElement>('[data-crystal-backdrop-tone]')
  return host?.dataset.crystalBackdropTone === 'dark'
}

/**
 * 纯函数：从 RGBA 像素缓冲区中按轻量均匀网格采样目标 CSS 矩形区域的平均相对亮度（0..1）。
 * 避开最外圈 8% 边缘，固定最多采样 10×6 = 60 个像素点，耗时 < 0.01ms，零内存分配。
 */
export function computeRegionLumaFromRgba(
  rgba: Uint8Array | Uint8ClampedArray,
  pixelWidth: number,
  pixelHeight: number,
  originCssX: number,
  originCssY: number,
  cssWidth: number,
  cssHeight: number,
  rect: DesktopBackdropRect,
): number | null {
  if (
    pixelWidth <= 0 ||
    pixelHeight <= 0 ||
    cssWidth <= 0 ||
    cssHeight <= 0 ||
    rect.width <= 0 ||
    rect.height <= 0 ||
    rgba.length < pixelWidth * pixelHeight * 4
  ) {
    return null
  }

  const scaleX = pixelWidth / cssWidth
  const scaleY = pixelHeight / cssHeight

  const rawX0 = (rect.left - originCssX) * scaleX
  const rawY0 = (rect.top - originCssY) * scaleY
  const rawX1 = (rect.left + rect.width - originCssX) * scaleX
  const rawY1 = (rect.top + rect.height - originCssY) * scaleY

  const clampedX0 = Math.max(0, Math.min(pixelWidth - 1, rawX0))
  const clampedY0 = Math.max(0, Math.min(pixelHeight - 1, rawY0))
  const clampedX1 = Math.max(0, Math.min(pixelWidth - 1, rawX1))
  const clampedY1 = Math.max(0, Math.min(pixelHeight - 1, rawY1))

  const spanX = clampedX1 - clampedX0
  const spanY = clampedY1 - clampedY0
  if (spanX < 1 || spanY < 1) return null

  const insetX = spanX * 0.08
  const insetY = spanY * 0.08
  const startX = clampedX0 + insetX
  const startY = clampedY0 + insetY
  const sampleW = Math.max(1, spanX - insetX * 2)
  const sampleH = Math.max(1, spanY - insetY * 2)

  const cols = 10
  const rows = 6
  let sum = 0
  let count = 0

  for (let row = 0; row < rows; row++) {
    const py = Math.min(pixelHeight - 1, Math.max(0, Math.round(startY + ((row + 0.5) / rows) * sampleH)))
    const rowOffset = py * pixelWidth
    for (let col = 0; col < cols; col++) {
      const px = Math.min(pixelWidth - 1, Math.max(0, Math.round(startX + ((col + 0.5) / cols) * sampleW)))
      const idx = (rowOffset + px) * 4
      const r = rgba[idx] / 255
      const g = rgba[idx + 1] / 255
      const b = rgba[idx + 2] / 255
      sum += 0.2126 * r + 0.7152 * g + 0.0722 * b
      count += 1
    }
  }

  return count > 0 ? sum / count : null
}

/** 对当前共享桌面穿透帧中的指定客户端 CSS 矩形采样平均相对亮度（0..1）。 */
export function sampleDesktopBackdropLuma(rect: DesktopBackdropRect): number | null {
  if (!hasDesktopBackdropFrame() || !frameState.imageData) return null
  return computeRegionLumaFromRgba(
    frameState.imageData.data,
    frameState.pixelWidth,
    frameState.pixelHeight,
    frameState.originCssX,
    frameState.originCssY,
    frameState.cssWidth,
    frameState.cssHeight,
    rect,
  )
}

/**
 * 带滞回区间的明暗极性判定（防中灰背景抖动）：
 * - 非桌面折射模式一律返回 `light`；
 * - `light` 下当 `luma < 0.48` 切入 `dark`；
 * - `dark` 下当 `luma > 0.56` 切回 `light`。
 */
export function resolveBackdropToneWithHysteresis(
  luma: number | null,
  currentTone: CrystalBackdropTone,
  enabled: boolean,
): CrystalBackdropTone {
  if (!enabled) return 'light'
  if (luma === null || !Number.isFinite(luma)) return currentTone
  if (currentTone === 'dark') {
    return luma > BACKDROP_TONE_LIGHT_THRESHOLD ? 'light' : 'dark'
  }
  return luma < BACKDROP_TONE_DARK_THRESHOLD ? 'dark' : 'light'
}

export function hasDesktopBackdropFrame(): boolean {
  return frameState.hasFrame && !!frameState.canvas && frameState.pixelWidth > 0 && frameState.pixelHeight > 0
}

function toUint8Array(raw: unknown): Uint8Array | null {
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw)
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
  }
  if (Array.isArray(raw)) {
    return Uint8Array.from(raw as number[])
  }
  return null
}

/** 解析 28 字节小端序响应头与 RGBA 像素并写入共享离屏 Canvas。返回是否写入了新帧。 */
export function applyDesktopBackdropPacket(raw: unknown): boolean {
  const bytes = toUint8Array(raw)
  if (!bytes || bytes.byteLength < HEADER_BYTES) return false

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = view.getUint32(0, true)
  const height = view.getUint32(4, true)
  const changed = view.getUint32(8, true)
  const originCssX = view.getFloat32(12, true)
  const originCssY = view.getFloat32(16, true)
  const cssWidth = view.getFloat32(20, true)
  const cssHeight = view.getFloat32(24, true)

  if (width === 0 || height === 0 || cssWidth <= 0 || cssHeight <= 0) {
    return false
  }

  // 画面哈希未变但仍同步最新逻辑坐标，跳过昂贵的 putImageData 与 GPU 纹理上传
  if (changed === 0) {
    frameState.originCssX = originCssX
    frameState.originCssY = originCssY
    frameState.cssWidth = cssWidth
    frameState.cssHeight = cssHeight
    return false
  }

  const expectedPayload = width * height * 4
  if (bytes.byteLength < HEADER_BYTES + expectedPayload) return false

  const pixels = bytes.subarray(HEADER_BYTES, HEADER_BYTES + expectedPayload)
  const nextTopLuma = computeTopBandLumaFromRgba(pixels, width, height)
  if (
    frameState.hasFrame &&
    shouldDropBackdropFrame(frameState.topBandLuma, nextTopLuma, frameState.suspectDrops)
  ) {
    // 顶部整段纯黑的瞬时坏帧：保留上一帧像素，绝不写帧/自增版本号，
    // 避免玻璃顶部闪黑与明暗极性误翻转。
    frameState.suspectDrops += 1
    return false
  }
  frameState.suspectDrops = 0

  if (typeof document === 'undefined') return false
  if (!frameState.canvas) {
    frameState.canvas = document.createElement('canvas')
    frameState.ctx = frameState.canvas.getContext('2d')
  }
  const canvas = frameState.canvas
  const ctx = frameState.ctx
  if (!canvas || !ctx) return false

  if (
    canvas.width !== width ||
    canvas.height !== height ||
    !frameState.imageData ||
    frameState.imageData.width !== width ||
    frameState.imageData.height !== height
  ) {
    canvas.width = width
    canvas.height = height
    frameState.imageData = ctx.createImageData(width, height)
  }

  frameState.imageData.data.set(pixels)
  ctx.putImageData(frameState.imageData, 0, 0)

  frameState.pixelWidth = width
  frameState.pixelHeight = height
  frameState.originCssX = originCssX
  frameState.originCssY = originCssY
  frameState.cssWidth = cssWidth
  frameState.cssHeight = cssHeight
  frameState.topBandLuma = nextTopLuma
  frameState.hasFrame = true
  desktopBackdropRevision.value += 1
  return true
}

/** 清空缓存帧（切离桌面折射或停机时释放离屏画布内存）。 */
export function clearDesktopBackdropFrame(): void {
  frameState.hasFrame = false
  frameState.pixelWidth = 0
  frameState.pixelHeight = 0
  frameState.imageData = null
  frameState.topBandLuma = null
  frameState.suspectDrops = 0
  if (frameState.canvas) {
    frameState.canvas.width = 1
    frameState.canvas.height = 1
  }
}

/**
 * 将共享穿透帧中恰好对应 `hostRect`（`bar` 客户端 CSS 逻辑坐标）及四周折射余量的那块桌面像素，
 * 精确 1:1 映射绘制到 WebGL2 底层 `back` 画布（坐标系原点已平移至宿主左上角）。
 */
export function paintDesktopBackdropRegion(
  back: CanvasRenderingContext2D,
  hostRect: DesktopBackdropRect,
  padX: number,
  effPadTop: number,
  w: number,
  h: number,
  spareX: number,
  padBottom: number,
  darkFallback = false,
): boolean {
  const totalW = w + 2 * padX + spareX
  const totalH = h + effPadTop + padBottom
  const frameCanvas = frameState.canvas
  if (!hasDesktopBackdropFrame() || !frameCanvas) {
    // 首帧尚未到达或平台降级时，严格按当前明暗极性保底：暗底绘深烟熏基底，绝不在暗色桌面上闪出亮白块
    const grad = back.createLinearGradient(-padX, -effPadTop, w + padX, h + padBottom)
    if (darkFallback) {
      grad.addColorStop(0, '#141924')
      grad.addColorStop(1, '#0f141e')
    } else {
      grad.addColorStop(0, '#eef4fb')
      grad.addColorStop(1, '#e6eef8')
    }
    back.fillStyle = grad
    back.fillRect(-padX, -effPadTop, totalW, totalH)
    return false
  }

  const frame = frameState
  const pxPerCssX = frame.pixelWidth / frame.cssWidth
  const pxPerCssY = frame.pixelHeight / frame.cssHeight

  // 整个捕获画布映射回当前 host 局部坐标系中的矩形位置
  const destX = frame.originCssX - hostRect.left
  const destY = frame.originCssY - hostRect.top
  const destW = frame.cssWidth
  const destH = frame.cssHeight

  // 帧未覆盖的外扩余量（卡片瞬增高时的底部缺口、贴顶时的顶部余量、左右余量）
  // 一律用帧最外行/列延展补齐，等价 CLAMP_TO_EDGE；绝不留透明/白底，也绝不回绕采样。
  back.save()
  back.imageSmoothingEnabled = true
  back.imageSmoothingQuality = 'medium'
  const fills = computeBackdropEdgeFills(
    { destX, destY, destW, destH, pixelWidth: frame.pixelWidth, pixelHeight: frame.pixelHeight },
    { left: -padX, top: -effPadTop, right: w + padX + spareX, bottom: h + padBottom },
  )
  for (const fill of fills) {
    back.drawImage(
      frameCanvas,
      fill.sx,
      fill.sy,
      fill.sw,
      fill.sh,
      fill.dx,
      fill.dy,
      fill.dw,
      fill.dh,
    )
  }

  // 主区域：直接将捕获帧严丝合缝贴在它在 host 局部坐标中的精确位置
  // （利用 Canvas 2D 硬件裁剪，只采样可视区，完全避免手动源裁剪越界抖动）
  if (pxPerCssX > 0 && pxPerCssY > 0) {
    back.drawImage(frameCanvas, destX, destY, destW, destH)
  }
  back.restore()
  return true
}

export interface DesktopBackdropLoopOptions {
  /** 返回当前需要抓帧的灵动岛客户端 CSS 包络矩形；返回 null 表示暂不抓取。 */
  getRegion: () => DesktopBackdropRect | null
  /** 返回当前是否处于活跃态（展开/动效中，提升至 ~20fps；收起待机降至 ~12fps）。 */
  isHighRate: () => boolean
}

let loopActive = false
let loopTimer: number | null = null
let inFlight = false
let forceNextFrame = true
let activeOptions: DesktopBackdropLoopOptions | null = null
let loopSessionId = 0

function scheduleNextTick(sessionId: number): void {
  if (!loopActive || sessionId !== loopSessionId) return
  const intervalMs = activeOptions?.isHighRate() ? 48 : 85
  loopTimer = window.setTimeout(() => {
    loopTimer = null
    void runCaptureTick(sessionId)
  }, intervalMs)
}

async function runCaptureTick(sessionId: number): Promise<void> {
  if (!loopActive || sessionId !== loopSessionId || inFlight) return
  const region = activeOptions?.getRegion() ?? null
  if (!region || region.width < 8 || region.height < 8) {
    scheduleNextTick(sessionId)
    return
  }

  inFlight = true
  const force = forceNextFrame
  forceNextFrame = false
  const t0 = performance.now()
  try {
    const raw = await invokeHost<ArrayBuffer>('capture_crystal_backdrop', {
      req: {
        x: region.left,
        y: region.top,
        width: region.width,
        height: region.height,
        padPx: DEFAULT_PAD_CSS,
        maxEdge: DEFAULT_MAX_EDGE,
        force,
      },
    })
    if (loopActive && sessionId === loopSessionId) {
      applyDesktopBackdropPacket(raw)
      desktopBackdropLastFrameMs.value = performance.now() - t0
    }
  } catch {
    // 捕获失败静默降级，不打断界面与交互
  } finally {
    inFlight = false
    scheduleNextTick(sessionId)
  }
}

/** 启动路线 1B 桌面折射穿透抓帧循环（仅桌面 Tauri 环境生效）。 */
export function startDesktopBackdropLoop(options: DesktopBackdropLoopOptions): void {
  activeOptions = options
  if (!isDesktop) return
  if (loopActive) {
    forceNextFrame = true
    return
  }
  loopActive = true
  forceNextFrame = true
  const sid = ++loopSessionId
  void invokeHost<boolean>('set_crystal_backdrop_capture', { enabled: true })
    .then((ok) => {
      if (!loopActive || sid !== loopSessionId) return
      if (ok) {
        void runCaptureTick(sid)
      }
    })
    .catch(() => {})
}

/** 立即触发一次桌面折射刷新（例如展开/收起几何突变时零延迟对齐）。 */
export function kickDesktopBackdropCapture(): void {
  if (!loopActive || !isDesktop) return
  forceNextFrame = true
  if (!inFlight) {
    if (loopTimer !== null) {
      clearTimeout(loopTimer)
      loopTimer = null
    }
    void runCaptureTick(loopSessionId)
  }
}

/** 暂停穿透抓帧轮询并释放放大镜后台线程（CPU 归 0%），但保留最后一帧桌面缓存供细线唤醒零白闪复用。 */
export function pauseDesktopBackdropLoop(): void {
  const wasActive = loopActive
  loopActive = false
  loopSessionId += 1
  activeOptions = null
  if (loopTimer !== null) {
    clearTimeout(loopTimer)
    loopTimer = null
  }
  if (isDesktop && wasActive) {
    void invokeHost<boolean>('set_crystal_backdrop_capture', { enabled: false }).catch(() => {})
  }
}

/** 彻底停止穿透抓帧循环、清空帧缓存并释放 Rust 放大镜后台线程（CPU 归 0%）。 */
export function stopDesktopBackdropLoop(): void {
  const wasActive = loopActive
  loopActive = false
  loopSessionId += 1
  activeOptions = null
  if (loopTimer !== null) {
    clearTimeout(loopTimer)
    loopTimer = null
  }
  clearDesktopBackdropFrame()
  if (isDesktop && wasActive) {
    void invokeHost<boolean>('set_crystal_backdrop_capture', { enabled: false }).catch(() => {})
  }
}
