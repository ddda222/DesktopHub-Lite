/**
 * Win+V 独立剪贴板副窗业务视图：
 * - 与灵动岛剪贴板共享同一份后端数据与事件通道（clipboard-changed / snippets-changed）；
 * - 支持 全部 / 文本 / 图片 / 短语 四分类 SlidingTabs、键盘全闭环、色块预览、图片缩略图与弹性删除补位。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import Icon from '@/components/Icon'
import OverlayScrollbarRail from '@/components/OverlayScrollbar'
import SlidingTabs from '@/components/SlidingTabs'
import UiButton from '@/components/UiButton'
import { LiquidAmbientBackdrop, LiquidSurface } from '@/components/liquid-glass'
import { RbGradualBlur } from '@/components/rb'
import { runClipThumbnailBatch } from './thumbnailBatch'
import {
  copyClipboardPopupItem,
  hideClipboardPopup,
  invokeHost,
  listenHost,
  onClipboardPopupOpened,
  onUiState,
  openImagePreview,
  pasteClipboardPopupItem,
  readUiState,
  setClipboardPopupPinned
} from '@/lib/desktop/desktop'
import type { ClipboardRecord, SnippetItem, SnippetPayload } from '@/lib/desktop/types'
import { relativeTime } from '@/lib/format'
import { syncThemeCustomVarsForTheme } from '@/lib/themeCustomVars'
import { normalizeThemeMode } from '@/lib/themes'
import { useElasticDelete } from '@/lib/useElasticDelete'
import { useHubStore } from '@/store'
import './clipboard-popup.css'

type PopupTab = 'all' | 'text' | 'image' | 'snippets'

const TAB_ORDER: readonly PopupTab[] = ['all', 'text', 'image', 'snippets']
const TAB_LABELS: Record<PopupTab, string> = {
  all: '全部',
  text: '文本',
  image: '图片',
  snippets: '短语'
}

const COLOR_HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const COLOR_RGB_RE =
  /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i

function detectColorValue(text?: string | null): string | null {
  if (!text) return null
  const trimmed = text.trim()
  if (COLOR_HEX_RE.test(trimmed) || COLOR_RGB_RE.test(trimmed)) return trimmed
  return null
}

function normalizeSummary(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function shouldHideSnippetSummary(title: string, content: string): boolean {
  const nt = normalizeSummary(title).toLowerCase()
  const nc = normalizeSummary(content).toLowerCase()
  if (!nt || !nc) return !nc
  return nt === nc || (nt.length >= 6 && nc.startsWith(nt))
}

interface UnifiedRow {
  rowKey: string
  entryKind: 'clip' | 'snippet'
  id: string
  clip?: ClipboardRecord
  snippet?: SnippetItem
  colorSwatch: string | null
}

export function ClipboardPopupView() {
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const [clips, setClips] = useState<ClipboardRecord[]>([])
  const [snippets, setSnippets] = useState<SnippetItem[]>([])
  const [thumbs, setThumbs] = useState<Record<string, { url?: string; missing?: boolean }>>({})
  const [tab, setTab] = useState<PopupTab>('all')
  const [tabDir, setTabDir] = useState<1 | -1>(1)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [pinned, setPinned] = useState(false)
  const [loading, setLoading] = useState(true)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const searchRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const loadingThumbsRef = useRef<Set<string>>(new Set())
  const rowRefs = useRef<Array<HTMLDivElement | null>>([])

  const loadData = useCallback(async () => {
    try {
      const [clipRows, snippetPayload] = await Promise.all([
        invokeHost<ClipboardRecord[]>('list_clipboard_entries'),
        invokeHost<SnippetPayload>('list_snippets')
      ])
      setClips(Array.isArray(clipRows) ? clipRows : [])
      setSnippets(Array.isArray(snippetPayload?.entries) ? snippetPayload.entries : [])
      setErrorMsg(null)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '读取剪贴板失败')
    } finally {
      setLoading(false)
    }
  }, [])

  const applyThemeFromUi = useCallback((themeRaw: string, isReduced: boolean) => {
    const nextTheme = normalizeThemeMode(themeRaw)
    if (
      document.documentElement.dataset.theme !== nextTheme ||
      (nextTheme === 'custom' && document.documentElement.dataset.themeCustom !== '1')
    ) {
      document.documentElement.dataset.theme = nextTheme
      syncThemeCustomVarsForTheme(nextTheme)
    }
    useHubStore.setState((prev) =>
      prev.settings.theme === nextTheme && prev.ui.islandReducedMotion === isReduced
        ? prev
        : {
            settings: { ...prev.settings, theme: nextTheme },
            ui: { ...prev.ui, islandReducedMotion: isReduced }
          }
    )
  }, [])

  useEffect(() => {
    let active = true
    const offs: Array<() => void> = []

    const register = (p: Promise<() => void>) => {
      void p
        .then((off) => {
          if (!active) off()
          else offs.push(off)
        })
        .catch(() => {})
    }

    void readUiState()
      .then((ui) => {
        if (active && ui) applyThemeFromUi(ui.theme, Boolean(ui.islandReducedMotion))
      })
      .catch(() => {})

    void loadData()
    register(
      onUiState((ui) => {
        applyThemeFromUi(ui.theme, Boolean(ui.islandReducedMotion))
      })
    )
    register(
      listenHost('clipboard-changed', () => {
        void loadData()
      })
    )
    register(
      listenHost<SnippetPayload>('snippets-changed', (payload) => {
        if (Array.isArray(payload?.entries)) setSnippets(payload.entries)
      })
    )
    register(
      onClipboardPopupOpened((payload) => {
        setPinned(Boolean(payload.pinned))
        setQuery('')
        setActiveIndex(0)
        setErrorMsg(null)
        void loadData()
        window.requestAnimationFrame(() => {
          searchRef.current?.focus()
          searchRef.current?.select()
        })
      })
    )

    return () => {
      active = false
      offs.forEach((off) => off())
    }
  }, [applyThemeFromUi, loadData])

  const rows = useMemo<UnifiedRow[]>(() => {
    const q = query.trim().toLowerCase()
    const list: UnifiedRow[] = []

    if (tab === 'all' || tab === 'text' || tab === 'image') {
      for (const clip of clips) {
        if (tab === 'text' && clip.kind !== 'text') continue
        if (tab === 'image' && clip.kind !== 'image') continue
        if (q) {
          const hay = `${clip.text ?? ''} ${clip.note ?? ''} ${clip.group}`.toLowerCase()
          if (!hay.includes(q)) continue
        }
        list.push({
          rowKey: `clip:${clip.id}`,
          entryKind: 'clip',
          id: clip.id,
          clip,
          colorSwatch: clip.kind === 'text' ? detectColorValue(clip.text) : null
        })
      }
    }

    if (tab === 'all' || tab === 'snippets') {
      for (const snippet of snippets) {
        if (q) {
          const hay = `${snippet.title} ${snippet.content} ${snippet.account ?? ''} ${snippet.group}`.toLowerCase()
          if (!hay.includes(q)) continue
        }
        list.push({
          rowKey: `snippet:${snippet.id}`,
          entryKind: 'snippet',
          id: snippet.id,
          snippet,
          colorSwatch: null
        })
      }
    }

    return list
  }, [clips, snippets, tab, query])

  // 并发加载可见图片缩略图（仅针对尚未缓存的图片条目）。
  useEffect(() => {
    const candidates = rows
      .map((r) => r.clip)
      .filter((c): c is ClipboardRecord => Boolean(c && c.kind === 'image'))
      .slice(0, 24)
      .map((c) => ({
        id: c.id,
        kind: c.kind,
        imageUrl: thumbs[c.id]?.url,
        imageMissing: thumbs[c.id]?.missing
      }))

    if (candidates.length === 0) return
    void runClipThumbnailBatch({
      items: candidates,
      loadingIds: loadingThumbsRef.current,
      readThumbnail: (id) => invokeHost<string>('read_clipboard_thumbnail', { id }),
      applyPatches: (patches) => {
        setThumbs((prev) => {
          const next = { ...prev }
          patches.forEach((patch, id) => {
            next[id] = { url: patch.imageUrl, missing: patch.imageMissing }
          })
          return next
        })
      }
    })
  }, [rows, thumbs])

  useEffect(() => {
    setActiveIndex((prev) => {
      if (rows.length === 0) return 0
      return Math.min(prev, rows.length - 1)
    })
  }, [rows.length])

  useEffect(() => {
    const el = rowRefs.current[activeIndex]
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, tab])

  // 切页时单次纯合成层微滑入（无常驻 rAF，respect reducedMotion）。
  useLayoutEffect(() => {
    const el = listRef.current
    if (!el || reducedMotion) return
    el.style.opacity = '0.72'
    el.style.transform = `translate3d(${tabDir * 10}px, 0, 0)`
    const raf = window.requestAnimationFrame(() => {
      el.style.opacity = '1'
      el.style.transform = 'translate3d(0, 0, 0)'
    })
    return () => window.cancelAnimationFrame(raf)
  }, [tab, tabDir, reducedMotion])

  const elastic = useElasticDelete(listRef, '.clip-popup-row', reducedMotion, `${tab}:${rows.length}`)

  const switchTab = useCallback(
    (next: PopupTab) => {
      if (next === tab) return
      const curIdx = TAB_ORDER.indexOf(tab)
      const nextIdx = TAB_ORDER.indexOf(next)
      setTabDir(nextIdx >= curIdx ? 1 : -1)
      setTab(next)
      setActiveIndex(0)
    },
    [tab]
  )

  const handlePaste = useCallback(async (row: UnifiedRow) => {
    try {
      setErrorMsg(null)
      if (row.entryKind === 'clip') {
        await pasteClipboardPopupItem({ kind: 'clip', id: row.id })
      } else if (row.snippet) {
        const snippetField = row.snippet.kind === 'credential' ? 'account' : undefined
        await pasteClipboardPopupItem({ kind: 'snippet', id: row.id, snippetField })
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '回贴失败')
    }
  }, [])

  const handleCopyOnly = useCallback(async (row: UnifiedRow) => {
    try {
      setErrorMsg(null)
      if (row.entryKind === 'clip') {
        await copyClipboardPopupItem({ kind: 'clip', id: row.id })
      } else if (row.snippet) {
        const snippetField = row.snippet.kind === 'credential' ? 'account' : undefined
        await copyClipboardPopupItem({ kind: 'snippet', id: row.id, snippetField })
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '复制失败')
    }
  }, [])

  const handleTogglePinEntry = useCallback(async (row: UnifiedRow) => {
    try {
      setErrorMsg(null)
      if (row.entryKind === 'clip' && row.clip) {
        await invokeHost('edit_clipboard_entry', {
          id: row.id,
          favorite: !row.clip.favorite,
          note: row.clip.note ?? ''
        })
      } else if (row.snippet) {
        await invokeHost('save_snippet', {
          snippet: {
            id: row.snippet.id,
            kind: row.snippet.kind ?? 'text',
            title: row.snippet.title,
            content: row.snippet.content,
            account: row.snippet.account,
            group: row.snippet.group,
            pinned: !row.snippet.pinned
          }
        })
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '更新置顶状态失败')
    }
  }, [])

  const handleDeleteEntry = useCallback(
    async (row: UnifiedRow) => {
      await elastic.runElasticDelete(row.rowKey, async () => {
        try {
          setErrorMsg(null)
          if (row.entryKind === 'clip' && row.clip) {
            await invokeHost('delete_clipboard_entries', {
              ids: [row.id],
              expectedFavorites: row.clip.favorite ? 1 : 0
            })
          } else {
            await invokeHost('delete_snippet', { id: row.id })
          }
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : '删除失败')
        }
      })
    },
    [elastic]
  )

  const handleToggleWindowPin = useCallback(async () => {
    const next = !pinned
    setPinned(next)
    try {
      await setClipboardPopupPinned(next)
    } catch {
      setPinned(!next)
    }
  }, [pinned])

  const handlePreviewImage = useCallback(async (id: string) => {
    try {
      setErrorMsg(null)
      await openImagePreview('clipboard', id)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '打开图片预览失败')
    }
  }, [])

  const handleClose = useCallback(() => {
    void hideClipboardPopup(true)
  }, [])

  const handleStartDrag = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement | null
    if (target?.closest('button, input, textarea, a, [role="tab"], [role="button"]')) return
    void getCurrentWindow().startDragging()
  }, [])

  const handleKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLElement>) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        handleClose()
        return
      }
      if (e.key === 'Tab') {
        e.preventDefault()
        const idx = TAB_ORDER.indexOf(tab)
        const nextIdx = (idx + (e.shiftKey ? TAB_ORDER.length - 1 : 1)) % TAB_ORDER.length
        switchTab(TAB_ORDER[nextIdx])
        return
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        if (rows.length > 0) setActiveIndex((i) => (i + 1) % rows.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        if (rows.length > 0) setActiveIndex((i) => (i - 1 + rows.length) % rows.length)
        return
      }
      const current = rows[activeIndex]
      if (!current) return
      if (e.key === 'Enter') {
        e.preventDefault()
        if (e.ctrlKey || e.metaKey) {
          void handleCopyOnly(current)
        } else {
          void handlePaste(current)
        }
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') {
        e.preventDefault()
        void handleTogglePinEntry(current)
        return
      }
      if (e.key === 'Delete') {
        const isTyping =
          document.activeElement === searchRef.current && query.length > 0
        if (!isTyping) {
          e.preventDefault()
          void handleDeleteEntry(current)
        }
      }
    },
    [
      activeIndex,
      handleClose,
      handleCopyOnly,
      handleDeleteEntry,
      handlePaste,
      handleTogglePinEntry,
      query.length,
      rows,
      switchTab,
      tab
    ]
  )

  return (
    <main className="clip-popup-root" onKeyDown={handleKeyDown}>
      <LiquidAmbientBackdrop intensity="vivid" inset={14} radius={18} />
      <LiquidSurface variant="shell" data-dhl-part="clipboard-popup-shell" className="clip-popup-shell rounded-shell">
        <div
          className="clip-popup-drag-strip"
          data-tauri-drag-region
          aria-hidden="true"
          onPointerDown={handleStartDrag}
        >
          <span className="clip-popup-drag-pill" />
        </div>
        <header
          data-dhl-part="clipboard-popup-header"
          className="clip-popup-header"
          data-tauri-drag-region
          onPointerDown={handleStartDrag}
        >
          <div data-dhl-part="input" className="clip-popup-search lg-glass-input">
            <Icon name="search" size={14} className="shrink-0 text-ink-3" aria-hidden="true" />
            <input
              ref={searchRef}
              className="dhl-bare-input"
              type="text"
              value={query}
              placeholder="搜索剪贴板与短语…"
              aria-label="搜索剪贴板与常用短语"
              onChange={(e) => {
                setQuery(e.target.value)
                setActiveIndex(0)
              }}
            />
            {query ? (
              <UiButton
                variant="ghost"
                size="sm"
                iconOnly
                aria-label="清空搜索"
                onClick={() => {
                  setQuery('')
                  setActiveIndex(0)
                  searchRef.current?.focus()
                }}
              >
                <Icon name="close" size={12} aria-hidden="true" />
              </UiButton>
            ) : null}
          </div>
          <UiButton
            variant="ghost"
            size="md"
            iconOnly
            active={pinned}
            aria-pressed={pinned}
            title={pinned ? '取消固定' : '固定窗口'}
            aria-label={pinned ? '取消固定窗口' : '固定窗口不自动收起'}
            onClick={() => void handleToggleWindowPin()}
          >
            <Icon name="pin" size={14} aria-hidden="true" />
          </UiButton>
          <UiButton
            variant="ghost"
            size="md"
            iconOnly
            title="关闭"
            aria-label="关闭剪贴板窗口"
            onClick={handleClose}
          >
            <Icon name="close" size={14} aria-hidden="true" />
          </UiButton>
        </header>

        <div className="clip-popup-tabs-bar">
          <SlidingTabs activeKey={tab} ariaLabel="剪贴板分类" compact>
            {TAB_ORDER.map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                data-dhl-part="tab-item"
                data-active={tab === key ? 'true' : 'false'}
                aria-selected={tab === key}
                className={`dhl-tab-text${tab === key ? ' is-active' : ''}`}
                onClick={() => switchTab(key)}
              >
                {TAB_LABELS[key]}
              </button>
            ))}
          </SlidingTabs>
          <span className="clip-popup-count">{rows.length} 项</span>
        </div>

        <div className="clip-popup-list-wrap">
          <div
            ref={listRef}
            data-dhl-part="clipboard-popup-list"
            className="clip-popup-list dhl-overlay-scroll-hide"
            role="listbox"
            aria-label="剪贴板条目列表"
          >
            {loading ? (
              <div className="clip-popup-empty" role="status">
                加载中…
              </div>
            ) : rows.length === 0 ? (
              <div className="clip-popup-empty" role="status">
                <Icon name="clipboard" size={20} className="text-ink-3" aria-hidden="true" />
                <span>{query ? '没有匹配的条目' : '暂无剪贴板记录'}</span>
              </div>
            ) : (
              rows.map((row, idx) => {
                const isActive = idx === activeIndex
                const isDeleting = elastic.isDeleting(row.rowKey)
                const isPinnedItem =
                  row.entryKind === 'clip'
                    ? Boolean(row.clip?.favorite)
                    : Boolean(row.snippet?.pinned)

                const badgeText =
                  row.entryKind === 'clip'
                    ? row.clip?.kind === 'image'
                      ? '图片'
                      : row.colorSwatch
                        ? '色值'
                        : row.clip?.group && row.clip.group !== '未分组'
                          ? row.clip.group
                          : '文本'
                    : row.snippet?.kind === 'credential'
                      ? '账密'
                      : row.snippet?.group && row.snippet.group !== '未分组'
                        ? row.snippet.group
                        : '短语'

                const thumbInfo = row.clip ? thumbs[row.clip.id] : undefined

                return (
                  <div
                    key={row.rowKey}
                    ref={(el) => {
                      rowRefs.current[idx] = el
                    }}
                    role="option"
                    aria-selected={isActive}
                    data-dhl-part="clipboard-item"
                    data-active={isActive ? 'true' : 'false'}
                    className={`clip-popup-row${isActive ? ' is-active' : ''}${
                      isDeleting ? ' dhl-row-deleting' : ''
                    }`}
                    onMouseEnter={() => setActiveIndex(idx)}
                  >
                    {row.clip?.kind === 'image' ? (
                      <button
                        type="button"
                        className="clip-popup-thumb-btn"
                        disabled={Boolean(thumbInfo?.missing)}
                        title={thumbInfo?.missing ? '图片文件已缺失' : '查看大图预览'}
                        aria-label={thumbInfo?.missing ? '图片文件已缺失' : '查看大图预览'}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handlePreviewImage(row.id)
                        }}
                      >
                        <div className="clip-popup-thumb-frame">
                          {thumbInfo?.url ? (
                            <img src={thumbInfo.url} alt="剪贴板图片预览" draggable={false} />
                          ) : (
                            <Icon name="image" size={16} className="text-ink-3" aria-hidden="true" />
                          )}
                          {!thumbInfo?.missing ? (
                            <span className="clip-popup-thumb-hint" aria-hidden="true">
                              <Icon name="eye" size={12} aria-hidden="true" />
                            </span>
                          ) : null}
                        </div>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      className={`clip-popup-row-main${
                        row.clip?.kind === 'image' ? ' has-thumb-sibling' : ''
                      }`}
                      onClick={() => void handlePaste(row)}
                    >
                      {row.clip?.kind === 'image' ? null : row.colorSwatch ? (
                        <span
                          className="clip-popup-color-swatch"
                          style={{ backgroundColor: row.colorSwatch }}
                          aria-hidden="true"
                        />
                      ) : row.snippet?.kind === 'credential' ? (
                        <Icon
                          name="key"
                          size={14}
                          className="shrink-0 mt-0.5 text-ink-2"
                          aria-hidden="true"
                        />
                      ) : null}

                      <div className="clip-popup-row-body">
                        {row.entryKind === 'clip' && row.clip ? (
                          row.clip.kind === 'image' ? (
                            <div className="clip-popup-row-text tabular-nums">
                              {row.clip.width && row.clip.height
                                ? `${row.clip.width} × ${row.clip.height}`
                                : '图片条目'}
                            </div>
                          ) : (
                            <div className="clip-popup-row-text">
                              {row.clip.text ?? '（空文本）'}
                            </div>
                          )
                        ) : row.snippet ? (
                          <>
                            <div className="clip-popup-row-text font-medium">
                              {row.snippet.title}
                            </div>
                            {row.snippet.kind === 'credential' ? (
                              row.snippet.account ? (
                                <div className="clip-popup-row-meta truncate">
                                  {row.snippet.account}
                                </div>
                              ) : null
                            ) : !shouldHideSnippetSummary(row.snippet.title, row.snippet.content) ? (
                              <div className="clip-popup-row-meta truncate">
                                {normalizeSummary(row.snippet.content)}
                              </div>
                            ) : null}
                          </>
                        ) : null}

                        <div className="clip-popup-row-meta">
                          <span className="clip-popup-badge">{badgeText}</span>
                          {isPinnedItem ? (
                            <Icon name="pin" size={11} className="text-ink-2" aria-hidden="true" />
                          ) : null}
                          <span className="truncate">
                            {relativeTime(
                              row.entryKind === 'clip'
                                ? row.clip?.copiedAt ?? Date.now()
                                : row.snippet?.updatedAt ?? Date.now()
                            )}
                          </span>
                        </div>
                      </div>
                    </button>

                    <div className="clip-popup-row-actions">
                      {row.clip?.kind === 'image' ? (
                        <UiButton
                          variant="ghost"
                          size="sm"
                          iconOnly
                          disabled={Boolean(thumbInfo?.missing)}
                          title="大图预览"
                          aria-label="打开图片预览窗口"
                          onClick={(e) => {
                            e.stopPropagation()
                            void handlePreviewImage(row.id)
                          }}
                        >
                          <Icon name="eye" size={12} aria-hidden="true" />
                        </UiButton>
                      ) : null}
                      <UiButton
                        variant="ghost"
                        size="sm"
                        iconOnly
                        active={isPinnedItem}
                        title={isPinnedItem ? '取消置顶/收藏' : '置顶/收藏 (Ctrl+P)'}
                        aria-label={isPinnedItem ? '取消置顶' : '置顶或收藏'}
                        onClick={() => void handleTogglePinEntry(row)}
                      >
                        <Icon name="pin" size={12} aria-hidden="true" />
                      </UiButton>
                      <UiButton
                        variant="ghost"
                        size="sm"
                        iconOnly
                        title="仅复制 (Ctrl+Enter)"
                        aria-label="仅复制到剪贴板"
                        onClick={() => void handleCopyOnly(row)}
                      >
                        <Icon name="copy" size={12} aria-hidden="true" />
                      </UiButton>
                      <UiButton
                        variant="ghost"
                        size="sm"
                        iconOnly
                        title="删除 (Delete)"
                        aria-label="删除条目"
                        onClick={() => void handleDeleteEntry(row)}
                      >
                        <Icon name="trash" size={12} aria-hidden="true" />
                      </UiButton>
                    </div>
                  </div>
                )
              })
            )}
          </div>
          <RbGradualBlur scrollRef={listRef} height={22} />
          <OverlayScrollbarRail scrollRef={listRef} compact />
        </div>

        {errorMsg ? (
          <div className="clip-popup-error" role="alert">
            {errorMsg}
          </div>
        ) : null}

        <footer className="clip-popup-footer">
          <span>Enter 粘贴 · Ctrl+Enter 复制</span>
          <span>Tab 切页 · Esc 关闭</span>
        </footer>
      </LiquidSurface>
    </main>
  )
}

export default ClipboardPopupView
