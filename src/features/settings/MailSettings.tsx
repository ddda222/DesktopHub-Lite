import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { invokeHost } from '@/lib/desktop/desktop'
import { providerName, useMailList, type MailAccount, type MailProvider } from '@/features/mail/mail'
import { pushToast } from '@/store'

const PROVIDERS: MailProvider[] = ['qq', 'gmail']

type SetupPage =
  | 'qq-account'
  | 'qq-guide'
  | 'google-app-passwords'
  | 'google-two-step'
  | 'google-guide'

const secretLabel = (p: MailProvider) => (p === 'qq' ? '授权码' : '应用专用密码')

export function MailSettings() {
  const [editing, setEditing] = useState<MailProvider | null>(null)
  const [originalAddress, setOriginalAddress] = useState('')
  const [address, setAddress] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirmUnbindKey, setConfirmUnbindKey] = useState<string | null>(null)
  const confirmTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current !== null) window.clearTimeout(confirmTimerRef.current)
    }
  }, [])

  const accounts = useMailList<MailAccount>('settings', 'mail_accounts', 'mail-accounts-changed', (message) => {
    setError(message)
  })

  const byProvider = useMemo(
    () => ({
      qq: accounts.filter((item) => item.provider === 'qq'),
      gmail: accounts.filter((item) => item.provider === 'gmail')
    }),
    [accounts]
  )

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

  async function disconnect(item: MailAccount): Promise<void> {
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

  return (
    <div className="sec-group mail-section flex flex-col">
      <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">邮箱验证码</div>
      {error ? (
        <p className="inline-feedback error my-2 py-2 px-3 bg-[var(--glass-chip-bg)] border border-line border-l-2 border-l-current rounded-chip text-sm text-danger break-words" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mail-provider-stack">
        {PROVIDERS.map((p) => (
          <section key={p} className="list-box lg-glass-card rounded-card overflow-hidden" aria-label={providerName[p]}>
            <div className="set-row mail-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
              <div className="set-text flex-1 min-w-0 flex flex-col gap-px">
                <span className="set-label text-base font-medium text-ink whitespace-nowrap">{providerName[p]}</span>
                {!byProvider[p].length ? <span className="set-desc text-xs font-normal text-ink-3 leading-[1.45] break-words">未绑定</span> : null}
              </div>
              <div className="mail-buttons">
                {(editing !== p || originalAddress) && (p === 'gmail' || !byProvider[p].length) ? (
                  <button
                    className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                    type="button"
                    disabled={busy}
                    onClick={() => edit(p)}
                  >
                    {p === 'gmail' ? '添加 Gmail 账号' : '绑定邮箱'}
                  </button>
                ) : null}
                <button
                  className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                  type="button"
                  onClick={() =>
                    void openSetupPage(p === 'qq' ? 'qq-account' : 'google-app-passwords')
                  }
                >
                  {p === 'qq' ? '获取 QQ 授权码' : '创建应用专用密码'}
                </button>
              </div>
            </div>

            {byProvider[p].map((item) => (
              <div key={item.address} className="set-row mail-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
                <div className="set-text flex-1 min-w-0 flex flex-col gap-px">
                  <span className="set-label mail-address text-base font-medium text-ink whitespace-nowrap">{item.address}</span>
                  <span className="set-desc text-xs font-normal text-ink-3 leading-[1.45] break-words" role="status">
                    {item.status}
                  </span>
                </div>
                <div className="mail-buttons" role="group" aria-label={item.address}>
                  <button
                    className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                    type="button"
                    disabled={busy}
                    onClick={() => edit(p, item.address)}
                  >
                    重新绑定
                  </button>
                  <button
                    className={`btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip ${confirmUnbindKey === `${item.provider}:${item.address}` ? 'text-danger !border-danger/50' : 'text-ink'}`}
                    type="button"
                    disabled={busy}
                    onClick={() => void disconnect(item)}
                  >
                    {confirmUnbindKey === `${item.provider}:${item.address}` ? '确认解绑' : '解绑'}
                  </button>
                </div>
              </div>
            ))}

            <details className="mail-guide" open={editing === p}>
              <summary>{p === 'qq' ? 'QQ 邮箱绑定步骤' : 'Gmail 绑定步骤'}</summary>
              {p === 'qq' ? (
                <ol>
                  <li>
                    点「获取 QQ 授权码」，登录要绑定的 QQ 邮箱。若进入收件箱，点右上角头像，依次打开「设置 → 账号与安全」。
                  </li>
                  <li>
                    在「安全设置」中找到 IMAP 服务，点「开启服务」。开启后点「生成授权码」，按网页提示验证身份。
                  </li>
                  <li>
                    复制生成的 16 位授权码。回到 Lite 的绑定表单，填入完整邮箱地址，把授权码粘贴到「授权码」一栏，点「验证并绑定」。
                  </li>
                </ol>
              ) : (
                <ol>
                  <li>确认要绑定的 Google 账号已开启两步验证。可点下方的「两步验证设置」查看。</li>
                  <li>点「创建应用专用密码」，选择同一账号，应用名称填「DesktopHub Lite」，点「创建」。</li>
                  <li>
                    复制显示的 16 位专用密码。回到 Lite 的绑定表单，填入完整 Gmail 地址，将密码粘贴到「应用专用密码」一栏，点「验证并绑定」。
                  </li>
                </ol>
              )}
              <div className="mail-buttons">
                {p === 'gmail' ? (
                  <button
                    className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                    type="button"
                    onClick={() => void openSetupPage('google-two-step')}
                  >
                    两步验证设置
                  </button>
                ) : null}
                <button
                  className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                  type="button"
                  onClick={() => void openSetupPage(p === 'qq' ? 'qq-guide' : 'google-guide')}
                >
                  {p === 'qq' ? 'QQ 官方图文说明' : 'Google 官方帮助'}
                </button>
              </div>
            </details>

            {editing === p ? (
              <form className="mail-form" onSubmit={(e) => void save(e, p)}>
                <label className="field flex flex-col gap-1 min-w-0">
                  <span className="field-label text-sm font-medium text-ink-2 break-words">邮箱地址</span>
                  <input
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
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
                    className="control w-full min-w-0 min-h-[32px] py-1 px-2 border border-line-strong rounded-tile bg-[var(--glass-chip-bg)] text-ink text-base placeholder:text-ink-3 transition-[border-color,box-shadow,background] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:border-ink-3 focus-visible:border-accent focus-visible:bg-[var(--glass-chip-bg)] focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
                    type="password"
                    required
                    autoComplete="new-password"
                    disabled={busy}
                  />
                </label>
                <div className="mail-buttons">
                  <button
                    className="btn btn-sm btn-primary min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip !text-accent-text !bg-accent !border-transparent !font-semibold hover:enabled:!bg-accent-hover disabled:!opacity-100 disabled:!bg-[var(--glass-chip-bg)] disabled:!text-ink-3 disabled:!border-line-strong"
                    type="submit"
                    disabled={busy || !address.trim() || !secret.trim()}
                  >
                    {busy ? '正在验证收信…' : '验证并绑定'}
                  </button>
                  <button
                    className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
                    type="button"
                    disabled={busy}
                    onClick={() => edit(null)}
                  >
                    取消
                  </button>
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
