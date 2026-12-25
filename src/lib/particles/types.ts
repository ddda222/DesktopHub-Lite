/**
 * DesktopHub Lite 模块化纳米微晶微粒动效系统 —— 核心类型定义。
 *
 * 按触发语义分为五大类：
 * - `lifecycle`：生命周期 / 壳体叙事（开机汇聚、展开/收起纳米延展与退甲）
 * - `nav`：导览切换（顶栏 9 分类微晶扫掠重组）
 * - `intake`：吸入 / 采集（复制瞬吸、文件拖放纳米捕获舱与坍缩封口）
 * - `notify`：通知 / 聚焦（边缘脉冲锁位、验证码聚焦定格）
 * - `flow`：流光 / 回执与常驻轨道（原位微晶刷写、音量拖尾、分流沿边流光、智能体后台轨道充能流）
 */
import type { NanoBakedContour, NanoContourShape, NanoContourSpec } from './nanoPrimitives'

export type NanoChannelId =
  | 'lifecycle.startupCoalesce'
  | 'intake.dropGravity'
  | 'shell.morph'
  | 'nav.tabSweep'
  | 'receipt.inPlaceWipe'
  | 'notify.edgeLock'
  | 'agent.orbitStream'

export type ParticleCategory = 'lifecycle' | 'nav' | 'intake' | 'notify' | 'flow'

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
  | 'shell.morph'
  | 'nav.tabSweep'
  | 'receipt.inPlaceWipe'
  | 'notify.edgeLock'
  | 'agent.orbitStream'
  | 'intake.copySuction'
  | 'intake.dropGravity'
  | 'notify.notifyRipple'
  | 'notify.codeFocus'
  | 'flow.volumeTrail'
  | 'flow.edgeSweep'

export interface RectBox {
  left: number
  top: number
  width: number
  height: number
}

/** 实时壳体与双壳布局缓存（由 ResizeObserver 写入内存，帧循环零 DOM 读取）。 */
export interface LiveStageMetrics {
  panelW: number
  panelH: number
  topX: number
  topY: number
  topW: number
  topH: number
  cardX: number
  cardY: number
  cardW: number
  cardH: number
}

export type DropGravityBounds = RectBox

export interface ShellMorphPayload {
  mode: 'expand' | 'collapse'
  shape: NanoContourShape
  anchor?: 'left' | 'center' | 'right'
  startRect: RectBox
  targetRect: RectBox
  cornerRadius: number
  /** 直跳展开时提速至 280ms */
  directJump?: boolean
  /** 仅用于测试或内部接管：起始进度 0..1 */
  fromProgress?: number
  /** 纯内存读取 ResizeObserver 缓存的实时壳体矩形 */
  getLiveStageRect?: () => LiveStageMetrics | null
  /** 动画完成或取消时的收尾通知 */
  onDone?: () => void
}

export interface NavTabSweepPayload {
  direction: 1 | -1
  /** 旧选中格局部矩形（辅助视图态可省略） */
  fromTabRect?: RectBox
  /** 新选中格局部矩形（辅助视图态可省略） */
  toTabRect?: RectBox
  /** 内容区 `.ordinary-pane` 局部矩形 */
  paneRect: RectBox
  /** 可选内容区 DOM 节点（用于同步 clipPath 并挂载幂等还原守卫） */
  paneEl?: HTMLElement | null
  durationMs?: number
}

export interface ReceiptInPlaceWipePayload {
  kind: 'copy' | 'ocr' | 'code-arrive' | 'code-copy' | 'route' | 'done' | 'peripheral'
  /** 可选复制文本预览（提取 #RRGGBB 时仅作 ≤ 3 颗核粒低饱和点缀） */
  preview?: string
  /** 可选安全区矩形（对应 `.capsule-safe-frame`） */
  safeRect?: RectBox
  /** 可选目标按钮焦点中心（如右侧验证码/OCR 按钮，仅真实 DOM 测量值） */
  focusX?: number
  focusY?: number
  /** 可选真实回执 DOM 节点（同帧 clipPath 波前揭幕并挂载幂等还原守卫） */
  receiptEl?: HTMLElement | null
  direction?: 'ltr' | 'rtl'
}

export interface NotifyEdgeLockPayload {
  source: 'wechat' | 'mail' | 'orca' | 'notice' | 'system' | 'prompt'
  tone?: 'success' | 'warning' | 'accent'
  /** 可选目标微图标中心坐标（默认依据右侧刚性区估算） */
  targetX?: number
  targetY?: number
  /** 是否处于展开态（展开态汇聚至顶栏第 2 格通知图标） */
  expanded?: boolean
  /** 同源合并键 */
  mergeKey?: string
}

export interface AgentOrbitStreamPayload {
  phase: 'working' | 'waiting' | 'blocked' | 'complete' | 'idle'
  /** 完成收束时的汇聚焦点（如右侧 Orca 机器人槽位） */
  targetX?: number
  targetY?: number
}

export interface CopySuctionPayload {
  /** 复制文本预览（若包含 #RGB/#RRGGBB 色值则仅极克制点缀核粒） */
  preview?: string
  /** 显式颜色槽位或 Hex 覆盖 */
  color?: ParticleColorSlot | string
}

export interface DropGravityPayload {
  mode: 'hover' | 'update' | 'drop' | 'leave' | 'clear'
  receiving?: boolean
  /** 可选指针在胶囊内的归一化横坐标 0..1 */
  pointerRatioX?: number
  /** 可选虚线投递框局部对齐矩形 */
  bounds?: DropGravityBounds
  /** 投递框同心圆角 */
  frameRadius?: number
  /** 仅 hover 态：零分配实时状态读取器（由 ref 提供） */
  getHoverState?: () => {
    receiving: boolean
    pointerRatioX: number
    bounds?: DropGravityBounds
    frameRadius?: number
  }
}

export interface NotifyRipplePayload {
  source: 'wechat' | 'mail' | 'orca' | 'notice'
  tone?: 'success' | 'warning' | 'accent'
  /** 仅触发进场涟漪脉冲，或同步底缘燃尽光点 */
  burst?: boolean
  /** 可选目标微图标中心 */
  targetX?: number
  targetY?: number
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
  /** 可选右侧验证码按钮焦点坐标 */
  focusX?: number
  focusY?: number
}

export interface VolumeTrailPayload {
  /** 音量百分比 0..100 */
  percent: number
  /** 相对上次的变化方向（正值向右，负值向左） */
  delta: number
  muted: boolean
  /** 可选一次性测量的 `.living-vol-track` 精准局部矩形 */
  trackRect?: RectBox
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
  'shell.morph': ShellMorphPayload
  'nav.tabSweep': NavTabSweepPayload
  'receipt.inPlaceWipe': ReceiptInPlaceWipePayload
  'notify.edgeLock': NotifyEdgeLockPayload
  'agent.orbitStream': AgentOrbitStreamPayload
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
  /** 精确精灵渲染像素尺寸（设置后直接采用，不再乘以 4.4× 膨胀） */
  exactSize?: number
  /** 可选精灵档位 0=core 1=silver 2=graphite */
  spriteIdx?: 0 | 1 | 2
  /** 到达时是否绘制暖银焊点 */
  weld?: boolean
}

export interface NanoSceneFrameRunner {
  channel: NanoChannelId
  mergeKey?: string
  durationMs: number
  persistent?: boolean
  /** 是否允许通知余烬等低优持续钩子在当前场景期间叠加绘制（默认 false） */
  allowEmberOverlay?: boolean
  getProgress?: () => number
  onReverseTakeover?: (fromProgress: number) => void
  onMerge?: () => void
  onSuspend?: () => void
  onResume?: (fadeInMs: number) => void
  render: (ctx: CanvasRenderingContext2D, elapsedMs: number, dtSec: number, nowMs: number) => boolean
  restoreDom?: () => void
  onCancel?: () => void
}

export interface ParticleEmitContext {
  width: number
  height: number
  cornerRadius: number
  contour: NanoContourSpec
  bakedContour: NanoBakedContour
  theme: string
  safeRect: RectBox
  getOrbitPhase: () => number
  setOrbitPhase: (phase: number) => void
  getLiveStageRect?: () => LiveStageMetrics | null
  resolveColor: (slotOrHex?: ParticleColorSlot | string, fallback?: string) => string
  spawn: (particle: Partial<Particle> & { x: number; y: number; color: string }) => void
  /** 清空瞬态离散粒子池（供音量连发替换旧槽位防棉絮堆积） */
  clearTransientPool?: () => void
  /** 提交受 NanoScheduler P1-P6 优先级管理的纳米场景帧任务 */
  runScene: (runner: NanoSceneFrameRunner) => void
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
