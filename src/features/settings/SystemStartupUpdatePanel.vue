<script setup lang="ts">
/**
 * 系统与数据分区首屏直达组件：Windows 开机自启（含多路径冲突一键接管）+ 版本与手动更新检查。
 * - 完整保留第七轮修复的多路径自启真实状态反映与「改为当前程序自启」一键接管；
 * - 同步提供「下次启动时检查更新」即时开关与版本更新说明展示。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { version as appVersion } from '../../../package.json'
import MotionSwitch from '@/components/MotionSwitch.vue'
import { defaultIslandAppearance, invokeHost, isDesktop } from '@/lib/desktop/desktop'
import { pushToast, state } from '@/store'

interface StartupStatusPayload {
  enabled: boolean
  conflict: boolean
  stale?: boolean
  systemDisabled?: boolean
  configuredPath?: string | null
  configuredEnabled?: boolean
}

const startupBusy = ref(false)
const startupError = ref('')
const startup = ref<StartupStatusPayload | null>(null)
const updateBusy = ref(false)
const update = ref<{ state: string; current: string; version?: string; notes?: string; details: string } | null>(null)
const autoCheckBusy = ref(false)

/** 开关真实反映 Windows 自启启用态（即便注册表指向另一目录的存活副本，也如实展示已开启并给出接管按钮）。 */
const startupSwitchChecked = computed(() =>
  Boolean(startup.value?.enabled || (startup.value?.conflict && startup.value?.configuredEnabled))
)

function refreshStartupStatus(): void {
  if (!isDesktop || startupBusy.value) return
  void invokeHost<StartupStatusPayload>('startup_status')
    .then(result => {
      startup.value = result
      startupError.value = ''
    })
    .catch(error => {
      startupError.value = String(error)
    })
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

async function toggleAutoCheckUpdates(): Promise<void> {
  if (autoCheckBusy.value) return
  const next = !state.ui.islandAppearance.autoCheckUpdates
  const nextAppearance = {
    ...defaultIslandAppearance(),
    ...state.ui.islandAppearance,
    autoCheckUpdates: next
  }
  autoCheckBusy.value = true
  try {
    if (!isDesktop) {
      state.ui.islandAppearance = nextAppearance
      return
    }
    await invokeHost('save_island_appearance', {
      appearance: nextAppearance,
      anchor: state.ui.islandAnchor,
      hoverMs: state.ui.islandHoverMs,
      leaveMs: state.ui.islandLeaveMs,
      reducedMotion: state.ui.islandReducedMotion
    })
  } catch (error) {
    pushToast(String(error), 'error')
  } finally {
    autoCheckBusy.value = false
  }
}

async function checkUpdate(): Promise<void> {
  if (updateBusy.value) return
  updateBusy.value = true
  try {
    update.value = await invokeHost('check_deskhub_updates')
  } catch (error) {
    pushToast(String(error), 'error')
  } finally {
    updateBusy.value = false
  }
}

function openReleases(): void {
  void invokeHost('open_deskhub_release_page').catch(error => pushToast(String(error), 'error'))
}

function loadStatus(): void {
  if (!isDesktop) return
  refreshStartupStatus()
  void invokeHost<typeof update.value>('last_deskhub_update')
    .then(result => {
      if (!updateBusy.value && result) update.value = result
    })
    .catch(() => {})
}

onMounted(() => {
  loadStatus()
  if (isDesktop) {
    window.addEventListener('focus', refreshStartupStatus)
  }
})

onBeforeUnmount(() => {
  if (isDesktop) {
    window.removeEventListener('focus', refreshStartupStatus)
  }
})

watch(() => state.ui.settingsOpen, open => {
  if (open) loadStatus()
})
</script>

<template>
  <section data-setting-anchor="system-startup" aria-label="开机自启">
    <h4 class="sub-title">开机自启 <span class="save-mode">实时同步 Windows 启动项</span></h4>
    <div class="card">
      <div class="set-row">
        <span class="set-text">
          <span class="set-label">Windows 登录时启动</span>
          <span class="set-desc">{{ isDesktop ? '仅修改当前用户的启动项，实时同步 Windows 注册表与启动审批状态。' : '桌面版可用。' }}</span>
        </span>
        <MotionSwitch
          :checked="startupSwitchChecked"
          :disabled="!startup || startupBusy || !isDesktop"
          label="Windows 登录时启动"
          @toggle="toggleStartup"
        />
      </div>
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
  </section>

  <section data-setting-anchor="system-updates" aria-label="版本与更新">
    <h4 class="sub-title">
      版本与更新
      <span class="save-mode">v{{ appVersion }} · 便携版手动更新</span>
    </h4>
    <div class="card">
      <div class="set-row">
        <span class="set-text">
          <span class="set-label">下次启动时检查更新</span>
          <span class="set-desc">仅检查是否有新版本发布，绝不自动下载或重启。</span>
        </span>
        <MotionSwitch
          :checked="Boolean(state.ui.islandAppearance.autoCheckUpdates)"
          :disabled="autoCheckBusy"
          label="下次启动时检查更新"
          @toggle="toggleAutoCheckUpdates"
        />
      </div>
      <div class="set-row">
        <span class="set-text">
          <span class="set-label">DesktopHub Lite v{{ appVersion }}</span>
          <span class="set-desc">默认跨版本共享独立数据目录，升级或覆盖程序包不会丢失配置。</span>
        </span>
        <div class="actions">
          <button class="btn btn-sm" type="button" :disabled="updateBusy || !isDesktop" @click="checkUpdate">
            {{ updateBusy ? '检查中…' : update?.state === 'error' ? '重试检查' : '检查更新' }}
          </button>
          <button class="btn btn-sm" type="button" :disabled="!isDesktop" @click="openReleases">
            查看发布页
          </button>
        </div>
      </div>
    </div>
    <p v-if="update" class="inline-feedback" :class="{ error: update.state === 'error' }" role="status">
      当前 {{ update.current }}<template v-if="update.version"> · 发现 {{ update.version }}</template>：{{ update.details }}
    </p>
    <details v-if="update?.notes">
      <summary>查看更新说明</summary>
      <pre class="release-notes">{{ update.notes }}</pre>
    </details>
  </section>
</template>

<style scoped>
.startup-conflict-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 8px;
}
.startup-conflict-row > .inline-feedback {
  margin: 0;
  flex: 1;
  min-width: 200px;
  overflow-wrap: anywhere;
}
.release-notes {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 12px;
  color: var(--text-2);
}
</style>
