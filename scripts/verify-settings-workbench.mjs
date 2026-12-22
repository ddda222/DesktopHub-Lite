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

test('DesktopFeatures.tsx 与 appearanceSync.ts 保持微粒默认关闭、按需展开预览与开机动画独立极简文案', () => {
  const df = fs.readFileSync(path.join(settingsDir, 'DesktopFeatures.tsx'), 'utf8')
  const sync = fs.readFileSync(path.join(settingsDir, 'appearanceSync.ts'), 'utf8')

  assert.ok(!df.includes('particleEffects !== false'), 'DesktopFeatures.tsx 不得残留 particleEffects !== false')
  assert.ok(!sync.includes('particleEffects !== false'), 'appearanceSync.ts 不得残留 particleEffects !== false')
  assert.ok(df.includes('base.particleEffects = base.particleEffects === true'))
  assert.ok(sync.includes('particleEffects: draft.particleEffects === true'))
  assert.ok(sync.includes('merged.particleEffects = merged.particleEffects === true'))

  // 日常微粒预览按钮区仅在开启态展开，且开关标签极简无冗余 .set-desc
  assert.ok(
    df.includes('日常微粒动效') && df.includes('{appearance.particleEffects && ('),
    '日常微粒预览区必须在关闭态自动收起'
  )
  assert.ok(
    df.includes('开机汇聚动画') && df.includes("invokeHost('preview_startup_splash')"),
    '开机汇聚动画开关与预览按钮必须独立保留'
  )
  const particleIdx = df.indexOf('日常微粒动效')
  const fullscreenIdx = df.indexOf('全屏时收为细线', particleIdx)
  assert.ok(particleIdx >= 0 && fullscreenIdx > particleIdx)
  const particleSection = df.slice(particleIdx, fullscreenIdx)
  assert.ok(!particleSection.includes('set-desc'), '日常微粒与开机汇聚设置行不得堆砌冗长说明文案')

  const themePanel = fs.readFileSync(path.join(settingsDir, 'ThemeCustomPanel.tsx'), 'utf8')
  assert.ok(
    themePanel.includes('data-theme-reset-safe="1"'),
    'ThemeCustomPanel 恢复默认按钮必须保留不受主题变量污染的独立高对比兜底样式'
  )
})
