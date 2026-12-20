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

export interface TelemetryFitInput {
  /** 主胶囊逻辑宽（已扣掉右侧系统舱宽）。未传入或 <= 0 时不裁剪。 */
  capsuleWidth?: number
  /** 外壳变体（决定左侧变体徽标占宽与等宽宽字体字符系数）。 */
  variant?: string
  /** 遥测图形样式。 */
  styleMode?: TelemetryStyle
  /** 极限多元素并发下是否已通过 CSS 隐藏 bar 细进度条。 */
  compactBarHidden?: boolean
  /** 是否开启一体式系统舱。 */
  hasSystemBay?: boolean
  /** 是否显示左侧常驻时钟与分隔线。 */
  hasClock?: boolean
  /** 是否显示声波按钮。 */
  hasEq?: boolean
  /** 是否显示微信翠绿微图标按钮。 */
  hasWechat?: boolean
  /** 是否显示行内 Orca 机器人按钮。 */
  hasOrcaBot?: boolean
  /** 是否显示浏览器站点出口芯片。 */
  hasSiteChip?: boolean
  /** 站点出口芯片域名与出口短名长度（用于更精准估算宽度）。 */
  siteChipDomainLen?: number
  siteChipTargetLen?: number
  /** 是否显示 Orca 双账号额度环。 */
  hasOrcaRing?: boolean
  /** 外设电量芯片数量。 */
  peripheralBadgeCount?: number
  /** 其他非外设徽标数量。 */
  otherBadgeCount?: number
  /** 允许的最少保留项数（默认 1，可显式传 0 允许极窄下完全隐藏遥测只留时钟）。 */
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

/** 估算单条遥测指标在收起胶囊中的完整渲染宽度（CSS px）。 */
export function estimateTelemetrySegmentWidth(
  seg: TelemetrySegment,
  options: {
    variant?: string
    styleMode?: TelemetryStyle
    hasSystemBay?: boolean
    compactBarHidden?: boolean
  } = {}
): number {
  const variant = options.variant ?? 'standard'
  const styleMode = options.styleMode ?? 'bar'
  const hasSystemBay = Boolean(options.hasSystemBay)
  const compactBarHidden = Boolean(options.compactBarHidden)
  const isWide = WIDE_FONT_VARIANTS.has(variant)
  const charFactor = variant === 'pixel' ? 1.18 : isWide ? 1.12 : 1.0
  const dense = hasSystemBay && compactBarHidden

  const prePx = estimateTextPx(seg.prefix, charFactor, dense ? 5.8 : 6.8, dense ? 9.5 : 10.5)
  const valText =
    seg.metric === 'cpu' || seg.metric === 'gpu' || seg.metric === 'memory'
      ? seg.value.length >= 3
        ? seg.value
        : '88%'
      : seg.value
  const valPx = estimateTextPx(valText, charFactor, dense ? 6.8 : 7.4, dense ? 9.5 : 10.5)

  let graphicPx = 0
  if (seg.metric && seg.metric !== 'net') {
    switch (styleMode) {
      case 'bar':
        graphicPx = compactBarHidden ? 0 : (hasSystemBay ? 18 : 24)
        break
      case 'ring':
      case 'pulse':
      case 'dots':
        graphicPx = 16
        break
      case 'gauge':
        graphicPx = 24
        break
      case 'wave':
      case 'tick':
        graphicPx = 29
        break
      case 'text':
      default:
        graphicPx = 0
        break
    }
  }
  const innerGaps = (graphicPx > 0 ? 2 : 1) * (hasSystemBay ? 3.5 : 5)
  return Math.ceil(prePx + valPx + graphicPx + innerGaps + 2)
}

/**
 * 按收起态主胶囊剩余可用宽度，计算最多可**完整显示**的遥测项数（整项裁剪，绝不半字腰斩）。
 */
export function computeMaxVisibleTelemetryCount(
  segments: readonly TelemetrySegment[],
  input: TelemetryFitInput
): number {
  const total = segments.length
  if (total === 0) return 0
  const width = input.capsuleWidth
  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) return total

  const variant = input.variant ?? 'standard'
  const hasSystemBay = Boolean(input.hasSystemBay)
  const compactBarHidden = Boolean(input.compactBarHidden)
  const gap = hasSystemBay ? 4 : 6
  const isWide = WIDE_FONT_VARIANTS.has(variant)

  // 容器左右安全留白（pixel 的 .capsule-label 自带内边框与内边距，额外预留）
  let reserved = variant === 'pixel'
    ? (hasSystemBay ? 24 : 36)
    : (hasSystemBay ? 14 : 26)

  // 左侧变体徽标占宽
  if (variant === 'mecha') reserved += 40 + gap
  else if (variant === 'pixel') reserved += 28 + gap
  else if (variant === 'blueprint') reserved += 42 + gap
  else if (variant === 'neon') reserved += 44 + gap

  // 左侧常驻时钟 + 分隔竖线
  if (input.hasClock) {
    const clockW = isWide ? (compactBarHidden ? 40 : 44) : (compactBarHidden ? 34 : 38)
    reserved += clockW + 1 + gap * 2
  }

  if (input.hasEq) reserved += 22 + gap
  if (input.hasWechat) reserved += 22 + gap
  if (input.hasOrcaBot) reserved += 24 + gap
  if (input.hasSiteChip) {
    const domLen = Math.min(input.siteChipDomainLen ?? 5, 6)
    const tgtLen = Math.min(input.siteChipTargetLen ?? 2, 3)
    const chipW = Math.min(hasSystemBay ? 58 : 84, Math.max(38, 16 + domLen * 5.2 + tgtLen * 11))
    reserved += chipW + gap + 1
  }
  if (input.hasOrcaRing) reserved += (hasSystemBay ? 44 : 54) + gap

  const periphCount = Math.max(0, Math.floor(input.peripheralBadgeCount ?? 0))
  if (periphCount > 0) {
    const each = hasSystemBay ? (compactBarHidden ? 46 : 58) : 66
    reserved += periphCount * each + Math.max(0, periphCount - 1) * 6 + gap
  }
  const otherCount = Math.max(0, Math.floor(input.otherBadgeCount ?? 0))
  if (otherCount > 0) {
    reserved += otherCount * 36 + gap
  }

  const remaining = width - reserved
  const sepW = hasSystemBay ? (compactBarHidden ? 6 : 8) : 10
  let used = 0
  let fitted = 0
  for (let i = 0; i < total; i++) {
    const segW = estimateTelemetrySegmentWidth(segments[i], {
      variant,
      styleMode: input.styleMode,
      hasSystemBay,
      compactBarHidden
    })
    const need = (i > 0 ? sepW : 0) + segW
    if (used + need <= remaining) {
      used += need
      fitted++
    } else {
      break
    }
  }

  const minVis = Math.max(0, Math.min(total, input.minVisible ?? 1))
  if (fitted < minVis) {
    // 只有剩余空间足以容纳首项（允许 2px 容差）或调用方强保 minVisible 时保留，否则整项隐藏
    const firstW = estimateTelemetrySegmentWidth(segments[0], {
      variant,
      styleMode: input.styleMode,
      hasSystemBay,
      compactBarHidden
    })
    return remaining + 2 >= firstW ? minVis : (input.minVisible === undefined ? 0 : minVis)
  }
  return fitted
}

export interface TelemetryMinWidthOptions {
  variant?: string
  styleMode?: TelemetryStyle
  hasSystemBay?: boolean
  hasClock?: boolean
  hasEq?: boolean
  hasWechat?: boolean
  hasOrcaBot?: boolean
  hasSiteChip?: boolean
  siteChipDomainLen?: number
  siteChipTargetLen?: number
  hasOrcaRing?: boolean
  peripheralBadgeCount?: number
  otherBadgeCount?: number
  compactBarHidden?: boolean
}

/** 估算全部启用指标在收起态主胶囊中完整渲染所需的最小逻辑宽（CSS px）。 */
export function estimateTelemetryMinWidth(
  readout: TelemetryReadout | null,
  options: TelemetryMinWidthOptions = {}
): number {
  if (!readout || !readout.segments.length) return 0
  const variant = options.variant ?? 'standard'
  const hasSystemBay = Boolean(options.hasSystemBay)
  const compactBarHidden = Boolean(options.compactBarHidden)
  const gap = hasSystemBay ? 4 : 6
  const isWide = WIDE_FONT_VARIANTS.has(variant)

  let reserved = variant === 'pixel'
    ? (hasSystemBay ? 22 : 34)
    : (hasSystemBay ? 18 : 26)

  if (variant === 'mecha') reserved += 40 + gap
  else if (variant === 'pixel') reserved += 28 + gap
  else if (variant === 'blueprint') reserved += 42 + gap
  else if (variant === 'neon') reserved += 44 + gap

  if (options.hasClock) {
    const clockW = isWide ? (compactBarHidden ? 40 : 44) : (compactBarHidden ? 36 : 40)
    reserved += clockW + 1 + gap * 2
  }
  if (options.hasEq) reserved += 22 + gap
  if (options.hasWechat) reserved += 22 + gap
  if (options.hasOrcaBot) reserved += 26 + gap
  if (options.hasSiteChip) {
    const domLen = Math.min(options.siteChipDomainLen ?? 5, 6)
    const tgtLen = Math.min(options.siteChipTargetLen ?? 2, 3)
    const chipW = Math.min(hasSystemBay ? 58 : 84, Math.max(38, 16 + domLen * 5.2 + tgtLen * 11))
    reserved += chipW + gap + 1
  }
  if (options.hasOrcaRing) reserved += (hasSystemBay ? 60 : 68) + gap

  const periphCount = Math.max(0, Math.floor(options.peripheralBadgeCount ?? 0))
  if (periphCount > 0) {
    const each = hasSystemBay ? (compactBarHidden ? 46 : 56) : 64
    reserved += periphCount * each + Math.max(0, periphCount - 1) * 6 + gap
  }
  const otherCount = Math.max(0, Math.floor(options.otherBadgeCount ?? 0))
  if (otherCount > 0) {
    reserved += otherCount * 36 + gap
  }

  const sepW = hasSystemBay ? 6 : 8
  let segSum = 0
  for (let i = 0; i < readout.segments.length; i++) {
    segSum += estimateTelemetrySegmentWidth(readout.segments[i], {
      variant,
      styleMode: options.styleMode,
      hasSystemBay,
      compactBarHidden
    })
    if (i > 0) segSum += sepW
  }
  // 留 18px 安全冗余覆盖 .capsule-bar 左右内边距与 flex 间距，杜绝低缩放或两位百分比撞车
  return Math.ceil(reserved + segSum + 18)
}

/** 按收起态可用宽度对 TelemetryReadout 执行整项裁剪（保留完整 ariaText/tooltip）。 */
export function fitTelemetryReadout(
  readout: TelemetryReadout | null,
  input: TelemetryFitInput
): TelemetryReadout | null {
  if (!readout || !Array.isArray(readout.segments)) return readout
  // 若传入了显式极窄 minVisible 才裁剪；默认在正常胶囊宽度（>=120px）下优先通过紧凑排布保留用户开启的全部指标
  const count = computeMaxVisibleTelemetryCount(readout.segments, input)
  if (count >= readout.segments.length) return readout
  if (input.minVisible === undefined && (input.capsuleWidth ?? 0) >= 120) {
    return readout
  }
  const segments = readout.segments.slice(0, count)
  return {
    ...readout,
    segments,
    text: segments.map((item) => `${item.prefix} ${item.value}`).join(' · '),
    metricCount: segments.length
  }
}
