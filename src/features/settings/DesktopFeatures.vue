<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import GsapPresence from '@/components/GsapPresence.vue'
import MotionSaveButton from '@/components/MotionSaveButton.vue'
import MotionSwitch from '@/components/MotionSwitch.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import ThemedSelect from '@/components/ThemedSelect.vue'
import { normalizeTelemetryStyle, type TelemetryStyle } from '@/features/island/telemetryReadout'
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
  refreshOrcaAccounts,
  type OrcaAccountItem,
  type OrcaAccountQuota,
  type OrcaAccountsSnapshot,
  type PeripheralBattery,
  type PeripheralBatterySnapshot
} from '@/lib/desktop/desktop'
import {
  MAX_TRACKED_ORCA_ACCOUNTS,
  normalizeTrackedAccountIds,
  resolveDisplayedOrcaAccounts,
  toggleTrackedAccountId
} from '@/features/settings/orcaAccountSelection'
import { pushToast, setIslandShape, setKeepCapsuleVisible, state } from '@/store'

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
const justSaved = ref(false)
let savedResetTimer: number | null = null
const feedback = ref('')
const failed = ref(false)
watch(saving, (busy, wasBusy) => {
  if (busy) {
    justSaved.value = false
    return
  }
  if (wasBusy && !failed.value) {
    justSaved.value = true
    if (savedResetTimer !== null) window.clearTimeout(savedResetTimer)
    savedResetTimer = window.setTimeout(() => { justSaved.value = false; savedResetTimer = null }, 1200)
  }
})
onBeforeUnmount(() => {
  if (savedResetTimer !== null) window.clearTimeout(savedResetTimer)
})
const signature = () => JSON.stringify([appearance.value, anchor.value, hoverMs.value, leaveMs.value, reducedMotion.value])
const applied = ref(signature())
const dirty = computed(() => signature() !== applied.value)
const emit = defineEmits<{ 'dirty-change': [value: boolean] }>()
watch(() => dirty.value || saving.value, value => emit('dirty-change', value), { immediate: true })
function discardDraft(): void {
  appearance.value = cloneAppearanceDraft()
  anchor.value = state.ui.islandAnchor; hoverMs.value = state.ui.islandHoverMs; leaveMs.value = state.ui.islandLeaveMs
  reducedMotion.value = state.ui.islandReducedMotion; applied.value = signature(); feedback.value = ''; failed.value = false
  orcaReplaceHint.value = ''
}
watch(() => JSON.stringify([state.ui.islandAppearance, state.ui.islandAnchor, state.ui.islandHoverMs, state.ui.islandLeaveMs, state.ui.islandReducedMotion]), () => { if (!dirty.value && !saving.value) discardDraft() })
watch(() => state.ui.islandAppearance.motion, motion => {
  if (dirty.value) appearance.value.motion = motion
  else if (!saving.value) discardDraft()
})
// 同步顶栏或右键菜单触发的胶囊常驻状态，不干扰其它未保存表单草稿
watch(() => state.ui.islandAppearance.keepCapsuleVisible, keepVisible => {
  const next = Boolean(keepVisible)
  if (dirty.value) {
    appearance.value.keepCapsuleVisible = next
  } else if (!saving.value) {
    appearance.value.keepCapsuleVisible = next
    applied.value = signature()
  }
})
/** 即时切换收起态胶囊常驻显示，失败时回滚本地视图状态。 */
async function onToggleKeepCapsuleVisible(): Promise<void> {
  const next = !appearance.value.keepCapsuleVisible
  const wasDirty = dirty.value
  appearance.value.keepCapsuleVisible = next
  if (!wasDirty && !saving.value) applied.value = signature()
  const ok = await setKeepCapsuleVisible(next)
  if (!ok) {
    appearance.value.keepCapsuleVisible = Boolean(state.ui.islandAppearance.keepCapsuleVisible)
    if (!wasDirty && !saving.value) applied.value = signature()
  }
}
const wechatBusy = ref(false)
const startupBusy = ref(false)
const startupError = ref('')
interface StartupStatusPayload {
  enabled: boolean
  conflict: boolean
  stale?: boolean
  systemDisabled?: boolean
  configuredPath?: string | null
  configuredEnabled?: boolean
}
const startup = ref<StartupStatusPayload | null>(null)
/** 开关真实反映 Windows 自启启用态（即便注册表指向另一目录的存活副本，也如实展示已开启并给出路径提示）。 */
const startupSwitchChecked = computed(() =>
  Boolean(startup.value?.enabled || (startup.value?.conflict && startup.value?.configuredEnabled))
)
const updateBusy = ref(false)
const update = ref<{ state: string; current: string; version?: string; notes?: string; details: string } | null>(null)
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

// 非桌面浏览器预览态使用的模拟托管账号示例（绝不触发网络请求）
const PREVIEW_ORCA_ACCOUNTS: OrcaAccountItem[] = [
  {
    id: 'preview-primary',
    email: 'studio-main@example.dev',
    shortLabel: '主号',
    authMethod: 'oauth',
    active: true,
    selected: true,
    quota: {
      source: 'official',
      fiveHourPercent: 28,
      sevenDayPercent: 42,
      localFiveHourSteps: 14,
      localSevenDaySteps: 48,
      resetAtMs: null,
      resetLabel: '2 小时后重置',
      rateLimited: false
    }
  },
  {
    id: 'preview-backup',
    email: 'backup-node@example.dev',
    shortLabel: '备号',
    authMethod: 'oauth',
    active: false,
    selected: false,
    quota: {
      source: 'local',
      fiveHourPercent: null,
      sevenDayPercent: null,
      localFiveHourSteps: 7,
      localSevenDaySteps: 21,
      resetAtMs: null,
      resetLabel: '本地统计',
      rateLimited: false
    }
  }
]

const orcaSnapshot = ref<OrcaAccountsSnapshot | null>(null)
const orcaLoading = ref(false)
const orcaBusy = ref(false)
const orcaReplaceHint = ref('')
let stopOrcaAccounts: (() => void) | null = null

const orcaAccounts = computed<OrcaAccountItem[]>(() =>
  isDesktop ? (orcaSnapshot.value?.accounts ?? []) : PREVIEW_ORCA_ACCOUNTS
)
const displayedOrcaIds = computed<Set<string>>(() => {
  const displayed = resolveDisplayedOrcaAccounts(
    orcaAccounts.value,
    appearance.value.orcaTrackedAccountIds
  )
  return new Set(displayed.map(item => item.id))
})
const trackedOrcaIdSet = computed<Set<string>>(
  () => new Set(normalizeTrackedAccountIds(appearance.value.orcaTrackedAccountIds))
)

/** 将单个 Orca 账号的配额来源与数值格式化为诚实的可读标签。 */
function formatOrcaQuotaLabel(quota: OrcaAccountQuota): string {
  switch (quota.source) {
    case 'official': {
      const fiveHour = quota.fiveHourPercent !== null ? `${Math.round(quota.fiveHourPercent)}%` : '--'
      const sevenDay = quota.sevenDayPercent !== null ? ` · 7d ${Math.round(quota.sevenDayPercent)}%` : ''
      return `官方 5h ${fiveHour}${sevenDay}`
    }
    case 'cooldown':
      return quota.resetLabel ? `冷却中 · ${quota.resetLabel}` : '限流冷却中'
    case 'local':
      return `本地统计 · 5h ${quota.localFiveHourSteps} 次`
    default:
      return quota.rateLimited ? '限流冷却中' : '用量待同步'
  }
}

/** 切换指定账号在灵动岛上的置顶对比状态，最多 2 个，选第 3 个时平滑替换最早选中项。 */
function onToggleTrackedOrcaAccount(accountId: string): void {
  const { nextIds, replacedOldest } = toggleTrackedAccountId(
    appearance.value.orcaTrackedAccountIds ?? [],
    accountId,
    orcaAccounts.value.map(item => item.id)
  )
  appearance.value.orcaTrackedAccountIds = nextIds
  orcaReplaceHint.value = replacedOldest
    ? `已自动替换最早置顶账号，当前保持最多 ${MAX_TRACKED_ORCA_ACCOUNTS} 个同屏对比`
    : ''
}

/** 挂载或重开设置时拉取缓存快照；若缓存为空则尝试走本地 Orca CLI 刷新一次。 */
async function loadOrcaAccounts(): Promise<void> {
  if (!isDesktop || orcaLoading.value || orcaBusy.value) return
  orcaLoading.value = true
  try {
    const snap = await fetchOrcaAccountsSnapshot()
    if (snap && snap.accounts.length > 0) {
      orcaSnapshot.value = snap
      return
    }
    if (snap) {
      orcaSnapshot.value = snap
    }
    const refreshed = await refreshOrcaAccounts()
    if (refreshed) {
      orcaSnapshot.value = refreshed
    }
  } catch {
    // 托管账号读取失败不打断其他设置项编辑与保存
  } finally {
    orcaLoading.value = false
  }
}

/** 手动点击「刷新账号」时调用本地 Orca CLI 无头刷新。 */
async function onRefreshOrcaAccounts(): Promise<void> {
  if (orcaBusy.value) return
  if (!isDesktop) {
    orcaReplaceHint.value = '网页预览模式仅展示模拟示例账号'
    return
  }
  orcaBusy.value = true
  try {
    const snap = await refreshOrcaAccounts()
    if (snap) {
      orcaSnapshot.value = snap
      orcaReplaceHint.value = ''
    }
  } catch (error) {
    pushToast(String(error), 'error')
  } finally {
    orcaBusy.value = false
  }
}
const wechatStatus = computed(() => {
  switch (state.ui.wechatStatus) {
    case 'starting': return '正在注册监听'
    case 'listening': return '正在监听 Windows 任务栏提醒'
    case 'error': return '注册未成功，稍后重试'
    default: return '已关闭'
  }
})
const validTiming = computed(() => Number.isInteger(hoverMs.value) && appearance.value.scale >= 75 && appearance.value.scale <= 125 && hoverMs.value >= 100 && hoverMs.value <= 2000 &&
  Number.isInteger(leaveMs.value) && leaveMs.value >= 100 && leaveMs.value <= 4000)
const validTelemetry = computed(() =>
  ['off', 'smart', 'always'].includes(appearance.value.telemetryMode) &&
  ['text', 'bar', 'ring', 'pulse'].includes(normalizeTelemetryStyle(appearance.value.telemetryStyle)) &&
  (appearance.value.telemetryMode === 'off' ||
    appearance.value.telemetryNet ||
    appearance.value.telemetryCpu ||
    appearance.value.telemetryGpu ||
    appearance.value.telemetryMemory)
)
const telemetryStyleOptions: { value: TelemetryStyle; label: string }[] = [
  { value: 'bar', label: '能量微条' },
  { value: 'ring', label: '双环仪表' },
  { value: 'pulse', label: '律动格栅' },
  { value: 'text', label: '跳字精简' }
]
const islandShapeOptions: { value: IslandShape; label: string }[] = ISLAND_SHAPES.map(value => ({
  value,
  label: ISLAND_SHAPE_LABELS[value]
}))
const currentIslandShape = computed<IslandShape>(() => normalizeIslandShape(state.ui.islandShape))
function onIslandShapeChange(val: string): void {
  setIslandShape(normalizeIslandShape(val))
}
const validSettings = computed(() => validTiming.value && validTelemetry.value)

function restore(): void {
  appearance.value = defaultIslandAppearance()
  anchor.value = 'center'
  hoverMs.value = 320
  leaveMs.value = 450
  reducedMotion.value = false
}

async function save(): Promise<void> {
  if (saving.value || !validSettings.value) return
  saving.value = true
  const submitted = signature()
  try {
    if (!isDesktop) {
      await Promise.resolve()
      state.ui.islandAppearance = { ...appearance.value }
      state.ui.islandAnchor = anchor.value
      state.ui.islandHoverMs = hoverMs.value
      state.ui.islandLeaveMs = leaveMs.value
      state.ui.islandReducedMotion = reducedMotion.value
      applied.value = submitted; failed.value = false; feedback.value = '预览设置已应用（仅当前会话）'
      pushToast('灵动岛预览设置已应用', 'success')
      return
    }
    await invokeHost('save_island_appearance', {
      appearance: { ...appearance.value }, anchor: anchor.value,
      hoverMs: hoverMs.value, leaveMs: leaveMs.value, reducedMotion: reducedMotion.value
    })
    applied.value = submitted; failed.value = false; feedback.value = ''
    pushToast('灵动岛设置已保存', 'success')
  } catch (error) { failed.value = true; feedback.value = `应用失败：${String(error)}`; pushToast(String(error), 'error') }
  finally { saving.value = false }
}

async function toggleWechat(): Promise<void> {
  if (wechatBusy.value) return
  wechatBusy.value = true
  try { await invokeHost('set_wechat_enabled', { enabled: !state.ui.wechatEnabled }) }
  catch (error) { pushToast(String(error), 'error') }
  finally { wechatBusy.value = false }
}

async function toggleStartup(): Promise<void> {
  if (startupBusy.value || !startup.value) return
  startupBusy.value = true
  try {
    const nextEnabled = !startupSwitchChecked.value
    const takeover = Boolean(startup.value.conflict)
    startup.value = await invokeHost<StartupStatusPayload>('set_startup_enabled', {
      enabled: nextEnabled,
      takeover
    })
    startupError.value = ''
  } catch (error) {
    startupError.value = String(error)
  } finally {
    startupBusy.value = false
  }
}

/** 显式将 Windows 开机自启路径切换为当前正在运行的程序。 */
async function takeoverStartupForCurrent(): Promise<void> {
  if (startupBusy.value || !startup.value) return
  startupBusy.value = true
  try {
    startup.value = await invokeHost<StartupStatusPayload>('set_startup_enabled', {
      enabled: true,
      takeover: true
    })
    startupError.value = ''
    pushToast('已将开机自启切换为当前程序', 'success')
  } catch (error) {
    startupError.value = String(error)
  } finally {
    startupBusy.value = false
  }
}

function refreshStartupStatus(): void {
  if (!isDesktop || startupBusy.value) return
  void invokeHost<StartupStatusPayload>('startup_status')
    .then(result => { startup.value = result; startupError.value = '' })
    .catch(error => { startupError.value = String(error) })
}

async function checkUpdate(): Promise<void> {
  if (updateBusy.value) return
  updateBusy.value = true
  try { update.value = await invokeHost('check_deskhub_updates') }
  catch (error) { pushToast(String(error), 'error') }
  finally { updateBusy.value = false }
}

function openReleases(): void {
  void invokeHost('open_deskhub_release_page').catch(error => pushToast(String(error), 'error'))
}

function loadGeneralStatus(): void {
  if (!isDesktop) return
  refreshStartupStatus()
  void invokeHost<typeof update.value>('last_deskhub_update')
    .then(result => { if (!updateBusy.value && result) update.value = result })
    .catch(() => {})
  void invokeHost<PeripheralBatterySnapshot>('peripheral_batteries')
    .then(snap => { peripherals.value = snap.devices })
    .catch(() => {})
  if (appearance.value.showOrcaAccounts) {
    void loadOrcaAccounts()
  }
}
const anchorTrackEl = ref<HTMLElement | null>(null)
const anchorPuckEl = ref<HTMLElement | null>(null)
const stickySentinelEl = ref<HTMLElement | null>(null)
const actionBarStuck = ref(false)
let stickyObserver: IntersectionObserver | null = null
let anchorDraggable: Draggable | null = null

const telemetryModeOptions = [
  { value: 'smart', label: '智能浮现（流量或高占用时显示）' },
  { value: 'always', label: '常驻显示（替代时间）' },
  { value: 'off', label: '关闭' }
] as const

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
      const next = indexToAnchor(ratio < 0.3 ? 0 : ratio > 0.7 ? 2 : 1)
      anchor.value = next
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

watch(anchor, (val) => {
  if (!anchorDraggable?.isDragging && !anchorDraggable?.isThrowing) {
    positionAnchorPuck(val, true)
  }
})

let disposed = false

/** 注册宿主事件监听；若组件在异步就绪前卸载，则立即释放取消函数避免监听泄漏。 */
async function registerHostListener<T>(
  event: string,
  handler: (payload: T) => void,
  assignStop: (stop: () => void) => void
): Promise<void> {
  try {
    const off = await listenHost<T>(event, payload => {
      if (disposed) return
      handler(payload)
    })
    if (disposed) {
      off()
      return
    }
    assignStop(off)
  } catch {
    // 忽略非桌面环境或通道未就绪时的监听注册异常
  }
}

onMounted(() => {
  disposed = false
  loadGeneralStatus()
  setupAnchorRail()
  if (isDesktop) {
    window.addEventListener('focus', refreshStartupStatus)
    void registerHostListener<PeripheralBatterySnapshot>('island-peripherals', snap => {
      peripherals.value = snap.devices
    }, off => { stopPeripherals = off })
    void registerHostListener<OrcaAccountsSnapshot>('island-orca-accounts', snap => {
      orcaSnapshot.value = snap
    }, off => { stopOrcaAccounts = off })
  }
  if (stickySentinelEl.value && typeof IntersectionObserver !== 'undefined') {
    const scrollRoot = stickySentinelEl.value.closest('.content')
    stickyObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0]
        if (entry) actionBarStuck.value = !entry.isIntersecting
      },
      { root: scrollRoot, threshold: 0 }
    )
    stickyObserver.observe(stickySentinelEl.value)
  }
})
onBeforeUnmount(() => {
  disposed = true
  if (isDesktop) {
    window.removeEventListener('focus', refreshStartupStatus)
  }
  anchorDraggable?.kill()
  anchorDraggable = null
  stickyObserver?.disconnect()
  stickyObserver = null
  stopPeripherals?.()
  stopPeripherals = null
  stopOrcaAccounts?.()
  stopOrcaAccounts = null
})
watch(() => appearance.value.showOrcaAccounts, enabled => {
  if (enabled && isDesktop && !orcaSnapshot.value) {
    void loadOrcaAccounts()
  }
})
watch(() => state.ui.settingsOpen, open => {
  if (!open) return
  appearance.value = cloneAppearanceDraft()
  anchor.value = state.ui.islandAnchor
  hoverMs.value = state.ui.islandHoverMs
  leaveMs.value = state.ui.islandLeaveMs
  reducedMotion.value = state.ui.islandReducedMotion
  applied.value = signature(); feedback.value = ''; failed.value = false
  orcaReplaceHint.value = ''
  loadGeneralStatus()
})
</script>

<template>
  <div ref="stickySentinelEl" class="sticky-sentinel" aria-hidden="true" />
  <div class="save-row general-actions" :class="{ 'is-stuck': actionBarStuck }" role="group" aria-label="灵动岛设置操作">
    <p role="status" :class="{ error: failed }">{{ dirty ? '灵动岛设置有尚未应用的修改' : feedback || '灵动岛设置' }}<span v-if="dirty && failed"> · {{ feedback }}</span><span v-if="!isDesktop"> · 预览态仅当前会话生效</span></p>
    <div class="actions">
      <button v-if="dirty" type="button" class="btn" :disabled="saving" @click="discardDraft">撤销修改</button>
      <button type="button" class="btn" :disabled="saving" @click="restore">恢复默认值</button>
      <MotionSaveButton label="应用设置" :busy="saving" :done="justSaved" :disabled="saving || !validSettings" @click="save" />
    </div>
  </div>
  <slot />
  <section class="features" aria-label="灵动岛与系统">
    <h4 class="sub-title">灵动岛形态 <span class="save-mode">即时生效</span></h4>
    <div class="card">
      <div class="set-row set-row-stack">
        <span class="set-text">
          <span class="set-label">外壳形态</span>
          <span class="set-desc">全主题通用，切换即时同步至顶部灵动岛：{{ ISLAND_SHAPE_DESCRIPTIONS[currentIslandShape] }}</span>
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
    <h4 class="sub-title">灵动岛 <span class="save-mode">手动应用</span></h4>
    <div class="field-grid">
      <div class="field field-wide">
        <span class="field-label">停靠位置 <small class="field-hint">支持点击槽位或甩动胶囊磁吸停靠</small></span>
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
      <label class="field"><span class="field-label">显示大小 <output>{{ appearance.scale }}%</output></span><input v-model.number="appearance.scale" class="size-slider" type="range" min="75" max="125" step="5" :style="{ '--volume-progress': `${Math.max(0, Math.min(100, ((appearance.scale - 75) / 50) * 100))}%` }" aria-label="灵动岛显示大小" :aria-valuetext="`${appearance.scale}%`" /></label>
      <div class="field field-wide">
        <span class="field-label">胶囊微读数</span>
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
      <div
        v-if="appearance.telemetryMode !== 'off'"
        key="telemetry-config"
        class="telemetry-config"
      >
        <div class="seg" role="group" aria-label="微读数指标">
          <label class="seg-item" :class="{ 'is-on': appearance.telemetryNet }"><input v-model="appearance.telemetryNet" class="sr-only" type="checkbox" />实时网速</label>
          <label class="seg-item" :class="{ 'is-on': appearance.telemetryCpu }"><input v-model="appearance.telemetryCpu" class="sr-only" type="checkbox" />处理器占用</label>
          <label class="seg-item" :class="{ 'is-on': appearance.telemetryGpu }"><input v-model="appearance.telemetryGpu" class="sr-only" type="checkbox" />显卡占用</label>
          <label class="seg-item" :class="{ 'is-on': appearance.telemetryMemory }"><input v-model="appearance.telemetryMemory" class="sr-only" type="checkbox" />内存占用</label>
        </div>
        <div v-if="appearance.telemetryCpu || appearance.telemetryGpu || appearance.telemetryMemory" class="telemetry-style-row">
          <span class="field-label">处理器、显卡与内存样式</span>
          <SegmentedControl
            :model-value="normalizeTelemetryStyle(appearance.telemetryStyle)"
            :options="telemetryStyleOptions"
            name="telemetry-style"
            label="处理器、显卡与内存微读数样式"
            @update:model-value="val => (appearance.telemetryStyle = normalizeTelemetryStyle(val))"
          />
        </div>
        <p class="hint telemetry-hint">{{ appearance.telemetryMode === 'smart'
          ? '平时保持简洁时间；当网速 ≥ 64 KB/s、处理器 ≥ 35%、显卡 ≥ 40% 或内存 ≥ 80% 时自动切为读数，回落后保持 3 秒平滑收回。仅统计活动物理以太网与 Wi-Fi。'
          : '胶囊收起时常驻显示所选指标；最大化或全屏收为细线时自动休眠停止采集。' }}</p>
      </div>
    </GsapPresence>
    <div class="feature-options">
      <label class="set-row switch-row">
        <span class="set-text">
          <span class="set-label">键鼠电量显示</span>
          <span class="set-desc">每 60 秒低频读取无线键盘/鼠标电量（支持罗技 HID++ 2.0、VGN 2.4G 与标准蓝牙键鼠），低电自动标红提醒。</span>
        </span>
        <input v-model="appearance.telemetryPeripherals" class="sr-only" type="checkbox" />
        <MotionSwitch :checked="appearance.telemetryPeripherals" as-decorative />
      </label>
      <div v-if="appearance.telemetryPeripherals && isDesktop" class="peripheral-settings-row">
        <div class="peripheral-settings-list">
          <span v-if="!peripherals.length" class="hint">暂未检测到支持上报电量的无线键鼠（若外设正在休眠，轻按按键唤醒后点击检测）</span>
          <span v-for="dev in peripherals" :key="dev.id" class="peripheral-pill">
            {{ dev.kind === 'keyboard' ? '键盘' : '鼠标' }} · {{ dev.name }} <strong>{{ dev.percent }}%{{ dev.charging ? '⚡' : '' }}</strong>
          </span>
        </div>
        <button type="button" class="btn" :disabled="peripheralsBusy" @click="refreshPeripherals">{{ peripheralsBusy ? '读取中…' : '立即检测' }}</button>
      </div>
      <div class="set-row">
        <span class="set-text">
          <span class="set-label">应用网格显示名称</span>
          <span class="set-desc">关闭后仅显示紧凑应用图标，悬停图标时查看完整名称。</span>
        </span>
        <MotionSwitch
          :checked="appearance.showAppNames"
          label="应用网格显示名称"
          @toggle="appearance.showAppNames = !appearance.showAppNames; if (!isDesktop) state.ui.islandAppearance.showAppNames = appearance.showAppNames"
        />
      </div>
      <label class="set-row switch-row">
        <span class="set-text">
          <span class="set-label">光轨舱门</span>
          <span class="set-desc">沿边缘巡光，展开时向两侧分流，正文保持实底。</span>
        </span>
        <input v-model="appearance.webgl" class="sr-only" type="checkbox" />
        <MotionSwitch :checked="appearance.webgl" as-decorative />
      </label>
      <label class="set-row switch-row">
        <span class="set-text">
          <span class="set-label">减少动画</span>
          <span class="set-desc">停用动态光效，保留清晰边框。</span>
        </span>
        <input v-model="reducedMotion" class="sr-only" type="checkbox" />
        <MotionSwitch :checked="reducedMotion" as-decorative />
      </label>
      <div class="set-row">
        <span class="set-text">
          <span class="set-label">收起态胶囊常驻显示</span>
          <span class="set-desc">开启后普通与最大化窗口下保持完整胶囊可见（全屏避让仍生效）；关闭则恢复自动缩为顶部细线，与顶栏快捷按钮和右键菜单实时同步。</span>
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
          <span class="set-desc">悬停驻留或点击展开，移开后自动收回。</span>
        </span>
        <input v-model="appearance.avoidFullscreen" class="sr-only" type="checkbox" />
        <MotionSwitch :checked="appearance.avoidFullscreen" as-decorative />
      </label>
      <div class="privacy-capture-card" :class="{ 'is-armed': appearance.hideFromCapture || state.ui.islandAppearance.hideFromCapture }">
        <label class="set-row switch-row privacy-capture-row">
          <span class="set-text">
            <span class="set-label">会议/录屏隐身（防共享屏幕与截图）</span>
            <span class="set-desc">开启后灵动岛、设置窗口及所有子窗在共享屏幕、录屏与截图中同时隐身；本机屏幕仍正常可见。</span>
          </span>
          <input v-model="appearance.hideFromCapture" class="sr-only" type="checkbox" :disabled="saving" aria-describedby="capture-scope" />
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
            <template v-if="appearance.hideFromCapture && !state.ui.islandAppearance.hideFromCapture">
              （草稿已开启，点击「应用设置」后全窗口生效）
            </template>
            <template v-else-if="!appearance.hideFromCapture && state.ui.islandAppearance.hideFromCapture">
              （当前已取消勾选，点击「应用设置」后恢复可见）
            </template>
          </span>
        </div>
      </div>
    </div>
    <p v-if="state.ui.islandCaptureError" class="inline-feedback error" role="alert">{{ state.ui.islandCaptureError }}。灵动岛已暂时隐藏，请重试应用设置，或关闭隐藏选项后应用。</p>
    <details>
      <summary>更多行为设置与捕获说明</summary>
      <div class="field-grid advanced-fields">
        <label class="field"><span class="field-label">展开延时（毫秒）</span><input v-model.number="hoverMs" class="control" type="number" min="100" max="2000" /></label>
        <label class="field"><span class="field-label">收起延时（毫秒）</span><input v-model.number="leaveMs" class="control" type="number" min="100" max="4000" /></label>
      </div>
      <label class="set-row switch-row">
        <span class="set-text">
          <span class="set-label">下次启动时检查更新</span>
          <span class="set-desc">不自动下载或重启，点击「应用设置」后生效。</span>
        </span>
        <input v-model="appearance.autoCheckUpdates" class="sr-only" type="checkbox" />
        <MotionSwitch :checked="appearance.autoCheckUpdates" as-decorative />
      </label>
      <p id="capture-scope" class="hint">全窗口生效（涵盖灵动岛、设置窗口、独立翻译窗、图片预览/钉图窗及新建子窗）；依赖 Windows 10 2004 及以上系统的显示亲和度支持，共享前建议实测确认。</p>
      <p class="hint">边缘光效使用 WebGL；系统减少动画或高对比度时停用光效。浅深色主题均保持正文不透明。</p>
      <p v-if="isDesktop" class="hint">当前已应用：{{ state.ui.islandAppearance.hideFromCapture ? '会议隐身已开启（全窗口从共享屏幕与截图中隐藏）' : '允许捕获桌面窗体' }}</p>
    </details>
    <p v-if="!validTiming" class="inline-feedback error" role="alert">展开延时需为 100–2000 毫秒，收起延时需为 100–4000 毫秒，大小需为 75%–125%。</p>
    <p v-if="!validTelemetry" class="inline-feedback error" role="alert">开启胶囊微读数时，请至少勾选一项系统指标。</p>

    <h4 class="sub-title">Orca 双账号同屏看板 <span class="save-mode">纯 Orca 官方无头通道 · 零外网请求</span></h4>
    <div class="card">
      <label class="set-row switch-row">
        <span class="set-text">
          <span class="set-label">胶囊显示 Orca 双账号状态环</span>
          <span class="set-desc">开启后可在灵动岛胶囊同屏对比至多 2 个主力账号配额环与会话脉冲；仅调用本机 Orca CLI 官方无头通道，零外网请求。</span>
        </span>
        <input v-model="appearance.showOrcaAccounts" class="sr-only" type="checkbox" />
        <MotionSwitch :checked="appearance.showOrcaAccounts" as-decorative />
      </label>
      <GsapPresence
        :initial="state.ui.islandReducedMotion ? false : { opacity: 0, y: -4 }"
        :animate="{ opacity: 1, y: 0 }"
        :exit="state.ui.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }"
        :transition="state.ui.islandReducedMotion ? INSTANT_TRANSITION : activeMotionPreset.popTransition"
      >
        <div v-if="appearance.showOrcaAccounts" key="orca-accounts-panel" class="orca-accounts-panel">
          <div class="orca-accounts-toolbar">
            <span class="hint hint-flush">
              未勾选时默认展示前 2 个托管账号；最多选择 2 个同屏对比，选第 3 个将自动替换最早选中项
            </span>
            <div class="orca-accounts-actions">
              <span v-if="!isDesktop" class="tag">预览示例</span>
              <button type="button" class="btn btn-sm" :disabled="orcaBusy || orcaLoading" @click="onRefreshOrcaAccounts">
                {{ orcaBusy ? '刷新中…' : '刷新账号' }}
              </button>
            </div>
          </div>
          <p v-if="orcaReplaceHint" class="inline-feedback" role="status">{{ orcaReplaceHint }}</p>
          <div v-if="orcaAccounts.length" class="orca-accounts-list" role="group" aria-label="置顶对比的 Orca 账号">
            <label
              v-for="acc in orcaAccounts"
              :key="acc.id"
              class="orca-account-row"
              :class="{
                'is-tracked': trackedOrcaIdSet.has(acc.id),
                'is-displayed': displayedOrcaIds.has(acc.id)
              }"
            >
              <input
                type="checkbox"
                class="orca-account-check"
                :checked="trackedOrcaIdSet.has(acc.id)"
                @change="onToggleTrackedOrcaAccount(acc.id)"
              />
              <span class="orca-account-main">
                <span class="orca-account-title">
                  <span class="orca-account-email">{{ acc.email || acc.shortLabel || acc.id }}</span>
                  <span v-if="acc.active" class="tag orca-tag-active">当前使用</span>
                  <span v-if="trackedOrcaIdSet.has(acc.id)" class="tag orca-tag-pinned">已置顶</span>
                  <span v-else-if="displayedOrcaIds.has(acc.id)" class="tag">默认展示</span>
                </span>
                <span class="orca-account-meta">
                  <span>{{ formatOrcaQuotaLabel(acc.quota) }}</span>
                  <span v-if="acc.quota.source === 'official' && acc.quota.resetLabel"> · {{ acc.quota.resetLabel }}</span>
                  <span v-else-if="acc.quota.rateLimited && acc.quota.source !== 'cooldown'"> · 限流冷却中</span>
                </span>
              </span>
            </label>
          </div>
          <div v-else class="orca-accounts-empty" role="status">
            <p class="hint hint-flush">
              {{ orcaLoading
                ? '正在读取本机 Orca CLI 托管账号…'
                : '暂未检测到可用的本机 Orca 托管账号（不影响其他灵动岛设置保存）。若尚未登录或刚切换账号，可稍后点击「刷新账号」。' }}
            </p>
            <p v-if="orcaSnapshot?.error" class="hint orca-error-hint">{{ orcaSnapshot.error }}</p>
          </div>
        </div>
      </GsapPresence>
    </div>
    <h4 class="sub-title">提醒与启动 <span class="save-mode">即时生效</span></h4>
    <div class="set-row">
      <span class="set-text"><span class="set-label">微信普通提醒</span><span class="set-desc" role="status">{{ isDesktop ? wechatStatus : '桌面版可用' }}。只接收关注提醒，不读取聊天内容。</span></span>
      <MotionSwitch
        :checked="state.ui.wechatEnabled"
        :disabled="wechatBusy || !isDesktop"
        label="接收微信普通提醒"
        @toggle="toggleWechat"
      />
    </div>
    <button v-if="state.ui.wechatAttention" class="btn" :disabled="!isDesktop" @click="invokeHost('clear_wechat_attention').catch(error => pushToast(String(error), 'error'))">清除待关注</button>
    <div class="set-row">
      <span class="set-text"><span class="set-label">Windows 登录时启动</span><span class="set-desc">{{ isDesktop ? '仅修改当前用户的启动项，实时同步 Windows 注册表与启动审批状态。' : '桌面版可用。' }}</span></span>
      <MotionSwitch
        :checked="startupSwitchChecked"
        :disabled="!startup || startupBusy || !isDesktop"
        label="Windows 登录时启动"
        @toggle="toggleStartup"
      />
    </div>
    <p v-if="startupError" class="inline-feedback error" role="status">{{ startupError }}</p>
    <div v-else-if="startup?.conflict" class="startup-conflict-row" role="status">
      <p class="inline-feedback">
        {{ startup.configuredEnabled
          ? `Windows 开机自启当前已开启，但指向另一目录的程序：${startup.configuredPath || '未知路径'}。`
          : `发现另一目录的自启项（已在系统启动应用/任务管理器中禁用）：${startup.configuredPath || '未知路径'}。` }}
      </p>
      <button type="button" class="btn btn-sm" :disabled="startupBusy || !isDesktop" @click="takeoverStartupForCurrent">
        {{ startupBusy ? '切换中…' : '改为当前程序自启' }}
      </button>
    </div>
    <p v-else-if="startup?.stale" class="inline-feedback" role="status">原自启路径已失效，开启右侧开关即可更新为当前程序。</p>
    <p v-else-if="startup?.systemDisabled" class="inline-feedback" role="status">已在系统「启动应用 / 任务管理器」中被禁用，重新开启右侧开关即可恢复。</p>

    <h4 class="sub-title">版本更新</h4>
    <div class="actions"><button class="btn" :disabled="updateBusy || !isDesktop" @click="checkUpdate">{{ updateBusy ? '检查中…' : update?.state === 'error' ? '重试检查' : '检查更新' }}</button><button class="btn" :disabled="!isDesktop" @click="openReleases">查看 GitHub 发布</button></div>
    <p class="hint">便携版手动更新；不会自动安装或重启。</p>
    <p v-if="update" class="inline-feedback" :class="{ error: update.state === 'error' }" role="status">当前 {{ update.current }}<template v-if="update.version"> · 发现 {{ update.version }}</template>：{{ update.details }}</p>
    <details v-if="update?.notes"><summary>查看更新说明</summary><pre>{{ update.notes }}</pre></details>
  </section>
</template>

<style scoped>
.sticky-sentinel { height: 1px; margin-top: -1px; pointer-events: none; }
.settings-ui .general-actions {
  position: sticky;
  top: 0;
  z-index: 24;
  margin: 6px -24px 16px;
  padding: 10px 24px;
  background: transparent;
  border-bottom: 1px solid var(--line);
  transition: background 150ms ease, border-color 150ms ease, box-shadow 150ms ease;
}
.settings-ui .general-actions.is-stuck {
  background: var(--pane-surface, var(--surface-2));
  background: color-mix(in srgb, var(--pane-surface, var(--surface)) 94%, var(--page-bg));
  backdrop-filter: blur(14px);
  border-bottom-color: var(--line-strong);
  box-shadow: 0 8px 20px -12px rgb(0 0 0 / 0.28);
}
@container settings (max-width: 640px) {
  .settings-ui .general-actions {
    margin: 6px -16px 16px;
    padding: 10px 16px;
  }
}
.field-hint { margin-left: 6px; font-size: 10.5px; font-weight: 400; color: var(--text-3); }
.anchor-rail {
  position: relative;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: center;
  height: 40px;
  padding: 4px;
  border-radius: 12px;
  background: var(--well-bg, var(--surface-2));
  border: 1px solid var(--line);
  box-shadow: var(--well-shadow, none);
  overflow: hidden;
}
.anchor-slot {
  position: relative;
  z-index: 1;
  height: 100%;
  font-size: 11.5px;
  color: var(--text-3);
  border-radius: 8px;
  transition: color 140ms ease;
}
.anchor-slot.is-active { color: transparent; }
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
  border-radius: 9px;
  background: var(--tile-surface, var(--surface));
  border: 1px solid var(--line-strong);
  box-shadow: var(--tile-shadow, 0 2px 6px rgb(0 0 0 / .14));
  color: var(--text);
  font-size: 11.5px;
  font-weight: 650;
  cursor: grab;
  user-select: none;
  touch-action: none;
}
.anchor-puck i { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); }
.telemetry-config { margin-top: 12px; display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
.telemetry-style-row { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; margin-top: 2px; }
.telemetry-hint { margin: 2px 0 0; }
.peripheral-settings-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 6px 0 10px; border-bottom: 1px solid var(--line); }
.peripheral-settings-list { display: flex; flex-wrap: wrap; gap: 6px; flex: 1; min-width: 0; }
.peripheral-pill { display: inline-flex; align-items: center; gap: 4px; padding: 3px 9px; border-radius: 999px; border: 1px solid var(--line); background: var(--surface-2); font-size: 11.5px; color: var(--text-2); font-variant-numeric: tabular-nums; }
.peripheral-pill strong { color: var(--text); font-weight: 700; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
.feature-options { margin-top: 14px; }
.size-slider {
  appearance: none; -webkit-appearance: none;
  width: 100%; min-width: 0; height: 36px; margin: 0; background: transparent; accent-color: var(--text); cursor: pointer;
}
.size-slider::-webkit-slider-runnable-track {
  height: 7px; border-radius: 99px;
  background: var(--surface-3); box-shadow: inset 0 0 0 1px var(--line-strong);
}
.size-slider::-webkit-slider-thumb {
  -webkit-appearance: none; appearance: none; box-sizing: border-box;
  width: 18px; height: 18px; margin-top: -5.5px; border-radius: 50%;
  border: 2px solid var(--text); background: var(--surface);
  box-shadow: 0 1px 3px rgb(0 0 0 / .2), 0 0 0 2px var(--surface);
  transition: transform 120ms ease;
}
.size-slider:hover::-webkit-slider-thumb, .size-slider:active::-webkit-slider-thumb { transform: scale(1.1); }
.size-slider::-moz-range-track {
  height: 7px; border-radius: 99px;
  background: var(--surface-3); box-shadow: inset 0 0 0 1px var(--line-strong);
}
.size-slider::-moz-range-thumb {
  box-sizing: border-box; width: 18px; height: 18px; border-radius: 50%;
  border: 2px solid var(--text); background: var(--surface);
  box-shadow: 0 1px 3px rgb(0 0 0 / .2), 0 0 0 2px var(--surface);
}
.field-label output { float: right; color: var(--text); font-weight: 600; font-variant-numeric: tabular-nums; }
.advanced-fields { margin: 12px 0; }
.privacy-capture-card {
  border-bottom: 1px solid var(--line);
  transition: background 150ms ease, border-color 150ms ease;
}
.privacy-capture-row { border-bottom: 0; }
.privacy-status-banner {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0 0 12px;
  padding: 9px 12px;
  border-radius: 9px;
  border: 1px solid color-mix(in srgb, var(--accent, var(--text)) 35%, var(--line));
  background: color-mix(in srgb, var(--accent, var(--text)) 9%, var(--surface-2));
  font-size: 12px;
  line-height: 1.55;
  color: var(--text);
}
.privacy-status-dot {
  flex: none;
  width: 7px;
  height: 7px;
  margin-top: 6px;
  border-radius: 50%;
  background: #34d399;
  box-shadow: 0 0 0 3px rgb(52 211 153 / 0.22);
}
.privacy-status-copy { min-width: 0; overflow-wrap: anywhere; }
.orca-accounts-panel {
  padding: 10px 0 14px;
  border-bottom: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.orca-accounts-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.orca-accounts-toolbar > .hint { flex: 1; min-width: 200px; }
.orca-accounts-actions { display: inline-flex; align-items: center; gap: 8px; flex: none; }
.orca-accounts-list { display: flex; flex-direction: column; gap: 8px; }
.orca-account-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border-radius: 9px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  cursor: pointer;
  transition: border-color 140ms ease, background 140ms ease;
}
.orca-account-row:hover { border-color: var(--line-strong); }
.orca-account-row.is-tracked {
  border-color: color-mix(in srgb, var(--accent, var(--text)) 45%, var(--line-strong));
  background: color-mix(in srgb, var(--accent, var(--text)) 7%, var(--surface-2));
}
.orca-account-check {
  flex: none;
  width: 16px;
  height: 16px;
  margin: 0;
  accent-color: var(--text);
  cursor: pointer;
}
.orca-account-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.orca-account-title { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.orca-account-email {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  overflow-wrap: anywhere;
}
.orca-tag-active {
  color: #10b981;
  border-color: rgb(16 185 129 / 0.35);
  background: rgb(16 185 129 / 0.12);
}
.orca-tag-pinned {
  color: var(--text);
  border-color: var(--line-strong);
}
.orca-account-meta {
  font-size: 12px;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}
.orca-accounts-empty {
  padding: 12px;
  border-radius: 9px;
  border: 1px dashed var(--line-strong);
  background: var(--surface-2);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.orca-error-hint { margin: 0; font-size: 11.5px; color: var(--text-3); }
.startup-conflict-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 6px;
}
.startup-conflict-row > .inline-feedback {
  margin: 0;
  flex: 1;
  min-width: 200px;
  overflow-wrap: anywhere;
}
pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; color: var(--text-2); }
</style>
