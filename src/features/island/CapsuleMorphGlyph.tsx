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
  /** 描边线宽 */
  strokeWidth?: number
  /** 描边入场时长（秒，保持在 0.22~0.30s） */
  strokeDur?: number
  /** 外环 DrawSVG 目标区间 */
  arc: string
  /** 是否旋转外环 */
  spin: boolean
  /** 主语义色 */
  color: string
}

const SHAPES: Record<string, GlyphShapeSpec> = {
  idle: {
    d: 'M12 8.5 A3.5 3.5 0 1 1 11.99 8.5 Z',
    coreOpacity: 1,
    arc: '0% 0%',
    spin: false,
    color: 'var(--accent)'
  },
  working: {
    d: 'M12 5 L13.8 10.2 L19 12 L13.8 13.8 L12 19 L10.2 13.8 L5 12 L10.2 10.2 Z',
    coreOpacity: 1,
    arc: '0% 42%',
    spin: true,
    color: 'var(--accent)'
  },
  'quick-ocr': {
    d: 'M12 7 A5 5 0 1 1 11.99 7 Z',
    coreOpacity: 0.16,
    stroke: 'M7.5 12.4 L10.6 15.5 L16.8 9',
    strokeWidth: 2.1,
    strokeDur: 0.25,
    arc: '0% 100%',
    spin: false,
    color: 'var(--success)'
  },
  approval: {
    d: 'M12 5.5 L18.5 12 L12 18.5 L5.5 12 Z',
    coreOpacity: 1,
    arc: '0% 75%',
    spin: true,
    color: 'var(--accent)'
  },
  pulse: {
    d: 'M12 7 A5 5 0 1 1 11.99 7 Z',
    coreOpacity: 0.16,
    stroke: 'M7.5 12.4 L10.6 15.5 L16.8 9',
    strokeWidth: 2.1,
    strokeDur: 0.25,
    arc: '0% 100%',
    spin: false,
    color: 'var(--success)'
  },
  question: {
    d: 'M6.8 7.5 H17.2 A1.5 1.5 0 0 1 18.7 9 V14 A1.5 1.5 0 0 1 17.2 15.5 H11.5 L8.6 18.2 L8.9 15.5 H6.8 A1.5 1.5 0 0 1 5.3 14 V9 A1.5 1.5 0 0 1 6.8 7.5 Z',
    coreOpacity: 0.16,
    stroke: 'M6.8 7.5 H17.2 A1.5 1.5 0 0 1 18.7 9 V14 A1.5 1.5 0 0 1 17.2 15.5 H11.5 L8.6 18.2 L8.9 15.5 H6.8 A1.5 1.5 0 0 1 5.3 14 V9 A1.5 1.5 0 0 1 6.8 7.5 Z',
    strokeWidth: 1.65,
    strokeDur: 0.28,
    arc: '0% 72%',
    spin: true,
    color: 'var(--accent)'
  },
  success: {
    d: 'M12 7 A5 5 0 1 1 11.99 7 Z',
    coreOpacity: 0.16,
    stroke: 'M7.5 12.4 L10.6 15.5 L16.8 9',
    strokeWidth: 2.1,
    strokeDur: 0.25,
    arc: '0% 100%',
    spin: false,
    color: 'var(--success)'
  },
  error: {
    d: 'M12 7 A5 5 0 1 1 11.99 7 Z',
    coreOpacity: 0.16,
    stroke: 'M13.4 6.5 L8.8 12.1 H12.6 L10.6 17.5',
    strokeWidth: 2,
    strokeDur: 0.24,
    arc: '0% 100%',
    spin: false,
    color: 'var(--danger)'
  }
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

  const spinTweenRef = useRef<gsap.core.Tween | null>(null)
  const qDot1TweenRef = useRef<gsap.core.Tween | null>(null)
  const qDot2TweenRef = useRef<gsap.core.Tween | null>(null)
  const lastStateSignatureRef = useRef('')
  const hasMountedRef = useRef(false)

  const [activeColor, setActiveColor] = useState('var(--accent)')
  const [activeStrokeD, setActiveStrokeD] = useState('')
  const [activeStrokeWidth, setActiveStrokeWidth] = useState(2)
  const [isQuestionState, setIsQuestionState] = useState(false)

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

    setActiveColor(key === 'pulse' && error ? 'var(--danger)' : cfg.color)

    const hasDeterminateProgress =
      kind === 'working' && typeof progress === 'number' && Number.isFinite(progress)
    const targetArc = hasDeterminateProgress
      ? `0% ${Math.max(8, Math.min(100, Math.round((progress as number) * 100)))}%`
      : cfg.arc

    if (stateChanged || !shouldAnimate) {
      gsap.killTweensOf(core)
      if (!shouldAnimate) {
        gsap.set(core, {
          morphSVG: cfg.d,
          opacity: cfg.coreOpacity ?? 1,
          scale: 1,
          transformOrigin: '50% 50%',
          clearProps: 'transform'
        })
      } else {
        gsap.fromTo(
          core,
          { scale: 0.86, transformOrigin: '50% 50%' },
          {
            morphSVG: cfg.d,
            opacity: cfg.coreOpacity ?? 1,
            scale: 1,
            duration: 0.3,
            ease: 'power2.out',
            clearProps: 'transform'
          }
        )
      }
    }

    // 描边入场
    const strokeEl = strokePathRef.current
    if (strokeEl) {
      if (!cfg.stroke) {
        gsap.killTweensOf(strokeEl)
        setActiveStrokeD('')
        gsap.set(strokeEl, { opacity: 0, strokeDasharray: 'none', strokeDashoffset: 0 })
      } else {
        setActiveStrokeD(cfg.stroke)
        setActiveStrokeWidth(cfg.strokeWidth ?? 2)
        strokeEl.setAttribute('d', cfg.stroke)
        if (!shouldAnimate) {
          gsap.killTweensOf(strokeEl)
          gsap.set(strokeEl, { opacity: 1, strokeDasharray: 'none', strokeDashoffset: 0 })
        } else if (stateChanged) {
          gsap.killTweensOf(strokeEl)
          let totalLen = 36
          try {
            const measured = strokeEl.getTotalLength()
            if (Number.isFinite(measured) && measured > 0) totalLen = measured
          } catch {
            totalLen = 36
          }
          gsap.fromTo(
            strokeEl,
            { strokeDasharray: totalLen, strokeDashoffset: totalLen, opacity: 1 },
            {
              strokeDashoffset: 0,
              duration: cfg.strokeDur ?? 0.26,
              ease: 'power2.out',
              onComplete: () => {
                if (strokePathRef.current) {
                  gsap.set(strokePathRef.current, { strokeDasharray: 'none', strokeDashoffset: 0 })
                }
              }
            }
          )
        }
      }
    }

    // 等待回答气泡圆点呼吸
    const isQuestion = key === 'question'
    setIsQuestionState(isQuestion)
    if (!isQuestion || reduced || !qDot1Ref.current || !qDot2Ref.current) {
      qDot1TweenRef.current?.kill()
      qDot1TweenRef.current = null
      qDot2TweenRef.current?.kill()
      qDot2TweenRef.current = null
      const dots = [qDot1Ref.current, qDot2Ref.current].filter(
        (el): el is SVGCircleElement => Boolean(el)
      )
      if (dots.length) {
        gsap.killTweensOf(dots)
        gsap.set(dots, { opacity: 0.92, clearProps: 'transform' })
      }
    } else {
      if (!qDot1TweenRef.current) {
        qDot1TweenRef.current = gsap.fromTo(
          qDot1Ref.current,
          { opacity: 0.36, scale: 0.86, transformOrigin: '50% 50%' },
          { opacity: 1, scale: 1.08, duration: 0.65, repeat: -1, yoyo: true, ease: 'sine.inOut' }
        )
      }
      if (!qDot2TweenRef.current) {
        qDot2TweenRef.current = gsap.fromTo(
          qDot2Ref.current,
          { opacity: 1, scale: 1.08, transformOrigin: '50% 50%' },
          { opacity: 0.36, scale: 0.86, duration: 0.65, repeat: -1, yoyo: true, ease: 'sine.inOut' }
        )
      }
    }

    // 外环 DrawSVG
    gsap.to(arc, {
      drawSVG: targetArc,
      duration: !shouldAnimate ? 0.001 : hasDeterminateProgress ? 0.45 : 0.42,
      ease: 'power3.out'
    })

    const shouldSpin = cfg.spin && !hasDeterminateProgress && !reduced
    if (shouldSpin) {
      if (!spinTweenRef.current) {
        spinTweenRef.current = gsap.to(arc, {
          rotation: 360,
          transformOrigin: '50% 50%',
          duration: 1.25,
          repeat: -1,
          ease: 'none'
        })
      }
    } else {
      spinTweenRef.current?.kill()
      spinTweenRef.current = null
      gsap.set(arc, { rotation: 0, clearProps: 'transform' })
    }
  }, [kind, error, progress, reduced])

  useEffect(() => {
    return () => {
      spinTweenRef.current?.kill()
      spinTweenRef.current = null
      qDot1TweenRef.current?.kill()
      qDot1TweenRef.current = null
      qDot2TweenRef.current?.kill()
      qDot2TweenRef.current = null
      if (corePathRef.current) gsap.killTweensOf(corePathRef.current)
      if (strokePathRef.current) gsap.killTweensOf(strokePathRef.current)
      if (arcPathRef.current) gsap.killTweensOf(arcPathRef.current)
      if (qDot1Ref.current) gsap.killTweensOf(qDot1Ref.current)
      if (qDot2Ref.current) gsap.killTweensOf(qDot2Ref.current)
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
      />
      <path ref={corePathRef} d="M12 8.5 A3.5 3.5 0 1 1 11.99 8.5 Z" fill="currentColor" />
      <path
        ref={strokePathRef}
        className="glyph-stroke"
        d={activeStrokeD || undefined}
        fill="none"
        stroke="currentColor"
        strokeWidth={activeStrokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <g className="glyph-question-dots" style={{ display: isQuestionState ? undefined : 'none' }}>
        <circle ref={qDot1Ref} cx="10" cy="11.5" r="1.15" fill="currentColor" />
        <circle ref={qDot2Ref} cx="14" cy="11.5" r="1.15" fill="currentColor" />
      </g>
    </svg>
  )
}
