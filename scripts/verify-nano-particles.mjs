#!/usr/bin/env node
/**
 * 纳米微晶微粒动效系统深度纯逻辑与静态契约单元测试（无浏览器 DOM 依赖）：
 * 1. 纳米原语、预烘焙 LUT 与三形态双壳几何（buildPlateGrid / bakeNanoContour / sampleBakedContour / NanoParticlePool）；
 * 2. `shell.morph` 真实双向逆向接管（展开 0.45 -> 收起，收起 0.35 -> 展开，不跳 1.0/0.0）与 `split` 8px 缝隙无甲片；
 * 3. `nav.tabSweep` 真实 14° 对称斜向 polygon clip-path 与连按 10 次清零；
 * 4. `ParticleEngine` 真实 P1–P6 抢占、P1 相位连续、P5 悬停抢占、P6 外部独占抢占、P2 平滑同源合并与休眠缩回 1×1 + display:none；
 * 5. `startupCoalesce` 迁移复用 NanoParticlePool 零回归（manualClock 回放不丢粒子、2.38s 时序与单调生长）；
 * 6. 零科技蓝调色契约与增强静态规范扫描（含 data-page、零 ctx.arc 硬圆点、零 .shift(、零帧内渐变）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const moduleUrlCache = new Map()

function resolveTsFile(fromFile, specifier) {
  let base
  if (specifier.startsWith('@/')) {
    base = path.join(root, 'src', specifier.slice(2))
  } else if (specifier.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), specifier)
  } else {
    return null
  }
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c
  }
  return null
}

function buildDataUrl(fullPath) {
  if (moduleUrlCache.has(fullPath)) return moduleUrlCache.get(fullPath)
  const source = fs.readFileSync(fullPath, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  })

  const tauriStubUrl = `data:text/javascript;base64,${Buffer.from(
    'export const invoke = async () => null; export const emit = async () => {}; export const listen = async () => () => {}; export const getCurrentWindow = () => ({ label: "bar", onFocusChanged: async () => () => {}, innerSize: async () => ({ width: 400, height: 40 }), scaleFactor: async () => 1 });',
    'utf8'
  ).toString('base64')}`

  const rewritten = outputText.replace(
    /((?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"])([^'"]+)(['"])/g,
    (match, prefix, spec, suffix) => {
      if (spec.startsWith('@tauri-apps/')) {
        return `${prefix}${tauriStubUrl}${suffix}`
      }
      const target = resolveTsFile(fullPath, spec)
      if (!target) return match
      return `${prefix}${buildDataUrl(target)}${suffix}`
    }
  )

  const url = `data:text/javascript;base64,${Buffer.from(rewritten, 'utf8').toString('base64')}`
  moduleUrlCache.set(fullPath, url)
  return url
}

async function loadTs(relPath) {
  const fullPath = path.join(root, relPath)
  return import(buildDataUrl(fullPath))
}

function collectFiles(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      collectFiles(full, exts, out)
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full)
    }
  }
  return out
}

/** 构造轻量级 Mock Canvas 2D 上下文，记录绘制操作与统计信息（零浏览器依赖）。 */
function createMockCanvas() {
  const ops = []
  const ctx = {
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    setTransform: () => {},
    clearRect: (...args) => ops.push(['clearRect', ...args]),
    save: () => ops.push(['save']),
    restore: () => ops.push(['restore']),
    clip: () => ops.push(['clip']),
    beginPath: () => {},
    closePath: () => {},
    rect: (...args) => ops.push(['rect', ...args]),
    moveTo: () => {},
    lineTo: () => {},
    fill: () => ops.push(['fill', ctx.fillStyle, ctx.globalAlpha]),
    stroke: () => ops.push(['stroke', ctx.strokeStyle, ctx.globalAlpha]),
    fillRect: (...args) => ops.push(['fillRect', ...args]),
    drawImage: () => ops.push(['drawImage', ctx.globalAlpha]),
  }
  const canvas = {
    width: 1,
    height: 1,
    style: { display: '', width: '', height: '' },
    getContext: () => ctx,
  }
  return { canvas, ctx, ops }
}

/** 安装可控的 fake requestAnimationFrame 与 document 环境。 */
function withFakeRafAndDom(fn) {
  const prevRaf = globalThis.requestAnimationFrame
  const prevCancel = globalThis.cancelAnimationFrame
  const prevDoc = globalThis.document
  let nextId = 1
  const queue = new Map()
  let rafCalls = 0
  let nowMs = 1000

  globalThis.requestAnimationFrame = (cb) => {
    rafCalls++
    const id = nextId++
    queue.set(id, cb)
    return id
  }
  globalThis.cancelAnimationFrame = (id) => {
    queue.delete(id)
  }
  const listeners = new Map()
  globalThis.document = {
    hidden: false,
    addEventListener: (k, cb) => {
      listeners.set(k, cb)
    },
    removeEventListener: (k) => {
      listeners.delete(k)
    },
    createElement: () => {
      const { canvas } = createMockCanvas()
      canvas.getContext = () => ({
        fillStyle: '',
        createRadialGradient: () => ({ addColorStop: () => {} }),
        createLinearGradient: () => ({ addColorStop: () => {} }),
        fillRect: () => {},
      })
      return canvas
    },
  }

  const stepRaf = (dtMs = 16.67) => {
    nowMs += dtMs
    const entries = [...queue.entries()]
    queue.clear()
    for (const [, cb] of entries) cb(nowMs)
  }

  const triggerVisibility = (hidden) => {
    globalThis.document.hidden = hidden
    listeners.get('visibilitychange')?.()
  }

  return Promise.resolve()
    .then(() =>
      fn({
        stepRaf,
        pendingCount: () => queue.size,
        getRafCalls: () => rafCalls,
        resetRafCalls: () => {
          rafCalls = 0
        },
        triggerVisibility,
      })
    )
    .finally(() => {
      globalThis.requestAnimationFrame = prevRaf
      globalThis.cancelAnimationFrame = prevCancel
      globalThis.document = prevDoc
    })
}

// ---------------------------------------------------------------------------
// 1. 纳米原语、预烘焙 LUT 与全形态几何契约测试
// ---------------------------------------------------------------------------

test('nanoPrimitives: buildPlateGrid 在 27px/36px/396px 高度及全方向均合法且不超上限', async () => {
  const { buildPlateGrid, createPlateGridBuffers, MAX_DEFAULT_PLATES } = await loadTs(
    'src/lib/particles/nanoPrimitives.ts'
  )

  const cases = [
    { name: '收起态 75% 缩放 (27px)', rect: { x: 0, y: 0, w: 220, h: 27 }, maxPlates: 160 },
    { name: '收起态 100% 缩放 (36px)', rect: { x: 10, y: 0, w: 310, h: 36 }, maxPlates: 160 },
    { name: '展开态 100% 缩放 (396px)', rect: { x: 0, y: 0, w: 460, h: 396 }, maxPlates: 112 },
  ]
  const dirs = ['center-out', 'ltr', 'rtl', 'diagonal', 'diagonal-ltr', 'diagonal-rtl', 'perimeter-in']

  for (const tc of cases) {
    const buf = createPlateGridBuffers(tc.maxPlates)
    for (const direction of dirs) {
      const count = buildPlateGrid(tc.rect, { maxPlates: tc.maxPlates, direction }, buf)
      assert.ok(count > 0, `${tc.name} (${direction}) 应生成至少 1 片甲片`)
      assert.ok(count <= tc.maxPlates && count <= MAX_DEFAULT_PLATES, `${tc.name} 甲片总数不得超上限`)
      for (let i = 0; i < count; i++) {
        assert.ok(Number.isFinite(buf.x[i]) && Number.isFinite(buf.y[i]), '甲片坐标不得为 NaN')
        assert.ok(Number.isFinite(buf.w[i]) && buf.w[i] >= 2, `甲片宽度必须 >= 2，实际=${buf.w[i]}`)
        assert.ok(Number.isFinite(buf.h[i]) && buf.h[i] > 0, `甲片高度必须 > 0，实际=${buf.h[i]}`)
        assert.ok(buf.wave[i] >= 0 && buf.wave[i] <= 1, `波前值必须在 [0, 1]，实际=${buf.wave[i]}`)
      }
    }
  }
})

test('nanoPrimitives: bakeNanoContour + sampleBakedContour 三形态误差 < 1px 且贴顶不画 y=0', async () => {
  const { bakeNanoContour, sampleBakedContour, sampleContourPoint } = await loadTs(
    'src/lib/particles/nanoPrimitives.ts'
  )
  const outLut = new Float32Array(2)
  const outRaw = new Float32Array(2)

  const specs = [
    { shape: 'floating', anchor: 'center', rect: { x: 4, y: 6, w: 280, h: 36, cornerRadius: 18 } },
    { shape: 'notch', anchor: 'left', rect: { x: 0, y: 0, w: 280, h: 36, cornerRadius: 16 } },
    { shape: 'notch', anchor: 'center', rect: { x: 0, y: 0, w: 280, h: 36, cornerRadius: 16 } },
    { shape: 'notch', anchor: 'right', rect: { x: 0, y: 0, w: 280, h: 36, cornerRadius: 16 } },
    {
      shape: 'split',
      anchor: 'left',
      rect: { x: 0, y: 0, w: 320, h: 40, cornerRadius: 16 },
      cardRect: { x: 0, y: 48, w: 504, h: 348, cornerRadius: 14 },
    },
    {
      shape: 'split',
      anchor: 'center',
      rect: { x: 92, y: 0, w: 320, h: 40, cornerRadius: 16 },
      cardRect: { x: 0, y: 48, w: 504, h: 348, cornerRadius: 14 },
    },
    {
      shape: 'split',
      anchor: 'right',
      rect: { x: 184, y: 0, w: 320, h: 40, cornerRadius: 16 },
      cardRect: { x: 0, y: 48, w: 504, h: 348, cornerRadius: 14 },
    },
  ]

  for (const spec of specs) {
    const baked = bakeNanoContour(spec, 128)
    for (let s = 0; s <= 40; s++) {
      const frac = s / 40
      sampleBakedContour(baked, frac, outLut)
      sampleContourPoint(spec, frac, outRaw)
      const err = Math.hypot(outLut[0] - outRaw[0], outLut[1] - outRaw[1])
      assert.ok(err < 1.0, `${spec.shape}/${spec.anchor} frac=${frac} LUT 误差应 < 1px，实际=${err.toFixed(3)}`)
      assert.ok(
        outLut[0] >= spec.rect.x - 0.01 && outLut[0] <= spec.rect.x + spec.rect.w + 0.01,
        `${spec.shape}/${spec.anchor} x 越界: ${outLut[0]}`
      )
      assert.ok(
        outLut[1] >= spec.rect.y - 0.01 && outLut[1] <= spec.rect.y + spec.rect.h + 0.01,
        `${spec.shape}/${spec.anchor} y 越界: ${outLut[1]}`
      )
      if (spec.shape === 'notch' || spec.shape === 'split') {
        assert.ok(outLut[1] > 0, `${spec.shape}/${spec.anchor} 贴顶形态不得采样顶边 y=0，实际 y=${outLut[1]}`)
      }
    }
  }
})

test('nanoPrimitives: NanoParticlePool 超容量写入零抛错、零扩容且 evalAll 回放不丢粒子', async () => {
  const { NanoParticlePool, MAX_DAILY_PARTICLES, PARTICLE_FLAG_ACTIVE } = await loadTs(
    'src/lib/particles/nanoPrimitives.ts'
  )
  const pool = new NanoParticlePool(MAX_DAILY_PARTICLES)
  const initialBytes = pool.byteLength
  assert.ok(initialBytes < 256 * 1024, `SoA 缓冲内存应 < 256KB，实际=${initialBytes}`)

  for (let i = 0; i < 500; i++) {
    const idx = pool.setSlot({
      startX: i,
      startY: 10,
      ctrlX: i + 5,
      ctrlY: 20,
      dstX: i + 10,
      dstY: 30,
      birthT: 0,
      arriveT: 0.3,
      priority: (i % 5) + 1,
    })
    assert.ok(idx >= 0 && idx < MAX_DAILY_PARTICLES)
  }
  assert.equal(pool.byteLength, initialBytes, '超容量写入后类型数组字节长度不得扩容')

  // 验证 evalAll 跨越 arriveT 后不清除 ACTIVE 标志（支持 manualClock 回跳）
  const outXY = new Float32Array(2)
  const aliveLate = pool.evalAll(5.0, outXY)
  const aliveEarly = pool.evalAll(0.1, outXY)
  assert.equal(aliveLate, MAX_DAILY_PARTICLES)
  assert.equal(aliveEarly, MAX_DAILY_PARTICLES)
  assert.ok((pool.flags[0] & PARTICLE_FLAG_ACTIVE) !== 0)
})

// ---------------------------------------------------------------------------
// 2. 真实 shell.morph 双向逆向接管与 split 8px 缝隙校验
// ---------------------------------------------------------------------------

test('shellMorphEffect: 双向逆向接管连续衔接不跳变（0.45->0 与 0.35->1）', async () => {
  const { shellMorphEffect } = await loadTs('src/lib/particles/effects/lifecycle/shellMorph.ts')
  const { NanoScheduler } = await loadTs('src/lib/particles/nanoScheduler.ts')
  const { bakeNanoContour } = await loadTs('src/lib/particles/nanoPrimitives.ts')
  const { ctx } = createMockCanvas()

  const scheduler = new NanoScheduler()
  let activeRunner = null

  const makeEmitCtx = (shape = 'floating') => {
    const contour = { shape, anchor: 'center', expandRatio: 0, rect: { x: 0, y: 0, w: 504, h: 396, cornerRadius: 14 } }
    return {
      width: 504,
      height: 396,
      cornerRadius: 14,
      contour,
      bakedContour: bakeNanoContour(contour),
      theme: 'dark',
      safeRect: { left: 12, top: 0, width: 296, height: 36 },
      getOrbitPhase: () => 0,
      setOrbitPhase: () => {},
      resolveColor: () => '#dfe2e8',
      spawn: () => {},
      runScene: (runner) => {
        activeRunner = runner
        scheduler.submit({
          id: `morph#${Math.random()}`,
          channel: runner.channel,
          getProgress: runner.getProgress,
          onReverseTakeover: runner.onReverseTakeover,
          start: () => {},
          cancel: runner.onCancel ?? (() => {}),
        })
      },
    }
  }

  // 2.1 展开推进至 ~0.45 后立刻触发收起
  shellMorphEffect.emit(makeEmitCtx(), {
    mode: 'expand',
    shape: 'floating',
    startRect: { left: 0, top: 0, width: 320, height: 36 },
    targetRect: { left: 0, top: 0, width: 504, height: 396 },
    cornerRadius: 14,
  })
  activeRunner.render(ctx, 130, 0.016, 130)
  const expandMid = activeRunner.getProgress()
  assert.ok(expandMid > 0.2 && expandMid < 0.8, `展开中段进度应位于 (0.2, 0.8)，实际=${expandMid}`)

  shellMorphEffect.emit(makeEmitCtx(), {
    mode: 'collapse',
    shape: 'floating',
    startRect: { left: 0, top: 0, width: 504, height: 396 },
    targetRect: { left: 0, top: 0, width: 320, height: 36 },
    cornerRadius: 14,
  })
  // 第 0ms 进度必须精确等于上一轮 expandMid（严禁跳变到 1.0）
  activeRunner.render(ctx, 0, 0.016, 146)
  assert.ok(
    Math.abs(activeRunner.getProgress() - expandMid) < 0.01,
    `展开转收起起点应延续 ${expandMid.toFixed(3)}，实际=${activeRunner.getProgress().toFixed(3)}`
  )
  // 推进到底后应平滑降至 0 并标记完成
  activeRunner.render(ctx, activeRunner.durationMs, 0.016, 400)
  assert.equal(activeRunner.getProgress(), 0)
  scheduler.complete(scheduler.getActiveTaskId())

  // 2.2 收起推进至中途后反向触发展开，起点应延续当前进度而非跳回 0
  shellMorphEffect.emit(makeEmitCtx(), {
    mode: 'collapse',
    shape: 'floating',
    startRect: { left: 0, top: 0, width: 504, height: 396 },
    targetRect: { left: 0, top: 0, width: 320, height: 36 },
    cornerRadius: 14,
  })
  activeRunner.render(ctx, 50, 0.016, 50)
  const collapseMid = activeRunner.getProgress()
  assert.ok(collapseMid > 0.1 && collapseMid < 0.9, `收起中段进度应位于 (0.1, 0.9)，实际=${collapseMid}`)

  shellMorphEffect.emit(makeEmitCtx(), {
    mode: 'expand',
    shape: 'floating',
    startRect: { left: 0, top: 0, width: 320, height: 36 },
    targetRect: { left: 0, top: 0, width: 504, height: 396 },
    cornerRadius: 14,
  })
  activeRunner.render(ctx, 0, 0.016, 66)
  assert.ok(
    Math.abs(activeRunner.getProgress() - collapseMid) < 0.01,
    `收起转展开起点应延续 ${collapseMid.toFixed(3)}，实际=${activeRunner.getProgress().toFixed(3)}`
  )
})

// ---------------------------------------------------------------------------
// 3. 真实 nav.tabSweep 对称斜向 polygon clip-path 与连按 10 次清零
// ---------------------------------------------------------------------------

test('navTabSweepEffect: 左右切页对称斜切 polygon 且连按 10 次无残存 clipPath', async () => {
  const { navTabSweepEffect } = await loadTs('src/lib/particles/effects/nav/tabSweep.ts')
  const { NanoScheduler } = await loadTs('src/lib/particles/nanoScheduler.ts')
  const { bakeNanoContour } = await loadTs('src/lib/particles/nanoPrimitives.ts')
  const { ctx } = createMockCanvas()

  const scheduler = new NanoScheduler()
  let activeRunner = null
  const fakePane = { style: { clipPath: '', opacity: '', visibility: '', willChange: '' } }
  const contour = { shape: 'floating', anchor: 'center', expandRatio: 1, rect: { x: 0, y: 0, w: 504, h: 396, cornerRadius: 14 } }
  const emitCtx = {
    width: 504,
    height: 396,
    cornerRadius: 14,
    contour,
    bakedContour: bakeNanoContour(contour),
    theme: 'dark',
    safeRect: { left: 12, top: 0, width: 480, height: 36 },
    getOrbitPhase: () => 0,
    setOrbitPhase: () => {},
    resolveColor: () => '#dfe2e8',
    spawn: () => {},
    runScene: (runner) => {
      activeRunner = runner
      scheduler.submit({
        id: `tab#${Math.random()}`,
        channel: runner.channel,
        start: () => {},
        cancel: runner.onCancel ?? (() => {}),
        restoreDom: runner.restoreDom,
      })
    },
  }

  // 右向切换应产出从 0% 起步的斜向 polygon
  navTabSweepEffect.emit(emitCtx, {
    direction: 1,
    fromTabRect: { left: 16, top: 8, width: 40, height: 24 },
    toTabRect: { left: 80, top: 8, width: 40, height: 24 },
    paneRect: { left: 16, top: 44, width: 472, height: 330 },
    paneEl: fakePane,
    durationMs: 170,
  })
  activeRunner.render(ctx, 70, 0.016, 70)
  assert.ok(fakePane.style.clipPath.startsWith('polygon(0% 0%'), `右切应产出斜切 polygon，实际=${fakePane.style.clipPath}`)

  // 左向切换应产出贴右侧 100% 的对称斜向 polygon
  navTabSweepEffect.emit(emitCtx, {
    direction: -1,
    fromTabRect: { left: 140, top: 8, width: 40, height: 24 },
    toTabRect: { left: 80, top: 8, width: 40, height: 24 },
    paneRect: { left: 16, top: 44, width: 472, height: 330 },
    paneEl: fakePane,
    durationMs: 170,
  })
  activeRunner.render(ctx, 70, 0.016, 70)
  assert.ok(fakePane.style.clipPath.includes('100% 0%, 100% 100%'), `左切应产出对称斜切 polygon，实际=${fakePane.style.clipPath}`)

  // 连续模拟狂按 10 次并执行完最后一次
  for (let i = 0; i < 10; i++) {
    navTabSweepEffect.emit(emitCtx, {
      direction: i % 2 === 0 ? 1 : -1,
      fromTabRect: { left: 16 + i * 20, top: 8, width: 32, height: 24 },
      toTabRect: { left: 48 + i * 20, top: 8, width: 32, height: 24 },
      paneRect: { left: 16, top: 44, width: 472, height: 330 },
      paneEl: fakePane,
      durationMs: 170,
    })
  }
  activeRunner.render(ctx, 180, 0.016, 180)
  assert.equal(fakePane.style.clipPath, '', '切页完成后 clipPath 必须彻底归零')
  assert.equal(fakePane.style.willChange, '', '切页完成后 willChange 必须彻底归零')
})

// ---------------------------------------------------------------------------
// 4. ParticleEngine 真实 P1–P6 调度、相位连续、P2 合并、休眠缩回与 0-rAF
// ---------------------------------------------------------------------------

test('ParticleEngine: P1 相位连续、P5 悬停抢占、P6 外部抢占、P2 平滑合并与休眠缩回 1×1', async () => {
  const { ParticleEngine } = await loadTs('src/lib/particles/engine.ts')
  const { agentOrbitStreamEffect } = await loadTs('src/lib/particles/effects/flow/agentOrbit.ts')
  const { dropGravityEffect } = await loadTs('src/lib/particles/effects/intake/dropGravity.ts')
  const { notifyEdgeLockEffect } = await loadTs('src/lib/particles/effects/notify/notifyRipple.ts')

  await withFakeRafAndDom(async ({ stepRaf, getRafCalls, resetRafCalls, triggerVisibility }) => {
    const { canvas } = createMockCanvas()
    const engine = new ParticleEngine(canvas, 'dark')
    engine.resize(320, 36, 18)

    // 初始休眠：1×1 + display:none 且 0 rAF
    assert.equal(canvas.width, 1)
    assert.equal(canvas.height, 1)
    assert.equal(canvas.style.display, 'none')
    assert.equal(getRafCalls(), 0)

    // 启动 P1 轨道流并推进若干帧
    agentOrbitStreamEffect.emit(engine.getEmitContext(), { phase: 'working' })
    stepRaf(32)
    stepRaf(32)
    const phaseBeforePreempt = engine.getScheduler().getOrbitPhase()
    assert.ok(phaseBeforePreempt > 0, `P1 相位应推进，实际=${phaseBeforePreempt}`)

    // P5 拖放悬停抢占挂起 P1，相位不得归零
    dropGravityEffect.emit(engine.getEmitContext(), {
      mode: 'hover',
      receiving: true,
      bounds: { left: 10, top: 6, width: 280, height: 60 },
    })
    assert.equal(engine.getScheduler().getActiveChannel(), 'intake.dropGravity')
    assert.equal(engine.getScheduler().hasSuspendedOrbit(), true)
    assert.equal(engine.getScheduler().getOrbitPhase(), phaseBeforePreempt)

    // P6 外部独占抢占进一步抢占 P5，释放后 P1 保持原相位恢复
    engine.beginExternalPreempt('lifecycle.startupCoalesce', 'startup-test')
    assert.equal(engine.getScheduler().getActiveChannel(), 'lifecycle.startupCoalesce')
    engine.endExternalPreempt('startup-test')
    assert.equal(engine.getScheduler().getActiveChannel(), 'agent.orbitStream')
    assert.equal(engine.getScheduler().getOrbitPhase(), phaseBeforePreempt)

    // P2 同源合并不得报错且返回 merged
    notifyEdgeLockEffect.emit(engine.getEmitContext(), { source: 'wechat', tone: 'success', mergeKey: 'pulse:wechat' })
    assert.equal(engine.getScheduler().getActiveChannel(), 'notify.edgeLock')
    notifyEdgeLockEffect.emit(engine.getEmitContext(), { source: 'wechat', tone: 'success', mergeKey: 'pulse:wechat' })
    assert.equal(engine.getScheduler().getActiveChannel(), 'notify.edgeLock')

    // document.hidden 立即停止并休眠，重新可见时恢复 P1
    triggerVisibility(true)
    assert.equal(canvas.width, 1)
    assert.equal(canvas.height, 1)
    assert.equal(canvas.style.display, 'none')
    triggerVisibility(false)
    assert.equal(engine.getScheduler().getActiveChannel(), 'agent.orbitStream')

    // 全部停止后彻底休眠且 0 新 rAF
    engine.cancelChannel('agent.orbitStream')
    assert.equal(engine.isRunning(), false)
    assert.equal(canvas.width, 1)
    assert.equal(canvas.height, 1)
    assert.equal(canvas.style.display, 'none')
    resetRafCalls()
    stepRaf(16)
    assert.equal(getRafCalls(), 0)
    engine.destroy()
  })
})

// ---------------------------------------------------------------------------
// 5. startupCoalesce 迁移复用 NanoParticlePool 零回归验证
// ---------------------------------------------------------------------------

test('startupCoalesce: 2.38s 时序零回归、单调生长且 manualClock 支持任意回放', async () => {
  const { runNanoArmorCoalesce } = await loadTs('src/lib/particles/effects/lifecycle/startupCoalesce.ts')
  await withFakeRafAndDom(async ({ getRafCalls }) => {
    const { canvas, ops } = createMockCanvas()
    let lastState = null
    const handle = runNanoArmorCoalesce({
      canvas,
      stageWidth: 480,
      stageHeight: 400,
      targetX: 80,
      targetY: 0,
      targetW: 320,
      targetH: 36,
      cornerRadius: 18,
      manualClock: true,
      onSolidifyFrame: (st) => {
        lastState = { ...st }
      },
    })

    assert.equal(handle.durationSec, 2.38)
    assert.equal(getRafCalls(), 0, 'manualClock 模式不得自行注册 rAF')

    handle.renderAt(0.8)
    assert.equal(lastState.phase, 'ascent')
    assert.equal(lastState.solidHorizontalFrac, 0)

    handle.renderAt(1.5)
    assert.equal(lastState.phase, 'assemble')
    const midH = lastState.solidHorizontalFrac
    assert.ok(midH > 0 && midH < 1)

    handle.renderAt(2.2)
    assert.equal(lastState.phase, 'seal')
    assert.equal(lastState.solidHorizontalFrac, 1)

    // 关键回归点：回跳至 0.8s 粒子仍应正常绘制（evalAll 未清零 ACTIVE）
    ops.length = 0
    handle.renderAt(0.8)
    assert.equal(lastState.phase, 'ascent')
    assert.ok(ops.some((o) => o[0] === 'stroke'), '回跳时间点后仍应正常渲染粒子尾迹')

    handle.cancel()
  })
})

// ---------------------------------------------------------------------------
// 6. 零科技蓝调色契约与增强静态规范扫描
// ---------------------------------------------------------------------------

test('colors: 钛银调色盘非蓝约束与 colorWithAlpha 中性兜底', async () => {
  const { readNanoCoalescePalette, colorWithAlpha, hexToRgbTuple } = await loadTs(
    'src/lib/particles/colors.ts'
  )

  const checkPaletteNotBlue = (label, palette) => {
    for (const [k, v] of Object.entries(palette)) {
      const [r, g, b] = hexToRgbTuple(v)
      assert.ok(
        b - Math.max(r, g) <= 28,
        `${label}.${k}=${v} (${r},${g},${b}) 不得偏科技蓝（b - max(r,g) <= 28）`
      )
    }
  }

  checkPaletteNotBlue('dark', readNanoCoalescePalette('dark'))
  checkPaletteNotBlue('acrylic', readNanoCoalescePalette('acrylic'))

  const prevStorage = globalThis.localStorage
  globalThis.localStorage = {
    getItem: () => JSON.stringify({ enabled: true, bgColor: '#1b1c20', accentColor: '#38bdf8' }),
  }
  try {
    checkPaletteNotBlue('custom-with-blue-accent', readNanoCoalescePalette('dark'))
  } finally {
    globalThis.localStorage = prevStorage
  }

  const fallbackRgba = colorWithAlpha('invalid-color', 0.5)
  assert.equal(fallbackRgba, 'rgba(223, 226, 232, 0.500)', '非法颜色兜底必须为中性钛银')
})

test('static-scan: 零科技蓝、零禁用渲染 API、零硬圆点 ctx.arc、顶栏携带 data-page 且原语集中复用', () => {
  const files = [
    ...collectFiles(path.join(root, 'src', 'lib', 'particles'), ['.ts', '.tsx']),
    path.join(root, 'src', 'features', 'island', 'components', 'IslandParticleLayer.tsx'),
    path.join(root, 'src', 'features', 'island', 'motion', 'motion.css'),
  ]

  const forbiddenRe = /shadowBlur|ctx\.filter|#38bdf8|#2563eb|#60a5fa|96,\s*165,\s*250|148,\s*197,\s*255|TODO|FIXME/i
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8')
    const rel = path.relative(root, file)
    assert.ok(!forbiddenRe.test(content), `${rel} 存在禁用 API、蓝色硬编码或 TODO/FIXME`)
    assert.ok(!/\.shift\(/.test(content), `${rel} 不得使用 O(n) 的 .shift()`)
    assert.ok(!/ctx\.arc\(/.test(content), `${rel} 不得使用 ctx.arc 硬圆点光晕`)

    if (content.includes('createLinearGradient')) {
      assert.ok(
        rel.endsWith(path.join('src', 'lib', 'particles', 'nanoPrimitives.ts')),
        `createLinearGradient 仅允许出现在 nanoPrimitives.ts 的离屏精灵初始化函数中，发现于 ${rel}`
      )
    }
    if (/function\s+(fillBeveledPlate|strokeLeadingBevelEdge)\b/.test(content)) {
      assert.ok(
        rel.endsWith(path.join('src', 'lib', 'particles', 'nanoPrimitives.ts')),
        `甲片原语定义只能集中于 nanoPrimitives.ts，发现重复定义于 ${rel}`
      )
    }
  }

  const toolbar = fs.readFileSync(
    path.join(root, 'src', 'features', 'island', 'components', 'IslandToolbar.tsx'),
    'utf8'
  )
  assert.ok(
    toolbar.includes('data-page={section.value}'),
    'IslandToolbar.tsx 9 分类按钮必须携带 data-page={section.value} 以确保切页尾迹与锁框精确对齐'
  )
})
