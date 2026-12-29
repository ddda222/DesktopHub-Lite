//! FlClash / Mihomo 代理出口可视化管理、本机回环 HTTP 规则源与脚本安全挂载。
//!
//! 职责边界：
//! - 只读发现 FlClash 配置（`shared_preferences.json` 与 `database.sqlite`），绝不写锁数据库，
//!   绝不把 Mihomo 控制密钥写入日志或暴露给前端。
//! - 维护结构化分流规则（严格区分「域名/网站」与「应用/进程」两类），持久化于
//!   DesktopHub-Lite 数据目录 `flclash_routing.json`。
//! - 在 `127.0.0.1:<port>`（默认 `47891`）提供极简异步 HTTP/1.1 classical YAML 规则源，
//!   绕开 FlClash 对本地文件 rule-provider 的路径改写限制。
//! - 封装 Mihomo REST API（版本、策略组、活跃连接聚合、规则热重载、断开旧连接）与
//!   Windows 最近非自身前台应用进程追踪。
//! - 提供安全、幂等、可备份恢复的 FlClash JS 脚本一次性导入与动态挂载。

mod commands;
mod discovery;
mod health;
mod model;
mod pool_script;
mod rules;
mod runtime;
mod speedtest;
#[cfg(test)]
mod tests;

pub use commands::*;
pub use discovery::*;
pub use health::*;
pub use model::*;
pub use pool_script::*;
pub use rules::*;
pub use runtime::*;
pub use speedtest::*;

pub(crate) use discovery::discover_local_proxy_endpoint;
#[cfg(windows)]
pub(crate) use runtime::process_name_for_pid;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::Mutex;

pub const ROUTING_FILE: &str = "flclash_routing.json";
pub const SUB_OVERRIDES_FILE: &str = "flclash_sub_overrides.json";
pub const HUB_CONFIG_FILE: &str = "desktophub-flclash-hub.yaml";
pub const SCHEMA_VERSION: u32 = 1;
pub const DEFAULT_LISTEN_PORT: u16 = 47891;
pub const HOOK_START_MARKER: &str = "// >>> DHL-ROUTING-START";
pub const HOOK_END_MARKER: &str = "// <<< DHL-ROUTING-END";
pub const NOOP_DOMAIN_RULE: &str = "DOMAIN,dhl-noop.invalid";
pub const UNIVERSAL_PROVIDER_NAME: &str = "dhl_all_profiles";
pub const DEFAULT_OUTLET_GROUP: &str = "dhl_default";
pub const SPEEDTEST_OUTLET_GROUP: &str = "dhl_speedtest";
pub const SPEEDTEST_HOSTS: [&str; 3] = [
    "speed.cloudflare.com",
    "cachefly.cachefly.net",
    "proof.ovh.net",
];
pub const SPEEDTEST_PROGRESS_EVENT: &str = "routing:speedtest-progress";
pub const SLOT_COUNT: usize = 16;
pub const SLOT_NAMES: [&str; SLOT_COUNT] = [
    "dhl_slot_01",
    "dhl_slot_02",
    "dhl_slot_03",
    "dhl_slot_04",
    "dhl_slot_05",
    "dhl_slot_06",
    "dhl_slot_07",
    "dhl_slot_08",
    "dhl_slot_09",
    "dhl_slot_10",
    "dhl_slot_11",
    "dhl_slot_12",
    "dhl_slot_13",
    "dhl_slot_14",
    "dhl_slot_15",
    "dhl_slot_16",
];

/// 判断名称是否属于通用跨配置架构保留的逻辑出口槽（`dhl_default` / `dhl_slot_01..16`）。
pub fn is_universal_slot_name(name: &str) -> bool {
    let t = name.trim();
    t == DEFAULT_OUTLET_GROUP || SLOT_NAMES.iter().any(|s| *s == t)
}

/// 判断名称是否为仅供跨订阅测速使用的内部隔离出口组（不暴露在日常 16 槽位与策略组列表中）。
pub fn is_internal_speedtest_group(name: &str) -> bool {
    name.trim() == SPEEDTEST_OUTLET_GROUP
}

/// 判断名称是否属于 DesktopHub-Lite 托管的内部策略组（通用槽位 + 隔离测速组）。
pub fn is_dhl_managed_group(name: &str) -> bool {
    is_universal_slot_name(name) || is_internal_speedtest_group(name)
}

/// 返回通用零硬编码架构下的 19 个恒定目标（防止超出内核目标数预算）。
#[allow(dead_code)]
pub fn universal_fixed_targets() -> Vec<&'static str> {
    let mut out = Vec::with_capacity(3 + SLOT_COUNT);
    out.push("DIRECT");
    out.push("REJECT");
    out.push(DEFAULT_OUTLET_GROUP);
    out.extend(SLOT_NAMES.iter().copied());
    out
}

/// 域名分层优先级顺序（自高到低）：
/// `dom-exact`（精确匹配）> `dom-p3..p1`（按祖先覆盖深度）> `dom`（全量兜底 + 向后兼容旧脚本）。
pub const DOMAIN_TIER_KINDS: [&str; 5] = ["dom-exact", "dom-p3", "dom-p2", "dom-p1", "dom"];


/// 推送给主窗口的分流健康与请求报错事件名。
pub const ROUTING_HEALTH_EVENT: &str = "flclash-routing-health";

/// 节点池轻量 mtime 指纹缓存（避免无变化时重复读盘解析 YAML）。
#[derive(Clone, Default)]
pub struct ProxyPoolCache {
    fingerprint: Vec<(PathBuf, u64, u64)>,
    snapshot: ProxyPoolSnapshot,
}

/// 运行期共享状态：持有配置镜像、规则源监听状态、最近前台应用进程记录、只读流量账本与报错监控。
pub struct FlClashState {
    pub config: Mutex<FlClashRoutingConfig>,
    pub server_running: AtomicBool,
    pub server_port: Mutex<u16>,
    pub server_error: Mutex<Option<String>>,
    /// 最近使用过的非 DesktopHub-Lite 前台应用进程名（下标 0 为最近）。
    pub recent_foreground_apps: Mutex<Vec<String>>,
    /// 代理出口只读流量增量累计账本（默认关闭，仅用户开启后采样）。
    pub traffic: Mutex<crate::flclash_traffic::TrafficLedger>,
    /// 按连接增量计算的实时下载速率追踪器（供流量图表与收起态芯片复用）。
    pub download_tracker: Mutex<crate::flclash_traffic::DownloadSpeedTracker>,
    /// 代理与控制面报错有界环形缓冲（最多保留 20 条）。
    pub error_monitor: Mutex<ProxyErrorMonitor>,
    /// 最近一次计算的分流健康快照缓存。
    pub last_health: Mutex<Option<RoutingHealthSnapshot>>,
    /// 上一次向前端推送的健康告警签名（仅变化或有新错误时推送）。
    pub health_alert_sig: Mutex<String>,
    /// 全配置聚合节点池缓存（基于 sqlite + wal + yaml mtime/len 指纹）。
    pub pool_cache: Mutex<ProxyPoolCache>,
    /// 按需高速下载探测异步任务是否运行中（避免重复并发探测）。
    pub download_probe_running: AtomicBool,
    /// 最近一次遥测检测到整机高下行网速的时间戳（Unix 毫秒）。
    pub last_high_net_ms: AtomicU64,
    /// 最近一次按需探测连接 FlClash 失败的时间戳（用于 10 秒退避）。
    pub last_probe_fail_ms: AtomicU64,
    /// DesktopHub 自有订阅流量/更新时间覆盖表（仅在比 FlClash SQLite 更新时生效）。
    pub subscription_overrides: Mutex<HashMap<String, ProfileSubscriptionOverride>>,
    /// 跨全订阅真带宽测速控制器（活动取消令牌、临时借用槽位、短期缓存与延迟复用缓存）。
    pub speedtest_ctrl: Mutex<SpeedtestController>,
    http: reqwest::Client,
    /// 无总超时长连接客户端（仅用于 Mihomo `/logs?level=warning` 阻塞流式订阅）。
    stream_http: reqwest::Client,
}

impl FlClashState {
    pub fn load(store: &crate::storage::Store) -> Self {
        let routing_exists = store.root().join(ROUTING_FILE).exists();
        let mut config: FlClashRoutingConfig = store.read(ROUTING_FILE).unwrap_or_default();
        if !routing_exists {
            let _ = ensure_gmail_routing_rule(&mut config);
        }
        // 启动时自动对内存镜像执行确定性槽位对账（不主动覆写用户磁盘文件）
        let _ = sync_slot_bindings(&mut config);
        let port = config.listen_port;
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(3))
            .no_proxy()
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let stream_http = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(3))
            .no_proxy()
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let mut traffic = crate::flclash_traffic::TrafficLedger::default();
        traffic.set_recording(true, crate::flclash_traffic::now_unix_ms());
        let sub_overrides: HashMap<String, ProfileSubscriptionOverride> =
            store.read(SUB_OVERRIDES_FILE).unwrap_or_default();
        Self {
            config: Mutex::new(config),
            server_running: AtomicBool::new(false),
            server_port: Mutex::new(port),
            server_error: Mutex::new(None),
            recent_foreground_apps: Mutex::new(Vec::new()),
            traffic: Mutex::new(traffic),
            download_tracker: Mutex::new(crate::flclash_traffic::DownloadSpeedTracker::default()),
            error_monitor: Mutex::new(ProxyErrorMonitor::default()),
            last_health: Mutex::new(None),
            health_alert_sig: Mutex::new(String::new()),
            pool_cache: Mutex::new(ProxyPoolCache::default()),
            download_probe_running: AtomicBool::new(false),
            last_high_net_ms: AtomicU64::new(0),
            last_probe_fail_ms: AtomicU64::new(0),
            subscription_overrides: Mutex::new(sub_overrides),
            speedtest_ctrl: Mutex::new(SpeedtestController::default()),
            http,
            stream_http,
        }
    }

    /// 读取当前跨订阅测速临时借用的空闲槽位名（仅热升级兼容模式 B 期间有值）。
    pub(super) fn get_borrowed_speedtest_slot(&self) -> Option<String> {
        self.speedtest_ctrl
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .borrowed_slot
            .clone()
    }

    /// 仅当自有覆盖表中的更新时间比 FlClash SQLite 更新时，合并流量与更新时间到内存快照。
    pub(super) fn apply_subscription_overrides(&self, discovery: &mut FlClashDiscovery) {
        let overrides = self
            .subscription_overrides
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if overrides.is_empty() {
            return;
        }
        let active_id = discovery.current_profile_id.clone();
        for prof in &mut discovery.all_profiles {
            if let Some(ov) = overrides.get(&prof.id) {
                let db_ts = prof.last_update_date.unwrap_or(0);
                // 兼容 FlClash 可能使用毫秒或秒时间戳
                let db_ms = if db_ts > 0 && db_ts < 10_000_000_000 {
                    db_ts * 1000
                } else {
                    db_ts
                };
                if ov.last_update_date >= db_ms {
                    prof.last_update_date = Some(ov.last_update_date);
                    if ov.subscription_info.is_some() {
                        prof.subscription_info = ov.subscription_info.clone();
                    }
                    if active_id.as_deref() == Some(prof.id.as_str()) {
                        discovery.profile_subscription_info = prof.subscription_info.clone();
                    }
                }
            }
        }
    }

    /// 获取全配置聚合节点池（带 mtime/size 指纹缓存；`force=true` 时强制重扫磁盘）。
    pub fn get_proxy_pool(
        &self,
        discovery: &FlClashDiscovery,
        force: bool,
    ) -> ProxyPoolSnapshot {
        let mut fp = Vec::new();
        let mut push_meta = |p: PathBuf| {
            if let Ok(meta) = std::fs::metadata(&p) {
                let mtime_ms = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                fp.push((p, mtime_ms, meta.len()));
            }
        };
        push_meta(discovery.data_dir.join("database.sqlite"));
        push_meta(discovery.data_dir.join("database.sqlite-wal"));
        for prof in &discovery.all_profiles {
            push_meta(discovery.data_dir.join("profiles").join(format!("{}.yaml", prof.id)));
            let prov_dir = discovery
                .data_dir
                .join("profiles")
                .join("providers")
                .join(&prof.id)
                .join("proxies");
            if let Ok(entries) = std::fs::read_dir(&prov_dir) {
                for entry in entries.filter_map(Result::ok) {
                    let path = entry.path();
                    if path.is_file() {
                        push_meta(path);
                    }
                }
            }
        }
        fp.sort_by(|a, b| a.0.cmp(&b.0));

        if !force {
            let guard = self.pool_cache.lock().unwrap_or_else(|e| e.into_inner());
            if !guard.fingerprint.is_empty() && guard.fingerprint == fp {
                return guard.snapshot.clone();
            }
        }

        let built = build_proxy_pool_from_dir(&discovery.data_dir, &discovery.all_profiles);
        let mut guard = self.pool_cache.lock().unwrap_or_else(|e| e.into_inner());
        guard.fingerprint = fp;
        guard.snapshot = built.clone();
        built
    }

    /// 将尚未过期的实时下载速率注入流量快照（超过 10 秒自动归零避免旧值残留）。
    pub(crate) fn attach_download_metrics(
        &self,
        snap: &mut crate::flclash_traffic::TrafficSnapshot,
    ) {
        let now_ms = crate::flclash_traffic::now_unix_ms();
        let speed = self
            .download_tracker
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .snapshot();
        if speed.updated_at_ms > 0 && now_ms.saturating_sub(speed.updated_at_ms) <= 10_000 {
            snap.current_download_bps = speed.total_download_bps;
            snap.current_upload_bps = speed.total_upload_bps;
            snap.active_downloads = speed.apps;
        } else {
            snap.current_download_bps = 0;
            snap.current_upload_bps = 0;
            snap.active_downloads.clear();
        }
    }

    pub fn config_snapshot(&self) -> FlClashRoutingConfig {
        self.config
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn recent_foreground_snapshot(&self) -> Vec<String> {
        self.recent_foreground_apps
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub(crate) fn record_foreground_process(&self, process_name: String) {
        let clean = normalize_process_name(&process_name);
        if clean.is_empty() {
            return;
        }
        let lower = clean.to_ascii_lowercase();
        // 跳过自身以及无意义的桌面壳弹层进程
        if lower.contains("desktophub-lite")
            || matches!(
                lower.as_str(),
                "shellexperiencehost.exe"
                    | "searchhost.exe"
                    | "startmenuexperiencehost.exe"
                    | "lockapp.exe"
                    | "taskhostw.exe"
                    | "applicationframehost.exe"
            )
        {
            return;
        }
        let mut guard = self
            .recent_foreground_apps
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(pos) = guard.iter().position(|p| p.eq_ignore_ascii_case(&clean)) {
            if pos == 0 {
                return;
            }
            guard.remove(pos);
        }
        guard.insert(0, clean);
        guard.truncate(6);
    }
}
