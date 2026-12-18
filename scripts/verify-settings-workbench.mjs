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

test('设置工作台全部 14 个 React 组件与样式表齐全', () => {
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
})
