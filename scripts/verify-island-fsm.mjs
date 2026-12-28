#!/usr/bin/env node
/**
 * 灵动岛双重交互状态机（方案 A）深度离线单元测试：
 * 覆盖三层展开生命周期、悬停防误关宽限期、验证码/截图快捷动作禁重弹护盾、
 * 顶栏纯点击切页、Pointer Events 硬件分流（650ms 合成鼠标窗口）与 cursorDodge 协同。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const moduleUrlCache = new Map()

function resolveTsFile(fromFile, specifier) {
  let base
  if (specifier.startsWith('@/')) {
    base = path.join(root, 'src', specifier.slice(2))
  } else if (specifier.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), specifier)
  } else {
    return null
  }
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c
  }
  return null
}

function buildModuleDataUrl(fullPath) {
  if (moduleUrlCache.has(fullPath)) return moduleUrlCache.get(fullPath)
  const source = fs.readFileSync(fullPath, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022
    }
  })
  const rewritten = outputText.replace(
    /((?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"])([^'"]+)(['"])/g,
    (match, prefix, spec, suffix) => {
      const target = resolveTsFile(fullPath, spec)
      if (!target) return match
      return `${prefix}${buildModuleDataUrl(target)}${suffix}`
    }
  )
  const url = `data:text/javascript;base64,${Buffer.from(rewritten, 'utf8').toString('base64')}`
  moduleUrlCache.set(fullPath, url)
  return url
}

async function loadTsModule(relPath) {
  return import(buildModuleDataUrl(path.join(root, relPath)))
}

test('悬停 Peek 展开 → 移出自动收起；pinned 优先级最高阻断自动收起', async () => {
  const {
    createIslandInteractionFsmState,
    transitionOnExpand,
    transitionOnCollapse,
    shouldAutoCollapseOnLeave
  } = await loadTsModule('src/features/island/islandInteractionFsm.ts')

  const init = createIslandInteractionFsmState()
  assert.equal(init.openSource, 'none')
  assert.equal(init.hoverExpandedAt, null)
  assert.equal(init.suppressHoverUntilLeave, false)
  assert.equal(init.lastTouchPointerTs, null)
  assert.equal(shouldAutoCollapseOnLeave(init, false), false)

  const hovered = transitionOnExpand(init, 'hover', 1000)
  assert.equal(hovered.openSource, 'hover')
  assert.equal(hovered.hoverExpandedAt, 1000)
  assert.equal(shouldAutoCollapseOnLeave(hovered, false), true, '悬停预览态移出鼠标应自动收起')
  assert.equal(shouldAutoCollapseOnLeave(hovered, true), false, '钉住态即使来自悬停也不得自动收起')

  const collapsed = transitionOnCollapse(hovered)
  assert.equal(collapsed.openSource, 'none')
  assert.equal(collapsed.hoverExpandedAt, null)
})

test('点击展开与外部/快捷键拉起未钉住时移出自动收起，钉住时阻止自动收起', async () => {
  const {
    createIslandInteractionFsmState,
    transitionOnExpand,
    transitionOnHostExpandedChange,
    shouldAutoCollapseOnLeave
  } = await loadTsModule('src/features/island/islandInteractionFsm.ts')
  const { shouldAutoCollapseOnWindowBlur } = await loadTsModule('src/features/island/dismissGesture.ts')

  const init = createIslandInteractionFsmState()
  const clicked = transitionOnExpand(init, 'click', 500)
  assert.equal(clicked.openSource, 'click')
  assert.equal(clicked.hoverExpandedAt, null)
  assert.equal(shouldAutoCollapseOnLeave(clicked, false), true, '点击展开未钉住时移出鼠标应自动收起')
  assert.equal(shouldAutoCollapseOnLeave(clicked, true), false, '钉住时移出鼠标不得自动收起')

  const programmatic = transitionOnHostExpandedChange(init, true)
  assert.equal(programmatic.openSource, 'programmatic', '宿主直接广播展开应归类为 programmatic')
  assert.equal(shouldAutoCollapseOnLeave(programmatic, false), true, '外部拉起未钉住时移出鼠标应自动收起')
  assert.equal(shouldAutoCollapseOnLeave(programmatic, true), false, '外部拉起钉住时移出鼠标不得自动收起')

  // 失焦收起逻辑：click/programmatic 未钉住时允许收起，pinned 时禁止收起
  assert.equal(
    shouldAutoCollapseOnWindowBlur({
      expanded: true,
      pinned: false,
      hasApproval: false,
      shelfBusy: false,
      receivingFiles: false,
      composing: false,
      translationLoading: false,
      previewKeepOpen: false
    }),
    true
  )
  assert.equal(
    shouldAutoCollapseOnWindowBlur({
      expanded: true,
      pinned: true,
      hasApproval: false,
      shelfBusy: false,
      receivingFiles: false,
      composing: false,
      translationLoading: false,
      previewKeepOpen: false
    }),
    false
  )

  // 已处于 click/hover 时再次收到 hostExpanded=true 不应覆盖既有来源
  assert.equal(transitionOnHostExpandedChange(clicked, true).openSource, 'click')
  assert.equal(transitionOnHostExpandedChange(clicked, false).openSource, 'none')
})

test('悬停展开防误关宽限期（350ms）：宽限内点击静默升级锁定，超期点击正常收起', async () => {
  const {
    HOVER_CLICK_PROMOTE_GRACE_MS,
    createIslandInteractionFsmState,
    transitionOnExpand,
    decideCapsuleActivate,
    shouldAutoCollapseOnLeave,
    promoteHoverToClickLock
  } = await loadTsModule('src/features/island/islandInteractionFsm.ts')

  assert.equal(HOVER_CLICK_PROMOTE_GRACE_MS, 350)

  const hovered = transitionOnExpand(createIslandInteractionFsmState(), 'hover', 1000)

  for (const delta of [0, 120, 300, 349]) {
    const decision = decideCapsuleActivate(hovered, { expanded: true, nowMs: 1000 + delta })
    assert.equal(decision.action, 'promote-lock', `悬停展开 ${delta}ms 后点击应升级为锁定`)
    assert.equal(decision.focusWindow, true, '升级为点击锁定时必须聚焦窗口以支持失焦收起')
    assert.equal(decision.nextState.openSource, 'click')
    assert.equal(decision.nextState.hoverExpandedAt, null)
    assert.equal(shouldAutoCollapseOnLeave(decision.nextState, false), true, '未钉住时移出鼠标仍应自动收起')
    assert.equal(shouldAutoCollapseOnLeave(decision.nextState, true), false, '钉住时移出鼠标不得自动收起')
  }

  for (const delta of [350, 450]) {
    const decision = decideCapsuleActivate(hovered, { expanded: true, nowMs: 1000 + delta })
    assert.equal(decision.action, 'collapse', `悬停展开 ${delta}ms 后点击应正常收起`)
    assert.equal(decision.focusWindow, false)
    assert.equal(decision.nextState.openSource, 'none')
  }

  // 直接升级 API 在 click 态下幂等返回 promoted: false
  const promoted = promoteHoverToClickLock(hovered)
  assert.equal(promoted.promoted, true)
  assert.equal(promoted.nextState.openSource, 'click')
  assert.equal(promoteHoverToClickLock(promoted.nextState).promoted, false)
})

test('收起态显示验证码或截图识字期间全面阻断悬停展开，但点击空白处仍可手动展开', async () => {
  const {
    createIslandInteractionFsmState,
    canScheduleHoverOpen,
    decideCapsuleActivate
  } = await loadTsModule('src/features/island/islandInteractionFsm.ts')

  const base = createIslandInteractionFsmState()
  const normalGuard = { nowMs: 1000, manualCollapseUntil: 0, expanded: false, hostExpanded: false }
  assert.equal(canScheduleHoverOpen(base, normalGuard), true)

  assert.equal(
    canScheduleHoverOpen(base, { ...normalGuard, showQuickCode: true }),
    false,
    '显示邮件验证码期间必须禁止整个胶囊的悬停自动展开'
  )
  assert.equal(
    canScheduleHoverOpen(base, { ...normalGuard, showQuickOcr: true }),
    false,
    '显示截图识字/贴图期间必须禁止整个胶囊的悬停自动展开'
  )
  assert.equal(
    canScheduleHoverOpen(base, { ...normalGuard, hoveringQuickAction: true }),
    false,
    '鼠标停留在快捷按钮区时必须禁止悬停自动展开'
  )

  const manualClick = decideCapsuleActivate(base, { expanded: false, nowMs: 1050 })
  assert.equal(manualClick.action, 'expand')
  assert.equal(manualClick.focusWindow, true)
  assert.equal(manualClick.nextState.openSource, 'click')
})

test('点击复制/忽略验证码或贴图/关闭后激活移出前禁重弹护盾，移出后再进入才恢复', async () => {
  const {
    createIslandInteractionFsmState,
    activateQuickActionSuppression,
    transitionOnMouseLeave,
    transitionOnCollapse,
    canScheduleHoverOpen
  } = await loadTsModule('src/features/island/islandInteractionFsm.ts')

  let state = createIslandInteractionFsmState()
  state = activateQuickActionSuppression(state)
  assert.equal(state.suppressHoverUntilLeave, true)

  // 模拟回执结束、验证码已清空，但鼠标仍停留在岛上
  assert.equal(
    canScheduleHoverOpen(state, {
      nowMs: 3000,
      manualCollapseUntil: 0,
      expanded: false,
      hostExpanded: false,
      showQuickCode: false,
      showQuickOcr: false,
      hasLivingReceipt: false
    }),
    false,
    '鼠标未真正离开前即使回执自然消失也绝不能重弹'
  )

  // 即使发生一次 collapse 也不得提前清掉禁重弹护盾
  state = transitionOnCollapse(state)
  assert.equal(state.suppressHoverUntilLeave, true)

  // 鼠标真正移出岛体后再进入，恢复正常悬停展开
  state = transitionOnMouseLeave(state)
  assert.equal(state.suppressHoverUntilLeave, false)
  assert.equal(
    canScheduleHoverOpen(state, {
      nowMs: 4000,
      manualCollapseUntil: 0,
      expanded: false,
      hostExpanded: false
    }),
    true
  )
})

test('展开态顶栏纯点击切页，悬停不再自动切页', async () => {
  const { shouldSwitchTabOnHover } = await loadTsModule('src/features/island/islandInteractionFsm.ts')
  assert.equal(shouldSwitchTabOnHover(), false)

  const toolbar = fs.readFileSync(path.join(root, 'src', 'features', 'island', 'components', 'IslandToolbar.tsx'), 'utf8')
  const rail = fs.readFileSync(path.join(root, 'src', 'features', 'island', 'components', 'IslandNavRail.tsx'), 'utf8')
  const interaction = fs.readFileSync(
    path.join(root, 'src', 'features', 'island', 'composables', 'useIslandInteraction.ts'),
    'utf8'
  )
  assert.ok(!toolbar.includes('onTabHoverEnter?.('), 'IslandToolbar 不得在悬停时触发自动切页')
  assert.ok(!rail.includes('onTabHoverEnter?.('), 'IslandNavRail 不得在悬停时触发自动切页')
  assert.ok(!interaction.includes('tabHoverTimer'), 'useIslandInteraction 应移除 tabHoverTimer 自动切页定时器')
})

test('Pointer Events 硬件分流：touch/pen 跳过悬停且 650ms 内屏蔽合成鼠标鬼事件', async () => {
  const {
    TOUCH_SYNTHETIC_MOUSE_GUARD_MS,
    createIslandInteractionFsmState,
    isNonMousePointerType,
    recordPointerEvent,
    isWithinTouchMouseGuard,
    shouldIgnoreHoverPointer,
    canScheduleHoverOpen
  } = await loadTsModule('src/features/island/islandInteractionFsm.ts')

  assert.equal(TOUCH_SYNTHETIC_MOUSE_GUARD_MS, 650)
  assert.equal(isNonMousePointerType('touch'), true)
  assert.equal(isNonMousePointerType('pen'), true)
  assert.equal(isNonMousePointerType('mouse'), false)
  assert.equal(isNonMousePointerType(undefined), false)

  const init = createIslandInteractionFsmState()
  assert.equal(shouldIgnoreHoverPointer(init, 'touch', 1000), true)
  assert.equal(shouldIgnoreHoverPointer(init, 'pen', 1000), true)
  assert.equal(shouldIgnoreHoverPointer(init, 'mouse', 1000), false)

  const afterTouch = recordPointerEvent(init, 'touch', 2000)
  assert.equal(afterTouch.lastTouchPointerTs, 2000)
  assert.equal(isWithinTouchMouseGuard(afterTouch, 2000), true)
  assert.equal(isWithinTouchMouseGuard(afterTouch, 2649), true)
  assert.equal(isWithinTouchMouseGuard(afterTouch, 2650), false)

  assert.equal(
    shouldIgnoreHoverPointer(afterTouch, undefined, 2500),
    true,
    '触控后 650ms 内合成 mouseenter/mouseleave 必须被忽略'
  )
  assert.equal(
    canScheduleHoverOpen(afterTouch, { nowMs: 2500, manualCollapseUntil: 0, pointerType: 'mouse' }),
    false,
    '触控后 650ms 保护期内禁止悬停自动展开'
  )
  assert.equal(
    canScheduleHoverOpen(afterTouch, { nowMs: 2650, manualCollapseUntil: 0, pointerType: 'mouse' }),
    true,
    '超过 650ms 后恢复正常响应真实鼠标悬停'
  )

  const afterPen = recordPointerEvent(init, 'pen', 3000)
  assert.equal(shouldIgnoreHoverPointer(afterPen, 'mouse', 3400), true)
  assert.equal(shouldIgnoreHoverPointer(afterPen, 'mouse', 3650), false)
})

test('与 cursorDodge 避让协同：快捷动作期间禁用避让且护盾/触控保护与底部上滑不冲突', async () => {
  const {
    createIslandInteractionFsmState,
    activateQuickActionSuppression,
    recordPointerEvent,
    canScheduleHoverOpen
  } = await loadTsModule('src/features/island/islandInteractionFsm.ts')
  const { shouldEnableCursorDodge, shouldAllowHoverExpand } = await loadTsModule(
    'src/features/island/cursorDodge.ts'
  )

  assert.equal(
    shouldEnableCursorDodge({
      avoidFullscreen: false,
      expanded: false,
      tucked: false,
      dragging: false,
      modalOpen: false,
      interactiveOverlay: true,
      barVisible: true
    }),
    false,
    '存在验证码/截图等交互浮层时必须禁用光标横向避让'
  )

  const bottomAllowed = shouldAllowHoverExpand({
    avoidFullscreen: false,
    expanded: false,
    tucked: false,
    isDesktop: true,
    dodgeMode: 'bottom-hover-allowed',
    domApproach: 'bottom'
  })
  assert.equal(bottomAllowed, true)

  // 即使避让层允许底部上滑，只要禁重弹护盾或触控保护窗口生效，仍禁止自动展开
  const suppressed = activateQuickActionSuppression(createIslandInteractionFsmState())
  assert.equal(canScheduleHoverOpen(suppressed, { nowMs: 1000, manualCollapseUntil: 0 }), false)
  const touched = recordPointerEvent(createIslandInteractionFsmState(), 'touch', 1000)
  assert.equal(canScheduleHoverOpen(touched, { nowMs: 1200, manualCollapseUntil: 0 }), false)
})

test('cursorDodge 丝滑非对称物理参数、归位微过冲 HRGN 包络与零滞后命令式驱动契约', async () => {
  const {
    DODGE_FLEE_SPRING,
    DODGE_RETURN_SPRING,
    DODGE_RETURN_OVERSHOOT_PAD_PX,
    computeDodgeReturnEnvelope
  } = await loadTsModule('src/features/island/cursorDodge.ts')

  assert.ok(DODGE_FLEE_SPRING.duration >= 0.26 && DODGE_FLEE_SPRING.duration <= 0.32)
  assert.equal(DODGE_FLEE_SPRING.bounce, 0)
  assert.ok(DODGE_RETURN_SPRING.duration >= 0.4 && DODGE_RETURN_SPRING.duration <= 0.48)
  assert.ok(DODGE_RETURN_SPRING.bounce > 0 && DODGE_RETURN_SPRING.bounce <= 0.1)
  assert.ok(DODGE_RETURN_OVERSHOOT_PAD_PX >= 12)

  // 归位微阻尼包络应覆盖原位与偏移位并带安全过冲边距，同时钳制在舞台内
  const env = computeDodgeReturnEnvelope(
    { x: 500, y: 0, width: 480, height: 36 },
    1480,
    -500,
    DODGE_RETURN_OVERSHOOT_PAD_PX
  )
  assert.equal(env.x, 0)
  assert.equal(env.width, 980 + DODGE_RETURN_OVERSHOOT_PAD_PX)

  const layoutSrc = fs.readFileSync(
    path.join(root, 'src/features/island/composables/useIslandLayout.ts'),
    'utf8'
  )
  assert.ok(
    !layoutSrc.includes('getEffectiveDodgeOffsetPx') && !layoutSrc.includes('dodgeStyle'),
    'useIslandLayout 不得通过滞后 ref 在 rootStyle 覆写避让 transform'
  )
  const dodgeHookSrc = fs.readFileSync(
    path.join(root, 'src/features/island/composables/useCursorDodge.ts'),
    'utf8'
  )
  assert.ok(
    dodgeHookSrc.includes('stepAppleSpring') && dodgeHookSrc.includes('el.style.transform = `translate3d('),
    'useCursorDodge 必须采用 AppleSpring 命令式驱动纯 GPU translate3d'
  )
  const baseCss = fs.readFileSync(
    path.join(root, 'src/features/island/styles/island-base.css'),
    'utf8'
  )
  assert.ok(
    !/\.island-hit-area\.dodge-sliding\s*\{[^}]*transform\s+180ms/s.test(baseCss),
    'dodge-sliding 不得保留 transform 180ms CSS 过渡避免与 AppleSpring 双重插值粘滞'
  )
})

test('躲避态防失焦/点击误弹回契约：收起态不派发/不响应失焦复位且后端启用 step_with_pointer 门控', async () => {
  const { shouldAutoCollapseOnWindowBlur } = await loadTsModule(
    'src/features/island/dismissGesture.ts'
  )
  assert.equal(
    shouldAutoCollapseOnWindowBlur({
      expanded: false,
      pinned: false,
      hasApproval: false,
      shelfBusy: false,
      receivingFiles: false,
      composing: false,
      translationLoading: false,
      previewKeepOpen: false
    }),
    false,
    '收起态失焦不得触发收起/复位'
  )

  const dodgeHookSrc = fs.readFileSync(
    path.join(root, 'src/features/island/composables/useCursorDodge.ts'),
    'utf8'
  )
  for (const forbidden of [
    "addEventListener('blur'",
    "addEventListener('focus'",
    "addEventListener('visibilitychange'",
    "addEventListener('mousedown'",
    "addEventListener('pointerleave'"
  ]) {
    assert.ok(!dodgeHookSrc.includes(forbidden), `useCursorDodge 不得监听 ${forbidden} 误清避让偏移`)
  }

  const libSrc = fs.readFileSync(path.join(root, 'src-tauri/src/lib.rs'), 'utf8')
  assert.ok(
    /if is_expanded && !in_selftest && !state\.windows\.bar_recently_expanded\(\)\s*\{\s*let _ = app\.emit_to\(windows::BAR, ISLAND_WINDOW_BLUR_EVENT, \(\)\);/s.test(
      libSrc
    ),
    '后端 ISLAND_WINDOW_BLUR_EVENT 仅允许在展开态派发'
  )

  const rustDodgeSrc = fs.readFileSync(path.join(root, 'src-tauri/src/cursor_dodge.rs'), 'utf8')
  for (const symbol of [
    'pub fn is_actively_dodged(',
    'pub fn is_drag_proximity_eligible(',
    'pub fn step_with_pointer(',
    'holding_in_top_strip'
  ]) {
    assert.ok(rustDodgeSrc.includes(symbol), `cursor_dodge.rs 缺少防误弹回关键符号: ${symbol}`)
  }
})
