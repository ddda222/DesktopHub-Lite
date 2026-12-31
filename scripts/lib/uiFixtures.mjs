/**
 * DesktopHub-Lite 无头浏览器 UI 测试确定性满载夹具（纯合成数据，零隐私，零真实后端依赖）。
 * 所有字段与 src/lib/desktop/desktop.ts、types.ts 及各业务模块契约严格对齐。
 */

const BASE_NOW_MS = Date.now()
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

function pad2(n) {
  return String(n).padStart(2, '0')
}

function formatYmd(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

function makeSvgIconDataUri(label, bgHex) {
  const safe = String(label || '?').slice(0, 2)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48"><rect width="48" height="48" rx="12" fill="${bgHex}"/><text x="24" y="30" text-anchor="middle" font-family="system-ui,sans-serif" font-size="18" font-weight="700" fill="#ffffff">${safe}</text></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

// 有效 1x1 PNG / 64x36 SVG 图片缩略图（零外部请求）
const SAMPLE_THUMB_SVG_A = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140" viewBox="0 0 240 140"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#3b82f6"/><stop offset="100%" stop-color="#10b981"/></linearGradient></defs><rect width="240" height="140" rx="8" fill="url(#g)"/><rect x="18" y="20" width="110" height="16" rx="4" fill="rgba(255,255,255,0.85)"/><rect x="18" y="48" width="204" height="68" rx="6" fill="rgba(15,23,42,0.35)"/></svg>'
)}`
const SAMPLE_THUMB_SVG_B = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140" viewBox="0 0 240 140"><defs><linearGradient id="g2" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#f59e0b"/><stop offset="100%" stop-color="#ef4444"/></linearGradient></defs><rect width="240" height="140" rx="8" fill="url(#g2)"/><circle cx="62" cy="70" r="28" fill="rgba(255,255,255,0.72)"/><rect x="108" y="48" width="108" height="14" rx="4" fill="rgba(255,255,255,0.9)"/><rect x="108" y="72" width="76" height="10" rx="4" fill="rgba(255,255,255,0.6)"/></svg>'
)}`

export function createSoundPreferences() {
  return {
    masterEnabled: true,
    volume: 65,
    muteInMeetingMode: true,
    dndEnabled: false,
    events: {
      'orca-done': { enabled: true, preset: 'chime', volume: 80 },
      'orca-waiting': { enabled: true, preset: 'ping', volume: 80 },
      'orca-blocked': { enabled: true, preset: 'alert', volume: 90 },
      'wechat-attention': { enabled: true, preset: 'pop', volume: 70 },
      'mail-received': { enabled: true, preset: 'glass', volume: 65 },
      'notification-received': { enabled: false, preset: 'soft', volume: 50 },
      'pack-success': { enabled: true, preset: 'done', volume: 80 },
      'pack-error': { enabled: true, preset: 'alert', volume: 90 },
      'copy-success': { enabled: false, preset: 'tick', volume: 40 },
      'meeting-mode-on': { enabled: true, preset: 'shutter', volume: 60 },
      'meeting-mode-off': { enabled: true, preset: 'shutter', volume: 60 },
      'peripheral-low': { enabled: true, preset: 'warn', volume: 70 }
    }
  }
}

export function createUiState(overrides = {}) {
  const appearanceOverrides = overrides.islandAppearance || {}
  return {
    islandExpanded: false,
    islandAnchor: 'center',
    islandShape: 'notch',
    islandNavLayout: 'dock',
    islandPage: 'applications',
    islandHoverMs: 320,
    islandLeaveMs: 450,
    islandReducedMotion: false,
    islandAppearance: {
      scale: 100,
      opacity: 100,
      tint: '',
      preset: 'classic',
      motion: 'glide',
      avoidFullscreen: true,
      keepCapsuleVisible: true,
      autoCheckUpdates: false,
      webgl: false,
      hideFromCapture: false,
      telemetryMode: 'always',
      telemetryStyle: 'gauge',
      telemetryNet: true,
      telemetryCpu: true,
      telemetryGpu: true,
      telemetryMemory: true,
      telemetryPeripherals: true,
      showAppNames: true,
      orcaTrackedAccountIds: ['orca-acc-1', 'orca-acc-2'],
      showOrcaAccounts: true,
      livingMotion: true,
      particleEffects: false,
      startupSplash: false,
      showWeather: true,
      showClock: true,
      weatherCity: '杭州',
      weatherLat: 30.2741,
      weatherLon: 120.1551,
      ...appearanceOverrides
    },
    mixerVisibility: { devices: {}, apps: {} },
    islandCaptureError: null,
    translationPending: 0,
    fullscreenSuppressed: false,
    wechatEnabled: true,
    wechatStatus: 'ready',
    wechatAttention: true,
    wechatEvent: 101,
    panel: null,
    enableSystemNotifications: true,
    agentCompletionNotify: true,
    agentQuestionNotify: true,
    soundPreferences: createSoundPreferences(),
    settingsOpen: false,
    settingsRequest: null,
    paused: false,
    activeCategoryId: 'all',
    theme: 'dark',
    launchAtLogin: false,
    ...overrides,
    // 确保嵌套 appearance 不被 shallow spread 冲掉
    ...(overrides.islandAppearance
      ? {
          islandAppearance: {
            scale: 100,
            opacity: 100,
            tint: '',
            preset: 'classic',
            motion: 'glide',
            avoidFullscreen: true,
            keepCapsuleVisible: true,
            autoCheckUpdates: false,
            webgl: false,
            hideFromCapture: false,
            telemetryMode: 'always',
            telemetryStyle: 'gauge',
            telemetryNet: true,
            telemetryCpu: true,
            telemetryGpu: true,
            telemetryMemory: true,
            telemetryPeripherals: true,
            showAppNames: true,
            orcaTrackedAccountIds: ['orca-acc-1', 'orca-acc-2'],
            showOrcaAccounts: true,
            livingMotion: true,
            particleEffects: false,
            startupSplash: false,
            showWeather: true,
            showClock: true,
            weatherCity: '杭州',
            weatherLat: 30.2741,
            weatherLon: 120.1551,
            ...appearanceOverrides
          }
        }
      : {})
  }
}

export function createTelemetrySample() {
  return {
    netState: 'ready',
    downBps: 12.4 * 1024 * 1024,
    upBps: 1.8 * 1024 * 1024,
    cpuPercent: 42,
    gpuPercent: 86,
    gpuTempC: 72,
    gpuVramUsedMb: 7450,
    gpuVramTotalMb: 12288,
    gpuVramPercent: 61,
    memoryPercent: 64
  }
}

export function createWeatherSnapshot() {
  return {
    available: true,
    temperatureC: 18,
    weatherCode: 1,
    isDay: true,
    cityName: '杭州',
    updatedAtMs: BASE_NOW_MS - 3 * MIN,
    stale: false
  }
}

export function createPeripheralBatteries() {
  return {
    devices: [
      {
        id: 'dev-kbd-1',
        kind: 'keyboard',
        name: 'MX Mechanical Mini',
        percent: 78,
        charging: false,
        transport: 'logitech-hidpp',
        stale: false,
        updatedAtMs: BASE_NOW_MS - 40_000
      },
      {
        id: 'dev-mouse-1',
        kind: 'mouse',
        name: 'VGN Dragonfly F1',
        percent: 18,
        charging: false,
        transport: 'vgn-24g',
        stale: false,
        updatedAtMs: BASE_NOW_MS - 25_000
      }
    ],
    checkedAtMs: BASE_NOW_MS - 25_000
  }
}

export function createOrcaStatus() {
  return {
    enabled: true,
    running: true,
    workingCount: 1,
    blockedCount: 0,
    waitingCount: 1,
    subagentWorkingCount: 2,
    phase: 'working',
    label: '1 运行 · 1 待答',
    tooltip: 'Orca 正在运行 1 个主会话与 2 个子代理'
  }
}

export function createOrcaAccountsSnapshot() {
  return {
    available: true,
    activeAccountId: 'orca-acc-1',
    checkedAtMs: BASE_NOW_MS - 15_000,
    error: null,
    accounts: [
      {
        id: 'orca-acc-1',
        email: 'dev.alpha@example.com',
        shortLabel: 'Alpha',
        authMethod: 'oauth',
        active: true,
        selected: true,
        quota: {
          source: 'official',
          fiveHourPercent: 28,
          sevenDayPercent: 42,
          localFiveHourSteps: 12,
          localSevenDaySteps: 86,
          resetAtMs: BASE_NOW_MS + 3 * HOUR,
          resetLabel: '3h 后重置',
          rateLimited: false,
          geminiFiveHourPercent: 28,
          geminiWeeklyPercent: 42,
          thirdPartyFiveHourPercent: 16,
          thirdPartyWeeklyPercent: 31,
          geminiFiveHourResetAtMs: BASE_NOW_MS + 3 * HOUR,
          geminiWeeklyResetAtMs: BASE_NOW_MS + 4 * DAY,
          thirdPartyFiveHourResetAtMs: BASE_NOW_MS + 2 * HOUR,
          thirdPartyWeeklyResetAtMs: BASE_NOW_MS + 5 * DAY,
          updatedAtMs: BASE_NOW_MS - 30_000,
          readingStatus: 'ok',
          readingError: null,
          isFetching: false
        }
      },
      {
        id: 'orca-acc-2',
        email: 'dev.beta@example.com',
        shortLabel: 'Beta',
        authMethod: 'oauth',
        active: false,
        selected: false,
        quota: {
          source: 'official',
          fiveHourPercent: 72,
          sevenDayPercent: 64,
          localFiveHourSteps: 31,
          localSevenDaySteps: 140,
          resetAtMs: BASE_NOW_MS + 90 * MIN,
          resetLabel: '1.5h 后重置',
          rateLimited: false,
          geminiFiveHourPercent: 72,
          geminiWeeklyPercent: 64,
          thirdPartyFiveHourPercent: 58,
          thirdPartyWeeklyPercent: 49,
          geminiFiveHourResetAtMs: BASE_NOW_MS + 90 * MIN,
          geminiWeeklyResetAtMs: BASE_NOW_MS + 3 * DAY,
          thirdPartyFiveHourResetAtMs: BASE_NOW_MS + 2 * HOUR,
          thirdPartyWeeklyResetAtMs: BASE_NOW_MS + 3 * DAY,
          updatedAtMs: BASE_NOW_MS - 45_000,
          readingStatus: 'ok',
          readingError: null,
          isFetching: false
        }
      }
    ]
  }
}

export function createAppConfig() {
  const categories = [
    { id: 'dev', name: '开发工具' },
    { id: 'comm', name: '即时沟通' },
    { id: 'design', name: '设计创作' },
    { id: 'browser', name: '浏览器' },
    { id: 'media', name: '影音娱乐' },
    { id: 'util', name: '系统效率' }
  ]
  const rawApps = [
    ['VS Code', 'dev', '#2563eb', 'VC'],
    ['Cursor IDE', 'dev', '#111827', 'CR'],
    ['Windows Terminal', 'dev', '#334155', 'WT'],
    ['GitKraken', 'dev', '#0d9488', 'GK'],
    ['Postman', 'dev', '#f97316', 'PM'],
    ['Docker Desktop', 'dev', '#0284c7', 'DK'],
    ['DBeaver', 'dev', '#7c2d12', 'DB'],
    ['Orca Studio', 'dev', '#4f46e5', 'OR'],
    ['微信', 'comm', '#16a34a', 'WX'],
    ['飞书办公', 'comm', '#0ea5e9', 'FS'],
    ['钉钉', 'comm', '#2563eb', 'DD'],
    ['Telegram', 'comm', '#38bdf8', 'TG'],
    ['Figma', 'design', '#ec4899', 'FG'],
    ['Photoshop', 'design', '#1d4ed8', 'PS'],
    ['Blender', 'design', '#ea580c', 'BL'],
    ['PixPin', 'design', '#7c3aed', 'PP'],
    ['Edge 浏览器', 'browser', '#0369a1', 'ED'],
    ['Chrome', 'browser', '#eab308', 'CH'],
    ['Firefox', 'browser', '#f97316', 'FF'],
    ['Arc Browser', 'browser', '#6366f1', 'AR'],
    ['网易云音乐', 'media', '#dc2626', 'WY'],
    ['PotPlayer', 'media', '#ca8a04', 'PL'],
    ['Obsidian', 'util', '#6d28d9', 'OB'],
    ['Everything 搜索', 'util', '#d97706', 'EV']
  ]
  const apps = rawApps.map(([name, categoryId, color, initials], idx) => ({
    id: `app-${idx + 1}`,
    name,
    target: `C:\\Tools\\MockApps\\app-${idx + 1}.exe`,
    categoryId,
    color,
    initials,
    hidden: false,
    broken: false
  }))
  return { schemaVersion: 1, categories, apps }
}

export function createAppIcons(targets) {
  const palette = ['#2563eb', '#0d9488', '#7c3aed', '#ea580c', '#16a34a', '#dc2626', '#0284c7', '#4f46e5']
  return targets.map((target, idx) => ({
    target,
    dataUri: makeSvgIconDataUri(target.match(/app-(\d+)/)?.[1] || 'AP', palette[idx % palette.length]),
    error: null
  }))
}

export function createDesktopFiles() {
  const items = [
    ['DesktopHub-Lite-Release-2026-12-30-SuperLongManifestConfigurationExportBundle_final_v3.json', 'other', false, 184320],
    ['UI_QA_无头浏览器体检方案_v2.md', 'text', false, 18432],
    ['季度设计走查评审稿_最终定稿版.pdf', 'pdf', false, 4_280_102],
    ['灵动岛深色外观截图_2560x1440.png', 'image', false, 1_328_440],
    ['前端交互原型导出目录', 'dir', true, 0],
    ['theme-tactile-groove-porcelain-light-backup.json', 'other', false, 40520],
    ['2026年Q4费用对账表_汇总.xlsx', 'other', false, 96210],
    ['product-showcase-landing-preview.html', 'other', false, 52180],
    ['接口联调错误日志_20261230.log', 'text', false, 312400],
    ['图标资产切片包', 'dir', true, 0],
    ['会议纪要_客户端架构评审.docx', 'other', false, 248100],
    ['封面背景图_浅瓷白材质.webp', 'image', false, 648900],
    ['proxy-routing-export-rules.yaml', 'text', false, 14890],
    ['release-notes-0.1.5-draft.txt', 'text', false, 8120],
    ['demo-recording-script.ps1', 'text', false, 4210],
    ['用户反馈截图_缩放75.png', 'image', false, 429100]
  ]
  return items.map(([name, previewKind, isDir, size], idx) => {
    const ext = isDir ? '' : name.split('.').pop()?.toLowerCase() || ''
    return {
      name,
      path: `C:\\Users\\Demo\\Desktop\\${name}`,
      ext,
      size,
      modifiedMs: BASE_NOW_MS - idx * 42 * MIN,
      isDir,
      previewKind
    }
  })
}

export function createShelfSnapshot() {
  const entries = [
    { id: 'shelf-1', path: 'C:\\Temp\\Shelf\\design-tokens-v3.json', name: 'design-tokens-v3.json', isDir: false, available: true },
    { id: 'shelf-2', path: 'C:\\Temp\\Shelf\\island-header-spec.png', name: 'island-header-spec.png', isDir: false, available: true },
    { id: 'shelf-3', path: 'C:\\Temp\\Shelf\\mobile-release-notes.md', name: 'mobile-release-notes.md', isDir: false, available: true },
    { id: 'shelf-4', path: 'C:\\Temp\\Shelf\\build-cache-report.txt', name: 'build-cache-report.txt', isDir: false, available: true },
    { id: 'shelf-5', path: 'C:\\Temp\\Shelf\\exports-2026-12', name: 'exports-2026-12', isDir: true, available: true },
    { id: 'shelf-6', path: 'C:\\Temp\\Shelf\\onboarding-deck.pdf', name: 'onboarding-deck.pdf', isDir: false, available: true }
  ]
  return { entries, undoCount: 1 }
}

export function createNotificationsSnapshot() {
  return {
    access: 'allowed',
    source: 'winrt',
    dnd: false,
    dndSupported: true,
    lastSyncWarning: null,
    items: [
      {
        id: 1001,
        appId: 'Microsoft.WindowsTerminal',
        appName: 'Windows Terminal',
        title: '编译完成：frontend dist',
        body: 'vite build 已成功输出 12 个模块，总耗时 3.4 秒。',
        createdAt: BASE_NOW_MS - 2 * MIN
      },
      {
        id: 1002,
        appId: 'com.example.security',
        appName: '安全验证中心',
        title: '登录动态验证码',
        body: '您本次登录的验证码为 482910，请在 5 分钟内完成验证。',
        createdAt: BASE_NOW_MS - 14 * MIN
      },
      {
        id: 1003,
        appId: 'com.github.desktop',
        appName: 'GitHub Desktop',
        title: 'PR #184 已收到 2 条评审意见',
        body: '审查者建议在滚轮联动函数中增加防抖上限保护。',
        createdAt: BASE_NOW_MS - 48 * MIN
      },
      {
        id: 1004,
        appId: 'Microsoft.Outlook',
        appName: '日历提醒',
        title: '15:00 桌面端体验走查',
        body: '议题：无头真浏览器 UI 巡检首跑问题清单分级与排期。',
        createdAt: BASE_NOW_MS - 2 * HOUR
      }
    ]
  }
}

export function createAgentFeed() {
  return [
    {
      id: 'feed-1',
      source: 'Orca',
      kind: 'completion',
      phase: 'done',
      projectName: 'DesktopHub-Lite',
      workspaceName: 'ui-headless-qa',
      title: '已完成 7 大探针静态契约校验',
      summary: '全部 18 项 IPC mock 签名与类型文件对齐，无编译告警。',
      details: '校验脚本：scripts/qa-browser-ui.mjs\n耗时：1.2s\n状态：通过',
      timestampMs: BASE_NOW_MS - 3 * MIN,
      unread: true,
      worktreeSelector: 'react',
      pid: 28110,
      appHint: 'orca'
    },
    {
      id: 'feed-2',
      source: 'Codex',
      kind: 'notice',
      phase: 'waiting',
      projectName: 'theme-studio',
      workspaceName: 'porcelain-v3',
      title: '待确认浅瓷白主题开关轨道对比度',
      summary: '检测到关态轨道边框色差偏弱，请确认是否提升描边对比。',
      details: '预设：tactile-groove-porcelain-light.json',
      timestampMs: BASE_NOW_MS - 26 * MIN,
      unread: true,
      worktreeSelector: null,
      pid: 19422,
      appHint: 'codex'
    },
    {
      id: 'feed-3',
      source: 'DSH',
      kind: 'completion',
      phase: 'done',
      projectName: 'mobile-sync',
      workspaceName: 'main',
      title: '远程打包前置检查完成',
      summary: 'Git HEAD 干净，环境变量与签名配置均就绪。',
      details: '无异常告警',
      timestampMs: BASE_NOW_MS - 3 * HOUR,
      unread: false,
      worktreeSelector: null,
      pid: 15208,
      appHint: 'dsh'
    }
  ]
}

export function createMailAccounts() {
  return [
    {
      key: 'mail-1',
      provider: 'qq',
      address: 'demo.work@qq.com',
      state: 'connected',
      status: '已连接 · 2 分钟前同步',
      lastCheckedAtMs: BASE_NOW_MS - 2 * MIN,
      lastSuccessAtMs: BASE_NOW_MS - 2 * MIN,
      transport: 'imap'
    },
    {
      key: 'mail-2',
      provider: 'gmail',
      address: 'demo.alerts@gmail.com',
      state: 'connected',
      status: '已连接 · OAuth 正常',
      lastCheckedAtMs: BASE_NOW_MS - 5 * MIN,
      lastSuccessAtMs: BASE_NOW_MS - 5 * MIN,
      transport: 'oauth'
    }
  ]
}

export function createMailNotices() {
  return [
    {
      id: 'mail-n-1',
      provider: 'qq',
      address: 'demo.work@qq.com',
      accountAddress: 'demo.work@qq.com',
      webUrl: 'https://mail.qq.com',
      sender: 'Cloud Service <noreply@example.com>',
      subject: '您的安全登录验证码是 739204',
      code: '739204'
    },
    {
      id: 'mail-n-2',
      provider: 'gmail',
      address: 'demo.alerts@gmail.com',
      accountAddress: 'demo.alerts@gmail.com',
      webUrl: 'https://mail.google.com',
      sender: 'GitHub <notifications@github.com>',
      subject: '[DesktopHub-Lite] Release workflow completed',
      code: null
    },
    {
      id: 'mail-n-3',
      provider: 'qq',
      address: 'demo.work@qq.com',
      accountAddress: 'demo.work@qq.com',
      webUrl: 'https://mail.qq.com',
      sender: '招商银行信用卡',
      subject: '每日消费提醒：您尾号 8848 卡支出 68.50 元',
      code: null
    },
    {
      id: 'mail-n-4',
      provider: 'gmail',
      address: 'demo.alerts@gmail.com',
      accountAddress: 'demo.alerts@gmail.com',
      webUrl: 'https://mail.google.com',
      sender: 'Stripe Receipts',
      subject: 'Your monthly invoice #2026-1208 is ready',
      code: null
    },
    {
      id: 'mail-n-5',
      provider: 'qq',
      address: 'demo.work@qq.com',
      accountAddress: 'demo.work@qq.com',
      webUrl: 'https://mail.qq.com',
      sender: '设计规范团队',
      subject: '关于自定义主题 v3 配色审核准则更新通知',
      code: null
    }
  ]
}

export function createClipboardEntries() {
  const texts = [
    ['#44bc60', '常用', '主题主强调色'],
    ['【示例服务】您的短信验证码为 604921，10 分钟内有效，请勿泄露。', '常用', '登录验证码'],
    ['https://developer.mozilla.org/zh-CN/docs/Web/API/Element/getAnimations', '链接', 'MDN 动画文档'],
    ['D:\\codex\\DesktopHub-work\\qa-reports\\headless-ui\\latest\\report.json', '路径', '报告路径'],
    ['Error: ResizeObserver loop completed with undelivered notifications.', '代码', '控制台告警'],
    ['pnpm run test:ui -- --only=scroll,stagger,theme', '代码', '定向验收命令'],
    ['rgb(245, 246, 249)', '常用', '浅瓷底色'],
    ['https://github.com/example/desktophub-lite/pull/203', '链接', ''],
    ['{"schemaVersion":3,"tone":"light","presetName":"精工凹槽·浅瓷白"}', '代码', '主题片段'],
    ['C:\\Users\\Demo\\Documents\\Quarterly-Review-2026Q4.pdf', '路径', ''],
    ['待办：确认 75% 满载档位下 4 项遥测是否被窄屏预算隐藏', '常用', ''],
    ['git diff --stat src/ src-tauri/', '代码', ''],
    ['rgba(15, 23, 42, 0.14)', '常用', ''],
    ['https://www.w3.org/TR/WCAG22/#contrast-minimum', '链接', '对比度标准'],
    ['D:\\codex\\DesktopHub-Lite\\scripts\\qa-browser-ui.mjs', '路径', ''],
    ['本周迭代重点：建立秒级无头真浏览器 UI 巡检基座，覆盖全窗口排版、滚轮、错峰入场与跨主题对比度。', '常用', '周报摘要']
  ]
  const records = texts.map(([text, group, note], idx) => ({
    id: `clip-${idx + 1}`,
    kind: 'text',
    text,
    imageFile: null,
    favorite: idx === 0 || idx === 2,
    note,
    group,
    copiedAt: BASE_NOW_MS - idx * 7 * MIN,
    width: null,
    height: null
  }))
  records.splice(3, 0, {
    id: 'clip-img-1',
    kind: 'image',
    text: null,
    imageFile: 'mock-shot-1.png',
    favorite: false,
    note: '灵动岛展开截图',
    group: '截图',
    copiedAt: BASE_NOW_MS - 24 * MIN,
    width: 1280,
    height: 720
  })
  records.splice(10, 0, {
    id: 'clip-img-2',
    kind: 'image',
    text: null,
    imageFile: 'mock-shot-2.png',
    favorite: true,
    note: '配色对比参考',
    group: '截图',
    copiedAt: BASE_NOW_MS - 72 * MIN,
    width: 800,
    height: 500
  })
  return records
}

export function createClipboardThumbnail(id) {
  return id === 'clip-img-2' ? SAMPLE_THUMB_SVG_B : SAMPLE_THUMB_SVG_A
}

export function createSnippetsPayload() {
  return {
    groups: ['常用', '开发', '账号'],
    entries: [
      { id: 'sn-1', kind: 'text', title: '常规回信开场', content: '您好，已收到反馈，我这边核查后马上回复您。', group: '常用', pinned: true, updatedAt: BASE_NOW_MS - 1 * HOUR },
      { id: 'sn-2', kind: 'text', title: '收件模板', content: '姓名：张演示\n电话：138-0000-0000\n地址：杭州市西湖区示例路 88 号', group: '常用', pinned: true, updatedAt: BASE_NOW_MS - 2 * HOUR },
      { id: 'sn-3', kind: 'credential', title: '测试环境后台', content: 'https://staging.example.com/admin', account: 'qa_demo@example.com', hasPassword: true, group: '账号', pinned: false, updatedAt: BASE_NOW_MS - 3 * HOUR },
      { id: 'sn-4', kind: 'credential', title: '内部 Git 仓库', content: 'https://git.internal.example.com', account: 'dev_runner', hasPassword: true, group: '账号', pinned: false, updatedAt: BASE_NOW_MS - 4 * HOUR },
      { id: 'sn-5', kind: 'credential', title: 'Figma 团队空间', content: 'https://www.figma.com/team/demo', account: 'design@example.com', hasPassword: true, group: '账号', pinned: false, updatedAt: BASE_NOW_MS - 5 * HOUR },
      { id: 'sn-6', kind: 'text', title: 'Commit 规范前缀', content: 'fix(island,ui): 修正收起态读数宽度预算与滚动联动', group: '开发', pinned: false, updatedAt: BASE_NOW_MS - 6 * HOUR },
      { id: 'sn-7', kind: 'text', title: 'Playwright 定向命令', content: 'pnpm run test:ui -- --only=scroll,stagger,theme', group: '开发', pinned: false, updatedAt: BASE_NOW_MS - 7 * HOUR },
      { id: 'sn-8', kind: 'text', title: '类型检查命令', content: 'pnpm run typecheck && pnpm run test:themes', group: '开发', pinned: false, updatedAt: BASE_NOW_MS - 8 * HOUR },
      { id: 'sn-9', kind: 'text', title: 'WCAG AA 阈值说明', content: '常规正文对比度 >= 4.5:1，大号文字与 UI 控件边界 >= 3.0:1。', group: '常用', pinned: false, updatedAt: BASE_NOW_MS - 9 * HOUR },
      { id: 'sn-10', kind: 'text', title: '日期占位符模板', content: '[{date}] 巡检批次：{batch} · 通过率：{rate}', group: '开发', pinned: false, updatedAt: BASE_NOW_MS - 10 * HOUR },
      { id: 'sn-11', kind: 'text', title: '发布检查清单', content: '1. 确认 src 零告警 2. 验证 75%-125% 缩放 3. 核查自定义主题恢复按钮', group: '开发', pinned: false, updatedAt: BASE_NOW_MS - 11 * HOUR },
      { id: 'sn-12', kind: 'text', title: '常用签名', content: 'DesktopHub-Lite 客户端团队', group: '常用', pinned: false, updatedAt: BASE_NOW_MS - 12 * HOUR }
    ]
  }
}

export function createTranslationSettings() {
  return {
    providerId: 'openai-compat',
    model: 'gpt-4o-mini',
    baseUrl: 'https://api.example.com/v1',
    direction: 'auto',
    hasSecret: true
  }
}

export function createTranslationHistory() {
  const mk = (id, mode, direction, title, sourceText, resultText, offsetMs, messages = []) => ({
    id,
    mode,
    direction,
    title,
    sourceText,
    resultText,
    model: 'gpt-4o-mini',
    messages,
    createdAt: BASE_NOW_MS - offsetMs,
    updatedAt: BASE_NOW_MS - offsetMs
  })
  return [
    mk('th-1', 'translate', 'en-zh', 'Layout thrashing', 'Avoid forced synchronous layout inside animation frames.', '避免在动画帧内触发强制同步布局回流。', 12 * MIN),
    mk('th-2', 'translate', 'zh-en', '无头真浏览器验收', '在后台无头浏览器中运行真实的滚轮与动画巡检。', 'Run real wheel scrolling and animation audits inside a headless browser in the background.', 35 * MIN),
    mk('th-3', 'ask', 'auto', '对比度为什么会误判？', '半透明背景叠加渐变色标时该如何计算 WCAG 对比度？', '应先按从底到顶的顺序做 Alpha 合成，对渐变取最差与中间色标综合评估。', 2 * HOUR, [
      { role: 'user', content: '半透明背景叠加渐变色标时该如何计算 WCAG 对比度？' },
      { role: 'assistant', content: '应先按从底到顶的顺序做 Alpha 合成，对渐变取最差与中间色标综合评估。' }
    ]),
    mk('th-4', 'translate', 'en-zh', 'Concentric radii', 'Outer radius should equal inner radius plus padding.', '外圆角应等于内圆角加上内边距厚度。', 5 * HOUR),
    mk('th-5', 'translate', 'zh-en', '错峰入场动画', '异步数据到达后仍需保持子行递增延迟的错峰入场。', 'List items should preserve staggered entrance delays even after async data arrives.', 1 * DAY),
    mk('th-6', 'ask', 'auto', 'scroll-y 容器归属', 'Nested overflow-y:auto containers hijack wheel events.', '建议仅保留单一主滚动容器，顶部图表通过 grid-template-rows 折叠联动。', 2 * DAY, [
      { role: 'user', content: 'Nested overflow-y:auto containers hijack wheel events.' },
      { role: 'assistant', content: '建议仅保留单一主滚动容器，顶部图表通过 grid-template-rows 折叠联动。' }
    ])
  ]
}

/** 会话音量与主音量的量纲与真实后端一致：0–100（src-tauri/src/audio.rs）。 */
export function createAudioSnapshot() {
  const devices = [
    { id: 'out-1', name: '扬声器 (Realtek High Definition Audio)', isDefault: true },
    { id: 'out-2', name: '耳机 (WH-1000XM5 Stereo)', isDefault: false },
    { id: 'out-3', name: '显示器音频 (DELL U2723QE)', isDefault: false }
  ]
  const sessions = [
    { id: 'ses-1', name: 'Edge 浏览器', deviceId: 'out-1', deviceName: devices[0].name, appKey: 'msedge.exe', pid: 4100, volume: 72, muted: false, active: true },
    { id: 'ses-2', name: '网易云音乐', deviceId: 'out-1', deviceName: devices[0].name, appKey: 'cloudmusic.exe', pid: 5220, volume: 56, muted: false, active: true },
    { id: 'ses-3', name: '微信', deviceId: 'out-1', deviceName: devices[0].name, appKey: 'wechat.exe', pid: 6312, volume: 85, muted: false, active: false },
    { id: 'ses-4', name: 'VS Code', deviceId: 'out-2', deviceName: devices[1].name, appKey: 'code.exe', pid: 7810, volume: 40, muted: true, active: false },
    { id: 'ses-5', name: 'PotPlayer', deviceId: 'out-1', deviceName: devices[0].name, appKey: 'potplayer.exe', pid: 8914, volume: 90, muted: false, active: false },
    { id: 'ses-6', name: '系统提示音', deviceId: 'out-1', deviceName: devices[0].name, appKey: 'system', pid: 4, volume: 50, muted: false, active: false }
  ]
  return { devices, sessions, warnings: [] }
}

export function createConnectivitySnapshot() {
  return {
    wifi: {
      available: true,
      enabled: true,
      connected: true,
      ssid: 'Studio-5G',
      signalQuality: 88,
      statusText: '已连接 Studio-5G',
      locationRestricted: false
    },
    bluetooth: {
      available: true,
      enabled: true,
      connectedDevices: ['WH-1000XM5', 'MX Mechanical Mini'],
      statusText: '已连接 2 台设备'
    },
    accessStatus: 'allowed',
    updatedAtMs: BASE_NOW_MS - 10_000
  }
}

export function createPackScripts() {
  return [
    { id: 'ps-1', name: '本地前端类型检查', env: 'local', kind: 'command', command: 'pnpm run typecheck', scriptPath: '', workDir: 'D:\\codex\\DesktopHub-Lite', preCommand: '', estimateSec: 6, history: [5, 6, 7] },
    { id: 'ps-2', name: '本地联调热启动', env: 'local', kind: 'command', command: 'pnpm run dev', scriptPath: '', workDir: 'D:\\codex\\DesktopHub-Lite', preCommand: '', estimateSec: 4, history: [3, 4, 5] },
    { id: 'ps-3', name: 'Android 联调增量打包', env: 'local', kind: 'pack', command: 'cli pack --env dev', scriptPath: '', workDir: 'D:\\work\\mobile', preCommand: 'git status -s', estimateSec: 95, history: [88, 92, 101] },
    { id: 'ps-4', name: '远程正式版云打包', env: 'remote', kind: 'pack', command: 'cli pack --env prod', scriptPath: '', workDir: 'D:\\work\\mobile', preCommand: '', estimateSec: 180, history: [170, 185, 192], skipRemoteIgnore: false },
    { id: 'ps-5', name: '远程正式版云打包（不忽略文件）', env: 'remote', kind: 'pack', command: 'cli pack --env prod --keep-local', scriptPath: '', workDir: 'D:\\work\\mobile', preCommand: '', estimateSec: 180, history: [178, 182], skipRemoteIgnore: true },
    { id: 'ps-6', name: '上传符号表到内网归档', env: 'remote', kind: 'command', command: 'pwsh scripts/upload-symbols.ps1', scriptPath: '', workDir: 'D:\\work\\mobile', preCommand: '', estimateSec: 25, history: [22, 26, 29] }
  ]
}

export function createListeningPorts() {
  return [
    { port: 4317, addr: '127.0.0.1', pid: 18420, processName: 'node.exe', memoryMb: 126.4, commandLine: 'node.exe vite.js --port 4317', isDevLikely: true, protected: false, requiresElevation: false },
    { port: 5173, addr: '127.0.0.1', pid: 19204, processName: 'node.exe', memoryMb: 98.1, commandLine: 'node.exe vite.js --port 5173', isDevLikely: true, protected: false, requiresElevation: false },
    { port: 8080, addr: '0.0.0.0', pid: 24112, processName: 'python.exe', memoryMb: 74.2, commandLine: 'python.exe -m uvicorn app.main:app --port 8080', isDevLikely: true, protected: false, requiresElevation: false },
    { port: 3000, addr: '127.0.0.1', pid: 25880, processName: 'node.exe', memoryMb: 184.7, commandLine: 'node.exe server.mjs --port 3000', isDevLikely: true, protected: false, requiresElevation: false },
    { port: 11034, addr: '127.0.0.1', pid: 26300, processName: 'adb.exe', memoryMb: 18.2, commandLine: 'adb reverse tcp:11034 tcp:11034', isDevLikely: true, protected: false, requiresElevation: false },
    { port: 9090, addr: '127.0.0.1', pid: 11420, processName: 'mihomo.exe', memoryMb: 52.8, commandLine: 'mihomo.exe -f config.yaml', isDevLikely: true, protected: false, requiresElevation: false },
    { port: 445, addr: '0.0.0.0', pid: 4, processName: 'System', memoryMb: 0.4, commandLine: 'System SMB', isDevLikely: false, protected: true, requiresElevation: true },
    { port: 135, addr: '0.0.0.0', pid: 980, processName: 'svchost.exe', memoryMb: 19.5, commandLine: 'svchost.exe -k rpcss', isDevLikely: false, protected: true, requiresElevation: false }
  ]
}

export function createFlClashSnapshot() {
  const gb = 1024 ** 3
  const regions = ['香港', '台湾', '日本', '新加坡', '美国', '英国']
  const makeNodes = (prefix, count, baseDelay) =>
    Array.from({ length: count }, (_, i) => ({
      name: `${regions[i % regions.length]} 0${i + 1}`,
      kernelName: `[${prefix}] ${regions[i % regions.length]} 0${i + 1}`,
      protocol: i % 2 === 0 ? 'ss' : 'vless',
      alive: true,
      delayMs: baseDelay + i * 11
    }))

  const profiles = [
    {
      profileId: 'prof-alpha',
      label: 'Alpha 专线',
      prefix: 'A',
      isActive: true,
      extendType: 'universal',
      hasUniversalHook: true,
      currentGroupName: '主出口',
      selectedNode: '香港 01',
      lastUpdateDate: BASE_NOW_MS - 3 * HOUR,
      usedBytes: 64 * gb,
      totalBytes: 200 * gb,
      remainingBytes: 136 * gb,
      remainingPercent: 68,
      expireTimestamp: Math.floor((BASE_NOW_MS + 24 * DAY) / 1000),
      totalNodes: 6,
      aliveNodes: 6,
      hasRemoteUrl: true,
      minDelayMs: 36,
      severity: 'ok',
      issueCode: 'none',
      reason: '状态正常',
      muted: false,
      nodes: makeNodes('A', 6, 36)
    },
    {
      profileId: 'prof-beta',
      label: 'Beta 备用',
      prefix: 'B',
      isActive: false,
      extendType: 'universal',
      hasUniversalHook: true,
      currentGroupName: 'AI 出口',
      selectedNode: '日本 01',
      lastUpdateDate: BASE_NOW_MS - 12 * HOUR,
      usedBytes: 178 * gb,
      totalBytes: 200 * gb,
      remainingBytes: 22 * gb,
      remainingPercent: 11,
      expireTimestamp: Math.floor((BASE_NOW_MS + 9 * DAY) / 1000),
      totalNodes: 5,
      aliveNodes: 4,
      hasRemoteUrl: true,
      minDelayMs: 58,
      severity: 'warning',
      issueCode: 'low_traffic',
      reason: '剩余流量低于 15%',
      muted: false,
      nodes: makeNodes('B', 5, 58)
    },
    {
      profileId: 'prof-gamma',
      label: 'Gamma 全球',
      prefix: 'G',
      isActive: false,
      extendType: 'universal',
      hasUniversalHook: true,
      currentGroupName: '下载分流',
      selectedNode: '新加坡 02',
      lastUpdateDate: BASE_NOW_MS - 2 * DAY,
      usedBytes: 42 * gb,
      totalBytes: 500 * gb,
      remainingBytes: 458 * gb,
      remainingPercent: 92,
      expireTimestamp: Math.floor((BASE_NOW_MS + 60 * DAY) / 1000),
      totalNodes: 5,
      aliveNodes: 5,
      hasRemoteUrl: true,
      minDelayMs: 49,
      severity: 'ok',
      issueCode: 'none',
      reason: '状态正常',
      muted: false,
      nodes: makeNodes('G', 5, 49)
    }
  ]

  const proxyGroups = [
    '默认出口', 'AI 服务', 'GitHub 开发', '视频流媒体', '社交通讯', '云盘同步',
    '香港优选', '台湾优选', '日本优选', '新加坡优选', '美国优选', '低倍率下载',
    '游戏加速', '设计素材', '学术检索', '备用兜底'
  ].map((name, idx) => ({
    name,
    groupType: idx < 4 ? 'select' : 'url-test',
    now: idx % 3 === 0 ? '香港 01' : idx % 3 === 1 ? '日本 01' : '新加坡 02',
    isBuiltin: idx === 0,
    isPreferred: idx < 6,
    aliveNodes: 5,
    totalNodes: 6,
    nowAlive: true,
    isSelectableOutlet: true
  }))

  const domainList = [
    ['openai.com', 'OpenAI API', 'AI 服务'],
    ['anthropic.com', 'Anthropic', 'AI 服务'],
    ['github.com', 'GitHub', 'GitHub 开发'],
    ['githubusercontent.com', 'GH Assets', 'GitHub 开发'],
    ['npmjs.org', 'npm Registry', '开发'],
    ['youtube.com', 'YouTube', '视频流媒体'],
    ['google.com', 'Google', '默认出口'],
    ['gmail.com', 'Gmail', '默认出口'],
    ['figma.com', 'Figma', '设计素材'],
    ['vercel.com', 'Vercel', 'GitHub 开发'],
    ['cloudflare.com', 'Cloudflare', '默认出口'],
    ['stackoverflow.com', 'StackOverflow', 'GitHub 开发'],
    ['x.com', 'X / Twitter', '社交通讯'],
    ['telegram.org', 'Telegram', '社交通讯'],
    ['reddit.com', 'Reddit', '社交通讯'],
    ['notion.so', 'Notion', '默认出口'],
    ['linear.app', 'Linear', 'GitHub 开发'],
    ['docker.io', 'Docker Hub', '低倍率下载'],
    ['huggingface.co', 'HuggingFace', 'AI 服务'],
    ['arxiv.org', 'arXiv', '学术检索'],
    ['bilibili.com', '哔哩哔哩', 'DIRECT'],
    ['qq.com', '腾讯系', 'DIRECT']
  ]

  const domainRules = domainList.map(([pattern, label, target], idx) => ({
    id: `dr-${idx + 1}`,
    label,
    pattern,
    matchType: 'DOMAIN-SUFFIX',
    extraDomains: [],
    target,
    outlet: target === 'DIRECT'
      ? { kind: 'direct' }
      : { kind: 'profile_auto', profileId: idx % 2 === 0 ? 'prof-alpha' : 'prof-beta', profileLabel: idx % 2 === 0 ? 'Alpha 专线' : 'Beta 备用' },
    enabled: true
  }))

  const appRules = [
    ['chrome.exe', 'Chrome 浏览器', '默认出口'],
    ['msedge.exe', 'Edge 浏览器', '默认出口'],
    ['code.exe', 'VS Code', 'GitHub 开发'],
    ['cursor.exe', 'Cursor', 'AI 服务'],
    ['orca.exe', 'Orca', 'AI 服务'],
    ['telegram.exe', 'Telegram', '社交通讯'],
    ['wechat.exe', '微信', 'DIRECT'],
    ['steam.exe', 'Steam', '低倍率下载']
  ].map(([processName, label, target], idx) => ({
    id: `ar-${idx + 1}`,
    label,
    processName,
    target,
    outlet: target === 'DIRECT' ? { kind: 'direct' } : { kind: 'profile_auto', profileId: 'prof-alpha', profileLabel: 'Alpha 专线' },
    enabled: true
  }))

  const browserSites = [
    { domain: 'github.com', label: 'GitHub', connectionCount: 6, processes: ['msedge.exe'], fromBrowser: true, fromForeground: true, currentTarget: 'GitHub 开发', matchedRule: 'DOMAIN-SUFFIX,github.com', configuredTarget: 'GitHub 开发', presetId: 'github', presetExtraCount: 2 },
    { domain: 'openai.com', label: 'OpenAI', connectionCount: 4, processes: ['msedge.exe'], fromBrowser: true, fromForeground: false, currentTarget: 'AI 服务', matchedRule: 'DOMAIN-SUFFIX,openai.com', configuredTarget: 'AI 服务', presetId: 'openai', presetExtraCount: 1 },
    { domain: 'figma.com', label: 'Figma', connectionCount: 3, processes: ['chrome.exe'], fromBrowser: true, fromForeground: false, currentTarget: '设计素材', matchedRule: 'DOMAIN-SUFFIX,figma.com', configuredTarget: '设计素材', presetId: null, presetExtraCount: 0 },
    { domain: 'youtube.com', label: 'YouTube', connectionCount: 5, processes: ['msedge.exe'], fromBrowser: true, fromForeground: false, currentTarget: '视频流媒体', matchedRule: 'DOMAIN-SUFFIX,youtube.com', configuredTarget: '视频流媒体', presetId: 'youtube', presetExtraCount: 1 },
    { domain: 'linear.app', label: 'Linear', connectionCount: 2, processes: ['chrome.exe'], fromBrowser: true, fromForeground: false, currentTarget: 'GitHub 开发', matchedRule: 'DOMAIN-SUFFIX,linear.app', configuredTarget: 'GitHub 开发', presetId: null, presetExtraCount: 0 },
    { domain: 'bilibili.com', label: '哔哩哔哩', connectionCount: 4, processes: ['msedge.exe'], fromBrowser: true, fromForeground: false, currentTarget: 'DIRECT', matchedRule: 'DOMAIN-SUFFIX,bilibili.com', configuredTarget: 'DIRECT', presetId: null, presetExtraCount: 0 }
  ]

  const otherApps = [
    { processName: 'cursor.exe', connectionCount: 8, currentTarget: 'AI 服务', matchedRule: 'PROCESS-NAME,cursor.exe', configuredTarget: 'AI 服务', isRecentForeground: true, isBrowser: false, domains: [{ domain: 'api2.cursor.sh', connectionCount: 6, currentTarget: 'AI 服务' }] },
    { processName: 'code.exe', connectionCount: 5, currentTarget: 'GitHub 开发', matchedRule: 'PROCESS-NAME,code.exe', configuredTarget: 'GitHub 开发', isRecentForeground: false, isBrowser: false, domains: [{ domain: 'update.code.visualstudio.com', connectionCount: 3, currentTarget: 'GitHub 开发' }] },
    { processName: 'orca.exe', connectionCount: 4, currentTarget: 'AI 服务', matchedRule: 'PROCESS-NAME,orca.exe', configuredTarget: 'AI 服务', isRecentForeground: true, isBrowser: false, domains: [{ domain: 'api.example.com', connectionCount: 4, currentTarget: 'AI 服务' }] },
    { processName: 'telegram.exe', connectionCount: 3, currentTarget: '社交通讯', matchedRule: 'PROCESS-NAME,telegram.exe', configuredTarget: '社交通讯', isRecentForeground: false, isBrowser: false, domains: [{ domain: 'venus.web.telegram.org', connectionCount: 3, currentTarget: '社交通讯' }] },
    { processName: 'steam.exe', connectionCount: 2, currentTarget: 'DIRECT', matchedRule: 'DOMAIN-SUFFIX,steamcontent.com', configuredTarget: 'DIRECT', isRecentForeground: false, isBrowser: false, domains: [{ domain: 'steamcontent.com', connectionCount: 2, currentTarget: 'DIRECT' }] }
  ]

  return {
    connected: true,
    mihomoVersion: '1.19.12',
    controller: 'http://127.0.0.1:9090',
    activeProfileId: 'prof-alpha',
    activeProfileLabel: 'Alpha 专线',
    activeProfileHasScript: true,
    scriptPath: 'C:\\Users\\Demo\\.flclash\\script.js',
    scriptHasHook: true,
    scriptHasUniversalHook: true,
    scriptHasTieredDomHook: true,
    universalPoolMounted: true,
    tieredDomMounted: true,
    hubConfigPath: 'C:\\Users\\Demo\\.flclash\\hub-routing.yaml',
    backupExists: true,
    hookMounted: true,
    mountedProviderCount: 3,
    ruleServerRunning: true,
    ruleServerPort: 17890,
    ruleServerError: null,
    recentForegroundApp: 'msedge.exe',
    proxyGroups,
    profiles,
    slotAssignments: [
      { slotName: '默认出口', outlet: { kind: 'profile_auto', profileId: 'prof-alpha', profileLabel: 'Alpha 专线' }, resolvedNode: '香港 01', displayNode: 'Alpha · 香港 01', fallbackUsed: false, ruleCount: 12 },
      { slotName: 'AI 服务', outlet: { kind: 'profile_node', profileId: 'prof-beta', profileLabel: 'Beta 备用', nodeName: '日本 01' }, resolvedNode: '日本 01', displayNode: 'Beta · 日本 01', fallbackUsed: false, ruleCount: 5 },
      { slotName: 'GitHub 开发', outlet: { kind: 'profile_auto', profileId: 'prof-alpha', profileLabel: 'Alpha 专线' }, resolvedNode: '新加坡 02', displayNode: 'Alpha · 新加坡 02', fallbackUsed: false, ruleCount: 5 }
    ],
    slotCapacity: 16,
    defaultResolvedNode: '香港 01',
    domainRuleOverlaps: [],
    browserSites,
    otherApps,
    activeDomains: browserSites,
    activeApps: otherApps,
    config: {
      schemaVersion: 2,
      listenPort: 17890,
      flclashDataDir: 'C:\\Users\\Demo\\.flclash',
      routingMode: 'multi',
      primaryGroup: '默认出口',
      defaultOutlet: { kind: 'profile_auto', profileId: 'prof-alpha', profileLabel: 'Alpha 专线' },
      slotBindings: {},
      mutedProfileIds: [],
      mutedTargets: [],
      domainRules,
      appRules
    },
    presets: [
      { id: 'github', label: 'GitHub', primaryDomain: 'github.com', extraDomains: ['githubusercontent.com'] },
      { id: 'openai', label: 'OpenAI', primaryDomain: 'openai.com', extraDomains: ['oaistatic.com'] },
      { id: 'youtube', label: 'YouTube', primaryDomain: 'youtube.com', extraDomains: ['googlevideo.com'] }
    ],
    health: {
      checkedAtMs: BASE_NOW_MS - 8_000,
      connected: true,
      overallSeverity: 'warning',
      hasSevereAlert: false,
      alerts: [
        {
          id: 'al-1',
          severity: 'warning',
          code: 'low_traffic',
          target: 'Beta 备用',
          title: 'Beta 备用剩余流量不足 15%',
          detail: '建议将 AI 服务迁移至 Alpha 专线或 Gamma 全球',
          affectedRules: 6,
          canMigrate: true
        }
      ],
      subscriptions: profiles.map((p, idx) => ({
        name: p.label,
        exists: true,
        isPrimary: idx === 0,
        referencedRuleCount: idx === 0 ? 12 : idx === 1 ? 6 : 4,
        usedBytes: p.usedBytes,
        totalBytes: p.totalBytes,
        remainingBytes: p.remainingBytes,
        remainingPercent: p.remainingPercent,
        expireTimestamp: p.expireTimestamp,
        totalNodes: p.totalNodes,
        aliveNodes: p.aliveNodes,
        nowNode: p.selectedNode,
        nowAlive: true,
        severity: p.severity,
        issueCode: p.issueCode,
        reason: p.reason,
        muted: false
      })),
      recentErrors: [],
      recentErrorWindowCount: 0,
      requestErrorAlertActive: false,
      controllerError: null
    },
    error: null
  }
}

export function createFlClashTrafficSnapshot() {
  const mb = 1024 * 1024
  return {
    schemaVersion: 1,
    recording: true,
    bytesSupported: true,
    startedAtMs: BASE_NOW_MS - 4 * HOUR,
    lastSampleAtMs: BASE_NOW_MS - 5_000,
    sampleCount: 420,
    totalUploadBytes: 380 * mb,
    totalDownloadBytes: 2480 * mb,
    totalBytes: 2860 * mb,
    totalConnections: 194,
    currentDownloadBps: 12.4 * mb,
    currentUploadBps: 1.8 * mb,
    activeDownloads: [
      { processName: 'steam.exe', displayName: 'Steam', downloadBytesPerSec: 8.2 * mb, uploadBytesPerSec: 0.4 * mb, exitTarget: 'DIRECT', connectionCount: 4 }
    ],
    scopeNote: '仅统计本会话采样区间',
    outlets: [
      { target: 'Alpha 专线', uploadBytes: 180 * mb, downloadBytes: 1320 * mb, totalBytes: 1500 * mb, sharePercent: 52.4, connectionCount: 98, topDomains: ['github.com', 'youtube.com'], topApps: ['msedge.exe'] },
      { target: 'Beta 备用', uploadBytes: 90 * mb, downloadBytes: 620 * mb, totalBytes: 710 * mb, sharePercent: 24.8, connectionCount: 46, topDomains: ['openai.com', 'anthropic.com'], topApps: ['cursor.exe'] },
      { target: 'DIRECT', uploadBytes: 110 * mb, downloadBytes: 540 * mb, totalBytes: 650 * mb, sharePercent: 22.8, connectionCount: 50, topDomains: ['bilibili.com'], topApps: ['wechat.exe'] }
    ],
    topDomains: [
      { domain: 'youtube.com', target: 'Alpha 专线', matchedRule: 'DOMAIN-SUFFIX,youtube.com', uploadBytes: 42 * mb, downloadBytes: 860 * mb, totalBytes: 902 * mb, connectionCount: 28, processes: ['msedge.exe'] },
      { domain: 'github.com', target: 'Alpha 专线', matchedRule: 'DOMAIN-SUFFIX,github.com', uploadBytes: 96 * mb, downloadBytes: 380 * mb, totalBytes: 476 * mb, connectionCount: 42, processes: ['code.exe', 'msedge.exe'] },
      { domain: 'openai.com', target: 'Beta 备用', matchedRule: 'DOMAIN-SUFFIX,openai.com', uploadBytes: 64 * mb, downloadBytes: 240 * mb, totalBytes: 304 * mb, connectionCount: 30, processes: ['cursor.exe'] }
    ],
    topApps: [
      { processName: 'msedge.exe', target: 'Alpha 专线', uploadBytes: 120 * mb, downloadBytes: 1180 * mb, totalBytes: 1300 * mb, connectionCount: 74, topDomains: ['youtube.com', 'github.com'] },
      { processName: 'cursor.exe', target: 'Beta 备用', uploadBytes: 88 * mb, downloadBytes: 510 * mb, totalBytes: 598 * mb, connectionCount: 44, topDomains: ['api2.cursor.sh'] }
    ],
    topRules: [
      { matchedRule: 'DOMAIN-SUFFIX,youtube.com', target: 'Alpha 专线', uploadBytes: 42 * mb, downloadBytes: 860 * mb, totalBytes: 902 * mb, connectionCount: 28 }
    ]
  }
}

export function createStickyNotesStore() {
  const mkItem = (id, text, done, note, offsetMin) => ({
    id,
    text,
    done,
    note,
    createdAt: BASE_NOW_MS - offsetMin * MIN,
    updatedAt: BASE_NOW_MS - Math.max(1, offsetMin - 5) * MIN
  })
  const makeArchives = () =>
    Array.from({ length: 5 }, (_, idx) => ({
      id: `arch-${idx + 1}`,
      title: `第 ${50 - idx} 周工作归档`,
      rangeLabel: `12/${Math.max(1, 28 - idx * 7)} - 12/${Math.max(1, 30 - idx * 7)}`,
      archivedAt: BASE_NOW_MS - (idx + 1) * 7 * DAY,
      items: [
        mkItem(`ar-${idx}-1`, `完成周度验收报告第 ${idx + 1} 批问题归档`, true, '已同步文档', 1000 + idx * 50),
        mkItem(`ar-${idx}-2`, '跟进自定义主题对比度修复进度', idx > 1, '', 1020 + idx * 50),
        mkItem(`ar-${idx}-3`, '清理过期打包缓存并保留 5 个最新包', true, '', 1040 + idx * 50)
      ]
    }))

  return {
    schemaVersion: 2,
    activeCategoryId: 'cat-work',
    categories: [
      {
        id: 'cat-work',
        name: '本周工作',
        cycle: {
          mode: 'weekly',
          archiveWeekday: 7,
          archiveTime: '22:00',
          milestones: [
            { id: 'ms-1', weekday: 3, time: '15:00', label: '小会' },
            { id: 'ms-2', weekday: 5, time: '17:00', label: '周评审' }
          ]
        },
        periodStartedAt: BASE_NOW_MS - 3 * DAY,
        items: [
          mkItem('st-1', '搭建后台无头真浏览器 UI 测试底座（15–25s 跑完 7 大探针）', true, '已完成架构设计', 240),
          mkItem('st-2', '核对 75% / 85% / 100% / 115% / 125% 全缩放收起态满载留白与 0px 锁宽', false, '重点复核 75% 窄屏', 210),
          mkItem('st-3', '验证消费明细滚轮收缩图表联动，杜绝内层滚动劫持', true, '', 180),
          mkItem('st-4', '检查桌面文件列表在 65ms 异步到达后的错峰入场动画是否正常触发', false, '复核昨日残余 FAIL', 150),
          mkItem('st-5', '短条目', false, '', 120),
          mkItem('st-6', '导入 3 套代表自定义主题 JSON 实测 WCAG 对比度与安全红线', false, '只读读取', 90),
          mkItem('st-7', '检查 ThemedSelect 展开后悬停滑块与选项对齐偏差 <= 1.5px', false, '', 60),
          mkItem('st-8', '导出首跑实锤缺陷报告并按 L1 → L4 分级向主控汇报', false, '严禁修改 src/', 30)
        ],
        archives: makeArchives()
      },
      {
        id: 'cat-life',
        name: '个人清单',
        cycle: { mode: 'none', archiveWeekday: 7, archiveTime: '22:00', milestones: [] },
        periodStartedAt: BASE_NOW_MS - 5 * DAY,
        items: [
          mkItem('lf-1', '周五晚取快递与咖啡豆', false, '', 300),
          mkItem('lf-2', '续费云盘备份计划', true, '', 420)
        ],
        archives: []
      }
    ]
  }
}

export function createExpenseSnapshot() {
  const now = new Date()
  const year = now.getFullYear()
  const month = now.getMonth()
  const todayDay = Math.max(1, now.getDate())
  const categories = ['餐饮美食', '交通出行', '日用购物', '数码软件', '生活缴费', '休闲娱乐', '医疗健康']
  const merchants = [
    ['星巴克咖啡', '餐饮美食', 3800],
    ['盒马鲜生', '日用购物', 14250],
    ['滴滴出行', '交通出行', 2680],
    ['美团外卖·午餐', '餐饮美食', 4100],
    ['Apple iCloud+', '数码软件', 2100],
    ['山姆会员店', '日用购物', 36800],
    ['地铁通勤卡', '交通出行', 1200],
    ['国网电费缴费', '生活缴费', 21500],
    ['瑞幸咖啡', '餐饮美食', 1890],
    ['JetBrains 订阅', '数码软件', 12800],
    ['全家便利店', '餐饮美食', 2350],
    ['叮咚买菜', '日用购物', 8900],
    ['万达影城', '休闲娱乐', 11200],
    ['同仁堂药房', '医疗健康', 6400],
    ['OpenAI API', '数码软件', 14500]
  ]

  const records = Array.from({ length: 30 }, (_, idx) => {
    const [merchant, category, baseCents] = merchants[idx % merchants.length]
    const day = Math.max(1, Math.min(todayDay, Math.ceil(((30 - idx) / 30) * todayDay)))
    const dateStr = formatYmd(new Date(year, month, day))
    const hour = 8 + ((idx * 3) % 13)
    const min = (idx * 17) % 60
    const amountCents = baseCents + (idx % 5) * 350
    return {
      id: `exp-${idx + 1}`,
      date: dateStr,
      time: `${pad2(hour)}:${pad2(min)}`,
      currency: 'CNY',
      amountCents,
      cnyCents: amountCents,
      cnyEstimated: false,
      isRefund: false,
      cardLast4: idx % 2 === 0 ? '8848' : '1024',
      txType: '消费',
      merchant: idx >= 15 ? `${merchant}（分店）` : merchant,
      rawSummary: `${merchant} 消费`,
      category,
      categoryLocked: idx % 6 === 0,
      categorySource: idx % 6 === 0 ? 'manual' : 'ai',
      source: idx % 4 === 0 ? 'manual' : 'mail',
      sourceFolder: idx % 4 === 0 ? null : 'INBOX',
      sourceUid: idx % 4 === 0 ? null : 2000 + idx,
      channel: idx % 3 === 0 ? '微信' : idx % 3 === 1 ? '支付宝' : '银行卡',
      note: idx % 5 === 0 ? '自动对账确认' : null,
      settledCnyCents: amountCents,
      fxCalibrated: true,
      createdAtMs: BASE_NOW_MS - idx * 6 * HOUR
    }
  })

  const totalSpent = records.reduce((s, r) => s + r.cnyCents, 0)
  // 故意让预算低于本月总支出，触发超支态视觉校验
  const monthlyBudgetCents = Math.max(100_000, Math.round(totalSpent * 0.72))

  // 两条特殊记录（追加在预算计算之后，不改变既有超支态）：
  // - exp-fx-1：外币（USD 19.99）邮件账单，人民币按后端估算汇率 7.25 预估、尚未校准，可测 expense_calibrate_fx；
  // - exp-uncat-1：未分类的手动补记，可测改分类 / 编辑 / 删除。
  const todayStr = formatYmd(new Date(year, month, todayDay))
  // 放在最前（今天、时间最晚），不打乱既有 30 条的顺序
  records.unshift(
    {
      id: 'exp-fx-1',
      date: todayStr,
      time: '21:42',
      currency: 'USD',
      amountCents: 1999,
      cnyCents: Math.round(1999 * 7.25),
      cnyEstimated: true,
      isRefund: false,
      cardLast4: '8848',
      txType: '消费',
      merchant: 'GitHub Copilot',
      rawSummary: 'GITHUB *COPILOT 消费',
      category: '数码软件',
      categoryLocked: false,
      categorySource: 'ai',
      source: 'mail',
      sourceFolder: 'INBOX',
      sourceUid: 2100,
      channel: '银行卡',
      note: null,
      settledCnyCents: null,
      fxCalibrated: false,
      createdAtMs: BASE_NOW_MS - 20 * MIN
    },
    {
      id: 'exp-uncat-1',
      date: todayStr,
      time: '21:15',
      currency: 'CNY',
      amountCents: 1680,
      cnyCents: 1680,
      cnyEstimated: false,
      isRefund: false,
      cardLast4: '',
      txType: '消费',
      merchant: '楼下打印店',
      rawSummary: '楼下打印店',
      category: null,
      categoryLocked: false,
      categorySource: null,
      source: 'manual',
      sourceFolder: null,
      sourceUid: null,
      channel: '其他',
      note: null,
      settledCnyCents: null,
      fxCalibrated: false,
      createdAtMs: BASE_NOW_MS - 25 * MIN
    }
  )

  const nextMonthDate = formatYmd(new Date(year, month + 1, 15))
  const subscriptions = {
    lastScannedAtMs: BASE_NOW_MS - 30 * MIN,
    items: [
      { id: 'sub-1', merchantKey: 'icloud', serviceName: 'iCloud+ 200GB', rawMerchant: 'APPLE.COM/BILL', cadence: 'monthly', avgAmountCents: 2100, currency: 'CNY', monthlyCnyCents: 2100, avgIntervalDays: 30, occurrences: 8, lastChargeDate: formatYmd(new Date(year, month, 1)), nextExpectedDate: nextMonthDate, status: 'confirmed', source: 'heuristic', advice: '正常续费', matchedRecordIds: ['exp-5'] },
      { id: 'sub-2', merchantKey: 'jetbrains', serviceName: 'JetBrains All Products', rawMerchant: 'JETBRAINS', cadence: 'monthly', avgAmountCents: 12800, currency: 'CNY', monthlyCnyCents: 12800, avgIntervalDays: 30, occurrences: 5, lastChargeDate: formatYmd(new Date(year, month, 1)), nextExpectedDate: nextMonthDate, status: 'confirmed', source: 'ai', advice: '高频开发工具', matchedRecordIds: ['exp-10'] },
      { id: 'sub-3', merchantKey: 'openai', serviceName: 'OpenAI API', rawMerchant: 'OPENAI *API', cadence: 'monthly', avgAmountCents: 14500, currency: 'CNY', monthlyCnyCents: 14500, avgIntervalDays: 29, occurrences: 4, lastChargeDate: formatYmd(new Date(year, month, 2)), nextExpectedDate: nextMonthDate, status: 'confirmed', source: 'heuristic', advice: '建议关注用量上限', matchedRecordIds: ['exp-15'] },
      { id: 'sub-4', merchantKey: 'music', serviceName: '网易云黑胶 VIP', rawMerchant: 'NETEASE MUSIC', cadence: 'monthly', avgAmountCents: 1500, currency: 'CNY', monthlyCnyCents: 1500, avgIntervalDays: 31, occurrences: 6, lastChargeDate: formatYmd(new Date(year, month, 1)), nextExpectedDate: nextMonthDate, status: 'confirmed', source: 'heuristic', advice: '正常续费', matchedRecordIds: [] },
      { id: 'sub-5', merchantKey: 'github', serviceName: 'GitHub Copilot', rawMerchant: 'GITHUB', cadence: 'monthly', avgAmountCents: 7200, currency: 'USD', monthlyCnyCents: 7200, avgIntervalDays: 30, occurrences: 3, lastChargeDate: formatYmd(new Date(year, month, 1)), nextExpectedDate: nextMonthDate, status: 'candidate', source: 'ai', advice: '候选订阅，待确认', matchedRecordIds: [] },
      { id: 'sub-6', merchantKey: 'figma', serviceName: 'Figma Pro', rawMerchant: 'FIGMA.COM', cadence: 'monthly', avgAmountCents: 10800, currency: 'USD', monthlyCnyCents: 10800, avgIntervalDays: 30, occurrences: 2, lastChargeDate: formatYmd(new Date(year, month, 1)), nextExpectedDate: nextMonthDate, status: 'candidate', source: 'heuristic', advice: '候选订阅，待确认', matchedRecordIds: [] }
    ]
  }

  return {
    records,
    meta: {
      lastSyncMs: BASE_NOW_MS - 12 * MIN,
      scannedFolders: ['INBOX', '账单归档'],
      matchedEmailCount: 24,
      lastAddedCount: 3,
      totalRecordCount: records.length,
      uncategorizedCount: records.filter((r) => !r.category || !String(r.category).trim()).length,
      windowNote: '本月账单（确定性测试夹具）',
      lastError: null
    },
    categories,
    llmConfigured: true,
    llmModel: 'gpt-4o-mini',
    mailAccountMasked: 'de***@qq.com',
    monthlyBudgetCents,
    subscriptions
  }
}

export function createTakeoverState() {
  return {
    config: {
      notificationsExclusive: true,
      winVClipboard: true,
      islandHotkeys: true,
      volumeKeys: true,
      altTabSwitcher: true,
      altTabStyle: 'coverflow'
    },
    anyEnabled: true,
    allEnabled: true,
    hookActive: true,
    guardRunning: true,
    notificationsSuppressed: true,
    lastError: null
  }
}

export function createSwitchWindowsPayload() {
  const mkWin = (hwnd, title, appName, exeName, color, minimized = false, idx = 0) => ({
    hwnd,
    title,
    appName,
    exeName,
    pid: 12000 + idx * 100,
    minimized,
    iconDataUrl: makeSvgIconDataUri(appName.slice(0, 2), color),
    thumbnailDataUrl: minimized ? null : (idx % 2 === 0 ? SAMPLE_THUMB_SVG_A : SAMPLE_THUMB_SVG_B)
  })
  return {
    generation: 1,
    selectedIndex: 0,
    columns: 3,
    pinnedSearch: false,
    style: 'coverflow',
    windows: [
      mkWin(101, 'DesktopHub-Lite — VS Code', 'VS Code', 'code.exe', '#2563eb', false, 0),
      mkWin(102, '无头浏览器 UI 验收报告 — Edge', 'Edge', 'msedge.exe', '#0284c7', false, 1),
      mkWin(103, '灵动岛主题精修 — Figma', 'Figma', 'figma.exe', '#ec4899', false, 2),
      mkWin(104, '工作群讨论 — 微信', '微信', 'wechat.exe', '#16a34a', true, 3),
      mkWin(105, 'PowerShell 7 — 构建控制台', 'Terminal', 'wt.exe', '#334155', false, 4),
      mkWin(106, '架构笔记 — Obsidian', 'Obsidian', 'obsidian.exe', '#6d28d9', false, 5)
    ]
  }
}

export function createShortcuts() {
  return {
    bar: 'Alt+Space',
    clipboard: 'Ctrl+Shift+V',
    translation: 'Ctrl+Shift+T',
    ocr: 'Ctrl+Shift+O',
    errors: []
  }
}

export function createAllFixtures() {
  return {
    uiState: createUiState(),
    telemetrySample: createTelemetrySample(),
    weatherSnapshot: createWeatherSnapshot(),
    peripherals: createPeripheralBatteries(),
    orcaStatus: createOrcaStatus(),
    orcaAccounts: createOrcaAccountsSnapshot(),
    appConfig: createAppConfig(),
    desktopFiles: createDesktopFiles(),
    shelf: createShelfSnapshot(),
    notifications: createNotificationsSnapshot(),
    agentFeed: createAgentFeed(),
    mailAccounts: createMailAccounts(),
    mailNotices: createMailNotices(),
    clipboardEntries: createClipboardEntries(),
    snippets: createSnippetsPayload(),
    translationSettings: createTranslationSettings(),
    translationHistory: createTranslationHistory(),
    audioSnapshot: createAudioSnapshot(),
    connectivity: createConnectivitySnapshot(),
    packScripts: createPackScripts(),
    listeningPorts: createListeningPorts(),
    flclashSnapshot: createFlClashSnapshot(),
    flclashTraffic: createFlClashTrafficSnapshot(),
    stickyNotes: createStickyNotesStore(),
    expenses: createExpenseSnapshot(),
    takeoverState: createTakeoverState(),
    switchWindows: createSwitchWindowsPayload(),
    shortcuts: createShortcuts(),
    approvalSnapshot: { revision: 1, count: 0, current: null, items: [] },
    packSettings: {
      cli: 'C:\\Tools\\cli.exe',
      hbuilderRoot: 'C:\\Tools\\HBuilderX',
      project: 'D:\\work\\mobile',
      packagename: 'com.example.demo',
      packType: '3',
      outputDir: 'D:\\work\\mobile\\dist',
      adb: 'C:\\Tools\\adb.exe',
      device: 'emulator-5554',
      reversePort: 11034,
      autoInstall: false,
      remoteIgnoreFiles: ['src/env.local.ts', 'manifest.dev.json']
    },
    adbStatus: {
      adb: 'C:\\Tools\\adb.exe',
      devices: [{ serial: 'emulator-5554', model: 'Pixel_8_API_35' }],
      serial: 'emulator-5554',
      reverse: ['tcp:11034 tcp:11034'],
      error: ''
    },
    taskState: {
      id: '',
      scriptId: '',
      scriptName: '',
      stage: 'idle',
      startedAtMs: 0,
      finishedAtMs: 0,
      durationSec: 0,
      estimateSec: null,
      exitCode: null,
      message: '',
      apkPath: null
    },
    dataStorageStatus: {
      currentDir: 'D:\\codex\\DesktopHub-work\\qa-sandbox-data',
      defaultSharedDir: 'D:\\DesktopHub-Data',
      mode: 'shared',
      pendingRestart: false,
      autoMigratedFrom: null,
      autoMigratedFiles: 0,
      currentSummary: {
        exists: true,
        hasMeaningfulData: true,
        appCount: 24,
        categoryCount: 6,
        clipCount: 18,
        clipImageCount: 2,
        snippetCount: 12,
        mailAccountCount: 2,
        shelfCount: 6,
        audioProfileCount: 0,
        hasTranslationConfig: true,
        hasUiPreferences: true,
        hasShortcuts: true,
        iconCacheCount: 24,
        totalFiles: 18,
        totalBytes: 4_820_100,
        corruptedFiles: []
      },
      candidates: [],
      backups: []
    },
    appInfo: {
      version: '0.1.4',
      name: 'DesktopHub Lite',
      dataDir: 'D:\\codex\\DesktopHub-work\\qa-sandbox-data'
    },
    clipboardStatus: {
      // 与真实 clipboard_status 返回结构一致：缺 groups 时 refreshClipboard 会抛错，灵动岛剪贴板页永远是空的
      groups: ['常用', '链接', '截图', '路径', '代码'],
      defaultHistoryLimit: 120,
      paused: false,
      captureImages: true,
      historyLimit: 120,
      count: 18
    },
    discoverySnapshot: {
      pending: [],
      dismissed: [],
      scanning: false,
      lastScannedAtMs: BASE_NOW_MS - 30 * MIN
    },
    thumbA: SAMPLE_THUMB_SVG_A,
    thumbB: SAMPLE_THUMB_SVG_B,
    iconPalette: ['#2563eb', '#0d9488', '#7c3aed', '#ea580c', '#16a34a', '#dc2626', '#0284c7', '#4f46e5']
  }
}
