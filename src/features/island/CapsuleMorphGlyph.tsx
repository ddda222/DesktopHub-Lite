import { useEffect, useRef, useState } from 'react'
import { gsap } from '@/lib/gsapMotion'
import './styles/island-subcomponents.css'

export interface CapsuleMorphGlyphProps {
  kind: string
  error?: boolean
  progress?: number | null
  reduced?: boolean
}

interface GlyphShapeSpec {
  /** 内核填充矢量路径 */
  d: string
  /** 内核填充不透明度（带描边态降为柔和衬底） */
  coreOpacity?: number
  /** 独立描边绘制路径（用于 pulse / success / question / error 一笔勾勒） */
  stroke?: string
  /** 预计算描边解析长度（消除运行时 getTotalLength 强制 SVG 布局回流） */
  strokeLen?: number
  /** 描边线宽 */
  strokeWidth?: number
  /** 描边入场时长（秒，保持在 0.22~0.30s） */
  strokeDur?: number
  /** 外环目标比例（0..1，直接按固定圆周长计算 dashoffset，绕开 DrawSVGPlugin 的 getBBox 同步回流） */
  arcRatio: number
  /** 是否旋转外环 */
  spin: boolean
  /** 主语义色 */
  color: string
}

/** 外环 r=9.5 固定圆周长常量，避免运行时调用 getBBox / getTotalLength 触发强制回流 */
const ARC_CIRCUMFERENCE = 2 * Math.PI * 9.5
const ARC_DASHARRAY = `${ARC_CIRCUMFERENCE.toFixed(3)} ${ARC_CIRCUMFERENCE.toFixed(3)}`

const SHAPES: Record<string, GlyphShapeSpec> = {
  idle: {
    d: 'M12 8.5 A3.5 3.5 0 1 1 11.99 8.5 Z',
    coreOpacity: 1,
    arcRatio: 0,
    spin: false,
    color: 'var(--accent)'
  },
  working: {
    d: 'M12 5 L13.8 10.2 L19 12 L13.8 13.8 L12 19 L10.2 13.8 L5 12 L10.2 10.2 Z',
    coreOpacity: 1,
    arcRatio: 0.42,
    spin: true,
    color: 'var(--accent)'
  },
  'quick-ocr': {
    d: 'M12 7 A5 5 0 1 1 11.99 7 Z',
    coreOpacity: 0.16,
    stroke: 'M7.5 12.4 L10.6 15.5 L16.8 9',
    strokeLen: 13.5,
    strokeWidth: 2.1,
    strokeDur: 0.25,
    arcRatio: 1,
    spin: false,
    color: 'var(--success)'
  },
  approval: {
    d: 'M12 5.5 L18.5 12 L12 18.5 L5.5 12 Z',
    coreOpacity: 1,
    arcRatio: 0.75,
    spin: true,
    color: 'var(--accent)'
  },
  pulse: {
    d: 'M12 7 A5 5 0 1 1 11.99 7 Z',
    coreOpacity: 0.16,
    stroke: 'M7.5 12.4 L10.6 15.5 L16.8 9',
    strokeLen: 13.5,
    strokeWidth: 2.1,
    strokeDur: 0.25,
    arcRatio: 1,
    spin: false,
    color: 'var(--success)'
  },
  question: {
    d: 'M6.8 7.5 H17.2 A1.5 1.5 0 0 1 18.7 9 V14 A1.5 1.5 0 0 1 17.2 15.5 H11.5 L8.6 18.2 L8.9 15.5 H6.8 A1.5 1.5 0 0 1 5.3 14 V9 A1.5 1.5 0 0 1 6.8 7.5 Z',
    coreOpacity: 0.16,
    stroke: 'M6.8 7.5 H17.2 A1.5 1.5 0 0 1 18.7 9 V14 A1.5 1.5 0 0 1 17.2 15.5 H11.5 L8.6 18.2 L8.9 15.5 H6.8 A1.5 1.5 0 0 1 5.3 14 V9 A1.5 1.5 0 0 1 6.8 7.5 Z',
    strokeLen: 41.2,
    strokeWidth: 1.65,
    strokeDur: 0.28,
    arcRatio: 0.72,
    spin: true,
    color: 'var(--accent)'
  },
  success: {
    d: 'M12 7 A5 5 0 1 1 11.99 7 Z',
    coreOpacity: 0.16,
    stroke: 'M7.5 12.4 L10.6 15.5 L16.8 9',
    strokeLen: 13.5,
    strokeWidth: 2.1,
    strokeDur: 0.25,
    arcRatio: 1,
    spin: false,
    color: 'var(--success)'
  },
  error: {
    d: 'M12 7 A5 5 0 1 1 11.99 7 Z',
    coreOpacity: 0.16,
    stroke: 'M13.4 6.5 L8.8 12.1 H12.6 L10.6 17.5',
    strokeLen: 16.9,
    strokeWidth: 2,
    strokeDur: 0.24,
    arcRatio: 1,
    spin: false,
    color: 'var(--danger)'
  }
}

function resolveTargetArcRatio(kind: string, cfg: GlyphShapeSpec, progress: number | null): number {
  if (kind === 'working' && typeof progress === 'number' && Number.isFinite(progress)) {
    return Math.max(0.08, Math.min(1, progress))
  }
  return cfg.arcRatio
}

function applyArcProgress(el: SVGPathElement, ratio: number): void {
  const clamped = Math.max(0, Math.min(1, ratio))
  el.style.strokeDasharray = ARC_DASHARRAY
  el.style.strokeDashoffset = (ARC_CIRCUMFERENCE * (1 - clamped)).toFixed(3)
  el.style.opacity = clamped <= 0.001 ? '0' : '1'
}

function resolveKey(kind: string, error: boolean): string {
  if (kind === 'feedback') return error ? 'error' : 'success'
  if (
    kind === 'working' ||
    kind === 'quick-ocr' ||
    kind === 'approval' ||
    kind === 'pulse' ||
    kind === 'question'
  ) {
    return kind
  }
  return 'idle'
}

/**
 * MorphSVG + DrawSVG 灵动岛胶囊状态矢量徽标：
 * - 在闲置 / 异步任务 / 识字 / 审批 / 完成 / 等待回答 / 异常之间平滑变形与描边勾勒；
 * - 完成（pulse/success）、等待回答（question）、错误（error）采用独立描边路径一笔入场；
 * - 支持传入真实进度（0..1）实时闭合外环，或无预估时旋转呼吸；严格尊重 reduced 开关。
 */
export default function CapsuleMorphGlyph({
  kind,
  error = false,
  progress = null,
  reduced = false
}: CapsuleMorphGlyphProps) {
  const corePathRef = useRef<SVGPathElement | null>(null)
  const strokePathRef = useRef<SVGPathElement | null>(null)
  const arcPathRef = useRef<SVGPathElement | null>(null)
  const qDot1Ref = useRef<SVGCircleElement | null>(null)
  const qDot2Ref = useRef<SVGCircleElement | null>(null)

  const initialKey = resolveKey(kind, error)
  const initialCfg = SHAPES[initialKey] ?? SHAPES.idle
  const initialRatio = resolveTargetArcRatio(kind, initialCfg, progress)

  const spinTweenRef = useRef<gsap.core.Tween | null>(null)
  const arcTweenRef = useRef<gsap.core.Tween | null>(null)
  const strokeTweenRef = useRef<gsap.core.Tween | null>(null)
  const qDotTweenRef = useRef<gsap.core.Tween | null>(null)
  const arcStateRef = useRef({ ratio: initialRatio })
  const spinStateRef = useRef({ deg: 0 })
  const strokeStateRef = useRef({ offset: 0 })
  const qDotStateRef = useRef({ phase: 0 })
  const lastStateSignatureRef = useRef(`${initialKey}:${error ? 1 : 0}`)
  const lastCoreDRef = useRef(initialCfg.d)
  const hasMountedRef = useRef(false)

  const [activeColor, setActiveColor] = useState(
    initialKey === 'pulse' && error ? 'var(--danger)' : initialCfg.color
  )
  const [activeStrokeD, setActiveStrokeD] = useState(initialCfg.stroke ?? '')
  const [activeStrokeWidth, setActiveStrokeWidth] = useState(initialCfg.strokeWidth ?? 2)
  const [isQuestionState, setIsQuestionState] = useState(initialKey === 'question')

  useEffect(() => {
    const core = corePathRef.current
    const arc = arcPathRef.current
    if (!core || !arc) return

    const instant = !hasMountedRef.current
    hasMountedRef.current = true

    const key = resolveKey(kind, error)
    const cfg = SHAPES[key] ?? SHAPES.idle
    const stateSignature = `${key}:${error ? 1 : 0}`
    const stateChanged = stateSignature !== lastStateSignatureRef.current
    lastStateSignatureRef.current = stateSignature
    const shouldAnimate = !instant && !reduced

    const nextColor = key === 'pulse' && error ? 'var(--danger)' : cfg.color
    setActiveColor((prev) => (prev === nextColor ? prev : nextColor))

    const hasDeterminateProgress =
      kind === 'working' && typeof progress === 'number' && Number.isFinite(progress)
    const targetRatio = resolveTargetArcRatio(kind, cfg, progress)

    // 首帧 JSX 已精准渲染目标路径、不透明度与外环进度，仅在变更或需要动效时才触碰 DOM / GSAP
    if (!instant && (stateChanged || !shouldAnimate)) {
      gsap.killTweensOf(core)
      const nextCoreOpacity = cfg.coreOpacity ?? 1
      if (!shouldAnimate) {
        if (lastCoreDRef.current !== cfg.d) {
          core.setAttribute('d', cfg.d)
          lastCoreDRef.current = cfg.d
        }
        core.style.opacity = String(nextCoreOpacity)
        core.style.transform = ''
      } else if (lastCoreDRef.current === cfg.d) {
        gsap.fromTo(
          core,
          { scale: 0.86, svgOrigin: '12 12' },
          {
            opacity: nextCoreOpacity,
            scale: 1,
            svgOrigin: '12 12',
            duration: 0.3,
            ease: 'power2.out',
            onComplete: () => {
              if (corePathRef.current) corePathRef.current.style.transform = ''
            }
          }
        )
      } else {
        lastCoreDRef.current = cfg.d
        gsap.fromTo(
          core,
          { scale: 0.86, svgOrigin: '12 12' },
          {
            morphSVG: cfg.d,
            opacity: nextCoreOpacity,
            scale: 1,
            svgOrigin: '12 12',
            duration: 0.3,
            ease: 'power2.out',
            onComplete: () => {
              if (corePathRef.current) corePathRef.current.style.transform = ''
            }
          }
        )
      }
    }

    // 描边入场（纯 JS 数值驱动预计算解析长度，零 getTotalLength / getComputedStyle 回流）
    const strokeEl = strokePathRef.current
    if (strokeEl && !instant) {
      if (!cfg.stroke) {
        strokeTweenRef.current?.kill()
        strokeTweenRef.current = null
        setActiveStrokeD((prev) => (prev === '' ? prev : ''))
        strokeEl.style.opacity = '0'
        strokeEl.style.strokeDasharray = 'none'
        strokeEl.style.strokeDashoffset = '0'
      } else {
        setActiveStrokeD((prev) => (prev === cfg.stroke ? prev : cfg.stroke!))
        const nextSw = cfg.strokeWidth ?? 2
        setActiveStrokeWidth((prev) => (prev === nextSw ? prev : nextSw))
        strokeEl.setAttribute('d', cfg.stroke)
        if (!shouldAnimate) {
          strokeTweenRef.current?.kill()
          strokeTweenRef.current = null
          strokeEl.style.opacity = '1'
          strokeEl.style.strokeDasharray = 'none'
          strokeEl.style.strokeDashoffset = '0'
        } else if (stateChanged) {
          strokeTweenRef.current?.kill()
          const totalLen = cfg.strokeLen ?? 36
          strokeEl.style.opacity = '1'
          strokeEl.style.strokeDasharray = String(totalLen)
          strokeEl.style.strokeDashoffset = String(totalLen)
          strokeStateRef.current.offset = totalLen
          strokeTweenRef.current = gsap.to(strokeStateRef.current, {
            offset: 0,
            duration: cfg.strokeDur ?? 0.26,
            ease: 'power2.out',
            onUpdate: () => {
              if (strokePathRef.current) {
                strokePathRef.current.style.strokeDashoffset = strokeStateRef.current.offset.toFixed(2)
              }
            },
            onComplete: () => {
              strokeTweenRef.current = null
              if (strokePathRef.current) {
                strokePathRef.current.style.strokeDasharray = 'none'
                strokePathRef.current.style.strokeDashoffset = '0'
              }
            }
          })
        }
      }
    }

    // 等待回答气泡圆点呼吸（纯数学坐标变换，绕开 transformOrigin: '50% 50%' 引起的 getBBox 回流）
    const isQuestion = key === 'question'
    setIsQuestionState((prev) => (prev === isQuestion ? prev : isQuestion))
    if (!isQuestion || reduced || !qDot1Ref.current || !qDot2Ref.current) {
      qDotTweenRef.current?.kill()
      qDotTweenRef.current = null
      if (qDot1Ref.current) {
        qDot1Ref.current.style.opacity = '0.92'
        qDot1Ref.current.removeAttribute('transform')
      }
      if (qDot2Ref.current) {
        qDot2Ref.current.style.opacity = '0.92'
        qDot2Ref.current.removeAttribute('transform')
      }
    } else if (!qDotTweenRef.current) {
      qDotStateRef.current.phase = 0
      const syncDots = () => {
        const p = qDotStateRef.current.phase
        const d1 = qDot1Ref.current
        const d2 = qDot2Ref.current
        if (d1) {
          const op1 = 0.36 + 0.64 * p
          const sc1 = 0.86 + 0.22 * p
          d1.style.opacity = op1.toFixed(3)
          d1.setAttribute('transform', `translate(10 11.5) scale(${sc1.toFixed(3)}) translate(-10 -11.5)`)
        }
        if (d2) {
          const q = 1 - p
          const op2 = 0.36 + 0.64 * q
          const sc2 = 0.86 + 0.22 * q
          d2.style.opacity = op2.toFixed(3)
          d2.setAttribute('transform', `translate(14 11.5) scale(${sc2.toFixed(3)}) translate(-14 -11.5)`)
        }
      }
      syncDots()
      qDotTweenRef.current = gsap.to(qDotStateRef.current, {
        phase: 1,
        duration: 0.65,
        repeat: -1,
        yoyo: true,
        ease: 'sine.inOut',
        onUpdate: syncDots
      })
    }

    // 外环弧度（纯数值插值 + 解析圆周长 dashoffset，彻底替代 DrawSVGPlugin，0 次 getBBox 回流）
    if (!instant) {
      arcTweenRef.current?.kill()
      arcTweenRef.current = null
      if (!shouldAnimate) {
        arcStateRef.current.ratio = targetRatio
        applyArcProgress(arc, targetRatio)
      } else if (Math.abs(arcStateRef.current.ratio - targetRatio) > 0.001) {
        arcTweenRef.current = gsap.to(arcStateRef.current, {
          ratio: targetRatio,
          duration: hasDeterminateProgress ? 0.45 : 0.42,
          ease: 'power3.out',
          onUpdate: () => {
            if (arcPathRef.current) applyArcProgress(arcPathRef.current, arcStateRef.current.ratio)
          },
          onComplete: () => {
            arcTweenRef.current = null
          }
        })
      }
    }

    const shouldSpin = cfg.spin && !hasDeterminateProgress && !reduced
    if (shouldSpin) {
      if (!spinTweenRef.current) {
        spinStateRef.current.deg = 0
        spinTweenRef.current = gsap.to(spinStateRef.current, {
          deg: 360,
          duration: 1.25,
          repeat: -1,
          ease: 'none',
          onUpdate: () => {
            if (arcPathRef.current) {
              arcPathRef.current.setAttribute('transform', `rotate(${spinStateRef.current.deg.toFixed(1)} 12 12)`)
            }
          }
        })
      }
    } else if (spinTweenRef.current || arc.hasAttribute('transform')) {
      spinTweenRef.current?.kill()
      spinTweenRef.current = null
      spinStateRef.current.deg = 0
      arc.removeAttribute('transform')
    }
  }, [kind, error, progress, reduced])

  useEffect(() => {
    const core = corePathRef.current
    return () => {
      spinTweenRef.current?.kill()
      spinTweenRef.current = null
      arcTweenRef.current?.kill()
      arcTweenRef.current = null
      strokeTweenRef.current?.kill()
      strokeTweenRef.current = null
      qDotTweenRef.current?.kill()
      qDotTweenRef.current = null
      if (core) gsap.killTweensOf(core)
    }
  }, [])

  return (
    <svg
      className="capsule-morph-glyph block flex-none overflow-visible text-current"
      style={{ color: activeColor }}
      viewBox="0 0 24 24"
      width="15"
      height="15"
      aria-hidden="true"
    >
      <circle
        cx="12"
        cy="12"
        r="9.5"
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.18"
        strokeWidth="1.6"
      />
      <path
        ref={arcPathRef}
        d="M12 2.5 A9.5 9.5 0 1 1 11.99 2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        style={{
          strokeDasharray: ARC_DASHARRAY,
          strokeDashoffset: (ARC_CIRCUMFERENCE * (1 - initialRatio)).toFixed(3),
          opacity: initialRatio <= 0.001 ? 0 : 1
        }}
      />
      <path
        ref={corePathRef}
        d={initialCfg.d}
        fill="currentColor"
        style={{ opacity: initialCfg.coreOpacity ?? 1 }}
      />
      <path
        ref={strokePathRef}
        className="glyph-stroke"
        d={activeStrokeD || undefined}
        fill="none"
        stroke="currentColor"
        strokeWidth={activeStrokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ opacity: activeStrokeD ? 1 : 0 }}
      />
      <g className="glyph-question-dots" style={{ display: isQuestionState ? undefined : 'none' }}>
        <circle ref={qDot1Ref} cx="10" cy="11.5" r="1.15" fill="currentColor" />
        <circle ref={qDot2Ref} cx="14" cy="11.5" r="1.15" fill="currentColor" />
      </g>
    </svg>
  )
}
