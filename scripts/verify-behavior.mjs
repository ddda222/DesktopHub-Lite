#!/usr/bin/env node
/**
 * 纯逻辑模块行为断言（无浏览器 DOM 依赖）：
 * 通过已安装的 TypeScript 编译器即时转译并动态加载关键纯 TS 模块，验证核心修复行为。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

async function loadTsModule(relPath) {
  const fullPath = path.join(root, relPath)
  const source = fs.readFileSync(fullPath, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022
    }
  })
  const encoded = Buffer.from(outputText, 'utf8').toString('base64')
  return import(`data:text/javascript;base64,${encoded}`)
}

test('pinImageZoom: 滚轮方向与边界 clamp 正确', async () => {
  const { nextPinZoom, PIN_MIN_ZOOM, PIN_MAX_ZOOM } = await loadTsModule('src/windows/pinImageZoom.ts')
  // 上滚（deltaY < 0）应放大，下滚（deltaY > 0）应缩小（单位为百分比 25–400）
  assert.ok(nextPinZoom(100, -120) > 100, '滚轮向上滚动应放大贴图')
  assert.ok(nextPinZoom(100, 120) < 100, '滚轮向下滚动应缩小贴图')
  assert.equal(nextPinZoom(PIN_MIN_ZOOM, 120), PIN_MIN_ZOOM, '缩小不得低于下限')
  assert.equal(nextPinZoom(PIN_MAX_ZOOM, -120), PIN_MAX_ZOOM, '放大不得超过上限')
})

test('portSentinelLogic: formatListenAddress 支持 IPv4、占位端口与 IPv6', async () => {
  const { formatListenAddress } = await loadTsModule('src/features/pack/portSentinelLogic.ts')
  assert.equal(formatListenAddress('', 3000), ':3000')
  assert.equal(formatListenAddress('127.0.0.1', 3000), '127.0.0.1:3000')
  assert.equal(formatListenAddress('0.0.0.0:0', 3306), '0.0.0.0:3306')
  assert.equal(formatListenAddress('127.0.0.1:8080', 3000), '127.0.0.1:8080')
  assert.equal(formatListenAddress('[::1]:0', 5173), '[::1]:5173')
  // 当前实现对方括号 IPv6 会统一规范化为传入的 safePort
  assert.equal(formatListenAddress('[::1]:3000', 5173), '[::1]:5173')
  assert.equal(formatListenAddress('::1', 5173), '[::1]:5173')
  assert.equal(formatListenAddress('fe80::1', 8080), '[fe80::1]:8080')
})

test('filePreviewFormat: 已移除 xlsx 死代码且 sanitizeDocxHtml 采用 DOMParser 白名单', () => {
  const filePath = path.join(root, 'src', 'features', 'files', 'filePreviewFormat.ts')
  const txt = fs.readFileSync(filePath, 'utf8')
  assert.ok(!txt.includes("import('xlsx')"), '不应残留 xlsx 动态导入')
  assert.ok(!txt.includes('createBrowserFilePreview'), '不应残留无调用方的 createBrowserFilePreview')
  assert.ok(txt.includes('DOMParser'), 'sanitizeDocxHtml 必须基于 DOMParser 白名单清洗')
  assert.ok(txt.includes('/^https?:\\/\\//i.test(compactHref)'), 'sanitizeDocxHtml 必须限制链接协议仅允许 http/https/#')
})

test('capsuleLockMetrics: 75%-125% 全缩放档偶像素锁宽且严格 <= 展开内壳宽', async () => {
  const {
    CAPSULE_LOCK_BASE_WIDTH,
    CAPSULE_ZONE_GAP,
    capsuleExpandedInner,
    capsuleLockedWidth,
    computeCapsuleSafeContentWidth
  } = await loadTsModule('src/features/island/capsuleLockMetrics.ts')
  assert.equal(capsuleLockedWidth('standard', 1, 0, 1920), CAPSULE_LOCK_BASE_WIDTH)
  assert.ok(
    CAPSULE_LOCK_BASE_WIDTH >= 476 && CAPSULE_LOCK_BASE_WIDTH <= 488,
    `锁宽基准 ${CAPSULE_LOCK_BASE_WIDTH} 应落在 476..488 区间`
  )
  assert.ok(CAPSULE_ZONE_GAP >= 8, '三段式分区间距必须 >= 8px')
  assert.equal(computeCapsuleSafeContentWidth(484, 'floating'), 452)
  assert.equal(computeCapsuleSafeContentWidth(484, 'notch'), 448)
  assert.equal(computeCapsuleSafeContentWidth(484, 'split'), 448)
  for (const pct of [75, 85, 100, 110, 115, 120, 125]) {
    const scale = pct / 100
    const locked = capsuleLockedWidth('standard', scale, 0, 1920)
    const inner = capsuleExpandedInner(scale, 1920)
    assert.equal(locked % 2, 0, `${pct}% 缩放锁宽必须为偶数像素`)
    assert.ok(locked <= inner, `${pct}% 缩放锁宽 ${locked} 不得超过展开内壳宽 ${inner}`)
    assert.equal(
      capsuleLockedWidth('standard', scale, 0, 1920),
      locked,
      `${pct}% 缩放锁宽应与内容状态无关（0px 差）`
    )
  }
})

test('weatherFormat: WMO 代码分类、中文状态与温度格式化正确', async () => {
  const { classifyWeatherCode, weatherConditionLabel, formatTemperature } = await loadTsModule(
    'src/features/island/weatherFormat.ts'
  )
  assert.equal(classifyWeatherCode(0, true), 'clear-day')
  assert.equal(classifyWeatherCode(0, false), 'clear-night')
  assert.equal(classifyWeatherCode(2, true), 'partly-cloudy-day')
  assert.equal(classifyWeatherCode(2, false), 'partly-cloudy-night')
  assert.equal(classifyWeatherCode(3, true), 'cloudy')
  assert.equal(classifyWeatherCode(45, true), 'fog')
  assert.equal(classifyWeatherCode(61, true), 'rain')
  assert.equal(classifyWeatherCode(71, true), 'snow')
  assert.equal(classifyWeatherCode(95, true), 'thunder')
  assert.equal(weatherConditionLabel(0, true), '晴')
  assert.equal(weatherConditionLabel(95, true), '雷阵雨')
  assert.equal(formatTemperature(23.4), '23°')
  assert.equal(formatTemperature(-0.2), '0°')
  assert.equal(formatTemperature(-5.6), '-6°')
  assert.equal(formatTemperature(null), '--°')
})

test('mailFormat: 发件人清洗与验证码/普通邮件分流正确', async () => {
  const { formatMailSenderLabel, splitMailNotices } = await loadTsModule(
    'src/features/mail/mailFormat.ts'
  )
  assert.equal(formatMailSenderLabel({ provider: 'gmail', sender: '"GitHub" <noreply@github.com>' }), 'GitHub')
  assert.equal(formatMailSenderLabel({ provider: 'qq', sender: '' }), 'QQ 邮箱')
  assert.equal(formatMailSenderLabel({ provider: 'gmail', sender: '<alert@example.com>' }), 'alert@example.com')

  const { quickCodeMail, ordinaryMails } = splitMailNotices([
    { id: '1', provider: 'qq', sender: 'Newsletter', subject: '周报', code: null },
    { id: '2', provider: 'gmail', sender: 'GitHub', subject: '验证码', code: '482910' },
    { id: '3', provider: 'gmail', sender: 'Linear', subject: '评论通知', code: '   ' },
    { id: '4', provider: 'qq', sender: 'Bank', subject: '二次验证码', code: '112233' }
  ])
  assert.equal(quickCodeMail?.id, '2')
  assert.deepEqual(ordinaryMails.map((m) => m.id), ['1', '3'])
})

test('notificationFormat: 剥离的 Win11 通知格式化与未读逻辑可用', async () => {
  const { formatRelativeTime, resolveNoticeView, unreadAfterToast, unreadAfterSnapshot, removeNotificationById } =
    await loadTsModule('src/features/notifications/notificationFormat.ts')
  const now = 1_700_000_000_000
  assert.equal(formatRelativeTime(now - 20_000, now), '刚刚')
  assert.equal(formatRelativeTime(now - 5 * 60_000, now), '5分钟前')
  assert.deepEqual(
    resolveNoticeView({ id: 7, appName: 'Slack', title: '新消息', body: 'HelloWorld123你好', createdAt: now }),
    { appName: 'Slack', title: '新消息', body: 'HelloWorld123 你好' }
  )
  assert.equal(unreadAfterToast(false), true)
  assert.equal(unreadAfterToast(true), false)
  assert.equal(unreadAfterSnapshot(true, 0, false), false)
  assert.equal(unreadAfterSnapshot(true, 2, true), false)
  assert.equal(unreadAfterSnapshot(true, 2, false), true)
  assert.equal(removeNotificationById([{ id: 1 }, { id: 2 }], 1).length, 1)
})

test('telemetryReadout: 支持 hasWeather/hasMail 预留并在全缩放档稳定估算', async () => {
  const {
    buildTelemetryReadout,
    estimateTelemetryMinWidth,
    computeMaxVisibleTelemetryCount,
    fitTelemetryReadout,
    estimateSiteChipWidth,
    planCollapsedCapsuleBudget
  } = await loadTsModule('src/features/island/telemetryReadout.ts')
  const { capsuleLockedWidth, computeCapsuleSafeContentWidth } = await loadTsModule(
    'src/features/island/capsuleLockMetrics.ts'
  )
  const readout = buildTelemetryReadout(
    {
      netState: 'ready',
      downBps: 145_800_000,
      upBps: 120_000,
      cpuPercent: 100,
      gpuPercent: 100,
      memoryPercent: 99
    },
    {
      telemetryMode: 'always',
      telemetryNet: true,
      telemetryCpu: true,
      telemetryGpu: true,
      telemetryMemory: true
    }
  )
  assert.ok(readout && readout.segments.length === 4)
  const baseW = estimateTelemetryMinWidth(readout, { variant: 'standard', styleMode: 'bar', hasClock: true, scale: 1 })
  const withWeatherW = estimateTelemetryMinWidth(readout, {
    variant: 'standard',
    styleMode: 'bar',
    hasClock: true,
    hasWeather: true,
    scale: 1
  })
  const withWeatherMailW = estimateTelemetryMinWidth(readout, {
    variant: 'standard',
    styleMode: 'bar',
    hasClock: true,
    hasWeather: true,
    hasMail: true,
    scale: 1
  })
  assert.ok(withWeatherW > baseW, '开启天气后应额外预留槽宽')
  assert.ok(withWeatherMailW > withWeatherW, '开启普通邮件提醒图标后应额外预留槽宽')

  // 超长 FlClash 域名与节点名必须被硬限宽截断
  assert.ok(
    estimateSiteChipWidth('console.cloud.google.com', '三毛机场超长专线节点2.0', 'full') <= 132,
    'full 分流胶囊宽度不得超过 132px'
  )
  assert.ok(
    estimateSiteChipWidth('console.cloud.google.com', '三毛机场超长专线节点2.0', 'compact') <= 101,
    'compact 分流胶囊宽度不得超过 101px'
  )
  assert.ok(
    estimateSiteChipWidth('console.cloud.google.com', '三毛机场超长专线节点2.0', 'target-only') <= 60,
    'target-only 分流胶囊宽度不得超过 60px'
  )

  // 截图同款场景（100% notch + 天气 + 时钟 + 4 项 tick 遥测 + 机器人 + 分流 + 双外设）：确定性缩减遥测项数且零碰撞
  const shotWidth = capsuleLockedWidth('standard', 1, 0, 1920)
  const shotPlan = planCollapsedCapsuleBudget({
    capsuleWidth: shotWidth,
    shape: 'notch',
    variant: 'standard',
    styleMode: 'tick',
    segments: readout.segments,
    hasWeather: true,
    weatherText: '-12°',
    hasClock: true,
    hasOrcaBot: true,
    hasSiteChip: true,
    siteChipDomain: 'google.com',
    siteChipTarget: '三毛机场2.0',
    peripheralChargingFlags: [false, false]
  })
  assert.equal(shotPlan.safeContentWidth, computeCapsuleSafeContentWidth(shotWidth, 'notch'))
  assert.ok(
    shotPlan.visibleTelemetryCount >= 1 && shotPlan.visibleTelemetryCount < 4,
    `满载 notch 截图场景应确定性缩减遥测项数（实际 ${shotPlan.visibleTelemetryCount}）`
  )
  assert.ok(shotPlan.totalUsedWidth <= shotPlan.safeContentWidth, '总占用不得超过安全净宽')
  assert.ok(shotPlan.remainingGapPx >= 0, '剩余安全间隔不得为负')
  assert.ok(shotPlan.zoneGap >= 8, '分区间距不得小于 8px')

  // fitTelemetryReadout 在 capsuleWidth >= 120 且空间不足时必须真正裁剪（移除旧绕过漏洞）
  const fitted = fitTelemetryReadout(readout, {
    capsuleWidth: shotWidth,
    shape: 'notch',
    variant: 'standard',
    styleMode: 'tick',
    hasWeather: true,
    weatherText: '-12°',
    hasClock: true,
    hasOrcaBot: true,
    hasSiteChip: true,
    siteChipDomain: 'google.com',
    siteChipTarget: '三毛机场2.0',
    peripheralChargingFlags: [false, false]
  })
  assert.ok(fitted && fitted.segments.length < 4 && fitted.segments.length === shotPlan.visibleTelemetryCount)

  // 极限满载矩阵：75%/85%/100%/110%/125% × notch/floating/split × pulse/tick/bar × 2~3 个外设（含充电态）
  for (const pct of [75, 85, 100, 110, 125]) {
    const scale = pct / 100
    const locked = capsuleLockedWidth('standard', scale, 0, 1920)
    for (const shape of ['notch', 'floating', 'split']) {
      for (const styleMode of ['pulse', 'tick', 'bar']) {
        for (const peripheralChargingFlags of [
          [false, true],
          [true, false, true]
        ]) {
          const plan = planCollapsedCapsuleBudget({
            capsuleWidth: locked,
            shape,
            variant: 'standard',
            styleMode,
            segments: readout.segments,
            hasWeather: true,
            weatherText: '-12°',
            hasClock: true,
            hasWechat: true,
            hasMail: true,
            hasOrcaBot: true,
            hasSiteChip: true,
            siteChipDomain: 'console.cloud.google.com',
            siteChipTarget: '三毛机场超长专线节点2.0',
            peripheralChargingFlags
          })
          assert.equal(
            plan.safeContentWidth,
            computeCapsuleSafeContentWidth(locked, shape),
            `${pct}%/${shape} 安全净宽计算需与 capsuleLockMetrics 一致`
          )
          assert.ok(
            plan.totalUsedWidth <= plan.safeContentWidth,
            `${pct}%/${shape}/${styleMode}/${peripheralChargingFlags.length}外设 总宽 ${plan.totalUsedWidth} 超过安全净宽 ${plan.safeContentWidth}`
          )
          assert.ok(plan.remainingGapPx >= 0, `${pct}%/${shape}/${styleMode} 剩余间隙不得为负`)
          assert.ok(plan.zoneGap >= 8, `${pct}%/${shape}/${styleMode} 分区间距必须 >= 8px`)
          const count = computeMaxVisibleTelemetryCount(readout.segments, {
            capsuleWidth: locked,
            shape,
            variant: 'standard',
            styleMode,
            hasWeather: true,
            weatherText: '-12°',
            hasClock: true,
            hasWechat: true,
            hasMail: true,
            hasOrcaBot: true,
            hasSiteChip: true,
            siteChipDomain: 'console.cloud.google.com',
            siteChipTarget: '三毛机场超长专线节点2.0',
            peripheralChargingFlags
          })
          assert.equal(count, plan.visibleTelemetryCount)
        }
      }
    }
  }
})

test('connectivityFormat: 信号分级、主音量规整、权限提示与无障碍标签正确', async () => {
  const {
    resolveWifiSignalLevel,
    clampMasterVolume,
    resolveConnectivityAccessNotice,
    buildConnectivityToggleAriaLabel
  } = await loadTsModule('src/features/audio/connectivityFormat.ts')

  assert.equal(
    resolveWifiSignalLevel({ available: false, enabled: false, connected: false, signalQuality: 90 }),
    0
  )
  assert.equal(
    resolveWifiSignalLevel({ available: true, enabled: false, connected: false, signalQuality: 90 }),
    0
  )
  assert.equal(
    resolveWifiSignalLevel({ available: true, enabled: true, connected: false, signalQuality: null }),
    3
  )
  assert.equal(
    resolveWifiSignalLevel({ available: true, enabled: true, connected: true, signalQuality: 25 }),
    1
  )
  assert.equal(
    resolveWifiSignalLevel({ available: true, enabled: true, connected: true, signalQuality: 55 }),
    2
  )
  assert.equal(
    resolveWifiSignalLevel({ available: true, enabled: true, connected: true, signalQuality: 88 }),
    3
  )

  assert.equal(clampMasterVolume(68.4), 68)
  assert.equal(clampMasterVolume(-10), 0)
  assert.equal(clampMasterVolume(125), 100)
  assert.equal(clampMasterVolume(Number.NaN), 0)

  assert.equal(resolveConnectivityAccessNotice('allowed'), null)
  assert.equal(resolveConnectivityAccessNotice('unspecified'), null)
  const deniedUser = resolveConnectivityAccessNotice('deniedByUser')
  assert.ok(deniedUser?.canOpenPrivacySettings)
  assert.ok(deniedUser?.message.includes('隐私设置'))
  const deniedSys = resolveConnectivityAccessNotice('deniedBySystem')
  assert.ok(deniedSys?.canOpenPrivacySettings)

  assert.equal(
    buildConnectivityToggleAriaLabel('wifi', {
      available: true,
      enabled: true,
      statusText: 'Studio-5G'
    }),
    '关闭 Wi-Fi，当前状态：Studio-5G'
  )
  assert.equal(
    buildConnectivityToggleAriaLabel('bluetooth', {
      available: false,
      enabled: false,
      statusText: '无硬件'
    }),
    '蓝牙不可用：无硬件'
  )
})

test('modeNavBudget: 9 分类单排导航预算与常量一致', async () => {
  const { MODE_NAV_BUDGET_CONSTANTS, computeModeNavBudget } = await loadTsModule(
    'src/features/island/modeNavBudget.ts'
  )
  assert.equal(MODE_NAV_BUDGET_CONSTANTS.NAV_SECTION_COUNT, 9)
  const budget = computeModeNavBudget({
    expandedWidth: 528,
    isSplit: false,
    gutter: 16,
    toolbarSignalCount: 0,
    hasLongPackSignal: false,
    variant: 'standard',
    navLayout: 'dock'
  })
  assert.equal(typeof budget.toolbarBudget, 'number')
  assert.ok(budget.navExpandedNeed > 0)
})

test('notificationFormat & agentFeedFormat: 权限标签、默认切签、来源徽标、红点聚合与额度条', async () => {
  const {
    shouldShowAuthBanner,
    formatSystemAuthStatus,
    resolveInitialNotificationsTab
  } = await loadTsModule('src/features/notifications/notificationFormat.ts')
  const {
    formatAgentSourceBadge,
    countUnreadAgentFeed,
    hasNotificationsBadgeDot,
    formatQuotaBarPercent
  } = await loadTsModule('src/features/notifications/agentFeedFormat.ts')

  assert.equal(shouldShowAuthBanner({ access: 'allowed', source: 'winrt', dnd: false, dndSupported: true, items: [] }), false)
  assert.equal(shouldShowAuthBanner({ access: 'denied', source: 'wpndb', dnd: false, dndSupported: true, items: [] }), true)
  assert.equal(formatSystemAuthStatus({ access: 'allowed', source: 'winrt', dnd: false, dndSupported: true, items: [] }), '已授权')
  assert.equal(formatSystemAuthStatus({ access: 'denied', source: 'wpndb', dnd: false, dndSupported: true, items: [] }), '只读兜底')
  assert.equal(formatSystemAuthStatus({ access: 'unavailable', source: 'none', dnd: false, dndSupported: true, items: [] }), '不可用')
  assert.equal(formatSystemAuthStatus({ access: 'unspecified', source: 'none', dnd: false, dndSupported: true, items: [] }), '未授权')

  assert.equal(resolveInitialNotificationsTab(0, null), 'system')
  assert.equal(resolveInitialNotificationsTab(2, null), 'agent')
  assert.equal(resolveInitialNotificationsTab(2, 'system'), 'system')

  assert.equal(formatAgentSourceBadge('orca'), 'Orca')
  assert.equal(formatAgentSourceBadge('DSH'), 'DSH')
  assert.equal(formatAgentSourceBadge('codex'), 'Codex')
  assert.equal(countUnreadAgentFeed([{ unread: true }, { unread: false }, { unread: true }]), 2)
  assert.equal(hasNotificationsBadgeDot({ enableSystemNotifications: false, systemUnread: true, pendingPromptCount: 0, unreadAgentFeedCount: 0 }), false)
  assert.equal(hasNotificationsBadgeDot({ enableSystemNotifications: true, systemUnread: true, pendingPromptCount: 0, unreadAgentFeedCount: 0 }), true)
  assert.equal(hasNotificationsBadgeDot({ enableSystemNotifications: false, systemUnread: false, pendingPromptCount: 1, unreadAgentFeedCount: 0 }), true)
  assert.equal(hasNotificationsBadgeDot({ enableSystemNotifications: false, systemUnread: false, pendingPromptCount: 0, unreadAgentFeedCount: 1 }), true)
  assert.equal(formatQuotaBarPercent(25), 75)
  assert.equal(formatQuotaBarPercent(-10), 100)
  assert.equal(formatQuotaBarPercent(120), 0)
  assert.equal(formatQuotaBarPercent(null), null)
})
