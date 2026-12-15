<script setup lang="ts">
/**
 * 通知与智能体分区专属组件：Orca 双账号同屏看板 + 微信普通提醒。
 * - Orca 开关与置顶账号选择采用轻防抖 + 原子增量命令 `setOrcaTrackedAccounts` 同步，绝不整包覆盖其他外观设置；
 * - 支持互斥串行队列与关窗/卸载/切页自动 flush，杜绝防抖窗口内丢最后一次修改；
 * - 微信提醒沿用宿主 `set_wechat_enabled` / `clear_wechat_attention` 即时通道。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import GsapPresence from '@/components/GsapPresence.vue'
import Icon from '@/components/Icon.vue'
import MotionSwitch from '@/components/MotionSwitch.vue'
import { activeMotionPreset, INSTANT_TRANSITION } from '@/lib/motionPresets'
import {
  fetchOrcaAccountsSnapshot,
  invokeHost,
  isDesktop,
  listenHost,
  refreshOrcaAccounts,
  type OrcaAccountItem,
  type OrcaAccountQuota,
  type OrcaAccountsSnapshot
} from '@/lib/desktop/desktop'
import {
  MAX_TRACKED_ORCA_ACCOUNTS,
  normalizeTrackedAccountIds,
  resolveDisplayedOrcaAccounts,
  toggleTrackedAccountId
} from '@/features/settings/orcaAccountSelection'
import { pushToast, setOrcaTrackedAccounts, state } from '@/store'

// 非桌面浏览器预览态使用的 3 个模拟 Antigravity 账号示例（绝不触发网络请求）
const previewAccountsRef = ref<OrcaAccountItem[]>([
  {
    id: 'preview-primary',
    email: 'arufuburu958@gmail.com',
    shortLabel: 'aruf…58',
    authMethod: 'consumer',
    active: true,
    selected: true,
    quota: {
      source: 'official',
      fiveHourPercent: 0,
      sevenDayPercent: 48,
      localFiveHourSteps: 14,
      localSevenDaySteps: 48,
      resetAtMs: null,
      resetLabel: '2 小时后重置',
      rateLimited: false,
      geminiFiveHourPercent: 0,
      geminiWeeklyPercent: 48,
      thirdPartyFiveHourPercent: 0,
      thirdPartyWeeklyPercent: 16,
      updatedAtMs: Date.now() - 2 * 60_000
    }
  },
  {
    id: 'preview-second',
    email: 'zhengdong2524@gmail.com',
    shortLabel: 'zhen…24',
    authMethod: 'consumer',
    active: false,
    selected: false,
    quota: {
      source: 'official',
      fiveHourPercent: 72,
      sevenDayPercent: 60,
      localFiveHourSteps: 7,
      localSevenDaySteps: 21,
      resetAtMs: null,
      resetLabel: '2 小时后重置',
      rateLimited: false,
      geminiFiveHourPercent: 72,
      geminiWeeklyPercent: 60,
      thirdPartyFiveHourPercent: 0,
      thirdPartyWeeklyPercent: 75,
      updatedAtMs: Date.now() - 14 * 60_000
    }
  },
  {
    id: 'preview-third',
    email: 'potirafgag@gmail.com',
    shortLabel: 'poti…ag',
    authMethod: 'consumer',
    active: false,
    selected: false,
    quota: {
      source: 'official',
      fiveHourPercent: 12,
      sevenDayPercent: 25,
      localFiveHourSteps: 3,
      localSevenDaySteps: 9,
      resetAtMs: null,
      resetLabel: '4 小时后重置',
      rateLimited: false,
      geminiFiveHourPercent: 12,
      geminiWeeklyPercent: 25,
      thirdPartyFiveHourPercent: 5,
      thirdPartyWeeklyPercent: 18,
      updatedAtMs: Date.now() - 28 * 60_000
    }
  }
])

const showOrcaAccounts = ref(state.ui.islandAppearance.showOrcaAccounts ?? true)
const trackedAccountIds = ref<string[]>(
  normalizeTrackedAccountIds(state.ui.islandAppearance.orcaTrackedAccountIds)
)
const orcaSnapshot = ref<OrcaAccountsSnapshot | null>(null)
const orcaLoading = ref(false)
const orcaBusy = ref(false)
const orcaSaving = ref(false)
const orcaSyncNote = ref('')
const orcaSyncError = ref('')
const orcaReplaceHint = ref('')
const orcaRefreshError = ref('')
const orcaRefreshNote = ref('')
const wechatBusy = ref(false)

let disposed = false
let stopOrcaAccounts: (() => void) | null = null
let syncTimer: number | null = null
let pendingResync = false
let lastSubmittedKey = JSON.stringify([showOrcaAccounts.value, trackedAccountIds.value])

function currentOrcaKey(): string {
  return JSON.stringify([showOrcaAccounts.value, trackedAccountIds.value])
}

watch(
  () => [state.ui.islandAppearance.showOrcaAccounts, state.ui.islandAppearance.orcaTrackedAccountIds] as const,
  ([shown, ids]) => {
    if (orcaSaving.value || syncTimer !== null || pendingResync) return
    showOrcaAccounts.value = shown ?? true
    trackedAccountIds.value = normalizeTrackedAccountIds(ids)
    lastSubmittedKey = currentOrcaKey()
  },
  { deep: true }
)

const orcaAccounts = computed<OrcaAccountItem[]>(() =>
  isDesktop ? (orcaSnapshot.value?.accounts ?? []) : previewAccountsRef.value
)

const orcaRefreshErrorText = computed(() => orcaRefreshError.value || orcaSnapshot.value?.error || '')
const orcaReadingError = computed(() =>
  orcaAccounts.value.some(acc => acc.quota.readingStatus === 'error' && !acc.quota.isFetching)
)
const orcaReadingFetching = computed(() =>
  orcaAccounts.value.some(acc => acc.quota.isFetching || acc.quota.readingStatus === 'fetching')
)
const agyStatusIsError = computed(() => !!orcaRefreshErrorText.value || orcaReadingError.value)
const agyStatusText = computed(() => {
  if (orcaRefreshErrorText.value) return `刷新失败：${orcaRefreshErrorText.value}`
  if (orcaReadingFetching.value) return 'Orca 正在读取额度，当前可能显示缓存值'
  if (orcaReadingError.value) return '部分账号额度读取失败，当前显示缓存值'
  if (orcaRefreshNote.value) return orcaRefreshNote.value
  return ''
})
const agyShowRetry = computed(() => !!orcaRefreshErrorText.value || orcaReadingError.value)

function agyRowStatusText(quota: OrcaAccountQuota): string {
  if (quota.isFetching || quota.readingStatus === 'fetching') return '读取中'
  if (quota.readingStatus === 'error') return '读取失败'
  return ''
}

function orcaQuotaFingerprint(snap: OrcaAccountsSnapshot | null): string {
  if (!snap) return ''
  return snap.accounts
    .map(acc => {
      const q = acc.quota
      return [
        acc.id,
        q.updatedAtMs ?? 0,
        q.fiveHourPercent ?? '',
        q.sevenDayPercent ?? '',
        q.geminiFiveHourPercent ?? '',
        q.geminiWeeklyPercent ?? '',
        q.thirdPartyFiveHourPercent ?? '',
        q.thirdPartyWeeklyPercent ?? ''
      ].join(':')
    })
    .join('|')
}

function applyOrcaSnapshot(snap: OrcaAccountsSnapshot | null): void {
  if (!snap) return
  const cached = orcaSnapshot.value
  if (snap.accounts.length > 0 || !cached || cached.accounts.length === 0 || (snap.available && !snap.error)) {
    orcaSnapshot.value = snap
    return
  }
  // 临时失败/解析失败时保留上次账号额度，只更新检查时间与失败原因，避免界面被空列表覆盖。
  orcaSnapshot.value = {
    ...cached,
    available: true,
    checkedAtMs: snap.checkedAtMs || cached.checkedAtMs,
    error: snap.error || '刷新 Orca 账号失败'
  }
}

function accountPrefix(acc: OrcaAccountItem): string {
  const email = (acc.email || '').trim()
  if (email.includes('@')) return email.split('@')[0]
  return email || acc.shortLabel || acc.id
}

function formatRemainingPct(used: number | null | undefined): string {
  if (typeof used !== 'number' || !Number.isFinite(used)) return '--'
  return `${Math.max(0, Math.min(100, Math.round(100 - used)))}%`
}

function remainingToneClass(used: number | null | undefined): string {
  if (typeof used !== 'number' || !Number.isFinite(used)) return ''
  const rem = Math.max(0, Math.min(100, Math.round(100 - used)))
  if (rem <= 15) return 'is-danger'
  if (rem <= 35) return 'is-warn'
  return 'is-ok'
}

function formatUpdatedAge(ms: number | null | undefined, fallbackMs?: number | null): string {
  const ts = typeof ms === 'number' && ms > 0 ? ms : (typeof fallbackMs === 'number' && fallbackMs > 0 ? fallbackMs : 0)
  if (!ts) return '--'
  const diff = Math.max(0, Date.now() - ts)
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}小时前`
  return `${Math.floor(diff / 86_400_000)}天前`
}
const displayedOrcaIds = computed<Set<string>>(() => {
  const displayed = resolveDisplayedOrcaAccounts(orcaAccounts.value, trackedAccountIds.value)
  return new Set(displayed.map(item => item.id))
})
const trackedOrcaIdSet = computed<Set<string>>(
  () => new Set(normalizeTrackedAccountIds(trackedAccountIds.value))
)

const wechatStatus = computed(() => {
  switch (state.ui.wechatStatus) {
    case 'starting': return '正在注册监听'
    case 'listening': return '正在监听 Windows 任务栏提醒'
    case 'error': return '注册未成功，稍后重试'
    default: return '已关闭'
  }
})

/** 将单个 Orca 账号的配额来源与数值格式化为诚实的剩余额度标签。 */
function formatOrcaQuotaLabel(quota: OrcaAccountQuota): string {
  switch (quota.source) {
    case 'official': {
      const fiveRem = quota.fiveHourPercent !== null
        ? `${Math.max(0, Math.min(100, Math.round(100 - quota.fiveHourPercent)))}%`
        : '--'
      const sevenRem = quota.sevenDayPercent !== null
        ? ` · 7d 剩 ${Math.max(0, Math.min(100, Math.round(100 - quota.sevenDayPercent)))}%`
        : ''
      const resetSuffix = quota.resetLabel && quota.resetLabel !== '官方配额' ? ` · ${quota.resetLabel}` : ''
      return `官方 · 5h 剩 ${fiveRem}${sevenRem}${resetSuffix}`
    }
    case 'cooldown':
      return quota.resetLabel ? `冷却中 · ${quota.resetLabel}` : '限流冷却中'
    case 'local':
      return `本地统计 · 5h ${quota.localFiveHourSteps} 次`
    default:
      return quota.rateLimited ? '限流冷却中' : '用量待同步'
  }
}

async function persistOrcaPreferences(force = false): Promise<void> {
  if (disposed && !force) return
  if (orcaSaving.value) {
    pendingResync = true
    return
  }
  const submittedKey = currentOrcaKey()
  const idsToSave = [...trackedAccountIds.value]
  const showToSave = showOrcaAccounts.value
  orcaSaving.value = true
  orcaSyncError.value = ''
  try {
    const ok = await setOrcaTrackedAccounts(idsToSave, showToSave)
    if (ok) {
      lastSubmittedKey = submittedKey
      orcaSyncNote.value = isDesktop ? '已同步到灵动岛' : '已同步（预览会话）'
    } else {
      orcaSyncError.value = '同步失败，请稍后重试'
    }
  } catch (error) {
    orcaSyncError.value = `同步失败：${String(error)}`
  } finally {
    orcaSaving.value = false
    if (pendingResync) {
      pendingResync = false
      if (currentOrcaKey() !== lastSubmittedKey) {
        void persistOrcaPreferences(force)
      }
    }
  }
}

function scheduleOrcaSync(): void {
  if (syncTimer !== null) window.clearTimeout(syncTimer)
  syncTimer = window.setTimeout(() => {
    syncTimer = null
    void persistOrcaPreferences()
  }, 180)
}

/** 立即冲刷挂起的 Orca 开关或置顶账号修改，避免关闭窗口/切换分区丢改动。 */
function flushPendingSync(): void {
  const hadTimer = syncTimer !== null
  if (syncTimer !== null) {
    window.clearTimeout(syncTimer)
    syncTimer = null
  }
  if (hadTimer || currentOrcaKey() !== lastSubmittedKey) {
    void persistOrcaPreferences(true)
  }
}

function onToggleShowOrca(): void {
  showOrcaAccounts.value = !showOrcaAccounts.value
  scheduleOrcaSync()
  if (showOrcaAccounts.value && isDesktop && !orcaSnapshot.value) {
    void loadOrcaAccounts()
  }
}

function onToggleTrackedOrcaAccount(accountId: string): void {
  const { nextIds, replacedOldest } = toggleTrackedAccountId(
    trackedAccountIds.value,
    accountId,
    orcaAccounts.value.map(item => item.id)
  )
  trackedAccountIds.value = nextIds
  orcaReplaceHint.value = replacedOldest
    ? `已自动替换最早置顶账号，当前保持最多 ${MAX_TRACKED_ORCA_ACCOUNTS} 个同屏对比`
    : ''
  scheduleOrcaSync()
}

async function loadOrcaAccounts(): Promise<void> {
  if (!isDesktop || orcaLoading.value || orcaBusy.value) return
  orcaLoading.value = true
  orcaRefreshError.value = ''
  try {
    const snap = await fetchOrcaAccountsSnapshot()
    if (snap) applyOrcaSnapshot(snap)
    if (snap && snap.accounts.length > 0 && !snap.error) return
    const refreshed = await refreshOrcaAccounts()
    if (refreshed) applyOrcaSnapshot(refreshed)
  } catch (error) {
    // 托管账号读取失败不阻塞其它设置项，改为在额度区内联提示并可重试
    orcaRefreshError.value = String(error)
  } finally {
    orcaLoading.value = false
  }
}

async function onRefreshOrcaAccounts(): Promise<void> {
  if (orcaBusy.value) return
  orcaBusy.value = true
  orcaRefreshError.value = ''
  orcaRefreshNote.value = ''
  try {
    if (!isDesktop) {
      await new Promise(resolve => window.setTimeout(resolve, 260))
      const now = Date.now()
      previewAccountsRef.value = previewAccountsRef.value.map(acc => ({
        ...acc,
        quota: {
          ...acc.quota,
          updatedAtMs: now
        }
      }))
      return
    }
    const before = orcaQuotaFingerprint(orcaSnapshot.value)
    const snap = await refreshOrcaAccounts()
    if (snap) {
      applyOrcaSnapshot(snap)
      orcaReplaceHint.value = ''
      if (!snap.error && !orcaSnapshot.value?.error && before) {
        const after = orcaQuotaFingerprint(orcaSnapshot.value)
        if (after === before) {
          orcaRefreshNote.value = 'Orca 返回缓存数据，额度未更新'
        }
      }
    }
  } catch (error) {
    const message = String(error)
    orcaRefreshError.value = message
    if (orcaSnapshot.value) {
      orcaSnapshot.value = {
        ...orcaSnapshot.value,
        checkedAtMs: Date.now(),
        error: message
      }
    }
  } finally {
    orcaBusy.value = false
  }
}

async function toggleWechat(): Promise<void> {
  if (wechatBusy.value) return
  wechatBusy.value = true
  try {
    await invokeHost('set_wechat_enabled', { enabled: !state.ui.wechatEnabled })
  } catch (error) {
    pushToast(String(error), 'error')
  } finally {
    wechatBusy.value = false
  }
}

function handlePageHideOrUnload(): void {
  flushPendingSync()
}

function handleVisibilityChange(): void {
  if (document.visibilityState === 'hidden') {
    flushPendingSync()
  }
}

onMounted(() => {
  disposed = false
  window.addEventListener('pagehide', handlePageHideOrUnload)
  window.addEventListener('beforeunload', handlePageHideOrUnload)
  document.addEventListener('visibilitychange', handleVisibilityChange)
  if (isDesktop) {
    void loadOrcaAccounts()
    void listenHost<OrcaAccountsSnapshot>('island-orca-accounts', snap => {
      if (disposed) return
      applyOrcaSnapshot(snap)
      if (!snap.error) orcaRefreshError.value = ''
    }).then(off => {
      if (disposed) off()
      else stopOrcaAccounts = off
    }).catch(() => {})
  }
})

watch(() => state.ui.settingsOpen, open => {
  if (!open) flushPendingSync()
})

onBeforeUnmount(() => {
  flushPendingSync()
  disposed = true
  window.removeEventListener('pagehide', handlePageHideOrUnload)
  window.removeEventListener('beforeunload', handlePageHideOrUnload)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  if (syncTimer !== null) {
    window.clearTimeout(syncTimer)
    syncTimer = null
  }
  stopOrcaAccounts?.()
  stopOrcaAccounts = null
})

defineExpose({
  flushPendingSync
})
</script>

<template>
  <section data-setting-anchor="antigravity-quota" class="sec-group agy-quota-section" aria-label="Antigravity 额度">
    <div class="sec-title">
      <span>Antigravity 额度</span>
      <button
        type="button"
        class="btn btn-sm agy-refresh-btn"
        :class="{ 'is-spinning': (orcaBusy || orcaLoading) && !state.ui.islandReducedMotion }"
        :disabled="orcaBusy || orcaLoading"
        aria-label="刷新 Antigravity 账号额度"
        @click="onRefreshOrcaAccounts"
      >
        <Icon name="refresh" :size="12" />
        <span>{{ orcaBusy || orcaLoading ? '刷新中' : '刷新' }}</span>
      </button>
    </div>
    <div class="list-box agy-quota-box">
      <div v-if="orcaAccounts.length" class="agy-quota-list">
        <div
          v-for="acc in orcaAccounts"
          :key="`agy-${acc.id}`"
          class="agy-quota-row"
          :class="{ 'is-active': acc.active }"
        >
          <div class="agy-account-col" :title="acc.email || acc.id">
            <span class="agy-account-name">{{ accountPrefix(acc) }}</span>
            <span v-if="acc.active" class="tag orca-tag-active">当前</span>
          </div>
          <div class="agy-buckets-col tnum">
            <span class="agy-bucket-group">
              <span class="agy-bucket-label">Gemini</span>
              <span class="agy-bucket-val" :class="remainingToneClass(acc.quota.geminiFiveHourPercent ?? acc.quota.fiveHourPercent)">
                5h {{ formatRemainingPct(acc.quota.geminiFiveHourPercent ?? acc.quota.fiveHourPercent) }}
              </span>
              <span class="agy-bucket-sep">/</span>
              <span class="agy-bucket-val" :class="remainingToneClass(acc.quota.geminiWeeklyPercent ?? acc.quota.sevenDayPercent)">
                周 {{ formatRemainingPct(acc.quota.geminiWeeklyPercent ?? acc.quota.sevenDayPercent) }}
              </span>
            </span>
            <span class="agy-bucket-group">
              <span class="agy-bucket-label">Claude/GPT</span>
              <span class="agy-bucket-val" :class="remainingToneClass(acc.quota.thirdPartyFiveHourPercent)">
                5h {{ formatRemainingPct(acc.quota.thirdPartyFiveHourPercent) }}
              </span>
              <span class="agy-bucket-sep">/</span>
              <span class="agy-bucket-val" :class="remainingToneClass(acc.quota.thirdPartyWeeklyPercent)">
                周 {{ formatRemainingPct(acc.quota.thirdPartyWeeklyPercent) }}
              </span>
            </span>
          </div>
          <span class="agy-updated-col tnum">
            <span>{{ formatUpdatedAge(acc.quota.updatedAtMs, orcaSnapshot?.checkedAtMs) }}</span>
            <span
              v-if="agyRowStatusText(acc.quota)"
              class="agy-row-status"
              :class="{ 'is-error': acc.quota.readingStatus === 'error' && !acc.quota.isFetching }"
              :title="acc.quota.readingError || ''"
            >{{ agyRowStatusText(acc.quota) }}</span>
          </span>
        </div>
      </div>
      <div v-else class="agy-quota-empty" role="status">
        <span class="hint hint-flush">{{ orcaLoading ? '读取中…' : '暂无账号' }}</span>
      </div>
      <div
        v-if="agyStatusText"
        class="agy-refresh-status"
        :class="{ 'is-error': agyStatusIsError }"
        role="status"
        aria-live="polite"
      >
        <span class="agy-refresh-status-text" :title="orcaRefreshErrorText || agyStatusText">{{ agyStatusText }}</span>
        <button
          v-if="agyShowRetry"
          type="button"
          class="agy-retry-btn"
          :disabled="orcaBusy || orcaLoading"
          aria-label="重试刷新 Antigravity 账号额度"
          @click="onRefreshOrcaAccounts"
        >重试</button>
      </div>
    </div>
  </section>

  <section data-setting-anchor="orca-accounts" class="sec-group orca-section" aria-label="Orca 双账号看板">
    <div class="sec-title">
      <span>Orca 双账号同屏看板</span>
      <span v-if="orcaSaving || orcaSyncNote" class="save-mode">{{ orcaSaving ? '同步中…' : orcaSyncNote }}</span>
    </div>
    <div class="list-box">
      <div class="set-row">
        <span class="set-label">胶囊显示 Orca 双账号状态环</span>
        <MotionSwitch
          :checked="showOrcaAccounts"
          label="胶囊显示 Orca 双账号状态环"
          @toggle="onToggleShowOrca"
        />
      </div>
      <p v-if="orcaSyncError" class="inline-feedback error orca-sync-err" role="alert">{{ orcaSyncError }}</p>
      <GsapPresence
        :initial="state.ui.islandReducedMotion ? false : { opacity: 0, y: -4 }"
        :animate="{ opacity: 1, y: 0 }"
        :exit="state.ui.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }"
        :transition="state.ui.islandReducedMotion ? INSTANT_TRANSITION : activeMotionPreset.popTransition"
      >
        <div v-if="showOrcaAccounts" key="orca-accounts-panel" class="orca-accounts-panel">
          <div class="orca-accounts-toolbar">
            <span class="hint hint-flush">最多置顶 2 个账号</span>
            <div class="orca-accounts-actions">
              <span v-if="!isDesktop" class="tag">预览示例</span>
              <button type="button" class="btn btn-sm" :disabled="orcaBusy || orcaLoading" @click="onRefreshOrcaAccounts">
                {{ orcaBusy ? '刷新中…' : '刷新账号' }}
              </button>
            </div>
          </div>
          <p v-if="orcaReplaceHint" class="inline-feedback" role="status">{{ orcaReplaceHint }}</p>
          <div v-if="orcaAccounts.length" class="orca-accounts-list" role="group" aria-label="置顶对比的 Orca 账号">
            <label
              v-for="acc in orcaAccounts"
              :key="acc.id"
              class="orca-account-row"
              :class="{
                'is-tracked': trackedOrcaIdSet.has(acc.id),
                'is-displayed': displayedOrcaIds.has(acc.id)
              }"
            >
              <input
                type="checkbox"
                class="orca-account-check"
                :checked="trackedOrcaIdSet.has(acc.id)"
                @change="onToggleTrackedOrcaAccount(acc.id)"
              />
              <span class="orca-account-main">
                <span class="orca-account-title">
                  <span class="orca-account-email">{{ acc.email || acc.shortLabel || acc.id }}</span>
                  <span v-if="acc.active" class="tag orca-tag-active">当前使用</span>
                  <span v-if="trackedOrcaIdSet.has(acc.id)" class="tag orca-tag-pinned">已置顶</span>
                  <span v-else-if="displayedOrcaIds.has(acc.id)" class="tag">默认展示</span>
                </span>
                <span class="orca-account-meta">
                  <span>{{ formatOrcaQuotaLabel(acc.quota) }}</span>
                  <span v-if="acc.quota.source === 'official' && acc.quota.resetLabel"> · {{ acc.quota.resetLabel }}</span>
                  <span v-else-if="acc.quota.rateLimited && acc.quota.source !== 'cooldown'"> · 限流冷却中</span>
                </span>
              </span>
            </label>
          </div>
          <div v-else class="orca-accounts-empty" role="status">
            <p class="hint hint-flush">
              {{ orcaLoading ? '读取中…' : '暂未检测到 Orca 账号' }}
            </p>
            <p v-if="orcaSnapshot?.error" class="hint orca-error-hint">{{ orcaSnapshot.error }}</p>
          </div>
        </div>
      </GsapPresence>
    </div>
  </section>

  <section data-setting-anchor="wechat-reminder" class="sec-group" aria-label="微信普通提醒">
    <div class="sec-title">微信提醒</div>
    <div class="list-box">
      <div class="set-row">
        <span class="set-text">
          <span class="set-label">微信普通提醒</span>
          <span class="set-desc" role="status">{{ isDesktop ? wechatStatus : '桌面版可用' }}</span>
        </span>
        <MotionSwitch
          :checked="state.ui.wechatEnabled"
          :disabled="wechatBusy || !isDesktop"
          label="接收微信普通提醒"
          @toggle="toggleWechat"
        />
      </div>
      <div v-if="state.ui.wechatAttention" class="set-row">
        <span class="set-label">当前有待关注红点</span>
        <button
          type="button"
          class="btn btn-sm"
          :disabled="!isDesktop"
          @click="invokeHost('clear_wechat_attention').catch(error => pushToast(String(error), 'error'))"
        >
          清除待关注
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.orca-sync-err {
  margin: 0 12px 8px;
}
.orca-accounts-panel {
  padding: 8px 12px 12px;
  border-top: 1px solid var(--w-line, var(--line));
  background: color-mix(in srgb, var(--w-well, var(--well-bg)) 50%, transparent);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.orca-accounts-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.orca-accounts-toolbar > .hint { flex: 1; min-width: 180px; }
.orca-accounts-actions { display: inline-flex; align-items: center; gap: 8px; flex: none; }
.orca-accounts-list { display: flex; flex-direction: column; gap: 4px; }
.orca-account-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--w-line, var(--line));
  background: var(--w-surface, var(--surface));
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}
.orca-account-row:hover { border-color: var(--w-line-strong, var(--line-strong)); }
.orca-account-row.is-tracked {
  border-color: var(--w-line-strong, var(--line-strong));
  background: var(--w-thumb, var(--surface-2));
}
.orca-account-check {
  flex: none;
  width: 15px;
  height: 15px;
  margin: 0;
  accent-color: var(--w-accent, var(--accent));
  cursor: pointer;
}
.orca-account-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.orca-account-title { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
.orca-account-email {
  font-size: 13px;
  font-weight: 500;
  color: var(--w-text, var(--text));
  overflow-wrap: anywhere;
}
.orca-tag-active {
  color: var(--success);
  border-color: color-mix(in srgb, var(--success) 38%, transparent);
  background: var(--success-weak);
}
.orca-tag-pinned {
  color: var(--w-text, var(--text));
  border-color: var(--w-line-strong, var(--line-strong));
}
.orca-account-meta {
  font-size: 11px;
  color: var(--w-text-3, var(--text-3));
  font-variant-numeric: tabular-nums;
}
.orca-accounts-empty {
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px dashed var(--w-line-strong, var(--line-strong));
  background: var(--w-surface, var(--surface));
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.orca-error-hint { margin: 0; font-size: 11px; color: var(--w-text-3, var(--text-3)); }

.agy-refresh-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 9px;
}
.agy-refresh-btn.is-spinning svg {
  animation: agy-spin 0.85s linear infinite;
}
@keyframes agy-spin {
  to { transform: rotate(360deg); }
}
.agy-quota-list {
  display: flex;
  flex-direction: column;
}
.agy-quota-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  min-width: 0;
  border-bottom: 1px solid var(--w-line, var(--line));
}
.agy-quota-row:last-child {
  border-bottom: 0;
}
.agy-quota-row.is-active {
  background: color-mix(in srgb, var(--success) 7%, transparent);
}
.agy-account-col {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 1 132px;
  min-width: 0;
}
.agy-account-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--w-text, var(--text));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agy-buckets-col {
  display: inline-flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 10px;
  flex: 1 1 auto;
  min-width: 0;
  justify-content: flex-end;
  font-size: 11.5px;
  white-space: nowrap;
}
.agy-bucket-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
.agy-bucket-label {
  color: var(--w-text-2, var(--text-2));
  font-size: 11px;
  font-weight: 500;
}
.agy-bucket-val {
  color: var(--w-text, var(--text));
  font-weight: 600;
}
.agy-bucket-val.is-ok {
  color: var(--success);
}
.agy-bucket-val.is-warn {
  color: var(--warning);
}
.agy-bucket-val.is-danger {
  color: var(--danger);
}
.agy-bucket-sep {
  color: var(--w-text-2, var(--text-2));
  opacity: 0.72;
}
.agy-updated-col {
  display: inline-flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 1px;
  flex: none;
  min-width: 44px;
  text-align: right;
  font-size: 11px;
  color: var(--w-text-2, var(--text-2));
  white-space: nowrap;
}
.agy-row-status {
  font-size: 10px;
  line-height: 1.2;
  color: var(--w-text-3, var(--text-3));
}
.agy-row-status.is-error {
  color: var(--danger);
}
.agy-quota-empty {
  padding: 10px 12px;
}
.agy-refresh-status {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  border-top: 1px solid var(--w-line, var(--line));
  font-size: 11px;
  line-height: 1.35;
  color: var(--w-text-2, var(--text-2));
  min-width: 0;
}
.agy-refresh-status.is-error {
  color: var(--danger);
}
.agy-refresh-status-text {
  min-width: 0;
  overflow-wrap: anywhere;
}
.agy-retry-btn {
  flex: none;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
}
.agy-retry-btn:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
