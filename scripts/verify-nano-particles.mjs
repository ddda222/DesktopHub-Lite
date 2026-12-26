#!/usr/bin/env node
/**
 * 开机纳米汇聚动画（startupCoalesce）与纳米原语纯逻辑回归测试：
 * - 日常微粒特效层（IslandParticleLayer 及 6 大日常特效）已彻底下线；
 * - 完整守护开机纳米战甲汇聚动画所需的原语、2.38s 三段时序、终态零残球、零科技蓝与前后端配置解耦。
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
  return import(buildDataUrl(path.join(root, relPath)))
}

function collectFiles(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) collectFiles(full, exts, out)
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full)
  }
  return out
}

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
    stroke: () => ops.push(['stroke', ctx.strokeStyle, ctx.globalAlpha, ctx.lineWidth]),
    fillRect: (...args) => ops.push(['fillRect', ...args]),
    drawImage: (_img, x = 0, y = 0, w = 0, h = 0) => ops.push(['drawImage', ctx.globalAlpha, x, y, w, h]),
  }
  const canvas = {
    width: 1,
    height: 1,
    style: { display: '', width: '', height: '' },
    getContext: () => ctx,
  }
  return { canvas, ctx, ops }
}

function withFakeRafAndDom(fn) {
  const prevRaf = globalThis.requestAnimationFrame
  const prevCancel = globalThis.cancelAnimationFrame
  const prevDoc = globalThis.document
  let nextId = 1
  const queue = new Map()
  let rafCalls = 0
  let nowMs = performance.now()

  globalThis.requestAnimationFrame = (cb) => {
    rafCalls++
    const id = nextId++
    queue.set(id, cb)
    return id
  }
  globalThis.cancelAnimationFrame = (id) => queue.delete(id)
  globalThis.document = {
    hidden: false,
    addEventListener: () => {},
    removeEventListener: () => {},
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

  return Promise.resolve()
    .then(() =>
      fn({
        getRafCalls: () => rafCalls,
      })
    )
    .finally(() => {
      globalThis.requestAnimationFrame = prevRaf
      globalThis.cancelAnimationFrame = prevCancel
      globalThis.document = prevDoc
    })
}

test('日常微粒层及冗余特效文件已彻底移除，仅保留开机汇聚核心模块', () => {
  const removed = [
    'src/features/island/components/IslandParticleLayer.tsx',
    'src/lib/particles/engine.ts',
    'src/lib/particles/nanoScheduler.ts',
    'src/lib/particles/registry.ts',
    'src/lib/particles/effects/lifecycle/shellMorph.ts',
    'src/lib/particles/effects/nav/tabSweep.ts',
    'src/lib/particles/effects/flow/inPlaceWipe.ts',
    'src/lib/particles/effects/flow/agentOrbit.ts',
    'src/lib/particles/effects/intake/dropGravity.ts',
    'src/lib/particles/effects/notify/notifyRipple.ts',
  ]
  const leftovers = removed.filter((rel) => fs.existsSync(path.join(root, rel)))
  assert.deepEqual(leftovers, [], `以下已下线日常微粒文件仍存在: ${leftovers.join(', ')}`)
  assert.ok(fs.existsSync(path.join(root, 'src/lib/particles/effects/lifecycle/startupCoalesce.ts')))
})

test('nanoPrimitives: buildPlateGrid 与 LUT 采样在全形态全高度下合法', async () => {
  const {
    bakeNanoContour,
    buildPlateGrid,
    createPlateGridBuffers,
    MAX_DEFAULT_PLATES,
    NanoParticlePool,
    MAX_DAILY_PARTICLES,
    PARTICLE_FLAG_ACTIVE,
    sampleBakedContour,
    sampleContourPoint,
  } = await loadTs('src/lib/particles/nanoPrimitives.ts')

  const buf = createPlateGridBuffers(160)
  for (const h of [27, 36, 456]) {
    const count = buildPlateGrid({ x: 0, y: 0, w: 310, h }, { maxPlates: 160, direction: 'center-out' }, buf)
    assert.ok(count > 0 && count <= MAX_DEFAULT_PLATES)
  }

  const outLut = new Float32Array(2)
  const outRaw = new Float32Array(2)
  for (const shape of ['floating', 'notch']) {
    const spec = { shape, anchor: 'center', rect: { x: 0, y: 0, w: 280, h: 36, cornerRadius: 16 } }
    const baked = bakeNanoContour(spec, 128)
    for (let s = 0; s <= 20; s++) {
      sampleBakedContour(baked, s / 20, outLut)
      sampleContourPoint(spec, s / 20, outRaw)
      assert.ok(Math.hypot(outLut[0] - outRaw[0], outLut[1] - outRaw[1]) < 1.0)
      if (shape === 'notch') assert.ok(outLut[1] >= 2)
    }
  }

  const pool = new NanoParticlePool(MAX_DAILY_PARTICLES)
  const initialBytes = pool.byteLength
  for (let i = 0; i < 400; i++) {
    pool.setSlot({ startX: i, startY: 10, ctrlX: i + 5, ctrlY: 20, dstX: i + 10, dstY: 30, birthT: 0, arriveT: 0.3, priority: 1 })
  }
  assert.equal(pool.byteLength, initialBytes)
  const xy = new Float32Array(2)
  pool.evalAll(5.0, xy)
  assert.ok((pool.flags[0] & PARTICLE_FLAG_ACTIVE) !== 0)
})

test('startupCoalesce: 2.38s 时序零回归、终态最后 60ms 无残球且 manualClock 支持任意回放', async () => {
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
      isDockedTop: true,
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
    assert.ok(lastState.solidHorizontalFrac > 0 && lastState.solidHorizontalFrac < 1)

    handle.renderAt(2.2)
    assert.equal(lastState.phase, 'seal')
    assert.equal(lastState.solidHorizontalFrac, 1)

    for (const sec of [2.32, 2.35, 2.37]) {
      ops.length = 0
      handle.renderAt(sec)
      const maxAlpha = ops
        .filter((o) => o[0] === 'drawImage')
        .reduce((mx, o) => Math.max(mx, Number(o[1]) || 0), 0)
      assert.ok(maxAlpha <= 0.02, `notch 终态 t=${sec}s 不得残留光球，最大 alpha=${maxAlpha}`)
    }

    ops.length = 0
    handle.renderAt(0.8)
    assert.equal(lastState.phase, 'ascent')
    assert.ok(ops.some((o) => o[0] === 'stroke'), '回跳时间点后仍应正常渲染粒子尾迹')

    handle.cancel()
  })
})

test('colors & static-scan: 钛银调色盘非蓝约束、零禁用渲染 API 且开机动画完全解耦', async () => {
  const { readNanoCoalescePalette, colorWithAlpha, hexToRgbTuple } = await loadTs('src/lib/particles/colors.ts')
  for (const theme of ['dark', 'acrylic']) {
    const palette = readNanoCoalescePalette(theme)
    for (const [k, v] of Object.entries(palette)) {
      const [r, g, b] = hexToRgbTuple(v)
      assert.ok(b - Math.max(r, g) <= 28, `${theme}.${k}=${v} 不得偏科技蓝`)
    }
  }
  assert.equal(colorWithAlpha('invalid-color', 0.5), 'rgba(223, 226, 232, 0.500)')

  const files = collectFiles(path.join(root, 'src', 'lib', 'particles'), ['.ts', '.tsx'])
  const forbiddenRe = /shadowBlur|ctx\.filter|#38bdf8|#2563eb|#60a5fa|TODO|FIXME/i
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8')
    assert.ok(!forbiddenRe.test(content), `${path.relative(root, file)} 存在禁用 API、蓝调硬编码或 TODO/FIXME`)
    assert.ok(!/ctx\.arc\(/.test(content), `${path.relative(root, file)} 不得使用 ctx.arc`)
  }

  const { defaultIslandAppearance } = await loadTs('src/lib/desktop/desktop.ts')
  assert.equal(defaultIslandAppearance().particleEffects, false)
  assert.equal(defaultIslandAppearance().startupSplash, true)

  const rustFeatures = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'desktop_features.rs'), 'utf8')
  assert.ok(/particle_effects:\s*false/.test(rustFeatures))
  assert.ok(/startup_splash:\s*true/.test(rustFeatures))
  const rustLib = fs.readFileSync(path.join(root, 'src-tauri', 'src', 'lib.rs'), 'utf8')
  const splashMatch = rustLib.match(/let should_splash = [\s\S]*?;/)
  assert.ok(splashMatch && !splashMatch[0].includes('particle_effects') && splashMatch[0].includes('should_play_startup_splash'))
})
