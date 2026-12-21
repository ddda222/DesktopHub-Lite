/**
 * FlClash / Mihomo 代理出口可视化管理与快捷切换面板。
 *
 * 架构要点：
 * - 快捷切换严格分层为「浏览器网站（仅浏览器进程有效非噪声网站）」与「其他应用（非浏览器进程一应用一行，子域名默认折叠）」；
 * - 每行最多平铺 3 个最常用直达出口按钮，其余出口统一收进右侧紧凑「更多」下拉，视觉克制清爽；
 * - 采用顶部吸顶（flex: none）+ 底部唯一列表滚动区（.routing-scroll-area），严禁出现外层+内层双滚动条；
 * - 所有操作回执均在面板内紧凑状态行呈现，严禁弹出独立 Toast 悬浮窗遮挡灵动岛；
 * - 样式 100% 复用全局主题 CSS 变量，严禁硬编码高对比裸色值。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import Icon from '@/components/Icon'
import { PagedStrip, useContainerPageSize, usePagedItems } from '@/components/PagedStrip'
import MotionSwitch from '@/components/MotionSwitch'
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect'
import { invokeHost } from '@/lib/desktop/desktop'
import { setIslandPageStatus } from '@/features/island/pageStatus'
import { useEscapeLayer } from '@/lib/escapeLayers'
import {
  formatTargetLabel,
  formatTrafficBytes,
  type FlClashActiveApp,
  type FlClashActiveDomain,
  type FlClashAppRule,
  type FlClashDomainRule,
  type FlClashMutationResult,
  type FlClashSnapshot,
  type FlClashTrafficReportExportResult,
  type FlClashTrafficSnapshot,
  type ScriptApplyResult,
  type ScriptImportPreview,
  type SitePreset
} from './types'
import './routing.css'

export interface FlClashRoutingPanelProps {
  active?: boolean
}

type RoutingSubTab = 'quick' | 'domains' | 'apps' | 'traffic'
type TrafficDimension = 'outlets' | 'domains' | 'apps'

interface DomainDraft {
  id: string
  label: string
  pattern: string
  matchType: 'DOMAIN-SUFFIX' | 'DOMAIN'
  extraText: string
  target: string
  enabled: boolean
}

interface AppDraft {
  id: string
  label: string
  processName: string
  target: string
  enabled: boolean
}

const MATCH_TYPE_OPTIONS: readonly SelectOption[] = [
  { value: 'DOMAIN-SUFFIX', label: '域名后缀' },
  { value: 'DOMAIN', label: '精确域名' }
]

const EMPTY_SNAPSHOT: FlClashSnapshot = {
  connected: false,
  mihomoVersion: null,
  controller: null,
  activeProfileLabel: null,
  scriptPath: null,
  scriptHasHook: false,
  backupExists: false,
  hookMounted: false,
  mountedProviderCount: 0,
  ruleServerRunning: false,
  ruleServerPort: 0,
  ruleServerError: null,
  recentForegroundApp: null,
  proxyGroups: [],
  browserSites: [],
  otherApps: [],
  activeDomains: [],
  activeApps: [],
  config: {
    schemaVersion: 1,
    listenPort: 0,
    flclashDataDir: null,
    domainRules: [],
    appRules: []
  },
  presets: [],
  error: null
}

const EMPTY_TRAFFIC: FlClashTrafficSnapshot = {
  schemaVersion: 1,
  recording: true,
  bytesSupported: false,
  startedAtMs: null,
  lastSampleAtMs: null,
  sampleCount: 0,
  totalUploadBytes: 0,
  totalDownloadBytes: 0,
  totalBytes: 0,
  totalConnections: 0,
  scopeNote: '仅统计经过 FlClash / Mihomo 代理引擎的连接，已脱敏',
  outlets: [],
  topDomains: [],
  topApps: [],
  topRules: []
}

const TRAFFIC_BADGE_TINTS = [
  { color: 'var(--tint-cyan)', bg: 'var(--tint-cyan-weak)', border: 'var(--tint-cyan-border)' },
  { color: 'var(--tint-emerald)', bg: 'var(--tint-emerald-weak)', border: 'var(--tint-emerald-border)' },
  { color: 'var(--tint-sky)', bg: 'var(--tint-sky-weak)', border: 'var(--tint-sky-border)' },
  { color: 'var(--tint-amber)', bg: 'var(--tint-amber-weak)', border: 'var(--tint-amber-border)' },
  { color: 'var(--tint-coral)', bg: 'var(--tint-coral-weak)', border: 'var(--tint-coral-border)' },
  { color: 'var(--tint-violet)', bg: 'var(--tint-violet-weak)', border: 'var(--tint-violet-border)' }
] as const

function pickTargetTint(target: string) {
  if (target === 'DIRECT') return TRAFFIC_BADGE_TINTS[1]
  if (target === 'REJECT') return TRAFFIC_BADGE_TINTS[4]
  let h = 0
  for (let i = 0; i < target.length; i += 1) {
    h = (h * 31 + target.charCodeAt(i)) >>> 0
  }
  return TRAFFIC_BADGE_TINTS[h % TRAFFIC_BADGE_TINTS.length]
}

export function FlClashRoutingPanel({ active = true }: FlClashRoutingPanelProps) {
  const [subTab, setSubTab] = useState<RoutingSubTab>('quick')
  const [snapshot, setSnapshot] = useState<FlClashSnapshot>(EMPTY_SNAPSHOT)
  const [traffic, setTraffic] = useState<FlClashTrafficSnapshot>(EMPTY_TRAFFIC)
  const [trafficDim, setTrafficDim] = useState<TrafficDimension>('outlets')
  const [loading, setLoading] = useState(false)
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set())
  const reqSeqRef = useRef(0)
  const addBusyKey = useCallback((key: string) => {
    setBusyKeys((prev) => {
      if (prev.has(key)) return prev
      const next = new Set(prev)
      next.add(key)
      return next
    })
  }, [])
  const removeBusyKey = useCallback((key: string) => {
    setBusyKeys((prev) => {
      if (!prev.has(key)) return prev
      const next = new Set(prev)
      next.delete(key)
      return next
    })
  }, [])
  const hasBusyPrefix = useCallback(
    (prefix: string) => {
      for (const key of busyKeys) {
        if (key.startsWith(prefix)) return true
      }
      return false
    },
    [busyKeys]
  )
  const [feedback, setFeedbackState] = useState<{
    text: string
    tone: 'ok' | 'warn' | 'err'
  } | null>(null)
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [expandedAppName, setExpandedAppName] = useState<string | null>(null)

  const [scriptDrawerOpen, setScriptDrawerOpen] = useState(false)
  const [scriptPreview, setScriptPreview] = useState<ScriptImportPreview | null>(null)
  const [scriptBusy, setScriptBusy] = useState(false)
  const [scriptError, setScriptError] = useState('')

  useEscapeLayer(scriptDrawerOpen, () => {
    setScriptDrawerOpen(false)
  })

  useEffect(() => {
    if (!active) setScriptDrawerOpen(false)
  }, [active])
  const scrollRef = useRef<HTMLDivElement | null>(null)

  const [domainQuery, setDomainQuery] = useState('')
  const [domainFormOpen, setDomainFormOpen] = useState(false)
  const [expandedDomainId, setExpandedDomainId] = useState<string | null>(null)
  const [domainDraft, setDomainDraft] = useState<DomainDraft>({
    id: '',
    label: '',
    pattern: '',
    matchType: 'DOMAIN-SUFFIX',
    extraText: '',
    target: 'DIRECT',
    enabled: true
  })

  const [appQuery, setAppQuery] = useState('')
  const [appFormOpen, setAppFormOpen] = useState(false)
  const [appDraft, setAppDraft] = useState<AppDraft>({
    id: '',
    label: '',
    processName: '',
    target: 'DIRECT',
    enabled: true
  })

  const setFeedback = useCallback(
    (text: string, tone: 'ok' | 'warn' | 'err' = 'ok') => {
      if (feedbackTimerRef.current) {
        clearTimeout(feedbackTimerRef.current)
        feedbackTimerRef.current = null
      }
      setFeedbackState({ text, tone })
      feedbackTimerRef.current = setTimeout(() => {
        setFeedbackState(null)
        feedbackTimerRef.current = null
      }, 4200)
    },
    []
  )

  const browserSites = useMemo(
    () => snapshot.browserSites ?? snapshot.activeDomains ?? [],
    [snapshot.browserSites, snapshot.activeDomains]
  )

  const otherApps = useMemo(
    () => snapshot.otherApps ?? snapshot.activeApps.filter((a) => !a.isBrowser),
    [snapshot.otherApps, snapshot.activeApps]
  )

  const subTabs = useMemo<{ value: RoutingSubTab; label: string; count: string }[]>(
    () => [
      { value: 'quick', label: '快捷切换', count: '' },
      {
        value: 'domains',
        label: '域名规则',
        count: snapshot.config.domainRules.length
          ? String(snapshot.config.domainRules.length)
          : ''
      },
      {
        value: 'apps',
        label: '应用规则',
        count: snapshot.config.appRules.length ? String(snapshot.config.appRules.length) : ''
      },
      {
        value: 'traffic',
        label: '流量统计',
        count: traffic.outlets.length ? String(traffic.outlets.length) : ''
      }
    ],
    [snapshot.config.domainRules.length, snapshot.config.appRules.length, traffic.outlets.length]
  )

  const targetSelectOptions = useMemo<SelectOption[]>(
    () =>
      snapshot.proxyGroups.map((g) => ({
        value: g.name,
        label: g.isBuiltin ? formatTargetLabel(g.name) : g.name
      })),
    [snapshot.proxyGroups]
  )

  const quickTargets = useMemo(() => {
    const groups = snapshot.proxyGroups
    const custom = groups.filter((g) => !g.isBuiltin && g.isPreferred)
    const direct = groups.find((g) => g.name === 'DIRECT')
    const picked = [...custom.slice(0, 2)]
    if (direct) picked.push(direct)
    if (picked.length < 3) {
      for (const g of groups) {
        if (picked.length >= 3) break
        if (!picked.some((p) => p.name === g.name)) picked.push(g)
      }
    }
    return picked.slice(0, 3)
  }, [snapshot.proxyGroups])

  const extraTargets = useMemo<SelectOption[]>(() => {
    const quickNames = new Set(quickTargets.map((g) => g.name))
    return snapshot.proxyGroups
      .filter((g) => !quickNames.has(g.name))
      .map((g) => ({ value: g.name, label: formatTargetLabel(g.name) }))
  }, [quickTargets, snapshot.proxyGroups])

  const defaultTargetName = quickTargets[0]?.name || 'DIRECT'

  const statusTone: 'ok' | 'warn' | 'err' = !snapshot.connected
    ? 'err'
    : !snapshot.hookMounted || !snapshot.ruleServerRunning
      ? 'warn'
      : 'ok'

  const statusHeadline = useMemo(() => {
    if (!snapshot.connected) return '未连 FlClash'
    const ver = snapshot.mihomoVersion ? `Mihomo ${snapshot.mihomoVersion}` : 'FlClash 已连'
    if (!snapshot.hookMounted) return `${ver} · 规则源未挂载`
    return ver
  }, [snapshot.connected, snapshot.mihomoVersion, snapshot.hookMounted])

  const showMountBanner = !scriptDrawerOpen && snapshot.connected && !snapshot.hookMounted

  const filteredDomainRules = useMemo(() => {
    const q = domainQuery.trim().toLowerCase()
    const list = snapshot.config.domainRules
    if (!q) return list
    return list.filter(
      (r) =>
        r.pattern.toLowerCase().includes(q) ||
        r.label.toLowerCase().includes(q) ||
        r.target.toLowerCase().includes(q) ||
        r.extraDomains.some((d) => d.toLowerCase().includes(q))
    )
  }, [domainQuery, snapshot.config.domainRules])

  const filteredAppRules = useMemo(() => {
    const q = appQuery.trim().toLowerCase()
    const list = snapshot.config.appRules
    if (!q) return list
    return list.filter(
      (r) =>
        r.processName.toLowerCase().includes(q) ||
        r.label.toLowerCase().includes(q) ||
        r.target.toLowerCase().includes(q)
    )
  }, [appQuery, snapshot.config.appRules])

  const [quickSection, setQuickSection] = useState<'sites' | 'apps'>('sites')
  const sitesGridRef = useRef<HTMLDivElement | null>(null)
  const otherAppsListRef = useRef<HTMLDivElement | null>(null)
  const domainListRef = useRef<HTMLDivElement | null>(null)
  const appListRef = useRef<HTMLDivElement | null>(null)
  const trafficListRef = useRef<HTMLDivElement | null>(null)
  const siteRowsPerPage = useContainerPageSize(sitesGridRef, 46, 6, 3, 2, 6, subTab)
  const otherAppsPageSize = useContainerPageSize(otherAppsListRef, 76, 4, 2, 1, 6, subTab, true)
  const domainRulesPageSize = useContainerPageSize(domainListRef, 36, 4, 5, 2, 10, subTab, true)
  const appRulesPageSize = useContainerPageSize(appListRef, 36, 4, 5, 2, 10, subTab, true)
  const trafficPageSize = useContainerPageSize(trafficListRef, 36, 4, 4, 2, 10, subTab, true)
  const browserSitesPager = usePagedItems(browserSites, siteRowsPerPage * 2, quickSection)
  const otherAppsPager = usePagedItems(otherApps, otherAppsPageSize, quickSection)
  const domainRulesPager = usePagedItems(filteredDomainRules, domainRulesPageSize, domainQuery)
  const appRulesPager = usePagedItems(filteredAppRules, appRulesPageSize, appQuery)
  const trafficOutletsPager = usePagedItems(traffic.outlets, trafficPageSize, trafficDim)
  const trafficDomainsPager = usePagedItems(traffic.topDomains, trafficPageSize, trafficDim)
  const trafficAppsPager = usePagedItems(traffic.topApps, trafficPageSize, trafficDim)

  const selectableActiveProcesses = useMemo(() => {
    const existing = new Set(snapshot.config.appRules.map((r) => r.processName.toLowerCase()))
    return snapshot.activeApps
      .filter((a) => !existing.has(a.processName.toLowerCase()))
      .slice(0, 8)
  }, [snapshot.config.appRules, snapshot.activeApps])

  useEffect(() => {
    if (!snapshot.connected) {
      setIslandPageStatus('routing', '分流 · 未连 FlClash', '未连接')
    } else if (!snapshot.hookMounted) {
      setIslandPageStatus('routing', '分流 · 待挂载规则源', '待挂载')
    } else {
      const domCount = snapshot.config.domainRules.length
      const appCount = snapshot.config.appRules.length
      setIslandPageStatus('routing', `分流 · ${domCount} 网站 / ${appCount} 应用`, '已连接')
    }
  }, [
    snapshot.connected,
    snapshot.hookMounted,
    snapshot.config.domainRules.length,
    snapshot.config.appRules.length
  ])

  const toggleAppDomains = useCallback((processName: string) => {
    setExpandedAppName((prev) => (prev === processName ? null : processName))
  }, [])

  const addSubDomainAsRule = useCallback(
    (domain: string, fallbackTarget: string) => {
      const preset = snapshot.presets.find(
        (p) => p.primaryDomain === domain || p.extraDomains.includes(domain)
      )
      setDomainDraft({
        id: '',
        label: preset?.label ?? '',
        pattern: preset?.primaryDomain ?? domain,
        matchType: 'DOMAIN-SUFFIX',
        extraText: preset ? preset.extraDomains.join(', ') : '',
        target: snapshot.proxyGroups.some((g) => g.name === fallbackTarget)
          ? fallbackTarget
          : defaultTargetName,
        enabled: true
      })
      setSubTab('domains')
      setDomainFormOpen(true)
    },
    [snapshot.presets, snapshot.proxyGroups, defaultTargetName]
  )

  const refreshTraffic = useCallback(
    async (silent = false) => {
      try {
        const data = await invokeHost<FlClashTrafficSnapshot>('flclash_get_traffic_snapshot')
        setTraffic(data)
      } catch (err) {
        if (!silent) setFeedback(`读取流量统计失败：${String(err)}`, 'err')
      }
    },
    [setFeedback]
  )

  const toggleTrafficRecording = useCallback(async () => {
    addBusyKey('traffic-rec')
    try {
      const next = !traffic.recording
      const data = await invokeHost<FlClashTrafficSnapshot>('flclash_set_traffic_recording', {
        enabled: next
      })
      setTraffic(data)
      setFeedback(next ? '已开启出口流量只读统计' : '已暂停流量统计（后台零轮询）', 'ok')
    } catch (err) {
      setFeedback(`切换统计状态失败：${String(err)}`, 'err')
    } finally {
      removeBusyKey('traffic-rec')
    }
  }, [addBusyKey, removeBusyKey, setFeedback, traffic.recording])

  const resetTrafficStats = useCallback(async () => {
    addBusyKey('traffic-reset')
    try {
      const data = await invokeHost<FlClashTrafficSnapshot>('flclash_reset_traffic_stats')
      setTraffic(data)
      setFeedback('已清空累计流量记录', 'ok')
    } catch (err) {
      setFeedback(`清空流量记录失败：${String(err)}`, 'err')
    } finally {
      removeBusyKey('traffic-reset')
    }
  }, [addBusyKey, removeBusyKey, setFeedback])

  const exportTrafficReport = useCallback(
    async (saveToDesktop: boolean, copyToClipboard: boolean) => {
      const key = saveToDesktop ? 'traffic-export' : 'traffic-copy'
      addBusyKey(key)
      try {
        const res = await invokeHost<FlClashTrafficReportExportResult>(
          'flclash_export_traffic_report',
          { saveToDesktop, copyToClipboard }
        )
        setFeedback(res.message, 'ok')
      } catch (err) {
        setFeedback(`生成优化报告失败：${String(err)}`, 'err')
      } finally {
        removeBusyKey(key)
      }
    },
    [addBusyKey, removeBusyKey, setFeedback]
  )

  useEffect(() => {
    if (!active || subTab !== 'traffic') return
    void refreshTraffic(true)
    if (!traffic.recording) return
    const timer = window.setInterval(() => {
      void refreshTraffic(true)
    }, 3000)
    return () => window.clearInterval(timer)
  }, [active, subTab, traffic.recording, refreshTraffic])

  const refreshSnapshot = useCallback(
    async (silent = false) => {
      const seq = ++reqSeqRef.current
      setLoading(true)
      try {
        const data = await invokeHost<FlClashSnapshot>('flclash_get_snapshot')
        if (seq !== reqSeqRef.current) return
        setSnapshot(data)
        if (!silent && data.error) {
          setFeedback(data.error, 'warn')
        }
      } catch (err) {
        if (seq !== reqSeqRef.current) return
        setFeedback(`读取 FlClash 状态失败：${String(err)}`, 'err')
      } finally {
        if (seq === reqSeqRef.current) setLoading(false)
      }
    },
    [setFeedback]
  )

  const quickAssignDomain = useCallback(
    async (item: FlClashActiveDomain, target: string) => {
      const key = `dom:${item.domain}`
      addBusyKey(key)
      try {
        const res = await invokeHost<FlClashMutationResult>('flclash_quick_assign_domain', {
          domain: item.domain,
          target,
          includePresetExtras: true
        })
        setSnapshot((prev) => ({ ...prev, config: res.config }))
        setFeedback(res.message, res.needsFlclashReload ? 'warn' : 'ok')
        await refreshSnapshot(true)
      } catch (err) {
        setFeedback(`切换域名出口失败：${String(err)}`, 'err')
      } finally {
        removeBusyKey(key)
      }
    },
    [addBusyKey, removeBusyKey, refreshSnapshot, setFeedback]
  )

  const quickAssignApp = useCallback(
    async (item: FlClashActiveApp, target: string) => {
      const key = `app:${item.processName}`
      addBusyKey(key)
      try {
        const res = await invokeHost<FlClashMutationResult>('flclash_quick_assign_app', {
          processName: item.processName,
          target
        })
        setSnapshot((prev) => ({ ...prev, config: res.config }))
        setFeedback(res.message, res.needsFlclashReload ? 'warn' : 'ok')
        await refreshSnapshot(true)
      } catch (err) {
        setFeedback(`切换应用出口失败：${String(err)}`, 'err')
      } finally {
        removeBusyKey(key)
      }
    },
    [addBusyKey, removeBusyKey, refreshSnapshot, setFeedback]
  )

  const openNewDomainForm = useCallback(() => {
    setDomainDraft({
      id: '',
      label: '',
      pattern: '',
      matchType: 'DOMAIN-SUFFIX',
      extraText: '',
      target: defaultTargetName,
      enabled: true
    })
    setDomainFormOpen(true)
  }, [defaultTargetName])

  const editDomainRule = useCallback((rule: FlClashDomainRule) => {
    setDomainDraft({
      id: rule.id,
      label: rule.label,
      pattern: rule.pattern,
      matchType: rule.matchType === 'DOMAIN' ? 'DOMAIN' : 'DOMAIN-SUFFIX',
      extraText: rule.extraDomains.join(', '),
      target: rule.target,
      enabled: rule.enabled
    })
    setDomainFormOpen(true)
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' }))
  }, [])

  const applyPresetToDraft = useCallback((preset: SitePreset) => {
    setDomainDraft((prev) => ({
      ...prev,
      label: preset.label,
      pattern: preset.primaryDomain,
      matchType: 'DOMAIN-SUFFIX',
      extraText: preset.extraDomains.join(', ')
    }))
  }, [])

  const saveDomainRule = useCallback(
    async (rule: FlClashDomainRule): Promise<boolean> => {
      const key = `save-dom:${rule.id || rule.pattern}`
      addBusyKey(key)
      try {
        const res = await invokeHost<FlClashMutationResult>('flclash_upsert_domain_rule', { rule })
        setSnapshot((prev) => ({ ...prev, config: res.config }))
        setFeedback(res.message, res.needsFlclashReload ? 'warn' : 'ok')
        await refreshSnapshot(true)
        return true
      } catch (err) {
        setFeedback(`保存域名规则失败：${String(err)}`, 'err')
        return false
      } finally {
        removeBusyKey(key)
      }
    },
    [addBusyKey, removeBusyKey, refreshSnapshot, setFeedback]
  )

  const submitDomainForm = useCallback(
    async (event: FormEvent) => {
      event.preventDefault()
      if (hasBusyPrefix('save-dom:')) return
      const pattern = domainDraft.pattern.trim()
      if (!pattern) {
        setFeedback('请输入主域名', 'warn')
        return
      }
      const extraDomains = domainDraft.extraText
        .split(/[\n,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)

      const rule: FlClashDomainRule = {
        id: domainDraft.id,
        label: domainDraft.label.trim(),
        pattern,
        matchType: domainDraft.matchType,
        extraDomains,
        target: domainDraft.target,
        enabled: domainDraft.enabled
      }
      const ok = await saveDomainRule(rule)
      if (ok) setDomainFormOpen(false)
    },
    [domainDraft, saveDomainRule, setFeedback, hasBusyPrefix]
  )

  const removeDomainRule = useCallback(
    async (rule: FlClashDomainRule) => {
      const key = `del-dom:${rule.id}`
      addBusyKey(key)
      try {
        const res = await invokeHost<FlClashMutationResult>('flclash_delete_domain_rule', {
          id: rule.id
        })
        setSnapshot((prev) => ({ ...prev, config: res.config }))
        setFeedback(res.message, 'ok')
        await refreshSnapshot(true)
      } catch (err) {
        setFeedback(`删除域名规则失败：${String(err)}`, 'err')
      } finally {
        removeBusyKey(key)
      }
    },
    [addBusyKey, removeBusyKey, refreshSnapshot, setFeedback]
  )

  const openNewAppForm = useCallback(() => {
    setAppDraft({
      id: '',
      label: '',
      processName: '',
      target: defaultTargetName,
      enabled: true
    })
    setAppFormOpen(true)
  }, [defaultTargetName])

  const saveAppRule = useCallback(
    async (rule: FlClashAppRule): Promise<boolean> => {
      const key = `save-app:${rule.id || rule.processName}`
      addBusyKey(key)
      try {
        const res = await invokeHost<FlClashMutationResult>('flclash_upsert_app_rule', { rule })
        setSnapshot((prev) => ({ ...prev, config: res.config }))
        setFeedback(res.message, res.needsFlclashReload ? 'warn' : 'ok')
        await refreshSnapshot(true)
        return true
      } catch (err) {
        setFeedback(`保存应用规则失败：${String(err)}`, 'err')
        return false
      } finally {
        removeBusyKey(key)
      }
    },
    [addBusyKey, removeBusyKey, refreshSnapshot, setFeedback]
  )

  const submitAppForm = useCallback(
    async (event: FormEvent) => {
      event.preventDefault()
      if (hasBusyPrefix('save-app:')) return
      const processName = appDraft.processName.trim()
      if (!processName) {
        setFeedback('请输入进程名', 'warn')
        return
      }
      const rule: FlClashAppRule = {
        id: appDraft.id,
        label: appDraft.label.trim(),
        processName,
        target: appDraft.target,
        enabled: appDraft.enabled
      }
      const ok = await saveAppRule(rule)
      if (ok) setAppFormOpen(false)
    },
    [appDraft, saveAppRule, setFeedback, hasBusyPrefix]
  )

  const removeAppRule = useCallback(
    async (rule: FlClashAppRule) => {
      const key = `del-app:${rule.id}`
      addBusyKey(key)
      try {
        const res = await invokeHost<FlClashMutationResult>('flclash_delete_app_rule', {
          id: rule.id
        })
        setSnapshot((prev) => ({ ...prev, config: res.config }))
        setFeedback(res.message, 'ok')
        await refreshSnapshot(true)
      } catch (err) {
        setFeedback(`删除应用规则失败：${String(err)}`, 'err')
      } finally {
        removeBusyKey(key)
      }
    },
    [addBusyKey, removeBusyKey, refreshSnapshot, setFeedback]
  )

  const loadScriptPreview = useCallback(async () => {
    setScriptBusy(true)
    setScriptError('')
    try {
      const preview = await invokeHost<ScriptImportPreview>('flclash_preview_script_import')
      setScriptPreview(preview)
    } catch (err) {
      setScriptPreview(null)
      setScriptError(String(err))
      setFeedback(`读取脚本失败：${String(err)}`, 'err')
    } finally {
      setScriptBusy(false)
    }
  }, [setFeedback])

  const openScriptDrawer = useCallback(async () => {
    if (scriptDrawerOpen) {
      setScriptDrawerOpen(false)
      return
    }
    setScriptDrawerOpen(true)
    await loadScriptPreview()
  }, [scriptDrawerOpen, loadScriptPreview])

  const applyScriptHook = useCallback(async () => {
    setScriptBusy(true)
    try {
      const res = await invokeHost<ScriptApplyResult>('flclash_apply_script_hook')
      setFeedback(res.message, res.needsFlclashReload ? 'warn' : 'ok')
      setScriptDrawerOpen(false)
      await refreshSnapshot(true)
    } catch (err) {
      setFeedback(`写入脚本钩子失败：${String(err)}`, 'err')
    } finally {
      setScriptBusy(false)
    }
  }, [refreshSnapshot, setFeedback])

  const restoreScriptBackup = useCallback(async () => {
    setScriptBusy(true)
    try {
      const msg = await invokeHost<string>('flclash_restore_script_backup')
      setFeedback(msg, 'ok')
      setScriptDrawerOpen(false)
      await refreshSnapshot(true)
    } catch (err) {
      setFeedback(`恢复脚本备份失败：${String(err)}`, 'err')
    } finally {
      setScriptBusy(false)
    }
  }, [refreshSnapshot, setFeedback])

  const reloadAllProviders = useCallback(async () => {
    addBusyKey('reload-all')
    try {
      const msg = await invokeHost<string>('flclash_reload_all_providers')
      setFeedback(msg, 'ok')
      await refreshSnapshot(true)
    } catch (err) {
      setFeedback(String(err), 'warn')
    } finally {
      removeBusyKey('reload-all')
    }
  }, [addBusyKey, removeBusyKey, refreshSnapshot, setFeedback])

  const onAppExtraSelect = useCallback(
    (item: FlClashActiveApp, val: string | number) => {
      const target = String(val || '').trim()
      if (target) void quickAssignApp(item, target)
    },
    [quickAssignApp]
  )

  useEffect(() => {
    if (active) void refreshSnapshot(true)
  }, [active, refreshSnapshot])

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) {
        clearTimeout(feedbackTimerRef.current)
        feedbackTimerRef.current = null
      }
    }
  }, [])

  const ghostBtn =
    'routing-ghost-btn lg-glass-chip inline-flex items-center justify-center gap-1 h-7 px-2.5 rounded-chip text-ink-2 text-xs font-medium whitespace-nowrap transition-colors hover:text-ink disabled:opacity-45 disabled:pointer-events-none'
  const ctaBtn =
    'routing-cta-btn inline-flex items-center justify-center gap-1 h-7 px-3 rounded-chip bg-accent text-accent-text text-xs font-semibold whitespace-nowrap transition-colors hover:bg-accent-hover focus-visible:shadow-[var(--glass-focus-ring)] disabled:opacity-45 disabled:pointer-events-none'
  const iconBtn =
    'routing-icon-btn lg-glass-chip inline-flex items-center justify-center gap-1 h-7 min-w-[28px] px-1.5 rounded-chip text-ink-2 text-xs font-medium transition-colors hover:text-ink disabled:opacity-40 disabled:pointer-events-none'
  const inputCls =
    'routing-input lg-glass-input w-full h-7 px-2.5 rounded-chip text-ink text-xs placeholder:text-ink-2 transition-shadow'

  const targetPillClass = (selected: boolean, name: string): string => {
    const base =
      'routing-target-btn inline-flex items-center justify-center gap-1 h-6 px-2 rounded-chip text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-45 disabled:pointer-events-none'
    if (selected) {
      if (name === 'REJECT') {
        return `${base} is-selected is-reject lg-glass-selected text-danger border-danger/30`
      }
      if (name === 'DIRECT') {
        return `${base} is-selected is-direct lg-glass-selected text-success border-success/30`
      }
      return `${base} is-selected lg-glass-selected text-ink`
    }
    if (name === 'REJECT') {
      return `${base} is-reject lg-glass-chip border-0 text-ink-2 hover:text-danger`
    }
    if (name === 'DIRECT') {
      return `${base} is-direct lg-glass-chip border-0 text-ink-2 hover:text-success`
    }
    return `${base} lg-glass-chip border-0 text-ink-2 hover:text-ink`
  }

  const targetDotClass = (selected: boolean, name: string): string => {
    const tone =
      name === 'DIRECT' ? 'bg-success' : name === 'REJECT' ? 'bg-danger' : 'bg-current'
    return `routing-target-dot flex-none w-1.5 h-1.5 rounded-full ${tone} ${selected ? 'opacity-100' : 'opacity-55'}`
  }

  return (
    <section
      className="routing-panel relative flex flex-col gap-2 min-w-0 h-[420px] max-h-[420px] overflow-hidden text-ink"
      aria-label="FlClash 分流管理"
    >
      <div className="routing-sticky-header flex-none flex flex-col gap-2">
        <div className="routing-head flex items-center justify-between gap-2 min-w-0 px-0.5 py-0.5">
          <div className="routing-status flex items-center gap-1.5 min-w-0">
            <span
              className={`routing-dot is-${statusTone} flex-none w-2 h-2 rounded-full ${
                statusTone === 'ok'
                  ? 'bg-success'
                  : statusTone === 'warn'
                    ? 'bg-warning'
                    : statusTone === 'err'
                      ? 'bg-danger'
                      : 'bg-ink-3'
              }`}
              aria-hidden="true"
            />
            <span className="routing-status-text text-sm font-semibold text-ink truncate">
              {statusHeadline}
            </span>
            {snapshot.activeProfileLabel ? (
              <span
                className="routing-profile-chip lg-glass-chip flex-none max-w-[120px] truncate px-1.5 py-0.5 rounded-chip text-ink-2 text-2xs font-medium"
                title={snapshot.activeProfileLabel}
              >
                {snapshot.activeProfileLabel}
              </span>
            ) : null}
          </div>
          <div className="routing-head-actions flex-none inline-flex items-center gap-1">
            <button
              type="button"
              className={`${iconBtn}${scriptDrawerOpen ? ' is-active lg-glass-selected text-ink font-semibold' : ''}`}
              title="脚本导入与动态挂载"
              aria-label="脚本导入与动态挂载"
              onClick={() => void openScriptDrawer()}
            >
              <Icon name="terminal" size={13} stroke={1.8} />
              <span className="routing-btn-label">脚本</span>
            </button>
            {snapshot.connected && snapshot.hookMounted ? (
              <button
                type="button"
                className={iconBtn}
                disabled={busyKeys.has('reload-all')}
                title="热重载全部规则集"
                aria-label="热重载全部规则集"
                onClick={() => void reloadAllProviders()}
              >
                <Icon name="swap" size={13} stroke={1.8} />
              </button>
            ) : null}
            <button
              type="button"
              className={iconBtn}
              disabled={loading}
              title="刷新活跃连接"
              aria-label="刷新活跃连接"
              onClick={() => void refreshSnapshot(false)}
            >
              <Icon name="refresh" size={13} stroke={1.8} />
            </button>
          </div>
        </div>

        {feedback ? (
          <div
            className={`routing-feedback is-${feedback.tone} pointer-events-none absolute left-2 right-2 bottom-2 z-30 flex items-center px-2.5 py-1.5 rounded-chip text-xs font-medium shadow-[var(--pop-shadow)]`}
            role="status"
          >
            <span className="routing-feedback-text min-w-0 break-words">{feedback.text}</span>
          </div>
        ) : null}

        {showMountBanner ? (
          <div className="routing-banner flex items-center justify-between gap-2 px-3 py-1.5 rounded-tile bg-warning-weak border border-warning/25 text-xs text-ink">
            <span className="routing-banner-text flex-1 min-w-0 text-ink-2 truncate">
              {snapshot.scriptHasHook ? '待激活规则源' : '规则源未挂载'}
            </span>
            {!snapshot.scriptHasHook ? (
              <button type="button" className={ctaBtn} onClick={() => void openScriptDrawer()}>
                导入并挂载
              </button>
            ) : (
              <button type="button" className={ghostBtn} onClick={() => void refreshSnapshot(false)}>
                重新检测
              </button>
            )}
          </div>
        ) : null}

        {scriptDrawerOpen ? (
          <div className="routing-card routing-script-drawer absolute inset-x-0 top-[52px] bottom-0 z-30 flex flex-col gap-2 p-3 rounded-card overflow-y-auto scroll-y">
            <div className="routing-card-head flex items-center justify-between gap-2">
              <span className="routing-card-title text-sm font-semibold text-ink">脚本导入</span>
              <button
                type="button"
                className={ghostBtn}
                onClick={() => setScriptDrawerOpen(false)}
              >
                关闭
              </button>
            </div>

            {scriptBusy && !scriptPreview ? (
              <p className="routing-muted m-0 text-xs text-ink-2">解析中…</p>
            ) : scriptError ? (
              <div className="routing-error-box flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-chip bg-danger-weak border border-danger/25 text-xs text-danger">
                <span className="min-w-0 break-words">{scriptError}</span>
                <button type="button" className={ghostBtn} onClick={() => void loadScriptPreview()}>
                  重试
                </button>
              </div>
            ) : scriptPreview ? (
              <>
                <div className="routing-meta-row flex items-center justify-between gap-2 text-xs text-ink-2">
                  <span>
                    {scriptPreview.domainRules.length} 域名 · {scriptPreview.appRules.length} 应用
                  </span>
                  {scriptPreview.backupExists ? (
                    <span className="routing-chip px-1.5 py-0.5 rounded bg-[var(--glass-chip-bg)] text-ink-2 text-2xs font-mono">
                      .dhl.bak
                    </span>
                  ) : null}
                </div>

                {scriptPreview.corrections.length ? (
                  <div className="routing-correction-box flex flex-col gap-1 p-2 max-h-24 overflow-y-auto scroll-y rounded-tile bg-[var(--glass-chip-bg)] text-xs">
                    {scriptPreview.corrections.map((item) => (
                      <div key={item.original} className="routing-correction-item flex items-start gap-1.5">
                        <span className="routing-correction-tag flex-none px-1.5 py-0.5 rounded bg-warning-weak text-warning text-2xs font-semibold">
                          纠偏
                        </span>
                        <span
                          className="routing-correction-text min-w-0 text-ink-2 font-mono text-2xs whitespace-normal break-all"
                          title={`${item.original} → ${item.corrected}`}
                        >
                          <code>{item.original}</code> → <code>{item.corrected}</code>
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}

                <div className="routing-drawer-actions flex flex-wrap items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    className={ctaBtn}
                    disabled={scriptBusy}
                    onClick={() => void applyScriptHook()}
                  >
                    {scriptPreview.alreadyHooked ? '重新同步' : '导入并写入'}
                  </button>
                  {scriptPreview.backupExists ? (
                    <button
                      type="button"
                      className={ghostBtn}
                      disabled={scriptBusy}
                      onClick={() => void restoreScriptBackup()}
                    >
                      还原备份
                    </button>
                  ) : null}
                </div>
              </>
            ) : (
              <p className="routing-muted m-0 text-xs text-ink-2">未检测到脚本</p>
            )}
          </div>
        ) : null}

        <div className="routing-tabs-row">
          <div className="routing-tabs flex items-center gap-1 px-0.5" role="tablist" aria-label="分流视图">
            {subTabs.map((tab) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                className={`routing-tab inline-flex items-center gap-1.5 px-2 py-1 rounded-chip border border-transparent text-sm whitespace-nowrap transition-colors ${
                  subTab === tab.value
                    ? 'is-on lg-glass-selected text-ink font-semibold'
                    : 'text-ink-2 font-medium hover:bg-[var(--hover)] hover:text-ink'
                }`}
                data-tab={tab.value}
                aria-selected={subTab === tab.value}
                onClick={() => setSubTab(tab.value)}
              >
                <span className="routing-tab-label">{tab.label}</span>
                {tab.count ? (
                  <span className="routing-tab-count px-1.5 py-0.5 rounded-full bg-[var(--glass-chip-bg)] text-ink-2 text-2xs font-mono tabular-nums">
                    {tab.count}
                  </span>
                ) : null}
              </button>
            ))}
          </div>
        </div>

        {subTab === 'domains' ? (
          <div className="routing-toolbar flex items-center gap-2">
            <div className="routing-search-box lg-glass-input flex-1 min-w-0 inline-flex items-center gap-1.5 h-7 px-2.5 rounded-tile text-ink-2 transition-shadow">
              <Icon name="search" size={13} />
              <input
                value={domainQuery}
                onChange={(e) => setDomainQuery(e.target.value)}
                type="search"
                className="routing-search-input w-full min-w-0 bg-transparent border-0 text-xs text-ink placeholder:text-ink-2"
                placeholder="筛选域名或出口…"
                aria-label="筛选域名规则"
              />
            </div>
            <button type="button" className={ghostBtn} onClick={openNewDomainForm}>
              <Icon name="plus" size={13} />
              <span>添加域名</span>
            </button>
          </div>
        ) : subTab === 'apps' ? (
          <div className="routing-toolbar flex items-center gap-2">
            <div className="routing-search-box lg-glass-input flex-1 min-w-0 inline-flex items-center gap-1.5 h-7 px-2.5 rounded-tile text-ink-2 transition-shadow">
              <Icon name="search" size={13} />
              <input
                value={appQuery}
                onChange={(e) => setAppQuery(e.target.value)}
                type="search"
                className="routing-search-input w-full min-w-0 bg-transparent border-0 text-xs text-ink placeholder:text-ink-2"
                placeholder="筛选进程或出口…"
                aria-label="筛选应用规则"
              />
            </div>
            <button type="button" className={ghostBtn} onClick={openNewAppForm}>
              <Icon name="plus" size={13} />
              <span>添加应用</span>
            </button>
          </div>
        ) : subTab === 'traffic' ? (
          <div className="routing-toolbar flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                type="button"
                className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-tile text-xs font-medium transition-colors ${
                  traffic.recording
                    ? 'bg-warning-weak text-warning border border-warning/30'
                    : 'bg-accent text-accent-text border border-transparent hover:bg-accent-hover'
                }`}
                disabled={busyKeys.has('traffic-rec')}
                onClick={() => void toggleTrafficRecording()}
              >
                <Icon name={traffic.recording ? 'pause' : 'play'} size={12} />
                <span>{traffic.recording ? '暂停统计' : '开始统计'}</span>
              </button>
              <button
                type="button"
                className={ghostBtn}
                disabled={busyKeys.has('traffic-reset') || traffic.sampleCount === 0}
                title="清空当前累计流量"
                onClick={() => void resetTrafficStats()}
              >
                <Icon name="trash" size={12} />
                <span>清空</span>
              </button>
            </div>
            <div className="flex items-center gap-1.5 flex-none">
              <button
                type="button"
                className={ghostBtn}
                disabled={busyKeys.has('traffic-copy')}
                title="复制脱敏 Markdown 流量报告，直接粘贴给 Agent 分析优化分流规则"
                onClick={() => void exportTrafficReport(false, true)}
              >
                <Icon name="copy" size={12} />
                <span>复制给 Agent</span>
              </button>
              <button
                type="button"
                className={ghostBtn}
                disabled={busyKeys.has('traffic-export')}
                title="导出脱敏 Markdown 报告到桌面"
                onClick={() => void exportTrafficReport(true, false)}
              >
                <Icon name="download" size={12} />
                <span>导出文档</span>
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <div
        ref={scrollRef}
        className={`routing-scroll-area flex flex-1 min-h-0 flex-col ${
          domainFormOpen || appFormOpen || expandedAppName !== null || expandedDomainId !== null
            ? 'overflow-y-auto scroll-y'
            : 'overflow-hidden'
        }`}
      >
        {subTab === 'quick' ? (
          <div
            className="routing-view flex flex-1 min-h-0 flex-col gap-1.5 overflow-hidden"
            onWheel={quickSection === 'sites' ? browserSitesPager.onWheel : otherAppsPager.onWheel}
          >
            <div className="flex flex-none items-center gap-1">
              <button
                type="button"
                className={`h-6 px-2.5 rounded-full text-xs font-medium cursor-pointer transition-colors ${quickSection === 'sites' ? 'lg-glass-selected text-ink font-semibold' : 'lg-glass-chip text-ink-2 hover:text-ink'}`}
                onClick={() => setQuickSection('sites')}
              >
                浏览器网站 ({browserSites.length})
              </button>
              <button
                type="button"
                className={`h-6 px-2.5 rounded-full text-xs font-medium cursor-pointer transition-colors ${quickSection === 'apps' ? 'lg-glass-selected text-ink font-semibold' : 'lg-glass-chip text-ink-2 hover:text-ink'}`}
                onClick={() => setQuickSection('apps')}
              >
                其他应用 ({otherApps.length})
              </button>
            </div>

            {quickSection === 'sites' ? (
            <div className="routing-group flex flex-1 min-h-0 flex-col gap-1 overflow-hidden" data-group="browser-sites">
              {browserSites.length ? (
                <>
                <div ref={sitesGridRef} className="routing-list grid flex-1 min-h-0 grid-cols-2 content-start gap-1.5 overflow-hidden p-0.5">
                  {browserSitesPager.pageItems.map((item) => {
                    const activeTarget = item.configuredTarget || item.currentTarget
                    const isDirect = activeTarget.toUpperCase() === 'DIRECT'
                    const isReject = activeTarget.toUpperCase() === 'REJECT'
                    const pillTone = isReject
                      ? { bg: 'var(--tint-coral-weak)', color: 'var(--tint-coral)', border: 'var(--tint-coral-border)' }
                      : isDirect
                        ? { bg: 'var(--tint-emerald-weak)', color: 'var(--tint-emerald)', border: 'var(--tint-emerald-border)' }
                        : { bg: 'var(--tint-sky-weak)', color: 'var(--tint-sky)', border: 'var(--tint-sky-border)' }
                    const siteName = item.label || item.domain
                    const initial = (siteName.replace(/^www\./i, '').charAt(0) || 'S').toUpperCase()
                    const cycleNextTarget = () => {
                      if (!quickTargets.length) return
                      const curIdx = quickTargets.findIndex((g) => g.name === activeTarget)
                      const nextGrp = quickTargets[(curIdx + 1) % quickTargets.length]
                      if (nextGrp) void quickAssignDomain(item, nextGrp.name)
                    }
                    return (
                      <div
                        key={item.domain}
                        className={`routing-row lg-glass-card flex h-[46px] items-center justify-between gap-2 rounded-tile px-2.5 py-1.5 transition-colors hover:bg-[var(--glass-chip-hover-bg)]${
                          busyKeys.has(`dom:${item.domain}`) ? ' is-busy opacity-60 pointer-events-none' : ''
                        }`}
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <span
                            className="inline-flex h-6 w-6 flex-none items-center justify-center rounded-chip border font-mono text-[10.5px] font-bold"
                            style={{
                              background: pillTone.bg,
                              color: pillTone.color,
                              borderColor: pillTone.border
                            }}
                            aria-hidden="true"
                          >
                            {initial}
                          </span>
                          <div className="flex min-w-0 flex-1 flex-col">
                            <span className="routing-row-name truncate text-[12px] font-medium leading-tight text-ink" title={siteName}>
                              {siteName}
                            </span>
                            <span className="routing-row-sub truncate font-mono text-[10px] leading-tight text-ink-3" title={`${item.domain} · ${item.connectionCount} 连接`}>
                              {item.domain}
                            </span>
                          </div>
                        </div>

                        <button
                          type="button"
                          className="inline-flex h-[24px] max-w-[108px] flex-none items-center gap-1 rounded-full border px-2 text-[10.5px] font-semibold leading-none whitespace-nowrap transition-opacity hover:opacity-85 cursor-pointer"
                          style={{
                            background: pillTone.bg,
                            color: pillTone.color,
                            borderColor: pillTone.border
                          }}
                          disabled={busyKeys.has(`dom:${item.domain}`)}
                          title={`当前出口：${formatTargetLabel(activeTarget)}（点击切换出口）`}
                          onClick={cycleNextTarget}
                        >
                          <span
                            className="h-1.5 w-1.5 flex-none rounded-full"
                            style={{ background: pillTone.color }}
                            aria-hidden="true"
                          />
                          <span className="truncate">{formatTargetLabel(activeTarget)}</span>
                        </button>
                      </div>
                    )
                  })}
                </div>
                <PagedStrip
                  page={browserSitesPager.page}
                  totalPages={browserSitesPager.totalPages}
                  totalItems={browserSites.length}
                  onPageChange={browserSitesPager.setPage}
                  ariaLabel="浏览器网站分页导航"
                />
                </>
              ) : (
                <p className="routing-empty m-0 py-4 text-center text-xs text-ink-2">
                  暂无活跃网站
                </p>
              )}
            </div>
            ) : (
            <div className={`routing-group flex flex-1 min-h-0 flex-col gap-1 ${expandedAppName !== null ? 'overflow-visible' : 'overflow-hidden'}`} data-group="other-apps">
              {otherApps.length ? (
                <>
                <div ref={otherAppsListRef} className={`routing-list flex flex-1 min-h-0 flex-col gap-1 ${expandedAppName !== null ? 'overflow-visible' : 'overflow-hidden'}`}>
                  {otherAppsPager.pageItems.map((item) => {
                    const activeTarget = item.configuredTarget || item.currentTarget
                    const extraValue = extraTargets.some((o) => o.value === activeTarget)
                      ? activeTarget
                      : ''
                    const isOpen = expandedAppName === item.processName
                    return (
                      <div
                        key={item.processName}
                        className={`routing-row lg-glass-card border-0 flex flex-col gap-1.5 rounded-card px-2.5 py-2 transition-colors hover:bg-[var(--glass-chip-hover-bg)]${
                          busyKeys.has(`app:${item.processName}`)
                            ? ' is-busy opacity-60 pointer-events-none'
                            : ''
                        }`}
                      >
                        <div className="routing-row-top flex items-center justify-between gap-2 min-w-0">
                          <div className="routing-row-title-line flex items-center gap-1.5 min-w-0">
                            {item.domains.length ? (
                              <button
                                type="button"
                                className={`routing-fold-btn flex-none inline-flex items-center justify-center w-5 h-5 rounded text-ink-2 hover:bg-[var(--hover)] hover:text-ink${
                                  isOpen ? ' is-open' : ''
                                }`}
                                aria-expanded={isOpen}
                                aria-label={`展开或收起 ${item.processName} 连接的域名`}
                                onClick={() => toggleAppDomains(item.processName)}
                              >
                                <Icon name="chevron-right" size={12} />
                              </button>
                            ) : null}
                            <span className="routing-row-name text-sm font-medium text-ink truncate">
                              {item.processName}
                            </span>
                            {item.isRecentForeground ? (
                              <span className="routing-mini-badge flex-none px-1.5 py-0.5 rounded bg-[var(--glass-chip-bg)] text-ink text-2xs font-semibold">
                                当前
                              </span>
                            ) : null}
                            {item.domains.length ? (
                              <span className="routing-mini-badge flex-none px-1.5 py-0.5 rounded bg-[var(--glass-chip-bg)] text-ink-2 text-2xs">
                                {item.domains.length} 域名
                              </span>
                            ) : null}
                          </div>
                          <div className="routing-row-meta flex-none text-xs text-ink-2 tabular-nums">
                            <span>
                              {item.connectionCount > 0
                                ? `${item.connectionCount} 连接`
                                : '最近前台'}
                            </span>
                          </div>
                        </div>

                        <div className="routing-row-bottom flex items-center justify-between gap-2 min-w-0">
                          <div className="routing-quick-targets flex items-center flex-wrap gap-1 min-w-0">
                            {quickTargets.map((grp) => (
                              <button
                                key={grp.name}
                                type="button"
                                className={targetPillClass(activeTarget === grp.name, grp.name)}
                                disabled={busyKeys.has(`app:${item.processName}`)}
                                onClick={() => void quickAssignApp(item, grp.name)}
                              >
                                <span
                                  className={targetDotClass(activeTarget === grp.name, grp.name)}
                                  aria-hidden="true"
                                />
                                {formatTargetLabel(grp.name)}
                              </button>
                            ))}
                            {extraTargets.length ? (
                              <ThemedSelect
                                value={extraValue}
                                options={extraTargets}
                                size="xs"
                                className="target-more-select !h-6 !min-h-0 !px-2 !text-xs !font-medium !text-ink-2"
                                placeholder="更多"
                                ariaLabel={`为 ${item.processName} 选择更多出口`}
                                onChange={(val) => onAppExtraSelect(item, val)}
                              />
                            ) : null}
                          </div>
                          <span className="routing-current-tag flex-none text-xs text-ink-2 whitespace-nowrap">
                            当前 {formatTargetLabel(item.currentTarget)}
                          </span>
                        </div>

                        {isOpen && item.domains.length ? (
                          <div className="routing-app-domains flex flex-col gap-1 mt-1 p-2 rounded-tile bg-[var(--glass-chip-bg)] text-xs">
                            {item.domains.map((sub) => (
                              <div
                                key={sub.domain}
                                className="routing-app-domain-item flex items-center justify-between gap-2 min-w-0"
                              >
                                <span className="routing-app-domain-host flex-1 min-w-0 text-xs text-ink truncate">
                                  {sub.domain}
                                </span>
                                <span className="routing-app-domain-meta flex-none text-xs text-ink-2 tabular-nums">
                                  {sub.connectionCount} · {formatTargetLabel(sub.currentTarget)}
                                </span>
                                <button
                                  type="button"
                                  className="routing-sub-add-btn lg-glass-chip flex-none px-1.5 py-0.5 rounded-chip text-2xs font-medium text-ink-2 hover:text-ink"
                                  onClick={() => addSubDomainAsRule(sub.domain, sub.currentTarget)}
                                >
                                  + 域名规则
                                </button>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
                <PagedStrip
                  page={otherAppsPager.page}
                  totalPages={otherAppsPager.totalPages}
                  totalItems={otherApps.length}
                  onPageChange={otherAppsPager.setPage}
                  ariaLabel="其他应用分页导航"
                />
                </>
              ) : (
                <p className="routing-empty m-0 py-4 text-center text-xs text-ink-2">
                  暂无活跃应用
                </p>
              )}
            </div>
            )}
          </div>
        ) : subTab === 'domains' ? (
          <div
            className={`routing-view flex flex-1 min-h-0 flex-col gap-2 ${domainFormOpen || expandedDomainId !== null ? 'overflow-visible' : 'overflow-hidden'}`}
            onWheel={domainRulesPager.onWheel}
          >
            {domainFormOpen ? (
              <form
                className="routing-card routing-form lg-glass-card flex flex-col gap-2 p-3 rounded-card"
                onSubmit={(e) => void submitDomainForm(e)}
              >
                <div className="routing-preset-strip flex items-center flex-wrap gap-1">
                  {snapshot.presets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="routing-preset-chip lg-glass-chip px-2 py-0.5 rounded-chip text-ink-2 text-2xs font-medium hover:text-ink transition-colors"
                      onClick={() => applyPresetToDraft(preset)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                <div className="routing-form-grid grid grid-cols-2 gap-2">
                  <input
                    value={domainDraft.pattern}
                    onChange={(e) =>
                      setDomainDraft((prev) => ({ ...prev, pattern: e.target.value }))
                    }
                    type="text"
                    className={`${inputCls} font-mono`}
                    placeholder="主域名"
                    aria-label="主域名"
                    required
                  />
                  <input
                    value={domainDraft.label}
                    onChange={(e) =>
                      setDomainDraft((prev) => ({ ...prev, label: e.target.value }))
                    }
                    type="text"
                    className={inputCls}
                    placeholder="站点名称"
                    aria-label="站点名称"
                  />
                </div>

                <div className="routing-form-grid grid grid-cols-2 gap-2">
                  <ThemedSelect
                    value={domainDraft.matchType}
                    options={MATCH_TYPE_OPTIONS}
                    size="sm"
                    ariaLabel="匹配类型"
                    onChange={(val) =>
                      setDomainDraft((prev) => ({
                        ...prev,
                        matchType: String(val) === 'DOMAIN' ? 'DOMAIN' : 'DOMAIN-SUFFIX'
                      }))
                    }
                  />
                  <ThemedSelect
                    value={domainDraft.target}
                    options={targetSelectOptions}
                    size="sm"
                    ariaLabel="目标出口"
                    onChange={(val) =>
                      setDomainDraft((prev) => ({ ...prev, target: String(val) }))
                    }
                  />
                </div>

                <input
                  value={domainDraft.extraText}
                  onChange={(e) =>
                    setDomainDraft((prev) => ({ ...prev, extraText: e.target.value }))
                  }
                  type="text"
                  className={`${inputCls} font-mono`}
                  placeholder="关联域名"
                  aria-label="关联域名列表"
                />

                <div className="routing-drawer-actions flex items-center gap-1.5 pt-0.5">
                  <button
                    type="submit"
                    className={ctaBtn}
                    disabled={hasBusyPrefix('save-dom:')}
                  >
                    {hasBusyPrefix('save-dom:') ? '保存中…' : '保存并生效'}
                  </button>
                  <button
                    type="button"
                    className={ghostBtn}
                    onClick={() => setDomainFormOpen(false)}
                  >
                    取消
                  </button>
                </div>
              </form>
            ) : null}

            {filteredDomainRules.length ? (
              <>
              <div ref={domainListRef} className="routing-list flex flex-1 min-h-0 flex-col gap-1 overflow-hidden">
                {domainRulesPager.pageItems.map((rule) => {
                  const isExact = rule.matchType === 'DOMAIN'
                  const badgeTint = isExact
                    ? { color: 'var(--tint-cyan)', bg: 'var(--tint-cyan-weak)', border: 'var(--tint-cyan-border)' }
                    : { color: 'var(--tint-violet)', bg: 'var(--tint-violet-weak)', border: 'var(--tint-violet-border)' }
                  const rowBusy = busyKeys.has(`save-dom:${rule.id}`) || busyKeys.has(`del-dom:${rule.id}`)
                  return (
                  <div
                    key={rule.id}
                    className={`routing-rule-item lg-glass-card rounded-tile transition-colors hover:bg-[var(--glass-chip-hover-bg)]${
                      !rule.enabled ? ' is-disabled opacity-55' : ''
                    }`}
                  >
                    <div className="routing-rule-top flex items-center justify-between gap-2 px-2.5 h-[36px] min-w-0">
                      <button
                        type="button"
                        className="routing-rule-info flex-1 min-w-0 flex items-center gap-2 text-left bg-transparent border-0 p-0 cursor-pointer"
                        title={rule.label ? `${rule.label} (${rule.pattern})` : rule.pattern}
                        onClick={() =>
                          rule.extraDomains.length
                            ? setExpandedDomainId((prev) => (prev === rule.id ? null : rule.id))
                            : undefined
                        }
                      >
                        <span
                          className="w-1.5 h-1.5 rounded-full flex-none"
                          style={{
                            background: rule.enabled ? 'var(--tint-emerald)' : 'var(--text-3)',
                            boxShadow: rule.enabled ? '0 0 6px rgba(52, 211, 153, 0.65)' : 'none'
                          }}
                          aria-hidden="true"
                        />
                        <span
                          className="routing-mini-badge flex-none inline-flex items-center justify-center h-5 px-1.5 rounded-[5px] font-mono text-[10.5px] font-semibold"
                          style={{
                            color: badgeTint.color,
                            background: badgeTint.bg,
                            border: `1px solid ${badgeTint.border}`
                          }}
                        >
                          {isExact ? '精确' : '后缀'}
                        </span>
                        <strong className="routing-row-name min-w-0 flex-1 text-xs font-medium text-ink truncate">
                          {rule.label || rule.pattern}
                        </strong>
                        {rule.label ? (
                          <span className="routing-rule-subline is-mono flex-none max-w-[92px] font-mono text-[10.5px] text-ink-3 truncate">
                            {rule.pattern}
                          </span>
                        ) : null}
                        {rule.extraDomains.length ? (
                          <span className="routing-mini-badge tnum flex-none px-1 py-px rounded bg-[var(--glass-chip-bg)] font-mono text-[10px] text-ink-3 tabular-nums">
                            +{rule.extraDomains.length}
                          </span>
                        ) : null}
                      </button>

                      <div className="routing-rule-controls flex-none inline-flex items-center gap-1">
                        <ThemedSelect
                          value={rule.target}
                          options={targetSelectOptions}
                          size="xs"
                          className="min-w-[78px] max-w-[104px]"
                          disabled={rowBusy}
                          ariaLabel={`修改 ${rule.pattern} 的出口`}
                          onChange={(val) =>
                            void saveDomainRule({ ...rule, target: String(val) })
                          }
                        />
                        <MotionSwitch
                          checked={rule.enabled}
                          disabled={rowBusy}
                          size="compact"
                          label={`启停 ${rule.pattern}`}
                          onToggle={() =>
                            void saveDomainRule({ ...rule, enabled: !rule.enabled })
                          }
                        />
                        <button
                          type="button"
                          className={iconBtn}
                          disabled={rowBusy}
                          title="编辑规则"
                          aria-label={`编辑 ${rule.pattern}`}
                          onClick={() => editDomainRule(rule)}
                        >
                          <Icon name="edit" size={12} />
                        </button>
                        <button
                          type="button"
                          className={`${iconBtn} is-danger hover:bg-danger-weak hover:text-danger`}
                          disabled={rowBusy}
                          title="删除规则"
                          aria-label={`删除 ${rule.pattern}`}
                          onClick={() => void removeDomainRule(rule)}
                        >
                          <Icon name="trash" size={12} />
                        </button>
                      </div>
                    </div>

                    {expandedDomainId === rule.id && rule.extraDomains.length ? (
                      <div className="routing-extra-domains flex flex-wrap gap-1 px-2.5 pb-2 pt-1 border-t border-line/60">
                        {rule.extraDomains.map((extra) => (
                          <span
                            key={extra}
                            className="routing-domain-pill px-1.5 py-0.5 rounded bg-[var(--glass-chip-bg)] font-mono text-2xs text-ink-2"
                          >
                            {extra}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  )
                })}
              </div>
              <PagedStrip
                page={domainRulesPager.page}
                totalPages={domainRulesPager.totalPages}
                totalItems={filteredDomainRules.length}
                onPageChange={domainRulesPager.setPage}
                ariaLabel="域名规则分页导航"
              />
              </>
            ) : (
              <p className="routing-empty m-0 py-6 text-center text-xs text-ink-2">
                {domainQuery.trim() ? '无匹配域名规则' : '暂无域名规则'}
              </p>
            )}
          </div>
        ) : subTab === 'apps' ? (
          <div
            className={`routing-view flex flex-1 min-h-0 flex-col gap-2 ${appFormOpen ? 'overflow-visible' : 'overflow-hidden'}`}
            onWheel={appRulesPager.onWheel}
          >
            {appFormOpen ? (
              <form
                className="routing-card routing-form lg-glass-card flex flex-col gap-2 p-3 rounded-card"
                onSubmit={(e) => void submitAppForm(e)}
              >
                {selectableActiveProcesses.length ? (
                  <div className="routing-preset-strip flex items-center flex-wrap gap-1">
                    {selectableActiveProcesses.map((proc) => (
                      <button
                        key={proc.processName}
                        type="button"
                        className="routing-preset-chip lg-glass-chip px-2 py-0.5 rounded-chip text-2xs text-ink-2 hover:text-ink transition-colors"
                        onClick={() =>
                          setAppDraft((prev) => ({ ...prev, processName: proc.processName }))
                        }
                      >
                        {proc.processName}
                      </button>
                    ))}
                  </div>
                ) : null}

                <div className="routing-form-grid grid grid-cols-2 gap-2">
                  <input
                    value={appDraft.processName}
                    onChange={(e) =>
                      setAppDraft((prev) => ({ ...prev, processName: e.target.value }))
                    }
                    type="text"
                    className={`${inputCls} is-mono font-mono`}
                    placeholder="进程名"
                    aria-label="进程名"
                    required
                  />
                  <ThemedSelect
                    value={appDraft.target}
                    options={targetSelectOptions}
                    size="sm"
                    ariaLabel="目标出口"
                    onChange={(val) =>
                      setAppDraft((prev) => ({ ...prev, target: String(val) }))
                    }
                  />
                </div>

                <input
                  value={appDraft.label}
                  onChange={(e) => setAppDraft((prev) => ({ ...prev, label: e.target.value }))}
                  type="text"
                  className={inputCls}
                  placeholder="备注名称"
                  aria-label="应用备注"
                />

                <div className="routing-drawer-actions flex items-center gap-1.5 pt-0.5">
                  <button
                    type="submit"
                    className={ctaBtn}
                    disabled={hasBusyPrefix('save-app:')}
                  >
                    {hasBusyPrefix('save-app:') ? '保存中…' : '保存并生效'}
                  </button>
                  <button
                    type="button"
                    className={ghostBtn}
                    onClick={() => setAppFormOpen(false)}
                  >
                    取消
                  </button>
                </div>
              </form>
            ) : null}

            {filteredAppRules.length ? (
              <>
              <div ref={appListRef} className="routing-list flex flex-1 min-h-0 flex-col gap-1 overflow-hidden">
                {appRulesPager.pageItems.map((rule, idx) => {
                  const appTintPalette = [
                    { color: 'var(--tint-sky)', bg: 'var(--tint-sky-weak)', border: 'var(--tint-sky-border)' },
                    { color: 'var(--tint-emerald)', bg: 'var(--tint-emerald-weak)', border: 'var(--tint-emerald-border)' },
                    { color: 'var(--tint-amber)', bg: 'var(--tint-amber-weak)', border: 'var(--tint-amber-border)' },
                    { color: 'var(--tint-coral)', bg: 'var(--tint-coral-weak)', border: 'var(--tint-coral-border)' },
                    { color: 'var(--tint-cyan)', bg: 'var(--tint-cyan-weak)', border: 'var(--tint-cyan-border)' },
                    { color: 'var(--tint-violet)', bg: 'var(--tint-violet-weak)', border: 'var(--tint-violet-border)' }
                  ]
                  let hash = idx
                  for (let i = 0; i < rule.processName.length; i += 1) {
                    hash = (hash * 31 + rule.processName.charCodeAt(i)) >>> 0
                  }
                  const badgeTint = appTintPalette[hash % appTintPalette.length]
                  const rowBusy = busyKeys.has(`save-app:${rule.id}`) || busyKeys.has(`del-app:${rule.id}`)
                  return (
                  <div
                    key={rule.id}
                    className={`routing-rule-item lg-glass-card rounded-tile flex items-center justify-between gap-2 px-2.5 h-[36px] transition-colors hover:bg-[var(--glass-chip-hover-bg)]${
                      !rule.enabled ? ' is-disabled opacity-55' : ''
                    }`}
                  >
                    <div
                      className="routing-rule-info is-static flex-1 min-w-0 flex items-center gap-2"
                      title={rule.label ? `${rule.processName} · ${rule.label}` : rule.processName}
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full flex-none"
                        style={{
                          background: rule.enabled ? 'var(--tint-emerald)' : 'var(--text-3)',
                          boxShadow: rule.enabled ? '0 0 6px rgba(52, 211, 153, 0.65)' : 'none'
                        }}
                        aria-hidden="true"
                      />
                      <span
                        className="routing-mini-badge flex-none inline-flex items-center justify-center h-5 px-1.5 rounded-[5px] font-mono text-[10.5px] font-semibold"
                        style={{
                          color: badgeTint.color,
                          background: badgeTint.bg,
                          border: `1px solid ${badgeTint.border}`
                        }}
                      >
                        进程
                      </span>
                      <strong className="routing-row-name min-w-0 flex-1 text-xs font-medium text-ink truncate">
                        {rule.processName}
                      </strong>
                      {rule.label ? (
                        <span className="routing-row-sub flex-none max-w-[96px] text-[10.5px] text-ink-3 truncate">
                          {rule.label}
                        </span>
                      ) : null}
                    </div>

                    <div className="routing-rule-controls flex-none inline-flex items-center gap-1">
                      <ThemedSelect
                        value={rule.target}
                        options={targetSelectOptions}
                        size="xs"
                        className="min-w-[78px] max-w-[104px]"
                        disabled={rowBusy}
                        ariaLabel={`修改 ${rule.processName} 的出口`}
                        onChange={(val) => void saveAppRule({ ...rule, target: String(val) })}
                      />
                      <MotionSwitch
                        checked={rule.enabled}
                        disabled={rowBusy}
                        size="compact"
                        label={`启停 ${rule.processName}`}
                        onToggle={() =>
                          void saveAppRule({ ...rule, enabled: !rule.enabled })
                        }
                      />
                      <button
                        type="button"
                        className={`${iconBtn} is-danger hover:bg-danger-weak hover:text-danger`}
                        disabled={rowBusy}
                        title="删除规则"
                        aria-label={`删除 ${rule.processName}`}
                        onClick={() => void removeAppRule(rule)}
                      >
                        <Icon name="trash" size={12} />
                      </button>
                    </div>
                  </div>
                  )
                })}
              </div>
              <PagedStrip
                page={appRulesPager.page}
                totalPages={appRulesPager.totalPages}
                totalItems={filteredAppRules.length}
                onPageChange={appRulesPager.setPage}
                ariaLabel="应用规则分页导航"
              />
              </>
            ) : (
              <p className="routing-empty m-0 py-6 text-center text-xs text-ink-2">
                {appQuery.trim() ? '无匹配应用规则' : '暂无应用规则'}
              </p>
            )}
          </div>
        ) : (
          <div
            className="routing-view flex flex-1 min-h-0 flex-col gap-1.5 overflow-hidden"
            onWheel={
              trafficDim === 'outlets'
                ? trafficOutletsPager.onWheel
                : trafficDim === 'domains'
                  ? trafficDomainsPager.onWheel
                  : trafficAppsPager.onWheel
            }
          >
            <div className="lg-glass-card flex flex-none items-center justify-between gap-2 rounded-tile px-2.5 py-1.5 text-[11px]">
              <div className="flex min-w-0 flex-col gap-0.5">
                <div className="flex items-center gap-1.5 min-w-0 whitespace-nowrap leading-tight">
                  <span
                    className="w-1.5 h-1.5 rounded-full flex-none"
                    style={{
                      background: traffic.recording ? 'var(--tint-emerald)' : 'var(--text-3)',
                      boxShadow: traffic.recording ? '0 0 6px rgba(52, 211, 153, 0.65)' : 'none'
                    }}
                    aria-hidden="true"
                  />
                  <span className="font-mono text-[11.5px] font-semibold text-ink tabular-nums whitespace-nowrap">
                    {formatTrafficBytes(traffic.totalBytes)}
                  </span>
                  <span className="text-ink-3" aria-hidden="true">·</span>
                  <span className="font-mono text-[10.5px] text-ink-2 tabular-nums whitespace-nowrap">
                    {traffic.totalConnections} 连接
                  </span>
                </div>
                <div className="flex items-center gap-1.5 pl-3 font-mono text-[10px] text-ink-3 tabular-nums whitespace-nowrap leading-tight">
                  <span>↑{formatTrafficBytes(traffic.totalUploadBytes)}</span>
                  <span aria-hidden="true">·</span>
                  <span>↓{formatTrafficBytes(traffic.totalDownloadBytes)}</span>
                </div>
              </div>
              <div className="lg-glass-chip flex-none inline-flex items-center gap-0.5 p-0.5 rounded-[8px]" role="tablist" aria-label="流量统计维度">
                {([
                  ['outlets', '按出口'],
                  ['domains', '按域名'],
                  ['apps', '按应用']
                ] as const).map(([dim, label]) => (
                  <button
                    key={dim}
                    type="button"
                    role="tab"
                    aria-selected={trafficDim === dim}
                    className={`h-5 px-2 rounded-[6px] text-[10.5px] font-medium whitespace-nowrap transition-colors ${
                      trafficDim === dim
                        ? 'lg-glass-selected text-ink font-semibold'
                        : 'text-ink-2 hover:text-ink'
                    }`}
                    onClick={() => setTrafficDim(dim)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {trafficDim === 'outlets' ? (
              traffic.outlets.length ? (
                <>
                  <div ref={trafficListRef} className="routing-list flex flex-1 min-h-0 flex-col gap-1 overflow-hidden">
                    {trafficOutletsPager.pageItems.map((item) => {
                      const tint = pickTargetTint(item.target)
                      return (
                        <div
                          key={item.target}
                          className="routing-rule-item lg-glass-card rounded-tile flex items-center justify-between gap-2 px-2.5 h-[36px] transition-colors hover:bg-[var(--glass-chip-hover-bg)]"
                          title={`出口：${formatTargetLabel(item.target)} · 上行 ${formatTrafficBytes(item.uploadBytes)} / 下行 ${formatTrafficBytes(item.downloadBytes)} · 主要域名：${item.topDomains.join(', ') || '无'}`}
                        >
                          <div className="flex flex-1 min-w-0 items-center gap-2">
                            <span
                              className="w-1.5 h-1.5 rounded-full flex-none"
                              style={{ background: tint.color }}
                              aria-hidden="true"
                            />
                            <span
                              className="flex-none inline-flex items-center justify-center max-w-[116px] h-5 px-1.5 rounded-[5px] text-[10.5px] font-semibold truncate"
                              style={{
                                color: tint.color,
                                background: tint.bg,
                                border: `1px solid ${tint.border}`
                              }}
                            >
                              {formatTargetLabel(item.target)}
                            </span>
                            <div className="flex flex-1 min-w-[48px] items-center gap-1.5">
                              <div className="h-1.5 flex-1 rounded-full bg-[var(--glass-chip-bg)] overflow-hidden">
                                <div
                                  className="h-full rounded-full"
                                  style={{
                                    width: `${Math.max(2, Math.min(100, item.sharePercent))}%`,
                                    background: tint.color
                                  }}
                                />
                              </div>
                              <span className="w-[36px] flex-none text-right font-mono text-[10.5px] text-ink-2 tabular-nums">
                                {item.sharePercent.toFixed(1)}%
                              </span>
                            </div>
                          </div>
                          <div className="flex flex-none items-center gap-2 font-mono text-[10.5px] tabular-nums">
                            <strong className="text-ink font-semibold">
                              {formatTrafficBytes(item.totalBytes)}
                            </strong>
                            <span className="text-ink-3">{item.connectionCount} 连接</span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                  <PagedStrip
                    page={trafficOutletsPager.page}
                    totalPages={trafficOutletsPager.totalPages}
                    totalItems={traffic.outlets.length}
                    onPageChange={trafficOutletsPager.setPage}
                    ariaLabel="出口流量分页导航"
                  />
                </>
              ) : (
                <p className="routing-empty m-0 py-6 text-center text-xs text-ink-2">
                  {traffic.recording
                    ? '正在观测经过 FlClash 的连接流量，请稍候…'
                    : '点击上方「开始统计」只读观测各出口流量，完成后可一键复制或导出文档发给 Agent 优化规则'}
                </p>
              )
            ) : trafficDim === 'domains' ? (
              traffic.topDomains.length ? (
                <>
                  <div ref={trafficListRef} className="routing-list flex flex-1 min-h-0 flex-col gap-1 overflow-hidden">
                    {trafficDomainsPager.pageItems.map((item) => {
                      const tint = pickTargetTint(item.target)
                      return (
                        <div
                          key={`${item.domain}-${item.target}`}
                          className="routing-rule-item lg-glass-card rounded-tile flex items-center justify-between gap-2 px-2.5 h-[36px] transition-colors hover:bg-[var(--glass-chip-hover-bg)]"
                          title={`${item.domain} · 规则 ${item.matchedRule} · 进程 ${item.processes.join(', ') || '未知'}`}
                        >
                          <div className="flex flex-1 min-w-0 items-center gap-2">
                            <span
                              className="w-1.5 h-1.5 rounded-full flex-none"
                              style={{ background: tint.color }}
                              aria-hidden="true"
                            />
                            <span
                              className="flex-none inline-flex items-center justify-center max-w-[82px] h-5 px-1.5 rounded-[5px] text-[10.5px] font-semibold truncate"
                              style={{
                                color: tint.color,
                                background: tint.bg,
                                border: `1px solid ${tint.border}`
                              }}
                            >
                              {formatTargetLabel(item.target)}
                            </span>
                            <strong className="min-w-0 flex-1 text-xs font-medium text-ink truncate">
                              {item.domain}
                            </strong>
                            <span className="max-w-[90px] flex-none font-mono text-[10px] text-ink-3 truncate">
                              {item.matchedRule}
                            </span>
                          </div>
                          <div className="flex flex-none items-center gap-1.5 font-mono text-[10.5px] tabular-nums">
                            <strong className="text-ink font-semibold">
                              {formatTrafficBytes(item.totalBytes)}
                            </strong>
                            <span className="text-ink-3">{item.connectionCount}</span>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                  <PagedStrip
                    page={trafficDomainsPager.page}
                    totalPages={trafficDomainsPager.totalPages}
                    totalItems={traffic.topDomains.length}
                    onPageChange={trafficDomainsPager.setPage}
                    ariaLabel="域名流量分页导航"
                  />
                </>
              ) : (
                <p className="routing-empty m-0 py-6 text-center text-xs text-ink-2">
                  暂无域名流量数据
                </p>
              )
            ) : traffic.topApps.length ? (
              <>
                <div ref={trafficListRef} className="routing-list flex flex-1 min-h-0 flex-col gap-1 overflow-hidden">
                  {trafficAppsPager.pageItems.map((item) => {
                    const tint = pickTargetTint(item.target)
                    return (
                      <div
                        key={item.processName}
                        className="routing-rule-item lg-glass-card rounded-tile flex items-center justify-between gap-2 px-2.5 h-[36px] transition-colors hover:bg-[var(--glass-chip-hover-bg)]"
                        title={`${item.processName} · 主要域名：${item.topDomains.join(', ') || '无'}`}
                      >
                        <div className="flex flex-1 min-w-0 items-center gap-2">
                          <span
                            className="w-1.5 h-1.5 rounded-full flex-none"
                            style={{ background: tint.color }}
                            aria-hidden="true"
                          />
                          <span
                            className="flex-none inline-flex items-center justify-center max-w-[82px] h-5 px-1.5 rounded-[5px] text-[10.5px] font-semibold truncate"
                            style={{
                              color: tint.color,
                              background: tint.bg,
                              border: `1px solid ${tint.border}`
                            }}
                          >
                            {formatTargetLabel(item.target)}
                          </span>
                          <strong className="min-w-0 flex-1 text-xs font-medium text-ink truncate">
                            {item.processName}
                          </strong>
                        </div>
                        <div className="flex flex-none items-center gap-2 font-mono text-[10.5px] tabular-nums">
                          <strong className="text-ink font-semibold">
                            {formatTrafficBytes(item.totalBytes)}
                          </strong>
                          <span className="text-ink-3">{item.connectionCount} 连接</span>
                        </div>
                      </div>
                    )
                  })}
                </div>
                <PagedStrip
                  page={trafficAppsPager.page}
                  totalPages={trafficAppsPager.totalPages}
                  totalItems={traffic.topApps.length}
                  onPageChange={trafficAppsPager.setPage}
                  ariaLabel="应用流量分页导航"
                />
              </>
            ) : (
              <p className="routing-empty m-0 py-6 text-center text-xs text-ink-2">
                暂无应用流量数据
              </p>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

export default FlClashRoutingPanel
