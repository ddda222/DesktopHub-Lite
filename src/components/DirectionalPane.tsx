import {
  useEffect,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
  type RefObject
} from 'react'
import {
  cancelDirectionalStagger,
  resolveDirectionalNavDir,
  runDirectionalStagger,
  type DirectionalNavDir
} from '@/lib/directionalDeepList'
import { useReducedMotion } from '@/store'

/**
 * 幂等追踪页签切换方向（StrictMode 安全、零多余重渲染）：
 * 从左切向右返回 +1，从右切向左返回 -1。
 */
export function useDirectionalTabDir<T>(
  activeKey: T,
  order: readonly T[],
  initialDir: DirectionalNavDir = 1
): DirectionalNavDir {
  const ref = useRef<{ key: T; dir: DirectionalNavDir }>({ key: activeKey, dir: initialDir })
  if (ref.current.key !== activeKey) {
    ref.current = {
      key: activeKey,
      dir: resolveDirectionalNavDir(order, ref.current.key, activeKey, ref.current.dir)
    }
  }
  return ref.current.dir
}

export interface DirectionalMotionSignal {
  activeKey: string
  dir: DirectionalNavDir
}

/**
 * 合并「分类/筛选/周期/视图切换」与「PagedStrip 翻页或次级切换」双信号（StrictMode 安全）：
 * - scopeKey 变更优先采用 scopeDir；
 * - 仅 secondarySeq 变更时采用 secondaryDir；
 * - 搜索输入与 1Hz 后台轮询均不改变二者，保证零误触发。
 */
export function useListDirectionalSignal(
  scopeKey: string | number,
  scopeDir: DirectionalNavDir,
  secondarySeq = 0,
  secondaryDir: DirectionalNavDir = 1
): DirectionalMotionSignal {
  const ref = useRef<{
    scopeKey: string | number
    secondarySeq: number
    dir: DirectionalNavDir
  }>({
    scopeKey,
    secondarySeq,
    dir: scopeDir
  })
  if (ref.current.scopeKey !== scopeKey) {
    ref.current = { scopeKey, secondarySeq, dir: scopeDir }
  } else if (ref.current.secondarySeq !== secondarySeq) {
    ref.current = { scopeKey, secondarySeq, dir: secondaryDir }
  }
  return {
    activeKey: `${scopeKey}#s${secondarySeq}`,
    dir: ref.current.dir
  }
}

export interface UseDirectionalStaggerOptions {
  activeKey: string | number
  dir: DirectionalNavDir
  reducedMotion?: boolean
  enabled?: boolean
  startWave?: number
  /** 默认 false：避免页内首次挂载时与一级分类切换动画双重抢写。 */
  animateOnMount?: boolean
  /** 异步数据首次到达补播：若首帧扫描目标不足 2 项，待子树出现 >=2 项时仅补播一次，避免后台轮询反复抖动。 */
  replayWhenReady?: boolean
}

/**
 * 翻页视角逐行 85ms 错峰横向滑入 Hook：
 * - activeKey 变化时触发纯 GPU 合成层错峰动画，连点随时打断；
 * - replayWhenReady 为真时，冷加载空帧后待异步列表渲染 >=2 行单次补播；
 * - 卸载或禁用时立即清理在途动画、监听与内联样式。
 */
export function useDirectionalStagger(
  containerRef: RefObject<HTMLElement | null>,
  options: UseDirectionalStaggerOptions
): void {
  const {
    activeKey,
    dir,
    reducedMotion,
    enabled = true,
    startWave = 0,
    animateOnMount = false,
    replayWhenReady = false
  } = options
  const storeReduced = useReducedMotion()
  const effectiveReduced = Boolean(reducedMotion || storeReduced)
  const prevKeyRef = useRef<string | number | null>(animateOnMount ? null : activeKey)
  const replayedKeyRef = useRef<string | number | null>(null)
  const readyObserverRef = useRef<MutationObserver | null>(null)
  const pendingStaggerRef = useRef(false)
  const lastElRef = useRef<HTMLElement | null>(null)
  const pendingRafRef = useRef(0)

  const runOnElement = useRef<(el: HTMLElement, key: string | number) => void>(() => {})
  runOnElement.current = (el: HTMLElement, key: string | number) => {
    readyObserverRef.current?.disconnect()
    readyObserverRef.current = null
    if (pendingRafRef.current) {
      cancelAnimationFrame(pendingRafRef.current)
      pendingRafRef.current = 0
    }

    let initialResolved = false
    let observer: MutationObserver | null = null

    const triggerReplayIfReady = () => {
      const currentEl = containerRef.current
      if (!currentEl || replayedKeyRef.current === key) return
      const retryCount = currentEl.querySelectorAll('[data-fx-row]').length
      if (retryCount >= 2) {
        replayedKeyRef.current = key
        observer?.disconnect()
        if (readyObserverRef.current === observer) readyObserverRef.current = null
        runDirectionalStagger(currentEl, {
          dir,
          reducedMotion: effectiveReduced,
          startWave,
          deferAfterLayout: true
        })
      }
    }

    // 异步数据可能在首帧自然 Layout 回调之前（例如同步微任务/极快缓存）就已经插入 DOM：
    // 提前挂载 MutationObserver，若首轮起播数 >= 2 再立即摘除，确保 sync 与 async65 均零漏播。
    if (
      replayWhenReady &&
      !effectiveReduced &&
      replayedKeyRef.current !== key &&
      typeof MutationObserver !== 'undefined'
    ) {
      observer = new MutationObserver(() => {
        if (!initialResolved || pendingRafRef.current || replayedKeyRef.current === key) return
        pendingRafRef.current = requestAnimationFrame(() => {
          pendingRafRef.current = 0
          triggerReplayIfReady()
        })
      })
      observer.observe(el, { childList: true, subtree: true })
      readyObserverRef.current = observer
    }

    runDirectionalStagger(el, {
      dir,
      reducedMotion: effectiveReduced,
      startWave,
      deferAfterLayout: true,
      onStarted: (started) => {
        initialResolved = true
        if (started >= 2) {
          replayedKeyRef.current = key
          observer?.disconnect()
          if (readyObserverRef.current === observer) readyObserverRef.current = null
          return
        }
        // 首轮起播不足 2 项时立即复查是否已有异步行落入 DOM；若已有数据但因布局高度未就绪落空，
        // 延迟 1 帧再按新布局重播，并保持 MutationObserver 等待更晚到达的数据。
        if (replayWhenReady && !effectiveReduced && replayedKeyRef.current !== key && el.isConnected) {
          const retryCount = el.querySelectorAll('[data-fx-row]').length
          if (retryCount >= 2 && !pendingRafRef.current) {
            pendingRafRef.current = requestAnimationFrame(() => {
              pendingRafRef.current = 0
              triggerReplayIfReady()
            })
          }
        }
      }
    })
  }

  useLayoutEffect(() => {
    readyObserverRef.current?.disconnect()
    readyObserverRef.current = null
    if (pendingRafRef.current) {
      cancelAnimationFrame(pendingRafRef.current)
      pendingRafRef.current = 0
    }
    const el = containerRef.current
    if (!enabled) {
      pendingStaggerRef.current = false
      lastElRef.current = el
      cancelDirectionalStagger(el)
      prevKeyRef.current = activeKey
      return
    }
    // 独立窗口的「减少动画」设置晚于首帧到达：到达时立即停掉已起步的滑入
    if (effectiveReduced) cancelDirectionalStagger(el)
    if (prevKeyRef.current === activeKey && el === lastElRef.current) return
    prevKeyRef.current = activeKey
    // 若目标容器处于 loading 条件分支暂未挂载到 DOM，保留待播标记，待挂载提交后立即补播
    if (!el) {
      pendingStaggerRef.current = true
      lastElRef.current = null
      return
    }
    pendingStaggerRef.current = false
    lastElRef.current = el
    runOnElement.current(el, activeKey)
    return () => {
      if (pendingRafRef.current) {
        cancelAnimationFrame(pendingRafRef.current)
        pendingRafRef.current = 0
      }
      readyObserverRef.current?.disconnect()
      readyObserverRef.current = null
    }
  }, [containerRef, activeKey, dir, effectiveReduced, enabled, startWave, replayWhenReady])

  // 针对条件挂载容器（如 DesktopFilesTab）：ref 由 null 转为真实 DOM 节点时消费待播错峰动画
  useLayoutEffect(() => {
    if (!pendingStaggerRef.current || !enabled || effectiveReduced) return
    const el = containerRef.current
    if (!el) return
    pendingStaggerRef.current = false
    lastElRef.current = el
    runOnElement.current(el, activeKey)
  })

  useEffect(() => {
    return () => {
      if (pendingRafRef.current) {
        cancelAnimationFrame(pendingRafRef.current)
        pendingRafRef.current = 0
      }
      readyObserverRef.current?.disconnect()
      readyObserverRef.current = null
      cancelDirectionalStagger(containerRef.current ?? lastElRef.current)
    }
  }, [containerRef])
}

export interface DirectionalPaneProps extends UseDirectionalStaggerOptions {
  className?: string
  style?: CSSProperties
  scrollRef?: RefObject<HTMLDivElement | null>
  children: ReactNode
}

/** 翻页视角内容舞台容器（默认 overflow-x-hidden，防止 ±52px 滑入撑出横向滚动条）。 */
export function DirectionalPane({
  activeKey,
  dir,
  reducedMotion,
  enabled = true,
  startWave = 0,
  animateOnMount = false,
  replayWhenReady = false,
  className,
  style,
  scrollRef,
  children
}: DirectionalPaneProps) {
  const ref = useRef<HTMLDivElement | null>(null)
  useDirectionalStagger(ref, {
    activeKey,
    dir,
    reducedMotion,
    enabled,
    startWave,
    animateOnMount,
    replayWhenReady
  })
  return (
    <div
      ref={(node) => {
        ref.current = node
        if (scrollRef) {
          ;(scrollRef as { current: HTMLDivElement | null }).current = node
        }
      }}
      className={['overflow-x-hidden', className ?? ''].filter(Boolean).join(' ')}
      style={style}
    >
      {children}
    </div>
  )
}

export default DirectionalPane
