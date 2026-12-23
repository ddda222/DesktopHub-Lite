import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import AppLogo from '@/components/AppLogo'
import { GlassSlideToConfirm, LiquidSurface } from '@/components/liquid-glass'
import InlineToastBar from '@/components/InlineToastBar'
import MotionSaveButton from '@/components/MotionSaveButton'
import MotionSwitch from '@/components/MotionSwitch'
import SegmentedControl, { type SegmentedOption } from '@/components/SegmentedControl'
import ThemedSelect, { hasOpenThemedSelect } from '@/components/ThemedSelect'
import { THEME_LABELS, type ThemeMode } from '@/lib/themes'
import { gsap } from '@/lib/gsapMotion'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'
import DesktopFeatures, { type DesktopFeaturesHandle } from './DesktopFeatures'
import ThemeCustomPanel from './ThemeCustomPanel'
import InnerLitLayer, { type InnerLitLayerHandle } from './InnerLitLayer'
import InnerLitSettingsCard from './InnerLitSettingsCard'
import { loadInnerLitConfig } from '@/lib/innerLitConfig'
import AppManagement from './AppManagement'
import MailSettings from './MailSettings'
import ApprovalSettings from './ApprovalSettings'
import SystemNotificationSettings from './SystemNotificationSettings'
import PackSettingsPanel from './PackSettings'
import DataStorageSettings, {
  type DataStorageSettingsHandle,
  type QuickDataPrompt,
} from './DataStorageSettings'
import ConfigBackup from './ConfigBackup'
import OrcaWechatPanel, { type OrcaWechatPanelHandle } from './OrcaWechatPanel'
import SystemStartupUpdatePanel from './SystemStartupUpdatePanel'
import SettingsDisclosure from './SettingsDisclosure'
import ShortcutDeck, { findDuplicateShortcuts, type ShortcutDeckHandle } from './ShortcutDeck'
import {
  SETTINGS_NAV_GROUPS,
  SETTINGS_NAV_ITEMS,
  normalizeSettingsSection,
  type InstrumentZoneId,
  type WorkbenchSectionId,
} from './settingsSections'
import './settings.css'
import {
  clearClips,
  setCaptureImages,
  saveClipHistoryLimit,
  createClipGroup,
  removeClipGroup,
  createSnippetGroup,
  removeSnippetGroup,
  saveTranslationSettings,
  saveTranslationSecret,
  deleteTranslationSecret,
  saveShortcuts,
  closeSettings,
  pushToast,
  setPaused,
  setTheme,
  auditApplications,
  refreshDiscoveredApps,
  scanDiscoveredApps,
  useActiveMotionPreset,
  useHubStore,
} from '@/store'
import type { TranslateDirection } from '@/lib/desktop/types'

import { emitHost } from '@/lib/desktop/desktop'
import { translationProviderPresets } from '@/lib/desktop/providers'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useWindowDrag } from '@/lib/useWindowDrag'

export interface SettingsWindowProps {
  /**
   * standalone：桌面版里设置独占一个窗口，窗口本身就是「框」，
   * 直接单层铺满，不画遮罩也不叠双层圆角边框。
   */
  standalone?: boolean
}


const directionOptions: { value: TranslateDirection; label: string }[] = [
  { value: 'auto', label: '自动（外→中 / 中→英）' },
  { value: 'en-zh', label: '译为中文' },
  { value: 'zh-en', label: '译为英文' },
]

const THEME_OPTIONS: SegmentedOption<ThemeMode>[] = [
  { value: 'dark', label: THEME_LABELS.dark },
  { value: 'acrylic', label: THEME_LABELS.acrylic },
  { value: 'lumina', label: THEME_LABELS.lumina },
]

export default function SettingsWindow({ standalone = false }: SettingsWindowProps) {
  const ui = useHubStore(
    useShallow((s) => ({
      settingsSection: s.ui.settingsSection,
      islandReducedMotion: s.ui.islandReducedMotion,
      paused: s.ui.paused,
      settingsOpen: s.ui.settingsOpen,
      islandAppearance: s.ui.islandAppearance,
    })),
  )
  const currentTheme = useHubStore((s) => s.settings.theme)
  const apps = useHubStore((s) => s.apps)
  const categories = useHubStore((s) => s.categories)
  const clips = useHubStore((s) => s.clips)
  const groups = useHubStore((s) => s.groups)
  const snippets = useHubStore((s) => s.snippets)
  const snippetGroups = useHubStore((s) => s.snippetGroups)
  const clipboardPreferences = useHubStore((s) => s.clipboardPreferences)
  const translationSettings = useHubStore((s) => s.translationSettings)
  const shortcuts = useHubStore((s) => s.shortcuts)
  const discovery = useHubStore((s) => s.discovery)
  const toasts = useHubStore((s) => s.toasts)
  const activeMotionPreset = useActiveMotionPreset()

  const overlayElRef = useRef<HTMLDivElement | null>(null)
  const windowElRef = useRef<HTMLDivElement | null>(null)
  const contentElRef = useRef<HTMLElement | null>(null)
  const innerLitLayerRef = useRef<InnerLitLayerHandle | null>(null)

  const desktopFeaturesRef = useRef<DesktopFeaturesHandle | null>(null)

  useEffect(() => {
    if (currentTheme === 'lumina') loadInnerLitConfig()
  }, [currentTheme])
  const orcaWechatRef = useRef<OrcaWechatPanelHandle | null>(null)
  const shortcutDeckRef = useRef<ShortcutDeckHandle | null>(null)
  const dataStorageRef = useRef<DataStorageSettingsHandle | null>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const sectionTlRef = useRef<gsap.core.Timeline | null>(null)

  const translationSavedTimerRef = useRef<number | null>(null)
  const shortcutsSavedTimerRef = useRef<number | null>(null)

  const [islandDraftPending, setIslandDraftPending] = useState(false)
  const [appsDraftPending, setAppsDraftPending] = useState(false)
  const [dataStoragePrompt, setDataStoragePrompt] = useState<QuickDataPrompt | null>(null)
  const [dataStorageSummary, setDataStorageSummary] = useState('')

  /* ---------- 外观与折叠状态 ---------- */
  const [activeInstrumentZone, setActiveInstrumentZone] = useState<InstrumentZoneId>('surface')
  const [appearanceTuningOpen, setAppearanceTuningOpen] = useState(false)
  const [clipGroupsOpen, setClipGroupsOpen] = useState(false)
  const [snippetGroupsOpen, setSnippetGroupsOpen] = useState(false)
  const [systemStorageOpen, setSystemStorageOpen] = useState(false)
  const [systemBackupOpen, setSystemBackupOpen] = useState(false)
  const [customBaseUrlOpen, setCustomBaseUrlOpen] = useState(false)
  const [inputModality, setInputModality] = useState<'pointer' | 'keyboard'>('pointer')

  const activeSection = useMemo<WorkbenchSectionId>(
    () => normalizeSettingsSection(ui.settingsSection),
    [ui.settingsSection],
  )
  const prevSectionRef = useRef<WorkbenchSectionId>(activeSection)
  const prevLayoutSectionRef = useRef<WorkbenchSectionId | null>(null)

  const [appsVisited, setAppsVisited] = useState(activeSection === 'apps')
  const [appsShortcutReady, setAppsShortcutReady] = useState(activeSection === 'apps')
  const [notificationsVisited, setNotificationsVisited] = useState(
    activeSection === 'notifications',
  )

  const windowDrag = useWindowDrag(windowElRef, {
    onError: (error) => pushToast(`无法拖动设置：${String(error)}`, 'error'),
  })


  const currentSectionLabel =
    SETTINGS_NAV_ITEMS.find((item) => item.id === activeSection)?.label ?? '设置'
  const disclosureTransition = ui.islandReducedMotion
    ? INSTANT_TRANSITION
    : activeMotionPreset.popTransition

  const flushAllPendingSettings = useCallback((notifyInvalid = false) => {
    if (!desktopFeaturesRef.current?.rollbackInvalidDraft(notifyInvalid)) {
      desktopFeaturesRef.current?.flushPendingSync()
    }
    orcaWechatRef.current?.flushPendingSync()
  }, [])

  const handleCloseSettings = useCallback(() => {
    shortcutDeckRef.current?.stopRecording()
    flushAllPendingSettings(false)
    void closeSettings()
  }, [flushAllPendingSettings])

  const pickSection = useCallback(
    (id: WorkbenchSectionId) => {
      const prev = activeSection
      if (prev !== id) {
        if (prev === 'apps') shortcutDeckRef.current?.stopRecording()
        if (prev === 'appearance') {
          if (!desktopFeaturesRef.current?.rollbackInvalidDraft(true)) {
            desktopFeaturesRef.current?.flushPendingSync()
          }
        } else if (prev === 'notifications') {
          orcaWechatRef.current?.flushPendingSync()
        }
      }
      useHubStore.setState((s) => ({ ui: { ...s.ui, settingsSection: id } }))
      void emitHost('settings-section-changed', id)
    },
    [activeSection],
  )

  function jumpToDataMigration(): void {
    pickSection('system')
    setSystemStorageOpen(true)
    requestAnimationFrame(() => {
      void dataStorageRef.current?.triggerQuickMigration()
    })
  }

  // 右侧分区切换：在首帧绘制前同步落好初始态，彻底消除首帧 100% 闪白
  useLayoutEffect(() => {
    const prev = prevLayoutSectionRef.current
    prevLayoutSectionRef.current = activeSection
    contentElRef.current?.scrollTo({ top: 0 })
    if (!prev || prev === activeSection || ui.islandReducedMotion) return
    const activePanel = contentElRef.current?.querySelector<HTMLElement>(
      `:scope > .panel[data-section="${activeSection}"]`,
    )
    if (!activePanel) return
    if (sectionTlRef.current) {
      sectionTlRef.current.progress(1).kill()
      sectionTlRef.current = null
    }
    gsap.set(activePanel, { opacity: 0, y: 4 })
    const tl = gsap.timeline({
      onComplete: () => {
        sectionTlRef.current = null
      },
    })
    tl.to(activePanel, {
      opacity: 1,
      y: 0,
      duration: 0.13,
      ease: 'power3.out',
      clearProps: 'transform,opacity',
    })
    sectionTlRef.current = tl
  }, [activeSection, ui.islandReducedMotion])

  // Section switch side effects + visit tracking
  useEffect(() => {
    const prev = prevSectionRef.current
    prevSectionRef.current = activeSection
    if (prev === 'apps' && activeSection !== 'apps') {
      shortcutDeckRef.current?.stopRecording()
    }
    if (activeSection === 'apps') setAppsVisited(true)
    if (activeSection === 'notifications') setNotificationsVisited(true)
    void emitHost('settings-section-changed', activeSection)

    let shortcutTimer: number | undefined
    if (activeSection === 'apps' && !appsShortcutReady) {
      // 将屏外 800px 的全局快捷键模块错帧挂载，避免与 AppManagement 首帧叠加引发单帧掉帧
      shortcutTimer = window.setTimeout(() => setAppsShortcutReady(true), 60)
    }

    return () => {
      if (shortcutTimer !== undefined) window.clearTimeout(shortcutTimer)
    }
  }, [activeSection, appsShortcutReady])

  /* ---------- 应用与快捷键：隐藏应用单行摘要 ---------- */
  const hiddenAppsCount = useMemo(() => apps.filter((app) => Boolean(app.hidden)).length, [apps])

  /* ---------- 剪贴板与短语 ---------- */
  const [historyLimitDraft, setHistoryLimitDraft] = useState<number | null>(null)
  const [historyLimitPrompt, setHistoryLimitPrompt] = useState<{
    limit: number
    removed: number
  } | null>(null)
  const [savingClipboardPreferences, setSavingClipboardPreferences] = useState(false)
  const [clipboardFeedback, setClipboardFeedback] = useState('')
  const [newGroup, setNewGroup] = useState('')
  const [newSnippetGroup, setNewSnippetGroup] = useState('')

  const proposedHistoryLimit =
    historyLimitDraft ??
    clipboardPreferences.historyLimit ??
    clipboardPreferences.defaultHistoryLimit

  const ordinaryCount = useMemo(() => clips.filter((clip) => !clip.favorite).length, [clips])

  function togglePause(): void {
    void setPaused(!ui.paused)
  }

  function groupCount(group: string): number {
    return clips.filter((clip) => clip.group === group).length
  }

  const [confirmDangerKey, setConfirmDangerKey] = useState<string | null>(null)
  const confirmDangerTimerRef = useRef<number | null>(null)

  const armDangerConfirm = useCallback((key: string): boolean => {
    if (confirmDangerKey === key) {
      if (confirmDangerTimerRef.current !== null) {
        window.clearTimeout(confirmDangerTimerRef.current)
        confirmDangerTimerRef.current = null
      }
      setConfirmDangerKey(null)
      return true
    }
    setConfirmDangerKey(key)
    if (confirmDangerTimerRef.current !== null) window.clearTimeout(confirmDangerTimerRef.current)
    confirmDangerTimerRef.current = window.setTimeout(() => {
      setConfirmDangerKey(null)
      confirmDangerTimerRef.current = null
    }, 3000)
    return false
  }, [confirmDangerKey])

  useEffect(() => {
    return () => {
      if (confirmDangerTimerRef.current !== null) window.clearTimeout(confirmDangerTimerRef.current)
    }
  }, [])

  function removeGroup(group: string): void {
    if (group === '未分组') return
    if (!armDangerConfirm(`clip-group:${group}`)) return
    void removeClipGroup(group)
  }

  async function toggleCaptureImages(): Promise<void> {
    if (savingClipboardPreferences) return
    setSavingClipboardPreferences(true)
    try {
      await setCaptureImages(!clipboardPreferences.captureImages)
    } finally {
      setSavingClipboardPreferences(false)
    }
  }

  async function applyHistoryLimit(): Promise<void> {
    if (savingClipboardPreferences) return
    const limit = proposedHistoryLimit
    if (!Number.isInteger(limit) || limit < 10 || limit > 5000) return
    const removed = Math.max(0, ordinaryCount - limit)
    if (
      removed &&
      (historyLimitPrompt?.limit !== limit || historyLimitPrompt?.removed !== removed)
    ) {
      setHistoryLimitPrompt({ limit, removed })
      return
    }
    setSavingClipboardPreferences(true)
    try {
      if (await saveClipHistoryLimit(limit, removed)) {
        setHistoryLimitDraft(null)
        setClipboardFeedback('数量上限已应用')
      } else {
        setClipboardFeedback('应用失败，请查看错误提示后重试。')
      }
    } finally {
      setHistoryLimitPrompt(null)
      setSavingClipboardPreferences(false)
    }
  }

  async function addGroup(): Promise<void> {
    if (!newGroup.trim()) return
    if (await createClipGroup(newGroup)) setNewGroup('')
  }

  function snippetGroupCount(group: string): number {
    return snippets.filter((item) => item.group === group).length
  }

  async function addSnippetGroup(): Promise<void> {
    if (!newSnippetGroup.trim()) return
    if (await createSnippetGroup(newSnippetGroup)) setNewSnippetGroup('')
  }

  function onRemoveSnippetGroup(group: string): void {
    if (group === '未分组') return
    if (!armDangerConfirm(`snippet-group:${group}`)) return
    void removeSnippetGroup(group)
  }



  /* ---------- 模型与翻译 ---------- */
  const [translationDraft, setTranslationDraft] = useState({ ...translationSettings })
  const makeTranslationSig = (t: typeof translationSettings) =>
    JSON.stringify([t.providerId, t.direction, t.baseUrl, t.model])
  const [savedTranslation, setSavedTranslation] = useState(() =>
    makeTranslationSig(translationSettings),
  )
  const translationDirty = makeTranslationSig(translationDraft) !== savedTranslation
  const [translationBusy, setTranslationBusy] = useState(false)
  const [translationSaved, setTranslationSaved] = useState(false)
  const [translationFeedback, setTranslationFeedback] = useState('')
  const [translationError, setTranslationError] = useState(false)

  const [secretEditing, setSecretEditing] = useState(false)
  const [secretDraft, setSecretDraft] = useState('')
  const [secretBusy, setSecretBusy] = useState(false)

  const secretSaved =
    translationDraft.providerId === translationSettings.providerId && translationSettings.hasSecret

  const isPresetProvider =
    translationDraft.providerId !== 'custom' &&
    translationProviderPresets.some(
      (item) => item.id === translationDraft.providerId && Boolean(item.baseUrl),
    )
  const showBaseUrlInput = !isPresetProvider || customBaseUrlOpen

  const compactBaseUrlHost = useMemo(() => {
    try {
      const parsed = new URL(translationDraft.baseUrl)
      return `${parsed.host}${parsed.pathname}`
    } catch {
      return translationDraft.baseUrl || '未填写'
    }
  }, [translationDraft.baseUrl])

  useEffect(() => {
    if (!translationDirty) {
      setTranslationDraft({ ...translationSettings })
      setSavedTranslation(makeTranslationSig(translationSettings))
    }
  }, [translationSettings, translationDirty])

  const providerOptions = useMemo(
    () => translationProviderPresets.map((provider) => ({ value: provider.id, label: provider.name })),
    [],
  )

  function cancelSecret(): void {
    setSecretEditing(false)
    setSecretDraft('')
  }

  function onProviderChange(value: string | number): void {
    const provider = translationProviderPresets.find((item) => item.id === String(value))
    if (!provider) return
    setTranslationDraft((prev) => ({
      ...prev,
      providerId: provider.id,
      baseUrl: provider.baseUrl,
      model: provider.model,
    }))
    setCustomBaseUrlOpen(provider.id === 'custom')
    cancelSecret()
    setTranslationFeedback('')
  }

  function onDirectionChange(value: string | number): void {
    setTranslationDraft((prev) => ({
      ...prev,
      direction: String(value) as TranslateDirection,
    }))
  }

  async function saveTranslation(): Promise<void> {
    if (translationBusy) return
    const trimmedUrl = translationDraft.baseUrl.trim()
    if (!/^https?:\/\//i.test(trimmedUrl)) {
      setTranslationError(true)
      setTranslationFeedback('接口地址需以 http:// 或 https:// 开头')
      return
    }
    setTranslationBusy(true)
    setTranslationSaved(false)
    const submitted = makeTranslationSig(translationDraft)
    try {
      const ok = await saveTranslationSettings(translationDraft)
      setTranslationError(!ok)
      setTranslationFeedback(ok ? '模型设置已保存' : '保存失败，请检查接口地址和模型后重试。')
      if (ok) {
        setSavedTranslation(submitted)
        setTranslationSaved(true)
        if (translationSavedTimerRef.current !== null) {
          window.clearTimeout(translationSavedTimerRef.current)
        }
        translationSavedTimerRef.current = window.setTimeout(() => {
          setTranslationSaved(false)
          translationSavedTimerRef.current = null
        }, 1200)
      }
    } finally {
      setTranslationBusy(false)
    }
  }

  async function saveSecret(): Promise<void> {
    const trimmedSecret = secretDraft.trim()
    if (!trimmedSecret || secretBusy) return
    const submitted = makeTranslationSig(translationDraft)
    setSecretBusy(true)
    try {
      if (!(await saveTranslationSecret(trimmedSecret, translationDraft))) return
      setSavedTranslation(submitted)
      setSecretDraft('')
      setSecretEditing(false)
    } finally {
      setSecretBusy(false)
    }
  }

  function removeSecret(): void {
    if (!armDangerConfirm('translation-secret')) return
    void deleteTranslationSecret()
    cancelSecret()
  }

  /* ---------- 全局快捷键 ---------- */
  const [shortcutDraft, setShortcutDraft] = useState({ ...shortcuts })
  const makeShortcutSig = (s: { bar: string; clipboard: string; translation: string; ocr: string }) =>
    JSON.stringify([s.bar, s.clipboard, s.translation, s.ocr])
  const [savedShortcuts, setSavedShortcuts] = useState(() => makeShortcutSig(shortcuts))
  const shortcutsDirty = makeShortcutSig(shortcutDraft) !== savedShortcuts
  const shortcutsHasConflict = findDuplicateShortcuts(shortcutDraft).size > 0
  const [shortcutsBusy, setShortcutsBusy] = useState(false)
  const [shortcutsSaved, setShortcutsSaved] = useState(false)
  const [shortcutsFeedback, setShortcutsFeedback] = useState('')
  const [shortcutsError, setShortcutsError] = useState(false)

  useEffect(() => {
    if (!shortcutsDirty) {
      setShortcutDraft({ ...shortcuts })
      setSavedShortcuts(makeShortcutSig(shortcuts))
    }
  }, [shortcuts, shortcutsDirty])

  async function applyShortcuts(): Promise<void> {
    if (shortcutsBusy || shortcutsHasConflict) return
    setShortcutsBusy(true)
    setShortcutsSaved(false)
    const submitted = makeShortcutSig(shortcutDraft)
    try {
      const ok = await saveShortcuts(shortcutDraft)
      setShortcutsError(!ok)
      setShortcutsFeedback(ok ? '快捷键已保存并重新注册' : '保存或注册失败，请查看下方提示后重试。')
      if (ok) {
        setSavedShortcuts(submitted)
        setShortcutsSaved(true)
        if (shortcutsSavedTimerRef.current !== null) {
          window.clearTimeout(shortcutsSavedTimerRef.current)
        }
        shortcutsSavedTimerRef.current = window.setTimeout(() => {
          setShortcutsSaved(false)
          shortcutsSavedTimerRef.current = null
        }, 1200)
      }
    } finally {
      setShortcutsBusy(false)
    }
  }

  async function minimizeSettingsWindow(): Promise<void> {
    try {
      await getCurrentWindow().minimize()
    } catch {
      // 忽略窗口已关闭等偶发异常
    }
  }

  function handleKeys(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.nativeEvent.isComposing) return
    setInputModality('keyboard')
    if (event.key === 'Escape') {
      if (hasOpenThemedSelect()) return
      event.stopPropagation()
      handleCloseSettings()
      return
    }
    if (event.key !== 'Tab') return
    const nodes = Array.from(
      windowElRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]',
      ) ?? [],
    ).filter((node) => node.getClientRects().length > 0)
    const first = nodes[0]
    const last = nodes.at(-1)
    if (!first || !last) return
    if (
      event.shiftKey &&
      (document.activeElement === first || !windowElRef.current?.contains(document.activeElement))
    ) {
      event.preventDefault()
      last.focus()
    } else if (
      !event.shiftKey &&
      (document.activeElement === last || !windowElRef.current?.contains(document.activeElement))
    ) {
      event.preventDefault()
      first.focus()
    }
  }

  useEffect(() => {
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    overlayElRef.current?.focus({ preventScroll: true })
    void refreshDiscoveredApps()
    void scanDiscoveredApps(false)
    void auditApplications()

    if (windowElRef.current && !standalone && !ui.islandReducedMotion) {
      const preset = activeMotionPreset
      gsap.fromTo(
        windowElRef.current,
        { opacity: 0, scale: 0.965, y: 8 },
        {
          opacity: 1,
          scale: 1,
          y: 0,
          duration: preset.popTransition.duration,
          ease: preset.popTransition.ease,
          clearProps: 'transform,opacity',
        },
      )
    }

    return () => {
      shortcutDeckRef.current?.stopRecording()
      flushAllPendingSettings(false)
      sectionTlRef.current?.kill()
      if (translationSavedTimerRef.current !== null) {
        window.clearTimeout(translationSavedTimerRef.current)
      }
      if (shortcutsSavedTimerRef.current !== null) {
        window.clearTimeout(shortcutsSavedTimerRef.current)
      }
      returnFocusRef.current?.focus({ preventScroll: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!ui.settingsOpen) {
      shortcutDeckRef.current?.stopRecording()
      return
    }
    requestAnimationFrame(() => {
      if (!windowElRef.current) return
      if (windowElRef.current.contains(document.activeElement)) return
      overlayElRef.current?.focus({ preventScroll: true })
    })
    void refreshDiscoveredApps()
    void scanDiscoveredApps(false)
    void auditApplications()
  }, [ui.settingsOpen])

  return (
    <div
      ref={overlayElRef}
      className={`overlay settings-ui fixed inset-0 z-[var(--z-modal)] grid grid-cols-1 grid-rows-1 place-items-center text-ink text-base leading-[1.45] antialiased focus-visible:outline-none ${standalone ? 'is-standalone p-3.5 bg-transparent' : 'p-6 bg-[rgb(20_20_22/0.25)]'}`}
      data-input-modality={inputModality}
      tabIndex={-1}
      onClick={(e) => {
        if (e.target === e.currentTarget) handleCloseSettings()
      }}
      onPointerDownCapture={() => setInputModality('pointer')}
      onKeyDown={handleKeys}
    >

      <div
        ref={windowElRef}
        className="win relative z-10 min-w-0 min-h-0 grid grid-cols-[172px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-clip bg-transparent text-ink border-0 rounded-[20px]"
        role="dialog"
        aria-modal={!standalone}
        aria-labelledby="settings-title"
      >
        <LiquidSurface
          variant="shell"
          className="col-span-full row-span-full grid grid-cols-[inherit] grid-rows-[inherit] w-full h-full rounded-[20px] overflow-hidden"
        >
        <InnerLitLayer
          ref={innerLitLayerRef}
          hostRef={windowElRef}
          enabled={currentTheme === 'lumina'}
          reducedMotion={ui.islandReducedMotion}
        />
        {/* 左侧边栏：与画板一致的实色内凹双栏层级 */}
        <aside className="sidebar relative z-[1] bg-[var(--w-sidebar)] border-r border-line py-3 px-2 flex flex-col gap-3 h-full min-h-0 overflow-y-auto">
          <div
            className="window-brand flex items-center gap-2 p-1 min-w-0 cursor-grab touch-none select-none"
            data-tauri-drag-region
            onPointerDown={windowDrag.begin}
            onClick={windowDrag.consumeClick}
          >
            <span className="brand-mark w-5 h-5 grid place-items-center shrink-0 rounded-chip overflow-hidden" aria-hidden="true">
              <AppLogo size={20} />
            </span>
            <h2 id="settings-title" className="win-title m-0 text-base font-semibold tracking-[-0.01em] text-ink whitespace-nowrap">
              设置
            </h2>
          </div>

          <nav className="nav flex-1 min-h-0 flex flex-col gap-3" aria-label="设置分区">
            {SETTINGS_NAV_GROUPS.filter((group) => import.meta.env.DEV || group.id !== 'developer' || activeSection === 'pack').map((group) => (
              <div
                key={group.id}
                className={`nav-group flex flex-col gap-1${group.secondary ? ' is-secondary mt-auto pt-2 border-t border-line' : ''}`}
              >
                {group.label && <div className="nav-group-label text-xs font-semibold text-ink-3 px-2 pb-1 tracking-[0.02em] select-none">{group.label}</div>}
                {group.items.map((item) => (
                  <button
                    key={item.id}
                    className={`nav-item relative border-0 h-[29px] px-2.5 rounded-[8px] flex items-center gap-2 cursor-pointer text-left text-sm transition-[background,color] duration-[var(--dur-fast)] ease-[var(--ease)] ${activeSection === item.id ? 'is-active bg-accent-weak text-ink font-semibold' : 'bg-transparent text-ink-2 font-medium hover:bg-[var(--hover)] hover:text-ink'}`}
                    type="button"
                    aria-current={activeSection === item.id ? 'page' : undefined}
                    onClick={() => pickSection(item.id)}
                  >
                    <Icon name={item.icon} size={14} className="nav-item-icon shrink-0 opacity-[0.78] transition-opacity duration-[var(--dur-fast)] ease-[var(--ease)]" />
                    <span className="nav-label flex-1 min-w-0 truncate">{item.label}</span>
                    {item.id === 'apps' && discovery.pending.length > 0 && (
                      <span
                        className="nav-badge shrink-0 min-w-[17px] h-[17px] px-1 inline-flex items-center justify-center rounded-full bg-accent text-accent-text text-xs font-semibold tabular-nums leading-none"
                        title={`发现 ${discovery.pending.length} 个新安装应用待分类`}
                      >
                        {discovery.pending.length > 99 ? '99+' : discovery.pending.length}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            ))}
          </nav>
        </aside>

        {/* 右侧主内容区 */}
        <main className="main relative z-[1] flex flex-col h-full min-w-0 min-h-0 overflow-hidden bg-[var(--surface)]">
          <header
            className="main-head shrink-0 h-11 pr-4 pl-5 bg-[rgba(255,255,255,0.015)] border-b border-line flex items-center justify-between gap-3 cursor-grab touch-none select-none"
            data-tauri-drag-region
            onPointerDown={windowDrag.begin}
            onClick={windowDrag.consumeClick}
          >
            <div className="main-head-title-wrap inline-flex items-center gap-2 min-w-0">
              <h2>{currentSectionLabel}</h2>
              {ui.islandAppearance.hideFromCapture && (
                <span
                  className="capture-hidden-badge inline-flex items-center gap-1 h-5 px-2 rounded-full border border-[color-mix(in_srgb,var(--success)_32%,transparent)] bg-success-weak text-success text-xs font-medium whitespace-nowrap shrink-0"
                  role="status"
                  title="会议/录屏隐身已开启：所有窗口在共享屏幕、录屏与截图中均已隐藏，本机仍正常可见"
                >
                  <span className="capture-hidden-dot w-1.5 h-1.5 rounded-full bg-success" aria-hidden="true" />
                  会议隐身中
                </span>
              )}
            </div>

            <div className="win-head-actions inline-flex items-center gap-1 shrink-0">
              {standalone && (
                <button
                  className="close-btn w-[26px] h-[26px] border-0 rounded-chip bg-transparent text-ink-3 grid place-items-center cursor-pointer transition-[background,color] duration-[var(--dur-fast)] ease-[var(--ease)] hover:bg-[var(--hover)] hover:text-ink"
                  type="button"
                  aria-label="最小化设置"
                  title="最小化设置"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => void minimizeSettingsWindow()}
                >
                  <Icon name="minimize" size={13} />
                </button>
              )}
              <button
                className="close-btn w-[26px] h-[26px] border-0 rounded-chip bg-transparent text-ink-3 grid place-items-center cursor-pointer transition-[background,color] duration-[var(--dur-fast)] ease-[var(--ease)] hover:bg-[var(--hover)] hover:text-ink"
                type="button"
                aria-label="关闭设置"
                title="关闭设置"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={handleCloseSettings}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          </header>

          <section ref={contentElRef} className="content scroll-y scroll-pb-6 relative z-[1] flex-1 min-w-0 min-h-0 overflow-x-hidden overflow-y-auto" aria-label={currentSectionLabel}>
            {/* 1. 外观 */}
            <div
              data-section="appearance"
              className="panel pt-4 px-5 pb-8 flex flex-col gap-4"
              style={{ display: activeSection === 'appearance' ? undefined : 'none' }}
            >
              <GsapPresence
                presentKey={dataStoragePrompt ? 'quick-banner-appearance' : null}
                initial={ui.islandReducedMotion ? false : { opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={ui.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                transition={disclosureTransition}
              >
                {dataStoragePrompt && (
                  <div
                    className="general-quick-banner lg-glass-card py-2 px-3 rounded-tile flex items-center justify-between gap-3 flex-wrap"
                    role="region"
                    aria-label="数据迁移快捷引导"
                  >
                    <div className="general-quick-copy flex-1 min-w-[180px] flex flex-col gap-1">
                      <strong>{dataStoragePrompt.title}</strong>
                      <span className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">{dataStoragePrompt.detail}</span>
                    </div>
                    <button
                      className="btn btn-primary btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-accent-text !bg-accent !border-transparent !font-semibold hover:enabled:!bg-accent-hover disabled:!opacity-100 disabled:!bg-[var(--glass-chip-bg)] disabled:!text-ink-3 disabled:!border-line-strong !min-h-[26px] !py-1 !px-2 !rounded-chip"
                      type="button"
                      onClick={jumpToDataMigration}
                    >
                      {dataStoragePrompt.buttonLabel}
                    </button>
                  </div>
                )}
              </GsapPresence>

              <DesktopFeatures
                ref={desktopFeaturesRef}
                activeZone={activeInstrumentZone}
                tuningOpen={appearanceTuningOpen}
                onActiveZoneChange={setActiveInstrumentZone}
                onTuningOpenChange={setAppearanceTuningOpen}
                onDirtyChange={setIslandDraftPending}
                motionSlot={
                  <div data-setting-anchor="motion-selector" className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                    <span className="set-label text-base font-medium text-ink whitespace-nowrap">动效节奏</span>
                    <span className="text-xs font-medium text-ink-2 px-2.5 py-1 rounded-full border border-line bg-[var(--well-bg)]">丝滑流体 · 默认</span>
                  </div>
                }
              >
                <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                  <span className="set-text flex-1 min-w-0 flex flex-col gap-px">
                    <span className="set-label text-base font-medium text-ink whitespace-nowrap">界面主题</span>
                  </span>
                  <SegmentedControl
                    value={currentTheme}
                    options={THEME_OPTIONS}
                    name="hub-theme"
                    label="界面主题"
                    onChange={(next) => setTheme(next)}
                  />
                </div>
              </DesktopFeatures>

              {currentTheme === 'lumina' && (
                <InnerLitSettingsCard
                  onTuningInteract={() => innerLitLayerRef.current?.pulseTuning()}
                />
              )}

              <ThemeCustomPanel />

              {import.meta.env.DEV && (
              <div className="set-group flex flex-col gap-2">
                <div className="group-head flex items-center justify-between gap-2 px-1">
                  <span className="group-title text-xs font-semibold text-ink-3 tracking-[0.02em]">收起态预览测试</span>
                  <span className="text-xs text-ink-3">点击按钮立即在顶部灵动岛触发对应状态</span>
                </div>
                <div className="lg-glass-card rounded-card p-3 flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-ink-3 w-[56px] shrink-0">通知脉冲</span>
                    {(
                      [
                        ['pulse-wechat', '微信消息'],
                        ['pulse-mail', '新邮件'],
                        ['pulse-orca', 'Orca 动态'],
                      ] as const
                    ).map(([action, label]) => (
                      <button
                        key={action}
                        type="button"
                        className="h-[26px] px-2.5 rounded-full border border-line bg-[var(--glass-chip-bg)] text-xs font-medium text-ink cursor-pointer transition-colors hover:bg-[var(--glass-chip-hover-bg)] active:scale-[0.98]"
                        onClick={() => void emitHost('island-preview-state', { action })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-ink-3 w-[56px] shrink-0">瞬态回执</span>
                    {(
                      [
                        ['receipt-volume', '音量调节'],
                        ['receipt-copy', '复制回执'],
                        ['receipt-route', '出口切换'],
                        ['receipt-done', '任务完成'],
                      ] as const
                    ).map(([action, label]) => (
                      <button
                        key={action}
                        type="button"
                        className="h-[26px] px-2.5 rounded-full border border-line bg-[var(--glass-chip-bg)] text-xs font-medium text-ink cursor-pointer transition-colors hover:bg-[var(--glass-chip-hover-bg)] active:scale-[0.98]"
                        onClick={() => void emitHost('island-preview-state', { action })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-ink-3 w-[56px] shrink-0">形态变化</span>
                    <button
                      type="button"
                      className="h-[26px] px-2.5 rounded-full border border-line bg-[var(--glass-chip-bg)] text-xs font-medium text-ink cursor-pointer transition-colors hover:bg-[var(--glass-chip-hover-bg)] active:scale-[0.98]"
                      onClick={() => void emitHost('island-preview-state', { action: 'drop-zone' })}
                    >
                      拖放暂存（靠近 → 悬停）
                    </button>
                    <button
                      type="button"
                      className="h-[26px] px-2.5 rounded-full border border-transparent bg-transparent text-xs font-medium text-ink-2 cursor-pointer transition-colors hover:bg-[var(--hover)] hover:text-ink active:scale-[0.98]"
                      onClick={() => void emitHost('island-preview-state', { action: 'reset' })}
                    >
                      恢复常态
                    </button>
                  </div>
                </div>
              </div>
              )}
            </div>

            {/* 2. 通知与智能体 */}
            {(notificationsVisited || activeSection === 'notifications') && (
              <div
                data-section="notifications"
                className="panel notifications-hub pt-4 px-5 pb-6 flex flex-col gap-4"
                style={{ display: activeSection === 'notifications' ? undefined : 'none' }}
              >
                <div data-setting-anchor="system-notifications" className="embedded-module">
                  {ui.settingsOpen && <SystemNotificationSettings />}
                </div>

                <div data-setting-anchor="approval-agents" className="embedded-module">
                  {ui.settingsOpen && <ApprovalSettings />}
                </div>

                <OrcaWechatPanel ref={orcaWechatRef} />

                <div data-setting-anchor="mail-notices" className="embedded-module">
                  {ui.settingsOpen && <MailSettings />}
                </div>
              </div>
            )}

            {/* 3. 应用与快捷键 */}
            {(appsVisited || activeSection === 'apps') && (
              <div
                data-section="apps"
                className="panel apps-shortcuts-hub pt-4 px-5 pb-6 flex flex-col gap-4"
                style={{ display: activeSection === 'apps' ? undefined : 'none' }}
              >
                <div data-setting-anchor="apps-manager" className="embedded-module">
                  <AppManagement onDirtyChange={setAppsDraftPending} />
                </div>

                <section
                  data-setting-anchor="shortcuts-recorder"
                  className="sec-group shortcuts-section flex flex-col pt-1"
                  aria-label="全局快捷键录制"
                >
                  <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">全局快捷键</div>
                  {appsShortcutReady ? (
                    <ShortcutDeck
                      ref={shortcutDeckRef}
                      value={shortcutDraft}
                      disabled={shortcutsBusy}
                      active={activeSection === 'apps' && ui.settingsOpen}
                      onChange={(next) => setShortcutDraft((prev) => ({ ...prev, ...next }))}
                    />
                  ) : (
                    <div className="min-h-[180px]" aria-hidden="true" />
                  )}
                  <div className="save-row flex justify-between items-center flex-wrap gap-2 mt-2">
                    <p role="status" className={shortcutsError || shortcutsHasConflict ? 'error m-0 text-sm text-danger' : 'm-0 text-sm text-ink-3'}>
                      {shortcutsHasConflict
                        ? '存在重复快捷键'
                        : shortcutsDirty
                          ? '未保存'
                          : shortcutsFeedback}
                      {!shortcutsHasConflict && shortcutsDirty && shortcutsError && (
                        <span> · {shortcutsFeedback}</span>
                      )}
                    </p>
                    <MotionSaveButton
                      label="保存快捷键"
                      busy={shortcutsBusy}
                      done={shortcutsSaved}
                      disabled={shortcutsBusy || shortcutsHasConflict}
                      onClick={() => void applyShortcuts()}
                    />
                  </div>
                  {shortcuts.errors.map((error) => (
                    <p key={error} className="inline-feedback error my-2 py-2 px-3 bg-[var(--glass-chip-bg)] border border-line border-l-2 border-l-current rounded-chip text-sm text-danger break-words">
                      {error}
                    </p>
                  ))}
                </section>
              </div>
            )}

            {/* 4. 剪贴板与短语 */}
            <div
              data-section="clipboard"
              className="panel pt-4 px-5 pb-6 flex flex-col gap-4"
              style={{ display: activeSection === 'clipboard' ? undefined : 'none' }}
            >
              <div data-setting-anchor="clipboard-core" className="sec-group flex flex-col">
                <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">记录与上限</div>
                <div className="list-box lg-glass-card rounded-card overflow-hidden">
                  <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                    <span className="set-label text-base font-medium text-ink whitespace-nowrap">暂停记录剪贴板</span>
                    <MotionSwitch
                      checked={ui.paused}
                      label="暂停记录剪贴板"
                      onToggle={togglePause}
                    />
                  </div>
                  <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                    <span className="set-label text-base font-medium text-ink whitespace-nowrap">记录新图片</span>
                    <MotionSwitch
                      checked={clipboardPreferences.captureImages}
                      disabled={savingClipboardPreferences}
                      label="记录新图片"
                      onToggle={() => void toggleCaptureImages()}
                    />
                  </div>
                  <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                    <label className="set-text flex-1 min-w-0 flex flex-col gap-px" htmlFor="history-limit">
                      <span className="set-label text-base font-medium text-ink whitespace-nowrap">普通记录数量上限</span>
                      <span className="set-desc text-xs font-normal text-ink-3 leading-[1.45] break-words">10–5000 条，不含收藏</span>
                    </label>
                    <div className="limit-inline inline-flex items-center gap-2 shrink-0">
                      <input
                        id="history-limit"
                        className="control control-sm limit-input w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)] !min-h-[28px] !text-sm !w-[84px] text-right font-mono tabular-nums"
                        type="number"
                        min={10}
                        max={5000}
                        value={Number.isNaN(proposedHistoryLimit) ? '' : proposedHistoryLimit}
                        onChange={(e) => {
                          setHistoryLimitDraft(e.target.valueAsNumber)
                          setHistoryLimitPrompt(null)
                        }}
                      />
                      <button
                        className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                        type="button"
                        disabled={
                          savingClipboardPreferences ||
                          !Number.isInteger(proposedHistoryLimit) ||
                          proposedHistoryLimit < 10 ||
                          proposedHistoryLimit > 5000
                        }
                        onClick={() => void applyHistoryLimit()}
                      >
                        {historyLimitPrompt ? '确认应用' : '应用上限'}
                      </button>
                    </div>
                  </div>
                  {(historyLimitDraft !== null && !historyLimitPrompt) ||
                  clipboardFeedback ||
                  historyLimitPrompt ? (
                    <div className="row-feedback py-2 px-3 border-t border-line bg-[color-mix(in_srgb,var(--glass-chip-bg)_55%,transparent)]">
                      {historyLimitDraft !== null && !historyLimitPrompt ? (
                        <p className="hint hint-flush my-1 text-sm text-ink-3 leading-[1.5] break-words !m-0" role="status">
                          {Number.isInteger(proposedHistoryLimit) &&
                          proposedHistoryLimit >= 10 &&
                          proposedHistoryLimit <= 5000
                            ? '数量上限尚未应用'
                            : '请输入 10–5000 之间的整数'}
                        </p>
                      ) : clipboardFeedback ? (
                        <p className="hint hint-flush my-1 text-sm text-ink-3 leading-[1.5] break-words !m-0" role="status">
                          {clipboardFeedback}
                        </p>
                      ) : null}
                      {historyLimitPrompt && (
                        <p className="hint hint-flush limit-alert my-1 text-sm text-ink-3 leading-[1.5] break-words !m-0 flex items-center justify-between gap-2 flex-wrap" role="alert">
                          <span>
                            将删除最旧的 {historyLimitPrompt.removed} 条普通记录，不会删除收藏。
                          </span>
                          <button
                            className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                            type="button"
                            onClick={() => setHistoryLimitPrompt(null)}
                          >
                            取消
                          </button>
                        </p>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>

              <div data-setting-anchor="clipboard-groups" className="disclosure-stack flex flex-col gap-2">
                <SettingsDisclosure
                  open={clipGroupsOpen}
                  onOpenChange={setClipGroupsOpen}
                  title="历史记录分组"
                  summary={`${groups.length} 个分组 · ${clips.length} 条记录`}
                >
                  <div className="group-add-bar flex items-center gap-2 mb-2">
                    <input
                      id="new-clip-group"
                      value={newGroup}
                      onChange={(e) => setNewGroup(e.target.value)}
                      className="control control-sm w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)] !min-h-[28px] !text-sm"
                      maxLength={40}
                      placeholder="新分组名称，例如：工作资料"
                      aria-label="新分组名称"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          addGroup()
                        }
                      }}
                    />
                    <button
                      className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                      type="button"
                      disabled={!newGroup.trim()}
                      onClick={addGroup}
                    >
                      添加分组
                    </button>
                  </div>
                  <div className="group-list-inner mx-[-14px] mb-[-12px] border-t border-line divide-y divide-line">
                    {groups.map((group) => (
                      <div key={group} className="group-row flex items-center gap-2 min-h-[40px] py-1 px-3">
                        <span className="group-name flex-1 min-w-0 text-base text-ink break-words">{group}</span>
                        {group === '未分组' && <span className="tag tag-muted border border-transparent rounded-full py-1 px-2 shrink-0 text-xs font-medium tabular-nums text-ink-2 bg-[var(--glass-chip-bg)] !text-ink-3">默认组</span>}
                        <span className="count shrink-0 min-w-[20px] px-1 text-sm text-ink-3 tabular-nums">{groupCount(group)}</span>
                        <button
                          className={`icon-btn sm min-h-[26px] px-1.5 inline-flex items-center justify-center gap-1 shrink-0 border border-transparent rounded-tile bg-transparent cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] active:enabled:scale-[0.98] ${confirmDangerKey === `clip-group:${group}` ? 'text-danger text-xs font-semibold' : 'w-[26px] text-ink-2 hover:enabled:text-ink'}`}
                          type="button"
                          disabled={group === '未分组'}
                          aria-label={confirmDangerKey === `clip-group:${group}` ? `确认删除分组 ${group}` : `删除分组 ${group}`}
                          title={group === '未分组' ? '默认组不可删除' : confirmDangerKey === `clip-group:${group}` ? '再次点击确认删除' : '删除分组'}
                          onClick={() => removeGroup(group)}
                        >
                          {confirmDangerKey === `clip-group:${group}` ? '确认' : <Icon name="trash" size={13} />}
                        </button>
                      </div>
                    ))}
                  </div>
                </SettingsDisclosure>

                <SettingsDisclosure
                  open={snippetGroupsOpen}
                  onOpenChange={setSnippetGroupsOpen}
                  title="常用短语分组"
                  summary={`${snippetGroups.length} 个分组 · ${snippets.length} 条短语`}
                >
                  <div className="group-add-bar flex items-center gap-2 mb-2">
                    <input
                      id="new-snippet-group"
                      value={newSnippetGroup}
                      onChange={(e) => setNewSnippetGroup(e.target.value)}
                      className="control control-sm w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)] !min-h-[28px] !text-sm"
                      maxLength={40}
                      placeholder="新短语分组名称，例如：常用脚本"
                      aria-label="新短语分组名称"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void addSnippetGroup()
                        }
                      }}
                    />
                    <button
                      className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                      type="button"
                      disabled={!newSnippetGroup.trim()}
                      onClick={() => void addSnippetGroup()}
                    >
                      添加分组
                    </button>
                  </div>
                  <div className="group-list-inner mx-[-14px] mb-[-12px] border-t border-line divide-y divide-line">
                    {snippetGroups.map((group) => (
                      <div key={group} className="group-row flex items-center gap-2 min-h-[40px] py-1 px-3">
                        <span className="group-name flex-1 min-w-0 text-base text-ink break-words">{group}</span>
                        {group === '未分组' ? (
                          <span className="tag tag-muted border border-transparent rounded-full py-1 px-2 shrink-0 text-xs font-medium tabular-nums text-ink-2 bg-[var(--glass-chip-bg)] !text-ink-3">默认组</span>
                        ) : group === '账密' ? (
                          <span className="tag tag-muted border border-transparent rounded-full py-1 px-2 shrink-0 text-xs font-medium tabular-nums text-ink-2 bg-[var(--glass-chip-bg)] !text-ink-3">内置类别</span>
                        ) : null}
                        <span className="count shrink-0 min-w-[20px] px-1 text-sm text-ink-3 tabular-nums">{snippetGroupCount(group)}</span>
                        <button
                          className={`icon-btn sm min-h-[26px] px-1.5 inline-flex items-center justify-center gap-1 shrink-0 border border-transparent rounded-tile bg-transparent cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] active:enabled:scale-[0.98] ${confirmDangerKey === `snippet-group:${group}` ? 'text-danger text-xs font-semibold' : 'w-[26px] text-ink-2 hover:enabled:text-ink'}`}
                          type="button"
                          disabled={group === '未分组' || group === '账密'}
                          aria-label={confirmDangerKey === `snippet-group:${group}` ? `确认删除短语分组 ${group}` : `删除短语分组 ${group}`}
                          title={
                            group === '未分组'
                              ? '默认组不可删除'
                              : group === '账密'
                                ? '内置类别不可删除'
                                : confirmDangerKey === `snippet-group:${group}`
                                  ? '再次点击确认删除'
                                  : '删除短语分组'
                          }
                          onClick={() => onRemoveSnippetGroup(group)}
                        >
                          {confirmDangerKey === `snippet-group:${group}` ? '确认' : <Icon name="trash" size={13} />}
                        </button>
                      </div>
                    ))}
                  </div>
                </SettingsDisclosure>
              </div>

              <div className="danger-row lg-glass-card flex items-center justify-between gap-3 py-2 px-3 rounded-card">
                <span className="set-text flex-1 min-w-0 flex flex-col gap-px">
                  <span className="set-label text-base font-medium text-ink whitespace-nowrap">全部历史记录</span>
                  <span className="set-desc text-xs font-normal text-ink-3 leading-[1.45] break-words">含收藏，清空后不可恢复</span>
                </span>
                <GlassSlideToConfirm
                  label="向右滑动清空全部记录"
                  confirmedLabel="已清空"
                  tone="danger"
                  onConfirm={() => void clearClips()}
                />
              </div>
            </div>

            {/* 5. 模型与翻译 */}
            <div
              data-section="translation"
              className="panel pt-4 px-5 pb-6 flex flex-col gap-4"
              style={{ display: activeSection === 'translation' ? undefined : 'none' }}
            >
              <div data-setting-anchor="translation-core" className="sec-group flex flex-col">
                <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">模型配置</div>
                <div className="list-box list-box-padded lg-glass-card rounded-card overflow-hidden p-3">
                  <div className="field-grid grid grid-cols-2 gap-3">
                    <div className="field flex flex-col gap-1 min-w-0">
                      <span className="field-label text-sm font-medium text-ink-2 break-words">服务商</span>
                      <ThemedSelect
                        value={translationDraft.providerId}
                        options={providerOptions}
                        ariaLabel="翻译服务商"
                        onChange={onProviderChange}
                      />
                    </div>

                    <div className="field flex flex-col gap-1 min-w-0">
                      <span className="field-label text-sm font-medium text-ink-2 break-words">默认翻译方向</span>
                      <ThemedSelect
                        value={translationDraft.direction}
                        options={directionOptions}
                        ariaLabel="默认翻译方向"
                        onChange={onDirectionChange}
                      />
                    </div>

                    <label className="field field-wide flex flex-col gap-1 min-w-0 col-span-full">
                      <span className="field-label text-sm font-medium text-ink-2 break-words">模型</span>
                      <input
                        value={translationDraft.model}
                        onChange={(e) =>
                          setTranslationDraft((prev) => ({ ...prev, model: e.target.value }))
                        }
                        className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
                        type="text"
                        spellCheck={false}
                        placeholder="填写服务商提供的模型名"
                      />
                    </label>

                    {isPresetProvider && !showBaseUrlInput ? (
                      <div className="field field-wide preset-endpoint-row flex flex-col gap-1 min-w-0 col-span-full !flex-row items-center justify-between p-2 rounded-tile border border-dashed border-line-strong bg-[var(--glass-chip-bg)] gap-2 flex-wrap">
                        <span className="preset-endpoint-text text-sm text-ink-2">
                          接口：<code>{compactBaseUrlHost}</code>
                        </span>
                        <button
                          type="button"
                          className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                          onClick={() => setCustomBaseUrlOpen(true)}
                        >
                          修改接口
                        </button>
                      </div>
                    ) : (
                      <label className="field field-wide flex flex-col gap-1 min-w-0 col-span-full">
                        <span className="field-label text-sm font-medium text-ink-2 break-words">
                          接口地址
                          {isPresetProvider && (
                            <button
                              type="button"
                              className="inline-link-btn ml-2 border-0 p-0 bg-transparent text-accent text-sm cursor-pointer underline"
                              onClick={() => setCustomBaseUrlOpen(false)}
                            >
                              收起
                            </button>
                          )}
                        </span>
                        <input
                          value={translationDraft.baseUrl}
                          onChange={(e) =>
                            setTranslationDraft((prev) => ({ ...prev, baseUrl: e.target.value }))
                          }
                          className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
                          type="text"
                          spellCheck={false}
                          placeholder="https://api.example.com/v1"
                        />
                      </label>
                    )}
                  </div>

                  <div className="save-row flex justify-between items-center flex-wrap gap-2 mt-2">
                    <p role="status" className={translationError ? 'error m-0 text-sm text-danger' : 'm-0 text-sm text-ink-3'}>
                      {translationDirty ? '未保存' : translationFeedback}
                      {translationDirty && translationError && (
                        <span> · {translationFeedback}</span>
                      )}
                    </p>
                    <MotionSaveButton
                      label="保存模型设置"
                      busy={translationBusy}
                      done={translationSaved}
                      disabled={
                        translationBusy ||
                        !/^https?:\/\//i.test(translationDraft.baseUrl.trim()) ||
                        !translationDraft.model.trim()
                      }
                      onClick={() => void saveTranslation()}
                    />
                  </div>
                </div>
              </div>

              <div className="sec-group flex flex-col">
                <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">凭据安全</div>
                <div className="list-box lg-glass-card rounded-card overflow-hidden">
                  <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                    <span className="set-text flex-1 min-w-0 flex flex-col gap-px">
                      <span className="set-label text-base font-medium text-ink whitespace-nowrap">API 密钥</span>
                      <span className="set-desc text-xs font-normal text-ink-3 leading-[1.45] break-words">存本机凭据管理器</span>
                    </span>
                    <div className="secret-inline-actions inline-flex items-center gap-1 flex-wrap">
                      <span className={`tag border rounded-full py-1 px-2 shrink-0 text-xs font-medium tabular-nums ${secretSaved ? 'tag-ok bg-success-weak text-success border-[color-mix(in_srgb,var(--success)_32%,transparent)]' : 'tag-muted border-transparent bg-[var(--glass-chip-bg)] text-ink-3'}`}>
                        {secretSaved ? '已保存' : '未保存'}
                      </span>
                      {secretSaved ? (
                        <>
                          <button
                            className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                            type="button"
                            onClick={() => setSecretEditing(true)}
                          >
                            替换密钥
                          </button>
                          <button
                            className="btn btn-sm btn-quiet-danger min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip !text-danger"
                            type="button"
                            onClick={removeSecret}
                          >
                            {confirmDangerKey === 'translation-secret' ? '确认删除' : '删除'}
                          </button>
                        </>
                      ) : (
                        <button
                          className="btn btn-sm btn-accent min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip !text-accent-text !bg-accent !border-transparent !font-semibold hover:enabled:!bg-accent-hover disabled:!opacity-100 disabled:!bg-[var(--glass-chip-bg)] disabled:!text-ink-3 disabled:!border-line-strong"
                          type="button"
                          onClick={() => setSecretEditing(true)}
                        >
                          设置密钥
                        </button>
                      )}
                    </div>
                  </div>

                  <GsapPresence
                    presentKey={secretEditing ? 'secret-edit' : null}
                    initial={ui.islandReducedMotion ? false : { opacity: 0, y: -4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={ui.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                    transition={disclosureTransition}
                  >
                    {secretEditing && (
                      <div className="secret-edit secret-edit-drawer flex flex-wrap items-end gap-2 py-2 px-3 border-t border-line bg-[color-mix(in_srgb,var(--glass-chip-bg)_55%,transparent)]">
                        <label className="field flex flex-col gap-1 min-w-0">
                          <span className="field-label text-sm font-medium text-ink-2 break-words">新 API 密钥</span>
                          <input
                            value={secretDraft}
                            onChange={(e) => setSecretDraft(e.target.value)}
                            className="control control-sm w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)] !min-h-[28px] !text-sm"
                            type="password"
                            aria-label="API 密钥"
                            placeholder="粘贴密钥"
                            autoComplete="off"
                            spellCheck={false}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                void saveSecret()
                              }
                            }}
                          />
                        </label>
                        <MotionSaveButton
                          label="保存"
                          variant="accent"
                          busy={secretBusy}
                          disabled={secretDraft.trim().length === 0 || secretBusy}
                          onClick={() => void saveSecret()}
                        />
                        <button
                          className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                          type="button"
                          disabled={secretBusy}
                          onClick={cancelSecret}
                        >
                          取消
                        </button>
                      </div>
                    )}
                  </GsapPresence>
                </div>
              </div>
            </div>

            {/* 6. 系统与数据 */}
            <div
              data-section="system"
              className="panel pt-4 px-5 pb-6 flex flex-col gap-4"
              style={{ display: activeSection === 'system' ? undefined : 'none' }}
            >
              <GsapPresence
                presentKey={dataStoragePrompt ? 'quick-banner-system' : null}
                initial={ui.islandReducedMotion ? false : { opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={ui.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
                transition={disclosureTransition}
              >
                {dataStoragePrompt && (
                  <div
                    className="general-quick-banner lg-glass-card py-2 px-3 rounded-tile flex items-center justify-between gap-3 flex-wrap"
                    role="region"
                    aria-label="数据迁移快捷引导"
                  >
                    <div className="general-quick-copy flex-1 min-w-[180px] flex flex-col gap-1">
                      <strong>{dataStoragePrompt.title}</strong>
                      <span className="hint my-1 text-sm text-ink-3 leading-[1.5] break-words">{dataStoragePrompt.detail}</span>
                    </div>
                    <button
                      className="btn btn-primary btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !text-accent-text !bg-accent !border-transparent !font-semibold hover:enabled:!bg-accent-hover disabled:!opacity-100 disabled:!bg-[var(--glass-chip-bg)] disabled:!text-ink-3 disabled:!border-line-strong !min-h-[26px] !py-1 !px-2 !rounded-chip"
                      type="button"
                      onClick={jumpToDataMigration}
                    >
                      {dataStoragePrompt.buttonLabel}
                    </button>
                  </div>
                )}
              </GsapPresence>

              <SystemStartupUpdatePanel />

              <div className="disclosure-stack flex flex-col gap-2">
                <div data-setting-anchor="system-storage">
                  <SettingsDisclosure
                    open={systemStorageOpen}
                    onOpenChange={setSystemStorageOpen}
                    title="数据目录与旧数据迁移"
                    summary={dataStorageSummary || '跨版本共享目录'}
                    badge={dataStoragePrompt ? '发现待迁移数据' : ''}
                  >
                    <DataStorageSettings
                      ref={dataStorageRef}
                      blocked={islandDraftPending || appsDraftPending || translationDirty || shortcutsDirty}
                      onQuickPrompt={setDataStoragePrompt}
                      onSummaryChange={setDataStorageSummary}
                    />
                  </SettingsDisclosure>
                </div>

                <div data-setting-anchor="system-backup">
                  <SettingsDisclosure
                    open={systemBackupOpen}
                    onOpenChange={setSystemBackupOpen}
                    title="配置导出与备份恢复"
                    summary={`${apps.length} 应用 · ${categories.length} 分类`}
                  >
                    <ConfigBackup blocked={islandDraftPending || appsDraftPending || translationDirty || shortcutsDirty} />
                  </SettingsDisclosure>
                </div>

                {!import.meta.env.DEV && (
                  <div className="list-box lg-glass-card rounded-card overflow-hidden">
                    <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                      <span className="set-text flex-1 min-w-0 flex flex-col gap-px">
                        <span className="set-label text-base font-medium text-ink whitespace-nowrap">开发者与打包联调</span>
                        <span className="set-desc text-xs font-normal text-ink-3 leading-[1.45]">本地构建、打包日志与联调工具</span>
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm min-h-[28px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-chip bg-surface-2 cursor-pointer transition-[background,border-color] duration-[var(--dur-fast)] ease-[var(--ease)] hover:bg-[var(--hover)]"
                        onClick={() => pickSection('pack')}
                      >
                        打开联调
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* 7. 底部分隔置底项：打包与联调 */}
            {activeSection === 'pack' && ui.settingsOpen && (
              <div data-setting-anchor="pack-console" data-section="pack" className="panel embedded-module-wrap pt-4 px-5 pb-6 flex flex-col gap-4">
                <PackSettingsPanel />
              </div>
            )}
          </section>
        </main>
        </LiquidSurface>
        <InlineToastBar items={toasts} />
      </div>
    </div>
  )
}
