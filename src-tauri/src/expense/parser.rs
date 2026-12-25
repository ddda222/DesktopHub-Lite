//! 招商银行「每日信用管家」邮件解析器与幂等交易指纹生成。
//!
//! - 仅解析纯消费明细邮件，自动过滤广告（`(AD)` / `ccsvcad@`）与非招行邮件；
//! - 复用 `mailparse` 自动解码 RFC 2047 标题与 Base64/Quoted-Printable + UTF-8/GBK/GB18030 正文；
//! - 复用 `dom_query` 清洗危险标签并支持「HTML 行抽取 + 纯文本正则」双通道解析；
//! - 仓库单元测试一律使用脱敏虚构样本，绝不包含真实个人消费数据。

use super::ExpenseRecord;
use dom_query::Document;
use mailparse::{DispositionType, MailHeaderMap, ParsedMail};
use regex::Regex;
use sha2::{Digest, Sha256};
use std::sync::OnceLock;

/// 判断邮件头是否属于招商银行「每日信用管家」每日消费明细邮件（排除广告邮件）。
pub(crate) fn is_cmb_daily_header(from: &str, subject: &str) -> bool {
    let from_lower = from.to_ascii_lowercase();
    let subj_trimmed = subject.trim();
    let subj_upper = subj_trimmed.to_ascii_uppercase();

    // 显式排除营销发件人与广告主题
    if from_lower.contains("ccsvcad@")
        || subj_upper.contains("(AD)")
        || subj_trimmed.contains("（AD）")
        || subj_trimmed.contains("活动邀请")
    {
        return false;
    }

    let is_cmb_sender = from_lower.contains("cmbchina.com") || from.contains("招商银行");
    if !is_cmb_sender {
        return false;
    }

    subj_trimmed.contains("每日信用管家")
        || (from_lower.contains("ccsvc@") && subj_trimmed.contains("消费明细"))
}

/// 将金额字符串（如 `"22.90"`、`"1,234.50"`、`"-24.40"`）转为整数分，避免浮点精度误差。
pub(crate) fn parse_amount_cents(raw: &str) -> Option<i64> {
    let cleaned = raw.trim().replace(',', "");
    if cleaned.is_empty() {
        return None;
    }
    let (negative, rest) = if let Some(r) = cleaned.strip_prefix('-') {
        (true, r)
    } else if let Some(r) = cleaned.strip_prefix('+') {
        (false, r)
    } else {
        (false, cleaned.as_str())
    };
    let (yuan_str, frac_str) = rest.split_once('.')?;
    if yuan_str.is_empty()
        || !yuan_str.bytes().all(|b| b.is_ascii_digit())
        || frac_str.len() != 2
        || !frac_str.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let yuan = yuan_str.parse::<i64>().ok()?;
    let fen = frac_str.parse::<i64>().ok()?;
    let abs_cents = yuan.checked_mul(100)?.checked_add(fen)?;
    Some(if negative { -abs_cents } else { abs_cents })
}

/// 折算为人民币（分）。`CNY` 原值返回且 `cny_estimated = false`；外币按参考汇率近似折算。
pub(crate) fn to_cny_cents(amount_cents: i64, currency: &str) -> (i64, bool) {
    let code = currency.trim().to_ascii_uppercase();
    let rate = match code.as_str() {
        "CNY" | "RMB" => return (amount_cents, false),
        "USD" => 7.25,
        "HKD" => 0.93,
        "EUR" => 7.85,
        "GBP" => 9.20,
        "JPY" => 0.048,
        "SGD" => 5.40,
        "AUD" => 4.70,
        "CAD" => 5.20,
        "KRW" => 0.0052,
        "MOP" => 0.90,
        "TWD" => 0.22,
        _ => return (amount_cents, true),
    };
    ((amount_cents as f64 * rate).round() as i64, true)
}

/// 计算跨文件夹幂等去重指纹（SHA-256 前 16 位十六进制 + `exp-` 前缀）。
/// 同日同秒同金额同商户的多笔消费通过 `seq_idx` 区分。
pub(crate) fn make_record_id(
    date: &str,
    time: &str,
    currency: &str,
    amount_cents: i64,
    card_last4: &str,
    tx_type: &str,
    merchant: &str,
    seq_idx: usize,
) -> String {
    let norm_merchant = normalize_spaces(merchant);
    let payload = format!(
        "{date}|{time}|{}|{amount_cents}|{card_last4}|{}|{norm_merchant}|{seq_idx}",
        currency.trim().to_ascii_uppercase(),
        tx_type.trim()
    );
    let digest = Sha256::digest(payload.as_bytes());
    let mut hex = String::with_capacity(20);
    hex.push_str("exp-");
    for byte in &digest[..8] {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

pub(crate) fn normalize_spaces(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub(crate) fn decode_html_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        let Some(semi) = after.find(';') else {
            out.push('&');
            rest = after;
            continue;
        };
        if semi > 12 {
            out.push('&');
            rest = after;
            continue;
        }
        let ent = &after[..semi];
        let replaced = match ent {
            "nbsp" => Some(" ".to_string()),
            "amp" => Some("&".to_string()),
            "lt" => Some("<".to_string()),
            "gt" => Some(">".to_string()),
            "quot" => Some("\"".to_string()),
            "apos" | "#39" => Some("'".to_string()),
            "yen" => Some("¥".to_string()),
            _ if ent.starts_with("#x") || ent.starts_with("#X") => u32::from_str_radix(&ent[2..], 16)
                .ok()
                .and_then(char::from_u32)
                .map(|c| c.to_string()),
            _ if ent.starts_with('#') => ent[1..]
                .parse::<u32>()
                .ok()
                .and_then(char::from_u32)
                .map(|c| c.to_string()),
            _ => None,
        };
        if let Some(ch) = replaced {
            out.push_str(&ch);
            rest = &after[semi + 1..];
        } else {
            out.push('&');
            rest = after;
        }
    }
    out.push_str(rest);
    out
}

pub(crate) fn collect_bodies(part: &ParsedMail<'_>, htmls: &mut Vec<String>, plains: &mut Vec<String>) {
    let disp = part.get_content_disposition();
    if disp.disposition == DispositionType::Attachment
        || disp.params.contains_key("filename")
        || part.ctype.params.contains_key("name")
    {
        return;
    }
    if !part.subparts.is_empty() {
        for child in &part.subparts {
            collect_bodies(child, htmls, plains);
        }
        return;
    }
    match part.ctype.mimetype.to_ascii_lowercase().as_str() {
        "text/html" => {
            if let Ok(body) = part.get_body() {
                htmls.push(body);
            }
        }
        "text/plain" => {
            if let Ok(body) = part.get_body() {
                plains.push(body);
            }
        }
        _ => {}
    }
}

pub(crate) fn strip_html_to_lines(html: &str) -> Vec<String> {
    static RE_NOISE: OnceLock<Regex> = OnceLock::new();
    static RE_TAGS: OnceLock<Regex> = OnceLock::new();
    let re_noise = RE_NOISE.get_or_init(|| {
        Regex::new(r"(?is)<(?:head|script|style|template)\b[^>]*>.*?</(?:head|script|style|template)>")
            .unwrap()
    });
    let re_tags = RE_TAGS.get_or_init(|| Regex::new(r"<[^>]+>").unwrap());

    let no_noise = re_noise.replace_all(html, "");
    let replaced = re_tags.replace_all(&no_noise, "\n");
    let decoded = decode_html_entities(&replaced).replace('\u{00a0}', " ");
    decoded
        .lines()
        .map(normalize_spaces)
        .filter(|line| !line.is_empty())
        .collect()
}

fn extract_bill_date(text: &str) -> Option<String> {
    static RE_DATE: OnceLock<Regex> = OnceLock::new();
    let re_date = RE_DATE.get_or_init(|| {
        Regex::new(r"(\d{4})[/-](\d{2})[/-](\d{2})\s*您的[^\r\n]{0,16}明细").unwrap()
    });
    let cap = re_date.captures(text)?;
    let y = cap.get(1)?.as_str();
    let m = cap.get(2)?.as_str();
    let d = cap.get(3)?.as_str();
    Some(format!("{y}-{m}-{d}"))
}

fn extract_date_from_header_fallback(bytes: &[u8]) -> Option<String> {
    let (headers, _) = mailparse::parse_headers(bytes).ok()?;
    let raw_date = headers.get_first_value("Date")?;
    let epoch = mailparse::dateparse(&raw_date).ok()?;
    // 招行「每日信用管家」通常于次日 16:20 +0800 发出，仅在正文缺失消费日期时按 UTC+8 回退一天。
    let cst_secs = epoch + 8 * 3600 - 24 * 3600;
    Some(format_epoch_days_to_ymd(cst_secs.div_euclid(86_400)))
}

pub(crate) fn format_epoch_days_to_ymd(days_since_epoch: i64) -> String {
    // Howard Hinnant civil_from_days 算法（零外部依赖，精确处理闰年）
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}")
}

/// 判断公历年份是否为闰年。
fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

/// 返回指定公历年月的总天数。
pub(crate) fn days_in_month(year: i64, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// 将严格校验的 `YYYY-MM-DD` 转为自 Unix 纪元（1970-01-01）起的天数（Howard Hinnant days_from_civil）。
pub(crate) fn parse_ymd_to_epoch_days(ymd: &str) -> Option<i64> {
    let trimmed = ymd.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    if !bytes[0..4].iter().all(u8::is_ascii_digit)
        || !bytes[5..7].iter().all(u8::is_ascii_digit)
        || !bytes[8..10].iter().all(u8::is_ascii_digit)
    {
        return None;
    }
    let year: i64 = trimmed[0..4].parse().ok()?;
    let month: u32 = trimmed[5..7].parse().ok()?;
    let day: u32 = trimmed[8..10].parse().ok()?;
    if !(1900..=2199).contains(&year) || !(1..=12).contains(&month) {
        return None;
    }
    let max_day = days_in_month(year, month);
    if day < 1 || day > max_day {
        return None;
    }
    let y = if month <= 2 { year - 1 } else { year };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let d = day as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + (doe as i64) - 719_468)
}

/// 在合法 `YYYY-MM-DD` 日期上增减天数。
pub(crate) fn add_days_ymd(ymd: &str, delta_days: i64) -> Option<String> {
    let base = parse_ymd_to_epoch_days(ymd)?;
    Some(format_epoch_days_to_ymd(base + delta_days))
}

/// 在合法 `YYYY-MM-DD` 日期上增减月数（自动按目标月份末日钳制，如 1/31 + 1 月 -> 2/28）。
pub(crate) fn add_months_ymd(ymd: &str, delta_months: i32) -> Option<String> {
    let _ = parse_ymd_to_epoch_days(ymd)?;
    let year: i64 = ymd[0..4].parse().ok()?;
    let month: i32 = ymd[5..7].parse().ok()?;
    let day: u32 = ymd[8..10].parse().ok()?;
    let total_months = year * 12 + (month as i64 - 1) + (delta_months as i64);
    let next_year = total_months.div_euclid(12);
    let next_month = (total_months.rem_euclid(12) + 1) as u32;
    let next_day = day.min(days_in_month(next_year, next_month));
    Some(format!("{next_year:04}-{next_month:02}-{next_day:02}"))
}

/// 将 Unix 毫秒时间戳格式化为东八区紧凑字符串 `YYYYMMDD-HHMMSS`。
pub(crate) fn format_cst_timestamp_compact(epoch_ms: i64) -> String {
    let secs = epoch_ms.div_euclid(1000) + 8 * 3600;
    let days = secs.div_euclid(86_400);
    let sec_of_day = secs.rem_euclid(86_400);
    let ymd = format_epoch_days_to_ymd(days).replace('-', "");
    let hh = sec_of_day / 3600;
    let mm = (sec_of_day % 3600) / 60;
    let ss = sec_of_day % 60;
    format!("{ymd}-{hh:02}{mm:02}{ss:02}")
}

fn build_record(
    date: &str,
    time: &str,
    currency: &str,
    raw_amount: &str,
    card_last4: &str,
    tx_type: &str,
    merchant: &str,
    source_folder: &str,
    source_uid: Option<u32>,
    dup_counter: &mut std::collections::HashMap<String, usize>,
    now_ms: i64,
) -> Option<ExpenseRecord> {
    let mut amount_cents = parse_amount_cents(raw_amount)?;
    let tx_type_clean = tx_type.trim();
    let is_refund = amount_cents < 0 || tx_type_clean.contains('退') || tx_type_clean.contains("撤销");
    if is_refund && amount_cents > 0 {
        amount_cents = -amount_cents;
    }
    let cur = currency.trim().to_ascii_uppercase();
    let (cny_cents, cny_estimated) = to_cny_cents(amount_cents, &cur);
    let merchant_clean = normalize_spaces(merchant);
    let merchant_final = if merchant_clean.is_empty() {
        tx_type_clean.to_string()
    } else {
        merchant_clean
    };

    let base_key = format!("{date}|{time}|{cur}|{amount_cents}|{card_last4}|{tx_type_clean}|{merchant_final}");
    let seq_idx = {
        let entry = dup_counter.entry(base_key).or_insert(0);
        let idx = *entry;
        *entry += 1;
        idx
    };

    let id = make_record_id(
        date,
        time,
        &cur,
        amount_cents,
        card_last4,
        tx_type_clean,
        &merchant_final,
        seq_idx,
    );
    // 原始摘要仅保留交易类型与商户名，不写入卡尾号等敏感标识。
    let raw_summary = if merchant_final == tx_type_clean {
        tx_type_clean.to_string()
    } else {
        format!("{tx_type_clean} {merchant_final}")
    };

    Some(ExpenseRecord {
        id,
        date: date.to_string(),
        time: time.to_string(),
        currency: cur,
        amount_cents,
        cny_cents,
        cny_estimated,
        is_refund,
        card_last4: card_last4.to_string(),
        tx_type: tx_type_clean.to_string(),
        merchant: merchant_final,
        raw_summary,
        category: None,
        category_locked: false,
        category_source: None,
        source: "cmb-mail".to_string(),
        source_folder: Some(source_folder.to_string()),
        source_uid,
        channel: None,
        note: None,
        settled_cny_cents: None,
        fx_calibrated: false,
        created_at_ms: now_ms,
    })
}

fn parse_from_lines(
    lines: &[String],
    date: &str,
    source_folder: &str,
    source_uid: Option<u32>,
    now_ms: i64,
) -> Vec<ExpenseRecord> {
    static RE_TIME: OnceLock<Regex> = OnceLock::new();
    static RE_AMT: OnceLock<Regex> = OnceLock::new();
    static RE_DESC: OnceLock<Regex> = OnceLock::new();
    let re_time = RE_TIME.get_or_init(|| Regex::new(r"^\d{2}:\d{2}:\d{2}$").unwrap());
    let re_amt = RE_AMT.get_or_init(|| Regex::new(r"^([A-Z]{3})\s*(-?[\d,]+\.\d{2})$").unwrap());
    let re_desc =
        RE_DESC.get_or_init(|| Regex::new(r"^尾号(\d{4})\s+(\S+)(?:\s+(.*))?$").unwrap());

    let mut records = Vec::new();
    let mut dup_counter = std::collections::HashMap::new();
    let mut idx = 0usize;
    while idx < lines.len() {
        if re_time.is_match(&lines[idx]) && idx + 2 < lines.len() {
            if let (Some(amt_cap), Some(desc_cap)) = (
                re_amt.captures(&lines[idx + 1]),
                re_desc.captures(&lines[idx + 2]),
            ) {
                let currency = amt_cap.get(1).map(|m| m.as_str()).unwrap_or("CNY");
                let raw_amt = amt_cap.get(2).map(|m| m.as_str()).unwrap_or("0.00");
                let card_last4 = desc_cap.get(1).map(|m| m.as_str()).unwrap_or("");
                let tx_type = desc_cap.get(2).map(|m| m.as_str()).unwrap_or("消费");
                let merchant = desc_cap.get(3).map(|m| m.as_str()).unwrap_or("");
                if let Some(rec) = build_record(
                    date,
                    &lines[idx],
                    currency,
                    raw_amt,
                    card_last4,
                    tx_type,
                    merchant,
                    source_folder,
                    source_uid,
                    &mut dup_counter,
                    now_ms,
                ) {
                    records.push(rec);
                }
                idx += 3;
                continue;
            }
        }
        idx += 1;
    }
    records
}

fn parse_from_text_fallback(
    text: &str,
    date: &str,
    source_folder: &str,
    source_uid: Option<u32>,
    now_ms: i64,
) -> Vec<ExpenseRecord> {
    static RE_BLOCK: OnceLock<Regex> = OnceLock::new();
    let re_block = RE_BLOCK.get_or_init(|| {
        Regex::new(
            r"(\d{2}:\d{2}:\d{2})\s+([A-Z]{3})\s*(-?[\d,]+\.\d{2})\s+尾号(\d{4})\s+(\S+)\s+([^\r\n]+)",
        )
        .unwrap()
    });
    let mut records = Vec::new();
    let mut dup_counter = std::collections::HashMap::new();
    for cap in re_block.captures_iter(text) {
        let time = cap.get(1).map(|m| m.as_str()).unwrap_or("00:00:00");
        let currency = cap.get(2).map(|m| m.as_str()).unwrap_or("CNY");
        let raw_amt = cap.get(3).map(|m| m.as_str()).unwrap_or("0.00");
        let card_last4 = cap.get(4).map(|m| m.as_str()).unwrap_or("");
        let tx_type = cap.get(5).map(|m| m.as_str()).unwrap_or("消费");
        let merchant = cap.get(6).map(|m| m.as_str()).unwrap_or("");
        if let Some(rec) = build_record(
            date,
            time,
            currency,
            raw_amt,
            card_last4,
            tx_type,
            merchant,
            source_folder,
            source_uid,
            &mut dup_counter,
            now_ms,
        ) {
            records.push(rec);
        }
    }
    records
}

/// 解析单封招商银行「每日信用管家」原始 RFC 822 邮件字节，提取全部逐笔消费记录。
pub(crate) fn parse_cmb_daily_email(
    raw_bytes: &[u8],
    source_folder: &str,
    source_uid: Option<u32>,
    now_ms: i64,
) -> Vec<ExpenseRecord> {
    let Ok(parsed) = mailparse::parse_mail(raw_bytes) else {
        return Vec::new();
    };
    let mut htmls = Vec::new();
    let mut plains = Vec::new();
    collect_bodies(&parsed, &mut htmls, &mut plains);

    for html in &htmls {
        let lines = strip_html_to_lines(html);
        let joined = lines.join("\n");
        let date = extract_bill_date(&joined)
            .or_else(|| extract_date_from_header_fallback(raw_bytes));
        if let Some(date) = date {
            let items = parse_from_lines(&lines, &date, source_folder, source_uid, now_ms);
            if !items.is_empty() {
                return items;
            }
            // 回退通道：使用 dom_query 清洗隐藏/脚本标签后再做多行正则抽取
            let doc = Document::from(html.as_str());
            doc.select("head, script, style, template").remove();
            let cleaned_text = doc.formatted_text().replace('\u{00a0}', " ");
            let fallback_date = extract_bill_date(&cleaned_text).unwrap_or(date);
            let fallback_items =
                parse_from_text_fallback(&cleaned_text, &fallback_date, source_folder, source_uid, now_ms);
            if !fallback_items.is_empty() {
                return fallback_items;
            }
        }
    }

    for plain in &plains {
        let normalized = plain.replace('\u{00a0}', " ");
        let date = extract_bill_date(&normalized)
            .or_else(|| extract_date_from_header_fallback(raw_bytes));
        if let Some(date) = date {
            let lines: Vec<String> = normalized
                .lines()
                .map(normalize_spaces)
                .filter(|l| !l.is_empty())
                .collect();
            let items = parse_from_lines(&lines, &date, source_folder, source_uid, now_ms);
            if !items.is_empty() {
                return items;
            }
            let fallback_items =
                parse_from_text_fallback(&normalized, &date, source_folder, source_uid, now_ms);
            if !fallback_items.is_empty() {
                return fallback_items;
            }
        }
    }

    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synthetic_cmb_utf8_qp_mail() -> Vec<u8> {
        let html = concat!(
            "<html><head><style>.x{color:#333}</style></head><body>",
            "<table><tr><td><div><font>2026/12/23&nbsp;您的消费明细如下：</font></div></td></tr>",
            "<tr><td><div><font>11:37:54</font></div></td><td><div><font>CNY 22.90</font></div></td>",
            "<td><div><font>尾号0001 消费 示例外卖-某饺子馆(演示店)</font></div></td></tr>",
            "<tr><td><div><font>18:04:10</font></div></td><td><div><font>USD 10.00</font></div></td>",
            "<td><div><font>尾号0001 邮购 SAMPLE CLOUD TOOL US</font></div></td></tr>",
            "<tr><td><div><font>19:20:05</font></div></td><td><div><font>CNY -15.50</font></div></td>",
            "<td><div><font>尾号0001 退货 示例外卖-订单退款</font></div></td></tr>",
            "<tr><td><div><font>20:15:30</font></div></td><td><div><font>CNY 8.00</font></div></td>",
            "<td><div><font>尾号0001 消费 示例便利店</font></div></td></tr>",
            "<tr><td><div><font>20:15:30</font></div></td><td><div><font>CNY 8.00</font></div></td>",
            "<td><div><font>尾号0001 消费 示例便利店</font></div></td></tr>",
            "</table></body></html>"
        );
        let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, html.as_bytes());
        format!(
            "From: =?utf-8?B?5oub5ZWG6ZO26KGM5L+h55So5Y2h?= <ccsvc@message.cmbchina.com>\r\n\
             Subject: =?utf-8?B?5q+P5pel5L+h55So566h5a62?=\r\n\
             Date: Thu, 24 Dec 2026 16:20:00 +0800\r\n\
             Content-Type: text/html; charset=utf-8\r\n\
             Content-Transfer-Encoding: base64\r\n\r\n{b64}"
        )
        .into_bytes()
    }

    #[test]
    fn header_filter_keeps_daily_and_rejects_ads_or_other_banks() {
        assert!(is_cmb_daily_header(
            "招商银行信用卡 <ccsvc@message.cmbchina.com>",
            "每日信用管家"
        ));
        assert!(!is_cmb_daily_header(
            "招商银行信用卡 <ccsvcad@message.cmbchina.com>",
            "【活动邀请】消费金抽奖(AD)"
        ));
        assert!(!is_cmb_daily_header(
            "招商银行信用卡 <ccsvc@message.cmbchina.com>",
            "招商银行信用卡电子账单"
        ));
        assert!(!is_cmb_daily_header(
            "其他银行 <notice@otherbank.example>",
            "每日信用管家"
        ));
    }

    #[test]
    fn parses_utf8_html_foreign_currency_refund_and_duplicate_same_second() {
        let raw = synthetic_cmb_utf8_qp_mail();
        let rows = parse_cmb_daily_email(&raw, "INBOX", Some(101), 1_700_000_000_000);
        assert_eq!(rows.len(), 5);

        assert_eq!(rows[0].date, "2026-12-23");
        assert_eq!(rows[0].time, "11:37:54");
        assert_eq!(rows[0].currency, "CNY");
        assert_eq!(rows[0].amount_cents, 2290);
        assert_eq!(rows[0].cny_cents, 2290);
        assert!(!rows[0].cny_estimated);
        assert!(!rows[0].is_refund);
        assert!(!rows[0].raw_summary.contains("0001"));

        assert_eq!(rows[1].currency, "USD");
        assert_eq!(rows[1].amount_cents, 1000);
        assert_eq!(rows[1].cny_cents, 7250);
        assert!(rows[1].cny_estimated);

        assert_eq!(rows[2].amount_cents, -1550);
        assert!(rows[2].is_refund);
        assert_eq!(rows[2].tx_type, "退货");

        // 同秒同商户同金额双笔必须生成互异指纹
        assert_ne!(rows[3].id, rows[4].id);

        // 跨文件夹重复解析同封邮件，指纹必须 100% 幂等一致
        let rows_deleted =
            parse_cmb_daily_email(&raw, "Deleted Messages", Some(999), 1_700_000_123_000);
        assert_eq!(rows_deleted.len(), rows.len());
        for (a, b) in rows.iter().zip(rows_deleted.iter()) {
            assert_eq!(a.id, b.id);
        }
    }

    #[test]
    fn parses_plain_text_and_amount_helpers() {
        assert_eq!(parse_amount_cents("1,234.56"), Some(123_456));
        assert_eq!(parse_amount_cents("-0.99"), Some(-99));
        assert_eq!(parse_amount_cents("bad"), None);

        let plain = concat!(
            "From: CMB <ccsvc@message.cmbchina.com>\r\n",
            "Subject: 每日信用管家\r\n",
            "Content-Type: text/plain; charset=utf-8\r\n\r\n",
            "2026/12/20 您的消费明细如下：\r\n",
            "09:10:00 CNY 35.00 尾号0002 消费 示例咖啡馆\r\n",
            "12:00:00 CNY 12.00 尾号0002 邮购撤销 示例退款项\r\n"
        );
        let rows = parse_cmb_daily_email(plain.as_bytes(), "INBOX", Some(12), 1);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].amount_cents, 3500);
        assert_eq!(rows[1].amount_cents, -1200);
        assert!(rows[1].is_refund);
    }

    #[test]
    fn parses_gbk_encoded_html_mail() {
        // 使用 GBK/GB18030 常见汉字字节序列构造脱敏邮件（"2026/12/21 您的消费明细如下：" 与 "尾号0003 消费 测试商店"）
        let gbk_html: Vec<u8> = [
            b"<html><body><div>2026/12/21 ".as_slice(),
            &[0xc4, 0xfa, 0xb5, 0xc4, 0xcf, 0xfb, 0xb7, 0xd1, 0xc3, 0xf7, 0xcf, 0xb8, 0xc8, 0xe7, 0xcf, 0xc2, 0xa3, 0xba],
            b"</div><div>10:00:00</div><div>CNY 19.90</div><div>",
            &[0xce, 0xb2, 0xba, 0xc5],
            b"0003 ",
            &[0xcf, 0xfb, 0xb7, 0xd1],
            b" ",
            &[0xb2, 0xe2, 0xca, 0xd4, 0xc9, 0xcc, 0xb5, 0xea],
            b"</div></body></html>",
        ]
        .concat();
        let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &gbk_html);
        let raw = format!(
            "From: CMB <ccsvc@message.cmbchina.com>\r\n\
             Subject: daily\r\n\
             Content-Type: text/html; charset=gbk\r\n\
             Content-Transfer-Encoding: base64\r\n\r\n{b64}"
        );
        let rows = parse_cmb_daily_email(raw.as_bytes(), "INBOX", Some(20), 2);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].date, "2026-12-21");
        assert_eq!(rows[0].amount_cents, 1990);
        assert_eq!(rows[0].tx_type, "消费");
        assert_eq!(rows[0].merchant, "测试商店");
    }
}
