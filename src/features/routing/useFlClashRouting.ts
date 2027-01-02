/**
 * FlClash 分流面板状态管理、健康评估派生与 IPC 操作 Hook。
 *
 * 仅依赖 ./types、./routingPanelTypes 与既有 store/helper，不依赖任何视图子组件。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { SelectOption } from '@/components/ThemedSelect'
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
  formatProfileRemaining,
  formatRemainingTraffic,
  formatSubscriptionSelectLabel,
  outletToTargetMirror,
  resolveEffectivePrimaryGroup,
  resolveQuickTargets,
  resolveRuleOutlet,
  resolveSelectableSubscriptions,
  summarizeRoutingStatusPill
} from './routingHealth'
import {
  EMPTY_SNAPSHOT,
  EMPTY_TRAFFIC,
  type AppDraft,
  type CascadePickerState,
  type DomainDraft,
  type QuickSection,
  type RoutingFeedback,
  type RoutingTopTab,
  type RulesKind,
  type TrafficDimension
} from './routingPanelTypes'
import {
  applyRoutingHealthSnapshot,
  useRoutingHealthStore
} from './routingHealthStore'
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
  type ProfileDelayTestResult,
  type ProfileSubscriptionUpdateResult,
  type RefreshPoolResult,
  type RouteOutletSpec,
  type RoutingHealthSnapshot,
  type RoutingMode,
  type ScriptApplyResult,
  type ScriptImportPreview,
  type SitePreset
} from './types'

// 模块级快照缓存：收起静置卸载重装后首帧直出上次有效数据，绝不在展开弹簧飞行期闪回空骨架
let cachedRoutingSnapshot: FlClashSnapshot | null = null
let cachedTrafficSnapshot: FlClashTrafficSnapshot | null = null
let cachedPeakDownloadBps = 0

export function useFlClashRouting(active = true) {
  const motionReduced = useReducedMotion()
  const storeDownloads = useActiveDownloadsStore((s) => s.apps)
  const storeDownBps = useActiveDownloadsStore((s) => s.totalDownloadBps)
  const storeDownloadsUpdatedAt = useActiveDownloadsStore((s) => s.updatedAtMs)
  const requestedSubTab = useActiveDownloadsStore((s) => s.requestedSubTab)
  const requestedSubTabSeq = useActiveDownloadsStore((s) => s.requestedSubTabSeq)
  const storeHealth = useRoutingHealthStore((s) => s.health)
  const lastHandledSubTabSeqRef = useRef(0)

  const [topTab, setTopTab] = useState<RoutingTopTab>('quick')
  const [quickSection, setQuickSection] = useState<QuickSection>('sites')
  const [rulesKind, setRulesKind] = useState<RulesKind>('domains')
  const [snapshot, setSnapshot] = useState<FlClashSnapshot>(
    () => cachedRoutingSnapshot ?? EMPTY_SNAPSHOT
  )
  const [traffic, setTraffic] = useState<FlClashTrafficSnapshot>(
    () => cachedTrafficSnapshot ?? EMPTY_TRAFFIC
  )
  const [peakDownloadBps, setPeakDownloadBps] = useState(() => cachedPeakDownloadBps)
  const [trafficDim, setTrafficDim] = useState<TrafficDimension>('outlets')
  const [loading, setLoading] = useState(false)
  // 首次读取（含静默读取）是否已返回：未返回前列表显示骨架而不是空状态
  const [snapshotSettled, setSnapshotSettled] = useState(() => cachedRoutingSnapshot !== null)
  const [statusPopoverOpen, setStatusPopoverOpen] = useState(false)
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set())
  const reqSeqRef = useRef(0)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  const [feedback, setFeedbackState] = useState<RoutingFeedback | null>(null)
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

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

  const editorOpen = domainFormOpen || appFormOpen
  useEscapeLayer(scriptDrawerOpen && !editorOpen && !pickerState, () => {
    setScriptDrawerOpen(false)
  })
  useEscapeLayer(statusPopoverOpen && !scriptDrawerOpen && !editorOpen && !pickerState, () => {
    setStatusPopoverOpen(false)
  })

  useEffect(() => {
    if (!active) {
      setStatusPopoverOpen(false)
      setScriptDrawerOpen(false)
      setPickerState(null)
      setDomainFormOpen(false)
      setAppFormOpen(false)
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
    // 首次读取完成前快照还是空的，此时下「未连接」「N 项提醒」的结论是误报
    () => (snapshotSettled ? summarizeRoutingStatusPill(snapshot, health) : null),
    [snapshot, health, snapshotSettled]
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

  const heroOutletLabel = useMemo(() => {
    if (defaultOutletSpec.kind === 'direct') return '直连'
    if (defaultOutletSpec.kind === 'reject') return '拒绝'
    if (defaultOutletSpec.kind === 'profile_node') return defaultOutletSpec.nodeName
    if (defaultOutletSpec.kind === 'profile_auto') {
      return defaultOutletProfile?.label || defaultOutletSpec.profileLabel || '自动'
    }
    return snapshot.defaultResolvedNode || effectivePrimaryGroup || (snapshot.connected ? '默认' : '未连接')
  }, [defaultOutletSpec, defaultOutletProfile, snapshot.defaultResolvedNode, effectivePrimaryGroup, snapshot.connected])

  const heroOutletDelayMs = useMemo<number | null>(() => {
    if (defaultOutletSpec.kind === 'direct' || defaultOutletSpec.kind === 'reject') return null
    const prof = defaultOutletProfile
    if (!prof) return null
    const targetNodeName =
      defaultOutletSpec.kind === 'profile_node'
        ? defaultOutletSpec.nodeName
        : prof.selectedNode || snapshot.defaultResolvedNode || ''
    if (targetNodeName) {
      const exact = prof.nodes.find((n) => n.name === targetNodeName || n.kernelName === targetNodeName)
      if (exact && typeof exact.delayMs === 'number' && exact.delayMs > 0) return exact.delayMs
    }
    const aliveDelays = prof.nodes
      .filter((n) => n.alive !== false && typeof n.delayMs === 'number' && n.delayMs > 0)
      .map((n) => n.delayMs as number)
    return aliveDelays.length ? Math.min(...aliveDelays) : null
  }, [defaultOutletSpec, defaultOutletProfile, snapshot.defaultResolvedNode])

  const totalRulesCount = snapshot.config.domainRules.length + snapshot.config.appRules.length

  const healthySlotCount = useMemo(
    () => slotAssignments.filter((s) => !s.fallbackUsed).length,
    [slotAssignments]
  )

  const healthyProfileCount = useMemo(
    () => profiles.filter((p) => p.severity === 'ok').length,
    [profiles]
  )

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
      // 已有缓存快照或静默刷新时绝不置 loading=true，避免展开弹簧飞行期重绘闪白骨架
      const showLoading = !silent && cachedRoutingSnapshot === null
      if (showLoading) setLoading(true)
      try {
        const data = await invokeHost<FlClashSnapshot>('flclash_get_snapshot')
        if (seq !== reqSeqRef.current) return
        cachedRoutingSnapshot = data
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
        if (showLoading && seq === reqSeqRef.current) setLoading(false)
        if (seq === reqSeqRef.current) setSnapshotSettled(true)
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
        cachedTrafficSnapshot = data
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
      setPeakDownloadBps(0)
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
    if (!active) return
    if (cachedRoutingSnapshot === null) {
      void refreshSnapshot(true)
      return
    }
    // 已有模块级快照缓存时延迟 280ms 静默刷新，完全错开展开弹簧飞行期
    const timer = window.setTimeout(() => {
      void refreshSnapshot(true)
    }, 280)
    return () => window.clearTimeout(timer)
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

  useEffect(() => {
    if (liveDownloadBps > 0) {
      setPeakDownloadBps((prev) => {
        const next = liveDownloadBps > prev ? liveDownloadBps : prev
        cachedPeakDownloadBps = next
        return next
      })
    }
  }, [liveDownloadBps])

  /** 统一收敛返回 FlClashMutationResult 的配置变更 IPC 模板。 */
  const runConfigMutation = useCallback(
    async (
      busyKey: string,
      command: string,
      args: Record<string, unknown>,
      errorPrefix: string,
      forceOkTone = false
    ): Promise<boolean> => {
      addBusyKey(busyKey)
      try {
        const res = await invokeHost<FlClashMutationResult>(command, args)
        setSnapshot((prev) => ({ ...prev, config: res.config }))
        setFeedback(res.message, forceOkTone ? 'ok' : res.needsFlclashReload ? 'warn' : 'ok')
        await refreshSnapshot(true)
        return true
      } catch (err) {
        setFeedback(`${errorPrefix}：${String(err)}`, 'err')
        return false
      } finally {
        removeBusyKey(busyKey)
      }
    },
    [addBusyKey, removeBusyKey, refreshSnapshot, setFeedback]
  )

  const quickAssignDomainByHost = useCallback(
    (
      domain: string,
      target: string,
      outlet?: RouteOutletSpec,
      includePresetExtras = true
    ) =>
      runConfigMutation(
        `dom:${domain}`,
        'flclash_quick_assign_domain',
        {
          domain,
          target: outlet ? outletToTargetMirror(outlet) : target,
          outlet: outlet ?? null,
          includePresetExtras
        },
        '切换域名出口失败'
      ),
    [runConfigMutation]
  )

  const quickAssignDomain = useCallback(
    (item: FlClashActiveDomain, target: string, outlet?: RouteOutletSpec) =>
      quickAssignDomainByHost(item.domain, target, outlet, true),
    [quickAssignDomainByHost]
  )

  const quickAssignApp = useCallback(
    (item: FlClashActiveApp, target: string, outlet?: RouteOutletSpec) =>
      runConfigMutation(
        `app:${item.processName}`,
        'flclash_quick_assign_app',
        {
          processName: item.processName,
          target: outlet ? outletToTargetMirror(outlet) : target,
          outlet: outlet ?? null
        },
        '切换应用出口失败'
      ),
    [runConfigMutation]
  )

  const setDefaultOutlet = useCallback(
    (outlet: RouteOutletSpec) =>
      runConfigMutation(
        'mode-switch',
        'flclash_set_default_outlet',
        { outlet },
        '切换默认出口失败'
      ),
    [runConfigMutation]
  )

  const switchRoutingMode = useCallback(
    async (nextMode: RoutingMode, nextPrimary?: string | null) => {
      const targetPrimary = (nextPrimary ?? effectivePrimaryGroup).trim() || null
      if (nextMode === 'single' && !targetPrimary && profiles.length === 0) {
        setFeedback('请先选择可用订阅', 'warn')
        return
      }
      await runConfigMutation(
        'mode-switch',
        'flclash_set_routing_mode',
        { mode: nextMode, primaryGroup: targetPrimary },
        '切换模式失败'
      )
    },
    [effectivePrimaryGroup, profiles.length, runConfigMutation, setFeedback]
  )

  const toggleProfileMuted = useCallback(
    (params: { profileId?: string | null; targetName?: string | null; muted: boolean }) =>
      runConfigMutation(
        `mute:${params.profileId || params.targetName || ''}`,
        'flclash_set_profile_muted',
        {
          profileId: params.profileId ?? null,
          targetName: params.targetName ?? null,
          muted: params.muted
        },
        '设置免打扰失败',
        true
      ),
    [runConfigMutation]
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
    (
      params: { fromProfileId?: string; fromNodeName?: string; fromTarget?: string },
      toOutlet: RouteOutletSpec
    ) =>
      runConfigMutation(
        'migrate',
        'flclash_migrate_outlet',
        {
          fromProfileId: params.fromProfileId ?? null,
          fromNodeName: params.fromNodeName ?? null,
          fromTarget: params.fromTarget ?? null,
          toOutlet
        },
        '迁移规则失败'
      ),
    [runConfigMutation]
  )

  const migrateTargetRules = useCallback(
    (fromTarget: string, toTarget: string) =>
      runConfigMutation(
        'migrate',
        'flclash_migrate_target',
        {
          fromTargets: [fromTarget],
          toTarget,
          switchToSingle: routingMode === 'single' && fromTarget === effectivePrimaryGroup
        },
        '迁移规则失败'
      ),
    [runConfigMutation, routingMode, effectivePrimaryGroup]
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

  const testProfileDelay = useCallback(
    async (profileId?: string | null): Promise<RoutingFeedback> => {
      const key = profileId ? `delay:${profileId}` : 'delay:all'
      addBusyKey(key)
      try {
        const res = await invokeHost<ProfileDelayTestResult>('flclash_test_profile_delay', {
          profileId: profileId ?? null
        })
        const nextFeedback: RoutingFeedback = {
          text: res.message,
          tone: res.aliveCount > 0 ? 'ok' : 'warn'
        }
        setFeedback(nextFeedback.text, nextFeedback.tone)
        await refreshSnapshot(true)
        return nextFeedback
      } catch (err) {
        const nextFeedback: RoutingFeedback = { text: String(err), tone: 'warn' }
        setFeedback(nextFeedback.text, nextFeedback.tone)
        return nextFeedback
      } finally {
        removeBusyKey(key)
      }
    },
    [addBusyKey, removeBusyKey, refreshSnapshot, setFeedback]
  )

  const updateProfileSubscription = useCallback(
    async (profileId?: string | null): Promise<RoutingFeedback> => {
      const key = profileId ? `update:${profileId}` : 'update:all'
      addBusyKey(key)
      try {
        const res = await invokeHost<ProfileSubscriptionUpdateResult>(
          'flclash_update_profile_subscription',
          { profileId: profileId ?? null }
        )
        const tone: RoutingFeedback['tone'] =
          res.failedCount > 0 ? (res.updatedCount > 0 ? 'warn' : 'err') : 'ok'
        const nextFeedback: RoutingFeedback = { text: res.message, tone }
        setFeedback(nextFeedback.text, nextFeedback.tone)
        await refreshSnapshot(true)
        return nextFeedback
      } catch (err) {
        const nextFeedback: RoutingFeedback = { text: String(err), tone: 'err' }
        setFeedback(nextFeedback.text, nextFeedback.tone)
        return nextFeedback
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
    } finally {
      setScriptBusy(false)
    }
  }, [])

  const openScriptDrawer = useCallback(async () => {
    setDomainFormOpen(false)
    setAppFormOpen(false)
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
    setAppFormOpen(false)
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
    setAppFormOpen(false)
    setDomainFormOpen(true)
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
    (rule: FlClashDomainRule): Promise<boolean> =>
      runConfigMutation(
        `save-dom:${rule.id || rule.pattern}`,
        'flclash_upsert_domain_rule',
        { rule },
        '保存域名规则失败'
      ),
    [runConfigMutation]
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
    (rule: FlClashDomainRule) =>
      runConfigMutation(
        `del-dom:${rule.id}`,
        'flclash_delete_domain_rule',
        { id: rule.id },
        '删除域名规则失败',
        true
      ),
    [runConfigMutation]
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
    setDomainFormOpen(false)
    setAppFormOpen(true)
  }, [defaultTargetName, profiles.length])

  const editAppRule = useCallback((rule: FlClashAppRule) => {
    const outlet = resolveRuleOutlet(rule)
    setAppDraft({
      id: rule.id,
      label: rule.label,
      processName: rule.processName,
      target: rule.target,
      outlet,
      enabled: rule.enabled
    })
    setDomainFormOpen(false)
    setAppFormOpen(true)
  }, [])

  const saveAppRule = useCallback(
    (rule: FlClashAppRule): Promise<boolean> =>
      runConfigMutation(
        `save-app:${rule.id || rule.processName}`,
        'flclash_upsert_app_rule',
        { rule },
        '保存应用规则失败'
      ),
    [runConfigMutation]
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
    (rule: FlClashAppRule) =>
      runConfigMutation(
        `del-app:${rule.id}`,
        'flclash_delete_app_rule',
        { id: rule.id },
        '删除应用规则失败',
        true
      ),
    [runConfigMutation]
  )

  const refreshing = loading || busyKeys.has('refresh-all')

  return {
    motionReduced,
    topTab,
    setTopTab,
    quickSection,
    setQuickSection,
    rulesKind,
    setRulesKind,
    snapshot,
    traffic,
    trafficDim,
    setTrafficDim,
    loading,
    snapshotSettled,
    refreshing,
    statusPopoverOpen,
    setStatusPopoverOpen,
    busyKeys,
    hasBusyPrefix,
    scrollRef,
    feedback,
    scriptDrawerOpen,
    setScriptDrawerOpen,
    scriptPreview,
    scriptBusy,
    scriptError,
    pickerState,
    setPickerState,
    ruleQuery,
    setRuleQuery,
    domainFormOpen,
    setDomainFormOpen,
    domainDraft,
    setDomainDraft,
    appFormOpen,
    setAppFormOpen,
    appDraft,
    setAppDraft,
    browserSites,
    otherApps,
    profiles,
    slotAssignments,
    slotCapacity,
    health,
    statusPill,
    selectableSubscriptions,
    routingMode,
    effectivePrimaryGroup,
    primarySelectOptions,
    validGroupNames,
    targetSelectOptions,
    quickTargets,
    defaultOutletSpec,
    defaultQuotaText,
    heroOutletLabel,
    heroOutletDelayMs,
    totalRulesCount,
    healthySlotCount,
    healthyProfileCount,
    topTabs,
    domainOverlaps,
    filteredDomainRules,
    filteredAppRules,
    selectableActiveProcesses,
    liveActiveDownloads,
    liveDownloadBps,
    peakDownloadBps,
    refreshSnapshot,
    refreshAll,
    toggleTrafficRecording,
    resetTrafficStats,
    exportTrafficReport,
    quickAssignDomainByHost,
    quickAssignDomain,
    quickAssignApp,
    setDefaultOutlet,
    switchRoutingMode,
    toggleProfileMuted,
    openHubConfigDir,
    copyHubConfigYaml,
    migrateOutletRules,
    migrateTargetRules,
    installUniversalScript,
    copyUniversalScript,
    reloadAllProviders,
    clearRequestErrors,
    testCurrentGroupDelay,
    testProfileDelay,
    updateProfileSubscription,
    loadScriptPreview,
    openScriptDrawer,
    applyScriptHook,
    restoreScriptBackup,
    openOutletPicker,
    openNewDomainForm,
    editDomainRule,
    applyPresetToDraft,
    saveDomainRule,
    submitDomainForm,
    removeDomainRule,
    openNewAppForm,
    editAppRule,
    saveAppRule,
    submitAppForm,
    removeAppRule
  }
}
