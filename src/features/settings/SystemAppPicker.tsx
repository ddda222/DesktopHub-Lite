import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Icon from '@/components/Icon'
import { invokeHost } from '@/lib/desktop/desktop'
import { importSelectedSystemApps, useHubStore } from '@/store'

export interface SystemAppPickerProps {
  categoryId: string
  onClose?: () => void
  onSaved?: (added: number, skipped: number) => void
  onSavingChange?: (saving: boolean) => void
}

interface SystemApp {
  name: string
  target: string
}

export function SystemAppPicker({
  categoryId,
  onClose,
  onSaved,
  onSavingChange
}: SystemAppPickerProps) {
  const storeApps = useHubStore((s) => s.apps)
  const [apps, setApps] = useState<SystemApp[]>([])
  const [query, setQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const existing = useMemo(
    () => new Set(storeApps.map((a) => a.target.trim().toLowerCase())),
    [storeApps]
  )

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return apps.filter((app) => app.name.toLowerCase().includes(q))
  }, [apps, query])

  const toImport = useMemo(
    () => selected.filter((target) => !existing.has(target.toLowerCase())),
    [selected, existing]
  )

  const disposedRef = useRef(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const found = await invokeHost<SystemApp[]>('list_system_apps')
      if (disposedRef.current) return
      setApps([...found].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')))
      setSelected([])
    } catch (e) {
      if (disposedRef.current) return
      setError(String(e))
    } finally {
      if (!disposedRef.current) setLoading(false)
    }
  }, [])

  function toggleSelection(target: string): void {
    setSelected((prev) =>
      prev.includes(target) ? prev.filter((item) => item !== target) : [...prev, target]
    )
  }

  async function save(): Promise<void> {
    if (saving || !toImport.length) return
    setSaving(true)
    onSavingChange?.(true)
    setError('')
    try {
      const result = await importSelectedSystemApps(categoryId, [...toImport])
      if (result) {
        onSaved?.(result.added, result.skipped)
      }
    } catch (e) {
      setError(String(e))
    } finally {
      setSaving(false)
      onSavingChange?.(false)
    }
  }

  useEffect(() => {
    disposedRef.current = false
    searchInputRef.current?.focus({ preventScroll: true })
    void load()
    return () => {
      disposedRef.current = true
    }
  }, [load])

  return (
    <section id="system-app-picker" className="system-picker" aria-label="选择系统应用">
      <div className="system-search">
        <Icon name="search" size={15} />
        <input
          ref={searchInputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
          type="search"
          aria-label="搜索系统应用"
          placeholder="搜索 Windows 应用"
        />
        {query ? (
          <button
            className="system-search-clear"
            type="button"
            aria-label="清空系统应用搜索"
            onClick={() => setQuery('')}
          >
            <Icon name="close" size={12} />
          </button>
        ) : null}
        {!loading && apps.length ? <span className="result-count">{visible.length} 项</span> : null}
      </div>

      {loading ? (
        <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words" role="status">
          正在读取 Windows 应用列表…
        </p>
      ) : error ? (
        <p className="inline-feedback error my-2 py-2 px-3 bg-[var(--glass-chip-bg)] border border-line border-l-2 border-l-current rounded-chip text-sm text-danger break-words" role="alert">
          {error}{' '}
          <button className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" type="button" onClick={() => void load()}>
            刷新列表
          </button>
        </p>
      ) : !visible.length ? (
        <p className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">{apps.length ? '没有匹配的应用' : 'Windows 没有返回可导入的应用'}</p>
      ) : null}

      {visible.length ? (
        <div className="system-list scroll-y" role="group" aria-label="系统应用列表">
          {visible.map((app) => {
            const alreadyAdded = existing.has(app.target.toLowerCase())
            const checked = selected.includes(app.target)
            return (
              <label key={app.target} className="system-row" title={app.target}>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={saving || alreadyAdded}
                  onChange={() => toggleSelection(app.target)}
                />
                <span>{app.name}</span>
                {alreadyAdded ? <small>已添加</small> : null}
              </label>
            )
          })}
        </div>
      ) : null}

      <div className="actions picker-actions flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn btn-primary min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-accent-text !bg-accent !border-transparent !font-semibold hover:enabled:!bg-accent-hover disabled:!opacity-100 disabled:!bg-[var(--glass-chip-bg)] disabled:!text-ink-3 disabled:!border-line-strong"
          disabled={loading || saving || !toImport.length}
          onClick={() => void save()}
        >
          {saving ? '导入中…' : `导入所选（${toImport.length}）`}
        </button>
        <button type="button" className="btn min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98]" disabled={saving} onClick={() => onClose?.()}>
          取消
        </button>
      </div>
    </section>
  )
}

export default SystemAppPicker
