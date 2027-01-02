/**
 * FlClash / Mihomo 代理出口可视化管理与快捷切换面板（容器总装入口）。
 *
 * 状态与 IPC 已抽离至 useFlClashRouting.ts，视图区块拆分为独立子组件。
 * 页头两行之下是唯一滚动区；状态总控、脚本导入、规则编辑、应用子域名 4 个侧板以 overlay 形式覆盖滚动区（QuietPreviewLayout），
 * 出口级联选择器（z-40）压在一切之上。本文件保持原有导出名称与 Props 签名。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useDirectionalStagger, useDirectionalTabDir } from '@/components/DirectionalPane'
import OverlayScrollbarRail from '@/components/OverlayScrollbar'
import { QuietPreviewLayout } from '@/components/quiet/QuietPreviewLayout'
import '@/components/quiet/quiet-calm.css'
import { RbGradualBlur } from '@/components/rb'
import { useEscapeLayer } from '@/lib/escapeLayers'
import { AppDomainsSheet } from './AppDomainsSheet'
import { OutletCascadeSheet } from './OutletCascadePicker'
import { ProxyPoolsTab } from './ProxyPoolsTab'
import { QuickRoutingTab } from './QuickRoutingTab'
import { RoutingListSkeleton } from './RoutingQuietParts'
import { RoutingHeaderAndModals, RoutingStatusSheet } from './RoutingHeaderAndModals'
import { RuleEditorModal } from './RuleEditorModal'
import { RulesManagementTab } from './RulesManagementTab'
import { ScriptImportDrawer } from './ScriptImportDrawer'
import { TrafficChartView } from './TrafficChartView'
import type { QuickSection, RoutingTopTab, RulesKind } from './routingPanelTypes'
import { useFlClashRouting } from './useFlClashRouting'
import './routing.css'

const ROUTING_TOP_TAB_ORDER = ['quick', 'rules', 'pools', 'traffic'] as const
const ROUTING_QUICK_SECTION_ORDER = ['sites', 'apps'] as const
const ROUTING_RULES_KIND_ORDER = ['domains', 'apps'] as const

export interface FlClashRoutingPanelProps {
  active?: boolean
}

type OverlayKind = 'editor' | 'script' | 'status' | 'app' | null

export function FlClashRoutingPanel({ active = true }: FlClashRoutingPanelProps) {
  const vm = useFlClashRouting(active)
  const panelRef = useRef<HTMLElement | null>(null)
  const [appPreviewName, setAppPreviewName] = useState<string | null>(null)
  const topTabDir = useDirectionalTabDir(vm.topTab, ROUTING_TOP_TAB_ORDER)
  const quickSectionDir = useDirectionalTabDir(vm.quickSection, ROUTING_QUICK_SECTION_ORDER)
  const rulesKindDir = useDirectionalTabDir(vm.rulesKind, ROUTING_RULES_KIND_ORDER)
  const prevTopTabRef = useRef(vm.topTab)
  const topTabChanged = prevTopTabRef.current !== vm.topTab
  prevTopTabRef.current = vm.topTab
  const scrollStageKey =
    vm.topTab === 'quick'
      ? `quick:${vm.quickSection}`
      : vm.topTab === 'rules'
        ? `rules:${vm.rulesKind}`
        : vm.topTab
  const scrollStageDir = topTabChanged
    ? topTabDir
    : vm.topTab === 'quick'
      ? quickSectionDir
      : vm.topTab === 'rules'
        ? rulesKindDir
        : topTabDir

  useDirectionalStagger(vm.scrollRef, {
    activeKey: scrollStageKey,
    dir: scrollStageDir,
    reducedMotion: vm.motionReduced,
    startWave: topTabChanged ? 1 : 0,
    animateOnMount: true,
    replayWhenReady: true
  })

  const editorOpen = vm.domainFormOpen || vm.appFormOpen
  const previewApp =
    appPreviewName && vm.topTab === 'quick' && vm.quickSection === 'apps'
      ? vm.otherApps.find((a) => a.processName === appPreviewName && a.domains.length > 0) ?? null
      : null
  const overlayKind: OverlayKind = editorOpen
    ? 'editor'
    : vm.scriptDrawerOpen
      ? 'script'
      : vm.statusPopoverOpen
        ? 'status'
        : previewApp
          ? 'app'
          : null

  const {
    setDomainFormOpen,
    setAppFormOpen,
    setStatusPopoverOpen,
    setScriptDrawerOpen,
    openScriptDrawer,
    setTopTab,
    setQuickSection,
    setRulesKind,
    refreshSnapshot,
    setRuleQuery
  } = vm

  const handleRetryQuick = useCallback(() => {
    void refreshSnapshot(false)
  }, [refreshSnapshot])

  const handleClearRuleQuery = useCallback(() => {
    setRuleQuery('')
  }, [setRuleQuery])

  const closeAllOverlays = useCallback(() => {
    setDomainFormOpen(false)
    setAppFormOpen(false)
    setScriptDrawerOpen(false)
    setStatusPopoverOpen(false)
    setAppPreviewName(null)
  }, [setDomainFormOpen, setAppFormOpen, setScriptDrawerOpen, setStatusPopoverOpen])

  const handleToggleStatusPopover = useCallback(() => {
    if (overlayKind === 'status') {
      setStatusPopoverOpen(false)
      return
    }
    closeAllOverlays()
    setStatusPopoverOpen(true)
  }, [overlayKind, closeAllOverlays, setStatusPopoverOpen])

  const handleOpenStatusPopover = useCallback(() => {
    closeAllOverlays()
    setStatusPopoverOpen(true)
  }, [closeAllOverlays, setStatusPopoverOpen])

  const handleOpenScriptDrawer = useCallback(() => {
    setDomainFormOpen(false)
    setAppFormOpen(false)
    setAppPreviewName(null)
    void openScriptDrawer()
  }, [setDomainFormOpen, setAppFormOpen, openScriptDrawer])

  const handleOpenAppPreview = useCallback(
    (name: string | null) => {
      if (name) {
        setDomainFormOpen(false)
        setAppFormOpen(false)
        setScriptDrawerOpen(false)
        setStatusPopoverOpen(false)
      }
      setAppPreviewName(name)
    },
    [setDomainFormOpen, setAppFormOpen, setScriptDrawerOpen, setStatusPopoverOpen]
  )

  const handleSelectTopTab = useCallback(
    (tab: RoutingTopTab) => {
      closeAllOverlays()
      setTopTab(tab)
    },
    [closeAllOverlays, setTopTab]
  )

  const handleSelectQuickSection = useCallback(
    (section: QuickSection) => {
      closeAllOverlays()
      setQuickSection(section)
    },
    [closeAllOverlays, setQuickSection]
  )

  const handleSelectRulesKind = useCallback(
    (kind: RulesKind) => {
      closeAllOverlays()
      setRulesKind(kind)
    },
    [closeAllOverlays, setRulesKind]
  )

  // 打开规则编辑时收起其它侧板，保证同一时刻只有一层 overlay
  useEffect(() => {
    if (!editorOpen) return
    setStatusPopoverOpen(false)
    setScriptDrawerOpen(false)
    setAppPreviewName(null)
  }, [editorOpen, setStatusPopoverOpen, setScriptDrawerOpen])

  useEffect(() => {
    if (!active) setAppPreviewName(null)
  }, [active])

  useEffect(() => {
    vm.scrollRef.current?.scrollTo({ top: 0 })
  }, [vm.topTab, vm.quickSection, vm.rulesKind, vm.scrollRef])

  useEscapeLayer(overlayKind === 'app' && !vm.pickerState, () => setAppPreviewName(null))

  // 侧板收起后焦点若落空（含流量页/空态无列表节点），交还面板内合理控件，保证键盘与 Esc 不断
  const prevOverlayRef = useRef<OverlayKind>(null)
  useEffect(() => {
    const prev = prevOverlayRef.current
    prevOverlayRef.current = overlayKind
    if (!prev || overlayKind) return
    const restore = () => {
      const panel = panelRef.current
      if (!panel) return
      const activeEl = document.activeElement
      const lost =
        !activeEl ||
        activeEl === document.body ||
        activeEl === document.documentElement ||
        !activeEl.isConnected
      const inPane = Boolean(activeEl?.closest?.('.quiet-pv-pane'))
      if (!lost && !inPane) return
      const listRoot = panel.querySelector<HTMLElement>('.routing-scroll-area [data-quiet-focus-root]')
      if (listRoot && !listRoot.closest('[inert]')) {
        listRoot.focus({ preventScroll: true })
        return
      }
      const scrollBtn = panel.querySelector<HTMLElement>('.routing-scroll-area button:not(:disabled)')
      if (scrollBtn && !scrollBtn.closest('[inert]')) {
        scrollBtn.focus({ preventScroll: true })
        return
      }
      const activeTab = panel.querySelector<HTMLElement>('.routing-tab[aria-selected="true"]')
      if (activeTab) {
        activeTab.focus({ preventScroll: true })
        return
      }
      panel.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    }
    const raf = requestAnimationFrame(restore)
    const timer = setTimeout(restore, 0)
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(timer)
    }
  }, [overlayKind])

  const listBlocked = overlayKind !== null || Boolean(vm.pickerState)

  const overlayStatus = overlayKind && vm.feedback ? vm.feedback.text : null

  const closeEditor = () => {
    vm.setDomainFormOpen(false)
    vm.setAppFormOpen(false)
  }

  const overlayNode =
    overlayKind === 'editor' ? (
      <RuleEditorModal
        open
        mode={vm.domainFormOpen ? 'domain' : 'app'}
        suspended={Boolean(vm.pickerState)}
        profiles={vm.profiles}
        presets={vm.snapshot.presets}
        targetSelectOptions={vm.targetSelectOptions}
        selectableActiveProcesses={vm.selectableActiveProcesses}
        domainDraft={vm.domainDraft}
        setDomainDraft={vm.setDomainDraft}
        appDraft={vm.appDraft}
        setAppDraft={vm.setAppDraft}
        submitting={vm.domainFormOpen ? vm.hasBusyPrefix('save-dom:') : vm.hasBusyPrefix('save-app:')}
        statusText={overlayStatus}
        onClose={closeEditor}
        onOpenOutletPicker={vm.openOutletPicker}
        onApplyPresetToDraft={vm.applyPresetToDraft}
        onSubmitDomainForm={vm.submitDomainForm}
        onSubmitAppForm={vm.submitAppForm}
      />
    ) : overlayKind === 'script' ? (
      <ScriptImportDrawer
        open
        scriptBusy={vm.scriptBusy}
        scriptError={vm.scriptError}
        scriptPreview={vm.scriptPreview}
        copyScriptBusy={vm.busyKeys.has('copy-script')}
        statusText={overlayStatus}
        onClose={() => vm.setScriptDrawerOpen(false)}
        onRetryPreview={vm.loadScriptPreview}
        onInstallUniversalScript={vm.installUniversalScript}
        onCopyUniversalScript={vm.copyUniversalScript}
        onApplyScriptHook={vm.applyScriptHook}
        onRestoreScriptBackup={vm.restoreScriptBackup}
      />
    ) : overlayKind === 'status' ? (
      <RoutingStatusSheet
        snapshot={vm.snapshot}
        profiles={vm.profiles}
        health={vm.health}
        statusPill={vm.statusPill}
        effectivePrimaryGroup={vm.effectivePrimaryGroup}
        loading={vm.loading}
        scriptBusy={vm.scriptBusy}
        busyKeys={vm.busyKeys}
        statusText={overlayStatus}
        onClose={() => vm.setStatusPopoverOpen(false)}
        onRefreshSnapshot={vm.refreshSnapshot}
        onOpenOutletPicker={vm.openOutletPicker}
        onInstallUniversalScript={vm.installUniversalScript}
        onCopyUniversalScript={vm.copyUniversalScript}
        onTestCurrentGroupDelay={vm.testCurrentGroupDelay}
        onClearRequestErrors={vm.clearRequestErrors}
        onMigrateOutletRules={vm.migrateOutletRules}
        onMigrateTargetRules={vm.migrateTargetRules}
        onToggleProfileMuted={vm.toggleProfileMuted}
        onOpenHubConfigDir={vm.openHubConfigDir}
        onCopyHubConfigYaml={vm.copyHubConfigYaml}
        onReloadAllProviders={vm.reloadAllProviders}
        onOpenScriptDrawer={handleOpenScriptDrawer}
      />
    ) : overlayKind === 'app' && previewApp ? (
      <AppDomainsSheet
        app={previewApp}
        profiles={vm.profiles}
        targetSelectOptions={vm.targetSelectOptions}
        busyKeys={vm.busyKeys}
        statusText={overlayStatus}
        onClose={() => setAppPreviewName(null)}
        onOpenOutletPicker={vm.openOutletPicker}
        onQuickAssignDomainByHost={vm.quickAssignDomainByHost}
      />
    ) : null

  return (
    <section
      ref={panelRef}
      data-dhl-part="routing-panel"
      className="routing-panel quiet-calm relative flex flex-1 min-h-0 h-full flex-col gap-1 min-w-0 overflow-hidden text-ink"
      aria-label="FlClash 分流管理"
    >
      <RoutingHeaderAndModals
        motionReduced={vm.motionReduced}
        snapshot={vm.snapshot}
        traffic={vm.traffic}
        profiles={vm.profiles}
        statusPill={vm.statusPill}
        routingMode={vm.routingMode}
        effectivePrimaryGroup={vm.effectivePrimaryGroup}
        selectableSubscriptions={vm.selectableSubscriptions}
        primarySelectOptions={vm.primarySelectOptions}
        defaultOutletSpec={vm.defaultOutletSpec}
        defaultQuotaText={vm.defaultQuotaText}
        heroOutletLabel={vm.heroOutletLabel}
        heroOutletDelayMs={vm.heroOutletDelayMs}
        totalRulesCount={vm.totalRulesCount}
        slotAssignments={vm.slotAssignments}
        slotCapacity={vm.slotCapacity}
        healthySlotCount={vm.healthySlotCount}
        healthyProfileCount={vm.healthyProfileCount}
        topTab={vm.topTab}
        topTabs={vm.topTabs}
        quickSection={vm.quickSection}
        rulesKind={vm.rulesKind}
        browserSitesCount={vm.browserSites.length}
        otherAppsCount={vm.otherApps.length}
        ruleQuery={vm.ruleQuery}
        refreshing={vm.refreshing}
        trafficDim={vm.trafficDim}
        onChangeTrafficDim={vm.setTrafficDim}
        onTestProfileDelay={vm.testProfileDelay}
        onUpdateProfileSubscription={vm.updateProfileSubscription}
        busyKeys={vm.busyKeys}
        statusPopoverOpen={vm.statusPopoverOpen}
        topTabDir={topTabDir}
        onSelectTopTab={handleSelectTopTab}
        onSelectQuickSection={handleSelectQuickSection}
        onSelectRulesKind={handleSelectRulesKind}
        onChangeRuleQuery={vm.setRuleQuery}
        onToggleStatusPopover={handleToggleStatusPopover}
        onOpenStatusPopover={handleOpenStatusPopover}
        onCloseScriptDrawer={() => vm.setScriptDrawerOpen(false)}
        onSwitchRoutingMode={vm.switchRoutingMode}
        onSetDefaultOutlet={vm.setDefaultOutlet}
        onOpenOutletPicker={vm.openOutletPicker}
        onRefreshAll={vm.refreshAll}
        onToggleTrafficRecording={vm.toggleTrafficRecording}
        onResetTrafficStats={vm.resetTrafficStats}
        onExportTrafficReport={vm.exportTrafficReport}
        onOpenNewDomainForm={vm.openNewDomainForm}
        onOpenNewAppForm={vm.openNewAppForm}
        onTestCurrentGroupDelay={vm.testCurrentGroupDelay}
        onReloadAllProviders={vm.reloadAllProviders}
        onOpenScriptDrawer={handleOpenScriptDrawer}
      />

      <QuietPreviewLayout
        mode="overlay"
        open={overlayKind !== null}
        reducedMotion={vm.motionReduced}
        className="routing-overlay-layout"
        dataAttrs={{ 'data-dhl-part': 'routing-overlay', 'data-overlay-kind': overlayKind ?? undefined }}
        preview={
          overlayNode ? (
            <div
              className="flex flex-1 min-h-0 flex-col overflow-hidden"
              inert={vm.pickerState ? true : undefined}
            >
              {overlayNode}
            </div>
          ) : null
        }
        list={
          <div
            className="flex flex-1 min-h-0 flex-col overflow-hidden"
            inert={listBlocked ? true : undefined}
            aria-hidden={listBlocked ? true : undefined}
          >
            {/* 唯一滚动内容区：所有列表统一在此顺滑滚动，绝无双滚动条或截断 */}
            <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden">
              <div
                ref={vm.scrollRef}
                className={`routing-scroll-area flex flex-1 min-h-0 flex-col overflow-x-hidden ${
                  vm.topTab === 'traffic' ? 'is-traffic-view overflow-hidden' : 'dhl-overlay-scroll-hide overflow-y-auto scroll-y'
                }`}
              >
                {!vm.snapshotSettled && (vm.topTab === 'rules' || vm.topTab === 'pools') ? (
                  <RoutingListSkeleton rows={5} />
                ) : vm.topTab === 'quick' ? (
                  <QuickRoutingTab
                    quickSection={vm.quickSection}
                    browserSites={vm.browserSites}
                    otherApps={vm.otherApps}
                    profiles={vm.profiles}
                    quickTargets={vm.quickTargets}
                    targetSelectOptions={vm.targetSelectOptions}
                    busyKeys={vm.busyKeys}
                    connected={vm.snapshot.connected}
                    loading={vm.loading || !vm.snapshotSettled}
                    errorText={vm.snapshot.error}
                    appPreviewName={previewApp?.processName ?? null}
                    listDisabled={listBlocked}
                    onRetry={handleRetryQuick}
                    onOpenAppPreview={handleOpenAppPreview}
                    scrollRef={vm.scrollRef}
                    onOpenOutletPicker={vm.openOutletPicker}
                    onQuickAssignDomain={vm.quickAssignDomain}
                    onQuickAssignDomainByHost={vm.quickAssignDomainByHost}
                    onQuickAssignApp={vm.quickAssignApp}
                  />
                ) : vm.topTab === 'rules' ? (
                  <RulesManagementTab
                    rulesKind={vm.rulesKind}
                    snapshot={vm.snapshot}
                    profiles={vm.profiles}
                    validGroupNames={vm.validGroupNames}
                    targetSelectOptions={vm.targetSelectOptions}
                    ruleQuery={vm.ruleQuery}
                    domainOverlaps={vm.domainOverlaps}
                    filteredDomainRules={vm.filteredDomainRules}
                    filteredAppRules={vm.filteredAppRules}
                    busyKeys={vm.busyKeys}
                    listDisabled={listBlocked}
                    onOpenOutletPicker={vm.openOutletPicker}
                    onSaveDomainRule={vm.saveDomainRule}
                    onEditDomainRule={vm.editDomainRule}
                    onRemoveDomainRule={vm.removeDomainRule}
                    onSaveAppRule={vm.saveAppRule}
                    onEditAppRule={vm.editAppRule}
                    onRemoveAppRule={vm.removeAppRule}
                    onOpenNewDomainForm={vm.openNewDomainForm}
                    onOpenNewAppForm={vm.openNewAppForm}
                    onClearRuleQuery={handleClearRuleQuery}
                    scrollRef={vm.scrollRef}
                  />
                ) : vm.topTab === 'pools' ? (
                  <ProxyPoolsTab
                    profiles={vm.profiles}
                    slotAssignments={vm.slotAssignments}
                    slotCapacity={vm.slotCapacity}
                    defaultOutletSpec={vm.defaultOutletSpec}
                    busyKeys={vm.busyKeys}
                    listDisabled={listBlocked}
                    onToggleProfileMuted={vm.toggleProfileMuted}
                    onSetDefaultOutlet={vm.setDefaultOutlet}
                    onOpenProfilePicker={(prof) =>
                      vm.openOutletPicker({
                        title: vm.routingMode === 'single' ? '选择当前主出口节点' : '选择全局默认出口',
                        current: vm.defaultOutletSpec,
                        initialProfileId: prof.profileId,
                        allowDefault: false,
                        allowDirect: true,
                        allowReject: false,
                        onSelect: (chosen) => void vm.setDefaultOutlet(chosen)
                      })
                    }
                    onRefresh={() => void vm.refreshAll()}
                  />
                ) : (
                  <TrafficChartView
                    traffic={vm.traffic}
                    trafficDim={vm.trafficDim}
                    activeDownloads={vm.liveActiveDownloads}
                    currentDownloadBps={vm.liveDownloadBps}
                    peakDownloadBps={vm.peakDownloadBps}
                    motionReduced={vm.motionReduced}
                    recordingBusy={vm.busyKeys.has('traffic-rec')}
                    onToggleRecording={() => void vm.toggleTrafficRecording()}
                  />
                )}
              </div>
              {vm.topTab !== 'traffic' ? <OverlayScrollbarRail scrollRef={vm.scrollRef} compact /> : null}
            </div>
            {vm.topTab !== 'traffic' ? <RbGradualBlur scrollRef={vm.scrollRef} /> : null}
          </div>
        }
      />

      {/* 面板内底部轻量反馈条（不弹出独立 Toast 遮挡灵动岛）；侧板打开时反馈改进侧板底栏 */}
      {vm.feedback && !overlayKind ? (
        <div
          data-fx-ignore="true"
          className={`routing-feedback is-${vm.feedback.tone} pointer-events-none absolute left-2 right-2 bottom-2 z-30 flex items-center`}
          role="status"
        >
          <span className="routing-feedback-dot" aria-hidden="true" />
          <span className="min-w-0 truncate">{vm.feedback.text}</span>
        </div>
      ) : null}

      <OutletCascadeSheet
        open={Boolean(vm.pickerState)}
        title={vm.pickerState?.title ?? '选择出口'}
        current={vm.pickerState?.current ?? null}
        initialProfileId={vm.pickerState?.initialProfileId ?? null}
        profiles={vm.profiles}
        busyKeys={vm.busyKeys}
        motionReduced={vm.motionReduced}
        allowDefault={vm.pickerState?.allowDefault ?? true}
        allowDirect={vm.pickerState?.allowDirect ?? true}
        allowReject={vm.pickerState?.allowReject ?? true}
        onTestProfileDelay={vm.testProfileDelay}
        onUpdateProfileSubscription={vm.updateProfileSubscription}
        onSelect={(chosen) => {
          vm.pickerState?.onSelect(chosen)
          vm.setPickerState((prev) => (prev ? { ...prev, current: chosen } : prev))
        }}
        onClose={() => vm.setPickerState(null)}
      />
    </section>
  )
}

export default FlClashRoutingPanel
