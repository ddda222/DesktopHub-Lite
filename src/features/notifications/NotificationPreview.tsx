/**
 * 通知中心预览侧板：系统通知 / 智能体动态 / 邮件三类内容的全文、字段行与验证码。
 * 外壳与开合动效来自 src/components/quiet（QuietPreviewSheet），这里只决定内容长相。
 */
import type { ReactNode } from 'react'
import { RbCodeSlots } from '@/components/rb'
import { QuietField, QuietFields, QuietPreviewSheet } from '@/components/quiet/QuietPreviewSheet'
import type { QuietPreviewMode } from '@/components/quiet/types'
import type { AgentFeedItem, NotificationItem } from '@/lib/desktop/desktop'
import type { MailNotice } from '@/features/mail/mail'
import { formatMailAccountBadge } from '@/features/mail/mailFormat'
import { formatAgentSourceBadge } from './agentFeedFormat'
import { formatNotificationTitle, formatRelativeTime, resolveNoticeView, sanitizePreview } from './notificationFormat'

export type NotificationPreviewSubject =
  | { type: 'system'; id: string; item: NotificationItem; code: string | null }
  | { type: 'feed'; id: string; item: AgentFeedItem }
  | { type: 'mail'; id: string; item: MailNotice }

export interface NotificationPreviewProps {
  subject: NotificationPreviewSubject
  mode: QuietPreviewMode
  now: number
  /** 当前侧板对应条目刚复制过验证码 */
  copied: boolean
  copyBusy?: boolean
  onClose: () => void
  onPrimary: () => void
  onCopyCode: () => void
}

/** 绝对时间：M月D日 HH:mm */
export function formatNoticeClock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const d = new Date(ms)
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${d.getMonth() + 1}月${d.getDate()}日 ${hh}:${mm}`
}

const FEED_PHASE_LABEL: Record<AgentFeedItem['phase'], string> = {
  done: '已完成',
  waiting: '等待确认',
  blocked: '受阻',
  info: '提醒'
}

function CodeBlock({
  code,
  copied,
  disabled,
  onCopy
}: {
  code: string
  copied: boolean
  disabled?: boolean
  onCopy: () => void
}) {
  return (
    <div className="notif-pv-code">
      <RbCodeSlots code={code} copied={copied} disabled={disabled} onCopy={onCopy} />
    </div>
  )
}

export function NotificationPreview({
  subject,
  mode,
  now,
  copied,
  copyBusy = false,
  onClose,
  onPrimary,
  onCopyCode
}: NotificationPreviewProps) {
  let title: string
  let body: ReactNode
  let footMeta: ReactNode = null
  let primary: { label: string; onClick: () => void; icon?: 'enter' | 'external' }

  if (subject.type === 'system') {
    const { item, code } = subject
    const view = resolveNoticeView(item)
    const full = sanitizePreview(item.body || '', 4000)
    title = view.appName
    footMeta = formatRelativeTime(item.createdAt, now)
    primary = { label: '打开', onClick: onPrimary }
    body = (
      <>
        <h3 className="notif-pv-title">{formatNotificationTitle(view.title)}</h3>
        {full && full !== view.title ? <p className="quiet-pv-text">{full}</p> : null}
        {code ? <CodeBlock code={code} copied={copied} onCopy={onCopyCode} /> : null}
        <QuietFields>
          <QuietField label="应用" value={view.appName} />
          <QuietField label="时间" value={formatNoticeClock(item.createdAt)} variant="num" />
          {code ? <QuietField label="验证码" value={code} variant="num" /> : null}
        </QuietFields>
      </>
    )
  } else if (subject.type === 'feed') {
    const { item } = subject
    const badge = formatAgentSourceBadge(item.source)
    title = badge
    footMeta = formatRelativeTime(item.timestampMs, now)
    primary = { label: '唤出', onClick: onPrimary }
    const summary = item.summary && item.summary !== item.title ? item.summary : ''
    body = (
      <>
        <h3 className="notif-pv-title">{item.title || item.projectName || badge}</h3>
        {summary ? <p className="quiet-pv-text">{summary}</p> : null}
        {item.details && item.details !== item.summary ? (
          <pre className="quiet-pv-mono notif-pv-details">{item.details}</pre>
        ) : null}
        <QuietFields>
          <QuietField label="来源" value={badge} />
          {item.projectName ? <QuietField label="项目" value={item.projectName} /> : null}
          {item.workspaceName && item.workspaceName !== item.projectName ? (
            <QuietField label="工作区" value={item.workspaceName} variant="dim" />
          ) : null}
          <QuietField label="阶段" value={FEED_PHASE_LABEL[item.phase] ?? item.phase} variant="dim" />
          <QuietField label="时间" value={formatNoticeClock(item.timestampMs)} variant="num" />
        </QuietFields>
      </>
    )
  } else {
    const { item } = subject
    const badge = formatMailAccountBadge(item)
    title = '邮件'
    footMeta = badge.accountLabel
    primary = { label: '在浏览器打开', onClick: onPrimary, icon: 'external' }
    body = (
      <>
        <h3 className="notif-pv-title">{item.subject || '无主题邮件'}</h3>
        {item.code ? <CodeBlock code={item.code} copied={copied} disabled={copyBusy} onCopy={onCopyCode} /> : null}
        <QuietFields>
          <QuietField label="发件人" value={item.sender || '未知发件人'} />
          <QuietField label="账号" value={badge.accountLabel} variant="num" />
          {item.code ? <QuietField label="验证码" value={item.code} variant="num" /> : null}
        </QuietFields>
      </>
    )
  }

  return (
    <QuietPreviewSheet
      mode={mode}
      title={`${title}预览`}
      onClose={onClose}
      contentKey={subject.id}
      footMeta={footMeta}
      primary={primary}
      status={copied ? '已复制' : null}
      dataAttrs={{
        'data-notif-preview': subject.type,
        'data-preview-id': subject.id,
        'data-preview-kind': subject.type
      }}
    >
      {body}
    </QuietPreviewSheet>
  )
}

export default NotificationPreview
