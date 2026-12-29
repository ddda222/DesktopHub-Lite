/**
 * 自定义主题「自定义 CSS」工作区：
 * - 安全头栏（data-dhl-safe-guard="true"）永不被用户 CSS 隐藏或禁用交互；
 * - 提供总开关（RbSquishSwitch）、一键紧急停用、二次确认重置 CSS、跨窗点选元素吸管、
 *   复制给 AI（提示词 + 语义模板）、导出示例 (.css)、导出开发包 (.md)、导入 .css；
 * - 支持多片段独立启停、内联重命名、折叠编辑与二次确认删除，180ms 防抖实时热注入全窗。
 */
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { RbSquishSwitch } from '@/components/rb'
import UiButton from '@/components/UiButton'
import {
  MAX_CUSTOM_CSS_CHARS,
  MAX_CUSTOM_CSS_SNIPPETS,
  buildAiCssTemplate,
  buildAiCssTemplateFileName,
  buildAiKitMarkdownFileName,
  buildAiPromptMarkdown,
  collectComputedThemeVars,
  copyThemeTextToClipboard,
  isElementPickerActive,
  saveThemeTextFile,
  setElementPickerActive,
  subscribeElementPickerResult,
  subscribeElementPickerState,
  validateCustomCss,
  type ElementPickerResult,
  type ThemeCustomCssConfig,
  type ThemeCustomCssSnippet,
  type ThemeCustomV3,
  type ThemeCustomVars,
} from '@/lib/themeCustomVars'

export interface ThemeCustomCssSectionProps {
  vars: ThemeCustomVars
  v3: ThemeCustomV3
  presetName?: string
  onUpdateCustomCss: (next: ThemeCustomCssConfig, immediate?: boolean) => void
  onStatus: (tone: 'info' | 'error', text: string) => void
}

const CSS_EDIT_DEBOUNCE_MS = 180

function createSnippetId(): string {
  return `snip-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

function handleCssTabKey(
  e: KeyboardEvent<HTMLTextAreaElement>,
  value: string,
  onChangeValue: (next: string) => void
): void {
  if (e.key !== 'Tab') return
  e.preventDefault()
  const el = e.currentTarget
  const start = el.selectionStart ?? 0
  const end = el.selectionEnd ?? 0

  if (e.shiftKey) {
    const before = value.slice(0, start)
    const lineStart = before.lastIndexOf('\n') + 1
    const lineSlice = value.slice(lineStart, end)
    if (lineSlice.startsWith('  ')) {
      const next = value.slice(0, lineStart) + lineSlice.slice(2) + value.slice(end)
      onChangeValue(next)
      requestAnimationFrame(() => {
        el.selectionStart = Math.max(lineStart, start - 2)
        el.selectionEnd = Math.max(lineStart, end - 2)
      })
    }
    return
  }

  const next = `${value.slice(0, start)}  ${value.slice(end)}`
  onChangeValue(next)
  requestAnimationFrame(() => {
    el.selectionStart = start + 2
    el.selectionEnd = start + 2
  })
}

export function ThemeCustomCssSection({
  vars,
  v3,
  presetName,
  onUpdateCustomCss,
  onStatus,
}: ThemeCustomCssSectionProps) {
  const config = v3.customCss
  const [draft, setDraft] = useState<ThemeCustomCssConfig>(config)
  const draftRef = useRef(draft)
  draftRef.current = draft
  const onUpdateRef = useRef(onUpdateCustomCss)
  onUpdateRef.current = onUpdateCustomCss
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const dirtyRef = useRef(false)
  const cssFileInputRef = useRef<HTMLInputElement | null>(null)

  const [pickerActive, setPickerActive] = useState(() => isElementPickerActive())
  const [pickedResult, setPickedResult] = useState<ElementPickerResult | null>(null)
  const [openSnippetIds, setOpenSnippetIds] = useState<Record<string, boolean>>({})
  const [resetArmed, setResetArmed] = useState(false)
  const [deleteArmedId, setDeleteArmedId] = useState<string | null>(null)
  const [exportingKind, setExportingKind] = useState<'css' | 'md' | null>(null)
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const deleteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 外部预设切换或紧急快捷键停用时同步刷新草稿（未处于本地防抖编辑期时）
  useEffect(() => {
    if (!dirtyRef.current) {
      setDraft(config)
    }
  }, [config])

  const flushDraft = () => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    if (!dirtyRef.current) return
    dirtyRef.current = false
    onUpdateRef.current(draftRef.current, false)
  }

  useEffect(() => {
    const offPickerState = subscribeElementPickerState((active) => setPickerActive(active))
    const offPickerResult = subscribeElementPickerResult((result) => {
      setPickedResult(result)
      onStatus(
        'info',
        result.copied ? `已复制：${result.label} 选择器` : `已拾取：${result.label} 选择器`
      )
    })
    const onEmergencyDisabled = () => {
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
      dirtyRef.current = false
      setDraft((prev) => ({ ...prev, enabled: false }))
      onStatus('info', '已通过 Ctrl+Alt+Shift+R 紧急停用自定义 CSS')
    }
    window.addEventListener('dhl:custom-css-emergency-disabled', onEmergencyDisabled)
    return () => {
      offPickerState()
      offPickerResult()
      window.removeEventListener('dhl:custom-css-emergency-disabled', onEmergencyDisabled)
      if (resetTimerRef.current !== null) clearTimeout(resetTimerRef.current)
      if (deleteTimerRef.current !== null) clearTimeout(deleteTimerRef.current)
      flushDraft()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const scheduleCommit = (next: ThemeCustomCssConfig, immediate = false) => {
    draftRef.current = next
    setDraft(next)
    if (immediate) {
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
      dirtyRef.current = false
      onUpdateRef.current(next, true)
      return
    }
    dirtyRef.current = true
    if (debounceTimerRef.current !== null) clearTimeout(debounceTimerRef.current)
    debounceTimerRef.current = setTimeout(() => {
      flushDraft()
    }, CSS_EDIT_DEBOUNCE_MS)
  }

  const combinedCssForCheck = useMemo(() => {
    const enabledSnippets = draft.snippets
      .filter((s) => s.enabled && s.css.trim())
      .map((s) => s.css)
    return [draft.css, ...enabledSnippets].filter((s) => s.trim()).join('\n\n')
  }, [draft.css, draft.snippets])

  const validation = useMemo(() => validateCustomCss(combinedCssForCheck), [combinedCssForCheck])

  const handleToggleMaster = () => {
    scheduleCommit({ ...draftRef.current, enabled: !draftRef.current.enabled }, true)
  }

  const handleEmergencyDisable = () => {
    setElementPickerActive(false)
    scheduleCommit({ ...draftRef.current, enabled: false }, true)
    onStatus('info', '已紧急停用自定义 CSS')
  }

  const handleResetCss = () => {
    if (!resetArmed) {
      setResetArmed(true)
      if (resetTimerRef.current !== null) clearTimeout(resetTimerRef.current)
      resetTimerRef.current = setTimeout(() => setResetArmed(false), 3200)
      return
    }
    setResetArmed(false)
    if (resetTimerRef.current !== null) clearTimeout(resetTimerRef.current)
    scheduleCommit({ enabled: false, css: '', snippets: [] }, true)
    onStatus('info', '已清空并停用自定义 CSS')
  }

  const handleTogglePicker = () => {
    const next = !pickerActive
    setElementPickerActive(next)
    if (next) {
      onStatus('info', '移动鼠标悬停目标，左键拾取，Esc 或右键取消')
    }
  }

  const handleCopyForAi = async () => {
    const computed = collectComputedThemeVars(document)
    const md = buildAiPromptMarkdown({ vars, v3: { ...v3, customCss: draftRef.current }, presetName }, computed)
    const ok = await copyThemeTextToClipboard(md)
    onStatus(ok ? 'info' : 'error', ok ? '已复制 AI 开发包（含提示词与模板）' : '复制失败，请使用导出功能')
  }

  const handleExportFile = async (kind: 'css' | 'md') => {
    if (exportingKind) return
    setExportingKind(kind)
    try {
      const computed = collectComputedThemeVars(document)
      const cfg = { vars, v3: { ...v3, customCss: draftRef.current }, presetName }
      const content = kind === 'css' ? buildAiCssTemplate(cfg, computed) : buildAiPromptMarkdown(cfg, computed)
      const fileName =
        kind === 'css' ? buildAiCssTemplateFileName(presetName) : buildAiKitMarkdownFileName(presetName)
      const saved = await saveThemeTextFile(content, fileName, kind)
      if (saved) onStatus('info', `已导出：${saved}`)
      else onStatus('info', '已取消导出')
    } catch (err) {
      onStatus('error', err instanceof Error ? err.message : '导出失败')
    } finally {
      setExportingKind(null)
    }
  }

  const handleImportCssChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const text = await file.text()
      const trimmed = text.length > MAX_CUSTOM_CSS_CHARS ? text.slice(0, MAX_CUSTOM_CSS_CHARS) : text
      scheduleCommit({ ...draftRef.current, enabled: true, css: trimmed }, true)
      onStatus('info', `已导入：${file.name}`)
    } catch (err) {
      onStatus('error', err instanceof Error ? err.message : '导入 .css 失败')
    }
  }

  const handleInsertPicked = () => {
    if (!pickedResult) return
    const cur = draftRef.current.css
    const sep = cur.trim() ? '\n\n' : ''
    const nextCss = `${cur.trimEnd()}${sep}${pickedResult.snippet}`.slice(0, MAX_CUSTOM_CSS_CHARS)
    scheduleCommit({ ...draftRef.current, enabled: true, css: nextCss }, true)
    onStatus('info', `已插入：${pickedResult.label}`)
  }

  const handleAddSnippet = () => {
    if (draftRef.current.snippets.length >= MAX_CUSTOM_CSS_SNIPPETS) {
      onStatus('error', `最多添加 ${MAX_CUSTOM_CSS_SNIPPETS} 个片段`)
      return
    }
    const nextSnippet: ThemeCustomCssSnippet = {
      id: createSnippetId(),
      name: `片段 ${draftRef.current.snippets.length + 1}`,
      enabled: true,
      css: '',
    }
    setOpenSnippetIds((prev) => ({ ...prev, [nextSnippet.id]: true }))
    scheduleCommit(
      { ...draftRef.current, snippets: [...draftRef.current.snippets, nextSnippet] },
      true
    )
  }

  const handleUpdateSnippet = (
    id: string,
    patch: Partial<ThemeCustomCssSnippet>,
    immediate = false
  ) => {
    const nextSnippets = draftRef.current.snippets.map((item) =>
      item.id === id ? { ...item, ...patch } : item
    )
    scheduleCommit({ ...draftRef.current, snippets: nextSnippets }, immediate)
  }

  const handleDeleteSnippet = (id: string) => {
    if (deleteArmedId !== id) {
      setDeleteArmedId(id)
      if (deleteTimerRef.current !== null) clearTimeout(deleteTimerRef.current)
      deleteTimerRef.current = setTimeout(() => setDeleteArmedId(null), 3200)
      return
    }
    setDeleteArmedId(null)
    if (deleteTimerRef.current !== null) clearTimeout(deleteTimerRef.current)
    scheduleCommit(
      { ...draftRef.current, snippets: draftRef.current.snippets.filter((item) => item.id !== id) },
      true
    )
  }

  return (
    <div
      data-dhl-part="settings-card"
      data-dhl-safe-guard-chain="true"
      className="list-box lg-glass-card rounded-card overflow-hidden"
    >
      {/* 防写坏安全头栏：由 #dhl-custom-css-safeguard 最高优先级锁定可见与可点击 */}
      <div
        data-dhl-safe-guard="true"
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-line"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="text-sm font-semibold whitespace-nowrap">自定义 CSS</span>
          <RbSquishSwitch
            checked={draft.enabled}
            label="启用自定义 CSS"
            size="sm"
            onToggle={handleToggleMaster}
          />
          <button
            type="button"
            data-dhl-emergency-disable="true"
            title="快捷键 Ctrl+Alt+Shift+R"
            className="inline-flex h-6 items-center justify-center rounded-control border px-2 text-xs font-semibold cursor-pointer whitespace-nowrap"
            onClick={handleEmergencyDisable}
          >
            紧急停用
          </button>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap justify-end">
          <UiButton
            variant={pickerActive ? 'primary' : 'secondary'}
            size="sm"
            active={pickerActive}
            onClick={handleTogglePicker}
          >
            {pickerActive ? '取消点选' : '点选元素'}
          </UiButton>
          <UiButton variant="secondary" size="sm" onClick={() => void handleCopyForAi()}>
            复制给 AI
          </UiButton>
          <UiButton
            variant="secondary"
            size="sm"
            loading={exportingKind === 'css'}
            disabled={exportingKind !== null}
            onClick={() => void handleExportFile('css')}
          >
            导出示例 (.css)
          </UiButton>
          <UiButton
            variant="secondary"
            size="sm"
            loading={exportingKind === 'md'}
            disabled={exportingKind !== null}
            onClick={() => void handleExportFile('md')}
          >
            导出开发包 (.md)
          </UiButton>
          <UiButton variant="secondary" size="sm" onClick={() => cssFileInputRef.current?.click()}>
            导入 .css
          </UiButton>
          <UiButton
            variant={resetArmed ? 'danger' : 'ghost'}
            size="sm"
            onClick={handleResetCss}
          >
            {resetArmed ? '确认清空' : '重置 CSS'}
          </UiButton>
        </div>
      </div>

      <input
        ref={cssFileInputRef}
        type="file"
        accept=".css,text/css,text/plain"
        className="hidden"
        onChange={handleImportCssChange}
      />

      {/* 吸管拾取结果行内提示 */}
      {pickedResult && (
        <div
          className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-line bg-[var(--accent-weak)] text-xs"
          aria-live="polite"
        >
          <span className="min-w-0 truncate text-ink">
            已复制：{pickedResult.label}（<code className="font-mono">{pickedResult.part ? `[data-dhl-part="${pickedResult.part}"]` : pickedResult.selector}</code>）
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <UiButton variant="secondary" size="sm" onClick={handleInsertPicked}>
              插入到末尾
            </UiButton>
            <UiButton
              variant="ghost"
              size="sm"
              iconOnly
              aria-label="关闭拾取提示"
              onClick={() => setPickedResult(null)}
            >
              ×
            </UiButton>
          </div>
        </div>
      )}

      {/* 主 CSS 编辑器 */}
      <div className="flex flex-col gap-2 p-3">
        <textarea
          data-dhl-part="textarea"
          value={draft.css}
          rows={8}
          spellCheck={false}
          aria-label="主自定义 CSS 编辑器"
          placeholder={`/* 以 html[data-theme="custom"] 为根选择器，支持全窗实时热生效 */\nhtml[data-theme="custom"] {\n  --accent: #e8b86d;\n}`}
          className="w-full min-h-[168px] rounded-control border border-[var(--input-bd,var(--line))] bg-[var(--input-bg,var(--well-bg))] p-2.5 font-mono text-xs leading-relaxed text-ink placeholder:text-ink-3 outline-none resize-y focus:border-[var(--input-bd-focus,var(--accent))]"
          onChange={(e) => scheduleCommit({ ...draftRef.current, css: e.target.value })}
          onKeyDown={(e) =>
            handleCssTabKey(e, draftRef.current.css, (nextCss) =>
              scheduleCommit({ ...draftRef.current, css: nextCss })
            )
          }
          onBlur={flushDraft}
        />

        <div className="flex items-center justify-between gap-2 flex-wrap text-xs" aria-live="polite">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            {validation.issues.length === 0 ? (
              <span className="text-ink-3">
                {draft.enabled ? '已启用' : '未启用'} · {combinedCssForCheck.trim() ? '语法正常' : '未填写'}
              </span>
            ) : (
              validation.issues.map((issue) => (
                <span
                  key={issue.code}
                  className={
                    issue.level === 'error'
                      ? 'text-[var(--danger-text)] font-medium'
                      : 'text-[var(--warning)]'
                  }
                >
                  {issue.message}
                </span>
              ))
            )}
          </div>
          <span className="font-mono text-ink-3 tabular-nums shrink-0">
            {combinedCssForCheck.length} 字符 · Ctrl+Alt+Shift+R 停用
          </span>
        </div>
      </div>

      {/* 多片段独立管理区 */}
      <div className="border-t border-line px-3 py-2.5 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-semibold text-ink-2">样式片段</span>
            <span
              data-dhl-part="badge"
              className="inline-flex h-[18px] min-w-[20px] items-center justify-center rounded-badge bg-[var(--well-bg)] px-1 font-mono text-meta text-ink-3 tabular-nums"
            >
              {draft.snippets.length}
            </span>
          </div>
          <UiButton variant="secondary" size="sm" onClick={handleAddSnippet}>
            + 新建片段
          </UiButton>
        </div>

        {draft.snippets.length === 0 ? (
          <div className="text-xs text-ink-3 py-0.5">暂无片段</div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {draft.snippets.map((snippet) => {
              const isOpen = Boolean(openSnippetIds[snippet.id])
              const armed = deleteArmedId === snippet.id
              return (
                <div
                  key={snippet.id}
                  className="rounded-control border border-line bg-[var(--well-bg)] overflow-hidden"
                >
                  <div className="flex items-center gap-2 px-2 py-1.5">
                    <RbSquishSwitch
                      checked={snippet.enabled}
                      label={`启用片段：${snippet.name}`}
                      size="sm"
                      onToggle={() =>
                        handleUpdateSnippet(snippet.id, { enabled: !snippet.enabled }, true)
                      }
                    />
                    <input
                      type="text"
                      value={snippet.name}
                      maxLength={32}
                      aria-label="片段名称"
                      className="control control-sm rounded-control flex-1 min-w-0"
                      onChange={(e) => handleUpdateSnippet(snippet.id, { name: e.target.value })}
                      onBlur={flushDraft}
                    />
                    <UiButton
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setOpenSnippetIds((prev) => ({ ...prev, [snippet.id]: !isOpen }))
                      }
                    >
                      {isOpen ? '收起' : '编辑'}
                    </UiButton>
                    <UiButton
                      variant={armed ? 'danger' : 'ghost'}
                      size="sm"
                      onClick={() => handleDeleteSnippet(snippet.id)}
                    >
                      {armed ? '确认' : '删除'}
                    </UiButton>
                  </div>
                  {isOpen && (
                    <div className="border-t border-line p-2">
                      <textarea
                        data-dhl-part="textarea"
                        value={snippet.css}
                        rows={5}
                        spellCheck={false}
                        aria-label={`片段样式编辑器：${snippet.name}`}
                        placeholder="/* 独立样式片段，可随时勾选组合 */"
                        className="w-full min-h-[108px] rounded-control border border-[var(--input-bd,var(--line))] bg-[var(--input-bg,var(--surface))] p-2 font-mono text-xs leading-relaxed text-ink placeholder:text-ink-3 outline-none resize-y focus:border-[var(--input-bd-focus,var(--accent))]"
                        onChange={(e) => handleUpdateSnippet(snippet.id, { css: e.target.value })}
                        onKeyDown={(e) =>
                          handleCssTabKey(e, snippet.css, (nextCss) =>
                            handleUpdateSnippet(snippet.id, { css: nextCss })
                          )
                        }
                        onBlur={flushDraft}
                      />
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

export default ThemeCustomCssSection
