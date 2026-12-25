import { useCallback, useEffect, useRef, useState } from 'react'
import { invokeHost } from '@/lib/desktop/desktop'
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
  all: '全部'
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
        // Expired tokens cannot be applied by this UI.
      }
    }
    setFeedback('已取消，配置未更改')
    setFailed(false)
    requestAnimationFrame(() => importButtonRef.current?.focus({ preventScroll: true }))
  }, [discard])

  async function exportConfig(): Promise<void> {
    if (busy) return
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
    if (busy || blocked) return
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
    if (!preview || busy || blocked) return
    setBusy('apply')
    setFeedback('')
    setFailed(false)
    let cleared = false
    try {
      const result = await invokeHost<{ backupPath: string }>('apply_configuration_import', {
        token: preview.token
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
    if (!settingsOpen && previewRef.current && busyRef.current !== 'apply') {
      void cancel()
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

  return (
    <section
      className="configuration-backup"
      aria-labelledby="configuration-title"
      aria-busy={Boolean(busy)}
    >
      <h4 id="configuration-title" className="sub-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">
        配置备份
      </h4>
      <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">仅含应用、分类与显示偏好</p>
      <div className="actions flex flex-wrap items-center gap-2">
        <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="button" disabled={Boolean(busy)} onClick={() => void exportConfig()}>
          {busy === 'export' ? '正在导出…' : '导出配置'}
        </button>
        <button
          ref={importButtonRef}
          className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]"
          type="button"
          disabled={Boolean(busy) || blocked}
          onClick={() => void choose()}
        >
          {busy === 'preview' ? '正在读取…' : '选择配置文件'}
        </button>
      </div>
      {blocked ? <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">有未保存修改，请先保存后再恢复</p> : null}

      {preview ? (
        <div className="restore-preview">
          <h5 ref={previewHeadingRef} tabIndex={-1}>
            恢复预览 · {preview.fileName}
          </h5>
          <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">将先备份原配置再覆盖</p>
          <dl className="change-counts">
            {(
              [
                ['应用', preview.changes.apps],
                ['分类', preview.changes.categories]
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
            <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">显示偏好没有变化。</p>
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
            <button
              className="btn btn-primary min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-accent-text !bg-accent !border-transparent !font-semibold hover:enabled:!bg-accent-hover disabled:!opacity-100 disabled:!bg-[var(--glass-chip-bg)] disabled:!text-ink-3 disabled:!border-line-strong"
              type="button"
              disabled={Boolean(busy) || blocked}
              onClick={() => void apply()}
            >
              {busy === 'apply' ? '正在备份并恢复…' : '备份并恢复'}
            </button>
            <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="button" disabled={Boolean(busy)} onClick={() => void cancel()}>
              取消恢复
            </button>
          </div>
        </div>
      ) : null}

      <p className={`hint my-1 text-sm leading-[1.5] break-words ${failed ? 'error text-danger' : 'text-ink-3'}`} role="status" aria-live="polite">
        {feedback}
      </p>
    </section>
  )
}

export default ConfigBackup
