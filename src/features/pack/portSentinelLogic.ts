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

/**
 * 格式化监听地址：后端 addr 可能已带 `:端口`（甚至占位 `:0`），避免再拼一次端口出现 `0.0.0.0:0:3306`。
 */
export function formatListenAddress(addr: string, port: number): string {
  const trimmed = (addr ?? '').trim()
  const safePort = Math.max(1, Math.min(65535, Math.trunc(Number(port) || 0)))
  if (!trimmed) return `:${safePort}`
  if (/^\[[^\]]+\]:\d+$/.test(trimmed)) {
    return trimmed.replace(/:\d+$/, `:${safePort}`)
  }
  // 裸 IPv6 地址（含 >= 2 个冒号且未包方括号）直接补方括号与端口，避免把末尾段误当端口
  if (!trimmed.includes('[') && !trimmed.includes(']') && (trimmed.match(/:/g)?.length ?? 0) >= 2) {
    return `[${trimmed}]:${safePort}`
  }
  const match = trimmed.match(/^(.*):(\d+)$/)
  if (match) {
    const host = match[1] ?? ''
    const existingPort = Number(match[2])
    // 已有真实端口则原样保留；仅替换 `:0` 这类占位端口
    return existingPort > 0 ? trimmed : `${host}:${safePort}`
  }
  return `${trimmed}:${safePort}`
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
