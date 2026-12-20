import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject
} from 'react'
import type { IconName } from '@/components/icon-data'
import type { MailNotice } from '@/features/mail/mail'
import type { TaskState } from '@/features/pack/useTaskRunner'
import { normalizeIslandShape, type IslandShape } from '@/lib/islandShapes'
import type { IslandNavLayout } from '@/lib/islandNavLayouts'
import { MOTION_TIMINGS, normalizeMotionMode, type MotionMode } from '@/lib/motions'
import { getMotionPreset, INSTANT_TRANSITION } from '@/lib/motionPresets'
import { applyThemeMotionPreset, readActiveThemeMotionOverride } from '@/lib/themeMotion'
import { useShallow } from 'zustand/react/shallow'
import { useHubStore } from '@/store'
import { ceilEvenPx, computeTopShellWidth, roundEvenPx } from '../capsuleVisibility'
import { computeTransientCapsuleFloor, estimateCapsuleBadgeWidth } from '../capsuleLayoutRules'
import { computeModeNavBudget } from '../modeNavBudget'
import { DESK_EXPANDED_BASE_WIDTH, systemBayLockedWidth, systemBayWidthFor } from '../systemBayMetrics'
import { computeAsymmetricCenterCompensation, selectShellTransition } from '../motionEnvelope'
import { estimatePulseCapsuleWidth, type NotificationPulseItem } from '../notificationPulse'
import {
  buildNotchPath,
  computeNotchEarMetrics,
  normalizeNotchAnchor,
  resolveAutoEarTension,
  type NotchAnchor
} from '../notchPath'
import type { IslandVariant } from '../motion/LiquidSkin'
import type { formatQuestionCapsulePrompt, OrcaActivityRecord } from '../orcaActivity'
import {
  estimateTelemetryMinWidth,
  type TelemetryPrefs,
  type TelemetryReadout,
  type TelemetryStyle
} from '../telemetryReadout'
import type { CapsuleBadgeItem, CapsuleStatusView } from './useCapsuleTelemetry'
import type { LivingReceipt, ResolvedLivingState } from '../livingMotion'

export const SPLIT_GAP = 8
export const CLEAR_RESTING_LAYER_PROPS =
  'transform,translate,xPercent,yPercent,x,y,scale,scaleX,scaleY,filter,willChange'
/** 全分类统一展开固定总高度（528×396，约 90% 紧凑比例，脱离 chromeHeight/contentHeight 动态测量） */
export const UNIFORM_EXPANDED_HEIGHT = 396
/** 分体卡片模式统一固定高度 */
export const UNIFORM_SPLIT_CARD_HEIGHT = 348
export const DESKTOP_MIN_STAGE_HEIGHT = 620
export const MAX_EXPANDED_PANEL_HEIGHT = 604
export const PACK_STRIP_MIN_HEIGHT = 32
export const COMPACT_CONTEXT_MENU_MIN_WIDTH = 264
export const COMPACT_CONTEXT_MENU_MIN_HEIGHT = 40
export const APP_CONTEXT_MENU_MIN_BODY_HEIGHT = 208

export const ISLAND_SECTIONS: ReadonlyArray<{
  readonly value:
    | 'applications'
    | 'clipboard'
    | 'translation'
    | 'files'
    | 'audio'
    | 'pack'
    | 'routing'
    | 'sticky'
  readonly label: string
  readonly shortLabel: string
  readonly icon: IconName
}> = [
  { value: 'applications', label: '应用', shortLabel: '应用', icon: 'grid' },
  { value: 'clipboard', label: '剪贴板', shortLabel: '剪贴', icon: 'clipboard' },
  { value: 'translation', label: '翻译', shortLabel: '翻译', icon: 'translate' },
  { value: 'files', label: '文件中转', shortLabel: '中转', icon: 'folder' },
  { value: 'audio', label: '音频', shortLabel: '音频', icon: 'volume' },
  { value: 'pack', label: '控制台', shortLabel: '控制', icon: 'terminal' },
  { value: 'routing', label: '分流', shortLabel: '分流', icon: 'route' },
  { value: 'sticky', label: '便签', shortLabel: '便签', icon: 'sticky-note' }
] as const

export const tuckedBaseWidths: Record<IslandVariant, number> = {
  standard: 80,
  telemetry: 118,
  mecha: 118,
  pixel: 118,
  blueprint: 118,
  neon: 118
}

export const leftWingWidths: Record<IslandVariant, number> = {
  standard: 0,
  telemetry: 12,
  mecha: 36,
  pixel: 36,
  blueprint: 42,
  neon: 42
}

export const lineHeights: Record<IslandVariant, number> = {
  standard: 5,
  telemetry: 7,
  mecha: 8,
  pixel: 9,
  blueprint: 8,
  neon: 6
}

export const compactHeights: Record<IslandVariant, number> = {
  standard: 36,
  telemetry: 36,
  mecha: 36,
  pixel: 36,
  blueprint: 36,
  neon: 36
}

export const splitTopExpandedHeights: Record<IslandVariant, number> = {
  standard: 40,
  telemetry: 40,
  mecha: 44,
  pixel: 44,
  blueprint: 44,
  neon: 44
}

export const glassLightRadius: Record<IslandVariant, number | undefined> = {
  standard: undefined,
  telemetry: undefined,
  mecha: 4,
  pixel: 4,
  blueprint: 2,
  neon: undefined
}

export const floatingShellRadius: Record<IslandVariant, number> = {
  standard: 14,
  telemetry: 12,
  mecha: 4,
  pixel: 4,
  blueprint: 2,
  neon: 20
}

export interface UseIslandLayoutOptions {
  variant: IslandVariant
  expanded: boolean
  tucked: boolean
  motionReduced: boolean
  geometryMoving: boolean
  closingFromExpanded: boolean
  availableWidth: number
  page:
    | 'applications'
    | 'clipboard'
    | 'translation'
    | 'files'
    | 'audio'
    | 'pack'
    | 'routing'
    | 'sticky'
  paneDir: 1 | -1
  contentHeight: number
  chromeHeight: number
  attentionHeight: number
  modeNavRef: RefObject<HTMLElement | null>
  blockingApproval: unknown
  pendingPromptCount: number
  questionCapsulePrompt: ReturnType<typeof formatQuestionCapsulePrompt>
  viewingMail: boolean
  viewingOrcaActivity: boolean
  ocrPanelOpen: boolean
  mailNotices: MailNotice[]
  orcaActivities: OrcaActivityRecord[]
  runTask: TaskState
  packHighlightTone: 'success' | 'error' | null
  showPackStrip: boolean
  chargeActive?: boolean
  showOrcaAccountRing: boolean
  orcaAccountCardOpen: boolean
  orcaQuickCardOpen?: boolean
  livingReceipt?: LivingReceipt | null
  livingState?: ResolvedLivingState
  showQuickOcr: boolean
  showQuickCode: boolean
  activePulseBanner: NotificationPulseItem | null
  capsuleStatus: CapsuleStatusView
  capsuleBadges: CapsuleBadgeItem[]
  feedbackText: string
  telemetryPrefs: TelemetryPrefs
  telemetryReadout: TelemetryReadout | null
  telemetryStyle: TelemetryStyle
  orbitActive: boolean
  isContextMenuOpen?: boolean
  isAppContextMenuOpen?: boolean
  getDodgeStageMinWidth: () => number
  getEffectiveDodgeOffsetPx: () => number
  isDodgeVisualActive: () => boolean
}

export function useIslandLayout(options: UseIslandLayoutOptions) {
  const variant = options.variant
  const ui = useHubStore(
    useShallow((s) => ({
      islandAppearance: s.ui.islandAppearance,
      islandShape: s.ui.islandShape,
      islandAnchor: s.ui.islandAnchor,
      showSystemBay: s.ui.showSystemBay,
      detailId: s.ui.detailId,
      wechatAttention: s.ui.wechatAttention
    }))
  )
  const appearance = ui.islandAppearance
  const sections = ISLAND_SECTIONS

  const islandShape: IslandShape = normalizeIslandShape(ui.islandShape)
  const islandNavLayout: IslandNavLayout = ('dock' as IslandNavLayout)
  const isFloating = islandShape === 'floating'
  const isNotch = islandShape === 'notch'
  const isSplit = islandShape === 'split'
  const isDockedTop = islandShape !== 'floating'
  const notchAnchor: NotchAnchor = normalizeNotchAnchor(ui.islandAnchor)

  const [pageSwitching, setPageSwitching] = useState(false)
  const [viewportSize, setViewportSize] = useState({
    width: 528,
    height: DESKTOP_MIN_STAGE_HEIGHT
  })
  const lastRestingCapsuleWidthRef = useRef(0)

  const motionMode: MotionMode = normalizeMotionMode(appearance.motion)
  const expandMs = MOTION_TIMINGS[motionMode].expandMs
  const collapseMs = MOTION_TIMINGS[motionMode].collapseMs

  const motionPreset = useMemo(
    () => applyThemeMotionPreset(getMotionPreset(motionMode), readActiveThemeMotionOverride()),
    [motionMode]
  )

  const shellTransition = useMemo(
    () =>
      selectShellTransition({
        isDesktop: true,
        tucked: options.tucked,
        reducedMotion: options.motionReduced,
        expanded: options.expanded,
        pageSwitching,
        closingFromExpanded: options.closingFromExpanded,
        instant: INSTANT_TRANSITION,
        expand: motionPreset.shellExpand,
        collapse: motionPreset.shellCollapse,
        resize: motionPreset.shellResize
      }),
    [
      options.tucked,
      options.motionReduced,
      options.expanded,
      pageSwitching,
      options.closingFromExpanded,
      motionPreset
    ]
  )

  const pillTransition = options.motionReduced ? INSTANT_TRANSITION : motionPreset.pill
  const paneTransition = options.motionReduced ? INSTANT_TRANSITION : motionPreset.paneTransition

  const contentRevealTransition = useMemo(() => {
    if (options.motionReduced) return INSTANT_TRANSITION
    if (options.expanded) {
      return {
        duration: 0.14,
        delay: 0,
        ease: 'power3.out'
      }
    }
    return {
      duration: Math.min(0.11, Math.max(0.07, (collapseMs / 1000) * 0.36)),
      delay: 0,
      ease: 'power2.out'
    }
  }, [options.motionReduced, options.expanded, collapseMs])

  const contentHiddenPose = useMemo(() => {
    // 禁止归零透明度与模糊，避免展开或反向打断初段闪出纯灰空壳
    return {
      opacity: 0.78,
      y: 3,
      scaleX: 1,
      scaleY: 1
    }
  }, [])

  const paneInitial = useMemo(() => {
    if (options.motionReduced) return false as const
    return {
      opacity: 0.9,
      x: options.paneDir * 6,
      y: 0,
      scaleX: 1,
      scaleY: 1
    }
  }, [options.motionReduced, options.paneDir])

  const capsuleTextTransition = useMemo(() => {
    if (options.motionReduced) return INSTANT_TRANSITION
    return options.expanded
      ? { duration: 0.08, ease: 'power3.out' }
      : {
          duration: 0.13,
          delay: Math.min(0.12, Math.max(0.08, (collapseMs / 1000) * 0.42)),
          ease: 'power3.out'
        }
  }, [options.motionReduced, options.expanded, collapseMs])

  const actionHoverPose = options.motionReduced ? undefined : motionPreset.tileHover
  const actionTapPose = options.motionReduced ? undefined : motionPreset.buttonTap
  const tileTapPose = options.motionReduced ? undefined : motionPreset.tileTap

  const scale = appearance.scale / 100
  const isDeskTheme = true

  const expandedWidth = useMemo(() => {
    const maxAvail = Math.max(280, Math.floor((options.availableWidth - 24) / 2) * 2)
    return Math.max(280, Math.min(roundEvenPx(DESK_EXPANDED_BASE_WIDTH * scale), maxAvail))
  }, [options.availableWidth, scale])

  const tuckedWidth = useMemo(() => {
    const base = tuckedBaseWidths[variant]
    return base === 80 ? 80 * scale : Math.min(134, base * scale)
  }, [variant, scale])

  const toolbarSignalCount = useMemo(() => {
    let count = 0
    if (
      (options.runTask.stage === 'running' || options.packHighlightTone !== null) &&
      (options.viewingMail || options.ocrPanelOpen || options.page !== 'pack')
    ) {
      count += 1
    }
    if (options.pendingPromptCount > 0) count += 1
    if (options.orcaActivities.length > 0) count += 1
    if (options.mailNotices.length > 0) count += 1
    return count
  }, [
    options.runTask.stage,
    options.packHighlightTone,
    options.viewingMail,
    options.ocrPanelOpen,
    options.page,
    options.pendingPromptCount,
    options.orcaActivities.length,
    options.mailNotices.length
  ])

  const hasToolbarSignals = toolbarSignalCount > 0
  const hasLongPackSignal =
    (options.runTask.stage === 'running' || options.packHighlightTone !== null) &&
    (options.viewingMail || options.ocrPanelOpen || options.page !== 'pack') &&
    options.runTask.stage === 'running'

  const selectedSectionLabel =
    options.viewingMail || options.viewingOrcaActivity || options.ocrPanelOpen
      ? ''
      : (sections.find((section) => section.value === options.page)?.label ?? '')

  const modeNavBudget = useMemo(
    () =>
      computeModeNavBudget({
        expandedWidth,
        isSplit,
        gutter: expandedWidth < 440 ? 14 : 16,
        toolbarSignalCount,
        hasLongPackSignal,
        selectedSectionLabel,
        variant,
        navLayout: islandNavLayout
      }),
    [expandedWidth, isSplit, toolbarSignalCount, hasLongPackSignal, selectedSectionLabel, variant]
  )

  const compactToolbarSignals = modeNavBudget.compactToolbarSignals
  const compactModeNavLabels = modeNavBudget.compactModeNavLabels
  const isTightPack = modeNavBudget.isTightPack

  const wingCompensation = useMemo(() => {
    const leftWingPx = leftWingWidths[variant]
    const ringPx = options.showOrcaAccountRing ? 58 : 0
    const badgesPx = options.capsuleBadges.reduce(
      (acc, item) => acc + estimateCapsuleBadgeWidth(item),
      0
    )
    return computeAsymmetricCenterCompensation({
      anchor: notchAnchor,
      expanded: options.expanded,
      tucked: options.tucked,
      leftWingPx,
      rightWingPx: ringPx + badgesPx,
      maxCompensationPx: 14
    })
  }, [variant, options.showOrcaAccountRing, options.capsuleBadges, notchAnchor, options.expanded, options.tucked])

  const livingEnabled = appearance.livingMotion !== false

  const visibleWidth = useMemo(() => {
    const expandedInner = expandedWidth - 24
    if (options.expanded) return expandedInner
    if (options.tucked) return tuckedWidth

    const orcaRingExtra = options.showOrcaAccountRing ? 60 * scale : 0
    const badgeExtra = options.showQuickOcr
      ? 142 * scale
      : options.showQuickCode
        ? 124 * scale
        : options.capsuleBadges.reduce(
            (acc, item) => acc + estimateCapsuleBadgeWidth(item) * scale,
            0
          ) + orcaRingExtra

    const ctxMenuFloor = options.isContextMenuOpen
      ? Math.max(COMPACT_CONTEXT_MENU_MIN_WIDTH, Math.round(COMPACT_CONTEXT_MENU_MIN_WIDTH * scale))
      : 0
    const quickCardFloor = options.orcaQuickCardOpen ? Math.round(358 * scale) : 0
    const menuFloor = Math.max(
      options.orcaAccountCardOpen ? 344 * scale : 0,
      quickCardFloor,
      ctxMenuFloor
    )
    const centerExtra = wingCompensation.totalExtraWidthPx

    if (ui.showSystemBay !== false) {
      const periphCount = options.capsuleBadges.filter((b) => Boolean(b.peripheral)).length
      const otherCount = options.capsuleBadges.length - periphCount
      const hasSiteChip = Boolean(options.livingState?.showSiteExitChip)
      const compactBarHidden = Boolean(periphCount > 0 && hasSiteChip)
      const reqTelemetryW = estimateTelemetryMinWidth(options.telemetryReadout, {
        variant,
        styleMode: options.telemetryStyle,
        hasSystemBay: true,
        hasClock: true,
        hasEq: Boolean(options.livingState?.showInlineAudioEqualizer),
        hasWechat: false,
        hasOrcaBot: Boolean(options.livingState?.showInlineOrcaBot),
        hasSiteChip,
        hasOrcaRing: Boolean(options.showOrcaAccountRing),
        peripheralBadgeCount: periphCount,
        otherBadgeCount: otherCount,
        compactBarHidden
      })
      return systemBayLockedWidth(
        variant,
        scale,
        menuFloor,
        options.availableWidth,
        isDeskTheme,
        reqTelemetryW
      )
    }

    const restingWidth = lastRestingCapsuleWidthRef.current
    const isRestingTelemetryOrIdle =
      (options.capsuleStatus.kind === 'telemetry' || options.capsuleStatus.kind === 'idle') &&
      !options.showQuickOcr &&
      !options.showQuickCode &&
      !options.showPackStrip &&
      !options.chargeActive

    // 截图（quick-ocr）、操作反馈、脉冲通知、待答、工作态等任意瞬态均保持未展开常态宽度，不缩不胀。
    if (!isRestingTelemetryOrIdle && restingWidth > 0) {
      const capMax = Math.min(
        options.availableWidth - 24,
        Math.max(expandedInner, Math.round(700 * scale))
      )
      return ceilEvenPx(Math.min(capMax, Math.max(menuFloor, Math.round(restingWidth))))
    }

    if (options.capsuleStatus.kind === 'question' && options.questionCapsulePrompt) {
      const variantExtra = variant === 'standard' ? 96 : variant === 'telemetry' ? 108 : 138
      const promptW = estimatePulseCapsuleWidth(
        options.questionCapsulePrompt.label,
        scale,
        variantExtra
      )
      const transientFloor = computeTransientCapsuleFloor({
        variant,
        scale,
        expandedInnerWidth: expandedInner,
        restingWidth,
        kind: 'question'
      })
      const promptCap = Math.min(
        options.availableWidth - 24,
        expandedInner,
        Math.round(480 * scale)
      )
      return ceilEvenPx(Math.min(promptCap, Math.max(menuFloor, transientFloor, promptW)))
    }

    if (options.capsuleStatus.kind === 'pulse' && options.activePulseBanner) {
      if (livingEnabled && restingWidth > 0) {
        const capMax = Math.min(
          options.availableWidth - 24,
          Math.max(expandedInner, Math.round(700 * scale))
        )
        return ceilEvenPx(Math.min(capMax, Math.max(menuFloor, Math.round(restingWidth))))
      }
      const variantExtra = variant === 'standard' ? 84 : variant === 'telemetry' ? 96 : 126
      const pulseW = estimatePulseCapsuleWidth(
        options.activePulseBanner.summary,
        scale,
        variantExtra
      )
      const transientFloor = computeTransientCapsuleFloor({
        variant,
        scale,
        expandedInnerWidth: expandedInner,
        restingWidth,
        kind: 'pulse'
      })
      const pulseCap = Math.min(
        options.availableWidth - 24,
        expandedInner,
        Math.round(480 * scale)
      )
      return ceilEvenPx(Math.min(pulseCap, Math.max(menuFloor, transientFloor, pulseW)))
    }

    if (options.capsuleStatus.kind === 'telemetry' && options.telemetryReadout) {
      const count = options.telemetryReadout.metricCount
      const table: Record<IslandVariant, [number, number][]> = {
        standard: [
          [148, 124],
          [198, 176],
          [256, 232],
          [320, 296]
        ],
        telemetry: [
          [158, 136],
          [204, 184],
          [256, 234],
          [312, 290]
        ],
        mecha: [
          [190, 168],
          [240, 220],
          [292, 270],
          [344, 322]
        ],
        pixel: [
          [204, 182],
          [258, 238],
          [312, 290],
          [362, 340]
        ],
        blueprint: [
          [196, 174],
          [248, 228],
          [300, 280],
          [350, 328]
        ],
        neon: [
          [200, 178],
          [252, 232],
          [304, 284],
          [354, 332]
        ]
      }
      const [base, floor] = table[variant][Math.min(3, Math.max(0, count - 1))]!
      const visualCount =
        Number(options.telemetryPrefs.telemetryCpu) +
        Number(options.telemetryPrefs.telemetryGpu) +
        Number(options.telemetryPrefs.telemetryMemory)
      const barUnit = count >= 4 ? 30 : 34
      const styleWidths: Record<TelemetryStyle, number> = {
        text: 0,
        bar: barUnit,
        ring: 18,
        pulse: 20,
        wave: 24,
        dots: 14,
        gauge: 22,
        tick: 22
      }
      const styleExtra = visualCount * styleWidths[options.telemetryStyle] * scale
      const clockExtra = 52 * scale
      const livingReserve = livingEnabled ? 24 * scale : 0
      const periphCountNoBay = options.capsuleBadges.filter((b) => Boolean(b.peripheral)).length
      const otherCountNoBay = options.capsuleBadges.length - periphCountNoBay
      const reqTelemetryNoBay = estimateTelemetryMinWidth(options.telemetryReadout, {
        variant,
        styleMode: options.telemetryStyle,
        hasSystemBay: false,
        hasClock: true,
        hasEq: Boolean(options.livingState?.showInlineAudioEqualizer),
        hasWechat: false,
        hasOrcaBot: Boolean(options.livingState?.showInlineOrcaBot),
        hasSiteChip: Boolean(options.livingState?.showSiteExitChip),
        hasOrcaRing: Boolean(options.showOrcaAccountRing),
        peripheralBadgeCount: periphCountNoBay,
        otherBadgeCount: otherCountNoBay
      })
      const reqTelemetryFloor = Math.ceil(reqTelemetryNoBay * Math.max(1, scale))
      const capMax = Math.min(
        options.availableWidth - 24,
        Math.max(expandedInner, Math.round(740 * scale))
      )
      return ceilEvenPx(
        Math.min(
          capMax,
          Math.max(
            floor,
            menuFloor,
            reqTelemetryFloor,
            Math.round(
              base * scale + clockExtra + badgeExtra + styleExtra + centerExtra + livingReserve
            )
          )
        )
      )
    }

    const idle = options.capsuleStatus.kind === 'idle'
    const isQuickOcr = options.showQuickOcr || options.capsuleStatus.kind === 'quick-ocr'
    let baseWidth = (idle ? 128 : isQuickOcr ? 96 : 176) * scale
    if (variant === 'telemetry') baseWidth = (idle ? 148 : isQuickOcr ? 108 : 194) * scale
    else if (variant === 'mecha' || variant === 'pixel') baseWidth = (idle ? 176 : isQuickOcr ? 128 : 216) * scale
    else if (variant === 'blueprint' || variant === 'neon') baseWidth = (idle ? 184 : isQuickOcr ? 132 : 224) * scale

    if (options.capsuleStatus.kind === 'feedback' && options.feedbackText) {
      let textPx = 0
      for (const ch of options.feedbackText) textPx += ch.charCodeAt(0) > 127 ? 12 : 7.2
      const variantExtra = variant === 'standard' ? 76 : variant === 'telemetry' ? 90 : 124
      const needed = Math.round((textPx + variantExtra) * scale)
      const feedbackCap = Math.min(
        options.availableWidth - 24,
        expandedInner,
        Math.round(440 * scale)
      )
      baseWidth = Math.max(baseWidth, Math.min(feedbackCap, needed))
    }
    if (options.runTask.stage === 'running') {
      const runningFloor =
        (variant === 'standard' ? 286 : variant === 'telemetry' ? 304 : 340) * scale
      baseWidth = Math.max(baseWidth, runningFloor)
    }
    if (options.chargeActive) {
      const chargeFloor = (variant === 'standard' ? 256 : 276) * scale
      baseWidth = Math.max(baseWidth, chargeFloor)
    }
    if (options.showPackStrip) {
      baseWidth = Math.max(baseWidth, 392 * scale)
    }
    let transientFloor = 0
    if (options.showQuickOcr || options.capsuleStatus.kind === 'quick-ocr') {
      transientFloor = computeTransientCapsuleFloor({
        variant,
        scale,
        expandedInnerWidth: expandedInner,
        restingWidth,
        kind: 'quick-ocr'
      })
    } else if (options.capsuleStatus.kind === 'feedback') {
      transientFloor = computeTransientCapsuleFloor({
        variant,
        scale,
        expandedInnerWidth: expandedInner,
        restingWidth,
        kind: 'feedback'
      })
    } else if (options.capsuleStatus.kind === 'working') {
      transientFloor = computeTransientCapsuleFloor({
        variant,
        scale,
        expandedInnerWidth: expandedInner,
        restingWidth,
        kind: 'working'
      })
    }
    const livingReserve = livingEnabled && !isQuickOcr ? 20 * scale : 0
    const capMax = Math.min(
      options.availableWidth - 24,
      Math.max(expandedInner, Math.round(580 * scale))
    )
    return ceilEvenPx(
      Math.min(
        capMax,
        Math.max(
          menuFloor,
          transientFloor,
          Math.round(baseWidth + badgeExtra + centerExtra + livingReserve)
        )
      )
    )
  }, [
    expandedWidth,
    options.expanded,
    options.tucked,
    tuckedWidth,
    options.showOrcaAccountRing,
    scale,
    options.showQuickOcr,
    options.showQuickCode,
    options.capsuleBadges,
    options.isContextMenuOpen,
    options.orcaQuickCardOpen,
    options.orcaAccountCardOpen,
    wingCompensation.totalExtraWidthPx,
    ui.showSystemBay,
    variant,
    options.availableWidth,
    livingEnabled,
    options.capsuleStatus.kind,
    options.livingReceipt,
    options.questionCapsulePrompt,
    options.activePulseBanner,
    options.telemetryReadout,
    options.telemetryPrefs,
    options.telemetryStyle,
    options.livingState,
    options.feedbackText,
    options.runTask.stage,
    options.chargeActive,
    options.showPackStrip
  ])

  useEffect(() => {
    if (!options.expanded && !options.tucked && ui.showSystemBay !== false) {
      lastRestingCapsuleWidthRef.current = 0
    } else if (
      !options.expanded &&
      !options.tucked &&
      (options.capsuleStatus.kind === 'telemetry' || options.capsuleStatus.kind === 'idle')
    ) {
      lastRestingCapsuleWidthRef.current = visibleWidth
    }
  }, [options.expanded, options.tucked, ui.showSystemBay, options.capsuleStatus.kind, visibleWidth])

  const maxExpandedHeight = Math.max(
    220,
    Math.min(MAX_EXPANDED_PANEL_HEIGHT, window.screen.availHeight - 60)
  )

  const useUniformExpandedFrame =
    !options.blockingApproval &&
    !options.viewingOrcaActivity &&
    !options.viewingMail &&
    !options.ocrPanelOpen &&
    !(options.page === 'clipboard' && ui.detailId)

  const activeAttentionHeight =
    ui.wechatAttention && !options.blockingApproval ? options.attentionHeight : 0

  const activeSplitTopExpandedHeight = splitTopExpandedHeights[variant]
  const packStripHeightBudget = options.showPackStrip
    ? Math.max(PACK_STRIP_MIN_HEIGHT, Math.round(PACK_STRIP_MIN_HEIGHT * scale))
    : 0
  const collapsedContextMenuMinHeight =
    !options.expanded && !options.tucked && options.isContextMenuOpen
      ? COMPACT_CONTEXT_MENU_MIN_HEIGHT
      : 0
  const appContextMenuMinBodyHeight =
    options.expanded && !options.blockingApproval && options.isAppContextMenuOpen
      ? APP_CONTEXT_MENU_MIN_BODY_HEIGHT
      : 0

  const rawExpandedHeight = useMemo(() => {
    if (useUniformExpandedFrame) {
      return UNIFORM_EXPANDED_HEIGHT + activeAttentionHeight
    }
    const bodyHeight = Math.max(options.contentHeight, appContextMenuMinBodyHeight)
    const headerHeight = options.blockingApproval ? 0 : options.chromeHeight
    return 48 + headerHeight + activeAttentionHeight + bodyHeight
  }, [
    useUniformExpandedFrame,
    options.contentHeight,
    appContextMenuMinBodyHeight,
    options.blockingApproval,
    options.chromeHeight,
    activeAttentionHeight
  ])

  const splitTopHeight = useMemo(() => {
    if (options.tucked) return Math.round(lineHeights[variant] * scale)
    if (options.expanded) {
      return options.blockingApproval
        ? roundEvenPx(compactHeights[variant] * scale)
        : activeSplitTopExpandedHeight
    }
    const orcaCardExtra = options.orcaAccountCardOpen ? 94 : 0
    const orcaQuickExtra = options.orcaQuickCardOpen ? 150 : 0
    const baseCompactH = Math.max(
      Math.round(compactHeights[variant] * scale),
      collapsedContextMenuMinHeight
    )
    return baseCompactH + Math.max(orcaCardExtra, orcaQuickExtra) + packStripHeightBudget
  }, [
    options.tucked,
    options.expanded,
    options.blockingApproval,
    options.orcaAccountCardOpen,
    options.orcaQuickCardOpen,
    variant,
    scale,
    activeSplitTopExpandedHeight,
    collapsedContextMenuMinHeight,
    packStripHeightBudget
  ])

  const splitCardWidth = expandedWidth - 24
  const rawSplitCardHeight = useMemo(() => {
    if (useUniformExpandedFrame) {
      return UNIFORM_SPLIT_CARD_HEIGHT + activeAttentionHeight
    }
    const bodyHeight = Math.max(options.contentHeight, appContextMenuMinBodyHeight)
    return 12 + 22 + activeAttentionHeight + bodyHeight
  }, [useUniformExpandedFrame, options.contentHeight, appContextMenuMinBodyHeight, activeAttentionHeight])

  const maxSplitCardHeight = Math.max(
    180,
    maxExpandedHeight - activeSplitTopExpandedHeight - SPLIT_GAP
  )
  const splitCardHeight = Math.round(Math.min(rawSplitCardHeight, maxSplitCardHeight))

  const needsOuterScroll =
    options.expanded &&
    !options.geometryMoving &&
    !pageSwitching &&
    (isSplit ? rawSplitCardHeight > maxSplitCardHeight : rawExpandedHeight > maxExpandedHeight)

  const visibleHeight = useMemo(() => {
    if (options.expanded) return Math.min(rawExpandedHeight, maxExpandedHeight)
    if (options.tucked) return lineHeights[variant] * scale
    const orcaCardExtra = options.orcaAccountCardOpen ? 94 : 0
    const orcaQuickExtra = options.orcaQuickCardOpen ? 150 : 0
    const baseCompactH = Math.max(
      compactHeights[variant] * scale,
      collapsedContextMenuMinHeight
    )
    return baseCompactH + Math.max(orcaCardExtra, orcaQuickExtra) + packStripHeightBudget
  }, [
    options.expanded,
    options.tucked,
    options.orcaAccountCardOpen,
    options.orcaQuickCardOpen,
    rawExpandedHeight,
    maxExpandedHeight,
    variant,
    scale,
    collapsedContextMenuMinHeight,
    packStripHeightBudget
  ])

  const topShellHeight = isSplit ? splitTopHeight : visibleHeight
  const topExpandRatio = options.tucked
    ? 0
    : Math.max(0, Math.min(1, (topShellHeight - 34) / 86))

  const cornerRadius = useMemo(() => {
    const base = options.expanded ? 14 : options.tucked ? 5 : 24
    return Math.min(base, visibleHeight / 2, visibleWidth / 2)
  }, [options.expanded, options.tucked, visibleHeight, visibleWidth])

  const topEarMetrics = useMemo(() => {
    if (isFloating) {
      return { earLeft: 0, earRight: 0, earHeight: 0, bottomCorner: cornerRadius }
    }
    return computeNotchEarMetrics(
      topShellHeight,
      variant,
      notchAnchor,
      topExpandRatio,
      options.tucked
    )
  }, [isFloating, cornerRadius, topShellHeight, variant, notchAnchor, topExpandRatio, options.tucked])

  const topShellWidth = useMemo(
    () =>
      computeTopShellWidth({
        shape: islandShape,
        anchor: notchAnchor,
        expanded: options.expanded,
        visibleWidth,
        earLeft: topEarMetrics.earLeft,
        earRight: topEarMetrics.earRight,
        availableWidth: options.availableWidth
      }),
    [
      islandShape,
      notchAnchor,
      options.expanded,
      visibleWidth,
      topEarMetrics.earLeft,
      topEarMetrics.earRight,
      options.availableWidth
    ]
  )

  const totalVisibleHeight = !isSplit
    ? visibleHeight
    : options.expanded
      ? splitTopHeight + SPLIT_GAP + splitCardHeight
      : splitTopHeight

  const topOrbitPath = useMemo(() => {
    if (isFloating || !options.orbitActive) return ''
    return buildNotchPath({
      width: topShellWidth,
      height: topShellHeight,
      variant,
      anchor: notchAnchor,
      expandRatio: topExpandRatio,
      line: options.tucked,
      earTension: resolveAutoEarTension({
        line: options.tucked,
        expanded: options.expanded,
        moving: options.geometryMoving || pageSwitching,
        expandRatio: topExpandRatio
      })
    }).strokePath
  }, [
    isFloating,
    options.orbitActive,
    topShellWidth,
    topShellHeight,
    variant,
    notchAnchor,
    topExpandRatio,
    options.tucked,
    options.expanded,
    options.geometryMoving,
    pageSwitching
  ])

  const topEdgeContourPath = useMemo(() => {
    if (isFloating || options.expanded || options.tucked) return ''
    return buildNotchPath({
      width: topShellWidth,
      height: topShellHeight,
      variant,
      anchor: notchAnchor,
      expandRatio: topExpandRatio,
      line: false,
      earTension: resolveAutoEarTension({
        line: false,
        expanded: false,
        moving: options.geometryMoving || pageSwitching,
        expandRatio: topExpandRatio
      })
    }).strokePath
  }, [
    isFloating,
    options.expanded,
    options.tucked,
    topShellWidth,
    topShellHeight,
    variant,
    notchAnchor,
    topExpandRatio,
    options.geometryMoving,
    pageSwitching
  ])

  const notchGlassStyle = useMemo<CSSProperties | undefined>(() => {
    if (!isNotch) return undefined
    const { earLeft, earRight, earHeight } = topEarMetrics
    const fadeTop = Math.max(0, Math.round(earHeight))
    const fadeEnd = fadeTop + 8
    const mask = `linear-gradient(to bottom, transparent 0px, transparent ${fadeTop}px, #000 ${fadeEnd}px)`
    return {
      left: `${earLeft}px`,
      right: 'auto',
      width: `calc(100% - ${earLeft + earRight}px)`,
      maskImage: mask,
      WebkitMaskImage: mask
    }
  }, [isNotch, topEarMetrics])

  const expandedOuterWidth = useMemo(() => {
    if (isFloating) return expandedWidth
    const sampleH = isSplit ? activeSplitTopExpandedHeight : 300
    const sampleRatio = isSplit ? Math.max(0, Math.min(1, (sampleH - 34) / 86)) : 1
    const maxEars = computeNotchEarMetrics(sampleH, variant, notchAnchor, sampleRatio, false)
    return Math.min(
      options.availableWidth,
      Math.ceil(expandedWidth + maxEars.earLeft + maxEars.earRight)
    )
  }, [isFloating, expandedWidth, isSplit, activeSplitTopExpandedHeight, variant, notchAnchor, options.availableWidth])

  const bounds = useMemo(() => {
    if (isFloating) {
      return {
        width: Math.max(
          140,
          ceilEvenPx(options.expanded ? expandedWidth : visibleWidth + (options.tucked ? 0 : 4))
        ),
        height: Math.max(
          14,
          Math.ceil(visibleHeight) + (options.expanded ? 16 : options.tucked ? 0 : 4)
        )
      }
    }
    const outerW = Math.max(topShellWidth, isSplit && options.expanded ? splitCardWidth : 0)
    return {
      width: Math.max(140, ceilEvenPx(outerW + (options.tucked ? 0 : 4))),
      height: Math.max(
        14,
        Math.ceil(totalVisibleHeight) + (options.expanded ? 14 : options.tucked ? 0 : 4)
      )
    }
  }, [
    isFloating,
    options.expanded,
    options.tucked,
    expandedWidth,
    visibleWidth,
    visibleHeight,
    topShellWidth,
    isSplit,
    splitCardWidth,
    totalVisibleHeight
  ])

  const computeDesktopStageSize = useCallback(
    (
      target: { width: number; height: number },
      currentHeight = 0,
      currentWidth = 0,
      preferExpandedFloor = options.expanded
    ): { width: number; height: number } => {
      const maxStageW = Math.max(140, Math.floor(Math.min(2400, options.availableWidth) / 2) * 2)
      const desiredW = Math.max(
        140,
        ceilEvenPx(expandedOuterWidth),
        ceilEvenPx(target.width),
        options.getDodgeStageMinWidth()
      )
      const width = Math.min(maxStageW, Math.max(ceilEvenPx(currentWidth), desiredW))
      const maxStageH = Math.min(
        1180,
        Math.max(DESKTOP_MIN_STAGE_HEIGHT, Math.ceil(maxExpandedHeight + 16))
      )
      const minH = preferExpandedFloor ? DESKTOP_MIN_STAGE_HEIGHT : 14
      const desiredH = Math.max(minH, Math.ceil(target.height) + (preferExpandedFloor ? 0 : 4))
      const height = Math.min(maxStageH, Math.max(currentHeight, desiredH))
      return { width, height }
    },
    [options.availableWidth, options.expanded, expandedOuterWidth, maxExpandedHeight, options.getDodgeStageMinWidth]
  )

  const initViewportSize = useCallback(() => {
    setViewportSize(computeDesktopStageSize(bounds))
  }, [computeDesktopStageSize, bounds])

  const viewportStyle = useMemo<CSSProperties>(
    () => ({
      width: `${viewportSize.width}px`,
      height: `${viewportSize.height}px`
    }),
    [viewportSize]
  )

  const rootStyle = useMemo<CSSProperties>(() => {
    const offsetPx = options.getEffectiveDodgeOffsetPx()
    const dodgeStyle: CSSProperties =
      offsetPx !== 0
        ? { transform: `translate3d(${offsetPx}px, 0, 0)`, willChange: 'transform, opacity' }
        : options.isDodgeVisualActive()
          ? { transform: 'translate3d(0px, 0, 0)', willChange: 'transform, opacity' }
          : {}
    return {
      width: `${bounds.width}px`,
      height: `${bounds.height}px`,
      '--content-width': `${expandedWidth - 24}px`,
      '--expanded-body-height': `${Math.max(200, Math.min(rawExpandedHeight, maxExpandedHeight) - 48)}px`,
      '--sb-bay-w': `${systemBayWidthFor(scale, isDeskTheme)}px`,
      '--sb-bay-scale': `${scale}`,
      '--capsule-height': `${compactHeights[variant] * scale}px`,
      '--ear-left': `${topEarMetrics.earLeft}px`,
      '--ear-right': `${topEarMetrics.earRight}px`,
      '--wing-pad-left': `${wingCompensation.padLeftPx}px`,
      '--wing-pad-right': `${wingCompensation.padRightPx}px`,
      '--split-gap': `${SPLIT_GAP}px`,
      '--split-card-height': `${splitCardHeight}px`,
      '--split-outer-width': `${Math.max(topShellWidth, options.expanded ? splitCardWidth : 0)}px`,
      '--split-expanded-outer-width': `${Math.max(topShellWidth, splitCardWidth)}px`,
      '--page-index': Math.max(
        0,
        sections.findIndex((section) => section.value === options.page)
      ),
      '--section-count': sections.length,
      ...dodgeStyle
    } as CSSProperties
  }, [
    bounds,
    expandedWidth,
    scale,
    variant,
    topEarMetrics,
    wingCompensation,
    splitCardHeight,
    topShellWidth,
    options.expanded,
    splitCardWidth,
    sections,
    options.page,
    options.getEffectiveDodgeOffsetPx,
    options.isDodgeVisualActive
  ])

  const pageSwitchDuration = useCallback(() => 170, [])

  const syncSelectedIndicator = useCallback(() => {
    requestAnimationFrame(() => {
      const nav = options.modeNavRef.current
      const selected = nav?.querySelector<HTMLElement>('button.selected')
      if (!nav || !selected) return
      if (selected.offsetLeft < nav.scrollLeft) nav.scrollLeft = selected.offsetLeft
      else if (selected.offsetLeft + selected.offsetWidth > nav.scrollLeft + nav.clientWidth) {
        nav.scrollLeft = selected.offsetLeft + selected.offsetWidth - nav.clientWidth
      }
    })
  }, [options.modeNavRef])

  useEffect(() => {
    syncSelectedIndicator()
  }, [
    options.page,
    options.expanded,
    variant,
    options.viewingMail,
    options.viewingOrcaActivity,
    scale,
    syncSelectedIndicator
  ])

  return {
    sections,
    islandShape,
    islandNavLayout,
    isFloating,
    isNotch,
    isSplit,
    isDockedTop,
    notchAnchor,
    pageSwitching,
    setPageSwitching,
    pageSwitchDuration,
    motionMode,
    expandMs,
    collapseMs,
    motionPreset,
    shellTransition,
    pillTransition,
    paneTransition,
    contentRevealTransition,
    contentHiddenPose,
    paneInitial,
    capsuleTextTransition,
    actionHoverPose,
    actionTapPose,
    tileTapPose,
    scale,
    expandedWidth,
    tuckedWidth,
    toolbarSignalCount,
    hasToolbarSignals,
    hasLongPackSignal,
    selectedSectionLabel,
    modeNavBudget,
    compactToolbarSignals,
    compactModeNavLabels,
    isTightPack,
    wingCompensation,
    visibleWidth,
    maxExpandedHeight,
    activeAttentionHeight,
    rawExpandedHeight,
    splitTopHeight,
    splitCardWidth,
    rawSplitCardHeight,
    maxSplitCardHeight,
    splitCardHeight,
    needsOuterScroll,
    visibleHeight,
    topShellHeight,
    topExpandRatio,
    cornerRadius,
    topEarMetrics,
    topShellWidth,
    totalVisibleHeight,
    topOrbitPath,
    topEdgeContourPath,
    notchGlassStyle,
    glassLightRadius,
    floatingShellRadius,
    expandedOuterWidth,
    bounds,
    computeDesktopStageSize,
    viewportSize,
    setViewportSize,
    initViewportSize,
    viewportStyle,
    rootStyle,
    syncSelectedIndicator
  }
}
