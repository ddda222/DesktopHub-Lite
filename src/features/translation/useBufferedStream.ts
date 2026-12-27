/**
 * AI 快问流式输出稳速帧缓冲 Hook：
 * - 将不均匀到达的 chunk（或一次性完整回答）缓冲后按匀速放出；
 * - CJK 友好按 Unicode 码点切分，后置标点随前字一起吐出；
 * - 生成结束后约 finishDurationMs（默认 260ms）内平缓吐完，吐完瞬间立刻停止 rAF（零静息功耗）；
 * - reducedMotion 下零 rAF 直接展示全文。
 */
import { useEffect, useRef, useState } from 'react'

export interface BufferedStreamOptions {
  /** 是否仍处于网络生成流中（结束时按 finishDurationMs 平缓吐完） */
  streaming?: boolean
  /** 结束后平缓吐完剩余内容的时长（毫秒，默认 260） */
  finishDurationMs?: number
  /** 启用减弱动效时零 rAF 直出 */
  reducedMotion?: boolean
  /** 是否对该内容启用缓冲播放（历史旧回答传 false 绝不重播） */
  enabled?: boolean
}

export interface BufferedStreamResult {
  displayedText: string
  isDraining: boolean
  progress: number
}

const TRAILING_PUNCT_RE = /^[，。！？；：、,.!?;:）)】\]"'”’]/

/** 计算下次流式吐出后的安全游标索引（不把后置标点单独拆成一帧）。 */
export function advanceStreamCursor(
  chars: readonly string[],
  currentCursor: number,
  stepChars: number
): number {
  let next = Math.min(chars.length, Math.max(currentCursor, currentCursor + Math.max(1, stepChars)))
  while (next < chars.length && TRAILING_PUNCT_RE.test(chars[next]!)) {
    next += 1
  }
  return next
}

export function useBufferedStream(
  sourceText: string,
  options: BufferedStreamOptions = {}
): BufferedStreamResult {
  const {
    streaming = false,
    finishDurationMs = 260,
    reducedMotion = false,
    enabled = true
  } = options

  const shouldBypass = !enabled || reducedMotion || !sourceText
  const [displayedText, setDisplayedText] = useState<string>(() =>
    shouldBypass ? sourceText : ''
  )
  const [isDraining, setIsDraining] = useState<boolean>(() => !shouldBypass && sourceText.length > 0)

  const cursorRef = useRef(shouldBypass ? Array.from(sourceText).length : 0)
  const sourceCharsRef = useRef<string[]>(Array.from(sourceText))
  const rafRef = useRef(0)
  const lastFrameMsRef = useRef(0)
  const drainStartMsRef = useRef(0)
  const drainStartCursorRef = useRef(0)
  const prevStreamingRef = useRef(streaming)
  const prevSourceRef = useRef(sourceText)

  useEffect(() => {
    const cancel = () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = 0
      }
    }

    if (shouldBypass) {
      cancel()
      sourceCharsRef.current = Array.from(sourceText)
      cursorRef.current = sourceCharsRef.current.length
      setDisplayedText(sourceText)
      setIsDraining(false)
      return cancel
    }

    const nextChars = Array.from(sourceText)
    const isReset =
      !sourceText.startsWith(prevSourceRef.current.slice(0, Math.min(8, prevSourceRef.current.length))) ||
      nextChars.length < cursorRef.current
    if (isReset) {
      cursorRef.current = 0
      drainStartMsRef.current = 0
    }
    prevSourceRef.current = sourceText
    sourceCharsRef.current = nextChars

    // 若刚退出流式或本就是一次性到达的整段回答，记录 260ms 平缓吐完起点
    if ((!streaming && prevStreamingRef.current) || (!streaming && drainStartMsRef.current === 0)) {
      drainStartMsRef.current = performance.now()
      drainStartCursorRef.current = cursorRef.current
    }
    prevStreamingRef.current = streaming

    if (cursorRef.current >= nextChars.length) {
      cancel()
      setDisplayedText(sourceText)
      setIsDraining(false)
      return cancel
    }

    setIsDraining(true)
    lastFrameMsRef.current = performance.now()

    const tick = (now: number) => {
      rafRef.current = 0
      const chars = sourceCharsRef.current
      const total = chars.length
      if (cursorRef.current >= total) {
        setDisplayedText(chars.join(''))
        setIsDraining(false)
        return
      }

      const dt = Math.min(0.05, Math.max(0.008, (now - lastFrameMsRef.current) / 1000))
      lastFrameMsRef.current = now

      let nextCursor: number
      if (!streaming && drainStartMsRef.current > 0) {
        const elapsed = now - drainStartMsRef.current
        const frac = Math.min(1, elapsed / Math.max(60, finishDurationMs))
        const target = Math.ceil(
          drainStartCursorRef.current + (total - drainStartCursorRef.current) * (1 - (1 - frac) ** 2)
        )
        nextCursor = advanceStreamCursor(chars, cursorRef.current, Math.max(1, target - cursorRef.current))
      } else {
        // 积压越多越平缓加速，避免骤停骤跳
        const backlog = total - cursorRef.current
        const charsPerSec = Math.max(26, Math.min(180, 28 + backlog * 1.9))
        nextCursor = advanceStreamCursor(chars, cursorRef.current, Math.ceil(charsPerSec * dt))
      }

      cursorRef.current = Math.min(total, nextCursor)
      setDisplayedText(chars.slice(0, cursorRef.current).join(''))

      if (cursorRef.current >= total) {
        setIsDraining(false)
        return
      }
      rafRef.current = requestAnimationFrame(tick)
    }

    if (!rafRef.current) {
      rafRef.current = requestAnimationFrame(tick)
    }
    return cancel
  }, [sourceText, streaming, finishDurationMs, shouldBypass])

  const totalLen = Math.max(1, sourceCharsRef.current.length)
  const progress = shouldBypass ? 1 : Math.min(1, cursorRef.current / totalLen)
  return { displayedText, isDraining, progress }
}

export default useBufferedStream
