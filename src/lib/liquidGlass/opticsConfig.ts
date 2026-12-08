/**
 * 液态玻璃统一光学参数配置模块（独立响应式单例 + localStorage 持久化）。
 *
 * 职责：
 * 1. 锁定主人定版默认光学参数，提供 4 套官方/精选预设；
 * 2. 支持 8 项核心光学参数手动滑块实时微调，所有液态玻璃组件（GlassTabs、GlassButton、
 *    GlassActionButton、GlassSlideToConfirm、GlassSwitch、GlassSlider）共用同一套配置；
 * 3. 自动本地暂存至 localStorage，便于后续直接接入设置页供用户随时选预设或微调。
 */
import { computed, reactive, watch } from 'vue'
import { emitHost, invokeHost, isDesktop, listenHost } from '@/lib/desktop/desktop'
import { clamp } from './vendor/engine'

/** 流晶灵动岛玻璃背景三模式：纯净丝纸 / 彩光折射 / 桌面折射（兼容旧持久化键值 `acrylic`）。 */
export type GlassBackdropMode = 'caustic' | 'aurora' | 'acrylic'

/** 玻璃底板模式选项清单（极简 4 字短标签，供设置页分段控件消费）。 */
export const GLASS_BACKDROP_MODES: readonly { id: GlassBackdropMode; label: string }[] = [
  { id: 'caustic', label: '纯净丝纸' },
  { id: 'aurora', label: '彩光折射' },
  { id: 'acrylic', label: '桌面折射' },
]

export function isGlassBackdropMode(value: unknown): value is GlassBackdropMode {
  return value === 'caustic' || value === 'aurora' || value === 'acrylic'
}

/** 可实时调节的液态玻璃光学参数（含底板三模式、卡片磨砂/彩光/毛玻璃参数、双态底透度、8 项核心光学与丝纸焦散）。 */
export interface GlassOpticsConfig {
  /** 灵动岛玻璃背景模式：纯净丝纸（默认） / 彩光折射 / 桌面折射 */
  glassBackdropMode: GlassBackdropMode
  /** 卡片 32-tap 螺旋磨砂强度（0.0 ~ 1.0，默认 0.36） */
  cardFrost: number
  /** 彩光折射模式底层柔彩光斑浓度（0.0 ~ 1.0，默认 0.68） */
  auroraIntensity: number
  /** 桌面折射模式浅色薄霜白雾浓度（0 ~ 210，默认 92；调低更通透、调高更护眼易读） */
  acrylicTintAlpha: number
  /** 收起态胶囊亮冰白玻璃底透度（0.15 ~ 0.96，默认 0.78，兼顾通透与深色窗口前锐利可读） */
  collapsedAlpha: number
  /** 展开态面板丝纸水光底透度（0.50 ~ 0.99，默认 0.94，彻底隔绝背后窗口文字重影） */
  expandedAlpha: number
  /** 边缘折射强度（设计单位，定版默认 20；0 = 无边缘折弯） */
  refract: number
  /** 彩虹色散强度（0 = 彻底消除 RGB 彩虹锯齿点；定版默认 0.09） */
  dispersion: number
  /** 边缘环境反光倍率（tune.mirror：0 = 关闭镜像，1 = 默认） */
  mirror: number
  /** 边缘高光与亮线倍率（同步控制 rim / fresnel / reflection：0~2，默认 1） */
  specular: number
  /** 斜面厚度 Bevel（设计单位，定版默认 54） */
  bevel: number
  /** 中心放大率（refraction.magnify：0 = 不放大，定版默认 0.125） */
  magnify: number
  /** 轻微磨砂（0 = 纯清透；>0 柔化边缘文字锯齿并带轻微磨砂柔焦） */
  frost: number
  /** 底部焦散倍率（tune.caustic：0 = 关闭，1 = 默认） */
  caustic: number
  /** 设置窗丝纸焦散水光背景强度（0.4 ~ 2.5，默认 1.1） */
  causticIntensity: number
  /** 设置窗丝纸焦散水光背景流速（0.3 ~ 3.5，默认 1.6） */
  causticSpeed: number
}

export type GlassOpticsNumericKey = Exclude<keyof GlassOpticsConfig, 'glassBackdropMode'>

export type GlassCoreOpticsConfig = Omit<
  GlassOpticsConfig,
  'glassBackdropMode' | 'causticSpeed'
>

export type GlassOpticsPresetId = 'locked' | 'official' | 'pure' | 'soft'

export interface GlassOpticsPreset {
  id: GlassOpticsPresetId
  label: string
  description: string
  values: Readonly<GlassCoreOpticsConfig>
}

export interface GlassOpticsSliderSpec<K extends GlassOpticsNumericKey = GlassOpticsNumericKey> {
  key: K
  label: string
  hint: string
  min: number
  max: number
  step: number
  digits: number
}

const STORAGE_KEY = 'desktophub.liquidGlass.optics.v1'
const OPTICS_SYNC_EVENT = 'crystal-optics-changed'

/** 主人定版默认光学参数（兼作全局默认预设「默认 · 定版」）。 */
export const DEFAULT_GLASS_OPTICS: Readonly<GlassOpticsConfig> = {
  glassBackdropMode: 'caustic',
  cardFrost: 0.36,
  auroraIntensity: 0.68,
  acrylicTintAlpha: 92,
  collapsedAlpha: 0.78,
  expandedAlpha: 0.94,
  refract: 22,
  dispersion: 0.1,
  mirror: 1,
  specular: 1.05,
  bevel: 54,
  magnify: 0.125,
  frost: 0,
  caustic: 1,
  causticIntensity: 1.1,
  causticSpeed: 1.6,
}

/** 14 项核心质感默认值（联动双态底透度、磨砂/彩光/毛玻璃/焦散与 8 项光学，切换质感预设时不打乱玻璃底板模式与水光流速）。 */
const CORE_DEFAULT_OPTICS: Readonly<GlassCoreOpticsConfig> = {
  cardFrost: DEFAULT_GLASS_OPTICS.cardFrost,
  auroraIntensity: DEFAULT_GLASS_OPTICS.auroraIntensity,
  acrylicTintAlpha: DEFAULT_GLASS_OPTICS.acrylicTintAlpha,
  causticIntensity: DEFAULT_GLASS_OPTICS.causticIntensity,
  collapsedAlpha: DEFAULT_GLASS_OPTICS.collapsedAlpha,
  expandedAlpha: DEFAULT_GLASS_OPTICS.expandedAlpha,
  refract: DEFAULT_GLASS_OPTICS.refract,
  dispersion: DEFAULT_GLASS_OPTICS.dispersion,
  mirror: DEFAULT_GLASS_OPTICS.mirror,
  specular: DEFAULT_GLASS_OPTICS.specular,
  bevel: DEFAULT_GLASS_OPTICS.bevel,
  magnify: DEFAULT_GLASS_OPTICS.magnify,
  frost: DEFAULT_GLASS_OPTICS.frost,
  caustic: DEFAULT_GLASS_OPTICS.caustic,
}

/** 内置 4 组快捷光学预设，在纯净丝纸 / 彩光折射 / 桌面折射三底板下均呈现鲜明可辨的质感层次。 */
export const GLASS_OPTICS_PRESETS: readonly GlassOpticsPreset[] = [
  {
    id: 'locked',
    label: '默认 · 定版',
    description: '均衡通透折弯与亮冰白高对比双态底透度，无多余发灰与穿透重影',
    values: { ...CORE_DEFAULT_OPTICS },
  },
  {
    id: 'official',
    label: '官网原版',
    description: '高折弯棱镜炫彩边缘、清透低雾面与明亮水光焦散',
    values: {
      cardFrost: 0.24,
      auroraIntensity: 0.96,
      acrylicTintAlpha: 44,
      causticIntensity: 1.85,
      collapsedAlpha: 0.72,
      expandedAlpha: 0.91,
      refract: 34,
      dispersion: 0.18,
      mirror: 1.25,
      specular: 1.45,
      bevel: 60,
      magnify: 0.05,
      frost: 0,
      caustic: 1.55,
    },
  },
  {
    id: 'pure',
    label: '纯净无彩虹',
    description: '色散归 0、收敛彩光与水光，呈现高对比洁净瓷纸质感',
    values: {
      cardFrost: 0.56,
      auroraIntensity: 0.14,
      acrylicTintAlpha: 148,
      causticIntensity: 0.45,
      collapsedAlpha: 0.92,
      expandedAlpha: 0.98,
      refract: 12,
      dispersion: 0,
      mirror: 0.25,
      specular: 0.8,
      bevel: 38,
      magnify: 0.02,
      frost: 0.04,
      caustic: 0.35,
    },
  },
  {
    id: 'soft',
    label: '极柔通透',
    description: '高柔焦雾化配合轻盈通透玻璃底，呈现柔和呼吸感',
    values: {
      cardFrost: 0.78,
      auroraIntensity: 0.46,
      acrylicTintAlpha: 64,
      causticIntensity: 0.78,
      collapsedAlpha: 0.56,
      expandedAlpha: 0.84,
      refract: 10,
      dispersion: 0,
      mirror: 0.2,
      specular: 1.25,
      bevel: 34,
      magnify: 0.015,
      frost: 0.22,
      caustic: 0.55,
    },
  },
]

/** 灵动岛玻璃底板关联滑块定义（卡片磨砂常显；彩光浓度/毛玻璃浓淡按模式条件展示）。 */
export const GLASS_CARD_FROST_SLIDER: GlassOpticsSliderSpec<'cardFrost'> = {
  key: 'cardFrost',
  label: '卡片磨砂',
  hint: 'GlassCard 32-tap 螺旋磨砂强度',
  min: 0,
  max: 1,
  step: 0.02,
  digits: 2,
}

export const GLASS_AURORA_SLIDER: GlassOpticsSliderSpec<'auroraIntensity'> = {
  key: 'auroraIntensity',
  label: '彩光浓度',
  hint: '彩光折射模式柔彩光斑饱和与明度',
  min: 0,
  max: 1,
  step: 0.02,
  digits: 2,
}

export const GLASS_ACRYLIC_SLIDER: GlassOpticsSliderSpec<'acrylicTintAlpha'> = {
  key: 'acrylicTintAlpha',
  label: '薄霜浓度',
  hint: '桌面折射浅色薄霜白雾遮罩浓淡',
  min: 0,
  max: 210,
  step: 4,
  digits: 0,
}

export const GLASS_BACKDROP_MODE_SLIDERS: readonly GlassOpticsSliderSpec<
  'cardFrost' | 'auroraIntensity' | 'acrylicTintAlpha'
>[] = [GLASS_CARD_FROST_SLIDER, GLASS_AURORA_SLIDER, GLASS_ACRYLIC_SLIDER]

/** 灵动岛收起态 / 展开态双态底透度滑块（置于设置页「光学微调」最上方，拖动毫秒级联动真机）。 */
export const GLASS_SURFACE_SLIDERS: readonly GlassOpticsSliderSpec<'collapsedAlpha' | 'expandedAlpha'>[] = [
  { key: 'collapsedAlpha', label: '收起底透度', hint: '收起胶囊亮冰白玻璃不透明度', min: 0.15, max: 0.96, step: 0.02, digits: 2 },
  { key: 'expandedAlpha', label: '展开底透度', hint: '展开面板丝纸白底不透明度', min: 0.5, max: 0.99, step: 0.01, digits: 2 },
]

/** 8 项手动滑块定义，统一约束上下限与展示精度。 */
export const GLASS_OPTICS_SLIDERS: readonly GlassOpticsSliderSpec<Exclude<keyof GlassCoreOpticsConfig, 'collapsedAlpha' | 'expandedAlpha'>>[] = [
  { key: 'refract', label: '边缘折射强度', hint: '调低减少上下边文字碎影', min: 0, max: 48, step: 1, digits: 0 },
  { key: 'dispersion', label: '彩虹色散', hint: '归 0 彻底消除彩色锯齿点', min: 0, max: 0.3, step: 0.005, digits: 3 },
  { key: 'mirror', label: '边缘环境反光', hint: '周围色彩与文字镜像强度', min: 0, max: 2, step: 0.05, digits: 2 },
  { key: 'specular', label: '边缘高光 / 亮线', hint: '菲涅尔玻璃反光与描边', min: 0, max: 2, step: 0.05, digits: 2 },
  { key: 'bevel', label: '斜面厚度（Bevel）', hint: '上下左右圆弧厚边宽窄', min: 16, max: 72, step: 1, digits: 0 },
  { key: 'magnify', label: '中心放大率', hint: '中间凸透镜微放大倍率', min: 0, max: 0.2, step: 0.005, digits: 3 },
  { key: 'frost', label: '轻微磨砂（Frost）', hint: '柔化边缘锯齿、保持通透', min: 0, max: 0.5, step: 0.01, digits: 2 },
  { key: 'caustic', label: '底部焦散', hint: '底边暖光亮斑聚集强度', min: 0, max: 2.2, step: 0.05, digits: 2 },
]

/** 设置窗与灵动岛丝纸焦散水光背景专属滑块（短标签零冗余）。 */
export const GLASS_CAUSTIC_INTENSITY_SLIDER: GlassOpticsSliderSpec<'causticIntensity'> = {
  key: 'causticIntensity',
  label: '焦散强度',
  hint: '丝纸水光细丝与星芒明暗',
  min: 0.4,
  max: 2.5,
  step: 0.05,
  digits: 2,
}

export const GLASS_BACKDROP_SLIDERS: readonly GlassOpticsSliderSpec<'causticIntensity' | 'causticSpeed'>[] = [
  GLASS_CAUSTIC_INTENSITY_SLIDER,
  { key: 'causticSpeed', label: '焦散流速', hint: '水波漂移与波动速率', min: 0.3, max: 3.5, step: 0.05, digits: 2 },
]

/** 全量可调节光学滑块清单（2 项双态底透度置顶 + 2 项焦散水光 + 8 项玻璃光学）。 */
export const ALL_GLASS_OPTICS_SLIDERS: readonly GlassOpticsSliderSpec[] = [
  ...GLASS_SURFACE_SLIDERS,
  ...GLASS_BACKDROP_SLIDERS,
  ...GLASS_OPTICS_SLIDERS,
]

/** 全部数值型滑块（含底板三模式关联滑块，用于安全边界校验与跨窗差异比对）。 */
const ALL_NUMERIC_OPTICS_SLIDERS: readonly GlassOpticsSliderSpec[] = [
  ...GLASS_BACKDROP_MODE_SLIDERS,
  ...ALL_GLASS_OPTICS_SLIDERS,
]

/** 预设匹配检查清单（含底板质感参数、双态底透度、焦散强度与 8 项核心玻璃光学）。 */
const PRESET_MATCH_SLIDERS: readonly GlassOpticsSliderSpec<keyof GlassCoreOpticsConfig>[] = [
  ...GLASS_BACKDROP_MODE_SLIDERS,
  ...GLASS_SURFACE_SLIDERS,
  GLASS_CAUSTIC_INTENSITY_SLIDER,
  ...GLASS_OPTICS_SLIDERS,
]

/** 将任意外部输入安全裁剪至合法光学区间。 */
export function sanitizeGlassOptics(input?: Partial<GlassOpticsConfig> | null): GlassOpticsConfig {
  const src = input ?? {}
  const num = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? clamp(v, min, max) : fallback
  return {
    glassBackdropMode: isGlassBackdropMode(src.glassBackdropMode)
      ? src.glassBackdropMode
      : DEFAULT_GLASS_OPTICS.glassBackdropMode,
    cardFrost: num(src.cardFrost, DEFAULT_GLASS_OPTICS.cardFrost, 0, 1),
    auroraIntensity: num(src.auroraIntensity, DEFAULT_GLASS_OPTICS.auroraIntensity, 0, 1),
    acrylicTintAlpha: num(src.acrylicTintAlpha, DEFAULT_GLASS_OPTICS.acrylicTintAlpha, 0, 210),
    collapsedAlpha: num(src.collapsedAlpha, DEFAULT_GLASS_OPTICS.collapsedAlpha, 0.15, 0.96),
    expandedAlpha: num(src.expandedAlpha, DEFAULT_GLASS_OPTICS.expandedAlpha, 0.5, 0.99),
    refract: num(src.refract, DEFAULT_GLASS_OPTICS.refract, 0, 56),
    dispersion: num(src.dispersion, DEFAULT_GLASS_OPTICS.dispersion, 0, 0.4),
    mirror: num(src.mirror, DEFAULT_GLASS_OPTICS.mirror, 0, 2.5),
    specular: num(src.specular, DEFAULT_GLASS_OPTICS.specular, 0, 2.5),
    bevel: num(src.bevel, DEFAULT_GLASS_OPTICS.bevel, 8, 80),
    magnify: num(src.magnify, DEFAULT_GLASS_OPTICS.magnify, 0, 0.28),
    frost: num(src.frost, DEFAULT_GLASS_OPTICS.frost, 0, 0.6),
    caustic: num(src.caustic, DEFAULT_GLASS_OPTICS.caustic, 0, 2.5),
    causticIntensity: num(src.causticIntensity, DEFAULT_GLASS_OPTICS.causticIntensity, 0.4, 2.5),
    causticSpeed: num(src.causticSpeed, DEFAULT_GLASS_OPTICS.causticSpeed, 0.3, 3.5),
  }
}

function loadStoredOptics(): GlassOpticsConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_GLASS_OPTICS }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_GLASS_OPTICS }
    const parsed = JSON.parse(raw) as Partial<GlassOpticsConfig>
    return sanitizeGlassOptics(parsed)
  } catch {
    return { ...DEFAULT_GLASS_OPTICS }
  }
}

/** 全局共享的响应式光学参数状态，所有测试台与业务液态玻璃组件均可实时订阅。 */
export const glassOptics = reactive<GlassOpticsConfig>(loadStoredOptics())

/** 将双态底透度与底板模式关联变量同步写入 `:root` CSS 变量，确保真机灵动岛毫秒级实时响应。 */
function syncCrystalSurfaceCssVars(
  cfg: Pick<
    GlassOpticsConfig,
    'collapsedAlpha' | 'expandedAlpha' | 'cardFrost' | 'auroraIntensity' | 'acrylicTintAlpha' | 'causticIntensity'
  >,
): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.style.setProperty('--crystal-collapsed-alpha', cfg.collapsedAlpha.toFixed(2))
  root.style.setProperty('--crystal-expanded-alpha', cfg.expandedAlpha.toFixed(2))
  root.style.setProperty('--crystal-card-frost', cfg.cardFrost.toFixed(2))
  root.style.setProperty('--crystal-aurora-intensity', cfg.auroraIntensity.toFixed(2))
  root.style.setProperty('--crystal-acrylic-alpha', (cfg.acrylicTintAlpha / 255).toFixed(3))
  root.style.setProperty('--crystal-caustic-intensity', cfg.causticIntensity.toFixed(2))
}

let applyingRemoteSync = false

function applyRemoteOptics(payload: Partial<GlassOpticsConfig> | null | undefined): void {
  if (!payload) return
  const next = sanitizeGlassOptics(payload)
  syncCrystalSurfaceCssVars(next)
  const modeChanged = glassOptics.glassBackdropMode !== next.glassBackdropMode
  const changed =
    modeChanged ||
    ALL_NUMERIC_OPTICS_SLIDERS.some((spec) => Math.abs(glassOptics[spec.key] - next[spec.key]) > 1e-4)
  if (!changed) return
  applyingRemoteSync = true
  Object.assign(glassOptics, next)
  queueMicrotask(() => {
    applyingRemoteSync = false
  })
}

/** 自动同步 CSS 变量、持久化至 localStorage 并跨窗口广播（支持 storage 事件与 Tauri 多窗事件）。 */
if (typeof window !== 'undefined') {
  syncCrystalSurfaceCssVars(glassOptics)

  watch(
    () =>
      [
        glassOptics.collapsedAlpha,
        glassOptics.expandedAlpha,
        glassOptics.cardFrost,
        glassOptics.auroraIntensity,
        glassOptics.acrylicTintAlpha,
        glassOptics.causticIntensity,
      ] as const,
    ([collapsedAlpha, expandedAlpha, cardFrost, auroraIntensity, acrylicTintAlpha, causticIntensity]) => {
      syncCrystalSurfaceCssVars({
        collapsedAlpha,
        expandedAlpha,
        cardFrost,
        auroraIntensity,
        acrylicTintAlpha,
        causticIntensity,
      })
    },
    { flush: 'sync' },
  )

  watch(
    () => ({ ...glassOptics }),
    (next) => {
      if (applyingRemoteSync) return
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      } catch {
        // 忽略存储配额或隐私模式异常
      }
      if (isDesktop) {
        // 优先经 Rust 宿主全局派发至全部独立 WebView2 窗口，失败时再回退前端事件广播
        void invokeHost('broadcast_crystal_optics', { payload: next }).catch(() => {
          void emitHost(OPTICS_SYNC_EVENT, next).catch(() => {})
        })
      }
    },
    { flush: 'post' },
  )

  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return
    try {
      applyRemoteOptics(JSON.parse(event.newValue) as Partial<GlassOpticsConfig>)
    } catch {
      // 忽略非法存储负载
    }
  })

  if (isDesktop) {
    void listenHost<Partial<GlassOpticsConfig>>(OPTICS_SYNC_EVENT, (payload) => {
      applyRemoteOptics(payload)
    }).catch(() => {
      // 忽略桌面监听初始化异常
    })
  }
}

/** 当前精确命中的预设 ID；若经手动滑块微调偏离所有预设则为 null。 */
export const activeGlassOpticsPreset = computed<GlassOpticsPresetId | null>(() => {
  for (const preset of GLASS_OPTICS_PRESETS) {
    const matched = PRESET_MATCH_SLIDERS.every(
      (spec) => Math.abs(glassOptics[spec.key] - preset.values[spec.key]) < 1e-4,
    )
    if (matched) return preset.id
  }
  return null
})

/** 一键应用指定光学预设。 */
export function applyGlassOpticsPreset(id: GlassOpticsPresetId): void {
  const preset = GLASS_OPTICS_PRESETS.find((item) => item.id === id)
  if (!preset) return
  Object.assign(glassOptics, preset.values)
}

/** 重置回主人定版默认参数。 */
export function resetGlassOptics(): void {
  Object.assign(glassOptics, DEFAULT_GLASS_OPTICS)
}

/** 切换灵动岛玻璃背景三模式（纯净丝纸 / 彩光折射 / 桌面折射）。 */
export function setGlassBackdropMode(mode: GlassBackdropMode): void {
  if (!isGlassBackdropMode(mode) || glassOptics.glassBackdropMode === mode) return
  glassOptics.glassBackdropMode = mode
}

/** 更新单项数值光学参数并自动裁剪至合法范围。 */
export function setGlassOpticValue(key: GlassOpticsNumericKey, value: number): void {
  const spec = ALL_NUMERIC_OPTICS_SLIDERS.find((item) => item.key === key)
  if (!spec || !Number.isFinite(value)) return
  glassOptics[key] = clamp(value, spec.min, spec.max)
}

/** 合并局部覆盖与全局共享状态，返回完整的光学参数对象。 */
export function resolveGlassOptics(override?: Partial<GlassOpticsConfig>): GlassOpticsConfig {
  if (!override) return { ...glassOptics }
  return sanitizeGlassOptics({ ...glassOptics, ...override })
}

/** 将当前参数格式化为干净可读的 JSON 字符串，便于复制锁定。 */
export function serializeGlassOptics(cfg: GlassOpticsConfig = glassOptics): string {
  return JSON.stringify(
    {
      glassBackdropMode: cfg.glassBackdropMode,
      cardFrost: Number(cfg.cardFrost.toFixed(2)),
      auroraIntensity: Number(cfg.auroraIntensity.toFixed(2)),
      acrylicTintAlpha: Math.round(cfg.acrylicTintAlpha),
      collapsedAlpha: Number(cfg.collapsedAlpha.toFixed(2)),
      expandedAlpha: Number(cfg.expandedAlpha.toFixed(2)),
      refract: Number(cfg.refract.toFixed(2)),
      dispersion: Number(cfg.dispersion.toFixed(3)),
      mirror: Number(cfg.mirror.toFixed(2)),
      specular: Number(cfg.specular.toFixed(2)),
      bevel: Number(cfg.bevel.toFixed(2)),
      magnify: Number(cfg.magnify.toFixed(3)),
      frost: Number(cfg.frost.toFixed(2)),
      caustic: Number(cfg.caustic.toFixed(2)),
      causticIntensity: Number(cfg.causticIntensity.toFixed(2)),
      causticSpeed: Number(cfg.causticSpeed.toFixed(2)),
    },
    null,
    2,
  )
}
