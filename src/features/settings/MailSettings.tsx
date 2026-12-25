import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import Icon from '@/components/Icon'
import UiButton from '@/components/UiButton'
import {
  cancelGmailOAuthBind,
  clearGmailOAuthClient,
  getGmailOAuthConfigStatus,
  getMailChannelBadge,
  invokeHost,
  maskOAuthClientId,
  parseGoogleOAuthClientJson,
  saveGmailOAuthClient,
  startGmailOAuthBind,
  validateManualOAuthClient,
  type GmailOAuthConfigStatus,
  type MailAccountItem
} from '@/lib/desktop/desktop'
import { providerName, useMailList, type MailProvider } from '@/features/mail/mail'
import { pushToast, useReducedMotion } from '@/store'

const PROVIDERS: MailProvider[] = ['qq', 'gmail']

type SetupPage =
  | 'qq-account'
  | 'qq-guide'
  | 'google-app-passwords'
  | 'google-two-step'
  | 'google-guide'
  | 'google-cloud-credentials'

const secretLabel = (p: MailProvider) => (p === 'qq' ? '授权码' : '应用专用密码')

function formatCheckTime(ms?: number | null): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return ''
  const dt = new Date(ms)
  const hh = String(dt.getHours()).padStart(2, '0')
  const mm = String(dt.getMinutes()).padStart(2, '0')
  const ss = String(dt.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

function accountRowId(item: MailAccountItem): string {
  return item.key || `${item.provider}:${item.address}`
}

export function MailSettings() {
  const reducedMotion = useReducedMotion()
  const [editing, setEditing] = useState<MailProvider | null>(null)
  const [originalAddress, setOriginalAddress] = useState('')
  const [address, setAddress] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmUnbindKey, setConfirmUnbindKey] = useState<string | null>(null)
  const [refreshingKeys, setRefreshingKeys] = useState<Set<string>>(() => new Set())
  const [refreshedMap, setRefreshedMap] = useState<Record<string, MailAccountItem>>({})
  const [expandedDetailKeys, setExpandedDetailKeys] = useState<Set<string>>(() => new Set())
  const [syncingRule, setSyncingRule] = useState(false)

  // Gmail OAuth 443 客户端与授权流程状态
  const [oauthStatus, setOauthStatus] = useState<GmailOAuthConfigStatus>({
    configured: false,
    clientIdPreview: null,
    hasClientSecret: false,
    authInProgress: false
  })
  const [oauthPanelOpen, setOauthPanelOpen] = useState(false)
  const [oauthJsonInput, setOauthJsonInput] = useState('')
  const [oauthClientId, setOauthClientId] = useState('')
  const [oauthClientSecret, setOauthClientSecret] = useState('')
  const [oauthSaving, setOauthSaving] = useState(false)
  const [oauthBinding, setOauthBinding] = useState(false)
  const [oauthError, setOauthError] = useState('')
  const [confirmClearOAuth, setConfirmClearOAuth] = useState(false)

  const confirmTimerRef = useRef<number | null>(null)
  const confirmClearTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current)
      if (confirmClearTimerRef.current !== null) window.clearTimeout(confirmClearTimerRef.current)
    }
  }, [])

  const rawAccounts = useMailList<MailAccountItem>(
    'settings',
    'mail_accounts',
    'mail-accounts-changed',
    (message) => {
      setError(message)
    }
  )

  const loadOAuthStatus = useCallback(async () => {
    try {
      const status = await getGmailOAuthConfigStatus()
      setOauthStatus(status)
    } catch (e) {
      setOauthError(String(e))
    }
  }, [])

  useEffect(() => {
    void loadOAuthStatus()
  }, [loadOAuthStatus, rawAccounts])

  // 将实时拉取的列表与最近一次手动刷新返回值合并，确保错误详情即时呈现
  const accounts = useMemo(() => {
    return rawAccounts.map((item) => {
      const id = accountRowId(item)
      const override = refreshedMap[id]
      if (override && (override.lastCheckedAtMs ?? 0) > (item.lastCheckedAtMs ?? 0)) {
        return override
      }
      return item
    })
  }, [rawAccounts, refreshedMap])

  const byProvider = useMemo(
    () => ({
      qq: accounts.filter((item) => item.provider === 'qq'),
      gmail: accounts.filter((item) => item.provider === 'gmail')
    }),
    [accounts]
  )

  const jsonPreview = useMemo(() => {
    if (!oauthJsonInput.trim()) return null
    return parseGoogleOAuthClientJson(oauthJsonInput)
  }, [oauthJsonInput])

  const isOAuthBusy = oauthBinding || oauthStatus.authInProgress

  async function openSetupPage(page: SetupPage): Promise<void> {
    try {
      await invokeHost('open_mail_setup_page', { page })
    } catch (e) {
      pushToast(String(e), 'error')
    }
  }

  function edit(provider: MailProvider | null, existingAddress = ''): void {
    setEditing(provider)
    setOriginalAddress(existingAddress)
    setAddress(existingAddress)
    setSecret('')
    setError('')
  }

  function toggleErrorDetail(rowKey: string): void {
    setExpandedDetailKeys((prev) => {
      const next = new Set(prev)
      if (next.has(rowKey)) next.delete(rowKey)
      else next.add(rowKey)
      return next
    })
  }

  async function refreshAccount(item: MailAccountItem): Promise<void> {
    const rowKey = accountRowId(item)
    if (refreshingKeys.has(rowKey) || busy) return
    setRefreshingKeys((prev) => {
      const next = new Set(prev)
      next.add(rowKey)
      return next
    })
    setError('')
    try {
      const updated = await invokeHost<MailAccountItem>('mail_refresh_account', {
        accountKey: rowKey
      })
      if (updated) {
        setRefreshedMap((prev) => ({ ...prev, [rowKey]: updated }))
        if (updated.state === 'connected') {
          pushToast(`${item.address} 连接正常`, 'success')
        } else if (updated.errorSummary) {
          pushToast(`${item.address}：${updated.errorSummary}`, 'error')
        }
      }
    } catch (e) {
      setError(String(e))
    } finally {
      setRefreshingKeys((prev) => {
        const next = new Set(prev)
        next.delete(rowKey)
        return next
      })
    }
  }

  async function syncGmailProxyRule(): Promise<void> {
    if (syncingRule) return
    setSyncingRule(true)
    try {
      const res = await invokeHost<{ message?: string }>('flclash_ensure_gmail_proxy_rule')
      pushToast(res?.message || '已同步 Gmail 代理规则', 'success')
    } catch (e) {
      pushToast(String(e), 'error')
    } finally {
      setSyncingRule(false)
    }
  }

  async function save(event: FormEvent, provider: MailProvider): Promise<void> {
    event.preventDefault()
    if (busy) return
    if (
      provider === 'gmail' &&
      !originalAddress &&
      byProvider.gmail.some((item) => item.address.toLowerCase() === address.trim().toLowerCase())
    ) {
      setError('这个邮箱已绑定，可以在对应账号旁点「重新绑定」。')
      return
    }
    setBusy(true)
    setError('')
    try {
      await invokeHost('bind_mail_account', {
        provider,
        address: address.trim(),
        secret
      })
      edit(null)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  async function disconnect(item: MailAccountItem): Promise<void> {
    if (busy) return
    const key = `${item.provider}:${item.address}`
    if (confirmUnbindKey !== key) {
      setConfirmUnbindKey(key)
      if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current)
      confirmTimerRef.current = window.setTimeout(() => {
        setConfirmUnbindKey(null)
        confirmTimerRef.current = null
      }, 3000)
      return
    }
    setConfirmUnbindKey(null)
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current)
      confirmTimerRef.current = null
    }
    setBusy(true)
    setError('')
    try {
      await invokeHost('unbind_mail_account', {
        provider: item.provider,
        address: item.address
      })
      edit(null)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  async function saveOAuthClient(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (oauthSaving) return
    setOauthError('')
    const hasJson = Boolean(oauthJsonInput.trim())
    if (hasJson) {
      const check = parseGoogleOAuthClientJson(oauthJsonInput)
      if (!check.ok) {
        setOauthError(check.error)
        return
      }
    } else {
      const check = validateManualOAuthClient(oauthClientId, oauthClientSecret)
      if (!check.ok) {
        setOauthError(check.error)
        return
      }
    }

    setOauthSaving(true)
    try {
      const updated = await saveGmailOAuthClient(
        hasJson
          ? { rawJson: oauthJsonInput }
          : { clientId: oauthClientId, clientSecret: oauthClientSecret }
      )
      setOauthStatus(updated)
      setOauthJsonInput('')
      setOauthClientId('')
      setOauthClientSecret('')
      setOauthPanelOpen(false)
      setConfirmClearOAuth(false)
      pushToast('已保存 Gmail OAuth 客户端配置', 'success')
    } catch (e) {
      setOauthError(String(e))
    } finally {
      setOauthSaving(false)
    }
  }

  async function clearOAuthClient(): Promise<void> {
    if (oauthSaving || isOAuthBusy) return
    if (!confirmClearOAuth) {
      setConfirmClearOAuth(true)
      if (confirmClearTimerRef.current !== null) window.clearTimeout(confirmClearTimerRef.current)
      confirmClearTimerRef.current = window.setTimeout(() => {
        setConfirmClearOAuth(false)
        confirmClearTimerRef.current = null
      }, 3000)
      return
    }
    setConfirmClearOAuth(false)
    if (confirmClearTimerRef.current !== null) {
      window.clearTimeout(confirmClearTimerRef.current)
      confirmClearTimerRef.current = null
    }
    setOauthSaving(true)
    setOauthError('')
    try {
      const updated = await clearGmailOAuthClient()
      setOauthStatus(updated)
      pushToast('已清除 OAuth 客户端配置', 'success')
    } catch (e) {
      setOauthError(String(e))
    } finally {
      setOauthSaving(false)
    }
  }

  async function startOAuthLogin(loginHint?: string): Promise<void> {
    if (isOAuthBusy || busy) return
    if (!oauthStatus.configured) {
      setOauthPanelOpen(true)
      setOauthError('请先导入 client_secret JSON 或填写 Client ID')
      return
    }
    setOauthBinding(true)
    setOauthError('')
    setError('')
    try {
      const bound = await startGmailOAuthBind(loginHint ?? null)
      if (bound) {
        const id = accountRowId(bound)
        setRefreshedMap((prev) => ({ ...prev, [id]: bound }))
        pushToast(`${bound.address} 已通过 443 API 连接`, 'success')
      }
      await loadOAuthStatus()
    } catch (e) {
      const msg = String(e)
      if (!msg.includes('已取消')) {
        setOauthError(msg)
      }
      await loadOAuthStatus()
    } finally {
      setOauthBinding(false)
    }
  }

  async function cancelOAuthLogin(): Promise<void> {
    try {
      await cancelGmailOAuthBind()
    } catch (e) {
      setOauthError(String(e))
    }
  }

  return (
    <div className="sec-group mail-section flex flex-col">
      <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">
        邮箱验证码
      </div>
      {error ? (
        <p
          className="inline-feedback error my-2 py-2 px-3 bg-[var(--glass-chip-bg)] border border-line border-l-2 border-l-current rounded-control text-sm text-danger break-words"
          role="alert"
        >
          {error}
        </p>
      ) : null}
      <div className="mail-provider-stack">
        {PROVIDERS.map((p) => (
          <section key={p} className="list-box lg-glass-card rounded-card overflow-hidden" aria-label={providerName[p]}>
            <div className="set-row mail-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
              <div className="set-text flex-1 min-w-0 flex flex-col gap-px">
                <span className="set-label text-base font-medium text-ink whitespace-nowrap">{providerName[p]}</span>
                {!byProvider[p].length ? (
                  <span className="set-desc text-xs font-normal text-ink-3 leading-[1.45] break-words">未绑定</span>
                ) : null}
              </div>
              <div className="mail-buttons">
                {p === 'gmail' ? (
                  <>
                    <UiButton
                      variant="primary"
                      size="sm"
                      loading={isOAuthBusy}
                      disabled={busy || isOAuthBusy}
                      onClick={() => void startOAuthLogin()}
                    >
                      {isOAuthBusy ? '等待授权…' : 'OAuth 443 登录'}
                    </UiButton>
                    {isOAuthBusy ? (
                      <UiButton variant="secondary" size="sm" onClick={() => void cancelOAuthLogin()}>
                        取消授权
                      </UiButton>
                    ) : null}
                    {editing !== 'gmail' || originalAddress ? (
                      <UiButton variant="secondary" size="sm" disabled={busy || isOAuthBusy} onClick={() => edit('gmail')}>
                        添加 IMAP
                      </UiButton>
                    ) : null}
                  </>
                ) : (
                  <>
                    {editing !== p || !byProvider[p].length ? (
                      !byProvider[p].length && editing !== p ? (
                        <UiButton variant="secondary" size="sm" disabled={busy} onClick={() => edit(p)}>
                          绑定邮箱
                        </UiButton>
                      ) : null
                    ) : null}
                    <UiButton variant="secondary" size="sm" onClick={() => void openSetupPage('qq-account')}>
                      获取 QQ 授权码
                    </UiButton>
                  </>
                )}
              </div>
            </div>

            {p === 'gmail' ? (
              <div className="mail-account-block">
                <div className="set-row mail-row relative min-h-[40px] py-2 px-3 flex items-center justify-between gap-3">
                  <div className="set-text flex-1 min-w-0 flex items-center gap-2">
                    <span
                      className={`h-1.5 w-1.5 flex-none rounded-full ${
                        oauthStatus.configured ? 'bg-success' : 'bg-warning'
                      }`}
                      aria-hidden="true"
                    />
                    <span className="text-xs font-medium text-ink-2 whitespace-nowrap">OAuth 客户端</span>
                    <span
                      className="min-w-0 truncate font-mono text-xs text-ink-3 tabular-nums"
                      aria-live="polite"
                    >
                      {oauthStatus.configured
                        ? `已配置 · ${oauthStatus.clientIdPreview || ''}`
                        : '未配置'}
                    </span>
                  </div>
                  <div className="mail-buttons">
                    <UiButton
                      variant="ghost"
                      size="sm"
                      active={oauthPanelOpen}
                      aria-expanded={oauthPanelOpen}
                      onClick={() => {
                        setOauthPanelOpen((prev) => !prev)
                        setOauthError('')
                      }}
                    >
                      {oauthPanelOpen ? '收起' : oauthStatus.configured ? '修改' : '配置'}
                    </UiButton>
                  </div>
                </div>

                {oauthError && !oauthPanelOpen ? (
                  <div className="px-3 pb-2">
                    <p className="text-xs text-danger break-words" role="alert">
                      {oauthError}
                    </p>
                  </div>
                ) : null}

                {oauthPanelOpen ? (
                  <form className="mail-form" onSubmit={(e) => void saveOAuthClient(e)}>
                    {oauthError ? (
                      <p className="text-xs text-danger break-words" role="alert">
                        {oauthError}
                      </p>
                    ) : null}
                    <label className="field flex flex-col gap-1 min-w-0">
                      <span className="field-label text-sm font-medium text-ink-2 break-words">
                        一键粘贴 client_secret JSON（优先识别）
                      </span>
                      <textarea
                        rows={3}
                        value={oauthJsonInput}
                        onChange={(e) => {
                          setOauthJsonInput(e.target.value)
                          setOauthError('')
                        }}
                        placeholder='{"installed":{"client_id":"….apps.googleusercontent.com","client_secret":"…"}}'
                        className="control rounded-control font-mono text-xs py-2 px-3 resize-y min-h-[68px]"
                        spellCheck={false}
                        disabled={oauthSaving}
                      />
                      {jsonPreview ? (
                        <span
                          className={`text-xs break-words ${jsonPreview.ok ? 'text-success' : 'text-danger'}`}
                          aria-live="polite"
                        >
                          {jsonPreview.ok
                            ? `已识别（${jsonPreview.value.source}）：${maskOAuthClientId(jsonPreview.value.clientId)}`
                            : jsonPreview.error}
                        </span>
                      ) : null}
                    </label>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <label className="field flex flex-col gap-1 min-w-0">
                        <span className="field-label text-sm font-medium text-ink-2 break-words">
                          Client ID（手动填写）
                        </span>
                        <input
                          value={oauthClientId}
                          onChange={(e) => setOauthClientId(e.target.value)}
                          className="control rounded-control font-mono text-xs"
                          type="text"
                          autoComplete="off"
                          spellCheck={false}
                          placeholder="123456…apps.googleusercontent.com"
                          disabled={oauthSaving || Boolean(oauthJsonInput.trim())}
                        />
                      </label>
                      <label className="field flex flex-col gap-1 min-w-0">
                        <span className="field-label text-sm font-medium text-ink-2 break-words">
                          Client Secret（可选）
                        </span>
                        <input
                          value={oauthClientSecret}
                          onChange={(e) => setOauthClientSecret(e.target.value)}
                          className="control rounded-control font-mono text-xs"
                          type="password"
                          autoComplete="new-password"
                          placeholder={oauthStatus.hasClientSecret ? '已保存，留空不改或重新粘贴' : 'GOCSPX-…'}
                          disabled={oauthSaving || Boolean(oauthJsonInput.trim())}
                        />
                      </label>
                    </div>

                    <div className="mail-buttons">
                      <UiButton
                        variant="primary"
                        size="sm"
                        type="submit"
                        loading={oauthSaving}
                        disabled={
                          oauthSaving || (!oauthJsonInput.trim() && !oauthClientId.trim())
                        }
                      >
                        {oauthSaving ? '保存中…' : '保存配置'}
                      </UiButton>
                      {oauthStatus.configured ? (
                        <UiButton
                          variant="danger"
                          size="sm"
                          className={confirmClearOAuth ? 'is-confirming' : ''}
                          disabled={oauthSaving || isOAuthBusy}
                          onClick={() => void clearOAuthClient()}
                        >
                          {confirmClearOAuth ? '确认清除' : '清除配置'}
                        </UiButton>
                      ) : null}
                      <UiButton
                        variant="secondary"
                        size="sm"
                        disabled={oauthSaving}
                        onClick={() => {
                          setOauthPanelOpen(false)
                          setOauthError('')
                          setConfirmClearOAuth(false)
                        }}
                      >
                        取消
                      </UiButton>
                    </div>

                    <details className="mail-guide">
                      <summary>3 步获取桌面 OAuth 客户端 JSON</summary>
                      <ol>
                        <li>打开 Google Cloud 凭据页，启用 Gmail API。</li>
                        <li>创建「OAuth 客户端 ID」→ 应用类型选「桌面应用」。</li>
                        <li>下载 JSON 并粘贴至上方文本框保存，再点「OAuth 443 登录」（仅申请只读权限）。</li>
                      </ol>
                      <div className="mail-buttons">
                        <UiButton
                          variant="secondary"
                          size="sm"
                          onClick={() => void openSetupPage('google-cloud-credentials')}
                        >
                          打开 Google Cloud 凭据
                        </UiButton>
                      </div>
                    </details>
                  </form>
                ) : null}
              </div>
            ) : null}

            {byProvider[p].map((item) => {
              const rowKey = accountRowId(item)
              const isRefreshing = refreshingKeys.has(rowKey)
              const isError = item.state === 'error'
              const isConnected = item.state === 'connected'
              const hasDetail = Boolean(item.errorDetail && item.errorDetail.trim())
              const detailExpanded = expandedDetailKeys.has(rowKey)
              const channelBadge = getMailChannelBadge(item)
              const isOAuthAccount = channelBadge?.isApi ?? false
              const dotCls = isConnected
                ? 'bg-success'
                : isError
                  ? 'bg-danger'
                  : 'bg-warning'
              const statusText = isError ? item.errorSummary || item.status : item.status
              const checkedClock = formatCheckTime(item.lastCheckedAtMs)
              return (
                <div key={rowKey} className="mail-account-block">
                  <div className="set-row mail-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                    <div className="set-text flex-1 min-w-0 flex flex-col gap-0.5">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className={`h-1.5 w-1.5 flex-none rounded-full ${dotCls}`} aria-hidden="true" />
                        <span className="set-label mail-address text-base font-medium text-ink truncate">
                          {item.address}
                        </span>
                        {channelBadge ? (
                          <span
                            className={`flex-none px-2 py-px text-2xs font-medium whitespace-nowrap tabular-nums ${
                              channelBadge.isApi
                                ? 'rounded-full bg-accent-weak text-accent-ink'
                                : 'rounded-badge bg-[var(--glass-chip-bg)] text-ink-3'
                            }`}
                          >
                            {channelBadge.label}
                          </span>
                        ) : null}
                        {item.transport ? (
                          <span className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1.5 py-px text-2xs font-medium text-ink-3 whitespace-nowrap tabular-nums truncate max-w-[200px]">
                            {item.transport}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 pl-3">
                        <span
                          className={`set-desc text-xs font-normal leading-[1.45] break-words tabular-nums ${
                            isError ? 'text-danger' : 'text-ink-3'
                          }`}
                          role="status"
                        >
                          {statusText}
                        </span>
                        {isError && hasDetail ? (
                          <UiButton
                            variant="ghost"
                            size="sm"
                            aria-expanded={detailExpanded}
                            onClick={() => toggleErrorDetail(rowKey)}
                          >
                            <span>{detailExpanded ? '收起详情' : '错误详情'}</span>
                          </UiButton>
                        ) : null}
                      </div>
                    </div>
                    <div className="mail-buttons" role="group" aria-label={item.address}>
                      <UiButton
                        variant="secondary"
                        size="sm"
                        disabled={busy || isRefreshing}
                        aria-label={`刷新连接：${item.address}`}
                        onClick={() => void refreshAccount(item)}
                      >
                        <Icon
                          name="refresh"
                          size={12}
                          className={isRefreshing ? `mail-refresh-spin${reducedMotion ? ' is-reduced' : ''}` : ''}
                        />
                        <span>{isRefreshing ? '检测中…' : '刷新'}</span>
                      </UiButton>
                      {isOAuthAccount ? (
                        <UiButton
                          variant="secondary"
                          size="sm"
                          disabled={busy || isOAuthBusy}
                          onClick={() => void startOAuthLogin(item.address)}
                        >
                          重新授权
                        </UiButton>
                      ) : (
                        <UiButton
                          variant="secondary"
                          size="sm"
                          disabled={busy}
                          onClick={() => edit(p, item.address)}
                        >
                          重新绑定
                        </UiButton>
                      )}
                      <UiButton
                        variant="danger"
                        size="sm"
                        className={confirmUnbindKey === `${item.provider}:${item.address}` ? 'is-confirming' : ''}
                        disabled={busy}
                        onClick={() => void disconnect(item)}
                      >
                        {confirmUnbindKey === `${item.provider}:${item.address}` ? '确认解绑' : '解绑'}
                      </UiButton>
                    </div>
                  </div>

                  {isError && hasDetail && detailExpanded ? (
                    <div className="mail-error-detail flex flex-col gap-2" role="region" aria-label={`${item.address} 错误详情`}>
                      <div className="font-mono text-xs leading-relaxed text-ink-2 break-words">
                        {item.errorDetail}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3 tabular-nums">
                        <span>
                          {checkedClock ? `最近检测：${checkedClock}` : '脱敏诊断信息（不包含密码、令牌或授权码）'}
                        </span>
                        {item.provider === 'gmail' ? (
                          <UiButton
                            variant="secondary"
                            size="sm"
                            loading={syncingRule}
                            disabled={syncingRule}
                            onClick={() => void syncGmailProxyRule()}
                          >
                            {syncingRule ? '同步中…' : '同步 Gmail 代理规则'}
                          </UiButton>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              )
            })}

            <details className="mail-guide" open={editing === p}>
              <summary>{p === 'qq' ? 'QQ 邮箱绑定步骤' : 'Gmail IMAP 备用绑定步骤（993）'}</summary>
              {p === 'qq' ? (
                <ol>
                  <li>
                    点「获取 QQ 授权码」，登录要绑定的 QQ 邮箱。若进入收件箱，点右上角头像，依次打开「设置 → 账号与安全」。
                  </li>
                  <li>
                    在「安全设置」中找到 IMAP 服务，点「开启服务」。开启后点「生成授权码」，按提示验证身份。
                  </li>
                  <li>
                    复制生成的 16 位授权码。回到 Lite 的绑定表单，填入完整邮箱地址，把授权码粘贴到「授权码」一栏，点「验证并绑定」。
                  </li>
                </ol>
              ) : (
                <ol>
                  <li>若当前代理节点拦截 993 端口，优先使用上方「OAuth 443 登录」（标准 HTTPS 443 只读 API）。</li>
                  <li>如需传统 IMAP，请先开启两步验证并创建 16 位「应用专用密码」。</li>
                  <li>回到 Lite 点击「添加 IMAP」，填入完整 Gmail 地址与 16 位专用密码完成验证。</li>
                </ol>
              )}
              <div className="mail-buttons">
                {p === 'gmail' ? (
                  <>
                    <UiButton
                      variant="secondary"
                      size="sm"
                      onClick={() => void openSetupPage('google-app-passwords')}
                    >
                      创建应用专用密码
                    </UiButton>
                    <UiButton variant="secondary" size="sm" onClick={() => void openSetupPage('google-two-step')}>
                      两步验证设置
                    </UiButton>
                  </>
                ) : null}
                <UiButton
                  variant="secondary"
                  size="sm"
                  onClick={() => void openSetupPage(p === 'qq' ? 'qq-guide' : 'google-guide')}
                >
                  {p === 'qq' ? 'QQ 官方图文说明' : 'Google 官方帮助'}
                </UiButton>
              </div>
            </details>

            {editing === p ? (
              <form className="mail-form" onSubmit={(e) => void save(e, p)}>
                <label className="field flex flex-col gap-1 min-w-0">
                  <span className="field-label text-sm font-medium text-ink-2 break-words">邮箱地址</span>
                  <input
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    className="control rounded-control"
                    type="email"
                    required
                    autoComplete="off"
                    spellCheck={false}
                    readOnly={p === 'gmail' && Boolean(originalAddress)}
                    disabled={busy}
                  />
                </label>
                <label className="field flex flex-col gap-1 min-w-0">
                  <span className="field-label text-sm font-medium text-ink-2 break-words">{secretLabel(p)}</span>
                  <input
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                    className="control rounded-control"
                    type="password"
                    required
                    autoComplete="new-password"
                    disabled={busy}
                  />
                </label>
                <div className="mail-buttons">
                  <UiButton
                    variant="primary"
                    size="md"
                    type="submit"
                    loading={busy}
                    disabled={busy || !address.trim() || !secret.trim()}
                  >
                    {busy ? '正在验证收信…' : '验证并绑定'}
                  </UiButton>
                  <UiButton variant="secondary" size="md" disabled={busy} onClick={() => edit(null)}>
                    取消
                  </UiButton>
                </div>
              </form>
            ) : null}
          </section>
        ))}
      </div>
    </div>
  )
}

export default MailSettings
