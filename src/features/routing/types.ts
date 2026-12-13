/**
 * FlClash / Mihomo 代理出口可视化分流前端类型与浏览器预览数据。
 * 所有字段与 `src-tauri/src/flclash.rs` 序列化契约一一对应，绝不包含任何控制密钥。
 */

export interface FlClashDomainRule {
  id: string
  label: string
  pattern: string
  matchType: 'DOMAIN-SUFFIX' | 'DOMAIN' | string
  extraDomains: string[]
  target: string
  enabled: boolean
}

export interface FlClashAppRule {
  id: string
  label: string
  processName: string
  target: string
  enabled: boolean
}

export interface FlClashRoutingConfig {
  schemaVersion: number
  listenPort: number
  flclashDataDir?: string | null
  domainRules: FlClashDomainRule[]
  appRules: FlClashAppRule[]
}

export interface SitePreset {
  id: string
  label: string
  primaryDomain: string
  extraDomains: string[]
}

export interface FlClashProxyGroup {
  name: string
  groupType: string
  now?: string | null
  isBuiltin: boolean
  isPreferred: boolean
}

export interface FlClashActiveDomain {
  domain: string
  label: string
  connectionCount: number
  processes: string[]
  fromBrowser: boolean
  fromForeground: boolean
  currentTarget: string
  matchedRule: string
  configuredTarget?: string | null
  presetId?: string | null
  presetExtraCount: number
}

export interface FlClashAppDomainSummary {
  domain: string
  connectionCount: number
  currentTarget: string
}

export interface FlClashActiveApp {
  processName: string
  connectionCount: number
  currentTarget: string
  matchedRule: string
  configuredTarget?: string | null
  isRecentForeground: boolean
  isBrowser: boolean
  domains: FlClashAppDomainSummary[]
}

export interface FlClashSnapshot {
  connected: boolean
  mihomoVersion?: string | null
  controller?: string | null
  activeProfileLabel?: string | null
  scriptPath?: string | null
  scriptHasHook: boolean
  backupExists: boolean
  hookMounted: boolean
  mountedProviderCount: number
  ruleServerRunning: boolean
  ruleServerPort: number
  ruleServerError?: string | null
  recentForegroundApp?: string | null
  proxyGroups: FlClashProxyGroup[]
  /** 仅浏览器进程访问的有效非噪声网站列表。 */
  browserSites: FlClashActiveDomain[]
  /** 全部非浏览器进程按「一应用一行」聚合的活跃应用列表（含默认折叠的子域名摘要）。 */
  otherApps: FlClashActiveApp[]
  /** 向后兼容别名（等同 browserSites）。 */
  activeDomains: FlClashActiveDomain[]
  /** 全部活跃进程（含浏览器，供「应用规则 → 添加应用」一键点选）。 */
  activeApps: FlClashActiveApp[]
  config: FlClashRoutingConfig
  presets: SitePreset[]
  error?: string | null
}

export interface FlClashMutationResult {
  config: FlClashRoutingConfig
  reloadedProviders: string[]
  closedConnections: number
  needsFlclashReload: boolean
  message: string
}

export interface ScriptImportCorrection {
  original: string
  corrected: string
  reason: string
}

export interface ScriptImportPreview {
  scriptPath: string
  profileLabel?: string | null
  alreadyHooked: boolean
  backupExists: boolean
  domainRules: FlClashDomainRule[]
  appRules: FlClashAppRule[]
  corrections: ScriptImportCorrection[]
  rawRuleCount: number
}

export interface ScriptApplyResult {
  createdBackup: boolean
  importedDomainCount: number
  importedAppCount: number
  corrections: ScriptImportCorrection[]
  needsFlclashReload: boolean
  message: string
}

export function formatTargetLabel(target: string): string {
  if (target === 'DIRECT') return '直连'
  if (target === 'REJECT') return '拒绝'
  return target
}

/** 浏览器预览与全主题视觉审计用样例快照（绝不访问本机真实服务）。 */
export function createBrowserMockFlClashSnapshot(): FlClashSnapshot {
  const browserSites: FlClashActiveDomain[] = [
    {
      domain: 'x.com',
      label: 'X / Twitter',
      connectionCount: 5,
      processes: ['msedge.exe'],
      fromBrowser: true,
      fromForeground: true,
      currentTarget: '鹿',
      matchedRule: 'RuleSet(dhl_dom_lu)',
      configuredTarget: '鹿',
      presetId: 'x-twitter',
      presetExtraCount: 3
    },
    {
      domain: 'github.com',
      label: 'GitHub',
      connectionCount: 3,
      processes: ['msedge.exe'],
      fromBrowser: true,
      fromForeground: true,
      currentTarget: '鹿',
      matchedRule: 'RuleSet(dhl_dom_lu)',
      configuredTarget: '鹿',
      presetId: 'github',
      presetExtraCount: 2
    },
    {
      domain: 'gemini.google.com',
      label: 'Gemini / Google AI',
      connectionCount: 4,
      processes: ['msedge.exe'],
      fromBrowser: true,
      fromForeground: false,
      currentTarget: '三毛',
      matchedRule: 'RuleSet(dhl_dom_sm)',
      configuredTarget: '三毛',
      presetId: 'gemini',
      presetExtraCount: 2
    }
  ]

  const otherApps: FlClashActiveApp[] = [
    {
      processName: 'agy.exe',
      connectionCount: 8,
      currentTarget: '三毛',
      matchedRule: 'RuleSet(dhl_app_sm)',
      configuredTarget: '三毛',
      isRecentForeground: true,
      isBrowser: false,
      domains: [
        { domain: 'aicode.googleapis.com', connectionCount: 5, currentTarget: '三毛' },
        { domain: 'daily-cloudcode-pa.googleapis.com', connectionCount: 3, currentTarget: '三毛' }
      ]
    },
    {
      processName: 'Orca.exe',
      connectionCount: 4,
      currentTarget: '三毛',
      matchedRule: 'ProcessName(Orca.exe)',
      configuredTarget: null,
      isRecentForeground: false,
      isBrowser: false,
      domains: [
        { domain: 'api.github.com', connectionCount: 2, currentTarget: '鹿' },
        { domain: 'registry.npmjs.org', connectionCount: 2, currentTarget: '三毛' }
      ]
    },
    {
      processName: 'WeChat.exe',
      connectionCount: 2,
      currentTarget: 'DIRECT',
      matchedRule: 'RuleSet(dhl_app_direct)',
      configuredTarget: 'DIRECT',
      isRecentForeground: false,
      isBrowser: false,
      domains: [
        { domain: 'szshort.weixin.qq.com', connectionCount: 2, currentTarget: 'DIRECT' }
      ]
    }
  ]

  const activeApps: FlClashActiveApp[] = [
    {
      processName: 'msedge.exe',
      connectionCount: 14,
      currentTarget: '三毛',
      matchedRule: 'RuleSet(dhl_app_sm)',
      configuredTarget: '三毛',
      isRecentForeground: false,
      isBrowser: true,
      domains: [
        { domain: 'x.com', connectionCount: 5, currentTarget: '鹿' },
        { domain: 'github.com', connectionCount: 3, currentTarget: '鹿' }
      ]
    },
    ...otherApps
  ]

  return {
    connected: true,
    mihomoVersion: 'v1.19.33',
    controller: '127.0.0.1:9090',
    activeProfileLabel: '三毛机场2.0',
    scriptPath: 'scripts/388351025582444544.js',
    scriptHasHook: true,
    backupExists: true,
    hookMounted: true,
    mountedProviderCount: 10,
    ruleServerRunning: true,
    ruleServerPort: 47891,
    ruleServerError: null,
    recentForegroundApp: 'agy.exe',
    proxyGroups: [
      { name: '三毛', groupType: 'Selector', now: '美国 凤凰城 04', isBuiltin: false, isPreferred: true },
      { name: '鹿', groupType: 'Selector', now: '[B] 美国 01', isBuiltin: false, isPreferred: true },
      { name: 'DIRECT', groupType: 'Direct', now: '直连', isBuiltin: true, isPreferred: true },
      { name: 'REJECT', groupType: 'Reject', now: '拒绝', isBuiltin: true, isPreferred: true },
      { name: '三毛机场2.0', groupType: 'Selector', now: '美国 凤凰城 04', isBuiltin: false, isPreferred: false }
    ],
    browserSites,
    otherApps,
    activeDomains: browserSites,
    activeApps,
    config: {
      schemaVersion: 1,
      listenPort: 47891,
      domainRules: [
        {
          id: 'dom-x',
          label: 'X / Twitter',
          pattern: 'x.com',
          matchType: 'DOMAIN-SUFFIX',
          extraDomains: ['twitter.com', 't.co', 'twimg.com'],
          target: '鹿',
          enabled: true
        },
        {
          id: 'dom-github',
          label: 'GitHub',
          pattern: 'github.com',
          matchType: 'DOMAIN-SUFFIX',
          extraDomains: ['githubusercontent.com', 'githubassets.com'],
          target: '鹿',
          enabled: true
        },
        {
          id: 'dom-gemini',
          label: 'Gemini / Google AI',
          pattern: 'gemini.google.com',
          matchType: 'DOMAIN-SUFFIX',
          extraDomains: ['aicode.googleapis.com', 'generativelanguage.googleapis.com'],
          target: '三毛',
          enabled: true
        },
        {
          id: 'dom-aws',
          label: '',
          pattern: 'aws.amazon.com',
          matchType: 'DOMAIN-SUFFIX',
          extraDomains: [],
          target: '鹿',
          enabled: true
        }
      ],
      appRules: [
        { id: 'app-edge', label: 'Edge 浏览器', processName: 'msedge.exe', target: '三毛', enabled: true },
        { id: 'app-agy', label: 'Antigravity', processName: 'agy.exe', target: '三毛', enabled: true },
        { id: 'app-wechat', label: '微信', processName: 'WeChat.exe', target: 'DIRECT', enabled: true }
      ]
    },
    presets: [
      { id: 'x-twitter', label: 'X / Twitter', primaryDomain: 'x.com', extraDomains: ['twitter.com', 't.co', 'twimg.com'] },
      { id: 'github', label: 'GitHub', primaryDomain: 'github.com', extraDomains: ['githubusercontent.com', 'githubassets.com'] },
      { id: 'gemini', label: 'Gemini / Google AI', primaryDomain: 'gemini.google.com', extraDomains: ['aicode.googleapis.com', 'generativelanguage.googleapis.com'] },
      { id: 'youtube', label: 'YouTube', primaryDomain: 'youtube.com', extraDomains: ['googlevideo.com', 'ytimg.com', 'youtu.be'] },
      { id: 'chatgpt', label: 'ChatGPT / OpenAI', primaryDomain: 'chatgpt.com', extraDomains: ['openai.com', 'oaiusercontent.com'] },
      { id: 'claude', label: 'Claude', primaryDomain: 'claude.ai', extraDomains: ['anthropic.com'] },
      { id: 'telegram', label: 'Telegram', primaryDomain: 'telegram.org', extraDomains: ['t.me', 'tdesktop.com'] }
    ],
    error: null
  }
}

export function createBrowserMockScriptPreview(): ScriptImportPreview {
  return {
    scriptPath: 'scripts/388351025582444544.js',
    profileLabel: '三毛机场2.0',
    alreadyHooked: false,
    backupExists: false,
    domainRules: createBrowserMockFlClashSnapshot().config.domainRules,
    appRules: createBrowserMockFlClashSnapshot().config.appRules,
    corrections: [
      {
        original: 'PROCESS-NAME,aws.amazon.com,鹿',
        corrected: 'DOMAIN-SUFFIX,aws.amazon.com,鹿',
        reason: '“aws.amazon.com”为网站域名而非 Windows 进程名，已自动纠偏为域名后缀规则'
      }
    ],
    rawRuleCount: 15
  }
}
