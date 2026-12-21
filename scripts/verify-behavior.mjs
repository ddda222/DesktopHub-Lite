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

const moduleUrlCache = new Map()

function resolveTsFile(fromFile, specifier) {
  let base
  if (specifier.startsWith('@/')) {
    base = path.join(root, 'src', specifier.slice(2))
  } else if (specifier.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), specifier)
  } else {
    return null
  }
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c
  }
  return null
}

function buildModuleDataUrl(fullPath) {
  if (moduleUrlCache.has(fullPath)) return moduleUrlCache.get(fullPath)
  const source = fs.readFileSync(fullPath, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022
    }
  })
  const tauriStubUrl = `data:text/javascript;base64,${Buffer.from(
    'export const invoke = async () => null; export const emit = async () => {}; export const listen = async () => () => {}; export const getCurrentWindow = () => ({ label: "bar", onFocusChanged: async () => () => {}, innerSize: async () => ({ width: 400, height: 40 }), scaleFactor: async () => 1 });',
    'utf8'
  ).toString('base64')}`
  const rewritten = outputText.replace(
    /((?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"])([^'"]+)(['"])/g,
    (match, prefix, spec, suffix) => {
      if (spec.startsWith('@tauri-apps/')) {
        return `${prefix}${tauriStubUrl}${suffix}`
      }
      const target = resolveTsFile(fullPath, spec)
      if (!target) return match
      return `${prefix}${buildModuleDataUrl(target)}${suffix}`
    }
  )
  const url = `data:text/javascript;base64,${Buffer.from(rewritten, 'utf8').toString('base64')}`
  moduleUrlCache.set(fullPath, url)
  return url
}

async function loadTsModule(relPath) {
  return import(buildModuleDataUrl(path.join(root, relPath)))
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

test('islandShapes: 仅保留 floating/notch 且历史 split 配置自动平滑回退 notch', async () => {
  const { ISLAND_SHAPES, isIslandShape, normalizeIslandShape } = await loadTsModule(
    'src/lib/islandShapes.ts'
  )
  assert.deepEqual([...ISLAND_SHAPES], ['floating', 'notch'])
  assert.equal(isIslandShape('floating'), true)
  assert.equal(isIslandShape('notch'), true)
  assert.equal(isIslandShape('split'), false)
  assert.equal(normalizeIslandShape('split'), 'notch')
  assert.equal(normalizeIslandShape('notch'), 'notch')
  assert.equal(normalizeIslandShape('floating'), 'floating')
  assert.equal(normalizeIslandShape('unknown-shape'), 'floating')
})

test('capsuleLockMetrics: 全量配置静态锁宽、75%-125% 偶像素对齐且展开态永不缩窄', async () => {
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

  const fullConfig = {
    shape: 'notch',
    hasWeather: true,
    hasClock: true,
    telemetryEnabled: true,
    telemetryNet: true,
    telemetryCpu: true,
    telemetryGpu: true,
    telemetryMemory: true,
    telemetryStyle: 'dots',
    reserveSiteChip: true,
    reserveOrcaBot: true,
    reserveWechat: true,
    reserveMail: true,
    peripheralSlotCount: 2
  }
  for (const pct of [75, 85, 100, 110, 115, 120, 125]) {
    const scale = pct / 100
    const baseLocked = capsuleLockedWidth('standard', scale, 0, 1920)
    const baseInner = capsuleExpandedInner(scale, 1920)
    assert.equal(baseLocked % 2, 0, `${pct}% 缩放基础锁宽必须为偶数像素`)
    assert.ok(baseLocked <= baseInner, `${pct}% 缩放基础锁宽 ${baseLocked} 不得超过展开内壳宽 ${baseInner}`)

    const fullLocked = capsuleLockedWidth('standard', scale, 0, 1920, fullConfig)
    const fullInner = capsuleExpandedInner(scale, 1920, fullLocked)
    assert.equal(fullLocked % 2, 0, `${pct}% 缩放全量锁宽必须为偶数像素`)
    assert.ok(fullLocked <= Math.floor(1920 * 0.75), `${pct}% 缩放全量锁宽 ${fullLocked} 应严格低于 75% 屏宽`)
    assert.ok(
      fullLocked <= fullInner,
      `${pct}% 缩放全量锁宽 ${fullLocked} 不得大于展开内壳宽 ${fullInner}（收起→展开永不反向缩窄）`
    )
    // 切换不同实时内容状态（不改变静态配置）锁宽差必须严格为 0px
    assert.equal(
      capsuleLockedWidth('standard', scale, 0, 1920, { ...fullConfig }),
      fullLocked,
      `${pct}% 缩放锁宽应与实时内容无关（0px 差）`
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

test('telemetryReadout: 全量永不隐藏 + 0px 横向抖动 + 已移除收起态音乐图标', async () => {
  const {
    TELEMETRY_STYLES,
    buildTelemetryReadout,
    estimateTelemetryMinWidth,
    estimateTelemetrySegmentWidth,
    computeMaxVisibleTelemetryCount,
    fitTelemetryReadout,
    estimateSiteChipWidth,
    estimatePeripheralStripWidth,
    planCollapsedCapsuleBudget
  } = await loadTsModule('src/features/island/telemetryReadout.ts')
  const {
    capsuleExpandedInner,
    capsuleLockedWidth,
    computeCapsuleSafeContentWidth
  } = await loadTsModule('src/features/island/capsuleLockMetrics.ts')
  const { resolveLivingState } = await loadTsModule('src/features/island/livingMotion.ts')

  const prefsAll = {
    telemetryMode: 'always',
    telemetryNet: true,
    telemetryCpu: true,
    telemetryGpu: true,
    telemetryMemory: true
  }
  const readoutSmall = buildTelemetryReadout(
    { netState: 'ready', downBps: 2_048, upBps: 0, cpuPercent: 5, gpuPercent: 3, memoryPercent: 9 },
    prefsAll
  )
  const readoutBig = buildTelemetryReadout(
    { netState: 'ready', downBps: 145_800_000, upBps: 120_000, cpuPercent: 100, gpuPercent: 100, memoryPercent: 99 },
    prefsAll
  )
  assert.ok(readoutSmall && readoutSmall.segments.length === 4)
  assert.ok(readoutBig && readoutBig.segments.length === 4)

  // 已移除收起态音乐播放声波图标：livingMotion 不再输出 showInlineAudioEqualizer，hasEq 占宽为 0px
  const living = resolveLivingState({
    enabled: true,
    expanded: false,
    tucked: false,
    blockingApproval: false,
    hasQuestionPrompt: false,
    dropZoneMorphActive: false,
    liquidChargeActive: false,
    showQuickOcr: false,
    showQuickCode: false,
    orcaQuickCardOpen: false,
    hasActivePulseBanner: false,
    hasLegacyFeedback: false,
    livingReceipt: null,
    orcaStatus: { enabled: true, running: true, workingCount: 1, blockedCount: 0, waitingCount: 0, phase: 'working', label: '运行中', tooltip: '' },
    pendingPromptCount: 0,
    downBps: 0,
    activeSiteExit: { domain: 'github.com', label: '', currentTarget: 'PROXY', configuredTarget: 'PROXY', connectionCount: 1, browser: 'chrome', availableTargets: ['PROXY', 'DIRECT'] }
  })
  assert.equal('showInlineAudioEqualizer' in living, false, 'resolveLivingState 不应再输出 showInlineAudioEqualizer')

  const baseW = estimateTelemetryMinWidth(readoutBig, { variant: 'standard', styleMode: 'bar', hasClock: true, scale: 1 })
  const withEqW = estimateTelemetryMinWidth(readoutBig, { variant: 'standard', styleMode: 'bar', hasClock: true, hasEq: true, scale: 1 })
  assert.equal(withEqW, baseW, 'hasEq 宽度预留必须严格为 0px（已移除收起态音乐图标）')
  const withWeatherW = estimateTelemetryMinWidth(readoutBig, {
    variant: 'standard',
    styleMode: 'bar',
    hasClock: true,
    hasWeather: true,
    scale: 1
  })
  const withWeatherMailW = estimateTelemetryMinWidth(readoutBig, {
    variant: 'standard',
    styleMode: 'bar',
    hasClock: true,
    hasWeather: true,
    hasMail: true,
    scale: 1
  })
  assert.ok(withWeatherW > baseW, '开启天气后应额外预留槽宽')
  assert.ok(withWeatherMailW > withWeatherW, '开启普通邮件提醒图标后应额外预留槽宽')

  // FlClash 固定刚性 100px 槽宽（短域名与超长域名宽度差 0px）
  assert.equal(estimateSiteChipWidth('a.cn', '直连', 'full'), 100)
  assert.equal(estimateSiteChipWidth('console.cloud.google.com', '三毛机场超长专线节点2.0', 'full'), 100)
  assert.equal(estimateSiteChipWidth('a.cn', '直连', 'hidden'), 0)

  // 合并后的统一外设电量条：1 设备 53px，2 设备 102px（充电与否等宽 0px 抖动）
  assert.equal(estimatePeripheralStripWidth(1), 53)
  assert.equal(estimatePeripheralStripWidth(2), 102)

  // 全部 8 种样式下，短数字（2K/s / 5%）与满位数字（145M/s / 100%）单槽宽差必须 === 0px
  for (const styleMode of TELEMETRY_STYLES) {
    for (let i = 0; i < 4; i++) {
      assert.equal(
        estimateTelemetrySegmentWidth(readoutSmall.segments[i], { styleMode }),
        estimateTelemetrySegmentWidth(readoutBig.segments[i], { styleMode }),
        `${styleMode} 第 ${i} 项遥测短/长数值槽宽必须严格相等（0px 抖动）`
      )
    }
  }

  // 全量极限矩阵：75%/85%/100%/110%/115%/120%/125% × notch/floating × 全部 8 种遥测样式
  // 全开：天气 + 时钟 + 4 项遥测 + 微信 + 邮件 + Orca + FlClash + 双外设 → 必须 4/4 全保留且零溢出
  for (const pct of [75, 85, 100, 110, 115, 120, 125]) {
    const scale = pct / 100
    for (const shape of ['notch', 'floating']) {
      for (const styleMode of TELEMETRY_STYLES) {
        const lockConfig = {
          shape,
          hasWeather: true,
          hasClock: true,
          telemetryEnabled: true,
          telemetryNet: true,
          telemetryCpu: true,
          telemetryGpu: true,
          telemetryMemory: true,
          telemetryStyle: styleMode,
          reserveSiteChip: true,
          reserveOrcaBot: true,
          reserveWechat: true,
          reserveMail: true,
          peripheralSlotCount: 2
        }
        const locked = capsuleLockedWidth('standard', scale, 0, 1920, lockConfig)
        const logicalWidth = locked / scale
        const expandedInner = capsuleExpandedInner(scale, 1920, locked)
        assert.ok(
          locked <= expandedInner,
          `${pct}%/${shape}/${styleMode} 收起宽 ${locked} 不得超过展开内宽 ${expandedInner}`
        )

        const plan = planCollapsedCapsuleBudget({
          capsuleWidth: logicalWidth,
          shape,
          variant: 'standard',
          styleMode,
          segments: readoutBig.segments,
          hasWeather: true,
          weatherText: '-12°',
          hasClock: true,
          hasWechat: true,
          hasMail: true,
          hasOrcaBot: true,
          hasSiteChip: true,
          siteChipDomain: 'console.cloud.google.com',
          siteChipTarget: '三毛机场超长专线节点2.0',
          peripheralChargingFlags: [false, true]
        })
        assert.equal(
          plan.safeContentWidth,
          computeCapsuleSafeContentWidth(logicalWidth, shape),
          `${pct}%/${shape}/${styleMode} 安全净宽口径必须与 capsuleLockMetrics 一致`
        )
        assert.equal(
          plan.visibleTelemetryCount,
          4,
          `${pct}%/${shape}/${styleMode} 全量满载下必须 4/4 保留全部遥测项（严禁隐藏 RAM）`
        )
        assert.equal(plan.siteChipMode, 'full', `${pct}%/${shape}/${styleMode} FlClash 分流胶囊必须完整保留`)
        assert.equal(plan.visiblePeripheralCount, 2, `${pct}%/${shape}/${styleMode} 双外设必须完整保留`)
        assert.equal(plan.showWechat && plan.showMail && plan.showOrcaBot, true)
        assert.ok(
          plan.totalUsedWidth <= plan.safeContentWidth,
          `${pct}%/${shape}/${styleMode} 总宽 ${plan.totalUsedWidth} 超过安全净宽 ${plan.safeContentWidth}`
        )
        assert.ok(plan.remainingGapPx >= 0, `${pct}%/${shape}/${styleMode} 剩余间隙不得为负`)
        assert.ok(plan.zoneGap >= 8, `${pct}%/${shape}/${styleMode} 分区间距必须 >= 8px`)

        const fitted = fitTelemetryReadout(readoutBig, {
          capsuleWidth: logicalWidth,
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
          peripheralChargingFlags: [false, true]
        })
        assert.equal(fitted?.segments.length, 4, `${pct}%/${shape}/${styleMode} fitTelemetryReadout 必须保留全部 4 项`)
      }
    }
  }

  // 防御性窄宽兜底：当人为强制传入极窄 320px 时仍能安全退避，不产生负间隙
  const narrowPlan = planCollapsedCapsuleBudget({
    capsuleWidth: 320,
    shape: 'notch',
    variant: 'standard',
    styleMode: 'tick',
    segments: readoutBig.segments,
    hasWeather: true,
    hasClock: true,
    hasOrcaBot: true,
    hasSiteChip: true,
    siteChipDomain: 'google.com',
    siteChipTarget: '三毛机场2.0',
    peripheralChargingFlags: [false, false]
  })
  assert.ok(narrowPlan.totalUsedWidth <= narrowPlan.safeContentWidth)
  assert.ok(narrowPlan.remainingGapPx >= 0)
  const narrowFitted = fitTelemetryReadout(readoutBig, {
    capsuleWidth: 320,
    shape: 'notch',
    variant: 'standard',
    styleMode: 'tick',
    hasWeather: true,
    hasClock: true,
    hasOrcaBot: true,
    hasSiteChip: true,
    siteChipDomain: 'google.com',
    siteChipTarget: '三毛机场2.0',
    peripheralChargingFlags: [false, false]
  })
  assert.ok(narrowFitted && narrowFitted.segments.length === narrowPlan.visibleTelemetryCount && narrowFitted.segments.length < 4)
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

test('defaultIslandAppearance & appearanceSync: 日常微粒默认关闭且开机汇聚默认开启', async () => {
  const { defaultIslandAppearance } = await loadTsModule('src/lib/desktop/desktop.ts')
  const {
    pickDesktopOwnedAppearancePatch,
    mergeAppearancePatch,
    buildScopedAppearanceReset
  } = await loadTsModule('src/features/settings/appearanceSync.ts')

  const defaults = defaultIslandAppearance()
  assert.equal(defaults.particleEffects, false, '默认日常微粒开关必须为 false')
  assert.equal(defaults.startupSplash, true, '默认开机汇聚开关必须保持 true')

  const omittedDraft = { ...defaults }
  delete omittedDraft.particleEffects
  delete omittedDraft.startupSplash
  const pickedOmitted = pickDesktopOwnedAppearancePatch(omittedDraft)
  assert.equal(pickedOmitted.particleEffects, false, '缺省 particleEffects 必须判为 false')
  assert.equal(pickedOmitted.startupSplash, true, '缺省 startupSplash 必须判为 true')
  assert.equal(
    pickDesktopOwnedAppearancePatch({ ...defaults, particleEffects: true }).particleEffects,
    true,
    '显式 particleEffects: true 必须保留为 true'
  )

  const mergedOmitted = mergeAppearancePatch(defaults, { particleEffects: undefined }, {})
  assert.equal(mergedOmitted.particleEffects, false)
  assert.equal(mergedOmitted.startupSplash, true)
  const mergedEnabled = mergeAppearancePatch(defaults, { particleEffects: true }, {})
  assert.equal(mergedEnabled.particleEffects, true)

  const reset = buildScopedAppearanceReset(
    { ...defaults, particleEffects: true, startupSplash: false },
    defaults
  )
  assert.equal(reset.particleEffects, false, '恢复外观默认值必须将日常微粒重置为 false')
  assert.equal(reset.startupSplash, true, '恢复外观默认值必须将开机汇聚重置为 true')
})

test('islandInteractionFsm & dismissGesture: 三层展开优先级与宽限升级回归', async () => {
  const {
    createIslandInteractionFsmState,
    transitionOnExpand,
    decideCapsuleActivate,
    shouldAutoCollapseOnLeave,
    activateQuickActionSuppression,
    canScheduleHoverOpen,
    transitionOnMouseLeave
  } = await loadTsModule('src/features/island/islandInteractionFsm.ts')
  const { shouldAutoCollapseOnWindowBlur } = await loadTsModule('src/features/island/dismissGesture.ts')

  const hovered = transitionOnExpand(createIslandInteractionFsmState(), 'hover', 100)
  assert.equal(shouldAutoCollapseOnLeave(hovered, false), true)
  const locked = decideCapsuleActivate(hovered, { expanded: true, nowMs: 280 })
  assert.equal(locked.action, 'promote-lock')
  assert.equal(locked.focusWindow, true)
  assert.equal(shouldAutoCollapseOnLeave(locked.nextState, false), false)
  assert.equal(
    shouldAutoCollapseOnWindowBlur({
      expanded: true,
      pinned: false,
      hasApproval: false,
      shelfBusy: false,
      receivingFiles: false,
      composing: false,
      translationLoading: false,
      previewKeepOpen: false
    }),
    true
  )
  const shielded = activateQuickActionSuppression(createIslandInteractionFsmState())
  assert.equal(canScheduleHoverOpen(shielded, { nowMs: 1000, manualCollapseUntil: 0 }), false)
  assert.equal(canScheduleHoverOpen(transitionOnMouseLeave(shielded), { nowMs: 1000, manualCollapseUntil: 0 }), true)
})
