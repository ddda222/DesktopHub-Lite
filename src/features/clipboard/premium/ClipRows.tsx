/**
 * 剪贴板列表行：基于全站 QuietRow 组合，逐类型复刻 prototypes/clipboard-premium/a.js 的 row()。
 * 行高与 clipModel.CLIP_ROW_HEIGHTS / SNIPPET_ROW_HEIGHTS 一致（见 clip-rows.css 顶部换算）。
 */
import './clip-rows.css'
import { memo, type ReactNode } from 'react'
import { Icon } from '@/components/Icon'
import type { IconName } from '@/components/icon-data'
import {
  QuietRow,
  QuietRowButton,
  QuietRowClamp,
  QuietRowDangerPrefix,
  QuietRowGlyph,
  QuietRowMono,
  QuietRowSub,
  QuietRowSubEm,
  QuietRowSwatch,
  QuietRowTitle,
  QuietSectionLabel,
  QuietSwapLabel
} from '@/components/quiet/QuietRow'
import type { QuietRowProps } from '@/components/quiet/types'
import { formatScrollDateGroup } from '@/components/ScrollGroupBubble'
import { relativeTime } from '@/lib/format'
import {
  describeClipView,
  displayUrl,
  flattenText,
  formatOtpCode,
  formatOtpRemaining,
  snippetMonogram,
  type ClipView
} from './clipModel'
import type {
  AccountRowProps,
  ClipHistoryRowProps,
  ClipRowCommonProps,
  ClipSectionLabelProps,
  SnippetRowProps
} from './types'

const DONE_LABEL = '已复制'
/** 徽标底色只取彩色图表色（--chart-1…7），中性的 8–10 号不用于徽标 */

const MONO_TINTS = ['teal', 'amber', 'violet', 'sky', 'coral', 'emerald', 'cyan'] as const

/** 账号徽标：原型为青 / 橙 / 紫等品牌渐变，这里在主题分类微色 --tint-* 里稳定挑一个。 */
function monoHue(hueIndex: number): string {
  const n = (Math.max(1, Math.round(hueIndex)) - 1) % MONO_TINTS.length
  return `var(--tint-${MONO_TINTS[n]})`
}

function Flag({ icon, label }: { icon: IconName; label: string }) {
  return (
    <span className="clip-row-flag" role="img" aria-label={label}>
      <Icon name={icon} size={12} />
    </span>
  )
}

const ERROR_PREFIX_RE = /^([^\s:：][^:：\n]{0,47}[:：])([\s\S]*)$/

function ErrorText({ text }: { text: string }) {
  const m = ERROR_PREFIX_RE.exec(text)
  if (!m) return <>{text}</>
  return (
    <>
      <QuietRowDangerPrefix>{m[1]}</QuietRowDangerPrefix>
      {m[2]}
    </>
  )
}

/** 原型 .otp：两段数字，间距 9px */
function OtpCode({ code }: { code: string }) {
  const parts = formatOtpCode(code).split(' ')
  return (
    <div className="clip-otp">
      {parts.map((p, i) => (
        <span key={i}>{p}</span>
      ))}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* 公共骨架：ClipRowCommonProps → QuietRowProps                         */
/* ------------------------------------------------------------------ */

interface ShellExtra {
  itemId: string
  kind: string
  label: string
  lead?: ReactNode
  main: ReactNode
  meta?: ReactNode
  fixedTrail?: ReactNode
  size?: QuietRowProps['size']
  /** 滚动列表日期分组气泡（ScrollGroupBubble）读取的 data-scroll-group */
  scrollGroup?: string
}

function ClipRowShell({
  itemId,
  kind,
  label,
  lead,
  main,
  meta,
  fixedTrail,
  size,
  scrollGroup,
  index,
  selected,
  previewOpen,
  compact = false,
  primaryLabel,
  className,
  rowRef,
  onActivate,
  onTogglePreview,
  previewInMenu,
  stackedTrail,
  onContextMenu,
  onPointerEnter,
  onPointerLeave,
  quickActions,
  menuSlot,
  selecting = false,
  batchSelected = false,
  onToggleBatch,
  justCopied = false
}: ClipRowCommonProps & ShellExtra) {
  return (
    <QuietRow
      index={index}
      selected={selected}
      lead={lead}
      main={main}
      meta={meta}
      primaryLabel={primaryLabel}
      onActivate={onActivate}
      justDone={justCopied}
      doneLabel={DONE_LABEL}
      actions={quickActions}
      fixedTrail={fixedTrail}
      onTogglePreview={onTogglePreview}
      previewOpen={previewOpen}
      previewButtonAttrs={{ 'data-clip-action': 'preview' }}
      previewInMenu={previewInMenu}
      stackedTrail={stackedTrail}
      menuSlot={menuSlot}
      compact={compact}
      selecting={selecting}
      batchSelected={batchSelected}
      onToggleBatch={onToggleBatch}
      size={size}
      ariaLabel={label}
      className={['clip-row', `clip-row--${kind}`, className].filter(Boolean).join(' ')}
      dataAttrs={{
        'data-dhl-part': 'clipboard-item',
        'data-clip-kind': kind,
        'data-clip-id': itemId,
        ...(scrollGroup ? { 'data-scroll-group': scrollGroup } : {})
      }}
      rowRef={rowRef}
      onContextMenu={onContextMenu}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    />
  )
}

/* ------------------------------------------------------------------ */
/* 剪贴板历史行                                                        */
/* ------------------------------------------------------------------ */

function ImageThumb({
  view,
  interactive,
  onOpen
}: {
  view: Extract<ClipView, { kind: 'image' }>
  interactive: boolean
  onOpen?: () => void
}) {
  const url = !view.missing && view.imageUrl ? view.imageUrl : null
  if (!url) {
    return (
      <span className="clip-shot is-missing" role="img" aria-label="图片文件已缺失" title="图片文件已缺失">
        <Icon name="image" size={18} />
      </span>
    )
  }
  const img = <img src={url} alt="" draggable={false} loading="lazy" decoding="async" />
  if (interactive && onOpen) {
    return (
      <button
        type="button"
        className="clip-shot is-button"
        aria-label="查看大图"
        title="查看大图"
        onClick={(event) => {
          event.stopPropagation()
          onOpen()
        }}
      >
        {img}
      </button>
    )
  }
  return (
    <span className="clip-shot" role="img" aria-label="截图预览">
      {img}
    </span>
  )
}

export const ClipHistoryRow = memo(function ClipHistoryRow(props: ClipHistoryRowProps) {
  const { view, copiedAt, favorite = false, ariaLabel, onOpenImage, now, clipId, ...common } = props
  const flags = favorite ? <Flag icon="bookmark" label="已收藏" /> : null
  let lead: ReactNode = null
  let main: ReactNode
  let size: QuietRowProps['size'] = 'regular'

  switch (view.kind) {
    case 'color': {
      const { color } = view
      lead = <QuietRowSwatch color={color.css} />
      main = (
        <>
          <QuietRowTitle mono trailing={flags}>
            {color.hex}
          </QuietRowTitle>
          <QuietRowSub>
            {`rgb ${color.rgbText}${color.alpha < 1 ? ` · ${Math.round(color.alpha * 100)}%` : ''}`}
          </QuietRowSub>
        </>
      )
      break
    }
    case 'otp': {
      const remaining = formatOtpRemaining(view.expiresAt, now ?? Date.now())
      const sub = [view.sender, remaining].filter(Boolean).join(' · ') || '验证码'
      lead = <QuietRowGlyph icon="shield" />
      size = 'tall'
      main = (
        <>
          <div className="quiet-row-tline">
            <OtpCode code={view.code} />
            {flags}
          </div>
          <QuietRowSub>{sub}</QuietRowSub>
        </>
      )
      break
    }
    case 'link':
      lead = <QuietRowMono letter={view.monogram} />
      main = (
        <>
          <QuietRowTitle trailing={flags}>{view.domain}</QuietRowTitle>
          {view.path ? <QuietRowSub>{view.path}</QuietRowSub> : null}
        </>
      )
      break
    case 'path':
      lead = <QuietRowGlyph icon={view.isFile ? 'file' : 'folder'} />
      main = (
        <>
          <QuietRowTitle trailing={flags}>{view.name}</QuietRowTitle>
          {view.dir !== view.name ? <QuietRowSub>{view.dir}</QuietRowSub> : null}
        </>
      )
      break
    case 'image': {
      size = 'media'
      main = (
        <div className="clip-img">
          <ImageThumb view={view} interactive={!common.selecting} onOpen={onOpenImage} />
          <div className="clip-img-text">
            <QuietRowTitle trailing={flags}>
              {view.width && view.height ? `${view.width} × ${view.height}` : '图片'}
            </QuietRowTitle>
            <QuietRowSub>{view.missing ? '图片文件已缺失' : '截图'}</QuietRowSub>
          </div>
        </div>
      )
      break
    }
    case 'error':
      lead = <QuietRowGlyph icon="alert" tone="danger" />
      main = (
        <QuietRowClamp variant="mono" trailing={flags}>
          <ErrorText text={flattenText(view.raw)} />
        </QuietRowClamp>
      )
      break
    case 'json':
    case 'code':
      lead = <QuietRowGlyph icon={view.kind === 'code' ? 'terminal' : 'text'} />
      main = (
        <QuietRowClamp variant="mono" trailing={flags}>
          {flattenText(view.raw)}
        </QuietRowClamp>
      )
      break
    default:
      lead = <QuietRowGlyph icon="text" />
      main = <QuietRowClamp trailing={flags}>{flattenText(view.raw) || '空文本'}</QuietRowClamp>
  }

  return (
    <ClipRowShell
      {...common}
      itemId={clipId}
      kind={view.kind}
      label={ariaLabel ?? describeClipView(view)}
      lead={lead}
      main={main}
      size={size}
      meta={relativeTime(copiedAt)}
      scrollGroup={formatScrollDateGroup(copiedAt, now)}
    />
  )
})

/* ------------------------------------------------------------------ */
/* 短语 / 账号                                                         */
/* ------------------------------------------------------------------ */

function normalizeForCompare(text: string): string {
  return flattenText(text).toLowerCase()
}

export const SnippetRow = memo(function SnippetRow({ snippet, ...common }: SnippetRowProps) {
  const title = flattenText(snippet.title) || '未命名短语'
  const body = flattenText(snippet.content)
  const nt = normalizeForCompare(snippet.title)
  const nb = normalizeForCompare(snippet.content)
  const duplicate = !nb || (nt.length > 0 && (nb === nt || nb.startsWith(nt)))
  const secondary = duplicate ? snippet.group || undefined : body
  const flags = snippet.pinned ? <Flag icon="pin" label="已置顶" /> : null
  return (
    <ClipRowShell
      {...common}
      itemId={snippet.id}
      kind="phrase"
      label={`短语 ${title}`}
      lead={<QuietRowGlyph icon="message" />}
      main={
        <>
          <QuietRowTitle trailing={flags}>{title}</QuietRowTitle>
          {secondary ? <QuietRowSub>{secondary}</QuietRowSub> : null}
        </>
      }
    />
  )
})

export const AccountRow = memo(function AccountRow({
  snippet,
  url,
  onCopyAccount,
  onCopyPassword,
  copiedField = null,
  ...common
}: AccountRowProps) {
  const title = flattenText(snippet.title) || '未命名账号'
  const compact = common.compact === true
  const shownUrl = url ? displayUrl(url) : ''
  const account = snippet.account?.trim() ?? ''
  const flags = snippet.pinned ? <Flag icon="pin" label="已置顶" /> : null
  const accountCopied = copiedField === 'account'
  const passwordCopied = copiedField === 'password'

  let secondary: ReactNode = null
  if (account && shownUrl) {
    secondary = (
      <>
        <QuietRowSubEm>{account}</QuietRowSubEm>
        {` · ${shownUrl}`}
      </>
    )
  } else if (account) {
    secondary = <QuietRowSubEm>{account}</QuietRowSubEm>
  } else if (shownUrl) {
    secondary = shownUrl
  } else if (snippet.group) {
    secondary = snippet.group
  }

  const fields = (
    <>
      <QuietRowButton
        icon="user"
        iconOnly={compact}
        done={accountCopied}
        className="clip-row-field"
        aria-label={`复制账号：${title}`}
        title={compact ? '复制账号' : undefined}
        onClick={(event) => {
          event.stopPropagation()
          onCopyAccount()
        }}
      >
        <QuietSwapLabel on={accountCopied} rest="账号" done={DONE_LABEL} />
      </QuietRowButton>
      <QuietRowButton
        icon="key"
        iconOnly={compact}
        done={passwordCopied}
        className="clip-row-field"
        aria-label={`复制密码：${title}`}
        title={compact ? '复制密码' : undefined}
        onClick={(event) => {
          event.stopPropagation()
          onCopyPassword()
        }}
      >
        <QuietSwapLabel on={passwordCopied} rest="密码" done={DONE_LABEL} />
      </QuietRowButton>
    </>
  )

  const letterSource = snippet.title || title
  return (
    <ClipRowShell
      {...common}
      itemId={snippet.id}
      kind="account"
      label={`账号 ${title}`}
      lead={<QuietRowMono letter={snippetMonogram(letterSource)} hue={monoHue(common.index + 1)} />}
      main={
        <>
          <QuietRowTitle trailing={flags}>{title}</QuietRowTitle>
          {secondary ? <QuietRowSub>{secondary}</QuietRowSub> : null}
        </>
      }
      fixedTrail={fields}
    />
  )
})

export const ClipSectionLabel = memo(function ClipSectionLabel({ children }: ClipSectionLabelProps) {
  return <QuietSectionLabel className="clip-section-label">{children}</QuietSectionLabel>
})
