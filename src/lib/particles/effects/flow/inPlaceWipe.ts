/**
 * 场景 4：`receipt.inPlaceWipe` —— 快捷 OCR / 复制 / 验证码按钮 / 分流 / 外设 UI 回执「原位微晶刷写」。
 *
 * 视觉与物理特性：
 * - 总时长 200ms（`easeInOutCubic` 扫掠 + 末尾 40ms 银白定格），严格约束在 `.capsule-safe-frame` 内，保持 0px 锁宽；
 * - 通透甲片镀层（`fillOpacityScale: 0.34`、`bevelOpacityScale: 0.96`），绝不遮糊回执文字；
 * - 剪贴板复制含 `#RRGGBB` 色值时，初始化预渲染 1 张低饱和微晕离屏精灵点缀前 ≤ 3 颗粒子（彻底消除粗糙 `ctx.arc`）；
 * - 验证码与快捷 OCR 在传入的真实按钮焦点位描亮银白微型六角锁框，点击复制时向内微缩咬合闪一颗暖珍珠白焊点。
 */
import { extractHexColor } from '../../colors'
import {
  buildCapsulePath2D,
  buildPlateGrid,
  clamp01,
  createPlateGridBuffers,
  createTintedAccentSprite,
  drawMiniHexLockBox,
  drawPlateWavefront,
  easeInOutCubic,
  getNanoSpriteAtlas,
  hash01,
  NanoParticlePool,
  PARTICLE_FLAG_PERIMETER,
  PARTICLE_FLAG_WELD,
} from '../../nanoPrimitives'
import type { ParticleEffectDefinition, ReceiptInPlaceWipePayload } from '../../types'

const WIPE_PARTICLES = 22
const WIPE_PLATES = 24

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

    const durationMs = 200
    const durSec = durationMs / 1000
    const ltr = payload.direction !== 'rtl'
    const dpr = typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1
    const atlas = getNanoSpriteAtlas(theme, dpr)
    const tmpXY = new Float32Array(2)

    // 复制文本含 #RRGGBB 时仅预渲染 1 张低饱和微晕离屏精灵（≤ 3 颗粒子叠加，禁用 ctx.arc 硬圆点）
    const extractedHex = payload.kind === 'copy' ? extractHexColor(payload.preview) : null
    const tintedSprite = extractedHex ? createTintedAccentSprite(extractedHex, atlas.primaryRgb, 16) : null

    const pool = new NanoParticlePool(WIPE_PARTICLES)
    const plates = createPlateGridBuffers(WIPE_PLATES)
    const plateCount = buildPlateGrid(
      { x: bx, y: by, w: bw, h: bh },
      { maxPlates: WIPE_PLATES, direction: ltr ? 'ltr' : 'rtl' },
      plates
    )

    const isFocusKind =
      payload.kind === 'code-arrive' || payload.kind === 'code-copy' || payload.kind === 'ocr'
    const focusX = payload.focusX ?? bx + bw * 0.78
    const focusY = payload.focusY ?? by + bh * 0.5

    for (let i = 0; i < WIPE_PARTICLES; i++) {
      const n1 = hash01(i * 19.37 + 1.1)
      const n2 = hash01(i * 41.73 + 5.3)
      const ratio = WIPE_PARTICLES > 1 ? i / (WIPE_PARTICLES - 1) : 0.5

      let sx: number
      let sy: number
      let tx: number
      let ty: number

      if (payload.kind === 'copy') {
        sx = bx + 6 + ratio * Math.max(12, bw - 12)
        sy = by + bh - 1.5
        tx = bx + 8 + Math.min(1, ratio * 0.86 + 0.08) * Math.max(12, bw - 16)
        ty = by + bh * (0.28 + n1 * 0.44)
      } else if (payload.kind === 'code-copy') {
        const angle = ratio * Math.PI * 2
        const radX = Math.min(24, bw * 0.14)
        const radY = Math.min(12, bh * 0.38)
        sx = focusX + Math.cos(angle) * radX
        sy = focusY + Math.sin(angle) * radY
        tx = focusX + Math.cos(angle) * 3
        ty = focusY + Math.sin(angle) * 2
      } else if (isFocusKind) {
        sx = bx + bw * (0.22 + ratio * 0.52)
        sy = by + (i % 2 === 0 ? 2 : bh - 2)
        tx = focusX + (n1 - 0.5) * 16
        ty = focusY + (n2 - 0.5) * Math.min(10, bh * 0.38)
      } else {
        sx = ltr ? bx + 4 + ratio * bw * 0.35 : bx + bw - 4 - ratio * bw * 0.35
        sy = by + bh * (0.22 + n1 * 0.56)
        tx = ltr ? bx + bw * (0.35 + ratio * 0.6) : bx + bw * (0.65 - ratio * 0.6)
        ty = by + bh * (0.24 + n2 * 0.52)
      }

      pool.setSlot({
        startX: sx,
        startY: sy,
        ctrlX: (sx + tx) * 0.5,
        ctrlY: (sy + ty) * 0.5 + (i % 2 === 0 ? -2.5 : 2.5),
        dstX: tx,
        dstY: ty,
        birthT: ratio * durSec * 0.18,
        arriveT: durSec * (0.52 + n2 * 0.28),
        driftAmp: 1.0,
        size: i % 5 === 0 ? 7.6 : 5.8 + n1 * 2.0,
        baseAlpha: 0.58 + n2 * 0.32,
        spriteIdx: i % 5 === 0 ? 0 : i % 3 === 0 ? 2 : 1,
        flags: PARTICLE_FLAG_PERIMETER | (i % 6 === 0 ? PARTICLE_FLAG_WELD : 0),
        priority: 3,
      })
    }

    const clipPath =
      typeof Path2D !== 'undefined'
        ? buildCapsulePath2D(bx, by, bw, bh, Math.min(14, bh * 0.45), false)
        : null

    runScene({
      channel: 'receipt.inPlaceWipe',
      durationMs,
      render(rctx, elapsedMs) {
        const rawU = clamp01(elapsedMs / durationMs)
        const tSec = elapsedMs / 1000
        const waveU = easeInOutCubic(clamp01(rawU / 0.8))

        rctx.save()
        if (clipPath) rctx.clip(clipPath)

        // 1. 通透窄带微晶甲片波前
        if (rawU <= 0.86) {
          drawPlateWavefront(
            rctx,
            plates,
            plateCount,
            waveU,
            {
              bandBack: -0.18,
              bandFront: 0.06,
              bevel: 2.2,
              midX: bx + bw * 0.5,
              direction: ltr ? 'ltr' : 'rtl',
              opacityScale: 0.72,
              fillOpacityScale: 0.34,
              bevelOpacityScale: 0.96,
            },
            atlas
          )

          // 1px 暖珍珠白光缝 + 1 颗 12px 焊点星芒
          const seamX = ltr ? bx + bw * waveU : bx + bw * (1 - waveU)
          const seamAlpha = Math.sin(waveU * Math.PI) * 0.8
          if (seamAlpha > 0.02) {
            const slantDx = Math.tan((10 * Math.PI) / 180) * bh * 0.5 * (ltr ? -1 : 1)
            rctx.globalAlpha = seamAlpha
            rctx.strokeStyle = atlas.seamFrontCss
            rctx.lineWidth = 1.0
            rctx.beginPath()
            rctx.moveTo(seamX + slantDx, by + 1)
            rctx.lineTo(seamX - slantDx, by + bh - 1)
            rctx.stroke()

            if (atlas.spriteWeld) {
              const sz = 12
              rctx.drawImage(atlas.spriteWeld, seamX - sz * 0.5, by + bh * 0.5 - sz * 0.5, sz, sz)
            }
          }
        }

        // 2. 钛银粒子流与焊点
        pool.stepAll(tSec, tmpXY, 0.09)
        pool.drawTrailsBatched(rctx, tSec, atlas, tmpXY)
        pool.drawSpritesAndWelds(rctx, tSec, atlas, 0.03, 0.09)

        // 复制文本含色值时，仅用预渲染低饱和离屏精灵点缀 <= 3 颗核粒
        if (tintedSprite && rawU < 0.78) {
          rctx.globalAlpha = Math.sin(rawU * Math.PI) * 0.42
          const sz = 11
          for (let k = 0; k < 3; k++) {
            const idx = k * 5
            rctx.drawImage(tintedSprite, pool.curX[idx] - sz * 0.5, pool.curY[idx] - sz * 0.5, sz, sz)
          }
        }

        // 3. 验证码 / OCR 右侧按钮银白六角锁框 + 复制点击焊点
        if (isFocusKind) {
          const lockEnv =
            rawU < 0.3
              ? rawU / 0.3
              : rawU > 0.75
                ? clamp01(1 - (rawU - 0.75) / 0.25)
                : 1
          const baseR = Math.min(11, Math.max(6, bh * 0.36))
          const radius = payload.kind === 'code-copy' ? baseR * (1.05 - 0.22 * rawU) : baseR
          drawMiniHexLockBox(rctx, focusX, focusY, radius, lockEnv * 0.9, atlas)
          if (payload.kind === 'code-copy' && atlas.spriteWeld && rawU >= 0.2 && rawU <= 0.8) {
            const wEnv = Math.sin(((rawU - 0.2) / 0.6) * Math.PI)
            const sz = 16
            rctx.globalAlpha = wEnv * 0.85
            rctx.drawImage(atlas.spriteWeld, focusX - sz * 0.5, focusY - sz * 0.5, sz, sz)
          }
        }

        rctx.restore()
        return rawU < 1
      },
    })
  },
}
