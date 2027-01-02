/**
 * 基于 GSAP 的挂载/卸载过渡容器（React 版）：
 * - 单元素模式支持 `mode="out-in"` 与默认模式，以及显式 `presentKey` 或子节点 `key` 切换动画；
 * - 列表模式（`group={true}`）支持按键值追踪进场与退场动画，退场完成后再卸载节点；
 * - 支持 `onAnimationComplete` / `onAfterLeave` 回调，便于灵动岛测高与弹层同步窗口。
 */
import {
  Children,
  isValidElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ElementType,
  type ReactElement,
  type ReactNode
} from 'react'
import type { GsapPose, GsapTransitionSpec } from '@/lib/motionPresets'
import { gsap } from '@/lib/gsapMotion'

const DEFAULT_ANIMATE: GsapPose = {
  opacity: 1,
  x: 0,
  y: 0,
  scale: 1,
  scaleX: 1,
  scaleY: 1
}

const DEFAULT_TRANSITION: GsapTransitionSpec = {
  duration: 0.22,
  ease: 'power3.out'
}

interface PresenceAnimHandle {
  kill(): void
}

const activeWaapiAnims = new WeakMap<HTMLElement, Animation>()
const activeDeferredRafs = new WeakMap<HTMLElement, number>()
const gsapTouchedNodes = new WeakSet<HTMLElement>()

function clearInlinePresenceProps(target: HTMLElement): void {
  if (target.style.transform) target.style.transform = ''
  if (target.style.opacity) target.style.opacity = ''
  if (target.style.filter) target.style.filter = ''
}

function cancelActivePresence(target: HTMLElement): void {
  const rafId = activeDeferredRafs.get(target)
  if (rafId !== undefined) {
    cancelAnimationFrame(rafId)
    activeDeferredRafs.delete(target)
  }
  const anim = activeWaapiAnims.get(target)
  if (anim) {
    activeWaapiAnims.delete(target)
    try {
      anim.cancel()
    } catch {
      // 忽略已销毁动画取消异常
    }
  }
  if (gsapTouchedNodes.has(target)) {
    gsap.killTweensOf(target)
    gsapTouchedNodes.delete(target)
  }
}

function resolveCssEasing(ease: string | undefined): string | null {
  if (!ease) return 'cubic-bezier(0.22, 1, 0.36, 1)'
  const normalized = ease.trim()
  switch (normalized) {
    case 'none':
    case 'linear':
      return 'linear'
    case 'power1.out':
    case 'sine.out':
      return 'cubic-bezier(0.25, 0.46, 0.45, 0.94)'
    case 'power2.out':
      return 'cubic-bezier(0.22, 0.61, 0.36, 1)'
    case 'power3.out':
      return 'cubic-bezier(0.22, 1, 0.36, 1)'
    case 'power4.out':
    case 'expo.out':
      return 'cubic-bezier(0.16, 1, 0.3, 1)'
    case 'power2.inOut':
    case 'sine.inOut':
      return 'cubic-bezier(0.45, 0, 0.55, 1)'
    case 'power3.inOut':
      return 'cubic-bezier(0.65, 0, 0.35, 1)'
    case 'ease':
    case 'ease-out':
    case 'ease-in':
    case 'ease-in-out':
      return normalized
    default:
      if (normalized.startsWith('cubic-bezier(')) return normalized
      if (normalized.startsWith('back.out')) return 'cubic-bezier(0.34, 1.32, 0.64, 1)'
      return null
  }
}

function hasTransformKeys(pose: GsapPose): boolean {
  return (
    pose.x !== undefined ||
    pose.y !== undefined ||
    pose.scale !== undefined ||
    pose.scaleX !== undefined ||
    pose.scaleY !== undefined ||
    pose.rotate !== undefined
  )
}

function isEffectiveFilter(filter: string | undefined): boolean {
  if (!filter) return false
  const f = filter.trim()
  return f !== '' && f !== 'none' && f !== 'blur(0px)' && f !== 'blur(0)'
}

function composeTransformCss(pose: GsapPose): string {
  const x = pose.x ?? 0
  const y = pose.y ?? 0
  const sx = pose.scaleX ?? pose.scale ?? 1
  const sy = pose.scaleY ?? pose.scale ?? 1
  const rot = pose.rotate ?? 0
  const parts: string[] = []
  parts.push(`translate3d(${x}px, ${y}px, 0)`)
  if (sx !== 1 || sy !== 1 || pose.scale !== undefined || pose.scaleX !== undefined || pose.scaleY !== undefined) {
    parts.push(`scale(${sx}, ${sy})`)
  }
  if (rot !== 0 || pose.rotate !== undefined) {
    parts.push(`rotate(${rot}deg)`)
  }
  return parts.join(' ')
}

function applyPoseInline(target: HTMLElement, pose: GsapPose): void {
  if (pose.opacity !== undefined) target.style.opacity = String(pose.opacity)
  if (hasTransformKeys(pose)) target.style.transform = composeTransformCss(pose)
  if (isEffectiveFilter(pose.filter)) target.style.filter = pose.filter!
}

export interface GsapPresenceProps {
  children?: ReactNode
  /** 可选显隐开关；为 false 时等同于不渲染子节点。 */
  show?: boolean
  /** 可选显式键；不传时自动读取单子节点的 React key。 */
  presentKey?: string | number | null
  initial?: GsapPose | false
  animate?: GsapPose
  exit?: GsapPose
  transition?: GsapTransitionSpec
  mode?: 'out-in' | 'in-out' | 'default'
  appear?: boolean
  group?: boolean
  tag?: ElementType
  className?: string
  style?: CSSProperties
  onAnimationComplete?: () => void
  onAfterLeave?: () => void
}

function buildVars(pose: GsapPose): gsap.TweenVars {
  const vars: gsap.TweenVars = {}
  if (pose.opacity !== undefined) vars.opacity = pose.opacity
  if (pose.x !== undefined) vars.x = pose.x
  if (pose.y !== undefined) vars.y = pose.y
  if (pose.scale !== undefined) vars.scale = pose.scale
  if (pose.scaleX !== undefined) vars.scaleX = pose.scaleX
  if (pose.scaleY !== undefined) vars.scaleY = pose.scaleY
  if (pose.rotate !== undefined) vars.rotate = pose.rotate
  if (pose.filter !== undefined) vars.filter = pose.filter
  return vars
}

function runEnter(
  target: HTMLElement,
  initial: GsapPose | false | undefined,
  animate: GsapPose,
  transition: GsapTransitionSpec,
  onComplete?: () => void
): void {
  cancelActivePresence(target)
  if (initial === false) {
    clearInlinePresenceProps(target)
    onComplete?.()
    return
  }
  const fromPose = initial ?? { opacity: 0, y: 6, scale: 0.98 }
  const toPose: GsapPose = { ...DEFAULT_ANIMATE, ...animate }
  const durationSec = Math.max(0.001, transition.duration)
  const delaySec = Math.max(0, transition.delay ?? 0)
  const useOpacity = fromPose.opacity !== undefined || animate.opacity !== undefined
  const useTransform = hasTransformKeys(fromPose) || hasTransformKeys(animate)
  const useFilter = isEffectiveFilter(fromPose.filter) || isEffectiveFilter(animate.filter)

  if (durationSec <= 0.005 || (!useOpacity && !useTransform && !useFilter)) {
    clearInlinePresenceProps(target)
    if (toPose.opacity !== undefined && toPose.opacity !== 1) {
      target.style.opacity = String(toPose.opacity)
    }
    onComplete?.()
    return
  }

  const cssEasing = resolveCssEasing(transition.ease)
  // 优先走声明式 WAAPI 双关键帧动画：零 useLayoutEffect getComputedStyle 强制回流，且脱离主线程合成
  if (cssEasing && typeof target.animate === 'function') {
    clearInlinePresenceProps(target)
    const fromFrame: Keyframe = {}
    const toFrame: Keyframe = {}
    if (useOpacity) {
      fromFrame.opacity = fromPose.opacity ?? 1
      toFrame.opacity = toPose.opacity ?? 1
    }
    if (useTransform) {
      fromFrame.transform = composeTransformCss(fromPose)
      toFrame.transform = composeTransformCss(toPose)
    }
    if (useFilter) {
      fromFrame.filter = fromPose.filter ?? 'blur(0px)'
      toFrame.filter = toPose.filter ?? 'blur(0px)'
    }
    const delayMs = Math.round(delaySec * 1000)
    const anim = target.animate([fromFrame, toFrame], {
      duration: Math.max(1, Math.round(durationSec * 1000)),
      delay: delayMs,
      easing: cssEasing,
      fill: delayMs > 0 ? 'backwards' : 'none'
    })
    activeWaapiAnims.set(target, anim)
    let finished = false
    const onDone = () => {
      if (finished) return
      finished = true
      if (activeWaapiAnims.get(target) === anim) activeWaapiAnims.delete(target)
      if (toPose.opacity !== undefined && toPose.opacity !== 1) {
        target.style.opacity = String(toPose.opacity)
      }
      onComplete?.()
    }
    anim.onfinish = onDone
    return
  }

  // 自定义复杂 GSAP 缓动兜底：useLayoutEffect 仅纯写起点防首帧闪烁，推迟至 rAF 启动 GSAP 避免同步回流
  clearInlinePresenceProps(target)
  applyPoseInline(target, fromPose)
  const fromVars = buildVars(fromPose)
  const toVars = buildVars(toPose)
  if (!useFilter) {
    delete fromVars.filter
    delete toVars.filter
  }
  const rafId = requestAnimationFrame(() => {
    activeDeferredRafs.delete(target)
    gsapTouchedNodes.add(target)
    gsap.fromTo(target, fromVars, {
      ...toVars,
      duration: durationSec,
      delay: delaySec,
      ease: transition.ease,
      onComplete: () => {
        gsapTouchedNodes.delete(target)
        if (target.style.transform) target.style.transform = ''
        if (target.style.filter) target.style.filter = ''
        onComplete?.()
      }
    })
  })
  activeDeferredRafs.set(target, rafId)
}

function runLeave(
  target: HTMLElement,
  exit: GsapPose | undefined,
  transition: GsapTransitionSpec,
  onComplete: () => void,
  maxDuration?: number
): PresenceAnimHandle {
  cancelActivePresence(target)
  const exitPose = exit ?? { opacity: 0 }
  const baseDuration = Math.max(0.001, Math.min(0.14, transition.duration * 0.72))
  const durationSec =
    maxDuration !== undefined ? Math.max(0.001, Math.min(baseDuration, maxDuration)) : baseDuration

  if (durationSec <= 0.005) {
    applyPoseInline(target, exitPose)
    onComplete()
    return { kill: () => {} }
  }

  if (typeof target.animate === 'function') {
    const useOpacity = exitPose.opacity !== undefined
    const useTransform = hasTransformKeys(exitPose)
    const useFilter = isEffectiveFilter(exitPose.filter)
    const fromFrame: Keyframe = {}
    const toFrame: Keyframe = {}
    if (useOpacity || (!useTransform && !useFilter)) {
      fromFrame.opacity = 1
      toFrame.opacity = exitPose.opacity ?? 0
    }
    if (useTransform) {
      fromFrame.transform = composeTransformCss(DEFAULT_ANIMATE)
      toFrame.transform = composeTransformCss(exitPose)
    }
    if (useFilter) {
      fromFrame.filter = 'blur(0px)'
      toFrame.filter = exitPose.filter!
    }
    const anim = target.animate([fromFrame, toFrame], {
      duration: Math.max(1, Math.round(durationSec * 1000)),
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'forwards'
    })
    activeWaapiAnims.set(target, anim)
    let settled = false
    anim.onfinish = () => {
      if (settled) return
      settled = true
      onComplete()
    }
    return {
      kill: () => {
        settled = true
        if (activeWaapiAnims.get(target) === anim) activeWaapiAnims.delete(target)
        try {
          anim.cancel()
        } catch {
          // 忽略已结束动画取消异常
        }
      }
    }
  }

  gsapTouchedNodes.add(target)
  const tween = gsap.to(target, {
    ...buildVars(exitPose),
    duration: durationSec,
    ease: 'power3.out',
    onComplete: () => {
      gsapTouchedNodes.delete(target)
      onComplete()
    }
  })
  return {
    kill: () => {
      tween.kill()
      gsapTouchedNodes.delete(target)
    }
  }
}

interface GroupEntry {
  key: string
  element: ReactElement
  status: 'entering' | 'present' | 'exiting'
}

function collectKeyedElements(children: ReactNode): ReactElement[] {
  const list: ReactElement[] = []
  Children.forEach(children, (child) => {
    if (isValidElement(child)) list.push(child)
  })
  return list
}

function GsapPresenceGroup({
  children,
  show = true,
  initial,
  animate = DEFAULT_ANIMATE,
  exit,
  transition = DEFAULT_TRANSITION,
  appear = false,
  tag: Tag = 'div',
  className,
  style,
  onAnimationComplete,
  onAfterLeave
}: GsapPresenceProps) {
  const incoming = show === false ? [] : collectKeyedElements(children)
  const nodeMapRef = useRef<Map<string, HTMLDivElement>>(new Map())
  const animatingRef = useRef<Map<string, 'entering' | 'exiting'>>(new Map())
  const mountedOnceRef = useRef(false)
  const unmountedRef = useRef(false)

  const [entries, setEntries] = useState<GroupEntry[]>(() =>
    incoming.map((el, idx) => ({
      key: String(el.key ?? idx),
      element: el,
      status: appear ? 'entering' : 'present'
    }))
  )

  useEffect(() => {
    const incomingMap = new Map<string, ReactElement>()
    const incomingOrder: string[] = []
    incoming.forEach((el, idx) => {
      const k = String(el.key ?? idx)
      incomingMap.set(k, el)
      incomingOrder.push(k)
    })

    setEntries((prev) => {
      const prevMap = new Map(prev.map((item) => [item.key, item]))
      const next: GroupEntry[] = []

      for (const k of incomingOrder) {
        const el = incomingMap.get(k)!
        const existing = prevMap.get(k)
        if (!existing || existing.status === 'exiting') {
          next.push({ key: k, element: el, status: 'entering' })
        } else {
          next.push({ key: k, element: el, status: existing.status })
        }
      }

      for (const item of prev) {
        if (!incomingMap.has(item.key)) {
          next.push({ ...item, status: 'exiting' })
        }
      }

      return next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [children, show])

  useLayoutEffect(() => {
    const isInitialMount = !mountedOnceRef.current
    mountedOnceRef.current = true

    for (const entry of entries) {
      const el = nodeMapRef.current.get(entry.key)
      if (!el) continue

      if (entry.status === 'entering') {
        if (animatingRef.current.get(entry.key) === 'entering') continue
        if (isInitialMount && !appear) {
          animatingRef.current.delete(entry.key)
          setEntries((prev) =>
            prev.map((item) => (item.key === entry.key ? { ...item, status: 'present' } : item))
          )
          continue
        }
        animatingRef.current.set(entry.key, 'entering')
        runEnter(el, initial, animate, transition, () => {
          animatingRef.current.delete(entry.key)
          if (unmountedRef.current) return
          setEntries((prev) =>
            prev.map((item) =>
              item.key === entry.key && item.status === 'entering'
                ? { ...item, status: 'present' }
                : item
            )
          )
          onAnimationComplete?.()
        })
      } else if (entry.status === 'exiting') {
        if (animatingRef.current.get(entry.key) === 'exiting') continue
        animatingRef.current.set(entry.key, 'exiting')
        runLeave(el, exit, transition, () => {
          animatingRef.current.delete(entry.key)
          if (unmountedRef.current) return
          setEntries((prev) => prev.filter((item) => item.key !== entry.key))
          onAfterLeave?.()
        })
      } else {
        animatingRef.current.delete(entry.key)
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries])

  useEffect(() => {
    unmountedRef.current = false
    const map = nodeMapRef.current
    const animating = animatingRef.current
    return () => {
      unmountedRef.current = true
      animating.clear()
      map.forEach((node) => cancelActivePresence(node))
    }
  }, [])

  return (
    <Tag className={className} style={style}>
      {entries.map((entry) => (
        <div
          key={entry.key}
          ref={(node) => {
            if (node) nodeMapRef.current.set(entry.key, node)
            else nodeMapRef.current.delete(entry.key)
          }}
          style={{ maxWidth: '100%' }}
        >
          {entry.element}
        </div>
      ))}
    </Tag>
  )
}

function resolveSingleChild(children: ReactNode, explicitKey?: string | number | null): {
  present: boolean
  key: string
  node: ReactNode
} {
  if (children === null || children === undefined || children === false) {
    return { present: false, key: '__empty__', node: null }
  }
  const childArray = Children.toArray(children)
  if (childArray.length === 0) {
    return { present: false, key: '__empty__', node: null }
  }
  const first = childArray[0]
  const derivedKey =
    explicitKey !== undefined && explicitKey !== null
      ? String(explicitKey)
      : isValidElement(first) && first.key !== null
        ? String(first.key)
        : '__present__'
  return { present: true, key: derivedKey, node: children }
}

function GsapPresenceSingle({
  children,
  show = true,
  presentKey,
  initial,
  animate = DEFAULT_ANIMATE,
  exit,
  transition = DEFAULT_TRANSITION,
  appear = false,
  className,
  style,
  onAnimationComplete,
  onAfterLeave
}: GsapPresenceProps) {
  const effectiveChildren = show === false ? null : children
  const incoming = resolveSingleChild(effectiveChildren, presentKey)
  const [rendered, setRendered] = useState(incoming)
  const [phase, setPhase] = useState<'idle' | 'entering' | 'exiting'>(() =>
    incoming.present && appear ? 'entering' : 'idle'
  )
  const pendingRef = useRef(incoming)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const lastNodeRef = useRef<HTMLDivElement | null>(null)
  const mountedRef = useRef(false)
  const unmountedRef = useRef(false)
  const phaseRef = useRef(phase)
  const exitTargetKeyRef = useRef<string | null>(null)
  const leaveTweenRef = useRef<PresenceAnimHandle | null>(null)
  const leaveSeqRef = useRef(0)

  pendingRef.current = incoming
  phaseRef.current = phase

  const completeLeave = (seq: number) => {
    if (unmountedRef.current || seq !== leaveSeqRef.current) return
    leaveTweenRef.current = null
    onAfterLeave?.()
    const next = pendingRef.current
    if (next.present) {
      setRendered(next)
      setPhase('entering')
    } else {
      setRendered({ present: false, key: '__empty__', node: null })
      setPhase('idle')
    }
  }

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true
      return
    }
    if (phaseRef.current === 'exiting') {
      if (incoming.present && rendered.present && incoming.key === rendered.key) {
        // 退场途中切回当前仍在退场的同一 key：立即终止退场并重新播入
        leaveSeqRef.current += 1
        leaveTweenRef.current?.kill()
        leaveTweenRef.current = null
        exitTargetKeyRef.current = null
        setPhase('entering')
        return
      }
      if (incoming.key !== exitTargetKeyRef.current) {
        // 连点打断：压缩剩余退场至 <=0.06s，快速衔接至新目标
        exitTargetKeyRef.current = incoming.key
        const el = hostRef.current
        if (el) {
          const seq = ++leaveSeqRef.current
          leaveTweenRef.current = runLeave(el, exit, transition, () => completeLeave(seq), 0.055)
        }
      }
      return
    }
    if (incoming.present && rendered.present && incoming.key === rendered.key) {
      // 同一个 key 的内容直接使用最新 children 渲染（见下方 sameKeyLatest），
      // 不再把新对象写回 state，避免父级重渲染时 effect -> setState 的无限更新循环。
      return
    }
    if (!incoming.present && !rendered.present) {
      return
    }
    if (rendered.present) {
      // 先执行当前内容的退场动画，结束后切换为最新 pending 内容
      exitTargetKeyRef.current = incoming.key
      setPhase('exiting')
    } else if (incoming.present) {
      setRendered(incoming)
      setPhase('entering')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incoming.present, incoming.key])

  useLayoutEffect(() => {
    const el = hostRef.current
    lastNodeRef.current = el
    if (!el) return

    if (phase === 'entering' && rendered.present) {
      exitTargetKeyRef.current = null
      leaveSeqRef.current += 1
      leaveTweenRef.current = null
      runEnter(el, initial, animate, transition, () => {
        if (unmountedRef.current) return
        setPhase('idle')
        onAnimationComplete?.()
      })
      return
    }

    if (phase === 'exiting' && rendered.present) {
      const seq = ++leaveSeqRef.current
      leaveTweenRef.current = runLeave(el, exit, transition, () => completeLeave(seq))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, rendered.key, rendered.present])

  useEffect(() => {
    unmountedRef.current = false
    return () => {
      unmountedRef.current = true
      leaveSeqRef.current += 1
      leaveTweenRef.current?.kill()
      leaveTweenRef.current = null
      if (lastNodeRef.current) cancelActivePresence(lastNodeRef.current)
    }
  }, [])

  if (!rendered.present) return null

  const sameKeyLatest =
    phase !== 'exiting' &&
    incoming.present &&
    rendered.present &&
    incoming.key === rendered.key
  const shownNode = sameKeyLatest ? incoming.node : rendered.node

  return (
    <div ref={hostRef} className={className} style={style}>
      {shownNode}
    </div>
  )
}

export function GsapPresence(props: GsapPresenceProps) {
  if (props.group) {
    return <GsapPresenceGroup {...props} />
  }
  return <GsapPresenceSingle {...props} />
}

export default GsapPresence
