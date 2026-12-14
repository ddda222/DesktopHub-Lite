/**
 * 灵动岛收起态「沿边发丝进度环（Edge Progress）」纯状态归并与 8 套主题样式映射模块。
 *
 * 设计红线：
 * - 零独立窗口、零外溢阴影、严格服务于收起态 `.capsule` 内侧 0～2px 发丝进度描边；
 * - 严格按优先级归并真实业务进度源（瞬态回执 > AI 翻译/快问请求 > 6.18s 通知脉冲 > 外部显式进度）；
 * - 无活跃任务或处于展开/细线隐藏态时返回 `active: false`，供组件彻底不渲染 SVG（零渲染开销）。
 */
import type { IslandVariant } from './motion/LiquidSkin.vue'
import { GOLDEN_PULSE_MS } from './notificationPulse'

export type EdgeProgressTone = 'accent' | 'success' | 'error' | 'info'

export interface EdgeProgressState {
  /** 是否存在进行中的沿边进度任务（false 时组件完全不渲染 SVG） */
  active: boolean
  /** 归一化进度 0..1（确定进度或倒计时剩余比例；indeterminate 时为 0） */
  progress: number
  /** 是否为不确定巡航流动弧（如 AI 翻译 / 快问请求进行中） */
  indeterminate: boolean
  /** 语义色调 */
  tone: EdgeProgressTone
}

export type EdgeProgressThemeId =
  | 'light'
  | 'dark'
  | 'midnight'
  | 'mecha'
  | 'pixel'
  | 'blueprint'
  | 'neon'
  | 'crystal'
  | 'ink'

export interface EdgeProgressReceiptInput {
  /** 是否激活（缺省时只要传入非空对象即视为激活，除非剩余时间为 0） */
  active?: boolean
  id?: number | string
  kind?: 'info' | 'success' | 'error' | string
  /** 直接传入的剩余/进度比例（0..1） */
  progress?: number
  /** 剩余毫秒数（配合 durationMs 折算为 1 -> 0 递减弧） */
  remainingMs?: number
  /** 总持续时长毫秒数（默认 info/success 为 1600ms，error 为 2800ms） */
  durationMs?: number
  /** 起始时间戳（ms） */
  startedAt?: number
  /** 过期时间戳（ms） */
  expiresAt?: number
}

export interface EdgeProgressTranslationInput {
  /** 显式加载标志 */
  loading?: boolean
  /** 翻译请求状态（'idle' | 'loading' | 'error' | 'done'） */
  status?: string
  /** AI 快问请求状态（'idle' | 'loading' | 'error' | 'done'） */
  askStatus?: string
  /** 跨窗口待处理翻译/快问计数 */
  pendingCount?: number
}

export interface EdgeProgressPulseInput {
  /** 显式激活标记 */
  active?: boolean
  /** 脉冲阶段（仅 'pulse' 阶段激活沿边倒计时，坍缩为 'badge' 后立即停用） */
  phase?: 'pulse' | 'badge' | string
  /** 脉冲色调 */
  tone?: 'success' | 'warning' | 'accent' | 'error' | 'info' | string
  /** 是否处于悬停暂停 */
  paused?: boolean
  /** 剩余毫秒数 */
  remainingMs?: number
  /** 总持续毫秒数（默认 GOLDEN_PULSE_MS = 6180ms） */
  totalMs?: number
  durationMs?: number
  /** 起始时间戳（ms） */
  startedAt?: number
  /** 过期时间戳（ms） */
  expiresAt?: number
  /** 直接传入的剩余比例（0..1） */
  progress?: number
}

export interface EdgeProgressExplicitInput {
  /** 是否启用外部显式进度（如番茄钟 / 下载 / 媒体进度） */
  active: boolean
  /** 进度值（0..1） */
  value: number
  /** 语义色调（默认 'accent'） */
  tone?: EdgeProgressTone
  /** 是否强制作为不确定巡航光弧展示 */
  indeterminate?: boolean
}

export interface ResolveEdgeProgressInput {
  /** 灵动岛是否处于展开态（展开态不渲染胶囊发丝进度环） */
  expanded?: boolean
  /** 收起态胶囊是否可见（细线避让态 revealed=false 时不渲染） */
  revealed?: boolean
  /** 收起态横向液态充能水波是否激活（激活时由水波承接进度，避免双重叠渲染） */
  liquidChargeActive?: boolean
  /** 瞬态回执或胶囊反馈倒计时 */
  receipt?: EdgeProgressReceiptInput | null
  /** AI 翻译 / 快问状态 */
  translation?: EdgeProgressTranslationInput | null
  /** 通知脉冲倒计时 */
  notificationPulse?: EdgeProgressPulseInput | null
  /** 外部显式进度源扩展口 */
  explicitProgress?: EdgeProgressExplicitInput | null
  /** 当前时间戳（ms），用于基于 expiresAt 的纯函数计算与单元测试注入 */
  now?: number
}

export interface EdgeProgressThemeStyle {
  theme: EdgeProgressThemeId
  /** 发丝描边线宽（px） */
  strokeWidth: number
  /** 相对 .capsule 外缘的内缩偏移（px，严格收在 0～2px 内） */
  inset: number
  /** SVG linecap 风格 */
  linecap: 'round' | 'square' | 'butt'
  /** SVG shape-rendering 策略 */
  shapeRendering: 'auto' | 'crispEdges'
  /** 极浅辅助底轨颜色 */
  trackStroke: string
  /** 四种语义色主描边 */
  strokes: Record<EdgeProgressTone, string>
  /** 可选双色渐变描边起止色（用于流晶冰光弧与霓虹双色细弧） */
  gradientStops?: Partial<Record<EdgeProgressTone, readonly [string, string]>>
  /** 流晶在暗底桌面折射（data-crystal-backdrop-tone="dark"）下的高对比覆盖 */
  darkBackdropOverrides?: {
    trackStroke: string
    strokes: Record<EdgeProgressTone, string>
    gradientStops?: Partial<Record<EdgeProgressTone, readonly [string, string]>>
  }
  /** indeterminate 流光环绕一周时长（ms） */
  indeterminateDurationMs: number
  /** 当宿主暂无圆角时的默认安全圆角（px） */
  fallbackRadius: number
}

export const INACTIVE_EDGE_PROGRESS: Readonly<EdgeProgressState> = Object.freeze({
  active: false,
  progress: 0,
  indeterminate: false,
  tone: 'accent'
})

/** 将数值钳位到 [0, 1]，非有限数回退到 fallback。 */
export function clampUnit(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) return fallback
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

function normalizeTone(raw: string | undefined | null, fallback: EdgeProgressTone = 'accent'): EdgeProgressTone {
  if (raw === 'success' || raw === 'error' || raw === 'info' || raw === 'accent') return raw
  if (raw === 'warning') return 'error'
  return fallback
}

function resolveCountdownProgress(
  opts: {
    progress?: number
    remainingMs?: number
    durationMs?: number
    totalMs?: number
    startedAt?: number
    expiresAt?: number
  },
  defaultDurationMs: number,
  now: number,
  allowImplicitFull: boolean
): { valid: boolean; progress: number } {
  if (typeof opts.progress === 'number' && Number.isFinite(opts.progress)) {
    const p = clampUnit(opts.progress)
    return { valid: p > 0 || allowImplicitFull, progress: p }
  }
  if (typeof opts.remainingMs === 'number' && Number.isFinite(opts.remainingMs)) {
    if (opts.remainingMs <= 0) return { valid: false, progress: 0 }
    const rawTotal = opts.totalMs ?? opts.durationMs
    const total = typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal > 0 ? rawTotal : defaultDurationMs
    return { valid: true, progress: clampUnit(opts.remainingMs / total) }
  }
  if (typeof opts.expiresAt === 'number' && Number.isFinite(opts.expiresAt)) {
    const remaining = opts.expiresAt - now
    if (remaining <= 0) return { valid: false, progress: 0 }
    const rawTotal = opts.totalMs ?? opts.durationMs
    const inferredSpan =
      typeof opts.startedAt === 'number' && Number.isFinite(opts.startedAt) && opts.expiresAt > opts.startedAt
        ? opts.expiresAt - opts.startedAt
        : defaultDurationMs
    const total = typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal > 0 ? rawTotal : inferredSpan
    return { valid: true, progress: clampUnit(remaining / total) }
  }
  if (allowImplicitFull) {
    return { valid: true, progress: 1 }
  }
  return { valid: false, progress: 0 }
}

/**
 * 按优先级归并收起态沿边发丝进度源（纯函数）：
 * 1. 瞬态回执 / 反馈倒计时（success / error / info）
 * 2. AI 翻译 / 快问请求进行中（indeterminate 流动光弧）
 * 3. 通知脉冲倒计时（含 expiresAt 或 remainingMs）
 * 4. 外部显式进度源扩展口（explicitProgress）
 */
export function resolveEdgeProgress(input: ResolveEdgeProgressInput): EdgeProgressState {
  if (input.expanded || input.revealed === false || input.liquidChargeActive) {
    return { ...INACTIVE_EDGE_PROGRESS }
  }

  const now = typeof input.now === 'number' && Number.isFinite(input.now) ? input.now : Date.now()

  // 1. 瞬态回执倒计时（最高优先级）
  const receipt = input.receipt
  if (receipt && receipt.active !== false) {
    const receiptTone: EdgeProgressTone =
      receipt.kind === 'error' ? 'error' : receipt.kind === 'success' ? 'success' : 'info'
    const defaultMs = receiptTone === 'error' ? 2800 : 1600
    const resolved = resolveCountdownProgress(receipt, defaultMs, now, true)
    if (resolved.valid) {
      return {
        active: true,
        progress: resolved.progress,
        indeterminate: false,
        tone: receiptTone
      }
    }
  }

  // 2. AI 翻译 / 快问请求进行中（indeterminate 巡航光弧）
  const translation = input.translation
  if (translation) {
    const pendingCount = typeof translation.pendingCount === 'number' && Number.isFinite(translation.pendingCount)
      ? translation.pendingCount
      : 0
    const isLoading = Boolean(
      translation.loading ||
      translation.status === 'loading' ||
      translation.askStatus === 'loading' ||
      pendingCount > 0
    )
    if (isLoading) {
      return {
        active: true,
        progress: 0,
        indeterminate: true,
        tone: 'accent'
      }
    }
  }

  // 3. 通知脉冲倒计时（仅 'pulse' 阶段且具备剩余时长 / expiresAt 时激活）
  const pulse = input.notificationPulse
  if (pulse && pulse.active !== false && (!pulse.phase || pulse.phase === 'pulse')) {
    const resolved = resolveCountdownProgress(pulse, GOLDEN_PULSE_MS, now, false)
    if (resolved.valid) {
      return {
        active: true,
        progress: resolved.progress,
        indeterminate: false,
        tone: normalizeTone(pulse.tone, 'accent')
      }
    }
  }

  // 4. 外部显式进度源扩展口（番茄钟 / 下载 / 媒体进度等）
  const explicit = input.explicitProgress
  if (explicit?.active) {
    const isIndeterminate = Boolean(explicit.indeterminate) || !Number.isFinite(explicit.value)
    return {
      active: true,
      progress: isIndeterminate ? 0 : clampUnit(explicit.value),
      indeterminate: isIndeterminate,
      tone: normalizeTone(explicit.tone, 'accent')
    }
  }

  return { ...INACTIVE_EDGE_PROGRESS }
}

/**
 * 解析当前生效的 8 套具体主题 ID，供沿边发丝进度环映射差异化质感。
 */
export function resolveEdgeProgressTheme(
  theme?: string | null,
  variant?: IslandVariant | string | null,
  prefersDark = true
): EdgeProgressThemeId {
  // 特色主题变体优先与外壳几何保持绝对一致
  if (variant === 'telemetry') return 'midnight'
  if (variant === 'mecha') return 'mecha'
  if (variant === 'pixel') return 'pixel'
  if (variant === 'blueprint') return 'blueprint'
  if (variant === 'neon') return 'neon'

  if (theme === 'crystal') return 'crystal'
  if (theme === 'ink') return 'ink'
  if (theme === 'light') return 'light'
  if (theme === 'dark') return 'dark'
  if (theme === 'midnight') return 'midnight'
  if (theme === 'mecha') return 'mecha'
  if (theme === 'pixel') return 'pixel'
  if (theme === 'blueprint') return 'blueprint'
  if (theme === 'neon') return 'neon'

  return prefersDark ? 'dark' : 'light'
}

const EDGE_PROGRESS_THEME_STYLES: Record<EdgeProgressThemeId, EdgeProgressThemeStyle> = {
  // 流晶玻璃：极细冷青冰光弧，兼容亮底（高饱和冰青蓝）与暗底桌面折射（亮霜青）
  crystal: {
    theme: 'crystal',
    strokeWidth: 1.3,
    inset: 0.9,
    linecap: 'round',
    shapeRendering: 'auto',
    trackStroke: 'rgba(14, 116, 144, 0.14)',
    strokes: {
      accent: '#0284c7',
      info: '#0284c7',
      success: '#059669',
      error: '#e11d48'
    },
    gradientStops: {
      accent: ['#0284c7', '#06b6d4'],
      info: ['#0369a1', '#0ea5e9']
    },
    darkBackdropOverrides: {
      trackStroke: 'rgba(165, 243, 252, 0.2)',
      strokes: {
        accent: '#38bdf8',
        info: '#67e8f9',
        success: '#34d399',
        error: '#fb7185'
      },
      gradientStops: {
        accent: ['#38bdf8', '#a5f3fc'],
        info: ['#67e8f9', '#38bdf8']
      }
    },
    indeterminateDurationMs: 1650,
    fallbackRadius: 16
  },

  // 星舰仪表：冷静遥测青蓝发丝弧
  midnight: {
    theme: 'midnight',
    strokeWidth: 1.4,
    inset: 0.95,
    linecap: 'round',
    shapeRendering: 'auto',
    trackStroke: 'rgba(109, 182, 255, 0.14)',
    strokes: {
      accent: '#6db6ff',
      info: '#92c9ff',
      success: '#5ae09b',
      error: '#ff7e85'
    },
    indeterminateDurationMs: 1700,
    fallbackRadius: 10
  },

  // 琥珀重工：琥珀工业指示光带
  mecha: {
    theme: 'mecha',
    strokeWidth: 1.6,
    inset: 1.05,
    linecap: 'square',
    shapeRendering: 'auto',
    trackStroke: 'rgba(245, 158, 11, 0.18)',
    strokes: {
      accent: '#fbbf24',
      info: '#f59e0b',
      success: '#34d399',
      error: '#ff5e2b'
    },
    indeterminateDurationMs: 1450,
    fallbackRadius: 4
  },

  // 霓虹夜行：克制霓虹青/品红高锐度细弧（严格无外溢光晕）
  neon: {
    theme: 'neon',
    strokeWidth: 1.5,
    inset: 1.0,
    linecap: 'round',
    shapeRendering: 'auto',
    trackStroke: 'rgba(255, 43, 214, 0.18)',
    strokes: {
      accent: '#00f0ff',
      info: '#00f0ff',
      success: '#34f5c5',
      error: '#ff4d8d'
    },
    gradientStops: {
      accent: ['#00f0ff', '#ff2bd6'],
      info: ['#00f0ff', '#a855f7']
    },
    indeterminateDurationMs: 1400,
    fallbackRadius: 17
  },

  // 蓝晒图纸：工程制图精准浅蓝细线
  blueprint: {
    theme: 'blueprint',
    strokeWidth: 1.25,
    inset: 0.9,
    linecap: 'butt',
    shapeRendering: 'auto',
    trackStroke: 'rgba(186, 230, 253, 0.2)',
    strokes: {
      accent: '#7dd3fc',
      info: '#bae6fd',
      success: '#6ee7b7',
      error: '#fca5a5'
    },
    indeterminateDurationMs: 1800,
    fallbackRadius: 2
  },

  // 像素掌机：锐利像素感硬边指示弧（跟随零圆角）
  pixel: {
    theme: 'pixel',
    strokeWidth: 1.5,
    inset: 1.15,
    linecap: 'butt',
    shapeRendering: 'crispEdges',
    trackStroke: 'rgba(163, 230, 53, 0.16)',
    strokes: {
      accent: '#a3e635',
      info: '#facc15',
      success: '#4ade80',
      error: '#fb7185'
    },
    indeterminateDurationMs: 1350,
    fallbackRadius: 0
  },

  // 浅色（beui 极克制 1.25px 发丝强调色进度弧）
  light: {
    theme: 'light',
    strokeWidth: 1.25,
    inset: 0.875,
    linecap: 'round',
    shapeRendering: 'auto',
    trackStroke: 'rgba(15, 23, 42, 0.08)',
    strokes: {
      accent: 'var(--accent, #2563eb)',
      info: 'var(--accent-ink, #1d4ed8)',
      success: 'var(--success, #0f7657)',
      error: 'var(--danger, #dc2626)'
    },
    indeterminateDurationMs: 1650,
    fallbackRadius: 16
  },

  // 墨融（ink）：彻底零蓝调，浅底宣白水墨炭黑发丝弧 + 深底黑曜银丝高对比发丝弧
  ink: {
    theme: 'ink',
    strokeWidth: 1.35,
    inset: 0.9,
    linecap: 'round',
    shapeRendering: 'auto',
    trackStroke: 'rgba(24, 24, 27, 0.12)',
    strokes: {
      accent: '#18181b',
      info: '#3f3f46',
      success: '#047857',
      error: '#b91c1c'
    },
    gradientStops: {
      accent: ['#18181b', '#52525b'],
      info: ['#27272a', '#71717a']
    },
    darkBackdropOverrides: {
      trackStroke: 'rgba(244, 244, 245, 0.16)',
      strokes: {
        accent: '#f4f4f5',
        info: '#d4d4d8',
        success: '#34d399',
        error: '#f87171'
      },
      gradientStops: {
        accent: ['#ffffff', '#a1a1aa'],
        info: ['#e4e4e7', '#a1a1aa']
      }
    },
    indeterminateDurationMs: 1650,
    fallbackRadius: 16
  },

  // 深色（beui 极克制 1.25px 发丝强调色进度弧）
  dark: {
    theme: 'dark',
    strokeWidth: 1.25,
    inset: 0.875,
    linecap: 'round',
    shapeRendering: 'auto',
    trackStroke: 'rgba(255, 255, 255, 0.1)',
    strokes: {
      accent: 'var(--accent, #60a5fa)',
      info: 'var(--accent-hover, #93c5fd)',
      success: 'var(--success, #4ade80)',
      error: 'var(--danger, #f87171)'
    },
    indeterminateDurationMs: 1650,
    fallbackRadius: 16
  }
}

/** 获取指定主题的沿边发丝进度环视觉配置。 */
export function getEdgeProgressThemeStyle(theme: EdgeProgressThemeId): EdgeProgressThemeStyle {
  return EDGE_PROGRESS_THEME_STYLES[theme] ?? EDGE_PROGRESS_THEME_STYLES.dark
}
