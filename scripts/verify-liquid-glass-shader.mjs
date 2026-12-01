import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ts = require('typescript')

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const ROOT_DIR = path.resolve(__dirname, '..')

const moduleCache = new Map()

/**
 * 离线转译并加载仓库内指定 TypeScript 模块（支持相对导入本地 TS 依赖），
 * 避免依赖构建产物或浏览器 DOM/WebGL 运行环境。
 */
function loadTsModule(absPath) {
  const normalizedPath = path.resolve(absPath)
  if (moduleCache.has(normalizedPath)) {
    return moduleCache.get(normalizedPath)
  }

  const source = fs.readFileSync(normalizedPath, 'utf8')
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true
    }
  }).outputText

  const moduleObj = { exports: {} }
  moduleCache.set(normalizedPath, moduleObj.exports)

  const localRequire = (specifier) => {
    if (specifier.startsWith('.')) {
      const baseDir = path.dirname(normalizedPath)
      const candidates = [
        path.resolve(baseDir, specifier),
        path.resolve(baseDir, `${specifier}.ts`),
        path.resolve(baseDir, specifier, 'index.ts')
      ]
      for (const candidate of candidates) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return loadTsModule(candidate)
        }
      }
    }
    return require(specifier)
  }

  const context = {
    exports: moduleObj.exports,
    module: moduleObj,
    require: localRequire,
    console,
    Math,
    Number,
    Uint8ClampedArray,
    Uint8Array,
    Float32Array,
    Int16Array
  }
  vm.runInNewContext(output, context, { filename: normalizedPath })
  moduleCache.set(normalizedPath, moduleObj.exports)
  return moduleObj.exports
}

const shaderMod = loadTsModule(path.join(ROOT_DIR, 'src/features/island/liquidGlassShader.ts'))
let failed = 0

function test(name, run) {
  try {
    run()
    console.log('通过：' + name)
  } catch (error) {
    failed++
    console.error('失败：' + name + ' — ' + error.message)
  }
}

test('核心常量契约：MAX_RIPPLES=4、EPSILON=0.002、DURATION 在 450~650ms 区间', () => {
  assert.equal(shaderMod.MAX_RIPPLES, 4)
  assert.equal(shaderMod.RIPPLE_AMPLITUDE_EPSILON, 0.002)
  assert.equal(shaderMod.RIPPLE_DURATION_MS >= 450 && shaderMod.RIPPLE_DURATION_MS <= 650, true)
})

test('涟漪最多维护 4 个波源槽位，超限时覆盖最老或振幅最小槽位', () => {
  const state = shaderMod.createRippleState()
  assert.equal(shaderMod.pushRipple(state, 0.1, 0.2, 1000, 1.0), true)
  assert.equal(shaderMod.pushRipple(state, 0.3, 0.4, 1020, 0.4), true) // 振幅最小槽位
  assert.equal(shaderMod.pushRipple(state, 0.5, 0.5, 1040, 0.9), true)
  assert.equal(shaderMod.pushRipple(state, 0.7, 0.6, 1060, 0.8), true)
  assert.equal(state.sources.length, 4)

  // 推入第 5 个波源时容量保持 4，且替换掉振幅最小的 (0.3, 0.4)
  assert.equal(shaderMod.pushRipple(state, 0.9, 0.8, 1080, 1.0), true)
  assert.equal(state.sources.length, 4)
  assert.equal(state.sources.some((s) => Math.abs(s.x - 0.3) < 1e-6 && Math.abs(s.y - 0.4) < 1e-6), false)
  assert.equal(state.sources.some((s) => Math.abs(s.x - 0.9) < 1e-6 && Math.abs(s.y - 0.8) < 1e-6), true)

  // 同强度连续推入时，最老波源因随时间阻尼衰减振幅最小而被替换
  const fifoState = shaderMod.createRippleState()
  shaderMod.pushRipple(fifoState, 0.1, 0.1, 1000, 1.0)
  shaderMod.pushRipple(fifoState, 0.2, 0.2, 1050, 1.0)
  shaderMod.pushRipple(fifoState, 0.3, 0.3, 1100, 1.0)
  shaderMod.pushRipple(fifoState, 0.4, 0.4, 1150, 1.0)
  shaderMod.pushRipple(fifoState, 0.5, 0.5, 1200, 1.0)
  assert.equal(fifoState.sources.length, 4)
  assert.equal(fifoState.sources.some((s) => Math.abs(s.x - 0.1) < 1e-6), false)
  assert.equal(fifoState.sources.some((s) => Math.abs(s.x - 0.5) < 1e-6), true)
})

test('涟漪随时间阻尼单调衰减并在 <= 650ms 内自动归零移除', () => {
  const state = shaderMod.createRippleState()
  const t0 = 2000
  shaderMod.pushRipple(state, 0.5, 0.5, t0, 1.0)
  assert.equal(shaderMod.hasActiveRipples(state), true)

  const sampleOffsets = [0, 40, 100, 180, 280, 380, 460, 520]
  let prevAmplitude = Number.POSITIVE_INFINITY
  for (const dt of sampleOffsets) {
    const active = shaderMod.stepRipples(state, t0 + dt, false)
    if (active) {
      const amp = state.sources[0].amplitude
      assert.equal(amp <= prevAmplitude, true, `在 dt=${dt}ms 时振幅未单调衰减：${amp} > ${prevAmplitude}`)
      assert.equal(amp > shaderMod.RIPPLE_AMPLITUDE_EPSILON, true)
      prevAmplitude = amp
    }
  }

  // 在 <= 650ms 边界内必须完全衰减并清空波源
  const activeAtEnd = shaderMod.stepRipples(state, t0 + 650, false)
  assert.equal(activeAtEnd, false)
  assert.equal(state.sources.length, 0)
  assert.equal(shaderMod.hasActiveRipples(state), false)
})

test('停帧逻辑 shouldRunRenderLoop：有需求返回 true，静默态严格返回 false（0% GPU 空转）', () => {
  assert.equal(
    shaderMod.shouldRunRenderLoop({ hasRipples: true, dirtyFrame: false, activeTransition: false, reduced: false }),
    true
  )
  assert.equal(
    shaderMod.shouldRunRenderLoop({ hasRipples: false, dirtyFrame: true, activeTransition: false, reduced: false }),
    true
  )
  assert.equal(
    shaderMod.shouldRunRenderLoop({ hasRipples: false, dirtyFrame: false, activeTransition: true, reduced: false }),
    true
  )
  assert.equal(
    shaderMod.shouldRunRenderLoop({ hasRipples: false, dirtyFrame: false, activeTransition: false, reduced: false }),
    false
  )
})

test('reduced-motion 降级：拒绝新波源、立刻清空活跃波源、静止态停帧', () => {
  const state = shaderMod.createRippleState()
  assert.equal(shaderMod.pushRipple(state, 0.5, 0.5, 1000, 1.0, true), false)
  assert.equal(state.sources.length, 0)

  // 先在正常模式推入波源，再切换 reduced=true
  assert.equal(shaderMod.pushRipple(state, 0.4, 0.5, 1000, 1.0, false), true)
  assert.equal(shaderMod.pushRipple(state, 0.6, 0.5, 1010, 1.0, false), true)
  assert.equal(state.sources.length, 2)

  assert.equal(shaderMod.stepRipples(state, 1020, true), false)
  assert.equal(state.sources.length, 0)
  assert.equal(shaderMod.hasActiveRipples(state), false)

  assert.equal(
    shaderMod.shouldRunRenderLoop({ hasRipples: true, dirtyFrame: false, activeTransition: false, reduced: true }),
    false
  )
  assert.equal(
    shaderMod.shouldRunRenderLoop({ hasRipples: false, dirtyFrame: true, activeTransition: false, reduced: true }),
    true
  )
})

test('WebGL 不可用或编译失败时 createLiquidGlassShaderEngine 安全返回 null，不抛异常', () => {
  assert.equal(shaderMod.createLiquidGlassShaderEngine(null), null)

  const noContextCanvas = {
    getContext: () => null
  }
  assert.equal(shaderMod.createLiquidGlassShaderEngine(noContextCanvas), null)

  const throwingCanvas = {
    getContext: () => {
      throw new Error('WebGL disabled by policy')
    }
  }
  assert.equal(shaderMod.createLiquidGlassShaderEngine(throwingCanvas), null)

  const deletedShaders = []
  const brokenCompileCanvas = {
    getContext: (kind) => {
      if (kind !== 'webgl2') return null
      return {
        VERTEX_SHADER: 1,
        FRAGMENT_SHADER: 2,
        COMPILE_STATUS: 3,
        createShader: (type) => ({ type }),
        shaderSource: () => {},
        compileShader: () => {},
        getShaderParameter: () => false,
        deleteShader: (sh) => deletedShaders.push(sh),
        isContextLost: () => false
      }
    }
  }
  assert.equal(shaderMod.createLiquidGlassShaderEngine(brokenCompileCanvas), null)
  assert.equal(deletedShaders.length >= 1, true)
})

test('SDF 边缘透镜折射参数：边缘带钳位 10~16px，中心文字阅读区严格 0 折射', () => {
  const compact = shaderMod.resolveEdgeRefractionMetrics(240, 38, 19)
  assert.equal(compact.edgeBandPx >= 10 && compact.edgeBandPx <= 16, true)
  assert.equal(compact.fresnelRimPx >= 1.5 && compact.fresnelRimPx <= 3, true)
  assert.equal(compact.maxRefractionPx > 0, true)
  assert.equal(compact.sampleEdgeWeight(120, 19), 0, '胶囊正中心必须 0 扭曲')
  assert.equal(compact.sampleEdgeWeight(compact.edgeBandPx + 1, 19), 0, '中心阅读区横向安全带必须 0 扭曲')
  assert.equal(compact.sampleEdgeWeight(120, 2) > 0, true, '外沿 2px 应存在柔和边缘透镜折射')
  assert.equal(compact.sampleEdgeWeight(-4, 19), 0, '轮廓外部不得产生折射')

  const expanded = shaderMod.resolveEdgeRefractionMetrics(420, 140, 18)
  assert.equal(expanded.edgeBandPx >= 10 && expanded.edgeBandPx <= 16, true)
  assert.equal(expanded.safeCenterWidth > 380, true)
  assert.equal(expanded.safeCenterHeight > 100, true)
  assert.equal(expanded.sampleEdgeWeight(210, 70), 0, '展开态中心区域必须严格 0 扭曲')
  assert.equal(expanded.sampleEdgeWeight(expanded.edgeBandPx + 2, expanded.edgeBandPx + 2), 0)
  assert.equal(expanded.sampleEdgeWeight(210, 3) > 0, true)
})

test('LiquidGlassBackdrop.vue 源码回归：接口兼容、按需停帧、2D 回退与无禁区样式', () => {
  const backdropSource = fs.readFileSync(
    path.join(ROOT_DIR, 'src/features/island/motion/LiquidGlassBackdrop.vue'),
    'utf8'
  )

  for (const requiredToken of [
    'createLiquidGlassShaderEngine',
    'shouldRunRenderLoop',
    'defineExpose',
    'triggerRipple',
    'activeTransition',
    'rippleSignal',
    'prefers-reduced-motion',
    'data-reduced-motion',
    'paint2DFallback',
    'cancelAnimationFrame',
    'shaderEngine?.dispose()'
  ]) {
    assert.equal(backdropSource.includes(requiredToken), true, `LiquidGlassBackdrop.vue 缺少 ${requiredToken}`)
  }

  // 去除注释后检查，严禁在脚本/样式/模板中使用会糊掉亚像素文字的 filter: blur() 或常驻 will-change
  const codeWithoutComments = backdropSource
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  assert.equal(/filter\s*:\s*blur\(/i.test(codeWithoutComments), false, '不得在代码或样式中使用 filter: blur()')
  assert.equal(/will-change\s*:/i.test(codeWithoutComments), false, '不得在代码或样式中常驻 will-change')
})

test('P0-1 回归：方案 A 滑开停驻稳态立即停帧归零，仅滑出/回弹过渡期活跃', () => {
  // 滑出过渡中：需要逐帧渲染
  assert.equal(
    shaderMod.isLiquidGlassTransitioning({
      geometryMoving: false,
      pageSwitching: false,
      dodgeSlidingOut: true,
      dodgeVisualActive: true,
      effectiveDodgeOffsetPx: 140
    }),
    true
  )
  // 滑开完成并停驻在侧边稳态：必须立刻停帧，杜绝 60fps rAF 空转
  assert.equal(
    shaderMod.isLiquidGlassTransitioning({
      geometryMoving: false,
      pageSwitching: false,
      dodgeSlidingOut: false,
      dodgeVisualActive: true,
      effectiveDodgeOffsetPx: 140
    }),
    false
  )
  // 鼠标离开开始回弹归位（offsetPx=0 且 visual 仍活跃）：需要逐帧渲染
  assert.equal(
    shaderMod.isLiquidGlassTransitioning({
      geometryMoving: false,
      pageSwitching: false,
      dodgeSlidingOut: false,
      dodgeVisualActive: true,
      effectiveDodgeOffsetPx: 0
    }),
    true
  )
  // 回弹结算完毕：归零停帧
  assert.equal(
    shaderMod.isLiquidGlassTransitioning({
      geometryMoving: false,
      pageSwitching: false,
      dodgeSlidingOut: false,
      dodgeVisualActive: false,
      effectiveDodgeOffsetPx: 0
    }),
    false
  )
  // 常规几何动画或切页仍维持活跃
  assert.equal(
    shaderMod.isLiquidGlassTransitioning({
      geometryMoving: true,
      pageSwitching: false,
      dodgeSlidingOut: false,
      dodgeVisualActive: false,
      effectiveDodgeOffsetPx: 0
    }),
    true
  )
})

test('P1-1 / P1-2 / P2-2 / P2-4 回归：disposed 守卫、isContextLost 切 2D、过渡切片匹配与 WebGL 主动释放', () => {
  // 过渡切片动态比例匹配：稳态完全一致，展开中途按实际尺寸居中/靠边缩放
  const steady = shaderMod.resolveEffectiveGlassSlice({
    sliceX: 0.2,
    sliceY: 0.05,
    sliceW: 0.6,
    sliceH: 0.4,
    drawnWidth: 300,
    drawnHeight: 120,
    targetWidth: 300,
    targetHeight: 120,
    anchor: 'center'
  })
  assert.equal(Math.abs(steady.x - 0.2) < 1e-6, true)
  assert.equal(Math.abs(steady.w - 0.6) < 1e-6, true)
  assert.equal(Math.abs(steady.h - 0.4) < 1e-6, true)

  const midCenter = shaderMod.resolveEffectiveGlassSlice({
    sliceX: 0.2,
    sliceY: 0,
    sliceW: 0.6,
    sliceH: 0.4,
    drawnWidth: 150,
    drawnHeight: 60,
    targetWidth: 300,
    targetHeight: 120,
    anchor: 'center'
  })
  assert.equal(Math.abs(midCenter.w - 0.3) < 1e-6, true)
  assert.equal(Math.abs(midCenter.h - 0.2) < 1e-6, true)
  assert.equal(Math.abs(midCenter.x - 0.35) < 1e-6, true)

  const backdropSource = fs.readFileSync(
    path.join(ROOT_DIR, 'src/features/island/motion/LiquidGlassBackdrop.vue'),
    'utf8'
  )
  assert.equal(backdropSource.includes('let disposed = false'), true)
  assert.equal(backdropSource.includes('disposed = true'), true)
  assert.equal(backdropSource.includes('if (disposed) return'), true)
  assert.equal(backdropSource.includes('!shaderEngine || shaderEngine.isContextLost()'), true)
  assert.equal(backdropSource.includes('resolveAutoEarTension'), true)
  assert.equal(backdropSource.includes('resolveEffectiveGlassSlice'), true)

  const shaderSource = fs.readFileSync(
    path.join(ROOT_DIR, 'src/features/island/liquidGlassShader.ts'),
    'utf8'
  )
  assert.equal(shaderSource.includes("getExtension('WEBGL_lose_context')"), true)

  const islandSource = fs.readFileSync(
    path.join(ROOT_DIR, 'src/features/island/IslandEntry.vue'),
    'utf8'
  )
  assert.equal(islandSource.includes('isLiquidGlassTransitioning('), true)
  assert.equal(islandSource.includes('!isSplit && !isLiquidGlass && materialReady && glassAvailable'), true)
  assert.equal(islandSource.includes('isSplit && !isLiquidGlass && expanded && materialReady && glassAvailable'), true)
})

if (failed > 0) {
  process.exitCode = 1
}
