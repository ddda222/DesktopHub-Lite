//! QQ 和 Gmail 的个人收件提醒。磁盘只保留绑定信息和 IMAP 游标。
mod content;
mod inbox;

use crate::{clipboard_service, launcher, storage::Store, windows::{BAR, SETTINGS}, AppState};
use content::Content;
use inbox::Inbox;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, VecDeque},
    net::{Shutdown, TcpStream},
    sync::{Condvar, Mutex, MutexGuard},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

const FILE: &str = "mail-accounts.json";
const RETENTION: Duration = Duration::from_secs(30 * 60);
const NO_SECRET: &str = "本机缺少该邮箱凭据，请重新绑定";

#[derive(Clone, Copy, Eq, PartialEq, Ord, PartialOrd, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Provider { Qq, Gmail }

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum SetupPage { QqAccount, QqGuide, GoogleAppPasswords, GoogleTwoStep, GoogleGuide }

#[tauri::command]
pub(crate) fn open_mail_setup_page(window: WebviewWindow, page: SetupPage) -> Result<(), String> {
    require(&window, SETTINGS)?;
    launcher::launch(match page {
        SetupPage::QqAccount => "https://wx.mail.qq.com/account",
        SetupPage::QqGuide => "https://help.mail.qq.com/detail/106/985",
        SetupPage::GoogleAppPasswords => "https://myaccount.google.com/apppasswords",
        SetupPage::GoogleTwoStep => "https://myaccount.google.com/signinoptions/two-step-verification",
        SetupPage::GoogleGuide => "https://support.google.com/accounts/answer/185833?hl=zh-Hans",
    })
}

#[derive(Clone, Copy, Serialize, Deserialize)]
struct Cursor { validity: u32, last: u32 }

#[derive(Clone, Serialize, Deserialize)]
struct Binding { address: String, key: String, cursor: Cursor }

#[derive(Clone, Default, Serialize, Deserialize)]
struct Config {
    #[serde(deserialize_with = "read_bindings")]
    accounts: BTreeMap<Provider, Vec<Binding>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    retired: Vec<String>,
}

// 旧版每个服务商直接保存一个绑定。转成列表时保留凭据标识和收件游标。
fn read_bindings<'de, D: serde::Deserializer<'de>>(source: D) -> Result<BTreeMap<Provider, Vec<Binding>>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Stored { List(Vec<Binding>), Single(Binding) }
    let stored = BTreeMap::<Provider, Stored>::deserialize(source)?;
    Ok(stored.into_iter().map(|(provider, value)| {
        let entries = match value { Stored::List(entries) => entries, Stored::Single(entry) => vec![entry] };
        (provider, entries)
    }).collect())
}

impl Config {
    fn bindings(&self, provider: Provider) -> &[Binding] {
        self.accounts.get(&provider).map(Vec::as_slice).unwrap_or_default()
    }

    fn target(&self, provider: Provider, address: &str) -> Option<&Binding> {
        self.bindings(provider).iter().find(|b| provider == Provider::Qq || b.address.eq_ignore_ascii_case(address))
    }
}

/// RFC 3986 查询/片段参数安全百分号编码（避免空格/控制字符/特殊符号破坏链接）。
fn percent_encode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        let safe = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if safe {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// 根据服务商、完整账号地址、主题与发件人安全构造网页邮箱直达链接。
pub(crate) fn build_mail_web_url(
    provider: Provider,
    account_address: &str,
    subject: &str,
    sender: &str,
) -> String {
    match provider {
        Provider::Qq => "https://mail.qq.com/".to_string(),
        Provider::Gmail => {
            let auth_user = percent_encode_component(account_address.trim());
            let clean_subject: String = subject
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .filter(|c| !c.is_control())
                .take(72)
                .collect();
            let clean_sender: String = sender
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .filter(|c| !c.is_control())
                .take(48)
                .collect();
            let hash = if !clean_subject.is_empty() {
                format!(
                    "#search/{}",
                    percent_encode_component(&format!("in:anywhere {clean_subject}"))
                )
            } else if !clean_sender.is_empty() {
                format!(
                    "#search/{}",
                    percent_encode_component(&format!("in:anywhere {clean_sender}"))
                )
            } else {
                "#inbox".to_string()
            };
            format!("https://mail.google.com/mail/u/?authuser={auth_user}{hash}")
        }
    }
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Notice {
    id: String,
    provider: Provider,
    address: String,
    account_address: String,
    web_url: String,
    #[serde(flatten)]
    content: Content,
    #[serde(skip)]
    expires: Instant,
}

#[derive(Clone, Default)]
struct AccountRuntimeState {
    state: String,
    status_text: String,
    last_checked_at_ms: Option<u64>,
    last_success_at_ms: Option<u64>,
    error_summary: Option<String>,
    error_detail: Option<String>,
    transport: Option<String>,
}

#[derive(Default)]
struct Runtime {
    config: Config,
    states: BTreeMap<String, AccountRuntimeState>,
    generations: BTreeMap<String, u64>,
    sockets: BTreeMap<String, TcpStream>,
    notices: VecDeque<Notice>,
    expiring: bool,
}

pub(crate) struct Mail { inner: Mutex<Runtime>, wake: Condvar }

impl Mail {
    pub fn load(store: &Store) -> Self {
        Self { inner: Mutex::new(Runtime { config: store.read(FILE).unwrap_or_default(), ..Runtime::default() }), wake: Condvar::new() }
    }
    fn lock(&self) -> MutexGuard<'_, Runtime> { self.inner.lock().unwrap_or_else(|e| e.into_inner()) }
}

fn require(window: &WebviewWindow, label: &str) -> Result<(), String> {
    if window.label() != label { return Err("此窗口无法操作邮箱".into()); }
    Ok(())
}

fn entry(key: &str) -> Result<keyring::Entry, &'static str> {
    keyring::Entry::new("DesktopHub.Lite.Mail", key).map_err(|_| "无法访问 Windows 凭据管理器")
}

/// 只读获取已绑定 QQ 邮箱的地址与授权码，绝不修改绑定配置或验证码游标。
pub(crate) fn qq_credentials(mail: &Mail) -> Result<Vec<(String, String)>, String> {
    let bindings: Vec<(String, String)> = {
        let r = mail.lock();
        r.config
            .bindings(Provider::Qq)
            .iter()
            .map(|b| (b.address.clone(), b.key.clone()))
            .collect()
    };
    read_qq_bindings(bindings)
}

/// 直接从本地存储只读加载 QQ 邮箱凭据（不依赖运行期 Mail State），绝不修改游标或配置文件。
#[allow(dead_code)]
pub(crate) fn load_qq_credentials_from_store(store: &Store) -> Result<Vec<(String, String)>, String> {
    let cfg: Config = store.read(FILE).unwrap_or_default();
    let bindings: Vec<(String, String)> = cfg
        .bindings(Provider::Qq)
        .iter()
        .map(|b| (b.address.clone(), b.key.clone()))
        .collect();
    read_qq_bindings(bindings)
}

fn read_qq_bindings(bindings: Vec<(String, String)>) -> Result<Vec<(String, String)>, String> {
    if bindings.is_empty() {
        return Err("请先在设置中绑定 QQ 邮箱".into());
    }
    let mut out = Vec::with_capacity(bindings.len());
    for (address, key) in bindings {
        let secret = entry(&key)?
            .get_password()
            .map_err(|e| match e {
                keyring::Error::NoEntry => NO_SECRET.to_string(),
                _ => "无法读取 Windows 邮箱凭据".to_string(),
            })?;
        out.push((address, secret));
    }
    Ok(out)
}

/// 返回已绑定 QQ 邮箱的脱敏显示文本（不暴露完整邮箱号），供消费面板状态提示使用。
pub(crate) fn qq_masked_account(mail: &Mail) -> Option<String> {
    let r = mail.lock();
    let addr = r.config.bindings(Provider::Qq).first()?.address.as_str();
    Some(mask_email(addr))
}

fn mask_email(addr: &str) -> String {
    let Some((local, domain)) = addr.split_once('@') else {
        return "QQ 邮箱".into();
    };
    let chars: Vec<char> = local.chars().collect();
    let masked = if chars.len() <= 2 {
        "*".repeat(chars.len())
    } else if chars.len() <= 4 {
        format!("{}***{}", chars[0], chars[chars.len() - 1])
    } else {
        let head: String = chars[..2].iter().collect();
        let tail: String = chars[chars.len() - 2..].iter().collect();
        format!("{head}***{tail}")
    };
    format!("{masked}@{domain}")
}

fn erase(key: &str) -> Result<(), &'static str> {
    match entry(key)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("无法清理旧邮箱凭据"),
    }
}

fn persist(app: &AppHandle, r: &mut Runtime, next: Config) -> Result<(), String> {
    app.state::<AppState>().store.write(FILE, &next)?;
    r.config = next;
    Ok(())
}

// 先提交账号变更，再删除旧凭据。若两步之间退出，下次启动继续清理。
fn clean_retired(app: &AppHandle, r: &mut Runtime) {
    if r.config.retired.is_empty() { return; }
    let mut next = r.config.clone();
    next.retired.retain(|key| erase(key).is_err());
    if next.retired.len() != r.config.retired.len() { let _ = persist(app, r, next); }
}

fn changed(app: &AppHandle) { let _ = app.emit_to(BAR, "mail-notices-changed", ()); }
fn accounts_changed(app: &AppHandle) { let _ = app.emit_to(SETTINGS, "mail-accounts-changed", ()); }

fn current(r: &Runtime, provider: Provider, key: &str) -> bool {
    r.config.bindings(provider).iter().any(|b| b.key == key)
}

fn disconnect_runtime(r: &mut Runtime, provider: Provider, old: &Binding) {
    if let Some(socket) = r.sockets.remove(&old.key) { let _ = socket.shutdown(Shutdown::Both); }
    r.states.remove(&old.key);
    r.generations.remove(&old.key);
    r.notices.retain(|n| n.provider != provider || !n.address.eq_ignore_ascii_case(&old.address));
}

fn build_account_dto(provider: Provider, binding: &Binding, st: Option<&AccountRuntimeState>) -> Account {
    let default_state = "connecting";
    let state = st
        .map(|s| s.state.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(default_state)
        .to_string();
    let status = st
        .map(|s| s.status_text.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("正在连接")
        .to_string();
    Account {
        key: binding.key.clone(),
        provider,
        address: binding.address.clone(),
        state,
        status,
        last_checked_at_ms: st.and_then(|s| s.last_checked_at_ms),
        last_success_at_ms: st.and_then(|s| s.last_success_at_ms),
        error_summary: st.and_then(|s| s.error_summary.clone()),
        error_detail: st.and_then(|s| s.error_detail.clone()),
        transport: st.and_then(|s| s.transport.clone()),
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Account {
    key: String,
    provider: Provider,
    address: String,
    state: String,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_checked_at_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_success_at_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    transport: Option<String>,
}

#[tauri::command]
pub(crate) fn mail_accounts(window: WebviewWindow, mail: State<'_, Mail>) -> Result<Vec<Account>, String> {
    require(&window, SETTINGS)?;
    let r = mail.lock();
    let mut accounts = Vec::new();
    for (&provider, bindings) in &r.config.accounts {
        for b in bindings {
            accounts.push(build_account_dto(provider, b, r.states.get(&b.key)));
        }
    }
    Ok(accounts)
}

#[tauri::command]
pub(crate) async fn mail_refresh_account(
    window: WebviewWindow,
    app: AppHandle,
    account_key: String,
) -> Result<Account, String> {
    require(&window, SETTINGS)?;
    tauri::async_runtime::spawn_blocking(move || refresh_account_sync(&app, &account_key))
        .await
        .map_err(|_| "刷新邮箱任务中断".to_string())?
}

fn find_binding_by_key(r: &Runtime, account_key: &str) -> Option<(Provider, Binding)> {
    let target = account_key.trim();
    if target.is_empty() {
        return None;
    }
    for (&provider, bindings) in &r.config.accounts {
        for b in bindings {
            if b.key == target {
                return Some((provider, b.clone()));
            }
            let composite = format!(
                "{}:{}",
                match provider {
                    Provider::Qq => "qq",
                    Provider::Gmail => "gmail",
                },
                b.address
            );
            if composite.eq_ignore_ascii_case(target) || b.address.eq_ignore_ascii_case(target) {
                return Some((provider, b.clone()));
            }
        }
    }
    None
}

fn refresh_account_sync(app: &AppHandle, account_key: &str) -> Result<Account, String> {
    let mail = app.state::<Mail>();
    let (provider, binding) = {
        let mut r = mail.lock();
        let found = find_binding_by_key(&r, account_key).ok_or("未找到对应的已绑定邮箱账号")?;
        let st = r.states.entry(found.1.key.clone()).or_default();
        st.state = "connecting".into();
        st.status_text = "正在刷新测试连接".into();
        found
    };
    accounts_changed(app);

    let now_ms = now_unix_ms();
    let secret = match entry(&binding.key).and_then(|e| {
        e.get_password().map_err(|err| match err {
            keyring::Error::NoEntry => NO_SECRET,
            _ => "无法读取 Windows 邮箱凭据",
        })
    }) {
        Ok(s) => s,
        Err(msg) => {
            let dto = {
                let mut r = mail.lock();
                if !current(&r, provider, &binding.key) {
                    return Err("邮箱已解绑".into());
                }
                let st = r.states.entry(binding.key.clone()).or_default();
                st.state = "error".into();
                st.status_text = msg.into();
                st.last_checked_at_ms = Some(now_ms);
                st.error_summary = Some(msg.into());
                st.error_detail = Some("本机凭据管理器中缺少对应密码条目，请点击「重新绑定」。".into());
                build_account_dto(provider, &binding, Some(st))
            };
            accounts_changed(app);
            return Ok(dto);
        }
    };

    match Inbox::connect(provider, &binding.address, &secret) {
        Ok(inbox) => {
            let transport = inbox.transport.clone();
            let success_ms = now_unix_ms();
            let (gen, dto) = {
                let mut r = mail.lock();
                if !current(&r, provider, &binding.key) {
                    return Err("邮箱已解绑".into());
                }
                if let Some(old_sock) = r.sockets.remove(&binding.key) {
                    let _ = old_sock.shutdown(Shutdown::Both);
                }
                let next_gen = r.generations.get(&binding.key).copied().unwrap_or(0).wrapping_add(1);
                r.generations.insert(binding.key.clone(), next_gen);
                let st = r.states.entry(binding.key.clone()).or_default();
                st.state = "connected".into();
                st.status_text = format!("已连接 · {transport}");
                st.last_checked_at_ms = Some(success_ms);
                st.last_success_at_ms = Some(success_ms);
                st.error_summary = None;
                st.error_detail = None;
                st.transport = Some(transport);
                (next_gen, build_account_dto(provider, &binding, Some(st)))
            };
            mail.wake.notify_all();
            accounts_changed(app);
            spawn_worker(app.clone(), provider, binding, Some(inbox), gen);
            Ok(dto)
        }
        Err(err) => {
            let checked_ms = now_unix_ms();
            let dto = {
                let mut r = mail.lock();
                if !current(&r, provider, &binding.key) {
                    return Err("邮箱已解绑".into());
                }
                let st = r.states.entry(binding.key.clone()).or_default();
                st.state = "error".into();
                st.status_text = err.summary.clone();
                st.last_checked_at_ms = Some(checked_ms);
                st.error_summary = Some(err.summary.clone());
                st.error_detail = Some(err.detail.clone());
                st.transport = Some(err.transport.clone());
                build_account_dto(provider, &binding, Some(st))
            };
            accounts_changed(app);
            Ok(dto)
        }
    }
}

#[tauri::command]
pub(crate) async fn bind_mail_account(window: WebviewWindow, app: AppHandle, provider: Provider, address: String, secret: String) -> Result<(), String> {
    require(&window, SETTINGS)?;
    tauri::async_runtime::spawn_blocking(move || bind(&app, provider, address, secret)).await.map_err(|_| "绑定任务中断")?
}

fn bind(app: &AppHandle, provider: Provider, address: String, secret: String) -> Result<(), String> {
    let address = address.trim().to_owned();
    if !address.contains('@') || address.len() > 320 || address.chars().any(char::is_whitespace) {
        return Err("请输入完整邮箱地址".into());
    }
    let secret = secret.trim().replace(' ', "");
    if secret.is_empty() || secret.len() > 256 || secret.chars().any(char::is_control) {
        return Err(String::from("请输入邮箱授权码或应用专用密码"));
    }
    let mail = app.state::<Mail>();
    let expected = mail.lock().config.target(provider, &address).map(|b| b.key.clone());
    let inbox = Inbox::connect(provider, &address, &secret)
        .map_err(|err| format!("{}（{}）", err.summary, err.detail))?;
    let mut r = mail.lock();
    let old = r.config.target(provider, &address).cloned();
    if old.as_ref().map(|b| &b.key) != expected.as_ref() { return Err("邮箱设置已变化，请重新绑定".into()); }
    let cursor = old.as_ref().filter(|b| b.address.eq_ignore_ascii_case(&address) && b.cursor.validity == inbox.baseline.validity)
        .map(|b| b.cursor).unwrap_or(inbox.baseline);
    let key = uuid::Uuid::new_v4().to_string();
    let binding = Binding { address, key: key.clone(), cursor };
    let mut next = r.config.clone();
    let bindings = next.accounts.entry(provider).or_default();
    if let Some(previous) = &old {
        let slot = bindings.iter_mut().find(|b| b.key == previous.key).ok_or("邮箱设置已变化，请重试")?;
        *slot = binding.clone();
        next.retired.push(previous.key.clone());
    } else {
        bindings.push(binding.clone());
    }
    entry(&key)?.set_password(&secret).map_err(|_| "无法保存邮箱凭据")?;
    if let Err(error) = persist(app, &mut r, next) {
        erase(&key)?;
        return Err(error);
    }
    if let Some(previous) = &old { disconnect_runtime(&mut r, provider, previous); }
    clean_retired(app, &mut r);
    let transport = inbox.transport.clone();
    let now_ms = now_unix_ms();
    let next_gen = r.generations.get(&binding.key).copied().unwrap_or(0).wrapping_add(1);
    r.generations.insert(binding.key.clone(), next_gen);
    r.states.insert(
        binding.key.clone(),
        AccountRuntimeState {
            state: "connected".into(),
            status_text: format!("已连接 · {transport}"),
            last_checked_at_ms: Some(now_ms),
            last_success_at_ms: Some(now_ms),
            error_summary: None,
            error_detail: None,
            transport: Some(transport),
        },
    );
    drop(r);
    mail.wake.notify_all();
    changed(app);
    accounts_changed(app);
    spawn_worker(app.clone(), provider, binding, Some(inbox), next_gen);
    Ok(())
}

#[tauri::command]
pub(crate) fn unbind_mail_account(window: WebviewWindow, app: AppHandle, provider: Provider, address: Option<String>) -> Result<(), String> {
    require(&window, SETTINGS)?;
    let mail = app.state::<Mail>();
    let mut r = mail.lock();
    let mut next = r.config.clone();
    let Some(bindings) = next.accounts.get_mut(&provider) else { return Ok(()) };
    // 兼容旧界面的单账号解绑，多账号时必须明确指定地址。
    let index = match address {
        Some(address) => bindings.iter().position(|b| b.address.eq_ignore_ascii_case(&address)),
        None if bindings.len() == 1 => Some(0),
        None => return Err("请选择要解绑的邮箱".into()),
    };
    let Some(index) = index else { return Ok(()) };
    let old = bindings.remove(index);
    if bindings.is_empty() { next.accounts.remove(&provider); }
    next.retired.push(old.key.clone());
    persist(&app, &mut r, next)?;
    disconnect_runtime(&mut r, provider, &old);
    clean_retired(&app, &mut r);
    let pending = r.config.retired.contains(&old.key);
    drop(r);
    mail.wake.notify_all();
    accounts_changed(&app);
    changed(&app);
    if pending { return Err("已断开收信，系统凭据清理将在下次启动时重试".into()); }
    Ok(())
}

#[tauri::command]
pub(crate) fn mail_notices(window: WebviewWindow, mail: State<'_, Mail>) -> Result<Vec<Notice>, String> {
    require(&window, BAR)?;
    Ok(mail.lock().notices.iter().rev().filter(|n| n.expires > Instant::now()).cloned().collect())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Action { CopyCode, Dismiss }

#[tauri::command]
pub(crate) fn mail_action(window: WebviewWindow, app: AppHandle, id: String, action: Action) -> Result<(), String> {
    require(&window, BAR)?;
    enum PendingAction {
        Dismissed,
        CopyText(String),
    }
    // 先在互斥锁内提取验证码后立即释放锁，避免剪贴板写入等外部系统调用阻塞邮件轮询锁。
    let pending = {
        let mail = app.state::<Mail>();
        let mut r = mail.lock();
        let pos = r.notices.iter().position(|n| n.id == id && n.expires > Instant::now()).ok_or("这条邮件提醒已过期")?;
        match action {
            Action::Dismiss => {
                r.notices.remove(pos);
                PendingAction::Dismissed
            }
            Action::CopyCode => {
                let code = r.notices[pos].content.code.clone().ok_or("未识别到验证码")?;
                PendingAction::CopyText(code)
            }
        }
    };
    match pending {
        PendingAction::Dismissed => {
            changed(&app);
            Ok(())
        }
        // 使用静默复制避免触发通用复制回执，交由收起态展示专属「验证码 xxx 已复制」锁宽回执。
        PendingAction::CopyText(text) => clipboard_service::copy_plain_text_silent(&text),
    }
}

pub(crate) fn start(app: AppHandle) {
    let mail = app.state::<Mail>();
    let mut r = mail.lock();
    clean_retired(&app, &mut r);
    let mut to_spawn = Vec::new();
    let pairs: Vec<(Provider, Binding)> = r
        .config
        .accounts
        .iter()
        .flat_map(|(&provider, bindings)| bindings.iter().cloned().map(move |b| (provider, b)))
        .collect();
    for (provider, b) in pairs {
        let gen = r.generations.get(&b.key).copied().unwrap_or(0).wrapping_add(1);
        r.generations.insert(b.key.clone(), gen);
        to_spawn.push((provider, b, gen));
    }
    drop(r);
    for (provider, b, gen) in to_spawn {
        spawn_worker(app.clone(), provider, b, None, gen);
    }
}

fn expire_notices(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            let next = {
                let mail = app.state::<Mail>();
                let mut r = mail.lock();
                let count = r.notices.len();
                r.notices.retain(|n| n.expires > Instant::now());
                if r.notices.len() != count { changed(&app); }
                let Some(n) = r.notices.front() else { r.expiring = false; return };
                n.expires.saturating_duration_since(Instant::now())
            };
            tokio::time::sleep(next).await;
        }
    });
}

fn commit(app: &AppHandle, provider: Provider, binding: &mut Binding, cursor: Cursor, content: Option<Content>) -> Result<(), &'static str> {
    let mail = app.state::<Mail>();
    let mut r = mail.lock();
    let mut next = r.config.clone();
    let stored = next.accounts.get_mut(&provider).and_then(|bindings|
        bindings.iter_mut().find(|b| b.key == binding.key)).ok_or("邮箱已解绑")?;
    stored.cursor = cursor;
    persist(app, &mut r, next).map_err(|_| "无法保存收件进度")?;
    binding.cursor = cursor;
    if let Some(content) = content {
        if r.notices.len() >= 32 { r.notices.pop_front(); }
        let web_url = build_mail_web_url(
            provider,
            &binding.address,
            content.subject(),
            content.sender(),
        );
        r.notices.push_back(Notice {
            id: format!("{}-{}-{}", binding.key, cursor.validity, cursor.last),
            provider,
            address: binding.address.clone(),
            account_address: binding.address.clone(),
            web_url,
            content,
            expires: Instant::now() + RETENTION,
        });
        if !r.expiring { r.expiring = true; expire_notices(app.clone()); }
        drop(r);
        changed(app);
    }
    Ok(())
}

fn is_active_generation(r: &Runtime, provider: Provider, key: &str, gen: u64) -> bool {
    current(r, provider, key) && r.generations.get(key).copied() == Some(gen)
}

fn update_connected_state(
    app: &AppHandle,
    provider: Provider,
    key: &str,
    gen: u64,
    status_text: &str,
    transport: Option<&str>,
) -> bool {
    let mail = app.state::<Mail>();
    let mut r = mail.lock();
    if !is_active_generation(&r, provider, key, gen) {
        return false;
    }
    let now_ms = now_unix_ms();
    let st = r.states.entry(key.to_owned()).or_default();
    let changed_flag = st.state != "connected"
        || st.status_text != status_text
        || st.error_summary.is_some()
        || st.error_detail.is_some()
        || (transport.is_some() && st.transport.as_deref() != transport);
    st.state = "connected".into();
    st.status_text = status_text.to_owned();
    st.last_checked_at_ms = Some(now_ms);
    st.last_success_at_ms = Some(now_ms);
    st.error_summary = None;
    st.error_detail = None;
    if let Some(t) = transport {
        st.transport = Some(t.to_owned());
    }
    if changed_flag {
        drop(r);
        accounts_changed(app);
    }
    true
}

fn update_connecting_state(app: &AppHandle, provider: Provider, key: &str, gen: u64, value: &str) -> bool {
    let mail = app.state::<Mail>();
    let mut r = mail.lock();
    if !is_active_generation(&r, provider, key, gen) {
        return false;
    }
    let st = r.states.entry(key.to_owned()).or_default();
    let changed_flag = st.state != "connecting" || st.status_text != value;
    st.state = "connecting".into();
    st.status_text = value.to_owned();
    if changed_flag {
        drop(r);
        accounts_changed(app);
    }
    true
}

fn update_error_state(
    app: &AppHandle,
    provider: Provider,
    key: &str,
    gen: u64,
    summary: &str,
    detail: &str,
    transport: Option<&str>,
    status_text: &str,
) -> bool {
    let mail = app.state::<Mail>();
    let mut r = mail.lock();
    if !is_active_generation(&r, provider, key, gen) {
        return false;
    }
    let now_ms = now_unix_ms();
    let st = r.states.entry(key.to_owned()).or_default();
    st.state = "error".into();
    st.status_text = status_text.to_owned();
    st.last_checked_at_ms = Some(now_ms);
    st.error_summary = Some(summary.to_owned());
    st.error_detail = Some(detail.to_owned());
    if let Some(t) = transport {
        st.transport = Some(t.to_owned());
    }
    drop(r);
    accounts_changed(app);
    true
}

fn wait_current(app: &AppHandle, provider: Provider, key: &str, gen: u64, seconds: u64) -> bool {
    let mail = app.state::<Mail>();
    let (r, _) = mail
        .wake
        .wait_timeout_while(mail.lock(), Duration::from_secs(seconds), |r| {
            is_active_generation(r, provider, key, gen)
        })
        .unwrap_or_else(|e| e.into_inner());
    is_active_generation(&r, provider, key, gen)
}

fn synchronize(
    app: &AppHandle,
    provider: Provider,
    binding: &mut Binding,
    mut inbox: Inbox,
    use_idle: &mut bool,
    backoff: &mut u64,
    gen: u64,
) -> Result<(), &'static str> {
    let mail = app.state::<Mail>();
    {
        let mut r = mail.lock();
        if !is_active_generation(&r, provider, &binding.key, gen) {
            return Ok(());
        }
        r.sockets.insert(binding.key.clone(), inbox.socket.try_clone().map_err(|_| "无法监听收信连接")?);
    }
    let transport = inbox.transport.clone();
    if binding.cursor.validity != inbox.baseline.validity {
        commit(app, provider, binding, inbox.baseline, None)?;
    }
    loop {
        if !is_active_generation(&mail.lock(), provider, &binding.key, gen) {
            return Ok(());
        }
        let uids = inbox.new_uids(binding)?;
        for uid in uids {
            let content = inbox.get(uid)?;
            let cursor = Cursor { validity: binding.cursor.validity, last: uid };
            commit(app, provider, binding, cursor, content)?;
        }
        *backoff = 5;
        if inbox.idle && *use_idle {
            let label = format!("正在监听新邮件 · {transport}");
            if !update_connected_state(app, provider, &binding.key, gen, &label, Some(&transport)) {
                return Ok(());
            }
            if let Err(e) = inbox.wait() {
                if e == inbox::IDLE_REFUSED { *use_idle = false; }
                return Err(e);
            }
        } else {
            let label = format!("每 30 秒检查新邮件 · {transport}");
            if !update_connected_state(app, provider, &binding.key, gen, &label, Some(&transport))
                || !wait_current(app, provider, &binding.key, gen, 30)
            {
                return Ok(());
            }
        }
    }
}

fn spawn_worker(app: AppHandle, provider: Provider, mut binding: Binding, mut initial: Option<Inbox>, gen: u64) {
    if let Err(error) = std::thread::Builder::new()
        .name("mail-worker".into())
        .spawn(move || {
            let mut backoff = 5;
            let mut use_idle = true;
            loop {
                let first_inbox = initial.take();
                if first_inbox.is_none()
                    && !update_connecting_state(&app, provider, &binding.key, gen, "正在连接")
                {
                    break;
                }
                let (inbox, transport_opt) = match first_inbox {
                    Some(i) => {
                        let t = i.transport.clone();
                        (i, Some(t))
                    }
                    None => {
                        let secret = match entry(&binding.key).and_then(|e| {
                            e.get_password().map_err(|err| match err {
                                keyring::Error::NoEntry => NO_SECRET,
                                _ => "无法读取 Windows 邮箱凭据",
                            })
                        }) {
                            Ok(s) => s,
                            Err(err) => {
                                update_error_state(
                                    &app,
                                    provider,
                                    &binding.key,
                                    gen,
                                    err,
                                    "无法从 Windows 凭据管理器读取该账号密码，请重新绑定。",
                                    None,
                                    err,
                                );
                                break;
                            }
                        };
                        match Inbox::connect(provider, &binding.address, &secret) {
                            Ok(i) => {
                                let t = i.transport.clone();
                                (i, Some(t))
                            }
                            Err(err) => {
                                let mail = app.state::<Mail>();
                                {
                                    let mut r = mail.lock();
                                    if !is_active_generation(&r, provider, &binding.key, gen) {
                                        break;
                                    }
                                    r.sockets.remove(&binding.key);
                                }
                                if err.is_auth_failure {
                                    update_error_state(
                                        &app,
                                        provider,
                                        &binding.key,
                                        gen,
                                        &err.summary,
                                        &err.detail,
                                        Some(&err.transport),
                                        &err.summary,
                                    );
                                    break;
                                }
                                let status_line = format!("{}，{backoff} 秒后重试", err.summary);
                                update_error_state(
                                    &app,
                                    provider,
                                    &binding.key,
                                    gen,
                                    &err.summary,
                                    &err.detail,
                                    Some(&err.transport),
                                    &status_line,
                                );
                                if !wait_current(&app, provider, &binding.key, gen, backoff) {
                                    break;
                                }
                                backoff = (backoff * 2).min(300);
                                continue;
                            }
                        }
                    }
                };

                let Err(error) = synchronize(&app, provider, &mut binding, inbox, &mut use_idle, &mut backoff, gen) else {
                    break;
                };
                let mail = app.state::<Mail>();
                {
                    let mut r = mail.lock();
                    if !is_active_generation(&r, provider, &binding.key, gen) {
                        break;
                    }
                    r.sockets.remove(&binding.key);
                }
                if error == inbox::AUTH || error == NO_SECRET {
                    update_error_state(&app, provider, &binding.key, gen, error, error, transport_opt.as_deref(), error);
                    break;
                }
                let status_line = format!("{error}，{backoff} 秒后重试");
                update_error_state(
                    &app,
                    provider,
                    &binding.key,
                    gen,
                    error,
                    &format!("收信会话中断：{error}"),
                    transport_opt.as_deref(),
                    &status_line,
                );
                if !wait_current(&app, provider, &binding.key, gen, backoff) {
                    break;
                }
                backoff = (backoff * 2).min(300);
            }
        })
    {
        crate::log_warn!("[mail] 启动收信监听线程失败：{error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notice_serializes_without_links_and_action_rejects_link_variants() {
        let notice = Notice {
            id: "k-1-2".into(),
            provider: Provider::Gmail,
            address: "me@example.com".into(),
            account_address: "me@example.com".into(),
            web_url: build_mail_web_url(Provider::Gmail, "me@example.com", "Verification code is 123456", "Auth <a@b.com>"),
            content: content::extract(
                b"From: Auth <a@b.com>\r\nSubject: Verification code is 123456\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nhttps://example.com",
                true,
            ),
            expires: Instant::now() + Duration::from_secs(60),
        };
        let value = serde_json::to_value(&notice).unwrap();
        assert_eq!(value.get("code").and_then(|v| v.as_str()), Some("123456"));
        assert_eq!(value.get("accountAddress").and_then(|v| v.as_str()), Some("me@example.com"));
        assert!(value.get("webUrl").and_then(|v| v.as_str()).is_some_and(|u| u.starts_with("https://mail.google.com/mail/u/?authuser=me%40example.com#search/")));
        assert!(value.get("links").is_none());

        assert!(matches!(serde_json::from_str::<Action>(r#""copy-code""#), Ok(Action::CopyCode)));
        assert!(matches!(serde_json::from_str::<Action>(r#""dismiss""#), Ok(Action::Dismiss)));
        assert!(serde_json::from_str::<Action>(r#""copy-link""#).is_err());
        assert!(serde_json::from_str::<Action>(r#""open-link""#).is_err());
    }

    #[test]
    fn build_mail_web_url_handles_multi_gmail_and_qq() {
        let g1 = build_mail_web_url(
            Provider::Gmail,
            "alice.one@example.com",
            "账单通知 #12 & 确认",
            "Billing <bill@example.com>",
        );
        assert!(g1.starts_with("https://mail.google.com/mail/u/?authuser=alice.one%40example.com#search/"));
        assert!(!g1.contains(' ') && !g1.contains('\n') && !g1.contains('\r'));

        let g2 = build_mail_web_url(Provider::Gmail, "bob.two@example.com", "", "");
        assert_eq!(g2, "https://mail.google.com/mail/u/?authuser=bob.two%40example.com#inbox");

        assert_eq!(build_mail_web_url(Provider::Qq, "10001@qq.com", "hi", "a"), "https://mail.qq.com/");
    }
}
