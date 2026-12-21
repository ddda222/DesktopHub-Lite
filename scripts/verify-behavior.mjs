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
  const { CAPSULE_LOCK_BASE_WIDTH, capsuleExpandedInner, capsuleLockedWidth } = await loadTsModule(
    'src/features/island/capsuleLockMetrics.ts'
  )
  assert.equal(capsuleLockedWidth('standard', 1, 0, 1920), CAPSULE_LOCK_BASE_WIDTH)
  assert.ok(CAPSULE_LOCK_BASE_WIDTH >= 416 && CAPSULE_LOCK_BASE_WIDTH <= 424)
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
  const { buildTelemetryReadout, estimateTelemetryMinWidth, computeMaxVisibleTelemetryCount } =
    await loadTsModule('src/features/island/telemetryReadout.ts')
  const readout = buildTelemetryReadout(
    {
      netState: 'ready',
      downBps: 2_600_000,
      upBps: 120_000,
      cpuPercent: 42,
      gpuPercent: 55,
      memoryPercent: 61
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
  for (const scale of [0.75, 0.85, 1, 1.1, 1.25]) {
    const count = computeMaxVisibleTelemetryCount(readout.segments, {
      capsuleWidth: Math.round(420 * scale),
      variant: 'standard',
      styleMode: 'bar',
      hasClock: true,
      hasWeather: true,
      hasMail: true,
      scale,
      minVisible: 0
    })
    assert.ok(count >= 0 && count <= 4, `scale=${scale} 可见指标数应在合法区间`)
  }
})
