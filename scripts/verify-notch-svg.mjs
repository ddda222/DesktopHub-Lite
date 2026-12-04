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
  // [theme:racing] begin
  // racing 轮廓拆到独立模块 contours/racing.ts，离线转译时为 vm 上下文补一个只认该模块的 require。
  const racingOutput = ts.transpileModule(
    fs.readFileSync(new URL('../src/features/island/contours/racing.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
  ).outputText
  const racingModule = { exports: {} }
  vm.runInNewContext(racingOutput, racingModule)
  context.require = id => {
    if (id === './contours/racing') return racingModule.exports
    throw new Error('verify-notch-svg: 未预期的 require ' + id)
  }
  // [theme:racing] end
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
