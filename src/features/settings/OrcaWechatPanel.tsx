/**
 * 通知与智能体分区专属组件：Orca 双账号同屏看板 + 微信普通提醒。
 * - Orca 开关与置顶账号选择采用轻防抖 + 原子增量命令 `setOrcaTrackedAccounts` 同步，绝不整包覆盖其他外观设置；
 * - 支持互斥串行队列与关窗/卸载/切页自动 flush，杜绝防抖窗口内丢最后一次修改；
 * - 微信提醒沿用宿主 `set_wechat_enabled` / `clear_wechat_attention` 即时通道。
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import MotionSwitch from '@/components/MotionSwitch'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'
import {
  fetchOrcaAccountsSnapshot,
  invokeHost,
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
import { pushToast, setOrcaTrackedAccounts, useActiveMotionPreset, useHubStore } from '@/store'

export interface OrcaWechatPanelHandle {
  flushPendingSync: () => void
}

function orcaQuotaFingerprint(snap: OrcaAccountsSnapshot | null): string {
  if (!snap) return ''
  return snap.accounts
    .map((acc) => {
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
  const ts =
    typeof ms === 'number' && ms > 0
      ? ms
      : typeof fallbackMs === 'number' && fallbackMs > 0
        ? fallbackMs
        : 0
  if (!ts) return '--'
  const diff = Math.max(0, Date.now() - ts)
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}小时前`
  return `${Math.floor(diff / 86_400_000)}天前`
}

function agyRowStatusText(quota: OrcaAccountQuota): string {
  if (quota.isFetching || quota.readingStatus === 'fetching') return '读取中'
  if (quota.readingStatus === 'error') return '读取失败'
  return ''
}

function formatOrcaQuotaLabel(quota: OrcaAccountQuota): string {
  switch (quota.source) {
    case 'official': {
      const fiveRem =
        quota.fiveHourPercent !== null
          ? `${Math.max(0, Math.min(100, Math.round(100 - quota.fiveHourPercent)))}%`
          : '--'
      const sevenRem =
        quota.sevenDayPercent !== null
          ? ` · 7d 剩 ${Math.max(0, Math.min(100, Math.round(100 - quota.sevenDayPercent)))}%`
          : ''
      const resetSuffix =
        quota.resetLabel && quota.resetLabel !== '官方配额' ? ` · ${quota.resetLabel}` : ''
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

export const OrcaWechatPanel = forwardRef<OrcaWechatPanelHandle>(function OrcaWechatPanel(_props, ref) {
  const storeShowOrca = useHubStore((s) => s.ui.islandAppearance.showOrcaAccounts)
  const storeTrackedIds = useHubStore((s) => s.ui.islandAppearance.orcaTrackedAccountIds)
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const wechatEnabled = useHubStore((s) => s.ui.wechatEnabled)
  const wechatStatusCode = useHubStore((s) => s.ui.wechatStatus)
  const wechatAttention = useHubStore((s) => s.ui.wechatAttention)
  const settingsOpen = useHubStore((s) => s.ui.settingsOpen)
  const motionPreset = useActiveMotionPreset()

  const [showOrcaAccounts, setShowOrcaAccounts] = useState<boolean>(() => storeShowOrca ?? true)
  const [trackedAccountIds, setTrackedAccountIds] = useState<string[]>(() =>
    normalizeTrackedAccountIds(storeTrackedIds)
  )
  const [orcaSnapshot, setOrcaSnapshot] = useState<OrcaAccountsSnapshot | null>(null)
  const [orcaLoading, setOrcaLoading] = useState(false)
  const [orcaBusy, setOrcaBusy] = useState(false)
  const [orcaSaving, setOrcaSaving] = useState(false)
  const [orcaSyncNote, setOrcaSyncNote] = useState('')
  const [orcaSyncError, setOrcaSyncError] = useState('')
  const [orcaReplaceHint, setOrcaReplaceHint] = useState('')
  const [orcaRefreshError, setOrcaRefreshError] = useState('')
  const [orcaRefreshNote, setOrcaRefreshNote] = useState('')
  const [wechatBusy, setWechatBusy] = useState(false)

  const disposedRef = useRef(false)
  const syncTimerRef = useRef<number | null>(null)
  const pendingResyncRef = useRef(false)
  const orcaSavingRef = useRef(false)
  const orcaLoadingRef = useRef(false)
  const orcaBusyRef = useRef(false)
  const showOrcaRef = useRef(showOrcaAccounts)
  showOrcaRef.current = showOrcaAccounts
  const trackedIdsRef = useRef(trackedAccountIds)
  trackedIdsRef.current = trackedAccountIds
  const orcaSnapshotRef = useRef(orcaSnapshot)
  orcaSnapshotRef.current = orcaSnapshot

  const currentOrcaKey = useCallback(
    () => JSON.stringify([showOrcaRef.current, trackedIdsRef.current]),
    []
  )
  const lastSubmittedKeyRef = useRef(JSON.stringify([showOrcaAccounts, trackedAccountIds]))

  useEffect(() => {
    if (orcaSavingRef.current || syncTimerRef.current !== null || pendingResyncRef.current) return
    const nextShow = storeShowOrca ?? true
    const nextIds = normalizeTrackedAccountIds(storeTrackedIds)
    setShowOrcaAccounts(nextShow)
    setTrackedAccountIds(nextIds)
    showOrcaRef.current = nextShow
    trackedIdsRef.current = nextIds
    lastSubmittedKeyRef.current = JSON.stringify([nextShow, nextIds])
  }, [storeShowOrca, storeTrackedIds])

  const orcaAccounts = useMemo<OrcaAccountItem[]>(
    () => orcaSnapshot?.accounts ?? [],
    [orcaSnapshot]
  )

  const orcaRefreshErrorText = orcaRefreshError || orcaSnapshot?.error || ''
  const orcaReadingError = useMemo(
    () => orcaAccounts.some((acc) => acc.quota.readingStatus === 'error' && !acc.quota.isFetching),
    [orcaAccounts]
  )
  const orcaReadingFetching = useMemo(
    () => orcaAccounts.some((acc) => acc.quota.isFetching || acc.quota.readingStatus === 'fetching'),
    [orcaAccounts]
  )
  const agyStatusIsError = Boolean(orcaRefreshErrorText) || orcaReadingError
  const agyStatusText = useMemo(() => {
    if (orcaRefreshErrorText) return `刷新失败：${orcaRefreshErrorText}`
    if (orcaReadingFetching) return 'Orca 正在读取额度，当前可能显示缓存值'
    if (orcaReadingError) return '部分账号额度读取失败，当前显示缓存值'
    if (orcaRefreshNote) return orcaRefreshNote
    return ''
  }, [orcaRefreshErrorText, orcaReadingFetching, orcaReadingError, orcaRefreshNote])
  const agyShowRetry = Boolean(orcaRefreshErrorText) || orcaReadingError

  const applyOrcaSnapshot = useCallback((snap: OrcaAccountsSnapshot | null) => {
    if (!snap) return
    setOrcaSnapshot((cached) => {
      if (
        snap.accounts.length > 0 ||
        !cached ||
        cached.accounts.length === 0 ||
        (snap.available && !snap.error)
      ) {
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

  const displayedOrcaIds = useMemo<Set<string>>(() => {
    const displayed = resolveDisplayedOrcaAccounts(orcaAccounts, trackedAccountIds)
    return new Set(displayed.map((item) => item.id))
  }, [orcaAccounts, trackedAccountIds])

  const trackedOrcaIdSet = useMemo<Set<string>>(
    () => new Set(normalizeTrackedAccountIds(trackedAccountIds)),
    [trackedAccountIds]
  )

  const wechatStatus = useMemo(() => {
    switch (wechatStatusCode) {
      case 'starting':
        return '正在注册监听'
      case 'listening':
        return '正在监听 Windows 任务栏提醒'
      case 'error':
        return '注册未成功，稍后重试'
      default:
        return '已关闭'
    }
  }, [wechatStatusCode])

  const persistOrcaPreferences = useCallback(
    async (force = false): Promise<void> => {
      if (disposedRef.current && !force) return
      if (orcaSavingRef.current) {
        pendingResyncRef.current = true
        return
      }
      const submittedKey = currentOrcaKey()
      const idsToSave = [...trackedIdsRef.current]
      const showToSave = showOrcaRef.current
      orcaSavingRef.current = true
      if (!disposedRef.current) {
        setOrcaSaving(true)
        setOrcaSyncError('')
      }
      try {
        const ok = await setOrcaTrackedAccounts(idsToSave, showToSave)
        if (ok) {
          lastSubmittedKeyRef.current = submittedKey
          if (!disposedRef.current) setOrcaSyncNote('已同步到灵动岛')
        } else if (!disposedRef.current) {
          setOrcaSyncError('同步失败，请稍后重试')
        }
      } catch (error) {
        if (!disposedRef.current) setOrcaSyncError(`同步失败：${String(error)}`)
      } finally {
        orcaSavingRef.current = false
        if (!disposedRef.current) setOrcaSaving(false)
        if (pendingResyncRef.current) {
          pendingResyncRef.current = false
          if (currentOrcaKey() !== lastSubmittedKeyRef.current) {
            void persistOrcaPreferences(force)
          }
        }
      }
    },
    [currentOrcaKey]
  )

  const scheduleOrcaSync = useCallback(() => {
    if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current)
    syncTimerRef.current = window.setTimeout(() => {
      syncTimerRef.current = null
      void persistOrcaPreferences()
    }, 180)
  }, [persistOrcaPreferences])

  const flushPendingSync = useCallback(() => {
    const hadTimer = syncTimerRef.current !== null
    if (syncTimerRef.current !== null) {
      window.clearTimeout(syncTimerRef.current)
      syncTimerRef.current = null
    }
    if (hadTimer || currentOrcaKey() !== lastSubmittedKeyRef.current) {
      void persistOrcaPreferences(true)
    }
  }, [currentOrcaKey, persistOrcaPreferences])

  const loadOrcaAccounts = useCallback(async (): Promise<void> => {
    if (orcaLoadingRef.current || orcaBusyRef.current) return
    orcaLoadingRef.current = true
    setOrcaLoading(true)
    setOrcaRefreshError('')
    try {
      const snap = await fetchOrcaAccountsSnapshot()
      if (snap) applyOrcaSnapshot(snap)
      if (snap && snap.accounts.length > 0 && !snap.error) return
      const refreshed = await refreshOrcaAccounts()
      if (refreshed) applyOrcaSnapshot(refreshed)
    } catch (error) {
      setOrcaRefreshError(String(error))
    } finally {
      orcaLoadingRef.current = false
      setOrcaLoading(false)
    }
  }, [applyOrcaSnapshot])

  function onToggleShowOrca(): void {
    const next = !showOrcaRef.current
    showOrcaRef.current = next
    setShowOrcaAccounts(next)
    scheduleOrcaSync()
    if (next && !orcaSnapshotRef.current) {
      void loadOrcaAccounts()
    }
  }

  function onToggleTrackedOrcaAccount(accountId: string): void {
    const { nextIds, replacedOldest } = toggleTrackedAccountId(
      trackedIdsRef.current,
      accountId,
      orcaAccounts.map((item) => item.id)
    )
    trackedIdsRef.current = nextIds
    setTrackedAccountIds(nextIds)
    setOrcaReplaceHint(
      replacedOldest
        ? `已自动替换最早置顶账号，当前保持最多 ${MAX_TRACKED_ORCA_ACCOUNTS} 个同屏对比`
        : ''
    )
    scheduleOrcaSync()
  }

  async function onRefreshOrcaAccounts(): Promise<void> {
    if (orcaBusyRef.current) return
    orcaBusyRef.current = true
    setOrcaBusy(true)
    setOrcaRefreshError('')
    setOrcaRefreshNote('')
    try {
      const before = orcaQuotaFingerprint(orcaSnapshotRef.current)
      const snap = await refreshOrcaAccounts()
      if (snap) {
        applyOrcaSnapshot(snap)
        setOrcaReplaceHint('')
        if (!snap.error && before) {
          const after = orcaQuotaFingerprint(snap)
          if (after === before) {
            setOrcaRefreshNote('Orca 返回缓存数据，额度未更新')
          }
        }
      }
    } catch (error) {
      const message = String(error)
      setOrcaRefreshError(message)
      setOrcaSnapshot((prev) =>
        prev
          ? {
              ...prev,
              checkedAtMs: Date.now(),
              error: message
            }
          : prev
      )
    } finally {
      orcaBusyRef.current = false
      setOrcaBusy(false)
    }
  }

  async function toggleWechat(): Promise<void> {
    if (wechatBusy) return
    setWechatBusy(true)
    try {
      await invokeHost('set_wechat_enabled', { enabled: !wechatEnabled })
    } catch (error) {
      pushToast(String(error), 'error')
    } finally {
      setWechatBusy(false)
    }
  }

  useEffect(() => {
    disposedRef.current = false
    const handlePageHide = () => flushPendingSync()
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') flushPendingSync()
    }
    window.addEventListener('pagehide', handlePageHide)
    window.addEventListener('beforeunload', handlePageHide)
    document.addEventListener('visibilitychange', handleVisibility)

    let stopOrcaAccounts: (() => void) | null = null
    void loadOrcaAccounts()
    void listenHost<OrcaAccountsSnapshot>('island-orca-accounts', (snap) => {
      if (disposedRef.current) return
      applyOrcaSnapshot(snap)
      if (!snap.error) setOrcaRefreshError('')
    })
      .then((off) => {
        if (disposedRef.current) off()
        else stopOrcaAccounts = off
      })
      .catch(() => {})

    return () => {
      flushPendingSync()
      disposedRef.current = true
      window.removeEventListener('pagehide', handlePageHide)
      window.removeEventListener('beforeunload', handlePageHide)
      document.removeEventListener('visibilitychange', handleVisibility)
      if (syncTimerRef.current !== null) {
        window.clearTimeout(syncTimerRef.current)
        syncTimerRef.current = null
      }
      stopOrcaAccounts?.()
    }
  }, [flushPendingSync, loadOrcaAccounts, applyOrcaSnapshot])

  useEffect(() => {
    if (!settingsOpen) flushPendingSync()
  }, [settingsOpen, flushPendingSync])

  useImperativeHandle(ref, () => ({ flushPendingSync }), [flushPendingSync])

  return (
    <>
      <section
        data-setting-anchor="antigravity-quota"
        className="sec-group agy-quota-section flex flex-col"
        aria-label="Antigravity 额度"
      >
        <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">
          <span>Antigravity 额度</span>
          <button
            type="button"
            className={`btn btn-sm agy-refresh-btn min-h-[26px] py-1 px-2 inline-flex items-center justify-center gap-1 shrink-0 text-sm font-medium text-ink border border-line-strong rounded-chip bg-surface-2 cursor-pointer hover:enabled:bg-[var(--hover)]${(orcaBusy || orcaLoading) && !reducedMotion ? ' is-spinning' : ''}`}
            disabled={orcaBusy || orcaLoading}
            aria-label="刷新 Antigravity 账号额度"
            onClick={() => void onRefreshOrcaAccounts()}
          >
            <Icon name="refresh" size={12} />
            <span>{orcaBusy || orcaLoading ? '刷新中' : '刷新'}</span>
          </button>
        </div>

        <div className="list-box agy-quota-box lg-glass-card rounded-card overflow-hidden">
          {orcaAccounts.length ? (
            <div className="agy-quota-list">
              {orcaAccounts.map((acc) => {
                const rowStatus = agyRowStatusText(acc.quota)
                return (
                  <div
                    key={`agy-${acc.id}`}
                    className={`agy-quota-row${acc.active ? ' is-active' : ''}`}
                  >
                    <div className="agy-account-col" title={acc.email || acc.id}>
                      <span className="agy-account-name">{accountPrefix(acc)}</span>
                      {acc.active ? <span className="tag orca-tag-active border border-transparent rounded-full py-1 px-2 shrink-0 text-xs font-medium tabular-nums text-ink-2 bg-[var(--glass-chip-bg)]">当前</span> : null}
                    </div>
                    <div className="agy-buckets-col tnum">
                      <span className="agy-bucket-group">
                        <span className="agy-bucket-label">Gemini</span>
                        <span
                          className={`agy-bucket-val ${remainingToneClass(acc.quota.geminiFiveHourPercent ?? acc.quota.fiveHourPercent)}`}
                        >
                          5h{' '}
                          {formatRemainingPct(
                            acc.quota.geminiFiveHourPercent ?? acc.quota.fiveHourPercent
                          )}
                        </span>
                        <span className="agy-bucket-sep">/</span>
                        <span
                          className={`agy-bucket-val ${remainingToneClass(acc.quota.geminiWeeklyPercent ?? acc.quota.sevenDayPercent)}`}
                        >
                          周{' '}
                          {formatRemainingPct(
                            acc.quota.geminiWeeklyPercent ?? acc.quota.sevenDayPercent
                          )}
                        </span>
                      </span>
                      <span className="agy-bucket-group">
                        <span className="agy-bucket-label">Claude/GPT</span>
                        <span
                          className={`agy-bucket-val ${remainingToneClass(acc.quota.thirdPartyFiveHourPercent)}`}
                        >
                          5h {formatRemainingPct(acc.quota.thirdPartyFiveHourPercent)}
                        </span>
                        <span className="agy-bucket-sep">/</span>
                        <span
                          className={`agy-bucket-val ${remainingToneClass(acc.quota.thirdPartyWeeklyPercent)}`}
                        >
                          周 {formatRemainingPct(acc.quota.thirdPartyWeeklyPercent)}
                        </span>
                      </span>
                    </div>
                    <span className="agy-updated-col tnum">
                      <span>{formatUpdatedAge(acc.quota.updatedAtMs, orcaSnapshot?.checkedAtMs)}</span>
                      {rowStatus ? (
                        <span
                          className={`agy-row-status${acc.quota.readingStatus === 'error' && !acc.quota.isFetching ? ' is-error' : ''}`}
                          title={acc.quota.readingError || ''}
                        >
                          {rowStatus}
                        </span>
                      ) : null}
                    </span>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="agy-quota-empty" role="status">
              <span className="hint hint-flush my-1 text-sm text-ink-3 leading-[1.5] break-words !m-0">{orcaLoading ? '读取中…' : '暂无账号'}</span>
            </div>
          )}

          {agyStatusText ? (
            <div
              className={`agy-refresh-status${agyStatusIsError ? ' is-error' : ''}`}
              role="status"
              aria-live="polite"
            >
              <span className="agy-refresh-status-text" title={orcaRefreshErrorText || agyStatusText}>
                {agyStatusText}
              </span>
              {agyShowRetry ? (
                <button
                  type="button"
                  className="agy-retry-btn"
                  disabled={orcaBusy || orcaLoading}
                  aria-label="重试刷新 Antigravity 账号额度"
                  onClick={() => void onRefreshOrcaAccounts()}
                >
                  重试
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>

      <section
        data-setting-anchor="orca-accounts"
        className="sec-group orca-section flex flex-col"
        aria-label="Orca 双账号看板"
      >
        <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">
          <span>Orca 双账号同屏看板</span>
          {orcaSaving || orcaSyncNote ? (
            <span className="save-mode text-xs text-ink-3 font-normal">{orcaSaving ? '同步中…' : orcaSyncNote}</span>
          ) : null}
        </div>

        <div className="list-box lg-glass-card rounded-card overflow-hidden">
          <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
            <span className="set-label text-base font-medium text-ink whitespace-nowrap">胶囊显示 Orca 双账号状态环</span>
            <MotionSwitch
              checked={showOrcaAccounts}
              label="胶囊显示 Orca 双账号状态环"
              onToggle={onToggleShowOrca}
            />
          </div>
          {orcaSyncError ? (
            <p className="inline-feedback error orca-sync-err my-2 py-2 px-3 bg-[var(--glass-chip-bg)] border border-line border-l-2 border-l-current rounded-chip text-sm text-ink-2 break-words" role="alert">
              {orcaSyncError}
            </p>
          ) : null}
          <GsapPresence
            initial={reducedMotion ? false : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
            transition={reducedMotion ? INSTANT_TRANSITION : motionPreset.popTransition}
          >
            {showOrcaAccounts ? (
              <div key="orca-accounts-panel" className="orca-accounts-panel">
                <div className="orca-accounts-toolbar">
                  <span className="hint hint-flush my-1 text-sm text-ink-3 leading-[1.5] break-words !m-0">最多置顶 2 个账号</span>
                  <div className="orca-accounts-actions">
                    <button
                      type="button"
                      className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                      disabled={orcaBusy || orcaLoading}
                      onClick={() => void onRefreshOrcaAccounts()}
                    >
                      {orcaBusy ? '刷新中…' : '刷新账号'}
                    </button>
                  </div>
                </div>
                {orcaReplaceHint ? (
                  <p className="inline-feedback my-2 py-2 px-3 bg-[var(--glass-chip-bg)] border border-line border-l-2 border-l-current rounded-chip text-sm text-ink-2 break-words" role="status">
                    {orcaReplaceHint}
                  </p>
                ) : null}
                {orcaAccounts.length ? (
                  <div className="orca-accounts-list" role="group" aria-label="置顶对比的 Orca 账号">
                    {orcaAccounts.map((acc) => {
                      const isTracked = trackedOrcaIdSet.has(acc.id)
                      const isDisplayed = displayedOrcaIds.has(acc.id)
                      return (
                        <label
                          key={acc.id}
                          className={`orca-account-row${isTracked ? ' is-tracked' : ''}${isDisplayed ? ' is-displayed' : ''}`}
                        >
                          <input
                            type="checkbox"
                            className="orca-account-check"
                            checked={isTracked}
                            onChange={() => onToggleTrackedOrcaAccount(acc.id)}
                          />
                          <span className="orca-account-main">
                            <span className="orca-account-title">
                              <span className="orca-account-email">
                                {acc.email || acc.shortLabel || acc.id}
                              </span>
                              {acc.active ? <span className="tag orca-tag-active border border-transparent rounded-full py-1 px-2 shrink-0 text-xs font-medium tabular-nums text-ink-2 bg-[var(--glass-chip-bg)]">当前使用</span> : null}
                              {isTracked ? (
                                <span className="tag orca-tag-pinned border border-transparent rounded-full py-1 px-2 shrink-0 text-xs font-medium tabular-nums text-ink-2 bg-[var(--glass-chip-bg)]">已置顶</span>
                              ) : isDisplayed ? (
                                <span className="tag border border-transparent rounded-full py-1 px-2 shrink-0 text-xs font-medium tabular-nums text-ink-2 bg-[var(--glass-chip-bg)]">默认展示</span>
                              ) : null}
                            </span>
                            <span className="orca-account-meta">
                              <span>{formatOrcaQuotaLabel(acc.quota)}</span>
                              {acc.quota.source === 'official' && acc.quota.resetLabel ? (
                                <span> · {acc.quota.resetLabel}</span>
                              ) : acc.quota.rateLimited && acc.quota.source !== 'cooldown' ? (
                                <span> · 限流冷却中</span>
                              ) : null}
                            </span>
                          </span>
                        </label>
                      )
                    })}
                  </div>
                ) : (
                  <div className="orca-accounts-empty" role="status">
                    <p className="hint hint-flush my-1 text-sm text-ink-3 leading-[1.5] break-words !m-0">
                      {orcaLoading ? '读取中…' : '暂未检测到 Orca 账号'}
                    </p>
                    {orcaSnapshot?.error ? (
                      <p className="hint orca-error-hint my-1 text-sm text-ink-3 leading-[1.5] break-words">{orcaSnapshot.error}</p>
                    ) : null}
                  </div>
                )}
              </div>
            ) : null}
          </GsapPresence>
        </div>
      </section>

      <section data-setting-anchor="wechat-reminder" className="sec-group flex flex-col" aria-label="微信普通提醒">
        <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">微信提醒</div>
        <div className="list-box lg-glass-card rounded-card overflow-hidden">
          <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
            <span className="set-text flex-1 min-w-0 flex flex-col gap-px">
              <span className="set-label text-base font-medium text-ink whitespace-nowrap">微信普通提醒</span>
              <span className="set-desc text-xs font-normal text-ink-3 leading-[1.45] break-words" role="status">
                {wechatStatus}
              </span>
            </span>
            <MotionSwitch
              checked={wechatEnabled}
              disabled={wechatBusy}
              label="接收微信普通提醒"
              onToggle={() => void toggleWechat()}
            />
          </div>
          {wechatAttention ? (
            <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
              <span className="set-label text-base font-medium text-ink whitespace-nowrap">当前有待关注红点</span>
              <button
                type="button"
                className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                onClick={() =>
                  void invokeHost('clear_wechat_attention').catch((error) =>
                    pushToast(String(error), 'error')
                  )
                }
              >
                清除待关注
              </button>
            </div>
          ) : null}
        </div>
      </section>
    </>
  )
})

export default OrcaWechatPanel
