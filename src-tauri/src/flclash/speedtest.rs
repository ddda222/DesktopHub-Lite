//! 跨全订阅真下载带宽测速引擎（两阶段智能漏斗 + 零干扰隔离测速通道）。
//!
//! 设计原则：
//! - 严禁切换 `dhl_default` / `GLOBAL` 等用户主力出口，优先使用独立隐藏组 `dhl_speedtest`，
//!   未重载时支持安全借用完全空闲的 `dhl_slot_XX` 槽位并在结束/取消/异常时无损归还；
//! - 支持按地区、去高倍、订阅排除清单（`excludedProfileIds`）精准过滤；
//! - 阶段一全订阅快速延迟初筛（3 分钟延迟复用缓存）+ 跨订阅均衡配额抽样 Top-K；
//! - 阶段二顺序逐个短时有界流式下载实测（单节点 <= 2.0s 且 <= 6 MB，多源回退，秒级取消）；
//! - 全部测试流量自动剔除出用户流量统计账本，仅保留 10 分钟 TTL 内存缓存。

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tokio::sync::{Notify, Semaphore};
use tokio::task::JoinSet;

use super::runtime::{
    close_connection, fetch_live_local_proxy_endpoint, fetch_mihomo_version,
    fetch_mounted_dhl_providers, fetch_raw_connections, fetch_runtime_proxies_state,
    reload_rule_provider, reload_universal_proxy_provider, switch_proxy_selector,
};
use super::*;

pub const SPEEDTEST_CACHE_TTL_MS: u64 = 10 * 60 * 1000;
pub const SPEEDTEST_DELAY_CACHE_TTL_MS: u64 = 3 * 60 * 1000;
pub const SPEEDTEST_CACHE_MAX_ENTRIES: usize = 12;
pub const SPEEDTEST_DEFAULT_CANDIDATES: usize = 8;
pub const SPEEDTEST_MIN_CANDIDATES: usize = 4;
pub const SPEEDTEST_MAX_CANDIDATES: usize = 12;
pub const SPEEDTEST_MAX_BYTES_PER_NODE: u64 = 6 * 1024 * 1024;
pub const SPEEDTEST_READ_BUDGET_MS: u64 = 2000;
pub const SPEEDTEST_CONNECT_TIMEOUT_MS: u64 = 2500;
pub const SPEEDTEST_STAGE1_CONCURRENCY: usize = 16;

/// 多端点容错下载测速源（与 `SPEEDTEST_HOSTS` 一一对应）。
const SPEEDTEST_ENDPOINTS: [&str; 3] = [
    "https://speed.cloudflare.com/__down?bytes=6000000",
    "https://cachefly.cachefly.net/10mb.test",
    "https://proof.ovh.net/files/10Mb.dat",
];

fn default_exclude_high_multiplier() -> bool {
    true
}

/// 前端发起跨全订阅真带宽测速的参数。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrossSubSpeedtestOptions {
    #[serde(default)]
    pub region_filter: Option<String>,
    #[serde(default = "default_exclude_high_multiplier")]
    pub exclude_high_multiplier: bool,
    #[serde(default)]
    pub excluded_profile_ids: Vec<String>,
    #[serde(default)]
    pub max_candidates: Option<usize>,
    #[serde(default)]
    pub force_refresh: bool,
}

impl Default for CrossSubSpeedtestOptions {
    fn default() -> Self {
        Self {
            region_filter: None,
            exclude_high_multiplier: true,
            excluded_profile_ids: Vec::new(),
            max_candidates: None,
            force_refresh: false,
        }
    }
}

/// 单节点测速状态。
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SpeedtestNodeStatus {
    #[default]
    Pending,
    Testing,
    Ok,
    Timeout,
    Error,
}

/// 跨订阅测速阶段状态。
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SpeedtestPhase {
    #[default]
    Idle,
    Preparing,
    LatencyScreening,
    BandwidthTesting,
    Completed,
    Cancelled,
    Error,
}

/// 单个候选节点的测速结果。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpeedtestNodeResult {
    pub profile_id: String,
    pub profile_name: String,
    pub node_name: String,
    pub kernel_name: String,
    pub protocol: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub multiplier: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u32>,
    pub speed_bytes_per_sec: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ttfb_ms: Option<u32>,
    pub downloaded_bytes: u64,
    pub status: SpeedtestNodeStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// 推送给前端的实时测速进度快照。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CrossSubSpeedtestProgress {
    pub run_id: u64,
    pub phase: SpeedtestPhase,
    pub total_scanned_nodes: usize,
    pub screened_alive_nodes: usize,
    pub total_candidates: usize,
    pub completed_candidates: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_node: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel_mode: Option<String>,
    pub results: Vec<SpeedtestNodeResult>,
    pub from_cache: bool,
    pub updated_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region_filter: Option<String>,
    pub exclude_high_multiplier: bool,
    #[serde(default)]
    pub excluded_profile_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// 毫秒级可唤醒取消令牌（避免错过信号）。
#[derive(Default)]
pub struct SpeedtestCancelToken {
    cancelled: AtomicBool,
    notify: Notify,
}

impl SpeedtestCancelToken {
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    pub async fn cancelled(&self) {
        loop {
            let notified = self.notify.notified();
            if self.is_cancelled() {
                return;
            }
            notified.await;
            if self.is_cancelled() {
                return;
            }
        }
    }
}

struct ActiveSpeedtestRun {
    run_id: u64,
    cancel: Arc<SpeedtestCancelToken>,
}

#[derive(Clone, Debug, Hash, PartialEq, Eq)]
struct SpeedtestCacheKey {
    region: String,
    exclude_high_multiplier: bool,
    included_profile_ids: Vec<String>,
}

#[derive(Clone, Debug)]
struct CachedSpeedtestEntry {
    progress: CrossSubSpeedtestProgress,
    cached_at_ms: u64,
}

/// 跨订阅真带宽测速运行期控制器（挂在 `FlClashState` 内）。
#[derive(Default)]
pub struct SpeedtestController {
    next_run_id: u64,
    active_run: Option<ActiveSpeedtestRun>,
    pub(super) borrowed_slot: Option<String>,
    cache: HashMap<SpeedtestCacheKey, CachedSpeedtestEntry>,
    delay_cache: HashMap<String, (u64, u32)>,
}

impl SpeedtestController {
    fn allocate_run(&mut self) -> (u64, Arc<SpeedtestCancelToken>) {
        if let Some(prev) = self.active_run.take() {
            prev.cancel.cancel();
        }
        self.next_run_id = self.next_run_id.wrapping_add(1).max(1);
        let run_id = self.next_run_id;
        let cancel = Arc::new(SpeedtestCancelToken::default());
        self.active_run = Some(ActiveSpeedtestRun {
            run_id,
            cancel: cancel.clone(),
        });
        (run_id, cancel)
    }

    /// 取消当前正在进行的测速任务（若指定 `target_run_id` 且不匹配则跳过）。
    pub fn cancel_active(&mut self, target_run_id: Option<u64>) -> bool {
        let Some(ref active) = self.active_run else {
            return false;
        };
        if let Some(expected) = target_run_id {
            if active.run_id != expected {
                return false;
            }
        }
        active.cancel.cancel();
        true
    }

    fn finish_run(&mut self, run_id: u64) {
        if self
            .active_run
            .as_ref()
            .map(|r| r.run_id == run_id)
            .unwrap_or(false)
        {
            self.active_run = None;
        }
    }

    fn is_current_run(&self, run_id: u64) -> bool {
        self.active_run
            .as_ref()
            .map(|r| r.run_id == run_id)
            .unwrap_or(false)
    }

    fn get_cached(
        &mut self,
        key: &SpeedtestCacheKey,
        now_ms: u64,
    ) -> Option<CrossSubSpeedtestProgress> {
        self.cache
            .retain(|_, v| now_ms.saturating_sub(v.cached_at_ms) <= SPEEDTEST_CACHE_TTL_MS);
        self.cache.get(key).map(|entry| {
            let mut snap = entry.progress.clone();
            snap.from_cache = true;
            snap
        })
    }

    fn put_cached(
        &mut self,
        key: SpeedtestCacheKey,
        progress: CrossSubSpeedtestProgress,
        now_ms: u64,
    ) {
        self.cache
            .retain(|_, v| now_ms.saturating_sub(v.cached_at_ms) <= SPEEDTEST_CACHE_TTL_MS);
        if self.cache.len() >= SPEEDTEST_CACHE_MAX_ENTRIES && !self.cache.contains_key(&key) {
            if let Some(oldest_key) = self
                .cache
                .iter()
                .min_by_key(|(_, v)| v.cached_at_ms)
                .map(|(k, _)| k.clone())
            {
                self.cache.remove(&oldest_key);
            }
        }
        self.cache.insert(
            key,
            CachedSpeedtestEntry {
                progress,
                cached_at_ms: now_ms,
            },
        );
    }

    fn get_fresh_delay(&self, kernel_name: &str, now_ms: u64) -> Option<u32> {
        let (ts, delay) = self.delay_cache.get(kernel_name)?;
        if now_ms.saturating_sub(*ts) <= SPEEDTEST_DELAY_CACHE_TTL_MS && *delay > 0 {
            Some(*delay)
        } else {
            None
        }
    }

    fn put_delay(&mut self, kernel_name: String, delay_ms: u32, now_ms: u64) {
        if delay_ms == 0 {
            return;
        }
        if self.delay_cache.len() > 1024 {
            self.delay_cache
                .retain(|_, (ts, _)| now_ms.saturating_sub(*ts) <= SPEEDTEST_DELAY_CACHE_TTL_MS);
        }
        self.delay_cache.insert(kernel_name, (now_ms, delay_ms));
    }
}

/// 归一化地区过滤码，支持 `HK`/`TW`/`SG`/`JP`/`US` 或 `None`（全部）。
pub fn normalize_region_filter(raw: Option<&str>) -> Option<&'static str> {
    let clean = raw?.trim().to_ascii_uppercase();
    match clean.as_str() {
        "" | "ALL" => None,
        "HK" | "港" | "香港" => Some("HK"),
        "TW" | "台" | "台湾" | "台灣" => Some("TW"),
        "SG" | "新" | "新加坡" | "狮城" => Some("SG"),
        "JP" | "日" | "日本" => Some("JP"),
        "US" | "美" | "美国" | "美國" => Some("US"),
        _ => None,
    }
}

/// 判断节点是否为非有效/信息行/流量用尽/维护中占位节点。
pub fn is_excluded_speedtest_node(name: &str) -> bool {
    if is_info_placeholder_node(name) {
        return true;
    }
    let lower = name.trim().to_ascii_lowercase();
    const EXTRA_KEYWORDS: &[&str] = &[
        "流量用尽",
        "流量已用尽",
        "流量耗尽",
        "已耗尽",
        "已用完",
        "流量用完",
        "过期",
        "到期",
        "重置",
        "套餐",
        "请更新",
        "节点故障",
        "维护中",
        "不可用",
        "暂停服务",
        "已停用",
        "群组",
        "频道",
        "电报",
        "notice",
        "traffic",
        "expire",
        "expired",
        "reset",
        "renew",
        "official",
        "website",
        "out of traffic",
        "no traffic",
        "quota",
    ];
    EXTRA_KEYWORDS.iter().any(|k| lower.contains(k))
}

fn parse_decimal_slice(chars: &[char], start: usize, end: usize) -> Option<f32> {
    if start >= end {
        return None;
    }
    let mut dot_count = 0usize;
    let mut buf = String::with_capacity(end - start);
    for &c in &chars[start..end] {
        if c.is_ascii_digit() {
            buf.push(c);
        } else if c == '.' {
            dot_count += 1;
            if dot_count > 1 {
                return None;
            }
            buf.push(c);
        } else {
            return None;
        }
    }
    if buf.starts_with('.') || buf.ends_with('.') {
        return None;
    }
    let val = buf.parse::<f32>().ok()?;
    if val.is_finite() && (0.05..=100.0).contains(&val) {
        Some(val)
    } else {
        None
    }
}

/// 精准解析节点名里的流量倍率（如 `2x`、`1.5X`、`×3`、`2倍`、`3倍率`），避免误伤 `2.0`/`Hysteria2`/`1920×1080`/`Fox2`。
pub fn parse_node_multiplier(name: &str) -> Option<f32> {
    let chars: Vec<char> = name.chars().collect();
    let len = chars.len();
    let mut best: Option<f32> = None;
    let mut update_best = |val: f32| {
        best = Some(best.map_or(val, |cur| cur.max(val)));
    };

    let mut i = 0usize;
    while i < len {
        let ch = chars[i];
        // 1. 后置倍率：`<num>x` / `<num>X` / `<num>×` / `<num>倍` / `<num>倍率`
        if ch.is_ascii_digit() {
            let num_start = i;
            let prev = if num_start > 0 { Some(chars[num_start - 1]) } else { None };
            let mut num_end = num_start;
            while num_end < len && (chars[num_end].is_ascii_digit() || chars[num_end] == '.') {
                num_end += 1;
            }
            // 仅当数字前不是 ASCII 字母、`.`、数字或倍率符号时检查后缀
            let left_ok = match prev {
                None => true,
                Some(p) => !p.is_ascii_alphanumeric() && p != '.' && p != '×' && p != 'x' && p != 'X',
            };
            if left_ok && num_end < len {
                let mut suffix_idx = num_end;
                while suffix_idx < len && chars[suffix_idx] == ' ' {
                    // 仅允许「数字 + 空格 + 倍」；避免将 "2 x" 类无关表达误判
                    if suffix_idx + 1 < len && chars[suffix_idx + 1] == '倍' {
                        suffix_idx += 1;
                        break;
                    }
                    break;
                }
                let next_ch = chars.get(suffix_idx).copied();
                let is_suffix_marker = match next_ch {
                    Some('x') | Some('X') => {
                        let after = chars.get(suffix_idx + 1).copied();
                        after.map(|c| !c.is_ascii_alphanumeric()).unwrap_or(true)
                    }
                    Some('×') => {
                        // 过滤分辨率写法如 `1920×1080`
                        let after = chars.get(suffix_idx + 1).copied();
                        after.map(|c| !c.is_ascii_digit()).unwrap_or(true)
                    }
                    Some('倍') => {
                        let after = chars.get(suffix_idx + 1).copied();
                        after.map(|c| !c.is_ascii_digit()).unwrap_or(true)
                    }
                    _ => false,
                };
                if is_suffix_marker {
                    if let Some(val) = parse_decimal_slice(&chars, num_start, num_end) {
                        update_best(val);
                    }
                }
            }
            i = num_end;
            continue;
        }

        // 2. 前置倍率：`×2` / `×1.5` / `x2` / `X3`
        if ch == '×' || ch == 'x' || ch == 'X' {
            let prev = if i > 0 { Some(chars[i - 1]) } else { None };
            let left_ok = match prev {
                None => true,
                Some(p) => !p.is_ascii_alphanumeric() && p != '.',
            };
            if left_ok && i + 1 < len && chars[i + 1].is_ascii_digit() {
                let num_start = i + 1;
                let mut num_end = num_start;
                while num_end < len && (chars[num_end].is_ascii_digit() || chars[num_end] == '.') {
                    num_end += 1;
                }
                let after = chars.get(num_end).copied();
                let right_ok = match after {
                    None => true,
                    Some(a) => !a.is_ascii_alphanumeric(),
                };
                if right_ok {
                    if let Some(val) = parse_decimal_slice(&chars, num_start, num_end) {
                        update_best(val);
                    }
                }
                i = num_end;
                continue;
            }
        }
        i += 1;
    }

    best
}

/// 判断节点是否为高倍率节点（> 1.01x）。
#[cfg(test)]
pub fn is_high_multiplier_node(name: &str) -> bool {
    parse_node_multiplier(name)
        .map(|m| m > 1.01)
        .unwrap_or(false)
}

/// 判断 ASCII 切片中是否存在独立的两字母国家码（左右均不可紧邻 ASCII 字母）。
fn contains_isolated_iso_code(lower: &str, code: &str) -> bool {
    let bytes = lower.as_bytes();
    let target = code.as_bytes();
    if target.len() != 2 || bytes.len() < 2 {
        return false;
    }
    for i in 0..=(bytes.len() - 2) {
        if &bytes[i..i + 2] != target {
            continue;
        }
        let left_is_alpha = i > 0 && bytes[i - 1].is_ascii_alphabetic();
        let right_is_alpha = i + 2 < bytes.len() && bytes[i + 2].is_ascii_alphabetic();
        if !left_is_alpha && !right_is_alpha {
            return true;
        }
    }
    false
}

/// 识别节点所属常见地区代码（`HK` / `TW` / `SG` / `JP` / `US`）。
pub fn detect_node_region(name: &str) -> Option<&'static str> {
    if name.contains("🇭🇰") {
        return Some("HK");
    }
    if name.contains("🇹🇼") {
        return Some("TW");
    }
    if name.contains("🇸🇬") {
        return Some("SG");
    }
    if name.contains("🇯🇵") {
        return Some("JP");
    }
    if name.contains("🇺🇸") {
        return Some("US");
    }

    let lower = name.to_ascii_lowercase();

    // 完整中文与英文地名优先匹配（零歧义）
    if name.contains("香港") || lower.contains("hong kong") || lower.contains("hongkong") {
        return Some("HK");
    }
    if name.contains("台湾")
        || name.contains("台灣")
        || name.contains("台北")
        || name.contains("高雄")
        || name.contains("台中")
        || lower.contains("taiwan")
        || lower.contains("taipei")
    {
        return Some("TW");
    }
    if name.contains("新加坡")
        || name.contains("狮城")
        || name.contains("獅城")
        || name.contains("坡县")
        || lower.contains("singapore")
    {
        return Some("SG");
    }
    if name.contains("日本")
        || name.contains("东京")
        || name.contains("東京")
        || name.contains("大阪")
        || lower.contains("japan")
        || lower.contains("tokyo")
        || lower.contains("osaka")
    {
        return Some("JP");
    }
    if name.contains("美国")
        || name.contains("美國")
        || name.contains("洛杉矶")
        || name.contains("圣何塞")
        || name.contains("西雅图")
        || name.contains("达拉斯")
        || name.contains("纽约")
        || name.contains("芝加哥")
        || name.contains("硅谷")
        || lower.contains("united states")
        || lower.contains("america")
        || lower.contains("los angeles")
        || lower.contains("san jose")
        || lower.contains("seattle")
        || lower.contains("new york")
        || lower.contains("dallas")
        || lower.contains("chicago")
        || lower.contains("silicon valley")
        || contains_isolated_iso_code(&lower, "us")
        || lower.split(|c: char| !c.is_ascii_alphabetic()).any(|t| t == "usa")
    {
        return Some("US");
    }

    // 边界隔离的两字母地区代码
    if contains_isolated_iso_code(&lower, "hk") {
        return Some("HK");
    }
    if contains_isolated_iso_code(&lower, "tw") {
        return Some("TW");
    }
    if contains_isolated_iso_code(&lower, "sg") {
        return Some("SG");
    }
    if contains_isolated_iso_code(&lower, "jp") {
        return Some("JP");
    }

    // 兜底单字中文简称（排除常见非地区词如 平台/后台/日常/日志/美观/完美/港湾）
    let sanitized = name
        .replace("平台", "")
        .replace("后台", "")
        .replace("控制台", "")
        .replace("站台", "")
        .replace("电台", "")
        .replace("日常", "")
        .replace("日志", "")
        .replace("今日", "")
        .replace("日期", "")
        .replace("完美", "")
        .replace("美观", "")
        .replace("港湾", "");
    if sanitized.contains('港') {
        return Some("HK");
    }
    if sanitized.contains('台') {
        return Some("TW");
    }
    if sanitized.contains('日') {
        return Some("JP");
    }
    if sanitized.contains('美') {
        return Some("US");
    }

    None
}

/// 阶段一前的节点元数据。
#[derive(Clone, Debug, PartialEq)]
pub struct SpeedtestCandidate {
    pub profile_id: String,
    pub profile_name: String,
    pub node_name: String,
    pub kernel_name: String,
    pub protocol: String,
    pub region: Option<String>,
    pub multiplier: Option<f32>,
    pub latency_ms: u32,
}

/// 计算参与测速的排序去重订阅 ID 列表（供缓存键防串缓存使用）。
pub fn compute_included_profile_ids(
    profiles: &[FlClashProfileRecord],
    excluded_profile_ids: &[String],
) -> Vec<String> {
    let excluded: HashSet<&str> = excluded_profile_ids
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    let mut ids: Vec<String> = profiles
        .iter()
        .filter(|p| !excluded.contains(p.id.trim()))
        .map(|p| p.id.clone())
        .collect();
    ids.sort();
    ids.dedup();
    ids
}

/// 按订阅排除列表、信息/用尽过滤、高倍过滤与地区筛选收集待初筛节点列表。
pub fn filter_speedtest_candidates(
    profiles: &[FlClashProfileRecord],
    pool: &ProxyPoolSnapshot,
    runtime_nodes: &HashMap<String, (Option<bool>, Option<u32>)>,
    excluded_profile_ids: &[String],
    exclude_high_multiplier: bool,
    region_filter: Option<&str>,
) -> Vec<SpeedtestCandidate> {
    let excluded: HashSet<&str> = excluded_profile_ids
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    let norm_region = normalize_region_filter(region_filter);
    let mut out = Vec::new();
    let mut seen_kernel = HashSet::new();

    for prof in profiles {
        if excluded.contains(prof.id.trim()) {
            continue;
        }
        let Some(entries) = pool.profile_nodes.get(&prof.id) else {
            continue;
        };
        let profile_name = if prof.label.trim().is_empty() {
            prof.id.clone()
        } else {
            prof.label.trim().to_string()
        };
        for (orig_name, kernel_name, protocol) in entries {
            if is_excluded_speedtest_node(orig_name) {
                continue;
            }
            let multiplier = parse_node_multiplier(orig_name);
            if exclude_high_multiplier && multiplier.map(|m| m > 1.01).unwrap_or(false) {
                continue;
            }
            let region = detect_node_region(orig_name).map(str::to_string);
            if let Some(req_region) = norm_region {
                if region.as_deref() != Some(req_region) {
                    continue;
                }
            }
            // 仅选出在运行内核中真实存在的候选节点名
            let target_kernel = if runtime_nodes.contains_key(kernel_name) {
                kernel_name.clone()
            } else if runtime_nodes.contains_key(orig_name) {
                orig_name.clone()
            } else {
                continue;
            };
            if !seen_kernel.insert(target_kernel.clone()) {
                continue;
            }
            let cached_latency = runtime_nodes
                .get(&target_kernel)
                .and_then(|(_, d)| *d)
                .unwrap_or(0);
            out.push(SpeedtestCandidate {
                profile_id: prof.id.clone(),
                profile_name: profile_name.clone(),
                node_name: orig_name.clone(),
                kernel_name: target_kernel,
                protocol: protocol.clone(),
                region,
                multiplier,
                latency_ms: cached_latency,
            });
        }
    }
    out
}

/// 跨订阅均衡轮询配额抽样 Top-K 候选（确保每个有健康节点的订阅都能晋级决赛，防单家低延迟霸榜）。
pub fn select_balanced_top_candidates(
    nodes: Vec<SpeedtestCandidate>,
    max_candidates: usize,
) -> Vec<SpeedtestCandidate> {
    let limit = max_candidates.clamp(SPEEDTEST_MIN_CANDIDATES, SPEEDTEST_MAX_CANDIDATES);
    if nodes.is_empty() {
        return Vec::new();
    }
    let mut groups_map: BTreeMap<String, Vec<SpeedtestCandidate>> = BTreeMap::new();
    for node in nodes {
        if node.latency_ms == 0 {
            continue;
        }
        groups_map
            .entry(node.profile_id.clone())
            .or_default()
            .push(node);
    }
    if groups_map.is_empty() {
        return Vec::new();
    }
    let mut groups: Vec<Vec<SpeedtestCandidate>> = groups_map.into_values().collect();
    for g in &mut groups {
        g.sort_by(|a, b| {
            a.latency_ms
                .cmp(&b.latency_ms)
                .then_with(|| a.node_name.cmp(&b.node_name))
        });
    }
    groups.sort_by(|a, b| a[0].latency_ms.cmp(&b[0].latency_ms));

    let group_count = groups.len();
    let per_profile_quota = if group_count <= 3 {
        3usize
    } else if group_count <= 5 {
        2usize
    } else {
        1usize
    };

    let mut picked = Vec::with_capacity(limit);
    let mut picked_keys = HashSet::new();

    // 第一轮：按轮询配额为每份订阅保底挑选其最快的若干节点
    for rank in 0..per_profile_quota {
        for g in &groups {
            if picked.len() >= limit {
                return picked;
            }
            if let Some(cand) = g.get(rank) {
                if picked_keys.insert(cand.kernel_name.clone()) {
                    picked.push(cand.clone());
                }
            }
        }
    }

    // 第二轮：剩余名额按全局延迟升序补齐
    let mut leftovers: Vec<SpeedtestCandidate> = groups
        .into_iter()
        .flatten()
        .filter(|c| !picked_keys.contains(&c.kernel_name))
        .collect();
    leftovers.sort_by(|a, b| {
        a.latency_ms
            .cmp(&b.latency_ms)
            .then_with(|| a.node_name.cmp(&b.node_name))
    });
    for cand in leftovers {
        if picked.len() >= limit {
            break;
        }
        picked.push(cand);
    }
    picked
}

/// 计算有效下载吞吐（bytes/sec），剔除首包前建连等待并防止单块突发虚高。
pub fn compute_effective_throughput(
    downloaded_bytes: u64,
    first_chunk_bytes: u64,
    read_elapsed_ms: u64,
    total_elapsed_ms: u64,
) -> u64 {
    if downloaded_bytes == 0 {
        return 0;
    }
    if downloaded_bytes > first_chunk_bytes && read_elapsed_ms >= 150 {
        let steady_bytes = downloaded_bytes.saturating_sub(first_chunk_bytes);
        return steady_bytes.saturating_mul(1000) / read_elapsed_ms;
    }
    let denom_ms = total_elapsed_ms.max(100);
    downloaded_bytes.saturating_mul(1000) / denom_ms
}

fn status_sort_rank(status: SpeedtestNodeStatus) -> u8 {
    match status {
        SpeedtestNodeStatus::Ok => 0,
        SpeedtestNodeStatus::Testing => 1,
        SpeedtestNodeStatus::Pending => 2,
        SpeedtestNodeStatus::Timeout => 3,
        SpeedtestNodeStatus::Error => 4,
    }
}

/// 按实测带宽降序排列榜单（同速按延迟升序，未完成/失败排后）。
pub fn sort_speedtest_results(results: &mut [SpeedtestNodeResult]) {
    results.sort_by(|a, b| {
        status_sort_rank(a.status)
            .cmp(&status_sort_rank(b.status))
            .then_with(|| b.speed_bytes_per_sec.cmp(&a.speed_bytes_per_sec))
            .then_with(|| {
                a.latency_ms
                    .unwrap_or(u32::MAX)
                    .cmp(&b.latency_ms.unwrap_or(u32::MAX))
            })
            .then_with(|| a.node_name.cmp(&b.node_name))
    });
}

fn build_proxy_http_client(ep: &LocalProxyEndpoint) -> Result<reqwest::Client, String> {
    let proxy_url = format!("http://{}:{}", ep.host, ep.port);
    let mut proxy = reqwest::Proxy::all(&proxy_url)
        .map_err(|_| "本机代理地址配置无效，无法发起带宽测速".to_string())?;
    if let Some(ref auth) = ep.auth_basic {
        if let Some((user, pass)) = auth.split_once(':') {
            proxy = proxy.basic_auth(user, pass);
        }
    }
    reqwest::Client::builder()
        .proxy(proxy)
        .pool_max_idle_per_host(0)
        .connect_timeout(Duration::from_millis(SPEEDTEST_CONNECT_TIMEOUT_MS))
        .build()
        .map_err(|_| "无法初始化测速下载客户端".to_string())
}

fn emit_speedtest_progress(app: &AppHandle, progress: &CrossSubSpeedtestProgress) {
    use tauri::Emitter;
    let _ = app.emit_to(crate::windows::BAR, SPEEDTEST_PROGRESS_EVENT, progress);
    if crate::windows::is_window_visible_fast(app, crate::windows::POP) {
        let _ = app.emit_to(crate::windows::POP, SPEEDTEST_PROGRESS_EVENT, progress);
    }
}

async fn close_speedtest_connections(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
    borrowed_slot: Option<&str>,
) {
    let Ok(conns) = fetch_raw_connections(client, discovery).await else {
        return;
    };
    for c in conns {
        let host_hit = SPEEDTEST_HOSTS.iter().any(|h| c.host.eq_ignore_ascii_case(h));
        let proc_hit = c.process.eq_ignore_ascii_case("desktophub-lite.exe");
        let slot_hit = borrowed_slot
            .map(|s| c.target.eq_ignore_ascii_case(s))
            .unwrap_or(false)
            || is_internal_speedtest_group(&c.target);
        if host_hit && (proc_hit || slot_hit) {
            let _ = close_connection(client, discovery, &c.id).await;
        }
    }
}

struct AcquiredSpeedtestChannel {
    selector_name: String,
    mode: String,
    borrowed_providers: Vec<String>,
    restore_target: Option<String>,
}

/// 静默升级已存在的通用脚本文件（仅替换 DHL 托管区块，保留脚本其他内容不变）。
fn try_upgrade_universal_script_silently(discovery: &FlClashDiscovery, listen_port: u16) -> bool {
    let Some(ref script_path) = discovery.script_path else {
        return false;
    };
    let Ok(content) = std::fs::read_to_string(script_path) else {
        return false;
    };
    if !script_contains_universal_hook(&content) || script_contains_speedtest_hook(&content) {
        return false;
    }
    let Ok(next) = inject_hook_into_script(&content, listen_port) else {
        return false;
    };
    let tmp_path = std::path::PathBuf::from(format!("{}.dhl.st.tmp", script_path.to_string_lossy()));
    if std::fs::write(&tmp_path, next.as_bytes()).is_err() {
        return false;
    }
    if std::fs::rename(&tmp_path, script_path).is_err() {
        let _ = std::fs::remove_file(&tmp_path);
        return false;
    }
    true
}

/// 选择零干扰隔离测速通道：
/// - 优先模式 A（`dedicated`）：直接复用 `dhl_speedtest`；
/// - 兼容模式 B（`borrowed_slot`）：静默同步脚本并临时借用一个完全空闲的 `dhl_slot_XX`；
/// - 若均不可用则明确报错，绝不触碰 `dhl_default` / `GLOBAL`。
async fn acquire_speedtest_channel(
    fc: &FlClashState,
    discovery: &FlClashDiscovery,
    config: &FlClashRoutingConfig,
    slots: &HashMap<String, (Option<String>, HashSet<String>)>,
) -> Result<AcquiredSpeedtestChannel, String> {
    if let Some((cur_now, _)) = slots.get(SPEEDTEST_OUTLET_GROUP) {
        return Ok(AcquiredSpeedtestChannel {
            selector_name: SPEEDTEST_OUTLET_GROUP.to_string(),
            mode: "dedicated".to_string(),
            borrowed_providers: Vec::new(),
            restore_target: cur_now.clone().or_else(|| Some(DEFAULT_OUTLET_GROUP.to_string())),
        });
    }

    if !slots.contains_key(DEFAULT_OUTLET_GROUP) {
        return Err("请先在分流页完成 FlClash 通用脚本接管后再测速".to_string());
    }

    let listen_port = *fc.server_port.lock().unwrap_or_else(|e| e.into_inner());
    let upgraded_disk = try_upgrade_universal_script_silently(discovery, listen_port);

    let mut cfg_copy = config.clone();
    let sync = sync_slot_bindings(&mut cfg_copy);
    let occupied: HashSet<String> = sync
        .active_assignments
        .into_iter()
        .map(|(slot_name, _, _)| slot_name)
        .collect();

    let mounted = fetch_mounted_dhl_providers(&fc.http, discovery)
        .await
        .unwrap_or_default();
    let mounted_set: HashSet<String> = mounted.into_iter().collect();

    for slot in SLOT_NAMES.iter().rev() {
        if occupied.contains(*slot) {
            continue;
        }
        let Some((cur_now, _)) = slots.get(*slot) else {
            continue;
        };
        let exact_prov = provider_name("dom-exact", slot);
        let base_prov = provider_name("dom", slot);
        let mut to_reload = Vec::new();
        if mounted_set.contains(&exact_prov) {
            to_reload.push(exact_prov);
        }
        if mounted_set.contains(&base_prov) {
            to_reload.push(base_prov);
        }
        if to_reload.is_empty() {
            continue;
        }
        {
            let mut ctrl = fc.speedtest_ctrl.lock().unwrap_or_else(|e| e.into_inner());
            ctrl.borrowed_slot = Some((*slot).to_string());
        }
        let mut reloaded = Vec::new();
        for prov in &to_reload {
            if reload_rule_provider(&fc.http, discovery, prov).await.is_ok() {
                reloaded.push(prov.clone());
            }
        }
        if reloaded.is_empty() {
            let mut ctrl = fc.speedtest_ctrl.lock().unwrap_or_else(|e| e.into_inner());
            ctrl.borrowed_slot = None;
            continue;
        }
        return Ok(AcquiredSpeedtestChannel {
            selector_name: (*slot).to_string(),
            mode: "borrowed_slot".to_string(),
            borrowed_providers: reloaded,
            restore_target: cur_now.clone().or_else(|| Some(DEFAULT_OUTLET_GROUP.to_string())),
        });
    }

    if upgraded_disk {
        Err("已自动同步隔离测速脚本，请在 FlClash 重载一次配置后重试".to_string())
    } else {
        Err("16 个出口槽已满，请在 FlClash 重载配置以启用独立测速通道".to_string())
    }
}

async fn release_speedtest_channel(
    fc: &FlClashState,
    discovery: &FlClashDiscovery,
    channel: &AcquiredSpeedtestChannel,
) {
    let borrowed = if channel.mode == "borrowed_slot" {
        Some(channel.selector_name.as_str())
    } else {
        None
    };
    close_speedtest_connections(&fc.http, discovery, borrowed).await;

    if let Some(ref restore) = channel.restore_target {
        let _ = switch_proxy_selector(&fc.http, discovery, &channel.selector_name, restore).await;
    } else {
        let _ = switch_proxy_selector(
            &fc.http,
            discovery,
            &channel.selector_name,
            DEFAULT_OUTLET_GROUP,
        )
        .await;
    }

    if channel.mode == "borrowed_slot" {
        {
            let mut ctrl = fc.speedtest_ctrl.lock().unwrap_or_else(|e| e.into_inner());
            if ctrl.borrowed_slot.as_deref() == Some(channel.selector_name.as_str()) {
                ctrl.borrowed_slot = None;
            }
        }
        for prov in &channel.borrowed_providers {
            let _ = reload_rule_provider(&fc.http, discovery, prov).await;
        }
    }
}

/// 下载单节点测速样本（多源回退，严格遵守 2.0s 读取预算、6 MB 上限与即时取消）。
async fn measure_single_node_bandwidth(
    proxy_client: &reqwest::Client,
    cancel: &SpeedtestCancelToken,
) -> (SpeedtestNodeStatus, u64, Option<u32>, u64, Option<String>) {
    let mut last_status = SpeedtestNodeStatus::Error;
    let mut last_err: Option<String> = None;

    for endpoint in SPEEDTEST_ENDPOINTS {
        if cancel.is_cancelled() {
            return (SpeedtestNodeStatus::Error, 0, None, 0, Some("已取消".into()));
        }
        let start = Instant::now();
        let req_fut = proxy_client
            .get(endpoint)
            .header("Cache-Control", "no-cache")
            .header("Connection", "close")
            .header("User-Agent", "DesktopHub-Lite-Speedtest/1.0")
            .send();

        let resp_res = tokio::select! {
            _ = cancel.cancelled() => {
                return (SpeedtestNodeStatus::Error, 0, None, 0, Some("已取消".into()));
            }
            res = tokio::time::timeout(Duration::from_millis(SPEEDTEST_CONNECT_TIMEOUT_MS), req_fut) => res,
        };

        let mut resp = match resp_res {
            Ok(Ok(r)) => {
                if !r.status().is_success() {
                    last_status = SpeedtestNodeStatus::Error;
                    last_err = Some(format!("HTTP {}", r.status().as_u16()));
                    continue;
                }
                r
            }
            Ok(Err(_)) => {
                last_status = SpeedtestNodeStatus::Error;
                last_err = Some("连接失败".into());
                continue;
            }
            Err(_) => {
                last_status = SpeedtestNodeStatus::Timeout;
                last_err = Some("连接超时".into());
                continue;
            }
        };

        let mut downloaded = 0u64;
        let mut first_chunk_bytes = 0u64;
        let mut first_chunk_at: Option<Instant> = None;
        let mut ttfb_ms: Option<u32> = None;
        let mut deadline: Option<Instant> = None;

        loop {
            let remaining = if let Some(dl) = deadline {
                dl.saturating_duration_since(Instant::now())
            } else {
                Duration::from_millis(SPEEDTEST_CONNECT_TIMEOUT_MS)
            };
            if remaining.is_zero() {
                break;
            }
            let chunk_res = tokio::select! {
                _ = cancel.cancelled() => {
                    return (SpeedtestNodeStatus::Error, 0, ttfb_ms, downloaded, Some("已取消".into()));
                }
                res = tokio::time::timeout(remaining, resp.chunk()) => res,
            };

            match chunk_res {
                Ok(Ok(Some(chunk))) => {
                    let len = chunk.len() as u64;
                    if len == 0 {
                        continue;
                    }
                    let now = Instant::now();
                    if first_chunk_at.is_none() {
                        first_chunk_at = Some(now);
                        first_chunk_bytes = len;
                        ttfb_ms = Some(start.elapsed().as_millis().min(u32::MAX as u128) as u32);
                        deadline = Some(now + Duration::from_millis(SPEEDTEST_READ_BUDGET_MS));
                    }
                    downloaded = downloaded.saturating_add(len);
                    if downloaded >= SPEEDTEST_MAX_BYTES_PER_NODE {
                        break;
                    }
                }
                Ok(Ok(None)) => break,
                Ok(Err(_)) => {
                    if downloaded == 0 {
                        last_status = SpeedtestNodeStatus::Error;
                        last_err = Some("读取中断".into());
                    }
                    break;
                }
                Err(_) => {
                    if downloaded == 0 {
                        last_status = SpeedtestNodeStatus::Timeout;
                        last_err = Some("首包超时".into());
                    }
                    break;
                }
            }
        }

        if downloaded > 0 {
            let total_ms = start.elapsed().as_millis() as u64;
            let read_ms = first_chunk_at
                .map(|t| t.elapsed().as_millis() as u64)
                .unwrap_or(total_ms);
            let bps = compute_effective_throughput(
                downloaded,
                first_chunk_bytes,
                read_ms,
                total_ms,
            );
            return (SpeedtestNodeStatus::Ok, bps, ttfb_ms, downloaded, None);
        }
    }

    (last_status, 0, None, 0, last_err)
}

/// 读取当前订阅组合与过滤条件下的短期内存缓存。
pub fn get_cached_speedtest_progress(
    fc: &FlClashState,
    region_filter: Option<&str>,
    exclude_high_multiplier: bool,
    excluded_profile_ids: &[String],
) -> Option<CrossSubSpeedtestProgress> {
    let config = fc.config_snapshot();
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(config.flclash_data_dir.as_deref()));
    let included = compute_included_profile_ids(&discovery.all_profiles, excluded_profile_ids);
    let key = SpeedtestCacheKey {
        region: normalize_region_filter(region_filter)
            .unwrap_or("ALL")
            .to_string(),
        exclude_high_multiplier,
        included_profile_ids: included,
    };
    let now_ms = crate::flclash_traffic::now_unix_ms();
    fc.speedtest_ctrl
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get_cached(&key, now_ms)
}

/// 启动后台跨全订阅真带宽测速任务，立即返回初始进度快照（缓存命中时直接返回缓存结果）。
pub async fn start_cross_sub_speedtest(
    app: AppHandle,
    fc: &FlClashState,
    options: CrossSubSpeedtestOptions,
) -> Result<CrossSubSpeedtestProgress, String> {
    let norm_region = normalize_region_filter(options.region_filter.as_deref()).map(str::to_string);
    let exclude_high_mult = options.exclude_high_multiplier;
    let max_candidates = options
        .max_candidates
        .unwrap_or(SPEEDTEST_DEFAULT_CANDIDATES)
        .clamp(SPEEDTEST_MIN_CANDIDATES, SPEEDTEST_MAX_CANDIDATES);

    let config = fc.config_snapshot();
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(config.flclash_data_dir.as_deref()));
    let excluded_clean: Vec<String> = options
        .excluded_profile_ids
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let included_ids = compute_included_profile_ids(&discovery.all_profiles, &excluded_clean);
    if included_ids.is_empty() {
        return Err("请至少勾选 1 个参与测速的订阅".to_string());
    }

    let cache_key = SpeedtestCacheKey {
        region: norm_region.clone().unwrap_or_else(|| "ALL".to_string()),
        exclude_high_multiplier: exclude_high_mult,
        included_profile_ids: included_ids.clone(),
    };

    let now_ms = crate::flclash_traffic::now_unix_ms();
    if !options.force_refresh {
        if let Some(cached) = fc
            .speedtest_ctrl
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_cached(&cache_key, now_ms)
        {
            return Ok(cached);
        }
    }

    let (run_id, cancel) = fc
        .speedtest_ctrl
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .allocate_run();

    let initial = CrossSubSpeedtestProgress {
        run_id,
        phase: SpeedtestPhase::Preparing,
        total_scanned_nodes: 0,
        screened_alive_nodes: 0,
        total_candidates: 0,
        completed_candidates: 0,
        current_node: None,
        channel_mode: None,
        results: Vec::new(),
        from_cache: false,
        updated_at_ms: now_ms,
        region_filter: norm_region.clone(),
        exclude_high_multiplier: exclude_high_mult,
        excluded_profile_ids: excluded_clean.clone(),
        message: Some("正在准备测速通道…".to_string()),
    };
    emit_speedtest_progress(&app, &initial);

    let app_clone = app.clone();
    let initial_clone = initial.clone();
    tauri::async_runtime::spawn(async move {
        use tauri::Manager;
        let Some(fc_state) = app_clone.try_state::<FlClashState>() else {
            return;
        };
        run_cross_sub_speedtest_task(
            app_clone.clone(),
            &fc_state,
            run_id,
            cancel,
            cache_key,
            initial_clone,
            max_candidates,
        )
        .await;
    });

    Ok(initial)
}

async fn run_cross_sub_speedtest_task(
    app: AppHandle,
    fc: &FlClashState,
    run_id: u64,
    cancel: Arc<SpeedtestCancelToken>,
    cache_key: SpeedtestCacheKey,
    mut progress: CrossSubSpeedtestProgress,
    max_candidates: usize,
) {
    let config = fc.config_snapshot();
    let mut discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(config.flclash_data_dir.as_deref()));
    fc.apply_subscription_overrides(&mut discovery);

    let finish_with_error = |msg: String, p: &mut CrossSubSpeedtestProgress| {
        p.phase = SpeedtestPhase::Error;
        p.current_node = None;
        p.message = Some(msg);
        p.updated_at_ms = crate::flclash_traffic::now_unix_ms();
        emit_speedtest_progress(&app, p);
        fc.speedtest_ctrl
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .finish_run(run_id);
    };

    if fetch_mihomo_version(&fc.http, &discovery).await.is_err() {
        finish_with_error("未连接到 FlClash 内核，请确认 FlClash 正在运行".to_string(), &mut progress);
        return;
    }
    if cancel.is_cancelled() {
        progress.phase = SpeedtestPhase::Cancelled;
        progress.message = Some("已停止测速".to_string());
        progress.updated_at_ms = crate::flclash_traffic::now_unix_ms();
        emit_speedtest_progress(&app, &progress);
        fc.speedtest_ctrl.lock().unwrap_or_else(|e| e.into_inner()).finish_run(run_id);
        return;
    }

    let pool = fc.get_proxy_pool(&discovery, false);
    let (mut runtime_nodes, mut slots, _) = fetch_runtime_proxies_state(&fc.http, &discovery)
        .await
        .unwrap_or_default();

    // 若运行态节点池尚未载入全部订阅，尝试静默热更新一次
    let mut candidates = filter_speedtest_candidates(
        &discovery.all_profiles,
        &pool,
        &runtime_nodes,
        &progress.excluded_profile_ids,
        progress.exclude_high_multiplier,
        progress.region_filter.as_deref(),
    );
    if candidates.is_empty() && reload_universal_proxy_provider(&fc.http, &discovery).await.is_ok() {
        if let Ok((rn2, sl2, _)) = fetch_runtime_proxies_state(&fc.http, &discovery).await {
            runtime_nodes = rn2;
            slots = sl2;
        }
        candidates = filter_speedtest_candidates(
            &discovery.all_profiles,
            &pool,
            &runtime_nodes,
            &progress.excluded_profile_ids,
            progress.exclude_high_multiplier,
            progress.region_filter.as_deref(),
        );
    }

    if candidates.is_empty() {
        finish_with_error("当前筛选条件下没有可测速节点".to_string(), &mut progress);
        return;
    }

    let Some(proxy_ep) = fetch_live_local_proxy_endpoint(&fc.http, &discovery).await else {
        finish_with_error("未读取到 FlClash 本机混合代理端口".to_string(), &mut progress);
        return;
    };
    let proxy_client = match build_proxy_http_client(&proxy_ep) {
        Ok(c) => c,
        Err(err) => {
            finish_with_error(err, &mut progress);
            return;
        }
    };

    let channel = match acquire_speedtest_channel(fc, &discovery, &config, &slots).await {
        Ok(ch) => ch,
        Err(err) => {
            finish_with_error(err, &mut progress);
            return;
        }
    };

    progress.channel_mode = Some(channel.mode.clone());
    progress.total_scanned_nodes = candidates.len();
    progress.phase = SpeedtestPhase::LatencyScreening;
    progress.message = Some(format!("初筛 {} 个节点…", candidates.len()));
    progress.updated_at_ms = crate::flclash_traffic::now_unix_ms();
    emit_speedtest_progress(&app, &progress);

    // 阶段一：全订阅并发延迟初筛（优先复用 3 分钟缓存）
    let now_ms = crate::flclash_traffic::now_unix_ms();
    let mut alive_candidates: Vec<SpeedtestCandidate> = Vec::new();
    let mut need_ping: Vec<SpeedtestCandidate> = Vec::new();
    {
        let ctrl = fc.speedtest_ctrl.lock().unwrap_or_else(|e| e.into_inner());
        for mut c in candidates {
            if let Some(d) = ctrl.get_fresh_delay(&c.kernel_name, now_ms) {
                c.latency_ms = d;
                alive_candidates.push(c);
            } else {
                need_ping.push(c);
            }
        }
    }

    if !need_ping.is_empty() && !cancel.is_cancelled() {
        let sem = Arc::new(Semaphore::new(SPEEDTEST_STAGE1_CONCURRENCY));
        let mut join_set = JoinSet::new();
        for mut cand in need_ping {
            let permit_sem = sem.clone();
            let cli = fc.http.clone();
            let disc = discovery.clone();
            let tok = cancel.clone();
            join_set.spawn(async move {
                if tok.is_cancelled() {
                    return None;
                }
                let Ok(_permit) = permit_sem.acquire_owned().await else {
                    return None;
                };
                if tok.is_cancelled() {
                    return None;
                }
                let delay = tokio::select! {
                    _ = tok.cancelled() => return None,
                    d = super::runtime::test_node_delay_api(&cli, &disc, &cand.kernel_name) => d,
                };
                delay.map(|ms| {
                    cand.latency_ms = ms;
                    cand
                })
            });
        }
        loop {
            tokio::select! {
                _ = cancel.cancelled() => {
                    join_set.abort_all();
                    break;
                }
                next = join_set.join_next() => {
                    let Some(joined) = next else {
                        break;
                    };
                    if let Ok(Some(cand)) = joined {
                        fc.speedtest_ctrl
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .put_delay(
                                cand.kernel_name.clone(),
                                cand.latency_ms,
                                crate::flclash_traffic::now_unix_ms(),
                            );
                        alive_candidates.push(cand);
                    }
                }
            }
        }
    }

    if cancel.is_cancelled() {
        release_speedtest_channel(fc, &discovery, &channel).await;
        progress.phase = SpeedtestPhase::Cancelled;
        progress.current_node = None;
        progress.message = Some("已停止测速".to_string());
        progress.updated_at_ms = crate::flclash_traffic::now_unix_ms();
        emit_speedtest_progress(&app, &progress);
        fc.speedtest_ctrl.lock().unwrap_or_else(|e| e.into_inner()).finish_run(run_id);
        return;
    }

    progress.screened_alive_nodes = alive_candidates.len();
    let finalists = select_balanced_top_candidates(alive_candidates, max_candidates);
    if finalists.is_empty() {
        release_speedtest_channel(fc, &discovery, &channel).await;
        finish_with_error("初筛未发现可用节点，请检查网络或筛选条件".to_string(), &mut progress);
        return;
    }

    let mut results: Vec<SpeedtestNodeResult> = finalists
        .iter()
        .map(|c| SpeedtestNodeResult {
            profile_id: c.profile_id.clone(),
            profile_name: c.profile_name.clone(),
            node_name: c.node_name.clone(),
            kernel_name: c.kernel_name.clone(),
            protocol: c.protocol.clone(),
            region: c.region.clone(),
            multiplier: c.multiplier,
            latency_ms: Some(c.latency_ms),
            speed_bytes_per_sec: 0,
            ttfb_ms: None,
            downloaded_bytes: 0,
            status: SpeedtestNodeStatus::Pending,
            error: None,
        })
        .collect();

    progress.phase = SpeedtestPhase::BandwidthTesting;
    progress.total_candidates = results.len();
    progress.completed_candidates = 0;
    progress.results = results.clone();
    progress.message = Some(format!("实测 0/{}", results.len()));
    progress.updated_at_ms = crate::flclash_traffic::now_unix_ms();
    emit_speedtest_progress(&app, &progress);

    // 阶段二：顺序逐个短时真下载带宽实测（防并发抢占本地宽带）
    for (idx, cand) in finalists.iter().enumerate() {
        if cancel.is_cancelled() {
            break;
        }
        if let Some(item) = results.iter_mut().find(|r| r.kernel_name == cand.kernel_name) {
            item.status = SpeedtestNodeStatus::Testing;
        }
        progress.current_node = Some(cand.node_name.clone());
        progress.message = Some(format!("实测 {}/{}", idx + 1, finalists.len()));
        progress.results = results.clone();
        progress.updated_at_ms = crate::flclash_traffic::now_unix_ms();
        emit_speedtest_progress(&app, &progress);

        let borrowed = if channel.mode == "borrowed_slot" {
            Some(channel.selector_name.as_str())
        } else {
            None
        };
        close_speedtest_connections(&fc.http, &discovery, borrowed).await;
        if let Err(err) =
            switch_proxy_selector(&fc.http, &discovery, &channel.selector_name, &cand.kernel_name)
                .await
        {
            if let Some(item) = results.iter_mut().find(|r| r.kernel_name == cand.kernel_name) {
                item.status = SpeedtestNodeStatus::Error;
                item.error = Some(err);
            }
        } else {
            let (status, bps, ttfb_ms, bytes, err) =
                measure_single_node_bandwidth(&proxy_client, &cancel).await;
            if cancel.is_cancelled() {
                break;
            }
            if let Some(item) = results.iter_mut().find(|r| r.kernel_name == cand.kernel_name) {
                item.status = status;
                item.speed_bytes_per_sec = bps;
                item.ttfb_ms = ttfb_ms;
                item.downloaded_bytes = bytes;
                item.error = err;
            }
        }

        sort_speedtest_results(&mut results);
        progress.completed_candidates = idx + 1;
        progress.results = results.clone();
        progress.updated_at_ms = crate::flclash_traffic::now_unix_ms();
        emit_speedtest_progress(&app, &progress);
    }

    // 无论完成还是取消，必执行隔离通道无损归还
    release_speedtest_channel(fc, &discovery, &channel).await;

    let done_ms = crate::flclash_traffic::now_unix_ms();
    if cancel.is_cancelled() {
        progress.phase = SpeedtestPhase::Cancelled;
        progress.current_node = None;
        progress.message = Some("已停止测速".to_string());
        progress.updated_at_ms = done_ms;
        emit_speedtest_progress(&app, &progress);
        fc.speedtest_ctrl
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .finish_run(run_id);
        return;
    }

    let ok_count = results
        .iter()
        .filter(|r| r.status == SpeedtestNodeStatus::Ok)
        .count();
    sort_speedtest_results(&mut results);
    progress.phase = SpeedtestPhase::Completed;
    progress.current_node = None;
    progress.results = results;
    progress.from_cache = false;
    progress.updated_at_ms = done_ms;
    progress.message = if ok_count > 0 {
        Some(format!("实测完成 · {ok_count}/{} 节点有效", progress.total_candidates))
    } else {
        Some("实测完成 · 未测得有效下载速度".to_string())
    };

    let still_current = {
        let mut ctrl = fc.speedtest_ctrl.lock().unwrap_or_else(|e| e.into_inner());
        let current = ctrl.is_current_run(run_id);
        if ok_count > 0 {
            ctrl.put_cached(cache_key, progress.clone(), done_ms);
        }
        ctrl.finish_run(run_id);
        current
    };

    if still_current {
        emit_speedtest_progress(&app, &progress);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_profile(id: &str, label: &str) -> FlClashProfileRecord {
        FlClashProfileRecord {
            id: id.to_string(),
            label: label.to_string(),
            extend_type: "script".to_string(),
            script_id: None,
            current_group_name: None,
            selected_map: HashMap::new(),
            subscription_info: None,
            last_update_date: None,
            order: None,
            has_remote_url: true,
        }
    }

    #[test]
    fn filters_info_and_exhausted_nodes_without_false_positives() {
        assert!(is_excluded_speedtest_node("剩余流量：12.3 GB"));
        assert!(is_excluded_speedtest_node("HK 专线 · 不稳定·不保证·流量用尽"));
        assert!(is_excluded_speedtest_node("套餐到期：2027-01-01"));
        assert!(is_excluded_speedtest_node("距离下次重置还有 5 天"));
        assert!(is_excluded_speedtest_node("官网: https://example.com"));
        assert!(is_excluded_speedtest_node("Notice: Please update client"));
        assert!(is_excluded_speedtest_node("Traffic left 1GB"));
        assert!(is_excluded_speedtest_node("Expire: 2027-01-01"));

        assert!(!is_excluded_speedtest_node("🇭🇰 香港真家宽 · Reality"));
        assert!(!is_excluded_speedtest_node("TW 台湾原生真家宽 · Reality"));
        assert!(!is_excluded_speedtest_node("JP 东京高速 IEPL 01"));
        assert!(!is_excluded_speedtest_node("US 洛杉矶 流量紧张"));
    }

    #[test]
    fn detects_multipliers_precisely_and_protects_version_numbers() {
        assert_eq!(parse_node_multiplier("香港 2x 专线"), Some(2.0));
        assert_eq!(parse_node_multiplier("日本 3X IEPL"), Some(3.0));
        assert_eq!(parse_node_multiplier("新加坡 1.5x BGP"), Some(1.5));
        assert_eq!(parse_node_multiplier("美国 2倍 IPLC"), Some(2.0));
        assert_eq!(parse_node_multiplier("台湾 3倍率"), Some(3.0));
        assert_eq!(parse_node_multiplier("香港 ×2"), Some(2.0));
        assert_eq!(parse_node_multiplier("香港 x2.5"), Some(2.5));
        assert_eq!(parse_node_multiplier("香港 [10x]"), Some(10.0));
        assert_eq!(parse_node_multiplier("香港 0.5x"), Some(0.5));
        assert_eq!(parse_node_multiplier("香港 1.0x"), Some(1.0));

        assert!(is_high_multiplier_node("香港 2x"));
        assert!(is_high_multiplier_node("日本 1.5倍"));
        assert!(!is_high_multiplier_node("香港 0.5x"));
        assert!(!is_high_multiplier_node("香港 1x"));
        assert!(!is_high_multiplier_node("香港 1.0x"));

        // 严禁误伤版本号、协议名、分辨率、普通数字或品牌词
        assert_eq!(parse_node_multiplier("2.0"), None);
        assert_eq!(parse_node_multiplier("某机场2.0 · 香港"), None);
        assert_eq!(parse_node_multiplier("Hysteria2 香港"), None);
        assert_eq!(parse_node_multiplier("TLS1.3 台湾"), None);
        assert_eq!(parse_node_multiplier("Fox2 美国"), None);
        assert_eq!(parse_node_multiplier("Max2 节点"), None);
        assert_eq!(parse_node_multiplier("0x2 测试"), None);
        assert_eq!(parse_node_multiplier("台湾原生家宽（3）· Reality"), None);
        assert_eq!(parse_node_multiplier("1920×1080 专线"), None);
    }

    #[test]
    fn detects_regions_accurately_without_substring_bugs() {
        assert_eq!(detect_node_region("🇭🇰 香港真家宽"), Some("HK"));
        assert_eq!(detect_node_region("hk01-bgp"), Some("HK"));
        assert_eq!(detect_node_region("TW 台湾原生家宽"), Some("TW"));
        assert_eq!(detect_node_region("tw-2 reality"), Some("TW"));
        assert_eq!(detect_node_region("🇸🇬 新加坡高速"), Some("SG"));
        assert_eq!(detect_node_region("SG_03"), Some("SG"));
        assert_eq!(detect_node_region("日本 东京 01"), Some("JP"));
        assert_eq!(detect_node_region("jp02-softbank"), Some("JP"));
        assert_eq!(detect_node_region("美国 洛杉矶"), Some("US"));
        assert_eq!(detect_node_region("us_1"), Some("US"));

        // 严禁子串误伤
        assert_eq!(detect_node_region("plus 节点"), None);
        assert_eq!(detect_node_region("focus line"), None);
        assert_eq!(detect_node_region("rus 线路"), None);
        assert_eq!(detect_node_region("平台默认"), None);
        assert_eq!(detect_node_region("后台专线"), None);
        assert_eq!(detect_node_region("日常测试"), None);
    }

    #[test]
    fn excludes_specified_profiles_and_isolates_cache_keys() {
        let profiles = vec![
            mk_profile("p1", "机场A"),
            mk_profile("p2", "机场B"),
            mk_profile("p3", "机场C"),
        ];
        let mut pool = ProxyPoolSnapshot::default();
        pool.profile_nodes.insert(
            "p1".into(),
            vec![("HK 01".into(), "[A] HK 01".into(), "vless".into())],
        );
        pool.profile_nodes.insert(
            "p2".into(),
            vec![("HK 02".into(), "[B] HK 02".into(), "vless".into())],
        );
        pool.profile_nodes.insert(
            "p3".into(),
            vec![("TW 01".into(), "[C] TW 01".into(), "vmess".into())],
        );
        let mut runtime = HashMap::new();
        runtime.insert("[A] HK 01".into(), (Some(true), Some(40)));
        runtime.insert("[B] HK 02".into(), (Some(true), Some(20)));
        runtime.insert("[C] TW 01".into(), (Some(true), Some(50)));

        let excluded = vec!["p2".to_string()];
        let cands = filter_speedtest_candidates(&profiles, &pool, &runtime, &excluded, true, None);
        assert_eq!(cands.len(), 2);
        assert!(cands.iter().all(|c| c.profile_id != "p2"));

        let k_all = compute_included_profile_ids(&profiles, &[]);
        let k_no_p2 = compute_included_profile_ids(&profiles, &excluded);
        assert_eq!(k_all, vec!["p1", "p2", "p3"]);
        assert_eq!(k_no_p2, vec!["p1", "p3"]);
        assert_ne!(k_all, k_no_p2);

        // 验证控制器缓存不会在不同订阅组合间串缓存
        let mut ctrl = SpeedtestController::default();
        let key_all = SpeedtestCacheKey {
            region: "ALL".into(),
            exclude_high_multiplier: true,
            included_profile_ids: k_all,
        };
        let key_no_p2 = SpeedtestCacheKey {
            region: "ALL".into(),
            exclude_high_multiplier: true,
            included_profile_ids: k_no_p2,
        };
        let snap = CrossSubSpeedtestProgress {
            run_id: 1,
            phase: SpeedtestPhase::Completed,
            updated_at_ms: 1000,
            ..Default::default()
        };
        ctrl.put_cached(key_all.clone(), snap, 1000);
        assert!(ctrl.get_cached(&key_all, 2000).is_some());
        assert!(ctrl.get_cached(&key_no_p2, 2000).is_none());
    }

    #[test]
    fn balanced_sampling_prevents_single_profile_monopoly() {
        let mut nodes = Vec::new();
        for i in 1..=10u32 {
            nodes.push(SpeedtestCandidate {
                profile_id: "p_fast".into(),
                profile_name: "FastSub".into(),
                node_name: format!("HK-{i}"),
                kernel_name: format!("[F] HK-{i}"),
                protocol: "vless".into(),
                region: Some("HK".into()),
                multiplier: None,
                latency_ms: 10 + i,
            });
        }
        for i in 1..=4u32 {
            nodes.push(SpeedtestCandidate {
                profile_id: "p_mid".into(),
                profile_name: "MidSub".into(),
                node_name: format!("TW-{i}"),
                kernel_name: format!("[M] TW-{i}"),
                protocol: "vless".into(),
                region: Some("TW".into()),
                multiplier: None,
                latency_ms: 80 + i,
            });
        }
        for i in 1..=4u32 {
            nodes.push(SpeedtestCandidate {
                profile_id: "p_slow".into(),
                profile_name: "SlowSub".into(),
                node_name: format!("JP-{i}"),
                kernel_name: format!("[S] JP-{i}"),
                protocol: "trojan".into(),
                region: Some("JP".into()),
                multiplier: None,
                latency_ms: 120 + i,
            });
        }

        let picked = select_balanced_top_candidates(nodes, 8);
        assert_eq!(picked.len(), 8);
        assert!(picked.iter().filter(|c| c.profile_id == "p_fast").count() >= 2);
        assert!(picked.iter().filter(|c| c.profile_id == "p_mid").count() >= 2);
        assert!(picked.iter().filter(|c| c.profile_id == "p_slow").count() >= 2);
    }

    #[test]
    fn throughput_calculation_and_cancel_token_behave_correctly() {
        assert_eq!(compute_effective_throughput(0, 0, 500, 500), 0);
        // 剔除首包 100KB，剩下 5MB 在 1000ms 内完成 => 约 5 MB/s
        let steady = compute_effective_throughput(5_100_000, 100_000, 1000, 1400);
        assert_eq!(steady, 5_000_000);
        // 极短单包回退总时长防虚高
        let single_burst = compute_effective_throughput(200_000, 200_000, 5, 250);
        assert_eq!(single_burst, 800_000);

        let token = SpeedtestCancelToken::default();
        assert!(!token.is_cancelled());
        token.cancel();
        assert!(token.is_cancelled());
    }
}
