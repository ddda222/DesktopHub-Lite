/**
 * FlClash 分流面板两行页头（参考 header-paradigms 方案 A）与状态总控侧板。
 * - Row 1（40px）：纯字 4 页签 + 当前页读数（主出口·延迟 / 规则筛选 / 槽位健康 / 累计流量）+ 刷新 + 更多；
 * - Row 2（28px 活体条）：页内子切换或读数 + 多配置 · 默认出口 + 状态入口。
 * - RoutingStatusSheet：状态提醒与固定总控配置，面板内 overlay 侧板（由 FlClashRoutingPanel 放进 QuietPreviewLayout）。
 */
import { useEffect, useRef, useState } from 'react'
import { useDirectionalStagger } from '@/components/DirectionalPane'
import Icon from '@/components/Icon'
import { IslandPopover, IslandPopoverItem, IslandPopoverSeparator } from '@/components/IslandPopover'
import SlidingTabs from '@/components/SlidingTabs'
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect'
import { QuietRowButton } from '@/components/quiet/QuietRow'
import { QuietField, QuietFields, QuietPillRow, QuietPreviewSheet } from '@/components/quiet/QuietPreviewSheet'
import { RbCounter, RbSpecularButton, RbStatusMark } from '@/components/rb'
import { splitBytesForRolling, splitSpeedMetric } from '@/components/rb/rollingFormat'
import { UiButton } from '@/components/UiButton'
import { useDelayedLoading } from '@/lib/useDelayedLoading'
import { RoutingPill, RoutingSheetHeading } from './RoutingQuietParts'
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
  type FlClashProfileCatalogItem,
  type FlClashSnapshot,
  type FlClashTrafficSnapshot,
  type RouteOutletSpec,
  type RoutingHealthSnapshot,
  type RoutingMode,
  type SlotAssignmentInfo
} from './types'

type StatusPill = ReturnType<typeof import('./routingHealth').summarizeRoutingStatusPill>

export interface RoutingHeaderAndModalsProps {
  motionReduced: boolean
  snapshot: FlClashSnapshot
  traffic: FlClashTrafficSnapshot
  profiles: FlClashProfileCatalogItem[]
  statusPill: StatusPill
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
  topTab: RoutingTopTab
  topTabs: { value: RoutingTopTab; label: string; count: string }[]
  quickSection: QuickSection
  rulesKind: RulesKind
  browserSitesCount: number
  otherAppsCount: number
  ruleQuery: string
  refreshing: boolean
  busyKeys: Set<string>
  statusPopoverOpen: boolean
  topTabDir?: 1 | -1
  onSelectTopTab: (tab: RoutingTopTab) => void
  onSelectQuickSection: (section: QuickSection) => void
  onSelectRulesKind: (kind: RulesKind) => void
  onChangeRuleQuery: (query: string) => void
  onToggleStatusPopover: () => void
  onOpenStatusPopover: () => void
  onCloseScriptDrawer: () => void
  onSwitchRoutingMode: (nextMode: RoutingMode, nextPrimary?: string | null) => void | Promise<void>
  onSetDefaultOutlet: (outlet: RouteOutletSpec) => void | Promise<unknown>
  onOpenOutletPicker: (state: CascadePickerState) => void
  onRefreshAll: () => void | Promise<void>
  onToggleTrafficRecording: () => void | Promise<void>
  onResetTrafficStats: () => void | Promise<void>
  onExportTrafficReport: (saveToDesktop: boolean, copyToClipboard: boolean) => void | Promise<void>
  onOpenNewDomainForm: () => void
  onOpenNewAppForm: () => void
  onTestCurrentGroupDelay: () => void | Promise<void>
  onReloadAllProviders: () => void | Promise<void>
  onOpenScriptDrawer: () => void | Promise<void>
}

function SubTab({
  selected,
  label,
  count,
  onClick
}: {
  selected: boolean
  label: string
  count: number
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      className={`dhl-tab-text routing-subtab${selected ? ' is-active is-on' : ''}`}
      onClick={onClick}
    >
      <span>{label}</span>
      <span className="dhl-tab-count">{count}</span>
    </button>
  )
}

export function RoutingHeaderAndModals(props: RoutingHeaderAndModalsProps) {
  const {
    motionReduced,
    snapshot,
    traffic,
    profiles,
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
    topTab,
    topTabs,
    quickSection,
    rulesKind,
    browserSitesCount,
    otherAppsCount,
    ruleQuery,
    refreshing,
    busyKeys,
    statusPopoverOpen,
    topTabDir = 1
  } = props

  const heroRef = useRef<HTMLDivElement | null>(null)
  const moreBtnRef = useRef<HTMLButtonElement | null>(null)
  const ruleSearchRef = useRef<HTMLInputElement | null>(null)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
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

  const healthDotTone = statusPill
    ? statusPill.severity === 'error'
      ? 'danger'
      : 'warning'
    : snapshot.connected
      ? 'success'
      : 'idle'

  const heroStatusKind = refreshing
    ? 'running'
    : statusPill
      ? statusPill.severity === 'error'
        ? 'error'
        : 'warning'
      : snapshot.connected
        ? 'success'
        : 'idle'

  const hasSlots = slotAssignments.length > 0
  const slotsOverCapacity = hasSlots && slotAssignments.length > slotCapacity
  const hasFallbackSlot = hasSlots && slotAssignments.some((s) => s.fallbackUsed)
  const poolsWarn = slotsOverCapacity || hasFallbackSlot
  const poolsStatusText = !hasSlots
    ? '订阅健康'
    : slotsOverCapacity
      ? '槽位超额'
      : hasFallbackSlot
        ? '部分回退'
        : '槽位健康'

  const toggleStatus = () => {
    props.onToggleStatusPopover()
  }

  const heroReadout =
    topTab === 'quick' ? (
      profiles.length > 0 ? (
        <button
          type="button"
          className="dhl-hero-trigger routing-hero-trigger min-w-0"
          disabled={busyKeys.has('mode-switch')}
          aria-label="点击切换主出口"
          title={defaultQuotaText || `${totalRulesCount} 条规则`}
          onClick={openDefaultPicker}
        >
          <RbStatusMark status={heroStatusKind} size={10} />
          <span className="dhl-hero-num dhl-hero-num-lg min-w-0 truncate">{heroOutletLabel}</span>
          <span className={`min-w-[52px] text-right font-mono text-[14px] font-semibold tabular-nums flex-none ${delayToneClass}`}>
            <RbCounter value={heroOutletDelayMs} suffix="ms" placeholder="--" throttleMs={350} />
          </span>
          <Icon name="chevron-down" size={12} className="flex-none text-ink-3" />
        </button>
      ) : selectableSubscriptions.length > 0 ? (
        <span className="flex min-w-0 items-center gap-2" title={defaultQuotaText || undefined}>
          <span className="routing-dot" data-tone={healthDotTone} aria-hidden="true" />
          <ThemedSelect
            value={effectivePrimaryGroup}
            options={primarySelectOptions}
            size="sm"
            variant="ghost"
            className="min-w-[112px] max-w-[200px]"
            disabled={busyKeys.has('mode-switch') || primarySelectOptions.length === 0}
            placeholder="选择主订阅"
            ariaLabel="选择主订阅"
            onChange={(val) => {
              const chosen = String(val || '').trim()
              if (chosen) void props.onSwitchRoutingMode(routingMode, chosen)
            }}
          />
        </span>
      ) : (
        <span className="flex min-w-0 items-center gap-2">
          <span className="routing-dot" data-tone={healthDotTone} aria-hidden="true" />
          <span className="dhl-hero-num truncate">{snapshot.connected ? 'FlClash 已连' : '未连 FlClash'}</span>
        </span>
      )
    ) : topTab === 'rules' ? (
      <span className="flex min-w-0 flex-1 items-center justify-end gap-1">
        <label className="routing-head-search" data-dhl-part="search">
          <Icon name="search" size={14} className="flex-none text-ink-3" />
          <input
            ref={ruleSearchRef}
            value={ruleQuery}
            onChange={(e) => props.onChangeRuleQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && ruleQuery) {
                e.stopPropagation()
                props.onChangeRuleQuery('')
              }
            }}
            type="text"
            spellCheck={false}
            autoComplete="off"
            className="dhl-bare-input routing-head-input"
            placeholder={rulesKind === 'domains' ? '筛选域名或出口' : '筛选进程或出口'}
            aria-label="筛选规则"
          />
          {ruleQuery ? (
            <QuietRowButton
              icon="close"
              iconOnly
              aria-label="清除筛选"
              onClick={() => {
                props.onChangeRuleQuery('')
                ruleSearchRef.current?.focus()
              }}
            />
          ) : null}
        </label>
        <RbSpecularButton
          variant="ghost"
          size="md"
          iconOnly
          className="quiet-head-btn"
          aria-label={rulesKind === 'domains' ? '添加域名规则' : '添加应用规则'}
          title="添加规则"
          onClick={rulesKind === 'domains' ? props.onOpenNewDomainForm : props.onOpenNewAppForm}
        >
          <Icon name="plus" size={14} />
        </RbSpecularButton>
      </span>
    ) : topTab === 'pools' ? (
      <span className="flex min-w-0 items-baseline gap-2">
        <span className={`dhl-hero-num dhl-hero-num-lg${poolsWarn ? ' text-warning' : ''}`}>
          <RbCounter
            key="hero-pools"
            value={hasSlots ? healthySlotCount : healthyProfileCount}
            suffix={`/${hasSlots ? slotCapacity : profiles.length}`}
            throttleMs={250}
          />
        </span>
        <span className={`dhl-hero-sub${poolsWarn ? ' text-warning' : ''}`}>{poolsStatusText}</span>
      </span>
    ) : (
      <span className="flex min-w-0 items-baseline gap-2">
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
      </span>
    )

  const liveLeft =
    topTab === 'quick' ? (
      <SlidingTabs
        compact
        activeKey={quickSection}
        ariaLabel="快捷分类"
        className="routing-subtabs"
        measureKey={`${browserSitesCount}:${otherAppsCount}`}
      >
        <SubTab
          selected={quickSection === 'sites'}
          label="网站"
          count={browserSitesCount}
          onClick={() => props.onSelectQuickSection('sites')}
        />
        <SubTab
          selected={quickSection === 'apps'}
          label="应用"
          count={otherAppsCount}
          onClick={() => props.onSelectQuickSection('apps')}
        />
      </SlidingTabs>
    ) : topTab === 'rules' ? (
      <SlidingTabs
        compact
        activeKey={rulesKind}
        ariaLabel="规则分类"
        className="routing-subtabs"
        measureKey={`${snapshot.config.domainRules.length}:${snapshot.config.appRules.length}`}
      >
        <SubTab
          selected={rulesKind === 'domains'}
          label="域名"
          count={snapshot.config.domainRules.length}
          onClick={() => props.onSelectRulesKind('domains')}
        />
        <SubTab
          selected={rulesKind === 'apps'}
          label="应用"
          count={snapshot.config.appRules.length}
          onClick={() => props.onSelectRulesKind('apps')}
        />
      </SlidingTabs>
    ) : topTab === 'pools' ? (
      <span className="routing-slot-dots" role="img" aria-label={`${Math.min(16, slotCapacity)} 槽位健康状态`}>
        {Array.from({ length: Math.min(16, slotCapacity) }).map((_, idx) => {
          const slot = slotAssignments[idx]
          const tone = !slot ? 'idle' : slotsOverCapacity || slot.fallbackUsed ? 'warning' : 'success'
          return (
            <span
              key={idx}
              className="routing-slot-dot"
              data-tone={tone}
              title={
                slot
                  ? `${slot.slotName} · ${slot.fallbackUsed ? '已回退' : `${slot.ruleCount} 规则`}`
                  : `槽位 ${idx + 1} 空闲`
              }
            />
          )
        })}
      </span>
    ) : (
      <span className="flex min-w-0 items-center gap-2">
        <QuietRowButton
          icon={traffic.recording ? 'pause' : 'play'}
          pressed={!traffic.recording}
          disabled={busyKeys.has('traffic-rec')}
          className="routing-live-qb"
          aria-label={traffic.recording ? '暂停流量统计' : '开始流量统计'}
          onClick={() => void props.onToggleTrafficRecording()}
        >
          {traffic.recording ? '暂停' : '统计'}
        </QuietRowButton>
        <span className="routing-live-nums">
          <span className="flex-none">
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
          <span className="flex-none">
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
          <span className="flex-none">
            <RbCounter value={traffic.totalConnections} decimals={0} suffix=" 连接" compact throttleMs={220} />
          </span>
        </span>
      </span>
    )

  return (
    <>
      <div className="routing-sticky-header routing-head flex-none flex flex-col">
        {/* Row 1：纯字页签 + 当前页读数 + 刷新 + 更多 */}
        <div data-fx-fixed="true" className="routing-tabs-row dhl-page-toolbar routing-head-row min-w-0">
          <SlidingTabs
            activeKey={topTab}
            ariaLabel="分流视图"
            className="routing-tabs quiet-tabs"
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

          <div ref={heroRef} className="routing-head-hero">
            <div data-fx-row="item" className="dhl-hero-head routing-head-readout">
              {heroReadout}
            </div>
          </div>

          <div className="flex flex-none items-center">
            <UiButton
              variant="ghost"
              size="md"
              iconOnly
              className="routing-icon-btn quiet-head-btn"
              disabled={refreshing}
              aria-label="刷新节点池与连接"
              title="刷新"
              onClick={() => void props.onRefreshAll()}
            >
              <Icon
                name="refresh"
                size={14}
                className={showRefreshSpin ? (motionReduced ? '' : 'routing-spin') : ''}
              />
            </UiButton>
            <UiButton
              ref={moreBtnRef}
              variant="ghost"
              size="md"
              iconOnly
              active={moreMenuOpen}
              className="routing-icon-btn quiet-head-btn"
              aria-label="更多操作"
              aria-haspopup="menu"
              aria-expanded={moreMenuOpen}
              onClick={() => setMoreMenuOpen((prev) => !prev)}
            >
              <Icon name="more" size={15} />
            </UiButton>
          </div>
        </div>

        {/* Row 2：活体条（页内子切换 / 读数 + 多配置 · 默认出口 + 状态入口） */}
        <div data-fx-fixed="true" className="routing-mode-bar dhl-live-strip routing-live">
          <div className="routing-live-left">{liveLeft}</div>

          <div className="routing-live-right">
            {topTab !== 'traffic' ? (
              <>
                <button
                  type="button"
                  className="dhl-live-trigger"
                  disabled={busyKeys.has('mode-switch')}
                  aria-label="切换单出口或多配置模式"
                  onClick={() =>
                    void props.onSwitchRoutingMode(routingMode === 'multi' ? 'single' : 'multi', effectivePrimaryGroup)
                  }
                >
                  <span>{routingMode === 'multi' ? '多配置' : '单出口'}</span>
                  <Icon name="chevron-down" size={11} className="opacity-65" />
                </button>
                <span className="routing-live-sep" aria-hidden="true">·</span>
                {profiles.length > 0 ? (
                  <button
                    type="button"
                    className="dhl-live-trigger max-w-[150px]"
                    disabled={busyKeys.has('mode-switch')}
                    aria-label="选择全局默认出口"
                    title={defaultQuotaText || undefined}
                    onClick={openDefaultPicker}
                  >
                    <span className="text-ink-3 font-normal">默认</span>
                    <span className="min-w-0 truncate text-ink">{defaultShortLabel}</span>
                    <Icon name="chevron-down" size={11} className="flex-none opacity-65" />
                  </button>
                ) : (
                  <span
                    className="min-w-0 truncate text-ctrl text-ink-2"
                    title={defaultQuotaText || undefined}
                  >
                    {snapshot.connected ? effectivePrimaryGroup || '已连接' : '未连接'}
                  </span>
                )}
              </>
            ) : null}

            {statusPill ? (
              <button
                type="button"
                className={`routing-status-pill is-${statusPill.severity}`}
                aria-expanded={statusPopoverOpen}
                aria-label={`查看分流状态提醒：${statusPill.label}`}
                onClick={toggleStatus}
              >
                <span className="routing-dot" data-tone={statusPill.severity === 'error' ? 'danger' : 'warning'} aria-hidden="true" />
                <span>{statusPill.label}</span>
              </button>
            ) : (
              <button
                type="button"
                className={`dhl-live-trigger${statusPopoverOpen ? ' is-open' : ''}`}
                aria-expanded={statusPopoverOpen}
                aria-label="查看运行状态与总控配置"
                onClick={toggleStatus}
              >
                <span className="routing-dot" data-tone={healthDotTone} aria-hidden="true" />
                <span>{snapshot.connected ? '总控正常' : '总控配置'}</span>
              </button>
            )}
          </div>
        </div>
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
    </>
  )
}

/* ------------------------------------------------------------------ */
/* 状态总控侧板                                                         */
/* ------------------------------------------------------------------ */

export interface RoutingStatusSheetProps {
  snapshot: FlClashSnapshot
  profiles: FlClashProfileCatalogItem[]
  health: RoutingHealthSnapshot | undefined
  statusPill: StatusPill
  effectivePrimaryGroup: string
  loading: boolean
  scriptBusy: boolean
  busyKeys: Set<string>
  statusText?: string | null
  onClose: () => void
  onRefreshSnapshot: (silent?: boolean) => void | Promise<void>
  onOpenOutletPicker: (state: CascadePickerState) => void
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

export function RoutingStatusSheet(props: RoutingStatusSheetProps) {
  const {
    snapshot,
    profiles,
    health,
    statusPill,
    effectivePrimaryGroup,
    loading,
    scriptBusy,
    busyKeys,
    statusText
  } = props
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [expandedErrors, setExpandedErrors] = useState(true)
  const issues = statusPill?.issues ?? []
  const heading = statusPill ? `状态 · ${statusPill.count} 条提醒` : '运行正常'

  // 侧板挂载后把焦点移入侧板宿主，脱离底层 inert 列表且不误聚焦「返回」按钮
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      const host = hostRef.current
      if (!host) return
      const ae = document.activeElement
      if (ae && host.contains(ae)) return
      host.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(raf)
  }, [])

  const hubDirBusy = busyKeys.has('hub-dir')

  return (
    <div
      ref={hostRef}
      tabIndex={-1}
      data-fx-ignore="true"
      data-island-keep-open="true"
      className="routing-sheet-host routing-status-sheet"
    >
      <QuietPreviewSheet
        mode="overlay"
        title="分流状态与总控配置"
        contentKey={statusPill ? `issues:${statusPill.count}` : 'ok'}
        footMeta={snapshot.connected ? 'FlClash 已连接' : 'FlClash 未连接'}
        status={statusText}
        primary={{
          label: hubDirBusy ? '打开中…' : '打开总控目录',
          icon: 'folder',
          disabled: hubDirBusy,
          loading: hubDirBusy,
          onClick: () => {
            if (!hubDirBusy) void props.onOpenHubConfigDir()
          }
        }}
        onClose={props.onClose}
        dataAttrs={{ 'data-dhl-part': 'routing-status-sheet' }}
      >
        <RoutingSheetHeading>{heading}</RoutingSheetHeading>

        {issues.length ? (
          <div className="routing-issue-list" role="list">
            {issues.map((issue) => {
              const alert = issue.alert
              const migrationTarget =
                alert?.canMigrate && alert.target
                  ? pickBestHealthyMigrationTarget(snapshot.proxyGroups, health, [alert.target])
                  : null
              const targetIsProfileId = alert?.target ? isProfileIdLike(alert.target, profiles) : false
              const showErrors =
                issue.kind === 'request_error' && expandedErrors && (health?.recentErrors?.length ?? 0) > 0
              return (
                <div key={issue.id} className="routing-issue" role="listitem">
                  <div className="routing-issue-head">
                    <span
                      className="routing-dot"
                      data-tone={issue.severity === 'error' ? 'danger' : 'warning'}
                      aria-hidden="true"
                    />
                    <div className="routing-issue-text">
                      <span className="routing-issue-title">{issue.title}</span>
                      {issue.detail ? <span className="routing-issue-detail">{issue.detail}</span> : null}
                    </div>
                    <div className="routing-issue-acts">
                      {issue.kind === 'disconnected' ? (
                        <QuietRowButton
                          icon="refresh"
                          disabled={loading}
                          onClick={() => void props.onRefreshSnapshot(false)}
                        >
                          重试
                        </QuietRowButton>
                      ) : issue.kind === 'unmanaged' ? (
                        <>
                          {snapshot.activeProfileHasScript ? (
                            <QuietRowButton
                              className="routing-qb-accent"
                              disabled={scriptBusy}
                              onClick={() => void props.onInstallUniversalScript()}
                            >
                              升级脚本
                            </QuietRowButton>
                          ) : null}
                          <QuietRowButton
                            disabled={busyKeys.has('copy-script')}
                            onClick={() => void props.onCopyUniversalScript()}
                          >
                            复制脚本
                          </QuietRowButton>
                        </>
                      ) : issue.kind === 'request_error' ? (
                        <>
                          <QuietRowButton pressed={expandedErrors} onClick={() => setExpandedErrors((prev) => !prev)}>
                            {expandedErrors ? '收起' : '明细'}
                          </QuietRowButton>
                          {effectivePrimaryGroup ? (
                            <QuietRowButton
                              disabled={busyKeys.has('delay-test')}
                              onClick={() => void props.onTestCurrentGroupDelay()}
                            >
                              测速
                            </QuietRowButton>
                          ) : null}
                          <QuietRowButton
                            disabled={busyKeys.has('clear-err')}
                            onClick={() => void props.onClearRequestErrors()}
                          >
                            清除
                          </QuietRowButton>
                        </>
                      ) : (
                        <>
                          {alert?.code === 'profile_missing' && alert.target ? (
                            <QuietRowButton
                              className="routing-qb-accent"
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
                                    void props.onMigrateOutletRules({ fromProfileId: alert.target! }, chosen)
                                })
                              }}
                            >
                              迁移
                            </QuietRowButton>
                          ) : alert?.code === 'node_missing' && alert.target ? (
                            <QuietRowButton
                              className="routing-qb-accent"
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
                            </QuietRowButton>
                          ) : alert?.canMigrate && alert.target && migrationTarget ? (
                            <QuietRowButton
                              className="routing-qb-accent"
                              disabled={busyKeys.has('migrate')}
                              onClick={() => void props.onMigrateTargetRules(alert.target!, migrationTarget)}
                            >
                              迁移
                            </QuietRowButton>
                          ) : alert?.canMigrate && alert.target && profiles.length > 0 ? (
                            <QuietRowButton
                              className="routing-qb-accent"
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
                                    void props.onMigrateOutletRules({ fromProfileId: alert.target! }, chosen)
                                })
                              }}
                            >
                              迁移
                            </QuietRowButton>
                          ) : null}
                          {alert?.target && alert.code !== 'node_missing' && alert.code !== 'slot_overflow' ? (
                            <QuietRowButton
                              disabled={busyKeys.has(`mute:${alert.target}`)}
                              onClick={() =>
                                void props.onToggleProfileMuted({
                                  profileId: targetIsProfileId ? alert.target : null,
                                  targetName: targetIsProfileId
                                    ? profiles.find((p) => p.profileId === alert.target)?.label ?? null
                                    : alert.target,
                                  muted: true
                                })
                              }
                            >
                              免打扰
                            </QuietRowButton>
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>

                  {showErrors ? (
                    <div className="routing-err-list" role="list" aria-label="最近请求错误">
                      {health!.recentErrors.map((errItem) => (
                        <div key={errItem.id} className="routing-err-row" role="listitem">
                          <span className="routing-err-time">{formatErrorClock(errItem.timestampMs)}</span>
                          <span className="routing-err-host">{errItem.host || errItem.source}</span>
                          {errItem.target ? <span className="routing-err-target">{errItem.target}</span> : null}
                          <span className="routing-err-sum" title={errItem.summary}>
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

        <RoutingSheetHeading>固定总控配置</RoutingSheetHeading>
        {snapshot.hubConfigPath ? (
          <QuietFields>
            <QuietField
              label="路径"
              variant="num"
              valueTitle={snapshot.hubConfigPath}
              value={snapshot.hubConfigPath}
            />
          </QuietFields>
        ) : null}
        <QuietPillRow>
          <RoutingPill icon="copy" disabled={busyKeys.has('hub-copy')} onClick={() => void props.onCopyHubConfigYaml()}>
            复制总控配置
          </RoutingPill>
          <RoutingPill
            icon="copy"
            disabled={busyKeys.has('copy-script')}
            onClick={() => void props.onCopyUniversalScript()}
          >
            复制通用脚本
          </RoutingPill>
          {snapshot.connected && snapshot.hookMounted ? (
            <RoutingPill
              icon="swap"
              disabled={busyKeys.has('reload-all')}
              onClick={() => void props.onReloadAllProviders()}
            >
              重载规则
            </RoutingPill>
          ) : null}
          <RoutingPill icon="terminal" onClick={() => void props.onOpenScriptDrawer()}>
            脚本导入
          </RoutingPill>
        </QuietPillRow>
      </QuietPreviewSheet>
    </div>
  )
}
