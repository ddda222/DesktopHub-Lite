/**
 * 场景 2：`nav.tabSweep` —— 顶栏 9 分类切换「真六角蜂巢斜向波前」。
 *
 * 视觉与物理特性：
 * - 默认时长 250ms（显式传入 `durationMs` 时按 `[140, 280]` 钳位，保证单测与宿主双兼容）；
 * - 左右切换严格对称：`dir === 1` 使用 `diagonal-ltr`，`dir === -1` 使用 `diagonal-rtl`；
 * - 内容区 `.ordinary-pane` 使用 14° 斜切 `polygon(...)` `clip-path`，与 1.5px 珍珠银能量刃 **0px 严格共线**；
 * - 快切检测（< 220ms 连续切换）将起始 `clipPath` 保底推进至 `32%`，彻底消除中途 90% 死灰空板闪烁；
 * - 顶栏 14 颗彗星微粒裁剪至顶栏高度内，绝不砸落到页面正文上；
 * - 每次 `replace-restart` 立即复位旧 DOM `clipPath` 并清空旧微粒池，不留残渣。
 */
import {
  buildCapsulePath2D,
  clamp01,
  drawDynamicHexWavefront,
  drawMiniHexLockBox,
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
const SLANT_DEG = 14
const SPARK_COUNT = 12
const MAX_ACTIVE_HEX_PLATES = 144

let lastSweepStartWallMs = -10_000

export const navTabSweepEffect: ParticleEffectDefinition<'nav.tabSweep'> = {
  id: 'nav.tabSweep',
  category: 'nav',
  label: '顶栏分类微晶扫掠',
  emit(ctx, payload: NavTabSweepPayload) {
    const { width, height, theme, runScene } = ctx
    if (width <= 4 || height <= 4) return

    // 每次切换立刻清空瞬态离散池，防止快切期间旧粒残留漂浮
    ctx.clearTransientPool?.()

    const nowWall = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const isRapidSwitch = nowWall - lastSweepStartWallMs < 220
    lastSweepStartWallMs = nowWall

    const durationMs = Math.max(140, Math.min(280, payload.durationMs ?? 250))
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
          birthT: (i / TAB_TRAIL_PARTICLES) * durSec * 0.1,
          arriveT: durSec * (0.3 + n1 * 0.16),
          driftAmp: 1.0,
          size: i % 4 === 0 ? 7.6 : 6.0 + n2 * 1.8,
          baseAlpha: 0.68 + n1 * 0.26,
          spriteIdx: i % 4 === 0 ? 0 : i % 3 === 0 ? 2 : 1,
          flags: PARTICLE_FLAG_PERIMETER | (i % 5 === 0 ? PARTICLE_FLAG_WELD : 0),
          priority: 3,
        })
      }
    }

    // 立即复位旧 clipPath，杜绝上一轮切页半截残留
    if (payload.paneEl) {
      payload.paneEl.style.clipPath = ''
    }
    const restoreDom = createDomRestoreGuard(payload.paneEl)
    let lastClipKey = ''

    const rawSlantPct =
      ((Math.tan((SLANT_DEG * Math.PI) / 180) * Math.max(16, pane.height)) / Math.max(16, pane.width)) * 100
    const slantPct = Math.max(4, Math.min(10, rawSlantPct))

    const paneClipPath =
      typeof Path2D !== 'undefined'
        ? buildCapsulePath2D(pane.left, pane.top, Math.max(8, pane.width), Math.max(8, pane.height), 10, false)
        : null
    const toolbarClipH = Math.max(36, pane.top)

    runScene({
      channel: 'nav.tabSweep',
      durationMs,
      restoreDom,
      onCancel: restoreDom,
      render(rctx, elapsedMs) {
        const rawU = clamp01(elapsedMs / durationMs)
        const tSec = elapsedMs / 1000

        // 1. 顶栏彗星尾迹（严格裁剪在顶栏高度内，绝不砸到内容正文）与克制双线六角锁框
        if (hasTargetTab && payload.toTabRect) {
          if (hasTabTrail) {
            pool.stepAll(tSec, tmpXY, 0.08)
            rctx.save()
            rctx.beginPath()
            rctx.rect(0, 0, width, toolbarClipH)
            rctx.clip()
            pool.drawTrailsBatched(rctx, tSec, atlas, tmpXY)
            pool.drawSpritesAndWelds(rctx, tSec, atlas, 0.03, 0.08)
            rctx.restore()
          }

          if (rawU <= 0.94) {
            const to = payload.toTabRect
            const tcx = to.left + to.width * 0.5
            const tcy = to.top + to.height * 0.5
            const lockRadius = Math.max(5.5, Math.min(to.width, to.height) * 0.38)
            const lockEnv =
              rawU < 0.22
                ? easeOutCubic(rawU / 0.22)
                : rawU > 0.72
                  ? clamp01(1 - (rawU - 0.72) / 0.22)
                  : 1
            drawMiniHexLockBox(rctx, tcx, tcy, lockRadius * (1.03 - 0.05 * rawU), lockEnv * 0.64, atlas)

            if (atlas.spriteWeld && rawU >= 0.26 && rawU <= 0.6) {
              const wEnv = Math.sin(((rawU - 0.26) / 0.34) * Math.PI)
              const sz = 12
              rctx.save()
              rctx.globalAlpha = wEnv * 0.74
              rctx.drawImage(atlas.spriteWeld, tcx - sz * 0.5, tcy - sz * 0.5, sz, sz)
              rctx.restore()
            }
          }
        }

        // 2. 内容区 14° 斜向真六角蜂巢窄带波前与严格共线 polygon clip-path 同步显形
        if (pane.width >= 16 && pane.height >= 16 && rawU >= 0.08 && rawU <= 0.94) {
          const baseProgress = easeOutCubic(clamp01((rawU - 0.08) / 0.82))
          const floorFrac = isRapidSwitch ? 0.32 : 0.08
          const waveU = floorFrac + (1 - floorFrac) * baseProgress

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
          drawDynamicHexWavefront(
            rctx,
            { x: pane.left, y: pane.top, w: pane.width, h: pane.height },
            waveU,
            {
              direction: plateDir,
              cellSize: 13,
              bandWidthPx: 44,
              slantDeg: SLANT_DEG,
              fillOpacityScale: 0.58,
              bevelOpacityScale: 1.0,
              maxActivePlates: MAX_ACTIVE_HEX_PLATES,
            },
            atlas
          )

          // 与 polygon clip-path 0px 严格共线的 1.5px 珍珠银能量刃 + 4px 柔晕 + 12 颗微晶火花 + 2 颗十字星芒
          const topFrac = dir === 1 ? topPct / 100 : (100 - topPct) / 100
          const botFrac = dir === 1 ? botPct / 100 : (100 - botPct) / 100
          const xTop = pane.left + pane.width * topFrac
          const xBot = pane.left + pane.width * botFrac
          const seamAlpha = Math.sin(clamp01(baseProgress) * Math.PI) * 0.92
          if (seamAlpha > 0.02) {
            rctx.globalAlpha = seamAlpha * 0.22
            rctx.strokeStyle = atlas.plateBevelCss
            rctx.lineWidth = 4.0
            rctx.beginPath()
            rctx.moveTo(xTop, pane.top)
            rctx.lineTo(xBot, pane.top + pane.height)
            rctx.stroke()

            rctx.globalAlpha = seamAlpha * 0.96
            rctx.strokeStyle = atlas.seamFrontCss
            rctx.lineWidth = 1.5
            rctx.beginPath()
            rctx.moveTo(xTop, pane.top)
            rctx.lineTo(xBot, pane.top + pane.height)
            rctx.stroke()

            const sparkSpr = atlas.spriteCore
            if (sparkSpr) {
              for (let s = 0; s < SPARK_COUNT; s++) {
                const n1 = hash01(s * 19.7 + 2.3)
                const n2 = hash01(s * 43.1 + 5.1)
                const uLine = clamp01((s + 0.5) / SPARK_COUNT + 0.03 * Math.sin(tSec * 24 + s))
                const sx = xTop + (xBot - xTop) * uLine + (n1 - 0.5) * 10
                const sy = pane.top + pane.height * uLine + (n2 - 0.5) * 4
                const sz = 4.5 + n1 * 3.0
                rctx.globalAlpha = seamAlpha * (0.48 + 0.4 * n2)
                rctx.drawImage(sparkSpr, sx - sz * 0.5, sy - sz * 0.5, sz, sz)
              }
            }

            if (atlas.spriteWeld) {
              const sz = 14
              const u1 = clamp01(0.28 + 0.14 * Math.sin(tSec * 28))
              const u2 = clamp01(0.72 - 0.14 * Math.cos(tSec * 24))
              const sx1 = xTop + (xBot - xTop) * u1
              const sy1 = pane.top + pane.height * u1
              const sx2 = xTop + (xBot - xTop) * u2
              const sy2 = pane.top + pane.height * u2
              rctx.globalAlpha = seamAlpha * 0.94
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
