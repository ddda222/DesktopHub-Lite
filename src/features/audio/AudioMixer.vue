<script setup lang="ts">
import { setIslandPageStatus } from '../island/pageStatus'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue'
import Icon from '@/components/Icon.vue'
import MotionSwitch from '@/components/MotionSwitch.vue'
import LiquidGlassSlider from '@/components/liquid/LiquidGlassSlider.vue'
import { vGsapPress, vGsapPulse } from '@/lib/gsapMotion'
import { useCrystalThemeActive } from '@/lib/liquidGlass/useGlassHost'
import { activeMotionPreset } from '@/lib/motionPresets'
import { invokeHost, isDesktop, listenHost } from '@/lib/desktop/desktop'
import type { AudioDevice, AudioSession as Session, AudioSnapshot as Snapshot, MixerVisibility } from '@/lib/desktop/types'
import { state } from '@/store'
import { mockDevices, mockProfiles, mockSessions } from './mock'
import {
  applyLocalMixerVisibilityToggle,
  buildMixerVisibilitySummary,
  type MixerVisibilityGroup
} from './mixerVisibility'
const props = withDefaults(defineProps<{ active?: boolean }>(), { active: true })
const isCrystal = useCrystalThemeActive()
interface Setting { appKey: string; deviceId: string; volume: number; muted: boolean }
interface Profile { name: string; settings: Setting[] }
const devices = ref<AudioDevice[]>(isDesktop ? [] : mockDevices.map(d => ({ ...d })))
const sessions = ref<Session[]>(isDesktop ? [] : mockSessions)
const switchingDeviceId = ref('')
const visibleDevices = computed(() => {
  const hidden = state.ui.mixerVisibility.devices
  // 隐藏设备不出现在切换栏，但当前系统默认设备始终保留以免丢失出口状态。
  return devices.value.filter(dev => dev.isDefault || !Object.hasOwn(hidden, dev.id))
})
watchEffect(() => {
  const def = devices.value.find(d => d.isDefault)
  setIslandPageStatus('audio', def ? def.name : '', '输出中')
})
const visibleSessions = computed(() => {
  const hidden = state.ui.mixerVisibility
  return sessions.value.filter(row => !Object.hasOwn(hidden.devices, row.deviceId) &&
    (row.appKey === null || !Object.hasOwn(hidden.apps, row.appKey)))
})
/** 声音列表滚动状态：仅在列表滚动离开首/尾边缘时启用轻柔遮罩渐隐，防止中途露出被硬截断的半行音量条。 */
const soundListEl = ref<HTMLElement | null>(null)
const hasScrollTop = ref(false)
const hasScrollBottom = ref(false)

function syncSoundListScroll(): void {
  const el = soundListEl.value
  if (!el || el.clientHeight <= 0 || el.scrollHeight <= el.clientHeight + 2) {
    hasScrollTop.value = false
    hasScrollBottom.value = false
    return
  }
  hasScrollTop.value = el.scrollTop > 2
  hasScrollBottom.value = el.scrollTop + el.clientHeight < el.scrollHeight - 2
}

watch(
  soundListEl,
  (el, _, onCleanup) => {
    syncSoundListScroll()
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => syncSoundListScroll())
    observer.observe(el)
    onCleanup(() => observer.disconnect())
  },
  { flush: 'post' }
)

watch(() => visibleSessions.value.length, () => {
  void nextTick(syncSoundListScroll)
})
/** 右上角「管理显示项」抽屉状态（原独立设置 Tab 下沉到灵动岛原面板内部，用在哪就在哪管）。 */
const visibilityDrawerOpen = ref(false)
const visibilitySaving = ref(false)
const visibilityError = ref('')
const visibilitySummary = computed(() =>
  buildMixerVisibilitySummary(
    { devices: devices.value, sessions: sessions.value, warnings: warnings.value },
    state.ui.mixerVisibility
  )
)
async function toggleVisibilityItem(
  group: MixerVisibilityGroup,
  item: Pick<AudioDevice, 'id' | 'name'>,
  visible: boolean
): Promise<void> {
  if (visibilitySaving.value) return
  visibilityError.value = ''
  visibilitySaving.value = true
  try {
    if (isDesktop) {
      state.ui.mixerVisibility = await invokeHost<MixerVisibility>('set_mixer_item_visible', {
        kind: group === 'devices' ? 'device' : 'app',
        id: item.id,
        name: item.name,
        visible
      })
    } else {
      state.ui.mixerVisibility = applyLocalMixerVisibilityToggle(
        state.ui.mixerVisibility,
        group,
        item,
        visible
      )
    }
  } catch (e) {
    visibilityError.value = `保存失败：${String(e)}`
  } finally {
    visibilitySaving.value = false
  }
}
/** 提取更紧凑易读的设备简称（如 "扬声器 (Realtek...)" -> "Realtek..."）。 */
function compactDeviceLabel(name: string): string {
  const match = /\(([^()]+)\)/.exec(name)
  if (match && match[1]) {
    const inner = match[1].trim()
    if (inner.length >= 2) return inner.length > 20 ? `${inner.slice(0, 19)}…` : inner
  }
  return name.length > 20 ? `${name.slice(0, 19)}…` : name
}
const profiles = ref<Profile[]>(isDesktop ? [] : mockProfiles)
const profileName = ref('')
const confirmDeleteProfile = ref('')
const notice = ref('')
const error = ref('')
const readError = ref('')
const warnings = ref<string[]>([])
const busy = ref(false)
const exclusive = ref(false)
const drafts = ref<Record<string, number>>({})
const draftVersions: Record<string, number> = {}
const queuedUpdates = new Map<string, { volume?: number; muted?: boolean; revision: number }>()
let writingSession = false
let disposed = false, sequence = 0
let timer: ReturnType<typeof setTimeout> | undefined
let noticeTimer: ReturnType<typeof setTimeout> | undefined
let confirmDeleteTimer: ReturnType<typeof setTimeout> | undefined
let stopAudioWatch: (() => void) | undefined
function setNotice(text: string): void {
  notice.value = text
  clearTimeout(noticeTimer)
  if (text) {
    noticeTimer = setTimeout(() => { notice.value = '' }, 4200)
  }
}
function clearConfirmDelete(): void {
  clearTimeout(confirmDeleteTimer)
  confirmDeleteTimer = undefined
  confirmDeleteProfile.value = ''
}
function armConfirmDelete(name: string): void {
  clearTimeout(confirmDeleteTimer)
  confirmDeleteProfile.value = name
  confirmDeleteTimer = setTimeout(() => {
    if (confirmDeleteProfile.value === name) confirmDeleteProfile.value = ''
    confirmDeleteTimer = undefined
  }, 3000)
}
watch(visibleSessions, rows => {
  // 在另一个窗口隐藏正拖动的行时，滑块可能收不到 change，释放草稿以继续轮询。
  for (const id of Object.keys(drafts.value)) {
    if (!rows.some(row => row.id === id)) delete drafts.value[id]
  }
})
const activeProfile = computed(() => profiles.value.find(p => p.settings.length && p.settings.every(s => { const rows = sessions.value.filter(row => row.appKey === s.appKey && row.deviceId === s.deviceId); return rows.length && rows.every(row => Math.abs(row.volume - s.volume) <= 1 && row.muted === s.muted) }))?.name)
function draftVolumeValue(id: string, value: number): void { sequence++; draftVersions[id] = (draftVersions[id] ?? 0) + 1; drafts.value[id] = value }
function draftVolume(id: string, event: Event): void { draftVolumeValue(id, Number((event.target as HTMLInputElement).value)) }
function displayedVolume(session: Session): number { return Math.round(Math.max(0, Math.min(100, drafts.value[session.id] ?? session.volume))) }
async function refresh(): Promise<void> {
  if (!isDesktop || busy.value || Object.keys(drafts.value).length || !props.active) return
  const ticket = ++sequence
  try {
    const snapshot = await invokeHost<Snapshot>('list_audio_sessions')
    if (!disposed && ticket === sequence) {
      devices.value = snapshot.devices
      sessions.value = snapshot.sessions
      warnings.value = snapshot.warnings
      readError.value = ''
    }
  } catch (e) {
    if (!disposed && ticket === sequence) {
      readError.value = String(e)
      sessions.value = []
    }
  }
}
async function switchOutputDevice(device: AudioDevice): Promise<void> {
  if (busy.value || switchingDeviceId.value || device.isDefault) return
  switchingDeviceId.value = device.id
  busy.value = true
  exclusive.value = true
  sequence++
  error.value = ''
  try {
    if (isDesktop) {
      const snapshot = await invokeHost<Snapshot>('set_default_audio_device', { deviceId: device.id })
      if (!disposed) {
        devices.value = snapshot.devices
        sessions.value = snapshot.sessions
        warnings.value = snapshot.warnings
        setNotice(`已切换默认输出：${device.name}`)
      }
    } else {
      devices.value = devices.value.map(d => ({ ...d, isDefault: d.id === device.id }))
      setNotice(`已在网页中模拟切换输出：${device.name}`)
    }
  } catch (e) {
    if (!disposed) error.value = String(e)
  } finally {
    switchingDeviceId.value = ''
    busy.value = false
    exclusive.value = false
  }
}
async function update(session: Session, volume?: number, muted?: boolean): Promise<void> {
  if (exclusive.value || disposed) return
  const previous = queuedUpdates.get(session.id)
  queuedUpdates.set(session.id, { volume: volume ?? previous?.volume, muted: muted ?? previous?.muted, revision: draftVersions[session.id] ?? 0 })
  if (writingSession) return
  writingSession = true; busy.value = true; sequence++; error.value = ''
  try {
    while (queuedUpdates.size && !disposed) {
      const [id, change] = queuedUpdates.entries().next().value!
      queuedUpdates.delete(id)
      try {
        const row = sessions.value.find(item => item.id === id)
        if (isDesktop) {
          const actual = await invokeHost<Session>('update_audio_session', { id, volume: change.volume ?? null, muted: change.muted ?? null })
          if (!disposed && row) Object.assign(row, actual)
        } else if (row) {
          if (change.volume !== undefined) row.volume = change.volume
          if (change.muted !== undefined) row.muted = change.muted
        }
        if (!disposed) setNotice(isDesktop ? `${row?.name ?? '应用'}：已读取系统实际状态` : '已更新网页模拟，不改变系统音量。')
      } catch (e) {
        if (!disposed) {
          error.value = String(e)
          if (isDesktop) { try { const snapshot = await invokeHost<Snapshot>('list_audio_sessions'); if (!disposed) { sessions.value = snapshot.sessions; warnings.value = snapshot.warnings } } catch { if (!disposed) sessions.value = [] } }
        }
      } finally {
        if (!queuedUpdates.has(id) && (draftVersions[id] ?? 0) === change.revision) delete drafts.value[id]
      }
    }
  }
  finally { writingSession = false; busy.value = false }
}
async function apply(index: number): Promise<void> {
  if (busy.value) return
  const profile = profiles.value[index]!
  busy.value = true; exclusive.value = true; sequence++; error.value = ''
  try {
    if (isDesktop) {
      const result = await invokeHost<{ applied: number; skipped: number; failed: string[]; snapshot: Snapshot }>('apply_audio_profile', { name: profile.name })
      devices.value = result.snapshot.devices
      sessions.value = result.snapshot.sessions; warnings.value = result.snapshot.warnings
      setNotice(`「${profile.name}」：成功 ${result.applied} 个会话，跳过 ${result.skipped} 个未运行应用/设备${result.failed.length ? `，失败 ${result.failed.length} 个` : ''}。`)
      error.value = result.failed.join('；')
    } else {
      for (const setting of profile.settings) for (const row of sessions.value.filter(s => s.appKey === setting.appKey && s.deviceId === setting.deviceId)) { row.volume = setting.volume; row.muted = setting.muted }
      setNotice(`已在网页中模拟「${profile.name}」，没有改变系统声音。`)
    }
  } catch (e) { error.value = String(e) }
  finally { busy.value = false; exclusive.value = false }
}
async function deleteProfile(name: string): Promise<void> {
  if (busy.value) return
  if (confirmDeleteProfile.value !== name) {
    armConfirmDelete(name)
    return
  }
  clearConfirmDelete()
  busy.value = true; exclusive.value = true; error.value = ''
  try {
    if (isDesktop) {
      profiles.value = await invokeHost<Profile[]>('delete_audio_profile', { name })
    } else {
      profiles.value = profiles.value.filter(p => p.name !== name)
    }
    setNotice(`已删除声音配置「${name}」`)
  } catch (e) { error.value = String(e) }
  finally { busy.value = false; exclusive.value = false }
}
async function save(): Promise<void> {
  if (busy.value) return
  const name = profileName.value.trim()
  if (!name) { error.value = '先给声音配置起个名字。'; return }
  const settings: Setting[] = []
  for (const row of sessions.value) {
    if (!row.appKey) continue
    const previous = settings.find(s => s.appKey === row.appKey && s.deviceId === row.deviceId)
    if (previous && (previous.volume !== row.volume || previous.muted !== row.muted)) { error.value = `${row.name} 在同一设备有多个不同音量的会话，请先统一再保存。`; return }
    if (!previous) settings.push({ appKey: row.appKey, deviceId: row.deviceId, volume: row.volume, muted: row.muted })
  }
  if (!settings.length) { error.value = '没有可保存的应用会话。'; return }
  const profile = { name, settings }
  busy.value = true; exclusive.value = true; error.value = ''
  try {
    if (isDesktop) profiles.value = await invokeHost<Profile[]>('save_audio_profile', { profile })
    else { const index = profiles.value.findIndex(p => p.name === name); if (index >= 0) profiles.value[index] = profile; else if (profiles.value.length < 16) profiles.value.push(profile); else throw new Error('最多保存 16 个配置') }
    profileName.value = ''; setNotice(`已保存「${name}」${isDesktop ? '到本机' : '到本次网页演示'}。${sessions.value.some(s => !s.appKey) ? '无法识别应用身份的会话未保存。' : ''}`)
  } catch (e) { error.value = String(e) }
  finally { busy.value = false; exclusive.value = false }
}
function poll(): void { if (!document.hidden) void refresh(); timer = setTimeout(poll, 2500) }
watch(() => props.active, active => {
  if (active) {
    void refresh()
    void nextTick(syncSoundListScroll)
  }
})
onMounted(async () => {
  if (isDesktop) {
    try { const rows = await invokeHost<Profile[]>('list_audio_profiles'); if (!disposed) profiles.value = rows } catch (e) { error.value = String(e) }
    void listenHost<void>('audio-devices-changed', () => {
      if (!disposed) void refresh()
    }).then(off => { if (disposed) off(); else stopAudioWatch = off }).catch(() => {})
  }
  if (!disposed) poll()
})
onBeforeUnmount(() => { disposed = true; sequence++; queuedUpdates.clear(); clearTimeout(timer); clearTimeout(noticeTimer); clearTimeout(confirmDeleteTimer); stopAudioWatch?.() })
</script>

<template>
  <section class="audio-mixer" aria-label="应用声音调音台">
    <div class="mixer-heading">
      <div class="mixer-title-wrap">
        <span>应用声音</span>
        <span v-if="!isDesktop" class="simulation">网页模拟</span>
      </div>
      <div class="mixer-heading-actions">
        <button
          type="button"
          class="refresh-btn manage-btn"
          :class="{ 'is-open': visibilityDrawerOpen }"
          :aria-expanded="visibilityDrawerOpen"
          @click="visibilityDrawerOpen = !visibilityDrawerOpen"
        >
          {{ visibilityDrawerOpen ? '收起管理' : '管理显示项' }}
          <span v-if="visibilitySummary.totalHiddenCount > 0" class="hidden-count-badge">{{ visibilitySummary.totalHiddenCount }}</span>
        </button>
        <button v-if="isDesktop" class="refresh-btn" :disabled="busy" @click="refresh">刷新会话</button>
      </div>
    </div>
    <!-- 原面板内部「管理显示项」弹出抽屉：不弹独立悬浮窗，用在哪就在哪管 -->
    <div v-if="visibilityDrawerOpen" class="visibility-drawer scroll-y" role="region" aria-label="管理调音台显示项">
      <div class="drawer-head">
        <span>显示或隐藏输出设备与应用（即时生效）</span>
        <button type="button" class="drawer-close" @click="visibilityDrawerOpen = false">完成</button>
      </div>
      <p v-if="visibilityError" class="mixer-error" role="alert">{{ visibilityError }}</p>
      <div class="drawer-group">
        <div class="drawer-group-title">输出设备</div>
        <div v-for="row in visibilitySummary.devices" :key="`dev-${row.id}`" class="drawer-row">
          <span class="drawer-row-text">
            <span class="drawer-row-name">{{ row.name }}</span>
            <small v-if="row.sameName" class="drawer-row-meta">{{ row.id }}</small>
            <small v-if="row.missing" class="drawer-row-meta">当前未检测到</small>
          </span>
          <MotionSwitch
            :checked="row.visible"
            :disabled="visibilitySaving"
            :label="`显示输出设备：${row.name}`"
            @toggle="toggleVisibilityItem('devices', row, !row.visible)"
          />
        </div>
        <p v-if="!visibilitySummary.devices.length" class="drawer-empty">暂无可用的输出设备。</p>
      </div>
      <div class="drawer-group">
        <div class="drawer-group-title">应用会话</div>
        <div v-for="row in visibilitySummary.apps" :key="`app-${row.id}`" class="drawer-row">
          <span class="drawer-row-text">
            <span class="drawer-row-name">{{ row.name }}</span>
            <small v-if="row.sameName" class="drawer-row-meta">{{ row.id }}</small>
            <small v-if="row.missing" class="drawer-row-meta">当前没有声音会话</small>
          </span>
          <MotionSwitch
            :checked="row.visible"
            :disabled="visibilitySaving"
            :label="`显示应用：${row.name}`"
            @toggle="toggleVisibilityItem('apps', row, !row.visible)"
          />
        </div>
        <p v-if="!visibilitySummary.apps.length" class="drawer-empty">暂无可识别的应用。让应用播放一次声音后会出现在这里。</p>
      </div>
      <p v-if="visibilitySummary.hasUnidentifiedSessions" class="drawer-empty">部分会话无法识别所属应用，可通过输出设备开关隐藏。</p>
    </div>
    <div v-if="visibleDevices.length" class="output-devices" role="group" aria-label="默认音频输出设备">
      <button
        v-for="dev in visibleDevices"
        :key="dev.id"
        v-gsap-press="busy || state.ui.islandReducedMotion ? undefined : activeMotionPreset.buttonTap"
        type="button"
        class="device-chip"
        :class="{ active: dev.isDefault, switching: switchingDeviceId === dev.id }"
        :disabled="busy"
        :aria-pressed="!!dev.isDefault"
        :title="dev.isDefault ? `当前默认输出：${dev.name}` : `点击切换默认输出为：${dev.name}`"
        @click="switchOutputDevice(dev)"
      >
        <i class="dev-dot" aria-hidden="true" />
        <span>{{ compactDeviceLabel(dev.name) }}</span>
      </button>
    </div>
    <div v-if="profiles.length" class="sound-profiles" aria-label="声音配置">
      <div v-for="(profile, i) in profiles" :key="profile.name" class="profile-chip">
        <button
          v-gsap-press="busy || state.ui.islandReducedMotion ? undefined : activeMotionPreset.buttonTap"
          type="button"
          class="profile-apply"
          :disabled="busy"
          :aria-pressed="activeProfile === profile.name"
          @click="clearConfirmDelete(); apply(i)"
        >{{ profile.name }}</button>
        <button
          type="button"
          class="profile-del"
          :class="{ 'is-confirm': confirmDeleteProfile === profile.name }"
          :disabled="busy"
          :title="confirmDeleteProfile === profile.name ? `再次点击确认删除「${profile.name}」` : `删除配置「${profile.name}」`"
          :aria-label="confirmDeleteProfile === profile.name ? `确认删除 ${profile.name}` : `删除 ${profile.name}`"
          @click.stop="deleteProfile(profile.name)"
        >{{ confirmDeleteProfile === profile.name ? '删?' : '×' }}</button>
      </div>
    </div>
    <div v-if="!sessions.length" class="mixer-empty-card" role="status">
      <span class="empty-guide-icon" aria-hidden="true">
        <Icon name="volume" :size="20" />
      </span>
      <strong class="empty-guide-title">{{ readError ? '暂时无法读取音频会话' : '暂无音频会话' }}</strong>
      <p class="empty-guide-desc">{{ readError ? '系统音频服务响应异常，可尝试重新拉取当前会话列表。' : '让任意应用播放声音后，即可在此独立调节音量与静音。' }}</p>
      <button
        v-gsap-press="busy || state.ui.islandReducedMotion ? undefined : activeMotionPreset.buttonTap"
        type="button"
        class="empty-guide-cta"
        :disabled="busy"
        @click="isDesktop ? refresh() : setNotice('网页演示态已刷新，请在桌面版连接真实系统音频。')"
      >
        <Icon name="refresh" :size="13" />
        <span>刷新音频会话</span>
      </button>
    </div>
    <div v-else-if="!visibleSessions.length" class="mixer-empty-card" role="status">
      <span class="empty-guide-icon" aria-hidden="true">
        <Icon name="eye-off" :size="20" />
      </span>
      <strong class="empty-guide-title">当前音频条目均已隐藏</strong>
      <p class="empty-guide-desc">可在右上角显示管理抽屉中随时恢复需要的输出设备或应用。</p>
      <button
        v-gsap-press="state.ui.islandReducedMotion ? undefined : activeMotionPreset.buttonTap"
        type="button"
        class="empty-guide-cta"
        @click="visibilityDrawerOpen = true"
      >
        <span>打开管理显示项</span>
      </button>
    </div>
    <div
      v-else
      ref="soundListEl"
      class="sound-list scroll-y"
      :class="{ 'has-scroll-top': hasScrollTop, 'has-scroll-bottom': hasScrollBottom }"
      @scroll.passive="syncSoundListScroll"
    >
    <div v-for="session in visibleSessions" :key="session.id" class="sound-channel" :class="{ muted: session.muted }">
      <div class="channel-top">
        <div class="channel-info">
          <span
            v-gsap-pulse="session.active && !session.muted && !state.ui.islandReducedMotion ? { scale: [1, 1.35], opacity: [0.8, 1], duration: 1.6 } : null"
            class="state-dot"
            :class="{ active: session.active && !session.muted }"
            aria-hidden="true"
          />
          <strong :title="session.name">{{ session.name }}</strong>
          <small class="device-name" :title="session.deviceName">{{ session.deviceName }}</small>
          <span v-if="session.muted" class="mute-status">静音</span>
        </div>
        <button v-gsap-press="busy || state.ui.islandReducedMotion ? undefined : activeMotionPreset.buttonTap" class="mute" :disabled="busy" :aria-pressed="session.muted" :aria-label="`${session.muted ? '取消' : ''}静音${session.name}`" @click="update(session, undefined, !session.muted)">{{ session.muted ? '恢复' : '静音' }}</button>
      </div>
      <div class="volume-control" :style="{ '--volume-progress': `${displayedVolume(session)}%` }">
        <LiquidGlassSlider v-if="isCrystal" class="volume-glass" variant="spec" :model-value="displayedVolume(session)" :disabled="exclusive" :min="0" :max="100" :step="1" :color="session.muted ? 'var(--text-3)' : 'var(--volume-fill)'" :aria-label="`${session.name}音量`" :aria-valuetext="`${displayedVolume(session)}%${session.muted ? '，已静音' : ''}`" @input="draftVolumeValue(session.id, $event)" @change="update(session, $event)" />
        <input v-else class="volume-slider" :value="displayedVolume(session)" :disabled="exclusive" type="range" min="0" max="100" step="1" :aria-label="`${session.name}音量`" :aria-valuetext="`${displayedVolume(session)}%${session.muted ? '，已静音' : ''}`" @input="draftVolume(session.id, $event)" @change="update(session, Number(($event.target as HTMLInputElement).value))" />
        <output class="volume-readout" aria-hidden="true"><b>{{ displayedVolume(session) }}</b><span>%</span></output>
      </div>
    </div>
    </div>
    <form class="save-profile" @submit.prevent="save"><input v-model="profileName" maxlength="20" placeholder="保存当前为预设，如：开会、游戏…" aria-label="声音配置名称" /><button type="submit" :disabled="busy || !sessions.length">保存配置</button></form>
    <p v-if="notice" class="mixer-feedback" role="status">{{ notice }}</p>
    <p v-if="error" class="mixer-error" role="alert">{{ error }}</p><p v-if="readError" class="mixer-error" role="alert">{{ readError }}</p><p v-for="warning in warnings" :key="warning" class="mixer-notice">{{ warning }}</p>
  </section>
</template>

<style scoped>
.audio-mixer { display:flex; flex-direction:column; height:auto; max-height:368px; min-height:0; overflow:hidden; color:var(--text); font-size:12px; }
.mixer-heading { flex-shrink:0; display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px; }
.mixer-title-wrap { display:inline-flex; align-items:center; gap:6px; font-weight:600; font-size:12px; color:var(--text); }
.mixer-heading-actions { display:inline-flex; align-items:center; gap:4px; }
.refresh-btn { display:inline-flex; align-items:center; gap:4px; height:24px; padding:0 10px; border:0; border-radius:8px; background:var(--fill-2); color:var(--text-2); font-size:11px; font-weight:500; cursor:pointer; transition:background-color var(--dur-fast) var(--ease),color var(--dur-fast) var(--ease),transform var(--dur-fast) var(--ease); }
.refresh-btn:hover:not(:disabled) { background:var(--hover); color:var(--text); }
.manage-btn.is-open { background:var(--accent-weak); color:var(--accent-ink, var(--accent)); font-weight:600; }
.hidden-count-badge { display:inline-flex; align-items:center; justify-content:center; min-width:15px; height:15px; padding:0 4px; border-radius:999px; background:var(--accent); color:var(--accent-text, var(--surface)); font-size:11px; font-weight:600; font-variant-numeric:tabular-nums; }
.visibility-drawer { flex-shrink:0; max-height:172px; overflow-y:auto; overscroll-behavior:contain; margin-bottom:8px; padding:8px; border-radius:12px; border:0; background:var(--pane-surface, var(--surface-2)); backdrop-filter:var(--glass-backdrop, none); display:flex; flex-direction:column; gap:8px; }
.drawer-head { display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:11px; color:var(--text-2); }
.drawer-close { height:24px; padding:0 10px; border:0; border-radius:8px; background:var(--fill-2); color:var(--text); font-size:11px; font-weight:500; cursor:pointer; transition:background-color var(--dur-fast) var(--ease); }
.drawer-close:hover { background:var(--hover); }
.drawer-group { display:flex; flex-direction:column; gap:4px; padding-top:4px; border-top:0; }
.drawer-group-title { font-size:11px; font-weight:600; color:var(--text-3); }
.drawer-row { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:4px 0; }
.drawer-row-text { flex:1; min-width:0; display:flex; flex-direction:column; gap:1px; }
.drawer-row-name { font-size:12px; color:var(--text); overflow-wrap:anywhere; }
.drawer-row-meta { font-size:11px; color:var(--text-3); overflow-wrap:anywhere; }
.drawer-empty { margin:4px 0 0; font-size:11px; color:var(--text-3); }
.inline-manage-link { border:0; padding:0 4px; background:transparent; color:var(--accent-ink, var(--accent)); font:inherit; font-weight:600; cursor:pointer; text-decoration:underline; }
.simulation { display:inline-flex; align-items:center; height:20px; padding:0 8px; border:0; border-radius:999px; background:var(--fill-2); color:var(--text-3); font-size:11px; font-weight:500; }
/* 输出设备列表最多展示两行并启用局部细轨滚动，防止多设备（8~10 个）把下方音量列表挤扁或拉高面板 */
.output-devices { flex-shrink:0; display:flex; flex-wrap:wrap; align-content:flex-start; gap:4px; max-height:60px; overflow-y:auto; overscroll-behavior:contain; scrollbar-width:thin; scrollbar-color:var(--line-strong) transparent; padding:0 2px 6px 0; margin-bottom:2px; }
.output-devices::-webkit-scrollbar { width:5px; }
.output-devices::-webkit-scrollbar-track { background:transparent; }
.output-devices::-webkit-scrollbar-thumb { background:var(--line-strong); border-radius:99px; }
.device-chip { display:inline-flex; align-items:center; gap:6px; max-width:100%; height:24px; padding:0 10px; border:0; border-radius:999px; background:var(--fill-1); color:var(--text-2); font-size:12px; font-weight:500; cursor:pointer; transition:background-color var(--dur-fast) var(--ease),color var(--dur-fast) var(--ease),transform var(--dur-fast) var(--ease); }
.device-chip span { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.device-chip .dev-dot { flex:none; width:6px; height:6px; border-radius:50%; background:var(--text-3); opacity:.5; }
.device-chip:hover:not(.active):not(:disabled) { background:var(--fill-2); color:var(--text); }
.device-chip.active { background:var(--accent-weak); color:var(--accent-ink, var(--accent)); font-weight:600; border:0; box-shadow:none; }
.device-chip.active .dev-dot { background:var(--accent); box-shadow:none; opacity:1; }
.device-chip.switching { opacity:.65; cursor:wait; }
.sound-profiles { flex-shrink:0; display:flex; flex-wrap:wrap; gap:4px; margin-bottom:8px; }
.profile-chip { display:inline-flex; align-items:stretch; }
.sound-profiles .profile-apply { height:24px; padding:0 10px; border:0; border-radius:999px 0 0 999px; background:var(--fill-1); color:var(--text-2); font-size:12px; font-weight:500; cursor:pointer; transition:background-color var(--dur-fast) var(--ease),color var(--dur-fast) var(--ease),transform var(--dur-fast) var(--ease); }
.sound-profiles .profile-apply:hover:not([aria-pressed=true]):not(:disabled) { background:var(--fill-2); color:var(--text); }
.sound-profiles .profile-apply[aria-pressed=true] { background:var(--accent-weak); color:var(--accent-ink, var(--accent)); font-weight:600; border:0; }
.sound-profiles .profile-del { min-width:20px; padding:0 4px; border:0; border-radius:0 999px 999px 0; background:var(--fill-1); color:var(--text-3); font-size:11px; line-height:1; cursor:pointer; transition:background-color var(--dur-fast) var(--ease),color var(--dur-fast) var(--ease); }
.sound-profiles .profile-del:hover:not(:disabled) { background:var(--danger-weak); color:var(--danger); }
.sound-profiles .profile-del.is-confirm { background:var(--danger); color:var(--danger-text); font-weight:600; }
.mixer-feedback { flex-shrink:0; font-size:11px; color:var(--accent-ink, var(--accent)); line-height:1.55; margin:4px 0 0; }
/* 仅声音列表承担纵向滚动，上限固定防止撑爆外层高度；通道条目禁止压缩，沿用细腻细轨滚动条 */
.sound-list { flex:0 1 auto; min-height:0; max-height:208px; overflow-y:auto; overscroll-behavior:contain; scrollbar-width:thin; scrollbar-color:var(--line-strong) transparent; display:flex; flex-direction:column; gap:2px; padding:6px 3px 6px 4px; margin-bottom:8px; border-radius:12px; background:var(--fill-1); }
/* 仅当列表离开顶/底端时施加 16px 极轻柔和渐隐，静止到顶时不虚化首条文字与控件 */
.sound-list.has-scroll-top { -webkit-mask-image:linear-gradient(to bottom, transparent 0, #000 16px, #000 100%); mask-image:linear-gradient(to bottom, transparent 0, #000 16px, #000 100%); }
.sound-list.has-scroll-bottom { -webkit-mask-image:linear-gradient(to bottom, #000 0, #000 calc(100% - 16px), transparent 100%); mask-image:linear-gradient(to bottom, #000 0, #000 calc(100% - 16px), transparent 100%); }
.sound-list.has-scroll-top.has-scroll-bottom { -webkit-mask-image:linear-gradient(to bottom, transparent 0, #000 16px, #000 calc(100% - 16px), transparent 100%); mask-image:linear-gradient(to bottom, transparent 0, #000 16px, #000 calc(100% - 16px), transparent 100%); }
.sound-list::-webkit-scrollbar,
.visibility-drawer::-webkit-scrollbar { width:6px; }
.sound-list::-webkit-scrollbar-track,
.visibility-drawer::-webkit-scrollbar-track { background:transparent; }
.sound-list::-webkit-scrollbar-thumb,
.visibility-drawer::-webkit-scrollbar-thumb { background:var(--line-strong); border-radius:99px; border:1px solid transparent; background-clip:content-box; }
.sound-list::-webkit-scrollbar-thumb:hover,
.visibility-drawer::-webkit-scrollbar-thumb:hover { background:var(--text-3); border:1px solid transparent; background-clip:content-box; }
.sound-channel { flex-shrink:0; display:flex; flex-direction:column; gap:4px; min-height:44px; padding:6px 8px; border:0; border-radius:8px; transition:background-color var(--dur-fast) var(--ease); }
.sound-channel:hover { background:var(--fill-2); }
.channel-top { display:flex; align-items:center; justify-content:space-between; gap:8px; min-width:0; }
.channel-info { display:flex; align-items:center; gap:6px; flex:1; min-width:0; padding-left:2px; }
.state-dot { flex:none; width:6px; height:6px; border-radius:50%; background:var(--text-3); opacity:.65; }
.state-dot.active { background:var(--accent); box-shadow:none; opacity:1; }
.channel-info strong { font-size:12px; font-weight:500; color:var(--text); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mute-status { flex:none; color:var(--danger); font-size:11px; font-weight:600; }
.device-name { flex:1; min-width:0; color:var(--text-3); font-size:11px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mixer-error { flex-shrink:0; color:var(--danger); font-size:11px; line-height:1.6; }
.volume-control { --volume-fill:var(--accent); display:grid; grid-template-columns:minmax(0,1fr) minmax(48px,auto); align-items:center; gap:8px; padding-right:4px; }
.volume-slider { appearance:none; -webkit-appearance:none; display:block; min-width:0; width:100%; height:24px; margin:0; padding:0; border:0; background:transparent; cursor:pointer; accent-color:var(--accent); }
.volume-slider::-webkit-slider-runnable-track { height:4px; border-radius:999px; box-shadow:none; transition:height var(--dur-fast) var(--ease); background:linear-gradient(to right,var(--volume-fill) 0 var(--volume-progress),var(--fill-1) var(--volume-progress) 100%); }
.volume-slider::-webkit-slider-thumb { -webkit-appearance:none; appearance:none; box-sizing:border-box; width:14px; height:14px; margin-top:-5px; border:1px solid var(--line-strong); transition:margin-top var(--dur-fast) var(--ease); border-radius:50%; background:var(--slider-knob-bg); box-shadow:var(--switch-knob-shadow, 0 1px 3px rgb(0 0 0 / .24)); }
.volume-slider::-moz-range-track { height:4px; border-radius:999px; box-shadow:none; transition:height var(--dur-fast) var(--ease); background:linear-gradient(to right,var(--volume-fill) 0 var(--volume-progress),var(--fill-1) var(--volume-progress) 100%); }
.volume-slider::-moz-range-thumb { box-sizing:border-box; width:14px; height:14px; border:1px solid var(--line-strong); border-radius:50%; background:var(--slider-knob-bg); box-shadow:var(--switch-knob-shadow, 0 1px 3px rgb(0 0 0 / .24)); }
.volume-slider:is(:hover,:active):not(:disabled)::-webkit-slider-runnable-track { height:6px; }
.volume-slider:is(:hover,:active):not(:disabled)::-moz-range-track { height:6px; }
.volume-slider:is(:hover,:active):not(:disabled)::-webkit-slider-thumb { margin-top:-4px; }
.volume-slider:focus-visible { outline:none; box-shadow:0 0 0 2px var(--accent-weak); border-radius:6px; }
.volume-slider:disabled { cursor:wait; opacity:.55; }
.volume-control .volume-glass { min-width:0; width:100%; }
.volume-readout { display:flex; flex-shrink:0; align-items:baseline; justify-content:flex-end; gap:1px; min-width:46px; padding-right:4px; white-space:nowrap; color:var(--text-2); font-family:var(--font-mono); font-variant-numeric:tabular-nums; }
.volume-readout b { font-size:12px; font-weight:500; color:var(--text); }
.volume-readout span { color:var(--text-3); font-size:11px; }
.muted .volume-control { --volume-fill:var(--text-3); }
.muted .channel-info strong { color:var(--text-2); }
.mute { flex:none; height:24px; padding:0 10px; border:0; border-radius:8px; background:var(--fill-2); color:var(--text-2); font-size:11px; font-weight:500; cursor:pointer; transition:background-color var(--dur-fast) var(--ease),color var(--dur-fast) var(--ease),transform var(--dur-fast) var(--ease); }
.mute:hover:not(:disabled) { background:var(--hover); color:var(--text); }
.muted .mute { background:var(--accent-weak); color:var(--accent-ink, var(--accent)); font-weight:600; }
.save-profile { flex-shrink:0; display:flex; gap:6px; margin-top:8px; padding-top:0; border-top:0; }
.save-profile input { min-width:0; flex:1; height:32px; padding:0 12px; border:0; background:var(--fill-1); border-radius:10px; font:12px var(--font-sans); color:var(--text); transition:box-shadow var(--dur-fast) var(--ease); }
.save-profile input::placeholder { color:var(--text-3); }
.save-profile input:focus-visible { outline:none; box-shadow:0 0 0 2px var(--accent-weak); }
.save-profile button { height:32px; padding:0 12px; border:0; border-radius:8px; background:var(--accent-weak); color:var(--accent-ink, var(--accent)); font-size:12px; font-weight:500; white-space:nowrap; cursor:pointer; transition:background-color var(--dur-fast) var(--ease),color var(--dur-fast) var(--ease),transform var(--dur-fast) var(--ease); }
.save-profile button:hover:not(:disabled) { background:color-mix(in oklch, var(--accent) 26%, transparent); color:var(--accent-ink, var(--accent)); }
.save-profile button:disabled { opacity:.56; cursor:not-allowed; }
.mixer-empty-card { flex:1 1 auto; min-height:0; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:4px; margin:4px 0; padding:16px 12px; border:0; border-radius:12px; background:var(--fill-1); text-align:center; }
.empty-guide-icon { display:grid; place-items:center; width:34px; height:34px; margin-bottom:4px; border-radius:8px; background:var(--fill-2); color:var(--text-3); }
.empty-guide-title { font-size:13px; font-weight:600; color:var(--text); }
.empty-guide-desc { margin:0; max-width:260px; font-size:12px; line-height:1.5; color:var(--text-2); }
.empty-guide-cta { display:inline-flex; align-items:center; justify-content:center; gap:4px; height:28px; margin-top:4px; padding:0 12px; border:0; border-radius:8px; background:var(--accent-weak); color:var(--accent-ink, var(--accent)); font-size:12px; font-weight:500; cursor:pointer; transition:background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease); }
.empty-guide-cta:hover:not(:disabled) { background:color-mix(in oklch, var(--accent) 26%, transparent); }
.mixer-notice,.mixer-boundary { flex-shrink:0; font-size:11px; color:var(--text-2); line-height:1.6; margin:4px 0 0; }
.mixer-boundary { margin-top:4px; }
@media (prefers-reduced-motion:reduce) { .volume-slider::-webkit-slider-thumb { transition:none; } }
</style>
