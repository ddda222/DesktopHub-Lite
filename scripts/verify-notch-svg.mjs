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
  // [theme:letterpress] end
})

test('clay 轮廓断言', () => {
  // [theme:clay] begin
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
  // [theme:bamboo] end
})

test('racing 轮廓断言', () => {
  // [theme:racing] begin
  // [theme:racing] end
})

if (failed > 0) {
  process.exitCode = 1
}
