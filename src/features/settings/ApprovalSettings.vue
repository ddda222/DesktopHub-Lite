<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { invokeHost, isDesktop, listenHost } from '@/lib/desktop/desktop'

type Agent = 'codex' | 'dsh' | 'orca'
interface AgentRow {
  agent: Agent
  state: 'available' | 'registered' | 'repair' | 'disabled' | 'missing' | 'unknown' | 'unsupported'
  detail: string
}
const names: Record<Agent, string> = { codex: 'Codex', dsh: 'DSH（DeepSeek Harness）', orca: 'Orca' }
const rows = ref<AgentRow[]>([])
const connected = ref(new Set<Agent>())
const agents: Agent[] = ['codex', 'dsh', 'orca']
const entries = computed(() => agents.map(agent => ({ agent, row: rows.value.find(row => row.agent === agent) })))
const reading = ref(false)
const installing = ref<Agent | null>(null)
const error = ref('')

async function detect() {
  if (!isDesktop || reading.value || installing.value) return
  reading.value = true
  error.value = ''
  try { rows.value = await invokeHost<AgentRow[]>('list_approval_agents') }
  catch (e) { error.value = String(e) }
  finally { reading.value = false }
}

async function connect(row: AgentRow) {
  if (installing.value || reading.value) return
  installing.value = row.agent
  error.value = ''
  try {
    const result = await invokeHost<AgentRow>('connect_approval_agent', { agent: row.agent })
    rows.value = rows.value.map(item => item.agent === result.agent ? result : item)
    if (result.agent === 'orca' && result.state === 'registered') connected.value.add('orca')
  } catch (e) { error.value = String(e) }
  finally { installing.value = null }
}

async function disconnect(row: AgentRow) {
  if (installing.value || reading.value) return
  installing.value = row.agent
  error.value = ''
  try {
    const result = await invokeHost<AgentRow>('disconnect_approval_agent', { agent: row.agent })
    rows.value = rows.value.map(item => item.agent === result.agent ? result : item)
    connected.value.delete(result.agent)
  } catch (e) { error.value = String(e) }
  finally { installing.value = null }
}

let stop: (() => void) | undefined
let disposed = false
onMounted(async () => {
  if (!isDesktop) return
  try {
    stop = await listenHost<Agent>('approval-agent-connected', agent => connected.value.add(agent))
    if (disposed) { stop(); return }
    const history = await invokeHost<Agent[]>('connected_approval_agents')
    for (const agent of history) connected.value.add(agent)
  } catch (e) { if (!disposed) error.value = String(e) }
})
onBeforeUnmount(() => { disposed = true; stop?.() })
</script>

<template>
  <section class="sec-group" aria-label="智能体连接">
    <div class="sec-title">智能体连接</div>
    <div class="list-box">
      <div class="set-row">
        <span class="set-label">本机智能体</span>
        <button class="btn btn-sm" type="button" :disabled="reading || !!installing || !isDesktop" @click="detect">{{ rows.length ? '重新检测' : '检测本机智能体' }}</button>
      </div>
      <div v-if="!isDesktop || reading" class="row-note">
        <p v-if="!isDesktop" class="hint hint-flush">桌面版可用</p>
        <p v-else class="hint hint-flush" role="status">正在检测本机应用…</p>
      </div>
      <div v-for="{ agent, row } in entries" :key="agent" class="set-row">
        <div class="set-text">
          <div class="agent-title-line">
            <strong class="set-label">{{ names[agent] }}</strong>
            <span v-if="connected.has(agent)" class="tag tag-ok" role="status">已连接</span>
          </div>
          <span v-if="installing === agent" class="set-desc" role="status">正在更新…</span>
          <span v-else-if="row && (!connected.has(agent) || row.state !== 'registered' || agent === 'dsh' || agent === 'orca')" class="set-desc" role="status">{{ row.detail }}</span>
          <span v-else-if="!connected.has(agent)" class="set-desc">尚未检测</span>
        </div>
        <div class="agent-trail">
          <button v-if="row && (row.state === 'available' || row.state === 'repair')" class="btn btn-sm" type="button"
            :disabled="reading || !!installing" :aria-label="(row.state === 'repair' ? '更新接入：' : agent === 'orca' ? '启用监听：' : '添加钩子：') + names[agent]"
            @click="connect(row)">{{ row.state === 'repair' ? '更新接入' : agent === 'orca' ? '启用监听' : '添加钩子' }}</button>
          <button v-else-if="row && agent === 'orca' && row.state === 'registered'" class="btn btn-sm" type="button"
            :disabled="reading || !!installing" aria-label="停用监听：Orca"
            @click="disconnect(row)">停用监听</button>
        </div>
      </div>
    </div>
    <p v-if="error" class="inline-feedback error" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.row-note {
  padding: 6px 14px;
  border-top: 1px solid var(--w-line, var(--line));
}
.agent-title-line {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.agent-title-line .set-label {
  font-weight: 500;
}
.agent-trail {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: none;
}
</style>
