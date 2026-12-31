/**
 * 快捷页应用行的子域名侧板：列出该应用最近访问的域名、连接数与各自出口（行尾出口触发器 / 下拉）。
 */
import { useEffect, useRef } from 'react'
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect'
import { QuietPreviewSheet } from '@/components/quiet/QuietPreviewSheet'
import { OutletTriggerButton } from './OutletCascadePicker'
import { RoutingSheetHeading } from './RoutingQuietParts'
import { outletToTargetMirror, resolveRuleOutlet } from './routingHealth'
import type { CascadePickerState } from './routingPanelTypes'
import type { FlClashActiveApp, FlClashProfileCatalogItem, RouteOutletSpec } from './types'

export interface AppDomainsSheetProps {
  app: FlClashActiveApp
  profiles: FlClashProfileCatalogItem[]
  targetSelectOptions: SelectOption[]
  busyKeys: Set<string>
  statusText?: string | null
  onClose: () => void
  onOpenOutletPicker: (state: CascadePickerState) => void
  onQuickAssignDomainByHost: (
    domain: string,
    target: string,
    outlet?: RouteOutletSpec,
    includePresetExtras?: boolean
  ) => void | Promise<unknown>
}

export function AppDomainsSheet({
  app,
  profiles,
  targetSelectOptions,
  busyKeys,
  statusText,
  onClose,
  onOpenOutletPicker,
  onQuickAssignDomainByHost
}: AppDomainsSheetProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)

  // 侧板打开时将焦点移入宿主，避免焦点留在底层列表导致按键穿透
  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      const host = hostRef.current
      if (!host) return
      const ae = document.activeElement
      if (ae && host.contains(ae)) return
      host.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(raf)
  }, [app.processName])

  return (
    <div
      ref={hostRef}
      tabIndex={-1}
      data-fx-ignore="true"
      data-island-keep-open="true"
      className="routing-sheet-host"
    >
      <QuietPreviewSheet
        mode="overlay"
        title={`${app.processName} 访问的站点`}
        contentKey={app.processName}
        footMeta={`${app.domains.length} 个站点`}
        status={statusText}
        onClose={onClose}
        dataAttrs={{ 'data-dhl-part': 'routing-app-domains' }}
      >
        <RoutingSheetHeading>
          <span className="font-mono">{app.processName}</span>
        </RoutingSheetHeading>
        <div className="routing-domain-list" role="list" aria-label={`${app.processName} 访问的站点`}>
          {app.domains.map((sub) => {
            const subOutlet =
              sub.configuredOutlet ?? resolveRuleOutlet({ target: sub.configuredTarget ?? sub.currentTarget })
            const subTarget = sub.configuredTarget || sub.currentTarget
            const subBusy = busyKeys.has(`dom:${sub.domain}`)
            return (
              <div key={sub.domain} className="routing-domain-row" role="listitem" aria-busy={subBusy || undefined}>
                <span className="routing-domain-name" title={sub.domain}>
                  {sub.domain}
                </span>
                <span className="routing-domain-conn" title="连接数">
                  {sub.connectionCount}
                </span>
                {profiles.length > 0 ? (
                  <OutletTriggerButton
                    outlet={subOutlet}
                    fallbackTarget={subTarget}
                    profiles={profiles}
                    compact
                    maxWidthClass="max-w-[148px]"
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
                          void onQuickAssignDomainByHost(sub.domain, outletToTargetMirror(chosen), chosen, false)
                      })
                    }
                  />
                ) : (
                  <ThemedSelect
                    value={subTarget}
                    options={targetSelectOptions}
                    size="xs"
                    className="min-w-[68px] max-w-[116px]"
                    disabled={subBusy}
                    ariaLabel={`切换 ${sub.domain} 出口`}
                    onChange={(val) => {
                      const t = String(val || '').trim()
                      if (t) void onQuickAssignDomainByHost(sub.domain, t, undefined, false)
                    }}
                  />
                )}
              </div>
            )
          })}
        </div>
      </QuietPreviewSheet>
    </div>
  )
}
