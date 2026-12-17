<script setup lang="ts">
/**
 * DesktopHub Lite 极简设置窗口：
 * - 单层窗口骨架：左侧侧栏（设置标题 + 常规 / 工具 + 底部分隔置底「打包与联调」），右侧顶栏与单列内容区；
 * - 完整保留基础深浅色与特色主题互斥选中、所有 7 大分区读写能力与跨窗口状态同步。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { version as appVersion } from '../../../package.json'
import GsapPresence from '@/components/GsapPresence.vue'
import Icon from '@/components/Icon.vue'
import AppLogo from '@/components/AppLogo.vue'
import InlineToastBar from '@/components/InlineToastBar.vue'
import MotionSaveButton from '@/components/MotionSaveButton.vue'
import MotionSwitch from '@/components/MotionSwitch.vue'
import CrystalCausticBackdrop from '@/components/liquid/CrystalCausticBackdrop.vue'
import DecayNeuroBackdrop from '@/components/surface/DecayNeuroBackdrop.vue'
import LiquidGlassLens from '@/components/liquid/LiquidGlassLens.vue'
import LiquidGlassSlideConfirm from '@/components/liquid/LiquidGlassSlideConfirm.vue'
import SegmentedControl, { type SegmentedOption } from '@/components/SegmentedControl.vue'
import ThemedSelect, { hasOpenThemedSelect } from '@/components/ThemedSelect.vue'
import { glassOptics } from '@/lib/liquidGlass/opticsConfig'
import { inkDecayState, useInkThemeActive } from '@/lib/inkDecayConfig'
import { useCrystalThemeActive } from '@/lib/liquidGlass/useGlassHost'
import { gsap, vGsapPress } from '@/lib/gsapMotion'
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
  type InstrumentZoneId,
  type WorkbenchSectionId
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
  resolveActiveRowTheme,
  type StyleThemeMode
} from '@/lib/themes'
import { MOTION_MODES, normalizeMotionMode, type MotionMode } from '@/lib/motions'
import { translationProviderPresets } from '@/lib/desktop/providers'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { isDesktop } from '@/lib/desktop/desktop'
import { useWindowDrag } from '@/lib/useWindowDrag'

/**
 * standalone：桌面版里设置独占一个窗口，窗口本身就是「框」，
 * 直接单层铺满，不画遮罩也不叠双层圆角边框。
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

/* ---------- 外观与折叠状态 ---------- */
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

/** 第一行：基础主题（跟随系统 / 浅色 / 深色）。 */
const baseThemeOptions: SegmentedOption<ThemeMode>[] = BASE_THEME_MODES.map(value => ({
  value,
  label: THEME_LABELS[value]
}))

/** 特色主题紧凑短名与 6px 色点，保证 7 项在设置窗 760px 宽内单行齐整不折行。 */
const STYLE_THEME_SHORT_LABELS: Record<StyleThemeMode, { label: string; swatch: string }> = {
  midnight: { label: '星舰', swatch: '#38bdf8' },
  mecha: { label: '琥珀', swatch: '#f59e0b' },
  pixel: { label: '像素', swatch: '#a3e635' },
  blueprint: { label: '蓝晒', swatch: '#60a5fa' },
  neon: { label: '霓虹', swatch: '#f472b6' },
  crystal: { label: '流晶', swatch: '#38bdf8' },
  ink: { label: '墨融', swatch: '#18181b' }
}

/** 第二行：六套特色主题（与基础主题严格单选互斥）。 */
const styleThemeOptions: SegmentedOption<ThemeMode>[] = STYLE_THEME_MODES.map(value => {
  const meta = THEME_META[value]
  const compact = STYLE_THEME_SHORT_LABELS[value]
  return {
    value,
    label: compact.label,
    swatch: compact.swatch,
    badge: meta.badge
  }
})

/** 动效节奏单行 5 项紧凑短名，彻底杜绝两行折断。 */
const MOTION_SHORT_LABELS: Record<MotionMode, string> = {
  glide: '丝滑',
  bounce: '弹簧',
  sweep: '粘液',
  focus: '聚拢',
  flicker: '瞬切'
}

const motionOptions: SegmentedOption<MotionMode>[] = MOTION_MODES.map(value => ({
  value,
  label: MOTION_SHORT_LABELS[value]
}))
const currentMotion = computed<MotionMode>(() =>
  normalizeMotionMode(state.ui.islandAppearance.motion)
)

const directionOptions: { value: TranslateDirection; label: string }[] = [
  { value: 'auto', label: '自动（外→中 / 中→英）' },
  { value: 'en-zh', label: '译为中文' },
  { value: 'zh-en', label: '译为英文' }
]

const overlayEl = ref<HTMLElement | null>(null)
/** 输入模态：区分指针与键盘，避免程序化聚焦在鼠标操作时画出焦点环。 */
const inputModality = ref<'pointer' | 'keyboard'>('pointer')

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

const disclosureTransition = computed(() =>
  state.ui.islandReducedMotion ? INSTANT_TRANSITION : activeMotionPreset.value.popTransition
)
const navEl = ref<HTMLElement | null>(null)
const clearBtnEl = ref<HTMLElement | null>(null)

const appsVisited = ref(activeSection.value === 'apps')
const notificationsVisited = ref(activeSection.value === 'notifications')
let sectionTl: gsap.core.Timeline | null = null

watch(activeSection, (next, prev) => {
  if (prev && next !== prev && isInk.value && !state.ui.islandReducedMotion) {
    settingsInkBackdropRef.value?.burst(0.92)
  }
  if (prev === 'apps' && next !== 'apps') {
    shortcutDeckRef.value?.stopRecording()
  }
  if (next === 'apps') appsVisited.value = true
  if (next === 'notifications') notificationsVisited.value = true
  void nextTick(() => {
    contentEl.value?.scrollTo({ top: 0 })
    if (prev && next !== prev && !state.ui.islandReducedMotion) {
      const panels = contentEl.value?.querySelectorAll<HTMLElement>(':scope > .panel')
      const activePanel = panels ? Array.from(panels).find(el => el.offsetParent !== null) : null
      if (activePanel) {
        if (sectionTl) {
          sectionTl.progress(1).kill()
          sectionTl = null
        }
        const preset = activeMotionPreset.value
        const offsetY = preset.mode === 'flicker' ? 0 : preset.mode === 'bounce' ? 8 : 5
        const tl = gsap.timeline({
          onComplete: () => { sectionTl = null }
        })
        tl.fromTo(
          activePanel,
          { opacity: 0, y: offsetY },
          { opacity: 1, y: 0, duration: Math.min(0.14, preset.paneTransition.duration), ease: preset.paneTransition.ease, clearProps: 'transform,opacity' }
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
const isCrystal = useCrystalThemeActive()
const isInk = useInkThemeActive()
/** 流晶设置窗明暗极性：优先响应预览覆写，其次响应预览暗壁纸或桌面系统深浅色，与主岛流晶暗底保持一致。 */
const settingsCrystalTone = ref<'light' | 'dark'>('light')
let crystalToneRootMo: MutationObserver | null = null
let crystalTonePreviewMo: MutationObserver | null = null
let crystalToneMedia: MediaQueryList | null = null

function resolveSettingsCrystalTone(): 'light' | 'dark' {
  if (typeof document !== 'undefined') {
    const previewTone = document.documentElement.dataset.crystalPreviewTone
    if (previewTone === 'dark' || previewTone === 'light') return previewTone
    if (!isDesktop && overlayEl.value?.closest('.preview.dark')) return 'dark'
  }
  if (isDesktop && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return 'light'
}

function syncSettingsCrystalTone(): void {
  const next = resolveSettingsCrystalTone()
  if (settingsCrystalTone.value !== next) settingsCrystalTone.value = next
}

const settingsInkBackdropRef = ref<{ burst: (strength?: number) => void } | null>(null)
const inkCardEdgeScale = computed(() =>
  state.ui.islandReducedMotion
    ? 0
    : Math.round(Math.min(26, inkDecayState.params.edgeDecay * 14.5) * 10) / 10
)
const inkCardTurbFreq = computed(() =>
  Number((0.036 + Math.min(2, inkDecayState.params.edgeJagged) * 0.036).toFixed(3))
)
const inkCardOctaves = computed(() => Math.max(4, inkDecayState.params.turbulenceOctaves))

async function minimizeSettingsWindow(): Promise<void> {
  if (!isDesktop) return
  try {
    await getCurrentWindow().minimize()
  } catch {
    // 忽略窗口已关闭等偶发异常
  }
}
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

/* ---------- 模型与翻译 ---------- */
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

/* ---------- 全局快捷键 ---------- */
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
  inputModality.value = 'keyboard'
  if (event.key === 'Escape') {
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
  overlayEl.value?.focus({ preventScroll: true })
  syncSettingsCrystalTone()
  if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    crystalToneRootMo = new MutationObserver(syncSettingsCrystalTone)
    crystalToneRootMo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-crystal-preview-tone', 'data-theme']
    })
    const previewRoot = overlayEl.value?.closest('.preview')
    if (previewRoot) {
      crystalTonePreviewMo = new MutationObserver(syncSettingsCrystalTone)
      crystalTonePreviewMo.observe(previewRoot, { attributes: true, attributeFilter: ['class'] })
    }
  }
  if (isDesktop && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    crystalToneMedia = window.matchMedia('(prefers-color-scheme: dark)')
    crystalToneMedia.addEventListener('change', syncSettingsCrystalTone)
  }
  if (isDesktop) {
    void refreshDiscoveredApps()
    void scanDiscoveredApps(false)
    void auditApplications()
  }
  if (windowEl.value && !props.standalone && !state.ui.islandReducedMotion) {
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
  overlayEl.value?.focus({ preventScroll: true })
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
  crystalToneRootMo?.disconnect()
  crystalToneRootMo = null
  crystalTonePreviewMo?.disconnect()
  crystalTonePreviewMo = null
  crystalToneMedia?.removeEventListener('change', syncSettingsCrystalTone)
  crystalToneMedia = null
  shortcutDeckRef.value?.stopRecording()
  flushAllPendingSettings(false)
  sectionTl?.kill()
  stopClearTimer()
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
    :data-input-modality="inputModality"
    :data-crystal-backdrop-tone="isCrystal ? settingsCrystalTone : undefined"
    tabindex="-1"
    @click.self="handleCloseSettings()"
    @pointerdown.capture="inputModality = 'pointer'"
    @keydown="handleKeys"
  >
    <div ref="windowEl" class="win" role="dialog" :aria-modal="!props.standalone" aria-labelledby="settings-title">
      <!-- 流晶主题全窗唯一连贯丝纸焦散水光底层画布（跨越侧边栏与右侧主区无缝流动，随明暗极性自动切换浅/深变体） -->
      <div v-if="isCrystal" class="crystal-win-caustic" aria-hidden="true">
        <CrystalCausticBackdrop
          :variant="settingsCrystalTone"
          :intensity="glassOptics.causticIntensity"
          :speed="glassOptics.causticSpeed"
        />
      </div>
      <!-- 墨融主题全窗唯一连贯 Paper Shaders Neuro Noise × Vue Bits DecayCard 底层画布 -->
      <div v-if="isInk" class="ink-win-backdrop" aria-hidden="true">
        <svg width="0" height="0" style="position:absolute;pointer-events:none" aria-hidden="true">
          <defs>
            <filter id="ink-settings-card-edge" x="-5%" y="-8%" width="110%" height="116%" filterUnits="objectBoundingBox" color-interpolation-filters="sRGB">
              <feTurbulence
                type="turbulence"
                :baseFrequency="inkCardTurbFreq"
                :numOctaves="inkCardOctaves"
                seed="5"
                result="turb"
              />
              <feDisplacementMap
                in="SourceGraphic"
                in2="turb"
                :scale="inkCardEdgeScale"
                xChannelSelector="R"
                yChannelSelector="G"
              />
            </filter>
          </defs>
        </svg>
        <DecayNeuroBackdrop
          ref="settingsInkBackdropRef"
          contour-mode="window"
          :reduced="state.ui.islandReducedMotion"
        />
      </div>

      <!-- 左侧边栏：清爽单层、柔和中性灰高亮 -->
      <aside class="sidebar">
        <div class="window-brand" data-tauri-drag-region @pointerdown="windowDrag.begin" @click="windowDrag.consumeClick">
          <span class="brand-mark" aria-hidden="true">
            <AppLogo :size="20" />
          </span>
          <h2 id="settings-title" class="win-title">设置</h2>
          <span v-if="!isDesktop" class="preview-tag">预览</span>
        </div>

        <nav ref="navEl" class="nav" aria-label="设置分区">
          <LiquidGlassLens
            v-if="isCrystal"
            :value="activeSection"
            orientation="vertical"
            compact
            item-selector=".nav-item"
            highlight-selector=".nav-item.is-active"
          />
          <div
            v-for="group in SETTINGS_NAV_GROUPS"
            :key="group.id"
            class="nav-group"
            :class="{ 'is-secondary': group.secondary }"
          >
            <div v-if="group.label" class="nav-group-label">{{ group.label }}</div>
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
              <Icon :name="item.icon" :size="14" class="nav-item-icon" />
              <span class="nav-label">{{ item.label }}</span>
              <span
                v-if="item.id === 'apps' && state.discovery.pending.length"
                class="nav-badge"
                :title="`发现 ${state.discovery.pending.length} 个新安装应用待分类`"
              >{{ state.discovery.pending.length > 99 ? '99+' : state.discovery.pending.length }}</span>
            </button>
          </div>
        </nav>
      </aside>

      <!-- 右侧主内容区 -->
      <main class="main">
        <header class="main-head" data-tauri-drag-region @pointerdown="windowDrag.begin" @click="windowDrag.consumeClick">
          <div class="main-head-title-wrap">
            <h2>{{ currentSectionLabel }}</h2>
            <span
              v-if="state.ui.islandAppearance.hideFromCapture"
              class="capture-hidden-badge"
              role="status"
              title="会议/录屏隐身已开启：所有窗口在共享屏幕、录屏与截图中均已隐藏，本机仍正常可见"
            >
              <span class="capture-hidden-dot" aria-hidden="true" />
              会议隐身中
            </span>
          </div>

          <div class="win-head-actions">
            <button
              v-if="props.standalone && isDesktop"
              class="close-btn"
              type="button"
              aria-label="最小化设置"
              title="最小化设置"
              @pointerdown.stop
              @click="minimizeSettingsWindow()"
            >
              <Icon name="minimize" :size="13" />
            </button>
            <button
              class="close-btn"
              type="button"
              aria-label="关闭设置"
              title="关闭设置"
              @pointerdown.stop
              @click="handleCloseSettings()"
            >
              <Icon name="close" :size="14" />
            </button>
          </div>
        </header>

        <section ref="contentEl" class="content scroll-y" :aria-label="currentSectionLabel">
          <!-- 1. 外观 -->
          <div v-show="activeSection === 'appearance'" class="panel">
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
            >
              <div class="set-row">
                <span class="set-label">基础主题</span>
                <SegmentedControl
                  :model-value="resolveActiveRowTheme(state.settings.theme, 'base')"
                  :options="baseThemeOptions"
                  name="settings-theme"
                  label="基础深浅色"
                  @update:model-value="onThemeChange"
                />
              </div>
              <div class="set-row style-theme-row">
                <span class="set-label">特色主题</span>
                <SegmentedControl
                  :model-value="resolveActiveRowTheme(state.settings.theme, 'style')"
                  :options="styleThemeOptions"
                  name="settings-theme"
                  label="特色主题"
                  @update:model-value="onThemeChange"
                />
              </div>
              <template #motion>
                <div data-setting-anchor="motion-selector" class="set-row">
                  <span class="set-label">动效节奏</span>
                  <SegmentedControl
                    :model-value="currentMotion"
                    :options="motionOptions"
                    name="settings-motion"
                    label="动效节奏"
                    @update:model-value="setMotion"
                  />
                </div>
              </template>
            </DesktopFeatures>
          </div>

          <!-- 2. 通知与智能体 -->
          <div v-if="notificationsVisited || activeSection === 'notifications'" v-show="activeSection === 'notifications'" class="panel notifications-hub">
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

          <!-- 3. 应用与快捷键 -->
          <div v-if="appsVisited || activeSection === 'apps'" v-show="activeSection === 'apps'" class="panel apps-shortcuts-hub">
            <div v-if="hiddenAppsCount > 0" class="hidden-summary-strip" role="status">
              <span>已隐藏 <strong>{{ hiddenAppsCount }}</strong> 个应用</span>
            </div>

            <div data-setting-anchor="apps-manager" class="embedded-module">
              <AppManagement @dirty-change="appsDraftPending = $event" />
            </div>

            <section data-setting-anchor="shortcuts-recorder" class="sec-group shortcuts-section" aria-label="全局快捷键录制">
              <div class="sec-title">全局快捷键</div>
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
                      ? '存在重复快捷键'
                      : shortcutsDirty
                        ? '未保存'
                        : shortcutsFeedback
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

          <!-- 4. 剪贴板与短语 -->
          <div v-show="activeSection === 'clipboard'" class="panel">
            <div data-setting-anchor="clipboard-core" class="sec-group">
              <div class="sec-title">记录与上限</div>
              <div class="list-box">
                <div class="set-row">
                  <span class="set-label">暂停记录剪贴板</span>
                  <MotionSwitch
                    :checked="state.ui.paused"
                    label="暂停记录剪贴板"
                    @toggle="togglePause"
                  />
                </div>
                <div class="set-row">
                  <span class="set-label">记录新图片</span>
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
                    <span class="set-desc">10–5000 条，不含收藏</span>
                  </label>
                  <div class="limit-inline">
                    <input
                      id="history-limit"
                      class="control control-sm limit-input"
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
                </div>
                <div v-if="(historyLimitDraft !== null && !historyLimitPrompt) || clipboardFeedback || historyLimitPrompt" class="row-feedback">
                  <p v-if="historyLimitDraft !== null && !historyLimitPrompt" class="hint hint-flush" role="status">
                    {{ Number.isInteger(proposedHistoryLimit) && proposedHistoryLimit >= 10 && proposedHistoryLimit <= 5000 ? '数量上限尚未应用' : '请输入 10–5000 之间的整数' }}
                  </p>
                  <p v-else-if="clipboardFeedback" class="hint hint-flush" role="status">{{ clipboardFeedback }}</p>
                  <p v-if="historyLimitPrompt" class="hint hint-flush limit-alert" role="alert">
                    <span>将删除最旧的 {{ historyLimitPrompt.removed }} 条普通记录，不会删除收藏。</span>
                    <button class="btn btn-sm" type="button" @click="historyLimitPrompt = null">取消</button>
                  </p>
                </div>
              </div>
            </div>

            <div data-setting-anchor="clipboard-groups" class="disclosure-stack">
              <SettingsDisclosure
                v-model="clipGroupsOpen"
                title="历史记录分组"
                :summary="`${state.groups.length} 个分组 · ${state.clips.length} 条记录`"
              >
                <div class="group-add-bar">
                  <input id="new-clip-group" v-model="newGroup" class="control control-sm" maxlength="40" placeholder="新分组名称，例如：工作资料" aria-label="新分组名称" @keydown.enter.prevent="addGroup" />
                  <button class="btn btn-sm" type="button" :disabled="!isDesktop || !newGroup.trim()" @click="addGroup">添加分组</button>
                </div>
                <div class="group-list-inner">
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
                :summary="`${state.snippetGroups.length} 个分组 · ${state.snippets.length} 条短语`"
              >
                <div class="group-add-bar">
                  <input id="new-snippet-group" v-model="newSnippetGroup" class="control control-sm" maxlength="40" placeholder="新短语分组名称，例如：常用脚本" aria-label="新短语分组名称" @keydown.enter.prevent="addSnippetGroup" />
                  <button class="btn btn-sm" type="button" :disabled="!newSnippetGroup.trim()" @click="addSnippetGroup">添加分组</button>
                </div>
                <div class="group-list-inner">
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
                <span class="set-desc">含收藏，清空后不可恢复</span>
              </span>
              <div v-if="isCrystal" class="crystal-danger-slide">
                <LiquidGlassSlideConfirm
                  label="右滑清空记录"
                  pending-label="清空中"
                  success-label="已清空"
                  tone="danger"
                  compact
                  :on-confirm="clearClips"
                />
              </div>
              <button
                v-else
                ref="clearBtnEl"
                class="btn btn-sm btn-danger"
                :class="{ 'is-confirming': confirmingClear }"
                type="button"
                @click="onClearClick"
              >
                {{ confirmingClear ? '确认清空（3 秒内有效）' : '清空全部记录' }}
              </button>
            </div>
          </div>

          <!-- 5. 模型与翻译 -->
          <div v-show="activeSection === 'translation'" class="panel">
            <div data-setting-anchor="translation-core" class="sec-group">
              <div class="sec-title">模型配置</div>
              <div class="list-box list-box-padded">
                <div class="field-grid">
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

                  <div v-if="isPresetProvider && !showBaseUrlInput" class="field field-wide preset-endpoint-row">
                    <span class="preset-endpoint-text">
                      接口：<code>{{ compactBaseUrlHost }}</code>
                    </span>
                    <button type="button" class="btn btn-sm" @click="customBaseUrlOpen = true">
                      修改接口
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
                    {{ translationDirty ? '未保存' : translationFeedback }}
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
              </div>
            </div>

            <div class="sec-group">
              <div class="sec-title">凭据安全</div>
              <div class="list-box">
                <div class="set-row">
                  <span class="set-text">
                    <span class="set-label">API 密钥</span>
                    <span class="set-desc">存本机凭据管理器</span>
                  </span>
                  <div class="secret-inline-actions">
                    <span class="tag" :class="secretSaved ? 'tag-ok' : 'tag-muted'">
                      {{ secretSaved ? '已保存' : '未保存' }}
                    </span>
                    <template v-if="secretSaved">
                      <button class="btn btn-sm" type="button" :disabled="!isDesktop" @click="editSecret">替换密钥</button>
                      <button class="btn btn-sm btn-quiet-danger" type="button" :disabled="!isDesktop" @click="removeSecret">删除</button>
                    </template>
                    <button v-else class="btn btn-sm btn-accent" type="button" :disabled="!isDesktop" @click="editSecret">设置密钥</button>
                  </div>
                </div>

                <GsapPresence
                  :initial="state.ui.islandReducedMotion ? false : { opacity: 0, y: -4 }"
                  :animate="{ opacity: 1, y: 0 }"
                  :exit="state.ui.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }"
                  :transition="disclosureTransition"
                >
                  <div v-if="secretEditing" key="secret-edit" class="secret-edit secret-edit-drawer">
                    <label class="field">
                      <span class="field-label">新 API 密钥</span>
                      <input
                        v-model="secretDraft"
                        class="control control-sm"
                        type="password"
                        aria-label="API 密钥"
                        placeholder="粘贴密钥"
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
          </div>

          <!-- 6. 系统与数据 -->
          <div v-show="activeSection === 'system'" class="panel">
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

            <div class="disclosure-stack">
              <div data-setting-anchor="system-storage">
                <SettingsDisclosure
                  v-model="systemStorageOpen"
                  title="数据目录与旧数据迁移"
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
                  :summary="`${state.apps.length} 应用 · ${state.categories.length} 分类`"
                >
                  <ConfigBackup :blocked="islandDraftPending || appsDraftPending" />
                </SettingsDisclosure>
              </div>
            </div>

            <p class="about">DesktopHub Lite v{{ appVersion }}</p>
          </div>

          <!-- 7. 底部分隔置底项：打包与联调 -->
          <div v-if="activeSection === 'pack' && state.ui.settingsOpen" data-setting-anchor="pack-console" class="panel embedded-module-wrap">
            <PackSettings />
          </div>
        </section>
      </main>
      <InlineToastBar :items="state.toasts" />
    </div>
  </div>
</template>

<style scoped>
.general-quick-banner {
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--w-line-strong, var(--line-strong));
  background: var(--w-surface, var(--surface));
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
  gap: 4px;
}

.general-quick-copy strong { font-size: 13px; }
.general-quick-copy .hint { margin: 0; }

.capture-hidden-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--success) 32%, transparent);
  background: var(--success-weak);
  color: var(--success);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  flex: none;
}

.capture-hidden-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--success);
}

.embedded-module :deep(.panel),
.embedded-module-wrap :deep(.panel) {
  padding: 0;
}

.hidden-summary-strip {
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--w-line, var(--line));
  background: var(--w-surface, var(--surface));
  font-size: 12px;
  color: var(--w-text-2, var(--text-2));
}

.shortcuts-section {
  padding-top: 4px;
}

.limit-inline {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.limit-input {
  width: 84px;
  text-align: right;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.row-feedback {
  padding: 8px 12px;
  border-top: 1px solid var(--w-line, var(--line));
  background: color-mix(in srgb, var(--w-well, var(--well-bg)) 50%, transparent);
}

.limit-alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.disclosure-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.group-add-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.group-list-inner {
  margin: 0 -14px -12px;
  border-top: 1px solid var(--w-line, var(--line));
}

.group-list-inner > .group-row + .group-row {
  border-top: 1px solid var(--w-line, var(--line));
}

.preset-endpoint-row {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  padding: 8px 8px;
  border-radius: var(--ctrl-radius, 8px);
  border: 1px dashed var(--w-line-strong, var(--line-strong));
  background: var(--w-well, var(--well-bg));
  gap: 8px;
  flex-wrap: wrap;
}

.preset-endpoint-text {
  font-size: 12px;
  color: var(--w-text-2, var(--text-2));
}

.preset-endpoint-text code {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--w-text, var(--text));
}

.inline-link-btn {
  margin-left: 8px;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--w-accent, var(--accent));
  font-size: 12px;
  cursor: pointer;
  text-decoration: underline;
}

.secret-inline-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.secret-edit-drawer {
  border-top: 1px solid var(--w-line, var(--line));
  background: color-mix(in srgb, var(--w-well, var(--well-bg)) 50%, transparent);
}
</style>
