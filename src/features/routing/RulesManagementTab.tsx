/**
 * FlClash 分流面板「规则」视图（无框发丝线列表行 + 悬停原位显露编辑/删除 + 预设/防截胡/启停全保留）。
 */
import { useState } from 'react'
import Icon from '@/components/Icon'
import MotionSwitch from '@/components/MotionSwitch'
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect'
import { UiButton } from '@/components/UiButton'
import { OutletTriggerButton } from './OutletCascadePicker'
import {
  outletToTargetMirror,
  resolveOutletStatus,
  resolveRuleOutlet
} from './routingHealth'
import {
  type CascadePickerState,
  type RulesKind
} from './routingPanelTypes'
import type {
  DomainRuleOverlapInfo,
  FlClashAppRule,
  FlClashDomainRule,
  FlClashProfileCatalogItem,
  FlClashSnapshot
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
  busyKeys: Set<string>
  onOpenOutletPicker: (state: CascadePickerState) => void
  onSaveDomainRule: (rule: FlClashDomainRule) => void | Promise<boolean>
  onEditDomainRule: (rule: FlClashDomainRule) => void
  onRemoveDomainRule: (rule: FlClashDomainRule) => void | Promise<unknown>
  onSaveAppRule: (rule: FlClashAppRule) => void | Promise<boolean>
  onEditAppRule: (rule: FlClashAppRule) => void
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
  busyKeys,
  onOpenOutletPicker,
  onSaveDomainRule,
  onEditDomainRule,
  onRemoveDomainRule,
  onSaveAppRule,
  onEditAppRule,
  onRemoveAppRule
}: RulesManagementTabProps) {
  const [expandedDomainId, setExpandedDomainId] = useState<string | null>(null)

  return (
    <div className="routing-view flex flex-col gap-1 pb-2">
      {rulesKind === 'domains' ? (
        <>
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
                        <MotionSwitch
                          checked={rule.enabled}
                          disabled={rowBusy}
                          size="compact"
                          label={`启停 ${rule.pattern}`}
                          onToggle={() =>
                            void onSaveDomainRule({ ...rule, enabled: !rule.enabled })
                          }
                        />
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
                      <span className="dhl-row-hover-actions">
                        <UiButton
                          variant="ghost"
                          size="sm"
                          iconOnly
                          className="routing-icon-btn"
                          disabled={rowBusy}
                          aria-label={`编辑 ${rule.processName}`}
                          onClick={() => onEditAppRule(rule)}
                        >
                          <Icon name="edit" size={12} />
                        </UiButton>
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
                      <MotionSwitch
                        checked={rule.enabled}
                        disabled={rowBusy}
                        size="compact"
                        label={`启停 ${rule.processName}`}
                        onToggle={() =>
                          void onSaveAppRule({ ...rule, enabled: !rule.enabled })
                        }
                      />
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
