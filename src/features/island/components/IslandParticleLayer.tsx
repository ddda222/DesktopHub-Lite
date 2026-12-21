/**
 * 灵动岛统一共享纳米微晶微粒画布层（`IslandParticleLayer`）。
 *
 * 架构与约束：
 * - 整岛共享唯一一块 `pointer-events: none` 的透明 `<canvas>`（z-[14]），静息自动缩回 `1×1 + display: none`；
 * - 全量接入 `NanoScheduler` P1–P6 优先级矩阵：
 *   - P6 `lifecycle.startupCoalesce`（`coalesceActive` 外部独占抢占，自动挂起 P1 与抢占低优）；
 *   - P5 `intake.dropGravity`（悬停捕获舱 + 松手坍缩封口 + 移开取消，正式走调度器）；
 *   - P4 `shell.morph`（展开/收起双向逆向接管 + 包络锁防收起裁切 + `ResizeObserver` 缓存实时壳体边界）；
 *   - P3 `nav.tabSweep` / `receipt.inPlaceWipe`（顶栏 `data-page` 精准尾迹 + 14° 斜切共线裁切 / 原位微晶刷写）；
 *   - P2 `notify.edgeLock`（边缘掠过 + 真实微图标坐标汇聚 + 平滑同源合并 + 零渐变余烬倒计时）；
 *   - P1 `agent.orbitStream`（共享连续相位低频轨道流 + 完成收束封光与 `done` 回执去重避让）；
 * - 帧循环严格零 DOM 几何测量、零 React `setState`、零 IPC；预览结束严格还原用户开关态。
 */
import { useEffect, useRef } from 'react'
import { listenHost } from '@/lib/desktop/desktop'
import {
  createNotifyEmberHook,
  emitRegisteredParticle,
  ParticleEngine,
  resolveNotifyColorSlot,
  subscribeIslandParticles,
  type DropGravityBounds,
  type LiveStageMetrics,
  type NanoContourShape,
  type NanoContourSpec,
  type NotifyEmberState,
  type RectBox,
} from '@/lib/particles'
import type { NotchAnchor } from '../notchPath'
import { GOLDEN_PULSE_MS, type NotificationPulseItem } from '../notificationPulse'
import type { LivingReceipt } from '../livingMotion'

export type AgentOrbitPhase = 'working' | 'waiting' | 'blocked' | 'idle'

export interface IslandParticleLayerProps {
  /** 是否允许绘制（综合 `appearance.particleEffects`、`!motionReduced`、`!tucked` 与可见态） */
  enabled: boolean
  reducedMotion?: boolean
  windowVisible?: boolean
  /** P6 开机/预览纳米聚合是否正在独占执行 */
  coalesceActive?: boolean
  theme?: string
  shape: NanoContourShape
  anchor?: NotchAnchor
  expanded: boolean
  tucked?: boolean
  directJump?: boolean
  /** 画布覆盖的面板总宽高（split 展开态为顶壳 + 8px 缝隙 + 下层卡片总包络） */
  width: number
  height: number
  topShellHeight: number
  /** split 形态下顶壳与下层悬浮卡片的精确局部矩形 */
  topShellRect: RectBox
  cardShellRect?: RectBox
  cornerRadius: number
  /** 收起态内容安全框（严格跟随真实 CSS 内边距与 scale） */
  safeRect: RectBox
  /** 顶栏分类切换相关 */
  activePage: string
  paneDir: 1 | -1
  auxiliaryViewActive?: boolean
  pageSwitchDurationMs?: number
  getChromeEl?: () => HTMLElement | null
  getPaneEl?: () => HTMLElement | null
  getPanelEl?: () => HTMLElement | null
  getTopShellEl?: () => HTMLElement | null
  getCardShellEl?: () => HTMLElement | null
  /** 场景 4：瞬态回执、快捷 OCR、验证码、音量 */
  livingReceipt: LivingReceipt | null
  showQuickOcr?: boolean
  showQuickCode: boolean
  copyingQuickCode: boolean
  volumeFillPercent: number
  volumeDragging: boolean
  audioMuted: boolean
  /** 场景 3：文件拖放捕获舱 */
  dropZoneMorphActive: boolean
  receivingFiles: boolean
  dropZoneRect?: DropGravityBounds
  dropZoneFrameRadius?: number
  /** 场景 5：通知脉冲、邮件、微信、系统通知、智能体待答 */
  activePulseBanner: NotificationPulseItem | null
  showInlineMailAttention?: boolean
  ordinaryMailCount?: number
  showInlineWechatAttention?: boolean
  sysNotifToastSeq?: number
  pendingPromptCount?: number
  /** 场景 6：智能体运行态 */
  orcaPhase?: AgentOrbitPhase
}

const VOLUME_THROTTLE_MS = 35
const SPLIT_GAP_PX = 8

type PreviewKind =
  | 'copy'
  | 'drop'
  | 'notify'
  | 'code'
  | 'volume'
  | 'route'
  | 'shell'
  | 'tab'
  | 'agent'
  | 'ocr'

export function IslandParticleLayer(props: IslandParticleLayerProps) {
  const {
    enabled,
    reducedMotion = false,
    windowVisible = true,
    coalesceActive = false,
    theme = 'dark',
    shape,
    anchor = 'center',
    expanded,
    tucked = false,
    directJump = false,
    width,
    height,
    topShellHeight,
    topShellRect,
    cardShellRect,
    cornerRadius,
    safeRect,
    activePage,
    paneDir,
    auxiliaryViewActive = false,
    pageSwitchDurationMs = 170,
    getChromeEl,
    getPaneEl,
    getPanelEl,
    getTopShellEl,
    getCardShellEl,
    livingReceipt,
    showQuickOcr = false,
    showQuickCode,
    copyingQuickCode,
    dropZoneMorphActive,
    receivingFiles,
    dropZoneRect,
    dropZoneFrameRadius = 11,
    volumeFillPercent,
    volumeDragging,
    audioMuted,
    activePulseBanner,
    showInlineMailAttention = false,
    ordinaryMailCount = 0,
    showInlineWechatAttention = false,
    sysNotifToastSeq = 0,
    pendingPromptCount = 0,
    orcaPhase = 'idle',
  } = props

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const engineRef = useRef<ParticleEngine | null>(null)

  const prevExpandedRef = useRef(expanded)
  const prevWidthRef = useRef(width)
  const prevHeightRef = useRef(height)
  const prevTopRectRef = useRef<RectBox>(topShellRect)
  const prevCardRectRef = useRef<RectBox | undefined>(cardShellRect)
  const prevPageRef = useRef(activePage)
  const prevReceiptKeyRef = useRef<string | null>(null)
  const prevPulseKeyRef = useRef<string | null>(null)
  const prevQuickOcrRef = useRef(showQuickOcr)
  const prevQuickCodeRef = useRef(showQuickCode)
  const prevCopyingCodeRef = useRef(copyingQuickCode)
  const prevDropActiveRef = useRef(dropZoneMorphActive)
  const wasReceivingFilesRef = useRef(receivingFiles)
  const lastValidDropRectRef = useRef<DropGravityBounds | undefined>(dropZoneRect)
  const lastValidDropRadiusRef = useRef<number>(dropZoneFrameRadius)
  const prevVolumeRef = useRef<number>(volumeFillPercent)
  const prevMutedRef = useRef<boolean>(audioMuted)
  const lastVolumeEmitMsRef = useRef(0)
  const volumeTrackRectRef = useRef<RectBox | undefined>(undefined)
  const prevMailCountRef = useRef(ordinaryMailCount)
  const prevMailAttnRef = useRef(showInlineMailAttention)
  const prevWechatAttnRef = useRef(showInlineWechatAttention)
  const prevSysToastSeqRef = useRef(sysNotifToastSeq)
  const prevPendingPromptRef = useRef(pendingPromptCount)
  const prevOrcaPhaseRef = useRef<AgentOrbitPhase>(orcaPhase)
  const suppressDoneReceiptUntilRef = useRef(0)
  const previewActiveRef = useRef(false)

  const effectiveEnabled = enabled && !reducedMotion && !tucked && windowVisible && !coalesceActive
  const effectiveEnabledRef = useRef(effectiveEnabled)
  effectiveEnabledRef.current = effectiveEnabled

  // 纯内存实时壳体矩形缓存（仅由 ResizeObserver 写入，帧循环 0 DOM 测量）
  const liveStageRef = useRef<LiveStageMetrics | null>(null)

  const dropStateRef = useRef<{
    receiving: boolean
    pointerRatioX: number
    bounds?: DropGravityBounds
    frameRadius?: number
    theme?: string
  }>({
    receiving: receivingFiles,
    pointerRatioX: 0.5,
    bounds: dropZoneRect,
    frameRadius: dropZoneFrameRadius,
    theme,
  })
  dropStateRef.current.receiving = receivingFiles
  dropStateRef.current.theme = theme
  if (dropZoneRect) {
    dropStateRef.current.bounds = dropZoneRect
    dropStateRef.current.frameRadius = dropZoneFrameRadius
    lastValidDropRectRef.current = dropZoneRect
    lastValidDropRadiusRef.current = dropZoneFrameRadius
  }
  if (dropZoneMorphActive && receivingFiles) {
    wasReceivingFilesRef.current = true
  }

  const emberStateRef = useRef<
    NotifyEmberState & { theme?: string; safeRect?: RectBox; topShellHeight?: number }
  >({
    active: false,
    ratio: 0,
    paused: false,
    color: 'accent',
    theme,
    safeRect,
    topShellHeight,
  })
  emberStateRef.current.theme = theme
  emberStateRef.current.safeRect = safeRect
  emberStateRef.current.topShellHeight = topShellHeight

  const buildContourSpec = (): NanoContourSpec => {
    const isSplit = shape === 'split'
    const mainRect = isSplit
      ? {
          x: topShellRect.left,
          y: topShellRect.top,
          w: Math.max(24, topShellRect.width),
          h: Math.max(18, topShellRect.height),
          cornerRadius,
        }
      : {
          x: 0,
          y: 0,
          w: Math.max(24, width),
          h: Math.max(18, height),
          cornerRadius,
        }
    return {
      shape,
      anchor,
      expandRatio: expanded ? 1 : 0,
      rect: mainRect,
      cardRect:
        isSplit && cardShellRect && cardShellRect.height >= 16
          ? {
              x: cardShellRect.left,
              y: cardShellRect.top,
              w: Math.max(24, cardShellRect.width),
              h: cardShellRect.height,
              cornerRadius: Math.min(18, cornerRadius),
            }
          : undefined,
    }
  }

  /** 一次性测量元素相对面板的局部矩形（仅在事件触发瞬间调用，帧循环绝不调用）。 */
  const measureLocalRect = (selector: string): RectBox | undefined => {
    const panelEl = getPanelEl?.()
    if (!panelEl) return undefined
    const targetEl = panelEl.querySelector<HTMLElement>(selector)
    if (!targetEl) return undefined
    const pr = panelEl.getBoundingClientRect()
    const tr = targetEl.getBoundingClientRect()
    if (tr.width < 2 || tr.height < 2) return undefined
    return {
      left: tr.left - pr.left,
      top: tr.top - pr.top,
      width: tr.width,
      height: tr.height,
    }
  }

  /** 按通知来源一次性解析目标微图标中心坐标（禁用硬编码盲猜）。 */
  const resolveNotifyTargetCenter = (
    source: 'wechat' | 'mail' | 'orca' | 'notice' | 'system' | 'prompt',
    isExpanded: boolean
  ): { targetX?: number; targetY?: number } => {
    let rect: RectBox | undefined
    if (isExpanded) {
      rect = measureLocalRect('.d-item[data-page="notifications"]')
    } else if (source === 'wechat') {
      rect = measureLocalRect('.living-inline-wechat-btn') ?? measureLocalRect('.capsule-pulse-icon')
    } else if (source === 'mail') {
      rect = measureLocalRect('.living-inline-mail-btn') ?? measureLocalRect('.capsule-pulse-icon')
    } else if (source === 'orca') {
      rect = measureLocalRect('.living-inline-orca-btn') ?? measureLocalRect('.capsule-pulse-icon')
    } else if (source === 'prompt') {
      rect = measureLocalRect('.capsule-prompt-dot') ?? measureLocalRect('.living-inline-orca-btn')
    } else {
      rect = measureLocalRect('.capsule-pulse-icon') ?? measureLocalRect('.capsule-zone-right')
    }
    if (!rect) return {}
    return {
      targetX: rect.left + rect.width * 0.5,
      targetY: rect.top + rect.height * 0.5,
    }
  }

  // 1. 初始化并维护单一 ParticleEngine 实例与设置页预览监听
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const engine = new ParticleEngine(canvas, theme)
    engineRef.current = engine
    engine.setReducedMotion(reducedMotion)
    engine.setHidden(!windowVisible)
    engine.setEnabled(effectiveEnabled)
    engine.setLiveStageProvider(() => liveStageRef.current)
    engine.resize(width, height, cornerRadius)
    engine.setContour(buildContourSpec(), safeRect)

    const unsub = subscribeIslandParticles((event) => {
      if (!engineRef.current) return
      emitRegisteredParticle(engineRef.current.getEmitContext(), event.id, event.payload)
    })

    let previewTimers: number[] = []
    const clearPreview = (restoreEnabled: boolean) => {
      for (const id of previewTimers) window.clearTimeout(id)
      previewTimers = []
      engine.cancelChannel('intake.dropGravity')
      engine.clearContinuous('preview-ember')
      if (previewActiveRef.current && restoreEnabled) {
        previewActiveRef.current = false
        engine.setEnabled(effectiveEnabledRef.current)
      }
    }

    let unlistenPreview: (() => void) | null = null
    let mounted = true
    void listenHost<{ kind: PreviewKind }>('island-particle-preview', ({ kind }) => {
      const eng = engineRef.current
      if (!eng) return
      clearPreview(false)
      previewActiveRef.current = true
      eng.setEnabled(true)
      const ctx = eng.getEmitContext()

      const scheduleRestore = (delayMs: number) => {
        previewTimers.push(
          window.setTimeout(() => {
            if (!mounted) return
            previewActiveRef.current = false
            eng.setEnabled(effectiveEnabledRef.current)
          }, delayMs)
        )
      }

      if (kind === 'copy') {
        emitRegisteredParticle(ctx, 'intake.copySuction', { preview: '#dfe2e8' })
        scheduleRestore(320)
      } else if (kind === 'ocr') {
        emitRegisteredParticle(ctx, 'receipt.inPlaceWipe', { kind: 'ocr', safeRect: ctx.safeRect })
        scheduleRestore(320)
      } else if (kind === 'drop') {
        const st = {
          receiving: true,
          pointerRatioX: 0.5,
          bounds: lastValidDropRectRef.current ?? dropStateRef.current.bounds,
          frameRadius: lastValidDropRadiusRef.current,
        }
        emitRegisteredParticle(ctx, 'intake.dropGravity', {
          mode: 'hover',
          receiving: true,
          getHoverState: () => st,
        })
        previewTimers.push(
          window.setTimeout(() => {
            eng.cancelChannel('intake.dropGravity')
            emitRegisteredParticle(eng.getEmitContext(), 'intake.dropGravity', {
              mode: 'drop',
              bounds: st.bounds,
              frameRadius: st.frameRadius,
            })
            scheduleRestore(420)
          }, 1100)
        )
      } else if (kind === 'notify') {
        emitRegisteredParticle(ctx, 'notify.edgeLock', {
          source: 'wechat',
          tone: 'success',
          mergeKey: 'preview:notify',
        })
        scheduleRestore(650)
      } else if (kind === 'code') {
        emitRegisteredParticle(ctx, 'notify.codeFocus', { phase: 'arrive' })
        previewTimers.push(
          window.setTimeout(() => {
            emitRegisteredParticle(eng.getEmitContext(), 'notify.codeFocus', { phase: 'copy' })
            scheduleRestore(360)
          }, 420)
        )
      } else if (kind === 'volume') {
        const steps = [24, 40, 56, 72, 86]
        steps.forEach((pct, idx) => {
          previewTimers.push(
            window.setTimeout(() => {
              emitRegisteredParticle(eng.getEmitContext(), 'flow.volumeTrail', {
                percent: pct,
                delta: 16,
                muted: false,
                trackRect: measureLocalRect('.living-vol-track'),
              })
            }, idx * 75)
          )
        })
        scheduleRestore(steps.length * 75 + 320)
      } else if (kind === 'route') {
        emitRegisteredParticle(ctx, 'flow.edgeSweep', { color: 'accent', direction: 'ltr' })
        scheduleRestore(320)
      } else if (kind === 'shell') {
        const collapsedH = Math.min(36, ctx.height)
        const targetH = Math.max(collapsedH + 120, ctx.height)
        eng.lockEnvelope(ctx.width, targetH)
        emitRegisteredParticle(eng.getEmitContext(), 'shell.morph', {
          mode: 'expand',
          shape: ctx.contour.shape,
          anchor: ctx.contour.anchor,
          startRect: { left: 0, top: 0, width: ctx.width, height: collapsedH },
          targetRect: { left: 0, top: 0, width: ctx.width, height: targetH },
          cornerRadius: ctx.cornerRadius,
        })
        previewTimers.push(
          window.setTimeout(() => {
            eng.lockEnvelope(ctx.width, targetH)
            emitRegisteredParticle(eng.getEmitContext(), 'shell.morph', {
              mode: 'collapse',
              shape: ctx.contour.shape,
              anchor: ctx.contour.anchor,
              startRect: { left: 0, top: 0, width: ctx.width, height: targetH },
              targetRect: { left: 0, top: 0, width: ctx.width, height: collapsedH },
              cornerRadius: ctx.cornerRadius,
            })
            scheduleRestore(360)
          }, 520)
        )
      } else if (kind === 'tab') {
        const w = Math.max(120, ctx.width - 24)
        const h = Math.max(80, ctx.height - 44)
        emitRegisteredParticle(ctx, 'nav.tabSweep', {
          direction: 1,
          fromTabRect: { left: 16, top: 8, width: 32, height: 24 },
          toTabRect: { left: Math.min(w - 36, 128), top: 8, width: 32, height: 24 },
          paneRect: { left: 12, top: 40, width: w, height: h },
          durationMs: 170,
        })
        scheduleRestore(320)
      } else if (kind === 'agent') {
        emitRegisteredParticle(ctx, 'agent.orbitStream', { phase: 'working' })
        previewTimers.push(
          window.setTimeout(() => {
            eng.cancelChannel('agent.orbitStream')
            emitRegisteredParticle(eng.getEmitContext(), 'agent.orbitStream', { phase: 'complete' })
            scheduleRestore(500)
          }, 1800)
        )
      }
    }).then((off) => {
      if (!mounted) off()
      else unlistenPreview = off
    })

    return () => {
      mounted = false
      clearPreview(false)
      unlistenPreview?.()
      unsub()
      engine.destroy()
      engineRef.current = null
    }
    // 仅在首次挂载时创建引擎，其余变化由独立 effect 增量同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 2. 通过 ResizeObserver 缓存实时壳体矩形（仅在展开/收起或形态变化时挂载，帧内 0 DOM 读取）
  useEffect(() => {
    const panelEl = getPanelEl?.()
    if (!panelEl || typeof ResizeObserver === 'undefined') return
    const updateCache = () => {
      const pr = panelEl.getBoundingClientRect()
      if (pr.width < 8 || pr.height < 8) return
      const topEl = getTopShellEl?.()
      const cardEl = getCardShellEl?.()
      const tr = topEl?.getBoundingClientRect()
      const cr = cardEl?.getBoundingClientRect()
      liveStageRef.current = {
        panelW: pr.width,
        panelH: pr.height,
        topX: tr ? tr.left - pr.left : 0,
        topY: tr ? tr.top - pr.top : 0,
        topW: tr ? tr.width : pr.width,
        topH: tr ? tr.height : pr.height,
        cardX: cr ? cr.left - pr.left : 0,
        cardY: cr ? cr.top - pr.top : 0,
        cardW: cr ? cr.width : 0,
        cardH: cr ? cr.height : 0,
      }
    }
    updateCache()
    const ro = new ResizeObserver(updateCache)
    ro.observe(panelEl)
    const topEl = getTopShellEl?.()
    const cardEl = getCardShellEl?.()
    if (topEl) ro.observe(topEl)
    if (cardEl) ro.observe(cardEl)
    return () => ro.disconnect()
  }, [getPanelEl, getTopShellEl, getCardShellEl, shape, expanded])

  // 3. P6 开机 / 预览纳米聚合独占抢占（自动挂起 P1，完成后平滑 120ms 恢复）
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    if (coalesceActive) {
      engine.beginExternalPreempt('lifecycle.startupCoalesce', 'startup-coalesce')
    } else {
      engine.endExternalPreempt('startup-coalesce')
    }
  }, [coalesceActive])

  // 4. 同步总开关、减弱动效、可见性、主题、形态轮廓与几何尺寸
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    engine.setTheme(theme)
    engine.setReducedMotion(reducedMotion)
    engine.setHidden(!windowVisible)
    if (!previewActiveRef.current) {
      engine.setEnabled(effectiveEnabled)
    }
    engine.resize(width, height, cornerRadius)
    engine.setContour(buildContourSpec(), safeRect)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    effectiveEnabled,
    reducedMotion,
    windowVisible,
    theme,
    shape,
    anchor,
    expanded,
    width,
    height,
    topShellHeight,
    topShellRect.left,
    topShellRect.top,
    topShellRect.width,
    topShellRect.height,
    cardShellRect?.left,
    cardShellRect?.top,
    cardShellRect?.width,
    cardShellRect?.height,
    cornerRadius,
    safeRect.left,
    safeRect.top,
    safeRect.width,
    safeRect.height,
  ])

  // 5. 场景 1：监听展开 / 收起触发双向纳米甲片延展与退甲收束（锁包络防收起截断）
  useEffect(() => {
    const wasExpanded = prevExpandedRef.current
    const prevW = prevWidthRef.current
    const prevH = prevHeightRef.current
    const prevTopRect = prevTopRectRef.current
    const prevCardRect = prevCardRectRef.current
    prevExpandedRef.current = expanded
    prevWidthRef.current = width
    prevHeightRef.current = height
    prevTopRectRef.current = topShellRect
    prevCardRectRef.current = cardShellRect

    const engine = engineRef.current
    if (!engine || !effectiveEnabled || wasExpanded === expanded || dropZoneMorphActive) return

    // 锁定最大包络，确保收起瞬间 React 把 height 缩回 36px 时退甲动画不被裁切！
    const envW = Math.max(prevW, width)
    const envH = Math.max(prevH, height)
    engine.lockEnvelope(envW, envH)

    const activeCardRect = expanded ? cardShellRect : prevCardRect
    const activeTopRect = expanded ? topShellRect : prevTopRect
    const cardTopFallback = topShellRect.top + topShellRect.height + SPLIT_GAP_PX
    const cardHFallback = Math.max(0, envH - cardTopFallback)
    const splitCardBox =
      shape === 'split'
        ? activeCardRect ??
          (cardHFallback >= 16
            ? { left: 0, top: cardTopFallback, width: envW, height: cardHFallback }
            : undefined)
        : undefined

    emitRegisteredParticle(engine.getEmitContext(), 'shell.morph', {
      mode: expanded ? 'expand' : 'collapse',
      shape,
      anchor,
      startRect: { left: 0, top: 0, width: Math.max(24, prevW), height: Math.max(20, prevH) },
      targetRect: { left: 0, top: 0, width: Math.max(24, width), height: Math.max(20, height) },
      topShellRect: shape === 'split' ? activeTopRect : undefined,
      cardRect: splitCardBox,
      cornerRadius,
      directJump,
      getLiveStageRect: () => liveStageRef.current,
    })
  }, [
    expanded,
    effectiveEnabled,
    dropZoneMorphActive,
    shape,
    anchor,
    width,
    height,
    topShellRect,
    cardShellRect,
    cornerRadius,
    directJump,
  ])

  // 6. 场景 2：监听顶栏 9 分类切换触发微晶扫掠重组（精确匹配 data-page={section.value}）
  useEffect(() => {
    const prevPage = prevPageRef.current
    prevPageRef.current = activePage
    const engine = engineRef.current
    if (!engine || !effectiveEnabled || !expanded || prevPage === activePage) return

    const panelEl = getPanelEl?.()
    const chromeEl = getChromeEl?.()
    const paneEl = getPaneEl?.()
    const panelRect = panelEl?.getBoundingClientRect()

    let fromTabRect: RectBox | undefined
    let toTabRect: RectBox | undefined
    if (!auxiliaryViewActive && chromeEl && panelRect) {
      const items = chromeEl.querySelectorAll<HTMLElement>('.d-item[data-page]')
      for (let i = 0; i < items.length; i++) {
        const el = items[i]
        const key = el.dataset.page
        if (!key) continue
        if (key === prevPage || key === activePage) {
          const r = el.getBoundingClientRect()
          if (r.width < 2 || r.height < 2) continue
          const local: RectBox = {
            left: r.left - panelRect.left,
            top: r.top - panelRect.top,
            width: r.width,
            height: r.height,
          }
          if (key === prevPage) fromTabRect = local
          if (key === activePage) toTabRect = local
        }
      }
      // 兜底匹配当前 `.d-item.selected`
      if (!toTabRect) {
        const activeBtn = chromeEl.querySelector<HTMLElement>('.d-item.selected')
        if (activeBtn) {
          const r = activeBtn.getBoundingClientRect()
          if (r.width >= 2 && r.height >= 2) {
            toTabRect = {
              left: r.left - panelRect.left,
              top: r.top - panelRect.top,
              width: r.width,
              height: r.height,
            }
          }
        }
      }
    }

    let paneRect: RectBox = {
      left: 8,
      top: Math.max(36, topShellHeight + (shape === 'split' ? SPLIT_GAP_PX : 0)),
      width: Math.max(40, width - 16),
      height: Math.max(40, height - topShellHeight - 16),
    }
    if (paneEl && panelRect) {
      const pr = paneEl.getBoundingClientRect()
      if (pr.width >= 16 && pr.height >= 16) {
        paneRect = {
          left: pr.left - panelRect.left,
          top: pr.top - panelRect.top,
          width: pr.width,
          height: pr.height,
        }
      }
    }

    emitRegisteredParticle(engine.getEmitContext(), 'nav.tabSweep', {
      direction: paneDir,
      fromTabRect,
      toTabRect,
      paneRect,
      paneEl,
      durationMs: pageSwitchDurationMs,
    })
  }, [
    activePage,
    effectiveEnabled,
    expanded,
    paneDir,
    auxiliaryViewActive,
    pageSwitchDurationMs,
    getChromeEl,
    getPaneEl,
    getPanelEl,
    shape,
    topShellHeight,
    width,
    height,
  ])

  // 7. 场景 4：监听瞬态微回执（复制 / 分流 / 完成 / 外设原位刷写；避让智能体完成收束封光）
  useEffect(() => {
    const engine = engineRef.current
    if (!engine || !effectiveEnabled) {
      prevReceiptKeyRef.current = livingReceipt?.key ?? null
      return
    }
    if (!livingReceipt) {
      prevReceiptKeyRef.current = null
      volumeTrackRectRef.current = undefined
      return
    }
    if (livingReceipt.key === prevReceiptKeyRef.current) return
    prevReceiptKeyRef.current = livingReceipt.key

    const ctx = engine.getEmitContext()
    if (livingReceipt.kind === 'copy') {
      emitRegisteredParticle(ctx, 'intake.copySuction', { preview: livingReceipt.preview })
    } else if (livingReceipt.kind === 'route') {
      emitRegisteredParticle(ctx, 'flow.edgeSweep', { color: 'accent', direction: 'ltr' })
    } else if (livingReceipt.kind === 'done') {
      // 智能体 busy->idle 已在 450ms 内播放专属完成收束封光，跳过重复刷写防止撞车秒杀
      if (performance.now() < suppressDoneReceiptUntilRef.current) return
      emitRegisteredParticle(ctx, 'receipt.inPlaceWipe', { kind: 'done', safeRect })
    } else if (livingReceipt.kind === 'peripheral') {
      emitRegisteredParticle(ctx, 'receipt.inPlaceWipe', { kind: 'peripheral', safeRect })
    } else if (livingReceipt.kind === 'volume') {
      volumeTrackRectRef.current = measureLocalRect('.living-vol-track')
    }
  }, [effectiveEnabled, livingReceipt, safeRect])

  // 8. 场景 4：监听快捷 OCR 与验证码直拷上升沿（精准对齐按钮 DOM 中心）
  useEffect(() => {
    const engine = engineRef.current
    const wasOcr = prevQuickOcrRef.current
    const wasShowing = prevQuickCodeRef.current
    const wasCopying = prevCopyingCodeRef.current
    prevQuickOcrRef.current = showQuickOcr
    prevQuickCodeRef.current = showQuickCode
    prevCopyingCodeRef.current = copyingQuickCode

    if (!engine || !effectiveEnabled || expanded) return
    const ctx = engine.getEmitContext()
    if (showQuickOcr && !wasOcr) {
      const btn = measureLocalRect('.capsule-ocr-btn') ?? measureLocalRect('.capsule-ocr-actions')
      emitRegisteredParticle(ctx, 'receipt.inPlaceWipe', {
        kind: 'ocr',
        safeRect,
        focusX: btn ? btn.left + btn.width * 0.5 : undefined,
        focusY: btn ? btn.top + btn.height * 0.5 : undefined,
      })
    } else if (showQuickCode && !wasShowing) {
      const btn = measureLocalRect('.capsule-mail-code-btn')
      emitRegisteredParticle(ctx, 'notify.codeFocus', {
        phase: 'arrive',
        focusX: btn ? btn.left + btn.width * 0.5 : undefined,
        focusY: btn ? btn.top + btn.height * 0.5 : undefined,
      })
    } else if (copyingQuickCode && !wasCopying) {
      const btn = measureLocalRect('.capsule-mail-code-btn')
      emitRegisteredParticle(ctx, 'notify.codeFocus', {
        phase: 'copy',
        focusX: btn ? btn.left + btn.width * 0.5 : undefined,
        focusY: btn ? btn.top + btn.height * 0.5 : undefined,
      })
    }
  }, [effectiveEnabled, expanded, showQuickOcr, showQuickCode, copyingQuickCode, safeRect])

  // 9. 场景 4：监听音量调节与静音变化（35ms 节流发射，精准消费 `.living-vol-track`）
  useEffect(() => {
    const engine = engineRef.current
    const activeVolume = livingReceipt?.kind === 'volume' || volumeDragging
    const prevVol = prevVolumeRef.current
    const prevMuted = prevMutedRef.current
    prevVolumeRef.current = volumeFillPercent
    prevMutedRef.current = audioMuted

    if (!engine || !effectiveEnabled || !activeVolume) return
    const delta = volumeFillPercent - prevVol
    const muteChanged = audioMuted !== prevMuted
    if (Math.abs(delta) < 0.5 && !muteChanged) return

    const now = performance.now()
    if (!muteChanged && now - lastVolumeEmitMsRef.current < VOLUME_THROTTLE_MS) return
    lastVolumeEmitMsRef.current = now

    if (!volumeTrackRectRef.current) {
      volumeTrackRectRef.current = measureLocalRect('.living-vol-track')
    }
    emitRegisteredParticle(engine.getEmitContext(), 'flow.volumeTrail', {
      percent: volumeFillPercent,
      delta: muteChanged ? 0 : delta,
      muted: audioMuted,
      trackRect: volumeTrackRectRef.current,
    })
  }, [effectiveEnabled, livingReceipt, volumeDragging, volumeFillPercent, audioMuted])

  // 10. 场景 5：监听通知脉冲 + 严格约束于 safeRect 的零渐变余烬倒计时
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return

    if (!effectiveEnabled || !activePulseBanner || activePulseBanner.phase !== 'pulse') {
      emberStateRef.current.active = false
      engine.clearContinuous('notify-ember')
      if (!activePulseBanner) {
        prevPulseKeyRef.current = null
      }
      return
    }

    const slot = resolveNotifyColorSlot(activePulseBanner.source, activePulseBanner.tone)
    emberStateRef.current = {
      active: true,
      ratio: Math.max(0, Math.min(1, activePulseBanner.remainingMs / GOLDEN_PULSE_MS)),
      paused: activePulseBanner.paused,
      color: slot,
      theme,
      safeRect,
      topShellHeight,
    }
    engine.setContinuous('notify-ember', createNotifyEmberHook(() => emberStateRef.current))

    const pulseSig = `${activePulseBanner.id}:${activePulseBanner.updatedAt}`
    if (pulseSig !== prevPulseKeyRef.current) {
      prevPulseKeyRef.current = pulseSig
      const target = resolveNotifyTargetCenter(activePulseBanner.source, expanded)
      emitRegisteredParticle(engine.getEmitContext(), 'notify.edgeLock', {
        source: activePulseBanner.source,
        tone: activePulseBanner.tone,
        expanded,
        targetX: target.targetX,
        targetY: target.targetY,
        mergeKey: `pulse:${activePulseBanner.source}`,
      })
    }
  }, [effectiveEnabled, activePulseBanner, expanded, theme, safeRect, topShellHeight])

  // 11. 场景 5：监听普通新邮件、微信待关注、Windows 系统通知与智能体待答上升沿
  useEffect(() => {
    const prevMailCount = prevMailCountRef.current
    const prevMailAttn = prevMailAttnRef.current
    const prevWechatAttn = prevWechatAttnRef.current
    const prevSysSeq = prevSysToastSeqRef.current
    const prevPromptCount = prevPendingPromptRef.current

    prevMailCountRef.current = ordinaryMailCount
    prevMailAttnRef.current = showInlineMailAttention
    prevWechatAttnRef.current = showInlineWechatAttention
    prevSysToastSeqRef.current = sysNotifToastSeq
    prevPendingPromptRef.current = pendingPromptCount

    const engine = engineRef.current
    if (!engine || !effectiveEnabled) return
    const ctx = engine.getEmitContext()

    if (pendingPromptCount > prevPromptCount) {
      const target = resolveNotifyTargetCenter('prompt', expanded)
      emitRegisteredParticle(ctx, 'notify.edgeLock', {
        source: 'prompt',
        tone: 'warning',
        expanded,
        ...target,
        mergeKey: 'notify:prompt',
      })
    } else if (showInlineWechatAttention && !prevWechatAttn) {
      const target = resolveNotifyTargetCenter('wechat', expanded)
      emitRegisteredParticle(ctx, 'notify.edgeLock', {
        source: 'wechat',
        tone: 'success',
        expanded,
        ...target,
        mergeKey: 'notify:wechat',
      })
    } else if (
      ordinaryMailCount > prevMailCount ||
      (showInlineMailAttention && !prevMailAttn)
    ) {
      const target = resolveNotifyTargetCenter('mail', expanded)
      emitRegisteredParticle(ctx, 'notify.edgeLock', {
        source: 'mail',
        tone: 'accent',
        expanded,
        ...target,
        mergeKey: 'notify:mail',
      })
    } else if (sysNotifToastSeq > prevSysSeq) {
      const target = resolveNotifyTargetCenter('system', expanded)
      emitRegisteredParticle(ctx, 'notify.edgeLock', {
        source: 'system',
        tone: 'accent',
        expanded,
        ...target,
        mergeKey: 'notify:system',
      })
    }
  }, [
    effectiveEnabled,
    expanded,
    ordinaryMailCount,
    showInlineMailAttention,
    showInlineWechatAttention,
    sysNotifToastSeq,
    pendingPromptCount,
  ])

  // 12. 场景 3：监听文件拖放纳米捕获舱（正式走 P5 调度器 + 锁包络防坍缩压扁）
  useEffect(() => {
    const engine = engineRef.current
    const wasDropActive = prevDropActiveRef.current
    prevDropActiveRef.current = dropZoneMorphActive

    if (!engine) return
    if (effectiveEnabled && dropZoneMorphActive) {
      emitRegisteredParticle(engine.getEmitContext(), 'intake.dropGravity', {
        mode: 'hover',
        receiving: dropStateRef.current.receiving,
        getHoverState: () => dropStateRef.current,
      })

      const hostEl = getPanelEl?.()
      if (!hostEl) return
      let lastMoveMs = 0
      const onMove = (ev: PointerEvent) => {
        const now = performance.now()
        if (now - lastMoveMs < 32) return
        lastMoveMs = now
        const bounds = dropStateRef.current.bounds
        const rect = hostEl.getBoundingClientRect()
        const left = rect.left + (bounds?.left ?? 0)
        const span = Math.max(16, bounds?.width ?? rect.width)
        dropStateRef.current.pointerRatioX = Math.max(0.05, Math.min(0.95, (ev.clientX - left) / span))
      }
      hostEl.addEventListener('pointermove', onMove, { passive: true })
      return () => {
        hostEl.removeEventListener('pointermove', onMove)
      }
    } else {
      if (effectiveEnabled && wasDropActive && !dropZoneMorphActive) {
        const cachedBounds = lastValidDropRectRef.current ?? dropStateRef.current.bounds
        const cachedRadius = lastValidDropRadiusRef.current
        const envW = Math.max(width, cachedBounds ? cachedBounds.left + cachedBounds.width + 12 : width)
        const envH = Math.max(height, cachedBounds ? cachedBounds.top + cachedBounds.height + 12 : height)
        engine.lockEnvelope(envW, envH)
        const mode = wasReceivingFilesRef.current ? 'drop' : 'leave'
        wasReceivingFilesRef.current = false
        emitRegisteredParticle(engine.getEmitContext(), 'intake.dropGravity', {
          mode,
          bounds: cachedBounds,
          frameRadius: cachedRadius,
        })
      } else {
        engine.cancelChannel('intake.dropGravity')
        wasReceivingFilesRef.current = false
      }
    }
  }, [effectiveEnabled, dropZoneMorphActive, getPanelEl, width, height])

  // 13. 场景 6：监听智能体后台运行低频轨道充能流 + busy -> idle 完成收束封光（避让 done 撞车）
  useEffect(() => {
    const prevPhase = prevOrcaPhaseRef.current
    prevOrcaPhaseRef.current = orcaPhase
    const engine = engineRef.current
    if (!engine) return

    const wasBusy = prevPhase === 'working' || prevPhase === 'waiting' || prevPhase === 'blocked'
    const isBusy = orcaPhase === 'working' || orcaPhase === 'waiting' || orcaPhase === 'blocked'

    if (!effectiveEnabled || expanded) {
      engine.cancelChannel('agent.orbitStream')
      return
    }

    if (isBusy) {
      emitRegisteredParticle(engine.getEmitContext(), 'agent.orbitStream', { phase: orcaPhase })
    } else if (wasBusy && orcaPhase === 'idle') {
      engine.cancelChannel('agent.orbitStream')
      suppressDoneReceiptUntilRef.current = performance.now() + 450
      const botRect = measureLocalRect('.living-inline-orca-btn')
      emitRegisteredParticle(engine.getEmitContext(), 'agent.orbitStream', {
        phase: 'complete',
        targetX: botRect ? botRect.left + botRect.width * 0.5 : undefined,
        targetY: botRect ? botRect.top + botRect.height * 0.5 : undefined,
      })
    } else {
      engine.cancelChannel('agent.orbitStream')
    }
  }, [effectiveEnabled, expanded, orcaPhase])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-[14] h-full w-full rounded-[inherit]"
      width={1}
      height={1}
      style={{ display: 'none', width: 0, height: 0 }}
    />
  )
}

export default IslandParticleLayer
