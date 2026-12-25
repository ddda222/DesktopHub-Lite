/**
 * FlClash 分流面板「快捷」视图（活跃网站 2 列网格、活跃应用与可滚动子域名列表）。
 */
import { useState } from 'react'
import Icon from '@/components/Icon'
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect'
import { OutletTriggerButton } from './OutletCascadePicker'
import {
  formatOutletShortLabel,
  outletToTargetMirror,
  resolveOutletStatus,
  resolveRuleOutlet
} from './routingHealth'
import type { CascadePickerState, QuickSection } from './routingPanelTypes'
import type {
  FlClashActiveApp,
  FlClashActiveDomain,
  FlClashProfileCatalogItem,
  FlClashSnapshot,
  RouteOutletSpec
} from './types'

export interface QuickRoutingTabProps {
  quickSection: QuickSection
  browserSites: FlClashActiveDomain[]
  otherApps: FlClashActiveApp[]
  profiles: FlClashProfileCatalogItem[]
  quickTargets: FlClashSnapshot['proxyGroups']
  targetSelectOptions: SelectOption[]
  busyKeys: Set<string>
  onOpenOutletPicker: (state: CascadePickerState) => void
  onQuickAssignDomain: (
    item: FlClashActiveDomain,
    target: string,
    outlet?: RouteOutletSpec
  ) => void | Promise<unknown>
  onQuickAssignDomainByHost: (
    domain: string,
    target: string,
    outlet?: RouteOutletSpec,
    includePresetExtras?: boolean
  ) => void | Promise<unknown>
  onQuickAssignApp: (
    item: FlClashActiveApp,
    target: string,
    outlet?: RouteOutletSpec
  ) => void | Promise<unknown>
}

export function QuickRoutingTab({
  quickSection,
  browserSites,
  otherApps,
  profiles,
  quickTargets,
  targetSelectOptions,
  busyKeys,
  onOpenOutletPicker,
  onQuickAssignDomain,
  onQuickAssignDomainByHost,
  onQuickAssignApp
}: QuickRoutingTabProps) {
  const [expandedAppName, setExpandedAppName] = useState<string | null>(null)

  const useSingleCol = browserSites.length <= 4
  const anyDistinctSiteLabel = browserSites.some((site) => {
    const lbl = (site.label ?? '').trim()
    return lbl.length > 0 && lbl.toLowerCase() !== site.domain.trim().toLowerCase()
  })

  return (
    <div className="routing-view flex flex-col gap-1 pb-2">
      {quickSection === 'sites' ? (
        browserSites.length ? (
          <div
            className={useSingleCol ? 'flex flex-col gap-1' : 'grid grid-cols-2 gap-1.5'}
            data-group="browser-sites"
          >
            {browserSites.map((item) => {
              const activeOutlet =
                item.configuredOutlet ??
                resolveRuleOutlet({ target: item.configuredTarget ?? item.currentTarget })
              const activeTarget = item.configuredTarget || item.currentTarget
              const outletStatus = resolveOutletStatus(activeOutlet, profiles)
              const isDirect =
                activeOutlet.kind === 'direct' || activeTarget.toUpperCase() === 'DIRECT'
              const isReject =
                activeOutlet.kind === 'reject' || activeTarget.toUpperCase() === 'REJECT'
              const pillTone =
                outletStatus.kind === 'profile_missing' ||
                outletStatus.kind === 'profile_error' ||
                isReject
                  ? {
                      bg: 'var(--danger-weak)',
                      color: 'var(--danger)',
                      border: 'color-mix(in srgb, var(--danger) 32%, transparent)',
                      dot: 'var(--danger)'
                    }
                  : outletStatus.kind === 'node_missing'
                    ? {
                        bg: 'var(--warning-weak)',
                        color: 'var(--warning)',
                        border: 'color-mix(in srgb, var(--warning) 32%, transparent)',
                        dot: 'var(--warning)'
                      }
                    : isDirect
                      ? {
                          bg: 'var(--success-weak)',
                          color: 'var(--success)',
                          border: 'color-mix(in srgb, var(--success) 32%, transparent)',
                          dot: 'var(--success)'
                        }
                      : {
                          bg: 'var(--glass-chip-bg)',
                          color: 'var(--text)',
                          border: 'var(--line-strong)',
                          dot: 'var(--accent)'
                        }
              const rawLabel = (item.label ?? '').trim()
              const rawDomain = item.domain.trim()
              const hasDistinctLabel =
                rawLabel.length > 0 && rawLabel.toLowerCase() !== rawDomain.toLowerCase()
              const siteName = hasDistinctLabel ? rawLabel : rawDomain
              const cardHeightClass = useSingleCol
                ? hasDistinctLabel
                  ? 'h-[38px]'
                  : 'h-[34px]'
                : anyDistinctSiteLabel
                  ? 'h-[38px]'
                  : 'h-[34px]'
              const shortLabel = formatOutletShortLabel(
                item.configuredOutlet,
                profiles,
                activeTarget
              )
              const openSitePicker = () => {
                if (profiles.length > 0) {
                  onOpenOutletPicker({
                    title: `切换 ${siteName} 出口`,
                    current: item.configuredOutlet ?? { kind: 'default' },
                    allowDefault: true,
                    allowDirect: true,
                    allowReject: true,
                    onSelect: (chosen) =>
                      void onQuickAssignDomain(item, outletToTargetMirror(chosen), chosen)
                  })
                  return
                }
                if (!quickTargets.length) return
                const curIdx = quickTargets.findIndex((g) => g.name === activeTarget)
                const nextGrp = quickTargets[(curIdx + 1) % quickTargets.length]
                if (nextGrp) void onQuickAssignDomain(item, nextGrp.name)
              }
              return (
                <div
                  key={item.domain}
                  className={`lg-glass-card flex ${cardHeightClass} items-center justify-between gap-1.5 rounded-control px-2.5 py-1 transition-colors hover:bg-[var(--glass-chip-hover-bg)]${
                    busyKeys.has(`dom:${item.domain}`)
                      ? ' opacity-60 pointer-events-none'
                      : ''
                  }`}
                >
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span
                      className={`truncate text-[11.5px] font-medium leading-tight text-ink${
                        hasDistinctLabel ? '' : ' font-mono'
                      }`}
                    >
                      {siteName}
                    </span>
                    {hasDistinctLabel ? (
                      <span className="truncate font-mono text-[9.5px] leading-tight text-ink-3">
                        {rawDomain}
                      </span>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className={`inline-flex h-[20px] ${
                      useSingleCol ? 'max-w-[148px]' : 'max-w-[92px]'
                    } flex-none items-center gap-1 rounded-full border px-1.5 text-[10px] font-semibold leading-none whitespace-nowrap transition-opacity hover:opacity-85 cursor-pointer`}
                    style={{
                      background: pillTone.bg,
                      color: pillTone.color,
                      borderColor: pillTone.border
                    }}
                    disabled={busyKeys.has(`dom:${item.domain}`)}
                    aria-label={`切换 ${siteName} 出口`}
                    onClick={openSitePicker}
                  >
                    <span
                      className="h-1.5 w-1.5 flex-none rounded-full"
                      style={{ background: pillTone.dot }}
                      aria-hidden="true"
                    />
                    <span className="truncate">{shortLabel}</span>
                  </button>
                </div>
              )
            })}
          </div>
        ) : (
          <p className="m-0 py-6 text-center text-xs text-ink-3">暂无活跃网站</p>
        )
      ) : otherApps.length ? (
        <div className="flex flex-col gap-1" data-group="other-apps">
          {otherApps.map((item) => {
            const activeTarget = item.configuredTarget || item.currentTarget
            const isDirect =
              item.configuredOutlet?.kind === 'direct' ||
              activeTarget.toUpperCase() === 'DIRECT'
            const isOpen = expandedAppName === item.processName
            return (
              <div
                key={item.processName}
                className={`lg-glass-card flex flex-col rounded-card transition-colors${
                  busyKeys.has(`app:${item.processName}`)
                    ? ' opacity-60 pointer-events-none'
                    : ''
                }`}
              >
                <div className="flex h-[32px] items-center justify-between gap-1.5 px-3 min-w-0">
                  <div className="flex min-w-0 flex-1 items-center gap-1">
                    {item.domains.length ? (
                      <button
                        type="button"
                        className={`routing-fold-btn flex-none inline-flex h-5 w-5 items-center justify-center rounded-badge text-ink-2 hover:bg-[var(--hover)] hover:text-ink cursor-pointer${
                          isOpen ? ' is-open' : ''
                        }`}
                        aria-expanded={isOpen}
                        aria-label={`展开或收起 ${item.processName} 访问网站`}
                        onClick={() =>
                          setExpandedAppName((prev) =>
                            prev === item.processName ? null : item.processName
                          )
                        }
                      >
                        <Icon name="chevron-right" size={11} />
                      </button>
                    ) : (
                      <span className="w-5 flex-none" aria-hidden="true" />
                    )}
                    <span className="min-w-0 truncate text-[11.5px] font-medium text-ink">
                      {item.processName}
                    </span>
                    {item.isRecentForeground ? (
                      <span className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px text-[9.5px] font-semibold text-ink">
                        当前
                      </span>
                    ) : null}
                    {item.domains.length ? (
                      <button
                        type="button"
                        className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px font-mono text-[9.5px] tabular-nums text-ink-3 hover:text-ink cursor-pointer"
                        onClick={() =>
                          setExpandedAppName((prev) =>
                            prev === item.processName ? null : item.processName
                          )
                        }
                      >
                        {item.domains.length} 站
                      </button>
                    ) : null}
                  </div>

                  <div className="flex flex-none items-center gap-1">
                    {profiles.length > 0 ? (
                      <OutletTriggerButton
                        outlet={item.configuredOutlet ?? null}
                        fallbackTarget={activeTarget}
                        profiles={profiles}
                        compact
                        maxWidthClass="max-w-[126px]"
                        disabled={busyKeys.has(`app:${item.processName}`)}
                        ariaLabel={`选择 ${item.processName} 出口`}
                        onClick={() =>
                          onOpenOutletPicker({
                            title: `选择 ${item.processName} 出口`,
                            current: item.configuredOutlet ?? { kind: 'default' },
                            allowDefault: true,
                            allowDirect: true,
                            allowReject: true,
                            onSelect: (chosen) =>
                              void onQuickAssignApp(
                                item,
                                outletToTargetMirror(chosen),
                                chosen
                              )
                          })
                        }
                      />
                    ) : (
                      <ThemedSelect
                        value={activeTarget}
                        options={targetSelectOptions}
                        size="xs"
                        className="min-w-[74px] max-w-[116px]"
                        disabled={busyKeys.has(`app:${item.processName}`)}
                        ariaLabel={`选择 ${item.processName} 出口`}
                        onChange={(val) => {
                          const t = String(val || '').trim()
                          if (t) void onQuickAssignApp(item, t)
                        }}
                      />
                    )}
                    <button
                      type="button"
                      className={`inline-flex h-6 items-center rounded-full border px-2 text-[10px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                        isDirect
                          ? 'border-success/35 bg-success-weak text-success font-semibold'
                          : 'lg-glass-chip text-ink-2 hover:text-success'
                      }`}
                      disabled={busyKeys.has(`app:${item.processName}`)}
                      onClick={() =>
                        void onQuickAssignApp(item, 'DIRECT', { kind: 'direct' })
                      }
                    >
                      直连
                    </button>
                  </div>
                </div>

                {isOpen && item.domains.length ? (
                  <div className="routing-app-domains flex flex-col gap-0.5 border-t border-line/60 bg-[var(--glass-chip-bg)]/50 py-1 pl-6 pr-3">
                    {item.domains.map((sub) => {
                      const subOutlet =
                        sub.configuredOutlet ??
                        resolveRuleOutlet({
                          target: sub.configuredTarget ?? sub.currentTarget
                        })
                      const subTarget = sub.configuredTarget || sub.currentTarget
                      const subBusy = busyKeys.has(`dom:${sub.domain}`)
                      return (
                        <div
                          key={sub.domain}
                          className="flex h-7 items-center justify-between gap-2 min-w-0"
                        >
                          <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-ink">
                            {sub.domain}
                          </span>
                          <span className="flex-none font-mono text-[9.5px] tabular-nums text-ink-3">
                            {sub.connectionCount}
                          </span>
                          {profiles.length > 0 ? (
                            <OutletTriggerButton
                              outlet={subOutlet}
                              fallbackTarget={subTarget}
                              profiles={profiles}
                              compact
                              maxWidthClass="max-w-[116px]"
                              disabled={subBusy}
                              ariaLabel={`切换 ${sub.domain} 出口`}
                              onClick={() =>
                                onOpenOutletPicker({
                                  title: `切换 ${sub.domain} 出口`,
                                  current: sub.configuredOutlet ?? { kind: 'default' },
                                  allowDefault: true,
                                  allowDirect: true,
                                  allowReject: true,
                                  onSelect: (chosen) =>
                                    void onQuickAssignDomainByHost(
                                      sub.domain,
                                      outletToTargetMirror(chosen),
                                      chosen,
                                      false
                                    )
                                })
                              }
                            />
                          ) : (
                            <ThemedSelect
                              value={subTarget}
                              options={targetSelectOptions}
                              size="xs"
                              className="min-w-[68px] max-w-[104px]"
                              disabled={subBusy}
                              ariaLabel={`切换 ${sub.domain} 出口`}
                              onChange={(val) => {
                                const t = String(val || '').trim()
                                if (t) {
                                  void onQuickAssignDomainByHost(sub.domain, t, undefined, false)
                                }
                              }}
                            />
                          )}
                        </div>
                      )
                    })}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : (
        <p className="m-0 py-6 text-center text-xs text-ink-3">暂无活跃应用</p>
      )}
    </div>
  )
}
