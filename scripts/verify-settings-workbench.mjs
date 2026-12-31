#!/usr/bin/env node
/**
 * 设置工作台组件与单浅色设置契约校验（React 迁移版）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const settingsDir = path.join(root, 'src', 'features', 'settings')

test('设置工作台全部核心 React 组件与样式表齐全', () => {
  const expected = [
    'AppManagement.tsx',
    'ApprovalSettings.tsx',
    'ConfigBackup.tsx',
    'DataStorageSettings.tsx',
    'DesktopFeatures.tsx',
    'MailSettings.tsx',
    'OrcaWechatPanel.tsx',
    'PackSettings.tsx',
    'SettingsDisclosure.tsx',
    'SettingsWindow.tsx',
    'ShortcutDeck.tsx',
    'SystemAppPicker.tsx',
    'SystemNotificationSettings.tsx',
    'SystemStartupUpdatePanel.tsx',
    'TelemetryStyleGlyph.tsx',
    'settings.css'
  ]
  const missing = expected.filter((f) => !fs.existsSync(path.join(settingsDir, f)))
  assert.deepEqual(missing, [], `设置工作台缺少以下文件: ${missing.join(', ')}`)
})

test('DesktopFeatures.tsx 已收口为单浅色主题，无流晶/墨融/多主题切换残留', () => {
  const df = fs.readFileSync(path.join(settingsDir, 'DesktopFeatures.tsx'), 'utf8')
  assert.ok(!df.includes('glassOptics'), 'DesktopFeatures 不应包含流晶光学参数控制')
  assert.ok(!df.includes('inkDecayState'), 'DesktopFeatures 不应包含墨融参数控制')
  assert.ok(!df.includes('GsapShowcase'), 'DesktopFeatures 不应包含实验动效展示入口')
})

test('SettingsWindow.tsx 挂载全部核心配置分区', () => {
  const sw = fs.readFileSync(path.join(settingsDir, 'SettingsWindow.tsx'), 'utf8')
  for (const comp of [
    'DesktopFeatures',
    'SystemNotificationSettings',
    'ApprovalSettings',
    'AppManagement',
    'ShortcutDeck',
    'OrcaWechatPanel',
    'MailSettings',
    'PackSettings',
    'DataStorageSettings',
    'ConfigBackup',
    'SystemStartupUpdatePanel'
  ]) {
    assert.ok(sw.includes(comp), `SettingsWindow.tsx 应引入并挂载 ${comp}`)
  }

  const orcaPanel = fs.readFileSync(path.join(settingsDir, 'OrcaWechatPanel.tsx'), 'utf8')
  assert.ok(!orcaPanel.includes('antigravity-quota'), 'OrcaWechatPanel 不应再保留重复的 Antigravity 额度区块')
  assert.ok(!orcaPanel.includes('胶囊显示 Orca 双账号状态环'), 'OrcaWechatPanel 不应残留旧胶囊状态环文案')
  assert.ok(!orcaPanel.includes('selectOrcaAccount') && !orcaPanel.includes('select_orca_account'), '设置页严禁自动切换 Orca 账号')

  const mailPanel = fs.readFileSync(path.join(settingsDir, 'MailSettings.tsx'), 'utf8')
  assert.ok(mailPanel.includes('邮箱验证码'), 'MailSettings 标题应聚焦邮箱验证码')
  assert.ok(!/邮件链接|复制链接|打开网页/.test(mailPanel), 'MailSettings 不得残留邮件链接提取或打开文案')
})

test('设置重型分区首次访问后保留本地草稿，隐藏时退出焦点与副作用', () => {
  const sw = fs.readFileSync(path.join(settingsDir, 'SettingsWindow.tsx'), 'utf8')
  const apps = fs.readFileSync(path.join(settingsDir, 'AppManagement.tsx'), 'utf8')

  assert.ok(sw.includes("notificationsVisited || activeSection === 'notifications'"), '通知分区首次访问后应保留实例')
  assert.ok(sw.includes("appsVisited || activeSection === 'apps'"), '应用分区首次访问后应保留实例')
  assert.ok(sw.includes("hidden={activeSection !== 'apps'}") && sw.includes("inert={activeSection !== 'apps'}"), '隐藏应用分区必须脱离布局与焦点顺序')
  assert.ok(sw.includes("display: activeSection === 'apps' ? undefined : 'none'"), '隐藏应用分区必须显式 display:none，避免样式覆盖 hidden 属性')
  assert.ok(sw.includes("aria-hidden={activeSection !== 'apps'}"), '隐藏应用分区必须从无障碍树移除')
  assert.ok(sw.includes("active={activeSection === 'apps' && ui.settingsOpen}"), '隐藏应用分区必须暂停子模块副作用')
  assert.ok(apps.includes('if (!active) return') && apps.includes('[active, apps.length]'), 'AppManagement 隐藏时不得水合图标或启动分页观察')
})

test('DesktopFeatures.tsx 已删除日常微粒/动效节奏/进阶微调，并完整保留灵动岛行为与开机汇聚动画', () => {
  const df = fs.readFileSync(path.join(settingsDir, 'DesktopFeatures.tsx'), 'utf8')
  const sw = fs.readFileSync(path.join(settingsDir, 'SettingsWindow.tsx'), 'utf8')
  const sync = fs.readFileSync(path.join(settingsDir, 'appearanceSync.ts'), 'utf8')

  assert.ok(!df.includes('particleEffects !== false'), 'DesktopFeatures.tsx 不得残留 particleEffects !== false')
  assert.ok(!sync.includes('particleEffects !== false'), 'appearanceSync.ts 不得残留 particleEffects !== false')
  assert.ok(df.includes('base.particleEffects = base.particleEffects === true'))
  assert.ok(sync.includes('particleEffects: draft.particleEffects === true'))
  assert.ok(sync.includes('merged.particleEffects = merged.particleEffects === true'))

  // 已删除项断言
  assert.ok(!df.includes('日常微粒动效'), 'DesktopFeatures.tsx 不得再暴露日常微粒动效开关')
  assert.ok(!df.includes('island-particle-preview'), 'DesktopFeatures.tsx 不得再残留日常微粒预览按钮')
  assert.ok(!df.includes('进阶微调') && !df.includes('appearance-tuning'), 'DesktopFeatures.tsx 不得再渲染进阶微调分组')
  assert.ok(!sw.includes('动效节奏') && !sw.includes('motionSlot'), 'SettingsWindow.tsx 不得再渲染动效节奏行')

  // 保留项断言：停靠与行为 + 开机汇聚动画
  for (const label of ['停靠与行为', '停靠位置', '显示缩放', '收起态常驻胶囊', '开机汇聚动画', '全屏时收为细线', '会议 / 录屏隐身']) {
    assert.ok(df.includes(label), `DesktopFeatures.tsx 必须保留「${label}」`)
  }
  assert.ok(df.includes("invokeHost('preview_startup_splash')"), '开机汇聚动画预览按钮必须独立保留')
  const splashIdx = df.indexOf('开机汇聚动画')
  const fullscreenIdx = df.indexOf('全屏时收为细线', splashIdx)
  assert.ok(splashIdx >= 0 && fullscreenIdx > splashIdx)
  assert.ok(!df.slice(splashIdx, fullscreenIdx).includes('set-desc'), '开机汇聚设置行不得堆砌冗长说明文案')

  const themePanel = fs.readFileSync(path.join(settingsDir, 'ThemeCustomPanel.tsx'), 'utf8')
  assert.ok(
    themePanel.includes('data-theme-reset-safe="1"'),
    'ThemeCustomPanel 恢复默认按钮必须保留不受主题变量污染的独立高对比兜底样式'
  )
})

test('流光内照（Lumina）设置窗口改为整窗整体背景渲染且内部卡片回归克制高可读', () => {
  const sw = fs.readFileSync(path.join(settingsDir, 'SettingsWindow.tsx'), 'utf8')
  const innerLit = fs.readFileSync(path.join(settingsDir, 'InnerLitLayer.tsx'), 'utf8')
  const luminaCss = fs.readFileSync(path.join(root, 'src', 'styles', 'lumina-theme.css'), 'utf8')

  assert.ok(!sw.includes('inner-lit-stage-wrap'), 'SettingsWindow 不应再将 InnerLitLayer 局限在右侧主区 inner-lit-stage-wrap 内')
  assert.ok(sw.includes('hostRef={windowElRef}'), 'SettingsWindow 应将 InnerLitLayer 挂载到整窗外壳并传入 hostRef={windowElRef}')
  const shellIdx = sw.indexOf('variant="shell"')
  const layerIdx = sw.indexOf('<InnerLitLayer', shellIdx)
  const asideIdx = sw.indexOf('<aside className="sidebar', shellIdx)
  assert.ok(shellIdx >= 0 && layerIdx > shellIdx && asideIdx > layerIdx, 'InnerLitLayer 必须位于 LiquidSurface shell 内且在侧边栏与主区底层')

  assert.ok(!innerLit.includes('is-inner-lit-active'), 'InnerLitLayer 不应再通过 is-inner-lit-active 将单卡片透明暴亮')
  assert.ok(!innerLit.includes('lockCard'), 'InnerLitLayer 不应再锁定单个设置卡片点亮')
  assert.ok(innerLit.includes('pulseTuning'), 'InnerLitLayer 应暴露整窗调参唤醒句柄 pulseTuning')

  assert.ok(!luminaCss.includes('is-inner-lit-active'), 'lumina-theme.css 不应残留单卡片透明暴亮样式')
  assert.ok(!luminaCss.includes('inner-lit-stage-wrap'), 'lumina-theme.css 不应残留旧 inner-lit-stage-wrap 样式')
  assert.ok(
    luminaCss.includes('.settings-ui .content .lg-glass-card'),
    'lumina-theme.css 内部设置卡片必须限定 .settings-ui .content .lg-glass-card 避免覆盖外层 shell'
  )
  assert.ok(
    luminaCss.includes(".settings-ui .win > .liquid-surface[data-surface-variant='shell']"),
    'lumina-theme.css 必须显式保持外层 shell 背景透明以透出整窗流光画布'
  )
  assert.ok(
    innerLit.includes('uBaseAlpha') && innerLit.includes('uBaseTop') && innerLit.includes('uBaseBot'),
    'InnerLitLayer 必须接入材质基底 uniforms'
  )
  assert.ok(innerLit.includes('cellSz = 3.8'), 'InnerLitLayer 暗色 Bayer 像素必须对齐 3.8px')
  const settingsCard = fs.readFileSync(path.join(settingsDir, 'InnerLitSettingsCard.tsx'), 'utf8')
  assert.ok(settingsCard.includes('INNER_LIT_SURFACES'), 'InnerLitSettingsCard 必须提供 6 套背景材质切换')

  // 设置窗性能与内存防回归门禁
  assert.ok(sw.includes('windowVisible={ui.settingsOpen}'), 'SettingsWindow 必须向 InnerLitLayer 传递 windowVisible={ui.settingsOpen}')
  assert.ok(!innerLit.includes("'high-performance'"), 'InnerLitLayer 禁止强制独显 high-performance')
  assert.ok(innerLit.includes("'low-power'") && innerLit.includes('preserveDrawingBuffer: false'), 'InnerLitLayer 必须使用 low-power 且关闭 preserveDrawingBuffer')
  assert.ok(innerLit.includes('WEBGL_lose_context'), 'InnerLitLayer 卸载必须调用 WEBGL_lose_context 释放显存')
  assert.ok(innerLit.includes('discard;'), 'InnerLitLayer 外部透明像素必须 discard')
  assert.ok(innerLit.includes("window.addEventListener('blur'") && innerLit.includes('windowVisible'), 'InnerLitLayer 必须响应窗口失焦与隐藏进入 0fps 休眠')
  assert.ok(!innerLit.includes('evalLightLayersWithDepth(cellCenter'), 'InnerLitLayer 禁止在 Bayer 阶段重复求值光场')
  assert.ok(
    /:root\[data-theme='lumina'\]\s+\.settings-ui\s+\.win\s*>\s*\.liquid-surface\[data-surface-variant='shell'\]\s*\{[^}]*backdrop-filter:\s*none/s.test(luminaCss),
    'lumina-theme.css 必须关闭设置窗外壳的实时 backdrop-filter'
  )
})

test('SystemTakeoverPanel 一键接管面板契约与极简文案守卫', () => {
  const panelPath = path.join(settingsDir, 'SystemTakeoverPanel.tsx')
  assert.ok(fs.existsSync(panelPath), '缺少 SystemTakeoverPanel.tsx')
  const panel = fs.readFileSync(panelPath, 'utf8')
  const sw = fs.readFileSync(path.join(settingsDir, 'SettingsWindow.tsx'), 'utf8')
  const sections = fs.readFileSync(path.join(settingsDir, 'settingsSections.ts'), 'utf8')

  assert.ok(sw.includes('SystemTakeoverPanel') && sw.includes('data-section="takeover"'), 'SettingsWindow 应挂载 SystemTakeoverPanel')
  assert.ok(sections.includes("id: 'takeover'"), 'settingsSections 应注册系统接管分区')
  for (const token of [
    'RbStatusMark',
    'RbSpecularButton',
    'RbSquishSwitch',
    '一键全接管',
    '一键还原 Windows',
    '系统通知独占',
    '剪贴板热键（Win+V）',
    '灵动岛热键（Win+N / Win+Ctrl+V）',
    '键盘音量键接管',
    '窗口切换器（Alt+Tab）',
    'getTakeoverState',
    'setTakeoverConfig',
    'enableAllTakeover',
    'restoreAllTakeover'
  ]) {
    assert.ok(panel.includes(token), `SystemTakeoverPanel.tsx 缺少关键符号或文案：${token}`)
  }
  assert.ok(!panel.includes('set-desc'), 'SystemTakeoverPanel 不得堆砌长篇说明文案')
  assert.ok(!panel.includes('pushToast'), 'SystemTakeoverPanel 不得调用外部 Toast，应行内显示错误')
})
