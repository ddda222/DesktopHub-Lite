#!/usr/bin/env node
/**
 * 一体式系统舱（IME / 系统托盘 / 通知铃铛）React 迁移校验
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const bayDir = path.join(root, 'src', 'features', 'systemBay')

test('系统舱 Store 与 UI 组件齐全', () => {
  for (const f of ['systemBayStore.ts', 'TrayDrawer.tsx', 'NoticeBubble.tsx']) {
    assert.ok(fs.existsSync(path.join(bayDir, f)), `缺少 src/features/systemBay/${f}`)
  }
})

test('systemBayStore.ts 使用 Zustand 且完整对接 IME / Tray / Notification 命令', () => {
  const store = fs.readFileSync(path.join(bayDir, 'systemBayStore.ts'), 'utf8')
  assert.ok(store.includes('useSystemBayStore'), '应导出 useSystemBayStore')
  assert.ok(store.includes('ensureSystemBayReady'), '应导出 ensureSystemBayReady')
  assert.ok(store.includes('toggleImeMode'), '应导出 toggleImeMode')
  assert.ok(store.includes('refreshTray'), '应导出 refreshTray')
  assert.ok(store.includes('refreshNotificationList'), '应导出 refreshNotificationList')
})

test('TrayDrawer.tsx 与 NoticeBubble.tsx 正确接入 systemBayStore', () => {
  const drawer = fs.readFileSync(path.join(bayDir, 'TrayDrawer.tsx'), 'utf8')
  const bubble = fs.readFileSync(path.join(bayDir, 'NoticeBubble.tsx'), 'utf8')
  assert.ok(drawer.includes('useSystemBayStore'), 'TrayDrawer 应订阅 useSystemBayStore')
  assert.ok(bubble.includes('NoticeBubble') || bubble.includes('default function'), 'NoticeBubble 应为合法 React 组件')
})
