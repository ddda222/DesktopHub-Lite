/**
 * FlClash 分流面板「订阅」视图（无框发丝线极简订阅行：点击直呼级联节点面板 + 设默认/免打扰 + 16 槽位健康明细）。
 */
import Icon from '@/components/Icon'
import { OverflowTooltip } from '@/components/OverflowTooltip'
import { RbBellToggle, RbStatusMark } from '@/components/rb'
import { useDelayedLoading } from '@/lib/useDelayedLoading'
import { useWidthLock } from '@/lib/useWidthLock'
import {
  formatExpiryBadge,
  formatOutletShortLabel,
  formatProfileRemaining
} from './routingHealth'
import type { FlClashProfileCatalogItem, RouteOutletSpec, SlotAssignmentInfo } from './types'

export interface ProxyPoolsTabProps {
  profiles: FlClashProfileCatalogItem[]
  slotAssignments: SlotAssignmentInfo[]
  slotCapacity: number
  defaultOutletSpec: RouteOutletSpec
  busyKeys: Set<string>
  onToggleProfileMuted: (params: {
    profileId?: string | null
    targetName?: string | null
    muted: boolean
  }) => void | Promise<unknown>
  onSetDefaultOutlet: (outlet: RouteOutletSpec) => void | Promise<unknown>
  onOpenProfilePicker: (profile: FlClashProfileCatalogItem) => void
  onTestProfileDelay: (profileId?: string | null) => void | Promise<unknown>
  onUpdateProfileSubscription: (profileId?: string | null) => void | Promise<unknown>
}

function delayToneClass(ms: number): string {
  if (ms < 200) return 'text-success'
  if (ms < 500) return 'text-warning'
  return 'text-danger'
}

export function ProxyPoolsTab({
  profiles,
  slotAssignments,
  slotCapacity,
  defaultOutletSpec,
  busyKeys,
  onToggleProfileMuted,
  onSetDefaultOutlet,
  onOpenProfilePicker,
  onTestProfileDelay,
  onUpdateProfileSubscription
}: ProxyPoolsTabProps) {
  const batchDelayBusy = busyKeys.has('delay:all')
  const batchUpdateBusy = busyKeys.has('update:all')
  const showDelaySpin = useDelayedLoading(batchDelayBusy)
  const showUpdateSpin = useDelayedLoading(batchUpdateBusy)
  const delayLock = useWidthLock(showDelaySpin)
  const updateLock = useWidthLock(showUpdateSpin)

  return (
    <div className="routing-view flex flex-col gap-2 pb-2">
      {profiles.length > 0 ? (
        <>
          <div
            data-fx-row="item"
            className="flex items-center justify-between gap-2 px-1.5 pb-1 border-b border-line"
          >
            <span className="text-ctrl font-medium text-ink-2 tabular-nums">
              订阅池 ({profiles.length})
            </span>
            <div className="flex items-center gap-1 flex-none">
              <button
                ref={delayLock.ref}
                style={delayLock.style}
                type="button"
                className="dhl-btn-verb dhl-btn-verb-sm px-1.5"
                disabled={batchDelayBusy || batchUpdateBusy}
                title="并发测试全部订阅节点延迟"
                onClick={() => void onTestProfileDelay(null)}
              >
                {showDelaySpin ? (
                  <RbStatusMark status="running" size={12} />
                ) : (
                  <Icon name="swap" size={12} />
                )}
                <span>{showDelaySpin ? '测速中…' : '全部测速'}</span>
              </button>
              <button
                ref={updateLock.ref}
                style={updateLock.style}
                type="button"
                className="dhl-btn-verb dhl-btn-verb-sm px-1.5"
                disabled={batchUpdateBusy || batchDelayBusy}
                title="拉取全部远程订阅最新节点与余量"
                onClick={() => void onUpdateProfileSubscription(null)}
              >
                {showUpdateSpin ? (
                  <RbStatusMark status="running" size={12} />
                ) : (
                  <Icon name="refresh" size={12} />
                )}
                <span>{showUpdateSpin ? '更新中…' : '全部更新'}</span>
              </button>
            </div>
          </div>

          <div className="flex flex-col">
            {profiles.map((prof) => {
              const isDef =
                (defaultOutletSpec.kind === 'profile_auto' ||
                  defaultOutletSpec.kind === 'profile_node') &&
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
              const expText = formatExpiryBadge(prof.expireTimestamp)
              const muteBusy = busyKeys.has(`mute:${prof.profileId}`)
              const nodesText = `${prof.aliveNodes}/${prof.totalNodes} 节点`
              const remainingText = formatProfileRemaining(prof)
              const minDelay =
                typeof prof.minDelayMs === 'number' && prof.minDelayMs > 0
                  ? prof.minDelayMs
                  : null
              return (
                <div
                  key={prof.profileId}
                  data-fx-row="item"
                  className={`dhl-row-flat group flex min-h-[46px] items-center justify-between gap-2 px-1.5 py-1.5${
                    isMuted ? ' opacity-70' : ''
                  }`}
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-inner border-0 bg-transparent p-0 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--focus-ring)]"
                    aria-label={`查看 ${prof.label || prof.prefix} 节点与测速`}
                    onClick={() => onOpenProfilePicker(prof)}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <RbStatusMark status={statusKind} size={12} />
                      <OverflowTooltip
                        as="strong"
                        text={prof.label || prof.prefix}
                        group="routing-pools"
                        className="min-w-0 truncate text-body font-medium text-ink"
                      />
                      {prof.isActive ? (
                        <span className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px text-meta text-ink-2">
                          当前
                        </span>
                      ) : null}
                      {isMuted ? (
                        <span className="flex-none text-meta text-ink-3">免打扰</span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0 pl-3 font-mono text-meta tabular-nums text-ink-3">
                      <span>{nodesText}</span>
                      {minDelay !== null ? (
                        <span className={`font-medium ${delayToneClass(minDelay)}`}>
                          {minDelay} ms
                        </span>
                      ) : null}
                      {remainingText && remainingText !== nodesText ? <span>{remainingText}</span> : null}
                      {expText ? <span>{expText}</span> : null}
                    </div>
                  </button>

                  <div
                    className="flex flex-none items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      className={`dhl-btn-verb dhl-btn-verb-sm min-w-[48px] px-1.5${isDef ? ' is-active' : ''}`}
                      disabled={busyKeys.has('mode-switch') || isDef}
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
                    </button>
                    <RbBellToggle
                      compact
                      pressed={isMuted}
                      disabled={muteBusy}
                      className="dhl-btn-verb-sm w-6 px-0"
                      title={isMuted ? '恢复告警提醒' : '设为免打扰'}
                      ariaLabel={isMuted ? `恢复 ${prof.label || prof.prefix} 提醒` : `${prof.label || prof.prefix} 免打扰`}
                      onChange={() =>
                        void onToggleProfileMuted({
                          profileId: prof.profileId,
                          targetName: prof.label,
                          muted: !isMuted
                        })
                      }
                    />
                    <button
                      type="button"
                      className="inline-flex h-6 w-5 flex-none items-center justify-center rounded-inner border-0 bg-transparent p-0 text-ink-3 transition-colors group-hover:text-ink cursor-pointer"
                      aria-label={`展开 ${prof.label || prof.prefix} 节点列表`}
                      onClick={(e) => {
                        e.stopPropagation()
                        onOpenProfilePicker(prof)
                      }}
                    >
                      <Icon name="chevron-right" size={13} />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </>
      ) : (
        <p data-fx-row="item" className="m-0 py-8 text-center text-xs text-ink-3">
          未发现 FlClash 已导入配置
        </p>
      )}

      {slotAssignments.length > 0 ? (
        <div className="flex flex-col gap-1 pt-1">
          <div data-fx-row="item" className="flex items-center justify-between px-1.5 pb-1 border-b border-line text-ctrl font-medium text-ink-2">
            <span>活跃出口槽位</span>
            <span className="font-mono text-meta tabular-nums text-ink-3">
              {slotAssignments.length}/{slotCapacity}
            </span>
          </div>
          <div className="flex flex-col">
            {slotAssignments.map((slot) => (
              <div
                key={slot.slotName}
                data-fx-row="item"
                className="dhl-row-flat flex h-7 items-center justify-between gap-2 px-1.5 text-meta min-w-0"
              >
                <span className="flex-none font-mono text-ink-3">{slot.slotName}</span>
                <span className="min-w-0 flex-1 truncate text-ink">
                  {formatOutletShortLabel(slot.outlet, profiles)}
                </span>
                <span
                  className={`flex-none font-mono text-meta tabular-nums ${
                    slot.fallbackUsed ? 'text-warning' : 'text-ink-3'
                  }`}
                >
                  {slot.fallbackUsed ? '已回退' : `${slot.ruleCount} 规则`}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}
