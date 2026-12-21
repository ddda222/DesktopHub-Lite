/**
 * 纳米微晶并发抢占与打断恢复调度状态机（`nanoScheduler.ts`）。
 *
 * 优先级矩阵（数值越高优先级越高）：
 * - P6: `lifecycle.startupCoalesce`（开机 / 预览纳米聚合，独占最高权）
 * - P5: `intake.dropGravity`（文件拖入捕获舱 + 坍缩封口）
 * - P4: `shell.morph`（展开 / 收起灵动岛纳米延展与退甲，支持中途无缝逆向接管）
 * - P3: `nav.tabSweep` / `receipt.inPlaceWipe`（顶栏 9 分类切页 / 快捷 OCR·复制·验证码·音量刷写，`replace-restart`）
 * - P2: `notify.edgeLock`（新通知 / 邮件 / 微信 / 智能体提问边缘锁位，同源 `coalesce-merge`）
 * - P1: `agent.orbitStream`（智能体后台低频轨道充能流，受高优压制时 `suspend` 保留相位并在退场后 120ms 淡入恢复）
 */

export type NanoChannelId =
  | 'lifecycle.startupCoalesce'
  | 'intake.dropGravity'
  | 'shell.morph'
  | 'nav.tabSweep'
  | 'receipt.inPlaceWipe'
  | 'notify.edgeLock'
  | 'agent.orbitStream'

export const NANO_CHANNEL_PRIORITY: Record<NanoChannelId, number> = {
  'lifecycle.startupCoalesce': 6,
  'intake.dropGravity': 5,
  'shell.morph': 4,
  'nav.tabSweep': 3,
  'receipt.inPlaceWipe': 3,
  'notify.edgeLock': 2,
  'agent.orbitStream': 1,
}

export interface DomStyleRestoreTarget {
  style: {
    clipPath: string
    opacity: string
    visibility: string
    willChange: string
  }
}

/** 幂等 DOM 样式安全还原守卫：cancel / 正常完成 / 异常 / unmount / reducedMotion 切换均调用。 */
export function createDomRestoreGuard(targetEl: DomStyleRestoreTarget | null | undefined): () => void {
  let cleaned = false
  return () => {
    if (cleaned || !targetEl) return
    cleaned = true
    try {
      targetEl.style.clipPath = ''
      targetEl.style.opacity = ''
      targetEl.style.visibility = ''
      targetEl.style.willChange = ''
    } catch {
      // 忽略已卸载节点异常
    }
  }
}

export interface NanoScheduledTask {
  id: string
  channel: NanoChannelId
  /** 同源合并键（主要用于 P2 `notify.edgeLock`） */
  mergeKey?: string
  /** 是否为常驻低优轨道流（P1） */
  persistent?: boolean
  /** 仅用于 `shell.morph`：返回当前归一化进度 0..1 供逆向接管 */
  getProgress?: () => number
  /** `shell.morph` 逆向接管回调：传入上一轮已推进的进度（不跳变到 1.0） */
  onReverseTakeover?: (fromProgress: number) => void
  /** P2 同源合并回调 */
  onMerge?: (incoming: NanoScheduledTask) => void
  /** P1 被高优压制时挂起（保留相位、清绘制） */
  onSuspend?: () => void
  /** P1 在高优退场后恢复（带 120ms 淡入窗口） */
  onResume?: (fadeInMs: number) => void
  /** 正常启动回调 */
  start: () => void
  /** 中止当前任务并幂等还原 DOM */
  cancel: () => void
  /** 立即抵达终态并幂等还原 DOM（用于 reducedMotion / hidden / drop 场景） */
  finishImmediate?: () => void
  /** 幂等 DOM 还原守卫 */
  restoreDom?: () => void
}

export type NanoScheduleDisposition =
  | 'started'
  | 'preempted-and-started'
  | 'suspended-orbit-and-started'
  | 'reverse-takeover'
  | 'replaced'
  | 'merged'
  | 'deferred-orbit'
  | 'dropped'
  | 'finished-immediate'

export interface NanoSubmitResult {
  disposition: NanoScheduleDisposition
  fromProgress?: number
}

export class NanoScheduler {
  private activeTask: NanoScheduledTask | null = null
  private suspendedOrbit: NanoScheduledTask | null = null
  private enabled = true
  private reducedMotion = false
  private hidden = false
  private orbitPhase = 0

  getPriority(channel: NanoChannelId): number {
    return NANO_CHANNEL_PRIORITY[channel]
  }

  isRunning(): boolean {
    return this.activeTask !== null
  }

  getActiveChannel(): NanoChannelId | null {
    return this.activeTask?.channel ?? null
  }

  getActiveTaskId(): string | null {
    return this.activeTask?.id ?? null
  }

  getOrbitPhase(): number {
    return this.orbitPhase
  }

  setOrbitPhase(phase: number): void {
    if (!Number.isFinite(phase)) return
    if (phase >= 0 && phase < 1) {
      this.orbitPhase = phase
      return
    }
    const wrapped = phase % 1
    this.orbitPhase = wrapped < 0 ? wrapped + 1 : wrapped
  }

  hasSuspendedOrbit(): boolean {
    return this.suspendedOrbit !== null
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    if (!enabled) {
      this.haltAll(true)
    } else if (!this.hidden && !this.reducedMotion) {
      this.tryResumeOrbit()
    }
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced
    if (reduced) {
      this.haltAll(true)
    } else if (this.enabled && !this.hidden) {
      this.tryResumeOrbit()
    }
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden
    if (hidden) {
      // 隐藏时瞬态通道立刻直达终态并还原 DOM，P1 挂起保留相位
      if (this.activeTask) {
        const cur = this.activeTask
        this.activeTask = null
        if (cur.channel === 'agent.orbitStream') {
          cur.onSuspend?.()
          this.suspendedOrbit = cur
        } else {
          cur.finishImmediate ? cur.finishImmediate() : cur.cancel()
          cur.restoreDom?.()
        }
      }
    } else if (this.enabled && !this.reducedMotion) {
      this.tryResumeOrbit()
    }
  }

  /** 提交调度任务，按 P1–P6 优先级矩阵执行抢占、逆向接管、替换或合并。 */
  submit(incoming: NanoScheduledTask): NanoSubmitResult {
    const incomingIsOrbit = incoming.channel === 'agent.orbitStream'

    // 禁用 / 减弱动效 / 窗口不可见时：零动画直达终态，P1 仅按需登记待恢复
    if (!this.enabled || this.reducedMotion || this.hidden) {
      if (incomingIsOrbit) {
        if (this.enabled && !this.reducedMotion) {
          this.suspendedOrbit = incoming
          return { disposition: 'deferred-orbit' }
        }
        return { disposition: 'dropped' }
      }
      incoming.finishImmediate?.()
      incoming.restoreDom?.()
      return { disposition: 'finished-immediate' }
    }

    const current = this.activeTask
    if (!current) {
      this.activeTask = incoming
      if (incomingIsOrbit) {
        this.suspendedOrbit = null
      }
      incoming.start()
      return { disposition: 'started' }
    }

    const incomingPrio = this.getPriority(incoming.channel)
    const currentPrio = this.getPriority(current.channel)
    const currentIsOrbit = current.channel === 'agent.orbitStream'

    if (incomingPrio > currentPrio) {
      if (currentIsOrbit) {
        current.onSuspend?.()
        this.suspendedOrbit = current
        this.activeTask = incoming
        incoming.start()
        return { disposition: 'suspended-orbit-and-started' }
      }
      this.activeTask = null
      current.cancel()
      current.restoreDom?.()
      this.activeTask = incoming
      incoming.start()
      return { disposition: 'preempted-and-started' }
    }

    if (incomingPrio === currentPrio) {
      // 场景 1：展开/收起中途逆向接管，保留当前进度不跳帧
      if (incoming.channel === 'shell.morph' && current.channel === 'shell.morph') {
        const curProgress = Math.max(0, Math.min(1, current.getProgress?.() ?? 0))
        this.activeTask = null
        current.cancel()
        this.activeTask = incoming
        incoming.onReverseTakeover?.(curProgress)
        incoming.start()
        return { disposition: 'reverse-takeover', fromProgress: curProgress }
      }

      // 场景 5：同源通知到达合并刷新，避免抽搐
      if (
        incoming.channel === 'notify.edgeLock' &&
        current.channel === 'notify.edgeLock' &&
        incoming.mergeKey &&
        current.mergeKey === incoming.mergeKey &&
        current.onMerge
      ) {
        current.onMerge(incoming)
        return { disposition: 'merged' }
      }

      // 同级替换（如狂按 1-9 切页或连发回执）：立即终止旧轮、还原 DOM，从新目标起跑
      this.activeTask = null
      current.cancel()
      current.restoreDom?.()
      this.activeTask = incoming
      incoming.start()
      return { disposition: 'replaced' }
    }

    // incomingPrio < currentPrio
    if (incomingIsOrbit) {
      this.suspendedOrbit = incoming
      return { disposition: 'deferred-orbit' }
    }

    // 低优瞬态任务直接丢弃并保障 DOM 干净（绝不排队积压陈旧动画）
    incoming.finishImmediate?.()
    incoming.restoreDom?.()
    return { disposition: 'dropped' }
  }

  /** 标记当前活跃任务已完成，并在无高优任务时平滑恢复被挂起的 P1 轨道流。 */
  complete(taskId: string): void {
    if (!this.activeTask || this.activeTask.id !== taskId) return
    const finished = this.activeTask
    this.activeTask = null
    finished.restoreDom?.()
    this.tryResumeOrbit()
  }

  /** 按通道或全局取消当前活跃任务。 */
  cancelChannel(channel: NanoChannelId): void {
    if (channel === 'agent.orbitStream') {
      this.stopOrbit()
      return
    }
    if (this.activeTask && this.activeTask.channel === channel) {
      const cur = this.activeTask
      this.activeTask = null
      cur.cancel()
      cur.restoreDom?.()
      this.tryResumeOrbit()
    }
  }

  /** 提交外部高优独占占位任务（例如独立 canvas 的 P6 开机聚合），自动挂起 P1 并抢占低优瞬态。 */
  beginExternalPreempt(channel: NanoChannelId, id: string): NanoSubmitResult {
    return this.submit({
      id,
      channel,
      start: () => {},
      cancel: () => {},
    })
  }

  /** 释放外部高优独占占位，并在无其他活跃任务时平滑 120ms 淡入恢复被挂起的 P1。 */
  endExternalPreempt(id: string): void {
    this.complete(id)
  }

  /** 停止 P1 轨道流（含活跃与挂起状态）。 */
  stopOrbit(): void {
    if (this.activeTask && this.activeTask.channel === 'agent.orbitStream') {
      const cur = this.activeTask
      this.activeTask = null
      cur.cancel()
      cur.restoreDom?.()
    }
    if (this.suspendedOrbit) {
      this.suspendedOrbit.cancel()
      this.suspendedOrbit.restoreDom?.()
      this.suspendedOrbit = null
    }
  }

  /** 彻底停止全部活跃与挂起任务（组件卸载或总开关关闭）。 */
  destroy(): void {
    this.haltAll(true)
  }

  private haltAll(clearOrbit: boolean): void {
    if (this.activeTask) {
      const cur = this.activeTask
      this.activeTask = null
      cur.finishImmediate ? cur.finishImmediate() : cur.cancel()
      cur.restoreDom?.()
    }
    if (clearOrbit && this.suspendedOrbit) {
      this.suspendedOrbit.cancel()
      this.suspendedOrbit.restoreDom?.()
      this.suspendedOrbit = null
    }
  }

  private tryResumeOrbit(): void {
    if (this.activeTask || !this.suspendedOrbit) return
    if (!this.enabled || this.reducedMotion || this.hidden) return
    const orbit = this.suspendedOrbit
    this.suspendedOrbit = null
    this.activeTask = orbit
    if (orbit.onResume) {
      orbit.onResume(120)
    } else {
      orbit.start()
    }
  }
}
