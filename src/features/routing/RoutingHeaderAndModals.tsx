/**
 * FlClash 分流面板页头与状态总控侧板。
 * - Row 1（44px）：4 页签 + 本页控件（当前节点·延迟 / 搜索·新建 / 全部更新 / 暂停·继续）+ 本页唯一「···」；
 * - Row 2（32px）：页内子页签或槽位健康 + 默认出口 + 异常提醒文字。
 * - RoutingStatusSheet：状态提醒与固定总控配置，面板内 overlay 侧板（由 FlClashRoutingPanel 放进 QuietPreviewLayout）。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useDirectionalStagger } from '@/components/DirectionalPane'
import Icon from '@/components/Icon'
import SlidingTabs from '@/components/SlidingTabs'
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect'
import { QuietMoreMenu } from '@/components/quiet/QuietMoreMenu'
import { QuietRowButton } from '@/components/quiet/QuietRow'
import { QuietField, QuietFields, QuietPillRow, QuietPreviewSheet } from '@/components/quiet/QuietPreviewSheet'
import { RbCounter, RbSpecularButton, RbStatusMark } from '@/components/rb'
import type { QuietMenuItem } from '@/components/quiet/types'
import { useDelayedLoading } from '@/lib/useDelayedLoading'
import { useWidthLock } from '@/lib/useWidthLock'
import { poolBatchState } from './ProxyPoolsTab'
import { RoutingPill, RoutingSheetHeading } from './RoutingQuietParts'
import { TrafficDimTabs } from './TrafficChartView'
import type { TrafficChartDimension } from './trafficChart'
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
  /** 首次快照是否已读完 */
  settled: boolean
  /** 操作反馈：就地显示在次级行右侧，不盖住列表 */
  feedback: { tone: string; text: string } | null
  heroOutletLabel: string
  heroOutletDelayMs: number | null
  totalRulesCount: number
  slotAssignments: SlotAssignmentInfo[]
  slotCapacity: number
  healthySlotCount: number
  healthyProfileCount: number
  topTab: RoutingTopTab
  topTabs: { value: RoutingTopTab; label: string; count: string }[]
  quickSection: QuickSection
  rulesKind: RulesKind
  browserSitesCount: number
  otherAppsCount: number
  ruleQuery: string
  refreshing: boolean
  trafficDim: TrafficChartDimension
  onChangeTrafficDim: (dim: TrafficChartDimension) => void
  onTestProfileDelay: (profileId?: string | null) => void | Promise<unknown>
  onUpdateProfileSubscription: (profileId?: string | null) => void | Promise<unknown>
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
  const ruleSearchRef = useRef<HTMLInputElement | null>(null)
  const batch = poolBatchState(busyKeys)
  const showRunning = useDelayedLoading(refreshing || batch.delayBusy)
  const showUpdateSpin = useDelayedLoading(batch.updateBusy)
  const updateLock = useWidthLock(showUpdateSpin)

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
    heroOutletDelayMs === null || heroOutletDelayMs < 200
      ? 'text-ink-3'
      : heroOutletDelayMs < 500
        ? 'text-warning'
        : 'text-danger'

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

  const menuItems = useMemo<QuietMenuItem[]>(() => {
    const items: QuietMenuItem[] = []
    if (topTab === 'rules') {
      items.push(
        {
          type: 'action',
          id: 'new-domain',
          label: '添加域名规则',
          icon: 'plus',
          onSelect: () => {
            props.onSelectTopTab('rules')
            props.onSelectRulesKind('domains')
            props.onOpenNewDomainForm()
          }
        },
        {
          type: 'action',
          id: 'new-app',
          label: '添加应用规则',
          icon: 'plus',
          onSelect: () => {
            props.onSelectTopTab('rules')
            props.onSelectRulesKind('apps')
            props.onOpenNewAppForm()
          }
        },
        { type: 'separator', id: 'sep-new' }
      )
    }
    items.push({
      type: 'action',
      id: 'refresh',
      label: refreshing ? '刷新中…' : '刷新节点池与连接',
      icon: 'refresh',
      disabled: refreshing,
      onSelect: () => void props.onRefreshAll()
    })
    if (topTab === 'pools') {
      items.push({
        type: 'action',
        id: 'delay-all',
        label: batch.delayLabel,
        icon: 'zap',
        disabled: batch.disabled || profiles.length === 0,
        onSelect: () => void props.onTestProfileDelay(null)
      })
    }
    if (effectivePrimaryGroup && topTab !== 'traffic') {
      items.push({
        type: 'action',
        id: 'delay-group',
        label: '测速当前主组',
        icon: 'zap',
        disabled: busyKeys.has('delay-test'),
        onSelect: () => void props.onTestCurrentGroupDelay()
      })
    }
    if (topTab === 'rules' && snapshot.connected && snapshot.hookMounted) {
      items.push({
        type: 'action',
        id: 'reload-all',
        label: '重载全部规则',
        icon: 'swap',
        disabled: busyKeys.has('reload-all'),
        onSelect: () => void props.onReloadAllProviders()
      })
    }
    items.push(
      { type: 'separator', id: 'sep-mode' },
      {
        type: 'radio-group',
        id: 'routing-mode',
        label: '配置模式',
        value: routingMode === 'multi' ? 'multi' : 'single',
        options: [
          { value: 'multi', label: '多配置' },
          { value: 'single', label: '单出口' }
        ],
        onChange: (value) => {
          if (busyKeys.has('mode-switch')) return
          void props.onSwitchRoutingMode(value === 'multi' ? 'multi' : 'single', effectivePrimaryGroup)
        }
      },
      { type: 'separator', id: 'sep-config' },
      { type: 'action', id: 'status', label: '总控配置与诊断', icon: 'sliders', onSelect: props.onOpenStatusPopover },
      {
        type: 'action',
        id: 'script',
        label: '脚本导入与接管',
        icon: 'terminal',
        onSelect: () => void props.onOpenScriptDrawer()
      }
    )
    if (topTab === 'traffic') {
      items.push(
        { type: 'separator', id: 'sep-traffic' },
        {
          type: 'action',
          id: 'traffic-copy',
          label: '复制流量优化报告',
          icon: 'copy',
          disabled: busyKeys.has('traffic-copy'),
          onSelect: () => void props.onExportTrafficReport(false, true)
        },
        {
          type: 'action',
          id: 'traffic-export',
          label: '导出流量优化报告',
          icon: 'download',
          disabled: busyKeys.has('traffic-export'),
          onSelect: () => void props.onExportTrafficReport(true, false)
        },
        {
          type: 'action',
          id: 'traffic-reset',
          label: '清空累计流量',
          icon: 'trash',
          danger: true,
          disabled: busyKeys.has('traffic-reset') || traffic.sampleCount === 0,
          onSelect: () => void props.onResetTrafficStats()
        }
      )
    }
    return items
  }, [
    batch.delayLabel,
    batch.disabled,
    busyKeys,
    effectivePrimaryGroup,
    profiles.length,
    props,
    refreshing,
    routingMode,
    snapshot.connected,
    snapshot.hookMounted,
    topTab,
    traffic.sampleCount
  ])

  const headControls =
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
          <span className="routing-hero-label min-w-0 truncate">{heroOutletLabel}</span>
          <span className={`min-w-[40px] flex-none text-right tabular-nums ${delayToneClass}`}>
            <RbCounter value={heroOutletDelayMs} suffix="ms" placeholder="--" throttleMs={350} />
          </span>
          <Icon name="chevron-down" size={12} className="flex-none text-ink-3" />
        </button>
      ) : selectableSubscriptions.length > 0 ? (
        <span className="flex min-w-0 items-center" title={defaultQuotaText || undefined}>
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
        <span className="routing-hero-label truncate text-ink-3">{snapshot.connected ? 'FlClash 已连' : '未连 FlClash'}</span>
      )
    ) : topTab === 'rules' ? (
      <>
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
          className="quiet-head-btn"
          aria-label={rulesKind === 'domains' ? '新建域名规则' : '新建应用规则'}
          onClick={rulesKind === 'domains' ? props.onOpenNewDomainForm : props.onOpenNewAppForm}
        >
          <Icon name="plus" size={14} />
          <span>新建</span>
        </RbSpecularButton>
      </>
    ) : topTab === 'pools' ? (
      profiles.length > 0 ? (
        <RbSpecularButton
          ref={updateLock.ref}
          style={updateLock.style}
          variant="ghost"
          size="md"
          className="quiet-head-btn"
          disabled={batch.disabled}
          title="拉取全部远程订阅最新节点与余量"
          onClick={() => void props.onUpdateProfileSubscription(null)}
        >
          {showUpdateSpin ? <RbStatusMark status="running" size={12} /> : <Icon name="refresh" size={14} />}
          <span>{showUpdateSpin ? '更新中…' : batch.updateLabel}</span>
        </RbSpecularButton>
      ) : null
    ) : (
      <RbSpecularButton
        variant="ghost"
        size="md"
        className="quiet-head-btn"
        disabled={busyKeys.has('traffic-rec')}
        aria-label={traffic.recording ? '暂停流量统计' : '继续流量统计'}
        onClick={() => void props.onToggleTrafficRecording()}
      >
        <Icon name={traffic.recording ? 'pause' : 'play'} size={14} />
        <span>{traffic.recording ? '暂停' : '继续'}</span>
      </RbSpecularButton>
    )

  const liveLeft =
    topTab === 'quick' ? (
      <SlidingTabs
        compact
        activeKey={quickSection}
        ariaLabel="快捷分类"
        className="routing-subtabs quiet-tabs"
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
        className="routing-subtabs quiet-tabs"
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
      <span className={`routing-pool-health${poolsWarn ? ' text-warning' : ''}`}>
        <RbCounter
          value={hasSlots ? healthySlotCount : healthyProfileCount}
          suffix={`/${hasSlots ? slotCapacity : profiles.length}`}
          throttleMs={250}
        />
        <span>{poolsStatusText}</span>
      </span>
    ) : (
      <TrafficDimTabs value={props.trafficDim} onChange={props.onChangeTrafficDim} />
    )

  return (
    <div className="routing-head flex-none flex flex-col">
      <div data-fx-fixed="true" className="routing-tabs-row dhl-page-toolbar calm-head routing-head-row">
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

        <div className="calm-head-end">
          <div ref={heroRef} className="routing-head-hero">
            <div data-fx-row="item" className="routing-head-readout">
              {headControls}
            </div>
          </div>
          {showRunning ? <RbStatusMark status="running" size={12} /> : null}
          <QuietMoreMenu
            variant="toolbar"
            className="quiet-head-btn routing-page-more"
            ariaLabel="更多操作"
            items={menuItems}
          />
        </div>
      </div>

      <div data-fx-fixed="true" className="routing-live">
        <div className="routing-live-left">{liveLeft}</div>

        <div className="routing-live-right">
          {props.feedback ? (
            <span className={`routing-feedback is-${props.feedback.tone} flex min-w-0 items-center`} role="status">
              <span className="routing-feedback-dot" aria-hidden="true" />
              <span className="min-w-0 truncate" title={props.feedback.text}>{props.feedback.text}</span>
            </span>
          ) : profiles.length > 0 ? (
            <button
              type="button"
              className="dhl-live-trigger routing-default-trigger"
              disabled={busyKeys.has('mode-switch')}
              aria-label="选择全局默认出口"
              title={defaultQuotaText || undefined}
              onClick={openDefaultPicker}
            >
              <span className="text-ink-3">默认</span>
              <span className="min-w-0 truncate">{defaultShortLabel}</span>
              <Icon name="chevron-down" size={11} className="flex-none opacity-65" />
            </button>
          ) : (
            <span className="min-w-0 truncate text-ctrl text-ink-2" title={defaultQuotaText || undefined}>
              {!props.settled ? '读取中…' : snapshot.connected ? effectivePrimaryGroup || '已连接' : '未连接'}
            </span>
          )}

          {statusPill && !props.feedback ? (
            <button
              type="button"
              className={`routing-status-pill is-${statusPill.severity}`}
              aria-expanded={statusPopoverOpen}
              aria-label={`查看分流状态提醒：${statusPill.label}`}
              onClick={props.onToggleStatusPopover}
            >
              {statusPill.label}
            </button>
          ) : null}
        </div>
      </div>
    </div>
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
