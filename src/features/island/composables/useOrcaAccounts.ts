import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
import { useHubStore } from '@/store'
import type { TelemetryPrefs } from '../telemetryReadout'

export interface UseOrcaAccountsOptions {
  expanded: boolean
  orcaAccountCardOpen: boolean
  setOrcaAccountCardOpen: (value: boolean) => void
  isOrcaQuickCardOpen?: () => boolean
  tucked: boolean
  blockingApproval: unknown
  showQuickOcr: boolean
  activePulseBanner: unknown
  hoveringQuickAction: boolean
  setHoveringQuickAction: (value: boolean) => void
  barWindowVisible: boolean
  telemetryPrefs: TelemetryPrefs
  showPeripherals: boolean
  cancelHover: () => void
  showFeedback: (kind: string, customLabel?: string, customTooltip?: string, urgent?: boolean) => void
}

/**
 * 纯 Orca 无头双账号同心环、一键切号微卡状态与按需 Provider 订阅需求同步。
 */
export function useOrcaAccounts(options: UseOrcaAccountsOptions) {
  const optsRef = useRef(options)
  optsRef.current = options

  const showOrcaAccountsPref = useHubStore((s) => s.ui.islandAppearance.showOrcaAccounts !== false)
  const orcaTrackedAccountIds = useHubStore((s) => s.ui.islandAppearance.orcaTrackedAccountIds)

  const [orcaAccountsSnapshot, setOrcaAccountsSnapshot] = useState<OrcaAccountsSnapshot>({
    available: false,
    accounts: [],
    activeAccountId: null,
    checkedAtMs: 0,
    error: null
  })
  const [switchingOrcaAccountId, setSwitchingOrcaAccountId] = useState('')
  const [refreshingOrcaAccounts, setRefreshingOrcaAccounts] = useState(false)

  const disposedRef = useRef(false)
  const ringHoverTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const lastDemandKeyRef = useRef('')
  const demandSeqRef = useRef(0)

  const trackedOrcaAccounts = useMemo<OrcaAccountItem[]>(() => {
    if (!showOrcaAccountsPref) return []
    return resolveDisplayedOrcaAccounts(orcaAccountsSnapshot.accounts, orcaTrackedAccountIds)
  }, [showOrcaAccountsPref, orcaAccountsSnapshot.accounts, orcaTrackedAccountIds])

  const activeOrcaAccount = useMemo<OrcaAccountItem | null>(
    () => trackedOrcaAccounts.find((item) => item.active) ?? trackedOrcaAccounts[0] ?? null,
    [trackedOrcaAccounts]
  )

  const standbyOrcaAccount = useMemo<OrcaAccountItem | null>(
    () => trackedOrcaAccounts.find((item) => item.id !== activeOrcaAccount?.id) ?? null,
    [trackedOrcaAccounts, activeOrcaAccount]
  )

  const showOrcaAccountRing =
    !options.expanded &&
    !options.tucked &&
    !options.blockingApproval &&
    !options.showQuickOcr &&
    !options.activePulseBanner &&
    trackedOrcaAccounts.length > 0

  const cancelOrcaRingHover = useCallback(() => {
    clearTimeout(ringHoverTimerRef.current)
    ringHoverTimerRef.current = undefined
  }, [])

  const toggleOrcaAccountCard = useCallback(() => {
    const cur = optsRef.current
    if (cur.expanded || cur.tucked || cur.blockingApproval || !trackedOrcaAccounts.length) return
    cur.cancelHover()
    cancelOrcaRingHover()
    cur.setOrcaAccountCardOpen(!cur.orcaAccountCardOpen)
  }, [trackedOrcaAccounts.length, cancelOrcaRingHover])

  const onOrcaRingHoverEnter = useCallback(() => {
    const cur = optsRef.current
    if (cur.isOrcaQuickCardOpen?.()) {
      cur.cancelHover()
      cancelOrcaRingHover()
      return
    }
    cur.setHoveringQuickAction(true)
    cur.cancelHover()
    if (cur.orcaAccountCardOpen || cur.expanded || cur.tucked) return
    cancelOrcaRingHover()
    ringHoverTimerRef.current = setTimeout(() => {
      ringHoverTimerRef.current = undefined
      const latest = optsRef.current
      if (
        !latest.isOrcaQuickCardOpen?.() &&
        !latest.expanded &&
        !latest.tucked &&
        latest.hoveringQuickAction &&
        trackedOrcaAccounts.length
      ) {
        latest.setOrcaAccountCardOpen(true)
      }
    }, 180)
  }, [cancelOrcaRingHover, trackedOrcaAccounts.length])

  const onOrcaRingHoverLeave = useCallback(() => {
    cancelOrcaRingHover()
    optsRef.current.setHoveringQuickAction(false)
  }, [cancelOrcaRingHover])

  const formatOrcaAccountQuotaLine = useCallback((account: OrcaAccountItem): string => {
    const q = account.quota
    if (q.isFetching || q.readingStatus === 'fetching') return '额度读取中'
    if (q.readingStatus === 'error') {
      return account.quota.source === 'official' ? '额度读取失败（显示缓存）' : '额度读取失败'
    }
    if (q.rateLimited) return q.resetLabel || '限额冷却中'
    if (q.source === 'official' && q.fiveHourPercent !== null) {
      const fiveRem = Math.max(0, Math.min(100, Math.round(100 - q.fiveHourPercent)))
      const seven =
        q.sevenDayPercent !== null
          ? ` · 7d 剩 ${Math.max(0, Math.min(100, Math.round(100 - q.sevenDayPercent)))}%`
          : ''
      return `5h 剩 ${fiveRem}%${seven}`
    }
    if (q.localFiveHourSteps > 0 || q.localSevenDaySteps > 0) {
      return `本地 5h:${q.localFiveHourSteps} · 7d:${q.localSevenDaySteps}`
    }
    return q.resetLabel || (account.active ? '本地统计' : '备用可用')
  }, [])

  const applyOrcaSnapshot = useCallback((snap: OrcaAccountsSnapshot | null) => {
    if (!snap) return
    setOrcaAccountsSnapshot((cached) => {
      if (snap.accounts.length > 0 || cached.accounts.length === 0 || (snap.available && !snap.error)) {
        return snap
      }
      return {
        ...cached,
        available: true,
        checkedAtMs: snap.checkedAtMs || cached.checkedAtMs,
        error: snap.error || '刷新 Orca 账号失败'
      }
    })
  }, [])

  const handleRefreshOrcaAccounts = useCallback(async () => {
    if (refreshingOrcaAccounts) return
    setRefreshingOrcaAccounts(true)
    try {
      const snap = await refreshOrcaAccounts()
      if (snap && !disposedRef.current) {
        setOrcaAccountsSnapshot((prev) =>
          snap.accounts.length > 0 || prev.accounts.length === 0
            ? snap
            : { ...prev, checkedAtMs: snap.checkedAtMs, error: snap.error }
        )
        if (snap.error) {
          optsRef.current.showFeedback('app-error', '刷新 Orca 账号失败', snap.error)
        }
      }
    } catch (error) {
      if (!disposedRef.current) {
        setOrcaAccountsSnapshot((prev) => ({
          ...prev,
          checkedAtMs: Date.now(),
          error: String(error)
        }))
      }
      optsRef.current.showFeedback('app-error', '刷新 Orca 账号失败', String(error))
    } finally {
      setRefreshingOrcaAccounts(false)
    }
  }, [refreshingOrcaAccounts])

  const handleSwitchOrcaAccount = useCallback(
    async (account: OrcaAccountItem) => {
      if (account.active || switchingOrcaAccountId) return
      setSwitchingOrcaAccountId(account.id)
      try {
        const snap = await selectOrcaAccount(account.id)
        if (snap && !disposedRef.current) {
          setOrcaAccountsSnapshot((prev) =>
            snap.accounts.length > 0 || prev.accounts.length === 0 ? snap : prev
          )
        }
        optsRef.current.setOrcaAccountCardOpen(false)
        if (snap?.error) {
          optsRef.current.showFeedback('app-error', `已切至 ${account.shortLabel}（刷新受限）`, snap.error)
        } else {
          optsRef.current.showFeedback('copied', `已切至 ${account.shortLabel}`, `Orca 已无头切换至 ${account.email}`)
        }
      } catch (error) {
        optsRef.current.showFeedback('app-error', 'Orca 切号失败', String(error))
      } finally {
        setSwitchingOrcaAccountId('')
      }
    },
    [switchingOrcaAccountId]
  )

  useEffect(() => {
    const prefs = options.telemetryPrefs
    const demand = {
      barVisible: options.barWindowVisible,
      tucked: options.tucked,
      expanded: options.expanded,
      wantNet: prefs.telemetryMode !== 'off' && prefs.telemetryNet && !options.tucked,
      wantCpu: prefs.telemetryMode !== 'off' && prefs.telemetryCpu && !options.tucked,
      wantGpu: prefs.telemetryMode !== 'off' && prefs.telemetryGpu && !options.tucked,
      wantMemory: prefs.telemetryMode !== 'off' && prefs.telemetryMemory && !options.tucked,
      wantPeripherals: options.showPeripherals,
      wantOrcaAccounts: showOrcaAccountsPref && !options.tucked
    }
    const key = JSON.stringify(demand)
    if (key === lastDemandKeyRef.current) return
    lastDemandKeyRef.current = key
    demandSeqRef.current += 1
    void syncProviderDemand({ ...demand, seq: demandSeqRef.current })
  }, [
    options.barWindowVisible,
    options.tucked,
    options.expanded,
    options.telemetryPrefs,
    options.showPeripherals,
    showOrcaAccountsPref
  ])

  useEffect(() => {
    disposedRef.current = false
    let stop: (() => void) | undefined
    void fetchOrcaAccountsSnapshot()
      .then((snap) => {
        if (snap && !disposedRef.current) applyOrcaSnapshot(snap)
      })
      .catch(() => {})
    void listenHost<OrcaAccountsSnapshot>('island-orca-accounts', (snap) => {
      if (snap && !disposedRef.current) applyOrcaSnapshot(snap)
    })
      .then((off) => {
        if (disposedRef.current) off()
        else stop = off
      })
      .catch(() => {})
    return () => {
      disposedRef.current = true
      cancelOrcaRingHover()
      stop?.()
    }
  }, [applyOrcaSnapshot, cancelOrcaRingHover])

  return {
    orcaAccountsSnapshot,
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
