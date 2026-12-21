/**
 * 灵动岛收起态共享微粒画布层（`IslandParticleLayer`）。
 *
 * 设计约束：
 * - 整个灵动岛仅挂载唯一一块 `pointer-events: none` 的透明 `<canvas>`，零多余 DOM 节点；
 * - 统一承接 `intake`（复制瞬吸 / 拖放引力星尘）、`notify`（通知涟漪+底缘燃尽光点 / 验证码聚焦）、
 *   `flow`（音量拖尾 / 分流沿边流光）全部日常上岛微粒动效；
 * - 静息状态下粒子池归零自动停帧休眠（0% CPU/GPU 占用）；
 * - 严格响应设置页「微粒动效」总开关与 `motionReduced`。
 */
import { useEffect, useRef } from 'react'
import { listenHost } from '@/lib/desktop/desktop'
import {
  createDropGravityField,
  createNotifyEmberHook,
  emitRegisteredParticle,
  ParticleEngine,
  resolveNotifyColorSlot,
  subscribeIslandParticles,
  type DropGravityBounds,
  type NotifyEmberState,
} from '@/lib/particles'
import { GOLDEN_PULSE_MS, type NotificationPulseItem } from '../notificationPulse'
import type { LivingReceipt } from '../livingMotion'

export interface IslandParticleLayerProps {
  /** 是否允许绘制（综合 `appearance.particleEffects`、`!motionReduced`、收起态与可见态） */
  enabled: boolean
  width: number
  height: number
  cornerRadius: number
  livingReceipt: LivingReceipt | null
  activePulseBanner: NotificationPulseItem | null
  showQuickCode: boolean
  copyingQuickCode: boolean
  dropZoneMorphActive: boolean
  receivingFiles: boolean
  /** 投递虚线框在粒子画布内的局部矩形（用于对齐引力星尘轨道） */
  dropZoneRect?: DropGravityBounds
  volumeFillPercent: number
  volumeDragging: boolean
  audioMuted: boolean
}

export function IslandParticleLayer(props: IslandParticleLayerProps) {
  const {
    enabled,
    width,
    height,
    cornerRadius,
    livingReceipt,
    activePulseBanner,
    showQuickCode,
    copyingQuickCode,
    dropZoneMorphActive,
    receivingFiles,
    dropZoneRect,
    volumeFillPercent,
    volumeDragging,
    audioMuted,
  } = props

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const engineRef = useRef<ParticleEngine | null>(null)

  const prevReceiptKeyRef = useRef<string | null>(null)
  const prevPulseKeyRef = useRef<string | null>(null)
  const prevQuickCodeRef = useRef(false)
  const prevCopyingCodeRef = useRef(false)
  const prevDropActiveRef = useRef(false)
  const prevVolumeRef = useRef<number>(volumeFillPercent)
  const prevMutedRef = useRef<boolean>(audioMuted)

  const dropStateRef = useRef<{
    receiving: boolean
    pointerRatioX: number
    bounds?: DropGravityBounds
  }>({ receiving: receivingFiles, pointerRatioX: 0.5, bounds: dropZoneRect })
  dropStateRef.current.receiving = receivingFiles
  dropStateRef.current.bounds = dropZoneRect

  const emberStateRef = useRef<NotifyEmberState>({
    active: false,
    ratio: 0,
    paused: false,
    color: 'accent',
  })

  // 1. 初始化并维护单一 ParticleEngine 实例
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const engine = new ParticleEngine(canvas)
    engineRef.current = engine
    engine.setEnabled(enabled)
    engine.resize(width, height, cornerRadius)

    const unsub = subscribeIslandParticles((event) => {
      if (!engineRef.current) return
      emitRegisteredParticle(engineRef.current.getEmitContext(), event.id, event.payload)
    })

    let previewTimers: number[] = []
    let previewRaf: number | null = null
    const clearPreview = () => {
      for (const id of previewTimers) window.clearTimeout(id)
      previewTimers = []
      if (previewRaf !== null) {
        cancelAnimationFrame(previewRaf)
        previewRaf = null
      }
      engine.clearContinuous('preview-drop')
      engine.clearContinuous('preview-ember')
    }

    let unlistenPreview: (() => void) | null = null
    let mounted = true
    void listenHost<{ kind: 'copy' | 'drop' | 'notify' | 'code' | 'volume' | 'route' }>(
      'island-particle-preview',
      ({ kind }) => {
        const eng = engineRef.current
        if (!eng) return
        clearPreview()
        eng.setEnabled(true)
        const ctx = eng.getEmitContext()

        if (kind === 'copy') {
          emitRegisteredParticle(ctx, 'intake.copySuction', { preview: '#38bdf8' })
        } else if (kind === 'drop') {
          const st = { receiving: true, pointerRatioX: 0.5 }
          eng.setContinuous('preview-drop', createDropGravityField(() => st))
          previewTimers.push(
            window.setTimeout(() => {
              eng.clearContinuous('preview-drop')
              emitRegisteredParticle(eng.getEmitContext(), 'intake.dropGravity', { mode: 'drop' })
            }, 1100)
          )
        } else if (kind === 'notify') {
          emitRegisteredParticle(ctx, 'notify.notifyRipple', {
            source: 'wechat',
            tone: 'success',
            burst: true,
          })
          const start = performance.now()
          const dur = 2000
          const ember: NotifyEmberState = { active: true, ratio: 1, paused: false, color: 'wechat' }
          eng.setContinuous('preview-ember', createNotifyEmberHook(() => ember))
          const step = (now: number) => {
            const left = Math.max(0, 1 - (now - start) / dur)
            ember.ratio = left
            if (left > 0.01) {
              previewRaf = requestAnimationFrame(step)
            } else {
              ember.active = false
              eng.clearContinuous('preview-ember')
              previewRaf = null
            }
          }
          previewRaf = requestAnimationFrame(step)
        } else if (kind === 'code') {
          emitRegisteredParticle(ctx, 'notify.codeFocus', { phase: 'arrive' })
          previewTimers.push(
            window.setTimeout(() => {
              emitRegisteredParticle(eng.getEmitContext(), 'notify.codeFocus', { phase: 'copy' })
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
                })
              }, idx * 75)
            )
          })
        } else if (kind === 'route') {
          emitRegisteredParticle(ctx, 'flow.edgeSweep', { color: 'accent', direction: 'ltr' })
        }
      }
    ).then((off) => {
      if (!mounted) off()
      else unlistenPreview = off
    })

    return () => {
      mounted = false
      clearPreview()
      unlistenPreview?.()
      unsub()
      engine.destroy()
      engineRef.current = null
    }
    // 仅在首次挂载时创建引擎，尺寸与开关变化由独立 effect 增量同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 2. 同步总开关与画布几何尺寸
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    engine.setEnabled(enabled)
    engine.resize(width, height, cornerRadius)
  }, [enabled, width, height, cornerRadius])

  // 3. 监听日常瞬态微回执（复制底缘瞬吸 / 分流沿边流光 / 任务完成涟漪）
  useEffect(() => {
    const engine = engineRef.current
    if (!engine || !enabled) {
      prevReceiptKeyRef.current = livingReceipt?.key ?? null
      return
    }
    if (!livingReceipt) {
      prevReceiptKeyRef.current = null
      return
    }
    if (livingReceipt.key === prevReceiptKeyRef.current) return
    prevReceiptKeyRef.current = livingReceipt.key

    const ctx = engine.getEmitContext()
    if (livingReceipt.kind === 'copy') {
      emitRegisteredParticle(ctx, 'intake.copySuction', {
        preview: livingReceipt.preview,
      })
    } else if (livingReceipt.kind === 'route') {
      emitRegisteredParticle(ctx, 'flow.edgeSweep', {
        color: 'accent',
        direction: 'ltr',
      })
    } else if (livingReceipt.kind === 'done') {
      emitRegisteredParticle(ctx, 'notify.notifyRipple', {
        source: 'notice',
        tone: 'success',
        burst: true,
      })
    }
  }, [enabled, livingReceipt])

  // 4. 监听音量调节与静音变化（发光粒子头 + 方向性拖尾）
  useEffect(() => {
    const engine = engineRef.current
    const activeVolume = livingReceipt?.kind === 'volume' || volumeDragging
    const prevVol = prevVolumeRef.current
    const prevMuted = prevMutedRef.current
    prevVolumeRef.current = volumeFillPercent
    prevMutedRef.current = audioMuted

    if (!engine || !enabled || !activeVolume) return
    const delta = volumeFillPercent - prevVol
    const muteChanged = audioMuted !== prevMuted
    if (Math.abs(delta) < 0.5 && !muteChanged) return

    emitRegisteredParticle(engine.getEmitContext(), 'flow.volumeTrail', {
      percent: volumeFillPercent,
      delta: muteChanged ? 0 : delta,
      muted: audioMuted,
    })
  }, [enabled, livingReceipt, volumeDragging, volumeFillPercent, audioMuted])

  // 5. 监听通知脉冲进场涟漪 + 底缘燃尽发光微粒倒计时
  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return

    if (!enabled || !activePulseBanner || activePulseBanner.phase !== 'pulse') {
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
    }
    engine.setContinuous('notify-ember', createNotifyEmberHook(() => emberStateRef.current))

    const pulseSig = `${activePulseBanner.id}:${activePulseBanner.updatedAt}`
    if (pulseSig !== prevPulseKeyRef.current) {
      prevPulseKeyRef.current = pulseSig
      emitRegisteredParticle(engine.getEmitContext(), 'notify.notifyRipple', {
        source: activePulseBanner.source,
        tone: activePulseBanner.tone,
        burst: true,
      })
    }
  }, [enabled, activePulseBanner])

  // 6. 监听验证码直拷进场定格与点击复制溅光
  useEffect(() => {
    const engine = engineRef.current
    const wasShowing = prevQuickCodeRef.current
    const wasCopying = prevCopyingCodeRef.current
    prevQuickCodeRef.current = showQuickCode
    prevCopyingCodeRef.current = copyingQuickCode

    if (!engine || !enabled) return
    if (showQuickCode && !wasShowing) {
      emitRegisteredParticle(engine.getEmitContext(), 'notify.codeFocus', { phase: 'arrive' })
    } else if (copyingQuickCode && !wasCopying) {
      emitRegisteredParticle(engine.getEmitContext(), 'notify.codeFocus', { phase: 'copy' })
    }
  }, [enabled, showQuickCode, copyingQuickCode])

  // 7. 监听文件拖放引力星尘与投放坍缩回弹
  useEffect(() => {
    const engine = engineRef.current
    const wasDropActive = prevDropActiveRef.current
    prevDropActiveRef.current = dropZoneMorphActive

    if (!engine) return
    if (enabled && dropZoneMorphActive) {
      engine.setContinuous(
        'drop-gravity',
        createDropGravityField(() => dropStateRef.current)
      )
    } else {
      engine.clearContinuous('drop-gravity')
      if (enabled && wasDropActive && !dropZoneMorphActive) {
        emitRegisteredParticle(engine.getEmitContext(), 'intake.dropGravity', { mode: 'drop' })
      }
    }
  }, [enabled, dropZoneMorphActive])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-[14] h-full w-full rounded-[inherit]"
    />
  )
}

export default IslandParticleLayer
