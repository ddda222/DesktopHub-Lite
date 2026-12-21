import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties
} from 'react'
import { useShallow } from 'zustand/react/shallow'
import GsapPresence from '@/components/GsapPresence'
import GlassLight from '@/components/GlassLight'
import { GlassLayer, followGlass, type GlassOptics } from '@/components/liquid-glass/glass-layer'
import AudioMixer from '@/features/audio/AudioMixer'
import ClipboardPopover from '@/features/clipboard/ClipboardPopover'
import FileShelf from '@/features/files/FileShelf'
import MailNotices from '@/features/mail/MailNotices'
import { providerName, useMailList, type MailNotice } from '@/features/mail/mail'
import { formatMailSenderLabel, splitMailNotices } from '@/features/mail/mailFormat'
import NotificationsCenter from '@/features/notifications/NotificationsCenter'
import {
  countUnreadAgentFeed,
  hasNotificationsBadgeDot
} from '@/features/notifications/agentFeedFormat'
import {
  disposeAgentFeed,
  ensureAgentFeedReady,
  useAgentFeedStore
} from '@/features/notifications/agentFeedStore'
import {
  disposeNotifications,
  ensureNotificationsReady,
  useNotificationsStore
} from '@/features/notifications/notificationsStore'
import OcrResultPanel from '@/features/ocr/OcrResultPanel'
import PackConsole from '@/features/pack/PackConsole'
import { clock, useTaskRunner } from '@/features/pack/useTaskRunner'
import FlClashRoutingPanel from '@/features/routing/FlClashRoutingPanel'
import StickyNotesView from '@/features/sticky/StickyNotesView'
import TranslationPanel from '@/features/translation/TranslationPanel'
import { invokeHost, listenHost } from '@/lib/desktop/desktop'
import {
  runNanoArmorCoalesce,
  type NanoArmorCoalesceHandle,
  type NanoCoalescePerfMetrics
} from '@/lib/particles'
import { isGlassThemeMode } from '@/lib/themes'
import { useWindowDrag } from '@/lib/useWindowDrag'
import {
  closeOcrPanel,
  openSettings,
  pushToast,
  selectIslandPage,
  selectVisibleApps,
  setCategory,
  startScreenOcr,
  useHubStore
} from '@/store'
import { resolveMatchedCategoryId, searchAppsAcrossCategories } from './appSearch'
import { computeTopShellWidth, resolveCapsuleTucked } from './capsuleVisibility'
import CapsuleEdgeProgress from './components/CapsuleEdgeProgress'
import IslandAppLauncher, { type IslandAppLauncherHandle } from './components/IslandAppLauncher'
import IslandCapsuleBar from './components/IslandCapsuleBar'
import IslandContextMenu from './components/IslandContextMenu'
import IslandDropZoneMorph from './components/IslandDropZoneMorph'
import IslandParticleLayer from './components/IslandParticleLayer'
import IslandPackStrip from './components/IslandPackStrip'
import IslandToolbar, {
  type IslandSectionValue,
  type IslandToolbarHandle
} from './components/IslandToolbar'
import OrcaQuickCard from './components/OrcaQuickCard'
import { useAppDragReorder } from './composables/useAppDragReorder'
import { useCapsuleEdgeProgress } from './composables/useCapsuleEdgeProgress'
import { useCapsuleTelemetry } from './composables/useCapsuleTelemetry'
import { useCursorDodge } from './composables/useCursorDodge'
import { clearRestingLayerProps, useIslandGeometry } from './composables/useIslandGeometry'
import {
  useIslandInteraction,
  type GeometryInteractionBridge,
  type QuickImageOcrPayload
} from './composables/useIslandInteraction'
import { useIslandContextMenu } from './composables/useIslandContextMenu'
import { CLEAR_RESTING_LAYER_PROPS, useIslandLayout } from './composables/useIslandLayout'
import { useIslandLivingMotion } from './composables/useIslandLivingMotion'
import { useNotificationPulse } from './composables/useNotificationPulse'
import { useOrcaAccounts } from './composables/useOrcaAccounts'
import { shouldKeepTranslationOpen } from './dismissGesture'
import {
  resolveLivingState,
  type ActiveSiteExitContext,
  type LivingReceipt
} from './livingMotion'
import { resolveEffectiveExpanded } from './motionEnvelope'
import CapsuleOrbitTrack from './motion/CapsuleOrbitTrack'
import LiquidSkin from './motion/LiquidSkin'
import { useIslandEffects } from './motion/useIslandEffects'
import { computeNotchEarMetrics } from './notchPath'
import type { IslandVariant } from './motion/LiquidSkin'
import { shouldRevealCapsuleForPulse } from './notificationPulse'
import {
  countUnreadOrcaActivities,
  formatQuestionCapsulePrompt,
  shouldAutoExpandForPrompt,
  type OrcaActivityRecord
} from './orcaActivity'
import { createOwnedElementBinder } from './refOwnership'
import { useApprovals } from './useApprovals'

import './styles/island-base.css'
import './styles/island-controls.css'
import './styles/island-variants.css'
import './styles/island-subcomponents.css'

const VARIANT: IslandVariant = 'standard'

export default function IslandEntry() {
  // Store 订阅（纯 Tauri 桌面端单浅色主题）
  const apps = useHubStore((s) => s.apps)
  const categories = useHubStore((s) => s.categories)
  const activeCategoryId = useHubStore((s) => s.ui.activeCategoryId)
  const islandAnchor = useHubStore((s) => s.ui.islandAnchor)
  const hostExpanded = useHubStore((s) => s.ui.islandExpanded)
  const page = useHubStore((s) => s.ui.islandPage)
  const detailId = useHubStore((s) => s.ui.detailId)
  const suppressed = useHubStore((s) => s.ui.fullscreenSuppressed)
  const islandReducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const islandAppearance = useHubStore((s) => s.ui.islandAppearance)
  const wechatEnabled = useHubStore((s) => s.ui.wechatEnabled)
  const wechatAttention = useHubStore((s) => s.ui.wechatAttention)
  const enableSystemNotifications = useHubStore((s) => s.ui.enableSystemNotifications !== false)
  const agentQuestionNotify = useHubStore((s) => s.ui.agentQuestionNotify !== false)
  const ocrState = useHubStore((s) => s.ocr)
  const translationState = useHubStore((s) => s.translation)
  const ocrShortcut = useHubStore((s) => s.shortcuts.ocr)
  const activeReceipt = useHubStore((s) => s.capsuleReceipt)
  const visibleApps = useHubStore(useShallow(selectVisibleApps))

  // 壳层与子组件透传 DOM 引用
  const elementRef = useRef<HTMLElement | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const coalesceCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const topShellElRef = useRef<HTMLDivElement | null>(null)
  const splitBridgeElRef = useRef<HTMLDivElement | null>(null)
  const cardShellElRef = useRef<HTMLDivElement | null>(null)
  const glassHostRef = useRef<HTMLDivElement | null>(null)
  const splitTopGlassHostRef = useRef<HTMLDivElement | null>(null)
  const attentionElRef = useRef<HTMLDivElement | null>(null)
  const capsuleTextElRef = useRef<HTMLElement | null>(null)
  const capsuleStatusLabelElRef = useRef<HTMLElement | null>(null)
  const quickCodeTextElRef = useRef<HTMLElement | null>(null)
  const appGridElRef = useRef<HTMLElement | null>(null)
  const appSearchElRef = useRef<HTMLInputElement | null>(null)
  const appLauncherRef = useRef<IslandAppLauncherHandle | null>(null)
  const toolbarRef = useRef<IslandToolbarHandle | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const chromeRef = useRef<HTMLElement | null>(null)
  const modeNavRef = useRef<HTMLElement | null>(null)
  const ordinaryPaneElRef = useRef<HTMLDivElement | null>(null)
  const dismissHandleRef = useRef<HTMLButtonElement | null>(null)

  const disposedRef = useRef(false)
  useEffect(() => {
    disposedRef.current = false
    return () => {
      disposedRef.current = true
    }
  }, [])

  // 多宿主分支（top/body 工具栏、dock/dual/rail 导航）带源标识绑定器，防止旧分支晚卸载清零新元素
  const chromeRefBinder = useMemo(
    () =>
      createOwnedElementBinder<HTMLElement>({
        get value() {
          return chromeRef.current
        },
        set value(el) {
          chromeRef.current = el
        }
      }),
    []
  )
  const modeNavRefBinder = useMemo(
    () =>
      createOwnedElementBinder<HTMLElement>({
        get value() {
          return modeNavRef.current
        },
        set value(el) {
          modeNavRef.current = el
        }
      }),
    []
  )
  const bindTopChromeEl = useMemo(() => chromeRefBinder.bind('top-toolbar'), [chromeRefBinder])
  const bindTopModeNavEl = useCallback(
    (el: HTMLElement | null, slot: 'dock' | 'dual' | 'segment' = 'dock') => {
      modeNavRefBinder.set(`top-${slot}`, el)
    },
    [modeNavRefBinder]
  )

  // 延迟桥接引用（用于消除相互调用的循环依赖）
  const interactionBridgeRef = useRef<ReturnType<typeof useIslandInteraction> | null>(null)
  const geometryBridgeRef = useRef<ReturnType<typeof useIslandGeometry> | null>(null)
  const ctxBridgeRef = useRef<ReturnType<typeof useIslandContextMenu> | null>(null)
  const dragBridgeRef = useRef<ReturnType<typeof useAppDragReorder> | null>(null)
  const dodgeBridgeRef = useRef<ReturnType<typeof useCursorDodge> | null>(null)

  // 核心交互与布局状态
  const [windowDragging, setWindowDragging] = useState(false)
  const [hovering, setHovering] = useState(false)
  const [hoveringQuickAction, setHoveringQuickAction] = useState(false)
  const [composing, setComposing] = useState(false)
  const [pressed, setPressed] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [receivingFiles, setReceivingFiles] = useState(false)
  const [geometryMoving, setGeometryMoving] = useState(false)
  const [closingFromExpanded, setClosingFromExpanded] = useState(false)
  const [hoverClosing, setHoverClosing] = useState(false)
  const [directJumpHold, setDirectJumpHold] = useState(false)
  const directJumpHoldTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [barWindowVisible, setBarWindowVisible] = useState(true)
  const [dropZoneProximityActive, setDropZoneProximityActive] = useState(false)
  const [dropZoneOleActive, setDropZoneOleActive] = useState(false)
  const [paneDir, setPaneDir] = useState<1 | -1>(1)
  const [contentHeight, setContentHeight] = useState(330)
  const [chromeHeight, setChromeHeight] = useState(56)
  const [attentionHeight, setAttentionHeight] = useState(0)
  const [availableWidth, setAvailableWidth] = useState(() =>
    typeof window !== 'undefined' ? window.screen.availWidth : 1920
  )
  const [hoveredNavSection, setHoveredNavSection] = useState<IslandSectionValue | null>(null)

  const [reducedMotion, setReducedMotion] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false
  )
  const motionReduced = islandReducedMotion || reducedMotion
  const keepCapsuleVisible = Boolean(islandAppearance.keepCapsuleVisible)

  const clearDirectJumpHold = useCallback(() => {
    clearTimeout(directJumpHoldTimerRef.current)
    directJumpHoldTimerRef.current = undefined
    setDirectJumpHold(false)
  }, [])

  const armDirectJumpHold = useCallback(() => {
    setDirectJumpHold(true)
    clearTimeout(directJumpHoldTimerRef.current)
    directJumpHoldTimerRef.current = setTimeout(() => {
      directJumpHoldTimerRef.current = undefined
      setDirectJumpHold(false)
    }, 1200)
  }, [])

  const hoveringRef = useRef(hovering)
  hoveringRef.current = hovering

  const windowDrag = useWindowDrag(viewportRef, {
    onPress: () => {
      ctxBridgeRef.current?.closeContextMenu()
      setWindowDragging(true)
      setPressed(true)
      interactionBridgeRef.current?.cancelHover()
      interactionBridgeRef.current?.clearLeaveTimer()
      interactionBridgeRef.current?.cancelHoverClose()
    },
    onEnd: () => {
      setWindowDragging(false)
      setPressed(false)
      if (!hoveringRef.current && interactionBridgeRef.current?.leftAfterExpand) {
        interactionBridgeRef.current.leave()
      }
    },
    onError: (error) => pushToast(`无法拖动窗口：${String(error)}`, 'error')
  })

  // 邮件、快捷动作、应用搜索与待答队列状态
  const reportToastError = useCallback((message: string) => pushToast(message, 'error'), [])
  const mailNotices = useMailList<MailNotice>(
    'bar',
    'mail_notices',
    'mail-notices-changed',
    reportToastError
  )
  const [mailSelected, setMailSelected] = useState(false)
  const viewingMail = mailSelected && mailNotices.length > 0
  const [seenMail, setSeenMail] = useState<string[]>([])
  const newMail = useMemo(
    () => mailNotices.filter((item) => !seenMail.includes(item.id)),
    [mailNotices, seenMail]
  )
  const [previewQuickMailCode, setPreviewQuickMailCode] = useState<MailNotice | null>(null)
  const { quickCodeMail: realQuickMailCode, ordinaryMails: ordinaryNewMail } = useMemo(
    () => splitMailNotices(newMail),
    [newMail]
  )
  const quickMailCode = previewQuickMailCode ?? realQuickMailCode
  const ordinaryMailTooltip = useMemo(() => {
    const [first] = ordinaryNewMail
    if (!first) return ''
    if (ordinaryNewMail.length > 1) return `${ordinaryNewMail.length} 封新邮件 · 点击标记已阅`
    return `${formatMailSenderLabel(first)}：${first.subject || '新邮件'}（点击标记已阅）`
  }, [ordinaryNewMail])
  const [copyingQuickCode, setCopyingQuickCode] = useState(false)
  const [quickOcrClip, setQuickOcrClip] = useState<QuickImageOcrPayload | null>(null)
  const [appSearch, setAppSearch] = useState('')
  const showAppNames = islandAppearance.showAppNames !== false
  const appSearchQuery = appSearch.trim()
  const appSearchMatches = useMemo(() => {
    if (!appSearchQuery) return []
    return searchAppsAcrossCategories(apps, appSearchQuery, activeCategoryId)
  }, [apps, appSearchQuery, activeCategoryId])
  const filteredApps = useMemo(() => {
    if (!appSearchQuery) return visibleApps
    return appSearchMatches.map((hit) => hit.app)
  }, [appSearchQuery, visibleApps, appSearchMatches])
  const matchedCategoryId = useMemo(
    () => resolveMatchedCategoryId(appSearchQuery, appSearchMatches, categories),
    [appSearchQuery, appSearchMatches, categories]
  )

  const preSearchCategoryIdRef = useRef<string | null>(null)
  const manualCategoryDuringSearchRef = useRef(false)
  const prevSearchActiveRef = useRef(false)

  useEffect(() => {
    const active = Boolean(appSearchQuery)
    const wasActive = prevSearchActiveRef.current
    prevSearchActiveRef.current = active

    if (active && !wasActive) {
      preSearchCategoryIdRef.current = activeCategoryId
      manualCategoryDuringSearchRef.current = false
    }
    if (active) {
      if (
        !manualCategoryDuringSearchRef.current &&
        matchedCategoryId &&
        matchedCategoryId !== activeCategoryId
      ) {
        setCategory(matchedCategoryId)
      }
      return
    }
    const hadManualOverride = manualCategoryDuringSearchRef.current
    manualCategoryDuringSearchRef.current = false
    if (!hadManualOverride && wasActive && preSearchCategoryIdRef.current) {
      const restoreId = preSearchCategoryIdRef.current
      preSearchCategoryIdRef.current = null
      const restoreExists =
        restoreId === 'all' || categories.some((cat) => cat.id === restoreId)
      if (restoreExists && restoreId !== activeCategoryId) {
        setCategory(restoreId)
      }
    } else {
      preSearchCategoryIdRef.current = null
    }
  }, [appSearchQuery, matchedCategoryId, activeCategoryId, categories])

  const handleSelectCategory = useCallback(
    (categoryId: string) => {
      preSearchCategoryIdRef.current = null
      if (appSearchQuery) {
        manualCategoryDuringSearchRef.current = true
      }
      setCategory(categoryId)
    },
    [appSearchQuery]
  )

  const mailSummary = useMemo(() => {
    const [first] = newMail
    if (!first) return ''
    return newMail.length > 1
      ? `${newMail.length} 封新邮件`
      : `${providerName[first.provider]} · ${first.code ? '验证码' : '新邮件'}`
  }, [newMail])

  const { items: approvalItems, busy: answering, answer: answerApproval } =
    useApprovals(reportToastError)
  const pendingPrompts = useMemo(
    () => approvalItems.filter((item) => item.kind !== 'notice'),
    [approvalItems]
  )
  const pendingPromptCount = pendingPrompts.length
  const questionCapsulePrompt = useMemo(
    () => (agentQuestionNotify ? formatQuestionCapsulePrompt(pendingPrompts) : null),
    [agentQuestionNotify, pendingPrompts]
  )
  const [questionCardOpen, setQuestionCardOpen] = useState(() => shouldAutoExpandForPrompt())
  const [orcaActivities, setOrcaActivities] = useState<OrcaActivityRecord[]>([])
  const [selectedOrcaActivityId, setSelectedOrcaActivityId] = useState<string | null>(null)
  const [orcaActivityOpen, setOrcaActivityOpen] = useState(false)
  const [notifTabRequest, setNotifTabRequest] = useState<{
    tab: 'system' | 'agent'
    seq: number
  }>({ tab: 'system', seq: 0 })
  const unreadOrcaActivityCount = useMemo(
    () => countUnreadOrcaActivities(orcaActivities),
    [orcaActivities]
  )
  const sysNotifUnread = useNotificationsStore((s) => s.unread)
  const sysNotifToastSeq = useNotificationsStore((s) => s.toastSeq)
  const agentFeedItems = useAgentFeedStore((s) => s.items)
  const unreadAgentFeedCount = useMemo(
    () => countUnreadAgentFeed(agentFeedItems),
    [agentFeedItems]
  )
  const notificationsHasDot = useMemo(
    () =>
      hasNotificationsBadgeDot({
        enableSystemNotifications,
        systemUnread: sysNotifUnread,
        pendingPromptCount,
        unreadAgentFeedCount
      }),
    [enableSystemNotifications, sysNotifUnread, pendingPromptCount, unreadAgentFeedCount]
  )
  const { task: runTask, log: runLog, elapsedMs: runElapsed } = useTaskRunner(
    reportToastError,
    { withLog: true }
  )

  useEffect(() => {
    void ensureNotificationsReady()
    void ensureAgentFeedReady()
    return () => {
      disposeNotifications()
      disposeAgentFeed()
    }
  }, [])

  // 当收到跳转到通知智能体页签的信号时，确保通知页优先切到「智能体」子页签。
  useEffect(() => {
    if (questionCardOpen || orcaActivityOpen) {
      setNotifTabRequest((prev) => ({ tab: 'agent', seq: prev.seq + 1 }))
      setQuestionCardOpen(false)
      setOrcaActivityOpen(false)
    }
  }, [questionCardOpen, orcaActivityOpen])

  // 阶段 3：彻底解除旧版全岛霸屏模态遮罩，提问/审批内嵌至「通知 → 智能体」子页签。
  const blockingApproval = null
  const viewingOrcaActivity = false
  const expanded = resolveEffectiveExpanded({
    blockingApproval: false,
    hostExpanded,
    hoverClosing,
    directJumpHold
  })

  const [readingExplanation, setReadingExplanationState] = useState(false)
  const readingSyncRef = useRef(Promise.resolve())
  const setReadingExplanation = useCallback((active: boolean) => {
    setReadingExplanationState((prev) => {
      if (prev === active) return prev
      readingSyncRef.current = readingSyncRef.current
        .then(() => invokeHost<void>('set_island_reading_explanation', { active }))
        .catch(() => pushToast('无法同步灵动岛的展开状态', 'error'))
      return active
    })
  }, [])

  const ocrPanelOpen = ocrState.open
  const hasOcrCache = !ocrPanelOpen && ocrState.status === 'done' && Boolean(ocrState.text.trim())
  const keepTaskOpen =
    ocrPanelOpen ||
    viewingOrcaActivity ||
    (!viewingMail &&
      ((page === 'translation' && shouldKeepTranslationOpen(translationState)) ||
        (page === 'clipboard' && readingExplanation)))

  /* ==================== 1. 通知脉冲、遥测与 Orca 双账号 Hooks ==================== */
  const [urgentFeedback, setUrgentFeedback] = useState(false)
  const [orcaQuickCardOpen, setOrcaQuickCardOpen] = useState(false)
  const [livingReceipt, setLivingReceipt] = useState<LivingReceipt | null>(null)
  const [activeSiteExit, setActiveSiteExit] = useState<ActiveSiteExitContext | null>(null)

  const tuckedRef = useRef(false)

  const pulse = useNotificationPulse({
    expanded,
    tucked: tuckedRef.current,
    hovering,
    blockingApproval,
    mailNotices,
    newMail,
    viewingMail,
    setMailSelected,
    seenMail,
    setSeenMail,
    approvalItems,
    answerApproval,
    setOrcaActivities,
    setSelectedOrcaActivityId
  })

  const dropZoneMorphActive =
    !expanded && !blockingApproval && (dropZoneProximityActive || dropZoneOleActive)
  const rawTucked = resolveCapsuleTucked({
    fullscreenSuppressed: suppressed,
    keepCapsuleVisible,
    expanded,
    urgentFeedback,
    pulseRevealing: shouldRevealCapsuleForPulse(pulse.notificationPulse),
    promptRevealing: Boolean(questionCapsulePrompt)
  })
  const tucked = rawTucked && !dropZoneMorphActive
  tuckedRef.current = tucked

  const revealed = !tucked
  const materialRequested = islandAppearance.webgl !== false
  const { active: effectsActive, quality, plainMaterial } = useIslandEffects(
    panelRef,
    tucked,
    motionReduced,
    materialRequested
  )
  const shape: 'line' | 'compact' | 'expanded' = tucked
    ? 'line'
    : expanded
      ? 'expanded'
      : 'compact'
  const [glassAvailable, setGlassAvailable] = useState(true)
  const [desktopTone, setDesktopTone] = useState<'light' | 'dark'>(() =>
    typeof document !== 'undefined' &&
    (document.documentElement.dataset.desktopTargetTone === 'dark' ||
      document.documentElement.dataset.desktopTone === 'dark')
      ? 'dark'
      : 'light'
  )
  const [toneMix, setToneMix] = useState<number>(() => (desktopTone === 'dark' ? 1 : 0))
  const toneMixRef = useRef(toneMix)
  toneMixRef.current = toneMix
  const activeTheme = useHubStore((s) => s.settings.theme)
  const materialAllowed = materialRequested && !motionReduced && !plainMaterial && isGlassThemeMode(activeTheme)
  const materialReady = materialAllowed && effectsActive

  useEffect(() => {
    if (!materialAllowed) setGlassAvailable(true)
  }, [materialAllowed])

  useEffect(() => {
    const syncTone = () => {
      const next =
        document.documentElement.dataset.desktopTargetTone === 'dark' ||
        document.documentElement.dataset.desktopTone === 'dark'
          ? 'dark'
          : 'light'
      setDesktopTone((prev) => (prev === next ? prev : next))
    }
    const onToneEvent = (e: Event) => {
      const detail = (e as CustomEvent<'dark' | 'light'>).detail
      if (detail === 'dark' || detail === 'light') {
        setDesktopTone((prev) => (prev === detail ? prev : detail))
      } else {
        syncTone()
      }
    }
    syncTone()
    window.addEventListener('desktop-backdrop-tone', onToneEvent)
    return () => window.removeEventListener('desktop-backdrop-tone', onToneEvent)
  }, [])

  // 同步桌面明暗标记（已移除 WebGL2 玻璃引擎，不再启动 220ms rAF 驱动整树重渲染）
  useEffect(() => {
    const target = desktopTone === 'dark' ? 1 : 0
    toneMixRef.current = target
    setToneMix(target)
    document.documentElement.dataset.desktopTone = desktopTone
  }, [desktopTone])

  const islandGlassTint = useMemo(() => 0.48 + (0.58 - 0.48) * toneMix, [toneMix])

  const islandGlassOptics = useMemo<GlassOptics>(() => {
    const rgb = Math.round(255 + (40 - 255) * toneMix)
    const tintColor = `rgb(${rgb} ${rgb} ${Math.min(255, rgb + Math.round(2 * toneMix))})`
    const borderAlpha = 0.09
    const outlineAlpha = 0.06 + (0.12 - 0.06) * toneMix
    return {
      bendMode: 'radial',
      bendDepth: 0.7,
      bendCurve: 12,
      refraction: 1,
      saturation: 1.5,
      frostMix: 1,
      frostEdge: 1,
      dispersion: 0,
      magnify: 0,
      light: 0,
      cursorLight: false,
      shadow: 0,
      tintColor,
      borderColor: '#ffffff',
      borderAlpha,
      borderWidth: 0.95,
      outlineColor: '#000000',
      outlineAlpha,
      outlineWidth: 0.1,
      dark: {
        tintColor,
        tint: islandGlassTint,
        borderColor: '#ffffff',
        borderAlpha,
        outlineColor: '#000000',
        outlineAlpha
      }
    }
  }, [toneMix, islandGlassTint])

  const capsule = useCapsuleTelemetry({
    expanded,
    urgentFeedback,
    setUrgentFeedback,
    tucked,
    blockingApproval,
    questionCapsulePrompt,
    pendingPromptCount,
    activePulseBanner: pulse.activePulseBanner,
    silentPulseBadge: pulse.silentPulseBadge,
    quickOcrClip,
    quickMailCode,
    receivingFiles,
    runTask,
    runLog,
    runElapsed,
    motionReduced,
    geometryMoving,
    isOrcaSatelliteActive: islandAppearance.livingMotion !== false,
    hasLivingReceipt: Boolean(livingReceipt)
  })

  useOrcaAccounts({
    expanded,
    tucked,
    barWindowVisible,
    telemetryPrefs: capsule.telemetryPrefs,
    showPeripherals: capsule.showPeripherals,
    page
  })

  /** 胶囊瞬态回执同步：收起态驱动胶囊平滑形变与 HRGN 扩展，展开态直接在顶壳呈现药丸回执。 */
  const hasExpandedReceipt = expanded && Boolean(activeReceipt)
  const receiptFeedbackOwnedRef = useRef(false)

  useEffect(() => {
    if (!activeReceipt) {
      if (receiptFeedbackOwnedRef.current && !expanded) {
        receiptFeedbackOwnedRef.current = false
        capsule.clearFeedback()
        setUrgentFeedback(false)
      } else {
        receiptFeedbackOwnedRef.current = false
      }
      return
    }
    if (!expanded) {
      if (tucked && activeReceipt.kind !== 'error') return
      receiptFeedbackOwnedRef.current = true
      const feedbackKind =
        activeReceipt.kind === 'error'
          ? 'app-error'
          : activeReceipt.kind === 'success'
            ? 'copied'
            : 'app-launched'
      capsule.showFeedback(
        feedbackKind,
        activeReceipt.text,
        activeReceipt.text,
        activeReceipt.kind === 'error'
      )
    }
  }, [activeReceipt, expanded, tucked, capsule.clearFeedback, capsule.showFeedback])

  /* ==================== 2. 布局、预算与光标避让 Hooks ==================== */
  const [contextMenuOpen, setContextMenuOpen] = useState(false)
  const [appContextMenuOpen, setAppContextMenuOpen] = useState(false)

  const livingState = useMemo(
    () =>
      resolveLivingState({
        enabled: islandAppearance.livingMotion !== false,
        expanded,
        tucked,
        blockingApproval: Boolean(blockingApproval),
        hasQuestionPrompt: Boolean(questionCapsulePrompt),
        dropZoneMorphActive,
        liquidChargeActive: false,
        showQuickOcr: capsule.showQuickOcr,
        showQuickCode: capsule.showQuickCode,
        orcaQuickCardOpen,
        hasActivePulseBanner: Boolean(pulse.activePulseBanner),
        hasLegacyFeedback: Boolean(capsule.feedbackText),
        hasWorkingTask: capsule.hasWorkingTask,
        livingReceipt,
        orcaStatus: capsule.orcaStatus,
        pendingPromptCount,
        downBps: capsule.telemetrySample?.downBps ?? 0,
        activeSiteExit
      }),
    [
      islandAppearance.livingMotion,
      expanded,
      tucked,
      blockingApproval,
      questionCapsulePrompt,
      dropZoneMorphActive,
      capsule.showQuickOcr,
      capsule.showQuickCode,
      orcaQuickCardOpen,
      pulse.activePulseBanner,
      capsule.feedbackText,
      capsule.hasWorkingTask,
      livingReceipt,
      capsule.orcaStatus,
      pendingPromptCount,
      capsule.telemetrySample,
      activeSiteExit
    ]
  )

  const layout = useIslandLayout({
    variant: VARIANT,
    expanded,
    tucked,
    motionReduced,
    geometryMoving,
    closingFromExpanded,
    availableWidth,
    page,
    paneDir,
    contentHeight,
    chromeHeight,
    attentionHeight,
    modeNavRef,
    blockingApproval,
    pendingPromptCount,
    questionCapsulePrompt,
    viewingMail,
    viewingOrcaActivity,
    ocrPanelOpen,
    mailNotices,
    orcaActivities,
    runTask,
    packHighlightTone: capsule.packHighlightTone,
    showPackStrip: capsule.showPackStrip,
    chargeActive: false,
    orcaQuickCardOpen,
    livingReceipt,
    livingState,
    showQuickOcr: capsule.showQuickOcr,
    showQuickCode: capsule.showQuickCode,
    activePulseBanner: pulse.activePulseBanner,
    capsuleStatus: capsule.capsuleStatus,
    capsuleBadges: capsule.capsuleBadges,
    feedbackText: capsule.feedbackText,
    telemetryPrefs: capsule.telemetryPrefs,
    telemetryReadout: capsule.telemetryReadout,
    telemetryStyle: capsule.telemetryStyle,
    orbitActive: capsule.orbitActive,
    isContextMenuOpen: contextMenuOpen,
    isAppContextMenuOpen: appContextMenuOpen,
    getDodgeStageMinWidth: () => dodgeBridgeRef.current?.dodgeStageMinWidth ?? 0,
    getEffectiveDodgeOffsetPx: () => dodgeBridgeRef.current?.effectiveDodgeOffsetPx ?? 0,
    isDodgeVisualActive: () => dodgeBridgeRef.current?.dodgeVisualActive ?? false
  })

  const {
    islandShape,
    islandNavLayout,
    isNotch,
    isSplit,
    isDockedTop,
    notchAnchor,
    pageSwitching,
    setPageSwitching,
    motionMode,
    cornerRadius: baseCornerRadius,
    topEarMetrics: baseTopEarMetrics,
    topShellWidth: baseTopShellWidth,
    floatingShellRadius
  } = layout

  useEffect(() => {
    if (!expanded) {
      setHoveredNavSection(null)
    }
  }, [expanded, islandNavLayout])

  const showInlineWechatAttention =
    !expanded &&
    !tucked &&
    wechatEnabled &&
    wechatAttention &&
    !dropZoneMorphActive &&
    !capsule.hasWorkingTask &&
    !blockingApproval &&
    !questionCapsulePrompt &&
    !pulse.activePulseBanner &&
    !capsule.feedbackText &&
    !capsule.showQuickOcr &&
    !capsule.showQuickCode

  const showInlineMailAttention =
    !expanded &&
    !tucked &&
    ordinaryNewMail.length > 0 &&
    !dropZoneMorphActive &&
    !capsule.hasWorkingTask &&
    !blockingApproval &&
    !questionCapsulePrompt &&
    !pulse.activePulseBanner &&
    !capsule.feedbackText &&
    !capsule.showQuickOcr &&
    !capsule.showQuickCode

  const edgeProgress = useCapsuleEdgeProgress({
    expanded,
    revealed,
    barWindowVisible,
    variant: VARIANT,
    motionReduced,
    liquidChargeActive: false,
    capsuleReceipt: activeReceipt,
    capsuleStatus: capsule.capsuleStatus,
    activePulseBanner: pulse.activePulseBanner
  })

  const visibleWidthRef = useRef(layout.visibleWidth)
  visibleWidthRef.current = layout.visibleWidth

  const livingMotion = useIslandLivingMotion({
    panelRef,
    expanded,
    tucked,
    barWindowVisible,
    motionReduced,
    showQuickOcr: capsule.showQuickOcr,
    quickOcrClip,
    orcaQuickCardOpen,
    setOrcaQuickCardOpen,
    livingReceipt,
    setLivingReceipt,
    activeSiteExit,
    setActiveSiteExit,
    livingState,
    orcaStatus: capsule.orcaStatus,
    getCurrentCapsuleWidth: () => visibleWidthRef.current,
    onRequestQueueGeometry: () => {
      geometryBridgeRef.current?.queueGeometry()
    },
    onOpenRoutingPanel: () => {
      void selectIslandPage('routing', false)
      interactionBridgeRef.current?.expand(true, true)
    },
    onFocusOrca: () => interactionBridgeRef.current?.focusOrcaFromBadge(),
    onOpenQuestionCard: () => interactionBridgeRef.current?.openQuestionCard()
  })

  // 拖拽靠近自动张口投放舱尺寸覆盖
  const dropZoneWidth = useMemo(() => {
    const base = Math.round(300 * layout.scale)
    return Math.min(availableWidth - 24, Math.max(248, Math.ceil(base / 2) * 2))
  }, [layout.scale, availableWidth])
  const dropZoneHeight = Math.max(68, Math.round(76 * layout.scale))
  const dropZoneInset = Math.max(8, Math.min(10, Math.round(9 * layout.scale)))
  const dropZoneCornerRadius = Math.min(20, dropZoneHeight / 2, dropZoneWidth / 2)

  const effectiveVisibleWidth = dropZoneMorphActive ? dropZoneWidth : layout.visibleWidth
  const effectiveVisibleHeight = dropZoneMorphActive ? dropZoneHeight : layout.visibleHeight
  const effectiveTopShellHeight = isSplit
    ? dropZoneMorphActive
      ? dropZoneHeight
      : layout.topShellHeight
    : effectiveVisibleHeight
  const cornerRadius = dropZoneMorphActive ? dropZoneCornerRadius : baseCornerRadius
  const topEarMetrics = useMemo(() => {
    if (!dropZoneMorphActive) return baseTopEarMetrics
    if (layout.isFloating) {
      return { earLeft: 0, earRight: 0, earHeight: 0, bottomCorner: cornerRadius }
    }
    const expandRatio = Math.max(0, Math.min(1, (effectiveTopShellHeight - 34) / 86))
    return computeNotchEarMetrics(
      effectiveTopShellHeight,
      VARIANT,
      notchAnchor,
      expandRatio,
      false
    )
  }, [
    dropZoneMorphActive,
    baseTopEarMetrics,
    layout.isFloating,
    cornerRadius,
    effectiveTopShellHeight,
    notchAnchor
  ])

  const topShellWidth = useMemo(() => {
    if (!dropZoneMorphActive) return baseTopShellWidth
    return computeTopShellWidth({
      shape: islandShape,
      anchor: notchAnchor,
      expanded: false,
      visibleWidth: effectiveVisibleWidth,
      earLeft: topEarMetrics.earLeft,
      earRight: topEarMetrics.earRight,
      availableWidth
    })
  }, [
    dropZoneMorphActive,
    baseTopShellWidth,
    islandShape,
    notchAnchor,
    effectiveVisibleWidth,
    topEarMetrics,
    availableWidth
  ])

  const dropZoneOuterRadius = layout.isFloating ? dropZoneCornerRadius : topEarMetrics.bottomCorner
  const dropZoneFrameRadius = Math.max(
    9,
    Math.min(14, Math.round(dropZoneOuterRadius - dropZoneInset))
  )
  const dropZoneParticleRect = useMemo(() => {
    if (!dropZoneMorphActive) return undefined
    const canvasH = isSplit ? effectiveTopShellHeight : effectiveVisibleHeight
    const left = (layout.isFloating ? 0 : topEarMetrics.earLeft) + dropZoneInset
    const right = topShellWidth - (layout.isFloating ? 0 : topEarMetrics.earRight) - dropZoneInset
    return {
      left,
      top: dropZoneInset,
      width: Math.max(20, right - left),
      height: Math.max(16, canvasH - dropZoneInset * 2)
    }
  }, [
    dropZoneMorphActive,
    isSplit,
    effectiveTopShellHeight,
    effectiveVisibleHeight,
    layout.isFloating,
    topEarMetrics.earLeft,
    topEarMetrics.earRight,
    topShellWidth,
    dropZoneInset
  ])

  const effectiveTopOrbitPath = dropZoneMorphActive ? '' : layout.topOrbitPath
  const effectiveTopEdgeContourPath = dropZoneMorphActive ? '' : layout.topEdgeContourPath
  const effectiveBounds = useMemo(() => {
    if (!dropZoneMorphActive) return layout.bounds
    const outerW = layout.isFloating ? effectiveVisibleWidth : topShellWidth
    return {
      width: Math.max(140, Math.ceil((outerW + 4) / 2) * 2),
      height: Math.max(14, Math.ceil(effectiveVisibleHeight) + 4)
    }
  }, [
    dropZoneMorphActive,
    layout.bounds,
    layout.isFloating,
    effectiveVisibleWidth,
    topShellWidth,
    effectiveVisibleHeight
  ])

  const effectiveRootStyle = useMemo<CSSProperties>(() => {
    if (!dropZoneMorphActive) return layout.rootStyle as CSSProperties
    return {
      ...layout.rootStyle,
      width: `${effectiveBounds.width}px`,
      height: `${effectiveBounds.height}px`,
      '--ear-left': `${topEarMetrics.earLeft}px`,
      '--ear-right': `${topEarMetrics.earRight}px`,
      '--capsule-height': `${effectiveVisibleHeight}px`,
      '--split-outer-width': `${topShellWidth}px`
    } as CSSProperties
  }, [
    dropZoneMorphActive,
    layout.rootStyle,
    effectiveBounds,
    topEarMetrics,
    effectiveVisibleHeight,
    topShellWidth
  ])

  const dodge = useCursorDodge({
    elementRef,
    expanded,
    hostExpanded,
    tucked,
    suppressed,
    isDockedTop,
    isSplit,
    notchAnchor,
    availableWidth,
    topShellWidth: baseTopShellWidth,
    splitTopHeight: layout.splitTopHeight,
    visibleHeight: layout.visibleHeight,
    getViewportSize: () => layout.viewportSize,
    motionReduced,
    hovering,
    setHovering,
    hoveringQuickAction,
    windowDragging,
    receivingFiles,
    barWindowVisible,
    isAppDragging: () => dragBridgeRef.current?.appDrag.active ?? false,
    isContextMenuOpen: () => ctxBridgeRef.current?.contextMenu.open ?? false,
    blockingApproval,
    viewingOrcaActivity,
    activePulseBanner: pulse.activePulseBanner,
    questionCapsulePrompt,
    showQuickOcr: capsule.showQuickOcr,
    showQuickCode: capsule.showQuickCode,
    showPackStrip: capsule.showPackStrip,
    chargeActive: false,
    hasHoverTimer: () => interactionBridgeRef.current?.hasHoverTimer() ?? false,
    cancelHover: () => interactionBridgeRef.current?.cancelHover(),
    scheduleHoverOpen: () => interactionBridgeRef.current?.scheduleHoverOpen(),
    clearRestingLayerProps,
    queueGeometry: () => geometryBridgeRef.current?.queueGeometry()
  })
  dodgeBridgeRef.current = dodge

  const viewportInitRef = useRef(false)
  useEffect(() => {
    if (!viewportInitRef.current) {
      viewportInitRef.current = true
      layout.initViewportSize()
    }
  }, [layout.initViewportSize])

  /* ==================== 3. 右键菜单、应用拖拽、交互手势与 HRGN 几何 Hooks ==================== */
  const ctx = useIslandContextMenu({
    elementRef,
    panelRef,
    topShellRef: topShellElRef,
    cardShellRef: cardShellElRef,
    chromeRef,
    chromeHeight,
    expanded,
    tucked,
    setHovering,
    keepCapsuleVisible,
    isNotch,
    isSplit,
    islandShape,
    topEarMetrics,
    visibleHeight: effectiveVisibleHeight,
    topShellHeight: effectiveTopShellHeight,
    splitCardHeight: layout.splitCardHeight,
    topShellWidth,
    page,
    appSearch,
    blockingApproval,
    viewingMail,
    viewingOrcaActivity,
    ocrPanelOpen,
    setPeripheralDevices: capsule.setPeripheralDevices,
    setOrcaStatus: capsule.setOrcaStatus,
    isAppDragActive: () => dragBridgeRef.current?.appDrag.active ?? false,
    isAppDragTracking: () => dragBridgeRef.current?.appDrag.tracking ?? false,
    cancelAppDrag: (clearLayers) => dragBridgeRef.current?.cancelAppDrag(clearLayers),
    isLeftAfterExpand: () => interactionBridgeRef.current?.leftAfterExpand ?? false,
    cancelHover: () => interactionBridgeRef.current?.cancelHover(),
    clearLeaveTimer: () => interactionBridgeRef.current?.clearLeaveTimer(),
    editing: () => interactionBridgeRef.current?.editing() ?? false,
    leave: () => interactionBridgeRef.current?.leave(),
    showFeedback: capsule.showFeedback
  })
  ctxBridgeRef.current = ctx

  useEffect(() => {
    setContextMenuOpen(ctx.contextMenu.open)
    setAppContextMenuOpen(ctx.contextMenu.open && ctx.contextMenu.mode === 'app')
  }, [ctx.contextMenu.open, ctx.contextMenu.mode])

  const drag = useAppDragReorder({
    appGridRef: appGridElRef,
    cardShellRef: cardShellElRef,
    expanded,
    page,
    viewingMail,
    viewingOrcaActivity,
    ocrPanelOpen,
    blockingApproval,
    appSearch,
    filteredApps,
    isNotch,
    topEarMetrics,
    motionReduced,
    clearRestingLayerPropsSpec: CLEAR_RESTING_LAYER_PROPS,
    closeContextMenu: ctx.closeContextMenu,
    launch: (id) => interactionBridgeRef.current?.launch(id) ?? Promise.resolve()
  })
  dragBridgeRef.current = drag

  const interaction = useIslandInteraction({
    viewportRef,
    elementRef,
    panelRef,
    cardShellElRef,
    dismissHandleRef,
    contextMenuElRef: ctx.contextMenuRef,
    appSearchElRef,
    sections: layout.sections,
    windowDrag,
    windowDragging,
    setWindowDragging,
    setAvailableWidth,
    expanded,
    hostExpanded,
    tucked,
    suppressed,
    isSplit,
    hoverClosing,
    setHoverClosing,
    clearDirectJumpHold,
    armDirectJumpHold,
    pinned,
    setPinned,
    hovering,
    setHovering,
    hoveringQuickAction,
    setHoveringQuickAction,
    composing,
    setComposing,
    pressed,
    setPressed,
    setDropZoneProximityActive,
    setDropZoneOleActive,
    dropZoneMorphActive,
    receivingFiles,
    setReceivingFiles,
    geometryMoving,
    closingFromExpanded,
    setPageSwitching,
    pageSwitchDuration: layout.pageSwitchDuration,
    setPaneDir,
    page,
    motionReduced,
    collapseMs: layout.collapseMs,
    motionPreset: layout.motionPreset,
    keepTaskOpen,
    blockingApproval,
    pendingPrompts,
    pendingPromptCount,
    questionCapsulePrompt,
    questionCardOpen,
    setQuestionCardOpen,
    answerApproval,
    orcaActivities,
    setOrcaActivities,
    selectedOrcaActivityId,
    setSelectedOrcaActivityId,
    orcaActivityOpen,
    setOrcaActivityOpen,
    viewingOrcaActivity,
    isOrcaQuickCardOpen: () => orcaQuickCardOpen,
    closeOrcaQuickCard: () => livingMotion.closeOrcaQuickCard(),
    hasLivingReceipt: () => Boolean(livingReceipt),
    onLivingWheelVolume: (deltaY) => livingMotion.adjustMasterVolumeByStep(deltaY),
    mailSelected,
    setMailSelected,
    viewingMail,
    seenMail,
    setSeenMail,
    newMail,
    ordinaryNewMail,
    quickMailCode,
    onQuickMailCodeCopied: (code) => {
      if (islandAppearance.livingMotion !== false) {
        livingMotion.triggerMailCodeCopiedReceipt(code)
      } else {
        capsule.showFeedback('copied', `验证码 ${code} 已复制`, undefined, false, 1650)
      }
    },
    onClearPreviewMailCode: () => setPreviewQuickMailCode(null),
    copyingQuickCode,
    setCopyingQuickCode,
    quickOcrClip,
    setQuickOcrClip,
    showQuickOcr: capsule.showQuickOcr,
    ocrPanelOpen,
    hasOcrCache,
    notificationPulse: pulse.notificationPulse,
    activePulseBanner: pulse.activePulseBanner,
    pausePulseCountdown: pulse.pausePulseCountdown,
    clearPulse: pulse.clearPulse,
    urgentFeedback,
    setUrgentFeedback,
    showFeedback: capsule.showFeedback,
    clearFeedback: capsule.clearFeedback,
    appSearch,
    setAppSearch,
    filteredApps,
    hideAppNameTip: () => appLauncherRef.current?.hideAppNameTip(),
    isContextMenuOpen: () => ctx.contextMenu.open,
    closeContextMenu: ctx.closeContextMenu,
    onWindowBlur: () => toolbarRef.current?.closeMoreMenu(false),
    isAppDragActive: () => drag.appDrag.active,
    cancelAppDrag: drag.cancelAppDrag,
    dodge,
    getGeometry: () => geometryBridgeRef.current as GeometryInteractionBridge,
    isDisposed: () => disposedRef.current
  })
  interactionBridgeRef.current = interaction

  const geometry = useIslandGeometry({
    viewportRef,
    elementRef,
    panelRef,
    topShellElRef,
    cardShellElRef,
    attentionElRef,
    capsuleTextElRef,
    capsuleStatusLabelElRef,
    quickCodeTextElRef,
    chromeRef,
    contentRef,
    ordinaryPaneElRef,
    modeNavRef,
    appGridElRef,
    variant: VARIANT,
    islandShape,
    islandNavLayout,
    isFloating: layout.isFloating,
    isNotch,
    isSplit,
    isDockedTop,
    notchAnchor,
    expanded,
    tucked,
    dropZoneMorphActive,
    suppressed,
    motionReduced,
    reducedMotion,
    motionMode,
    motionPreset: layout.motionPreset,
    expandMs: layout.expandMs,
    collapseMs: layout.collapseMs,
    shellTransition: layout.shellTransition,
    pillTransition: layout.pillTransition,
    paneTransition: layout.paneTransition,
    contentRevealTransition: layout.contentRevealTransition,
    contentHiddenPose: layout.contentHiddenPose,
    paneInitial: layout.paneInitial,
    capsuleTextTransition: layout.capsuleTextTransition,
    geometryMoving,
    setGeometryMoving,
    closingFromExpanded,
    setClosingFromExpanded,
    pageSwitching,
    pageSwitchDuration: layout.pageSwitchDuration,
    topShellWidth,
    topShellHeight: effectiveTopShellHeight,
    splitCardWidth: layout.splitCardWidth,
    splitCardHeight: layout.splitCardHeight,
    visibleHeight: effectiveVisibleHeight,
    cornerRadius,
    topEarMetrics,
    expandedOuterWidth: layout.expandedOuterWidth,
    bounds: effectiveBounds,
    computeDesktopStageSize: layout.computeDesktopStageSize,
    viewportSize: layout.viewportSize,
    setViewportSize: layout.setViewportSize,
    contentHeight,
    setContentHeight,
    setChromeHeight,
    setAttentionHeight,
    page,
    blockingApproval,
    viewingMail,
    setMailSelected,
    viewingOrcaActivity,
    setOrcaActivityOpen,
    ocrPanelOpen,
    compactModeNavLabels: layout.compactModeNavLabels,
    isNoticeStatus: capsule.isNoticeStatus,
    activePulseBanner: pulse.activePulseBanner,
    showQuickCode: capsule.showQuickCode,
    quickMailCode,
    capsuleStatus: capsule.capsuleStatus,
    filteredApps,
    hovering,
    dodgeStageMinWidth: dodge.dodgeStageMinWidth,
    effectiveDodgeOffsetPx: dodge.effectiveDodgeOffsetPx,
    dodgeVisualActive: dodge.dodgeVisualActive,
    dodgeSlidingOut: dodge.dodgeSlidingOut,
    capsuleBaseRect: dodge.capsuleBaseRect,
    getLastDodgeOffsetPx: dodge.getLastDodgeOffsetPx,
    isHoverExpanding: () => interaction.hoverExpanding,
    setHoverExpanding: (value) => {
      interaction.hoverExpanding = value
    },
    isDirectJumpActive: () => interaction.directJumpActive,
    setDirectJumpActive: (value) => {
      interaction.directJumpActive = value
    },
    expand: interaction.expand,
    resetDismissStateAfterMotion: interaction.resetDismissStateAfterMotion,
    clearDismissVisual: interaction.clearDismissVisual,
    isContextMenuOpen: () => ctx.contextMenu.open
  })
  geometryBridgeRef.current = geometry
  const { splitCardVisible } = geometry

  const storeReady = useHubStore((s) => s.ready)
  const startupCoalesceCheckedRef = useRef(false)
  const coalesceCancelRef = useRef<(() => void) | null>(null)
  const coalesceStartTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [coalesceActive, setCoalesceActive] = useState(false)
  const coalesceDepsRef = useRef({
    expanded,
    tucked,
    motionReduced,
    isDockedTop,
    isSplit,
    topShellWidth,
    effectiveVisibleHeight,
    cornerRadius,
    topEarBottomCorner: topEarMetrics.bottomCorner,
    activeTheme,
    collapseNow: interaction.collapseNow
  })
  coalesceDepsRef.current = {
    expanded,
    tucked,
    motionReduced,
    isDockedTop,
    isSplit,
    topShellWidth,
    effectiveVisibleHeight,
    cornerRadius,
    topEarBottomCorner: topEarMetrics.bottomCorner,
    activeTheme,
    collapseNow: interaction.collapseNow
  }

  /** 启动单画布同 WebView 零漂移纳米战甲汇聚动画（一次性扩 HRGN，帧内零 IPC / 零 React 重渲染）。 */
  const startNanoCoalesce = useCallback(
    (opts?: { revealOnReady?: boolean; manualClock?: boolean }) => {
      const revealOnReady = Boolean(opts?.revealOnReady)
      const manualClock = Boolean(opts?.manualClock)

      clearTimeout(coalesceStartTimerRef.current)
      coalesceStartTimerRef.current = undefined
      if (coalesceCancelRef.current) {
        coalesceCancelRef.current()
        coalesceCancelRef.current = null
      }

      const d = coalesceDepsRef.current
      if (d.motionReduced) {
        if (revealOnReady) {
          void invokeHost('reveal_bar_for_coalesce').catch(() => {})
        }
        return
      }

      if (d.expanded) {
        d.collapseNow(true)
        coalesceStartTimerRef.current = setTimeout(() => {
          coalesceStartTimerRef.current = undefined
          if (!disposedRef.current) {
            startNanoCoalesce({ revealOnReady, manualClock })
          }
        }, 240)
        return
      }

      const viewportEl = viewportRef.current
      const hitEl = elementRef.current
      const canvas = coalesceCanvasRef.current
      const geom = geometryBridgeRef.current
      if (!viewportEl || !hitEl || !canvas || !geom || disposedRef.current) {
        if (revealOnReady) {
          void invokeHost('reveal_bar_for_coalesce').catch(() => {})
        }
        return
      }

      // 1. 动画起点同步彻底隐藏真实灵动岛（杜绝任何边框、底色或文字残影）
      hitEl.style.transition = 'none'
      hitEl.style.visibility = 'hidden'
      hitEl.style.opacity = '0'
      hitEl.style.pointerEvents = 'none'
      hitEl.style.clipPath = ''
      hitEl.dataset.coalescing = '1'

      // 2. 一次性测量真实收起态胶囊几何（visibility: hidden 下仍保留精确布局）
      const vpRect = viewportEl.getBoundingClientRect()
      const hitRect = hitEl.getBoundingClientRect()
      const surfaceEl = d.isSplit ? topShellElRef.current : panelRef.current
      const surfRect = surfaceEl?.getBoundingClientRect()

      const targetW =
        surfRect && surfRect.width > 16 ? surfRect.width : Math.max(80, d.topShellWidth)
      const targetH =
        surfRect && surfRect.height > 12
          ? surfRect.height
          : Math.max(24, d.effectiveVisibleHeight)
      const targetY =
        surfRect && surfRect.height > 12 ? Math.max(0, surfRect.top - vpRect.top) : d.isDockedTop ? 0 : 2
      const surfLocalLeft =
        surfRect && hitRect.width > 0 ? surfRect.left - hitRect.left : 0
      const surfLocalTop =
        surfRect && hitRect.height > 0 ? surfRect.top - hitRect.top : 0
      const surfLocalRight =
        surfRect && hitRect.width > 0 ? hitRect.right - hitRect.left : targetW
      const surfLocalBottom =
        surfRect && hitRect.height > 0 ? surfRect.bottom - hitRect.top : targetH
      const hitW = hitRect.width > 0 ? hitRect.width : targetW
      const hitH = hitRect.height > 0 ? hitRect.height : targetH
      const targetRad = d.isDockedTop
        ? Math.min(d.topEarBottomCorner, targetH * 0.5)
        : Math.min(d.cornerRadius, targetH * 0.5)

      // 3. 计算一次性上升走廊包络（取偶数像素避免亚像素抖动）
      const availH = typeof window !== 'undefined' ? window.screen?.availHeight || 900 : 900
      const corridorH = Math.min(500, Math.max(380, Math.round((availH * 0.42) / 2) * 2))
      const stageW = Math.ceil(Math.max(vpRect.width, targetW + 160, 480) / 2) * 2
      const targetCenterInStage =
        surfRect && surfRect.width > 16
          ? surfRect.left - vpRect.left + surfRect.width * 0.5
          : stageW * 0.5
      // 若 viewport 宽度被扩大，按 anchor 计算真实目标 X 偏移
      const anchor = useHubStore.getState().ui.islandAnchor
      const targetX =
        anchor === 'left'
          ? Math.max(0, surfRect ? surfRect.left - vpRect.left : 0)
          : anchor === 'right'
            ? Math.max(0, stageW - targetW - (surfRect ? Math.max(0, vpRect.right - surfRect.right) : 0))
            : Math.max(0, Math.round((stageW - targetW) * 0.5))
      const centerX =
        anchor === 'center' ? targetX + targetW * 0.5 : targetCenterInStage
      const corridorW = Math.min(stageW, Math.max(Math.ceil((targetW + 170) / 2) * 2, 380))
      const corridorX = Math.max(0, Math.min(stageW - corridorW, Math.round(centerX - corridorW * 0.5)))

      let cleaned = false
      let handle: NanoArmorCoalesceHandle | null = null
      let lastClipKey = ''
      let lastPhase: 'init' | 'ascent' | 'assemble' | 'seal' | 'done' = 'init'

      const restoreDomAndEnvelope = () => {
        if (cleaned) return
        cleaned = true
        setCoalesceActive(false)
        if (coalesceCancelRef.current === cancelRun) {
          coalesceCancelRef.current = null
        }
        handle?.cancel()
        handle = null
        canvas.width = 1
        canvas.height = 1
        canvas.style.display = 'none'
        canvas.style.width = '0px'
        canvas.style.height = '0px'
        hitEl.style.visibility = ''
        hitEl.style.opacity = ''
        hitEl.style.clipPath = ''
        hitEl.style.pointerEvents = ''
        hitEl.style.transition = ''
        hitEl.style.willChange = ''
        delete hitEl.dataset.coalescing
        const win = window as unknown as Record<string, unknown>
        if (win.__dhCoalesceHandle) {
          delete win.__dhCoalesceHandle
        }
        void invokeHost('set_bar_coalesce_passthrough', { active: false }).catch(() => {})
        geom.endCoalesceEnvelope()
      }

      const cancelRun = () => {
        restoreDomAndEnvelope()
      }
      coalesceCancelRef.current = cancelRun
      setCoalesceActive(true)

      // 4. 一次性写入舞台尺寸、提交单次 HRGN 扩窗 IPC 与穿透标记
      viewportEl.style.width = `${stageW}px`
      viewportEl.style.height = `${corridorH}px`

      void (async () => {
        await geom
          .beginCoalesceEnvelope(stageW, corridorH, {
            x: corridorX,
            y: 0,
            width: corridorW,
            height: corridorH,
            radius: 0
          })
          .catch(() => {})
        if (cleaned || disposedRef.current) return

        await invokeHost('set_bar_coalesce_passthrough', { active: true }).catch(() => {})
        if (cleaned || disposedRef.current) return

        if (revealOnReady) {
          // 隐藏窗口下 WebView2 会挂起 rAF，先显窗再启动动画循环
          await invokeHost('reveal_bar_for_coalesce').catch(() => {})
          if (cleaned || disposedRef.current) return
        }

        canvas.style.display = 'block'
        canvas.style.width = `${stageW}px`
        canvas.style.height = `${corridorH}px`

        const curDeps = coalesceDepsRef.current
        handle = runNanoArmorCoalesce({
          canvas,
          stageWidth: stageW,
          stageHeight: corridorH,
          targetX,
          targetY,
          targetW,
          targetH,
          cornerRadius: targetRad,
          isDockedTop: curDeps.isDockedTop,
          theme: curDeps.activeTheme,
          reducedMotion: curDeps.motionReduced,
          manualClock,
          onSolidifyFrame: (st) => {
            if (cleaned) return
            if (st.phase === 'ascent') {
              if (lastPhase !== 'ascent') {
                lastPhase = 'ascent'
                hitEl.style.visibility = 'hidden'
                hitEl.style.opacity = '0'
                hitEl.style.clipPath = ''
              }
              return
            }
            if (st.phase === 'assemble') {
              if (lastPhase !== 'assemble') {
                lastPhase = 'assemble'
                hitEl.style.visibility = 'visible'
                hitEl.style.opacity = '1'
                hitEl.style.willChange = 'clip-path'
              }
              const hFrac = st.solidHorizontalFrac
              const vFrac = st.solidVerticalFrac
              if (hFrac <= 0.005 || vFrac <= 0.005) {
                hitEl.style.visibility = 'hidden'
                lastClipKey = 'hidden'
                return
              }
              hitEl.style.visibility = 'visible'
              const halfRevealW = targetW * 0.5 * hFrac
              const centerLocalX = (surfLocalLeft + surfLocalRight) * 0.5
              const clipLeft = Math.max(0, centerLocalX - halfRevealW)
              const clipRight = Math.max(0, hitW - (centerLocalX + halfRevealW))
              const clipTop = Math.max(0, surfLocalTop)
              const clipBottom = Math.max(
                0,
                hitH - (surfLocalTop + (surfLocalBottom - surfLocalTop) * vFrac)
              )
              const qL = Math.round(clipLeft * 4) / 4
              const qR = Math.round(clipRight * 4) / 4
              const qT = Math.round(clipTop * 4) / 4
              const qB = Math.round(clipBottom * 4) / 4
              const clipKey = `${qT},${qR},${qB},${qL}`
              if (clipKey !== lastClipKey) {
                lastClipKey = clipKey
                const roundCss = curDeps.isDockedTop
                  ? `0px 0px ${targetRad}px ${targetRad}px`
                  : `${targetRad}px`
                hitEl.style.clipPath = `inset(${qT}px ${qR}px ${qB}px ${qL}px round ${roundCss})`
              }
              return
            }
            // seal / done：立即释放完整实体与原生外阴影
            if (lastPhase !== st.phase) {
              lastPhase = st.phase
              hitEl.style.visibility = 'visible'
              hitEl.style.opacity = '1'
              hitEl.style.clipPath = ''
              hitEl.style.willChange = ''
            }
          },
          onComplete: (metrics?: NanoCoalescePerfMetrics) => {
            if (metrics) {
              ;(window as unknown as Record<string, unknown>).__dhLastCoalesceMetrics = metrics
            }
            if (!manualClock) {
              restoreDomAndEnvelope()
            }
          }
        })

        if (manualClock && handle) {
          ;(window as unknown as Record<string, unknown>).__dhCoalesceHandle = {
            renderAt: handle.renderAt,
            durationSec: handle.durationSec,
            finish: restoreDomAndEnvelope,
            stageWidth: stageW,
            stageHeight: corridorH,
            targetX,
            targetY,
            targetW,
            targetH,
            corridorX,
            corridorW,
            corridorH
          }
        }
      })()
    },
    []
  )

  // 订阅设置页预览事件与后台验证自定义事件
  useEffect(() => {
    let cancelled = false
    let stopCoalescePreview: (() => void) | undefined

    void listenHost('island-coalesce-preview', () => {
      if (cancelled || disposedRef.current) return
      startNanoCoalesce({ revealOnReady: false })
    })
      .then((off) => {
        if (cancelled || disposedRef.current) off()
        else stopCoalescePreview = off
      })
      .catch(() => {})

    const onDomCoalescePreview = (ev: Event) => {
      if (cancelled || disposedRef.current) return
      const customEv = ev as CustomEvent<{ manualClock?: boolean }>
      startNanoCoalesce({
        revealOnReady: false,
        manualClock: Boolean(customEv.detail?.manualClock)
      })
    }
    window.addEventListener('dh-island-coalesce-preview', onDomCoalescePreview)

    return () => {
      cancelled = true
      stopCoalescePreview?.()
      window.removeEventListener('dh-island-coalesce-preview', onDomCoalescePreview)
      clearTimeout(coalesceStartTimerRef.current)
      coalesceStartTimerRef.current = undefined
      if (coalesceCancelRef.current) {
        coalesceCancelRef.current()
        coalesceCancelRef.current = null
      }
    }
  }, [startNanoCoalesce])

  // 冷启动接管：store 就绪后延时 60ms 查询宿主 pending 标记，避免隐藏窗口挂起 rAF
  useEffect(() => {
    if (!storeReady || startupCoalesceCheckedRef.current) return
    startupCoalesceCheckedRef.current = true
    const timer = setTimeout(() => {
      if (disposedRef.current) return
      void invokeHost<boolean>('take_pending_startup_coalesce')
        .then((pending) => {
          if (disposedRef.current) return
          const d = coalesceDepsRef.current
          if (pending && !d.expanded && !d.tucked && !d.motionReduced) {
            startNanoCoalesce({ revealOnReady: true })
          } else if (pending) {
            void invokeHost('reveal_bar_for_coalesce').catch(() => {})
          }
        })
        .catch(() => {})
    }, 60)
    return () => clearTimeout(timer)
  }, [storeReady, startNanoCoalesce])

  // 异常打断保护：展开、收成细线或开启减少动效时立即中止并恢复正常态
  useEffect(() => {
    if ((expanded || tucked || motionReduced) && coalesceCancelRef.current) {
      coalesceCancelRef.current()
      coalesceCancelRef.current = null
    }
  }, [expanded, tucked, motionReduced])

  const previewTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([])
  const previewSeqRef = useRef(0)

  const clearPreviewTimers = useCallback(() => {
    for (const timer of previewTimersRef.current) clearTimeout(timer)
    previewTimersRef.current = []
  }, [])

  const previewDepsRef = useRef({
    expanded,
    interaction,
    livingMotion,
    pulse,
    clearDirectJumpHold,
    clearPreviewTimers
  })
  previewDepsRef.current = {
    expanded,
    interaction,
    livingMotion,
    pulse,
    clearDirectJumpHold,
    clearPreviewTimers
  }

  useEffect(() => {
    let cancelled = false
    let stopIslandVisibility: (() => void) | undefined
    let stopPreviewState: (() => void) | undefined
    void listenHost<boolean>('island-visibility', (visible) => {
      if (!cancelled && !disposedRef.current) setBarWindowVisible(visible !== false)
    })
      .then((off) => {
        if (cancelled || disposedRef.current) off()
        else stopIslandVisibility = off
      })
      .catch(() => {})

    void listenHost<{ action: string }>('island-preview-state', (payload) => {
      if (cancelled || disposedRef.current || !payload?.action) return
      const action = payload.action
      previewDepsRef.current.clearPreviewTimers()
      setDropZoneProximityActive(false)
      setDropZoneOleActive(false)
      setReceivingFiles(false)

      const runPreview = () => {
        if (cancelled || disposedRef.current) return
        const { pulse: curPulse, livingMotion: curLiving } = previewDepsRef.current
        previewSeqRef.current += 1
        const seq = previewSeqRef.current

        if (action === 'reset') {
          setPreviewQuickMailCode(null)
          curPulse.clearPulse()
          curLiving.clearLivingReceipt()
          return
        }

        if (action === 'pulse-wechat') {
          curLiving.clearLivingReceipt()
          curPulse.pushNotificationPulse({
            id: `preview-wechat-${seq}`,
            source: 'wechat',
            summary: '微信 · 收到一条新消息',
            tooltip: '微信消息脉冲预览（悬停暂停倒计时）',
            tone: 'success',
            action: 'open-wechat'
          })
          return
        }

        if (action === 'pulse-mail') {
          curPulse.clearPulse()
          curLiving.clearLivingReceipt()
          setPreviewQuickMailCode({
            id: `preview-mail-code-${seq}`,
            provider: 'gmail',
            address: 'demo@example.com',
            sender: 'Gmail',
            subject: '验证码 482910',
            code: '482910'
          })
          const tMail = setTimeout(() => {
            if (!cancelled && !disposedRef.current) setPreviewQuickMailCode(null)
          }, 6000)
          previewTimersRef.current.push(tMail)
          return
        }

        if (action === 'pulse-orca') {
          curLiving.clearLivingReceipt()
          curPulse.pushNotificationPulse({
            id: `preview-orca-${seq}`,
            source: 'orca',
            projectName: 'DesktopHub',
            statusLabel: '已完成',
            oneLineSummary: '收起态视觉与动效重构已就绪',
            summary: 'DesktopHub · 已完成 · 收起态视觉与动效重构已就绪',
            tooltip: 'Orca 通知脉冲预览（悬停暂停倒计时）',
            tone: 'success',
            action: 'open-orca-activity'
          })
          return
        }

        if (action === 'receipt-volume') {
          curPulse.clearPulse()
          const levels = [68, 84, 42, 0]
          const nextVol = levels[seq % levels.length]!
          curLiving.triggerVolumeReceipt(nextVol, nextVol === 0, nextVol >= 68 ? 1 : -1)
          return
        }

        if (action === 'receipt-copy') {
          curPulse.clearPulse()
          const sample =
            seq % 2 === 1
              ? '#dfe2e8 · 钛银微晶吸色预览'
              : 'DesktopHub Lite 收起态预览文案已复制'
          curLiving.triggerCopyReceipt(sample)
          return
        }

        if (action === 'receipt-route') {
          curPulse.clearPulse()
          const targets = ['香港 02', '东京 01', '新加坡 03']
          curLiving.triggerRouteReceipt('api.openai.com', targets[seq % targets.length]!, 4)
          return
        }

        if (action === 'receipt-done') {
          curPulse.clearPulse()
          curLiving.triggerOrcaDoneReceipt('4 个高频收起态已统一')
          return
        }

        if (action === 'drop-zone') {
          curPulse.clearPulse()
          curLiving.clearLivingReceipt()
          setDropZoneProximityActive(true)
          const t1 = setTimeout(() => {
            if (cancelled || disposedRef.current) return
            setDropZoneOleActive(true)
            setReceivingFiles(true)
          }, 1350)
          const t2 = setTimeout(() => {
            if (cancelled || disposedRef.current) return
            setDropZoneProximityActive(false)
            setDropZoneOleActive(false)
            setReceivingFiles(false)
          }, 3900)
          previewTimersRef.current.push(t1, t2)
        }
      }

      if (previewDepsRef.current.expanded) {
        previewDepsRef.current.interaction.collapseNow(true)
        const t0 = setTimeout(runPreview, 240)
        previewTimersRef.current.push(t0)
      } else {
        runPreview()
      }
    })
      .then((off) => {
        if (cancelled || disposedRef.current) off()
        else stopPreviewState = off
      })
      .catch(() => {})

    const systemMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onMotionChange = () => setReducedMotion(systemMotion.matches)
    systemMotion.addEventListener('change', onMotionChange)

    return () => {
      cancelled = true
      previewDepsRef.current.clearDirectJumpHold()
      previewDepsRef.current.clearPreviewTimers()
      stopIslandVisibility?.()
      stopPreviewState?.()
      systemMotion.removeEventListener('change', onMotionChange)
    }
  }, [])

  const hitAreaClassName = [
    'island-hit-area',
    'desktop',
    expanded ? 'expanded' : '',
    pageSwitching ? 'page-switching' : '',
    geometryMoving ? 'moving' : '',
    hoverClosing ? 'pre-collapse' : '',
    dropZoneMorphActive ? 'drop-zone-morph-active' : '',
    layout.expandedWidth < 620 ? 'compact' : '',
    layout.expandedWidth < 440 ? 'narrow' : '',
    !revealed ? 'tucked' : '',
    motionReduced ? 'reduced' : '',
    tucked ? 'suppressed' : '',
    suppressed ? 'avoiding' : '',
    dodge.dodgeVisualActive || dodge.effectiveDodgeOffsetPx !== 0 ? 'dodge-sliding' : '',
    dodge.dodgePassthrough ? 'dodge-passthrough' : '',
    `variant-${VARIANT}`,
    `motion-${motionMode}`,
    `shape-${islandShape}`
  ]
    .filter(Boolean)
    .join(' ')

  const panelClassName = [
    'island',
    'solid-surface',
    expanded ? 'expanded' : '',
    pageSwitching ? 'page-switching' : '',
    !revealed ? 'tucked' : '',
    dropZoneMorphActive ? 'is-drop-zone-active' : '',
    !expanded && orcaQuickCardOpen ? 'has-orca-quick-card' : '',
    livingMotion.hasMainMotion ? 'has-living-motion' : '',
    isSplit && splitCardVisible ? 'has-split-card' : '',
    ctx.contextMenu.open ? 'has-ctx-menu' : '',
    !(effectsActive && quality === 'full') && !motionReduced ? 'no-physics' : '',
    `variant-${VARIANT}`,
    `motion-${motionMode}`,
    `shape-${islandShape}`,
    `nav-layout-${islandNavLayout}`
  ]
    .filter(Boolean)
    .join(' ')

  const expandedContentClassName = [
    'expanded-content',
    'choreo-tier-2',
    layout.needsOuterScroll ? 'can-scroll' : '',
    !blockingApproval &&
    !viewingOrcaActivity &&
    !ocrPanelOpen &&
    !viewingMail &&
    !(page === 'clipboard' && detailId)
      ? 'fixed-search'
      : '',
    !blockingApproval && !viewingOrcaActivity && !ocrPanelOpen && !viewingMail && page === 'audio'
      ? 'has-audio-pane'
      : '',
    !blockingApproval && !viewingOrcaActivity && !ocrPanelOpen && !viewingMail && page === 'routing'
      ? 'has-routing-pane'
      : '',
    !blockingApproval && !viewingOrcaActivity && !ocrPanelOpen && !viewingMail && page === 'notifications'
      ? 'has-notifications-pane'
      : ''
  ]
    .filter(Boolean)
    .join(' ')

  const showOrdinaryPane =
    !blockingApproval && !viewingOrcaActivity && !ocrPanelOpen && !viewingMail

  const mainGlassHostStyle = useMemo<CSSProperties>(() => {
    if (isNotch) {
      return {
        left: `${topEarMetrics.earLeft}px`,
        right: `${topEarMetrics.earRight}px`,
        top: '-3px',
        bottom: 0,
        borderRadius: `0px 0px ${topEarMetrics.bottomCorner}px ${topEarMetrics.bottomCorner}px`
      }
    }
    return {
      inset: 0,
      borderRadius: `${expanded ? 20 : cornerRadius}px`
    }
  }, [isNotch, topEarMetrics.earLeft, topEarMetrics.earRight, topEarMetrics.bottomCorner, expanded, cornerRadius])

  const splitTopGlassHostStyle = useMemo<CSSProperties>(
    () => ({
      left: `${topEarMetrics.earLeft}px`,
      right: `${topEarMetrics.earRight}px`,
      top: '-3px',
      bottom: 0,
      borderRadius: `0px 0px ${topEarMetrics.bottomCorner}px ${topEarMetrics.bottomCorner}px`
    }),
    [topEarMetrics.earLeft, topEarMetrics.earRight, topEarMetrics.bottomCorner]
  )

  const splitUnifiedGlassHostStyle = useMemo<CSSProperties>(
    () => ({
      top: 0,
      bottom: 0,
      left: '50%',
      width: 'var(--content-width)',
      transform: 'translateX(-50%)',
      borderRadius: 'var(--glass-radius-panel, 20px)'
    }),
    []
  )

  useEffect(() => {
    const targets = [glassHostRef.current, splitTopGlassHostRef.current].filter(
      (el): el is HTMLDivElement => Boolean(el)
    )
    for (const host of targets) {
      host.dispatchEvent(new Event('glass-measure'))
      if (geometryMoving || pageSwitching) {
        followGlass(host)
      }
    }
  }, [
    topShellWidth,
    effectiveVisibleHeight,
    expanded,
    tucked,
    islandShape,
    topEarMetrics.earLeft,
    topEarMetrics.earRight,
    topEarMetrics.bottomCorner,
    cornerRadius,
    layout.splitCardWidth,
    layout.splitCardHeight,
    splitCardVisible,
    geometryMoving,
    pageSwitching
  ])

  return (
    <div
      ref={viewportRef}
      className={`island-viewport anchor-${islandAnchor} shape-${islandShape} desktop-shell relative z-[2] flex-none bg-transparent`}
      style={layout.viewportStyle as CSSProperties}
    >
      <section
        ref={elementRef}
        className={hitAreaClassName}
        style={effectiveRootStyle}
        aria-label="顶部灵动岛"
        onMouseEnter={(e) => interaction.enter(e.nativeEvent)}
        onMouseLeave={interaction.onMouseLeave}
        onPointerMove={(e) => interaction.trackPointerSpeed(e.nativeEvent)}
        onTransitionEnd={dodge.onDodgeTransitionEnd}
        onFocus={(e) => {
          void e
        }}
        onBlur={(e) => interaction.focusout(e.nativeEvent)}
        onKeyDown={(e) => interaction.keydown(e.nativeEvent)}
        onWheel={(e) => interaction.scrollWheel(e.nativeEvent)}
        onContextMenu={ctx.onIslandContextMenu}
        onPointerDown={(e) => {
          if (e.button === 0) setPressed(true)
        }}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
      >
        {!revealed && (
          <button
            className="tuck-trigger absolute inset-0 z-[3] h-full w-full border-0 bg-transparent p-0"
            type="button"
            aria-label="展开灵动岛"
            onClick={() => interaction.expand(true, true)}
          >
            {pulse.hasHairlinePulseDot && (
              <span
                className={`tuck-pulse-dot ${
                  pulse.silentPulseBadge ? `tone-${pulse.silentPulseBadge.tone}` : 'tone-success'
                }`}
                aria-hidden="true"
              />
            )}
          </button>
        )}

        <div
          ref={panelRef}
          className={panelClassName}
          data-motion={motionMode}
          data-shape={islandShape}
          data-nav-layout={islandNavLayout}
        >
          {!isSplit && (
            <>
              <div
                ref={glassHostRef}
                data-glass-host=""
                className="island-glass-host"
                style={mainGlassHostStyle}
              >
                <GlassLayer
                  material="clear"
                  live={false}
                  swell={false}
                  pull={false}
                  blur={3}
                  tint={islandGlassTint}
                  except=".island-viewport"
                  disabled={tucked || !materialAllowed}
                  optics={islandGlassOptics}
                />
              </div>
              <LiquidSkin
                width={topShellWidth}
                height={effectiveVisibleHeight}
                shape={shape}
                variant={VARIANT}
                contourMode={isNotch ? 'notch' : 'floating'}
                anchor={notchAnchor}
                radius={isNotch ? topEarMetrics.bottomCorner : cornerRadius}
                moving={geometryMoving || pageSwitching}
                breathState={capsule.skinBreathState}
                reduced={motionReduced}
              />
              {materialReady && glassAvailable && (
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    pointerEvents: 'none',
                    ...(layout.notchGlassStyle as CSSProperties)
                  }}
                >
                  <GlassLight
                    lightSurface
                    signal={capsule.taskSignal}
                    quality={quality}
                    active={effectsActive}
                    paused={pageSwitching}
                    cornerRadius={
                      isNotch ? topEarMetrics.bottomCorner : layout.glassLightRadius[VARIANT]
                    }
                    palette="cool"
                    onUnavailable={() => setGlassAvailable(false)}
                  />
                </div>
              )}
              <CapsuleOrbitTrack
                width={topShellWidth}
                height={effectiveVisibleHeight}
                cornerRadius={cornerRadius}
                customPath={isNotch ? effectiveTopOrbitPath : ''}
                active={
                  capsule.orbitActive &&
                  !dropZoneMorphActive &&
                  !(islandAppearance.particleEffects !== false && capsule.orcaStatus.phase !== 'idle')
                }
                tone={capsule.orbitTone}
                speed={capsule.orbitSpeed}
                reduced={motionReduced}
              />
              <CapsuleEdgeProgress
                state={edgeProgress.edgeProgressState}
                theme={edgeProgress.resolvedTheme}
                reduced={motionReduced}
                visible={!expanded && revealed && !dropZoneMorphActive}
                width={topShellWidth}
                height={effectiveVisibleHeight}
                cornerRadius={cornerRadius}
                customPath={isNotch ? effectiveTopEdgeContourPath : ''}
              />
            </>
          )}

          {isSplit && splitCardVisible && (
            <div
              ref={glassHostRef}
              data-glass-host=""
              className="island-glass-host is-split-unified"
              style={splitUnifiedGlassHostStyle}
            >
              <GlassLayer
                material="clear"
                live={false}
                swell={false}
                pull={false}
                blur={3}
                tint={islandGlassTint}
                except=".island-viewport"
                disabled={tucked || !materialAllowed}
                optics={islandGlassOptics}
              />
            </div>
          )}

          <div
            ref={topShellElRef}
            className={`island-top-shell${isSplit ? ' is-mothership' : ''}${
              isSplit && (expanded || splitCardVisible) && !blockingApproval ? ' is-mothership-expanded' : ''
            }${dropZoneMorphActive ? ' is-drop-zone-active' : ''}`}
          >
            {isSplit && (
              <>
                {!splitCardVisible && (
                  <div
                    ref={splitTopGlassHostRef}
                    data-glass-host=""
                    className="island-glass-host"
                    style={splitTopGlassHostStyle}
                  >
                    <GlassLayer
                      material="clear"
                      live={false}
                      swell={false}
                      pull={false}
                      blur={3}
                      tint={islandGlassTint}
                      except=".island-viewport"
                      disabled={tucked || !materialAllowed}
                      optics={islandGlassOptics}
                    />
                  </div>
                )}
                <LiquidSkin
                  width={topShellWidth}
                  height={effectiveTopShellHeight}
                  shape={shape}
                  variant={VARIANT}
                  contourMode="notch"
                  anchor={notchAnchor}
                  moving={geometryMoving || pageSwitching}
                  breathState={capsule.skinBreathState}
                  reduced={motionReduced}
                />
                <CapsuleOrbitTrack
                  width={topShellWidth}
                  height={effectiveTopShellHeight}
                  cornerRadius={cornerRadius}
                  customPath={effectiveTopOrbitPath}
                  active={
                    capsule.orbitActive &&
                    !dropZoneMorphActive &&
                    !(islandAppearance.particleEffects !== false && capsule.orcaStatus.phase !== 'idle')
                  }
                  tone={capsule.orbitTone}
                  speed={capsule.orbitSpeed}
                  reduced={motionReduced}
                />
                <CapsuleEdgeProgress
                  state={edgeProgress.edgeProgressState}
                  theme={edgeProgress.resolvedTheme}
                  reduced={motionReduced}
                  visible={!expanded && revealed && !dropZoneMorphActive}
                  width={topShellWidth}
                  height={effectiveTopShellHeight}
                  cornerRadius={cornerRadius}
                  customPath={effectiveTopEdgeContourPath}
                />
              </>
            )}

            <IslandCapsuleBar
              expanded={expanded}
              revealed={revealed}
              telemetry={false}
              variant={VARIANT}
              shape={islandShape}
              motionReduced={motionReduced}
              scale={layout.scale}
              capsuleReceipt={activeReceipt}
              hasExpandedReceipt={hasExpandedReceipt}
              isNoticeStatus={capsule.isNoticeStatus}
              capsuleStatus={capsule.capsuleStatus}
              blockingApprovalTitle={null}
              weather={capsule.weatherSnapshot}
              clockText={capsule.clockText}
              telemetryReadout={capsule.telemetryReadout}
              telemetryStyle={capsule.telemetryStyle}
              questionPromptCount={questionCapsulePrompt?.count ?? pendingPromptCount}
              activePulseBanner={pulse.activePulseBanner}
              silentPulseBadge={pulse.silentPulseBadge}
              runTaskStage={runTask.stage}
              runProgress={capsule.runProgress}
              runPercentText={capsule.runPercentText}
              capsuleBadges={capsule.capsuleBadges}
              showQuickOcr={capsule.showQuickOcr}
              quickOcrClip={quickOcrClip}
              showQuickCode={capsule.showQuickCode}
              quickMailCode={quickMailCode}
              copyingQuickCode={copyingQuickCode}
              livingReceipt={livingReceipt}
              capsuleWidth={
                isDockedTop
                  ? Math.min(
                      layout.visibleWidth,
                      Math.max(0, baseTopShellWidth - baseTopEarMetrics.earLeft - baseTopEarMetrics.earRight)
                    )
                  : layout.visibleWidth
              }
              volumeDragging={livingMotion.volumeDragging}
              volumeFillPercent={livingMotion.volFill}
              volumePercentText={livingMotion.volumePercentText}
              showInlineOrcaBot={livingState.showInlineOrcaBot}
              orcaQuickCardOpen={orcaQuickCardOpen}
              orcaWaiting={livingState.orcaWaiting}
              orcaCount={livingState.orcaCount}
              showSiteExitChip={livingState.showSiteExitChip}
              activeSiteExit={activeSiteExit}
              showInlineWechatAttention={showInlineWechatAttention}
              showInlineMailAttention={showInlineMailAttention}
              ordinaryMailTooltip={ordinaryMailTooltip}
              suppressReceiptSheen={islandAppearance.particleEffects !== false && !motionReduced}
              pillTransition={layout.pillTransition}
              actionTapPose={layout.actionTapPose}
              bindCapsuleTextEl={(el) => {
                capsuleTextElRef.current = el
              }}
              bindCapsuleStatusLabelEl={(el) => {
                capsuleStatusLabelElRef.current = el
              }}
              bindQuickCodeTextEl={(el) => {
                quickCodeTextElRef.current = el
              }}
              onBeginWindowDrag={windowDrag.begin}
              onActivateCapsule={interaction.activateCapsule}
              onFocusOrcaFromBadge={interaction.focusOrcaFromBadge}
              onPulseBadgeAction={() => interaction.handlePulseAction(pulse.silentPulseBadge)}
              onQuickOcrHoverEnter={() => {
                setHoveringQuickAction(true)
                interaction.cancelHover()
                interaction.scheduleQuickOcrExpire(15000)
              }}
              onQuickOcrHoverLeave={() => setHoveringQuickAction(false)}
              onTriggerQuickImageOcr={interaction.triggerQuickImageOcr}
              onTriggerQuickImagePin={interaction.triggerQuickImagePin}
              onClearQuickOcr={interaction.clearQuickOcr}
              onCopyQuickMailCode={interaction.copyQuickMailCode}
              onDismissQuickMailCode={interaction.dismissQuickMailCode}
              onAcknowledgeOrdinaryMail={interaction.acknowledgeOrdinaryMail}
              onVolumeTrackPointerDown={(ev) => {
                setHoveringQuickAction(true)
                interaction.cancelHover()
                livingMotion.onVolumeTrackPointerDown(ev)
              }}
              onVolumeTrackPointerMove={livingMotion.onVolumeTrackPointerMove}
              onVolumeTrackPointerUp={(ev) => {
                setHoveringQuickAction(false)
                livingMotion.onVolumeTrackPointerUp(ev)
              }}
              onCycleSiteExit={livingMotion.handleCycleSiteExit}
              onOpenOrcaQuickCard={livingMotion.toggleOrcaQuickCard}
              onOpenWechat={interaction.openWechat}
            />

            <IslandDropZoneMorph
              active={dropZoneMorphActive}
              receiving={receivingFiles || dropZoneOleActive}
              insetPx={dropZoneInset}
              frameRadiusPx={dropZoneFrameRadius}
              variant={VARIANT}
              motionReduced={motionReduced}
            />


            {/* 展开态顶部原生胶囊回执药丸 */}
            <GsapPresence
              initial={motionReduced ? false : { opacity: 0, y: -4, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={motionReduced ? { opacity: 0 } : { opacity: 0, y: -3, scale: 0.94 }}
              transition={layout.pillTransition}
            >
              {hasExpandedReceipt && activeReceipt ? (
                <div
                  key={activeReceipt.id}
                  className={`capsule-receipt-stage${isSplit ? ' is-split-expanded' : ''}`}
                  role="status"
                  aria-live="polite"
                >
                  <div className={`capsule-receipt-pill is-${activeReceipt.kind} inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink shadow-card`}>
                    <svg
                      className={`capsule-receipt-svg is-${activeReceipt.kind}${
                        motionReduced ? ' is-reduced' : ''
                      }`}
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      {activeReceipt.kind === 'success' ? (
                        <>
                          <circle className="receipt-ring" cx="12" cy="12" r="9" />
                          <path className="receipt-mark" d="M8 12.4 L10.8 15.2 L16.4 9.2" />
                        </>
                      ) : activeReceipt.kind === 'error' ? (
                        <>
                          <circle className="receipt-ring" cx="12" cy="12" r="9" />
                          <path className="receipt-mark" d="M12 8.2 V12.8" />
                          <circle cx="12" cy="16.2" r="0.9" fill="currentColor" stroke="none" />
                        </>
                      ) : (
                        <>
                          <circle className="receipt-ring" cx="12" cy="12" r="9" />
                          <path className="receipt-mark" d="M12 11.2 V16" />
                          <circle cx="12" cy="8" r="0.9" fill="currentColor" stroke="none" />
                        </>
                      )}
                    </svg>
                    <span className="capsule-receipt-text max-w-[260px] truncate">{activeReceipt.text}</span>
                  </div>
                </div>
              ) : null}
            </GsapPresence>

            <IslandPackStrip
              show={capsule.showPackStrip}
              motionReduced={motionReduced}
              pillTransition={layout.pillTransition}
              packLiveBadge={capsule.packLiveBadge}
              packLiveSummary={capsule.packLiveSummary}
              runTaskStage={runTask.stage}
              runProgress={capsule.runProgress}
              bindPackInfoTextEl={(el) => {
                capsule.packInfoTextRef.current = el
              }}
              onOpenPackConsole={interaction.openPackConsoleFromCapsule}
              onDismiss={() => {
                capsule.setPackStripDismissedKey(capsule.runKey)
                capsule.setPackHighlightTone(null)
              }}
            />

            <OrcaQuickCard
              open={orcaQuickCardOpen}
              expanded={expanded}
              tucked={tucked}
              motionReduced={motionReduced}
              pillTransition={layout.pillTransition}
              orcaStatus={capsule.orcaStatus}
              orcaWaiting={livingState.orcaWaiting}
              orcaCount={livingState.orcaCount}
              stopwatchText={livingMotion.orcaStopwatchText}
              pendingPrompts={pendingPrompts}
              recentActivities={orcaActivities}
              pullY={livingMotion.quickCardPullY}
              onHoverEnter={() => {
                setHoveringQuickAction(true)
                interaction.cancelHover()
                livingMotion.onQuickCardHoverEnter()
              }}
              onHoverLeave={() => {
                setHoveringQuickAction(false)
                livingMotion.onQuickCardHoverLeave()
              }}
              onClose={livingMotion.closeOrcaQuickCard}
              onFocusOrca={() => {
                livingMotion.closeOrcaQuickCard()
                interaction.focusOrcaFromBadge()
              }}
              onOpenQuestionCard={() => {
                livingMotion.closeOrcaQuickCard()
                interaction.openQuestionCard()
              }}
              onOpenActivityCard={() => {
                livingMotion.closeOrcaQuickCard()
                interaction.openOrcaActivityCard()
              }}
              onDragStart={livingMotion.onQuickCardDragStart}
              onDragMove={livingMotion.onQuickCardDragMove}
              onDragEnd={livingMotion.onQuickCardDragEnd}
            />

            <span className="capsule-announcement" role="status" aria-atomic="true">
              {!tucked && capsule.isNoticeStatus ? capsule.capsuleStatus.text : ''}
            </span>

            <IslandToolbar
              ref={toolbarRef}
              blockingApproval={Boolean(blockingApproval)}
              isSplit={isSplit}
              expanded={expanded}
              navLayout={islandNavLayout}
              compactToolbarSignals={layout.compactToolbarSignals}
              compactModeNavLabels={layout.compactModeNavLabels}
              isTightPack={layout.isTightPack}
              sections={layout.sections}
              page={page}
              hoveredSection={hoveredNavSection}
              notificationsHasDot={notificationsHasDot}
              viewingMail={viewingMail}
              viewingOrcaActivity={viewingOrcaActivity}
              ocrPanelOpen={ocrPanelOpen}
              hasToolbarSignals={layout.hasToolbarSignals}
              runTaskStage={runTask.stage}
              runTaskName={runTask.name}
              packHighlightTone={capsule.packHighlightTone}
              packPhaseLabel={capsule.packPhase.label}
              packLiveSummary={capsule.packLiveSummary}
              runElapsedText={clock(runElapsed)}
              pendingPromptCount={pendingPromptCount}
              orcaActivityCount={orcaActivities.length}
              unreadOrcaActivityCount={unreadOrcaActivityCount}
              mailNoticeCount={mailNotices.length}
              mailSummary={mailSummary}
              hasOcrCache={hasOcrCache}
              ocrShortcut={ocrShortcut}
              togglingKeepCapsule={ctx.togglingKeepCapsule}
              keepCapsuleVisible={keepCapsuleVisible}
              pinned={pinned}
              actionTapPose={layout.actionTapPose}
              bindChromeEl={bindTopChromeEl}
              bindModeNavEl={bindTopModeNavEl}
              onSplitPointerDown={(ev) => windowDrag.begin(ev)}
              onSplitClick={(ev) => {
                windowDrag.consumeClick(ev)
              }}
              onTabHoverEnter={interaction.onTabHoverEnter}
              onTabHoverCancel={interaction.cancelTabHover}
              onNavHoverChange={setHoveredNavSection}
              onTabClick={interaction.onTabClick}
              onOpenPackConsole={interaction.openPackConsoleFromCapsule}
              onOpenQuestionCard={interaction.openQuestionCard}
              onToggleOrcaActivity={() => {
                if (viewingOrcaActivity) setOrcaActivityOpen(false)
                else interaction.openOrcaActivityCard()
              }}
              onToggleMail={() => {
                setOrcaActivityOpen(false)
                closeOcrPanel()
                setMailSelected(!viewingMail)
              }}
              onOcrClick={interaction.handleOcrToolbarClick}
              onOcrContextMenu={() => {
                void startScreenOcr()
              }}
              onToggleKeepCapsule={ctx.toggleKeepCapsuleVisible}
              onTogglePinned={() => setPinned((p) => !p)}
              onOpenSettings={() => {
                void openSettings()
              }}
              onCollapse={() => interaction.collapseNow(true)}
            />
          </div>

          {/* split 模式透明无视觉指针桥接层 */}
          {isSplit && splitCardVisible && (
            <div
              ref={splitBridgeElRef}
              className={`split-pointer-bridge${!expanded ? ' is-inactive' : ''}`}
              aria-hidden="true"
            />
          )}

          <div
            ref={cardShellElRef}
            className={`island-body-shell${isSplit ? ' is-split-card' : ''}${
              isSplit && !splitCardVisible ? ' is-split-hidden' : ''
            }`}
          >
            {isSplit && (
              <>
                <LiquidSkin
                  width={layout.splitCardWidth}
                  height={layout.splitCardHeight}
                  shape="expanded"
                  variant={VARIANT}
                  contourMode="floating"
                  radius={floatingShellRadius[VARIANT]}
                  splitCard
                  moving={geometryMoving || pageSwitching}
                  breathState={capsule.skinBreathState}
                  reduced={motionReduced}
                />
                {expanded && materialReady && glassAvailable && (
                  <GlassLight
                    lightSurface
                    signal={capsule.taskSignal}
                    quality={quality}
                    active={effectsActive}
                    paused={pageSwitching}
                    cornerRadius={floatingShellRadius[VARIANT]}
                    palette="cool"
                    onUnavailable={() => setGlassAvailable(false)}
                  />
                )}
              </>
            )}

            <div
              className={expandedContentClassName}
              inert={!expanded}
              onScroll={ctx.closeContextMenu}
            >
              <div className="island-body-frame">
                <div className="island-body-main">

                  {wechatAttention && !blockingApproval && (
                    <div ref={attentionElRef} className="attention-strip flex items-center justify-between gap-2 rounded-tile border border-warning/35 bg-warning-weak/80 px-2.5 py-1.5 text-xs text-ink" role="status">
                      <span>微信有新提醒</span>
                      <button type="button" className="ml-auto inline-flex h-6 items-center rounded-chip border border-[var(--glass-chip-border)] bg-[var(--glass-chip-bg)] px-2 text-xs font-medium text-ink transition-colors hover:bg-[var(--glass-chip-hover-bg)] active:scale-[0.97]" onClick={interaction.openWechat}>
                        打开微信
                      </button>
                      <button
                        type="button"
                        className="inline-flex h-6 items-center rounded-chip px-2 text-xs font-medium text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink active:scale-[0.97]"
                        onClick={() => {
                          void invokeHost('clear_wechat_attention')
                        }}
                      >
                        清除待关注
                      </button>
                    </div>
                  )}

                  <div ref={contentRef} className="island-content relative min-h-0 flex-none">
                    {ocrPanelOpen && (expanded || geometryMoving) ? (
                      <OcrResultPanel />
                    ) : viewingMail && (expanded || geometryMoving) ? (
                      <MailNotices
                        notices={mailNotices}
                        onError={(msg) => pushToast(msg, 'error')}
                      />
                    ) : null}

                    <div
                      ref={ordinaryPaneElRef}
                      className="ordinary-pane flex min-h-0 flex-col"
                      style={
                        {
                          '--pane-dir': paneDir,
                          display: showOrdinaryPane ? undefined : 'none'
                        } as CSSProperties
                      }
                    >
                      {page === 'applications' ? (
                        <IslandAppLauncher
                          key="applications"
                          ref={appLauncherRef}
                          modelValue={appSearch}
                          categories={categories}
                          activeCategoryId={activeCategoryId}
                          filteredApps={filteredApps}
                          showAppNames={showAppNames}
                          narrow={layout.expandedWidth < 440}
                          canDragApps={drag.canDragApps}
                          appDrag={drag.appDrag}
                          expanded={expanded}
                          ghostTarget={cardShellElRef.current}
                          reducedMotion={motionReduced}
                          searchActive={Boolean(appSearchQuery)}
                          matchedCategoryId={matchedCategoryId}
                          actionTapPose={layout.actionTapPose}
                          actionHoverPose={layout.actionHoverPose}
                          tileTapPose={layout.tileTapPose}
                          getDismissSurface={geometry.dismissSurfaceEl}
                          bindAppSearchEl={(el) => {
                            appSearchElRef.current = el
                          }}
                          bindAppGridEl={(el) => {
                            appGridElRef.current = el
                          }}
                          onUpdateModelValue={setAppSearch}
                          onLaunchFirst={interaction.launchFirstFilteredApp}
                          onSelectCategory={handleSelectCategory}
                          onOpenAppsSettings={() => {
                            void openSettings('apps')
                          }}
                          onCloseContextMenu={ctx.closeContextMenu}
                          onTilePointerDown={drag.onAppTilePointerDown}
                          onTileLostPointerCapture={drag.onAppTileLostPointerCapture}
                          onTileClick={drag.onAppTileClick}
                        />
                      ) : (
                        <div
                          key={page}
                          data-page={page}
                          className={`feature-pane overflow-hidden${
                            page === 'audio'
                              ? ' feature-pane--audio'
                              : page === 'routing'
                                ? ' feature-pane--routing'
                                : page === 'notifications'
                                  ? ' feature-pane--notifications'
                                  : ''
                          }`}
                          onScroll={ctx.closeContextMenu}
                        >
                          {page === 'notifications' && (
                            <NotificationsCenter
                              active={expanded && page === 'notifications'}
                              requestedTab={notifTabRequest.tab}
                              requestedTabSeq={notifTabRequest.seq}
                              pendingPrompts={pendingPrompts}
                              busyAnswering={answering}
                              pillTransition={layout.pillTransition}
                              actionTapPose={layout.actionTapPose}
                              onAnswerApproval={interaction.handleApprovalAnswer}
                            />
                          )}
                          {page === 'clipboard' && (
                            <ClipboardPopover onReadingExplanation={setReadingExplanation} />
                          )}
                          {page === 'translation' && <TranslationPanel />}
                          {page === 'files' && <FileShelf dragOver={receivingFiles} />}
                          {page === 'audio' && <AudioMixer active={expanded} />}
                          {page === 'pack' && <PackConsole />}
                          {page === 'routing' && <FlClashRoutingPanel active={expanded} />}
                          {page === 'sticky' && <StickyNotesView embedded />}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {expanded && !blockingApproval && (
              <button
                ref={dismissHandleRef}
                className="dismiss-handle absolute inset-x-0 bottom-0 z-[4] flex h-[20px] w-full cursor-grab select-none touch-none items-center justify-center border-0 bg-transparent p-0 text-ink"
                type="button"
                title="单击或向上轻推收起"
                aria-label="收起灵动岛（底部拉条）"
                onPointerDown={(e) => {
                  e.stopPropagation()
                  interaction.beginDismissDrag(e.nativeEvent)
                }}
                onPointerMove={(e) => {
                  e.stopPropagation()
                  interaction.moveDismissDrag(e.nativeEvent)
                }}
                onPointerUp={(e) => {
                  e.stopPropagation()
                  interaction.endDismissDrag(e.nativeEvent, false)
                }}
                onPointerCancel={(e) => {
                  e.stopPropagation()
                  interaction.endDismissDrag(e.nativeEvent, true)
                }}
                onLostPointerCapture={(e) => {
                  e.stopPropagation()
                  interaction.endDismissDrag(e.nativeEvent, true)
                }}
                onClick={(e) => {
                  e.stopPropagation()
                  interaction.onDismissClick()
                }}
              >
                <span className="dismiss-pill relative z-[1] h-[4px] w-[36px] rounded-full bg-current opacity-[0.36]" aria-hidden="true" />
              </button>
            )}
          </div>

          {(() => {
            const particlePanelW = isSplit
              ? Math.max(topShellWidth, expanded ? layout.splitCardWidth : 0)
              : topShellWidth
            const particlePanelH = isSplit
              ? dropZoneMorphActive
                ? effectiveTopShellHeight
                : layout.totalVisibleHeight
              : effectiveVisibleHeight
            const topShellX = isSplit
              ? notchAnchor === 'left'
                ? 0
                : notchAnchor === 'right'
                  ? Math.max(0, particlePanelW - topShellWidth)
                  : Math.round((particlePanelW - topShellWidth) * 0.5)
              : 0
            const cardShellX = isSplit
              ? notchAnchor === 'left'
                ? 0
                : notchAnchor === 'right'
                  ? Math.max(0, particlePanelW - layout.splitCardWidth)
                  : Math.round((particlePanelW - layout.splitCardWidth) * 0.5)
              : 0
            const topShellRect = {
              left: topShellX,
              top: 0,
              width: topShellWidth,
              height: effectiveTopShellHeight
            }
            const cardShellRect =
              isSplit && expanded
                ? {
                    left: cardShellX,
                    top: effectiveTopShellHeight + 8,
                    width: layout.splitCardWidth,
                    height: layout.splitCardHeight
                  }
                : undefined
            const safePadLeft =
              topShellX +
              (layout.isFloating
                ? Math.round(12 * layout.scale)
                : Math.round(topEarMetrics.earLeft + 14 * layout.scale))
            const safePadRight =
              layout.isFloating
                ? Math.round(12 * layout.scale)
                : Math.round(topEarMetrics.earRight + 14 * layout.scale)
            const alignedDropRect =
              dropZoneParticleRect && isSplit
                ? {
                    ...dropZoneParticleRect,
                    left: topShellX + dropZoneParticleRect.left
                  }
                : dropZoneParticleRect
            return (
              <IslandParticleLayer
                enabled={revealed && !tucked && islandAppearance.particleEffects !== false && !motionReduced}
                reducedMotion={motionReduced}
                windowVisible={barWindowVisible}
                coalesceActive={coalesceActive}
                theme={edgeProgress.resolvedTheme}
                shape={islandShape}
                anchor={notchAnchor}
                expanded={expanded}
                tucked={tucked}
                directJump={directJumpHold}
                width={particlePanelW}
                height={particlePanelH}
                topShellHeight={effectiveTopShellHeight}
                topShellRect={topShellRect}
                cardShellRect={cardShellRect}
                cornerRadius={cornerRadius}
                safeRect={{
                  left: safePadLeft,
                  top: 0,
                  width: Math.max(
                    24,
                    topShellWidth - (safePadLeft - topShellX) - safePadRight
                  ),
                  height: Math.max(18, effectiveTopShellHeight)
                }}
                activePage={page}
                paneDir={paneDir}
                auxiliaryViewActive={viewingMail || viewingOrcaActivity || ocrPanelOpen}
                pageSwitchDurationMs={layout.pageSwitchDuration()}
                getChromeEl={() => chromeRef.current}
                getPaneEl={() => ordinaryPaneElRef.current}
                getPanelEl={() => panelRef.current}
                getTopShellEl={() => topShellElRef.current}
                getCardShellEl={() => cardShellElRef.current}
                livingReceipt={livingReceipt}
                showQuickOcr={capsule.showQuickOcr}
                showQuickCode={capsule.showQuickCode}
                copyingQuickCode={copyingQuickCode}
                dropZoneMorphActive={dropZoneMorphActive}
                receivingFiles={receivingFiles || dropZoneOleActive}
                dropZoneRect={alignedDropRect}
                dropZoneFrameRadius={dropZoneFrameRadius}
                volumeFillPercent={livingMotion.volFill}
                volumeDragging={livingMotion.volumeDragging}
                audioMuted={livingMotion.audioMuted}
                activePulseBanner={pulse.activePulseBanner}
                showInlineMailAttention={showInlineMailAttention}
                ordinaryMailCount={ordinaryNewMail.length}
                showInlineWechatAttention={showInlineWechatAttention}
                sysNotifToastSeq={enableSystemNotifications !== false ? sysNotifToastSeq : 0}
                pendingPromptCount={pendingPromptCount}
                orcaPhase={capsule.orcaStatus.phase}
              />
            )
          })()}

          <IslandContextMenu
            expanded={expanded}
            tucked={tucked}
            contextMenu={ctx.contextMenu}
            contextMenuApp={ctx.contextMenuApp}
            contextMenuCategories={ctx.contextMenuCategories}
            keepCapsuleVisible={keepCapsuleVisible}
            normalizedAppCategoryId={ctx.normalizedAppCategoryId}
            bindContextMenuEl={(el) => {
              ctx.contextMenuRef.current = el
            }}
            onSetCategory={ctx.handleContextSetCategory}
            onHideApp={ctx.handleContextHideApp}
            onToggleKeepCapsule={ctx.handleContextToggleKeepCapsule}
            onRefresh={ctx.handleContextRefresh}
          />
        </div>
      </section>
      <canvas
        ref={coalesceCanvasRef}
        aria-hidden="true"
        className="island-coalesce-canvas pointer-events-none absolute left-0 top-0 z-[25] block"
        width={1}
        height={1}
        style={{ display: 'none', width: 0, height: 0 }}
      />
    </div>
  )
}
