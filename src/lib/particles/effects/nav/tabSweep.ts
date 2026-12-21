/**
 * 场景 2：`nav.tabSweep` —— 顶栏 9 分类切换「微晶扫掠重组」。
 *
 * 视觉与物理特性：
 * - 总时长 170ms（与 `pageSwitchDuration()` 对齐），`easeOutCubic` 干脆收尾；
 * - 左右切换严格对称：`dir === 1` 使用 `diagonal-ltr`，`dir === -1` 使用 `diagonal-rtl`；
 * - 内容区 `.ordinary-pane` 使用 14° 斜切 `polygon(...)` `clip-path`，与 1.2px 暖银斜向扫光缝 **0px 严格共线**；
 * - 通透甲片镀层（`fillOpacityScale: 0.30`、`bevelOpacityScale: 0.95`），清晰锐利不糊新页面文字；
 * - 顶栏 14 颗微粒精准从旧格飞向新格 + 目标格自适应尺寸微型六角锁框 + 1 颗 12px 轻闪焊点；
 * - 绑定幂等 `createDomRestoreGuard`，狂按 `1-9` 时通过 `replace-restart` 立刻复位，绝不残存半截页面。
 */
import {
  buildCapsulePath2D,
  buildPlateGrid,
  clamp01,
  createPlateGridBuffers,
  drawMiniHexLockBox,
  drawPlateWavefront,
  easeOutCubic,
  getNanoSpriteAtlas,
  hash01,
  NanoParticlePool,
  PARTICLE_FLAG_PERIMETER,
  PARTICLE_FLAG_WELD,
} from '../../nanoPrimitives'
import { createDomRestoreGuard } from '../../nanoScheduler'
import type { NavTabSweepPayload, ParticleEffectDefinition } from '../../types'

const TAB_TRAIL_PARTICLES = 14
const PANE_PLATES = 48
const SLANT_DEG = 14

export const navTabSweepEffect: ParticleEffectDefinition<'nav.tabSweep'> = {
  id: 'nav.tabSweep',
  category: 'nav',
  label: '顶栏分类微晶扫掠',
  emit(ctx, payload: NavTabSweepPayload) {
    const { width, height, theme, runScene } = ctx
    if (width <= 4 || height <= 4) return

    const durationMs = Math.max(120, Math.min(240, payload.durationMs ?? 170))
    const durSec = durationMs / 1000
    const dir = payload.direction
    const plateDir = dir === 1 ? 'diagonal-ltr' : 'diagonal-rtl'
    const dpr = typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1
    const atlas = getNanoSpriteAtlas(theme, dpr)
    const tmpXY = new Float32Array(2)

    const pane = payload.paneRect
    const hasTabTrail = Boolean(payload.fromTabRect && payload.toTabRect)
    const hasTargetTab = Boolean(payload.toTabRect)
    const pool = new NanoParticlePool(TAB_TRAIL_PARTICLES)
    const plates = createPlateGridBuffers(PANE_PLATES)
    const plateCount = buildPlateGrid(
      { x: pane.left, y: pane.top, w: pane.width, h: pane.height },
      { maxPlates: PANE_PLATES, direction: plateDir },
      plates
    )

    if (hasTabTrail && payload.fromTabRect && payload.toTabRect) {
      const from = payload.fromTabRect
      const to = payload.toTabRect
      const fromCx = from.left + from.width * 0.5
      const fromCy = from.top + from.height * 0.5
      const toCx = to.left + to.width * 0.5
      const toCy = to.top + to.height * 0.5
      const maxSpanY = Math.min(10, Math.max(4, Math.min(from.height, to.height) * 0.28))

      for (let i = 0; i < TAB_TRAIL_PARTICLES; i++) {
        const n1 = hash01(i * 23.17 + 3.1)
        const n2 = hash01(i * 57.41 + 6.7)
        const sy = fromCy + (n1 - 0.5) * 2 * maxSpanY
        const ty = toCy + (n2 - 0.5) * 2 * maxSpanY
        const sx = fromCx + (n2 - 0.5) * from.width * 0.35
        const tx = toCx + (n1 - 0.5) * to.width * 0.35
        pool.setSlot({
          startX: sx,
          startY: sy,
          ctrlX: (sx + tx) * 0.5,
          ctrlY: (sy + ty) * 0.5 + (i % 2 === 0 ? -3 : 3),
          dstX: tx,
          dstY: ty,
          birthT: (i / TAB_TRAIL_PARTICLES) * durSec * 0.12,
          arriveT: durSec * (0.32 + n1 * 0.16),
          driftAmp: 1.2,
          size: i % 4 === 0 ? 7.6 : 6.0 + n2 * 1.8,
          baseAlpha: 0.62 + n1 * 0.3,
          spriteIdx: i % 4 === 0 ? 0 : i % 3 === 0 ? 2 : 1,
          flags: PARTICLE_FLAG_PERIMETER | (i % 5 === 0 ? PARTICLE_FLAG_WELD : 0),
          priority: 3,
        })
      }
    }

    const restoreDom = createDomRestoreGuard(payload.paneEl)
    let lastClipKey = ''

    // 计算 14° 斜边占内容区宽度的比例（钳位 4%..10%，避免过矮或过窄比例失真）
    const rawSlantPct =
      ((Math.tan((SLANT_DEG * Math.PI) / 180) * Math.max(16, pane.height)) / Math.max(16, pane.width)) * 100
    const slantPct = Math.max(4, Math.min(10, rawSlantPct))

    const paneClipPath =
      typeof Path2D !== 'undefined'
        ? buildCapsulePath2D(pane.left, pane.top, Math.max(8, pane.width), Math.max(8, pane.height), 10, false)
        : null

    runScene({
      channel: 'nav.tabSweep',
      durationMs,
      restoreDom,
      onCancel: restoreDom,
      render(rctx, elapsedMs) {
        const rawU = clamp01(elapsedMs / durationMs)
        const tSec = elapsedMs / 1000

        // 1. 顶栏磁吸微粒尾迹与目标格精密六角锁框（0%..85%）
        if (hasTargetTab && payload.toTabRect) {
          if (hasTabTrail) {
            pool.stepAll(tSec, tmpXY, 0.08)
            rctx.save()
            pool.drawTrailsBatched(rctx, tSec, atlas, tmpXY)
            pool.drawSpritesAndWelds(rctx, tSec, atlas, 0.03, 0.08)
            rctx.restore()
          }

          const to = payload.toTabRect
          const tcx = to.left + to.width * 0.5
          const tcy = to.top + to.height * 0.5
          const lockRadius = Math.max(6, Math.min(to.width, to.height) * 0.44)
          const lockEnv =
            rawU < 0.25
              ? easeOutCubic(rawU / 0.25)
              : rawU > 0.72
                ? clamp01(1 - (rawU - 0.72) / 0.28)
                : 1
          drawMiniHexLockBox(rctx, tcx, tcy, lockRadius * (1.04 - 0.06 * rawU), lockEnv * 0.86, atlas)

          // 到达瞬间在目标格闪一颗 12px 暖银焊点
          if (atlas.spriteWeld && rawU >= 0.28 && rawU <= 0.62) {
            const wEnv = Math.sin(((rawU - 0.28) / 0.34) * Math.PI)
            const sz = 12
            rctx.save()
            rctx.globalAlpha = wEnv * 0.72
            rctx.drawImage(atlas.spriteWeld, tcx - sz * 0.5, tcy - sz * 0.5, sz, sz)
            rctx.restore()
          }
        }

        // 2. 内容区斜向微晶波前（10%..92%）与严格共线 14° polygon clip-path 同步显形
        if (pane.width >= 16 && pane.height >= 16 && rawU >= 0.1 && rawU <= 0.94) {
          const waveU = easeOutCubic(clamp01((rawU - 0.1) / 0.8))

          // 推进百分比从 -slantPct 走到 100 + slantPct，保证起止两端严格贴合左右边缘
          const sweepPct = waveU * (100 + slantPct)
          const rawTopPct = Math.max(0, Math.min(100, sweepPct))
          const rawBotPct = Math.max(0, Math.min(100, sweepPct - slantPct))
          const topPct = Math.round(rawTopPct * 4) / 4
          const botPct = Math.round(rawBotPct * 4) / 4

          if (payload.paneEl) {
            const clipKey = dir === 1 ? `r${topPct},${botPct}` : `l${topPct},${botPct}`
            if (clipKey !== lastClipKey) {
              lastClipKey = clipKey
              if (waveU >= 0.96 || (topPct >= 100 && botPct >= 100)) {
                payload.paneEl.style.clipPath = ''
              } else if (dir === 1) {
                payload.paneEl.style.clipPath = `polygon(0% 0%, ${topPct}% 0%, ${botPct}% 100%, 0% 100%)`
              } else {
                const rt = (100 - topPct).toFixed(2)
                const rb = (100 - botPct).toFixed(2)
                payload.paneEl.style.clipPath = `polygon(${rt}% 0%, 100% 0%, 100% 100%, ${rb}% 100%)`
              }
            }
          }

          rctx.save()
          if (paneClipPath) rctx.clip(paneClipPath)
          drawPlateWavefront(
            rctx,
            plates,
            plateCount,
            waveU,
            {
              bandBack: -0.16,
              bandFront: 0.05,
              bevel: 2.6,
              midX: pane.left + pane.width * 0.5,
              direction: plateDir,
              opacityScale: 0.65,
              fillOpacityScale: 0.3,
              bevelOpacityScale: 0.95,
            },
            atlas
          )

          // 与 polygon clip-path 0px 严格共线的 1.2px 斜向银白扫光缝 + 2 颗沿斜缝游走的 12px 焊点
          const topFrac = dir === 1 ? topPct / 100 : (100 - topPct) / 100
          const botFrac = dir === 1 ? botPct / 100 : (100 - botPct) / 100
          const xTop = pane.left + pane.width * topFrac
          const xBot = pane.left + pane.width * botFrac
          const seamAlpha = Math.sin(waveU * Math.PI) * 0.78
          if (seamAlpha > 0.02) {
            rctx.globalAlpha = seamAlpha
            rctx.strokeStyle = atlas.seamFrontCss
            rctx.lineWidth = 1.2
            rctx.beginPath()
            rctx.moveTo(xTop, pane.top)
            rctx.lineTo(xBot, pane.top + pane.height)
            rctx.stroke()

            if (atlas.spriteWeld) {
              const sz = 12
              const u1 = clamp01(0.28 + 0.14 * Math.sin(tSec * 28))
              const u2 = clamp01(0.72 - 0.14 * Math.cos(tSec * 24))
              const sx1 = xTop + (xBot - xTop) * u1
              const sy1 = pane.top + pane.height * u1
              const sx2 = xTop + (xBot - xTop) * u2
              const sy2 = pane.top + pane.height * u2
              rctx.drawImage(atlas.spriteWeld, sx1 - sz * 0.5, sy1 - sz * 0.5, sz, sz)
              rctx.drawImage(atlas.spriteWeld, sx2 - sz * 0.5, sy2 - sz * 0.5, sz, sz)
            }
          }
          rctx.restore()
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
