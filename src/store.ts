/**
 * 全局应用状态与动作（Zustand 5 + 纯 Tauri 桌面端 IPC）。
 *
 * 多窗口说明：bar / pop / settings / translation 等各自为独立 WebView，
 * 跨窗口权威状态由 Rust 持有，本 store 维护本地镜像并订阅宿主广播事件。
 */
import { useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { isDarkThemeMode, isGlassThemeMode, normalizeThemeMode } from '@/lib/themes'
import { setActiveThemeMode } from '@/lib/themeMotion'
import {
  initThemeCustomVarsSync,
  migrateLegacyCustomThemeIfNeeded,
  syncThemeCustomVarsForTheme
} from '@/lib/themeCustomVars'
import { normalizeIslandShape, type IslandShape } from '@/lib/islandShapes'
import { normalizeIslandNavLayout, type IslandNavLayout } from '@/lib/islandNavLayouts'
import { isMotionMode, normalizeMotionMode, type MotionMode } from '@/lib/motions'
import { resolveActiveMotionPreset, type MotionPreset } from '@/lib/motionPresets'
import { computeReorderedAppIds } from '@/features/island/contextMenuPosition'
import { runClipThumbnailBatch } from '@/features/clipboard/thumbnailBatch'
import {
  defaultIslandAppearance,
  dismissPanel,
  dismissSettings,
  describeTarget,
  importDesktopShortcuts,
  type ImportShortcutsResult,
  invokeHost,
  windowLabel,
  onApplicationsChanged,
  listenHost,
  onUiState,
  pickApplicationTarget,
  readAppIcons,
  requestCategory,
  requestIslandShape,
  requestIslandNavLayout,
  requestKeepCapsuleVisible,
  requestMotion,
  requestOrcaTrackedAccounts,
  requestEnableSystemNotifications,
  defaultSoundPreferences,
  requestAgentNotifyPrefs,
  requestSetSoundPreferences,
  requestPanel,
  requestSettings,
  requestTheme,
  type IslandAppearance,
  type SettingsSection,
  type SoundPreferences,
  type UiState
} from '@/lib/desktop/desktop'
import { normalizeSoundPreferences } from '@/lib/cueSounds'
import type {
  AppConfig,
  Category,
  ClipItem,
  ClipboardRecord,
  HubApp,
  HubSettings,
  QuickAskTurn,
  SnippetCopyField,
  SnippetDraft,
  SnippetItem,
  SnippetPayload,
  Toast,
  ToastKind,
  TranslateDirection,
  TranslationMode,
  TranslationResult,
  TranslationSettings
} from '@/lib/desktop/types'

export type PanelName =
  | 'notifications'
  | 'clipboard'
  | 'translation'
  | 'files'
  | 'audio'
  | 'pack'
  | 'routing'
  | 'sticky'
  | 'expenses'
  | 'category'
  | 'overflow'
  | null

export type { SettingsSection } from '@/lib/desktop/desktop'

export interface DiscoveredAppItem {
  name: string
  target: string
  suggestedCategoryId: string
  discoveredAtMs: number
}

export interface DismissedAppItem {
  name: string
  target: string
  dismissedAtMs: number
}

export interface DiscoverySnapshot {
  initialized: boolean
  lastScanMs: number
  pending: DiscoveredAppItem[]
  dismissed: DismissedAppItem[]
}

export interface AskHistoryMessage {
  role: 'user' | 'assistant'
  content: string
  createdAt: number
}

export interface TranslationHistoryItem {
  id: string
  mode: TranslationMode
  title: string
  sourceText: string
  resultText: string
  direction?: TranslateDirection | null
  model?: string | null
  messages: AskHistoryMessage[]
  createdAt: number
  updatedAt: number
}

export interface CapsuleReceipt {
  id: number
  text: string
  kind: ToastKind
}

export interface OcrResultEvent {
  text: string
  lineCount: number
  charCount: number
  language: string
  elapsedMs: number
  source: 'screen' | 'clipboard'
}

export interface AddAppOutcome {
  ok: boolean
  reason?: string
  app?: HubApp
}

export interface HubState {
  ready: boolean
  shortcuts: {
    bar: string
    clipboard: string
    translation: string
    ocr: string
    errors: string[]
  }
  ocr: {
    open: boolean
    status: 'idle' | 'loading' | 'done' | 'error'
    text: string
    lineCount: number
    charCount: number
    language: string
    elapsedMs: number
    source: 'screen' | 'clipboard'
    error: string
  }
  loadError: string
  apps: HubApp[]
  categories: Category[]
  clips: ClipItem[]
  groups: string[]
  snippets: SnippetItem[]
  snippetGroups: string[]
  clipboardPreferences: {
    captureImages: boolean
    historyLimit: number | null
    defaultHistoryLimit: number
  }
  settings: HubSettings
  translationSettings: TranslationSettings
  translation: {
    mode: TranslationMode
    source: string
    direction: TranslateDirection
    status: 'idle' | 'loading' | 'error' | 'done'
    result: TranslationResult | null
    error: string
    requestSeq: number
    askRequestSeq: number
    filledFromClip: boolean
    askInput: string
    askStatus: 'idle' | 'loading' | 'error' | 'done'
    askError: string
    askHistory: Array<{
      id: string
      question: string
      answer: string
      provider: string
      model: string
      elapsedMs: number
      simulated?: boolean
      createdAt?: number
    }>
    history: TranslationHistoryItem[]
    activeAskHistoryId: string | null
    historyLoaded: boolean
  }
  toasts: Toast[]
  capsuleReceipt: CapsuleReceipt | null
  discovery: {
    initialized: boolean
    lastScanMs: number
    pending: DiscoveredAppItem[]
    dismissed: DismissedAppItem[]
    scanning: boolean
  }
  icons: Record<string, string>
  ui: {
    islandExpanded: boolean
    islandAnchor: string
    islandShape: IslandShape
    islandNavLayout: IslandNavLayout
    islandPage: UiState['islandPage']
    islandHoverMs: number
    islandLeaveMs: number
    islandReducedMotion: boolean
    islandAppearance: IslandAppearance
    mixerVisibility: UiState['mixerVisibility']
    islandCaptureError: string | null
    translationPending: number
    fullscreenSuppressed: boolean
    wechatEnabled: boolean
    wechatStatus: string
    wechatAttention: boolean
    wechatEvent: number
    activeCategoryId: string
    panel: PanelName
    enableSystemNotifications: boolean
    agentCompletionNotify: boolean
    agentQuestionNotify: boolean
    soundPreferences: SoundPreferences
    settingsOpen: boolean
    settingsSection: SettingsSection
    clipboardView: 'history' | 'snippets'
    query: string
    favoritesOnly: boolean
    group: string
    detailId: string | null
    activeIndex: number
    snippetQuery: string
    snippetGroup: string
    snippetPinnedOnly: boolean
    snippetActiveIndex: number
    paused: boolean
    dockOffset: { x: number; y: number }
  }
}

const MAX_TRANSLATION_HISTORY_ITEMS = 80

function createInitialState(): HubState {
  return {
    ready: false,
    shortcuts: {
      bar: 'Ctrl+Alt+Space',
      clipboard: 'Ctrl+Shift+V',
      translation: 'Ctrl+Shift+F',
      ocr: 'Ctrl+Shift+O',
      errors: []
    },
    ocr: {
      open: false,
      status: 'idle',
      text: '',
      lineCount: 0,
      charCount: 0,
      language: '',
      elapsedMs: 0,
      source: 'screen',
      error: ''
    },
    loadError: '',
    apps: [],
    categories: [],
    clips: [],
    groups: [],
    snippets: [],
    snippetGroups: ['未分组', '账密'],
    clipboardPreferences: {
      captureImages: true,
      historyLimit: null,
      defaultHistoryLimit: 500
    },
    settings: {
      theme: 'dark',
      recordClipboard: true,
      clipboardHotkey: ''
    },
    translationSettings: {
      providerId: '',
      model: '',
      baseUrl: '',
      direction: 'auto',
      hasSecret: false
    },
    translation: {
      mode: 'translate',
      source: '',
      direction: 'auto',
      status: 'idle',
      result: null,
      error: '',
      requestSeq: 0,
      askRequestSeq: 0,
      filledFromClip: false,
      askInput: '',
      askStatus: 'idle',
      askError: '',
      askHistory: [],
      history: [],
      activeAskHistoryId: null,
      historyLoaded: false
    },
    toasts: [],
    capsuleReceipt: null,
    discovery: {
      initialized: false,
      lastScanMs: 0,
      pending: [],
      dismissed: [],
      scanning: false
    },
    icons: {},
    ui: {
      islandExpanded: false,
      islandAnchor: 'center',
      islandShape: 'floating',
      islandNavLayout: 'dock',
      islandPage: 'applications',
      islandHoverMs: 320,
      islandLeaveMs: 450,
      islandReducedMotion: false,
      islandAppearance: defaultIslandAppearance(),
      mixerVisibility: { devices: {}, apps: {} },
      islandCaptureError: null,
      translationPending: 0,
      fullscreenSuppressed: false,
      wechatEnabled: false,
      wechatStatus: 'off',
      wechatAttention: false,
      wechatEvent: 0,
      activeCategoryId: 'all',
      panel: null,
      enableSystemNotifications: true,
      agentCompletionNotify: true,
      agentQuestionNotify: true,
      soundPreferences: defaultSoundPreferences(),
      settingsOpen: false,
      settingsSection: 'general',
      clipboardView: 'history',
      query: '',
      favoritesOnly: false,
      group: '全部',
      detailId: null,
      activeIndex: 0,
      snippetQuery: '',
      snippetGroup: '全部',
      snippetPinnedOnly: false,
      snippetActiveIndex: 0,
      paused: false,
      dockOffset: { x: 0, y: 0 }
    }
  }
}

export const useHubStore = create<HubState>()(() => createInitialState())

function getState(): HubState {
  return useHubStore.getState()
}

function setState(updater: Partial<HubState> | ((prev: HubState) => Partial<HubState>)): void {
  useHubStore.setState(updater)
}

function updateUi(patch: Partial<HubState['ui']> | ((ui: HubState['ui']) => Partial<HubState['ui']>)): void {
  setState((prev) => ({
    ui: {
      ...prev.ui,
      ...(typeof patch === 'function' ? patch(prev.ui) : patch)
    }
  }))
}

function updateTranslation(
  patch:
    | Partial<HubState['translation']>
    | ((t: HubState['translation']) => Partial<HubState['translation']>)
): void {
  setState((prev) => ({
    translation: {
      ...prev.translation,
      ...(typeof patch === 'function' ? patch(prev.translation) : patch)
    }
  }))
}

function updateOcr(patch: Partial<HubState['ocr']>): void {
  setState((prev) => ({ ocr: { ...prev.ocr, ...patch } }))
}

/* ---------- 派生选择器 Hooks 与纯函数 ---------- */

export function selectVisibleApps(s: HubState): HubApp[] {
  const catId = s.ui.activeCategoryId
  return s.apps.filter((app) => !app.hidden && (catId === 'all' || app.categoryId === catId))
}

export function selectCategoryName(s: HubState): string {
  if (s.ui.activeCategoryId === 'all') return '全部'
  return s.categories.find((c) => c.id === s.ui.activeCategoryId)?.name ?? '全部'
}

export function selectGroupFilters(s: HubState): string[] {
  return ['全部', ...s.groups]
}

export function selectFilteredClips(s: HubState): ClipItem[] {
  const q = s.ui.query.trim().toLowerCase()
  const g = s.ui.group
  const favOnly = s.ui.favoritesOnly
  return s.clips.filter((clip) => {
    if (favOnly && !clip.favorite) return false
    if (g !== '全部' && clip.group !== g) return false
    if (!q) return true
    return (
      (clip.text ?? '').toLowerCase().includes(q) ||
      (clip.note ?? '').toLowerCase().includes(q) ||
      clip.group.toLowerCase().includes(q)
    )
  })
}

export function selectActiveClip(s: HubState): ClipItem | null {
  if (!s.ui.detailId) return null
  return s.clips.find((c) => c.id === s.ui.detailId) ?? null
}

export function selectSnippetGroupFilters(s: HubState): string[] {
  return ['全部', ...s.snippetGroups]
}

export function selectFilteredSnippets(s: HubState): SnippetItem[] {
  const q = s.ui.snippetQuery.trim().toLowerCase()
  const g = s.ui.snippetGroup
  const pinnedOnly = s.ui.snippetPinnedOnly
  return s.snippets.filter((item) => {
    if (pinnedOnly && !item.pinned) return false
    if (g !== '全部' && item.group !== g) return false
    if (!q) return true
    return (
      item.title.toLowerCase().includes(q) ||
      item.content.toLowerCase().includes(q) ||
      (item.account ?? '').toLowerCase().includes(q) ||
      item.group.toLowerCase().includes(q)
    )
  })
}

export function useActiveMotionPreset(): MotionPreset {
  const motion = useHubStore((s) => s.ui.islandAppearance.motion)
  return resolveActiveMotionPreset(motion)
}

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

function systemPrefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(REDUCED_MOTION_QUERY).matches
  )
}

function subscribeSystemReducedMotion(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
  const query = window.matchMedia(REDUCED_MOTION_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

export function useReducedMotion(): boolean {
  const setting = useHubStore((s) => s.ui.islandReducedMotion)
  const system = useSyncExternalStore(subscribeSystemReducedMotion, systemPrefersReducedMotion, () => false)
  return setting || system
}

/* ---------- 主题与 DOM 属性同步 ---------- */

let lastSyncedThemeMode: string | null = null

function syncDomAttributes(): void {
  if (typeof document === 'undefined') return
  const s = getState()
  const root = document.documentElement
  const theme = normalizeThemeMode(s.settings.theme)
  if (root.dataset.theme !== theme) {
    root.dataset.theme = theme
  }
  if (!isGlassThemeMode(theme)) {
    if ('desktopTone' in root.dataset) delete root.dataset.desktopTone
    if ('desktopTargetTone' in root.dataset) delete root.dataset.desktopTargetTone
  }
  const reducedStr = s.ui.islandReducedMotion || systemPrefersReducedMotion() ? '1' : '0'
  if (root.dataset.reducedMotion !== reducedStr) {
    root.dataset.reducedMotion = reducedStr
  }
  const motionStr = normalizeMotionMode(s.ui.islandAppearance.motion)
  if (root.dataset.motion !== motionStr) {
    root.dataset.motion = motionStr
  }
  setActiveThemeMode(theme)
  if (lastSyncedThemeMode !== theme || (theme === 'custom' && root.dataset.themeCustom !== '1')) {
    syncThemeCustomVarsForTheme(theme)
    lastSyncedThemeMode = theme
  }
  initThemeCustomVarsSync()
}

export function isDarkTheme(): boolean {
  return isDarkThemeMode(normalizeThemeMode(getState().settings.theme))
}

/* ---------- 数据同步内部函数 ---------- */

function sortAndCapTranslationHistory(
  items: TranslationHistoryItem[],
  priorityId?: string
): TranslationHistoryItem[] {
  return [...items]
    .sort((a, b) => {
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
      if (priorityId) {
        if (a.id === priorityId && b.id !== priorityId) return -1
        if (b.id === priorityId && a.id !== priorityId) return 1
      }
      return 0
    })
    .slice(0, MAX_TRANSLATION_HISTORY_ITEMS)
}

function deriveTranslationHistoryTitle(raw: string): string {
  const clean = raw.replace(/^原文：/, '').replace(/\s+/g, ' ').trim()
  if (!clean) return '未命名记录'
  const chars = [...clean]
  return chars.length > 32 ? `${chars.slice(0, 32).join('')}…` : clean
}

function toClipItem(record: ClipboardRecord): ClipItem {
  return {
    id: record.id,
    kind: record.kind,
    text: record.text ?? undefined,
    favorite: record.favorite ?? false,
    note: record.note ?? '',
    group: record.group,
    copiedAt: record.copiedAt,
    width: record.width ?? undefined,
    height: record.height ?? undefined
  }
}

let clipboardRefresh = 0
async function refreshClipboard(): Promise<void> {
  const seq = ++clipboardRefresh
  const [entries, status] = await Promise.all([
    invokeHost<ClipboardRecord[]>('list_clipboard_entries'),
    invokeHost<{
      groups: string[]
      paused: boolean
      captureImages: boolean
      historyLimit: number | null
      defaultHistoryLimit: number
    }>('clipboard_status')
  ])
  if (seq !== clipboardRefresh) return
  const prev = getState()
  const previous = new Map(prev.clips.map((clip) => [clip.id, clip]))
  const nextClips = entries.map((record) => ({
    ...toClipItem(record),
    imageUrl: previous.get(record.id)?.imageUrl,
    imageMissing: previous.get(record.id)?.imageMissing
  }))
  const nextGroups = status.groups
  const groupValid = nextGroups.includes(prev.ui.group) || prev.ui.group === '全部'
  setState({
    clips: nextClips,
    groups: nextGroups,
    clipboardPreferences: {
      captureImages: status.captureImages,
      historyLimit: status.historyLimit,
      defaultHistoryLimit: status.defaultHistoryLimit
    },
    settings: { ...prev.settings, recordClipboard: !status.paused },
    ui: { ...prev.ui, paused: status.paused, group: groupValid ? prev.ui.group : '全部' }
  })
  if (getState().ui.panel === 'clipboard') {
    void ensureClipThumbnails(nextClips.slice(0, 20))
  }
}

const loadingThumbIds = new Set<string>()
/** 剪贴板缩略图前端内存缓存上限（有界 LRU），防止长期使用堆积 base64 大字符串。 */
export const CLIP_THUMB_CACHE_MAX = 24
const clipThumbLru: string[] = []
let fullDetailClipId: string | null = null

function touchClipThumbLru(id: string): void {
  const idx = clipThumbLru.indexOf(id)
  if (idx >= 0) clipThumbLru.splice(idx, 1)
  clipThumbLru.push(id)
}

function evictClipThumbLru(keepIds?: ReadonlySet<string>): Set<string> {
  const evicted = new Set<string>()
  while (clipThumbLru.length > CLIP_THUMB_CACHE_MAX) {
    const oldest = clipThumbLru.shift()
    if (!oldest) continue
    if (keepIds?.has(oldest) || oldest === fullDetailClipId) {
      clipThumbLru.push(oldest)
      if (clipThumbLru.length <= CLIP_THUMB_CACHE_MAX + (keepIds?.size ?? 0) + 1) break
      continue
    }
    evicted.add(oldest)
  }
  return evicted
}

/** 释放剪贴板不可见图片的 base64 / 解码位图引用；保留可选的可见 ID 集合。 */
export function releaseClipImageCache(keepIds?: ReadonlySet<string>): void {
  fullDetailClipId = null
  const nextLru: string[] = []
  for (const id of clipThumbLru) {
    if (keepIds?.has(id)) nextLru.push(id)
  }
  clipThumbLru.length = 0
  clipThumbLru.push(...nextLru)

  setState((prev) => {
    let changed = false
    const nextClips = prev.clips.map((c) => {
      if (!c.imageUrl || keepIds?.has(c.id)) return c
      changed = true
      return { ...c, imageUrl: undefined }
    })
    return changed ? { clips: nextClips } : prev
  })
}

export async function ensureClipThumbnails(items: ClipItem[]): Promise<void> {
  const keepIds = new Set(items.map((item) => item.id))
  for (const item of items) {
    if (item.kind === 'image' && item.imageUrl) touchClipThumbLru(item.id)
  }
  await runClipThumbnailBatch({
    items,
    loadingIds: loadingThumbIds,
    readThumbnail: (id) => invokeHost<string>('read_clipboard_thumbnail', { id }),
    applyPatches: (patches) => {
      for (const [id, patch] of patches) {
        if (patch.imageUrl) touchClipThumbLru(id)
      }
      const evicted = evictClipThumbLru(keepIds)
      setState((prev) => {
        let changed = false
        const nextClips = prev.clips.map((c) => {
          const patch = patches.get(c.id)
          if (patch) {
            changed = true
            return patch.imageMissing
              ? { ...c, imageMissing: true, imageUrl: undefined }
              : { ...c, imageUrl: patch.imageUrl, imageMissing: false }
          }
          if (evicted.has(c.id) && c.imageUrl) {
            changed = true
            return { ...c, imageUrl: undefined }
          }
          return c
        })
        return changed ? { clips: nextClips } : prev
      })
    },
  })
}

let translationSettingsRefresh = 0
async function refreshTranslationSettings(): Promise<void> {
  const ticket = ++translationSettingsRefresh
  const settings = await invokeHost<TranslationSettings>('get_translation_settings')
  if (ticket === translationSettingsRefresh) {
    setState((prev) => ({
      translationSettings: settings,
      translation: { ...prev.translation, direction: settings.direction }
    }))
  }
}

function applySnippets(payload: SnippetPayload): void {
  const prev = getState()
  const groups = payload.groups?.length ? payload.groups : ['未分组', '账密']
  const entries = payload.entries ?? []
  const groupValid = prev.ui.snippetGroup === '全部' || groups.includes(prev.ui.snippetGroup)
  setState({
    snippets: entries,
    snippetGroups: groups,
    ui: { ...prev.ui, snippetGroup: groupValid ? prev.ui.snippetGroup : '全部' }
  })
}

let snippetsRefresh = 0
async function refreshSnippets(): Promise<void> {
  const ticket = ++snippetsRefresh
  const payload = await invokeHost<SnippetPayload>('list_snippets')
  if (ticket === snippetsRefresh) applySnippets(payload)
}

function applyDiscovery(snap: DiscoverySnapshot): void {
  setState((prev) => ({
    discovery: {
      ...prev.discovery,
      initialized: snap.initialized,
      lastScanMs: snap.lastScanMs,
      pending: snap.pending ?? [],
      dismissed: snap.dismissed ?? []
    }
  }))
}

let iconHydrateInFlight: Promise<void> | null = null
async function hydrateIcons(apps: HubApp[]): Promise<void> {
  const currentIcons = getState().icons
  const missing = Array.from(
    new Set(apps.map((a) => a.target).filter((t) => Boolean(t) && !(t in currentIcons)))
  )
  if (!missing.length) return
  const payloads = await readAppIcons(missing)
  if (!payloads.length) return
  setState((prev) => {
    const next = { ...prev.icons }
    for (const item of payloads) {
      if (item.dataUri) next[item.target] = item.dataUri
    }
    return { icons: next }
  })
}

/** 按需水合应用图标：仅在展开应用启动器或打开设置应用管理时拉取，避免收起态常驻全部图标 base64。 */
export async function ensureAppIconsHydrated(): Promise<void> {
  if (iconHydrateInFlight) return iconHydrateInFlight
  const task = hydrateIcons(getState().apps).finally(() => {
    iconHydrateInFlight = null
  })
  iconHydrateInFlight = task
  return task
}

function applyApps(config: AppConfig): void {
  const prev = getState()
  const categories = config.categories ?? []
  const apps = config.apps ?? []
  const catValid =
    prev.ui.activeCategoryId === 'all' || categories.some((c) => c.id === prev.ui.activeCategoryId)
  setState({
    categories,
    apps,
    ui: { ...prev.ui, activeCategoryId: catValid ? prev.ui.activeCategoryId : 'all' }
  })
  // 仅在已有缓存图标集合（说明界面正在消费图标）时增量补齐新增应用图标；冷启动收起态跳过预加载
  if (Object.keys(prev.icons).length > 0) {
    void hydrateIcons(apps)
  }
}

export function iconFor(target: string): string {
  return getState().icons[target] ?? ''
}

function dropIcon(target: string): void {
  if (!(target in getState().icons)) return
  setState((prev) => {
    const next = { ...prev.icons }
    delete next[target]
    return { icons: next }
  })
}

/* ---------- 窗口冷启动 Bootstrap ---------- */

let bootstrapPromise: Promise<void> | null = null
let bootstrapForceQueued = false

export async function bootstrap(force = false): Promise<void> {
  if (!force && getState().ready) return
  if (bootstrapPromise) {
    if (!force) return bootstrapPromise
    bootstrapForceQueued = true
    await bootstrapPromise
    if (bootstrapPromise) return bootstrapPromise
    if (!bootstrapForceQueued) return
    bootstrapForceQueued = false
  }

  bootstrapPromise = (async () => {
    const errors: string[] = []
    const recordError = (reason: unknown) => {
      errors.push(reason instanceof Error ? reason.message : String(reason))
    }

    const settled = await Promise.allSettled([
      invokeHost<AppConfig>('list_applications'),
      refreshClipboard(),
      refreshSnippets(),
      invokeHost<HubState['shortcuts']>('get_shortcuts'),
      refreshTranslationSettings(),
      invokeHost<UiState>('ui_state')
    ])

    const [appsRes, clipRes, snippetRes, shortcutsRes, transRes, uiRes] = settled

    if (appsRes.status === 'fulfilled') {
      applyApps(appsRes.value)
    } else {
      recordError(appsRes.reason)
    }
    if (clipRes.status === 'rejected') recordError(clipRes.reason)
    if (snippetRes.status === 'rejected') recordError(snippetRes.reason)
    if (shortcutsRes.status === 'fulfilled') {
      const shortcuts = { ...shortcutsRes.value, ocr: shortcutsRes.value.ocr ?? 'Ctrl+Shift+O' }
      setState((prev) => ({
        shortcuts,
        settings: { ...prev.settings, clipboardHotkey: shortcuts.clipboard }
      }))
    } else {
      recordError(shortcutsRes.reason)
    }
    if (transRes.status === 'rejected') recordError(transRes.reason)
    if (uiRes.status === 'fulfilled') {
      applyUiState(uiRes.value)
      const migration = migrateLegacyCustomThemeIfNeeded(normalizeThemeMode(uiRes.value.theme))
      if (migration.shouldSwitchToCustom) {
        setTheme('custom')
      }
    } else {
      recordError(uiRes.reason)
    }

    void loadTranslationHistory()
    setState({ ready: true, loadError: errors[0] ?? '' })
    syncDomAttributes()
  })().finally(() => {
    bootstrapPromise = null
  })

  return bootstrapPromise
}

/* ---------- UI 状态镜像与跨窗口同步 ---------- */

let lastSettingsRequest = 0
let pendingPageOps = 0
let latestPageReq = 0
let pendingThemeOps = 0
let latestThemeReq = 0
let pendingMotionOps = 0
let latestMotionReq = 0
let pendingKeepCapsuleOps = 0
let latestKeepCapsuleReq = 0
let pendingShapeOps = 0
let latestShapeReq = 0
let pendingNavLayoutOps = 0
let latestNavLayoutReq = 0
let pendingCategoryOps = 0
let latestCategoryReq = 0
let pendingAppearanceOps = 0

export function applyUiState(ui: UiState): void {
  const prev = getState()
  const pageBusy = pendingPageOps > 0
  const motionBusy = pendingMotionOps > 0
  const keepCapsuleBusy = pendingKeepCapsuleOps > 0
  const appearanceBusy = pendingAppearanceOps > 0
  const shapeBusy = pendingShapeOps > 0
  const navLayoutBusy = pendingNavLayoutOps > 0
  const categoryBusy = pendingCategoryOps > 0
  const themeBusy = pendingThemeOps > 0

  const nextShape: IslandShape = shapeBusy
    ? prev.ui.islandShape
    : normalizeIslandShape(ui.islandShape)
  const nextNavLayout: IslandNavLayout = navLayoutBusy
    ? prev.ui.islandNavLayout
    : normalizeIslandNavLayout(ui.islandNavLayout)
  const validPages: UiState['islandPage'][] = [
    'applications',
    'notifications',
    'clipboard',
    'translation',
    'files',
    'audio',
    'pack',
    'routing',
    'sticky',
    'expenses'
  ]
  const nextPage: UiState['islandPage'] = pageBusy
    ? prev.ui.islandPage
    : validPages.includes(ui.islandPage)
      ? ui.islandPage
      : 'applications'

  const keepMotion = prev.ui.islandAppearance?.motion
  const keepCapsule = prev.ui.islandAppearance?.keepCapsuleVisible ?? false
  const keepShowAppNames = prev.ui.islandAppearance?.showAppNames !== false
  const keepHideFromCapture = Boolean(prev.ui.islandAppearance?.hideFromCapture)
  const fallbackAppearance = defaultIslandAppearance()
  const baseAppearance: IslandAppearance = ui.islandAppearance
    ? {
        ...fallbackAppearance,
        ...ui.islandAppearance,
        keepCapsuleVisible: keepCapsuleBusy
          ? Boolean(keepCapsule)
          : Boolean(ui.islandAppearance.keepCapsuleVisible),
        showAppNames: appearanceBusy ? keepShowAppNames : ui.islandAppearance.showAppNames !== false,
        hideFromCapture: appearanceBusy ? keepHideFromCapture : Boolean(ui.islandAppearance.hideFromCapture),
        particleEffects: ui.islandAppearance.particleEffects === true,
        startupSplash: ui.islandAppearance.startupSplash !== false,
        showWeather: ui.islandAppearance.showWeather !== false,
        showClock: ui.islandAppearance.showClock !== false,
        weatherCity: typeof ui.islandAppearance.weatherCity === 'string' ? ui.islandAppearance.weatherCity.trim() : '',
        weatherLat:
          typeof ui.islandAppearance.weatherLat === 'number' && Number.isFinite(ui.islandAppearance.weatherLat)
            ? ui.islandAppearance.weatherLat
            : null,
        weatherLon:
          typeof ui.islandAppearance.weatherLon === 'number' && Number.isFinite(ui.islandAppearance.weatherLon)
            ? ui.islandAppearance.weatherLon
            : null,
        showOrcaAccounts: ui.islandAppearance.showOrcaAccounts !== false,
        orcaTrackedAccountIds: Array.isArray(ui.islandAppearance.orcaTrackedAccountIds)
          ? ui.islandAppearance.orcaTrackedAccountIds
              .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
              .slice(0, 2)
          : [],
        motion:
          motionBusy && keepMotion
            ? keepMotion
            : isMotionMode(ui.islandAppearance.motion)
              ? ui.islandAppearance.motion
              : 'glide'
      }
    : {
        ...fallbackAppearance,
        motion: motionBusy && keepMotion ? keepMotion : fallbackAppearance.motion,
        keepCapsuleVisible: keepCapsuleBusy ? Boolean(keepCapsule) : fallbackAppearance.keepCapsuleVisible,
        showAppNames: appearanceBusy ? keepShowAppNames : fallbackAppearance.showAppNames,
        hideFromCapture: appearanceBusy ? keepHideFromCapture : fallbackAppearance.hideFromCapture
      }

  const validPanels = [
    'notifications',
    'clipboard',
    'translation',
    'files',
    'audio',
    'pack',
    'routing',
    'sticky',
    'expenses',
    'category',
    'overflow'
  ]
  const nextPanel: PanelName = pageBusy
    ? prev.ui.panel
    : ui.panel && validPanels.includes(ui.panel)
      ? (ui.panel as PanelName)
      : null

  let nextSettingsSection = prev.ui.settingsSection
  if (ui.settingsOpen && ui.settingsRequest && ui.settingsRequest[0] > lastSettingsRequest) {
    lastSettingsRequest = ui.settingsRequest[0]
    nextSettingsSection = ui.settingsRequest[1]
  }

  setState({
    settings: {
      ...prev.settings,
      theme: themeBusy ? prev.settings.theme : normalizeThemeMode(ui.theme)
    },
    ui: {
      ...prev.ui,
      islandExpanded: ui.islandExpanded,
      islandAnchor: ui.islandAnchor,
      islandShape: nextShape,
      islandNavLayout: nextNavLayout,
      islandPage: nextPage,
      islandHoverMs: ui.islandHoverMs,
      islandLeaveMs: ui.islandLeaveMs,
      islandReducedMotion: ui.islandReducedMotion,
      islandAppearance: baseAppearance,
      mixerVisibility: ui.mixerVisibility,
      islandCaptureError: ui.islandCaptureError ?? null,
      translationPending: ui.translationPending ?? 0,
      fullscreenSuppressed: ui.fullscreenSuppressed,
      wechatEnabled: ui.wechatEnabled,
      wechatStatus: ui.wechatStatus,
      wechatAttention: ui.wechatAttention,
      wechatEvent: ui.wechatEvent,
      panel: nextPanel,
      enableSystemNotifications: ui.enableSystemNotifications !== false,
      agentCompletionNotify: ui.agentCompletionNotify !== false,
      agentQuestionNotify: ui.agentQuestionNotify !== false,
      soundPreferences: normalizeSoundPreferences(ui.soundPreferences),
      settingsOpen: ui.settingsOpen,
      settingsSection: nextSettingsSection,
      paused: ui.paused,
      activeCategoryId: categoryBusy ? prev.ui.activeCategoryId : ui.activeCategoryId
    }
  })
  syncDomAttributes()
}

export async function selectIslandPage(page: UiState['islandPage'], focus: boolean): Promise<void> {
  const prev = getState()
  const previousPage = prev.ui.islandPage
  const previousPanel = prev.ui.panel
  updateUi({ islandPage: page, panel: page === 'applications' ? null : page })
  const reqId = ++latestPageReq
  pendingPageOps++
  try {
    await invokeHost('select_island_page', { page, focus })
  } catch (error) {
    if (reqId === latestPageReq) {
      updateUi({ islandPage: previousPage, panel: previousPanel })
    }
    pushToast(String(error), 'error')
  } finally {
    pendingPageOps--
  }
}

export async function subscribeUiState(): Promise<() => void> {
  return onUiState(applyUiState)
}

export async function subscribeApplications(): Promise<() => void> {
  return onApplicationsChanged(applyApps)
}

export async function subscribeHostEvents(): Promise<() => void> {
  const handleGlobalNotice = windowLabel === 'bar'
  const settled = await Promise.allSettled([
    subscribeUiState(),
    subscribeApplications(),
    listenHost('clipboard-changed', () => {
      void refreshClipboard().catch(() => {
        if (handleGlobalNotice) pushToast('读取剪贴板历史失败', 'error')
      })
    }),
    listenHost<SnippetPayload>('snippets-changed', (payload) => applySnippets(payload)),
    listenHost<DiscoverySnapshot>('app-discovery-changed', (payload) => applyDiscovery(payload)),
    listenHost<HubState['shortcuts']>('shortcuts-changed', (payload) => applyShortcuts(payload)),
    listenHost<string>('clipboard-notice', (message) => {
      if (handleGlobalNotice) pushToast(message, 'error')
    }),
    listenHost('translation-settings-changed', () => {
      void refreshTranslationSettings().catch(() => {
        if (handleGlobalNotice) pushToast('读取模型设置失败', 'error')
      })
    })
  ])
  const offs = settled
    .filter((item): item is PromiseFulfilledResult<() => void> => item.status === 'fulfilled')
    .map((item) => item.value)
  return () => offs.forEach((off) => off())
}

/* ---------- 轻提示与胶囊回执 ---------- */

let toastSeq = 0
let receiptSeq = 0
let receiptTimer: number | undefined
const toastTimers = new Map<number, number>()

function setCapsuleReceipt(text: string, kind: ToastKind = 'info'): void {
  if (receiptTimer !== undefined) {
    window.clearTimeout(receiptTimer)
    receiptTimer = undefined
  }
  const receipt: CapsuleReceipt = { id: ++receiptSeq, text, kind }
  setState({ capsuleReceipt: receipt })
  const receiptDuration = kind === 'error' ? 2800 : 1600
  receiptTimer = window.setTimeout(() => {
    receiptTimer = undefined
    if (getState().capsuleReceipt?.id === receipt.id) {
      setState({ capsuleReceipt: null })
    }
  }, receiptDuration)
}

export function pushToast(text: string, kind: ToastKind = 'info'): void {
  const clean = text.trim()
  if (!clean) return
  setCapsuleReceipt(clean, kind)
  setState((prev) => {
    const next = [...prev.toasts]
    const dupIdx = next.findIndex((item) => item.text === clean && item.kind === kind)
    if (dupIdx >= 0) {
      const existing = next[dupIdx]!
      const prevTimer = toastTimers.get(existing.id)
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer)
        toastTimers.delete(existing.id)
      }
      next.splice(dupIdx, 1)
    }
    const toast: Toast = { id: ++toastSeq, text: clean, kind }
    next.push(toast)
    while (next.length > 2) {
      const dropped = next.shift()
      if (dropped) {
        const oldTimer = toastTimers.get(dropped.id)
        if (oldTimer !== undefined) {
          window.clearTimeout(oldTimer)
          toastTimers.delete(dropped.id)
        }
      }
    }
    const duration = kind === 'error' ? 4000 : 2600
    const timer = window.setTimeout(() => {
      toastTimers.delete(toast.id)
      setState((cur) => ({ toasts: cur.toasts.filter((t) => t.id !== toast.id) }))
    }, duration)
    toastTimers.set(toast.id, timer)
    return { toasts: next }
  })
}

/* ---------- 面板与窗口控制 ---------- */

export function togglePanel(panel: Exclude<PanelName, null>): void {
  const prev = getState().ui.panel
  const next = prev === panel ? null : panel
  updateUi({ panel: next })
  void requestPanel(panel)
    .then((snap) => {
      if (snap) applyUiState(snap)
    })
    .catch((error) => {
      updateUi({ panel: prev })
      pushToast(String(error), 'error')
    })
}

export function closePanel(): void {
  updateUi({ panel: null })
  void dismissPanel().catch((error) => pushToast(String(error), 'error'))
}

export function openSettings(section: SettingsSection = 'general'): void {
  updateUi({ settingsOpen: true, settingsSection: section })
  void requestSettings(section).catch((error) => pushToast(String(error), 'error'))
}

export function closeSettings(): void {
  updateUi({ settingsOpen: false })
  void dismissSettings().catch((error) => pushToast(String(error), 'error'))
}

export function openDetail(id: string): void {
  const prevFullId = fullDetailClipId
  fullDetailClipId = null
  if (prevFullId && prevFullId !== id) {
    setState((prev) => ({
      clips: prev.clips.map((c) => (c.id === prevFullId ? { ...c, imageUrl: undefined } : c))
    }))
  }
  updateUi({ detailId: id })
  const clip = getState().clips.find((item) => item.id === id)
  if (clip?.kind === 'image') {
    fullDetailClipId = id
    void invokeHost<string>('read_clipboard_thumbnail', { id, full: true })
      .then((url) => {
        if (fullDetailClipId !== id) return
        touchClipThumbLru(id)
        setState((prev) => ({
          clips: prev.clips.map((c) => (c.id === id ? { ...c, imageUrl: url, imageMissing: false } : c))
        }))
      })
      .catch(() => {
        if (fullDetailClipId !== id) return
        setState((prev) => ({
          clips: prev.clips.map((c) => (c.id === id ? { ...c, imageMissing: true, imageUrl: undefined } : c))
        }))
      })
  }
}

export function closeDetail(): void {
  const prevFullId = fullDetailClipId
  fullDetailClipId = null
  if (prevFullId) {
    const idx = clipThumbLru.indexOf(prevFullId)
    if (idx >= 0) clipThumbLru.splice(idx, 1)
    setState((prev) => ({
      ui: { ...prev.ui, detailId: null },
      clips: prev.clips.map((c) => (c.id === prevFullId ? { ...c, imageUrl: undefined } : c))
    }))
    return
  }
  updateUi({ detailId: null })
}

export function setQuery(value: string): void {
  updateUi({ query: value, activeIndex: 0 })
}

export function setGroup(group: string): void {
  updateUi({ group, activeIndex: 0 })
}

export function setCategory(id: string): void {
  const prev = getState().ui.activeCategoryId
  updateUi({ activeCategoryId: id })
  const reqId = ++latestCategoryReq
  pendingCategoryOps++
  void requestCategory(id)
    .catch((error) => {
      if (reqId === latestCategoryReq) updateUi({ activeCategoryId: prev })
      pushToast(String(error), 'error')
    })
    .finally(() => {
      pendingCategoryOps--
    })
}

export function moveActive(delta: number): void {
  const list = selectFilteredClips(getState())
  if (!list.length) return
  const cur = getState().ui.activeIndex
  const next = (cur + delta + list.length) % list.length
  updateUi({ activeIndex: next })
}

/* ---------- 应用管理 ---------- */

export async function launchApp(app: HubApp): Promise<boolean> {
  try {
    const result = await invokeHost<{ launched: boolean; reason: string }>('open_application', {
      id: app.id
    })
    if (!result.launched) {
      pushToast(result.reason || `无法启动 ${app.name}`, 'error')
      return false
    }
    pushToast(`已启动 ${app.name}`, 'success')
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export function reorderApps(fromId: string, toId: string): void {
  const visibleIds = getState().apps.map((a) => a.id)
  void reorderVisibleApps(visibleIds, fromId, toId)
}

export function moveApp(index: number, delta: number): void {
  const apps = getState().apps
  const target = index + delta
  if (index < 0 || target < 0 || index >= apps.length || target >= apps.length) return
  const from = apps[index]
  const to = apps[target]
  if (from && to) reorderApps(from.id, to.id)
}

export async function toggleAppHidden(id: string): Promise<boolean> {
  const app = getState().apps.find((a) => a.id === id)
  if (!app) return false
  return updateApp(id, { hidden: !app.hidden })
}

export async function setAppCategory(id: string, categoryId: string): Promise<boolean> {
  const app = getState().apps.find((a) => a.id === id)
  if (!app) return false
  try {
    const config = await invokeHost<AppConfig>('save_application', {
      application: { ...app, categoryId }
    })
    applyApps(config)
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function reorderVisibleApps(
  visibleIds: string[],
  fromId: string,
  toId: string
): Promise<boolean> {
  const allApps = [...getState().apps]
  const nextIds = computeReorderedAppIds(
    allApps.map((a) => a.id),
    visibleIds,
    fromId,
    toId
  )
  if (!nextIds) return false
  const byId = new Map(allApps.map((a) => [a.id, a]))
  const next = nextIds.map((id) => byId.get(id)!).filter(Boolean)
  setState({ apps: next })
  try {
    applyApps(await invokeHost<AppConfig>('reorder_applications', { ids: next.map((a) => a.id) }))
    return true
  } catch (error) {
    setState({ apps: allApps })
    pushToast(String(error), 'error')
    return false
  }
}

export async function reorderAppsByAnchor(
  visibleIds: string[],
  fromId: string,
  toId: string
): Promise<boolean> {
  return reorderVisibleApps(visibleIds, fromId, toId)
}

export async function addAppFromPicker(
  kind: 'file' | 'folder' = 'file',
  categoryId?: string
): Promise<AddAppOutcome> {
  const picked = await pickApplicationTarget(kind)
  if (!picked) return { ok: false, reason: 'cancelled' }
  return addAppByTarget(picked, undefined, categoryId)
}

export async function addAppByTarget(
  target: string,
  customName?: string,
  categoryId?: string
): Promise<AddAppOutcome> {
  const cleanTarget = target.trim()
  if (!cleanTarget) return { ok: false, reason: '目标路径不能为空' }
  const info = await describeTarget(cleanTarget)
  const name = (customName?.trim() || info?.suggestedName || cleanTarget).trim()
  const chosenCat =
    categoryId ||
    (getState().ui.activeCategoryId !== 'all'
      ? getState().ui.activeCategoryId
      : (getState().categories[0]?.id ?? 'default'))
  const app: HubApp = {
    id: `app-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    target: cleanTarget,
    categoryId: chosenCat,
    color: '#3b82f6',
    initials: name.slice(0, 2).toUpperCase(),
    hidden: false,
    broken: info ? !info.exists : false
  }
  try {
    const config = await invokeHost<AppConfig>('save_application', { application: app })
    applyApps(config)
    pushToast(`已添加 ${name}`, 'success')
    return { ok: true, app }
  } catch (error) {
    const reason = String(error)
    pushToast(reason, 'error')
    return { ok: false, reason }
  }
}

export async function updateApp(id: string, patch: Partial<HubApp>): Promise<boolean> {
  const existing = getState().apps.find((a) => a.id === id)
  if (!existing) return false
  const updated: HubApp = { ...existing, ...patch }
  if (patch.target && patch.target !== existing.target) {
    dropIcon(existing.target)
  }
  try {
    const config = await invokeHost<AppConfig>('save_application', { application: updated })
    applyApps(config)
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function deleteApp(id: string): Promise<boolean> {
  try {
    const config = await invokeHost<AppConfig>('remove_application', { id })
    applyApps(config)
    pushToast('已移除应用', 'success')
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function importSelectedSystemApps(categoryId: string, targets: string[]): Promise<ImportShortcutsResult | null> {
  try {
    const result = await invokeHost<ImportShortcutsResult>('import_system_apps', { categoryId, targets })
    applyApps(result.config)
    pushToast(`已导入 ${result.added} 个应用`, 'success')
    return result
  } catch (error) {
    pushToast(String(error), 'error')
    return null
  }
}

export async function importShortcuts(categoryId?: string): Promise<void> {
  try {
    const result = await importDesktopShortcuts(categoryId)
    applyApps(result.config)
    pushToast(`已导入 ${result.added} 个桌面快捷方式（跳过 ${result.skipped} 个）`, 'success')
  } catch (error) {
    pushToast(String(error), 'error')
  }
}

/* ---------- 剪贴板 ---------- */

export async function copyClip(clip: ClipItem, formattedText?: string): Promise<void> {
  try {
    await invokeHost('copy_clipboard_entry', { id: clip.id, formattedText })
    pushToast('已复制到剪贴板', 'success')
  } catch (error) {
    pushToast(String(error), 'error')
  }
}

async function runClipCommand(command: string, args?: Record<string, unknown>, okMsg?: string): Promise<boolean> {
  try {
    await invokeHost(command, args)
    await refreshClipboard()
    if (okMsg) pushToast(okMsg, 'success')
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function editClip(clip: ClipItem, favorite: boolean, note: string): Promise<boolean> {
  return runClipCommand('edit_clipboard_entry', { id: clip.id, favorite, note })
}

export async function deleteSelectedClips(ids: string[], expectedFavorites: number): Promise<boolean> {
  return runClipCommand('delete_clipboard_entries', { ids, expectedFavorites }, `已删除 ${ids.length} 条记录`)
}

export async function setCaptureImages(enabled: boolean): Promise<boolean> {
  return runClipCommand('set_clipboard_capture_images', { enabled })
}

export async function saveClipHistoryLimit(limit: number, expectedRemoved: number): Promise<boolean> {
  return runClipCommand('set_clipboard_history_limit', { limit, expectedRemoved }, '已更新历史上限')
}

export async function deleteClip(clip: ClipItem): Promise<void> {
  try {
    await invokeHost('delete_clipboard_entry', { id: clip.id })
    setState((prev) => ({
      clips: prev.clips.filter((item) => item.id !== clip.id),
      ui: prev.ui.detailId === clip.id ? { ...prev.ui, detailId: null } : prev.ui
    }))
    pushToast('已删除记录', 'success')
  } catch (error) {
    pushToast(String(error), 'error')
  }
}

export async function clearClips(): Promise<void> {
  try {
    await invokeHost('clear_clipboard_entries')
    await refreshClipboard()
    updateUi({ detailId: null })
    pushToast('已清空剪贴板历史', 'success')
  } catch (error) {
    pushToast(String(error), 'error')
  }
}

export async function setPaused(paused: boolean): Promise<void> {
  try {
    const next = await invokeHost<UiState>('set_clipboard_paused', { paused })
    applyUiState(next)
    setState((prev) => ({ settings: { ...prev.settings, recordClipboard: !paused } }))
    pushToast(paused ? '已暂停记录剪贴板' : '已恢复记录剪贴板', 'info')
  } catch (error) {
    pushToast(String(error), 'error')
  }
}

export async function createClipGroup(group: string): Promise<boolean> {
  try {
    await invokeHost('create_clipboard_group', { group })
    await refreshClipboard()
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function removeClipGroup(group: string): Promise<void> {
  try {
    await invokeHost('remove_clipboard_group', { group })
    await refreshClipboard()
  } catch (error) {
    pushToast(String(error), 'error')
  }
}

export async function assignClipGroup(id: string, group: string): Promise<void> {
  try {
    await invokeHost('assign_clipboard_group', { id, group })
    await refreshClipboard()
  } catch (error) {
    pushToast(String(error), 'error')
  }
}

/* ---------- 翻译与快问 ---------- */

const MAX_TRANSLATION_CHARS = 5000

export function openTranslation(source?: string, fromClipboard = false): void {
  if (source !== undefined) {
    const t = getState().translation
    updateTranslation({
      requestSeq: t.requestSeq + 1,
      source: source.slice(0, MAX_TRANSLATION_CHARS),
      filledFromClip: fromClipboard,
      mode: 'translate',
      status: 'idle',
      result: null,
      error: ''
    })
  }
  void selectIslandPage('translation', true)
}

export function setTranslationMode(mode: TranslationMode): void {
  updateTranslation({ mode })
}

export function setTranslationSource(value: string): void {
  updateTranslation({ source: value.slice(0, MAX_TRANSLATION_CHARS), filledFromClip: false })
}

export function setAskInput(value: string): void {
  updateTranslation({ askInput: value.slice(0, MAX_TRANSLATION_CHARS) })
}

export function clearAskConversation(): void {
  const t = getState().translation
  updateTranslation({
    askRequestSeq: t.askRequestSeq + 1,
    askHistory: [],
    askError: '',
    askStatus: 'idle',
    activeAskHistoryId: null
  })
}

async function persistTranslationHistoryEntry(entry: TranslationHistoryItem): Promise<void> {
  try {
    const list = await invokeHost<TranslationHistoryItem[]>('save_translation_history_entry', { entry })
    if (Array.isArray(list)) {
      updateTranslation({ history: sortAndCapTranslationHistory(list, entry.id), historyLoaded: true })
    }
  } catch {
    // 静默忽略历史落盘失败，避免打断当前结果阅读
  }
}

export async function loadTranslationHistory(force = false): Promise<void> {
  if (!force && getState().translation.historyLoaded) return
  try {
    const list = await invokeHost<TranslationHistoryItem[]>('get_translation_history')
    updateTranslation({
      history: Array.isArray(list) ? sortAndCapTranslationHistory(list) : [],
      historyLoaded: true
    })
  } catch {
    updateTranslation({ historyLoaded: true })
  }
}

export function openHistoryItem(item: TranslationHistoryItem): void {
  const t = getState().translation
  if (item.mode === 'translate') {
    updateTranslation({
      requestSeq: t.requestSeq + 1,
      mode: 'translate',
      source: item.sourceText,
      direction: item.direction ?? 'auto',
      status: 'done',
      error: '',
      result: {
        text: item.resultText,
        provider: '',
        model: item.model ?? '',
        direction: item.direction ?? 'auto',
        mode: 'translate',
        elapsedMs: 0
      }
    })
  } else {
    const pairs: HubState['translation']['askHistory'] = []
    for (let i = 0; i < item.messages.length; i += 2) {
      const u = item.messages[i]
      const a = item.messages[i + 1]
      if (u && a) {
        pairs.push({
          id: `${item.id}-${i}`,
          question: u.content,
          answer: a.content,
          provider: '',
          model: item.model ?? '',
          elapsedMs: 0,
          createdAt: a.createdAt
        })
      }
    }
    updateTranslation({
      askRequestSeq: t.askRequestSeq + 1,
      mode: 'ask',
      askHistory: pairs,
      activeAskHistoryId: item.id,
      askStatus: 'done',
      askError: ''
    })
  }
}

export function continueAskFromTranslation(item: TranslationHistoryItem): void {
  const t = getState().translation
  const now = Date.now()
  updateTranslation({
    askRequestSeq: t.askRequestSeq + 1,
    mode: 'ask',
    activeAskHistoryId: null,
    askHistory: [
      {
        id: `seed-${now}`,
        question: `原文：${item.sourceText}`,
        answer: item.resultText,
        provider: '',
        model: item.model ?? '',
        elapsedMs: 0,
        createdAt: now
      }
    ],
    askError: '',
    askStatus: 'idle'
  })
}

export async function deleteTranslationHistoryItem(id: string): Promise<boolean> {
  try {
    const list = await invokeHost<TranslationHistoryItem[]>('delete_translation_history_entry', { id })
    updateTranslation((t) => ({
      history: Array.isArray(list) ? list : t.history.filter((x) => x.id !== id),
      activeAskHistoryId: t.activeAskHistoryId === id ? null : t.activeAskHistoryId
    }))
    pushToast('已删除该条记录', 'info')
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function clearTranslationHistory(): Promise<boolean> {
  try {
    await invokeHost('clear_translation_history')
    updateTranslation({ history: [], activeAskHistoryId: null })
    pushToast('已清空翻译与快问历史', 'success')
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export function setTranslationDirection(direction: TranslateDirection): void {
  updateTranslation({ direction })
}

export async function submitTranslation(): Promise<void> {
  const t = getState().translation
  const text = t.source.trim().slice(0, MAX_TRANSLATION_CHARS)
  if (!text) return
  const seq = t.requestSeq + 1
  // 后端按窗口取消前一笔在途请求，交叉发起时同步失效并复位快问 loading 态，避免永久卡死。
  updateTranslation({
    status: 'loading',
    error: '',
    requestSeq: seq,
    ...(t.askStatus === 'loading' ? { askRequestSeq: t.askRequestSeq + 1, askStatus: 'idle' } : {})
  })
  try {
    const result = await invokeHost<TranslationResult>('translate_text', {
      text,
      direction: t.direction,
      mode: 'translate'
    })
    if (getState().translation.requestSeq !== seq) return
    updateTranslation({ status: 'done', result, error: '' })
    const now = Date.now()
    void persistTranslationHistoryEntry({
      id: `tr-${now}-${Math.random().toString(36).slice(2, 6)}`,
      mode: 'translate',
      title: deriveTranslationHistoryTitle(text),
      sourceText: text,
      resultText: result.text,
      direction: result.direction,
      model: result.model,
      messages: [],
      createdAt: now,
      updatedAt: now
    })
  } catch (error) {
    if (getState().translation.requestSeq !== seq) return
    updateTranslation({ status: 'error', error: String(error) })
  }
}

export async function submitQuickAsk(overrideQuestion?: string): Promise<void> {
  const t = getState().translation
  const question = (overrideQuestion ?? t.askInput).trim().slice(0, MAX_TRANSLATION_CHARS)
  if (!question) return
  const seq = t.askRequestSeq + 1
  const historyTurns: QuickAskTurn[] = t.askHistory.flatMap((turn) => [
    { role: 'user' as const, content: turn.question },
    { role: 'assistant' as const, content: turn.answer }
  ])
  updateTranslation({
    askStatus: 'loading',
    askError: '',
    askRequestSeq: seq,
    askInput: overrideQuestion ? t.askInput : '',
    ...(t.status === 'loading' ? { requestSeq: t.requestSeq + 1, status: 'idle' } : {})
  })
  try {
    const result = await invokeHost<TranslationResult>('translate_text', {
      text: question,
      direction: 'auto',
      mode: 'ask',
      history: historyTurns
    })
    if (getState().translation.askRequestSeq !== seq) return
    const now = Date.now()
    const nextHistory = [
      ...getState().translation.askHistory,
      {
        id: `ask-${now}`,
        question,
        answer: result.text,
        provider: result.provider,
        model: result.model,
        elapsedMs: result.elapsedMs,
        createdAt: now
      }
    ]
    const historyId = getState().translation.activeAskHistoryId ?? `ask-thread-${now}`
    updateTranslation({
      askStatus: 'done',
      askHistory: nextHistory,
      activeAskHistoryId: historyId,
      askError: ''
    })
    const messages: AskHistoryMessage[] = nextHistory.flatMap((turn) => [
      { role: 'user', content: turn.question, createdAt: turn.createdAt ?? now },
      { role: 'assistant', content: turn.answer, createdAt: turn.createdAt ?? now }
    ])
    void persistTranslationHistoryEntry({
      id: historyId,
      mode: 'ask',
      title: deriveTranslationHistoryTitle(nextHistory[0]?.question ?? question),
      sourceText: question,
      resultText: result.text,
      direction: 'auto',
      model: result.model,
      messages,
      createdAt: nextHistory[0]?.createdAt ?? now,
      updatedAt: now
    })
  } catch (error) {
    if (getState().translation.askRequestSeq !== seq) return
    updateTranslation({ askStatus: 'error', askError: String(error) })
  }
}

export async function copyTranslationText(text: string, successTip = '已复制'): Promise<void> {
  if (!text) return
  try {
    await invokeHost('copy_translation_result', { text })
    pushToast(successTip, 'success')
  } catch (error) {
    pushToast(String(error), 'error')
  }
}

export async function copyTranslation(): Promise<void> {
  const text = getState().translation.result?.text ?? ''
  if (!text) return
  await copyTranslationText(text, '已复制译文')
}

export function cancelTranslation(): void {
  const t = getState().translation
  const wasLoading = t.status === 'loading' || t.askStatus === 'loading'
  updateTranslation({
    requestSeq: t.requestSeq + 1,
    askRequestSeq: t.askRequestSeq + 1,
    status: t.status === 'loading' ? 'idle' : t.status,
    askStatus: t.askStatus === 'loading' ? 'idle' : t.askStatus
  })
  if (wasLoading) void invokeHost('cancel_translation').catch(() => {})
}

export async function saveTranslationSettings(
  settings: TranslationSettings = getState().translationSettings
): Promise<boolean> {
  try {
    const saved = await invokeHost<TranslationSettings>('save_translation_settings', {
      settings: { ...settings }
    })
    setState({ translationSettings: saved })
    setTranslationDirection(saved.direction)
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function saveTranslationSecret(
  secret: string,
  settings: TranslationSettings = getState().translationSettings
): Promise<boolean> {
  if (!(await saveTranslationSettings(settings))) return false
  try {
    await invokeHost('save_translation_secret', { secret })
    await refreshTranslationSettings()
    pushToast('密钥已保存', 'success')
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function deleteTranslationSecret(): Promise<void> {
  try {
    await invokeHost('delete_translation_secret')
    await refreshTranslationSettings()
    pushToast('密钥已删除', 'success')
  } catch (error) {
    pushToast(String(error), 'error')
  }
}

/* ---------- 主题、动效与灵动岛形态 ---------- */

export function setTheme(theme: HubSettings['theme']): void {
  const normalized = normalizeThemeMode(theme)
  const prevTheme = normalizeThemeMode(getState().settings.theme)
  setState((prev) => ({ settings: { ...prev.settings, theme: normalized } }))
  syncDomAttributes()
  const reqId = ++latestThemeReq
  pendingThemeOps++
  void requestTheme(normalized)
    .catch((error) => {
      if (reqId === latestThemeReq) {
        setState((prev) => ({ settings: { ...prev.settings, theme: prevTheme } }))
        syncDomAttributes()
        pushToast(String(error), 'error')
      }
    })
    .finally(() => {
      pendingThemeOps--
    })
}

export function setMotion(motion: MotionMode): void {
  const next = normalizeMotionMode(motion)
  const prev = getState().ui.islandAppearance.motion
  updateUi((u) => ({ islandAppearance: { ...u.islandAppearance, motion: next } }))
  syncDomAttributes()
  const reqId = ++latestMotionReq
  pendingMotionOps++
  void requestMotion(next)
    .catch((error) => {
      if (reqId === latestMotionReq) {
        updateUi((u) => ({ islandAppearance: { ...u.islandAppearance, motion: prev } }))
        syncDomAttributes()
      }
      pushToast(String(error), 'error')
    })
    .finally(() => {
      pendingMotionOps--
    })
}

export function setIslandShape(shape: IslandShape): void {
  const next = normalizeIslandShape(shape)
  const prev = getState().ui.islandShape
  updateUi({ islandShape: next })
  const reqId = ++latestShapeReq
  pendingShapeOps++
  void requestIslandShape(next)
    .catch((error) => {
      if (reqId === latestShapeReq) updateUi({ islandShape: prev })
      pushToast(String(error), 'error')
    })
    .finally(() => {
      pendingShapeOps--
    })
}

export function setIslandNavLayout(layout: IslandNavLayout): void {
  const next = normalizeIslandNavLayout(layout)
  const prev = getState().ui.islandNavLayout
  updateUi({ islandNavLayout: next })
  const reqId = ++latestNavLayoutReq
  pendingNavLayoutOps++
  void requestIslandNavLayout(next)
    .catch((error) => {
      if (reqId === latestNavLayoutReq) updateUi({ islandNavLayout: prev })
      pushToast(String(error), 'error')
    })
    .finally(() => {
      pendingNavLayoutOps--
    })
}

export async function setKeepCapsuleVisible(keepVisible: boolean): Promise<boolean> {
  const prev = getState().ui.islandAppearance.keepCapsuleVisible
  updateUi((u) => ({ islandAppearance: { ...u.islandAppearance, keepCapsuleVisible: keepVisible } }))
  const reqId = ++latestKeepCapsuleReq
  pendingKeepCapsuleOps++
  try {
    await requestKeepCapsuleVisible(keepVisible)
    return true
  } catch (error) {
    if (reqId === latestKeepCapsuleReq) {
      updateUi((u) => ({ islandAppearance: { ...u.islandAppearance, keepCapsuleVisible: prev } }))
    }
    pushToast(String(error), 'error')
    return false
  } finally {
    pendingKeepCapsuleOps--
  }
}

/* ---------- 常用短语（Snippets） ---------- */

const SNIPPET_VAR_RE = /\{\{\s*(date|time|datetime|clipboard)\s*\}\}/gi

export function hasSnippetVariables(template: string): boolean {
  SNIPPET_VAR_RE.lastIndex = 0
  return SNIPPET_VAR_RE.test(template)
}

export function renderSnippetPreview(template: string, clipboardText = ''): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const timeStr = `${pad(now.getHours())}:${pad(now.getMinutes())}`
  return template.replace(SNIPPET_VAR_RE, (_, token: string) => {
    switch (token.toLowerCase()) {
      case 'date':
        return dateStr
      case 'time':
        return timeStr
      case 'datetime':
        return `${dateStr} ${timeStr}`
      case 'clipboard':
        return clipboardText || '[剪贴板]'
      default:
        return ''
    }
  })
}

export function setClipboardView(view: 'history' | 'snippets'): void {
  updateUi({ clipboardView: view })
}

export function setSnippetQuery(value: string): void {
  updateUi({ snippetQuery: value, snippetActiveIndex: 0 })
}

export function setSnippetGroup(group: string): void {
  updateUi({ snippetGroup: group, snippetActiveIndex: 0 })
}

export function moveSnippetActive(delta: number): void {
  const list = selectFilteredSnippets(getState())
  if (!list.length) return
  const cur = getState().ui.snippetActiveIndex
  updateUi({ snippetActiveIndex: (cur + delta + list.length) % list.length })
}

export function isCredentialSnippet(
  item: Pick<SnippetItem, 'kind' | 'group'> | null | undefined
): boolean {
  if (!item) return false
  return item.kind === 'credential' || item.group === '账密'
}

export async function revealSnippetPassword(id: string): Promise<string> {
  return invokeHost<string>('reveal_snippet_password', { id })
}

export async function copySnippet(
  snippet: SnippetItem,
  raw = false,
  field?: SnippetCopyField
): Promise<boolean> {
  const credential = isCredentialSnippet(snippet)
  const targetField: SnippetCopyField | undefined = credential ? (field ?? 'account') : undefined
  try {
    await invokeHost('copy_snippet', { id: snippet.id, raw, field: targetField })
    if (credential) {
      pushToast(targetField === 'password' ? '已复制密码' : '已复制账号', 'success')
    } else {
      pushToast(`已复制「${snippet.title}」`, 'success')
    }
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function saveSnippet(draft: SnippetDraft): Promise<boolean> {
  try {
    const payload = await invokeHost<SnippetPayload>('save_snippet', {
      snippet: {
        id: draft.id ?? '',
        kind: draft.kind ?? (draft.group === '账密' ? 'credential' : 'text'),
        title: draft.title.trim(),
        content: draft.content,
        account: draft.account?.trim() ?? '',
        password: draft.password,
        group: draft.group.trim() || '未分组',
        pinned: Boolean(draft.pinned)
      }
    })
    applySnippets(payload)
    pushToast('已保存常用短语', 'success')
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function deleteSnippet(id: string): Promise<boolean> {
  try {
    const payload = await invokeHost<SnippetPayload>('delete_snippet', { id })
    applySnippets(payload)
    pushToast('已删除短语', 'success')
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function saveClipAsSnippet(clip: ClipItem): Promise<boolean> {
  try {
    const payload = await invokeHost<SnippetPayload>('save_clip_as_snippet', { clipId: clip.id })
    applySnippets(payload)
    pushToast('已存入常用短语', 'success')
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function reorderVisibleSnippets(
  visibleIds: string[],
  fromId: string,
  toId: string
): Promise<boolean> {
  const all = [...getState().snippets]
  const nextIds = computeReorderedAppIds(
    all.map((s) => s.id),
    visibleIds,
    fromId,
    toId
  )
  if (!nextIds) return false
  const byId = new Map(all.map((s) => [s.id, s]))
  const next = nextIds.map((id) => byId.get(id)!).filter(Boolean)
  setState({ snippets: next })
  try {
    const payload = await invokeHost<SnippetPayload>('reorder_snippets', {
      ids: next.map((item) => item.id)
    })
    applySnippets(payload)
    return true
  } catch (error) {
    setState({ snippets: all })
    pushToast(String(error), 'error')
    return false
  }
}

export async function createSnippetGroup(group: string): Promise<boolean> {
  const trimmed = group.trim()
  if (!trimmed) return false
  try {
    const payload = await invokeHost<SnippetPayload>('create_snippet_group', { group: trimmed })
    applySnippets(payload)
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function removeSnippetGroup(group: string): Promise<boolean> {
  try {
    const payload = await invokeHost<SnippetPayload>('remove_snippet_group', { group })
    applySnippets(payload)
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

/* ---------- 快捷键、分类、应用发现与巡检 ---------- */

export function applyShortcuts(payload: HubState['shortcuts']): void {
  const next = { ...payload, ocr: payload.ocr ?? 'Ctrl+Shift+O' }
  setState((prev) => ({
    shortcuts: next,
    settings: { ...prev.settings, clipboardHotkey: next.clipboard }
  }))
}

export async function saveShortcuts(
  settings: HubState['shortcuts'] = getState().shortcuts
): Promise<boolean> {
  try {
    const saved = await invokeHost<HubState['shortcuts']>('save_shortcuts', {
      settings: { ...settings }
    })
    applyShortcuts(saved)
    pushToast('快捷键已保存', 'success')
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function saveAppCategory(id: string, name: string | null): Promise<boolean> {
  try {
    applyApps(await invokeHost<AppConfig>('save_application_category', { id, name }))
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function refreshDiscoveredApps(): Promise<void> {
  try {
    const snap = await invokeHost<DiscoverySnapshot>('list_discovered_apps')
    applyDiscovery(snap)
  } catch {
    // 静默忽略后台刷新失败
  }
}

export async function scanDiscoveredApps(force = false): Promise<DiscoverySnapshot | null> {
  setState((prev) => ({ discovery: { ...prev.discovery, scanning: true } }))
  try {
    const snap = await invokeHost<DiscoverySnapshot>('scan_discovered_apps', { force })
    applyDiscovery(snap)
    return snap
  } catch (error) {
    pushToast(String(error), 'error')
    return null
  } finally {
    setState((prev) => ({ discovery: { ...prev.discovery, scanning: false } }))
  }
}

export async function acceptDiscoveredApp(
  target: string,
  name: string,
  categoryId = 'all'
): Promise<boolean> {
  try {
    const res = await invokeHost<{ config: AppConfig; discovery: DiscoverySnapshot }>(
      'accept_discovered_app',
      {
        target,
        name: name.trim() || target,
        categoryId: categoryId?.trim() || 'all'
      }
    )
    applyApps(res.config)
    applyDiscovery(res.discovery)
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function dismissDiscoveredApp(target: string): Promise<boolean> {
  try {
    const snap = await invokeHost<DiscoverySnapshot>('dismiss_discovered_app', { target })
    applyDiscovery(snap)
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function dismissAllDiscoveredApps(): Promise<boolean> {
  try {
    const snap = await invokeHost<DiscoverySnapshot>('dismiss_all_discovered_apps')
    applyDiscovery(snap)
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function restoreDismissedApp(target: string): Promise<boolean> {
  try {
    const snap = await invokeHost<DiscoverySnapshot>('restore_dismissed_app', { target })
    applyDiscovery(snap)
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export async function auditApplications(): Promise<void> {
  try {
    const next = await invokeHost<AppConfig>('audit_applications')
    applyApps(next)
  } catch (error) {
    pushToast(String(error), 'error')
  }
}

export async function removeBrokenApplications(): Promise<number> {
  try {
    const res = await invokeHost<{ removed: number; config: AppConfig }>('remove_broken_applications')
    applyApps(res.config)
    if (res.removed > 0) pushToast(`已清理 ${res.removed} 个失效应用`, 'success')
    return res.removed
  } catch (error) {
    pushToast(String(error), 'error')
    return 0
  }
}

/* ---------- OCR ---------- */

let ocrRequestSeq = 0

export function applyOcrResult(payload: OcrResultEvent): void {
  if (payload.source === 'screen') ++ocrRequestSeq
  updateOcr({
    open: true,
    status: 'done',
    text: payload.text,
    lineCount: payload.lineCount,
    charCount: payload.charCount,
    language: payload.language,
    elapsedMs: payload.elapsedMs,
    source: payload.source,
    error: ''
  })
  updateUi({ islandExpanded: true })
}

export function applyOcrError(message: string, source: 'screen' | 'clipboard' = 'screen'): void {
  if (source === 'screen') ++ocrRequestSeq
  updateOcr({
    open: true,
    status: 'error',
    text: '',
    lineCount: 0,
    charCount: 0,
    language: '',
    elapsedMs: 0,
    source,
    error: message
  })
  updateUi({ islandExpanded: true })
}

export async function startScreenOcr(): Promise<void> {
  ++ocrRequestSeq
  try {
    await invokeHost('start_screen_ocr')
  } catch (error) {
    pushToast(String(error), 'error')
  }
}

export async function runClipboardOcr(id: string): Promise<void> {
  const seq = ++ocrRequestSeq
  updateOcr({ open: true, status: 'loading', source: 'clipboard', error: '' })
  updateUi({ islandExpanded: true })
  try {
    const payload = await invokeHost<OcrResultEvent>('ocr_clipboard_image', { id })
    if (seq !== ocrRequestSeq) return
    applyOcrResult(payload)
  } catch (error) {
    if (seq !== ocrRequestSeq) return
    applyOcrError(String(error), 'clipboard')
  }
}

export async function copyOcrText(text: string): Promise<boolean> {
  if (!text) return false
  try {
    await invokeHost('copy_ocr_text', { text })
    pushToast('已复制识别文字', 'success')
    return true
  } catch (error) {
    pushToast(String(error), 'error')
    return false
  }
}

export function openOcrPanel(): void {
  const o = getState().ocr
  if (o.status === 'idle' && !o.text.trim()) return
  updateOcr({ open: true })
  updateUi({ islandExpanded: true })
}

export function closeOcrPanel(clear = false): void {
  if (clear) {
    ++ocrRequestSeq
    updateOcr({
      open: false,
      status: 'idle',
      text: '',
      lineCount: 0,
      charCount: 0,
      language: '',
      elapsedMs: 0,
      error: ''
    })
  } else {
    updateOcr({ open: false })
  }
}

export function clearOcrResult(): void {
  closeOcrPanel(true)
}

export function sendOcrToTranslation(text: string): void {
  closeOcrPanel(false)
  updateUi({ islandPage: 'translation', islandExpanded: true })
  openTranslation(text, false)
}

/* ---------- Orca 账号追踪与灵动岛外观串行局部写盘 ---------- */

export async function setEnableSystemNotifications(enabled: boolean): Promise<boolean> {
  const prev = getState().ui.enableSystemNotifications
  updateUi({ enableSystemNotifications: enabled })
  try {
    const updated = await requestEnableSystemNotifications(enabled)
    applyUiState(updated)
    return true
  } catch (error) {
    updateUi({ enableSystemNotifications: prev })
    pushToast(String(error), 'error')
    return false
  }
}

export async function setAgentNotifyPrefs(prefs: {
  completionNotify?: boolean
  questionNotify?: boolean
}): Promise<boolean> {
  const prev = getState().ui
  updateUi({
    ...(prefs.completionNotify !== undefined ? { agentCompletionNotify: prefs.completionNotify } : {}),
    ...(prefs.questionNotify !== undefined ? { agentQuestionNotify: prefs.questionNotify } : {})
  })
  try {
    const updated = await requestAgentNotifyPrefs(prefs)
    applyUiState(updated)
    return true
  } catch (error) {
    updateUi({
      agentCompletionNotify: prev.agentCompletionNotify,
      agentQuestionNotify: prev.agentQuestionNotify
    })
    pushToast(String(error), 'error')
    return false
  }
}

/** 乐观更新并持久化声音与多事件提示音偏好（跨窗同步）。 */
export async function setSoundPreferences(patch: Partial<SoundPreferences>): Promise<boolean> {
  const prev = getState().ui.soundPreferences
  const next = normalizeSoundPreferences({ ...prev, ...patch })
  updateUi({ soundPreferences: next })
  try {
    const updated = await requestSetSoundPreferences(next)
    applyUiState(updated)
    return true
  } catch (error) {
    updateUi({ soundPreferences: prev })
    pushToast(String(error), 'error')
    return false
  }
}

export async function setOrcaTrackedAccounts(
  accountIds: string[],
  showOrcaAccounts?: boolean
): Promise<boolean> {
  const cleanIds = Array.from(new Set(accountIds.map((id) => id.trim()).filter(Boolean))).slice(0, 2)
  const prevIds = [...(getState().ui.islandAppearance.orcaTrackedAccountIds ?? [])]
  const prevShow = getState().ui.islandAppearance.showOrcaAccounts !== false
  updateUi((u) => ({
    islandAppearance: {
      ...u.islandAppearance,
      orcaTrackedAccountIds: cleanIds,
      showOrcaAccounts: typeof showOrcaAccounts === 'boolean' ? showOrcaAccounts : u.islandAppearance.showOrcaAccounts
    }
  }))
  try {
    const next = await requestOrcaTrackedAccounts(cleanIds, showOrcaAccounts)
    if (next) applyUiState(next)
    return true
  } catch (error) {
    updateUi((u) => ({
      islandAppearance: {
        ...u.islandAppearance,
        orcaTrackedAccountIds: prevIds,
        showOrcaAccounts: prevShow
      }
    }))
    pushToast(`保存 Orca 关注账号失败：${String(error)}`, 'error')
    return false
  }
}

let appearancePatchQueue: Promise<void> = Promise.resolve()

export function saveIslandAppearancePatch(
  patch: Partial<IslandAppearance>,
  behavior?: {
    anchor?: string
    hoverMs?: number
    leaveMs?: number
    reducedMotion?: boolean
  }
): Promise<void> {
  const run = async (): Promise<void> => {
    const prevUi = getState().ui
    const prevAppearance = { ...defaultIslandAppearance(), ...prevUi.islandAppearance }
    const prevAnchor = prevUi.islandAnchor
    const prevHoverMs = prevUi.islandHoverMs
    const prevLeaveMs = prevUi.islandLeaveMs
    const prevReducedMotion = prevUi.islandReducedMotion

    const nextAppearance: IslandAppearance = {
      ...prevAppearance,
      ...patch,
      showAppNames: (patch.showAppNames ?? prevAppearance.showAppNames) !== false,
      orcaTrackedAccountIds: Array.isArray(patch.orcaTrackedAccountIds)
        ? [...patch.orcaTrackedAccountIds]
        : Array.isArray(prevAppearance.orcaTrackedAccountIds)
          ? [...prevAppearance.orcaTrackedAccountIds]
          : []
    }
    const nextAnchor = behavior?.anchor ?? prevAnchor
    const nextHoverMs = behavior?.hoverMs ?? prevHoverMs
    const nextLeaveMs = behavior?.leaveMs ?? prevLeaveMs
    const nextReducedMotion = behavior?.reducedMotion ?? prevReducedMotion

    updateUi({
      islandAppearance: nextAppearance,
      islandAnchor: nextAnchor,
      islandHoverMs: nextHoverMs,
      islandLeaveMs: nextLeaveMs,
      islandReducedMotion: nextReducedMotion
    })
    syncDomAttributes()

    pendingAppearanceOps++
    try {
      await invokeHost('save_island_appearance', {
        appearance: nextAppearance,
        anchor: nextAnchor,
        hoverMs: nextHoverMs,
        leaveMs: nextLeaveMs,
        reducedMotion: nextReducedMotion
      })
    } catch (error) {
      updateUi({
        islandAppearance: prevAppearance,
        islandAnchor: prevAnchor,
        islandHoverMs: prevHoverMs,
        islandLeaveMs: prevLeaveMs,
        islandReducedMotion: prevReducedMotion
      })
      syncDomAttributes()
      throw error
    } finally {
      pendingAppearanceOps = Math.max(0, pendingAppearanceOps - 1)
    }
  }

  const nextTask = appearancePatchQueue.then(run, run)
  appearancePatchQueue = nextTask.catch(() => {})
  return nextTask
}
