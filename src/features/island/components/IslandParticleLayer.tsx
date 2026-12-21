/**
 * 灵动岛统一共享纳米微晶微粒画布层（`IslandParticleLayer`）。
 *
 * 架构与约束：
 * - 整岛共享唯一一块 `pointer-events: none` 的透明 `<canvas>`（z-[14]），静息自动缩回 `1×1 + display: none`；
 * - 仅服务 `floating` 与 `notch` 两种外壳形态（已彻底移除 split 双壳缝隙分支）；
 * - 全量接入 `NanoScheduler` P1–P6 优先级矩阵：
 *   - P6 `lifecycle.startupCoalesce`（`coalesceActive` 外部独占抢占）；
 *   - P5 `intake.dropGravity`（拆分依赖，绝不因 `width`/`height` 变动秒杀坍缩封口动画）；
 *   - P4 `shell.morph`（展开/收起双向逆向接管 + 动态六角蜂巢窄带）；
 *   - P3 `nav.tabSweep` / `receipt.inPlaceWipe`（14° 斜刃共线裁切 / 原位波前揭幕）；
 *   - P2 `notify.edgeLock`（rAF 等新 DOM 布局就绪后再精准测量真实目标图标，严禁盲打兜底）；
 *   - P1 `agent.orbitStream`（共享连续相位双编队 + 暖琥珀等待态 + 安全顶脊完成收束）；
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
  /** 画布覆盖的面板总宽高 */
  width: number
  height: number
  topShellHeight: number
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
    cornerRadius,
    safeRect,
    activePage,
    paneDir,
    auxiliaryViewActive = false,
    pageSwitchDurationMs = 250,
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
  const pendingRafMapRef = useRef<Map<string, number>>(new Map())

  const prevExpandedRef = useRef(expanded)
  const prevWidthRef = useRef(width)
  const prevHeightRef = useRef(height)
  const latestSizeRef = useRef({ width, height })
  latestSizeRef.current.width = width
  latestSizeRef.current.height = height
  const latestCornerRadiusRef = useRef(cornerRadius)
  latestCornerRadiusRef.current = cornerRadius
  const latestThemeRef = useRef(theme)
  latestThemeRef.current = theme
  const latestSafeRectRef = useRef(safeRect)
  latestSafeRectRef.current = safeRect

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

  const reducedMotionRef = useRef(reducedMotion)
  reducedMotionRef.current = reducedMotion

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

  const buildContourSpec = (): NanoContourSpec => ({
    shape: shape === 'notch' ? 'notch' : 'floating',
    anchor,
    expandRatio: expanded ? 1 : 0,
    rect: {
      x: 0,
      y: 0,
      w: Math.max(24, width),
      h: Math.max(18, height),
      cornerRadius,
    },
  })
  const buildContourSpecRef = useRef<() => NanoContourSpec>(() => buildContourSpec())
  buildContourSpecRef.current = buildContourSpec

  /** 安排下一帧测量回调（按 key 自动去重，卸载时统一取消）。 */
  const scheduleNextFrame = (key: string, fn: () => void) => {
    const map = pendingRafMapRef.current
    const prevId = map.get(key)
    if (prevId !== undefined) {
      window.cancelAnimationFrame(prevId)
    }
    const id = window.requestAnimationFrame(() => {
      map.delete(key)
      fn()
    })
    map.set(key, id)
  }

  /** 一次性测量元素相对面板的局部矩形（仅在事件触发后 rAF 内调用，帧循环绝不调用）。 */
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

  /** 按通知来源解析真实目标微图标中心坐标（无真实 DOM 元素时返回空对象，禁止盲打兜底）。 */
  const resolveNotifyTargetCenter = (
    source: 'wechat' | 'mail' | 'orca' | 'notice' | 'system' | 'prompt',
    isExpanded: boolean
  ): { targetX?: number; targetY?: number } => {
    let rect: RectBox | undefined
    if (isExpanded) {
      rect = measureLocalRect('.d-item[data-page="notifications"]')
    } else if (source === 'wechat') {
      rect =
        measureLocalRect('.capsule-wechat-pulse-glyph') ??
        measureLocalRect('.living-inline-wechat-btn') ??
        measureLocalRect('.capsule-pulse-icon')
    } else if (source === 'mail') {
      rect =
        measureLocalRect('.capsule-pulse-icon[data-pulse-icon="mail"]') ??
        measureLocalRect('.living-inline-mail-btn') ??
        measureLocalRect('.capsule-pulse-icon')
    } else if (source === 'orca') {
      rect =
        measureLocalRect('.capsule-pulse-icon[data-pulse-icon="orca"]') ??
        measureLocalRect('.living-inline-orca-btn') ??
        measureLocalRect('.capsule-pulse-icon')
    } else if (source === 'prompt') {
      rect = measureLocalRect('.capsule-prompt-dot') ?? measureLocalRect('.living-inline-orca-btn')
    } else {
      rect = measureLocalRect('.capsule-pulse-icon')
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
    if (effectiveEnabledRef.current) {
      engine.resize(width, height, cornerRadius)
      engine.setContour(buildContourSpec(), safeRect)
    }

    const unsub = subscribeIslandParticles((event) => {
      if (!engineRef.current || !effectiveEnabledRef.current) return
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
      eng.setTheme(latestThemeRef.current)
      eng.resize(latestSizeRef.current.width, latestSizeRef.current.height, latestCornerRadiusRef.current)
      eng.setContour(buildContourSpecRef.current(), latestSafeRectRef.current)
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
        scheduleRestore(340)
      } else if (kind === 'ocr') {
        const btn = measureLocalRect('.capsule-ocr-btn') ?? measureLocalRect('.capsule-ocr-actions')
        emitRegisteredParticle(ctx, 'receipt.inPlaceWipe', {
          kind: 'ocr',
          safeRect: ctx.safeRect,
          focusX: btn ? btn.left + btn.width * 0.5 : undefined,
          focusY: btn ? btn.top + btn.height * 0.5 : undefined,
        })
        scheduleRestore(340)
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
            scheduleRestore(440)
          }, 1100)
        )
      } else if (kind === 'notify') {
        const target = resolveNotifyTargetCenter('wechat', expanded)
        emitRegisteredParticle(ctx, 'notify.edgeLock', {
          source: 'wechat',
          tone: 'success',
          targetX: target.targetX,
          targetY: target.targetY,
          mergeKey: 'preview:notify',
        })
        scheduleRestore(650)
      } else if (kind === 'code') {
        const btn = measureLocalRect('.capsule-mail-code-btn')
        emitRegisteredParticle(ctx, 'notify.codeFocus', {
          phase: 'arrive',
          focusX: btn ? btn.left + btn.width * 0.5 : undefined,
          focusY: btn ? btn.top + btn.height * 0.5 : undefined,
        })
        previewTimers.push(
          window.setTimeout(() => {
            const copyBtn = measureLocalRect('.capsule-mail-code-btn')
            emitRegisteredParticle(eng.getEmitContext(), 'notify.codeFocus', {
              phase: 'copy',
              focusX: copyBtn ? copyBtn.left + copyBtn.width * 0.5 : undefined,
              focusY: copyBtn ? copyBtn.top + copyBtn.height * 0.5 : undefined,
            })
            scheduleRestore(380)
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
        scheduleRestore(340)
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
            scheduleRestore(380)
          }, 560)
        )
      } else if (kind === 'tab') {
        const w = Math.max(120, ctx.width - 24)
        const h = Math.max(80, ctx.height - 44)
        emitRegisteredParticle(ctx, 'nav.tabSweep', {
          direction: 1,
          fromTabRect: { left: 16, top: 8, width: 32, height: 24 },
          toTabRect: { left: Math.min(w - 36, 128), top: 8, width: 32, height: 24 },
          paneRect: { left: 12, top: 40, width: w, height: h },
          durationMs: 250,
        })
        scheduleRestore(360)
      } else if (kind === 'agent') {
        emitRegisteredParticle(ctx, 'agent.orbitStream', { phase: 'working' })
        previewTimers.push(
          window.setTimeout(() => {
            eng.cancelChannel('agent.orbitStream')
            const botRect = measureLocalRect('.living-inline-orca-btn')
            emitRegisteredParticle(eng.getEmitContext(), 'agent.orbitStream', {
              phase: 'complete',
              targetX: botRect ? botRect.left + botRect.width * 0.5 : undefined,
              targetY: botRect ? botRect.top + botRect.height * 0.5 : undefined,
            })
            scheduleRestore(520)
          }, 1800)
        )
      }
    }).then((off) => {
      if (!mounted) off()
      else unlistenPreview = off
    })

    return () => {
      mounted = false
      for (const id of pendingRafMapRef.current.values()) {
        window.cancelAnimationFrame(id)
      }
      pendingRafMapRef.current.clear()
      clearPreview(false)
      unlistenPreview?.()
      unsub()
      engine.destroy()
      engineRef.current = null
    }
    // 仅在首次挂载时创建引擎，其余变化由独立 effect 增量同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 2. 通过 ResizeObserver 缓存实时壳体矩形（帧内 0 DOM 读取；关闭态不挂载观察器）
  useEffect(() => {
    if (!effectiveEnabled) {
      liveStageRef.current = null
      return
    }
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
  }, [effectiveEnabled, getPanelEl, getTopShellEl, getCardShellEl, shape, expanded])

  // 3. P6 开机 / 预览纳米聚合独占抢占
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
    if (!effectiveEnabled && !previewActiveRef.current) {
      for (const id of pendingRafMapRef.current.values()) {
        window.cancelAnimationFrame(id)
      }
      pendingRafMapRef.current.clear()
      return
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
    cornerRadius,
    safeRect.left,
    safeRect.top,
    safeRect.width,
    safeRect.height,
  ])

  // 5. 场景 1：监听展开 / 收起触发双向真六角蜂巢延展与退甲收束
  useEffect(() => {
    const wasExpanded = prevExpandedRef.current
    const prevW = prevWidthRef.current
    const prevH = prevHeightRef.current
    prevExpandedRef.current = expanded
    prevWidthRef.current = width
    prevHeightRef.current = height

    const engine = engineRef.current
    if (!engine || !effectiveEnabled || wasExpanded === expanded || dropZoneMorphActive) return

    const envW = Math.max(prevW, width)
    const envH = Math.max(prevH, height)
    engine.lockEnvelope(envW, envH)

    emitRegisteredParticle(engine.getEmitContext(), 'shell.morph', {
      mode: expanded ? 'expand' : 'collapse',
      shape: shape === 'notch' ? 'notch' : 'floating',
      anchor,
      startRect: { left: 0, top: 0, width: Math.max(24, prevW), height: Math.max(20, prevH) },
      targetRect: { left: 0, top: 0, width: Math.max(24, width), height: Math.max(20, height) },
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
    cornerRadius,
    directJump,
  ])

  // 6. 场景 2：监听顶栏 9 分类切换触发 14° 斜向真六角蜂巢波前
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
      top: Math.max(36, topShellHeight),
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
      durationMs: Math.max(240, pageSwitchDurationMs),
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
    topShellHeight,
    width,
    height,
  ])

  // 7. 场景 4：监听瞬态微回执（rAF 等新回执 DOM 挂载后传入 receiptEl 与音量轨道真实位置）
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

    const kind = livingReceipt.kind
    const preview = livingReceipt.kind === 'copy' ? livingReceipt.preview : undefined
    if (kind === 'copy') {
      emitRegisteredParticle(engine.getEmitContext(), 'intake.copySuction', { preview })
    } else if (kind === 'route') {
      emitRegisteredParticle(engine.getEmitContext(), 'flow.edgeSweep', { color: 'accent', direction: 'ltr' })
    } else if (kind === 'done' || kind === 'peripheral') {
      if (kind === 'done' && performance.now() < suppressDoneReceiptUntilRef.current) return
      scheduleNextFrame('receipt-wipe', () => {
        const eng = engineRef.current
        if (!eng || !effectiveEnabledRef.current) return
        const receiptEl = getPanelEl?.()?.querySelector<HTMLElement>('.capsule-receipt-layer') ?? null
        emitRegisteredParticle(eng.getEmitContext(), 'receipt.inPlaceWipe', {
          kind,
          safeRect,
          receiptEl,
        })
      })
    } else if (kind === 'volume') {
      scheduleNextFrame('volume-track', () => {
        if (!effectiveEnabledRef.current) return
        volumeTrackRectRef.current = measureLocalRect('.living-vol-track')
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveEnabled, livingReceipt, safeRect])

  // 8. 场景 4：监听快捷 OCR 与验证码直拷上升沿（rAF 等新按钮挂载后精确测量真实中心）
  useEffect(() => {
    const engine = engineRef.current
    const wasOcr = prevQuickOcrRef.current
    const wasShowing = prevQuickCodeRef.current
    const wasCopying = prevCopyingCodeRef.current
    prevQuickOcrRef.current = showQuickOcr
    prevQuickCodeRef.current = showQuickCode
    prevCopyingCodeRef.current = copyingQuickCode

    if (!engine || !effectiveEnabled || expanded) return
    if (showQuickOcr && !wasOcr) {
      scheduleNextFrame('quick-focus', () => {
        const eng = engineRef.current
        if (!eng || !effectiveEnabledRef.current) return
        const btn = measureLocalRect('.capsule-ocr-btn') ?? measureLocalRect('.capsule-ocr-actions')
        emitRegisteredParticle(eng.getEmitContext(), 'receipt.inPlaceWipe', {
          kind: 'ocr',
          safeRect,
          focusX: btn ? btn.left + btn.width * 0.5 : undefined,
          focusY: btn ? btn.top + btn.height * 0.5 : undefined,
        })
      })
    } else if (showQuickCode && !wasShowing) {
      scheduleNextFrame('quick-focus', () => {
        const eng = engineRef.current
        if (!eng || !effectiveEnabledRef.current) return
        const btn = measureLocalRect('.capsule-mail-code-btn')
        emitRegisteredParticle(eng.getEmitContext(), 'notify.codeFocus', {
          phase: 'arrive',
          focusX: btn ? btn.left + btn.width * 0.5 : undefined,
          focusY: btn ? btn.top + btn.height * 0.5 : undefined,
        })
      })
    } else if (copyingQuickCode && !wasCopying) {
      scheduleNextFrame('quick-focus', () => {
        const eng = engineRef.current
        if (!eng || !effectiveEnabledRef.current) return
        const btn = measureLocalRect('.capsule-mail-code-btn')
        emitRegisteredParticle(eng.getEmitContext(), 'notify.codeFocus', {
          phase: 'copy',
          focusX: btn ? btn.left + btn.width * 0.5 : undefined,
          focusY: btn ? btn.top + btn.height * 0.5 : undefined,
        })
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveEnabled, expanded, showQuickOcr, showQuickCode, copyingQuickCode, safeRect])

  // 9. 场景 4：监听音量调节与静音变化（35ms 节流，锚定 `.living-vol-track`）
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveEnabled, livingReceipt, volumeDragging, volumeFillPercent, audioMuted])

  // 10. 场景 5：监听通知脉冲 + 带深石墨暗衬层的零渐变余烬倒计时（rAF 后精准测量真实目标）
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
      const source = activePulseBanner.source
      const tone = activePulseBanner.tone
      scheduleNextFrame('pulse-notify', () => {
        const eng = engineRef.current
        if (!eng || !effectiveEnabledRef.current) return
        const target = resolveNotifyTargetCenter(source, expanded)
        emitRegisteredParticle(eng.getEmitContext(), 'notify.edgeLock', {
          source,
          tone,
          expanded,
          targetX: target.targetX,
          targetY: target.targetY,
          mergeKey: `pulse:${source}`,
        })
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveEnabled, activePulseBanner, expanded, theme, safeRect, topShellHeight])

  // 11. 场景 5：监听普通新邮件、微信待关注、Windows 系统通知与智能体待答上升沿（rAF 后测量）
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

    let emitSource: 'prompt' | 'wechat' | 'mail' | 'system' | null = null
    let emitTone: 'warning' | 'success' | 'accent' = 'accent'
    if (pendingPromptCount > prevPromptCount) {
      emitSource = 'prompt'
      emitTone = 'warning'
    } else if (showInlineWechatAttention && !prevWechatAttn) {
      emitSource = 'wechat'
      emitTone = 'success'
    } else if (ordinaryMailCount > prevMailCount || (showInlineMailAttention && !prevMailAttn)) {
      emitSource = 'mail'
      emitTone = 'accent'
    } else if (sysNotifToastSeq > prevSysSeq) {
      emitSource = 'system'
      emitTone = 'accent'
    }
    if (!emitSource) return

    const src = emitSource
    const tone = emitTone
    scheduleNextFrame('edge-notify', () => {
      const eng = engineRef.current
      if (!eng || !effectiveEnabledRef.current) return
      const target = resolveNotifyTargetCenter(src, expanded)
      emitRegisteredParticle(eng.getEmitContext(), 'notify.edgeLock', {
        source: src,
        tone,
        expanded,
        ...target,
        mergeKey: `notify:${src}`,
      })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    effectiveEnabled,
    expanded,
    ordinaryMailCount,
    showInlineMailAttention,
    showInlineWechatAttention,
    sysNotifToastSeq,
    pendingPromptCount,
  ])

  // 12A. 场景 3：拖放悬停与松手坍缩（依赖严格限定 [dropZoneMorphActive, getPanelEl]，绝不因宽高回弹秒杀坍缩封口）
  useEffect(() => {
    const engine = engineRef.current
    const wasDropActive = prevDropActiveRef.current
    prevDropActiveRef.current = dropZoneMorphActive

    if (!engine) return
    if (dropZoneMorphActive) {
      if (!effectiveEnabledRef.current || reducedMotionRef.current) return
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
    }

    if (wasDropActive && effectiveEnabledRef.current && !reducedMotionRef.current) {
      const cachedBounds = lastValidDropRectRef.current ?? dropStateRef.current.bounds
      const cachedRadius = lastValidDropRadiusRef.current
      const curW = latestSizeRef.current.width
      const curH = latestSizeRef.current.height
      const envW = Math.max(curW, cachedBounds ? cachedBounds.left + cachedBounds.width + 12 : curW)
      const envH = Math.max(curH, cachedBounds ? cachedBounds.top + cachedBounds.height + 12 : curH)
      engine.lockEnvelope(envW, envH)
      const mode = wasReceivingFilesRef.current ? 'drop' : 'leave'
      wasReceivingFilesRef.current = false
      emitRegisteredParticle(engine.getEmitContext(), 'intake.dropGravity', {
        mode,
        bounds: cachedBounds,
        frameRadius: cachedRadius,
      })
    }
  }, [dropZoneMorphActive, getPanelEl])

  // 12B. 仅在微粒总开关关闭或开启减弱动效时取消拖放通道
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    if (!effectiveEnabled || reducedMotion) {
      engine.cancelChannel('intake.dropGravity')
      wasReceivingFilesRef.current = false
    }
  }, [effectiveEnabled, reducedMotion])

  // 13. 场景 6：监听智能体后台运行低频贴边轨道充能流 + busy -> idle 收束封光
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
