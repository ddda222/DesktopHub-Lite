/**
 * FlClash 分流面板「订阅」视图：订阅分组标题（全部测速 / 全部更新）+ 安静订阅行（↵ 选节点，悬停设默认 / 免打扰）
 * + 出口槽位紧凑字段行。
 */
import { QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import { QuietRow, QuietRowButton, QuietRowSub, QuietRowTitle } from '@/components/quiet/QuietRow'
import { RbBellToggle, RbStatusMark } from '@/components/rb'
import { useDelayedLoading } from '@/lib/useDelayedLoading'
import { useWidthLock } from '@/lib/useWidthLock'
import { RoutingEmptyArt, RoutingSectionRow } from './RoutingQuietParts'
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
  onTestProfileDelay: (profileId?: string | null) => void | Promise<unknown>
  onUpdateProfileSubscription: (profileId?: string | null) => void | Promise<unknown>
  onRefresh: () => void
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
  onTestProfileDelay,
  onUpdateProfileSubscription,
  onRefresh
}: ProxyPoolsTabProps) {
  const batchDelayBusy = busyKeys.has('delay:all')
  const batchUpdateBusy = busyKeys.has('update:all')
  const showDelaySpin = useDelayedLoading(batchDelayBusy)
  const showUpdateSpin = useDelayedLoading(batchUpdateBusy)
  const delayLock = useWidthLock(showDelaySpin)
  const updateLock = useWidthLock(showUpdateSpin)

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
          <RoutingSectionRow
            label={
              <>
                订阅 · <span className="tabular-nums">{profiles.length}</span>
              </>
            }
            trailing={
              <>
                <QuietRowButton
                  ref={delayLock.ref}
                  style={delayLock.style}
                  icon={showDelaySpin ? undefined : 'swap'}
                  disabled={batchDelayBusy || batchUpdateBusy}
                  title="并发测试全部订阅节点延迟"
                  onClick={() => void onTestProfileDelay(null)}
                >
                  {showDelaySpin ? <RbStatusMark status="running" size={12} /> : null}
                  <span>{showDelaySpin ? '测速中…' : '全部测速'}</span>
                </QuietRowButton>
                <QuietRowButton
                  ref={updateLock.ref}
                  style={updateLock.style}
                  icon={showUpdateSpin ? undefined : 'refresh'}
                  disabled={batchUpdateBusy || batchDelayBusy}
                  title="拉取全部远程订阅最新节点与余量"
                  onClick={() => void onUpdateProfileSubscription(null)}
                >
                  {showUpdateSpin ? <RbStatusMark status="running" size={12} /> : null}
                  <span>{showUpdateSpin ? '更新中…' : '全部更新'}</span>
                </QuietRowButton>
              </>
            }
          />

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
                      <QuietRowTitle
                        trailing={
                          prof.isActive || isDef || isMuted ? (
                            <>
                              {prof.isActive ? <span className="routing-badge">当前</span> : null}
                              {isDef ? <span className="routing-badge">默认</span> : null}
                              {isMuted ? <span className="routing-badge">免打扰</span> : null}
                            </>
                          ) : undefined
                        }
                      >
                        {name}
                      </QuietRowTitle>
                      <QuietRowSub className="font-mono tabular-nums">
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
                  primaryLabel="选节点"
                  onSelect={() => nav.setIndex(idx)}
                  onActivate={() => onOpenProfilePicker(prof)}
                  actions={
                    <>
                      <QuietRowButton
                        className="min-w-[48px]"
                        pressed={isDef}
                        disabled={busyKeys.has('mode-switch') || isDef}
                        aria-label={isDef ? `${name} 已是默认出口` : `将 ${name} 设为默认出口`}
                        onClick={(e) => {
                          e.stopPropagation()
                          void onSetDefaultOutlet({
                            kind: 'profile_auto',
                            profileId: prof.profileId,
                            profileLabel: prof.label
                          })
                        }}
                      >
                        {isDef ? '默认' : '设默认'}
                      </QuietRowButton>
                      <span
                        data-quiet-interactive=""
                        className="inline-flex"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <RbBellToggle
                          compact
                          pressed={isMuted}
                          disabled={muteBusy}
                          className="routing-bell"
                          title={isMuted ? '恢复告警提醒' : '设为免打扰'}
                          ariaLabel={isMuted ? `恢复 ${name} 提醒` : `${name} 免打扰`}
                          onChange={() =>
                            void onToggleProfileMuted({
                              profileId: prof.profileId,
                              targetName: prof.label,
                              muted: !isMuted
                            })
                          }
                        />
                      </span>
                    </>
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
          <RoutingSectionRow
            className="is-spaced"
            label={
              <>
                出口槽位 ·{' '}
                <span className={`tabular-nums${slotAssignments.length > slotCapacity ? ' text-warning' : ''}`}>
                  {slotAssignments.length}/{slotCapacity}
                </span>
              </>
            }
          />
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
