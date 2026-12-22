//! 纯 Orca 无头多账号查询与切换模块：
//! - 仅通过官方 `orca` CLI 无头子命令查询账号列表与执行账号切换，严禁读取凭据/Token 文件、严禁读取第三方插件数据、严禁发起任何外网请求；
//! - 若 CLI 尚未提供官方 Antigravity 额度百分比，可仅对当前活跃账号只读统计本机 `.gemini/antigravity-cli/brain` 目录近期活跃步数，并诚实标注 `source = "local"`。

// === CORE_START ===

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::atomic::{AtomicU64, Ordering};

pub const ORCA_ACCOUNTS_EVENT: &str = "island-orca-accounts";
pub const MAX_TRACKED_ORCA_ACCOUNTS: usize = 2;

/// 单个 Orca 账号的额度与限流状态快照。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OrcaAccountQuota {
    /// "official" | "local" | "cooldown" | "unknown"
    pub source: String,
    pub five_hour_percent: Option<u8>,
    pub seven_day_percent: Option<u8>,
    pub local_five_hour_steps: u32,
    pub local_seven_day_steps: u32,
    pub reset_at_ms: Option<u64>,
    pub reset_label: String,
    pub rate_limited: bool,
    /// Antigravity 细分额度桶已用百分比（gemini-5h / gemini-weekly / 3p-5h / 3p-weekly）
    #[serde(default)]
    pub gemini_five_hour_percent: Option<u8>,
    #[serde(default)]
    pub gemini_weekly_percent: Option<u8>,
    #[serde(default)]
    pub third_party_five_hour_percent: Option<u8>,
    #[serde(default)]
    pub third_party_weekly_percent: Option<u8>,
    #[serde(default)]
    pub gemini_five_hour_reset_at_ms: Option<u64>,
    #[serde(default)]
    pub gemini_weekly_reset_at_ms: Option<u64>,
    #[serde(default)]
    pub third_party_five_hour_reset_at_ms: Option<u64>,
    #[serde(default)]
    pub third_party_weekly_reset_at_ms: Option<u64>,
    /// 官方 rateLimits 快照更新时间戳（毫秒）
    #[serde(default)]
    pub updated_at_ms: Option<u64>,
    /// Orca 读取状态（ok / fetching / error / cooldown），用于在额度未更新或读取中时给出明确提示
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reading_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reading_error: Option<String>,
    /// Orca 后台仍在读取该账号额度（此时显示的可能是上次缓存值）
    #[serde(default)]
    pub is_fetching: bool,
}

/// 单个 Orca 托管账号条目。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OrcaAccountItem {
    pub id: String,
    pub email: String,
    pub short_label: String,
    pub auth_method: String,
    pub active: bool,
    pub selected: bool,
    pub quota: OrcaAccountQuota,
}

/// 广播给灵动岛与设置窗口的 Orca 多账号状态总快照。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OrcaAccountsSnapshot {
    pub available: bool,
    pub accounts: Vec<OrcaAccountItem>,
    pub active_account_id: Option<String>,
    pub checked_at_ms: u64,
    pub error: Option<String>,
}

/// 合并一次刷新结果与已有缓存：成功时采用新快照；临时失败时保留上次账号与额度，
/// 仅更新检查时间并携带失败原因，避免界面被空列表覆盖或静默显示旧数据。
pub fn merge_refresh_snapshot(
    previous: &OrcaAccountsSnapshot,
    refreshed: OrcaAccountsSnapshot,
) -> OrcaAccountsSnapshot {
    if refreshed.available && refreshed.error.is_none() {
        return refreshed;
    }
    if previous.accounts.is_empty() {
        return refreshed;
    }
    let mut merged = previous.clone();
    merged.available = true;
    merged.checked_at_ms = refreshed.checked_at_ms;
    merged.error = Some(
        refreshed
            .error
            .filter(|msg| !msg.trim().is_empty())
            .unwrap_or_else(|| "刷新 Orca 账号失败".to_string()),
    );
    merged
}

/// 将邮箱缩写为适合胶囊展示的短标签（保留前缀特征与区分尾码）。
pub fn abbreviate_account_email(email: &str) -> String {
    let trimmed = email.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let local = trimmed.split('@').next().unwrap_or(trimmed).trim();
    let base = if local.is_empty() { trimmed } else { local };
    let count = base.chars().count();
    if count <= 8 {
        return base.to_string();
    }
    let head: String = base.chars().take(5).collect();
    let tail: String = base.chars().skip(count - 2).collect();
    format!("{head}…{tail}")
}

/// 将重置时间戳格式化为简洁的中文倒计时文案。
pub fn format_reset_countdown(reset_at_ms: u64, now_ms: u64) -> String {
    if reset_at_ms <= now_ms {
        return "即将重置".to_string();
    }
    let diff_secs = (reset_at_ms - now_ms) / 1000;
    if diff_secs < 60 {
        return "1m 内重置".to_string();
    }
    let total_mins = diff_secs.div_ceil(60);
    let days = total_mins / (24 * 60);
    let rem_hours = (total_mins % (24 * 60)) / 60;
    let mins = total_mins % 60;
    if days > 0 {
        if rem_hours > 0 {
            format!("{days}d {rem_hours}h 后重置")
        } else {
            format!("{days}d 后重置")
        }
    } else if rem_hours > 0 {
        if mins > 0 {
            format!("{rem_hours}h {mins}m 后重置")
        } else {
            format!("{rem_hours}h 后重置")
        }
    } else {
        format!("{mins}m 后重置")
    }
}

/// 从文本末尾连续解析 `<数值><单位>` 时长片段（支持 d/h/m/s 及其英文缩写），返回毫秒。
fn parse_duration_tokens_ms(slice: &str) -> Option<u64> {
    let bytes = slice.as_bytes();
    let mut i = 0usize;
    let mut total_secs: u64 = 0;
    let mut matched_any = false;

    while i < bytes.len() {
        while i < bytes.len()
            && (bytes[i].is_ascii_whitespace() || matches!(bytes[i], b',' | b':' | b'(' | b')'))
        {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        if !bytes[i].is_ascii_digit() {
            if matched_any {
                break;
            }
            // 允许在正式数字前跳过少量非数字单词（例如 "approx."）
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            continue;
        }
        let num_start = i;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        let Ok(num) = slice[num_start..i].parse::<u64>() else {
            break;
        };
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let unit_start = i;
        while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
            i += 1;
        }
        let unit = &slice[unit_start..i];
        let mult = match unit {
            "d" | "day" | "days" => 86_400,
            "h" | "hr" | "hrs" | "hour" | "hours" => 3_600,
            "m" | "min" | "mins" | "minute" | "minutes" => 60,
            "s" | "sec" | "secs" | "second" | "seconds" => 1,
            _ => {
                if matched_any {
                    break;
                }
                continue;
            }
        };
        total_secs = total_secs.saturating_add(num.saturating_mul(mult));
        matched_any = true;
    }

    if matched_any && total_secs > 0 {
        Some(total_secs.saturating_mul(1000))
    } else {
        None
    }
}

/// 识别 `usageLimitReached`、`Resets in 2h 15m`、`Resets in 45m`、`rate limit` 等限流冷却文本。
pub fn parse_cooldown_reset_hint(text: &str, now_ms: u64) -> Option<(u64, String)> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    for anchor in [
        "resets in",
        "reset in",
        "try again in",
        "retry in",
        "available in",
    ] {
        if let Some(pos) = lower.find(anchor) {
            let after = &lower[pos + anchor.len()..];
            if let Some(dur_ms) = parse_duration_tokens_ms(after) {
                let reset_at_ms = now_ms.saturating_add(dur_ms);
                return Some((reset_at_ms, format_reset_countdown(reset_at_ms, now_ms)));
            }
        }
    }

    let has_limit_keyword = lower.contains("usagelimitreached")
        || lower.contains("usage_limit_reached")
        || lower.contains("usage limit")
        || lower.contains("rate limit")
        || lower.contains("ratelimit")
        || lower.contains("rate_limit")
        || lower.contains("cooldown")
        || lower.contains("too many requests");

    if !has_limit_keyword {
        return None;
    }

    if let Some(dur_ms) = parse_duration_tokens_ms(&lower) {
        let reset_at_ms = now_ms.saturating_add(dur_ms);
        return Some((reset_at_ms, format_reset_countdown(reset_at_ms, now_ms)));
    }
    Some((now_ms, "限流冷却中".to_string()))
}

/// 将步数按参考上限映射为诚实的本地估算活跃度百分比（无活动返回 `None`）。
pub fn estimate_local_activity_percent(steps: u32, cap: u32) -> Option<u8> {
    if steps == 0 || cap == 0 {
        return None;
    }
    let pct = ((steps as f64 / cap as f64) * 100.0)
        .round()
        .clamp(1.0, 100.0) as u8;
    Some(pct)
}

fn parse_percent_value(val: &Value) -> Option<u8> {
    if let Some(n) = val.as_f64() {
        if n.is_finite() {
            return Some(n.round().clamp(0.0, 100.0) as u8);
        }
    }
    let obj = val.as_object()?;
    for key in ["usedPercent", "used_percent", "percent", "percentage", "utilization"] {
        if let Some(n) = obj.get(key).and_then(Value::as_f64) {
            if n.is_finite() {
                return Some(n.round().clamp(0.0, 100.0) as u8);
            }
        }
    }
    for key in ["remainingPercent", "remaining_percent"] {
        if let Some(rem) = obj.get(key).and_then(Value::as_f64) {
            if rem.is_finite() {
                return Some((100.0 - rem).round().clamp(0.0, 100.0) as u8);
            }
        }
    }
    None
}

fn parse_reset_field(val: &Value, now_ms: u64) -> Option<(u64, String)> {
    if let Some(raw_num) = val.as_u64() {
        // 兼容秒级与毫秒级 Unix 时间戳
        let ms = if raw_num > 0 && raw_num < 10_000_000_000 {
            raw_num.saturating_mul(1000)
        } else {
            raw_num
        };
        if ms > 0 {
            return Some((ms, format_reset_countdown(ms, now_ms)));
        }
    }
    if let Some(text) = val.as_str() {
        return parse_cooldown_reset_hint(text, now_ms);
    }
    None
}

fn extract_window_info(
    entry: &Value,
    window_keys: &[&str],
    flat_percent_keys: &[&str],
    now_ms: u64,
) -> (Option<u8>, Option<(u64, String)>) {
    let mut percent = None;
    let mut reset_hint = None;

    for key in window_keys {
        if let Some(node) = entry.get(*key) {
            if node.is_null() {
                continue;
            }
            if percent.is_none() {
                percent = parse_percent_value(node);
            }
            if let Some(obj) = node.as_object() {
                for rkey in ["resetAtMs", "resetsAtMs", "reset_at_ms", "resetAt", "resetsAt", "reset_at"] {
                    if reset_hint.is_none() {
                        if let Some(v) = obj.get(rkey) {
                            reset_hint = parse_reset_field(v, now_ms);
                        }
                    }
                }
                for after_key in ["resetAfterMs", "reset_after_ms"] {
                    if reset_hint.is_none() {
                        if let Some(after_ms) = obj.get(after_key).and_then(Value::as_u64) {
                            let ts = now_ms.saturating_add(after_ms);
                            reset_hint = Some((ts, format_reset_countdown(ts, now_ms)));
                        }
                    }
                }
                for tkey in ["resetText", "reset_text", "error", "message"] {
                    if reset_hint.is_none() {
                        if let Some(s) = obj.get(tkey).and_then(Value::as_str) {
                            reset_hint = parse_cooldown_reset_hint(s, now_ms);
                        }
                    }
                }
            }
        }
    }

    if percent.is_none() {
        for key in flat_percent_keys {
            if let Some(v) = entry.get(*key) {
                if let Some(p) = parse_percent_value(v) {
                    percent = Some(p);
                    break;
                }
            }
        }
    }

    (percent, reset_hint)
}

fn match_rate_limit_entry<'a>(
    entries: &'a [Value],
    account_id: &str,
    email: &str,
) -> Option<&'a Value> {
    entries.iter().find(|item| {
        let by_account_id = item
            .get("accountId")
            .and_then(Value::as_str)
            .is_some_and(|s| s == account_id);
        let by_id = item
            .get("id")
            .and_then(Value::as_str)
            .is_some_and(|s| s == account_id);
        let by_email = !email.is_empty()
            && item
                .get("email")
                .and_then(Value::as_str)
                .is_some_and(|s| s.eq_ignore_ascii_case(email));
        by_account_id || by_id || by_email
    })
}

fn extract_bucket_quota(buckets: &[Value], bucket_id: &str, now_ms: u64) -> (Option<u8>, Option<u64>) {
    let Some(bucket) = buckets.iter().find(|entry| {
        entry
            .get("id")
            .and_then(Value::as_str)
            .is_some_and(|s| s.eq_ignore_ascii_case(bucket_id))
    }) else {
        return (None, None);
    };
    let used = bucket
        .get("usedPercent")
        .or_else(|| bucket.get("used_percent"))
        .and_then(parse_percent_value);
    let reset_at = bucket
        .get("resetsAt")
        .or_else(|| bucket.get("resetAt"))
        .and_then(|v| parse_reset_field(v, now_ms))
        .map(|(ts, _)| ts);
    (used, reset_at)
}

fn truncate_reading_error(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= 160 {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(160).collect();
    out.push('…');
    out
}

fn build_quota_from_rate_limit(entry: Option<&Value>, now_ms: u64) -> OrcaAccountQuota {
    let Some(raw_item) = entry else {
        return OrcaAccountQuota {
            source: "local".to_string(),
            reset_label: "本地统计".to_string(),
            ..OrcaAccountQuota::default()
        };
    };

    // 真实 `orca account list --json` 的 `antigravityAccounts[]` 将 `session`/`weekly`/`buckets`/`updatedAt`/`status`/`error`
    // 嵌套在子对象 `rateLimits` 内，同时也兼容顶层扁平结构（单测或旧版 CLI 输出）。
    let item = raw_item
        .get("rateLimits")
        .filter(|v| v.is_object())
        .unwrap_or(raw_item);

    let buckets = item
        .get("buckets")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let (gemini_five_hour_percent, gemini_five_hour_reset_at_ms) =
        extract_bucket_quota(buckets, "gemini-5h", now_ms);
    let (gemini_weekly_percent, gemini_weekly_reset_at_ms) =
        extract_bucket_quota(buckets, "gemini-weekly", now_ms);
    let (third_party_five_hour_percent, third_party_five_hour_reset_at_ms) =
        extract_bucket_quota(buckets, "3p-5h", now_ms);
    let (third_party_weekly_percent, third_party_weekly_reset_at_ms) =
        extract_bucket_quota(buckets, "3p-weekly", now_ms);
    let updated_at_ms = item
        .get("updatedAt")
        .or_else(|| item.get("updated_at"))
        .or_else(|| raw_item.get("updatedAt"))
        .and_then(Value::as_u64)
        .filter(|&ts| ts > 0);

    let (raw_five_hour, five_reset) = extract_window_info(
        item,
        &["session", "fiveHour", "five_hour"],
        &["fiveHourPercent", "five_hour_percent", "sessionPercent"],
        now_ms,
    );
    let (raw_seven_day, seven_reset) = extract_window_info(
        item,
        &["weekly", "sevenDay", "seven_day"],
        &["sevenDayPercent", "seven_day_percent", "weeklyPercent"],
        now_ms,
    );
    let five_hour_percent = raw_five_hour.or(gemini_five_hour_percent);
    let seven_day_percent = raw_seven_day.or(gemini_weekly_percent);

    let mut top_reset: Option<(u64, String)> = None;
    for candidate in [item, raw_item] {
        for rkey in ["resetAtMs", "resetsAtMs", "reset_at_ms", "resetAt", "resetsAt", "reset_at"] {
            if top_reset.is_none() {
                if let Some(v) = candidate.get(rkey) {
                    top_reset = parse_reset_field(v, now_ms);
                }
            }
        }
        for after_key in ["resetAfterMs", "reset_after_ms"] {
            if top_reset.is_none() {
                if let Some(after_ms) = candidate.get(after_key).and_then(Value::as_u64) {
                    let ts = now_ms.saturating_add(after_ms);
                    top_reset = Some((ts, format_reset_countdown(ts, now_ms)));
                }
            }
        }
    }

    let mut cooldown_hint: Option<(u64, String)> = None;
    for candidate in [item, raw_item] {
        for tkey in ["error", "message", "resetText", "reset_text", "status"] {
            if cooldown_hint.is_none() {
                if let Some(s) = candidate.get(tkey).and_then(Value::as_str) {
                    cooldown_hint = parse_cooldown_reset_hint(s, now_ms);
                }
            }
        }
    }

    let status_lower = item
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    let explicit_limited = item.get("rateLimited").and_then(Value::as_bool) == Some(true)
        || item.get("limitReached").and_then(Value::as_bool) == Some(true)
        || matches!(status_lower.as_str(), "rate_limited" | "ratelimited" | "cooldown" | "limited");

    let raw_is_fetching = item.get("isFetching").and_then(Value::as_bool) == Some(true)
        || raw_item.get("isFetching").and_then(Value::as_bool) == Some(true);
    let mut reading_error_text: Option<String> = None;
    for candidate in [item, raw_item] {
        if reading_error_text.is_some() {
            break;
        }
        for ekey in ["error", "lastError", "fetchError", "errorMessage"] {
            if let Some(text) = candidate.get(ekey).and_then(Value::as_str) {
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    reading_error_text = Some(truncate_reading_error(trimmed));
                    break;
                }
            }
        }
    }
    let status_is_fetching = matches!(
        status_lower.as_str(),
        "fetching" | "loading" | "pending" | "refreshing" | "in_progress"
    );
    let status_is_error = matches!(
        status_lower.as_str(),
        "error" | "failed" | "failure" | "unavailable"
    );
    let is_fetching = raw_is_fetching || status_is_fetching;
    let reading_status = if is_fetching {
        Some("fetching".to_string())
    } else if cooldown_hint.is_some()
        || matches!(status_lower.as_str(), "rate_limited" | "ratelimited" | "cooldown" | "limited")
    {
        Some("cooldown".to_string())
    } else if status_is_error || reading_error_text.is_some() {
        Some("error".to_string())
    } else if status_lower == "ok" {
        Some("ok".to_string())
    } else {
        None
    };
    let reading_error = if reading_status.as_deref() == Some("error") {
        reading_error_text
    } else {
        None
    };

    let rate_limited = explicit_limited
        || cooldown_hint.is_some()
        || five_hour_percent.is_some_and(|p| p >= 100)
        || seven_day_percent.is_some_and(|p| p >= 100);

    let chosen_reset = five_reset.or(seven_reset).or(top_reset).or(cooldown_hint);

    if five_hour_percent.is_some()
        || seven_day_percent.is_some()
        || third_party_five_hour_percent.is_some()
        || third_party_weekly_percent.is_some()
    {
        let (reset_at_ms, reset_label) = match chosen_reset {
            Some((ts, label)) => (if ts > now_ms { Some(ts) } else { None }, label),
            None => (
                None,
                if rate_limited {
                    "已达限流".to_string()
                } else {
                    "官方配额".to_string()
                },
            ),
        };
        return OrcaAccountQuota {
            source: "official".to_string(),
            five_hour_percent,
            seven_day_percent,
            local_five_hour_steps: 0,
            local_seven_day_steps: 0,
            reset_at_ms,
            reset_label,
            rate_limited,
            gemini_five_hour_percent,
            gemini_weekly_percent,
            third_party_five_hour_percent,
            third_party_weekly_percent,
            gemini_five_hour_reset_at_ms,
            gemini_weekly_reset_at_ms,
            third_party_five_hour_reset_at_ms,
            third_party_weekly_reset_at_ms,
            updated_at_ms,
            reading_status,
            reading_error,
            is_fetching,
        };
    }

    if rate_limited {
        let (reset_at_ms, reset_label) = match chosen_reset {
            Some((ts, label)) => (if ts > now_ms { Some(ts) } else { None }, label),
            None => (None, "限流冷却中".to_string()),
        };
        return OrcaAccountQuota {
            source: "cooldown".to_string(),
            reset_at_ms,
            reset_label,
            rate_limited: true,
            updated_at_ms,
            reading_status,
            reading_error,
            is_fetching,
            ..OrcaAccountQuota::default()
        };
    }

    OrcaAccountQuota {
        source: "local".to_string(),
        reset_label: "本地统计".to_string(),
        updated_at_ms,
        reading_status,
        reading_error,
        is_fetching,
        ..OrcaAccountQuota::default()
    }
}

fn rate_limit_entry_identity(entry: &Value) -> Option<(String, String)> {
    let email = entry
        .get("email")
        .and_then(Value::as_str)
        .or_else(|| {
            entry
                .pointer("/rateLimits/usageMetadata/account/email")
                .and_then(Value::as_str)
        })
        .unwrap_or_default()
        .trim()
        .to_string();
    let id = entry
        .get("accountId")
        .or_else(|| entry.get("id"))
        .or_else(|| entry.pointer("/rateLimits/usageMetadata/account/id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            if email.is_empty() {
                None
            } else {
                Some(email.clone())
            }
        })?;
    Some((id, email))
}

/// 解析 `orca account list --json` 的真实标准输出为账号状态快照。
pub fn parse_orca_account_list(bytes: &[u8], now_ms: u64) -> Option<OrcaAccountsSnapshot> {
    let clean = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
    let val: Value = serde_json::from_slice(clean).ok()?;
    if val.get("ok").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let antigravity = val.pointer("/result/antigravity");
    let raw_accounts = antigravity
        .and_then(|a| a.get("accounts"))
        .and_then(Value::as_array);
    let mut active_account_id = antigravity
        .and_then(|a| a.get("activeAccountId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let mut selected_account_id = antigravity
        .and_then(|a| a.get("selectedAccountId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let rate_limits = val
        .pointer("/result/rateLimits/antigravityAccounts")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let active_top_rate_limit = val
        .pointer("/result/rateLimits/antigravity")
        .filter(|v| v.is_object());

    // 兼容 `accounts.antigravityList` 临时失败导致 `result.antigravity` 缺失或为空的情况：
    // 此时仍可从同步返回的 `rateLimits.antigravityAccounts` 渲染账号与额度，而不是整次刷新失败。
    let use_rate_limit_fallback = raw_accounts.map(|list| list.is_empty()).unwrap_or(true)
        && !rate_limits.is_empty();
    if use_rate_limit_fallback {
        let top_meta_id = active_top_rate_limit
            .and_then(|top| top.pointer("/usageMetadata/account/id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let top_meta_email = active_top_rate_limit
            .and_then(|top| top.pointer("/usageMetadata/account/email"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if active_account_id.is_none() {
            active_account_id = top_meta_id.map(str::to_string).or_else(|| {
                rate_limits.iter().find_map(|entry| {
                    if entry.get("active").and_then(Value::as_bool) == Some(true) {
                        rate_limit_entry_identity(entry).map(|(id, _)| id)
                    } else {
                        None
                    }
                })
            });
        }
        if selected_account_id.is_none() {
            selected_account_id = active_account_id.clone().or_else(|| {
                rate_limits.iter().find_map(|entry| {
                    if entry.get("selected").and_then(Value::as_bool) == Some(true) {
                        rate_limit_entry_identity(entry).map(|(id, _)| id)
                    } else {
                        None
                    }
                })
            });
        }
        let mut accounts: Vec<OrcaAccountItem> = Vec::with_capacity(rate_limits.len());
        for entry in rate_limits {
            let Some((id, email)) = rate_limit_entry_identity(entry) else {
                continue;
            };
            if accounts.iter().any(|acc| acc.id == id) {
                continue;
            }
            let short_label = if email.is_empty() {
                abbreviate_account_email(&id)
            } else {
                abbreviate_account_email(&email)
            };
            let auth_method = entry
                .get("authMethod")
                .and_then(Value::as_str)
                .unwrap_or("consumer")
                .trim()
                .to_string();
            let active = active_account_id.as_deref() == Some(id.as_str())
                || entry.get("active").and_then(Value::as_bool) == Some(true)
                || top_meta_id == Some(id.as_str())
                || (!email.is_empty()
                    && top_meta_email.is_some_and(|s| s.eq_ignore_ascii_case(&email)));
            let selected = selected_account_id.as_deref() == Some(id.as_str())
                || entry.get("selected").and_then(Value::as_bool) == Some(true)
                || active;
            let quota = build_quota_from_rate_limit(Some(entry), now_ms);
            accounts.push(OrcaAccountItem {
                id,
                email,
                short_label,
                auth_method,
                active,
                selected,
                quota,
            });
        }
        return Some(OrcaAccountsSnapshot {
            available: true,
            accounts,
            active_account_id,
            checked_at_ms: now_ms,
            error: None,
        });
    }

    let raw_accounts = raw_accounts?;
    let mut accounts = Vec::with_capacity(raw_accounts.len());
    for item in raw_accounts {
        let Some(id) = item
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let email = item
            .get("email")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string();
        let short_label = if email.is_empty() {
            abbreviate_account_email(id)
        } else {
            abbreviate_account_email(&email)
        };
        let auth_method = item
            .get("authMethod")
            .and_then(Value::as_str)
            .unwrap_or("consumer")
            .trim()
            .to_string();
        let active = active_account_id.as_deref() == Some(id);
        let selected = selected_account_id.as_deref() == Some(id);
        let rate_entry = match_rate_limit_entry(rate_limits, id, &email).or_else(|| {
            let top = active_top_rate_limit?;
            let meta_id = top.pointer("/usageMetadata/account/id").and_then(Value::as_str);
            let meta_email = top.pointer("/usageMetadata/account/email").and_then(Value::as_str);
            let matches_meta = meta_id.is_some_and(|s| s == id)
                || (!email.is_empty() && meta_email.is_some_and(|s| s.eq_ignore_ascii_case(&email)));
            if matches_meta || (active && meta_id.is_none() && meta_email.is_none()) {
                Some(top)
            } else {
                None
            }
        });
        let quota = build_quota_from_rate_limit(rate_entry, now_ms);

        accounts.push(OrcaAccountItem {
            id: id.to_string(),
            email,
            short_label,
            auth_method,
            active,
            selected,
            quota,
        });
    }

    Some(OrcaAccountsSnapshot {
        available: true,
        accounts,
        active_account_id,
        checked_at_ms: now_ms,
        error: None,
    })
}

/// 规范化关注账号列表：去除空白与控制字符、去重、最多保留 2 个。
pub fn normalize_tracked_account_ids(ids: &[String]) -> Vec<String> {
    let mut out = Vec::with_capacity(MAX_TRACKED_ORCA_ACCOUNTS);
    for raw in ids {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
            continue;
        }
        if !out.iter().any(|existing: &String| existing == trimmed) {
            out.push(trimmed.to_string());
            if out.len() >= MAX_TRACKED_ORCA_ACCOUNTS {
                break;
            }
        }
    }
    out
}

/// 按配置优先选出最多 2 个展示账号，不足 2 个时按列表顺序补齐。
#[allow(dead_code)]
pub fn select_tracked_accounts<'a>(
    accounts: &'a [OrcaAccountItem],
    tracked_ids: &[String],
) -> Vec<&'a OrcaAccountItem> {
    let normalized = normalize_tracked_account_ids(tracked_ids);
    let mut picked: Vec<&'a OrcaAccountItem> = Vec::with_capacity(MAX_TRACKED_ORCA_ACCOUNTS);
    for tid in &normalized {
        if let Some(acc) = accounts.iter().find(|a| a.id == *tid) {
            if !picked.iter().any(|p| p.id == acc.id) {
                picked.push(acc);
            }
        }
        if picked.len() >= MAX_TRACKED_ORCA_ACCOUNTS {
            return picked;
        }
    }
    for acc in accounts {
        if !picked.iter().any(|p| p.id == acc.id) {
            picked.push(acc);
            if picked.len() >= MAX_TRACKED_ORCA_ACCOUNTS {
                break;
            }
        }
    }
    picked
}

/// 校验 Orca 账号标识合法性（拒绝空串、超长、控制字符及以 `-` 开头的参数前缀）。
pub fn validate_account_id(account_id: &str) -> Result<&str, String> {
    let trimmed = account_id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 128
        || trimmed.starts_with('-')
        || trimmed.chars().any(char::is_control)
    {
        return Err("账号标识无效".into());
    }
    Ok(trimmed)
}

/// 递增账号操作代际号，使并发中的旧轮询或旧刷新在回来时自动失效。
fn advance_account_epoch(epoch: &AtomicU64) -> u64 {
    epoch.fetch_add(1, Ordering::SeqCst).wrapping_add(1)
}

/// 校验查询发起时的代际号是否仍为最新代际。
fn is_account_epoch_current(epoch: &AtomicU64, start_epoch: u64) -> bool {
    epoch.load(Ordering::SeqCst) == start_epoch
}

// === TAURI_COMMANDS ===

use crate::{windows, AppState};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
    sync::{mpsc, Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager};

const FIVE_HOURS_MS: u64 = 5 * 3600 * 1000;
const SEVEN_DAYS_MS: u64 = 7 * 24 * 3600 * 1000;
const LOCAL_FIVE_HOUR_STEP_CAP: u32 = 30;
const LOCAL_SEVEN_DAY_STEP_CAP: u32 = 150;
pub(crate) const ORCA_CLI_TIMEOUT: Duration = Duration::from_secs(15);

static SWITCH_GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static ORCA_ACCOUNT_EPOCH: AtomicU64 = AtomicU64::new(0);

/// 供 Tauri 状态管理的最新 Orca 多账号快照与零空转唤醒协调器。
#[derive(Default)]
pub struct OrcaAccountsState {
    pub snapshot: Arc<Mutex<OrcaAccountsSnapshot>>,
    watch: crate::peripherals::WatchControl,
}

/// 唤醒 Orca 多账号监视线程（设置变更、需求变更、窗口显隐、手动刷新或退出时调用）。
pub fn notify_orca_accounts_watch(app: &AppHandle) {
    if let Some(state) = app.try_state::<OrcaAccountsState>() {
        state.watch.notify();
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

fn system_time_to_epoch_ms(time: SystemTime) -> Option<u64> {
    time.duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
}

/// 创建无窗口、无标准输入的后台子进程命令（Windows 强制设置 CREATE_NO_WINDOW）。
fn headless_command(exe: &Path) -> Command {
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.stdin(Stdio::null());
    cmd
}

/// 以无窗口方式执行子进程并施加超时上限，避免 CLI 挂死导致后台线程或异步互斥锁永久阻塞。
pub(crate) fn run_command_with_timeout(
    cmd: &mut Command,
    timeout: Duration,
) -> Result<Output, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "未检测到可执行命令".to_string()
            } else {
                format!("无法启动子进程：{e}")
            }
        })?;

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    // 独立线程排空 stdout/stderr 管道并通过 channel 回传，配合限时 recv_timeout 彻底避免孙进程继承管道造成永久阻塞。
    let (stdout_tx, stdout_rx) = mpsc::channel::<Vec<u8>>();
    let (stderr_tx, stderr_rx) = mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stdout_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        let _ = stdout_tx.send(buf);
    });
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        let _ = stderr_tx.send(buf);
    });

    // 正常退出后给读取线程留足调度与管道排空时间，避免机器繁忙时偶发拿到空 stdout；
    // 超时/异常终止路径只需短暂等待，防止孙进程占用管道拖慢失败返回。
    const PIPE_DRAIN_TIMEOUT: Duration = Duration::from_millis(2000);
    const KILL_DRAIN_TIMEOUT: Duration = Duration::from_millis(120);
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_rx.recv_timeout(KILL_DRAIN_TIMEOUT);
                    let _ = stderr_rx.recv_timeout(KILL_DRAIN_TIMEOUT);
                    let msg = if timeout.as_secs() >= 1 && timeout.subsec_millis() == 0 {
                        format!("Orca CLI 执行超时（超过 {} 秒）", timeout.as_secs())
                    } else {
                        format!("Orca CLI 执行超时（超过 {} 毫秒）", timeout.as_millis())
                    };
                    return Err(msg);
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_rx.recv_timeout(KILL_DRAIN_TIMEOUT);
                let _ = stderr_rx.recv_timeout(KILL_DRAIN_TIMEOUT);
                return Err(format!("等待子进程状态失败：{e}"));
            }
        }
    };

    let stdout = stdout_rx.recv_timeout(PIPE_DRAIN_TIMEOUT).unwrap_or_default();
    let stderr = stderr_rx.recv_timeout(PIPE_DRAIN_TIMEOUT).unwrap_or_default();
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

/// 按约定优先级解析本机官方 `orca` CLI 路径。
fn resolve_orca_cli_path() -> PathBuf {
    if let Ok(Some(cfg)) = crate::approvals::orca::load_config() {
        let trimmed = cfg.cli_path.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return p;
            }
        }
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        for rel in [
            "Programs/orca/resources/cli/orca.exe",
            "Programs/orca/resources/bin/orca.exe",
            "Programs/orca/orca.exe",
        ] {
            let candidate = local.join(rel);
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    PathBuf::from("orca")
}

/// 纯只读扫描 `%USERPROFILE%\.gemini\antigravity-cli\brain` 下近期活跃会话与产物目录修改时间，
/// 不读取任何文件内容、不触碰任何凭据或插件数据。
fn scan_local_antigravity_brain_steps(brain_dir: &Path, now_ms: u64) -> (u32, u32) {
    let Ok(entries) = fs::read_dir(brain_dir) else {
        return (0, 0);
    };
    let mut steps_5h: u32 = 0;
    let mut steps_7d: u32 = 0;
    let mut scanned_dirs: usize = 0;

    for entry in entries.flatten() {
        if scanned_dirs >= 400 {
            break;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_dir() {
            continue;
        }
        scanned_dirs += 1;
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let Some(dir_ms) = meta.modified().ok().and_then(system_time_to_epoch_ms) else {
            continue;
        };
        let age_ms = now_ms.saturating_sub(dir_ms);
        if age_ms > SEVEN_DAYS_MS {
            continue;
        }

        // 会话目录本身算 1 次近期会话；若存在 `.system_generated/steps` 子目录则按其子项计数。
        let mut dir_5h = u32::from(age_ms <= FIVE_HOURS_MS);
        let mut dir_7d = 1u32;
        let steps_dir = entry.path().join(".system_generated").join("steps");
        if let Ok(step_entries) = fs::read_dir(&steps_dir) {
            for step in step_entries.flatten().take(200) {
                if let Some(step_ms) = step
                    .metadata()
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(system_time_to_epoch_ms)
                {
                    let step_age = now_ms.saturating_sub(step_ms);
                    if step_age <= SEVEN_DAYS_MS {
                        dir_7d = dir_7d.saturating_add(1);
                        if step_age <= FIVE_HOURS_MS {
                            dir_5h = dir_5h.saturating_add(1);
                        }
                    }
                }
            }
        }
        steps_5h = steps_5h.saturating_add(dir_5h);
        steps_7d = steps_7d.saturating_add(dir_7d);
    }
    (steps_5h, steps_7d)
}

fn supplement_local_active_stats(snapshot: &mut OrcaAccountsSnapshot, now_ms: u64) {
    let needs_local = snapshot
        .accounts
        .iter()
        .any(|acc| acc.active && acc.quota.source == "local");
    if !needs_local {
        return;
    }
    let Some(home) = std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    else {
        return;
    };
    let brain_dir = home.join(".gemini").join("antigravity-cli").join("brain");
    let (steps_5h, steps_7d) = scan_local_antigravity_brain_steps(&brain_dir, now_ms);

    for acc in &mut snapshot.accounts {
        if acc.active && acc.quota.source == "local" {
            acc.quota.local_five_hour_steps = steps_5h;
            acc.quota.local_seven_day_steps = steps_7d;
            acc.quota.five_hour_percent =
                estimate_local_activity_percent(steps_5h, LOCAL_FIVE_HOUR_STEP_CAP);
            acc.quota.seven_day_percent =
                estimate_local_activity_percent(steps_7d, LOCAL_SEVEN_DAY_STEP_CAP);
            acc.quota.source = "local".to_string();
            acc.quota.reset_label = "本地统计".to_string();
        }
    }
}

fn query_orca_accounts_sync() -> OrcaAccountsSnapshot {
    let now_ms = now_epoch_ms();
    let cli = resolve_orca_cli_path();
    let mut cmd = headless_command(&cli);
    cmd.args(["account", "list", "--json"]);
    let output = match run_command_with_timeout(&mut cmd, ORCA_CLI_TIMEOUT) {
        Ok(out) => out,
        Err(err) => {
            let message = if err.contains("超时") {
                err
            } else {
                "未检测到 Orca CLI".to_string()
            };
            return OrcaAccountsSnapshot {
                available: false,
                accounts: Vec::new(),
                active_account_id: None,
                checked_at_ms: now_ms,
                error: Some(message),
            };
        }
    };

    if !output.status.success() {
        return OrcaAccountsSnapshot {
            available: false,
            accounts: Vec::new(),
            active_account_id: None,
            checked_at_ms: now_ms,
            error: Some("Orca 账号查询失败".to_string()),
        };
    }

    let Some(mut snapshot) = parse_orca_account_list(&output.stdout, now_ms) else {
        return OrcaAccountsSnapshot {
            available: false,
            accounts: Vec::new(),
            active_account_id: None,
            checked_at_ms: now_ms,
            error: Some("无法解析 Orca 账号列表".to_string()),
        };
    };

    supplement_local_active_stats(&mut snapshot, now_ms);
    snapshot
}

fn execute_select_orca_account(account_id: &str) -> Result<(), String> {
    let id = validate_account_id(account_id)?;
    // 单测隔离护栏：测试编译下严禁触碰宿主真实 Orca 账号状态。
    #[cfg(test)]
    {
        let _ = id;
        return Err("测试模式下禁止执行真实账号切换".into());
    }
    #[cfg(not(test))]
    {
        let cli = resolve_orca_cli_path();
        let mut cmd = headless_command(&cli);
        cmd.args([
            "account",
            "select",
            "--agent",
            "antigravity",
            "--account",
            id,
            "--json",
        ]);
        let output = run_command_with_timeout(&mut cmd, ORCA_CLI_TIMEOUT)?;
        if !output.status.success() {
            return Err("Orca CLI 切换账号失败".into());
        }
        let clean = output
            .stdout
            .strip_prefix(&[0xef, 0xbb, 0xbf])
            .unwrap_or(&output.stdout);
        if let Ok(val) = serde_json::from_slice::<Value>(clean) {
            if val.get("ok").and_then(Value::as_bool) == Some(false) {
                return Err("Orca 拒绝切换到该账号".into());
            }
        }
        Ok(())
    }
}

/// 读取当前内存态缓存的 Orca 账号快照。
fn current_cached_snapshot(app: &AppHandle) -> OrcaAccountsSnapshot {
    app.try_state::<OrcaAccountsState>()
        .map(|state| state.snapshot.lock().unwrap_or_else(|e| e.into_inner()).clone())
        .unwrap_or_default()
}

/// 切号执行成功后合并二次刷新结果：若刷新失败则保留原账号列表并标记目标账号为当前激活态，附带中文告警，防止误清空前端列表。
fn merge_post_switch_snapshot(
    previous: &OrcaAccountsSnapshot,
    refreshed: OrcaAccountsSnapshot,
    target_account_id: &str,
) -> OrcaAccountsSnapshot {
    if refreshed.available && refreshed.error.is_none() {
        return refreshed;
    }
    let reason = refreshed
        .error
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("刷新列表失败");
    let warning = format!("账号切换命令已执行，但刷新列表失败：{reason}");
    if previous.accounts.is_empty() {
        return OrcaAccountsSnapshot {
            error: Some(warning),
            ..refreshed
        };
    }

    let mut merged = previous.clone();
    merged.available = true;
    merged.checked_at_ms = refreshed.checked_at_ms;
    merged.error = Some(warning);
    if merged.accounts.iter().any(|acc| acc.id == target_account_id) {
        merged.active_account_id = Some(target_account_id.to_string());
        for acc in &mut merged.accounts {
            let is_target = acc.id == target_account_id;
            acc.active = is_target;
            acc.selected = is_target;
        }
    }
    merged
}

fn store_and_broadcast(app: &AppHandle, snapshot: OrcaAccountsSnapshot) -> OrcaAccountsSnapshot {
    if let Some(state) = app.try_state::<OrcaAccountsState>() {
        *state.snapshot.lock().unwrap_or_else(|e| e.into_inner()) = snapshot.clone();
    }
    let _ = app.emit_to(windows::BAR, ORCA_ACCOUNTS_EVENT, &snapshot);
    let _ = app.emit_to(windows::SETTINGS, ORCA_ACCOUNTS_EVENT, &snapshot);
    snapshot
}

#[tauri::command]
pub fn orca_accounts_snapshot(state: tauri::State<'_, OrcaAccountsState>) -> OrcaAccountsSnapshot {
    state.snapshot.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

#[tauri::command]
pub async fn refresh_orca_accounts(app: AppHandle) -> Result<OrcaAccountsSnapshot, String> {
    // 手动刷新推进全局代际号，确保更早发起的后台轮询或慢请求回来时不会倒灌覆盖最新刷新结果。
    let start_epoch = advance_account_epoch(&ORCA_ACCOUNT_EPOCH);
    let handle = app.clone();
    let snapshot = tauri::async_runtime::spawn_blocking(query_orca_accounts_sync)
        .await
        .map_err(|_| "查询 Orca 账号中断".to_string())?;
    if !is_account_epoch_current(&ORCA_ACCOUNT_EPOCH, start_epoch) {
        // 期间发生了更新的刷新或切号操作，丢弃过期查询结果以免覆盖最新状态。
        return Ok(current_cached_snapshot(&handle));
    }
    let cached = current_cached_snapshot(&handle);
    let merged = merge_refresh_snapshot(&cached, snapshot);
    let saved = store_and_broadcast(&handle, merged);
    notify_orca_accounts_watch(&handle);
    Ok(saved)
}

#[tauri::command]
pub async fn select_orca_account(
    app: AppHandle,
    account_id: String,
) -> Result<OrcaAccountsSnapshot, String> {
    let _guard = SWITCH_GATE.lock().await;
    let trimmed_id = validate_account_id(&account_id)?.to_string();
    advance_account_epoch(&ORCA_ACCOUNT_EPOCH);
    let handle = app.clone();
    let previous = current_cached_snapshot(&handle);
    let snapshot = tauri::async_runtime::spawn_blocking(move || -> Result<OrcaAccountsSnapshot, String> {
        execute_select_orca_account(&trimmed_id)?;
        let refreshed = query_orca_accounts_sync();
        Ok(merge_post_switch_snapshot(&previous, refreshed, &trimmed_id))
    })
    .await
    .map_err(|_| "切换 Orca 账号中断".to_string())??;
    // 切号完成后再次推进代际号，确保切换期间发起的并发刷新/轮询不会覆盖最新结果。
    advance_account_epoch(&ORCA_ACCOUNT_EPOCH);
    let saved = store_and_broadcast(&handle, snapshot);
    notify_orca_accounts_watch(&handle);
    Ok(saved)
}

/// 启动 Orca 无头多账号低频监视线程（活跃期精准 60 秒休眠，非活跃期阻塞于 Condvar，0 空转）。
pub fn start(app: AppHandle) {
    const POLL_INTERVAL: Duration = Duration::from_secs(60);

    std::thread::Builder::new()
        .name("island-orca-accounts".into())
        .spawn(move || {
            let mut last_poll: Option<Instant> = None;
            let mut ever_available = false;

            loop {
                let mut seen_epoch = app
                    .try_state::<OrcaAccountsState>()
                    .map(|s| s.watch.current_epoch())
                    .unwrap_or(0);
                let Some(app_state) = app.try_state::<AppState>() else {
                    break;
                };
                if !app_state.running.load(Ordering::Relaxed) {
                    break;
                }
                let ui = app_state.ui.snapshot();
                let show = ui.island_appearance.show_orca_accounts;
                let demand = app_state
                    .provider_demand
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone();
                let native_bar_visible = app
                    .get_webview_window(windows::BAR)
                    .and_then(|w| w.is_visible().ok())
                    .unwrap_or(false);
                let bar_visible = if demand.synced {
                    native_bar_visible && demand.bar_visible
                } else {
                    native_bar_visible
                };
                let tucked = if demand.synced {
                    demand.tucked || ui.fullscreen_suppressed
                } else {
                    ui.fullscreen_suppressed
                };
                let demand_allows = !demand.synced || demand.want_orca_accounts;
                let active = show && demand_allows && (ui.settings_open || (bar_visible && !tucked));

                if active {
                    let due = last_poll.is_none_or(|t| t.elapsed() >= POLL_INTERVAL);
                    if due {
                        last_poll = Some(Instant::now());
                        let start_epoch = ORCA_ACCOUNT_EPOCH.load(Ordering::SeqCst);
                        let refreshed = query_orca_accounts_sync();
                        if is_account_epoch_current(&ORCA_ACCOUNT_EPOCH, start_epoch) {
                            let cached = current_cached_snapshot(&app);
                            let snapshot = merge_refresh_snapshot(&cached, refreshed);
                            if snapshot.available {
                                ever_available = true;
                                store_and_broadcast(&app, snapshot);
                            } else if ever_available {
                                // 曾经可用后临时失败时更新状态，未安装 Orca 时不反复报错刷屏。
                                ever_available = false;
                                store_and_broadcast(&app, snapshot);
                            }
                        }
                    }
                    let remaining = last_poll
                        .map(|t| POLL_INTERVAL.saturating_sub(t.elapsed()))
                        .unwrap_or(POLL_INTERVAL);
                    if let Some(ostate) = app.try_state::<OrcaAccountsState>() {
                        ostate.watch.wait_timeout_exact(&mut seen_epoch, remaining);
                    }
                } else if let Some(ostate) = app.try_state::<OrcaAccountsState>() {
                    ostate.watch.wait_indefinitely(&mut seen_epoch);
                }
            }
        })
        .ok();
}

#[cfg(test)]
mod command_guardrail_tests {
    use super::*;

    #[test]
    fn blocks_real_account_switch_in_test_builds_and_validates_id() {
        assert!(validate_account_id("   ").is_err());
        assert!(validate_account_id("bad\nid").is_err());
        assert!(validate_account_id("-flag").is_err());
        assert!(validate_account_id("--help").is_err());
        assert!(validate_account_id("  -f").is_err());
        let err = execute_select_orca_account("d989f514-cca8-4735-88b4-2919e7cf7cab").unwrap_err();
        assert!(err.contains("测试模式下禁止执行真实账号切换"));
    }

    #[test]
    fn run_command_with_timeout_kills_slow_process_and_returns_timeout_error() {
        #[cfg(windows)]
        let mut cmd = {
            let mut c = Command::new("ping");
            c.args(["-n", "20", "127.0.0.1"]);
            c
        };
        #[cfg(not(windows))]
        let mut cmd = {
            let mut c = Command::new("sleep");
            c.arg("10");
            c
        };

        let started = Instant::now();
        let err = run_command_with_timeout(&mut cmd, Duration::from_millis(180)).unwrap_err();
        assert!(err.contains("Orca CLI 执行超时"));
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn epoch_invalidation_discards_stale_refresh_responses() {
        let epoch = AtomicU64::new(0);
        let start_epoch = epoch.load(Ordering::SeqCst);
        assert!(is_account_epoch_current(&epoch, start_epoch));

        let next = advance_account_epoch(&epoch);
        assert_eq!(next, 1);
        assert!(!is_account_epoch_current(&epoch, start_epoch));
        assert!(is_account_epoch_current(&epoch, next));
    }

    #[test]
    fn post_switch_refresh_failure_preserves_cached_accounts_and_marks_target_active() {
        let mk = |id: &str, active: bool| OrcaAccountItem {
            id: id.to_string(),
            email: format!("{id}@gmail.com"),
            short_label: id.to_string(),
            auth_method: "consumer".to_string(),
            active,
            selected: active,
            quota: OrcaAccountQuota::default(),
        };
        let previous = OrcaAccountsSnapshot {
            available: true,
            accounts: vec![mk("acc-1", true), mk("acc-2", false)],
            active_account_id: Some("acc-1".to_string()),
            checked_at_ms: 1000,
            error: None,
        };
        let failed_refresh = OrcaAccountsSnapshot {
            available: false,
            accounts: Vec::new(),
            active_account_id: None,
            checked_at_ms: 2000,
            error: Some("Orca CLI 执行超时（超过 9 秒）".to_string()),
        };

        let merged = merge_post_switch_snapshot(&previous, failed_refresh, "acc-2");
        assert!(merged.available);
        assert_eq!(merged.accounts.len(), 2);
        assert_eq!(merged.active_account_id.as_deref(), Some("acc-2"));
        assert!(!merged.accounts[0].active);
        assert!(!merged.accounts[0].selected);
        assert!(merged.accounts[1].active);
        assert!(merged.accounts[1].selected);
        assert_eq!(merged.checked_at_ms, 2000);
        assert_eq!(
            merged.error.as_deref(),
            Some("账号切换命令已执行，但刷新列表失败：Orca CLI 执行超时（超过 9 秒）")
        );
    }

    #[test]
    fn orca_watch_state_wakes_immediately_on_notify() {
        let state = OrcaAccountsState::default();
        let mut seen = state.watch.current_epoch();
        state.watch.notify();
        state.watch.wait_indefinitely(&mut seen);
        assert_ne!(seen, 0);
    }
}

// === TESTS ===
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn abbreviates_account_emails_consistently() {
        assert_eq!(abbreviate_account_email(""), "");
        assert_eq!(abbreviate_account_email("alice@gmail.com"), "alice");
        assert_eq!(
            abbreviate_account_email("zhengdong2524@gmail.com"),
            "zheng…24"
        );
        assert_eq!(
            abbreviate_account_email("arufuburu958@gmail.com"),
            "arufu…58"
        );
    }

    #[test]
    fn parses_cooldown_hints_and_formats_countdowns() {
        let now = 1_000_000_000;
        assert_eq!(format_reset_countdown(now, now), "即将重置");
        assert_eq!(format_reset_countdown(now + 30_000, now), "1m 内重置");
        assert_eq!(
            format_reset_countdown(now + 45 * 60_000, now),
            "45m 后重置"
        );
        assert_eq!(
            format_reset_countdown(now + (2 * 3600 + 15 * 60) * 1000, now),
            "2h 15m 后重置"
        );

        let (ts1, label1) =
            parse_cooldown_reset_hint("usageLimitReached: Resets in 2h 15m", now).unwrap();
        assert_eq!(ts1, now + (2 * 3600 + 15 * 60) * 1000);
        assert_eq!(label1, "2h 15m 后重置");

        let (ts2, label2) = parse_cooldown_reset_hint("Resets in 45m", now).unwrap();
        assert_eq!(ts2, now + 45 * 60 * 1000);
        assert_eq!(label2, "45m 后重置");

        let (ts3, label3) = parse_cooldown_reset_hint("rate limit exceeded", now).unwrap();
        assert_eq!(ts3, now);
        assert_eq!(label3, "限流冷却中");

        assert!(parse_cooldown_reset_hint("healthy", now).is_none());
    }

    #[test]
    fn parses_real_orca_account_list_with_and_without_official_rate_limits() {
        let now = 1_795_922_050_000u64;
        let real_empty_limits = r#"{
          "ok": true,
          "result": {
            "rateLimits": {
              "antigravityAccounts": []
            },
            "antigravity": {
              "accounts": [
                {
                  "id": "acc-1",
                  "email": "potirafgag@gmail.com",
                  "authMethod": "consumer"
                },
                {
                  "id": "acc-2",
                  "email": "zhengdong2524@gmail.com",
                  "authMethod": "consumer"
                }
              ],
              "activeAccountId": "acc-2",
              "selectedAccountId": "acc-2"
            }
          }
        }"#;
        let snap = parse_orca_account_list(real_empty_limits.as_bytes(), now).unwrap();
        assert!(snap.available);
        assert_eq!(snap.active_account_id.as_deref(), Some("acc-2"));
        assert_eq!(snap.accounts.len(), 2);
        assert!(!snap.accounts[0].active);
        assert!(snap.accounts[1].active);
        assert!(snap.accounts[1].selected);
        assert_eq!(snap.accounts[1].short_label, "zheng…24");
        assert_eq!(snap.accounts[1].quota.source, "local");
        assert_eq!(snap.accounts[1].quota.reset_label, "本地统计");
        assert_eq!(snap.accounts[1].quota.five_hour_percent, None);

        let with_official_limits = r#"{
          "ok": true,
          "result": {
            "rateLimits": {
              "antigravityAccounts": [
                {
                  "accountId": "acc-1",
                  "session": { "usedPercent": 42, "resetAt": 1795924750000 },
                  "weekly": { "usedPercent": 18 }
                },
                {
                  "email": "zhengdong2524@gmail.com",
                  "error": "usageLimitReached · Resets in 2h 15m"
                }
              ]
            },
            "antigravity": {
              "accounts": [
                { "id": "acc-1", "email": "potirafgag@gmail.com", "authMethod": "consumer" },
                { "id": "acc-2", "email": "zhengdong2524@gmail.com", "authMethod": "consumer" }
              ],
              "activeAccountId": "acc-2",
              "selectedAccountId": "acc-2"
            }
          }
        }"#;
        let snap2 = parse_orca_account_list(with_official_limits.as_bytes(), now).unwrap();
        assert_eq!(snap2.accounts[0].quota.source, "official");
        assert_eq!(snap2.accounts[0].quota.five_hour_percent, Some(42));
        assert_eq!(snap2.accounts[0].quota.seven_day_percent, Some(18));
        assert_eq!(snap2.accounts[0].quota.reset_label, "45m 后重置");
        assert!(!snap2.accounts[0].quota.rate_limited);

        assert_eq!(snap2.accounts[1].quota.source, "cooldown");
        assert!(snap2.accounts[1].quota.rate_limited);
        assert_eq!(snap2.accounts[1].quota.reset_label, "2h 15m 后重置");

        // 真实 Orca CLI 结构：每个 antigravityAccounts 条目把 session/weekly 嵌套在 rateLimits 子对象内
        let real_nested_limits = r#"{
          "ok": true,
          "result": {
            "rateLimits": {
              "antigravity": {
                "provider": "antigravity",
                "session": { "usedPercent": 31, "windowMinutes": 300, "resetsAt": 1795926000000 },
                "weekly": { "usedPercent": 8, "windowMinutes": 10080, "resetsAt": 1796500000000 },
                "status": "ok",
                "usageMetadata": { "account": { "id": "acc-3", "email": "arufuburu958@gmail.com" } }
              },
              "antigravityAccounts": [
                {
                  "accountId": "acc-1",
                  "email": "potirafgag@gmail.com",
                  "active": false,
                  "rateLimits": {
                    "provider": "antigravity",
                    "session": { "usedPercent": 82, "windowMinutes": 300, "resetsAt": 1795924750000 },
                    "weekly": { "usedPercent": 20, "windowMinutes": 10080, "resetsAt": 1796500000000 },
                    "status": "ok"
                  }
                },
                {
                  "accountId": "acc-2",
                  "email": "zhengdong2524@gmail.com",
                  "active": false,
                  "rateLimits": {
                    "provider": "antigravity",
                    "session": { "usedPercent": 0, "windowMinutes": 300, "resetsAt": 1795924750000 },
                    "weekly": { "usedPercent": 95, "windowMinutes": 10080, "resetsAt": 1796500000000 },
                    "status": "ok"
                  }
                }
              ]
            },
            "antigravity": {
              "accounts": [
                { "id": "acc-1", "email": "potirafgag@gmail.com", "authMethod": "consumer" },
                { "id": "acc-2", "email": "zhengdong2524@gmail.com", "authMethod": "consumer" },
                { "id": "acc-3", "email": "arufuburu958@gmail.com", "authMethod": "consumer" }
              ],
              "activeAccountId": "acc-3",
              "selectedAccountId": "acc-3"
            }
          }
        }"#;
        let snap3 = parse_orca_account_list(real_nested_limits.as_bytes(), now).unwrap();
        assert_eq!(snap3.accounts[0].quota.source, "official");
        assert_eq!(snap3.accounts[0].quota.five_hour_percent, Some(82));
        assert_eq!(snap3.accounts[0].quota.seven_day_percent, Some(20));
        assert_eq!(snap3.accounts[1].quota.source, "official");
        assert_eq!(snap3.accounts[1].quota.five_hour_percent, Some(0));
        assert_eq!(snap3.accounts[1].quota.seven_day_percent, Some(95));
        assert_eq!(snap3.accounts[2].quota.source, "official");
        assert_eq!(snap3.accounts[2].quota.five_hour_percent, Some(31));
        assert_eq!(snap3.accounts[2].quota.seven_day_percent, Some(8));
    }

    #[test]
    fn normalizes_and_selects_up_to_two_tracked_accounts() {
        let raw = vec![
            "  acc-2 ".to_string(),
            "".to_string(),
            "acc-2".to_string(),
            "bad\nid".to_string(),
            "acc-3".to_string(),
            "acc-1".to_string(),
        ];
        assert_eq!(normalize_tracked_account_ids(&raw), vec!["acc-2", "acc-3"]);

        let mk = |id: &str| OrcaAccountItem {
            id: id.to_string(),
            email: format!("{id}@gmail.com"),
            short_label: id.to_string(),
            auth_method: "consumer".to_string(),
            active: false,
            selected: false,
            quota: OrcaAccountQuota::default(),
        };
        let list = vec![mk("acc-1"), mk("acc-2"), mk("acc-3")];

        let chosen_exact = select_tracked_accounts(&list, &["acc-3".into(), "acc-1".into()]);
        assert_eq!(
            chosen_exact.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
            vec!["acc-3", "acc-1"]
        );

        let chosen_filled = select_tracked_accounts(&list, &["acc-3".into(), "missing".into()]);
        assert_eq!(
            chosen_filled.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
            vec!["acc-3", "acc-1"]
        );

        let chosen_default = select_tracked_accounts(&list, &[]);
        assert_eq!(
            chosen_default.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
            vec!["acc-1", "acc-2"]
        );
    }

    #[test]
    fn estimate_local_activity_percent_returns_none_when_zero() {
        assert_eq!(estimate_local_activity_percent(0, 30), None);
        assert_eq!(estimate_local_activity_percent(15, 30), Some(50));
        assert_eq!(estimate_local_activity_percent(99, 30), Some(100));
    }

    #[test]
    fn manual_refresh_epoch_invalidates_older_poll_and_previous_refresh() {
        let epoch = AtomicU64::new(0);
        let bg_poll_epoch = epoch.load(Ordering::SeqCst);
        let manual_1 = advance_account_epoch(&epoch);
        assert!(!is_account_epoch_current(&epoch, bg_poll_epoch));
        assert!(is_account_epoch_current(&epoch, manual_1));
        let manual_2 = advance_account_epoch(&epoch);
        assert!(!is_account_epoch_current(&epoch, manual_1));
        assert!(is_account_epoch_current(&epoch, manual_2));
    }

    #[test]
    fn parses_antigravity_buckets_and_updated_at_for_three_accounts() {
        let now = 1_797_265_500_000u64;
        let payload = r#"{
          "ok": true,
          "result": {
            "rateLimits": {
              "antigravityAccounts": [
                {
                  "accountId": "a1",
                  "email": "alpha@gmail.com",
                  "active": false,
                  "rateLimits": {
                    "status": "ok",
                    "updatedAt": 1797264757580,
                    "buckets": [
                      { "id": "gemini-5h", "usedPercent": 72, "resetsAt": 1797273819000 },
                      { "id": "gemini-weekly", "usedPercent": 60, "resetsAt": 1797741439000 },
                      { "id": "3p-5h", "usedPercent": 0, "resetsAt": null },
                      { "id": "3p-weekly", "usedPercent": 75, "resetsAt": 1797332890000 }
                    ]
                  }
                },
                {
                  "accountId": "a2",
                  "email": "beta@gmail.com",
                  "active": true,
                  "rateLimits": {
                    "status": "ok",
                    "updatedAt": 1797265449898,
                    "buckets": [
                      { "id": "gemini-5h", "usedPercent": 0, "resetsAt": 1797283457000 },
                      { "id": "gemini-weekly", "usedPercent": 48, "resetsAt": 1797741439000 },
                      { "id": "3p-5h", "usedPercent": 0, "resetsAt": null },
                      { "id": "3p-weekly", "usedPercent": 16, "resetsAt": 1797602849000 }
                    ]
                  }
                },
                {
                  "accountId": "a3",
                  "email": "gamma@gmail.com",
                  "active": false,
                  "rateLimits": {
                    "status": "ok",
                    "updatedAt": 1797265100000,
                    "buckets": [
                      { "id": "gemini-5h", "usedPercent": 20 },
                      { "id": "gemini-weekly", "usedPercent": 15 },
                      { "id": "3p-5h", "usedPercent": 5 },
                      { "id": "3p-weekly", "usedPercent": 10 }
                    ]
                  }
                }
              ]
            },
            "antigravity": {
              "accounts": [
                { "id": "a1", "email": "alpha@gmail.com", "authMethod": "consumer" },
                { "id": "a2", "email": "beta@gmail.com", "authMethod": "consumer" },
                { "id": "a3", "email": "gamma@gmail.com", "authMethod": "consumer" }
              ],
              "activeAccountId": "a2",
              "selectedAccountId": "a2"
            }
          }
        }"#;
        let snap = parse_orca_account_list(payload.as_bytes(), now).unwrap();
        assert_eq!(snap.accounts.len(), 3);
        assert_eq!(snap.accounts[0].quota.gemini_five_hour_percent, Some(72));
        assert_eq!(snap.accounts[0].quota.gemini_weekly_percent, Some(60));
        assert_eq!(snap.accounts[0].quota.third_party_five_hour_percent, Some(0));
        assert_eq!(snap.accounts[0].quota.third_party_weekly_percent, Some(75));
        assert_eq!(snap.accounts[0].quota.updated_at_ms, Some(1_797_264_757_580));
        assert!(snap.accounts[1].active);
        assert_eq!(snap.accounts[1].quota.gemini_weekly_percent, Some(48));
        assert_eq!(snap.accounts[1].quota.third_party_weekly_percent, Some(16));
        assert_eq!(snap.accounts[2].quota.gemini_five_hour_percent, Some(20));
    }

    #[test]
    fn validate_account_id_rejects_leading_dash_and_invalid_inputs() {
        assert_eq!(
            validate_account_id("  d989f514-cca8-4735-88b4-2919e7cf7cab  "),
            Ok("d989f514-cca8-4735-88b4-2919e7cf7cab")
        );
        assert!(validate_account_id("").is_err());
        assert!(validate_account_id("   ").is_err());
        assert!(validate_account_id("-f").is_err());
        assert!(validate_account_id("--account").is_err());
        assert!(validate_account_id("  -flag").is_err());
        assert!(validate_account_id("bad\nid").is_err());
        assert!(validate_account_id(&"a".repeat(129)).is_err());
    }

    #[test]
    fn parses_rate_limit_accounts_when_antigravity_block_is_missing() {
        let now = 1_797_326_000_000u64;
        let payload = r#"{
          "ok": true,
          "result": {
            "rateLimits": {
              "antigravityAccounts": [
                {
                  "accountId": "a1",
                  "email": "alpha@gmail.com",
                  "active": true,
                  "selected": true,
                  "rateLimits": {
                    "status": "ok",
                    "updatedAt": 1797325986082,
                    "buckets": [
                      { "id": "gemini-5h", "usedPercent": 14 },
                      { "id": "gemini-weekly", "usedPercent": 49 },
                      { "id": "3p-5h", "usedPercent": 0 },
                      { "id": "3p-weekly", "usedPercent": 0 }
                    ]
                  }
                },
                {
                  "accountId": "a2",
                  "email": "beta@gmail.com",
                  "active": false,
                  "selected": false,
                  "rateLimits": null,
                  "isFetching": true
                }
              ]
            }
          }
        }"#;
        let snap = parse_orca_account_list(payload.as_bytes(), now).unwrap();
        assert!(snap.available);
        assert_eq!(snap.accounts.len(), 2);
        assert_eq!(snap.active_account_id.as_deref(), Some("a1"));
        assert!(snap.accounts[0].active);
        assert!(snap.accounts[0].selected);
        assert_eq!(snap.accounts[0].quota.source, "official");
        assert_eq!(snap.accounts[0].quota.gemini_five_hour_percent, Some(14));
        assert_eq!(snap.accounts[0].quota.gemini_weekly_percent, Some(49));
        assert_eq!(snap.accounts[0].quota.reading_status.as_deref(), Some("ok"));
        assert_eq!(snap.accounts[1].quota.source, "local");
        assert!(snap.accounts[1].quota.is_fetching);
        assert_eq!(
            snap.accounts[1].quota.reading_status.as_deref(),
            Some("fetching")
        );
    }

    #[test]
    fn surfaces_reading_error_while_keeping_last_official_buckets() {
        let now = 1_797_326_000_000u64;
        let payload = r#"{
          "ok": true,
          "result": {
            "antigravity": {
              "accounts": [ { "id": "a1", "email": "alpha@gmail.com", "authMethod": "consumer" } ],
              "activeAccountId": "a1",
              "selectedAccountId": "a1"
            },
            "rateLimits": {
              "antigravityAccounts": [
                {
                  "accountId": "a1",
                  "email": "alpha@gmail.com",
                  "active": true,
                  "selected": true,
                  "rateLimits": {
                    "status": "error",
                    "error": "upstream 503: gateway temporarily unavailable",
                    "updatedAt": 1797325986082,
                    "buckets": [
                      { "id": "gemini-5h", "usedPercent": 37 },
                      { "id": "gemini-weekly", "usedPercent": 74 }
                    ]
                  }
                }
              ]
            }
          }
        }"#;
        let snap = parse_orca_account_list(payload.as_bytes(), now).unwrap();
        assert_eq!(snap.accounts.len(), 1);
        let quota = &snap.accounts[0].quota;
        assert_eq!(quota.source, "official");
        assert_eq!(quota.gemini_five_hour_percent, Some(37));
        assert_eq!(quota.gemini_weekly_percent, Some(74));
        assert_eq!(quota.updated_at_ms, Some(1_797_325_986_082));
        assert_eq!(quota.reading_status.as_deref(), Some("error"));
        assert_eq!(
            quota.reading_error.as_deref(),
            Some("upstream 503: gateway temporarily unavailable")
        );
        assert!(!quota.is_fetching);
    }

    #[test]
    fn merge_refresh_snapshot_keeps_cached_accounts_on_transient_failure() {
        let now = 1_797_326_000_000u64;
        let payload = r#"{
          "ok": true,
          "result": {
            "antigravity": {
              "accounts": [ { "id": "a1", "email": "alpha@gmail.com", "authMethod": "consumer" } ],
              "activeAccountId": "a1"
            },
            "rateLimits": {
              "antigravityAccounts": [
                {
                  "accountId": "a1",
                  "email": "alpha@gmail.com",
                  "active": true,
                  "rateLimits": {
                    "status": "ok",
                    "updatedAt": 1797325986082,
                    "buckets": [ { "id": "gemini-weekly", "usedPercent": 49 } ]
                  }
                }
              ]
            }
          }
        }"#;
        let cached = parse_orca_account_list(payload.as_bytes(), now).unwrap();
        let failed = OrcaAccountsSnapshot {
            available: false,
            accounts: Vec::new(),
            active_account_id: None,
            checked_at_ms: now + 5000,
            error: Some("无法解析 Orca 账号列表".to_string()),
        };
        let merged = merge_refresh_snapshot(&cached, failed);
        assert!(merged.available);
        assert_eq!(merged.accounts, cached.accounts);
        assert_eq!(merged.active_account_id, cached.active_account_id);
        assert_eq!(merged.checked_at_ms, now + 5000);
        assert_eq!(merged.error.as_deref(), Some("无法解析 Orca 账号列表"));

        let mut fresh = cached.clone();
        fresh.checked_at_ms = now + 9000;
        fresh.accounts[0].quota.gemini_weekly_percent = Some(23);
        let replaced = merge_refresh_snapshot(&merged, fresh.clone());
        assert_eq!(replaced, fresh);
    }
}
