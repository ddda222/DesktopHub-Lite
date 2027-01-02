/**
 * 剪贴板改版预览：ClipPreviewLayout（分栏 / 覆盖两种打开方式）与 ClipPreviewPanel（按内容类型区分长相）。
 * 外壳与开合动效来自 src/components/quiet（QuietPreviewLayout / QuietPreviewSheet），
 * 各类型内容按原型 b-split-preview 的 preview() 逐项复刻。DOM 契约见 ./types.ts 顶部注释。
 */
import './clip-preview.css'
import { memo, useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Icon } from '@/components/Icon'
import { QuietPreviewLayout } from '@/components/quiet/QuietPreviewLayout'
import {
  QuietField,
  QuietFields,
  QuietIconButton,
  QuietPill,
  QuietPillRow,
  QuietPreviewSheet,
} from '@/components/quiet/QuietPreviewSheet'
import { relativeTime } from '@/lib/format'
import {
  displayUrl,
  formatOtpCode,
  formatOtpRemaining,
  snippetMonogram,
  stableHueIndex,
  toOpenableUrl,
  type ClipColorInfo,
  type ClipView,
} from './clipModel'
import type { ClipPreviewActions, ClipPreviewLayoutProps, ClipPreviewPanelProps, PreviewSubject } from './types'

/* ------------------------------------------------------------------ */
/* Layout                                                              */
/* ------------------------------------------------------------------ */

export function ClipPreviewLayout({ mode, open, reducedMotion, list, preview, className }: ClipPreviewLayoutProps) {
  return (
    <QuietPreviewLayout
      mode={mode}
      open={open}
      reducedMotion={reducedMotion}
      list={list}
      preview={preview}
      splitBehavior={mode === 'split' ? 'drawer' : undefined}
      className={['clip-pv-layout', className].filter(Boolean).join(' ')}
      dataAttrs={{ 'data-dhl-part': 'clip-preview-layout' }}
    />
  )
}

/* ------------------------------------------------------------------ */
/* Panel                                                               */
/* ------------------------------------------------------------------ */

const KIND_TITLE: Record<ClipView['kind'], string> = {
  color: '色值',
  otp: '验证码',
  link: '链接',
  path: '文件',
  image: '截图',
  error: '报错',
  json: 'JSON',
  code: '代码',
  text: '文本',
}

function subjectKind(subject: PreviewSubject): string {
  if (subject.type === 'clip') return subject.view.kind
  return subject.type
}

function subjectTitle(subject: PreviewSubject): string {
  if (subject.type === 'snippet') return '短语'
  if (subject.type === 'account') return '账号'
  const view = subject.view
  if (view.kind === 'path') return view.isFile ? '文件' : '路径'
  return KIND_TITLE[view.kind]
}

interface Feedback {
  subjectId: string
  key: string
  ok: boolean
}

/** 面板内复制反馈：按钮短暂换对勾 + 底栏左侧 aria-live 小字。 */
interface CopyApi {
  /** 当前 subject 下刚复制成功的按钮 key */
  copiedKey: string | null
  run: (key: string, op: () => Promise<boolean>) => void
}

export const ClipPreviewPanel = memo(function ClipPreviewPanel({ subject, mode, primaryLabel, actions, onClose, now }: ClipPreviewPanelProps) {
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const timerRef = useRef<number | null>(null)
  const aliveRef = useRef(true)
  const subjectIdRef = useRef<string | null>(subject?.id ?? null)
  subjectIdRef.current = subject?.id ?? null

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const run = useCallback((key: string, op: () => Promise<boolean>) => {
    const forId = subjectIdRef.current
    if (forId === null) return
    void (async () => {
      let ok = false
      try {
        ok = await op()
      } catch {
        ok = false
      }
      if (!aliveRef.current || subjectIdRef.current !== forId) return
      setFeedback({ subjectId: forId, key, ok })
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        if (aliveRef.current) setFeedback(null)
      }, 1200)
    })()
  }, [])

  if (!subject) return null

  const live = feedback && feedback.subjectId === subject.id ? feedback : null
  const copy: CopyApi = { copiedKey: live?.ok ? live.key : null, run }
  const status = live ? (live.ok ? '已复制' : '复制失败') : null

  let footMeta: ReactNode = null
  let primary: { label: string; onClick: () => void }
  if (subject.type === 'account') {
    footMeta = subject.snippet.account || null
    // 底栏主按钮与 Enter 行为一致：作用于账号字段（复制密码留在密码字段行尾的按钮上）
    primary = { label: `${primaryLabel}账号`, onClick: actions.activate }
  } else {
    footMeta = subject.type === 'clip' ? relativeTime(subject.copiedAt) : '常用短语'
    primary = { label: primaryLabel, onClick: actions.activate }
  }

  return (
    <QuietPreviewSheet
      mode={mode}
      title={`${subjectTitle(subject)}预览`}
      onClose={onClose}
      contentKey={subject.id}
      footMeta={footMeta}
      primary={primary}
      status={status}
      dataAttrs={{
        'data-dhl-part': 'clip-preview',
        'data-preview-id': subject.id,
        'data-preview-kind': subjectKind(subject),
      }}
    >
      <PreviewBody subject={subject} actions={actions} copy={copy} now={now} />
    </QuietPreviewSheet>
  )
})

/* ------------------------------------------------------------------ */
/* 内容分派                                                            */
/* ------------------------------------------------------------------ */

interface BodyProps {
  subject: PreviewSubject
  actions: ClipPreviewActions
  copy: CopyApi
  now?: number
}

function PreviewBody({ subject, actions, copy, now }: BodyProps) {
  if (subject.type === 'snippet') {
    const { snippet } = subject
    return (
      <>
        {snippet.title ? <div className="clip-pv-ph-title">{snippet.title}</div> : null}
        <p className="quiet-pv-text">{snippet.content}</p>
      </>
    )
  }
  if (subject.type === 'account') {
    return <AccountPreview key={subject.id} subject={subject} actions={actions} copy={copy} />
  }

  const { view, id } = subject
  switch (view.kind) {
    case 'color':
      return <ColorPreview color={view.color} actions={actions} copy={copy} />
    case 'otp':
      return <OtpPreview view={view} actions={actions} copy={copy} now={now} />
    case 'link':
      return <LinkPreview view={view} actions={actions} copy={copy} />
    case 'path':
      return <PathPreview view={view} actions={actions} copy={copy} />
    case 'image':
      return <ImagePreview view={view} onOpen={() => actions.openImage(id)} />
    case 'error':
      return <ErrorPreview raw={view.raw} />
    case 'json':
    case 'code':
      return (
        <>
          <pre className="quiet-pv-mono">{view.raw}</pre>
          <div className="quiet-pv-meta">{charCount(view.raw)} 个字符</div>
        </>
      )
    case 'text':
      return (
        <>
          <p className="quiet-pv-text">{view.raw}</p>
          <div className="quiet-pv-meta">{charCount(view.raw)} 字</div>
        </>
      )
  }
}

function charCount(text: string): number {
  return Array.from(text).length
}

/* ------------------------------------------------------------------ */
/* 小部件                                                              */
/* ------------------------------------------------------------------ */

function CopyIconButton({
  copy,
  copyKey,
  label,
  onCopy,
}: {
  copy: CopyApi
  copyKey: string
  label: string
  onCopy: () => Promise<boolean>
}) {
  return (
    <QuietIconButton
      icon="copy"
      label={label}
      done={copy.copiedKey === copyKey}
      onClick={() => copy.run(copyKey, onCopy)}
    />
  )
}

function CopyPill({
  copy,
  copyKey,
  label,
  onCopy,
}: {
  copy: CopyApi
  copyKey: string
  label: string
  onCopy: () => Promise<boolean>
}) {
  return (
    <QuietPill icon="copy" done={copy.copiedKey === copyKey} onClick={() => copy.run(copyKey, onCopy)}>
      {label}
    </QuietPill>
  )
}

/** 原型 .mono.lg：40×40 圆角 12 的站点 / 账号首字母徽标，底色取主题分类色 --chart-N */
function Monogram({ letter, hueIndex }: { letter: string; hueIndex: number }) {
  return (
    <span
      className="clip-pv-mono"
      style={{ '--clip-pv-hue': `var(--chart-${hueIndex})` } as CSSProperties}
      aria-hidden="true"
    >
      {letter}
    </span>
  )
}

/* ------------------------------------------------------------------ */
/* color                                                               */
/* ------------------------------------------------------------------ */

type Rgb = [number, number, number]

function srgbToLinear(c: number): number {
  const v = c / 255
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
}

function linearToSrgb(v: number): number {
  const c = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055
  return Math.round(Math.min(1, Math.max(0, c)) * 255)
}

function toOklab([r8, g8, b8]: Rgb): Rgb {
  const r = srgbToLinear(r8)
  const g = srgbToLinear(g8)
  const b = srgbToLinear(b8)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

function fromOklab([L, A, B]: Rgb): Rgb {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3
  return [
    linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ]
}

/** 等价于 CSS color-mix(in oklab, 色, white|black p%) */
function mixOklab(rgb: Rgb, toward: 'white' | 'black', p: number): Rgb {
  const [L, A, B] = toOklab(rgb)
  const target = toward === 'white' ? 1 : 0
  return fromOklab([L * (1 - p) + target * p, A * (1 - p), B * (1 - p)])
}

function rgbHex(rgb: Rgb): string {
  return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase()
}

function relLuminance([r, g, b]: Rgb): number {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b)
}

/** 原型 6 档色阶：white 72% / 48% / 24%、原色、black 22% / 44% */
const TINT_STEPS: Array<['white' | 'black', number] | null> = [
  ['white', 0.72],
  ['white', 0.48],
  ['white', 0.24],
  null,
  ['black', 0.22],
  ['black', 0.44],
]

function ColorPreview({ color, actions, copy }: { color: ClipColorInfo; actions: ClipPreviewActions; copy: CopyApi }) {
  const rgb = color.rgb
  const hexUpper = color.hex.toUpperCase()
  const tints = TINT_STEPS.map((step) => (step ? rgbHex(mixOklab(rgb, step[0], step[1])) : hexUpper))
  // 色卡上的 HEX 字色由色值自身推导：亮色取同色相深色，暗色取同色相浅色（原型 #44bc60 上为深绿）
  const ink = relLuminance(rgb) > 0.18 ? rgbHex(mixOklab(rgb, 'black', 0.78)) : rgbHex(mixOklab(rgb, 'white', 0.86))
  const rows: Array<{ key: string; label: string; value: string }> = [
    { key: 'hex', label: 'HEX', value: hexUpper },
    { key: 'rgb', label: 'RGB', value: color.rgbText },
    { key: 'hsl', label: 'HSL', value: `${color.hsl[0]}° ${color.hsl[1]}% ${color.hsl[2]}%` },
  ]
  return (
    <>
      <div
        className="clip-pv-cc"
        style={{ '--clip-pv-c': color.css } as CSSProperties}
        role="img"
        aria-label={`色块 ${hexUpper}`}
      >
        <span className="clip-pv-cc-hex" style={{ color: ink }}>
          {hexUpper}
        </span>
      </div>
      <div className="clip-pv-tints">
        {tints.map((hex, i) => (
          <button
            key={`${i}-${hex}`}
            type="button"
            className="clip-pv-tint"
            style={{ background: hex }}
            title={hex}
            aria-label={`复制 ${hex}`}
            onClick={() => copy.run(`tint-${i}`, () => actions.copyText(hex))}
          />
        ))}
      </div>
      <QuietFields>
        {rows.map((row) => (
          <QuietField
            key={row.key}
            label={row.label}
            value={row.value}
            variant="num"
            actions={
              <CopyIconButton
                copy={copy}
                copyKey={row.key}
                label={`复制 ${row.label}`}
                onCopy={() => actions.copyText(row.value)}
              />
            }
          />
        ))}
      </QuietFields>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* otp                                                                 */
/* ------------------------------------------------------------------ */

type ViewOf<K extends ClipView['kind']> = Extract<ClipView, { kind: K }>

function OtpPreview({
  view,
  actions,
  copy,
  now,
}: {
  view: ViewOf<'otp'>
  actions: ClipPreviewActions
  copy: CopyApi
  now?: number
}) {
  const remaining = formatOtpRemaining(view.expiresAt, now ?? Date.now())
  const groups = formatOtpCode(view.code).split(' ')
  const at = view.raw.indexOf(view.code)
  return (
    <>
      {view.sender ? (
        <div className="clip-pv-otp-from">
          <Icon name="shield" size={15} />
          <span>{view.sender}</span>
        </div>
      ) : null}
      <div className="clip-pv-otp-big" aria-label={view.code}>
        {groups.map((g, i) => (
          <span key={`${i}-${g}`}>{g}</span>
        ))}
      </div>
      {remaining ? (
        <div className="clip-pv-otp-exp" data-expired={remaining === '已失效' ? 'true' : undefined}>
          {remaining}
        </div>
      ) : null}
      <p className="clip-pv-otp-msg">
        {at >= 0 ? (
          <>
            {view.raw.slice(0, at)}
            <b>{view.code}</b>
            {view.raw.slice(at + view.code.length)}
          </>
        ) : (
          view.raw
        )}
      </p>
      <QuietPillRow>
        <CopyPill copy={copy} copyKey="otp" label="复制验证码" onCopy={() => actions.copyText(view.code)} />
      </QuietPillRow>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* link                                                                */
/* ------------------------------------------------------------------ */

function urlScheme(url: string): string {
  try {
    return new URL(url).protocol.replace(/:$/, '')
  } catch {
    return 'https'
  }
}

function LinkPreview({ view, actions, copy }: { view: ViewOf<'link'>; actions: ClipPreviewActions; copy: CopyApi }) {
  const scheme = urlScheme(view.url)
  const last = view.segments.length - 1
  return (
    <>
      <div className="clip-pv-lk-top">
        <Monogram letter={view.monogram} hueIndex={view.hueIndex} />
        <span className="clip-pv-lk-proto">
          <Icon name={scheme === 'https' ? 'lock' : 'globe'} size={13} />
          {scheme}
        </span>
      </div>
      <div className="clip-pv-lk-domain">{view.domain}</div>
      {view.segments.length > 0 ? (
        <div className="clip-pv-lk-path">
          {view.segments.map((seg, i) =>
            i === last ? (
              <b key={`${i}-${seg}`}>{seg}</b>
            ) : (
              <span key={`${i}-${seg}`}>
                {seg}
                <i>/</i>
              </span>
            ),
          )}
        </div>
      ) : null}
      <QuietPillRow>
        <QuietPill icon="external" onClick={() => actions.openUrl(view.url)}>
          在浏览器中打开
        </QuietPill>
        <CopyPill copy={copy} copyKey="url" label="复制链接" onCopy={() => actions.copyText(view.url)} />
      </QuietPillRow>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* path                                                                */
/* ------------------------------------------------------------------ */

function PathPreview({ view, actions, copy }: { view: ViewOf<'path'>; actions: ClipPreviewActions; copy: CopyApi }) {
  // 原型逐级只列所在目录（不含文件 / 末级目录自身）；根目录时列出自身
  const all = view.segments.length > 0 ? view.segments : [view.fullPath]
  const ladder = all.length > 1 ? all.slice(0, -1) : all
  return (
    <>
      <div className="clip-pv-fi" aria-hidden="true">
        <Icon name={view.isFile ? 'file' : 'folder'} size={20} />
      </div>
      <div className="clip-pv-fn">{view.name}</div>
      <ol className="clip-pv-ladder" aria-label="所在目录">
        {ladder.map((seg, i) => (
          <li key={`${i}-${seg}`} style={{ '--clip-pv-d': i } as CSSProperties}>
            <Icon name="folder" size={13} />
            <span>{seg}</span>
          </li>
        ))}
      </ol>
      <QuietPillRow>
        <QuietPill icon="folder" onClick={() => actions.revealPath(view.fullPath)}>
          打开所在文件夹
        </QuietPill>
        <CopyPill copy={copy} copyKey="path" label="复制路径" onCopy={() => actions.copyText(view.fullPath)} />
      </QuietPillRow>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* image                                                               */
/* ------------------------------------------------------------------ */

function ImagePreview({ view, onOpen }: { view: ViewOf<'image'>; onOpen: () => void }) {
  const hasSize = view.width > 0 && view.height > 0
  const missing = view.missing || !view.imageUrl
  return (
    <>
      <div className="clip-pv-shot" data-missing={missing ? 'true' : undefined}>
        {missing ? (
          <div className="clip-pv-shot-missing">
            <Icon name="image" size={20} />
            <span>图片文件已缺失</span>
          </div>
        ) : (
          <button type="button" className="clip-pv-shot-btn" aria-label="查看大图" onClick={onOpen}>
            <img src={view.imageUrl ?? undefined} alt="" draggable={false} decoding="async" />
          </button>
        )}
      </div>
      {hasSize ? (
        <div className="clip-pv-im-dim">
          {view.width} × {view.height}
        </div>
      ) : null}
      <div className="clip-pv-im-sub">截图</div>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* error                                                               */
/* ------------------------------------------------------------------ */

const ERROR_PREFIX = /^((?:Uncaught\s+)?[A-Za-z]*(?:Error|Exception):)/

function ErrorPreview({ raw }: { raw: string }) {
  const trimmed = raw.replace(/^\s+/, '')
  const m = ERROR_PREFIX.exec(trimmed)
  return (
    <>
      <pre className="quiet-pv-mono clip-pv-err">
        {m ? (
          <>
            <b>{m[1]}</b>
            {trimmed.slice(m[1].length)}
          </>
        ) : (
          trimmed
        )}
      </pre>
      <div className="quiet-pv-meta">{charCount(raw)} 个字符</div>
    </>
  )
}

/* ------------------------------------------------------------------ */
/* account                                                             */
/* ------------------------------------------------------------------ */

const PASSWORD_MASK = '••••••••••••'

function AccountPreview({
  subject,
  actions,
  copy,
}: {
  subject: Extract<PreviewSubject, { type: 'account' }>
  actions: ClipPreviewActions
  copy: CopyApi
}) {
  const { id, snippet, url } = subject
  const [plain, setPlain] = useState<string | null>(null)
  const [visible, setVisible] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const seqRef = useRef(0)
  const [boundId, setBoundId] = useState(id)

  // 同一实例被复用到另一个账号时，渲染期立即清掉明文并作废在途请求
  if (boundId !== id) {
    setBoundId(id)
    setPlain(null)
    setVisible(false)
    setLoading(false)
    setError(null)
  }

  useEffect(() => {
    return () => {
      seqRef.current += 1
    }
  }, [id])

  const toggle = () => {
    if (visible) {
      seqRef.current += 1
      setVisible(false)
      setPlain(null)
      setLoading(false)
      return
    }
    const seq = ++seqRef.current
    setError(null)
    setLoading(true)
    actions
      .revealPassword(id)
      .then((value) => {
        if (seqRef.current !== seq) return
        setPlain(value)
        setVisible(true)
        setLoading(false)
      })
      .catch(() => {
        if (seqRef.current !== seq) return
        setLoading(false)
        setError('密码读取失败，请重试')
      })
  }

  const title = snippet.title || snippet.account || '账号'
  const host = url ? displayUrl(url) : null
  const shownPlain = visible && !loading && plain !== null
  const passwordText = loading ? '读取中…' : shownPlain ? plain : PASSWORD_MASK

  return (
    <>
      <div className="clip-pv-ac-head">
        <Monogram letter={snippetMonogram(title)} hueIndex={stableHueIndex(title)} />
        <div className="clip-pv-ac-id">
          <div className="clip-pv-ac-name">{title}</div>
          {host ? <div className="clip-pv-ac-host">{host}</div> : null}
        </div>
      </div>
      <QuietFields className="clip-pv-ac-fields">
        {snippet.account ? (
          <QuietField
            label="账号"
            value={snippet.account}
            actions={
              <CopyIconButton
                copy={copy}
                copyKey="account"
                label="复制账号"
                onCopy={() => actions.copyAccountField(id, 'account')}
              />
            }
          />
        ) : null}
        <QuietField
          label="密码"
          value={passwordText}
          variant="pw"
          plain={shownPlain}
          valueAttrs={{ 'data-password': shownPlain ? 'plain' : loading ? 'loading' : 'masked' }}
          actions={
            <>
              <QuietIconButton
                icon={visible ? 'eye-off' : 'eye'}
                label={visible ? '隐藏密码' : '显示密码'}
                pressed={visible}
                disabled={loading}
                onClick={toggle}
              />
              <CopyIconButton
                copy={copy}
                copyKey="password"
                label="复制密码"
                onCopy={() => actions.copyAccountField(id, 'password')}
              />
            </>
          }
        />
        {url && host ? (
          <QuietField
            label="网址"
            value={host}
            variant="dim"
            actions={<QuietIconButton icon="external" label="打开网址" onClick={() => actions.openUrl(toOpenableUrl(url))} />}
          />
        ) : null}
      </QuietFields>
      {error ? (
        <p className="clip-pv-error-note" role="status">
          {error}
        </p>
      ) : null}
    </>
  )
}
