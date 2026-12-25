/**
 * 分流流量统计环形图切分与高速下载应用展示纯函数模块（零 React/DOM 耦合，供单测直接加载）。
 */
import {
  HIGH_SPEED_DOWNLOAD_THRESHOLD_BPS,
  formatDownloadSpeed,
  formatFriendlyAppName,
  formatTargetLabel,
  type FlClashActiveDownloadApp,
  type FlClashTrafficSnapshot
} from './types'

export type TrafficChartDimension = 'outlets' | 'domains' | 'apps'

/** 流量统计五级调色阶梯（接入 schema v3 图表色板 CSS 变量，默认回落极简石墨阶梯）。 */
export const GRAPHITE_CHART_PALETTE = [
  'var(--chart-ramp-1, #e4e4e7)',
  'var(--chart-ramp-2, #a1a1aa)',
  'var(--chart-ramp-3, #71717a)',
  'var(--chart-ramp-4, #52525b)',
  'var(--chart-ramp-5, #3f3f46)'
] as const

export const DIRECT_SLICE_COLOR = 'var(--success)'
export const REJECT_SLICE_COLOR = 'var(--danger)'
export const OTHER_SLICE_COLOR = 'var(--chart-ramp-5, #3f3f46)'

const OTHER_SLICE_KEY = '__other__'
const DEFAULT_DONUT_RADIUS = 50
const DEFAULT_MAX_SLICES = 5
const SLICE_GAP_PX = 1.8

export interface TrafficDonutSlice {
  key: string
  label: string
  color: string
  value: number
  totalBytes: number
  connectionCount: number
  sharePercent: number
  isDirect: boolean
  isReject: boolean
  isOther: boolean
  dashLength: number
  dashOffset: number
}

export interface TrafficLegendItem {
  key: string
  sliceKey: string
  label: string
  subLabel?: string
  target: string
  color: string
  value: number
  totalBytes: number
  uploadBytes: number
  downloadBytes: number
  connectionCount: number
  sharePercent: number
  isDirect: boolean
  isReject: boolean
  tooltip: string
}

export interface TrafficDonutModel {
  dimension: TrafficChartDimension
  metricMode: 'bytes' | 'connections'
  totalValue: number
  totalBytes: number
  totalUploadBytes: number
  totalDownloadBytes: number
  totalConnections: number
  radius: number
  circumference: number
  slices: TrafficDonutSlice[]
  legend: TrafficLegendItem[]
}

interface RawRow {
  key: string
  label: string
  subLabel?: string
  target: string
  totalBytes: number
  uploadBytes: number
  downloadBytes: number
  connectionCount: number
  tooltip: string
}

function resolveSliceColor(
  dimension: TrafficChartDimension,
  target: string,
  paletteIdx: number
): string {
  if (dimension === 'outlets') {
    if (target === 'DIRECT') return DIRECT_SLICE_COLOR
    if (target === 'REJECT') return REJECT_SLICE_COLOR
  }
  return GRAPHITE_CHART_PALETTE[paletteIdx % GRAPHITE_CHART_PALETTE.length]
}

function round1(val: number): number {
  return Math.round(val * 10) / 10
}

/** 将 TrafficSnapshot 按选定维度切分为 SVG 环形弧段与联动图例模型。 */
export function buildTrafficDonutModel(
  snapshot: FlClashTrafficSnapshot,
  dimension: TrafficChartDimension,
  options: { radius?: number; maxSlices?: number } = {}
): TrafficDonutModel {
  const radius = options.radius && options.radius > 0 ? options.radius : DEFAULT_DONUT_RADIUS
  const maxSlices = Math.max(1, options.maxSlices ?? DEFAULT_MAX_SLICES)
  const circumference = 2 * Math.PI * radius

  let rawRows: RawRow[] = []
  if (dimension === 'outlets') {
    rawRows = snapshot.outlets.map((o) => ({
      key: `outlet:${o.target}`,
      label: formatTargetLabel(o.target),
      target: o.target,
      totalBytes: o.totalBytes,
      uploadBytes: o.uploadBytes,
      downloadBytes: o.downloadBytes,
      connectionCount: o.connectionCount,
      tooltip: `出口：${formatTargetLabel(o.target)} · 主要域名：${o.topDomains.join(', ') || '无'}`
    }))
  } else if (dimension === 'domains') {
    rawRows = snapshot.topDomains.map((d) => ({
      key: `domain:${d.domain}|${d.target}`,
      label: d.domain,
      subLabel: formatTargetLabel(d.target),
      target: d.target,
      totalBytes: d.totalBytes,
      uploadBytes: d.uploadBytes,
      downloadBytes: d.downloadBytes,
      connectionCount: d.connectionCount,
      tooltip: `${d.domain} · 出口 ${formatTargetLabel(d.target)} · 规则 ${d.matchedRule} · 进程 ${d.processes.join(', ') || '未知'}`
    }))
  } else {
    rawRows = snapshot.topApps.map((a) => {
      const display = formatFriendlyAppName(a.processName)
      return {
        key: `app:${a.processName}`,
        label: display,
        subLabel: formatTargetLabel(a.target),
        target: a.target,
        totalBytes: a.totalBytes,
        uploadBytes: a.uploadBytes,
        downloadBytes: a.downloadBytes,
        connectionCount: a.connectionCount,
        tooltip: `${a.processName} · 出口 ${formatTargetLabel(a.target)} · 主要域名：${a.topDomains.join(', ') || '无'}`
      }
    })
  }

  const bytesSum = rawRows.reduce((acc, r) => acc + Math.max(0, r.totalBytes), 0)
  const metricMode: 'bytes' | 'connections' = bytesSum > 0 ? 'bytes' : 'connections'
  const pickValue = (r: RawRow) => (metricMode === 'bytes' ? Math.max(0, r.totalBytes) : Math.max(0, r.connectionCount))

  const sorted = [...rawRows].sort((a, b) => {
    const dv = pickValue(b) - pickValue(a)
    if (dv !== 0) return dv
    const dc = b.connectionCount - a.connectionCount
    if (dc !== 0) return dc
    return a.label.localeCompare(b.label)
  })

  const totalValue = sorted.reduce((acc, r) => acc + pickValue(r), 0)
  if (!sorted.length || totalValue <= 0) {
    return {
      dimension,
      metricMode,
      totalValue: 0,
      totalBytes: snapshot.totalBytes,
      totalUploadBytes: snapshot.totalUploadBytes,
      totalDownloadBytes: snapshot.totalDownloadBytes,
      totalConnections: snapshot.totalConnections,
      radius,
      circumference,
      slices: [],
      legend: []
    }
  }

  const head = sorted.slice(0, maxSlices)
  const tail = sorted.slice(maxSlices)

  let neutralIdx = 0
  const legend: TrafficLegendItem[] = []
  const sliceDrafts: Array<Omit<TrafficDonutSlice, 'dashLength' | 'dashOffset'>> = []

  for (const row of head) {
    const value = pickValue(row)
    const isDirect = row.target === 'DIRECT'
    const isReject = row.target === 'REJECT'
    const usesSemantic = dimension === 'outlets' && (isDirect || isReject)
    const color = resolveSliceColor(dimension, row.target, usesSemantic ? 0 : neutralIdx++)
    const sharePercent = round1((value / totalValue) * 100)

    sliceDrafts.push({
      key: row.key,
      label: row.label,
      color,
      value,
      totalBytes: row.totalBytes,
      connectionCount: row.connectionCount,
      sharePercent,
      isDirect: usesSemantic && isDirect,
      isReject: usesSemantic && isReject,
      isOther: false
    })
    legend.push({
      key: row.key,
      sliceKey: row.key,
      label: row.label,
      subLabel: row.subLabel,
      target: row.target,
      color,
      value,
      totalBytes: row.totalBytes,
      uploadBytes: row.uploadBytes,
      downloadBytes: row.downloadBytes,
      connectionCount: row.connectionCount,
      sharePercent,
      isDirect,
      isReject,
      tooltip: row.tooltip
    })
  }

  if (tail.length > 0) {
    const tailVal = tail.reduce((acc, r) => acc + pickValue(r), 0)
    const tailBytes = tail.reduce((acc, r) => acc + r.totalBytes, 0)
    const tailConns = tail.reduce((acc, r) => acc + r.connectionCount, 0)
    if (tailVal > 0) {
      sliceDrafts.push({
        key: OTHER_SLICE_KEY,
        label: `其他 (${tail.length})`,
        color: OTHER_SLICE_COLOR,
        value: tailVal,
        totalBytes: tailBytes,
        connectionCount: tailConns,
        sharePercent: round1((tailVal / totalValue) * 100),
        isDirect: false,
        isReject: false,
        isOther: true
      })
    }
    for (const row of tail) {
      const value = pickValue(row)
      legend.push({
        key: row.key,
        sliceKey: OTHER_SLICE_KEY,
        label: row.label,
        subLabel: row.subLabel,
        target: row.target,
        color: OTHER_SLICE_COLOR,
        value,
        totalBytes: row.totalBytes,
        uploadBytes: row.uploadBytes,
        downloadBytes: row.downloadBytes,
        connectionCount: row.connectionCount,
        sharePercent: round1((value / totalValue) * 100),
        isDirect: row.target === 'DIRECT',
        isReject: row.target === 'REJECT',
        tooltip: row.tooltip
      })
    }
  }

  const gap = sliceDrafts.length > 1 ? SLICE_GAP_PX : 0
  const rawLengths = sliceDrafts.map((s) => (s.value / totalValue) * circumference)
  const visibleLengths = rawLengths.map((len) =>
    len > 0 ? Math.max(len <= 3 ? len : Math.min(len, 3), len - gap) : 0
  )
  // 若总弧长因微小保底略超周长，按比例温和归一化避免尾端重叠
  const totalWithGaps = visibleLengths.reduce((acc, l) => acc + l + gap, 0)
  const scale = totalWithGaps > circumference && totalWithGaps > 0
    ? (circumference - gap * sliceDrafts.length) / Math.max(1, visibleLengths.reduce((acc, l) => acc + l, 0))
    : 1

  let cursor = 0
  const slices: TrafficDonutSlice[] = sliceDrafts.map((s, idx) => {
    const dashLength = Math.max(0, Math.round(visibleLengths[idx] * scale * 100) / 100)
    const dashOffset = -Math.round(cursor * 100) / 100
    cursor += rawLengths[idx]
    return {
      ...s,
      dashLength,
      dashOffset
    }
  })

  return {
    dimension,
    metricMode,
    totalValue,
    totalBytes: snapshot.totalBytes,
    totalUploadBytes: snapshot.totalUploadBytes,
    totalDownloadBytes: snapshot.totalDownloadBytes,
    totalConnections: snapshot.totalConnections,
    radius,
    circumference,
    slices,
    legend
  }
}

/** 过滤实时下载速率达到阈值（默认 2 MB/s）的应用并按速率降序排列。 */
export function filterHighSpeedDownloads(
  apps: readonly FlClashActiveDownloadApp[],
  thresholdBps = HIGH_SPEED_DOWNLOAD_THRESHOLD_BPS
): FlClashActiveDownloadApp[] {
  if (!Array.isArray(apps) || apps.length === 0) return []
  return [...apps]
    .filter((a) => Number.isFinite(a.downloadBytesPerSec) && a.downloadBytesPerSec >= thresholdBps)
    .sort((a, b) => {
      const dd = b.downloadBytesPerSec - a.downloadBytesPerSec
      if (dd !== 0) return dd
      return a.displayName.localeCompare(b.displayName)
    })
}

export interface CollapsedDownloadChipView {
  appName: string
  speedText: string
  tooltip: string
  topApp: FlClashActiveDownloadApp
}

/** 生成收起态灵动岛固定宽高速下载微芯片的紧凑文案与原生悬停提示。 */
export function formatCollapsedDownloadChip(
  apps: readonly FlClashActiveDownloadApp[]
): CollapsedDownloadChipView | null {
  if (!Array.isArray(apps) || apps.length === 0) return null
  const sorted = [...apps].sort((a, b) => b.downloadBytesPerSec - a.downloadBytesPerSec)
  const topApp = sorted[0]
  if (!topApp || !Number.isFinite(topApp.downloadBytesPerSec) || topApp.downloadBytesPerSec <= 0) {
    return null
  }
  const appName = topApp.displayName || formatFriendlyAppName(topApp.processName)
  const speedText = formatDownloadSpeed(topApp.downloadBytesPerSec, true)
  const extraCount = sorted.length > 1 ? ` · 另有 ${sorted.length - 1} 个下载中` : ''
  const tooltip = `${topApp.processName} · 下载 ${formatDownloadSpeed(topApp.downloadBytesPerSec, false)} · 出口 ${formatTargetLabel(topApp.exitTarget)}${extraCount}（点击查看流量统计）`
  return { appName, speedText, tooltip, topApp }
}
