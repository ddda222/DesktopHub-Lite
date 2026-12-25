//! QQ 邮箱纯只读 IMAPS 招行消费邮件扫描器。
//!
//! 安全铁律：
//! - 仅允许发送 `LOGIN` / `LIST` / `EXAMINE` / `UID SEARCH` / `UID FETCH ... BODY.PEEK[...]` / `LOGOUT`；
//! - 严禁发送 `SELECT`、`STORE`、不带 `.PEEK` 的 `BODY[]` 或任何删除/移动/标记命令；
//! - 绝不修改 `mail-accounts.json` 的验证码 `cursor`，绝不打印授权码。

use super::{parser, statement};
use super::ExpenseRecord;
use mailparse::MailHeaderMap;
use native_tls::{TlsConnector, TlsStream};
use std::{
    collections::HashSet,
    io::{self, BufRead, BufReader, Read, Write},
    net::{TcpStream, ToSocketAddrs},
    time::Duration,
};

const IMAP_HOST: &str = "imap.qq.com";
const IMAP_PORT: u16 = 993;
const IO_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_LINE_BYTES: usize = 128 * 1024;
const MAX_LITERAL_BYTES: usize = 4 * 1024 * 1024;
const MAX_ITEM_BYTES: usize = 6 * 1024 * 1024;
const MAX_LITERALS_PER_ITEM: usize = 64;
const MAX_UNTAGGED_PER_CMD: usize = 4096;
const HEADER_BATCH_SIZE: usize = 80;
const BODY_BATCH_SIZE: usize = 15;

pub(crate) struct FolderScanStats {
    pub display_name: String,
    pub total_messages: usize,
    pub matched_cmb_daily: usize,
    pub fetched_new_emails: usize,
}

pub(crate) struct ImapSyncOutput {
    pub records: Vec<ExpenseRecord>,
    pub fx_settlements: Vec<statement::StatementFxItem>,
    pub scanned_keys: Vec<String>,
    pub folder_stats: Vec<FolderScanStats>,
    pub scanned_folders: Vec<String>,
    pub matched_email_count: usize,
    pub newly_fetched_email_count: usize,
    pub window_note: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MatchedMailKind {
    Daily,
    Statement,
}

#[derive(Debug)]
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
}

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
enum TaggedStatus {
    Ok,
    No,
    Bad,
    Other,
}

struct ReadOnlyImapClient {
    reader: BufReader<TlsStream<TcpStream>>,
    tag: u32,
}

impl ReadOnlyImapClient {
    fn connect(address: &str, secret: &str) -> Result<Self, String> {
        if contains_crlf(address) || contains_crlf(secret) {
            return Err("邮箱凭据格式无效".into());
        }
        let mut addrs = (IMAP_HOST, IMAP_PORT)
            .to_socket_addrs()
            .map_err(|_| "无法解析 QQ 邮箱服务器地址".to_string())?;
        let tcp = addrs
            .find_map(|addr| TcpStream::connect_timeout(&addr, IO_TIMEOUT).ok())
            .ok_or_else(|| "无法连接 QQ 邮箱服务器，请检查网络".to_string())?;
        tcp.set_read_timeout(Some(IO_TIMEOUT))
            .map_err(|_| "无法设置邮箱连接超时".to_string())?;
        tcp.set_write_timeout(Some(IO_TIMEOUT))
            .map_err(|_| "无法设置邮箱写入超时".to_string())?;
        let connector = TlsConnector::new().map_err(|_| "无法初始化系统 TLS 证书验证".to_string())?;
        let tls = connector
            .connect(IMAP_HOST, tcp)
            .map_err(|_| "无法建立 QQ 邮箱加密连接".to_string())?;
        let mut client = Self {
            reader: BufReader::new(tls),
            tag: 0,
        };
        let greeting = client
            .read_item()
            .map_err(|_| "未收到 QQ 邮箱服务器响应".to_string())?;
        let g = greeting.first_text();
        if !starts_with_status_ci(g, b"* OK") && !starts_with_status_ci(g, b"* PREAUTH") {
            return Err("QQ 邮箱服务器拒绝连接".into());
        }
        let login_cmd = format!(
            "LOGIN {} {}",
            quote_imap_string(address),
            quote_imap_string(secret)
        );
        client
            .command(&login_cmd)
            .map_err(|e| format!("QQ 邮箱登录失败：{e}"))?;
        Ok(client)
    }

    fn next_tag(&mut self) -> String {
        self.tag = self.tag.wrapping_add(1).max(1);
        format!("e{}", self.tag)
    }

    fn write_line(&mut self, line: &str) -> Result<(), String> {
        let s = self.reader.get_mut();
        s.write_all(line.as_bytes())
            .and_then(|_| s.write_all(b"\r\n"))
            .and_then(|_| s.flush())
            .map_err(|_| "发送邮箱指令失败".to_string())
    }

    fn read_line_bounded(&mut self, max_len: usize) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        loop {
            let chunk = match self.reader.fill_buf() {
                Ok(buf) => buf,
                Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => return Err("读取邮箱响应中断".into()),
            };
            if chunk.is_empty() {
                return Err("邮箱连接已断开".into());
            }
            if let Some(pos) = chunk.iter().position(|&b| b == b'\n') {
                if out.len().saturating_add(pos) > max_len {
                    self.reader.consume(pos + 1);
                    return Err("邮箱响应行过长".into());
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
                return Err("邮箱响应行过长".into());
            }
            out.extend_from_slice(chunk);
            self.reader.consume(take);
        }
    }

    fn read_exact_literal(&mut self, len: usize) -> Result<Vec<u8>, String> {
        let mut data = vec![0u8; len];
        let mut offset = 0usize;
        while offset < len {
            match self.reader.read(&mut data[offset..]) {
                Ok(0) => return Err("邮箱连接在读取正文时断开".into()),
                Ok(n) => offset += n,
                Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => return Err("读取邮箱正文超时或中断".into()),
            }
        }
        Ok(data)
    }

    fn read_item(&mut self) -> Result<LogicalLine, String> {
        let first = self.read_line_bounded(MAX_LINE_BYTES)?;
        if is_single_line_response(&first) {
            return Ok(LogicalLine {
                segments: vec![Segment::Text(first)],
            });
        }
        let mut total_bytes = first.len();
        let mut segments = Vec::new();
        let mut current = first;
        let mut literals = 0usize;
        loop {
            let Some((prefix_end, lit_len)) = parse_trailing_literal(&current) else {
                segments.push(Segment::Text(current));
                return Ok(LogicalLine { segments });
            };
            if literals >= MAX_LITERALS_PER_ITEM || lit_len > MAX_LITERAL_BYTES {
                return Err("邮件内容超过安全上限".into());
            }
            total_bytes = total_bytes
                .checked_add(lit_len)
                .ok_or_else(|| "邮件内容过大".to_string())?;
            if total_bytes > MAX_ITEM_BYTES {
                return Err("邮件响应超过安全上限".into());
            }
            current.truncate(prefix_end);
            segments.push(Segment::Text(current));
            let lit = self.read_exact_literal(lit_len)?;
            segments.push(Segment::Literal(lit));
            literals += 1;
            let cont = self.read_line_bounded(MAX_LINE_BYTES)?;
            total_bytes = total_bytes
                .checked_add(cont.len())
                .ok_or_else(|| "邮件内容过大".to_string())?;
            if total_bytes > MAX_ITEM_BYTES {
                return Err("邮件响应超过安全上限".into());
            }
            current = cont;
        }
    }

    fn command(&mut self, cmd: &str) -> Result<(Vec<LogicalLine>, LogicalLine), String> {
        let tag = self.next_tag();
        self.write_line(&format!("{tag} {cmd}"))?;
        let mut untagged = Vec::new();
        loop {
            let item = self.read_item()?;
            let first = item.first_text();
            if first.starts_with(b"* ") || first == b"*" {
                if starts_with_status_ci(first, b"* BYE") {
                    return Err("邮箱服务器提前断开连接".into());
                }
                if untagged.len() >= MAX_UNTAGGED_PER_CMD {
                    return Err("邮箱响应行数超限".into());
                }
                untagged.push(item);
                continue;
            }
            if first.starts_with(b"+") {
                return Err("意外的 IMAP 续行提示".into());
            }
            let Some((resp_tag, status)) = parse_tagged_status(first) else {
                return Err("邮箱协议响应异常".into());
            };
            if resp_tag != tag {
                return Err("邮箱响应标签不匹配".into());
            }
            return match status {
                TaggedStatus::Ok => Ok((untagged, item)),
                TaggedStatus::No | TaggedStatus::Bad => {
                    Err("请检查 QQ 邮箱地址、授权码及 IMAP 服务开关".into())
                }
                TaggedStatus::Other => Err("邮箱返回未知状态".into()),
            };
        }
    }

    fn logout(mut self) {
        let _ = self.command("LOGOUT");
    }
}

#[derive(Debug, Clone, Eq, PartialEq)]
struct FolderEntry {
    flags: String,
    wire_name: String,
    display_name: String,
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

fn starts_with_status_ci(line: &[u8], prefix: &[u8]) -> bool {
    line.len() >= prefix.len()
        && line[..prefix.len()].eq_ignore_ascii_case(prefix)
        && (line.len() == prefix.len() || line[prefix.len()] == b' ')
}

fn is_single_line_response(line: &[u8]) -> bool {
    line.starts_with(b"+")
        || !(line.starts_with(b"* ") || line == b"*")
        || starts_with_status_ci(line, b"* OK")
        || starts_with_status_ci(line, b"* NO")
        || starts_with_status_ci(line, b"* BAD")
        || starts_with_status_ci(line, b"* BYE")
        || starts_with_status_ci(line, b"* PREAUTH")
}

fn parse_trailing_literal(line: &[u8]) -> Option<(usize, usize)> {
    if line.last() != Some(&b'}') {
        return None;
    }
    let open = line.iter().rposition(|&b| b == b'{')?;
    if open > 0 && !matches!(line[open - 1], b' ' | b'(') {
        return None;
    }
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
    let len = std::str::from_utf8(digits).ok()?.parse::<usize>().ok()?;
    Some((open, len))
}

fn parse_tagged_status(line: &[u8]) -> Option<(&str, TaggedStatus)> {
    let sp1 = line.iter().position(|&b| b == b' ')?;
    let tag = std::str::from_utf8(&line[..sp1]).ok()?;
    let after = &line[sp1 + 1..];
    let status_bytes = match after.iter().position(|&b| b == b' ') {
        Some(sp2) => &after[..sp2],
        None => after,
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
    Some((tag, status))
}

fn parse_u32_ascii(bytes: &[u8]) -> Option<u32> {
    if bytes.is_empty() || !bytes.iter().all(|b| b.is_ascii_digit()) {
        return None;
    }
    std::str::from_utf8(bytes).ok()?.parse::<u32>().ok()
}

/// 解码 IMAP Modified UTF-7 文件夹名（如 `&UXZO1mWHTvZZOQ-` -> `其他文件夹`）。
pub(crate) fn decode_modified_utf7(input: &str) -> String {
    use base64::Engine;
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            let Some(rel_end) = bytes[i + 1..].iter().position(|&b| b == b'-') else {
                out.push_str(&input[i..]);
                break;
            };
            let end = i + 1 + rel_end;
            if end == i + 1 {
                out.push('&');
            } else {
                let mut b64 = input[i + 1..end].replace(',', "/");
                while b64.len() % 4 != 0 {
                    b64.push('=');
                }
                if let Ok(decoded) = base64::engine::general_purpose::STANDARD.decode(&b64) {
                    let units: Vec<u16> = decoded
                        .chunks_exact(2)
                        .map(|c| u16::from_be_bytes([c[0], c[1]]))
                        .collect();
                    out.push_str(&String::from_utf16_lossy(&units));
                } else {
                    out.push_str(&input[i..=end]);
                }
            }
            i = end + 1;
        } else {
            let ch = input[i..].chars().next().unwrap_or('?');
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn parse_list_line(item: &LogicalLine) -> Option<FolderEntry> {
    let text = std::str::from_utf8(item.first_text()).ok()?;
    let rest = text.strip_prefix("* LIST ")?;
    let flags_start = rest.find('(')?;
    let flags_end = rest[flags_start..].find(')')? + flags_start;
    let flags = rest[flags_start + 1..flags_end].trim().to_string();
    let after_flags = rest[flags_end + 1..].trim_start();
    // 跳过分隔符 token（如 "/" 或 NIL）
    let after_delim = if let Some(stripped) = after_flags.strip_prefix('"') {
        let end_q = stripped.find('"')?;
        stripped[end_q + 1..].trim_start()
    } else {
        let sp = after_flags.find(' ')?;
        after_flags[sp + 1..].trim_start()
    };
    let wire_name = if let Some(stripped) = after_delim.strip_prefix('"') {
        let mut val = String::new();
        let mut escaped = false;
        for ch in stripped.chars() {
            if escaped {
                val.push(ch);
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                break;
            } else {
                val.push(ch);
            }
        }
        val
    } else {
        after_delim.to_string()
    };
    let display_name = decode_modified_utf7(&wire_name);
    Some(FolderEntry {
        flags,
        wire_name,
        display_name,
    })
}

fn select_target_folders(entries: &[FolderEntry]) -> Vec<FolderEntry> {
    let mut selected = Vec::new();
    let mut seen = HashSet::new();

    // 1. 收件箱必扫
    for entry in entries {
        if entry.flags.to_ascii_lowercase().contains("\\noselect") {
            continue;
        }
        if entry.wire_name.eq_ignore_ascii_case("INBOX") && seen.insert(entry.wire_name.clone()) {
            selected.push(entry.clone());
        }
    }

    // 2. 动态识别已删除文件夹（\Trash 标志或 Deleted Messages / Trash / 已删除）
    for entry in entries {
        if entry.flags.to_ascii_lowercase().contains("\\noselect") {
            continue;
        }
        let flags_l = entry.flags.to_ascii_lowercase();
        let wire_l = entry.wire_name.to_ascii_lowercase();
        let is_trash = flags_l.contains("\\trash")
            || wire_l == "deleted messages"
            || wire_l == "trash"
            || entry.display_name.contains("已删除");
        if is_trash && seen.insert(entry.wire_name.clone()) {
            selected.push(entry.clone());
        }
    }

    if selected.is_empty() {
        selected.push(FolderEntry {
            flags: String::new(),
            wire_name: "INBOX".into(),
            display_name: "INBOX".into(),
        });
    }
    selected
}

fn parse_mailbox_meta(untagged: &[LogicalLine], done: &LogicalLine) -> (u32, u32) {
    let mut exists = 0u32;
    let mut validity = 0u32;
    for item in untagged {
        let line = item.first_text();
        if let Some(after) = line.strip_prefix(b"* ") {
            let parts: Vec<&[u8]> = after
                .split(|&b| b == b' ')
                .filter(|s| !s.is_empty())
                .collect();
            if parts.len() >= 2 && parts[1].eq_ignore_ascii_case(b"EXISTS") {
                if let Some(n) = parse_u32_ascii(parts[0]) {
                    exists = n;
                }
            }
            if starts_with_status_ci(line, b"* OK") {
                if let Some(v) = extract_uid_validity(line) {
                    validity = v;
                }
            }
        }
    }
    if validity == 0 {
        if let Some(v) = extract_uid_validity(done.first_text()) {
            validity = v;
        }
    }
    (exists, validity)
}

fn extract_uid_validity(line: &[u8]) -> Option<u32> {
    let open = line.iter().position(|&b| b == b'[')?;
    let close = line[open..].iter().position(|&b| b == b']')? + open;
    let code = &line[open + 1..close];
    let mut parts = code.split(|&b| b == b' ').filter(|s| !s.is_empty());
    let key = parts.next()?;
    let val = parts.next()?;
    if key.eq_ignore_ascii_case(b"UIDVALIDITY") {
        parse_u32_ascii(val)
    } else {
        None
    }
}

fn parse_search_uids(untagged: &[LogicalLine]) -> Vec<u32> {
    let mut uids = Vec::new();
    for item in untagged {
        let Some(after) = item.first_text().strip_prefix(b"* ") else {
            continue;
        };
        if !starts_with_status_ci(after, b"SEARCH") {
            continue;
        }
        let rest = &after[6..];
        for tok in rest.split(|&b| b == b' ' || b == b'\t') {
            if let Some(uid) = parse_u32_ascii(tok) {
                uids.push(uid);
            }
        }
    }
    uids.sort_unstable();
    uids.dedup();
    uids
}

struct FetchRow {
    uid: Option<u32>,
    body: Option<Vec<u8>>,
}

enum Token<'a> {
    LParen,
    RParen,
    Atom(&'a [u8]),
    Quoted(Vec<u8>),
    Literal(&'a [u8]),
}

/// 括号感知分词器：保证 `BODY[HEADER.FIELDS (FROM SUBJECT DATE)]` 作为单个键名保留。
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
                    let start = i;
                    let mut bracket_depth = 0usize;
                    while i < bytes.len() {
                        let c = bytes[i];
                        if c == b'[' {
                            bracket_depth += 1;
                            i += 1;
                            continue;
                        }
                        if c == b']' && bracket_depth > 0 {
                            bracket_depth -= 1;
                            i += 1;
                            continue;
                        }
                        if bracket_depth == 0 && matches!(c, b' ' | b'\t' | b'(' | b')') {
                            break;
                        }
                        i += 1;
                    }
                    tokens.push(Token::Atom(&bytes[start..i]));
                }
            }
        }
    }
    Some(tokens)
}

fn is_body_key(key: &[u8]) -> bool {
    key.eq_ignore_ascii_case(b"RFC822")
        || (key.len() >= 6 && key[..5].eq_ignore_ascii_case(b"BODY["))
}

fn skip_balanced_list(tokens: &[Token<'_>], start: usize) -> usize {
    let mut depth = 0usize;
    let mut i = start;
    while i < tokens.len() {
        match tokens[i] {
            Token::LParen => depth += 1,
            Token::RParen => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return i + 1;
                }
            }
            _ => {}
        }
        i += 1;
    }
    tokens.len()
}

fn parse_fetch_rows(untagged: &[LogicalLine]) -> Vec<FetchRow> {
    let mut rows = Vec::new();
    for item in untagged {
        let Some(tokens) = tokenize_fetch_item(item) else {
            continue;
        };
        if tokens.len() < 4 {
            continue;
        }
        let valid_head = matches!(
            (&tokens[0], &tokens[1], &tokens[2], &tokens[3]),
            (Token::Atom(b"*"), Token::Atom(_), Token::Atom(kw), Token::LParen)
                if kw.eq_ignore_ascii_case(b"FETCH")
        );
        if !valid_head {
            continue;
        }
        let mut row = FetchRow {
            uid: None,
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
                    } else if is_body_key(name) {
                        match &tokens[idx] {
                            Token::Literal(bytes) => row.body = Some((*bytes).to_vec()),
                            Token::Quoted(bytes) => row.body = Some(bytes.clone()),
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
                Token::LParen => idx = skip_balanced_list(&tokens, idx),
                _ => idx += 1,
            }
        }
        rows.push(row);
    }
    rows
}

/// 纯只读扫描 QQ 邮箱的收件箱与已删除文件夹，提取招商银行「每日信用管家」消费明细。
pub(crate) fn sync_qq_cmb_emails(
    address: &str,
    secret: &str,
    already_scanned_keys: &HashSet<String>,
    force_rescan: bool,
    now_ms: i64,
) -> Result<ImapSyncOutput, String> {
    let mut client = ReadOnlyImapClient::connect(address, secret)?;
    let result = (|| -> Result<ImapSyncOutput, String> {
        let (list_untagged, _) = client.command(r#"LIST "" "*""#)?;
        let folders: Vec<FolderEntry> = list_untagged.iter().filter_map(parse_list_line).collect();
        let targets = select_target_folders(&folders);

        let mut records = Vec::new();
        let mut fx_settlements = Vec::new();
        let mut scanned_keys = Vec::new();
        let mut folder_stats = Vec::new();
        let mut scanned_folders = Vec::new();
        let mut matched_email_count = 0usize;
        let mut newly_fetched_email_count = 0usize;
        let mut hit_trash_cap = false;

        for folder in targets {
            let exam_cmd = format!("EXAMINE {}", quote_imap_string(&folder.wire_name));
            let Ok((exam_untagged, exam_done)) = client.command(&exam_cmd) else {
                continue;
            };
            let (exists, validity) = parse_mailbox_meta(&exam_untagged, &exam_done);
            if folder.wire_name.eq_ignore_ascii_case("Deleted Messages") && exists >= 300 {
                hit_trash_cap = true;
            }
            scanned_folders.push(folder.display_name.clone());
            let mut stats = FolderScanStats {
                display_name: folder.display_name.clone(),
                total_messages: exists as usize,
                matched_cmb_daily: 0,
                fetched_new_emails: 0,
            };
            if exists == 0 {
                folder_stats.push(stats);
                continue;
            }
            let (search_untagged, _) = client.command("UID SEARCH ALL")?;
            let uids = parse_search_uids(&search_untagged);
            let mut matched_new_uids = Vec::new();

            for chunk in uids.chunks(HEADER_BATCH_SIZE) {
                let uid_set = chunk
                    .iter()
                    .map(|u| u.to_string())
                    .collect::<Vec<_>>()
                    .join(",");
                let cmd = format!(
                    "UID FETCH {uid_set} (UID BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)])"
                );
                let (fetch_untagged, _) = client.command(&cmd)?;
                for row in parse_fetch_rows(&fetch_untagged) {
                    let (Some(uid), Some(hdr_bytes)) = (row.uid, row.body) else {
                        continue;
                    };
                    let Ok((headers, _)) = mailparse::parse_headers(&hdr_bytes) else {
                        continue;
                    };
                    let from = headers.get_first_value("From").unwrap_or_default();
                    let subject = headers.get_first_value("Subject").unwrap_or_default();
                    let kind = if parser::is_cmb_daily_header(&from, &subject) {
                        MatchedMailKind::Daily
                    } else if statement::is_cmb_statement_header(&from, &subject) {
                        MatchedMailKind::Statement
                    } else {
                        continue;
                    };
                    if kind == MatchedMailKind::Daily {
                        stats.matched_cmb_daily += 1;
                    }
                    matched_email_count += 1;
                    let key = match kind {
                        MatchedMailKind::Daily => format!("{}|{validity}|{uid}", folder.wire_name),
                        MatchedMailKind::Statement => {
                            format!("stmt|{}|{validity}|{uid}", folder.wire_name)
                        }
                    };
                    if force_rescan || !already_scanned_keys.contains(&key) {
                        matched_new_uids.push((uid, key, kind));
                    }
                }
            }

            for chunk in matched_new_uids.chunks(BODY_BATCH_SIZE) {
                let uid_set = chunk
                    .iter()
                    .map(|(u, _, _)| u.to_string())
                    .collect::<Vec<_>>()
                    .join(",");
                let meta_by_uid: std::collections::HashMap<u32, (String, MatchedMailKind)> = chunk
                    .iter()
                    .map(|(u, k, kind)| (*u, (k.clone(), *kind)))
                    .collect();
                let cmd = format!("UID FETCH {uid_set} (UID BODY.PEEK[])");
                let (fetch_untagged, _) = client.command(&cmd)?;
                let rows = parse_fetch_rows(&fetch_untagged);
                for row in rows {
                    let (Some(uid), Some(body_bytes)) = (row.uid, row.body) else {
                        continue;
                    };
                    let Some((key, kind)) = meta_by_uid.get(&uid) else {
                        continue;
                    };
                    match kind {
                        MatchedMailKind::Daily => {
                            let parsed_items = parser::parse_cmb_daily_email(
                                &body_bytes,
                                &folder.display_name,
                                Some(uid),
                                now_ms,
                            );
                            records.extend(parsed_items);
                        }
                        MatchedMailKind::Statement => {
                            let parsed_fx = statement::parse_cmb_statement_fx(&body_bytes);
                            fx_settlements.extend(parsed_fx);
                        }
                    }
                    scanned_keys.push(key.clone());
                    stats.fetched_new_emails += 1;
                    newly_fetched_email_count += 1;
                }
            }

            folder_stats.push(stats);
        }

        let window_note = if hit_trash_cap {
            "QQ 邮箱已删除 IMAP 窗口上限约 300 封，已同步记录将永久保留在本地".into()
        } else {
            "已同步收件箱与已删除文件夹，本地历史永久保留".into()
        };

        Ok(ImapSyncOutput {
            records,
            fx_settlements,
            scanned_keys,
            folder_stats,
            scanned_folders,
            matched_email_count,
            newly_fetched_email_count,
            window_note,
        })
    })();
    client.logout();
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_mutf7_and_selects_inbox_and_trash() {
        assert_eq!(decode_modified_utf7("&UXZO1mWHTvZZOQ-"), "其他文件夹");
        let list_lines = vec![
            LogicalLine {
                segments: vec![Segment::Text(
                    br#"* LIST (\NoSelect \HasChildren) "/" "&UXZO1mWHTvZZOQ-""#.to_vec(),
                )],
            },
            LogicalLine {
                segments: vec![Segment::Text(
                    br#"* LIST (\HasNoChildren) "/" "INBOX""#.to_vec(),
                )],
            },
            LogicalLine {
                segments: vec![Segment::Text(
                    br#"* LIST (\HasNoChildren) "/" "Deleted Messages""#.to_vec(),
                )],
            },
            LogicalLine {
                segments: vec![Segment::Text(
                    br#"* LIST (\HasNoChildren) "/" "Sent Messages""#.to_vec(),
                )],
            },
        ];
        let entries: Vec<FolderEntry> = list_lines.iter().filter_map(parse_list_line).collect();
        let targets = select_target_folders(&entries);
        let names: Vec<&str> = targets.iter().map(|e| e.wire_name.as_str()).collect();
        assert_eq!(names, vec!["INBOX", "Deleted Messages"]);
    }

    #[test]
    fn parses_search_uids_and_bracketed_fetch_header_literals() {
        let search_line = LogicalLine {
            segments: vec![Segment::Text(b"* SEARCH 1801 1795 1801".to_vec())],
        };
        assert_eq!(parse_search_uids(&[search_line]), vec![1795, 1801]);

        let hdr = b"From: CMB <ccsvc@message.cmbchina.com>\r\nSubject: test\r\n\r\n".to_vec();
        let fetch_item = LogicalLine {
            segments: vec![
                Segment::Text(
                    b"* 1 FETCH (UID 1801 BODY[HEADER.FIELDS (FROM SUBJECT DATE)] ".to_vec(),
                ),
                Segment::Literal(hdr.clone()),
                Segment::Text(b")".to_vec()),
            ],
        };
        let rows = parse_fetch_rows(&[fetch_item]);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].uid, Some(1801));
        assert_eq!(rows[0].body.as_deref(), Some(hdr.as_slice()));
    }

    #[test]
    fn trailing_literal_parser_ignores_braces_inside_quotes() {
        assert_eq!(parse_trailing_literal(br#"* 1 FETCH (BODY[] {42}"#), Some((18, 42)));
        assert_eq!(parse_trailing_literal(br#"* OK "hello {42}""#), None);
    }
}
