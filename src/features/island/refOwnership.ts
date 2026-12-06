/**
 * 多宿主分支共享模板 DOM 引用时的所有权绑定器。
 *
 * 设计背景：
 * - 当父组件存在多个互斥 `v-if` 分支（如 `dock`/`dual` 顶壳工具栏与 `rail` 主体工具栏，或 `IslandToolbar` 内部 `dock`/`dual` `<nav>` 与 `IslandNavRail`）
 *   向同一个目标 `Ref<HTMLElement | null>` 绑定元素时，Vue 卸载旧分支的 `:ref="null"` 回调可能晚于新分支的挂载回调执行；
 * - 若直接覆盖为 `null`，会导致新挂载元素的引用被意外清零，`ResizeObserver` 与几何测量失效；
 * - 本模块为每个挂载源赋予唯一标识：仅当 `el !== null`（接管所有权）或 `el === null` 且当前持有者恰好是该源时，才允许更新目标引用。
 */

export interface OwnedElementTarget<T> {
  value: T | null
}

export interface OwnedElementBinder<T> {
  /** 为指定来源生成模板 ref 绑定函数。 */
  bind: (source: string) => (el: T | null) => void
  /** 直接按来源与元素更新绑定（便于由子组件透传槽位标识）。 */
  set: (source: string, el: T | null) => void
  /** 读取当前持有该引用的来源标识。 */
  getOwner: () => string | null
  /** 主动清空当前引用与持有者。 */
  clear: () => void
}

/** 创建带源标识保护的 DOM 引用绑定器。 */
export function createOwnedElementBinder<T>(
  target: OwnedElementTarget<T>
): OwnedElementBinder<T> {
  let activeOwner: string | null = null
  const boundHandlers = new Map<string, (el: T | null) => void>()

  function set(source: string, el: T | null): void {
    if (el !== null) {
      activeOwner = source
      target.value = el
      return
    }
    // 卸载回调：仅当前活跃持有者仍是该卸载源时才清空，防止旧分支晚卸载误伤新分支。
    if (activeOwner === source) {
      activeOwner = null
      target.value = null
    }
  }

  function bind(source: string): (el: T | null) => void {
    let handler = boundHandlers.get(source)
    if (!handler) {
      handler = (el: T | null) => set(source, el)
      boundHandlers.set(source, handler)
    }
    return handler
  }

  function clear(): void {
    activeOwner = null
    target.value = null
  }

  return {
    bind,
    set,
    getOwner: () => activeOwner,
    clear
  }
}
