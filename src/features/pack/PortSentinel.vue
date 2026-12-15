<script setup lang="ts">
/**
 * 控制台内嵌「本地端口哨兵」视图：
 * - 实时扫描本机 TCP LISTEN 监听端口，支持「仅开发服务 / 全部端口」切换与搜索；
 * - 等宽数字展示端口、进程名、PID、内存占用，悬停可查完整命令行；
 * - 每行提供浏览器打开、复制地址、安全结束进程（行内轻确认，绝不弹阻塞弹窗或独立 Toast）。
 */
import { computed, onBeforeUnmount, onMounted, ref, watchEffect } from 'vue'
import Icon from '@/components/Icon.vue'
import LiquidGlassSlideConfirm from '@/components/liquid/LiquidGlassSlideConfirm.vue'
import { invokeHost, isDesktop } from '@/lib/desktop/desktop'
import { useCrystalThemeActive } from '@/lib/liquidGlass/useGlassHost'
import {
  buildLocalPortUrl,
  filterListeningPorts,
  formatMemoryMb,
  MOCK_LISTENING_PORTS,
  type ListeningPortEntry
} from './portSentinelLogic'

const entries = ref<ListeningPortEntry[]>([])
const loading = ref(false)
const devOnly = ref(true)
const query = ref('')
const confirmKillPid = ref<number | null>(null)
const killingPid = ref<number | null>(null)
const copiedPort = ref<number | null>(null)
const inlineStatus = ref<{ tone: 'info' | 'error'; text: string } | null>(null)

let copiedTimer: ReturnType<typeof setTimeout> | undefined
let statusTimer: ReturnType<typeof setTimeout> | undefined
let disposed = false
let pendingRefresh = false

const isCrystal = useCrystalThemeActive()
const devCount = computed(() => entries.value.filter(item => item.isDevLikely).length)
const filteredPorts = computed(() => filterListeningPorts(entries.value, devOnly.value, query.value))
const confirmKillEntry = computed(() => entries.value.find(item => item.pid === confirmKillPid.value) ?? null)

/** 向控制台回传一句摘要，用作灵动岛左上角实时状态（「端口哨兵 · N 个开发服务」）。 */
const emit = defineEmits<{ summary: [text: string] }>()
watchEffect(() => {
  if (loading.value && !entries.value.length) return emit('summary', '扫描中…')
  emit('summary', devOnly.value ? `${devCount.value} 个开发服务` : `${entries.value.length} 个监听端口`)
})

function setInlineStatus(text: string, tone: 'info' | 'error' = 'info', ttlMs = 3600): void {
  inlineStatus.value = { text, tone }
  clearTimeout(statusTimer)
  if (ttlMs > 0) {
    statusTimer = setTimeout(() => {
      inlineStatus.value = null
    }, ttlMs)
  }
}

async function refreshPorts(): Promise<void> {
  if (loading.value) {
    // 正在扫描时收到新的刷新请求（例如刚结束某进程），标记排队待本轮结束后立即补刷
    pendingRefresh = true
    return
  }
  loading.value = true
  confirmKillPid.value = null
  try {
    do {
      pendingRefresh = false
      if (!isDesktop) {
        entries.value = [...MOCK_LISTENING_PORTS]
        continue
      }
      const list = await invokeHost<ListeningPortEntry[]>('list_listening_ports')
      if (!disposed) {
        entries.value = list
      }
    } while (pendingRefresh && !disposed)
  } catch (error) {
    if (!disposed) {
      setInlineStatus(error instanceof Error ? error.message : String(error), 'error')
    }
  } finally {
    if (!disposed) {
      loading.value = false
      if (pendingRefresh) {
        pendingRefresh = false
        void refreshPorts()
      }
    } else {
      pendingRefresh = false
    }
  }
}

async function openInBrowser(port: number): Promise<void> {
  const url = buildLocalPortUrl(port)
  if (!isDesktop) {
    window.open(url, '_blank', 'noopener,noreferrer')
    return
  }
  try {
    await invokeHost('open_external_url', { url })
    setInlineStatus(`已在浏览器打开 ${url}`)
  } catch (error) {
    setInlineStatus(error instanceof Error ? error.message : String(error), 'error')
  }
}

async function copyPortUrl(port: number): Promise<void> {
  const url = buildLocalPortUrl(port)
  try {
    if (isDesktop) {
      await invokeHost('copy_island_text', { text: url })
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url)
    }
    copiedPort.value = port
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copiedPort.value = null
    }, 1400)
    setInlineStatus(`已复制 ${url}`)
  } catch (error) {
    setInlineStatus(error instanceof Error ? error.message : String(error), 'error')
  }
}

function requestKill(entry: ListeningPortEntry): void {
  if (entry.protected) {
    setInlineStatus(`受保护的系统核心进程（${entry.processName}），不可结束`, 'error')
    return
  }
  confirmKillPid.value = confirmKillPid.value === entry.pid ? null : entry.pid
}

async function confirmKill(entry: ListeningPortEntry): Promise<boolean> {
  if (killingPid.value !== null) return false
  killingPid.value = entry.pid
  confirmKillPid.value = null
  let ok = false
  try {
    if (!isDesktop) {
      entries.value = entries.value.filter(item => item.pid !== entry.pid)
      setInlineStatus(`已模拟结束 ${entry.processName}（PID ${entry.pid}）`)
      ok = true
      return ok
    }
    const label = `${entry.processName}（PID ${entry.pid}）`
    // 高权限 / 跨账户目标会触发系统管理员授权（UAC），先提示正在等待授权
    setInlineStatus(
      entry.requiresElevation ? `正在请求管理员授权结束 ${label}…` : `正在结束 ${label}…`,
      'info',
      0
    )
    try {
      const msg = await invokeHost<string>('kill_port_process', {
        pid: entry.pid,
        expectedProcessName: entry.processName
      })
      ok = true
      if (!disposed) {
        setInlineStatus(msg || `已结束 ${label}`)
        await refreshPorts()
      }
    } catch (error) {
      if (!disposed) {
        // 失败也刷新列表（目标可能已自行退出），并在原面板内保留失败原因
        await refreshPorts()
        if (!disposed) {
          setInlineStatus(error instanceof Error ? error.message : String(error), 'error', 6000)
        }
      }
    }
    return ok
  } finally {
    if (!disposed) killingPid.value = null
  }
}

/** 流晶主题滑动确认：失败时抛出，让滑条复位而不是误显示「已结束」。 */
async function confirmKillFromSlider(): Promise<void> {
  const entry = confirmKillEntry.value
  if (!entry) return
  const ok = await confirmKill(entry)
  if (!ok) throw new Error('kill failed')
}

onMounted(() => {
  void refreshPorts()
})

onBeforeUnmount(() => {
  disposed = true
  pendingRefresh = false
  clearTimeout(copiedTimer)
  clearTimeout(statusTimer)
})
</script>

<template>
  <section class="port-sentinel" aria-label="本地端口哨兵">
    <div class="sentinel-bar">
      <div class="filter-pills" role="group" aria-label="端口范围">
        <button
          type="button"
          class="pill-btn"
          :class="{ 'is-active': devOnly }"
          @click="devOnly = true"
        >
          仅开发服务
          <span class="pill-count tnum">{{ devCount }}</span>
        </button>
        <button
          type="button"
          class="pill-btn"
          :class="{ 'is-active': !devOnly }"
          @click="devOnly = false"
        >
          全部端口
          <span class="pill-count tnum">{{ entries.length }}</span>
        </button>
      </div>

      <label class="search-box">
        <Icon name="search" :size="12" />
        <input
          v-model="query"
          type="search"
          placeholder="端口 / 进程名…"
          aria-label="筛选端口或进程"
        />
      </label>

      <button
        type="button"
        class="refresh-btn"
        :disabled="loading"
        title="刷新本地监听端口"
        aria-label="刷新端口列表"
        @click="refreshPorts"
      >
        <Icon name="refresh" :size="12" :class="{ spin: loading }" />
      </button>
    </div>

    <div
      v-if="inlineStatus"
      class="inline-status"
      :class="`is-${inlineStatus.tone}`"
      role="status"
    >
      <span>{{ inlineStatus.text }}</span>
      <button type="button" class="status-close" aria-label="关闭提示" @click="inlineStatus = null">
        <Icon name="close" :size="11" />
      </button>
    </div>

    <p v-if="loading && !entries.length" class="empty-hint">正在扫描本机监听端口…</p>
    <div v-else-if="!filteredPorts.length" class="empty-box">
      <p class="empty-hint">
        {{
          query.trim()
            ? '没有匹配的监听端口'
            : devOnly && entries.length
              ? `当前未检测到常见开发服务（共 ${entries.length} 个系统/其他监听端口）`
              : '当前未检测到 TCP 监听端口'
        }}
      </p>
      <button
        v-if="devOnly && !query.trim() && entries.length"
        type="button"
        class="link-btn"
        @click="devOnly = false"
      >
        查看全部端口
      </button>
    </div>

    <ul v-else class="port-list scroll-y">
      <li
        v-for="item in filteredPorts"
        :key="`${item.port}-${item.pid}`"
        class="port-row"
        :class="{ 'is-dev': item.isDevLikely, 'is-protected': item.protected }"
      >
        <div class="port-main" :title="item.commandLine || `${item.processName} (${item.addr}:${item.port})`">
          <span class="port-badge tnum" :class="{ 'is-dev': item.isDevLikely }">
            :{{ item.port }}
          </span>
          <div class="proc-info">
            <div class="proc-top">
              <strong class="proc-name">{{ item.processName }}</strong>
              <span class="proc-meta tnum">PID {{ item.pid }}</span>
              <span class="proc-meta tnum">{{ formatMemoryMb(item.memoryMb) }}</span>
              <span v-if="item.protected" class="prot-tag" title="系统核心进程受保护，禁止误杀">系统</span>
              <span
                v-else-if="item.requiresElevation"
                class="prot-tag is-admin"
                title="当前为普通权限，结束后台服务进程时会请求管理员授权"
              >需授权</span>
            </div>
            <p class="proc-cmd" :title="item.commandLine || `${item.addr}:${item.port}`">
              {{ item.commandLine || `${item.addr}:${item.port}` }}
            </p>
          </div>
        </div>

        <div class="port-ops">
          <template v-if="confirmKillPid === item.pid">
            <button
              v-if="!isCrystal"
              type="button"
              class="op-confirm-danger"
              :disabled="killingPid === item.pid"
              @click="confirmKill(item)"
            >
              确认结束
            </button>
            <button
              type="button"
              class="op-confirm-cancel"
              @click="confirmKillPid = null"
            >
              取消
            </button>
          </template>
          <template v-else>
            <button
              type="button"
              class="op-icon"
              :title="`在浏览器打开 http://127.0.0.1:${item.port}`"
              :aria-label="`浏览器打开端口 ${item.port}`"
              @click="openInBrowser(item.port)"
            >
              <Icon name="external" :size="12" />
            </button>
            <button
              type="button"
              class="op-icon"
              :class="{ 'is-ok': copiedPort === item.port }"
              :title="`复制 http://127.0.0.1:${item.port}`"
              :aria-label="`复制端口 ${item.port} 地址`"
              @click="copyPortUrl(item.port)"
            >
              <Icon :name="copiedPort === item.port ? 'check' : 'copy'" :size="12" />
            </button>
            <button
              type="button"
              class="op-icon op-kill"
              :disabled="killingPid === item.pid"
              :title="item.protected ? '系统核心进程受保护，不允许结束' : item.requiresElevation ? `结束进程 ${item.processName} (PID ${item.pid})，需要管理员授权` : `结束进程 ${item.processName} (PID ${item.pid})`"
              :aria-label="item.protected ? '受保护系统进程' : `结束进程 ${item.processName}`"
              @click="requestKill(item)"
            >
              <Icon name="stop" :size="12" />
            </button>
          </template>
        </div>
      </li>
    </ul>

    <!-- 流晶主题：点击行内「结束」后仅在列表底部滑出单条高危滑动确认条，绝不塞进每一行 -->
    <div v-if="isCrystal && confirmKillEntry" class="crystal-kill-bar">
      <LiquidGlassSlideConfirm
        :key="confirmKillEntry.pid"
        class="crystal-kill-slider"
        compact
        tone="danger"
        :label="`右滑结束 ${confirmKillEntry.processName} (:${confirmKillEntry.port})`"
        pending-label="结束中"
        success-label="已结束"
        :disabled="killingPid === confirmKillEntry.pid"
        :on-confirm="confirmKillFromSlider"
      />
      <button
        type="button"
        class="op-confirm-cancel crystal-kill-cancel"
        @click="confirmKillPid = null"
      >
        取消
      </button>
    </div>
  </section>
</template>

<style scoped>
.port-sentinel {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sentinel-bar {
  display: flex;
  align-items: center;
  gap: 4px;
}

.filter-pills {
  flex: none;
  display: inline-flex;
  align-items: center;
  padding: 4px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: var(--surface-2);
  gap: 4px;
}

.pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-2);
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.pill-btn:hover {
  color: var(--text);
}

.pill-btn.is-active {
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
}

.pill-count {
  font-size: 11px;
  color: var(--text-3);
}

.pill-btn.is-active .pill-count {
  color: var(--accent);
  font-weight: 600;
}

.search-box {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border-radius: 8px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text-3);
}

.search-box:focus-within {
  border-color: var(--accent);
}
/* light / dark / midnight：聚焦不出强调色实线，描边保持静态淡色，仅加 2px accent-weak 外环（粗主题与流晶不受影响） */
:root[data-theme='light'] .search-box:focus-within,
:root[data-theme='dark'] .search-box:focus-within,
:root[data-theme='midnight'] .search-box:focus-within {
  border-color: var(--line);
  box-shadow: 0 0 0 2px var(--accent-weak);
}

.search-box input {
  width: 100%;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--text);
  font-size: 12px;
}

.refresh-btn {
  flex: none;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: var(--surface-2);
  color: var(--text-2);
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.refresh-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.inline-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px;
  border-radius: 8px;
  font-size: 11px;
  border: 1px solid transparent;
  background: var(--surface-2);
  color: var(--text-2);
}

.inline-status.is-error {
  border-color: color-mix(in srgb, var(--danger) 45%, var(--line));
  background: color-mix(in srgb, var(--danger) 10%, var(--surface));
  color: var(--danger);
}

.status-close {
  flex: none;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 6px;
  color: inherit;
}

.status-close:hover {
  background: var(--hover);
}

.empty-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 20px 12px;
}

.empty-hint {
  margin: 0;
  padding: 12px 0;
  text-align: center;
  font-size: 12px;
  color: var(--text-3);
}

.empty-box .empty-hint {
  padding: 0;
}

.link-btn {
  padding: 4px 8px;
  border-radius: 8px;
  border: 1px solid var(--accent);
  background: var(--accent-weak);
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
}

.port-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 290px;
}

.port-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px;
  border-radius: 8px;
  border: 1px solid transparent;
  background: var(--surface-2);
  transition: border-color var(--dur-fast) var(--ease), background-color var(--dur-fast) var(--ease);
}

.port-row:hover {
  border-color: var(--line-strong);
  background: var(--hover);
}

.port-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}

.port-badge {
  flex: none;
  min-width: 52px;
  padding: 4px 4px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: var(--fill-2);
  color: var(--text-2);
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 600;
  text-align: center;
}

.port-badge.is-dev {
  border-color: color-mix(in srgb, var(--accent) 45%, var(--line));
  background: var(--accent-weak);
  color: var(--accent);
}

.proc-info {
  flex: 1 1 auto;
  min-width: 0;
}

.proc-top {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.proc-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.proc-meta {
  flex: none;
  font-size: 11px;
  color: var(--text-3);
}

.prot-tag {
  flex: none;
  padding: 0 4px;
  border-radius: 4px;
  border: 1px solid transparent;
  background: var(--fill-2);
  color: var(--text-3);
  font-size: 11px;
  font-weight: 600;
}

.prot-tag.is-admin {
  background: var(--warning-weak, var(--fill-2));
  color: var(--warning, #b45309);
}

.proc-cmd {
  margin: 1px 0 0;
  font-size: 11px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.port-ops {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.op-icon {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid transparent;
  color: var(--text-2);
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease);
}

.op-icon:hover:not(:disabled) {
  background: var(--surface);
  border-color: var(--line);
  color: var(--text);
}

.op-icon.is-ok {
  color: var(--success, #16a34a);
}

.op-icon.op-kill:hover:not(:disabled) {
  color: var(--danger);
  border-color: color-mix(in srgb, var(--danger) 42%, var(--line));
  background: color-mix(in srgb, var(--danger) 10%, var(--surface));
}

.op-icon:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.op-confirm-danger,
.op-confirm-cancel {
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 600;
}

.op-confirm-danger {
  border: 1px solid var(--danger);
  background: color-mix(in srgb, var(--danger) 14%, var(--surface));
  color: var(--danger);
}

.op-confirm-danger:hover:not(:disabled) {
  background: var(--danger);
  color: var(--danger-text);
}

.op-confirm-cancel {
  border: 1px solid transparent;
  background: var(--fill-2);
  color: var(--text-2);
}

.op-confirm-cancel:hover {
  color: var(--text);
}

.spin {
  animation: sentinel-spin 0.8s linear infinite;
}

@keyframes sentinel-spin {
  to { transform: rotate(360deg); }
}

.tnum {
  font-variant-numeric: tabular-nums;
}

.crystal-kill-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  border-radius: 8px;
  border: 1px solid rgba(251, 113, 133, 0.3);
  background: rgba(12, 19, 29, 0.92);
  box-shadow: inset 0 1px 0 rgba(224, 242, 254, 0.14);
}

.crystal-kill-slider {
  flex: 1 1 auto;
  min-width: 0;
}

.crystal-kill-cancel {
  flex: none;
  height: 28px;
  padding: 0 8px;
}
</style>
