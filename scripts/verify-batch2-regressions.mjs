/**
 * Item #200 批次 2（终批）回归与核心纯逻辑自动化单测：
 * 1. Cue Sounds 多选提示音引擎（17 预设全中文、mock AudioContext 全音色发声、冷却节流、会议模式静音、16 事件映射）；
 * 2. 消费页图表滚动滞回 + 过渡防抖锁（>28 收起 / <=8 展开 / 死区保持 / 短列表不乱缩 / 260ms 锁防抽搐）；
 * 3. 剪贴板智能识别（色值 hex/rgb/rgba/hsl/hsla、中英文验证码、URL、Windows 路径、误判防护）与绿底冲突根治断言；
 * 4. 控制台不忽略文件远程打包脚本；
 * 5. 分流规则行按钮顺序（编辑/删除在绿色开关左侧）与居中模态弹窗（Portal + data-island-floating-menu + 无行内表单）；
 * 6. 重复按钮去重与全仓搜索框高度防压扁断言；
 * 7. 红线检查（IslandContextMenu.tsx 零改动、src 目录下全部 ts/tsx 零 TODO/FIXME）。
 */
import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

async function importTsModule(relPath, extraMocks = {}) {
  const fullPath = path.join(ROOT, relPath)
  let source = fs.readFileSync(fullPath, 'utf8')
  for (const [spec, mockUrl] of Object.entries(extraMocks)) {
    source = source.replaceAll(`'${spec}'`, `'${mockUrl}'`).replaceAll(`"${spec}"`, `"${mockUrl}"`)
  }
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022
    }
  }).outputText
  const dataUrl = `data:text/javascript;base64,${Buffer.from(transpiled, 'utf8').toString('base64')}`
  return import(dataUrl)
}

function createMockAudioContext() {
  const stats = {
    resumes: 0,
    oscillators: 0,
    bufferSources: 0,
    filters: 0,
    startedNodes: [],
    masterGain: 1
  }
  const makeParam = (initial = 0) => ({
    value: initial,
    setValueAtTime(v) {
      this.value = v
    },
    linearRampToValueAtTime(v) {
      this.value = v
    },
    exponentialRampToValueAtTime(v) {
      this.value = v
    }
  })
  const ctx = {
    state: 'suspended',
    currentTime: 0.1,
    sampleRate: 24000,
    destination: { __dest: true },
    resume() {
      stats.resumes++
      this.state = 'running'
      return Promise.resolve()
    },
    createOscillator() {
      stats.oscillators++
      const node = {
        type: 'sine',
        detune: { value: 0 },
        frequency: makeParam(440),
        onended: null,
        connect() {
          return this
        },
        disconnect() {},
        start() {
          stats.startedNodes.push('osc')
        },
        stop() {}
      }
      return node
    },
    createGain() {
      const node = {
        gain: makeParam(1),
        connect() {
          return this
        },
        disconnect() {}
      }
      return node
    },
    createBiquadFilter() {
      stats.filters++
      return {
        type: 'lowpass',
        frequency: makeParam(1000),
        Q: { value: 1 },
        gain: { value: 0 },
        connect() {
          return this
        },
        disconnect() {}
      }
    },
    createBuffer(_ch, len) {
      const data = new Float32Array(len)
      return { getChannelData: () => data }
    },
    createBufferSource() {
      stats.bufferSources++
      return {
        buffer: null,
        onended: null,
        connect() {
          return this
        },
        disconnect() {},
        start() {
          stats.startedNodes.push('buf')
        },
        stop() {}
      }
    },
    createWaveShaper() {
      return {
        curve: null,
        oversample: '2x',
        connect() {
          return this
        },
        disconnect() {}
      }
    },
    createDynamicsCompressor() {
      return {
        threshold: { value: -18 },
        ratio: { value: 2.5 },
        attack: { value: 0.004 },
        release: { value: 0.12 },
        connect() {
          return this
        },
        disconnect() {}
      }
    }
  }
  return { ctx, stats }
}

test('Cue Sounds 引擎：17 中文预设全量可合成、冷却节流与会议模式静音', async () => {
  const eventsSource = read('src/lib/islandSoundEvents.ts')
  const eventsJs = ts.transpileModule(eventsSource, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const eventsUrl = `data:text/javascript;base64,${Buffer.from(eventsJs, 'utf8').toString('base64')}`

  const eventsMod = await import(eventsUrl)
  const cueMod = await importTsModule('src/lib/cueSounds.ts', {
    './islandSoundEvents': eventsUrl
  })

  // 预设目录 >= 16 个且含 silent 与全中文名称
  assert.ok(cueMod.CUE_SOUND_PRESETS.length >= 16)
  assert.ok(cueMod.CUE_SOUND_PRESETS.some((p) => p.id === 'silent'))
  for (const preset of cueMod.CUE_SOUND_PRESETS) {
    assert.match(preset.label, /[\u4e00-\u9fa5]/, `音色 ${preset.id} 名称应为中文`)
  }

  // 与 Rust SOUND_PRESET_IDS 白名单 100% 对齐
  const stateRs = read('src-tauri/src/state.rs')
  for (const preset of cueMod.CUE_SOUND_PRESETS) {
    assert.ok(
      stateRs.includes(`"${preset.id}"`),
      `Rust state.rs 缺少音色预设白名单：${preset.id}`
    )
  }

  // mock AudioContext 逐个试听全部 17 个音色零报错
  const { ctx, stats } = createMockAudioContext()
  cueMod.__setSoundAudioContextFactoryForTest(() => ctx)

  for (const preset of cueMod.CUE_SOUND_PRESETS) {
    const played = cueMod.playSoundPreset(preset.id, 70)
    if (preset.id === 'silent') {
      assert.equal(played, false)
    } else {
      assert.equal(played, true, `音色 ${preset.id} 应成功发声`)
    }
  }
  assert.ok(stats.resumes >= 1)
  assert.ok(stats.oscillators > 20)
  assert.ok(stats.bufferSources > 0)

  // 全部 16 个灵动岛事件都有合法分类映射
  const validCats = new Set([
    'orcaDone',
    'packDone',
    'notification',
    'copy',
    'success',
    'error',
    'meetingToggle'
  ])
  for (const kind of eventsMod.getIslandSoundEventCatalog()) {
    const cat = cueMod.mapIslandSoundEventToCategory(kind)
    assert.ok(validCats.has(cat), `事件 ${kind} 映射类别非法：${cat}`)
  }
  assert.equal(cueMod.mapIslandSoundEventToCategory('orca-blocked'), 'error')

  // 会议模式自动静音与冷却节流（切换会议隐身自身提示音必须放行反馈）
  const prefs = cueMod.defaultSoundPreferences()
  assert.equal(cueMod.shouldMuteForMeetingMode(prefs, true), true)
  assert.equal(cueMod.shouldMuteForMeetingMode({ ...prefs, muteInMeetingMode: false }, true), false)
  assert.equal(cueMod.playSoundForEvent('orca-done', prefs, true, 1000), false)
  assert.equal(cueMod.playSoundForEvent('meeting-mode-on', prefs, true, 1000), true, '开启会议隐身自身提示音严禁被自静音吞掉')
  assert.equal(cueMod.playSoundForEvent('meeting-mode-off', prefs, true, 1200), true, '关闭会议隐身提示音必须放行')
  assert.equal(cueMod.playSoundForEvent('orca-done', prefs, false, 1000), true)
  assert.equal(cueMod.playSoundForEvent('orca-done', prefs, false, 1050), false, '120ms 内应防连响')
  assert.equal(cueMod.playSoundForEvent('orca-done', prefs, false, 1200), true)

  // 轻量微音效独立开关
  assert.equal(cueMod.playUiMicroSound('tab', prefs, false, 2000), true)
  assert.equal(cueMod.playUiMicroSound('tab', prefs, false, 2030), false, '65ms 内微音效防连响')
  assert.equal(cueMod.playUiMicroSound('tab', { ...prefs, uiMicroSounds: false }, false, 3000), false)
  assert.equal(cueMod.playUiMicroSound('tab', prefs, true, 3000), false)
})

test('消费图表滚动伸缩：双阈值滞回与 260ms 过渡锁防抽搐', async () => {
  const mod = await importTsModule('src/features/expenses/expenseChartCollapse.ts')

  // 内容不足以滚动时绝不乱缩
  let r = mod.stepExpenseChartCollapse({
    collapsed: false,
    scrollTop: 50,
    scrollHeight: 220,
    clientHeight: 200,
    nowMs: 100,
    lockUntilMs: 0
  })
  assert.equal(r.collapsed, false)
  assert.equal(r.changed, false)

  // 下滚超过 28px 且溢出 >= 40px 时触发收起并上锁 260ms
  r = mod.stepExpenseChartCollapse({
    collapsed: false,
    scrollTop: 32,
    scrollHeight: 400,
    clientHeight: 180,
    nowMs: 100,
    lockUntilMs: 0
  })
  assert.equal(r.collapsed, true)
  assert.equal(r.changed, true)
  assert.equal(r.lockUntilMs, 360)

  // 过渡锁内即使回顶也不反向跳变
  r = mod.stepExpenseChartCollapse({
    collapsed: true,
    scrollTop: 0,
    scrollHeight: 400,
    clientHeight: 180,
    nowMs: 250,
    lockUntilMs: 360
  })
  assert.equal(r.collapsed, true)
  assert.equal(r.changed, false)

  // 锁解除后在死区 (8, 28] 保持收起不抽搐
  r = mod.stepExpenseChartCollapse({
    collapsed: true,
    scrollTop: 18,
    scrollHeight: 400,
    clientHeight: 180,
    nowMs: 400,
    lockUntilMs: 360
  })
  assert.equal(r.collapsed, true)
  assert.equal(r.changed, false)

  // 滚回 <= 8px 时平滑展开还原
  r = mod.stepExpenseChartCollapse({
    collapsed: true,
    scrollTop: 6,
    scrollHeight: 400,
    clientHeight: 180,
    nowMs: 400,
    lockUntilMs: 360
  })
  assert.equal(r.collapsed, false)
  assert.equal(r.changed, true)
})

test('剪贴板智能识别与划过闪绿底根治断言', async () => {
  const mod = await importTsModule('src/features/clipboard/clipSmartDetect.ts')

  // 色值
  assert.equal(mod.detectClipSmartKind('#44bc60')?.kind, 'color')
  assert.equal(mod.detectClipSmartKind('#fff')?.kind, 'color')
  assert.equal(mod.detectClipSmartKind('#44bc60cc')?.kind, 'color')
  assert.equal(mod.detectClipSmartKind('rgba(68, 188, 96, 0.5)')?.kind, 'color')
  assert.equal(mod.detectClipSmartKind('hsl(142, 48%, 50%)')?.kind, 'color')
  assert.equal(mod.detectClipSmartKind('rgb(300, 0, 0)'), null)

  // 验证码
  const otp1 = mod.detectClipSmartKind('【招商银行】您的验证码为 482910，5分钟内有效。')
  assert.equal(otp1?.kind, 'otp')
  assert.equal(otp1?.code, '482910')
  const otp2 = mod.detectClipSmartKind('Your verification code is A9K2M4')
  assert.equal(otp2?.kind, 'otp')
  assert.equal(otp2?.code, 'A9K2M4')
  assert.equal(mod.detectClipSmartKind('2026-12-29 订单金额 ¥1280.00'), null)

  // URL 与本地路径
  assert.equal(mod.detectClipSmartKind('https://example.com/path?a=1')?.kind, 'url')
  const pathHit = mod.detectClipSmartKind('"D:/codex/DesktopHub-Lite/README.md"')
  assert.equal(pathHit?.kind, 'path')
  assert.equal(pathHit?.path, 'D:\\codex\\DesktopHub-Lite\\README.md')

  // 绿底冲突源码断言
  const themeCustomCss = read('src/styles/theme-custom.css')
  assert.ok(themeCustomCss.includes(":not([data-dhl-part='clipboard-item'])"))
  assert.ok(themeCustomCss.includes('.is-kbd-focus'))

  const popover = read('src/features/clipboard/ClipboardPopover.tsx')
  assert.ok(!popover.includes('onMouseEnter={() => setActive(globalIdx)}'))
  assert.ok(popover.includes('copyOtpCode'))
  assert.ok(popover.includes('revealDetectedPath'))
  assert.ok(popover.includes('quickOcrClipImage'))

  const popup = read('src/features/clipboard/ClipboardPopupWindow.tsx')
  assert.ok(!popup.includes('onMouseEnter={() => setActiveIndex(idx)}'))
  assert.ok(popup.includes('handleCopyOtp'))
  assert.ok(popup.includes('handleOpenUrl'))
  assert.ok(popup.includes('handleRevealPath'))
  assert.ok(popup.includes('handlePinImage'))
  assert.ok(popup.includes('handleOcrImage'))
  assert.ok(
    popover.includes("title=\"贴图到屏幕最前\"") && /aria-label="贴图到屏幕最前"[\s\S]{0,500}贴图/.test(popover),
    'ClipboardPopover 图片行应使用清晰文字短钮「贴图」避免与置顶图标撞车'
  )
  assert.ok(
    popup.includes("title=\"贴图到桌面最前\"") && /aria-label="贴图到桌面最前"[\s\S]{0,500}贴图/.test(popup),
    'ClipboardPopupWindow 图片行应使用清晰文字短钮「贴图」避免与置顶图标撞车'
  )
})

test('控制台不忽略脚本、分流弹窗重排、去重按钮、搜索框高度与红线断言', async () => {
  // 控制台新脚本
  const packConsole = read('src/features/pack/PackConsole.tsx')
  assert.ok(packConsole.includes('不忽略任何更改'))
  assert.ok(packConsole.includes('skipRemoteIgnore'))

  // 分流规则行：启停开关常驻行尾，编辑/删除收进其右侧的行 ··· 菜单；编辑走侧板
  const rulesTab = read('src/features/routing/RulesManagementTab.tsx')
  assert.ok(!rulesTab.includes('<form'), '分流规则列表顶部不得再保留行内编辑表单')
  for (const [name, key, edit, remove] of [
    ['域名', 'pattern', 'onEditDomainRule(rule)', 'onRemoveDomainRule(rule)'],
    ['应用', 'processName', 'onEditAppRule(rule)', 'onRemoveAppRule(rule)']
  ]) {
    const order = [`启停 \${rule.${key}}`, `\${rule.${key}} 更多操作`, `onSelect: () => ${edit}`, `onSelect: () => void ${remove}`].map((s) => rulesTab.indexOf(s))
    assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), `${name}规则行尾应依次为启停开关、··· 菜单（编辑、删除）`)
  }

  const modal = read('src/features/routing/RuleEditorModal.tsx')
  // 规则编辑由 body Portal 居中模态改为面板内 overlay 侧板：须挂在 QuietPreviewLayout 覆盖层内、级联选择器打开时暂停 Esc
  assert.ok(modal.includes('<QuietPreviewSheet') && modal.includes('mode="overlay"'))
  assert.ok(modal.includes('useEscapeLayer(open && !suspended'))
  const routingPanel = read('src/features/routing/FlClashRoutingPanel.tsx')
  assert.ok(routingPanel.includes('<QuietPreviewLayout') && routingPanel.includes('suspended={Boolean(vm.pickerState)}'))
  assert.ok(modal.includes('data-island-floating-menu="true"'))

  // 去重按钮
  const fileShelf = read('src/features/files/FileShelf.tsx')
  assert.ok(!fileShelf.includes('<span>选择文件</span>'), '文件中转虚线拖放栏不得重复放置「选择文件」按钮')
  const launcher = read('src/features/island/components/IslandAppLauncher.tsx')
  // 「清空」收进中转页 ··· 菜单：为空或忙碌时禁用；页签数字在空且未选中时不显示
  assert.ok(launcher.includes('disabled: shelfSummary.count === 0 || shelfSummary.busy'))
  assert.ok(launcher.includes("(activeTab === 'shelf' || shelfSummary.count > 0) && ("))

  // Item #201 回归防线：会议隐身 0px 零跳宽、消费列表不劫持滚动、RbCounter 签名切换同步清节流
  const lockMod = await importTsModule('src/features/island/capsuleLockMetrics.ts')
  const baseLockCfg = {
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
    peripheralSlotCount: 2
  }
  assert.equal(
    lockMod.capsuleLockedWidth('standard', 1, 0, 1920, { ...baseLockCfg, hasMeetingMode: true }),
    lockMod.capsuleLockedWidth('standard', 1, 0, 1920, baseLockCfg),
    '开启/关闭会议隐身不得改变收起态静态锁宽'
  )
  const expensesPanelSrc = read('src/features/expenses/ExpensesPanel.tsx')
  assert.ok(
    expensesPanelSrc.includes('ref={listStageRef} className="flex shrink-0 flex-col [overflow-x:clip]"'),
    'ExpensesPanel listStageRef 不得使用 flex-1 min-h-0 overflow-x-hidden 劫持外层滚动'
  )
  const rbCounterSrc = read('src/components/rb/RbCounter.tsx')
  assert.ok(
    rbCounterSrc.includes('clearTimeout(throttleTimerRef.current)') && rbCounterSrc.includes('setDisplayValue(safeInput)'),
    'RbCounter 切换 signature 时必须立即同步显示值并清理节流定时器'
  )

  // 搜索框高度防压扁
  const sticky = read('src/features/sticky/StickyNotesView.tsx')
  assert.ok(sticky.includes('history-search lg-glass-input flex w-full flex-none items-center gap-1.5 h-7 min-h-[28px]'))
  const themeCustomCss = read('src/styles/theme-custom.css')
  assert.ok(!themeCustomCss.includes('height: var(--layout-input-h, auto)'))
  assert.ok(themeCustomCss.includes("[data-layout-input-h='1']"))

  // 红线 1：IslandContextMenu.tsx 相对批次 1 零变更
  const diffOut = execSync(
    'git diff e1bd082f0d46e16a1c0d6a0acfa0db89a9f7b2b7 -- src/features/island/components/IslandContextMenu.tsx',
    { cwd: ROOT, encoding: 'utf8' }
  ).trim()
  assert.equal(diffOut, '', '严禁修改 IslandContextMenu.tsx')

  // 红线 2：src/**/*.{ts,tsx} 零 TODO / FIXME
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (/\.(ts|tsx)$/.test(ent.name)) {
        const text = fs.readFileSync(full, 'utf8')
        assert.ok(!/\b(TODO|FIXME)\b/.test(text), `禁止在 ${full} 中写入 TODO/FIXME`)
      }
    }
  }
  walk(path.join(ROOT, 'src'))
})
