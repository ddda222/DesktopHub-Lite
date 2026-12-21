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
  assert.ok(bar.includes('edge-theme-light'), '胶囊栏应统一使用 edge-theme-light 浅色轮廓')
  assert.ok(!bar.includes('mecha-badge') && !bar.includes('pixel-hp'), '胶囊栏不应保留旧特种主题徽章')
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
    /\.island\.is-drop-zone-active:not\(\.shape-split\)\s*>\s*\.island-top-shell\s*\{[^}]*height:\s*100%/.test(baseCss),
    'island-base.css 应确保投递态下非 split 形态的 .island-top-shell 撑满 height: 100%'
  )
  assert.ok(
    /\.island\s+\.island-top-shell\.is-drop-zone-active\s*>\s*\.island-chrome\s*\{[^}]*position:\s*absolute/.test(baseCss),
    'island-base.css 应在投递态下将隐藏工具栏 .island-chrome 脱离文档流'
  )
  assert.ok(morphTsx.includes('insetPx'), 'IslandDropZoneMorph 应支持 insetPx 均匀内边距透传')
  assert.ok(morphTsx.includes('frameRadiusPx'), 'IslandDropZoneMorph 应支持 frameRadiusPx 同心圆角透传')
})
