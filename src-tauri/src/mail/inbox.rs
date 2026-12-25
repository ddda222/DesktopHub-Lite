use super::{content, Binding, Cursor, Provider};
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use native_tls::{TlsConnector, TlsStream};
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    net::{IpAddr, TcpStream, ToSocketAddrs},
    time::{Duration, Instant},
};

const IO_TIMEOUT: Duration = Duration::from_secs(15);
const GMAIL_DIRECT_TIMEOUT: Duration = Duration::from_secs(8);
const GMAIL_PROXY_TIMEOUT: Duration = Duration::from_secs(10);
const IDLE_TIMEOUT: Duration = Duration::from_secs(90);
const MAX_LINE_BYTES: usize = 64 * 1024;
const MAX_LITERAL_BYTES: usize = 2 * 1024 * 1024;
const MAX_ITEM_BYTES: usize = 4 * 1024 * 1024;
const MAX_LITERALS_PER_ITEM: usize = 64;
const MAX_UNTAGGED_PER_CMD: usize = 4096;
const MAX_PRE_IDLE_LINES: usize = 64;
const MAX_IDLE_KEEPALIVES: usize = 256;
const MAX_PROXY_HEADER_BYTES: usize = 8192;

pub(super) const AUTH: &str = "认证失败，请检查邮箱地址、IMAP 开关和应用专用密码";
pub(super) const IDLE_REFUSED: &str = "邮箱未接受实时监听";
const NETWORK: &str = "无法连接邮箱服务器，请检查网络";
const READ: &str = "收信连接中断";

/// 结构化连接错误（严格脱敏，绝不包含邮箱密码/授权码/代理认证账密）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct ConnectError {
    pub summary: String,
    pub detail: String,
    pub is_auth_failure: bool,
    pub transport: String,
}

impl ConnectError {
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

/// 脱敏错误详情：替换所有明文敏感值、Base64 变体并清理控制字符。
pub(crate) fn sanitize_mail_error_text(raw: &str, secrets: &[&str]) -> String {
    let mut cleaned = raw.to_string();
    for secret in secrets {
        let s = secret.trim();
        if s.is_empty() {
            continue;
        }
        cleaned = cleaned.replace(s, "[REDACTED]");
        let encoded = BASE64_STANDARD.encode(s.as_bytes());
        if !encoded.is_empty() {
            cleaned = cleaned.replace(&encoded, "[REDACTED]");
        }
    }
    let mut single_line = String::with_capacity(cleaned.len());
    let mut prev_space = false;
    for ch in cleaned.chars() {
        if ch == '\r' || ch == '\n' || ch == '\t' || ch.is_whitespace() {
            if !prev_space && !single_line.is_empty() {
                single_line.push(' ');
                prev_space = true;
            }
        } else if !ch.is_control() {
            single_line.push(ch);
            prev_space = false;
        }
    }
    let trimmed = single_line.trim();
    if trimmed.chars().count() > 480 {
        let mut out: String = trimmed.chars().take(479).collect();
        out.push('…');
        out
    } else {
        trimmed.to_string()
    }
}

/// 构造 HTTP CONNECT 请求报文（可选携带 Basic 代理认证头）。
pub(crate) fn build_http_connect_request(
    target_host: &str,
    target_port: u16,
    auth_basic: Option<&str>,
) -> Vec<u8> {
    let mut req = format!(
        "CONNECT {target_host}:{target_port} HTTP/1.1\r\nHost: {target_host}:{target_port}\r\n"
    );
    if let Some(cred) = auth_basic.map(str::trim).filter(|s| !s.is_empty()) {
        let token = BASE64_STANDARD.encode(cred.as_bytes());
        req.push_str(&format!("Proxy-Authorization: Basic {token}\r\n"));
    }
    req.push_str("Proxy-Connection: Keep-Alive\r\n\r\n");
    req.into_bytes()
}

/// 解析 HTTP CONNECT 响应首行状态码。
pub(crate) fn parse_http_connect_status(header_bytes: &[u8]) -> Result<u16, String> {
    let text = String::from_utf8_lossy(header_bytes);
    let first_line = text.lines().next().unwrap_or("").trim();
    let mut parts = first_line.split_whitespace();
    let proto = parts.next().unwrap_or("");
    let code_str = parts.next().unwrap_or("");
    if !proto.starts_with("HTTP/1.") {
        return Err(format!("代理响应格式无效：{}", sanitize_mail_error_text(first_line, &[])));
    }
    code_str
        .parse::<u16>()
        .map_err(|_| format!("代理响应状态码无效：{}", sanitize_mail_error_text(first_line, &[])))
}

pub(super) fn is_fake_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            o[0] == 198 && (o[1] == 18 || o[1] == 19)
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                let o = v4.octets();
                o[0] == 198 && (o[1] == 18 || o[1] == 19)
            } else {
                false
            }
        }
    }
}

pub(super) fn is_eof_or_reset_error(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    lower.contains("eof")
        || lower.contains("unexpected eof")
        || lower.contains("0 bytes")
        || lower.contains("connection reset")
        || lower.contains("10054")
        || lower.contains("broken pipe")
        || lower.contains("aborted")
        || lower.contains("10053")
}

pub(super) fn is_timeout_error(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    lower.contains("timed out")
        || lower.contains("timeout")
        || lower.contains("10060")
        || lower.contains("wouldblock")
}

fn read_http_header_exact(stream: &mut TcpStream) -> Result<Vec<u8>, String> {
    let mut header = Vec::with_capacity(256);
    let mut byte = [0u8; 1];
    while header.len() < MAX_PROXY_HEADER_BYTES {
        match stream.read(&mut byte) {
            Ok(0) => return Err("代理在返回 CONNECT 响应前关闭了连接".into()),
            Ok(_) => {
                header.push(byte[0]);
                if header.ends_with(b"\r\n\r\n") {
                    return Ok(header);
                }
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(format!("读取代理响应失败：{e}")),
        }
    }
    Err("代理响应头过长".into())
}

fn connect_via_http_proxy(
    proxy: &crate::flclash::LocalProxyEndpoint,
    host: &str,
    port: u16,
    timeout: Duration,
) -> Result<TcpStream, (String, Option<u16>)> {
    let addr = format!("{}:{}", proxy.host, proxy.port)
        .to_socket_addrs()
        .map_err(|e| (format!("解析本地代理地址失败：{e}"), None))?
        .next()
        .ok_or_else(|| ("本地代理地址无效".to_string(), None))?;
    let mut stream = TcpStream::connect_timeout(&addr, timeout)
        .map_err(|e| (format!("连接本地代理 {}:{} 失败：{e}", proxy.host, proxy.port), None))?;
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    let req = build_http_connect_request(host, port, proxy.auth_basic.as_deref());
    stream
        .write_all(&req)
        .and_then(|_| stream.flush())
        .map_err(|e| (format!("发送 HTTP CONNECT 请求失败：{e}"), None))?;
    let raw_header = read_http_header_exact(&mut stream).map_err(|e| (e, None))?;
    let status = parse_http_connect_status(&raw_header).map_err(|e| (e, None))?;
    if status == 200 {
        Ok(stream)
    } else if status == 407 {
        Err(("本地代理返回 407（Proxy Authentication Required）".into(), Some(407)))
    } else {
        Err((format!("本地代理 CONNECT 失败（HTTP {status}）"), Some(status)))
    }
}

fn logical_line_text(line: &LogicalLine) -> String {
    let raw = String::from_utf8_lossy(line.first_text());
    raw.trim().to_string()
}

trait ImapStream: Read + Write {
    fn set_read_timeout(&mut self, timeout: Duration) -> io::Result<()>;
}

// 始终保持明确的读取期限，避免断网或半行卡死后无限阻塞。
struct TlsTransport(TlsStream<TcpStream>);

impl Read for TlsTransport {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.0.read(buf)
    }
}

impl Write for TlsTransport {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.0.flush()
    }
}

impl ImapStream for TlsTransport {
    fn set_read_timeout(&mut self, timeout: Duration) -> io::Result<()> {
        self.0.get_ref().set_read_timeout(Some(timeout))
    }
}

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
enum WireError {
    Timeout,
    PartialTimeout,
    Eof,
    Bye,
    TagMismatch,
    No,
    Bad,
    Protocol,
    Io,
}

#[derive(Debug, Eq, PartialEq)]
enum Segment {
    Text(Vec<u8>),
    Literal(Vec<u8>),
}

#[derive(Debug)]
struct LogicalLine {
    segments: Vec<Segment>,
}

impl LogicalLine {
    fn first_text(&self) -> &[u8] {
        match self.segments.first() {
            Some(Segment::Text(bytes)) => bytes.as_slice(),
            _ => &[],
        }
    }

    fn is_single_text_eq_ignore_ascii_case(&self, target: &[u8]) -> bool {
        self.segments.len() == 1 && self.first_text().eq_ignore_ascii_case(target)
    }
}

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
enum TaggedStatus {
    Ok,
    No,
    Bad,
    Other,
}

struct TaggedResponse<'a> {
    tag: &'a str,
    status: TaggedStatus,
    rest: &'a [u8],
}

#[derive(Default)]
struct MailboxInfo {
    exists: u32,
    uid_validity: Option<u32>,
    uid_next: Option<u32>,
}

struct InboxCore<S: ImapStream> {
    reader: BufReader<S>,
    tag: u32,
    idle_timeout: Duration,
}

impl<S: ImapStream> InboxCore<S> {
    fn new(stream: S, idle_timeout: Duration) -> Self {
        Self {
            reader: BufReader::new(stream),
            tag: 0,
            idle_timeout,
        }
    }

    fn set_read_timeout(&mut self, timeout: Duration) -> Result<(), WireError> {
        let effective = if timeout.is_zero() {
            Duration::from_millis(1)
        } else {
            timeout
        };
        self.reader
            .get_mut()
            .set_read_timeout(effective)
            .map_err(|_| WireError::Io)
    }

    fn next_tag(&mut self) -> String {
        self.tag = self.tag.wrapping_add(1);
        if self.tag == 0 {
            self.tag = 1;
        }
        format!("a{}", self.tag)
    }

    fn write_raw_line(&mut self, line: &[u8]) -> Result<(), WireError> {
        let stream = self.reader.get_mut();
        stream.write_all(line).map_err(|_| WireError::Io)?;
        stream.write_all(b"\r\n").map_err(|_| WireError::Io)?;
        stream.flush().map_err(|_| WireError::Io)
    }

    fn send_command(&mut self, untagged_command: &str) -> Result<String, WireError> {
        let tag = self.next_tag();
        let line = format!("{tag} {untagged_command}");
        self.write_raw_line(line.as_bytes())?;
        Ok(tag)
    }

    fn read_line_bounded(&mut self, max_len: usize) -> Result<Vec<u8>, WireError> {
        let mut out = Vec::new();
        loop {
            let chunk = match self.reader.fill_buf() {
                Ok(buf) => buf,
                Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(err)
                    if err.kind() == io::ErrorKind::TimedOut
                        || err.kind() == io::ErrorKind::WouldBlock =>
                {
                    return Err(if out.is_empty() {
                        WireError::Timeout
                    } else {
                        WireError::PartialTimeout
                    });
                }
                Err(_) => return Err(WireError::Io),
            };
            if chunk.is_empty() {
                return Err(WireError::Eof);
            }
            if let Some(pos) = chunk.iter().position(|&b| b == b'\n') {
                if out.len().saturating_add(pos) > max_len {
                    self.reader.consume(pos + 1);
                    return Err(WireError::Protocol);
                }
                out.extend_from_slice(&chunk[..pos]);
                self.reader.consume(pos + 1);
                if out.last() == Some(&b'\r') {
                    out.pop();
                }
                return Ok(out);
            }
            let take = chunk.len();
            if out.len().saturating_add(take) > max_len {
                self.reader.consume(take);
                return Err(WireError::Protocol);
            }
            out.extend_from_slice(chunk);
            self.reader.consume(take);
        }
    }

    fn read_exact_literal(&mut self, len: usize) -> Result<Vec<u8>, WireError> {
        let mut data = vec![0u8; len];
        let mut offset = 0usize;
        while offset < len {
            match self.reader.read(&mut data[offset..]) {
                Ok(0) => return Err(WireError::Eof),
                Ok(n) => offset += n,
                Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(err)
                    if err.kind() == io::ErrorKind::TimedOut
                        || err.kind() == io::ErrorKind::WouldBlock =>
                {
                    return Err(WireError::PartialTimeout);
                }
                Err(_) => return Err(WireError::Io),
            }
        }
        Ok(data)
    }

    fn read_item(&mut self) -> Result<LogicalLine, WireError> {
        let first = self.read_line_bounded(MAX_LINE_BYTES)?;
        let mut total_bytes = first.len();
        if is_single_line_response(&first) {
            return Ok(LogicalLine {
                segments: vec![Segment::Text(first)],
            });
        }
        let mut segments = Vec::new();
        let mut current = first;
        let mut literals_read = 0usize;
        loop {
            let Some((prefix_end, literal_len)) = parse_trailing_literal(&current) else {
                segments.push(Segment::Text(current));
                return Ok(LogicalLine { segments });
            };
            if literals_read >= MAX_LITERALS_PER_ITEM || literal_len > MAX_LITERAL_BYTES {
                return Err(WireError::Protocol);
            }
            total_bytes = total_bytes
                .checked_add(literal_len)
                .ok_or(WireError::Protocol)?;
            if total_bytes > MAX_ITEM_BYTES {
                return Err(WireError::Protocol);
            }
            current.truncate(prefix_end);
            segments.push(Segment::Text(current));
            let literal = self.read_exact_literal(literal_len)?;
            segments.push(Segment::Literal(literal));
            literals_read += 1;

            let cont = match self.read_line_bounded(MAX_LINE_BYTES) {
                Ok(line) => line,
                Err(WireError::Timeout) => return Err(WireError::PartialTimeout),
                Err(err) => return Err(err),
            };
            total_bytes = total_bytes
                .checked_add(cont.len())
                .ok_or(WireError::Protocol)?;
            if total_bytes > MAX_ITEM_BYTES {
                return Err(WireError::Protocol);
            }
            current = cont;
        }
    }

    fn read_until_tagged(
        &mut self,
        expected_tag: &str,
    ) -> Result<(Vec<LogicalLine>, LogicalLine), WireError> {
        let mut untagged = Vec::new();
        loop {
            let item = self.read_item()?;
            let first = item.first_text();
            if first.starts_with(b"+") {
                return Err(WireError::Protocol);
            }
            if is_untagged_bye(first) {
                return Err(WireError::Bye);
            }
            if first.starts_with(b"* ") || first == b"*" {
                if untagged.len() >= MAX_UNTAGGED_PER_CMD {
                    return Err(WireError::Protocol);
                }
                untagged.push(item);
                continue;
            }
            let Some(tagged) = parse_tagged_response(first) else {
                return Err(WireError::Protocol);
            };
            if tagged.tag != expected_tag {
                crate::log_warn!(
                    "[mail] IMAP 应答标签不匹配：期望 {expected_tag}，实际 {}，即将断开重连",
                    tagged.tag
                );
                return Err(WireError::TagMismatch);
            }
            return match tagged.status {
                TaggedStatus::Ok => Ok((untagged, item)),
                TaggedStatus::No => Err(WireError::No),
                TaggedStatus::Bad => Err(WireError::Bad),
                TaggedStatus::Other => Err(WireError::Protocol),
            };
        }
    }

    fn command(
        &mut self,
        untagged_command: &str,
    ) -> Result<(Vec<LogicalLine>, LogicalLine), WireError> {
        let tag = self.send_command(untagged_command)?;
        self.read_until_tagged(&tag)
    }

    #[cfg(test)]
    fn connect_handshake(
        &mut self,
        address: &str,
        secret: &str,
    ) -> Result<(Cursor, bool), &'static str> {
        self.connect_handshake_detailed(address, secret, "测试连接")
            .map_err(|err| if err.is_auth_failure { AUTH } else { NETWORK })
    }

    fn connect_handshake_detailed(
        &mut self,
        address: &str,
        secret: &str,
        transport: &str,
    ) -> Result<(Cursor, bool), ConnectError> {
        let greeting = self.read_item().map_err(|err| {
            ConnectError::new(
                "IMAP 问候语读取失败",
                format!("{transport} · 读取 IMAP 问候语失败（{err:?}）"),
                false,
                transport,
            )
        })?;
        let gtext = greeting.first_text();
        if !starts_with_status_keyword(gtext, b"* OK")
            && !starts_with_status_keyword(gtext, b"* PREAUTH")
        {
            let sample = sanitize_mail_error_text(&logical_line_text(&greeting), &[secret]);
            return Err(ConnectError::new(
                "IMAP 服务返回异常问候",
                format!("{transport} · 服务端响应：{sample}"),
                false,
                transport,
            ));
        }

        if contains_crlf(address) || contains_crlf(secret) {
            return Err(ConnectError::new(
                AUTH,
                format!("{transport} · 凭据包含非法换行字符"),
                true,
                transport,
            ));
        }
        let login_cmd = format!(
            "LOGIN {} {}",
            quote_imap_string(address),
            quote_imap_string(secret)
        );
        match self.command_with_raw(&login_cmd) {
            Ok(_) => {}
            Err((err, raw_line)) => {
                let safe_raw = sanitize_mail_error_text(&raw_line, &[secret]);
                let is_auth = matches!(err, WireError::No | WireError::Bad);
                let summary = if is_auth {
                    "认证失败（请检查应用专用密码或授权码）"
                } else {
                    NETWORK
                };
                return Err(ConnectError::new(
                    summary,
                    format!("{transport} · LOGIN 失败（{err:?}）：{safe_raw}"),
                    is_auth,
                    transport,
                ));
            }
        }

        let (cap_untagged, cap_done) = self
            .command_with_raw("CAPABILITY")
            .map_err(|(err, raw)| {
                ConnectError::new(
                    "读取邮箱能力失败",
                    format!("{transport} · CAPABILITY 失败（{err:?}）：{}", sanitize_mail_error_text(&raw, &[secret])),
                    false,
                    transport,
                )
            })?;
        let idle = has_capability(&cap_untagged, &cap_done, "IDLE");

        // ID 是可选扩展，部分服务器会返回未标记 ID 行，这里统一安全忽略。
        let (exam_untagged, exam_done) = self
            .command_with_raw("EXAMINE \"INBOX\"")
            .map_err(|(err, raw)| {
                ConnectError::new(
                    "无法只读打开收件箱",
                    format!("{transport} · EXAMINE INBOX 失败（{err:?}）：{}", sanitize_mail_error_text(&raw, &[secret])),
                    false,
                    transport,
                )
            })?;
        let mailbox = parse_mailbox_info(&exam_untagged, &exam_done);
        let validity = mailbox.uid_validity.ok_or_else(|| {
            ConnectError::new(
                "邮箱未返回收件箱标识",
                format!("{transport} · EXAMINE 缺少 UIDVALIDITY"),
                false,
                transport,
            )
        })?;
        let last = match mailbox.uid_next {
            Some(next) if next > 0 => next - 1,
            _ if mailbox.exists == 0 => 0,
            _ => {
                let (fetch_untagged, _) = self
                    .command_with_raw(&format!("FETCH {} (UID)", mailbox.exists))
                    .map_err(|(err, raw)| {
                        ConnectError::new(
                            "读取最近邮件编号失败",
                            format!("{transport} · FETCH UID 失败（{err:?}）：{}", sanitize_mail_error_text(&raw, &[secret])),
                            false,
                            transport,
                        )
                    })?;
                parse_fetch_rows(&fetch_untagged)
                    .into_iter()
                    .find_map(|row| row.uid)
                    .ok_or_else(|| {
                        ConnectError::new(
                            "无法取得收件起点",
                            format!("{transport} · FETCH 未返回 UID"),
                            false,
                            transport,
                        )
                    })?
            }
        };
        Ok((Cursor { validity, last }, idle))
    }

    fn command_with_raw(
        &mut self,
        untagged_command: &str,
    ) -> Result<(Vec<LogicalLine>, LogicalLine), (WireError, String)> {
        let tag = self.send_command(untagged_command).map_err(|e| (e, String::new()))?;
        let mut untagged = Vec::new();
        loop {
            let item = self.read_item().map_err(|e| (e, String::new()))?;
            let first = item.first_text();
            if first.starts_with(b"+") {
                return Err((WireError::Protocol, logical_line_text(&item)));
            }
            if is_untagged_bye(first) {
                return Err((WireError::Bye, logical_line_text(&item)));
            }
            if first.starts_with(b"* ") || first == b"*" {
                if untagged.len() >= MAX_UNTAGGED_PER_CMD {
                    return Err((WireError::Protocol, "过多未标记响应".into()));
                }
                untagged.push(item);
                continue;
            }
            let Some(tagged) = parse_tagged_response(first) else {
                return Err((WireError::Protocol, logical_line_text(&item)));
            };
            if tagged.tag != tag {
                crate::log_warn!(
                    "[mail] IMAP 应答标签不匹配：期望 {tag}，实际 {}，即将断开重连",
                    tagged.tag
                );
                return Err((WireError::TagMismatch, logical_line_text(&item)));
            }
            return match tagged.status {
                TaggedStatus::Ok => Ok((untagged, item)),
                TaggedStatus::No => Err((WireError::No, logical_line_text(&item))),
                TaggedStatus::Bad => Err((WireError::Bad, logical_line_text(&item))),
                TaggedStatus::Other => Err((WireError::Protocol, logical_line_text(&item))),
            };
        }
    }

    fn new_uids_after(&mut self, last: u32) -> Result<Vec<u32>, &'static str> {
        let Some(first) = last.checked_add(1) else {
            return Ok(Vec::new());
        };
        let query = format!("UID SEARCH UID {first}:*");
        let (untagged, _) = self.command(&query).map_err(|_| READ)?;
        let mut uids = parse_search_uids(&untagged);
        uids.retain(|&uid| uid > last);
        // IMAP 区间允许逆向，空增量时服务端也可能返回最后一封旧邮件。
        uids.sort_unstable();
        uids.dedup();
        Ok(uids)
    }

    fn get(&mut self, uid: u32) -> Result<Option<content::Content>, &'static str> {
        // 限制单封下载量。有大附件的邮件仍可从前段提取标题、发件人和正文。
        let query = format!("UID FETCH {uid} (UID RFC822.SIZE BODY.PEEK[]<0.524288>)");
        let (untagged, _) = self.command(&query).map_err(|_| READ)?;
        let rows = parse_fetch_rows(&untagged);
        let chosen = rows
            .iter()
            .find(|row| row.uid == Some(uid) && row.body.is_some())
            .or_else(|| rows.iter().find(|row| row.uid == Some(uid)));
        let Some(row) = chosen else {
            return Ok(None);
        };
        let bytes = row.body.as_deref().ok_or("邮箱未返回邮件内容")?;
        let complete = row
            .size
            .map_or(bytes.len() < 524288, |size| bytes.len() >= size as usize);
        Ok(Some(content::extract(bytes, complete)))
    }

    fn wait(&mut self) -> Result<(), &'static str> {
        self.set_read_timeout(IO_TIMEOUT).map_err(|_| READ)?;
        let idle_tag = self.send_command("IDLE").map_err(|_| READ)?;

        // 阶段一：等待 + 续行。RFC 2177 允许服务器在 + 之前推送未标记更新。
        let mut saw_update = false;
        let mut pre_lines = 0usize;
        loop {
            let item = self.read_item().map_err(|_| READ)?;
            let first = item.first_text();
            if first.starts_with(b"+") {
                break;
            }
            if is_untagged_bye(first) {
                return Err(READ);
            }
            if first.starts_with(b"* ") || first == b"*" {
                pre_lines += 1;
                if pre_lines > MAX_PRE_IDLE_LINES {
                    return Err(READ);
                }
                saw_update = true;
                continue;
            }
            if let Some(tagged) = parse_tagged_response(first) {
                if tagged.tag != idle_tag {
                    crate::log_warn!(
                        "[mail] IMAP IDLE 握手标签不匹配：期望 {idle_tag}，实际 {}，即将断开重连",
                        tagged.tag
                    );
                    return Err(READ);
                }
                return match tagged.status {
                    TaggedStatus::No | TaggedStatus::Bad => Err(IDLE_REFUSED),
                    TaggedStatus::Ok | TaggedStatus::Other => Err(READ),
                };
            }
            return Err(READ);
        }

        // 阶段二：等待邮箱变化、保活行或干净超时。绝不把半行超时当作正常超时。
        let mut already_terminated = false;
        let mut server_ok_early = false;
        if !saw_update {
            let deadline = Instant::now() + self.idle_timeout;
            let mut keepalives = 0usize;
            loop {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                if self.set_read_timeout(remaining).is_err() {
                    let _ = self.set_read_timeout(IO_TIMEOUT);
                    return Err(READ);
                }
                match self.read_item() {
                    Err(WireError::Timeout) => break,
                    Err(_) => {
                        let _ = self.set_read_timeout(IO_TIMEOUT);
                        return Err(READ);
                    }
                    Ok(item) => {
                        if item.is_single_text_eq_ignore_ascii_case(b"* OK Still here") {
                            keepalives += 1;
                            if keepalives > MAX_IDLE_KEEPALIVES {
                                break;
                            }
                            continue;
                        }
                        let first = item.first_text();
                        if is_untagged_bye(first) {
                            let _ = self.set_read_timeout(IO_TIMEOUT);
                            return Err(READ);
                        }
                        if first.starts_with(b"* ") || first == b"*" {
                            break;
                        }
                        // 服务器单方面提前结束 IDLE 时直接校验标签，不补发多余 DONE。
                        if let Some(tagged) = parse_tagged_response(first) {
                            already_terminated = true;
                            if tagged.tag != idle_tag {
                                crate::log_warn!(
                                    "[mail] IMAP IDLE 结束标签不匹配：期望 {idle_tag}，实际 {}，即将断开重连",
                                    tagged.tag
                                );
                                let _ = self.set_read_timeout(IO_TIMEOUT);
                                return Err(READ);
                            }
                            server_ok_early = tagged.status == TaggedStatus::Ok;
                            break;
                        }
                        let _ = self.set_read_timeout(IO_TIMEOUT);
                        return Err(READ);
                    }
                }
            }
        }

        // 阶段三：显式恢复超时并终止 IDLE，任何错误都向上返回强制断开重连。
        self.set_read_timeout(IO_TIMEOUT).map_err(|_| READ)?;
        if already_terminated {
            return if server_ok_early { Ok(()) } else { Err(READ) };
        }
        self.write_raw_line(b"DONE").map_err(|_| READ)?;
        self.read_until_tagged(&idle_tag).map(|_| ()).map_err(|_| READ)
    }
}

pub(super) struct Inbox {
    core: InboxCore<TlsTransport>,
    pub socket: TcpStream,
    pub baseline: Cursor,
    pub idle: bool,
    pub transport: String,
}

fn finish_tls_and_handshake(
    host: &str,
    tcp: TcpStream,
    timeout: Duration,
    address: &str,
    secret: &str,
    transport: &str,
    extra_secrets: &[&str],
) -> Result<Inbox, ConnectError> {
    let mut all_secrets = Vec::with_capacity(extra_secrets.len() + 1);
    all_secrets.push(secret);
    all_secrets.extend_from_slice(extra_secrets);
    let _ = tcp.set_read_timeout(Some(timeout));
    let _ = tcp.set_write_timeout(Some(timeout));
    let socket = tcp.try_clone().map_err(|e| {
        ConnectError::new(
            NETWORK,
            format!("{transport} · 克隆套接字失败：{}", sanitize_mail_error_text(&e.to_string(), &all_secrets)),
            false,
            transport,
        )
    })?;
    let connector = TlsConnector::new().map_err(|e| {
        ConnectError::new(
            "初始化 TLS 失败",
            format!("{transport} · TLS 初始化失败：{}", sanitize_mail_error_text(&e.to_string(), &all_secrets)),
            false,
            transport,
        )
    })?;
    let tls = connector.connect(host, tcp).map_err(|e| {
        let safe_err = sanitize_mail_error_text(&e.to_string(), &all_secrets);
        let summary = if is_eof_or_reset_error(&safe_err) {
            "TLS 被远端断开（节点可能拦截 993 端口，请为 imap.gmail.com 换节点）"
        } else if is_timeout_error(&safe_err) {
            "TLS 握手超时（请检查代理或节点连通性）"
        } else {
            "TLS 握手失败"
        };
        ConnectError::new(
            summary,
            format!("{transport} · TLS 握手失败（{host}:993）：{safe_err}"),
            false,
            transport,
        )
    })?;
    let mut core = InboxCore::new(TlsTransport(tls), IDLE_TIMEOUT);
    let (baseline, idle) = core.connect_handshake_detailed(address, secret, transport)?;
    Ok(Inbox {
        core,
        socket,
        baseline,
        idle,
        transport: transport.to_string(),
    })
}

fn connect_direct(
    host: &str,
    timeout: Duration,
    address: &str,
    secret: &str,
) -> Result<Inbox, ConnectError> {
    let start = Instant::now();
    let addrs: Vec<_> = match (host, 993).to_socket_addrs() {
        Ok(iter) => iter.collect(),
        Err(e) => {
            return Err(ConnectError::new(
                "域名解析失败",
                format!("直连 · DNS 解析 {host} 失败（{}ms）：{}", start.elapsed().as_millis(), sanitize_mail_error_text(&e.to_string(), &[secret])),
                false,
                "直连",
            ));
        }
    };
    if addrs.is_empty() {
        return Err(ConnectError::new(
            "域名解析为空",
            format!("直连 · DNS 未返回 {host} 地址"),
            false,
            "直连",
        ));
    }
    let first_ip = addrs[0].ip();
    let fake_ip = is_fake_ip(first_ip);
    let transport = if fake_ip { "TUN 代理" } else { "直连" };
    let mut last_err = String::new();
    let mut connected_tcp = None;
    for addr in addrs.iter().take(4) {
        match TcpStream::connect_timeout(addr, timeout) {
            Ok(tcp) => {
                connected_tcp = Some(tcp);
                break;
            }
            Err(e) => last_err = e.to_string(),
        }
    }
    let Some(tcp) = connected_tcp else {
        let safe_err = sanitize_mail_error_text(&last_err, &[secret]);
        let summary = if is_timeout_error(&safe_err) {
            "连接超时（未走代理）"
        } else {
            NETWORK
        };
        return Err(ConnectError::new(
            summary,
            format!(
                "{transport} · TCP 连接 {first_ip}:993{} 失败（{}ms）：{safe_err}",
                if fake_ip { " [Fake-IP]" } else { "" },
                start.elapsed().as_millis()
            ),
            false,
            transport,
        ));
    };
    finish_tls_and_handshake(host, tcp, timeout, address, secret, transport, &[]).map_err(|mut err| {
        let tag = if fake_ip { format!(" [Fake-IP {first_ip}]") } else { format!(" [{first_ip}]") };
        err.detail = format!("{}{tag} · 耗时 {}ms", err.detail, start.elapsed().as_millis());
        err
    })
}

impl Inbox {
    pub fn connect(provider: Provider, address: &str, secret: &str) -> Result<Self, ConnectError> {
        match provider {
            Provider::Qq => connect_direct("imap.qq.com", IO_TIMEOUT, address, secret),
            Provider::Gmail => {
                let host = "imap.gmail.com";
                let direct_err = match connect_direct(host, GMAIL_DIRECT_TIMEOUT, address, secret) {
                    Ok(inbox) => return Ok(inbox),
                    Err(err) if err.is_auth_failure => return Err(err),
                    Err(err) => err,
                };

                // 直连/TUN 失败时自动回退至本机 FlClash 混合代理端口 HTTP CONNECT 隧道
                let Some(proxy) = crate::flclash::discover_local_proxy_endpoint(None) else {
                    let mut out = direct_err;
                    out.detail = format!("{} | 未检测到本机 FlClash 代理端口，无法自动回退", out.detail);
                    return Err(out);
                };
                let proxy_label = format!("本地代理 {}:{}", proxy.host, proxy.port);
                let proxy_start = Instant::now();
                let proxy_secret_slice: Vec<&str> = proxy
                    .auth_basic
                    .as_deref()
                    .into_iter()
                    .collect();

                let tunneled = match connect_via_http_proxy(&proxy, host, 993, GMAIL_PROXY_TIMEOUT) {
                    Ok(tcp) => tcp,
                    Err((msg, status)) => {
                        let mut all_s = vec![secret];
                        all_s.extend_from_slice(&proxy_secret_slice);
                        let safe_msg = sanitize_mail_error_text(&msg, &all_s);
                        let summary = if status == Some(407) {
                            "本地代理认证失败（407）"
                        } else if is_timeout_error(&safe_msg) {
                            "连接超时（本地代理无响应）"
                        } else {
                            direct_err.summary.as_str()
                        };
                        return Err(ConnectError::new(
                            summary,
                            format!(
                                "{} | {proxy_label} · {}（{}ms）",
                                direct_err.detail,
                                safe_msg,
                                proxy_start.elapsed().as_millis()
                            ),
                            false,
                            proxy_label,
                        ));
                    }
                };

                match finish_tls_and_handshake(
                    host,
                    tunneled,
                    GMAIL_PROXY_TIMEOUT,
                    address,
                    secret,
                    &proxy_label,
                    &proxy_secret_slice,
                ) {
                    Ok(inbox) => Ok(inbox),
                    Err(err) if err.is_auth_failure => Err(err),
                    Err(err) => {
                        let summary = if is_eof_or_reset_error(&err.detail) {
                            "TLS 被远端断开（当前代理节点可能拦截 993 端口，请为 imap.gmail.com 换节点）"
                        } else if is_timeout_error(&err.detail) {
                            "连接超时（代理通道 TLS 无响应）"
                        } else {
                            err.summary.as_str()
                        };
                        Err(ConnectError::new(
                            summary,
                            format!(
                                "{} | {} · 耗时 {}ms",
                                direct_err.detail,
                                err.detail,
                                proxy_start.elapsed().as_millis()
                            ),
                            false,
                            proxy_label,
                        ))
                    }
                }
            }
        }
    }

    pub fn new_uids(&mut self, binding: &Binding) -> Result<Vec<u32>, &'static str> {
        self.core.new_uids_after(binding.cursor.last)
    }

    pub fn get(&mut self, uid: u32) -> Result<Option<content::Content>, &'static str> {
        self.core.get(uid)
    }

    pub fn wait(&mut self) -> Result<(), &'static str> {
        self.core.wait()
    }
}

fn contains_crlf(s: &str) -> bool {
    s.bytes().any(|b| b == b'\r' || b == b'\n')
}

fn quote_imap_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for ch in value.chars() {
        if ch == '\\' || ch == '"' {
            out.push('\\');
        }
        out.push(ch);
    }
    out.push('"');
    out
}

fn starts_with_status_keyword(line: &[u8], prefix: &[u8]) -> bool {
    if line.len() < prefix.len() || !line[..prefix.len()].eq_ignore_ascii_case(prefix) {
        return false;
    }
    line.len() == prefix.len() || line[prefix.len()] == b' '
}

fn is_untagged_bye(line: &[u8]) -> bool {
    starts_with_status_keyword(line, b"* BYE")
}

fn is_single_line_response(line: &[u8]) -> bool {
    line.starts_with(b"+")
        || !(line.starts_with(b"* ") || line == b"*")
        || starts_with_status_keyword(line, b"* OK")
        || starts_with_status_keyword(line, b"* NO")
        || starts_with_status_keyword(line, b"* BAD")
        || starts_with_status_keyword(line, b"* BYE")
        || starts_with_status_keyword(line, b"* PREAUTH")
}

fn parse_trailing_literal(line: &[u8]) -> Option<(usize, usize)> {
    if line.last() != Some(&b'}') {
        return None;
    }
    let open = line.iter().rposition(|&b| b == b'{')?;
    if open > 0 && !matches!(line[open - 1], b' ' | b'(') {
        return None;
    }
    // 忽略未闭合双引号字符串内部的 `{123}`。
    let mut in_quotes = false;
    let mut escaped = false;
    for &b in &line[..open] {
        if in_quotes {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_quotes = false;
            }
        } else if b == b'"' {
            in_quotes = true;
        }
    }
    if in_quotes {
        return None;
    }
    let digits = &line[open + 1..line.len() - 1];
    if digits.is_empty() || !digits.iter().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let num_str = std::str::from_utf8(digits).ok()?;
    let len = num_str.parse::<usize>().ok()?;
    Some((open, len))
}

fn parse_tagged_response(line: &[u8]) -> Option<TaggedResponse<'_>> {
    if line.is_empty() || line.starts_with(b"*") || line.starts_with(b"+") {
        return None;
    }
    let sp1 = line.iter().position(|&b| b == b' ')?;
    if sp1 == 0 {
        return None;
    }
    let tag = std::str::from_utf8(&line[..sp1]).ok()?;
    let after_tag = &line[sp1 + 1..];
    let (status_bytes, rest) = match after_tag.iter().position(|&b| b == b' ') {
        Some(sp2) => (&after_tag[..sp2], &after_tag[sp2 + 1..]),
        None => (after_tag, &[][..]),
    };
    let status = if status_bytes.eq_ignore_ascii_case(b"OK") {
        TaggedStatus::Ok
    } else if status_bytes.eq_ignore_ascii_case(b"NO") {
        TaggedStatus::No
    } else if status_bytes.eq_ignore_ascii_case(b"BAD") {
        TaggedStatus::Bad
    } else {
        TaggedStatus::Other
    };
    Some(TaggedResponse { tag, status, rest })
}

fn extract_response_code(rest: &[u8]) -> Option<&[u8]> {
    let trimmed = trim_ascii_start(rest);
    if trimmed.first() != Some(&b'[') {
        return None;
    }
    let end = trimmed.iter().position(|&b| b == b']')?;
    Some(&trimmed[1..end])
}

fn trim_ascii_start(mut bytes: &[u8]) -> &[u8] {
    while let Some(&b) = bytes.first() {
        if b == b' ' || b == b'\t' {
            bytes = &bytes[1..];
        } else {
            break;
        }
    }
    bytes
}

fn has_capability(untagged: &[LogicalLine], done: &LogicalLine, cap: &str) -> bool {
    for item in untagged {
        let line = item.first_text();
        if let Some(rest) = strip_untagged_prefix(line, b"CAPABILITY") {
            if contains_ascii_token_ci(rest, cap.as_bytes()) {
                return true;
            }
        }
    }
    if let Some(tagged) = parse_tagged_response(done.first_text()) {
        if let Some(code) = extract_response_code(tagged.rest) {
            if let Some(rest) = strip_keyword_ci(code, b"CAPABILITY") {
                if contains_ascii_token_ci(rest, cap.as_bytes()) {
                    return true;
                }
            }
        }
    }
    false
}

fn strip_untagged_prefix<'a>(line: &'a [u8], keyword: &[u8]) -> Option<&'a [u8]> {
    let after_star = line.strip_prefix(b"* ")?;
    strip_keyword_ci(after_star, keyword)
}

fn strip_keyword_ci<'a>(bytes: &'a [u8], keyword: &[u8]) -> Option<&'a [u8]> {
    if bytes.len() < keyword.len() || !bytes[..keyword.len()].eq_ignore_ascii_case(keyword) {
        return None;
    }
    if bytes.len() == keyword.len() {
        Some(&[])
    } else if bytes[keyword.len()] == b' ' {
        Some(&bytes[keyword.len() + 1..])
    } else {
        None
    }
}

fn contains_ascii_token_ci(bytes: &[u8], target: &[u8]) -> bool {
    bytes
        .split(|&b| b == b' ' || b == b'\t')
        .any(|tok| !tok.is_empty() && tok.eq_ignore_ascii_case(target))
}

fn parse_u32_ascii(bytes: &[u8]) -> Option<u32> {
    if bytes.is_empty() || !bytes.iter().all(|b| b.is_ascii_digit()) {
        return None;
    }
    std::str::from_utf8(bytes).ok()?.parse::<u32>().ok()
}

fn parse_u64_ascii(bytes: &[u8]) -> Option<u64> {
    if bytes.is_empty() || !bytes.iter().all(|b| b.is_ascii_digit()) {
        return None;
    }
    std::str::from_utf8(bytes).ok()?.parse::<u64>().ok()
}

fn parse_mailbox_info(untagged: &[LogicalLine], done: &LogicalLine) -> MailboxInfo {
    let mut info = MailboxInfo::default();
    for item in untagged {
        let line = item.first_text();
        let Some(after_star) = line.strip_prefix(b"* ") else {
            continue;
        };
        let parts: Vec<&[u8]> = after_star
            .split(|&b| b == b' ')
            .filter(|s| !s.is_empty())
            .collect();
        if parts.len() >= 2 && parts[1].eq_ignore_ascii_case(b"EXISTS") {
            if let Some(count) = parse_u32_ascii(parts[0]) {
                info.exists = count;
            }
        }
        if starts_with_status_keyword(line, b"* OK") {
            if let Some(rest) = strip_keyword_ci(after_star, b"OK") {
                apply_mailbox_response_code(rest, &mut info);
            }
        }
    }
    if let Some(tagged) = parse_tagged_response(done.first_text()) {
        apply_mailbox_response_code(tagged.rest, &mut info);
    }
    info
}

fn apply_mailbox_response_code(rest: &[u8], info: &mut MailboxInfo) {
    let Some(code) = extract_response_code(rest) else {
        return;
    };
    let mut parts = code.split(|&b| b == b' ').filter(|s| !s.is_empty());
    let (Some(key), Some(val)) = (parts.next(), parts.next()) else {
        return;
    };
    if key.eq_ignore_ascii_case(b"UIDVALIDITY") {
        if let Some(n) = parse_u32_ascii(val) {
            info.uid_validity = Some(n);
        }
    } else if key.eq_ignore_ascii_case(b"UIDNEXT") {
        if let Some(n) = parse_u32_ascii(val) {
            info.uid_next = Some(n);
        }
    }
}

fn parse_search_uids(untagged: &[LogicalLine]) -> Vec<u32> {
    let mut uids = Vec::new();
    for item in untagged {
        let Some(rest) = strip_untagged_prefix(item.first_text(), b"SEARCH") else {
            continue;
        };
        for tok in rest.split(|&b| b == b' ' || b == b'\t') {
            if let Some(uid) = parse_u32_ascii(tok) {
                uids.push(uid);
            }
        }
    }
    uids
}

struct FetchRow {
    uid: Option<u32>,
    size: Option<u64>,
    body: Option<Vec<u8>>,
}

enum Token<'a> {
    LParen,
    RParen,
    Atom(&'a [u8]),
    Quoted(Vec<u8>),
    Literal(&'a [u8]),
}

fn parse_fetch_rows(untagged: &[LogicalLine]) -> Vec<FetchRow> {
    let mut rows = Vec::new();
    for item in untagged {
        if let Some(row) = parse_single_fetch_item(item) {
            rows.push(row);
        }
    }
    rows
}

fn parse_single_fetch_item(item: &LogicalLine) -> Option<FetchRow> {
    let tokens = tokenize_fetch_item(item)?;
    // 跳过 "* <seq> FETCH"
    if tokens.len() < 4 {
        return None;
    }
    match (&tokens[0], &tokens[1], &tokens[2], &tokens[3]) {
        (Token::Atom(b"*"), Token::Atom(seq), Token::Atom(kw), Token::LParen)
            if parse_u64_ascii(seq).is_some() && kw.eq_ignore_ascii_case(b"FETCH") => {}
        _ => return None,
    }
    let mut row = FetchRow {
        uid: None,
        size: None,
        body: None,
    };
    let mut idx = 4usize;
    while idx < tokens.len() {
        match &tokens[idx] {
            Token::RParen => break,
            Token::Atom(name) => {
                idx += 1;
                if idx >= tokens.len() {
                    break;
                }
                if name.eq_ignore_ascii_case(b"UID") {
                    if let Token::Atom(val) = &tokens[idx] {
                        row.uid = parse_u32_ascii(val);
                    }
                    idx += 1;
                } else if name.eq_ignore_ascii_case(b"RFC822.SIZE") {
                    if let Token::Atom(val) = &tokens[idx] {
                        row.size = parse_u64_ascii(val);
                    }
                    idx += 1;
                } else if is_full_body_key(name) {
                    match &tokens[idx] {
                        Token::Literal(bytes) => {
                            row.body = Some((*bytes).to_vec());
                        }
                        Token::Quoted(bytes) => {
                            row.body = Some(bytes.clone());
                        }
                        Token::Atom(val) if val.eq_ignore_ascii_case(b"NIL") => {}
                        Token::LParen => {
                            idx = skip_balanced_list(&tokens, idx);
                            continue;
                        }
                        _ => {}
                    }
                    idx += 1;
                } else if matches!(tokens[idx], Token::LParen) {
                    idx = skip_balanced_list(&tokens, idx);
                } else {
                    idx += 1;
                }
            }
            Token::LParen => {
                idx = skip_balanced_list(&tokens, idx);
            }
            _ => {
                idx += 1;
            }
        }
    }
    Some(row)
}

fn is_full_body_key(name: &[u8]) -> bool {
    if name.eq_ignore_ascii_case(b"RFC822") || name.eq_ignore_ascii_case(b"BODY[]") {
        return true;
    }
    // 支持 BODY[]<origin> 等带偏移标记的全邮件响应键。
    name.len() > 6 && name[..6].eq_ignore_ascii_case(b"BODY[]") && name[6] == b'<'
}

fn skip_balanced_list(tokens: &[Token<'_>], start: usize) -> usize {
    let mut depth = 0usize;
    let mut idx = start;
    while idx < tokens.len() {
        match tokens[idx] {
            Token::LParen => depth += 1,
            Token::RParen => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return idx + 1;
                }
            }
            _ => {}
        }
        idx += 1;
    }
    tokens.len()
}

fn tokenize_fetch_item(item: &LogicalLine) -> Option<Vec<Token<'_>>> {
    let mut tokens = Vec::new();
    for seg in &item.segments {
        match seg {
            Segment::Literal(bytes) => tokens.push(Token::Literal(bytes.as_slice())),
            Segment::Text(bytes) => {
                let mut i = 0usize;
                while i < bytes.len() {
                    let b = bytes[i];
                    if b == b' ' || b == b'\t' {
                        i += 1;
                        continue;
                    }
                    if b == b'(' {
                        tokens.push(Token::LParen);
                        i += 1;
                        continue;
                    }
                    if b == b')' {
                        tokens.push(Token::RParen);
                        i += 1;
                        continue;
                    }
                    if b == b'"' {
                        i += 1;
                        let mut val = Vec::new();
                        let mut closed = false;
                        while i < bytes.len() {
                            let c = bytes[i];
                            if c == b'\\' && i + 1 < bytes.len() {
                                val.push(bytes[i + 1]);
                                i += 2;
                            } else if c == b'"' {
                                i += 1;
                                closed = true;
                                break;
                            } else {
                                val.push(c);
                                i += 1;
                            }
                        }
                        if !closed {
                            return None;
                        }
                        tokens.push(Token::Quoted(val));
                        continue;
                    }
                    // Atom 可能包含方括号列表（例如 BODY[HEADER.FIELDS (FROM SUBJECT)]），
                    // 需按 `[` `]` 嵌套深度整体读完，避免被空格和括号切碎。
                    let start = i;
                    let mut bracket_depth = 0usize;
                    while i < bytes.len() {
                        let c = bytes[i];
                        if c == b'[' {
                            bracket_depth += 1;
                            i += 1;
                        } else if c == b']' && bracket_depth > 0 {
                            bracket_depth -= 1;
                            i += 1;
                        } else if bracket_depth == 0
                            && matches!(c, b' ' | b'\t' | b'(' | b')' | b'"')
                        {
                            break;
                        } else {
                            i += 1;
                        }
                    }
                    tokens.push(Token::Atom(&bytes[start..i]));
                }
            }
        }
    }
    Some(tokens)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    enum MockReadAction {
        Bytes(Vec<u8>),
        TimedOut,
        PartialBytesThenTimeout(Vec<u8>),
    }

    struct MockStream {
        actions: VecDeque<MockReadAction>,
        pending: Vec<u8>,
        pending_pos: usize,
        written: Vec<u8>,
        timeouts: Vec<Duration>,
        fail_after_bytes: bool,
    }

    impl MockStream {
        fn new(actions: Vec<MockReadAction>) -> Self {
            Self {
                actions: VecDeque::from(actions),
                pending: Vec::new(),
                pending_pos: 0,
                written: Vec::new(),
                timeouts: Vec::new(),
                fail_after_bytes: false,
            }
        }

        fn written_str(&self) -> String {
            String::from_utf8_lossy(&self.written).into_owned()
        }
    }

    impl Read for MockStream {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if self.pending_pos < self.pending.len() {
                let n = (self.pending.len() - self.pending_pos).min(buf.len());
                buf[..n].copy_from_slice(&self.pending[self.pending_pos..self.pending_pos + n]);
                self.pending_pos += n;
                return Ok(n);
            }
            if self.fail_after_bytes {
                self.fail_after_bytes = false;
                return Err(io::Error::new(io::ErrorKind::TimedOut, "partial timeout"));
            }
            match self.actions.pop_front() {
                Some(MockReadAction::Bytes(bytes)) => {
                    self.pending = bytes;
                    self.pending_pos = 0;
                    self.read(buf)
                }
                Some(MockReadAction::PartialBytesThenTimeout(bytes)) => {
                    self.pending = bytes;
                    self.pending_pos = 0;
                    self.fail_after_bytes = true;
                    self.read(buf)
                }
                Some(MockReadAction::TimedOut) => {
                    Err(io::Error::new(io::ErrorKind::TimedOut, "timed out"))
                }
                None => Ok(0),
            }
        }
    }

    impl Write for MockStream {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.written.extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    impl ImapStream for MockStream {
        fn set_read_timeout(&mut self, timeout: Duration) -> io::Result<()> {
            self.timeouts.push(timeout);
            Ok(())
        }
    }

    fn bytes(s: &str) -> MockReadAction {
        MockReadAction::Bytes(s.as_bytes().to_vec())
    }

    #[test]
    fn idle_done_timeout_returns_error_instead_of_swallowing_and_desyncing() {
        let stream = MockStream::new(vec![
            bytes("+ idling\r\n"),
            MockReadAction::TimedOut,
            MockReadAction::TimedOut,
        ]);
        let mut core = InboxCore::new(stream, Duration::from_secs(90));
        let err = core.wait().expect_err("DONE 超时必须返回错误强制重连");
        assert_eq!(err, READ);
        let written = core.reader.get_ref().written_str();
        assert_eq!(written, "a1 IDLE\r\nDONE\r\n");
        assert_eq!(core.reader.get_ref().timeouts.last().copied(), Some(IO_TIMEOUT));
    }

    #[test]
    fn tag_mismatch_on_uid_search_returns_error_without_panicking() {
        let stream = MockStream::new(vec![bytes("a1 OK IDLE completed\r\n")]);
        let mut core = InboxCore::new(stream, Duration::from_secs(90));
        // 模拟上一轮 tag=1 已失步，本轮发送 a2 UID SEARCH 却收到迟到的 a1 OK
        core.tag = 1;
        let err = core
            .new_uids_after(100)
            .expect_err("应答标签失步必须返回错误而非 panic");
        assert_eq!(err, READ);
        assert_eq!(core.reader.get_ref().written_str(), "a2 UID SEARCH UID 101:*\r\n");
    }

    #[test]
    fn idle_handles_untagged_before_plus_premature_ok_refusal_keepalive_and_partial_timeout() {
        // 1. + 之前出现未标记更新，收到 + 后立刻 DONE，不空等 90s
        let mut core = InboxCore::new(
            MockStream::new(vec![
                bytes("* 5 EXISTS\r\n"),
                bytes("+ idling\r\n"),
                bytes("a1 OK IDLE terminated\r\n"),
            ]),
            Duration::from_secs(90),
        );
        assert_eq!(core.wait(), Ok(()));
        assert_eq!(core.reader.get_ref().written_str(), "a1 IDLE\r\nDONE\r\n");

        // 2. + 之前直接返回 a1 OK：原 imap crate 会 unreachable!()，现在安全返回 Err(READ)
        let mut core = InboxCore::new(
            MockStream::new(vec![bytes("a1 OK unexpected\r\n")]),
            Duration::from_secs(90),
        );
        assert_eq!(core.wait(), Err(READ));

        // 3. IDLE 被 NO/BAD 拒绝映射为 IDLE_REFUSED
        for resp in ["a1 NO disabled\r\n", "a1 BAD unsupported\r\n"] {
            let mut core = InboxCore::new(
                MockStream::new(vec![bytes(resp)]),
                Duration::from_secs(90),
            );
            assert_eq!(core.wait(), Err(IDLE_REFUSED));
        }

        // 4. 忽略 "* OK Still here" 保活并在后续 EXISTS 时正常结束
        let mut core = InboxCore::new(
            MockStream::new(vec![
                bytes("+ idling\r\n"),
                bytes("* OK Still here\r\n"),
                bytes("* 9 EXISTS\r\n"),
                bytes("a1 OK done\r\n"),
            ]),
            Duration::from_secs(90),
        );
        assert_eq!(core.wait(), Ok(()));
        assert_eq!(core.reader.get_ref().written_str(), "a1 IDLE\r\nDONE\r\n");

        // 5. 服务端主动提前结束 IDLE 时不再补发多余 DONE
        let mut core = InboxCore::new(
            MockStream::new(vec![
                bytes("+ idling\r\n"),
                bytes("a1 OK server stopped idle\r\n"),
            ]),
            Duration::from_secs(90),
        );
        assert_eq!(core.wait(), Ok(()));
        assert_eq!(core.reader.get_ref().written_str(), "a1 IDLE\r\n");

        // 6. 半行超时不得被当作干净超时发送 DONE
        let mut core = InboxCore::new(
            MockStream::new(vec![
                bytes("+ idling\r\n"),
                MockReadAction::PartialBytesThenTimeout(b"* 12 EXI".to_vec()),
            ]),
            Duration::from_secs(90),
        );
        assert_eq!(core.wait(), Err(READ));
        assert_eq!(core.reader.get_ref().written_str(), "a1 IDLE\r\n");
    }

    #[test]
    fn connect_qq_gmail_handshake_uid_search_and_literal_fetch() {
        let mail_body = concat!(
            "From: Auth <auth@example.com>\r\n",
            "Subject: Verification code is 482910\r\n",
            "Content-Type: text/plain; charset=utf-8\r\n",
            "\r\n",
            "Fake line inside literal:\r\n",
            "a999 OK\r\n",
            "UID 1\r\n",
            ")\r\n",
            "Your code: 482910\r\n"
        );
        let fetch_resp = format!(
            concat!(
                "* 1 FETCH (FLAGS (\\Seen))\r\n",
                "* 2 FETCH (BODY[HEADER.FIELDS (FROM SUBJECT)] {{11}}\r\n",
                "From: x\r\n\r\n",
                " RFC822.SIZE {} BODY[]<0> {{{}}}\r\n"
            ),
            mail_body.len(),
            mail_body.len()
        );
        let mut fetch_bytes = fetch_resp.into_bytes();
        fetch_bytes.extend_from_slice(mail_body.as_bytes());
        fetch_bytes.extend_from_slice(b" UID 42)\r\n");
        fetch_bytes.extend_from_slice(b"a6 OK UID FETCH completed\r\n");

        let stream = MockStream::new(vec![
            bytes("* OK QQMail IMAP Server ready\r\n"),
            bytes("a1 OK LOGIN success\r\n"),
            bytes("* ID (\"name\" \"QQMail\")\r\n* CAPABILITY IMAP4rev1 IDLE\r\na2 OK CAPABILITY\r\n"),
            bytes("* 3 EXISTS\r\n* OK [UIDVALIDITY 77]\r\na3 OK [READ-ONLY] EXAMINE completed\r\n"),
            bytes("* 3 FETCH (UID 40)\r\na4 OK FETCH completed\r\n"),
            bytes("* SEARCH 40 45 42\r\n* SEARCH 42 41\r\na5 OK UID SEARCH completed\r\n"),
            MockReadAction::Bytes(fetch_bytes),
        ]);

        let mut core = InboxCore::new(stream, Duration::from_secs(90));
        let (baseline, idle) = core
            .connect_handshake("me@example.com", "ab\"cd\\ef")
            .expect("完整握手应成功");
        assert_eq!(baseline.validity, 77);
        assert_eq!(baseline.last, 40);
        assert!(idle);

        let uids = core.new_uids_after(baseline.last).expect("UID 搜索应成功");
        assert_eq!(uids, vec![41, 42, 45]);

        let content = core
            .get(42)
            .expect("UID FETCH 应成功")
            .expect("应找到 UID 42");
        assert_eq!(content.code.as_deref(), Some("482910"));

        let sent = core.reader.get_ref().written_str();
        assert!(sent.contains("a1 LOGIN \"me@example.com\" \"ab\\\"cd\\\\ef\"\r\n"));
        assert!(sent.contains("a4 FETCH 3 (UID)\r\n"));
        assert!(sent.contains("a5 UID SEARCH UID 41:*\r\n"));
        assert!(sent.contains("a6 UID FETCH 42 (UID RFC822.SIZE BODY.PEEK[]<0.524288>)\r\n"));
    }

    #[test]
    fn login_rejected_maps_to_auth_error_and_server_bye_returns_read_error() {
        let mut core = InboxCore::new(
            MockStream::new(vec![
                bytes("* OK ready\r\n"),
                bytes("a1 NO invalid credentials\r\n"),
            ]),
            Duration::from_secs(90),
        );
        assert_eq!(core.connect_handshake("me@example.com", "wrong").err(), Some(AUTH));

        let mut core = InboxCore::new(
            MockStream::new(vec![bytes("* BYE server shutdown\r\n")]),
            Duration::from_secs(90),
        );
        assert_eq!(core.new_uids_after(1), Err(READ));
    }

    #[test]
    fn http_connect_request_status_and_error_sanitization_never_leak_secrets() {
        let req_plain = String::from_utf8(build_http_connect_request("imap.gmail.com", 993, None)).unwrap();
        assert!(req_plain.starts_with("CONNECT imap.gmail.com:993 HTTP/1.1\r\n"));
        assert!(!req_plain.contains("Proxy-Authorization"));

        let req_auth = String::from_utf8(build_http_connect_request("imap.gmail.com", 993, Some("u:secret_tok"))).unwrap();
        assert!(req_auth.contains("Proxy-Authorization: Basic "));
        assert!(!req_auth.contains("secret_tok"));

        assert_eq!(parse_http_connect_status(b"HTTP/1.1 200 Connection established\r\n\r\n").unwrap(), 200);
        assert_eq!(parse_http_connect_status(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n").unwrap(), 407);
        assert!(parse_http_connect_status(b"GARBAGE").is_err());

        let b64 = BASE64_STANDARD.encode(b"my_app_password");
        let raw = format!("LOGIN failed with my_app_password\r\nand header {b64}");
        let safe = sanitize_mail_error_text(&raw, &["my_app_password"]);
        assert!(!safe.contains("my_app_password"));
        assert!(!safe.contains(&b64));
        assert!(safe.contains("[REDACTED]"));
        assert!(!safe.contains('\r') && !safe.contains('\n'));

        assert!(is_fake_ip("198.18.0.10".parse().unwrap()));
        assert!(!is_fake_ip("8.8.8.8".parse().unwrap()));
    }
}
