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
  // 辅助函数全部写在回调内部，不改文件顶部。
  const claySource = fs.readFileSync(new URL('../src/features/island/contours/clay.ts', import.meta.url), 'utf8')
  const clayOutput = ts.transpileModule(claySource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const clayCtx = { exports: {} }
  vm.runInNewContext(clayOutput, clayCtx)
  const clay = clayCtx.exports

  const anchors = ['left', 'center', 'right']
  const ratios = [0, 0.25, 0.5, 0.75, 1]
  const sizes = [[300, 36], [528, 48], [420, 120], [160, 300]]

  /** 逐指令解析路径为点序列（仅 M/L/H/V/C/Q/Z 绝对指令），返回 { cmds, points, numbers }。 */
  function parsePath(pathStr) {
    const tokens = pathStr.trim().split(/\s+/)
    const cmds = []
    const points = []
    const controls = []
    let i = 0
    let cx = 0
    let cy = 0
    let startX = 0
    let startY = 0
    const num = () => Number(tokens[i++])
    while (i < tokens.length) {
      const op = tokens[i++]
      if (op === 'M' || op === 'L') {
        const x = num()
        const y = num()
        cx = x
        cy = y
        if (op === 'M') {
          startX = x
          startY = y
        }
        cmds.push({ op, nums: [x, y] })
        points.push([x, y])
      } else if (op === 'H') {
        cx = num()
        cmds.push({ op, nums: [cx] })
        points.push([cx, cy])
      } else if (op === 'V') {
        cy = num()
        cmds.push({ op, nums: [cy] })
        points.push([cx, cy])
      } else if (op === 'C') {
        const nums = [num(), num(), num(), num(), num(), num()]
        cmds.push({ op, nums })
        controls.push([nums[0], nums[1]], [nums[2], nums[3]])
        for (let u = 0; u <= 1.0001; u += 0.125) {
          const inv = 1 - u
          const b0 = inv * inv * inv, b1 = 3 * inv * inv * u, b2 = 3 * inv * u * u, b3 = u * u * u
          points.push([b0 * cx + b1 * nums[0] + b2 * nums[2] + b3 * nums[4], b0 * cy + b1 * nums[1] + b2 * nums[3] + b3 * nums[5]])
        }
        cx = nums[4]
        cy = nums[5]
      } else if (op === 'Q') {
        const nums = [num(), num(), num(), num()]
        cmds.push({ op, nums })
        controls.push([nums[0], nums[1]])
        for (let u = 0; u <= 1.0001; u += 0.125) {
          const inv = 1 - u
          points.push([inv * inv * cx + 2 * inv * u * nums[0] + u * u * nums[2], inv * inv * cy + 2 * inv * u * nums[1] + u * u * nums[3]])
        }
        cx = nums[2]
        cy = nums[3]
      } else if (op === 'Z') {
        cmds.push({ op, nums: [] })
        cx = startX
        cy = startY
      } else {
        throw new Error('clay 路径出现未预期的指令 ' + op)
      }
    }
    return { cmds, points, controls }
  }

  for (const [width, height] of sizes) {
    for (const anchor of anchors) {
      for (const expandRatio of ratios) {
        for (const line of [false, true]) {
          const h = line ? 6 : height
          const label = `clay ${width}x${h} ${anchor} r=${expandRatio} line=${line}`
          const res = notch.buildNotchPath({ width, height: h, variant: 'clay', anchor, expandRatio, line })
          const stroke = parsePath(res.strokePath)
          const fill = parsePath(res.fillPath)

          // 1) 坐标合法、不出界（含贝塞尔控制点）
          for (const n of extractPathNumbers(res.fillPath).concat(extractPathNumbers(res.strokePath))) {
            assert.ok(Number.isFinite(n) && n >= 0, `${label} 出现非法或负坐标 ${n}`)
            // 下垂曲线的二次控制点按几何必然低于底边（曲线最低点恰在底边内），数值上允许外扩不超过下垂量 3px
            assert.ok(n <= Math.max(width, h) + 3, `${label} 坐标 ${n} 超出外壳包围盒`)
          }
          for (const [x, y] of stroke.points.concat(fill.points)) {
            assert.ok(x >= 0 && x <= width + 1e-9, `${label} 曲线点 x=${x} 越界`)
            assert.ok(y >= 0 && y <= h + 1e-9, `${label} 曲线点 y=${y} 越界`)
          }
          // 底边下垂的二次曲线控制点按几何必然低于底边（曲线最低点恰在底边内），只要求其外扩不超过下垂量 3px
          for (const [x, y] of stroke.controls.concat(fill.controls)) {
            assert.ok(x >= 0 && x <= width + 1e-9, `${label} 控制点 x=${x} 越界`)
            assert.ok(y >= 0 && y <= h + 3 + 1e-9, `${label} 控制点 y=${y} 外扩超过下垂量`)
          }

          // 2) fillPath 与 strokePath 共享同一条数学连续路径：fill = 贴顶闭合段 + stroke 主轮廓
          assert.equal(fill.cmds[0].op, 'M', `${label} fillPath 必须以 M 开头`)
          assert.equal(fill.cmds[fill.cmds.length - 1].op, 'Z', `${label} fillPath 必须闭合`)
          const strokeBody = res.strokePath.split(' ').slice(3).join(' ')
          assert.equal(res.fillPath.includes(strokeBody), true, `${label} fillPath 必须包含 strokePath 的完整主轮廓`)

          // 3) 形状特征：厚耳 = 二次贝塞尔肩；四段底角 = 三次贝塞尔
          const quads = stroke.cmds.filter(c => c.op === 'Q')
          const cubics = stroke.cmds.filter(c => c.op === 'C')
          // 细线态（泥条）与完全展开态（expandRatio = 1，下垂收平）没有底边下垂，只有厚耳肩
          const sagCount = line || expandRatio >= 1 ? 0 : 1
          if (anchor === 'center') {
            assert.equal(quads.length, 2 + sagCount, `${label} center 应有左右厚耳${line ? '' : ' + 底边下垂'}共 ${2 + sagCount} 条 Q`)
            assert.equal(cubics.length, 2, `${label} center 应有左右两段三次贝塞尔底角`)
          } else {
            assert.equal(quads.length, 1 + sagCount, `${label} 单侧停靠应有 1 只厚耳${line ? '' : ' + 底边下垂'}共 ${1 + sagCount} 条 Q`)
            assert.equal(cubics.length, 1, `${label} 单侧停靠应只有一侧三次贝塞尔底角`)
          }

          // 4) 贴屏边无多余外扩：顶边严格贴 y = 0；left / right 停靠时贴屏侧平直
          assert.equal(res.fillPath.startsWith('M 0 0'), true, `${label} fillPath 必须贴紧 y = 0`)
          if (anchor === 'left') {
            assert.equal(res.metrics.earLeft, 0, `${label} 左贴屏侧耳翼必须为 0`)
            assert.equal(res.strokePath.startsWith('M 0 '), true, `${label} 左贴屏侧不得有描边外扩`)
          } else if (anchor === 'right') {
            assert.equal(res.metrics.earRight, 0, `${label} 右贴屏侧耳翼必须为 0`)
            assert.equal(res.strokePath.endsWith(`H ${width}`), true, `${label} 右贴屏侧不得有描边外扩`)
          } else {
            assert.ok(res.metrics.earLeft > 0 && res.metrics.earRight > 0, `${label} center 两侧都应有厚耳`)
            assert.equal(res.metrics.earLeft, res.metrics.earRight, `${label} 两侧厚耳应对称`)
          }

          // 5) 细线态退化为 3px 泥条；非细线态保留 3px 底边下垂
          if (line) {
            const ys = stroke.points.map(p => p[1])
            assert.ok(Math.max(...ys) - Math.min(...ys) <= 3.01, `${label} 细线态应退化为不超过 3px 粗的泥条`)
            assert.equal(quads.length >= 1, true, `${label} 细线态仍保留厚耳肩`)
          } else if (!line && expandRatio < 1) {
            // 底边下垂 = 水平跨度最大的那条 Q（厚耳肩的跨度只有耳宽 16）
            const sagQuad = quads.reduce((best, q) => (Math.abs(q.nums[2] - q.nums[0]) > Math.abs(best.nums[2] - best.nums[0]) ? q : best))
            assert.ok(sagQuad, `${label} 底边应有一条下垂二次曲线`)
            // 二次曲线两端点同在 yBase，中点（u = 0.5）的 y 恰为控制点与端点 y 的均值
            const midY = (sagQuad.nums[1] + sagQuad.nums[3]) / 2
            // yBase = 贴屏侧起点 y（left 停靠时首点即底边；其余情况取下垂段终点 y）
            const yBase = anchor === 'left' ? stroke.points[0][1] : sagQuad.nums[3]
            const bottomYs = stroke.points.filter(p => p[0] > 1 && p[0] < width - 1).map(p => p[1])
            // 下垂段的端点 y（yBase）应低于肩部与侧壁，且曲线中点恰在底边内、比起始端点低约 3px
            const bottomEdgeY = Math.max(...bottomYs)
            assert.ok(midY <= bottomEdgeY + 1e-9, `${label} 底边下垂最低点不得超出底边`)
            // 下垂量按 expandRatio 线性收平：收起 3px → 展开 0（控制点外扩 = 下垂量 × 2）
            const expectedSag = 3 * (1 - expandRatio)
            assert.ok(Math.abs((sagQuad.nums[1] - yBase) - expectedSag * 2) < 0.02, `${label} 底边下垂量应约为 ${expectedSag.toFixed(2)}px`)
          }

          // 6) notchPath 内联副本与 contours/clay.ts 源实现逐参数一致（防止副本漂移）
          const ref = clay.buildClayContour({
            width,
            height: h,
            expandRatio,
            anchor,
            line,
            notch: true,
            inset: 0.5,
            earLeft: res.metrics.earLeft,
            earRight: res.metrics.earRight
          })
          assert.equal(res.strokePath, ref.strokePath, `${label} 内联副本 strokePath 与 contours/clay.ts 不一致`)
          assert.equal(res.fillPath, ref.fillPath, `${label} 内联副本 fillPath 与 contours/clay.ts 不一致`)
        }
      }
    }
  }

  // 7) 四段角半径必须各不相同（收起态 16 / 13 / 17 / 12），展开态统一 +4
  const collapsed = clay.resolveClayCornerRadii(0, 400, 200)
  const expanded = clay.resolveClayCornerRadii(1, 400, 200)
  const base = [collapsed.topLeft, collapsed.topRight, collapsed.bottomRight, collapsed.bottomLeft]
  assert.deepEqual(base, [16, 13, 17, 12], 'clay 收起态四段角半径必须为 16 / 13 / 17 / 12')
  assert.equal(new Set(base).size, 4, 'clay 四段角半径必须各不相同')
  assert.deepEqual(
    [expanded.topLeft, expanded.topRight, expanded.bottomRight, expanded.bottomLeft],
    base.map(v => v + 4),
    'clay 展开态四段角半径应统一 +4'
  )

  // 8) 悬浮态：轮廓落在 CSS border-radius: 16px 的圆角矩形之内，且确定性与按压凹陷成立
  for (const [width, height] of [[400, 36], [528, 120], [300, 300], [80, 6]]) {
    const a = clay.buildClayContour({ width, height, expandRatio: 0.5, anchor: 'center', line: false })
    const b = clay.buildClayContour({ width, height, expandRatio: 0.5, anchor: 'center', line: false })
    assert.equal(a.strokePath, b.strokePath, 'clay 悬浮轮廓必须随宽度确定性生成（不引入时间）')
    assert.equal(a.fillPath, a.strokePath, 'clay 悬浮态 fillPath 与 strokePath 必须是同一条路径')
    const parsedA = parsePath(a.strokePath)
    for (const [x, y] of parsedA.points) {
      assert.ok(x >= 0.5 - 1e-9 && x <= width - 0.5 + 1e-9 && y >= 0.5 - 1e-9 && y <= height - 0.5 + 1e-9, `clay 悬浮轮廓越界 ${x},${y}`)
    }
    // 悬浮态下垂曲线的控制点同样不得外扩超过下垂量（3px）
    for (const [x, y] of parsedA.controls) {
      assert.ok(x >= 0.5 - 1e-9 && x <= width - 0.5 + 1e-9 && y >= 0.5 - 1e-9 && y <= height + 3 + 1e-9, `clay 悬浮轮廓控制点外扩 ${x},${y}`)
    }
    const dented = clay.buildClayContour({ width, height, expandRatio: 0.5, anchor: 'center', line: false, dent: { corner: 'topLeft', depth: 3 } })
    assert.notEqual(dented.strokePath, a.strokePath, 'clay 按压凹陷应改写对应角的贝塞尔控制点')
    for (const [x, y] of parsePath(dented.strokePath).points) {
      assert.ok(x >= 0.5 - 1e-9 && x <= width - 0.5 + 1e-9 && y >= 0.5 - 1e-9 && y <= height - 0.5 + 1e-9, `clay 凹陷轮廓越界 ${x},${y}`)
    }
    // 按压凹陷只改写被按那一角的两枚控制点（3px），其余角保持原样
    const before = parsePath(a.strokePath)
    const after = parsePath(dented.strokePath)
    assert.equal(before.points.length, after.points.length, 'clay 按压凹陷不得增删路径节点')
    const moved = before.points.filter((p, i) => Math.abs(p[0] - after.points[i][0]) > 1e-6 || Math.abs(p[1] - after.points[i][1]) > 1e-6)
    // 采样步长 1/8：被按角的 2 段曲线各 9 个采样点（两端点共享）会偏移，其余角必须纹丝不动
    assert.ok(moved.length > 0 && moved.length <= 18, 'clay 按压凹陷只应影响被按角的曲线采样点')
    const movedControls = before.controls.filter((p, i) => Math.abs(p[0] - after.controls[i][0]) > 1e-6 || Math.abs(p[1] - after.controls[i][1]) > 1e-6)
    assert.equal(movedControls.length, 2, 'clay 按压凹陷只应改写被按角的两枚控制点')
    for (const [p, q] of movedControls.map((p, i) => [p, after.controls[before.controls.indexOf(p)]])) {
      // 控制点沿 x / y 各朝岛心推 3px（局部内凹 3px）
      assert.ok(Math.abs(Math.abs(q[0] - p[0]) - 3) < 0.02 && Math.abs(Math.abs(q[1] - p[1]) - 3) < 0.02, 'clay 按压凹陷深度应为 3px')
    }
  }
  // [theme:clay] end
})

test('cassette 轮廓断言', () => {
  // [theme:cassette] begin
  const anchors = ['left', 'center', 'right']
  const ratios = [0, 0.25, 0.5, 0.75, 1]
  const sizes = [[118, 36], [280, 48], [528, 300]]

  // 解析 SVG 路径为绝对坐标折线（只支持 M/L/H/V/A/Z），用于出界、贴边与形状特征校验。
  const parsePath = (d) => {
    const tokens = d.match(/[MLHVAZ]|-?\d+(?:\.\d+)?/g) ?? []
    const pts = []
    const arcs = []
    let i = 0
    let cx = 0
    let cy = 0
    let sx = 0
    let sy = 0
    while (i < tokens.length) {
      const cmd = tokens[i++]
      if (cmd === 'M' || cmd === 'L') {
        cx = Number(tokens[i++])
        cy = Number(tokens[i++])
        pts.push([cx, cy])
        if (cmd === 'M') { sx = cx; sy = cy }
      } else if (cmd === 'H') {
        cx = Number(tokens[i++])
        pts.push([cx, cy])
      } else if (cmd === 'V') {
        cy = Number(tokens[i++])
        pts.push([cx, cy])
      } else if (cmd === 'A') {
        const rx = Number(tokens[i++])
        const ry = Number(tokens[i++])
        i += 3
        cx = Number(tokens[i++])
        cy = Number(tokens[i++])
        pts.push([cx, cy])
        arcs.push({ rx, ry, x: cx, y: cy })
      } else if (cmd === 'Z') {
        pts.push([sx, sy])
      } else {
        throw new Error(`cassette 路径出现未预期指令 ${cmd}`)
      }
    }
    return { pts, arcs }
  }

  // ---- 贴顶形态：三锚点 × 展开比例 × 细线态 ----
  for (const anchor of anchors) {
    for (const ratio of ratios) {
      for (const [width, height] of sizes) {
        const res = notch.buildNotchPath({ width, height, variant: 'cassette', anchor, expandRatio: ratio })
        const label = `cassette/${anchor}@${ratio} ${width}x${height}`
        const stroke = parsePath(res.strokePath)
        const fill = parsePath(res.fillPath)

        // 坐标合法、不出界、无负值
        for (const n of [...extractPathNumbers(res.strokePath), ...extractPathNumbers(res.fillPath)]) {
          assert.ok(Number.isFinite(n) && n >= 0, `${label} 出现非法或负坐标 ${n}`)
          assert.ok(n <= Math.max(width, height), `${label} 坐标 ${n} 超出外壳包围盒`)
        }
        for (const [x, y] of [...stroke.pts, ...fill.pts]) {
          assert.ok(x >= -1e-6 && x <= width + 1e-6 && y >= -1e-6 && y <= height + 1e-6, `${label} 点 (${x}, ${y}) 出界`)
        }

        // 硬边族（含 A 弧、不含 C 贝塞尔）
        assert.equal(/\bC\s/.test(res.strokePath), false, `${label} 不应引入 C 贝塞尔`)
        assert.equal(/\bA\s/.test(res.strokePath), true, `${label} 应含 A 圆弧（带轴耳）`)

        // fillPath 与 strokePath 共享同一条主轮廓
        const body = res.strokePath.replace(/^M [\d.]+ [\d.]+ (V [\d.]+ )?/, '')
        assert.equal(res.fillPath.includes(body), true, `${label} fillPath 必须包含 strokePath 主轮廓`)

        // 贴屏侧带轴耳必须为 0
        const expectedEars = anchor === 'center' ? 2 : 1
        assert.equal(res.metrics.earLeft, anchor === 'left' ? 0 : 6, `${label} earLeft`)
        assert.equal(res.metrics.earRight, anchor === 'right' ? 0 : 6, `${label} earRight`)
        const earArcs = stroke.arcs.filter(a => a.rx === 6 && a.ry === 6)
        assert.equal(earArcs.length, expectedEars * 2, `${label} 带轴耳应由两段半径 6px 的 A 弧构成`)

        // 侧耳在侧壁中线：两段弧的公共顶点 y 等于外壳半高（描边内缩 0.6px 后的可用高度）
        const midY = (height - 0.6) / 2
        const apexArcs = earArcs.filter(a => a.x === 0 || a.x === width)
        assert.equal(apexArcs.length, expectedEars, `${label} 每个侧耳应有一个位于最外侧的顶点`)
        for (const a of apexArcs) {
          assert.ok(Math.abs(a.y - midY) < 0.01, `${label} 侧耳顶点应在侧壁中线 y=${midY}`)
        }
        if (anchor === 'left') {
          assert.equal(res.strokePath.startsWith('M 0 '), true, `${label} 贴左屏边无外扩`)
          assert.equal(stroke.pts.every(([x]) => x >= 0), true)
        }
        if (anchor === 'right') {
          assert.equal(res.strokePath.endsWith('H ' + width), true, `${label} 贴右屏边无外扩`)
        }

        // 底边两段梯形凸台 + 中间 14px 磁头凹口
        const bottomY = height - 0.6
        const step = 3 + 2 * ratio
        // 底边两段梯形凸台（凸台底面落在 y = h - 描边内缩）+ 中间 14px 磁头凹口（凹口底面抬升 step）
        const bodyL = res.metrics.earLeft
        const bodyR = width - res.metrics.earRight
        const inner = stroke.pts
          .filter(([x, y]) => Math.abs(y - (bottomY - step)) < 0.02 && x > bodyL + 1 && x < bodyR - 1)
          .map(([x]) => x)
          .sort((a, b) => a - b)
        assert.equal(inner.length, 2, `${label} 磁头凹口应有两个内顶点`)
        assert.ok(Math.abs((inner[1] - inner[0]) - 14) < 0.02, `${label} 磁头凹口宽度应为 14px`)
        const bodyMid = (bodyL + bodyR) / 2
        assert.ok(Math.abs((inner[0] + inner[1]) / 2 - bodyMid) < 0.02, `${label} 凹口应在主体内居中`)
        const floor = stroke.pts
          .filter(([x, y]) => Math.abs(y - bottomY) < 0.02 && x > 0 && x < width)
          .map(([x]) => x)
          .sort((a, b) => a - b)
        assert.equal(floor.length, 4, `${label} 两段凸台应各有左右两个底角`)
        assert.ok(floor[1] - floor[0] > 4 && floor[3] - floor[2] > 4, `${label} 两段凸台底面宽度应大于 4px`)

        // 细线态：退化为纯矩形，无耳无凸台
        const lineRes = notch.buildNotchPath({ width, height, variant: 'cassette', anchor, expandRatio: ratio, line: true })
        assert.equal(/\bA\s/.test(lineRes.strokePath), false, `${label} 细线态不应有 A 弧`)
        assert.equal(lineRes.metrics.earLeft, 0)
        assert.equal(lineRes.metrics.earRight, 0)
        for (const n of extractPathNumbers(lineRes.fillPath)) {
          assert.ok(Number.isFinite(n) && n >= 0 && n <= Math.max(width, height), `${label} 细线态坐标非法 ${n}`)
        }
      }
    }
  }

  // ---- 悬浮形态：侧耳向上凸出顶边 3px，split 卡片无耳 ----
  for (const ratio of ratios) {
    for (const [width, height] of sizes) {
      const res = notch.buildCassetteContour({ width, height, expandRatio: ratio, anchor: 'center' })
      const label = `cassette/floating@${ratio} ${width}x${height}`
      const pts = parsePath(res.strokePath).pts
      for (const [x, y] of pts) {
        assert.ok(x >= 0 && x <= width && y >= 0 && y <= height, `${label} 点 (${x}, ${y}) 出界`)
      }
      assert.equal(res.earBoxes.length, 2, `${label} 应有左右两个侧耳包络`)
      for (const box of res.earBoxes) {
        assert.ok(box.y >= 0 && box.y + box.height <= height && box.x >= 0 && box.x + box.width <= width, `${label} 侧耳包络出界`)
      }
      assert.ok(Math.abs(res.topY - 3.6) < 0.01, `${label} 主体顶边应下移 3px（+描边内缩）`)
      assert.ok(res.earBoxes.every(box => box.y < res.topY), `${label} 侧耳应凸出于主体顶边`)

      const card = notch.buildCassetteContour({ width, height, expandRatio: ratio, anchor: 'center', ears: false })
      assert.equal(card.earBoxes.length, 0, `${label} split 卡片不得带侧耳`)
      assert.equal(/\bA\s/.test(card.strokePath), true, `${label} 卡片仍保留顶角圆弧`)
    }
  }
  // [theme:cassette] end
})

test('bamboo 轮廓断言', () => {
  // [theme:bamboo] begin
  const anchors = ['left', 'center', 'right']
  const ratios = [0, 0.5, 1]
  const sizes = [
    { width: 280, height: 34 },
    { width: 320, height: 64 },
    { width: 420, height: 300 }
  ]
  const parse = (pathStr) => {
    const tokens = pathStr.trim().split(/\s+/)
    const pts = []
    let i = 0
    while (i < tokens.length) {
      const cmd = tokens[i]
      if (cmd === 'M' || cmd === 'L') {
        pts.push({ cmd, x: Number(tokens[i + 1]), y: Number(tokens[i + 2]) })
        i += 3
      } else if (cmd === 'H') {
        const prev = pts[pts.length - 1]
        pts.push({ cmd, x: Number(tokens[i + 1]), y: prev ? prev.y : 0 })
        i += 2
      } else if (cmd === 'V') {
        const prev = pts[pts.length - 1]
        pts.push({ cmd, x: prev ? prev.x : 0, y: Number(tokens[i + 1]) })
        i += 2
      } else if (cmd === 'A') {
        pts.push({
          cmd,
          rx: Number(tokens[i + 1]),
          ry: Number(tokens[i + 2]),
          x: Number(tokens[i + 6]),
          y: Number(tokens[i + 7])
        })
        i += 8
      } else if (cmd === 'Z') {
        i += 1
      } else {
        throw new Error(`bamboo 轮廓出现未预期指令 ${cmd}`)
      }
    }
    return pts
  }

  for (const { width, height } of sizes) {
    for (const anchor of anchors) {
      for (const expandRatio of ratios) {
        for (const line of [false, true]) {
          const tag = `bamboo/${anchor}/${width}x${height}/ratio=${expandRatio}/line=${line}`
          const res = notch.buildNotchPath({ width, height, variant: 'bamboo', anchor, expandRatio, line })
          // 全部为 A / H / V / L / M / Z，无 C 贝塞尔
          assert.equal(/\bC\s/.test(res.strokePath), false, `${tag} 不应引入 C 贝塞尔曲线`)
          assert.equal(/\bC\s/.test(res.fillPath), false, `${tag} fillPath 不应引入 C 贝塞尔曲线`)
          // 无耳翼
          assert.equal(res.metrics.earLeft, 0, `${tag} earLeft 应为 0`)
          assert.equal(res.metrics.earRight, 0, `${tag} earRight 应为 0`)
          assert.equal(res.metrics.earHeight, 0, `${tag} earHeight 应为 0`)
          assert.equal(res.metrics.bottomCorner, 2, `${tag} 底角应为 2px 简端斜切`)

          for (const n of extractPathNumbers(res.strokePath).concat(extractPathNumbers(res.fillPath))) {
            assert.ok(Number.isFinite(n) && n >= 0, `${tag} 出现非法或负坐标 ${n}`)
            assert.ok(n <= Math.max(width, height), `${tag} 坐标 ${n} 超出外壳包围盒`)
          }

          const stroke = parse(res.strokePath)
          const fill = parse(res.fillPath)
          for (const pt of [...stroke, ...fill]) {
            assert.ok(pt.x >= 0 && pt.x <= width, `${tag} x=${pt.x} 越界`)
            assert.ok(pt.y >= 0 && pt.y <= height, `${tag} y=${pt.y} 越界`)
          }

          // fillPath 与 strokePath 共享同一条数学连续路径：fill = stroke + 贴屏顶边闭合
          assert.equal(res.fillPath.startsWith(res.strokePath), true, `${tag} fillPath 必须以 strokePath 为前缀`)
          assert.equal(res.fillPath.endsWith(`L ${width} 0 L 0 0 Z`), true, `${tag} fillPath 应沿贴屏顶边 y = 0 闭合`)

          // 贴屏顶边：strokePath 两端都在 y = 0.5（描边中心线内缩），顶边无描边、无外扩
          // 贴屏顶边无描边：非贴屏侧的端点止于 y = 0.5（描边中心线内缩），不越过 y = 0
          if (anchor !== 'left') assert.equal(stroke[0].y, 0.5, `${tag} 起点应在 y = 0.5`)
          if (anchor !== 'right') assert.equal(stroke[stroke.length - 1].y, 0.5, `${tag} 终点应在 y = 0.5`)

          // 形状特征：贴屏侧平直（无斜切），远离屏幕的底角是 2px 斜切
          const bottomPts = stroke.filter(pt => pt.y === height - 0.5)
          if (anchor === 'left') {
            assert.equal(stroke[0].cmd, 'M', `${tag} anchor=left 起点应为底边贴屏端`)
            assert.equal(stroke[0].x, 0, `${tag} anchor=left 底边应顶到 x = 0`)
            assert.equal(stroke.some(pt => pt.cmd === 'A'), false, `${tag} 贴顶形态不应有 A 弧`)
          } else if (anchor === 'right') {
            assert.equal(stroke[stroke.length - 1].x, width, `${tag} anchor=right 应贴到 x = ${width}`)
            assert.equal(bottomPts[bottomPts.length - 1].x, width, `${tag} anchor=right 底边应顶到 x = ${width}`)
          } else {
            assert.equal(stroke[0].x, 0, `${tag} anchor=center 左侧壁应贴 x = 0`)
            assert.equal(stroke[stroke.length - 1].x, width - 0.5, `${tag} anchor=center 右侧壁应在 x = ${width - 0.5}`)
            assert.equal(bottomPts[0].x, 2, `${tag} 左下简端斜切应为 2px`)
            assert.equal(bottomPts[bottomPts.length - 1].x, width - 2, `${tag} 右下简端斜切应为 2px`)
          }
        }
      }
    }
  }

  // 悬浮形态：左右两端半圆卷轴（半径 = 高/2，封顶 22px），上下直边平直
  const floating = notch.buildBambooContour({ width: 360, height: 34, anchor: 'center', floating: true, line: false, inset: 0.5 })
  // 收起态 34px 高：卷轴半径 = 可用高/2 = 16.5px（描边中心线上下各内缩 0.5px，名义半径 17px）
  assert.equal(floating.scrollRadius, 16.5, '收起态悬浮卷轴半径应为 16.5px')
  assert.equal(floating.fillPath, floating.strokePath, '悬浮形态 fillPath 与 strokePath 应完全一致')
  const arcs = parse(floating.strokePath).filter(pt => pt.cmd === 'A')
  assert.equal(arcs.length, 2, '悬浮形态应有左右两条 A 半圆卷轴')
  for (const arc of arcs) {
    assert.equal(arc.rx, 16.5)
    assert.equal(arc.ry, 16.5)
  }
  const tall = notch.buildBambooContour({ width: 528, height: 400, anchor: 'center', floating: true, line: false, inset: 0.5 })
  assert.equal(tall.scrollRadius, 22, '展开态卷轴半径应封顶 22px')
  for (const pt of parse(tall.strokePath)) {
    assert.ok(pt.x >= 0 && pt.x <= 528 && pt.y >= 0 && pt.y <= 400, '悬浮形态坐标越界')
  }
  // [theme:bamboo] end
})

test('racing 轮廓断言', () => {
  // [theme:racing] begin
  const anchors = ['left', 'center', 'right']
  const ratios = [0, 0.25, 0.5, 0.75, 1]
  const width = 300
  // 把 M/L/H/V 路径展开成折线顶点序列，便于验证形状特征。
  const polyline = pathStr => {
    const tokens = pathStr.trim().split(/\s+/)
    const pts = []
    let x = 0
    let y = 0
    for (let i = 0; i < tokens.length; i++) {
      const cmd = tokens[i]
      if (cmd === 'M' || cmd === 'L') {
        x = Number(tokens[++i])
        y = Number(tokens[++i])
        pts.push([x, y])
      } else if (cmd === 'H') {
        x = Number(tokens[++i])
        pts.push([x, y])
      } else if (cmd === 'V') {
        y = Number(tokens[++i])
        pts.push([x, y])
      }
    }
    return pts
  }
  for (const anchor of anchors) {
    for (const expandRatio of ratios) {
      for (const line of [false, true]) {
        const height = line ? 6 : 34 + 86 * expandRatio
        const res = notch.buildNotchPath({ width, height, variant: 'racing', anchor, expandRatio, line })
        const tag = `racing/${anchor}/ratio=${expandRatio}/line=${line}`
        // 全直线：不得出现 C / A / Q 曲线
        assert.equal(/[CAQ]\s/.test(res.strokePath), false, `${tag} strokePath 应为全直线`)
        assert.equal(/[CAQ]\s/.test(res.fillPath), false, `${tag} fillPath 应为全直线`)
        // 坐标合法、不出界
        for (const n of [...extractPathNumbers(res.strokePath), ...extractPathNumbers(res.fillPath)]) {
          assert.ok(Number.isFinite(n) && n >= 0, `${tag} 出现非法或负坐标 ${n}`)
          assert.ok(n <= Math.max(width, height), `${tag} 坐标 ${n} 超出外壳包围盒`)
        }
        // HRGN 外包矩形完整覆盖轮廓：无融合耳翼
        assert.equal(res.metrics.earLeft, 0, `${tag} earLeft 必须为 0`)
        assert.equal(res.metrics.earRight, 0, `${tag} earRight 必须为 0`)

        const pts = polyline(res.strokePath)
        const xs = pts.map(p => p[0])
        const ys = pts.map(p => p[1])
        assert.ok(Math.min(...xs) >= 0 && Math.max(...xs) <= width, `${tag} x 越界`)
        assert.ok(Math.min(...ys) >= 0 && Math.max(...ys) <= height, `${tag} y 越界`)
        // 顶边贴屏：描边起点 y 等于描边内缩（细线态顶边不描）
        assert.ok(Math.abs(pts[0][1] - 0.5) < 1e-9, `${tag} 顶边应贴屏 y=0.5`)
        // 单路径原则：fillPath 必须包含 strokePath 去掉起点后的全部顶点（严格共线，零接缝）
        const strokeTail = res.strokePath.slice(res.strokePath.indexOf('L '))
        assert.equal(res.fillPath.includes(strokeTail), true, `${tag} fillPath 与 strokePath 必须共线`)

        if (!line) {
          // 前倾平行四边形：斜边水平投影 = 14 + 8 * expandRatio，且只向内收
          const slant = 14 + 8 * expandRatio
          const topX = anchor === 'right' ? slant : width
          const botX = anchor === 'right' ? 0 : width - slant
          assert.equal(pts[0][0], topX, `${tag} 斜边顶端 x`)
          assert.equal(pts[1][0], botX, `${tag} 斜边底端 x`)
          assert.ok(pts[1][1] > pts[0][1], `${tag} 斜边必须自顶向下`)
          // 下护板（前唇）：4px 高，位于斜边对侧靠屏幕外的一端
          const lipY = Math.max(...ys)
          assert.ok(Math.abs(lipY - (height - 0.5)) < 1e-9, `${tag} 护板底边应贴 y=h-0.5`)
          assert.ok(Math.abs((lipY - pts[1][1]) - 4) < 1e-9, `${tag} 护板高度应为 4px`)
          // 垂直切口：与斜边相对的那一端必须是竖直段（贴屏侧不描边时在 fillPath 中闭合）
          const fillPts = polyline(res.fillPath)
          const all = [...pts, ...fillPts]
          const vertical = all.filter((p, i) => i > 0 && p[0] === all[i - 1][0])
          assert.ok(vertical.length >= 1, `${tag} 必须存在垂直切口段`)
          if (anchor !== 'right') {
            assert.equal(pts[pts.length - 1][0], 0, `${tag} 垂直切口必须落在 x=0`)
          }
        } else {
          // 细线态：右端 6px 斜切（左倾镜像时在左端），无护板
          const slant = 6
          // 细线态只有 5px 可用高度，斜边按高度比例收窄（上限 6px）。
          const lineSlant = Math.min(slant, (height - 1) * 0.9, (width - 4) / 2)
          const topX = anchor === 'right' ? lineSlant : width
          const botX = anchor === 'right' ? 0 : width - lineSlant
          assert.equal(pts[0][0], topX, `${tag} 细线态斜边顶端 x`)
          assert.equal(pts[1][0], botX, `${tag} 细线态斜边底端 x`)
          assert.equal(Math.max(...ys) - Math.min(...ys) > 1, true, `${tag} 细线态应保留可读高度`)
        }
      }
    }
  }
  // [theme:racing] end
})

if (failed > 0) {
  process.exitCode = 1
}
