/**
 * 邮件提醒发件人清洗与验证码/普通邮件分流纯函数（零 DOM / 宿主耦合，可独立回归测试）。
 */
export interface MailNoticeLike {
  id: string
  provider: 'qq' | 'gmail'
  sender: string
  subject: string
  code: string | null
}

const PROVIDER_LABELS: Record<'qq' | 'gmail', string> = {
  qq: 'QQ 邮箱',
  gmail: 'Gmail'
}

/** 将 `Display Name <user@host>` 形式发件人清洗为适合收起态展示的简洁名称。 */
export function formatMailSenderLabel(mail: Pick<MailNoticeLike, 'provider' | 'sender'>): string {
  const raw = (mail.sender ?? '').trim()
  if (!raw) return PROVIDER_LABELS[mail.provider]
  const angleIdx = raw.indexOf('<')
  const beforeAngle = angleIdx >= 0 ? raw.slice(0, angleIdx) : raw
  const cleaned = beforeAngle.replace(/^["'\s]+|["'\s]+$/g, '').trim()
  if (cleaned) return cleaned
  const match = raw.match(/<([^>]+)>/)
  if (match && match[1]) return match[1].trim()
  return PROVIDER_LABELS[mail.provider]
}

/** 将未读邮件拆分为顶部验证码直拷邮件与普通无验证码提醒邮件列表。 */
export function splitMailNotices<T extends MailNoticeLike>(
  notices: readonly T[]
): {
  quickCodeMail: T | null
  ordinaryMails: T[]
} {
  let quickCodeMail: T | null = null
  const ordinaryMails: T[] = []
  for (const item of notices) {
    if (item.code && item.code.trim().length > 0) {
      if (!quickCodeMail) quickCodeMail = item
    } else {
      ordinaryMails.push(item)
    }
  }
  return { quickCodeMail, ordinaryMails }
}
