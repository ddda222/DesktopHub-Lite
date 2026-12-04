import fs from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')

/**
 * 离线转译并加载 src/features/island/notchPath.ts，避免依赖构建产物或浏览器 DOM 环境。
 */
function loadNotchPathModule() {
  const source = fs.readFileSync(new URL('../src/features/island/notchPath.ts', import.meta.url), 'utf8')
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022
    }
  }).outputText
  const context = { exports: {} }
  vm.runInNewContext(output, context)
  return context.exports
}

/**
 * 对三次贝塞尔曲线在 u ∈ [0, 1] 采样，验证曲线全段不突破指定包络。
 */
function sampleCubicBezier(cubic, steps = 50) {
  const points = []
  const { p0, p1, p2, p3 } = cubic
  for (let i = 0; i <= steps; i++) {
    const u = i / steps
    const inv = 1 - u
    const b0 = inv * inv * inv
    const b1 = 3 * inv * inv * u
    const b2 = 3 * inv * u * u
    const b3 = u * u * u
    points.push([
      b0 * p0[0] + b1 * p1[0] + b2 * p2[0] + b3 * p3[0],
      b0 * p0[1] + b1 * p1[1] + b2 * p2[1] + b3 * p3[1]
    ])
  }
  return points
}

/**
 * 提取路径中的全部 C 三次贝塞尔指令及其 6 个坐标参数。
 */
function extractCubicCommands(pathStr) {
  const regex = /C\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/g
  const cmds = []
  let match
  while ((match = regex.exec(pathStr)) !== null) {
    cmds.push({
      raw: match[0],
      nums: match.slice(1, 7).map(Number)
    })
  }
  return cmds
}

/**
 * 提取路径中的所有数值并检查无 NaN、无负值越界且不超过画布尺寸。
 */
function extractPathNumbers(pathStr) {
  const tokens = pathStr.match(/-?\d+(?:\.\d+)?/g) ?? []
  return tokens.map(Number)
}

const notch = loadNotchPathModule()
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

test('normalizeEarTension 边界钳位与非有限数值回落', () => {
  assert.equal(notch.normalizeEarTension(undefined), 0.55)
  assert.equal(notch.normalizeEarTension(NaN), 0.55)
  assert.equal(notch.normalizeEarTension(Infinity), 0.55)
  assert.equal(notch.normalizeEarTension(-Infinity), 0.55)
  assert.equal(notch.normalizeEarTension(-1), 0.2)
  assert.equal(notch.normalizeEarTension(0.05), 0.2)
  assert.equal(notch.normalizeEarTension(0.2), 0.2)
  assert.equal(notch.normalizeEarTension(0.55), 0.55)
  assert.equal(notch.normalizeEarTension(0.92), 0.92)
  assert.equal(notch.normalizeEarTension(1.5), 0.92)
})

test('圆弧族在 earTension = 0.2 / 0.55 / 0.92 下生成 C 指令且 fillPath 与 strokePath 坐标严格一致', () => {
  const roundedVariants = ['standard', 'telemetry', 'neon', 'liquid-glass']
  const tensions = [0.2, 0.55, 0.92]

  for (const variant of roundedVariants) {
    for (const earTension of tensions) {
      const res = notch.buildNotchPath({
        width: 320,
        height: 44,
        variant,
        anchor: 'center',
        expandRatio: 0.4,
        earTension
      })
      const strokeCubics = extractCubicCommands(res.strokePath)
      const fillCubics = extractCubicCommands(res.fillPath)

      assert.equal(strokeCubics.length, 2, `${variant} @ ${earTension} strokePath 应含左右两条 C 指令`)
      assert.equal(fillCubics.length, 2, `${variant} @ ${earTension} fillPath 应含左右两条 C 指令`)
      assert.deepEqual(
        strokeCubics.map(c => c.raw),
        fillCubics.map(c => c.raw),
        `${variant} @ ${earTension} fillPath 与 strokePath 的 C 曲线坐标必须完全一致`
      )
      // 去掉 M/L/V/Z 闭合段，验证 strokePath 除首尾贴顶端点外与 fillPath 主轮廓片段严格共线
      assert.equal(res.fillPath.includes(res.strokePath.slice(res.strokePath.indexOf('C '))), true)
    }
  }
})

test('computeFluidEarBeziers G1 切线连续性、镜像对称与 Win32 HRGN 外包络零越界', () => {
  const width = 360
  const height = 120
  const yTop = 0.5
  const earL = 14
  const earR = 14
  const earHLeft = 14
  const earHRight = 14

  for (const tension of [0.2, 0.55, 0.92]) {
    const beziers = notch.computeFluidEarBeziers(width, earL, earR, earHLeft, earHRight, yTop, tension)
    assert.ok(beziers.left, '左耳翼不应为空')
    assert.ok(beziers.right, '右耳翼不应为空')

    const { left, right } = beziers
    // 左耳翼切线连续性：起点水平向右，终点垂直向下
    assert.equal(left.p0[0], 0)
    assert.equal(left.p0[1], yTop)
    assert.equal(left.p1[1], yTop, '左耳翼起点切线必须严格水平')
    assert.ok(left.p1[0] > 0 && left.p1[0] < earL)
    assert.equal(left.p2[0], earL, '左耳翼终点切线必须严格垂直')
    assert.ok(left.p2[1] > yTop && left.p2[1] < yTop + earHLeft)
    assert.equal(left.p3[0], earL)
    assert.equal(left.p3[1], yTop + earHLeft)

    // 右耳翼镜像对称与切线连续性
    assert.equal(right.p0[0], width - earR)
    assert.equal(right.p0[1], yTop + earHRight)
    assert.equal(right.p1[0], width - earR, '右耳翼起点切线必须严格垂直向上')
    assert.ok(Math.abs((right.p1[1] - yTop) - (left.p2[1] - yTop)) < 1e-6)
    assert.equal(right.p2[1], yTop, '右耳翼终点切线必须严格水平向右')
    assert.ok(Math.abs((width - right.p2[0]) - left.p1[0]) < 1e-6)
    assert.equal(right.p3[0], width)
    assert.equal(right.p3[1], yTop)

    // 所有控制点与采样点必须严格在 [0, width] × [0, height] 及局部耳翼 HRGN 外包络内
    for (const [x, y] of sampleCubicBezier(left)) {
      assert.ok(x >= 0 && x <= earL + 1e-9, `左耳翼 x=${x} 超出 [0, ${earL}]`)
      assert.ok(y >= yTop - 1e-9 && y <= yTop + earHLeft + 1e-9, `左耳翼 y=${y} 超出局部包络`)
      assert.ok(x >= 0 && x <= width && y >= 0 && y <= height)
    }
    for (const [x, y] of sampleCubicBezier(right)) {
      assert.ok(x >= width - earR - 1e-9 && x <= width + 1e-9, `右耳翼 x=${x} 超出 [${width - earR}, ${width}]`)
      assert.ok(y >= yTop - 1e-9 && y <= yTop + earHRight + 1e-9, `右耳翼 y=${y} 超出局部包络`)
      assert.ok(x >= 0 && x <= width && y >= 0 && y <= height)
    }
  }
})

test('三种停靠（left / center / right）在全部圆弧族下贴屏边无多余外扩且坐标不出界', () => {
  const roundedVariants = ['standard', 'telemetry', 'neon', 'liquid-glass']
  const width = 280
  const height = 64

  for (const variant of roundedVariants) {
    for (const anchor of ['left', 'center', 'right']) {
      const res = notch.buildNotchPath({
        width,
        height,
        variant,
        anchor,
        expandRatio: 0.6,
        earTension: 0.85
      })
      const cubics = extractCubicCommands(res.strokePath)
      if (anchor === 'left') {
        assert.equal(res.metrics.earLeft, 0)
        assert.equal(cubics.length, 1, `${variant} anchor=left 仅右侧应有 C 指令`)
        assert.equal(res.strokePath.startsWith('M 0 '), true)
      } else if (anchor === 'right') {
        assert.equal(res.metrics.earRight, 0)
        assert.equal(cubics.length, 1, `${variant} anchor=right 仅左侧应有 C 指令`)
        assert.equal(res.strokePath.endsWith(`H ${width}`), true)
      } else {
        assert.ok(res.metrics.earLeft > 0 && res.metrics.earRight > 0)
        assert.equal(cubics.length, 2, `${variant} anchor=center 两侧应有 C 指令`)
      }

      for (const cmd of cubics) {
        for (let i = 0; i < cmd.nums.length; i += 2) {
          const x = cmd.nums[i]
          const y = cmd.nums[i + 1]
          assert.ok(x >= 0 && x <= width, `${variant}/${anchor} x=${x} 越界`)
          assert.ok(y >= 0 && y <= height, `${variant}/${anchor} y=${y} 越界`)
        }
      }

      for (const n of extractPathNumbers(res.fillPath)) {
        assert.ok(Number.isFinite(n) && n >= 0, `${variant}/${anchor} fillPath 存在非法或负坐标 ${n}`)
      }
    }
  }
})

test('mecha / blueprint / pixel 保持自身硬朗折线/阶梯语言不被圆化，且全部坐标合法无负越界', () => {
  const hardVariants = ['mecha', 'blueprint', 'pixel']
  const width = 300
  const height = 56

  for (const variant of hardVariants) {
    for (const anchor of ['left', 'center', 'right']) {
      const res = notch.buildNotchPath({
        width,
        height,
        variant,
        anchor,
        expandRatio: 0.7,
        earTension: 0.9
      })
      assert.equal(/\bC\s/.test(res.strokePath), false, `${variant} 不应引入 C 贝塞尔曲线`)
      assert.equal(/\bC\s/.test(res.fillPath), false, `${variant} fillPath 不应引入 C 贝塞尔曲线`)
      assert.equal(/\bA\s/.test(res.strokePath), false, `${variant} 不应引入 A 椭圆弧`)

      const strokeNums = extractPathNumbers(res.strokePath)
      const fillNums = extractPathNumbers(res.fillPath)
      assert.ok(strokeNums.length > 0 && fillNums.length > 0)

      for (const n of [...strokeNums, ...fillNums]) {
        assert.ok(Number.isFinite(n) && n >= 0, `${variant}/${anchor} 出现非法或负坐标 ${n}`)
        assert.ok(n <= Math.max(width, height), `${variant}/${anchor} 坐标 ${n} 超出外壳包围盒`)
        if (variant === 'pixel') {
          assert.equal(Number.isInteger(n), true, `pixel 主题坐标 ${n} 必须保持全整数`)
        }
      }
    }
  }
})

test('letterpress 轮廓断言', () => {
  // [theme:letterpress] begin
  const anchors = ['left', 'center', 'right']
  const ratios = [0, 0.25, 0.5, 0.75, 1]
  const sizes = [
    { width: 118, height: 34 },
    { width: 196, height: 48 },
    { width: 300, height: 96 },
    { width: 420, height: 180 }
  ]

  // 解析路径里的全部绝对坐标点（M / L / C 的终点与控制点），A 指令只取终点。
  const parsePoints = (pathStr) => {
    const pts = []
    const tokens = pathStr.trim().split(/\s+/)
    let i = 0
    let cmd = ''
    while (i < tokens.length) {
      const t = tokens[i]
      if (/^[MLHVCAZ]$/.test(t)) {
        cmd = t
        i++
        if (cmd === 'Z') continue
      }
      if (cmd === 'M' || cmd === 'L') {
        pts.push([Number(tokens[i]), Number(tokens[i + 1])])
        i += 2
      } else if (cmd === 'H') {
        pts.push([Number(tokens[i]), NaN])
        i += 1
      } else if (cmd === 'V') {
        pts.push([NaN, Number(tokens[i])])
        i += 1
      } else if (cmd === 'C') {
        pts.push([Number(tokens[i]), Number(tokens[i + 1])])
        pts.push([Number(tokens[i + 2]), Number(tokens[i + 3])])
        pts.push([Number(tokens[i + 4]), Number(tokens[i + 5])])
        i += 6
      } else if (cmd === 'A') {
        pts.push([Number(tokens[i + 5]), Number(tokens[i + 6]), 'arc'])
        i += 7
      } else {
        i++
      }
    }
    return pts
  }
  // 底边撕边段：strokePath 里 y 落在 (yBot - 4.5, yBot) 区间的 L 点（撕边谷底）；圆弧终点不算撕边点。
  const decklePeaks = (pathStr, yBot) =>
    parsePoints(pathStr)
      .filter(([x, y, kind]) => kind !== 'arc' && Number.isFinite(x) && Number.isFinite(y) && y < yBot - 0.01 && y >= yBot - 4.5)
      .map(([x, y]) => [x, y])
  const countL = (pathStr) => (pathStr.match(/\bL\s/g) ?? []).length

  // 1) 三锚点 × 展开比例 × 细线态：坐标合法、不出界、贴屏边无多余外扩
  for (const { width, height } of sizes) {
    for (const anchor of anchors) {
      for (const expandRatio of ratios) {
        for (const line of [false, true]) {
          const res = notch.buildNotchPath({ width, height, variant: 'letterpress', anchor, expandRatio, line })
          const tag = `letterpress ${width}x${height} ${anchor} r=${expandRatio} line=${line}`
          for (const n of extractPathNumbers(res.fillPath)) {
            assert.ok(Number.isFinite(n) && n >= 0, `${tag} fillPath 非法或负坐标 ${n}`)
            assert.ok(n <= Math.max(width, height), `${tag} fillPath 坐标 ${n} 越界`)
          }
          for (const n of extractPathNumbers(res.strokePath)) {
            assert.ok(Number.isFinite(n) && n >= 0, `${tag} strokePath 非法或负坐标 ${n}`)
            assert.ok(n <= Math.max(width, height), `${tag} strokePath 坐标 ${n} 越界`)
          }
          const cubics = extractCubicCommands(res.strokePath)
          const expectedCubics = anchor === 'center' ? 2 : 1
          assert.equal(cubics.length, expectedCubics, `${tag} 耳翼 C 指令数量应为 ${expectedCubics}`)
          // fillPath 与 strokePath 共享同一条数学连续路径：贝塞尔段完全一致
          assert.deepEqual(
            extractCubicCommands(res.fillPath).map(c => c.raw),
            cubics.map(c => c.raw),
            `${tag} fillPath 与 strokePath 的耳翼曲线必须完全共线`
          )
          // 贴屏边：left 锚点左侧无耳翼且从 x = 0 起笔；right 锚点右侧平直收到 x = width
          if (anchor === 'left') {
            assert.equal(res.metrics.earLeft, 0, `${tag} earLeft 应为 0`)
            assert.equal(res.strokePath.startsWith('M 0 '), true, `${tag} 应从 x = 0 起笔`)
          } else if (anchor === 'right') {
            assert.equal(res.metrics.earRight, 0, `${tag} earRight 应为 0`)
          } else {
            assert.ok(res.metrics.earLeft > 0 && res.metrics.earRight > 0, `${tag} 两侧都应有耳翼`)
          }
          // 撕边不得出现在贴屏侧之外：全部撕边点的 x 严格落在 [0, width] 内
          for (const [x, y] of parsePoints(res.strokePath)) {
            if (Number.isFinite(x)) assert.ok(x >= 0 && x <= width + 1e-9, `${tag} x=${x} 越界`)
            if (Number.isFinite(y)) assert.ok(y >= 0 && y <= height + 1e-9, `${tag} y=${y} 越界`)
          }
        }
      }
    }
  }

  // 2) 形状特征：非细线态底边有 6–9 个向内凹的三角撕边，只向内凹、不向外凸出外包矩形
  const tag2 = (w, h, a) => `letterpress ${w}x${h} ${a}`
  for (const { width, height } of sizes) {
    for (const anchor of anchors) {
      const res = notch.buildNotchPath({ width, height, variant: 'letterpress', anchor, expandRatio: 0.5 })
      const yBot = height - 0.5
      const peaks = decklePeaks(res.strokePath, yBot)
      assert.ok(peaks.length >= 6 && peaks.length <= 9, `${width}x${height}/${anchor} 撕边三角数 ${peaks.length} 应在 6–9 之间`)
      for (const [x, y] of peaks) {
        assert.ok(y <= yBot + 1e-9, `撕边点 y=${y} 不得低于底边基线 ${yBot}（只能向内凹）`)
        assert.ok(yBot - y >= 2 - 1e-9 && yBot - y <= 4 + 1e-9, `撕边幅度 ${yBot - y} 应在 2–4px`)
        assert.ok(x > 0 && x < width, `撕边点 x=${x} 必须落在外壳包围盒之内`)
      }
      // 撕边段在 fillPath 与 strokePath 中完全一致（单路径原则）
      const fillDeckle = res.fillPath.split(' ').filter(t => t !== '')
      assert.equal(res.fillPath.includes(res.strokePath.slice(res.strokePath.indexOf('L '))), true, 'fillPath 必须包含 strokePath 的撕边段')
      // 撕边周期落在偶数像素上
      const xs = peaks.map(p => p[0])
      for (const x of xs) assert.equal(Number.isInteger(x), true, `撕边点 x=${x} 应为整数像素`)
      // 撕边段展开为「谷底 + 回到基线」的成对 L 折线段；谷底段与回基线段一一交替
      const ys = parsePoints(res.strokePath)
        .filter(([x, y, kind]) => kind !== 'arc' && Number.isFinite(x) && Number.isFinite(y) && y >= yBot - 4.5 && y <= yBot + 1e-9 && x >= 0 && x <= width)
        .map(([, y]) => y)
      const valleyCount = ys.filter(y => y < yBot - 0.01).length
      const baseCount = ys.filter(y => Math.abs(y - yBot) < 1e-9).length
      assert.equal(valleyCount, peaks.length, `${tag2(width, height, anchor)} 谷底数应等于三角数`)
      assert.ok(baseCount >= peaks.length, `${tag2(width, height, anchor)} 每个谷底后必须回到基线`)
      assert.ok(countL(res.strokePath) >= peaks.length * 2, '撕边应展开为多个 L 折线段')
    }
  }

  // 3) 确定性：宽度不变则撕边形状不变；宽度变化则形状随之变化
  const a = notch.buildNotchPath({ width: 240, height: 60, variant: 'letterpress', anchor: 'center', expandRatio: 0.3 })
  const b = notch.buildNotchPath({ width: 240, height: 60, variant: 'letterpress', anchor: 'center', expandRatio: 0.3 })
  assert.equal(a.strokePath, b.strokePath, '同宽度同参数下撕边形状必须完全一致')
  const c = notch.buildNotchPath({ width: 244, height: 60, variant: 'letterpress', anchor: 'center', expandRatio: 0.3 })
  assert.notEqual(a.strokePath, c.strokePath, '宽度变化时撕边形状应随之变化')

  // 4) 细线态退化为平底短划（不叠撕边），且高度极小时不出界
  const thin = notch.buildNotchPath({ width: 118, height: 7, variant: 'letterpress', anchor: 'center', expandRatio: 0, line: true })
  assert.equal(/\bL\s/.test(thin.strokePath), false, '细线态底边应为平直 H 段（不叠撕边折线）')
  assert.equal(/\bH\s/.test(thin.strokePath), true, '细线态底边应为 H 段')
  assert.ok(thin.metrics.bottomCorner <= 3 + 1e-9, '细线态底角应不超过 3px')
  for (const n of extractPathNumbers(thin.strokePath)) assert.ok(Number.isFinite(n) && n >= 0 && n <= 118)

  // 5) 撕边折线 API：只向内凹、点数为 2 × 三角数、种子决定形状
  const edge = notch.buildDeckleEdge(200, 200)
  assert.ok(edge.length >= 12 && edge.length <= 18, `撕边点列长度 ${edge.length} 应为 12–18`)
  for (const p of edge) {
    assert.ok(p.y >= 0 && p.y <= 4, `撕边内凹量 ${p.y} 必须在 0–4 之间（不得为负）`)
    assert.ok(p.x >= 0 && p.x <= 200, `撕边 x=${p.x} 越界`)
  }
  assert.equal(edge[edge.length - 1].x, 200, '撕边终点必须回到右端点')
  assert.equal(edge[edge.length - 1].y, 0, '撕边终点必须回到基线')
  assert.deepEqual(notch.buildDeckleEdge(200, 200), edge, 'buildDeckleEdge 必须确定性')
  // [theme:letterpress] end
})

test('clay 轮廓断言', () => {
  // [theme:clay] begin
  // [theme:clay] end
})

test('cassette 轮廓断言', () => {
  // [theme:cassette] begin
  // [theme:cassette] end
})

test('bamboo 轮廓断言', () => {
  // [theme:bamboo] begin
  // [theme:bamboo] end
})

test('racing 轮廓断言', () => {
  // [theme:racing] begin
  // [theme:racing] end
})

if (failed > 0) {
  process.exitCode = 1
}
