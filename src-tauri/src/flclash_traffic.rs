//! FlClash / Mihomo 代理出口流量只读观测、增量累计与 Agent 规则优化脱敏报告导出。
//!
//! 边界与安全约束：
//! - 仅从 Mihomo `/connections` 接口只读采集已进入代理引擎的连接元数据与字节计数，
//!   不安装 WFP/WinDivert/TUN 驱动，不修改任何代理转发路径；
//! - 严禁记录或导出请求正文、Cookie、Authorization、完整 URL query、controller 密钥；
//! - 所有主机名均做规范化与私有 IP 脱敏，生成的 Markdown/JSON 报告可直接发送给 AI Agent
//!   辅助分析分流规则，不自动写入或修改任何 FlClash 规则。

use std::{
    collections::{HashMap, HashSet},
    fs,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};

use crate::flclash::FlClashRoutingConfig;

fn format_target_display(target: &str) -> String {
    match target {
        "DIRECT" => "直连 (DIRECT)".into(),
        "REJECT" => "拒绝 (REJECT)".into(),
        other => other.to_string(),
    }
}

pub const TRAFFIC_SCHEMA_VERSION: u32 = 1;
/// 高速下载应用识别默认阈值（2 MiB/s）。
pub const HIGH_SPEED_DOWNLOAD_THRESHOLD_BPS: u64 = 2 * 1024 * 1024;
/// 整机下行达到该阈值时按需唤醒按应用速率探测（1.8 MiB/s）。
pub const TELEMETRY_DOWNLOAD_WAKE_BPS: u64 = (18 * 1024 * 1024) / 10;
/// 整机下行低于该阈值持续约 3 秒后自动休眠探测（1.5 MiB/s）。
pub const TELEMETRY_DOWNLOAD_SLEEP_BPS: u64 = (15 * 1024 * 1024) / 10;
/// 推送给主胶囊窗口的实时高速下载应用事件名。
pub const ACTIVE_DOWNLOADS_EVENT: &str = "flclash-active-downloads";
/// 速率采样允许的最小/最大有效间隔（毫秒），防止并发抖动与休眠跨度虚算。
const SPEED_SAMPLE_MIN_DT_MS: u64 = 200;
const SPEED_SAMPLE_MAX_DT_MS: u64 = 10_000;
const MAX_ACTIVE_DOWNLOAD_APPS: usize = 5;
const MAX_TRACKED_DOMAINS: usize = 500;
const MAX_TRACKED_APPS: usize = 200;
const MAX_TRACKED_OUTLETS: usize = 100;
const MAX_TRACKED_RULES: usize = 200;

/// 单条 Mihomo 活跃连接流量样本（纯只读观测字段）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FlowConnectionSample {
    pub id: String,
    pub host: String,
    pub process: String,
    pub network: String,
    pub rule: String,
    pub rule_payload: String,
    pub target: String,
    pub upload: u64,
    pub download: u64,
    pub has_byte_fields: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrafficOutletStat {
    pub target: String,
    pub upload_bytes: u64,
    pub download_bytes: u64,
    pub total_bytes: u64,
    pub share_percent: f64,
    pub connection_count: u64,
    pub top_domains: Vec<String>,
    pub top_apps: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrafficDomainStat {
    pub domain: String,
    pub target: String,
    pub matched_rule: String,
    pub upload_bytes: u64,
    pub download_bytes: u64,
    pub total_bytes: u64,
    pub connection_count: u64,
    pub processes: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrafficAppStat {
    pub process_name: String,
    pub target: String,
    pub upload_bytes: u64,
    pub download_bytes: u64,
    pub total_bytes: u64,
    pub connection_count: u64,
    pub top_domains: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrafficRuleStat {
    pub matched_rule: String,
    pub target: String,
    pub upload_bytes: u64,
    pub download_bytes: u64,
    pub total_bytes: u64,
    pub connection_count: u64,
}

/// 实时高速下载应用条目（按增量字节 / Δt 计算得出）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ActiveDownloadApp {
    pub process_name: String,
    pub display_name: String,
    pub download_bytes_per_sec: u64,
    pub upload_bytes_per_sec: u64,
    pub exit_target: String,
    pub connection_count: u64,
}

/// 推送给前端的活跃高速下载应用实时快照。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ActiveDownloadsSnapshot {
    pub threshold_bps: u64,
    pub total_download_bps: u64,
    pub total_upload_bps: u64,
    pub updated_at_ms: u64,
    pub apps: Vec<ActiveDownloadApp>,
}

impl Default for ActiveDownloadsSnapshot {
    fn default() -> Self {
        Self {
            threshold_bps: HIGH_SPEED_DOWNLOAD_THRESHOLD_BPS,
            total_download_bps: 0,
            total_upload_bps: 0,
            updated_at_ms: 0,
            apps: Vec::new(),
        }
    }
}

/// 前端展示与 JSON 导出共用的只读流量聚合快照。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrafficSnapshot {
    pub schema_version: u32,
    pub recording: bool,
    pub bytes_supported: bool,
    pub started_at_ms: Option<u64>,
    pub last_sample_at_ms: Option<u64>,
    pub sample_count: u64,
    pub total_upload_bytes: u64,
    pub total_download_bytes: u64,
    pub total_bytes: u64,
    pub total_connections: u64,
    #[serde(default)]
    pub current_download_bps: u64,
    #[serde(default)]
    pub current_upload_bps: u64,
    #[serde(default)]
    pub active_downloads: Vec<ActiveDownloadApp>,
    pub scope_note: String,
    pub outlets: Vec<TrafficOutletStat>,
    pub top_domains: Vec<TrafficDomainStat>,
    pub top_apps: Vec<TrafficAppStat>,
    pub top_rules: Vec<TrafficRuleStat>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrafficReportExportResult {
    pub format: String,
    pub markdown: String,
    pub json_text: String,
    pub saved_path: Option<String>,
    pub copied_to_clipboard: bool,
    pub message: String,
}

#[derive(Clone, Debug, Default)]
struct OutletBucket {
    upload: u64,
    download: u64,
    connections: u64,
    domain_bytes: HashMap<String, u64>,
    app_bytes: HashMap<String, u64>,
}

#[derive(Clone, Debug, Default)]
struct DomainBucket {
    target: String,
    matched_rule: String,
    upload: u64,
    download: u64,
    connections: u64,
    processes: HashSet<String>,
}

#[derive(Clone, Debug, Default)]
struct AppBucket {
    target_bytes: HashMap<String, u64>,
    upload: u64,
    download: u64,
    connections: u64,
    domain_bytes: HashMap<String, u64>,
}

#[derive(Clone, Debug, Default)]
struct RuleBucket {
    target: String,
    upload: u64,
    download: u64,
    connections: u64,
}

/// 内存态增量流量账本：基于连接 `id` 的 `(upload, download)` 差值累计，
/// 避免活跃连接重复计数，也不会丢失已关闭连接的已发生流量。
#[derive(Debug, Default)]
pub struct TrafficLedger {
    recording: bool,
    bytes_supported: bool,
    started_at_ms: Option<u64>,
    last_sample_at_ms: Option<u64>,
    sample_count: u64,
    total_upload: u64,
    total_download: u64,
    total_connections: u64,
    seen_conns: HashMap<String, (u64, u64)>,
    outlets: HashMap<String, OutletBucket>,
    domains: HashMap<String, DomainBucket>,
    apps: HashMap<String, AppBucket>,
    rules: HashMap<String, RuleBucket>,
}

impl TrafficLedger {
    pub fn is_recording(&self) -> bool {
        self.recording
    }

    pub fn set_recording(&mut self, enabled: bool, now_ms: u64) {
        self.recording = enabled;
        if enabled && self.started_at_ms.is_none() {
            self.started_at_ms = Some(now_ms);
        }
        if !enabled {
            // 暂停时清空活跃连接基线，恢复后避免把暂停期间的跨度误算为瞬时增量
            self.seen_conns.clear();
        }
    }

    pub fn reset(&mut self, now_ms: u64) {
        let was_recording = self.recording;
        *self = Self::default();
        self.recording = was_recording;
        if was_recording {
            self.started_at_ms = Some(now_ms);
        }
    }

    /// 吸收一次 `/connections` 只读快照并增量累计。
    pub fn ingest(&mut self, samples: &[FlowConnectionSample], now_ms: u64) {
        if !self.recording {
            return;
        }
        if self.started_at_ms.is_none() {
            self.started_at_ms = Some(now_ms);
        }
        self.last_sample_at_ms = Some(now_ms);
        self.sample_count = self.sample_count.saturating_add(1);

        let mut active_ids = HashSet::with_capacity(samples.len());

        for c in samples {
            if c.has_byte_fields || c.upload > 0 || c.download > 0 {
                self.bytes_supported = true;
            }
            let conn_id = if c.id.is_empty() {
                format!("{}|{}|{}", c.process, c.host, c.target)
            } else {
                c.id.clone()
            };
            active_ids.insert(conn_id.clone());

            let (is_new, delta_up, delta_down) = match self.seen_conns.get(&conn_id).copied() {
                Some((prev_up, prev_down)) => {
                    let du = if c.upload >= prev_up {
                        c.upload - prev_up
                    } else {
                        c.upload
                    };
                    let dd = if c.download >= prev_down {
                        c.download - prev_down
                    } else {
                        c.download
                    };
                    (false, du, dd)
                }
                None => (true, c.upload, c.download),
            };
            self.seen_conns.insert(conn_id, (c.upload, c.download));

            let delta_total = delta_up.saturating_add(delta_down);
            self.total_upload = self.total_upload.saturating_add(delta_up);
            self.total_download = self.total_download.saturating_add(delta_down);
            if is_new {
                self.total_connections = self.total_connections.saturating_add(1);
            }

            let target = if c.target.trim().is_empty() {
                "DIRECT".to_string()
            } else {
                c.target.trim().to_string()
            };
            let host = sanitize_host(&c.host);
            let process = sanitize_process(&c.process);
            let matched_rule = format_rule_label(&c.rule, &c.rule_payload);

            // 1. 按出口累计
            if self.outlets.contains_key(&target) || self.outlets.len() < MAX_TRACKED_OUTLETS {
                let ob = self.outlets.entry(target.clone()).or_default();
                ob.upload = ob.upload.saturating_add(delta_up);
                ob.download = ob.download.saturating_add(delta_down);
                if is_new {
                    ob.connections = ob.connections.saturating_add(1);
                }
                if !host.is_empty() && (ob.domain_bytes.contains_key(&host) || ob.domain_bytes.len() < 120) {
                    let e = ob.domain_bytes.entry(host.clone()).or_insert(0);
                    *e = e.saturating_add(delta_total.max(if is_new { 1 } else { 0 }));
                }
                if !process.is_empty() && (ob.app_bytes.contains_key(&process) || ob.app_bytes.len() < 80) {
                    let e = ob.app_bytes.entry(process.clone()).or_insert(0);
                    *e = e.saturating_add(delta_total.max(if is_new { 1 } else { 0 }));
                }
            }

            // 2. 按域名 + 出口累计
            if !host.is_empty() {
                let dom_key = format!("{host}||{target}");
                if self.domains.contains_key(&dom_key) || self.domains.len() < MAX_TRACKED_DOMAINS {
                    let db = self.domains.entry(dom_key).or_insert_with(|| DomainBucket {
                        target: target.clone(),
                        matched_rule: matched_rule.clone(),
                        ..Default::default()
                    });
                    db.upload = db.upload.saturating_add(delta_up);
                    db.download = db.download.saturating_add(delta_down);
                    if is_new {
                        db.connections = db.connections.saturating_add(1);
                    }
                    if !matched_rule.is_empty() && db.matched_rule == "默认" {
                        db.matched_rule = matched_rule.clone();
                    }
                    if !process.is_empty() && db.processes.len() < 8 {
                        db.processes.insert(process.clone());
                    }
                }
            }

            // 3. 按应用进程累计
            if !process.is_empty() {
                if self.apps.contains_key(&process) || self.apps.len() < MAX_TRACKED_APPS {
                    let ab = self.apps.entry(process.clone()).or_default();
                    ab.upload = ab.upload.saturating_add(delta_up);
                    ab.download = ab.download.saturating_add(delta_down);
                    if is_new {
                        ab.connections = ab.connections.saturating_add(1);
                    }
                    let tb = ab.target_bytes.entry(target.clone()).or_insert(0);
                    *tb = tb.saturating_add(delta_total.max(if is_new { 1 } else { 0 }));
                    if !host.is_empty() && (ab.domain_bytes.contains_key(&host) || ab.domain_bytes.len() < 60) {
                        let db = ab.domain_bytes.entry(host.clone()).or_insert(0);
                        *db = db.saturating_add(delta_total.max(if is_new { 1 } else { 0 }));
                    }
                }
            }

            // 4. 按命中规则 + 出口累计
            let rule_key = format!("{matched_rule}||{target}");
            if self.rules.contains_key(&rule_key) || self.rules.len() < MAX_TRACKED_RULES {
                let rb = self.rules.entry(rule_key).or_insert_with(|| RuleBucket {
                    target: target.clone(),
                    ..Default::default()
                });
                rb.upload = rb.upload.saturating_add(delta_up);
                rb.download = rb.download.saturating_add(delta_down);
                if is_new {
                    rb.connections = rb.connections.saturating_add(1);
                }
            }
        }

        // 清理已结束的连接基线，保持内存有界
        self.seen_conns.retain(|id, _| active_ids.contains(id));
    }

    pub fn snapshot(&self) -> TrafficSnapshot {
        let total_bytes = self.total_upload.saturating_add(self.total_download);

        let mut outlets: Vec<TrafficOutletStat> = self
            .outlets
            .iter()
            .map(|(target, b)| {
                let tb = b.upload.saturating_add(b.download);
                let share = if total_bytes > 0 {
                    ((tb as f64 / total_bytes as f64) * 1000.0).round() / 10.0
                } else if self.total_connections > 0 {
                    ((b.connections as f64 / self.total_connections as f64) * 1000.0).round() / 10.0
                } else {
                    0.0
                };
                TrafficOutletStat {
                    target: target.clone(),
                    upload_bytes: b.upload,
                    download_bytes: b.download,
                    total_bytes: tb,
                    share_percent: share,
                    connection_count: b.connections,
                    top_domains: top_keys_by_weight(&b.domain_bytes, 5),
                    top_apps: top_keys_by_weight(&b.app_bytes, 5),
                }
            })
            .collect();
        outlets.sort_by(|a, b| {
            b.total_bytes
                .cmp(&a.total_bytes)
                .then_with(|| b.connection_count.cmp(&a.connection_count))
                .then_with(|| a.target.cmp(&b.target))
        });

        let mut top_domains: Vec<TrafficDomainStat> = self
            .domains
            .iter()
            .map(|(key, b)| {
                let domain = key.split("||").next().unwrap_or_default().to_string();
                let mut procs: Vec<String> = b.processes.iter().cloned().collect();
                procs.sort();
                TrafficDomainStat {
                    domain,
                    target: b.target.clone(),
                    matched_rule: b.matched_rule.clone(),
                    upload_bytes: b.upload,
                    download_bytes: b.download,
                    total_bytes: b.upload.saturating_add(b.download),
                    connection_count: b.connections,
                    processes: procs,
                }
            })
            .collect();
        top_domains.sort_by(|a, b| {
            b.total_bytes
                .cmp(&a.total_bytes)
                .then_with(|| b.connection_count.cmp(&a.connection_count))
                .then_with(|| a.domain.cmp(&b.domain))
        });
        top_domains.truncate(50);

        let mut top_apps: Vec<TrafficAppStat> = self
            .apps
            .iter()
            .map(|(proc_name, b)| {
                let primary_target = b
                    .target_bytes
                    .iter()
                    .max_by(|a, c| a.1.cmp(c.1).then_with(|| c.0.cmp(a.0)))
                    .map(|(k, _)| k.clone())
                    .unwrap_or_else(|| "DIRECT".into());
                TrafficAppStat {
                    process_name: proc_name.clone(),
                    target: primary_target,
                    upload_bytes: b.upload,
                    download_bytes: b.download,
                    total_bytes: b.upload.saturating_add(b.download),
                    connection_count: b.connections,
                    top_domains: top_keys_by_weight(&b.domain_bytes, 5),
                }
            })
            .collect();
        top_apps.sort_by(|a, b| {
            b.total_bytes
                .cmp(&a.total_bytes)
                .then_with(|| b.connection_count.cmp(&a.connection_count))
                .then_with(|| a.process_name.cmp(&b.process_name))
        });
        top_apps.truncate(30);

        let mut top_rules: Vec<TrafficRuleStat> = self
            .rules
            .iter()
            .map(|(key, b)| {
                let matched_rule = key.split("||").next().unwrap_or_default().to_string();
                TrafficRuleStat {
                    matched_rule,
                    target: b.target.clone(),
                    upload_bytes: b.upload,
                    download_bytes: b.download,
                    total_bytes: b.upload.saturating_add(b.download),
                    connection_count: b.connections,
                }
            })
            .collect();
        top_rules.sort_by(|a, b| {
            b.total_bytes
                .cmp(&a.total_bytes)
                .then_with(|| b.connection_count.cmp(&a.connection_count))
                .then_with(|| a.matched_rule.cmp(&b.matched_rule))
        });
        top_rules.truncate(30);

        TrafficSnapshot {
            schema_version: TRAFFIC_SCHEMA_VERSION,
            recording: self.recording,
            bytes_supported: self.bytes_supported,
            started_at_ms: self.started_at_ms,
            last_sample_at_ms: self.last_sample_at_ms,
            sample_count: self.sample_count,
            total_upload_bytes: self.total_upload,
            total_download_bytes: self.total_download,
            total_bytes,
            total_connections: self.total_connections,
            current_download_bps: 0,
            current_upload_bps: 0,
            active_downloads: Vec::new(),
            scope_note: "仅统计经过 FlClash / Mihomo 代理引擎的连接，不含绕过代理的系统直连流量，已脱敏（不含正文/Cookie/URL 参数）".into(),
            outlets,
            top_domains,
            top_apps,
            top_rules,
        }
    }
}

pub fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn top_keys_by_weight(map: &HashMap<String, u64>, limit: usize) -> Vec<String> {
    let mut pairs: Vec<(&String, &u64)> = map.iter().collect();
    pairs.sort_by(|a, b| b.1.cmp(a.1).then_with(|| a.0.cmp(b.0)));
    pairs.into_iter().take(limit).map(|(k, _)| k.clone()).collect()
}

/// 脱敏主机名：剥离协议/认证/路径/query/端口；对私有局域网 IP 与公网 IP 掩码化，保留域名供分流优化。
pub fn sanitize_host(raw: &str) -> String {
    let mut s = raw.trim().to_ascii_lowercase();
    if s.is_empty() {
        return String::new();
    }
    if let Some(pos) = s.find("://") {
        s = s[pos + 3..].to_string();
    }
    if let Some(pos) = s.find('@') {
        s = s[pos + 1..].to_string();
    }
    for delim in ['/', '?', '#'] {
        if let Some(pos) = s.find(delim) {
            s.truncate(pos);
        }
    }
    // 去掉 IPv4/域名末尾端口
    if !s.starts_with('[') {
        if let Some((host_part, port_part)) = s.rsplit_once(':') {
            if port_part.chars().all(|ch| ch.is_ascii_digit()) {
                s = host_part.to_string();
            }
        }
    }
    let clean = s.trim_matches('.').trim().to_string();
    if clean.is_empty() {
        return String::new();
    }
    if let Ok(ip) = clean.parse::<std::net::IpAddr>() {
        return match ip {
            std::net::IpAddr::V4(v4) => {
                if v4.is_private() || v4.is_loopback() || v4.is_link_local() {
                    "[LAN-IP]".into()
                } else {
                    let oct = v4.octets();
                    format!("{}.{}.x.x", oct[0], oct[1])
                }
            }
            std::net::IpAddr::V6(v6) => {
                if v6.is_loopback() {
                    "[LAN-IP]".into()
                } else {
                    "[IPv6]".into()
                }
            }
        };
    }
    clean
}

fn sanitize_process(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    // 仅保留进程文件名，绝不暴露本地用户目录路径
    trimmed
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(trimmed)
        .trim()
        .to_string()
}

/// 将原始进程名映射为更易读的简称（剥离路径、常见应用映射、未知进程去 `.exe` 后缀）。
pub fn format_friendly_app_name(raw: &str) -> String {
    let clean = sanitize_process(raw);
    if clean.is_empty() {
        return "未知应用".into();
    }
    let lower = clean.to_ascii_lowercase();
    let mapped = match lower.as_str() {
        "chrome.exe" => Some("Chrome"),
        "msedge.exe" => Some("Edge"),
        "firefox.exe" => Some("Firefox"),
        "brave.exe" => Some("Brave"),
        "arc.exe" => Some("Arc"),
        "opera.exe" => Some("Opera"),
        "wechat.exe" | "weixin.exe" => Some("微信"),
        "qq.exe" => Some("QQ"),
        "tim.exe" => Some("TIM"),
        "telegram.exe" => Some("Telegram"),
        "discord.exe" => Some("Discord"),
        "steam.exe" | "steamwebhelper.exe" => Some("Steam"),
        "epicgameslauncher.exe" => Some("Epic"),
        "battle.net.exe" => Some("Battle.net"),
        "code.exe" => Some("VS Code"),
        "cursor.exe" => Some("Cursor"),
        "windsurf.exe" => Some("Windsurf"),
        "idea64.exe" => Some("IntelliJ"),
        "pycharm64.exe" => Some("PyCharm"),
        "webstorm64.exe" => Some("WebStorm"),
        "clion64.exe" => Some("CLion"),
        "goland64.exe" => Some("GoLand"),
        "rider64.exe" => Some("Rider"),
        "rustrover64.exe" => Some("RustRover"),
        "thunder.exe" | "xunlei.exe" | "downloadsdkserver.exe" => Some("迅雷"),
        "baidunetdisk.exe" | "baidunetdiskhost.exe" => Some("百度网盘"),
        "aliyundrive.exe" | "adrive.exe" => Some("阿里云盘"),
        "quarkclouddrive.exe" => Some("夸克网盘"),
        "idm.exe" | "idman.exe" => Some("IDM"),
        "aria2c.exe" => Some("Aria2"),
        "motrix.exe" => Some("Motrix"),
        "qbittorrent.exe" => Some("qBittorrent"),
        "utorrent.exe" => Some("uTorrent"),
        "ndm.exe" | "neatdm.exe" => Some("NDM"),
        "onedrive.exe" => Some("OneDrive"),
        "dropbox.exe" => Some("Dropbox"),
        "git.exe" | "git-remote-https.exe" => Some("Git"),
        "node.exe" => Some("Node.js"),
        "pnpm.exe" => Some("pnpm"),
        "npm.exe" => Some("npm"),
        "cargo.exe" => Some("Cargo"),
        "rustup.exe" => Some("rustup"),
        "python.exe" | "python3.exe" => Some("Python"),
        "pip.exe" => Some("pip"),
        "uv.exe" => Some("uv"),
        "curl.exe" => Some("curl"),
        "wget.exe" => Some("wget"),
        "docker.exe" | "com.docker.backend.exe" => Some("Docker"),
        "bilibili.exe" => Some("哔哩哔哩"),
        "cloudmusic.exe" => Some("网易云音乐"),
        "qqmusic.exe" => Some("QQ音乐"),
        "spotify.exe" => Some("Spotify"),
        "obs64.exe" => Some("OBS"),
        "orca.exe" => Some("Orca"),
        "antigravity.exe" => Some("Antigravity"),
        _ => None,
    };
    if let Some(name) = mapped {
        return name.into();
    }
    if lower.ends_with(".exe") && clean.len() > 4 {
        clean[..clean.len() - 4].to_string()
    } else {
        clean
    }
}

#[derive(Default)]
struct SpeedAppAgg {
    best_process_name: String,
    best_conn_bytes: u64,
    delta_down: u64,
    delta_up: u64,
    connection_count: u64,
    target_bytes: HashMap<String, u64>,
}

/// 按连接 ID 增量测算各应用实时下行/上行速率，避免首采历史累计字节虚高与阈值闪烁。
#[derive(Debug)]
pub struct DownloadSpeedTracker {
    threshold_bps: u64,
    last_sample_ms: Option<u64>,
    prev_conns: HashMap<String, (u64, u64)>,
    active_app_keys: HashSet<String>,
    last_snapshot: ActiveDownloadsSnapshot,
}

impl Default for DownloadSpeedTracker {
    fn default() -> Self {
        Self::new(HIGH_SPEED_DOWNLOAD_THRESHOLD_BPS)
    }
}

impl DownloadSpeedTracker {
    pub fn new(threshold_bps: u64) -> Self {
        Self {
            threshold_bps,
            last_sample_ms: None,
            prev_conns: HashMap::new(),
            active_app_keys: HashSet::new(),
            last_snapshot: ActiveDownloadsSnapshot {
                threshold_bps,
                ..ActiveDownloadsSnapshot::default()
            },
        }
    }

    pub fn reset(&mut self, now_ms: u64) {
        self.last_sample_ms = None;
        self.prev_conns.clear();
        self.active_app_keys.clear();
        self.last_snapshot = ActiveDownloadsSnapshot {
            threshold_bps: self.threshold_bps,
            total_download_bps: 0,
            total_upload_bps: 0,
            updated_at_ms: now_ms,
            apps: Vec::new(),
        };
    }

    pub fn snapshot(&self) -> ActiveDownloadsSnapshot {
        self.last_snapshot.clone()
    }

    /// 吸收一帧活跃连接样本并返回按速率降序排列的高速下载应用快照。
    pub fn ingest(&mut self, samples: &[FlowConnectionSample], now_ms: u64) -> ActiveDownloadsSnapshot {
        let Some(prev_ms) = self.last_sample_ms else {
            self.record_baseline(samples, now_ms);
            return self.last_snapshot.clone();
        };

        let dt_ms = now_ms.saturating_sub(prev_ms);
        if dt_ms > SPEED_SAMPLE_MAX_DT_MS {
            self.record_baseline(samples, now_ms);
            return self.last_snapshot.clone();
        }
        if dt_ms < SPEED_SAMPLE_MIN_DT_MS {
            return self.last_snapshot.clone();
        }

        let mut next_conns = HashMap::with_capacity(samples.len());
        let mut app_aggs: HashMap<String, SpeedAppAgg> = HashMap::new();
        let mut total_delta_down: u64 = 0;
        let mut total_delta_up: u64 = 0;

        for c in samples {
            let conn_id = if c.id.is_empty() {
                format!("{}|{}|{}", c.process, c.host, c.target)
            } else {
                c.id.clone()
            };

            let (delta_up, delta_down) = match self.prev_conns.get(&conn_id).copied() {
                Some((prev_up, prev_down)) => (
                    c.upload.saturating_sub(prev_up),
                    c.download.saturating_sub(prev_down),
                ),
                // 首次出现的新连接仅记录基线，绝不把历史累计字节误算成瞬时速率
                None => (0, 0),
            };
            next_conns.insert(conn_id, (c.upload, c.download));

            total_delta_down = total_delta_down.saturating_add(delta_down);
            total_delta_up = total_delta_up.saturating_add(delta_up);

            let clean_proc = sanitize_process(&c.process);
            let proc_name = if clean_proc.is_empty() {
                "未知应用".to_string()
            } else {
                clean_proc
            };
            let app_key = proc_name.to_ascii_lowercase();
            let target = if c.target.trim().is_empty() {
                "DIRECT".to_string()
            } else {
                c.target.trim().to_string()
            };
            let conn_delta_total = delta_down.saturating_add(delta_up);

            let agg = app_aggs.entry(app_key).or_default();
            agg.delta_down = agg.delta_down.saturating_add(delta_down);
            agg.delta_up = agg.delta_up.saturating_add(delta_up);
            agg.connection_count = agg.connection_count.saturating_add(1);
            if agg.best_process_name.is_empty() || conn_delta_total > agg.best_conn_bytes {
                agg.best_process_name = proc_name;
                agg.best_conn_bytes = conn_delta_total;
            }
            if conn_delta_total > 0 {
                let entry = agg.target_bytes.entry(target).or_insert(0);
                *entry = entry.saturating_add(conn_delta_total);
            } else {
                agg.target_bytes.entry(target).or_insert(0);
            }
        }

        let to_bps = |delta: u64| -> u64 { ((delta as u128 * 1000) / dt_ms as u128) as u64 };
        let total_download_bps = to_bps(total_delta_down);
        let total_upload_bps = to_bps(total_delta_up);
        let sustain_bps = (self.threshold_bps * 3) / 4;

        let mut next_active_keys = HashSet::new();
        let mut apps: Vec<ActiveDownloadApp> = Vec::new();
        for (app_key, agg) in app_aggs {
            let down_bps = to_bps(agg.delta_down);
            let up_bps = to_bps(agg.delta_up);
            let was_active = self.active_app_keys.contains(&app_key);
            if down_bps >= self.threshold_bps || (was_active && down_bps >= sustain_bps) {
                next_active_keys.insert(app_key);
                let exit_target = agg
                    .target_bytes
                    .into_iter()
                    .max_by(|a, b| a.1.cmp(&b.1).then_with(|| b.0.cmp(&a.0)))
                    .map(|(k, _)| k)
                    .unwrap_or_else(|| "DIRECT".into());
                let display_name = format_friendly_app_name(&agg.best_process_name);
                apps.push(ActiveDownloadApp {
                    process_name: agg.best_process_name,
                    display_name,
                    download_bytes_per_sec: down_bps,
                    upload_bytes_per_sec: up_bps,
                    exit_target,
                    connection_count: agg.connection_count,
                });
            }
        }

        apps.sort_by(|a, b| {
            b.download_bytes_per_sec
                .cmp(&a.download_bytes_per_sec)
                .then_with(|| a.display_name.cmp(&b.display_name))
        });
        apps.truncate(MAX_ACTIVE_DOWNLOAD_APPS);

        self.prev_conns = next_conns;
        self.active_app_keys = next_active_keys;
        self.last_sample_ms = Some(now_ms);
        self.last_snapshot = ActiveDownloadsSnapshot {
            threshold_bps: self.threshold_bps,
            total_download_bps,
            total_upload_bps,
            updated_at_ms: now_ms,
            apps,
        };
        self.last_snapshot.clone()
    }

    fn record_baseline(&mut self, samples: &[FlowConnectionSample], now_ms: u64) {
        self.prev_conns.clear();
        self.prev_conns.reserve(samples.len());
        for c in samples {
            let conn_id = if c.id.is_empty() {
                format!("{}|{}|{}", c.process, c.host, c.target)
            } else {
                c.id.clone()
            };
            self.prev_conns.insert(conn_id, (c.upload, c.download));
        }
        self.active_app_keys.clear();
        self.last_sample_ms = Some(now_ms);
        self.last_snapshot = ActiveDownloadsSnapshot {
            threshold_bps: self.threshold_bps,
            total_download_bps: 0,
            total_upload_bps: 0,
            updated_at_ms: now_ms,
            apps: Vec::new(),
        };
    }
}

fn format_rule_label(rule: &str, payload: &str) -> String {
    let r = rule.trim();
    let p = payload.trim();
    if r.is_empty() {
        return "默认".into();
    }
    if p.is_empty() {
        r.to_string()
    } else {
        format!("{r}({p})")
    }
}

pub fn format_bytes(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    let b = bytes as f64;
    if b >= GB {
        format!("{:.2} GB", b / GB)
    } else if b >= MB {
        format!("{:.2} MB", b / MB)
    } else if b >= KB {
        format!("{:.1} KB", b / KB)
    } else {
        format!("{bytes} B")
    }
}

/// 将 Unix 毫秒转换为 UTC `YYYY-MM-DD HH:MM:SS`（零外部日期库依赖）。
fn format_utc_datetime(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    let days = secs.div_euclid(86_400);
    let sec_of_day = secs.rem_euclid(86_400);
    let hour = sec_of_day / 3600;
    let minute = (sec_of_day % 3600) / 60;
    let second = sec_of_day % 60;

    // Howard Hinnant civil_from_days 算法
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02} {hour:02}:{minute:02}:{second:02} UTC")
}

fn format_filename_stamp(ms: u64) -> String {
    format_utc_datetime(ms)
        .replace(" UTC", "")
        .replace(['-', ':'], "")
        .replace(' ', "-")
}

fn md_escape(raw: &str) -> String {
    raw.replace('|', "\\|").replace(['\r', '\n'], " ")
}

/// 生成可直接发送给 AI Agent 的结构化脱敏 Markdown 报告文档。
pub fn build_agent_report_markdown(
    snapshot: &TrafficSnapshot,
    config: &FlClashRoutingConfig,
    mihomo_version: Option<&str>,
    profile_label: Option<&str>,
) -> String {
    let mut out = String::with_capacity(4096);
    let start_str = snapshot
        .started_at_ms
        .map(format_utc_datetime)
        .unwrap_or_else(|| "未开始".into());
    let end_str = snapshot
        .last_sample_at_ms
        .map(format_utc_datetime)
        .unwrap_or_else(|| "暂无采样".into());

    out.push_str("# FlClash 代理分流流量观测报告（供 Agent 优化规则）\n\n");
    out.push_str("## 给 Agent 的分析任务说明\n\n");
    out.push_str(
        "以下是由 DesktopHub Lite 从本地 FlClash / Mihomo 代理引擎只读采集并脱敏聚合的流量统计数据。\n",
    );
    out.push_str("请基于「各出口流量分布」「Top 域名/应用流量」和「当前已配置的自定义规则」，帮我分析并给出可落地的代理分流优化建议：\n");
    out.push_str("1. **识别流量浪费**：找出高流量但本应直连的国内站点、CDN、下载源或局域网服务（误走付费代理出口）。\n");
    out.push_str("2. **识别误直连服务**：找出海外开发工具、AI 服务、代码托管或文档站点（误走 DIRECT 导致慢或超时）。\n");
    out.push_str("3. **规则精简与合并**：找出可合并为同一 `DOMAIN-SUFFIX` 或按 `PROCESS-NAME` 统一归口的高频零散规则。\n");
    out.push_str("4. **输出格式要求**：请仅输出**建议清单与修改理由**（标明 `新增 / 修改 / 合并 / 删除`、规则类型、匹配值与建议出口），不要假设自动执行脚本或修改本地文件。\n\n");

    out.push_str("## 1. 观测摘要\n\n");
    out.push_str(&format!("- **数据范围**：{}\n", snapshot.scope_note));
    out.push_str(&format!(
        "- **观测时间窗**：{} ~ {}（共 {} 次采样）\n",
        start_str, end_str, snapshot.sample_count
    ));
    out.push_str(&format!(
        "- **累计流量**：总计 **{}**（上行 {} / 下行 {}），累计观测连接 **{}** 条\n",
        format_bytes(snapshot.total_bytes),
        format_bytes(snapshot.total_upload_bytes),
        format_bytes(snapshot.total_download_bytes),
        snapshot.total_connections
    ));
    if !snapshot.bytes_supported && snapshot.total_connections > 0 {
        out.push_str("- **字节字段说明**：当前 Mihomo `/connections` 响应未返回非零连接字节数，以下排序按连接数统计。\n");
    }
    if let Some(ver) = mihomo_version {
        out.push_str(&format!("- **Mihomo 版本**：`{}`\n", md_escape(ver)));
    }
    if let Some(profile) = profile_label {
        out.push_str(&format!("- **当前配置 Profile**：`{}`\n", md_escape(profile)));
    }
    out.push('\n');

    out.push_str("## 2. 各出口流量分布\n\n");
    if snapshot.outlets.is_empty() {
        out.push_str("暂无出口流量数据。\n\n");
    } else {
        out.push_str("| 出口 | 占比 | 总流量 | 上行 | 下行 | 连接数 | 主要域名 / 应用 |\n");
        out.push_str("|---|---:|---:|---:|---:|---:|---|\n");
        for o in &snapshot.outlets {
            let mut highlights = Vec::new();
            if !o.top_domains.is_empty() {
                highlights.push(o.top_domains.iter().take(3).cloned().collect::<Vec<_>>().join(", "));
            }
            if !o.top_apps.is_empty() {
                highlights.push(format!("应用: {}", o.top_apps.iter().take(2).cloned().collect::<Vec<_>>().join(", ")));
            }
            out.push_str(&format!(
                "| {} | {:.1}% | {} | {} | {} | {} | {} |\n",
                md_escape(&format_target_display(&o.target)),
                o.share_percent,
                format_bytes(o.total_bytes),
                format_bytes(o.upload_bytes),
                format_bytes(o.download_bytes),
                o.connection_count,
                md_escape(&highlights.join(" ; "))
            ));
        }
        out.push('\n');
    }

    out.push_str("## 3. Top 域名流量明细（前 30 条）\n\n");
    if snapshot.top_domains.is_empty() {
        out.push_str("暂无域名流量数据。\n\n");
    } else {
        out.push_str("| 域名 | 出口 | 命中规则 | 总流量 | 上行 | 下行 | 连接数 | 关联进程 |\n");
        out.push_str("|---|---|---|---:|---:|---:|---:|---|\n");
        for d in snapshot.top_domains.iter().take(30) {
            out.push_str(&format!(
                "| `{}` | {} | `{}` | {} | {} | {} | {} | {} |\n",
                md_escape(&d.domain),
                md_escape(&format_target_display(&d.target)),
                md_escape(&d.matched_rule),
                format_bytes(d.total_bytes),
                format_bytes(d.upload_bytes),
                format_bytes(d.download_bytes),
                d.connection_count,
                md_escape(&d.processes.join(", "))
            ));
        }
        out.push('\n');
    }

    out.push_str("## 4. Top 应用进程流量明细（前 20 条）\n\n");
    if snapshot.top_apps.is_empty() {
        out.push_str("暂无应用流量数据。\n\n");
    } else {
        out.push_str("| 进程名 | 主要出口 | 总流量 | 上行 | 下行 | 连接数 | 主要访问域名 |\n");
        out.push_str("|---|---|---:|---:|---:|---:|---|\n");
        for a in snapshot.top_apps.iter().take(20) {
            out.push_str(&format!(
                "| `{}` | {} | {} | {} | {} | {} | {} |\n",
                md_escape(&a.process_name),
                md_escape(&format_target_display(&a.target)),
                format_bytes(a.total_bytes),
                format_bytes(a.upload_bytes),
                format_bytes(a.download_bytes),
                a.connection_count,
                md_escape(&a.top_domains.join(", "))
            ));
        }
        out.push('\n');
    }

    out.push_str("## 5. 命中规则流量分布（前 20 条）\n\n");
    if snapshot.top_rules.is_empty() {
        out.push_str("暂无规则命中数据。\n\n");
    } else {
        out.push_str("| 命中规则 | 出口 | 总流量 | 连接数 |\n");
        out.push_str("|---|---|---:|---:|\n");
        for r in snapshot.top_rules.iter().take(20) {
            out.push_str(&format!(
                "| `{}` | {} | {} | {} |\n",
                md_escape(&r.matched_rule),
                md_escape(&format_target_display(&r.target)),
                format_bytes(r.total_bytes),
                r.connection_count
            ));
        }
        out.push('\n');
    }

    out.push_str("## 6. 当前已配置的自定义分流规则\n\n");
    out.push_str(&format!(
        "### 域名规则（共 {} 条）\n\n",
        config.domain_rules.len()
    ));
    if config.domain_rules.is_empty() {
        out.push_str("暂无自定义域名规则。\n\n");
    } else {
        out.push_str("| 状态 | 类型 | 主域名 | 关联域名 | 出口 | 备注 |\n");
        out.push_str("|---|---|---|---|---|---|\n");
        for r in &config.domain_rules {
            out.push_str(&format!(
                "| {} | `{}` | `{}` | {} | {} | {} |\n",
                if r.enabled { "启用" } else { "暂停" },
                md_escape(&r.match_type),
                md_escape(&r.pattern),
                md_escape(&r.extra_domains.join(", ")),
                md_escape(&format_target_display(&r.target)),
                md_escape(&r.label)
            ));
        }
        out.push('\n');
    }

    out.push_str(&format!(
        "### 应用规则（共 {} 条）\n\n",
        config.app_rules.len()
    ));
    if config.app_rules.is_empty() {
        out.push_str("暂无自定义应用规则。\n");
    } else {
        out.push_str("| 状态 | 进程名 | 出口 | 备注 |\n");
        out.push_str("|---|---|---|---|\n");
        for r in &config.app_rules {
            out.push_str(&format!(
                "| {} | `{}` | {} | {} |\n",
                if r.enabled { "启用" } else { "暂停" },
                md_escape(&r.process_name),
                md_escape(&format_target_display(&r.target)),
                md_escape(&r.label)
            ));
        }
        out.push('\n');
    }

    out
}

/// 将 Markdown 报告保存到用户桌面（优先 Windows KnownFolder Desktop，失败回退 USERPROFILE\Desktop）。
pub fn save_markdown_report_to_desktop(markdown: &str, now_ms: u64) -> Result<PathBuf, String> {
    let dir = resolve_report_export_dir().ok_or_else(|| "无法定位桌面目录".to_string())?;
    let filename = format!("flclash-traffic-report-{}.md", format_filename_stamp(now_ms));
    let target = dir.join(filename);
    fs::write(&target, markdown.as_bytes()).map_err(|e| format!("写入报告文件失败：{e}"))?;
    Ok(target)
}

#[cfg(windows)]
fn resolve_report_export_dir() -> Option<PathBuf> {
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::UI::Shell::{FOLDERID_Desktop, KF_FLAG_DEFAULT, SHGetKnownFolderPath};

    unsafe {
        if let Ok(raw) = SHGetKnownFolderPath(&FOLDERID_Desktop, KF_FLAG_DEFAULT, None) {
            let text = raw.to_string().unwrap_or_default();
            CoTaskMemFree(Some(raw.0 as *const core::ffi::c_void));
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                let p = PathBuf::from(trimmed);
                if p.is_dir() {
                    return Some(p);
                }
            }
        }
    }
    std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .map(|p| p.join("Desktop"))
        .filter(|p| p.is_dir())
}

#[cfg(not(windows))]
fn resolve_report_export_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .map(|p| p.join("Desktop"))
        .filter(|p| p.is_dir())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delta_accumulation_avoids_double_count_and_preserves_closed_connections() {
        let mut ledger = TrafficLedger::default();
        ledger.set_recording(true, 1_700_000_000_000);

        let s1 = vec![
            FlowConnectionSample {
                id: "c1".into(),
                host: "api.github.com".into(),
                process: "C:\\Program Files\\Git\\git.exe".into(),
                network: "tcp".into(),
                rule: "DomainSuffix".into(),
                rule_payload: "github.com".into(),
                target: "ProxyA".into(),
                upload: 1000,
                download: 5000,
                has_byte_fields: true,
            },
            FlowConnectionSample {
                id: "c2".into(),
                host: "192.168.1.10".into(),
                process: "chrome.exe".into(),
                network: "tcp".into(),
                rule: "Match".into(),
                rule_payload: "".into(),
                target: "DIRECT".into(),
                upload: 200,
                download: 800,
                has_byte_fields: true,
            },
        ];
        ledger.ingest(&s1, 1_700_000_001_000);

        // 第二次采样：c1 增长，c2 已关闭
        let s2 = vec![FlowConnectionSample {
            id: "c1".into(),
            host: "api.github.com".into(),
            process: "git.exe".into(),
            network: "tcp".into(),
            rule: "DomainSuffix".into(),
            rule_payload: "github.com".into(),
            target: "ProxyA".into(),
            upload: 1500,
            download: 8000,
            has_byte_fields: true,
        }];
        ledger.ingest(&s2, 1_700_000_004_000);

        let snap = ledger.snapshot();
        assert_eq!(snap.total_connections, 2);
        assert_eq!(snap.total_upload_bytes, 1700);
        assert_eq!(snap.total_download_bytes, 8800);
        assert_eq!(snap.total_bytes, 10500);
        assert_eq!(snap.outlets.len(), 2);
        assert_eq!(snap.outlets[0].target, "ProxyA");
        assert_eq!(snap.outlets[0].total_bytes, 9500);
        assert!(snap.top_domains.iter().any(|d| d.domain == "[LAN-IP]"));
    }

    #[test]
    fn sanitize_host_strips_query_and_masks_ips() {
        assert_eq!(
            sanitize_host("user:pass@Example.COM:443/path?token=secret#frag"),
            "example.com"
        );
        assert_eq!(sanitize_host("10.0.0.5"), "[LAN-IP]");
        assert_eq!(sanitize_host("8.8.4.4"), "8.8.x.x");
    }

    fn sample_conn(id: &str, process: &str, target: &str, upload: u64, download: u64) -> FlowConnectionSample {
        FlowConnectionSample {
            id: id.into(),
            host: "cdn.example.com".into(),
            process: process.into(),
            network: "tcp".into(),
            rule: "Match".into(),
            rule_payload: String::new(),
            target: target.into(),
            upload,
            download,
            has_byte_fields: true,
        }
    }

    #[test]
    fn download_tracker_ignores_initial_cumulative_bytes_and_computes_real_delta() {
        let mut tracker = DownloadSpeedTracker::default();
        let mb = 1024 * 1024;

        // 首采带 500 MB 历史累计字节，必须仅建基线而不虚算速率
        let first = tracker.ingest(
            &[sample_conn("c1", "steam.exe", "DIRECT", 10 * mb, 500 * mb)],
            1_000,
        );
        assert!(first.apps.is_empty());
        assert_eq!(first.total_download_bps, 0);

        // 1 秒后 c1 真实增长 5 MB；同时新出现的 c2 带 200 MB 历史累计字节，c2 不应被计入瞬时速率
        let second = tracker.ingest(
            &[
                sample_conn("c1", "steam.exe", "DIRECT", 11 * mb, 505 * mb),
                sample_conn("c2", "chrome.exe", "ProxyA", 0, 200 * mb),
            ],
            2_000,
        );
        assert_eq!(second.total_download_bps, 5 * mb);
        assert_eq!(second.apps.len(), 1);
        assert_eq!(second.apps[0].display_name, "Steam");
        assert_eq!(second.apps[0].download_bytes_per_sec, 5 * mb);
        assert_eq!(second.apps[0].upload_bytes_per_sec, mb);
        assert_eq!(second.apps[0].exit_target, "DIRECT");
    }

    #[test]
    fn download_tracker_merges_multi_connections_filters_2mb_and_applies_hysteresis() {
        let mut tracker = DownloadSpeedTracker::default();
        let mb = 1024 * 1024;

        tracker.ingest(
            &[
                sample_conn("s1", "steam.exe", "DIRECT", 0, 0),
                sample_conn("s2", "Steam.exe", "ProxyA", 0, 0),
                sample_conn("c1", "chrome.exe", "ProxyB", 0, 0),
                sample_conn("i1", "Code.exe", "DIRECT", 0, 0),
            ],
            10_000,
        );

        // 1 秒后：steam 两连接合计 2.4 MB/s（主出口 DIRECT），chrome 3.5 MB/s，Code 仅 1.2 MB/s（低于 2 MB/s 阈值）
        let snap1 = tracker.ingest(
            &[
                sample_conn("s1", "steam.exe", "DIRECT", 0, 2 * mb),
                sample_conn("s2", "Steam.exe", "ProxyA", 0, (4 * mb) / 10),
                sample_conn("c1", "chrome.exe", "ProxyB", 0, (35 * mb) / 10),
                sample_conn("i1", "Code.exe", "DIRECT", 0, (12 * mb) / 10),
            ],
            11_000,
        );
        assert_eq!(snap1.apps.len(), 2);
        assert_eq!(snap1.apps[0].display_name, "Chrome");
        assert_eq!(snap1.apps[1].display_name, "Steam");
        assert_eq!(snap1.apps[1].exit_target, "DIRECT");
        assert_eq!(snap1.apps[1].connection_count, 2);

        // 再 1 秒后：steam 回落至 1.6 MB/s（仍在 1.5 MB/s 迟滞保持区间），chrome 关闭并消失
        let snap2 = tracker.ingest(
            &[sample_conn("s1", "steam.exe", "DIRECT", 0, (36 * mb) / 10)],
            12_000,
        );
        assert_eq!(snap2.apps.len(), 1);
        assert_eq!(snap2.apps[0].display_name, "Steam");

        // 再 1 秒后：steam 跌到 1.0 MB/s（低于迟滞阈值），立刻退出高速下载列表
        let snap3 = tracker.ingest(
            &[sample_conn("s1", "steam.exe", "DIRECT", 0, (46 * mb) / 10)],
            13_000,
        );
        assert!(snap3.apps.is_empty());
    }

    #[test]
    fn friendly_app_name_formats_known_and_unknown_processes() {
        assert_eq!(format_friendly_app_name("C:\\Program Files\\Google\\Chrome\\chrome.exe"), "Chrome");
        assert_eq!(format_friendly_app_name("msedge.exe"), "Edge");
        assert_eq!(format_friendly_app_name("WeChat.exe"), "微信");
        assert_eq!(format_friendly_app_name("Code.exe"), "VS Code");
        assert_eq!(format_friendly_app_name("steam.exe"), "Steam");
        assert_eq!(format_friendly_app_name("MyCustomTool.EXE"), "MyCustomTool");
        assert_eq!(format_friendly_app_name("   "), "未知应用");
    }
}
