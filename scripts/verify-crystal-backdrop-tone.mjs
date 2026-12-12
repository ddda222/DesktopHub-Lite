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
  clampBackdropToneSampleRect,
  clampBackdropToneContentRect,
  computeTopBandLumaFromRgba,
  shouldDropBackdropFrame,
  stabilizeBackdropCaptureRect,
  computeBackdropEdgeFills,
  CRYSTAL_CAPTURE_MIN_HEIGHT_CSS,
  BACKDROP_TONE_DARK_THRESHOLD,
  BACKDROP_TONE_LIGHT_THRESHOLD,
  BACKDROP_TONE_SAMPLE_BAND_CSS,
  BACKDROP_TONE_CONTENT_BAND_TOP_CSS,
  BACKDROP_TONE_CONTENT_BAND_HEIGHT_CSS,
  BACKDROP_TOP_BAND_MAX_DROPS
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

test('极性采样带裁剪：矮宿主原样返回，高宿主锚定顶部截到固定高度', () => {
  const short = { left: 20, top: 40, width: 460, height: 64 }
  assert.equal(clampBackdropToneSampleRect(short), short)

  const tall = { left: 20, top: 40, width: 460, height: 520 }
  const clamped = clampBackdropToneSampleRect(tall)
  assert.equal(clamped.left, 20)
  assert.equal(clamped.top, 40)
  assert.equal(clamped.width, 460)
  assert.equal(clamped.height, BACKDROP_TONE_SAMPLE_BAND_CSS)

  const invalid = { left: 20, top: 40, width: 460, height: 0 }
  assert.equal(clampBackdropToneSampleRect(invalid), invalid)
})

test('正文带裁剪：高宿主取 96~336 固定区间，矮宿主退回顶部采样带', () => {
  const tall = { left: 20, top: 40, width: 460, height: 520 }
  const content = clampBackdropToneContentRect(tall)
  assert.equal(content.left, 20)
  assert.equal(content.top, 40 + BACKDROP_TONE_CONTENT_BAND_TOP_CSS)
  assert.equal(content.width, 460)
  assert.equal(content.height, BACKDROP_TONE_CONTENT_BAND_HEIGHT_CSS)

  // 宿主不够高（正文带不足 48px）时退回顶部采样带，避免采到宿主以外的区域
  const short = { left: 20, top: 40, width: 460, height: 120 }
  assert.deepEqual(clampBackdropToneContentRect(short), clampBackdropToneSampleRect(short))

  // 正文带被宿主底边截断时不越界
  const medium = { left: 0, top: 0, width: 400, height: 200 }
  const clipped = clampBackdropToneContentRect(medium)
  assert.equal(clipped.height, 200 - BACKDROP_TONE_CONTENT_BAND_TOP_CSS)
})

test('正文带修正：顶带压亮壁纸、正文区压深色终端时极性判为 dark（旧顶带采样会误判 light）', () => {
  // 100x100 帧映射到 480x520 宿主：上方 20% 亮壁纸、下方深色窗口
  const rgba = new Uint8Array(100 * 100 * 4)
  for (let y = 0; y < 100; y++) {
    const v = y < 20 ? 235 : 24
    for (let x = 0; x < 100; x++) {
      const idx = (y * 100 + x) * 4
      rgba[idx] = v; rgba[idx + 1] = v; rgba[idx + 2] = v; rgba[idx + 3] = 255
    }
  }
  const origin = [0, 0, 480, 520]
  const host = { left: 0, top: 0, width: 480, height: 520 }
  const topLuma = computeRegionLumaFromRgba(rgba, 100, 100, ...origin, clampBackdropToneSampleRect(host))
  const contentLuma = computeRegionLumaFromRgba(rgba, 100, 100, ...origin, clampBackdropToneContentRect(host))
  assert.equal(resolveBackdropToneWithHysteresis(topLuma, 'light', true), 'light', `顶带应判 light：${topLuma}`)
  assert.equal(resolveBackdropToneWithHysteresis(contentLuma, 'light', true), 'dark', `正文带应判 dark：${contentLuma}`)
})

test('页面高度流形不改变极性：混合桌面下整岛平均会翻 dark，顶部采样带恒为 light', () => {
  // 顶部 40% 纯白、下方纯黑（模拟白窗口压黑桌面的交界桌面）
  const rgba = new Uint8Array(100 * 100 * 4)
  for (let y = 0; y < 100; y++) {
    const v = y < 40 ? 255 : 0
    for (let x = 0; x < 100; x++) {
      const idx = (y * 100 + x) * 4
      rgba[idx] = v; rgba[idx + 1] = v; rgba[idx + 2] = v; rgba[idx + 3] = 255
    }
  }
  const origin = [0, 0, 500, 500]

  const tall = { left: 10, top: 0, width: 480, height: 500 }
  const wholeTall = computeRegionLumaFromRgba(rgba, 100, 100, ...origin, tall)
  assert.ok(wholeTall < BACKDROP_TONE_DARK_THRESHOLD, `整岛平均应被黑色拉低：${wholeTall}`)
  assert.equal(resolveBackdropToneWithHysteresis(wholeTall, 'light', true), 'dark')

  // 同一顶部锚点，页面从 500 缩到 420：整岛平均随高度改变，顶部采样带完全不变
  const short = { left: 10, top: 0, width: 480, height: 420 }
  const wholeShort = computeRegionLumaFromRgba(rgba, 100, 100, ...origin, short)
  assert.notEqual(wholeTall, wholeShort, '整岛平均会随页面高度漂移（缺陷来源）')

  const bandTall = computeRegionLumaFromRgba(rgba, 100, 100, ...origin, clampBackdropToneSampleRect(tall))
  const bandShort = computeRegionLumaFromRgba(rgba, 100, 100, ...origin, clampBackdropToneSampleRect(short))
  assert.equal(bandTall, bandShort, '顶部采样带必须与页面高度无关')
  assert.ok(bandTall > BACKDROP_TONE_LIGHT_THRESHOLD, `顶部采样带应保持亮区：${bandTall}`)
  assert.equal(resolveBackdropToneWithHysteresis(bandTall, 'light', true), 'light')
  assert.equal(resolveBackdropToneWithHysteresis(bandTall, 'dark', true), 'light')
})

test('黑底顶部采样带：下方白窗口再大也不会把顶栏翻成 light', () => {
  // 顶部 20% 纯黑（顶栏压在黑桌面），下方纯白（页面长高后盖住白窗口）
  const rgba = makeSplitFrame(100, 100, [0, 0, 0], [255, 255, 255])
  // makeSplitFrame 是上下各半，改用直接构造：顶部 20 行黑，其余白
  const splitY = 20
  for (let y = 0; y < 100; y++) {
    const v = y < splitY ? 0 : 255
    for (let x = 0; x < 100; x++) {
      const idx = (y * 100 + x) * 4
      rgba[idx] = v; rgba[idx + 1] = v; rgba[idx + 2] = v
    }
  }
  const origin = [0, 0, 500, 500]
  const tall = { left: 10, top: 0, width: 480, height: 480 }
  const wholeTall = computeRegionLumaFromRgba(rgba, 100, 100, ...origin, tall)
  assert.ok(wholeTall > BACKDROP_TONE_LIGHT_THRESHOLD, `整岛平均应被白窗口拉高：${wholeTall}`)

  const bandLuma = computeRegionLumaFromRgba(rgba, 100, 100, ...origin, clampBackdropToneSampleRect(tall))
  assert.ok(bandLuma < BACKDROP_TONE_DARK_THRESHOLD, `顶部采样带应保持黑底：${bandLuma}`)
  assert.equal(resolveBackdropToneWithHysteresis(bandLuma, 'dark', true), 'dark')
})

test('顶部采样带亮度：亮帧接近 1，纯黑帧接近 0', () => {
  const bright = new Uint8Array(64 * 64 * 4).fill(255)
  const black = new Uint8Array(64 * 64 * 4)
  assert.ok(computeTopBandLumaFromRgba(bright, 64, 64) > 0.95)
  assert.equal(computeTopBandLumaFromRgba(black, 64, 64), 0)
  assert.equal(computeTopBandLumaFromRgba(black, 0, 64), null)
})

test('瞬时坏帧保护：亮→纯黑只丢弃一次，连续超过上限后强制接受', () => {
  assert.equal(shouldDropBackdropFrame(0.9, 0.0, 0), true)
  assert.equal(shouldDropBackdropFrame(0.9, 0.0, BACKDROP_TOP_BAND_MAX_DROPS - 1), true)
  // 达到上限后不再丢弃，真实切到黑底桌面也能落帧
  assert.equal(shouldDropBackdropFrame(0.9, 0.0, BACKDROP_TOP_BAND_MAX_DROPS), false)
  // 黑底→黑底是正常画面，不丢弃
  assert.equal(shouldDropBackdropFrame(0.0, 0.0, 0), false)
  // 黑底→亮底是正常变化，不丢弃
  assert.equal(shouldDropBackdropFrame(0.0, 0.9, 0), false)
  // 上一帧未知时不丢弃
  assert.equal(shouldDropBackdropFrame(null, 0.0, 0), false)
})

test('抓帧坏帧序列：亮帧后插入纯黑顶带帧会被丢弃，随后亮帧正常接受', () => {
  const brightTop = 0.9
  const blackTop = 0.0
  let prev = brightTop
  let drops = 0
  const accepted = []
  // 亮 → 坏帧 → 亮 → 亮
  for (const next of [blackTop, brightTop, brightTop]) {
    if (shouldDropBackdropFrame(prev, next, drops)) {
      drops += 1
      continue
    }
    drops = 0
    prev = next
    accepted.push(next)
  }
  assert.deepEqual(accepted, [brightTop, brightTop])
  assert.equal(prev, brightTop)
})

test('抓帧高度稳定：矮页抬升到展开态最大包络，高页与近屏底按屏幕余量处理', () => {
  const short = { left: 12, top: 0, width: 536, height: 375 }
  const stabilized = stabilizeBackdropCaptureRect(short, CRYSTAL_CAPTURE_MIN_HEIGHT_CSS, 1080)
  assert.equal(stabilized.left, 12)
  assert.equal(stabilized.top, 0)
  assert.equal(stabilized.width, 536)
  assert.equal(stabilized.height, CRYSTAL_CAPTURE_MIN_HEIGHT_CSS)
  assert.equal(short.height, 375, '不得修改入参')

  // 高页已超过下限：保持原高度，绝不缩小
  const tall = { left: 12, top: 0, width: 536, height: 700 }
  assert.equal(stabilizeBackdropCaptureRect(tall, CRYSTAL_CAPTURE_MIN_HEIGHT_CSS, 1080), tall)

  // 靠近屏幕底沿：只补到屏幕底，不越界
  const nearBottom = stabilizeBackdropCaptureRect(
    { left: 12, top: 500, width: 536, height: 375 },
    CRYSTAL_CAPTURE_MIN_HEIGHT_CSS,
    1080,
  )
  assert.equal(nearBottom.height, 580)

  // 当前高度已超出屏幕余量：不缩小
  const clipped = { left: 12, top: 1000, width: 536, height: 200 }
  assert.equal(stabilizeBackdropCaptureRect(clipped, CRYSTAL_CAPTURE_MIN_HEIGHT_CSS, 1080), clipped)

  // 非法尺寸原样返回
  const invalid = { left: 12, top: 0, width: 536, height: 0 }
  assert.equal(stabilizeBackdropCaptureRect(invalid, CRYSTAL_CAPTURE_MIN_HEIGHT_CSS, 1080), invalid)
})

test('切高页超出旧帧：底部缺口用帧底行延展覆盖，不留透明/白底', () => {
  // 旧帧：捕获时卡片高 375 + 上下 24 余量，帧在 host 局部坐标中覆盖 -24..399
  const frame = { destX: -24, destY: -24, destW: 584, destH: 423, pixelWidth: 584, pixelHeight: 423 }
  // 新画布：卡片已长到 522 + 24 余量
  const canvas = { left: -24, top: -24, right: 560, bottom: 546 }
  const fills = computeBackdropEdgeFills(frame, canvas)
  const bottom = fills.find(f => f.dy >= frame.destY + frame.destH - 0.001 && f.dh > 0 && f.dx === frame.destX)
  assert.ok(bottom, '必须产生底部延展')
  assert.equal(bottom.dy, 399)
  assert.equal(bottom.dh, 546 - 399)
  assert.equal(bottom.dw, frame.destW)
  // 源像素取自帧的最底两行
  assert.equal(bottom.sy, frame.pixelHeight - 2)
  assert.equal(bottom.sy + bottom.sh, frame.pixelHeight)
})

test('帧已覆盖整个画布时不产生任何延展，避免多余重绘', () => {
  const fills = computeBackdropEdgeFills(
    { destX: -24, destY: -24, destW: 700, destH: 700, pixelWidth: 700, pixelHeight: 700 },
    { left: -24, top: -24, right: 560, bottom: 546 },
  )
  assert.equal(fills.length, 0)
})

test('左右未覆盖区域同样按首/末列延展（CLAMP_TO_EDGE，不回绕）', () => {
  const fills = computeBackdropEdgeFills(
    { destX: 0, destY: 0, destW: 400, destH: 300, pixelWidth: 400, pixelHeight: 300 },
    { left: -20, top: 0, right: 460, bottom: 300 },
  )
  const left = fills.find(f => f.dx === -20)
  const right = fills.find(f => f.dx === 400)
  assert.ok(left && right, '左右两侧都必须补齐')
  assert.equal(left.dw, 20)
  assert.equal(right.dw, 60)
  assert.equal(left.sx, 0)
  assert.equal(right.sx, 398)
})

test('混合亮暗交界切高页：延展像素取自帧底行（黑），不会把白顶带拖到底部', () => {
  // 帧：顶部 220px 纯白，其下纯黑（与 mixed220 实拍背景一致）
  const width = 100
  const height = 300
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    const v = y < 73 ? 255 : 0
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      rgba[i] = v; rgba[i + 1] = v; rgba[i + 2] = v; rgba[i + 3] = 255
    }
  }
  const lastRow = rgba.subarray((height - 1) * width * 4)
  const lastRowLuma = computeTopBandLumaFromRgba(lastRow, width, 1)
  assert.ok(lastRowLuma !== null && lastRowLuma < 0.03, `延展源必须为黑底：${lastRowLuma}`)
  const topLuma = computeTopBandLumaFromRgba(rgba, width, height)
  assert.ok(topLuma !== null && topLuma > 0.2, '顶部采样带仍为亮区')
})

if (failed > 0) {
  process.exit(1)
}
