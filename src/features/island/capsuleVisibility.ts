/**
 * 灵动岛收起态胶囊常驻显示、展开态顶栏偶数宽度与右键菜单尺寸纯函数模块。
 *
 * 抽离为无框架依赖的纯函数，供 IslandEntry.vue 与 scripts/verify-state.mjs 共用与单测覆盖。
 */

export interface CapsuleTuckInput {
  /** 宿主上报的避让压制态（普通最大化或真全屏） */
  fullscreenSuppressed: boolean
  /** 用户是否开启「收起态胶囊常驻显示」 */
  keepCapsuleVisible: boolean
  /** 宿主是否处于真全屏（可选，用于浏览器预览态或前端兜底区分） */
  exclusiveFullscreen?: boolean
  /** 灵动岛当前是否处于展开态 */
  expanded: boolean
  /** 当前是否存在紧急提醒（低电量 / 显卡高温等） */
  urgentFeedback: boolean
  /** 当前是否处于 6.18 秒黄金通知脉冲浮出态（脉冲结束坍缩为静默微光点后恢复细线） */
  pulseRevealing?: boolean
  /** 当前是否存在待回答提问轻提示（仅轻柔浮出收起态胶囊，绝不强弹大面板） */
  promptRevealing?: boolean
}

/**
 * 计算灵动岛当前是否应缩为顶部细线（tucked）。
 *
 * - 展开态、紧急提醒、6.18s 黄金通知脉冲或待回答轻提示展示期间永不缩为细线；
 * - 未开启常驻胶囊时，沿用宿主 fullscreenSuppressed 行为；
 * - 开启常驻胶囊后，仅当明确处于真全屏避让（或宿主仅在真全屏时上报 fullscreenSuppressed）时才允许避让；
 *   当调用方显式给出 `exclusiveFullscreen === false` 时，即使残留 fullscreenSuppressed 也强制阻止缩细线。
 */
export function resolveCapsuleTucked(input: CapsuleTuckInput): boolean {
  if (input.expanded || input.urgentFeedback || input.pulseRevealing || input.promptRevealing) return false
  if (!input.fullscreenSuppressed) return false
  if (input.keepCapsuleVisible && input.exclusiveFullscreen === false) return false
  return true
}

/** 向上取最接近的偶数整数像素，杜绝居中/split 卡片在高 DPI 下产生 0.5px 亚像素发虚。 */
export function ceilEvenPx(value: number): number {
  return Math.ceil(value / 2) * 2
}

/** 四舍五入到最接近的偶数整数像素。 */
export function roundEvenPx(value: number): number {
  return Math.round(value / 2) * 2
}

export interface TopShellWidthInput {
  shape: 'floating' | 'notch' | 'split'
  anchor: 'left' | 'center' | 'right'
  expanded: boolean
  visibleWidth: number
  earLeft: number
  earRight: number
  availableWidth: number
}

/**
 * 计算灵动岛顶部外壳宽度：
 * - 展开态下所有形态（floating / notch / split）与所有锚点（left / center / right）统一对齐偶数像素，
 *   防止新增顶栏按钮后在 split / notch 形态下出现半像素偏移或卡片文字发虚；
 * - 收起态沿用 split / 居中锚点偶数对齐规则。
 */
export function computeTopShellWidth(input: TopShellWidthInput): number {
  const maxAvail = Math.floor(input.availableWidth / 2) * 2
  const limit = maxAvail > 0 ? maxAvail : input.availableWidth
  if (input.shape === 'floating') {
    const raw = Math.round(input.visibleWidth)
    const aligned = input.expanded ? ceilEvenPx(raw) : raw
    return Math.min(limit, aligned)
  }
  const raw = input.visibleWidth + input.earLeft + input.earRight
  const aligned = input.expanded || input.shape === 'split' || input.anchor === 'center'
    ? ceilEvenPx(raw)
    : Math.ceil(raw)
  return Math.min(limit, aligned)
}

/**
 * 估算展开态自绘右键菜单的初始宽高（首次挂载尚未 offsetWidth/offsetHeight 实测前使用）：
 * - split 顶栏（host === 'top'）：横向单行双按钮（常驻胶囊切换 + 刷新），高度严格 <= 32px 以完整落入 44/48px HRGN；
 * - 普通区域（host === 'panel' | 'card'）：双行纵向列表（常驻胶囊切换 + 刷新）；
 * - 启动台应用（mode === 'app'）：标题 + 分类列表 + 隐藏 + 常驻胶囊切换 + 刷新。
 */
export function estimateContextMenuSize(
  mode: 'general' | 'app',
  host: 'panel' | 'card' | 'top'
): { width: number; height: number } {
  if (mode === 'app') {
    return { width: 204, height: 248 }
  }
  if (host === 'top') {
    return { width: 196, height: 32 }
  }
  return { width: 152, height: 74 }
}
