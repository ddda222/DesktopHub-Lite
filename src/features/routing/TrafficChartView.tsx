/**
 * 分流流量统计双栏交互式图表视图（无框纯字维度切换 + 高速下载条 + 原生 SVG 环形图 + 发丝线图例排行）。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useDirectionalStagger, useDirectionalTabDir } from '@/components/DirectionalPane'
import { RbCounter } from '@/components/rb'
import { splitBytesForRolling, splitSpeedMetric } from '@/components/rb/rollingFormat'
import SlidingTabs from '@/components/SlidingTabs'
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
  peakDownloadBps?: number
  motionReduced: boolean
}

const DIM_TABS: ReadonlyArray<readonly [TrafficChartDimension, string]> = [
  ['outlets', '按出口'],
  ['domains', '按域名'],
  ['apps', '按应用']
]

const TRAFFIC_DIM_ORDER = ['outlets', 'domains', 'apps'] as const

export function TrafficChartView({
  traffic,
  trafficDim,
  onChangeDim,
  activeDownloads,
  currentDownloadBps,
  peakDownloadBps = 0,
  motionReduced
}: TrafficChartViewProps) {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const chartStageRef = useRef<HTMLDivElement | null>(null)
  const dimDir = useDirectionalTabDir(trafficDim, TRAFFIC_DIM_ORDER)

  useDirectionalStagger(chartStageRef, {
    activeKey: trafficDim,
    dir: dimDir,
    reducedMotion: motionReduced
  })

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
        : '点击「统计」采集流量'
      : trafficDim === 'domains'
        ? '暂无域名流量数据'
        : '暂无应用流量数据'

  return (
    <div className="routing-view traffic-chart-view flex flex-1 min-h-0 flex-col gap-2 overflow-hidden">
      {visibleDownloads.length > 0 && (
        <div
          className="traffic-dl-strip flex h-7 flex-none items-center gap-2 overflow-hidden border-b border-line px-1"
        >
          <div className="flex flex-none items-center gap-1.5 whitespace-nowrap">
            <span
              className={`traffic-dl-pulse h-1.5 w-1.5 flex-none rounded-full bg-success${motionReduced ? ' is-reduced' : ''}`}
              aria-hidden="true"
            />
            <span className="text-meta font-medium text-ink">高速下载</span>
          </div>
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
            {visibleDownloads.map((app) => {
              const isDirect = app.exitTarget === 'DIRECT'
              const exitLabel = formatTargetLabel(app.exitTarget)
              const tip = `${app.processName} · 下载 ${formatDownloadSpeed(app.downloadBytesPerSec)} · 上传 ${formatDownloadSpeed(app.uploadBytesPerSec)} · 出口 ${exitLabel}`
              return (
                <div
                  key={`${app.processName}|${app.exitTarget}`}
                  className="inline-flex h-5 min-w-0 max-w-[196px] flex-none items-center gap-1 rounded-inner bg-[var(--glass-chip-bg)] px-1.5 text-meta"
                  title={tip}
                >
                  <span className="max-w-[64px] truncate font-medium text-ink">
                    {app.displayName}
                  </span>
                  <span className="min-w-[58px] flex-none text-right font-mono font-medium text-success tabular-nums">
                    {(() => {
                      const spd = splitSpeedMetric(app.downloadBytesPerSec, false)
                      return (
                        <RbCounter
                          prefix="↓"
                          value={spd.value}
                          decimals={spd.decimals}
                          suffix={spd.suffix}
                          formatSignature={spd.formatSignature}
                          compact
                          throttleMs={220}
                        />
                      )
                    })()}
                  </span>
                  <span
                    className={`max-w-[48px] flex-none truncate rounded-badge px-1 text-meta font-medium leading-[14px] ${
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

      {/* 无框三维纯字切换栏 */}
      <div data-fx-fixed="true" className="flex h-7 flex-none items-center justify-between gap-2 border-b border-line px-0.5">
        <SlidingTabs compact activeKey={trafficDim} ariaLabel="流量统计维度">
          {DIM_TABS.map(([dim, label]) => {
            const selected = trafficDim === dim
            return (
              <button
                key={dim}
                type="button"
                role="tab"
                aria-selected={selected}
                className={`traffic-dim-btn dhl-tab-text h-7 !text-ctrl${
                  selected ? ' is-active is-on' : ''
                }`}
                onClick={() => onChangeDim(dim)}
              >
                {label}
              </button>
            )
          })}
        </SlidingTabs>

        <div className="flex flex-none items-center gap-1.5 font-mono text-meta text-ink-2 tabular-nums">
          <span
            className="h-1.5 w-1.5 flex-none rounded-full"
            style={{ background: traffic.recording ? 'var(--success)' : 'var(--text-3)' }}
            aria-hidden="true"
          />
          <span>{traffic.recording ? '采样中' : '已暂停'}</span>
          {peakDownloadBps > 0 ? (
            <span
              className="flex-none text-ink-3 tabular-nums"
              title={`会话峰值下行 ${formatDownloadSpeed(peakDownloadBps)}`}
            >
              {(() => {
                const peak = splitSpeedMetric(peakDownloadBps, false)
                return (
                  <RbCounter
                    prefix="峰值 "
                    value={peak.value}
                    decimals={peak.decimals}
                    suffix={peak.suffix}
                    formatSignature={peak.formatSignature}
                    compact
                    throttleMs={260}
                  />
                )
              })()}
            </span>
          ) : null}
          <span
            className={`min-w-[74px] text-right font-semibold text-success tabular-nums transition-opacity duration-150 ${
              currentDownloadBps > 0 ? 'opacity-100' : 'opacity-0'
            }`}
            aria-hidden={currentDownloadBps <= 0}
          >
            {(() => {
              const live = splitSpeedMetric(currentDownloadBps > 0 ? currentDownloadBps : 0, true)
              return (
                <RbCounter
                  prefix="↓"
                  value={live.value}
                  decimals={live.decimals}
                  suffix={live.suffix}
                  formatSignature={live.formatSignature}
                  compact
                  throttleMs={220}
                />
              )
            })()}
          </span>
        </div>
      </div>

      {/* 主体双栏交互式统计图表 */}
      <div ref={chartStageRef} className="flex flex-1 min-h-0 flex-col overflow-hidden">
      {model.slices.length === 0 ? (
        <div data-fx-row="item" className="flex flex-1 min-h-0 flex-col items-center justify-center gap-2 py-4">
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
          className="flex flex-1 min-h-0 items-stretch gap-3 overflow-hidden pt-1"
          onMouseLeave={() => setHoveredKey(null)}
        >
          {/* 左栏：纯原生 SVG 环形占比图 */}
          <div data-fx-row="item" className="relative flex w-[136px] flex-none items-center justify-center">
            <svg
              viewBox="0 0 132 132"
              className="traffic-donut-svg h-[128px] w-[128px] max-h-full max-w-full"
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
                  <span className="max-w-[82px] truncate text-meta font-medium leading-tight text-ink-2">
                    {hoveredLegend ? hoveredLegend.label : hoveredSlice!.label}
                  </span>
                  <span
                    className={`mt-0.5 font-mono text-body font-semibold leading-tight tabular-nums ${
                      (hoveredLegend?.isDirect && trafficDim === 'outlets') || hoveredSlice?.isDirect
                        ? 'text-success'
                        : 'text-ink'
                    }`}
                  >
                    <RbCounter
                      value={hoveredLegend ? hoveredLegend.sharePercent : hoveredSlice!.sharePercent}
                      decimals={1}
                      suffix="%"
                      compact
                      throttleMs={180}
                    />
                  </span>
                  <span className="mt-0.5 font-mono text-meta leading-tight text-ink-3 tabular-nums">
                    {model.metricMode === 'bytes' ? (
                      (() => {
                        const targetBytes = hoveredLegend
                          ? hoveredLegend.totalBytes
                          : hoveredSlice
                            ? hoveredSlice.totalBytes
                            : model.totalBytes
                        const part = splitBytesForRolling(targetBytes)
                        return (
                          <RbCounter
                            value={part.value}
                            decimals={part.decimals}
                            suffix={part.suffix}
                            formatSignature={part.formatSignature}
                            compact
                            throttleMs={220}
                          />
                        )
                      })()
                    ) : (
                      centerPrimaryText
                    )}
                  </span>
                </>
              ) : (
                <>
                  <span className="font-mono text-body font-semibold leading-tight text-ink tabular-nums">
                    {model.metricMode === 'bytes' ? (
                      (() => {
                        const totalPart = splitBytesForRolling(model.totalBytes)
                        return (
                          <RbCounter
                            value={totalPart.value}
                            decimals={totalPart.decimals}
                            suffix={totalPart.suffix}
                            formatSignature={totalPart.formatSignature}
                            compact
                            throttleMs={220}
                          />
                        )
                      })()
                    ) : (
                      <RbCounter value={model.totalConnections} decimals={0} compact throttleMs={220} />
                    )}
                  </span>
                  <span className="mt-0.5 max-w-[88px] truncate font-mono text-meta leading-tight text-ink-3 tabular-nums" title={`↑${formatCompactTrafficBytes(model.totalUploadBytes)} · ↓${formatCompactTrafficBytes(model.totalDownloadBytes)}`}>
                    {(() => {
                      const downPart = splitBytesForRolling(model.totalDownloadBytes, true)
                      return (
                        <RbCounter
                          prefix="↓"
                          value={downPart.value}
                          decimals={downPart.decimals}
                          suffix={downPart.suffix}
                          formatSignature={downPart.formatSignature}
                          compact
                          throttleMs={220}
                        />
                      )
                    })()}
                  </span>
                  <span className="mt-0.5 font-mono text-meta leading-tight text-ink-2 tabular-nums">
                    <RbCounter value={model.totalConnections} decimals={0} suffix=" 连接" compact throttleMs={220} />
                  </span>
                </>
              )}
            </div>
          </div>

          {/* 右栏：无框发丝线交互图例排行 */}
          <div className="flex min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto scroll-y [scrollbar-gutter:stable] pr-0.5">
            {model.legend.map((item) => {
              const isActive =
                hoveredKey === item.key ||
                (activeSliceKey !== null && hoveredLegend === null && item.sliceKey === activeSliceKey)
              const isDimmed = activeSliceKey !== null && !isActive
              return (
                <div
                  key={item.key}
                  data-fx-row="item"
                  className={`traffic-legend-row dhl-row-flat relative flex h-[34px] flex-none items-center justify-between gap-2 overflow-hidden px-2${
                    isActive ? ' bg-[var(--hover)]' : ''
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
                    <span
                      className={`min-w-0 truncate text-ctrl font-medium ${
                        trafficDim === 'outlets' && item.isDirect
                          ? 'text-success font-semibold'
                          : trafficDim === 'outlets' && item.isReject
                            ? 'text-danger font-semibold'
                            : 'text-ink'
                      }`}
                    >
                      {item.label}
                    </span>
                    {item.subLabel && (
                      <span
                        className={`max-w-[54px] flex-none truncate text-meta font-medium ${
                          item.isDirect
                            ? 'text-success'
                            : item.isReject
                              ? 'text-danger'
                              : 'text-ink-3'
                        }`}
                      >
                        {item.subLabel}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-none items-center gap-1.5 font-mono text-meta tabular-nums">
                    <span className="w-[42px] text-right text-ink-3">
                      <RbCounter value={item.sharePercent} decimals={1} suffix="%" compact throttleMs={220} />
                    </span>
                    <span className="min-w-[52px] text-right font-semibold text-ink">
                      {(() => {
                        const rowBytes = splitBytesForRolling(item.totalBytes)
                        return (
                          <RbCounter
                            value={rowBytes.value}
                            decimals={rowBytes.decimals}
                            suffix={rowBytes.suffix}
                            formatSignature={rowBytes.formatSignature}
                            compact
                            throttleMs={220}
                          />
                        )
                      })()}
                    </span>
                  </div>

                  {/* 行底极细微比例线 */}
                  <span
                    className="pointer-events-none absolute inset-x-0 bottom-0 h-[1.5px] opacity-35"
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
    </div>
  )
}

export default TrafficChartView
