/**
 * DesktopHub Lite 模块化微粒动效系统 —— 核心类型定义。
 *
 * 按触发语义分为四大类：
 * - `lifecycle`：生命周期 / 大叙事（开机汇聚等）
 * - `intake`：吸入 / 采集（复制瞬吸、文件拖放引力星尘）
 * - `notify`：通知 / 聚焦（通知涟漪+底缘光点燃尽、验证码聚焦定格）
 * - `flow`：流光 / 调节（音量拖尾光点、FlClash 切线沿边流光）
 */

export type ParticleCategory = 'lifecycle' | 'intake' | 'notify' | 'flow'

export type ParticleColorSlot =
  | 'accent'
  | 'success'
  | 'warning'
  | 'danger'
  | 'wechat'
  | 'mail'
  | 'orca'
  | 'neutral'

export type ParticleEffectId =
  | 'lifecycle.startupCoalesce'
  | 'intake.copySuction'
  | 'intake.dropGravity'
  | 'notify.notifyRipple'
  | 'notify.codeFocus'
  | 'flow.volumeTrail'
  | 'flow.edgeSweep'

export interface CopySuctionPayload {
  /** 复制文本预览（若包含 #RGB/#RRGGBB 色值则自动染色） */
  preview?: string
  /** 显式颜色槽位或 Hex 覆盖 */
  color?: ParticleColorSlot | string
}

export interface DropGravityBounds {
  left: number
  top: number
  width: number
  height: number
}

export interface DropGravityPayload {
  mode: 'update' | 'drop' | 'clear'
  receiving?: boolean
  /** 可选指针在胶囊内的归一化横坐标 0..1 */
  pointerRatioX?: number
  /** 可选虚线投递框局部对齐矩形 */
  bounds?: DropGravityBounds
}

export interface NotifyRipplePayload {
  source: 'wechat' | 'mail' | 'orca' | 'notice'
  tone?: 'success' | 'warning' | 'accent'
  /** 仅触发进场涟漪脉冲，或同步底缘燃尽光点 */
  burst?: boolean
}

export interface NotifyEmberState {
  active: boolean
  /** 剩余进度 1..0（1 为刚开始，0 为燃尽） */
  ratio: number
  paused: boolean
  color: ParticleColorSlot | string
}

export interface CodeFocusPayload {
  phase: 'arrive' | 'copy'
}

export interface VolumeTrailPayload {
  /** 音量百分比 0..100 */
  percent: number
  /** 相对上次的变化方向（正值向右，负值向左） */
  delta: number
  muted: boolean
}

export interface EdgeSweepPayload {
  color?: ParticleColorSlot | string
  /** 扫光方向，默认从左向右 */
  direction?: 'ltr' | 'rtl'
}

export interface StartupCoalescePayload {
  screenW: number
  screenH: number
  targetX: number
  targetY: number
  targetW: number
  targetH: number
  cornerRadius: number
}

export interface ParticleEffectPayloadMap {
  'lifecycle.startupCoalesce': StartupCoalescePayload
  'intake.copySuction': CopySuctionPayload
  'intake.dropGravity': DropGravityPayload
  'notify.notifyRipple': NotifyRipplePayload
  'notify.codeFocus': CodeFocusPayload
  'flow.volumeTrail': VolumeTrailPayload
  'flow.edgeSweep': EdgeSweepPayload
}

export interface Particle {
  x: number
  y: number
  vx: number
  vy: number
  ax: number
  ay: number
  drag: number
  size: number
  color: string
  alpha: number
  maxAlpha: number
  life: number
  maxLife: number
  glow: number
  /** 可选牵引目标（用于磁吸回拉、底缘吸入等） */
  attractX?: number
  attractY?: number
  attractStrength?: number
  /** 是否绘制短拖尾（用于流光与音量光点） */
  tailLength?: number
  /** 延迟出生时间（毫秒） */
  delayMs?: number
}

export interface ParticleEmitContext {
  width: number
  height: number
  cornerRadius: number
  resolveColor: (slotOrHex?: ParticleColorSlot | string, fallback?: string) => string
  spawn: (particle: Partial<Particle> & { x: number; y: number; color: string }) => void
}

export type ContinuousParticleHook = (
  ctx: CanvasRenderingContext2D,
  dtSec: number,
  nowMs: number,
  width: number,
  height: number
) => void

export interface ParticleEffectDefinition<K extends ParticleEffectId = ParticleEffectId> {
  id: K
  category: ParticleCategory
  label: string
  emit: (context: ParticleEmitContext, payload: ParticleEffectPayloadMap[K]) => void
}
