import { useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes } from 'react'
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import { LiquidSurface } from '@/components/liquid-glass'
import { attachGsapPress } from '@/lib/gsapMotion'
import { INSTANT_TRANSITION, type GsapPose } from '@/lib/motionPresets'
import {
  clearOcrResult,
  closeOcrPanel,
  copyOcrText,
  sendOcrToTranslation,
  startScreenOcr,
  useActiveMotionPreset,
  useHubStore
} from '@/store'
import './ocr.css'

interface OcrPressButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  pressPose?: GsapPose
}

function OcrPressButton({ pressPose, children, ...rest }: OcrPressButtonProps) {
  const ref = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || !pressPose) return
    return attachGsapPress(el, pressPose)
  }, [pressPose])
  return (
    <button ref={ref} {...rest}>
      {children}
    </button>
  )
}

export function OcrResultPanel() {
  const ocr = useHubStore((s) => s.ocr)
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const motionPreset = useActiveMotionPreset()

  const [draftText, setDraftText] = useState(ocr.text)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    setDraftText((prev) => (prev !== ocr.text ? ocr.text : prev))
    setCopied(false)
    clearTimeout(copyTimerRef.current)
  }, [ocr.text, ocr.status])

  useEffect(() => {
    return () => {
      clearTimeout(copyTimerRef.current)
    }
  }, [])

  function handleDraftChange(val: string): void {
    setDraftText(val)
    // 实时回写校对修改到 store，切去翻译/剪贴板后再切回来不会丢失编辑内容。
    useHubStore.setState((prev) =>
      prev.ocr.status === 'done' && prev.ocr.text !== val
        ? { ocr: { ...prev.ocr, text: val } }
        : prev
    )
  }

  const sourceLabel = ocr.source === 'clipboard' ? '剪贴板图片' : '屏幕截图'
  const liveLines = useMemo(
    () => draftText.split(/\r?\n/).filter((line) => line.trim().length > 0).length,
    [draftText]
  )
  const liveChars = useMemo(() => [...draftText].length, [draftText])

  async function handleCopy(): Promise<void> {
    if (!draftText.trim()) return
    const ok = await copyOcrText(draftText)
    if (!ok) return
    setCopied(true)
    clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => {
      setCopied(false)
    }, 2000)
  }

  function handleTranslate(): void {
    if (!draftText.trim()) return
    sendOcrToTranslation(draftText)
  }

  const hasText = Boolean(draftText.trim())
  const buttonTap = reducedMotion ? undefined : motionPreset.buttonTap

  const ocrBtnBase =
    'ocr-btn lg-glass-chip inline-flex items-center gap-1 min-h-8 px-3 rounded-tile text-ink text-[13px] font-medium touch-manipulation transition-[transform,background-color,border-color,color] duration-[var(--dur-fast)] hover:enabled:bg-white/80 hover:enabled:border-line-strong active:enabled:scale-[0.965] active:enabled:duration-[70ms] disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 motion-reduce:transition-none motion-reduce:transform-none'
  const ocrBtnPrimary =
    'ocr-btn ocr-btn-primary inline-flex items-center gap-1 min-h-8 px-3 rounded-tile border border-accent bg-accent text-accent-text text-[13px] font-semibold touch-manipulation transition-[transform,opacity,background-color,border-color,color] duration-[var(--dur-fast)] hover:enabled:opacity-90 active:enabled:scale-[0.965] active:enabled:duration-[70ms] disabled:opacity-55 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 motion-reduce:transition-none motion-reduce:transform-none'

  return (
    <section
      className="ocr-panel flex flex-col gap-2 pb-1 text-ink motion-reduce:transition-none motion-reduce:transform-none"
      aria-labelledby="ocr-panel-title"
    >
      <LiquidSurface variant="card" className="ocr-head flex items-center justify-between gap-2 rounded-tile px-2.5 py-1.5">
        <div className="ocr-title-row flex items-center flex-wrap gap-1 min-w-0">
          <Icon name="scan-text" size={15} />
          <h3 id="ocr-panel-title" className="m-0 text-[13px] font-semibold">
            截图识字
          </h3>
          <span className="ocr-meta-stats text-[11px] text-ink-3 tabular-nums">
            {sourceLabel}
            {ocr.status === 'done' && (
              <>
                {' '}
                · {liveLines} 行 · {liveChars} 字
                {ocr.language ? ` · ${ocr.language}` : ''}
                {ocr.elapsedMs ? ` · ${ocr.elapsedMs} ms` : ''}
              </>
            )}
          </span>
        </div>
        <button
          className="ocr-close-btn grid place-items-center w-7 h-7 flex-none rounded-tile border border-transparent text-ink-2 touch-manipulation transition-[transform,background-color,border-color,color] duration-[var(--dur-fast)] hover:bg-[var(--hover)] hover:border-line hover:text-ink active:scale-[0.965] active:duration-[70ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 motion-reduce:transition-none motion-reduce:transform-none"
          type="button"
          title="暂时返回原页面（保留结果可回看）"
          aria-label="暂时收起识字结果"
          onClick={() => closeOcrPanel(false)}
        >
          <Icon name="close" size={14} />
        </button>
      </LiquidSurface>

      <GsapPresence
        mode="out-in"
        presentKey={ocr.status}
        initial={reducedMotion ? false : { opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
        transition={reducedMotion ? INSTANT_TRANSITION : motionPreset.popTransition}
      >
        {ocr.status === 'loading' ? (
          <div
            key="ocr-loading"
            className="ocr-state-box lg-glass-card px-3 py-4 rounded-card text-[13px] text-ink-2"
            role="status"
          >
            <p className="m-0 leading-[1.6] [overflow-wrap:anywhere]">正在本地离线识别文字，请稍候…</p>
          </div>
        ) : ocr.status === 'error' ? (
          <div
            key="ocr-error"
            className="ocr-state-box is-error lg-glass-card px-3 py-4 rounded-card text-[13px] text-ink-2"
            role="alert"
          >
            <p className="m-0 mb-3 leading-[1.6] [overflow-wrap:anywhere] text-danger">
              {ocr.error || '未能识别出文字'}
            </p>
            <div className="ocr-actions flex flex-wrap items-center gap-2">
              <button
                className={ocrBtnPrimary}
                type="button"
                onClick={() => void startScreenOcr()}
              >
                重新截图
              </button>
            </div>
          </div>
        ) : ocr.status === 'done' ? (
          <div key="ocr-done" className="flex flex-col gap-2">
            <textarea
              value={draftText}
              onChange={(e) => handleDraftChange(e.target.value)}
              className="ocr-textarea lg-glass-card w-full min-h-[148px] max-h-[260px] resize-y px-3 py-2 rounded-card text-ink font-sans text-[13px] leading-[1.65] overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] select-text focus-visible:outline-none focus-visible:border-accent focus-visible:shadow-[0_0_0_2px_var(--accent-weak)]"
              rows={7}
              spellCheck={false}
              aria-label="识别出的文字内容"
              placeholder="识别结果将显示在这里，可编辑或局部选中复制"
            />
            <div className="ocr-actions flex flex-wrap items-center gap-2">
              <OcrPressButton
                pressPose={!hasText ? undefined : buttonTap}
                className={ocrBtnPrimary}
                type="button"
                disabled={!hasText}
                onClick={() => void handleCopy()}
              >
                <Icon name={copied ? 'check' : 'copy'} size={14} />
                {copied ? '已复制' : '复制全文'}
              </OcrPressButton>
              <OcrPressButton
                pressPose={!hasText ? undefined : buttonTap}
                className={ocrBtnBase}
                type="button"
                disabled={!hasText}
                onClick={handleTranslate}
              >
                <Icon name="translate" size={14} />
                送去翻译
              </OcrPressButton>
              <OcrPressButton
                pressPose={buttonTap}
                className={ocrBtnBase}
                type="button"
                onClick={() => void startScreenOcr()}
              >
                <Icon name="scan-text" size={14} />
                重新截图
              </OcrPressButton>
              <OcrPressButton
                pressPose={buttonTap}
                className={ocrBtnBase}
                type="button"
                title="清空当前识字结果并返回"
                onClick={() => clearOcrResult()}
              >
                清空
              </OcrPressButton>
            </div>
          </div>
        ) : null}
      </GsapPresence>
    </section>
  )
}

export default OcrResultPanel
