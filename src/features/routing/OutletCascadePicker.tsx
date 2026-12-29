/**
 * 跨配置两级出口选择器（直连 / 跟随默认 / 拒绝 + 配置列表 → 自动选优或具体节点）。
 *
 * 交互与主题约束：
 * - 弹层挂载在 `.routing-panel` 内部受限区域，避免触发灵动岛窗口失焦或误收起；
 * - 接入全局 `useEscapeLayer`，支持按 `Esc` 优先关闭选择器；
 * - 100% 复用全局主题 CSS 变量（适配全部 4 套互斥主题），直连保留语义绿、拒绝保留语义红；
 * - 无长篇说明文案、无多余 hover tooltip，列表保持单一内部滚动区。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { DirectionalPane, useDirectionalTabDir } from '@/components/DirectionalPane'
import Icon from '@/components/Icon'
import { OverflowTooltip } from '@/components/OverflowTooltip'
import { OverlayScrollbarRail } from '@/components/OverlayScrollbar'
import { UiButton } from '@/components/UiButton'
import { useEscapeLayer } from '@/lib/escapeLayers'
import { smartTruncateNodeName } from '@/lib/smartTruncate'
import { useDelayedLoading } from '@/lib/useDelayedLoading'
import { useWidthLock } from '@/lib/useWidthLock'
import {
  CASCADE_STALE_TIMEOUT_MS,
  CASCADE_SWITCH_DELAY_MS,
  isCursorMovingTowardSubmenu
} from './cascadeSafeTriangle'
import {
  filterProfileNodes,
  formatOutletShortLabel,
  formatProfileRemaining,
  formatProtocolTag,
  isSameOutlet,
  outletToneKind,
  resolveOutletStatus
} from './routingHealth'
import type { RoutingFeedback } from './routingPanelTypes'
import type { FlClashProfileCatalogItem, RouteOutletSpec } from './types'

export interface OutletTriggerButtonProps {
  outlet: RouteOutletSpec | null | undefined
  fallbackTarget?: string | null
  profiles: readonly FlClashProfileCatalogItem[]
  disabled?: boolean
  compact?: boolean
  maxWidthClass?: string
  ariaLabel: string
  onClick: () => void
}

/** 紧凑单行出口触发胶囊（用于快捷切换行、规则行、表单与默认出口栏）。 */
export function OutletTriggerButton({
  outlet,
  fallbackTarget,
  profiles,
  disabled = false,
  compact = false,
  maxWidthClass = 'max-w-[148px]',
  ariaLabel,
  onClick
}: OutletTriggerButtonProps) {
  const effective: RouteOutletSpec = outlet ?? { kind: 'default' }
  const status = resolveOutletStatus(outlet, profiles)
  const tone = outletToneKind(effective)
  const label = formatOutletShortLabel(outlet, profiles, fallbackTarget)

  const toneClass =
    status.kind === 'profile_missing' || status.kind === 'profile_error'
      ? 'border-danger/40 bg-danger-weak text-danger'
      : status.kind === 'node_missing'
        ? 'border-warning/40 bg-warning-weak text-warning'
        : tone === 'direct'
          ? 'border-success/35 bg-success-weak text-success'
          : tone === 'reject'
            ? 'border-danger/35 bg-danger-weak text-danger'
            : 'lg-glass-chip text-ink hover:text-ink'

  const dotClass =
    status.kind === 'profile_missing' || status.kind === 'profile_error'
      ? 'bg-danger'
      : status.kind === 'node_missing'
        ? 'bg-warning'
        : tone === 'direct'
          ? 'bg-success'
          : tone === 'reject'
            ? 'bg-danger'
            : 'bg-accent'

  return (
    <button
      type="button"
      className={`outlet-trigger inline-flex flex-none items-center gap-1.5 rounded-full border font-medium whitespace-nowrap transition-opacity hover:opacity-90 disabled:opacity-45 disabled:pointer-events-none cursor-pointer ${
        compact ? 'h-6 px-2 text-ctrl' : 'h-6 px-2.5 text-ctrl'
      } ${maxWidthClass} ${toneClass}`}
      disabled={disabled}
      aria-label={ariaLabel}
      onClick={onClick}
    >
      <span className={`h-1.5 w-1.5 flex-none rounded-full ${dotClass}`} aria-hidden="true" />
      <span className="min-w-0 truncate">{label}</span>
      <Icon name="chevron-down" size={10} className="flex-none opacity-65" />
    </button>
  )
}

export interface OutletCascadeSheetProps {
  open: boolean
  title: string
  current: RouteOutletSpec | null | undefined
  initialProfileId?: string | null
  profiles: readonly FlClashProfileCatalogItem[]
  busyKeys?: ReadonlySet<string>
  motionReduced?: boolean
  allowDefault?: boolean
  allowDirect?: boolean
  allowReject?: boolean
  onTestProfileDelay?: (profileId: string) => Promise<RoutingFeedback | void> | void
  onUpdateProfileSubscription?: (profileId: string) => Promise<RoutingFeedback | void> | void
  onSelect: (outlet: RouteOutletSpec) => void
  onClose: () => void
}

/** 面板内两级级联选择器浮层：顶排快捷出口 + 左栏配置列表 + 右栏自动选优、测速/更新与节点列表。 */
export function OutletCascadeSheet({
  open,
  title,
  current,
  initialProfileId = null,
  profiles,
  busyKeys,
  motionReduced = false,
  allowDefault = true,
  allowDirect = true,
  allowReject = true,
  onTestProfileDelay,
  onUpdateProfileSubscription,
  onSelect,
  onClose
}: OutletCascadeSheetProps) {
  const [pickedProfileId, setPickedProfileId] = useState<string | null>(null)
  const [hoveredProfileId, setHoveredProfileId] = useState<string | null>(null)
  const [nodeQuery, setNodeQuery] = useState('')
  const [sheetFeedback, setSheetFeedback] = useState<RoutingFeedback | null>(null)
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const profileListRef = useRef<HTMLDivElement | null>(null)
  const nodePaneRef = useRef<HTMLDivElement | null>(null)
  const nodeScrollRef = useRef<HTMLDivElement | null>(null)
  const prevCursorRef = useRef<{ x: number; y: number } | null>(null)
  const switchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const staleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingProfileIdRef = useRef<string | null>(null)

  useEscapeLayer(open, onClose)

  const clearSafeTimers = useCallback(() => {
    if (switchTimerRef.current) {
      clearTimeout(switchTimerRef.current)
      switchTimerRef.current = null
    }
    if (staleTimerRef.current) {
      clearTimeout(staleTimerRef.current)
      staleTimerRef.current = null
    }
    pendingProfileIdRef.current = null
  }, [])

  const clearFeedbackTimer = useCallback(() => {
    if (feedbackTimerRef.current) {
      clearTimeout(feedbackTimerRef.current)
      feedbackTimerRef.current = null
    }
  }, [])

  const showSheetFeedback = useCallback(
    (next: RoutingFeedback) => {
      clearFeedbackTimer()
      setSheetFeedback(next)
      feedbackTimerRef.current = setTimeout(() => {
        setSheetFeedback(null)
        feedbackTimerRef.current = null
      }, 3600)
    },
    [clearFeedbackTimer]
  )

  // 仅在浮层关闭时重置选择态与搜索词，确保测速/更新刷新 profiles 期间不丢失上下文
  useEffect(() => {
    if (!open) {
      setPickedProfileId(null)
      setHoveredProfileId(null)
      setNodeQuery('')
      prevCursorRef.current = null
      clearSafeTimers()
      clearFeedbackTimer()
      setSheetFeedback(null)
    }
  }, [open, clearFeedbackTimer, clearSafeTimers])

  useEffect(() => () => {
    clearFeedbackTimer()
    clearSafeTimers()
  }, [clearFeedbackTimer, clearSafeTimers])

  const defaultProfileId = useMemo(() => {
    if (initialProfileId && profiles.some((p) => p.profileId === initialProfileId)) {
      return initialProfileId
    }
    if (
      current &&
      (current.kind === 'profile_auto' || current.kind === 'profile_node') &&
      profiles.some((p) => p.profileId === current.profileId)
    ) {
      return current.profileId
    }
    const active = profiles.find((p) => p.isActive)
    return active?.profileId ?? profiles[0]?.profileId ?? ''
  }, [initialProfileId, current, profiles])

  const selectedProfileId = useMemo(() => {
    if (pickedProfileId && profiles.some((p) => p.profileId === pickedProfileId)) {
      return pickedProfileId
    }
    return defaultProfileId
  }, [pickedProfileId, profiles, defaultProfileId])

  const selectedProfile = useMemo(
    () => (selectedProfileId ? profiles.find((p) => p.profileId === selectedProfileId) ?? null : null),
    [profiles, selectedProfileId]
  )

  const profileOrder = useMemo(() => profiles.map((p) => p.profileId), [profiles])
  const profileDir = useDirectionalTabDir(selectedProfile?.profileId ?? '', profileOrder)

  const filteredNodes = useMemo(
    () => (selectedProfile ? filterProfileNodes(selectedProfile.nodes, nodeQuery) : []),
    [selectedProfile, nodeQuery]
  )
  const filteredNodeNames = useMemo(
    () => filteredNodes.map((n) => n.name),
    [filteredNodes]
  )

  const batchDelayBusy = Boolean(busyKeys?.has('delay:all'))
  const batchUpdateBusy = Boolean(busyKeys?.has('update:all'))
  const delayBusy = Boolean(
    selectedProfile && (batchDelayBusy || busyKeys?.has(`delay:${selectedProfile.profileId}`))
  )
  const updateBusy = Boolean(
    selectedProfile && (batchUpdateBusy || busyKeys?.has(`update:${selectedProfile.profileId}`))
  )
  const profileActionBusy = delayBusy || updateBusy
  // 300ms 防闪烁 + 至少转满 500ms；并锁定按钮宽度防止文案切换挤动邻居
  const showDelaySpinner = useDelayedLoading(delayBusy)
  const showUpdateSpinner = useDelayedLoading(updateBusy)
  const delayBtnLock = useWidthLock(showDelaySpinner)
  const updateBtnLock = useWidthLock(showUpdateSpinner)

  const commitHoveredProfile = useCallback((profileId: string) => {
    clearSafeTimers()
    setHoveredProfileId(profileId)
    setPickedProfileId(profileId)
    setNodeQuery('')
    clearFeedbackTimer()
    setSheetFeedback(null)
  }, [clearFeedbackTimer, clearSafeTimers])

  const handleProfilePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const curr = { x: event.clientX, y: event.clientY }
      const targetBtn = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-profile-id]')
      const hoveredId = targetBtn?.dataset.profileId ?? null
      const submenuEl = nodePaneRef.current
      const listEl = profileListRef.current
      let protectedByTriangle = false
      if (submenuEl && listEl && hoveredId && hoveredId !== selectedProfileId) {
        const subRect = submenuEl.getBoundingClientRect()
        const listRect = listEl.getBoundingClientRect()
        const side: 'right' | 'left' = subRect.left >= listRect.left ? 'right' : 'left'
        protectedByTriangle = isCursorMovingTowardSubmenu(prevCursorRef.current, curr, subRect, side)
      }
      prevCursorRef.current = curr

      if (!hoveredId || hoveredId === selectedProfileId) {
        if (hoveredId === selectedProfileId) {
          clearSafeTimers()
          setHoveredProfileId(hoveredId)
        }
        return
      }

      if (protectedByTriangle) {
        // 处于安全三角区保护时：路过行不高亮、不切换，但保留 1.2s 停留兜底防止卡死
        if (pendingProfileIdRef.current !== hoveredId) {
          if (staleTimerRef.current) clearTimeout(staleTimerRef.current)
          pendingProfileIdRef.current = hoveredId
          staleTimerRef.current = setTimeout(() => {
            commitHoveredProfile(hoveredId)
          }, CASCADE_STALE_TIMEOUT_MS)
        }
        return
      }

      // 离开安全区：立即高亮目标行并按 220ms 防抖切换子菜单
      setHoveredProfileId(hoveredId)
      if (pendingProfileIdRef.current !== hoveredId || !switchTimerRef.current) {
        clearSafeTimers()
        pendingProfileIdRef.current = hoveredId
        switchTimerRef.current = setTimeout(() => {
          commitHoveredProfile(hoveredId)
        }, CASCADE_SWITCH_DELAY_MS)
      }
    },
    [selectedProfileId, clearSafeTimers, commitHoveredProfile]
  )

  if (!open) return null

  const handleTestDelay = async () => {
    if (!selectedProfile || !onTestProfileDelay || profileActionBusy) return
    clearFeedbackTimer()
    setSheetFeedback(null)
    const res = await onTestProfileDelay(selectedProfile.profileId)
    if (res && typeof res === 'object' && 'text' in res) {
      showSheetFeedback(res)
    }
  }

  const handleUpdateSubscription = async () => {
    if (!selectedProfile || !onUpdateProfileSubscription || profileActionBusy) return
    clearFeedbackTimer()
    setSheetFeedback(null)
    const res = await onUpdateProfileSubscription(selectedProfile.profileId)
    if (res && typeof res === 'object' && 'text' in res) {
      showSheetFeedback(res)
    }
  }

  const statusToneCls =
    sheetFeedback?.tone === 'err'
      ? 'bg-danger-weak text-danger'
      : sheetFeedback?.tone === 'warn'
        ? 'bg-warning-weak text-warning'
        : 'bg-success-weak text-success'

  const quickBtnBase =
    'inline-flex h-6 items-center justify-center gap-1 rounded-control border px-2.5 text-ctrl font-medium whitespace-nowrap transition-colors cursor-pointer'

  return (
    <div
      data-fx-ignore="true"
      className="routing-outlet-sheet absolute inset-0 z-40 flex flex-col gap-2 rounded-[var(--select-menu-radius,var(--r-menu))] p-3 overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="flex flex-none items-center justify-between gap-2 min-w-0">
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-ink">{title}</span>
        <div className="flex flex-none items-center gap-1.5 min-w-0">
          {delayBusy || updateBusy || sheetFeedback ? (
            <span
              role="status"
              aria-live="polite"
              className={`max-w-[232px] truncate rounded-badge px-1.5 py-0.5 text-meta font-medium ${
                delayBusy || updateBusy
                  ? 'bg-[var(--glass-chip-bg)] text-ink-2'
                  : statusToneCls
              }`}
              title={sheetFeedback?.text}
            >
              {delayBusy ? '测速中…' : updateBusy ? '更新中…' : sheetFeedback?.text}
            </span>
          ) : null}
          <UiButton
            variant="ghost"
            size="sm"
            iconOnly
            aria-label="关闭出口选择器"
            onClick={onClose}
          >
            <Icon name="close" size={12} />
          </UiButton>
        </div>
      </div>

      {allowDirect || allowDefault || allowReject ? (
        <div className="flex flex-none items-center gap-1.5 flex-wrap">
          {allowDirect ? (
            <button
              type="button"
              className={`${quickBtnBase} ${
                current?.kind === 'direct'
                  ? 'border-success/40 bg-success-weak text-success font-semibold'
                  : 'lg-glass-chip text-ink-2 hover:text-success'
              }`}
              onClick={() => {
                onSelect({ kind: 'direct' })
                onClose()
              }}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
              直连
            </button>
          ) : null}
          {allowDefault ? (
            <button
              type="button"
              className={`${quickBtnBase} ${
                current?.kind === 'default'
                  ? 'lg-chip-active font-semibold'
                  : 'lg-glass-chip text-ink-2 hover:text-ink'
              }`}
              onClick={() => {
                onSelect({ kind: 'default' })
                onClose()
              }}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
              跟随默认
            </button>
          ) : null}
          {allowReject ? (
            <button
              type="button"
              className={`${quickBtnBase} ${
                current?.kind === 'reject'
                  ? 'border-danger/40 bg-danger-weak text-danger font-semibold'
                  : 'lg-glass-chip text-ink-2 hover:text-danger'
              }`}
              onClick={() => {
                onSelect({ kind: 'reject' })
                onClose()
              }}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-danger" aria-hidden="true" />
              拒绝
            </button>
          ) : null}
        </div>
      ) : null}

      {profiles.length > 0 ? (
        <div className="grid flex-1 min-h-0 grid-cols-[minmax(138px,36%)_1fr] gap-2 overflow-hidden">
          <div
            className="relative flex min-h-0 flex-col overflow-hidden"
            onPointerMove={handleProfilePointerMove}
            onPointerLeave={() => {
              prevCursorRef.current = null
              clearSafeTimers()
              setHoveredProfileId(null)
            }}
          >
            <div
              ref={profileListRef}
              className="flex flex-1 flex-col gap-1 min-h-0 overflow-x-hidden overflow-y-auto scroll-y [scrollbar-gutter:stable] dhl-overlay-scroll-hide pr-2.5 border-r border-line/70"
            >
              {profiles.map((prof) => {
                const isSelected = selectedProfile?.profileId === prof.profileId
                const isHovered = hoveredProfileId === prof.profileId && !isSelected
                const isCurProfile =
                  (current?.kind === 'profile_auto' || current?.kind === 'profile_node') &&
                  current.profileId === prof.profileId
                const dotCls =
                  prof.severity === 'error'
                    ? 'bg-danger'
                    : prof.severity === 'warning'
                      ? 'bg-warning'
                      : 'bg-success'
                const nodesText = `${prof.aliveNodes}/${prof.totalNodes} 节点`
                const remainingText = formatProfileRemaining(prof)
                return (
                  <button
                    key={prof.profileId}
                    type="button"
                    data-profile-id={prof.profileId}
                    className={`flex flex-col gap-0.5 rounded-control border px-3 py-1.5 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'lg-glass-selected text-ink'
                        : isHovered
                          ? 'border-transparent bg-[var(--hover)] text-ink'
                          : 'border-transparent bg-transparent text-ink-2'
                    }`}
                    onClick={() => {
                      commitHoveredProfile(prof.profileId)
                    }}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className={`h-1.5 w-1.5 flex-none rounded-full ${dotCls}`} aria-hidden="true" />
                      <OverflowTooltip
                        text={prof.label || prof.prefix}
                        group="routing-cascade-profiles"
                        className="min-w-0 flex-1 truncate text-ctrl font-medium"
                      />
                      {prof.isActive ? (
                        <span className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px text-meta text-ink-2">
                          当前
                        </span>
                      ) : null}
                      {isCurProfile ? (
                        <Icon name="check" size={11} className="flex-none text-accent" />
                      ) : null}
                    </div>
                    <div className="flex items-center justify-between gap-1 text-meta text-ink-3 font-mono tabular-nums pl-3">
                      <span className="flex-none">{nodesText}</span>
                      {remainingText && remainingText !== nodesText ? (
                        <span className="min-w-0 truncate">{remainingText}</span>
                      ) : null}
                    </div>
                  </button>
                )
              })}
            </div>
            <OverlayScrollbarRail scrollRef={profileListRef} compact />
          </div>

          <div
            ref={nodePaneRef}
            className="flex flex-col gap-1.5 min-h-0 overflow-hidden"
            onPointerEnter={() => {
              // 光标进入右侧节点面板后立刻解除安全区保护与待切换定时器
              clearSafeTimers()
              setHoveredProfileId(null)
            }}
          >
            {selectedProfile ? (
              <>
                <div className="flex flex-none items-center gap-1 min-w-0">
                  <button
                    type="button"
                    className={`flex flex-1 min-w-0 h-7 items-center justify-between gap-1.5 rounded-control border px-2.5 text-left transition-colors cursor-pointer ${
                      isSameOutlet(current, {
                        kind: 'profile_auto',
                        profileId: selectedProfile.profileId,
                        profileLabel: selectedProfile.label
                      })
                        ? 'lg-chip-active font-semibold'
                        : 'lg-glass-card text-ink hover:bg-[var(--hover)]'
                    }`}
                    onClick={() => {
                      onSelect({
                        kind: 'profile_auto',
                        profileId: selectedProfile.profileId,
                        profileLabel: selectedProfile.label
                      })
                      onClose()
                    }}
                  >
                    <span className="flex-none text-ctrl font-medium whitespace-nowrap">自动选优</span>
                    <span className="min-w-0 flex-1 truncate text-right text-meta text-ink-3">
                      {selectedProfile.selectedNode || `${selectedProfile.aliveNodes} 可用`}
                    </span>
                  </button>

                  {onTestProfileDelay || onUpdateProfileSubscription ? (
                    <div className="flex flex-none items-center gap-0.5">
                      {onTestProfileDelay ? (
                        <button
                          ref={delayBtnLock.ref}
                          style={delayBtnLock.style}
                          type="button"
                          className="dhl-btn-verb dhl-btn-verb-sm h-7 min-h-7 px-1.5 whitespace-nowrap"
                          disabled={profileActionBusy}
                          title="并发测速当前订阅全部节点"
                          aria-label={`测速 ${selectedProfile.label || selectedProfile.prefix}`}
                          onClick={() => void handleTestDelay()}
                        >
                          <Icon
                            name={showDelaySpinner ? 'refresh' : 'swap'}
                            size={12}
                            className={showDelaySpinner && !motionReduced ? 'routing-spin text-accent' : showDelaySpinner ? 'text-accent' : ''}
                          />
                          <span>{showDelaySpinner ? '测速中…' : '测速'}</span>
                        </button>
                      ) : null}
                      {onUpdateProfileSubscription ? (
                        <button
                          ref={updateBtnLock.ref}
                          style={updateBtnLock.style}
                          type="button"
                          className="dhl-btn-verb dhl-btn-verb-sm h-7 min-h-7 px-1.5 whitespace-nowrap"
                          disabled={profileActionBusy}
                          title={
                            selectedProfile.hasRemoteUrl === false
                              ? '本地配置（无远程地址），点击重新扫描文件'
                              : '拉取最新订阅配置、节点与余量'
                          }
                          aria-label={`更新 ${selectedProfile.label || selectedProfile.prefix}`}
                          onClick={() => void handleUpdateSubscription()}
                        >
                          <Icon
                            name="refresh"
                            size={12}
                            className={showUpdateSpinner && !motionReduced ? 'routing-spin text-accent' : showUpdateSpinner ? 'text-accent' : ''}
                          />
                          <span>{showUpdateSpinner ? '更新中…' : '更新'}</span>
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {selectedProfile.nodes.length > 8 ? (
                  <div className="lg-glass-input flex h-7 flex-none items-center gap-1.5 rounded-control px-2 text-ink-2">
                    <Icon name="search" size={11} />
                    <input
                      type="search"
                      value={nodeQuery}
                      onChange={(e) => setNodeQuery(e.target.value)}
                      className="w-full min-w-0 border-0 bg-transparent text-ctrl text-ink placeholder:text-ink-3 focus:outline-none"
                      placeholder="搜索节点或协议…"
                      aria-label="搜索节点或协议"
                    />
                  </div>
                ) : null}

                <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden">
                <DirectionalPane
                  scrollRef={nodeScrollRef}
                  activeKey={selectedProfile.profileId}
                  dir={profileDir}
                  reducedMotion={motionReduced}
                  className="flex flex-1 min-h-0 flex-col gap-0.5 overflow-x-hidden overflow-y-auto scroll-y [scrollbar-gutter:stable] dhl-overlay-scroll-hide pr-2.5"
                >
                  <div className="flex flex-col gap-0.5">
                  {filteredNodes.length > 0 ? (
                    filteredNodes.map((node) => {
                      const spec: RouteOutletSpec = {
                        kind: 'profile_node',
                        profileId: selectedProfile.profileId,
                        profileLabel: selectedProfile.label,
                        nodeName: node.name
                      }
                      const activeNode = isSameOutlet(current, spec)
                      const protoTag = formatProtocolTag(node.protocol)
                      const displayNodeName = smartTruncateNodeName(node.name, filteredNodeNames, 24)
                      const aliveCls =
                        node.alive === true
                          ? 'bg-success'
                          : node.alive === false
                            ? 'bg-danger'
                            : 'bg-ink-3/60'
                      return (
                        <button
                          key={node.kernelName}
                          type="button"
                          data-fx-row="item"
                          className={`flex items-center justify-between gap-2 rounded-inner border px-2.5 py-1 text-left transition-colors cursor-pointer ${
                            activeNode
                              ? 'lg-glass-selected text-ink font-semibold'
                              : 'border-transparent bg-transparent text-ink-2 hover:bg-[var(--hover)] hover:text-ink'
                          }`}
                          onClick={() => {
                            onSelect(spec)
                            onClose()
                          }}
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <span
                              className={`h-1.5 w-1.5 flex-none rounded-full ${aliveCls}`}
                              aria-hidden="true"
                            />
                            <OverflowTooltip
                              text={node.name}
                              displayText={displayNodeName}
                              group="routing-cascade-nodes"
                              className="min-w-0 flex-1 truncate text-ctrl"
                            />
                          </div>
                          <div className="flex flex-none items-center gap-1.5 font-mono text-meta tabular-nums text-ink-3 whitespace-nowrap">
                            {protoTag ? (
                              <span className="rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px text-meta text-ink-2">
                                {protoTag}
                              </span>
                            ) : null}
                            {node.delayMs && node.delayMs > 0 ? (
                              <span
                                className={
                                  node.delayMs < 200
                                    ? 'text-success'
                                    : node.delayMs < 500
                                      ? 'text-warning'
                                      : 'text-danger'
                                }
                              >
                                {node.delayMs}ms
                              </span>
                            ) : null}
                            {activeNode ? <Icon name="check" size={11} className="text-accent" /> : null}
                          </div>
                        </button>
                      )
                    })
                  ) : (
                    <p data-fx-row="item" className="m-0 py-4 text-center text-xs text-ink-3">无匹配节点</p>
                  )}
                  </div>
                </DirectionalPane>
                <OverlayScrollbarRail scrollRef={nodeScrollRef} compact />
                </div>
              </>
            ) : (
              <p className="m-0 py-6 text-center text-xs text-ink-3">暂无可选节点</p>
            )}
          </div>
        </div>
      ) : (
        <p className="m-0 py-6 text-center text-xs text-ink-2">未发现已导入配置</p>
      )}
    </div>
  )
}
