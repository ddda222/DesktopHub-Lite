/**
 * 通用滚字数字拆分纯函数（供 RbCounter 在收起态、分流页与控制台统一复用）。
 *
 * 所有函数无 DOM 依赖，便于 Node 单测直接覆盖。
 */

/** 可直接交给 RbCounter 的数值 + 单位拆分结果。 */
export interface RollingMetricParts {
  value: number
  decimals: number
  suffix: string
  formatSignature: string
}

/** 时钟 HH:MM 拆分结果。 */
export interface ClockParts {
  hours: number
  minutes: number
}

/** 倒计时 / 已用时长（MM:SS 或 H:MM:SS）拆分结果。 */
export interface CountdownParts {
  hours: number | null
  minutes: number
  seconds: number
}

/** 将字节数拆分为滚字数值与单位后缀（如 1.45 GB → { value: 1.45, decimals: 2, suffix: ' GB' }）。 */
export function splitBytesForRolling(bytes: number, compactUnit = false): RollingMetricParts {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0
  if (safe < 1024) {
    const suffix = compactUnit ? 'B' : ' B'
    return { value: Math.round(safe), decimals: 0, suffix, formatSignature: `bytes:${suffix}` }
  }
  const kb = safe / 1024
  if (kb < 1024) {
    const decimals = kb >= 100 ? 0 : 1
    const suffix = compactUnit ? 'K' : ' KB'
    return { value: Number(kb.toFixed(decimals)), decimals, suffix, formatSignature: `bytes:${suffix}:${decimals}` }
  }
  const mb = kb / 1024
  if (mb < 1024) {
    const decimals = mb >= 100 ? 0 : mb >= 10 ? 1 : 2
    const suffix = compactUnit ? 'M' : ' MB'
    return { value: Number(mb.toFixed(decimals)), decimals, suffix, formatSignature: `bytes:${suffix}:${decimals}` }
  }
  const gb = mb / 1024
  if (gb < 1024) {
    const decimals = gb >= 100 ? 0 : gb >= 10 ? 1 : 2
    const suffix = compactUnit ? 'G' : ' GB'
    return { value: Number(gb.toFixed(decimals)), decimals, suffix, formatSignature: `bytes:${suffix}:${decimals}` }
  }
  const tb = gb / 1024
  const decimals = tb >= 100 ? 0 : tb >= 10 ? 1 : 2
  const suffix = compactUnit ? 'T' : ' TB'
  return { value: Number(tb.toFixed(decimals)), decimals, suffix, formatSignature: `bytes:${suffix}:${decimals}` }
}

/** 将速率字节/秒拆分为滚字数值与单位后缀（如 14.5M/s）。 */
export function splitSpeedMetric(bytesPerSec: number, verbose = false): RollingMetricParts {
  const safe = Number.isFinite(bytesPerSec) && bytesPerSec > 0 ? bytesPerSec : 0
  const kb = safe / 1024
  if (kb < 1024) {
    const rounded = kb >= 100 ? Math.round(kb) : kb >= 1 ? Math.round(kb) : safe > 0 ? 1 : 0
    const suffix = verbose ? ' KB/s' : 'K/s'
    return { value: rounded, decimals: 0, suffix, formatSignature: `speed:${suffix}` }
  }
  const mb = kb / 1024
  if (mb < 1024) {
    const decimals = mb >= 10 ? 0 : 1
    const suffix = verbose ? ' MB/s' : 'M/s'
    return { value: Number(mb.toFixed(decimals)), decimals, suffix, formatSignature: `speed:${suffix}:${decimals}` }
  }
  const gb = mb / 1024
  const decimals = gb >= 10 ? 0 : 1
  const suffix = verbose ? ' GB/s' : 'G/s'
  return { value: Number(gb.toFixed(decimals)), decimals, suffix, formatSignature: `speed:${suffix}:${decimals}` }
}

/** 从已格式化网速文本（如 "2K/s"、"14.5M/s"、"1.2 MB/s"）解析滚字数值与后缀。 */
export function parseSpeedForRolling(text: string): RollingMetricParts | null {
  const trimmed = text.trim()
  const match = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*([A-Za-z]+(?:\/s)?)$/)
  if (!match) return null
  const numStr = match[1]!
  const unit = match[2]!
  const value = Number(numStr)
  if (!Number.isFinite(value)) return null
  const dotIdx = numStr.indexOf('.')
  const decimals = dotIdx >= 0 ? numStr.length - dotIdx - 1 : 0
  const hasSpace = /\d\s+[A-Za-z]/.test(trimmed)
  const suffix = hasSpace ? ` ${unit}` : unit
  return {
    value,
    decimals,
    suffix,
    formatSignature: `speed:${suffix}:${decimals}`
  }
}

/** 解析 HH:MM 格式时钟文本，非标准格式返回 null。 */
export function parseClockParts(clockText: string): ClockParts | null {
  const match = clockText.trim().match(/^(\d{1,2}):(\d{2})$/)
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null
  return { hours, minutes }
}

/** 解析 MM:SS 或 H:MM:SS 格式时长文本，非标准格式返回 null。 */
export function parseCountdownParts(text: string): CountdownParts | null {
  const trimmed = text.trim()
  const hms = trimmed.match(/^(\d+):(\d{2}):(\d{2})$/)
  if (hms) {
    const hours = Number(hms[1])
    const minutes = Number(hms[2])
    const seconds = Number(hms[3])
    if (Number.isFinite(hours) && Number.isFinite(minutes) && Number.isFinite(seconds)) {
      return { hours, minutes, seconds }
    }
  }
  const ms = trimmed.match(/^(\d+):(\d{2})$/)
  if (ms) {
    const minutes = Number(ms[1])
    const seconds = Number(ms[2])
    if (Number.isFinite(minutes) && Number.isFinite(seconds)) {
      return { hours: null, minutes, seconds }
    }
  }
  return null
}
