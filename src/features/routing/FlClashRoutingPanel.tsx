/**
 * FlClash / Mihomo 代理出口可视化管理与快捷切换面板。
 *
 * 架构要点：
 * - 顶栏精简为 2 行紧凑控制区：模式切换 + 默认出口 + 唯一 1 个合并状态小标签 + 刷新按钮，
 *   以及精简 4 视图标签（快捷 / 规则 / 订阅 / 流量），彻底消除独立整行红/黄横幅；
 * - 未接管、在用订阅异常与代理请求报错统一收进状态小标签浮层，并提供固定总控配置、脚本升级与单订阅免打扰；
 * - 非流量视图共享唯一滚动区（.routing-scroll-area），子容器无 overflow-hidden 或分页截断，
 *   展开任意应用的访问网站后全部子域名均可完整滚动查看并原地切换出口；
 * - 100% 复用全局主题 CSS 变量（适配全部 4 套互斥主题），无 Toast 遮挡、无 ::after tooltip、零硬编码订阅名。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import Icon from '@/components/Icon'
import MotionSwitch from '@/components/MotionSwitch'
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect'
import { UiButton } from '@/components/UiButton'
import { GlassLens } from '@/components/liquid-glass'
import { invokeHost } from '@/lib/desktop/desktop'
import { setIslandPageStatus } from '@/features/island/pageStatus'
import { useEscapeLayer } from '@/lib/escapeLayers'
import { useReducedMotion } from '@/store'
import {
  syncActiveDownloadsFromTraffic,
  useActiveDownloadsStore
} from './activeDownloadsStore'
import {
  analyzeDomainRuleOverlaps,
  buildSubscriptionHealthMap,
  formatErrorClock,
  formatExpiryBadge,
  formatOutletShortLabel,
  formatProfileRemaining,
  formatRemainingTraffic,
  formatSubscriptionSelectLabel,
  outletToTargetMirror,
  pickBestHealthyMigrationTarget,
  pickBestHealthyOutlet,
  resolveEffectivePrimaryGroup,
  resolveOutletStatus,
  resolveQuickTargets,
  resolveRuleOutlet,
  resolveSelectableSubscriptions,
  summarizeRoutingStatusPill
} from './routingHealth'
import { OutletCascadeSheet, OutletTriggerButton } from './OutletCascadePicker'
import {
  applyRoutingHealthSnapshot,
  useRoutingHealthStore
} from './routingHealthStore'
import { TrafficChartView } from './TrafficChartView'
import { filterHighSpeedDownloads } from './trafficChart'
import {
  formatTargetLabel,
  type FlClashActiveApp,
  type FlClashActiveDomain,
  type FlClashAppRule,
  type FlClashDomainRule,
  type FlClashMutationResult,
  type FlClashSnapshot,
  type FlClashTrafficReportExportResult,
  type FlClashTrafficSnapshot,
  type HubConfigInfo,
  type RefreshPoolResult,
  type RouteOutletSpec,
  type RoutingHealthSnapshot,
  type RoutingMode,
  type ScriptApplyResult,
  type ScriptImportPreview,
  type SitePreset
} from './types'
import './routing.css'

export interface FlClashRoutingPanelProps {
  active?: boolean
}

type RoutingTopTab = 'quick' | 'rules' | 'pools' | 'traffic'
type RulesKind = 'domains' | 'apps'
type TrafficDimension = 'outlets' | 'domains' | 'apps'

interface CascadePickerState {
  title: string
  current: RouteOutletSpec
  allowDefault: boolean
  allowDirect: boolean
  allowReject: boolean
  onSelect: (outlet: RouteOutletSpec) => void
}

interface DomainDraft {
  id: string
  label: string
  pattern: string
  matchType: 'DOMAIN-SUFFIX' | 'DOMAIN'
  extraText: string
  target: string
  outlet: RouteOutletSpec
  enabled: boolean
}

interface AppDraft {
  id: string
  label: string
  processName: string
  target: string
  outlet: RouteOutletSpec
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
  activeProfileId: null,
  activeProfileLabel: null,
  activeProfileHasScript: false,
  scriptPath: null,
  scriptHasHook: false,
  scriptHasUniversalHook: false,
  universalPoolMounted: false,
  hubConfigPath: null,
  backupExists: false,
  hookMounted: false,
  mountedProviderCount: 0,
  ruleServerRunning: false,
  ruleServerPort: 0,
  ruleServerError: null,
  recentForegroundApp: null,
  proxyGroups: [],
  profiles: [],
  slotAssignments: [],
  slotCapacity: 16,
  defaultResolvedNode: null,
  browserSites: [],
  otherApps: [],
  activeDomains: [],
  activeApps: [],
  config: {
    schemaVersion: 1,
    listenPort: 0,
    flclashDataDir: null,
    routingMode: 'multi',
    primaryGroup: null,
    defaultOutlet: null,
    slotBindings: {},
    mutedProfileIds: [],
    mutedTargets: [],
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
  currentDownloadBps: 0,
  currentUploadBps: 0,
  activeDownloads: [],
  scopeNote: '仅统计经过 FlClash / Mihomo 代理引擎的连接，已脱敏',
  outlets: [],
  topDomains: [],
  topApps: [],
  topRules: []
}

function isProfileIdLike(raw: string, profiles: FlClashSnapshot['profiles']): boolean {
  return Boolean(profiles?.some((p) => p.profileId === raw))
}

export function FlClashRoutingPanel({ active = true }: FlClashRoutingPanelProps) {
  const motionReduced = useReducedMotion()
  const storeDownloads = useActiveDownloadsStore((s) => s.apps)
  const storeDownBps = useActiveDownloadsStore((s) => s.totalDownloadBps)
  const storeDownloadsUpdatedAt = useActiveDownloadsStore((s) => s.updatedAtMs)
  const requestedSubTab = useActiveDownloadsStore((s) => s.requestedSubTab)
  const requestedSubTabSeq = useActiveDownloadsStore((s) => s.requestedSubTabSeq)
  const storeHealth = useRoutingHealthStore((s) => s.health)
  const lastHandledSubTabSeqRef = useRef(0)

  const [topTab, setTopTab] = useState<RoutingTopTab>('quick')
  const [quickSection, setQuickSection] = useState<'sites' | 'apps'>('sites')
  const [rulesKind, setRulesKind] = useState<RulesKind>('domains')
  const [snapshot, setSnapshot] = useState<FlClashSnapshot>(EMPTY_SNAPSHOT)
  const [traffic, setTraffic] = useState<FlClashTrafficSnapshot>(EMPTY_TRAFFIC)
  const [trafficDim, setTrafficDim] = useState<TrafficDimension>('outlets')
  const [loading, setLoading] = useState(false)
  const [statusPopoverOpen, setStatusPopoverOpen] = useState(false)
  const [expandedErrorsInPopover, setExpandedErrorsInPopover] = useState(true)
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set())
  const reqSeqRef = useRef(0)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const modeSegRef = useRef<HTMLDivElement | null>(null)
  const topTabsSegRef = useRef<HTMLDivElement | null>(null)

  const [feedback, setFeedbackState] = useState<{
    text: string
    tone: 'ok' | 'warn' | 'err'
  } | null>(null)
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [expandedAppName, setExpandedAppName] = useState<string | null>(null)
  const [expandedDomainId, setExpandedDomainId] = useState<string | null>(null)

  const [scriptDrawerOpen, setScriptDrawerOpen] = useState(false)
  const [scriptPreview, setScriptPreview] = useState<ScriptImportPreview | null>(null)
  const [scriptBusy, setScriptBusy] = useState(false)
  const [scriptError, setScriptError] = useState('')
  const [pickerState, setPickerState] = useState<CascadePickerState | null>(null)

  const [ruleQuery, setRuleQuery] = useState('')
  const [domainFormOpen, setDomainFormOpen] = useState(false)
  const [domainDraft, setDomainDraft] = useState<DomainDraft>({
    id: '',
    label: '',
    pattern: '',
    matchType: 'DOMAIN-SUFFIX',
    extraText: '',
    target: 'DIRECT',
    outlet: { kind: 'default' },
    enabled: true
  })
  const [appFormOpen, setAppFormOpen] = useState(false)
  const [appDraft, setAppDraft] = useState<AppDraft>({
    id: '',
    label: '',
    processName: '',
    target: 'DIRECT',
    outlet: { kind: 'default' },
    enabled: true
  })

  useEscapeLayer(scriptDrawerOpen && !pickerState, () => {
    setScriptDrawerOpen(false)
  })
  useEscapeLayer(statusPopoverOpen && !scriptDrawerOpen && !pickerState, () => {
    setStatusPopoverOpen(false)
  })

  useEffect(() => {
    if (!active) {
      setStatusPopoverOpen(false)
      setScriptDrawerOpen(false)
      setPickerState(null)
    }
  }, [active])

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

  const setFeedback = useCallback((text: string, tone: 'ok' | 'warn' | 'err' = 'ok') => {
    if (feedbackTimerRef.current) {
      clearTimeout(feedbackTimerRef.current)
      feedbackTimerRef.current = null
    }
    setFeedbackState({ text, tone })
    feedbackTimerRef.current = setTimeout(() => {
      setFeedbackState(null)
      feedbackTimerRef.current = null
    }, 3600)
  }, [])

  const browserSites = useMemo(
    () => snapshot.browserSites ?? snapshot.activeDomains ?? [],
    [snapshot.browserSites, snapshot.activeDomains]
  )
  const otherApps = useMemo(
    () => snapshot.otherApps ?? snapshot.activeApps.filter((a) => !a.isBrowser),
    [snapshot.otherApps, snapshot.activeApps]
  )
  const profiles = useMemo(() => snapshot.profiles ?? [], [snapshot.profiles])
  const slotAssignments = useMemo(() => snapshot.slotAssignments ?? [], [snapshot.slotAssignments])
  const slotCapacity = snapshot.slotCapacity ?? 16

  const health: RoutingHealthSnapshot | undefined = useMemo(
    () => storeHealth ?? snapshot.health,
    [storeHealth, snapshot.health]
  )
  const healthMap = useMemo(() => buildSubscriptionHealthMap(health), [health])

  const statusPill = useMemo(
    () => summarizeRoutingStatusPill(snapshot, health),
    [snapshot, health]
  )

  const selectableSubscriptions = useMemo(
    () => resolveSelectableSubscriptions(snapshot.proxyGroups),
    [snapshot.proxyGroups]
  )
  const routingMode: RoutingMode = snapshot.config.routingMode === 'single' ? 'single' : 'multi'
  const effectivePrimaryGroup = useMemo(
    () => resolveEffectivePrimaryGroup(snapshot.config, snapshot.proxyGroups, health),
    [snapshot.config, snapshot.proxyGroups, health]
  )
  const primaryHealth = useMemo(
    () => (effectivePrimaryGroup ? healthMap.get(effectivePrimaryGroup) ?? null : null),
    [effectivePrimaryGroup, healthMap]
  )
  const primarySelectOptions = useMemo<SelectOption[]>(
    () =>
      selectableSubscriptions.map((g) => ({
        value: g.name,
        label: formatSubscriptionSelectLabel(g, healthMap)
      })),
    [selectableSubscriptions, healthMap]
  )
  const validGroupNames = useMemo(
    () => new Set(snapshot.proxyGroups.map((g) => g.name)),
    [snapshot.proxyGroups]
  )

  const targetSelectOptions = useMemo<SelectOption[]>(() => {
    const base = snapshot.proxyGroups.map((g) => ({
      value: g.name,
      label: g.isBuiltin ? formatTargetLabel(g.name) : formatSubscriptionSelectLabel(g, healthMap)
    }))
    const seen = new Set(base.map((o) => String(o.value)))
    for (const h of health?.subscriptions ?? []) {
      if (!h.exists && !seen.has(h.name)) {
        seen.add(h.name)
        base.unshift({ value: h.name, label: `${h.name} · 已失效` })
      }
    }
    return base
  }, [snapshot.proxyGroups, healthMap, health?.subscriptions])

  const quickTargets = useMemo(
    () => resolveQuickTargets(snapshot.config, snapshot.proxyGroups, health),
    [snapshot.config, snapshot.proxyGroups, health]
  )
  const defaultTargetName = effectivePrimaryGroup || quickTargets[0]?.name || 'DIRECT'

  const defaultOutletSpec = useMemo<RouteOutletSpec>(() => {
    if (snapshot.config.defaultOutlet && snapshot.config.defaultOutlet.kind !== 'default') {
      return snapshot.config.defaultOutlet
    }
    const activeProf = profiles.find((p) => p.isActive) ?? profiles[0]
    if (activeProf) {
      return {
        kind: 'profile_auto',
        profileId: activeProf.profileId,
        profileLabel: activeProf.label
      }
    }
    return { kind: 'direct' }
  }, [snapshot.config.defaultOutlet, profiles])

  const defaultOutletProfile = useMemo(() => {
    if (
      defaultOutletSpec.kind === 'profile_auto' ||
      defaultOutletSpec.kind === 'profile_node'
    ) {
      return profiles.find((p) => p.profileId === defaultOutletSpec.profileId) ?? null
    }
    return profiles.find((p) => p.isActive) ?? profiles[0] ?? null
  }, [defaultOutletSpec, profiles])

  const defaultQuotaText = useMemo(() => {
    if (defaultOutletProfile) return formatProfileRemaining(defaultOutletProfile)
    return formatRemainingTraffic(primaryHealth)
  }, [defaultOutletProfile, primaryHealth])

  const topTabs = useMemo<{ value: RoutingTopTab; label: string; count: string }[]>(
    () => [
      { value: 'quick', label: '快捷', count: '' },
      {
        value: 'rules',
        label: '规则',
        count: String(snapshot.config.domainRules.length + snapshot.config.appRules.length || '')
      },
      { value: 'pools', label: '订阅', count: profiles.length ? String(profiles.length) : '' },
      { value: 'traffic', label: '流量', count: '' }
    ],
    [snapshot.config.domainRules.length, snapshot.config.appRules.length, profiles.length]
  )

  const domainOverlaps = useMemo(
    () => analyzeDomainRuleOverlaps(snapshot.config),
    [snapshot.config]
  )

  const filteredDomainRules = useMemo(() => {
    const q = ruleQuery.trim().toLowerCase()
    const list = snapshot.config.domainRules
    if (!q) return list
    return list.filter(
      (r) =>
        r.pattern.toLowerCase().includes(q) ||
        r.label.toLowerCase().includes(q) ||
        r.target.toLowerCase().includes(q) ||
        r.extraDomains.some((d) => d.toLowerCase().includes(q))
    )
  }, [ruleQuery, snapshot.config.domainRules])

  const filteredAppRules = useMemo(() => {
    const q = ruleQuery.trim().toLowerCase()
    const list = snapshot.config.appRules
    if (!q) return list
    return list.filter(
      (r) =>
        r.processName.toLowerCase().includes(q) ||
        r.label.toLowerCase().includes(q) ||
        r.target.toLowerCase().includes(q)
    )
  }, [ruleQuery, snapshot.config.appRules])

  const selectableActiveProcesses = useMemo(() => {
    const existing = new Set(snapshot.config.appRules.map((r) => r.processName.toLowerCase()))
    return snapshot.activeApps
      .filter((a) => !existing.has(a.processName.toLowerCase()))
      .slice(0, 8)
  }, [snapshot.config.appRules, snapshot.activeApps])

  useEffect(() => {
    if (!snapshot.connected) {
      setIslandPageStatus('routing', '分流 · 未连 FlClash', '未连接')
    } else if (!snapshot.hookMounted || !snapshot.universalPoolMounted) {
      setIslandPageStatus('routing', '分流 · 待接管', '待接管')
    } else {
      const domCount = snapshot.config.domainRules.length
      const appCount = snapshot.config.appRules.length
      setIslandPageStatus('routing', `分流 · ${domCount} 网站 / ${appCount} 应用`, '已接管')
    }
  }, [
    snapshot.connected,
    snapshot.hookMounted,
    snapshot.universalPoolMounted,
    snapshot.config.domainRules.length,
    snapshot.config.appRules.length
  ])

  const refreshSnapshot = useCallback(
    async (silent = false) => {
      const seq = ++reqSeqRef.current
      setLoading(true)
      try {
        const data = await invokeHost<FlClashSnapshot>('flclash_get_snapshot')
        if (seq !== reqSeqRef.current) return
        setSnapshot(data)
        if (data.health) {
          applyRoutingHealthSnapshot(data.health)
        }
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

  const refreshAll = useCallback(async () => {
    addBusyKey('refresh-all')
    try {
      await invokeHost<RefreshPoolResult>('flclash_refresh_proxy_pool').catch(() => null)
      await refreshSnapshot(false)
    } finally {
      removeBusyKey('refresh-all')
    }
  }, [addBusyKey, removeBusyKey, refreshSnapshot])

  const refreshTraffic = useCallback(
    async (silent = false) => {
      try {
        const data = await invokeHost<FlClashTrafficSnapshot>('flclash_get_traffic_snapshot')
        setTraffic(data)
        if (data.recording) {
          syncActiveDownloadsFromTraffic(data)
        }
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
      setFeedback(next ? '已开启流量统计' : '已暂停流量统计', 'ok')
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
      setFeedback('已清空累计流量', 'ok')
    } catch (err) {
      setFeedback(`清空流量失败：${String(err)}`, 'err')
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
        setFeedback(`导出报告失败：${String(err)}`, 'err')
      } finally {
        removeBusyKey(key)
      }
    },
    [addBusyKey, removeBusyKey, setFeedback]
  )

  useEffect(() => {
    if (!requestedSubTab || requestedSubTabSeq === lastHandledSubTabSeqRef.current) return
    lastHandledSubTabSeqRef.current = requestedSubTabSeq
    if (requestedSubTab === 'domains') {
      setTopTab('rules')
      setRulesKind('domains')
    } else if (requestedSubTab === 'apps') {
      setTopTab('rules')
      setRulesKind('apps')
    } else if (requestedSubTab === 'traffic') {
      setTopTab('traffic')
      void refreshTraffic(true)
    } else {
      setTopTab('quick')
    }
  }, [requestedSubTab, requestedSubTabSeq, refreshTraffic])

  useEffect(() => {
    if (!active || topTab !== 'traffic') return
    void refreshTraffic(true)
    if (!traffic.recording) return
    const timer = window.setInterval(() => {
      void refreshTraffic(true)
    }, 2000)
    return () => window.clearInterval(timer)
  }, [active, topTab, traffic.recording, refreshTraffic])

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

  const liveActiveDownloads = useMemo(() => {
    const raw =
      storeDownloadsUpdatedAt > 0
        ? storeDownloads
        : (traffic.activeDownloads ?? [])
    return filterHighSpeedDownloads(raw)
  }, [storeDownloads, storeDownloadsUpdatedAt, traffic.activeDownloads])

  const liveDownloadBps =
    storeDownloadsUpdatedAt >= (traffic.lastSampleAtMs ?? 0) && storeDownloadsUpdatedAt > 0
      ? storeDownBps
      : (traffic.currentDownloadBps ?? storeDownBps)

  const quickAssignDomainByHost = useCallback(
    async (
      domain: string,
      target: string,
      outlet?: RouteOutletSpec,
      includePresetExtras = true
    ) => {
      const key = `dom:${domain}`
      addBusyKey(key)
      try {
        const res = await invokeHost<FlClashMutationResult>('flclash_quick_assign_domain', {
          domain,
          target: outlet ? outletToTargetMirror(outlet) : target,
          outlet: outlet ?? null,
          includePresetExtras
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

  const quickAssignDomain = useCallback(
    (item: FlClashActiveDomain, target: string, outlet?: RouteOutletSpec) =>
      quickAssignDomainByHost(item.domain, target, outlet, true),
    [quickAssignDomainByHost]
  )

  const quickAssignApp = useCallback(
    async (item: FlClashActiveApp, target: string, outlet?: RouteOutletSpec) => {
      const key = `app:${item.processName}`
      addBusyKey(key)
      try {
        const res = await invokeHost<FlClashMutationResult>('flclash_quick_assign_app', {
          processName: item.processName,
          target: outlet ? outletToTargetMirror(outlet) : target,
          outlet: outlet ?? null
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

  const setDefaultOutlet = useCallback(
    async (outlet: RouteOutletSpec) => {
      addBusyKey('mode-switch')
      try {
        const res = await invokeHost<FlClashMutationResult>('flclash_set_default_outlet', {
          outlet
        })
        setSnapshot((prev) => ({ ...prev, config: res.config }))
        setFeedback(res.message, res.needsFlclashReload ? 'warn' : 'ok')
        await refreshSnapshot(true)
      } catch (err) {
        setFeedback(`切换默认出口失败：${String(err)}`, 'err')
      } finally {
        removeBusyKey('mode-switch')
      }
    },
    [addBusyKey, removeBusyKey, refreshSnapshot, setFeedback]
  )

  const switchRoutingMode = useCallback(
    async (nextMode: RoutingMode, nextPrimary?: string | null) => {
      const targetPrimary = (nextPrimary ?? effectivePrimaryGroup).trim() || null
      if (nextMode === 'single' && !targetPrimary && profiles.length === 0) {
        setFeedback('请先选择可用订阅', 'warn')
        return
      }
      addBusyKey('mode-switch')
      try {
        const res = await invokeHost<FlClashMutationResult>('flclash_set_routing_mode', {
          mode: nextMode,
          primaryGroup: targetPrimary
        })
        setSnapshot((prev) => ({ ...prev, config: res.config }))
        setFeedback(res.message, res.needsFlclashReload ? 'warn' : 'ok')
        await refreshSnapshot(true)
      } catch (err) {
        setFeedback(`切换模式失败：${String(err)}`, 'err')
      } finally {
        removeBusyKey('mode-switch')
      }
    },
    [addBusyKey, removeBusyKey, effectivePrimaryGroup, profiles.length, refreshSnapshot, setFeedback]
  )

  const toggleProfileMuted = useCallback(
    async (params: { profileId?: string | null; targetName?: string | null; muted: boolean }) => {
      const key = `mute:${params.profileId || params.targetName || ''}`
      addBusyKey(key)
      try {
        const res = await invokeHost<FlClashMutationResult>('flclash_set_profile_muted', {
          profileId: params.profileId ?? null,
          targetName: params.targetName ?? null,
          muted: params.muted
        })
        setSnapshot((prev) => ({ ...prev, config: res.config }))
        setFeedback(res.message, 'ok')
        await refreshSnapshot(true)
      } catch (err) {
        setFeedback(`设置免打扰失败：${String(err)}`, 'err')
      } finally {
        removeBusyKey(key)
      }
    },
    [addBusyKey, removeBusyKey, refreshSnapshot, setFeedback]
  )

  const openHubConfigDir = useCallback(async () => {
    addBusyKey('hub-dir')
    try {
      const filePath = await invokeHost<string>('flclash_open_hub_config_dir')
      setSnapshot((prev) => ({ ...prev, hubConfigPath: filePath }))
      setFeedback('已打开总控配置目录', 'ok')
    } catch (err) {
      setFeedback(`打开目录失败：${String(err)}`, 'err')
    } finally {
      removeBusyKey('hub-dir')
    }
  }, [addBusyKey, removeBusyKey, setFeedback])

  const copyHubConfigYaml = useCallback(async () => {
    addBusyKey('hub-copy')
    try {
      const info = await invokeHost<HubConfigInfo>('flclash_get_hub_config')
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(info.yaml)
      }
      setSnapshot((prev) => ({ ...prev, hubConfigPath: info.path }))
      setFeedback('已复制固定总控配置 YAML', 'ok')
    } catch (err) {
      setFeedback(`复制总控配置失败：${String(err)}`, 'err')
    } finally {
      removeBusyKey('hub-copy')
    }
  }, [addBusyKey, removeBusyKey, setFeedback])

  const migrateOutletRules = useCallback(
    async (
      params: { fromProfileId?: string; fromNodeName?: string; fromTarget?: string },
      toOutlet: RouteOutletSpec
    ) => {
      addBusyKey('migrate')
      try {
        const res = await invokeHost<FlClashMutationResult>('flclash_migrate_outlet', {
          fromProfileId: params.fromProfileId ?? null,
          fromNodeName: params.fromNodeName ?? null,
          fromTarget: params.fromTarget ?? null,
          toOutlet
        })
        setSnapshot((prev) => ({ ...prev, config: res.config }))
        setFeedback(res.message, res.needsFlclashReload ? 'warn' : 'ok')
        await refreshSnapshot(true)
      } catch (err) {
        setFeedback(`迁移规则失败：${String(err)}`, 'err')
      } finally {
        removeBusyKey('migrate')
      }
    },
    [addBusyKey, removeBusyKey, refreshSnapshot, setFeedback]
  )

  const migrateTargetRules = useCallback(
    async (fromTarget: string, toTarget: string) => {
      addBusyKey('migrate')
      try {
        const res = await invokeHost<FlClashMutationResult>('flclash_migrate_target', {
          fromTargets: [fromTarget],
          toTarget,
          switchToSingle: routingMode === 'single' && fromTarget === effectivePrimaryGroup
        })
        setSnapshot((prev) => ({ ...prev, config: res.config }))
        setFeedback(res.message, res.needsFlclashReload ? 'warn' : 'ok')
        await refreshSnapshot(true)
      } catch (err) {
        setFeedback(`迁移规则失败：${String(err)}`, 'err')
      } finally {
        removeBusyKey('migrate')
      }
    },
    [addBusyKey, removeBusyKey, routingMode, effectivePrimaryGroup, refreshSnapshot, setFeedback]
  )

  const installUniversalScript = useCallback(async () => {
    setScriptBusy(true)
    try {
      const res = await invokeHost<ScriptApplyResult>('flclash_install_universal_script')
      setFeedback(res.message, res.needsFlclashReload ? 'warn' : 'ok')
      setScriptDrawerOpen(false)
      await refreshSnapshot(true)
    } catch (err) {
      setFeedback(String(err), 'warn')
    } finally {
      setScriptBusy(false)
    }
  }, [refreshSnapshot, setFeedback])

  const copyUniversalScript = useCallback(async () => {
    addBusyKey('copy-script')
    try {
      const script = await invokeHost<string>('flclash_get_universal_script')
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(script)
      }
      setFeedback('已复制通用脚本，粘贴到 FlClash 配置脚本页即可', 'ok')
    } catch (err) {
      setFeedback(`复制通用脚本失败：${String(err)}`, 'err')
    } finally {
      removeBusyKey('copy-script')
    }
  }, [addBusyKey, removeBusyKey, setFeedback])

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

  const clearRequestErrors = useCallback(async () => {
    addBusyKey('clear-err')
    try {
      const next = await invokeHost<RoutingHealthSnapshot>('flclash_clear_request_errors')
      applyRoutingHealthSnapshot(next)
      setFeedback('已清除报错记录', 'ok')
    } catch (err) {
      setFeedback(`清除报错失败：${String(err)}`, 'err')
    } finally {
      removeBusyKey('clear-err')
    }
  }, [addBusyKey, removeBusyKey, setFeedback])

  const testCurrentGroupDelay = useCallback(async () => {
    const groupName = effectivePrimaryGroup || ''
    if (!groupName) return
    addBusyKey('delay-test')
    try {
      const next = await invokeHost<RoutingHealthSnapshot>('flclash_test_group_delay', {
        groupName
      })
      applyRoutingHealthSnapshot(next)
      setFeedback(`已测速「${groupName}」`, 'ok')
    } catch (err) {
      setFeedback(String(err), 'warn')
    } finally {
      removeBusyKey('delay-test')
    }
  }, [addBusyKey, removeBusyKey, effectivePrimaryGroup, setFeedback])

  const loadScriptPreview = useCallback(async () => {
    setScriptBusy(true)
    setScriptError('')
    try {
      const preview = await invokeHost<ScriptImportPreview>('flclash_preview_script_import')
      setScriptPreview(preview)
    } catch (err) {
      setScriptPreview(null)
      setScriptError(String(err))
    } finally {
      setScriptBusy(false)
    }
  }, [])

  const openScriptDrawer = useCallback(async () => {
    setStatusPopoverOpen(false)
    setScriptDrawerOpen(true)
    await loadScriptPreview()
  }, [loadScriptPreview])

  const applyScriptHook = useCallback(async () => {
    setScriptBusy(true)
    try {
      const res = await invokeHost<ScriptApplyResult>('flclash_apply_script_hook')
      setFeedback(res.message, res.needsFlclashReload ? 'warn' : 'ok')
      setScriptDrawerOpen(false)
      await refreshSnapshot(true)
    } catch (err) {
      setFeedback(`写入脚本失败：${String(err)}`, 'err')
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
      setFeedback(`还原备份失败：${String(err)}`, 'err')
    } finally {
      setScriptBusy(false)
    }
  }, [refreshSnapshot, setFeedback])

  const openOutletPicker = useCallback((state: CascadePickerState) => {
    setPickerState(state)
  }, [])

  const openNewDomainForm = useCallback(() => {
    const defOutlet: RouteOutletSpec =
      profiles.length > 0 ? { kind: 'default' } : { kind: 'legacy_group', groupName: defaultTargetName }
    setDomainDraft({
      id: '',
      label: '',
      pattern: '',
      matchType: 'DOMAIN-SUFFIX',
      extraText: '',
      target: outletToTargetMirror(defOutlet),
      outlet: defOutlet,
      enabled: true
    })
    setDomainFormOpen(true)
  }, [defaultTargetName, profiles.length])

  const editDomainRule = useCallback((rule: FlClashDomainRule) => {
    const outlet = resolveRuleOutlet(rule)
    setDomainDraft({
      id: rule.id,
      label: rule.label,
      pattern: rule.pattern,
      matchType: rule.matchType === 'DOMAIN' ? 'DOMAIN' : 'DOMAIN-SUFFIX',
      extraText: rule.extraDomains.join(', '),
      target: rule.target,
      outlet,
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
      const ok = await saveDomainRule({
        id: domainDraft.id,
        label: domainDraft.label.trim(),
        pattern,
        matchType: domainDraft.matchType,
        extraDomains,
        target: outletToTargetMirror(domainDraft.outlet),
        outlet: domainDraft.outlet,
        enabled: domainDraft.enabled
      })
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
    const defOutlet: RouteOutletSpec =
      profiles.length > 0 ? { kind: 'default' } : { kind: 'legacy_group', groupName: defaultTargetName }
    setAppDraft({
      id: '',
      label: '',
      processName: '',
      target: outletToTargetMirror(defOutlet),
      outlet: defOutlet,
      enabled: true
    })
    setAppFormOpen(true)
  }, [defaultTargetName, profiles.length])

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
      const ok = await saveAppRule({
        id: appDraft.id,
        label: appDraft.label.trim(),
        processName,
        target: outletToTargetMirror(appDraft.outlet),
        outlet: appDraft.outlet,
        enabled: appDraft.enabled
      })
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

  const inputCls =
    'routing-input lg-glass-input w-full h-7 px-2 rounded-control text-ink text-xs placeholder:text-ink-3 transition-shadow'

  const refreshing = loading || busyKeys.has('refresh-all')

  return (
    <section
      className="routing-panel relative flex flex-1 min-h-0 h-full flex-col gap-2 min-w-0 overflow-hidden text-ink"
      aria-label="FlClash 分流管理"
    >
      {/* 精简双行顶栏：统一 28px 高度，无独立占行红/黄告警横幅 */}
      <div className="routing-sticky-header flex-none flex flex-col gap-2">
        {/* 第 1 行：模式切换 + 全局默认出口 + 唯一合并状态小标签 + 刷新 */}
        <div className="routing-mode-bar dhl-page-toolbar justify-between min-w-0">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div
              ref={modeSegRef}
              className="routing-mode-seg seg dhl-seg dhl-seg-md has-thumb relative flex-none inline-flex items-center"
              role="group"
              aria-label="分流模式"
            >
              <GlassLens
                containerRef={modeSegRef}
                activeKey={routingMode}
                activeSelector=".routing-mode-btn.is-on"
                radius="var(--r-inner, 6px)"
                disabled={motionReduced}
              />
              <button
                type="button"
                className={`routing-mode-btn seg-item relative z-[1] whitespace-nowrap${
                  routingMode === 'single' ? ' is-on is-active' : ''
                }`}
                disabled={busyKeys.has('mode-switch')}
                aria-pressed={routingMode === 'single'}
                onClick={() => void switchRoutingMode('single', effectivePrimaryGroup)}
              >
                单出口
              </button>
              <button
                type="button"
                className={`routing-mode-btn seg-item relative z-[1] whitespace-nowrap${
                  routingMode === 'multi' ? ' is-on is-active' : ''
                }`}
                disabled={busyKeys.has('mode-switch')}
                aria-pressed={routingMode === 'multi'}
                onClick={() => void switchRoutingMode('multi', effectivePrimaryGroup)}
              >
                多配置
              </button>
            </div>

            {profiles.length > 0 ? (
              <OutletTriggerButton
                outlet={defaultOutletSpec}
                fallbackTarget={snapshot.defaultResolvedNode ?? effectivePrimaryGroup}
                profiles={profiles}
                compact
                maxWidthClass="max-w-[152px]"
                disabled={busyKeys.has('mode-switch')}
                ariaLabel="选择全局默认出口"
                onClick={() =>
                  openOutletPicker({
                    title: '选择全局默认出口',
                    current: defaultOutletSpec,
                    allowDefault: false,
                    allowDirect: true,
                    allowReject: false,
                    onSelect: (chosen) => void setDefaultOutlet(chosen)
                  })
                }
              />
            ) : selectableSubscriptions.length > 0 ? (
              <ThemedSelect
                value={effectivePrimaryGroup}
                options={primarySelectOptions}
                size="sm"
                className="min-w-[76px] max-w-[136px]"
                disabled={busyKeys.has('mode-switch') || primarySelectOptions.length === 0}
                placeholder="选择主订阅"
                ariaLabel="选择主订阅"
                onChange={(val) => {
                  const chosen = String(val || '').trim()
                  if (chosen) void switchRoutingMode(routingMode, chosen)
                }}
              />
            ) : (
              <span className="truncate text-[11px] font-medium text-ink-2">
                {snapshot.connected ? 'FlClash 已连' : '未连 FlClash'}
              </span>
            )}

            {defaultQuotaText && !statusPill ? (
              <span className="hidden flex-none truncate rounded-badge bg-[var(--glass-chip-bg)] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-ink-3 sm:inline">
                {defaultQuotaText}
              </span>
            ) : null}
          </div>

          <div className="flex flex-none items-center gap-1.5">
            {statusPill ? (
              <button
                type="button"
                className={`routing-status-pill is-${statusPill.severity} inline-flex h-6 flex-none items-center gap-1 rounded-full px-2 text-[10.5px] font-semibold whitespace-nowrap transition-opacity hover:opacity-90 cursor-pointer`}
                aria-expanded={statusPopoverOpen}
                aria-label={`查看分流状态提醒：${statusPill.label}`}
                onClick={() => {
                  setScriptDrawerOpen(false)
                  setStatusPopoverOpen((prev) => !prev)
                }}
              >
                <span
                  className={`h-1.5 w-1.5 flex-none rounded-full ${
                    statusPill.severity === 'error' ? 'bg-danger' : 'bg-warning'
                  }`}
                  aria-hidden="true"
                />
                <span>{statusPill.label}</span>
              </button>
            ) : null}
            <UiButton
              variant="secondary"
              size="md"
              iconOnly
              className="routing-icon-btn"
              disabled={refreshing}
              aria-label="刷新节点池与连接"
              onClick={() => void refreshAll()}
            >
              <Icon
                name="refresh"
                size={14}
                stroke={1.85}
                className={refreshing ? (motionReduced ? '' : 'routing-spin') : ''}
              />
            </UiButton>
          </div>
        </div>

        {/* 第 2 行：4 视图精简标签栏 + 右侧当前视图轻切换 */}
        <div className="routing-tabs-row dhl-page-toolbar justify-between min-w-0">
          <div
            ref={topTabsSegRef}
            className="routing-tabs seg dhl-seg dhl-seg-md has-thumb relative flex-none inline-flex items-center"
            role="tablist"
            aria-label="分流视图"
          >
            <GlassLens
              containerRef={topTabsSegRef}
              activeKey={topTab}
              activeSelector=".routing-tab.is-on"
              radius="var(--r-inner, 6px)"
              disabled={motionReduced}
            />
            {topTabs.map((tab) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                className={`routing-tab seg-item relative z-[1] gap-1 whitespace-nowrap${
                  topTab === tab.value ? ' is-on is-active' : ''
                }`}
                data-tab={tab.value}
                aria-selected={topTab === tab.value}
                onClick={() => setTopTab(tab.value)}
              >
                <span>{tab.label}</span>
                {tab.count ? (
                  <span className="font-mono text-[10px] tabular-nums text-ink-3">
                    {tab.count}
                  </span>
                ) : null}
              </button>
            ))}
          </div>

          {topTab === 'quick' ? (
            <div className="inline-flex flex-none items-center gap-1">
              <UiButton
                variant="secondary"
                size="sm"
                pill
                active={quickSection === 'sites'}
                onClick={() => setQuickSection('sites')}
              >
                网站 <span className="font-mono tabular-nums">{browserSites.length}</span>
              </UiButton>
              <UiButton
                variant="secondary"
                size="sm"
                pill
                active={quickSection === 'apps'}
                onClick={() => setQuickSection('apps')}
              >
                应用 <span className="font-mono tabular-nums">{otherApps.length}</span>
              </UiButton>
            </div>
          ) : topTab === 'rules' ? (
            <div className="inline-flex flex-none items-center gap-1">
              <UiButton
                variant="secondary"
                size="sm"
                pill
                active={rulesKind === 'domains'}
                onClick={() => setRulesKind('domains')}
              >
                域名 <span className="font-mono tabular-nums">{snapshot.config.domainRules.length}</span>
              </UiButton>
              <UiButton
                variant="secondary"
                size="sm"
                pill
                active={rulesKind === 'apps'}
                onClick={() => setRulesKind('apps')}
              >
                应用 <span className="font-mono tabular-nums">{snapshot.config.appRules.length}</span>
              </UiButton>
            </div>
          ) : topTab === 'pools' ? (
            <UiButton
              variant="secondary"
              size="md"
              leadingIcon={<Icon name="sliders" size={12} />}
              onClick={() => {
                setScriptDrawerOpen(false)
                setStatusPopoverOpen(true)
              }}
            >
              <span>总控配置</span>
            </UiButton>
          ) : (
            <div className="inline-flex flex-none items-center gap-1">
              <UiButton
                variant={traffic.recording ? 'secondary' : 'primary'}
                size="sm"
                className={traffic.recording ? '!bg-warning-weak !text-warning !border-warning/30' : ''}
                leadingIcon={<Icon name={traffic.recording ? 'pause' : 'play'} size={10} />}
                disabled={busyKeys.has('traffic-rec')}
                onClick={() => void toggleTrafficRecording()}
              >
                <span>{traffic.recording ? '暂停' : '统计'}</span>
              </UiButton>
              <UiButton
                variant="ghost"
                size="sm"
                iconOnly
                className="routing-icon-btn"
                disabled={busyKeys.has('traffic-reset') || traffic.sampleCount === 0}
                aria-label="清空累计流量"
                onClick={() => void resetTrafficStats()}
              >
                <Icon name="trash" size={12} />
              </UiButton>
              <UiButton
                variant="ghost"
                size="sm"
                iconOnly
                className="routing-icon-btn"
                disabled={busyKeys.has('traffic-copy')}
                aria-label="复制流量优化报告"
                onClick={() => void exportTrafficReport(false, true)}
              >
                <Icon name="copy" size={12} />
              </UiButton>
              <UiButton
                variant="ghost"
                size="sm"
                iconOnly
                className="routing-icon-btn"
                disabled={busyKeys.has('traffic-export')}
                aria-label="导出流量优化报告"
                onClick={() => void exportTrafficReport(true, false)}
              >
                <Icon name="download" size={12} />
              </UiButton>
            </div>
          )}
        </div>

        {/* 规则视图单行筛选与添加条 */}
        {topTab === 'rules' ? (
          <div className="routing-toolbar flex items-center gap-2">
            <div className="routing-search-box lg-glass-input flex-1 min-w-0 inline-flex items-center gap-1.5 h-7 px-2 rounded-control text-ink-2">
              <Icon name="search" size={12} />
              <input
                value={ruleQuery}
                onChange={(e) => setRuleQuery(e.target.value)}
                type="search"
                className="w-full min-w-0 bg-transparent border-0 text-[11.5px] text-ink placeholder:text-ink-3 focus:outline-none"
                placeholder={rulesKind === 'domains' ? '筛选域名或出口…' : '筛选进程或出口…'}
                aria-label="筛选规则"
              />
            </div>
            <UiButton
              variant="secondary"
              size="md"
              leadingIcon={<Icon name="plus" size={12} />}
              onClick={rulesKind === 'domains' ? openNewDomainForm : openNewAppForm}
            >
              <span>添加</span>
            </UiButton>
          </div>
        ) : null}
      </div>

      {/* 面板内合并状态与总控配置浮层 */}
      {statusPopoverOpen ? (
        <div
          className="routing-status-popover absolute inset-x-0 top-[34px] z-30 flex max-h-[346px] flex-col gap-2 overflow-y-auto scroll-y rounded-card p-3"
          role="dialog"
          aria-label="分流状态与总控配置"
        >
          <div className="flex flex-none items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink">
              {statusPill ? `状态提醒（${statusPill.count}）` : '运行正常 · 总控配置'}
            </span>
            <UiButton
              variant="secondary"
              size="sm"
              onClick={() => setStatusPopoverOpen(false)}
            >
              关闭
            </UiButton>
          </div>

          {statusPill?.issues.length ? (
            <div className="flex flex-col gap-1.5">
              {statusPill.issues.map((issue) => {
                const alert = issue.alert
                const migrationTarget =
                  alert?.canMigrate && alert.target
                    ? pickBestHealthyMigrationTarget(snapshot.proxyGroups, health, [alert.target])
                    : null
                const targetIsProfileId =
                  alert?.target ? isProfileIdLike(alert.target, profiles) : false
                return (
                  <div
                    key={issue.id}
                    className="lg-glass-card flex flex-col gap-1.5 rounded-control p-2.5"
                  >
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`h-1.5 w-1.5 flex-none rounded-full ${
                              issue.severity === 'error' ? 'bg-danger' : 'bg-warning'
                            }`}
                            aria-hidden="true"
                          />
                          <span className="min-w-0 truncate text-[11.5px] font-semibold text-ink">
                            {issue.title}
                          </span>
                        </div>
                        {issue.detail ? (
                          <span className="pl-3 text-[10.5px] text-ink-3 break-words">
                            {issue.detail}
                          </span>
                        ) : null}
                      </div>

                      {issue.kind === 'disconnected' ? (
                        <UiButton
                          variant="secondary"
                          size="sm"
                          disabled={loading}
                          onClick={() => void refreshSnapshot(false)}
                        >
                          重试
                        </UiButton>
                      ) : issue.kind === 'unmanaged' ? (
                        <div className="flex flex-none items-center gap-1">
                          {snapshot.activeProfileHasScript ? (
                            <UiButton
                              variant="primary"
                              size="sm"
                              className="routing-cta-btn"
                              disabled={scriptBusy}
                              onClick={() => void installUniversalScript()}
                            >
                              升级脚本
                            </UiButton>
                          ) : null}
                          <UiButton
                            variant="secondary"
                            size="sm"
                            disabled={busyKeys.has('copy-script')}
                            onClick={() => void copyUniversalScript()}
                          >
                            复制脚本
                          </UiButton>
                        </div>
                      ) : issue.kind === 'request_error' ? (
                        <div className="flex flex-none items-center gap-1">
                          <UiButton
                            variant="secondary"
                            size="sm"
                            onClick={() => setExpandedErrorsInPopover((prev) => !prev)}
                          >
                            {expandedErrorsInPopover ? '收起' : '明细'}
                          </UiButton>
                          {effectivePrimaryGroup ? (
                            <UiButton
                              variant="secondary"
                              size="sm"
                              disabled={busyKeys.has('delay-test')}
                              onClick={() => void testCurrentGroupDelay()}
                            >
                              测速
                            </UiButton>
                          ) : null}
                          <UiButton
                            variant="secondary"
                            size="sm"
                            disabled={busyKeys.has('clear-err')}
                            onClick={() => void clearRequestErrors()}
                          >
                            清除
                          </UiButton>
                        </div>
                      ) : (
                        <div className="flex flex-none items-center gap-1">
                          {alert?.code === 'profile_missing' && alert.target ? (
                            <UiButton
                              variant="primary"
                              size="sm"
                              className="routing-cta-btn"
                              disabled={busyKeys.has('migrate')}
                              onClick={() => {
                                const best = pickBestHealthyOutlet(profiles, alert.target)
                                openOutletPicker({
                                  title: '迁移失效配置规则',
                                  current: best ?? { kind: 'default' },
                                  allowDefault: true,
                                  allowDirect: true,
                                  allowReject: false,
                                  onSelect: (chosen) =>
                                    void migrateOutletRules({ fromProfileId: alert.target! }, chosen)
                                })
                              }}
                            >
                              迁移
                            </UiButton>
                          ) : alert?.code === 'node_missing' && alert.target ? (
                            <UiButton
                              variant="primary"
                              size="sm"
                              className="routing-cta-btn"
                              disabled={busyKeys.has('migrate')}
                              onClick={() => {
                                const [pid, nodeName] = alert.target!.split('::')
                                openOutletPicker({
                                  title: '重选下线节点出口',
                                  current: { kind: 'profile_auto', profileId: pid, profileLabel: '' },
                                  allowDefault: true,
                                  allowDirect: true,
                                  allowReject: false,
                                  onSelect: (chosen) =>
                                    void migrateOutletRules(
                                      { fromProfileId: pid, fromNodeName: nodeName },
                                      chosen
                                    )
                                })
                              }}
                            >
                              重选
                            </UiButton>
                          ) : alert?.canMigrate && alert.target && migrationTarget ? (
                            <UiButton
                              variant="primary"
                              size="sm"
                              className="routing-cta-btn"
                              disabled={busyKeys.has('migrate')}
                              onClick={() => void migrateTargetRules(alert.target!, migrationTarget)}
                            >
                              迁移
                            </UiButton>
                          ) : alert?.canMigrate && alert.target && profiles.length > 0 ? (
                            <UiButton
                              variant="primary"
                              size="sm"
                              className="routing-cta-btn"
                              disabled={busyKeys.has('migrate')}
                              onClick={() => {
                                const best = pickBestHealthyOutlet(profiles, alert.target)
                                openOutletPicker({
                                  title: '迁移异常配置规则',
                                  current: best ?? { kind: 'default' },
                                  allowDefault: true,
                                  allowDirect: true,
                                  allowReject: false,
                                  onSelect: (chosen) =>
                                    void migrateOutletRules({ fromProfileId: alert.target! }, chosen)
                                })
                              }}
                            >
                              迁移
                            </UiButton>
                          ) : null}
                          {alert?.target && alert.code !== 'node_missing' && alert.code !== 'slot_overflow' ? (
                            <UiButton
                              variant="secondary"
                              size="sm"
                              disabled={busyKeys.has(`mute:${alert.target}`)}
                              onClick={() =>
                                void toggleProfileMuted({
                                  profileId: targetIsProfileId ? alert.target : null,
                                  targetName: targetIsProfileId
                                    ? profiles.find((p) => p.profileId === alert.target)?.label ?? null
                                    : alert.target,
                                  muted: true
                                })
                              }
                            >
                              免打扰
                            </UiButton>
                          ) : null}
                        </div>
                      )}
                    </div>

                    {issue.kind === 'request_error' &&
                    expandedErrorsInPopover &&
                    (health?.recentErrors?.length ?? 0) > 0 ? (
                      <div className="flex max-h-[96px] flex-col gap-0.5 overflow-y-auto scroll-y rounded-inner bg-[var(--glass-chip-bg)] p-1.5 font-mono text-[10px]">
                        {health!.recentErrors.map((errItem) => (
                          <div key={errItem.id} className="flex items-center gap-1.5 min-w-0">
                            <span className="flex-none text-ink-3 tabular-nums">
                              {formatErrorClock(errItem.timestampMs)}
                            </span>
                            <span className="flex-none max-w-[100px] truncate text-ink">
                              {errItem.host || errItem.source}
                            </span>
                            {errItem.target ? (
                              <span className="flex-none truncate max-w-[80px] text-ink-2">
                                {errItem.target}
                              </span>
                            ) : null}
                            <span className="min-w-0 flex-1 truncate font-sans text-danger">
                              {errItem.summary}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          ) : null}

          {/* 固定总控配置与脚本管理 */}
          <div className="lg-glass-card flex flex-col gap-1.5 rounded-control p-2.5">
            <div className="text-[11px] font-semibold text-ink">固定总控配置</div>
            <p className="m-0 text-[10.5px] leading-snug text-ink-3">
              在 FlClash 导入该配置并绑定通用脚本，以后增删订阅无需切配置也不会掉接管。
            </p>
            {snapshot.hubConfigPath ? (
              <div className="truncate rounded-inner bg-[var(--glass-chip-bg)] px-2 py-1 font-mono text-[10px] text-ink-2">
                {snapshot.hubConfigPath}
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-1.5">
              <UiButton
                variant="primary"
                size="sm"
                className="routing-cta-btn"
                disabled={busyKeys.has('hub-dir')}
                onClick={() => void openHubConfigDir()}
              >
                打开总控目录
              </UiButton>
              <UiButton
                variant="secondary"
                size="sm"
                disabled={busyKeys.has('hub-copy')}
                onClick={() => void copyHubConfigYaml()}
              >
                复制总控配置
              </UiButton>
              <UiButton
                variant="secondary"
                size="sm"
                disabled={busyKeys.has('copy-script')}
                onClick={() => void copyUniversalScript()}
              >
                复制通用脚本
              </UiButton>
              {snapshot.connected && snapshot.hookMounted ? (
                <UiButton
                  variant="secondary"
                  size="sm"
                  disabled={busyKeys.has('reload-all')}
                  onClick={() => void reloadAllProviders()}
                >
                  重载规则
                </UiButton>
              ) : null}
              <UiButton
                variant="secondary"
                size="sm"
                onClick={() => void openScriptDrawer()}
              >
                脚本导入
              </UiButton>
            </div>
          </div>
        </div>
      ) : null}

      {/* 脚本导入抽屉浮层 */}
      {scriptDrawerOpen ? (
        <div className="routing-script-drawer absolute inset-x-0 top-[34px] bottom-0 z-30 flex flex-col gap-2 overflow-y-auto scroll-y rounded-card p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink">脚本导入与接管</span>
            <UiButton
              variant="secondary"
              size="sm"
              onClick={() => setScriptDrawerOpen(false)}
            >
              关闭
            </UiButton>
          </div>
          {scriptBusy && !scriptPreview ? (
            <p className="m-0 text-xs text-ink-2">解析中…</p>
          ) : scriptError ? (
            <div className="flex items-center justify-between gap-2 rounded-control border border-danger/25 bg-danger-weak px-3 py-1.5 text-xs text-danger">
              <span className="min-w-0 break-words">{scriptError}</span>
              <UiButton variant="secondary" size="sm" onClick={() => void loadScriptPreview()}>
                重试
              </UiButton>
            </div>
          ) : scriptPreview ? (
            <>
              <div className="flex items-center justify-between text-xs text-ink-2 tabular-nums">
                <span>
                  {scriptPreview.domainRules.length} 域名 · {scriptPreview.appRules.length} 应用
                </span>
                {scriptPreview.backupExists ? (
                  <span className="rounded-badge bg-[var(--glass-chip-bg)] px-1.5 py-0.5 font-mono text-[10px]">
                    .dhl.bak
                  </span>
                ) : null}
              </div>
              {scriptPreview.corrections.length ? (
                <div className="flex max-h-24 flex-col gap-1 overflow-y-auto scroll-y rounded-inner bg-[var(--glass-chip-bg)] p-2 text-[10.5px]">
                  {scriptPreview.corrections.map((item) => (
                    <div key={item.original} className="flex items-start gap-1.5">
                      <span className="flex-none rounded-badge bg-warning-weak px-1 py-px text-[10px] font-semibold text-warning">
                        纠偏
                      </span>
                      <span className="min-w-0 break-all font-mono text-ink-2">
                        {item.original} → {item.corrected}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
              <div className="flex flex-wrap items-center gap-1.5">
                <UiButton
                  variant="primary"
                  size="sm"
                  className="routing-cta-btn"
                  disabled={scriptBusy}
                  onClick={() => void installUniversalScript()}
                >
                  升级通用脚本
                </UiButton>
                <UiButton
                  variant="secondary"
                  size="sm"
                  disabled={busyKeys.has('copy-script')}
                  onClick={() => void copyUniversalScript()}
                >
                  复制通用脚本
                </UiButton>
                <UiButton
                  variant="secondary"
                  size="sm"
                  disabled={scriptBusy}
                  onClick={() => void applyScriptHook()}
                >
                  {scriptPreview.alreadyHooked ? '重新同步规则' : '导入并写入'}
                </UiButton>
                {scriptPreview.backupExists ? (
                  <UiButton
                    variant="secondary"
                    size="sm"
                    disabled={scriptBusy}
                    onClick={() => void restoreScriptBackup()}
                  >
                    还原备份
                  </UiButton>
                ) : null}
              </div>
            </>
          ) : (
            <p className="m-0 text-xs text-ink-2">未检测到当前配置绑定脚本</p>
          )}
        </div>
      ) : null}

      {/* 唯一滚动内容区：所有列表与展开子域名统一在此顺滑滚动，绝无双滚动条或截断 */}
      <div
        ref={scrollRef}
        className={`routing-scroll-area flex flex-1 min-h-0 flex-col ${
          topTab === 'traffic'
            ? 'is-traffic-view overflow-hidden'
            : 'overflow-y-auto overflow-x-hidden scroll-y pr-0.5'
        }`}
      >
        {topTab === 'quick' ? (
          <div className="routing-view flex flex-col gap-1 pb-2">
            {quickSection === 'sites' ? (
              browserSites.length ? (
                <div className="grid grid-cols-2 gap-1" data-group="browser-sites">
                  {browserSites.map((item) => {
                    const activeOutlet =
                      item.configuredOutlet ??
                      resolveRuleOutlet({ target: item.configuredTarget ?? item.currentTarget })
                    const activeTarget = item.configuredTarget || item.currentTarget
                    const outletStatus = resolveOutletStatus(activeOutlet, profiles)
                    const isDirect =
                      activeOutlet.kind === 'direct' || activeTarget.toUpperCase() === 'DIRECT'
                    const isReject =
                      activeOutlet.kind === 'reject' || activeTarget.toUpperCase() === 'REJECT'
                    const pillTone =
                      outletStatus.kind === 'profile_missing' ||
                      outletStatus.kind === 'profile_error' ||
                      isReject
                        ? {
                            bg: 'var(--danger-weak)',
                            color: 'var(--danger)',
                            border: 'color-mix(in srgb, var(--danger) 32%, transparent)',
                            dot: 'var(--danger)'
                          }
                        : outletStatus.kind === 'node_missing'
                          ? {
                              bg: 'var(--warning-weak)',
                              color: 'var(--warning)',
                              border: 'color-mix(in srgb, var(--warning) 32%, transparent)',
                              dot: 'var(--warning)'
                            }
                          : isDirect
                            ? {
                                bg: 'var(--success-weak)',
                                color: 'var(--success)',
                                border: 'color-mix(in srgb, var(--success) 32%, transparent)',
                                dot: 'var(--success)'
                              }
                            : {
                                bg: 'var(--glass-chip-bg)',
                                color: 'var(--text)',
                                border: 'var(--line-strong)',
                                dot: 'var(--accent)'
                              }
                    const siteName = item.label || item.domain
                    const shortLabel = formatOutletShortLabel(
                      item.configuredOutlet,
                      profiles,
                      activeTarget
                    )
                    const openSitePicker = () => {
                      if (profiles.length > 0) {
                        openOutletPicker({
                          title: `切换 ${siteName} 出口`,
                          current: item.configuredOutlet ?? { kind: 'default' },
                          allowDefault: true,
                          allowDirect: true,
                          allowReject: true,
                          onSelect: (chosen) =>
                            void quickAssignDomain(item, outletToTargetMirror(chosen), chosen)
                        })
                        return
                      }
                      if (!quickTargets.length) return
                      const curIdx = quickTargets.findIndex((g) => g.name === activeTarget)
                      const nextGrp = quickTargets[(curIdx + 1) % quickTargets.length]
                      if (nextGrp) void quickAssignDomain(item, nextGrp.name)
                    }
                    return (
                      <div
                        key={item.domain}
                        className={`lg-glass-card flex h-[38px] items-center justify-between gap-1.5 rounded-control px-2.5 py-1 transition-colors hover:bg-[var(--glass-chip-hover-bg)]${
                          busyKeys.has(`dom:${item.domain}`)
                            ? ' opacity-60 pointer-events-none'
                            : ''
                        }`}
                      >
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-[11.5px] font-medium leading-tight text-ink">
                            {siteName}
                          </span>
                          <span className="truncate font-mono text-[9.5px] leading-tight text-ink-3">
                            {item.domain}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="inline-flex h-[20px] max-w-[104px] flex-none items-center gap-1 rounded-full border px-1.5 text-[10px] font-semibold leading-none whitespace-nowrap transition-opacity hover:opacity-85 cursor-pointer"
                          style={{
                            background: pillTone.bg,
                            color: pillTone.color,
                            borderColor: pillTone.border
                          }}
                          disabled={busyKeys.has(`dom:${item.domain}`)}
                          aria-label={`切换 ${siteName} 出口`}
                          onClick={openSitePicker}
                        >
                          <span
                            className="h-1.5 w-1.5 flex-none rounded-full"
                            style={{ background: pillTone.dot }}
                            aria-hidden="true"
                          />
                          <span className="truncate">{shortLabel}</span>
                        </button>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <p className="m-0 py-6 text-center text-xs text-ink-3">暂无活跃网站</p>
              )
            ) : otherApps.length ? (
              <div className="flex flex-col gap-1" data-group="other-apps">
                {otherApps.map((item) => {
                  const activeTarget = item.configuredTarget || item.currentTarget
                  const isDirect =
                    item.configuredOutlet?.kind === 'direct' ||
                    activeTarget.toUpperCase() === 'DIRECT'
                  const isOpen = expandedAppName === item.processName
                  return (
                    <div
                      key={item.processName}
                      className={`lg-glass-card flex flex-col rounded-card transition-colors${
                        busyKeys.has(`app:${item.processName}`)
                          ? ' opacity-60 pointer-events-none'
                          : ''
                      }`}
                    >
                      <div className="flex h-[32px] items-center justify-between gap-1.5 px-3 min-w-0">
                        <div className="flex min-w-0 flex-1 items-center gap-1">
                          {item.domains.length ? (
                            <button
                              type="button"
                              className={`routing-fold-btn flex-none inline-flex h-5 w-5 items-center justify-center rounded-badge text-ink-2 hover:bg-[var(--hover)] hover:text-ink cursor-pointer${
                                isOpen ? ' is-open' : ''
                              }`}
                              aria-expanded={isOpen}
                              aria-label={`展开或收起 ${item.processName} 访问网站`}
                              onClick={() =>
                                setExpandedAppName((prev) =>
                                  prev === item.processName ? null : item.processName
                                )
                              }
                            >
                              <Icon name="chevron-right" size={11} />
                            </button>
                          ) : (
                            <span className="w-5 flex-none" aria-hidden="true" />
                          )}
                          <span className="min-w-0 truncate text-[11.5px] font-medium text-ink">
                            {item.processName}
                          </span>
                          {item.isRecentForeground ? (
                            <span className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px text-[9.5px] font-semibold text-ink">
                              当前
                            </span>
                          ) : null}
                          {item.domains.length ? (
                            <button
                              type="button"
                              className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px font-mono text-[9.5px] tabular-nums text-ink-3 hover:text-ink cursor-pointer"
                              onClick={() =>
                                setExpandedAppName((prev) =>
                                  prev === item.processName ? null : item.processName
                                )
                              }
                            >
                              {item.domains.length} 站
                            </button>
                          ) : null}
                        </div>

                        <div className="flex flex-none items-center gap-1">
                          {profiles.length > 0 ? (
                            <OutletTriggerButton
                              outlet={item.configuredOutlet ?? null}
                              fallbackTarget={activeTarget}
                              profiles={profiles}
                              compact
                              maxWidthClass="max-w-[126px]"
                              disabled={busyKeys.has(`app:${item.processName}`)}
                              ariaLabel={`选择 ${item.processName} 出口`}
                              onClick={() =>
                                openOutletPicker({
                                  title: `选择 ${item.processName} 出口`,
                                  current: item.configuredOutlet ?? { kind: 'default' },
                                  allowDefault: true,
                                  allowDirect: true,
                                  allowReject: true,
                                  onSelect: (chosen) =>
                                    void quickAssignApp(
                                      item,
                                      outletToTargetMirror(chosen),
                                      chosen
                                    )
                                })
                              }
                            />
                          ) : (
                            <ThemedSelect
                              value={activeTarget}
                              options={targetSelectOptions}
                              size="xs"
                              className="min-w-[74px] max-w-[116px]"
                              disabled={busyKeys.has(`app:${item.processName}`)}
                              ariaLabel={`选择 ${item.processName} 出口`}
                              onChange={(val) => {
                                const t = String(val || '').trim()
                                if (t) void quickAssignApp(item, t)
                              }}
                            />
                          )}
                          <button
                            type="button"
                            className={`inline-flex h-6 items-center rounded-full border px-2 text-[10px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                              isDirect
                                ? 'border-success/35 bg-success-weak text-success font-semibold'
                                : 'lg-glass-chip text-ink-2 hover:text-success'
                            }`}
                            disabled={busyKeys.has(`app:${item.processName}`)}
                            onClick={() =>
                              void quickAssignApp(item, 'DIRECT', { kind: 'direct' })
                            }
                          >
                            直连
                          </button>
                        </div>
                      </div>

                      {isOpen && item.domains.length ? (
                        <div className="routing-app-domains flex flex-col gap-0.5 border-t border-line/60 bg-[var(--glass-chip-bg)]/50 py-1 pl-6 pr-3">
                          {item.domains.map((sub) => {
                            const subOutlet =
                              sub.configuredOutlet ??
                              resolveRuleOutlet({
                                target: sub.configuredTarget ?? sub.currentTarget
                              })
                            const subTarget = sub.configuredTarget || sub.currentTarget
                            const subBusy = busyKeys.has(`dom:${sub.domain}`)
                            return (
                              <div
                                key={sub.domain}
                                className="flex h-7 items-center justify-between gap-2 min-w-0"
                              >
                                <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-ink">
                                  {sub.domain}
                                </span>
                                <span className="flex-none font-mono text-[9.5px] tabular-nums text-ink-3">
                                  {sub.connectionCount}
                                </span>
                                {profiles.length > 0 ? (
                                  <OutletTriggerButton
                                    outlet={subOutlet}
                                    fallbackTarget={subTarget}
                                    profiles={profiles}
                                    compact
                                    maxWidthClass="max-w-[116px]"
                                    disabled={subBusy}
                                    ariaLabel={`切换 ${sub.domain} 出口`}
                                    onClick={() =>
                                      openOutletPicker({
                                        title: `切换 ${sub.domain} 出口`,
                                        current: sub.configuredOutlet ?? { kind: 'default' },
                                        allowDefault: true,
                                        allowDirect: true,
                                        allowReject: true,
                                        onSelect: (chosen) =>
                                          void quickAssignDomainByHost(
                                            sub.domain,
                                            outletToTargetMirror(chosen),
                                            chosen,
                                            false
                                          )
                                      })
                                    }
                                  />
                                ) : (
                                  <ThemedSelect
                                    value={subTarget}
                                    options={targetSelectOptions}
                                    size="xs"
                                    className="min-w-[68px] max-w-[104px]"
                                    disabled={subBusy}
                                    ariaLabel={`切换 ${sub.domain} 出口`}
                                    onChange={(val) => {
                                      const t = String(val || '').trim()
                                      if (t) void quickAssignDomainByHost(sub.domain, t, undefined, false)
                                    }}
                                  />
                                )}
                              </div>
                            )
                          })}
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            ) : (
              <p className="m-0 py-6 text-center text-xs text-ink-3">暂无活跃应用</p>
            )}
          </div>
        ) : topTab === 'rules' ? (
          <div className="routing-view flex flex-col gap-1.5 pb-2">
            {rulesKind === 'domains' ? (
              <>
                {domainFormOpen ? (
                  <form
                    className="lg-glass-card flex flex-col gap-1.5 rounded-card p-3"
                    onSubmit={(e) => void submitDomainForm(e)}
                  >
                    <div className="flex flex-wrap items-center gap-1">
                      {snapshot.presets.map((preset) => (
                        <UiButton
                          key={preset.id}
                          variant="secondary"
                          size="sm"
                          pill
                          onClick={() => applyPresetToDraft(preset)}
                        >
                          {preset.label}
                        </UiButton>
                      ))}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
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
                    <div className="grid grid-cols-2 gap-1.5">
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
                      {profiles.length > 0 ? (
                        <OutletTriggerButton
                          outlet={domainDraft.outlet}
                          fallbackTarget={domainDraft.target}
                          profiles={profiles}
                          maxWidthClass="w-full"
                          ariaLabel="目标出口"
                          onClick={() =>
                            openOutletPicker({
                              title: '选择域名规则出口',
                              current: domainDraft.outlet,
                              allowDefault: true,
                              allowDirect: true,
                              allowReject: true,
                              onSelect: (chosen) =>
                                setDomainDraft((prev) => ({
                                  ...prev,
                                  outlet: chosen,
                                  target: outletToTargetMirror(chosen)
                                }))
                            })
                          }
                        />
                      ) : (
                        <ThemedSelect
                          value={domainDraft.target}
                          options={targetSelectOptions}
                          size="sm"
                          ariaLabel="目标出口"
                          onChange={(val) =>
                            setDomainDraft((prev) => ({
                              ...prev,
                              target: String(val),
                              outlet: resolveRuleOutlet({ target: String(val) })
                            }))
                          }
                        />
                      )}
                    </div>
                    <input
                      value={domainDraft.extraText}
                      onChange={(e) =>
                        setDomainDraft((prev) => ({ ...prev, extraText: e.target.value }))
                      }
                      type="text"
                      className={`${inputCls} font-mono`}
                      placeholder="关联域名（逗号分隔）"
                      aria-label="关联域名列表"
                    />
                    <div className="flex items-center gap-1.5">
                      <UiButton
                        type="submit"
                        variant="primary"
                        size="sm"
                        className="routing-cta-btn"
                        disabled={hasBusyPrefix('save-dom:')}
                      >
                        {hasBusyPrefix('save-dom:') ? '保存中…' : '保存'}
                      </UiButton>
                      <UiButton
                        variant="secondary"
                        size="sm"
                        onClick={() => setDomainFormOpen(false)}
                      >
                        取消
                      </UiButton>
                    </div>
                  </form>
                ) : null}

                {filteredDomainRules.length ? (
                  <div className="flex flex-col gap-1">
                    {filteredDomainRules.map((rule) => {
                      const isExact = rule.matchType === 'DOMAIN'
                      const ruleOutlet = resolveRuleOutlet(rule)
                      const overlap = domainOverlaps.get(rule.id)
                      const st = resolveOutletStatus(ruleOutlet, profiles)
                      const isLegacyMissing =
                        profiles.length === 0 &&
                        snapshot.connected &&
                        ruleOutlet.kind === 'legacy_group' &&
                        !validGroupNames.has(rule.target)
                      const rowBusy =
                        busyKeys.has(`save-dom:${rule.id}`) || busyKeys.has(`del-dom:${rule.id}`)
                      return (
                        <div
                          key={rule.id}
                          className={`routing-rule-item lg-glass-card rounded-control transition-colors${
                            !rule.enabled ? ' opacity-55' : ''
                          }`}
                        >
                          <div className="flex h-[32px] items-center justify-between gap-1.5 px-3 min-w-0">
                            <button
                              type="button"
                              className="routing-rule-info flex min-w-0 flex-1 items-center gap-1.5 border-0 bg-transparent p-0 text-left cursor-pointer"
                              onClick={() =>
                                rule.extraDomains.length
                                  ? setExpandedDomainId((prev) =>
                                      prev === rule.id ? null : rule.id
                                    )
                                  : undefined
                              }
                            >
                              <span
                                className="h-1.5 w-1.5 flex-none rounded-full"
                                style={{
                                  background: rule.enabled ? 'var(--success)' : 'var(--text-3)'
                                }}
                                aria-hidden="true"
                              />
                              <span className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px font-mono text-[9.5px] text-ink-3">
                                {isExact ? '精确' : '后缀'}
                              </span>
                              <strong className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-ink">
                                {rule.label || rule.pattern}
                              </strong>
                              {rule.extraDomains.length ? (
                                <span className="flex-none font-mono text-[9.5px] tabular-nums text-ink-3">
                                  +{rule.extraDomains.length}
                                </span>
                              ) : null}
                            </button>

                            <div className="flex flex-none items-center gap-1">
                              {overlap?.kind === 'conflict' ? (
                                <span
                                  className="flex-none rounded-badge bg-danger-weak px-1 py-px text-[9.5px] font-semibold text-danger"
                                  title={`与其它规则存在同域冲突：${overlap.relatedDomains.join(', ')}`}
                                >
                                  冲突
                                </span>
                              ) : overlap?.kind === 'prioritized' ? (
                                <span
                                  className={`flex-none rounded-badge px-1 py-px text-[9.5px] font-semibold ${
                                    snapshot.tieredDomMounted === false
                                      ? 'bg-warning-weak text-warning'
                                      : 'bg-success-weak text-success'
                                  }`}
                                  title={
                                    snapshot.tieredDomMounted === false
                                      ? `待重载防截胡分层（覆盖 ${overlap.relatedDomains.join(', ')}）`
                                      : `已优先于父域：${overlap.relatedDomains.join(', ')}`
                                  }
                                >
                                  优先
                                </span>
                              ) : null}
                              {st.kind === 'profile_missing' ||
                              st.kind === 'profile_error' ||
                              isLegacyMissing ? (
                                <span className="flex-none rounded-badge bg-danger-weak px-1 py-px text-[9.5px] font-semibold text-danger">
                                  {st.label || '失效'}
                                </span>
                              ) : st.kind === 'node_missing' ? (
                                <span className="flex-none rounded-badge bg-warning-weak px-1 py-px text-[9.5px] font-semibold text-warning">
                                  {st.label}
                                </span>
                              ) : null}
                              {profiles.length > 0 ? (
                                <OutletTriggerButton
                                  outlet={ruleOutlet}
                                  fallbackTarget={rule.target}
                                  profiles={profiles}
                                  compact
                                  maxWidthClass="max-w-[122px]"
                                  disabled={rowBusy}
                                  ariaLabel={`修改 ${rule.pattern} 出口`}
                                  onClick={() =>
                                    openOutletPicker({
                                      title: `修改 ${rule.label || rule.pattern} 出口`,
                                      current: ruleOutlet,
                                      allowDefault: true,
                                      allowDirect: true,
                                      allowReject: true,
                                      onSelect: (chosen) =>
                                        void saveDomainRule({
                                          ...rule,
                                          outlet: chosen,
                                          target: outletToTargetMirror(chosen)
                                        })
                                    })
                                  }
                                />
                              ) : (
                                <ThemedSelect
                                  value={rule.target}
                                  options={targetSelectOptions}
                                  size="xs"
                                  className="min-w-[72px] max-w-[100px]"
                                  disabled={rowBusy}
                                  ariaLabel={`修改 ${rule.pattern} 出口`}
                                  onChange={(val) =>
                                    void saveDomainRule({ ...rule, target: String(val) })
                                  }
                                />
                              )}
                              <MotionSwitch
                                checked={rule.enabled}
                                disabled={rowBusy}
                                size="compact"
                                label={`启停 ${rule.pattern}`}
                                onToggle={() =>
                                  void saveDomainRule({ ...rule, enabled: !rule.enabled })
                                }
                              />
                              <UiButton
                                variant="ghost"
                                size="sm"
                                iconOnly
                                className="routing-icon-btn"
                                disabled={rowBusy}
                                aria-label={`编辑 ${rule.pattern}`}
                                onClick={() => editDomainRule(rule)}
                              >
                                <Icon name="edit" size={12} />
                              </UiButton>
                              <UiButton
                                variant="ghost"
                                size="sm"
                                iconOnly
                                className="routing-icon-btn hover:!bg-danger-weak hover:!text-danger"
                                disabled={rowBusy}
                                aria-label={`删除 ${rule.pattern}`}
                                onClick={() => void removeDomainRule(rule)}
                              >
                                <Icon name="trash" size={12} />
                              </UiButton>
                            </div>
                          </div>
                          {expandedDomainId === rule.id && rule.extraDomains.length ? (
                            <div className="flex flex-wrap gap-1 border-t border-line/60 px-3 py-1.5">
                              {rule.extraDomains.map((extra) => (
                                <span
                                  key={extra}
                                  className="rounded-badge bg-[var(--glass-chip-bg)] px-1.5 py-0.5 font-mono text-[10px] text-ink-2"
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
                ) : (
                  <p className="m-0 py-6 text-center text-xs text-ink-3">
                    {ruleQuery.trim() ? '无匹配域名规则' : '暂无域名规则'}
                  </p>
                )}
              </>
            ) : (
              <>
                {appFormOpen ? (
                  <form
                    className="lg-glass-card flex flex-col gap-1.5 rounded-card p-3"
                    onSubmit={(e) => void submitAppForm(e)}
                  >
                    {selectableActiveProcesses.length ? (
                      <div className="flex flex-wrap items-center gap-1">
                        {selectableActiveProcesses.map((proc) => (
                          <UiButton
                            key={proc.processName}
                            variant="secondary"
                            size="sm"
                            pill
                            onClick={() =>
                              setAppDraft((prev) => ({ ...prev, processName: proc.processName }))
                            }
                          >
                            {proc.processName}
                          </UiButton>
                        ))}
                      </div>
                    ) : null}
                    <div className="grid grid-cols-2 gap-1.5">
                      <input
                        value={appDraft.processName}
                        onChange={(e) =>
                          setAppDraft((prev) => ({ ...prev, processName: e.target.value }))
                        }
                        type="text"
                        className={`${inputCls} font-mono`}
                        placeholder="进程名"
                        aria-label="进程名"
                        required
                      />
                      {profiles.length > 0 ? (
                        <OutletTriggerButton
                          outlet={appDraft.outlet}
                          fallbackTarget={appDraft.target}
                          profiles={profiles}
                          maxWidthClass="w-full"
                          ariaLabel="目标出口"
                          onClick={() =>
                            openOutletPicker({
                              title: '选择应用规则出口',
                              current: appDraft.outlet,
                              allowDefault: true,
                              allowDirect: true,
                              allowReject: true,
                              onSelect: (chosen) =>
                                setAppDraft((prev) => ({
                                  ...prev,
                                  outlet: chosen,
                                  target: outletToTargetMirror(chosen)
                                }))
                            })
                          }
                        />
                      ) : (
                        <ThemedSelect
                          value={appDraft.target}
                          options={targetSelectOptions}
                          size="sm"
                          ariaLabel="目标出口"
                          onChange={(val) =>
                            setAppDraft((prev) => ({
                              ...prev,
                              target: String(val),
                              outlet: resolveRuleOutlet({ target: String(val) })
                            }))
                          }
                        />
                      )}
                    </div>
                    <input
                      value={appDraft.label}
                      onChange={(e) => setAppDraft((prev) => ({ ...prev, label: e.target.value }))}
                      type="text"
                      className={inputCls}
                      placeholder="备注名称"
                      aria-label="应用备注"
                    />
                    <div className="flex items-center gap-1.5">
                      <UiButton
                        type="submit"
                        variant="primary"
                        size="sm"
                        className="routing-cta-btn"
                        disabled={hasBusyPrefix('save-app:')}
                      >
                        {hasBusyPrefix('save-app:') ? '保存中…' : '保存'}
                      </UiButton>
                      <UiButton
                        variant="secondary"
                        size="sm"
                        onClick={() => setAppFormOpen(false)}
                      >
                        取消
                      </UiButton>
                    </div>
                  </form>
                ) : null}

                {filteredAppRules.length ? (
                  <div className="flex flex-col gap-1">
                    {filteredAppRules.map((rule) => {
                      const ruleOutlet = resolveRuleOutlet(rule)
                      const st = resolveOutletStatus(ruleOutlet, profiles)
                      const rowBusy =
                        busyKeys.has(`save-app:${rule.id}`) || busyKeys.has(`del-app:${rule.id}`)
                      return (
                        <div
                          key={rule.id}
                          className={`routing-rule-item lg-glass-card flex h-[32px] items-center justify-between gap-1.5 rounded-control px-3 transition-colors${
                            !rule.enabled ? ' opacity-55' : ''
                          }`}
                        >
                          <div className="routing-rule-info flex min-w-0 flex-1 items-center gap-1.5">
                            <span
                              className="h-1.5 w-1.5 flex-none rounded-full"
                              style={{
                                background: rule.enabled ? 'var(--success)' : 'var(--text-3)'
                              }}
                              aria-hidden="true"
                            />
                            <span className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px font-mono text-[9.5px] text-ink-3">
                              进程
                            </span>
                            <strong className="min-w-0 flex-1 truncate text-[11.5px] font-medium text-ink">
                              {rule.processName}
                            </strong>
                            {rule.label ? (
                              <span className="flex-none max-w-[84px] truncate text-[10px] text-ink-3">
                                {rule.label}
                              </span>
                            ) : null}
                          </div>
                          <div className="flex flex-none items-center gap-1">
                            {st.kind === 'profile_missing' || st.kind === 'profile_error' ? (
                              <span className="flex-none rounded-badge bg-danger-weak px-1 py-px text-[9.5px] font-semibold text-danger">
                                {st.label}
                              </span>
                            ) : null}
                            {profiles.length > 0 ? (
                              <OutletTriggerButton
                                outlet={ruleOutlet}
                                fallbackTarget={rule.target}
                                profiles={profiles}
                                compact
                                maxWidthClass="max-w-[122px]"
                                disabled={rowBusy}
                                ariaLabel={`修改 ${rule.processName} 出口`}
                                onClick={() =>
                                  openOutletPicker({
                                    title: `修改 ${rule.processName} 出口`,
                                    current: ruleOutlet,
                                    allowDefault: true,
                                    allowDirect: true,
                                    allowReject: true,
                                    onSelect: (chosen) =>
                                      void saveAppRule({
                                        ...rule,
                                        outlet: chosen,
                                        target: outletToTargetMirror(chosen)
                                      })
                                  })
                                }
                              />
                            ) : (
                              <ThemedSelect
                                value={rule.target}
                                options={targetSelectOptions}
                                size="xs"
                                className="min-w-[72px] max-w-[100px]"
                                disabled={rowBusy}
                                ariaLabel={`修改 ${rule.processName} 出口`}
                                onChange={(val) =>
                                  void saveAppRule({ ...rule, target: String(val) })
                                }
                              />
                            )}
                            <MotionSwitch
                              checked={rule.enabled}
                              disabled={rowBusy}
                              size="compact"
                              label={`启停 ${rule.processName}`}
                              onToggle={() =>
                                void saveAppRule({ ...rule, enabled: !rule.enabled })
                              }
                            />
                            <UiButton
                              variant="ghost"
                              size="sm"
                              iconOnly
                              className="routing-icon-btn hover:!bg-danger-weak hover:!text-danger"
                              disabled={rowBusy}
                              aria-label={`删除 ${rule.processName}`}
                              onClick={() => void removeAppRule(rule)}
                            >
                              <Icon name="trash" size={12} />
                            </UiButton>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <p className="m-0 py-6 text-center text-xs text-ink-3">
                    {ruleQuery.trim() ? '无匹配应用规则' : '暂无应用规则'}
                  </p>
                )}
              </>
            )}
          </div>
        ) : topTab === 'pools' ? (
          <div className="routing-view flex flex-col gap-1.5 pb-2">
            {profiles.length > 0 ? (
              <div className="flex flex-col gap-1">
                {profiles.map((prof) => {
                  const isDef =
                    (defaultOutletSpec.kind === 'profile_auto' ||
                      defaultOutletSpec.kind === 'profile_node') &&
                    defaultOutletSpec.profileId === prof.profileId
                  const isMuted = Boolean(prof.muted)
                  const dotCls = isMuted
                    ? 'bg-ink-3'
                    : prof.severity === 'error'
                      ? 'bg-danger'
                      : prof.severity === 'warning'
                        ? 'bg-warning'
                        : 'bg-success'
                  const expText = formatExpiryBadge(prof.expireTimestamp)
                  const muteBusy = busyKeys.has(`mute:${prof.profileId}`)
                  return (
                    <div
                      key={prof.profileId}
                      className={`lg-glass-card flex items-center justify-between gap-2 rounded-card px-3 py-2${
                        isMuted ? ' opacity-75' : ''
                      }`}
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className={`h-1.5 w-1.5 flex-none rounded-full ${dotCls}`} aria-hidden="true" />
                          <strong className="min-w-0 truncate text-[11.5px] font-semibold text-ink">
                            {prof.label || prof.prefix}
                          </strong>
                          {prof.isActive ? (
                            <span className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px text-[9.5px] text-ink-2">
                              当前
                            </span>
                          ) : null}
                          <span
                            className={`flex-none rounded-badge px-1 py-px text-[9.5px] font-medium ${
                              prof.hasUniversalHook
                                ? 'bg-success-weak text-success'
                                : 'bg-warning-weak text-warning'
                            }`}
                          >
                            {prof.hasUniversalHook ? '已接管' : '未接管'}
                          </span>
                          {isMuted ? (
                            <span className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1 py-px text-[9.5px] text-ink-3">
                              免打扰
                            </span>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-2 pl-3 font-mono text-[10px] tabular-nums text-ink-3">
                          <span>{prof.aliveNodes}/{prof.totalNodes} 节点</span>
                          <span>{formatProfileRemaining(prof)}</span>
                          {expText ? <span>{expText}</span> : null}
                        </div>
                      </div>

                      <div className="flex flex-none items-center gap-1">
                        <UiButton
                          variant="secondary"
                          size="sm"
                          active={isMuted}
                          disabled={muteBusy}
                          aria-pressed={isMuted}
                          onClick={() =>
                            void toggleProfileMuted({
                              profileId: prof.profileId,
                              targetName: prof.label,
                              muted: !isMuted
                            })
                          }
                        >
                          {isMuted ? '恢复提醒' : '免打扰'}
                        </UiButton>
                        <UiButton
                          variant={isDef ? 'primary' : 'secondary'}
                          size="sm"
                          className={isDef ? 'routing-cta-btn' : ''}
                          disabled={busyKeys.has('mode-switch') || isDef}
                          onClick={() =>
                            void setDefaultOutlet({
                              kind: 'profile_auto',
                              profileId: prof.profileId,
                              profileLabel: prof.label
                            })
                          }
                        >
                          {isDef ? '默认' : '设为默认'}
                        </UiButton>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <p className="m-0 py-6 text-center text-xs text-ink-3">
                未发现 FlClash 已导入配置
              </p>
            )}

            {slotAssignments.length > 0 ? (
              <div className="lg-glass-card flex flex-col gap-1 rounded-card p-3">
                <div className="flex items-center justify-between text-[10.5px] font-medium text-ink-2">
                  <span>活跃出口槽位</span>
                  <span className="font-mono tabular-nums">
                    {slotAssignments.length}/{slotCapacity}
                  </span>
                </div>
                <div className="flex flex-col gap-0.5">
                  {slotAssignments.map((slot) => (
                    <div
                      key={slot.slotName}
                      className="flex items-center justify-between gap-2 text-[10px] min-w-0"
                    >
                      <span className="flex-none font-mono text-ink-3">{slot.slotName}</span>
                      <span className="min-w-0 flex-1 truncate text-ink">
                        {formatOutletShortLabel(slot.outlet, profiles)}
                      </span>
                      <span
                        className={`flex-none rounded-badge px-1 py-px font-mono text-[9.5px] tabular-nums ${
                          slot.fallbackUsed
                            ? 'bg-warning-weak text-warning'
                            : 'bg-[var(--glass-chip-bg)] text-ink-2'
                        }`}
                      >
                        {slot.fallbackUsed ? '已回退' : `${slot.ruleCount} 规则`}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <TrafficChartView
            traffic={traffic}
            trafficDim={trafficDim}
            onChangeDim={setTrafficDim}
            activeDownloads={liveActiveDownloads}
            currentDownloadBps={liveDownloadBps}
            motionReduced={motionReduced}
          />
        )}
      </div>

      {/* 面板内底部轻量反馈条（不弹出独立 Toast 遮挡灵动岛） */}
      {feedback ? (
        <div
          className={`routing-feedback is-${feedback.tone} pointer-events-none absolute left-2 right-2 bottom-2 z-30 flex items-center px-3 py-1.5 rounded-control text-[11px] font-medium shadow-[var(--pop-shadow)]`}
          role="status"
        >
          <span className="min-w-0 truncate">{feedback.text}</span>
        </div>
      ) : null}

      <OutletCascadeSheet
        open={Boolean(pickerState)}
        title={pickerState?.title ?? '选择出口'}
        current={pickerState?.current ?? null}
        profiles={profiles}
        allowDefault={pickerState?.allowDefault ?? true}
        allowDirect={pickerState?.allowDirect ?? true}
        allowReject={pickerState?.allowReject ?? true}
        onSelect={(chosen) => pickerState?.onSelect(chosen)}
        onClose={() => setPickerState(null)}
      />
    </section>
  )
}

export default FlClashRoutingPanel
