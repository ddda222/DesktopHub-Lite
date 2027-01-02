/**
 * 出口级联面板右侧「全订阅实测带宽榜」子视图。
 *
 * 布局与性能约束：
 * - 独立持有榜单滚动区，避免破坏 OutletCascadePicker 的布局断言；
 * - 严格绑定主题 CSS 变量与 4px 网格，零硬编码色值、零长篇文案、零外部 Toast；
 * - 仅动画合成层 transform / opacity（progress bar 与单行微弱速度条），动态读数统一 tabular-nums。
 */
import { useMemo, useRef } from 'react'
import Icon from '@/components/Icon'
import { OverflowTooltip } from '@/components/OverflowTooltip'
import { OverlayScrollbarRail } from '@/components/OverlayScrollbar'
import { UiButton } from '@/components/UiButton'
import { smartTruncateNodeName } from '@/lib/smartTruncate'
import {
  SPEEDTEST_REGION_OPTIONS,
  computeProgressRatio,
  computeSpeedBarRatio,
  formatRelativeCacheAge,
  formatSpeedtestBandwidth,
  isSpeedtestRunningPhase,
  speedTierToneClass
} from './crossSubSpeedtest'
import { formatProtocolTag, isSameOutlet } from './routingHealth'
import type {
  CrossSubSpeedtestProgress,
  FlClashProfileCatalogItem,
  RouteOutletSpec,
  SpeedtestNodeResult,
  SpeedtestRegionFilter
} from './types'

export interface CrossSubSpeedtestPaneProps {
  profiles: readonly FlClashProfileCatalogItem[]
  current: RouteOutletSpec | null | undefined
  progress: CrossSubSpeedtestProgress | null
  visibleResults: readonly SpeedtestNodeResult[]
  regionFilter: SpeedtestRegionFilter
  excludeHighMultiplier: boolean
  excludedProfileIds: readonly string[]
  notice: string | null
  motionReduced?: boolean
  onChangeRegion: (region: SpeedtestRegionFilter) => void
  onToggleExcludeHighMultiplier: () => void
  onToggleProfile: (profileId: string) => void
  onRun: (forceRefresh: boolean) => void
  onStop: () => void
  onPickNode: (item: SpeedtestNodeResult, rank: number) => void
}

export function CrossSubSpeedtestPane({
  profiles,
  current,
  progress,
  visibleResults,
  regionFilter,
  excludeHighMultiplier,
  excludedProfileIds,
  notice,
  motionReduced = false,
  onChangeRegion,
  onToggleExcludeHighMultiplier,
  onToggleProfile,
  onRun,
  onStop,
  onPickNode
}: CrossSubSpeedtestPaneProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const running = isSpeedtestRunningPhase(progress?.phase)
  const excludedSet = useMemo(() => new Set(excludedProfileIds), [excludedProfileIds])
  const nodeNames = useMemo(() => visibleResults.map((r) => r.nodeName), [visibleResults])

  const maxSpeed = useMemo(() => {
    let max = 0
    for (const r of visibleResults) {
      if (r.status === 'ok' && r.speedBytesPerSec > max) max = r.speedBytesPerSec
    }
    return max
  }, [visibleResults])

  const progressRatio = computeProgressRatio(progress)

  const statusText = useMemo(() => {
    if (notice) return notice
    if (!progress) return '点重测开始实测'
    if (progress.phase === 'preparing') return '准备通道…'
    if (progress.phase === 'latency_screening') return '初筛全订阅…'
    if (progress.phase === 'bandwidth_testing') {
      const done = Math.min(progress.totalCandidates, progress.completedCandidates + 1)
      return `实测 ${done}/${Math.max(1, progress.totalCandidates)}`
    }
    if (progress.phase === 'cancelled') return '已停止'
    if (progress.phase === 'error') return progress.message || '测速失败'
    if (progress.fromCache) {
      const age = formatRelativeCacheAge(progress.updatedAtMs)
      return age ? `上次实测 · ${age}` : '上次实测'
    }
    return progress.message || '实测完成'
  }, [notice, progress])

  const countBadge = useMemo(() => {
    if (!progress) return ''
    if (progress.phase === 'bandwidth_testing' && progress.totalCandidates > 0) {
      return `${progress.completedCandidates}/${progress.totalCandidates}`
    }
    if (progress.phase === 'latency_screening' && progress.totalScannedNodes > 0) {
      return `${progress.totalScannedNodes}`
    }
    if (visibleResults.length > 0) {
      const okCnt = visibleResults.filter((r) => r.status === 'ok').length
      return `${okCnt}/${visibleResults.length}`
    }
    return ''
  }, [progress, visibleResults])

  const statusToneCls =
    notice && notice.includes('至少保留')
      ? 'text-warning'
      : progress?.phase === 'error'
        ? 'text-danger'
        : notice && notice.includes('已切至')
          ? 'text-success'
          : 'text-ink-2'

  return (
    <div className="flex flex-1 min-h-0 flex-col gap-1.5 overflow-hidden">
      {/* 顶行：地区快筛胶囊 + 去高倍 + 重测/停止 */}
      <div className="flex flex-none flex-wrap items-center justify-between gap-1 min-w-0">
        <div className="flex min-w-0 items-center gap-0.5" role="group" aria-label="地区快筛">
          {SPEEDTEST_REGION_OPTIONS.map((opt) => {
            const active = regionFilter === opt.value
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                className={`inline-flex h-6 min-w-[24px] flex-none items-center justify-center rounded-full border px-1.5 text-meta font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? 'lg-chip-active font-semibold'
                    : 'lg-glass-chip text-ink-2 hover:text-ink'
                }`}
                onClick={() => onChangeRegion(opt.value)}
              >
                {opt.label}
              </button>
            )
          })}
        </div>

        <div className="flex flex-none items-center gap-1">
          <button
            type="button"
            aria-pressed={excludeHighMultiplier}
            className={`inline-flex h-6 flex-none items-center justify-center rounded-full border px-1.5 text-meta font-medium whitespace-nowrap transition-colors cursor-pointer ${
              excludeHighMultiplier
                ? 'lg-chip-active font-semibold'
                : 'lg-glass-chip text-ink-2 hover:text-ink'
            }`}
            onClick={onToggleExcludeHighMultiplier}
          >
            去高倍
          </button>
          {running ? (
            <UiButton
              variant="danger"
              size="sm"
              className="px-2"
              aria-label="停止跨订阅测速"
              onClick={onStop}
            >
              停止
            </UiButton>
          ) : (
            <UiButton
              variant="secondary"
              size="sm"
              className="px-2"
              leadingIcon={<Icon name="refresh" size={11} />}
              aria-label="重新测速"
              onClick={() => onRun(true)}
            >
              重测
            </UiButton>
          )}
        </div>
      </div>

      {/* 订阅范围勾选行：默认全选，点一下即可排除不想参与测速的订阅 */}
      {profiles.length > 0 ? (
        <div
          className="flex flex-none flex-wrap items-center gap-1 min-w-0"
          role="group"
          aria-label="参与测速的订阅"
        >
          {profiles.map((prof) => {
            const included = !excludedSet.has(prof.profileId)
            const label = prof.label || prof.prefix
            return (
              <button
                key={prof.profileId}
                type="button"
                aria-pressed={included}
                aria-label={`${included ? '排除' : '包含'}订阅 ${label}`}
                className={`routing-st-sub-pill inline-flex h-6 max-w-[140px] flex-none items-center gap-1 rounded-full border px-2.5 text-meta whitespace-nowrap transition-[background-color,border-color,color,opacity] duration-[140ms] cursor-pointer ${
                  included
                    ? 'is-included font-medium'
                    : 'routing-st-pill-excluded text-ink-3 hover:text-ink-2'
                }`}
                onClick={() => onToggleProfile(prof.profileId)}
              >
                {included ? <Icon name="check" size={11} className="flex-none text-success" /> : null}
                <span className="min-w-0 truncate">{label}</span>
              </button>
            )
          })}
        </div>
      ) : null}

      {/* 定高状态行 + 2px 纯合成层进度条（空闲时透明度归零占位防 CLS 抖动） */}
      <div className="flex flex-none flex-col gap-0.5 min-w-0">
        <div className="flex h-5 items-center justify-between gap-2 text-meta min-w-0">
          <span
            role="status"
            aria-live="polite"
            className={`min-w-0 flex-1 truncate font-medium ${statusToneCls}`}
          >
            {statusText}
          </span>
          {countBadge ? (
            <span className="flex-none font-mono tabular-nums text-ink-3">{countBadge}</span>
          ) : null}
        </div>
        <div
          className={`h-[2px] w-full flex-none overflow-hidden rounded-full bg-[var(--line)]/60 ${
            motionReduced ? '' : 'transition-opacity duration-[180ms]'
          }`}
          style={{ opacity: running ? 1 : 0 }}
          aria-hidden="true"
        >
          <div
            className={`routing-st-progress-fill h-full w-full origin-left rounded-full ${
              motionReduced ? 'is-reduced' : ''
            }`}
            style={{ transform: `scaleX(${progressRatio.toFixed(3)})` }}
          />
        </div>
      </div>

      {/* 唯一滚动榜单区 */}
      <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden">
        <div
          ref={scrollRef}
          className="flex flex-1 min-h-0 flex-col gap-1 overflow-x-hidden overflow-y-auto scroll-y [scrollbar-gutter:stable] dhl-overlay-scroll-hide pr-2.5"
        >
          {running && visibleResults.length === 0 ? (
            <div className="flex flex-col gap-1" aria-label="测速准备中">
              {[0, 1, 2, 3, 4].map((idx) => (
                <div
                  key={idx}
                  className="h-[46px] flex-none rounded-inner border border-line/40 bg-[var(--glass-chip-bg)] opacity-60"
                />
              ))}
            </div>
          ) : visibleResults.length > 0 ? (
            visibleResults.map((item, idx) => {
              const rank = idx + 1
              const spec: RouteOutletSpec = {
                kind: 'profile_node',
                profileId: item.profileId,
                profileLabel: item.profileName,
                nodeName: item.nodeName
              }
              const isSelected = isSameOutlet(current, spec)
              const protoTag = formatProtocolTag(item.protocol)
              const displayName = smartTruncateNodeName(item.nodeName, nodeNames, 34)
              const isOk = item.status === 'ok' && item.speedBytesPerSec > 0
              const barRatio = isOk ? computeSpeedBarRatio(item.speedBytesPerSec, maxSpeed) : 0
              const isTop = rank === 1 && isOk
              const speedLabel =
                item.status === 'ok'
                  ? formatSpeedtestBandwidth(item.speedBytesPerSec)
                  : item.status === 'testing'
                    ? '测速中…'
                    : item.status === 'pending'
                      ? '等待'
                      : item.status === 'timeout'
                        ? '超时'
                        : '失败'
              const speedTone = isOk
                ? speedTierToneClass(item.speedBytesPerSec)
                : item.status === 'testing'
                  ? 'text-accent'
                  : item.status === 'timeout'
                    ? 'text-warning'
                    : item.status === 'error'
                      ? 'text-danger'
                      : 'text-ink-3'

              return (
                <button
                  key={item.kernelName}
                  type="button"
                  className={`relative flex min-h-[46px] w-full flex-none items-center justify-between gap-2 overflow-hidden rounded-inner border px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                    isSelected
                      ? 'lg-glass-selected text-ink'
                      : 'border-transparent bg-transparent text-ink-2 hover:bg-[var(--hover)] hover:text-ink'
                  }`}
                  onClick={() => onPickNode(item, rank)}
                >
                  {isOk ? (
                    <span
                      aria-hidden="true"
                      className={`routing-st-speed-bar pointer-events-none absolute inset-0 origin-left ${
                        isTop ? 'is-top' : ''
                      } ${motionReduced ? 'is-reduced' : ''}`}
                      style={{ transform: `scaleX(${barRatio.toFixed(3)})` }}
                    />
                  ) : null}

                  <div className="relative z-[1] flex min-w-0 flex-1 items-center gap-1.5">
                    <span
                      className={`w-5 flex-none text-center font-mono text-meta font-semibold tabular-nums ${
                        isTop ? 'text-success' : 'text-ink-3'
                      }`}
                    >
                      #{rank}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <OverflowTooltip
                        text={item.nodeName}
                        displayText={displayName}
                        group="routing-speedtest-nodes"
                        className={`min-w-0 truncate text-ctrl ${isSelected ? 'font-semibold text-ink' : ''}`}
                      />
                      <div className="flex min-w-0 items-center gap-1 text-[10px] leading-none text-ink-3">
                        <span className="max-w-[100px] truncate rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px text-ink-2">
                          {item.profileName}
                        </span>
                        {protoTag ? (
                          <span className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px text-ink-2">
                            {protoTag}
                          </span>
                        ) : null}
                        {typeof item.multiplier === 'number' && item.multiplier > 1.01 ? (
                          <span className="flex-none rounded-badge bg-warning-weak px-1 py-px text-warning font-mono tabular-nums">
                            {item.multiplier}x
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  <div className="relative z-[1] flex flex-none flex-col items-end gap-0.5 font-mono tabular-nums whitespace-nowrap">
                    <div className="flex items-center gap-1">
                      <span className={`text-ctrl font-semibold ${speedTone}`}>{speedLabel}</span>
                      {isSelected ? <Icon name="check" size={11} className="text-accent" /> : null}
                    </div>
                    {item.latencyMs && item.latencyMs > 0 ? (
                      <span
                        className={`text-meta leading-none ${
                          item.latencyMs < 200
                            ? 'text-success'
                            : item.latencyMs < 500
                              ? 'text-warning'
                              : 'text-danger'
                        }`}
                      >
                        {item.latencyMs}ms
                      </span>
                    ) : (
                      <span className="text-meta leading-none text-ink-3">--</span>
                    )}
                  </div>
                </button>
              )
            })
          ) : progress?.phase === 'error' ? (
            <div className="flex flex-col items-center justify-center gap-2 py-6 text-center">
              <p className="m-0 text-xs text-danger">{progress.message || '测速失败'}</p>
              <UiButton variant="secondary" size="sm" onClick={() => onRun(true)}>
                重测
              </UiButton>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center gap-2 py-6 text-center">
              <p className="m-0 text-xs text-ink-3">
                {progress ? '当前筛选下无可用节点' : '跨全部已选订阅实测下载带宽'}
              </p>
              <UiButton
                variant="primary"
                size="sm"
                leadingIcon={<Icon name="zap" size={11} />}
                onClick={() => onRun(true)}
              >
                立即测速
              </UiButton>
            </div>
          )}
        </div>
        <OverlayScrollbarRail scrollRef={scrollRef} compact />
      </div>
    </div>
  )
}
