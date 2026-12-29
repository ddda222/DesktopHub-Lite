/**
 * 灵动岛轻量提示音事件总线（零外部依赖、静息 0 开销）。
 *
 * 用途：
 * - 展开态取消遮挡顶栏 9 分类的全部提示条/回执药丸后，
 *   所有状态事件（Orca 完成/等待/阻塞、打包完成/失败、复制成功、邮件/微信提醒、会议模式切换等）
 *   统一经由此事件总线向订阅方广播；
 * - 批次 2 的多选提示音引擎可直接通过 `subscribeIslandSoundEvent` 挂载发声，
 *   本模块自身不加载音频资源、不创建 AudioContext、不占用定时器或 rAF。
 */

/** 灵动岛可发声事件类型。 */
export type IslandSoundEventKind =
  | 'orca-done'
  | 'orca-waiting'
  | 'orca-blocked'
  | 'pack-done'
  | 'pack-error'
  | 'copy-success'
  | 'translated'
  | 'translation-error'
  | 'notification-received'
  | 'mail-received'
  | 'wechat-attention'
  | 'route-switched'
  | 'meeting-mode-on'
  | 'meeting-mode-off'
  | 'alert-warning'
  | 'alert-error'

/** 提示音事件负载。 */
export interface IslandSoundEventPayload {
  kind: IslandSoundEventKind
  summary?: string
  source?: string
  expanded?: boolean
  timestamp: number
}

/** 提示音事件订阅回调。 */
export type IslandSoundEventListener = (payload: IslandSoundEventPayload) => void

/** 全部可订阅事件枚举（供设置界面与单测校验）。 */
const ISLAND_SOUND_EVENT_CATALOG: readonly IslandSoundEventKind[] = [
  'orca-done',
  'orca-waiting',
  'orca-blocked',
  'pack-done',
  'pack-error',
  'copy-success',
  'translated',
  'translation-error',
  'notification-received',
  'mail-received',
  'wechat-attention',
  'route-switched',
  'meeting-mode-on',
  'meeting-mode-off',
  'alert-warning',
  'alert-error'
] as const

const listeners = new Set<IslandSoundEventListener>()

/** 返回全部已注册的提示音事件类型列表。 */
export function getIslandSoundEventCatalog(): readonly IslandSoundEventKind[] {
  return ISLAND_SOUND_EVENT_CATALOG
}

/** 订阅灵动岛提示音事件，返回取消订阅函数。 */
export function subscribeIslandSoundEvent(listener: IslandSoundEventListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 广播一条提示音事件；单个订阅方异常会被隔离，绝不阻断主链路。 */
export function emitIslandSoundEvent(
  kind: IslandSoundEventKind,
  detail: Omit<Partial<IslandSoundEventPayload>, 'kind' | 'timestamp'> = {}
): void {
  if (listeners.size === 0) return
  const payload: IslandSoundEventPayload = {
    kind,
    summary: detail.summary,
    source: detail.source,
    expanded: detail.expanded,
    timestamp: Date.now()
  }
  listeners.forEach((listener) => {
    try {
      listener(payload)
    } catch {
      // 隔离单个订阅方异常，保障 UI 交互与状态机不受影响
    }
  })
}
