/**
 * FlClash 分流面板「规则」视图：安静列表行（QuietRow dense）+ 键盘导航。
 * 行尾常驻出口触发器与启停开关；编辑 / 删除收进行尾 ···（悬停出现、位置预留）；↵ 或空格打开编辑侧板。
 * 冲突 / 优先 / 失效提示挂在标题后，关联域名改在编辑侧板里查看。
 */
import { memo, useCallback, useMemo, type RefObject } from 'react'
import MotionSwitch from '@/components/MotionSwitch'
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect'
import { QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import { QuietMoreMenu } from '@/components/quiet/QuietMoreMenu'
import {
  QuietRow,
  QuietRowGlyph,
  QuietRowSub,
  QuietRowTitle
} from '@/components/quiet/QuietRow'
import { useProgressiveRows } from '@/lib/useProgressiveRows'
import { OutletTriggerButton } from './OutletCascadePicker'
import { outletToTargetMirror, resolveOutletStatus, resolveRuleOutlet } from './routingHealth'
import { type CascadePickerState, type RulesKind } from './routingPanelTypes'
import type {
  DomainRuleOverlapInfo,
  FlClashAppRule,
  FlClashDomainRule,
  FlClashProfileCatalogItem,
  FlClashSnapshot
} from './types'
import { RoutingEmptyArt } from './RoutingQuietParts'
import { useRoutingListNav } from './useRoutingListNav'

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
  listDisabled?: boolean
  scrollRef: RefObject<HTMLDivElement | null>
  onOpenOutletPicker: (state: CascadePickerState) => void
  onSaveDomainRule: (rule: FlClashDomainRule) => void | Promise<boolean>
  onEditDomainRule: (rule: FlClashDomainRule) => void
  onRemoveDomainRule: (rule: FlClashDomainRule) => void | Promise<unknown>
  onSaveAppRule: (rule: FlClashAppRule) => void | Promise<boolean>
  onEditAppRule: (rule: FlClashAppRule) => void
  onRemoveAppRule: (rule: FlClashAppRule) => void | Promise<unknown>
  onOpenNewDomainForm: () => void
  onOpenNewAppForm: () => void
  onClearRuleQuery: () => void
}

function Badge({ tone, title, children }: { tone: 'danger' | 'warning' | 'success'; title?: string; children: string }) {
  return (
    <span className="routing-badge" data-tone={tone} title={title}>
      {children}
    </span>
  )
}

interface DomainRuleRowProps {
  rule: FlClashDomainRule
  idx: number
  selected: boolean
  rowBusy: boolean
  overlap?: DomainRuleOverlapInfo
  tieredDomMounted?: boolean
  connected: boolean
  profiles: FlClashProfileCatalogItem[]
  validGroupNames: Set<string>
  targetSelectOptions: SelectOption[]
  onSelectIndex: (idx: number) => void
  onOpenOutletPicker: (state: CascadePickerState) => void
  onSaveDomainRule: (rule: FlClashDomainRule) => void | Promise<boolean>
  onEditDomainRule: (rule: FlClashDomainRule) => void
  onRemoveDomainRule: (rule: FlClashDomainRule) => void | Promise<unknown>
}

const DomainRuleRow = memo(function DomainRuleRow({
  rule,
  idx,
  selected,
  rowBusy,
  overlap,
  tieredDomMounted,
  connected,
  profiles,
  validGroupNames,
  targetSelectOptions,
  onSelectIndex,
  onOpenOutletPicker,
  onSaveDomainRule,
  onEditDomainRule,
  onRemoveDomainRule
}: DomainRuleRowProps) {
  const isExact = rule.matchType === 'DOMAIN'
  const ruleOutlet = resolveRuleOutlet(rule)
  const st = resolveOutletStatus(ruleOutlet, profiles)
  const isLegacyMissing =
    profiles.length === 0 &&
    connected &&
    ruleOutlet.kind === 'legacy_group' &&
    !validGroupNames.has(rule.target)

  const hasBadge =
    overlap?.kind === 'conflict' ||
    overlap?.kind === 'prioritized' ||
    st.kind === 'profile_missing' ||
    st.kind === 'profile_error' ||
    st.kind === 'node_missing' ||
    isLegacyMissing

  const title = rule.label || rule.pattern
  const subText = useMemo(() => {
    const subParts = [isExact ? '精确' : '后缀']
    if (rule.label && rule.label !== rule.pattern) subParts.push(rule.pattern)
    if (rule.extraDomains.length) subParts.push(`+${rule.extraDomains.length} 关联`)
    return subParts.join(' · ')
  }, [isExact, rule.label, rule.pattern, rule.extraDomains.length])

  const handleSelect = useCallback(() => onSelectIndex(idx), [onSelectIndex, idx])
  const handleActivate = useCallback(() => onEditDomainRule(rule), [onEditDomainRule, rule])
  const handleOpenPicker = useCallback(
    () =>
      onOpenOutletPicker({
        title: `修改 ${title} 出口`,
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
      }),
    [onOpenOutletPicker, title, ruleOutlet, onSaveDomainRule, rule]
  )
  const handleToggleEnabled = useCallback(
    () => void onSaveDomainRule({ ...rule, enabled: !rule.enabled }),
    [onSaveDomainRule, rule]
  )

  const badges = hasBadge ? (
    <>
      {overlap?.kind === 'conflict' ? (
        <Badge tone="danger" title={`与其它规则存在同域冲突：${overlap.relatedDomains.join(', ')}`}>
          冲突
        </Badge>
      ) : overlap?.kind === 'prioritized' ? (
        <Badge
          tone={tieredDomMounted === false ? 'warning' : 'success'}
          title={
            tieredDomMounted === false
              ? `待重载防截胡分层（覆盖 ${overlap.relatedDomains.join(', ')}）`
              : `已优先于父域：${overlap.relatedDomains.join(', ')}`
          }
        >
          优先
        </Badge>
      ) : null}
      {st.kind === 'profile_missing' || st.kind === 'profile_error' || isLegacyMissing ? (
        <Badge tone="danger">{st.label || '失效'}</Badge>
      ) : st.kind === 'node_missing' ? (
        <Badge tone="warning">{st.label}</Badge>
      ) : null}
    </>
  ) : undefined

  return (
    <QuietRow
      index={idx}
      selected={selected}
      size="dense"
      ariaLabel={title}
      busy={rowBusy}
      dimmed={!rule.enabled}
      lead={<QuietRowGlyph icon="globe" />}
      main={
        <div className="routing-rule-info min-w-0">
          <QuietRowTitle trailing={badges}>{title}</QuietRowTitle>
          <QuietRowSub>{subText}</QuietRowSub>
        </div>
      }
      onSelect={handleSelect}
      onActivate={handleActivate}
      fixedTrail={
        <>
          {profiles.length > 0 ? (
            <OutletTriggerButton
              outlet={ruleOutlet}
              fallbackTarget={rule.target}
              profiles={profiles}
              compact
              maxWidthClass="max-w-[176px]"
              disabled={rowBusy}
              ariaLabel={`修改 ${rule.pattern} 出口`}
              onClick={handleOpenPicker}
            />
          ) : (
            <span data-quiet-interactive="">
              <ThemedSelect
                value={rule.target}
                options={targetSelectOptions}
                size="xs"
                className="min-w-[72px] max-w-[100px]"
                disabled={rowBusy}
                ariaLabel={`修改 ${rule.pattern} 出口`}
                onChange={(val) => void onSaveDomainRule({ ...rule, target: String(val) })}
              />
            </span>
          )}
          <span data-quiet-interactive="" className="routing-switch-slot">
            <MotionSwitch
              checked={rule.enabled}
              disabled={rowBusy}
              size="compact"
              label={`启停 ${rule.pattern}`}
              onToggle={handleToggleEnabled}
            />
          </span>
          <span className="quiet-row-menu" data-quiet-interactive="">
            <DomainRuleMoreMenu
              rule={rule}
              rowBusy={rowBusy}
              onEditDomainRule={onEditDomainRule}
              onRemoveDomainRule={onRemoveDomainRule}
            />
          </span>
        </>
      }
      dataAttrs={{ 'data-dhl-part': 'routing-row', 'data-row-kind': 'domain-rule', 'data-fx-row': 'item' }}
    />
  )
})

const DomainRuleMoreMenu = memo(function DomainRuleMoreMenu({
  rule,
  rowBusy,
  onEditDomainRule,
  onRemoveDomainRule
}: {
  rule: FlClashDomainRule
  rowBusy: boolean
  onEditDomainRule: (rule: FlClashDomainRule) => void
  onRemoveDomainRule: (rule: FlClashDomainRule) => void | Promise<unknown>
}) {
  const ariaLabel = `${rule.pattern} 更多操作`
  const items = useMemo(
    () => [
      {
        type: 'action' as const,
        id: 'edit',
        label: '编辑',
        icon: 'edit' as const,
        disabled: rowBusy,
        onSelect: () => onEditDomainRule(rule)
      },
      {
        type: 'action' as const,
        id: 'delete',
        label: '删除',
        icon: 'trash' as const,
        danger: true,
        disabled: rowBusy,
        onSelect: () => void onRemoveDomainRule(rule)
      }
    ],
    [rowBusy, onEditDomainRule, onRemoveDomainRule, rule]
  )
  return <QuietMoreMenu variant="row" ariaLabel={ariaLabel} items={items} />
})

interface AppRuleRowProps {
  rule: FlClashAppRule
  idx: number
  selected: boolean
  rowBusy: boolean
  profiles: FlClashProfileCatalogItem[]
  targetSelectOptions: SelectOption[]
  onSelectIndex: (idx: number) => void
  onOpenOutletPicker: (state: CascadePickerState) => void
  onSaveAppRule: (rule: FlClashAppRule) => void | Promise<boolean>
  onEditAppRule: (rule: FlClashAppRule) => void
  onRemoveAppRule: (rule: FlClashAppRule) => void | Promise<unknown>
}

const AppRuleRow = memo(function AppRuleRow({
  rule,
  idx,
  selected,
  rowBusy,
  profiles,
  targetSelectOptions,
  onSelectIndex,
  onOpenOutletPicker,
  onSaveAppRule,
  onEditAppRule,
  onRemoveAppRule
}: AppRuleRowProps) {
  const ruleOutlet = resolveRuleOutlet(rule)
  const st = resolveOutletStatus(ruleOutlet, profiles)
  const hasBadge = st.kind === 'profile_missing' || st.kind === 'profile_error'

  const handleSelect = useCallback(() => onSelectIndex(idx), [onSelectIndex, idx])
  const handleActivate = useCallback(() => onEditAppRule(rule), [onEditAppRule, rule])
  const handleOpenPicker = useCallback(
    () =>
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
      }),
    [onOpenOutletPicker, rule, ruleOutlet, onSaveAppRule]
  )
  const handleToggleEnabled = useCallback(
    () => void onSaveAppRule({ ...rule, enabled: !rule.enabled }),
    [onSaveAppRule, rule]
  )

  return (
    <QuietRow
      index={idx}
      selected={selected}
      size="dense"
      ariaLabel={rule.processName}
      busy={rowBusy}
      dimmed={!rule.enabled}
      lead={<QuietRowGlyph icon="terminal" />}
      main={
        <div className="routing-rule-info min-w-0">
          <QuietRowTitle
            trailing={hasBadge ? <Badge tone="danger">{st.label}</Badge> : undefined}
          >
            {rule.processName}
          </QuietRowTitle>
          <QuietRowSub>{rule.label ? `进程 · ${rule.label}` : '进程'}</QuietRowSub>
        </div>
      }
      onSelect={handleSelect}
      onActivate={handleActivate}
      fixedTrail={
        <>
          {profiles.length > 0 ? (
            <OutletTriggerButton
              outlet={ruleOutlet}
              fallbackTarget={rule.target}
              profiles={profiles}
              compact
              maxWidthClass="max-w-[176px]"
              disabled={rowBusy}
              ariaLabel={`修改 ${rule.processName} 出口`}
              onClick={handleOpenPicker}
            />
          ) : (
            <span data-quiet-interactive="">
              <ThemedSelect
                value={rule.target}
                options={targetSelectOptions}
                size="xs"
                className="min-w-[72px] max-w-[100px]"
                disabled={rowBusy}
                ariaLabel={`修改 ${rule.processName} 出口`}
                onChange={(val) => void onSaveAppRule({ ...rule, target: String(val) })}
              />
            </span>
          )}
          <span data-quiet-interactive="" className="routing-switch-slot">
            <MotionSwitch
              checked={rule.enabled}
              disabled={rowBusy}
              size="compact"
              label={`启停 ${rule.processName}`}
              onToggle={handleToggleEnabled}
            />
          </span>
          <span className="quiet-row-menu" data-quiet-interactive="">
            <AppRuleMoreMenu
              rule={rule}
              rowBusy={rowBusy}
              onEditAppRule={onEditAppRule}
              onRemoveAppRule={onRemoveAppRule}
            />
          </span>
        </>
      }
      dataAttrs={{ 'data-dhl-part': 'routing-row', 'data-row-kind': 'app-rule', 'data-fx-row': 'item' }}
    />
  )
})

const AppRuleMoreMenu = memo(function AppRuleMoreMenu({
  rule,
  rowBusy,
  onEditAppRule,
  onRemoveAppRule
}: {
  rule: FlClashAppRule
  rowBusy: boolean
  onEditAppRule: (rule: FlClashAppRule) => void
  onRemoveAppRule: (rule: FlClashAppRule) => void | Promise<unknown>
}) {
  const ariaLabel = `${rule.processName} 更多操作`
  const items = useMemo(
    () => [
      {
        type: 'action' as const,
        id: 'edit',
        label: '编辑',
        icon: 'edit' as const,
        disabled: rowBusy,
        onSelect: () => onEditAppRule(rule)
      },
      {
        type: 'action' as const,
        id: 'delete',
        label: '删除',
        icon: 'trash' as const,
        danger: true,
        disabled: rowBusy,
        onSelect: () => void onRemoveAppRule(rule)
      }
    ],
    [rowBusy, onEditAppRule, onRemoveAppRule, rule]
  )
  return <QuietMoreMenu variant="row" ariaLabel={ariaLabel} items={items} />
})

export const RulesManagementTab = memo(function RulesManagementTab({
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
  listDisabled = false,
  scrollRef,
  onOpenOutletPicker,
  onSaveDomainRule,
  onEditDomainRule,
  onRemoveDomainRule,
  onSaveAppRule,
  onEditAppRule,
  onRemoveAppRule,
  onOpenNewDomainForm,
  onOpenNewAppForm,
  onClearRuleQuery
}: RulesManagementTabProps) {
  const isDomains = rulesKind === 'domains'
  const count = isDomains ? filteredDomainRules.length : filteredAppRules.length
  const editAt = (i: number) => {
    if (isDomains) {
      const rule = filteredDomainRules[i]
      if (rule) onEditDomainRule(rule)
    } else {
      const rule = filteredAppRules[i]
      if (rule) onEditAppRule(rule)
    }
  }
  const nav = useRoutingListNav({
    count,
    resetKey: `${rulesKind}|${ruleQuery}`,
    onActivate: editAt,
    onPreview: editAt,
    canActivate: (i) => {
      if (isDomains) {
        const rule = filteredDomainRules[i]
        return Boolean(rule && !busyKeys.has(`save-dom:${rule.id}`) && !busyKeys.has(`del-dom:${rule.id}`))
      }
      const rule = filteredAppRules[i]
      return Boolean(rule && !busyKeys.has(`save-app:${rule.id}`) && !busyKeys.has(`del-app:${rule.id}`))
    },
    disabled: listDisabled
  })

  const limit = useProgressiveRows(scrollRef, { count, activeIndex: nav.index, resetKey: `${rulesKind}|${ruleQuery}` })

  if (count === 0) {
    const filtering = ruleQuery.trim().length > 0
    if (filtering) {
      return (
        <QuietEmptyState
          compact
          art={null}
          title={isDomains ? '无匹配域名规则' : '无匹配应用规则'}
          action={{ label: '清除筛选', icon: 'close', onClick: onClearRuleQuery }}
          dataAttrs={{ 'data-dhl-part': 'routing-empty-filter', 'data-fx-row': 'item' }}
        />
      )
    }
    return (
      <QuietEmptyState
        art={<RoutingEmptyArt />}
        title={isDomains ? '还没有域名规则' : '还没有应用规则'}
        description={isDomains ? '为常用站点指定固定出口' : '为常用应用指定固定出口'}
        action={{
          label: '添加规则',
          icon: 'plus',
          onClick: isDomains ? onOpenNewDomainForm : onOpenNewAppForm
        }}
        dataAttrs={{ 'data-dhl-part': isDomains ? 'routing-empty-domain-rules' : 'routing-empty-app-rules', 'data-fx-row': 'item' }}
      />
    )
  }

  return (
    <div
      ref={nav.listRef}
      className="routing-view routing-list quiet-list pb-2"
      role="listbox"
      tabIndex={0}
      data-quiet-focus-root=""
      data-quiet-kbd={nav.kbd ? 'true' : undefined}
      aria-label={isDomains ? '域名规则' : '应用规则'}
      onKeyDown={nav.onKeyDown}
      onPointerMove={nav.onPointerMove}
    >
      {isDomains
        ? filteredDomainRules.slice(0, limit).map((rule, idx) => (
            <DomainRuleRow
              key={rule.id}
              rule={rule}
              idx={idx}
              selected={idx === nav.index}
              rowBusy={busyKeys.has(`save-dom:${rule.id}`) || busyKeys.has(`del-dom:${rule.id}`)}
              overlap={domainOverlaps.get(rule.id)}
              tieredDomMounted={snapshot.tieredDomMounted}
              connected={snapshot.connected}
              profiles={profiles}
              validGroupNames={validGroupNames}
              targetSelectOptions={targetSelectOptions}
              onSelectIndex={nav.setIndex}
              onOpenOutletPicker={onOpenOutletPicker}
              onSaveDomainRule={onSaveDomainRule}
              onEditDomainRule={onEditDomainRule}
              onRemoveDomainRule={onRemoveDomainRule}
            />
          ))
        : filteredAppRules.slice(0, limit).map((rule, idx) => (
            <AppRuleRow
              key={rule.id}
              rule={rule}
              idx={idx}
              selected={idx === nav.index}
              rowBusy={busyKeys.has(`save-app:${rule.id}`) || busyKeys.has(`del-app:${rule.id}`)}
              profiles={profiles}
              targetSelectOptions={targetSelectOptions}
              onSelectIndex={nav.setIndex}
              onOpenOutletPicker={onOpenOutletPicker}
              onSaveAppRule={onSaveAppRule}
              onEditAppRule={onEditAppRule}
              onRemoveAppRule={onRemoveAppRule}
            />
          ))}
    </div>
  )
})

export default RulesManagementTab
