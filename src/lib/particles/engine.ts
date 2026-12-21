/**
 * 复用型 Canvas 2D 纳米微晶微粒引擎（`ParticleEngine`）：
 * - 全部日常微粒走扁平 SoA `Float32Array` / `Uint8Array` 缓冲（128 槽位，零 `shift()`、零帧内对象分配）；
 * - 统一使用 `NanoSpriteAtlas` 预渲染钛银精灵贴图（零高斯模糊、零帧内渐变）；
 * - 内置 `NanoScheduler` P1–P6 并发抢占、逆向接管、同源合并与 `document.hidden` 自动暂停；
 * - 彻底休眠：静息态停止 rAF 并自动将画布缩回 `1×1` + `display: none`，零合成层显存常驻。
 */
import { resolveParticleColor } from './colors'
import {
  bakeNanoContour,
  clearNanoSpriteAtlasCache,
  getNanoSpriteAtlas,
  MAX_DAILY_PARTICLES,
  NanoParticlePool,
  PARTICLE_FLAG_ACTIVE,
  PARTICLE_FLAG_PERIMETER,
  PARTICLE_FLAG_WELD,
  type NanoBakedContour,
  type NanoContourSpec,
  type NanoSpriteAtlas,
} from './nanoPrimitives'
import { NanoScheduler, type NanoChannelId, type NanoScheduledTask } from './nanoScheduler'
import type {
  ContinuousParticleHook,
  LiveStageMetrics,
  NanoSceneFrameRunner,
  Particle,
  ParticleColorSlot,
  ParticleEmitContext,
  RectBox,
} from './types'

interface ActiveSceneEntry {
  taskId: string
  runner: NanoSceneFrameRunner
  startMs: number
  suspended: boolean
  fadeInUntilMs: number
}

export class ParticleEngine {
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D | null
  private pool = new NanoParticlePool(MAX_DAILY_PARTICLES)
  private scheduler = new NanoScheduler()
  private continuousHooks = new Map<string, ContinuousParticleHook>()
  private activeScene: ActiveSceneEntry | null = null
  private suspendedOrbitScene: ActiveSceneEntry | null = null

  private rafId: number | null = null
  private lastTs = 0
  private clockSec = 0
  private width = 0
  private height = 0
  private envelopeW = 0
  private envelopeH = 0
  private cornerRadius = 18
  private dpr = 1
  private theme = 'dark'
  private contour: NanoContourSpec = {
    shape: 'floating',
    anchor: 'center',
    expandRatio: 0,
    rect: { x: 0, y: 0, w: 1, h: 1, cornerRadius: 18 },
  }
  private bakedContour: NanoBakedContour
  private safeRect: RectBox = { left: 0, top: 0, width: 1, height: 1 }
  private liveStageProvider?: () => LiveStageMetrics | null

  private enabled = true
  private reducedMotion = false
  private hidden = false
  private sleeping = true
  private destroyed = false
  private taskSeq = 0
  private tmpXY = new Float32Array(2)
  private atlas: NanoSpriteAtlas

  private readonly onVisibilityChange = (): void => {
    if (typeof document === 'undefined') return
    this.setHidden(document.hidden)
  }

  constructor(canvas: HTMLCanvasElement, theme = 'dark') {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d', { alpha: true })
    this.theme = theme
    this.dpr =
      typeof window !== 'undefined'
        ? Math.min(2, Math.max(1, window.devicePixelRatio || 1))
        : 1
    this.atlas = getNanoSpriteAtlas(this.theme, this.dpr)
    this.bakedContour = bakeNanoContour(this.contour)
    this.sleepCanvas()

    if (typeof document !== 'undefined') {
      this.hidden = document.hidden
      this.scheduler.setHidden(this.hidden)
      document.addEventListener('visibilitychange', this.onVisibilityChange)
    }
  }

  getScheduler(): NanoScheduler {
    return this.scheduler
  }

  getAtlas(): NanoSpriteAtlas {
    return this.atlas
  }

  isRunning(): boolean {
    return this.rafId !== null || this.scheduler.isRunning()
  }

  setTheme(theme: string): void {
    const next = theme || 'dark'
    if (this.theme === next) return
    this.theme = next
    this.atlas = getNanoSpriteAtlas(this.theme, this.dpr)
  }

  setContour(contour: NanoContourSpec, safeRect?: RectBox): void {
    this.contour = contour
    this.bakedContour = bakeNanoContour(contour)
    if (safeRect) {
      this.safeRect = safeRect
    }
  }

  setLiveStageProvider(provider?: () => LiveStageMetrics | null): void {
    this.liveStageProvider = provider
  }

  /** 锁定最小画布包络尺寸（用于收起/坍缩期间防同步缩小的 props 截断动画）。 */
  lockEnvelope(minW: number, minH: number): void {
    if (!this.enabled || this.reducedMotion || this.hidden || this.destroyed) return
    this.envelopeW = Math.max(this.envelopeW, Math.round(minW))
    this.envelopeH = Math.max(this.envelopeH, Math.round(minH))
    if (!this.sleeping) {
      this.applyCanvasBufferSize()
    }
  }

  /** 解除包络锁并同步回真实尺寸（空闲时自动缩回 1×1 休眠）。 */
  releaseEnvelope(): void {
    this.envelopeW = 0
    this.envelopeH = 0
    if (!this.sleeping) {
      this.applyCanvasBufferSize()
    }
  }

  /** 接入外部 P6 独占抢占（例如开机聚合独立 canvas），自动挂起 P1 并清池休眠日常画布。 */
  beginExternalPreempt(channel: NanoChannelId, id: string): void {
    this.pool.reset()
    this.scheduler.beginExternalPreempt(channel, id)
    this.activeScene = null
    if (!this.hasWork()) {
      this.stopAndSleepCanvas()
    }
  }

  /** 释放外部 P6 独占抢占，允许被挂起的 P1 平滑 120ms 淡入恢复。 */
  endExternalPreempt(id: string): void {
    this.scheduler.endExternalPreempt(id)
    if (this.hasWork()) {
      this.ensureRunning()
    }
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced
    this.scheduler.setReducedMotion(reduced)
    if (reduced) {
      this.clearAll()
    } else if (this.hasWork()) {
      this.ensureRunning()
    }
  }

  setHidden(hidden: boolean): void {
    if (this.hidden === hidden) return
    this.hidden = hidden
    this.scheduler.setHidden(hidden)
    if (hidden) {
      this.pool.reset()
      this.stopAndSleepCanvas()
    } else if (this.hasWork()) {
      this.ensureRunning()
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    this.scheduler.setEnabled(enabled)
    if (!enabled) {
      this.clearAll()
    } else if (this.hasWork()) {
      this.ensureRunning()
    }
  }

  resize(width: number, height: number, cornerRadius = 18): void {
    const safeW = Math.max(1, Math.round(width))
    const safeH = Math.max(1, Math.round(height))
    this.cornerRadius = Math.max(0, cornerRadius)
    const nextDpr =
      typeof window !== 'undefined'
        ? Math.min(2, Math.max(1, window.devicePixelRatio || 1))
        : 1

    const dprChanged = nextDpr !== this.dpr
    this.dpr = nextDpr
    if (dprChanged) {
      this.atlas = getNanoSpriteAtlas(this.theme, this.dpr)
    }

    this.width = safeW
    this.height = safeH
    // 仅在包络未锁定时保持最新轮廓几何；始终保持 bakedContour 与最新 contour 同步
    this.contour = {
      ...this.contour,
      rect: {
        x: this.contour.rect.x,
        y: this.contour.rect.y,
        w: safeW,
        h: safeH,
        cornerRadius: this.cornerRadius,
      },
    }
    this.bakedContour = bakeNanoContour(this.contour)
    if (this.safeRect.width <= 1 || this.safeRect.height <= 1) {
      this.safeRect = { left: 0, top: 0, width: safeW, height: safeH }
    }

    if (!this.sleeping) {
      this.applyCanvasBufferSize()
    }
  }

  getEmitContext(): ParticleEmitContext {
    return {
      width: Math.max(this.width, this.envelopeW),
      height: Math.max(this.height, this.envelopeH),
      cornerRadius: this.cornerRadius,
      contour: this.contour,
      bakedContour: this.bakedContour,
      theme: this.theme,
      safeRect: this.safeRect,
      getOrbitPhase: () => this.scheduler.getOrbitPhase(),
      setOrbitPhase: (phase: number) => this.scheduler.setOrbitPhase(phase),
      getLiveStageRect: this.liveStageProvider,
      resolveColor: (slotOrHex?: ParticleColorSlot | string, fallback?: string) =>
        resolveParticleColor(slotOrHex, fallback),
      spawn: (partial) => this.spawn(partial),
      clearTransientPool: () => this.pool.reset(),
      runScene: (runner) => this.submitScene(runner),
    }
  }

  /** 将离散粒子写入扁平 SoA 磁吸缓冲池（零对象分配、零 `shift()`）。 */
  spawn(partial: Partial<Particle> & { x: number; y: number; color: string }): void {
    if (!this.enabled || this.reducedMotion || this.hidden || this.destroyed) return
    const delaySec = Math.max(0, (partial.delayMs ?? 0) / 1000)
    const lifeSec = Math.max(0.08, partial.maxLife ?? 0.30)
    const birthT = this.clockSec + delaySec
    const arriveT = birthT + lifeSec

    const startX = partial.x
    const startY = partial.y
    const vx = partial.vx ?? 0
    const vy = partial.vy ?? 0
    const dstX = partial.attractX ?? startX + vx * lifeSec * 0.65
    const dstY = partial.attractY ?? startY + vy * lifeSec * 0.65
    const ctrlX = (startX + dstX) * 0.5 + vx * lifeSec * 0.16
    const ctrlY = (startY + dstY) * 0.5 + vy * lifeSec * 0.16

    let spriteIdx: 0 | 1 | 2 = partial.spriteIdx ?? 1
    if (partial.spriteIdx === undefined) {
      const c = partial.color.toLowerCase()
      if (c === '#ffffff' || c === '#fffdf7' || c === '#f8fafc') spriteIdx = 0
      else if (c.includes('9e') || c.includes('a3') || (partial.maxAlpha ?? 0.9) < 0.5) spriteIdx = 2
      else spriteIdx = 1
    }

    const flags =
      PARTICLE_FLAG_ACTIVE |
      (partial.weld ? PARTICLE_FLAG_WELD : 0) |
      ((partial.glow ?? 6) >= 8 ? PARTICLE_FLAG_PERIMETER : 0)

    this.pool.setSlot({
      startX,
      startY,
      ctrlX,
      ctrlY,
      dstX,
      dstY,
      birthT,
      arriveT,
      phase: (startX * 0.07 + startY * 0.11) % (Math.PI * 2),
      driftAmp: 1.5,
      size:
        partial.exactSize !== undefined
          ? Math.max(2.4, Math.min(12, partial.exactSize))
          : Math.max(5.2, Math.min(12, (partial.size ?? 1.6) * 4.4)),
      baseAlpha: Math.max(0.12, Math.min(0.95, partial.maxAlpha ?? 0.85)),
      spriteIdx,
      flags,
      priority: 3,
    })

    this.ensureRunning()
  }

  /** 提交受 NanoScheduler 管理的纳米场景任务（场景 1–6 统一入口）。 */
  submitScene(runner: NanoSceneFrameRunner): void {
    if (this.destroyed) {
      runner.restoreDom?.()
      return
    }
    const taskId = `${runner.channel}#${++this.taskSeq}`
    const entry: ActiveSceneEntry = {
      taskId,
      runner,
      startMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
      suspended: false,
      fadeInUntilMs: 0,
    }

    const scheduledTask: NanoScheduledTask = {
      id: taskId,
      channel: runner.channel,
      mergeKey: runner.mergeKey,
      persistent: runner.persistent,
      getProgress: runner.getProgress,
      onReverseTakeover: (fromProgress) => {
        runner.onReverseTakeover?.(fromProgress)
      },
      onMerge: runner.onMerge
        ? () => {
            runner.onMerge?.()
          }
        : undefined,
      onSuspend: () => {
        entry.suspended = true
        this.suspendedOrbitScene = entry
        if (this.activeScene?.taskId === taskId) {
          this.activeScene = null
        }
        runner.onSuspend?.()
      },
      onResume: (fadeInMs) => {
        entry.suspended = false
        entry.fadeInUntilMs =
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) + fadeInMs
        this.suspendedOrbitScene = null
        this.activeScene = entry
        runner.onResume?.(fadeInMs)
        this.ensureRunning()
      },
      start: () => {
        entry.suspended = false
        entry.startMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
        this.activeScene = entry
        this.ensureRunning()
      },
      cancel: () => {
        if (this.activeScene?.taskId === taskId) {
          this.activeScene = null
        }
        if (this.suspendedOrbitScene?.taskId === taskId) {
          this.suspendedOrbitScene = null
        }
        if (
          runner.channel === 'nav.tabSweep' ||
          runner.channel === 'receipt.inPlaceWipe'
        ) {
          // 瞬态切页/刷写被替换取消时立刻清池，防止旧粒子残留砸在新页面上
          this.pool.reset()
        }
        runner.onCancel?.()
        runner.restoreDom?.()
        if (!this.hasWork()) {
          this.stopAndSleepCanvas()
        }
      },
      finishImmediate: () => {
        if (this.activeScene?.taskId === taskId) {
          this.activeScene = null
        }
        runner.restoreDom?.()
      },
      restoreDom: runner.restoreDom,
    }

    this.scheduler.submit(scheduledTask)
  }

  cancelChannel(channel: NanoChannelId): void {
    this.scheduler.cancelChannel(channel)
    if (!this.hasWork()) {
      this.stopAndSleepCanvas()
    }
  }

  setContinuous(key: string, hook: ContinuousParticleHook): void {
    if (this.destroyed) return
    this.continuousHooks.set(key, hook)
    if (this.enabled && !this.reducedMotion && !this.hidden) {
      this.ensureRunning()
    }
  }

  clearContinuous(key: string): void {
    this.continuousHooks.delete(key)
    if (!this.hasWork()) {
      this.stopAndSleepCanvas()
    }
  }

  clearAll(): void {
    this.pool.reset()
    this.activeScene = null
    this.suspendedOrbitScene = null
    this.scheduler.destroy()
    this.stopAndSleepCanvas()
  }

  destroy(): void {
    this.destroyed = true
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange)
    }
    this.continuousHooks.clear()
    this.clearAll()
    clearNanoSpriteAtlasCache()
  }

  private hasActivePoolParticles(): boolean {
    const flags = this.pool.flags
    for (let i = 0; i < flags.length; i++) {
      if ((flags[i] & PARTICLE_FLAG_ACTIVE) !== 0) return true
    }
    return false
  }

  private hasWork(): boolean {
    if (!this.enabled || this.reducedMotion || this.hidden || this.destroyed) return false
    return (
      this.activeScene !== null ||
      this.continuousHooks.size > 0 ||
      this.hasActivePoolParticles()
    )
  }

  private getEffectiveCanvasSize(): [number, number] {
    return [Math.max(1, this.width, this.envelopeW), Math.max(1, this.height, this.envelopeH)]
  }

  private wakeCanvas(): void {
    if (!this.sleeping) return
    this.sleeping = false
    const [safeW, safeH] = this.getEffectiveCanvasSize()
    this.canvas.style.display = ''
    this.canvas.style.width = `${safeW}px`
    this.canvas.style.height = `${safeH}px`
    this.applyCanvasBufferSize()
  }

  private applyCanvasBufferSize(): void {
    const [safeW, safeH] = this.getEffectiveCanvasSize()
    const pixelW = Math.round(safeW * this.dpr)
    const pixelH = Math.round(safeH * this.dpr)
    if (this.canvas.width !== pixelW || this.canvas.height !== pixelH) {
      this.canvas.width = pixelW
      this.canvas.height = pixelH
    }
    this.canvas.style.width = `${safeW}px`
    this.canvas.style.height = `${safeH}px`
    if (this.ctx) {
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    }
  }

  /** 彻底休眠画布：释放包络锁并缩回 1×1 + display:none，释放 WebView2 合成层显存。 */
  private sleepCanvas(): void {
    const [clearW, clearH] = this.getEffectiveCanvasSize()
    if (this.ctx && !this.sleeping && clearW > 0 && clearH > 0) {
      this.ctx.clearRect(0, 0, clearW, clearH)
    }
    this.envelopeW = 0
    this.envelopeH = 0
    this.sleeping = true
    this.canvas.width = 1
    this.canvas.height = 1
    this.canvas.style.display = 'none'
    this.canvas.style.width = '0px'
    this.canvas.style.height = '0px'
  }

  private ensureRunning(): void {
    if (this.rafId !== null || !this.hasWork()) return
    this.wakeCanvas()
    this.lastTs = typeof performance !== 'undefined' ? performance.now() : Date.now()
    this.rafId = requestAnimationFrame(this.tick)
  }

  private stopAndSleepCanvas(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    this.sleepCanvas()
  }

  private tick = (now: number): void => {
    this.rafId = null
    if (!this.ctx || !this.hasWork()) {
      this.stopAndSleepCanvas()
      return
    }

    const dtMs = Math.min(48, Math.max(4, now - this.lastTs))
    const dtSec = dtMs / 1000
    this.lastTs = now
    this.clockSec += dtSec

    const ctx = this.ctx
    const [effW, effH] = this.getEffectiveCanvasSize()
    ctx.clearRect(0, 0, effW, effH)

    // 1. 绘制持续态叠加钩子（若当前存在 P4/P5/P6 高优场景，自动避让 notify-ember 防止叠画穿帮）
    const activePrio = this.activeScene
      ? this.scheduler.getPriority(this.activeScene.runner.channel)
      : 0
    const blockEmber = activePrio >= 4 && !this.activeScene?.runner.allowEmberOverlay
    if (this.continuousHooks.size > 0) {
      ctx.save()
      for (const [key, hook] of this.continuousHooks.entries()) {
        if (blockEmber && key === 'notify-ember') continue
        hook(ctx, dtSec, now, effW, effH)
      }
      ctx.restore()
    }

    // 2. 绘制受调度器管理的当前纳米场景（展开/收起、切页扫掠、拖放捕获、原位刷写、边缘锁位、智能体轨道）
    if (this.activeScene) {
      const entry = this.activeScene
      const elapsedMs = Math.max(0, now - entry.startMs)
      ctx.save()
      if (entry.fadeInUntilMs > now) {
        const remain = entry.fadeInUntilMs - now
        ctx.globalAlpha = Math.max(0.05, Math.min(1, 1 - remain / 120))
      }
      const keepAlive = entry.runner.render(ctx, elapsedMs, dtSec, now)
      ctx.restore()

      if (!keepAlive) {
        const finishedId = entry.taskId
        if (this.activeScene?.taskId === finishedId) {
          this.activeScene = null
        }
        // 高优瞬态完毕自动解除包络锁
        if (
          entry.runner.channel === 'shell.morph' ||
          entry.runner.channel === 'intake.dropGravity'
        ) {
          this.envelopeW = 0
          this.envelopeH = 0
        }
        this.scheduler.complete(finishedId)
      }
    }

    // 3. 更新并绘制扁平 SoA 微粒池（3 次合批尾迹 + 离屏钛银精灵）
    const alive = this.pool.stepAll(this.clockSec, this.tmpXY, 0.20)
    if (alive > 0) {
      ctx.save()
      this.pool.drawTrailsBatched(ctx, this.clockSec, this.atlas, this.tmpXY)
      this.pool.drawSpritesAndWelds(ctx, this.clockSec, this.atlas, 0.08, 0.20)
      ctx.restore()
    }

    if (this.hasWork()) {
      this.rafId = requestAnimationFrame(this.tick)
    } else {
      this.stopAndSleepCanvas()
    }
  }
}
