/**
 * 独立文件快速预览窗口根组件（quick-look / quick-look-* 窗口）：
 * 支持单栏 / 左右并排 / 上下分屏 / 四格网格、独立阅读皮肤、置顶、隐私防录屏与未保存草稿保护。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import AppLogo from '@/components/AppLogo'
import HubMotionConfig from '@/components/HubMotionConfig'
import Icon from '@/components/Icon'
import SegmentedControl, { type SegmentedOption } from '@/components/SegmentedControl'
import UiButton from '@/components/UiButton'
import { LiquidAmbientBackdrop, LiquidSurface } from '@/components/liquid-glass'
import {
  QL_READER_THEME_STORAGE_KEY,
  type FilePreview,
  type QuickLookLayout,
  type QuickLookReaderTheme,
} from '@/features/files/filePreviewFormat'
import QuickLookViewer, { type QuickLookViewerHandle } from '@/features/files/QuickLookViewer'
import {
  desktopFilesToShelfItems,
  hydrateShelfSnapshot,
  loadShelfPreview,
  matchesQuickLookTarget,
  normalizeQuickLookEntries,
  openShelfFileWithSystem,
  refreshShelf,
  revealQuickLookFile,
  useShelfStore,
  type DesktopFileLike,
  type QuickLookSavedPayload,
  type QuickLookSource,
  type ShelfItem,
  type ShelfSnapshot,
} from '@/features/files/shelf'
import { invokeHost, listenHost, onUiState, readUiState } from '@/lib/desktop/desktop'
import { initThemeCustomVarsSync, syncThemeCustomVarsForTheme } from '@/lib/theme-custom/presetStore'
import { normalizeThemeMode } from '@/lib/themes'
import { useWindowCapturePrivacy } from '@/lib/useWindowCapturePrivacy'
import { useHubStore } from '@/store'
import './windows.css'

interface QuickLookInitialPayload {
  source?: QuickLookSource
  targetId?: string | null
  entries?: ShelfItem[]
  undoCount?: number
  alwaysOnTop?: boolean
}

type QuickLookSelectEvent =
  | string
  | {
      source?: QuickLookSource
      targetId?: string | null
      itemId?: string | null
      filePath?: string | null
    }

interface QuickLookFileSavedEvent {
  id?: string
  path?: string
  itemId?: string
  size?: number
  modifiedMs?: number
}

interface PaneState {
  itemId: string
  preview: FilePreview | null
  loading: boolean
  error: string
}

interface PendingGuard {
  kind: 'close' | 'layout' | 'select'
  dirtyIndices: number[]
  nextLayout?: QuickLookLayout
  nextItemId?: string
}

const LAYOUT_SLOT_COUNTS: Record<QuickLookLayout, number> = {
  single: 1,
  'split-v': 2,
  'split-h': 2,
  'grid-4': 4,
}

const LAYOUT_OPTIONS: SegmentedOption<QuickLookLayout>[] = [
  { value: 'single', label: '单栏' },
  { value: 'split-v', label: '左右' },
  { value: 'split-h', label: '上下' },
  { value: 'grid-4', label: '四格' },
]

function readStoredReaderTheme(): QuickLookReaderTheme {
  try {
    const raw = window.localStorage.getItem(QL_READER_THEME_STORAGE_KEY)
    if (raw === 'light' || raw === 'dark') {
      return raw
    }
  } catch {
    // ignore storage errors
  }
  // 默认与整套深色玻璃主题融合，仍支持一键切换浅色阅读
  return 'dark'
}

function readUrlQuickLookHint(): { source: QuickLookSource | null; targetId: string | null } {
  try {
    const params = new URLSearchParams(window.location.search)
    const rawSource = params.get('ql_source')
    const source: QuickLookSource | null =
      rawSource === 'desktop' ? 'desktop' : rawSource === 'shelf' ? 'shelf' : null
    const rawTarget = params.get('ql_target')
    return {
      source,
      targetId: rawTarget && rawTarget.trim() ? rawTarget.trim() : null,
    }
  } catch {
    return { source: null, targetId: null }
  }
}

export function QuickLookWindow() {
  const shelfEntries = useShelfStore((s) => s.entries)
  const shelfError = useShelfStore((s) => s.error)

  const [source, setSource] = useState<QuickLookSource>('shelf')
  const [desktopEntries, setDesktopEntries] = useState<ShelfItem[]>([])
  const [initializing, setInitializing] = useState(true)
  const [initError, setInitError] = useState('')
  const [layout, setLayout] = useState<QuickLookLayout>('single')
  const [panes, setPanes] = useState<PaneState[]>([{ itemId: '', preview: null, loading: false, error: '' }])
  const [focusedPaneIndex, setFocusedPaneIndex] = useState(0)
  const [paneDirtyMap, setPaneDirtyMap] = useState<Record<number, boolean>>({})
  const [alwaysOnTop, setAlwaysOnTop] = useState(false)
  const [isMaximized, setIsMaximized] = useState(false)
  const [readerTheme, setReaderTheme] = useState<QuickLookReaderTheme>(readStoredReaderTheme)
  const [pendingGuard, setPendingGuard] = useState<PendingGuard | null>(null)
  const [guardBusy, setGuardBusy] = useState(false)

  const viewerRefs = useRef<Record<number, QuickLookViewerHandle | null>>({})
  const panesRef = useRef<PaneState[]>(panes)
  const layoutRef = useRef<QuickLookLayout>(layout)
  const focusedPaneRef = useRef<number>(focusedPaneIndex)
  const entriesRef = useRef<ShelfItem[]>([])
  const sourceRef = useRef<QuickLookSource>(source)
  const paneDirtyMapRef = useRef<Record<number, boolean>>(paneDirtyMap)
  const pendingGuardRef = useRef<PendingGuard | null>(pendingGuard)
  const loadSeqRef = useRef<Record<number, number>>({})
  const allowCloseRef = useRef(false)

  const activeEntries = useMemo(
    () => (source === 'desktop' ? desktopEntries : shelfEntries),
    [desktopEntries, shelfEntries, source],
  )

  panesRef.current = panes
  layoutRef.current = layout
  focusedPaneRef.current = focusedPaneIndex
  entriesRef.current = activeEntries
  sourceRef.current = source
  paneDirtyMapRef.current = paneDirtyMap
  pendingGuardRef.current = pendingGuard

  const privacy = useWindowCapturePrivacy()

  const findEntry = useCallback(
    (itemId: string): ShelfItem | undefined => activeEntries.find((e) => e.id === itemId),
    [activeEntries],
  )

  const indexOfEntry = useCallback(
    (itemId: string): number => activeEntries.findIndex((e) => e.id === itemId),
    [activeEntries],
  )

  const bindViewerRef = useCallback((idx: number, handle: QuickLookViewerHandle | null) => {
    viewerRefs.current[idx] = handle
  }, [])

  const loadPane = useCallback(async (idx: number, itemId: string, candidateList?: ShelfItem[]) => {
    const list = candidateList ?? entriesRef.current
    const target = list.find((e) => e.id === itemId)
    if (!target) {
      setPanes((prev) =>
        prev.map((p, i) =>
          i === idx ? { itemId: '', preview: null, loading: false, error: '' } : p,
        ),
      )
      return
    }

    const seq = (loadSeqRef.current[idx] ?? 0) + 1
    loadSeqRef.current[idx] = seq

    setPanes((prev) =>
      prev.map((p, i) =>
        i === idx ? { ...p, itemId: target.id, loading: true, error: '' } : p,
      ),
    )

    try {
      const preview = await loadShelfPreview(target, sourceRef.current)
      if (loadSeqRef.current[idx] !== seq) return
      setPanes((prev) =>
        prev.map((p, i) =>
          i === idx ? { itemId: target.id, preview, loading: false, error: '' } : p,
        ),
      )
    } catch (err) {
      if (loadSeqRef.current[idx] !== seq) return
      const msg = err instanceof Error ? err.message : String(err)
      setPanes((prev) =>
        prev.map((p, i) =>
          i === idx ? { itemId: target.id, preview: null, loading: false, error: msg } : p,
        ),
      )
    }
  }, [])

  const applyLayoutNow = useCallback(
    (nextLayout: QuickLookLayout) => {
      const count = LAYOUT_SLOT_COUNTS[nextLayout]
      const list = entriesRef.current
      const prevPanes = panesRef.current
      const used = new Set<string>()
      const nextPanes: PaneState[] = []

      for (let i = 0; i < count; i++) {
        const existing = prevPanes[i]
        if (existing?.itemId && list.some((e) => e.id === existing.itemId)) {
          used.add(existing.itemId)
          nextPanes.push(existing)
        } else {
          const fallback = list.find((e) => !used.has(e.id)) ?? list[0]
          if (fallback) {
            used.add(fallback.id)
            nextPanes.push({ itemId: fallback.id, preview: null, loading: true, error: '' })
          } else {
            nextPanes.push({ itemId: '', preview: null, loading: false, error: '' })
          }
        }
      }

      setLayout(nextLayout)
      setPanes(nextPanes)
      setFocusedPaneIndex((prev) => Math.min(prev, count - 1))

      nextPanes.forEach((pane, idx) => {
        if (pane.itemId && !pane.preview && pane.loading) {
          void loadPane(idx, pane.itemId, list)
        }
      })
    },
    [loadPane],
  )

  const getDirtyPaneIndices = useCallback((): number[] => {
    const dirty: number[] = []
    panesRef.current.forEach((_, idx) => {
      const refDirty = viewerRefs.current[idx]?.hasDirtyChanges?.() ?? false
      if (refDirty || paneDirtyMapRef.current[idx]) {
        dirty.push(idx)
      }
    })
    return dirty
  }, [])

  const requestLayoutChange = useCallback(
    (nextLayout: QuickLookLayout) => {
      if (nextLayout === layoutRef.current) return
      const nextCount = LAYOUT_SLOT_COUNTS[nextLayout]
      const dirtyIndices = getDirtyPaneIndices().filter((i) => i >= nextCount)
      if (dirtyIndices.length > 0) {
        setPendingGuard({ kind: 'layout', dirtyIndices, nextLayout })
        return
      }
      applyLayoutNow(nextLayout)
    },
    [applyLayoutNow, getDirtyPaneIndices],
  )

  const stepPane = useCallback(
    (idx: number, delta: number) => {
      const list = entriesRef.current
      if (!list.length) return
      const current = panesRef.current[idx]
      const currentIdx = list.findIndex((e) => e.id === current?.itemId)
      const nextIdx =
        currentIdx < 0
          ? 0
          : (currentIdx + delta + list.length) % list.length
      const nextItem = list[nextIdx]
      if (nextItem) {
        void loadPane(idx, nextItem.id, list)
      }
    },
    [loadPane],
  )

  const bootstrapQuickLook = useCallback(async () => {
    setInitializing(true)
    setInitError('')
    try {
      const urlHint = readUrlQuickLookHint()
      let initial: QuickLookInitialPayload | null = null
      try {
        initial = await invokeHost<QuickLookInitialPayload | null>('quick_look_get_initial')
      } catch {
        const fallbackTarget = await invokeHost<string | null>('quick_look_target').catch(
          () => urlHint.targetId,
        )
        initial = {
          source: urlHint.source ?? 'shelf',
          targetId: fallbackTarget ?? urlHint.targetId,
        }
      }

      const nextSource: QuickLookSource =
        initial?.source === 'desktop' || (!initial?.source && urlHint.source === 'desktop')
          ? 'desktop'
          : 'shelf'
      sourceRef.current = nextSource
      setSource(nextSource)
      if (typeof initial?.alwaysOnTop === 'boolean') {
        setAlwaysOnTop(initial.alwaysOnTop)
      }

      let entries: ShelfItem[] = []
      if (Array.isArray(initial?.entries)) {
        entries = normalizeQuickLookEntries(initial.entries, nextSource)
        if (nextSource === 'desktop') {
          setDesktopEntries(entries)
        } else {
          hydrateShelfSnapshot({
            entries,
            undoCount: initial.undoCount ?? 0,
          })
        }
      } else if (nextSource === 'desktop') {
        const files = await invokeHost<DesktopFileLike[]>('list_desktop_files')
        entries = normalizeQuickLookEntries(desktopFilesToShelfItems(files ?? []), 'desktop')
        setDesktopEntries(entries)
      } else {
        await refreshShelf()
        entries = normalizeQuickLookEntries(useShelfStore.getState().entries, 'shelf')
      }

      entriesRef.current = entries

      const targetId = initial?.targetId ?? urlHint.targetId ?? null
      let initialItem: ShelfItem | undefined
      if (targetId) {
        initialItem = entries.find((e) => matchesQuickLookTarget(e, targetId, nextSource))
      }
      if (!initialItem) {
        initialItem = entries[0]
      }

      if (initialItem) {
        setPanes([{ itemId: initialItem.id, preview: null, loading: true, error: '' }])
        setFocusedPaneIndex(0)
        setInitializing(false)
        await loadPane(0, initialItem.id, entries)
      } else {
        setPanes([{ itemId: '', preview: null, loading: false, error: '' }])
        setInitializing(false)
      }
    } catch (err) {
      setInitError(err instanceof Error ? err.message : String(err))
      setInitializing(false)
    }
  }, [loadPane])

  const handleClose = useCallback(async () => {
    const dirtyIndices = getDirtyPaneIndices()
    if (dirtyIndices.length > 0) {
      setPendingGuard({ kind: 'close', dirtyIndices })
      return
    }
    allowCloseRef.current = true
    try {
      await getCurrentWindow().close()
    } catch {
      // ignore
    }
  }, [getDirtyPaneIndices])

  const handleMinimize = useCallback(async () => {
    try {
      await getCurrentWindow().minimize()
    } catch {
      // ignore
    }
  }, [])

  const handleToggleMaximize = useCallback(async () => {
    try {
      const win = getCurrentWindow()
      await win.toggleMaximize()
      const max = await win.isMaximized()
      setIsMaximized(max)
    } catch {
      // ignore
    }
  }, [])

  const handleToggleAlwaysOnTop = useCallback(async () => {
    const next = !alwaysOnTop
    setAlwaysOnTop(next)
    try {
      await invokeHost('set_quick_look_always_on_top', { alwaysOnTop: next })
    } catch {
      try {
        await getCurrentWindow().setAlwaysOnTop(next)
      } catch {
        setAlwaysOnTop(!next)
      }
    }
  }, [alwaysOnTop])

  const handleCycleReaderTheme = useCallback(() => {
    setReaderTheme((prev) => {
      const next: QuickLookReaderTheme = prev === 'light' ? 'dark' : 'light'
      try {
        window.localStorage.setItem(QL_READER_THEME_STORAGE_KEY, next)
      } catch {
        // ignore
      }
      return next
    })
  }, [])

  const handlePaneSaved = useCallback(
    (idx: number, payload: QuickLookSavedPayload) => {
      setPaneDirtyMap((prev) => ({ ...prev, [idx]: false }))
      const current = panesRef.current[idx]
      if (current?.itemId && payload?.id === current.itemId) {
        void loadPane(idx, current.itemId)
      }
    },
    [loadPane],
  )

  const handleOpenSystem = useCallback((item: ShelfItem) => {
    void openShelfFileWithSystem(item, sourceRef.current)
  }, [])

  const handleReveal = useCallback((item: ShelfItem) => {
    void revealQuickLookFile(item, sourceRef.current)
  }, [])

  const executeGuardContinuation = useCallback(
    async (guard: PendingGuard) => {
      setPendingGuard(null)
      if (guard.kind === 'close') {
        allowCloseRef.current = true
        await getCurrentWindow().close()
      } else if (guard.kind === 'layout' && guard.nextLayout) {
        applyLayoutNow(guard.nextLayout)
      } else if (guard.kind === 'select' && guard.nextItemId) {
        await loadPane(focusedPaneRef.current, guard.nextItemId)
      }
    },
    [applyLayoutNow, loadPane],
  )

  const resolveGuardSaveAndContinue = useCallback(async () => {
    if (!pendingGuard || guardBusy) return
    setGuardBusy(true)
    try {
      for (const idx of pendingGuard.dirtyIndices) {
        const ok = await viewerRefs.current[idx]?.saveEdits?.()
        if (!ok) {
          setGuardBusy(false)
          return
        }
      }
      await executeGuardContinuation(pendingGuard)
    } finally {
      setGuardBusy(false)
    }
  }, [executeGuardContinuation, guardBusy, pendingGuard])

  const resolveGuardDiscard = useCallback(async () => {
    if (!pendingGuard || guardBusy) return
    for (const idx of pendingGuard.dirtyIndices) {
      viewerRefs.current[idx]?.discardAndReset?.()
    }
    setPaneDirtyMap((prev) => {
      const next = { ...prev }
      for (const idx of pendingGuard.dirtyIndices) {
        next[idx] = false
      }
      return next
    })
    await executeGuardContinuation(pendingGuard)
  }, [executeGuardContinuation, guardBusy, pendingGuard])

  const cancelGuard = useCallback(() => {
    setPendingGuard(null)
  }, [])

  const handleStartDrag = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    void getCurrentWindow().startDragging()
  }, [])

  const syncGlobalFromUiRef = useRef(privacy.syncGlobalFromUi)
  const refreshPrivacyRef = useRef(privacy.refreshPrivacy)
  const bootstrapQuickLookRef = useRef(bootstrapQuickLook)
  const handleCloseRef = useRef(handleClose)
  const getDirtyPaneIndicesRef = useRef(getDirtyPaneIndices)
  const loadPaneRef = useRef(loadPane)
  syncGlobalFromUiRef.current = privacy.syncGlobalFromUi
  refreshPrivacyRef.current = privacy.refreshPrivacy
  bootstrapQuickLookRef.current = bootstrapQuickLook
  handleCloseRef.current = handleClose
  getDirtyPaneIndicesRef.current = getDirtyPaneIndices
  loadPaneRef.current = loadPane

  useEffect(() => {
    initThemeCustomVarsSync()
    let active = true
    const unsubs: Array<() => void> = []

    const addUnsub = (p: Promise<() => void>) => {
      void p.then((u) => {
        if (!active) u()
        else unsubs.push(u)
      })
    }

    const syncReducedMotion = (reduced: boolean) => {
      useHubStore.setState((prev) =>
        prev.ui.islandReducedMotion === reduced
          ? prev
          : { ui: { ...prev.ui, islandReducedMotion: reduced } },
      )
    }

    const syncThemeIfChanged = (theme?: string | null) => {
      const nextTheme = normalizeThemeMode(theme)
      if (
        document.documentElement.dataset.theme !== nextTheme ||
        (nextTheme === 'custom' && document.documentElement.dataset.themeCustom !== '1')
      ) {
        document.documentElement.dataset.theme = nextTheme
        syncThemeCustomVarsForTheme(nextTheme)
      }
    }

    void readUiState().then((ui) => {
      if (!active) return
      syncThemeIfChanged(ui?.theme)
      syncGlobalFromUiRef.current(ui)
      syncReducedMotion(Boolean(ui.islandReducedMotion))
    })

    addUnsub(
      onUiState((ui) => {
        if (!active) return
        syncThemeIfChanged(ui?.theme)
        syncGlobalFromUiRef.current(ui)
        syncReducedMotion(Boolean(ui.islandReducedMotion))
      }),
    )

    void refreshPrivacyRef.current()

    addUnsub(
      listenHost<ShelfSnapshot | null>('file-shelf-changed', (snapshot) => {
        if (!active || sourceRef.current !== 'shelf') return
        if (snapshot && Array.isArray(snapshot.entries)) {
          hydrateShelfSnapshot(snapshot)
        } else {
          void refreshShelf()
        }
      }),
    )

    addUnsub(
      listenHost<QuickLookSelectEvent>('quick-look-select', (payload) => {
        if (!active || !payload) return
        if (typeof payload !== 'string' && payload.source && payload.source !== sourceRef.current) {
          void bootstrapQuickLookRef.current()
          return
        }
        const list = entriesRef.current
        const curSource = sourceRef.current
        const target =
          typeof payload === 'string'
            ? list.find((e) => matchesQuickLookTarget(e, payload, curSource))
            : (payload.targetId ? list.find((e) => matchesQuickLookTarget(e, payload.targetId!, curSource)) : undefined) ??
              (payload.itemId ? list.find((e) => matchesQuickLookTarget(e, payload.itemId!, curSource)) : undefined) ??
              (payload.filePath ? list.find((e) => matchesQuickLookTarget(e, payload.filePath!, curSource)) : undefined)
        if (!target) {
          void bootstrapQuickLookRef.current()
          return
        }
        const focusIdx = focusedPaneRef.current
        const focusDirty = viewerRefs.current[focusIdx]?.hasDirtyChanges?.() ?? false
        if (focusDirty) {
          setPendingGuard({
            kind: 'select',
            dirtyIndices: [focusIdx],
            nextItemId: target.id,
          })
          return
        }
        void loadPaneRef.current(focusIdx, target.id, list)
      }),
    )

    addUnsub(
      listenHost<QuickLookFileSavedEvent>('quick-look-file-saved', (payload) => {
        if (!active || !payload) return
        const savedId = payload.id ?? payload.itemId
        const savedPath = payload.path
        if (!savedId && !savedPath) return
        panesRef.current.forEach((pane, idx) => {
          const matched =
            (savedId && pane.itemId === savedId) ||
            (savedPath && entriesRef.current.find((e) => e.id === pane.itemId)?.path === savedPath)
          if (matched && !viewerRefs.current[idx]?.hasDirtyChanges?.()) {
            void loadPaneRef.current(idx, pane.itemId)
          }
        })
      }),
    )

    const win = getCurrentWindow()
    void win.isMaximized().then((max) => {
      if (active) setIsMaximized(max)
    })

    let maximizedRaf = 0
    addUnsub(
      win.onResized(() => {
        // 拖拽缩放时 onResized 高频触发：同一帧只发一次 isMaximized IPC
        if (maximizedRaf) return
        maximizedRaf = window.requestAnimationFrame(() => {
          maximizedRaf = 0
          if (!active) return
          void win.isMaximized().then((max) => {
            if (active) setIsMaximized(max)
          })
        })
      }),
    )

    addUnsub(
      win.onCloseRequested((event) => {
        if (allowCloseRef.current) return
        const dirtyIndices = getDirtyPaneIndicesRef.current()
        if (dirtyIndices.length > 0) {
          event.preventDefault()
          setPendingGuard({ kind: 'close', dirtyIndices })
        }
      }),
    )

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (pendingGuardRef.current) {
          e.preventDefault()
          setPendingGuard(null)
          return
        }
        const focusedViewer = viewerRefs.current[focusedPaneRef.current]
        if (focusedViewer?.isEditing?.()) return
        e.preventDefault()
        void handleCloseRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)

    void bootstrapQuickLookRef.current()

    return () => {
      active = false
      if (maximizedRaf) {
        window.cancelAnimationFrame(maximizedRaf)
        maximizedRaf = 0
      }
      window.removeEventListener('keydown', onKeyDown)
      for (const u of unsubs) u()
    }
  }, [])

  const focusedEntry = useMemo(() => {
    const pane = panes[focusedPaneIndex] ?? panes[0]
    return pane?.itemId ? findEntry(pane.itemId) : undefined
  }, [findEntry, focusedPaneIndex, panes])

  const headerTitle = focusedEntry?.name || '快速预览'

  const readerThemeLabel =
    readerTheme === 'light' ? '阅读：浅色' : '阅读：深色'

  const pendingGuardSummary = useMemo(() => {
    if (!pendingGuard) return ''
    const count = pendingGuard.dirtyIndices.length
    if (pendingGuard.kind === 'close') {
      return `当前有 ${count} 个预览窗格存在未保存修改，关闭前是否保存？`
    }
    if (pendingGuard.kind === 'layout') {
      return `切换布局将关闭 ${count} 个含未保存修改的窗格，是否先保存？`
    }
    return '当前预览窗格有未保存修改，切换文件前是否先保存？'
  }, [pendingGuard])

  const qlPaneGridLayout =
    layout === 'single'
      ? 'grid-cols-1 grid-rows-1 gap-0 bg-transparent'
      : layout === 'split-v'
        ? 'grid-cols-2 grid-rows-1 gap-1.5 p-1.5 bg-transparent'
        : layout === 'split-h'
          ? 'grid-cols-1 grid-rows-2 gap-1.5 p-1.5 bg-transparent'
          : 'grid-cols-2 grid-rows-2 gap-1.5 p-1.5 bg-transparent'

  return (
    <HubMotionConfig>
      <main className="ql-window-root relative flex flex-col w-screen h-screen overflow-hidden bg-transparent text-ink p-3 box-border">
        <LiquidAmbientBackdrop intensity="vivid" inset={12} radius={18} />
        <LiquidSurface
          variant="shell"
          data-dhl-part="preview-window-shell"
          className="relative z-10 flex flex-col flex-1 min-h-0 w-full rounded-shell overflow-hidden"
        >
        <header className="ql-chrome dhl-subwin-chrome bg-transparent">
          <div
            className="ql-chrome-drag flex items-center gap-2 flex-1 min-w-0 h-full cursor-default"
            onPointerDown={handleStartDrag}
            onDoubleClick={() => void handleToggleMaximize()}
          >
            <span className="ql-chrome-mark shrink-0 grid place-items-center w-[22px] h-[22px] rounded-control bg-transparent pointer-events-none">
              <AppLogo size={18} />
            </span>
            <span className="ql-chrome-title dhl-subwin-title" title={headerTitle}>
              {headerTitle}
            </span>
            {alwaysOnTop && (
              <span data-dhl-part="badge" className="ql-pin-badge shrink-0 px-1.5 py-px rounded-full bg-accent-weak border border-[color-mix(in_srgb,var(--accent)_45%,var(--line))] text-accent text-xs font-semibold">
                置顶
              </span>
            )}
            {privacy.effectiveHidden && (
              <span className="ql-privacy-badge shrink-0 px-1.5 py-px rounded-full bg-[color-mix(in_srgb,var(--success)_16%,transparent)] border border-[color-mix(in_srgb,var(--success)_45%,var(--line))] text-success text-xs font-semibold">
                防录屏
              </span>
            )}
          </div>

          <div className="ql-chrome-tools dhl-subwin-actions">
            <SegmentedControl
              size="sm"
              value={layout}
              options={LAYOUT_OPTIONS}
              name="ql-layout"
              label="分屏布局"
              onChange={requestLayoutChange}
            />

            <UiButton
              variant="ghost"
              size="md"
              className="ql-chrome-text-btn"
              title="切换预览内容阅读皮肤（浅色 / 深色）"
              onClick={handleCycleReaderTheme}
            >
              {readerThemeLabel}
            </UiButton>

            <UiButton
              variant="ghost"
              size="md"
              iconOnly
              active={alwaysOnTop}
              aria-pressed={alwaysOnTop}
              className="ql-pin-btn"
              title={alwaysOnTop ? '取消置顶' : '窗口置顶'}
              aria-label={alwaysOnTop ? '取消置顶' : '窗口置顶'}
              onClick={() => void handleToggleAlwaysOnTop()}
            >
              <Icon name="pin" size={14} />
            </UiButton>

            <UiButton
              variant="ghost"
              size="md"
              iconOnly
              active={privacy.effectiveHidden}
              aria-pressed={privacy.effectiveHidden}
              className="ql-privacy-btn"
              title={privacy.privacyTitle}
              aria-label={privacy.privacyAriaLabel}
              disabled={privacy.togglingPrivacy}
              onClick={() => void privacy.togglePrivacy()}
            >
              <Icon name={privacy.effectiveHidden ? 'eye-off' : 'eye'} size={14} />
            </UiButton>

            <span className="h-4 w-px bg-line mx-0.5 shrink-0" aria-hidden="true" />
            <div
              className="ql-win-controls shrink-0 inline-flex items-center gap-1"
              role="group"
              aria-label="窗口控制"
            >
              <UiButton
                variant="ghost"
                size="md"
                iconOnly
                title="最小化"
                aria-label="最小化窗口"
                onClick={() => void handleMinimize()}
              >
                <Icon name="minimize" size={14} />
              </UiButton>
              <UiButton
                variant="ghost"
                size="md"
                iconOnly
                title={isMaximized ? '还原窗口' : '最大化'}
                aria-label={isMaximized ? '还原窗口' : '最大化窗口'}
                onClick={() => void handleToggleMaximize()}
              >
                <Icon name={isMaximized ? 'restore' : 'maximize'} size={13} />
              </UiButton>
              <UiButton
                variant="ghost"
                size="md"
                iconOnly
                className="hover:!bg-[var(--danger-solid)] hover:!text-[var(--danger-solid-text)]"
                title="关闭窗口 (Esc)"
                aria-label="关闭窗口"
                onClick={() => void handleClose()}
              >
                <Icon name="close" size={14} />
              </UiButton>
            </div>
          </div>
        </header>

        {pendingGuard && (
          <div
            className="ql-guard-bar shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[color-mix(in_srgb,var(--warning)_14%,var(--surface))] border-b border-[color-mix(in_srgb,var(--warning)_38%,var(--line))] text-ink text-sm"
            role="alert"
          >
            <span className="ql-guard-text inline-flex items-center gap-1 font-medium">
              <Icon name="info" size={13} />
              <span>{pendingGuardSummary}</span>
            </span>
            <div className="ql-guard-actions inline-flex items-center gap-1">
              <UiButton
                variant="primary"
                size="sm"
                loading={guardBusy}
                disabled={guardBusy}
                onClick={() => void resolveGuardSaveAndContinue()}
              >
                {guardBusy ? '保存中…' : '保存并继续'}
              </UiButton>
              <UiButton
                variant="danger"
                size="sm"
                disabled={guardBusy}
                onClick={() => void resolveGuardDiscard()}
              >
                放弃修改
              </UiButton>
              <UiButton
                variant="secondary"
                size="sm"
                disabled={guardBusy}
                onClick={cancelGuard}
              >
                取消
              </UiButton>
            </div>
          </div>
        )}

        <div className="ql-window-body flex-1 min-h-0 flex flex-col overflow-hidden">
          {initializing ? (
            <div
              className="ql-window-empty h-full flex flex-col items-center justify-center gap-3 p-6 text-center text-base text-ink-2"
              role="status"
            >
              <span
                className="ql-window-spinner w-[22px] h-[22px] rounded-full border-2 border-line-strong border-t-accent animate-spin"
                aria-hidden="true"
              />
              <p>正在加载文件预览…</p>
            </div>
          ) : (initError || (source === 'shelf' && shelfError)) && !activeEntries.length ? (
            <div
              className="ql-window-empty h-full flex flex-col items-center justify-center gap-3 p-6 text-center text-base text-ink-2"
              role="alert"
            >
              <p>
                {source === 'desktop' ? '无法读取桌面文件' : '无法读取中转站文件'}：
                {initError || shelfError}
              </p>
              <div className="ql-window-actions flex items-center gap-2">
                <UiButton variant="secondary" size="md" onClick={() => void bootstrapQuickLook()}>
                  重新加载
                </UiButton>
                <UiButton variant="secondary" size="md" onClick={() => void handleClose()}>
                  关闭窗口
                </UiButton>
              </div>
            </div>
          ) : !activeEntries.length ? (
            <div className="ql-window-empty h-full flex flex-col items-center justify-center gap-3 p-6 text-center text-base text-ink-2">
              <p>{source === 'desktop' ? '桌面暂无可预览文件' : '中转站暂无可预览文件'}</p>
              <UiButton variant="secondary" size="md" onClick={() => void handleClose()}>
                关闭窗口
              </UiButton>
            </div>
          ) : (
            <div className={`ql-pane-grid layout-${layout} flex-1 min-h-0 grid ${qlPaneGridLayout}`}>
              {panes.map((pane, idx) => {
                const entry = findEntry(pane.itemId)
                return (
                  <div
                    key={idx}
                    className={
                      layout === 'single'
                        ? 'ql-pane-slot min-w-0 min-h-0 flex flex-col bg-transparent border-0 rounded-none'
                        : 'ql-pane-slot lg-glass-card min-w-0 min-h-0 flex flex-col rounded-card overflow-hidden'
                    }
                  >
                    {entry ? (
                      <QuickLookViewer
                        ref={(el) => bindViewerRef(idx, el)}
                        standalone={layout === 'single'}
                        compact={layout !== 'single'}
                        showCloseButton={false}
                        disableEscapeClose
                        readerTheme={readerTheme}
                        entries={activeEntries}
                        item={entry}
                        preview={pane.preview}
                        loading={pane.loading}
                        error={pane.error}
                        currentIndex={indexOfEntry(pane.itemId)}
                        totalCount={activeEntries.length}
                        focused={focusedPaneIndex === idx}
                        onFocusPane={() => setFocusedPaneIndex(idx)}
                        onClose={() => void handleClose()}
                        onPrev={() => stepPane(idx, -1)}
                        onNext={() => stepPane(idx, 1)}
                        onSelectItem={(nextId) => void loadPane(idx, nextId)}
                        onSaved={(payload) => handlePaneSaved(idx, payload)}
                        onDirtyChange={(dirty) =>
                          setPaneDirtyMap((prev) => ({ ...prev, [idx]: dirty }))
                        }
                        onOpenSystem={() => handleOpenSystem(entry)}
                        onReveal={() => handleReveal(entry)}
                        onRetry={() => void loadPane(idx, pane.itemId)}
                      />
                    ) : (
                      <div className="ql-window-empty h-full flex flex-col items-center justify-center gap-3 p-6 text-center text-base text-ink-2">
                        <p>{source === 'desktop' ? '请选择桌面文件预览' : '请选择中转文件预览'}</p>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
        </LiquidSurface>
      </main>
    </HubMotionConfig>
  )
}

export default QuickLookWindow
