/**
 * FlClash 分流面板「订阅」视图（跨配置代理池、健康状态、单订阅免打扰与活跃出口槽位）。
 */
import { UiButton } from '@/components/UiButton'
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
}

export function ProxyPoolsTab({
  profiles,
  slotAssignments,
  slotCapacity,
  defaultOutletSpec,
  busyKeys,
  onToggleProfileMuted,
  onSetDefaultOutlet
}: ProxyPoolsTabProps) {
  return (
    <div className="routing-view flex flex-col gap-1.5 pb-2">
      {profiles.length > 0 ? (
        <div className="flex flex-col gap-1">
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
            return (
              <div
                key={prof.profileId}
                className={`lg-glass-card flex items-center justify-between gap-2 rounded-card px-3 py-2${
                  isMuted ? ' opacity-75' : ''
                }`}
              >
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className={`h-1.5 w-1.5 flex-none rounded-full ${dotCls}`} aria-hidden="true" />
                    <strong className="min-w-0 truncate text-[11.5px] font-semibold text-ink">
                      {prof.label || prof.prefix}
                    </strong>
                    {prof.isActive ? (
                      <span className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px text-[9.5px] text-ink-2">
                        当前
                      </span>
                    ) : null}
                    <span
                      className={`flex-none rounded-badge px-1 py-px text-[9.5px] font-medium ${
                        prof.hasUniversalHook
                          ? 'bg-success-weak text-success'
                          : 'bg-warning-weak text-warning'
                      }`}
                    >
                      {prof.hasUniversalHook ? '已接管' : '未接管'}
                    </span>
                    {isMuted ? (
                      <span className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px text-[9.5px] text-ink-3">
                        免打扰
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2 pl-3 font-mono text-[10px] tabular-nums text-ink-3">
                    {(() => {
                      const nodesText = `${prof.aliveNodes}/${prof.totalNodes} 节点`
                      const remainingText = formatProfileRemaining(prof)
                      return (
                        <>
                          <span>{nodesText}</span>
                          {remainingText && remainingText !== nodesText ? (
                            <span>{remainingText}</span>
                          ) : null}
                        </>
                      )
                    })()}
                    {expText ? <span>{expText}</span> : null}
                  </div>
                </div>

                <div className="flex flex-none items-center gap-1">
                  <UiButton
                    variant="secondary"
                    size="sm"
                    active={isMuted}
                    disabled={muteBusy}
                    aria-pressed={isMuted}
                    onClick={() =>
                      void onToggleProfileMuted({
                        profileId: prof.profileId,
                        targetName: prof.label,
                        muted: !isMuted
                      })
                    }
                  >
                    {isMuted ? '恢复提醒' : '免打扰'}
                  </UiButton>
                  <UiButton
                    variant={isDef ? 'primary' : 'secondary'}
                    size="sm"
                    className={isDef ? 'routing-cta-btn' : ''}
                    disabled={busyKeys.has('mode-switch') || isDef}
                    onClick={() =>
                      void onSetDefaultOutlet({
                        kind: 'profile_auto',
                        profileId: prof.profileId,
                        profileLabel: prof.label
                      })
                    }
                  >
                    {isDef ? '默认' : '设为默认'}
                  </UiButton>
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <p className="m-0 py-6 text-center text-xs text-ink-3">
          未发现 FlClash 已导入配置
        </p>
      )}

      {slotAssignments.length > 0 ? (
        <div className="lg-glass-card flex flex-col gap-1 rounded-card p-3">
          <div className="flex items-center justify-between text-[10.5px] font-medium text-ink-2">
            <span>活跃出口槽位</span>
            <span className="font-mono tabular-nums">
              {slotAssignments.length}/{slotCapacity}
            </span>
          </div>
          <div className="flex flex-col gap-0.5">
            {slotAssignments.map((slot) => (
              <div
                key={slot.slotName}
                className="flex items-center justify-between gap-2 text-[10px] min-w-0"
              >
                <span className="flex-none font-mono text-ink-3">{slot.slotName}</span>
                <span className="min-w-0 flex-1 truncate text-ink">
                  {formatOutletShortLabel(slot.outlet, profiles)}
                </span>
                <span
                  className={`flex-none rounded-badge px-1 py-px font-mono text-[9.5px] tabular-nums ${
                    slot.fallbackUsed
                      ? 'bg-warning-weak text-warning'
                      : 'bg-[var(--glass-chip-bg)] text-ink-2'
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
