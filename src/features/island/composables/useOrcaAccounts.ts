import { computed, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'
import { resolveDisplayedOrcaAccounts } from '@/features/settings/orcaAccountSelection'
import {
  fetchOrcaAccountsSnapshot,
  listenHost,
  refreshOrcaAccounts,
  selectOrcaAccount,
  syncProviderDemand,
  type OrcaAccountItem,
  type OrcaAccountsSnapshot
} from '@/lib/desktop/desktop'
import { state } from '@/store'
import type { TelemetryPrefs } from '../telemetryReadout'

const PREVIEW_ORCA_ACCOUNTS: OrcaAccountItem[] = [
  {
    id: 'preview-orca-1',
    email: 'arufuburu958@gmail.com',
    shortLabel: 'arufu…58',
    authMethod: 'consumer',
    active: true,
    selected: true,
    quota: {
      source: 'official',
      fiveHourPercent: 31,
      sevenDayPercent: 8,
      localFiveHourSteps: 14,
      localSevenDaySteps: 86,
      resetAtMs: null,
      resetLabel: '3h 40m 后重置',
      rateLimited: false
    }
  },
  {
    id: 'preview-orca-2',
    email: 'potirafgag@gmail.com',
    shortLabel: 'potir…ag',
    authMethod: 'consumer',
    active: false,
    selected: false,
    quota: {
      source: 'official',
      fiveHourPercent: 82,
      sevenDayPercent: 20,
      localFiveHourSteps: 3,
      localSevenDaySteps: 22,
      resetAtMs: null,
      resetLabel: '1h 12m 后重置',
      rateLimited: false
    }
  }
]

export interface UseOrcaAccountsOptions {
  /** 是否处于桌面原生运行环境。 */
  isDesktop: boolean
  /** 灵动岛当前是否处于展开态。 */
  expanded: ComputedRef<boolean>
  /** Orca 双账号切号微卡开关（由宿主共享，避免与遥测 composable 初始化时序环）。 */
  orcaAccountCardOpen: Ref<boolean>
  /** 获取当前 Orca 任务速览微卡是否展开（展开期间禁止悬停双账号环劫持关闭速览微卡）。 */
  isOrcaQuickCardOpen?: () => boolean
  /** 获取当前是否处于细线态（通过 getter 解耦初始化顺序）。 */
  isTucked: () => boolean
  /** 当前阻塞直答/审批卡片。 */
  blockingApproval: ComputedRef<unknown>
  /** 获取当前是否展示收起态一键 OCR 浮钮。 */
  isShowQuickOcr: () => boolean
  /** 获取当前是否展示 6.18s 通知脉冲横幅。 */
  isActivePulseBanner: () => boolean
  /** 当前是否悬停在胶囊快捷动作区。 */
  hoveringQuickAction: Ref<boolean>
  /** 宿主真实灵动岛窗口可见性（由 island-visibility 同步）。 */
  barWindowVisible: Ref<boolean>
  /** 获取当前遥测偏好配置。 */
  getTelemetryPrefs: () => TelemetryPrefs
  /** 获取是否开启外设电量采集。 */
  isShowPeripherals: () => boolean
  /** 取消主胶囊悬停展开计时器。 */
  cancelHover: () => void
  /** 触发胶囊原位反馈。 */
  showFeedback: (kind: string, customLabel?: string, customTooltip?: string, urgent?: boolean) => void
  /** 组件是否已卸载。 */
  isDisposed: () => boolean
}

/**
 * 纯 Orca 无头双账号同心环、一键切号微卡状态与按需 Provider 订阅需求同步。
 */
export function useOrcaAccounts(options: UseOrcaAccountsOptions) {
  const {
    isDesktop,
    expanded,
    orcaAccountCardOpen,
    isOrcaQuickCardOpen,
    isTucked,
    blockingApproval,
    isShowQuickOcr,
    isActivePulseBanner,
    hoveringQuickAction,
    barWindowVisible,
    getTelemetryPrefs,
    isShowPeripherals,
    cancelHover,
    showFeedback,
    isDisposed
  } = options

  const orcaAccountsSnapshot = ref<OrcaAccountsSnapshot>(
    isDesktop
      ? { available: false, accounts: [], activeAccountId: null, checkedAtMs: 0, error: null }
      : { available: true, accounts: PREVIEW_ORCA_ACCOUNTS, activeAccountId: 'preview-orca-1', checkedAtMs: Date.now(), error: null }
  )
  const switchingOrcaAccountId = ref('')
  const refreshingOrcaAccounts = ref(false)
  let orcaRingHoverTimer: ReturnType<typeof setTimeout> | undefined
  let stopOrcaAccounts: (() => void) | undefined

  const showOrcaAccountsPref = computed(() => state.ui.islandAppearance.showOrcaAccounts !== false)
  const trackedOrcaAccounts = computed<OrcaAccountItem[]>(() => {
    if (!showOrcaAccountsPref.value) return []
    return resolveDisplayedOrcaAccounts(
      orcaAccountsSnapshot.value.accounts,
      state.ui.islandAppearance.orcaTrackedAccountIds
    )
  })
  const activeOrcaAccount = computed<OrcaAccountItem | null>(() =>
    trackedOrcaAccounts.value.find(item => item.active) ?? trackedOrcaAccounts.value[0] ?? null
  )
  const standbyOrcaAccount = computed<OrcaAccountItem | null>(() => {
    const primary = activeOrcaAccount.value
    return trackedOrcaAccounts.value.find(item => item.id !== primary?.id) ?? null
  })
  const showOrcaAccountRing = computed(() =>
    !expanded.value &&
    !isTucked() &&
    !blockingApproval.value &&
    !isShowQuickOcr() &&
    !isActivePulseBanner() &&
    trackedOrcaAccounts.value.length > 0
  )

  function cancelOrcaRingHover(): void {
    clearTimeout(orcaRingHoverTimer)
    orcaRingHoverTimer = undefined
  }

  function toggleOrcaAccountCard(): void {
    if (expanded.value || isTucked() || blockingApproval.value || !trackedOrcaAccounts.value.length) return
    cancelHover()
    cancelOrcaRingHover()
    orcaAccountCardOpen.value = !orcaAccountCardOpen.value
  }

  function onOrcaRingHoverEnter(): void {
    // 若用户刚主动展开 Orca 任务速览微卡，严禁邻近双账号环悬停定时器劫持接管
    if (isOrcaQuickCardOpen?.()) {
      cancelHover()
      cancelOrcaRingHover()
      return
    }
    hoveringQuickAction.value = true
    cancelHover()
    if (orcaAccountCardOpen.value || expanded.value || isTucked()) return
    cancelOrcaRingHover()
    orcaRingHoverTimer = setTimeout(() => {
      orcaRingHoverTimer = undefined
      if (
        !isOrcaQuickCardOpen?.() &&
        !expanded.value &&
        !isTucked() &&
        hoveringQuickAction.value &&
        trackedOrcaAccounts.value.length
      ) {
        orcaAccountCardOpen.value = true
      }
    }, 180)
  }

  function onOrcaRingHoverLeave(): void {
    cancelOrcaRingHover()
    hoveringQuickAction.value = false
  }

  function formatOrcaAccountQuotaLine(account: OrcaAccountItem): string {
    const q = account.quota
    if (q.isFetching || q.readingStatus === 'fetching') return '额度读取中'
    if (q.readingStatus === 'error') {
      return account.quota.source === 'official' ? '额度读取失败（显示缓存）' : '额度读取失败'
    }
    if (q.rateLimited) return q.resetLabel || '限额冷却中'
    if (q.source === 'official' && q.fiveHourPercent !== null) {
      const fiveRem = Math.max(0, Math.min(100, Math.round(100 - q.fiveHourPercent)))
      const seven = q.sevenDayPercent !== null
        ? ` · 7d 剩 ${Math.max(0, Math.min(100, Math.round(100 - q.sevenDayPercent)))}%`
        : ''
      return `5h 剩 ${fiveRem}%${seven}`
    }
    if (q.localFiveHourSteps > 0 || q.localSevenDaySteps > 0) {
      return `本地 5h:${q.localFiveHourSteps} · 7d:${q.localSevenDaySteps}`
    }
    return q.resetLabel || (account.active ? '本地统计' : '备用可用')
  }

  function applyOrcaSnapshot(snap: OrcaAccountsSnapshot | null): void {
    if (!snap) return
    const cached = orcaAccountsSnapshot.value
    if (snap.accounts.length > 0 || cached.accounts.length === 0 || (snap.available && !snap.error)) {
      orcaAccountsSnapshot.value = snap
      return
    }
    orcaAccountsSnapshot.value = {
      ...cached,
      available: true,
      checkedAtMs: snap.checkedAtMs || cached.checkedAtMs,
      error: snap.error || '刷新 Orca 账号失败'
    }
  }

  async function handleRefreshOrcaAccounts(): Promise<void> {
    if (refreshingOrcaAccounts.value) return
    refreshingOrcaAccounts.value = true
    try {
      if (!isDesktop) {
        orcaAccountsSnapshot.value = { ...orcaAccountsSnapshot.value, checkedAtMs: Date.now() }
        return
      }
      const snap = await refreshOrcaAccounts()
      if (snap && !isDisposed()) {
        // 刷新失败或返回空列表时保留已有缓存列表，避免短暂超时/异常误清空界面账号卡片。
        if (snap.accounts.length > 0 || orcaAccountsSnapshot.value.accounts.length === 0) {
          orcaAccountsSnapshot.value = snap
        } else {
          orcaAccountsSnapshot.value = {
            ...orcaAccountsSnapshot.value,
            checkedAtMs: snap.checkedAtMs,
            error: snap.error
          }
        }
        // 无论首次空列表还是已有缓存，只要刷新携带错误均给出内联反馈。
        if (snap.error) {
          showFeedback('app-error', '刷新 Orca 账号失败', snap.error)
        }
      }
    } catch (error) {
      if (!isDisposed()) {
        orcaAccountsSnapshot.value = {
          ...orcaAccountsSnapshot.value,
          checkedAtMs: Date.now(),
          error: String(error)
        }
      }
      showFeedback('app-error', '刷新 Orca 账号失败', String(error))
    } finally {
      refreshingOrcaAccounts.value = false
    }
  }

  async function handleSwitchOrcaAccount(account: OrcaAccountItem): Promise<void> {
    if (account.active || switchingOrcaAccountId.value) return
    switchingOrcaAccountId.value = account.id
    try {
      if (!isDesktop) {
        orcaAccountsSnapshot.value = {
          ...orcaAccountsSnapshot.value,
          activeAccountId: account.id,
          accounts: orcaAccountsSnapshot.value.accounts.map(item => ({
            ...item,
            active: item.id === account.id,
            selected: item.id === account.id
          }))
        }
        orcaAccountCardOpen.value = false
        showFeedback('copied', `已切至 ${account.shortLabel}`, `预览模拟无头切号：${account.email}`)
        return
      }
      const snap = await selectOrcaAccount(account.id)
      if (snap && !isDisposed()) {
        // 若后端切号成功但二次列表刷新受限，保留已有账号列表避免前端卡片被误清空
        if (snap.accounts.length > 0 || orcaAccountsSnapshot.value.accounts.length === 0) {
          orcaAccountsSnapshot.value = snap
        }
      }
      orcaAccountCardOpen.value = false
      if (snap?.error) {
        showFeedback('app-error', `已切至 ${account.shortLabel}（刷新受限）`, snap.error)
      } else {
        showFeedback('copied', `已切至 ${account.shortLabel}`, `Orca 已无头切换至 ${account.email}`)
      }
    } catch (error) {
      showFeedback('app-error', 'Orca 切号失败', String(error))
    } finally {
      switchingOrcaAccountId.value = ''
    }
  }

  // 同步按需 Provider 订阅需求给 Rust 后端，细线态、托盘隐藏或关闭对应维度时彻底跳过昂贵采集调用。
  let lastProviderDemandKey = ''
  let providerDemandSeq = 0
  watch(
    () => {
      const tuckedNow = isTucked()
      const prefs = getTelemetryPrefs()
      return {
        barVisible: barWindowVisible.value,
        tucked: tuckedNow,
        expanded: expanded.value,
        wantNet: prefs.telemetryMode !== 'off' && prefs.telemetryNet && !tuckedNow,
        wantCpu: prefs.telemetryMode !== 'off' && prefs.telemetryCpu && !tuckedNow,
        wantGpu: prefs.telemetryMode !== 'off' && prefs.telemetryGpu && !tuckedNow,
        wantMemory: prefs.telemetryMode !== 'off' && prefs.telemetryMemory && !tuckedNow,
        wantPeripherals: isShowPeripherals(),
        wantOrcaAccounts: showOrcaAccountsPref.value && !tuckedNow
      }
    },
    demand => {
      if (!isDesktop) return
      const key = JSON.stringify(demand)
      if (key === lastProviderDemandKey) return
      lastProviderDemandKey = key
      providerDemandSeq += 1
      void syncProviderDemand({ ...demand, seq: providerDemandSeq })
    },
    { immediate: true }
  )

  onMounted(() => {
    if (!isDesktop) return
    void fetchOrcaAccountsSnapshot().then(snap => {
      if (snap && !isDisposed()) applyOrcaSnapshot(snap)
    }).catch(() => {})
    void listenHost<OrcaAccountsSnapshot>('island-orca-accounts', snap => {
      if (snap && !isDisposed()) applyOrcaSnapshot(snap)
    }).then(off => {
      if (isDisposed()) off()
      else stopOrcaAccounts = off
    }).catch(() => {})
  })

  onBeforeUnmount(() => {
    cancelOrcaRingHover()
    stopOrcaAccounts?.()
  })

  return {
    orcaAccountsSnapshot,
    orcaAccountCardOpen,
    switchingOrcaAccountId,
    refreshingOrcaAccounts,
    showOrcaAccountsPref,
    trackedOrcaAccounts,
    activeOrcaAccount,
    standbyOrcaAccount,
    showOrcaAccountRing,
    cancelOrcaRingHover,
    toggleOrcaAccountCard,
    onOrcaRingHoverEnter,
    onOrcaRingHoverLeave,
    formatOrcaAccountQuotaLine,
    handleRefreshOrcaAccounts,
    handleSwitchOrcaAccount
  }
}
