/**
 * FlClash 分流面板无框三行顶栏（纯字 4 页签 / 26px 大数字抬头 / 活体控制流）与状态总控浮层。
 *
 * 注意：返回 React Fragment（不额外包一层 div），确保 .routing-sticky-header 与
 * .routing-status-popover 继续作为 .routing-panel 的直接子元素，不破坏 gap 与绝对定位。
 */
import { useRef, useState } from 'react'
import { useDirectionalStagger } from '@/components/DirectionalPane'
import Icon from '@/components/Icon'
import {
  IslandPopover,
  IslandPopoverItem,
  IslandPopoverSeparator
} from '@/components/IslandPopover'
import SlidingTabs from '@/components/SlidingTabs'
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect'
import { RbCounter, RbSpecularButton, RbStatusMark } from '@/components/rb'
import { splitBytesForRolling, splitSpeedMetric } from '@/components/rb/rollingFormat'
import { UiButton } from '@/components/UiButton'
import { useDelayedLoading } from '@/lib/useDelayedLoading'
import {
  formatErrorClock,
  formatOutletShortLabel,
  pickBestHealthyMigrationTarget,
  pickBestHealthyOutlet
} from './routingHealth'
import {
  isProfileIdLike,
  type CascadePickerState,
  type QuickSection,
  type RoutingTopTab,
  type RulesKind
} from './routingPanelTypes'
import {
  formatDownloadSpeed,
  formatTrafficBytes,
  type FlClashProfileCatalogItem,
  type FlClashSnapshot,
  type FlClashTrafficSnapshot,
  type RouteOutletSpec,
  type RoutingHealthSnapshot,
  type RoutingMode,
  type SlotAssignmentInfo
} from './types'

export interface RoutingHeaderAndModalsProps {
  motionReduced: boolean
  snapshot: FlClashSnapshot
  traffic: FlClashTrafficSnapshot
  profiles: FlClashProfileCatalogItem[]
  health: RoutingHealthSnapshot | undefined
  statusPill: ReturnType<typeof import('./routingHealth').summarizeRoutingStatusPill>
  routingMode: RoutingMode
  effectivePrimaryGroup: string
  selectableSubscriptions: FlClashSnapshot['proxyGroups']
  primarySelectOptions: SelectOption[]
  defaultOutletSpec: RouteOutletSpec
  defaultQuotaText: string
  heroOutletLabel: string
  heroOutletDelayMs: number | null
  totalRulesCount: number
  slotAssignments: SlotAssignmentInfo[]
  slotCapacity: number
  healthySlotCount: number
  healthyProfileCount: number
  liveDownloadBps: number
  peakDownloadBps?: number
  topTab: RoutingTopTab
  topTabs: { value: RoutingTopTab; label: string; count: string }[]
  quickSection: QuickSection
  rulesKind: RulesKind
  browserSitesCount: number
  otherAppsCount: number
  ruleQuery: string
  loading: boolean
  refreshing: boolean
  scriptBusy: boolean
  busyKeys: Set<string>
  statusPopoverOpen: boolean
  topTabDir?: 1 | -1
  onSelectTopTab: (tab: RoutingTopTab) => void
  onSelectQuickSection: (section: QuickSection) => void
  onSelectRulesKind: (kind: RulesKind) => void
  onChangeRuleQuery: (query: string) => void
  onToggleStatusPopover: () => void
  onCloseStatusPopover: () => void
  onOpenStatusPopover: () => void
  onCloseScriptDrawer: () => void
  onSwitchRoutingMode: (nextMode: RoutingMode, nextPrimary?: string | null) => void | Promise<void>
  onSetDefaultOutlet: (outlet: RouteOutletSpec) => void | Promise<unknown>
  onOpenOutletPicker: (state: CascadePickerState) => void
  onRefreshAll: () => void | Promise<void>
  onRefreshSnapshot: (silent?: boolean) => void | Promise<void>
  onToggleTrafficRecording: () => void | Promise<void>
  onResetTrafficStats: () => void | Promise<void>
  onExportTrafficReport: (saveToDesktop: boolean, copyToClipboard: boolean) => void | Promise<void>
  onOpenNewDomainForm: () => void
  onOpenNewAppForm: () => void
  onInstallUniversalScript: () => void | Promise<void>
  onCopyUniversalScript: () => void | Promise<void>
  onTestCurrentGroupDelay: () => void | Promise<void>
  onClearRequestErrors: () => void | Promise<void>
  onMigrateOutletRules: (
    params: { fromProfileId?: string; fromNodeName?: string; fromTarget?: string },
    toOutlet: RouteOutletSpec
  ) => void | Promise<unknown>
  onMigrateTargetRules: (fromTarget: string, toTarget: string) => void | Promise<unknown>
  onToggleProfileMuted: (params: {
    profileId?: string | null
    targetName?: string | null
    muted: boolean
  }) => void | Promise<unknown>
  onOpenHubConfigDir: () => void | Promise<void>
  onCopyHubConfigYaml: () => void | Promise<void>
  onReloadAllProviders: () => void | Promise<void>
  onOpenScriptDrawer: () => void | Promise<void>
}

export function RoutingHeaderAndModals(props: RoutingHeaderAndModalsProps) {
  const {
    motionReduced,
    snapshot,
    traffic,
    profiles,
    health,
    statusPill,
    routingMode,
    effectivePrimaryGroup,
    selectableSubscriptions,
    primarySelectOptions,
    defaultOutletSpec,
    defaultQuotaText,
    heroOutletLabel,
    heroOutletDelayMs,
    totalRulesCount,
    slotAssignments,
    slotCapacity,
    healthySlotCount,
    healthyProfileCount,
    liveDownloadBps,
    peakDownloadBps = 0,
    topTab,
    topTabs,
    quickSection,
    rulesKind,
    browserSitesCount,
    otherAppsCount,
    ruleQuery,
    loading,
    refreshing,
    scriptBusy,
    busyKeys,
    statusPopoverOpen,
    topTabDir = 1
  } = props

  const heroRef = useRef<HTMLDivElement | null>(null)
  const moreBtnRef = useRef<HTMLButtonElement | null>(null)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const [expandedErrorsInPopover, setExpandedErrorsInPopover] = useState(true)
  const showRefreshSpin = useDelayedLoading(refreshing)

  useDirectionalStagger(heroRef, {
    activeKey: topTab,
    dir: topTabDir,
    reducedMotion: motionReduced
  })

  const openDefaultPicker = () => {
    props.onOpenOutletPicker({
      title: '选择全局默认出口',
      current: defaultOutletSpec,
      allowDefault: false,
      allowDirect: true,
      allowReject: false,
      onSelect: (chosen) => void props.onSetDefaultOutlet(chosen)
    })
  }

  const defaultShortLabel = formatOutletShortLabel(
    defaultOutletSpec,
    profiles,
    snapshot.defaultResolvedNode ?? effectivePrimaryGroup
  )

  const delayToneClass =
    heroOutletDelayMs === null
      ? 'text-ink-3'
      : heroOutletDelayMs < 200
        ? 'text-success'
        : heroOutletDelayMs < 500
          ? 'text-warning'
          : 'text-danger'

  const healthDotColor = statusPill
    ? statusPill.severity === 'error'
      ? 'bg-danger'
      : 'bg-warning'
    : snapshot.connected
      ? 'bg-success'
      : 'bg-ink-3'

  const heroStatusKind = refreshing
    ? 'running'
    : statusPill
      ? statusPill.severity === 'error'
        ? 'error'
        : 'warning'
      : snapshot.connected
        ? 'success'
        : 'idle'

  return (
    <>
      {/* 无框三行顶栏：Row 1 纯字4页签 + Row 2 大数字抬头 + Row 3 活体控制流 */}
      <div className="routing-sticky-header flex-none flex flex-col gap-1">
        {/* Row 1：28px 纯字页签 + 上下文轻切 + 刷新 + 更多菜单 */}
        <div data-fx-fixed="true" className="routing-tabs-row dhl-page-toolbar justify-between min-w-0">
          <SlidingTabs
            activeKey={topTab}
            ariaLabel="分流视图"
            className="routing-tabs"
            measureKey={topTabs.map((t) => `${t.value}:${t.count}`).join('|')}
          >
            {topTabs.map((tab) => {
              const selected = topTab === tab.value
              return (
                <button
                  key={tab.value}
                  type="button"
                  role="tab"
                  className={`routing-tab dhl-tab-text${selected ? ' is-active is-on' : ''}`}
                  data-tab={tab.value}
                  aria-selected={selected}
                  onClick={() => props.onSelectTopTab(tab.value)}
                >
                  <span>{tab.label}</span>
                  {tab.count ? <span className="dhl-tab-count">{tab.count}</span> : null}
                </button>
              )
            })}
          </SlidingTabs>

          <div className="flex flex-none items-center gap-0.5">
            {topTab === 'quick' ? (
              <SlidingTabs
                compact
                activeKey={quickSection}
                ariaLabel="快捷分类"
                className="mr-1"
                measureKey={`${browserSitesCount}:${otherAppsCount}`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={quickSection === 'sites'}
                  className={`dhl-tab-text px-1${quickSection === 'sites' ? ' is-active is-on' : ''}`}
                  onClick={() => props.onSelectQuickSection('sites')}
                >
                  <span>网站</span>
                  <span className="dhl-tab-count">{browserSitesCount}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={quickSection === 'apps'}
                  className={`dhl-tab-text px-1${quickSection === 'apps' ? ' is-active is-on' : ''}`}
                  onClick={() => props.onSelectQuickSection('apps')}
                >
                  <span>应用</span>
                  <span className="dhl-tab-count">{otherAppsCount}</span>
                </button>
              </SlidingTabs>
            ) : topTab === 'rules' ? (
              <SlidingTabs
                compact
                activeKey={rulesKind}
                ariaLabel="规则分类"
                className="mr-1"
                measureKey={`${snapshot.config.domainRules.length}:${snapshot.config.appRules.length}`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={rulesKind === 'domains'}
                  className={`dhl-tab-text px-1${rulesKind === 'domains' ? ' is-active is-on' : ''}`}
                  onClick={() => props.onSelectRulesKind('domains')}
                >
                  <span>域名</span>
                  <span className="dhl-tab-count">{snapshot.config.domainRules.length}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={rulesKind === 'apps'}
                  className={`dhl-tab-text px-1${rulesKind === 'apps' ? ' is-active is-on' : ''}`}
                  onClick={() => props.onSelectRulesKind('apps')}
                >
                  <span>应用</span>
                  <span className="dhl-tab-count">{snapshot.config.appRules.length}</span>
                </button>
              </SlidingTabs>
            ) : topTab === 'traffic' ? (
              <UiButton
                variant={traffic.recording ? 'secondary' : 'primary'}
                size="sm"
                pill
                className={`mr-1 ${traffic.recording ? '!bg-warning-weak !text-warning' : ''}`}
                leadingIcon={<Icon name={traffic.recording ? 'pause' : 'play'} size={10} />}
                disabled={busyKeys.has('traffic-rec')}
                onClick={() => void props.onToggleTrafficRecording()}
              >
                <span>{traffic.recording ? '暂停' : '统计'}</span>
              </UiButton>
            ) : null}

            <UiButton
              variant="ghost"
              size="md"
              iconOnly
              className="routing-icon-btn"
              disabled={refreshing}
              aria-label="刷新节点池与连接"
              onClick={() => void props.onRefreshAll()}
            >
              <Icon
                name="refresh"
                size={14}
                stroke={1.8}
                className={showRefreshSpin ? (motionReduced ? '' : 'routing-spin') : ''}
              />
            </UiButton>

            <UiButton
              ref={moreBtnRef}
              variant="ghost"
              size="md"
              iconOnly
              active={moreMenuOpen}
              className="routing-icon-btn"
              aria-label="更多操作"
              aria-haspopup="menu"
              aria-expanded={moreMenuOpen}
              onClick={() => setMoreMenuOpen((prev) => !prev)}
            >
              <Icon name="more" size={15} />
            </UiButton>
          </div>
        </div>

        {/* Row 2：26–28px tabular-nums 大数字抬头 */}
        <div ref={heroRef} className="overflow-x-hidden">
        <div data-fx-row="item" className="dhl-hero-head min-h-[34px] py-0.5">
          {topTab === 'quick' ? (
            <>
              {profiles.length > 0 ? (
                <button
                  type="button"
                  className="dhl-hero-trigger max-w-[340px]"
                  disabled={busyKeys.has('mode-switch')}
                  aria-label="点击切换主出口"
                  onClick={openDefaultPicker}
                >
                  <RbStatusMark status={heroStatusKind} size={12} />
                  <span className="dhl-hero-num dhl-hero-num-lg truncate">{heroOutletLabel}</span>
                  <span className={`min-w-[52px] text-right font-mono text-[14px] font-semibold tabular-nums flex-none ${delayToneClass}`}>
                    <RbCounter value={heroOutletDelayMs} suffix="ms" placeholder="--" throttleMs={350} />
                  </span>
                  <Icon name="chevron-down" size={13} className="flex-none text-ink-3" />
                </button>
              ) : selectableSubscriptions.length > 0 ? (
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`h-2 w-2 flex-none rounded-full ${healthDotColor}`} aria-hidden="true" />
                  <ThemedSelect
                    value={effectivePrimaryGroup}
                    options={primarySelectOptions}
                    size="sm"
                    variant="ghost"
                    className="min-w-[112px] max-w-[240px] text-[18px] font-semibold"
                    disabled={busyKeys.has('mode-switch') || primarySelectOptions.length === 0}
                    placeholder="选择主订阅"
                    ariaLabel="选择主订阅"
                    onChange={(val) => {
                      const chosen = String(val || '').trim()
                      if (chosen) void props.onSwitchRoutingMode(routingMode, chosen)
                    }}
                  />
                </div>
              ) : (
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`h-2 w-2 flex-none rounded-full ${healthDotColor}`} aria-hidden="true" />
                  <span className="dhl-hero-num truncate">
                    {snapshot.connected ? 'FlClash 已连' : '未连 FlClash'}
                  </span>
                </div>
              )}

              <span className="dhl-hero-sub font-mono truncate">
                {defaultQuotaText || `${totalRulesCount} 条规则`}
              </span>
            </>
          ) : topTab === 'rules' ? (
            <>
              <div className="flex items-baseline gap-2 min-w-0">
                <span className="dhl-hero-num dhl-hero-num-lg">
                  <RbCounter key="hero-rules" value={totalRulesCount} throttleMs={200} />
                </span>
                <span className="dhl-hero-sub">
                  条规则 · {snapshot.config.domainRules.length} 域名 · {snapshot.config.appRules.length} 应用
                </span>
              </div>
              <RbSpecularButton
                variant="primary"
                size="sm"
                pill
                leadingIcon={<Icon name="plus" size={11} stroke={2.2} />}
                onClick={rulesKind === 'domains' ? props.onOpenNewDomainForm : props.onOpenNewAppForm}
              >
                添加
              </RbSpecularButton>
            </>
          ) : topTab === 'pools' ? (() => {
            const hasSlots = slotAssignments.length > 0
            const slotsOverCapacity = hasSlots && slotAssignments.length > slotCapacity
            const hasFallbackSlot = hasSlots && slotAssignments.some((s) => s.fallbackUsed)
            const numerator = hasSlots ? healthySlotCount : healthyProfileCount
            const denominator = hasSlots ? slotCapacity : profiles.length
            const isWarn = slotsOverCapacity || hasFallbackSlot
            const statusText = !hasSlots
              ? '订阅健康'
              : slotsOverCapacity
                ? '槽位超额'
                : hasFallbackSlot
                  ? '部分回退'
                  : '槽位健康'
            return (
              <>
                <div className="flex items-baseline gap-2 min-w-0">
                  <span className={`dhl-hero-num dhl-hero-num-lg${isWarn ? ' text-warning' : ''}`}>
                    <RbCounter
                      key="hero-pools"
                      value={numerator}
                      suffix={`/${denominator}`}
                      throttleMs={250}
                    />
                  </span>
                  <span className={`dhl-hero-sub${isWarn ? ' text-warning' : ''}`}>
                    {statusText}
                  </span>
                </div>
                <div className="flex flex-none items-center gap-[3px]" aria-label="16 槽位健康状态">
                  {Array.from({ length: Math.min(16, slotCapacity) }).map((_, idx) => {
                    const slot = slotAssignments[idx]
                    const cls = !slot
                      ? 'bg-[var(--glass-chip-bg)]'
                      : slotsOverCapacity || slot.fallbackUsed
                        ? 'bg-warning'
                        : 'bg-success'
                    return (
                      <span
                        key={idx}
                        className={`routing-slot-dot ${cls}`}
                        title={
                          slot
                            ? `${slot.slotName} · ${slot.fallbackUsed ? '已回退' : `${slot.ruleCount} 规则`}`
                            : `槽位 ${idx + 1} 空闲`
                        }
                      />
                    )
                  })}
                </div>
              </>
            )
          })() : (
            <>
              <div className="flex items-baseline gap-2 min-w-0">
                <span className="dhl-hero-num dhl-hero-num-lg min-w-[88px] flex-none tabular-nums">
                  {(() => {
                    const total = splitBytesForRolling(traffic.totalBytes)
                    return (
                      <RbCounter
                        key="hero-traffic"
                        value={total.value}
                        decimals={total.decimals}
                        suffix={total.suffix}
                        formatSignature={total.formatSignature}
                        compact
                        throttleMs={220}
                      />
                    )
                  })()}
                </span>
                <span className="dhl-hero-sub inline-flex items-center gap-1 font-mono tabular-nums min-w-0">
                  <span className="min-w-[54px] flex-none">
                    {(() => {
                      const down = splitBytesForRolling(traffic.totalDownloadBytes)
                      return (
                        <RbCounter
                          prefix="↓"
                          value={down.value}
                          decimals={down.decimals}
                          suffix={down.suffix}
                          formatSignature={down.formatSignature}
                          compact
                          throttleMs={220}
                        />
                      )
                    })()}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="min-w-[54px] flex-none">
                    {(() => {
                      const up = splitBytesForRolling(traffic.totalUploadBytes)
                      return (
                        <RbCounter
                          prefix="↑"
                          value={up.value}
                          decimals={up.decimals}
                          suffix={up.suffix}
                          formatSignature={up.formatSignature}
                          compact
                          throttleMs={220}
                        />
                      )
                    })()}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="min-w-[44px] flex-none">
                    <RbCounter value={traffic.totalConnections} decimals={0} suffix=" 连接" compact throttleMs={220} />
                  </span>
                </span>
              </div>
              <div className="flex flex-none flex-col items-end justify-center leading-tight">
                <span
                  className={`min-w-[74px] flex-none text-right font-mono text-meta font-medium text-success tabular-nums transition-opacity duration-150 ${
                    liveDownloadBps > 0 ? 'opacity-100' : 'opacity-0'
                  }`}
                  aria-hidden={liveDownloadBps <= 0}
                  title={`实时下行 ${formatDownloadSpeed(liveDownloadBps)}`}
                >
                  {(() => {
                    const speed = splitSpeedMetric(liveDownloadBps > 0 ? liveDownloadBps : 0, true)
                    return (
                      <RbCounter
                        prefix="↓"
                        value={speed.value}
                        decimals={speed.decimals}
                        suffix={speed.suffix}
                        formatSignature={speed.formatSignature}
                        compact
                        throttleMs={220}
                      />
                    )
                  })()}
                </span>
                {peakDownloadBps > 0 ? (
                  <span
                    className="min-w-[74px] flex-none text-right font-mono text-2xs text-ink-3 tabular-nums"
                    title={`会话峰值下行 ${formatDownloadSpeed(peakDownloadBps)}`}
                  >
                    {(() => {
                      const peak = splitSpeedMetric(peakDownloadBps, true)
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
              </div>
            </>
          )}
        </div>
        </div>

        {/* Row 3：24–26px 活体控制流（单出口/多配置 + 默认出口 + 状态报错健康入口） */}
        <div data-fx-fixed="true" className="routing-mode-bar dhl-live-strip">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <button
              type="button"
              className="dhl-live-trigger"
              disabled={busyKeys.has('mode-switch')}
              aria-label="切换单出口或多配置模式"
              onClick={() =>
                void props.onSwitchRoutingMode(
                  routingMode === 'multi' ? 'single' : 'multi',
                  effectivePrimaryGroup
                )
              }
            >
              <span>{routingMode === 'multi' ? '多配置' : '单出口'}</span>
              <Icon name="chevron-down" size={11} className="opacity-65" />
            </button>

            <span className="text-ink-3/60 text-meta" aria-hidden="true">·</span>

            {profiles.length > 0 ? (
              <button
                type="button"
                className="dhl-live-trigger max-w-[200px]"
                disabled={busyKeys.has('mode-switch')}
                aria-label="选择全局默认出口"
                onClick={openDefaultPicker}
              >
                <span className="text-ink-2 font-normal">默认</span>
                <span className="min-w-0 truncate text-ink">{defaultShortLabel}</span>
                <Icon name="chevron-down" size={11} className="flex-none opacity-65" />
              </button>
            ) : (
              <span className="truncate text-ctrl text-ink-2">
                {snapshot.connected ? (effectivePrimaryGroup || '已连接') : '未连接'}
              </span>
            )}
          </div>

          <div className="flex flex-none items-center gap-1.5">
            {statusPill ? (
              <button
                type="button"
                className={`routing-status-pill is-${statusPill.severity} inline-flex h-[22px] flex-none items-center gap-1 rounded-full px-2 text-meta font-medium whitespace-nowrap transition-opacity hover:opacity-90 cursor-pointer`}
                aria-expanded={statusPopoverOpen}
                aria-label={`查看分流状态提醒：${statusPill.label}`}
                onClick={() => {
                  props.onCloseScriptDrawer()
                  props.onToggleStatusPopover()
                }}
              >
                <span
                  className={`h-1.5 w-1.5 flex-none rounded-full ${
                    statusPill.severity === 'error' ? 'bg-danger' : 'bg-warning'
                  }`}
                  aria-hidden="true"
                />
                <span>{statusPill.label}</span>
              </button>
            ) : (
              <button
                type="button"
                className={`dhl-live-trigger${statusPopoverOpen ? ' is-open' : ''}`}
                aria-expanded={statusPopoverOpen}
                aria-label="查看运行状态与总控配置"
                onClick={() => {
                  props.onCloseScriptDrawer()
                  props.onToggleStatusPopover()
                }}
              >
                <span className={`h-1.5 w-1.5 flex-none rounded-full ${healthDotColor}`} aria-hidden="true" />
                <span>{snapshot.connected ? '总控正常' : '总控配置'}</span>
              </button>
            )}
          </div>
        </div>

        {/* 规则视图：无框发丝线筛选行 */}
        {topTab === 'rules' ? (
          <div className="routing-toolbar flex h-[28px] min-h-[28px] flex-none items-center gap-2 border-b border-line px-0.5">
            <Icon name="search" size={12} className="flex-none text-ink-2" />
            <input
              value={ruleQuery}
              onChange={(e) => props.onChangeRuleQuery(e.target.value)}
              type="search"
              className="w-full min-w-0 bg-transparent border-0 text-body text-ink placeholder:text-ink-3 focus:outline-none"
              placeholder={rulesKind === 'domains' ? '筛选域名或出口…' : '筛选进程或出口…'}
              aria-label="筛选规则"
            />
            {ruleQuery ? (
              <button
                type="button"
                className="dhl-btn-verb px-1.5"
                onClick={() => props.onChangeRuleQuery('')}
              >
                清除
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 共享防裁切「更多」操作菜单 */}
      <IslandPopover
        open={moreMenuOpen}
        onClose={() => setMoreMenuOpen(false)}
        anchorRef={moreBtnRef}
        align="end"
        minWidth={168}
        maxWidth={210}
        ariaLabel="分流更多操作"
      >
        <IslandPopoverItem
          icon="plus"
          onClick={() => {
            setMoreMenuOpen(false)
            props.onSelectTopTab('rules')
            props.onSelectRulesKind('domains')
            props.onOpenNewDomainForm()
          }}
        >
          添加域名规则
        </IslandPopoverItem>
        <IslandPopoverItem
          icon="plus"
          onClick={() => {
            setMoreMenuOpen(false)
            props.onSelectTopTab('rules')
            props.onSelectRulesKind('apps')
            props.onOpenNewAppForm()
          }}
        >
          添加应用规则
        </IslandPopoverItem>
        <IslandPopoverSeparator />
        {effectivePrimaryGroup ? (
          <IslandPopoverItem
            icon="refresh"
            disabled={busyKeys.has('delay-test')}
            onClick={() => {
              setMoreMenuOpen(false)
              void props.onTestCurrentGroupDelay()
            }}
          >
            测速当前主组
          </IslandPopoverItem>
        ) : null}
        {snapshot.connected && snapshot.hookMounted ? (
          <IslandPopoverItem
            icon="swap"
            disabled={busyKeys.has('reload-all')}
            onClick={() => {
              setMoreMenuOpen(false)
              void props.onReloadAllProviders()
            }}
          >
            重载全部规则
          </IslandPopoverItem>
        ) : null}
        <IslandPopoverItem
          icon="sliders"
          onClick={() => {
            setMoreMenuOpen(false)
            props.onCloseScriptDrawer()
            props.onOpenStatusPopover()
          }}
        >
          总控配置与诊断
        </IslandPopoverItem>
        <IslandPopoverItem
          icon="terminal"
          onClick={() => {
            setMoreMenuOpen(false)
            void props.onOpenScriptDrawer()
          }}
        >
          脚本导入与接管
        </IslandPopoverItem>
        {topTab === 'traffic' ? (
          <>
            <IslandPopoverSeparator />
            <IslandPopoverItem
              icon="copy"
              disabled={busyKeys.has('traffic-copy')}
              onClick={() => {
                setMoreMenuOpen(false)
                void props.onExportTrafficReport(false, true)
              }}
            >
              复制流量优化报告
            </IslandPopoverItem>
            <IslandPopoverItem
              icon="download"
              disabled={busyKeys.has('traffic-export')}
              onClick={() => {
                setMoreMenuOpen(false)
                void props.onExportTrafficReport(true, false)
              }}
            >
              导出流量优化报告
            </IslandPopoverItem>
            <IslandPopoverItem
              icon="trash"
              danger
              disabled={busyKeys.has('traffic-reset') || traffic.sampleCount === 0}
              onClick={() => {
                setMoreMenuOpen(false)
                void props.onResetTrafficStats()
              }}
            >
              清空累计流量
            </IslandPopoverItem>
          </>
        ) : null}
      </IslandPopover>

      {/* 面板内合并状态与总控配置浮层 */}
      {statusPopoverOpen ? (
        <div
          data-island-keep-open="true"
          data-fx-ignore="true"
          className="routing-status-popover absolute inset-x-0 top-[68px] z-30 flex max-h-[304px] flex-col gap-2 overflow-y-auto scroll-y rounded-card p-3"
          role="dialog"
          aria-label="分流状态与总控配置"
        >
          <div className="flex flex-none items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink">
              {statusPill ? `状态提醒（${statusPill.count}）` : '运行正常 · 总控配置'}
            </span>
            <UiButton
              variant="secondary"
              size="sm"
              onClick={props.onCloseStatusPopover}
            >
              关闭
            </UiButton>
          </div>

          {statusPill?.issues.length ? (
            <div className="flex flex-col gap-1.5">
              {statusPill.issues.map((issue) => {
                const alert = issue.alert
                const migrationTarget =
                  alert?.canMigrate && alert.target
                    ? pickBestHealthyMigrationTarget(snapshot.proxyGroups, health, [alert.target])
                    : null
                const targetIsProfileId =
                  alert?.target ? isProfileIdLike(alert.target, profiles) : false
                return (
                  <div
                    key={issue.id}
                    className="dhl-row-flat flex flex-col gap-1.5 px-2.5 py-2"
                  >
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`h-1.5 w-1.5 flex-none rounded-full ${
                              issue.severity === 'error' ? 'bg-danger' : 'bg-warning'
                            }`}
                            aria-hidden="true"
                          />
                          <span className="min-w-0 truncate text-ctrl font-semibold text-ink">
                            {issue.title}
                          </span>
                        </div>
                        {issue.detail ? (
                          <span className="pl-3 text-meta text-ink-3 break-words">
                            {issue.detail}
                          </span>
                        ) : null}
                      </div>

                      {issue.kind === 'disconnected' ? (
                        <UiButton
                          variant="secondary"
                          size="sm"
                          disabled={loading}
                          onClick={() => void props.onRefreshSnapshot(false)}
                        >
                          重试
                        </UiButton>
                      ) : issue.kind === 'unmanaged' ? (
                        <div className="flex flex-none items-center gap-1">
                          {snapshot.activeProfileHasScript ? (
                            <UiButton
                              variant="primary"
                              size="sm"
                              className="routing-cta-btn"
                              disabled={scriptBusy}
                              onClick={() => void props.onInstallUniversalScript()}
                            >
                              升级脚本
                            </UiButton>
                          ) : null}
                          <UiButton
                            variant="secondary"
                            size="sm"
                            disabled={busyKeys.has('copy-script')}
                            onClick={() => void props.onCopyUniversalScript()}
                          >
                            复制脚本
                          </UiButton>
                        </div>
                      ) : issue.kind === 'request_error' ? (
                        <div className="flex flex-none items-center gap-1">
                          <UiButton
                            variant="secondary"
                            size="sm"
                            onClick={() => setExpandedErrorsInPopover((prev) => !prev)}
                          >
                            {expandedErrorsInPopover ? '收起' : '明细'}
                          </UiButton>
                          {effectivePrimaryGroup ? (
                            <UiButton
                              variant="secondary"
                              size="sm"
                              disabled={busyKeys.has('delay-test')}
                              onClick={() => void props.onTestCurrentGroupDelay()}
                            >
                              测速
                            </UiButton>
                          ) : null}
                          <UiButton
                            variant="secondary"
                            size="sm"
                            disabled={busyKeys.has('clear-err')}
                            onClick={() => void props.onClearRequestErrors()}
                          >
                            清除
                          </UiButton>
                        </div>
                      ) : (
                        <div className="flex flex-none items-center gap-1">
                          {alert?.code === 'profile_missing' && alert.target ? (
                            <UiButton
                              variant="primary"
                              size="sm"
                              className="routing-cta-btn"
                              disabled={busyKeys.has('migrate')}
                              onClick={() => {
                                const best = pickBestHealthyOutlet(profiles, alert.target)
                                props.onOpenOutletPicker({
                                  title: '迁移失效配置规则',
                                  current: best ?? { kind: 'default' },
                                  allowDefault: true,
                                  allowDirect: true,
                                  allowReject: false,
                                  onSelect: (chosen) =>
                                    void props.onMigrateOutletRules(
                                      { fromProfileId: alert.target! },
                                      chosen
                                    )
                                })
                              }}
                            >
                              迁移
                            </UiButton>
                          ) : alert?.code === 'node_missing' && alert.target ? (
                            <UiButton
                              variant="primary"
                              size="sm"
                              className="routing-cta-btn"
                              disabled={busyKeys.has('migrate')}
                              onClick={() => {
                                const [pid, nodeName] = alert.target!.split('::')
                                props.onOpenOutletPicker({
                                  title: '重选下线节点出口',
                                  current: { kind: 'profile_auto', profileId: pid, profileLabel: '' },
                                  allowDefault: true,
                                  allowDirect: true,
                                  allowReject: false,
                                  onSelect: (chosen) =>
                                    void props.onMigrateOutletRules(
                                      { fromProfileId: pid, fromNodeName: nodeName },
                                      chosen
                                    )
                                })
                              }}
                            >
                              重选
                            </UiButton>
                          ) : alert?.canMigrate && alert.target && migrationTarget ? (
                            <UiButton
                              variant="primary"
                              size="sm"
                              className="routing-cta-btn"
                              disabled={busyKeys.has('migrate')}
                              onClick={() =>
                                void props.onMigrateTargetRules(alert.target!, migrationTarget)
                              }
                            >
                              迁移
                            </UiButton>
                          ) : alert?.canMigrate && alert.target && profiles.length > 0 ? (
                            <UiButton
                              variant="primary"
                              size="sm"
                              className="routing-cta-btn"
                              disabled={busyKeys.has('migrate')}
                              onClick={() => {
                                const best = pickBestHealthyOutlet(profiles, alert.target)
                                props.onOpenOutletPicker({
                                  title: '迁移异常配置规则',
                                  current: best ?? { kind: 'default' },
                                  allowDefault: true,
                                  allowDirect: true,
                                  allowReject: false,
                                  onSelect: (chosen) =>
                                    void props.onMigrateOutletRules(
                                      { fromProfileId: alert.target! },
                                      chosen
                                    )
                                })
                              }}
                            >
                              迁移
                            </UiButton>
                          ) : null}
                          {alert?.target &&
                          alert.code !== 'node_missing' &&
                          alert.code !== 'slot_overflow' ? (
                            <UiButton
                              variant="secondary"
                              size="sm"
                              disabled={busyKeys.has(`mute:${alert.target}`)}
                              onClick={() =>
                                void props.onToggleProfileMuted({
                                  profileId: targetIsProfileId ? alert.target : null,
                                  targetName: targetIsProfileId
                                    ? profiles.find((p) => p.profileId === alert.target)?.label ??
                                      null
                                    : alert.target,
                                  muted: true
                                })
                              }
                            >
                              免打扰
                            </UiButton>
                          ) : null}
                        </div>
                      )}
                    </div>

                    {issue.kind === 'request_error' &&
                    expandedErrorsInPopover &&
                    (health?.recentErrors?.length ?? 0) > 0 ? (
                      <div className="flex max-h-[96px] flex-col gap-0.5 overflow-y-auto scroll-y rounded-inner bg-[var(--glass-chip-bg)] p-1.5 font-mono text-meta">
                        {health!.recentErrors.map((errItem) => (
                          <div key={errItem.id} className="flex items-center gap-1.5 min-w-0">
                            <span className="flex-none text-ink-3 tabular-nums">
                              {formatErrorClock(errItem.timestampMs)}
                            </span>
                            <span className="flex-none max-w-[100px] truncate text-ink">
                              {errItem.host || errItem.source}
                            </span>
                            {errItem.target ? (
                              <span className="flex-none truncate max-w-[80px] text-ink-2">
                                {errItem.target}
                              </span>
                            ) : null}
                            <span className="min-w-0 flex-1 truncate font-sans text-danger">
                              {errItem.summary}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ) : null}

          {/* 固定总控配置与脚本管理 */}
          <div className="flex flex-col gap-1.5 pt-1 border-t border-line">
            <div className="text-ctrl font-semibold text-ink">固定总控配置</div>
            {snapshot.hubConfigPath ? (
              <div className="truncate rounded-inner bg-[var(--glass-chip-bg)] px-2 py-1 font-mono text-meta text-ink-2">
                {snapshot.hubConfigPath}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-1.5">
              <UiButton
                variant="primary"
                size="sm"
                className="routing-cta-btn"
                disabled={busyKeys.has('hub-dir')}
                onClick={() => void props.onOpenHubConfigDir()}
              >
                打开总控目录
              </UiButton>
              <UiButton
                variant="secondary"
                size="sm"
                disabled={busyKeys.has('hub-copy')}
                onClick={() => void props.onCopyHubConfigYaml()}
              >
                复制总控配置
              </UiButton>
              <UiButton
                variant="secondary"
                size="sm"
                disabled={busyKeys.has('copy-script')}
                onClick={() => void props.onCopyUniversalScript()}
              >
                复制通用脚本
              </UiButton>
              {snapshot.connected && snapshot.hookMounted ? (
                <UiButton
                  variant="secondary"
                  size="sm"
                  disabled={busyKeys.has('reload-all')}
                  onClick={() => void props.onReloadAllProviders()}
                >
                  重载规则
                </UiButton>
              ) : null}
              <UiButton
                variant="secondary"
                size="sm"
                onClick={() => void props.onOpenScriptDrawer()}
              >
                脚本导入
              </UiButton>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
