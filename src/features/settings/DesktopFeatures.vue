<script setup lang="ts">
/**
 * 「外观」单列极简调校器（DesktopFeatures）：
 * - 按「主题与形态 / 停靠与行为 / 状态读数 / 进阶微调」单列左标右控列表盒组织，绝不卡片套卡片；
 * - 全部外观、停靠、缩放、避让、隐私与硬件读数改动均走 240ms 轻防抖即时落盘；
 * - 彻底移除重复的 Orca 设置项（Orca 仅在「通知与智能体」页出现唯一一次）。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import GsapPresence from '@/components/GsapPresence.vue'
import MotionSwitch from '@/components/MotionSwitch.vue'
import LiquidGlassSlider from '@/components/liquid/LiquidGlassSlider.vue'
import LiquidGlassSlideConfirm from '@/components/liquid/LiquidGlassSlideConfirm.vue'
import SegmentedControl, { type SegmentedOption } from '@/components/SegmentedControl.vue'
import SettingsDisclosure from './SettingsDisclosure.vue'
import DecayNeuroBackdrop from '@/components/surface/DecayNeuroBackdrop.vue'
import { useCrystalThemeActive } from '@/lib/liquidGlass/useGlassHost'
import {
  INK_DECAY_SLIDERS,
  activeInkTemplate,
  allInkDecayTemplates,
  applyInkDecayTemplate,
  deleteInkDecayTemplate,
  inkDecayState,
  isActiveInkTemplateDirty,
  pinInkDecayTemplate,
  resetActiveInkTemplate,
  setInkDecayParam,
  updateInkDecayTemplate,
  useInkThemeActive,
  type InkDecaySliderSpec,
  type InkDecayTarget,
  type InkDecayToneMode,
} from '@/lib/inkDecayConfig'
import {
  ALL_GLASS_OPTICS_SLIDERS,
  GLASS_ACRYLIC_SLIDER,
  GLASS_AURORA_SLIDER,
  GLASS_BACKDROP_MODES,
  GLASS_CARD_FROST_SLIDER,
  GLASS_OPTICS_PRESETS,
  activeGlassOpticsPreset,
  applyGlassOpticsPreset,
  glassOptics,
  resetGlassOptics,
  setGlassBackdropMode,
  setGlassOpticValue,
  type GlassBackdropMode,
  type GlassOpticsPresetId,
  type GlassOpticsSliderSpec,
} from '@/lib/liquidGlass/opticsConfig'
import type { InstrumentZoneId } from './settingsSections'
import { normalizeTelemetryStyle, TELEMETRY_STYLES, type TelemetryStyle } from '@/features/island/telemetryReadout'
import TelemetryStyleGlyph from './TelemetryStyleGlyph.vue'
import { activeMotionPreset, INSTANT_TRANSITION } from '@/lib/motionPresets'
import {
  ISLAND_SHAPE_LABELS,
  ISLAND_SHAPES,
  normalizeIslandShape,
  type IslandShape
} from '@/lib/islandShapes'
import {
  ISLAND_NAV_LAYOUT_LABELS,
  ISLAND_NAV_LAYOUTS,
  normalizeIslandNavLayout,
  type IslandNavLayout
} from '@/lib/islandNavLayouts'
import {
  defaultIslandAppearance,
  invokeHost,
  isDesktop,
  listenHost,
  type PeripheralBattery,
  type PeripheralBatterySnapshot
} from '@/lib/desktop/desktop'

type IslandAnchor = 'left' | 'center' | 'right'
import { normalizeTrackedAccountIds } from '@/features/settings/orcaAccountSelection'
import {
  buildDesktopAppearanceSignature,
  buildScopedAppearanceReset,
  pickDesktopOwnedAppearancePatch,
  shouldSkipStoreResyncOnOpen
} from '@/features/settings/appearanceSync'
import {
  pushToast,
  saveIslandAppearancePatch,
  setIslandNavLayout,
  setIslandShape,
  setKeepCapsuleVisible,
  setShowSystemBay,
  state
} from '@/store'

const props = withDefaults(defineProps<{
  activeZone?: InstrumentZoneId
  tuningOpen?: boolean
}>(), {
  activeZone: 'surface',
  tuningOpen: false
})

const emit = defineEmits<{
  'dirty-change': [value: boolean]
  'update:activeZone': [zone: InstrumentZoneId]
  'update:tuningOpen': [open: boolean]
}>()

const isCrystal = useCrystalThemeActive()
const isInk = useInkThemeActive()
const crystalOpticsOpen = ref(false)
const inkTuningOpen = ref(true)
const inkPinningOpen = ref(false)
const inkPinName = ref('')
const inkPinInputEl = ref<HTMLInputElement | null>(null)
const inkPreviewBackdropRef = ref<{ burst: (strength?: number) => void } | null>(null)

const inkToneModeOptions: SegmentedOption<InkDecayToneMode>[] = [
  { value: 'auto', label: '自动' },
  { value: 'light', label: '浅底' },
  { value: 'dark', label: '深底' },
]

const inkTargetOptions: SegmentedOption<InkDecayTarget>[] = [
  { value: 'backdrop', label: '仅底纹' },
  { value: 'shell', label: '过渡联动' },
]

const inkTuningSummary = computed(() =>
  `${activeInkTemplate.value.name} · 幅度 ${inkDecayState.params.decayScale}`,
)

function onInkTemplateSelect(id: string): void {
  applyInkDecayTemplate(id)
  inkPreviewBackdropRef.value?.burst(1.0)
}

function openInkPinInput(): void {
  inkPinName.value = ''
  inkPinningOpen.value = true
  void nextTick(() => {
    inkPinInputEl.value?.focus()
  })
}

function confirmPinInkTemplate(): void {
  const created = pinInkDecayTemplate(inkPinName.value)
  inkPinningOpen.value = false
  inkPinName.value = ''
  if (created) {
    pushToast(`已固定模板「${created.name}」`, 'success')
    inkPreviewBackdropRef.value?.burst(1.1)
  } else {
    pushToast('自定义模板数量已达上限', 'info')
  }
}

function cancelPinInkTemplate(): void {
  inkPinningOpen.value = false
  inkPinName.value = ''
}

function onUpdateCustomInkTemplate(): void {
  if (updateInkDecayTemplate()) {
    pushToast(`已更新模板「${activeInkTemplate.value.name}」`, 'success')
    inkPreviewBackdropRef.value?.burst(0.95)
  }
}

function onDeleteCustomInkTemplate(id: string, name: string): void {
  if (deleteInkDecayTemplate(id)) {
    pushToast(`已删除模板「${name}」`, 'info')
  }
}

function onInkColorInput(key: 'colorFront' | 'colorMid' | 'colorBack', event: Event): void {
  const val = (event.target as HTMLInputElement).value
  setInkDecayParam(key, val)
}

function onInkSliderInput(spec: InkDecaySliderSpec, event: Event): void {
  const val = Number((event.target as HTMLInputElement).value)
  setInkDecayParam(spec.key, val)
}

function formatInkSliderValue(spec: InkDecaySliderSpec): string {
  const raw = inkDecayState.params[spec.key]
  const formatted = spec.digits === 0 ? String(Math.round(raw)) : raw.toFixed(spec.digits)
  return spec.unit ? `${formatted}${spec.unit}` : formatted
}

/** 流晶光学质感快捷预设（仅流晶主题可见，精炼短名保证单行齐整）。 */
const crystalOpticsPresetOptions: SegmentedOption<GlassOpticsPresetId>[] = GLASS_OPTICS_PRESETS.map(preset => ({
  value: preset.id,
  label: preset.id === 'locked' ? '定版默认' : preset.label
}))

/** 灵动岛玻璃底板三模式选项（纯净丝纸 / 彩光折射 / 桌面折射）。 */
const crystalBackdropModeOptions: SegmentedOption<GlassBackdropMode>[] = GLASS_BACKDROP_MODES.map(mode => ({
  value: mode.id,
  label: mode.label
}))

/** 光学微调当前可见滑块：卡片磨砂常显 + 彩光浓度/薄霜浓度按模式条件展示 + 其余光学滑块。 */
const visibleCrystalOpticsSliders = computed<readonly GlassOpticsSliderSpec[]>(() => {
  const modeSliders: GlassOpticsSliderSpec[] = [GLASS_CARD_FROST_SLIDER]
  if (glassOptics.glassBackdropMode === 'aurora') {
    modeSliders.push(GLASS_AURORA_SLIDER)
  } else if (glassOptics.glassBackdropMode === 'acrylic') {
    modeSliders.push(GLASS_ACRYLIC_SLIDER)
  }
  return [...modeSliders, ...ALL_GLASS_OPTICS_SLIDERS]
})

const crystalOpticsSummary = computed(() => {
  const mode = crystalBackdropModeOptions.find(item => item.value === glassOptics.glassBackdropMode)?.label ?? '纯净丝纸'
  const active = crystalOpticsPresetOptions.find(item => item.value === activeGlassOpticsPreset.value)
  return `${mode} · ${active ? active.label : '自定义'}`
})

function onCrystalOpticsPresetChange(id: GlassOpticsPresetId): void {
  applyGlassOpticsPreset(id)
}

function onCrystalBackdropModeChange(mode: GlassBackdropMode): void {
  setGlassBackdropMode(mode)
}

function onCrystalOpticInput(key: GlassOpticsSliderSpec['key'], event: Event): void {
  const val = Number((event.target as HTMLInputElement).value)
  setGlassOpticValue(key, val)
}

function formatCrystalOptic(spec: GlassOpticsSliderSpec): string {
  const formatted = glassOptics[spec.key].toFixed(spec.digits)
  return spec.key === 'causticSpeed' ? `${formatted}×` : formatted
}

function cloneAppearanceDraft() {
  const base = { ...defaultIslandAppearance(), ...state.ui.islandAppearance }
  base.orcaTrackedAccountIds = normalizeTrackedAccountIds(base.orcaTrackedAccountIds)
  base.showOrcaAccounts = base.showOrcaAccounts ?? true
  base.showAppNames = base.showAppNames !== false
  base.livingMotion = base.livingMotion !== false
  return base
}

const appearance = ref(cloneAppearanceDraft())
const anchor = ref(state.ui.islandAnchor)
const hoverMs = ref(state.ui.islandHoverMs)
const leaveMs = ref(state.ui.islandLeaveMs)
const reducedMotion = ref(state.ui.islandReducedMotion)

const saving = ref(false)
const failed = ref(false)
const feedback = ref('')
const syncState = ref<'synced' | 'syncing' | 'error'>('synced')
const syncMessage = ref('')
let suppressAutoSync = false
let autoSyncTimer: number | null = null
let pendingResync = false
let disposed = false

const signature = () =>
  buildDesktopAppearanceSignature(
    appearance.value,
    anchor.value,
    hoverMs.value,
    leaveMs.value,
    reducedMotion.value
  )
const applied = ref(signature())
const dirty = computed(() => signature() !== applied.value)

const validTiming = computed(() =>
  Number.isInteger(hoverMs.value) &&
  appearance.value.scale >= 75 &&
  appearance.value.scale <= 125 &&
  hoverMs.value >= 100 &&
  hoverMs.value <= 2000 &&
  Number.isInteger(leaveMs.value) &&
  leaveMs.value >= 100 &&
  leaveMs.value <= 4000
)

const validTelemetry = computed(() =>
  ['off', 'smart', 'always'].includes(appearance.value.telemetryMode) &&
  TELEMETRY_STYLES.includes(normalizeTelemetryStyle(appearance.value.telemetryStyle)) &&
  (appearance.value.telemetryMode === 'off' ||
    appearance.value.telemetryNet ||
    appearance.value.telemetryCpu ||
    appearance.value.telemetryGpu ||
    appearance.value.telemetryMemory)
)

const validSettings = computed(() => validTiming.value && validTelemetry.value)

/** 仅正在落盘或存在合法未提交改动时向父级上报忙碌，校验失败草稿不再锁死系统与数据面板。 */
watch(
  () => saving.value || (dirty.value && validSettings.value),
  value => emit('dirty-change', value),
  { immediate: true }
)

/** 实时持久化灵动岛外观与行为配置（轻防抖后自动调用，无需手动点击保存条）。 */
async function save(force = false): Promise<void> {
  if (saving.value) {
    if (typeof pendingResync !== 'undefined') pendingResync = true
    return
  }
  if (!validSettings.value) return
  if (typeof disposed !== 'undefined' && disposed && !force) return
  const submitted = signature()
  saving.value = true
  failed.value = false
  feedback.value = ''
  if (typeof syncState !== 'undefined') syncState.value = 'syncing'
  if (typeof syncMessage !== 'undefined') syncMessage.value = ''
  try {
    const ownedPatch = typeof pickDesktopOwnedAppearancePatch === 'function'
      ? pickDesktopOwnedAppearancePatch(appearance.value)
      : { ...appearance.value }
    if (typeof saveIslandAppearancePatch === 'function') {
      await saveIslandAppearancePatch(ownedPatch, {
        anchor: anchor.value,
        hoverMs: hoverMs.value,
        leaveMs: leaveMs.value,
        reducedMotion: reducedMotion.value
      })
    } else if (typeof isDesktop !== 'undefined' && !isDesktop && typeof state !== 'undefined') {
      state.ui.islandAppearance = { ...state.ui.islandAppearance, ...ownedPatch }
      state.ui.islandAnchor = anchor.value
      state.ui.islandHoverMs = hoverMs.value
      state.ui.islandLeaveMs = leaveMs.value
      state.ui.islandReducedMotion = reducedMotion.value
    } else {
      const latestBase = typeof state !== 'undefined' && state?.ui?.islandAppearance
        ? { ...defaultIslandAppearance(), ...state.ui.islandAppearance }
        : {}
      await invokeHost('save_island_appearance', {
        appearance: { ...latestBase, ...ownedPatch },
        anchor: anchor.value,
        hoverMs: hoverMs.value,
        leaveMs: leaveMs.value,
        reducedMotion: reducedMotion.value
      })
    }
    applied.value = submitted
    failed.value = false
    if (typeof syncState !== 'undefined') syncState.value = 'synced'
  } catch (error) {
    failed.value = true
    feedback.value = `应用失败：${String(error)}`
    if (typeof syncState !== 'undefined') syncState.value = 'error'
    if (typeof syncMessage !== 'undefined') syncMessage.value = String(error)
  } finally {
    saving.value = false
    if (typeof pendingResync !== 'undefined' && pendingResync) {
      pendingResync = false
      if (signature() !== applied.value && validSettings.value) {
        void save(force)
      }
    }
  }
}

/** 立即冲刷防抖队列中的合法外观改动（关窗、卸载、切 Tab 或页面隐藏前调用，防止丢改动）。 */
function flushPendingSync(): void {
  const hadTimer = autoSyncTimer !== null
  if (autoSyncTimer !== null) {
    window.clearTimeout(autoSyncTimer)
    autoSyncTimer = null
  }
  if (!validSettings.value) return
  if (hadTimer || dirty.value) {
    void save(true)
  }
}

/** 若当前草稿处于校验失败态，立即回滚到上次已生效的外观值，避免残留不可落盘脏状态。 */
function rollbackInvalidDraft(notify = false): boolean {
  if (validSettings.value) return false
  if (autoSyncTimer !== null) {
    window.clearTimeout(autoSyncTimer)
    autoSyncTimer = null
  }
  syncFromStore()
  if (notify) {
    pushToast('外观参数存在无效输入，已恢复为上次生效值', 'info')
  }
  return true
}

function scheduleAutoSync(): void {
  if (suppressAutoSync || disposed) return
  if (!validSettings.value) {
    if (autoSyncTimer !== null) {
      window.clearTimeout(autoSyncTimer)
      autoSyncTimer = null
    }
    return
  }
  if (signature() === applied.value) return
  syncState.value = 'syncing'
  if (autoSyncTimer !== null) window.clearTimeout(autoSyncTimer)
  autoSyncTimer = window.setTimeout(() => {
    autoSyncTimer = null
    if (!disposed) void save()
  }, 240)
}

watch(
  () => signature(),
  () => scheduleAutoSync()
)

function syncFromStore(): void {
  suppressAutoSync = true
  appearance.value = cloneAppearanceDraft()
  anchor.value = state.ui.islandAnchor
  hoverMs.value = state.ui.islandHoverMs
  leaveMs.value = state.ui.islandLeaveMs
  reducedMotion.value = state.ui.islandReducedMotion
  applied.value = signature()
  syncState.value = 'synced'
  syncMessage.value = ''
  void nextTick(() => {
    suppressAutoSync = false
  })
}

watch(
  () =>
    JSON.stringify([
      state.ui.islandAppearance,
      state.ui.islandAnchor,
      state.ui.islandHoverMs,
      state.ui.islandLeaveMs,
      state.ui.islandReducedMotion
    ]),
  () => {
    if (!saving.value && autoSyncTimer === null && !dirty.value) {
      syncFromStore()
    } else {
      // 本面板有挂起修改时，仅安全镜像跨区独立字段，绝不覆盖草稿也不误清 applied 基准
      appearance.value.motion = state.ui.islandAppearance.motion
      appearance.value.keepCapsuleVisible = Boolean(state.ui.islandAppearance.keepCapsuleVisible)
      appearance.value.autoCheckUpdates = Boolean(state.ui.islandAppearance.autoCheckUpdates)
      appearance.value.showOrcaAccounts = state.ui.islandAppearance.showOrcaAccounts ?? true
      appearance.value.orcaTrackedAccountIds = normalizeTrackedAccountIds(
        state.ui.islandAppearance.orcaTrackedAccountIds
      )
    }
  }
)

/** 即时切换收起态胶囊常驻显示，失败时回滚本地视图状态（独立通道，不污染外观 dirty 基准）。 */
async function onToggleKeepCapsuleVisible(): Promise<void> {
  const next = !appearance.value.keepCapsuleVisible
  appearance.value.keepCapsuleVisible = next
  const ok = await setKeepCapsuleVisible(next)
  if (!ok) {
    appearance.value.keepCapsuleVisible = Boolean(state.ui.islandAppearance.keepCapsuleVisible)
  }
}

/** 即时切换一体式系统舱总开关（乐观更新，失败由 setShowSystemBay 回滚并提示）。 */
async function onToggleSystemBay(): Promise<void> {
  await setShowSystemBay(state.ui.showSystemBay === false)
}

let latestShowAppNamesReq = 0

/**
 * 即时切换灵动岛应用网格名称显示：
 * - 绕过 240ms 防抖与其他无关参数草稿校验，点击后立刻更新 store 并串行持久化；
 * - 失败时仅在仍为最新请求时回滚草稿，杜绝快速连续切换时的乱序覆盖。
 */
async function onToggleShowAppNames(next: boolean): Promise<void> {
  const normalized = Boolean(next)
  const prev = appearance.value.showAppNames !== false
  if (prev === normalized) return
  const reqId = ++latestShowAppNamesReq
  const wasDirty = dirty.value
  suppressAutoSync = true
  appearance.value.showAppNames = normalized
  if (!wasDirty) {
    applied.value = signature()
  }
  void nextTick(() => {
    suppressAutoSync = false
  })
  failed.value = false
  feedback.value = ''
  try {
    await saveIslandAppearancePatch({ showAppNames: normalized })
    if (reqId === latestShowAppNamesReq && !dirty.value) {
      syncState.value = 'synced'
      syncMessage.value = ''
    }
  } catch (error) {
    if (reqId === latestShowAppNamesReq) {
      suppressAutoSync = true
      appearance.value.showAppNames = state.ui.islandAppearance.showAppNames !== false
      if (!wasDirty) {
        applied.value = signature()
      }
      void nextTick(() => {
        suppressAutoSync = false
      })
      failed.value = true
      feedback.value = `应用失败：${String(error)}`
      syncState.value = 'error'
      syncMessage.value = String(error)
    }
  }
}

const currentIslandShape = computed<IslandShape>(() => normalizeIslandShape(state.ui.islandShape))
const islandShapeOptions: SegmentedOption<IslandShape>[] = ISLAND_SHAPES.map(value => ({
  value,
  label: ISLAND_SHAPE_LABELS[value]
}))
function onIslandShapeChange(val: string): void {
  setIslandShape(normalizeIslandShape(val))
}

const currentIslandNavLayout = computed<IslandNavLayout>(() => normalizeIslandNavLayout(state.ui.islandNavLayout))
const islandNavLayoutOptions: SegmentedOption<IslandNavLayout>[] = ISLAND_NAV_LAYOUTS.map(value => ({
  value,
  label: ISLAND_NAV_LAYOUT_LABELS[value]
}))
function onIslandNavLayoutChange(val: string): void {
  setIslandNavLayout(normalizeIslandNavLayout(val))
}

const anchorOptions: SegmentedOption<IslandAnchor>[] = [
  { value: 'left', label: '左上' },
  { value: 'center', label: '居中' },
  { value: 'right', label: '右上' }
]
function onAnchorChange(val: string): void {
  anchor.value = val === 'left' || val === 'right' ? val : 'center'
}

type TelemetryModeValue = 'off' | 'smart' | 'always'
const telemetryModeOptions: SegmentedOption<TelemetryModeValue>[] = [
  { value: 'off', label: '关闭' },
  { value: 'smart', label: '收起胶囊' },
  { value: 'always', label: '始终显示' }
]

const telemetryStyleOptions: SegmentedOption<TelemetryStyle>[] = [
  { value: 'bar', label: '能量微条' },
  { value: 'ring', label: '双环仪表' },
  { value: 'pulse', label: '律动格栅' },
  { value: 'wave', label: '波形折线' },
  { value: 'dots', label: '点阵格' },
  { value: 'gauge', label: '半圆仪表' },
  { value: 'tick', label: '刻度游标' },
  { value: 'text', label: '跳字精简' }
]

const peripherals = ref<PeripheralBattery[]>([])
const peripheralsBusy = ref(false)
let stopPeripherals: (() => void) | null = null

async function refreshPeripherals(): Promise<void> {
  if (!isDesktop || peripheralsBusy.value) return
  peripheralsBusy.value = true
  try {
    const snap = await invokeHost<PeripheralBatterySnapshot>('refresh_peripheral_batteries')
    peripherals.value = snap.devices
  } catch (error) {
    pushToast(String(error), 'error')
  } finally {
    peripheralsBusy.value = false
  }
}

function restore(): void {
  const defaults = defaultIslandAppearance()
  appearance.value = typeof buildScopedAppearanceReset === 'function'
    ? buildScopedAppearanceReset(appearance.value, defaults)
    : {
        ...defaults,
        motion: appearance.value.motion ?? defaults.motion,
        keepCapsuleVisible: appearance.value.keepCapsuleVisible ?? defaults.keepCapsuleVisible,
        autoCheckUpdates: appearance.value.autoCheckUpdates ?? defaults.autoCheckUpdates,
        showOrcaAccounts: appearance.value.showOrcaAccounts ?? defaults.showOrcaAccounts,
        orcaTrackedAccountIds: Array.isArray(appearance.value.orcaTrackedAccountIds)
          ? [...appearance.value.orcaTrackedAccountIds]
          : defaults.orcaTrackedAccountIds
      }
  anchor.value = 'center'
  hoverMs.value = 320
  leaveMs.value = 450
  reducedMotion.value = false
}

/** 底部低频折叠区的实时 tabular-nums 状态摘要 */
const tuningSummary = computed(() => {
  const parts = [`${hoverMs.value}/${leaveMs.value}ms`]
  if (!appearance.value.showAppNames) parts.push('隐藏应用名')
  if (reducedMotion.value) parts.push('减少动画')
  else if (!appearance.value.webgl) parts.push('光轨关')
  return parts.join(' · ')
})

function loadLiveStatus(): void {
  if (!isDesktop) return
  void invokeHost<PeripheralBatterySnapshot>('peripheral_batteries')
    .then(snap => { peripherals.value = snap.devices })
    .catch(() => {})
}

function handlePageHideOrUnload(): void {
  flushPendingSync()
}

function handleVisibilityChange(): void {
  if (document.visibilityState === 'hidden') {
    flushPendingSync()
  }
}

onMounted(() => {
  disposed = false
  loadLiveStatus()
  window.addEventListener('pagehide', handlePageHideOrUnload)
  window.addEventListener('beforeunload', handlePageHideOrUnload)
  document.addEventListener('visibilitychange', handleVisibilityChange)
  if (isDesktop) {
    void listenHost<PeripheralBatterySnapshot>('island-peripherals', snap => {
      if (!disposed) peripherals.value = snap.devices
    }).then(off => { if (disposed) off(); else stopPeripherals = off }).catch(() => {})
  }
})

onBeforeUnmount(() => {
  flushPendingSync()
  disposed = true
  window.removeEventListener('pagehide', handlePageHideOrUnload)
  window.removeEventListener('beforeunload', handlePageHideOrUnload)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  if (autoSyncTimer !== null) {
    window.clearTimeout(autoSyncTimer)
    autoSyncTimer = null
  }
  stopPeripherals?.()
  stopPeripherals = null
})

watch(() => state.ui.settingsOpen, open => {
  if (!open) {
    if (!validSettings.value) rollbackInvalidDraft(false)
    else flushPendingSync()
    return
  }
  if (
    !shouldSkipStoreResyncOnOpen({
      hasPendingTimer: autoSyncTimer !== null,
      saving: saving.value,
      dirty: dirty.value,
      validSettings: validSettings.value
    })
  ) {
    syncFromStore()
  }
  loadLiveStatus()
})

defineExpose({
  flushPendingSync,
  rollbackInvalidDraft
})
</script>

<template>
  <section class="features appearance-clean" aria-label="外观设置">
    <!-- 分组 1：主题与形态 -->
    <div class="sec-group" role="region" aria-label="主题与形态">
      <div class="sec-title">主题与形态</div>
      <div class="list-box" data-setting-anchor="theme-selector">
        <slot />
        <div v-if="isCrystal" data-setting-anchor="crystal-optics-preset" class="set-row">
          <span class="set-label">光学质感</span>
          <SegmentedControl
            :model-value="activeGlassOpticsPreset"
            :options="crystalOpticsPresetOptions"
            name="crystal-optics-preset"
            label="光学质感"
            @update:model-value="onCrystalOpticsPresetChange"
          />
        </div>
        <div v-if="isInk" data-setting-anchor="ink-preset" class="set-row ink-template-row">
          <div class="ink-template-head">
            <span class="set-label">墨色模板</span>
            <div class="ink-template-actions">
              <button
                v-if="!activeInkTemplate.builtin && isActiveInkTemplateDirty"
                type="button"
                class="btn btn-sm"
                @click="onUpdateCustomInkTemplate"
              >
                更新模板
              </button>
              <button
                v-if="isActiveInkTemplateDirty"
                type="button"
                class="btn btn-sm"
                @click="resetActiveInkTemplate"
              >
                重置
              </button>
              <button
                type="button"
                class="btn btn-sm"
                @click="openInkPinInput"
              >
                固定为模板
              </button>
            </div>
          </div>
          <div class="ink-template-chips" role="radiogroup" aria-label="墨色模板">
            <div
              v-for="tpl in allInkDecayTemplates"
              :key="tpl.id"
              class="ink-tpl-chip"
              :class="{ 'is-active': inkDecayState.activeTemplateId === tpl.id }"
            >
              <button
                type="button"
                class="ink-tpl-select"
                role="radio"
                :aria-checked="inkDecayState.activeTemplateId === tpl.id"
                @click="onInkTemplateSelect(tpl.id)"
              >
                <span class="seg-swatch ink-tpl-swatch" :style="{ background: tpl.swatch }" aria-hidden="true" />
                <span class="ink-tpl-name">{{ tpl.name }}</span>
              </button>
              <button
                v-if="!tpl.builtin"
                type="button"
                class="ink-tpl-del"
                :aria-label="`删除模板 ${tpl.name}`"
                title="删除模板"
                @click.stop="onDeleteCustomInkTemplate(tpl.id, tpl.name)"
              >
                ×
              </button>
            </div>
          </div>
          <div v-if="inkPinningOpen" class="ink-pin-bar">
            <input
              ref="inkPinInputEl"
              v-model="inkPinName"
              type="text"
              class="input ink-pin-input"
              maxlength="24"
              placeholder="输入模板名（留空自动命名）"
              aria-label="模板名称"
              @keydown.enter.prevent="confirmPinInkTemplate"
              @keydown.esc.prevent="cancelPinInkTemplate"
            />
            <button type="button" class="btn btn-primary btn-sm" @click="confirmPinInkTemplate">保存</button>
            <button type="button" class="btn btn-sm" @click="cancelPinInkTemplate">取消</button>
          </div>
        </div>
        <div data-setting-anchor="shape-selector" class="set-row">
          <span class="set-label">外壳形态</span>
          <SegmentedControl
            :model-value="currentIslandShape"
            :options="islandShapeOptions"
            name="island-shape"
            label="外壳形态"
            @update:model-value="onIslandShapeChange"
          />
        </div>
        <div data-setting-anchor="nav-layout-selector" class="set-row">
          <span class="set-label">导航形态</span>
          <SegmentedControl
            :model-value="currentIslandNavLayout"
            :options="islandNavLayoutOptions"
            name="island-nav-layout"
            label="导航形态"
            @update:model-value="onIslandNavLayoutChange"
          />
        </div>
        <slot name="motion" />
      </div>
    </div>

    <!-- 墨融全套参数面板（仅墨融主题显示：实时液态预览 + 配色极性 + 14 项全开放参数两列网格） -->
    <div v-if="isInk" data-setting-anchor="ink-tuning">
      <SettingsDisclosure
        v-model="inkTuningOpen"
        title="墨融调参"
        :summary="inkTuningSummary"
      >
        <div
          class="ink-live-preview"
          role="button"
          tabindex="0"
          aria-label="墨融实时预览，点击触发液态消融"
          @click="inkPreviewBackdropRef?.burst(1.15)"
          @keydown.enter.prevent="inkPreviewBackdropRef?.burst(1.15)"
        >
          <div class="ink-live-preview-card">
            <DecayNeuroBackdrop
              ref="inkPreviewBackdropRef"
              contour-mode="card"
              :radius="10"
              :reduced="state.ui.islandReducedMotion"
            />
            <span class="ink-live-preview-title">墨融实时预览</span>
            <span class="mono-val ink-live-preview-meta">{{ activeInkTemplate.name }}</span>
          </div>
        </div>

        <div class="ink-color-bar">
          <label class="ink-color-chip">
            <span class="ink-color-label">前景</span>
            <input
              type="color"
              class="ink-color-input"
              aria-label="前景色"
              :value="inkDecayState.params.colorFront"
              @input="onInkColorInput('colorFront', $event)"
            />
            <span class="mono-val ink-hex-val">{{ inkDecayState.params.colorFront }}</span>
          </label>
          <label class="ink-color-chip">
            <span class="ink-color-label">墨丝</span>
            <input
              type="color"
              class="ink-color-input"
              aria-label="墨丝色"
              :value="inkDecayState.params.colorMid"
              @input="onInkColorInput('colorMid', $event)"
            />
            <span class="mono-val ink-hex-val">{{ inkDecayState.params.colorMid }}</span>
          </label>
          <label class="ink-color-chip">
            <span class="ink-color-label">底色</span>
            <input
              type="color"
              class="ink-color-input"
              aria-label="画布底色"
              :value="inkDecayState.params.colorBack"
              @input="onInkColorInput('colorBack', $event)"
            />
            <span class="mono-val ink-hex-val">{{ inkDecayState.params.colorBack }}</span>
          </label>
        </div>

        <div class="ink-mode-bar">
          <div class="ink-mode-item">
            <span class="ink-color-label">字色</span>
            <SegmentedControl
              :model-value="inkDecayState.params.toneMode"
              :options="inkToneModeOptions"
              name="ink-tone-mode"
              label="明暗字色"
              @update:model-value="setInkDecayParam('toneMode', $event)"
            />
          </div>
          <div class="ink-mode-item">
            <span class="ink-color-label">作用范围</span>
            <SegmentedControl
              :model-value="inkDecayState.params.decayTarget"
              :options="inkTargetOptions"
              name="ink-decay-target"
              label="作用范围"
              @update:model-value="setInkDecayParam('decayTarget', $event)"
            />
          </div>
        </div>

        <div class="crystal-optics-grid ink-params-grid">
          <label v-for="spec in INK_DECAY_SLIDERS" :key="spec.key" class="crystal-optic-item">
            <span class="crystal-optic-head">
              <span class="crystal-optic-name">{{ spec.label }}</span>
              <span class="mono-val crystal-optic-num">{{ formatInkSliderValue(spec) }}</span>
            </span>
            <input
              type="range"
              class="crystal-optic-range"
              :aria-label="spec.label"
              :min="spec.min"
              :max="spec.max"
              :step="spec.step"
              :value="inkDecayState.params[spec.key]"
              :style="{ '--range-progress': `${((inkDecayState.params[spec.key] - spec.min) / (spec.max - spec.min)) * 100}%` }"
              @input="onInkSliderInput(spec, $event)"
            />
          </label>
        </div>
      </SettingsDisclosure>
    </div>

    <!-- 流晶专属折叠光学微调（默认收起，仅流晶主题显示；内置 4 组预设快捷切换 + 双态透度与全量滑块） -->
    <div v-if="isCrystal" data-setting-anchor="crystal-optics-tuning">
      <SettingsDisclosure
        v-model="crystalOpticsOpen"
        title="光学微调"
        :summary="crystalOpticsSummary"
      >
        <div class="crystal-optics-presets" role="group" aria-label="光学微调预设">
          <button
            v-for="opt in crystalOpticsPresetOptions"
            :key="opt.value"
            type="button"
            class="crystal-preset-btn"
            :class="{ 'is-active': activeGlassOpticsPreset === opt.value }"
            :aria-pressed="activeGlassOpticsPreset === opt.value"
            @click="onCrystalOpticsPresetChange(opt.value)"
          >
            {{ opt.label }}
          </button>
        </div>
        <div class="crystal-backdrop-row" data-setting-anchor="crystal-backdrop-mode">
          <span class="crystal-backdrop-label">玻璃底板</span>
          <SegmentedControl
            :model-value="glassOptics.glassBackdropMode"
            :options="crystalBackdropModeOptions"
            name="crystal-backdrop-mode"
            label="玻璃底板"
            @update:model-value="onCrystalBackdropModeChange"
          />
        </div>
        <div class="crystal-optics-grid">
          <label v-for="spec in visibleCrystalOpticsSliders" :key="spec.key" class="crystal-optic-item">
            <span class="crystal-optic-head">
              <span class="crystal-optic-name">{{ spec.label }}</span>
              <span class="mono-val crystal-optic-num">{{ formatCrystalOptic(spec) }}</span>
            </span>
            <input
              type="range"
              class="crystal-optic-range"
              :min="spec.min"
              :max="spec.max"
              :step="spec.step"
              :value="glassOptics[spec.key]"
              :style="{ '--range-progress': `${((glassOptics[spec.key] - spec.min) / (spec.max - spec.min)) * 100}%` }"
              @input="onCrystalOpticInput(spec.key, $event)"
            />
          </label>
        </div>
        <div class="crystal-optics-foot">
          <button type="button" class="btn btn-sm" @click="resetGlassOptics">重置定版</button>
        </div>
      </SettingsDisclosure>
    </div>

    <!-- 分组 2：停靠与行为 -->
    <div class="sec-group" role="region" aria-label="停靠与行为">
      <div class="sec-title">停靠与行为</div>
      <div class="list-box">
        <div data-setting-anchor="anchor-rail" class="set-row">
          <span class="set-label">停靠位置</span>
          <SegmentedControl
            :model-value="anchor"
            :options="anchorOptions"
            name="island-anchor"
            label="停靠位置"
            @update:model-value="onAnchorChange"
          />
        </div>

        <div class="set-row">
          <label class="set-label" for="island-scale-range">显示缩放</label>
          <div class="slider-wrap" :class="{ 'is-crystal-slider': isCrystal }">
            <LiquidGlassSlider
              v-if="isCrystal"
              v-model="appearance.scale"
              :min="75"
              :max="125"
              :step="5"
              size="md"
              aria-label="显示缩放"
              :aria-valuetext="`${appearance.scale}%`"
            />
            <input
              v-else
              id="island-scale-range"
              v-model.number="appearance.scale"
              class="scale-range"
              :style="{ '--range-progress': `${(appearance.scale - 75) * 2}%` }"
              type="range"
              min="75"
              max="125"
              step="5"
              aria-label="显示缩放"
              :aria-valuetext="`${appearance.scale}%`"
            />
            <span class="mono-val">{{ appearance.scale }}%</span>
          </div>
        </div>

        <div class="set-row">
          <span class="set-label">收起态常驻胶囊</span>
          <MotionSwitch
            :checked="appearance.keepCapsuleVisible"
            label="收起态常驻胶囊"
            @toggle="onToggleKeepCapsuleVisible"
          />
        </div>

        <div class="set-row">
          <span class="set-label">一体式系统舱</span>
          <MotionSwitch
            :checked="state.ui.showSystemBay !== false"
            label="一体式系统舱"
            @toggle="onToggleSystemBay"
          />
        </div>

        <label class="set-row switch-row">
          <span class="set-label">灵动生命感</span>
          <input v-model="appearance.livingMotion" class="sr-only" type="checkbox" />
          <MotionSwitch :checked="appearance.livingMotion" as-decorative />
        </label>

        <label class="set-row switch-row">
          <span class="set-text">
            <span class="set-label">全屏时收为细线</span>
            <span class="set-desc">关闭时自动横向避让鼠标</span>
          </span>
          <input v-model="appearance.avoidFullscreen" class="sr-only" type="checkbox" />
          <MotionSwitch :checked="appearance.avoidFullscreen" as-decorative />
        </label>

        <div data-setting-anchor="privacy-capture" class="row-block">
          <label class="set-row switch-row">
            <span class="set-label">会议 / 录屏隐身</span>
            <input
              v-model="appearance.hideFromCapture"
              class="sr-only"
              type="checkbox"
              :disabled="saving"
            />
            <MotionSwitch :checked="appearance.hideFromCapture" :disabled="saving" as-decorative />
          </label>
          <div
            v-if="appearance.hideFromCapture || state.ui.islandAppearance.hideFromCapture"
            class="privacy-thin-bar"
            role="status"
          >
            <span class="privacy-thin-dot" aria-hidden="true" />
            <span>会议隐身已开启，全窗口生效，可从托盘恢复</span>
          </div>
        </div>
      </div>

      <p v-if="state.ui.islandCaptureError" class="inline-feedback error" role="alert">
        {{ state.ui.islandCaptureError }}。灵动岛已暂时隐藏，请关闭隐身选项或稍后重试。
      </p>
    </div>

    <!-- 分组 3：状态读数 -->
    <div class="sec-group" role="region" aria-label="状态读数">
      <div class="sec-title">状态读数</div>
      <div class="list-box">
        <div data-setting-anchor="telemetry-panel" class="row-block">
          <div class="set-row">
            <span class="set-label">硬件微读数</span>
            <SegmentedControl
              :model-value="appearance.telemetryMode as TelemetryModeValue"
              :options="telemetryModeOptions"
              name="telemetry-mode"
              label="硬件微读数"
              @update:model-value="val => (appearance.telemetryMode = val)"
            />
          </div>

          <GsapPresence
            :initial="state.ui.islandReducedMotion ? false : { opacity: 0, y: -4 }"
            :animate="{ opacity: 1, y: 0 }"
            :exit="state.ui.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }"
            :transition="state.ui.islandReducedMotion ? INSTANT_TRANSITION : activeMotionPreset.popTransition"
          >
            <div v-if="appearance.telemetryMode !== 'off'" key="telemetry-config" class="sub-drawer">
              <div class="sub-drawer-row">
                <span class="sub-drawer-label">显示指标</span>
                <div class="seg seg-wrap" role="group" aria-label="微读数指标">
                  <label class="seg-item" :class="{ 'is-on': appearance.telemetryNet }"><input v-model="appearance.telemetryNet" class="sr-only" type="checkbox" />网速</label>
                  <label class="seg-item" :class="{ 'is-on': appearance.telemetryCpu }"><input v-model="appearance.telemetryCpu" class="sr-only" type="checkbox" />处理器</label>
                  <label class="seg-item" :class="{ 'is-on': appearance.telemetryGpu }"><input v-model="appearance.telemetryGpu" class="sr-only" type="checkbox" />显卡</label>
                  <label class="seg-item" :class="{ 'is-on': appearance.telemetryMemory }"><input v-model="appearance.telemetryMemory" class="sr-only" type="checkbox" />内存</label>
                </div>
              </div>
              <div v-if="appearance.telemetryCpu || appearance.telemetryGpu || appearance.telemetryMemory" class="sub-drawer-row">
                <span class="sub-drawer-label">仪表样式</span>
                <SegmentedControl
                  :model-value="normalizeTelemetryStyle(appearance.telemetryStyle)"
                  :options="telemetryStyleOptions"
                  name="telemetry-style"
                  label="仪表样式"
                  wrap
                  @update:model-value="val => (appearance.telemetryStyle = normalizeTelemetryStyle(val))"
                >
                  <template #preview="{ option }">
                    <TelemetryStyleGlyph :style="option.value as TelemetryStyle" />
                  </template>
                </SegmentedControl>
              </div>
            </div>
          </GsapPresence>

          <div v-if="!validTelemetry" class="sub-drawer-alert" role="alert">
            <span>开启硬件微读数时，请至少选择一项指标。</span>
            <button type="button" class="btn btn-sm" @click="rollbackInvalidDraft(false)">恢复已生效值</button>
          </div>
        </div>

        <div data-setting-anchor="peripheral-battery" class="row-block">
          <label class="set-row switch-row">
            <span class="set-label">无线键鼠电量</span>
            <input v-model="appearance.telemetryPeripherals" class="sr-only" type="checkbox" />
            <MotionSwitch :checked="appearance.telemetryPeripherals" as-decorative />
          </label>
          <div v-if="appearance.telemetryPeripherals && isDesktop" class="peripheral-settings-row">
            <div class="peripheral-settings-list">
              <span v-if="!peripherals.length" class="hint hint-flush">未检测到无线键鼠</span>
              <span v-for="dev in peripherals" :key="dev.id" class="peripheral-pill">
                {{ dev.kind === 'keyboard' ? '键盘' : '鼠标' }} · {{ dev.name }} <strong>{{ dev.percent }}%{{ dev.charging ? '⚡' : '' }}</strong>
              </span>
            </div>
            <button type="button" class="btn btn-sm" :disabled="peripheralsBusy" @click="refreshPeripherals">
              {{ peripheralsBusy ? '读取中…' : '立即检测' }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- 低频折叠区：进阶微调 -->
    <div data-setting-anchor="appearance-tuning">
      <SettingsDisclosure
        title="进阶微调"
        :summary="tuningSummary"
        :model-value="props.tuningOpen"
        @update:model-value="emit('update:tuningOpen', $event)"
      >
        <div class="tuning-rows">
          <div class="set-row">
            <label class="set-label" for="island-hover-ms">展开延时（毫秒）</label>
            <input id="island-hover-ms" v-model.number="hoverMs" class="control control-sm num-input" type="number" min="100" max="2000" />
          </div>
          <div class="set-row">
            <label class="set-label" for="island-leave-ms">收起延时（毫秒）</label>
            <input id="island-leave-ms" v-model.number="leaveMs" class="control control-sm num-input" type="number" min="100" max="4000" />
          </div>
          <div v-if="!validTiming" class="sub-drawer-alert" role="alert">
            <span>展开延时需为 100–2000 毫秒，收起延时需为 100–4000 毫秒，缩放需为 75%–125%。</span>
            <button type="button" class="btn btn-sm" @click="rollbackInvalidDraft(false)">恢复已生效值</button>
          </div>
          <label class="set-row switch-row">
            <span class="set-label">应用网格显示名称</span>
            <input
              :checked="appearance.showAppNames"
              class="sr-only"
              type="checkbox"
              aria-label="应用网格显示名称"
              @change="onToggleShowAppNames(($event.target as HTMLInputElement).checked)"
            />
            <MotionSwitch :checked="appearance.showAppNames" as-decorative />
          </label>
          <label class="set-row switch-row">
            <span class="set-label">光轨舱门</span>
            <input v-model="appearance.webgl" class="sr-only" type="checkbox" />
            <MotionSwitch :checked="appearance.webgl" as-decorative />
          </label>
          <label class="set-row switch-row">
            <span class="set-label">减少动画</span>
            <input v-model="reducedMotion" class="sr-only" type="checkbox" />
            <MotionSwitch :checked="reducedMotion" as-decorative />
          </label>
        </div>

        <div class="tuning-footer">
          <span v-if="failed && feedback" class="error-inline">{{ feedback }}</span>
          <div v-if="isCrystal" class="crystal-restore-slide">
            <LiquidGlassSlideConfirm
              label="右滑恢复默认"
              pending-label="恢复中"
              success-label="已恢复"
              tone="accent"
              compact
              :disabled="saving"
              @confirm="restore"
            />
          </div>
          <button v-else type="button" class="btn btn-sm" :disabled="saving" @click="restore">
            恢复默认
          </button>
        </div>
      </SettingsDisclosure>
    </div>
  </section>
</template>

<style scoped>
.appearance-clean {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.slider-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.slider-wrap.is-crystal-slider {
  width: 210px;
}

.crystal-optics-presets {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  padding: 4px 0 8px;
  margin-bottom: 8px;
  border-bottom: 1px solid var(--w-line, var(--line));
}

.crystal-preset-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: var(--fill, color-mix(in srgb, var(--w-surface, var(--surface)) 72%, transparent));
  color: var(--w-text-2, var(--text-2));
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease);
}

.crystal-preset-btn:hover:not(.is-active) {
  color: var(--w-text, var(--text));
  background: var(--w-hover, var(--hover));
}

.crystal-preset-btn.is-active {
  background: var(--accent-weak);
  border-color: transparent;
  color: var(--accent-ink, var(--accent));
  font-weight: 600;
}

.crystal-backdrop-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 4px 0 8px;
  margin-bottom: 8px;
  border-bottom: 1px solid var(--w-line, var(--line));
}

.crystal-backdrop-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--w-text, var(--text));
  white-space: nowrap;
}

.crystal-optics-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 16px;
  padding: 4px 0 4px;
}

.crystal-optic-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.crystal-optic-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.crystal-optic-name {
  font-size: 12px;
  font-weight: 500;
  color: var(--w-text-2, var(--text-2));
  white-space: nowrap;
}

.crystal-optic-num {
  min-width: auto;
  text-align: right;
}

/* 设置页原生滑块：与灵动岛音量同规格（4px 轨道 / 14px 圆点 / 悬停轨道 6px，无外发光） */
.crystal-optic-range,
.scale-range {
  --range-fill: var(--w-accent, var(--accent));
  -webkit-appearance: none;
  appearance: none;
  display: block;
  height: 20px;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  accent-color: var(--w-accent, var(--accent));
  cursor: pointer;
}
.crystal-optic-range { width: 100%; }
.crystal-optic-range::-webkit-slider-runnable-track,
.scale-range::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 999px;
  box-shadow: none;
  transition: height var(--dur-fast) var(--ease);
  background: linear-gradient(to right, var(--range-fill) 0 var(--range-progress, 50%), var(--surface-3) var(--range-progress, 50%) 100%);
}
.crystal-optic-range::-moz-range-track,
.scale-range::-moz-range-track {
  height: 4px;
  border-radius: 999px;
  box-shadow: none;
  transition: height var(--dur-fast) var(--ease);
  background: linear-gradient(to right, var(--range-fill) 0 var(--range-progress, 50%), var(--surface-3) var(--range-progress, 50%) 100%);
}
.crystal-optic-range::-webkit-slider-thumb,
.scale-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  box-sizing: border-box;
  width: 14px;
  height: 14px;
  margin-top: -5px;
  border: 0;
  border-radius: 50%;
  background: var(--text);
  box-shadow: 0 1px 3px rgb(0 0 0 / 0.24);
  transition: margin-top var(--dur-fast) var(--ease);
}
.crystal-optic-range::-moz-range-thumb,
.scale-range::-moz-range-thumb {
  box-sizing: border-box;
  width: 14px;
  height: 14px;
  border: 0;
  border-radius: 50%;
  background: var(--text);
  box-shadow: 0 1px 3px rgb(0 0 0 / 0.24);
}
.crystal-optic-range:hover::-webkit-slider-runnable-track,
.crystal-optic-range:active::-webkit-slider-runnable-track,
.scale-range:hover::-webkit-slider-runnable-track,
.scale-range:active::-webkit-slider-runnable-track { height: 6px; }
.crystal-optic-range:hover::-moz-range-track,
.crystal-optic-range:active::-moz-range-track,
.scale-range:hover::-moz-range-track,
.scale-range:active::-moz-range-track { height: 6px; }
.crystal-optic-range:hover::-webkit-slider-thumb,
.crystal-optic-range:active::-webkit-slider-thumb,
.scale-range:hover::-webkit-slider-thumb,
.scale-range:active::-webkit-slider-thumb { margin-top: -4px; }
.crystal-optic-range:focus-visible,
.scale-range:focus-visible {
  outline: 2px solid var(--w-accent, var(--accent));
  outline-offset: 2px;
  border-radius: 6px;
}
@media (prefers-reduced-motion: reduce) {
  .crystal-optic-range::-webkit-slider-thumb,
  .scale-range::-webkit-slider-thumb,
  .crystal-optic-range::-webkit-slider-runnable-track,
  .scale-range::-webkit-slider-runnable-track { transition: none; }
}

.crystal-optics-foot {
  display: flex;
  justify-content: flex-end;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--w-line, var(--line));
}

.scale-range { width: 120px; }

.ink-template-row {
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
}

.ink-template-head {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ink-template-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.ink-template-chips {
  width: 100%;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ink-tpl-chip {
  display: inline-flex;
  align-items: center;
  border-radius: 7px;
  border: 1px solid var(--w-line, var(--line));
  background: var(--w-well, var(--well-bg));
  overflow: hidden;
  transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
}

.ink-tpl-chip.is-active {
  border-color: var(--w-accent, var(--accent));
  background: var(--w-accent-weak, var(--accent-weak));
}

.ink-tpl-select {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border: 0;
  background: transparent;
  color: var(--w-text-2, var(--text-2));
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
}

.ink-tpl-chip.is-active .ink-tpl-select {
  color: var(--w-accent-ink, var(--text));
  font-weight: 600;
}

.ink-tpl-swatch {
  box-sizing: border-box;
  border: 1px solid rgba(0, 0, 0, 0.18);
}

.ink-tpl-del {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 26px;
  padding: 0;
  border: 0;
  border-left: 1px solid var(--w-line, var(--line));
  background: transparent;
  color: var(--w-text-3, var(--text-3));
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}

.ink-tpl-del:hover {
  color: var(--danger);
  background: var(--w-hover, var(--hover));
}

.ink-pin-bar {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 2px;
}

.ink-pin-input {
  flex: 1 1 140px;
  min-width: 0;
  height: 28px;
}

.ink-live-preview {
  position: relative;
  display: flex;
  align-items: stretch;
  justify-content: stretch;
  height: 86px;
  padding: 6px;
  margin-bottom: 10px;
  border-radius: 10px;
  overflow: hidden;
  cursor: pointer;
  user-select: none;
}

.ink-live-preview-card {
  position: relative;
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 22px;
  background: transparent;
}

.ink-live-preview-title,
.ink-live-preview-meta {
  position: relative;
  z-index: 1;
  color: var(--w-text, var(--text));
  font-size: 12px;
  font-weight: 600;
}

.ink-live-preview-meta {
  font-weight: 500;
  color: var(--w-text-2, var(--text-2));
}

.ink-color-bar {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
  margin-bottom: 10px;
}

.ink-color-chip {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 5px 8px;
  border-radius: 7px;
  border: 1px solid var(--w-line, var(--line));
  background: var(--w-well, var(--well-bg));
  cursor: pointer;
}

.ink-color-label {
  font-size: 12px;
  color: var(--w-text-2, var(--text-2));
  white-space: nowrap;
}

.ink-color-input {
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid rgba(0, 0, 0, 0.18);
  border-radius: 5px;
  background: transparent;
  cursor: pointer;
  flex: none;
}

.ink-hex-val {
  min-width: 0;
  margin-left: auto;
  font-size: 11px;
  text-transform: lowercase;
}

.ink-mode-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}

.ink-mode-item {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.ink-params-grid {
  margin-top: 2px;
}

.privacy-thin-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 12px 8px;
  border-top: 1px solid var(--w-line, var(--line));
  background: color-mix(in srgb, var(--success) 7%, transparent);
  font-size: 11px;
  color: var(--w-text-2, var(--text-2));
}

.privacy-thin-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--success);
  flex: none;
}

.sub-drawer {
  padding: 8px 12px 8px;
  border-top: 1px solid var(--w-line, var(--line));
  background: color-mix(in srgb, var(--w-well, var(--well-bg)) 50%, transparent);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sub-drawer-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.sub-drawer-label {
  font-size: 12px;
  color: var(--w-text-3, var(--text-3));
  white-space: nowrap;
}

.sub-drawer-alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border-top: 1px solid var(--w-line, var(--line));
  font-size: 12px;
  color: var(--danger);
}

.peripheral-settings-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px 8px;
  border-top: 1px solid var(--w-line, var(--line));
  background: color-mix(in srgb, var(--w-well, var(--well-bg)) 50%, transparent);
  flex-wrap: wrap;
}

.peripheral-settings-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  flex: 1;
  min-width: 160px;
}

.peripheral-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-radius: 999px;
  border: 1px solid var(--w-line, var(--line));
  background: var(--w-surface, var(--surface));
  font-size: 11px;
  color: var(--w-text-2, var(--text-2));
  font-variant-numeric: tabular-nums;
}

.peripheral-pill strong {
  color: var(--w-text, var(--text));
  font-weight: 600;
}

.tuning-rows {
  margin: -10px -14px 0;
}

.tuning-rows > .set-row + .set-row {
  border-top: 1px solid var(--w-line, var(--line));
}

.num-input {
  width: 88px;
  text-align: right;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.tuning-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--w-line, var(--line));
}

.crystal-restore-slide {
  width: 192px;
  flex: none;
}

.error-inline {
  margin-right: auto;
  font-size: 12px;
  color: var(--danger);
}

.sr-only {
  position: absolute;
  top: 0;
  left: 0;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
  pointer-events: none;
}
</style>
