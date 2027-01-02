/**
 * 跨配置两级出口选择器（直连 / 跟随默认 / 拒绝 + 配置列表 → 自动选优或具体节点）。
 *
 * 交互与主题约束：
 * - 弹层挂载在 `.routing-panel` 内部受限区域，避免触发灵动岛窗口失焦或误收起；
 * - 接入全局 `useEscapeLayer`，支持按 `Esc` 优先关闭选择器；
 * - 100% 复用全局主题 CSS 变量（适配全部 4 套互斥主题），直连保留语义绿、拒绝保留语义红；
 * - 无长篇说明文案、无多余 hover tooltip，列表保持单一内部滚动区。
 */
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { DirectionalPane, useDirectionalTabDir } from '@/components/DirectionalPane'
import Icon from '@/components/Icon'
import { OverlayScrollbarRail } from '@/components/OverlayScrollbar'
import { QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import { QuietIconButton } from '@/components/quiet/QuietPreviewSheet'
import { QuietRow, QuietRowButton, QuietRowGlyph, QuietRowSub, QuietRowTitle } from '@/components/quiet/QuietRow'
import { invokeHost, listenHost } from '@/lib/desktop/desktop'
import { useEscapeLayer } from '@/lib/escapeLayers'
import { smartTruncateNodeName } from '@/lib/smartTruncate'
import { useDelayedLoading } from '@/lib/useDelayedLoading'
import { useProgressiveRows } from '@/lib/useProgressiveRows'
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
export const OutletTriggerButton = memo(function OutletTriggerButton({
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

  // 无框文本触发器：普通出口不带点；直连 / 拒绝 / 异常用 6px 语义点，失效 / 缺节点时文字才转危险 / 警示色
  const dotTone =
    status.kind === 'profile_missing' || status.kind === 'profile_error'
      ? 'danger'
      : status.kind === 'node_missing'
        ? 'warning'
        : tone === 'direct'
          ? 'success'
          : tone === 'reject'
            ? 'danger'
            : null
  const textTone =
    status.kind === 'profile_missing' || status.kind === 'profile_error'
      ? 'danger'
      : status.kind === 'node_missing'
        ? 'warning'
        : undefined

  return (
    <button
      type="button"
      className={`outlet-trigger routing-outlet-chip${compact ? ' is-compact' : ''} ${maxWidthClass}`}
      data-dhl-part="outlet-trigger"
      data-tone={textTone}
      disabled={disabled}
      aria-label={ariaLabel}
      onClick={(event) => {
        event.stopPropagation()
        onClick()
      }}
    >
      {dotTone ? <span className="routing-outlet-dot" data-tone={dotTone} aria-hidden="true" /> : null}
      <span className="min-w-0 truncate">{label}</span>
      <Icon name="chevron-down" size={10} className="routing-outlet-chev flex-none" />
    </button>
  )
})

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

/** 面板内两级级联选择器浮层：关闭态零 Hook/Effect 开销，开启时才挂载内部实现。 */
export function OutletCascadeSheet(props: OutletCascadeSheetProps) {
  if (!props.open) return null
  return <OutletCascadeSheetInner {...props} />
}

function OutletCascadeSheetInner({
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
  const returnFocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sheetRef = useRef<HTMLDivElement | null>(null)
  const [kbdCol, setKbdCol] = useState<'profiles' | 'nodes'>('nodes')
  const [nodeCursor, setNodeCursor] = useState(0)
  const [kbdActive, setKbdActive] = useState(false)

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
    if (returnFocusTimerRef.current) {
      clearTimeout(returnFocusTimerRef.current)
      returnFocusTimerRef.current = null
    }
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
  // 预计算节点智能截断展示名，避免悬停/键盘移动光标时每行重复 O(N^2) 重算
  const displayNodeNames = useMemo(() => {
    const names = filteredNodes.map((n) => n.name)
    return filteredNodes.map((n) => smartTruncateNodeName(n.name, names, 24))
  }, [filteredNodes])
  const cascadeRectCacheRef = useRef<{ ts: number; subRect: DOMRect; listRect: DOMRect } | null>(null)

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
        const now = performance.now()
        let cached = cascadeRectCacheRef.current
        if (!cached || now - cached.ts > 160) {
          cached = {
            ts: now,
            subRect: submenuEl.getBoundingClientRect(),
            listRect: listEl.getBoundingClientRect()
          }
          cascadeRectCacheRef.current = cached
        }
        const side: 'right' | 'left' = cached.subRect.left >= cached.listRect.left ? 'right' : 'left'
        protectedByTriangle = isCursorMovingTowardSubmenu(prevCursorRef.current, curr, cached.subRect, side)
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

  // ---------------- 键盘：↑↓ 移动、←→ 切栏、↵ 选中（自动选优固定为右栏第 0 行） ----------------
  const currentRef = useRef(current)
  currentRef.current = current
  const filteredNodesRef = useRef(filteredNodes)
  filteredNodesRef.current = filteredNodes

  useEffect(() => {
    if (!open) return
    const cur = currentRef.current
    const pid = selectedProfileId
    const idx =
      cur && cur.kind === 'profile_node' && cur.profileId === pid
        ? filteredNodesRef.current.findIndex((n) => n.name === cur.nodeName)
        : -1
    setNodeCursor(idx >= 0 ? idx + 1 : 0)
  }, [open, selectedProfileId, nodeQuery])

  const safeNodeCursor = Math.max(0, Math.min(filteredNodes.length, nodeCursor))
  const visibleNodeLimit = useProgressiveRows(nodeScrollRef, {
    count: filteredNodes.length,
    activeIndex: Math.max(0, safeNodeCursor - 1),
    resetKey: `${selectedProfileId}:${nodeQuery}`
  })

  // 订阅节点列表缩短时夹紧光标，避免越界后 Enter 无响应
  useEffect(() => {
    setNodeCursor((prev) => Math.max(0, Math.min(filteredNodes.length, prev)))
  }, [filteredNodes.length])

  useEffect(() => {
    if (!open) {
      setKbdActive(false)
      setKbdCol('nodes')
      return
    }
    if (returnFocusTimerRef.current) {
      clearTimeout(returnFocusTimerRef.current)
      returnFocusTimerRef.current = null
    }
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const timer = setTimeout(() => sheetRef.current?.focus({ preventScroll: true }), 0)
    return () => {
      clearTimeout(timer)
      if (returnFocusTimerRef.current) clearTimeout(returnFocusTimerRef.current)
      // 关闭后优先还给仍可用的打开源；若源已卸载或被 inert，优先交还当前打开的侧板，绝不穿透到底层列表
      returnFocusTimerRef.current = setTimeout(() => {
        returnFocusTimerRef.current = null
        if (
          opener &&
          opener.isConnected &&
          opener !== document.body &&
          opener !== document.documentElement &&
          !(opener as HTMLButtonElement).disabled &&
          !opener.closest('[inert]')
        ) {
          opener.focus({ preventScroll: true })
          return
        }
        const openPane = document.querySelector<HTMLElement>('.routing-panel .quiet-pv-pane[data-state="open"]')
        if (openPane) {
          const sheetHost = openPane.querySelector<HTMLElement>('.routing-sheet-host')
          const firstCtrl = openPane.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled)')
          ;(sheetHost ?? firstCtrl)?.focus({ preventScroll: true })
          return
        }
        const listRoot = document.querySelector<HTMLElement>('.routing-panel .routing-scroll-area [data-quiet-focus-root]')
        if (listRoot && !listRoot.closest('[inert]')) {
          listRoot.focus({ preventScroll: true })
          return
        }
        const activeTab = document.querySelector<HTMLElement>('.routing-panel .routing-tab[aria-selected="true"]')
        ;(activeTab ?? document.querySelector<HTMLElement>('.routing-panel button:not(:disabled)'))?.focus({
          preventScroll: true
        })
      }, 0)
    }
  }, [open])

  // 搜索框卸载、按钮禁用或测速停止卸载导致焦点落空时，立刻拉回级联容器防全键盘与 Esc 失灵
  useEffect(() => {
    if (!open) return
    const check = () => {
      const ae = document.activeElement
      const lost =
        !ae || ae === document.body || ae === document.documentElement || !ae.isConnected
      if (lost) sheetRef.current?.focus({ preventScroll: true })
    }
    check()
    const raf = requestAnimationFrame(check)
    return () => cancelAnimationFrame(raf)
  }, [open, selectedProfile?.nodes.length, profileActionBusy, speedtestRunning, speedtestView])

  useEffect(() => {
    if (!open || !kbdActive) return
    const root = kbdCol === 'nodes' ? nodeScrollRef.current : profileListRef.current
    const sel =
      kbdCol === 'nodes'
        ? `[data-cas-node-index="${safeNodeCursor}"]`
        : `[data-profile-id="${CSS.escape(selectedProfileId || '')}"]`
    root?.querySelector<HTMLElement>(sel)?.scrollIntoView({ block: 'nearest' })
  }, [open, kbdActive, kbdCol, safeNodeCursor, selectedProfileId])
  if (!open) return null

  const handleTestDelay = async () => {
    if (!selectedProfile || !onTestProfileDelay || profileActionBusy) return
    sheetRef.current?.focus({ preventScroll: true })
    clearFeedbackTimer()
    setSheetFeedback(null)
    const res = await onTestProfileDelay(selectedProfile.profileId)
    if (res && typeof res === 'object' && 'text' in res) {
      showSheetFeedback(res)
    }
  }

  const handleUpdateSubscription = async () => {
    if (!selectedProfile || !onUpdateProfileSubscription || profileActionBusy) return
    sheetRef.current?.focus({ preventScroll: true })
    clearFeedbackTimer()
    setSheetFeedback(null)
    const res = await onUpdateProfileSubscription(selectedProfile.profileId)
    if (res && typeof res === 'object' && 'text' in res) {
      showSheetFeedback(res)
    }
  }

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

  const statusTone = sheetFeedback?.tone ?? 'ok'

  const pickAuto = () => {
    if (!selectedProfile) return
    cancelActiveSpeedtest()
    onSelect({
      kind: 'profile_auto',
      profileId: selectedProfile.profileId,
      profileLabel: selectedProfile.label
    })
    onClose()
  }

  const pickNode = (nodeName: string) => {
    if (!selectedProfile) return
    cancelActiveSpeedtest()
    onSelect({
      kind: 'profile_node',
      profileId: selectedProfile.profileId,
      profileLabel: selectedProfile.label,
      nodeName
    })
    onClose()
  }

  const pickQuick = (outlet: RouteOutletSpec) => {
    cancelActiveSpeedtest()
    onSelect(outlet)
    onClose()
  }

  const handleSheetKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.altKey || event.metaKey) return
    if (speedtestView || profiles.length === 0) return
    const target = event.target as HTMLElement
    const inInput = target.tagName === 'INPUT'
    const onButton = !inInput && target !== event.currentTarget && Boolean(target.closest('button'))
    const nodeCount = filteredNodes.length + 1
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (inInput && event.key === 'ArrowUp') return
      event.preventDefault()
      setKbdActive(true)
      if (inInput) {
        setKbdCol('nodes')
        setNodeCursor(0)
        sheetRef.current?.focus({ preventScroll: true })
        return
      }
      // 焦点在顶部/栏内按钮上按方向键时，同步将 DOM 焦点移回容器，避免后续 Enter 误触原按钮
      if (onButton) sheetRef.current?.focus({ preventScroll: true })
      const delta = event.key === 'ArrowDown' ? 1 : -1
      if (kbdCol === 'profiles') {
        const at = Math.max(0, profileOrder.indexOf(selectedProfileId))
        const next = profileOrder[Math.max(0, Math.min(profileOrder.length - 1, at + delta))]
        if (next && next !== selectedProfileId) commitHoveredProfile(next)
      } else {
        setNodeCursor((prev) => Math.max(0, Math.min(nodeCount - 1, prev + delta)))
      }
      return
    }
    if (inInput) return
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault()
      setKbdActive(true)
      if (onButton) sheetRef.current?.focus({ preventScroll: true })
      setKbdCol(event.key === 'ArrowRight' ? 'nodes' : 'profiles')
      return
    }
    if (event.key === 'Enter' && !onButton) {
      event.preventDefault()
      setKbdActive(true)
      if (kbdCol === 'profiles') {
        setKbdCol('nodes')
        return
      }
      if (safeNodeCursor <= 0) pickAuto()
      else {
        const node = filteredNodes[safeNodeCursor - 1]
        if (node) pickNode(node.name)
      }
    }
  }

  return (
    <div
      ref={sheetRef}
      data-fx-ignore="true"
      data-island-floating-menu="true"
      data-dhl-part="routing-outlet-sheet"
      data-quiet-focus-root=""
      className="routing-outlet-sheet absolute inset-0 z-40 flex flex-col gap-2 p-3 overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      tabIndex={-1}
      onKeyDown={handleSheetKeyDown}
      onPointerMove={() => {
        if (kbdActive) setKbdActive(false)
      }}
    >
      <div className="flex flex-none items-center justify-between gap-2 min-w-0">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {speedtestView ? (
            <button
              type="button"
              className="quiet-pill routing-cas-pill flex-none"
              aria-label="返回订阅列表"
              onClick={() => {
                setSpeedtestView(false)
                sheetRef.current?.focus({ preventScroll: true })
              }}
            >
              <Icon name="back" size={13} />
              <span>返回订阅</span>
            </button>
          ) : null}
          <span className="routing-cas-title min-w-0 flex-1 truncate">
            {speedtestView ? '全订阅找最快' : title}
          </span>
        </div>
        <div className="flex flex-none items-center gap-1 min-w-0">
          {!speedtestRunning && (delayBusy || updateBusy || sheetFeedback) ? (
            <span
              role="status"
              aria-live="polite"
              className="routing-cas-status"
              data-tone={delayBusy || updateBusy ? undefined : statusTone}
              title={sheetFeedback?.text}
            >
              {delayBusy ? '测速中…' : updateBusy ? '更新中…' : sheetFeedback?.text}
            </span>
          ) : null}
          {!speedtestView && profiles.length > 0 ? (
            <button
              type="button"
              className="quiet-pill routing-cas-pill tabular-nums"
              aria-label="跨全订阅实测带宽找最快节点"
              aria-pressed={false}
              onClick={() => void handleSpeedtestHeaderClick()}
            >
              <Icon
                name={speedtestRunning ? 'refresh' : 'zap'}
                size={13}
                className={speedtestRunning && !motionReduced ? 'routing-spin' : ''}
              />
              <span>{speedtestHeaderLabel}</span>
            </button>
          ) : null}
          {speedtestRunning ? (
            <button
              type="button"
              className="quiet-pill routing-cas-pill routing-pill is-danger"
              aria-label="停止测速"
              onClick={() => {
                cancelActiveSpeedtest('已停止测速')
                sheetRef.current?.focus({ preventScroll: true })
              }}
            >
              <Icon name="stop" size={13} />
              <span>停止</span>
            </button>
          ) : null}
          <QuietIconButton
            icon="close"
            label="关闭出口选择器"
            onClick={() => {
              cancelActiveSpeedtest()
              onClose()
            }}
          />
        </div>
      </div>

      {!speedtestView && (allowDirect || allowDefault || allowReject) ? (
        <div className="routing-cas-quick flex flex-none flex-wrap items-center gap-2">
          {allowDirect ? (
            <button
              type="button"
              className="quiet-pill routing-cas-pill"
              aria-pressed={current?.kind === 'direct'}
              onClick={() => pickQuick({ kind: 'direct' })}
            >
              <span className="routing-cas-dot" data-tone="success" aria-hidden="true" />
              <span>直连</span>
            </button>
          ) : null}
          {allowDefault ? (
            <button
              type="button"
              className="quiet-pill routing-cas-pill"
              aria-pressed={current?.kind === 'default'}
              onClick={() => pickQuick({ kind: 'default' })}
            >
              <span className="routing-cas-dot" aria-hidden="true" />
              <span>跟随默认</span>
            </button>
          ) : null}
          {allowReject ? (
            <button
              type="button"
              className="quiet-pill routing-cas-pill"
              aria-pressed={current?.kind === 'reject'}
              onClick={() => pickQuick({ kind: 'reject' })}
            >
              <span className="routing-cas-dot" data-tone="danger" aria-hidden="true" />
              <span>拒绝</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {profiles.length > 0 ? (
        speedtestView ? (
          <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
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
              onStop={() => {
                cancelActiveSpeedtest('已停止测速')
                sheetRef.current?.focus({ preventScroll: true })
              }}
              onPickNode={handleSpeedtestPickNode}
            />
          </div>
        ) : (
        <div className="grid flex-1 min-h-0 grid-cols-[minmax(164px,40%)_1fr] gap-2 overflow-hidden">
          <div
            className="routing-cas-col relative flex min-h-0 flex-col overflow-hidden"
            data-quiet-kbd={kbdActive && kbdCol === 'profiles' ? 'true' : undefined}
            onPointerMove={handleProfilePointerMove}
            onPointerLeave={() => {
              prevCursorRef.current = null
              clearSafeTimers()
              setHoveredProfileId(null)
            }}
          >
            <div
              ref={profileListRef}
              className="quiet-list flex flex-1 min-h-0 overflow-x-hidden overflow-y-auto scroll-y [scrollbar-gutter:stable] dhl-overlay-scroll-hide pr-2"
              role="listbox"
              aria-label="订阅"
            >
              {profiles.map((prof, idx) => {
                const isSelected = !speedtestView && selectedProfile?.profileId === prof.profileId
                const isHovered = !speedtestView && hoveredProfileId === prof.profileId && !isSelected
                const isCurProfile =
                  (current?.kind === 'profile_auto' || current?.kind === 'profile_node') &&
                  current.profileId === prof.profileId
                const tone =
                  prof.severity === 'error' ? 'danger' : prof.severity === 'warning' ? 'warning' : 'success'
                const nodesText = `${prof.aliveNodes}/${prof.totalNodes} 节点`
                const remainingText = formatProfileRemaining(prof)
                const name = prof.label || prof.prefix
                return (
                  <QuietRow
                    key={prof.profileId}
                    index={idx}
                    selected={isSelected}
                    size="dense"
                    className={isHovered ? 'is-hover' : undefined}
                    ariaLabel={name}
                    main={
                      <>
                        <QuietRowTitle
                          trailing={
                            prof.isActive || isCurProfile ? (
                              <>
                                {prof.isActive ? <span className="routing-badge">当前</span> : null}
                                {isCurProfile ? (
                                  <Icon name="check" size={12} className="routing-cas-check flex-none" />
                                ) : null}
                              </>
                            ) : undefined
                          }
                        >
                          <span className="routing-cas-dot routing-cas-dot-inline" data-tone={tone} aria-hidden="true" />
                          {name}
                        </QuietRowTitle>
                        <QuietRowSub className="tabular-nums">
                          {nodesText}
                          {remainingText && remainingText !== nodesText ? ` · ${remainingText}` : null}
                        </QuietRowSub>
                      </>
                    }
                    onActivate={() => {
                      setKbdCol('profiles')
                      commitHoveredProfile(prof.profileId)
                    }}
                    dataAttrs={{ 'data-profile-id': prof.profileId, 'data-dhl-part': 'routing-cas-profile' }}
                  />
                )
              })}
            </div>
            <OverlayScrollbarRail scrollRef={profileListRef} compact />
          </div>

          <div
            ref={nodePaneRef}
            className="flex flex-col gap-1 min-h-0 overflow-hidden"
            data-quiet-kbd={kbdActive && kbdCol === 'nodes' ? 'true' : undefined}
            onPointerEnter={() => {
              // 光标进入右侧节点面板后立刻解除安全区保护与待切换定时器
              clearSafeTimers()
              setHoveredProfileId(null)
            }}
          >
            {selectedProfile ? (
              <>
                <div className="routing-sec-row flex-none">
                  <span className="quiet-sec routing-sec-label">
                    节点 · <span className="tabular-nums">{selectedProfile.nodes.length}</span>
                  </span>
                  {onTestProfileDelay || onUpdateProfileSubscription ? (
                    <span className="routing-sec-trail">
                      {onTestProfileDelay ? (
                        <QuietRowButton
                          ref={delayBtnLock.ref}
                          style={delayBtnLock.style}
                          disabled={profileActionBusy}
                          title="并发测速当前订阅全部节点"
                          aria-label={`测速 ${selectedProfile.label || selectedProfile.prefix}`}
                          onClick={() => void handleTestDelay()}
                        >
                          <Icon
                            name={showDelaySpinner ? 'refresh' : 'swap'}
                            size={13}
                            className={showDelaySpinner && !motionReduced ? 'routing-spin' : ''}
                          />
                          <span>{showDelaySpinner ? '测速中…' : '测速'}</span>
                        </QuietRowButton>
                      ) : null}
                      {onUpdateProfileSubscription ? (
                        <QuietRowButton
                          ref={updateBtnLock.ref}
                          style={updateBtnLock.style}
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
                            size={13}
                            className={showUpdateSpinner && !motionReduced ? 'routing-spin' : ''}
                          />
                          <span>{showUpdateSpinner ? '更新中…' : '更新'}</span>
                        </QuietRowButton>
                      ) : null}
                    </span>
                  ) : null}
                </div>

                {selectedProfile.nodes.length > 8 ? (
                  <label className="routing-cas-search">
                    <Icon name="search" size={13} />
                    <input
                      type="text"
                      value={nodeQuery}
                      onChange={(e) => setNodeQuery(e.target.value)}
                      placeholder="搜索节点或协议"
                      aria-label="搜索节点或协议"
                      spellCheck={false}
                      autoComplete="off"
                    />
                  </label>
                ) : null}

                <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden">
                  <DirectionalPane
                    scrollRef={nodeScrollRef}
                    activeKey={selectedProfile.profileId}
                    dir={profileDir}
                    reducedMotion={motionReduced}
                    animateOnMount
                    replayWhenReady
                    className="flex flex-1 min-h-0 flex-col overflow-x-hidden overflow-y-auto scroll-y [scrollbar-gutter:stable] dhl-overlay-scroll-hide pr-2"
                  >
                    <div className="quiet-list" role="listbox" aria-label="节点">
                      <QuietRow
                        index={0}
                        selected={safeNodeCursor === 0}
                        size="mini"
                        ariaLabel="自动选优"
                        lead={<QuietRowGlyph icon="zap" />}
                        main={<QuietRowTitle>自动选优</QuietRowTitle>}
                        fixedTrail={
                          <span className="routing-cas-trail">
                            <span className="max-w-[120px] truncate text-ink-3">
                              {selectedProfile.selectedNode || `${selectedProfile.aliveNodes} 可用`}
                            </span>
                            {isSameOutlet(current, {
                              kind: 'profile_auto',
                              profileId: selectedProfile.profileId,
                              profileLabel: selectedProfile.label
                            }) ? (
                              <Icon name="check" size={12} className="routing-cas-check" />
                            ) : null}
                          </span>
                        }
                        onPointerEnter={() => setNodeCursor(0)}
                        onActivate={pickAuto}
                        dataAttrs={{ 'data-cas-node-index': '0', 'data-dhl-part': 'routing-cas-auto' }}
                      />
                      {filteredNodes.length > 0 ? (
                        filteredNodes.slice(0, visibleNodeLimit).map((node, i) => {
                          const rowIndex = i + 1
                          const spec: RouteOutletSpec = {
                            kind: 'profile_node',
                            profileId: selectedProfile.profileId,
                            profileLabel: selectedProfile.label,
                            nodeName: node.name
                          }
                          const activeNode = isSameOutlet(current, spec)
                          const protoTag = formatProtocolTag(node.protocol)
                          const displayNodeName = displayNodeNames[i] ?? node.name
                          const aliveTone = node.alive === true ? 'success' : node.alive === false ? 'danger' : undefined
                          const delayTone =
                            node.delayMs && node.delayMs > 0
                              ? node.delayMs < 200
                                ? 'success'
                                : node.delayMs < 500
                                  ? 'warning'
                                  : 'danger'
                              : undefined
                          return (
                            <QuietRow
                              key={node.kernelName}
                              index={rowIndex}
                              selected={nodeCursor === rowIndex}
                              size="mini"
                              ariaLabel={node.name}
                              lead={<span className="routing-cas-dot" data-tone={aliveTone} aria-hidden="true" />}
                              main={<QuietRowTitle>{displayNodeName}</QuietRowTitle>}
                              fixedTrail={
                                <span className="routing-cas-trail">
                                  {protoTag ? <span className="routing-cas-proto">{protoTag}</span> : null}
                                  {delayTone ? (
                                    <span className="routing-delay" data-tone={delayTone}>
                                      {node.delayMs}ms
                                    </span>
                                  ) : null}
                                  {activeNode ? <Icon name="check" size={12} className="routing-cas-check" /> : null}
                                </span>
                              }
                              onPointerEnter={() => setNodeCursor(rowIndex)}
                              onActivate={() => pickNode(node.name)}
                              dataAttrs={{
                                'data-cas-node-index': String(rowIndex),
                                'data-fx-row': 'item',
                                'data-dhl-part': 'routing-cas-node'
                              }}
                            />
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
        )
      ) : (
        <QuietEmptyState
          compact
          art={null}
          title="未发现已导入配置"
          dataAttrs={{ 'data-dhl-part': 'routing-empty-cascade' }}
        />
      )}
    </div>
  )
}
