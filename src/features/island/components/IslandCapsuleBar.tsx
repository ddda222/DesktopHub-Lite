import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import GsapPresence from '@/components/GsapPresence'

import Icon from '@/components/Icon'
import type { MailNotice } from '@/features/mail/mail'
import type { TaskState } from '@/features/pack/useTaskRunner'
import {
  ensureSystemBayReady,
  toggleImeMode,
  useSystemBayStore
} from '@/features/systemBay/systemBayStore'
import type { OrcaAccountItem } from '@/lib/desktop/desktop'
import { useGsapPress } from '@/lib/gsapMotion'
import type { GsapPose, GsapTransitionSpec } from '@/lib/motionPresets'
import { toggleTrayDrawer, type CapsuleReceipt } from '@/store'
import CapsuleMorphGlyph from '../CapsuleMorphGlyph'
import OrcaAccountRing from '../OrcaAccountRing'
import TelemetryCapsuleReadout from '../TelemetryCapsuleReadout'
import type { IslandVariant } from '../motion/LiquidSkin'
import type { NotificationPulseItem } from '../notificationPulse'
import {
  fitTelemetryReadout,
  type TelemetryReadout,
  type TelemetryStyle
} from '../telemetryReadout'
import type { CapsuleBadgeItem, CapsuleStatusView } from '../composables/useCapsuleTelemetry'
import type { QuickImageOcrPayload } from '../composables/useIslandInteraction'
import type { ActiveSiteExitContext, LivingReceipt } from '../livingMotion'
import MorphIconSwap from './MorphIconSwap'
import OdometerText from './OdometerText'
import PeripheralBatteryChip from './PeripheralBatteryChip'

export interface IslandCapsuleBarProps {
  expanded: boolean
  /** 正在从展开态收起至胶囊态途中（用于暂隐右侧系统舱避免过渡帧被裁切） */
  closingFromExpanded?: boolean
  revealed: boolean
  telemetry: boolean
  variant: IslandVariant
  motionReduced: boolean
  /** 胶囊瞬态回执（普通/成功 1600ms，错误 2800ms），供收起态区分布局与信息图标描边动画 */
  capsuleReceipt?: CapsuleReceipt | null
  /** 展开态顶部内联回执激活时隐去抓手横线，避免重叠 */
  hasExpandedReceipt?: boolean
  isNoticeStatus: boolean
  capsuleStatus: CapsuleStatusView
  blockingApprovalTitle: string | null
  /** 收起态常驻时钟文本（HH:mm），与遥测及外设微电槽并排常驻，仅被瞬态高优回执临时替换 */
  clockText?: string
  /** 一体式系统舱：收起态右侧接出固定宽度系统舱（中英印章 / 托盘 / 通知铃铛） */
  systemBay?: boolean
  telemetryReadout: TelemetryReadout | null
  telemetryStyle: TelemetryStyle
  questionPromptCount: number
  activePulseBanner: NotificationPulseItem | null
  silentPulseBadge: NotificationPulseItem | null
  runTaskStage: TaskState['stage']
  runProgress: number | null
  runPercentText: string
  showOrcaAccountRing: boolean
  orcaAccountCardOpen: boolean
  activeOrcaAccount: OrcaAccountItem | null
  standbyOrcaAccount: OrcaAccountItem | null
  switchingOrcaAccountId: string | null
  capsuleBadges: CapsuleBadgeItem[]
  showQuickOcr: boolean
  quickOcrClip: QuickImageOcrPayload | null
  showQuickCode: boolean
  quickMailCode: MailNotice | null
  copyingQuickCode: boolean
  pillTransition: GsapTransitionSpec
  actionTapPose?: GsapPose
  /** 同步绑定胶囊文本容器 DOM 引用，供宽度与文本切场动画使用。 */
  bindCapsuleTextEl: (el: HTMLElement | null) => void
  /** 同步绑定胶囊状态标签 DOM 引用，供 ScrambleText 动效使用。 */
  bindCapsuleStatusLabelEl: (el: HTMLElement | null) => void
  /** 同步绑定验证码文本 DOM 引用，供 ScrambleText 动效使用。 */
  bindQuickCodeTextEl: (el: HTMLElement | null) => void
  /** 四维日常生命感：收起态原地瞬态微回执（音量/复制/分流/任务完成/外设） */
  livingReceipt?: LivingReceipt | null
  /** 当前收起态锁定的胶囊逻辑宽度（用于窄胶囊内自适应隐藏辅助标签防溢出） */
  capsuleWidth?: number
  /** 音量条是否正在被用户 1:1 拖拽（拖拽期间暂停底缘静默倒计时微线） */
  volumeDragging?: boolean
  /** 音量条弹簧填充值 0..100 */
  volumeFillPercent?: number
  /** 音量等宽滚轮显示字符串（如 64%） */
  volumePercentText?: string
  /** 主胶囊内紧凑眨眼 Orca 小机器人图标（点击展开任务速览微卡） */
  showInlineOrcaBot?: boolean
  /** Orca 任务速览微卡当前是否展开 */
  orcaQuickCardOpen?: boolean
  orcaWaiting?: boolean
  orcaCount?: number
  /** 浏览器重点站点出口标签（联动 FlClash 分流） */
  showSiteExitChip?: boolean
  activeSiteExit?: ActiveSiteExitContext | null
  /** 主胶囊内紧凑 4 柱音频声波小图标 */
  showInlineAudioEqualizer?: boolean
  audioMuted?: boolean
  eqScales?: readonly [number, number, number, number]
  /** 收起常态下岛内紧凑微信翠绿 wx 待关注微图标按钮 */
  showInlineWechatAttention?: boolean

  onBeginWindowDrag: (event: ReactPointerEvent<HTMLElement>) => void
  onActivateCapsule: (event: MouseEvent) => void
  onOrcaRingHoverEnter: () => void
  onOrcaRingHoverLeave: () => void
  onToggleOrcaAccountCard: () => void
  onFocusOrcaFromBadge: () => void
  onPulseBadgeAction: () => void
  onQuickOcrHoverEnter: () => void
  onQuickOcrHoverLeave: () => void
  onTriggerQuickImageOcr: () => void
  onTriggerQuickImagePin: () => void
  onClearQuickOcr: () => void
  onCopyQuickMailCode: () => void
  onVolumeTrackPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
  onVolumeTrackPointerMove: (event: ReactPointerEvent<HTMLElement>) => void
  onVolumeTrackPointerUp: (event: ReactPointerEvent<HTMLElement>) => void
  onToggleAudioMute: () => void
  onCycleSiteExit: () => void
  onOpenOrcaQuickCard: () => void
  onOpenWechat: () => void
  onSystemBayHoverEnter: () => void
  onSystemBayHoverLeave: () => void
}

interface PressBtnProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tapPose?: GsapPose
}

function PressButton({ tapPose, children, ...rest }: PressBtnProps) {
  const ref = useRef<HTMLButtonElement | null>(null)
  useGsapPress(ref, tapPose)
  return (
    <button ref={ref} {...rest}>
      {children}
    </button>
  )
}

export default function IslandCapsuleBar(props: IslandCapsuleBarProps) {
  const {
    expanded,
    closingFromExpanded = false,
    revealed,
    telemetry,
    variant,
    motionReduced,
    capsuleReceipt,
    hasExpandedReceipt,
    isNoticeStatus,
    capsuleStatus,
    blockingApprovalTitle,
    clockText,
    systemBay,
    telemetryReadout,
    telemetryStyle,
    questionPromptCount,
    activePulseBanner,
    runTaskStage,
    runProgress,
    runPercentText,
    showOrcaAccountRing,
    orcaAccountCardOpen,
    activeOrcaAccount,
    standbyOrcaAccount,
    switchingOrcaAccountId,
    capsuleBadges,
    showQuickOcr,
    quickOcrClip,
    showQuickCode,
    quickMailCode,
    copyingQuickCode,
    pillTransition,
    actionTapPose,
    bindCapsuleTextEl,
    bindCapsuleStatusLabelEl,
    bindQuickCodeTextEl,
    livingReceipt,
    capsuleWidth,
    volumeDragging,
    volumeFillPercent,
    volumePercentText,
    showInlineOrcaBot,
    orcaQuickCardOpen,
    orcaWaiting,
    orcaCount,
    showSiteExitChip,
    activeSiteExit,
    showInlineAudioEqualizer,
    audioMuted,
    eqScales,
    showInlineWechatAttention,
    onBeginWindowDrag,
    onActivateCapsule,
    onOrcaRingHoverEnter,
    onOrcaRingHoverLeave,
    onToggleOrcaAccountCard,
    onFocusOrcaFromBadge,
    onPulseBadgeAction,
    onQuickOcrHoverEnter,
    onQuickOcrHoverLeave,
    onTriggerQuickImageOcr,
    onTriggerQuickImagePin,
    onClearQuickOcr,
    onCopyQuickMailCode,
    onVolumeTrackPointerDown,
    onVolumeTrackPointerMove,
    onVolumeTrackPointerUp,
    onToggleAudioMute,
    onCycleSiteExit,
    onOpenOrcaQuickCard,
    onOpenWechat,
    onSystemBayHoverEnter,
    onSystemBayHoverLeave
  } = props

  const imeZh = useSystemBayStore((s) => s.ime.zh)
  const unread = useSystemBayStore((s) => s.unread)
  const bellPulse = useSystemBayStore((s) => s.bellPulse)

  const [bellPulseOn, setBellPulseOn] = useState(false)
  const bayHoveredRef = useRef(false)
  const clockHoveredRef = useRef(false)
  const emittedBayHoverRef = useRef(false)
  const bellPulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevBellPulseRef = useRef(bellPulse)

  const callbacksRef = useRef({ onSystemBayHoverEnter, onSystemBayHoverLeave })
  callbacksRef.current = { onSystemBayHoverEnter, onSystemBayHoverLeave }

  const systemBayVisible = Boolean(systemBay && !expanded)

  /** 统一管理右侧系统舱与左侧时钟的悬停隔离，确保卸载或状态切换时绝不残留 hoveringQuickAction = true。 */
  const syncSystemBayHover = useCallback(
    (visibleOverride?: boolean) => {
      const vis = visibleOverride ?? systemBayVisible
      const active = vis && (bayHoveredRef.current || clockHoveredRef.current)
      if (active === emittedBayHoverRef.current) return
      emittedBayHoverRef.current = active
      if (active) callbacksRef.current.onSystemBayHoverEnter()
      else callbacksRef.current.onSystemBayHoverLeave()
    },
    [systemBayVisible]
  )

  const onBayPointerEnter = useCallback(() => {
    bayHoveredRef.current = true
    syncSystemBayHover()
  }, [syncSystemBayHover])

  const onBayPointerLeave = useCallback(() => {
    bayHoveredRef.current = false
    syncSystemBayHover()
  }, [syncSystemBayHover])

  const onClockPointerEnter = useCallback(
    (event: ReactPointerEvent<HTMLSpanElement>) => {
      event.stopPropagation()
      if (!systemBay) return
      clockHoveredRef.current = true
      syncSystemBayHover()
    },
    [systemBay, syncSystemBayHover]
  )

  const onClockPointerLeave = useCallback(
    (event: ReactPointerEvent<HTMLSpanElement>) => {
      event.stopPropagation()
      clockHoveredRef.current = false
      syncSystemBayHover()
    },
    [syncSystemBayHover]
  )

  const onClockPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLSpanElement>) => {
      if (!systemBay) return
      event.stopPropagation()
    },
    [systemBay]
  )

  const onClockClick = useCallback(
    (event: ReactMouseEvent<HTMLSpanElement>) => {
      if (!systemBay) return
      event.stopPropagation()
      void toggleTrayDrawer()
    },
    [systemBay]
  )

  /** 新通知到达时让铃铛轻摆一下（先复位再触发，确保连续通知也能重新摆动）。 */
  useEffect(() => {
    if (bellPulse === prevBellPulseRef.current) return
    prevBellPulseRef.current = bellPulse
    if (bellPulseTimerRef.current !== null) {
      clearTimeout(bellPulseTimerRef.current)
      bellPulseTimerRef.current = null
    }
    setBellPulseOn(false)
    const raf = requestAnimationFrame(() => {
      setBellPulseOn(true)
      bellPulseTimerRef.current = setTimeout(() => {
        setBellPulseOn(false)
        bellPulseTimerRef.current = null
      }, 700)
    })
    return () => cancelAnimationFrame(raf)
  }, [bellPulse])

  // 系统舱因主岛展开、细线态或设置关闭而卸载时主动复位悬停态
  useEffect(() => {
    if (!systemBayVisible) {
      bayHoveredRef.current = false
      clockHoveredRef.current = false
      syncSystemBayHover(false)
    }
  }, [systemBayVisible, syncSystemBayHover])

  useEffect(() => {
    void ensureSystemBayReady()
    return () => {
      if (bellPulseTimerRef.current !== null) {
        clearTimeout(bellPulseTimerRef.current)
        bellPulseTimerRef.current = null
      }
      bayHoveredRef.current = false
      clockHoveredRef.current = false
      syncSystemBayHover(false)
    }
  }, [syncSystemBayHover])

  const hasLivingReceipt = !expanded && Boolean(livingReceipt)
  const compactVolumeReceipt = (capsuleWidth ?? 280) < 252
  const showCopyPreview = (capsuleWidth ?? 280) >= 204
  const isWechatPulse =
    capsuleStatus.kind === 'pulse' && activePulseBanner?.source === 'wechat'

  /** 按当前主胶囊剩余逻辑宽整项裁剪遥测指标（绝不靠 overflow: hidden 把字符从中间腰斩）。 */
  const fittedTelemetryReadout = useMemo<TelemetryReadout | null>(() => {
    const raw = telemetryReadout
    if (!raw) return null
    if (expanded) return raw
    const periphCount = capsuleBadges.filter((b) => Boolean(b.peripheral)).length
    const otherCount = capsuleBadges.length - periphCount
    const hasSiteChip = Boolean(showSiteExitChip && activeSiteExit)
    const compactBarHidden = Boolean(systemBay && periphCount > 0 && hasSiteChip)
    return fitTelemetryReadout(raw, {
      capsuleWidth,
      variant,
      styleMode: telemetryStyle,
      compactBarHidden,
      hasSystemBay: Boolean(systemBay),
      hasClock: Boolean(clockText),
      hasEq: Boolean(showInlineAudioEqualizer),
      hasWechat: Boolean(showInlineWechatAttention),
      hasOrcaBot: Boolean(showInlineOrcaBot),
      hasSiteChip,
      siteChipDomainLen: activeSiteExit?.domain?.length ?? 0,
      siteChipTargetLen: activeSiteExit?.currentTarget?.length ?? 0,
      hasOrcaRing: Boolean(showOrcaAccountRing),
      peripheralBadgeCount: periphCount,
      otherBadgeCount: otherCount
    })
  }, [
    telemetryReadout,
    expanded,
    capsuleBadges,
    showSiteExitChip,
    activeSiteExit,
    systemBay,
    capsuleWidth,
    variant,
    telemetryStyle,
    clockText,
    showInlineAudioEqualizer,
    showInlineWechatAttention,
    showInlineOrcaBot,
    showOrcaAccountRing
  ])

  const livingTimerKey = useMemo(() => {
    if (!livingReceipt) return 'none'
    if (livingReceipt.kind === 'volume') {
      return `vol-${livingReceipt.muted ? 'm' : livingReceipt.volume}`
    }
    return livingReceipt.key
  }, [livingReceipt])

  /**
   * 右键/中键按下时不让左半胶囊抢到焦点：避免触发右键菜单时 `.capsule` 留下被系统舱分隔线截断的粗焦点框；
   * 键盘 Tab 仍保留原生 `:focus-visible` 焦点环。
   */
  const onCapsuleMouseDown = useCallback((event: ReactMouseEvent<HTMLButtonElement>) => {
    if (event.button === 0) return
    event.preventDefault()
    event.currentTarget.blur()
  }, [])

  const onCapsuleContextMenu = useCallback((event: ReactMouseEvent<HTMLButtonElement>) => {
    const el = event.currentTarget
    if (typeof document !== 'undefined' && document.activeElement === el) el.blur()
  }, [])

  const barClassName = [
    'capsule-bar',
    showQuickOcr || showQuickCode ? 'has-quick-code' : '',
    expanded && hasExpandedReceipt ? 'has-expanded-receipt' : '',
    systemBayVisible ? 'has-system-bay' : ''
  ]
    .filter(Boolean)
    .join(' ')

  const capsuleClassName = [
    'capsule',
    'edge-theme-light',
    !expanded && isNoticeStatus ? 'has-feedback' : ''
  ]
    .filter(Boolean)
    .join(' ')

  const capsuleTextClassName = [
    'capsule-text',
    !expanded && (isNoticeStatus || Boolean(livingReceipt)) ? 'feedback' : '',
    !expanded &&
    (capsuleStatus.kind === 'quick-ocr' ||
      capsuleStatus.kind === 'feedback' ||
      Boolean(livingReceipt))
      ? 'is-transient'
      : '',
    !expanded && Boolean(livingReceipt) ? 'is-copy-locked' : ''
  ]
    .filter(Boolean)
    .join(' ')

  const restingLayerClassName = [
    'capsule-resting-layer',
    hasLivingReceipt ? 'is-recessed' : '',
    motionReduced ? 'is-reduced' : '',
    showQuickOcr || showQuickCode ? 'is-quick-code' : ''
  ]
    .filter(Boolean)
    .join(' ')

  const labelClassName = [
    'capsule-label',
    capsuleStatus.kind === 'telemetry' ? 'is-telemetry' : '',
    capsuleStatus.kind === 'pulse' ? 'is-pulse' : '',
    capsuleStatus.kind === 'question' ? 'is-question' : ''
  ]
    .filter(Boolean)
    .join(' ')

  const orcaRingTitle = `Orca 账号：${activeOrcaAccount?.email || '托管账号'}${
    activeOrcaAccount?.quota.fiveHourPercent != null
      ? ` · 5h 剩 ${Math.max(0, Math.round(100 - activeOrcaAccount.quota.fiveHourPercent))}%`
      : ''
  }${
    activeOrcaAccount?.quota.sevenDayPercent != null
      ? ` · 7d 剩 ${Math.max(0, Math.round(100 - activeOrcaAccount.quota.sevenDayPercent))}%`
      : ''
  }（点击或悬停快速切号）`

  const depthInitial = motionReduced
    ? { opacity: 0 }
    : { opacity: 0, y: 8, scale: 0.96, filter: 'blur(5px)' }
  const depthAnimate = motionReduced
    ? { opacity: 1 }
    : { opacity: 1, y: 0, scale: 1, filter: 'blur(0px)' }
  const depthExit = motionReduced
    ? { opacity: 0 }
    : { opacity: 0, y: -6, scale: 0.97, filter: 'blur(4px)' }
  const depthTransition: GsapTransitionSpec = motionReduced
    ? { duration: 0.14, ease: 'power1.out' }
    : { duration: 0.26, ease: 'power3.out' }

  const activeEqScales = eqScales ?? ([0.35, 0.72, 0.54, 0.42] as const)

  return (
    <div className={`${barClassName} relative`}>
      <button
        className={capsuleClassName}
        type="button"
        aria-expanded={expanded}
        title={
          expanded || capsuleStatus.kind === 'telemetry'
            ? undefined
            : capsuleStatus.tooltip || undefined
        }
        aria-label={
          blockingApprovalTitle !== null
            ? blockingApprovalTitle
            : `${capsuleStatus.ariaText || capsuleStatus.text}，${expanded ? '收起面板' : '展开面板'}`
        }
        inert={!revealed}
        aria-description="按住拖动位置，单击展开或收起"
        onPointerDown={(e) => {
          e.stopPropagation()
          onBeginWindowDrag(e)
        }}
        onMouseDown={onCapsuleMouseDown}
        onContextMenu={onCapsuleContextMenu}
        onClick={(e) => onActivateCapsule(e.nativeEvent)}
      >
        {/* 瞬态回执入场柔和掠光微扫 */}
        {hasLivingReceipt && revealed && !motionReduced && livingReceipt && (
          <span
            key={`sheen-${livingReceipt.key}`}
            className="living-receipt-sheen pointer-events-none absolute inset-0 z-[1] overflow-hidden rounded-[inherit]"
            aria-hidden="true"
          />
        )}

        {/* 瞬态回执底缘 1.5px 极细静默倒计时微线 */}
        {hasLivingReceipt && revealed && livingReceipt && (
          <span
            key={`timer-${livingTimerKey}`}
            className={`living-receipt-timer kind-${livingReceipt.kind}${
              volumeDragging ? ' is-paused' : ''
            }${motionReduced ? ' is-reduced' : ''}`}
            aria-hidden="true"
          >
            <span
              className="living-receipt-timer-fill block h-full origin-left bg-accent"
              style={
                {
                  '--receipt-dur': `${Math.max(400, livingReceipt.durationMs ?? 1600)}ms`
                } as CSSProperties
              }
            />
          </span>
        )}

        <span ref={bindCapsuleTextEl} className={capsuleTextClassName} aria-hidden="true">
          {/* 同槽双层重叠景深舞台（grid-area: 1 / 1） */}
          <span
            className={`capsule-depth-stage relative flex min-w-0 flex-1 items-center justify-center${hasLivingReceipt ? ' has-living-receipt' : ''}`}
          >
            {/* 第 1 层：常驻日常层 */}
            <span className={restingLayerClassName} aria-hidden={hasLivingReceipt}>
              {/* 主胶囊内紧凑 4 柱动态声波图标 */}
              <GsapPresence
                initial={motionReduced ? false : { opacity: 0, scale: 0.72 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={motionReduced ? { opacity: 0 } : { opacity: 0, scale: 0.72 }}
                transition={pillTransition}
              >
                {!expanded && showInlineAudioEqualizer ? (
                  <button
                    key="inline-audio-eq"
                    type="button"
                    className={`living-inline-eq-btn${audioMuted ? ' is-muted' : ''}`}
                    title={
                      audioMuted ? '已静音 · 点击恢复系统声音' : '正在播放音频 · 点击快速静音'
                    }
                    aria-label={audioMuted ? '恢复系统音量' : '快速静音'}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation()
                      onToggleAudioMute()
                    }}
                  >
                    <span
                      className={`living-inline-eq${audioMuted ? ' is-muted' : ''}`}
                      aria-hidden="true"
                    >
                      {activeEqScales.map((sc, idx) => (
                        <span
                          key={idx}
                          className="living-inline-eq-col"
                          style={{ transform: `scaleY(${sc.toFixed(3)})` }}
                        />
                      ))}
                    </span>
                  </button>
                ) : null}
              </GsapPresence>

              {telemetry && !expanded && (
                <span className={`telemetry-led ${capsuleStatus.kind}`} />
              )}

              <span className={labelClassName}>
                {capsuleStatus.kind === 'telemetry' && fittedTelemetryReadout ? (
                  <>
                    {clockText && (
                      <span
                        className={`capsule-pinned-clock tnum${
                          systemBay ? ' is-clickable' : ''
                        }`}
                        onPointerDown={onClockPointerDown}
                        onPointerEnter={onClockPointerEnter}
                        onPointerLeave={onClockPointerLeave}
                        onClick={onClockClick}
                      >
                        {clockText}
                      </span>
                    )}
                    {clockText && (fittedTelemetryReadout.segments?.length ?? 0) > 0 && (
                      <span className="capsule-clock-sep" aria-hidden="true" />
                    )}
                    {(fittedTelemetryReadout.segments?.length ?? 0) > 0 && (
                      <TelemetryCapsuleReadout
                        readout={fittedTelemetryReadout}
                        styleMode={telemetryStyle}
                        reduced={motionReduced}
                      />
                    )}
                  </>
                ) : capsuleStatus.kind === 'question' && capsuleStatus.projectName ? (
                  <>
                    <CapsuleMorphGlyph kind="question" reduced={motionReduced} />
                    <span
                      className={`capsule-prompt-dot${motionReduced ? ' is-reduced' : ''}`}
                      aria-hidden="true"
                    />
                    <strong className="capsule-project-name max-w-[120px] truncate font-semibold text-ink">
                      {capsuleStatus.projectName}
                    </strong>
                    <span className="capsule-sep" aria-hidden="true">
                      ·
                    </span>
                    <span className="capsule-prompt-tail">
                      等待回答 · {questionPromptCount}
                    </span>
                  </>
                ) : capsuleStatus.kind === 'pulse' && capsuleStatus.projectName ? (
                  <>
                    <CapsuleMorphGlyph
                      kind="pulse"
                      error={activePulseBanner?.tone === 'warning'}
                      reduced={motionReduced}
                    />
                    <strong className="capsule-project-name max-w-[120px] truncate font-semibold text-ink">
                      {capsuleStatus.projectName}
                    </strong>
                    <span className="capsule-sep" aria-hidden="true">
                      ·
                    </span>
                    <span
                      className={`capsule-pulse-status${
                        activePulseBanner?.tone === 'warning' ? ' is-warn' : ''
                      }`}
                    >
                      {capsuleStatus.statusLabel || '已完成'}
                    </span>
                    {capsuleStatus.oneLineSummary && (
                      <>
                        <span className="capsule-sep" aria-hidden="true">
                          ·
                        </span>
                        <span className="capsule-pulse-summary">
                          {capsuleStatus.oneLineSummary}
                        </span>
                      </>
                    )}
                  </>
                ) : (
                  <>
                    {isWechatPulse ? (
                      <span
                        className="capsule-wechat-pulse-glyph"
                        data-pulse-icon="wechat"
                        aria-hidden="true"
                      >
                        <Icon name="wechat" size={14} stroke={1.75} />
                      </span>
                    ) : capsuleStatus.kind === 'feedback' &&
                      capsuleReceipt?.kind === 'info' &&
                      capsuleReceipt.text === capsuleStatus.text ? (
                      <svg
                        className={`capsule-receipt-info-svg${
                          motionReduced ? ' is-reduced' : ''
                        }`}
                        width="15"
                        height="15"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <circle className="receipt-info-ring" cx="12" cy="12" r="9.2" />
                        <path className="receipt-info-stem" d="M12 11.2 V16" />
                        <circle cx="12" cy="8" r="1" fill="currentColor" stroke="none" />
                      </svg>
                    ) : capsuleStatus.kind !== 'idle' ? (
                      <CapsuleMorphGlyph
                        kind={capsuleStatus.kind}
                        error={
                          capsuleStatus.kind === 'feedback' && capsuleStatus.icon === 'info'
                        }
                        progress={runTaskStage === 'running' ? runProgress : null}
                        reduced={motionReduced}
                      />
                    ) : null}

                    {clockText && capsuleStatus.kind === 'idle' && (
                      <>
                        <span
                          className={`capsule-pinned-clock tnum${
                            systemBay ? ' is-clickable' : ''
                          }`}
                          onPointerDown={onClockPointerDown}
                          onPointerEnter={onClockPointerEnter}
                          onPointerLeave={onClockPointerLeave}
                          onClick={onClockClick}
                        >
                          {clockText}
                        </span>
                        <span className="capsule-clock-sep" aria-hidden="true" />
                      </>
                    )}

                    <span ref={bindCapsuleStatusLabelEl} className="capsule-status-text truncate text-xs font-medium text-ink">
                      {systemBay && capsuleStatus.kind === 'idle' ? '就绪' : capsuleStatus.text}
                    </span>

                    {runTaskStage === 'running' && runPercentText && (
                      <span className="capsule-pct font-mono text-2xs font-semibold tabular-nums text-accent">{runPercentText}</span>
                    )}
                  </>
                )}
              </span>

              {/* 收起常态下岛内紧凑翠绿 wx 微信待关注微图标按钮 */}
              {!expanded && showInlineWechatAttention && (
                <button
                  type="button"
                  className={`living-inline-wechat-btn${motionReduced ? ' is-reduced' : ''}`}
                  title="微信有待关注提醒 · 点击切回微信查看"
                  aria-label="微信有待关注提醒，点击切回微信查看"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenWechat()
                  }}
                >
                  <span className="wechat-inline-core" aria-hidden="true">
                    <Icon name="wechat" size={13} stroke={1.75} />
                    <span className="wechat-pulse-ring" />
                  </span>
                </button>
              )}

              {/* 主胶囊内紧凑动态 Orca 小机器人图标 */}
              {!expanded && showInlineOrcaBot && (
                <button
                  type="button"
                  className={`living-inline-orca-btn${orcaWaiting ? ' is-waiting' : ''}${
                    orcaQuickCardOpen ? ' is-active' : ''
                  }`}
                  aria-expanded={Boolean(orcaQuickCardOpen)}
                  title={
                    orcaQuickCardOpen
                      ? 'Orca 任务速览已展开 · 再次点击收起'
                      : orcaWaiting
                        ? `Orca 等你拍板 (${orcaCount || 1}) · 点击展开任务速览`
                        : `Orca 正在后台运行 (${orcaCount || 1}) · 点击展开任务速览`
                  }
                  aria-label={
                    orcaQuickCardOpen
                      ? '收起 Orca 任务速览'
                      : orcaWaiting
                        ? 'Orca 等待确认，点击展开任务速览'
                        : 'Orca 后台运行中，点击展开任务速览'
                  }
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenOrcaQuickCard()
                  }}
                >
                  <MorphIconSwap
                    kind="bot"
                    waiting={orcaWaiting}
                    size={16}
                    bare
                    reduced={motionReduced}
                  />
                  <span
                    className={`orca-status-dot${orcaWaiting ? ' is-waiting' : ''}`}
                    aria-hidden="true"
                  />
                </button>
              )}

              {/* 浏览器重点站点出口轻标签 */}
              {!expanded && showSiteExitChip && activeSiteExit && (
                <button
                  type="button"
                  className="living-site-chip inline-flex h-[18px] flex-none items-center gap-1 rounded-full bg-[var(--capsule-chip-bg)] px-1.5 text-2xs text-ink-2 shadow-[var(--capsule-chip-shadow)] transition-colors hover:bg-[var(--glass-chip-hover-bg)] hover:text-ink"
                  title={`当前前台站点 ${activeSiteExit.domain} 出口：${activeSiteExit.currentTarget}（点击快捷切换出口）`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    onCycleSiteExit()
                  }}
                >
                  <span className="living-site-domain max-w-[78px] truncate font-medium text-ink">{activeSiteExit.domain}</span>
                  <span className="living-site-exit rounded bg-accent-weak px-1 font-mono text-[9px] font-semibold text-accent">{activeSiteExit.currentTarget}</span>
                </button>
              )}

              {/* Orca 双账号剩余额度直读徽章 */}
              {showOrcaAccountRing && (
                <span
                  className={`orca-ring-trigger${orcaAccountCardOpen ? ' is-open' : ''}`}
                  role="button"
                  tabIndex={-1}
                  title={orcaRingTitle}
                  onPointerDown={(e) => e.stopPropagation()}
                  onPointerEnter={(e) => {
                    e.stopPropagation()
                    onOrcaRingHoverEnter()
                  }}
                  onPointerLeave={(e) => {
                    e.stopPropagation()
                    onOrcaRingHoverLeave()
                  }}
                  onClick={(e) => {
                    e.stopPropagation()
                    onToggleOrcaAccountCard()
                  }}
                >
                  <OrcaAccountRing
                    primary={activeOrcaAccount}
                    secondary={standbyOrcaAccount}
                    switching={Boolean(switchingOrcaAccountId)}
                    active={orcaAccountCardOpen}
                    reduced={motionReduced}
                    showPercent
                  />
                </span>
              )}

              {/* 右侧副舱微徽标 */}
              {capsuleBadges.length > 0 && !expanded && (
                <span className="capsule-badges flex flex-none items-center gap-[6px]">
                  {capsuleBadges.map((badge) =>
                    badge.peripheral ? (
                      <PeripheralBatteryChip
                        key={badge.id}
                        kind={badge.peripheral.kind}
                        percent={badge.peripheral.percent}
                        charging={badge.peripheral.charging}
                        low={badge.peripheral.low}
                        title={badge.title}
                        reduced={motionReduced}
                      />
                    ) : (
                      <span
                        key={badge.id}
                        className={[
                          'capsule-badge',
                          badge.tone ? `tone-${badge.tone}` : '',
                          badge.action === 'focus-orca' || badge.action === 'pulse-badge'
                            ? 'is-clickable'
                            : '',
                          badge.compactIndicator ? 'is-orca-indicator' : '',
                          motionReduced ? 'is-reduced' : ''
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        title={badge.title}
                        aria-label={badge.ariaLabel || badge.title}
                        onPointerDown={
                          badge.action ? (e) => e.stopPropagation() : undefined
                        }
                        onClick={
                          badge.action === 'focus-orca'
                            ? (e) => {
                                e.stopPropagation()
                                onFocusOrcaFromBadge()
                              }
                            : badge.action === 'pulse-badge'
                              ? (e) => {
                                  e.stopPropagation()
                                  onPulseBadgeAction()
                                }
                              : undefined
                        }
                      >
                        {badge.compactIndicator ? (
                          <>
                            <span className="orca-indicator-core" aria-hidden="true">
                              <Icon name={badge.icon} size={12} />
                              <span className="orca-pulse-ring" />
                            </span>
                            {badge.count && badge.count > 1 && (
                              <span className="orca-indicator-count">
                                {badge.count > 99 ? '99+' : badge.count}
                              </span>
                            )}
                          </>
                        ) : (
                          <>
                            <Icon name={badge.icon} size={11} />
                            {badge.text}
                          </>
                        )}
                      </span>
                    )
                  )}
                </span>
              )}
            </span>

            {/* 第 2 层：瞬态回执层 */}
            <GsapPresence
              initial={depthInitial}
              animate={depthAnimate}
              exit={depthExit}
              transition={depthTransition}
            >
              {hasLivingReceipt && livingReceipt ? (
                <span
                  key={livingReceipt.key}
                  className={`capsule-receipt-layer kind-${livingReceipt.kind}${
                    motionReduced ? ' is-reduced' : ''
                  }`}
                >
                  <span className={`living-receipt-row kind-${livingReceipt.kind}`}>
                    {livingReceipt.kind === 'volume' ? (
                      <>
                        <MorphIconSwap
                          kind="speaker"
                          volume={livingReceipt.volume}
                          muted={livingReceipt.muted}
                          size={20}
                          reduced={motionReduced}
                        />
                        {!compactVolumeReceipt && (
                          <span className="living-receipt-main living-vol-label">
                            {livingReceipt.muted ? '已静音' : '系统音量'}
                          </span>
                        )}
                        <span
                          className="living-vol-track"
                          role="slider"
                          aria-label="系统音量调节"
                          aria-valuenow={livingReceipt.muted ? 0 : livingReceipt.volume}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          onPointerDown={(e) => {
                            e.stopPropagation()
                            onVolumeTrackPointerDown(e)
                          }}
                          onPointerMove={(e) => {
                            e.stopPropagation()
                            onVolumeTrackPointerMove(e)
                          }}
                          onPointerUp={(e) => {
                            e.stopPropagation()
                            onVolumeTrackPointerUp(e)
                          }}
                          onPointerCancel={(e) => {
                            e.stopPropagation()
                            onVolumeTrackPointerUp(e)
                          }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span
                            className={`living-vol-fill${
                              livingReceipt.muted ? ' is-muted' : ''
                            }`}
                            style={{
                              transform: `scaleX(${(
                                Math.max(
                                  0,
                                  Math.min(
                                    100,
                                    volumeFillPercent ??
                                      (livingReceipt.muted ? 0 : livingReceipt.volume)
                                  )
                                ) / 100
                              ).toFixed(4)})`
                            }}
                          />
                        </span>
                        <strong className="living-receipt-val">
                          <OdometerText
                            value={volumePercentText || '00%'}
                            reduced={motionReduced}
                          />
                        </strong>
                      </>
                    ) : livingReceipt.kind === 'copy' ? (
                      <>
                        <MorphIconSwap
                          kind="copy-done"
                          size={20}
                          reduced={motionReduced}
                        />
                        <span className="living-receipt-main">
                          {livingReceipt.isUrl
                            ? '已复制链接'
                            : `已复制 · ${livingReceipt.charCount} 字`}
                        </span>
                        {livingReceipt.preview && showCopyPreview && (
                          <span className="living-receipt-sub">
                            “{livingReceipt.preview}”
                          </span>
                        )}
                      </>
                    ) : livingReceipt.kind === 'route' ? (
                      <>
                        <MorphIconSwap kind="route" size={20} reduced={motionReduced} />
                        <span className="living-receipt-main">
                          {livingReceipt.domain} → {livingReceipt.target}
                        </span>
                        {livingReceipt.closedCount > 0 && (
                          <span className="living-receipt-sub">
                            重连 {livingReceipt.closedCount} 条
                          </span>
                        )}
                      </>
                    ) : livingReceipt.kind === 'done' ? (
                      <>
                        <MorphIconSwap
                          kind="task-done"
                          size={20}
                          reduced={motionReduced}
                        />
                        <span className="living-receipt-main">{livingReceipt.title}</span>
                        {livingReceipt.subtitle && (
                          <span className="living-receipt-sub">
                            {livingReceipt.subtitle}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <MorphIconSwap
                          kind="peripheral"
                          size={20}
                          reduced={motionReduced}
                        />
                        <span className="living-receipt-main">{livingReceipt.title}</span>
                        {livingReceipt.subtitle && (
                          <span className="living-receipt-sub">
                            {livingReceipt.subtitle}
                          </span>
                        )}
                      </>
                    )}
                  </span>
                </span>
              ) : null}
            </GsapPresence>
          </span>
        </span>
        {expanded ? (
          <span className="grip mx-auto h-[3px] w-[34px] rounded-full bg-ink-3/40" aria-hidden="true" />
        ) : null}
      </button>

      {/* 检测到新截图进入剪贴板时：收起态浮现一键识字/贴图按钮 */}
      <GsapPresence
        initial={motionReduced ? false : { opacity: 0, x: -4, scale: 0.94 }}
        animate={{ opacity: 1, x: 0, scale: 1 }}
        exit={motionReduced ? { opacity: 0 } : { opacity: 0, x: -4, scale: 0.94 }}
        transition={pillTransition}
      >
        {showQuickOcr && quickOcrClip ? (
          <div
            key="quick-ocr"
            className="capsule-ocr-actions"
            onPointerEnter={onQuickOcrHoverEnter}
            onPointerLeave={onQuickOcrHoverLeave}
          >
            <PressButton
              tapPose={actionTapPose}
              className="capsule-code-btn capsule-ocr-btn"
              type="button"
              title="识别刚刚截取的图片中的文字"
              onClick={(e) => {
                e.stopPropagation()
                onTriggerQuickImageOcr()
              }}
            >
              <Icon name="scan-text" size={11} />
              <span>识字</span>
            </PressButton>
            <PressButton
              tapPose={actionTapPose}
              className="capsule-code-btn capsule-ocr-btn capsule-pin-btn"
              type="button"
              title="将刚刚截取的图片贴在屏幕最前（Snipaste 置顶浮图）"
              onClick={(e) => {
                e.stopPropagation()
                onTriggerQuickImagePin()
              }}
            >
              <Icon name="pin" size={11} />
              <span>贴图</span>
            </PressButton>
            <PressButton
              tapPose={actionTapPose}
              className="capsule-ocr-dismiss"
              type="button"
              title="关闭提示"
              aria-label="关闭截图识字提示"
              onClick={(e) => {
                e.stopPropagation()
                onClearQuickOcr()
              }}
            >
              <Icon name="close" size={10} />
            </PressButton>
          </div>
        ) : null}
      </GsapPresence>

      {/* 检测到新邮件验证码时：收起态直接露出一键直拷按钮 */}
      <GsapPresence
        initial={motionReduced ? false : { opacity: 0, x: -4, scale: 0.94 }}
        animate={{ opacity: 1, x: 0, scale: 1 }}
        exit={motionReduced ? { opacity: 0 } : { opacity: 0, x: -4, scale: 0.94 }}
        transition={pillTransition}
      >
        {showQuickCode && quickMailCode ? (
          <PressButton
            key="quick-code"
            tapPose={actionTapPose}
            className="capsule-code-btn"
            type="button"
            disabled={copyingQuickCode}
            title={`一键复制来自 ${quickMailCode.sender || '邮件'} 的验证码`}
            onClick={(e) => {
              e.stopPropagation()
              onCopyQuickMailCode()
            }}
          >
            <Icon name="copy" size={11} />
            <span ref={bindQuickCodeTextEl}>{quickMailCode.code}</span>
          </PressButton>
        ) : null}
      </GsapPresence>

      {/* 一体式系统舱：收起态右侧固定宽度系统舱（1px 发丝线 + 中/英印章 + 托盘图标 + 通知铃铛） */}
      {systemBayVisible && (
        <>
          <span className={`sb-divider${closingFromExpanded ? ' is-recessing' : ''}`} aria-hidden="true" />
          <div
            className={`sb-bay${closingFromExpanded ? ' is-recessing' : ''}`}
            onPointerEnter={onBayPointerEnter}
            onPointerLeave={onBayPointerLeave}
          >
            <button
              type="button"
              className={`sb-ime${!imeZh ? ' is-en' : ''}`}
              aria-label={imeZh ? '输入法中文，点击切到英文' : '输入法英文，点击切到中文'}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                void toggleImeMode()
              }}
            >
              {imeZh ? '中' : '英'}
            </button>
            <button
              type="button"
              className="sb-tray"
              aria-label="打开系统托盘"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                void toggleTrayDrawer()
              }}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m7 11 5-5 5 5" />
                <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
              </svg>
            </button>
            <button
              type="button"
              className={`sb-bell${unread ? ' has-unread' : ''}${bellPulseOn ? ' pulse' : ''}`}
              aria-label="打开通知托盘"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                void toggleTrayDrawer()
              }}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M6.5 16.5h11c-.9-1.1-1.3-2.3-1.3-4.1 0-2.8-1.7-4.8-4.2-4.8s-4.2 2-4.2 4.8c0 1.8-.4 3-1.3 4.1Z" />
                <path d="M10 19a2.2 2.2 0 0 0 4 0" />
                <path d="M12 5.8V4.5" />
              </svg>
              <span className="sb-dot" aria-hidden="true" />
            </button>
          </div>
        </>
      )}
      {!expanded && !hasLivingReceipt ? (
        <span className="capsule-bottom-grip" aria-hidden="true" />
      ) : null}
    </div>
  )
}
