import {
  useCallback,
  useMemo,
  useRef,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import GsapPresence from '@/components/GsapPresence'

import Icon from '@/components/Icon'
import { RbCounter } from '@/components/rb'
import { parseClockParts } from '@/components/rb/rollingFormat'
import type { MailNotice } from '@/features/mail/mail'
import type { TaskState } from '@/features/pack/useTaskRunner'
import type { WeatherSnapshot } from '@/lib/desktop/desktop'
import { useGsapPress } from '@/lib/gsapMotion'
import type { IslandShape } from '@/lib/islandShapes'
import type { GsapPose, GsapTransitionSpec } from '@/lib/motionPresets'
import type { CapsuleReceipt } from '@/store'
import CapsuleMorphGlyph from '../CapsuleMorphGlyph'
import TelemetryCapsuleReadout from '../TelemetryCapsuleReadout'
import type { IslandVariant } from '../motion/LiquidSkin'
import type { NotificationPulseItem } from '../notificationPulse'
import {
  fitTelemetryReadout,
  planCollapsedCapsuleBudget,
  type TelemetryPrefs,
  type TelemetryReadout,
  type TelemetryStyle
} from '../telemetryReadout'
import { useTelemetryLiveReadout } from '../telemetryLiveStore'
import { formatTemperature } from '../weatherFormat'
import {
  openRoutingTrafficPanel,
  useActiveDownloadsStore
} from '@/features/routing/activeDownloadsStore'
import { formatCollapsedDownloadChip } from '@/features/routing/trafficChart'
import type { CapsuleBadgeItem, CapsuleStatusView } from '../composables/useCapsuleTelemetry'
import type { QuickImageOcrPayload } from '../composables/useIslandInteraction'
import type { LivingReceipt } from '../livingMotion'
import MorphIconSwap from './MorphIconSwap'
import OdometerText from './OdometerText'
import { PeripheralBatteryStrip } from './PeripheralBatteryChip'
import WeatherBadge from './WeatherBadge'

export interface IslandCapsuleBarProps {
  expanded: boolean
  revealed: boolean
  telemetry: boolean
  variant: IslandVariant
  /** 外壳形态（用于扣除 notch 耳翼安全内边距）。 */
  shape?: IslandShape
  /** 自定义主题收起态左右内边距（8–24px，仅 custom 主题显式配置时传入）。 */
  customCollapsedPaddingX?: number
  /** 自定义主题收起态各模块最小间距（4–24px，仅 custom 主题显式配置时传入）。 */
  customCollapsedGap?: number
  motionReduced: boolean
  /** 当前显示缩放系数（0.75..1.25），用于遥测宽度预算。 */
  scale?: number
  /** 胶囊瞬态回执（普通/成功 1600ms，错误 2800ms），供收起态区分布局与信息图标描边动画 */
  capsuleReceipt?: CapsuleReceipt | null
  /** 是否开启会议/录屏隐身模式 */
  hideFromCapture?: boolean
  isNoticeStatus: boolean
  capsuleStatus: CapsuleStatusView
  blockingApprovalTitle: string | null
  /** 收起态天气快照（为空或隐藏时不渲染） */
  weather?: WeatherSnapshot | null
  /** 收起态常驻时钟文本（HH:mm），与天气、遥测及外设微电槽并排常驻，仅被瞬态高优回执临时替换 */
  clockText?: string
  /** 遥测偏好：胶囊栏据此从实时遥测 Store 派生微读数（高频样本不经过根组件）。 */
  telemetryPrefs: TelemetryPrefs
  telemetryStyle: TelemetryStyle
  questionPromptCount: number
  activePulseBanner: NotificationPulseItem | null
  silentPulseBadge: NotificationPulseItem | null
  runTaskStage: TaskState['stage']
  runProgress: number | null
  runPercentText: string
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
  /** 收起常态下岛内紧凑微信翠绿 wx 待关注微图标按钮 */
  showInlineWechatAttention?: boolean
  /** 收起常态下普通新邮件提醒小图标按钮（无验证码） */
  showInlineMailAttention?: boolean
  ordinaryMailTooltip?: string

  onBeginWindowDrag: (event: ReactPointerEvent<HTMLElement>) => void
  onActivateCapsule: (event: MouseEvent) => void
  onFocusOrcaFromBadge: () => void
  onPulseBadgeAction: () => void
  onQuickOcrHoverEnter: (event?: ReactPointerEvent<HTMLElement>) => void
  onQuickOcrHoverLeave: (event?: ReactPointerEvent<HTMLElement>) => void
  onQuickActionHoverEnter?: (event?: ReactPointerEvent<HTMLElement>) => void
  onQuickActionHoverLeave?: (event?: ReactPointerEvent<HTMLElement>) => void
  onTriggerQuickImageOcr: () => void
  onTriggerQuickImagePin: () => void
  onClearQuickOcr: () => void
  onCopyQuickMailCode: () => void
  onDismissQuickMailCode?: () => void
  onAcknowledgeOrdinaryMail?: () => void
  onVolumeTrackPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
  onVolumeTrackPointerMove: (event: ReactPointerEvent<HTMLElement>) => void
  onVolumeTrackPointerUp: (event: ReactPointerEvent<HTMLElement>) => void
  onOpenOrcaQuickCard: () => void
  onOpenWechat: () => void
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

interface CapsuleInlineActionProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'onClick' | 'onKeyDown' | 'role'> {
  onActivate: () => void
}

/**
 * 胶囊主按钮内部的快捷动作。外层 .capsule 已是原生 <button>，HTML 禁止 button 嵌套 button，
 * 因此内层以 role="button" + tabIndex 承载，Enter / 空格与点击同样触发且不冒泡到外层胶囊。
 */
function CapsuleInlineAction({ onActivate, tabIndex = 0, ...rest }: CapsuleInlineActionProps) {
  return (
    <span
      role="button"
      tabIndex={tabIndex}
      {...rest}
      onClick={(e) => {
        e.stopPropagation()
        onActivate()
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) onActivate()
      }}
    />
  )
}

export default function IslandCapsuleBar(props: IslandCapsuleBarProps) {
  const {
    expanded,
    revealed,
    telemetry,
    variant,
    shape = 'floating',
    customCollapsedPaddingX,
    customCollapsedGap,
    motionReduced,
    scale = 1,
    capsuleReceipt,
    hideFromCapture = false,
    isNoticeStatus,
    capsuleStatus: baseCapsuleStatus,
    blockingApprovalTitle,
    weather,
    clockText,
    telemetryPrefs,
    telemetryStyle,
    questionPromptCount,
    activePulseBanner,
    runTaskStage,
    runProgress,
    runPercentText,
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
    volumeFillPercent,
    volumePercentText,
    showInlineOrcaBot,
    orcaQuickCardOpen,
    orcaWaiting,
    orcaCount,
    showInlineWechatAttention,
    showInlineMailAttention,
    ordinaryMailTooltip,
    onBeginWindowDrag,
    onActivateCapsule,
    onFocusOrcaFromBadge,
    onPulseBadgeAction,
    onQuickOcrHoverEnter,
    onQuickOcrHoverLeave,
    onQuickActionHoverEnter,
    onQuickActionHoverLeave,
    onTriggerQuickImageOcr,
    onTriggerQuickImagePin,
    onClearQuickOcr,
    onCopyQuickMailCode,
    onDismissQuickMailCode,
    onAcknowledgeOrdinaryMail,
    onVolumeTrackPointerDown,
    onVolumeTrackPointerMove,
    onVolumeTrackPointerUp,
    onOpenOrcaQuickCard,
    onOpenWechat
  } = props

  // 高频遥测样本只在胶囊栏内订阅派生，根组件仅提供 kind='telemetry' 的低频状态
  const telemetryReadout = useTelemetryLiveReadout(telemetryPrefs, telemetryStyle)
  const capsuleStatus = useMemo<CapsuleStatusView>(
    () =>
      baseCapsuleStatus.kind === 'telemetry' && telemetryReadout
        ? {
            ...baseCapsuleStatus,
            text: telemetryReadout.text,
            ariaText: telemetryReadout.ariaText,
            tooltip: telemetryReadout.tooltip
          }
        : baseCapsuleStatus,
    [baseCapsuleStatus, telemetryReadout]
  )

  const hasLivingReceipt = !expanded && Boolean(livingReceipt)
  // 收起态胶囊内容整体按 --capsule-scale 等比缩放：CSS 以逻辑宽（视觉宽 / scale）排版后再 transform 缩放，
  // 因此宽度预算与遥测估算统一换算到逻辑像素坐标系，保证 75%–125% 各缩放档排版余量一致。
  const capsuleScale = Number.isFinite(scale) && (scale ?? 0) > 0 ? (scale as number) : 1
  const logicalCapsuleWidth =
    typeof capsuleWidth === 'number' && capsuleWidth > 0 ? capsuleWidth / capsuleScale : capsuleWidth
  const compactVolumeReceipt = (logicalCapsuleWidth ?? 280) < 252
  const showCopyPreview = (logicalCapsuleWidth ?? 280) >= 204
  const isWechatPulse =
    capsuleStatus.kind === 'pulse' && activePulseBanner?.source === 'wechat'

  const peripheralBadges = useMemo(
    () => capsuleBadges.filter((b) => Boolean(b.peripheral)),
    [capsuleBadges]
  )
  const otherBadges = useMemo(
    () => capsuleBadges.filter((b) => !b.peripheral),
    [capsuleBadges]
  )
  const activeDownloads = useActiveDownloadsStore((s) => s.apps)
  const downloadChip = useMemo(
    () => (!expanded ? formatCollapsedDownloadChip(activeDownloads) : null),
    [expanded, activeDownloads]
  )
  const hasDownloadChip = Boolean(!expanded && downloadChip)

  const weatherTempText = weather ? formatTemperature(weather.temperatureC) : undefined
  const isThreeZone = !expanded && (capsuleStatus.kind === 'telemetry' || capsuleStatus.kind === 'idle')

  /** 统一三段式预算仲裁：精准扣减耳翼、天气、时钟、提醒图标、分流胶囊/下载芯片与外设电量，杜绝碰撞或越界。 */
  const capsuleBudget = useMemo(() => {
    const peripheralChargingFlags = peripheralBadges.map((b) => Boolean(b.peripheral?.charging))
    const otherBadgeWidths = otherBadges.map((b) => {
      if (b.compactIndicator) {
        const count = b.count ?? 0
        return count > 1 ? 28 + String(count > 99 ? '99+' : count).length * 7 : 26
      }
      let textPx = 0
      for (const ch of b.text) textPx += ch.charCodeAt(0) > 127 ? 11.5 : 6.8
      return Math.ceil(textPx + 34)
    })
    const compactBarHidden = Boolean(peripheralBadges.length > 0 && hasDownloadChip)
    return planCollapsedCapsuleBudget({
      capsuleWidth: logicalCapsuleWidth ?? 0,
      shape,
      collapsedPaddingX: customCollapsedPaddingX,
      collapsedGap: customCollapsedGap,
      variant,
      styleMode: telemetryStyle,
      compactBarHidden,
      segments:
        !expanded && capsuleStatus.kind === 'telemetry' ? telemetryReadout?.segments : undefined,
      hasWeather: Boolean(weather),
      weatherText: weatherTempText,
      hasMeetingMode: Boolean(!expanded && hideFromCapture),
      hasClock: Boolean(clockText),
      hasWechat: Boolean(!expanded && showInlineWechatAttention),
      hasMail: Boolean(!expanded && showInlineMailAttention),
      hasOrcaBot: Boolean(!expanded && showInlineOrcaBot),
      hasDownloadChip,
      peripheralChargingFlags,
      otherBadgeWidths
    })
  }, [
    expanded,
    peripheralBadges,
    otherBadges,
    hasDownloadChip,
    logicalCapsuleWidth,
    shape,
    customCollapsedPaddingX,
    customCollapsedGap,
    variant,
    telemetryStyle,
    capsuleStatus.kind,
    telemetryReadout,
    weather,
    weatherTempText,
    hideFromCapture,
    clockText,
    showInlineWechatAttention,
    showInlineMailAttention,
    showInlineOrcaBot
  ])

  const visiblePeripheralBadges = useMemo(
    () => peripheralBadges.slice(0, capsuleBudget.visiblePeripheralCount),
    [peripheralBadges, capsuleBudget.visiblePeripheralCount]
  )
  const visibleOtherBadges = useMemo(
    () => otherBadges.slice(0, capsuleBudget.visibleOtherBadgeCount),
    [otherBadges, capsuleBudget.visibleOtherBadgeCount]
  )
  const showBudgetedWechat = !expanded && showInlineWechatAttention && capsuleBudget.showWechat
  const showBudgetedMail = !expanded && showInlineMailAttention && capsuleBudget.showMail
  const showBudgetedOrcaBot = !expanded && showInlineOrcaBot && capsuleBudget.showOrcaBot
  const showBudgetedDownloadChip = !expanded && Boolean(downloadChip) && capsuleBudget.showDownloadChip
  const hasRightZone = Boolean(
    showBudgetedWechat ||
      showBudgetedMail ||
      showBudgetedOrcaBot ||
      showBudgetedDownloadChip ||
      visiblePeripheralBadges.length > 0 ||
      visibleOtherBadges.length > 0
  )

  /** 按预算仲裁结果执行遥测整项裁剪（保留完整 ariaText/tooltip，绝不半字腰斩或撞右侧图标）。 */
  const fittedTelemetryReadout = useMemo<TelemetryReadout | null>(() => {
    const raw = telemetryReadout
    if (!raw) return null
    if (expanded) return raw
    const compactBarHidden = Boolean(peripheralBadges.length > 0 && showBudgetedDownloadChip)
    return fitTelemetryReadout(raw, {
      capsuleWidth: logicalCapsuleWidth,
      shape,
      collapsedPaddingX: customCollapsedPaddingX,
      collapsedGap: customCollapsedGap,
      variant,
      styleMode: telemetryStyle,
      compactBarHidden,
      compactFit: capsuleBudget.telemetryCompact,
      hasWeather: Boolean(weather),
      weatherText: weatherTempText,
      hasMeetingMode: Boolean(!expanded && hideFromCapture),
      hasClock: Boolean(clockText),
      hasWechat: Boolean(showBudgetedWechat),
      hasMail: Boolean(showBudgetedMail),
      hasOrcaBot: Boolean(showBudgetedOrcaBot),
      hasDownloadChip: Boolean(showBudgetedDownloadChip),
      scale,
      peripheralBadgeCount: visiblePeripheralBadges.length,
      otherBadgeCount: visibleOtherBadges.length,
      maxVisibleOverride: capsuleBudget.visibleTelemetryCount
    })
  }, [
    telemetryReadout,
    expanded,
    peripheralBadges.length,
    logicalCapsuleWidth,
    shape,
    customCollapsedPaddingX,
    customCollapsedGap,
    variant,
    telemetryStyle,
    capsuleBudget.telemetryCompact,
    capsuleBudget.visibleTelemetryCount,
    weather,
    weatherTempText,
    hideFromCapture,
    clockText,
    showBudgetedWechat,
    showBudgetedMail,
    showBudgetedOrcaBot,
    showBudgetedDownloadChip,
    scale,
    visiblePeripheralBadges.length,
    visibleOtherBadges.length
  ])

  const hasCenterTelemetry =
    capsuleStatus.kind === 'telemetry' && (fittedTelemetryReadout?.segments?.length ?? 0) > 0
  const hasCenterContent = capsuleStatus.kind === 'idle' || hasCenterTelemetry

  /**
   * 右键/中键按下时不让胶囊抢到焦点，避免触发右键菜单时留下粗焦点框；
   * 键盘 Tab 仍保留原生 `:focus-visible` 焦点环。
   */
  const onCapsuleMouseDown = useCallback((event: ReactMouseEvent<HTMLButtonElement>) => {
    if (event.button === 0) return
    event.preventDefault()
    event.currentTarget.blur()
  }, [])

  const onCapsuleContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      if (!expanded) {
        event.preventDefault()
        event.stopPropagation()
      }
      const el = event.currentTarget
      if (typeof document !== 'undefined' && document.activeElement === el) el.blur()
    },
    [expanded]
  )

  const barClassName = [
    'capsule-bar',
    showQuickOcr || showQuickCode ? 'has-quick-code' : ''
  ]
    .filter(Boolean)
    .join(' ')

  const capsuleClassName = [
    'capsule',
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

  // 回执层盖住常驻层时（is-recessed），常驻层内的快捷动作退出 Tab 序列，与 aria-hidden 保持一致
  const restingTabIndex = hasLivingReceipt ? -1 : 0
  const restingLayerClassName = [
    'capsule-resting-layer',
    hasLivingReceipt ? 'is-recessed' : '',
    motionReduced ? 'is-reduced' : '',
    showQuickOcr || showQuickCode ? 'is-quick-code' : '',
    showQuickOcr ? 'is-quick-ocr' : '',
    isThreeZone ? 'is-three-zone' : '',
    isThreeZone && hasRightZone ? 'has-right-zone' : ''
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

  const depthInitial = motionReduced
    ? { opacity: 0 }
    : { opacity: 0, y: 5, scale: 0.97 }
  const depthAnimate = motionReduced
    ? { opacity: 1 }
    : { opacity: 1, y: 0, scale: 1 }
  const depthExit = motionReduced
    ? { opacity: 0 }
    : { opacity: 0, y: -4, scale: 0.98 }
  const depthTransition: GsapTransitionSpec = motionReduced
    ? { duration: 0.12, ease: 'power1.out' }
    : { duration: 0.18, ease: 'power3.out' }

  const peripheralStripItems = useMemo(
    () =>
      visiblePeripheralBadges
        .filter((badge) => Boolean(badge.peripheral))
        .map((badge) => ({
          id: badge.id,
          kind: badge.peripheral!.kind,
          percent: badge.peripheral!.percent,
          charging: badge.peripheral!.charging,
          low: badge.peripheral!.low,
          title: badge.title
        })),
    [visiblePeripheralBadges]
  )

  return (
    <div
      data-dhl-part="island-collapsed"
      data-expanded={expanded ? 'true' : 'false'}
      className={`${barClassName} relative`}
    >
      {/* 严格限制在安全内壁之内：先裁切安全框，再按逻辑宽排版后统一整体缩放，彻底杜绝按钮被挤出右耳翼 */}
      <div className="capsule-safe-frame">
        {!expanded && hideFromCapture && (
          <span
            className={`capsule-meeting-badge${motionReduced ? ' is-reduced' : ''}`}
            title="会议/录屏隐身中（共享屏幕不可见）"
            aria-label="会议模式已开启"
          >
            <Icon name="eye-off" size={8} stroke={2.1} />
          </span>
        )}
        <div className="capsule-scale-stage">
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
            <span ref={bindCapsuleTextEl} className={capsuleTextClassName}>
              {/* 同槽双层重叠景深舞台（grid-area: 1 / 1） */}
              <span
                className={`capsule-depth-stage relative flex min-w-0 flex-1 items-center justify-center${hasLivingReceipt ? ' has-living-receipt' : ''}`}
              >
                {/* 第 1 层：常驻日常层 */}
                <span className={restingLayerClassName} aria-hidden={hasLivingReceipt}>
                  {isThreeZone ? (
                    <>
                      {/* 左区：会议隐身微指示 + 今日天气 + 时钟（均匀分布下移除偏置竖线分隔） */}
                      <span className="capsule-zone-left" aria-hidden="true">
                        {telemetry && (
                          <span className={`telemetry-led ${capsuleStatus.kind}`} />
                        )}
                        {weather && <WeatherBadge snapshot={weather} />}
                        {clockText && (
                          <span className="capsule-pinned-clock tnum">
                            {(() => {
                              const parts = parseClockParts(clockText)
                              return parts ? (
                                <span className="inline-flex items-center justify-center gap-0">
                                  <RbCounter value={parts.hours} padTo={2} compact />
                                  <span>:</span>
                                  <RbCounter value={parts.minutes} padTo={2} compact />
                                </span>
                              ) : (
                                clockText
                              )
                            })()}
                          </span>
                        )}
                      </span>

                      {/* 中区：刚性固定槽宽的全量遥测微读数（绝不隐藏任何已启用项） */}
                      {hasCenterContent && (
                        <span className="capsule-zone-center" aria-hidden="true">
                          <span className={labelClassName}>
                            {hasCenterTelemetry && fittedTelemetryReadout ? (
                              <TelemetryCapsuleReadout
                                readout={fittedTelemetryReadout}
                                styleMode={telemetryStyle}
                                reduced={motionReduced}
                              />
                            ) : !weather && !clockText && !hideFromCapture && !hasRightZone ? (
                              <span
                                ref={bindCapsuleStatusLabelEl}
                                className="capsule-minimal-rest-dot"
                                aria-label="灵动岛已就绪"
                              />
                            ) : null}
                          </span>
                        </span>
                      )}

                      {/* 右区：微信/邮件/机器人微图标 + 固定宽 FlClash 分流胶囊 + 统一外设电量条 + 其他徽标 */}
                      {hasRightZone && (
                        <span className="capsule-zone-right">
                          {showBudgetedWechat && (
                            <CapsuleInlineAction
                              tabIndex={restingTabIndex}
                              className={`living-inline-wechat-btn${motionReduced ? ' is-reduced' : ''}`}
                              title="微信有待关注提醒 · 点击切回微信查看"
                              aria-label="微信有待关注提醒，点击切回微信查看"
                              onPointerEnter={(e) => onQuickActionHoverEnter?.(e)}
                              onPointerLeave={(e) => onQuickActionHoverLeave?.(e)}
                              onPointerDown={(e) => e.stopPropagation()}
                              onActivate={onOpenWechat}
                            >
                              <span className="wechat-inline-core" aria-hidden="true">
                                <Icon name="wechat" size={12} stroke={1.75} />
                                <span className="wechat-pulse-ring" />
                              </span>
                            </CapsuleInlineAction>
                          )}

                          {showBudgetedMail && (
                            <CapsuleInlineAction
                              tabIndex={restingTabIndex}
                              className="living-inline-mail-btn"
                              title={ordinaryMailTooltip || '收到新邮件 · 点击标记已阅'}
                              aria-label={ordinaryMailTooltip || '收到新邮件，点击标记已阅'}
                              onPointerEnter={(e) => onQuickActionHoverEnter?.(e)}
                              onPointerLeave={(e) => onQuickActionHoverLeave?.(e)}
                              onPointerDown={(e) => e.stopPropagation()}
                              onActivate={() => onAcknowledgeOrdinaryMail?.()}
                            >
                              <span className="mail-inline-core" aria-hidden="true">
                                <Icon name="mail" size={12} stroke={1.75} />
                                <span className="mail-attention-dot" />
                              </span>
                            </CapsuleInlineAction>
                          )}

                          {showBudgetedOrcaBot && (
                            <CapsuleInlineAction
                              tabIndex={restingTabIndex}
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
                              onPointerEnter={(e) => onQuickActionHoverEnter?.(e)}
                              onPointerLeave={(e) => onQuickActionHoverLeave?.(e)}
                              onPointerDown={(e) => e.stopPropagation()}
                              onActivate={onOpenOrcaQuickCard}
                            >
                              <MorphIconSwap
                                kind="bot"
                                waiting={orcaWaiting}
                                size={14}
                                bare
                                reduced={motionReduced}
                              />
                            </CapsuleInlineAction>
                          )}

                          {showBudgetedDownloadChip && downloadChip ? (
                            <CapsuleInlineAction
                              tabIndex={restingTabIndex}
                              className="living-download-chip inline-flex cursor-pointer h-[20px] flex-none items-center gap-[3px] rounded-full border border-success/30 bg-[var(--capsule-chip-bg)] px-[5px] text-[10px] leading-none text-ink shadow-[var(--capsule-chip-shadow)] transition-[background-color,color,transform] duration-[140ms] ease-[var(--ease-out)] hover:bg-[var(--glass-chip-hover-bg)] active:scale-[0.97]"
                              title={downloadChip.tooltip}
                              aria-label={downloadChip.tooltip}
                              onPointerEnter={(e) => onQuickActionHoverEnter?.(e)}
                              onPointerLeave={(e) => onQuickActionHoverLeave?.(e)}
                              onPointerDown={(e) => e.stopPropagation()}
                              onActivate={openRoutingTrafficPanel}
                            >
                              <span className="flex-none font-mono text-[9.5px] font-semibold text-success" aria-hidden="true">
                                ↓
                              </span>
                              <span className="living-dl-app min-w-0 flex-1 truncate text-left font-medium leading-none text-ink">
                                {downloadChip.appName}
                              </span>
                              <span className="living-dl-speed flex-none font-mono text-[9px] font-semibold leading-none text-success tabular-nums">
                                {downloadChip.speedText}
                              </span>
                            </CapsuleInlineAction>
                          ) : null}

                          {(peripheralStripItems.length > 0 || visibleOtherBadges.length > 0) && (
                            <span className="capsule-badges flex min-w-0 flex-none items-center gap-[4px]">
                              {peripheralStripItems.length > 0 && (
                                <PeripheralBatteryStrip
                                  items={peripheralStripItems}
                                  reduced={motionReduced}
                                />
                              )}
                              {visibleOtherBadges.map((badge) => {
                                const isClickableBadge =
                                  badge.action === 'focus-orca' || badge.action === 'pulse-badge'
                                const handleBadgeActivate = () => {
                                  if (badge.action === 'focus-orca') {
                                    onFocusOrcaFromBadge()
                                  } else if (badge.action === 'pulse-badge') {
                                    onPulseBadgeAction()
                                  }
                                }
                                return (
                                  <span
                                    key={badge.id}
                                    role={isClickableBadge ? 'button' : undefined}
                                    tabIndex={isClickableBadge ? restingTabIndex : undefined}
                                    aria-hidden={isClickableBadge ? undefined : true}
                                    className={[
                                      'capsule-badge',
                                      badge.tone ? `tone-${badge.tone}` : '',
                                      isClickableBadge ? 'is-clickable' : '',
                                      badge.compactIndicator ? 'is-orca-indicator' : '',
                                      motionReduced ? 'is-reduced' : ''
                                    ]
                                      .filter(Boolean)
                                      .join(' ')}
                                    title={badge.title}
                                    aria-label={badge.ariaLabel || badge.title}
                                    onPointerEnter={
                                      badge.action ? (e) => onQuickActionHoverEnter?.(e) : undefined
                                    }
                                    onPointerLeave={
                                      badge.action ? (e) => onQuickActionHoverLeave?.(e) : undefined
                                    }
                                    onPointerDown={
                                      badge.action ? (e) => e.stopPropagation() : undefined
                                    }
                                    onClick={
                                      isClickableBadge
                                        ? (e) => {
                                            e.stopPropagation()
                                            handleBadgeActivate()
                                          }
                                        : undefined
                                    }
                                    onKeyDown={
                                      isClickableBadge
                                        ? (e) => {
                                            if (e.key === 'Enter' || e.key === ' ') {
                                              e.preventDefault()
                                              e.stopPropagation()
                                              handleBadgeActivate()
                                            }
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
                              })}
                        </span>
                      )}
                    </span>
                  )}
                </>
              ) : (
                <span className={labelClassName} aria-hidden="true">
                  {capsuleStatus.kind === 'question' && capsuleStatus.projectName ? (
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
                      <span className="capsule-prompt-tail flex-none">
                        等待回答 · {questionPromptCount}
                      </span>
                    </>
                  ) : capsuleStatus.kind === 'pulse' && capsuleStatus.projectName ? (
                    <>
                      <span
                        className="capsule-pulse-icon inline-flex flex-none items-center justify-center"
                        data-pulse-icon={activePulseBanner?.source ?? 'notice'}
                        aria-hidden="true"
                      >
                        <CapsuleMorphGlyph
                          kind="pulse"
                          error={activePulseBanner?.tone === 'warning'}
                          reduced={motionReduced}
                        />
                      </span>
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
                          <span className="capsule-pulse-summary min-w-0 truncate">
                            {capsuleStatus.oneLineSummary}
                          </span>
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      {isWechatPulse ? (
                        <span
                          className="capsule-pulse-icon capsule-wechat-pulse-glyph"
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
                        capsuleStatus.kind === 'pulse' ? (
                          <span
                            className="capsule-pulse-icon inline-flex flex-none items-center justify-center"
                            data-pulse-icon={activePulseBanner?.source ?? 'notice'}
                            aria-hidden="true"
                          >
                            <CapsuleMorphGlyph
                              kind={capsuleStatus.kind}
                              error={false}
                              progress={null}
                              reduced={motionReduced}
                            />
                          </span>
                        ) : (
                          <CapsuleMorphGlyph
                            kind={capsuleStatus.kind}
                            error={
                              capsuleStatus.kind === 'feedback' && capsuleStatus.icon === 'info'
                            }
                            progress={runTaskStage === 'running' ? runProgress : null}
                            reduced={motionReduced}
                          />
                        )
                      ) : null}

                      {(weather || clockText) && capsuleStatus.kind === 'idle' && (
                        <>
                          {weather && <WeatherBadge snapshot={weather} />}
                          {clockText && (
                            <span className="capsule-pinned-clock tnum">
                              {(() => {
                                const parts = parseClockParts(clockText)
                                return parts ? (
                                  <span className="inline-flex items-center justify-center gap-0">
                                    <RbCounter value={parts.hours} padTo={2} compact />
                                    <span>:</span>
                                    <RbCounter value={parts.minutes} padTo={2} compact />
                                  </span>
                                ) : (
                                  clockText
                                )
                              })()}
                            </span>
                          )}
                          <span className="capsule-clock-sep" aria-hidden="true" />
                        </>
                      )}

                      <span
                        ref={bindCapsuleStatusLabelEl}
                        className="capsule-status-text min-w-0 truncate text-xs font-medium text-ink"
                      >
                        {capsuleStatus.kind === 'idle' ? '就绪' : capsuleStatus.text}
                      </span>

                      {runTaskStage === 'running' && runPercentText && (
                        <span className="capsule-pct flex-none font-mono text-2xs font-semibold tabular-nums text-accent">
                          {(() => {
                            const pct = Number.parseFloat(runPercentText)
                            return Number.isFinite(pct) ? (
                              <RbCounter value={Math.round(pct)} decimals={0} suffix="%" compact throttleMs={160} />
                            ) : (
                              runPercentText
                            )
                          })()}
                        </span>
                      )}
                    </>
                  )}
                </span>
              )}
            </span>

            {/* 第 2 层：瞬态回执层（定位容器绝对铺满父级，防止动画变换导致子级 inset-0 被裁切为 0×0） */}
            <GsapPresence
              className="pointer-events-none absolute inset-0 z-[2]"
              presentKey={hasLivingReceipt && livingReceipt ? 'receipt-live' : null}
              initial={depthInitial}
              animate={depthAnimate}
              exit={depthExit}
              transition={depthTransition}
            >
              {hasLivingReceipt && livingReceipt ? (
                <span
                  key={livingReceipt.key}
                  aria-hidden="true"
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
                          onPointerEnter={(e) => onQuickActionHoverEnter?.(e)}
                          onPointerLeave={(e) => onQuickActionHoverLeave?.(e)}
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
                            duration={0.16}
                            bounce={0}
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
                          {livingReceipt.label ??
                            (livingReceipt.isUrl
                              ? '已复制链接'
                              : livingReceipt.charCount > 0
                                ? `已复制 · ${livingReceipt.charCount} 字`
                                : '已复制')}
                        </span>
                        {!livingReceipt.label && livingReceipt.preview && showCopyPreview && (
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
                    ) : livingReceipt.kind === 'route-alert' ? (
                      <>
                        <MorphIconSwap
                          kind="route-alert"
                          waiting={livingReceipt.severity === 'warning'}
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
                    ) : livingReceipt.kind === 'notification' ? (
                      <>
                        <Icon name="bell" size={14} className="shrink-0 text-accent" aria-hidden="true" />
                        <span className="living-receipt-main min-w-0 truncate">
                          {livingReceipt.appName}
                        </span>
                        {livingReceipt.title ? (
                          <span className="living-receipt-sub min-w-0 truncate">
                            {livingReceipt.title}
                          </span>
                        ) : null}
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

      {/* 检测到新截图进入剪贴板时：收起态浮现一键识字/贴图按钮（瞬态回执激活时条件不渲染，绝对定位叠层零锁宽跳变） */}
      <GsapPresence
        className="capsule-quick-action-overlay pointer-events-auto absolute right-1 top-1/2 z-[4] flex-none -translate-y-1/2"
        initial={motionReduced ? false : { opacity: 0, x: -4, scale: 0.94 }}
        animate={{ opacity: 1, x: 0, scale: 1 }}
        exit={motionReduced ? { opacity: 0 } : { opacity: 0, x: -4, scale: 0.94 }}
        transition={pillTransition}
      >
        {!expanded && !hasLivingReceipt && showQuickOcr && quickOcrClip ? (
          <div
            key="quick-ocr"
            className="capsule-ocr-actions"
            onPointerEnter={(e) => onQuickOcrHoverEnter(e)}
            onPointerLeave={(e) => onQuickOcrHoverLeave(e)}
          >
            <PressButton
              tapPose={actionTapPose}
              className="capsule-code-btn capsule-ocr-btn"
              type="button"
              title="识别刚刚截取的图片中的文字"
              onPointerDown={(e) => e.stopPropagation()}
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
              onPointerDown={(e) => e.stopPropagation()}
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
              onPointerDown={(e) => e.stopPropagation()}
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

      {/* 检测到新邮件验证码时：收起态直接露出一键直拷按钮（瞬态回执激活时条件不渲染，绝对定位叠层零锁宽跳变） */}
      <GsapPresence
        className="capsule-quick-action-overlay pointer-events-auto absolute right-1 top-1/2 z-[4] flex-none -translate-y-1/2"
        initial={motionReduced ? false : { opacity: 0, x: -4, scale: 0.94 }}
        animate={{ opacity: 1, x: 0, scale: 1 }}
        exit={motionReduced ? { opacity: 0 } : { opacity: 0, x: -4, scale: 0.94 }}
        transition={pillTransition}
      >
        {!expanded && !hasLivingReceipt && showQuickCode && quickMailCode ? (
          <div
            key="quick-code"
            className="capsule-code-actions"
            onPointerEnter={(e) => onQuickActionHoverEnter?.(e)}
            onPointerLeave={(e) => onQuickActionHoverLeave?.(e)}
          >
            <PressButton
              tapPose={actionTapPose}
              className="capsule-code-btn capsule-mail-code-btn"
              type="button"
              disabled={copyingQuickCode}
              title={`一键复制来自 ${quickMailCode.sender || '邮件'} 的验证码`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                onCopyQuickMailCode()
              }}
            >
              <Icon name="copy" size={11} />
              <span ref={bindQuickCodeTextEl} className="capsule-mail-code-value">
                {quickMailCode.code}
              </span>
            </PressButton>
            <PressButton
              tapPose={actionTapPose}
              className="capsule-ocr-dismiss capsule-mail-code-dismiss"
              type="button"
              title="忽略验证码提示"
              aria-label="忽略验证码提示"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                onDismissQuickMailCode?.()
              }}
            >
              <Icon name="close" size={10} />
            </PressButton>
          </div>
        ) : null}
      </GsapPresence>
        </div>
      </div>

      {!expanded && !hasLivingReceipt && !(activePulseBanner && activePulseBanner.phase === 'pulse') ? (
        <span className="capsule-bottom-grip" aria-hidden="true" />
      ) : null}
    </div>
  )
}
