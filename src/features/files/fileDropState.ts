/**
 * 文件中转站外部拖放状态机与路径归一化纯逻辑模块。
 *
 * 设计目的：
 * - 统一收口 Win32 自愈原生通道（`island-file-drop`）与 Tauri Webview 兜底通道的事件流；
 * - 负责路径清洗、大小写不敏感去重、双通道重复 drop 防抖去重与拖入/松手/离开状态迁移；
 * - 保持零 DOM / Tauri 依赖，便于 Node 自动化回归单测直接校验。
 */

export type FileDropEventKind = 'enter' | 'over' | 'drop' | 'leave'

export interface FileDropEventPayload {
  kind: FileDropEventKind
  paths?: readonly string[] | null
}

export interface FileDropGateInput {
  shelfBusy: boolean
  blockingApproval: boolean
}

export interface FileDropRuntimeState {
  receivingFiles: boolean
  expanded: boolean
  page: string
  launcherTab?: 'apps' | 'files' | 'shelf'
  hovering: boolean
  editing: boolean
}

export interface FileDropDecision {
  /** 更新后的拖入高亮态 */
  nextReceivingFiles: boolean
  /** 是否需要取消正在进行的收起/悬停计时并清理浮层遮挡 */
  shouldCancelCollapseAndOverlays: boolean
  /** 是否需要展开灵动岛并切至文件中转站页 */
  shouldSwitchToFiles: boolean
  /** 是否需要在松手前关闭文件预览以展示刚入站的条目 */
  shouldClosePreview: boolean
  /** 需要提交给后端入站的标准化路径列表 */
  pathsToAdd: string[]
  /** 是否应在拖离后触发常规离开收起流程 */
  shouldScheduleLeave: boolean
  /** 落盘入站完成后的延迟收起等待时长（毫秒；0 表示不调度延迟收起） */
  postDropCollapseDelayMs: number
}

/** 外部文件拖放落盘完成后，未悬停且未钉住/编辑时保留的短时内联反馈窗口（毫秒）。 */
export const POST_DROP_COLLAPSE_DELAY_MS = 1200

export interface PostDropCollapseInput {
  expanded: boolean
  hovering: boolean
  pinned: boolean
  editing: boolean
}

/** 判断外部文件落盘完成后是否需要调度自动收起。 */
export function shouldSchedulePostDropCollapse(input: PostDropCollapseInput): boolean {
  return input.expanded && !input.hovering && !input.pinned && !input.editing
}

export interface LastDropRecord {
  signature: string
  atMs: number
}

/** 仅剥离常规盘符路径（如 `\\?\C:\foo`）的 Windows 逐字前缀，保留 UNC 语义。 */
function stripWindowsVerbatimPrefix(raw: string): string {
  if (raw.startsWith('\\\\?\\')) {
    const rest = raw.slice(4)
    if (/^[a-zA-Z]:\\/.test(rest)) return rest
  }
  return raw
}

/** 归一化外部拖入文件路径：裁剪空白、统一反斜杠并按大小写不敏感去重。 */
export function normalizeDropPaths(paths?: readonly string[] | null): string[] {
  if (!paths?.length) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of paths) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed) continue
    const normalized = stripWindowsVerbatimPrefix(trimmed).replace(/\//g, '\\')
    if (!normalized) continue
    const key = normalized.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(normalized)
  }
  return result
}

/** 生成一批路径的稳定去重签名（用于双通道防重复触发）。 */
export function buildDropSignature(paths: readonly string[]): string {
  return normalizeDropPaths(paths)
    .map(item => item.toLowerCase())
    .join('\u0000')
}

/** 判断当前状态是否允许响应外部文件拖放。 */
export function canAcceptFileDrop(input: FileDropGateInput): boolean {
  return !input.shelfBusy && !input.blockingApproval
}

/** 判断本次 drop 是否与刚处理过的同批文件重复（默认 350ms 防抖窗口）。 */
export function shouldIgnoreDuplicateDrop(
  last: LastDropRecord | null,
  paths: readonly string[],
  nowMs: number,
  windowMs = 350
): boolean {
  if (!last) return false
  const signature = buildDropSignature(paths)
  if (!signature) return false
  return last.signature === signature && nowMs - last.atMs >= 0 && nowMs - last.atMs <= windowMs
}

/** 推演文件中转站拖放状态流：覆盖 enter / over / drop / leave 四种事件。 */
export function reduceFileDropEvent(
  current: FileDropRuntimeState,
  event: FileDropEventPayload
): FileDropDecision {
  const alreadyOnShelf =
    current.page === 'files' ||
    (current.page === 'applications' && current.launcherTab === 'shelf')
  if (event.kind === 'enter' || event.kind === 'over') {
    // 仅在首次进入拖入态（或尚未展开/未停留在文件中转页签且为 enter 事件）时触发切页展开，
    // 避免高频 over 事件在 IPC 返回前重复排队 select_island_page。
    const needSwitch =
      !current.receivingFiles || (event.kind === 'enter' && (!current.expanded || !alreadyOnShelf))
    return {
      nextReceivingFiles: true,
      shouldCancelCollapseAndOverlays: true,
      shouldSwitchToFiles: needSwitch,
      shouldClosePreview: false,
      pathsToAdd: [],
      shouldScheduleLeave: false,
      postDropCollapseDelayMs: 0
    }
  }

  if (event.kind === 'drop') {
    const pathsToAdd = normalizeDropPaths(event.paths)
    const needSwitch = pathsToAdd.length > 0 && (!current.expanded || !alreadyOnShelf)
    return {
      nextReceivingFiles: false,
      shouldCancelCollapseAndOverlays: pathsToAdd.length > 0,
      shouldSwitchToFiles: needSwitch,
      shouldClosePreview: pathsToAdd.length > 0,
      pathsToAdd,
      shouldScheduleLeave: false,
      postDropCollapseDelayMs: pathsToAdd.length > 0 ? POST_DROP_COLLAPSE_DELAY_MS : 0
    }
  }

  // leave：取消高亮；仅当鼠标未悬停在岛内且无编辑/忙碌态时安排离开收起。
  return {
    nextReceivingFiles: false,
    shouldCancelCollapseAndOverlays: false,
    shouldSwitchToFiles: false,
    shouldClosePreview: false,
    pathsToAdd: [],
    shouldScheduleLeave: !current.hovering && !current.editing,
    postDropCollapseDelayMs: 0
  }
}
