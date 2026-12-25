//! Gmail REST API over HTTPS 443 客户端与双路代理传输回退。
//! 彻底绕开代理节点对 993 端口的拦截，复用现有 FlClash 本地代理探测与 `content` 验证码提取。

use super::{content, gmail_oauth, inbox};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use reqwest::{Client, Proxy, RequestBuilder, Response};
use serde::Deserialize;
use std::{
    collections::HashSet,
    time::{Duration, Instant},
};

pub(super) const GMAIL_API_BASE: &str = "https://gmail.googleapis.com";

const DIRECT_CONNECT_TIMEOUT: Duration = Duration::from_secs(8);
const DIRECT_REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const PROXY_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const PROXY_REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_HISTORY_PAGES: usize = 5;
const MAX_MIME_DEPTH: usize = 16;

/// 单条 HTTPS 443 传输候选（本地 FlClash 认证 HTTP 代理 或 TUN/直连）。
struct TransportCandidate {
    client: Client,
    label: String,
    proxy_secret: Option<String>,
}

/// 携带成功响应、实际通路标签及耗时的传输结果。
pub(super) struct TransportResponse {
    pub response: Response,
    pub transport: String,
    pub latency_ms: u64,
}

/// 传输层失败错误（已严格脱敏）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct TransportError {
    pub summary: String,
    pub detail: String,
    pub transport: String,
}

/// Gmail REST API 结构化错误（严格脱敏）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct GmailApiError {
    pub summary: String,
    pub detail: String,
    pub is_auth_failure: bool,
    pub status_code: Option<u16>,
    pub transport: String,
}

impl GmailApiError {
    fn from_transport(err: TransportError) -> Self {
        Self {
            summary: err.summary,
            detail: err.detail,
            is_auth_failure: false,
            status_code: None,
            transport: err.transport,
        }
    }
}

fn build_direct_candidate() -> Option<TransportCandidate> {
    let client = Client::builder()
        .no_proxy()
        .connect_timeout(DIRECT_CONNECT_TIMEOUT)
        .timeout(DIRECT_REQUEST_TIMEOUT)
        .user_agent("DesktopHub-Lite/0.1")
        .build()
        .ok()?;
    Some(TransportCandidate {
        client,
        label: "HTTPS 443 · TUN/直连".into(),
        proxy_secret: None,
    })
}

fn build_proxy_candidate(endpoint: &crate::flclash::LocalProxyEndpoint) -> Option<TransportCandidate> {
    let proxy_url = format!("http://{}:{}", endpoint.host, endpoint.port);
    let mut proxy = Proxy::all(&proxy_url).ok()?;
    if let Some(auth) = endpoint.auth_basic.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if let Some((user, pass)) = auth.split_once(':') {
            proxy = proxy.basic_auth(user, pass);
        } else {
            proxy = proxy.basic_auth(auth, "");
        }
    }
    let client = Client::builder()
        .proxy(proxy)
        .connect_timeout(PROXY_CONNECT_TIMEOUT)
        .timeout(PROXY_REQUEST_TIMEOUT)
        .user_agent("DesktopHub-Lite/0.1")
        .build()
        .ok()?;
    Some(TransportCandidate {
        client,
        label: format!("HTTPS 443 · 本地代理 {}:{}", endpoint.host, endpoint.port),
        proxy_secret: endpoint.auth_basic.clone(),
    })
}

fn discover_transports(target_is_loopback: bool) -> Vec<TransportCandidate> {
    if target_is_loopback {
        return build_direct_candidate().into_iter().collect();
    }
    let proxy_ep = crate::flclash::discover_local_proxy_endpoint(None);
    let direct = build_direct_candidate();
    let proxy = proxy_ep.as_ref().and_then(build_proxy_candidate);
    let tun_on = proxy_ep
        .as_ref()
        .and_then(|ep| ep.tun_enabled)
        .unwrap_or(false);

    let mut list = Vec::with_capacity(2);
    if tun_on {
        if let Some(c) = direct {
            list.push(c);
        }
        if let Some(c) = proxy {
            list.push(c);
        }
    } else {
        if let Some(c) = proxy {
            list.push(c);
        }
        if let Some(c) = direct {
            list.push(c);
        }
    }
    list
}

fn request_targets_loopback(builder: &RequestBuilder) -> bool {
    builder
        .try_clone()
        .and_then(|b| b.build().ok())
        .and_then(|req| req.url().host_str().map(|h| h.to_ascii_lowercase()))
        .is_some_and(|host| matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1" | "[::1]"))
}

fn summarize_reqwest_error(safe_msg: &str) -> &'static str {
    if inbox::is_timeout_error(safe_msg) {
        "HTTPS 443 连接超时，请检查代理或节点连通性"
    } else if inbox::is_eof_or_reset_error(safe_msg) {
        "HTTPS 443 连接被远端断开，请检查代理节点"
    } else {
        "无法连接 Google HTTPS 443 服务，请检查网络或代理"
    }
}

/// 统一双路 HTTPS 443 请求发送器：
/// - 拿到任何 HTTP 响应（含 4xx/5xx）立即返回，绝不重复请求第二条通路；
/// - 仅在传输层连接/TLS/超时失败时自动切换下一候选通路，并合并脱敏诊断详情。
pub(super) async fn send_with_transport_fallback<F>(
    extra_secrets: &[&str],
    mut build_req: F,
) -> Result<TransportResponse, TransportError>
where
    F: FnMut(&Client) -> RequestBuilder,
{
    let probe_client = Client::new();
    let loopback = request_targets_loopback(&build_req(&probe_client));
    let candidates = discover_transports(loopback);
    if candidates.is_empty() {
        return Err(TransportError {
            summary: "无法初始化 HTTPS 客户端".into(),
            detail: "HTTPS 443 · 客户端构建失败".into(),
            transport: "HTTPS 443".into(),
        });
    }

    let mut errors: Vec<String> = Vec::with_capacity(candidates.len());
    let mut last_summary = "无法连接 Google HTTPS 443 服务，请检查网络或代理";
    let mut last_transport = candidates[0].label.clone();

    for cand in candidates {
        let start = Instant::now();
        let req = build_req(&cand.client);
        match req.send().await {
            Ok(response) => {
                let mut label = cand.label;
                if let Some(remote_ip) = response.remote_addr().map(|a| a.ip()) {
                    if inbox::is_fake_ip(remote_ip) && label == "HTTPS 443 · TUN/直连" {
                        label = "HTTPS 443 · TUN 代理".into();
                    }
                }
                return Ok(TransportResponse {
                    response,
                    transport: label,
                    latency_ms: start.elapsed().as_millis() as u64,
                });
            }
            Err(err) => {
                let mut all_secrets: Vec<&str> = extra_secrets.to_vec();
                if let Some(ps) = cand.proxy_secret.as_deref() {
                    all_secrets.push(ps);
                    if let Some((_, pass)) = ps.split_once(':') {
                        all_secrets.push(pass);
                    }
                }
                let safe_err = gmail_oauth::sanitize_oauth_error(&err.to_string(), &all_secrets);
                last_summary = summarize_reqwest_error(&safe_err);
                last_transport = cand.label.clone();
                errors.push(format!(
                    "{} · 失败（{}ms）：{safe_err}",
                    cand.label,
                    start.elapsed().as_millis()
                ));
            }
        }
    }

    Err(TransportError {
        summary: last_summary.into(),
        detail: errors.join(" | "),
        transport: last_transport,
    })
}

/// Gmail 账号资料基线（`users/me/profile`）。
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct GmailProfile {
    pub email_address: String,
    pub history_id: String,
}

/// 增量历史轮询结果。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum HistoryPollOutcome {
    Incremental {
        message_ids: Vec<String>,
        latest_history_id: String,
        transport: String,
        latency_ms: u64,
    },
    /// HTTP 404：`startHistoryId` 过旧失效，调用方应回退重置基线。
    HistoryExpired {
        transport: String,
        latency_ms: u64,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryListResponse {
    #[serde(default)]
    history: Vec<HistoryRecord>,
    #[serde(default)]
    history_id: Option<String>,
    #[serde(default)]
    next_page_token: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryRecord {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    messages_added: Vec<HistoryMessageAdded>,
}

#[derive(Deserialize)]
struct HistoryMessageAdded {
    message: HistoryMessageRef,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HistoryMessageRef {
    id: String,
    #[serde(default)]
    label_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MessageListResponse {
    #[serde(default)]
    messages: Vec<MessageRef>,
}

#[derive(Deserialize)]
struct MessageRef {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MessageMinimalResponse {
    #[serde(default)]
    history_id: Option<String>,
}

#[derive(Deserialize)]
struct GmailMessageFull {
    #[serde(default)]
    snippet: Option<String>,
    #[serde(default)]
    payload: Option<GmailPayload>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GmailPayload {
    #[serde(default)]
    mime_type: Option<String>,
    #[serde(default)]
    filename: Option<String>,
    #[serde(default)]
    headers: Vec<GmailHeader>,
    #[serde(default)]
    body: Option<GmailBody>,
    #[serde(default)]
    parts: Vec<GmailPayload>,
}

#[derive(Deserialize)]
struct GmailHeader {
    name: String,
    value: String,
}

#[derive(Deserialize)]
struct GmailBody {
    #[serde(default)]
    data: Option<String>,
}

fn max_history_id(a: &str, b: &str) -> String {
    match (a.trim().parse::<u64>(), b.trim().parse::<u64>()) {
        (Ok(na), Ok(nb)) => {
            if nb >= na {
                b.trim().to_string()
            } else {
                a.trim().to_string()
            }
        }
        (_, Ok(_)) => b.trim().to_string(),
        _ => a.trim().to_string(),
    }
}

fn api_error_from_status(
    status: u16,
    body: &str,
    transport: &str,
    secrets: &[&str],
) -> GmailApiError {
    let safe_body = gmail_oauth::sanitize_oauth_error(body, secrets);
    let (summary, is_auth_failure) = match status {
        401 => (gmail_oauth::MSG_OAUTH_REVOKED.to_string(), true),
        403 => (
            "Gmail API 拒绝访问（请确认已启用 Gmail API 并授予只读权限）".to_string(),
            false,
        ),
        429 => ("Gmail API 请求过于频繁，稍后自动重试".to_string(), false),
        code => (format!("Gmail API 请求失败（HTTP {code}）"), false),
    };
    GmailApiError {
        summary,
        detail: format!("{transport} · HTTP {status}：{safe_body}"),
        is_auth_failure,
        status_code: Some(status),
        transport: transport.to_string(),
    }
}

/// 兼容无填充、带填充与含换行的 Gmail API Base64URL 解码。
pub(super) fn decode_gmail_base64url(data: &str) -> Option<String> {
    let compact: String = data
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '=')
        .collect();
    if compact.is_empty() {
        return Some(String::new());
    }
    let bytes = URL_SAFE_NO_PAD.decode(compact.as_bytes()).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn header_value<'a>(headers: &'a [GmailHeader], target: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|h| h.name.eq_ignore_ascii_case(target))
        .map(|h| h.value.as_str())
}

fn is_attachment_payload(payload: &GmailPayload) -> bool {
    if payload
        .filename
        .as_deref()
        .is_some_and(|name| !name.trim().is_empty())
    {
        return true;
    }
    header_value(&payload.headers, "Content-Disposition")
        .is_some_and(|val| val.to_ascii_lowercase().contains("attachment"))
}

fn collect_mime_bodies(
    payload: &GmailPayload,
    depth: usize,
    plains: &mut Vec<String>,
    htmls: &mut Vec<String>,
) {
    if depth > MAX_MIME_DEPTH || is_attachment_payload(payload) {
        return;
    }
    if !payload.parts.is_empty() {
        for child in &payload.parts {
            collect_mime_bodies(child, depth + 1, plains, htmls);
        }
        return;
    }
    let mime = payload
        .mime_type
        .as_deref()
        .unwrap_or("")
        .to_ascii_lowercase();
    let Some(encoded) = payload.body.as_ref().and_then(|b| b.data.as_deref()) else {
        return;
    };
    let Some(decoded) = decode_gmail_base64url(encoded) else {
        return;
    };
    if mime.starts_with("text/plain") {
        plains.push(decoded);
    } else if mime.starts_with("text/html") {
        htmls.push(decoded);
    }
}

/// 解析 Gmail API `users/me/messages/{id}?format=full` JSON 载荷并抽取验证码（无超链接）。
pub(super) fn parse_gmail_message_full(
    raw_json: &str,
) -> Result<(content::Content, Option<String>), String> {
    let msg: GmailMessageFull =
        serde_json::from_str(raw_json).map_err(|_| "无法解析 Gmail 邮件详情 JSON".to_string())?;
    let mut from = String::new();
    let mut subject = String::new();
    let mut date = None;
    let mut plains = Vec::new();
    let mut htmls = Vec::new();

    if let Some(payload) = msg.payload.as_ref() {
        from = header_value(&payload.headers, "From")
            .unwrap_or("")
            .to_string();
        subject = header_value(&payload.headers, "Subject")
            .unwrap_or("")
            .to_string();
        date = header_value(&payload.headers, "Date")
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        collect_mime_bodies(payload, 0, &mut plains, &mut htmls);
    }

    let extracted =
        content::extract_from_parts(&from, &subject, &plains, &htmls, msg.snippet.as_deref());
    Ok((extracted, date))
}

/// 从 `history.list` 响应中抽取去重保序的 INBOX 新增 `message.id` 与最新 `historyId`。
fn extract_added_inbox_message_ids(
    resp: &HistoryListResponse,
    current_history_id: &str,
) -> (Vec<String>, String) {
    let mut seen = HashSet::new();
    let mut ids = Vec::new();
    let mut latest = current_history_id.trim().to_string();
    if let Some(top_hid) = resp.history_id.as_deref() {
        latest = max_history_id(&latest, top_hid);
    }
    for rec in &resp.history {
        if let Some(rid) = rec.id.as_deref() {
            latest = max_history_id(&latest, rid);
        }
        for added in &rec.messages_added {
            let msg = &added.message;
            // 若服务端已返回 labelIds 则严格过滤 INBOX；未携带时依赖查询参数 `labelId=INBOX`。
            let in_inbox =
                msg.label_ids.is_empty() || msg.label_ids.iter().any(|l| l == "INBOX");
            if in_inbox && !msg.id.trim().is_empty() && seen.insert(msg.id.clone()) {
                ids.push(msg.id.clone());
            }
        }
    }
    (ids, latest)
}

/// 获取当前授权账号的真实邮箱地址与基线 `historyId`。
pub(super) async fn fetch_profile(
    api_base: &str,
    access_token: &str,
    extra_secrets: &[&str],
) -> Result<(GmailProfile, String, u64), GmailApiError> {
    let url = format!("{}/gmail/v1/users/me/profile", api_base.trim_end_matches('/'));
    let mut secrets = vec![access_token];
    secrets.extend_from_slice(extra_secrets);
    let res = send_with_transport_fallback(&secrets, |client| {
        client.get(&url).bearer_auth(access_token)
    })
    .await
    .map_err(GmailApiError::from_transport)?;

    let status = res.response.status().as_u16();
    let body = res.response.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(api_error_from_status(status, &body, &res.transport, &secrets));
    }
    let profile: GmailProfile = serde_json::from_str(&body).map_err(|_| GmailApiError {
        summary: "Gmail 资料响应格式无效".into(),
        detail: format!("{} · 无法解析 users/me/profile JSON", res.transport),
        is_auth_failure: false,
        status_code: Some(status),
        transport: res.transport.clone(),
    })?;
    if profile.email_address.trim().is_empty() || profile.history_id.trim().is_empty() {
        return Err(GmailApiError {
            summary: "Gmail 未返回完整的账号地址或同步游标".into(),
            detail: format!("{} · profile 缺少 emailAddress 或 historyId", res.transport),
            is_auth_failure: false,
            status_code: Some(status),
            transport: res.transport.clone(),
        });
    }
    Ok((profile, res.transport, res.latency_ms))
}

/// 增量拉取自 `start_history_id` 以来 INBOX 新增邮件 ID（支持分页，遇 404 返回 `HistoryExpired`）。
pub(super) async fn poll_history(
    api_base: &str,
    access_token: &str,
    start_history_id: &str,
    extra_secrets: &[&str],
) -> Result<HistoryPollOutcome, GmailApiError> {
    let url = format!("{}/gmail/v1/users/me/history", api_base.trim_end_matches('/'));
    let mut secrets = vec![access_token];
    secrets.extend_from_slice(extra_secrets);

    let mut page_token: Option<String> = None;
    let mut all_ids = Vec::new();
    let mut seen = HashSet::new();
    let mut latest_hid = start_history_id.trim().to_string();
    let mut last_transport = String::new();
    let mut total_latency_ms = 0u64;

    for _ in 0..MAX_HISTORY_PAGES {
        let mut query: Vec<(&str, String)> = vec![
            ("startHistoryId", start_history_id.trim().to_string()),
            ("historyTypes", "messageAdded".to_string()),
            ("labelId", "INBOX".to_string()),
            ("maxResults", "100".to_string()),
        ];
        if let Some(tok) = page_token.as_ref() {
            query.push(("pageToken", tok.clone()));
        }

        let res = send_with_transport_fallback(&secrets, |client| {
            client.get(&url).bearer_auth(access_token).query(&query)
        })
        .await
        .map_err(GmailApiError::from_transport)?;

        last_transport = res.transport;
        total_latency_ms = total_latency_ms.saturating_add(res.latency_ms);
        let status = res.response.status().as_u16();
        if status == 404 {
            return Ok(HistoryPollOutcome::HistoryExpired {
                transport: last_transport,
                latency_ms: total_latency_ms,
            });
        }
        let body = res.response.text().await.unwrap_or_default();
        if !(200..300).contains(&status) {
            return Err(api_error_from_status(
                status,
                &body,
                &last_transport,
                &secrets,
            ));
        }

        let parsed: HistoryListResponse =
            serde_json::from_str(&body).map_err(|_| GmailApiError {
                summary: "Gmail 增量同步响应格式无效".into(),
                detail: format!("{last_transport} · 无法解析 history JSON"),
                is_auth_failure: false,
                status_code: Some(status),
                transport: last_transport.clone(),
            })?;
        let (page_ids, page_hid) = extract_added_inbox_message_ids(&parsed, &latest_hid);
        latest_hid = page_hid;
        for id in page_ids {
            if seen.insert(id.clone()) {
                all_ids.push(id);
            }
        }
        page_token = parsed
            .next_page_token
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty());
        if page_token.is_none() {
            break;
        }
    }

    Ok(HistoryPollOutcome::Incremental {
        message_ids: all_ids,
        latest_history_id: latest_hid,
        transport: last_transport,
        latency_ms: total_latency_ms,
    })
}

/// 当 `historyId` 过旧失效（HTTP 404）时，查询最近 5 封收件箱消息并刷新最新基线 `historyId`（避免推送历史邮件轰炸）。
pub(super) async fn recover_expired_history(
    api_base: &str,
    access_token: &str,
    extra_secrets: &[&str],
) -> Result<(String, String, u64), GmailApiError> {
    let base = api_base.trim_end_matches('/');
    let list_url = format!("{base}/gmail/v1/users/me/messages");
    let mut secrets = vec![access_token];
    secrets.extend_from_slice(extra_secrets);

    let list_res = send_with_transport_fallback(&secrets, |client| {
        client
            .get(&list_url)
            .bearer_auth(access_token)
            .query(&[("labelIds", "INBOX"), ("maxResults", "5")])
    })
    .await
    .map_err(GmailApiError::from_transport)?;

    let list_status = list_res.response.status().as_u16();
    let list_body = list_res.response.text().await.unwrap_or_default();
    if !(200..300).contains(&list_status) {
        return Err(api_error_from_status(
            list_status,
            &list_body,
            &list_res.transport,
            &secrets,
        ));
    }

    let mut total_latency = list_res.latency_ms;

    if let Ok(list) = serde_json::from_str::<MessageListResponse>(&list_body) {
        if let Some(first) = list.messages.first() {
            let msg_url = format!("{base}/gmail/v1/users/me/messages/{}", first.id.trim());
            let min_res = send_with_transport_fallback(&secrets, |client| {
                client
                    .get(&msg_url)
                    .bearer_auth(access_token)
                    .query(&[("format", "minimal")])
            })
            .await
            .map_err(GmailApiError::from_transport)?;
            total_latency = total_latency.saturating_add(min_res.latency_ms);
            let transport = min_res.transport;
            let min_status = min_res.response.status().as_u16();
            let min_body = min_res.response.text().await.unwrap_or_default();
            if !(200..300).contains(&min_status) {
                return Err(api_error_from_status(
                    min_status,
                    &min_body,
                    &transport,
                    &secrets,
                ));
            }
            if let Ok(minimal) = serde_json::from_str::<MessageMinimalResponse>(&min_body) {
                if let Some(hid) = minimal.history_id.filter(|h| !h.trim().is_empty()) {
                    return Ok((hid, transport, total_latency));
                }
            }
        }
    }

    let (profile, p_transport, p_latency) =
        fetch_profile(api_base, access_token, extra_secrets).await?;
    Ok((
        profile.history_id,
        p_transport,
        total_latency.saturating_add(p_latency),
    ))
}

/// 按邮件 ID 读取完整内容并解析验证码（严格只读 `GET`）。
pub(super) async fn fetch_message_content(
    api_base: &str,
    access_token: &str,
    message_id: &str,
    extra_secrets: &[&str],
) -> Result<(content::Content, Option<String>), GmailApiError> {
    let url = format!(
        "{}/gmail/v1/users/me/messages/{}",
        api_base.trim_end_matches('/'),
        message_id.trim()
    );
    let mut secrets = vec![access_token];
    secrets.extend_from_slice(extra_secrets);
    let res = send_with_transport_fallback(&secrets, |client| {
        client
            .get(&url)
            .bearer_auth(access_token)
            .query(&[("format", "full")])
    })
    .await
    .map_err(GmailApiError::from_transport)?;

    let status = res.response.status().as_u16();
    let body = res.response.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        return Err(api_error_from_status(status, &body, &res.transport, &secrets));
    }
    parse_gmail_message_full(&body).map_err(|msg| GmailApiError {
        summary: msg,
        detail: format!("{} · message_id={}", res.transport, message_id.trim()),
        is_auth_failure: false,
        status_code: Some(status),
        transport: res.transport,
    })
}

/// 单步同步输出：更新后的 `history_id`、新邮件内容列表、通路标签与耗时。
pub(super) struct GmailSyncStepOutput {
    pub next_history_id: String,
    pub new_messages: Vec<(String, content::Content)>,
    pub transport: String,
    pub latency_ms: u64,
    pub updated_tokens: Option<gmail_oauth::OAuthTokenBundle>,
}

async fn ensure_fresh_tokens(
    token_url: &str,
    client_cfg: &gmail_oauth::OAuthClientConfig,
    bundle: &gmail_oauth::OAuthTokenBundle,
    force_refresh: bool,
) -> Result<(gmail_oauth::OAuthTokenBundle, Option<gmail_oauth::OAuthTokenBundle>), GmailApiError> {
    let now = gmail_oauth::now_unix_secs();
    if !force_refresh && !bundle.needs_refresh(now) {
        return Ok((bundle.clone(), None));
    }
    let (fresh, _, _) =
        gmail_oauth::refresh_token_with_base(token_url, client_cfg, &bundle.refresh_token)
            .await
            .map_err(|err| GmailApiError {
                summary: err.summary,
                detail: err.detail,
                is_auth_failure: err.is_auth_failure,
                status_code: None,
                transport: err.transport,
            })?;
    Ok((fresh.clone(), Some(fresh)))
}

/// 生产/测试共用的单步 Gmail OAuth 443 增量同步逻辑（支持提前 120s 刷新与 401 自动重试一次）。
pub(super) async fn sync_gmail_oauth_step_with_endpoints(
    api_base: &str,
    token_url: &str,
    client_cfg: &gmail_oauth::OAuthClientConfig,
    initial_tokens: &gmail_oauth::OAuthTokenBundle,
    current_history_id: Option<&str>,
) -> Result<GmailSyncStepOutput, GmailApiError> {
    let (mut active_tokens, mut updated_tokens) =
        ensure_fresh_tokens(token_url, client_cfg, initial_tokens, false).await?;
    let extra_secrets: Vec<&str> = client_cfg.client_secret.as_deref().into_iter().collect();

    for attempt in 0..2u8 {
        let step = execute_sync_once(
            api_base,
            &active_tokens.access_token,
            current_history_id,
            &extra_secrets,
        )
        .await;
        match step {
            Ok((next_history_id, new_messages, transport, latency_ms)) => {
                return Ok(GmailSyncStepOutput {
                    next_history_id,
                    new_messages,
                    transport,
                    latency_ms,
                    updated_tokens,
                });
            }
            Err(err) if err.status_code == Some(401) && attempt == 0 => {
                let (fresh, maybe_updated) =
                    ensure_fresh_tokens(token_url, client_cfg, &active_tokens, true).await?;
                active_tokens = fresh;
                updated_tokens = maybe_updated;
            }
            Err(err) => return Err(err),
        }
    }

    Err(GmailApiError {
        summary: gmail_oauth::MSG_OAUTH_REVOKED.into(),
        detail: "HTTPS 443 · 刷新访问令牌后仍返回 401".into(),
        is_auth_failure: true,
        status_code: Some(401),
        transport: "HTTPS 443".into(),
    })
}

async fn execute_sync_once(
    api_base: &str,
    access_token: &str,
    current_history_id: Option<&str>,
    extra_secrets: &[&str],
) -> Result<(String, Vec<(String, content::Content)>, String, u64), GmailApiError> {
    let Some(start_hid) = current_history_id.map(str::trim).filter(|s| !s.is_empty()) else {
        let (profile, transport, latency_ms) =
            fetch_profile(api_base, access_token, extra_secrets).await?;
        return Ok((profile.history_id, Vec::new(), transport, latency_ms));
    };

    match poll_history(api_base, access_token, start_hid, extra_secrets).await? {
        HistoryPollOutcome::HistoryExpired {
            transport: _,
            latency_ms: expired_ms,
        } => {
            let (new_hid, transport, rec_ms) =
                recover_expired_history(api_base, access_token, extra_secrets).await?;
            Ok((
                new_hid,
                Vec::new(),
                transport,
                expired_ms.saturating_add(rec_ms),
            ))
        }
        HistoryPollOutcome::Incremental {
            message_ids,
            latest_history_id,
            transport,
            latency_ms,
        } => {
            let mut fetched = Vec::with_capacity(message_ids.len());
            for id in message_ids {
                match fetch_message_content(api_base, access_token, &id, extra_secrets).await {
                    Ok((content, _date)) => fetched.push((id, content)),
                    Err(err) if err.status_code == Some(404) => {
                        // 极短时间内被移出或删除的邮件静默跳过，避免中断本轮同步。
                    }
                    Err(err) => return Err(err),
                }
            }
            Ok((latest_history_id, fetched, transport, latency_ms))
        }
    }
}

/// 生产入口：使用 Google 官方 HTTPS 443 端点执行一次增量同步。
pub(super) async fn sync_gmail_oauth_step(
    client_cfg: &gmail_oauth::OAuthClientConfig,
    initial_tokens: &gmail_oauth::OAuthTokenBundle,
    current_history_id: Option<&str>,
) -> Result<GmailSyncStepOutput, GmailApiError> {
    sync_gmail_oauth_step_with_endpoints(
        GMAIL_API_BASE,
        gmail_oauth::GOOGLE_TOKEN_URL,
        client_cfg,
        initial_tokens,
        current_history_id,
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mail::{build_mail_web_url, Provider};
    use tokio::{
        io::{AsyncReadExt as _, AsyncWriteExt as _},
        net::TcpListener,
    };

    #[test]
    fn decodes_gmail_base64url_with_and_without_padding() {
        let plain = "您的验证码是 839201，请妥善保管";
        let unpadded = URL_SAFE_NO_PAD.encode(plain.as_bytes());
        assert_eq!(decode_gmail_base64url(&unpadded).as_deref(), Some(plain));

        let with_ws = format!("  {unpadded}==\r\n");
        assert_eq!(decode_gmail_base64url(&with_ws).as_deref(), Some(plain));
    }

    #[test]
    fn parses_nested_multipart_mime_skips_attachment_and_builds_authuser_url() {
        let html = "<html><head><style>body{}</style></head><body><p>Your security code:</p><div>654321</div></body></html>";
        let html_b64 = URL_SAFE_NO_PAD.encode(html.as_bytes());
        let att_b64 = URL_SAFE_NO_PAD.encode("Verification code is 999999".as_bytes());
        let json = serde_json::json!({
            "snippet": "Your security code is 654321",
            "payload": {
                "mimeType": "multipart/mixed",
                "headers": [
                    { "name": "From", "value": "Security <noreply@example.com>" },
                    { "name": "Subject", "value": "Sign-in verification" },
                    { "name": "Date", "value": "Fri, 25 Dec 2026 06:00:00 +0000" }
                ],
                "parts": [
                    {
                        "mimeType": "multipart/alternative",
                        "parts": [
                            { "mimeType": "text/plain", "body": { "data": URL_SAFE_NO_PAD.encode("Hello".as_bytes()) } },
                            { "mimeType": "text/html", "body": { "data": html_b64 } }
                        ]
                    },
                    {
                        "mimeType": "text/plain",
                        "filename": "fake.txt",
                        "headers": [
                            { "name": "Content-Disposition", "value": "attachment; filename=\"fake.txt\"" }
                        ],
                        "body": { "data": att_b64 }
                    }
                ]
            }
        })
        .to_string();

        let (parsed, date) = parse_gmail_message_full(&json).unwrap();
        assert_eq!(parsed.sender(), "Security <noreply@example.com>");
        assert_eq!(parsed.subject(), "Sign-in verification");
        assert_eq!(parsed.code.as_deref(), Some("654321"));
        assert_eq!(date.as_deref(), Some("Fri, 25 Dec 2026 06:00:00 +0000"));
        assert!(serde_json::to_value(&parsed).unwrap().get("links").is_none());

        let url = build_mail_web_url(
            Provider::Gmail,
            "alice@gmail.com",
            parsed.subject(),
            parsed.sender(),
        );
        assert!(url.starts_with("https://mail.google.com/mail/u/?authuser=alice%40gmail.com#search/"));

        // snippet 回退识别验证码
        let snippet_only = serde_json::json!({
            "snippet": "您的动态密码为 A1B2C3，5 分钟内有效",
            "payload": {
                "mimeType": "multipart/mixed",
                "headers": [
                    { "name": "From", "value": "Bank <msg@example.com>" },
                    { "name": "Subject", "value": "安全通知" }
                ],
                "parts": []
            }
        })
        .to_string();
        let (fallback, _) = parse_gmail_message_full(&snippet_only).unwrap();
        assert_eq!(fallback.code.as_deref(), Some("A1B2C3"));
    }

    #[test]
    fn extracts_deduplicated_inbox_message_ids_and_advances_history_id() {
        let resp: HistoryListResponse = serde_json::from_value(serde_json::json!({
            "historyId": "205",
            "history": [
                {
                    "id": "202",
                    "messagesAdded": [
                        { "message": { "id": "m1", "labelIds": ["INBOX", "UNREAD"] } },
                        { "message": { "id": "m_spam", "labelIds": ["SPAM"] } }
                    ]
                },
                {
                    "id": "204",
                    "messagesAdded": [
                        { "message": { "id": "m1", "labelIds": ["INBOX"] } },
                        { "message": { "id": "m2", "labelIds": ["INBOX"] } }
                    ]
                }
            ]
        }))
        .unwrap();
        let (ids, latest) = extract_added_inbox_message_ids(&resp, "200");
        assert_eq!(ids, vec!["m1", "m2"]);
        assert_eq!(latest, "205");
    }

    async fn spawn_mock_server(
        routes: Vec<(&'static str, u16, &'static str)>,
    ) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let mut seen = Vec::new();
            for _ in 0..routes.len() {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut buf = vec![0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap();
                let req = String::from_utf8_lossy(&buf[..n]);
                let target = req
                    .lines()
                    .next()
                    .unwrap_or("")
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or("")
                    .to_string();
                seen.push(target.clone());
                let (status, body) = routes
                    .iter()
                    .find(|(prefix, _, _)| target.starts_with(prefix))
                    .map(|(_, s, b)| (*s, *b))
                    .unwrap_or((404, "{}"));
                let resp = format!(
                    "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                sock.write_all(resp.as_bytes()).await.unwrap();
            }
            seen
        });
        (format!("http://{addr}"), handle)
    }

    #[tokio::test]
    async fn sync_handles_incremental_history_and_404_expired_cursor_recovery() {
        // 1. 正常增量拉取
        let msg_json = r#"{"snippet":"验证码 778899","payload":{"mimeType":"text/plain","headers":[{"name":"From","value":"Svc <a@b.com>"},{"name":"Subject","value":"登录验证"}]}}"#;
        let (base_ok, srv_ok) = spawn_mock_server(vec![
            (
                "/gmail/v1/users/me/history",
                200,
                r#"{"historyId":"120","history":[{"id":"115","messagesAdded":[{"message":{"id":"id-1","labelIds":["INBOX"]}}]}]}"#,
            ),
            ("/gmail/v1/users/me/messages/id-1", 200, msg_json),
        ])
        .await;
        let cfg = gmail_oauth::OAuthClientConfig {
            client_id: "1234567890-mock.apps.googleusercontent.com".into(),
            client_secret: None,
        };
        let tokens = gmail_oauth::OAuthTokenBundle {
            refresh_token: "rt".into(),
            access_token: "at".into(),
            expires_at_unix: gmail_oauth::now_unix_secs() + 3600,
        };
        let out = sync_gmail_oauth_step_with_endpoints(
            &base_ok,
            &format!("{base_ok}/token"),
            &cfg,
            &tokens,
            Some("100"),
        )
        .await
        .unwrap();
        let seen_ok = srv_ok.await.unwrap();
        assert_eq!(out.next_history_id, "120");
        assert_eq!(out.new_messages.len(), 1);
        assert_eq!(out.new_messages[0].1.code.as_deref(), Some("778899"));
        assert!(seen_ok[0].contains("startHistoryId=100"));

        // 2. HTTP 404 historyId 过期后自动回退 messages?labelIds=INBOX&maxResults=5 刷新基线
        let (base_404, srv_404) = spawn_mock_server(vec![
            ("/gmail/v1/users/me/history", 404, r#"{"error":{"code":404}}"#),
            (
                "/gmail/v1/users/me/messages?labelIds=INBOX&maxResults=5",
                200,
                r#"{"messages":[{"id":"latest-msg"}]}"#,
            ),
            (
                "/gmail/v1/users/me/messages/latest-msg?format=minimal",
                200,
                r#"{"id":"latest-msg","historyId":"999"}"#,
            ),
        ])
        .await;
        let recovered = sync_gmail_oauth_step_with_endpoints(
            &base_404,
            &format!("{base_404}/token"),
            &cfg,
            &tokens,
            Some("10"),
        )
        .await
        .unwrap();
        let seen_404 = srv_404.await.unwrap();
        assert_eq!(recovered.next_history_id, "999");
        assert!(recovered.new_messages.is_empty());
        assert!(seen_404[1].contains("labelIds=INBOX&maxResults=5"));
    }
}
