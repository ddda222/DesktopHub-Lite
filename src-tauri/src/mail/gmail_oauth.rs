//! Google Desktop OAuth 2.0 环回 PKCE 授权流与凭据管理器隔离存储。
//! 严格限定最小只读权限 `gmail.readonly`，严禁在日志或错误文本中输出任何令牌或密钥。

use super::{entry, gmail_api, inbox, NO_SECRET};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use regex::Regex;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fmt,
    sync::OnceLock,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::watch,
};

/// 严格最小只读 Gmail OAuth Scope（不含发信、删除、修改或标已读权限）。
pub(crate) const GMAIL_READONLY_SCOPE: &str = "https://www.googleapis.com/auth/gmail.readonly";
/// 独立存于 Windows 凭据管理器 `"DesktopHub.Lite.Mail"` 下的客户端配置键名。
pub(super) const OAUTH_CLIENT_CRED_KEY: &str = "gmail-oauth-client";
pub(super) const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
pub(super) const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
pub(super) const LOOPBACK_CALLBACK_PATH: &str = "/oauth/callback";
pub(super) const LOOPBACK_TIMEOUT_SECS: u64 = 180;
/// 提前 120 秒静默刷新即将过期的访问令牌。
pub(super) const TOKEN_REFRESH_LEAD_SECS: u64 = 120;

const MAX_CALLBACK_REQUEST_BYTES: usize = 8192;
const SINGLE_CONN_READ_TIMEOUT: Duration = Duration::from_secs(5);
const GOOGLE_CLIENT_ID_SUFFIX: &str = ".apps.googleusercontent.com";

pub(crate) const MSG_OAUTH_REVOKED: &str = "OAuth 授权已失效，请重新授权";
pub(crate) const MSG_OAUTH_CLIENT_INVALID: &str = "OAuth 客户端配置无效，请检查 Client ID / Secret";
pub(crate) const MSG_OAUTH_CLIENT_MISSING: &str = "请先配置 Google OAuth 客户端（Client ID / JSON）";

/// Google Desktop OAuth 客户端凭据（仅存 Windows 凭据管理器，禁止 Debug 打印密钥）。
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct OAuthClientConfig {
    pub client_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_secret: Option<String>,
}

impl fmt::Debug for OAuthClientConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OAuthClientConfig")
            .field("client_id", &mask_client_id(&self.client_id))
            .field(
                "client_secret",
                &self.client_secret.as_ref().map(|_| "<redacted>"),
            )
            .finish()
    }
}

/// 单个 Gmail OAuth 账号的令牌包（仅存 Windows 凭据管理器，禁止 Debug 打印令牌）。
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct OAuthTokenBundle {
    pub refresh_token: String,
    pub access_token: String,
    pub expires_at_unix: u64,
}

impl fmt::Debug for OAuthTokenBundle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OAuthTokenBundle")
            .field("refresh_token", &"<redacted>")
            .field("access_token", &"<redacted>")
            .field("expires_at_unix", &self.expires_at_unix)
            .finish()
    }
}

impl OAuthTokenBundle {
    /// 判断访问令牌是否已过期或即将在提前窗口（120 秒）内过期。
    pub(super) fn needs_refresh(&self, now_unix: u64) -> bool {
        self.access_token.trim().is_empty()
            || now_unix.saturating_add(TOKEN_REFRESH_LEAD_SECS) >= self.expires_at_unix
    }
}

/// 回传给设置页的脱敏 OAuth 客户端状态（绝不包含 `client_secret` 明文）。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GmailOAuthConfigStatus {
    pub configured: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_id_preview: Option<String>,
    pub has_client_secret: bool,
    pub auth_in_progress: bool,
}

/// OAuth 令牌请求结构化错误（严格脱敏）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct OAuthTokenError {
    pub summary: String,
    pub detail: String,
    pub is_auth_failure: bool,
    pub transport: String,
}

impl OAuthTokenError {
    fn new(
        summary: impl Into<String>,
        detail: impl Into<String>,
        is_auth_failure: bool,
        transport: impl Into<String>,
    ) -> Self {
        Self {
            summary: summary.into(),
            detail: detail.into(),
            is_auth_failure,
            transport: transport.into(),
        }
    }
}

/// 综合脱敏 OAuth / Gmail API 错误文本：清除已知明文与 Base64 变体，并兜底清除 Bearer、令牌键值与代理账密 URL。
pub(crate) fn sanitize_oauth_error(raw: &str, secrets: &[&str]) -> String {
    let mut cleaned = inbox::sanitize_mail_error_text(raw, secrets);
    static BEARER_RE: OnceLock<Regex> = OnceLock::new();
    static TOKEN_KV_RE: OnceLock<Regex> = OnceLock::new();
    static URL_CRED_RE: OnceLock<Regex> = OnceLock::new();

    let bearer_re = BEARER_RE
        .get_or_init(|| Regex::new(r"(?i)\bBearer\s+[A-Za-z0-9._\-~+/]+=*").unwrap());
    let token_kv_re = TOKEN_KV_RE.get_or_init(|| {
        Regex::new(r##"(?i)\b(access_token|refresh_token|client_secret|id_token|code_verifier)\s*[=:]\s*"?[^&\s"',}]+"?"##)
            .unwrap()
    });
    let url_cred_re =
        URL_CRED_RE.get_or_init(|| Regex::new(r"(?i)https?://[^/\s:@]+:[^/\s@]+@").unwrap());

    cleaned = bearer_re
        .replace_all(&cleaned, "Bearer [REDACTED]")
        .into_owned();
    cleaned = token_kv_re
        .replace_all(&cleaned, "$1=[REDACTED]")
        .into_owned();
    cleaned = url_cred_re
        .replace_all(&cleaned, "http://[REDACTED]@")
        .into_owned();
    // 兜底截断（正则替换可能略微改变长度）
    if cleaned.chars().count() > 480 {
        let mut out: String = cleaned.chars().take(479).collect();
        out.push('…');
        out
    } else {
        cleaned
    }
}

/// 脱敏展示 Google Client ID，保留少量前缀与 `.apps.googleusercontent.com` 后缀。
pub(crate) fn mask_client_id(client_id: &str) -> String {
    let trimmed = client_id.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Some(prefix) = trimmed.strip_suffix(GOOGLE_CLIENT_ID_SUFFIX) {
        let head: String = prefix.chars().take(8).collect();
        if prefix.chars().count() <= 8 {
            return format!("{head}{GOOGLE_CLIENT_ID_SUFFIX}");
        }
        return format!("{head}…{GOOGLE_CLIENT_ID_SUFFIX}");
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 12 {
        return "***".into();
    }
    let head: String = chars[..6].iter().collect();
    let tail: String = chars[chars.len() - 6..].iter().collect();
    format!("{head}…{tail}")
}

/// 校验手动输入或 JSON 解析后的 Google OAuth 客户端参数。
pub(super) fn validate_oauth_client(
    client_id: &str,
    client_secret: Option<&str>,
) -> Result<OAuthClientConfig, String> {
    let id = client_id.trim();
    if id.is_empty() {
        return Err("请输入 Google OAuth Client ID".into());
    }
    if !(10..=256).contains(&id.len())
        || id.chars().any(|c| c.is_whitespace() || c.is_control())
        || !id.ends_with(GOOGLE_CLIENT_ID_SUFFIX)
    {
        return Err("Client ID 格式无效，应以 .apps.googleusercontent.com 结尾".into());
    }
    let secret = client_secret
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| -> Result<String, String> {
            if s.len() > 256 || s.chars().any(|c| c.is_whitespace() || c.is_control()) {
                return Err("Client Secret 格式无效，请检查是否误含换行或空格".into());
            }
            Ok(s.to_owned())
        })
        .transpose()?;
    Ok(OAuthClientConfig {
        client_id: id.to_owned(),
        client_secret: secret,
    })
}

/// 解析 Google Cloud 下载的 `client_secret_*.json`（支持 `installed`、`web` 与平铺结构）。
/// 错误提示严禁回显原始 JSON 内容或 `client_secret`。
pub(super) fn parse_google_oauth_client_json(raw: &str) -> Result<OAuthClientConfig, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请先粘贴 client_secret JSON 内容".into());
    }
    let value: serde_json::Value = serde_json::from_str(trimmed)
        .map_err(|_| "JSON 格式无效，请粘贴完整的 Google OAuth 客户端 JSON 文件内容".to_string())?;
    let node = value
        .get("installed")
        .or_else(|| value.get("web"))
        .unwrap_or(&value);
    let Some(obj) = node.as_object() else {
        return Err("OAuth JSON 结构无效，缺少 installed / web 配置对象".into());
    };
    let client_id = obj
        .get("client_id")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| "OAuth JSON 缺少 client_id 字段".to_string())?;
    let client_secret = obj
        .get("client_secret")
        .and_then(serde_json::Value::as_str);
    validate_oauth_client(client_id, client_secret)
}

pub(super) fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 读取独立保存的 OAuth 客户端配置（不存在时返回 `Ok(None)`）。
pub(super) fn load_oauth_client_config() -> Result<Option<OAuthClientConfig>, String> {
    match entry(OAUTH_CLIENT_CRED_KEY)?.get_password() {
        Ok(raw) => {
            let cfg: OAuthClientConfig = serde_json::from_str(&raw)
                .map_err(|_| "本机 OAuth 客户端配置已损坏，请重新保存".to_string())?;
            Ok(Some(cfg))
        }
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("无法读取 Windows OAuth 客户端凭据".into()),
    }
}

/// 保存 OAuth 客户端配置到 Windows 凭据管理器（绝不写入 `mail-accounts.json`）。
pub(super) fn save_oauth_client_config(cfg: &OAuthClientConfig) -> Result<(), String> {
    let serialized =
        serde_json::to_string(cfg).map_err(|_| "无法序列化 OAuth 客户端配置".to_string())?;
    entry(OAUTH_CLIENT_CRED_KEY)?
        .set_password(&serialized)
        .map_err(|_| "无法保存 OAuth 客户端配置到 Windows 凭据管理器".to_string())
}

/// 清除 Windows 凭据管理器中的 OAuth 客户端配置。
pub(super) fn clear_oauth_client_config() -> Result<(), String> {
    match entry(OAUTH_CLIENT_CRED_KEY)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("无法清除 Windows 凭据管理器中的 OAuth 客户端配置".into()),
    }
}

/// 从 Windows 凭据管理器读取指定 OAuth 账号的令牌包。
pub(super) fn load_token_bundle(cred_key: &str) -> Result<OAuthTokenBundle, String> {
    let raw = entry(cred_key)?
        .get_password()
        .map_err(|e| match e {
            keyring::Error::NoEntry => NO_SECRET.to_string(),
            _ => "无法读取 Windows OAuth 令牌凭据".to_string(),
        })?;
    serde_json::from_str(&raw).map_err(|_| "本机 OAuth 令牌已损坏，请重新授权".to_string())
}

/// 将 OAuth 令牌包写入 Windows 凭据管理器。
pub(super) fn save_token_bundle(cred_key: &str, bundle: &OAuthTokenBundle) -> Result<(), String> {
    let serialized =
        serde_json::to_string(bundle).map_err(|_| "无法序列化 OAuth 令牌".to_string())?;
    entry(cred_key)?
        .set_password(&serialized)
        .map_err(|_| "无法保存 OAuth 令牌到 Windows 凭据管理器".to_string())
}

/// 抽取指定数量的 CSPRNG 随机字节（每 UUID v4 剔除固定的版本/变体位所在字节，保留 14 字节纯随机熵）。
fn random_entropy_bytes(count: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(count);
    while out.len() < count {
        let bytes = *uuid::Uuid::new_v4().as_bytes();
        // RFC 4122 UUID v4 的字节 6（高 4 位版本）和字节 8（高 2 位变体）包含固定位，直接跳过保留纯随机字节。
        for (idx, &b) in bytes.iter().enumerate() {
            if idx == 6 || idx == 8 {
                continue;
            }
            out.push(b);
            if out.len() == count {
                break;
            }
        }
    }
    out
}

/// 生成符合 RFC 7636 的高熵 PKCE `code_verifier`（48 随机字节 -> 64 字符 URL-safe Base64 无填充）。
pub(super) fn generate_pkce_verifier() -> String {
    URL_SAFE_NO_PAD.encode(random_entropy_bytes(48))
}

/// 生成防 CSRF 高熵 `state`（24 随机字节 -> 32 字符 URL-safe Base64 无填充）。
pub(super) fn generate_oauth_state() -> String {
    URL_SAFE_NO_PAD.encode(random_entropy_bytes(24))
}

/// 计算 PKCE S256 `code_challenge = BASE64URL_NO_PAD(SHA256(code_verifier))`。
pub(super) fn pkce_code_challenge(code_verifier: &str) -> String {
    let digest = Sha256::digest(code_verifier.as_bytes());
    URL_SAFE_NO_PAD.encode(digest)
}

/// 构造 Google Desktop OAuth 2.0 授权 URL（严格限定 `gmail.readonly` 只读权限）。
pub(super) fn build_authorize_url(
    client_id: &str,
    redirect_uri: &str,
    state: &str,
    code_challenge: &str,
    login_hint: Option<&str>,
) -> Result<String, String> {
    let mut url =
        Url::parse(GOOGLE_AUTH_URL).map_err(|_| "无法构造 Google OAuth 授权地址".to_string())?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs
            .append_pair("client_id", client_id.trim())
            .append_pair("redirect_uri", redirect_uri.trim())
            .append_pair("response_type", "code")
            .append_pair("scope", GMAIL_READONLY_SCOPE)
            .append_pair("access_type", "offline")
            .append_pair("prompt", "consent")
            .append_pair("code_challenge", code_challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("state", state);
        if let Some(hint) = login_hint.map(str::trim).filter(|s| !s.is_empty()) {
            pairs.append_pair("login_hint", hint);
        }
    }
    Ok(url.into())
}

/// 恒定时间字节比较，降低 `state` 时序侧信道风险。
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum LoopbackParseResult {
    IgnoreNotFound,
    Success { code: String },
    Rejected {
        user_message: String,
        html_title: &'static str,
        html_detail: &'static str,
    },
}

/// 解析本机环回 HTTP GET 回调请求（纯函数，便于离线完整覆盖边界条件）。
pub(super) fn parse_loopback_callback_request(
    raw: &[u8],
    expected_state: &str,
) -> LoopbackParseResult {
    let text = String::from_utf8_lossy(raw);
    let first_line = text.lines().next().unwrap_or("").trim();
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    if !method.eq_ignore_ascii_case("GET") || !target.starts_with('/') {
        return LoopbackParseResult::IgnoreNotFound;
    }
    let Ok(parsed) = Url::parse(&format!("http://127.0.0.1{target}")) else {
        return LoopbackParseResult::IgnoreNotFound;
    };
    if parsed.path() != LOOPBACK_CALLBACK_PATH {
        return LoopbackParseResult::IgnoreNotFound;
    }

    let mut code: Option<String> = None;
    let mut state: Option<String> = None;
    let mut error: Option<String> = None;
    let mut error_desc: Option<String> = None;
    for (k, v) in parsed.query_pairs() {
        match k.as_ref() {
            "code" if !v.is_empty() => code = Some(v.into_owned()),
            "state" => state = Some(v.into_owned()),
            "error" if !v.is_empty() => error = Some(v.into_owned()),
            "error_description" if !v.is_empty() => error_desc = Some(v.into_owned()),
            _ => {}
        }
    }

    if let Some(err_code) = error {
        if err_code.eq_ignore_ascii_case("access_denied") {
            return LoopbackParseResult::Rejected {
                user_message: "已取消 Google 授权（用户拒绝权限）".into(),
                html_title: "已取消授权",
                html_detail: "你已拒绝本次 Gmail 只读授权，可以关闭此标签页返回 DesktopHub Lite。",
            };
        }
        let safe_code = sanitize_oauth_error(&err_code, &[]);
        let safe_desc = error_desc
            .as_deref()
            .map(|d| sanitize_oauth_error(d, &[]))
            .filter(|s| !s.is_empty());
        let user_message = match safe_desc {
            Some(desc) => format!("Google 授权失败（{safe_code}：{desc}）"),
            None => format!("Google 授权失败（{safe_code}）"),
        };
        return LoopbackParseResult::Rejected {
            user_message,
            html_title: "授权未完成",
            html_detail: "Google 返回了授权错误，请关闭此标签页并返回 DesktopHub Lite 查看详情。",
        };
    }

    let Some(got_state) = state else {
        return LoopbackParseResult::Rejected {
            user_message: "OAuth 回调缺少 state 校验参数，已拒绝".into(),
            html_title: "安全校验失败",
            html_detail: "回调缺少防伪校验参数，请关闭此标签页后在 DesktopHub Lite 中重新发起授权。",
        };
    };
    if !constant_time_eq(got_state.as_bytes(), expected_state.as_bytes()) {
        return LoopbackParseResult::Rejected {
            user_message: "OAuth 回调 state 校验不匹配，已拒绝".into(),
            html_title: "安全校验失败",
            html_detail: "回调校验标识不一致，请关闭此标签页后在 DesktopHub Lite 中重新发起授权。",
        };
    }

    let Some(auth_code) = code.map(|c| c.trim().to_owned()).filter(|c| !c.is_empty()) else {
        return LoopbackParseResult::Rejected {
            user_message: "OAuth 回调缺少授权码（code）".into(),
            html_title: "授权未完成",
            html_detail: "未收到有效的授权码，请关闭此标签页后重试。",
        };
    };
    LoopbackParseResult::Success { code: auth_code }
}

fn escape_html(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// 生成清爽简洁的中文环回授权回执 HTML 响应。
pub(super) fn build_loopback_html_response(
    status_line: &str,
    title: &str,
    body: &str,
    is_ok: bool,
) -> Vec<u8> {
    let accent = if is_ok { "#10b981" } else { "#ef4444" };
    let symbol = if is_ok { "✓" } else { "!" };
    let html = format!(
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>{title} - DesktopHub Lite</title><style>body{{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#141417;color:#ededf0;font-family:'Segoe UI Variable Text','Microsoft YaHei UI',system-ui,sans-serif}}.card{{max-width:420px;margin:24px;padding:28px 32px;border-radius:16px;background:#1c1c21;border:1px solid rgba(255,255,255,.1);box-shadow:0 18px 42px rgba(0,0,0,.45)}}.badge{{width:40px;height:40px;border-radius:12px;display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:700;color:#fff;background:{accent};margin-bottom:16px}}h1{{margin:0 0 8px;font-size:18px;font-weight:600}}p{{margin:0;font-size:13.5px;line-height:1.6;color:#a1a1aa}}</style></head><body><main class=\"card\"><div class=\"badge\" aria-hidden=\"true\">{symbol}</div><h1>{}</h1><p>{}</p></main></body></html>",
        escape_html(title),
        escape_html(body)
    );
    let mut response = format!(
        "{status_line}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",
        html.len()
    )
    .into_bytes();
    response.extend_from_slice(html.as_bytes());
    response
}

/// 监听随机本机空闲端口上的 OAuth 回调，支持超时保护（默认 180 秒）与中途取消并立即释放端口。
pub(super) async fn wait_for_loopback_callback(
    listener: TcpListener,
    expected_state: &str,
    timeout: Duration,
    mut cancel_rx: watch::Receiver<bool>,
) -> Result<String, String> {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        if *cancel_rx.borrow() {
            return Err("已取消 Google OAuth 授权".into());
        }
        let accept_res = tokio::select! {
            _ = tokio::time::sleep_until(deadline) => {
                return Err("等待 Google 授权超时（180 秒），请重试".into());
            }
            changed = cancel_rx.changed() => {
                if changed.is_ok() && *cancel_rx.borrow() {
                    return Err("已取消 Google OAuth 授权".into());
                }
                continue;
            }
            accepted = listener.accept() => accepted,
        };
        let (mut socket, _) =
            accept_res.map_err(|_| "本机 OAuth 回调端口监听异常，请重试".to_string())?;

        // 单连接读取设置 5 秒上限，避免浏览器预连接/半开连接阻塞整体超时。
        let mut buf = vec![0u8; MAX_CALLBACK_REQUEST_BYTES];
        let mut total = 0usize;
        let read_res = tokio::time::timeout(SINGLE_CONN_READ_TIMEOUT, async {
            while total < buf.len() {
                match socket.read(&mut buf[total..]).await {
                    Ok(0) => break,
                    Ok(n) => {
                        total += n;
                        if buf[..total].windows(4).any(|w| w == b"\r\n\r\n") {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        })
        .await;
        if read_res.is_err() || total == 0 {
            continue;
        }

        match parse_loopback_callback_request(&buf[..total], expected_state) {
            LoopbackParseResult::IgnoreNotFound => {
                let not_found =
                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                let _ = socket.write_all(not_found).await;
                let _ = socket.shutdown().await;
            }
            LoopbackParseResult::Success { code } => {
                let html = build_loopback_html_response(
                    "HTTP/1.1 200 OK",
                    "授权已接收",
                    "DesktopHub Lite 正在验证 Gmail 只读连接，你可以关闭此标签页返回软件。",
                    true,
                );
                let _ = socket.write_all(&html).await;
                let _ = socket.shutdown().await;
                return Ok(code);
            }
            LoopbackParseResult::Rejected {
                user_message,
                html_title,
                html_detail,
            } => {
                let html = build_loopback_html_response(
                    "HTTP/1.1 400 Bad Request",
                    html_title,
                    html_detail,
                    false,
                );
                let _ = socket.write_all(&html).await;
                let _ = socket.shutdown().await;
                return Err(user_message);
            }
        }
    }
}

#[derive(Deserialize)]
struct TokenSuccessResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: Option<u64>,
}

#[derive(Deserialize)]
struct TokenErrorResponse {
    #[serde(default)]
    error: String,
    #[serde(default)]
    error_description: String,
}

fn parse_token_error(
    status: u16,
    body: &str,
    transport: &str,
    secrets: &[&str],
) -> OAuthTokenError {
    if let Ok(parsed) = serde_json::from_str::<TokenErrorResponse>(body) {
        let code = parsed.error.trim().to_ascii_lowercase();
        let desc = sanitize_oauth_error(&parsed.error_description, secrets);
        let safe_code = sanitize_oauth_error(&code, secrets);
        let detail = if desc.is_empty() {
            format!("{transport} · HTTP {status} ({safe_code})")
        } else {
            format!("{transport} · HTTP {status} ({safe_code})：{desc}")
        };
        if code == "invalid_grant" {
            return OAuthTokenError::new(MSG_OAUTH_REVOKED, detail, true, transport);
        }
        if code == "invalid_client" || code == "unauthorized_client" {
            return OAuthTokenError::new(MSG_OAUTH_CLIENT_INVALID, detail, true, transport);
        }
        return OAuthTokenError::new(
            format!("OAuth 令牌接口返回错误（HTTP {status}）"),
            detail,
            false,
            transport,
        );
    }
    let safe_body = sanitize_oauth_error(body, secrets);
    OAuthTokenError::new(
        format!("OAuth 令牌接口异常（HTTP {status}）"),
        format!("{transport} · HTTP {status}：{safe_body}"),
        false,
        transport,
    )
}

async fn post_token_form(
    token_url: &str,
    form: Vec<(&'static str, String)>,
    secrets: Vec<String>,
    fallback_refresh_token: Option<&str>,
) -> Result<(OAuthTokenBundle, String, u64), OAuthTokenError> {
    let secret_refs: Vec<&str> = secrets.iter().map(String::as_str).collect();
    let result = gmail_api::send_with_transport_fallback(&secret_refs, |client| {
        client.post(token_url).form(&form)
    })
    .await
    .map_err(|err| {
        OAuthTokenError::new(err.summary, err.detail, false, err.transport)
    })?;

    let status = result.response.status().as_u16();
    let body = result.response.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(parse_token_error(status, &body, &result.transport, &secret_refs));
    }

    let parsed: TokenSuccessResponse = serde_json::from_str(&body).map_err(|_| {
        OAuthTokenError::new(
            "OAuth 令牌响应格式无效",
            format!("{} · 无法解析令牌响应 JSON", result.transport),
            false,
            result.transport.clone(),
        )
    })?;
    let access_token = parsed.access_token.trim().to_owned();
    if access_token.is_empty() {
        return Err(OAuthTokenError::new(
            "OAuth 响应缺少 access_token",
            format!("{} · 令牌响应未包含有效访问令牌", result.transport),
            false,
            result.transport.clone(),
        ));
    }
    let refresh_token = parsed
        .refresh_token
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            fallback_refresh_token
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
        })
        .ok_or_else(|| {
            OAuthTokenError::new(
                "未取得离线 refresh_token，请在 Google 账号安全页撤销旧授权后重试",
                format!("{} · 响应缺少 refresh_token", result.transport),
                true,
                result.transport.clone(),
            )
        })?;
    let expires_in = parsed.expires_in.unwrap_or(3600).max(60);
    let expires_at_unix = now_unix_secs().saturating_add(expires_in);
    Ok((
        OAuthTokenBundle {
            refresh_token,
            access_token,
            expires_at_unix,
        },
        result.transport,
        result.latency_ms,
    ))
}

/// 使用自定义 token 端点将授权码换取 OAuth 令牌包（生产与本地 Mock 测试共用）。
pub(super) async fn exchange_code_with_base(
    token_url: &str,
    client_cfg: &OAuthClientConfig,
    code: &str,
    redirect_uri: &str,
    code_verifier: &str,
    fallback_refresh_token: Option<&str>,
) -> Result<(OAuthTokenBundle, String, u64), OAuthTokenError> {
    let mut form = vec![
        ("grant_type", "authorization_code".to_string()),
        ("code", code.trim().to_string()),
        ("client_id", client_cfg.client_id.trim().to_string()),
        ("redirect_uri", redirect_uri.trim().to_string()),
        ("code_verifier", code_verifier.trim().to_string()),
    ];
    let mut secrets = vec![code.to_string(), code_verifier.to_string()];
    if let Some(cs) = client_cfg.client_secret.as_deref().filter(|s| !s.is_empty()) {
        form.push(("client_secret", cs.to_string()));
        secrets.push(cs.to_string());
    }
    post_token_form(token_url, form, secrets, fallback_refresh_token).await
}

/// 通过 Google 标准 HTTPS 443 令牌端点换取授权码。
pub(super) async fn exchange_authorization_code(
    client_cfg: &OAuthClientConfig,
    code: &str,
    redirect_uri: &str,
    code_verifier: &str,
    fallback_refresh_token: Option<&str>,
) -> Result<(OAuthTokenBundle, String, u64), OAuthTokenError> {
    exchange_code_with_base(
        GOOGLE_TOKEN_URL,
        client_cfg,
        code,
        redirect_uri,
        code_verifier,
        fallback_refresh_token,
    )
    .await
}

/// 使用自定义 token 端点以 `refresh_token` 静默刷新访问令牌（生产与本地 Mock 测试共用）。
pub(super) async fn refresh_token_with_base(
    token_url: &str,
    client_cfg: &OAuthClientConfig,
    refresh_token: &str,
) -> Result<(OAuthTokenBundle, String, u64), OAuthTokenError> {
    let mut form = vec![
        ("grant_type", "refresh_token".to_string()),
        ("client_id", client_cfg.client_id.trim().to_string()),
        ("refresh_token", refresh_token.trim().to_string()),
    ];
    let mut secrets = vec![refresh_token.to_string()];
    if let Some(cs) = client_cfg.client_secret.as_deref().filter(|s| !s.is_empty()) {
        form.push(("client_secret", cs.to_string()));
        secrets.push(cs.to_string());
    }
    post_token_form(token_url, form, secrets, Some(refresh_token)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;

    #[test]
    fn pkce_matches_rfc7636_appendix_b_vector_and_generator_constraints() {
        // RFC 7636 Appendix B 标准测试向量
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let expected = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
        assert_eq!(pkce_code_challenge(verifier), expected);

        let generated = generate_pkce_verifier();
        assert_eq!(generated.len(), 64);
        assert!(generated
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')));

        let state = generate_oauth_state();
        assert_eq!(state.len(), 32);
        assert_ne!(generated, generate_pkce_verifier());

        let url = build_authorize_url(
            "1234567890-abc.apps.googleusercontent.com",
            "http://127.0.0.1:54321/oauth/callback",
            &state,
            &pkce_code_challenge(&generated),
            Some("user@gmail.com"),
        )
        .unwrap();
        let parsed = Url::parse(&url).unwrap();
        let q: std::collections::HashMap<_, _> = parsed.query_pairs().collect();
        assert_eq!(q.get("scope").map(|v| v.as_ref()), Some(GMAIL_READONLY_SCOPE));
        assert_eq!(q.get("access_type").map(|v| v.as_ref()), Some("offline"));
        assert_eq!(q.get("prompt").map(|v| v.as_ref()), Some("consent"));
        assert_eq!(q.get("response_type").map(|v| v.as_ref()), Some("code"));
        assert_eq!(q.get("code_challenge_method").map(|v| v.as_ref()), Some("S256"));
        assert_eq!(q.get("login_hint").map(|v| v.as_ref()), Some("user@gmail.com"));
    }

    #[test]
    fn parses_google_oauth_client_json_variants_and_rejects_invalid_without_leaking_secret() {
        let installed = r#"{
            "installed": {
                "client_id": "1234567890-testapp.apps.googleusercontent.com",
                "client_secret": "GOCSPX-super-secret-value",
                "redirect_uris": ["http://localhost"]
            }
        }"#;
        let cfg = parse_google_oauth_client_json(installed).unwrap();
        assert_eq!(cfg.client_id, "1234567890-testapp.apps.googleusercontent.com");
        assert_eq!(cfg.client_secret.as_deref(), Some("GOCSPX-super-secret-value"));
        let dbg = format!("{cfg:?}");
        assert!(!dbg.contains("GOCSPX-super-secret-value"));
        assert!(dbg.contains("<redacted>"));

        let web = r#"{
            "web": {
                "client_id": "9876543210-webclient.apps.googleusercontent.com",
                "client_secret": "  "
            }
        }"#;
        let web_cfg = parse_google_oauth_client_json(web).unwrap();
        assert_eq!(web_cfg.client_secret, None);

        let flat = r#"{"client_id":"1111222233-flat.apps.googleusercontent.com","client_secret":"sec-flat"}"#;
        assert!(parse_google_oauth_client_json(flat).is_ok());

        let bad_json = r#"{"installed":{"client_secret":"GOCSPX-LEAK-CHECK""#;
        let err = parse_google_oauth_client_json(bad_json).unwrap_err();
        assert!(!err.contains("GOCSPX-LEAK-CHECK"));

        let missing_id = r#"{"installed":{"client_secret":"GOCSPX-LEAK-2"}}"#;
        let err2 = parse_google_oauth_client_json(missing_id).unwrap_err();
        assert!(!err2.contains("GOCSPX-LEAK-2"));

        let bad_domain = r#"{"installed":{"client_id":"not-a-google-id.example.com","client_secret":"GOCSPX-LEAK-3"}}"#;
        let err3 = parse_google_oauth_client_json(bad_domain).unwrap_err();
        assert!(!err3.contains("GOCSPX-LEAK-3"));

        assert_eq!(
            mask_client_id("1234567890-testapp.apps.googleusercontent.com"),
            "12345678….apps.googleusercontent.com"
        );
    }

    #[test]
    fn parses_loopback_callback_cases() {
        let state = "state-xyz-123";
        let ok_req = b"GET /oauth/callback?state=state-xyz-123&code=4%2F0AbCdEf&scope=https://www.googleapis.com/auth/gmail.readonly HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        assert_eq!(
            parse_loopback_callback_request(ok_req, state),
            LoopbackParseResult::Success {
                code: "4/0AbCdEf".into()
            }
        );

        let mismatch_req = b"GET /oauth/callback?state=wrong-state&code=abc HTTP/1.1\r\n\r\n";
        assert!(matches!(
            parse_loopback_callback_request(mismatch_req, state),
            LoopbackParseResult::Rejected { user_message, .. } if user_message.contains("state")
        ));

        let denied_req = b"GET /oauth/callback?error=access_denied&state=state-xyz-123 HTTP/1.1\r\n\r\n";
        assert!(matches!(
            parse_loopback_callback_request(denied_req, state),
            LoopbackParseResult::Rejected { user_message, .. } if user_message.contains("取消")
        ));

        let missing_code = b"GET /oauth/callback?state=state-xyz-123 HTTP/1.1\r\n\r\n";
        assert!(matches!(
            parse_loopback_callback_request(missing_code, state),
            LoopbackParseResult::Rejected { .. }
        ));

        let favicon = b"GET /favicon.ico HTTP/1.1\r\n\r\n";
        assert_eq!(
            parse_loopback_callback_request(favicon, state),
            LoopbackParseResult::IgnoreNotFound
        );
    }

    #[tokio::test]
    async fn loopback_listener_ignores_favicon_accepts_callback_and_supports_cancel() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (_tx, rx) = watch::channel(false);

        let server = tokio::spawn(async move {
            wait_for_loopback_callback(listener, "st-ok", Duration::from_secs(5), rx).await
        });

        let mut fav = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        fav.write_all(b"GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
            .await
            .unwrap();
        let mut fav_resp = String::new();
        fav.read_to_string(&mut fav_resp).await.unwrap();
        assert!(fav_resp.starts_with("HTTP/1.1 404"));

        let mut cb = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        cb.write_all(b"GET /oauth/callback?state=st-ok&code=auth-code-99 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
            .await
            .unwrap();
        let mut cb_resp = String::new();
        cb.read_to_string(&mut cb_resp).await.unwrap();
        assert!(cb_resp.starts_with("HTTP/1.1 200 OK"));
        assert!(cb_resp.contains("授权已接收"));
        assert_eq!(server.await.unwrap().unwrap(), "auth-code-99");

        // 验证取消信号能立即释放监听
        let listener2 = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (tx2, rx2) = watch::channel(false);
        let server2 = tokio::spawn(async move {
            wait_for_loopback_callback(listener2, "st-cancel", Duration::from_secs(30), rx2).await
        });
        tx2.send(true).unwrap();
        let cancel_err = server2.await.unwrap().unwrap_err();
        assert!(cancel_err.contains("取消"));
    }

    #[tokio::test]
    async fn refresh_token_maps_invalid_grant_and_redacts_secrets() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let mock = tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut req_buf = vec![0u8; 4096];
            let _ = sock.read(&mut req_buf).await.unwrap();
            let body = r#"{"error":"invalid_grant","error_description":"Token expired: rt_secret_xyz cs_secret_abc"}"#;
            let resp = format!(
                "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            sock.write_all(resp.as_bytes()).await.unwrap();
        });

        let client_cfg = OAuthClientConfig {
            client_id: "1234567890-test.apps.googleusercontent.com".into(),
            client_secret: Some("cs_secret_abc".into()),
        };
        let err = refresh_token_with_base(
            &format!("http://{addr}/token"),
            &client_cfg,
            "rt_secret_xyz",
        )
        .await
        .unwrap_err();
        mock.await.unwrap();
        assert!(err.is_auth_failure);
        assert_eq!(err.summary, MSG_OAUTH_REVOKED);
        assert!(!err.detail.contains("rt_secret_xyz"));
        assert!(!err.detail.contains("cs_secret_abc"));
    }

    #[test]
    fn token_refresh_window_and_error_redaction_are_strict() {
        let bundle = OAuthTokenBundle {
            refresh_token: "rt_123".into(),
            access_token: "ya29.secret_tok".into(),
            expires_at_unix: 1000,
        };
        assert!(!bundle.needs_refresh(879));
        assert!(bundle.needs_refresh(880));
        assert!(bundle.needs_refresh(1000));
        let dbg = format!("{bundle:?}");
        assert!(!dbg.contains("rt_123") && !dbg.contains("ya29.secret_tok"));

        let proxy_cred = "proxyuser:proxypass99";
        let proxy_b64 = BASE64_STANDARD.encode(proxy_cred.as_bytes());
        let raw = format!(
            "Failed Authorization: Bearer ya29.A0ARrdaM-foo access_token=tok111 refresh_token=\"rt222\" client_secret=cs333 via http://proxyuser:proxypass99@127.0.0.1:7890 hdr={proxy_b64}"
        );
        let safe = sanitize_oauth_error(&raw, &[proxy_cred, "tok111", "rt222", "cs333"]);
        for forbidden in [
            "ya29.A0ARrdaM-foo",
            "tok111",
            "rt222",
            "cs333",
            "proxypass99",
            &proxy_b64,
        ] {
            assert!(!safe.contains(forbidden), "脱敏后仍包含敏感串: {forbidden} -> {safe}");
        }
        assert!(safe.contains("[REDACTED]"));
    }
}
