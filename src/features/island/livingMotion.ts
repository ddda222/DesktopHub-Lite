/**
 * 灵动岛日常生命感（Living Motion）纯状态仲裁、优先级裁决与复制宽度锁定模块。
 *
 * 设计要点：
 * - 统一仲裁收起态日常体验（胶囊内 Orca 眨眼机器人 / 原地瞬态微回执 / 浏览器分流出口）；
 * - 已彻底移除收起态音乐播放声波图标，为全量常驻信息释放左侧空间；
 * - 复制回执（`copy`）携带触发瞬间锁定的胶囊宽度 `lockedWidth`，保证 Ctrl+C 回执不撑宽也不骤缩胶囊；
 * - 瞬态回执激活期间自动暂隐底缘余光，彻底杜绝冷暖混色冲突；
 * - 全部纯函数，供 Node 单元测试直接覆盖边界条件。
 */
import type { OrcaStatusSnapshot } from '@/lib/desktop/desktop'

export const HIGH_SPEED_DOWNLOAD_BPS = 5_000_000

export type LivingReceipt =
  | { kind: 'volume'; key: string; volume: number; muted: boolean; fromTakeover?: boolean; durationMs?: number }
  | { kind: 'notification'; key: string; appName: string; title: string; body: string; fromTakeover?: boolean; durationMs?: number }
  | { kind: 'copy'; key: string; charCount: number; isUrl: boolean; preview: string; label?: string; lockedWidth?: number; durationMs?: number }
  | { kind: 'route'; key: string; domain: string; target: string; closedCount: number; durationMs?: number }
  | { kind: 'route-alert'; key: string; title: string; subtitle: string; severity: 'warning' | 'error'; lockedWidth?: number; durationMs?: number }
  | { kind: 'done'; key: string; title: string; subtitle: string; durationMs?: number }
  | { kind: 'peripheral'; key: string; title: string; subtitle: string; durationMs?: number }

export interface ActiveSiteExitContext {
  domain: string
  label: string
  currentTarget: string
  configuredTarget: string | null
  connectionCount: number
  browser: string
  availableTargets: string[]
}

export type RimGlowMode = 'none' | 'working' | 'amber' | 'download'

export interface ResolveLivingStateInput {
  enabled: boolean
  expanded: boolean
  tucked: boolean
  blockingApproval: boolean
  hasQuestionPrompt: boolean
  dropZoneMorphActive: boolean
  liquidChargeActive: boolean
  showQuickOcr: boolean
  showQuickCode: boolean
  orcaQuickCardOpen: boolean
  hasActivePulseBanner: boolean
  hasLegacyFeedback: boolean
  /** 是否有进行中的打包/翻译/拖入处理等高优工作任务（高优主角期间严格互斥让位） */
  hasWorkingTask?: boolean
  livingReceipt: LivingReceipt | null
  orcaStatus: OrcaStatusSnapshot | null
  pendingPromptCount: number
  downBps: number
  activeSiteExit: ActiveSiteExitContext | null
}

export interface ResolvedLivingState {
  orcaBusy: boolean
  orcaWaiting: boolean
  orcaCount: number
  hasAnyReceipt: boolean
  /** 收起态主胶囊内部紧凑眨眼 Orca 机器人小图标（绝不替换/遮挡原有 CPU/GPU/内存遥测，点击展开速览微卡） */
  showInlineOrcaBot: boolean
  /** 浏览器前台重点站点出口轻标签 */
  showSiteExitChip: boolean
  /** 底缘极细余光模式（安静日常与瞬态回执期间严格熄灭） */
  rimGlowMode: RimGlowMode
}

/** 将秒数格式化为等宽 `MM:SS` 秒表文本。 */
export function formatStopwatch(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0
  const mins = Math.min(99, Math.floor(safe / 60))
  const secs = safe % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

/** 格式化系统音量百分比为固定两位/三位数字串，便于机械滚轮对齐。 */
export function formatVolumePercent(volume: number, muted: boolean): string {
  const pct = muted ? 0 : Math.max(0, Math.min(100, Math.round(Number.isFinite(volume) ? volume : 0)))
  return `${String(pct).padStart(2, '0')}%`
}

/** 判定 Orca 快照是否处于活跃工作/等待/阻塞态，并返回总数与等待态标志。 */
export function resolveOrcaActivitySummary(status: OrcaStatusSnapshot | null | undefined): {
  busy: boolean
  waiting: boolean
  count: number
} {
  if (!status || !status.enabled || !status.running || status.phase === 'idle') {
    return { busy: false, waiting: false, count: 0 }
  }
  const waitingCount = (status.blockedCount || 0) + (status.waitingCount || 0)
  const workingCount = status.workingCount || 0
  const waiting = status.phase === 'waiting' || status.phase === 'blocked' || waitingCount > 0
  const count = waiting ? Math.max(1, waitingCount) : Math.max(1, workingCount)
  return { busy: true, waiting, count }
}

/** 仲裁收起态日常生命感全部显隐、让位与底缘余光状态。 */
export function resolveLivingState(input: ResolveLivingStateInput): ResolvedLivingState {
  const orca = resolveOrcaActivitySummary(input.orcaStatus)
  const hasAnyReceipt = Boolean(input.livingReceipt || input.hasLegacyFeedback)
  const highPriorityBlocked =
    input.expanded ||
    input.tucked ||
    input.blockingApproval ||
    input.dropZoneMorphActive ||
    input.liquidChargeActive

  // 注意：
  // 1) Orca 任务速览微卡展开期间保持胶囊顶栏内的声波/机器人/出口按钮原地挂载不卸载，
  //    彻底杜绝点击小机器人后邻近双账号环左移到静止光标下触发悬停劫持，并支持再点小机器人直接收起微卡；
  // 2) 瞬态回执（livingReceipt）激活期间，常驻层作为完整整体向纵深模糊退场、回执结束时同步对焦回归，
  //    因此不在回执瞬间卸载常驻层内的声波/机器人/站点出口按钮，避免退场前“啪”地消失造成断层；
  // 3) 任何高优单主角（审批/提问/打包/翻译/拖入/6.18s脉冲/传统反馈/快捷识字或验证码）激活时严格互斥让位。
  const canShowInlineLiving =
    input.enabled &&
    !highPriorityBlocked &&
    !input.hasWorkingTask &&
    !input.hasLegacyFeedback &&
    !input.hasQuestionPrompt &&
    !input.hasActivePulseBanner &&
    !input.showQuickOcr &&
    !input.showQuickCode

  const showInlineOrcaBot = canShowInlineLiving && orca.busy
  const showSiteExitChip = canShowInlineLiving && Boolean(input.activeSiteExit?.domain)

  // 已彻底移除收起态底缘 2px 蓝线/余光渲染：Orca 工作中仅保留干干净净的岛内眨眼小机器人图标
  const rimGlowMode: RimGlowMode = 'none'

  return {
    orcaBusy: orca.busy,
    orcaWaiting: orca.waiting,
    orcaCount: orca.count,
    hasAnyReceipt,
    showInlineOrcaBot,
    showSiteExitChip,
    rimGlowMode
  }
}

/** 判定瞬态微回执是否允许显示：复制回执与系统接管回执不受 livingMotion 开关限制。 */
export function shouldShowLivingReceipt(input: {
  kind: LivingReceipt['kind']
  livingEnabled: boolean
  expanded: boolean
  tucked: boolean
  alwaysShow?: boolean
}): boolean {
  if (input.expanded || input.tucked) return false
  if (input.kind === 'copy' || input.alwaysShow) return true
  return input.livingEnabled
}

/** 快捷循环下一个可用代理出口（跳过当前出口，无候选时在可用代理组与 DIRECT 间切换）。 */
export function cycleNextSiteTarget(ctx: ActiveSiteExitContext): string {
  const pool = ctx.availableTargets.length >= 2
    ? ctx.availableTargets
    : ['DIRECT']
  const current = ctx.configuredTarget || ctx.currentTarget
  const idx = pool.findIndex(item => item === current)
  if (idx < 0) return pool[0]
  return pool[(idx + 1) % pool.length]
}
