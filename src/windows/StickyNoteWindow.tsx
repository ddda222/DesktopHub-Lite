/**
 * 独立钉屏便利贴窗口根组件（sticky-note-* 窗口）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import HubMotionConfig from '@/components/HubMotionConfig'
import Icon from '@/components/Icon'
import UiButton from '@/components/UiButton'
import { LiquidAmbientBackdrop, LiquidSurface } from '@/components/liquid-glass'
import StickyNotesView, { type StickyNotesViewHandle } from '@/features/sticky/StickyNotesView'
import { invokeHost, onUiState, readUiState } from '@/lib/desktop/desktop'
import { initThemeCustomVarsSync, syncThemeCustomVarsForTheme } from '@/lib/theme-custom/presetStore'
import { normalizeThemeMode } from '@/lib/themes'
import { useWindowCapturePrivacy } from '@/lib/useWindowCapturePrivacy'
import { useHubStore } from '@/store'
import './windows.css'

interface StickyWindowTarget {
  categoryId?: string | null
  archiveId?: string | null
}

const OPACITY_STEPS = [100, 90, 78, 65] as const

export function StickyNoteWindow() {
  const [targetReady, setTargetReady] = useState(false)
  const [initialCategoryId, setInitialCategoryId] = useState<string | null>(null)
  const [initialArchiveId, setInitialArchiveId] = useState<string | null>(null)
  const [windowTitle, setWindowTitle] = useState('便利贴')
  const [alwaysOnTop, setAlwaysOnTop] = useState(true)
  const [opacityPercent, setOpacityPercent] = useState<number>(100)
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

    void onUiState((ui) => {
      if (!active) return
      syncThemeIfChanged(ui?.theme)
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

  return (
    <HubMotionConfig>
      <main
        className="sticky-win-root relative flex flex-col w-screen h-screen overflow-hidden bg-transparent text-ink p-3 box-border"
        style={{ opacity: opacityPercent / 100 }}
      >
        <LiquidAmbientBackdrop intensity="vivid" inset={12} radius={18} />
        <LiquidSurface
          variant="shell"
          data-dhl-part="sticky-window-shell"
          className="relative z-10 flex flex-col flex-1 min-h-0 w-full rounded-shell overflow-hidden"
        >
        <header
          className="sticky-win-chrome dhl-subwin-chrome bg-transparent"
          onPointerDown={handleStartDrag}
        >
          <div className="sticky-win-drag flex-1 min-w-0 flex items-center gap-1.5 h-full">
            <span className="sticky-win-title dhl-subwin-title" title={windowTitle}>
              {windowTitle}
            </span>
            {privacy.effectiveHidden && (
              <span data-dhl-part="badge" className="sticky-win-badge is-privacy shrink-0 px-1.5 py-px rounded-full bg-[color-mix(in_srgb,var(--success)_16%,transparent)] text-success text-[10.5px] font-semibold">
                防录屏
              </span>
            )}
          </div>

          <div className="sticky-win-tools dhl-subwin-actions">
            <UiButton
              variant="ghost"
              size="md"
              className="min-w-[42px] px-1.5 text-center tabular-nums"
              title={`切换不透明度（当前 ${opacityPercent}%）`}
              aria-label={`切换不透明度，当前 ${opacityPercent}%`}
              onClick={handleCycleOpacity}
            >
              {opacityPercent}%
            </UiButton>

            <UiButton
              variant="ghost"
              size="md"
              iconOnly
              active={alwaysOnTop}
              aria-pressed={alwaysOnTop}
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
              title={privacy.privacyTitle}
              aria-label={privacy.privacyAriaLabel}
              disabled={privacy.togglingPrivacy}
              onClick={() => void privacy.togglePrivacy()}
            >
              <Icon name={privacy.effectiveHidden ? 'eye-off' : 'eye'} size={14} />
            </UiButton>

            <span className="h-4 w-px bg-line mx-0.5 shrink-0" aria-hidden="true" />
            <div
              className="sticky-win-controls inline-flex items-center gap-1"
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
                className="hover:!bg-[var(--danger-solid)] hover:!text-[var(--danger-solid-text)]"
                title="保存并关闭"
                aria-label="关闭窗口"
                disabled={closing}
                onClick={() => void persistAndDestroy()}
              >
                <Icon name="close" size={14} />
              </UiButton>
            </div>
          </div>
        </header>

        {closeError && (
          <div
            className="sticky-win-error-bar shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-[color-mix(in_srgb,var(--danger)_10%,var(--surface))] border-b border-[color-mix(in_srgb,var(--danger)_32%,var(--line))] text-sm"
            role="alert"
          >
            <span className="sticky-win-error-text text-danger font-medium">{closeError}</span>
            <div className="sticky-win-error-actions inline-flex items-center gap-1">
              <UiButton
                variant="primary"
                size="sm"
                loading={closing}
                disabled={closing}
                onClick={() => void persistAndDestroy()}
              >
                重试保存
              </UiButton>
              <UiButton
                variant="danger"
                size="sm"
                onClick={() => void handleForceClose()}
              >
                强制关闭
              </UiButton>
              <UiButton
                variant="secondary"
                size="sm"
                onClick={() => setCloseError('')}
              >
                取消
              </UiButton>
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
