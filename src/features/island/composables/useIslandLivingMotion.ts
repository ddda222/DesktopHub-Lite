/**
 * useIslandLivingMotion — 灵动岛四维日常生命感与克制物理驱动 Composable。
 *
 * 职责：
 * - 桌面真实数据源接入：系统主音量外部变化 (`island-volume-feedback`)、活跃音频播放态 (`island-audio-playback`)、
 *   文本复制微回执 (`island-copy-feedback`)、浏览器重点站点出口低频同步 (`flclash_get_active_site_context`)；
 * - 主胶囊内部紧凑 4 柱有机声波图标（播放时显现、点击静音、停播 ~2.5s 后平滑淡出收回），无任何外置小圆球；
 * - 主胶囊内部 Orca 实时状态（眨眼小机器人 + 秒表 / 等你拍板）、任务归零 2.2s 完成回执与紧凑 Orca 任务速览微卡；
 * - Ctrl+C 复制回执自动锁定触发瞬间的主胶囊宽度，内容区弹性截断，零宽度跳动；
 * - 横向音量条 1:1 左右拖拽 + Apple 对数橡皮筋回弹（仅写独立 CSS 自定义变量，绝不覆盖 GSAP 内联宽高）。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'
import {
  createAppleSpring,
  impulseAppleSpring,
  projectVelocity,
  rubberBand,
  setAppleSpringTarget,
  stepAppleSpring
} from '@/lib/appleSpring'
import { invokeHost, listenHost, type OrcaStatusSnapshot, type PeripheralBattery } from '@/lib/desktop/desktop'
import { livingMotion as livingMotionRegistry, state } from '@/store'
import {
  cycleNextSiteTarget,
  formatStopwatch,
  formatVolumePercent,
  resolveOrcaActivitySummary,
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
  telemetry?: TelemetrySnapshot | null
  peripherals?: PeripheralBattery[] | null
  quickOcr?: boolean
  wechatAttention?: boolean
  triggerWechatPulse?: boolean
}

export interface UseIslandLivingMotionOptions {
  isDesktop: boolean
  panelEl: Ref<HTMLElement | null>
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
  /** 获取当前收起态胶囊宽度（供 Ctrl+C 复制回执锁定当前宽度不变）。 */
  getCurrentCapsuleWidth: () => number
  /** 取消 Orca 双账号环悬停计时器（打开速览微卡时双保险防劫持）。 */
  onCancelOrcaRingHover?: () => void
  onRequestQueueGeometry: () => void
  onOpenRoutingPanel: () => void
  onFocusOrca: () => void
  onOpenQuestionCard: () => void
  onApplyPreviewTelemetry?: (sample: TelemetrySnapshot | null) => void
  onApplyPreviewPeripherals?: (devices: PeripheralBattery[] | null) => void
  isDisposed: () => boolean
}

export function useIslandLivingMotion(options: UseIslandLivingMotionOptions) {
  const {
    isDesktop,
    panelEl,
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
    getCurrentCapsuleWidth,
    onCancelOrcaRingHover,
    onRequestQueueGeometry,
    onOpenRoutingPanel,
    onFocusOrca,
    onOpenQuestionCard,
    onApplyPreviewTelemetry,
    onApplyPreviewPeripherals,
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
  const spShiftX = createAppleSpring(0, 0.38, 0.28)
  const spStretchX = createAppleSpring(1, 0.36, 0.26)
  const spVolFill = createAppleSpring(64, 0.26, 0.08)

  // 响应式物理帧投影（仅在物理活动时更新，静止时 0 触发）
  const shiftX = ref(0)
  const stretchX = ref(1)
  const volFill = ref(64)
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
  let hoverLeaveQuickCardTimer: ReturnType<typeof setTimeout> | undefined
  let physicsRaf = 0
  let lastFrameTs = 0
  let wavePhase = 0
  let prevOrcaBusy = false
  let lastKnownOrcaCount = 0

  let stopVolumeListen: (() => void) | undefined
  let stopPlaybackListen: (() => void) | undefined
  let stopCopyListen: (() => void) | undefined

  const orcaStopwatchText = computed(() => formatStopwatch(orcaElapsedSeconds.value))
  const volumePercentText = computed(() => formatVolumePercent(systemVolume.value, audioMuted.value))

  /** 仅通过独立 CSS 自定义变量同步超界拖拽橡皮筋横向位移，绝不缩放宽度、绝不碰 GSAP 托管的内联宽高。 */
  function syncMainMotionVars(sx: number): void {
    const el = panelEl.value
    const active = !motionReduced.value && !expanded.value && !tucked.value && Math.abs(sx) >= 0.08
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
      el.style.setProperty('--living-shift-x', `${sx.toFixed(2)}px`)
      el.style.setProperty('--living-scale-x', '1')
      el.style.setProperty('--living-scale-y', '1')
      hasMainMotion.value = true
    }
  }

  function kickImpulse(dir: number, strength = 1): void {
    if (motionReduced.value) return
    // 收起态严格锁定 0px 宽度变化：仅保留极轻横向动量微位移，绝不拉伸胶囊宽度。
    impulseAppleSpring(spShiftX, dir * 120 * strength, motionReduced.value)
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
    livingReceipt.value = { ...receipt, durationMs }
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

  /** 解析复制回执应锁定的收起态主胶囊宽度：连续复制沿用既有锁宽，首次触发锁定当前实测/布局宽度。 */
  function resolveCopyLockedWidth(): number {
    const existing = livingReceipt.value
    if (existing?.kind === 'copy' && typeof existing.lockedWidth === 'number' && existing.lockedWidth > 0) {
      return existing.lockedWidth
    }
    const width = getCurrentCapsuleWidth()
    return Number.isFinite(width) && width > 0 ? Math.round(width) : 0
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
    const lockedWidth = resolveCopyLockedWidth()
    showLivingReceipt(
      {
        kind: 'copy',
        key: `copy-${Date.now()}`,
        charCount,
        isUrl,
        preview,
        lockedWidth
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
    setAppleSpringTarget(spStretchX, 1, motionReduced.value)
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

  /** 点击主胶囊内声波小图标：一键切换系统静音并弹出横向音量回执。 */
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

  /** 点击胶囊内 Orca 状态块：展开/收起紧凑 Orca 任务速览微卡。 */
  function toggleOrcaQuickCard(): void {
    if (!living.value.orcaBusy) return
    clearTimeout(hoverLeaveQuickCardTimer)
    if (!orcaQuickCardOpen.value) {
      onCancelOrcaRingHover?.()
      orcaAccountCardOpen.value = false
      clearLivingReceipt()
      orcaQuickCardOpen.value = true
    } else {
      orcaQuickCardOpen.value = false
    }
    onRequestQueueGeometry()
  }

  function closeOrcaQuickCard(): void {
    clearTimeout(hoverLeaveQuickCardTimer)
    if (!orcaQuickCardOpen.value) return
    orcaQuickCardOpen.value = false
    quickCardPullY.value = 0
    onRequestQueueGeometry()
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

  /** 点击收起态浏览器站点出口标签：快捷切出口并弹出路径绘制回执（无候选则打开分流面板）。 */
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

    const m1 = stepAppleSpring(spShiftX, dt, { reduced, positionEpsilon: 0.05, velocityEpsilon: 0.08 })
    const m2 = stepAppleSpring(spStretchX, dt, { reduced, positionEpsilon: 0.002, velocityEpsilon: 0.005 })
    const m3 = stepAppleSpring(spVolFill, dt, { reduced, positionEpsilon: 0.08, velocityEpsilon: 0.1 })

    shiftX.value = spShiftX.x
    stretchX.value = 1
    syncMainMotionVars(spShiftX.x)
    volFill.value = Math.max(0, Math.min(100, spVolFill.x))

    // 有机 4 柱声波仅在胶囊内声波图标可见、非回执遮盖、未静音且未开减弱动效时推进
    const eqRunning = !reduced && !livingReceipt.value && living.value.showInlineAudioEqualizer && audioPlaying.value && !audioMuted.value
    if (eqRunning) {
      wavePhase += dt * 7.8
      eqScales.value = [
        0.26 + 0.74 * (0.5 + 0.5 * Math.sin(wavePhase * 1.0)),
        0.26 + 0.74 * (0.5 + 0.5 * Math.sin(wavePhase * 1.22 + 1.4)),
        0.26 + 0.74 * (0.5 + 0.5 * Math.sin(wavePhase * 1.44 + 2.8)),
        0.26 + 0.74 * (0.5 + 0.5 * Math.sin(wavePhase * 1.66 + 4.2))
      ]
    } else if (audioMuted.value || reduced) {
      eqScales.value = [0.28, 0.48, 0.38, 0.28]
    }

    const stillActive = m1 || m2 || m3 || eqRunning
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
      stepPhysicsFrame(performance.now())
      return
    }
    if (!physicsRaf && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      lastFrameTs = performance.now()
      physicsRaf = window.requestAnimationFrame(stepPhysicsFrame)
    }
  }

  // 监听胶囊内声波显隐、回执态、静音与减弱动效，按需启停 rAF
  watch(
    () => [living.value.showInlineAudioEqualizer, Boolean(livingReceipt.value), audioPlaying.value, audioMuted.value, motionReduced.value] as const,
    () => {
      ensurePhysicsRaf()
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
      syncMainMotionVars(0)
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
      if (patch.orcaQuickCardOpen) {
        onCancelOrcaRingHover?.()
        orcaAccountCardOpen.value = false
      }
      orcaQuickCardOpen.value = patch.orcaQuickCardOpen
    }
    if (patch.activeSiteExit !== undefined) {
      activeSiteExit.value = patch.activeSiteExit
    }
    if (patch.telemetry !== undefined) {
      onApplyPreviewTelemetry?.(patch.telemetry)
    } else if (typeof patch.downloading === 'boolean') {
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
    if (patch.peripherals !== undefined) {
      onApplyPreviewPeripherals?.(patch.peripherals)
    }
    if (typeof patch.quickOcr === 'boolean') {
      quickOcrClip.value = patch.quickOcr
        ? { clipId: `preview-ocr-${Date.now()}`, width: 1280, height: 720 }
        : null
    }
    if (typeof patch.wechatAttention === 'boolean') {
      state.ui.wechatEnabled = true
      state.ui.wechatAttention = patch.wechatAttention
    }
    if (patch.triggerWechatPulse) {
      state.ui.wechatEnabled = true
      state.ui.wechatAttention = true
      state.ui.wechatEvent = (state.ui.wechatEvent || 0) + 1
    }
    ensurePhysicsRaf()
    onRequestQueueGeometry()
  }

  function resetLivingPreview(): void {
    prevOrcaBusy = false
    lastKnownOrcaCount = 0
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
    shiftX.value = 0
    stretchX.value = 1
    syncMainMotionVars(0)
    quickOcrClip.value = null
    state.ui.wechatAttention = false
    onApplyPreviewTelemetry?.(null)
    onApplyPreviewPeripherals?.(null)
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
        const lockedWidth = resolveCopyLockedWidth()
        showLivingReceipt(
          {
            kind: 'copy',
            key: `copy-${Date.now()}`,
            charCount: payload.charCount,
            isUrl: payload.isUrl,
            preview: payload.preview,
            lockedWidth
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

    // 注册浏览器/测试控制钩子到 store.livingMotion（window.__hub.livingMotion 可直接访问）
    Object.assign(livingMotionRegistry, {
      setLivingPreview,
      triggerVolumeReceipt,
      triggerCopyReceipt,
      triggerRouteReceipt,
      triggerOrcaDoneReceipt,
      triggerPeripheralReceipt,
      clearLivingReceipt,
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
        activeSiteExit: activeSiteExit.value
      })
    })
  })

  onBeforeUnmount(() => {
    clearReceiptTimer()
    clearTimeout(volPendingInvokeTimer)
    clearTimeout(hoverLeaveQuickCardTimer)
    clearInterval(orcaStopwatchTimer)
    clearInterval(sitePollTimer)
    if (physicsRaf && typeof window !== 'undefined') {
      window.cancelAnimationFrame(physicsRaf)
      physicsRaf = 0
    }
    stopVolumeListen?.()
    stopPlaybackListen?.()
    stopCopyListen?.()
    syncMainMotionVars(0)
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
    shiftX,
    stretchX,
    volFill,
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
