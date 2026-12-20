import { useEffect, useRef, useState, type ButtonHTMLAttributes } from 'react'
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import { LiquidSurface } from '@/components/liquid-glass'
import { attachGsapPress, gsap } from '@/lib/gsapMotion'
import { INSTANT_TRANSITION, type GsapPose } from '@/lib/motionPresets'
import { invokeHost } from '@/lib/desktop/desktop'
import { useActiveMotionPreset, useHubStore } from '@/store'
import { providerName, type MailNotice } from './mail'
import './mail.css'

const COPY_D =
  'M9 9 H21 V21 H9 Z M5 15 H4 C2.9 15 2 14.1 2 13 V4 C2 2.9 2.9 2 4 2 H13 C14.1 2 15 2.9 15 4 V5'
const CHECK_D = 'M5 13 L10 18 L20 7'

export interface MailNoticesProps {
  notices: MailNotice[]
  onError?: (message: string) => void
}

interface MailPressButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  pressPose?: GsapPose
}

function MailPressButton({ pressPose, children, ...rest }: MailPressButtonProps) {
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

export function MailNotices({ notices, onError }: MailNoticesProps) {
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const motionPreset = useActiveMotionPreset()

  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<{ id: string; index?: number } | null>(null)
  const prevCopiedRef = useRef<{ id: string; index?: number } | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const prev = prevCopiedRef.current
    prevCopiedRef.current = copied

    const id = copied?.id ?? prev?.id
    if (id && listRef.current) {
      const escapedId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(id) : id.replace(/["\\]/g, '\\$&')
      const pathEl = listRef.current.querySelector<SVGPathElement>(`[data-code-glyph="${escapedId}"]`)
      if (pathEl) {
        const isNowCopied = copied?.id === id && copied.index === undefined
        gsap.to(pathEl, {
          morphSVG: isNowCopied ? CHECK_D : COPY_D,
          duration: reducedMotion ? 0.001 : 0.28,
          ease: 'back.out(1.6)'
        })
      }
    }

    if (!copied) return
    const timer = setTimeout(() => {
      setCopied(null)
    }, 2200)
    return () => clearTimeout(timer)
  }, [copied, reducedMotion])

  function isCopied(id: string, index?: number): boolean {
    return copied?.id === id && copied.index === index
  }

  async function act(
    id: string,
    action: 'copy-code' | 'copy-link' | 'open-link' | 'dismiss',
    index?: number
  ): Promise<void> {
    if (busy) return
    const copying = action === 'copy-code' || action === 'copy-link'
    setBusy(true)
    try {
      if (copying) setCopied(null)
      await invokeHost('mail_action', { id, action, index })
      if (copying) setCopied({ id, index })
    } catch (error) {
      onError?.(String(error))
    } finally {
      setBusy(false)
    }
  }

  const buttonTap = busy || reducedMotion ? undefined : motionPreset.buttonTap
  const actionBtnBase =
    'lg-glass-chip inline-flex items-center justify-center gap-1 min-h-7 px-2 py-1 text-sm rounded-chip transition-[background-color,border-color,color] duration-[var(--dur-fast)] disabled:opacity-50 disabled:cursor-wait disabled:pointer-events-none'

  return (
    <section className="mail-panel min-w-0 text-ink" aria-label="最近邮件" aria-busy={busy}>
      <LiquidSurface flat variant="card" className="mail-heading flex items-center justify-between gap-2 rounded-tile px-2.5 py-1.5 mb-1.5">
        <h2 className="m-0 text-[13px] font-semibold">最近邮件</h2>
        <span className="lg-glass-chip rounded-full px-2 py-0.5 text-[11px] text-ink-2 tabular-nums">{notices.length} 封</span>
      </LiquidSurface>
      <div ref={listRef} className="mail-list scroll-y max-h-[340px] overflow-y-auto pr-1 pb-1">
        {notices.length === 0 ? (
          <div className="mail-empty flex flex-col items-center justify-center gap-1.5 py-8 text-ink-2">
            <Icon name="mail" size={20} className="opacity-70" />
            <span className="text-xs">暂无邮件</span>
          </div>
        ) : (
        <GsapPresence
          group
          tag="div"
          className="flex flex-col gap-1.5"
          initial={reducedMotion ? false : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reducedMotion ? { opacity: 0 } : { opacity: 0, x: 12, scale: 0.97 }}
          transition={reducedMotion ? INSTANT_TRANSITION : motionPreset.popTransition}
        >
          {notices.map((item) => {
            const codeCopied = isCopied(item.id)
            return (
              <article
                key={item.id}
                className="mail-item lg-glass-card grid min-w-0 gap-1 rounded-tile px-2.5 py-2 [overflow-wrap:anywhere]"
              >
                <header className="mail-row-top flex items-center justify-between gap-2">
                  <div className="mail-title-group inline-flex items-center gap-1 min-w-0 flex-1">
                    <Icon name="mail" size={14} className="mail-row-icon flex-none text-ink-2" />
                    <h3
                      className="m-0 text-[13px] leading-[1.35] font-semibold text-ink truncate select-text"
                      title={item.subject || '无主题邮件'}
                    >
                      {item.subject || '无主题邮件'}
                    </h3>
                  </div>
                  <div className="mail-row-right inline-flex items-center gap-1 flex-none">
                    <span className="mail-provider-tag lg-glass-chip font-sans font-medium text-[11px] text-ink-2 px-1.5 py-px rounded-chip whitespace-nowrap">
                      {providerName[item.provider]}
                    </span>
                    <button
                      className="dismiss inline-flex items-center justify-center flex-none min-h-7 min-w-7 px-1.5 text-[11px] text-ink-2 bg-transparent border border-transparent rounded-chip transition-[background-color,border-color,color] duration-[var(--dur-fast)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong hover:enabled:text-ink disabled:opacity-50 disabled:cursor-wait disabled:pointer-events-none"
                      type="button"
                      disabled={busy}
                      aria-label={`移除提醒：${item.subject || '无主题邮件'}`}
                      onClick={() => void act(item.id, 'dismiss')}
                    >
                      移除
                    </button>
                  </div>
                </header>
                <p className="mail-meta m-0 line-clamp-2 text-sm leading-[1.45] text-ink-2 select-text">
                  <span>{item.sender || '未知发件人'}</span>
                  {item.address && (
                    <>
                      <span className="ml-1" aria-hidden="true">
                        ·
                      </span>
                      <span className="ml-1">{item.address}</span>
                    </>
                  )}
                </p>
                {item.code && (
                  <MailPressButton
                    pressPose={buttonTap}
                    className={`code justify-self-start inline-flex items-center justify-center gap-2 min-h-8 px-2 py-1 text-sm font-medium rounded-chip border transition-[background-color,border-color,color] duration-[var(--dur-fast)] disabled:opacity-50 disabled:cursor-wait disabled:pointer-events-none ${
                      codeCopied
                        ? 'copied lg-glass-selected text-ink'
                        : 'lg-glass-chip text-ink-2 hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong hover:enabled:text-ink'
                    }`}
                    type="button"
                    disabled={busy}
                    onClick={() => void act(item.id, 'copy-code')}
                  >
                    <strong className="font-mono text-[15px] leading-[1.2] font-semibold tracking-[0.08em] tabular-nums">
                      {item.code}
                    </strong>
                    <svg
                      viewBox="0 0 24 24"
                      width="14"
                      height="14"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path data-code-glyph={item.id} d={COPY_D} />
                    </svg>
                    {codeCopied ? '已复制' : '复制验证码'}
                  </MailPressButton>
                )}
                {item.links.map((link, index) => {
                  const linkCopied = isCopied(item.id, index)
                  return (
                    <div
                      key={index}
                      className={`mail-link flex flex-wrap items-center gap-2 pt-1 ${
                        index > 0 ? 'border-t border-line' : ''
                      }`}
                    >
                      <div className="link-target flex-[1_1_10em] min-w-0 text-[13px] select-text">
                        <strong className="font-medium">{link.label}</strong>
                        <small className="block text-[11px] text-ink-2 tabular-nums">{link.domain}</small>
                      </div>
                      <div className="link-actions flex items-center gap-1">
                        <button
                          type="button"
                          className={`${actionBtnBase} ${
                            linkCopied
                              ? 'copied lg-glass-selected text-ink'
                              : 'text-ink-2 hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong hover:enabled:text-ink'
                          }`}
                          disabled={busy}
                          aria-label={`复制链接：${link.label}，${link.domain}`}
                          onClick={() => void act(item.id, 'copy-link', index)}
                        >
                          {linkCopied ? '已复制' : '复制链接'}
                        </button>
                        <button
                          type="button"
                          className={`${actionBtnBase} text-ink-2 hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong hover:enabled:text-ink`}
                          disabled={busy}
                          aria-label={`打开网页：${link.label}，${link.domain}`}
                          onClick={() => void act(item.id, 'open-link', index)}
                        >
                          打开网页
                          <Icon name="external" size={12} />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </article>
            )
          })}
        </GsapPresence>
        )}
      </div>
      <span className="sr-only" role="status">
        {copied ? (copied.index === undefined ? '验证码已复制' : '链接已复制') : ''}
      </span>
    </section>
  )
}

export default MailNotices
