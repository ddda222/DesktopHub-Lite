/**
 * 剪贴板改版共享组件接口（列表行 / 预览面板 / 空状态 / 更多菜单）。
 * 宿主：灵动岛 ClipboardPopover（528×456，分栏预览）与 Win+V ClipboardPopupWindow（420×520，覆盖式预览）。
 *
 * DOM 契约（test:ui 断言依赖，改名需同步 scripts/lib/uiProbes.mjs）：
 * - 历史行：      [data-dhl-part="clipboard-item"][data-clip-kind=<ClipViewKind>][data-index][data-selected="true|false"]
 * - 短语 / 账号行：[data-dhl-part="clipboard-item"][data-clip-kind="phrase"|"account"][data-index][data-selected]
 * - 行尾主动作：  .clip-row-primary（↵ 粘贴 / 复制），选中或悬停时可见；时间戳 .clip-row-time 选中时隐藏
 * - 行尾预览钮：  button[data-clip-action="preview"][aria-pressed]
 * - 预览面板：    [data-dhl-part="clip-preview"][data-preview-mode="split"|"overlay"][data-preview-id][data-preview-kind][data-state="open"|"closed"]
 * - 预览容器：    [data-dhl-part="clip-preview-layout"][data-preview-mode][data-open="true|false"]
 * - 空状态：      [data-dhl-part="clip-empty"]，内含 button[data-clip-action="go-snippets"]（去看短语）
 * - 更多菜单：    button[data-dhl-part="clip-more"]（aria-haspopup="menu"），菜单 [role="menu"][data-dhl-part="clip-more-menu"] 挂到 document.body
 */
import type { MouseEvent as ReactMouseEvent, ReactNode, Ref } from 'react'
import type { ClipView, SnippetLike } from './clipModel'

export type PreviewMode = 'split' | 'overlay'

/* ---------------- 列表行（子代理 1：ClipRows.tsx） ---------------- */

export interface ClipRowCommonProps {
  /** 全局下标，写到 data-index */
  index: number
  /** 选中（键盘焦点 / 默认第 1 条）：轻浮起 + 行尾显示主动作，时间戳让位 */
  selected: boolean
  /** 该行正是当前预览对象（预览钮 aria-pressed=true） */
  previewOpen: boolean
  /** 窄列表（分栏预览打开后左侧列表）：隐藏 quickActions，次行更紧凑 */
  compact?: boolean
  /** 主动作文案：Win+V 为「粘贴」；灵动岛为「复制」 */
  primaryLabel: string
  /** 宿主额外 class（灵动岛 'row'、Win+V 'clip-popup-row'、删除中 'dhl-row-deleting'） */
  className?: string
  rowRef?: Ref<HTMLDivElement>
  /** 点击行主体或行尾主动作 */
  onActivate: () => void
  /** 点击行尾预览钮 */
  onTogglePreview: () => void
  onContextMenu?: (event: ReactMouseEvent<HTMLElement>) => void
  onPointerEnter?: () => void
  onPointerLeave?: () => void
  /** 宿主提供的悬停 / 选中时可见的额外按钮（类型快捷动作、收藏、删除等），渲染在主动作左侧 */
  quickActions?: ReactNode
  /** 宿主提供的行尾 ··· 按钮（一般是 <ClipMoreMenu variant="row">） */
  menuSlot?: ReactNode
  /** 批量模式：行首显示勾选框，点击行切换勾选，不显示主动作 */
  selecting?: boolean
  batchSelected?: boolean
  onToggleBatch?: () => void
  /** 刚复制成功：行尾主动作短暂变成对勾 */
  justCopied?: boolean
}

export interface ClipHistoryRowProps extends ClipRowCommonProps {
  clipId: string
  view: ClipView
  copiedAt: number
  favorite?: boolean
  /** 屏幕阅读器标签（宿主可带分组/时间） */
  ariaLabel?: string
  /** 点击截图缩略图（打开独立大图预览） */
  onOpenImage?: () => void
  /** 用于让验证码剩余时间刷新，宿主每 30s 传一次 Date.now() 即可 */
  now?: number
}

export interface SnippetRowProps extends ClipRowCommonProps {
  snippet: SnippetLike
}

export interface AccountRowProps extends ClipRowCommonProps {
  snippet: SnippetLike
  /** extractAccountUrl 结果（已去协议展示），可为空 */
  url: string | null
  onCopyAccount: () => void
  onCopyPassword: () => void
  /** 刚复制的字段：按钮短暂变对勾 */
  copiedField?: 'account' | 'password' | null
}

export interface ClipSectionLabelProps {
  children: ReactNode
}

/* ---------------- 预览（子代理 2：ClipPreview.tsx） ---------------- */

export type PreviewSubject =
  | {
      type: 'clip'
      id: string
      view: ClipView
      copiedAt: number
      group?: string
      note?: string
      favorite?: boolean
    }
  | { type: 'snippet'; id: string; snippet: SnippetLike }
  | { type: 'account'; id: string; snippet: SnippetLike; url: string | null }

export interface ClipPreviewActions {
  /** 复制任意文本（HEX / RGB / HSL / 验证码 / 链接 / 路径片段 / 账号 / 网址）；返回 false 表示失败 */
  copyText: (text: string) => Promise<boolean>
  /** 复制账号字段（走后端 copy_snippet，密码不进历史）；返回 false 表示失败 */
  copyAccountField: (snippetId: string, field: 'account' | 'password') => Promise<boolean>
  /** 读取账号密码明文（点眼睛查看） */
  revealPassword: (snippetId: string) => Promise<string>
  openUrl: (url: string) => void
  revealPath: (path: string) => void
  openImage: (clipId: string) => void
  /** 主动作（与行尾主动作相同：Win+V 粘贴 / 灵动岛复制） */
  activate: () => void
}

export interface ClipPreviewPanelProps {
  subject: PreviewSubject | null
  mode: PreviewMode
  primaryLabel: string
  actions: ClipPreviewActions
  onClose: () => void
  /** 验证码剩余时间刷新 */
  now?: number
}

export interface ClipPreviewLayoutProps {
  mode: PreviewMode
  open: boolean
  reducedMotion: boolean
  /** 列表区（宿主原有列表 + 分页） */
  list: ReactNode
  /** <ClipPreviewPanel>（open=false 时可传 null） */
  preview: ReactNode
  className?: string
}

/* ---------------- 空状态 & 更多菜单（子代理 3） ---------------- */

export interface ClipEmptyStateProps {
  /** 'history'：还没有剪贴板记录；'search'：没有匹配；'snippets'：还没有短语；'paused'：暂停中且为空 */
  variant: 'history' | 'search' | 'snippets' | 'paused'
  /** 去看短语（history 变体显示） */
  onGoSnippets?: () => void
  /** 新建短语（snippets 变体显示） */
  onCreateSnippet?: () => void
  /** 清除搜索（search 变体显示） */
  onClearSearch?: () => void
  compact?: boolean
}

export type ClipMenuItem =
  | {
      type: 'action'
      id: string
      label: string
      icon?: import('@/components/icon-data').IconName
      danger?: boolean
      disabled?: boolean
      /** 需要二次确认：第一次点击把文案换成 confirmLabel，再点才执行；菜单关闭即复位 */
      confirmLabel?: string
      onSelect: () => void
    }
  | {
      type: 'toggle'
      id: string
      label: string
      icon?: import('@/components/icon-data').IconName
      checked: boolean
      disabled?: boolean
      onToggle: (next: boolean) => void
    }
  | {
      type: 'radio-group'
      id: string
      label: string
      value: string
      options: Array<{ value: string; label: string }>
      onChange: (value: string) => void
    }
  | { type: 'separator'; id: string }

export interface ClipMoreMenuProps {
  items: ClipMenuItem[]
  /** 'toolbar'：顶栏 28px 方钮；'row'：行内 24px 方钮 */
  variant: 'toolbar' | 'row'
  ariaLabel: string
  /** 有非默认筛选时让触发钮呈激活态 */
  active?: boolean
  /** 受控打开（右键行时由宿主打开在指针处） */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** 受控打开时的锚点（clientX/Y）；不传则锚定触发钮 */
  anchorPoint?: { x: number; y: number } | null
  className?: string
}
