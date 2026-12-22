#!/usr/bin/env node
/**
 * 灵动岛核心交互架构与单浅色渲染契约校验（React 迁移版）
 *
 * 覆盖：
 * - 灵动岛主入口 + 胶囊栏 + 工具栏 + 导航轨 + 启动台 + 桌面文件页 + 右键菜单 + 投放舱 + Orca 卡片 + 审批/直答卡；
 * - 全部 12 个灵动岛 Hooks（useIslandLayout / Geometry / Interaction / Telemetry / EdgeProgress / OrcaAccounts / NotificationPulse / CursorDodge / ContextMenu / AppDragReorder / LivingMotion / Effects）；
 * - 纯 Tauri 桌面路径（无预览 prop、无 Web 文件拖拽 Mock、无流晶/墨融 WebGL 引擎）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const islandDir = path.join(root, 'src', 'features', 'island')

function readIsland(rel) {
  return fs.readFileSync(path.join(islandDir, rel), 'utf8')
}

test('灵动岛全部核心组件与 Hooks 文件齐全', () => {
  const requiredFiles = [
    'IslandEntry.tsx',
    'ApprovalPrompt.tsx',
    'CapsuleMorphGlyph.tsx',
    'capsuleLockMetrics.ts',
    'islandInteractionFsm.ts',
    'OrcaAccountRing.tsx',
    'OrcaActivityCard.tsx',
    'QuestionForm.tsx',
    'TelemetryCapsuleReadout.tsx',
    'weatherFormat.ts',
    'components/CapsuleEdgeProgress.tsx',
    'components/DesktopFilesTab.tsx',
    'components/IslandAppLauncher.tsx',
    'components/IslandCapsuleBar.tsx',
    'components/IslandContextMenu.tsx',
    'components/IslandDropZoneMorph.tsx',
    'components/IslandNavRail.tsx',
    'components/IslandPackStrip.tsx',
    'components/IslandToolbar.tsx',
    'components/MorphIconSwap.tsx',
    'components/OdometerText.tsx',
    'components/OrcaAccountCard.tsx',
    'components/OrcaQuickCard.tsx',
    'components/PeripheralBatteryChip.tsx',
    'components/WeatherBadge.tsx',
    'motion/CapsuleOrbitTrack.tsx',
    'motion/IslandParticles.tsx',
    'motion/LiquidSkin.tsx',
    'motion/useIslandEffects.ts',
    'composables/useAppDragReorder.ts',
    'composables/useCapsuleEdgeProgress.ts',
    'composables/useCapsuleTelemetry.ts',
    'composables/useCursorDodge.ts',
    'composables/useIslandContextMenu.ts',
    'composables/useIslandGeometry.ts',
    'composables/useIslandInteraction.ts',
    'composables/useIslandLayout.ts',
    'composables/useIslandLivingMotion.ts',
    'composables/useNotificationPulse.ts',
    'composables/useOrcaAccounts.ts',
    'styles/island-base.css',
    'styles/island-controls.css',
    'styles/island-variants.css',
    'styles/island-subcomponents.css'
  ]
  const missing = requiredFiles.filter((f) => !fs.existsSync(path.join(islandDir, f)))
  assert.deepEqual(missing, [], `灵动岛缺少以下文件: ${missing.join(', ')}`)
})

test('IslandEntry.tsx 保持单浅色标准变体与纯 Tauri 桌面路径', () => {
  const entry = readIsland('IslandEntry.tsx')
  assert.ok(entry.includes("const VARIANT: IslandVariant = 'standard'"), 'IslandEntry 应锁定 standard 浅色变体')
  assert.ok(entry.includes('useIslandLayout'), 'IslandEntry 应接入 useIslandLayout')
  assert.ok(entry.includes('useIslandGeometry'), 'IslandEntry 应接入 useIslandGeometry')
  assert.ok(entry.includes('useIslandInteraction'), 'IslandEntry 应接入 useIslandInteraction')
  assert.ok(entry.includes('useCursorDodge'), 'IslandEntry 应接入 useCursorDodge')
  assert.ok(entry.includes('useIslandLivingMotion'), 'IslandEntry 应接入 useIslandLivingMotion')
  assert.ok(entry.includes('NotificationsCenter'), 'IslandEntry 应挂载 NotificationsCenter 通知中心')
  assert.ok(!entry.includes('GlassLight'), 'IslandEntry 不应再挂载退场的 GlassLight')
  assert.ok(!entry.includes('useHubStore((s) => s.ocr)'), 'IslandEntry 不应整对象订阅 s.ocr')
  assert.ok(!entry.includes('useHubStore((s) => s.translation)'), 'IslandEntry 不应整对象订阅 s.translation')
  assert.ok(entry.includes('lazy(loadClipboardPopover)') && entry.includes('lazy(loadTranslationPanel)'), 'IslandEntry 应对展开态重型面板启用 React.lazy 懒加载')
  assert.ok(
    entry.includes('const blockingApproval = null'),
    'IslandEntry 应已解除旧版全岛霸屏审批模态遮罩'
  )
  assert.ok(!entry.includes('previewFeedback'), 'IslandEntry 不应保留 Web 预览 preview* props')
  assert.ok(!entry.includes('addBrowserLocalFiles'), 'IslandEntry 不应保留浏览器文件拖拽 Mock')
})

test('IslandCapsuleBar.tsx 保留日常生命感、锁宽遥测裁切、天气与邮件提醒且已移除系统仓', () => {
  const bar = readIsland('components/IslandCapsuleBar.tsx')
  assert.ok(bar.includes('fitTelemetryReadout'), '胶囊栏应接入 fitTelemetryReadout 整项裁切')
  assert.ok(bar.includes('planCollapsedCapsuleBudget'), '胶囊栏应接入 planCollapsedCapsuleBudget 三段式预算仲裁')
  assert.ok(
    bar.includes('capsule-zone-left') && bar.includes('capsule-zone-center') && bar.includes('capsule-zone-right'),
    '胶囊栏应采用左/中/右三段式 Flex 隔离结构'
  )
  assert.ok(bar.includes('living-receipt-timer'), '胶囊栏应保留瞬态回执底缘倒计时微线')
  assert.ok(bar.includes('WeatherBadge'), '胶囊栏应渲染今日天气徽标')
  assert.ok(bar.includes('living-inline-mail-btn'), '胶囊栏应渲染普通新邮件小图标提醒')
  assert.ok(bar.includes('onDismissQuickMailCode'), '胶囊栏应支持忽略验证码提示')
  assert.ok(bar.includes('onAcknowledgeOrdinaryMail'), '胶囊栏应支持点击消掉普通邮件提醒')
  assert.ok(
    !bar.includes('sb-bay') && !bar.includes('sb-ime') && !bar.includes('sb-bell') && !bar.includes('OrcaAccountRing'),
    '胶囊栏不应残留一体式系统舱或收起态 Orca 双账号环'
  )
  assert.ok(bar.includes('capsule-safe-frame') && bar.includes('capsule-scale-stage'), '胶囊栏应使用安全框与整体缩放舞台防止按钮挤出右耳翼')
  assert.ok(bar.includes('PeripheralBatteryStrip'), '胶囊栏应使用统一紧凑外设电量条 PeripheralBatteryStrip')
  assert.ok(bar.includes('!expanded && !hasLivingReceipt && showQuickOcr'), '瞬态回执态下不得渲染 quick-ocr 残留按钮')
  assert.ok(bar.includes('!expanded && !hasLivingReceipt && showQuickCode'), '瞬态回执态下不得渲染 quick-code 残留按钮')
  assert.ok(
    !bar.includes('living-inline-eq') && !bar.includes('showInlineAudioEqualizer') && !bar.includes('onToggleAudioMute'),
    '收起态胶囊栏应彻底移除音乐播放声波图标及其回调'
  )
  assert.ok(bar.includes('edge-theme-light'), '胶囊栏应统一使用 edge-theme-light 浅色轮廓')
  assert.ok(!bar.includes('mecha-badge') && !bar.includes('pixel-hp'), '胶囊栏不应保留旧特种主题徽章')

  const controlsCss = readIsland('styles/island-controls.css')
  assert.ok(
    !/\.island\s+\.capsule\s*\{[^}]*width:\s*calc\(100%\s*\/\s*var\(--capsule-scale/.test(controlsCss),
    'island-controls.css 中 .island .capsule 不得强占 100%/scale 挤出同级按钮到右耳翼'
  )
  const subCss = readIsland('styles/island-subcomponents.css')
  assert.ok(!subCss.includes('living-inline-eq'), 'island-subcomponents.css 不得残留收起态音乐声波样式')

  const telComp = readIsland('TelemetryCapsuleReadout.tsx')
  assert.ok(!telComp.includes('domVisibleCap'), 'TelemetryCapsuleReadout 不得再通过 domVisibleCap 静默隐藏已启用指标')

  const notifCenter = fs.readFileSync(path.join(root, 'src', 'features', 'notifications', 'NotificationsCenter.tsx'), 'utf8')
  const notifStore = fs.readFileSync(path.join(root, 'src', 'features', 'notifications', 'notificationsStore.ts'), 'utf8')
  const desktopTs = fs.readFileSync(path.join(root, 'src', 'lib', 'desktop', 'desktop.ts'), 'utf8')
  assert.ok(
    notifCenter.includes('onPointerDown={(e) => e.stopPropagation()}') && notifCenter.includes('e.stopPropagation()'),
    '通知清除按钮必须阻断 pointerdown 与 click 冒泡'
  )
  assert.ok(
    desktopTs.includes("invokeHost<NotificationsSnapshot>('dismiss_notification', { id })") &&
      desktopTs.includes("invokeHost<NotificationsSnapshot>('clear_notifications')"),
    'desktop.ts 通知清除接口应匹配 Rust 参数并接收权威快照返回值'
  )
  assert.ok(
    notifStore.includes('if (snapshot) applySnapshot(snapshot)'),
    'notificationsStore.ts 清除后应直接应用后端返回的权威快照'
  )
})

test('IslandToolbar.tsx 与 IslandNavRail.tsx 保持 dock/dual/rail 三导航形态与零跳动预算', () => {
  const toolbar = readIsland('components/IslandToolbar.tsx')
  const rail = readIsland('components/IslandNavRail.tsx')
  assert.ok(toolbar.includes('bindChromeEl') && toolbar.includes('bindModeNavEl'), 'IslandToolbar 应保留带源绑定器回调')
  assert.ok(rail.includes('bindModeNavEl'), 'IslandNavRail 应保留模式导航绑定回调')
  assert.ok(fs.existsSync(path.join(islandDir, 'modeNavBudget.ts')), 'modeNavBudget.ts 应存在')
  assert.ok(fs.existsSync(path.join(islandDir, 'notchPath.ts')), 'notchPath.ts 应存在')
  assert.ok(
    fs.existsSync(path.join(root, 'src', 'features', 'notifications', 'NotificationsCenter.tsx')),
    'NotificationsCenter.tsx 应存在'
  )
  const layout = readIsland('composables/useIslandLayout.ts')
  const sectionOrder = [...layout.matchAll(/\{\s*value:\s*'([^']+)'/g)].map((m) => m[1])
  assert.deepEqual(
    sectionOrder,
    ['applications', 'notifications', 'clipboard', 'translation', 'files', 'audio', 'pack', 'routing', 'sticky'],
    '展开态顶栏必须固定 9 格顺序且第 2 格为 notifications、第 9 格保留 sticky'
  )
  const budget = readIsland('modeNavBudget.ts')
  assert.ok(/NAV_SECTION_COUNT\s*=\s*9/.test(budget), 'modeNavBudget.ts 中 NAV_SECTION_COUNT 应为 9')
  assert.ok(!toolbar.includes('::after'), '导航按钮不应定义 ::after Tooltip 气泡')
  assert.ok(toolbar.includes('notificationsHasDot'), 'IslandToolbar 应支持通知图标右上角小红点')
})

test('文件投递态撑满顶壳高度并支持同心圆角与均匀内边距', () => {
  const baseCss = readIsland('styles/island-base.css')
  const morphTsx = readIsland('components/IslandDropZoneMorph.tsx')
  assert.ok(
    /\.island\.is-drop-zone-active\s*>\s*\.island-top-shell\s*\{[^}]*height:\s*100%/.test(baseCss),
    'island-base.css 应确保投递态下 .island-top-shell 撑满 height: 100%'
  )
  assert.ok(
    /\.island\s+\.island-top-shell\.is-drop-zone-active\s*>\s*\.island-chrome\s*\{[^}]*position:\s*absolute/.test(baseCss),
    'island-base.css 应在投递态下将隐藏工具栏 .island-chrome 脱离文档流'
  )
  assert.ok(morphTsx.includes('insetPx'), 'IslandDropZoneMorph 应支持 insetPx 均匀内边距透传')
  assert.ok(morphTsx.includes('frameRadiusPx'), 'IslandDropZoneMorph 应支持 frameRadiusPx 同心圆角透传')
})

test('日常微粒默认判真严格 === true，休眠守卫就位且不门控开机汇聚动画', () => {
  const entry = readIsland('IslandEntry.tsx')
  const layout = readIsland('composables/useIslandLayout.ts')
  const layer = readIsland('components/IslandParticleLayer.tsx')

  assert.ok(!entry.includes('particleEffects !== false'), 'IslandEntry.tsx 不得残留 particleEffects !== false')
  assert.ok(!layout.includes('particleEffects !== false'), 'useIslandLayout.ts 不得残留 particleEffects !== false')

  const strictEntryChecks = entry.match(/islandAppearance\.particleEffects === true/g) ?? []
  assert.equal(strictEntryChecks.length, 4, 'IslandEntry.tsx 全部 4 处日常微粒判真必须使用 === true')
  assert.ok(
    layout.includes('if (appearance.particleEffects === true)'),
    'useIslandLayout.ts 切页初始位移必须按 particleEffects === true 切换'
  )

  // 开机纳米聚合动画路径不得读取日常微粒开关
  const coalesceStart = entry.indexOf('const startNanoCoalesce = useCallback(')
  const coalesceEnd = entry.indexOf('const previewTimersRef = useRef', coalesceStart)
  assert.ok(coalesceStart >= 0 && coalesceEnd > coalesceStart, '应定位到 IslandEntry.tsx 开机汇聚逻辑段')
  const coalesceBlock = entry.slice(coalesceStart, coalesceEnd)
  assert.ok(
    !coalesceBlock.includes('particleEffects'),
    'startNanoCoalesce / take_pending_startup_coalesce 不得受 particleEffects 门控'
  )

  // 关闭态下事件订阅与 ResizeObserver 均须受 effectiveEnabled 守卫
  assert.ok(
    layer.includes('if (!engineRef.current || !effectiveEnabledRef.current) return'),
    'IslandParticleLayer subscribeIslandParticles 必须守卫 effectiveEnabledRef'
  )
  assert.ok(
    /if\s*\(!effectiveEnabled\)\s*\{\s*liveStageRef\.current\s*=\s*null\s*return\s*\}/.test(layer),
    'IslandParticleLayer ResizeObserver 必须在关闭态直接跳过挂载'
  )
})

test('方案 A 双重交互状态机与收起态防误弹契约就位', () => {
  const entry = readIsland('IslandEntry.tsx')
  const interaction = readIsland('composables/useIslandInteraction.ts')
  const bar = readIsland('components/IslandCapsuleBar.tsx')
  const toolbar = readIsland('components/IslandToolbar.tsx')
  const rail = readIsland('components/IslandNavRail.tsx')

  assert.ok(interaction.includes("from '../islandInteractionFsm'"), 'useIslandInteraction 应接入 islandInteractionFsm')
  assert.ok(!interaction.includes('tabHoverTimer'), 'useIslandInteraction 应移除 tabHoverTimer 自动切页定时器')
  assert.ok(interaction.includes('suppressHoverAfterQuickAction'), 'useIslandInteraction 应导出禁重弹护盾入口')
  assert.ok(interaction.includes('showQuickCode: boolean'), 'useIslandInteraction Options 应显式接收 showQuickCode')
  assert.ok(interaction.includes('handleNonMousePointerCapture'), 'useIslandInteraction 应捕获阶段记录触控/笔指针事件')

  assert.ok(
    /key="quick-code"[\s\S]*?onPointerEnter=\{\(e\) => onQuickActionHoverEnter\?\.\(e\)\}[\s\S]*?onPointerLeave=\{\(e\) => onQuickActionHoverLeave\?\.\(e\)\}/.test(bar),
    'IslandCapsuleBar quick-code 容器必须补齐悬停保护'
  )
  for (const cls of [
    'living-inline-wechat-btn',
    'living-inline-mail-btn',
    'living-inline-orca-btn',
    'living-site-chip',
    'living-vol-track'
  ]) {
    assert.ok(
      bar.includes(cls) && bar.includes('onQuickActionHoverEnter'),
      `IslandCapsuleBar 必须为 ${cls} 接入快捷动作悬停保护`
    )
  }

  assert.ok(!toolbar.includes('onTabHoverEnter?.('), 'IslandToolbar 不得悬停自动切页')
  assert.ok(!rail.includes('onTabHoverEnter?.('), 'IslandNavRail 不得悬停自动切页')
  assert.ok(entry.includes('showQuickCode: capsule.showQuickCode'), 'IslandEntry 应向 useIslandInteraction 透传 showQuickCode')
  assert.ok(entry.includes('onPointerDownCapture={(e) => interaction.recordPointer(e.nativeEvent)}'), 'IslandEntry 应在捕获阶段记录指针硬件类型')
  assert.ok(entry.includes('onQuickActionHoverEnter={interaction.onQuickActionHoverEnter}'), 'IslandEntry 应透传 onQuickActionHoverEnter')
})

test('UI 细节精修 14 项关键底座与光学契约回归', () => {
  const readSrc = (rel) => fs.readFileSync(path.join(root, 'src', rel), 'utf8')

  const pagedStrip = readSrc('components/PagedStrip.tsx')
  assert.ok(
    !/observe\s*\(\s*document\.body/.test(pagedStrip) && !pagedStrip.includes('subtree: true'),
    'PagedStrip 不得再挂 document.body 全局 MutationObserver'
  )

  const gsapPresence = readSrc('components/GsapPresence.tsx')
  assert.ok(gsapPresence.includes("ease: 'power3.out'"), 'GsapPresence 退场应统一使用 power3.out')
  assert.ok(!gsapPresence.includes("ease: 'power2.in'"), 'GsapPresence 不得残留 power2.in 黏滞退场')

  const glassLens = readSrc('components/liquid-glass/GlassLens.tsx')
  assert.ok(glassLens.includes('190ms var(--ease-out)'), 'GlassLens 滑移时长应升级至 190ms var(--ease-out)')

  const tokensCss = readSrc('styles/tokens.css')
  const motionPresets = readSrc('lib/motionPresets.ts')
  const themeMotion = readSrc('lib/themeMotion.ts')
  const acrylicCss = readSrc('styles/acrylic-theme.css')
  assert.ok(tokensCss.includes('--btn-press-transform: scale(0.97)'), 'tokens.css 按压比例应统一为 0.97')
  assert.ok(tokensCss.includes('--danger-solid:'), 'tokens.css 应定义 --danger-solid')
  assert.ok(motionPresets.includes('buttonTap: { scale: 0.97 }'), 'motionPresets.ts buttonTap 应为 0.97')
  assert.ok(themeMotion.includes('buttonTap: { scale: 0.97 }'), 'themeMotion.ts buttonTap 应同步为 0.97')
  assert.ok(acrylicCss.includes('cubic-bezier(0.23, 1, 0.32, 1)'), 'acrylic-theme.css --ease-out 应与石墨主题同步')

  const odometer = readSrc('features/island/components/OdometerText.tsx')
  assert.ok(!odometer.includes('setRenderedOffsets'), 'OdometerText 不得在 rAF 内调用 React setState')

  const morphSwap = readSrc('features/island/components/MorphIconSwap.tsx')
  assert.ok(!morphSwap.includes('#2563eb'), 'MorphIconSwap 不得残留旧蓝 #2563eb fallback')

  const periphChip = readSrc('features/island/components/PeripheralBatteryChip.tsx')
  assert.ok(!periphChip.includes('⚡'), 'PeripheralBatteryChip 不得残留 emoji 闪电')

  const audioCss = readSrc('features/audio/audio.css')
  assert.ok(!audioCss.includes('.volume-slider'), 'audio.css 应已清理零引用 .volume-slider 死样式')
})
