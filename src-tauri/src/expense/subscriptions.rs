//! 周期性隐形订阅自动识别（确定性规则预筛 + 大模型脱敏复核 + 自动平滑降级）。
//!
//! - 规则引擎仅扫描非退款、正额交易，按归一化商户名与币种分组，并做 ±15% 金额聚类；
//! - 复用 `translation.rs` 已配置的大模型进行复核，仅发送脱敏摘要（严禁含卡尾号/邮箱/姓名）；
//! - 模型未配置、超时或返回异常时自动降级为本地规则结果，绝不阻塞主界面；
//! - 重扫时完整保留用户已标记的 `confirmed` 与 `dismissed` 状态。

use super::{parser, ExpenseRecord, ExpenseSnapshot};
use crate::translation::{self, TranslationSettings};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::time::Duration;

const LLM_REVIEW_TIMEOUT: Duration = Duration::from_secs(25);
const VALID_CADENCES: [&str; 5] = ["weekly", "biweekly", "monthly", "quarterly", "yearly"];

const PAYMENT_PREFIXES: [&str; 28] = [
    "财付通-",
    "财付通 ",
    "支付宝-",
    "支付宝 ",
    "微信支付-",
    "微信支付 ",
    "微信-",
    "美团支付-",
    "京东支付-",
    "银联-",
    "云闪付-",
    "委托代扣-",
    "代扣-",
    "自动扣费-",
    "自动续费-",
    "google *",
    "google*",
    "apple *",
    "apple*",
    "alipay*",
    "tenpay*",
    "wechat*",
    "paypal *",
    "paypal*",
    "stripe *",
    "stripe*",
    "sq *",
    "sq*",
];

const SUBSCRIPTION_KEYWORDS: [&str; 35] = [
    "chatgpt",
    "openai",
    "claude",
    "cursor",
    "github",
    "copilot",
    "icloud",
    "apple.com/bill",
    "netflix",
    "spotify",
    "youtube",
    "bilibili",
    "大会员",
    "qq音乐",
    "网易云",
    "百度网盘",
    "wps",
    "office",
    "adobe",
    "notion",
    "figma",
    "jetbrains",
    "1password",
    "dropbox",
    "google one",
    "aws",
    "cloudflare",
    "vercel",
    "阿里云",
    "腾讯云",
    "88vip",
    "爱奇艺",
    "腾讯视频",
    "优酷",
    "会员",
];

const SUBSCRIPTION_HINT_WORDS: [&str; 5] = ["续费", "订阅", "月卡", "季卡", "年卡"];

const REGION_SUFFIXES: [&str; 6] = [" us", " ie", " sg", " hk", " cn", " jp"];

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct ExpenseSubscriptionsDoc {
    pub last_scanned_at_ms: i64,
    pub items: Vec<SubscriptionItem>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct SubscriptionItem {
    pub id: String,
    pub merchant_key: String,
    pub service_name: String,
    pub raw_merchant: String,
    pub cadence: String,
    pub avg_amount_cents: i64,
    pub currency: String,
    pub monthly_cny_cents: i64,
    pub avg_interval_days: u32,
    pub occurrences: usize,
    pub last_charge_date: String,
    pub next_expected_date: String,
    pub status: String,
    pub source: String,
    pub advice: String,
    pub matched_record_ids: Vec<String>,
    #[serde(default)]
    pub matched_dates: Vec<String>,
}

impl Default for SubscriptionItem {
    fn default() -> Self {
        Self {
            id: String::new(),
            merchant_key: String::new(),
            service_name: String::new(),
            raw_merchant: String::new(),
            cadence: "monthly".into(),
            avg_amount_cents: 0,
            currency: "CNY".into(),
            monthly_cny_cents: 0,
            avg_interval_days: 30,
            occurrences: 0,
            last_charge_date: String::new(),
            next_expected_date: String::new(),
            status: "candidate".into(),
            source: "heuristic".into(),
            advice: String::new(),
            matched_record_ids: Vec::new(),
            matched_dates: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpenseSubscriptionScanResult {
    pub snapshot: ExpenseSnapshot,
    pub detected_count: usize,
    pub active_count: usize,
    pub used_ai: bool,
    pub fallback_note: Option<String>,
}

/// 校验订阅状态枚举是否合法。
pub(crate) fn validate_status(raw: &str) -> Result<&'static str, String> {
    let clean = raw.trim().to_ascii_lowercase();
    match clean.as_str() {
        "candidate" => Ok("candidate"),
        "confirmed" => Ok("confirmed"),
        "dismissed" => Ok("dismissed"),
        _ => Err("无效的订阅状态".into()),
    }
}

fn validate_cadence(raw: &str) -> Option<&'static str> {
    let clean = raw.trim().to_ascii_lowercase();
    VALID_CADENCES.iter().copied().find(|&c| c == clean)
}

/// 剥离商户名中的支付通道前缀、订单尾号与地区码，返回小写归一化分组键。
pub(crate) fn normalize_merchant_key(merchant: &str) -> String {
    let mut s = parser::normalize_spaces(merchant).to_ascii_lowercase();
    // 循环剥离常见支付渠道前缀（兼容带/不带空格变体，如 GOOGLE* 与 GOOGLE *）
    loop {
        let mut stripped = false;
        for extra in ["pp*", "msbill*", "amzn*", "appstore*"] {
            if let Some(rest) = s.strip_prefix(extra) {
                s = rest.trim().to_string();
                stripped = true;
                break;
            }
        }
        if stripped {
            continue;
        }
        for prefix in PAYMENT_PREFIXES {
            if let Some(rest) = s.strip_prefix(prefix) {
                s = rest.trim().to_string();
                stripped = true;
                break;
            }
        }
        if !stripped {
            break;
        }
    }

    // Apple 账单统一归并，避免后缀差异拆分
    if s.contains("apple.com/bill") {
        return "apple.com/bill".into();
    }

    // 剥离尾部 `#123456` 之类订单号
    if let Some(hash_idx) = s.rfind('#') {
        let tail = s[hash_idx + 1..].trim();
        if !tail.is_empty() && tail.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            s = s[..hash_idx].trim().to_string();
        }
    }

    // 剥离尾部纯数字编号（至少 4 位）
    let parts: Vec<&str> = s.split_whitespace().collect();
    let mut end = parts.len();
    while end > 1 {
        let last = parts[end - 1];
        if last.len() >= 4 && last.bytes().all(|b| b.is_ascii_digit()) {
            end -= 1;
        } else {
            break;
        }
    }
    s = parts[..end].join(" ");

    // 剥离常见国家/地区尾部标识
    for suffix in REGION_SUFFIXES {
        if let Some(base) = s.strip_suffix(suffix) {
            if !base.trim().is_empty() {
                s = base.trim().to_string();
                break;
            }
        }
    }

    s
}

fn is_keyword_subscription(merchant_key: &str, raw_merchant: &str) -> bool {
    let lower_raw = raw_merchant.to_ascii_lowercase();
    SUBSCRIPTION_KEYWORDS
        .iter()
        .any(|kw| merchant_key.contains(kw) || lower_raw.contains(kw))
        || SUBSCRIPTION_HINT_WORDS
            .iter()
            .any(|kw| merchant_key.contains(kw) || raw_merchant.contains(kw))
}

fn make_subscription_id(merchant_key: &str, currency: &str, bucket_tag: Option<i64>) -> String {
    let payload = match bucket_tag {
        Some(tag) => format!("{merchant_key}|{}|tier-{tag}", currency.to_ascii_uppercase()),
        None => format!("{merchant_key}|{}", currency.to_ascii_uppercase()),
    };
    let digest = Sha256::digest(payload.as_bytes());
    let mut hex = String::with_capacity(16);
    hex.push_str("sub-");
    for byte in &digest[..6] {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

fn cadence_for_diff(diff_days: i64, relaxed: bool) -> Option<&'static str> {
    if relaxed {
        if (5..=10).contains(&diff_days) {
            Some("weekly")
        } else if (12..=17).contains(&diff_days) {
            Some("biweekly")
        } else if (18..=45).contains(&diff_days) {
            Some("monthly")
        } else if (78..=110).contains(&diff_days) {
            // 收紧季度窗口，避免因跳月产生的 52..=72 天双月间隔被误判为季度订阅。
            Some("quarterly")
        } else if (320..=400).contains(&diff_days) {
            Some("yearly")
        } else {
            None
        }
    } else if (6..=8).contains(&diff_days) {
        Some("weekly")
    } else if (13..=15).contains(&diff_days) {
        Some("biweekly")
    } else if (25..=35).contains(&diff_days) {
        Some("monthly")
    } else if (82..=100).contains(&diff_days) {
        Some("quarterly")
    } else if (350..=380).contains(&diff_days) {
        Some("yearly")
    } else {
        None
    }
}

fn cadence_unit_label(cadence: &str) -> &'static str {
    match cadence {
        "weekly" => "周",
        "biweekly" => "双周",
        "monthly" => "个月",
        "quarterly" => "季度",
        "yearly" => "年",
        _ => "期",
    }
}

fn monthly_equiv_cents(avg_cny_cents: i64, cadence: &str) -> i64 {
    let val = avg_cny_cents as f64;
    let monthly = match cadence {
        "weekly" => val * 52.0 / 12.0,
        "biweekly" => val * 26.0 / 12.0,
        "monthly" => val,
        "quarterly" => val / 3.0,
        "yearly" => val / 12.0,
        _ => val,
    };
    monthly.round() as i64
}

fn compute_next_expected_date(last_date: &str, cadence: &str) -> String {
    let stepped = match cadence {
        "weekly" => parser::add_days_ymd(last_date, 7),
        "biweekly" => parser::add_days_ymd(last_date, 14),
        "monthly" => parser::add_months_ymd(last_date, 1),
        "quarterly" => parser::add_months_ymd(last_date, 3),
        "yearly" => parser::add_months_ymd(last_date, 12),
        _ => parser::add_months_ymd(last_date, 1),
    };
    stepped.unwrap_or_else(|| last_date.to_string())
}

fn build_heuristic_advice(occurrences: usize, cadence: &str, is_kw: bool) -> String {
    let unit = cadence_unit_label(cadence);
    if is_kw {
        format!("已扣款 {occurrences} 次（按{unit}），确认是否仍在用")
    } else {
        format!("连续 {occurrences} {unit}规律扣款，建议核对订阅")
    }
}

/// 按原币种金额容差做贪心聚类（避免同商户如 `APPLE.COM/BILL` 不同订阅价位串组）。
fn cluster_by_amount<'a>(items: &[&'a ExpenseRecord], tol_ratio: f64) -> Vec<Vec<&'a ExpenseRecord>> {
    let mut sorted = items.to_vec();
    sorted.sort_by_key(|r| r.amount_cents);
    let mut clusters: Vec<Vec<&'a ExpenseRecord>> = Vec::new();
    for rec in sorted {
        let mut placed = false;
        for cluster in &mut clusters {
            let sum: i128 = cluster.iter().map(|r| r.amount_cents as i128).sum();
            let mean = (sum as f64) / (cluster.len() as f64);
            if mean > 0.0 && ((rec.amount_cents as f64) - mean).abs() <= mean * tol_ratio {
                cluster.push(rec);
                placed = true;
                break;
            }
        }
        if !placed {
            clusters.push(vec![rec]);
        }
    }
    clusters
}

/// 从一组交易中按日期去重并提取有效周期；返回 `(cadence, avg_interval_days, distinct_dates)`。
fn infer_cadence(records: &[&ExpenseRecord], relaxed: bool) -> Option<(&'static str, u32, Vec<String>)> {
    let mut dates: Vec<(i64, String)> = Vec::new();
    let mut seen_days = HashSet::new();
    for r in records {
        if let Some(day) = parser::parse_ymd_to_epoch_days(&r.date) {
            if seen_days.insert(day) {
                dates.push((day, r.date.clone()));
            }
        }
    }
    if dates.len() < 2 {
        return None;
    }
    dates.sort_by_key(|(d, _)| *d);
    let mut diffs = Vec::with_capacity(dates.len() - 1);
    for pair in dates.windows(2) {
        let delta = pair[1].0 - pair[0].0;
        if delta > 0 {
            diffs.push(delta);
        }
    }
    if diffs.is_empty() {
        return None;
    }

    let mut counts: HashMap<&'static str, usize> = HashMap::new();
    for &diff in &diffs {
        if let Some(cad) = cadence_for_diff(diff, relaxed) {
            *counts.entry(cad).or_insert(0) += 1;
        }
    }
    // 缺月折叠：若已有真实基础月付间隔（如 ~28-35 天），则将 52..=72 天双月间隔视为缺月/换档导致的月付间隔。
    let has_base_monthly = counts.get("monthly").copied().unwrap_or(0) > 0;
    if has_base_monthly {
        let skipped_monthly_hits = diffs
            .iter()
            .filter(|&&d| (52..=72).contains(&d))
            .count();
        if skipped_monthly_hits > 0 {
            *counts.entry("monthly").or_insert(0) += skipped_monthly_hits;
        }
    }

    let (&best_cadence, &hit_count) = counts
        .iter()
        .max_by_key(|&(&cad, &cnt)| (cnt, VALID_CADENCES.iter().position(|&v| v == cad).unwrap_or(0)))?;

    // 非单次间隔至少 60% 落入同一周期窗口，单次间隔必须命中
    let ratio = (hit_count as f64) / (diffs.len() as f64);
    if ratio < 0.6 {
        return None;
    }

    let matching_diffs: Vec<i64> = diffs
        .iter()
        .copied()
        .filter(|&d| cadence_for_diff(d, relaxed) == Some(best_cadence))
        .collect();
    let avg_interval = if matching_diffs.is_empty() {
        let fallback_sum: f64 = diffs
            .iter()
            .map(|&d| if best_cadence == "monthly" && (52..=72).contains(&d) { d as f64 / 2.0 } else { d as f64 })
            .sum();
        (fallback_sum / diffs.len() as f64).round() as u32
    } else {
        (matching_diffs.iter().sum::<i64>() as f64 / matching_diffs.len() as f64).round() as u32
    };

    Some((best_cadence, avg_interval.max(1), dates.into_iter().map(|(_, s)| s).collect()))
}

fn evaluate_cluster(
    merchant_key: &str,
    currency: &str,
    cluster: &[&ExpenseRecord],
    is_kw: bool,
    multi_tier: bool,
) -> Option<SubscriptionItem> {
    if cluster.len() < 2 {
        return None;
    }
    let (cadence, avg_interval_days, distinct_dates) = infer_cadence(cluster, is_kw)?;
    let total_orig: i128 = cluster.iter().map(|r| r.amount_cents as i128).sum();
    let avg_amount_cents = (total_orig as f64 / cluster.len() as f64).round() as i64;
    if avg_amount_cents <= 0 {
        return None;
    }
    let total_cny: i128 = cluster.iter().map(|r| r.effective_cny_cents() as i128).sum();
    let avg_cny_cents = (total_cny as f64 / cluster.len() as f64).round() as i64;
    let monthly_cny_cents = monthly_equiv_cents(avg_cny_cents, cadence);

    let last_charge_date = distinct_dates.last()?.clone();
    let next_expected_date = compute_next_expected_date(&last_charge_date, cadence);

    // 选取最新一笔记录的原始商户名作为展示底稿
    let latest_rec = cluster
        .iter()
        .max_by(|a, b| a.date.cmp(&b.date).then_with(|| a.time.cmp(&b.time)))?;
    let bucket_tag = if multi_tier {
        Some((avg_amount_cents / 100).max(1))
    } else {
        None
    };
    let id = make_subscription_id(merchant_key, currency, bucket_tag);
    // 按发生日期与时间从新到旧排列关联记录 ID 与去重后的消费日期列表。
    let mut ordered_cluster = cluster.to_vec();
    ordered_cluster.sort_by(|a, b| {
        b.date
            .cmp(&a.date)
            .then_with(|| b.time.cmp(&a.time))
            .then_with(|| a.id.cmp(&b.id))
    });
    let mut matched_ids: Vec<String> = Vec::with_capacity(ordered_cluster.len());
    let mut seen_ids = HashSet::new();
    let mut matched_dates: Vec<String> = Vec::new();
    let mut seen_dates = HashSet::new();
    for rec in &ordered_cluster {
        if seen_ids.insert(rec.id.clone()) {
            matched_ids.push(rec.id.clone());
        }
        if !rec.date.is_empty() && seen_dates.insert(rec.date.clone()) {
            matched_dates.push(rec.date.clone());
        }
    }

    let display_name = if merchant_key == "apple.com/bill" && multi_tier {
        let amt = format!("{}.{:02}", avg_amount_cents / 100, avg_amount_cents % 100);
        format!("Apple 订阅（{currency} {amt}）")
    } else {
        latest_rec.merchant.clone()
    };

    Some(SubscriptionItem {
        id,
        merchant_key: merchant_key.to_string(),
        service_name: display_name,
        raw_merchant: latest_rec.merchant.clone(),
        cadence: cadence.to_string(),
        avg_amount_cents,
        currency: currency.to_string(),
        monthly_cny_cents,
        avg_interval_days,
        occurrences: distinct_dates.len(),
        last_charge_date,
        next_expected_date,
        status: "candidate".into(),
        source: "heuristic".into(),
        advice: build_heuristic_advice(distinct_dates.len(), cadence, is_kw),
        matched_record_ids: matched_ids,
        matched_dates,
    })
}

/// 确定性规则引擎扫描全部消费记录，揪出候选周期性订阅。
pub(crate) fn detect_heuristic_subscriptions(records: &[ExpenseRecord]) -> Vec<SubscriptionItem> {
    let mut groups: HashMap<(String, String), Vec<&ExpenseRecord>> = HashMap::new();
    for rec in records {
        // 严格过滤退款与非正额交易
        if rec.is_refund || rec.amount_cents <= 0 || rec.effective_cny_cents() <= 0 {
            continue;
        }
        let m_key = normalize_merchant_key(&rec.merchant);
        if m_key.is_empty() {
            continue;
        }
        let currency = rec.currency.trim().to_ascii_uppercase();
        groups.entry((m_key, currency)).or_default().push(rec);
    }

    let mut results = Vec::new();
    for ((merchant_key, currency), items) in groups {
        if items.len() < 2 {
            continue;
        }
        let is_kw = items
            .iter()
            .any(|r| is_keyword_subscription(&merchant_key, &r.merchant));
        let tol = if is_kw { 0.20 } else { 0.15 };
        let clusters = cluster_by_amount(&items, tol);
        let multi_tier = clusters.len() > 1;

        let mut group_hits = Vec::new();
        for cluster in &clusters {
            if let Some(sub) = evaluate_cluster(&merchant_key, &currency, cluster, is_kw, multi_tier) {
                group_hits.push(sub);
            }
        }

        // 若是明确订阅关键词且存在最多 2 个固定价位梯度导致单个簇被拆散，尝试合并评估
        if group_hits.is_empty() && is_kw && clusters.len() <= 2 {
            if let Some(sub) = evaluate_cluster(&merchant_key, &currency, &items, true, false) {
                group_hits.push(sub);
            }
        }

        results.extend(group_hits);
    }

    sort_subscriptions(&mut results);
    results
}

fn sort_subscriptions(items: &mut [SubscriptionItem]) {
    let status_rank = |s: &str| match s {
        "confirmed" => 0u8,
        "candidate" => 1u8,
        "dismissed" => 2u8,
        _ => 3u8,
    };
    items.sort_by(|a, b| {
        status_rank(&a.status)
            .cmp(&status_rank(&b.status))
            .then_with(|| b.monthly_cny_cents.cmp(&a.monthly_cny_cents))
            .then_with(|| a.service_name.cmp(&b.service_name))
    });
}

fn infer_single_charge_cny_cents(item: &SubscriptionItem) -> i64 {
    let val = item.monthly_cny_cents as f64;
    let charge = match item.cadence.as_str() {
        "weekly" => val * 12.0 / 52.0,
        "biweekly" => val * 12.0 / 26.0,
        "monthly" => val,
        "quarterly" => val * 3.0,
        "yearly" => val * 12.0,
        _ => val,
    };
    charge.round() as i64
}

/// 构造发给大模型的脱敏复核消息（严禁含卡尾号、邮箱、姓名等隐私字段）。
fn build_llm_review_messages(candidates: &[SubscriptionItem]) -> Vec<Value> {
    let summary: Vec<Value> = candidates
        .iter()
        .map(|s| {
            let avg_yuan = format!("{:.2}", s.avg_amount_cents as f64 / 100.0);
            let avg_cny_yuan = format!("{:.2}", infer_single_charge_cny_cents(s) as f64 / 100.0);
            let monthly_cny_yuan = format!("{:.2}", s.monthly_cny_cents as f64 / 100.0);
            json!({
                "id": s.id,
                "merchant": s.raw_merchant,
                "occurrences": s.occurrences,
                "chargeDates": s.matched_dates,
                "avgAmountYuan": avg_yuan,
                "avgCnyYuan": avg_cny_yuan,
                "currency": s.currency,
                "monthlyCnyYuan": monthly_cny_yuan,
                "avgIntervalDays": s.avg_interval_days,
                "lastDate": s.last_charge_date,
                "detectedCadence": s.cadence,
            })
        })
        .collect();
    let payload = serde_json::to_string(&summary).unwrap_or_else(|_| "[]".into());
    let sys_prompt = "你是个人财务订阅审计助手。下面是一组经过本地规则预筛的脱敏重复扣款候选摘要。\
        请逐项复核是否为真实的定期订阅/连续包月/年费服务（排除高频外卖/打车/超市等非固定订阅）。\
        周期判定要求：1) 间隔 52–72 天通常是中间缺月/换档导致的月付而非季付；2) 常见 $19.99–$20 档 AI/SaaS（如 ChatGPT Plus、Claude Pro、Cursor）通常为 monthly 按月扣费；\
        3) monthlyCnyCents 必须与单次平均人民币金额 avgCnyYuan 按最终 cadence 折算严格保持数学一致（monthly 等于单次金额，quarterly 除以 3，yearly 除以 12）。\
        严格只输出 JSON 对象，不要包含解释或 Markdown 围栏，格式为：\
        {\"items\":[{\"id\":\"...\",\"serviceName\":\"标准化中文服务名\",\"cadence\":\"monthly\",\"monthlyCnyCents\":9800,\"isSubscription\":true,\"advice\":\"连续4个月扣款，确认是否仍在用\"}]}。\
        cadence 仅允许 weekly / biweekly / monthly / quarterly / yearly；monthlyCnyCents 为正整数（分）；advice 不超过 24 个汉字。";
    vec![
        json!({ "role": "system", "content": sys_prompt }),
        json!({ "role": "user", "content": payload }),
    ]
}

fn strip_code_fences(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = if let Some(nl) = rest.find('\n') {
            &rest[nl + 1..]
        } else {
            rest
        };
        if let Some(end) = after_lang.rfind("```") {
            return after_lang[..end].trim();
        }
        return after_lang.trim();
    }
    trimmed
}

fn extract_json_slice(text: &str) -> &str {
    let obj_start = text.find('{');
    let arr_start = text.find('[');
    match (obj_start, arr_start) {
        (Some(os), Some(as_)) if os < as_ => text
            .rfind('}')
            .filter(|&end| end >= os)
            .map(|end| &text[os..=end])
            .unwrap_or(text),
        (_, Some(as_)) => text
            .rfind(']')
            .filter(|&end| end >= as_)
            .map(|end| &text[as_..=end])
            .unwrap_or(text),
        (Some(os), None) => text
            .rfind('}')
            .filter(|&end| end >= os)
            .map(|end| &text[os..=end])
            .unwrap_or(text),
        (None, None) => text,
    }
}

#[derive(Debug, Clone)]
struct LlmReviewPatch {
    service_name: Option<String>,
    cadence: Option<&'static str>,
    monthly_cny_cents: Option<i64>,
    is_subscription: bool,
    advice: Option<String>,
}

fn parse_llm_review_json(raw: &str) -> Result<HashMap<String, LlmReviewPatch>, String> {
    let unfenced = strip_code_fences(raw);
    let candidate = extract_json_slice(unfenced);
    let value: Value = serde_json::from_str(candidate)
        .map_err(|_| "模型返回的订阅复核结果不是有效 JSON".to_string())?;
    let arr = match value {
        Value::Array(items) => items,
        Value::Object(mut map) => match map.remove("items") {
            Some(Value::Array(items)) => items,
            _ => return Err("模型返回的订阅复核格式不受支持".into()),
        },
        _ => return Err("模型返回的订阅复核格式不受支持".into()),
    };

    let mut out = HashMap::new();
    for item in arr {
        let Some(id) = item.get("id").and_then(Value::as_str).map(str::trim) else {
            continue;
        };
        if id.is_empty() {
            continue;
        }
        let is_subscription = item
            .get("isSubscription")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let service_name = item
            .get("serviceName")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(48).collect::<String>());
        let cadence = item
            .get("cadence")
            .and_then(Value::as_str)
            .and_then(validate_cadence);
        let monthly_cny_cents = item
            .get("monthlyCnyCents")
            .and_then(Value::as_i64)
            .filter(|&v| v > 0 && v <= 100_000_000);
        let advice = item
            .get("advice")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(48).collect::<String>());

        out.insert(
            id.to_string(),
            LlmReviewPatch {
                service_name,
                cadence,
                monthly_cny_cents,
                is_subscription,
                advice,
            },
        );
    }

    if out.is_empty() {
        return Err("模型未返回任何有效的订阅复核条目".into());
    }
    Ok(out)
}

fn apply_llm_review_patches(
    candidates: Vec<SubscriptionItem>,
    patches: &HashMap<String, LlmReviewPatch>,
) -> Vec<SubscriptionItem> {
    let mut kept = Vec::new();
    for mut item in candidates {
        let base_charge_cny = infer_single_charge_cny_cents(&item);
        let strong_monthly =
            item.cadence == "monthly" && item.occurrences >= 3 && (22..=38).contains(&item.avg_interval_days);
        if let Some(patch) = patches.get(&item.id) {
            if !patch.is_subscription {
                continue;
            }
            if let Some(name) = &patch.service_name {
                item.service_name = name.clone();
            }
            if let Some(cad) = patch.cadence {
                // 本地已有多次稳定月付实证时，禁止大模型误改回季度。
                if !(strong_monthly && cad == "quarterly") {
                    item.cadence = cad.to_string();
                    item.next_expected_date = compute_next_expected_date(&item.last_charge_date, cad);
                }
            }
            let expected_monthly = monthly_equiv_cents(base_charge_cny, &item.cadence);
            if let Some(cents) = patch.monthly_cny_cents {
                let deviation = if expected_monthly > 0 {
                    ((cents - expected_monthly).abs() as f64) / (expected_monthly as f64)
                } else {
                    0.0
                };
                item.monthly_cny_cents = if expected_monthly > 0 && deviation > 0.25 {
                    expected_monthly
                } else {
                    cents
                };
            } else if expected_monthly > 0 {
                item.monthly_cny_cents = expected_monthly;
            }
            if let Some(adv) = &patch.advice {
                item.advice = adv.clone();
            }
            item.source = "ai".into();
        }
        kept.push(item);
    }
    sort_subscriptions(&mut kept);
    kept
}

/// 尝试使用已配置大模型复核候选订阅；未配置/失败/超时时自动平滑降级返回规则引擎结果。
pub(crate) async fn review_subscriptions_with_llm(
    settings: &TranslationSettings,
    candidates: Vec<SubscriptionItem>,
) -> (Vec<SubscriptionItem>, bool, Option<String>) {
    if candidates.is_empty() {
        return (candidates, false, None);
    }
    if !translation::is_llm_ready(settings) {
        return (candidates, false, Some("未配置大模型，已使用本地规则识别".into()));
    }
    let messages = build_llm_review_messages(&candidates);
    let call_res = tokio::time::timeout(
        LLM_REVIEW_TIMEOUT,
        translation::complete_messages(settings, messages, "订阅复核结果"),
    )
    .await;

    match call_res {
        Ok(Ok(text)) => match parse_llm_review_json(&text) {
            Ok(patches) => {
                let refined = apply_llm_review_patches(candidates, &patches);
                (refined, true, None)
            }
            Err(_) => (candidates, false, Some("模型响应解析失败，已回退本地规则".into())),
        },
        Ok(Err(_)) => (candidates, false, Some("模型不可用，已回退本地规则".into())),
        Err(_) => (candidates, false, Some("模型复核超时，已回退本地规则".into())),
    }
}

/// 将新扫描结果与历史订阅文档合并：保留用户的 `confirmed` / `dismissed` 标记防止重扫复活。
pub(crate) fn merge_subscription_scan(
    existing: &[SubscriptionItem],
    scanned: Vec<SubscriptionItem>,
) -> Vec<SubscriptionItem> {
    let mut prev_by_id: HashMap<String, &SubscriptionItem> = HashMap::new();
    let mut prev_by_key: HashMap<String, &SubscriptionItem> = HashMap::new();
    for item in existing {
        prev_by_id.insert(item.id.clone(), item);
        prev_by_key.insert(item.merchant_key.clone(), item);
    }

    let mut seen_ids = HashSet::new();
    let mut merged = Vec::new();
    for mut item in scanned {
        let matched_prev = prev_by_id
            .get(&item.id)
            .copied()
            .or_else(|| prev_by_key.get(&item.merchant_key).copied());
        if let Some(prev) = matched_prev {
            if prev.status == "confirmed" || prev.status == "dismissed" {
                item.status = prev.status.clone();
            }
        }
        seen_ids.insert(item.id.clone());
        merged.push(item);
    }

    // 保留用户曾明确 confirmed 或 dismissed 但本次未出现/被 AI 筛掉的条目，防止丢标记或下次复活
    for prev in existing {
        if (prev.status == "confirmed" || prev.status == "dismissed") && !seen_ids.contains(&prev.id)
        {
            merged.push(prev.clone());
        }
    }

    sort_subscriptions(&mut merged);
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_rec(id: &str, date: &str, merchant: &str, currency: &str, cents: i64, cny_cents: i64) -> ExpenseRecord {
        ExpenseRecord {
            id: id.into(),
            date: date.into(),
            time: "10:00:00".into(),
            currency: currency.into(),
            amount_cents: cents,
            cny_cents,
            cny_estimated: currency != "CNY",
            is_refund: cents < 0,
            card_last4: "0001".into(),
            tx_type: if cents < 0 { "退货".into() } else { "消费".into() },
            merchant: merchant.into(),
            raw_summary: merchant.into(),
            category: Some("数码软件".into()),
            category_locked: false,
            category_source: Some("ai".into()),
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
    fn detects_monthly_yearly_weekly_fx_variance_and_filters_refund_and_single() {
        let records = vec![
            // 月付（带支付前缀 + 外币汇率 ±15% 波动）
            mk_rec("r1", "2026-09-10", "财付通-ExampleCloud Pro US", "USD", 2000, 14000),
            mk_rec("r2", "2026-10-10", "ExampleCloud Pro", "USD", 2050, 14800),
            mk_rec("r3", "2026-11-10", "STRIPE*ExampleCloud Pro #1024", "USD", 1980, 14300),
            // 年付
            mk_rec("y1", "2025-12-01", "示例域名年费", "CNY", 12000, 12000),
            mk_rec("y2", "2026-12-03", "支付宝-示例域名年费", "CNY", 12000, 12000),
            // 周付
            mk_rec("w1", "2026-11-01", "示例周刊", "CNY", 1000, 1000),
            mk_rec("w2", "2026-11-08", "示例周刊", "CNY", 1000, 1000),
            mk_rec("w3", "2026-11-15", "示例周刊", "CNY", 1000, 1000),
            // 单次消费（应过滤）
            mk_rec("s1", "2026-12-01", "随机商店", "CNY", 9900, 9900),
            // 退款（应过滤）
            mk_rec("f1", "2026-10-11", "ExampleCloud Pro", "USD", -2000, -14000),
            mk_rec("f2", "2026-11-11", "ExampleCloud Pro", "USD", -2000, -14000),
        ];

        let detected = detect_heuristic_subscriptions(&records);
        assert_eq!(detected.len(), 3, "应识别月付/年付/周付 3 项，实际：{detected:?}");

        let cloud = detected.iter().find(|s| s.merchant_key.contains("examplecloud")).unwrap();
        assert_eq!(cloud.cadence, "monthly");
        assert_eq!(cloud.occurrences, 3);
        assert_eq!(cloud.next_expected_date, "2026-12-10");
        assert_eq!(cloud.source, "heuristic");

        let domain = detected.iter().find(|s| s.merchant_key.contains("示例域名年费")).unwrap();
        assert_eq!(domain.cadence, "yearly");
        assert_eq!(domain.monthly_cny_cents, 1000);
        assert_eq!(domain.next_expected_date, "2027-12-03");

        let weekly = detected.iter().find(|s| s.merchant_key.contains("示例周刊")).unwrap();
        assert_eq!(weekly.cadence, "weekly");
        assert_eq!(weekly.next_expected_date, "2026-11-22");
    }

    #[test]
    fn splits_apple_bill_multi_price_tiers() {
        let records = vec![
            mk_rec("a1", "2026-09-05", "APPLE.COM/BILL US", "USD", 299, 2170),
            mk_rec("a2", "2026-10-05", "APPLE.COM/BILL IE", "USD", 299, 2170),
            mk_rec("b1", "2026-09-18", "APPLE.COM/BILL US", "USD", 1999, 14500),
            mk_rec("b2", "2026-10-18", "APPLE.COM/BILL US", "USD", 1999, 14500),
        ];
        let detected = detect_heuristic_subscriptions(&records);
        assert_eq!(detected.len(), 2);
        assert_ne!(detected[0].id, detected[1].id);
    }

    #[test]
    fn llm_review_parser_and_dismissed_preservation() {
        let base = detect_heuristic_subscriptions(&[
            mk_rec("r1", "2026-10-01", "ExampleSaaS", "CNY", 3000, 3000),
            mk_rec("r2", "2026-11-01", "ExampleSaaS", "CNY", 3000, 3000),
            mk_rec("r3", "2026-10-02", "普通食堂", "CNY", 2500, 2500),
            mk_rec("r4", "2026-11-02", "普通食堂", "CNY", 2500, 2500),
        ]);
        assert_eq!(base.len(), 2);
        let saas_id = base.iter().find(|s| s.merchant_key.contains("examplesaas")).unwrap().id.clone();
        let food_id = base.iter().find(|s| s.merchant_key.contains("普通食堂")).unwrap().id.clone();

        let fenced = format!(
            "```json\n{{\"items\":[{{\"id\":\"{saas_id}\",\"serviceName\":\"示例云服务\",\"cadence\":\"monthly\",\"monthlyCnyCents\":3000,\"isSubscription\":true,\"advice\":\"连续2个月扣款\"}},{{\"id\":\"{food_id}\",\"isSubscription\":false}}]}}\n```"
        );
        let patches = parse_llm_review_json(&fenced).unwrap();
        let refined = apply_llm_review_patches(base.clone(), &patches);
        assert_eq!(refined.len(), 1);
        assert_eq!(refined[0].service_name, "示例云服务");
        assert_eq!(refined[0].source, "ai");

        // 无效 JSON 报错以便上层优雅降级
        assert!(parse_llm_review_json("invalid response").is_err());

        // 验证重扫保留用户的 dismissed 与 confirmed 状态
        let mut existing = base;
        for item in &mut existing {
            if item.id == saas_id {
                item.status = "confirmed".into();
            } else {
                item.status = "dismissed".into();
            }
        }
        let merged = merge_subscription_scan(&existing, refined);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged.iter().find(|s| s.id == saas_id).unwrap().status, "confirmed");
        assert_eq!(merged.iter().find(|s| s.id == food_id).unwrap().status, "dismissed");
    }

    #[test]
    fn chatgpt_plus_unspaced_prefix_and_skipped_month_stay_monthly() {
        // 复现真实消费记录结构：含无空格 GOOGLE*CHATGPT 变体、换档金额及退款项
        let records = vec![
            mk_rec("exp-a56c6ed4f5cef304", "2026-07-15", "GOOGLE *ChatGPT MOUNTAIN VIEWCA US", "USD", 1999, 14493),
            mk_rec("exp-6345abffb022a85c", "2026-08-13", "GOOGLE*CHATGPT MOUNTAIN VIEWCA US", "USD", 1999, 14493),
            mk_rec("exp-0bfdc449d2ef1f46", "2026-09-09", "GOOGLE *ChatGPT MOUNTAIN VIEWCA US", "USD", 1583, 11477),
            mk_rec("exp-cc2683722b5bf6ee", "2026-09-20", "GOOGLE *ChatGPT MOUNTAIN VIEWCA US", "USD", 1999, 14493),
            mk_rec("exp-42c07bb024ea95a3", "2026-10-18", "GOOGLE *ChatGPT MOUNTAIN VIEWCA US", "USD", 1999, 14493),
            mk_rec("exp-d18bdc608a159fb8", "2026-11-16", "GOOGLE *ChatGPT MOUNTAIN VIEWCA US", "USD", 1089, 7895),
            mk_rec("exp-94902ede68e2da4a", "2026-11-19", "GOOGLE *ChatGPT MOUNTAIN VIEWCA US", "USD", 10000, 72500),
            mk_rec("exp-0c5f156d734fd064", "2026-11-20", "GOOGLE *ChatGPT MOUNTAIN VIEWCA US", "USD", -10000, -72500),
            mk_rec("exp-f358bc7a441441fd", "2026-12-23", "GOOGLE *ChatGPT MOUNTAIN VIEWCA US", "USD", 1999, 14493),
        ];

        let detected = detect_heuristic_subscriptions(&records);
        let gpt = detected
            .iter()
            .find(|s| s.merchant_key.contains("chatgpt") && s.avg_amount_cents == 1999)
            .expect("应精准聚合全部 5 笔 $19.99 ChatGPT Plus 记录");
        assert_eq!(gpt.cadence, "monthly");
        assert_eq!(gpt.occurrences, 5);
        assert_eq!(gpt.avg_amount_cents, 1999);
        assert_eq!(gpt.monthly_cny_cents, 14493);
        assert_eq!(gpt.next_expected_date, "2027-01-23");
        assert_eq!(
            gpt.matched_dates,
            vec!["2026-12-23", "2026-10-18", "2026-09-20", "2026-08-13", "2026-07-15"]
        );

        // AI 若误将稳定月付改回季度并除以 3，后处理必须拦截回正
        let bad_patch = HashMap::from([(
            gpt.id.clone(),
            LlmReviewPatch {
                service_name: Some("ChatGPT Plus".into()),
                cadence: Some("quarterly"),
                monthly_cny_cents: Some(4831),
                is_subscription: true,
                advice: Some("确认是否续费".into()),
            },
        )]);
        let refined = apply_llm_review_patches(vec![gpt.clone()], &bad_patch);
        assert_eq!(refined[0].cadence, "monthly");
        assert_eq!(refined[0].monthly_cny_cents, 14493);

        // 真实 ~90 天季度订阅依然精准判为 quarterly
        let quarterly = detect_heuristic_subscriptions(&[
            mk_rec("q1", "2026-03-01", "QuarterCloud Pro", "CNY", 9000, 9000),
            mk_rec("q2", "2026-06-01", "QuarterCloud Pro", "CNY", 9000, 9000),
            mk_rec("q3", "2026-09-01", "QuarterCloud Pro", "CNY", 9000, 9000),
        ]);
        assert_eq!(quarterly.len(), 1);
        assert_eq!(quarterly[0].cadence, "quarterly");
        assert_eq!(quarterly[0].monthly_cny_cents, 3000);
    }
}
