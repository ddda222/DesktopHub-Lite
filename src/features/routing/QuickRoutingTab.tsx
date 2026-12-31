/**
 * FlClash 分流面板「快捷」视图：安静列表行（QuietRow dense）+ 键盘导航。
 * - 网站行：首字母徽标 + 站名 / mono 域名，行尾常驻出口触发器（点击或 ↵ 切出口），悬停出现「直连 / 代理」；
 * - 应用行：进程名 + 当前徽标 + 站点数，行尾常驻出口触发器与「直连」，空格或预览钮打开子域名侧板。
 */
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect'
import { QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import {
  QuietRow,
  QuietRowButton,
  QuietRowGlyph,
  QuietRowMono,
  QuietRowSub,
  QuietRowTitle
} from '@/components/quiet/QuietRow'
import { OutletTriggerButton } from './OutletCascadePicker'
import { RoutingEmptyArt, RoutingListSkeleton, routingHueFor } from './RoutingQuietParts'
import { outletToTargetMirror, resolveRuleOutlet } from './routingHealth'
import type { CascadePickerState, QuickSection } from './routingPanelTypes'
import type {
  FlClashActiveApp,
  FlClashActiveDomain,
  FlClashProfileCatalogItem,
  FlClashSnapshot,
  RouteOutletSpec
} from './types'
import { useRoutingListNav } from './useRoutingListNav'

export interface QuickRoutingTabProps {
  quickSection: QuickSection
  browserSites: FlClashActiveDomain[]
  otherApps: FlClashActiveApp[]
  profiles: FlClashProfileCatalogItem[]
  quickTargets: FlClashSnapshot['proxyGroups']
  targetSelectOptions: SelectOption[]
  busyKeys: Set<string>
  connected: boolean
  loading: boolean
  errorText?: string | null
  appPreviewName?: string | null
  listDisabled?: boolean
  onRetry: () => void
  onOpenAppPreview: (processName: string | null) => void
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

function siteNameOf(item: FlClashActiveDomain) {
  const rawLabel = (item.label ?? '').trim()
  const rawDomain = item.domain.trim()
  const hasDistinctLabel = rawLabel.length > 0 && rawLabel.toLowerCase() !== rawDomain.toLowerCase()
  return { siteName: hasDistinctLabel ? rawLabel : rawDomain, rawDomain, hasDistinctLabel }
}

export function QuickRoutingTab({
  quickSection,
  browserSites,
  otherApps,
  profiles,
  quickTargets,
  targetSelectOptions,
  busyKeys,
  connected,
  loading,
  errorText,
  appPreviewName = null,
  listDisabled = false,
  onRetry,
  onOpenAppPreview,
  onOpenOutletPicker,
  onQuickAssignDomain,
  onQuickAssignApp
}: QuickRoutingTabProps) {
  const isSites = quickSection === 'sites'

  const openSitePicker = (item: FlClashActiveDomain) => {
    const activeTarget = item.configuredTarget || item.currentTarget
    const { siteName } = siteNameOf(item)
    if (profiles.length > 0) {
      onOpenOutletPicker({
        title: `切换 ${siteName} 出口`,
        current: item.configuredOutlet ?? { kind: 'default' },
        allowDefault: true,
        allowDirect: true,
        allowReject: true,
        onSelect: (chosen) => void onQuickAssignDomain(item, outletToTargetMirror(chosen), chosen)
      })
      return
    }
    if (!quickTargets.length) return
    const curIdx = quickTargets.findIndex((g) => g.name === activeTarget)
    const nextGrp = quickTargets[(curIdx + 1) % quickTargets.length]
    if (nextGrp) void onQuickAssignDomain(item, nextGrp.name)
  }

  const openAppPicker = (item: FlClashActiveApp) => {
    if (profiles.length === 0) return
    onOpenOutletPicker({
      title: `选择 ${item.processName} 出口`,
      current: item.configuredOutlet ?? { kind: 'default' },
      allowDefault: true,
      allowDirect: true,
      allowReject: true,
      onSelect: (chosen) => void onQuickAssignApp(item, outletToTargetMirror(chosen), chosen)
    })
  }

  const count = isSites ? browserSites.length : otherApps.length
  const nav = useRoutingListNav({
    count,
    resetKey: quickSection,
    onActivate: (i) => {
      if (isSites) {
        const item = browserSites[i]
        if (item) openSitePicker(item)
      } else {
        const item = otherApps[i]
        if (item) openAppPicker(item)
      }
    },
    onPreview: (i) => {
      if (isSites) return
      const item = otherApps[i]
      if (item && item.domains.length) {
        onOpenAppPreview(appPreviewName === item.processName ? null : item.processName)
      }
    },
    canActivate: (i) =>
      isSites
        ? !busyKeys.has(`dom:${browserSites[i]?.domain}`)
        : !busyKeys.has(`app:${otherApps[i]?.processName}`),
    disabled: listDisabled
  })

  if (count === 0) {
    if (loading && !connected) return <RoutingListSkeleton rows={5} />
    if (!connected) {
      return (
        <QuietEmptyState
          art={<RoutingEmptyArt />}
          title="未连接 FlClash"
          description={errorText?.trim() || '打开 FlClash 后自动接入'}
          action={{ label: '重试', icon: 'refresh', onClick: onRetry }}
          dataAttrs={{ 'data-dhl-part': 'routing-empty-disconnected', 'data-fx-row': 'item' }}
        />
      )
    }
    return (
      <QuietEmptyState
        art={<RoutingEmptyArt />}
        title={isSites ? '暂无活跃网站' : '暂无活跃应用'}
        description={isSites ? '浏览器访问的站点会出现在这里' : '经过代理的应用会出现在这里'}
        action={{ label: '刷新', icon: 'refresh', onClick: onRetry }}
        dataAttrs={{ 'data-dhl-part': isSites ? 'routing-empty-sites' : 'routing-empty-apps', 'data-fx-row': 'item' }}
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
      data-group={isSites ? 'browser-sites' : 'other-apps'}
      aria-label={isSites ? '活跃网站' : '活跃应用'}
      onKeyDown={nav.onKeyDown}
      onPointerMove={nav.onPointerMove}
    >
      {isSites
        ? browserSites.map((item, idx) => {
            const activeOutlet =
              item.configuredOutlet ??
              resolveRuleOutlet({ target: item.configuredTarget ?? item.currentTarget })
            const activeTarget = item.configuredTarget || item.currentTarget
            const isDirect = activeOutlet.kind === 'direct' || activeTarget.toUpperCase() === 'DIRECT'
            const { siteName, rawDomain, hasDistinctLabel } = siteNameOf(item)
            const isBusy = busyKeys.has(`dom:${item.domain}`)

            const toggleDirect = () => {
              if (isDirect) {
                if (profiles.length > 0) {
                  openSitePicker(item)
                } else {
                  const fallback = quickTargets.find((g) => g.name !== 'DIRECT')?.name
                  if (fallback) void onQuickAssignDomain(item, fallback)
                }
                return
              }
              void onQuickAssignDomain(item, 'DIRECT', { kind: 'direct' })
            }

            return (
              <QuietRow
                key={item.domain}
                index={idx}
                selected={idx === nav.index}
                size="dense"
                ariaLabel={siteName}
                busy={isBusy}
                lead={<QuietRowMono letter={siteName.slice(0, 1).toUpperCase()} hue={routingHueFor(rawDomain)} />}
                main={
                  <>
                    <QuietRowTitle mono={!hasDistinctLabel}>{siteName}</QuietRowTitle>
                    {hasDistinctLabel ? <QuietRowSub className="font-mono">{rawDomain}</QuietRowSub> : null}
                  </>
                }
                onSelect={() => nav.setIndex(idx)}
                onActivate={() => openSitePicker(item)}
                actions={
                  <QuietRowButton
                    pressed={isDirect}
                    disabled={isBusy}
                    aria-label={isDirect ? `${siteName} 改回代理` : `${siteName} 直连`}
                    onClick={(event) => {
                      event.stopPropagation()
                      toggleDirect()
                    }}
                  >
                    {isDirect ? '代理' : '直连'}
                  </QuietRowButton>
                }
                fixedTrail={
                  <OutletTriggerButton
                    outlet={item.configuredOutlet ?? null}
                    fallbackTarget={activeTarget}
                    profiles={profiles}
                    compact
                    maxWidthClass="max-w-[148px]"
                    disabled={isBusy}
                    ariaLabel={`切换 ${siteName} 出口`}
                    onClick={() => openSitePicker(item)}
                  />
                }
                dataAttrs={{ 'data-dhl-part': 'routing-row', 'data-row-kind': 'site', 'data-fx-row': 'item' }}
              />
            )
          })
        : otherApps.map((item, idx) => {
            const activeTarget = item.configuredTarget || item.currentTarget
            const isDirect =
              item.configuredOutlet?.kind === 'direct' || activeTarget.toUpperCase() === 'DIRECT'
            const isBusy = busyKeys.has(`app:${item.processName}`)
            const previewOpen = appPreviewName === item.processName
            return (
              <QuietRow
                key={item.processName}
                index={idx}
                selected={idx === nav.index}
                size="dense"
                ariaLabel={item.processName}
                busy={isBusy}
                lead={<QuietRowGlyph icon="terminal" />}
                main={
                  <>
                    <QuietRowTitle
                      mono
                      trailing={
                        item.isRecentForeground ? <span className="routing-badge">当前</span> : undefined
                      }
                    >
                      {item.processName}
                    </QuietRowTitle>
                    {item.domains.length ? (
                      <QuietRowSub>
                        <span className="tabular-nums">{item.domains.length}</span> 个站点
                      </QuietRowSub>
                    ) : null}
                  </>
                }
                onSelect={() => nav.setIndex(idx)}
                onActivate={() => openAppPicker(item)}
                onTogglePreview={
                  item.domains.length
                    ? () => {
                        nav.setIndex(idx)
                        onOpenAppPreview(previewOpen ? null : item.processName)
                      }
                    : undefined
                }
                previewOpen={previewOpen}
                previewButtonAttrs={{ 'data-routing-action': 'app-domains' }}
                fixedTrail={
                  <>
                    {profiles.length > 0 ? (
                      <OutletTriggerButton
                        outlet={item.configuredOutlet ?? null}
                        fallbackTarget={activeTarget}
                        profiles={profiles}
                        compact
                        maxWidthClass="max-w-[132px]"
                        disabled={isBusy}
                        ariaLabel={`选择 ${item.processName} 出口`}
                        onClick={() => openAppPicker(item)}
                      />
                    ) : (
                      <span data-quiet-interactive="">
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
                      </span>
                    )}
                    <QuietRowButton
                      pressed={isDirect}
                      disabled={isBusy}
                      aria-label={`${item.processName} 直连`}
                      onClick={(event) => {
                        event.stopPropagation()
                        void onQuickAssignApp(item, 'DIRECT', { kind: 'direct' })
                      }}
                    >
                      直连
                    </QuietRowButton>
                  </>
                }
                dataAttrs={{ 'data-dhl-part': 'routing-row', 'data-row-kind': 'app', 'data-fx-row': 'item' }}
              />
            )
          })}
    </div>
  )
}
