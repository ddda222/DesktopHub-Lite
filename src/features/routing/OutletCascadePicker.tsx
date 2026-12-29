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
import { invokeHost, listenHost } from '@/lib/desktop/desktop'
import { useEscapeLayer } from '@/lib/escapeLayers'
import { smartTruncateNodeName } from '@/lib/smartTruncate'
import { useDelayedLoading } from '@/lib/useDelayedLoading'
import { useWidthLock } from '@/lib/useWidthLock'
import {
  CASCADE_STALE_TIMEOUT_MS,
  CASCADE_SWITCH_DELAY_MS,
  isCursorMovingTowardSubmenu
} from './cascadeSafeTriangle'
import { CrossSubSpeedtestPane } from './CrossSubSpeedtestPane'
import {
  SPEEDTEST_PROGRESS_EVENT,
  filterVisibleSpeedtestResults,
  isSpeedtestRunningPhase,
  loadPersistedExcludedProfileIds,
  reconcileExcludedProfileIds,
  resolveSpeedtestCompletionAction,
  savePersistedExcludedProfileIds,
  toggleProfileExclusion
} from './crossSubSpeedtest'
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
import type {
  CrossSubSpeedtestProgress,
  FlClashProfileCatalogItem,
  RouteOutletSpec,
  SpeedtestNodeResult,
  SpeedtestRegionFilter
} from './types'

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
  const [speedtestView, setSpeedtestView] = useState(false)
  const [speedtestProgress, setSpeedtestProgress] = useState<CrossSubSpeedtestProgress | null>(null)
  const [speedtestRegion, setSpeedtestRegion] = useState<SpeedtestRegionFilter>('ALL')
  const [excludeHighMultiplier, setExcludeHighMultiplier] = useState(true)
  const [excludedProfileIds, setExcludedProfileIds] = useState<string[]>(() =>
    loadPersistedExcludedProfileIds()
  )
  const [speedtestNotice, setSpeedtestNotice] = useState<string | null>(null)
  const autoSwitchedRunIdRef = useRef<number | null>(null)
  const speedtestRunIdRef = useRef<number | null>(null)
  const speedtestRunningRef = useRef(false)
  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect
  const excludedRef = useRef<string[]>(excludedProfileIds)
  excludedRef.current = excludedProfileIds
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
  const speedtestRunning = isSpeedtestRunningPhase(speedtestProgress?.phase)
  speedtestRunningRef.current = speedtestRunning

  const effectiveExcludedIds = useMemo(
    () => reconcileExcludedProfileIds(profileOrder, excludedProfileIds),
    [profileOrder, excludedProfileIds]
  )
  excludedRef.current = effectiveExcludedIds

  // 订阅集合变更时自动清理已删旧订阅并维持至少保留 1 个（新订阅默认勾选）
  useEffect(() => {
    if (profileOrder.length === 0) return
    const next = reconcileExcludedProfileIds(profileOrder, excludedProfileIds)
    const same =
      next.length === excludedProfileIds.length &&
      next.every((id, idx) => id === excludedProfileIds[idx])
    if (!same) {
      setExcludedProfileIds(next)
      savePersistedExcludedProfileIds(next)
    }
  }, [profileOrder, excludedProfileIds])

  const cancelActiveSpeedtest = useCallback((noticeText?: string) => {
    const runId = speedtestRunIdRef.current
    if (speedtestRunningRef.current || runId !== null) {
      speedtestRunningRef.current = false
      speedtestRunIdRef.current = null
      void invokeHost<boolean>('flclash_cancel_cross_sub_speedtest', {
        runId: runId ?? null
      }).catch(() => {})
    }
    if (noticeText) setSpeedtestNotice(noticeText)
  }, [])

  const applySpeedtestProgress = useCallback((next: CrossSubSpeedtestProgress) => {
    setSpeedtestProgress(next)
    if (isSpeedtestRunningPhase(next.phase)) {
      speedtestRunIdRef.current = next.runId
    } else if (speedtestRunIdRef.current === next.runId) {
      speedtestRunIdRef.current = null
    }
    const autoPick = resolveSpeedtestCompletionAction(
      next,
      autoSwitchedRunIdRef.current,
      excludedRef.current
    )
    if (autoPick) {
      autoSwitchedRunIdRef.current = next.runId
      onSelectRef.current({
        kind: 'profile_node',
        profileId: autoPick.profileId,
        profileLabel: autoPick.profileName,
        nodeName: autoPick.nodeName
      })
      setSpeedtestNotice('已切至最快')
    }
  }, [])

  const startCrossSubSpeedtest = useCallback(
    async (
      override?: {
        region?: SpeedtestRegionFilter
        excludeHigh?: boolean
        excludedIds?: string[]
        forceRefresh?: boolean
      }
    ) => {
      const region = override?.region ?? speedtestRegion
      const excludeHigh = override?.excludeHigh ?? excludeHighMultiplier
      const excludedIds = override?.excludedIds ?? excludedRef.current
      const forceRefresh = override?.forceRefresh ?? true
      setSpeedtestView(true)
      setSpeedtestNotice(null)
      try {
        const initial = await invokeHost<CrossSubSpeedtestProgress>(
          'flclash_start_cross_sub_speedtest',
          {
            options: {
              regionFilter: region === 'ALL' ? null : region,
              excludeHighMultiplier: excludeHigh,
              excludedProfileIds: excludedIds,
              forceRefresh
            }
          }
        )
        applySpeedtestProgress(initial)
      } catch (err) {
        setSpeedtestNotice(String(err))
      }
    },
    [speedtestRegion, excludeHighMultiplier, applySpeedtestProgress]
  )

  const loadSpeedtestCache = useCallback(
    async (region: SpeedtestRegionFilter, excludeHigh: boolean, excludedIds: string[]) => {
      try {
        const cached = await invokeHost<CrossSubSpeedtestProgress | null>(
          'flclash_get_cross_sub_speedtest_cache',
          {
            regionFilter: region === 'ALL' ? null : region,
            excludeHighMultiplier: excludeHigh,
            excludedProfileIds: excludedIds
          }
        )
        return cached ?? null
      } catch {
        return null
      }
    },
    []
  )

  // 仅在浮层打开期间订阅实时进度事件；关闭或卸载时立即退订并取消后台测速（静息 0 功耗）
  useEffect(() => {
    if (!open) {
      cancelActiveSpeedtest()
      setSpeedtestView(false)
      setSpeedtestNotice(null)
      autoSwitchedRunIdRef.current = null
      return
    }
    let disposed = false
    let unlisten: (() => void) | null = null
    void listenHost<CrossSubSpeedtestProgress>(SPEEDTEST_PROGRESS_EVENT, (payload) => {
      if (!disposed) applySpeedtestProgress(payload)
    })
      .then((fn) => {
        if (disposed) fn()
        else unlisten = fn
      })
      .catch(() => {})
    return () => {
      disposed = true
      if (unlisten) unlisten()
      cancelActiveSpeedtest()
    }
  }, [open, applySpeedtestProgress, cancelActiveSpeedtest])

  const visibleSpeedtestResults = useMemo(
    () =>
      filterVisibleSpeedtestResults(speedtestProgress?.results ?? [], {
        excludedProfileIds: effectiveExcludedIds,
        regionFilter: speedtestRegion,
        excludeHighMultiplier
      }),
    [speedtestProgress?.results, effectiveExcludedIds, speedtestRegion, excludeHighMultiplier]
  )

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
    setSpeedtestView(false)
    setHoveredProfileId(profileId)
    setPickedProfileId(profileId)
    setNodeQuery('')
    clearFeedbackTimer()
    setSheetFeedback(null)
  }, [clearFeedbackTimer, clearSafeTimers])

  const handleProfilePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      // 处于实测带宽榜视图时，光标划过左栏绝不误切换回普通订阅列表（仅点击左栏切换）
      if (speedtestView) return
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
    [selectedProfileId, speedtestView, clearSafeTimers, commitHoveredProfile]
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

  const handleSpeedtestHeaderClick = async () => {
    if (speedtestRunning) {
      setSpeedtestView(true)
      return
    }
    setSpeedtestView(true)
    setSpeedtestNotice(null)
    const cached = await loadSpeedtestCache(
      speedtestRegion,
      excludeHighMultiplier,
      effectiveExcludedIds
    )
    if (cached) {
      applySpeedtestProgress(cached)
    } else {
      await startCrossSubSpeedtest({ forceRefresh: false })
    }
  }

  const handleSpeedtestRegionChange = async (nextRegion: SpeedtestRegionFilter) => {
    if (nextRegion === speedtestRegion) return
    setSpeedtestRegion(nextRegion)
    setSpeedtestNotice(null)
    if (speedtestRunning) {
      await startCrossSubSpeedtest({ region: nextRegion, forceRefresh: true })
      return
    }
    const cached = await loadSpeedtestCache(nextRegion, excludeHighMultiplier, effectiveExcludedIds)
    if (cached) {
      applySpeedtestProgress(cached)
    } else if (speedtestProgress) {
      setSpeedtestNotice('筛选已变，点重测')
    }
  }

  const handleSpeedtestToggleHighMult = async () => {
    const nextExclude = !excludeHighMultiplier
    setExcludeHighMultiplier(nextExclude)
    setSpeedtestNotice(null)
    if (speedtestRunning) {
      await startCrossSubSpeedtest({ excludeHigh: nextExclude, forceRefresh: true })
      return
    }
    const cached = await loadSpeedtestCache(speedtestRegion, nextExclude, effectiveExcludedIds)
    if (cached) {
      applySpeedtestProgress(cached)
    } else if (speedtestProgress) {
      setSpeedtestNotice('筛选已变，点重测')
    }
  }

  const handleSpeedtestToggleProfile = async (profileId: string) => {
    const { nextExcludedIds, blockedLastProfile } = toggleProfileExclusion(
      profileOrder,
      effectiveExcludedIds,
      profileId
    )
    if (blockedLastProfile) {
      setSpeedtestNotice('至少保留 1 个订阅')
      return
    }
    setExcludedProfileIds(nextExcludedIds)
    savePersistedExcludedProfileIds(nextExcludedIds)
    setSpeedtestNotice(null)
    if (speedtestRunning) {
      await startCrossSubSpeedtest({ excludedIds: nextExcludedIds, forceRefresh: true })
      return
    }
    const cached = await loadSpeedtestCache(speedtestRegion, excludeHighMultiplier, nextExcludedIds)
    if (cached) {
      applySpeedtestProgress(cached)
    } else if (speedtestProgress) {
      setSpeedtestNotice('范围已变，点重测')
    }
  }

  const handleSpeedtestPickNode = (item: SpeedtestNodeResult, rank: number) => {
    if (speedtestRunning) {
      cancelActiveSpeedtest(`已切至 #${rank}`)
    } else {
      setSpeedtestNotice(`已切至 #${rank}`)
    }
    onSelect({
      kind: 'profile_node',
      profileId: item.profileId,
      profileLabel: item.profileName,
      nodeName: item.nodeName
    })
  }

  const speedtestHeaderLabel = speedtestRunning
    ? speedtestProgress?.phase === 'bandwidth_testing' && speedtestProgress.totalCandidates > 0
      ? `测速中 ${Math.min(speedtestProgress.totalCandidates, speedtestProgress.completedCandidates + 1)}/${speedtestProgress.totalCandidates}`
      : '初筛中…'
    : '全订阅找最快'

  return (
    <div
      data-fx-ignore="true"
      data-island-floating-menu="true"
      className="routing-outlet-sheet absolute inset-0 z-40 flex flex-col gap-2 rounded-[var(--select-menu-radius,var(--r-menu))] p-3 overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="flex flex-none items-center justify-between gap-2 min-w-0">
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-ink">{title}</span>
        <div className="flex flex-none items-center gap-1.5 min-w-0">
          {!speedtestRunning && (delayBusy || updateBusy || sheetFeedback) ? (
            <span
              role="status"
              aria-live="polite"
              className={`max-w-[140px] truncate rounded-badge px-1.5 py-0.5 text-meta font-medium ${
                delayBusy || updateBusy
                  ? 'bg-[var(--glass-chip-bg)] text-ink-2'
                  : statusToneCls
              }`}
              title={sheetFeedback?.text}
            >
              {delayBusy ? '测速中…' : updateBusy ? '更新中…' : sheetFeedback?.text}
            </span>
          ) : null}
          {profiles.length > 0 ? (
            <UiButton
              variant={speedtestView ? 'primary' : 'secondary'}
              size="sm"
              className="px-2 tabular-nums"
              leadingIcon={
                <Icon
                  name={speedtestRunning ? 'refresh' : 'zap'}
                  size={12}
                  className={speedtestRunning && !motionReduced ? 'routing-spin' : ''}
                />
              }
              aria-label="跨全订阅实测带宽找最快节点"
              onClick={() => void handleSpeedtestHeaderClick()}
            >
              {speedtestHeaderLabel}
            </UiButton>
          ) : null}
          {speedtestRunning ? (
            <UiButton
              variant="danger"
              size="sm"
              className="px-2"
              aria-label="停止测速"
              onClick={() => cancelActiveSpeedtest('已停止测速')}
            >
              停止
            </UiButton>
          ) : null}
          <UiButton
            variant="ghost"
            size="sm"
            iconOnly
            aria-label="关闭出口选择器"
            onClick={() => {
              cancelActiveSpeedtest()
              onClose()
            }}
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
                cancelActiveSpeedtest()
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
                cancelActiveSpeedtest()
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
                cancelActiveSpeedtest()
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
                const isSelected = !speedtestView && selectedProfile?.profileId === prof.profileId
                const isHovered = !speedtestView && hoveredProfileId === prof.profileId && !isSelected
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
            {speedtestView ? (
              <CrossSubSpeedtestPane
                profiles={profiles}
                current={current}
                progress={speedtestProgress}
                visibleResults={visibleSpeedtestResults}
                regionFilter={speedtestRegion}
                excludeHighMultiplier={excludeHighMultiplier}
                excludedProfileIds={effectiveExcludedIds}
                notice={speedtestNotice}
                motionReduced={motionReduced}
                onChangeRegion={(r) => void handleSpeedtestRegionChange(r)}
                onToggleExcludeHighMultiplier={() => void handleSpeedtestToggleHighMult()}
                onToggleProfile={(pid) => void handleSpeedtestToggleProfile(pid)}
                onRun={(force) => void startCrossSubSpeedtest({ forceRefresh: force })}
                onStop={() => cancelActiveSpeedtest('已停止测速')}
                onPickNode={handleSpeedtestPickNode}
              />
            ) : selectedProfile ? (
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
                      cancelActiveSpeedtest()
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
                  <div className="lg-glass-input flex h-7 min-h-[28px] flex-none items-center gap-1.5 rounded-control px-2 text-ink-2">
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
                  animateOnMount
                  replayWhenReady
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
                            cancelActiveSpeedtest()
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
