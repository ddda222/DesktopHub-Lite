#!/usr/bin/env node
/**
 * Item #200 批次 1（10 项改造）针对性回归单测：
 * 1. 滚字数字解析器（rollingFormat）与 RbCounter 紧凑锁宽/纯值复制契约 + 收起态/分流/控制台全接入
 * 2. CPU/GPU/RAM 小表盘阻尼摆动与 >80% 暖色 / >90% 警示红语义分级
 * 3. 展开态零遮挡顶栏提示条 + islandSoundEvents 类型化事件总线（订阅/广播/异常隔离/退订）
 * 4. 会议模式状态指示（收起态微图标 0px 抖动 + 展开态更多菜单开关）
 * 5. 收起态 7 项自由勾选（showClock 全链路同步 + 允许全关 + 对称静息指示）
 * 6. 独立透明副窗有界安全阴影（--subwin-outer-shadow）、>=12px 留白、Rust 透明/DWM 护卫与 Win+V 裸输入高权重锁死
 * 7. 消费页及全分类展开/收起防闪（is-collapsing 锁高、useLayoutEffect、无 blur(3.5px)、无 content-visibility:auto、挂载 ref=entranceKey）
 * 8. ThemedSelect 滑块与选中行等宽同步（offsetLeft/offsetWidth + ResizeObserver）
 * 9. DesktopFilesTab 列表+网格平滑垂直滚轮滚动（OverlayScrollbarRail + RbGradualBlur）及分页列表 measureChildren=true
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import assert from 'node:assert/strict'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

async function loadTs(rel) {
  const raw = read(rel)
  const js = stripTypeScriptTypes(raw, { mode: 'transform' })
  const url = `data:text/javascript;base64,${Buffer.from(js, 'utf8').toString('base64')}`
  return import(url)
}

test('1. 滚字数字解析器与全软件动态数字统一接入 RbCounter', async () => {
  const fmt = await loadTs('src/components/rb/rollingFormat.ts')
  assert.deepEqual(fmt.parseClockParts('09:05'), { hours: 9, minutes: 5 })
  assert.equal(fmt.parseClockParts('--:--'), null)
  assert.deepEqual(fmt.parseCountdownParts('01:24'), { hours: null, minutes: 1, seconds: 24 })
  assert.deepEqual(fmt.parseCountdownParts('1:02:03'), { hours: 1, minutes: 2, seconds: 3 })

  const speedK = fmt.parseSpeedForRolling('2K/s')
  assert.equal(speedK?.value, 2)
  assert.equal(speedK?.decimals, 0)
  assert.equal(speedK?.suffix, 'K/s')

  const speedM = fmt.parseSpeedForRolling('14.5M/s')
  assert.equal(speedM?.value, 14.5)
  assert.equal(speedM?.decimals, 1)
  assert.equal(speedM?.suffix, 'M/s')

  const bytesG = fmt.splitBytesForRolling(2.5 * 1024 * 1024 * 1024)
  assert.equal(bytesG.suffix, ' GB')
  assert.equal(bytesG.value, 2.5)

  const counterSrc = read('src/components/rb/RbCounter.tsx')
  assert.ok(counterSrc.includes('compact?: boolean'), 'RbCounter 必须支持 compact 锁宽模式')
  assert.ok(counterSrc.includes('padTo?: number'), 'RbCounter 必须支持 padTo 补零参数')
  assert.ok(counterSrc.includes('rb-counter__copy'), 'RbCounter 必须保留纯值复制保护')

  for (const rel of [
    'src/features/island/components/WeatherBadge.tsx',
    'src/features/island/components/IslandCapsuleBar.tsx',
    'src/features/island/TelemetryCapsuleReadout.tsx',
    'src/features/island/components/PeripheralBatteryChip.tsx',
    'src/features/routing/RoutingHeaderAndModals.tsx',
    'src/features/routing/TrafficChartView.tsx',
    'src/features/pack/PackConsole.tsx'
  ]) {
    assert.ok(read(rel).includes('RbCounter'), `${rel} 必须接入 RbCounter 滚字组件`)
  }
  assert.ok(read('src/features/routing/useFlClashRouting.ts').includes('peakDownloadBps'))
})

test('2. 顶部小表盘阻尼摆动与 >80% 暖色 / >90% 警示红语义分级', async () => {
  const tel = await loadTs('src/features/island/telemetryReadout.ts')
  assert.equal(tel.resolveTelemetryLoadLevel(79), 'normal')
  assert.equal(tel.resolveTelemetryLoadLevel(80), 'normal')
  assert.equal(tel.resolveTelemetryLoadLevel(81), 'warm')
  assert.equal(tel.resolveTelemetryLoadLevel(90), 'warm')
  assert.equal(tel.resolveTelemetryLoadLevel(91), 'hot')
  assert.equal(tel.resolveTelemetryLoadLevel(40, 'hot'), 'hot')
  assert.equal(tel.resolveTelemetryLoadLevel(40, 'warm'), 'warm')

  const css = read('src/features/island/styles/island-subcomponents.css')
  assert.ok(css.includes('.tel-seg.level-warm') && css.includes('var(--warning)'))
  assert.ok(css.includes('.tel-seg.level-hot') && css.includes('var(--danger)'))
  assert.ok(css.includes('cubic-bezier(0.34, 1.32, 0.64, 1)'))
  assert.ok(css.includes('.tel-gauge-needle'))
})

test('3. 展开态彻底取消挡顶栏分类提示条 + islandSoundEvents 事件总线可用', async () => {
  const bus = await loadTs('src/lib/islandSoundEvents.ts')
  const catalog = bus.getIslandSoundEventCatalog()
  assert.ok(catalog.includes('orca-done') && catalog.includes('orca-waiting') && catalog.includes('orca-blocked'))
  assert.ok(catalog.includes('meeting-mode-on') && catalog.includes('meeting-mode-off'))
  assert.ok(catalog.includes('pack-done') && catalog.includes('pack-error') && catalog.includes('copy-success'))

  const received = []
  const offBad = bus.subscribeIslandSoundEvent(() => {
    throw new Error('模拟订阅方异常')
  })
  const offOk = bus.subscribeIslandSoundEvent((evt) => received.push(evt))
  bus.emitIslandSoundEvent('orca-done', { summary: '批次 1 测试', source: 'orca', expanded: true })
  offBad()
  offOk()
  bus.emitIslandSoundEvent('copy-success')
  assert.equal(received.length, 1, '退订后不得再收到事件，且异常订阅方不得阻断其他订阅方')
  assert.equal(received[0].kind, 'orca-done')
  assert.equal(received[0].expanded, true)

  const entrySrc = read('src/features/island/IslandEntry.tsx')
  assert.ok(!entrySrc.includes('capsule-receipt-stage'), 'IslandEntry 严禁再渲染展开态 capsule-receipt-stage')
  assert.ok(!entrySrc.includes('hasExpandedReceipt'), 'IslandEntry 不应保留 hasExpandedReceipt')

  const pulseSrc = read('src/features/island/composables/useNotificationPulse.ts')
  assert.ok(!pulseSrc.includes('pushToast('), 'useNotificationPulse 不得在展开态调用 pushToast')
  assert.ok(pulseSrc.includes('emitIslandSoundEvent'))

  const capTelSrc = read('src/features/island/composables/useCapsuleTelemetry.ts')
  assert.ok(capTelSrc.includes('emitIslandSoundEvent'))
  assert.ok(!read('src/features/island/styles/island-subcomponents.css').includes('.capsule-receipt-stage'))
})

test('4. 会议模式状态指示与收起态 7 项自由勾选（含 showClock 与全关保底）', async () => {
  const lockMod = await loadTs('src/features/island/capsuleLockMetrics.ts')
  const baseAll = {
    shape: 'floating',
    hasWeather: true,
    hasClock: true,
    hasMeetingMode: false,
    telemetryEnabled: true,
    telemetryNet: true,
    telemetryCpu: true,
    telemetryGpu: true,
    telemetryMemory: true,
    telemetryStyle: 'gauge',
    peripheralSlotCount: 2
  }
  const wNormal = lockMod.capsuleLockedWidth('standard', 1, 0, 1920, baseAll)
  const wMeeting = lockMod.capsuleLockedWidth('standard', 1, 0, 1920, { ...baseAll, hasMeetingMode: true })
  const wAllOff = lockMod.capsuleLockedWidth('standard', 1, 0, 1920, {
    ...baseAll,
    hasWeather: false,
    hasClock: false,
    telemetryNet: false,
    telemetryCpu: false,
    telemetryGpu: false,
    telemetryMemory: false,
    peripheralSlotCount: 0
  })
  assert.ok(wMeeting >= wNormal, '开启会议模式后静态锁宽应稳定覆盖 18px 指示槽')
  assert.ok(wAllOff >= lockMod.CAPSULE_LOCK_BASE_WIDTH, '7 项全关时应保留稳固极简胶囊宽度不塌陷')

  assert.ok(read('src/lib/desktop/desktop.ts').includes('showClock: boolean'))
  assert.ok(read('src/store.ts').includes('showClock: ui.islandAppearance.showClock !== false'))
  assert.ok(read('src/features/settings/appearanceSync.ts').includes("'showClock'"))
  assert.ok(read('src/features/island/components/IslandToolbar.tsx').includes('会议隐身'))
  assert.ok(read('src/features/island/components/IslandToolbar.tsx').includes('meeting-mode-dot'))
  assert.ok(read('src/features/island/components/IslandCapsuleBar.tsx').includes('capsule-meeting-badge'))
  assert.ok(read('src/features/island/components/IslandCapsuleBar.tsx').includes('capsule-minimal-rest-dot'))

  const settingsSrc = read('src/features/settings/DesktopFeatures.tsx')
  for (const label of ['天气', '时间', '网速', 'CPU', 'GPU', 'RAM', '外设电量']) {
    assert.ok(settingsSrc.includes(label), `DesktopFeatures 必须包含收起态显示项：${label}`)
  }
  assert.ok(!settingsSrc.includes('请至少选择一项指标'), '不得再阻止取消勾选全部系统指标')
  assert.ok(!read('src-tauri/src/desktop_features.rs').includes('请至少勾选一项系统指标'))
})

test('5. 独立透明副窗防灰方底与 Win+V 搜索框裸输入高权重锁死', () => {
  assert.ok(read('src/styles/tokens.css').includes('--subwin-outer-shadow:'))
  assert.ok(read('src/styles/lumina-theme.css').includes('--subwin-outer-shadow:'))
  assert.ok(read('src/lib/theme-custom/applyVars.ts').includes("'--subwin-outer-shadow'"))
  assert.ok(read('src/styles/desk-theme.css').includes('var(--subwin-outer-shadow)'))
  assert.ok(read('src/features/settings/settings.css').includes('var(--subwin-outer-shadow'))
  assert.ok(read('src/features/clipboard/clipboard-popup.css').includes('var(--subwin-outer-shadow)'))
  assert.ok(read('src/features/switcher/alt-tab-switcher.css').includes('var(--subwin-outer-shadow)'))

  for (const rel of [
    'src/windows/StickyNoteWindow.tsx',
    'src/windows/TranslationWindow.tsx',
    'src/windows/QuickLookWindow.tsx',
    'src/windows/ImagePreviewWindow.tsx',
    'src/windows/PinImageWindow.tsx',
    'src/windows/PopWindow.tsx'
  ]) {
    assert.ok(read(rel).includes('p-3'), `${rel} 透明安全留白必须 >= 12px (p-3)`)
  }
  assert.ok(read('src/windows/ImagePreviewWindow.tsx').includes('STAGE_CHROME_PAD = 54'))

  for (const rel of [
    'src-tauri/src/sticky_notes.rs',
    'src-tauri/src/pin_image.rs',
    'src-tauri/src/quick_look.rs',
    'src-tauri/src/image_preview.rs',
    'src-tauri/src/windows.rs'
  ]) {
    const src = read(rel)
    assert.ok(src.includes('set_background_color(Some(tauri::window::Color(0, 0, 0, 0)))'), `${rel} 必须设置透明底色`)
    assert.ok(src.includes('install_transparent_popup_guard(&window, false)'), `${rel} 必须安装防闪黑守卫`)
  }

  assert.ok(read('src/lib/theme-custom/customCssInjector.ts').includes(':root:root #app :is(.lg-glass-input'))
  assert.ok(read('src/styles/theme-custom.css').includes(":root:root[data-theme='custom'][data-theme-custom='1'] #app"))
  assert.ok(read('src/features/clipboard/clipboard-popup.css').includes('border-width: 0 !important'))
})

test('6. 消费页及全 10 分类展开/收起防闪', () => {
  const baseCss = read('src/features/island/styles/island-base.css')
  assert.ok(baseCss.includes('.island.is-collapsing > .island-body-shell > .expanded-content'))
  const geoSrc = read('src/features/island/composables/useIslandGeometry.ts')
  assert.ok(!geoSrc.includes("blur(3.5px)"), '展开动效严禁使用 blur(3.5px)')
  assert.ok(geoSrc.includes('useLayoutEffect(() => {'))
  assert.ok(!read('src/features/expenses/expenses.css').includes('content-visibility: auto'))
  assert.ok(read('src/components/rb/RbContextMeterRing.tsx').includes('useRef<string>(entranceKey)'))
  assert.ok(read('src/components/rb/RbDailyBarRibbon.tsx').includes('useRef<string>(entranceKey)'))
})

test('7. ThemedSelect 滑块与选中项等宽对齐', () => {
  const glideSrc = read('src/components/rb/useGlideHighlight.ts')
  assert.ok(glideSrc.includes('target.offsetLeft') && glideSrc.includes('target.offsetWidth'))
  assert.ok(glideSrc.includes('ResizeObserver'))
})

test('8. DesktopFilesTab 列表+网格滚轮滚动与全分类分页列表 measureChildren=true', () => {
  const dfSrc = read('src/features/island/components/DesktopFilesTab.tsx')
  assert.ok(!dfSrc.includes('PagedStrip'), 'DesktopFilesTab 不得再被 PagedStrip 截断死锁滚轮')
  assert.ok(dfSrc.includes('OverlayScrollbarRail') && dfSrc.includes('RbGradualBlur'))
  assert.ok(dfSrc.includes('overflow-y-auto') && dfSrc.includes('useDirectionalStagger'))
  // 文件中转网格与列表都改为滚动：不再分页，细滚动条各一条，键盘移动选中时滚进可视区
  const shelfSrc = read('src/features/files/FileShelf.tsx')
  assert.ok(!shelfSrc.includes('PagedStrip') && !shelfSrc.includes('useContainerPageSize('), 'FileShelf 改滚动后不得残留分页')
  assert.equal((shelfSrc.match(/<OverlayScrollbarRail /g) ?? []).length, 2, 'FileShelf 网格与列表应各有一条悬浮细滚动条')
  assert.ok(shelfSrc.includes("scrollIntoView({ block: 'nearest' })"), 'FileShelf 键盘移动选中后应滚进可视区')
  // 控制台两个列表改为滚动列表：不再分页，滚轮直接滚动，键盘移动选中时滚进可视区
  for (const rel of ['src/features/pack/PackConsole.tsx', 'src/features/pack/PortSentinel.tsx']) {
    const src = read(rel)
    assert.ok(!src.includes('PagedStrip') && !src.includes('.onWheel'), `${rel} 改滚动列表后不得残留分页或劫持滚轮`)
    assert.ok(src.includes('calm-scroll') && src.includes('OverlayScrollbarRail'), `${rel} 应为滚动列表 + 悬浮细滚动条`)
    assert.ok(src.includes("scrollIntoView({ block: 'nearest' })"), `${rel} 键盘移动选中后应滚进可视区`)
  }
})
