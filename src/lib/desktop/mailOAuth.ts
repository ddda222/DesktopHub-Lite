/**
 * Gmail OAuth 443 API 纯逻辑校验与 Tauri IPC 桥接。
 * 所有错误文案严禁回显原始 JSON、client_secret 或令牌内容。
 */
import { invoke } from '@tauri-apps/api/core'
import type { MailAccount } from '@/features/mail/mail'

export type MailAuthMode = 'imap' | 'oauth_api'

export interface MailAccountItem extends MailAccount {
  authMode?: MailAuthMode
}

export interface GmailOAuthConfigStatus {
  configured: boolean
  clientIdPreview?: string | null
  hasClientSecret: boolean
  authInProgress: boolean
}

export interface ParsedOAuthClientJson {
  clientId: string
  clientSecret: string | null
  source: 'installed' | 'web' | 'flat'
}

export interface MailChannelBadge {
  label: '443 API' | '993 IMAP'
  mode: MailAuthMode
  isApi: boolean
}

const GOOGLE_CLIENT_ID_SUFFIX = '.apps.googleusercontent.com'
const CONTROL_OR_SPACE_RE = /[\s\u0000-\u001f\u007f]/

/** 脱敏预览 Google Client ID，保留前 8 位与官方后缀。 */
export function maskOAuthClientId(clientId: string): string {
  const trimmed = clientId.trim()
  if (!trimmed) return ''
  if (trimmed.endsWith(GOOGLE_CLIENT_ID_SUFFIX)) {
    const prefix = trimmed.slice(0, -GOOGLE_CLIENT_ID_SUFFIX.length)
    if (prefix.length <= 8) return `${prefix}${GOOGLE_CLIENT_ID_SUFFIX}`
    return `${prefix.slice(0, 8)}…${GOOGLE_CLIENT_ID_SUFFIX}`
  }
  if (trimmed.length <= 12) return '***'
  return `${trimmed.slice(0, 6)}…${trimmed.slice(-6)}`
}

/** 校验手动输入的 Google OAuth 客户端参数（与后端校验规则保持一致）。 */
export function validateManualOAuthClient(
  clientId: string,
  clientSecret?: string | null
): { ok: true; value: { clientId: string; clientSecret: string | null } } | { ok: false; error: string } {
  const id = clientId.trim()
  if (!id) {
    return { ok: false, error: '请输入 Google OAuth Client ID' }
  }
  if (
    id.length < 10 ||
    id.length > 256 ||
    CONTROL_OR_SPACE_RE.test(id) ||
    !id.endsWith(GOOGLE_CLIENT_ID_SUFFIX)
  ) {
    return { ok: false, error: 'Client ID 格式无效，应以 .apps.googleusercontent.com 结尾' }
  }
  const rawSecret = typeof clientSecret === 'string' ? clientSecret.trim() : ''
  if (rawSecret.length > 256 || (rawSecret && CONTROL_OR_SPACE_RE.test(rawSecret))) {
    return { ok: false, error: 'Client Secret 格式无效，请检查是否误含换行或空格' }
  }
  return {
    ok: true,
    value: {
      clientId: id,
      clientSecret: rawSecret || null
    }
  }
}

/** 解析 Google Cloud 下载的 `client_secret_*.json`（支持 installed / web / 平铺格式）。 */
export function parseGoogleOAuthClientJson(
  raw: string
): { ok: true; value: ParsedOAuthClientJson } | { ok: false; error: string } {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: false, error: '请先粘贴 client_secret JSON 内容' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return { ok: false, error: 'JSON 格式无效，请粘贴完整的 Google OAuth 客户端 JSON 文件内容' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'OAuth JSON 结构无效，缺少 installed / web 配置对象' }
  }
  const root = parsed as Record<string, unknown>
  let source: 'installed' | 'web' | 'flat' = 'flat'
  let target: Record<string, unknown> = root
  if (root.installed && typeof root.installed === 'object' && !Array.isArray(root.installed)) {
    source = 'installed'
    target = root.installed as Record<string, unknown>
  } else if (root.web && typeof root.web === 'object' && !Array.isArray(root.web)) {
    source = 'web'
    target = root.web as Record<string, unknown>
  }
  if (typeof target.client_id !== 'string') {
    return { ok: false, error: 'OAuth JSON 缺少 client_id 字段' }
  }
  const secretField = typeof target.client_secret === 'string' ? target.client_secret : null
  const validated = validateManualOAuthClient(target.client_id, secretField)
  if (!validated.ok) return validated
  return {
    ok: true,
    value: {
      clientId: validated.value.clientId,
      clientSecret: validated.value.clientSecret,
      source
    }
  }
}

/** 映射账号通道徽标：QQ 不显示通道徽标，Gmail 缺省兼容旧数据视为 993 IMAP。 */
export function getMailChannelBadge(
  account: Pick<MailAccountItem, 'provider' | 'authMode'>
): MailChannelBadge | null {
  if (account.provider !== 'gmail') return null
  if (account.authMode === 'oauth_api') {
    return { label: '443 API', mode: 'oauth_api', isApi: true }
  }
  return { label: '993 IMAP', mode: 'imap', isApi: false }
}

/** 查询 Gmail OAuth 客户端配置状态（仅脱敏预览）。 */
export async function getGmailOAuthConfigStatus(): Promise<GmailOAuthConfigStatus> {
  return await invoke<GmailOAuthConfigStatus>('mail_gmail_oauth_config_status')
}

/** 保存 Google Desktop OAuth 客户端配置（支持一键 JSON 或手动 ID/Secret）。 */
export async function saveGmailOAuthClient(payload: {
  rawJson?: string | null
  clientId?: string | null
  clientSecret?: string | null
}): Promise<GmailOAuthConfigStatus> {
  return await invoke<GmailOAuthConfigStatus>('mail_gmail_oauth_save_client', {
    rawJson: payload.rawJson ?? null,
    clientId: payload.clientId ?? null,
    clientSecret: payload.clientSecret ?? null
  })
}

/** 清除本机凭据管理器中的 Gmail OAuth 客户端配置。 */
export async function clearGmailOAuthClient(): Promise<GmailOAuthConfigStatus> {
  return await invoke<GmailOAuthConfigStatus>('mail_gmail_oauth_clear_client')
}

/** 发起 Google OAuth 2.0 环回 PKCE 授权流（严格 gmail.readonly 只读权限）。 */
export async function startGmailOAuthBind(loginHint?: string | null): Promise<MailAccountItem> {
  return await invoke<MailAccountItem>('mail_gmail_oauth_bind_start', {
    loginHint: loginHint ?? null
  })
}

/** 取消进行中的 Google OAuth 环回授权并立即释放端口。 */
export async function cancelGmailOAuthBind(): Promise<void> {
  await invoke<void>('mail_gmail_oauth_bind_cancel')
}
