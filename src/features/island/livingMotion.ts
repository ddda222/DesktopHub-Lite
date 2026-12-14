/**
 * 灵动岛日常生命感（Living Motion）纯状态仲裁、优先级裁决与几何预算模块。
 *
 * 设计要点：
 * - 统一仲裁收起态四维日常体验（实时活动 Orca / 场景自适应声波与站点出口 / 原地瞬态微回执 / 底缘余光）；
 * - 严格守护现有高优先级状态（待审批、待回答提问、拖入投放舱、液态充能、截图识字、验证码）；
 * - 瞬态回执激活期间自动暂隐底缘余光，彻底杜绝冷暖混色冲突；
 * - 全部纯函数，供 Vitest / Node 单元测试直接覆盖边界条件。
 */
import type { OrcaStatusSnapshot } from '@/lib/desktop/desktop'

export const HIGH_SPEED_DOWNLOAD_BPS = 5_000_000
export const SATELLITE_DIAMETER_PX = 34
export const SATELLITE_GAP_PX = 10

export type LivingReceipt =
  | { kind: 'volume'; key: string; volume: number; muted: boolean }
  | { kind: 'copy'; key: string; charCount: number; isUrl: boolean; preview: string }
  | { kind: 'route'; key: string; domain: string; target: string; closedCount: number }
  | { kind: 'done'; key: string; title: string; subtitle: string }
  | { kind: 'peripheral'; key: string; title: string; subtitle: string }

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
  orcaAccountCardOpen: boolean
  orcaQuickCardOpen: boolean
  hasActivePulseBanner: boolean
  hasLegacyFeedback: boolean
  livingReceipt: LivingReceipt | null
  audioPlaying: boolean
  orcaStatus: OrcaStatusSnapshot | null
  pendingPromptCount: number
  downBps: number
  activeSiteExit: ActiveSiteExitContext | null
  scale?: number
}

export interface ResolvedLivingState {
  orcaBusy: boolean
  orcaWaiting: boolean
  orcaCount: number
  hasAnyReceipt: boolean
  showLeftAudioSatellite: boolean
  showRightOrcaSatellite: boolean
  showSharedBot: boolean
  orcaLiveCapsuleActive: boolean
  showSiteExitChip: boolean
  rimGlowMode: RimGlowMode
  /** 为左右侧翼圆岛预留的水平包络增量（px，供 layout.bounds 与 HRGN 不裁切） */
  satelliteSpanLeftPx: number
  satelliteSpanRightPx: number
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

/** 仲裁收起态日常生命感全部显隐、让位、底缘余光与侧翼包络预算。 */
export function resolveLivingState(input: ResolveLivingStateInput): ResolvedLivingState {
  const orca = resolveOrcaActivitySummary(input.orcaStatus)
  const hasAnyReceipt = Boolean(input.livingReceipt || input.hasLegacyFeedback)
  const highPriorityBlocked =
    input.expanded ||
    input.tucked ||
    input.blockingApproval ||
    input.dropZoneMorphActive ||
    input.liquidChargeActive

  const canShowSatellites =
    input.enabled &&
    !highPriorityBlocked &&
    !hasAnyReceipt &&
    !input.orcaQuickCardOpen &&
    !input.orcaAccountCardOpen &&
    !input.hasQuestionPrompt &&
    !input.hasActivePulseBanner &&
    !input.showQuickOcr &&
    !input.showQuickCode

  const showLeftAudioSatellite = canShowSatellites && input.audioPlaying
  const showRightOrcaSatellite = canShowSatellites && orca.busy
  const showSharedBot =
    input.enabled &&
    !highPriorityBlocked &&
    !hasAnyReceipt &&
    orca.busy &&
    (showRightOrcaSatellite || input.orcaQuickCardOpen)

  // Orca 忙碌时主胶囊内实时显示「跑着 N 项 + 秒表」或「等你拍板 · N 项」，普通 CPU/内存读数自动让位
  const orcaLiveCapsuleActive =
    input.enabled &&
    !highPriorityBlocked &&
    !hasAnyReceipt &&
    !input.orcaQuickCardOpen &&
    !input.orcaAccountCardOpen &&
    !input.hasQuestionPrompt &&
    !input.hasActivePulseBanner &&
    !input.showQuickOcr &&
    !input.showQuickCode &&
    orca.busy

  const showSiteExitChip =
    input.enabled &&
    !highPriorityBlocked &&
    !hasAnyReceipt &&
    !input.orcaQuickCardOpen &&
    !input.orcaAccountCardOpen &&
    !input.hasQuestionPrompt &&
    !input.hasActivePulseBanner &&
    !input.showQuickOcr &&
    !input.showQuickCode &&
    Boolean(input.activeSiteExit?.domain)

  // 余光可读性：安静日常态严格熄灭；瞬态回执/微卡展开/全屏细线期间自动暂隐，避免冷暖混色
  let rimGlowMode: RimGlowMode = 'none'
  if (
    input.enabled &&
    !highPriorityBlocked &&
    !hasAnyReceipt &&
    !input.orcaQuickCardOpen &&
    !input.orcaAccountCardOpen &&
    !input.hasActivePulseBanner
  ) {
    if (orca.waiting || input.pendingPromptCount > 0) {
      rimGlowMode = 'amber'
    } else if (Number.isFinite(input.downBps) && input.downBps >= HIGH_SPEED_DOWNLOAD_BPS) {
      rimGlowMode = 'download'
    } else if (orca.busy) {
      rimGlowMode = 'working'
    }
  }

  const safeScale = typeof input.scale === 'number' && Number.isFinite(input.scale) && input.scale > 0
    ? input.scale
    : 1
  const satUnit = Math.ceil((SATELLITE_DIAMETER_PX + SATELLITE_GAP_PX + 4) * safeScale)

  return {
    orcaBusy: orca.busy,
    orcaWaiting: orca.waiting,
    orcaCount: orca.count,
    hasAnyReceipt,
    showLeftAudioSatellite,
    showRightOrcaSatellite,
    showSharedBot,
    orcaLiveCapsuleActive,
    showSiteExitChip,
    rimGlowMode,
    satelliteSpanLeftPx: showLeftAudioSatellite ? satUnit : 0,
    satelliteSpanRightPx: showRightOrcaSatellite ? satUnit : 0
  }
}

/** 快捷循环下一个可用代理出口（跳过当前出口，无候选时在 鹿/三毛/DIRECT 间切换）。 */
export function cycleNextSiteTarget(ctx: ActiveSiteExitContext): string {
  const pool = ctx.availableTargets.length >= 2
    ? ctx.availableTargets
    : ['DIRECT']
  const current = ctx.configuredTarget || ctx.currentTarget
  const idx = pool.findIndex(item => item === current)
  if (idx < 0) return pool[0]
  return pool[(idx + 1) % pool.length]
}
