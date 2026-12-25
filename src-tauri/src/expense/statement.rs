//! 招行月度电子账单邮件纯只读解析与外币实际入账人民币校准。
//!
//! - 严格过滤广告、分期推广与每日信用管家邮件，仅解析月度电子账单；
//! - 支持 HTML 表格（`dom_query`）与纯文本行正则双通道提取外币消费实付人民币金额；
//! - 匹配规则：同币种 + 原始外币金额精确相等 + 交易日相差 ≤2 天 + 商户名相近；
//! - 已校准记录绝不被账单重复覆盖，统计统一通过 `effective_cny_cents()` 取实付值。

use super::{parser, ExpenseStoreDoc};
use dom_query::Document;
use mailparse::MailHeaderMap;
use regex::Regex;
use std::collections::HashSet;
use std::sync::OnceLock;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct StatementFxItem {
    pub trade_date: String,
    pub currency: String,
    pub orig_amount_cents: i64,
    pub settled_cny_cents: i64,
    pub card_last4: Option<String>,
    pub merchant: String,
}

/// 判断邮件头是否属于招商银行信用卡月度电子账单（排除广告与每日消费提醒）。
pub(crate) fn is_cmb_statement_header(from: &str, subject: &str) -> bool {
    let from_lower = from.to_ascii_lowercase();
    let subj_trimmed = subject.trim();
    let subj_upper = subj_trimmed.to_ascii_uppercase();

    if from_lower.contains("ccsvcad@")
        || subj_upper.contains("(AD)")
        || subj_trimmed.contains("（AD）")
        || subj_trimmed.contains("活动邀请")
        || subj_trimmed.contains("分期邀请")
        || subj_trimmed.contains("每日信用管家")
    {
        return false;
    }

    let is_cmb_sender = from_lower.contains("cmbchina.com") || from.contains("招商银行");
    if !is_cmb_sender {
        return false;
    }

    subj_trimmed.contains("电子账单")
        || subj_trimmed.contains("信用卡账单")
        || subj_trimmed.contains("月账单")
        || subj_upper.contains("STATEMENT")
        || (subj_trimmed.contains("账单") && !subj_trimmed.contains("分期"))
}

fn map_currency_code(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "CN" | "CNY" | "RMB" => None,
        "US" | "USD" => Some("USD"),
        "HK" | "HKD" => Some("HKD"),
        "EU" | "EUR" => Some("EUR"),
        "GB" | "GBP" => Some("GBP"),
        "JP" | "JPY" => Some("JPY"),
        "SG" | "SGD" => Some("SGD"),
        "AU" | "AUD" => Some("AUD"),
        "CA" | "CAD" => Some("CAD"),
        "KR" | "KRW" => Some("KRW"),
        "MO" | "MOP" => Some("MOP"),
        "TW" | "TWD" => Some("TWD"),
        _ => None,
    }
}

/// 解析账单中的金额（支持 `1,234.50` 与日元/韩元整数金额 `1,500`）。
fn parse_statement_amount_cents(raw: &str) -> Option<i64> {
    let cleaned = raw
        .trim()
        .replace(',', "")
        .replace('¥', "")
        .replace('￥', "");
    if cleaned.is_empty() {
        return None;
    }
    if let Some(cents) = parser::parse_amount_cents(&cleaned) {
        return Some(cents);
    }
    let (neg, rest) = if let Some(r) = cleaned.strip_prefix('-') {
        (true, r)
    } else if let Some(r) = cleaned.strip_prefix('+') {
        (false, r)
    } else {
        (false, cleaned.as_str())
    };
    if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let yuan = rest.parse::<i64>().ok()?;
    let cents = yuan.checked_mul(100)?;
    Some(if neg { -cents } else { cents })
}

fn extract_statement_year_month(text: &str, raw_bytes: &[u8]) -> Option<(i64, u32)> {
    static RE_YM_CN: OnceLock<Regex> = OnceLock::new();
    static RE_YMD: OnceLock<Regex> = OnceLock::new();
    let re_ym_cn = RE_YM_CN.get_or_init(|| Regex::new(r"(20\d{2})\s*年\s*(\d{1,2})\s*月").unwrap());
    let re_ymd = RE_YMD.get_or_init(|| Regex::new(r"(20\d{2})[/-](\d{2})[/-](\d{2})").unwrap());

    if let Some(cap) = re_ym_cn.captures(text) {
        let y: i64 = cap.get(1)?.as_str().parse().ok()?;
        let m: u32 = cap.get(2)?.as_str().parse().ok()?;
        if (1..=12).contains(&m) {
            return Some((y, m));
        }
    }
    if let Some(cap) = re_ymd.captures(text) {
        let y: i64 = cap.get(1)?.as_str().parse().ok()?;
        let m: u32 = cap.get(2)?.as_str().parse().ok()?;
        if (1..=12).contains(&m) {
            return Some((y, m));
        }
    }
    let (headers, _) = mailparse::parse_headers(raw_bytes).ok()?;
    let raw_date = headers.get_first_value("Date")?;
    let epoch = mailparse::dateparse(&raw_date).ok()?;
    let ymd = parser::format_epoch_days_to_ymd((epoch + 8 * 3600).div_euclid(86_400));
    let y: i64 = ymd[0..4].parse().ok()?;
    let m: u32 = ymd[5..7].parse().ok()?;
    Some((y, m))
}

fn resolve_trade_date(raw_date: &str, stmt_ym: (i64, u32)) -> Option<String> {
    let trimmed = raw_date.trim();
    if trimmed.len() == 10 && (trimmed.as_bytes()[4] == b'-' || trimmed.as_bytes()[4] == b'/') {
        let norm = trimmed.replace('/', "-");
        if parser::parse_ymd_to_epoch_days(&norm).is_some() {
            return Some(norm);
        }
    }
    static RE_MD: OnceLock<Regex> = OnceLock::new();
    let re_md = RE_MD.get_or_init(|| Regex::new(r"^(\d{2})[/\-]?(\d{2})$").unwrap());
    let cap = re_md.captures(trimmed)?;
    let month: u32 = cap.get(1)?.as_str().parse().ok()?;
    let day: u32 = cap.get(2)?.as_str().parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let (stmt_year, stmt_month) = stmt_ym;
    let trade_year = if month > stmt_month.saturating_add(1) {
        stmt_year - 1
    } else if stmt_month == 12 && month == 1 {
        stmt_year + 1
    } else {
        stmt_year
    };
    let ymd = format!("{trade_year:04}-{month:02}-{day:02}");
    parser::parse_ymd_to_epoch_days(&ymd).map(|_| ymd)
}

fn extract_fx_pair(text: &str) -> Option<(&'static str, i64)> {
    static RE_PREFIX: OnceLock<Regex> = OnceLock::new();
    static RE_SUFFIX: OnceLock<Regex> = OnceLock::new();
    let re_prefix = RE_PREFIX
        .get_or_init(|| Regex::new(r"\b([A-Z]{2,3})\s*(-?[\d,]+(?:\.\d{2})?)\b").unwrap());
    let re_suffix = RE_SUFFIX
        .get_or_init(|| Regex::new(r"(-?[\d,]+(?:\.\d{2})?)\s*\(([A-Z]{2,3})\)").unwrap());

    for cap in re_suffix.captures_iter(text) {
        if let Some(cur) = map_currency_code(cap.get(2)?.as_str()) {
            if let Some(cents) = parse_statement_amount_cents(cap.get(1)?.as_str()) {
                if cents != 0 {
                    return Some((cur, cents));
                }
            }
        }
    }
    for cap in re_prefix.captures_iter(text) {
        if let Some(cur) = map_currency_code(cap.get(1)?.as_str()) {
            if let Some(cents) = parse_statement_amount_cents(cap.get(2)?.as_str()) {
                if cents != 0 {
                    return Some((cur, cents));
                }
            }
        }
    }
    None
}

fn extract_cny_settled(text: &str) -> Option<i64> {
    static RE_CNY_TAG: OnceLock<Regex> = OnceLock::new();
    let re_tag = RE_CNY_TAG
        .get_or_init(|| Regex::new(r"(?:¥|￥|RMB|CNY)\s*(-?[\d,]+\.\d{2})").unwrap());
    re_tag
        .captures(text)
        .and_then(|c| c.get(1))
        .and_then(|m| parse_statement_amount_cents(m.as_str()))
        .filter(|&v| v != 0)
}

fn ratio_is_sane(orig_cents: i64, currency: &str, settled_cents: i64) -> bool {
    let (est, _) = parser::to_cny_cents(orig_cents.abs(), currency);
    if est <= 0 {
        return settled_cents != 0;
    }
    let ratio = (settled_cents.abs() as f64) / (est as f64);
    (0.4..=2.5).contains(&ratio)
}

fn parse_table_rows_from_html(html: &str, stmt_ym: (i64, u32)) -> Vec<StatementFxItem> {
    static RE_DATE: OnceLock<Regex> = OnceLock::new();
    static RE_LAST4: OnceLock<Regex> = OnceLock::new();
    static RE_PLAIN_AMT: OnceLock<Regex> = OnceLock::new();
    let re_date = RE_DATE.get_or_init(|| Regex::new(r"^\d{2}/\d{2}$|^20\d{2}[/-]\d{2}[/-]\d{2}$").unwrap());
    let re_last4 = RE_LAST4.get_or_init(|| Regex::new(r"\b(\d{4})\b").unwrap());
    let re_plain_amt = RE_PLAIN_AMT.get_or_init(|| Regex::new(r"^-?[\d,]+\.\d{2}$").unwrap());

    let doc = Document::from(html);
    doc.select("head, script, style, template").remove();
    let mut items = Vec::new();

    for tr in doc.select("tr").iter() {
        // 跳过包含嵌套 table 的布局外层行
        if tr.select("table").length() > 0 {
            continue;
        }
        let cells: Vec<String> = tr
            .select("td")
            .iter()
            .map(|td| parser::normalize_spaces(&td.text().replace('\u{00a0}', " ")))
            .collect();
        if cells.len() < 4 {
            continue;
        }

        let Some(trade_date) = cells.iter().find_map(|c| {
            if re_date.is_match(c) {
                resolve_trade_date(c, stmt_ym)
            } else {
                None
            }
        }) else {
            continue;
        };

        let row_joined = cells.join(" ");
        let Some((currency, mut orig_cents)) = extract_fx_pair(&row_joined) else {
            continue;
        };

        // 优先从带货币标志单元格提取实付人民币，其次从独立纯金额单元格提取
        let mut settled_opt = cells.iter().find_map(|c| extract_cny_settled(c));
        if settled_opt.is_none() {
            for cell in &cells {
                if re_plain_amt.is_match(cell) {
                    if let Some(val) = parse_statement_amount_cents(cell) {
                        if val != 0 && ratio_is_sane(orig_cents, currency, val) {
                            settled_opt = Some(val);
                            break;
                        }
                    }
                }
            }
        }
        let Some(mut settled_cents) = settled_opt else {
            continue;
        };

        // 商户名：选择不含纯日期、不含纯金额/币种且最长的描述列
        let merchant = cells
            .iter()
            .filter(|c| {
                !c.is_empty()
                    && !re_date.is_match(c)
                    && !re_plain_amt.is_match(c)
                    && extract_cny_settled(c).is_none()
                    && !c.chars().all(|ch| ch.is_ascii_digit())
            })
            .max_by_key(|c| c.len())
            .cloned()
            .unwrap_or_default();

        let is_refund_row = orig_cents < 0
            || settled_cents < 0
            || merchant.contains("退")
            || merchant.contains("撤销");
        if is_refund_row {
            orig_cents = -orig_cents.abs();
            settled_cents = -settled_cents.abs();
        }
        if !ratio_is_sane(orig_cents, currency, settled_cents) {
            continue;
        }

        let card_last4 = cells
            .iter()
            .find(|c| c.len() == 4 && c.bytes().all(|b| b.is_ascii_digit()))
            .cloned()
            .or_else(|| {
                re_last4
                    .captures(&row_joined)
                    .and_then(|c| c.get(1))
                    .map(|m| m.as_str().to_string())
                    .filter(|digits| !merchant.contains(digits.as_str()))
            });

        items.push(StatementFxItem {
            trade_date,
            currency: currency.to_string(),
            orig_amount_cents: orig_cents,
            settled_cny_cents: settled_cents,
            card_last4,
            merchant,
        });
    }
    items
}

fn parse_lines_fallback(text: &str, stmt_ym: (i64, u32)) -> Vec<StatementFxItem> {
    static RE_DATE_HEAD: OnceLock<Regex> = OnceLock::new();
    static RE_LAST4_TAIL: OnceLock<Regex> = OnceLock::new();
    let re_date_head = RE_DATE_HEAD
        .get_or_init(|| Regex::new(r"^(20\d{2}[/-]\d{2}[/-]\d{2}|\d{2}/\d{2})\s+(.*)$").unwrap());
    let re_last4 = RE_LAST4_TAIL.get_or_init(|| Regex::new(r"\b(\d{4})\b").unwrap());

    let mut items = Vec::new();
    for raw_line in text.lines() {
        let line = parser::normalize_spaces(&raw_line.replace('\u{00a0}', " "));
        let Some(cap) = re_date_head.captures(&line) else {
            continue;
        };
        let Some(trade_date) = resolve_trade_date(cap.get(1).unwrap().as_str(), stmt_ym) else {
            continue;
        };
        let rest = cap.get(2).unwrap().as_str();
        let Some((currency, mut orig_cents)) = extract_fx_pair(rest) else {
            continue;
        };
        let Some(mut settled_cents) = extract_cny_settled(rest) else {
            continue;
        };
        let is_refund_row =
            orig_cents < 0 || settled_cents < 0 || rest.contains("退") || rest.contains("撤销");
        if is_refund_row {
            orig_cents = -orig_cents.abs();
            settled_cents = -settled_cents.abs();
        }
        if !ratio_is_sane(orig_cents, currency, settled_cents) {
            continue;
        }
        // 去除日期、金额币种标记后保留商户摘要
        let merchant = rest
            .split_whitespace()
            .filter(|tok| {
                !tok.contains('¥')
                    && !tok.contains('￥')
                    && !tok.starts_with("RMB")
                    && !tok.starts_with("CNY")
                    && !tok.starts_with(currency)
                    && !tok.ends_with(')')
                    && parse_statement_amount_cents(tok).is_none()
                    && !(tok.len() == 4 && tok.bytes().all(|b| b.is_ascii_digit()))
            })
            .collect::<Vec<_>>()
            .join(" ");
        let card_last4 = re_last4
            .captures(rest)
            .and_then(|c| c.get(1))
            .map(|m| m.as_str().to_string());

        items.push(StatementFxItem {
            trade_date,
            currency: currency.to_string(),
            orig_amount_cents: orig_cents,
            settled_cny_cents: settled_cents,
            card_last4,
            merchant,
        });
    }
    items
}

/// 纯只读解析单封招行月度电子账单原始邮件，提取其中的外币消费实付人民币明细。
pub(crate) fn parse_cmb_statement_fx(raw_bytes: &[u8]) -> Vec<StatementFxItem> {
    let Ok(parsed) = mailparse::parse_mail(raw_bytes) else {
        return Vec::new();
    };
    let mut htmls = Vec::new();
    let mut plains = Vec::new();
    parser::collect_bodies(&parsed, &mut htmls, &mut plains);

    for html in &htmls {
        let lines = parser::strip_html_to_lines(html);
        let joined = lines.join("\n");
        let Some(stmt_ym) = extract_statement_year_month(&joined, raw_bytes) else {
            continue;
        };
        let table_items = parse_table_rows_from_html(html, stmt_ym);
        if !table_items.is_empty() {
            return table_items;
        }
        let fallback = parse_lines_fallback(&joined, stmt_ym);
        if !fallback.is_empty() {
            return fallback;
        }
    }

    for plain in &plains {
        let Some(stmt_ym) = extract_statement_year_month(plain, raw_bytes) else {
            continue;
        };
        let items = parse_lines_fallback(plain, stmt_ym);
        if !items.is_empty() {
            return items;
        }
    }

    Vec::new()
}

fn merchant_match_score(a: &str, b: &str) -> u32 {
    let na: String = a
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric() || !c.is_ascii())
        .collect();
    let nb: String = b
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric() || !c.is_ascii())
        .collect();
    if na.is_empty() || nb.is_empty() {
        return 0;
    }
    if na == nb {
        return 100;
    }
    if na.contains(&nb) || nb.contains(&na) {
        return 80;
    }
    // 词元交集匹配（忽略过短停用词）
    let tokens_a: HashSet<&str> = a
        .split(|c: char| !c.is_alphanumeric() && c.is_ascii())
        .filter(|t| t.len() >= 3)
        .collect();
    let tokens_b: HashSet<&str> = b
        .split(|c: char| !c.is_alphanumeric() && c.is_ascii())
        .filter(|t| t.len() >= 3)
        .collect();
    let overlap = tokens_a
        .iter()
        .filter(|ta| tokens_b.iter().any(|tb| ta.eq_ignore_ascii_case(tb)))
        .count();
    if overlap > 0 {
        (overlap as u32 * 25).min(75)
    } else {
        0
    }
}

/// 将月结账单外币实付条目匹配到未校准的外币交易上，返回成功校准条数。
pub(crate) fn apply_statement_fx_calibrations(
    doc: &mut ExpenseStoreDoc,
    items: &[StatementFxItem],
) -> usize {
    let mut calibrated = 0usize;
    let mut used_indices = HashSet::new();

    for item in items {
        let Some(item_days) = parser::parse_ymd_to_epoch_days(&item.trade_date) else {
            continue;
        };
        let mut best: Option<(usize, u32, i64)> = None;
        for (idx, rec) in doc.records.iter().enumerate() {
            if used_indices.contains(&idx) {
                continue;
            }
            if rec.currency.eq_ignore_ascii_case("CNY") {
                continue;
            }
            // 已校准记录绝不覆写（保护人工录入精准入账金额）
            if rec.fx_calibrated || rec.settled_cny_cents.is_some() {
                continue;
            }
            if !rec.currency.eq_ignore_ascii_case(&item.currency) {
                continue;
            }
            if rec.amount_cents != item.orig_amount_cents {
                continue;
            }
            let Some(rec_days) = parser::parse_ymd_to_epoch_days(&rec.date) else {
                continue;
            };
            let day_diff = (rec_days - item_days).abs();
            if day_diff > 2 {
                continue;
            }
            if let (Some(c_item), rec_last4) = (item.card_last4.as_deref(), rec.card_last4.as_str()) {
                if !c_item.is_empty() && !rec_last4.is_empty() && c_item != rec_last4 {
                    continue;
                }
            }
            let score = merchant_match_score(&rec.merchant, &item.merchant);
            if score == 0 {
                continue;
            }
            let better = match best {
                None => true,
                Some((_, best_score, best_diff)) => {
                    score > best_score || (score == best_score && day_diff < best_diff)
                }
            };
            if better {
                best = Some((idx, score, day_diff));
            }
        }

        if let Some((best_idx, _, _)) = best {
            let rec = &mut doc.records[best_idx];
            rec.settled_cny_cents = Some(item.settled_cny_cents);
            rec.cny_cents = item.settled_cny_cents;
            rec.cny_estimated = false;
            rec.fx_calibrated = true;
            used_indices.insert(best_idx);
            calibrated += 1;
        }
    }

    calibrated
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::expense::ExpenseRecord;

    fn mk_fx_record(
        id: &str,
        date: &str,
        currency: &str,
        orig_cents: i64,
        est_cny_cents: i64,
        merchant: &str,
    ) -> ExpenseRecord {
        ExpenseRecord {
            id: id.into(),
            date: date.into(),
            time: "12:00:00".into(),
            currency: currency.into(),
            amount_cents: orig_cents,
            cny_cents: est_cny_cents,
            cny_estimated: true,
            is_refund: orig_cents < 0,
            card_last4: "0001".into(),
            tx_type: "邮购".into(),
            merchant: merchant.into(),
            raw_summary: merchant.into(),
            category: Some("数码软件".into()),
            category_locked: false,
            category_source: None,
            source: "cmb_mail".into(),
            source_folder: None,
            source_uid: None,
            channel: None,
            note: None,
            settled_cny_cents: None,
            fx_calibrated: false,
            created_at_ms: 1,
        }
    }

    #[test]
    fn header_filter_matches_statements_and_rejects_ads_or_daily() {
        assert!(is_cmb_statement_header(
            "招商银行信用卡 <ccsvc@message.cmbchina.com>",
            "招商银行信用卡电子账单"
        ));
        assert!(is_cmb_statement_header(
            "CMB <ccsvc@message.cmbchina.com>",
            "Monthly Statement 2027-01"
        ));
        assert!(!is_cmb_statement_header(
            "招商银行信用卡 <ccsvc@message.cmbchina.com>",
            "每日信用管家"
        ));
        assert!(!is_cmb_statement_header(
            "招商银行信用卡 <ccsvcad@message.cmbchina.com>",
            "电子账单分期邀请(AD)"
        ));
    }

    #[test]
    fn parses_html_statement_cross_year_and_skips_domestic_cny() {
        let html = concat!(
            "<html><body><div>2027年01月 账单明细</div><table>",
            "<tr><td>12/28</td><td>12/29</td><td>SAMPLE CLOUD TOOL US</td><td>¥142.30</td><td>0001</td><td>20.00(US)</td></tr>",
            "<tr><td>01/03</td><td>01/04</td><td>DEMO AI SUB</td><td>RMB 71.95</td><td>0001</td><td>USD 10.00</td></tr>",
            "<tr><td>01/05</td><td>01/06</td><td>本地餐饮</td><td>¥35.00</td><td>0001</td><td>35.00(CN)</td></tr>",
            "</table></body></html>"
        );
        let raw = format!(
            "From: CMB <ccsvc@message.cmbchina.com>\r\n\
             Subject: 招商银行信用卡电子账单\r\n\
             Date: Mon, 18 Jan 2027 08:00:00 +0800\r\n\
             Content-Type: text/html; charset=utf-8\r\n\r\n{html}"
        );
        let fx_items = parse_cmb_statement_fx(raw.as_bytes());
        assert_eq!(fx_items.len(), 2);
        assert_eq!(fx_items[0].trade_date, "2026-12-28");
        assert_eq!(fx_items[0].currency, "USD");
        assert_eq!(fx_items[0].orig_amount_cents, 2000);
        assert_eq!(fx_items[0].settled_cny_cents, 14230);
        assert_eq!(fx_items[1].trade_date, "2027-01-03");
        assert_eq!(fx_items[1].orig_amount_cents, 1000);
        assert_eq!(fx_items[1].settled_cny_cents, 7195);

        // 验证 ±2 天模糊匹配、商户匹配、不覆写已有手动校准、effective_cny_cents 优先级
        let mut doc = ExpenseStoreDoc::default();
        doc.records.push(mk_fx_record("e1", "2026-12-29", "USD", 2000, 14500, "SAMPLE CLOUD TOOL"));
        let mut manual_cal = mk_fx_record("e2", "2027-01-03", "USD", 1000, 7250, "DEMO AI SUB");
        manual_cal.settled_cny_cents = Some(7100);
        manual_cal.cny_cents = 7100;
        manual_cal.cny_estimated = false;
        manual_cal.fx_calibrated = true;
        doc.records.push(manual_cal);

        let count = apply_statement_fx_calibrations(&mut doc, &fx_items);
        assert_eq!(count, 1);
        let e1 = doc.records.iter().find(|r| r.id == "e1").unwrap();
        assert!(e1.fx_calibrated);
        assert!(!e1.cny_estimated);
        assert_eq!(e1.effective_cny_cents(), 14230);

        let e2 = doc.records.iter().find(|r| r.id == "e2").unwrap();
        assert_eq!(e2.effective_cny_cents(), 7100, "已有校准不得被覆盖");
    }

    #[test]
    fn parses_plain_text_statement_fallback() {
        let plain = concat!(
            "From: CMB <ccsvc@message.cmbchina.com>\r\n",
            "Subject: 电子账单\r\n",
            "Content-Type: text/plain; charset=utf-8\r\n\r\n",
            "2026年12月信用卡账单\r\n",
            "12/12 SAMPLE HOSTING EUR 10.00 ¥78.10 0002\r\n"
        );
        let items = parse_cmb_statement_fx(plain.as_bytes());
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].trade_date, "2026-12-12");
        assert_eq!(items[0].currency, "EUR");
        assert_eq!(items[0].orig_amount_cents, 1000);
        assert_eq!(items[0].settled_cny_cents, 7810);
    }
}
