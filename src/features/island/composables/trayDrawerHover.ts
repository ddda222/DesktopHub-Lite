/**
 * 系统舱抽屉与主岛悬停展开的纯策略判断（无 DOM / 无 Vue 依赖，便于行为级单测）。
 * 抽屉打开或在途期间，主岛任何路径都不得被悬停展开顶掉抽屉；关闭抽屉后若指针仍停在胶囊上则补排展开。
 */

/** 抽屉打开期间（含点击到 Rust 广播回来前的同步在途窗口）阻断主岛悬停展开。 */
export function trayBlocksHover(panel: string | null, opening: boolean): boolean {
  return panel === 'tray' || opening
}

/** 收起已提交后指针再次进入主岛：抽屉阻断期间不得记下「收起后重入」，避免迟到的宿主收起广播触发展开。 */
export function shouldRecordReenterAfterClose(trayBlocked: boolean): boolean {
  return !trayBlocked
}

export interface HostCollapseReopenParams {
  hostExpanded: boolean
  hovering: boolean
  reenterAfterClose: boolean
  hoveringQuickAction: boolean
  trayBlocked: boolean
}

/** 宿主展开态由 true → false 时，是否应当立刻重新发起悬停展开。 */
export function shouldReopenAfterHostCollapse(params: HostCollapseReopenParams): boolean {
  return (
    !params.hostExpanded &&
    params.hovering &&
    params.reenterAfterClose &&
    !params.hoveringQuickAction &&
    !params.trayBlocked
  )
}

export interface TrayCloseRescheduleParams {
  prevPanel: string | null
  panel: string | null
  hovering: boolean
  hostExpanded: boolean
  hoveringQuickAction: boolean
  trayBlocked: boolean
}

/** 面板从 tray 关闭回 null 且指针仍在左侧主胶囊上（非系统舱/快捷动作区）时，是否补排悬停展开计时器。 */
export function shouldRescheduleHoverAfterTrayClose(params: TrayCloseRescheduleParams): boolean {
  return (
    params.prevPanel === 'tray' &&
    params.panel === null &&
    params.hovering &&
    !params.hostExpanded &&
    !params.hoveringQuickAction &&
    !params.trayBlocked
  )
}
