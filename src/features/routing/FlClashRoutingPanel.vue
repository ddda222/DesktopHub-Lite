<script setup lang="ts">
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
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue'
import Icon from '@/components/Icon.vue'
import MotionSwitch from '@/components/MotionSwitch.vue'
import ThemedSelect, { type SelectOption } from '@/components/ThemedSelect.vue'
import { invokeHost, isDesktop } from '@/lib/desktop/desktop'
import { setIslandPageStatus } from '@/features/island/pageStatus'
import {
  createBrowserMockFlClashSnapshot,
  createBrowserMockScriptPreview,
  formatTargetLabel,
  type FlClashActiveApp,
  type FlClashActiveDomain,
  type FlClashAppRule,
  type FlClashDomainRule,
  type FlClashMutationResult,
  type FlClashSnapshot,
  type ScriptApplyResult,
  type ScriptImportPreview,
  type SitePreset
} from './types'

const props = withDefaults(defineProps<{
  active?: boolean
}>(), {
  active: true
})

type RoutingSubTab = 'quick' | 'domains' | 'apps'

const subTab = ref<RoutingSubTab>('quick')
const snapshot = ref<FlClashSnapshot>(createBrowserMockFlClashSnapshot())
const loading = ref(false)
const busyKey = ref('')
const feedback = ref<{ text: string; tone: 'ok' | 'warn' | 'err' } | null>(null)
let feedbackTimer: ReturnType<typeof setTimeout> | null = null

/** 快捷切换「其他应用」当前展开子域名摘要的进程名（默认全部收起，不干扰主视线）。 */
const expandedAppName = ref<string | null>(null)

// 脚本导入与挂载内联抽屉
const scriptDrawerOpen = ref(false)
const scriptPreview = ref<ScriptImportPreview | null>(null)
const scriptBusy = ref(false)

// 域名规则筛选与新增/编辑表单
const domainQuery = ref('')
const domainFormOpen = ref(false)
const expandedDomainId = ref<string | null>(null)
const domainDraft = ref<{
  id: string
  label: string
  pattern: string
  matchType: 'DOMAIN-SUFFIX' | 'DOMAIN'
  extraText: string
  target: string
  enabled: boolean
}>({
  id: '',
  label: '',
  pattern: '',
  matchType: 'DOMAIN-SUFFIX',
  extraText: '',
  target: 'DIRECT',
  enabled: true
})

// 应用规则筛选与新增表单
const appQuery = ref('')
const appFormOpen = ref(false)
const appDraft = ref<{
  id: string
  label: string
  processName: string
  target: string
  enabled: boolean
}>({
  id: '',
  label: '',
  processName: '',
  target: 'DIRECT',
  enabled: true
})

function setFeedback(text: string, tone: 'ok' | 'warn' | 'err' = 'ok'): void {
  if (feedbackTimer) {
    clearTimeout(feedbackTimer)
    feedbackTimer = null
  }
  feedback.value = { text, tone }
  feedbackTimer = setTimeout(() => {
    feedback.value = null
    feedbackTimer = null
  }, 4200)
}

const browserSites = computed(() => snapshot.value.browserSites ?? snapshot.value.activeDomains ?? [])
const otherApps = computed(() => snapshot.value.otherApps ?? snapshot.value.activeApps.filter(a => !a.isBrowser))

const subTabs = computed<{ value: RoutingSubTab; label: string; count: string }[]>(() => [
  { value: 'quick', label: '快捷切换', count: '' },
  {
    value: 'domains',
    label: '域名规则',
    count: snapshot.value.config.domainRules.length ? String(snapshot.value.config.domainRules.length) : ''
  },
  {
    value: 'apps',
    label: '应用规则',
    count: snapshot.value.config.appRules.length ? String(snapshot.value.config.appRules.length) : ''
  }
])

const matchTypeOptions: readonly SelectOption[] = [
  { value: 'DOMAIN-SUFFIX', label: '域名后缀' },
  { value: 'DOMAIN', label: '精确域名' }
]

/** 全部可选出口策略组（下拉选项）。 */
const targetSelectOptions = computed<SelectOption[]>(() =>
  snapshot.value.proxyGroups.map(g => ({
    value: g.name,
    label: g.isBuiltin ? formatTargetLabel(g.name) : g.name
  }))
)

/** 每行直接平铺展示的最多 3 个最常用直达出口按钮（优先前 2 个自定义策略组 + 直连；其余收进右侧「更多」下拉）。 */
const quickTargets = computed(() => {
  const groups = snapshot.value.proxyGroups
  const custom = groups.filter(g => !g.isBuiltin && g.isPreferred)
  const direct = groups.find(g => g.name === 'DIRECT')
  const picked = [...custom.slice(0, 2)]
  if (direct) picked.push(direct)
  if (picked.length < 3) {
    for (const g of groups) {
      if (picked.length >= 3) break
      if (!picked.some(p => p.name === g.name)) picked.push(g)
    }
  }
  return picked.slice(0, 3)
})

const extraTargets = computed<SelectOption[]>(() => {
  const quickNames = new Set(quickTargets.value.map(g => g.name))
  return snapshot.value.proxyGroups
    .filter(g => !quickNames.has(g.name))
    .map(g => ({ value: g.name, label: formatTargetLabel(g.name) }))
})

const defaultTargetName = computed(() => quickTargets.value[0]?.name || 'DIRECT')

const statusTone = computed<'ok' | 'warn' | 'err'>(() => {
  if (!snapshot.value.connected) return 'err'
  if (!snapshot.value.hookMounted || !snapshot.value.ruleServerRunning) return 'warn'
  return 'ok'
})

const statusHeadline = computed(() => {
  if (!snapshot.value.connected) return '未连 FlClash'
  const ver = snapshot.value.mihomoVersion ? `Mihomo ${snapshot.value.mihomoVersion}` : 'FlClash 已连'
  if (!snapshot.value.hookMounted) return `${ver} · 规则源未挂载`
  return ver
})

const showMountBanner = computed(() => {
  if (scriptDrawerOpen.value) return false
  if (!snapshot.value.connected) return false
  return !snapshot.value.hookMounted
})

const filteredDomainRules = computed(() => {
  const q = domainQuery.value.trim().toLowerCase()
  const list = snapshot.value.config.domainRules
  if (!q) return list
  return list.filter(
    r =>
      r.pattern.toLowerCase().includes(q) ||
      r.label.toLowerCase().includes(q) ||
      r.target.toLowerCase().includes(q) ||
      r.extraDomains.some(d => d.toLowerCase().includes(q))
  )
})

const filteredAppRules = computed(() => {
  const q = appQuery.value.trim().toLowerCase()
  const list = snapshot.value.config.appRules
  if (!q) return list
  return list.filter(
    r =>
      r.processName.toLowerCase().includes(q) ||
      r.label.toLowerCase().includes(q) ||
      r.target.toLowerCase().includes(q)
  )
})

/** 供添加应用规则时一键点选的活跃进程列表（含浏览器进程，去重排除已建规则进程）。 */
const selectableActiveProcesses = computed(() => {
  const existing = new Set(snapshot.value.config.appRules.map(r => r.processName.toLowerCase()))
  return snapshot.value.activeApps.filter(a => !existing.has(a.processName.toLowerCase())).slice(0, 8)
})

watchEffect(() => {
  if (!snapshot.value.connected) {
    setIslandPageStatus('routing', '分流 · 未连 FlClash', '未连接')
  } else if (!snapshot.value.hookMounted) {
    setIslandPageStatus('routing', '分流 · 待挂载规则源', '待挂载')
  } else {
    const domCount = snapshot.value.config.domainRules.length
    const appCount = snapshot.value.config.appRules.length
    setIslandPageStatus('routing', `分流 · ${domCount} 网站 / ${appCount} 应用`, '已连接')
  }
})

function toggleAppDomains(processName: string): void {
  expandedAppName.value = expandedAppName.value === processName ? null : processName
}

function addSubDomainAsRule(domain: string, fallbackTarget: string): void {
  const preset = snapshot.value.presets.find(
    p => p.primaryDomain === domain || p.extraDomains.includes(domain)
  )
  domainDraft.value = {
    id: '',
    label: preset?.label ?? '',
    pattern: preset?.primaryDomain ?? domain,
    matchType: 'DOMAIN-SUFFIX',
    extraText: preset ? preset.extraDomains.join(', ') : '',
    target: snapshot.value.proxyGroups.some(g => g.name === fallbackTarget)
      ? fallbackTarget
      : defaultTargetName.value,
    enabled: true
  }
  subTab.value = 'domains'
  domainFormOpen.value = true
}

async function refreshSnapshot(silent = false): Promise<void> {
  if (!isDesktop) {
    if (!silent) setFeedback('浏览器预览模式（样例数据）', 'ok')
    return
  }
  loading.value = true
  try {
    const data = await invokeHost<FlClashSnapshot>('flclash_get_snapshot')
    snapshot.value = data
    if (!silent && data.error) {
      setFeedback(data.error, 'warn')
    }
  } catch (err) {
    setFeedback(`读取 FlClash 状态失败：${String(err)}`, 'err')
  } finally {
    loading.value = false
  }
}

async function quickAssignDomain(item: FlClashActiveDomain, target: string): Promise<void> {
  const key = `dom:${item.domain}`
  busyKey.value = key
  try {
    if (!isDesktop) {
      applyMockDomainTarget(item.domain, target, item.label, item.presetId)
      setFeedback(`已切至「${formatTargetLabel(target)}」并重连 ${item.connectionCount} 条连接`, 'ok')
      return
    }
    const res = await invokeHost<FlClashMutationResult>('flclash_quick_assign_domain', {
      domain: item.domain,
      target,
      includePresetExtras: true
    })
    snapshot.value.config = res.config
    setFeedback(res.message, res.needsFlclashReload ? 'warn' : 'ok')
    await refreshSnapshot(true)
  } catch (err) {
    setFeedback(`切换域名出口失败：${String(err)}`, 'err')
  } finally {
    busyKey.value = ''
  }
}

async function quickAssignApp(item: FlClashActiveApp, target: string): Promise<void> {
  const key = `app:${item.processName}`
  busyKey.value = key
  try {
    if (!isDesktop) {
      applyMockAppTarget(item.processName, target)
      setFeedback(`${item.processName} 已切至「${formatTargetLabel(target)}」并重连 ${item.connectionCount} 条连接`, 'ok')
      return
    }
    const res = await invokeHost<FlClashMutationResult>('flclash_quick_assign_app', {
      processName: item.processName,
      target
    })
    snapshot.value.config = res.config
    setFeedback(res.message, res.needsFlclashReload ? 'warn' : 'ok')
    await refreshSnapshot(true)
  } catch (err) {
    setFeedback(`切换应用出口失败：${String(err)}`, 'err')
  } finally {
    busyKey.value = ''
  }
}

function openNewDomainForm(): void {
  domainDraft.value = {
    id: '',
    label: '',
    pattern: '',
    matchType: 'DOMAIN-SUFFIX',
    extraText: '',
    target: defaultTargetName.value,
    enabled: true
  }
  domainFormOpen.value = true
}

function editDomainRule(rule: FlClashDomainRule): void {
  domainDraft.value = {
    id: rule.id,
    label: rule.label,
    pattern: rule.pattern,
    matchType: rule.matchType === 'DOMAIN' ? 'DOMAIN' : 'DOMAIN-SUFFIX',
    extraText: rule.extraDomains.join(', '),
    target: rule.target,
    enabled: rule.enabled
  }
  domainFormOpen.value = true
}

function applyPresetToDraft(preset: SitePreset): void {
  domainDraft.value.label = preset.label
  domainDraft.value.pattern = preset.primaryDomain
  domainDraft.value.matchType = 'DOMAIN-SUFFIX'
  domainDraft.value.extraText = preset.extraDomains.join(', ')
}

async function submitDomainForm(): Promise<void> {
  const pattern = domainDraft.value.pattern.trim()
  if (!pattern) {
    setFeedback('请输入主域名（如 x.com）', 'warn')
    return
  }
  const extraDomains = domainDraft.value.extraText
    .split(/[\n,，\s]+/)
    .map(s => s.trim())
    .filter(Boolean)

  const rule: FlClashDomainRule = {
    id: domainDraft.value.id,
    label: domainDraft.value.label.trim(),
    pattern,
    matchType: domainDraft.value.matchType,
    extraDomains,
    target: domainDraft.value.target,
    enabled: domainDraft.value.enabled
  }
  await saveDomainRule(rule)
  domainFormOpen.value = false
}

async function saveDomainRule(rule: FlClashDomainRule): Promise<void> {
  busyKey.value = `save-dom:${rule.id || rule.pattern}`
  try {
    if (!isDesktop) {
      const list = snapshot.value.config.domainRules.filter(r => r.id !== rule.id && r.pattern !== rule.pattern)
      const saved = { ...rule, id: rule.id || `dom-${Date.now()}` }
      snapshot.value.config.domainRules = [saved, ...list]
      setFeedback(`已保存 ${saved.pattern} -> 「${formatTargetLabel(saved.target)}」`, 'ok')
      return
    }
    const res = await invokeHost<FlClashMutationResult>('flclash_upsert_domain_rule', { rule })
    snapshot.value.config = res.config
    setFeedback(res.message, res.needsFlclashReload ? 'warn' : 'ok')
    await refreshSnapshot(true)
  } catch (err) {
    setFeedback(`保存域名规则失败：${String(err)}`, 'err')
  } finally {
    busyKey.value = ''
  }
}

async function removeDomainRule(rule: FlClashDomainRule): Promise<void> {
  busyKey.value = `del-dom:${rule.id}`
  try {
    if (!isDesktop) {
      snapshot.value.config.domainRules = snapshot.value.config.domainRules.filter(r => r.id !== rule.id)
      setFeedback(`已删除 ${rule.pattern}`, 'ok')
      return
    }
    const res = await invokeHost<FlClashMutationResult>('flclash_delete_domain_rule', { id: rule.id })
    snapshot.value.config = res.config
    setFeedback(res.message, 'ok')
    await refreshSnapshot(true)
  } catch (err) {
    setFeedback(`删除域名规则失败：${String(err)}`, 'err')
  } finally {
    busyKey.value = ''
  }
}

function openNewAppForm(): void {
  appDraft.value = {
    id: '',
    label: '',
    processName: '',
    target: defaultTargetName.value,
    enabled: true
  }
  appFormOpen.value = true
}

async function submitAppForm(): Promise<void> {
  const processName = appDraft.value.processName.trim()
  if (!processName) {
    setFeedback('请输入或点选进程名（如 msedge.exe）', 'warn')
    return
  }
  const rule: FlClashAppRule = {
    id: appDraft.value.id,
    label: appDraft.value.label.trim(),
    processName,
    target: appDraft.value.target,
    enabled: appDraft.value.enabled
  }
  await saveAppRule(rule)
  appFormOpen.value = false
}

async function saveAppRule(rule: FlClashAppRule): Promise<void> {
  busyKey.value = `save-app:${rule.id || rule.processName}`
  try {
    if (!isDesktop) {
      const list = snapshot.value.config.appRules.filter(
        r => r.id !== rule.id && r.processName.toLowerCase() !== rule.processName.toLowerCase()
      )
      const saved = { ...rule, id: rule.id || `app-${Date.now()}` }
      snapshot.value.config.appRules = [saved, ...list]
      setFeedback(`已保存 ${saved.processName} -> 「${formatTargetLabel(saved.target)}」`, 'ok')
      return
    }
    const res = await invokeHost<FlClashMutationResult>('flclash_upsert_app_rule', { rule })
    snapshot.value.config = res.config
    setFeedback(res.message, res.needsFlclashReload ? 'warn' : 'ok')
    await refreshSnapshot(true)
  } catch (err) {
    setFeedback(`保存应用规则失败：${String(err)}`, 'err')
  } finally {
    busyKey.value = ''
  }
}

async function removeAppRule(rule: FlClashAppRule): Promise<void> {
  busyKey.value = `del-app:${rule.id}`
  try {
    if (!isDesktop) {
      snapshot.value.config.appRules = snapshot.value.config.appRules.filter(r => r.id !== rule.id)
      setFeedback(`已删除 ${rule.processName}`, 'ok')
      return
    }
    const res = await invokeHost<FlClashMutationResult>('flclash_delete_app_rule', { id: rule.id })
    snapshot.value.config = res.config
    setFeedback(res.message, 'ok')
    await refreshSnapshot(true)
  } catch (err) {
    setFeedback(`删除应用规则失败：${String(err)}`, 'err')
  } finally {
    busyKey.value = ''
  }
}

async function openScriptDrawer(): Promise<void> {
  scriptDrawerOpen.value = !scriptDrawerOpen.value
  if (!scriptDrawerOpen.value) return
  scriptBusy.value = true
  try {
    if (!isDesktop) {
      scriptPreview.value = createBrowserMockScriptPreview()
      return
    }
    scriptPreview.value = await invokeHost<ScriptImportPreview>('flclash_preview_script_import')
  } catch (err) {
    scriptPreview.value = null
    setFeedback(`读取脚本失败：${String(err)}`, 'err')
  } finally {
    scriptBusy.value = false
  }
}

async function applyScriptHook(): Promise<void> {
  scriptBusy.value = true
  try {
    if (!isDesktop) {
      snapshot.value.scriptHasHook = true
      snapshot.value.backupExists = true
      snapshot.value.hookMounted = true
      scriptDrawerOpen.value = false
      setFeedback('预览模式：已模拟备份并写入动态规则钩子', 'ok')
      return
    }
    const res = await invokeHost<ScriptApplyResult>('flclash_apply_script_hook')
    setFeedback(res.message, res.needsFlclashReload ? 'warn' : 'ok')
    scriptDrawerOpen.value = false
    await refreshSnapshot(true)
  } catch (err) {
    setFeedback(`写入脚本钩子失败：${String(err)}`, 'err')
  } finally {
    scriptBusy.value = false
  }
}

async function restoreScriptBackup(): Promise<void> {
  scriptBusy.value = true
  try {
    if (!isDesktop) {
      setFeedback('预览模式：已模拟还原原脚本备份', 'ok')
      scriptDrawerOpen.value = false
      return
    }
    const msg = await invokeHost<string>('flclash_restore_script_backup')
    setFeedback(msg, 'ok')
    scriptDrawerOpen.value = false
    await refreshSnapshot(true)
  } catch (err) {
    setFeedback(`恢复脚本备份失败：${String(err)}`, 'err')
  } finally {
    scriptBusy.value = false
  }
}

async function reloadAllProviders(): Promise<void> {
  busyKey.value = 'reload-all'
  try {
    if (!isDesktop) {
      setFeedback('预览模式：已热重载全部规则集', 'ok')
      return
    }
    const msg = await invokeHost<string>('flclash_reload_all_providers')
    setFeedback(msg, 'ok')
    await refreshSnapshot(true)
  } catch (err) {
    setFeedback(String(err), 'warn')
  } finally {
    busyKey.value = ''
  }
}

function applyMockDomainTarget(domain: string, target: string, label: string, presetId?: string | null): void {
  for (const list of [snapshot.value.browserSites, snapshot.value.activeDomains]) {
    const hit = list.find(d => d.domain === domain)
    if (hit) {
      hit.currentTarget = target
      hit.configuredTarget = target
    }
  }
  const existing = snapshot.value.config.domainRules.find(r => r.pattern === domain)
  if (existing) {
    existing.target = target
    existing.enabled = true
  } else {
    const preset = presetId ? snapshot.value.presets.find(p => p.id === presetId) : undefined
    snapshot.value.config.domainRules.unshift({
      id: `dom-${domain}`,
      label: label || preset?.label || '',
      pattern: domain,
      matchType: 'DOMAIN-SUFFIX',
      extraDomains: preset ? [...preset.extraDomains] : [],
      target,
      enabled: true
    })
  }
}

function applyMockAppTarget(processName: string, target: string): void {
  for (const list of [snapshot.value.otherApps, snapshot.value.activeApps]) {
    const hit = list.find(a => a.processName.toLowerCase() === processName.toLowerCase())
    if (hit) {
      hit.currentTarget = target
      hit.configuredTarget = target
    }
  }
  const existing = snapshot.value.config.appRules.find(
    r => r.processName.toLowerCase() === processName.toLowerCase()
  )
  if (existing) {
    existing.target = target
    existing.enabled = true
  } else {
    snapshot.value.config.appRules.unshift({
      id: `app-${processName}`,
      label: '',
      processName,
      target,
      enabled: true
    })
  }
}

function onDomainExtraSelect(item: FlClashActiveDomain, val: string | number): void {
  const target = String(val || '').trim()
  if (target) void quickAssignDomain(item, target)
}

function onAppExtraSelect(item: FlClashActiveApp, val: string | number): void {
  const target = String(val || '').trim()
  if (target) void quickAssignApp(item, target)
}

onMounted(() => {
  if (props.active) void refreshSnapshot(true)
})

watch(
  () => props.active,
  active => {
    if (active) void refreshSnapshot(true)
  }
)

onBeforeUnmount(() => {
  if (feedbackTimer) {
    clearTimeout(feedbackTimer)
    feedbackTimer = null
  }
})
</script>

<template>
  <section class="routing-panel" aria-label="FlClash 分流管理">
    <!-- ==================== 固定吸顶区（不随列表滚动） ==================== -->
    <div class="routing-sticky-header">
      <header class="routing-head">
        <div class="routing-status">
          <span class="routing-dot" :class="`is-${statusTone}`" aria-hidden="true" />
          <span class="routing-status-text">{{ statusHeadline }}</span>
          <span v-if="snapshot.activeProfileLabel" class="routing-profile-chip">
            {{ snapshot.activeProfileLabel }}
          </span>
        </div>
        <div class="routing-head-actions">
          <button
            type="button"
            class="routing-icon-btn"
            :class="{ 'is-active': scriptDrawerOpen }"
            title="脚本导入与动态挂载"
            aria-label="脚本导入与动态挂载"
            @click="openScriptDrawer"
          >
            <Icon name="terminal" :size="13" :stroke="1.8" />
            <span class="routing-btn-label">脚本</span>
          </button>
          <button
            v-if="snapshot.connected && snapshot.hookMounted"
            type="button"
            class="routing-icon-btn"
            :disabled="busyKey === 'reload-all'"
            title="热重载全部规则集"
            aria-label="热重载全部规则集"
            @click="reloadAllProviders"
          >
            <Icon name="swap" :size="13" :stroke="1.8" />
          </button>
          <button
            type="button"
            class="routing-icon-btn"
            :disabled="loading"
            title="刷新活跃连接"
            aria-label="刷新活跃连接"
            @click="refreshSnapshot(false)"
          >
            <Icon name="refresh" :size="13" :stroke="1.8" />
          </button>
        </div>
      </header>

      <!-- 面板内紧凑操作反馈行（严禁弹出遮挡灵动岛的悬浮 Toast） -->
      <div v-if="feedback" class="routing-feedback" :class="`is-${feedback.tone}`" role="status">
        <span class="routing-feedback-text">{{ feedback.text }}</span>
      </div>

      <!-- 未挂载动态规则源时的紧凑引导条 -->
      <div v-if="showMountBanner" class="routing-banner">
        <span class="routing-banner-text">
          {{
            snapshot.scriptHasHook
              ? '钩子已写入，请在 FlClash 切一下配置或点刷新激活规则源'
              : 'FlClash 尚未挂载动态规则源，一键导入原脚本即可生效'
          }}
        </span>
        <button
          v-if="!snapshot.scriptHasHook"
          type="button"
          class="routing-cta-btn"
          @click="openScriptDrawer"
        >
          导入并挂载
        </button>
        <button
          v-else
          type="button"
          class="routing-ghost-btn"
          @click="refreshSnapshot(false)"
        >
          重新检测
        </button>
      </div>

      <!-- 脚本导入 / 挂载 / 备份还原内联抽屉 -->
      <div v-if="scriptDrawerOpen" class="routing-card routing-script-drawer">
        <div class="routing-card-head">
          <span class="routing-card-title">FlClash 脚本挂载与规则导入</span>
          <button type="button" class="routing-ghost-btn" @click="scriptDrawerOpen = false">关闭</button>
        </div>

        <p v-if="scriptBusy && !scriptPreview" class="routing-muted">正在只读解析当前激活脚本…</p>
        <template v-else-if="scriptPreview">
          <div class="routing-meta-row">
            <span>解析结果：{{ scriptPreview.domainRules.length }} 条域名规则 · {{ scriptPreview.appRules.length }} 条应用规则</span>
            <span v-if="scriptPreview.backupExists" class="routing-chip">已存在 .dhl.bak 备份</span>
          </div>

          <div v-if="scriptPreview.corrections.length" class="routing-correction-box">
            <div
              v-for="item in scriptPreview.corrections"
              :key="item.original"
              class="routing-correction-item"
            >
              <span class="routing-correction-tag">自动纠偏</span>
              <span class="routing-correction-text">
                <code>{{ item.original }}</code> → <code>{{ item.corrected }}</code>
              </span>
            </div>
          </div>

          <div class="routing-drawer-actions">
            <button
              type="button"
              class="routing-cta-btn"
              :disabled="scriptBusy"
              @click="applyScriptHook"
            >
              {{ scriptPreview.alreadyHooked ? '重新同步钩子与规则' : '一键导入并写入脚本' }}
            </button>
            <button
              v-if="scriptPreview.backupExists"
              type="button"
              class="routing-ghost-btn"
              :disabled="scriptBusy"
              @click="restoreScriptBackup"
            >
              还原 .dhl.bak 备份
            </button>
          </div>
        </template>
        <p v-else class="routing-muted">未检测到当前激活配置绑定的 FlClash JS 脚本。</p>
      </div>

      <!-- 视图文字标签（始终吸顶固定，扁平下划线 tabs） -->
      <div class="routing-tabs-row">
        <div class="routing-tabs" role="tablist" aria-label="分流视图">
          <button
            v-for="tab in subTabs"
            :key="tab.value"
            type="button"
            role="tab"
            class="routing-tab"
            :class="{ 'is-on': subTab === tab.value }"
            :data-tab="tab.value"
            :aria-selected="subTab === tab.value"
            @click="subTab = tab.value"
          >
            <span class="routing-tab-label">{{ tab.label }}</span>
            <span v-if="tab.count" class="routing-tab-count">{{ tab.count }}</span>
          </button>
        </div>
      </div>

      <!-- 规则页固定搜索与添加工具栏（吸顶不滚） -->
      <div v-if="subTab === 'domains'" class="routing-toolbar">
        <div class="routing-search-box">
          <Icon name="search" :size="13" />
          <input
            v-model="domainQuery"
            type="search"
            class="routing-search-input"
            placeholder="筛选站点、域名或出口…"
            aria-label="筛选域名规则"
          />
        </div>
        <button type="button" class="routing-cta-btn" @click="openNewDomainForm">
          <Icon name="plus" :size="13" />
          <span>添加域名</span>
        </button>
      </div>

      <div v-else-if="subTab === 'apps'" class="routing-toolbar">
        <div class="routing-search-box">
          <Icon name="search" :size="13" />
          <input
            v-model="appQuery"
            type="search"
            class="routing-search-input"
            placeholder="筛选进程名或出口…"
            aria-label="筛选应用规则"
          />
        </div>
        <button type="button" class="routing-cta-btn" @click="openNewAppForm">
          <Icon name="plus" :size="13" />
          <span>添加应用</span>
        </button>
      </div>
    </div>

    <!-- ==================== 唯一内部滚动区（仅列表滚、无双滚动条） ==================== -->
    <div class="routing-scroll-area">
      <!-- ==================== 视图 1：快捷切换（浏览器网站 + 其他应用） ==================== -->
      <div v-if="subTab === 'quick'" class="routing-view">
        <!-- 区块 1：浏览器网站 -->
        <div class="routing-group" data-group="browser-sites">
          <div class="routing-group-head">
            <span class="routing-group-title">浏览器网站</span>
            <span class="routing-group-count">{{ browserSites.length }}</span>
          </div>

          <div v-if="browserSites.length" class="routing-list">
            <div
              v-for="item in browserSites"
              :key="item.domain"
              class="routing-row"
              :class="{ 'is-busy': busyKey === `dom:${item.domain}` }"
            >
              <div class="routing-row-top">
                <div class="routing-row-title-line">
                  <span class="routing-row-name">{{ item.label || item.domain }}</span>
                  <span v-if="item.label" class="routing-row-sub is-mono">{{ item.domain }}</span>
                  <span v-if="item.presetExtraCount > 0" class="routing-mini-badge">
                    +{{ item.presetExtraCount }} 关联
                  </span>
                </div>
                <div class="routing-row-meta">
                  <span>{{ item.connectionCount }} 连接</span>
                  <span v-if="item.processes.length">· {{ item.processes[0] }}</span>
                </div>
              </div>

              <div class="routing-row-bottom">
                <div class="routing-quick-targets">
                  <button
                    v-for="grp in quickTargets"
                    :key="grp.name"
                    type="button"
                    class="routing-target-btn"
                    :class="{
                      'is-selected': (item.configuredTarget || item.currentTarget) === grp.name,
                      'is-direct': grp.name === 'DIRECT',
                      'is-reject': grp.name === 'REJECT'
                    }"
                    :disabled="busyKey === `dom:${item.domain}`"
                    @click="quickAssignDomain(item, grp.name)"
                  >
                    {{ formatTargetLabel(grp.name) }}
                  </button>
                  <ThemedSelect
                    v-if="extraTargets.length"
                    :model-value="extraTargets.some(o => o.value === (item.configuredTarget || item.currentTarget)) ? (item.configuredTarget || item.currentTarget) : ''"
                    :options="extraTargets"
                    size="xs"
                    variant="ghost"
                    placeholder="更多"
                    :aria-label="`为 ${item.domain} 选择更多出口`"
                    @update:model-value="onDomainExtraSelect(item, $event)"
                  />
                </div>
                <span class="routing-current-tag">
                  当前 {{ formatTargetLabel(item.currentTarget) }}
                </span>
              </div>
            </div>
          </div>
          <p v-else class="routing-empty">当前浏览器暂无活跃外部网站</p>
        </div>

        <!-- 区块 2：其他应用（非浏览器进程一应用一行，子域名默认折叠） -->
        <div class="routing-group" data-group="other-apps">
          <div class="routing-group-head">
            <span class="routing-group-title">其他应用</span>
            <span class="routing-group-count">{{ otherApps.length }}</span>
          </div>

          <div v-if="otherApps.length" class="routing-list">
            <div
              v-for="item in otherApps"
              :key="item.processName"
              class="routing-row"
              :class="{ 'is-busy': busyKey === `app:${item.processName}` }"
            >
              <div class="routing-row-top">
                <div class="routing-row-title-line">
                  <button
                    v-if="item.domains.length"
                    type="button"
                    class="routing-fold-btn"
                    :class="{ 'is-open': expandedAppName === item.processName }"
                    :aria-expanded="expandedAppName === item.processName"
                    :aria-label="`展开或收起 ${item.processName} 连接的域名`"
                    @click="toggleAppDomains(item.processName)"
                  >
                    <Icon name="chevron-right" :size="12" />
                  </button>
                  <span class="routing-row-name is-mono">{{ item.processName }}</span>
                  <span v-if="item.isRecentForeground" class="routing-mini-badge is-accent">当前</span>
                  <span v-if="item.domains.length" class="routing-mini-badge">
                    {{ item.domains.length }} 域名
                  </span>
                </div>
                <div class="routing-row-meta">
                  <span>{{ item.connectionCount > 0 ? `${item.connectionCount} 连接` : '最近前台' }}</span>
                </div>
              </div>

              <div class="routing-row-bottom">
                <div class="routing-quick-targets">
                  <button
                    v-for="grp in quickTargets"
                    :key="grp.name"
                    type="button"
                    class="routing-target-btn"
                    :class="{
                      'is-selected': (item.configuredTarget || item.currentTarget) === grp.name,
                      'is-direct': grp.name === 'DIRECT',
                      'is-reject': grp.name === 'REJECT'
                    }"
                    :disabled="busyKey === `app:${item.processName}`"
                    @click="quickAssignApp(item, grp.name)"
                  >
                    {{ formatTargetLabel(grp.name) }}
                  </button>
                  <ThemedSelect
                    v-if="extraTargets.length"
                    :model-value="extraTargets.some(o => o.value === (item.configuredTarget || item.currentTarget)) ? (item.configuredTarget || item.currentTarget) : ''"
                    :options="extraTargets"
                    size="xs"
                    variant="ghost"
                    placeholder="更多"
                    :aria-label="`为 ${item.processName} 选择更多出口`"
                    @update:model-value="onAppExtraSelect(item, $event)"
                  />
                </div>
                <span class="routing-current-tag">
                  当前 {{ formatTargetLabel(item.currentTarget) }}
                </span>
              </div>

              <!-- 默认折叠的应用子域名摘要：仅在用户主动点开时展示 -->
              <div
                v-if="expandedAppName === item.processName && item.domains.length"
                class="routing-app-domains"
              >
                <div
                  v-for="sub in item.domains"
                  :key="sub.domain"
                  class="routing-app-domain-item"
                >
                  <span class="routing-app-domain-host is-mono">{{ sub.domain }}</span>
                  <span class="routing-app-domain-meta">
                    {{ sub.connectionCount }} · {{ formatTargetLabel(sub.currentTarget) }}
                  </span>
                  <button
                    type="button"
                    class="routing-sub-add-btn"
                    @click="addSubDomainAsRule(sub.domain, sub.currentTarget)"
                  >
                    + 域名规则
                  </button>
                </div>
              </div>
            </div>
          </div>
          <p v-else class="routing-empty">当前暂无活跃后台或前台应用连接</p>
        </div>
      </div>

      <!-- ==================== 视图 2：域名规则管理 ==================== -->
      <div v-else-if="subTab === 'domains'" class="routing-view">
        <form v-if="domainFormOpen" class="routing-card routing-form" @submit.prevent="submitDomainForm">
          <div class="routing-preset-strip">
            <button
              v-for="preset in snapshot.presets"
              :key="preset.id"
              type="button"
              class="routing-preset-chip"
              @click="applyPresetToDraft(preset)"
            >
              {{ preset.label }}
            </button>
          </div>

          <div class="routing-form-grid">
            <input
              v-model="domainDraft.pattern"
              type="text"
              class="routing-input"
              placeholder="主域名，如 x.com"
              aria-label="主域名"
              required
            />
            <input
              v-model="domainDraft.label"
              type="text"
              class="routing-input"
              placeholder="站点名称（可选）"
              aria-label="站点名称"
            />
          </div>

          <div class="routing-form-grid">
            <ThemedSelect
              :model-value="domainDraft.matchType"
              :options="matchTypeOptions"
              size="sm"
              aria-label="匹配类型"
              @update:model-value="domainDraft.matchType = String($event) === 'DOMAIN' ? 'DOMAIN' : 'DOMAIN-SUFFIX'"
            />
            <ThemedSelect
              :model-value="domainDraft.target"
              :options="targetSelectOptions"
              size="sm"
              aria-label="目标出口"
              @update:model-value="domainDraft.target = String($event)"
            />
          </div>

          <input
            v-model="domainDraft.extraText"
            type="text"
            class="routing-input"
            placeholder="关联域名（逗号分隔，如 twitter.com, t.co, twimg.com）"
            aria-label="关联域名列表"
          />

          <div class="routing-drawer-actions">
            <button type="submit" class="routing-cta-btn">保存并生效</button>
            <button type="button" class="routing-ghost-btn" @click="domainFormOpen = false">取消</button>
          </div>
        </form>

        <div v-if="filteredDomainRules.length" class="routing-list">
          <div
            v-for="rule in filteredDomainRules"
            :key="rule.id"
            class="routing-rule-item"
            :class="{ 'is-disabled': !rule.enabled }"
          >
            <div class="routing-rule-top">
              <button
                type="button"
                class="routing-rule-info"
                @click="expandedDomainId = expandedDomainId === rule.id ? null : rule.id"
              >
                <div class="routing-row-title-line">
                  <span class="routing-row-name">{{ rule.label || rule.pattern }}</span>
                  <span class="routing-mini-badge">{{ rule.matchType === 'DOMAIN' ? '精确' : '后缀' }}</span>
                  <span v-if="rule.extraDomains.length" class="routing-mini-badge">
                    +{{ rule.extraDomains.length }} 关联
                  </span>
                </div>
                <div v-if="rule.label" class="routing-rule-subline is-mono">{{ rule.pattern }}</div>
              </button>

              <div class="routing-rule-controls">
                <ThemedSelect
                  :model-value="rule.target"
                  :options="targetSelectOptions"
                  size="xs"
                  :aria-label="`修改 ${rule.pattern} 的出口`"
                  @update:model-value="saveDomainRule({ ...rule, target: String($event) })"
                />
                <MotionSwitch
                  :checked="rule.enabled"
                  size="compact"
                  :label="`启停 ${rule.pattern}`"
                  @toggle="saveDomainRule({ ...rule, enabled: !rule.enabled })"
                />
                <button
                  type="button"
                  class="routing-icon-btn"
                  title="编辑规则"
                  :aria-label="`编辑 ${rule.pattern}`"
                  @click="editDomainRule(rule)"
                >
                  <Icon name="edit" :size="12" />
                </button>
                <button
                  type="button"
                  class="routing-icon-btn is-danger"
                  title="删除规则"
                  :aria-label="`删除 ${rule.pattern}`"
                  @click="removeDomainRule(rule)"
                >
                  <Icon name="trash" :size="12" />
                </button>
              </div>
            </div>

            <div v-if="expandedDomainId === rule.id && rule.extraDomains.length" class="routing-extra-domains">
              <span v-for="extra in rule.extraDomains" :key="extra" class="routing-domain-pill">
                {{ extra }}
              </span>
            </div>
          </div>
        </div>
        <p v-else class="routing-empty">暂无域名规则，点击右上角「添加域名」或从脚本导入</p>
      </div>

      <!-- ==================== 视图 3：应用规则管理 ==================== -->
      <div v-else class="routing-view">
        <form v-if="appFormOpen" class="routing-card routing-form" @submit.prevent="submitAppForm">
          <div v-if="selectableActiveProcesses.length" class="routing-preset-strip">
            <button
              v-for="proc in selectableActiveProcesses"
              :key="proc.processName"
              type="button"
              class="routing-preset-chip is-mono"
              @click="appDraft.processName = proc.processName"
            >
              {{ proc.processName }}
            </button>
          </div>

          <div class="routing-form-grid">
            <input
              v-model="appDraft.processName"
              type="text"
              class="routing-input is-mono"
              placeholder="进程名，如 msedge.exe"
              aria-label="进程名"
              required
            />
            <ThemedSelect
              :model-value="appDraft.target"
              :options="targetSelectOptions"
              size="sm"
              aria-label="目标出口"
              @update:model-value="appDraft.target = String($event)"
            />
          </div>

          <input
            v-model="appDraft.label"
            type="text"
            class="routing-input"
            placeholder="备注名称（可选，如 Edge 浏览器）"
            aria-label="应用备注"
          />

          <div class="routing-drawer-actions">
            <button type="submit" class="routing-cta-btn">保存并生效</button>
            <button type="button" class="routing-ghost-btn" @click="appFormOpen = false">取消</button>
          </div>
        </form>

        <div v-if="filteredAppRules.length" class="routing-list">
          <div
            v-for="rule in filteredAppRules"
            :key="rule.id"
            class="routing-rule-item"
            :class="{ 'is-disabled': !rule.enabled }"
          >
            <div class="routing-rule-top">
              <div class="routing-rule-info is-static">
                <div class="routing-row-title-line">
                  <span class="routing-row-name is-mono">{{ rule.processName }}</span>
                  <span v-if="rule.label" class="routing-row-sub">{{ rule.label }}</span>
                </div>
              </div>

              <div class="routing-rule-controls">
                <ThemedSelect
                  :model-value="rule.target"
                  :options="targetSelectOptions"
                  size="xs"
                  :aria-label="`修改 ${rule.processName} 的出口`"
                  @update:model-value="saveAppRule({ ...rule, target: String($event) })"
                />
                <MotionSwitch
                  :checked="rule.enabled"
                  size="compact"
                  :label="`启停 ${rule.processName}`"
                  @toggle="saveAppRule({ ...rule, enabled: !rule.enabled })"
                />
                <button
                  type="button"
                  class="routing-icon-btn is-danger"
                  title="删除规则"
                  :aria-label="`删除 ${rule.processName}`"
                  @click="removeAppRule(rule)"
                >
                  <Icon name="trash" :size="12" />
                </button>
              </div>
            </div>
          </div>
        </div>
        <p v-else class="routing-empty">暂无应用进程规则，点击右上角「添加应用」或从脚本导入</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.routing-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  min-height: 0;
  height: 100%;
  overflow: hidden;
  color: var(--text);
}

/* 顶部状态栏、反馈条、分段条与搜索工具栏全程固定吸顶不滚 */
.routing-sticky-header {
  display: flex;
  flex-direction: column;
  gap: 7px;
  flex: none;
  flex-shrink: 0;
  min-width: 0;
}

/* 面板内唯一内部滚动区 */
.routing-scroll-area {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding-right: 2px;
  scrollbar-width: thin;
}

.routing-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  flex-shrink: 0;
}

.routing-status {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.routing-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--text-3);
}
.routing-dot.is-ok { background: var(--success); }
.routing-dot.is-warn { background: var(--warning); }
.routing-dot.is-err { background: var(--danger); }

.routing-status-text {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.routing-profile-chip {
  flex: none;
  max-width: 112px;
  padding: 2px 6px;
  border-radius: var(--r-chip, 6px);
  background: var(--fill-1);
  border: 1px solid var(--line);
  color: var(--text-2);
  font-size: 11px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.routing-head-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.routing-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 24px;
  height: 24px;
  padding: 0 6px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: 11px;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease);
}
.routing-icon-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
  border-color: var(--line-strong);
}
.routing-icon-btn.is-active {
  background: var(--accent-weak);
  color: var(--accent-ink, var(--accent));
  border-color: var(--accent);
}
.routing-icon-btn.is-danger:hover:not(:disabled) {
  color: var(--danger);
  border-color: var(--danger);
}
.routing-icon-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.routing-btn-label {
  font-size: 11px;
  line-height: 1;
}

.routing-feedback {
  display: flex;
  align-items: center;
  padding: 5px 9px;
  border-radius: var(--r-tile, 8px);
  font-size: 11px;
  line-height: 1.35;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text);
}
.routing-feedback.is-ok {
  background: var(--success-weak);
  border-color: var(--success);
}
.routing-feedback.is-warn {
  background: var(--warning-weak);
  border-color: var(--warning);
}
.routing-feedback.is-err {
  border-color: var(--danger);
  color: var(--danger);
}

.routing-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  border-radius: var(--r-tile, 8px);
  background: var(--warning-weak);
  border: 1px solid var(--warning);
}

.routing-banner-text {
  font-size: 11px;
  color: var(--text);
  line-height: 1.35;
  min-width: 0;
}

.routing-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 9px 10px;
  border-radius: var(--r-card, 10px);
  background: var(--surface-2);
  border: 1px solid var(--line);
}

.routing-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.routing-card-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}

.routing-meta-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
  color: var(--text-2);
}

.routing-chip {
  padding: 1px 6px;
  border-radius: var(--r-chip, 6px);
  background: var(--accent-weak);
  color: var(--accent-ink, var(--accent));
  font-size: 11px;
}

.routing-correction-box {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 8px;
  border-radius: var(--r-chip, 6px);
  background: var(--warning-weak);
  border: 1px solid var(--warning);
}

.routing-correction-item {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
  color: var(--text);
}

.routing-correction-tag {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--surface);
  color: var(--text);
  font-weight: 600;
  font-size: 10px;
}

.routing-correction-text code {
  font-family: var(--font-mono);
  font-size: 11px;
}

.routing-drawer-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.routing-cta-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 24px;
  padding: 0 10px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--accent);
  background: var(--accent);
  color: var(--accent-text);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: opacity var(--dur-fast) var(--ease);
}
.routing-cta-btn:hover:not(:disabled) {
  opacity: 0.92;
}
.routing-cta-btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.routing-ghost-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 24px;
  padding: 0 8px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-2);
  font-size: 11px;
  white-space: nowrap;
  cursor: pointer;
}
.routing-ghost-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.routing-tabs-row {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.routing-view {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding-bottom: 4px;
}

.routing-group {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.routing-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 2px;
}

.routing-group-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-2);
}

.routing-group-count {
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.routing-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.routing-row {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  padding: 8px 10px;
  border-radius: var(--r-tile, 8px);
  background: var(--surface-2);
  border: 1px solid var(--line);
  min-width: 0;
  transition: border-color var(--dur-fast) var(--ease);
}
.routing-row:hover {
  border-color: var(--line-strong);
}
.routing-row.is-busy {
  opacity: 0.7;
}

.routing-row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.routing-row-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.routing-row-title-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1;
}

.routing-fold-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  flex: none;
  transition: transform var(--dur-fast) var(--ease), background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.routing-fold-btn:hover {
  background: var(--hover);
  color: var(--text);
}
.routing-fold-btn.is-open {
  transform: rotate(90deg);
  color: var(--accent-ink, var(--accent));
}

.routing-row-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
  flex-shrink: 0;
}

.routing-row-sub {
  font-size: 11px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}

.routing-row-meta {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
  font-size: 11px;
  color: var(--text-2);
  white-space: nowrap;
}

.routing-current-tag {
  flex: none;
  font-size: 11px;
  color: var(--text-2);
  white-space: nowrap;
}

.routing-mini-badge {
  flex: none;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--fill-2);
  color: var(--text-2);
  font-size: 10px;
  line-height: 1.3;
}
.routing-mini-badge.is-accent {
  background: var(--accent-weak);
  color: var(--accent-ink, var(--accent));
  font-weight: 600;
}

.routing-quick-targets {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}

.routing-target-btn {
  min-width: 34px;
  height: 22px;
  padding: 0 8px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-2);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease);
}
.routing-target-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
  border-color: var(--line-strong);
}
.routing-target-btn.is-selected {
  background: var(--accent-weak);
  border-color: var(--accent);
  color: var(--accent-ink, var(--accent));
  font-weight: 600;
}
.routing-target-btn.is-direct.is-selected {
  background: var(--success-weak);
  border-color: var(--success);
  color: var(--text);
}
.routing-target-btn.is-reject.is-selected {
  border-color: var(--danger);
  color: var(--danger);
}

.routing-app-domains {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 6px;
  border-top: 1px solid var(--line);
}

.routing-app-domain-item {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 11px;
}

.routing-app-domain-host {
  flex: 1;
  min-width: 0;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.routing-app-domain-meta {
  flex: none;
  color: var(--text-2);
  white-space: nowrap;
}

.routing-sub-add-btn {
  flex: none;
  height: 20px;
  padding: 0 6px;
  border-radius: 4px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-2);
  font-size: 10px;
  white-space: nowrap;
  cursor: pointer;
}
.routing-sub-add-btn:hover {
  background: var(--accent-weak);
  border-color: var(--accent);
  color: var(--accent-ink, var(--accent));
}

.routing-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.routing-search-box {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 8px;
  border-radius: var(--r-chip, 6px);
  background: var(--well-bg);
  border: 1px solid var(--line);
  color: var(--text-2);
}

.routing-search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: 12px;
}
.routing-search-input::placeholder {
  color: var(--text-3);
}

.routing-form {
  gap: 7px;
}

.routing-preset-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.routing-preset-chip {
  height: 22px;
  padding: 0 7px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-2);
  font-size: 11px;
  cursor: pointer;
}
.routing-preset-chip:hover {
  background: var(--accent-weak);
  border-color: var(--accent);
  color: var(--accent-ink, var(--accent));
}

.routing-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.routing-input {
  height: 28px;
  padding: 0 8px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text);
  font-size: 12px;
  min-width: 0;
}
.routing-input::placeholder {
  color: var(--text-3);
}
.routing-input:focus {
  outline: none;
  border-color: var(--accent);
}

.routing-rule-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 9px;
  border-radius: var(--r-tile, 8px);
  background: var(--surface-2);
  border: 1px solid var(--line);
}
.routing-rule-item.is-disabled {
  opacity: 0.62;
}

.routing-rule-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.routing-rule-info {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  min-width: 0;
  flex: 1;
  overflow: hidden;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.routing-rule-info.is-static {
  cursor: default;
}

.routing-rule-subline {
  width: 100%;
  font-size: 11px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.routing-rule-controls {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: none;
}

.routing-extra-domains {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding-top: 4px;
  border-top: 1px solid var(--line);
}

.routing-domain-pill {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--surface);
  border: 1px solid var(--line);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-2);
}

.routing-empty,
.routing-muted {
  margin: 0;
  padding: 10px 6px;
  font-size: 11px;
  color: var(--text-2);
  text-align: center;
}

.is-mono {
  font-family: var(--font-mono);
}

/* 非 dark/light 主题的兜底 tabs 外观（dark/light 由 desk-routing.css 覆盖为扁平下划线） */
.routing-tabs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
  border-radius: var(--r-card, 10px);
  background: var(--well-bg);
  border: 1px solid var(--line);
  box-shadow: var(--well-shadow, none);
}
.routing-tab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: var(--r-tile, 7px);
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}
.routing-tab.is-on {
  background: var(--accent-weak);
  color: var(--accent-ink, var(--accent));
  font-weight: 600;
}
.routing-tab-count {
  font-size: 11px;
  opacity: 0.7;
  font-variant-numeric: tabular-nums;
}
</style>
