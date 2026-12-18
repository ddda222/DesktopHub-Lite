/**
 * 本地端口哨兵纯逻辑：筛选、格式化地址与浏览器预览模拟数据。
 */
export interface ListeningPortEntry {
  port: number
  addr: string
  pid: number
  processName: string
  memoryMb: number
  commandLine: string
  isDevLikely: boolean
  protected: boolean
  /** 当前权限无法直接结束（如其他账户的 SYSTEM 服务），点击结束时将请求管理员授权 */
  requiresElevation: boolean
}

export const MOCK_LISTENING_PORTS: ListeningPortEntry[] = [
  {
    port: 4317,
    addr: '127.0.0.1',
    pid: 18420,
    processName: 'node.exe',
    memoryMb: 126.4,
    commandLine: 'node.exe ./node_modules/vite/bin/vite.js --port 4317',
    isDevLikely: true,
    protected: false,
    requiresElevation: false
  },
  {
    port: 8080,
    addr: '0.0.0.0',
    pid: 24112,
    processName: 'python.exe',
    memoryMb: 74.2,
    commandLine: 'python.exe -m uvicorn app.main:app --reload --port 8080',
    isDevLikely: true,
    protected: false,
    requiresElevation: false
  },
  {
    port: 135,
    addr: '0.0.0.0',
    pid: 980,
    processName: 'svchost.exe',
    memoryMb: 19.5,
    commandLine: 'C:\\Windows\\system32\\svchost.exe -k rpcss',
    isDevLikely: false,
    protected: true,
    requiresElevation: false
  }
]

/** 生成该端口对应的本地 HTTP 访问地址。 */
export function buildLocalPortUrl(port: number): string {
  const safe = Math.max(1, Math.min(65535, Math.trunc(Number(port) || 80)))
  return `http://127.0.0.1:${safe}`
}

/** 按「仅开发服务」开关与关键字（端口号 / 进程名 / PID / 命令行）过滤监听列表。 */
export function filterListeningPorts(
  entries: ReadonlyArray<ListeningPortEntry>,
  devOnly: boolean,
  query: string
): ListeningPortEntry[] {
  const q = query.trim().toLowerCase()
  return entries.filter(item => {
    if (devOnly && !item.isDevLikely) return false
    if (!q) return true
    return (
      String(item.port).includes(q) ||
      String(item.pid).includes(q) ||
      item.processName.toLowerCase().includes(q) ||
      item.commandLine.toLowerCase().includes(q) ||
      item.addr.toLowerCase().includes(q)
    )
  })
}

/** 格式化内存占用（MB）。 */
export function formatMemoryMb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return '—'
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`
  return `${Math.round(mb)} MB`
}
