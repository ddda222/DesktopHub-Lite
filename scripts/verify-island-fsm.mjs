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
    '用户主动打开收起态交互浮卡（如 Orca 任务速览微卡）时必须禁用光标横向避让'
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
    /if is_expanded\s+&& !in_selftest\s+&& !state\.windows\.bar_recently_expanded\(\)(?:\s+&& !state\.windows\.is_bar_file_drag_active\(\))?\s*\{\s*let _ = app\.emit_to\(windows::BAR, ISLAND_WINDOW_BLUR_EVENT, \(\)\);/s.test(
      libSrc
    ),
    '后端 ISLAND_WINDOW_BLUR_EVENT 仅允许在展开态（且非刚展开、非文件拖放期间）派发'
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

test('打包及全仓被动收起态不锁死光标躲避，且 geometryMoving HRGN 保持躲避偏移', async () => {
  const { shouldEnableCursorDodge, computeDodgedMovingEnvelope } = await loadTsModule(
    'src/features/island/cursorDodge.ts'
  )

  // 收起态下仅展示被动状态（打包/通知脉冲/待审批/验证码/识字/回执）时，无主动浮卡与拖拽必须启用躲避
  assert.equal(
    shouldEnableCursorDodge({
      avoidFullscreen: false,
      expanded: false,
      tucked: false,
      dragging: false,
      modalOpen: false,
      interactiveOverlay: false,
      barVisible: true
    }),
    true
  )
  // 主动打开 Orca 速览微卡或拖文件进入投放舱时暂停躲避
  assert.equal(
    shouldEnableCursorDodge({
      avoidFullscreen: false,
      expanded: false,
      tucked: false,
      dragging: true,
      modalOpen: false,
      interactiveOverlay: false,
      barVisible: true
    }),
    false
  )

  // 源码级防回归门禁：useCursorDodge 严禁把任何被动收起态重新放入禁用门控
  const dodgeHookSrc = fs.readFileSync(
    path.join(root, 'src/features/island/composables/useCursorDodge.ts'),
    'utf8'
  )
  for (const forbidden of [
    'options.showPackStrip',
    'options.activePulseBanner',
    'options.questionCapsulePrompt',
    'options.showQuickOcr',
    'options.showQuickCode',
    'options.chargeActive'
  ]) {
    assert.ok(!dodgeHookSrc.includes(forbidden), `useCursorDodge 不得再以被动状态 ${forbidden} 锁死避让`)
  }
  assert.ok(
    dodgeHookSrc.includes('Boolean(options.orcaQuickCardOpen)') &&
      dodgeHookSrc.includes('Boolean(options.dropZoneMorphActive)') &&
      dodgeHookSrc.includes('options.coalesceActive'),
    'useCursorDodge 必须仅对主动浮卡、投放舱拖拽与启动汇聚暂停避让'
  )

  // 稳态躲避期间即使打包副条显隐触发 geometryMoving，HRGN 必须停留在偏移位而不覆写原居中区
  const steadyRight = computeDodgedMovingEnvelope({
    stageWidth: 1500,
    stageHeight: 620,
    anchor: 'center',
    envWidth: 484,
    envHeight: 68,
    effectiveOffsetPx: 508,
    sliding: false,
    visualActive: true
  })
  assert.deepEqual(steadyRight, { x: 1016, y: 0, width: 484, height: 68, radius: 0 })

  const steadyLeft = computeDodgedMovingEnvelope({
    stageWidth: 1500,
    stageHeight: 620,
    anchor: 'center',
    envWidth: 484,
    envHeight: 68,
    effectiveOffsetPx: -508,
    sliding: false,
    visualActive: true
  })
  assert.deepEqual(steadyLeft, { x: 0, y: 0, width: 484, height: 68, radius: 0 })

  // 滑行过渡途中生成起止位并集包络，防止动画削边
  const slidingEnv = computeDodgedMovingEnvelope({
    stageWidth: 1500,
    stageHeight: 620,
    anchor: 'center',
    envWidth: 484,
    envHeight: 68,
    effectiveOffsetPx: 508,
    sliding: true,
    visualActive: true,
    envelopeBounds: { minOffsetPx: 0, maxOffsetPx: 508 }
  })
  assert.equal(slidingEnv.x, 508)
  assert.equal(slidingEnv.width, 992)
  assert.equal(slidingEnv.height, 68)

  const geomSrc = fs.readFileSync(
    path.join(root, 'src/features/island/composables/useIslandGeometry.ts'),
    'utf8'
  )
  assert.ok(
    geomSrc.includes('computeDodgedMovingEnvelope('),
    'useIslandGeometry 必须接入 computeDodgedMovingEnvelope 保护收起态躲避 HRGN'
  )
})

test('HBuilderX 云打包排队倒计时解析、毫秒前缀清洗与阶段切换回切', async () => {
  const {
    cleanRawLogLine,
    extractKeyLogSummary,
    parseCloudQueueFromLogLine,
    resolveQueueCountdown,
    calcTaskProgress,
    capsuleTaskText,
    resolvePackRemainText
  } = await loadTsModule('src/features/pack/packProgress.ts')

  const realLog =
    '17:01:29.200 项目 elder_gov_miniprogram [__UNI__B3370DE]的打包状态：  时间: 2026-12-28 16:58:50    类型: Android云端证书    队列中      [Output]目前云打包排队人数较多，当前打包任务位于队列第 90 位，预计 5 分钟内进入打包状态。'

  // 1. 完整剥净 .200 / .457 毫秒前缀并提取 [Output] 正文
  assert.equal(
    cleanRawLogLine(realLog),
    '目前云打包排队人数较多，当前打包任务位于队列第 90 位，预计 5 分钟内进入打包状态。'
  )
  assert.equal(
    cleanRawLogLine('[LOG] 09:05:03.457 项目 demo 正在编译资源'),
    '项目 demo 正在编译资源'
  )

  // 2. 多种 HBuilderX 预计时长与位次解析
  assert.deepEqual(parseCloudQueueFromLogLine(realLog), { position: 90, etaSec: 300 })
  assert.deepEqual(parseCloudQueueFromLogLine('队列中，预计 45 秒进入打包状态'), {
    position: null,
    etaSec: 45
  })
  assert.deepEqual(parseCloudQueueFromLogLine('排在第 12 位，预计 1 小时 15 分钟内进入打包状态'), {
    position: 12,
    etaSec: 4500
  })

  // 3. 排队期间严格按日志预计时间动态倒计时，无视历史 25 分钟总耗时（绝不瞎算成 21:27 / 16%）
  const t0 = 1_700_000_000_000
  const queuedTask = {
    stage: 'running',
    scriptId: 'builtin-local-pack',
    name: '本地联调云打包',
    env: 'local',
    kind: 'pack',
    message: '在等待',
    detail: '',
    startedAt: t0 - 213_000,
    elapsedMs: 213_000,
    estimateSec: 1500, // 历史异常 25 分钟总耗时
    apkPath: '',
    cancelable: true,
    queuePosition: 90,
    queueEtaSec: 300,
    queueEtaUpdatedAt: t0
  }

  assert.equal(
    capsuleTaskText(queuedTask, 213_000, t0 + 8_000, [realLog]),
    '排队 #90 · 约剩 04:52'
  )
  assert.equal(resolvePackRemainText(queuedTask, 213_000, t0 + 8_000, [realLog]), '约剩 04:52')
  const qProgress = calcTaskProgress(queuedTask, 213_000, t0 + 8_000, [realLog])
  assert.ok(qProgress !== null && Math.abs(qProgress - 8 / 300) < 0.001, `实际进度 ${qProgress}`)

  // 倒计时超过预计时间：显示「即将打包」
  assert.equal(
    capsuleTaskText(queuedTask, 520_000, t0 + 305_000, [realLog]),
    '排队 #90 · 即将打包'
  )

  // 小时+分钟格式：1:15:00
  const longQueueTask = {
    ...queuedTask,
    queuePosition: 180,
    queueEtaSec: 4500,
    queueEtaUpdatedAt: t0
  }
  assert.equal(capsuleTaskText(longQueueTask, 0, t0, []), '排队 #180 · 约剩 1:15:00')

  // 无日志 ETA 的排队态：仅显示已用时间，绝不拿历史 1500s 瞎算剩余 21 分钟
  const noEtaQueue = {
    ...queuedTask,
    queuePosition: null,
    queueEtaSec: null,
    queueEtaUpdatedAt: null
  }
  assert.equal(capsuleTaskText(noEtaQueue, 213_000, t0, []), '在等待 · 03:33')
  assert.equal(calcTaskProgress(noEtaQueue, 213_000, t0, []), null)

  // 日志摘要不残留 .200
  const summary = extractKeyLogSummary(queuedTask, [realLog])
  assert.ok(!summary.startsWith('.200'), `摘要不得残留毫秒前缀: ${summary}`)
  assert.ok(summary.includes('队列第 90 位'), `摘要应保留核心队列信息: ${summary}`)

  // 离开排队进入「在打包」后自动切回任务阶段估算
  const cloudTask = {
    ...queuedTask,
    message: '在打包',
    queuePosition: null,
    queueEtaSec: null,
    queueEtaUpdatedAt: null
  }
  assert.equal(resolveQueueCountdown(cloudTask, t0 + 8_000, [realLog]), null)
  assert.equal(capsuleTaskText(cloudTask, 213_000, t0 + 8_000, [realLog]), '在打包 · 约剩 21:27')
})

test('打包时展开与收起动画期间黑色 LOG 条零闪烁防推挤契约', () => {
  const stripSrc = fs.readFileSync(
    path.join(root, 'src/features/island/components/IslandPackStrip.tsx'),
    'utf8'
  )
  assert.ok(
    stripSrc.includes('if (expanded || collapsing) return null'),
    'IslandPackStrip 必须在 expanded || collapsing 时立即短路卸载，绕过 GsapPresence 退场延迟'
  )

  const entrySrc = fs.readFileSync(path.join(root, 'src/features/island/IslandEntry.tsx'), 'utf8')
  assert.ok(
    /<IslandPackStrip[\s\S]*?expanded=\{expanded\}[\s\S]*?collapsing=\{closingFromExpanded\}/.test(
      entrySrc
    ),
    'IslandEntry 必须向 IslandPackStrip 透传 expanded 与 collapsing'
  )

  const baseCss = fs.readFileSync(
    path.join(root, 'src/features/island/styles/island-base.css'),
    'utf8'
  )
  assert.ok(
    /\.island\.expanded\s+\.capsule-pack-strip,\s*\.island\.is-collapsing\s+\.capsule-pack-strip\s*\{\s*display:\s*none\s*!important;\s*\}/.test(
      baseCss
    ),
    'island-base.css 必须提供展开/收起态隐藏 .capsule-pack-strip 的 CSS 双重保险'
  )
})
