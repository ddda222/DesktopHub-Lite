/**
 * 场景 4：`receipt.inPlaceWipe` —— 快捷 OCR / 复制 / 验证码 / 分流 / 外设 UI 回执「原位真六角微晶刷写」。
 *
 * 视觉与物理特性：
 * - 总时长 250ms（`easeInOutCubic` 扫掠 + 末尾定格），严格约束在 `.capsule-safe-frame` 内保持 0px 锁宽；
 * - 使用高性能动态窄带正六边形蜂巢波前（11px 单元、10° 斜刃、38px 窄带）+ 1.5px 珍珠银光刃 + 14px 十字星芒；
 * - 若传入 `receiptEl`，同步执行量化 `inset(...)` clipPath 波前揭幕并绑定幂等 `createDomRestoreGuard`；
 * - 严禁盲打兜底：仅当 `focusX` / `focusY` 为真实 DOM 测量有限坐标时绘制双线六角锁框，否则优雅退化为整框微晶波前掠光与封边。
 */
import { extractHexColor } from '../../colors'
import {
  bakeNanoContour,
  clamp01,
  createTintedAccentSprite,
  drawDynamicHexWavefront,
  drawEdgeSealGlint,
  drawMiniHexLockBox,
  easeInOutCubic,
  getNanoSpriteAtlas,
  hash01,
  NanoParticlePool,
  PARTICLE_FLAG_PERIMETER,
  PARTICLE_FLAG_WELD,
} from '../../nanoPrimitives'
import { createDomRestoreGuard } from '../../nanoScheduler'
import type { ParticleEffectDefinition, ReceiptInPlaceWipePayload } from '../../types'

const WIPE_PARTICLES = 22
const WIPE_DURATION_MS = 250
const MAX_WIPE_HEX_PLATES = 120

export const receiptInPlaceWipeEffect: ParticleEffectDefinition<'receipt.inPlaceWipe'> = {
  id: 'receipt.inPlaceWipe',
  category: 'flow',
  label: '原位微晶刷写回执',
  emit(ctx, payload: ReceiptInPlaceWipePayload) {
    const { width, height, safeRect, theme, runScene } = ctx
    if (width <= 4 || height <= 4) return

    const box = payload.safeRect ?? safeRect
    const bx = Math.max(0, box.left)
    const by = Math.max(0, box.top)
    const bw = Math.max(24, Math.min(width - bx, box.width))
    const bh = Math.max(12, Math.min(height - by, box.height))

    const durationMs = WIPE_DURATION_MS
    const durSec = durationMs / 1000
    const ltr = payload.direction !== 'rtl'
    const dpr = typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1
    const atlas = getNanoSpriteAtlas(theme, dpr)
    const tmpXY = new Float32Array(2)

    const extractedHex = payload.kind === 'copy' ? extractHexColor(payload.preview) : null
    const tintedSprite = extractedHex ? createTintedAccentSprite(extractedHex, atlas.primaryRgb, 16) : null

    const pool = new NanoParticlePool(WIPE_PARTICLES)
    const boxRadius = Math.min(14, bh * 0.45)
    const boxBaked = bakeNanoContour(
      {
        shape: 'floating',
        rect: { x: bx, y: by, w: bw, h: bh, cornerRadius: boxRadius },
      },
      72
    )

    const isFocusKind =
      payload.kind === 'code-arrive' || payload.kind === 'code-copy' || payload.kind === 'ocr'
    const hasRealFocus =
      isFocusKind &&
      typeof payload.focusX === 'number' &&
      typeof payload.focusY === 'number' &&
      Number.isFinite(payload.focusX) &&
      Number.isFinite(payload.focusY)
    const focusX = hasRealFocus ? (payload.focusX as number) : bx + bw * 0.5
    const focusY = hasRealFocus ? (payload.focusY as number) : by + bh * 0.5

    for (let i = 0; i < WIPE_PARTICLES; i++) {
      const n1 = hash01(i * 19.37 + 1.1)
      const n2 = hash01(i * 41.73 + 5.3)
      const ratio = WIPE_PARTICLES > 1 ? i / (WIPE_PARTICLES - 1) : 0.5

      let sx: number
      let sy: number
      let tx: number
      let ty: number

      if (payload.kind === 'code-copy' && hasRealFocus) {
        const angle = ratio * Math.PI * 2
        const radX = Math.min(24, bw * 0.14)
        const radY = Math.min(12, bh * 0.38)
        sx = focusX + Math.cos(angle) * radX
        sy = focusY + Math.sin(angle) * radY
        tx = focusX + Math.cos(angle) * 3
        ty = focusY + Math.sin(angle) * 2
      } else if (hasRealFocus) {
        sx = ltr ? bx + 6 + ratio * bw * 0.42 : bx + bw - 6 - ratio * bw * 0.42
        sy = by + bh * (0.24 + n1 * 0.52)
        tx = focusX + (n1 - 0.5) * 14
        ty = focusY + (n2 - 0.5) * Math.min(10, bh * 0.34)
      } else {
        // 全宽波前协同流光（彻底告别复制场景底边硬珠链）
        sx = ltr ? bx + 4 + ratio * bw * 0.32 : bx + bw - 4 - ratio * bw * 0.32
        sy = by + bh * (0.2 + n1 * 0.6)
        tx = ltr ? bx + bw * (0.34 + ratio * 0.62) : bx + bw * (0.66 - ratio * 0.62)
        ty = by + bh * (0.22 + n2 * 0.56)
      }

      pool.setSlot({
        startX: sx,
        startY: sy,
        ctrlX: (sx + tx) * 0.5,
        ctrlY: (sy + ty) * 0.5 + (i % 2 === 0 ? -2.8 : 2.8),
        dstX: tx,
        dstY: ty,
        birthT: ratio * durSec * 0.16,
        arriveT: durSec * (0.5 + n2 * 0.28),
        driftAmp: 1.0,
        size: i % 5 === 0 ? 7.6 : 5.6 + n1 * 2.0,
        baseAlpha: 0.64 + n2 * 0.28,
        spriteIdx: i % 5 === 0 ? 0 : i % 3 === 0 ? 2 : 1,
        flags: PARTICLE_FLAG_PERIMETER | (i % 6 === 0 ? PARTICLE_FLAG_WELD : 0),
        priority: 3,
      })
    }

    const receiptEl = payload.receiptEl ?? null
    if (receiptEl) {
      receiptEl.style.clipPath = ''
    }
    const restoreDom = createDomRestoreGuard(receiptEl)
    let lastClipPx = -1

    runScene({
      channel: 'receipt.inPlaceWipe',
      durationMs,
      restoreDom,
      onCancel: restoreDom,
      render(rctx, elapsedMs) {
        const rawU = clamp01(elapsedMs / durationMs)
        const tSec = elapsedMs / 1000
        const waveU = easeInOutCubic(clamp01(rawU / 0.8))

        // 同步揭幕新回执 DOM（严禁“空板撒珠 -> 熄灭 -> 硬切出字”）
        if (receiptEl) {
          if (waveU >= 0.94) {
            if (lastClipPx !== 0) {
              lastClipPx = 0
              receiptEl.style.clipPath = ''
            }
          } else {
            const hidePx = Math.max(0, Math.round((1 - waveU) * bw))
            if (hidePx !== lastClipPx) {
              lastClipPx = hidePx
              receiptEl.style.clipPath = ltr
                ? `inset(0px ${hidePx}px 0px 0px)`
                : `inset(0px 0px 0px ${hidePx}px)`
            }
          }
        }

        rctx.save()
        if (boxBaked.clipPath) rctx.clip(boxBaked.clipPath)

        // 1. 动态窄带真六角蜂巢微晶波前
        if (rawU <= 0.86) {
          drawDynamicHexWavefront(
            rctx,
            { x: bx, y: by, w: bw, h: bh },
            waveU,
            {
              direction: ltr ? 'ltr' : 'rtl',
              cellSize: 11,
              bandWidthPx: 38,
              slantDeg: 10,
              opacityScale: 0.86,
              fillOpacityScale: 0.56,
              bevelOpacityScale: 1.0,
              maxActivePlates: MAX_WIPE_HEX_PLATES,
            },
            atlas
          )

          // 1.5px 珍珠银光刃 + 14px 锐利十字星芒
          const seamX = ltr ? bx + bw * waveU : bx + bw * (1 - waveU)
          const seamAlpha = Math.sin(waveU * Math.PI) * 0.92
          if (seamAlpha > 0.02) {
            const slantDx = Math.tan((10 * Math.PI) / 180) * bh * 0.5 * (ltr ? -1 : 1)
            rctx.globalAlpha = seamAlpha
            rctx.strokeStyle = atlas.seamFrontCss
            rctx.lineWidth = 1.5
            rctx.beginPath()
            rctx.moveTo(seamX + slantDx, by + 1)
            rctx.lineTo(seamX - slantDx, by + bh - 1)
            rctx.stroke()

            if (atlas.spriteWeld) {
              const sz = 14
              rctx.drawImage(atlas.spriteWeld, seamX - sz * 0.5, by + bh * 0.5 - sz * 0.5, sz, sz)
            }
          }
        }

        // 2. 彗星粒子流与焊点
        pool.stepAll(tSec, tmpXY, 0.09)
        pool.drawTrailsBatched(rctx, tSec, atlas, tmpXY)
        pool.drawSpritesAndWelds(rctx, tSec, atlas, 0.03, 0.09)

        if (tintedSprite && rawU < 0.78) {
          rctx.globalAlpha = Math.sin(rawU * Math.PI) * 0.42
          const sz = 11
          for (let k = 0; k < 3; k++) {
            const idx = k * 5
            rctx.drawImage(tintedSprite, pool.curX[idx] - sz * 0.5, pool.curY[idx] - sz * 0.5, sz, sz)
          }
        }

        // 3. 仅在真实按钮焦点坐标存在时绘制双线六角锁框，杜绝空打
        if (hasRealFocus) {
          const lockEnv =
            rawU < 0.28
              ? rawU / 0.28
              : rawU > 0.74
                ? clamp01(1 - (rawU - 0.74) / 0.26)
                : 1
          const baseR = Math.min(11, Math.max(6, bh * 0.36))
          const radius = payload.kind === 'code-copy' ? baseR * (1.05 - 0.22 * rawU) : baseR
          drawMiniHexLockBox(rctx, focusX, focusY, radius, lockEnv * 0.9, atlas)
          if (payload.kind === 'code-copy' && atlas.spriteWeld && rawU >= 0.2 && rawU <= 0.8) {
            const wEnv = Math.sin(((rawU - 0.2) / 0.6) * Math.PI)
            const sz = 16
            rctx.globalAlpha = wEnv * 0.88
            rctx.drawImage(atlas.spriteWeld, focusX - sz * 0.5, focusY - sz * 0.5, sz, sz)
          }
        }

        rctx.restore()

        // 4. 无焦点时以干净整框封边掠光收尾
        if (!hasRealFocus && rawU >= 0.72) {
          drawEdgeSealGlint(rctx, boxBaked, clamp01((rawU - 0.72) / 0.28), atlas, tmpXY, 0.72)
        }

        if (rawU >= 1) {
          restoreDom()
          return false
        }
        return true
      },
    })
  },
}
