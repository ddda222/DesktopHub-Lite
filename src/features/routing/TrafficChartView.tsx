/**
 * 分流流量统计双栏交互式图表视图：
 * - 条件浮现「高速下载中」实时应用条（>= 2 MB/s，无高速下载时自动收起零占位）；
 * - 总览行含实时下行速率角标与带 GlassLens 滑移的三维切换槽；
 * - 左侧纯原生 SVG 环形占比图，右侧紧凑交互图例排行（悬停双向联动高亮）。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { GlassLens } from '@/components/liquid-glass'
import {
  buildTrafficDonutModel,
  type TrafficChartDimension
} from './trafficChart'
import {
  formatCompactTrafficBytes,
  formatDownloadSpeed,
  formatTargetLabel,
  formatTrafficBytes,
  type FlClashActiveDownloadApp,
  type FlClashTrafficSnapshot
} from './types'

export interface TrafficChartViewProps {
  traffic: FlClashTrafficSnapshot
  trafficDim: TrafficChartDimension
  onChangeDim: (dim: TrafficChartDimension) => void
  activeDownloads: FlClashActiveDownloadApp[]
  currentDownloadBps: number
  motionReduced: boolean
}

const DIM_TABS: ReadonlyArray<readonly [TrafficChartDimension, string]> = [
  ['outlets', '按出口'],
  ['domains', '按域名'],
  ['apps', '按应用']
]

export function TrafficChartView({
  traffic,
  trafficDim,
  onChangeDim,
  activeDownloads,
  currentDownloadBps,
  motionReduced
}: TrafficChartViewProps) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const dimSegRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    setHoveredKey(null)
  }, [trafficDim])

  const model = useMemo(
    () => buildTrafficDonutModel(traffic, trafficDim, { radius: 53, maxSlices: 5 }),
    [traffic, trafficDim]
  )

  const hoveredLegend = useMemo(
    () => (hoveredKey ? model.legend.find((item) => item.key === hoveredKey) ?? null : null),
    [hoveredKey, model.legend]
  )

  const activeSliceKey = useMemo(() => {
    if (!hoveredKey) return null
    if (hoveredLegend) return hoveredLegend.sliceKey
    return model.slices.some((s) => s.key === hoveredKey) ? hoveredKey : null
  }, [hoveredKey, hoveredLegend, model.slices])

  const hoveredSlice = useMemo(
    () => (activeSliceKey ? model.slices.find((s) => s.key === activeSliceKey) ?? null : null),
    [activeSliceKey, model.slices]
  )

  const centerPrimaryText = hoveredLegend
    ? formatTrafficBytes(hoveredLegend.totalBytes)
    : hoveredSlice
      ? formatTrafficBytes(hoveredSlice.totalBytes)
      : formatTrafficBytes(model.totalBytes)

  const visibleDownloads = useMemo(() => activeDownloads.slice(0, 3), [activeDownloads])

  const emptyText =
    trafficDim === 'outlets'
      ? traffic.recording
        ? '正在采样连接流量'
        : '点击「开始统计」采集流量'
      : trafficDim === 'domains'
        ? '暂无域名流量数据'
        : '暂无应用流量数据'

  return (
    <div className="routing-view traffic-chart-view flex flex-1 min-h-0 flex-col gap-1.5 overflow-hidden">
      {visibleDownloads.length > 0 && (
        <div
          className="traffic-dl-strip lg-glass-card flex h-7 flex-none items-center gap-2 overflow-hidden rounded-card px-3"
          style={{
            borderColor: 'color-mix(in srgb, var(--success) 28%, var(--glass-surface-border))'
          }}
        >
          <div className="flex flex-none items-center gap-1.5 whitespace-nowrap">
            <span
              className={`traffic-dl-pulse h-1.5 w-1.5 flex-none rounded-full bg-success${motionReduced ? ' is-reduced' : ''}`}
              aria-hidden="true"
            />
            <span className="text-[10.5px] font-semibold text-ink">高速下载</span>
          </div>
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
            {visibleDownloads.map((app) => {
              const isDirect = app.exitTarget === 'DIRECT'
              const exitLabel = formatTargetLabel(app.exitTarget)
              const tip = `${app.processName} · 下载 ${formatDownloadSpeed(app.downloadBytesPerSec)} · 上传 ${formatDownloadSpeed(app.uploadBytesPerSec)} · 出口 ${exitLabel}`
              return (
                <div
                  key={`${app.processName}|${app.exitTarget}`}
                  className="inline-flex h-5 min-w-0 max-w-[168px] flex-none items-center gap-1 rounded-inner border border-[var(--glass-chip-border)] bg-[var(--glass-chip-bg)] px-1.5 text-[10.5px]"
                  title={tip}
                >
                  <span className="max-w-[64px] truncate font-medium text-ink">
                    {app.displayName}
                  </span>
                  <span className="flex-none font-mono font-semibold text-success tabular-nums">
                    ↓{formatDownloadSpeed(app.downloadBytesPerSec, true)}
                  </span>
                  <span
                    className={`max-w-[48px] flex-none truncate rounded-badge px-1 text-[9px] font-medium leading-[14px] ${
                      isDirect
                        ? 'bg-success-weak text-success'
                        : 'bg-[var(--glass-selected-bg)] text-ink-2'
                    }`}
                  >
                    {exitLabel}
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* 总览与三维切换栏 */}
      <div className="lg-glass-card flex flex-none items-center justify-between gap-2 rounded-card px-3 py-1.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap leading-tight">
          <span
            className="h-1.5 w-1.5 flex-none rounded-full"
            style={{
              background: traffic.recording ? 'var(--success)' : 'var(--text-3)'
            }}
            aria-hidden="true"
          />
          <span className="font-mono text-[11.5px] font-semibold text-ink tabular-nums">
            {formatTrafficBytes(traffic.totalBytes)}
          </span>
          <span className="text-ink-3" aria-hidden="true">·</span>
          <span className="font-mono text-[10.5px] text-ink-2 tabular-nums">
            {traffic.totalConnections} 连接
          </span>
          {currentDownloadBps > 0 && (
            <span className="ml-0.5 inline-flex h-[18px] flex-none items-center rounded-badge bg-success-weak px-1.5 font-mono text-[10px] font-semibold text-success tabular-nums">
              ↓{formatDownloadSpeed(currentDownloadBps)}
            </span>
          )}
        </div>

        <div
          ref={dimSegRef}
          className="seg dhl-seg dhl-seg-sm has-thumb relative inline-flex flex-none items-center"
          role="tablist"
          aria-label="流量统计维度"
        >
          <GlassLens
            containerRef={dimSegRef}
            activeKey={trafficDim}
            activeSelector=".traffic-dim-btn.is-on"
            radius="var(--r-inner, 6px)"
            disabled={motionReduced}
          />
          {DIM_TABS.map(([dim, label]) => {
            const selected = trafficDim === dim
            return (
              <button
                key={dim}
                type="button"
                role="tab"
                aria-selected={selected}
                className={`traffic-dim-btn seg-item relative z-[1] whitespace-nowrap${
                  selected ? ' is-on is-active' : ''
                }`}
                onClick={() => onChangeDim(dim)}
              >
                {label}
              </button>
            )
          })}
        </div>
      </div>

      {/* 主体双栏交互式统计图表 */}
      {model.slices.length === 0 ? (
        <div className="lg-glass-card flex flex-1 min-h-0 flex-col items-center justify-center gap-2 rounded-card px-3 py-4">
          <svg
            width="64"
            height="64"
            viewBox="0 0 64 64"
            aria-hidden="true"
            className="flex-none opacity-45"
          >
            <circle
              cx="32"
              cy="32"
              r="24"
              fill="none"
              stroke="var(--text-3)"
              strokeWidth="6"
              strokeDasharray="4 4"
            />
          </svg>
          <p className="m-0 text-xs text-ink-2">{emptyText}</p>
        </div>
      ) : (
        <div
          className="lg-glass-card flex flex-1 min-h-0 items-stretch gap-3 overflow-hidden rounded-card px-3 py-2.5"
          onMouseLeave={() => setHoveredKey(null)}
        >
          {/* 左栏：纯原生 SVG 环形占比图 */}
          <div className="relative flex w-[128px] flex-none items-center justify-center">
            <svg
              viewBox="0 0 132 132"
              className="traffic-donut-svg h-[120px] w-[120px] max-h-full max-w-full"
              role="img"
              aria-label="流量占比环形图"
            >
              <g transform="rotate(-90 66 66)">
                <circle
                  cx="66"
                  cy="66"
                  r={model.radius}
                  fill="none"
                  stroke="var(--chart-track, var(--glass-chip-bg))"
                  strokeWidth="10.5"
                />
                {model.slices.map((slice) => {
                  const isActive = activeSliceKey === slice.key
                  const isDimmed = activeSliceKey !== null && !isActive
                  return (
                    <circle
                      key={slice.key}
                      cx="66"
                      cy="66"
                      r={model.radius}
                      fill="none"
                      stroke={slice.color}
                      strokeWidth={isActive ? 13.5 : 10.5}
                      strokeLinecap="butt"
                      strokeDasharray={`${slice.dashLength} ${model.circumference}`}
                      strokeDashoffset={slice.dashOffset}
                      className={`traffic-donut-arc cursor-pointer${motionReduced ? ' is-reduced' : ''}`}
                      style={{ opacity: isDimmed ? 0.34 : 1 }}
                      onMouseEnter={() => setHoveredKey(slice.key)}
                    />
                  )
                })}
              </g>
            </svg>

            {/* 环心摘要（悬停联动切换） */}
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-3.5 text-center">
              {hoveredLegend || hoveredSlice ? (
                <>
                  <span className="max-w-[82px] truncate text-[10px] font-medium leading-tight text-ink-2">
                    {hoveredLegend ? hoveredLegend.label : hoveredSlice!.label}
                  </span>
                  <span
                    className={`mt-0.5 font-mono text-[13px] font-semibold leading-tight tabular-nums ${
                      (hoveredLegend?.isDirect && trafficDim === 'outlets') || hoveredSlice?.isDirect
                        ? 'text-success'
                        : 'text-ink'
                    }`}
                  >
                    {(hoveredLegend ? hoveredLegend.sharePercent : hoveredSlice!.sharePercent).toFixed(1)}%
                  </span>
                  <span className="mt-0.5 font-mono text-[9.5px] leading-tight text-ink-3 tabular-nums">
                    {centerPrimaryText}
                  </span>
                </>
              ) : (
                <>
                  <span className="font-mono text-[12px] font-semibold leading-tight text-ink tabular-nums">
                    {model.metricMode === 'bytes' ? centerPrimaryText : `${model.totalConnections}`}
                  </span>
                  <span className="mt-0.5 inline-flex items-center whitespace-nowrap font-mono text-[8px] leading-tight tracking-[-0.02em] text-ink-3 tabular-nums">
                    <span>↑{formatCompactTrafficBytes(model.totalUploadBytes)}</span>
                    <span className="mx-[1.5px] opacity-65" aria-hidden="true">·</span>
                    <span>↓{formatCompactTrafficBytes(model.totalDownloadBytes)}</span>
                  </span>
                  <span className="mt-0.5 font-mono text-[9px] leading-tight text-ink-2 tabular-nums">
                    {model.totalConnections} 连接
                  </span>
                </>
              )}
            </div>
          </div>

          {/* 右栏：紧凑交互图例排行 */}
          <div className="flex min-w-0 flex-1 flex-col gap-1 overflow-y-auto scroll-y pr-0.5">
            {model.legend.map((item) => {
              const isActive =
                hoveredKey === item.key ||
                (activeSliceKey !== null && hoveredLegend === null && item.sliceKey === activeSliceKey)
              const isDimmed = activeSliceKey !== null && !isActive
              return (
                <div
                  key={item.key}
                  className={`traffic-legend-row relative flex h-[30px] flex-none items-center justify-between gap-2 overflow-hidden rounded-inner px-2 transition-colors ${
                    isActive
                      ? 'bg-[var(--glass-chip-hover-bg)]'
                      : 'bg-[var(--glass-chip-bg)] hover:bg-[var(--glass-chip-hover-bg)]'
                  }`}
                  style={{ opacity: isDimmed ? 0.56 : 1 }}
                  title={item.tooltip}
                  onMouseEnter={() => setHoveredKey(item.key)}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span
                      className="h-1.5 w-1.5 flex-none rounded-full"
                      style={{ background: item.color }}
                      aria-hidden="true"
                    />
                    {trafficDim === 'outlets' && (item.isDirect || item.isReject) ? (
                      <span
                        className={`inline-flex h-[18px] max-w-[104px] flex-none items-center truncate rounded-pill border px-1.5 text-[10.5px] font-semibold ${
                          item.isDirect
                            ? 'border-success/35 bg-success-weak text-success'
                            : 'border-danger/35 bg-danger-weak text-danger'
                        }`}
                      >
                        {item.label}
                      </span>
                    ) : (
                      <span className="min-w-0 truncate text-[11px] font-medium text-ink">
                        {item.label}
                      </span>
                    )}
                    {item.subLabel && (
                      <span
                        className={`max-w-[54px] flex-none truncate rounded-badge px-1 text-[9px] font-medium leading-[14px] ${
                          item.isDirect
                            ? 'bg-success-weak text-success'
                            : item.isReject
                              ? 'bg-danger-weak text-danger'
                              : 'bg-[var(--glass-selected-bg)] text-ink-2'
                        }`}
                      >
                        {item.subLabel}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-none items-center gap-1.5 font-mono text-[10px] tabular-nums">
                    <span className="w-[34px] text-right text-ink-2">
                      {item.sharePercent.toFixed(1)}%
                    </span>
                    <span className="min-w-[50px] text-right font-semibold text-ink">
                      {formatTrafficBytes(item.totalBytes)}
                    </span>
                    <span className="w-[20px] text-right text-ink-3">
                      {item.connectionCount}
                    </span>
                  </div>

                  {/* 行底极细微比例线 */}
                  <span
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-[1.5px] opacity-25"
                    aria-hidden="true"
                  >
                    <span
                      className="block h-full"
                      style={{
                        width: `${Math.max(2, Math.min(100, item.sharePercent))}%`,
                        background: item.color
                      }}
                    />
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

export default TrafficChartView
