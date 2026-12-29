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
}

interface ActiveElementJob {
  anim: Animation
  timer: ReturnType<typeof setTimeout> | null
  owner: HTMLElement
}

interface ActiveContainerSession {
  elements: Set<HTMLElement>
}

const activeElementJobs = new WeakMap<HTMLElement, ActiveElementJob>()
const activeContainerSessions = new WeakMap<HTMLElement, ActiveContainerSession>()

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

/** 立即取消指定容器内的全部在途翻页错峰动画，并清空所有内联合成层属性。 */
export function cancelDirectionalStagger(container: HTMLElement | null | undefined): void {
  if (!container) return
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

/** 采集容器内可见且应参与横向错峰入场的目标（严格 Batch Reads Before Writes）。 */
function collectDirectionalTargets(container: HTMLElement): MeasuredTarget[] {
  const explicit = Array.from(container.querySelectorAll<HTMLElement>('[data-fx-row]')).filter(
    (el) => !isExcludedElement(el, container) && !hasNestedFxAncestor(el, container)
  )
  const rawCandidates = explicit.length > 0 ? explicit : collectFallbackRows(container)
  if (rawCandidates.length === 0) return []

  const containerRect = container.getBoundingClientRect()
  const clipByViewport = containerRect.height > 20
  const measured: MeasuredTarget[] = []

  // 先统一读取几何与计算样式，杜绝读写交错回流
  const snapshots = rawCandidates.map((el) => ({
    el,
    offsetWidth: el.offsetWidth,
    offsetHeight: el.offsetHeight,
    offsetTop: el.offsetTop,
    rect: el.getBoundingClientRect(),
    style: typeof window !== 'undefined' ? window.getComputedStyle(el) : null
  }))

  let itemCount = 0
  let gridWavesSeen = 0
  let lastGridTop = -1

  for (const snap of snapshots) {
    const { el, offsetWidth, offsetHeight, offsetTop, rect, style } = snap
    if (offsetWidth === 0 && offsetHeight === 0 && rect.width === 0 && rect.height === 0) continue
    if (style) {
      if (style.display === 'none' || style.visibility === 'hidden' || style.position === 'fixed') {
        continue
      }
    }
    if (clipByViewport && (rect.top > containerRect.bottom + 24 || rect.bottom < containerRect.top - 24)) {
      continue
    }
    const mode: 'item' | 'grid-cell' =
      el.getAttribute('data-fx-row') === 'grid-cell' ? 'grid-cell' : 'item'

    if (mode === 'grid-cell') {
      if (lastGridTop < 0 || Math.abs(offsetTop - lastGridTop) > ROW_TOLERANCE_PX) {
        if (gridWavesSeen >= GRID_MAX_WAVES) continue
        gridWavesSeen += 1
        lastGridTop = offsetTop
      }
    } else {
      if (itemCount >= DIRECTIONAL_STAGGER_MAX_TARGETS) continue
      itemCount += 1
    }

    measured.push({ el, mode, offsetTop })
  }

  return measured
}

/** 对容器内可见区块/列表行执行翻页视角逐行错峰横向滑入动画（可随时打断、完结零残留）。返回实际启动动画的目标数。 */
export function runDirectionalStagger(
  container: HTMLElement | null | undefined,
  options: RunDirectionalStaggerOptions
): number {
  if (!container) return 0
  cancelDirectionalStagger(container)

  if (!shouldRunDirectionalMotion(options.reducedMotion)) return 0

  const targets = collectDirectionalTargets(container)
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
