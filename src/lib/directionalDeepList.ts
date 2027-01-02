/**
 * 翻页视角（carousel）逐行错峰横向滑入共享动效引擎：
 * - 纯横向、零垂直弹出、零缩放、零模糊；
 * - 100% 纯 GPU 合成层（Web Animations API: transform: translate3d + opacity）；
 * - 精确参数：190ms、52px、cubic-bezier(0.16, 1, 0.3, 1)，前 6 项 85ms 错峰，第 7 项起温和压缩并严格封顶 <= 450ms；
 * - 连点随时可 cancel() 打断并即刻清空内联 will-change / transform / opacity，静息 0 功耗且绝不卡在 opacity: 0。
 */

export type DirectionalNavDir = 1 | -1

export const DIRECTIONAL_STAGGER_DURATION_MS = 190
export const DIRECTIONAL_STAGGER_DISTANCE_PX = 52
export const DIRECTIONAL_STAGGER_STEP_MS = 85
export const DIRECTIONAL_STAGGER_LINEAR_ITEMS = 6
export const DIRECTIONAL_STAGGER_MAX_DELAY_MS = 450
export const DIRECTIONAL_STAGGER_EASING = 'cubic-bezier(0.16, 1, 0.3, 1)'
export const DIRECTIONAL_STAGGER_MAX_TARGETS = 16
const GRID_MAX_WAVES = 8
const ROW_TOLERANCE_PX = 8
const CLEANUP_GRACE_MS = 140

export interface StaggerDelayOptions {
  stepMs?: number
  linearItems?: number
  maxDelayMs?: number
}

export interface WaveCandidate {
  mode: 'item' | 'grid-cell'
  offsetTop: number
}

export interface RunDirectionalStaggerOptions {
  dir: DirectionalNavDir
  reducedMotion?: boolean
  distancePx?: number
  durationMs?: number
  startWave?: number
  /** 为 true 时延迟到当前帧自然 Layout 后的 ResizeObserver 阶段执行（绘制前落地、零强制同步回流）。 */
  deferAfterLayout?: boolean
  /** 错峰动画实际启动后的回调（返回成功启动动画的目标数量，便于异步补播判断）。 */
  onStarted?: (count: number) => void
}

interface ActiveElementJob {
  anim: Animation
  timer: ReturnType<typeof setTimeout> | null
  owner: HTMLElement
}

interface ActiveContainerSession {
  elements: Set<HTMLElement>
}

interface DomBatchTask {
  read: () => unknown
  write?: (value: unknown) => void
  cancelled: boolean
  target: HTMLElement | null
}

const activeElementJobs = new WeakMap<HTMLElement, ActiveElementJob>()
const activeContainerSessions = new WeakMap<HTMLElement, ActiveContainerSession>()

// ==================== 共享无回流两阶段 DOM 批调度器（零外部依赖，Node 单测安全） ====================

let sharedPostLayoutRo: ResizeObserver | null = null
const postLayoutTasks = new Set<DomBatchTask>()
const postLayoutObservedTargets = new Set<HTMLElement>()
let postLayoutBackupRafA = 0
let postLayoutBackupRafB = 0

function cancelPostLayoutBackup(): void {
  if (typeof cancelAnimationFrame !== 'function') return
  if (postLayoutBackupRafA) {
    cancelAnimationFrame(postLayoutBackupRafA)
    postLayoutBackupRafA = 0
  }
  if (postLayoutBackupRafB) {
    cancelAnimationFrame(postLayoutBackupRafB)
    postLayoutBackupRafB = 0
  }
}

function flushPostLayoutBatch(): void {
  cancelPostLayoutBackup()
  if (sharedPostLayoutRo && postLayoutObservedTargets.size > 0) {
    for (const el of postLayoutObservedTargets) {
      try {
        sharedPostLayoutRo.unobserve(el)
      } catch {
        // 忽略已移除节点
      }
    }
    postLayoutObservedTargets.clear()
  }
  if (postLayoutTasks.size === 0) return

  const tasks = Array.from(postLayoutTasks)
  postLayoutTasks.clear()

  // 阶段一：严格集中读（此时 Blink 刚完成自然 Layout，布局树 100% 干净，零强制回流）
  const results: Array<{ task: DomBatchTask; value: unknown }> = []
  for (const task of tasks) {
    if (task.cancelled) continue
    if (task.target && !task.target.isConnected) continue
    try {
      results.push({ task, value: task.read() })
    } catch {
      // 单任务异常不阻塞同帧其他任务
    }
  }

  // 阶段二：严格集中写（全部读完成后再统一写样式/WAAPI，杜绝读写交错）
  for (const item of results) {
    if (item.task.cancelled || !item.task.write) continue
    if (item.task.target && !item.task.target.isConnected) continue
    try {
      item.task.write(item.value)
    } catch {
      // 忽略写入阶段异常
    }
  }
}

/**
 * 调度一个「自然 Layout 之后、Paint 之前」的两阶段读写任务：
 * - 通过共享 ResizeObserver 在当前帧 Blink 自然完成 Style+Layout 后的瞬间集中执行所有读，
 *   再统一执行所有写，消除 useLayoutEffect/useEffect 里的强制同步回流且零首帧闪烁；
 * - 配备双 rAF 兜底（防止目标处于 display:none 或无 ResizeObserver 环境时永久挂起）。
 */
export function schedulePostLayoutTask<T>(
  target: HTMLElement | null | undefined,
  read: () => T,
  write?: (value: T) => void
): () => void {
  const task: DomBatchTask = {
    read: read as () => unknown,
    write: write as ((value: unknown) => void) | undefined,
    cancelled: false,
    target: target ?? null
  }

  if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') {
    const val = read()
    write?.(val)
    return () => {
      task.cancelled = true
    }
  }

  postLayoutTasks.add(task)

  if (target && typeof ResizeObserver !== 'undefined') {
    if (!sharedPostLayoutRo) {
      sharedPostLayoutRo = new ResizeObserver(() => {
        flushPostLayoutBatch()
      })
    }
    try {
      // 先 unobserve 再 observe，确保同元素在本帧 Layout 完成后必定触发一次回调
      if (postLayoutObservedTargets.has(target)) {
        sharedPostLayoutRo.unobserve(target)
      }
      sharedPostLayoutRo.observe(target)
      postLayoutObservedTargets.add(target)
    } catch {
      // 节点异常时交由双 rAF 兜底
    }
    // 双 rAF 兜底：rAF#1 在当前帧 Layout 前执行仅挂 rAF#2，不抢在 ResizeObserver 前触发脏布局读
    if (!postLayoutBackupRafA && !postLayoutBackupRafB) {
      postLayoutBackupRafA = requestAnimationFrame(() => {
        postLayoutBackupRafA = 0
        if (postLayoutTasks.size === 0) return
        postLayoutBackupRafB = requestAnimationFrame(() => {
          postLayoutBackupRafB = 0
          flushPostLayoutBatch()
        })
      })
    }
  } else if (!postLayoutBackupRafA) {
    postLayoutBackupRafA = requestAnimationFrame(() => {
      postLayoutBackupRafA = 0
      flushPostLayoutBatch()
    })
  }

  return () => {
    task.cancelled = true
    postLayoutTasks.delete(task)
  }
}

interface FrameReadWriteTask {
  read: () => unknown
  write?: (value: unknown) => void
  cancelled: boolean
}

const frameTasks = new Set<FrameReadWriteTask>()
let frameBatchRaf = 0

function flushFrameReadWriteBatch(): void {
  frameBatchRaf = 0
  if (frameTasks.size === 0) return
  const tasks = Array.from(frameTasks)
  frameTasks.clear()

  const results: Array<{ task: FrameReadWriteTask; value: unknown }> = []
  for (const task of tasks) {
    if (task.cancelled) continue
    try {
      results.push({ task, value: task.read() })
    } catch {
      // 忽略单任务异常
    }
  }
  for (const item of results) {
    if (item.task.cancelled || !item.task.write) continue
    try {
      item.task.write(item.value)
    } catch {
      // 忽略单任务异常
    }
  }
}

/**
 * 同帧 rAF 两阶段集中读写调度器（适用于滚动条/渐隐羽化/滚动对齐等高频事件）：
 * 保证同帧内全部组件先集中读几何、再集中写样式，彻底消除跨组件读写交错回流。
 */
export function scheduleDomReadWrite<T>(
  read: () => T,
  write?: (value: T) => void
): () => void {
  const task: FrameReadWriteTask = {
    read: read as () => unknown,
    write: write as ((value: unknown) => void) | undefined,
    cancelled: false
  }
  if (typeof requestAnimationFrame !== 'function') {
    const val = read()
    write?.(val)
    return () => {
      task.cancelled = true
    }
  }
  frameTasks.add(task)
  if (!frameBatchRaf) {
    frameBatchRaf = requestAnimationFrame(flushFrameReadWriteBatch)
  }
  return () => {
    task.cancelled = true
    frameTasks.delete(task)
  }
}

/** 判断目标是否位于灵动岛壳体展开/收起飞行期（飞行期内容区高度已锁定，可跳过冗余量测）。 */
export function isInsideMovingIsland(el: HTMLElement | null | undefined): boolean {
  if (!el) return false
  return Boolean(el.closest('.island-hit-area.moving, .island.is-collapsing'))
}

// 挂载到 globalThis，供需离线 Node 单测独立转译的组件（如 OverlayScrollbar）在不增加 @/ 导入前提下共享同一批调度通道
interface SharedDomBatchBridge {
  schedulePostLayoutTask: typeof schedulePostLayoutTask
  scheduleDomReadWrite: typeof scheduleDomReadWrite
  isInsideMovingIsland: typeof isInsideMovingIsland
}

if (typeof globalThis !== 'undefined') {
  ;(globalThis as typeof globalThis & { __DHL_DOM_BATCH__?: SharedDomBatchBridge }).__DHL_DOM_BATCH__ = {
    schedulePostLayoutTask,
    scheduleDomReadWrite,
    isInsideMovingIsland
  }
}

interface DeferredChildListener {
  container: HTMLElement
  onStarted?: (count: number) => void
}

interface DeferredStaggerEntry {
  options: RunDirectionalStaggerOptions
  cancelBatch: () => void
  childListeners: DeferredChildListener[]
}

const pendingDeferredStaggers = new Map<HTMLElement, DeferredStaggerEntry>()

const EXCLUDED_CONTAINER_SELECTOR = [
  '[data-fx-fixed="true"]',
  '[data-fx-ignore="true"]',
  '.dhl-page-toolbar',
  '.routing-sticky-header',
  '.paged-strip',
  '.dhl-tab-indicator',
  '.glass-lens-host',
  '.overflow-chip-spring-pill',
  '[role="dialog"]',
  '[role="menu"]',
  '.dhl-island-popover',
  '[aria-hidden="true"]'
].join(', ')

/** 根据页签/分类顺序计算翻页方向：左→右为 +1，右→左为 -1。 */
export function resolveDirectionalNavDir<T>(
  order: readonly T[],
  prevKey: T | null | undefined,
  nextKey: T | null | undefined,
  fallback: DirectionalNavDir = 1
): DirectionalNavDir {
  if (prevKey === null || prevKey === undefined || nextKey === null || nextKey === undefined) {
    return fallback
  }
  if (prevKey === nextKey) return fallback
  const prevIdx = order.indexOf(prevKey)
  const nextIdx = order.indexOf(nextKey)
  if (prevIdx < 0 || nextIdx < 0 || prevIdx === nextIdx) return fallback
  return nextIdx > prevIdx ? 1 : -1
}

/** 翻页视角起始水平位移：dir=+1（左切右）从右侧 +dist 滑入，dir=-1（右切左）从左侧 -dist 滑入。 */
export function computeCarouselStartX(
  dir: DirectionalNavDir,
  distancePx = DIRECTIONAL_STAGGER_DISTANCE_PX
): number {
  const safeDist = Number.isFinite(distancePx) ? Math.abs(distancePx) : DIRECTIONAL_STAGGER_DISTANCE_PX
  return dir >= 0 ? safeDist : -safeDist
}

/**
 * 计算第 index（0-based）个可见项的错峰入场延迟（ms）：
 * - 前 6 项（0..5）严格 85ms 等差错峰：0 / 85 / 170 / 255 / 340 / 425；
 * - 第 7 项起（index >= 6）在剩余 25ms 内温和压缩，单调递增并严格封顶 <= 450ms。
 */
export function computeDirectionalStaggerDelayMs(
  index: number,
  options: StaggerDelayOptions = {}
): number {
  if (!Number.isFinite(index) || index <= 0) return 0
  const idx = Math.floor(index)
  const stepMs = options.stepMs ?? DIRECTIONAL_STAGGER_STEP_MS
  const linearItems = Math.max(1, Math.floor(options.linearItems ?? DIRECTIONAL_STAGGER_LINEAR_ITEMS))
  const maxDelayMs = options.maxDelayMs ?? DIRECTIONAL_STAGGER_MAX_DELAY_MS

  if (idx < linearItems) {
    return Math.min(maxDelayMs, idx * stepMs)
  }
  const linearEndMs = Math.min(maxDelayMs, (linearItems - 1) * stepMs)
  const headroom = Math.max(0, maxDelayMs - linearEndMs)
  if (headroom <= 0) return maxDelayMs
  const tail = idx - (linearItems - 1)
  return Math.min(maxDelayMs, linearEndMs + Math.round(headroom * (tail / (tail + 2))))
}

/**
 * 为候选元素分配错峰波次：
 * - 普通行/块逐项递增波次；
 * - 连续多列网格磁贴（grid-cell）按相同视觉行（offsetTop 差值 <= 8px）共享同一波次，逐排齐步掠入。
 */
export function assignDirectionalWaveIndices(
  items: ReadonlyArray<WaveCandidate>,
  rowTolerancePx = ROW_TOLERANCE_PX
): number[] {
  const waves: number[] = []
  let nextWave = 0
  let inGridRun = false
  let gridRowTop = 0
  let gridRowWave = 0

  for (const item of items) {
    if (item.mode === 'grid-cell') {
      if (!inGridRun) {
        inGridRun = true
        gridRowTop = item.offsetTop
        gridRowWave = nextWave
        nextWave += 1
      } else if (Math.abs(item.offsetTop - gridRowTop) > rowTolerancePx) {
        gridRowTop = item.offsetTop
        gridRowWave = nextWave
        nextWave += 1
      }
      waves.push(gridRowWave)
    } else {
      inGridRun = false
      waves.push(nextWave)
      nextWave += 1
    }
  }
  return waves
}

/** 综合判断当前是否允许播放横向错峰动效（严格尊重系统与软件减弱动效设置）。 */
export function shouldRunDirectionalMotion(reducedMotion?: boolean): boolean {
  if (reducedMotion) return false
  if (typeof document !== 'undefined' && document.documentElement?.dataset?.reducedMotion === '1') {
    return false
  }
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return false
  }
  return true
}

function clearElementMotionProps(el: HTMLElement): void {
  el.style.willChange = ''
  el.style.transform = ''
  el.style.opacity = ''
}

function stopSingleElementJob(el: HTMLElement): void {
  const job = activeElementJobs.get(el)
  if (!job) return
  activeElementJobs.delete(el)
  if (job.timer !== null) {
    clearTimeout(job.timer)
    job.timer = null
  }
  try {
    job.anim.onfinish = null
    job.anim.oncancel = null
    job.anim.cancel()
  } catch {
    // 忽略已销毁节点的 WAAPI 异常
  }
  const ownerSession = activeContainerSessions.get(job.owner)
  ownerSession?.elements.delete(el)
  clearElementMotionProps(el)
}

/** 立即取消指定容器内的全部在途与待播翻页错峰动画，并清空所有内联合成层属性。 */
export function cancelDirectionalStagger(container: HTMLElement | null | undefined): void {
  if (!container) return
  const deferred = pendingDeferredStaggers.get(container)
  // 若本次排队的是普通子容器，且已被外层容器吸收或与外层重叠，
  // 取消祖先排队时也必须通知被吸收的 childListeners(0)，避免子容器的 initialResolved 永远卡在 false！
  if (deferred) {
    pendingDeferredStaggers.delete(container)
    deferred.cancelBatch()
    for (const listener of deferred.childListeners) {
      listener.onStarted?.(0)
    }
  }
  for (const [el, entry] of Array.from(pendingDeferredStaggers.entries())) {
    if (el !== container && container.contains(el)) {
      pendingDeferredStaggers.delete(el)
      entry.cancelBatch()
      entry.options.onStarted?.(0)
      for (const listener of entry.childListeners) {
        listener.onStarted?.(0)
      }
    }
  }
  const session = activeContainerSessions.get(container)
  if (!session) return
  const els = Array.from(session.elements)
  session.elements.clear()
  activeContainerSessions.delete(container)
  for (const el of els) {
    stopSingleElementJob(el)
  }
}

function isExcludedElement(el: HTMLElement, root: HTMLElement): boolean {
  if (el.matches(EXCLUDED_CONTAINER_SELECTOR)) return true
  let cur: HTMLElement | null = el.parentElement
  while (cur && cur !== root) {
    if (cur.matches(EXCLUDED_CONTAINER_SELECTOR)) return true
    cur = cur.parentElement
  }
  return false
}

function hasNestedFxAncestor(el: HTMLElement, root: HTMLElement): boolean {
  let cur: HTMLElement | null = el.parentElement
  while (cur && cur !== root) {
    if (cur.hasAttribute('data-fx-row')) return true
    cur = cur.parentElement
  }
  return false
}

function collectFallbackRows(container: HTMLElement): HTMLElement[] {
  let current: HTMLElement = container
  // 穿透单子纯布局壳（如 .ordinary-pane -> .feature-pane -> section）
  for (let depth = 0; depth < 3; depth += 1) {
    const children = Array.from(current.children).filter(
      (node): node is HTMLElement =>
        node instanceof HTMLElement && !isExcludedElement(node, container)
    )
    if (children.length === 1 && children[0].children.length > 0) {
      current = children[0]
    } else {
      return children
    }
  }
  return Array.from(current.children).filter(
    (node): node is HTMLElement =>
      node instanceof HTMLElement && !isExcludedElement(node, container)
  )
}

interface MeasuredTarget {
  el: HTMLElement
  mode: 'item' | 'grid-cell'
  offsetTop: number
}

/** 采集容器内可见且应参与横向错峰入场的目标（严格惰性截断 + 仅读取可见前 N 项，杜绝 360 行全量量尺回流）。 */
function collectDirectionalTargets(container: HTMLElement): MeasuredTarget[] {
  const explicit = container.querySelectorAll<HTMLElement>('[data-fx-row]')
  const rawCandidates = explicit.length > 0 ? Array.from(explicit) : collectFallbackRows(container)
  if (rawCandidates.length === 0) return []

  const containerRect = container.getBoundingClientRect()
  // 仅当容器本身是带滚动裁切或可见高度足够的视口时按底界裁切；
  // 防止外层非滚动壳体高度尚未展开完全或高度过小时误把真实行全部裁空。
  const clipByViewport = containerRect.height > 20
  const measured: MeasuredTarget[] = []

  let itemCount = 0
  let gridWavesSeen = 0
  let lastGridTop = -1
  let belowViewportRun = 0
  let seenVisible = false

  for (let i = 0; i < rawCandidates.length; i += 1) {
    const el = rawCandidates[i]
    if (explicit.length > 0) {
      if (isExcludedElement(el, container) || hasNestedFxAncestor(el, container)) continue
    }
    const mode: 'item' | 'grid-cell' =
      el.getAttribute('data-fx-row') === 'grid-cell' ? 'grid-cell' : 'item'

    if (mode !== 'grid-cell' && itemCount >= DIRECTIONAL_STAGGER_MAX_TARGETS) {
      if (gridWavesSeen === 0) break
      continue
    }

    const rect = el.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) continue

    if (clipByViewport) {
      if (rect.bottom < containerRect.top - 24) {
        continue
      }
      if (rect.top > containerRect.bottom + 24) {
        belowViewportRun += 1
        const stopAfter = mode === 'grid-cell' ? 12 : 4
        if (seenVisible && belowViewportRun >= stopAfter) break
        continue
      }
    }
    belowViewportRun = 0
    seenVisible = true

    // 仅对落入可视窗口内的极少数候选项（<=16）校验 visibility/position，彻底消除 360 行 getComputedStyle
    if (typeof window !== 'undefined') {
      const style = window.getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden' || style.position === 'fixed') {
        continue
      }
    }

    // 使用相对容器顶部的可视 Y 坐标分波（等价于同滚屏内 offsetTop，免去额外 offsetTop 读取）
    const relativeTop = Math.round(rect.top - containerRect.top)
    if (mode === 'grid-cell') {
      if (lastGridTop < 0 || Math.abs(relativeTop - lastGridTop) > ROW_TOLERANCE_PX) {
        if (gridWavesSeen >= GRID_MAX_WAVES) {
          if (itemCount === 0) break
          continue
        }
        gridWavesSeen += 1
        lastGridTop = relativeTop
      }
    } else {
      itemCount += 1
    }

    measured.push({ el, mode, offsetTop: relativeTop })
  }

  return measured
}

function applyDirectionalStaggerTargets(
  container: HTMLElement,
  targets: MeasuredTarget[],
  options: RunDirectionalStaggerOptions
): number {
  if (targets.length === 0) return 0

  const durationMs = Math.max(1, options.durationMs ?? DIRECTIONAL_STAGGER_DURATION_MS)
  const startX = computeCarouselStartX(options.dir, options.distancePx)
  const startWave = Math.max(0, Math.floor(options.startWave ?? 0))
  const waves = assignDirectionalWaveIndices(targets)

  const session: ActiveContainerSession = { elements: new Set() }
  activeContainerSessions.set(container, session)

  // 统一写入阶段：仅操作合成层属性 transform / opacity 与动画期间临时 will-change
  let startedCount = 0
  for (let i = 0; i < targets.length; i += 1) {
    const el = targets[i].el
    stopSingleElementJob(el)
    if (typeof el.animate !== 'function') {
      clearElementMotionProps(el)
      continue
    }

    const delayMs = computeDirectionalStaggerDelayMs(waves[i] + startWave)
    el.style.willChange = 'transform, opacity'

    const anim = el.animate(
      [
        { opacity: 0, transform: `translate3d(${startX}px, 0, 0)`, offset: 0 },
        { opacity: 1, offset: 0.72 },
        { opacity: 1, transform: 'translate3d(0px, 0, 0)', offset: 1 }
      ],
      {
        duration: durationMs,
        delay: delayMs,
        easing: DIRECTIONAL_STAGGER_EASING,
        fill: 'backwards'
      }
    )

    session.elements.add(el)
    startedCount += 1

    const finalize = () => {
      const current = activeElementJobs.get(el)
      if (!current || current.anim !== anim) return
      activeElementJobs.delete(el)
      if (current.timer !== null) {
        clearTimeout(current.timer)
        current.timer = null
      }
      session.elements.delete(el)
      if (session.elements.size === 0 && activeContainerSessions.get(container) === session) {
        activeContainerSessions.delete(container)
      }
      clearElementMotionProps(el)
    }

    const timer = setTimeout(finalize, delayMs + durationMs + CLEANUP_GRACE_MS)
    activeElementJobs.set(el, { anim, timer, owner: container })
    anim.onfinish = finalize
    anim.oncancel = finalize
  }
  return startedCount
}

/** 对容器内可见区块/列表行执行翻页视角逐行错峰横向滑入动画（可随时打断、完结零残留）。返回实际启动动画的目标数。 */
export function runDirectionalStagger(
  container: HTMLElement | null | undefined,
  options: RunDirectionalStaggerOptions
): number {
  if (!container) {
    options.onStarted?.(0)
    return 0
  }
  cancelDirectionalStagger(container)

  if (!shouldRunDirectionalMotion(options.reducedMotion)) {
    options.onStarted?.(0)
    return 0
  }

  if (options.deferAfterLayout && typeof window !== 'undefined') {
    // 若同帧已有祖先容器排队播放（如切换一级页面时 ordinaryPane 与子 DirectionalPane 同时触发），
    // 将子容器的 onStarted 回调挂到祖先记录上，避免同帧双重量测同时确保子容器 replayWhenReady 准确获知实际起播数。
    for (const [queuedRoot, rootEntry] of pendingDeferredStaggers.entries()) {
      if (queuedRoot !== container && queuedRoot.contains(container)) {
        rootEntry.childListeners.push({ container, onStarted: options.onStarted })
        return 0
      }
    }
    // 若本次排队的是祖先容器，接管其内部先前排队的子容器回调，由祖先以页面级方向统一播放
    const absorbedListeners: DeferredChildListener[] = []
    for (const [queuedChild, childEntry] of Array.from(pendingDeferredStaggers.entries())) {
      if (queuedChild !== container && container.contains(queuedChild)) {
        pendingDeferredStaggers.delete(queuedChild)
        childEntry.cancelBatch()
        absorbedListeners.push({ container: queuedChild, onStarted: childEntry.options.onStarted })
        absorbedListeners.push(...childEntry.childListeners)
      }
    }

    const entry: DeferredStaggerEntry = {
      options,
      cancelBatch: () => {},
      childListeners: absorbedListeners
    }
    const cancelBatch = schedulePostLayoutTask(
      container,
      () => {
        pendingDeferredStaggers.delete(container)
        if (!container.isConnected || !shouldRunDirectionalMotion(options.reducedMotion)) {
          return null
        }
        return collectDirectionalTargets(container)
      },
      (targets) => {
        if (!targets) {
          options.onStarted?.(0)
          for (const listener of entry.childListeners) {
            listener.onStarted?.(0)
          }
          return
        }
        const started = applyDirectionalStaggerTargets(container, targets, options)
        options.onStarted?.(started)
        for (const listener of entry.childListeners) {
          if (!listener.onStarted) continue
          let childStarted = 0
          for (let i = 0; i < targets.length; i += 1) {
            if (listener.container.contains(targets[i].el)) childStarted += 1
          }
          listener.onStarted(childStarted)
        }
      }
    )
    entry.cancelBatch = cancelBatch
    pendingDeferredStaggers.set(container, entry)
    return 0
  }

  const targets = collectDirectionalTargets(container)
  const started = applyDirectionalStaggerTargets(container, targets, options)
  options.onStarted?.(started)
  return started
}
