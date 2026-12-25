//! 消费账单 UTF-8 BOM CSV 导出（RFC 4180 转义 + 文本列公式注入防护）。
//!
//! - 文件开头强制写入 `\u{FEFF}` BOM，保证 Excel 双击打开中文零乱码；
//! - 文本列对 `= / + / - / @ / \t / \r` 开头内容前置单引号防公式注入；
//! - 金额列保持纯数值（含负数 `-15.50`），方便 Excel 直接 `SUM()` 求和。

use super::{parser, ExpenseRecord};
use serde::Serialize;

const CSV_HEADER: &str = "日期,时间,商户,分类,原币种,原金额,折合人民币,类型,来源渠道,是否外币校准,备注";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpenseCsvExportResult {
    pub cancelled: bool,
    pub path: Option<String>,
    pub row_count: usize,
}

/// 根据导出范围与日期边界筛选待导出记录。
pub(crate) fn filter_records_for_csv<'a>(
    records: &'a [ExpenseRecord],
    scope: Option<&str>,
    date_from: Option<&str>,
    date_to: Option<&str>,
) -> Vec<&'a ExpenseRecord> {
    if scope.map(str::trim).is_some_and(|s| s.eq_ignore_ascii_case("all")) {
        return records.iter().collect();
    }
    let from = date_from
        .map(str::trim)
        .filter(|s| !s.is_empty() && parser::parse_ymd_to_epoch_days(s).is_some());
    let to = date_to
        .map(str::trim)
        .filter(|s| !s.is_empty() && parser::parse_ymd_to_epoch_days(s).is_some());
    records
        .iter()
        .filter(|r| {
            if let Some(f) = from {
                if r.date.as_str() < f {
                    return false;
                }
            }
            if let Some(t) = to {
                if r.date.as_str() > t {
                    return false;
                }
            }
            true
        })
        .collect()
}

/// 文本字段转义：防 CSV 公式注入 + RFC 4180 双引号包裹。
pub(crate) fn sanitize_csv_text(raw: &str) -> String {
    let protected = if raw.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        format!("'{raw}")
    } else {
        raw.to_string()
    };
    if protected.contains([',', '"', '\n', '\r']) {
        let escaped = protected.replace('"', "\"\"");
        format!("\"{escaped}\"")
    } else {
        protected
    }
}

/// 纯数字金额格式化（单位：分 -> 元，保留两位小数，无货币符号与公式前缀）。
pub(crate) fn format_cents_plain(cents: i64) -> String {
    let neg = cents < 0;
    let abs = cents.unsigned_abs();
    let yuan = abs / 100;
    let fen = abs % 100;
    if neg {
        format!("-{yuan}.{fen:02}")
    } else {
        format!("{yuan}.{fen:02}")
    }
}

/// 生成带 UTF-8 BOM 的标准 RFC 4180 CSV 字符串。
pub(crate) fn build_expenses_csv(records: &[&ExpenseRecord]) -> String {
    let mut out = String::with_capacity(128 + records.len() * 96);
    out.push('\u{FEFF}');
    out.push_str(CSV_HEADER);
    out.push_str("\r\n");

    for rec in records {
        let category = rec.category.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or("未分类");
        let tx_kind = if rec.is_refund { "退款" } else { "消费" };
        let channel = rec
            .channel
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| if rec.is_manual() { "手动补记" } else { "招行邮件" });
        let fx_flag = if rec.currency.eq_ignore_ascii_case("CNY") {
            "否"
        } else if rec.fx_calibrated || rec.settled_cny_cents.is_some() {
            "已校准"
        } else {
            "估算"
        };
        let note = rec.note.as_deref().unwrap_or("");

        let cols = [
            sanitize_csv_text(&rec.date),
            sanitize_csv_text(&rec.time),
            sanitize_csv_text(&rec.merchant),
            sanitize_csv_text(category),
            sanitize_csv_text(&rec.currency),
            format_cents_plain(rec.amount_cents),
            format_cents_plain(rec.effective_cny_cents()),
            sanitize_csv_text(tx_kind),
            sanitize_csv_text(channel),
            sanitize_csv_text(fx_flag),
            sanitize_csv_text(note),
        ];
        out.push_str(&cols.join(","));
        out.push_str("\r\n");
    }
    out
}

/// 生成默认导出文件名 `expenses-YYYYMMDD-HHMMSS.csv`。
pub(crate) fn default_export_file_name(now_ms: i64) -> String {
    format!("expenses-{}.csv", parser::format_cst_timestamp_compact(now_ms))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_rec(
        id: &str,
        date: &str,
        merchant: &str,
        currency: &str,
        amount_cents: i64,
        cny_cents: i64,
        settled: Option<i64>,
        source: &str,
        note: Option<&str>,
    ) -> ExpenseRecord {
        ExpenseRecord {
            id: id.into(),
            date: date.into(),
            time: "12:30:00".into(),
            currency: currency.into(),
            amount_cents,
            cny_cents,
            cny_estimated: currency != "CNY" && settled.is_none(),
            is_refund: amount_cents < 0,
            card_last4: "0001".into(),
            tx_type: if amount_cents < 0 { "退货".into() } else { "消费".into() },
            merchant: merchant.into(),
            raw_summary: merchant.into(),
            category: Some("餐饮美食".into()),
            category_locked: true,
            category_source: Some("manual".into()),
            source: source.into(),
            source_folder: None,
            source_uid: None,
            channel: if source == "manual" { Some("微信".into()) } else { None },
            note: note.map(str::to_string),
            settled_cny_cents: settled,
            fx_calibrated: settled.is_some(),
            created_at_ms: 1,
        }
    }

    #[test]
    fn generates_utf8_bom_csv_with_escaping_formula_guard_and_numeric_amounts() {
        let r1 = mk_rec(
            "1",
            "2026-12-10",
            "示例, \"咖啡馆\"\n二楼",
            "CNY",
            -1550,
            -1550,
            None,
            "manual",
            Some("=SUM(A1:A2)"),
        );
        let r2 = mk_rec(
            "2",
            "2026-12-15",
            "+CloudService",
            "USD",
            1000,
            7250,
            Some(7188),
            "cmb_mail",
            Some("@note"),
        );
        let r3 = mk_rec(
            "3",
            "2026-11-20",
            "-DashShop",
            "USD",
            500,
            3625,
            None,
            "cmb_mail",
            None,
        );

        let sample_records = [r1.clone(), r2.clone(), r3.clone()];
        let filtered = filter_records_for_csv(
            &sample_records,
            None,
            Some("2026-12-01"),
            Some("2026-12-31"),
        );
        assert_eq!(filtered.len(), 2);

        let all_refs = vec![&r1, &r2, &r3];
        let csv = build_expenses_csv(&all_refs);
        assert!(csv.starts_with('\u{FEFF}'), "必须以 UTF-8 BOM 开头");
        let body = csv.strip_prefix('\u{FEFF}').unwrap();
        assert!(body.starts_with(CSV_HEADER));
        // 逗号/双引号/换行正确 RFC 4180 转义
        assert!(body.contains("\"示例, \"\"咖啡馆\"\"\n二楼\""));
        // 公式注入防护
        assert!(body.contains("'=SUM(A1:A2)"));
        assert!(body.contains("'+CloudService"));
        assert!(body.contains("'-DashShop"));
        assert!(body.contains("'@note"));
        // 金额列保持纯数值（含负数，无前置单引号），并优先使用已校准人民币 71.88
        assert!(body.contains(",-15.50,-15.50,退款,微信,否,"));
        assert!(body.contains(",10.00,71.88,消费,招行邮件,已校准,"));
        assert!(body.contains(",5.00,36.25,消费,招行邮件,估算,"));
    }
}
