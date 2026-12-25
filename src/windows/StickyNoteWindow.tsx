/**
 * 独立钉屏便利贴窗口根组件（sticky-note-* 窗口）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import HubMotionConfig from '@/components/HubMotionConfig'
import Icon from '@/components/Icon'
import { LiquidAmbientBackdrop, LiquidSurface } from '@/components/liquid-glass'
import StickyNotesView, { type StickyNotesViewHandle } from '@/features/sticky/StickyNotesView'
import { invokeHost, onUiState, readUiState } from '@/lib/desktop/desktop'
import { initThemeCustomVarsSync, syncThemeCustomVarsForTheme } from '@/lib/themeCustomVars'
import { normalizeThemeMode } from '@/lib/themes'
import { useWindowCapturePrivacy } from '@/lib/useWindowCapturePrivacy'
import { useHubStore } from '@/store'
import './windows.css'

interface StickyWindowTarget {
  categoryId?: string | null
  archiveId?: string | null
}

type StickyReaderTheme = 'auto' | 'light'

const OPACITY_STEPS = [100, 90, 78, 65] as const
const READER_THEME_KEY = 'desktophub-lite-sticky-reader-theme'

function loadInitialReaderTheme(): StickyReaderTheme {
  try {
    const raw = window.localStorage.getItem(READER_THEME_KEY)
    return raw === 'light' ? 'light' : 'auto'
  } catch {
    return 'auto'
  }
}

export function StickyNoteWindow() {
  const [targetReady, setTargetReady] = useState(false)
  const [initialCategoryId, setInitialCategoryId] = useState<string | null>(null)
  const [initialArchiveId, setInitialArchiveId] = useState<string | null>(null)
  const [windowTitle, setWindowTitle] = useState('便利贴')
  const [alwaysOnTop, setAlwaysOnTop] = useState(true)
  const [opacityPercent, setOpacityPercent] = useState<number>(100)
  const [readerTheme, setReaderTheme] = useState<StickyReaderTheme>(loadInitialReaderTheme)
  const [closeError, setCloseError] = useState('')
  const [closing, setClosing] = useState(false)

  const stickyViewRef = useRef<StickyNotesViewHandle | null>(null)
  const closingAllowRef = useRef(false)
  const closingRef = useRef(false)

  const privacy = useWindowCapturePrivacy((errMsg) => setCloseError(errMsg))

  const handleToggleAlwaysOnTop = useCallback(async () => {
    const next = !alwaysOnTop
    setAlwaysOnTop(next)
    try {
      await getCurrentWindow().setAlwaysOnTop(next)
    } catch {
      setAlwaysOnTop(!next)
    }
  }, [alwaysOnTop])

  const handleCycleOpacity = useCallback(() => {
    setOpacityPercent((prev) => {
      const idx = OPACITY_STEPS.indexOf(prev as (typeof OPACITY_STEPS)[number])
      return OPACITY_STEPS[(idx + 1) % OPACITY_STEPS.length]
    })
  }, [])

  const handleToggleReaderTheme = useCallback(() => {
    setReaderTheme((prev) => {
      const next: StickyReaderTheme = prev === 'auto' ? 'light' : 'auto'
      try {
        window.localStorage.setItem(READER_THEME_KEY, next)
      } catch {
        // ignore storage errors
      }
      return next
    })
  }, [])

  const handleMinimize = useCallback(async () => {
    try {
      await getCurrentWindow().minimize()
    } catch {
      // ignore
    }
  }, [])

  const persistAndDestroy = useCallback(async () => {
    if (closingRef.current) return
    closingRef.current = true
    setClosing(true)
    setCloseError('')
    try {
      const ok = stickyViewRef.current ? await stickyViewRef.current.persistNow() : true
      if (!ok) {
        setCloseError('便利贴保存失败，请重试保存或选择强制关闭')
        closingRef.current = false
        setClosing(false)
        return
      }
      closingAllowRef.current = true
      await getCurrentWindow().destroy()
    } catch (err) {
      setCloseError(err instanceof Error ? err.message : String(err))
      closingRef.current = false
      setClosing(false)
    }
  }, [])

  const handleForceClose = useCallback(async () => {
    closingAllowRef.current = true
    try {
      await getCurrentWindow().destroy()
    } catch {
      // ignore
    }
  }, [])

  const handleStartDrag = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement | null
    if (target?.closest('button, input, select, a')) return
    void getCurrentWindow().startDragging()
  }, [])

  const syncGlobalFromUiRef = useRef(privacy.syncGlobalFromUi)
  const refreshPrivacyRef = useRef(privacy.refreshPrivacy)
  const persistAndDestroyRef = useRef(persistAndDestroy)
  syncGlobalFromUiRef.current = privacy.syncGlobalFromUi
  refreshPrivacyRef.current = privacy.refreshPrivacy
  persistAndDestroyRef.current = persistAndDestroy

  useEffect(() => {
    initThemeCustomVarsSync()
    let active = true
    let offUi: (() => void) | null = null
    let offCloseReq: (() => void) | null = null

    const syncReducedMotion = (reduced: boolean) => {
      useHubStore.setState((prev) =>
        prev.ui.islandReducedMotion === reduced
          ? prev
          : { ui: { ...prev.ui, islandReducedMotion: reduced } },
      )
    }

    void readUiState().then((ui) => {
      if (!active) return
      const nextTheme = normalizeThemeMode(ui?.theme)
      document.documentElement.dataset.theme = nextTheme
      syncThemeCustomVarsForTheme(nextTheme)
      syncGlobalFromUiRef.current(ui)
      syncReducedMotion(Boolean(ui.islandReducedMotion))
    })

    void onUiState((ui) => {
      if (!active) return
      const nextTheme = normalizeThemeMode(ui?.theme)
      document.documentElement.dataset.theme = nextTheme
      syncThemeCustomVarsForTheme(nextTheme)
      syncGlobalFromUiRef.current(ui)
      syncReducedMotion(Boolean(ui.islandReducedMotion))
    }).then((unsub) => {
      if (!active) unsub()
      else offUi = unsub
    })

    void refreshPrivacyRef.current()

    const win = getCurrentWindow()
    void win
      .onCloseRequested((event) => {
        if (closingAllowRef.current) return
        event.preventDefault()
        void persistAndDestroyRef.current()
      })
      .then((unsub) => {
        if (!active) unsub()
        else offCloseReq = unsub
      })

    void invokeHost<StickyWindowTarget | null>('get_sticky_note_window_target')
      .then((target) => {
        if (!active) return
        if (target && (target.categoryId || target.archiveId)) {
          setInitialCategoryId(target.categoryId ?? null)
          setInitialArchiveId(target.archiveId ?? null)
        } else {
          const params = new URLSearchParams(window.location.search)
          setInitialCategoryId(params.get('sn_cat'))
          setInitialArchiveId(params.get('sn_arch'))
        }
        setTargetReady(true)
      })
      .catch(() => {
        if (!active) return
        const params = new URLSearchParams(window.location.search)
        setInitialCategoryId(params.get('sn_cat'))
        setInitialArchiveId(params.get('sn_arch'))
        setTargetReady(true)
      })

    return () => {
      active = false
      offUi?.()
      offCloseReq?.()
    }
  }, [])

  const stickyBtnBase =
    'sticky-win-btn inline-flex items-center justify-center min-w-6 h-6 px-1.5 rounded-chip border text-xs font-medium cursor-pointer transition-[background-color,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] active:enabled:scale-[0.97]'
  const stickyBtnDefault = `${stickyBtnBase} lg-glass-chip text-ink-2 hover:enabled:bg-[var(--hover)] hover:enabled:text-ink`

  return (
    <HubMotionConfig>
      <main
        className="sticky-win-root relative flex flex-col w-screen h-screen overflow-hidden bg-transparent text-ink p-1.5 box-border"
        style={{ opacity: opacityPercent / 100 }}
      >
        <LiquidAmbientBackdrop intensity="vivid" inset={6} radius={18} />
        <LiquidSurface
          variant="shell"
          className="relative z-10 flex flex-col flex-1 min-h-0 w-full rounded-[18px] overflow-hidden"
        >
        <header
          className="sticky-win-chrome lg-glass-panel shrink-0 flex items-center justify-between gap-2 h-9 pr-1.5 pl-3 border-x-0 border-t-0 border-b border-line select-none"
          onPointerDown={handleStartDrag}
        >
          <div className="sticky-win-drag flex-1 min-w-0 flex items-center gap-1.5 h-full">
            <span className="sticky-win-title text-[12.5px] font-semibold text-ink truncate" title={windowTitle}>
              {windowTitle}
            </span>
            {privacy.effectiveHidden && (
              <span className="sticky-win-badge is-privacy shrink-0 px-[5px] py-px rounded-full bg-[color-mix(in_srgb,var(--success)_16%,transparent)] text-success text-[10.5px] font-semibold">
                防录屏
              </span>
            )}
          </div>

          <div className="sticky-win-tools shrink-0 inline-flex items-center gap-1">
            <button
              type="button"
              className={stickyBtnDefault}
              title={`切换不透明度（当前 ${opacityPercent}%）`}
              onClick={handleCycleOpacity}
            >
              {opacityPercent}%
            </button>

            <button
              type="button"
              className={
                readerTheme === 'light'
                  ? `${stickyBtnBase} is-active bg-accent-weak border-[color-mix(in_srgb,var(--accent)_50%,var(--line))] text-accent`
                  : stickyBtnDefault
              }
              title={readerTheme === 'light' ? '阅读底色：纯亮纸感' : '阅读底色：跟随主题'}
              onClick={handleToggleReaderTheme}
            >
              {readerTheme === 'light' ? '纸感' : '自动'}
            </button>

            <button
              type="button"
              className={
                alwaysOnTop
                  ? `${stickyBtnBase} is-pinned bg-accent border-accent text-accent-text`
                  : stickyBtnDefault
              }
              title={alwaysOnTop ? '取消置顶' : '窗口置顶'}
              aria-label={alwaysOnTop ? '取消置顶' : '窗口置顶'}
              onClick={() => void handleToggleAlwaysOnTop()}
            >
              <Icon name="pin" size={12} />
            </button>

            <button
              type="button"
              className={
                privacy.effectiveHidden
                  ? `${stickyBtnBase} is-privacy-on bg-[color-mix(in_srgb,var(--success)_18%,var(--surface))] border-[color-mix(in_srgb,var(--success)_55%,var(--line))] text-success`
                  : stickyBtnDefault
              }
              title={privacy.privacyTitle}
              aria-label={privacy.privacyAriaLabel}
              disabled={privacy.togglingPrivacy}
              onClick={() => void privacy.togglePrivacy()}
            >
              <Icon name={privacy.effectiveHidden ? 'eye-off' : 'eye'} size={12} />
            </button>

            <div
              className="sticky-win-controls inline-flex items-center gap-0.5 ml-1 pl-1 border-l border-line"
              role="group"
              aria-label="窗口控制"
            >
              <button
                type="button"
                className="sticky-win-ctrl-btn grid place-items-center w-[26px] h-6 border-0 rounded-chip bg-transparent text-ink-2 cursor-pointer transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-[var(--hover)] hover:text-ink active:enabled:scale-[0.97]"
                title="最小化"
                aria-label="最小化窗口"
                onClick={() => void handleMinimize()}
              >
                <Icon name="minimize" size={12} />
              </button>
              <button
                type="button"
                className="sticky-win-ctrl-btn is-close grid place-items-center w-[26px] h-6 border-0 rounded-chip bg-transparent text-ink-2 cursor-pointer transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-[var(--danger-solid)] hover:text-[var(--danger-solid-text)] active:enabled:scale-[0.97]"
                title="保存并关闭"
                aria-label="关闭窗口"
                disabled={closing}
                onClick={() => void persistAndDestroy()}
              >
                <Icon name="close" size={12} />
              </button>
            </div>
          </div>
        </header>

        {closeError && (
          <div
            className="sticky-win-error-bar shrink-0 flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 bg-[color-mix(in_srgb,var(--danger)_10%,var(--surface))] border-b border-[color-mix(in_srgb,var(--danger)_32%,var(--line))] text-sm"
            role="alert"
          >
            <span className="sticky-win-error-text text-danger font-medium">{closeError}</span>
            <div className="sticky-win-error-actions inline-flex items-center gap-1">
              <button
                type="button"
                className="sticky-win-err-btn is-primary h-6 px-2 rounded-chip border border-accent bg-accent text-[var(--accent-text)] font-medium hover:bg-accent-hover text-[11.5px] cursor-pointer transition-[background-color,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] active:enabled:scale-[0.97]"
                disabled={closing}
                onClick={() => void persistAndDestroy()}
              >
                重试保存
              </button>
              <button
                type="button"
                className="sticky-win-err-btn is-danger h-6 px-2 rounded-chip border border-[color-mix(in_srgb,var(--danger)_55%,var(--line))] bg-surface text-danger text-[11.5px] cursor-pointer transition-[background-color,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] active:enabled:scale-[0.97]"
                onClick={() => void handleForceClose()}
              >
                强制关闭
              </button>
              <button
                type="button"
                className="sticky-win-err-btn h-6 px-2 rounded-chip border border-line bg-surface text-ink text-[11.5px] cursor-pointer transition-[background-color,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] active:enabled:scale-[0.97]"
                onClick={() => setCloseError('')}
              >
                取消
              </button>
            </div>
          </div>
        )}

        <div className="sticky-win-body flex-1 min-h-0 flex flex-col overflow-hidden bg-transparent">
          {targetReady ? (
            <StickyNotesView
              ref={stickyViewRef}
              standalone
              initialCategoryId={initialCategoryId}
              initialArchiveId={initialArchiveId}
              readerTheme={readerTheme}
              onClose={() => void persistAndDestroy()}
              onHeadingChange={setWindowTitle}
            />
          ) : (
            <div className="sticky-win-loading flex-1 grid place-items-center text-base text-ink-2">
              正在加载便利贴…
            </div>
          )}
        </div>
        </LiquidSurface>
      </main>
    </HubMotionConfig>
  )
}

export default StickyNoteWindow
