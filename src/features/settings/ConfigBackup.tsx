import { useCallback, useEffect, useRef, useState } from 'react'
import Icon from '@/components/Icon'
import UiButton from '@/components/UiButton'
import { invokeHost } from '@/lib/desktop/desktop'
import {
  createDefaultImportOptions,
  exportFullBackupZip,
  formatBackupSize,
  formatBackupTimestamp,
  hasAnyImportOptionSelected,
  importFullBackupZip,
  inspectFullBackupZip,
  type FullBackupImportOptions,
  type FullBackupInspectResult,
} from '@/lib/fullBackup'
import { useHubStore } from '@/store'
import { isThemeMode, THEME_LABELS } from '@/lib/themes'
import { isMotionMode, LEGACY_MOTION_MAP, MOTION_LABELS, normalizeMotionMode } from '@/lib/motions'

export interface ConfigBackupProps {
  blocked: boolean
}

type Counts = {
  before: number
  after: number
  added: number
  removed: number
  changed: number
  reordered: boolean
}

type Preview = {
  token: string
  fileName: string
  changes: {
    apps: Counts
    categories: Counts
    preferences: { label: string; before: string; after: string }[]
    appDetails: string[]
    categoryDetails: string[]
  }
  warnings: string[]
}

const RESTORE_MODULE_OPTIONS: ReadonlyArray<{
  key: keyof FullBackupImportOptions
  label: string
}> = [
  { key: 'restoreConfigs', label: '常规配置' },
  { key: 'restoreExpenses', label: '消费账单' },
  { key: 'restoreRouting', label: '分流规则' },
  { key: 'restoreThemeAssets', label: '主题壁纸' },
  { key: 'restoreFrontendPreferences', label: '主题预设与偏好' },
]

const VALUE_LABELS: Record<string, string> = {
  floating: '悬浮胶囊',
  notch: '贴顶刘海',
  dock: '图标坞',
  dual: '双层均分',
  rail: '左侧竖轨',
  left: '左上',
  center: '顶部居中',
  right: '右上',
  applications: '应用',
  clipboard: '剪贴板',
  translation: '翻译',
  files: '文件中转',
  audio: '音频',
  pack: '控制台',
  sticky: '便签',
  expenses: '消费',
  text: '跳字精简',
  bar: '能量微条',
  ring: '双环仪表',
  pulse: '律动格栅',
  wave: '实时波形',
  dots: '矩阵点阵',
  gauge: '弧形表盘',
  tick: '游标刻度',
  routing: '分流',
  true: '开启',
  false: '关闭',
  all: '全部',
}

function displayValue(value: string): string {
  if (isThemeMode(value)) return THEME_LABELS[value]
  if (value === 'liquid' || value === 'scroll') return '极简石墨'
  if (isMotionMode(value) || value in LEGACY_MOTION_MAP) {
    return MOTION_LABELS[normalizeMotionMode(value)]
  }
  return VALUE_LABELS[value] ?? value
}

export function ConfigBackup({ blocked }: ConfigBackupProps) {
  const settingsOpen = useHubStore((s) => s.ui.settingsOpen)

  // 完整迁移包（.zip）状态
  const [zipPreview, setZipPreview] = useState<FullBackupInspectResult | null>(null)
  const [zipOptions, setZipOptions] = useState<FullBackupImportOptions>(() =>
    createDefaultImportOptions()
  )
  const [zipBusy, setZipBusy] = useState<'export' | 'inspect' | 'import' | 'restart' | null>(null)
  const [zipFeedback, setZipFeedback] = useState('')
  const [zipFailed, setZipFailed] = useState(false)
  const [zipPostAction, setZipPostAction] = useState<'restart' | 'reload' | null>(null)

  const zipPreviewHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const zipImportButtonRef = useRef<HTMLButtonElement | null>(null)
  const zipPreviewRef = useRef<FullBackupInspectResult | null>(null)
  zipPreviewRef.current = zipPreview
  const zipBusyRef = useRef(zipBusy)
  zipBusyRef.current = zipBusy

  // 原有单 JSON 配置备份状态
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState<'export' | 'preview' | 'apply' | null>(null)
  const [feedback, setFeedback] = useState('')
  const [failed, setFailed] = useState(false)

  const previewHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const importButtonRef = useRef<HTMLButtonElement | null>(null)
  const sequenceRef = useRef(0)
  const previewRef = useRef<Preview | null>(null)
  previewRef.current = preview
  const busyRef = useRef(busy)
  busyRef.current = busy

  const anyBusy = Boolean(busy || zipBusy)
  const noModuleSelected = !hasAnyImportOptionSelected(zipOptions)

  const discard = useCallback(async (token: string): Promise<void> => {
    await invokeHost('cancel_configuration_import', { token })
  }, [])

  const cancel = useCallback(async (): Promise<void> => {
    if (busyRef.current === 'apply') return
    sequenceRef.current += 1
    const token = previewRef.current?.token
    setPreview(null)
    if (token) {
      try {
        await discard(token)
      } catch {
        // 已失效的预览令牌无法再被当前界面提交。
      }
    }
    setFeedback('已取消，配置未更改')
    setFailed(false)
    requestAnimationFrame(() => importButtonRef.current?.focus({ preventScroll: true }))
  }, [discard])

  const cancelZip = useCallback((): void => {
    if (zipBusyRef.current === 'import') return
    setZipPreview(null)
    setZipFeedback('已取消导入，当前数据未更改')
    setZipFailed(false)
    requestAnimationFrame(() => zipImportButtonRef.current?.focus({ preventScroll: true }))
  }, [])

  async function handleExportZip(): Promise<void> {
    if (anyBusy) return
    setZipBusy('export')
    setZipFeedback('')
    setZipFailed(false)
    setZipPostAction(null)
    try {
      const result = await exportFullBackupZip()
      if (result.cancelled || !result.zipPath) {
        setZipFeedback('已取消导出')
        return
      }
      const secretNote =
        result.sanitizedSecrets.length > 0 ? '（已自动剥离敏感密钥）' : ''
      setZipFeedback(
        `完整迁移包已导出（${formatBackupSize(result.fileSize)}）：${result.zipPath}${secretNote}`
      )
    } catch (error) {
      setZipFailed(true)
      setZipFeedback(String(error))
    } finally {
      setZipBusy(null)
    }
  }

  async function handleInspectZip(): Promise<void> {
    if (anyBusy || blocked) return
    setZipBusy('inspect')
    setZipFeedback('')
    setZipFailed(false)
    setZipPostAction(null)
    setZipPreview(null)
    try {
      const result = await inspectFullBackupZip()
      if (result.cancelled || !result.zipPath) {
        setZipFeedback('已取消选择，当前数据未更改')
        return
      }
      setZipOptions(createDefaultImportOptions())
      setZipPreview(result)
      requestAnimationFrame(() => zipPreviewHeadingRef.current?.focus())
    } catch (error) {
      setZipFailed(true)
      setZipFeedback(String(error))
    } finally {
      setZipBusy(null)
    }
  }

  async function handleImportZip(): Promise<void> {
    if (!zipPreview?.zipPath || anyBusy || blocked || noModuleSelected) return
    setZipBusy('import')
    setZipFeedback('')
    setZipFailed(false)
    setZipPostAction(null)
    let succeeded = false
    try {
      const result = await importFullBackupZip(zipPreview.zipPath, zipOptions)
      const parts: string[] = []
      if (result.restoredConfigs > 0) parts.push(`配置 ${result.restoredConfigs} 项`)
      if (result.restoredExpenses) parts.push('消费账单')
      if (result.restoredRouting) parts.push('分流规则')
      if (result.restoredThemeAssets > 0) parts.push(`壁纸 ${result.restoredThemeAssets} 张`)
      if (result.restoredFrontendPreferences) parts.push('主题预设与偏好')
      const summary = parts.length > 0 ? parts.join('、') : '所选内容'
      const backupNote = result.backupDir ? ` 原数据快照：${result.backupDir}` : ''
      const warningNote =
        result.warnings.length > 0 ? `（另有 ${result.warnings.length} 条提示）` : ''
      setZipFeedback(`还原完成：${summary}。${backupNote}${warningNote}`)
      setZipPostAction(result.requiresRestart ? 'restart' : 'reload')
      setZipPreview(null)
      succeeded = true
    } catch (error) {
      setZipFailed(true)
      setZipFeedback(String(error))
    } finally {
      setZipBusy(null)
      if (succeeded && useHubStore.getState().ui.settingsOpen) {
        requestAnimationFrame(() => zipImportButtonRef.current?.focus({ preventScroll: true }))
      }
    }
  }

  async function handleRestartAfterRestore(): Promise<void> {
    if (anyBusy) return
    setZipBusy('restart')
    setZipFailed(false)
    try {
      await invokeHost('restart_for_data_change')
    } catch (error) {
      setZipFailed(true)
      setZipFeedback(`无法重启程序：${String(error)}`)
      setZipBusy(null)
    }
  }

  function handleReloadAfterRestore(): void {
    window.location.reload()
  }

  function toggleZipOption(key: keyof FullBackupImportOptions): void {
    setZipOptions((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  async function exportConfig(): Promise<void> {
    if (anyBusy) return
    setBusy('export')
    setFeedback('')
    setFailed(false)
    try {
      const path = await invokeHost<string | null>('export_configuration')
      setFeedback(path ? `配置已导出：${path}` : '已取消导出')
    } catch (error) {
      setFailed(true)
      setFeedback(String(error))
    } finally {
      setBusy(null)
    }
  }

  async function choose(): Promise<void> {
    if (anyBusy || blocked) return
    const ticket = ++sequenceRef.current
    const old = preview?.token
    setPreview(null)
    setBusy('preview')
    setFeedback('')
    setFailed(false)
    try {
      if (old) await discard(old)
      const result = await invokeHost<Preview | null>('preview_configuration_import')
      if (ticket !== sequenceRef.current) {
        if (result) await discard(result.token)
        return
      }
      setPreview(result)
      if (result) {
        requestAnimationFrame(() => previewHeadingRef.current?.focus())
      } else {
        setFeedback('已取消选择，配置未更改')
      }
    } catch (error) {
      if (ticket === sequenceRef.current) {
        setFailed(true)
        setFeedback(String(error))
      }
    } finally {
      setBusy(null)
    }
  }

  async function apply(): Promise<void> {
    if (!preview || anyBusy || blocked) return
    setBusy('apply')
    setFeedback('')
    setFailed(false)
    let cleared = false
    try {
      const result = await invokeHost<{ backupPath: string }>('apply_configuration_import', {
        token: preview.token,
      })
      setFeedback(`配置已恢复。原配置备份：${result.backupPath}`)
      setPreview(null)
      cleared = true
    } catch (error) {
      setFailed(true)
      setFeedback(String(error))
    } finally {
      setBusy(null)
      if (cleared && useHubStore.getState().ui.settingsOpen) {
        requestAnimationFrame(() => importButtonRef.current?.focus({ preventScroll: true }))
      }
    }
  }

  useEffect(() => {
    if (!settingsOpen) {
      if (previewRef.current && busyRef.current !== 'apply') {
        void cancel()
      }
      if (zipPreviewRef.current && zipBusyRef.current !== 'import') {
        setZipPreview(null)
      }
    }
  }, [settingsOpen, cancel])

  useEffect(() => {
    return () => {
      sequenceRef.current += 1
      if (previewRef.current && busyRef.current !== 'apply') {
        void discard(previewRef.current.token).catch(() => {})
      }
    }
  }, [discard])

  const zipCountBadges = zipPreview
    ? [
        { label: '配置', value: zipPreview.counts.configFiles },
        { label: '账单', value: zipPreview.counts.expenseRecords },
        { label: '分流', value: zipPreview.counts.routingRules },
        { label: '壁纸', value: zipPreview.counts.themeAssets },
        { label: '主题预设', value: zipPreview.counts.customThemePresets },
      ]
    : []

  return (
    <section
      className="configuration-backup"
      aria-labelledby="full-backup-title"
      aria-busy={anyBusy}
    >
      {/* 顶部核心区块：一键完整迁移包（.zip） */}
      <div className="flex flex-col gap-2">
        <h4
          id="full-backup-title"
          className="sub-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 ml-1 tracking-[0.01em]"
        >
          完整迁移包 (.zip)
        </h4>
        <p className="hint m-0 text-sm text-ink-3 leading-[1.5] break-words">
          含配置、账单、分流、主题预设与壁纸（不含明文密钥）
        </p>
        <div className="actions flex flex-wrap items-center gap-2">
          <UiButton
            variant="primary"
            size="md"
            loading={zipBusy === 'export'}
            disabled={anyBusy}
            onClick={() => void handleExportZip()}
          >
            {zipBusy === 'export' ? '正在打包…' : '导出完整迁移包'}
          </UiButton>
          <UiButton
            ref={zipImportButtonRef}
            variant="secondary"
            size="md"
            loading={zipBusy === 'inspect'}
            disabled={anyBusy || blocked}
            onClick={() => void handleInspectZip()}
          >
            {zipBusy === 'inspect' ? '正在校验…' : '导入完整迁移包'}
          </UiButton>
        </div>

        {zipPreview ? (
          <div className="restore-preview">
            <div className="flex flex-wrap items-baseline justify-between gap-2 min-w-0">
              <h5 ref={zipPreviewHeadingRef} tabIndex={-1} className="min-w-0 truncate">
                迁移包预览 · {zipPreview.fileName ?? 'backup.zip'}
              </h5>
              <span className="text-xs text-ink-3 tabular-nums shrink-0">
                {formatBackupTimestamp(zipPreview.exportedAt)} · {formatBackupSize(zipPreview.fileSize)}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2" aria-label="迁移包内容统计">
              {zipCountBadges.map((item) => (
                <span
                  key={item.label}
                  className="inline-flex items-center gap-1 rounded-pill border border-line bg-surface-2 px-2 py-0.5 text-xs text-ink-2 tabular-nums"
                >
                  <span>{item.label}</span>
                  <strong className="font-semibold text-ink">{item.value}</strong>
                </span>
              ))}
            </div>

            <div
              className="grid grid-cols-2 gap-2"
              role="group"
              aria-label="选择要还原的模块"
            >
              {RESTORE_MODULE_OPTIONS.map((opt) => (
                <label
                  key={opt.key}
                  className="flex items-center gap-2 min-w-0 text-xs text-ink-2 cursor-pointer select-none"
                >
                  <input
                    type="checkbox"
                    checked={zipOptions[opt.key]}
                    disabled={anyBusy}
                    onChange={() => toggleZipOption(opt.key)}
                    className="h-3.5 w-3.5 shrink-0 rounded-badge accent-[var(--checkbox-accent,var(--accent))]"
                  />
                  <span className="truncate">{opt.label}</span>
                </label>
              ))}
            </div>

            <div className="flex items-center gap-1 text-xs text-ink-3 min-w-0">
              <Icon name="lock" size={13} className="shrink-0" aria-hidden="true" />
              <span className="truncate">不含明文密钥 · 还原前将自动快照备份</span>
            </div>

            {zipPreview.sanitizedSecrets.length > 0 ? (
              <details className="text-xs text-ink-3">
                <summary className="cursor-pointer select-none">
                  已脱敏项（{zipPreview.sanitizedSecrets.length}）
                </summary>
                <ul className="change-list">
                  {zipPreview.sanitizedSecrets.map((note, idx) => (
                    <li key={idx}>{note}</li>
                  ))}
                </ul>
              </details>
            ) : null}

            {zipPreview.warnings.length > 0 ? (
              <details open className="text-xs text-ink-3">
                <summary className="cursor-pointer select-none">
                  校验提示（{zipPreview.warnings.length}）
                </summary>
                <ul className="change-list">
                  {zipPreview.warnings.map((warning, idx) => (
                    <li key={idx}>{warning}</li>
                  ))}
                </ul>
              </details>
            ) : null}

            <div className="actions restore-actions flex flex-wrap items-center gap-2">
              <UiButton
                variant="primary"
                size="md"
                loading={zipBusy === 'import'}
                disabled={anyBusy || blocked || noModuleSelected}
                onClick={() => void handleImportZip()}
              >
                {zipBusy === 'import' ? '正在还原…' : '确认还原'}
              </UiButton>
              <UiButton
                variant="secondary"
                size="md"
                disabled={anyBusy}
                onClick={cancelZip}
              >
                取消
              </UiButton>
            </div>
          </div>
        ) : null}

        {zipFeedback || zipPostAction ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line bg-well px-3 py-2 min-w-0"
            role="status"
            aria-live="polite"
          >
            <p
              className={`m-0 min-w-0 flex-1 text-xs leading-[1.5] break-words ${
                zipFailed ? 'text-danger' : 'text-ink-2'
              }`}
            >
              {zipFeedback}
            </p>
            {zipPostAction === 'restart' ? (
              <UiButton
                variant="primary"
                size="sm"
                loading={zipBusy === 'restart'}
                disabled={anyBusy}
                onClick={() => void handleRestartAfterRestore()}
              >
                {zipBusy === 'restart' ? '正在重启…' : '重启应用生效'}
              </UiButton>
            ) : zipPostAction === 'reload' ? (
              <UiButton
                variant="secondary"
                size="sm"
                disabled={anyBusy}
                onClick={handleReloadAfterRestore}
              >
                重新加载界面
              </UiButton>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="my-4 border-t border-line" />

      {/* 保留原有单 JSON 配置备份 */}
      <div className="flex flex-col gap-2">
        <h4
          id="configuration-title"
          className="sub-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 ml-1 tracking-[0.01em]"
        >
          配置备份
        </h4>
        <p className="hint m-0 text-sm text-ink-3 leading-[1.5] break-words">
          仅含应用、分类与显示偏好
        </p>
        <div className="actions flex flex-wrap items-center gap-2">
          <UiButton
            variant="secondary"
            size="md"
            loading={busy === 'export'}
            disabled={anyBusy}
            onClick={() => void exportConfig()}
          >
            {busy === 'export' ? '正在导出…' : '导出配置'}
          </UiButton>
          <UiButton
            ref={importButtonRef}
            variant="secondary"
            size="md"
            loading={busy === 'preview'}
            disabled={anyBusy || blocked}
            onClick={() => void choose()}
          >
            {busy === 'preview' ? '正在读取…' : '选择配置文件'}
          </UiButton>
        </div>
        {blocked ? (
          <p className="hint m-0 text-sm text-ink-3 leading-[1.5] break-words">
            有未保存修改，请先保存后再恢复
          </p>
        ) : null}

        {preview ? (
          <div className="restore-preview">
            <h5 ref={previewHeadingRef} tabIndex={-1}>
              恢复预览 · {preview.fileName}
            </h5>
            <p className="hint m-0 text-sm text-ink-3 leading-[1.5] break-words">
              将先备份原配置再覆盖
            </p>
            <dl className="change-counts tabular-nums">
              {(
                [
                  ['应用', preview.changes.apps],
                  ['分类', preview.changes.categories],
                ] as const
              ).map(([label, counts]) => (
                <div key={label}>
                  <dt>
                    {label}{' '}
                    <strong>
                      {counts.before} → {counts.after}
                    </strong>
                  </dt>
                  <dd>
                    新增 {counts.added} · 修改 {counts.changed} · 移出 {counts.removed}
                    {counts.reordered ? <span> · 顺序变化</span> : null}
                  </dd>
                </div>
              ))}
            </dl>

            {preview.changes.preferences.length ? (
              <ul className="change-list" aria-label="显示偏好差异">
                {preview.changes.preferences.map((item) => (
                  <li key={item.label}>
                    {item.label}：{displayValue(item.before)} → {displayValue(item.after)}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="hint m-0 text-sm text-ink-3 leading-[1.5] break-words">
                显示偏好没有变化。
              </p>
            )}

            {preview.changes.appDetails.length ? (
              <details>
                <summary>应用差异（{preview.changes.appDetails.length}）</summary>
                <ul className="change-list">
                  {preview.changes.appDetails.map((detail, index) => (
                    <li key={index}>{detail}</li>
                  ))}
                </ul>
              </details>
            ) : null}

            {preview.changes.categoryDetails.length ? (
              <details>
                <summary>分类差异（{preview.changes.categoryDetails.length}）</summary>
                <ul className="change-list">
                  {preview.changes.categoryDetails.map((detail, index) => (
                    <li key={index}>{detail}</li>
                  ))}
                </ul>
              </details>
            ) : null}

            {preview.warnings.length ? (
              <details open>
                <summary>需要检查的路径（{preview.warnings.length}）</summary>
                <ul className="change-list">
                  {preview.warnings.map((warning, index) => (
                    <li key={index}>{warning}</li>
                  ))}
                </ul>
              </details>
            ) : null}

            <div className="actions restore-actions flex flex-wrap items-center gap-2">
              <UiButton
                variant="primary"
                size="md"
                loading={busy === 'apply'}
                disabled={anyBusy || blocked}
                onClick={() => void apply()}
              >
                {busy === 'apply' ? '正在备份并恢复…' : '备份并恢复'}
              </UiButton>
              <UiButton
                variant="secondary"
                size="md"
                disabled={anyBusy}
                onClick={() => void cancel()}
              >
                取消恢复
              </UiButton>
            </div>
          </div>
        ) : null}

        <p
          className={`hint m-0 text-sm leading-[1.5] break-words ${
            failed ? 'error text-danger' : 'text-ink-3'
          }`}
          role="status"
          aria-live="polite"
        >
          {feedback}
        </p>
      </div>
    </section>
  )
}

export default ConfigBackup
