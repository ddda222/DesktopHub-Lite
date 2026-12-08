import fs from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')

// 离线转译并验证 src/lib/liquidGlass/desktopBackdrop.ts 的亮度网格采样与滞回明暗极性判定
const source = fs.readFileSync(new URL('../src/lib/liquidGlass/desktopBackdrop.ts', import.meta.url), 'utf8')
const transpiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

const mockRequire = (id) => {
  if (id === 'vue') return { ref: (v) => ({ value: v }) }
  if (id === '@/lib/desktop/desktop') return { invokeHost: async () => null, isDesktop: false }
  return require(id)
}

const ctx = { exports: {}, require: mockRequire }
vm.runInNewContext(transpiled, ctx)
const {
  computeRegionLumaFromRgba,
  resolveBackdropToneWithHysteresis,
  BACKDROP_TONE_DARK_THRESHOLD,
  BACKDROP_TONE_LIGHT_THRESHOLD
} = ctx.exports

let failed = 0
function test(name, run) {
  try { run(); console.log('通过：' + name) } catch (e) { failed++; console.error('失败：' + name + ' — ' + e.message) }
}

/** 构造上半亮白、下半深炭的 RGBA 测试帧（模拟 split 跨亮暗壁纸/IDE 交界）。 */
function makeSplitFrame(width, height, topRgb, bottomRgb) {
  const buf = new Uint8Array(width * height * 4)
  const splitY = Math.floor(height / 2)
  for (let y = 0; y < height; y++) {
    const [r, g, b] = y < splitY ? topRgb : bottomRgb
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4
      buf[idx] = r
      buf[idx + 1] = g
      buf[idx + 2] = b
      buf[idx + 3] = 255
    }
  }
  return buf
}

test('深色 IDE 背景帧采样低亮度并切入 dark 极性', () => {
  const rgba = makeSplitFrame(100, 80, [30, 34, 42], [30, 34, 42])
  const luma = computeRegionLumaFromRgba(rgba, 100, 80, 0, 0, 500, 400, { left: 20, top: 20, width: 460, height: 360 })
  assert.ok(luma !== null && luma < 0.2, `深色帧亮度异常：${luma}`)
  assert.equal(resolveBackdropToneWithHysteresis(luma, 'light', true), 'dark')
})

test('亮色壁纸背景帧采样高亮度并切回 light 极性', () => {
  const rgba = makeSplitFrame(100, 80, [242, 246, 252], [242, 246, 252])
  const luma = computeRegionLumaFromRgba(rgba, 100, 80, 0, 0, 500, 400, { left: 20, top: 20, width: 460, height: 360 })
  assert.ok(luma !== null && luma > 0.9, `亮色帧亮度异常：${luma}`)
  assert.equal(resolveBackdropToneWithHysteresis(luma, 'dark', true), 'light')
})

test('中灰滞回区间（0.48~0.56）保持当前极性防高频闪烁', () => {
  const mid = (BACKDROP_TONE_DARK_THRESHOLD + BACKDROP_TONE_LIGHT_THRESHOLD) / 2
  assert.equal(resolveBackdropToneWithHysteresis(mid, 'light', true), 'light')
  assert.equal(resolveBackdropToneWithHysteresis(mid, 'dark', true), 'dark')
  assert.equal(resolveBackdropToneWithHysteresis(BACKDROP_TONE_DARK_THRESHOLD - 0.01, 'light', true), 'dark')
  assert.equal(resolveBackdropToneWithHysteresis(BACKDROP_TONE_LIGHT_THRESHOLD + 0.01, 'dark', true), 'light')
})

test('非桌面折射模式（caustic / aurora）强制恒定返回 light', () => {
  assert.equal(resolveBackdropToneWithHysteresis(0.05, 'dark', false), 'light')
  assert.equal(resolveBackdropToneWithHysteresis(0.05, 'light', false), 'light')
})

test('split 跨亮暗交界：顶栏亮壁纸 + 下卡深色 IDE 独立采样分别判定 light 与 dark', () => {
  const rgba = makeSplitFrame(100, 100, [244, 248, 255], [26, 30, 38])
  const topLuma = computeRegionLumaFromRgba(rgba, 100, 100, 0, 0, 500, 500, { left: 10, top: 0, width: 480, height: 48 })
  const cardLuma = computeRegionLumaFromRgba(rgba, 100, 100, 0, 0, 500, 500, { left: 10, top: 260, width: 480, height: 220 })
  assert.equal(resolveBackdropToneWithHysteresis(topLuma, 'light', true), 'light')
  assert.equal(resolveBackdropToneWithHysteresis(cardLuma, 'light', true), 'dark')
})

if (failed > 0) {
  process.exit(1)
}
