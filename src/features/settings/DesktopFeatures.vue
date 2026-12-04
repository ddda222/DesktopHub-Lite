<script setup lang="ts">
/**
 * 「外观与仪态」核心调校器（DesktopFeatures）：
 * - 顶部直挂 1:1 实时实体仪器拆解中控台（IslandInstrumentBench），点击模型的材质表面 / 左右翼舱 / 底部磁轨 / Orca 环
 *   即可联动切换下方对应调校面板，实现所见即所得「点哪调哪」；
 * - 彻底消灭跨区 sticky 保存条：全部外观、锚点、遥测、避让与隐身开关均走 240ms 轻防抖即时生效，
 *   并在拆解台右上角内联反馈同步状态（不弹独立 Toast 覆盖灵动岛）；
 * - 低频视觉微调（缩放 / 悬停与离开毫秒数 / 光轨 / 减弱动画 / 应用名显示）收纳进带实时 `tabular-nums` 摘要的
 *   `<SettingsDisclosure>` 折叠组件。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import GsapPresence from '@/components/GsapPresence.vue'
import MotionSwitch from '@/components/MotionSwitch.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import ThemedSelect from '@/components/ThemedSelect.vue'
import IslandInstrumentBench from './IslandInstrumentBench.vue'
import SettingsDisclosure from './SettingsDisclosure.vue'
import type { InstrumentZoneId } from './settingsSearchIndex'
import { normalizeTelemetryStyle, type TelemetryStyle } from '@/features/island/telemetryReadout'
import { normalizeNotchAnchor } from '@/features/island/notchPath'
import { Draggable, gsap } from '@/lib/gsapMotion'
import { activeMotionPreset, INSTANT_TRANSITION } from '@/lib/motionPresets'
import {
  ISLAND_SHAPE_DESCRIPTIONS,
  ISLAND_SHAPE_LABELS,
  ISLAND_SHAPES,
  normalizeIslandShape,
  type IslandShape
} from '@/lib/islandShapes'
import {
  defaultIslandAppearance,
  fetchOrcaAccountsSnapshot,
  invokeHost,
  isDesktop,
  listenHost,
  type OrcaAccountsSnapshot,
  type PeripheralBattery,
  type PeripheralBatterySnapshot
} from '@/lib/desktop/desktop'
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
  setIslandShape,
  setKeepCapsuleVisible,
  setOrcaTrackedAccounts,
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
  'jump-orca-full': []
}>()

function cloneAppearanceDraft() {
  const base = { ...defaultIslandAppearance(), ...state.ui.islandAppearance }
  base.orcaTrackedAccountIds = normalizeTrackedAccountIds(base.orcaTrackedAccountIds)
  base.showOrcaAccounts = base.showOrcaAccounts ?? true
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
  ['text', 'bar', 'ring', 'pulse'].includes(normalizeTelemetryStyle(appearance.value.telemetryStyle)) &&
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

const effectiveSyncState = computed<'synced' | 'syncing' | 'error'>(() => {
  if (!validSettings.value) return 'error'
  return syncState.value
})

const effectiveSyncMessage = computed(() => {
  if (!validTiming.value) return '延时或缩放超出允许范围'
  if (!validTelemetry.value) return '开启微读数请至少选一项指标'
  return syncMessage.value
})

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

function onBenchRetryOrRollback(): void {
  if (!validSettings.value) {
    rollbackInvalidDraft(true)
    return
  }
  void save()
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

/** 快捷切换胶囊 Orca 双账号环显示，统一走原子增量通道 `setOrcaTrackedAccounts`。 */
async function onToggleShowOrcaQuick(): Promise<void> {
  const next = !appearance.value.showOrcaAccounts
  appearance.value.showOrcaAccounts = next
  const ok = await setOrcaTrackedAccounts(
    state.ui.islandAppearance.orcaTrackedAccountIds ?? [],
    next
  )
  if (!ok) {
    appearance.value.showOrcaAccounts = state.ui.islandAppearance.showOrcaAccounts ?? true
  }
}

const currentIslandShape = computed<IslandShape>(() => normalizeIslandShape(state.ui.islandShape))
const islandShapeOptions: { value: IslandShape; label: string }[] = ISLAND_SHAPES.map(value => ({
  value,
  label: ISLAND_SHAPE_LABELS[value]
}))
function onIslandShapeChange(val: string): void {
  setIslandShape(normalizeIslandShape(val))
}

/** 点击 Bento「尺寸缩放」芯片切换下方折叠区，由关转开时平滑定位到视口内。 */
function toggleTuningFromChip(): void {
  const next = !props.tuningOpen
  emit('update:tuningOpen', next)
  if (next) {
    void nextTick(() => {
      document
        .querySelector<HTMLElement>('[data-setting-anchor="appearance-tuning"]')
        ?.scrollIntoView({
          behavior: state.ui.islandReducedMotion ? 'auto' : 'smooth',
          block: 'nearest'
        })
    })
  }
}

const telemetryModeOptions = [
  { value: 'smart', label: '智能浮现（流量或高占用时显示）' },
  { value: 'always', label: '常驻显示（替代时间）' },
  { value: 'off', label: '关闭' }
] as const

const telemetryStyleOptions: { value: TelemetryStyle; label: string }[] = [
  { value: 'bar', label: '能量微条' },
  { value: 'ring', label: '双环仪表' },
  { value: 'pulse', label: '律动格栅' },
  { value: 'text', label: '跳字精简' }
]

const peripherals = ref<PeripheralBattery[]>([])
const peripheralsBusy = ref(false)
const orcaSnapshot = ref<OrcaAccountsSnapshot | null>(null)
let stopPeripherals: (() => void) | null = null
let stopOrcaAccounts: (() => void) | null = null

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
  const parts = [`${Math.round(appearance.value.scale)}%`, `${hoverMs.value}/${leaveMs.value}ms`]
  if (reducedMotion.value) parts.push('减弱动画')
  else if (!appearance.value.webgl) parts.push('光轨关')
  return parts.join(' · ')
})

const orcaAccountCount = computed(() =>
  isDesktop ? (orcaSnapshot.value?.accounts.length ?? 0) : 2
)

/* ---------- 底部磁轨停靠锚点 Draggable ---------- */
const anchorTrackEl = ref<HTMLElement | null>(null)
const anchorPuckEl = ref<HTMLElement | null>(null)
let anchorDraggable: Draggable | null = null

function anchorToIndex(pos: string): number {
  return pos === 'left' ? 0 : pos === 'right' ? 2 : 1
}

function indexToAnchor(idx: number): 'left' | 'center' | 'right' {
  return idx <= 0 ? 'left' : idx >= 2 ? 'right' : 'center'
}

function positionAnchorPuck(pos: string, animate = true): void {
  const track = anchorTrackEl.value
  const puck = anchorPuckEl.value
  if (!track || !puck) return
  const maxX = Math.max(0, track.clientWidth - puck.offsetWidth - 8)
  const targetX = pos === 'left' ? 0 : pos === 'right' ? maxX : Math.round(maxX / 2)
  if (!animate || state.ui.islandReducedMotion) {
    gsap.set(puck, { x: targetX })
  } else {
    const spec = activeMotionPreset.value.pill
    gsap.to(puck, { x: targetX, duration: spec.duration, ease: spec.ease, overwrite: 'auto' })
  }
}

function selectAnchorSlot(pos: 'left' | 'center' | 'right'): void {
  anchor.value = pos
  positionAnchorPuck(pos, true)
}

function setupAnchorRail(): void {
  const track = anchorTrackEl.value
  const puck = anchorPuckEl.value
  if (!track || !puck) return
  anchorDraggable?.kill()
  const maxX = Math.max(0, track.clientWidth - puck.offsetWidth - 8)
  positionAnchorPuck(anchor.value, false)
  anchorDraggable = Draggable.create(puck, {
    type: 'x',
    bounds: { minX: 0, maxX },
    inertia: true,
    edgeResistance: 0.65,
    snap: {
      x: (endVal: number) => {
        const m = Math.max(0, track.clientWidth - puck.offsetWidth - 8)
        const pts = [0, Math.round(m / 2), m]
        return pts.reduce((best, p) => (Math.abs(p - endVal) < Math.abs(best - endVal) ? p : best), pts[0])
      }
    },
    onThrowComplete() {
      const m = Math.max(1, track.clientWidth - puck.offsetWidth - 8)
      const ratio = this.x / m
      anchor.value = indexToAnchor(ratio < 0.3 ? 0 : ratio > 0.7 ? 2 : 1)
    },
    onDragEnd() {
      if (!this.tween) {
        const m = Math.max(1, track.clientWidth - puck.offsetWidth - 8)
        const ratio = this.x / m
        const next = indexToAnchor(ratio < 0.3 ? 0 : ratio > 0.7 ? 2 : 1)
        anchor.value = next
        positionAnchorPuck(next, true)
      }
    }
  })[0] ?? null
}

watch(anchor, val => {
  if (!anchorDraggable?.isDragging && !anchorDraggable?.isThrowing) {
    positionAnchorPuck(val, true)
  }
})

watch(
  () => props.activeZone,
  zone => {
    if (zone === 'rail') {
      void nextTick(() => setupAnchorRail())
    }
  },
  { flush: 'post' }
)

function loadLiveStatus(): void {
  if (!isDesktop) return
  void invokeHost<PeripheralBatterySnapshot>('peripheral_batteries')
    .then(snap => { peripherals.value = snap.devices })
    .catch(() => {})
  void fetchOrcaAccountsSnapshot()
    .then(snap => { if (snap) orcaSnapshot.value = snap })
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
  if (props.activeZone === 'rail') setupAnchorRail()
  window.addEventListener('pagehide', handlePageHideOrUnload)
  window.addEventListener('beforeunload', handlePageHideOrUnload)
  document.addEventListener('visibilitychange', handleVisibilityChange)
  if (isDesktop) {
    void listenHost<PeripheralBatterySnapshot>('island-peripherals', snap => {
      if (!disposed) peripherals.value = snap.devices
    }).then(off => { if (disposed) off(); else stopPeripherals = off }).catch(() => {})
    void listenHost<OrcaAccountsSnapshot>('island-orca-accounts', snap => {
      if (!disposed) orcaSnapshot.value = snap
    }).then(off => { if (disposed) off(); else stopOrcaAccounts = off }).catch(() => {})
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
  anchorDraggable?.kill()
  anchorDraggable = null
  stopPeripherals?.()
  stopPeripherals = null
  stopOrcaAccounts?.()
  stopOrcaAccounts = null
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
  <section class="features workbench-appearance" aria-label="灵动岛外观与仪态中控台">
    <!-- 1:1 实时实体仪器拆解中控台 -->
    <IslandInstrumentBench
      :active-zone="props.activeZone"
      :theme="state.settings.theme"
      :shape="currentIslandShape"
      :anchor="normalizeNotchAnchor(anchor)"
      :appearance="appearance"
      :sync-state="effectiveSyncState"
      :sync-message="effectiveSyncMessage"
      :retry-label="!validSettings ? '恢复已生效值' : '重试'"
      :orca-account-count="orcaAccountCount"
      :peripheral-count="peripherals.length"
      @update:active-zone="emit('update:activeZone', $event)"
      @retry-sync="onBenchRetryOrRollback"
    />

    <!-- 热区 1：材质表面（Bento 非对称主次编排：主题大卡 + 形态/动态/隐身与快捷状态组合） -->
    <div v-show="props.activeZone === 'surface'" class="zone-panel surface-bento" role="tabpanel" aria-label="材质表面设置">
      <!-- Bento 主大卡：显示主题（两行互斥）与灵动岛外壳形态 -->
      <div class="bento-card bento-hero" data-setting-anchor="theme-selector">
        <slot />
        <div data-setting-anchor="shape-selector" class="bento-sub-block">
          <div class="set-row set-row-stack bento-row-clean">
            <span class="set-text">
              <span class="set-label">灵动岛外壳形态</span>
              <span class="set-desc">{{ ISLAND_SHAPE_DESCRIPTIONS[currentIslandShape] }}</span>
            </span>
            <SegmentedControl
              :model-value="currentIslandShape"
              :options="islandShapeOptions"
              name="island-shape"
              label="灵动岛形态"
              @update:model-value="onIslandShapeChange"
            />
          </div>
        </div>
      </div>

      <!-- Bento 非对称双列次卡：左宽卡放动态节奏 + 快捷尺寸/停靠直达，右紧凑卡放会议隐身 -->
      <div class="bento-split-row">
        <div class="bento-card bento-major">
          <slot name="motion" />
          <div class="bento-quick-specs">
            <button
              type="button"
              class="spec-chip"
              :class="{ 'is-active': props.tuningOpen }"
              :aria-expanded="props.tuningOpen"
              title="点击展开或收起缩放与延时设置"
              @click="toggleTuningFromChip"
            >
              <span class="spec-chip-label">尺寸缩放</span>
              <strong class="spec-chip-val">{{ appearance.scale }}%</strong>
            </button>
            <button
              type="button"
              class="spec-chip"
              title="点击前往底部磁轨调整停靠边与避让"
              @click="emit('update:activeZone', 'rail')"
            >
              <span class="spec-chip-label">停靠与避让</span>
              <strong class="spec-chip-val">
                {{ anchor === 'left' ? '左上' : anchor === 'right' ? '右上' : '居中' }} · {{ appearance.avoidFullscreen ? '细线' : '方案 A' }}
              </strong>
            </button>
          </div>
        </div>

        <div
          data-setting-anchor="privacy-capture"
          class="bento-card bento-minor privacy-capture-card"
          :class="{ 'is-armed': appearance.hideFromCapture || state.ui.islandAppearance.hideFromCapture }"
        >
          <label class="set-row switch-row privacy-capture-row">
            <span class="set-text">
              <span class="set-label">会议/录屏隐身（防共享屏幕与截图）</span>
              <span class="set-desc">开启后灵动岛、设置窗口及所有子窗在共享屏幕、录屏与截图中同时隐身；本机屏幕仍正常可见。</span>
            </span>
            <input
              v-model="appearance.hideFromCapture"
              class="sr-only"
              type="checkbox"
              :disabled="saving"
              aria-describedby="capture-scope"
            />
            <MotionSwitch :checked="appearance.hideFromCapture" :disabled="saving" as-decorative />
          </label>
          <div
            v-if="appearance.hideFromCapture || state.ui.islandAppearance.hideFromCapture"
            class="privacy-status-banner"
            role="status"
          >
            <span class="privacy-status-dot" aria-hidden="true" />
            <span class="privacy-status-copy">
              会议隐身已开启：灵动岛、设置窗口、翻译窗与预览窗均已从共享屏幕与截图中隐藏；远程操作时可通过托盘重新打开设置恢复。
            </span>
          </div>
        </div>
      </div>

      <p v-if="state.ui.islandCaptureError" class="inline-feedback error" role="alert">
        {{ state.ui.islandCaptureError }}。灵动岛已暂时隐藏，请关闭隐藏选项或点击重试。
      </p>
    </div>

    <!-- 热区 2：左右翼舱（硬件微读数 + 无线键鼠电量） -->
    <div v-show="props.activeZone === 'wings'" class="zone-panel" role="tabpanel" aria-label="左右翼舱设置">
      <div data-setting-anchor="telemetry-panel" class="card zone-card">
        <div class="set-row set-row-stack">
          <span class="set-text">
            <span class="set-label">胶囊硬件微读数</span>
            <span class="set-desc">在收起态胶囊翼舱展示网速与硬件负载；最大化细线态自动休眠停采。</span>
          </span>
          <div class="telemetry-select-wrap">
            <ThemedSelect
              v-model="appearance.telemetryMode"
              :options="telemetryModeOptions"
              aria-label="胶囊微读数显示模式"
            />
          </div>
        </div>

        <GsapPresence
          :initial="state.ui.islandReducedMotion ? false : { opacity: 0, y: -4 }"
          :animate="{ opacity: 1, y: 0 }"
          :exit="state.ui.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }"
          :transition="state.ui.islandReducedMotion ? INSTANT_TRANSITION : activeMotionPreset.popTransition"
        >
          <div v-if="appearance.telemetryMode !== 'off'" key="telemetry-config" class="telemetry-config">
            <div class="seg" role="group" aria-label="微读数指标">
              <label class="seg-item" :class="{ 'is-on': appearance.telemetryNet }"><input v-model="appearance.telemetryNet" class="sr-only" type="checkbox" />实时网速</label>
              <label class="seg-item" :class="{ 'is-on': appearance.telemetryCpu }"><input v-model="appearance.telemetryCpu" class="sr-only" type="checkbox" />处理器占用</label>
              <label class="seg-item" :class="{ 'is-on': appearance.telemetryGpu }"><input v-model="appearance.telemetryGpu" class="sr-only" type="checkbox" />显卡占用</label>
              <label class="seg-item" :class="{ 'is-on': appearance.telemetryMemory }"><input v-model="appearance.telemetryMemory" class="sr-only" type="checkbox" />内存占用</label>
            </div>
            <div v-if="appearance.telemetryCpu || appearance.telemetryGpu || appearance.telemetryMemory" class="telemetry-style-row">
              <span class="field-label">仪表视觉风格</span>
              <SegmentedControl
                :model-value="normalizeTelemetryStyle(appearance.telemetryStyle)"
                :options="telemetryStyleOptions"
                name="telemetry-style"
                label="处理器、显卡与内存微读数样式"
                @update:model-value="val => (appearance.telemetryStyle = normalizeTelemetryStyle(val))"
              />
            </div>
            <p class="hint telemetry-hint">
              {{ appearance.telemetryMode === 'smart'
                ? '平时保持简洁时间；当网速 ≥ 64 KB/s、处理器 ≥ 35%、显卡 ≥ 40% 或内存 ≥ 80% 时自动切为读数，回落后保持 3 秒平滑收回。'
                : '胶囊收起时常驻显示所选指标；全屏细线态自动休眠停止采集。' }}
            </p>
          </div>
        </GsapPresence>
        <div v-if="!validTelemetry" class="inline-feedback error validation-feedback-row" role="alert">
          <span>开启胶囊微读数时，请至少勾选一项系统指标。</span>
          <button type="button" class="btn btn-sm" @click="rollbackInvalidDraft(false)">恢复已生效值</button>
        </div>
      </div>

      <div data-setting-anchor="peripheral-battery" class="card zone-card">
        <label class="set-row switch-row">
          <span class="set-text">
            <span class="set-label">无线键鼠电量与低电预警</span>
            <span class="set-desc">每 60 秒低频读取无线键盘/鼠标电量（支持罗技 HID++ 2.0、VGN 2.4G 与标准蓝牙键鼠），低电自动标红提醒。</span>
          </span>
          <input v-model="appearance.telemetryPeripherals" class="sr-only" type="checkbox" />
          <MotionSwitch :checked="appearance.telemetryPeripherals" as-decorative />
        </label>
        <div v-if="appearance.telemetryPeripherals && isDesktop" class="peripheral-settings-row">
          <div class="peripheral-settings-list">
            <span v-if="!peripherals.length" class="hint hint-flush">暂未检测到支持上报电量的无线键鼠（若外设正在休眠，轻按按键唤醒后点击检测）</span>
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

    <!-- 热区 3：底部磁轨（停靠锚点 + 胶囊常驻 + 全屏避让与方案 A 说明） -->
    <div v-show="props.activeZone === 'rail'" class="zone-panel" role="tabpanel" aria-label="底部磁轨与避让设置">
      <div data-setting-anchor="anchor-rail" class="card zone-card">
        <div class="set-row set-row-stack">
          <span class="set-text">
            <span class="set-label">停靠锚点磁吸轨</span>
            <span class="set-desc">支持点击槽位或拖拽滑块磁吸停靠；靠左/靠右贴顶形态会自动收平贴屏侧耳翼。</span>
          </span>
          <div ref="anchorTrackEl" class="anchor-rail" role="radiogroup" aria-label="停靠位置">
            <button
              v-for="slot in ([['left', '左上'], ['center', '顶部居中'], ['right', '右上']] as const)"
              :key="slot[0]"
              type="button"
              class="anchor-slot"
              role="radio"
              :aria-checked="anchor === slot[0]"
              :class="{ 'is-active': anchor === slot[0] }"
              @click="selectAnchorSlot(slot[0])"
            >
              <span>{{ slot[1] }}</span>
            </button>
            <span ref="anchorPuckEl" class="anchor-puck" aria-hidden="true">
              <i />{{ anchorToIndex(anchor) === 0 ? '左上' : anchorToIndex(anchor) === 2 ? '右上' : '居中' }}
            </span>
          </div>
        </div>

        <div class="set-row">
          <span class="set-text">
            <span class="set-label">收起态胶囊常驻显示</span>
            <span class="set-desc">开启后普通与最大化窗口下保持完整胶囊可见；与顶栏快捷按钮和右键菜单实时同步。</span>
          </span>
          <MotionSwitch
            :checked="appearance.keepCapsuleVisible"
            label="收起态胶囊常驻显示"
            @toggle="onToggleKeepCapsuleVisible"
          />
        </div>

        <label class="set-row switch-row">
          <span class="set-text">
            <span class="set-label">最大化或全屏时收为细线</span>
            <span class="set-desc">开启后在最大化/全屏窗口顶沿收为极细条，悬停驻留展开；关闭则自动启用下方「方案 A 左右横向避让」。</span>
          </span>
          <input v-model="appearance.avoidFullscreen" class="sr-only" type="checkbox" />
          <MotionSwitch :checked="appearance.avoidFullscreen" as-decorative />
        </label>

        <div class="dodge-callout" :class="{ 'is-active': !appearance.avoidFullscreen }">
          <strong>{{ appearance.avoidFullscreen ? '当前模式：顶部细线避让' : '当前模式：方案 A · 左右横向滑开避让' }}</strong>
          <p class="hint hint-flush">
            {{
              appearance.avoidFullscreen
                ? '最大化或全屏时胶囊收为 3px 隐形细线；若希望始终保持完整胶囊且不挡浏览器标签页，可关闭上方开关切换至方案 A 横向避让。'
                : '当浏览器或最大化窗口顶栏按钮被胶囊挡住时，指针靠近胶囊会顺滑横向滑开 180ms 避让；到达屏幕边缘时自动启用安全点击穿透，离开后平滑回位。'
            }}
          </p>
        </div>
      </div>
    </div>

    <!-- 热区 4：Orca 环快捷调校与完整管理入口 -->
    <div v-show="props.activeZone === 'orca'" class="zone-panel" role="tabpanel" aria-label="Orca 双账号同屏看板快捷设置">
      <div class="card zone-card">
        <div class="set-row">
          <span class="set-text">
            <span class="set-label">胶囊显示 Orca 双账号状态环</span>
            <span class="set-desc">Orca 双账号同屏看板：开启后可在灵动岛胶囊右侧实时呈现双账号配额同心环，悬停或点击即可岛内无头切号。</span>
          </span>
          <MotionSwitch
            :checked="appearance.showOrcaAccounts"
            label="胶囊显示 Orca 双账号状态环"
            @toggle="onToggleShowOrcaQuick"
          />
        </div>
        <div class="set-row">
          <span class="set-text">
            <span class="set-label">置顶对比账号、审批与智能体脉冲</span>
            <span class="set-desc">当前已检测到 {{ orcaAccountCount }} 个本机托管账号；可在「通知与智能体」中挑选置顶对比账号并管理 Codex / DSH / Orca 接入。</span>
          </span>
          <button type="button" class="btn btn-sm" @click="emit('jump-orca-full')">
            前往通知与智能体
          </button>
        </div>
      </div>
    </div>

    <!-- 低频视觉与行为微调统一收纳进带 tabular-nums 实时摘要的折叠组件 -->
    <div data-setting-anchor="appearance-tuning">
      <SettingsDisclosure
        title="缩放比例、悬停延时与进阶行为"
        description="调整显示尺寸、展开/收起延时、边缘光轨、减弱动画与捕获作用域说明"
        :summary="tuningSummary"
        :model-value="props.tuningOpen"
        @update:model-value="emit('update:tuningOpen', $event)"
      >
        <div class="field-grid tuning-grid">
          <label class="field field-wide">
            <span class="field-label">显示大小 <output>{{ appearance.scale }}%</output></span>
            <input
              v-model.number="appearance.scale"
              class="size-slider"
              type="range"
              min="75"
              max="125"
              step="5"
              :style="{ '--volume-progress': `${Math.max(0, Math.min(100, ((appearance.scale - 75) / 50) * 100))}%` }"
              aria-label="灵动岛显示大小"
              :aria-valuetext="`${appearance.scale}%`"
            />
          </label>
          <label class="field">
            <span class="field-label">展开延时（毫秒）</span>
            <input v-model.number="hoverMs" class="control" type="number" min="100" max="2000" />
          </label>
          <label class="field">
            <span class="field-label">收起延时（毫秒）</span>
            <input v-model.number="leaveMs" class="control" type="number" min="100" max="4000" />
          </label>
        </div>
        <div v-if="!validTiming" class="inline-feedback error validation-feedback-row" role="alert">
          <span>展开延时需为 100–2000 毫秒，收起延时需为 100–4000 毫秒，大小需为 75%–125%。</span>
          <button type="button" class="btn btn-sm" @click="rollbackInvalidDraft(false)">恢复已生效值</button>
        </div>

        <div class="set-row">
          <span class="set-text">
            <span class="set-label">应用网格显示名称</span>
            <span class="set-desc">关闭后仅显示紧凑应用图标，悬停图标时查看完整名称。</span>
          </span>
          <MotionSwitch
            :checked="appearance.showAppNames"
            label="应用网格显示名称"
            @toggle="appearance.showAppNames = !appearance.showAppNames"
          />
        </div>
        <label class="set-row switch-row">
          <span class="set-text">
            <span class="set-label">光轨舱门</span>
            <span class="set-desc">沿边缘巡光，展开时向两侧分流，正文保持实底；静默期零空转。</span>
          </span>
          <input v-model="appearance.webgl" class="sr-only" type="checkbox" />
          <MotionSwitch :checked="appearance.webgl" as-decorative />
        </label>
        <label class="set-row switch-row">
          <span class="set-text">
            <span class="set-label">减少动画</span>
            <span class="set-desc">停用动态水波与光效动画，保留清晰光学边框与即时切换。</span>
          </span>
          <input v-model="reducedMotion" class="sr-only" type="checkbox" />
          <MotionSwitch :checked="reducedMotion" as-decorative />
        </label>

        <p id="capture-scope" class="hint">
          隐身捕获说明：全窗口生效（涵盖灵动岛、设置窗口、独立翻译窗、图片预览/钉图窗及新建子窗）；依赖 Windows 10 2004 及以上系统的显示亲和度支持。
        </p>
        <div class="tuning-footer">
          <span class="hint hint-flush">
            {{ isDesktop
              ? (state.ui.islandAppearance.hideFromCapture ? '当前已应用：会议隐身已开启' : '当前已应用：允许捕获桌面窗体')
              : '网页预览态仅作用于当前会话' }}
          </span>
          <button type="button" class="btn btn-sm" :disabled="saving" @click="restore">
            恢复外观默认值
          </button>
        </div>
      </SettingsDisclosure>
    </div>
  </section>
</template>

<style scoped>
.workbench-appearance {
  display: flex;
  flex-direction: column;
}

.zone-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.bento-card {
  padding: 14px 16px;
  border-radius: var(--bench-radius, 12px);
  background: var(--surface-2);
  border: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.bento-hero :deep(.card) {
  border-top: 0;
}

.bento-hero :deep(.theme-rows-block) {
  padding-top: 0;
  padding-bottom: 12px;
}

.bento-sub-block {
  min-width: 0;
}

.bento-row-clean {
  padding: 0;
  border-bottom: 0;
}

.bento-split-row {
  display: grid;
  grid-template-columns: minmax(0, 1.32fr) minmax(0, 1fr);
  gap: 12px;
  align-items: stretch;
}

.bento-major,
.bento-minor {
  justify-content: space-between;
}

.bento-major :deep(.set-row) {
  padding: 0;
  border-bottom: 0;
}

.bento-quick-specs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--line);
}

.spec-chip {
  flex: 1 1 110px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 7px 10px;
  border-radius: var(--ctrl-radius, 8px);
  border: 1px solid transparent;
  background: var(--well-bg);
  text-align: left;
  cursor: pointer;
  transition: background 120ms ease-out, border-color 120ms ease-out;
}

.spec-chip:hover {
  background: var(--hover);
  border-color: var(--line-strong);
}

.spec-chip.is-active {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, var(--well-bg));
}

.spec-chip-label {
  font-size: 10.5px;
  color: var(--text-3);
}

.spec-chip-val {
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

.zone-card {
  margin-top: 0;
  padding: 4px 16px;
  border: 1px solid var(--line);
  border-radius: var(--bench-radius, 12px);
  background: var(--surface-2);
}

.zone-card > .set-row:last-child,
.zone-card > .peripheral-settings-row:last-child {
  border-bottom: 0;
}

/* .win 含 158px/112px 侧栏与面板内边距，700px 以下（内容区 < ~494px）提前平滑退回单列，杜绝右卡文字被压窄 */
@container settings (max-width: 700px) {
  .bento-split-row {
    grid-template-columns: 1fr;
  }
}

.validation-feedback-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.telemetry-select-wrap {
  width: min(320px, 100%);
}

.anchor-rail {
  position: relative;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: center;
  width: 100%;
  height: 40px;
  padding: 4px;
  border-radius: var(--ctrl-radius, 11px);
  background: var(--well-bg, var(--surface-2));
  border: 1px solid var(--line);
  box-shadow: var(--well-shadow, none);
  overflow: hidden;
}

.anchor-slot {
  position: relative;
  z-index: 1;
  height: 100%;
  font-size: 12px;
  color: var(--text-3);
  border-radius: 8px;
  transition: color 140ms ease;
}

.anchor-slot.is-active {
  color: transparent;
}

.anchor-puck {
  position: absolute;
  top: 4px;
  left: 4px;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  width: calc((100% - 8px) / 3);
  height: 30px;
  border-radius: 8px;
  background: var(--tile-surface, var(--surface));
  border: 1px solid var(--line-strong);
  box-shadow: var(--tile-shadow, 0 2px 6px rgb(0 0 0 / .14));
  color: var(--text);
  font-size: 12px;
  font-weight: 650;
  cursor: grab;
  user-select: none;
  touch-action: none;
}

.anchor-puck i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
}

.dodge-callout {
  margin: 10px 0 4px;
  padding: 10px 12px;
  border-radius: var(--ctrl-radius, 10px);
  border: 1px solid var(--line);
  background: var(--well-bg, var(--surface-2));
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.dodge-callout.is-active {
  border-color: color-mix(in srgb, var(--accent, var(--text)) 42%, var(--line));
  background: color-mix(in srgb, var(--accent, var(--text)) 8%, var(--well-bg, var(--surface-2)));
}

.dodge-callout strong {
  font-size: 12.5px;
  color: var(--text);
}

.telemetry-config {
  padding: 10px 0 12px;
  border-bottom: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
}

.telemetry-style-row {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}

.telemetry-hint {
  margin: 0;
}

.peripheral-settings-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 0 10px;
  border-bottom: 1px solid var(--line);
  flex-wrap: wrap;
}

.peripheral-settings-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  flex: 1;
  min-width: 180px;
}

.peripheral-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  font-size: 11.5px;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}

.peripheral-pill strong {
  color: var(--text);
  font-weight: 700;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.size-slider {
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  min-width: 0;
  height: 36px;
  margin: 0;
  background: transparent;
  accent-color: var(--accent);
  cursor: pointer;
}

.size-slider::-webkit-slider-runnable-track {
  height: 6px;
  border-radius: 99px;
  background: linear-gradient(
    to right,
    var(--accent) 0 var(--volume-progress, 50%),
    var(--surface-3) var(--volume-progress, 50%) 100%
  );
  box-shadow: inset 0 0 0 1px var(--line);
}

.size-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  box-sizing: border-box;
  width: 16px;
  height: 16px;
  margin-top: -5px;
  border-radius: 50%;
  border: 2px solid var(--accent);
  background: var(--surface);
  box-shadow: 0 1px 3px rgb(0 0 0 / .24);
  transition: transform 120ms ease-out;
}

.size-slider:hover::-webkit-slider-thumb,
.size-slider:active::-webkit-slider-thumb {
  transform: scale(1.1);
}

.size-slider::-moz-range-track {
  height: 6px;
  border-radius: 99px;
  background: linear-gradient(
    to right,
    var(--accent) 0 var(--volume-progress, 50%),
    var(--surface-3) var(--volume-progress, 50%) 100%
  );
  box-shadow: inset 0 0 0 1px var(--line);
}

.size-slider::-moz-range-thumb {
  box-sizing: border-box;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 2px solid var(--accent);
  background: var(--surface);
  box-shadow: 0 1px 3px rgb(0 0 0 / .24);
}

.field-label output {
  float: right;
  color: var(--text);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.tuning-grid {
  margin: 10px 0 8px;
}

.tuning-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--line);
}

.privacy-capture-card {
  transition: background 150ms ease, border-color 150ms ease;
}

.privacy-capture-card.is-armed {
  border-color: color-mix(in srgb, var(--success) 40%, var(--line));
}

.privacy-capture-row {
  padding: 0;
  border-bottom: 0;
  align-items: flex-start;
}

.privacy-status-banner {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--ctrl-radius, 8px);
  border: 1px solid color-mix(in srgb, var(--success) 32%, var(--line));
  background: var(--success-weak);
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text);
}

.privacy-status-dot {
  flex: none;
  width: 7px;
  height: 7px;
  margin-top: 6px;
  border-radius: 50%;
  background: var(--success);
  box-shadow: 0 0 0 3px var(--success-weak);
}

.privacy-status-copy {
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
