/**
 * 安静列表组件族（全站可复用）：列表行、键盘列表导航、预览侧板、空状态。
 * 视觉标准：D:\codex\DesktopHub-work\prototypes\clipboard-premium（a-quiet-list / b-split-preview / c-card-shelf）。
 * 颜色一律读 --quiet-* 与通用语义 token（tokens.css），极简石墨下即原型配色，其它主题走 token 映射。
 *
 * DOM 契约（剪贴板 test:ui 依赖，改名需同步 scripts/lib/uiProbeClipboard.mjs）：
 * - 行：        .quiet-row[data-quiet-row][data-index][data-selected="true|false"]（宿主可经 dataAttrs 追加 data-dhl-part / data-clip-kind / data-clip-id）
 * - 行尾主动作：.quiet-row-go（↵ + 文案）；时间戳 .quiet-row-time（选中时让位）；动作簇 .quiet-row-actions（同时带 dhl-row-hover-actions）
 * - 预览钮：    button[data-quiet-action="preview"][aria-pressed]（宿主可经 previewButtonAttrs 追加 data-clip-action="preview"）
 * - 预览容器：  .quiet-pv-layout[data-preview-mode][data-open]；侧板 section.quiet-pv[data-preview-mode][data-state]
 * - 空状态：    .quiet-empty（宿主经 dataAttrs 追加 data-dhl-part="clip-empty"）
 */
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, ReactNode, Ref } from 'react'
import type { IconName } from '@/components/icon-data'

export type QuietDataAttrs = Partial<Record<`data-${string}`, string | undefined>>

/* ---------------- 列表行 QuietRow ---------------- */

export interface QuietRowProps {
  index: number
  selected: boolean
  /** 行首 36px 图标位；不传则无行首列（如截图行由 main 自带缩略图） */
  lead?: ReactNode
  /** 主体（用 QuietRowTitle / QuietRowSub 组合，或自定义） */
  main: ReactNode
  /** 行尾右侧元信息（时间戳），选中/悬停时让位给主动作 */
  meta?: ReactNode
  /** 行尾主动作文案（↵ 粘贴 / ↵ 复制 / ↵ 打开…）；不传则不显示主动作 */
  primaryLabel?: string
  onActivate: () => void
  /** 主动作刚完成：图标换对勾、文案换 doneLabel（默认「已完成」） */
  justDone?: boolean
  doneLabel?: string
  /** 悬停/选中时显示在主动作左侧的宿主按钮 */
  actions?: ReactNode
  /** 常驻行尾、替代 meta/主动作的控件（如账号行「账号」「密码」） */
  fixedTrail?: ReactNode
  /** 传入即显示预览钮 */
  onTogglePreview?: () => void
  previewOpen?: boolean
  previewButtonAttrs?: QuietDataAttrs
  /** 行尾 ··· 插槽 */
  menuSlot?: ReactNode
  /** 窄列表（分栏预览打开后）：隐藏 actions 与 menuSlot，主动作只留图标 */
  compact?: boolean
  /** 批量勾选模式 */
  selecting?: boolean
  batchSelected?: boolean
  onToggleBatch?: () => void
  /**
   * 行高档位：'regular'（50px，原型 min-height）/ 'tall'（62px 验证码）/ 'media'（79px 截图 112×63）/
   * 'dense'（44px，单行或紧凑两行，行首 28px）/ 'mini'（32px，单行，行首 20px）
   */
  size?: 'regular' | 'tall' | 'media' | 'dense' | 'mini'
  /**
   * 单击行（不含行内按钮）时的回调。传入后单击只选中、不再触发 onActivate；
   * 主动作按钮、双击、Enter（由导航 hook 调用）才触发 onActivate。不传则单击即 onActivate（剪贴板行为）。
   */
  onSelect?: () => void
  /** 单击行为：'activate'（默认，未传 onSelect 时）/ 'select'（传 onSelect 时默认）/ 'none'（整行不可点，仅行内控件可交互） */
  clickBehavior?: 'activate' | 'select' | 'none'
  /** 双击行触发 onActivate（clickBehavior='select' 时默认 true） */
  activateOnDoubleClick?: boolean
  /** 主动作禁用（按钮置灰不可点，Enter 由宿主自行拦截） */
  primaryDisabled?: boolean
  /** 整行禁用：不可点、不可激活，文字降为 --text-3 */
  disabled?: boolean
  /** 忙碌：主动作位显示进行中，行不可再次激活，aria-busy */
  busy?: boolean
  /** 视觉降权（如运行中其它行）：半透明但仍可交互 */
  dimmed?: boolean
  ariaLabel: string
  className?: string
  dataAttrs?: QuietDataAttrs
  rowRef?: Ref<HTMLDivElement>
  onContextMenu?: (event: ReactMouseEvent<HTMLElement>) => void
  onPointerEnter?: () => void
  onPointerLeave?: () => void
}

/* ---------------- 键盘列表导航 useQuietListNav ---------------- */

export interface QuietListNavOptions {
  count: number
  index: number
  setIndex: (next: number) => void
  /** Enter（含修饰键信息） */
  onActivate: (index: number, event: ReactKeyboardEvent<HTMLElement>) => void
  previewOpen: boolean
  setPreviewOpen: (open: boolean) => void
  /** Tab / Shift+Tab；不传则不拦截 Tab */
  onTab?: (direction: 1 | -1) => void
  /** Esc 在预览已关时的后续处理；返回 true 表示已处理 */
  onEscape?: () => boolean
  /** 搜索框（用于判断空格是打字还是开预览） */
  searchRef?: { current: HTMLInputElement | null }
  /** 可聚焦的列表容器（tabIndex=0）：方向键从搜索框把焦点移进来；只有焦点在这里时 Tab 才切页 */
  listRef?: { current: HTMLElement | null }
  query?: string
  /** 方向键到头是否循环，默认 false */
  loop?: boolean
  /** 选中变化后（键盘触发）回调，宿主可 scrollIntoView / 翻页 */
  onIndexChangeByKey?: (next: number) => void
  /** 是否暂停整个导航（详情页、编辑页、批量模式时） */
  disabled?: boolean
  /** Enter 前询问该行能否激活（主动作禁用 / 行禁用 / 忙碌时返回 false）；不传视为可激活 */
  canActivate?: (index: number) => boolean
}

export interface QuietListNav {
  /** 挂到列表宿主根节点的 onKeyDown（返回 true 表示已处理） */
  handleKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => boolean
  /** 搜索框 onChange 时调用：之后的空格当作打字 */
  notifyTyping: () => void
}

/* ---------------- 预览侧板 QuietPreviewLayout / QuietPreviewSheet ---------------- */

export type QuietPreviewMode = 'split' | 'overlay'

export interface QuietPreviewLayoutProps {
  mode: QuietPreviewMode
  open: boolean
  reducedMotion: boolean
  list: ReactNode
  preview: ReactNode
  className?: string
  dataAttrs?: QuietDataAttrs
}

export interface QuietPreviewSheetProps {
  mode: QuietPreviewMode
  /** 头部小标题（类型名） */
  title: string
  onClose: () => void
  /** 内容区（随 contentKey 变化播放轻切换） */
  children: ReactNode
  contentKey: string
  /** 底栏左侧元信息（时间 / 账号 / 「常用短语」） */
  footMeta?: ReactNode
  /** 底栏主动作 */
  primary?: { label: string; onClick: () => void; icon?: IconName }
  /** 面板内 aria-live 反馈文本（已复制 / 复制失败） */
  status?: string | null
  dataAttrs?: QuietDataAttrs
}

/* ---------------- 空状态 QuietEmptyState ---------------- */

export interface QuietEmptyStateProps {
  /** 插画位；默认三张叠放卡片（原型 C） */
  art?: ReactNode
  title: string
  description?: string
  action?: { label: string; onClick: () => void; icon?: IconName; dataAttrs?: QuietDataAttrs }
  compact?: boolean
  dataAttrs?: QuietDataAttrs
}
