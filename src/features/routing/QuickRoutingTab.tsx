/**
 * FlClash 分流面板「快捷」视图：安静列表行（QuietRow dense）+ 键盘导航。
 * - 网站行：首字母徽标 + 站名 / 域名，行尾常驻出口触发器（点击或 ↵ 切出口），「直连 / 代理」收进行 ···；
 * - 应用行：进程名 + 站点数，行尾常驻出口触发器，行 ··· 直连 / 查看子域名（空格同样打开子域名侧板）。
 */
import { memo, useCallback, useMemo, type RefObject } from 'react'
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect'
import { QuietMoreMenu } from '@/components/quiet/QuietMoreMenu'
import { QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import {
  QuietRow,
  QuietRowGlyph,
  QuietRowMono,
  QuietRowSub,
  QuietRowTitle
} from '@/components/quiet/QuietRow'
import { useProgressiveRows } from '@/lib/useProgressiveRows'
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
  scrollRef: RefObject<HTMLDivElement | null>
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

interface QuickSiteRowProps {
  item: FlClashActiveDomain
  idx: number
  selected: boolean
  isBusy: boolean
  profiles: FlClashProfileCatalogItem[]
  quickTargets: FlClashSnapshot['proxyGroups']
  onSelectIndex: (idx: number) => void
  onOpenSitePicker: (item: FlClashActiveDomain) => void
  onQuickAssignDomain: (
    item: FlClashActiveDomain,
    target: string,
    outlet?: RouteOutletSpec
  ) => void | Promise<unknown>
}

const QuickSiteRow = memo(function QuickSiteRow({
  item,
  idx,
  selected,
  isBusy,
  profiles,
  quickTargets,
  onSelectIndex,
  onOpenSitePicker,
  onQuickAssignDomain
}: QuickSiteRowProps) {
  const activeOutlet =
    item.configuredOutlet ??
    resolveRuleOutlet({ target: item.configuredTarget ?? item.currentTarget })
  const activeTarget = item.configuredTarget || item.currentTarget
  const isDirect = activeOutlet.kind === 'direct' || activeTarget.toUpperCase() === 'DIRECT'
  const { siteName, rawDomain, hasDistinctLabel } = siteNameOf(item)

  const handleSelect = useCallback(() => onSelectIndex(idx), [onSelectIndex, idx])
  const handleActivate = useCallback(() => onOpenSitePicker(item), [onOpenSitePicker, item])

  const menuItems = useMemo(
    () => [
      {
        type: 'action' as const,
        id: 'direct',
        label: isDirect ? '改回代理' : '直连',
        icon: 'swap' as const,
        disabled: isBusy,
        onSelect: () => {
          if (isDirect) {
            if (profiles.length > 0) {
              onOpenSitePicker(item)
            } else {
              const fallback = quickTargets.find((g) => g.name !== 'DIRECT')?.name
              if (fallback) void onQuickAssignDomain(item, fallback)
            }
            return
          }
          void onQuickAssignDomain(item, 'DIRECT', { kind: 'direct' })
        }
      }
    ],
    [isDirect, isBusy, profiles.length, onOpenSitePicker, item, quickTargets, onQuickAssignDomain]
  )

  return (
    <QuietRow
      index={idx}
      selected={selected}
      size="dense"
      ariaLabel={siteName}
      busy={isBusy}
      lead={<QuietRowMono letter={siteName.slice(0, 1).toUpperCase()} hue={routingHueFor(rawDomain)} />}
      main={
        <>
          <QuietRowTitle>{siteName}</QuietRowTitle>
          {hasDistinctLabel ? <QuietRowSub>{rawDomain}</QuietRowSub> : null}
        </>
      }
      onSelect={handleSelect}
      onActivate={handleActivate}
      fixedTrail={
        <>
          <OutletTriggerButton
            outlet={item.configuredOutlet ?? null}
            fallbackTarget={activeTarget}
            profiles={profiles}
            compact
            maxWidthClass="max-w-[176px]"
            disabled={isBusy}
            ariaLabel={`切换 ${siteName} 出口`}
            onClick={handleActivate}
          />
          <span className="quiet-row-menu" data-quiet-interactive="">
            <QuietMoreMenu variant="row" ariaLabel={`${siteName} 更多操作`} items={menuItems} />
          </span>
        </>
      }
      dataAttrs={{ 'data-dhl-part': 'routing-row', 'data-row-kind': 'site', 'data-fx-row': 'item' }}
    />
  )
})

interface QuickAppRowProps {
  item: FlClashActiveApp
  idx: number
  selected: boolean
  isBusy: boolean
  previewOpen: boolean
  profiles: FlClashProfileCatalogItem[]
  targetSelectOptions: SelectOption[]
  onSelectIndex: (idx: number) => void
  onOpenAppPicker: (item: FlClashActiveApp) => void
  onOpenAppPreview: (processName: string | null) => void
  onQuickAssignApp: (
    item: FlClashActiveApp,
    target: string,
    outlet?: RouteOutletSpec
  ) => void | Promise<unknown>
}

const QuickAppRow = memo(function QuickAppRow({
  item,
  idx,
  selected,
  isBusy,
  previewOpen,
  profiles,
  targetSelectOptions,
  onSelectIndex,
  onOpenAppPicker,
  onOpenAppPreview,
  onQuickAssignApp
}: QuickAppRowProps) {
  const activeTarget = item.configuredTarget || item.currentTarget
  const isDirect =
    item.configuredOutlet?.kind === 'direct' || activeTarget.toUpperCase() === 'DIRECT'

  const handleSelect = useCallback(() => onSelectIndex(idx), [onSelectIndex, idx])
  const handleActivate = useCallback(() => onOpenAppPicker(item), [onOpenAppPicker, item])

  const menuItems = useMemo(
    () => [
      {
        type: 'action' as const,
        id: 'direct',
        label: isDirect ? '直连（当前）' : '直连',
        icon: 'swap' as const,
        disabled: isBusy,
        onSelect: () => void onQuickAssignApp(item, 'DIRECT', { kind: 'direct' })
      },
      ...(item.domains.length
        ? [
            {
              type: 'action' as const,
              id: 'app-domains',
              label: previewOpen ? '收起子域名' : '查看子域名',
              icon: 'eye' as const,
              onSelect: () => {
                onSelectIndex(idx)
                onOpenAppPreview(previewOpen ? null : item.processName)
              }
            }
          ]
        : [])
    ],
    [isDirect, isBusy, item, onQuickAssignApp, previewOpen, onSelectIndex, idx, onOpenAppPreview]
  )

  return (
    <QuietRow
      index={idx}
      selected={selected}
      size="dense"
      ariaLabel={item.processName}
      busy={isBusy}
      lead={<QuietRowGlyph icon="terminal" />}
      main={
        <>
          <QuietRowTitle>{item.processName}</QuietRowTitle>
          {item.isRecentForeground || item.domains.length ? (
            <QuietRowSub className="tabular-nums">
              {[
                item.isRecentForeground ? '当前' : null,
                item.domains.length ? `${item.domains.length} 个站点` : null
              ]
                .filter(Boolean)
                .join(' · ')}
            </QuietRowSub>
          ) : null}
        </>
      }
      onSelect={handleSelect}
      onActivate={handleActivate}
      previewOpen={previewOpen}
      fixedTrail={
        <>
          {profiles.length > 0 ? (
            <OutletTriggerButton
              outlet={item.configuredOutlet ?? null}
              fallbackTarget={activeTarget}
              profiles={profiles}
              compact
              maxWidthClass="max-w-[176px]"
              disabled={isBusy}
              ariaLabel={`选择 ${item.processName} 出口`}
              onClick={handleActivate}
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
          <span className="quiet-row-menu" data-quiet-interactive="">
            <QuietMoreMenu variant="row" ariaLabel={`${item.processName} 更多操作`} items={menuItems} />
          </span>
        </>
      }
      dataAttrs={{ 'data-dhl-part': 'routing-row', 'data-row-kind': 'app', 'data-fx-row': 'item' }}
    />
  )
})

export const QuickRoutingTab = memo(function QuickRoutingTab({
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
  scrollRef,
  onRetry,
  onOpenAppPreview,
  onOpenOutletPicker,
  onQuickAssignDomain,
  onQuickAssignApp
}: QuickRoutingTabProps) {
  const isSites = quickSection === 'sites'

  const openSitePicker = useCallback(
    (item: FlClashActiveDomain) => {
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
    },
    [profiles.length, onOpenOutletPicker, onQuickAssignDomain, quickTargets]
  )

  const openAppPicker = useCallback(
    (item: FlClashActiveApp) => {
      if (profiles.length === 0) return
      onOpenOutletPicker({
        title: `选择 ${item.processName} 出口`,
        current: item.configuredOutlet ?? { kind: 'default' },
        allowDefault: true,
        allowDirect: true,
        allowReject: true,
        onSelect: (chosen) => void onQuickAssignApp(item, outletToTargetMirror(chosen), chosen)
      })
    },
    [profiles.length, onOpenOutletPicker, onQuickAssignApp]
  )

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

  const limit = useProgressiveRows(scrollRef, { count, activeIndex: nav.index, resetKey: quickSection })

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
        ? browserSites.slice(0, limit).map((item, idx) => (
            <QuickSiteRow
              key={item.domain}
              item={item}
              idx={idx}
              selected={idx === nav.index}
              isBusy={busyKeys.has(`dom:${item.domain}`)}
              profiles={profiles}
              quickTargets={quickTargets}
              onSelectIndex={nav.setIndex}
              onOpenSitePicker={openSitePicker}
              onQuickAssignDomain={onQuickAssignDomain}
            />
          ))
        : otherApps.slice(0, limit).map((item, idx) => (
            <QuickAppRow
              key={item.processName}
              item={item}
              idx={idx}
              selected={idx === nav.index}
              isBusy={busyKeys.has(`app:${item.processName}`)}
              previewOpen={appPreviewName === item.processName}
              profiles={profiles}
              targetSelectOptions={targetSelectOptions}
              onSelectIndex={nav.setIndex}
              onOpenAppPicker={openAppPicker}
              onOpenAppPreview={onOpenAppPreview}
              onQuickAssignApp={onQuickAssignApp}
            />
          ))}
    </div>
  )
})
