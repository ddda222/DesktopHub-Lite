/**
 * 复用型 Canvas 2D 微粒引擎：
 * - 单一粒子池 + 高清 DPR 自适应；
 * - 颜色级缓存离屏精灵贴图（Sprite Stamp），彻底消除 `shadowBlur` 与帧内 `createLinearGradient`；
 * - 原地数组压缩回收过期微粒，避免每帧分配新数组触发 GC；
 * - 静息零占用：粒子归零且无持续钩子时立即停止 `requestAnimationFrame`。
 */
import { hexToRgbTuple, resolveParticleColor } from './colors'
import type {
  ContinuousParticleHook,
  Particle,
  ParticleColorSlot,
  ParticleEmitContext,
} from './types'

const MAX_PARTICLES = 240
const MAX_SPRITE_CACHE = 24

function buildParticleSprite(color: string): HTMLCanvasElement {
  const size = 28
  const off = document.createElement('canvas')
  off.width = size
  off.height = size
  const octx = off.getContext('2d')
  if (!octx) return off
  const [r, g, b] = hexToRgbTuple(color)
  const c = size * 0.5
  const grad = octx.createRadialGradient(c, c, 0, c, c, c)
  grad.addColorStop(0, `rgba(${r},${g},${b},1)`)
  grad.addColorStop(0.28, `rgba(${r},${g},${b},0.85)`)
  grad.addColorStop(0.60, `rgba(${r},${g},${b},0.22)`)
  grad.addColorStop(1, `rgba(${r},${g},${b},0)`)
  octx.fillStyle = grad
  octx.fillRect(0, 0, size, size)
  return off
}

export class ParticleEngine {
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D | null
  private particles: Particle[] = []
  private spriteCache = new Map<string, HTMLCanvasElement>()
  private continuousHooks = new Map<string, ContinuousParticleHook>()
  private rafId: number | null = null
  private lastTs = 0
  private width = 0
  private height = 0
  private cornerRadius = 18
  private enabled = true
  private destroyed = false

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d', { alpha: true })
  }

  private getSprite(color: string): HTMLCanvasElement {
    const existing = this.spriteCache.get(color)
    if (existing) return existing
    if (this.spriteCache.size >= MAX_SPRITE_CACHE) {
      const oldestKey = this.spriteCache.keys().next().value
      if (oldestKey !== undefined) {
        this.spriteCache.delete(oldestKey)
      }
    }
    const created = buildParticleSprite(color)
    this.spriteCache.set(color, created)
    return created
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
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
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1))
    const pixelW = Math.round(safeW * dpr)
    const pixelH = Math.round(safeH * dpr)

    if (
      this.width === safeW &&
      this.height === safeH &&
      this.canvas.width === pixelW &&
      this.canvas.height === pixelH
    ) {
      return
    }

    this.width = safeW
    this.height = safeH
    this.canvas.width = pixelW
    this.canvas.height = pixelH
    if (this.ctx) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
  }

  getEmitContext(): ParticleEmitContext {
    return {
      width: this.width,
      height: this.height,
      cornerRadius: this.cornerRadius,
      resolveColor: (slotOrHex?: ParticleColorSlot | string, fallback?: string) =>
        resolveParticleColor(slotOrHex, fallback),
      spawn: (partial) => this.spawn(partial),
    }
  }

  spawn(partial: Partial<Particle> & { x: number; y: number; color: string }): void {
    if (!this.enabled || this.destroyed) return
    if (this.particles.length >= MAX_PARTICLES) {
      this.particles.shift()
    }
    const maxLife = Math.max(0.08, partial.maxLife ?? 0.36)
    const maxAlpha = Math.max(0.05, Math.min(1, partial.maxAlpha ?? 0.92))
    this.particles.push({
      x: partial.x,
      y: partial.y,
      vx: partial.vx ?? 0,
      vy: partial.vy ?? 0,
      ax: partial.ax ?? 0,
      ay: partial.ay ?? 0,
      drag: partial.drag ?? 0.94,
      size: partial.size ?? 1.8,
      color: partial.color,
      alpha: partial.alpha ?? 0,
      maxAlpha,
      life: partial.life ?? 0,
      maxLife,
      glow: partial.glow ?? 6,
      attractX: partial.attractX,
      attractY: partial.attractY,
      attractStrength: partial.attractStrength,
      tailLength: partial.tailLength,
      delayMs: partial.delayMs ?? 0,
    })
    this.ensureRunning()
  }

  setContinuous(key: string, hook: ContinuousParticleHook): void {
    if (this.destroyed) return
    this.continuousHooks.set(key, hook)
    if (this.enabled) {
      this.ensureRunning()
    }
  }

  clearContinuous(key: string): void {
    this.continuousHooks.delete(key)
    if (!this.hasWork()) {
      this.stopAndClearCanvas()
    }
  }

  clearAll(): void {
    this.particles.length = 0
    this.stopAndClearCanvas()
  }

  destroy(): void {
    this.destroyed = true
    this.continuousHooks.clear()
    this.spriteCache.clear()
    this.clearAll()
  }

  private hasWork(): boolean {
    return this.enabled && !this.destroyed && (this.particles.length > 0 || this.continuousHooks.size > 0)
  }

  private ensureRunning(): void {
    if (this.rafId !== null || !this.hasWork()) return
    this.lastTs = performance.now()
    this.rafId = requestAnimationFrame(this.tick)
  }

  private stopAndClearCanvas(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    if (this.ctx && this.width > 0 && this.height > 0) {
      this.ctx.clearRect(0, 0, this.width, this.height)
    }
  }

  private tick = (now: number): void => {
    this.rafId = null
    if (!this.ctx || !this.hasWork()) {
      this.stopAndClearCanvas()
      return
    }

    const dtMs = Math.min(48, Math.max(4, now - this.lastTs))
    const dtSec = dtMs / 1000
    this.lastTs = now

    const ctx = this.ctx
    ctx.clearRect(0, 0, this.width, this.height)

    // 先绘制持续态叠加钩子（如底缘燃尽光点、文件拖放磁吸星尘）
    if (this.continuousHooks.size > 0) {
      ctx.save()
      for (const hook of this.continuousHooks.values()) {
        hook(ctx, dtSec, now, this.width, this.height)
      }
      ctx.restore()
    }

    // 原地压缩更新并绘制粒子池（零数组重建、零 shadowBlur、零帧内渐变对象）
    const list = this.particles
    let writeIdx = 0
    ctx.save()
    ctx.globalCompositeOperation = 'lighter'
    ctx.lineCap = 'round'

    for (let i = 0; i < list.length; i++) {
      const p = list[i]
      if (p.delayMs && p.delayMs > 0) {
        p.delayMs -= dtMs
        list[writeIdx++] = p
        continue
      }

      p.life += dtSec
      if (p.life >= p.maxLife) continue

      const prevX = p.x
      const prevY = p.y

      // 磁吸目标牵引
      if (p.attractX !== undefined && p.attractY !== undefined && p.attractStrength) {
        const dx = p.attractX - p.x
        const dy = p.attractY - p.y
        p.vx += dx * p.attractStrength * dtSec
        p.vy += dy * p.attractStrength * dtSec
      }

      const damping = Math.pow(p.drag, dtSec * 60)
      p.vx = (p.vx + p.ax * dtSec) * damping
      p.vy = (p.vy + p.ay * dtSec) * damping
      p.x += p.vx * dtSec
      p.y += p.vy * dtSec

      const t = p.life / p.maxLife
      const fadeIn = Math.min(1, t / 0.16)
      const fadeOut = Math.pow(Math.max(0, 1 - t), 1.35)
      p.alpha = p.maxAlpha * fadeIn * fadeOut

      if (p.alpha <= 0.01) {
        list[writeIdx++] = p
        continue
      }

      // 单色轻量短拖尾（无 createLinearGradient）
      if (p.tailLength && p.tailLength > 0) {
        const dx = p.x - prevX
        const dy = p.y - prevY
        const distSq = dx * dx + dy * dy
        if (distSq > 0.0625) {
          const invDist = 1 / Math.sqrt(distSq)
          const tailX = p.x - dx * invDist * p.tailLength
          const tailY = p.y - dy * invDist * p.tailLength
          ctx.globalAlpha = p.alpha * 0.42
          ctx.strokeStyle = p.color
          ctx.lineWidth = Math.max(0.9, p.size * 0.72)
          ctx.beginPath()
          ctx.moveTo(p.x, p.y)
          ctx.lineTo(tailX, tailY)
          ctx.stroke()
        }
      }

      // 预渲染离屏精灵贴图（中心锐利 + 柔和微光晕）
      const sprite = this.getSprite(p.color)
      const drawSize = Math.max(4, p.size * (0.7 + 0.3 * (1 - t)) * (p.glow > 0 ? 4.4 : 2.1))
      ctx.globalAlpha = p.alpha
      ctx.drawImage(sprite, p.x - drawSize * 0.5, p.y - drawSize * 0.5, drawSize, drawSize)

      list[writeIdx++] = p
    }

    list.length = writeIdx
    ctx.restore()

    if (this.hasWork()) {
      this.rafId = requestAnimationFrame(this.tick)
    }
  }
}
