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
  // 展开、细线、拖动、浮层、收起态可交互表面、隐藏均不激活避让
  assert.equal(api.shouldEnableCursorDodge({ ...base, expanded: true }), false)
  assert.equal(api.shouldEnableCursorDodge({ ...base, tucked: true }), false)
  assert.equal(api.shouldEnableCursorDodge({ ...base, dragging: true }), false)
  assert.equal(api.shouldEnableCursorDodge({ ...base, modalOpen: true }), false)
  assert.equal(api.shouldEnableCursorDodge({ ...base, interactiveOverlay: true }), false)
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

test('HRGN 滑开坐标安全钳制不越出舞台边界，且胶囊动态变宽时偏移量同步钳制零错位', () => {
  assert.equal(api.clampDodgedRegionX(240, 180, 660, 204), 444)
  assert.equal(api.clampDodgedRegionX(240, 180, 660, -204), 36)
  // 极限越界钳制在 [0, stageWidth - width]
  assert.equal(api.clampDodgedRegionX(240, 180, 660, 500), 480)
  assert.equal(api.clampDodgedRegionX(240, 180, 660, -500), 0)
  // P2-2：胶囊从 180 变宽至 280（baseX=190）且 rawOffset=204 时，偏移钳制为 +190 与 HRGN 目标坐标 380 严格一致
  assert.equal(api.clampDodgeOffsetPx(240, 180, 660, 204), 204)
  assert.equal(api.clampDodgeOffsetPx(190, 280, 660, 204), 190)
  assert.equal(190 + api.clampDodgeOffsetPx(190, 280, 660, 204), api.clampDodgedRegionX(190, 280, 660, 204))
  assert.equal(api.clampDodgeOffsetPx(190, 280, 660, -240), -190)
  assert.equal(api.clampDodgeOffsetPx(190, 280, 660, 0), 0)
})

test('P1-1：后端状态事件单调序号校验严防旧避让包覆盖新 Idle', () => {
  assert.equal(api.shouldAcceptDodgeStateSeq(1, 0), true)
  assert.equal(api.shouldAcceptDodgeStateSeq(6, 5), true)
  // 乱序到达的旧包与重复序号包必须被丢弃
  assert.equal(api.shouldAcceptDodgeStateSeq(5, 6), false)
  assert.equal(api.shouldAcceptDodgeStateSeq(6, 6), false)
  // 未携带或 0 哨兵（兼容旧载荷/测试）放行
  assert.equal(api.shouldAcceptDodgeStateSeq(undefined, 6), true)
  assert.equal(api.shouldAcceptDodgeStateSeq(0, 6), true)
})

test('P1-3：回弹过渡期确定性水平并集 HRGN 包络完整覆盖原位与前次偏移位', () => {
  const base = { x: 240, y: 2, width: 180, height: 34 }
  // 向右滑开 +204 后回弹：并集覆盖 [240 .. 624]
  assert.deepEqual(
    { ...api.computeDodgeReturnEnvelope(base, 660, 204) },
    { x: 240, y: 2, width: 384, height: 34 }
  )
  // 向左滑开 -204 后回弹：并集覆盖 [36 .. 420]
  assert.deepEqual(
    { ...api.computeDodgeReturnEnvelope(base, 660, -204) },
    { x: 36, y: 2, width: 384, height: 34 }
  )
  // 越界偏移仍安全钳制在舞台内
  assert.deepEqual(
    { ...api.computeDodgeReturnEnvelope(base, 660, 500) },
    { x: 240, y: 2, width: 420, height: 34 }
  )
})

test('P1-5：离开清空 lastDomPointer 后，再次从顶部/左右侧移入绝不被误判为 bottom', () => {
  const capsule = { x: 240, y: 2, width: 180, height: 34 }
  // 清空 lastDomPointer 后（prev = null），从顶部、左侧、右侧移入均不返回 bottom
  assert.equal(api.classifyDomApproach(null, { x: 330, y: 4 }, capsule), 'top')
  assert.equal(api.classifyDomApproach(null, { x: 244, y: 18 }, capsule), 'left')
  assert.equal(api.classifyDomApproach(null, { x: 416, y: 18 }, capsule), 'right')
  // 仅贴近底边中段时才放行 bottom
  assert.equal(api.classifyDomApproach(null, { x: 330, y: 35 }, capsule), 'bottom')
})

test('方案 A 避让舞台宽度计算：center 双向/left&right 单向预留充足滑行通道，关闭避让时归零', () => {
  // avoidFullscreen 开启时返回 0，不扩宽舞台
  assert.equal(
    api.computeDodgeStageMinWidth({
      avoidFullscreen: true,
      capsuleWidth: 360,
      anchor: 'center',
      availableWidth: 2560
    }),
    0
  )
  // center 锚点：260/360/440px 胶囊在 2560 屏均保证左右各自净空 >= capsuleWidth + 24px
  for (const [capW, expectedStage] of [[260, 828], [360, 1128], [440, 1368]]) {
    const stageW = api.computeDodgeStageMinWidth({
      avoidFullscreen: false,
      capsuleWidth: capW,
      anchor: 'center',
      availableWidth: 2560
    })
    assert.equal(stageW, expectedStage)
    assert.equal(stageW % 2, 0)
    const base = api.computeCapsuleBaseRect({
      stageWidth: stageW,
      capsuleWidth: capW,
      capsuleHeight: 34,
      anchor: 'center',
      topInset: 0
    })
    assert.ok(base.x >= capW + 24, `左侧净空不足: base.x=${base.x}, capW=${capW}`)
    assert.ok(stageW - (base.x + base.width) >= capW + 24, `右侧净空不足`)
  }
  // left / right 锚点：仅向屏幕内侧预留单向滑行通道
  assert.equal(
    api.computeDodgeStageMinWidth({
      avoidFullscreen: false,
      capsuleWidth: 360,
      anchor: 'left',
      availableWidth: 1920
    }),
    744
  )
  assert.equal(
    api.computeDodgeStageMinWidth({
      avoidFullscreen: false,
      capsuleWidth: 360,
      anchor: 'right',
      availableWidth: 1920
    }),
    744
  )
  // 受屏幕可用宽度上限钳制（偶数对齐）
  assert.equal(
    api.computeDodgeStageMinWidth({
      avoidFullscreen: false,
      capsuleWidth: 500,
      anchor: 'center',
      availableWidth: 1280
    }),
    1280
  )
})

test('IslandEntry.vue 集成层 P1-1/P1-2/P1-3/P1-5/P2-3/P2-5 与热修复舞台宽度回归核验', () => {
  const islandSrc = readFileSync(new URL('../src/features/island/IslandEntry.vue', import.meta.url), 'utf8')
  const dodgeComposableSrc = readFileSync(new URL('../src/features/island/composables/useCursorDodge.ts', import.meta.url), 'utf8')
  const geometryComposableSrc = readFileSync(new URL('../src/features/island/composables/useIslandGeometry.ts', import.meta.url), 'utf8')
  const interactionComposableSrc = readFileSync(new URL('../src/features/island/composables/useIslandInteraction.ts', import.meta.url), 'utf8')
  // 热修复：computeDesktopStageSize 必须纳入 dodgeStageMinWidth，并在 avoidFullscreen/锚点变更时同步更新舞台
  assert.match(dodgeComposableSrc, /computeDodgeStageMinWidth\(/)
  assert.match(islandSrc, /dodgeStageMinWidth\.value/)
  assert.match(dodgeComposableSrc, /dodgeSlidingOut/)
  assert.match(geometryComposableSrc, /dodgeSlidingOut/)
  // P1-1：前端接收避让事件必须做 stateSeq 单调校验
  assert.match(dodgeComposableSrc, /shouldAcceptDodgeStateSeq\(next\.stateSeq,\s*lastAppliedDodgeSeq\)/)
  // P1-2：!context.enabled 本地复位分支必须立即调用 queueGeometry() 刷新 HRGN
  const resetBranch = dodgeComposableSrc.match(/if\s*\(!context\.enabled\s*&&[\s\S]*?\n\s{4}\}/)
  assert.ok(resetBranch, '缺少 !context.enabled 本地复位分支')
  assert.match(resetBranch[0], /queueGeometry\(\)/)
  assert.match(resetBranch[0], /lastDomPointer\s*=\s*null/)
  // P1-3：回弹过渡期使用确定性水平并集包络 computeDodgeReturnEnvelope，避免半途 getBoundingClientRect 裁切
  assert.match(geometryComposableSrc, /computeDodgeReturnEnvelope\(capsuleBaseRect\.value,\s*rectW,\s*lastDodgeOffsetPx\)/)
  assert.match(islandSrc, /@transitionend="onDodgeTransitionEnd"/)
  // P1-5：leave() 与 onMouseLeave() 均显式清空 lastDomPointer = null
  const leaveFn = interactionComposableSrc.match(/function leave\(\): void \{[\s\S]*?\n  \}/)
  const mouseLeaveFn = interactionComposableSrc.match(/function onMouseLeave\(\): void \{[\s\S]*?\n  \}/)
  assert.ok(leaveFn && mouseLeaveFn, '缺少 leave/onMouseLeave 函数')
  assert.match(leaveFn[0], /lastDomPointer\s*=\s*null/)
  assert.match(mouseLeaveFn[0], /lastDomPointer\s*=\s*null/)
  // P2-3：卸载时发送 seq: 0 归零后端高水位
  assert.match(dodgeComposableSrc, /onBeforeUnmount[\s\S]*syncCursorDodgeContext\(\{[\s\S]*seq:\s*0/)
  // 第九轮热修复防回归：dodge-sliding 180ms 过渡曲线不被破坏，且 bold-variants.css 严禁覆写 .island-hit-area / .dodge-sliding
  const islandBaseCss = readFileSync(new URL('../src/features/island/styles/island-base.css', import.meta.url), 'utf8')
  assert.match(islandBaseCss, /\.island-hit-area\.dodge-sliding\s*\{[\s\S]*?transition:\s*transform 180ms cubic-bezier\(0\.22, 1, 0\.36, 1\)/)
  const boldVariantsCss = readFileSync(new URL('../src/features/island/bold-variants.css', import.meta.url), 'utf8')
  assert.doesNotMatch(boldVariantsCss, /\.dodge-sliding|\.island-hit-area\s*\{/)
  // 第九轮热修复防回归：方案 A 舞台扩容清除旧收缩阻断标记，拖动自愈与贴顶 0px topMargin 完备
  assert.match(geometryComposableSrc, /if\s*\(stageGrowing\s*\|\|\s*resetWatermark\)\s*\{\s*geometryShrinking\s*=\s*false/)
  assert.match(interactionComposableSrc, /if\s*\(windowDragging\.value\s*&&\s*!\(event\.buttons\s*&\s*1\)\)/)
  assert.match(islandSrc, /topMargin:\s*\(\)\s*=>\s*\(isDockedTop\.value\s*\?\s*0\s*:\s*8\)/)
  const dragSrc = readFileSync(new URL('../src/lib/useWindowDrag.ts', import.meta.url), 'utf8')
  assert.match(dragSrc, /lostpointercapture/)
  assert.match(dragSrc, /topMargin === 0 && rawTop <= 24 \? 0 : rawTop/)
  // P0-4：收起态展示脉冲/待回答/识字贴图/验证码/打包副条时必须暂停光标避让并立即复位
  assert.match(dodgeComposableSrc, /hasCollapsedInteractiveSurface/)
  for (const flag of ['activePulseBanner.value', 'questionCapsulePrompt.value', 'showQuickOcr.value', 'showQuickCode.value', 'showPackStrip.value']) {
    assert.ok(dodgeComposableSrc.includes(flag), `useCursorDodge 缺少收起态交互表面守卫字段：${flag}`)
  }
  assert.match(dodgeComposableSrc, /interactiveOverlay:\s*hasCollapsedInteractiveSurface\.value/)
  assert.match(dodgeComposableSrc, /if\s*\(!dodgeEnabled\.value\s*&&\s*next\.mode\s*!==\s*'idle'\)/)
  assert.match(dodgeComposableSrc, /clampDodgeOffsetPx\(base\.x,\s*base\.width,\s*stageW,\s*dodgeState\.value\.offsetPx\)/)
  assert.match(islandSrc, /showQuickOcr:\s*capsule\.showQuickOcr,\s*showQuickCode:\s*capsule\.showQuickCode,\s*showPackStrip:\s*capsule\.showPackStrip/)

  // P1-New：系统舱抽屉打开/在途期间必须暂停并复位方案 A 光标避让，关闭抽屉后再恢复监控
  assert.match(dodgeComposableSrc, /state\.ui\.panel\s*===\s*'tray'\s*\|\|\s*trayDrawerOpening\.value/)
  assert.match(islandSrc, /isTrayDrawerOpen:\s*\(\)\s*=>\s*state\.ui\.panel\s*===\s*'tray'\s*\|\|\s*trayDrawerOpening\.value/)
  const cursorDodgeRust = readFileSync(new URL('../src-tauri/src/cursor_dodge.rs', import.meta.url), 'utf8')
  const libRust = readFileSync(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8')
  assert.match(cursorDodgeRust, /pub fn is_dodge_effective[\s\S]*?panel_open:\s*bool/)
  assert.match(cursorDodgeRust, /run_watch_loop[\s\S]*?ui\.panel\.is_some\(\)/)
  assert.match(cursorDodgeRust, /dispatch_host_sync[\s\S]*?ui\.panel\.is_some\(\)/)
  assert.match(libRust, /if panel == "tray" \{[\s\S]*?cursor_dodge::force_reset\(&app\)/)
  assert.match(libRust, /pub\(crate\) fn close_pop_window[\s\S]*?!ui\.island_expanded && ui\.panel\.is_none\(\)[\s\S]*?cursor_dodge::notify\(app\)/)
})

console.log(`全部通过：共 ${passed} 项前端光标避让门控与回归单测`)
