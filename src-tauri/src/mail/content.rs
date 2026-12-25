use dom_query::Document;
use mailparse::{DispositionType, MailHeaderMap, ParsedMail};
use regex::Regex;
use serde::Serialize;
use std::sync::OnceLock;

#[derive(Clone, Default, Serialize)]
pub(super) struct Content {
    sender: String,
    subject: String,
    pub code: Option<String>,
}

impl Content {
    pub(super) fn sender(&self) -> &str {
        &self.sender
    }

    pub(super) fn subject(&self) -> &str {
        &self.subject
    }
}

fn short(text: &str, limit: usize) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(limit).collect()
}

const CODE_HINT: &str = r"(?i:验证码|校验码|认证码|动态码|动态密码|一次性密码|安全码|登录代码|verification\s+code|security\s+code|(?:login|sign[- ]in|launch|confirmation|authentication)\s+code|one[- ]time\s+(?:code|password|passcode)|(?:Google|ChatGPT|OpenAI)\s+code|passcode|\bOTP\b)";

fn code_in(text: &str) -> Option<String> {
    static PATTERNS: OnceLock<[Regex; 2]> = OnceLock::new();
    let patterns = PATTERNS.get_or_init(|| {
        let token = r"(?-u:\b)([a-zA-Z0-9]{4,8})(?-u:\b)";
        [
            Regex::new(&format!(r"{CODE_HINT}[\s:：为是]*(?:(?i:is)\s*)?[\s:：-]*{token}")).unwrap(),
            Regex::new(&format!(r"{token}\s*(?:(?i:is\s+(?:your|the))|是您的|是你的|为您的)\s*{CODE_HINT}")).unwrap(),
        ]
    });
    patterns.iter().flat_map(|re| re.captures_iter(text))
        .filter_map(|c| c.get(1))
        .map(|m| m.as_str())
        .find(|s| s.bytes().any(|b| b.is_ascii_digit()))
        .map(str::to_string)
}

fn body_code(subject: &str, text: &str) -> Option<String> {
    if let Some(code) = code_in(text) { return Some(code); }
    static HINT: OnceLock<Regex> = OnceLock::new();
    let hint = HINT.get_or_init(|| Regex::new(CODE_HINT).unwrap());
    if !hint.is_match(subject) && !hint.is_match(text) { return None; }
    // 常见模板把验证码单独放在粗体段落或表格。多个互异候选不猜选。
    let mut tokens = text.lines().map(str::trim).filter(|s| {
        (4..=8).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric())
            && s.bytes().any(|b| b.is_ascii_digit())
    });
    let first = tokens.next()?;
    tokens.all(|s| s == first).then(|| first.to_owned())
}

fn scan_text(content: &mut Content, text: &str) {
    if content.code.is_none() {
        content.code = body_code(&content.subject, text);
    }
}

fn scan_part(content: &mut Content, part: &ParsedMail<'_>, complete: bool) {
    let disposition = part.get_content_disposition();
    if disposition.disposition == DispositionType::Attachment
        || disposition.params.contains_key("filename") || part.ctype.params.contains_key("name") {
        return;
    }
    if !part.subparts.is_empty() {
        for child in &part.subparts {
            let child_complete = complete || child.raw_bytes.as_ptr_range().end != part.raw_bytes.as_ptr_range().end;
            scan_part(content, child, child_complete);
        }
        return;
    }
    // 仅解析完整的 MIME 部分，避免截断正文产生误识别。
    if !complete { return; }
    match part.ctype.mimetype.as_str() {
        "text/plain" => {
            if let Ok(text) = part.get_body() { scan_text(content, &text); }
        }
        "text/html" => {
            let Ok(html) = part.get_body() else { return };
            let doc = Document::from(html.as_str());
            doc.select("head, script, style, template, [hidden]").remove();
            // 仅保留可见文本用于验证码识别，彻底不再抽取任何超链接。
            scan_text(content, &doc.formatted_text());
        }
        _ => {}
    }
}

pub(super) fn extract(bytes: &[u8], complete: bool) -> Content {
    let mut content = Content::default();
    if let Ok((headers, _)) = mailparse::parse_headers(bytes) {
        content.subject = short(&headers.get_first_value("Subject").unwrap_or_default(), 200);
        content.sender = short(&headers.get_first_value("From").unwrap_or_default(), 160);
        content.code = code_in(&content.subject);
    }
    if let Ok(mail) = mailparse::parse_mail(bytes) { scan_part(&mut content, &mail, complete); }
    content
}

/// 从已解码的邮件头与正文分片（Gmail REST API `format=full`）复用验证码提取逻辑，不抽取任何超链接。
pub(super) fn extract_from_parts(
    sender: &str,
    subject: &str,
    plain_bodies: &[String],
    html_bodies: &[String],
    snippet: Option<&str>,
) -> Content {
    let mut content = Content {
        sender: short(sender, 160),
        subject: short(subject, 200),
        code: None,
    };
    content.code = code_in(&content.subject);
    for text in plain_bodies {
        scan_text(&mut content, text);
    }
    for html in html_bodies {
        let doc = Document::from(html.as_str());
        doc.select("head, script, style, template, [hidden]").remove();
        scan_text(&mut content, &doc.formatted_text());
    }
    if content.code.is_none() {
        if let Some(snip) = snippet.map(str::trim).filter(|s| !s.is_empty()) {
            scan_text(&mut content, snip);
        }
    }
    content
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_code_from_subject_plain_and_html_without_links() {
        let subj_mail = b"From: Test <no-reply@example.com>\r\nSubject: Your verification code is 482910\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nVisit https://example.com/verify";
        let c1 = extract(subj_mail, true);
        assert_eq!(c1.code.as_deref(), Some("482910"));
        let v1 = serde_json::to_value(&c1).unwrap();
        assert!(v1.get("links").is_none());

        let plain_mail = "From: Auth <a@b.com>\r\nSubject: Login\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n您的验证码：A7B92C，请勿泄露 https://example.com".as_bytes();
        let c2 = extract(plain_mail, true);
        assert_eq!(c2.code.as_deref(), Some("A7B92C"));

        let html_mail = "From: Auth <a@b.com>\r\nSubject: 安全验证码\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><head><style>.x{}</style></head><body><p>请使用以下验证码：</p><div>739204</div><a href=\"https://evil.example.com\">点此验证</a></body></html>".as_bytes();
        let c3 = extract(html_mail, true);
        assert_eq!(c3.code.as_deref(), Some("739204"));
        let v3 = serde_json::to_value(&c3).unwrap();
        assert!(v3.get("links").is_none());
    }

    #[test]
    fn ordinary_mail_has_no_code_and_no_links_field() {
        let raw = "From: Weekly <hi@example.com>\r\nSubject: 每周通讯\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>详情见 <a href=\"https://example.com/news\">官网</a></p>".as_bytes();
        let content = extract(raw, true);
        assert!(content.code.is_none());
        let json = serde_json::to_value(&content).unwrap();
        assert!(json.get("links").is_none());
    }
}
