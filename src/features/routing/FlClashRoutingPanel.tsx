/**
 * FlClash / Mihomo 代理出口可视化管理与快捷切换面板（容器总装入口）。
 *
 * 状态与 IPC 已抽离至 useFlClashRouting.ts，视图区块拆分为独立子组件，
 * 本文件保持原有导出名称、Props 签名与 100% 向后兼容行为。
 */
import { useRef } from 'react'
import { useDirectionalStagger, useDirectionalTabDir } from '@/components/DirectionalPane'
import { RbGradualBlur } from '@/components/rb'
import { OutletCascadeSheet } from './OutletCascadePicker'
import { ProxyPoolsTab } from './ProxyPoolsTab'
import { QuickRoutingTab } from './QuickRoutingTab'
import { RoutingHeaderAndModals } from './RoutingHeaderAndModals'
import { RuleEditorModal } from './RuleEditorModal'
import { RulesManagementTab } from './RulesManagementTab'
import { ScriptImportDrawer } from './ScriptImportDrawer'
import { TrafficChartView } from './TrafficChartView'
import { useFlClashRouting } from './useFlClashRouting'
import './routing.css'

const ROUTING_TOP_TAB_ORDER = ['quick', 'rules', 'pools', 'traffic'] as const
const ROUTING_QUICK_SECTION_ORDER = ['sites', 'apps'] as const
const ROUTING_RULES_KIND_ORDER = ['domains', 'apps'] as const

export interface FlClashRoutingPanelProps {
  active?: boolean
}

export function FlClashRoutingPanel({ active = true }: FlClashRoutingPanelProps) {
  const vm = useFlClashRouting(active)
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

  return (
    <section
      data-dhl-part="routing-panel"
      className="routing-panel relative flex flex-1 min-h-0 h-full flex-col gap-2 min-w-0 overflow-hidden text-ink"
      aria-label="FlClash 分流管理"
    >
      <RoutingHeaderAndModals
        motionReduced={vm.motionReduced}
        snapshot={vm.snapshot}
        traffic={vm.traffic}
        profiles={vm.profiles}
        health={vm.health}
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
        liveDownloadBps={vm.liveDownloadBps}
        peakDownloadBps={vm.peakDownloadBps}
        topTab={vm.topTab}
        topTabs={vm.topTabs}
        quickSection={vm.quickSection}
        rulesKind={vm.rulesKind}
        browserSitesCount={vm.browserSites.length}
        otherAppsCount={vm.otherApps.length}
        ruleQuery={vm.ruleQuery}
        loading={vm.loading}
        refreshing={vm.refreshing}
        scriptBusy={vm.scriptBusy}
        busyKeys={vm.busyKeys}
        statusPopoverOpen={vm.statusPopoverOpen}
        topTabDir={topTabDir}
        onSelectTopTab={vm.setTopTab}
        onSelectQuickSection={vm.setQuickSection}
        onSelectRulesKind={vm.setRulesKind}
        onChangeRuleQuery={vm.setRuleQuery}
        onToggleStatusPopover={() => vm.setStatusPopoverOpen((prev) => !prev)}
        onCloseStatusPopover={() => vm.setStatusPopoverOpen(false)}
        onOpenStatusPopover={() => vm.setStatusPopoverOpen(true)}
        onCloseScriptDrawer={() => vm.setScriptDrawerOpen(false)}
        onSwitchRoutingMode={vm.switchRoutingMode}
        onSetDefaultOutlet={vm.setDefaultOutlet}
        onOpenOutletPicker={vm.openOutletPicker}
        onRefreshAll={vm.refreshAll}
        onRefreshSnapshot={vm.refreshSnapshot}
        onToggleTrafficRecording={vm.toggleTrafficRecording}
        onResetTrafficStats={vm.resetTrafficStats}
        onExportTrafficReport={vm.exportTrafficReport}
        onOpenNewDomainForm={vm.openNewDomainForm}
        onOpenNewAppForm={vm.openNewAppForm}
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
        onOpenScriptDrawer={vm.openScriptDrawer}
      />

      <ScriptImportDrawer
        open={vm.scriptDrawerOpen}
        scriptBusy={vm.scriptBusy}
        scriptError={vm.scriptError}
        scriptPreview={vm.scriptPreview}
        copyScriptBusy={vm.busyKeys.has('copy-script')}
        onClose={() => vm.setScriptDrawerOpen(false)}
        onRetryPreview={vm.loadScriptPreview}
        onInstallUniversalScript={vm.installUniversalScript}
        onCopyUniversalScript={vm.copyUniversalScript}
        onApplyScriptHook={vm.applyScriptHook}
        onRestoreScriptBackup={vm.restoreScriptBackup}
      />

      {/* 唯一滚动内容区：所有列表与展开子域名统一在此顺滑滚动，绝无双滚动条或截断 */}
      <div
        ref={vm.scrollRef}
        className={`routing-scroll-area flex flex-1 min-h-0 flex-col overflow-x-hidden ${
          vm.topTab === 'traffic'
            ? 'is-traffic-view overflow-hidden'
            : 'overflow-y-auto scroll-y pr-0.5'
        }`}
      >
        {vm.topTab === 'quick' ? (
          <QuickRoutingTab
            quickSection={vm.quickSection}
            browserSites={vm.browserSites}
            otherApps={vm.otherApps}
            profiles={vm.profiles}
            quickTargets={vm.quickTargets}
            targetSelectOptions={vm.targetSelectOptions}
            busyKeys={vm.busyKeys}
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
            onOpenOutletPicker={vm.openOutletPicker}
            onSaveDomainRule={vm.saveDomainRule}
            onEditDomainRule={vm.editDomainRule}
            onRemoveDomainRule={vm.removeDomainRule}
            onSaveAppRule={vm.saveAppRule}
            onEditAppRule={vm.editAppRule}
            onRemoveAppRule={vm.removeAppRule}
          />
        ) : vm.topTab === 'pools' ? (
          <ProxyPoolsTab
            profiles={vm.profiles}
            slotAssignments={vm.slotAssignments}
            slotCapacity={vm.slotCapacity}
            defaultOutletSpec={vm.defaultOutletSpec}
            busyKeys={vm.busyKeys}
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
            onTestProfileDelay={vm.testProfileDelay}
            onUpdateProfileSubscription={vm.updateProfileSubscription}
          />
        ) : (
          <TrafficChartView
            traffic={vm.traffic}
            trafficDim={vm.trafficDim}
            onChangeDim={vm.setTrafficDim}
            activeDownloads={vm.liveActiveDownloads}
            currentDownloadBps={vm.liveDownloadBps}
            peakDownloadBps={vm.peakDownloadBps}
            motionReduced={vm.motionReduced}
          />
        )}
      </div>
      {vm.topTab !== 'traffic' ? <RbGradualBlur scrollRef={vm.scrollRef} /> : null}

      {/* 面板内底部轻量反馈条（不弹出独立 Toast 遮挡灵动岛） */}
      {vm.feedback ? (
        <div
          data-fx-ignore="true"
          className={`routing-feedback is-${vm.feedback.tone} pointer-events-none absolute left-2 right-2 bottom-2 z-30 flex items-center px-3 py-1.5 rounded-control text-ctrl font-medium shadow-[var(--pop-shadow)]`}
          role="status"
        >
          <span className="min-w-0 truncate">{vm.feedback.text}</span>
        </div>
      ) : null}

      <RuleEditorModal
        open={vm.domainFormOpen || vm.appFormOpen}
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
        submitting={
          vm.domainFormOpen ? vm.hasBusyPrefix('save-dom:') : vm.hasBusyPrefix('save-app:')
        }
        onClose={() => {
          vm.setDomainFormOpen(false)
          vm.setAppFormOpen(false)
        }}
        onOpenOutletPicker={vm.openOutletPicker}
        onApplyPresetToDraft={vm.applyPresetToDraft}
        onSubmitDomainForm={vm.submitDomainForm}
        onSubmitAppForm={vm.submitAppForm}
      />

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
