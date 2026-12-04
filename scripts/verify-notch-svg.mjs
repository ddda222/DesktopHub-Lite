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
  // [theme:racing] end
})

if (failed > 0) {
  process.exitCode = 1
}
