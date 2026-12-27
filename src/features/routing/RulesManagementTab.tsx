/**
 * FlClash 分流面板「规则」视图（无框发丝线列表行 + 悬停原位显露编辑/删除 + 预设/防截胡/启停全保留）。
 */
import { useState } from 'react'
import type { Dispatch, FormEvent, SetStateAction } from 'react'
import Icon from '@/components/Icon'
import MotionSwitch from '@/components/MotionSwitch'
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect'
import { UiButton } from '@/components/UiButton'
import { RbSpecularButton } from '@/components/rb'
import { OutletTriggerButton } from './OutletCascadePicker'
import {
  outletToTargetMirror,
  resolveOutletStatus,
  resolveRuleOutlet
} from './routingHealth'
import {
  MATCH_TYPE_OPTIONS,
  ROUTING_INPUT_CLS,
  type AppDraft,
  type CascadePickerState,
  type DomainDraft,
  type RulesKind
} from './routingPanelTypes'
import type {
  DomainRuleOverlapInfo,
  FlClashActiveApp,
  FlClashAppRule,
  FlClashDomainRule,
  FlClashProfileCatalogItem,
  FlClashSnapshot,
  SitePreset
} from './types'

export interface RulesManagementTabProps {
  rulesKind: RulesKind
  snapshot: FlClashSnapshot
  profiles: FlClashProfileCatalogItem[]
  validGroupNames: Set<string>
  targetSelectOptions: SelectOption[]
  ruleQuery: string
  domainOverlaps: Map<string, DomainRuleOverlapInfo>
  filteredDomainRules: FlClashDomainRule[]
  filteredAppRules: FlClashAppRule[]
  selectableActiveProcesses: FlClashActiveApp[]
  busyKeys: Set<string>
  hasBusyPrefix: (prefix: string) => boolean
  domainFormOpen: boolean
  setDomainFormOpen: Dispatch<SetStateAction<boolean>>
  domainDraft: DomainDraft
  setDomainDraft: Dispatch<SetStateAction<DomainDraft>>
  appFormOpen: boolean
  setAppFormOpen: Dispatch<SetStateAction<boolean>>
  appDraft: AppDraft
  setAppDraft: Dispatch<SetStateAction<AppDraft>>
  onOpenOutletPicker: (state: CascadePickerState) => void
  onApplyPresetToDraft: (preset: SitePreset) => void
  onSubmitDomainForm: (event: FormEvent) => void | Promise<void>
  onSaveDomainRule: (rule: FlClashDomainRule) => void | Promise<boolean>
  onEditDomainRule: (rule: FlClashDomainRule) => void
  onRemoveDomainRule: (rule: FlClashDomainRule) => void | Promise<unknown>
  onSubmitAppForm: (event: FormEvent) => void | Promise<void>
  onSaveAppRule: (rule: FlClashAppRule) => void | Promise<boolean>
  onRemoveAppRule: (rule: FlClashAppRule) => void | Promise<unknown>
}

export function RulesManagementTab({
  rulesKind,
  snapshot,
  profiles,
  validGroupNames,
  targetSelectOptions,
  ruleQuery,
  domainOverlaps,
  filteredDomainRules,
  filteredAppRules,
  selectableActiveProcesses,
  busyKeys,
  hasBusyPrefix,
  domainFormOpen,
  setDomainFormOpen,
  domainDraft,
  setDomainDraft,
  appFormOpen,
  setAppFormOpen,
  appDraft,
  setAppDraft,
  onOpenOutletPicker,
  onApplyPresetToDraft,
  onSubmitDomainForm,
  onSaveDomainRule,
  onEditDomainRule,
  onRemoveDomainRule,
  onSubmitAppForm,
  onSaveAppRule,
  onRemoveAppRule
}: RulesManagementTabProps) {
  const [expandedDomainId, setExpandedDomainId] = useState<string | null>(null)

  return (
    <div className="routing-view flex flex-col gap-1 pb-2">
      {rulesKind === 'domains' ? (
        <>
          {domainFormOpen ? (
            <form
              data-fx-row="item"
              className="flex flex-col gap-1.5 border-b border-line pb-2.5 pt-1"
              onSubmit={(e) => void onSubmitDomainForm(e)}
            >
              <div className="flex flex-wrap items-center gap-1">
                {snapshot.presets.map((preset) => (
                  <UiButton
                    key={preset.id}
                    variant="secondary"
                    size="sm"
                    pill
                    onClick={() => onApplyPresetToDraft(preset)}
                  >
                    {preset.label}
                  </UiButton>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  value={domainDraft.pattern}
                  onChange={(e) =>
                    setDomainDraft((prev) => ({ ...prev, pattern: e.target.value }))
                  }
                  type="text"
                  className={`${ROUTING_INPUT_CLS} font-mono`}
                  placeholder="主域名"
                  aria-label="主域名"
                  required
                />
                <input
                  value={domainDraft.label}
                  onChange={(e) =>
                    setDomainDraft((prev) => ({ ...prev, label: e.target.value }))
                  }
                  type="text"
                  className={ROUTING_INPUT_CLS}
                  placeholder="站点名称"
                  aria-label="站点名称"
                />
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <ThemedSelect
                  value={domainDraft.matchType}
                  options={MATCH_TYPE_OPTIONS}
                  size="sm"
                  ariaLabel="匹配类型"
                  onChange={(val) =>
                    setDomainDraft((prev) => ({
                      ...prev,
                      matchType: String(val) === 'DOMAIN' ? 'DOMAIN' : 'DOMAIN-SUFFIX'
                    }))
                  }
                />
                {profiles.length > 0 ? (
                  <OutletTriggerButton
                    outlet={domainDraft.outlet}
                    fallbackTarget={domainDraft.target}
                    profiles={profiles}
                    maxWidthClass="w-full"
                    ariaLabel="目标出口"
                    onClick={() =>
                      onOpenOutletPicker({
                        title: '选择域名规则出口',
                        current: domainDraft.outlet,
                        allowDefault: true,
                        allowDirect: true,
                        allowReject: true,
                        onSelect: (chosen) =>
                          setDomainDraft((prev) => ({
                            ...prev,
                            outlet: chosen,
                            target: outletToTargetMirror(chosen)
                          }))
                      })
                    }
                  />
                ) : (
                  <ThemedSelect
                    value={domainDraft.target}
                    options={targetSelectOptions}
                    size="sm"
                    ariaLabel="目标出口"
                    onChange={(val) =>
                      setDomainDraft((prev) => ({
                        ...prev,
                        target: String(val),
                        outlet: resolveRuleOutlet({ target: String(val) })
                      }))
                    }
                  />
                )}
              </div>
              <input
                value={domainDraft.extraText}
                onChange={(e) =>
                  setDomainDraft((prev) => ({ ...prev, extraText: e.target.value }))
                }
                type="text"
                className={`${ROUTING_INPUT_CLS} font-mono`}
                placeholder="关联域名（逗号分隔）"
                aria-label="关联域名列表"
              />
              <div className="flex items-center gap-1.5">
                <RbSpecularButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  className="routing-cta-btn"
                  disabled={hasBusyPrefix('save-dom:')}
                >
                  {hasBusyPrefix('save-dom:') ? '保存中…' : '保存'}
                </RbSpecularButton>
                <UiButton
                  variant="secondary"
                  size="sm"
                  onClick={() => setDomainFormOpen(false)}
                >
                  取消
                </UiButton>
              </div>
            </form>
          ) : null}

          {filteredDomainRules.length ? (
            <div className="flex flex-col">
              {filteredDomainRules.map((rule) => {
                const isExact = rule.matchType === 'DOMAIN'
                const ruleOutlet = resolveRuleOutlet(rule)
                const overlap = domainOverlaps.get(rule.id)
                const st = resolveOutletStatus(ruleOutlet, profiles)
                const isLegacyMissing =
                  profiles.length === 0 &&
                  snapshot.connected &&
                  ruleOutlet.kind === 'legacy_group' &&
                  !validGroupNames.has(rule.target)
                const rowBusy =
                  busyKeys.has(`save-dom:${rule.id}`) || busyKeys.has(`del-dom:${rule.id}`)
                return (
                  <div
                    key={rule.id}
                    data-fx-row="item"
                    className={`routing-rule-item dhl-row-flat${
                      !rule.enabled ? ' opacity-50' : ''
                    }`}
                  >
                    <div className="flex h-[36px] items-center justify-between gap-1.5 px-1.5 min-w-0">
                      <button
                        type="button"
                        className="routing-rule-info flex min-w-0 flex-1 items-center gap-1.5 border-0 bg-transparent p-0 text-left cursor-pointer"
                        onClick={() =>
                          rule.extraDomains.length
                            ? setExpandedDomainId((prev) =>
                                prev === rule.id ? null : rule.id
                              )
                            : undefined
                        }
                      >
                        <span
                          className="h-1.5 w-1.5 flex-none rounded-full"
                          style={{
                            background: rule.enabled ? 'var(--success)' : 'var(--text-3)'
                          }}
                          aria-hidden="true"
                        />
                        <span className="flex-none font-mono text-meta text-ink-2">
                          {isExact ? '精确' : '后缀'}
                        </span>
                        <strong className="min-w-0 flex-1 truncate text-body font-medium text-ink">
                          {rule.label || rule.pattern}
                        </strong>
                        {rule.extraDomains.length ? (
                          <span className="flex-none font-mono text-meta tabular-nums text-ink-3">
                            +{rule.extraDomains.length}
                          </span>
                        ) : null}
                      </button>

                      <div className="flex flex-none items-center gap-1">
                        {overlap?.kind === 'conflict' ? (
                          <span
                            className="flex-none rounded-badge bg-danger-weak px-1 py-px text-meta font-medium text-danger"
                            title={`与其它规则存在同域冲突：${overlap.relatedDomains.join(', ')}`}
                          >
                            冲突
                          </span>
                        ) : overlap?.kind === 'prioritized' ? (
                          <span
                            className={`flex-none rounded-badge px-1 py-px text-meta font-medium ${
                              snapshot.tieredDomMounted === false
                                ? 'bg-warning-weak text-warning'
                                : 'bg-success-weak text-success'
                            }`}
                            title={
                              snapshot.tieredDomMounted === false
                                ? `待重载防截胡分层（覆盖 ${overlap.relatedDomains.join(', ')}）`
                                : `已优先于父域：${overlap.relatedDomains.join(', ')}`
                            }
                          >
                            优先
                          </span>
                        ) : null}
                        {st.kind === 'profile_missing' ||
                        st.kind === 'profile_error' ||
                        isLegacyMissing ? (
                          <span className="flex-none rounded-badge bg-danger-weak px-1 py-px text-meta font-medium text-danger">
                            {st.label || '失效'}
                          </span>
                        ) : st.kind === 'node_missing' ? (
                          <span className="flex-none rounded-badge bg-warning-weak px-1 py-px text-meta font-medium text-warning">
                            {st.label}
                          </span>
                        ) : null}
                        {profiles.length > 0 ? (
                          <OutletTriggerButton
                            outlet={ruleOutlet}
                            fallbackTarget={rule.target}
                            profiles={profiles}
                            compact
                            maxWidthClass="max-w-[116px]"
                            disabled={rowBusy}
                            ariaLabel={`修改 ${rule.pattern} 出口`}
                            onClick={() =>
                              onOpenOutletPicker({
                                title: `修改 ${rule.label || rule.pattern} 出口`,
                                current: ruleOutlet,
                                allowDefault: true,
                                allowDirect: true,
                                allowReject: true,
                                onSelect: (chosen) =>
                                  void onSaveDomainRule({
                                    ...rule,
                                    outlet: chosen,
                                    target: outletToTargetMirror(chosen)
                                  })
                              })
                            }
                          />
                        ) : (
                          <ThemedSelect
                            value={rule.target}
                            options={targetSelectOptions}
                            size="xs"
                            className="min-w-[72px] max-w-[100px]"
                            disabled={rowBusy}
                            ariaLabel={`修改 ${rule.pattern} 出口`}
                            onChange={(val) =>
                              void onSaveDomainRule({ ...rule, target: String(val) })
                            }
                          />
                        )}
                        <MotionSwitch
                          checked={rule.enabled}
                          disabled={rowBusy}
                          size="compact"
                          label={`启停 ${rule.pattern}`}
                          onToggle={() =>
                            void onSaveDomainRule({ ...rule, enabled: !rule.enabled })
                          }
                        />
                        <span className="dhl-row-hover-actions">
                          <UiButton
                            variant="ghost"
                            size="sm"
                            iconOnly
                            className="routing-icon-btn"
                            disabled={rowBusy}
                            aria-label={`编辑 ${rule.pattern}`}
                            onClick={() => onEditDomainRule(rule)}
                          >
                            <Icon name="edit" size={12} />
                          </UiButton>
                          <UiButton
                            variant="ghost"
                            size="sm"
                            iconOnly
                            className="routing-icon-btn hover:!bg-danger-weak hover:!text-danger"
                            disabled={rowBusy}
                            aria-label={`删除 ${rule.pattern}`}
                            onClick={() => void onRemoveDomainRule(rule)}
                          >
                            <Icon name="trash" size={12} />
                          </UiButton>
                        </span>
                      </div>
                    </div>
                    {expandedDomainId === rule.id && rule.extraDomains.length ? (
                      <div className="flex flex-wrap gap-1 border-t border-line/60 px-3 py-1.5">
                        {rule.extraDomains.map((extra) => (
                          <span
                            key={extra}
                            className="rounded-badge bg-[var(--glass-chip-bg)] px-1.5 py-0.5 font-mono text-meta text-ink-2"
                          >
                            {extra}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ) : (
            <p data-fx-row="item" className="m-0 py-8 text-center text-xs text-ink-3">
              {ruleQuery.trim() ? '无匹配域名规则' : '暂无域名规则'}
            </p>
          )}
        </>
      ) : (
        <>
          {appFormOpen ? (
            <form
              data-fx-row="item"
              className="flex flex-col gap-1.5 border-b border-line pb-2.5 pt-1"
              onSubmit={(e) => void onSubmitAppForm(e)}
            >
              {selectableActiveProcesses.length ? (
                <div className="flex flex-wrap items-center gap-1">
                  {selectableActiveProcesses.map((proc) => (
                    <UiButton
                      key={proc.processName}
                      variant="secondary"
                      size="sm"
                      pill
                      onClick={() =>
                        setAppDraft((prev) => ({ ...prev, processName: proc.processName }))
                      }
                    >
                      {proc.processName}
                    </UiButton>
                  ))}
                </div>
              ) : null}
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  value={appDraft.processName}
                  onChange={(e) =>
                    setAppDraft((prev) => ({ ...prev, processName: e.target.value }))
                  }
                  type="text"
                  className={`${ROUTING_INPUT_CLS} font-mono`}
                  placeholder="进程名"
                  aria-label="进程名"
                  required
                />
                {profiles.length > 0 ? (
                  <OutletTriggerButton
                    outlet={appDraft.outlet}
                    fallbackTarget={appDraft.target}
                    profiles={profiles}
                    maxWidthClass="w-full"
                    ariaLabel="目标出口"
                    onClick={() =>
                      onOpenOutletPicker({
                        title: '选择应用规则出口',
                        current: appDraft.outlet,
                        allowDefault: true,
                        allowDirect: true,
                        allowReject: true,
                        onSelect: (chosen) =>
                          setAppDraft((prev) => ({
                            ...prev,
                            outlet: chosen,
                            target: outletToTargetMirror(chosen)
                          }))
                      })
                    }
                  />
                ) : (
                  <ThemedSelect
                    value={appDraft.target}
                    options={targetSelectOptions}
                    size="sm"
                    ariaLabel="目标出口"
                    onChange={(val) =>
                      setAppDraft((prev) => ({
                        ...prev,
                        target: String(val),
                        outlet: resolveRuleOutlet({ target: String(val) })
                      }))
                    }
                  />
                )}
              </div>
              <input
                value={appDraft.label}
                onChange={(e) => setAppDraft((prev) => ({ ...prev, label: e.target.value }))}
                type="text"
                className={ROUTING_INPUT_CLS}
                placeholder="备注名称"
                aria-label="应用备注"
              />
              <div className="flex items-center gap-1.5">
                <RbSpecularButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  className="routing-cta-btn"
                  disabled={hasBusyPrefix('save-app:')}
                >
                  {hasBusyPrefix('save-app:') ? '保存中…' : '保存'}
                </RbSpecularButton>
                <UiButton
                  variant="secondary"
                  size="sm"
                  onClick={() => setAppFormOpen(false)}
                >
                  取消
                </UiButton>
              </div>
            </form>
          ) : null}

          {filteredAppRules.length ? (
            <div className="flex flex-col">
              {filteredAppRules.map((rule) => {
                const ruleOutlet = resolveRuleOutlet(rule)
                const st = resolveOutletStatus(ruleOutlet, profiles)
                const rowBusy =
                  busyKeys.has(`save-app:${rule.id}`) || busyKeys.has(`del-app:${rule.id}`)
                return (
                  <div
                    key={rule.id}
                    data-fx-row="item"
                    className={`routing-rule-item dhl-row-flat flex h-[36px] items-center justify-between gap-1.5 px-1.5${
                      !rule.enabled ? ' opacity-50' : ''
                    }`}
                  >
                    <div className="routing-rule-info flex min-w-0 flex-1 items-center gap-1.5">
                      <span
                        className="h-1.5 w-1.5 flex-none rounded-full"
                        style={{
                          background: rule.enabled ? 'var(--success)' : 'var(--text-3)'
                        }}
                        aria-hidden="true"
                      />
                      <span className="flex-none font-mono text-meta text-ink-2">
                        进程
                      </span>
                      <strong className="min-w-0 flex-1 truncate text-body font-medium text-ink">
                        {rule.processName}
                      </strong>
                      {rule.label ? (
                        <span className="flex-none max-w-[84px] truncate text-meta text-ink-3">
                          {rule.label}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-none items-center gap-1">
                      {st.kind === 'profile_missing' || st.kind === 'profile_error' ? (
                        <span className="flex-none rounded-badge bg-danger-weak px-1 py-px text-meta font-medium text-danger">
                          {st.label}
                        </span>
                      ) : null}
                      {profiles.length > 0 ? (
                        <OutletTriggerButton
                          outlet={ruleOutlet}
                          fallbackTarget={rule.target}
                          profiles={profiles}
                          compact
                          maxWidthClass="max-w-[116px]"
                          disabled={rowBusy}
                          ariaLabel={`修改 ${rule.processName} 出口`}
                          onClick={() =>
                            onOpenOutletPicker({
                              title: `修改 ${rule.processName} 出口`,
                              current: ruleOutlet,
                              allowDefault: true,
                              allowDirect: true,
                              allowReject: true,
                              onSelect: (chosen) =>
                                void onSaveAppRule({
                                  ...rule,
                                  outlet: chosen,
                                  target: outletToTargetMirror(chosen)
                                })
                            })
                          }
                        />
                      ) : (
                        <ThemedSelect
                          value={rule.target}
                          options={targetSelectOptions}
                          size="xs"
                          className="min-w-[72px] max-w-[100px]"
                          disabled={rowBusy}
                          ariaLabel={`修改 ${rule.processName} 出口`}
                          onChange={(val) =>
                            void onSaveAppRule({ ...rule, target: String(val) })
                          }
                        />
                      )}
                      <MotionSwitch
                        checked={rule.enabled}
                        disabled={rowBusy}
                        size="compact"
                        label={`启停 ${rule.processName}`}
                        onToggle={() =>
                          void onSaveAppRule({ ...rule, enabled: !rule.enabled })
                        }
                      />
                      <span className="dhl-row-hover-actions">
                        <UiButton
                          variant="ghost"
                          size="sm"
                          iconOnly
                          className="routing-icon-btn hover:!bg-danger-weak hover:!text-danger"
                          disabled={rowBusy}
                          aria-label={`删除 ${rule.processName}`}
                          onClick={() => void onRemoveAppRule(rule)}
                        >
                          <Icon name="trash" size={12} />
                        </UiButton>
                      </span>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <p data-fx-row="item" className="m-0 py-8 text-center text-xs text-ink-3">
              {ruleQuery.trim() ? '无匹配应用规则' : '暂无应用规则'}
            </p>
          )}
        </>
      )}
    </div>
  )
}
