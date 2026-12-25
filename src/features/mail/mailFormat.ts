/**
 * 邮件提醒发件人清洗与验证码/普通邮件分流纯函数（零 DOM / 宿主耦合，可独立回归测试）。
 */
export interface MailNoticeLike {
  id: string
  provider: 'qq' | 'gmail'
  address?: string
  accountAddress?: string
  webUrl?: string
  sender: string
  subject: string
  code: string | null
}

export interface MailAccountBadge {
  providerLabel: string
  accountLabel: string
  fullAddress: string
  isGmail: boolean
}

const PROVIDER_LABELS: Record<'qq' | 'gmail', string> = {
  qq: 'QQ 邮箱',
  gmail: 'Gmail'
}

/** 解析邮件来源完整账号地址（兼容旧字段 `address` 与新字段 `accountAddress`）。 */
export function resolveMailAccountAddress(
  mail: Pick<MailNoticeLike, 'address' | 'accountAddress'>
): string {
  return (mail.accountAddress || mail.address || '').trim()
}

/** 生成用于区分多谷歌账号/QQ 账号的来源徽章文案。 */
export function formatMailAccountBadge(
  mail: Pick<MailNoticeLike, 'provider' | 'address' | 'accountAddress'>
): MailAccountBadge {
  const fullAddress = resolveMailAccountAddress(mail)
  const isGmail = mail.provider === 'gmail'
  return {
    providerLabel: PROVIDER_LABELS[mail.provider],
    accountLabel: fullAddress || PROVIDER_LABELS[mail.provider],
    fullAddress,
    isGmail
  }
}

/** 解析安全的网页邮箱直达地址（Gmail 带 `authuser` 精确命中对应账号）。 */
export function resolveMailWebUrl(
  mail: Pick<MailNoticeLike, 'provider' | 'address' | 'accountAddress' | 'webUrl' | 'subject' | 'sender'>
): string {
  const provided = (mail.webUrl ?? '').trim()
  if (/^https:\/\//i.test(provided) && !/[\s\u0000-\u001f]/.test(provided)) {
    return provided
  }
  if (mail.provider === 'qq') {
    return 'https://mail.qq.com/'
  }
  const account = encodeURIComponent(resolveMailAccountAddress(mail))
  const subj = (mail.subject ?? '').replace(/\s+/g, ' ').trim().slice(0, 72)
  const sender = (mail.sender ?? '').replace(/\s+/g, ' ').trim().slice(0, 48)
  const hash = subj
    ? `#search/${encodeURIComponent(`in:anywhere ${subj}`)}`
    : sender
      ? `#search/${encodeURIComponent(`in:anywhere ${sender}`)}`
      : '#inbox'
  return `https://mail.google.com/mail/u/?authuser=${account}${hash}`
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
