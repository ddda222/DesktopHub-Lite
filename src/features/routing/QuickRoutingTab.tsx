/**
 * FlClash 分流面板「快捷」视图（无框发丝线列表行 + 悬停原位显露切出口/直连操作，保留活跃应用子域名展开）。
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

  return (
    <div className="routing-view flex flex-col pb-2">
      {quickSection === 'sites' ? (
        browserSites.length ? (
          <div className="flex flex-col" data-group="browser-sites">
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
              const dotColor =
                outletStatus.kind === 'profile_missing' ||
                outletStatus.kind === 'profile_error' ||
                isReject
                  ? 'var(--danger)'
                  : outletStatus.kind === 'node_missing'
                    ? 'var(--warning)'
                    : isDirect
                      ? 'var(--success)'
                      : 'var(--accent)'
              const labelToneClass =
                outletStatus.kind === 'profile_missing' ||
                outletStatus.kind === 'profile_error' ||
                isReject
                  ? 'text-danger'
                  : outletStatus.kind === 'node_missing'
                    ? 'text-warning'
                    : isDirect
                      ? 'text-success'
                      : 'text-ink-2'
              const rawLabel = (item.label ?? '').trim()
              const rawDomain = item.domain.trim()
              const hasDistinctLabel =
                rawLabel.length > 0 && rawLabel.toLowerCase() !== rawDomain.toLowerCase()
              const siteName = hasDistinctLabel ? rawLabel : rawDomain
              const shortLabel = formatOutletShortLabel(
                item.configuredOutlet,
                profiles,
                activeTarget
              )
              const isBusy = busyKeys.has(`dom:${item.domain}`)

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

              const toggleDirect = () => {
                if (isDirect) {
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
                  } else {
                    const fallback = quickTargets.find((g) => g.name !== 'DIRECT')?.name
                    if (fallback) void onQuickAssignDomain(item, fallback)
                  }
                  return
                }
                void onQuickAssignDomain(item, 'DIRECT', { kind: 'direct' })
              }

              return (
                <div
                  key={item.domain}
                  data-fx-row="item"
                  className={`dhl-row-flat dhl-row-swap-on-hover flex min-h-[38px] items-center justify-between gap-2 px-2 py-1${
                    isBusy ? ' opacity-55 pointer-events-none' : ''
                  }`}
                >
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span
                      className={`truncate text-body font-medium leading-tight text-ink${
                        hasDistinctLabel ? '' : ' font-mono'
                      }`}
                    >
                      {siteName}
                    </span>
                    {hasDistinctLabel ? (
                      <span className="truncate font-mono text-meta leading-tight text-ink-3">
                        {rawDomain}
                      </span>
                    ) : null}
                  </div>

                  <div className="relative flex flex-none items-center justify-end gap-1 min-w-[108px]">
                    <span
                      className={`dhl-row-rest-meta inline-flex max-w-[138px] items-center gap-1.5 text-meta font-medium whitespace-nowrap transition-opacity ${labelToneClass}`}
                    >
                      <span
                        className="h-1.5 w-1.5 flex-none rounded-full"
                        style={{ background: dotColor }}
                        aria-hidden="true"
                      />
                      <span className="truncate">{shortLabel}</span>
                    </span>

                    <span className="dhl-row-hover-actions absolute right-0 top-1/2 -translate-y-1/2">
                      <button
                        type="button"
                        className="dhl-btn-verb px-1.5"
                        disabled={isBusy}
                        aria-label={`切换 ${siteName} 出口`}
                        onClick={openSitePicker}
                      >
                        切出口
                      </button>
                      <button
                        type="button"
                        className={`dhl-btn-verb px-1.5${isDirect ? ' is-active' : ''}`}
                        disabled={isBusy}
                        onClick={toggleDirect}
                      >
                        {isDirect ? '代理' : '直连'}
                      </button>
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <p data-fx-row="item" className="m-0 py-8 text-center text-xs text-ink-3">暂无活跃网站</p>
        )
      ) : otherApps.length ? (
        <div className="flex flex-col" data-group="other-apps">
          {otherApps.map((item) => {
            const activeTarget = item.configuredTarget || item.currentTarget
            const isDirect =
              item.configuredOutlet?.kind === 'direct' ||
              activeTarget.toUpperCase() === 'DIRECT'
            const isOpen = expandedAppName === item.processName
            const isBusy = busyKeys.has(`app:${item.processName}`)
            return (
              <div
                key={item.processName}
                data-fx-row="item"
                className={`dhl-row-flat flex flex-col${
                  isBusy ? ' opacity-55 pointer-events-none' : ''
                }`}
              >
                <div className="flex h-[36px] items-center justify-between gap-2 px-1.5 min-w-0">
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
                    <span className="min-w-0 truncate text-body font-medium text-ink">
                      {item.processName}
                    </span>
                    {item.isRecentForeground ? (
                      <span className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px text-meta font-medium text-ink">
                        当前
                      </span>
                    ) : null}
                    {item.domains.length ? (
                      <button
                        type="button"
                        className="dhl-btn-verb h-5 min-h-5 px-1 font-mono !text-meta text-ink-2 tabular-nums"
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
                        maxWidthClass="max-w-[132px]"
                        disabled={isBusy}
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
                        disabled={isBusy}
                        ariaLabel={`选择 ${item.processName} 出口`}
                        onChange={(val) => {
                          const t = String(val || '').trim()
                          if (t) void onQuickAssignApp(item, t)
                        }}
                      />
                    )}
                    <button
                      type="button"
                      className={`dhl-btn-verb px-1.5${
                        isDirect ? ' is-active text-success' : ''
                      }`}
                      disabled={isBusy}
                      onClick={() =>
                        void onQuickAssignApp(item, 'DIRECT', { kind: 'direct' })
                      }
                    >
                      直连
                    </button>
                  </div>
                </div>

                {isOpen && item.domains.length ? (
                  <div className="routing-app-domains flex flex-col border-t border-line/60 py-1 pl-6 pr-2">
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
                          <span className="min-w-0 flex-1 truncate font-mono text-ctrl text-ink-2">
                            {sub.domain}
                          </span>
                          <span className="flex-none font-mono text-meta tabular-nums text-ink-3">
                            {sub.connectionCount}
                          </span>
                          {profiles.length > 0 ? (
                            <OutletTriggerButton
                              outlet={subOutlet}
                              fallbackTarget={subTarget}
                              profiles={profiles}
                              compact
                              maxWidthClass="max-w-[118px]"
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
        <p data-fx-row="item" className="m-0 py-8 text-center text-xs text-ink-3">暂无活跃应用</p>
      )}
    </div>
  )
}
