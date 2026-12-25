#!/usr/bin/env node
/**
 * Zustand 全局状态层、业务 Store 与纯逻辑 TS 模块完整性校验（React 迁移版）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const srcDir = path.join(root, 'src')

let passed = 0
let failed = 0

function check(cond, label, detail = '') {
  if (cond) {
    passed++
    console.log(`  [PASS] ${label}`)
  } else {
    failed++
    console.error(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

console.log('=== DesktopHub-Lite Zustand 状态与核心模块校验 ===')

const storePath = path.join(srcDir, 'store.ts')
check(fs.existsSync(storePath), 'src/store.ts 存在')
const storeTs = fs.readFileSync(storePath, 'utf8')
check(storeTs.includes("from 'zustand'"), 'src/store.ts 使用 Zustand 5 状态管理')
check(storeTs.includes('export const useHubStore'), 'src/store.ts 导出 useHubStore')
check(storeTs.includes('export async function bootstrap'), 'src/store.ts 导出 bootstrap 初始化函数')
check(!storeTs.includes('MockHost'), 'src/store.ts 无 MockHost 降级分支')

const requiredStores = [
  'src/features/island/pageStatus.ts',
  'src/features/island/useApprovals.ts',
  'src/features/clipboard/error-explanation.ts',
  'src/features/mail/mail.ts',
  'src/features/notifications/notificationsStore.ts',
  'src/features/notifications/agentFeedStore.ts',
  'src/features/sticky/useStickyNotes.ts',
  'src/features/files/shelf.ts',
  'src/features/pack/useTaskRunner.ts'
]
const missingStores = requiredStores.filter((p) => !fs.existsSync(path.join(root, p)))
check(missingStores.length === 0, '全部 9 个业务 Zustand Store / Hook 文件存在', missingStores.join(', '))
check(storeTs.includes("'notifications'"), 'src/store.ts 支持 notifications 页面与面板状态')

const pureLogicModules = [
  'src/lib/desktop/desktop.ts',
  'src/lib/desktop/types.ts',
  'src/lib/themes.ts',
  'src/lib/motions.ts',
  'src/lib/motionPresets.ts',
  'src/lib/gsapMotion.ts',
  'src/lib/islandShapes.ts',
  'src/lib/islandNavLayouts.ts',
  'src/features/island/capsuleVisibility.ts',
  'src/features/island/capsuleLockMetrics.ts',
  'src/features/island/cursorDodge.ts',
  'src/features/island/islandInteractionFsm.ts',
  'src/features/island/livingMotion.ts',
  'src/features/island/modeNavBudget.ts',
  'src/features/island/notchPath.ts',
  'src/features/island/appSearch.ts',
  'src/features/island/weatherFormat.ts',
  'src/features/mail/mailFormat.ts',
  'src/features/expenses/expenseAnalytics.ts',
  'src/features/notifications/notificationFormat.ts',
  'src/features/notifications/agentFeedFormat.ts',
  'src/features/files/fileDropState.ts',
  'src/windows/pinImageZoom.ts'
]
const missingLogic = pureLogicModules.filter((p) => !fs.existsSync(path.join(root, p)))
check(missingLogic.length === 0, '全部核心纯逻辑 TS 模块完整保留', missingLogic.join(', '))

const desktopTs = fs.readFileSync(path.join(srcDir, 'lib', 'desktop', 'desktop.ts'), 'utf8')
check(
  desktopTs.includes('@tauri-apps/api/core') && !desktopTs.includes('MockHost'),
  'src/lib/desktop/desktop.ts 为纯 Tauri IPC 封装（零 Mock 分支）'
)
check(
  /particleEffects:\s*false/.test(desktopTs) && /startupSplash:\s*true/.test(desktopTs),
  'desktop.ts defaultIslandAppearance 默认关闭日常微粒且保持开机汇聚开启'
)
check(
  storeTs.includes('particleEffects: ui.islandAppearance.particleEffects === true') &&
    storeTs.includes('startupSplash: ui.islandAppearance.startupSplash !== false'),
  'store.ts 显式按 particleEffects === true 与 startupSplash !== false 归一化'
)

console.log(`\n状态层校验汇总：${passed} 项通过，${failed} 项失败`)
if (failed > 0) process.exit(1)
