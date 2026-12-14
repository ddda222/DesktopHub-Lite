/**
 * useIslandLivingMotion — 灵动岛四维日常生命感与 v3 Apple 流体物理驱动 Composable。
 *
 * 职责：
 * - 桌面真实数据源接入：系统主音量外部变化 (`island-volume-feedback`)、活跃音频播放态 (`island-audio-playback`)、
 *   文本复制微回执 (`island-copy-feedback`)、浏览器重点站点出口低频同步 (`flclash_get_active_site_context`)；
 * - Orca 实时活动追踪：忙碌秒表计数、任务归零完成 2.2s 绿勾互换回执、Orca 任务速览微卡开关与 1:1 轻拽收起；
 * - Apple 阻尼弹簧按需 rAF 引擎（静止时自动停帧 0% CPU）：驱动左右液态分裂、动量守恒后坐力、
 *   共享元素机器人直飞、横向音量条填充与 Apple 对数橡皮筋拉扯回弹；
 * - 浏览器无头预览调试钩子：支持 `window.__hub` 一键触发全 5 项招牌场景供视觉门禁与逐帧审计。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'
import {
  createAppleSpring,
  impulseAppleSpring,
  projectVelocity,
  rubberBand,
  setAppleSpringTarget,
  stepAppleSpring
} from '@/lib/appleSpring'
import { invokeHost, listenHost, type OrcaStatusSnapshot } from '@/lib/desktop/desktop'
import { livingMotion as livingMotionRegistry, state } from '@/store'
import type { IslandVariant } from '../motion/LiquidSkin.vue'
import { compactHeights } from './useIslandLayout'
import {
  cycleNextSiteTarget,
  formatStopwatch,
  formatVolumePercent,
  resolveOrcaActivitySummary,
  SATELLITE_DIAMETER_PX,
  SATELLITE_GAP_PX,
  type ActiveSiteExitContext,
  type LivingReceipt,
  type ResolvedLivingState
} from '../livingMotion'
import type { TelemetrySnapshot } from '../telemetryReadout'
import type { QuickImageOcrPayload } from './useIslandInteraction'

interface SystemVolumeFeedbackPayload {
  volume: number
  muted: boolean
  source?: string
}

interface AudioPlaybackPayload {
  playing: boolean
  muted: boolean
  peak?: number
}

interface CopyFeedbackPayload {
  charCount: number
  isUrl: boolean
  preview: string
}

interface SystemAudioOverview {
  volume: number
  muted: boolean
  playing: boolean
}

export interface LivingPreviewPatch {
  audioPlaying?: boolean
  audioMuted?: boolean
  volume?: number
  orcaStatus?: OrcaStatusSnapshot | null
  orcaQuickCardOpen?: boolean
  activeSiteExit?: ActiveSiteExitContext | null
  downloading?: boolean
}

export interface UseIslandLivingMotionOptions {
  isDesktop: boolean
  elementEl: Ref<HTMLElement | null>
  panelEl: Ref<HTMLElement | null>
  variant: Ref<IslandVariant>
  expanded: ComputedRef<boolean>
  tucked: ComputedRef<boolean>
  barWindowVisible: Ref<boolean>
  motionReduced: ComputedRef<boolean>
  showQuickOcr: ComputedRef<boolean>
  quickOcrClip: Ref<QuickImageOcrPayload | null>
  orcaAccountCardOpen: Ref<boolean>
  /** 由宿主在 useIslandLayout 之前提升声明的单一响应式源，彻底杜绝初始化竞态漏依赖。 */
  orcaQuickCardOpen: Ref<boolean>
  livingReceipt: Ref<LivingReceipt | null>
  audioPlaying: Ref<boolean>
  activeSiteExit: Ref<ActiveSiteExitContext | null>
  previewDownloadBps: Ref<number>
  livingState: ComputedRef<ResolvedLivingState>
  orcaStatus: Ref<OrcaStatusSnapshot>
  scale: ComputedRef<number>
  topShellWidth: ComputedRef<number>
  topShellHeight: ComputedRef<number>
  isNotch: ComputedRef<boolean>
  isSplit: ComputedRef<boolean>
  notchAnchor: ComputedRef<'left' | 'center' | 'right'>
  onRequestQueueGeometry: () => void
  onOpenRoutingPanel: () => void
  onFocusOrca: () => void
  onOpenQuestionCard: () => void
  onApplyPreviewTelemetry?: (sample: TelemetrySnapshot | null) => void
  isDisposed: () => boolean
}

export function useIslandLivingMotion(options: UseIslandLivingMotionOptions) {
  const {
    isDesktop,
    elementEl,
    panelEl,
    variant,
    expanded,
    tucked,
    barWindowVisible,
    motionReduced,
    showQuickOcr,
    quickOcrClip,
    orcaAccountCardOpen,
    orcaQuickCardOpen,
    livingReceipt,
    audioPlaying,
    activeSiteExit,
    previewDownloadBps,
    livingState: living,
    orcaStatus,
    scale,
    topShellWidth,
    topShellHeight,
    isNotch,
    isSplit,
    notchAnchor,
    onRequestQueueGeometry,
    onOpenRoutingPanel,
    onFocusOrca,
    onOpenQuestionCard,
    onApplyPreviewTelemetry,
    isDisposed
  } = options

  const livingEnabled = computed(() => state.ui.islandAppearance.livingMotion !== false)

  // 本地音频与交互辅助状态
  const audioMuted = ref(false)
  const systemVolume = ref(64)
  const orcaElapsedSeconds = ref(0)
  const cyclingSiteExit = ref(false)
  const hasMainMotion = ref(false)

  // 物理弹簧（WWDC duration/bounce 标定，支持中断与速度继承）
  const spLeftSep = createAppleSpring(0, 0.48, 0.22)
  const spRightSep = createAppleSpring(0, 0.48, 0.22)
  const spShiftX = createAppleSpring(0, 0.38, 0.28)
  const spStretchX = createAppleSpring(1, 0.36, 0.26)
  const spVolFill = createAppleSpring(64, 0.26, 0.08)
  const spBotX = createAppleSpring(0, 0.46, 0.18)
  const spBotY = createAppleSpring(18, 0.46, 0.18)
  const spBotOp = createAppleSpring(0, 0.26, 0.05)

  // 响应式物理帧投影（仅在物理活动时更新，静止时 0 触发）
  const leftSep = ref(0)
  const rightSep = ref(0)
  const shiftX = ref(0)
  const stretchX = ref(1)
  const volFill = ref(64)
  const botX = ref(0)
  const botY = ref(18)
  const botOpacity = ref(0)
  const eqScales = ref<[number, number, number, number]>([0.35, 0.72, 0.54, 0.42])

  // 音量胶囊 1:1 拖拽状态
  const volumeDragging = ref(false)
  let volDragPointerId: number | null = null
  let volDragStartX = 0
  let volDragStartVol = 64
  let volLastInvokeTs = 0
  let volPendingInvokeTimer: ReturnType<typeof setTimeout> | undefined

  // 微卡 1:1 轻拽收起状态
  const quickCardDragging = ref(false)
  const quickCardPullY = ref(0)
  let cardDragPointerId: number | null = null
  let cardDragStartY = 0
  let cardDragLastY = 0
  let cardDragLastT = 0
  let cardDragVelY = 0

  let receiptTimer: ReturnType<typeof setTimeout> | undefined
  let orcaStopwatchTimer: ReturnType<typeof setInterval> | undefined
  let sitePollTimer: ReturnType<typeof setInterval> | undefined
  let hoverQuickCardTimer: ReturnType<typeof setTimeout> | undefined
  let hoverLeaveQuickCardTimer: ReturnType<typeof setTimeout> | undefined
  let quickCardBotAlignTimer: ReturnType<typeof setTimeout> | undefined
  let physicsRaf = 0
  let lastFrameTs = 0
  let wavePhase = 0
  let prevLeftTarget = 0
  let prevRightTarget = 0
  let prevOrcaBusy = false
  let lastKnownOrcaCount = 0
  /** 仅在「右侧小圆岛 <-> 展开速览微卡」切换瞬间启用共享元素直飞弹簧，收起分裂态 1:1 紧锁圆心零滞后。 */
  let botFlying = false

  let stopVolumeListen: (() => void) | undefined
  let stopPlaybackListen: (() => void) | undefined
  let stopCopyListen: (() => void) | undefined

  const orcaStopwatchText = computed(() => formatStopwatch(orcaElapsedSeconds.value))
  const volumePercentText = computed(() => formatVolumePercent(systemVolume.value, audioMuted.value))

  /** 仅通过独立 CSS 自定义变量同步动量冲量与橡皮筋伸缩，绝不碰 GSAP 托管的内联 width/height/borderRadius。 */
  function syncMainMotionVars(sx: number, scx: number): void {
    const el = panelEl.value
    const active = !motionReduced.value && !expanded.value && !tucked.value && (Math.abs(sx) >= 0.08 || Math.abs(scx - 1) >= 0.002)
    if (!active) {
      if (hasMainMotion.value || el?.style.getPropertyValue('--living-shift-x')) {
        el?.style.removeProperty('--living-shift-x')
        el?.style.removeProperty('--living-scale-x')
        el?.style.removeProperty('--living-scale-y')
        hasMainMotion.value = false
      }
      return
    }
    if (el) {
      const scy = 1 / Math.sqrt(Math.max(0.88, scx))
      el.style.setProperty('--living-shift-x', `${sx.toFixed(2)}px`)
      el.style.setProperty('--living-scale-x', scx.toFixed(4))
      el.style.setProperty('--living-scale-y', scy.toFixed(4))
      hasMainMotion.value = true
    }
  }

  /** 计算右侧小圆岛实时圆心坐标（与 IslandLivingSatellites 严格同源，0px 偏差）。 */
  function computeRightSatCenter(): { x: number; y: number } {
    const sc = scale.value
    const topY = isNotch.value || isSplit.value ? 0 : 2
    const mw = Math.max(140, topShellWidth.value)
    const satD = Math.round(SATELLITE_DIAMETER_PX * sc)
    const gap = Math.round(SATELLITE_GAP_PX * sc)
    const dist = mw / 2 + gap + satD / 2
    const x = notchAnchor.value === 'right'
      ? -(dist + (living.value.showLeftAudioSatellite ? satD + gap : 0)) * spRightSep.x
      : dist * spRightSep.x
    return {
      x,
      y: topY + satD / 2
    }
  }

  /** 计算展开态 Orca 任务速览微卡左上角标题图标精确落点（优先实测 DOM 标题中心，误差 <= 1px）。 */
  function computeQuickCardBotTarget(): { x: number; y: number } {
    const host = elementEl.value
    const titleEl = host?.querySelector<HTMLElement>('.orca-quick-title')
    if (host && titleEl) {
      const hostRect = host.getBoundingClientRect()
      const titleRect = titleEl.getBoundingClientRect()
      if (hostRect.width > 40 && titleRect.height > 8) {
        return {
          x: titleRect.left + 10 - (hostRect.left + hostRect.width / 2),
          y: titleRect.top + titleRect.height / 2 - hostRect.top
        }
      }
    }
    const sc = scale.value
    const topY = isNotch.value || isSplit.value ? 0 : 2
    const mw = Math.max(140, topShellWidth.value)
    const compactH = Math.round(compactHeights[variant.value] * sc)
    return {
      x: -mw / 2 + 23,
      y: topY + compactH + 17
    }
  }

  function computeSharedBotTarget(): { x: number; y: number } {
    return orcaQuickCardOpen.value ? computeQuickCardBotTarget() : computeRightSatCenter()
  }

  function kickImpulse(dir: number, strength = 1): void {
    if (motionReduced.value) return
    impulseAppleSpring(spShiftX, dir * 180 * strength, motionReduced.value)
    impulseAppleSpring(spStretchX, 0.85 * strength, motionReduced.value)
    ensurePhysicsRaf()
  }

  function clearReceiptTimer(): void {
    clearTimeout(receiptTimer)
    receiptTimer = undefined
  }

  function clearLivingReceipt(): void {
    clearReceiptTimer()
    livingReceipt.value = null
  }

  function showLivingReceipt(receipt: LivingReceipt, durationMs: number): void {
    if (!livingEnabled.value || expanded.value || tucked.value) return
    livingReceipt.value = receipt
    orcaQuickCardOpen.value = false
    clearReceiptTimer()
    if (!volumeDragging.value) {
      receiptTimer = setTimeout(() => {
        receiptTimer = undefined
        if (!volumeDragging.value) {
          livingReceipt.value = null
        }
      }, durationMs)
    }
    if (receipt.kind === 'volume') {
      setAppleSpringTarget(spVolFill, receipt.muted ? 0 : receipt.volume, motionReduced.value)
      volFill.value = spVolFill.x
    }
    ensurePhysicsRaf()
    onRequestQueueGeometry()
  }

  function triggerVolumeReceipt(volume: number, muted = false, dir = 0): void {
    const clamped = Math.max(0, Math.min(100, Math.round(volume)))
    systemVolume.value = clamped
    audioMuted.value = muted || clamped === 0
    if (volume >= 100 && dir > 0) kickImpulse(1, 0.95)
    else if (volume <= 0 && dir < 0) kickImpulse(-1, 0.95)
    else if (dir !== 0) impulseAppleSpring(spShiftX, dir * 48, motionReduced.value)
    showLivingReceipt(
      {
        kind: 'volume',
        key: 'volume',
        volume: clamped,
        muted: audioMuted.value
      },
      1450
    )
  }

  function triggerCopyReceipt(text: string): void {
    // 若刚捕获截图识字浮条，不抢占 QuickOcr
    if (quickOcrClip.value || showQuickOcr.value) return
    const trimmed = text.trim()
    if (!trimmed) return
    const charCount = Array.from(trimmed).length
    const isUrl = /^https?:\/\//i.test(trimmed)
    const collapsed = trimmed.replace(/\s+/g, ' ')
    const chars = Array.from(collapsed)
    const preview = chars.length > 16 ? `${chars.slice(0, 16).join('')}…` : collapsed
    showLivingReceipt(
      {
        kind: 'copy',
        key: `copy-${Date.now()}`,
        charCount,
        isUrl,
        preview
      },
      1650
    )
  }

  function triggerRouteReceipt(domain: string, target: string, closedCount = 0): void {
    showLivingReceipt(
      {
        kind: 'route',
        key: `route-${Date.now()}`,
        domain,
        target,
        closedCount
      },
      1850
    )
  }

  function triggerOrcaDoneReceipt(subtitle = '后台任务已收工'): void {
    showLivingReceipt(
      {
        kind: 'done',
        key: `done-${Date.now()}`,
        title: 'Orca 任务已完成',
        subtitle
      },
      2200
    )
  }

  function triggerPeripheralReceipt(title: string, subtitle = '已就绪'): void {
    showLivingReceipt(
      {
        kind: 'peripheral',
        key: `periph-${Date.now()}`,
        title,
        subtitle
      },
      1750
    )
  }

  function commitDesktopVolume(nextVolume: number, nextMuted: boolean, immediate = false): void {
    if (!isDesktop) return
    const now = performance.now()
    const run = () => {
      volLastInvokeTs = performance.now()
      void invokeHost<SystemVolumeFeedbackPayload>('set_system_volume', {
        volume: nextVolume,
        muted: nextMuted
      }).catch(() => {})
    }
    clearTimeout(volPendingInvokeTimer)
    if (immediate || now - volLastInvokeTs >= 45) {
      run()
    } else {
      volPendingInvokeTimer = setTimeout(run, 45)
    }
  }

  /** 在收起态横向音量回执条上直接 1:1 左右拖拽调音，超界触发 Apple 对数橡皮筋。 */
  function onVolumeTrackPointerDown(event: PointerEvent): void {
    if (event.button !== 0 || livingReceipt.value?.kind !== 'volume') return
    event.stopPropagation()
    const target = event.currentTarget as HTMLElement | null
    volumeDragging.value = true
    volDragPointerId = event.pointerId
    volDragStartX = event.clientX
    volDragStartVol = audioMuted.value ? 0 : systemVolume.value
    clearReceiptTimer()
    try {
      target?.setPointerCapture(event.pointerId)
    } catch {
      // 忽略无捕获权限场景
    }
    // 点击轨道直接定位到对应百分比
    if (target) {
      const rect = target.getBoundingClientRect()
      if (rect.width > 12) {
        const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
        const clickedVol = Math.round(ratio * 100)
        volDragStartVol = clickedVol
        volDragStartX = event.clientX
        systemVolume.value = clickedVol
        audioMuted.value = clickedVol === 0
        livingReceipt.value = { kind: 'volume', key: 'volume', volume: clickedVol, muted: audioMuted.value }
        setAppleSpringTarget(spVolFill, clickedVol, motionReduced.value)
        commitDesktopVolume(clickedVol, audioMuted.value, true)
        ensurePhysicsRaf()
      }
    }
  }

  function onVolumeTrackPointerMove(event: PointerEvent): void {
    if (!volumeDragging.value || event.pointerId !== volDragPointerId) return
    event.stopPropagation()
    const dx = event.clientX - volDragStartX
    const rawVol = volDragStartVol + dx * 0.78
    let rubberX = 0
    if (rawVol > 100) {
      systemVolume.value = 100
      audioMuted.value = false
      rubberX = rubberBand(rawVol - 100, 20)
    } else if (rawVol < 0) {
      systemVolume.value = 0
      audioMuted.value = true
      rubberX = rubberBand(rawVol, 20)
    } else {
      systemVolume.value = Math.round(rawVol)
      audioMuted.value = systemVolume.value === 0
      rubberX = 0
    }
    livingReceipt.value = {
      kind: 'volume',
      key: 'volume',
      volume: systemVolume.value,
      muted: audioMuted.value
    }
    setAppleSpringTarget(spShiftX, rubberX, motionReduced.value)
    setAppleSpringTarget(spStretchX, 1 + Math.abs(rubberX) * 0.004, motionReduced.value)
    setAppleSpringTarget(spVolFill, audioMuted.value ? 0 : systemVolume.value, motionReduced.value)
    commitDesktopVolume(systemVolume.value, audioMuted.value, false)
    ensurePhysicsRaf()
  }

  function onVolumeTrackPointerUp(event: PointerEvent): void {
    if (!volumeDragging.value || event.pointerId !== volDragPointerId) return
    event.stopPropagation()
    const target = event.currentTarget as HTMLElement | null
    volumeDragging.value = false
    volDragPointerId = null
    try {
      target?.releasePointerCapture(event.pointerId)
    } catch {
      // 忽略
    }
    setAppleSpringTarget(spShiftX, 0, motionReduced.value)
    setAppleSpringTarget(spStretchX, 1, motionReduced.value)
    commitDesktopVolume(systemVolume.value, audioMuted.value, true)
    clearReceiptTimer()
    receiptTimer = setTimeout(() => {
      receiptTimer = undefined
      livingReceipt.value = null
    }, 1400)
    ensurePhysicsRaf()
  }

  /** 收起态滚轮快调系统主音量（桌面调用真实主音量接口，预览态即时模拟）。 */
  async function adjustMasterVolumeByStep(deltaY: number): Promise<void> {
    const dir = deltaY < 0 ? 1 : -1
    const step = dir * 5
    const nextVol = Math.max(0, Math.min(100, (audioMuted.value ? 0 : systemVolume.value) + step))
    const nextMuted = nextVol === 0
    triggerVolumeReceipt(nextVol, nextMuted, dir)
    if (isDesktop) {
      try {
        const res = await invokeHost<SystemVolumeFeedbackPayload>('set_system_volume', {
          volume: nextVol,
          muted: nextMuted
        })
        systemVolume.value = res.volume
        audioMuted.value = res.muted
        if (livingReceipt.value?.kind === 'volume') {
          livingReceipt.value = { kind: 'volume', key: 'volume', volume: res.volume, muted: res.muted }
          setAppleSpringTarget(spVolFill, res.muted ? 0 : res.volume, motionReduced.value)
        }
      } catch {
        // 回退静默
      }
    }
  }

  /** 点击左侧声波小圆岛：一键切换系统静音并弹出横向音量回执。 */
  async function handleToggleAudioMute(): Promise<void> {
    const nextMuted = !audioMuted.value
    audioMuted.value = nextMuted
    kickImpulse(nextMuted ? -1 : 1, 0.85)
    triggerVolumeReceipt(systemVolume.value, nextMuted, 0)
    if (isDesktop) {
      try {
        const res = await invokeHost<SystemVolumeFeedbackPayload>('toggle_system_mute')
        systemVolume.value = res.volume
        audioMuted.value = res.muted
        if (livingReceipt.value?.kind === 'volume') {
          livingReceipt.value = { kind: 'volume', key: 'volume', volume: res.volume, muted: res.muted }
          setAppleSpringTarget(spVolFill, res.muted ? 0 : res.volume, motionReduced.value)
        }
      } catch {
        // 回退静默
      }
    }
  }

  /** 点击或悬停右侧 Orca 小圆岛：展开/收起紧凑 Orca 任务速览微卡。 */
  function toggleOrcaQuickCard(): void {
    if (!living.value.orcaBusy) return
    clearTimeout(hoverQuickCardTimer)
    clearTimeout(hoverLeaveQuickCardTimer)
    if (!orcaQuickCardOpen.value) {
      orcaAccountCardOpen.value = false
      clearLivingReceipt()
      orcaQuickCardOpen.value = true
    } else {
      orcaQuickCardOpen.value = false
    }
    onRequestQueueGeometry()
  }

  function closeOrcaQuickCard(): void {
    clearTimeout(hoverQuickCardTimer)
    clearTimeout(hoverLeaveQuickCardTimer)
    if (!orcaQuickCardOpen.value) return
    orcaQuickCardOpen.value = false
    quickCardPullY.value = 0
    onRequestQueueGeometry()
  }

  function onOrcaSatHoverEnter(): void {
    clearTimeout(hoverLeaveQuickCardTimer)
    if (orcaQuickCardOpen.value || !living.value.orcaBusy) return
    clearTimeout(hoverQuickCardTimer)
    hoverQuickCardTimer = setTimeout(() => {
      hoverQuickCardTimer = undefined
      if (!expanded.value && !tucked.value && living.value.orcaBusy && !livingReceipt.value) {
        orcaAccountCardOpen.value = false
        orcaQuickCardOpen.value = true
        onRequestQueueGeometry()
      }
    }, 260)
  }

  function onOrcaSatHoverLeave(): void {
    clearTimeout(hoverQuickCardTimer)
    hoverQuickCardTimer = undefined
  }

  function onQuickCardHoverEnter(): void {
    clearTimeout(hoverLeaveQuickCardTimer)
    hoverLeaveQuickCardTimer = undefined
  }

  function onQuickCardHoverLeave(): void {
    clearTimeout(hoverLeaveQuickCardTimer)
    hoverLeaveQuickCardTimer = setTimeout(() => {
      hoverLeaveQuickCardTimer = undefined
      if (orcaQuickCardOpen.value && !quickCardDragging.value) {
        orcaQuickCardOpen.value = false
        onRequestQueueGeometry()
      }
    }, 360)
  }

  /** Orca 任务速览微卡 1:1 向上轻拽收起手势。 */
  function onQuickCardDragStart(event: PointerEvent): void {
    if (event.button !== 0 || !orcaQuickCardOpen.value) return
    event.stopPropagation()
    const target = event.currentTarget as HTMLElement | null
    quickCardDragging.value = true
    cardDragPointerId = event.pointerId
    cardDragStartY = event.clientY
    cardDragLastY = event.clientY
    cardDragLastT = performance.now()
    cardDragVelY = 0
    quickCardPullY.value = 0
    try {
      target?.setPointerCapture(event.pointerId)
    } catch {
      // 忽略
    }
  }

  function onQuickCardDragMove(event: PointerEvent): void {
    if (!quickCardDragging.value || event.pointerId !== cardDragPointerId) return
    event.stopPropagation()
    const now = performance.now()
    const dtMs = Math.max(4, now - cardDragLastT)
    cardDragVelY = (event.clientY - cardDragLastY) / (dtMs / 1000)
    cardDragLastY = event.clientY
    cardDragLastT = now
    const dy = event.clientY - cardDragStartY
    quickCardPullY.value = dy < 0 ? rubberBand(dy, 52) : rubberBand(dy, 14)
  }

  function onQuickCardDragEnd(event: PointerEvent): void {
    if (!quickCardDragging.value || event.pointerId !== cardDragPointerId) return
    event.stopPropagation()
    const target = event.currentTarget as HTMLElement | null
    quickCardDragging.value = false
    cardDragPointerId = null
    try {
      target?.releasePointerCapture(event.pointerId)
    } catch {
      // 忽略
    }
    const rawDy = event.clientY - cardDragStartY
    const projected = projectVelocity(rawDy, cardDragVelY, 0.14)
    quickCardPullY.value = 0
    if (projected < -26) {
      closeOrcaQuickCard()
    }
  }

  /** 点击收起态浏览器站点出口标签：快捷切出口并弹出路径绘制回执（右键或无候选则打开分流面板）。 */
  async function handleCycleSiteExit(): Promise<void> {
    const ctx = activeSiteExit.value
    if (!ctx || cyclingSiteExit.value) return
    const nextTarget = cycleNextSiteTarget(ctx)
    if (!nextTarget || nextTarget === (ctx.configuredTarget || ctx.currentTarget)) {
      onOpenRoutingPanel()
      return
    }
    if (!isDesktop) {
      activeSiteExit.value = {
        ...ctx,
        currentTarget: nextTarget,
        configuredTarget: nextTarget
      }
      triggerRouteReceipt(ctx.domain, nextTarget, ctx.connectionCount || 4)
      return
    }
    cyclingSiteExit.value = true
    try {
      const res = await invokeHost<{ closedConnections?: number }>('flclash_quick_assign_domain', {
        domain: ctx.domain,
        target: nextTarget,
        label: ctx.label || null,
        closeMatching: true
      })
      activeSiteExit.value = {
        ...ctx,
        currentTarget: nextTarget,
        configuredTarget: nextTarget
      }
      triggerRouteReceipt(ctx.domain, nextTarget, res?.closedConnections ?? ctx.connectionCount)
    } catch {
      onOpenRoutingPanel()
    } finally {
      cyclingSiteExit.value = false
    }
  }

  // ==================== 物理主循环（按需运行，静止自动停止 0% CPU） ====================
  function stepPhysicsFrame(now: number): void {
    physicsRaf = 0
    if (isDisposed()) return
    const dt = lastFrameTs > 0 ? Math.min(0.036, Math.max(0.001, (now - lastFrameTs) / 1000)) : 1 / 60
    lastFrameTs = now
    const reduced = motionReduced.value

    const m1 = stepAppleSpring(spLeftSep, dt, { reduced, positionEpsilon: 0.004, velocityEpsilon: 0.008 })
    const m2 = stepAppleSpring(spRightSep, dt, { reduced, positionEpsilon: 0.004, velocityEpsilon: 0.008 })
    const m3 = stepAppleSpring(spShiftX, dt, { reduced, positionEpsilon: 0.05, velocityEpsilon: 0.08 })
    const m4 = stepAppleSpring(spStretchX, dt, { reduced, positionEpsilon: 0.002, velocityEpsilon: 0.005 })
    const m5 = stepAppleSpring(spVolFill, dt, { reduced, positionEpsilon: 0.08, velocityEpsilon: 0.1 })
    const m6 = stepAppleSpring(spBotOp, dt, { reduced, positionEpsilon: 0.008, velocityEpsilon: 0.01 })

    const botTarget = computeSharedBotTarget()
    let m7 = false
    let m8 = false
    if (!orcaQuickCardOpen.value && !botFlying) {
      // 收起态 1:1 紧锁右侧小圆岛实时圆心，彻底消除二阶弹簧水平滞后
      spBotX.x = spBotX.target = botTarget.x
      spBotX.v = 0
      spBotY.x = spBotY.target = botTarget.y
      spBotY.v = 0
    } else {
      setAppleSpringTarget(spBotX, botTarget.x, reduced)
      setAppleSpringTarget(spBotY, botTarget.y, reduced)
      m7 = stepAppleSpring(spBotX, dt, { reduced, positionEpsilon: 0.12, velocityEpsilon: 0.2 })
      m8 = stepAppleSpring(spBotY, dt, { reduced, positionEpsilon: 0.12, velocityEpsilon: 0.2 })
      if (!m7 && !m8) {
        botFlying = false
      }
    }

    leftSep.value = spLeftSep.x
    rightSep.value = spRightSep.x
    shiftX.value = spShiftX.x
    stretchX.value = spStretchX.x
    syncMainMotionVars(spShiftX.x, spStretchX.x)
    volFill.value = Math.max(0, Math.min(100, spVolFill.x))
    botX.value = spBotX.x
    botY.value = spBotY.x
    botOpacity.value = Math.max(0, Math.min(1, spBotOp.x))

    // 有机 4 柱声波仅在左侧声波岛可见、未静音且未开减弱动效时推进
    const eqRunning = !reduced && spLeftSep.x > 0.05 && audioPlaying.value && !audioMuted.value
    if (eqRunning) {
      wavePhase += dt * 7.8
      eqScales.value = [
        0.24 + 0.76 * (0.5 + 0.5 * Math.sin(wavePhase * 1.0)),
        0.24 + 0.76 * (0.5 + 0.5 * Math.sin(wavePhase * 1.22 + 1.4)),
        0.24 + 0.76 * (0.5 + 0.5 * Math.sin(wavePhase * 1.44 + 2.8)),
        0.24 + 0.76 * (0.5 + 0.5 * Math.sin(wavePhase * 1.66 + 4.2))
      ]
    } else if (audioMuted.value || reduced) {
      eqScales.value = [0.24, 0.42, 0.34, 0.24]
    }

    const stillActive = m1 || m2 || m3 || m4 || m5 || m6 || m7 || m8 || eqRunning
    if (stillActive && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      physicsRaf = window.requestAnimationFrame(stepPhysicsFrame)
    } else {
      lastFrameTs = 0
      onRequestQueueGeometry()
    }
  }

  function ensurePhysicsRaf(): void {
    if (isDisposed()) return
    if (motionReduced.value) {
      // 减弱动效直接同步到目标位置
      stepPhysicsFrame(performance.now())
      return
    }
    if (!physicsRaf && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      lastFrameTs = performance.now()
      physicsRaf = window.requestAnimationFrame(stepPhysicsFrame)
    }
  }

  // 仅在「右侧小圆岛 <-> 展开速览微卡」切换瞬间启用共享元素直飞弹簧，并在 DOM 挂载与卡片入场稳态后校准标题精确落点
  watch(orcaQuickCardOpen, (isOpen, wasOpen) => {
    if (isOpen === wasOpen) return
    clearTimeout(quickCardBotAlignTimer)
    quickCardBotAlignTimer = undefined
    botFlying = !motionReduced.value
    if (isOpen) {
      const refineTarget = () => {
        if (isDisposed() || !orcaQuickCardOpen.value) return
        const target = computeQuickCardBotTarget()
        setAppleSpringTarget(spBotX, target.x, motionReduced.value)
        setAppleSpringTarget(spBotY, target.y, motionReduced.value)
        ensurePhysicsRaf()
      }
      void nextTick(refineTarget)
      quickCardBotAlignTimer = setTimeout(() => {
        quickCardBotAlignTimer = undefined
        botFlying = !motionReduced.value
        refineTarget()
      }, 220)
    }
    ensurePhysicsRaf()
  })

  // 监听左右分裂目标、动量守恒微冲量与共享机器人落点
  watch(
    () => [
      living.value.showLeftAudioSatellite,
      living.value.showRightOrcaSatellite,
      living.value.showSharedBot,
      orcaQuickCardOpen.value,
      topShellWidth.value,
      topShellHeight.value,
      audioPlaying.value,
      audioMuted.value,
      motionReduced.value
    ] as const,
    ([showL, showR, showBot]) => {
      const nextL = showL ? 1 : 0
      const nextR = showR ? 1 : 0
      const reduced = motionReduced.value

      // 动量守恒：挤出小圆岛时主胶囊轻度反向微后坐力，吞回融合时主胶囊轻度吞咽微弹
      if (nextL !== prevLeftTarget) {
        if (!reduced) {
          impulseAppleSpring(spShiftX, nextL === 1 ? 56 : -48, reduced)
          impulseAppleSpring(spStretchX, nextL === 1 ? -0.28 : 0.36, reduced)
        }
        prevLeftTarget = nextL
      }
      if (nextR !== prevRightTarget) {
        if (!reduced) {
          impulseAppleSpring(spShiftX, nextR === 1 ? -56 : 48, reduced)
          impulseAppleSpring(spStretchX, nextR === 1 ? -0.28 : 0.36, reduced)
        }
        prevRightTarget = nextR
      }

      setAppleSpringTarget(spLeftSep, nextL, reduced)
      setAppleSpringTarget(spRightSep, nextR, reduced)
      setAppleSpringTarget(spBotOp, showBot ? 1 : 0, reduced)

      const botTarget = computeSharedBotTarget()
      setAppleSpringTarget(spBotX, botTarget.x, reduced)
      setAppleSpringTarget(spBotY, botTarget.y, reduced)

      ensurePhysicsRaf()
      onRequestQueueGeometry()
    },
    { immediate: true }
  )

  // Orca 秒表与任务归零完成瞬态回执
  watch(
    orcaStatus,
    (snap) => {
      const summary = resolveOrcaActivitySummary(snap)
      if (summary.busy) {
        if (!prevOrcaBusy) {
          orcaElapsedSeconds.value = 0
        }
        lastKnownOrcaCount = summary.count
        if (!orcaStopwatchTimer) {
          orcaStopwatchTimer = setInterval(() => {
            if (!isDisposed()) orcaElapsedSeconds.value += 1
          }, 1000)
        }
      } else {
        if (orcaStopwatchTimer) {
          clearInterval(orcaStopwatchTimer)
          orcaStopwatchTimer = undefined
        }
        if (prevOrcaBusy && livingEnabled.value && !expanded.value && !tucked.value) {
          orcaQuickCardOpen.value = false
          triggerOrcaDoneReceipt(lastKnownOrcaCount > 1 ? `${lastKnownOrcaCount} 项后台任务已收工` : '后台任务已收工')
        }
        orcaElapsedSeconds.value = 0
      }
      prevOrcaBusy = summary.busy
    },
    { immediate: true, deep: true }
  )

  // 展开主面板 / 收成细线 / 打开双账号卡时自动收起 Orca 速览微卡与收起态回执
  watch([expanded, tucked, orcaAccountCardOpen], ([isExp, isTuck, accOpen]) => {
    if (isExp || isTuck) {
      orcaQuickCardOpen.value = false
      clearLivingReceipt()
    } else if (accOpen) {
      orcaQuickCardOpen.value = false
    }
  })

  // 低频按需轮询浏览器重点站点出口（仅桌面端可见且收起态运行，非浏览器前台 0 HTTP 成本）
  async function pollActiveSiteContext(): Promise<void> {
    if (!isDesktop || isDisposed() || !livingEnabled.value || expanded.value || tucked.value || !barWindowVisible.value) {
      return
    }
    try {
      const next = await invokeHost<ActiveSiteExitContext | null>('flclash_get_active_site_context')
      if (!isDisposed()) {
        activeSiteExit.value = next ?? null
      }
    } catch {
      // FlClash 未运行时静默忽略
    }
  }

  function syncSitePollLoop(): void {
    clearInterval(sitePollTimer)
    sitePollTimer = undefined
    if (!isDesktop || !livingEnabled.value || expanded.value || tucked.value || !barWindowVisible.value) {
      return
    }
    void pollActiveSiteContext()
    sitePollTimer = setInterval(() => {
      void pollActiveSiteContext()
    }, 4500)
  }

  watch([livingEnabled, expanded, tucked, barWindowVisible], syncSitePollLoop, { immediate: true })

  // 浏览器无头测试 & 预览控制钩子（挂载到 window.__hub.livingMotion）
  function setLivingPreview(patch: LivingPreviewPatch): void {
    if (typeof patch.audioPlaying === 'boolean') audioPlaying.value = patch.audioPlaying
    if (typeof patch.audioMuted === 'boolean') audioMuted.value = patch.audioMuted
    if (typeof patch.volume === 'number') {
      systemVolume.value = Math.max(0, Math.min(100, Math.round(patch.volume)))
      setAppleSpringTarget(spVolFill, audioMuted.value ? 0 : systemVolume.value, motionReduced.value)
    }
    if (patch.orcaStatus !== undefined) {
      orcaStatus.value = patch.orcaStatus ?? {
        enabled: false,
        running: false,
        workingCount: 0,
        blockedCount: 0,
        waitingCount: 0,
        phase: 'idle',
        label: '',
        tooltip: ''
      }
    }
    if (typeof patch.orcaQuickCardOpen === 'boolean') {
      orcaQuickCardOpen.value = patch.orcaQuickCardOpen
    }
    if (patch.activeSiteExit !== undefined) {
      activeSiteExit.value = patch.activeSiteExit
    }
    if (typeof patch.downloading === 'boolean') {
      previewDownloadBps.value = patch.downloading ? 18_400_000 : 0
      onApplyPreviewTelemetry?.(
        patch.downloading
          ? {
              netState: 'ready',
              downBps: 18_400_000,
              upBps: 420_000,
              cpuPercent: 22,
              gpuPercent: 8,
              memoryPercent: 46
            }
          : null
      )
    }
    ensurePhysicsRaf()
    onRequestQueueGeometry()
  }

  function resetLivingPreview(): void {
    // 同步复位 prevOrcaBusy，防止从 Orca 忙碌态复位预览时误触发 2.2s「任务已完成」回执
    prevOrcaBusy = false
    lastKnownOrcaCount = 0
    botFlying = false
    clearLivingReceipt()
    if (orcaStopwatchTimer) {
      clearInterval(orcaStopwatchTimer)
      orcaStopwatchTimer = undefined
    }
    orcaElapsedSeconds.value = 0
    audioPlaying.value = false
    audioMuted.value = false
    orcaQuickCardOpen.value = false
    activeSiteExit.value = null
    previewDownloadBps.value = 0
    orcaStatus.value = {
      enabled: false,
      running: false,
      workingCount: 0,
      blockedCount: 0,
      waitingCount: 0,
      phase: 'idle',
      label: '',
      tooltip: ''
    }
    setAppleSpringTarget(spShiftX, 0, true)
    setAppleSpringTarget(spStretchX, 1, true)
    setAppleSpringTarget(spLeftSep, 0, true)
    setAppleSpringTarget(spRightSep, 0, true)
    setAppleSpringTarget(spBotOp, 0, true)
    prevLeftTarget = 0
    prevRightTarget = 0
    shiftX.value = 0
    stretchX.value = 1
    leftSep.value = 0
    rightSep.value = 0
    botOpacity.value = 0
    syncMainMotionVars(0, 1)
    onApplyPreviewTelemetry?.(null)
    onRequestQueueGeometry()
  }

  onMounted(() => {
    if (isDesktop) {
      void invokeHost<SystemAudioOverview>('get_system_audio_state')
        .then(overview => {
          if (isDisposed()) return
          systemVolume.value = overview.volume
          audioMuted.value = overview.muted
          audioPlaying.value = overview.playing
          setAppleSpringTarget(spVolFill, overview.muted ? 0 : overview.volume, true)
          volFill.value = spVolFill.x
        })
        .catch(() => {})

      void listenHost<SystemVolumeFeedbackPayload>('island-volume-feedback', payload => {
        if (isDisposed() || !livingEnabled.value) return
        const dir = payload.volume > systemVolume.value ? 1 : payload.volume < systemVolume.value ? -1 : 0
        triggerVolumeReceipt(payload.volume, payload.muted, dir)
      })
        .then(off => {
          if (isDisposed()) off()
          else stopVolumeListen = off
        })
        .catch(() => {})

      void listenHost<AudioPlaybackPayload>('island-audio-playback', payload => {
        if (isDisposed()) return
        audioPlaying.value = Boolean(payload.playing)
        audioMuted.value = Boolean(payload.muted)
        ensurePhysicsRaf()
      })
        .then(off => {
          if (isDisposed()) off()
          else stopPlaybackListen = off
        })
        .catch(() => {})

      void listenHost<CopyFeedbackPayload>('island-copy-feedback', payload => {
        if (isDisposed() || !livingEnabled.value) return
        if (quickOcrClip.value || showQuickOcr.value) return
        showLivingReceipt(
          {
            kind: 'copy',
            key: `copy-${Date.now()}`,
            charCount: payload.charCount,
            isUrl: payload.isUrl,
            preview: payload.preview
          },
          1650
        )
      })
        .then(off => {
          if (isDisposed()) off()
          else stopCopyListen = off
        })
        .catch(() => {})
    }

    // 注册浏览器/测试控制钩子到 store.livingMotion（window.__hub.livingMotion 可直接访问，不修改只读 ESM 模块命名空间）
    Object.assign(livingMotionRegistry, {
      setLivingPreview,
      triggerVolumeReceipt,
      triggerCopyReceipt,
      triggerRouteReceipt,
      triggerOrcaDoneReceipt,
      triggerPeripheralReceipt,
      resetLivingPreview,
      toggleOrcaQuickCard,
      closeOrcaQuickCard,
      getSnapshot: () => ({
        living: living.value,
        audioPlaying: audioPlaying.value,
        audioMuted: audioMuted.value,
        systemVolume: systemVolume.value,
        orcaQuickCardOpen: orcaQuickCardOpen.value,
        livingReceipt: livingReceipt.value,
        activeSiteExit: activeSiteExit.value,
        leftSep: leftSep.value,
        rightSep: rightSep.value
      })
    })
  })

  onBeforeUnmount(() => {
    clearReceiptTimer()
    clearTimeout(volPendingInvokeTimer)
    clearTimeout(hoverQuickCardTimer)
    clearTimeout(hoverLeaveQuickCardTimer)
    clearTimeout(quickCardBotAlignTimer)
    clearInterval(orcaStopwatchTimer)
    clearInterval(sitePollTimer)
    if (physicsRaf && typeof window !== 'undefined') {
      window.cancelAnimationFrame(physicsRaf)
      physicsRaf = 0
    }
    stopVolumeListen?.()
    stopPlaybackListen?.()
    stopCopyListen?.()
    syncMainMotionVars(0, 1)
  })

  return {
    livingEnabled,
    living,
    audioPlaying,
    audioMuted,
    systemVolume,
    livingReceipt,
    orcaQuickCardOpen,
    orcaElapsedSeconds,
    orcaStopwatchText,
    volumePercentText,
    activeSiteExit,
    cyclingSiteExit,
    leftSep,
    rightSep,
    shiftX,
    stretchX,
    volFill,
    botX,
    botY,
    botOpacity,
    eqScales,
    hasMainMotion,
    volumeDragging,
    quickCardPullY,
    quickCardDragging,
    triggerVolumeReceipt,
    triggerCopyReceipt,
    triggerRouteReceipt,
    triggerOrcaDoneReceipt,
    triggerPeripheralReceipt,
    clearLivingReceipt,
    adjustMasterVolumeByStep,
    onVolumeTrackPointerDown,
    onVolumeTrackPointerMove,
    onVolumeTrackPointerUp,
    handleToggleAudioMute,
    toggleOrcaQuickCard,
    closeOrcaQuickCard,
    onOrcaSatHoverEnter,
    onOrcaSatHoverLeave,
    onQuickCardHoverEnter,
    onQuickCardHoverLeave,
    onQuickCardDragStart,
    onQuickCardDragMove,
    onQuickCardDragEnd,
    handleCycleSiteExit,
    onFocusOrca,
    onOpenQuestionCard,
    setLivingPreview,
    resetLivingPreview
  }
}
