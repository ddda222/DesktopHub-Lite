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

    const loadLevel: TelemetryAlertLevel = pct === null ? 'normal' : pct >= 85 ? 'hot' : pct >= 65 ? 'warm' : 'normal'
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

export type TelemetryShellShape = 'floating' | 'notch' | 'split'
export type SiteChipMode = 'full' | 'compact' | 'target-only' | 'hidden'

/** 与 capsuleLockMetrics.ts 同源的安全区常量（保持本文件零运行时跨模块 import，供单测直接加载）。 */
const CAPSULE_ZONE_GAP_PX = 8
const CAPSULE_FLOATING_INSET_PX = 32
const CAPSULE_NOTCH_INSET_PX = 36
const CAPSULE_RIGHT_ITEM_GAP_PX = 5
const CAPSULE_LEFT_ITEM_GAP_PX = 6
const CAPSULE_CLOCK_SEP_PX = 7 // 1px 竖线 + 6px 间距
const CAPSULE_SUBPIXEL_GUARD_PX = 4

function resolveSafeContentWidth(
  capsuleWidth: number,
  shape: TelemetryShellShape = 'floating'
): number {
  if (!Number.isFinite(capsuleWidth) || capsuleWidth <= 0) return 0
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

/** 估算天气徽标真实宽度（13px 图标 + 3px 间距 + 温度等宽文本，未传文本时保守覆盖 -12°）。 */
export function estimateWeatherBadgeWidth(weatherText?: string): number {
  if (typeof weatherText === 'string' && weatherText.trim().length > 0) {
    const clean = weatherText.trim()
    return 13 + 3 + Math.max(24, Math.ceil(clean.length * 7.4))
  }
  return 48
}

/** 估算 FlClash 分流胶囊在给定限宽模式下的真实渲染宽度（严格受硬上限约束）。 */
export function estimateSiteChipWidth(
  domain: string,
  target: string,
  mode: SiteChipMode
): number {
  if (mode === 'hidden') return 0
  if (mode === 'target-only') {
    const exitW = Math.min(44, estimateTextPx(target, 1, 6.0, 10.0)) + 6
    return Math.min(60, Math.ceil(10 + exitW))
  }
  if (mode === 'compact') {
    const domW = Math.min(46, estimateTextPx(domain, 1, 6.2, 10.4))
    const exitW = Math.min(36, estimateTextPx(target, 1, 6.0, 10.0)) + 6
    return Math.min(101, Math.ceil(10 + 3 + domW + exitW))
  }
  const domW = Math.min(64, estimateTextPx(domain, 1, 6.4, 10.6))
  const exitW = Math.min(44, estimateTextPx(target, 1, 6.2, 10.2)) + 8
  return Math.min(132, Math.ceil(12 + 4 + domW + exitW))
}

/** 估算单个外设电量胶囊的真实渲染宽度（常规 64/75px，紧凑 56/66px）。 */
export function estimatePeripheralChipWidth(charging: boolean, compact = false): number {
  if (compact) return charging ? 66 : 56
  return charging ? 75 : 64
}

export interface TelemetryFitInput {
  /** 收起态主胶囊逻辑宽（已锁宽）。未传入或 <= 0 时不裁剪。 */
  capsuleWidth?: number
  /** 外壳形态（notch / split 额外扣除耳翼安全内边距）。 */
  shape?: TelemetryShellShape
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

/** 估算单条遥测指标在收起胶囊中的完整渲染宽度（CSS px，对齐真实样式表）。 */
export function estimateTelemetrySegmentWidth(
  seg: TelemetrySegment,
  options: {
    variant?: string
    styleMode?: TelemetryStyle
    compactBarHidden?: boolean
    compactFit?: boolean
    dense?: boolean
  } = {}
): number {
  const variant = options.variant ?? 'standard'
  const styleMode = options.styleMode ?? 'bar'
  const compactBarHidden = Boolean(options.compactBarHidden)
  const compactFit = Boolean(options.compactFit)
  const dense = Boolean(options.dense)
  const isWide = WIDE_FONT_VARIANTS.has(variant)
  const charFactor = variant === 'pixel' ? 1.18 : isWide ? 1.12 : 1.0
  const innerGap = compactFit ? 2.5 : dense ? 3.5 : 5

  if (seg.metric === 'net' || (!seg.metric && (seg.prefix === '↓' || seg.prefix === '↑'))) {
    const arrowPx = 11
    const rawValPx = estimateTextPx(seg.value, charFactor, compactFit ? 6.6 : 7.3, 10.5)
    const minValPx = compactFit ? 44 : 49
    return Math.ceil(arrowPx + innerGap + Math.max(minValPx, rawValPx) + 2)
  }

  const prePx =
    seg.metric === 'cpu' || seg.metric === 'gpu' || seg.metric === 'memory'
      ? (compactFit ? 20 : dense ? 22 : 24) * charFactor
      : estimateTextPx(seg.prefix, charFactor, compactFit ? 5.8 : dense ? 6.2 : 6.8, 10.2)

  let graphicPx = 0
  if (seg.metric) {
    switch (styleMode) {
      case 'bar':
        graphicPx = compactBarHidden ? 0 : compactFit ? 14 : dense ? 18 : 24
        break
      case 'ring':
      case 'dots':
        graphicPx = 13
        break
      case 'pulse':
        graphicPx = 15
        break
      case 'gauge':
        graphicPx = 20
        break
      case 'wave':
        graphicPx = 22
        break
      case 'tick':
        graphicPx = 34
        break
      case 'text':
      default:
        graphicPx = 0
        break
    }
  }

  const rawPctPx = estimateTextPx(seg.value, charFactor, compactFit ? 6.6 : 7.2, 10.2)
  const minPctPx = (compactFit ? 27 : 31) * charFactor
  const valPx = Math.max(minPctPx, rawPctPx)
  const innerGaps = (graphicPx > 0 ? 2 : 1) * innerGap
  return Math.ceil(prePx + valPx + graphicPx + innerGaps + 2)
}

/** 估算前 `count` 项遥测并排显示时的总渲染宽度（含项间间距）。 */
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
  const dense = Boolean(options.dense || safeCount >= 4)
  const segGap = options.compactFit ? 5 : dense ? 7 : 10
  let total = 0
  for (let i = 0; i < safeCount; i++) {
    total += estimateTelemetrySegmentWidth(segments[i], { ...options, dense })
    if (i > 0) total += segGap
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
  variant?: string
  styleMode?: TelemetryStyle
  compactBarHidden?: boolean
  segments?: readonly TelemetrySegment[]
  hasWeather?: boolean
  weatherText?: string
  hasClock?: boolean
  hasEq?: boolean
  hasWechat?: boolean
  hasMail?: boolean
  hasOrcaBot?: boolean
  hasSiteChip?: boolean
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
  periphFlags: readonly boolean[],
  otherWidths: readonly number[]
): number {
  const parts: number[] = []
  if (candidate.showWechat) parts.push(22)
  if (candidate.showMail) parts.push(22)
  if (candidate.showOrcaBot) parts.push(24)
  if (candidate.siteChipMode !== 'hidden') {
    parts.push(estimateSiteChipWidth(siteDomain, siteTarget, candidate.siteChipMode))
  }
  for (let i = 0; i < candidate.visiblePeripheralCount; i++) {
    parts.push(estimatePeripheralChipWidth(Boolean(periphFlags[i]), candidate.compactPeripheral))
  }
  for (let i = 0; i < candidate.visibleOtherBadgeCount; i++) {
    parts.push(Math.max(18, Math.ceil(otherWidths[i] ?? 38)))
  }
  if (!parts.length) return 0
  return parts.reduce((acc, w) => acc + w, 0) + (parts.length - 1) * CAPSULE_RIGHT_ITEM_GAP_PX
}

/**
 * 三段式收起态统一宽度预算仲裁（纯函数）：
 * - 按真实 CSS 像素扣减耳翼、安全内边距、左侧（声波+天气+时钟+竖线）、右侧（提醒图标+分流胶囊+外设电量+其他徽标）与区间间距；
 * - 优先保住高优提醒图标与全部外设，必要时把 FlClash 分流胶囊降级为 compact / target-only，并确定性减少可见遥测项数；
 * - 保证 `totalUsedWidth <= safeContentWidth`、`remainingGapPx >= 0`、`zoneGap >= 8`。
 */
export function planCollapsedCapsuleBudget(
  input: CollapsedCapsuleBudgetInput
): CollapsedCapsuleBudgetPlan {
  const shape = input.shape ?? 'floating'
  const variant = input.variant ?? 'standard'
  const styleMode = input.styleMode ?? 'bar'
  const compactBarHidden = Boolean(input.compactBarHidden)
  const segments = input.segments ?? []
  const isWide = WIDE_FONT_VARIANTS.has(variant)

  const safeContentWidth = resolveSafeContentWidth(input.capsuleWidth, shape)
  const logoWidth = variantLeftBadgeWidth(variant, CAPSULE_LEFT_ITEM_GAP_PX)
  const usableWidth = Math.max(0, safeContentWidth - logoWidth - CAPSULE_SUBPIXEL_GUARD_PX)

  const leftParts: number[] = []
  if (input.hasEq) leftParts.push(22)
  if (input.hasWeather) leftParts.push(estimateWeatherBadgeWidth(input.weatherText))
  if (input.hasClock) leftParts.push(isWide ? 44 : 40)
  const leftBaseWidth = leftParts.length
    ? leftParts.reduce((acc, w) => acc + w, 0) + (leftParts.length - 1) * CAPSULE_LEFT_ITEM_GAP_PX
    : 0

  const siteDomain = input.siteChipDomain ?? ''
  const siteTarget = input.siteChipTarget ?? ''
  const hasSiteChip = Boolean(input.hasSiteChip)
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
    const baseGap = leftBaseWidth > 0 && cand.rightWidth > 0 ? CAPSULE_ZONE_GAP_PX : 0
    const fitsWithoutCenter = leftBaseWidth + baseGap + cand.rightWidth <= usableWidth
    if (!fitsWithoutCenter) return null
    if (!segments.length) {
      return { cand, visibleTelemetryCount: 0, telemetryCompact: false, centerWidth: 0 }
    }
    const leftWithSep = leftBaseWidth > 0 ? leftBaseWidth + CAPSULE_CLOCK_SEP_PX + CAPSULE_ZONE_GAP_PX : 0
    const rightWithGap = cand.rightWidth > 0 ? CAPSULE_ZONE_GAP_PX + cand.rightWidth : 0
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
    const preserveWithTelemetry = feasible.find(
      (entry) => entry.cand.tierGroup === 'preserve-periph' && entry.visibleTelemetryCount >= 1
    )
    if (preserveWithTelemetry) {
      chosen = preserveWithTelemetry
    } else {
      const anyWithTelemetry = feasible.find((entry) => entry.visibleTelemetryCount >= 1)
      if (anyWithTelemetry) chosen = anyWithTelemetry
    }
  }

  const hasLeft = leftBaseWidth > 0
  const hasCenter = chosen.centerWidth > 0
  const hasRight = chosen.cand.rightWidth > 0
  const leftWidth = hasLeft ? leftBaseWidth + (hasCenter ? CAPSULE_CLOCK_SEP_PX : 0) : 0
  const activeZones = Number(hasLeft) + Number(hasCenter) + Number(hasRight)
  const interZoneGaps = Math.max(0, activeZones - 1) * CAPSULE_ZONE_GAP_PX
  const totalUsedWidth = logoWidth + leftWidth + chosen.centerWidth + chosen.cand.rightWidth + interZoneGaps
  const remainingGapPx = safeContentWidth - totalUsedWidth

  return {
    safeContentWidth,
    leftWidth,
    centerWidth: chosen.centerWidth,
    rightWidth: chosen.cand.rightWidth,
    zoneGap: CAPSULE_ZONE_GAP_PX,
    totalUsedWidth,
    remainingGapPx,
    visibleTelemetryCount: chosen.visibleTelemetryCount,
    telemetryCompact: chosen.telemetryCompact,
    siteChipMode: chosen.cand.siteChipMode,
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
    variant: input.variant,
    styleMode: input.styleMode,
    compactBarHidden: input.compactBarHidden,
    segments,
    hasWeather: input.hasWeather,
    weatherText: input.weatherText,
    hasClock: input.hasClock,
    hasEq: input.hasEq,
    hasWechat: input.hasWechat,
    hasMail: input.hasMail,
    hasOrcaBot: input.hasOrcaBot,
    hasSiteChip: input.hasSiteChip,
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
  hasClock?: boolean
  hasEq?: boolean
  hasWechat?: boolean
  hasMail?: boolean
  hasOrcaBot?: boolean
  hasSiteChip?: boolean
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
  const isWide = WIDE_FONT_VARIANTS.has(variant)
  const inset = shape === 'floating' ? CAPSULE_FLOATING_INSET_PX : CAPSULE_NOTCH_INSET_PX
  const logoW = variantLeftBadgeWidth(variant, CAPSULE_LEFT_ITEM_GAP_PX)

  const leftParts: number[] = []
  if (options.hasEq) leftParts.push(22)
  if (options.hasWeather) leftParts.push(estimateWeatherBadgeWidth(options.weatherText))
  if (options.hasClock) leftParts.push(isWide ? 44 : 40)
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
      siteChipMode: options.hasSiteChip ? 'full' : 'hidden',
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
