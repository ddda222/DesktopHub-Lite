<script setup lang="ts">
/**
 * 通知与智能体分区专属组件：Orca 双账号同屏看板 + 微信普通提醒。
 * - Orca 开关与置顶账号选择采用轻防抖 + 原子增量命令 `setOrcaTrackedAccounts` 同步，绝不整包覆盖其他外观设置；
 * - 支持互斥串行队列与关窗/卸载/切页自动 flush，杜绝防抖窗口内丢最后一次修改；
 * - 微信提醒沿用宿主 `set_wechat_enabled` / `clear_wechat_attention` 即时通道。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import GsapPresence from '@/components/GsapPresence.vue'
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

// 非桌面浏览器预览态使用的模拟托管账号示例（绝不触发网络请求）
const PREVIEW_ORCA_ACCOUNTS: OrcaAccountItem[] = [
  {
    id: 'preview-primary',
    email: 'studio-main@example.dev',
    shortLabel: '主号',
    authMethod: 'oauth',
    active: true,
    selected: true,
    quota: {
      source: 'official',
      fiveHourPercent: 28,
      sevenDayPercent: 42,
      localFiveHourSteps: 14,
      localSevenDaySteps: 48,
      resetAtMs: null,
      resetLabel: '2 小时后重置',
      rateLimited: false
    }
  },
  {
    id: 'preview-backup',
    email: 'backup-node@example.dev',
    shortLabel: '备号',
    authMethod: 'oauth',
    active: false,
    selected: false,
    quota: {
      source: 'local',
      fiveHourPercent: null,
      sevenDayPercent: null,
      localFiveHourSteps: 7,
      localSevenDaySteps: 21,
      resetAtMs: null,
      resetLabel: '本地统计',
      rateLimited: false
    }
  }
]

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
  isDesktop ? (orcaSnapshot.value?.accounts ?? []) : PREVIEW_ORCA_ACCOUNTS
)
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

/** 将单个 Orca 账号的配额来源与数值格式化为诚实的可读标签。 */
function formatOrcaQuotaLabel(quota: OrcaAccountQuota): string {
  switch (quota.source) {
    case 'official': {
      const fiveHour = quota.fiveHourPercent !== null ? `${Math.round(quota.fiveHourPercent)}%` : '--'
      const sevenDay = quota.sevenDayPercent !== null ? ` · 7d ${Math.round(quota.sevenDayPercent)}%` : ''
      return `官方 5h ${fiveHour}${sevenDay}`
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
  try {
    const snap = await fetchOrcaAccountsSnapshot()
    if (snap && snap.accounts.length > 0) {
      orcaSnapshot.value = snap
      return
    }
    if (snap) orcaSnapshot.value = snap
    const refreshed = await refreshOrcaAccounts()
    if (refreshed) orcaSnapshot.value = refreshed
  } catch {
    // 托管账号读取失败不阻塞其它设置项
  } finally {
    orcaLoading.value = false
  }
}

async function onRefreshOrcaAccounts(): Promise<void> {
  if (orcaBusy.value) return
  if (!isDesktop) {
    orcaReplaceHint.value = '网页预览模式仅展示模拟示例账号'
    return
  }
  orcaBusy.value = true
  try {
    const snap = await refreshOrcaAccounts()
    if (snap) {
      orcaSnapshot.value = snap
      orcaReplaceHint.value = ''
    }
  } catch (error) {
    pushToast(String(error), 'error')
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
  if (showOrcaAccounts.value) void loadOrcaAccounts()
  if (isDesktop) {
    void listenHost<OrcaAccountsSnapshot>('island-orca-accounts', snap => {
      if (!disposed) orcaSnapshot.value = snap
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
  <section data-setting-anchor="orca-accounts" class="orca-section" aria-label="Orca 双账号看板">
    <h4 class="sub-title">
      Orca 双账号同屏看板
      <span class="save-mode">{{ orcaSaving ? '同步中…' : orcaSyncNote || '纯 Orca 无头通道 · 即时生效' }}</span>
    </h4>
    <div class="card">
      <div class="set-row">
        <span class="set-text">
          <span class="set-label">胶囊显示 Orca 双账号状态环</span>
          <span class="set-desc">开启后可在灵动岛胶囊同屏对比至多 2 个主力账号配额环与会话脉冲；仅调用本机 Orca CLI 官方无头通道，零外网请求。</span>
        </span>
        <MotionSwitch
          :checked="showOrcaAccounts"
          label="胶囊显示 Orca 双账号状态环"
          @toggle="onToggleShowOrca"
        />
      </div>
      <p v-if="orcaSyncError" class="inline-feedback error" role="alert">{{ orcaSyncError }}</p>
      <GsapPresence
        :initial="state.ui.islandReducedMotion ? false : { opacity: 0, y: -4 }"
        :animate="{ opacity: 1, y: 0 }"
        :exit="state.ui.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }"
        :transition="state.ui.islandReducedMotion ? INSTANT_TRANSITION : activeMotionPreset.popTransition"
      >
        <div v-if="showOrcaAccounts" key="orca-accounts-panel" class="orca-accounts-panel">
          <div class="orca-accounts-toolbar">
            <span class="hint hint-flush">
              未勾选时默认展示前 2 个托管账号；最多选择 2 个同屏对比，选第 3 个将自动替换最早选中项
            </span>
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
              {{ orcaLoading
                ? '正在读取本机 Orca CLI 托管账号…'
                : '暂未检测到可用的本机 Orca 托管账号。若尚未登录或刚切换账号，可稍后点击「刷新账号」。' }}
            </p>
            <p v-if="orcaSnapshot?.error" class="hint orca-error-hint">{{ orcaSnapshot.error }}</p>
          </div>
        </div>
      </GsapPresence>
    </div>
  </section>

  <section data-setting-anchor="wechat-reminder" aria-label="微信普通提醒">
    <h4 class="sub-title">微信提醒 <span class="save-mode">即时生效</span></h4>
    <div class="card">
      <div class="set-row">
        <span class="set-text">
          <span class="set-label">微信普通提醒</span>
          <span class="set-desc" role="status">{{ isDesktop ? wechatStatus : '桌面版可用' }}。只接收关注提醒，不读取聊天内容。</span>
        </span>
        <MotionSwitch
          :checked="state.ui.wechatEnabled"
          :disabled="wechatBusy || !isDesktop"
          label="接收微信普通提醒"
          @toggle="toggleWechat"
        />
      </div>
      <div v-if="state.ui.wechatAttention" class="set-row">
        <span class="set-text">
          <span class="set-label">当前有待关注红点</span>
          <span class="set-desc">点击可手动消除灵动岛上的微信提醒提示。</span>
        </span>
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
.orca-accounts-panel {
  padding: 10px 0 14px;
  border-bottom: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.orca-accounts-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.orca-accounts-toolbar > .hint { flex: 1; min-width: 200px; }
.orca-accounts-actions { display: inline-flex; align-items: center; gap: 8px; flex: none; }
.orca-accounts-list { display: flex; flex-direction: column; gap: 8px; }
.orca-account-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border-radius: 9px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  cursor: pointer;
  transition: border-color 140ms ease, background 140ms ease;
}
.orca-account-row:hover { border-color: var(--line-strong); }
.orca-account-row.is-tracked {
  border-color: color-mix(in srgb, var(--accent, var(--text)) 45%, var(--line-strong));
  background: color-mix(in srgb, var(--accent, var(--text)) 7%, var(--surface-2));
}
.orca-account-check {
  flex: none;
  width: 16px;
  height: 16px;
  margin: 0;
  accent-color: var(--text);
  cursor: pointer;
}
.orca-account-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.orca-account-title { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.orca-account-email {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  overflow-wrap: anywhere;
}
.orca-tag-active {
  color: var(--success);
  border-color: color-mix(in srgb, var(--success) 42%, transparent);
  background: var(--success-weak);
}
.orca-tag-pinned {
  color: var(--text);
  border-color: var(--line-strong);
}
.orca-account-meta {
  font-size: 12px;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}
.orca-accounts-empty {
  padding: 12px;
  border-radius: 9px;
  border: 1px dashed var(--line-strong);
  background: var(--surface-2);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.orca-error-hint { margin: 0; font-size: 11.5px; color: var(--text-3); }
</style>
