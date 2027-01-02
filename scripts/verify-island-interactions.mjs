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
    'components/PeripheralBatteryChip.tsx',
    'components/WeatherBadge.tsx',
    'motion/IslandParticles.tsx',
    'motion/LiquidSkin.tsx',
    'motion/useIslandEffects.ts',
    'composables/useAppDragReorder.ts',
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
  assert.ok(!entry.includes('OrcaQuickCard') && !entry.includes('setOrcaQuickCardOpen'), 'IslandEntry must not mount QuickCard')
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
  assert.ok(bar.includes('WeatherBadge'), '胶囊栏应渲染今日天气徽标')
  assert.ok(bar.includes('living-inline-mail-btn'), '胶囊栏应渲染普通新邮件小图标提醒')
  assert.ok(bar.includes('onDismissQuickMailCode'), '胶囊栏应支持忽略验证码提示')
  assert.ok(bar.includes('onAcknowledgeOrdinaryMail'), '胶囊栏应支持点击消掉普通邮件提醒')
  assert.ok(
    !bar.includes('sb-bay') && !bar.includes('sb-ime') && !bar.includes('sb-bell') && !bar.includes('OrcaAccountRing'),
    '胶囊栏不应残留一体式系统舱或收起态 Orca 双账号环'
  )
  assert.ok(bar.includes('showInlineOrcaBot'), 'collapsed capsule keeps Orca icon')
  assert.ok(bar.includes('onFocusOrcaFromBadge') && bar.includes('onActivate={onFocusOrcaFromBadge}'), 'Orca icon focuses Orca directly')
  assert.ok(!bar.includes('OrcaQuickCard') && !bar.includes('setOrcaQuickCardOpen'), 'capsule no longer mounts QuickCard')
  assert.ok(bar.includes('capsule-safe-frame') && bar.includes('capsule-scale-stage'), '胶囊栏应使用安全框与整体缩放舞台防止按钮挤出右耳翼')
  assert.ok(bar.includes('PeripheralBatteryStrip'), '胶囊栏应使用统一紧凑外设电量条 PeripheralBatteryStrip')
  assert.ok(bar.includes('!expanded && !hasLivingReceipt && showQuickOcr'), '瞬态回执态下不得渲染 quick-ocr 残留按钮')
  assert.ok(bar.includes('!expanded && !hasLivingReceipt && showQuickCode'), '瞬态回执态下不得渲染 quick-code 残留按钮')
  assert.ok(
    !bar.includes('living-inline-eq') && !bar.includes('showInlineAudioEqualizer') && !bar.includes('onToggleAudioMute'),
    '收起态胶囊栏应彻底移除音乐播放声波图标及其回调'
  )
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
    notifCenter.includes('QuietMoreMenu') && notifCenter.includes('e.stopPropagation()'),
    '通知行内更多菜单与主动作必须阻断 click 冒泡'
  )
  assert.ok(
    desktopTs.includes("invokeHost<NotificationsSnapshot>('dismiss_notification', { id })") &&
      desktopTs.includes("invokeHost<NotificationsSnapshot>('clear_notifications')"),
    'desktop.ts 通知清除接口应匹配 Rust 参数并接收权威快照返回值'
  )
  assert.ok(
    notifStore.includes('applySnapshot(snapshot)') && notifStore.includes('snapshot.lastSyncWarning'),
    'notificationsStore.ts 清除后应直接应用权威快照并在系统未同步移除时诚实提示'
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
    ['applications', 'notifications', 'clipboard', 'translation', 'audio', 'pack', 'routing', 'sticky', 'expenses'],
    '展开态顶栏必须固定 9 格顺序且第 2 格为 notifications、第 8 格保留 sticky、第 9 格为 expenses（文件中转已并入应用三页签）'
  )
  const budget = readIsland('modeNavBudget.ts')
  assert.ok(/NAV_SECTION_COUNT\s*=\s*9/.test(budget), 'modeNavBudget.ts 中 NAV_SECTION_COUNT 应为 9')
  assert.ok(
    toolbar.includes('justify-between') && toolbar.includes('d-item more-slot') && !toolbar.includes('d-item more-slot ml-auto') && !toolbar.includes('w-[40px]') && !toolbar.includes('GlassLens'),
    '9+1 顶栏为纯图标均匀分布导航：drow 使用 justify-between、more-slot 移除 ml-auto、不再按 40px 等宽切格、不挂滑动胶囊'
  )
  const navCss = readIsland('styles/island-controls.css')
  assert.match(
    navCss,
    /\.island \.drow \.d-item \{[^}]*flex:\s*0 1 auto;[^}]*width:\s*34px;[^}]*min-width:\s*24px;[^}]*height:\s*32px;/s,
    '顶栏导航按钮基准 34px x 32px（原型 A），必须可收缩且下限 24px：75% 缩放极简胶囊 chrome 仅 344px < 10×34+9×2+2=360px'
  )
  assert.ok(
    fs.existsSync(path.join(root, 'scripts', 'lib', 'uiProbeNavFit.mjs')),
    '必须保留 navfit 真浏览器探针（75%–125% × notch/floating × 满载/极简 顶栏零溢出）'
  )
  assert.match(
    navCss,
    /\.island \.drow \.d-dot \{[^}]*width:\s*4px;[^}]*height:\s*4px;/s,
    '当前分类必须以 4px 圆点（真实元素 .d-dot）标记'
  )
  assert.ok(toolbar.includes('className="d-dot"'), '当前分类圆点必须是真实 span，而非伪元素')
  assert.ok(!toolbar.includes('PressButton') && !toolbar.includes('useGsapPress'), '顶栏导航按钮禁止挂载 PressButton/useGsapPress 防止 14px SVG 切页抖动')
  assert.ok(!toolbar.includes('useIslandPageStatusStore'), 'IslandToolbar 禁止订阅未使用的 useIslandPageStatusStore')
  assert.ok(!toolbar.includes('::after'), '导航按钮不应定义 ::after Tooltip 气泡')
  assert.ok(toolbar.includes('notificationsHasDot'), 'IslandToolbar 应支持通知图标右上角小红点')
  assert.ok(
    fs.existsSync(path.join(root, 'src', 'features', 'expenses', 'ExpensesPanel.tsx')) &&
      fs.existsSync(path.join(root, 'src', 'features', 'expenses', 'expenseAnalytics.ts')),
    'ExpensesPanel.tsx 与 expenseAnalytics.ts 应存在'
  )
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

test('日常微粒已彻底下线，开机汇聚独立保留；微信/邮件迁入通知页；灵动生命感不撑宽；短语零抖动', () => {
  const entry = readIsland('IslandEntry.tsx')
  const layout = readIsland('composables/useIslandLayout.ts')
  const notifCenter = fs.readFileSync(path.join(root, 'src', 'features', 'notifications', 'NotificationsCenter.tsx'), 'utf8')
  const clipboard = fs.readFileSync(path.join(root, 'src', 'features', 'clipboard', 'ClipboardPopover.tsx'), 'utf8')

  // 需求 1：微信与邮件迁入通知中心，顶栏分类行下方无 attention-strip / MailNotices 覆盖层
  assert.ok(!entry.includes('attention-strip'), 'IslandEntry.tsx 不得再在分类行下方渲染 attention-strip')
  assert.ok(!entry.includes('<MailNotices'), 'IslandEntry.tsx 不得再挂载独立 MailNotices 覆盖层')
  assert.ok(!layout.includes('activeAttentionHeight'), 'useIslandLayout.ts 不得再随微信提醒撑高展开面板')
  assert.ok(
    notifCenter.includes("tab === 'messages'") &&
      notifCenter.includes('微信与邮件') &&
      notifCenter.includes('clear_wechat_attention') &&
      notifCenter.includes('set_wechat_enabled') &&
      notifCenter.includes("invokeHost('mail_action'"),
    'NotificationsCenter.tsx 必须整合微信提醒与邮件/验证码管理分段'
  )

  // 需求 4：日常微粒层移除 + 开机汇聚保留 + 灵动生命感不静态预留 125px 空槽
  assert.ok(!fs.existsSync(path.join(islandDir, 'components', 'IslandParticleLayer.tsx')), 'IslandParticleLayer.tsx 必须已移除')
  assert.ok(!entry.includes('IslandParticleLayer'), 'IslandEntry.tsx 不得再挂载 IslandParticleLayer')
  assert.ok(!entry.includes('particleEffects'), 'IslandEntry.tsx 不得再引用日常微粒开关 particleEffects')
  assert.ok(!layout.includes('particleEffects'), 'useIslandLayout.ts 不得再引用日常微粒开关 particleEffects')
  assert.ok(entry.includes('startNanoCoalesce') && entry.includes('coalesceCanvasRef'), 'IslandEntry.tsx 必须完整保留开机汇聚动画')
  assert.ok(
    layout.includes('reserveSiteChip: false') && layout.includes('reserveOrcaBot: false'),
    'useIslandLayout.ts 不得因 livingMotion 静态预留 125px 空白槽位撑宽灵动岛'
  )

  // 需求 5：剪贴板常用短语列表项统一接入 .dhl-row-flat 固定底边框宽度，消除悬停 +2px 抖动
  const uiPrimitivesCss = fs.readFileSync(path.join(root, 'src', 'styles', 'ui-primitives.css'), 'utf8')
  const snippetRowMatch = clipboard.match(/const (?:isActive|isKbdFocus) = (?:kbdNavActive && )?index === snippetActiveIndex[\s\S]{0,1200}/)
  assert.ok(snippetRowMatch, '应定位到常用短语列表项 className')
  assert.ok(
    snippetRowMatch[0].includes('dhl-row-flat') &&
      /\.dhl-row-flat\s*\{[^}]*border-width:\s*0\s+0\s+1px\s+0/.test(uiPrimitivesCss),
    '常用短语列表项必须使用 .dhl-row-flat 并在 ui-primitives.css 固定 border-width: 0 0 1px 0 以实现 0px 抖动'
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
    'living-vol-track'
  ]) {
    assert.ok(
      bar.includes(cls) && bar.includes('onQuickActionHoverEnter'),
      `IslandCapsuleBar 必须为 ${cls} 接入快捷动作悬停保护`
    )
  }

  // 确认收起态灵动岛已彻底移除「当前网站 + 使用出口」胶囊渲染与 6s 轮询
  const livingHookSrc = readIsland('composables/useIslandLivingMotion.ts')
  assert.ok(!bar.includes('living-site-chip'), 'IslandCapsuleBar 不得再渲染 living-site-chip')
  assert.ok(!bar.includes('activeSiteExit'), 'IslandCapsuleBar 不得再引用 activeSiteExit')
  assert.ok(!bar.includes('showSiteExitChip'), 'IslandCapsuleBar 不得再引用 showSiteExitChip')
  assert.ok(!entry.includes('activeSiteExit'), 'IslandEntry 不得再维护 activeSiteExit')
  assert.ok(!livingHookSrc.includes('flclash_get_active_site_context'), 'useIslandLivingMotion 不得再轮询 flclash_get_active_site_context')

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
  assert.ok(
    glassLens.includes('var(--seg-dur, 190ms) var(--ease-out)'),
    'GlassLens 滑移时长应接入 --seg-dur（默认 190ms）与 var(--ease-out)'
  )

  const tokensCss = readSrc('styles/tokens.css')
  const motionPresets = readSrc('lib/motionPresets.ts')
  const themeMotion = readSrc('lib/themeMotion.ts')
  assert.ok(tokensCss.includes('--btn-press-transform: scale(0.97)'), 'tokens.css 按压比例应统一为 0.97')
  assert.ok(tokensCss.includes('--danger-solid:'), 'tokens.css 应定义 --danger-solid')
  assert.ok(motionPresets.includes('buttonTap: { scale: 0.97 }'), 'motionPresets.ts buttonTap 应为 0.97')
  assert.ok(themeMotion.includes('buttonTap: { scale: 0.97 }'), 'themeMotion.ts buttonTap 应同步为 0.97')

  const odometer = readSrc('features/island/components/OdometerText.tsx')
  assert.ok(!odometer.includes('setRenderedOffsets'), 'OdometerText 不得在 rAF 内调用 React setState')

  const morphSwap = readSrc('features/island/components/MorphIconSwap.tsx')
  assert.ok(!morphSwap.includes('#2563eb'), 'MorphIconSwap 不得残留旧蓝 #2563eb fallback')

  const periphChip = readSrc('features/island/components/PeripheralBatteryChip.tsx')
  assert.ok(!periphChip.includes('⚡'), 'PeripheralBatteryChip 不得残留 emoji 闪电')

  const audioCss = readSrc('features/audio/audio.css')
  assert.ok(!audioCss.includes('.volume-slider'), 'audio.css 应已清理零引用 .volume-slider 死样式')
})

test('分流流量统计环形图、高速下载阈值展示与收起态 0px 锁宽兼容回归', async () => {
  const ts = (await import('typescript')).default
  const cache = new Map()
  const resolveLocal = (fromFile, spec) => {
    const base = spec.startsWith('@/')
      ? path.join(root, 'src', spec.slice(2))
      : spec.startsWith('.')
        ? path.resolve(path.dirname(fromFile), spec)
        : null
    if (!base) return null
    for (const cand of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand
    }
    return null
  }
  const toDataUrl = (fullPath) => {
    if (cache.has(fullPath)) return cache.get(fullPath)
    const { outputText } = ts.transpileModule(fs.readFileSync(fullPath, 'utf8'), {
      fileName: fullPath,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
    })
    const rewritten = outputText.replace(
      /((?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"])([^'"]+)(['"])/g,
      (m, p, spec, s) => {
        const target = resolveLocal(fullPath, spec)
        return target ? `${p}${toDataUrl(target)}${s}` : m
      }
    )
    const url = `data:text/javascript;base64,${Buffer.from(rewritten, 'utf8').toString('base64')}`
    cache.set(fullPath, url)
    return url
  }

  const chartMod = await import(toDataUrl(path.join(root, 'src', 'features', 'routing', 'trafficChart.ts')))
  const typesMod = await import(toDataUrl(path.join(root, 'src', 'features', 'routing', 'types.ts')))
  const lockMod = await import(toDataUrl(path.join(root, 'src', 'features', 'island', 'capsuleLockMetrics.ts')))
  const telMod = await import(toDataUrl(path.join(root, 'src', 'features', 'island', 'telemetryReadout.ts')))

  // 1. 环形图切分、石墨单色阶梯、DIRECT 语义绿 / REJECT 语义红、>5 项汇总「其他」
  const sampleTraffic = {
    schemaVersion: 1,
    recording: true,
    bytesSupported: true,
    sampleCount: 10,
    totalUploadBytes: 1000,
    totalDownloadBytes: 9000,
    totalBytes: 10000,
    totalConnections: 42,
    scopeNote: '',
    outlets: [
      { target: 'ProxyA', uploadBytes: 400, downloadBytes: 3600, totalBytes: 4000, sharePercent: 40, connectionCount: 10, topDomains: ['a.com'], topApps: ['chrome.exe'] },
      { target: 'DIRECT', uploadBytes: 300, downloadBytes: 2700, totalBytes: 3000, sharePercent: 30, connectionCount: 12, topDomains: ['b.cn'], topApps: ['WeChat.exe'] },
      { target: 'REJECT', uploadBytes: 100, downloadBytes: 900, totalBytes: 1000, sharePercent: 10, connectionCount: 4, topDomains: [], topApps: [] },
      { target: 'ProxyB', uploadBytes: 100, downloadBytes: 700, totalBytes: 800, sharePercent: 8, connectionCount: 6, topDomains: [], topApps: [] },
      { target: 'ProxyC', uploadBytes: 50, downloadBytes: 550, totalBytes: 600, sharePercent: 6, connectionCount: 5, topDomains: [], topApps: [] },
      { target: 'ProxyD', uploadBytes: 30, downloadBytes: 370, totalBytes: 400, sharePercent: 4, connectionCount: 3, topDomains: [], topApps: [] },
      { target: 'ProxyE', uploadBytes: 20, downloadBytes: 180, totalBytes: 200, sharePercent: 2, connectionCount: 2, topDomains: [], topApps: [] }
    ],
    topDomains: [
      { domain: 'github.com', target: 'ProxyA', matchedRule: 'DomainSuffix', uploadBytes: 100, downloadBytes: 2900, totalBytes: 3000, connectionCount: 5, processes: ['chrome.exe'] },
      { domain: 'qq.com', target: 'DIRECT', matchedRule: 'GeoSite', uploadBytes: 50, downloadBytes: 950, totalBytes: 1000, connectionCount: 3, processes: ['WeChat.exe'] }
    ],
    topApps: [
      { processName: 'steam.exe', target: 'DIRECT', uploadBytes: 100, downloadBytes: 5900, totalBytes: 6000, connectionCount: 8, topDomains: ['steampowered.com'] },
      { processName: 'Code.exe', target: 'ProxyA', uploadBytes: 200, downloadBytes: 800, totalBytes: 1000, connectionCount: 4, topDomains: ['github.com'] }
    ],
    topRules: []
  }

  const outletModel = chartMod.buildTrafficDonutModel(sampleTraffic, 'outlets', { radius: 50, maxSlices: 5 })
  assert.equal(outletModel.slices.length, 6, '超过 5 项时应生成 5 个 Top 弧段 + 1 个「其他」弧段')
  assert.equal(outletModel.slices[0].color, chartMod.GRAPHITE_CHART_PALETTE[0], '非直连第一出口应使用极简石墨主色')
  assert.equal(outletModel.slices[1].color, chartMod.DIRECT_SLICE_COLOR, 'DIRECT 出口应保留语义绿')
  assert.equal(outletModel.slices[2].color, chartMod.REJECT_SLICE_COLOR, 'REJECT 出口应保留语义红')
  assert.equal(outletModel.slices[5].isOther, true, '第 6 弧段应汇总其余项为「其他」')
  const totalShare = outletModel.slices.reduce((acc, s) => acc + s.sharePercent, 0)
  assert.ok(Math.abs(totalShare - 100) <= 0.5, `总占比应守恒接近 100%，实际 ${totalShare}`)
  assert.equal(outletModel.legend[6].sliceKey, outletModel.slices[5].key, '尾部图例应联动指向「其他」弧段')

  const domainModel = chartMod.buildTrafficDonutModel(sampleTraffic, 'domains')
  assert.equal(domainModel.slices.length, 2)
  assert.equal(domainModel.legend[1].isDirect, true)

  const appModel = chartMod.buildTrafficDonutModel(sampleTraffic, 'apps')
  assert.equal(appModel.legend[0].label, 'Steam')
  assert.equal(appModel.legend[1].label, 'VS Code')

  const emptyModel = chartMod.buildTrafficDonutModel({ ...sampleTraffic, outlets: [], topDomains: [], topApps: [] }, 'outlets')
  assert.equal(emptyModel.slices.length, 0)

  // 2. 高速下载阈值与友好名称格式化
  const mb = 1024 * 1024
  assert.equal(typesMod.HIGH_SPEED_DOWNLOAD_THRESHOLD_BPS, 2 * mb)
  assert.equal(typesMod.formatFriendlyAppName('WeChat.exe'), '微信')
  assert.equal(typesMod.formatFriendlyAppName('C:\\Apps\\CustomTool.EXE'), 'CustomTool')
  const filtered = chartMod.filterHighSpeedDownloads([
    { processName: 'chrome.exe', displayName: 'Chrome', downloadBytesPerSec: 3.2 * mb, uploadBytesPerSec: 0, exitTarget: 'ProxyA', connectionCount: 2 },
    { processName: 'Code.exe', displayName: 'VS Code', downloadBytesPerSec: 1.5 * mb, uploadBytesPerSec: 0, exitTarget: 'DIRECT', connectionCount: 1 },
    { processName: 'steam.exe', displayName: 'Steam', downloadBytesPerSec: 14.6 * mb, uploadBytesPerSec: 0, exitTarget: 'DIRECT', connectionCount: 4 }
  ])
  assert.deepEqual(filtered.map((a) => a.displayName), ['Steam', 'Chrome'])
  const chip = chartMod.formatCollapsedDownloadChip(filtered)
  assert.ok(chip && chip.appName === 'Steam' && chip.speedText === '14.6M/s' && chip.tooltip.includes('直连'))

  // 3. 收起态 75%-125% 全缩放档 0px 锁宽与零溢出兼容
  const baseCfg = {
    shape: 'notch',
    hasWeather: true,
    hasClock: true,
    telemetryEnabled: true,
    telemetryNet: true,
    telemetryCpu: true,
    telemetryGpu: true,
    telemetryMemory: true,
    telemetryStyle: 'bar',
    reserveSiteChip: true,
    reserveOrcaBot: true,
    reserveWechat: true,
    reserveMail: true,
    peripheralSlotCount: 2
  }
  const sampleSegments = [
    { prefix: '↓', value: '14.6M/s', accent: true, metric: 'net', percent: null },
    { prefix: 'CPU', value: '24%', accent: false, metric: 'cpu', percent: 24 },
    { prefix: 'GPU', value: '12%', accent: false, metric: 'gpu', percent: 12 },
    { prefix: 'RAM', value: '58%', accent: false, metric: 'memory', percent: 58 }
  ]
  for (const pct of [75, 85, 100, 110, 115, 120, 125]) {
    const scale = pct / 100
    const locked = lockMod.capsuleLockedWidth('standard', scale, 0, 1920, baseCfg)
    assert.equal(
      lockMod.capsuleLockedWidth('standard', scale, 0, 1920, { ...baseCfg }),
      locked,
      `${pct}% 缩放锁宽必须保持 0px 变化`
    )
    const logicalWidth = locked / scale
    const plan = telMod.planCollapsedCapsuleBudget({
      capsuleWidth: logicalWidth,
      shape: 'notch',
      variant: 'standard',
      styleMode: 'bar',
      segments: sampleSegments,
      hasWeather: true,
      hasClock: true,
      hasWechat: true,
      hasMail: true,
      hasOrcaBot: true,
      hasSiteChip: true,
      hasDownloadChip: true,
      peripheralChargingFlags: [false, false]
    })
    assert.equal(plan.showDownloadChip, true, `${pct}% 缩放标准预留槽位应展示高速下载芯片`)
    assert.equal(plan.visibleTelemetryCount, 4, `${pct}% 缩放 4 项遥测应全量保留`)
    assert.ok(plan.remainingGapPx >= 0, `${pct}% 缩放剩余空间不得为负: ${plan.remainingGapPx}`)

    // 未预留站点芯片槽位时，依然必须保证零溢出碰撞
    const tightLocked = lockMod.capsuleLockedWidth('standard', scale, 0, 1920, { ...baseCfg, reserveSiteChip: false })
    const tightPlan = telMod.planCollapsedCapsuleBudget({
      capsuleWidth: tightLocked / scale,
      shape: 'notch',
      variant: 'standard',
      styleMode: 'bar',
      segments: sampleSegments,
      hasWeather: true,
      hasClock: true,
      hasDownloadChip: true,
      peripheralChargingFlags: [false, false]
    })
    assert.ok(tightPlan.remainingGapPx >= 0, `${pct}% 缩放紧凑配置不得溢出: ${tightPlan.remainingGapPx}`)

    // 自定义收起态内距与块距时依然满足零溢出与 0px 锁宽不变
    const customGapPlan = telMod.planCollapsedCapsuleBudget({
      capsuleWidth: logicalWidth,
      shape: 'notch',
      collapsedPaddingX: 20,
      collapsedGap: 14,
      variant: 'standard',
      styleMode: 'bar',
      segments: sampleSegments,
      hasWeather: true,
      hasClock: true,
      hasWechat: true,
      hasMail: true,
      hasOrcaBot: true,
      hasSiteChip: true,
      hasDownloadChip: true,
      peripheralChargingFlags: [false, false]
    })
    assert.ok(customGapPlan.remainingGapPx >= 0, `${pct}% 缩放自定义内距/块距不得溢出: ${customGapPlan.remainingGapPx}`)
    assert.equal(
      lockMod.capsuleLockedWidth('standard', scale, 0, 1920, baseCfg),
      locked,
      `${pct}% 缩放自定义内距/块距不得改变收起态锁宽`
    )
  }

  // 4. 静态交互契约
  const bar = readIsland('components/IslandCapsuleBar.tsx')
  assert.ok(bar.includes('living-download-chip') && bar.includes('openRoutingTrafficPanel'), '胶囊栏应渲染高速下载芯片并支持点击跳转流量统计')
  assert.ok(/living-download-chip[\s\S]*?onQuickActionHoverEnter/.test(bar), '高速下载芯片必须接入悬停防误弹保护')
  const chartView = fs.readFileSync(path.join(root, 'src', 'features', 'routing', 'TrafficChartView.tsx'), 'utf8')
  const slidingTabsSrc = fs.readFileSync(path.join(root, 'src', 'components', 'SlidingTabs.tsx'), 'utf8')
  assert.ok(
    (chartView.includes('dhl-tabs-text') || (chartView.includes('SlidingTabs') && slidingTabsSrc.includes('dhl-tabs-text'))) &&
      chartView.includes('dhl-tab-text'),
    'TrafficChartView 维度切换应采用无框纯字页签（SlidingTabs / .dhl-tabs-text / .dhl-tab-text）'
  )
  assert.ok(!chartView.includes('::after'), 'TrafficChartView 不应包含 CSS ::after Tooltip 气泡')
})

test('流光内照（Lumina）贴顶刘海同源 SDF、完整闭合顶边光照与命令式同步契约完整', () => {
  const notchPathSrc = readIsland('notchPath.ts')
  assert.ok(
    notchPathSrc.includes('export function resolveNotchGeometry('),
    'notchPath.ts 必须导出 resolveNotchGeometry 供 SVG 与 WebGL2 同源复用'
  )
  const buildFnIdx = notchPathSrc.indexOf('export function buildNotchPath(')
  assert.ok(buildFnIdx >= 0 && notchPathSrc.indexOf('resolveNotchGeometry(params)', buildFnIdx) > buildFnIdx, 'buildNotchPath 必须复用 resolveNotchGeometry')

  const innerLitSrc = readIsland('components/IslandInnerLitLayer.tsx')
  assert.ok(innerLitSrc.includes('resolveNotchGeometry'), 'IslandInnerLitLayer 必须接入 resolveNotchGeometry')
  assert.ok(innerLitSrc.includes('evalEarCubicUnit'), 'IslandInnerLitLayer 必须使用与 computeFluidEarBeziers 同源的贝塞尔曲线')
  assert.ok(
    innerLitSrc.includes('sdNotch') && innerLitSrc.includes('distNotchClosed'),
    'IslandInnerLitLayer 贴顶刘海必须使用完整闭合 SDF（含 y=0 顶边与同源内凹耳翼）'
  )
  assert.ok(
    innerLitSrc.includes('smoothNotchDepth') && innerLitSrc.includes('float eT = max(p.y - rect.y, 0.0)'),
    'IslandInnerLitLayer 贴顶刘海平滑内距必须完整纳入顶边距离 eT'
  )
  assert.ok(
    innerLitSrc.includes('notchPerimeterPoint'),
    'IslandInnerLitLayer 贴顶刘海双彗星必须沿完整闭合轮廓循环流转'
  )
  assert.ok(
    !innerLitSrc.includes('distNotchExposed') && !innerLitSrc.includes('rimScreenFade'),
    'IslandInnerLitLayer 不得再排除 y=0 顶边发光或压暗顶部高光线'
  )
  assert.ok(innerLitSrc.includes('syncGeometry'), 'IslandInnerLitLayer 必须暴露 syncGeometry 命令式同步句柄')
  assert.ok(innerLitSrc.includes('.capsule-zone-left'), 'IslandInnerLitLayer 收起态必须保护左右文字分区护城河')

  const entrySrc = readIsland('IslandEntry.tsx')
  assert.ok(entrySrc.includes('innerLitRef') && entrySrc.includes("contourMode={isNotch ? 'notch' : 'floating'}"), 'IslandEntry 必须向 IslandInnerLitLayer 传递 ref 与真实 contourMode')

  const geomSrc = readIsland('composables/useIslandGeometry.ts')
  assert.ok(geomSrc.includes('innerLitRef?.current?.syncGeometry'), 'useIslandGeometry 必须在几何同步路径中同步调用 innerLitRef')

  const luminaCss = fs.readFileSync(path.join(root, 'src', 'styles', 'lumina-theme.css'), 'utf8')
  assert.ok(luminaCss.includes('.skin-top-sheen'), 'lumina-theme.css 必须关闭多余的 skin-top-sheen 顶白光膜')
  assert.ok(!luminaCss.includes('.island.shape-notch'), 'lumina-theme.css 不得覆写破坏 .island.shape-notch 几何规则')
  assert.ok(luminaCss.includes('.island.expanded > .island-body-shell.acrylic-sheet'), 'lumina-theme.css 必须声明双层同心 .acrylic-sheet 玻璃片')

  const configSrc = fs.readFileSync(path.join(root, 'src', 'lib', 'innerLitConfig.ts'), 'utf8')
  assert.ok(configSrc.includes('export const INNER_LIT_SURFACES'), 'innerLitConfig.ts 必须导出 6 套表面材质预设 INNER_LIT_SURFACES')
  assert.ok(configSrc.includes("surfaceId: 'smoked-frost'"), 'innerLitConfig.ts 默认材质必须为 smoked-frost 烟熏磨砂')
  assert.ok(configSrc.includes("paletteId: 'aurora'"), 'innerLitConfig.ts 默认配色必须为 aurora')

  assert.ok(innerLitSrc.includes('uBaseAlpha') && innerLitSrc.includes('uBaseTop') && innerLitSrc.includes('uBaseBot'), 'IslandInnerLitLayer 必须接入材质基底 uniforms')
  assert.ok(innerLitSrc.includes('cellSz = 3.8'), 'IslandInnerLitLayer 暗色 Bayer 像素必须对齐 3.8px')
  assert.ok(entrySrc.includes('island-body-shell acrylic-sheet'), 'IslandEntry 展开内容容器必须包含 acrylic-sheet 语义类名')
  const toolbarSrc = readIsland('components/IslandToolbar.tsx')
  assert.ok(toolbarSrc.includes('data-keep'), 'IslandToolbar 顶栏导航必须标记 data-keep 纳入 Text Guard 保护')

  // 性能与内存防回归门禁
  assert.ok(!innerLitSrc.includes("'high-performance'"), 'IslandInnerLitLayer 禁止强制独显 high-performance')
  assert.ok(innerLitSrc.includes("'low-power'"), 'IslandInnerLitLayer 必须使用 low-power 档位')
  assert.ok(innerLitSrc.includes('preserveDrawingBuffer: false'), 'IslandInnerLitLayer 必须关闭 preserveDrawingBuffer')
  assert.ok(innerLitSrc.includes('WEBGL_lose_context'), 'IslandInnerLitLayer 卸载必须释放 WebGL 上下文')
  assert.ok(innerLitSrc.includes('uSheetRect') && innerLitSrc.includes('discard;'), 'IslandInnerLitLayer 必须使用单遍 uSheetRect 柔化并 discard 外部透明像素')
  assert.ok(innerLitSrc.includes('effFlow > 0') && innerLitSrc.includes("cur.shape === 'line'"), 'IslandInnerLitLayer 必须在 flow=0 与细线态休眠')
  assert.ok(innerLitSrc.includes('IDLE_FREEZE_AFTER_MS') && innerLitSrc.includes('idleFrozen'), 'IslandInnerLitLayer 必须在收起态静置满冷却阈值后停帧保持静态画面')
  assert.ok(!innerLitSrc.includes('evalLightLayersWithDepth(cellCenter'), 'IslandInnerLitLayer 禁止在 Bayer 阶段重复求值光场')
  assert.ok(!innerLitSrc.includes('const delayMs = fastMode ? 0'), 'IslandInnerLitLayer 禁止 delayMs=0 跑满 180Hz')
  assert.ok(!entrySrc.includes('capsule.telemetrySample,'), 'IslandEntry livingState useMemo 禁止直接依赖每秒换新引用的 capsule.telemetrySample 对象')

  const controlsCss = readIsland('styles/island-controls.css')
  const subcomponentsCss = readIsland('styles/island-subcomponents.css')
  const motionCss = readIsland('motion/motion.css')
  for (const [animName, cssText, label] of [
    ['orca-icon-breathe', controlsCss, 'island-controls.css'],
    ['orca-ring-pulse', controlsCss, 'island-controls.css'],
    ['capsule-prompt-breathe', controlsCss, 'island-controls.css'],
    ['wechat-breathe-ring', subcomponentsCss, 'island-subcomponents.css'],
    ['morph-ant-sway', subcomponentsCss, 'island-subcomponents.css'],
    ['morph-eye-blink', subcomponentsCss, 'island-subcomponents.css']
  ]) {
    const infiniteRe = new RegExp(`animation:\\s*${animName}[^;]*\\binfinite\\b`)
    assert.ok(!infiniteRe.test(cssText), `${label} 中 ${animName} 严禁使用常驻 infinite 锁死 180Hz 合成器`)
  }
  assert.ok(!subcomponentsCss.includes('periph-charge-glow') && !/filter:\s*brightness\(/.test(subcomponentsCss), '外设充电指示严禁使用 filter: brightness 连续重光栅化动画')
  assert.ok(!/animation:\s*tel-pulse-breathe[^;]*\binfinite\b/.test(subcomponentsCss), '高负载遥测脉冲柱严禁使用常驻 infinite 动画')

  assert.ok(
    /:root\[data-theme='lumina'\]\s+\.island\.shape-floating\.variant-standard\s*\{[^}]*backdrop-filter:\s*none/s.test(luminaCss),
    'lumina-theme.css 必须关闭 .island.shape-floating.variant-standard 的实时 backdrop-filter'
  )
  assert.ok(
    /:root\[data-theme='lumina'\]\s+\.island\.expanded\s*>\s*\.island-body-shell\.acrylic-sheet\s*\{[^}]*backdrop-filter:\s*none/s.test(luminaCss),
    'lumina-theme.css 必须关闭 .acrylic-sheet 的实时 backdrop-filter'
  )

  assert.ok(entrySrc.includes('shouldMountBody') && entrySrc.includes('bodyKeepAlive'), 'IslandEntry 必须具备收起态闲置面板卸载门控')
  assert.ok(entrySrc.includes('releaseClipImageCache'), 'IslandEntry 必须接入剪贴板图片引用释放')
  assert.ok(!entrySrc.includes('panelsPreloadedRef'), 'IslandEntry 不应再在首次展开时预加载全部 10 个懒加载面板')

  const storeSrc = fs.readFileSync(path.join(root, 'src', 'store.ts'), 'utf8')
  assert.ok(storeSrc.includes('CLIP_THUMB_CACHE_MAX'), 'store.ts 必须对剪贴板缩略图启用有界 LRU 上限')
  assert.ok(storeSrc.includes('fullDetailClipId'), 'store.ts 必须在关闭详情时释放全尺寸大图引用')
})

test('分流单/多订阅切换、健康告警判定、冷却去重与静态红线契约回归', async () => {
  const ts = (await import('typescript')).default
  const cache = new Map()
  const resolveLocal = (fromFile, spec) => {
    const base = spec.startsWith('@/')
      ? path.join(root, 'src', spec.slice(2))
      : spec.startsWith('.')
        ? path.resolve(path.dirname(fromFile), spec)
        : null
    if (!base) return null
    for (const cand of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand
    }
    return null
  }
  const toDataUrl = (fullPath) => {
    if (cache.has(fullPath)) return cache.get(fullPath)
    const { outputText } = ts.transpileModule(fs.readFileSync(fullPath, 'utf8'), {
      fileName: fullPath,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
    })
    const rewritten = outputText.replace(
      /((?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"])([^'"]+)(['"])/g,
      (m, p, spec, s) => {
        const target = resolveLocal(fullPath, spec)
        return target ? `${p}${toDataUrl(target)}${s}` : m
      }
    )
    const url = `data:text/javascript;base64,${Buffer.from(rewritten, 'utf8').toString('base64')}`
    cache.set(fullPath, url)
    return url
  }

  const healthMod = await import(toDataUrl(path.join(root, 'src', 'features', 'routing', 'routingHealth.ts')))

  const groups = [
    { name: 'SubA', groupType: 'Selector', isBuiltin: false, isPreferred: true, aliveNodes: 10, totalNodes: 12, nowAlive: true, isSelectableOutlet: true },
    { name: 'SubB', groupType: 'Selector', isBuiltin: false, isPreferred: true, aliveNodes: 0, totalNodes: 5, nowAlive: false, isSelectableOutlet: true },
    { name: 'DIRECT', groupType: 'Direct', isBuiltin: true, isPreferred: true, isSelectableOutlet: false },
    { name: 'REJECT', groupType: 'Reject', isBuiltin: true, isPreferred: true, isSelectableOutlet: false },
    { name: 'GLOBAL', groupType: 'Selector', isBuiltin: true, isPreferred: false, isSelectableOutlet: false }
  ]

  // 1. 动态可选订阅列表排除内置组
  const selectable = healthMod.resolveSelectableSubscriptions(groups)
  assert.deepEqual(selectable.map((g) => g.name), ['SubA', 'SubB'])

  // 2. 单订阅模式 / 仅 1 个可用订阅简化快捷按钮为 [主订阅, DIRECT]
  const singleTargets = healthMod.resolveQuickTargets(
    { schemaVersion: 1, listenPort: 47891, routingMode: 'single', primaryGroup: 'SubA', domainRules: [], appRules: [] },
    groups
  )
  assert.deepEqual(singleTargets.map((g) => g.name), ['SubA', 'DIRECT'])

  const multiTargets = healthMod.resolveQuickTargets(
    { schemaVersion: 1, listenPort: 47891, routingMode: 'multi', domainRules: [], appRules: [] },
    groups
  )
  assert.deepEqual(multiTargets.map((g) => g.name), ['SubA', 'SubB', 'DIRECT'])

  const onlyOneTargets = healthMod.resolveQuickTargets(
    { schemaVersion: 1, listenPort: 47891, routingMode: 'multi', domainRules: [], appRules: [] },
    groups.filter((g) => g.name !== 'SubB')
  )
  assert.deepEqual(onlyOneTargets.map((g) => g.name), ['SubA', 'DIRECT'])

  // 3. 流量/到期格式化与最佳迁移目标
  const gb = 1024 * 1024 * 1024
  assert.equal(healthMod.formatRemainingTraffic({ name: 'SubA', exists: true, isPrimary: true, referencedRuleCount: 1, usedBytes: 10 * gb, totalBytes: 100 * gb, remainingBytes: 90 * gb, remainingPercent: 90, totalNodes: 10, aliveNodes: 10, severity: 'ok', issueCode: 'none', reason: '' }), '剩 90.0 GB')
  assert.equal(healthMod.formatRemainingTraffic({ name: 'SubB', exists: true, isPrimary: false, referencedRuleCount: 1, usedBytes: 100 * gb, totalBytes: 100 * gb, remainingBytes: 0, remainingPercent: 0, totalNodes: 10, aliveNodes: 10, severity: 'error', issueCode: 'exhausted', reason: '流量已耗尽' }), '已耗尽')
  assert.equal(healthMod.formatExpiryBadge(1_700_000_000, 1_700_000_010), '已过期')
  assert.equal(healthMod.formatExpiryBadge(1_700_086_400, 1_700_000_000), '今日到期')

  const healthSnap = {
    checkedAtMs: 1000,
    connected: true,
    overallSeverity: 'error',
    hasSevereAlert: true,
    alerts: [
      { id: 'exhausted:SubB', severity: 'error', code: 'exhausted', target: 'SubB', title: 'SubB 流量已耗尽', detail: '已耗尽', affectedRules: 4, canMigrate: true }
    ],
    subscriptions: [
      { name: 'SubA', exists: true, isPrimary: true, referencedRuleCount: 2, usedBytes: 10, totalBytes: 100, remainingBytes: 90, remainingPercent: 90, totalNodes: 12, aliveNodes: 10, severity: 'ok', issueCode: 'none', reason: '' },
      { name: 'SubB', exists: true, isPrimary: false, referencedRuleCount: 4, usedBytes: 100, totalBytes: 100, remainingBytes: 0, remainingPercent: 0, totalNodes: 5, aliveNodes: 0, severity: 'error', issueCode: 'exhausted', reason: '流量已耗尽' }
    ],
    recentErrors: [],
    recentErrorWindowCount: 0,
    requestErrorAlertActive: false
  }
  assert.equal(healthMod.hasRoutingAlertDot(healthSnap), true)
  assert.equal(healthMod.pickBestHealthyMigrationTarget(groups, healthSnap, ['SubB']), 'SubA')

  // 4. 收起态告警回执跃迁与 5 分钟冷却去重
  const cooldown = new Map()
  const firstAlert = healthMod.evaluateCapsuleRoutingAlert(null, healthSnap, cooldown, 10_000)
  assert.ok(firstAlert && firstAlert.title === '订阅流量耗尽' && firstAlert.subtitle === 'SubB')
  // 同状态不重复弹
  assert.equal(healthMod.evaluateCapsuleRoutingAlert(healthSnap, healthSnap, cooldown, 20_000), null)
  // 恢复后 5 分钟内再出现同类错误仍被冷却拦截
  assert.equal(healthMod.evaluateCapsuleRoutingAlert(null, healthSnap, cooldown, 100_000), null)
  // 超过 5 分钟冷却期后可再次提醒
  const afterCooldown = healthMod.evaluateCapsuleRoutingAlert(null, healthSnap, cooldown, 320_000)
  assert.ok(afterCooldown && afterCooldown.title === '订阅流量耗尽')

  // 5. 静态契约：无硬编码旧订阅名、顶栏小红点、收起态锁宽回执、无 ::after
  const routingDir = path.join(root, 'src', 'features', 'routing')
  const panelSrc = fs
    .readdirSync(routingDir)
    .filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    .sort()
    .map((f) => fs.readFileSync(path.join(routingDir, f), 'utf8'))
    .join('\n')
  const helperSrc = fs.readFileSync(path.join(root, 'src', 'features', 'routing', 'routingHealth.ts'), 'utf8')
  const toolbarSrc = readIsland('components/IslandToolbar.tsx')
  const railSrc = readIsland('components/IslandNavRail.tsx')
  const barSrc = readIsland('components/IslandCapsuleBar.tsx')
  const entrySrc = readIsland('IslandEntry.tsx')

  assert.ok(!panelSrc.includes('三毛') && !panelSrc.includes('鹿'), 'FlClashRoutingPanel 不得硬编码旧订阅名')
  assert.ok(!helperSrc.includes('三毛') && !helperSrc.includes('鹿'), 'routingHealth.ts 不得硬编码旧订阅名')
  const pickerSrc = fs.readFileSync(path.join(root, 'src', 'features', 'routing', 'OutletCascadePicker.tsx'), 'utf8')
  assert.ok(!pickerSrc.includes('三毛') && !pickerSrc.includes('鹿'), 'OutletCascadePicker 不得硬编码旧订阅名')
  assert.ok(!/TODO|FIXME/.test(pickerSrc) && !/TODO|FIXME/.test(panelSrc), 'routing 组件不得包含 TODO/FIXME')
  assert.ok(!pickerSrc.includes('::after'), 'OutletCascadePicker 不得使用 ::after 浮层')

  // 6. 方案 A 跨配置出口纯函数单测
  const sampleProfiles = [
    {
      profileId: 'p1',
      label: 'Alpha',
      prefix: 'Alpha',
      isActive: true,
      extendType: 'script',
      hasUniversalHook: true,
      usedBytes: 10,
      totalBytes: 100,
      remainingBytes: 90,
      remainingPercent: 90,
      totalNodes: 2,
      aliveNodes: 2,
      severity: 'ok',
      issueCode: 'none',
      reason: '',
      nodes: [
        { name: 'HK-01', kernelName: '[Alpha] HK-01', protocol: 'vless', alive: true, delayMs: 55 },
        { name: 'US-02', kernelName: '[Alpha] US-02', protocol: 'hysteria2', alive: true, delayMs: 180 }
      ]
    },
    {
      profileId: 'p2',
      label: 'Beta',
      prefix: 'Beta',
      isActive: false,
      extendType: 'standard',
      hasUniversalHook: false,
      usedBytes: 100,
      totalBytes: 100,
      remainingBytes: 0,
      remainingPercent: 0,
      totalNodes: 1,
      aliveNodes: 0,
      severity: 'error',
      issueCode: 'exhausted',
      reason: '流量已耗尽',
      nodes: [{ name: 'JP-01', kernelName: '[Beta] JP-01', protocol: 'ss', alive: false }]
    }
  ]
  assert.equal(healthMod.formatOutletLabel({ kind: 'direct' }, sampleProfiles), '直连')
  assert.equal(healthMod.formatOutletLabel({ kind: 'default' }, sampleProfiles), '跟随默认')
  assert.equal(healthMod.formatOutletShortLabel({ kind: 'default' }, sampleProfiles), '默认')
  assert.equal(
    healthMod.formatOutletLabel({ kind: 'profile_auto', profileId: 'p1', profileLabel: 'Alpha' }, sampleProfiles),
    'Alpha · 自动'
  )
  assert.equal(
    healthMod.formatOutletLabel({ kind: 'profile_node', profileId: 'p1', profileLabel: 'Alpha', nodeName: 'HK-01' }, sampleProfiles),
    'Alpha · HK-01'
  )
  assert.equal(healthMod.filterProfileNodes(sampleProfiles[0].nodes, 'hysteria').length, 1)
  assert.equal(healthMod.filterProfileNodes(sampleProfiles[0].nodes, 'hk').length, 1)
  assert.equal(
    healthMod.resolveOutletStatus({ kind: 'profile_node', profileId: 'gone', profileLabel: 'Old', nodeName: 'N1' }, sampleProfiles).kind,
    'profile_missing'
  )
  assert.equal(
    healthMod.resolveOutletStatus({ kind: 'profile_node', profileId: 'p1', profileLabel: 'Alpha', nodeName: 'GONE' }, sampleProfiles).kind,
    'node_missing'
  )
  assert.equal(
    healthMod.resolveOutletStatus({ kind: 'profile_auto', profileId: 'p2', profileLabel: 'Beta' }, sampleProfiles).kind,
    'profile_error'
  )
  assert.equal(healthMod.pickBestHealthyOutlet(sampleProfiles, 'p2')?.profileId, 'p1')
  assert.equal(healthMod.pickBestHealthyOutlet(sampleProfiles, 'p1'), null)

  assert.ok(toolbarSrc.includes('routingHasDot') && toolbarSrc.includes('routing-alert-dot') && !toolbarSrc.includes('::after'), 'IslandToolbar 必须支持分流告警红点且无 ::after')
  assert.ok(railSrc.includes('routingHasDot') && railSrc.includes('routing-alert-dot') && !railSrc.includes('::after'), 'IslandNavRail 必须支持分流告警红点且无 ::after')
  assert.ok(barSrc.includes("livingReceipt.kind === 'route-alert'"), 'IslandCapsuleBar 必须渲染锁宽 route-alert 回执')
  assert.ok(entrySrc.includes('useRoutingHealthStore') && entrySrc.includes('routingHasDot={routingHasDot}'), 'IslandEntry 必须向顶栏透传 routingHasDot')

  // 7. 分流降噪合并状态小标签、免打扰与微信亮标/邮件开浏览器/刷新详情契约校验
  assert.equal(
    healthMod.summarizeRoutingStatusPill(
      {
        connected: true,
        hookMounted: true,
        activeProfileHasScript: true,
        universalPoolMounted: true,
        scriptHasHook: true,
        scriptHasUniversalHook: true,
        config: { schemaVersion: 1, listenPort: 47891, domainRules: [], appRules: [] },
        profiles: []
      },
      { ...healthSnap, alerts: [], hasSevereAlert: false, overallSeverity: 'ok' }
    ),
    null,
    '全正常时合并状态标签必须隐藏'
  )
  const pillOne = healthMod.summarizeRoutingStatusPill(
    {
      connected: true,
      hookMounted: false,
      activeProfileHasScript: false,
      universalPoolMounted: false,
      scriptHasHook: false,
      scriptHasUniversalHook: false,
      activeProfileLabel: 'Demo',
      config: { schemaVersion: 1, listenPort: 47891, domainRules: [], appRules: [] },
      profiles: []
    },
    { ...healthSnap, alerts: [] }
  )
  assert.equal(pillOne?.label, '未接管')
  const pillMulti = healthMod.summarizeRoutingStatusPill(
    {
      connected: true,
      hookMounted: false,
      activeProfileHasScript: false,
      universalPoolMounted: false,
      scriptHasHook: false,
      scriptHasUniversalHook: false,
      config: { schemaVersion: 1, listenPort: 47891, domainRules: [], appRules: [] },
      profiles: []
    },
    {
      ...healthSnap,
      alerts: [
        { id: 'exhausted:SubB', severity: 'error', code: 'exhausted', target: 'SubB', title: 'SubB 耗尽', detail: '', affectedRules: 2, canMigrate: true },
        { id: 'request-errors', severity: 'error', code: 'request_errors', target: 'SubA', title: '报错', detail: '', affectedRules: 0, canMigrate: false }
      ]
    }
  )
  assert.equal(pillMulti?.label, '3 项提醒')

  const pillMuted = healthMod.summarizeRoutingStatusPill(
    {
      connected: true,
      hookMounted: true,
      activeProfileHasScript: true,
      universalPoolMounted: true,
      scriptHasHook: true,
      scriptHasUniversalHook: true,
      config: { schemaVersion: 1, listenPort: 47891, mutedTargets: ['SubB'], domainRules: [], appRules: [] },
      profiles: []
    },
    {
      ...healthSnap,
      alerts: [
        { id: 'exhausted:SubB', severity: 'error', code: 'exhausted', target: 'SubB', title: 'SubB 耗尽', detail: '', affectedRules: 2, canMigrate: true }
      ]
    }
  )
  assert.equal(pillMuted, null, '免打扰订阅不应出现在顶栏状态小标签')

  assert.ok(!panelSrc.includes('未挂脚本'), 'FlClashRoutingPanel 不得残留「未挂脚本」旧文案')
  assert.ok(!panelSrc.includes('routing-alert-banner'), 'FlClashRoutingPanel 不得保留顶部独立整行红/黄横幅')
  assert.ok(panelSrc.includes('routing-status-pill') && panelSrc.includes('flclash_set_profile_muted') && panelSrc.includes('flclash_open_hub_config_dir'), 'FlClashRoutingPanel 必须接入合并状态标签、免打扰与固定总控目录入口')

  const notifSrc = fs.readFileSync(path.join(root, 'src', 'features', 'notifications', 'NotificationsCenter.tsx'), 'utf8')
  assert.ok(notifSrc.includes('set_wechat_enabled') && notifSrc.includes('open_external_url') && notifSrc.includes('formatMailAccountBadge'), 'NotificationsCenter 必须含微信开关、点击开浏览器与来源账号徽章')

  const mailSetSrc = fs.readFileSync(path.join(root, 'src', 'features', 'settings', 'MailSettings.tsx'), 'utf8')
  assert.ok(mailSetSrc.includes('mail_refresh_account') && mailSetSrc.includes('错误详情') && mailSetSrc.includes('flclash_ensure_gmail_proxy_rule'), 'MailSettings 必须含刷新按钮、折叠错误详情与 Gmail 分流规则同步')

  // 8. 分流子域名优先防截胡与冲突检测回归单测
  const overlapCfg = {
    schemaVersion: 1,
    listenPort: 47891,
    routingMode: 'multi',
    domainRules: [
      {
        id: 'r-parent',
        label: 'Gmail 父域',
        pattern: 'gmail.com',
        matchType: 'DOMAIN-SUFFIX',
        extraDomains: [],
        target: 'SubA',
        outlet: { kind: 'profile_auto', profileId: 'p1', profileLabel: 'SubA' },
        enabled: true
      },
      {
        id: 'r-imap',
        label: 'Gmail IMAP',
        pattern: 'imap.gmail.com',
        matchType: 'DOMAIN-SUFFIX',
        extraDomains: [],
        target: 'SubB',
        outlet: { kind: 'profile_auto', profileId: 'p2', profileLabel: 'SubB' },
        enabled: true
      },
      {
        id: 'r-l1',
        label: 'L1',
        pattern: 'example.com',
        matchType: 'DOMAIN-SUFFIX',
        extraDomains: [],
        target: 'SubA',
        outlet: { kind: 'profile_auto', profileId: 'p1', profileLabel: 'SubA' },
        enabled: true
      },
      {
        id: 'r-l2',
        label: 'L2',
        pattern: 'b.example.com',
        matchType: 'DOMAIN-SUFFIX',
        extraDomains: [],
        target: 'SubB',
        outlet: { kind: 'profile_auto', profileId: 'p2', profileLabel: 'SubB' },
        enabled: true
      },
      {
        id: 'r-l3',
        label: 'L3',
        pattern: 'a.b.example.com',
        matchType: 'DOMAIN-SUFFIX',
        extraDomains: [],
        target: 'DIRECT',
        outlet: { kind: 'direct' },
        enabled: true
      },
      {
        id: 'r-exact-dup',
        label: 'Gmail 精确',
        pattern: 'gmail.com',
        matchType: 'DOMAIN',
        extraDomains: [],
        target: 'DIRECT',
        outlet: { kind: 'direct' },
        enabled: true
      },
      {
        id: 'r-conflict-a',
        label: '冲突 A',
        pattern: 'dup.example.org',
        matchType: 'DOMAIN-SUFFIX',
        extraDomains: [],
        target: 'SubA',
        outlet: { kind: 'profile_auto', profileId: 'p1', profileLabel: 'SubA' },
        enabled: true
      },
      {
        id: 'r-conflict-b',
        label: '冲突 B',
        pattern: 'dup.example.org',
        matchType: 'DOMAIN-SUFFIX',
        extraDomains: [],
        target: 'SubB',
        outlet: { kind: 'profile_auto', profileId: 'p2', profileLabel: 'SubB' },
        enabled: true
      },
      {
        id: 'r-same-outlet-a',
        label: '同出口 A',
        pattern: 'same.example.net',
        matchType: 'DOMAIN-SUFFIX',
        extraDomains: [],
        target: 'SubA',
        outlet: { kind: 'profile_auto', profileId: 'p1', profileLabel: 'SubA' },
        enabled: true
      },
      {
        id: 'r-same-outlet-b',
        label: '同出口 B',
        pattern: 'same.example.net',
        matchType: 'DOMAIN-SUFFIX',
        extraDomains: [],
        target: 'SubA',
        outlet: { kind: 'profile_auto', profileId: 'p1', profileLabel: 'SubA' },
        enabled: true
      },
      {
        id: 'r-disabled',
        label: '禁用冲突',
        pattern: 'gmail.com',
        matchType: 'DOMAIN-SUFFIX',
        extraDomains: [],
        target: 'REJECT',
        outlet: { kind: 'reject' },
        enabled: false
      }
    ],
    appRules: []
  }
  const overlaps = healthMod.analyzeDomainRuleOverlaps(overlapCfg)
  assert.equal(overlaps.get('r-imap')?.kind, 'prioritized')
  assert.equal(overlaps.get('r-imap')?.tier, 'p1')
  assert.deepEqual(overlaps.get('r-imap')?.relatedDomains, ['gmail.com'])
  assert.equal(overlaps.get('r-parent'), undefined, '父域自身不应被标为优先或冲突')
  assert.equal(overlaps.get('r-l2')?.kind, 'prioritized')
  assert.equal(overlaps.get('r-l2')?.tier, 'p1')
  assert.equal(overlaps.get('r-l3')?.kind, 'prioritized')
  assert.equal(overlaps.get('r-l3')?.tier, 'p2')
  assert.deepEqual(overlaps.get('r-l3')?.relatedDomains, ['b.example.com', 'example.com'])
  assert.equal(overlaps.get('r-exact-dup')?.kind, 'prioritized')
  assert.equal(overlaps.get('r-exact-dup')?.tier, 'exact')
  assert.equal(overlaps.get('r-conflict-a')?.kind, 'conflict')
  assert.equal(overlaps.get('r-conflict-b')?.kind, 'conflict')
  assert.equal(overlaps.get('r-same-outlet-a'), undefined, '同出口重复不得误报冲突')
  assert.equal(overlaps.get('r-same-outlet-b'), undefined)
  assert.equal(overlaps.get('r-disabled'), undefined, '禁用规则不得参与冲突检测')

  // DOMAIN,gmail.com 与 DOMAIN-SUFFIX,imap.gmail.com 互不误伤
  const exactVsSub = healthMod.analyzeDomainRuleOverlaps({
    schemaVersion: 1,
    listenPort: 47891,
    routingMode: 'multi',
    domainRules: [
      {
        id: 'e1',
        label: '',
        pattern: 'gmail.com',
        matchType: 'DOMAIN',
        extraDomains: [],
        target: 'SubA',
        outlet: { kind: 'profile_auto', profileId: 'p1', profileLabel: 'SubA' },
        enabled: true
      },
      {
        id: 's1',
        label: '',
        pattern: 'imap.gmail.com',
        matchType: 'DOMAIN-SUFFIX',
        extraDomains: [],
        target: 'SubB',
        outlet: { kind: 'profile_auto', profileId: 'p2', profileLabel: 'SubB' },
        enabled: true
      }
    ],
    appRules: []
  })
  assert.equal(exactVsSub.size, 0, 'DOMAIN,gmail.com 与 DOMAIN-SUFFIX,imap.gmail.com 不得误报覆盖或冲突')

  // 旧脚本未升级 / 未重载分层时状态标签正确提示
  const pillNeedUpgrade = healthMod.summarizeRoutingStatusPill(
    {
      connected: true,
      hookMounted: true,
      activeProfileHasScript: true,
      universalPoolMounted: true,
      scriptHasHook: true,
      scriptHasUniversalHook: true,
      scriptHasTieredDomHook: false,
      tieredDomMounted: false,
      activeProfileLabel: 'Hub',
      config: { schemaVersion: 1, listenPort: 47891, domainRules: [], appRules: [] },
      profiles: []
    },
    { ...healthSnap, alerts: [] }
  )
  assert.equal(pillNeedUpgrade?.label, '待升级')
  const pillNeedReload = healthMod.summarizeRoutingStatusPill(
    {
      connected: true,
      hookMounted: true,
      activeProfileHasScript: true,
      universalPoolMounted: true,
      scriptHasHook: true,
      scriptHasUniversalHook: true,
      scriptHasTieredDomHook: true,
      tieredDomMounted: false,
      activeProfileLabel: 'Hub',
      config: { schemaVersion: 1, listenPort: 47891, domainRules: [], appRules: [] },
      profiles: []
    },
    { ...healthSnap, alerts: [] }
  )
  assert.equal(pillNeedReload?.label, '待重载')
})

test('切页零空壳直出缓存、2D 无 force3D 切页动画与消费页快照缓存契约回归', () => {
  const entry = readIsland('IslandEntry.tsx')
  assert.ok(
    entry.includes('resolvedSectionPanels.has(page)') && entry.includes('getSectionPanel('),
    'IslandEntry 必须使用 resolvedSectionPanels 同步直出组件，绕过 React.lazy 首次挂起'
  )
  assert.ok(!entry.includes('panelsPreloadedRef'), 'IslandEntry 不应重新引入 panelsPreloadedRef')

  const geom = readIsland('composables/useIslandGeometry.ts')
  assert.ok(
    !geom.includes('force3D: true'),
    'useIslandGeometry 切页动画禁止使用 force3D: true'
  )
  assert.ok(
    geom.includes('runDirectionalStagger') && geom.includes('cancelDirectionalStagger'),
    'useIslandGeometry 切页动画必须走单一翻页视角错峰引擎且支持即时取消'
  )

  const interaction = readIsland('composables/useIslandInteraction.ts')
  assert.ok(
    interaction.includes('!o.useUniformExpandedFrame'),
    'useIslandInteraction 应在固定高度展开框下跳过冗余 pageSwitching 根重渲染'
  )

  const expensesSrc = fs.readFileSync(
    path.join(root, 'src', 'features', 'expenses', 'ExpensesPanel.tsx'),
    'utf8'
  )
  assert.ok(
    expensesSrc.includes('getCachedExpenseSnapshot') && expensesSrc.includes('setCachedExpenseSnapshot'),
    'ExpensesPanel 必须接入内存快照缓存以消除切入零值闪烁'
  )
  assert.ok(
    entry.includes('preloadStickyNotes') && entry.includes('preloadExpenseSnapshot'),
    'IslandEntry 必须在展开闲时预热消费与便利贴快照缓存'
  )
  const layoutSrc = readIsland('composables/useIslandLayout.ts')
  const baseCss = readIsland('styles/island-base.css')
  assert.ok(
    layoutSrc.includes('UNIFORM_EXPANDED_HEIGHT = 456'),
    'useIslandLayout 统一展开高度必须为 456px'
  )
  assert.ok(
    baseCss.includes('var(--expanded-body-height, 408px)'),
    'island-base.css 展开内容 fallback 高度必须同步为 408px'
  )
})

test('本轮 7 项回归守卫：无框 textarea 零聚焦白线、调音台细轨与去重、文件中转三页签、分流订阅测速更新、消费跳转', async () => {
  const globalBaseCss = fs.readFileSync(path.join(root, 'src', 'styles', 'base.css'), 'utf8')
  assert.ok(
    globalBaseCss.includes(':not(.dhl-bare-textarea)') &&
      globalBaseCss.includes('textarea.dhl-bare-textarea:focus-visible'),
    'base.css 必须排除 .dhl-bare-textarea 的聚焦阴影白线'
  )
  for (const rel of [
    'src/features/translation/TranslationPanel.tsx',
    'src/features/files/QuickLookViewer.tsx',
    'src/features/sticky/StickyNotesView.tsx'
  ]) {
    const content = fs.readFileSync(path.join(root, rel), 'utf8')
    assert.ok(content.includes('dhl-bare-textarea'), `${rel} 的无框 textarea 必须携带 dhl-bare-textarea`)
  }

  const audioSrc = fs.readFileSync(path.join(root, 'src', 'features', 'audio', 'AudioMixer.tsx'), 'utf8')
  assert.ok(audioSrc.includes('SlimVolumeSlider') && audioSrc.includes('selectVisibleAudioSessions'), 'AudioMixer 必须采用纤细滑轨组件与去重选择纯函数')
  assert.ok(!audioSrc.includes('mixer-hidden-dot'), 'AudioMixer 不得保留压字的圆形角标 .mixer-hidden-dot')

  const launcherSrc = fs.readFileSync(path.join(root, 'src', 'features', 'island', 'components', 'IslandAppLauncher.tsx'), 'utf8')
  assert.ok(
    launcherSrc.includes("'shelf'") && launcherSrc.includes('文件中转') && launcherSrc.includes('桌面文件'),
    'IslandAppLauncher 必须提供应用 / 桌面文件 / 文件中转同级三页签'
  )

  const poolTabSrc = fs.readFileSync(path.join(root, 'src', 'features', 'routing', 'ProxyPoolsTab.tsx'), 'utf8')
  // 批量操作：「全部更新」是订阅页头主按钮，「全部测速」在同一页头的 ··· 菜单里，文案由 poolBatchState 提供
  const routingHeadSrc = fs.readFileSync(path.join(root, 'src', 'features', 'routing', 'RoutingHeaderAndModals.tsx'), 'utf8')
  assert.ok(
    poolTabSrc.includes('全部测速') &&
      poolTabSrc.includes('全部更新') &&
      routingHeadSrc.includes('props.onTestProfileDelay(null)') &&
      routingHeadSrc.includes('batch.delayLabel') &&
      routingHeadSrc.includes('props.onUpdateProfileSubscription(null)') &&
      routingHeadSrc.includes('batch.updateLabel'),
    '订阅页头必须保留批量的全部测速与全部更新操作'
  )
  assert.ok(
    poolTabSrc.includes('onOpenProfilePicker') &&
      poolTabSrc.includes('stopPropagation()') &&
      !poolTabSrc.includes('测速 ${prof.label') &&
      !poolTabSrc.includes('更新 ${prof.label'),
    'ProxyPoolsTab 必须移除行内测速/更新按钮，改为点击订阅行直呼级联面板且行内动作 stopPropagation'
  )
  const cascadeSrc = fs.readFileSync(path.join(root, 'src', 'features', 'routing', 'OutletCascadePicker.tsx'), 'utf8')
  assert.ok(
    cascadeSrc.includes('initialProfileId') &&
      cascadeSrc.includes('onTestProfileDelay') &&
      cascadeSrc.includes('onUpdateProfileSubscription') &&
      cascadeSrc.includes('aria-live="polite"') &&
      cascadeSrc.includes('routing-spin') &&
      cascadeSrc.includes('if (!open)') &&
      cascadeSrc.includes('pickedProfileId'),
    'OutletCascadePicker 必须支持 initialProfileId 预选、面板内测速/更新带加载与内联反馈，且刷新时不重置选中态'
  )
  const routingPanelSrc = fs.readFileSync(path.join(root, 'src', 'features', 'routing', 'FlClashRoutingPanel.tsx'), 'utf8')
  assert.ok(
    routingPanelSrc.includes('initialProfileId: prof.profileId') &&
      routingPanelSrc.includes('onTestProfileDelay={vm.testProfileDelay}') &&
      routingPanelSrc.includes('onUpdateProfileSubscription={vm.updateProfileSubscription}'),
    'FlClashRoutingPanel 必须打通订阅行预选与级联面板内测速/更新回调'
  )
})

test('Ctrl+C 复制回执默认配置(livingMotion=false)必触发且 0px 锁宽 + 状态边缘流动/底沿绿线已彻底移除', async () => {
  const ts = (await import('typescript')).default
  const livingPath = path.join(islandDir, 'livingMotion.ts')
  const { outputText } = ts.transpileModule(fs.readFileSync(livingPath, 'utf8'), {
    fileName: livingPath,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  })
  const livingMod = await import(`data:text/javascript;base64,${Buffer.from(outputText, 'utf8').toString('base64')}`)

  assert.equal(
    livingMod.shouldShowLivingReceipt({ kind: 'copy', livingEnabled: false, expanded: false, tucked: false }),
    true,
    'livingMotion=false 时收起态 Ctrl+C 复制回执必须照常显示'
  )
  assert.equal(
    livingMod.shouldShowLivingReceipt({ kind: 'copy', livingEnabled: true, expanded: false, tucked: false }),
    true,
    'livingMotion=true 时收起态 Ctrl+C 复制回执必须显示'
  )
  assert.equal(
    livingMod.shouldShowLivingReceipt({ kind: 'volume', livingEnabled: false, expanded: false, tucked: false }),
    false,
    'livingMotion=false 时音量微回执仍应受开关控制'
  )
  assert.equal(
    livingMod.shouldShowLivingReceipt({ kind: 'route', livingEnabled: false, expanded: false, tucked: false }),
    false,
    'livingMotion=false 时出口切换微回执仍应受开关控制'
  )
  assert.equal(
    livingMod.shouldShowLivingReceipt({ kind: 'copy', livingEnabled: false, expanded: true, tucked: false }),
    false,
    '展开态不应渲染收起态复制微回执'
  )
  assert.equal(
    livingMod.shouldShowLivingReceipt({ kind: 'copy', livingEnabled: false, expanded: false, tucked: true }),
    false,
    '贴边细线隐藏态不应渲染收起态复制微回执'
  )

  const livingHook = readIsland('composables/useIslandLivingMotion.ts')
  const copyListenerMatch = livingHook.match(/listen<CopyFeedbackPayload>\('island-copy-feedback',[\s\S]*?\n    \}\)/)
  assert.ok(copyListenerMatch, 'useIslandLivingMotion.ts 必须监听 island-copy-feedback')
  assert.ok(
    !copyListenerMatch[0].includes('!livingEnabledRef.current') &&
      !copyListenerMatch[0].includes('quickOcrClip') &&
      !copyListenerMatch[0].includes('showQuickOcr'),
    'island-copy-feedback 监听不得再被 livingMotion=false 或截屏快捷态拦截吞掉'
  )
  assert.ok(livingHook.includes('shouldShowLivingReceipt('), 'showLivingReceipt 必须接入 shouldShowLivingReceipt 仲裁')
  const reducedEffectMatch = livingHook.match(/if \(options\.motionReduced\) \{[\s\S]*?\n  \}, \[options\.motionReduced/)
  assert.ok(reducedEffectMatch && !reducedEffectMatch[0].includes('clearLivingReceipt'), 'motionReduced 清理逻辑不得误清复制回执')
  assert.ok(
    /if \(receipt\.kind === 'volume'\)[\s\S]*?ensurePhysicsRaf\(\)[\s\S]*?if \(receipt\.kind !== 'copy'\)/.test(livingHook),
    'copy 回执不得启动多余 rAF 或触发 HRGN 重算'
  )

  const bar = readIsland('components/IslandCapsuleBar.tsx')
  assert.ok(
    /<GsapPresence[\s\S]*?className="pointer-events-none absolute inset-0 z-\[2\]"[\s\S]*?presentKey=\{hasLivingReceipt && livingReceipt \? 'receipt-live' : null\}/.test(bar),
    '瞬态回执 GsapPresence 必须设为绝对定位铺满父级，杜绝 0x0 裁切'
  )
  assert.ok(!bar.includes("filter: 'blur("), '瞬态回执动画不得使用 blur 滤镜重绘')
  assert.ok(!bar.includes('living-receipt-timer') && !bar.includes('living-receipt-sheen'), '胶囊栏必须移除回执底沿倒计时线与扫光')
  assert.ok(!bar.includes('edge-theme-light'), '胶囊栏必须移除 edge-theme-light 死类名')
  assert.ok(bar.includes('living-inline-wechat-btn') && bar.includes('capsule-wechat-pulse-glyph'), '必须保留微信正常图标与通知脉冲图标')

  const layoutSrc = readIsland('composables/useIslandLayout.ts')
  const visibleWidthMatch = layoutSrc.match(/const visibleWidth = useMemo\([\s\S]*?\r?\n  \}, \[[\s\S]*?\]\)/)
  assert.ok(visibleWidthMatch, '应定位到 visibleWidth 计算块')
  assert.ok(
    !visibleWidthMatch[0].includes('livingReceipt') && !visibleWidthMatch[0].includes('feedbackText'),
    '收起态 visibleWidth 必须严守 0px 锁宽，不得依赖 livingReceipt 或 feedbackText'
  )

  for (const deleted of [
    'components/CapsuleEdgeProgress.tsx',
    'composables/useCapsuleEdgeProgress.ts',
    'edgeProgress.ts',
    'motion/CapsuleOrbitTrack.tsx'
  ]) {
    assert.equal(fs.existsSync(path.join(islandDir, deleted)), false, `已删除的状态边缘线条文件不应存在: ${deleted}`)
  }

  const bannedEdgeRe = /CapsuleEdgeProgress|CapsuleOrbitTrack|orbit-overlay|orbit-edge-rail|orbit-glint-beam|capsule-edge-progress|breath-rim|skinBreathState/
  const filesToCheck = [
    readIsland('IslandEntry.tsx'),
    readIsland('motion/LiquidSkin.tsx'),
    readIsland('motion/motion.css'),
    readIsland('styles/island-subcomponents.css'),
    fs.readFileSync(path.join(root, 'src', 'styles', 'lumina-theme.css'), 'utf8')
  ]
  for (const text of filesToCheck) {
    assert.equal(bannedEdgeRe.test(text), false, '核心源码与样式不得残留状态边缘流动或底沿进度线条引用')
  }

  const entrySrc = readIsland('IslandEntry.tsx')
  assert.ok(
    entrySrc.includes('<IslandInnerLitLayer') && entrySrc.includes('customEdgeState.edgeLight.enabled'),
    '必须完整保留自定义主题 v3 的 IslandInnerLitLayer 与 edgeLight 接入契约'
  )
})

test('Item #202：fileDropState .xlsx 拖放双入口防多余切页与 75% 满载遥测全保留', async () => {
  const ts = (await import('typescript')).default
  const cache = new Map()
  const resolveLocal = (fromFile, spec) => {
    const base = spec.startsWith('@/')
      ? path.join(root, 'src', spec.slice(2))
      : spec.startsWith('.')
        ? path.resolve(path.dirname(fromFile), spec)
        : null
    if (!base) return null
    for (const cand of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand
    }
    return null
  }
  const toDataUrl = (fullPath) => {
    if (cache.has(fullPath)) return cache.get(fullPath)
    const { outputText } = ts.transpileModule(fs.readFileSync(fullPath, 'utf8'), {
      fileName: fullPath,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
    })
    const rewritten = outputText.replace(
      /((?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"])([^'"]+)(['"])/g,
      (m, p, spec, s) => {
        const target = resolveLocal(fullPath, spec)
        return target ? `${p}${toDataUrl(target)}${s}` : m
      }
    )
    const url = `data:text/javascript;base64,${Buffer.from(rewritten, 'utf8').toString('base64')}`
    cache.set(fullPath, url)
    return url
  }
  const dropMod = await import(toDataUrl(path.join(root, 'src', 'features', 'files', 'fileDropState.ts')))
  const lockMod = await import(toDataUrl(path.join(root, 'src', 'features', 'island', 'capsuleLockMetrics.ts')))
  const telMod = await import(toDataUrl(path.join(root, 'src', 'features', 'island', 'telemetryReadout.ts')))

  // 入口 A：已展开在「应用 → 文件中转」页签时拖入 .xlsx 不触发多余切页展开
  const enterAlreadyShelf = dropMod.reduceFileDropEvent(
    {
      receivingFiles: false,
      expanded: true,
      page: 'applications',
      launcherTab: 'shelf',
      hovering: true,
      editing: false
    },
    { kind: 'enter', paths: ['\\\\?\\D:\\qqDownload\\导入模板.xlsx'] }
  )
  assert.equal(enterAlreadyShelf.nextReceivingFiles, true)
  assert.equal(enterAlreadyShelf.shouldSwitchToFiles, false, '已在展开态文件中转时不应重复触发 select_island_page')

  const dropAlreadyShelf = dropMod.reduceFileDropEvent(
    {
      receivingFiles: true,
      expanded: true,
      page: 'applications',
      launcherTab: 'shelf',
      hovering: true,
      editing: false
    },
    { kind: 'drop', paths: ['\\\\?\\D:\\qqDownload\\导入模板.xlsx', 'D:/qqDownload/导入模板.xlsx'] }
  )
  assert.equal(dropAlreadyShelf.shouldSwitchToFiles, false)
  assert.deepEqual(dropAlreadyShelf.pathsToAdd, ['D:\\qqDownload\\导入模板.xlsx'])

  // 入口 B：收起态拖入 .xlsx 应触发切页展开并入库全格式路径
  const enterCollapsed = dropMod.reduceFileDropEvent(
    {
      receivingFiles: false,
      expanded: false,
      page: 'applications',
      launcherTab: 'apps',
      hovering: false,
      editing: false
    },
    { kind: 'enter', paths: ['D:\\qqDownload\\预算汇总.xlsx'] }
  )
  assert.equal(enterCollapsed.shouldSwitchToFiles, true)

  // 75%–125% 满载常规配置（天气 + 时钟 + 4 遥测 + 2 外设 + 微信/邮件）永不丢任何遥测项
  const readout = telMod.buildTelemetryReadout(
    {
      netState: 'ready',
      downBps: 12.4 * 1024 * 1024,
      upBps: 1.8 * 1024 * 1024,
      cpuPercent: 42,
      gpuPercent: 86,
      gpuTempC: 72,
      memoryPercent: 64
    },
    {
      telemetryMode: 'always',
      telemetryNet: true,
      telemetryCpu: true,
      telemetryGpu: true,
      telemetryMemory: true
    }
  )
  assert.equal(readout?.segments.length, 4)
  for (const pct of [75, 85, 100, 110, 115, 120, 125]) {
    const scale = pct / 100
    const locked = lockMod.capsuleLockedWidth('standard', scale, 0, 1920, {
      shape: 'notch',
      hasWeather: true,
      hasClock: true,
      hasMeetingMode: false,
      telemetryEnabled: true,
      telemetryNet: true,
      telemetryCpu: true,
      telemetryGpu: true,
      telemetryMemory: true,
      telemetryStyle: 'gauge',
      reserveSiteChip: false,
      reserveOrcaBot: false,
      reserveWechat: true,
      reserveMail: true,
      peripheralSlotCount: 2
    })
    const plan = telMod.planCollapsedCapsuleBudget({
      capsuleWidth: (Math.round(locked / 2) * 2) / scale,
      shape: 'notch',
      variant: 'standard',
      styleMode: 'gauge',
      segments: readout.segments,
      hasWeather: true,
      weatherText: '18°',
      hasClock: true,
      hasWechat: true,
      hasMail: true,
      hasOrcaBot: false,
      peripheralChargingFlags: [false, false]
    })
    assert.equal(plan.visibleTelemetryCount, 4, `${pct}% 满载应保留全部 4 项遥测`)
    assert.equal(plan.visiblePeripheralCount, 2, `${pct}% 满载应保留全部 2 项外设电量`)
  }
})
