/**
 * FlClash 分流面板「订阅」视图（无框发丝线列表行 + 直达测速/更新按钮 + 16 槽位健康明细）。
 */
import Icon from '@/components/Icon'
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
  onTestProfileDelay,
  onUpdateProfileSubscription
}: ProxyPoolsTabProps) {
  const batchDelayBusy = busyKeys.has('delay:all')
  const batchUpdateBusy = busyKeys.has('update:all')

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
                type="button"
                className="dhl-btn-verb dhl-btn-verb-sm px-1.5"
                disabled={batchDelayBusy || batchUpdateBusy}
                title="并发测试全部订阅节点延迟"
                onClick={() => void onTestProfileDelay(null)}
              >
                <Icon
                  name="swap"
                  size={12}
                  className={batchDelayBusy ? 'animate-pulse text-accent' : ''}
                />
                <span>{batchDelayBusy ? '测速中…' : '全部测速'}</span>
              </button>
              <button
                type="button"
                className="dhl-btn-verb dhl-btn-verb-sm px-1.5"
                disabled={batchUpdateBusy || batchDelayBusy}
                title="拉取全部远程订阅最新节点与余量"
                onClick={() => void onUpdateProfileSubscription(null)}
              >
                <Icon
                  name="refresh"
                  size={12}
                  className={batchUpdateBusy ? 'animate-spin text-accent' : ''}
                />
                <span>{batchUpdateBusy ? '更新中…' : '全部更新'}</span>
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
              const dotCls = isMuted
                ? 'bg-ink-3'
                : prof.severity === 'error'
                  ? 'bg-danger'
                  : prof.severity === 'warning'
                    ? 'bg-warning'
                    : 'bg-success'
              const expText = formatExpiryBadge(prof.expireTimestamp)
              const muteBusy = busyKeys.has(`mute:${prof.profileId}`)
              const delayBusy = batchDelayBusy || busyKeys.has(`delay:${prof.profileId}`)
              const updateBusy = batchUpdateBusy || busyKeys.has(`update:${prof.profileId}`)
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
                  className={`dhl-row-flat flex min-h-[46px] items-center justify-between gap-2 px-1.5 py-1.5${
                    isMuted ? ' opacity-70' : ''
                  }`}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className={`h-1.5 w-1.5 flex-none rounded-full ${dotCls}`} aria-hidden="true" />
                      <strong className="min-w-0 truncate text-body font-medium text-ink">
                        {prof.label || prof.prefix}
                      </strong>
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
                  </div>

                  <div className="flex flex-none items-center gap-0.5">
                    <button
                      type="button"
                      className="dhl-btn-verb dhl-btn-verb-sm px-1"
                      disabled={delayBusy}
                      title="刷新延迟（并发测速该订阅节点）"
                      aria-label={`测速 ${prof.label || prof.prefix}`}
                      onClick={() => void onTestProfileDelay(prof.profileId)}
                    >
                      <Icon
                        name="swap"
                        size={12}
                        className={delayBusy ? 'animate-pulse text-accent' : ''}
                      />
                      <span>测速</span>
                    </button>
                    <button
                      type="button"
                      className="dhl-btn-verb dhl-btn-verb-sm px-1"
                      disabled={updateBusy}
                      title={
                        prof.hasRemoteUrl === false
                          ? '本地配置（无远程地址），点击重新扫描文件'
                          : '拉取最新订阅配置、节点与余量'
                      }
                      aria-label={`更新 ${prof.label || prof.prefix}`}
                      onClick={() => void onUpdateProfileSubscription(prof.profileId)}
                    >
                      <Icon
                        name="refresh"
                        size={12}
                        className={updateBusy ? 'animate-spin text-accent' : ''}
                      />
                      <span>更新</span>
                    </button>
                    <button
                      type="button"
                      className={`dhl-btn-verb dhl-btn-verb-sm px-1${isDef ? ' is-active' : ''}`}
                      disabled={busyKeys.has('mode-switch') || isDef}
                      onClick={() =>
                        void onSetDefaultOutlet({
                          kind: 'profile_auto',
                          profileId: prof.profileId,
                          profileLabel: prof.label
                        })
                      }
                    >
                      {isDef ? '默认' : '设默认'}
                    </button>
                    <button
                      type="button"
                      className={`dhl-btn-verb dhl-btn-verb-sm w-6 px-0${isMuted ? ' is-active' : ''}`}
                      disabled={muteBusy}
                      aria-pressed={isMuted}
                      title={isMuted ? '恢复告警提醒' : '设为免打扰'}
                      aria-label={isMuted ? `恢复 ${prof.label || prof.prefix} 提醒` : `${prof.label || prof.prefix} 免打扰`}
                      onClick={() =>
                        void onToggleProfileMuted({
                          profileId: prof.profileId,
                          targetName: prof.label,
                          muted: !isMuted
                        })
                      }
                    >
                      <Icon name={isMuted ? 'bell' : 'bell-dnd'} size={12} />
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
