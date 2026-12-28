/**
 * 打包/联调任务进度、HBuilderX 云打包排队倒计时解析与日志摘要清洗纯逻辑模块。
 *
 * 保持零 React / Zustand / Tauri 依赖，供前端运行时（useTaskRunner / 灵动岛胶囊 / 打包台）
 * 与 Node 离线单元测试直接共用。
 */

export type TaskStage = 'idle' | 'running' | 'done' | 'error' | 'cancelled'

export type PackPhaseKey =
  | 'idle'
  | 'prepare'
  | 'compile'
  | 'upload'
  | 'queue'
  | 'cloud'
  | 'download'
  | 'install'
  | 'done'
  | 'error'
  | 'cancelled'

export interface TaskState {
  stage: TaskStage
  scriptId: string
  name: string
  env: 'local' | 'remote'
  kind: 'command' | 'pack'
  message: string
  detail: string
  startedAt: number
  elapsedMs: number
  estimateSec: number | null
  apkPath: string
  cancelable: boolean
  /** 云端排队位次（如「队列第 90 位」解析为 90） */
  queuePosition?: number | null
  /** 云端日志给出的排队预计剩余秒数（如「预计 5 分钟内进入打包状态」解析为 300） */
  queueEtaSec?: number | null
  /** 最近一次校准 queueEtaSec 的 epoch 毫秒时间戳 */
  queueEtaUpdatedAt?: number | null
}

export interface CloudQueueInfo {
  position: number | null
  etaSec: number | null
}

export interface QueueCountdownState {
  position: number | null
  etaSec: number | null
  totalEtaMs: number | null
  remainMs: number | null
  overtime: boolean
}

export const EMPTY_TASK: TaskState = {
  stage: 'idle',
  scriptId: '',
  name: '',
  env: 'local',
  kind: 'command',
  message: '',
  detail: '',
  startedAt: 0,
  elapsedMs: 0,
  estimateSec: null,
  apkPath: '',
  cancelable: false,
  queuePosition: null,
  queueEtaSec: null,
  queueEtaUpdatedAt: null
}

export const PACK_PIPELINE_STEPS = [
  { key: 'compile', label: '编译' },
  { key: 'upload', label: '上传' },
  { key: 'cloud', label: '云打包' },
  { key: 'finish', label: '产出' }
] as const

const QUEUE_POS_EXPLICIT_RE = /(?:队列|排在|排队)\s*第\s*(\d+)\s*位/
const QUEUE_POS_FALLBACK_RE = /第\s*(\d+)\s*位/
const ETA_HOUR_MIN_RE =
  /预计(?:约|大约|大概|还需|需|将在)?\s*(\d+)\s*(?:个)?小时(?:\s*(\d+)\s*(?:分钟|分))?/
const ETA_MIN_RE =
  /(?:预计(?:约|大约|大概|还需|需|不到|少于|将在)?|约)\s*(\d+(?:\.\d+)?)\s*(?:分钟|分)(?:钟)?(?:内|后|左右)?/
const ETA_SEC_RE =
  /预计(?:约|大约|大概|还需|需|不到|少于|将在)?\s*(\d+)\s*(?:秒钟|秒)(?:内|后|左右)?/

export function resolvePackPhase(task: TaskState): {
  key: PackPhaseKey
  label: string
  stepIndex: number
} {
  if (task.stage === 'idle') return { key: 'idle', label: '', stepIndex: -1 }
  if (task.stage === 'done') return { key: 'done', label: '完成', stepIndex: 4 }
  if (task.stage === 'error') return { key: 'error', label: '出错', stepIndex: -1 }
  if (task.stage === 'cancelled') return { key: 'cancelled', label: '已取消', stepIndex: -1 }

  const msg = (task.message || '').trim()
  if (task.kind === 'command') {
    if (msg.includes('编译')) return { key: 'compile', label: '在编译', stepIndex: 0 }
    if (msg.includes('同步') || msg.includes('推送')) return { key: 'upload', label: '在同步', stepIndex: 1 }
    if (msg.includes('校验') || msg.includes('检查')) return { key: 'cloud', label: '在校验', stepIndex: 2 }
    return { key: 'compile', label: '在执行', stepIndex: 0 }
  }

  if (msg.includes('安装') || msg.includes('端口') || msg.includes('手机')) {
    return { key: 'install', label: '在安装', stepIndex: 3 }
  }
  if (msg.includes('下载') || msg.includes('回写') || msg.includes('保存')) {
    return { key: 'download', label: '在下载', stepIndex: 3 }
  }
  if (msg === '完成' || msg.includes('打包成功') || msg.includes('打包完成')) {
    return { key: 'download', label: '在收尾', stepIndex: 3 }
  }
  if (msg.includes('云端打包') || msg.includes('在打包') || msg.includes('签名')) {
    return { key: 'cloud', label: '在打包', stepIndex: 2 }
  }
  if (msg.includes('等待') || msg.includes('排队') || msg.includes('队列')) {
    return { key: 'queue', label: '在等待', stepIndex: 2 }
  }
  if (msg.includes('上传') || msg.includes('压缩') || msg.includes('提交')) {
    return { key: 'upload', label: '在上传', stepIndex: 1 }
  }
  if (msg.includes('唤醒') || msg.includes('启动') || msg.includes('就绪')) {
    return { key: 'prepare', label: '唤醒引擎', stepIndex: 0 }
  }
  if (msg.includes('准备') || msg.includes('切换') || msg.includes('打开') || msg.includes('校验')) {
    return { key: 'prepare', label: '准备配置', stepIndex: 0 }
  }
  return { key: 'compile', label: '在编译', stepIndex: 0 }
}

/**
 * 清洗单行打包/任务日志：
 * - 完整剥离 `[INFO|LOG|WARN|ERR|ERROR]`、可选日期、方括号与 `HH:MM:SS(.mmm)` 毫秒/微秒前缀；
 * - 若包含 HBuilderX 云打包 `[Output]` 标记且其后非空，直接截取最后一个 `[Output]` 后的有效正文；
 * - 保留「预计 N 分钟内进入打包状态」等真实提示信息，避免关键排队时长被误删。
 */
export function cleanRawLogLine(raw: string): string {
  let line = (raw || '')
    .replace(/^\[(INFO|LOG|WARN|ERR|ERROR)\]\s*/i, '')
    .replace(/^\[?(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}[ T])?\d{1,2}:\d{2}:\d{2}(?:[.,]\d{1,6})?\]?\s*/, '')
    .trim()
  if (!line) return ''

  const outputMarkerIdx = line.lastIndexOf('[Output]')
  if (outputMarkerIdx >= 0) {
    const afterOutput = line.slice(outputMarkerIdx + '[Output]'.length).trim()
    if (afterOutput) {
      line = afterOutput
    }
  }

  return line.replace(/\s+/g, ' ').trim()
}

function fileBaseName(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? filePath
}

export function extractKeyLogSummary(task: TaskState, logLines: string[]): string {
  if (task.stage === 'error') {
    const errLine = [...logLines]
      .reverse()
      .find((line) => /^\[(ERR|ERROR)\]/i.test(line) || /失败|error|exception/i.test(line))
    const cleaned = errLine ? cleanRawLogLine(errLine) : ''
    const summary = task.detail || cleaned || task.message || '执行出错，请展开日志排查'
    return [...summary].length > 76 ? `${[...summary].slice(0, 75).join('')}…` : summary
  }
  if (task.stage === 'done') {
    const file = task.apkPath ? fileBaseName(task.apkPath) : ''
    if (file) return `已生成 ${file}`
    return task.message || (task.kind === 'pack' ? 'APK 已保存至输出目录' : '命令执行成功')
  }
  if (task.stage === 'cancelled') return '任务已手动取消'

  for (let i = logLines.length - 1; i >= 0; i--) {
    const candidate = cleanRawLogLine(logLines[i] ?? '')
    if (!candidate) continue
    if (/^(chunk|asset|built at|---+|===+)/i.test(candidate)) continue
    return [...candidate].length > 56 ? `${[...candidate].slice(0, 55).join('')}…` : candidate
  }
  return resolvePackPhase(task).label || task.message || '准备执行…'
}

/** 从 HBuilderX 云打包日志行解析队列位次与预计进入打包状态的剩余秒数。 */
export function parseCloudQueueFromLogLine(raw: string): CloudQueueInfo {
  const line = raw || ''
  const hasQueueContext =
    line.includes('队列') || line.includes('排队') || line.includes('排在') || line.includes('进入打包')

  let position: number | null = null
  if (line.includes('队列') || line.includes('排队') || line.includes('排在')) {
    const posMatch = QUEUE_POS_EXPLICIT_RE.exec(line) ?? QUEUE_POS_FALLBACK_RE.exec(line)
    if (posMatch?.[1]) {
      const parsed = Number.parseInt(posMatch[1], 10)
      if (Number.isFinite(parsed) && parsed > 0) position = parsed
    }
  }

  let etaSec: number | null = null
  const hourMinMatch = ETA_HOUR_MIN_RE.exec(line)
  if (hourMinMatch?.[1]) {
    const hours = Number.parseInt(hourMinMatch[1], 10)
    const mins = hourMinMatch[2] ? Number.parseInt(hourMinMatch[2], 10) : 0
    if (Number.isFinite(hours) && Number.isFinite(mins)) {
      const total = hours * 3600 + mins * 60
      if (total > 0) etaSec = Math.min(86400, total)
    }
  } else if (hasQueueContext || line.includes('预计')) {
    const minMatch = ETA_MIN_RE.exec(line)
    if (minMatch?.[1]) {
      const mins = Number.parseFloat(minMatch[1])
      if (Number.isFinite(mins) && mins > 0) {
        etaSec = Math.min(86400, Math.max(1, Math.round(mins * 60)))
      }
    } else {
      const secMatch = ETA_SEC_RE.exec(line)
      if (secMatch?.[1]) {
        const secs = Number.parseInt(secMatch[1], 10)
        if (Number.isFinite(secs) && secs > 0) {
          etaSec = Math.min(86400, secs)
        }
      }
    }
  }

  return { position, etaSec }
}

/** 解析当前排队阶段的位次与实时倒计时（优先采用后端字段，缺失时倒序扫描日志兜底）。 */
export function resolveQueueCountdown(
  task: TaskState,
  nowMs: number,
  logLines?: string[]
): QueueCountdownState | null {
  if (task.stage !== 'running' || resolvePackPhase(task).key !== 'queue') {
    return null
  }

  let position =
    typeof task.queuePosition === 'number' && Number.isFinite(task.queuePosition) && task.queuePosition > 0
      ? Math.trunc(task.queuePosition)
      : null
  let etaSec =
    typeof task.queueEtaSec === 'number' && Number.isFinite(task.queueEtaSec) && task.queueEtaSec > 0
      ? Math.round(task.queueEtaSec)
      : null
  let baseAt =
    typeof task.queueEtaUpdatedAt === 'number' && Number.isFinite(task.queueEtaUpdatedAt) && task.queueEtaUpdatedAt > 0
      ? task.queueEtaUpdatedAt
      : null

  if ((position === null || etaSec === null) && Array.isArray(logLines) && logLines.length > 0) {
    for (let i = logLines.length - 1; i >= 0; i--) {
      const parsed = parseCloudQueueFromLogLine(logLines[i] ?? '')
      if (position === null && parsed.position !== null) {
        position = parsed.position
      }
      if (etaSec === null && parsed.etaSec !== null) {
        etaSec = parsed.etaSec
      }
      if (position !== null && etaSec !== null) break
    }
  }

  if (etaSec === null) {
    return { position, etaSec: null, totalEtaMs: null, remainMs: null, overtime: false }
  }

  const effectiveBaseAt = baseAt ?? (task.startedAt > 0 ? task.startedAt : nowMs)
  const totalEtaMs = etaSec * 1000
  const elapsedSinceEta = Math.max(0, nowMs - effectiveBaseAt)
  const remainMs = Math.max(0, totalEtaMs - elapsedSinceEta)
  return {
    position,
    etaSec,
    totalEtaMs,
    remainMs,
    overtime: elapsedSinceEta >= totalEtaMs
  }
}

export function clock(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

/** 格式化倒计时时钟：小于 1 小时返回 `MM:SS`，达到或超过 1 小时返回 `H:MM:SS`。 */
export function formatCountdownClock(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000))
  if (totalSec < 3600) {
    const mins = Math.floor(totalSec / 60)
    const secs = totalSec % 60
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

export function formatMinuteDuration(ms: number): string {
  const totalSec = Math.max(1, Math.round(ms / 1000))
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  if (mins <= 0) return `${totalSec}秒`
  return secs > 0 ? `${mins}分${secs}秒` : `${mins}分钟`
}

export function calcTaskProgress(
  task: TaskState,
  elapsedMs: number,
  nowMs?: number,
  logLines?: string[]
): number | null {
  if (task.stage === 'done') return 1
  if (task.stage === 'running') {
    if (resolvePackPhase(task).key === 'queue') {
      const effNow = nowMs ?? (task.startedAt > 0 ? task.startedAt + elapsedMs : Date.now())
      const q = resolveQueueCountdown(task, effNow, logLines)
      if (q && q.totalEtaMs && q.remainMs !== null) {
        return Math.min(0.99, Math.max(0, (q.totalEtaMs - q.remainMs) / q.totalEtaMs))
      }
      return null
    }
    if (!task.estimateSec || task.estimateSec <= 0) return null
    return Math.min(0.99, Math.max(0, elapsedMs / (task.estimateSec * 1000)))
  }
  if (task.estimateSec && task.estimateSec > 0) {
    return Math.min(1, Math.max(0, task.elapsedMs / (task.estimateSec * 1000)))
  }
  return null
}

export function capsuleTaskText(
  task: TaskState,
  elapsedMs: number,
  nowMs?: number,
  logLines?: string[]
): string {
  const phase = resolvePackPhase(task)
  if (task.stage === 'done') {
    const verb = task.kind === 'pack' ? '打包完成' : '执行完成'
    return `${verb} · ${formatMinuteDuration(task.elapsedMs || elapsedMs)}`
  }
  if (task.stage === 'error') return task.kind === 'pack' ? '打包出错' : '执行出错'
  if (task.stage === 'cancelled') return '已取消'
  if (task.stage !== 'running') return task.name || '任务'

  if (phase.key === 'queue') {
    const effNow = nowMs ?? (task.startedAt > 0 ? task.startedAt + elapsedMs : Date.now())
    const q = resolveQueueCountdown(task, effNow, logLines)
    const title = q?.position ? `排队 #${q.position}` : '在等待'
    if (q && q.remainMs !== null) {
      return q.remainMs > 0
        ? `${title} · 约剩 ${formatCountdownClock(q.remainMs)}`
        : `${title} · 即将打包`
    }
    return `${title} · ${clock(elapsedMs)}`
  }

  const label = phase.label || '在执行'
  const showEstimate =
    phase.key !== 'prepare' &&
    !!task.estimateSec &&
    task.estimateSec > 0 &&
    elapsedMs < task.estimateSec * 1000
  if (showEstimate && task.estimateSec) {
    return `${label} · 约剩 ${clock(task.estimateSec * 1000 - elapsedMs)}`
  }
  return `${label} · ${clock(elapsedMs)}`
}

/** 供展开态打包控制台任务卡使用的剩余时间文本（排队阶段优先显示日志倒计时）。 */
export function resolvePackRemainText(
  task: TaskState,
  elapsedMs: number,
  nowMs?: number,
  logLines?: string[]
): string {
  const phase = resolvePackPhase(task)
  if (phase.key === 'queue') {
    const effNow = nowMs ?? (task.startedAt > 0 ? task.startedAt + elapsedMs : Date.now())
    const q = resolveQueueCountdown(task, effNow, logLines)
    if (q && q.remainMs !== null) {
      return q.remainMs > 0 ? `约剩 ${formatCountdownClock(q.remainMs)}` : '即将打包'
    }
    return ''
  }
  const estimate = task.estimateSec
  if (!estimate || phase.key === 'prepare') return ''
  const remain = estimate * 1000 - elapsedMs
  return remain > 0 ? `约剩 ${clock(remain)}` : `收尾中 · ${clock(elapsedMs)}`
}
