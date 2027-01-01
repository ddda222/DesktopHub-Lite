/**
 * FlClash 分流面板「订阅」视图：安静订阅行（↵ 选节点；悬停「选节点」+ ···：设默认 / 免打扰）+ 出口槽位紧凑字段行。
 * 全部测速 / 全部更新的入口在页头，文案与忙碌态由 poolBatchState 提供。
 */
import { QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import { QuietMoreMenu } from '@/components/quiet/QuietMoreMenu'
import { QuietRow, QuietRowButton, QuietRowSub, QuietRowTitle, QuietSectionLabel } from '@/components/quiet/QuietRow'
import { RbStatusMark } from '@/components/rb'
import { RoutingEmptyArt } from './RoutingQuietParts'
import { formatExpiryBadge, formatOutletShortLabel, formatProfileRemaining } from './routingHealth'
import type { FlClashProfileCatalogItem, RouteOutletSpec, SlotAssignmentInfo } from './types'
import { useRoutingListNav } from './useRoutingListNav'

export interface ProxyPoolsTabProps {
  profiles: FlClashProfileCatalogItem[]
  slotAssignments: SlotAssignmentInfo[]
  slotCapacity: number
  defaultOutletSpec: RouteOutletSpec
  busyKeys: Set<string>
  listDisabled?: boolean
  onToggleProfileMuted: (params: {
    profileId?: string | null
    targetName?: string | null
    muted: boolean
  }) => void | Promise<unknown>
  onSetDefaultOutlet: (outlet: RouteOutletSpec) => void | Promise<unknown>
  onOpenProfilePicker: (profile: FlClashProfileCatalogItem) => void
  onRefresh: () => void
}

/** 页头「全部更新」与 ··· 里「全部测速」共用的批量忙碌态与文案。 */
export function poolBatchState(busyKeys: ReadonlySet<string>) {
  const delayBusy = busyKeys.has('delay:all')
  const updateBusy = busyKeys.has('update:all')
  return {
    delayBusy,
    updateBusy,
    disabled: delayBusy || updateBusy,
    delayLabel: delayBusy ? '测速中…' : '全部测速',
    updateLabel: updateBusy ? '更新中…' : '全部更新'
  }
}

function delayTone(ms: number): 'success' | 'warning' | 'danger' {
  if (ms < 200) return 'success'
  if (ms < 500) return 'warning'
  return 'danger'
}

export function ProxyPoolsTab({
  profiles,
  slotAssignments,
  slotCapacity,
  defaultOutletSpec,
  busyKeys,
  listDisabled = false,
  onToggleProfileMuted,
  onSetDefaultOutlet,
  onOpenProfilePicker,
  onRefresh
}: ProxyPoolsTabProps) {
  const { delayBusy: batchDelayBusy, updateBusy: batchUpdateBusy } = poolBatchState(busyKeys)

  const nav = useRoutingListNav({
    count: profiles.length,
    resetKey: 'pools',
    onActivate: (i) => {
      const prof = profiles[i]
      if (prof) onOpenProfilePicker(prof)
    },
    disabled: listDisabled
  })

  return (
    <div className="routing-view flex flex-col pb-2">
      {profiles.length > 0 ? (
        <>
          <div
            ref={nav.listRef}
            className="routing-list quiet-list"
            role="listbox"
            tabIndex={0}
            data-quiet-focus-root=""
            data-quiet-kbd={nav.kbd ? 'true' : undefined}
            aria-label="订阅"
            onKeyDown={nav.onKeyDown}
            onPointerMove={nav.onPointerMove}
          >
            {profiles.map((prof, idx) => {
              const isDef =
                (defaultOutletSpec.kind === 'profile_auto' || defaultOutletSpec.kind === 'profile_node') &&
                defaultOutletSpec.profileId === prof.profileId
              const isMuted = Boolean(prof.muted)
              const profBusy =
                busyKeys.has(`delay:${prof.profileId}`) ||
                busyKeys.has(`update:${prof.profileId}`) ||
                batchDelayBusy ||
                batchUpdateBusy
              const statusKind = profBusy
                ? 'running'
                : isMuted
                  ? 'idle'
                  : prof.severity === 'error'
                    ? 'error'
                    : prof.severity === 'warning'
                      ? 'warning'
                      : 'success'
              const name = prof.label || prof.prefix
              const expText = formatExpiryBadge(prof.expireTimestamp)
              const muteBusy = busyKeys.has(`mute:${prof.profileId}`)
              const nodesText = `${prof.aliveNodes}/${prof.totalNodes} 节点`
              const remainingText = formatProfileRemaining(prof)
              const minDelay =
                typeof prof.minDelayMs === 'number' && prof.minDelayMs > 0 ? prof.minDelayMs : null
              return (
                <QuietRow
                  key={prof.profileId}
                  index={idx}
                  selected={idx === nav.index}
                  size="dense"
                  ariaLabel={`查看 ${name} 节点与测速`}
                  dimmed={isMuted}
                  lead={<RbStatusMark status={statusKind} size={12} />}
                  main={
                    <>
                      <QuietRowTitle>{name}</QuietRowTitle>
                      <QuietRowSub className="tabular-nums">
                        {prof.isActive ? '当前 · ' : null}
                        {isDef ? '默认 · ' : null}
                        {isMuted ? '免打扰 · ' : null}
                        {nodesText}
                        {minDelay !== null ? (
                          <>
                            {' · '}
                            <span className="routing-delay" data-tone={delayTone(minDelay)}>
                              {minDelay} ms
                            </span>
                          </>
                        ) : null}
                        {remainingText && remainingText !== nodesText ? ` · ${remainingText}` : null}
                        {expText ? ` · ${expText}` : null}
                      </QuietRowSub>
                    </>
                  }
                  onSelect={() => nav.setIndex(idx)}
                  onActivate={() => onOpenProfilePicker(prof)}
                  stackedTrail
                  actions={
                    <QuietRowButton
                      className="calm-primary"
                      aria-label={`${name} 选节点`}
                      onClick={(e) => {
                        e.stopPropagation()
                        onOpenProfilePicker(prof)
                      }}
                    >
                      选节点
                    </QuietRowButton>
                  }
                  menuSlot={
                    <QuietMoreMenu
                      variant="row"
                      ariaLabel={`${name} 更多操作`}
                      items={[
                        {
                          type: 'action',
                          id: 'default',
                          label: isDef ? '已是默认出口' : '设为默认出口',
                          icon: 'check',
                          disabled: busyKeys.has('mode-switch') || isDef,
                          onSelect: () =>
                            void onSetDefaultOutlet({
                              kind: 'profile_auto',
                              profileId: prof.profileId,
                              profileLabel: prof.label
                            })
                        },
                        {
                          type: 'toggle',
                          id: 'mute',
                          label: '免打扰',
                          icon: 'bell',
                          checked: isMuted,
                          disabled: muteBusy,
                          onToggle: (muted) =>
                            void onToggleProfileMuted({
                              profileId: prof.profileId,
                              targetName: prof.label,
                              muted
                            })
                        }
                      ]}
                    />
                  }
                  dataAttrs={{ 'data-dhl-part': 'routing-row', 'data-row-kind': 'profile', 'data-fx-row': 'item' }}
                />
              )
            })}
          </div>
        </>
      ) : (
        <QuietEmptyState
          art={<RoutingEmptyArt />}
          title="未发现订阅"
          description="在 FlClash 导入配置后刷新"
          action={{ label: '刷新', icon: 'refresh', onClick: onRefresh }}
          dataAttrs={{ 'data-dhl-part': 'routing-empty-pools', 'data-fx-row': 'item' }}
        />
      )}

      {slotAssignments.length > 0 ? (
        <>
          <QuietSectionLabel className="routing-slot-label">出口槽位</QuietSectionLabel>
          <div className="routing-slot-list" role="list" aria-label="活跃出口槽位">
            {slotAssignments.map((slot) => (
              <div key={slot.slotName} role="listitem" data-fx-row="item" className="routing-slot-row">
                <span className="routing-slot-name">{slot.slotName}</span>
                <span className="routing-slot-outlet">{formatOutletShortLabel(slot.outlet, profiles)}</span>
                <span className="routing-slot-meta" data-tone={slot.fallbackUsed ? 'warning' : undefined}>
                  {slot.fallbackUsed ? '已回退' : `${slot.ruleCount} 规则`}
                </span>
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  )
}
