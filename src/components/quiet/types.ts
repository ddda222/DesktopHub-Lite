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
  /** 预览入口已收进行尾 ··· 菜单：整宽行不再画预览钮（窄列表没有 ···，仍保留） */
  previewInMenu?: boolean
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
  /**
   * 行的 ARIA 角色：'option'（默认，listbox 里的可选行，带 aria-selected）/
   * 'group'（行内含滑杆、开关、表单等控件或展开区时用，不带 aria-selected）/ 'none'（不声明角色，纯排版行）
   */
  role?: 'option' | 'group' | 'none'
  /**
   * 行下方展开区（例如 Wi-Fi 密码表单）：横跨整行、仍在本行元素内（列表语义不断开），
   * 区内控件可点击、可打字，键盘导航不拦截（data-quiet-interactive）。传 null / undefined 不渲染。
   */
  expandSlot?: ReactNode
  /**
   * 行尾叠放：动作簇与时间戳 / 主动作叠在同一格，悬停 / 选中只切透明度，行尾宽度恒定，
   * 正文不因动作出现而重排（便签等正文多行折行的列表用）。
   */
  stackedTrail?: boolean
  /** 动作簇常驻可见（例如长按确认进行中、行内菜单打开） */
  actionsPinned?: boolean
  /**
   * 行首悬停变勾选框（批量模式入口）：未进入批量模式时悬停行首露出勾选框，点击调用 onToggleBatch，
   * 宿主据此进入批量模式并勾选本行。需同时传 onToggleBatch。
   */
  leadCheckOnHover?: boolean
  /**
   * 行内进度线（行底 2px，transform: scaleX）：0–1 为确定进度，'indeterminate' 为不确定进度；null / undefined 不显示。
   */
  progress?: number | 'indeterminate' | null
  /** 整行默认悬停提示；行内内容元素自带 title 时悬停该元素优先显示其自身 title */
  title?: string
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
  /**
   * 焦点兜底：焦点从 rootRef 内落到 body（预览卸载、行被删除、菜单关闭后）时，
   * 下一帧把焦点还给列表（count 为 0 时还给搜索框）。isBlocked 返回 true 时跳过（例如 Portal 菜单仍打开）。
   */
  focusFallback?: { rootRef: { current: HTMLElement | null }; isBlocked?: () => boolean }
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
  /**
   * 预览关闭时焦点归还的目标；不传时找列表区里的 [data-quiet-focus-root]，再找第一个 tabIndex>=0 的元素。
   * 只在焦点原本位于侧板内或已落到 body 时归还，不抢用户已移走的焦点。
   */
  returnFocusRef?: { current: HTMLElement | null }
  className?: string
  dataAttrs?: QuietDataAttrs
  /**
   * 宿主高度模式：
   * - 'fixed'（默认）：固定高度宿主（灵动岛展开面板、独立副窗），容器使用 flex: 1 1 0 填满剩余空间；
   * - 'auto'：不定高宿主（如 PopWindow 随内容撑开），容器使用 flex: 1 1 auto 并给列表区最小高度，避免高度塌成 0。
   */
  host?: 'fixed' | 'auto'
  /**
   * 分栏模式下列表区的布局策略：
   * - 'shrink'（默认）：打开时将列表区收窄至 --quiet-pv-list-w（供含行尾常驻操作钮 / 金额列的页面使用）；
   * - 'drawer'：列表几何全程不变，由右侧抽屉从 left: var(--quiet-pv-list-w) 起绝对覆盖（消除重排硬切）。
   */
  splitBehavior?: 'shrink' | 'drawer'
}

export interface QuietPreviewPrimary {
  label: string
  onClick: () => void
  icon?: IconName
  /** 不可用：置灰、不可点 */
  disabled?: boolean
  /** 进行中：图标换转圈、aria-busy、不可再次点击 */
  loading?: boolean
  /** 危险动作（删除 / 结束进程）：警示色 */
  danger?: boolean
  /** 提交动作（保存 / 归档 / 确认）：强调色实底；其余动作保持中性灰底 */
  submit?: boolean
  /** 悬停提示（例如说明为何不可用） */
  title?: string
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
  primary?: QuietPreviewPrimary
  /** 面板内 aria-live 反馈文本（已复制 / 复制失败） */
  status?: string | null
  /** status 的语气：ok 成功色 / err 警示色；不传为中性次级色 */
  statusTone?: 'ok' | 'err'
  dataAttrs?: QuietDataAttrs
}

/* ---------------- 空状态 QuietEmptyState ---------------- */

export type QuietFieldValueAttrs = QuietDataAttrs & { title?: string }

export interface QuietEmptyStateProps {
  /** 插画位；默认三张叠放卡片（原型 C） */
  art?: ReactNode
  title: string
  description?: string
  action?: { label: string; onClick: () => void; icon?: IconName; title?: string; dataAttrs?: QuietDataAttrs }
  compact?: boolean
  dataAttrs?: QuietDataAttrs
}

/* ---------------- 「···」更多菜单 QuietMoreMenu ---------------- */

export type QuietMenuItem =
  | {
      type: 'action'
      id: string
      label: string
      icon?: IconName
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
      icon?: IconName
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

export interface QuietMoreMenuProps {
  items: QuietMenuItem[]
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
  title?: string
  className?: string
}
