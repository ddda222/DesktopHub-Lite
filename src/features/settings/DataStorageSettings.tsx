import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import GsapPresence from '@/components/GsapPresence'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'
import { invokeHost } from '@/lib/desktop/desktop'
import { useActiveMotionPreset, useHubStore } from '@/store'

export interface DataDirSummary {
  exists: boolean
  hasMeaningfulData: boolean
  appCount: number
  categoryCount: number
  clipCount: number
  clipImageCount: number
  snippetCount: number
  mailAccountCount: number
  shelfCount: number
  audioProfileCount: number
  hasTranslationConfig: boolean
  hasUiPreferences: boolean
  hasShortcuts: boolean
  iconCacheCount: number
  totalFiles: number
  totalBytes: number
  corruptedFiles: string[]
}

export interface CandidateOldDir {
  path: string
  label: string
  summary: DataDirSummary
}

export interface BackupRecord {
  path: string
  name: string
  kind: 'config' | 'migration' | string
  modifiedMs: number
  totalFiles: number
  totalBytes: number
}

export interface DataStorageStatus {
  currentDir: string
  defaultSharedDir: string
  mode: 'shared' | 'legacy_portable' | 'isolated' | 'env' | string
  pendingRestart: boolean
  autoMigratedFrom?: string | null
  autoMigratedFiles?: number
  currentSummary: DataDirSummary
  candidates: CandidateOldDir[]
  backups: BackupRecord[]
}

export interface QuickDataPrompt {
  kind: 'legacy' | 'empty-with-candidates'
  title: string
  detail: string
  buttonLabel: string
  targetOrSourcePath: string
}

export interface SwitchDataDirPreview {
  currentDir: string
  targetDir: string
  targetExists: boolean
  targetHasData: boolean
  currentSummary: DataDirSummary
  targetSummary: DataDirSummary
}

export interface ImportOldDataPreview {
  sourceDir: string
  currentDir: string
  sourceSummary: DataDirSummary
  currentSummary: DataDirSummary
}

export interface DataStorageSettingsHandle {
  triggerQuickMigration: () => Promise<void>
}

export interface DataStorageSettingsProps {
  blocked: boolean
  onQuickPrompt?: (value: QuickDataPrompt | null) => void
  onSummaryChange?: (value: string) => void
}

const MODE_LABELS: Record<string, string> = {
  shared: '跨版本共享',
  legacy_portable: '旧版随包目录',
  isolated: '便携隔离模式',
  env: '环境变量指定',
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function formatBackupTime(ms: number): string {
  if (!ms) return '未知时间'
  const date = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const DataStorageSettings = forwardRef<DataStorageSettingsHandle, DataStorageSettingsProps>(
  function DataStorageSettings({ blocked, onQuickPrompt, onSummaryChange }, ref) {
    const settingsOpen = useHubStore((s) => s.ui.settingsOpen)
    const islandReducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
    const activeMotionPreset = useActiveMotionPreset()

    const [status, setStatus] = useState<DataStorageStatus | null>(null)
    const [loading, setLoading] = useState(false)
    const [busy, setBusy] = useState<
      'open' | 'pick-switch' | 'pick-import' | 'apply' | 'restart' | 'delete' | null
    >(null)
    const [feedback, setFeedback] = useState('')
    const [failed, setFailed] = useState(false)
    const [restartInfo, setRestartInfo] = useState<{ message: string; backupDir?: string | null } | null>(
      null,
    )
    const [confirmDeleteOldPath, setConfirmDeleteOldPath] = useState<string | null>(null)
    const [confirmDeleteBackupPath, setConfirmDeleteBackupPath] = useState<string | null>(null)
    const [confirmClearAllBackups, setConfirmClearAllBackups] = useState(false)

    const [switchPreview, setSwitchPreview] = useState<SwitchDataDirPreview | null>(null)
    const [importPreview, setImportPreview] = useState<ImportOldDataPreview | null>(null)

    const previewHeadingRef = useRef<HTMLHeadingElement | null>(null)
    const previewBoxRef = useRef<HTMLDivElement | null>(null)
    const rootSectionRef = useRef<HTMLElement | null>(null)

    const modeLabel = MODE_LABELS[status?.mode ?? ''] ?? '本机目录'

    const showLegacyUpgradeBanner = useMemo(() => {
      if (!status || status.mode !== 'legacy_portable') return false
      return status.currentDir.trim().toLowerCase() !== status.defaultSharedDir.trim().toLowerCase()
    }, [status])

    const cleanCandidates = useMemo(
      () => (status?.candidates ?? []).filter((item) => item.summary.corruptedFiles.length === 0),
      [status],
    )

    const bestCandidate = cleanCandidates[0] ?? status?.candidates[0] ?? null
    const hasPendingRestart = Boolean(restartInfo || status?.pendingRestart)

    const showEmptyCandidateBanner = useMemo(() => {
      if (!status || status.mode !== 'shared' || status.autoMigratedFrom || hasPendingRestart) {
        return false
      }
      const nearlyEmpty =
        !status.currentSummary.hasMeaningfulData ||
        (status.currentSummary.appCount <= 8 &&
          status.currentSummary.clipCount === 0 &&
          status.currentSummary.snippetCount === 0)
      return nearlyEmpty && cleanCandidates.length > 0
    }, [status, hasPendingRestart, cleanCandidates.length])

    const quickPrompt = useMemo<QuickDataPrompt | null>(() => {
      if (!status || hasPendingRestart) return null
      if (showLegacyUpgradeBanner) {
        return {
          kind: 'legacy',
          title: '当前仍在使用旧版随包目录',
          detail: '迁至共享目录，更新不丢数据',
          buttonLabel: `迁移到 ${status.defaultSharedDir}`,
          targetOrSourcePath: status.defaultSharedDir,
        }
      }
      if (showEmptyCandidateBanner && cleanCandidates[0]) {
        const best = cleanCandidates[0]
        return {
          kind: 'empty-with-candidates',
          title: '本机发现旧版完整数据',
          detail: `${best.label} · ${best.summary.totalFiles} 文件`,
          buttonLabel: '立即查看并搬入',
          targetOrSourcePath: best.path,
        }
      }
      return null
    }, [status, hasPendingRestart, showLegacyUpgradeBanner, showEmptyCandidateBanner, cleanCandidates])

    useEffect(() => {
      onQuickPrompt?.(quickPrompt)
    }, [quickPrompt, onQuickPrompt])

    useEffect(() => {
      if (!status) {
        onSummaryChange?.('')
        return
      }
      const segs = status.currentDir.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean)
      const leaf = segs.at(-1) || status.currentDir
      onSummaryChange?.(`${leaf} · ${formatBytes(status.currentSummary.totalBytes)}`)
    }, [status, onSummaryChange])

    const switchHasCorruption = useMemo(() => {
      if (!switchPreview) return false
      return (
        switchPreview.currentSummary.corruptedFiles.length > 0 ||
        switchPreview.targetSummary.corruptedFiles.length > 0
      )
    }, [switchPreview])

    const importHasCorruption = useMemo(() => {
      if (!importPreview) return false
      return importPreview.sourceSummary.corruptedFiles.length > 0
    }, [importPreview])

    const clearPreviews = useCallback(() => {
      setSwitchPreview(null)
      setImportPreview(null)
      setConfirmDeleteOldPath(null)
      setConfirmDeleteBackupPath(null)
      setConfirmClearAllBackups(false)
    }, [])

    const focusPreview = useCallback(() => {
      requestAnimationFrame(() => {
        previewBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
        previewHeadingRef.current?.focus({ preventScroll: true })
      })
    }, [])

    const loadStatus = useCallback(async () => {
      setLoading(true)
      try {
        const next = await invokeHost<DataStorageStatus>('get_data_storage_status')
        setStatus(next)
      } catch (error) {
        setFailed(true)
        setFeedback(`无法读取数据目录状态：${String(error)}`)
      } finally {
        setLoading(false)
      }
    }, [])

    const confirmDeleteOldDir = useCallback(
      async (targetDir: string) => {
        if (busy || hasPendingRestart) return
        setBusy('delete')
        setFeedback('')
        setFailed(false)
        try {
          const removed = await invokeHost<number>('delete_old_data_dir', { targetDir })
          await loadStatus()
          setFeedback(`已从磁盘清理 ${removed} 个旧配置文件，并移除该历史记录。`)
          setConfirmDeleteOldPath(null)
        } catch (error) {
          setFailed(true)
          setFeedback(`删除旧配置失败：${String(error)}`)
        } finally {
          setBusy(null)
        }
      },
      [busy, hasPendingRestart, loadStatus],
    )

    const confirmDeleteBackup = useCallback(
      async (backupPath: string) => {
        if (busy) return
        setBusy('delete')
        setFeedback('')
        setFailed(false)
        try {
          await invokeHost<number>('delete_data_backup', { backupPath, clearAll: false })
          await loadStatus()
          setFeedback('已删除该历史备份。')
          setConfirmDeleteBackupPath(null)
        } catch (error) {
          setFailed(true)
          setFeedback(`删除备份失败：${String(error)}`)
        } finally {
          setBusy(null)
        }
      },
      [busy, loadStatus],
    )

    const confirmClearBackups = useCallback(async () => {
      if (busy) return
      setBusy('delete')
      setFeedback('')
      setFailed(false)
      try {
        const removed = await invokeHost<number>('delete_data_backup', {
          backupPath: null,
          clearAll: true,
        })
        await loadStatus()
        setFeedback(`已清空全部历史备份（共删除 ${removed} 个文件）。`)
        setConfirmClearAllBackups(false)
        setConfirmDeleteBackupPath(null)
      } catch (error) {
        setFailed(true)
        setFeedback(`清空历史备份失败：${String(error)}`)
      } finally {
        setBusy(null)
      }
    }, [busy, loadStatus])

    const openCurrentDir = useCallback(async () => {
      if (busy) return
      setBusy('open')
      setFailed(false)
      try {
        await invokeHost('open_current_data_dir')
      } catch (error) {
        setFailed(true)
        setFeedback(String(error))
      } finally {
        setBusy(null)
      }
    }, [busy])

    const startPickSwitch = useCallback(async () => {
      if (busy || hasPendingRestart) return
      clearPreviews()
      setFeedback('')
      setFailed(false)
      setBusy('pick-switch')
      try {
        const result = await invokeHost<SwitchDataDirPreview | null>('pick_data_dir_for_switch')
        if (result) {
          setSwitchPreview(result)
          focusPreview()
        } else {
          setFeedback('已取消更改目录')
        }
      } catch (error) {
        setFailed(true)
        setFeedback(String(error))
      } finally {
        setBusy(null)
      }
    }, [busy, hasPendingRestart, clearPreviews, focusPreview])

    const previewSwitchTo = useCallback(
      async (targetDir: string) => {
        if (busy || hasPendingRestart || !targetDir) return
        clearPreviews()
        setFeedback('')
        setFailed(false)
        setBusy('pick-switch')
        try {
          const result = await invokeHost<SwitchDataDirPreview>('preview_switch_data_dir', {
            targetDir,
          })
          setSwitchPreview(result)
          focusPreview()
        } catch (error) {
          setFailed(true)
          setFeedback(String(error))
        } finally {
          setBusy(null)
        }
      },
      [busy, hasPendingRestart, clearPreviews, focusPreview],
    )

    const confirmSwitch = useCallback(
      async (strategy: 'copy_current' | 'use_existing') => {
        if (!switchPreview || busy || hasPendingRestart) return
        setBusy('apply')
        setFeedback('')
        setFailed(false)
        try {
          const res = await invokeHost<{
            targetDir: string
            strategy: string
            copiedFiles: number
            backupDir?: string | null
          }>('apply_switch_data_dir', {
            targetDir: switchPreview.targetDir,
            strategy,
          })
          setSwitchPreview(null)
          const desc =
            res.strategy === 'copy_current'
              ? `已将当前 ${res.copiedFiles} 个数据文件迁移并切换至 ${res.targetDir}`
              : `已直接切换共享目录至 ${res.targetDir}`
          setRestartInfo({ message: `${desc}，重启后生效。`, backupDir: res.backupDir })
          await loadStatus()
        } catch (error) {
          setFailed(true)
          setFeedback(String(error))
        } finally {
          setBusy(null)
        }
      },
      [switchPreview, busy, hasPendingRestart, loadStatus],
    )

    const startPickImport = useCallback(async () => {
      if (busy || hasPendingRestart) return
      clearPreviews()
      setFeedback('')
      setFailed(false)
      setBusy('pick-import')
      try {
        const result = await invokeHost<ImportOldDataPreview | null>('pick_old_data_dir_for_import')
        if (result) {
          setImportPreview(result)
          focusPreview()
        } else {
          setFeedback('已取消选择旧版目录')
        }
      } catch (error) {
        setFailed(true)
        setFeedback(String(error))
      } finally {
        setBusy(null)
      }
    }, [busy, hasPendingRestart, clearPreviews, focusPreview])

    const previewImportFrom = useCallback(
      async (sourceDir: string) => {
        if (busy || hasPendingRestart || !sourceDir) return
        clearPreviews()
        setFeedback('')
        setFailed(false)
        setBusy('pick-import')
        try {
          const result = await invokeHost<ImportOldDataPreview>('preview_old_data_import', {
            sourceDir,
          })
          setImportPreview(result)
          focusPreview()
        } catch (error) {
          setFailed(true)
          setFeedback(String(error))
        } finally {
          setBusy(null)
        }
      },
      [busy, hasPendingRestart, clearPreviews, focusPreview],
    )

    const confirmImport = useCallback(async () => {
      if (!importPreview || busy || hasPendingRestart) return
      setBusy('apply')
      setFeedback('')
      setFailed(false)
      try {
        const res = await invokeHost<{
          sourceDir: string
          copiedFiles: number
          backupDir?: string | null
        }>('apply_old_data_import', {
          sourceDir: importPreview.sourceDir,
        })
        setImportPreview(null)
        setRestartInfo({
          message: `已从旧版目录完整导入 ${res.copiedFiles} 个文件，重启后立即生效。`,
          backupDir: res.backupDir,
        })
        await loadStatus()
      } catch (error) {
        setFailed(true)
        setFeedback(String(error))
      } finally {
        setBusy(null)
      }
    }, [importPreview, busy, hasPendingRestart, loadStatus])

    const triggerQuickMigration = useCallback(async () => {
      rootSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      if (showLegacyUpgradeBanner && status) {
        await previewSwitchTo(status.defaultSharedDir)
      } else if (bestCandidate) {
        await previewImportFrom(bestCandidate.path)
      }
    }, [showLegacyUpgradeBanner, status, bestCandidate, previewSwitchTo, previewImportFrom])

    useImperativeHandle(
      ref,
      () => ({
        triggerQuickMigration,
      }),
      [triggerQuickMigration],
    )

    const restartNow = useCallback(async () => {
      if (busy) return
      setBusy('restart')
      setFailed(false)
      try {
        await invokeHost('restart_for_data_change')
      } catch (error) {
        setFailed(true)
        setFeedback(`无法重启程序：${String(error)}`)
        setBusy(null)
      }
    }, [busy])

    useEffect(() => {
      void loadStatus()
    }, [loadStatus])

    useEffect(() => {
      if (settingsOpen) {
        void loadStatus()
      } else {
        clearPreviews()
      }
    }, [settingsOpen, loadStatus, clearPreviews])

    const presenceTransition = islandReducedMotion ? INSTANT_TRANSITION : activeMotionPreset.popTransition

    return (
      <section
        ref={rootSectionRef}
        className="data-storage mb-3"
        aria-labelledby="data-storage-title"
        aria-busy={loading || Boolean(busy)}
      >
        <h4 id="data-storage-title" className="sub-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">
          数据目录与旧版迁移
          <span className="save-mode text-xs text-ink-3 font-normal">{modeLabel}</span>
        </h4>

        {status && (
          <div className="storage-card lg-glass-card p-3 rounded-tile">
            <div className="storage-head flex items-end justify-between gap-3 flex-wrap">
              <div className="storage-path-group flex-1 min-w-[180px] flex flex-col gap-1">
                <span className="field-label text-sm font-medium text-ink-2 break-words">当前数据目录</span>
                <code className="data-path-box block p-2 rounded-tile border border-line bg-surface-2 font-mono text-sm text-ink break-words">{status.currentDir}</code>
              </div>
              <button
                className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void openCurrentDir()}
              >
                打开目录
              </button>
            </div>

            <p className="summary-line mt-2 py-1 px-2 rounded-tile bg-[var(--glass-chip-bg)] text-sm leading-[1.6] text-ink-2 tabular-nums" aria-label="当前数据统计">
              应用 <b>{status.currentSummary.appCount}</b> · 剪贴板{' '}
              <b>{status.currentSummary.clipCount}</b>（图 {status.currentSummary.clipImageCount}
              ）· 短语 <b>{status.currentSummary.snippetCount}</b> · 邮箱{' '}
              <b>{status.currentSummary.mailAccountCount}</b> · 中转{' '}
              <b>{status.currentSummary.shelfCount}</b> · 共 {status.currentSummary.totalFiles} 个文件（
              {formatBytes(status.currentSummary.totalBytes)}）
            </p>

            {status.autoMigratedFrom ? (
              <div className="auto-migrated-banner lg-glass-card mt-3 p-3 rounded-tile block" role="status">
                <strong>
                  本次启动已自动迁入旧版数据（共 {status.autoMigratedFiles ?? 0} 个文件）
                </strong>
                <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">
                  来源：<code>{status.autoMigratedFrom}</code>
                </p>
              </div>
            ) : showEmptyCandidateBanner && bestCandidate ? (
              <div className="upgrade-banner lg-glass-card mt-3 p-3 rounded-tile flex items-center justify-between gap-3 flex-wrap" role="region" aria-label="旧版数据搬入建议">
                <div className="upgrade-text flex-1 min-w-[180px]">
                  <strong>本机发现旧版数据</strong>
                  <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">
                    {bestCandidate.label} · 应用 {bestCandidate.summary.appCount} · 剪贴板{' '}
                    {bestCandidate.summary.clipCount}
                  </p>
                </div>
                <button
                  className="btn btn-primary min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-accent-text !bg-accent !border-transparent !font-semibold hover:enabled:!bg-accent-hover disabled:!opacity-100 disabled:!bg-[var(--glass-chip-bg)] disabled:!text-ink-3 disabled:!border-line-strong"
                  type="button"
                  disabled={Boolean(busy) || hasPendingRestart}
                  onClick={() => void previewImportFrom(bestCandidate.path)}
                >
                  预览并搬入
                </button>
              </div>
            ) : showLegacyUpgradeBanner ? (
              <div className="upgrade-banner lg-glass-card mt-3 p-3 rounded-tile flex items-center justify-between gap-3 flex-wrap" role="region" aria-label="迁移建议">
                <div className="upgrade-text flex-1 min-w-[180px]">
                  <strong>当前为旧版随包目录</strong>
                  <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">
                    建议迁至 <code>{status.defaultSharedDir}</code>
                  </p>
                </div>
                <button
                  className="btn btn-primary min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-accent-text !bg-accent !border-transparent !font-semibold hover:enabled:!bg-accent-hover disabled:!opacity-100 disabled:!bg-[var(--glass-chip-bg)] disabled:!text-ink-3 disabled:!border-line-strong"
                  type="button"
                  disabled={Boolean(busy) || hasPendingRestart}
                  onClick={() => void previewSwitchTo(status.defaultSharedDir)}
                >
                  迁移到 {status.defaultSharedDir}
                </button>
              </div>
            ) : null}

            <div className="actions storage-actions flex flex-wrap items-center gap-2 mt-3">
              <button
                className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                type="button"
                disabled={
                  Boolean(busy) ||
                  hasPendingRestart ||
                  status.mode === 'env' ||
                  status.mode === 'isolated'
                }
                onClick={() => void startPickSwitch()}
              >
                {busy === 'pick-switch' ? '正在扫描…' : '更改数据目录…'}
              </button>
              <button
                className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                type="button"
                disabled={Boolean(busy) || hasPendingRestart}
                onClick={() => void startPickImport()}
              >
                {busy === 'pick-import' ? '正在扫描…' : '从旧版本导入数据…'}
              </button>
              <button
                className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                type="button"
                disabled={Boolean(busy) || loading}
                onClick={() => void loadStatus()}
              >
                {loading ? '扫描中…' : '重新扫描旧目录'}
              </button>
            </div>

            {status.mode === 'isolated' ? (
              <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">
                便携隔离中，删 <code>portable-isolated.flag</code> 可切回
              </p>
            ) : status.mode === 'env' ? (
              <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">
                环境变量 <code>DESKTOPHUB_LITE_DATA</code> 指定
              </p>
            ) : null}
            {blocked && <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">有未保存草稿，重启后丢弃</p>}
          </div>
        )}

        {/* 切换数据目录两步确认预览 */}
        <GsapPresence
          presentKey={switchPreview ? 'switch-preview' : null}
          initial={islandReducedMotion ? false : { opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
          transition={presenceTransition}
        >
          {switchPreview && (
            <div
              ref={previewBoxRef}
              className="migration-preview lg-glass-card mt-3 p-4 rounded-tile min-w-0 break-words"
              role="region"
              aria-label="切换数据目录预览"
            >
              <h5 ref={previewHeadingRef} tabIndex={-1}>
                确认切换共享数据目录
              </h5>
              <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">
                目标目录：<code>{switchPreview.targetDir}</code>
              </p>
              <p className="summary-line mt-2 py-1 px-2 rounded-tile bg-[var(--glass-chip-bg)] text-sm leading-[1.6] text-ink-2 tabular-nums">
                当前目录：应用 <b>{switchPreview.currentSummary.appCount}</b> · 剪贴板{' '}
                <b>{switchPreview.currentSummary.clipCount}</b> · 短语{' '}
                <b>{switchPreview.currentSummary.snippetCount}</b>
                <br />
                {switchPreview.targetHasData
                  ? `目标已有数据：应用 ${switchPreview.targetSummary.appCount} · 剪贴板 ${switchPreview.targetSummary.clipCount} · 短语 ${switchPreview.targetSummary.snippetCount}`
                  : '目标目录目前为空'}
              </p>
              {switchHasCorruption ? (
                <p className="hint error my-1 text-sm text-danger leading-[1.5] break-words" role="alert">
                  检测到损坏的配置文件（
                  {[
                    ...switchPreview.currentSummary.corruptedFiles,
                    ...switchPreview.targetSummary.corruptedFiles,
                  ].join('、')}
                  ），已禁止盲目覆盖或切换。
                </p>
              ) : switchPreview.targetHasData ? (
                <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">目标已有数据，覆盖前自动备份</p>
              ) : (
                <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">将复制当前数据，原目录保留</p>
              )}
              {blocked && !switchHasCorruption && <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">有未保存草稿，重启后丢弃</p>}
              <div className="actions flex flex-wrap items-center gap-2">
                {switchPreview.targetHasData && (
                  <button
                    className="btn btn-primary min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-accent-text !bg-accent !border-transparent !font-semibold hover:enabled:!bg-accent-hover disabled:!opacity-100 disabled:!bg-[var(--glass-chip-bg)] disabled:!text-ink-3 disabled:!border-line-strong"
                    type="button"
                    disabled={Boolean(busy) || switchPreview.targetSummary.corruptedFiles.length > 0}
                    onClick={() => void confirmSwitch('use_existing')}
                  >
                    {busy === 'apply' ? '处理中…' : '直接使用目标已有数据（不覆盖）'}
                  </button>
                )}
                <button
                  className={`btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-sm border rounded-tile cursor-pointer transition-[background,border-color,color] duration-[var(--dur-fast)] ease-[var(--ease)] ${!switchPreview.targetHasData ? 'btn-primary bg-accent text-accent-text border-transparent font-semibold hover:enabled:bg-accent-hover' : 'font-medium text-ink border-line-strong bg-surface-2 hover:enabled:bg-[var(--hover)]'}`}
                  type="button"
                  disabled={Boolean(busy) || switchHasCorruption}
                  onClick={() => void confirmSwitch('copy_current')}
                >
                  {busy === 'apply'
                    ? '正在复制迁移…'
                    : switchPreview.targetHasData
                      ? '备份目标后，用当前数据覆盖'
                      : '复制当前数据并切换'}
                </button>
                <button
                  className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={clearPreviews}
                >
                  取消
                </button>
              </div>
            </div>
          )}
        </GsapPresence>

        {/* 从旧版本完整导入两步确认预览 */}
        <GsapPresence
          presentKey={importPreview ? 'import-preview' : null}
          initial={islandReducedMotion ? false : { opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
          transition={presenceTransition}
        >
          {importPreview && (
            <div
              ref={previewBoxRef}
              className="migration-preview lg-glass-card mt-3 p-4 rounded-tile min-w-0 break-words"
              role="region"
              aria-label="旧版数据导入预览"
            >
              <h5 ref={previewHeadingRef} tabIndex={-1}>
                确认从旧版目录完整导入
              </h5>
              <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">
                来源目录：<code>{importPreview.sourceDir}</code>
              </p>
              <p className="summary-line mt-2 py-1 px-2 rounded-tile bg-[var(--glass-chip-bg)] text-sm leading-[1.6] text-ink-2 tabular-nums">
                应用 <b>{importPreview.sourceSummary.appCount}</b>（分类{' '}
                {importPreview.sourceSummary.categoryCount}）· 剪贴板{' '}
                <b>{importPreview.sourceSummary.clipCount}</b>（图{' '}
                {importPreview.sourceSummary.clipImageCount}）· 短语{' '}
                <b>{importPreview.sourceSummary.snippetCount}</b> · 邮箱{' '}
                <b>{importPreview.sourceSummary.mailAccountCount}</b> · 中转{' '}
                <b>{importPreview.sourceSummary.shelfCount}</b> · 调音台{' '}
                {importPreview.sourceSummary.audioProfileCount} · 翻译模型：
                {importPreview.sourceSummary.hasTranslationConfig ? '有' : '无'} · 外观与快捷键：
                {importPreview.sourceSummary.hasUiPreferences ||
                importPreview.sourceSummary.hasShortcuts
                  ? '有'
                  : '无'}
              </p>
              {importHasCorruption ? (
                <p className="hint error my-1 text-sm text-danger leading-[1.5] break-words" role="alert">
                  来源目录存在损坏的配置文件（
                  {importPreview.sourceSummary.corruptedFiles.join('、')}
                  ），已停止导入以避免污染当前数据。
                </p>
              ) : (
                <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">导入前自动备份当前数据</p>
              )}
              {blocked && !importHasCorruption && <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">有未保存草稿，重启后丢弃</p>}
              <div className="actions flex flex-wrap items-center gap-2">
                <button
                  className="btn btn-primary min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-accent-text !bg-accent !border-transparent !font-semibold hover:enabled:!bg-accent-hover disabled:!opacity-100 disabled:!bg-[var(--glass-chip-bg)] disabled:!text-ink-3 disabled:!border-line-strong"
                  type="button"
                  disabled={Boolean(busy) || importHasCorruption}
                  onClick={() => void confirmImport()}
                >
                  {busy === 'apply' ? '正在备份并导入…' : '备份当前并导入全部数据'}
                </button>
                <button
                  className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={clearPreviews}
                >
                  取消
                </button>
              </div>
            </div>
          )}
        </GsapPresence>

        {/* 完成迁移后的重启引导 */}
        {hasPendingRestart && (
          <div className="restart-banner lg-glass-card mt-3 p-3 rounded-tile flex items-center justify-between gap-3 flex-wrap" role="status" aria-live="polite">
            <div className="restart-copy flex-1 min-w-[200px]">
              <strong>{restartInfo?.message || '已完成变更，请重启生效'}</strong>
              {restartInfo?.backupDir && (
                <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">
                  备份：<code>{restartInfo.backupDir}</code>
                </p>
              )}
            </div>
            <button
              className="btn btn-primary min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-accent-text !bg-accent !border-transparent !font-semibold hover:enabled:!bg-accent-hover disabled:!opacity-100 disabled:!bg-[var(--glass-chip-bg)] disabled:!text-ink-3 disabled:!border-line-strong"
              type="button"
              disabled={busy === 'restart'}
              onClick={() => void restartNow()}
            >
              {busy === 'restart' ? '正在重启…' : '立即重启以应用新数据'}
            </button>
          </div>
        )}

        {status && status.candidates.length > 0 && (
          <div className="candidate-block mt-3">
            <p className="field-label text-sm font-medium text-ink-2 break-words">发现的历史目录</p>
            <ul className="candidate-list list-none mt-2 p-0 flex flex-col gap-2">
              {status.candidates.map((item) => (
                <li key={item.path} className="candidate-item lg-glass-card p-3 rounded-tile flex items-center justify-between gap-3 flex-wrap">
                  <div className="candidate-meta flex-1 min-w-[200px]">
                    <div className="candidate-title flex items-center flex-wrap gap-2 mb-1 text-base">
                      <strong>{item.label}</strong>
                      <span className="tag border border-transparent rounded-full py-1 px-2 shrink-0 text-xs font-medium tabular-nums text-ink-2 bg-[var(--glass-chip-bg)]">
                        {item.summary.totalFiles} 个文件 · {formatBytes(item.summary.totalBytes)}
                      </span>
                    </div>
                    <code className="candidate-path block p-2 rounded-tile border border-line bg-surface-2 font-mono text-sm text-ink break-words">{item.path}</code>
                    <p className="hint candidate-counts my-1 text-sm text-ink-3 leading-[1.5] break-words mt-1">
                      应用 {item.summary.appCount} · 剪贴板 {item.summary.clipCount}（图{' '}
                      {item.summary.clipImageCount}）· 短语 {item.summary.snippetCount} · 邮箱{' '}
                      {item.summary.mailAccountCount}
                    </p>
                  </div>
                  <div className="actions candidate-actions flex flex-wrap items-center gap-2">
                    <button
                      className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                      type="button"
                      disabled={Boolean(busy) || hasPendingRestart}
                      onClick={() => void previewImportFrom(item.path)}
                    >
                      预览并导入
                    </button>
                    <button
                      className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                      type="button"
                      disabled={
                        Boolean(busy) ||
                        hasPendingRestart ||
                        status.mode === 'env' ||
                        status.mode === 'isolated'
                      }
                      onClick={() => void previewSwitchTo(item.path)}
                    >
                      切换到此目录
                    </button>
                    <button
                      className="btn btn-danger min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-danger hover:enabled:!bg-danger-weak hover:enabled:!border-transparent hover:enabled:!text-danger"
                      type="button"
                      disabled={Boolean(busy) || hasPendingRestart}
                      onClick={() =>
                        setConfirmDeleteOldPath((cur) => (cur === item.path ? null : item.path))
                      }
                    >
                      删除旧配置
                    </button>
                  </div>
                  {confirmDeleteOldPath === item.path && (
                    <div className="candidate-confirm basis-full flex-1 flex items-center justify-between flex-wrap gap-2 p-2 rounded-tile bg-danger-weak border border-danger text-sm text-danger" role="alert">
                      <span>删除旧配置且不可恢复？</span>
                      <div className="actions flex flex-wrap items-center gap-2">
                        <button
                          className="btn btn-danger is-confirming min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-danger hover:enabled:!bg-danger-weak hover:enabled:!border-transparent hover:enabled:!text-danger"
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() => void confirmDeleteOldDir(item.path)}
                        >
                          {busy === 'delete' ? '正在清理…' : '确认删除'}
                        </button>
                        <button
                          className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() => setConfirmDeleteOldPath(null)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {status && status.backups.length > 0 && (
          <div className="candidate-block mt-3">
            <div className="backup-head flex items-center justify-between gap-2 flex-wrap">
              <p className="field-label text-sm font-medium text-ink-2 break-words">历史配置与迁移备份（{status.backups.length}）</p>
              {!confirmClearAllBackups ? (
                <button
                  className="btn btn-quiet-danger min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-danger"
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => {
                    setConfirmClearAllBackups(true)
                    setConfirmDeleteBackupPath(null)
                  }}
                >
                  清空全部备份
                </button>
              ) : (
                <div className="actions flex flex-wrap items-center gap-2" role="alert">
                  <button
                    className="btn btn-danger is-confirming min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-danger hover:enabled:!bg-danger-weak hover:enabled:!border-transparent hover:enabled:!text-danger"
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void confirmClearBackups()}
                  >
                    {busy === 'delete' ? '清空中…' : '确认清空全部'}
                  </button>
                  <button
                    className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => setConfirmClearAllBackups(false)}
                  >
                    取消
                  </button>
                </div>
              )}
            </div>
            <ul className="candidate-list list-none mt-2 p-0 flex flex-col gap-2">
              {status.backups.map((bak) => (
                <li key={bak.path} className="candidate-item lg-glass-card p-3 rounded-tile flex items-center justify-between gap-3 flex-wrap">
                  <div className="candidate-meta flex-1 min-w-[200px]">
                    <div className="candidate-title flex items-center flex-wrap gap-2 mb-1 text-base">
                      <strong>{bak.name}</strong>
                      <span className="tag border border-transparent rounded-full py-1 px-2 shrink-0 text-xs font-medium tabular-nums text-ink-2 bg-[var(--glass-chip-bg)]">{bak.kind === 'migration' ? '迁移备份' : '配置备份'}</span>
                      <span className="tag border border-transparent rounded-full py-1 px-2 shrink-0 text-xs font-medium tabular-nums text-ink-2 bg-[var(--glass-chip-bg)]">
                        {bak.totalFiles} 个文件 · {formatBytes(bak.totalBytes)}
                      </span>
                    </div>
                    <p className="hint candidate-counts my-1 text-sm text-ink-3 leading-[1.5] break-words mt-1">
                      备份时间：{formatBackupTime(bak.modifiedMs)} · <code>{bak.path}</code>
                    </p>
                  </div>
                  <div className="actions candidate-actions flex flex-wrap items-center gap-2">
                    {confirmDeleteBackupPath !== bak.path ? (
                      <button
                        className="btn btn-danger min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-danger hover:enabled:!bg-danger-weak hover:enabled:!border-transparent hover:enabled:!text-danger"
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => {
                          setConfirmDeleteBackupPath(bak.path)
                          setConfirmClearAllBackups(false)
                        }}
                      >
                        删除
                      </button>
                    ) : (
                      <>
                        <button
                          className="btn btn-danger is-confirming min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-danger hover:enabled:!bg-danger-weak hover:enabled:!border-transparent hover:enabled:!text-danger"
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() => void confirmDeleteBackup(bak.path)}
                        >
                          {busy === 'delete' ? '删除中…' : '确认删除'}
                        </button>
                        <button
                          className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() => setConfirmDeleteBackupPath(null)}
                        >
                          取消
                        </button>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {feedback && (
          <p className={`hint my-1 text-sm leading-[1.5] break-words ${failed ? 'error text-danger' : 'text-ink-3'}`} role="status" aria-live="polite">
            {feedback}
          </p>
        )}
      </section>
    )
  },
)

export default DataStorageSettings
