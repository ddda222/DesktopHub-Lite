/**
 * 前端光标避让激活门控、方向分类、基准矩形与 HRGN 安全坐标单元测试。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
const ts = require('typescript')

const src = readFileSync(new URL('../src/features/island/cursorDodge.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
const ctx = { exports: {} }
vm.runInNewContext(js, ctx)
const api = ctx.exports

let passed = 0
function test(name, fn) {
  fn()
  passed++
  console.log(`通过：${name}`)
}

test('仅当 avoidFullscreen 关闭且收起态胶囊可见且无弹窗/拖拽时启用避让', () => {
  const base = {
    avoidFullscreen: false,
    expanded: false,
    tucked: false,
    dragging: false,
    modalOpen: false,
    barVisible: true
  }
  assert.equal(api.shouldEnableCursorDodge(base), true)
  // avoidFullscreen 开启时严格关闭避让
  assert.equal(api.shouldEnableCursorDodge({ ...base, avoidFullscreen: true }), false)
  // 展开、细线、拖动、浮层、隐藏均不激活避让
  assert.equal(api.shouldEnableCursorDodge({ ...base, expanded: true }), false)
  assert.equal(api.shouldEnableCursorDodge({ ...base, tucked: true }), false)
  assert.equal(api.shouldEnableCursorDodge({ ...base, dragging: true }), false)
  assert.equal(api.shouldEnableCursorDodge({ ...base, modalOpen: true }), false)
  assert.equal(api.shouldEnableCursorDodge({ ...base, barVisible: false }), false)
})

test('基准胶囊坐标纯几何计算兼容 left / center / right 三锚点', () => {
  assert.deepEqual(
    {
      ...api.computeCapsuleBaseRect({
        stageWidth: 660,
        capsuleWidth: 180,
        capsuleHeight: 34,
        anchor: 'center',
        topInset: 2
      })
    },
    { x: 240, y: 2, width: 180, height: 34 }
  )
  assert.deepEqual(
    {
      ...api.computeCapsuleBaseRect({
        stageWidth: 660,
        capsuleWidth: 180,
        capsuleHeight: 34,
        anchor: 'left',
        topInset: 0
      })
    },
    { x: 0, y: 0, width: 180, height: 34 }
  )
  assert.deepEqual(
    {
      ...api.computeCapsuleBaseRect({
        stageWidth: 660,
        capsuleWidth: 180,
        capsuleHeight: 34,
        anchor: 'right',
        topInset: 0
      })
    },
    { x: 480, y: 0, width: 180, height: 34 }
  )
})

test('DOM 进入方向分类：仅底部正上方上滑返回 bottom，左右横扫与左下/右下平缓擦入返回横向', () => {
  const capsule = { x: 240, y: 2, width: 180, height: 34 }
  // 正下方上滑穿过底边
  assert.equal(
    api.classifyDomApproach({ x: 330, y: 56 }, { x: 332, y: 30 }, capsule),
    'bottom'
  )
  // 左侧水平进入
  assert.equal(
    api.classifyDomApproach({ x: 210, y: 18 }, { x: 248, y: 18 }, capsule),
    'left'
  )
  // 右侧水平进入
  assert.equal(
    api.classifyDomApproach({ x: 450, y: 18 }, { x: 412, y: 18 }, capsule),
    'right'
  )
  // 顶部下压进入
  assert.equal(
    api.classifyDomApproach({ x: 330, y: 0 }, { x: 330, y: 12 }, capsule),
    'top'
  )
  // 左下极平缓横扫擦过左底角：应判为横向而非底部上滑
  assert.equal(
    api.classifyDomApproach({ x: 205, y: 40 }, { x: 248, y: 32 }, capsule),
    'left'
  )
  // 右下极平缓横扫擦过右底角：应判为横向而非底部上滑
  assert.equal(
    api.classifyDomApproach({ x: 455, y: 40 }, { x: 410, y: 32 }, capsule),
    'right'
  )
  // 无前序点时，仅贴近底边中段返回 bottom，靠左侧边缘返回 left
  assert.equal(api.classifyDomApproach(null, { x: 330, y: 34 }, capsule), 'bottom')
  assert.equal(api.classifyDomApproach(null, { x: 242, y: 20 }, capsule), 'left')
  assert.equal(api.classifyDomApproach(null, { x: 418, y: 20 }, capsule), 'right')
})

test('悬停展开门控：avoidFullscreen=true 完全放行，false 时严禁侧向展开且避让态彻底阻断', () => {
  // avoidFullscreen 开启时始终放行
  assert.equal(
    api.shouldAllowHoverExpand({
      avoidFullscreen: true,
      expanded: false,
      tucked: false,
      isDesktop: true,
      dodgeMode: 'idle',
      domApproach: 'left'
    }),
    true
  )
  // avoidFullscreen 关闭时：左侧进入严禁展开
  assert.equal(
    api.shouldAllowHoverExpand({
      avoidFullscreen: false,
      expanded: false,
      tucked: false,
      isDesktop: true,
      dodgeMode: 'idle',
      domApproach: 'left'
    }),
    false
  )
  // avoidFullscreen 关闭时：Rust 通知 bottom-hover-allowed 放行
  assert.equal(
    api.shouldAllowHoverExpand({
      avoidFullscreen: false,
      expanded: false,
      tucked: false,
      isDesktop: true,
      dodgeMode: 'bottom-hover-allowed',
      domApproach: 'none'
    }),
    true
  )
  // 避让滑开或穿透态下即便 DOM 误判也强制阻断
  assert.equal(
    api.shouldAllowHoverExpand({
      avoidFullscreen: false,
      expanded: false,
      tucked: false,
      isDesktop: true,
      dodgeMode: 'slide-away',
      domApproach: 'bottom'
    }),
    false
  )
  assert.equal(
    api.shouldAllowHoverExpand({
      avoidFullscreen: false,
      expanded: false,
      tucked: false,
      isDesktop: true,
      dodgeMode: 'passthrough',
      domApproach: 'bottom'
    }),
    false
  )
  // 浏览器预览降级：仅底部上滑放行
  assert.equal(
    api.shouldAllowHoverExpand({
      avoidFullscreen: false,
      expanded: false,
      tucked: false,
      isDesktop: false,
      dodgeMode: 'idle',
      domApproach: 'bottom'
    }),
    true
  )
  assert.equal(
    api.shouldAllowHoverExpand({
      avoidFullscreen: false,
      expanded: false,
      tucked: false,
      isDesktop: false,
      dodgeMode: 'idle',
      domApproach: 'right'
    }),
    false
  )
})

test('HRGN 滑开坐标安全钳制不越出舞台边界', () => {
  assert.equal(api.clampDodgedRegionX(240, 180, 660, 204), 444)
  assert.equal(api.clampDodgedRegionX(240, 180, 660, -204), 36)
  // 极限越界钳制在 [0, stageWidth - width]
  assert.equal(api.clampDodgedRegionX(240, 180, 660, 500), 480)
  assert.equal(api.clampDodgedRegionX(240, 180, 660, -500), 0)
})

console.log(`全部通过：共 ${passed} 项前端光标避让门控单测`)
