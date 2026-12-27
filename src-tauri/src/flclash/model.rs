use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

use super::*;

/// 域名规则特异性分层（数值越高匹配越靠前）。
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[serde(rename_all = "snake_case")]
pub enum DomainRuleTier {
    #[default]
    Base = 0,
    P1 = 1,
    P2 = 2,
    P3 = 3,
    Exact = 4,
}

/// 域名规则重叠关系分类。
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DomainOverlapKind {
    Prioritized,
    Conflict,
}

/// 单条域名规则的覆盖提权保护或同域冲突说明。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DomainRuleOverlapInfo {
    pub rule_id: String,
    pub kind: DomainOverlapKind,
    pub domain: String,
    pub related_rule_ids: Vec<String>,
    pub related_domains: Vec<String>,
    pub tier: DomainRuleTier,
}

/// 结构化分流出口规格（跨配置/换订阅不失效）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RouteOutletSpec {
    Direct,
    Reject,
    Default,
    #[serde(rename_all = "camelCase")]
    ProfileAuto {
        profile_id: String,
        #[serde(default)]
        profile_label: String,
    },
    #[serde(rename_all = "camelCase")]
    ProfileNode {
        profile_id: String,
        #[serde(default)]
        profile_label: String,
        node_name: String,
    },
    #[serde(rename_all = "camelCase")]
    LegacyGroup {
        group_name: String,
    },
}

impl RouteOutletSpec {
    /// 从历史字符串目标构造结构化出口。
    pub fn from_legacy_target(target: &str) -> Self {
        let t = target.trim();
        if t.eq_ignore_ascii_case("DIRECT") {
            Self::Direct
        } else if t.eq_ignore_ascii_case("REJECT") {
            Self::Reject
        } else if t.is_empty() || t == DEFAULT_OUTLET_GROUP || t.eq_ignore_ascii_case("DEFAULT") {
            Self::Default
        } else {
            Self::LegacyGroup {
                group_name: t.to_string(),
            }
        }
    }

    /// 规范化空白字段并折叠等价内置目标。
    pub fn normalized(self) -> Self {
        match self {
            Self::Direct => Self::Direct,
            Self::Reject => Self::Reject,
            Self::Default => Self::Default,
            Self::ProfileAuto {
                profile_id,
                profile_label,
            } => Self::ProfileAuto {
                profile_id: profile_id.trim().to_string(),
                profile_label: profile_label.trim().to_string(),
            },
            Self::ProfileNode {
                profile_id,
                profile_label,
                node_name,
            } => {
                let node = node_name.trim().to_string();
                if node.is_empty() {
                    Self::ProfileAuto {
                        profile_id: profile_id.trim().to_string(),
                        profile_label: profile_label.trim().to_string(),
                    }
                } else {
                    Self::ProfileNode {
                        profile_id: profile_id.trim().to_string(),
                        profile_label: profile_label.trim().to_string(),
                        node_name: node,
                    }
                }
            }
            Self::LegacyGroup { group_name } => {
                let g = group_name.trim();
                if g.is_empty() || g == DEFAULT_OUTLET_GROUP || g.eq_ignore_ascii_case("DEFAULT") {
                    Self::Default
                } else if g.eq_ignore_ascii_case("DIRECT") {
                    Self::Direct
                } else if g.eq_ignore_ascii_case("REJECT") {
                    Self::Reject
                } else {
                    Self::LegacyGroup {
                        group_name: g.to_string(),
                    }
                }
            }
        }
    }

    /// 返回用于槽位复用的稳定唯一键；`Direct`/`Reject`/`Default`/`LegacyGroup` 返回 `None`。
    pub fn outlet_key(&self) -> Option<String> {
        match self {
            Self::ProfileAuto { profile_id, .. } => {
                let pid = profile_id.trim();
                if pid.is_empty() {
                    None
                } else {
                    Some(format!("auto:{pid}"))
                }
            }
            Self::ProfileNode {
                profile_id,
                node_name,
                ..
            } => {
                let pid = profile_id.trim();
                let node = node_name.trim();
                if pid.is_empty() || node.is_empty() {
                    None
                } else {
                    Some(format!("node:{pid}:{node}"))
                }
            }
            _ => None,
        }
    }

    /// 生成兼容旧版 `target: String` 字段的可读镜像名称。
    pub fn display_target_mirror(&self) -> String {
        match self {
            Self::Direct => "DIRECT".into(),
            Self::Reject => "REJECT".into(),
            Self::Default => DEFAULT_OUTLET_GROUP.into(),
            Self::ProfileAuto {
                profile_id,
                profile_label,
            } => {
                let label = if profile_label.trim().is_empty() {
                    profile_id.trim()
                } else {
                    profile_label.trim()
                };
                format!("{label} · 自动")
            }
            Self::ProfileNode {
                profile_id,
                profile_label,
                node_name,
            } => {
                let label = if profile_label.trim().is_empty() {
                    profile_id.trim()
                } else {
                    profile_label.trim()
                };
                format!("{label} · {}", node_name.trim())
            }
            Self::LegacyGroup { group_name } => group_name.trim().to_string(),
        }
    }

    /// 是否为直连或拒绝（单出口模式绝不覆盖）。
    pub fn is_direct_or_reject(&self) -> bool {
        matches!(self, Self::Direct | Self::Reject)
    }
}

fn default_true() -> bool {
    true
}

fn default_schema_version() -> u32 {
    SCHEMA_VERSION
}

fn default_listen_port() -> u16 {
    DEFAULT_LISTEN_PORT
}

/// 网站/域名类分流规则。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlClashDomainRule {
    pub id: String,
    #[serde(default)]
    pub label: String,
    pub pattern: String,
    /// `"DOMAIN-SUFFIX"` 或 `"DOMAIN"`
    pub match_type: String,
    #[serde(default)]
    pub extra_domains: Vec<String>,
    pub target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outlet: Option<RouteOutletSpec>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

/// 应用/进程类分流规则。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlClashAppRule {
    pub id: String,
    #[serde(default)]
    pub label: String,
    pub process_name: String,
    pub target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outlet: Option<RouteOutletSpec>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

/// 分流出口模式：`single` 单订阅全走（保留原多订阅规则偏好），`multi` 多订阅细粒度分流。
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RoutingMode {
    Single,
    #[default]
    Multi,
}

/// 持久化到 `flclash_routing.json` 的分流规则配置。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlClashRoutingConfig {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default = "default_listen_port")]
    pub listen_port: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flclash_data_dir: Option<String>,
    #[serde(default)]
    pub routing_mode: RoutingMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary_group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_outlet: Option<RouteOutletSpec>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub slot_bindings: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub muted_profile_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub muted_targets: Vec<String>,
    #[serde(default)]
    pub domain_rules: Vec<FlClashDomainRule>,
    #[serde(default)]
    pub app_rules: Vec<FlClashAppRule>,
}

impl Default for FlClashRoutingConfig {
    fn default() -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            listen_port: DEFAULT_LISTEN_PORT,
            flclash_data_dir: None,
            routing_mode: RoutingMode::Multi,
            primary_group: None,
            default_outlet: None,
            slot_bindings: HashMap::new(),
            muted_profile_ids: Vec::new(),
            muted_targets: Vec::new(),
            domain_rules: Vec::new(),
            app_rules: Vec::new(),
        }
    }
}

impl FlClashRoutingConfig {
    /// 判断指定出口/策略组名称是否已开启免打扰（兼容 `[配置名] 节点名` 前缀）。
    pub fn is_target_muted(&self, target: &str) -> bool {
        let t = target.trim();
        if t.is_empty() {
            return false;
        }
        if self.muted_targets.iter().any(|m| m.eq_ignore_ascii_case(t)) {
            return true;
        }
        if self.muted_profile_ids.iter().any(|m| m.eq_ignore_ascii_case(t)) {
            return true;
        }
        if let Some(rest) = t.strip_prefix('[') {
            if let Some((prefix, _)) = rest.split_once(']') {
                let p = prefix.trim();
                if !p.is_empty()
                    && (self.muted_targets.iter().any(|m| m.eq_ignore_ascii_case(p))
                        || self.muted_profile_ids.iter().any(|m| m.eq_ignore_ascii_case(p)))
                {
                    return true;
                }
            }
        }
        false
    }

    /// 判断指定配置（按 profileId 或显示名）是否已开启免打扰。
    pub fn is_profile_muted(&self, profile_id: &str, label: &str) -> bool {
        let pid = profile_id.trim();
        let lbl = label.trim();
        (!pid.is_empty() && self.muted_profile_ids.iter().any(|m| m.eq_ignore_ascii_case(pid)))
            || (!lbl.is_empty() && self.muted_targets.iter().any(|m| m.eq_ignore_ascii_case(lbl)))
    }

    /// 设置或取消单订阅免打扰，保持数组去重且有序。
    pub fn set_profile_muted(
        &mut self,
        profile_id: Option<&str>,
        target_name: Option<&str>,
        muted: bool,
    ) {
        let pid = profile_id.map(str::trim).filter(|s| !s.is_empty());
        let tname = target_name.map(str::trim).filter(|s| !s.is_empty());
        if muted {
            if let Some(id) = pid {
                if !self.muted_profile_ids.iter().any(|m| m.eq_ignore_ascii_case(id)) {
                    self.muted_profile_ids.push(id.to_string());
                }
            }
            if let Some(name) = tname {
                if !self.muted_targets.iter().any(|m| m.eq_ignore_ascii_case(name)) {
                    self.muted_targets.push(name.to_string());
                }
            }
        } else {
            if let Some(id) = pid {
                self.muted_profile_ids.retain(|m| !m.eq_ignore_ascii_case(id));
            }
            if let Some(name) = tname {
                self.muted_targets.retain(|m| !m.eq_ignore_ascii_case(name));
                self.muted_profile_ids.retain(|m| !m.eq_ignore_ascii_case(name));
            }
        }
    }
}

/// 解析本机 FlClash 混合代理端口、认证与 TUN 状态（仅内存使用，禁止 Debug/日志输出账密）。
#[derive(Clone, PartialEq, Eq)]
pub struct LocalProxyEndpoint {
    pub host: String,
    pub port: u16,
    pub auth_basic: Option<String>,
    pub tun_enabled: Option<bool>,
}

impl std::fmt::Debug for LocalProxyEndpoint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LocalProxyEndpoint")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("auth_basic", &self.auth_basic.as_ref().map(|_| "<redacted>"))
            .field("tun_enabled", &self.tun_enabled)
            .finish()
    }
}


/// 解析规则的结构化出口（未显式携带 `outlet` 时无损从 `target` 推断）。
pub fn effective_rule_outlet(outlet: Option<&RouteOutletSpec>, target: &str) -> RouteOutletSpec {
    match outlet {
        Some(spec) => spec.clone().normalized(),
        None => RouteOutletSpec::from_legacy_target(target),
    }
}

/// 槽位分配同步结果。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SlotSyncReport {
    pub changed_slots: Vec<String>,
    pub overflow_keys: Vec<String>,
    /// 本次分配到的活跃 `(slot_name, outlet_key, spec)`（按槽号排序）。
    pub active_assignments: Vec<(String, String, RouteOutletSpec)>,
}


/// 订阅流量与到期元数据（从 FlClash SQLite 或 Mihomo `/providers/proxies` 归一化）。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionTrafficInfo {
    pub upload: u64,
    pub download: u64,
    pub total: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expire: Option<u64>,
}

/// 判断出口名是否属于系统内置非订阅出口（`DIRECT` / `REJECT` / `GLOBAL`）。
pub fn is_builtin_outlet(target: &str) -> bool {
    let t = target.trim();
    t.eq_ignore_ascii_case("DIRECT")
        || t.eq_ignore_ascii_case("REJECT")
        || t.eq_ignore_ascii_case("GLOBAL")
}

/// 判断出口名是否属于显式直连或拒绝（单订阅模式下绝不覆盖）。
pub fn is_direct_or_reject(target: &str) -> bool {
    let t = target.trim();
    t.eq_ignore_ascii_case("DIRECT") || t.eq_ignore_ascii_case("REJECT")
}

/// 计算规则在当前分流模式下的实际生效出口。
/// - `DIRECT` / `REJECT` 始终保持不变；
/// - `Single` 模式且配置了非空 `primary_group` 时，所有代理规则统一路由到 `primary_group`；
/// - 底层规则目标保持原样，切回 `Multi` 模式时无损恢复。
pub fn effective_rule_target<'a>(config: &'a FlClashRoutingConfig, rule_target: &'a str) -> &'a str {
    let trimmed = rule_target.trim();
    if trimmed.eq_ignore_ascii_case("DIRECT") {
        return "DIRECT";
    }
    if trimmed.eq_ignore_ascii_case("REJECT") {
        return "REJECT";
    }
    if config.routing_mode == RoutingMode::Single {
        if let Some(ref primary) = config.primary_group {
            let p = primary.trim();
            if !p.is_empty() {
                return p;
            }
        }
    }
    trimmed
}

/// 批量迁移规则目标后的统计结果。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MigrateRulesReport {
    pub migrated_domain_count: usize,
    pub migrated_app_count: usize,
    pub affected_targets: Vec<String>,
    pub migrated_domains: Vec<String>,
    pub migrated_processes: Vec<String>,
}


/// 健康严重等级。
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum HealthSeverity {
    #[default]
    Ok,
    Warning,
    Error,
}

/// 订阅健康问题枚举。
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SubscriptionIssueCode {
    #[default]
    None,
    Exhausted,
    LowTraffic,
    Expired,
    Missing,
    NoAliveNodes,
    FetchError,
}

/// 订阅策略组原始详情（用于健康评估与节点重叠匹配）。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RawProxyGroupDetail {
    pub name: String,
    pub group_type: String,
    pub now: Option<String>,
    pub now_alive: Option<bool>,
    pub all_nodes: Vec<String>,
    pub alive_nodes: usize,
    pub total_nodes: usize,
    pub is_builtin: bool,
    pub is_preferred: bool,
}

/// Proxy provider 原始详情（用于绑定订阅流量与节点存活数）。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RawProxyProviderDetail {
    pub name: String,
    pub vehicle_type: String,
    pub subscription_info: Option<SubscriptionTrafficInfo>,
    pub node_names: Vec<String>,
    pub alive_nodes: usize,
    pub total_nodes: usize,
}

/// 单个订阅/策略组健康状态摘要（不含任何 URL 或密钥）。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionHealthItem {
    pub name: String,
    pub exists: bool,
    pub is_primary: bool,
    pub referenced_rule_count: usize,
    pub used_bytes: u64,
    pub total_bytes: u64,
    pub remaining_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remaining_percent: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expire_timestamp: Option<u64>,
    pub total_nodes: usize,
    pub alive_nodes: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub now_node: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub now_alive: Option<bool>,
    pub severity: HealthSeverity,
    pub issue_code: SubscriptionIssueCode,
    pub reason: String,
    #[serde(default)]
    pub muted: bool,
}

/// 单条代理/控制面报错记录（有界环形缓冲存储，严格脱敏）。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProxyErrorRecord {
    pub id: u64,
    pub timestamp_ms: u64,
    /// `"proxy"` 或 `"control"`
    pub source: String,
    pub host: String,
    pub target: String,
    pub summary: String,
}

/// 聚合后的单条分流告警项。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RoutingAlertItem {
    pub id: String,
    pub severity: HealthSeverity,
    pub code: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    pub title: String,
    pub detail: String,
    pub affected_rules: usize,
    pub can_migrate: bool,
}

/// 分流健康与报错总快照（推送给前端面板、顶栏红点与收起态回执）。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RoutingHealthSnapshot {
    pub checked_at_ms: u64,
    pub connected: bool,
    pub overall_severity: HealthSeverity,
    pub has_severe_alert: bool,
    pub alerts: Vec<RoutingAlertItem>,
    pub subscriptions: Vec<SubscriptionHealthItem>,
    pub recent_errors: Vec<ProxyErrorRecord>,
    pub recent_error_window_count: usize,
    pub request_error_alert_active: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub controller_error: Option<String>,
}


/// 内置常见站点关联域名预设（供前端展示与导入聚合）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SitePreset {
    pub id: String,
    pub label: String,
    pub primary_domain: String,
    pub extra_domains: Vec<String>,
}

/// 从 FlClash 本地发现的运行配置（包含敏感密钥，仅后端内存持有，禁止序列化给前端或打印明文）。
#[derive(Clone, PartialEq, Eq)]
pub struct FlClashDiscovery {
    pub data_dir: PathBuf,
    pub controller: Option<String>,
    pub secret: Option<String>,
    pub current_profile_id: Option<String>,
    pub active_profile_label: Option<String>,
    pub current_group_name: Option<String>,
    pub profile_subscription_info: Option<SubscriptionTrafficInfo>,
    pub extend_type: Option<String>,
    pub script_id: Option<String>,
    pub script_path: Option<PathBuf>,
    pub script_has_hook: bool,
    pub active_profile_has_script: bool,
    pub script_has_universal_hook: bool,
    pub script_has_tiered_dom_hook: bool,
    pub backup_exists: bool,
    pub all_profiles: Vec<FlClashProfileRecord>,
}

impl std::fmt::Debug for FlClashDiscovery {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FlClashDiscovery")
            .field("data_dir", &self.data_dir)
            .field("controller", &self.controller)
            .field("has_secret", &self.secret.as_ref().map(|s| !s.is_empty()).unwrap_or(false))
            .field("current_profile_id", &self.current_profile_id)
            .field("active_profile_label", &self.active_profile_label)
            .field("current_group_name", &self.current_group_name)
            .field("has_subscription_info", &self.profile_subscription_info.is_some())
            .field("extend_type", &self.extend_type)
            .field("script_id", &self.script_id)
            .field("script_path", &self.script_path)
            .field("script_has_hook", &self.script_has_hook)
            .field("active_profile_has_script", &self.active_profile_has_script)
            .field("script_has_universal_hook", &self.script_has_universal_hook)
            .field("script_has_tiered_dom_hook", &self.script_has_tiered_dom_hook)
            .field("backup_exists", &self.backup_exists)
            .field("profile_count", &self.all_profiles.len())
            .finish()
    }
}

/// 数据库 `profiles` 表中解析出的配置记录（不含订阅 URL 或密钥）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FlClashProfileRecord {
    pub id: String,
    pub label: String,
    pub current_group_name: Option<String>,
    pub subscription_info: Option<SubscriptionTrafficInfo>,
    pub extend_type: String,
    pub script_id: Option<String>,
    pub selected_map: HashMap<String, String>,
    pub last_update_date: Option<i64>,
    pub order: Option<i64>,
    /// 是否存在远程 HTTP/HTTPS 订阅地址（仅暴露布尔标记，绝不暴露 URL 本身）。
    pub has_remote_url: bool,
}

/// 单个订阅更新后的流量与时间戳覆盖记录（仅保存在 DesktopHub 自身数据目录，绝不写入 FlClash SQLite）。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProfileSubscriptionOverride {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subscription_info: Option<SubscriptionTrafficInfo>,
    pub last_update_date: i64,
}

/// 订阅延迟测速结果回执。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProfileDelayTestResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
    pub tested_count: usize,
    pub alive_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_delay_ms: Option<u32>,
    pub message: String,
}

/// 订阅拉取更新结果回执。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProfileSubscriptionUpdateResult {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_id: Option<String>,
    pub updated_count: usize,
    pub failed_count: usize,
    pub node_count: usize,
    pub reloaded_pool: bool,
    pub message: String,
}

/// 节点目录条目（暴露给前端，不含 server/uuid/password 等敏感连接字段）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlClashCatalogNode {
    pub name: String,
    pub kernel_name: String,
    pub protocol: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alive: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub delay_ms: Option<u32>,
}

/// 单个已导入配置的目录与健康摘要（不含 URL/密钥）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlClashProfileCatalogItem {
    pub profile_id: String,
    pub label: String,
    pub prefix: String,
    pub is_active: bool,
    pub extend_type: String,
    pub has_universal_hook: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current_group_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_node: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_update_date: Option<i64>,
    pub used_bytes: u64,
    pub total_bytes: u64,
    pub remaining_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remaining_percent: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expire_timestamp: Option<u64>,
    pub total_nodes: usize,
    pub alive_nodes: usize,
    #[serde(default)]
    pub has_remote_url: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_delay_ms: Option<u32>,
    pub severity: HealthSeverity,
    pub issue_code: SubscriptionIssueCode,
    pub reason: String,
    #[serde(default)]
    pub muted: bool,
    pub nodes: Vec<FlClashCatalogNode>,
}

/// 运行态逻辑出口槽位占用说明。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SlotAssignmentInfo {
    pub slot_name: String,
    pub outlet: RouteOutletSpec,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_node: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_node: Option<String>,
    pub fallback_used: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_reason: Option<String>,
    pub rule_count: usize,
}

/// 刷新节点池回执。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RefreshPoolResult {
    pub profile_count: usize,
    pub node_count: usize,
    pub switched_slots: usize,
    pub reloaded_pool: bool,
    pub message: String,
}

/// YAML 抽取出的单个原始节点（含安全改写 `name` 后的完整 YAML 条目，仅后端内存持有）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExtractedYamlProxy {
    pub orig_name: String,
    pub protocol: String,
    pub raw_entry: YamlProxyEntryFormat,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum YamlProxyEntryFormat {
    Flow {
        /// 包含 `{...}` 的原始行内映射（去除前导 `- `）
        content: String,
        /// `name` 值在 `content` 中的字节区间 `(start, end)`
        name_value_span: (usize, usize),
    },
    Block {
        /// 顶层属性（除去 `name` 行外）按相对缩进保存的 `(rel_indent, line_trimmed_start)`
        other_lines: Vec<(usize, String)>,
    },
}

/// 全配置聚合节点池内存快照（含双向索引，仅后端内存持有）。
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ProxyPoolSnapshot {
    pub yaml: String,
    pub node_count: usize,
    pub profile_prefixes: HashMap<String, String>,
    /// `profile_id -> Vec<(orig_name, kernel_name, protocol)>`
    pub profile_nodes: HashMap<String, Vec<(String, String, String)>>,
    /// `(profile_id, orig_name) -> kernel_name`
    pub to_kernel: HashMap<(String, String), String>,
    /// `kernel_name -> (profile_id, profile_label, orig_name)`
    pub from_kernel: HashMap<String, (String, String, String)>,
}

/// 出口解析告警枚举。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OutletResolveIssue {
    ProfileDeleted,
    NodeMissing,
}

/// 出口解析结果。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolvedOutlet {
    pub kernel_node: Option<String>,
    pub display_node: Option<String>,
    pub fallback_used: bool,
    pub issue: Option<OutletResolveIssue>,
    pub reason: Option<String>,
}

/// 脚本规则导入预览项（含自动纠偏说明）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScriptImportCorrection {
    pub original: String,
    pub corrected: String,
    pub reason: String,
}

/// 脚本规则导入预览结果。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScriptImportPreview {
    pub script_path: String,
    pub profile_label: Option<String>,
    pub already_hooked: bool,
    pub backup_exists: bool,
    pub domain_rules: Vec<FlClashDomainRule>,
    pub app_rules: Vec<FlClashAppRule>,
    pub corrections: Vec<ScriptImportCorrection>,
    pub raw_rule_count: usize,
}

/// UTF-8 字节流 FNV-1a 32-bit 哈希，返回固定 8 位小写十六进制。
/// 与注入到 FlClash JS 脚本中的 `dhlFnv1aHex` 严格逐字节一致。
pub fn fnv1a_32_hex(input: &str) -> String {
    let mut hash: u32 = 0x811c_9dc5;
    for byte in input.as_bytes() {
        hash ^= u32::from(*byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    format!("{hash:08x}")
}

/// 为出口策略组名生成确定性 ASCII rule-provider 名称。
pub fn provider_name(kind: &str, target: &str) -> String {
    let slug = fnv1a_32_hex(target);
    let kind_norm = kind.replace('-', "_");
    format!("dhl_{kind_norm}_{slug}")
}

/// 判断已挂载的 rule-provider 集合是否包含子域名优先防截胡分层。
pub fn has_tiered_dom_providers(mounted: &[String]) -> bool {
    let need_exact = provider_name("dom-exact", DEFAULT_OUTLET_GROUP);
    let need_p1 = provider_name("dom-p1", DEFAULT_OUTLET_GROUP);
    mounted.iter().any(|k| k == &need_exact) && mounted.iter().any(|k| k == &need_p1)
}

/// 返回内置常见站点关联域名预设表。
pub fn builtin_site_presets() -> Vec<SitePreset> {
    vec![
        SitePreset {
            id: "x-twitter".into(),
            label: "X / Twitter".into(),
            primary_domain: "x.com".into(),
            extra_domains: vec!["twitter.com".into(), "t.co".into(), "twimg.com".into()],
        },
        SitePreset {
            id: "github".into(),
            label: "GitHub".into(),
            primary_domain: "github.com".into(),
            extra_domains: vec!["githubusercontent.com".into(), "githubassets.com".into()],
        },
        SitePreset {
            id: "gemini".into(),
            label: "Gemini / Google AI".into(),
            primary_domain: "gemini.google.com".into(),
            extra_domains: vec![
                "aicode.googleapis.com".into(),
                "generativelanguage.googleapis.com".into(),
            ],
        },
        SitePreset {
            id: "youtube".into(),
            label: "YouTube".into(),
            primary_domain: "youtube.com".into(),
            extra_domains: vec![
                "googlevideo.com".into(),
                "ytimg.com".into(),
                "youtu.be".into(),
            ],
        },
        SitePreset {
            id: "chatgpt".into(),
            label: "ChatGPT / OpenAI".into(),
            primary_domain: "chatgpt.com".into(),
            extra_domains: vec!["openai.com".into(), "oaiusercontent.com".into()],
        },
        SitePreset {
            id: "claude".into(),
            label: "Claude".into(),
            primary_domain: "claude.ai".into(),
            extra_domains: vec!["anthropic.com".into()],
        },
        SitePreset {
            id: "gmail".into(),
            label: "Gmail / 谷歌邮箱".into(),
            primary_domain: "imap.gmail.com".into(),
            extra_domains: vec![
                "mail.google.com".into(),
                "gmail.com".into(),
                "smtp.gmail.com".into(),
            ],
        },
        SitePreset {
            id: "telegram".into(),
            label: "Telegram".into(),
            primary_domain: "telegram.org".into(),
            extra_domains: vec!["t.me".into(), "tdesktop.com".into()],
        },
    ]
}

/// 规范化域名输入（去除协议、路径、端口、首尾空白与前导点，并转为小写）。
pub fn normalize_domain(raw: &str) -> String {
    let mut s = raw.trim().to_ascii_lowercase();
    for prefix in ["https://", "http://", "wss://", "ws://"] {
        if let Some(rest) = s.strip_prefix(prefix) {
            s = rest.to_string();
        }
    }
    if let Some((host, _)) = s.split_once('/') {
        s = host.to_string();
    }
    if let Some((host, _)) = s.split_once('?') {
        s = host.to_string();
    }
    if let Some((host, _)) = s.split_once(':') {
        s = host.to_string();
    }
    s = s.trim_matches('.').to_string();
    if let Some(rest) = s.strip_prefix("www.") {
        if rest.contains('.') {
            s = rest.to_string();
        }
    }
    s
}

/// 规范化匹配类型（仅允许 `DOMAIN-SUFFIX` 或 `DOMAIN`，默认 `DOMAIN-SUFFIX`）。
pub fn normalize_match_type(raw: &str) -> String {
    if raw.trim().eq_ignore_ascii_case("DOMAIN") {
        "DOMAIN".into()
    } else {
        "DOMAIN-SUFFIX".into()
    }
}

/// 规范化进程名（去除路径与首尾空白）。
pub fn normalize_process_name(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('"');
    let name = trimmed
        .rsplit(|c| c == '\\' || c == '/')
        .next()
        .unwrap_or(trimmed)
        .trim();
    name.to_string()
}

/// 判断主机名是否命中指定域名模式。
pub fn host_matches_domain(host: &str, pattern: &str, match_type: &str) -> bool {
    let h = normalize_domain(host);
    let p = normalize_domain(pattern);
    if h.is_empty() || p.is_empty() {
        return false;
    }
    if match_type.eq_ignore_ascii_case("DOMAIN") {
        h == p
    } else {
        h == p || h.ends_with(&format!(".{p}"))
    }
}

/// 判断某域名是否命中内置站点预设（按主域名或关联域名匹配）。
pub fn find_site_preset_for_domain(domain: &str) -> Option<SitePreset> {
    let norm = normalize_domain(domain);
    if norm.is_empty() {
        return None;
    }
    builtin_site_presets().into_iter().find(|preset| {
        host_matches_domain(&norm, &preset.primary_domain, "DOMAIN-SUFFIX")
            || preset
                .extra_domains
                .iter()
                .any(|d| host_matches_domain(&norm, d, "DOMAIN-SUFFIX"))
    })
}

/// 将任意主机名提炼为适合作为规则展示与归并的主域名。
/// 优先命中内置站点预设主域名；其次保留常见二级/三级有意义域名（如 `*.googleapis.com`、`*.google.com`），
/// 其余常见子域收敛至 eTLD+1，减少 CDN 碎片噪声。
pub fn canonical_site_domain(host: &str) -> String {
    let norm = normalize_domain(host);
    if norm.is_empty() {
        return String::new();
    }
    if let Some(preset) = find_site_preset_for_domain(&norm) {
        return preset.primary_domain;
    }
    // IP 地址直接原样返回
    if norm.parse::<std::net::IpAddr>().is_ok() {
        return norm;
    }
    let parts: Vec<&str> = norm.split('.').collect();
    if parts.len() <= 2 {
        return norm;
    }
    // 保留部分云服务/多产品根域的三级子域
    let tail2 = format!("{}.{}", parts[parts.len() - 2], parts[parts.len() - 1]);
    if matches!(
        tail2.as_str(),
        "googleapis.com" | "google.com" | "amazon.com" | "amazonaws.com" | "microsoft.com" | "live.com"
    ) {
        return format!("{}.{tail2}", parts[parts.len() - 3]);
    }
    // 常见双段公共后缀（如 .co.uk / .com.cn / .co.jp）
    let multi_tld = matches!(
        (parts[parts.len() - 2], parts[parts.len() - 1]),
        ("co" | "com" | "org" | "net" | "gov" | "edu" | "ac", "cn" | "uk" | "jp" | "hk" | "tw" | "au" | "kr" | "sg")
    );
    if multi_tld && parts.len() >= 3 {
        return format!("{}.{}.{}", parts[parts.len() - 3], parts[parts.len() - 2], parts[parts.len() - 1]);
    }
    tail2
}


/// 原始 Mihomo 活跃连接条目（核心聚合层与 Tauri 命令共享）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RawConnection {
    pub id: String,
    pub host: String,
    pub process: String,
    pub rule: String,
    pub rule_payload: String,
    pub target: String,
}

/// 活跃网站（仅由浏览器进程发出、按站点/域名聚合）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlClashActiveDomain {
    pub domain: String,
    pub label: String,
    pub connection_count: usize,
    pub processes: Vec<String>,
    pub from_browser: bool,
    pub from_foreground: bool,
    pub current_target: String,
    pub matched_rule: String,
    pub configured_target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub configured_outlet: Option<RouteOutletSpec>,
    pub preset_id: Option<String>,
    pub preset_extra_count: usize,
}

/// 非浏览器应用下默认折叠展示的子域名摘要项。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlClashAppDomainSummary {
    pub domain: String,
    pub connection_count: usize,
    pub current_target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub configured_target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub configured_outlet: Option<RouteOutletSpec>,
}

/// 活跃应用（按进程名「一应用一行」聚合，附带默认折叠的子域名摘要数组）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlClashActiveApp {
    pub process_name: String,
    pub connection_count: usize,
    pub current_target: String,
    pub matched_rule: String,
    pub configured_target: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub configured_outlet: Option<RouteOutletSpec>,
    pub is_recent_foreground: bool,
    pub is_browser: bool,
    #[serde(default)]
    pub domains: Vec<FlClashAppDomainSummary>,
}

/// 活跃连接分层聚合结果：
/// - `browser_sites`：仅浏览器进程的有效非噪声访问网站；
/// - `other_apps`：所有非浏览器进程「一应用一行」，含默认折叠的 `domains`；
/// - `all_apps`：全部活跃进程（含浏览器），供「应用规则」页一键点选进程使用。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AggregatedConnections {
    pub browser_sites: Vec<FlClashActiveDomain>,
    pub other_apps: Vec<FlClashActiveApp>,
    pub all_apps: Vec<FlClashActiveApp>,
}


/// 灵动岛收起态「浏览器重点站点出口」轻量上下文快照。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FlClashActiveSiteContext {
    pub domain: String,
    pub label: String,
    pub current_target: String,
    pub configured_target: Option<String>,
    pub connection_count: usize,
    pub browser: String,
    pub available_targets: Vec<String>,
}


/// 暴露给前端的策略组出口项（绝不含敏感信息）。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlClashProxyGroup {
    pub name: String,
    pub group_type: String,
    pub now: Option<String>,
    pub is_builtin: bool,
    pub is_preferred: bool,
    pub alive_nodes: usize,
    pub total_nodes: usize,
    pub now_alive: Option<bool>,
    pub is_selectable_outlet: bool,
}

/// 前端完整快照 DTO（严禁包含 Mihomo secret）。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlClashSnapshot {
    pub connected: bool,
    pub mihomo_version: Option<String>,
    pub controller: Option<String>,
    pub active_profile_id: Option<String>,
    pub active_profile_label: Option<String>,
    pub active_profile_has_script: bool,
    pub script_path: Option<String>,
    pub script_has_hook: bool,
    pub script_has_universal_hook: bool,
    pub script_has_tiered_dom_hook: bool,
    pub universal_pool_mounted: bool,
    pub tiered_dom_mounted: bool,
    pub hub_config_path: Option<String>,
    pub backup_exists: bool,
    pub hook_mounted: bool,
    pub mounted_provider_count: usize,
    pub rule_server_running: bool,
    pub rule_server_port: u16,
    pub rule_server_error: Option<String>,
    pub recent_foreground_app: Option<String>,
    pub proxy_groups: Vec<FlClashProxyGroup>,
    pub profiles: Vec<FlClashProfileCatalogItem>,
    pub slot_assignments: Vec<SlotAssignmentInfo>,
    pub slot_capacity: usize,
    pub default_resolved_node: Option<String>,
    pub domain_rule_overlaps: Vec<DomainRuleOverlapInfo>,
    pub browser_sites: Vec<FlClashActiveDomain>,
    pub other_apps: Vec<FlClashActiveApp>,
    pub active_domains: Vec<FlClashActiveDomain>,
    pub active_apps: Vec<FlClashActiveApp>,
    pub config: FlClashRoutingConfig,
    pub presets: Vec<SitePreset>,
    pub health: RoutingHealthSnapshot,
    pub error: Option<String>,
}

/// 规则修改/热重载操作回执。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlClashMutationResult {
    pub config: FlClashRoutingConfig,
    pub reloaded_providers: Vec<String>,
    pub closed_connections: usize,
    pub needs_flclash_reload: bool,
    pub message: String,
}

/// 脚本应用回执。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptApplyResult {
    pub created_backup: bool,
    pub imported_domain_count: usize,
    pub imported_app_count: usize,
    pub corrections: Vec<ScriptImportCorrection>,
    pub needs_flclash_reload: bool,
    pub message: String,
}


/// 固定总控配置导出信息 DTO。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HubConfigInfo {
    pub path: String,
    pub yaml: String,
}
