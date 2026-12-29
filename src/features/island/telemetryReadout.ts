/**
 * 胶囊轻量实时网速与资源微读数的纯规则计算（零 DOM / 宿主耦合，可独立回归测试）。
 */

export type TelemetryMode = 'off' | 'smart' | 'always'
export type TelemetryStyle = 'text' | 'bar' | 'ring' | 'pulse' | 'wave' | 'dots' | 'gauge' | 'tick'

export const TELEMETRY_STYLES: readonly TelemetryStyle[] = [
  'bar', 'ring', 'pulse', 'text', 'wave', 'dots', 'gauge', 'tick'
]

export interface TelemetryPrefs {
  telemetryMode: TelemetryMode
  telemetryNet: boolean
  telemetryCpu: boolean
  telemetryGpu: boolean
  telemetryMemory: boolean
}

export interface TelemetrySnapshot {
  netState: 'ready' | 'warmingUp' | 'unavailable' | 'disabled'
  downBps: number | null
  upBps: number | null
  cpuPercent: number | null
  gpuPercent: number | null
  gpuTempC?: number | null
  gpuVramUsedMb?: number | null
  gpuVramTotalMb?: number | null
  gpuVramPercent?: number | null
  memoryPercent: number | null
}

export type TelemetryAlertLevel = 'normal' | 'warm' | 'hot'

/**
 * 统一解析 CPU / GPU / RAM 负载与温度告警等级：
 * - 超过 90% 或显卡过热 → 'hot'（警示红 --danger）
 * - 超过 80% 或显卡偏温 → 'warm'（暖橙 --warning）
 * - 其余（<= 80%）→ 'normal'
 */
export function resolveTelemetryLoadLevel(
  percent: number | null | undefined,
  alertLevel?: TelemetryAlertLevel
): TelemetryAlertLevel {
  if (alertLevel === 'hot') return 'hot'
  if (typeof percent === 'number' && Number.isFinite(percent)) {
    if (percent > 90) return 'hot'
    if (percent > 80) return 'warm'
  }
  if (alertLevel === 'warm') return 'warm'
  return 'normal'
}

export interface TelemetrySegment {
  prefix: string
  value: string
  accent: boolean
  metric?: 'net' | 'cpu' | 'gpu' | 'memory'
  percent?: number | null
  /** 综合负载与温度后的分级告警（用于微读数变色提示）。 */
  alertLevel?: TelemetryAlertLevel
  /** 显卡高温预警标记（温度 >= 78°C）。 */
  thermalAlert?: boolean
}

export function normalizeTelemetryStyle(style: unknown): TelemetryStyle {
  return typeof style === 'string' && (TELEMETRY_STYLES as readonly string[]).includes(style)
    ? (style as TelemetryStyle)
    : 'bar'
}

export interface TelemetryReadout {
  segments: TelemetrySegment[]
  text: string
  ariaText: string
  tooltip: string
  metricCount: number
}

/** 智能浮现唤醒与回落阈值（字节/秒 或 百分比） */
export const SMART_NET_ENTER_BPS = 64 * 1024
export const SMART_NET_SUSTAIN_BPS = 32 * 1024
export const SMART_CPU_ENTER_PCT = 35
export const SMART_CPU_SUSTAIN_PCT = 25
export const SMART_GPU_ENTER_PCT = 40
export const SMART_GPU_SUSTAIN_PCT = 25
export const SMART_GPU_TEMP_ENTER_C = 80
export const SMART_GPU_TEMP_SUSTAIN_C = 74
export const GPU_TEMP_WARN_C = 78
export const GPU_TEMP_HOT_C = 85
export const SMART_MEM_ENTER_PCT = 80
export const SMART_MEM_SUSTAIN_PCT = 75
export const SMART_HOLD_TICKS = 3

export function normalizeTelemetryPrefs(raw?: Partial<TelemetryPrefs> | null): TelemetryPrefs {
  const mode = raw?.telemetryMode
  return {
    telemetryMode: mode === 'off' || mode === 'smart' || mode === 'always' ? mode : 'smart',
    telemetryNet: typeof raw?.telemetryNet === 'boolean' ? raw.telemetryNet : true,
    telemetryCpu: typeof raw?.telemetryCpu === 'boolean' ? raw.telemetryCpu : true,
    telemetryGpu: typeof raw?.telemetryGpu === 'boolean' ? raw.telemetryGpu : true,
    telemetryMemory: typeof raw?.telemetryMemory === 'boolean' ? raw.telemetryMemory : true
  }
}

export function countTelemetryMetrics(prefs: TelemetryPrefs): number {
  return (
    Number(Boolean(prefs.telemetryNet)) +
    Number(Boolean(prefs.telemetryCpu)) +
    Number(Boolean(prefs.telemetryGpu)) +
    Number(Boolean(prefs.telemetryMemory))
  )
}

/**
 * 将字节/秒格式化为紧凑单行速率。
 * `verboseUnit = true` 用于单指标模式（如 `12.4 MB/s`），多指标并排使用紧凑单位（如 `2.6M/s`）。
 */
export function formatCompactSpeed(bps: number, verboseUnit: boolean): string {
  const safe = Number.isFinite(bps) && bps > 0 ? bps : 0
  const kb = safe / 1024
  if (kb < 1000) {
    const rounded = Math.round(kb)
    return verboseUnit ? `${rounded} KB/s` : `${rounded}K/s`
  }
  const mb = kb / 1024
  if (mb < 100) {
    return verboseUnit ? `${mb.toFixed(1)} MB/s` : `${mb.toFixed(1)}M/s`
  }
  if (mb < 1000) {
    const rounded = Math.round(mb)
    return verboseUnit ? `${rounded} MB/s` : `${rounded}M/s`
  }
  const gb = mb / 1024
  return verboseUnit ? `${gb.toFixed(1)} GB/s` : `${gb.toFixed(1)}G/s`
}

/**
 * 推进一拍智能浮现/常驻状态机（带进入/回落迟滞与 3 秒最短保持期，避免每秒闪烁）。
 */
export function stepSmartTelemetry(
  sample: TelemetrySnapshot | null,
  prefs: TelemetryPrefs,
  holdRemaining: number
): { active: boolean; nextHold: number } {
  const metricCount = countTelemetryMetrics(prefs)
  if (prefs.telemetryMode === 'off' || metricCount === 0 || !sample) {
    return { active: false, nextHold: 0 }
  }
  if (prefs.telemetryMode === 'always') {
    return { active: true, nextHold: 0 }
  }

  const netReady = prefs.telemetryNet && sample.netState === 'ready'
  const down = sample.downBps ?? 0
  const up = sample.upBps ?? 0
  const cpu = sample.cpuPercent ?? -1
  const gpu = sample.gpuPercent ?? -1
  const gpuTemp = sample.gpuTempC ?? -1
  const mem = sample.memoryPercent ?? -1

  const enter =
    (netReady && (down >= SMART_NET_ENTER_BPS || up >= SMART_NET_ENTER_BPS)) ||
    (prefs.telemetryCpu && cpu >= SMART_CPU_ENTER_PCT) ||
    (prefs.telemetryGpu && (gpu >= SMART_GPU_ENTER_PCT || gpuTemp >= SMART_GPU_TEMP_ENTER_C)) ||
    (prefs.telemetryMemory && mem >= SMART_MEM_ENTER_PCT)

  if (enter) {
    return { active: true, nextHold: SMART_HOLD_TICKS }
  }

  if (holdRemaining > 0) {
    const sustain =
      (netReady && (down >= SMART_NET_SUSTAIN_BPS || up >= SMART_NET_SUSTAIN_BPS)) ||
      (prefs.telemetryCpu && cpu >= SMART_CPU_SUSTAIN_PCT) ||
      (prefs.telemetryGpu && (gpu >= SMART_GPU_SUSTAIN_PCT || gpuTemp >= SMART_GPU_TEMP_SUSTAIN_C)) ||
      (prefs.telemetryMemory && mem >= SMART_MEM_SUSTAIN_PCT)
    if (sustain) {
      return { active: true, nextHold: holdRemaining }
    }
    const nextHold = Math.max(0, holdRemaining - 1)
    return { active: nextHold > 0, nextHold }
  }

  return { active: false, nextHold: 0 }
}

/**
 * 组装胶囊单行微读数片段、无障碍播报文案与悬停完整提示。
 */
export function buildTelemetryReadout(
  sample: TelemetrySnapshot | null,
  prefs: TelemetryPrefs
): TelemetryReadout | null {
  const metricCount = countTelemetryMetrics(prefs)
  if (metricCount === 0 || !sample) return null

  const verbose = metricCount === 1
  const segments: TelemetrySegment[] = []
  const ariaParts: string[] = []
  const tipParts: string[] = []

  if (prefs.telemetryNet) {
    if (sample.netState === 'ready' && sample.downBps !== null && sample.upBps !== null) {
      const upDominant = sample.upBps > sample.downBps * 1.5 && sample.upBps >= SMART_NET_SUSTAIN_BPS
      const arrow = upDominant ? '↑' : '↓'
      const primary = upDominant ? sample.upBps : sample.downBps
      segments.push({ prefix: arrow, value: formatCompactSpeed(primary, verbose), accent: true, metric: 'net', percent: null })
      ariaParts.push(`${upDominant ? '上传' : '下载'} ${formatCompactSpeed(primary, true)}`)
      tipParts.push(`下载 ${formatCompactSpeed(sample.downBps, true)} · 上传 ${formatCompactSpeed(sample.upBps, true)}`)
    } else if (sample.netState === 'unavailable') {
      segments.push({ prefix: verbose ? '网速' : '↓', value: '未知', accent: false, metric: 'net', percent: null })
      ariaParts.push('网速未知')
      tipParts.push('未检测到活动的物理以太网或 Wi-Fi')
    } else {
      segments.push({ prefix: '↓', value: verbose ? '-- KB/s' : '--', accent: true, metric: 'net', percent: null })
      ariaParts.push('网速预热中')
      tipParts.push('网速采样预热中')
    }
  }

  if (prefs.telemetryCpu) {
    const pct = sample.cpuPercent !== null ? Math.round(sample.cpuPercent) : null
    const val = pct !== null ? `${pct}%` : '--%'
    segments.push({ prefix: 'CPU', value: val, accent: false, metric: 'cpu', percent: pct })
    ariaParts.push(`处理器 ${val}`)
    tipParts.push(`处理器 ${val}`)
  }

  if (prefs.telemetryGpu) {
    const pct = sample.gpuPercent !== null ? Math.round(sample.gpuPercent) : null
    const val = pct !== null ? `${pct}%` : '--%'
    const temp = typeof sample.gpuTempC === 'number' && Number.isFinite(sample.gpuTempC) ? Math.round(sample.gpuTempC) : null
    const vramUsed = typeof sample.gpuVramUsedMb === 'number' && Number.isFinite(sample.gpuVramUsedMb) ? sample.gpuVramUsedMb : null
    const vramTotal = typeof sample.gpuVramTotalMb === 'number' && Number.isFinite(sample.gpuVramTotalMb) && sample.gpuVramTotalMb > 0 ? sample.gpuVramTotalMb : null
    const vramPct = typeof sample.gpuVramPercent === 'number' && Number.isFinite(sample.gpuVramPercent) ? Math.round(sample.gpuVramPercent) : null

    const loadLevel = resolveTelemetryLoadLevel(pct)
    const tempLevel: TelemetryAlertLevel = temp === null ? 'normal' : temp >= GPU_TEMP_HOT_C ? 'hot' : temp >= GPU_TEMP_WARN_C ? 'warm' : 'normal'
    const rank = (lvl: TelemetryAlertLevel) => (lvl === 'hot' ? 2 : lvl === 'warm' ? 1 : 0)
    const alertLevel = rank(tempLevel) >= rank(loadLevel) ? tempLevel : loadLevel
    const thermalAlert = temp !== null && temp >= GPU_TEMP_WARN_C

    segments.push({
      prefix: 'GPU',
      value: val,
      accent: false,
      metric: 'gpu',
      percent: pct,
      alertLevel,
      thermalAlert
    })

    const extraParts: string[] = []
    if (temp !== null) extraParts.push(`${temp}°C${temp >= GPU_TEMP_HOT_C ? ' 高温预警' : temp >= GPU_TEMP_WARN_C ? ' 偏高' : ''}`)
    if (vramUsed !== null && vramTotal !== null) {
      const usedGb = (vramUsed / 1024).toFixed(1)
      const totalGb = (vramTotal / 1024).toFixed(1)
      extraParts.push(`显存 ${usedGb}/${totalGb} GB${vramPct !== null ? ` (${vramPct}%)` : ''}`)
    }
    ariaParts.push(extraParts.length ? `显卡 ${val}，${extraParts.join('，')}` : `显卡 ${val}`)
    tipParts.push(extraParts.length ? `显卡 ${val}（${extraParts.join(' · ')}）` : `显卡 ${val}`)
  }

  if (prefs.telemetryMemory) {
    const pct = sample.memoryPercent !== null ? Math.round(sample.memoryPercent) : null
    const val = pct !== null ? `${pct}%` : '--%'
    segments.push({ prefix: 'RAM', value: val, accent: false, metric: 'memory', percent: pct })
    ariaParts.push(`内存 ${val}`)
    tipParts.push(`内存 ${val}`)
  }

  return {
    segments,
    text: segments.map((item) => `${item.prefix} ${item.value}`).join(' · '),
    ariaText: ariaParts.join('，'),
    tooltip: `实时读数：${tipParts.join(' · ')}`,
    metricCount
  }
}

/**
 * 判断相邻两次遥测读数的可见展示文本、整数百分比与分级告警状态是否完全一致：
 * 用于在非 `wave` 滚动波形样式下保持对象引用稳定，阻断每秒无效重渲染。
 */
export function areTelemetryReadoutsVisuallyEqual(
  a: TelemetryReadout | null,
  b: TelemetryReadout | null
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (
    a.metricCount !== b.metricCount ||
    a.text !== b.text ||
    a.segments.length !== b.segments.length
  ) {
    return false
  }
  for (let i = 0; i < a.segments.length; i++) {
    const sa = a.segments[i]
    const sb = b.segments[i]
    if (
      sa.metric !== sb.metric ||
      sa.prefix !== sb.prefix ||
      sa.value !== sb.value ||
      sa.accent !== sb.accent ||
      sa.percent !== sb.percent ||
      sa.alertLevel !== sb.alertLevel ||
      sa.thermalAlert !== sb.thermalAlert
    ) {
      return false
    }
  }
  return true
}

export type TelemetryShellShape = 'floating' | 'notch'
export type SiteChipMode = 'full' | 'compact' | 'target-only' | 'hidden'

/** 与 capsuleLockMetrics.ts 同源的刚性像素度量表（保持本文件零运行时跨模块 import，供单测直接加载）。 */
const CAPSULE_ZONE_GAP_PX = 8
const CAPSULE_FLOATING_INSET_PX = 32
const CAPSULE_NOTCH_INSET_PX = 36
const CAPSULE_LEFT_ITEM_GAP_PX = 4
const CAPSULE_CLOCK_SEP_PX = 5 // 4px 间距 + 1px 竖线
const CAPSULE_WEATHER_WIDTH_PX = 38
const CAPSULE_CLOCK_WIDTH_PX = 32
const CAPSULE_TELEMETRY_SEG_GAP_PX = 5
const CAPSULE_NET_SLOT_PX = 53
const CAPSULE_NET_VERBOSE_SLOT_PX = 76
const CAPSULE_PERCENT_SLOT_BASE = {
  cpu: 44,
  gpu: 45,
  memory: 46
} as const
const CAPSULE_GRAPHIC_EXTRA: Readonly<Record<TelemetryStyle, number>> = {
  text: 0,
  dots: 12,
  ring: 12,
  pulse: 12,
  bar: 16,
  gauge: 18,
  wave: 20,
  tick: 26
}
const CAPSULE_SITE_CHIP_WIDTH_PX = 100
const CAPSULE_WECHAT_ICON_PX = 16
const CAPSULE_MAIL_ICON_PX = 16
const CAPSULE_ORCA_ICON_PX = 18
const CAPSULE_STATUS_ICON_GAP_PX = 3
const CAPSULE_RIGHT_ITEM_GAP_PX = 4
const CAPSULE_PERIPH_ITEM_PX = 43
const CAPSULE_PERIPH_STRIP_PAD_X2_PX = 10
const CAPSULE_PERIPH_DIVIDER_PX = 6
const CAPSULE_SUBPIXEL_GUARD_PX = 4

function resolveSafeContentWidth(
  capsuleWidth: number,
  shape: TelemetryShellShape = 'floating',
  collapsedPaddingX?: number
): number {
  if (!Number.isFinite(capsuleWidth) || capsuleWidth <= 0) return 0
  if (typeof collapsedPaddingX === 'number' && Number.isFinite(collapsedPaddingX)) {
    const safePad = Math.max(8, Math.min(24, collapsedPaddingX))
    // 左右胶囊 bar 内边距 + .capsule 自身 4px * 2 安全边距
    return Math.max(0, Math.floor(capsuleWidth - (safePad * 2 + 8)))
  }
  const inset = shape === 'floating' ? CAPSULE_FLOATING_INSET_PX : CAPSULE_NOTCH_INSET_PX
  return Math.max(0, Math.floor(capsuleWidth - inset))
}

function variantLeftBadgeWidth(variant: string, gap: number): number {
  if (variant === 'mecha') return 40 + gap
  if (variant === 'pixel') return 28 + gap
  if (variant === 'blueprint') return 42 + gap
  if (variant === 'neon') return 44 + gap
  return 0
}

/** 获取单个遥测项的刚性固定槽宽（与 capsuleLockMetrics.ts 与 TelemetryCapsuleReadout.tsx 严格一致）。 */
export function getTelemetrySegmentSlotWidth(
  metric: 'net' | 'cpu' | 'gpu' | 'memory',
  styleMode: TelemetryStyle = 'bar',
  verboseNet = false
): number {
  if (metric === 'net') {
    return verboseNet ? CAPSULE_NET_VERBOSE_SLOT_PX : CAPSULE_NET_SLOT_PX
  }
  const base = CAPSULE_PERCENT_SLOT_BASE[metric]
  const extra = CAPSULE_GRAPHIC_EXTRA[styleMode] ?? CAPSULE_GRAPHIC_EXTRA.bar
  return base + extra
}

/** 估算天气徽标固定刚性宽度（CSS px，不随温度位数波动，确保 0px 横向抖动）。 */
export function estimateWeatherBadgeWidth(_weatherText?: string): number {
  return CAPSULE_WEATHER_WIDTH_PX
}

/** 估算 FlClash 分流胶囊的固定刚性槽宽（无论域名/节点多长，展示时始终锁死 100px 零抖动）。 */
export function estimateSiteChipWidth(
  _domain: string,
  _target: string,
  mode: SiteChipMode
): number {
  if (mode === 'hidden') return 0
  return CAPSULE_SITE_CHIP_WIDTH_PX
}

/** 估算合并后的统一外设电量条宽度（单个 53px，双外设 102px，三外设 151px）。 */
export function estimatePeripheralStripWidth(count: number): number {
  const safe = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0))
  if (safe === 0) return 0
  return (
    CAPSULE_PERIPH_STRIP_PAD_X2_PX +
    safe * CAPSULE_PERIPH_ITEM_PX +
    (safe - 1) * CAPSULE_PERIPH_DIVIDER_PX
  )
}

/** 估算单个外设在统一电量条内的槽宽（保留兼容导出，充电与非充电等宽 43px 零抖动）。 */
export function estimatePeripheralChipWidth(_charging: boolean, _compact = false): number {
  return CAPSULE_PERIPH_ITEM_PX
}

export interface TelemetryFitInput {
  /** 收起态主胶囊逻辑宽（已锁宽）。未传入或 <= 0 时不裁剪。 */
  capsuleWidth?: number
  /** 外壳形态（notch 额外扣除耳翼安全内边距）。 */
  shape?: TelemetryShellShape
  /** 自定义主题收起态左右内边距（8–24px，仅 custom 主题显式配置时传入）。 */
  collapsedPaddingX?: number
  /** 自定义主题收起态各模块最小间距（4–24px，仅 custom 主题显式配置时传入）。 */
  collapsedGap?: number
  /** 外壳变体（决定左侧变体徽标占宽与等宽宽字体字符系数）。 */
  variant?: string
  /** 遥测图形样式。 */
  styleMode?: TelemetryStyle
  /** 极限多元素并发下是否已通过 CSS 隐藏 bar 细进度条。 */
  compactBarHidden?: boolean
  /** 是否以紧凑排布估算遥测段宽。 */
  compactFit?: boolean
  /** 是否在时钟前显示今日天气图标与温度读数。 */
  hasWeather?: boolean
  /** 天气温度文本（如 `-12°` / `23°`），未传时按保守宽度估算。 */
  weatherText?: string
  /** 是否显示左侧会议/录屏隐身微图标（固定 18px 槽位）。 */
  hasMeetingMode?: boolean
  /** 是否显示左侧常驻时钟与分隔线。 */
  hasClock?: boolean
  /** 是否显示声波按钮。 */
  hasEq?: boolean
  /** 是否显示微信翠绿微图标按钮。 */
  hasWechat?: boolean
  /** 是否显示普通新邮件提醒小图标按钮。 */
  hasMail?: boolean
  /** 是否显示行内 Orca 机器人按钮。 */
  hasOrcaBot?: boolean
  /** 是否显示浏览器站点出口芯片。 */
  hasSiteChip?: boolean
  /** 是否显示高速下载应用微芯片（与站点出口芯片共享 100px 固定槽位）。 */
  hasDownloadChip?: boolean
  /** 站点出口芯片域名与出口短名。 */
  siteChipDomain?: string
  siteChipTarget?: string
  /** 站点出口芯片域名与出口短名长度（兼容旧调用方）。 */
  siteChipDomainLen?: number
  siteChipTargetLen?: number
  /** 当前显示缩放系数（兼容旧调用方；CSS 固定字号不随 scale 缩水）。 */
  scale?: number
  /** 外设电量芯片数量。 */
  peripheralBadgeCount?: number
  /** 外设电量是否充电中标记数组（精准匹配闪电符号占宽）。 */
  peripheralChargingFlags?: readonly boolean[]
  /** 其他非外设徽标数量。 */
  otherBadgeCount?: number
  /** 显式覆盖最大可见项数（由 planCollapsedCapsuleBudget 统一仲裁后透传）。 */
  maxVisibleOverride?: number
  /** 允许的最少保留项数（未指定时严格按净宽裁剪，绝不硬塞溢出）。 */
  minVisible?: number
}

const WIDE_FONT_VARIANTS = new Set(['telemetry', 'mecha', 'pixel', 'blueprint', 'neon'])

function estimateTextPx(text: string, charFactor: number, asciiPx: number, cjkPx: number): number {
  let w = 0
  for (const ch of text) {
    if (ch === '↓' || ch === '↑') w += asciiPx
    else w += ch.charCodeAt(0) > 127 ? cjkPx : asciiPx
  }
  return w * charFactor
}

/** 估算单条遥测指标在收起胶囊中的刚性固定槽宽（CSS px，对齐 TelemetryCapsuleReadout.tsx）。 */
export function estimateTelemetrySegmentWidth(
  seg: TelemetrySegment,
  options: {
    variant?: string
    styleMode?: TelemetryStyle
    compactBarHidden?: boolean
    compactFit?: boolean
    dense?: boolean
    verboseNet?: boolean
  } = {}
): number {
  const styleMode = options.styleMode ?? 'bar'
  if (seg.metric === 'net' || (!seg.metric && (seg.prefix === '↓' || seg.prefix === '↑'))) {
    return getTelemetrySegmentSlotWidth('net', styleMode, Boolean(options.verboseNet))
  }
  if (seg.metric === 'cpu' || seg.metric === 'gpu' || seg.metric === 'memory') {
    return getTelemetrySegmentSlotWidth(seg.metric, styleMode, false)
  }
  return Math.ceil(
    estimateTextPx(seg.prefix, 1, 5.8, 10) +
      estimateTextPx(seg.value, 1, 6.2, 10) +
      6
  )
}

/** 估算前 `count` 项遥测并排显示时的总渲染宽度（含固定 5px 项间间距）。 */
export function measureTelemetryRowWidth(
  segments: readonly TelemetrySegment[],
  count: number,
  options: {
    variant?: string
    styleMode?: TelemetryStyle
    compactBarHidden?: boolean
    compactFit?: boolean
    dense?: boolean
  } = {}
): number {
  const safeCount = Math.max(0, Math.min(segments.length, Math.floor(count)))
  if (safeCount === 0) return 0
  const verboseNet = segments.length === 1 && segments[0]?.metric === 'net'
  let total = 0
  for (let i = 0; i < safeCount; i++) {
    total += estimateTelemetrySegmentWidth(segments[i], { ...options, verboseNet })
    if (i > 0) total += CAPSULE_TELEMETRY_SEG_GAP_PX
  }
  return Math.ceil(total)
}

function fitTelemetryCountIntoWidth(
  segments: readonly TelemetrySegment[],
  availableWidth: number,
  options: {
    variant?: string
    styleMode?: TelemetryStyle
    compactBarHidden?: boolean
    compactFit?: boolean
  }
): { count: number; width: number } {
  if (!segments.length || availableWidth <= 0) return { count: 0, width: 0 }
  for (let count = segments.length; count >= 1; count--) {
    const w = measureTelemetryRowWidth(segments, count, {
      ...options,
      dense: count >= 4
    })
    if (w <= availableWidth) {
      return { count, width: w }
    }
  }
  return { count: 0, width: 0 }
}

export interface CollapsedCapsuleBudgetInput {
  capsuleWidth: number
  shape?: TelemetryShellShape
  collapsedPaddingX?: number
  collapsedGap?: number
  variant?: string
  styleMode?: TelemetryStyle
  compactBarHidden?: boolean
  segments?: readonly TelemetrySegment[]
  hasWeather?: boolean
  weatherText?: string
  hasMeetingMode?: boolean
  hasClock?: boolean
  hasEq?: boolean
  hasWechat?: boolean
  hasMail?: boolean
  hasOrcaBot?: boolean
  hasSiteChip?: boolean
  hasDownloadChip?: boolean
  siteChipDomain?: string
  siteChipTarget?: string
  peripheralChargingFlags?: readonly boolean[]
  peripheralBadgeCount?: number
  otherBadgeWidths?: readonly number[]
  otherBadgeCount?: number
}

export interface CollapsedCapsuleBudgetPlan {
  safeContentWidth: number
  leftWidth: number
  centerWidth: number
  rightWidth: number
  zoneGap: number
  totalUsedWidth: number
  remainingGapPx: number
  visibleTelemetryCount: number
  telemetryCompact: boolean
  siteChipMode: SiteChipMode
  showDownloadChip: boolean
  compactPeripheral: boolean
  visiblePeripheralCount: number
  showWechat: boolean
  showMail: boolean
  showOrcaBot: boolean
  visibleOtherBadgeCount: number
}

interface RightCandidate {
  tierGroup: 'preserve-periph' | 'degraded'
  siteChipMode: SiteChipMode
  compactPeripheral: boolean
  visiblePeripheralCount: number
  showWechat: boolean
  showMail: boolean
  showOrcaBot: boolean
  visibleOtherBadgeCount: number
  rightWidth: number
}

function measureRightZoneWidth(
  candidate: Omit<RightCandidate, 'tierGroup' | 'rightWidth'>,
  siteDomain: string,
  siteTarget: string,
  _periphFlags: readonly boolean[],
  otherWidths: readonly number[]
): number {
  const statusIcons: number[] = []
  if (candidate.showWechat) statusIcons.push(CAPSULE_WECHAT_ICON_PX)
  if (candidate.showMail) statusIcons.push(CAPSULE_MAIL_ICON_PX)
  if (candidate.showOrcaBot) statusIcons.push(CAPSULE_ORCA_ICON_PX)
  const statusW = statusIcons.length
    ? statusIcons.reduce((acc, w) => acc + w, 0) + (statusIcons.length - 1) * CAPSULE_STATUS_ICON_GAP_PX
    : 0

  const parts: number[] = []
  if (statusW > 0) parts.push(statusW)
  if (candidate.siteChipMode !== 'hidden') {
    parts.push(estimateSiteChipWidth(siteDomain, siteTarget, candidate.siteChipMode))
  }
  const periphW = estimatePeripheralStripWidth(candidate.visiblePeripheralCount)
  if (periphW > 0) parts.push(periphW)
  for (let i = 0; i < candidate.visibleOtherBadgeCount; i++) {
    parts.push(Math.max(18, Math.ceil(otherWidths[i] ?? 38)))
  }
  if (!parts.length) return 0
  return parts.reduce((acc, w) => acc + w, 0) + (parts.length - 1) * CAPSULE_RIGHT_ITEM_GAP_PX
}

/**
 * 三段式收起态统一宽度预算仲裁（纯函数）：
 * - 已彻底移除收起态音乐播放声波图标预留（`hasEq` 占宽恒为 0）；
 * - 常规配置下锁宽公式已按全部已启用模块刚性宽求和，100% 保留全部遥测项、FlClash、外设与状态图标；
 * - 仅在外部强制传入极窄宽度的防御性场景下才执行退避裁剪，绝不出现负余量或碰撞溢出。
 */
export function planCollapsedCapsuleBudget(
  input: CollapsedCapsuleBudgetInput
): CollapsedCapsuleBudgetPlan {
  const shape = input.shape ?? 'floating'
  const variant = input.variant ?? 'standard'
  const styleMode = input.styleMode ?? 'bar'
  const compactBarHidden = Boolean(input.compactBarHidden)
  const segments = input.segments ?? []

  const safeContentWidth = resolveSafeContentWidth(input.capsuleWidth, shape, input.collapsedPaddingX)
  const zoneGap =
    typeof input.collapsedGap === 'number' && Number.isFinite(input.collapsedGap)
      ? Math.max(4, Math.min(24, input.collapsedGap))
      : CAPSULE_ZONE_GAP_PX
  const logoWidth = variantLeftBadgeWidth(variant, CAPSULE_LEFT_ITEM_GAP_PX)
  const usableWidth = Math.max(0, safeContentWidth - logoWidth - CAPSULE_SUBPIXEL_GUARD_PX)

  // 左区仅保留会议隐身微指示、天气与时钟，不再为收起态音乐播放声波预留宽度
  const leftParts: number[] = []
  if (input.hasMeetingMode) leftParts.push(18)
  if (input.hasWeather) leftParts.push(estimateWeatherBadgeWidth(input.weatherText))
  if (input.hasClock) leftParts.push(CAPSULE_CLOCK_WIDTH_PX)
  const leftBaseWidth = leftParts.length
    ? leftParts.reduce((acc, w) => acc + w, 0) + (leftParts.length - 1) * CAPSULE_LEFT_ITEM_GAP_PX
    : 0

  const siteDomain = input.siteChipDomain ?? ''
  const siteTarget = input.siteChipTarget ?? ''
  const hasDownloadChip = Boolean(input.hasDownloadChip)
  // 已彻底移除收起态当前网站出口胶囊，仅高速下载芯片占用 100px 固定宽槽位（旧 hasSiteChip 静默忽略）
  const hasSiteChip = hasDownloadChip
  const periphFlags = input.peripheralChargingFlags
    ? [...input.peripheralChargingFlags]
    : Array<boolean>(Math.max(0, Math.floor(input.peripheralBadgeCount ?? 0))).fill(false)
  const periphTotal = periphFlags.length
  const otherWidths = input.otherBadgeWidths
    ? [...input.otherBadgeWidths]
    : Array<number>(Math.max(0, Math.floor(input.otherBadgeCount ?? 0))).fill(38)
  const otherTotal = otherWidths.length
  const baseWechat = Boolean(input.hasWechat)
  const baseMail = Boolean(input.hasMail)
  const baseOrcaBot = Boolean(input.hasOrcaBot)

  const candidates: RightCandidate[] = []
  const pushCandidate = (
    tierGroup: RightCandidate['tierGroup'],
    raw: Omit<RightCandidate, 'tierGroup' | 'rightWidth'>
  ) => {
    const rightWidth = measureRightZoneWidth(raw, siteDomain, siteTarget, periphFlags, otherWidths)
    candidates.push({ tierGroup, ...raw, rightWidth })
  }

  // 梯队 A / B / C：完整保留所有外设电量与状态图标，仅收紧分流胶囊与外设尺寸
  pushCandidate('preserve-periph', {
    siteChipMode: hasSiteChip ? 'full' : 'hidden',
    compactPeripheral: false,
    visiblePeripheralCount: periphTotal,
    showWechat: baseWechat,
    showMail: baseMail,
    showOrcaBot: baseOrcaBot,
    visibleOtherBadgeCount: otherTotal
  })
  if (hasSiteChip || periphTotal > 0) {
    pushCandidate('preserve-periph', {
      siteChipMode: hasSiteChip ? 'compact' : 'hidden',
      compactPeripheral: true,
      visiblePeripheralCount: periphTotal,
      showWechat: baseWechat,
      showMail: baseMail,
      showOrcaBot: baseOrcaBot,
      visibleOtherBadgeCount: otherTotal
    })
  }
  if (hasSiteChip) {
    pushCandidate('preserve-periph', {
      siteChipMode: 'target-only',
      compactPeripheral: true,
      visiblePeripheralCount: periphTotal,
      showWechat: baseWechat,
      showMail: baseMail,
      showOrcaBot: baseOrcaBot,
      visibleOtherBadgeCount: otherTotal
    })
  }

  // 梯队 D：极窄档下按外设数量递减（保留分流目标出口短标）
  for (let p = periphTotal - 1; p >= 0; p--) {
    pushCandidate('degraded', {
      siteChipMode: hasSiteChip ? 'target-only' : 'hidden',
      compactPeripheral: true,
      visiblePeripheralCount: p,
      showWechat: baseWechat,
      showMail: baseMail,
      showOrcaBot: baseOrcaBot,
      visibleOtherBadgeCount: otherTotal
    })
  }

  // 梯队 E：隐藏分流胶囊与全部外设，优先保住提醒小图标
  if (hasSiteChip || periphTotal > 0) {
    pushCandidate('degraded', {
      siteChipMode: 'hidden',
      compactPeripheral: true,
      visiblePeripheralCount: 0,
      showWechat: baseWechat,
      showMail: baseMail,
      showOrcaBot: baseOrcaBot,
      visibleOtherBadgeCount: otherTotal
    })
  }

  // 梯队 F：极限保底，依次裁剪其他徽标 → 邮件 → 微信 → Orca 机器人
  let fOther = otherTotal
  let fMail = baseMail
  let fWechat = baseWechat
  let fBot = baseOrcaBot
  while (fOther > 0) {
    fOther--
    pushCandidate('degraded', {
      siteChipMode: 'hidden',
      compactPeripheral: true,
      visiblePeripheralCount: 0,
      showWechat: fWechat,
      showMail: fMail,
      showOrcaBot: fBot,
      visibleOtherBadgeCount: fOther
    })
  }
  if (fMail) {
    fMail = false
    pushCandidate('degraded', {
      siteChipMode: 'hidden',
      compactPeripheral: true,
      visiblePeripheralCount: 0,
      showWechat: fWechat,
      showMail: fMail,
      showOrcaBot: fBot,
      visibleOtherBadgeCount: 0
    })
  }
  if (fWechat) {
    fWechat = false
    pushCandidate('degraded', {
      siteChipMode: 'hidden',
      compactPeripheral: true,
      visiblePeripheralCount: 0,
      showWechat: fWechat,
      showMail: fMail,
      showOrcaBot: fBot,
      visibleOtherBadgeCount: 0
    })
  }
  if (fBot) {
    fBot = false
    pushCandidate('degraded', {
      siteChipMode: 'hidden',
      compactPeripheral: true,
      visiblePeripheralCount: 0,
      showWechat: false,
      showMail: false,
      showOrcaBot: false,
      visibleOtherBadgeCount: 0
    })
  }

  const evaluateCandidate = (cand: RightCandidate) => {
    const baseGap = leftBaseWidth > 0 && cand.rightWidth > 0 ? zoneGap : 0
    const fitsWithoutCenter = leftBaseWidth + baseGap + cand.rightWidth <= usableWidth
    if (!fitsWithoutCenter) return null
    if (!segments.length) {
      return { cand, visibleTelemetryCount: 0, telemetryCompact: false, centerWidth: 0 }
    }
    const leftWithSep = leftBaseWidth > 0 ? leftBaseWidth + CAPSULE_CLOCK_SEP_PX + zoneGap : 0
    const rightWithGap = cand.rightWidth > 0 ? zoneGap + cand.rightWidth : 0
    const centerAvail = usableWidth - leftWithSep - rightWithGap
    const normal = fitTelemetryCountIntoWidth(segments, centerAvail, {
      variant,
      styleMode,
      compactBarHidden,
      compactFit: false
    })
    const compact = fitTelemetryCountIntoWidth(segments, centerAvail, {
      variant,
      styleMode,
      compactBarHidden,
      compactFit: true
    })
    if (compact.count > normal.count) {
      return { cand, visibleTelemetryCount: compact.count, telemetryCompact: true, centerWidth: compact.width }
    }
    return { cand, visibleTelemetryCount: normal.count, telemetryCompact: false, centerWidth: normal.width }
  }

  const feasible = candidates
    .map(evaluateCandidate)
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)

  let chosen = feasible[0]
  if (!chosen) {
    // 极端超窄窗口兜底：清空右侧所有装饰，避免负剩余空间
    const emptyRight: RightCandidate = {
      tierGroup: 'degraded',
      siteChipMode: 'hidden',
      compactPeripheral: true,
      visiblePeripheralCount: 0,
      showWechat: false,
      showMail: false,
      showOrcaBot: false,
      visibleOtherBadgeCount: 0,
      rightWidth: 0
    }
    chosen = { cand: emptyRight, visibleTelemetryCount: 0, telemetryCompact: false, centerWidth: 0 }
  } else if (segments.length > 0) {
    // 在“完整保留外设”的梯队内优先让可见遥测项数最多（同项数时保留更靠前、更少降级的候选）；
    // 仅当保留外设时一项遥测都放不下，才回退到降级梯队中可见项数最多的候选。
    const pickBest = (group: RightCandidate['tierGroup']) => {
      let best: (typeof feasible)[number] | undefined
      for (const entry of feasible) {
        if (entry.cand.tierGroup !== group || entry.visibleTelemetryCount < 1) continue
        if (!best || entry.visibleTelemetryCount > best.visibleTelemetryCount) best = entry
      }
      return best
    }
    chosen = pickBest('preserve-periph') ?? pickBest('degraded') ?? chosen
  }

  const hasLeft = leftBaseWidth > 0
  const hasCenter = chosen.centerWidth > 0
  const hasRight = chosen.cand.rightWidth > 0
  const leftWidth = hasLeft ? leftBaseWidth + (hasCenter ? CAPSULE_CLOCK_SEP_PX : 0) : 0
  const activeZones = Number(hasLeft) + Number(hasCenter) + Number(hasRight)
  const interZoneGaps = Math.max(0, activeZones - 1) * zoneGap
  const totalUsedWidth = logoWidth + leftWidth + chosen.centerWidth + chosen.cand.rightWidth + interZoneGaps
  const remainingGapPx = safeContentWidth - totalUsedWidth

  return {
    safeContentWidth,
    leftWidth,
    centerWidth: chosen.centerWidth,
    rightWidth: chosen.cand.rightWidth,
    zoneGap,
    totalUsedWidth,
    remainingGapPx,
    visibleTelemetryCount: chosen.visibleTelemetryCount,
    telemetryCompact: chosen.telemetryCompact,
    siteChipMode: chosen.cand.siteChipMode,
    showDownloadChip: hasDownloadChip && chosen.cand.siteChipMode !== 'hidden',
    compactPeripheral: chosen.cand.compactPeripheral,
    visiblePeripheralCount: chosen.cand.visiblePeripheralCount,
    showWechat: chosen.cand.showWechat,
    showMail: chosen.cand.showMail,
    showOrcaBot: chosen.cand.showOrcaBot,
    visibleOtherBadgeCount: chosen.cand.visibleOtherBadgeCount
  }
}

/**
 * 按收起态主胶囊真实可用净宽，计算最多可**完整显示**的遥测项数（整项裁剪，绝不半字腰斩或碰撞右侧图标）。
 */
export function computeMaxVisibleTelemetryCount(
  segments: readonly TelemetrySegment[],
  input: TelemetryFitInput
): number {
  const total = segments.length
  if (total === 0) return 0
  if (typeof input.maxVisibleOverride === 'number' && Number.isFinite(input.maxVisibleOverride)) {
    return Math.max(0, Math.min(total, Math.floor(input.maxVisibleOverride)))
  }
  const width = input.capsuleWidth
  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) return total

  const domain = input.siteChipDomain ?? 'a'.repeat(Math.max(0, input.siteChipDomainLen ?? 5))
  const target = input.siteChipTarget ?? '节'.repeat(Math.max(0, input.siteChipTargetLen ?? 2))

  const plan = planCollapsedCapsuleBudget({
    capsuleWidth: width,
    shape: input.shape ?? 'floating',
    collapsedPaddingX: input.collapsedPaddingX,
    collapsedGap: input.collapsedGap,
    variant: input.variant,
    styleMode: input.styleMode,
    compactBarHidden: input.compactBarHidden,
    segments,
    hasWeather: input.hasWeather,
    weatherText: input.weatherText,
    hasMeetingMode: input.hasMeetingMode,
    hasClock: input.hasClock,
    hasEq: input.hasEq,
    hasWechat: input.hasWechat,
    hasMail: input.hasMail,
    hasOrcaBot: input.hasOrcaBot,
    hasSiteChip: input.hasSiteChip,
    hasDownloadChip: input.hasDownloadChip,
    siteChipDomain: domain,
    siteChipTarget: target,
    peripheralChargingFlags: input.peripheralChargingFlags,
    peripheralBadgeCount: input.peripheralBadgeCount,
    otherBadgeCount: input.otherBadgeCount
  })

  if (typeof input.minVisible === 'number' && Number.isFinite(input.minVisible)) {
    const minVis = Math.max(0, Math.min(total, Math.floor(input.minVisible)))
    return Math.max(minVis, plan.visibleTelemetryCount)
  }
  return plan.visibleTelemetryCount
}

export interface TelemetryMinWidthOptions {
  shape?: TelemetryShellShape
  variant?: string
  styleMode?: TelemetryStyle
  hasWeather?: boolean
  weatherText?: string
  hasMeetingMode?: boolean
  hasClock?: boolean
  hasEq?: boolean
  hasWechat?: boolean
  hasMail?: boolean
  hasOrcaBot?: boolean
  hasSiteChip?: boolean
  hasDownloadChip?: boolean
  siteChipDomain?: string
  siteChipTarget?: string
  siteChipDomainLen?: number
  siteChipTargetLen?: number
  scale?: number
  peripheralBadgeCount?: number
  peripheralChargingFlags?: readonly boolean[]
  otherBadgeCount?: number
  compactBarHidden?: boolean
  compactFit?: boolean
}

/** 估算全部启用指标在收起态主胶囊中完整渲染所需的最小逻辑宽（CSS px）。 */
export function estimateTelemetryMinWidth(
  readout: TelemetryReadout | null,
  options: TelemetryMinWidthOptions = {}
): number {
  if (!readout || !readout.segments.length) return 0
  const shape = options.shape ?? 'floating'
  const variant = options.variant ?? 'standard'
  const inset = shape === 'floating' ? CAPSULE_FLOATING_INSET_PX : CAPSULE_NOTCH_INSET_PX
  const logoW = variantLeftBadgeWidth(variant, CAPSULE_LEFT_ITEM_GAP_PX)

  const leftParts: number[] = []
  if (options.hasMeetingMode) leftParts.push(18)
  if (options.hasWeather) leftParts.push(estimateWeatherBadgeWidth(options.weatherText))
  if (options.hasClock) leftParts.push(CAPSULE_CLOCK_WIDTH_PX)
  const leftBase = leftParts.length
    ? leftParts.reduce((acc, w) => acc + w, 0) + (leftParts.length - 1) * CAPSULE_LEFT_ITEM_GAP_PX
    : 0
  const leftW = leftBase > 0 ? leftBase + CAPSULE_CLOCK_SEP_PX : 0

  const siteDomain =
    options.siteChipDomain ?? 'a'.repeat(Math.max(0, options.siteChipDomainLen ?? 5))
  const siteTarget =
    options.siteChipTarget ?? '节'.repeat(Math.max(0, options.siteChipTargetLen ?? 2))
  const periphFlags = options.peripheralChargingFlags
    ? [...options.peripheralChargingFlags]
    : Array<boolean>(Math.max(0, Math.floor(options.peripheralBadgeCount ?? 0))).fill(false)
  const rightW = measureRightZoneWidth(
    {
      siteChipMode: options.hasDownloadChip ? 'full' : 'hidden',
      compactPeripheral: false,
      visiblePeripheralCount: periphFlags.length,
      showWechat: Boolean(options.hasWechat),
      showMail: Boolean(options.hasMail),
      showOrcaBot: Boolean(options.hasOrcaBot),
      visibleOtherBadgeCount: Math.max(0, Math.floor(options.otherBadgeCount ?? 0))
    },
    siteDomain,
    siteTarget,
    periphFlags,
    Array<number>(Math.max(0, Math.floor(options.otherBadgeCount ?? 0))).fill(38)
  )

  const segSum = measureTelemetryRowWidth(readout.segments, readout.segments.length, {
    variant,
    styleMode: options.styleMode,
    compactBarHidden: options.compactBarHidden,
    compactFit: options.compactFit,
    dense: readout.segments.length >= 4
  })

  const gaps =
    (leftW > 0 ? CAPSULE_ZONE_GAP_PX : 0) + (rightW > 0 ? CAPSULE_ZONE_GAP_PX : 0)
  return Math.ceil(inset + logoW + leftW + segSum + rightW + gaps + CAPSULE_SUBPIXEL_GUARD_PX)
}

/** 按收起态可用宽度对 TelemetryReadout 执行确定性整项裁剪（保留完整 ariaText/tooltip）。 */
export function fitTelemetryReadout(
  readout: TelemetryReadout | null,
  input: TelemetryFitInput
): TelemetryReadout | null {
  if (!readout || !Array.isArray(readout.segments)) return readout
  const count = computeMaxVisibleTelemetryCount(readout.segments, input)
  if (count >= readout.segments.length) return readout
  const segments = readout.segments.slice(0, count)
  return {
    ...readout,
    segments,
    text: segments.map((item) => `${item.prefix} ${item.value}`).join(' · '),
    metricCount: segments.length
  }
}
