/**
 * FlClash 分流面板顶栏（模式切换、默认出口、合并状态胶囊、4 视图标签）与状态/总控配置浮层。
 *
 * 注意：返回 React Fragment（不额外包一层 div），确保 .routing-sticky-header 与
 * .routing-status-popover 继续作为 .routing-panel 的直接子元素，不破坏 gap 与绝对定位。
 */
import { useRef, useState } from 'react'
import Icon from '@/components/Icon'
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect'
import { UiButton } from '@/components/UiButton'
import { GlassLens } from '@/components/liquid-glass'
import { OutletTriggerButton } from './OutletCascadePicker'
import {
  formatErrorClock,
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
import type {
  FlClashProfileCatalogItem,
  FlClashSnapshot,
  FlClashTrafficSnapshot,
  RouteOutletSpec,
  RoutingHealthSnapshot,
  RoutingMode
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
    statusPopoverOpen
  } = props

  const modeSegRef = useRef<HTMLDivElement | null>(null)
  const topTabsSegRef = useRef<HTMLDivElement | null>(null)
  const [expandedErrorsInPopover, setExpandedErrorsInPopover] = useState(true)

  return (
    <>
      {/* 精简分层双行顶栏：Row 1 主视图 28px + Row 2 轻出口条 24px（总高 56px，主次分明） */}
      <div className="routing-sticky-header flex-none flex flex-col gap-1">
        {/* 第 1 行：4 视图分段 + 上下文紧凑切换 + 刷新 */}
        <div className="routing-tabs-row dhl-page-toolbar justify-between min-w-0">
          <div
            ref={topTabsSegRef}
            className="routing-tabs seg dhl-seg dhl-seg-md has-thumb relative flex-none inline-flex items-center"
            role="tablist"
            aria-label="分流视图"
          >
            <GlassLens
              containerRef={topTabsSegRef}
              activeKey={topTab}
              activeSelector=".routing-tab.is-on"
              radius="var(--r-inner, 6px)"
              disabled={motionReduced}
            />
            {topTabs.map((tab) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                className={`routing-tab seg-item relative z-[1] gap-1 whitespace-nowrap${
                  topTab === tab.value ? ' is-on is-active' : ''
                }`}
                data-tab={tab.value}
                aria-selected={topTab === tab.value}
                onClick={() => props.onSelectTopTab(tab.value)}
              >
                <span>{tab.label}</span>
                {tab.count ? (
                  <span className="font-mono text-[10px] tabular-nums text-ink-3">
                    {tab.count}
                  </span>
                ) : null}
              </button>
            ))}
          </div>

          <div className="flex flex-none items-center gap-1">
            {topTab === 'quick' ? (
              <>
                <UiButton
                  variant="secondary"
                  size="sm"
                  pill
                  active={quickSection === 'sites'}
                  onClick={() => props.onSelectQuickSection('sites')}
                >
                  网站 <span className="font-mono tabular-nums">{browserSitesCount}</span>
                </UiButton>
                <UiButton
                  variant="secondary"
                  size="sm"
                  pill
                  active={quickSection === 'apps'}
                  onClick={() => props.onSelectQuickSection('apps')}
                >
                  应用 <span className="font-mono tabular-nums">{otherAppsCount}</span>
                </UiButton>
              </>
            ) : topTab === 'rules' ? (
              <>
                <UiButton
                  variant="secondary"
                  size="sm"
                  pill
                  active={rulesKind === 'domains'}
                  onClick={() => props.onSelectRulesKind('domains')}
                >
                  域名 <span className="font-mono tabular-nums">{snapshot.config.domainRules.length}</span>
                </UiButton>
                <UiButton
                  variant="secondary"
                  size="sm"
                  pill
                  active={rulesKind === 'apps'}
                  onClick={() => props.onSelectRulesKind('apps')}
                >
                  应用 <span className="font-mono tabular-nums">{snapshot.config.appRules.length}</span>
                </UiButton>
              </>
            ) : topTab === 'pools' ? (
              <UiButton
                variant="secondary"
                size="md"
                leadingIcon={<Icon name="sliders" size={12} />}
                onClick={() => {
                  props.onCloseScriptDrawer()
                  props.onOpenStatusPopover()
                }}
              >
                <span>总控配置</span>
              </UiButton>
            ) : (
              <>
                <UiButton
                  variant={traffic.recording ? 'secondary' : 'primary'}
                  size="sm"
                  className={traffic.recording ? '!bg-warning-weak !text-warning !border-warning/30' : ''}
                  leadingIcon={<Icon name={traffic.recording ? 'pause' : 'play'} size={10} />}
                  disabled={busyKeys.has('traffic-rec')}
                  onClick={() => void props.onToggleTrafficRecording()}
                >
                  <span>{traffic.recording ? '暂停' : '统计'}</span>
                </UiButton>
                <UiButton
                  variant="ghost"
                  size="sm"
                  iconOnly
                  className="routing-icon-btn"
                  disabled={busyKeys.has('traffic-reset') || traffic.sampleCount === 0}
                  aria-label="清空累计流量"
                  onClick={() => void props.onResetTrafficStats()}
                >
                  <Icon name="trash" size={12} />
                </UiButton>
                <UiButton
                  variant="ghost"
                  size="sm"
                  iconOnly
                  className="routing-icon-btn"
                  disabled={busyKeys.has('traffic-copy')}
                  aria-label="复制流量优化报告"
                  onClick={() => void props.onExportTrafficReport(false, true)}
                >
                  <Icon name="copy" size={12} />
                </UiButton>
                <UiButton
                  variant="ghost"
                  size="sm"
                  iconOnly
                  className="routing-icon-btn"
                  disabled={busyKeys.has('traffic-export')}
                  aria-label="导出流量优化报告"
                  onClick={() => void props.onExportTrafficReport(true, false)}
                >
                  <Icon name="download" size={12} />
                </UiButton>
              </>
            )}

            <UiButton
              variant="secondary"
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
                stroke={1.85}
                className={refreshing ? (motionReduced ? '' : 'routing-spin') : ''}
              />
            </UiButton>
          </div>
        </div>

        {/* 第 2 行：轻量 24px 出口条（单出口/多配置 + 默认出口 + 合并状态/配额小标签） */}
        <div className="routing-mode-bar flex h-6 min-h-6 flex-none items-center justify-between gap-1.5 min-w-0">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <div
              ref={modeSegRef}
              className="routing-mode-seg seg dhl-seg dhl-seg-sm has-thumb relative flex-none inline-flex items-center"
              role="group"
              aria-label="分流模式"
            >
              <GlassLens
                containerRef={modeSegRef}
                activeKey={routingMode}
                activeSelector=".routing-mode-btn.is-on"
                radius="var(--r-inner, 6px)"
                disabled={motionReduced}
              />
              <button
                type="button"
                className={`routing-mode-btn seg-item relative z-[1] whitespace-nowrap${
                  routingMode === 'single' ? ' is-on is-active' : ''
                }`}
                disabled={busyKeys.has('mode-switch')}
                aria-pressed={routingMode === 'single'}
                onClick={() => void props.onSwitchRoutingMode('single', effectivePrimaryGroup)}
              >
                单出口
              </button>
              <button
                type="button"
                className={`routing-mode-btn seg-item relative z-[1] whitespace-nowrap${
                  routingMode === 'multi' ? ' is-on is-active' : ''
                }`}
                disabled={busyKeys.has('mode-switch')}
                aria-pressed={routingMode === 'multi'}
                onClick={() => void props.onSwitchRoutingMode('multi', effectivePrimaryGroup)}
              >
                多配置
              </button>
            </div>

            {profiles.length > 0 ? (
              <OutletTriggerButton
                outlet={defaultOutletSpec}
                fallbackTarget={snapshot.defaultResolvedNode ?? effectivePrimaryGroup}
                profiles={profiles}
                compact
                maxWidthClass="max-w-[164px]"
                disabled={busyKeys.has('mode-switch')}
                ariaLabel="选择全局默认出口"
                onClick={() =>
                  props.onOpenOutletPicker({
                    title: '选择全局默认出口',
                    current: defaultOutletSpec,
                    allowDefault: false,
                    allowDirect: true,
                    allowReject: false,
                    onSelect: (chosen) => void props.onSetDefaultOutlet(chosen)
                  })
                }
              />
            ) : selectableSubscriptions.length > 0 ? (
              <ThemedSelect
                value={effectivePrimaryGroup}
                options={primarySelectOptions}
                size="xs"
                className="min-w-[76px] max-w-[144px]"
                disabled={busyKeys.has('mode-switch') || primarySelectOptions.length === 0}
                placeholder="选择主订阅"
                ariaLabel="选择主订阅"
                onChange={(val) => {
                  const chosen = String(val || '').trim()
                  if (chosen) void props.onSwitchRoutingMode(routingMode, chosen)
                }}
              />
            ) : (
              <span className="truncate text-[11px] font-medium text-ink-2">
                {snapshot.connected ? 'FlClash 已连' : '未连 FlClash'}
              </span>
            )}
          </div>

          <div className="flex flex-none items-center gap-1.5">
            {statusPill ? (
              <button
                type="button"
                className={`routing-status-pill is-${statusPill.severity} inline-flex h-6 flex-none items-center gap-1 rounded-full px-2 text-[10.5px] font-semibold whitespace-nowrap transition-opacity hover:opacity-90 cursor-pointer`}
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
            ) : defaultQuotaText ? (
              <span className="inline-flex h-5 max-w-[140px] flex-none items-center truncate rounded-badge bg-[var(--glass-chip-bg)] px-1.5 font-mono text-[10px] tabular-nums text-ink-3">
                {defaultQuotaText}
              </span>
            ) : null}
          </div>
        </div>

        {/* 规则视图单行筛选与添加条 */}
        {topTab === 'rules' ? (
          <div className="routing-toolbar flex items-center gap-2">
            <div className="routing-search-box lg-glass-input flex-1 min-w-0 inline-flex items-center gap-1.5 h-7 px-2 rounded-control text-ink-2">
              <Icon name="search" size={12} />
              <input
                value={ruleQuery}
                onChange={(e) => props.onChangeRuleQuery(e.target.value)}
                type="search"
                className="w-full min-w-0 bg-transparent border-0 text-[11.5px] text-ink placeholder:text-ink-3 focus:outline-none"
                placeholder={rulesKind === 'domains' ? '筛选域名或出口…' : '筛选进程或出口…'}
                aria-label="筛选规则"
              />
            </div>
            <UiButton
              variant="secondary"
              size="md"
              leadingIcon={<Icon name="plus" size={12} />}
              onClick={rulesKind === 'domains' ? props.onOpenNewDomainForm : props.onOpenNewAppForm}
            >
              <span>添加</span>
            </UiButton>
          </div>
        ) : null}
      </div>

      {/* 面板内合并状态与总控配置浮层 */}
      {statusPopoverOpen ? (
        <div
          className="routing-status-popover absolute inset-x-0 top-[60px] z-30 flex max-h-[320px] flex-col gap-2 overflow-y-auto scroll-y rounded-card p-3"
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
                    className="lg-glass-card flex flex-col gap-1.5 rounded-control p-2.5"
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
                          <span className="min-w-0 truncate text-[11.5px] font-semibold text-ink">
                            {issue.title}
                          </span>
                        </div>
                        {issue.detail ? (
                          <span className="pl-3 text-[10.5px] text-ink-3 break-words">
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
                      <div className="flex max-h-[96px] flex-col gap-0.5 overflow-y-auto scroll-y rounded-inner bg-[var(--glass-chip-bg)] p-1.5 font-mono text-[10px]">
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
          <div className="lg-glass-card flex flex-col gap-1.5 rounded-control p-2.5">
            <div className="text-[11px] font-semibold text-ink">固定总控配置</div>
            <p className="m-0 text-[10.5px] leading-snug text-ink-3">
              在 FlClash 导入该配置并绑定通用脚本，以后增删订阅无需切配置也不会掉接管。
            </p>
            {snapshot.hubConfigPath ? (
              <div className="truncate rounded-inner bg-[var(--glass-chip-bg)] px-2 py-1 font-mono text-[10px] text-ink-2">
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
