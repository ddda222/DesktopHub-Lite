<script setup lang="ts">
/**
 * DesktopHub Lite 设置中控台（第九轮破格重构）：
 * - 3 分组 · 6+1 均衡信息架构：
 *   核心驾驶舱（外观与仪态 / 通知与智能体 / 应用与快捷键）
 *   工具与数据（剪贴板与短语 / 模型与翻译 / 系统与数据）
 *   开发者（打包与联调，次级置底）
 * - 彻底取消空壳「调音台」Tab（显隐管理已下沉到灵动岛调音台右上角「管理显示项」抽屉）；
 * - 顶栏内置 `Ctrl+K` 静态设置索引搜索：输入「玻璃 / 避让 / 自启 / 隐私 / 快捷键 / 蓝晒 / Orca」一步直达高亮；
 * - 全面保留两行独立互斥主题选择器、全套既有功能与全部旧分区调用向后兼容。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { version as appVersion } from '../../../package.json'
import GsapPresence from '@/components/GsapPresence.vue'
import Icon from '@/components/Icon.vue'
import InlineToastBar from '@/components/InlineToastBar.vue'
import MotionSaveButton from '@/components/MotionSaveButton.vue'
import MotionSwitch from '@/components/MotionSwitch.vue'
import SegmentedControl, { type SegmentedOption } from '@/components/SegmentedControl.vue'
import ThemedSelect, { hasOpenThemedSelect } from '@/components/ThemedSelect.vue'
import { animateFlipFromState, Flip, gsap, vGsapPress } from '@/lib/gsapMotion'
import { activeMotionPreset, INSTANT_TRANSITION } from '@/lib/motionPresets'
import DesktopFeatures from './DesktopFeatures.vue'
import AppManagement from './AppManagement.vue'
import MailSettings from './MailSettings.vue'
import ApprovalSettings from './ApprovalSettings.vue'
import PackSettings from './PackSettings.vue'
import DataStorageSettings, { type QuickDataPrompt } from './DataStorageSettings.vue'
import ConfigBackup from './ConfigBackup.vue'
import OrcaWechatPanel from './OrcaWechatPanel.vue'
import SystemStartupUpdatePanel from './SystemStartupUpdatePanel.vue'
import SettingsDisclosure from './SettingsDisclosure.vue'
import ShortcutDeck, { findDuplicateShortcuts } from './ShortcutDeck.vue'
import {
  SETTINGS_NAV_GROUPS,
  SETTINGS_NAV_ITEMS,
  normalizeSettingsSection,
  searchSettingsIndex,
  type InstrumentZoneId,
  type SettingsSearchEntry,
  type WorkbenchSectionId
} from './settingsSearchIndex'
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
  setMotion,
  setTheme,
  auditApplications,
  refreshDiscoveredApps,
  scanDiscoveredApps,
  state,
} from '@/store'
import type { ThemeMode, TranslateDirection } from '@/lib/desktop/types'
import {
  BASE_THEME_MODES,
  STYLE_THEME_MODES,
  THEME_LABELS,
  THEME_META,
  resolveActiveRowTheme
} from '@/lib/themes'
import { MOTION_DESCRIPTIONS, MOTION_LABELS, MOTION_MODES, normalizeMotionMode, type MotionMode } from '@/lib/motions'
import { translationProviderPresets } from '@/lib/desktop/providers'
import { isDesktop } from '@/lib/desktop/desktop'
import { useWindowDrag } from '@/lib/useWindowDrag'

/**
 * standalone：桌面版里设置独占一个窗口，窗口本身就是「框」，
 * 不能再画一层半透明遮罩，否则桌面会被整块挡住。
 */
const props = withDefaults(defineProps<{ standalone?: boolean }>(), { standalone: false })
const windowEl = ref<HTMLElement | null>(null)
const desktopFeaturesRef = ref<InstanceType<typeof DesktopFeatures> | null>(null)
const orcaWechatRef = ref<InstanceType<typeof OrcaWechatPanel> | null>(null)
const shortcutDeckRef = ref<InstanceType<typeof ShortcutDeck> | null>(null)
const islandDraftPending = ref(false)
const appsDraftPending = ref(false)
const dataStorageRef = ref<InstanceType<typeof DataStorageSettings> | null>(null)
const dataStoragePrompt = ref<QuickDataPrompt | null>(null)
const dataStorageSummary = ref('')

/* ---------- 外观拆解台联动与折叠状态 ---------- */
const WELCOME_GUIDE_STORAGE_KEY = 'desktophub.welcomeGuideDismissed.v1'
function readWelcomeDismissed(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(WELCOME_GUIDE_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}
const welcomeGuideVisible = ref(!readWelcomeDismissed())
function dismissWelcomeGuide(): void {
  welcomeGuideVisible.value = false
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WELCOME_GUIDE_STORAGE_KEY, '1')
    }
  } catch {
    // 无本地存储环境静默忽略
  }
}

const activeInstrumentZone = ref<InstrumentZoneId>('surface')
const appearanceTuningOpen = ref(false)
const clipGroupsOpen = ref(false)
const snippetGroupsOpen = ref(false)
const systemStorageOpen = ref(false)
const systemBackupOpen = ref(false)
const customBaseUrlOpen = ref(false)

/** 从任意页面或数据提示条一键跳到数据迁移并自动展开目录抽屉。 */
function jumpToDataMigration(): void {
  pickSection('system')
  systemStorageOpen.value = true
  void nextTick(() => {
    void dataStorageRef.value?.triggerQuickMigration()
  })
}

const windowDrag = useWindowDrag(windowEl, {
  native: () => props.standalone && isDesktop,
  onError: error => pushToast(`无法拖动设置：${String(error)}`, 'error')
})

/** 当前归一化后的 6+1 分区 ID（完整兼容旧入口 'general' / 'mail' / 'approvals' / 'audio'）。 */
const activeSection = computed<WorkbenchSectionId>(() =>
  normalizeSettingsSection(state.ui.settingsSection)
)

/** 第一行：基础深浅色（跟随系统 / 浅色 / 深色）。 */
const baseThemeOptions: SegmentedOption<ThemeMode>[] = BASE_THEME_MODES.map(value => ({
  value,
  label: THEME_LABELS[value]
}))

/** 第二行：特色器物主题与独立液态玻璃材质主题。 */
const styleThemeOptions: SegmentedOption<ThemeMode>[] = STYLE_THEME_MODES.map(value => {
  const meta = THEME_META[value]
  return {
    value,
    label: meta.label,
    badge: meta.badge,
    tone: meta.isMaterial ? 'glass' : 'default',
    dividerBefore: meta.isMaterial
  }
})
const motionOptions: { value: MotionMode; label: string }[] = MOTION_MODES.map(value => ({ value, label: MOTION_LABELS[value] }))
const currentMotion = computed<MotionMode>(() =>
  normalizeMotionMode(state.ui.islandAppearance.motion)
)

const directionOptions: { value: TranslateDirection; label: string }[] = [
  { value: 'zh-en', label: '中 → 英' },
  { value: 'en-zh', label: '英 → 中' }
]

const overlayEl = ref<HTMLElement | null>(null)

const currentSectionLabel = computed(
  () => SETTINGS_NAV_ITEMS.find(item => item.id === activeSection.value)?.label ?? '设置'
)

function flushAllPendingSettings(notifyInvalid = false): void {
  if (desktopFeaturesRef.value?.rollbackInvalidDraft(notifyInvalid)) {
    // 校验非法的外观草稿已回滚为已生效值，不再阻塞其他操作
  } else {
    desktopFeaturesRef.value?.flushPendingSync()
  }
  orcaWechatRef.value?.flushPendingSync()
}

function handleCloseSettings(): void {
  shortcutDeckRef.value?.stopRecording()
  flushAllPendingSettings(false)
  closeSettings()
}

function pickSection(id: WorkbenchSectionId): void {
  const prev = activeSection.value
  if (prev !== id) {
    if (prev === 'apps') shortcutDeckRef.value?.stopRecording()
    if (prev === 'appearance') {
      if (!desktopFeaturesRef.value?.rollbackInvalidDraft(true)) {
        desktopFeaturesRef.value?.flushPendingSync()
      }
    } else if (prev === 'notifications') {
      orcaWechatRef.value?.flushPendingSync()
    }
  }
  state.ui.settingsSection = id
}

/* ---------- 顶部 Ctrl+K 静态设置索引搜索 ---------- */
const searchOpen = ref(false)
const searchQuery = ref('')
const searchCursor = ref(0)
const searchInputEl = ref<HTMLInputElement | null>(null)
const searchResults = computed(() => searchSettingsIndex(searchQuery.value, 8))
let highlightTimer: number | null = null
let skipNextScrollReset = false
let searchJumpSeq = 0

watch(searchQuery, () => {
  searchCursor.value = 0
})

function openSearchPalette(): void {
  searchOpen.value = true
  searchCursor.value = 0
  void nextTick(() => {
    searchInputEl.value?.focus()
    searchInputEl.value?.select()
  })
}

function closeSearchPalette(): void {
  searchOpen.value = false
  searchQuery.value = ''
  searchCursor.value = 0
}

function applySearchEntry(entry: SettingsSearchEntry): void {
  const switchingSection = entry.section !== activeSection.value
  if (entry.anchor && switchingSection) {
    skipNextScrollReset = true
  }
  pickSection(entry.section)
  if (entry.zone) {
    activeInstrumentZone.value = entry.zone
  }
  if (entry.disclosure === 'appearance-tuning') appearanceTuningOpen.value = true
  if (entry.disclosure === 'clipboard-groups') {
    clipGroupsOpen.value = true
    snippetGroupsOpen.value = true
  }
  if (entry.disclosure === 'system-storage') systemStorageOpen.value = true
  if (entry.disclosure === 'system-backup') systemBackupOpen.value = true
  closeSearchPalette()

  if (entry.anchor) {
    const seq = ++searchJumpSeq
    const anchorName = entry.anchor
    void nextTick().then(() => nextTick()).then(() => {
      if (seq !== searchJumpSeq) return
      const target = contentEl.value?.querySelector<HTMLElement>(`[data-setting-anchor="${anchorName}"]`)
      if (!target) return
      target.scrollIntoView({ behavior: state.ui.islandReducedMotion ? 'auto' : 'smooth', block: 'center' })
      target.classList.remove('is-search-hit')
      void target.offsetWidth
      target.classList.add('is-search-hit')
      if (highlightTimer !== null) window.clearTimeout(highlightTimer)
      highlightTimer = window.setTimeout(() => {
        target.classList.remove('is-search-hit')
        highlightTimer = null
      }, 1500)
    })
  }
}

function onSearchKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    if (searchResults.value.length) {
      searchCursor.value = (searchCursor.value + 1) % searchResults.value.length
    }
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    if (searchResults.value.length) {
      searchCursor.value = (searchCursor.value - 1 + searchResults.value.length) % searchResults.value.length
    }
  } else if (event.key === 'Enter') {
    event.preventDefault()
    const picked = searchResults.value[searchCursor.value] ?? searchResults.value[0]
    if (picked) applySearchEntry(picked)
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeSearchPalette()
  }
}

const disclosureTransition = computed(() =>
  state.ui.islandReducedMotion ? INSTANT_TRANSITION : activeMotionPreset.value.popTransition
)
const navWormTransition = computed(() =>
  state.ui.islandReducedMotion ? INSTANT_TRANSITION : activeMotionPreset.value.pill
)
const navEl = ref<HTMLElement | null>(null)
const clearBtnEl = ref<HTMLElement | null>(null)

const appsVisited = ref(activeSection.value === 'apps')
const notificationsVisited = ref(activeSection.value === 'notifications')
let sectionTl: gsap.core.Timeline | null = null
let wormTween: gsap.core.Timeline | null = null

watch(activeSection, (next, prev) => {
  const shouldResetScroll = !skipNextScrollReset
  skipNextScrollReset = false
  if (prev === 'apps' && next !== 'apps') {
    shortcutDeckRef.value?.stopRecording()
  }
  if (next === 'apps') appsVisited.value = true
  if (next === 'notifications') notificationsVisited.value = true
  if (wormTween) {
    wormTween.progress(1).kill()
    wormTween = null
  }
  const worm = navEl.value?.querySelector<HTMLElement>('.nav-worm')
  const flipState = worm && !state.ui.islandReducedMotion ? Flip.getState(worm) : null
  void nextTick(() => {
    const nextWorm = navEl.value?.querySelector<HTMLElement>('.nav-worm')
    if (flipState && nextWorm) {
      wormTween = animateFlipFromState(flipState, nextWorm, navWormTransition.value, { absolute: true })
    }
    if (shouldResetScroll) {
      contentEl.value?.scrollTo({ top: 0 })
    }
    if (prev && next !== prev && !state.ui.islandReducedMotion) {
      const panels = contentEl.value?.querySelectorAll<HTMLElement>(':scope > .panel')
      const activePanel = panels ? Array.from(panels).find(el => el.offsetParent !== null) : null
      if (activePanel) {
        if (sectionTl) {
          sectionTl.progress(1).kill()
          sectionTl = null
        }
        const preset = activeMotionPreset.value
        const offsetY = preset.mode === 'flicker' ? 0 : preset.mode === 'bounce' ? 10 : 6
        const tl = gsap.timeline({
          onComplete: () => { sectionTl = null }
        })
        tl.fromTo(
          activePanel,
          { opacity: 0, y: offsetY },
          { opacity: 1, y: 0, duration: Math.min(0.16, preset.paneTransition.duration), ease: preset.paneTransition.ease, clearProps: 'transform,opacity' }
        )
        sectionTl = tl
      }
    }
  })
}, { flush: 'pre' })

/* ---------- 应用与快捷键：隐藏应用单行摘要 ---------- */
const hiddenAppsCount = computed(() => state.apps.filter(app => Boolean(app.hidden)).length)

/* ---------- 剪贴板与短语 ---------- */
function togglePause(): void {
  void setPaused(!state.ui.paused)
}

function groupCount(group: string): number {
  return state.clips.filter(clip => clip.group === group).length
}

function removeGroup(group: string): void {
  if (group === '未分组') return
  void removeClipGroup(group)
}

const historyLimitDraft = ref<number | null>(null)
const historyLimitPrompt = ref<{ limit: number; removed: number } | null>(null)
const savingClipboardPreferences = ref(false)
const clipboardFeedback = ref('')
const proposedHistoryLimit = computed(() =>
  historyLimitDraft.value ?? state.clipboardPreferences.historyLimit ?? state.clipboardPreferences.defaultHistoryLimit
)
const ordinaryCount = computed(() => state.clips.filter(clip => !clip.favorite).length)

async function toggleCaptureImages(): Promise<void> {
  if (savingClipboardPreferences.value) return
  savingClipboardPreferences.value = true
  try { await setCaptureImages(!state.clipboardPreferences.captureImages) }
  finally { savingClipboardPreferences.value = false }
}

async function applyHistoryLimit(): Promise<void> {
  if (savingClipboardPreferences.value) return
  const limit = proposedHistoryLimit.value
  if (!Number.isInteger(limit) || limit < 10 || limit > 5000) return
  const removed = Math.max(0, ordinaryCount.value - limit)
  if (removed && (historyLimitPrompt.value?.limit !== limit || historyLimitPrompt.value?.removed !== removed)) {
    historyLimitPrompt.value = { limit, removed }
    return
  }
  savingClipboardPreferences.value = true
  try {
    if (await saveClipHistoryLimit(limit, removed)) {
      historyLimitDraft.value = null
      clipboardFeedback.value = isDesktop ? '数量上限已应用' : '数量上限已应用（网页模拟，未落盘）'
    } else clipboardFeedback.value = '应用失败，请查看错误提示后重试。'
  } finally {
    historyLimitPrompt.value = null
    savingClipboardPreferences.value = false
  }
}

const newGroup = ref('')
function addGroup(): void {
  if (!isDesktop) return
  if (newGroup.value.trim()) { void createClipGroup(newGroup.value); newGroup.value = '' }
}

const newSnippetGroup = ref('')
function snippetGroupCount(group: string): number {
  return state.snippets.filter(item => item.group === group).length
}
async function addSnippetGroup(): Promise<void> {
  if (!newSnippetGroup.value.trim()) return
  if (await createSnippetGroup(newSnippetGroup.value)) newSnippetGroup.value = ''
}
function onRemoveSnippetGroup(group: string): void {
  if (group === '未分组') return
  void removeSnippetGroup(group)
}

/** 清空需要二次确认，3 秒后自动回到初始文案 */
const confirmingClear = ref(false)
let clearTimer: number | null = null

function stopClearTimer(): void {
  if (clearTimer !== null) {
    window.clearTimeout(clearTimer)
    clearTimer = null
  }
}

function onClearClick(): void {
  if (!confirmingClear.value) {
    confirmingClear.value = true
    if (!state.ui.islandReducedMotion && clearBtnEl.value) {
      gsap.fromTo(clearBtnEl.value, { x: 0 }, { x: 6, duration: 0.36, ease: 'hubWiggleReject', clearProps: 'transform' })
    }
    stopClearTimer()
    clearTimer = window.setTimeout(() => {
      confirmingClear.value = false
      clearTimer = null
    }, 3000)
    return
  }
  stopClearTimer()
  confirmingClear.value = false
  void clearClips()
}

/* ---------- 模型与翻译（选中常用预设自动折叠 Base URL） ---------- */
const translationDraft = ref({ ...state.translationSettings })
const translationSignature = () => JSON.stringify([translationDraft.value.providerId, translationDraft.value.direction, translationDraft.value.baseUrl, translationDraft.value.model])
const savedTranslation = ref(translationSignature())
const translationDirty = computed(() => translationSignature() !== savedTranslation.value)
const translationBusy = ref(false)
const translationSaved = ref(false)
let translationSavedTimer: number | null = null
const translationFeedback = ref('')
const translationError = ref(false)
const secretSaved = computed(() => translationDraft.value.providerId === state.translationSettings.providerId && state.translationSettings.hasSecret)

const isPresetProvider = computed(() =>
  translationDraft.value.providerId !== 'custom' &&
  translationProviderPresets.some(item => item.id === translationDraft.value.providerId && Boolean(item.baseUrl))
)
const showBaseUrlInput = computed(() => !isPresetProvider.value || customBaseUrlOpen.value)
const compactBaseUrlHost = computed(() => {
  try {
    const parsed = new URL(translationDraft.value.baseUrl)
    return `${parsed.host}${parsed.pathname}`
  } catch {
    return translationDraft.value.baseUrl || '未填写'
  }
})

watch(() => state.translationSettings, value => {
  if (!translationDirty.value) { translationDraft.value = { ...value }; savedTranslation.value = translationSignature() }
})
async function saveTranslation(): Promise<void> {
  if (translationBusy.value || !isDesktop) return
  translationBusy.value = true
  translationSaved.value = false
  const submitted = translationSignature()
  try {
    const ok = await saveTranslationSettings(translationDraft.value)
    translationError.value = !ok
    translationFeedback.value = ok ? '模型设置已保存' : '保存失败，请检查接口地址和模型后重试。'
    if (ok) {
      savedTranslation.value = submitted
      translationSaved.value = true
      if (translationSavedTimer !== null) window.clearTimeout(translationSavedTimer)
      translationSavedTimer = window.setTimeout(() => { translationSaved.value = false; translationSavedTimer = null }, 1200)
    }
  } finally { translationBusy.value = false }
}

const providerOptions = computed(() =>
  translationProviderPresets.map(provider => ({ value: provider.id, label: provider.name }))
)

function onProviderChange(value: string | number): void {
  const provider = translationProviderPresets.find(item => item.id === String(value))
  if (!provider) return
  translationDraft.value.providerId = provider.id
  translationDraft.value.baseUrl = provider.baseUrl
  translationDraft.value.model = provider.model
  customBaseUrlOpen.value = provider.id === 'custom'
  cancelSecret()
  translationFeedback.value = ''
}

function onDirectionChange(value: string | number): void {
  translationDraft.value.direction = String(value) as TranslateDirection
}

/** 密钥输入只存在于内存，保存后立即清空，界面不回显任何密钥内容 */
const secretEditing = ref(false)
const secretDraft = ref('')
const secretBusy = ref(false)

function editSecret(): void {
  secretEditing.value = true
}

function cancelSecret(): void {
  secretEditing.value = false
  secretDraft.value = ''
}

async function saveSecret(): Promise<void> {
  if (!secretDraft.value || !isDesktop || secretBusy.value) return
  const submitted = translationSignature()
  secretBusy.value = true
  try {
    if (!await saveTranslationSecret(secretDraft.value, translationDraft.value)) return
    savedTranslation.value = submitted
    secretDraft.value = ''
    secretEditing.value = false
  } finally { secretBusy.value = false }
}

function removeSecret(): void {
  if (!isDesktop) return
  void deleteTranslationSecret()
  cancelSecret()
}

/* ---------- 全局快捷键（正式接入实体键帽录制器） ---------- */
const shortcutDraft = ref({ ...state.shortcuts })
const shortcutSignature = () => JSON.stringify([shortcutDraft.value.bar, shortcutDraft.value.clipboard, shortcutDraft.value.translation, shortcutDraft.value.ocr])
const savedShortcuts = ref(shortcutSignature())
const shortcutsDirty = computed(() => shortcutSignature() !== savedShortcuts.value)
const shortcutsHasConflict = computed(() => findDuplicateShortcuts(shortcutDraft.value).size > 0)
const shortcutsBusy = ref(false)
const shortcutsSaved = ref(false)
let shortcutsSavedTimer: number | null = null
const shortcutsFeedback = ref('')
const shortcutsError = ref(false)
watch(() => state.shortcuts, value => {
  if (!shortcutsDirty.value) { shortcutDraft.value = { ...value }; savedShortcuts.value = shortcutSignature() }
})
function onShortcutDeckUpdate(next: { bar: string; clipboard: string; translation: string; ocr: string }): void {
  shortcutDraft.value = { ...shortcutDraft.value, ...next }
}
async function applyShortcuts(): Promise<void> {
  if (shortcutsBusy.value || !isDesktop || shortcutsHasConflict.value) return
  shortcutsBusy.value = true
  shortcutsSaved.value = false
  const submitted = shortcutSignature()
  try {
    const ok = await saveShortcuts(shortcutDraft.value)
    shortcutsError.value = !ok
    shortcutsFeedback.value = ok ? '快捷键已保存并重新注册' : '保存或注册失败，请查看下方提示后重试。'
    if (ok) {
      savedShortcuts.value = submitted
      shortcutsSaved.value = true
      if (shortcutsSavedTimer !== null) window.clearTimeout(shortcutsSavedTimer)
      shortcutsSavedTimer = window.setTimeout(() => { shortcutsSaved.value = false; shortcutsSavedTimer = null }, 1200)
    }
  } finally { shortcutsBusy.value = false }
}

function onThemeChange(theme: ThemeMode): void {
  setTheme(theme)
}

const contentEl = ref<HTMLElement | null>(null)
let returnFocus: HTMLElement | null = null

function handleKeys(event: KeyboardEvent): void {
  if (event.isComposing) return
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    event.stopPropagation()
    if (searchOpen.value) closeSearchPalette()
    else openSearchPalette()
    return
  }
  if (event.key === 'Escape') {
    if (searchOpen.value) {
      event.stopPropagation()
      closeSearchPalette()
      return
    }
    if (hasOpenThemedSelect()) return
    event.stopPropagation()
    handleCloseSettings()
    return
  }
  if (event.key !== 'Tab') return
  const nodes = Array.from(windowEl.value?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]') ?? []).filter(node => node.getClientRects().length)
  const first = nodes[0], last = nodes.at(-1)
  if (!first || !last) return
  if (event.shiftKey && (document.activeElement === first || !windowEl.value?.contains(document.activeElement))) { event.preventDefault(); last.focus() }
  else if (!event.shiftKey && (document.activeElement === last || !windowEl.value?.contains(document.activeElement))) { event.preventDefault(); first.focus() }
}

onMounted(() => {
  returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  windowEl.value?.querySelector<HTMLButtonElement>('.nav-item.is-active')?.focus()
  if (isDesktop) {
    void refreshDiscoveredApps()
    void scanDiscoveredApps(false)
    void auditApplications()
  }
  if (windowEl.value && !state.ui.islandReducedMotion) {
    const preset = activeMotionPreset.value
    gsap.fromTo(
      windowEl.value,
      { opacity: 0, scale: 0.965, y: 8 },
      { opacity: 1, scale: 1, y: 0, duration: preset.popTransition.duration, ease: preset.popTransition.ease, clearProps: 'transform,opacity' }
    )
  }
})
function focusSettingsWindow(): void {
  if (!windowEl.value) return
  if (windowEl.value.contains(document.activeElement)) return
  const target =
    windowEl.value.querySelector<HTMLButtonElement>('.nav-item.is-active') ??
    overlayEl.value
  target?.focus({ preventScroll: true })
}

watch(() => state.ui.settingsOpen, open => {
  if (!open) {
    shortcutDeckRef.value?.stopRecording()
    return
  }
  void nextTick(() => focusSettingsWindow())
  if (isDesktop) {
    void refreshDiscoveredApps()
    void scanDiscoveredApps(false)
    void auditApplications()
  }
})
onBeforeUnmount(() => {
  shortcutDeckRef.value?.stopRecording()
  flushAllPendingSettings(false)
  sectionTl?.kill()
  wormTween?.kill()
  stopClearTimer()
  if (highlightTimer !== null) window.clearTimeout(highlightTimer)
  if (translationSavedTimer !== null) window.clearTimeout(translationSavedTimer)
  if (shortcutsSavedTimer !== null) window.clearTimeout(shortcutsSavedTimer)
  returnFocus?.focus({ preventScroll: true })
})
</script>

<template>
  <div
    ref="overlayEl"
    class="overlay settings-ui"
    :class="{ 'is-standalone': props.standalone }"
    tabindex="-1"
    @click.self="handleCloseSettings()"
    @keydown="handleKeys"
  >
    <div ref="windowEl" class="win" role="dialog" :aria-modal="!props.standalone" aria-labelledby="settings-title">
      <header class="win-head" @pointerdown="windowDrag.begin" @click="windowDrag.consumeClick">
        <div class="window-brand">
          <span class="brand-mark" aria-hidden="true">D</span>
          <h2 id="settings-title" class="win-title">控制中台</h2>
          <span
            v-if="state.ui.islandAppearance.hideFromCapture"
            class="capture-hidden-badge"
            role="status"
            title="会议/录屏隐身已开启：灵动岛、设置窗口及所有子窗在共享屏幕、录屏与截图中均已隐藏，本机仍正常可见"
          >
            <span class="capture-hidden-dot" aria-hidden="true" />
            会议隐身中
          </span>
          <span v-if="!isDesktop" class="preview-tag">网页预览 · 不写入本机配置</span>
        </div>

        <div class="head-actions" @pointerdown.stop>
          <button
            type="button"
            class="search-trigger"
            aria-label="搜索设置项（Ctrl+K）"
            title="搜索设置项（Ctrl+K）"
            @click="openSearchPalette"
          >
            <Icon name="search" :size="13" />
            <span class="search-trigger-placeholder">搜玻璃、避让、自启、Orca…</span>
            <kbd class="search-kbd">Ctrl K</kbd>
          </button>
          <button
            class="icon-btn"
            type="button"
            aria-label="关闭设置"
            title="关闭设置"
            @click="handleCloseSettings()"
          >
            <Icon name="close" :size="16" />
          </button>
        </div>
      </header>

      <!-- 顶部 Ctrl+K 静态设置索引快速筛选面板（留驻设置窗口内部，绝不弹出独立悬浮窗） -->
      <div v-if="searchOpen" class="search-overlay" @click.self="closeSearchPalette">
        <div class="search-palette" role="combobox" aria-expanded="true" aria-label="设置快捷搜索">
          <div class="search-input-row">
            <Icon name="search" :size="14" />
            <input
              ref="searchInputEl"
              v-model="searchQuery"
              type="text"
              class="search-input"
              placeholder="输入关键词直达：玻璃 / 避让 / 自启 / 隐私 / 快捷键 / 蓝晒 / Orca"
              aria-label="搜索设置关键词"
              @keydown="onSearchKeydown"
            />
            <button type="button" class="search-clear" @click="closeSearchPalette">Esc</button>
          </div>
          <ul v-if="searchResults.length" class="search-list" role="listbox">
            <li
              v-for="(entry, idx) in searchResults"
              :key="entry.id"
              role="option"
              :aria-selected="idx === searchCursor"
            >
              <button
                type="button"
                class="search-item"
                :class="{ 'is-selected': idx === searchCursor }"
                @mouseenter="searchCursor = idx"
                @click="applySearchEntry(entry)"
              >
                <span class="search-item-main">
                  <strong>{{ entry.title }}</strong>
                  <small>{{ entry.subtitle }}</small>
                </span>
                <span class="search-item-section">{{ entry.sectionLabel }}</span>
              </button>
            </li>
          </ul>
          <p v-else class="search-empty">未找到匹配设置项，换个关键词试试（如：玻璃、避让、自启、快捷键）。</p>
        </div>
      </div>

      <div class="win-body">
        <!-- 3 分组 · 6+1 均衡侧边导航栏 -->
        <nav ref="navEl" class="nav" aria-label="设置分区">
          <div
            v-for="group in SETTINGS_NAV_GROUPS"
            :key="group.id"
            class="nav-group"
            :class="{ 'is-secondary': group.secondary }"
          >
            <div class="nav-group-label">{{ group.label }}</div>
            <button
              v-for="item in group.items"
              :key="item.id"
              v-gsap-press="state.ui.islandReducedMotion ? undefined : activeMotionPreset.buttonTap"
              class="nav-item"
              :class="{ 'is-active': activeSection === item.id }"
              type="button"
              :aria-current="activeSection === item.id ? 'page' : undefined"
              @click="pickSection(item.id)"
            >
              <span
                v-if="activeSection === item.id"
                data-flip-id="settings-nav-worm"
                class="nav-worm"
                aria-hidden="true"
              />
              <span class="nav-label">{{ item.label }}</span>
              <span
                v-if="item.id === 'apps' && state.discovery.pending.length"
                class="nav-badge"
                :title="`发现 ${state.discovery.pending.length} 个新安装应用待分类`"
              >{{ state.discovery.pending.length > 99 ? '99+' : state.discovery.pending.length }}</span>
            </button>
          </div>
        </nav>

        <section ref="contentEl" class="content scroll-y" :aria-label="currentSectionLabel">
          <!-- 1. 外观与仪态（首屏主角：实体拆解台 + 点哪调哪 + 即时生效） -->
          <div v-show="activeSection === 'appearance'" class="panel">
            <div class="panel-head-inline">
              <h3 class="panel-title">外观与仪态</h3>
              <span class="panel-subtitle">点击上方模型任一部位即可聚焦对应调校</span>
            </div>

            <!-- #6 首次使用轻量化欢迎引导条（仅驻留中控台顶部，一键持久化关闭，绝不弹独立浮窗） -->
            <div
              v-if="welcomeGuideVisible"
              class="welcome-guide-strip"
              role="region"
              aria-label="快速上手指引"
            >
              <div class="welcome-guide-body">
                <span class="welcome-guide-copy">
                  <strong>桌面灵动岛</strong>，常驻屏顶一处掌控应用启动、剪贴板、翻译与智能体动态。
                </span>
                <div class="welcome-guide-tips">
                  <span class="welcome-tip-chip">悬停展开</span>
                  <span class="welcome-tip-chip">方案 A 横向避让</span>
                  <button
                    type="button"
                    class="welcome-tip-chip is-action"
                    @click="openSearchPalette"
                  >
                    Ctrl+K 搜索
                  </button>
                </div>
              </div>
              <button
                type="button"
                class="btn btn-sm welcome-dismiss-btn"
                @click="dismissWelcomeGuide"
              >
                知道了
              </button>
            </div>

            <GsapPresence
              :initial="state.ui.islandReducedMotion ? false : { opacity: 0, y: -4 }"
              :animate="{ opacity: 1, y: 0 }"
              :exit="state.ui.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }"
              :transition="disclosureTransition"
            >
              <div
                v-if="dataStoragePrompt"
                key="quick-banner-appearance"
                class="general-quick-banner"
                role="region"
                aria-label="数据迁移快捷引导"
              >
                <div class="general-quick-copy">
                  <strong>{{ dataStoragePrompt.title }}</strong>
                  <span class="hint">{{ dataStoragePrompt.detail }}</span>
                </div>
                <button class="btn btn-primary btn-sm" type="button" @click="jumpToDataMigration">
                  {{ dataStoragePrompt.buttonLabel }}
                </button>
              </div>
            </GsapPresence>

            <DesktopFeatures
              ref="desktopFeaturesRef"
              v-model:active-zone="activeInstrumentZone"
              v-model:tuning-open="appearanceTuningOpen"
              @dirty-change="islandDraftPending = $event"
              @jump-orca-full="pickSection('notifications')"
            >
              <div class="card">
                <div class="set-row set-row-stack theme-rows-block">
                  <span class="set-text">
                    <span class="set-label">显示主题（一机五魂）</span>
                    <span class="set-desc">基础深浅色与特色/材质主题严格互斥单选，立即同步到控制中台、小胶囊与展开面板。</span>
                  </span>
                  <div class="theme-rows">
                    <div class="theme-row">
                      <div class="theme-row-head">
                        <span class="theme-row-title">基础深浅色</span>
                        <span class="theme-row-hint">系统偏好或纯正明暗底色</span>
                      </div>
                      <SegmentedControl
                        :model-value="resolveActiveRowTheme(state.settings.theme, 'base')"
                        :options="baseThemeOptions"
                        name="settings-theme"
                        label="基础深浅色"
                        @update:model-value="onThemeChange"
                      />
                    </div>
                    <div class="theme-row">
                      <div class="theme-row-head">
                        <span class="theme-row-title">特色与材质主题</span>
                        <span class="theme-row-hint">器物结构主题与独立液态玻璃光学材质</span>
                      </div>
                      <SegmentedControl
                        :model-value="resolveActiveRowTheme(state.settings.theme, 'style')"
                        :options="styleThemeOptions"
                        name="settings-theme"
                        label="特色与材质主题"
                        @update:model-value="onThemeChange"
                      />
                    </div>
                  </div>
                </div>
              </div>
              <template #motion>
                <div data-setting-anchor="motion-selector" class="set-row set-row-stack">
                  <span class="set-text">
                    <span class="set-label">动态节奏</span>
                    <span class="set-desc">{{ MOTION_DESCRIPTIONS[currentMotion] }}</span>
                  </span>
                  <SegmentedControl
                    :model-value="currentMotion"
                    :options="motionOptions"
                    name="settings-motion"
                    label="动态效果"
                    @update:model-value="setMotion"
                  />
                </div>
              </template>
            </DesktopFeatures>
            <p data-setting-anchor="mixer-guide-hint" class="hint mixer-guide-hint">
              调音台显隐管理已下沉：打开灵动岛「声音」面板，点击右上角「管理显示项」抽屉即可实时显示或隐藏输出设备与应用。
            </p>
          </div>

          <!-- 2. 通知与智能体（智能体连接 + Orca 双账号看板 + 邮箱通知 + 微信提醒） -->
          <div v-if="notificationsVisited || activeSection === 'notifications'" v-show="activeSection === 'notifications'" class="panel notifications-hub">
            <h3 class="panel-title">通知与智能体</h3>
            <p class="hint">集中管理本机 AI 智能体审批直答、Orca 双账号状态环、邮箱收件提醒与微信关注提示。</p>

            <div data-setting-anchor="approval-agents" class="embedded-module">
              <KeepAlive>
                <ApprovalSettings v-if="state.ui.settingsOpen" />
              </KeepAlive>
            </div>

            <OrcaWechatPanel ref="orcaWechatRef" />

            <div data-setting-anchor="mail-notices" class="embedded-module">
              <MailSettings v-if="state.ui.settingsOpen" />
            </div>
          </div>

          <!-- 3. 应用与快捷键（应用管理 + 隐藏应用单行摘要 + 正式实体键帽录制器） -->
          <div v-if="appsVisited || activeSection === 'apps'" v-show="activeSection === 'apps'" class="panel apps-shortcuts-hub">
            <div v-if="hiddenAppsCount > 0" class="hidden-summary-strip" role="status">
              <span>当前共有 <strong>{{ hiddenAppsCount }}</strong> 个已隐藏应用，可在下方「已隐藏应用」筛选栏一键恢复显示。</span>
            </div>

            <div data-setting-anchor="apps-manager" class="embedded-module">
              <AppManagement @dirty-change="appsDraftPending = $event" />
            </div>

            <section data-setting-anchor="shortcuts-recorder" class="shortcuts-section" aria-label="全局快捷键录制">
              <h4 class="sub-title">
                全局快捷键
                <span class="save-mode">点击键帽直接按键盘录制</span>
              </h4>
              <ShortcutDeck
                ref="shortcutDeckRef"
                :model-value="shortcutDraft"
                :disabled="shortcutsBusy"
                :active="activeSection === 'apps' && state.ui.settingsOpen"
                @update:model-value="onShortcutDeckUpdate"
              />
              <div class="save-row">
                <p role="status" :class="{ error: shortcutsError || shortcutsHasConflict }">
                  {{
                    shortcutsHasConflict
                      ? '存在重复快捷键，请修改或清空冲突项后再保存'
                      : shortcutsDirty
                        ? '快捷键已更新，点击保存即可注册到系统'
                        : shortcutsFeedback || '更改后点击保存'
                  }}
                  <span v-if="!shortcutsHasConflict && shortcutsDirty && shortcutsError"> · {{ shortcutsFeedback }}</span>
                </p>
                <MotionSaveButton
                  label="保存快捷键"
                  :busy="shortcutsBusy"
                  :done="shortcutsSaved"
                  :disabled="shortcutsBusy || !isDesktop || shortcutsHasConflict"
                  @click="applyShortcuts"
                />
              </div>
              <p v-for="error in state.shortcuts.errors" :key="error" class="inline-feedback error">{{ error }}</p>
            </section>
          </div>

          <!-- 4. 剪贴板与短语（高频开关直达 + 历史/短语分组双折叠） -->
          <div v-show="activeSection === 'clipboard'" class="panel">
            <h3 class="panel-title">剪贴板与短语</h3>
            <p class="hint">管理记录方式、历史数量上限与内容分组。核心开关立即生效。</p>

            <div data-setting-anchor="clipboard-core" class="card">
              <div class="set-row">
                <span class="set-text">
                  <span class="set-label">暂停记录剪贴板</span>
                  <span class="set-desc">暂停后新的复制内容不再进入历史记录。</span>
                </span>
                <MotionSwitch
                  :checked="state.ui.paused"
                  label="暂停记录剪贴板"
                  @toggle="togglePause"
                />
              </div>
              <div class="set-row">
                <span class="set-text">
                  <span class="set-label">记录新图片</span>
                  <span class="set-desc">关闭仅影响之后的捕获，已有图片仍可查看和复制。</span>
                </span>
                <MotionSwitch
                  :checked="state.clipboardPreferences.captureImages"
                  :disabled="savingClipboardPreferences"
                  label="记录新图片"
                  @toggle="toggleCaptureImages"
                />
              </div>
              <div class="set-row">
                <label class="set-text" for="history-limit">
                  <span class="set-label">普通记录数量上限</span>
                  <span class="set-desc">10–5000 条；超出时淘汰最旧普通记录，收藏不计入。当前：{{ state.clipboardPreferences.historyLimit ?? '未限制（保留旧历史）' }}</span>
                </label>
                <input
                  id="history-limit"
                  class="control"
                  style="width: 92px"
                  type="number"
                  min="10"
                  max="5000"
                  :value="proposedHistoryLimit"
                  @input="historyLimitDraft = ($event.target as HTMLInputElement).valueAsNumber; historyLimitPrompt = null"
                />
                <button
                  class="btn btn-sm"
                  type="button"
                  :disabled="savingClipboardPreferences || !Number.isInteger(proposedHistoryLimit) || proposedHistoryLimit < 10 || proposedHistoryLimit > 5000"
                  @click="applyHistoryLimit"
                >
                  {{ historyLimitPrompt ? '确认应用' : '应用上限' }}
                </button>
              </div>
              <p v-if="historyLimitDraft !== null && !historyLimitPrompt" class="hint" role="status">
                {{ Number.isInteger(proposedHistoryLimit) && proposedHistoryLimit >= 10 && proposedHistoryLimit <= 5000 ? '数量上限尚未应用' : '请输入 10–5000 之间的整数' }}
              </p>
              <p v-else-if="clipboardFeedback" class="hint" role="status">{{ clipboardFeedback }}</p>
              <p v-if="historyLimitPrompt" class="hint" role="alert">
                将删除最旧的 {{ historyLimitPrompt.removed }} 条普通记录，不会删除收藏。
                <button class="btn btn-sm" type="button" @click="historyLimitPrompt = null">取消</button>
              </p>
            </div>

            <div data-setting-anchor="clipboard-groups">
              <SettingsDisclosure
                v-model="clipGroupsOpen"
                title="历史记录分组"
                description="删除分组后，该组记录会自动回到“未分组”，内容不丢失"
                :summary="`${state.groups.length} 个分组 · ${state.clips.length} 条记录`"
              >
                <label class="field-label" for="new-clip-group">新分组名称</label>
                <div class="secret-edit">
                  <input id="new-clip-group" v-model="newGroup" class="control" maxlength="40" placeholder="例如：工作资料" @keydown.enter.prevent="addGroup" />
                  <button class="btn btn-sm" type="button" :disabled="!isDesktop || !newGroup.trim()" @click="addGroup">添加分组</button>
                </div>
                <div class="card">
                  <div v-for="group in state.groups" :key="group" class="group-row">
                    <span class="group-name">{{ group }}</span>
                    <span v-if="group === '未分组'" class="tag tag-muted">默认组</span>
                    <span class="count">{{ groupCount(group) }}</span>
                    <button
                      class="icon-btn sm"
                      type="button"
                      :disabled="group === '未分组' || !isDesktop"
                      :aria-label="`删除分组 ${group}`"
                      :title="group === '未分组' ? '默认组不可删除' : '删除分组'"
                      @click="removeGroup(group)"
                    >
                      <Icon name="trash" :size="13" />
                    </button>
                  </div>
                </div>
              </SettingsDisclosure>

              <SettingsDisclosure
                v-model="snippetGroupsOpen"
                title="常用短语分组"
                description="“未分组”与“账密”为内置类别，不可删除"
                :summary="`${state.snippetGroups.length} 个分组 · ${state.snippets.length} 条短语`"
              >
                <label class="field-label" for="new-snippet-group">新短语分组名称</label>
                <div class="secret-edit">
                  <input id="new-snippet-group" v-model="newSnippetGroup" class="control" maxlength="40" placeholder="例如：快捷回复、常用脚本" @keydown.enter.prevent="addSnippetGroup" />
                  <button class="btn btn-sm" type="button" :disabled="!newSnippetGroup.trim()" @click="addSnippetGroup">添加分组</button>
                </div>
                <div class="card">
                  <div v-for="group in state.snippetGroups" :key="group" class="group-row">
                    <span class="group-name">{{ group }}</span>
                    <span v-if="group === '未分组'" class="tag tag-muted">默认组</span>
                    <span v-else-if="group === '账密'" class="tag tag-muted">内置类别</span>
                    <span class="count">{{ snippetGroupCount(group) }}</span>
                    <button
                      class="icon-btn sm"
                      type="button"
                      :disabled="group === '未分组' || group === '账密'"
                      :aria-label="`删除短语分组 ${group}`"
                      :title="group === '未分组' ? '默认组不可删除' : group === '账密' ? '内置类别不可删除' : '删除短语分组'"
                      @click="onRemoveSnippetGroup(group)"
                    >
                      <Icon name="trash" :size="13" />
                    </button>
                  </div>
                </div>
              </SettingsDisclosure>
            </div>

            <div class="danger-row">
              <span class="set-text">
                <span class="set-label">全部历史记录</span>
                <span class="set-desc">包括所有收藏，但不会删除常用短语。清空后无法恢复，需要再点一次确认。</span>
              </span>
              <button
                ref="clearBtnEl"
                class="btn btn-danger"
                :class="{ 'is-confirming': confirmingClear }"
                type="button"
                @click="onClearClick"
              >
                {{ confirmingClear ? '确认清空（3 秒内有效）' : '清空全部记录' }}
              </button>
            </div>
          </div>

          <!-- 5. 模型与翻译（选中常用预设时自动折叠 Base URL，减少表单噪声） -->
          <div v-show="activeSection === 'translation'" class="panel">
            <h3 class="panel-title">模型与翻译</h3>
            <p class="hint">配置模型服务商、接口与密钥，供文本翻译与剪贴板 AI 解读共用。所有请求均需手动触发，绝不自动上传剪贴板内容。</p>

            <div data-setting-anchor="translation-core" class="field-grid">
              <div class="field">
                <span class="field-label">服务商</span>
                <ThemedSelect
                  :model-value="translationDraft.providerId"
                  :options="providerOptions"
                  aria-label="翻译服务商"
                  @change="onProviderChange"
                />
              </div>

              <div class="field">
                <span class="field-label">默认翻译方向</span>
                <ThemedSelect
                  :model-value="translationDraft.direction"
                  :options="directionOptions"
                  aria-label="默认翻译方向"
                  @change="onDirectionChange"
                />
              </div>

              <label class="field field-wide">
                <span class="field-label">模型</span>
                <input
                  v-model="translationDraft.model"
                  class="control"
                  type="text"
                  spellcheck="false"
                  placeholder="填写服务商提供的模型名"
                />
              </label>

              <!-- 选中常用预设时默认折叠 Base URL 为单行摘要，支持按需展开覆盖 -->
              <div v-if="isPresetProvider && !showBaseUrlInput" class="field field-wide preset-endpoint-row">
                <span class="preset-endpoint-text">
                  预设接口已自动匹配：<code>{{ compactBaseUrlHost }}</code>
                </span>
                <button type="button" class="btn btn-sm" @click="customBaseUrlOpen = true">
                  修改接口地址
                </button>
              </div>
              <label v-else class="field field-wide">
                <span class="field-label">
                  接口地址
                  <button
                    v-if="isPresetProvider"
                    type="button"
                    class="inline-link-btn"
                    @click="customBaseUrlOpen = false"
                  >
                    收起
                  </button>
                </span>
                <input
                  v-model="translationDraft.baseUrl"
                  class="control"
                  type="text"
                  spellcheck="false"
                  placeholder="https://api.example.com/v1"
                />
              </label>
            </div>

            <div class="save-row">
              <p role="status" :class="{ error: translationError }">
                {{ translationDirty ? '有未保存的修改' : translationFeedback || '更改后点击保存' }}
                <span v-if="translationDirty && translationError"> · {{ translationFeedback }}</span>
              </p>
              <MotionSaveButton
                label="保存模型设置"
                :busy="translationBusy"
                :done="translationSaved"
                :disabled="translationBusy || !isDesktop || !translationDraft.baseUrl.trim() || !translationDraft.model.trim()"
                @click="saveTranslation"
              />
            </div>

            <div class="card">
              <div class="set-row">
                <span class="set-text">
                  <span class="set-label">API 密钥</span>
                  <span class="set-desc">密钥保存在 Windows 凭据管理器；界面只读取是否存在；不进入日志。</span>
                </span>
                <span class="tag" :class="secretSaved ? 'tag-ok' : 'tag-muted'">
                  {{ secretSaved ? '已保存' : '未保存' }}
                </span>
              </div>

              <div class="secret-actions">
                <template v-if="secretSaved">
                  <button class="btn btn-sm" type="button" :disabled="!isDesktop" @click="editSecret">替换密钥</button>
                  <button class="btn btn-sm btn-quiet-danger" type="button" :disabled="!isDesktop" @click="removeSecret">删除密钥</button>
                </template>
                <button v-else class="btn btn-sm btn-accent" type="button" :disabled="!isDesktop" @click="editSecret">设置密钥</button>
              </div>

              <GsapPresence
                :initial="state.ui.islandReducedMotion ? false : { opacity: 0, y: -4 }"
                :animate="{ opacity: 1, y: 0 }"
                :exit="state.ui.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }"
                :transition="disclosureTransition"
              >
                <div v-if="secretEditing" key="secret-edit" class="secret-edit">
                  <label class="field">
                    <span class="field-label">新 API 密钥</span>
                    <input
                      v-model="secretDraft"
                      class="control"
                      type="password"
                      aria-label="API 密钥"
                      placeholder="粘贴密钥，保存后立即清空"
                      autocomplete="off"
                      spellcheck="false"
                      @keydown.enter.prevent="saveSecret"
                    />
                  </label>
                  <MotionSaveButton
                    label="保存"
                    variant="accent"
                    :busy="secretBusy"
                    :disabled="secretDraft.length === 0 || !isDesktop || secretBusy"
                    @click="saveSecret"
                  />
                  <button class="btn btn-sm" type="button" :disabled="secretBusy" @click="cancelSecret">取消</button>
                </div>
              </GsapPresence>
            </div>
          </div>

          <!-- 6. 系统与数据（开机自启含接管 + 版本更新首屏直达；数据目录迁移与配置备份默认折叠带摘要） -->
          <div v-show="activeSection === 'system'" class="panel">
            <h3 class="panel-title">系统与数据</h3>
            <p class="hint">管理开机自启、版本更新、跨版本共享数据目录与配置备份。</p>

            <GsapPresence
              :initial="state.ui.islandReducedMotion ? false : { opacity: 0, y: -4 }"
              :animate="{ opacity: 1, y: 0 }"
              :exit="state.ui.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }"
              :transition="disclosureTransition"
            >
              <div
                v-if="dataStoragePrompt"
                key="quick-banner-system"
                class="general-quick-banner"
                role="region"
                aria-label="数据迁移快捷引导"
              >
                <div class="general-quick-copy">
                  <strong>{{ dataStoragePrompt.title }}</strong>
                  <span class="hint">{{ dataStoragePrompt.detail }}</span>
                </div>
                <button class="btn btn-primary btn-sm" type="button" @click="jumpToDataMigration">
                  {{ dataStoragePrompt.buttonLabel }}
                </button>
              </div>
            </GsapPresence>

            <SystemStartupUpdatePanel />

            <div data-setting-anchor="system-storage">
              <SettingsDisclosure
                v-model="systemStorageOpen"
                title="数据目录与旧数据迁移"
                description="查看跨版本共享目录、切换路径、搬入旧版数据与管理迁移备份"
                :summary="dataStorageSummary || '跨版本共享目录'"
                :badge="dataStoragePrompt ? '发现待迁移数据' : ''"
              >
                <DataStorageSettings
                  ref="dataStorageRef"
                  :blocked="islandDraftPending || appsDraftPending"
                  @quick-prompt="dataStoragePrompt = $event"
                  @summary-change="dataStorageSummary = $event"
                />
              </SettingsDisclosure>
            </div>

            <div data-setting-anchor="system-backup">
              <SettingsDisclosure
                v-model="systemBackupOpen"
                title="配置导出与备份恢复"
                description="导出应用清单、分类和显示偏好，支持恢复前差异预览"
                :summary="`${state.apps.length} 应用 · ${state.categories.length} 分类`"
              >
                <ConfigBackup :blocked="islandDraftPending || appsDraftPending" />
              </SettingsDisclosure>
            </div>

            <p class="about">版本 {{ appVersion }} · DesktopHub Lite · 默认跨版本共享独立数据目录</p>
          </div>

          <!-- 7. 开发者分组（次级置底）：打包与联调 -->
          <div v-if="activeSection === 'pack' && state.ui.settingsOpen" data-setting-anchor="pack-console" class="panel embedded-module-wrap">
            <PackSettings />
          </div>
        </section>
      </div>
      <InlineToastBar :items="state.toasts" />
    </div>
  </div>
</template>

<style scoped>
.head-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.search-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 224px;
  max-width: 242px;
  height: 31px;
  padding: 0 8px 0 10px;
  border-radius: var(--ctrl-radius, 8px);
  border: 1px solid var(--line-strong);
  background: var(--well-bg, var(--surface-2));
  color: var(--text-2);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 120ms ease-out, color 120ms ease-out, background 120ms ease-out;
}

.search-trigger:hover {
  border-color: var(--text-3);
  color: var(--text);
  background: var(--surface-2);
}

.search-trigger-placeholder {
  flex: 1;
  min-width: 0;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.search-kbd {
  flex: none;
  padding: 2px 6px;
  border-radius: 5px;
  border: 1px solid var(--line-strong);
  background: var(--tile-surface, var(--surface));
  box-shadow: 0 1px 0 var(--line-strong);
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--text-2);
  line-height: 1.2;
}

.search-overlay {
  position: absolute;
  inset: 52px 0 0;
  z-index: 40;
  background: rgb(0 0 0 / 0.34);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: 18px 20px;
}

.search-palette {
  width: min(500px, 100%);
  border-radius: var(--bench-radius, 12px);
  border: 1px solid var(--line-strong);
  background: var(--pane-surface, var(--surface));
  backdrop-filter: var(--glass-backdrop, none);
  box-shadow: 0 18px 40px -16px rgb(0 0 0 / 0.55);
  overflow: hidden;
}

.mixer-guide-hint {
  margin-top: 12px;
  padding: 8px 10px;
  border-radius: var(--ctrl-radius, 8px);
  border: 1px dashed var(--line);
  background: var(--surface-2);
}

.search-input-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--line);
  color: var(--text-2);
}

.search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  outline: none;
}

.search-clear {
  padding: 2px 6px;
  border-radius: 5px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text-3);
  font-family: var(--font-mono);
  font-size: 10.5px;
  cursor: pointer;
}

.search-list {
  list-style: none;
  margin: 0;
  padding: 6px;
  max-height: 310px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.search-item {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text);
  text-align: left;
  cursor: pointer;
  transition: background 110ms ease, border-color 110ms ease;
}

.search-item.is-selected {
  background: color-mix(in srgb, var(--accent, var(--text)) 12%, var(--surface-2));
  border-color: color-mix(in srgb, var(--accent, var(--text)) 35%, var(--line));
}

.search-item-main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.search-item-main strong {
  font-size: 12.5px;
  font-weight: 600;
}

.search-item-main small {
  font-size: 11px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.search-item-section {
  flex: none;
  font-size: 10.5px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text-2);
}

.search-empty {
  margin: 0;
  padding: 18px 14px;
  text-align: center;
  font-size: 12px;
  color: var(--text-2);
}

.panel-head-inline {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.panel-subtitle {
  font-size: 12px;
  color: var(--text-3);
}

.welcome-guide-strip {
  margin: 0 0 14px;
  padding: 10px 14px;
  border-radius: var(--bench-radius, 12px);
  border: 1px solid var(--line);
  background: var(--surface-2);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.welcome-guide-body {
  flex: 1 1 240px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.welcome-guide-copy {
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-2);
}

.welcome-guide-copy strong {
  color: var(--text);
  font-weight: 650;
}

.welcome-guide-tips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.welcome-tip-chip {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: var(--well-bg);
  color: var(--text-2);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
}

.welcome-tip-chip.is-action {
  cursor: pointer;
  color: var(--text);
  transition: background 120ms ease-out, border-color 120ms ease-out;
}

.welcome-tip-chip.is-action:hover {
  background: var(--hover);
  border-color: var(--line-strong);
}

.welcome-dismiss-btn {
  flex: none;
}

.general-quick-banner {
  margin: 10px 0 14px;
  padding: 11px 13px;
  border-radius: 10px;
  border: 1px solid var(--line-strong);
  background: var(--surface-2);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.general-quick-copy {
  flex: 1;
  min-width: 180px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.general-quick-copy strong { font-size: 13px; }
.general-quick-copy .hint { margin: 0; }

.capture-hidden-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent, var(--text)) 32%, var(--line));
  background: color-mix(in srgb, var(--accent, var(--text)) 9%, var(--surface-2));
  color: var(--text-2);
  font-size: 11.5px;
  font-weight: 550;
  white-space: nowrap;
  flex: none;
}

.capture-hidden-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--success);
}

.theme-rows {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
}

.theme-row {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
}

.theme-row-head {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px;
}

.theme-row-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}

.theme-row-hint {
  font-size: 11px;
  color: var(--text-3);
}

.embedded-module :deep(.panel) {
  padding: 0;
}

.embedded-module-wrap :deep(.panel) {
  padding: 0;
}

.notifications-hub .embedded-module + .embedded-module,
.notifications-hub .embedded-module {
  margin-top: 14px;
}

.hidden-summary-strip {
  margin-bottom: 12px;
  padding: 8px 12px;
  border-radius: var(--ctrl-radius, 9px);
  border: 1px solid var(--line);
  background: var(--well-bg, var(--surface-2));
  font-size: 12px;
  color: var(--text-2);
}

.shortcuts-section {
  margin-top: 20px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}

.preset-endpoint-row {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  padding: 8px 11px;
  border-radius: var(--ctrl-radius, 9px);
  border: 1px dashed var(--line-strong);
  background: var(--well-bg, var(--surface-2));
  gap: 10px;
  flex-wrap: wrap;
}

.preset-endpoint-text {
  font-size: 12px;
  color: var(--text-2);
}

.preset-endpoint-text code {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text);
}

.inline-link-btn {
  margin-left: 8px;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--accent, var(--text));
  font-size: 11.5px;
  cursor: pointer;
  text-decoration: underline;
}

:deep(.is-search-hit) {
  outline: 2px solid var(--accent, var(--text));
  outline-offset: 4px;
  border-radius: 10px;
}

@container settings (max-width: 560px) {
  .search-trigger {
    min-width: auto;
    max-width: none;
  }
  .search-trigger-placeholder {
    display: none;
  }
}
</style>
