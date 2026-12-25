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

// === CORE_START ===
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};

pub const ROUTING_FILE: &str = "flclash_routing.json";
pub const HUB_CONFIG_FILE: &str = "desktophub-flclash-hub.yaml";
pub const SCHEMA_VERSION: u32 = 1;
pub const DEFAULT_LISTEN_PORT: u16 = 47891;
pub const HOOK_START_MARKER: &str = "// >>> DHL-ROUTING-START";
pub const HOOK_END_MARKER: &str = "// <<< DHL-ROUTING-END";
pub const NOOP_DOMAIN_RULE: &str = "DOMAIN,dhl-noop.invalid";
pub const UNIVERSAL_PROVIDER_NAME: &str = "dhl_all_profiles";
pub const DEFAULT_OUTLET_GROUP: &str = "dhl_default";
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

fn unquote_yaml_scalar(raw: &str) -> String {
    let t = raw.trim();
    if t.len() >= 2
        && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')))
    {
        return t[1..t.len() - 1].to_string();
    }
    t.to_string()
}

/// 从 `shared_preferences.json` 与 `config.yaml` 文本解析本机代理入口与认证信息（纯函数）。
pub fn parse_flclash_local_proxy(
    shared_prefs_json: Option<&str>,
    config_yaml: Option<&str>,
) -> Option<LocalProxyEndpoint> {
    let mut mixed_port: Option<u16> = None;
    let mut fallback_port: Option<u16> = None;
    let mut auth_basic: Option<String> = None;
    let mut tun_enabled: Option<bool> = None;

    if let Some(yaml) = config_yaml {
        let mut in_auth_block = false;
        let mut in_tun_block = false;
        for line in yaml.lines() {
            let trimmed_end = line.trim_end();
            if trimmed_end.trim().is_empty() || trimmed_end.trim_start().starts_with('#') {
                continue;
            }
            let indent = trimmed_end.len() - trimmed_end.trim_start().len();
            let content = trimmed_end.trim();
            if indent == 0 {
                in_auth_block = false;
                in_tun_block = false;
                if let Some(rest) = content.strip_prefix("mixed-port:") {
                    if let Ok(p) = unquote_yaml_scalar(rest).parse::<u16>() {
                        if p > 0 {
                            mixed_port = Some(p);
                        }
                    }
                } else if let Some(rest) = content.strip_prefix("port:") {
                    if let Ok(p) = unquote_yaml_scalar(rest).parse::<u16>() {
                        if p > 0 {
                            fallback_port = Some(p);
                        }
                    }
                } else if let Some(rest) = content.strip_prefix("authentication:") {
                    let r = rest.trim();
                    if r.is_empty() {
                        in_auth_block = true;
                    } else if r.starts_with('[') && r.ends_with(']') {
                        let inner = &r[1..r.len() - 1];
                        if let Some(first) = inner.split(',').next() {
                            let val = unquote_yaml_scalar(first);
                            if val.contains(':') {
                                auth_basic = Some(val);
                            }
                        }
                    }
                } else if content.starts_with("tun:") {
                    in_tun_block = true;
                }
            } else if in_auth_block && auth_basic.is_none() {
                if let Some(rest) = content.strip_prefix('-') {
                    let val = unquote_yaml_scalar(rest);
                    if val.contains(':') {
                        auth_basic = Some(val);
                    }
                }
            } else if in_tun_block && tun_enabled.is_none() {
                if let Some(rest) = content.strip_prefix("enable:") {
                    let val = unquote_yaml_scalar(rest).to_ascii_lowercase();
                    if val == "true" {
                        tun_enabled = Some(true);
                    } else if val == "false" {
                        tun_enabled = Some(false);
                    }
                }
            }
        }
    }

    if let Some(sp_text) = shared_prefs_json {
        if let Ok(root) = serde_json::from_str::<serde_json::Value>(sp_text) {
            let raw_cfg = root.get("flutter.config");
            let parsed_cfg: Option<serde_json::Value> = match raw_cfg {
                Some(serde_json::Value::String(s)) => serde_json::from_str(s).ok(),
                Some(other) => Some(other.clone()),
                None => None,
            };
            if let Some(patch) = parsed_cfg.and_then(|v| v.get("patchClashConfig").cloned()) {
                if mixed_port.is_none() {
                    if let Some(p) = patch.get("mixed-port").and_then(|v| v.as_u64()) {
                        if (1..=65535).contains(&p) {
                            mixed_port = Some(p as u16);
                        }
                    }
                }
                if fallback_port.is_none() {
                    if let Some(p) = patch.get("port").and_then(|v| v.as_u64()) {
                        if (1..=65535).contains(&p) {
                            fallback_port = Some(p as u16);
                        }
                    }
                }
                if tun_enabled.is_none() {
                    tun_enabled = patch
                        .get("tun")
                        .and_then(|t| t.get("enable"))
                        .and_then(|v| v.as_bool());
                }
                if auth_basic.is_none() {
                    if let Some(arr) = patch.get("authentication").and_then(|v| v.as_array()) {
                        for item in arr {
                            if let Some(s) = item.as_str() {
                                let clean = s.trim();
                                if clean.contains(':') {
                                    auth_basic = Some(clean.to_string());
                                    break;
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    let port = mixed_port.or(fallback_port)?;
    Some(LocalProxyEndpoint {
        host: "127.0.0.1".to_string(),
        port,
        auth_basic,
        tun_enabled,
    })
}

/// 生成干净、极简、零硬编码的 FlClash 固定总控配置 YAML。
pub fn build_fixed_hub_yaml(listen_port: u16) -> String {
    let port = if listen_port == 0 {
        DEFAULT_LISTEN_PORT
    } else {
        listen_port
    };
    format!(
        r#"# DesktopHub-Lite 固定总控配置（零硬编码订阅链接与密钥）
# 用法：在 FlClash 导入本文件并绑定通用脚本，后续增删订阅无需切换配置也不会掉接管。

mixed-port: 7890
allow-lan: false
mode: rule
log-level: info
find-process-mode: strict

dns:
  enable: true
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  nameserver:
    - 223.5.5.5
    - 119.29.29.29

proxy-providers:
  {UNIVERSAL_PROVIDER_NAME}:
    type: http
    url: "http://127.0.0.1:{port}/flclash/proxies/all.yaml"
    path: "./proxy_providers/{UNIVERSAL_PROVIDER_NAME}.yaml"
    interval: 86400
    health-check:
      enable: true
      url: "http://www.gstatic.com/generate_204"
      interval: 600
      lazy: true

proxy-groups:
  - name: {DEFAULT_OUTLET_GROUP}
    type: select
    use:
      - {UNIVERSAL_PROVIDER_NAME}
    include-all-proxies: true
    proxies:
      - DIRECT

rules:
  - DOMAIN-SUFFIX,imap.gmail.com,{DEFAULT_OUTLET_GROUP}
  - DOMAIN-SUFFIX,mail.google.com,{DEFAULT_OUTLET_GROUP}
  - GEOIP,LAN,DIRECT,no-resolve
  - GEOIP,CN,DIRECT
  - MATCH,{DEFAULT_OUTLET_GROUP}
"#
    )
}

/// 将固定总控配置 YAML 原子写入指定数据目录（内容未变化时不重复写盘）。
pub fn ensure_hub_config_file(data_root: &Path, listen_port: u16) -> Result<PathBuf, String> {
    std::fs::create_dir_all(data_root).map_err(|e| format!("无法创建数据目录：{e}"))?;
    let target = data_root.join(HUB_CONFIG_FILE);
    let desired = build_fixed_hub_yaml(listen_port);
    let needs_write = match std::fs::read_to_string(&target) {
        Ok(existing) => existing != desired,
        Err(_) => true,
    };
    if needs_write {
        let tmp = data_root.join(format!(".{HUB_CONFIG_FILE}.{}.tmp", std::process::id()));
        std::fs::write(&tmp, desired.as_bytes())
            .map_err(|e| format!("写入固定总控配置临时文件失败：{e}"))?;
        if let Err(err) = std::fs::rename(&tmp, &target) {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!("替换固定总控配置失败：{err}"));
        }
    }
    Ok(target)
}

/// 确保规则集中包含覆盖 `imap.gmail.com` / `mail.google.com` 的启用代理规则（返回是否发生变更）。
pub fn ensure_gmail_routing_rule(config: &mut FlClashRoutingConfig) -> bool {
    let already_covered = config.domain_rules.iter().any(|r| {
        r.enabled
            && (host_matches_domain("imap.gmail.com", &r.pattern, &r.match_type)
                || r.extra_domains
                    .iter()
                    .any(|e| host_matches_domain("imap.gmail.com", e, "DOMAIN-SUFFIX")))
    });
    if already_covered {
        return false;
    }
    config.domain_rules.push(FlClashDomainRule {
        id: format!("dom-{}", fnv1a_32_hex("imap.gmail.com")),
        label: "Gmail / 谷歌邮箱".into(),
        pattern: "imap.gmail.com".into(),
        match_type: "DOMAIN-SUFFIX".into(),
        extra_domains: vec![
            "mail.google.com".into(),
            "gmail.com".into(),
            "smtp.gmail.com".into(),
        ],
        target: DEFAULT_OUTLET_GROUP.into(),
        outlet: Some(RouteOutletSpec::Default),
        enabled: true,
    });
    true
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

/// 确定性同步 `slot_bindings`（保活已有映射、按序回收空槽、超过 16 槽的溢入 `overflow_keys`）。
pub fn sync_slot_bindings(config: &mut FlClashRoutingConfig) -> SlotSyncReport {
    let mut active_map: std::collections::BTreeMap<String, RouteOutletSpec> =
        std::collections::BTreeMap::new();
    for r in &config.domain_rules {
        if !r.enabled {
            continue;
        }
        let spec = effective_rule_outlet(r.outlet.as_ref(), &r.target);
        if let Some(key) = spec.outlet_key() {
            active_map.entry(key).or_insert(spec);
        }
    }
    for r in &config.app_rules {
        if !r.enabled {
            continue;
        }
        let spec = effective_rule_outlet(r.outlet.as_ref(), &r.target);
        if let Some(key) = spec.outlet_key() {
            active_map.entry(key).or_insert(spec);
        }
    }

    let prev_bindings = config.slot_bindings.clone();
    let mut next_bindings: HashMap<String, String> = HashMap::new();
    let mut used_slots: HashSet<String> = HashSet::new();

    // 1. 保活优先：已有绑定且仍在活跃集合中的 `outlet_key -> dhl_slot_XX` 原样保留，避免洗牌
    let mut keys_sorted: Vec<String> = active_map.keys().cloned().collect();
    keys_sorted.sort();
    for key in &keys_sorted {
        if let Some(slot) = prev_bindings.get(key) {
            if SLOT_NAMES.iter().any(|s| *s == slot) && used_slots.insert(slot.clone()) {
                next_bindings.insert(key.clone(), slot.clone());
            }
        }
    }

    // 2. 将空闲槽位按序分配给新出现的 `outlet_key`
    let mut overflow_keys = Vec::new();
    for key in &keys_sorted {
        if next_bindings.contains_key(key) {
            continue;
        }
        if let Some(free_slot) = SLOT_NAMES.iter().find(|s| !used_slots.contains(**s)) {
            let slot_str = (*free_slot).to_string();
            used_slots.insert(slot_str.clone());
            next_bindings.insert(key.clone(), slot_str);
        } else {
            overflow_keys.push(key.clone());
        }
    }

    // 3. 记录所有绑定发生变化的槽位（包含释放掉的旧槽与新占用的槽）
    let mut changed_set: HashSet<String> = HashSet::new();
    for (k, v) in &prev_bindings {
        if next_bindings.get(k) != Some(v) {
            changed_set.insert(v.clone());
        }
    }
    for (k, v) in &next_bindings {
        if prev_bindings.get(k) != Some(v) {
            changed_set.insert(v.clone());
        }
    }
    if !overflow_keys.is_empty() {
        changed_set.insert(DEFAULT_OUTLET_GROUP.into());
    }

    let mut changed_slots: Vec<String> = changed_set.into_iter().collect();
    changed_slots.sort();

    let mut active_assignments: Vec<(String, String, RouteOutletSpec)> = next_bindings
        .iter()
        .filter_map(|(k, slot)| active_map.get(k).map(|spec| (slot.clone(), k.clone(), spec.clone())))
        .collect();
    active_assignments.sort_by(|a, b| a.0.cmp(&b.0));

    config.slot_bindings = next_bindings;
    SlotSyncReport {
        changed_slots,
        overflow_keys,
        active_assignments,
    }
}

/// 根据通用槽位名或旧目标名，解析启用规则实际落入的槽位名（用于 `render_classical_yaml`）。
fn resolve_universal_slot_for_rule(
    config: &FlClashRoutingConfig,
    outlet: Option<&RouteOutletSpec>,
    target: &str,
) -> &'static str {
    let spec = effective_rule_outlet(outlet, target);
    match spec {
        RouteOutletSpec::Direct => "DIRECT",
        RouteOutletSpec::Reject => "REJECT",
        RouteOutletSpec::Default | RouteOutletSpec::LegacyGroup { .. } => DEFAULT_OUTLET_GROUP,
        RouteOutletSpec::ProfileAuto { .. } | RouteOutletSpec::ProfileNode { .. } => {
            if config.routing_mode == RoutingMode::Single {
                return DEFAULT_OUTLET_GROUP;
            }
            if let Some(key) = spec.outlet_key() {
                if let Some(slot) = config.slot_bindings.get(&key) {
                    if let Some(&static_slot) = SLOT_NAMES.iter().find(|s| **s == slot.as_str()) {
                        return static_slot;
                    }
                }
            }
            DEFAULT_OUTLET_GROUP
        }
    }
}

/// 按 slug 反查通用恒定目标名（19 个之一）。
fn universal_target_for_slug(slug: &str) -> Option<&'static str> {
    if fnv1a_32_hex("DIRECT") == slug {
        return Some("DIRECT");
    }
    if fnv1a_32_hex("REJECT") == slug {
        return Some("REJECT");
    }
    if fnv1a_32_hex(DEFAULT_OUTLET_GROUP) == slug {
        return Some(DEFAULT_OUTLET_GROUP);
    }
    for &slot in &SLOT_NAMES {
        if fnv1a_32_hex(slot) == slug {
            return Some(slot);
        }
    }
    None
}

/// 判断出口规格是否匹配批量迁移过滤条件。
pub fn rule_matches_outlet_filter(
    spec: &RouteOutletSpec,
    target: &str,
    from_profile_id: Option<&str>,
    from_node_name: Option<&str>,
    from_target: Option<&str>,
) -> bool {
    if let Some(pid) = from_profile_id.map(str::trim).filter(|s| !s.is_empty()) {
        return match spec {
            RouteOutletSpec::ProfileAuto { profile_id, .. } => {
                profile_id.trim() == pid && from_node_name.map(str::trim).unwrap_or("").is_empty()
            }
            RouteOutletSpec::ProfileNode {
                profile_id,
                node_name,
                ..
            } => {
                if profile_id.trim() != pid {
                    return false;
                }
                match from_node_name.map(str::trim).filter(|s| !s.is_empty()) {
                    Some(n) => node_name.trim() == n,
                    None => true,
                }
            }
            _ => false,
        };
    }
    if let Some(ft) = from_target.map(str::trim).filter(|s| !s.is_empty()) {
        return target.trim() == ft || spec.display_target_mirror() == ft;
    }
    false
}

/// 原子批量迁移引用某个失效配置/节点/旧目标的规则及默认出口，绝不误改 `DIRECT`/`REJECT`。
pub fn migrate_outlet_atomic(
    config: &mut FlClashRoutingConfig,
    from_profile_id: Option<&str>,
    from_node_name: Option<&str>,
    from_target: Option<&str>,
    to_outlet: RouteOutletSpec,
) -> Result<MigrateRulesReport, String> {
    let dest = to_outlet.normalized();
    let dest_mirror = dest.display_target_mirror();
    if dest_mirror.is_empty() {
        return Err("迁移目标出口不能为空".into());
    }
    let has_filter = from_profile_id.map(str::trim).filter(|s| !s.is_empty()).is_some()
        || from_target.map(str::trim).filter(|s| !s.is_empty()).is_some();
    if !has_filter {
        return Err("未指定需要迁移的源配置或出口".into());
    }

    let prev_slots = config.slot_bindings.clone();
    let mut report = MigrateRulesReport::default();
    let mut push_affected = |name: &str| {
        if !name.is_empty() && !report.affected_targets.iter().any(|x| x == name) {
            report.affected_targets.push(name.to_string());
        }
    };

    for rule in &mut config.domain_rules {
        let cur_spec = effective_rule_outlet(rule.outlet.as_ref(), &rule.target);
        if cur_spec.is_direct_or_reject() {
            continue;
        }
        if rule_matches_outlet_filter(&cur_spec, &rule.target, from_profile_id, from_node_name, from_target) {
            push_affected(&rule.target);
            rule.outlet = Some(dest.clone());
            rule.target = dest_mirror.clone();
            report.migrated_domain_count += 1;
            report.migrated_domains.push(rule.pattern.clone());
            for extra in &rule.extra_domains {
                report.migrated_domains.push(extra.clone());
            }
        }
    }

    for rule in &mut config.app_rules {
        let cur_spec = effective_rule_outlet(rule.outlet.as_ref(), &rule.target);
        if cur_spec.is_direct_or_reject() {
            continue;
        }
        if rule_matches_outlet_filter(&cur_spec, &rule.target, from_profile_id, from_node_name, from_target) {
            push_affected(&rule.target);
            rule.outlet = Some(dest.clone());
            rule.target = dest_mirror.clone();
            report.migrated_app_count += 1;
            report.migrated_processes.push(rule.process_name.clone());
        }
    }

    if let Some(ref cur_def) = config.default_outlet.clone() {
        let cur_def_mirror = cur_def.display_target_mirror();
        if !cur_def.is_direct_or_reject()
            && rule_matches_outlet_filter(cur_def, &cur_def_mirror, from_profile_id, from_node_name, from_target)
        {
            config.default_outlet = Some(dest.clone());
            push_affected(DEFAULT_OUTLET_GROUP);
        }
    }

    let slot_report = sync_slot_bindings(config);
    for s in prev_slots.values() {
        push_affected(s);
    }
    for s in slot_report.changed_slots {
        push_affected(&s);
    }
    push_affected(DEFAULT_OUTLET_GROUP);
    push_affected(&dest_mirror);

    Ok(report)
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

/// 原子批量迁移指定源出口的规则至目标出口（默认跳过未列出的 `DIRECT`/`REJECT`）。
pub fn migrate_rules_target_atomic(
    config: &mut FlClashRoutingConfig,
    from_targets: &[String],
    to_target: &str,
    switch_to_single: bool,
) -> Result<MigrateRulesReport, String> {
    let target = to_target.trim();
    if target.is_empty() {
        return Err("目标出口策略组不能为空".into());
    }
    let from_set: HashSet<String> = from_targets
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s != target)
        .collect();
    if from_set.is_empty() && !switch_to_single {
        return Err("未指定需要迁移的源订阅".into());
    }

    let mut report = MigrateRulesReport::default();
    let mut push_affected = |name: &str| {
        if !name.is_empty() && !report.affected_targets.iter().any(|x| x == name) {
            report.affected_targets.push(name.to_string());
        }
    };

    for rule in &mut config.domain_rules {
        if from_set.contains(rule.target.trim()) {
            push_affected(&rule.target);
            rule.target = target.to_string();
            report.migrated_domain_count += 1;
            report.migrated_domains.push(rule.pattern.clone());
            for extra in &rule.extra_domains {
                report.migrated_domains.push(extra.clone());
            }
        }
    }

    for rule in &mut config.app_rules {
        if from_set.contains(rule.target.trim()) {
            push_affected(&rule.target);
            rule.target = target.to_string();
            report.migrated_app_count += 1;
            report.migrated_processes.push(rule.process_name.clone());
        }
    }

    if switch_to_single {
        if let Some(prev) = config.primary_group.as_deref() {
            push_affected(prev);
        }
        config.routing_mode = RoutingMode::Single;
        config.primary_group = Some(target.to_string());
        push_affected(target);
    } else if let Some(prev) = config.primary_group.as_deref() {
        if from_set.contains(prev.trim()) {
            push_affected(prev);
            config.primary_group = Some(target.to_string());
        }
    }

    if report.migrated_domain_count > 0 || report.migrated_app_count > 0 {
        push_affected(target);
    }

    Ok(report)
}

/// 兼容解析 SQLite 小写与 Mihomo 大写键名的 `subscriptionInfo` JSON 值。
pub fn parse_subscription_info_value(val: &serde_json::Value) -> Option<SubscriptionTrafficInfo> {
    let obj = val.as_object()?;
    let read_u64 = |k1: &str, k2: &str| -> Option<u64> {
        obj.get(k1).or_else(|| obj.get(k2)).and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_i64().filter(|n| *n >= 0).map(|n| n as u64))
                .or_else(|| v.as_f64().filter(|n| n.is_finite() && *n >= 0.0).map(|n| n as u64))
        })
    };
    let upload = read_u64("upload", "Upload").unwrap_or(0);
    let download = read_u64("download", "Download").unwrap_or(0);
    let total = read_u64("total", "Total").unwrap_or(0);
    let expire = read_u64("expire", "Expire").filter(|&ts| ts > 0);
    if upload == 0 && download == 0 && total == 0 && expire.is_none() {
        return None;
    }
    Some(SubscriptionTrafficInfo {
        upload,
        download,
        total,
        expire,
    })
}

/// 解析 `subscription_info` JSON 字符串。
pub fn parse_subscription_info_json(raw: &str) -> Option<SubscriptionTrafficInfo> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "null" {
        return None;
    }
    let val: serde_json::Value = serde_json::from_str(trimmed).ok()?;
    parse_subscription_info_value(&val)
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

pub const MAX_ERROR_RECORDS: usize = 20;
pub const ERROR_WINDOW_MS: u64 = 60_000;
pub const ERROR_BURST_THRESHOLD: usize = 3;
pub const ERROR_DEDUP_MS: u64 = 2_000;

/// 代理报错有界环形缓冲与 60 秒滑动窗口聚合器。
#[derive(Clone, Debug, Default)]
pub struct ProxyErrorMonitor {
    records: VecDeque<ProxyErrorRecord>,
    next_id: u64,
    fatal_alert_active: bool,
    acknowledged_before_ms: u64,
}

impl ProxyErrorMonitor {
    fn push_record(
        &mut self,
        now_ms: u64,
        source: &str,
        host: &str,
        target: &str,
        summary: &str,
        fatal: bool,
    ) -> bool {
        let clean_host = sanitize_error_host(host);
        let clean_target = target.trim().chars().take(48).collect::<String>();
        let clean_summary = summary.trim().chars().take(96).collect::<String>();
        if clean_summary.is_empty() {
            return false;
        }
        // 2 秒内相同主机与摘要去重，避免连接重试风暴刷屏
        if self.records.iter().rev().take(6).any(|r| {
            now_ms.saturating_sub(r.timestamp_ms) <= ERROR_DEDUP_MS
                && r.source == source
                && r.host == clean_host
                && r.summary == clean_summary
        }) {
            if fatal {
                self.fatal_alert_active = true;
            }
            return false;
        }
        self.next_id = self.next_id.saturating_add(1);
        if self.records.len() >= MAX_ERROR_RECORDS {
            self.records.pop_front();
        }
        self.records.push_back(ProxyErrorRecord {
            id: self.next_id,
            timestamp_ms: now_ms,
            source: source.to_string(),
            host: clean_host,
            target: clean_target,
            summary: clean_summary,
        });
        if fatal {
            self.fatal_alert_active = true;
        }
        true
    }

    pub fn record_proxy_error(
        &mut self,
        now_ms: u64,
        host: &str,
        target: &str,
        summary: &str,
        fatal: bool,
    ) -> bool {
        self.push_record(now_ms, "proxy", host, target, summary, fatal)
    }

    pub fn record_control_error(&mut self, now_ms: u64, summary: &str) -> bool {
        self.push_record(now_ms, "control", "controller", "", summary, true)
    }

    pub fn clear(&mut self, now_ms: u64) {
        self.records.clear();
        self.fatal_alert_active = false;
        self.acknowledged_before_ms = now_ms;
    }

    /// 返回按时间倒序排列的最近报错列表（≤20）、60 秒窗口计数与是否点亮告警。
    pub fn snapshot(&self, now_ms: u64) -> (Vec<ProxyErrorRecord>, usize, bool) {
        let mut recent: Vec<ProxyErrorRecord> = self.records.iter().cloned().collect();
        recent.reverse();
        let window_count = self
            .records
            .iter()
            .filter(|r| {
                r.timestamp_ms >= self.acknowledged_before_ms
                    && now_ms.saturating_sub(r.timestamp_ms) <= ERROR_WINDOW_MS
            })
            .count();
        let active = self.fatal_alert_active || window_count >= ERROR_BURST_THRESHOLD;
        (recent, window_count, active)
    }
}

/// 脱敏错误主机名：剔除协议、凭据、路径、查询参数与端口，避免日志泄露敏感 URL。
fn sanitize_error_host(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    if s.is_empty() {
        return String::new();
    }
    if let Some(pos) = s.find("://") {
        s = s[pos + 3..].to_string();
    }
    if let Some(pos) = s.find('@') {
        s = s[pos + 1..].to_string();
    }
    for ch in ['/', '?', '#'] {
        if let Some(pos) = s.find(ch) {
            s.truncate(pos);
        }
    }
    if !s.starts_with('[') {
        if let Some((host_part, port_part)) = s.rsplit_once(':') {
            if !port_part.is_empty() && port_part.bytes().all(|b| b.is_ascii_digit()) {
                s = host_part.to_string();
            }
        }
    }
    s.trim_matches(|c| matches!(c, '"' | '\'' | '(' | ')' | ',' | ';'))
        .chars()
        .take(64)
        .collect()
}

fn extract_bracket_target(payload: &str) -> String {
    // 尝试提取 Mihomo 日志中 `using <target>` 或 `proxy <name> not found`
    if let Some(idx) = payload.find("using ") {
        let rest = payload[idx + 6..].trim();
        let tok = rest
            .split(|c: char| c == ' ' || c == '[' || c == ']' || c == ',' || c == ':')
            .next()
            .unwrap_or("")
            .trim();
        if !tok.is_empty() {
            return tok.to_string();
        }
    }
    if let Some(idx) = payload.to_ascii_lowercase().find("proxy ") {
        let rest = &payload[idx + 6..];
        if let Some(end) = rest.to_ascii_lowercase().find(" not found") {
            return rest[..end].trim().trim_matches('"').to_string();
        }
    }
    String::new()
}

fn extract_host_from_payload(payload: &str) -> String {
    // 优先提取 `--> host:port` 或 `dial ... host:port`
    if let Some(idx) = payload.find("--> ") {
        let rest = payload[idx + 4..].trim();
        let tok = rest.split_whitespace().next().unwrap_or("");
        let clean = sanitize_error_host(tok);
        if !clean.is_empty() {
            return clean;
        }
    }
    for token in payload.split_whitespace() {
        let t = token.trim_matches(|c: char| matches!(c, '"' | '\'' | '(' | ')' | ',' | ';' | '[' | ']'));
        if t.contains('.') && !t.starts_with("http") && !t.contains('/') {
            let candidate = sanitize_error_host(t);
            if candidate.contains('.')
                && candidate
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
            {
                return candidate;
            }
        }
    }
    String::new()
}

/// 解析一行 Mihomo `/logs?level=warning` NDJSON，过滤噪音后返回 `(host, target, summary, fatal)`。
pub fn parse_mihomo_log_line(line: &str) -> Option<(String, String, String, bool)> {
    let trimmed = line.trim();
    if !trimmed.starts_with('{') {
        return None;
    }
    let val: serde_json::Value = serde_json::from_str(trimmed).ok()?;
    let log_type = val
        .get("type")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if log_type != "warning" && log_type != "error" {
        return None;
    }
    let payload = val.get("payload").and_then(|v| v.as_str())?.trim();
    if payload.is_empty() {
        return None;
    }
    let lower = payload.to_ascii_lowercase();

    // 过滤常见无害噪音
    if lower.contains("mdns")
        || lower.contains("fake-ip")
        || lower.contains("use of closed network connection")
        || lower.contains("dns resolve failed") && lower.contains("aaaa")
        || lower.contains("wsarecv: an existing connection was forcibly closed")
        || lower.contains("broken pipe")
    {
        return None;
    }

    let (summary, fatal) = if lower.contains("not found") && lower.contains("proxy") {
        ("出口策略组不存在", true)
    } else if lower.contains("rule-provider") && (lower.contains("error") || lower.contains("fail")) {
        ("规则集更新失败", true)
    } else if lower.contains("proxy-provider") && (lower.contains("error") || lower.contains("fail")) {
        ("订阅拉取失败", true)
    } else if lower.contains("context deadline exceeded") || lower.contains("i/o timeout") || lower.contains("timed out") {
        ("代理连接超时", false)
    } else if lower.contains("tls handshake") || lower.contains("x509:") {
        ("TLS 握手失败", false)
    } else if lower.contains("unexpected eof") || lower.contains("eof") && lower.contains("dial") {
        ("代理连接被断开", false)
    } else if lower.contains("connection refused") {
        ("代理节点拒绝连接", false)
    } else if lower.contains("dial ")
        && (lower.contains("error") || lower.contains("failed") || lower.contains("reset"))
    {
        ("代理拨号失败", false)
    } else if lower.contains("connect failed") || log_type == "error" && lower.contains("fail") {
        ("代理请求失败", false)
    } else {
        return None;
    };

    let host = extract_host_from_payload(payload);
    let target = extract_bracket_target(payload);
    Some((host, target, summary.to_string(), fatal))
}

/// 生成供事件去重使用的告警状态签名。
pub fn health_alert_signature(snap: &RoutingHealthSnapshot) -> String {
    let mut parts = Vec::new();
    parts.push(if snap.connected { "1" } else { "0" }.to_string());
    parts.push(format!("{:?}", snap.overall_severity));
    parts.push(if snap.request_error_alert_active { "e1" } else { "e0" }.to_string());
    for a in &snap.alerts {
        parts.push(format!("{}:{:?}:{}:{}", a.id, a.severity, a.affected_rules, a.title));
    }
    parts.join("|")
}

/// 根据策略组详情、provider 流量、本地配置与报错监控快照纯函数计算分流健康状态。
pub fn evaluate_routing_health(
    config: &FlClashRoutingConfig,
    connected: bool,
    controller_error: Option<String>,
    groups: &[RawProxyGroupDetail],
    providers: &[RawProxyProviderDetail],
    profile_sub_info: Option<&SubscriptionTrafficInfo>,
    recent_errors: Vec<ProxyErrorRecord>,
    recent_error_window_count: usize,
    request_error_alert_active: bool,
    now_ms: u64,
) -> RoutingHealthSnapshot {
    let now_secs = now_ms / 1000;

    // 统计各原始规则目标被多少条启用规则引用
    let mut rule_ref_counts: HashMap<String, usize> = HashMap::new();
    for r in &config.domain_rules {
        if r.enabled && !is_direct_or_reject(&r.target) {
            *rule_ref_counts.entry(r.target.trim().to_string()).or_insert(0) += 1;
        }
    }
    for r in &config.app_rules {
        if r.enabled && !is_direct_or_reject(&r.target) {
            *rule_ref_counts.entry(r.target.trim().to_string()).or_insert(0) += 1;
        }
    }

    let primary_opt = config
        .primary_group
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let group_map: HashMap<&str, &RawProxyGroupDetail> = groups
        .iter()
        .map(|g| (g.name.as_str(), g))
        .collect();

    // 收集可绑定节点的 HTTP proxy providers（忽略 Compatible 默认容器）
    let http_providers: Vec<(&RawProxyProviderDetail, HashSet<&str>)> = providers
        .iter()
        .filter(|p| !p.vehicle_type.eq_ignore_ascii_case("Compatible"))
        .map(|p| {
            let set: HashSet<&str> = p.node_names.iter().map(String::as_str).collect();
            (p, set)
        })
        .collect();

    let mut subscriptions: Vec<SubscriptionHealthItem> = Vec::new();
    let mut healthy_candidate_count = 0usize;

    // 1. 评估当前真实存在的非内置策略组
    for g in groups {
        if g.is_builtin || is_builtin_outlet(&g.name) {
            continue;
        }
        // 通过节点交集自动把策略组关联到对应的 HTTP proxy-provider
        let mut best_provider: Option<(&RawProxyProviderDetail, usize)> = None;
        for (p, p_nodes) in &http_providers {
            if p_nodes.is_empty() {
                continue;
            }
            let overlap = g
                .all_nodes
                .iter()
                .filter(|n| !is_direct_or_reject(n) && p_nodes.contains(n.as_str()))
                .count();
            if overlap > 0 && best_provider.map(|(_, c)| overlap > c).unwrap_or(true) {
                best_provider = Some((*p, overlap));
            }
        }

        let (sub_info, total_nodes, alive_nodes) = if let Some((p, _)) = best_provider {
            let info = p.subscription_info.as_ref().or(profile_sub_info);
            (info, p.total_nodes.max(g.total_nodes), p.alive_nodes)
        } else {
            (profile_sub_info, g.total_nodes, g.alive_nodes)
        };

        let (used_bytes, total_bytes, remaining_bytes, remaining_percent, expire_timestamp) =
            if let Some(info) = sub_info {
                let used = info.upload.saturating_add(info.download);
                let total = info.total;
                let rem = total.saturating_sub(used);
                let pct = if total > 0 {
                    Some(((rem as f64 / total as f64) * 1000.0).round() / 10.0)
                } else {
                    None
                };
                (used, total, rem, pct, info.expire)
            } else {
                (0, 0, 0, None, None)
            };

        let (severity, issue_code, reason) = if total_bytes > 0 && used_bytes >= total_bytes {
            (
                HealthSeverity::Error,
                SubscriptionIssueCode::Exhausted,
                "流量已耗尽".into(),
            )
        } else if let Some(exp) = expire_timestamp.filter(|&e| e > 0 && e <= now_secs) {
            let _ = exp;
            (
                HealthSeverity::Error,
                SubscriptionIssueCode::Expired,
                "已过期".into(),
            )
        } else if total_nodes == 0 || alive_nodes == 0 {
            (
                HealthSeverity::Error,
                SubscriptionIssueCode::NoAliveNodes,
                "无可用节点".into(),
            )
        } else if let Some(pct) = remaining_percent.filter(|&p| p < 5.0) {
            (
                HealthSeverity::Warning,
                SubscriptionIssueCode::LowTraffic,
                format!("仅剩 {pct:.1}%"),
            )
        } else if g.now_alive == Some(false) {
            (
                HealthSeverity::Warning,
                SubscriptionIssueCode::NoAliveNodes,
                "当前节点不可用".into(),
            )
        } else {
            (HealthSeverity::Ok, SubscriptionIssueCode::None, String::new())
        };

        if severity == HealthSeverity::Ok {
            healthy_candidate_count += 1;
        }

        let is_primary = primary_opt.map(|p| p == g.name).unwrap_or(false);
        let referenced_rule_count = rule_ref_counts.get(&g.name).copied().unwrap_or(0);
        let muted = config.is_target_muted(&g.name);
        subscriptions.push(SubscriptionHealthItem {
            name: g.name.clone(),
            exists: true,
            is_primary,
            referenced_rule_count,
            used_bytes,
            total_bytes,
            remaining_bytes,
            remaining_percent,
            expire_timestamp,
            total_nodes,
            alive_nodes,
            now_node: g.now.clone(),
            now_alive: g.now_alive,
            severity,
            issue_code,
            reason,
            muted,
        });
    }

    // 2. 检测悬空/已失效的规则或主订阅引用（仅在已连接拿到完整策略组时判定，避免离线误报）
    if connected {
        let mut missing_names: HashSet<String> = HashSet::new();
        for name in rule_ref_counts.keys() {
            if !group_map.contains_key(name.as_str()) {
                missing_names.insert(name.clone());
            }
        }
        if let Some(p) = primary_opt {
            if !is_builtin_outlet(p) && !group_map.contains_key(p) {
                missing_names.insert(p.to_string());
            }
        }
        let mut missing_sorted: Vec<String> = missing_names.into_iter().collect();
        missing_sorted.sort();
        for name in missing_sorted {
            let referenced_rule_count = rule_ref_counts.get(&name).copied().unwrap_or(0);
            let is_primary = primary_opt.map(|p| p == name).unwrap_or(false);
            let muted = config.is_target_muted(&name);
            subscriptions.push(SubscriptionHealthItem {
                name,
                exists: false,
                is_primary,
                referenced_rule_count,
                used_bytes: 0,
                total_bytes: 0,
                remaining_bytes: 0,
                remaining_percent: None,
                expire_timestamp: None,
                total_nodes: 0,
                alive_nodes: 0,
                now_node: None,
                now_alive: Some(false),
                severity: HealthSeverity::Error,
                issue_code: SubscriptionIssueCode::Missing,
                reason: "订阅已失效".into(),
                muted,
            });
        }
    }

    subscriptions.sort_by(|a, b| {
        b.is_primary
            .cmp(&a.is_primary)
            .then_with(|| b.severity.cmp(&a.severity))
            .then_with(|| b.referenced_rule_count.cmp(&a.referenced_rule_count))
            .then_with(|| a.name.cmp(&b.name))
    });

    // 3. 聚合顶层告警条
    let mut alerts: Vec<RoutingAlertItem> = Vec::new();
    if !connected {
        alerts.push(RoutingAlertItem {
            id: "controller-disconnected".into(),
            severity: HealthSeverity::Error,
            code: "fetch_error".into(),
            target: None,
            title: "无法连接 FlClash".into(),
            detail: controller_error
                .clone()
                .unwrap_or_else(|| "请确认 FlClash 正在运行".into()),
            affected_rules: 0,
            can_migrate: false,
        });
    } else {
        let single_primary_healthy = config.routing_mode == RoutingMode::Single
            && primary_opt
                .and_then(|p| subscriptions.iter().find(|s| s.name == p))
                .map(|s| s.exists && s.severity != HealthSeverity::Error)
                .unwrap_or(false);

        for s in &subscriptions {
            if s.severity == HealthSeverity::Ok || s.muted {
                continue;
            }
            // 闲置订阅（无启用规则引用且非主出口）默认不触发顶部告警与红点
            let in_scope = match config.routing_mode {
                RoutingMode::Single => s.is_primary || (!s.exists && s.referenced_rule_count > 0),
                RoutingMode::Multi => s.referenced_rule_count > 0 || s.is_primary,
            };
            if !in_scope {
                continue;
            }

            // 单订阅模式下若当前主订阅健康，历史失效订阅规则已被自动映射走主订阅，仅降级为提示清理
            let alert_severity = if config.routing_mode == RoutingMode::Single
                && !s.is_primary
                && !s.exists
                && single_primary_healthy
            {
                HealthSeverity::Warning
            } else {
                s.severity
            };

            let code = match s.issue_code {
                SubscriptionIssueCode::Exhausted => "exhausted",
                SubscriptionIssueCode::LowTraffic => "low_traffic",
                SubscriptionIssueCode::Expired => "expired",
                SubscriptionIssueCode::Missing => "missing",
                SubscriptionIssueCode::NoAliveNodes => "no_alive_nodes",
                SubscriptionIssueCode::FetchError => "fetch_error",
                SubscriptionIssueCode::None => "warning",
            };
            let title = match s.issue_code {
                SubscriptionIssueCode::Exhausted => format!("{} 流量已耗尽", s.name),
                SubscriptionIssueCode::Expired => format!("{} 已过期", s.name),
                SubscriptionIssueCode::Missing => {
                    if s.referenced_rule_count > 0 {
                        format!("{} 已失效（{}条规则）", s.name, s.referenced_rule_count)
                    } else {
                        format!("{} 已失效", s.name)
                    }
                }
                SubscriptionIssueCode::NoAliveNodes => format!("{} {}", s.name, s.reason),
                SubscriptionIssueCode::LowTraffic => format!("{} 流量紧张（{}）", s.name, s.reason),
                _ => format!("{} 异常", s.name),
            };
            let detail = if s.exists && s.total_nodes > 0 {
                format!("存活 {}/{} 节点", s.alive_nodes, s.total_nodes)
            } else if s.referenced_rule_count > 0 {
                format!("影响 {} 条启用规则", s.referenced_rule_count)
            } else {
                s.reason.clone()
            };
            let can_migrate = healthy_candidate_count > 0
                && (s.referenced_rule_count > 0 || s.is_primary)
                && (s.issue_code != SubscriptionIssueCode::LowTraffic || s.is_primary);
            alerts.push(RoutingAlertItem {
                id: format!("{code}:{}", s.name),
                severity: alert_severity,
                code: code.into(),
                target: Some(s.name.clone()),
                title,
                detail,
                affected_rules: s.referenced_rule_count,
                can_migrate,
            });
        }
    }

    let all_errors_muted = !recent_errors.is_empty()
        && recent_errors
            .iter()
            .all(|e| !e.target.trim().is_empty() && config.is_target_muted(&e.target));
    if request_error_alert_active && !all_errors_muted {
        let count_display = recent_error_window_count.max(recent_errors.len().min(1));
        let detail = recent_errors
            .first()
            .map(|e| {
                if e.host.is_empty() {
                    e.summary.clone()
                } else {
                    format!("{} · {}", e.host, e.summary)
                }
            })
            .unwrap_or_else(|| "请检查节点或切换订阅".into());
        alerts.push(RoutingAlertItem {
            id: "request-errors".into(),
            severity: HealthSeverity::Error,
            code: "request_errors".into(),
            target: recent_errors
                .first()
                .map(|e| e.target.clone())
                .filter(|s| !s.is_empty()),
            title: format!("代理请求报错 · 最近 {count_display} 次失败"),
            detail,
            affected_rules: 0,
            can_migrate: false,
        });
    }

    alerts.sort_by(|a, b| b.severity.cmp(&a.severity).then_with(|| a.id.cmp(&b.id)));
    let overall_severity = alerts
        .iter()
        .map(|a| a.severity)
        .max()
        .unwrap_or(HealthSeverity::Ok);
    let has_severe_alert = overall_severity == HealthSeverity::Error;

    RoutingHealthSnapshot {
        checked_at_ms: now_ms,
        connected,
        overall_severity,
        has_severe_alert,
        alerts,
        subscriptions,
        recent_errors,
        recent_error_window_count,
        request_error_alert_active,
        controller_error,
    }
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

/// 原子更新或新增一条域名规则（严格单归属约束：同一主域名只归属一个出口）。
/// 返回需要热重载的受影响出口/槽位集合（去重，包含旧出口与新出口及变更槽位）及被覆盖/新增的规则。
pub fn upsert_domain_rule_atomic(
    config: &mut FlClashRoutingConfig,
    mut incoming: FlClashDomainRule,
) -> Result<(FlClashDomainRule, Vec<String>), String> {
    incoming.pattern = normalize_domain(&incoming.pattern);
    if incoming.pattern.is_empty() {
        return Err("域名不能为空".into());
    }
    if let Some(spec) = incoming.outlet.take() {
        let norm = spec.normalized();
        incoming.target = norm.display_target_mirror();
        incoming.outlet = Some(norm);
    } else {
        incoming.target = incoming.target.trim().to_string();
    }
    if incoming.target.is_empty() {
        return Err("出口策略组不能为空".into());
    }
    incoming.match_type = normalize_match_type(&incoming.match_type);
    incoming.label = incoming.label.trim().to_string();

    let mut clean_extras = Vec::new();
    let mut seen_domains = HashSet::new();
    seen_domains.insert(incoming.pattern.clone());
    for extra in incoming.extra_domains {
        let d = normalize_domain(&extra);
        if !d.is_empty() && seen_domains.insert(d.clone()) {
            clean_extras.push(d);
        }
    }
    incoming.extra_domains = clean_extras;

    if incoming.id.trim().is_empty() {
        incoming.id = format!("dom-{}", fnv1a_32_hex(&incoming.pattern));
    }

    let prev_slots = config.slot_bindings.clone();
    let prev_tiers: HashMap<String, (DomainRuleTier, String, &'static str)> =
        compile_domain_entries(config)
            .into_iter()
            .map(|e| {
                let key = format!("{}:{}:{}", e.rule_id, e.match_type, e.domain);
                let slot = resolve_universal_slot_for_rule(config, e.outlet.as_ref(), &e.target);
                (key, (e.tier, e.target, slot))
            })
            .collect();
    let mut affected = Vec::new();
    let mut push_target = |t: &str| {
        if !t.is_empty() && !affected.iter().any(|x| x == t) {
            affected.push(t.to_string());
        }
    };

    // 单归属约束：移除与当前 id 相同或主域名相同的旧规则，记录其旧出口
    let mut insert_at: Option<usize> = None;
    let mut idx = 0;
    while idx < config.domain_rules.len() {
        let same_id = config.domain_rules[idx].id == incoming.id;
        let same_pattern = normalize_domain(&config.domain_rules[idx].pattern) == incoming.pattern;
        if same_id || same_pattern {
            let removed = config.domain_rules.remove(idx);
            let old_slot = resolve_universal_slot_for_rule(config, removed.outlet.as_ref(), &removed.target);
            push_target(&removed.target);
            if old_slot != DEFAULT_OUTLET_GROUP || removed.outlet.is_some() {
                push_target(old_slot);
            }
            if insert_at.is_none() {
                insert_at = Some(idx);
            }
        } else {
            idx += 1;
        }
    }

    push_target(&incoming.target);
    if let Some(pos) = insert_at {
        config.domain_rules.insert(pos.min(config.domain_rules.len()), incoming.clone());
    } else {
        config.domain_rules.insert(0, incoming.clone());
    }

    let slot_report = sync_slot_bindings(config);
    for s in slot_report.changed_slots {
        push_target(&s);
    }
    let new_slot = resolve_universal_slot_for_rule(config, incoming.outlet.as_ref(), &incoming.target);
    if new_slot != DEFAULT_OUTLET_GROUP || incoming.outlet.is_some() {
        push_target(new_slot);
    }
    if prev_slots != config.slot_bindings || incoming.outlet.is_some() {
        push_target(DEFAULT_OUTLET_GROUP);
    }

    // 若其他启用规则因父子域名覆盖关系发生分层升降级，将其所在槽位/目标纳入热重载集合
    for e in compile_domain_entries(config) {
        if e.rule_id == incoming.id {
            continue;
        }
        let key = format!("{}:{}:{}", e.rule_id, e.match_type, e.domain);
        if let Some((prev_tier, prev_target, prev_slot)) = prev_tiers.get(&key) {
            if *prev_tier != e.tier {
                let eff_slot = resolve_universal_slot_for_rule(config, e.outlet.as_ref(), &e.target);
                push_target(&e.target);
                push_target(prev_target);
                if eff_slot != DEFAULT_OUTLET_GROUP || e.outlet.is_some() {
                    push_target(eff_slot);
                }
                if *prev_slot != DEFAULT_OUTLET_GROUP {
                    push_target(prev_slot);
                }
            }
        }
    }

    Ok((incoming, affected))
}

/// 删除一条域名规则，返回被删规则与受影响出口/槽位。
pub fn delete_domain_rule_atomic(
    config: &mut FlClashRoutingConfig,
    id: &str,
) -> Option<(FlClashDomainRule, Vec<String>)> {
    let prev_tiers: HashMap<String, (DomainRuleTier, String, &'static str)> =
        compile_domain_entries(config)
            .into_iter()
            .map(|e| {
                let key = format!("{}:{}:{}", e.rule_id, e.match_type, e.domain);
                let slot = resolve_universal_slot_for_rule(config, e.outlet.as_ref(), &e.target);
                (key, (e.tier, e.target, slot))
            })
            .collect();
    let pos = config.domain_rules.iter().position(|r| r.id == id)?;
    let removed = config.domain_rules.remove(pos);
    let old_slot = resolve_universal_slot_for_rule(config, removed.outlet.as_ref(), &removed.target);
    let mut affected = vec![removed.target.clone()];
    if !affected.iter().any(|x| x == old_slot) {
        affected.push(old_slot.to_string());
    }
    let slot_report = sync_slot_bindings(config);
    for s in slot_report.changed_slots {
        if !affected.iter().any(|x| x == &s) {
            affected.push(s);
        }
    }
    if !affected.iter().any(|x| x == DEFAULT_OUTLET_GROUP) {
        affected.push(DEFAULT_OUTLET_GROUP.into());
    }
    for e in compile_domain_entries(config) {
        let key = format!("{}:{}:{}", e.rule_id, e.match_type, e.domain);
        if let Some((prev_tier, prev_target, prev_slot)) = prev_tiers.get(&key) {
            if *prev_tier != e.tier {
                let eff_slot = resolve_universal_slot_for_rule(config, e.outlet.as_ref(), &e.target);
                for cand in [e.target.as_str(), prev_target.as_str(), eff_slot, *prev_slot] {
                    if !cand.is_empty() && !affected.iter().any(|x| x == cand) {
                        affected.push(cand.to_string());
                    }
                }
            }
        }
    }
    Some((removed, affected))
}

/// 原子更新或新增一条应用进程规则（严格单归属约束：不区分大小写的同一进程名只归属一个出口）。
pub fn upsert_app_rule_atomic(
    config: &mut FlClashRoutingConfig,
    mut incoming: FlClashAppRule,
) -> Result<(FlClashAppRule, Vec<String>), String> {
    incoming.process_name = normalize_process_name(&incoming.process_name);
    if incoming.process_name.is_empty() {
        return Err("进程名不能为空".into());
    }
    if let Some(spec) = incoming.outlet.take() {
        let norm = spec.normalized();
        incoming.target = norm.display_target_mirror();
        incoming.outlet = Some(norm);
    } else {
        incoming.target = incoming.target.trim().to_string();
    }
    if incoming.target.is_empty() {
        return Err("出口策略组不能为空".into());
    }
    incoming.label = incoming.label.trim().to_string();
    if incoming.id.trim().is_empty() {
        incoming.id = format!("app-{}", fnv1a_32_hex(&incoming.process_name.to_ascii_lowercase()));
    }

    let prev_slots = config.slot_bindings.clone();
    let mut affected = Vec::new();
    let mut push_target = |t: &str| {
        if !t.is_empty() && !affected.iter().any(|x| x == t) {
            affected.push(t.to_string());
        }
    };

    let mut insert_at: Option<usize> = None;
    let mut idx = 0;
    while idx < config.app_rules.len() {
        let same_id = config.app_rules[idx].id == incoming.id;
        let same_proc = config.app_rules[idx]
            .process_name
            .eq_ignore_ascii_case(&incoming.process_name);
        if same_id || same_proc {
            let removed = config.app_rules.remove(idx);
            let old_slot = resolve_universal_slot_for_rule(config, removed.outlet.as_ref(), &removed.target);
            push_target(&removed.target);
            if old_slot != DEFAULT_OUTLET_GROUP || removed.outlet.is_some() {
                push_target(old_slot);
            }
            if insert_at.is_none() {
                insert_at = Some(idx);
            }
        } else {
            idx += 1;
        }
    }

    push_target(&incoming.target);
    if let Some(pos) = insert_at {
        config.app_rules.insert(pos.min(config.app_rules.len()), incoming.clone());
    } else {
        config.app_rules.insert(0, incoming.clone());
    }

    let slot_report = sync_slot_bindings(config);
    for s in slot_report.changed_slots {
        push_target(&s);
    }
    let new_slot = resolve_universal_slot_for_rule(config, incoming.outlet.as_ref(), &incoming.target);
    if new_slot != DEFAULT_OUTLET_GROUP || incoming.outlet.is_some() {
        push_target(new_slot);
    }
    if prev_slots != config.slot_bindings || incoming.outlet.is_some() {
        push_target(DEFAULT_OUTLET_GROUP);
    }

    Ok((incoming, affected))
}

/// 删除一条应用规则，返回被删规则与受影响出口/槽位。
pub fn delete_app_rule_atomic(
    config: &mut FlClashRoutingConfig,
    id: &str,
) -> Option<(FlClashAppRule, Vec<String>)> {
    let pos = config.app_rules.iter().position(|r| r.id == id)?;
    let removed = config.app_rules.remove(pos);
    let old_slot = resolve_universal_slot_for_rule(config, removed.outlet.as_ref(), &removed.target);
    let mut affected = vec![removed.target.clone()];
    if !affected.iter().any(|x| x == old_slot) {
        affected.push(old_slot.to_string());
    }
    let slot_report = sync_slot_bindings(config);
    for s in slot_report.changed_slots {
        if !affected.iter().any(|x| x == &s) {
            affected.push(s);
        }
    }
    if !affected.iter().any(|x| x == DEFAULT_OUTLET_GROUP) {
        affected.push(DEFAULT_OUTLET_GROUP.into());
    }
    Some((removed, affected))
}

#[derive(Clone, Debug)]
struct CompiledDomainEntry {
    rule_id: String,
    match_type: String,
    domain: String,
    target: String,
    outlet: Option<RouteOutletSpec>,
    is_extra: bool,
    rule_idx: usize,
    order_idx: usize,
    shadow_depth: usize,
    tier: DomainRuleTier,
}

fn effective_domain_outlet_identity(config: &FlClashRoutingConfig, rule: &FlClashDomainRule) -> String {
    let spec = effective_rule_outlet(rule.outlet.as_ref(), &rule.target);
    match spec {
        RouteOutletSpec::Direct => "direct".into(),
        RouteOutletSpec::Reject => "reject".into(),
        RouteOutletSpec::Default => "default".into(),
        RouteOutletSpec::ProfileAuto { profile_id, .. } => {
            if config.routing_mode == RoutingMode::Single {
                "default".into()
            } else {
                format!("auto:{profile_id}")
            }
        }
        RouteOutletSpec::ProfileNode {
            profile_id,
            node_name,
            ..
        } => {
            if config.routing_mode == RoutingMode::Single {
                "default".into()
            } else {
                format!("node:{profile_id}:{node_name}")
            }
        }
        RouteOutletSpec::LegacyGroup { group_name } => {
            if config.routing_mode == RoutingMode::Single {
                if let Some(ref primary) = config.primary_group {
                    let p = primary.trim();
                    if !p.is_empty() {
                        return format!("legacy:{p}");
                    }
                }
            }
            format!("legacy:{group_name}")
        }
    }
}

fn entry_strictly_more_specific(a_type: &str, a_dom: &str, b_type: &str, b_dom: &str) -> bool {
    if b_type != "DOMAIN-SUFFIX" {
        return false;
    }
    if a_type == "DOMAIN" {
        a_dom == b_dom || a_dom.ends_with(&format!(".{b_dom}"))
    } else {
        a_dom.ends_with(&format!(".{b_dom}"))
    }
}

fn depth_to_tier(depth: usize) -> DomainRuleTier {
    match depth {
        0 => DomainRuleTier::Base,
        1 => DomainRuleTier::P1,
        2 => DomainRuleTier::P2,
        _ => DomainRuleTier::P3,
    }
}

fn tier_for_dom_kind(kind: &str) -> Option<DomainRuleTier> {
    match kind {
        "dom-exact" => Some(DomainRuleTier::Exact),
        "dom-p3" => Some(DomainRuleTier::P3),
        "dom-p2" => Some(DomainRuleTier::P2),
        "dom-p1" => Some(DomainRuleTier::P1),
        _ => None,
    }
}

fn expand_enabled_domain_entries(config: &FlClashRoutingConfig) -> Vec<CompiledDomainEntry> {
    let mut expanded = Vec::new();
    let mut order_idx = 0usize;
    for (rule_idx, rule) in config.domain_rules.iter().enumerate() {
        if !rule.enabled {
            continue;
        }
        let mut seen_in_rule: HashSet<String> = HashSet::new();
        let primary = normalize_domain(&rule.pattern);
        if !primary.is_empty() {
            let mtype = normalize_match_type(&rule.match_type);
            seen_in_rule.insert(primary.clone());
            expanded.push(CompiledDomainEntry {
                rule_id: rule.id.clone(),
                match_type: mtype,
                domain: primary,
                target: rule.target.clone(),
                outlet: rule.outlet.clone(),
                is_extra: false,
                rule_idx,
                order_idx,
                shadow_depth: 0,
                tier: DomainRuleTier::Base,
            });
            order_idx += 1;
        }
        for extra in &rule.extra_domains {
            let d = normalize_domain(extra);
            if !d.is_empty() && seen_in_rule.insert(d.clone()) {
                expanded.push(CompiledDomainEntry {
                    rule_id: rule.id.clone(),
                    match_type: "DOMAIN-SUFFIX".into(),
                    domain: d,
                    target: rule.target.clone(),
                    outlet: rule.outlet.clone(),
                    is_extra: true,
                    rule_idx,
                    order_idx,
                    shadow_depth: 0,
                    tier: DomainRuleTier::Base,
                });
                order_idx += 1;
            }
        }
    }
    expanded
}

fn compute_suffix_depth_map(suffixes: impl Iterator<Item = String>) -> HashMap<String, usize> {
    let mut suffix_list: Vec<String> = suffixes.collect::<HashSet<_>>().into_iter().collect();
    suffix_list.sort_by(|a, b| a.len().cmp(&b.len()).then_with(|| a.cmp(b)));
    let mut depth_map: HashMap<String, usize> = HashMap::with_capacity(suffix_list.len());
    for dom in suffix_list {
        let mut max_parent: Option<usize> = None;
        for (idx, ch) in dom.char_indices() {
            if ch == '.' {
                let parent = &dom[idx + 1..];
                if let Some(&pd) = depth_map.get(parent) {
                    max_parent = Some(max_parent.map_or(pd, |cur| cur.max(pd)));
                }
            }
        }
        depth_map.insert(dom, max_parent.map_or(0, |v| v + 1));
    }
    depth_map
}

/// 编译启用域名规则：主域优先于 `extra_domains` 去重，并按祖先覆盖深度计算防截胡分层。
fn compile_domain_entries(config: &FlClashRoutingConfig) -> Vec<CompiledDomainEntry> {
    let expanded = expand_enabled_domain_entries(config);
    let mut winners: HashMap<(String, String), CompiledDomainEntry> = HashMap::new();
    for entry in expanded {
        let key = (entry.match_type.clone(), entry.domain.clone());
        match winners.get(&key) {
            None => {
                winners.insert(key, entry);
            }
            Some(prev) => {
                let replace = (prev.is_extra && !entry.is_extra)
                    || (prev.is_extra == entry.is_extra && entry.rule_idx < prev.rule_idx);
                if replace {
                    winners.insert(key, entry);
                }
            }
        }
    }

    let depth_map = compute_suffix_depth_map(
        winners
            .values()
            .filter(|e| e.match_type == "DOMAIN-SUFFIX")
            .map(|e| e.domain.clone()),
    );

    let mut out: Vec<CompiledDomainEntry> = winners.into_values().collect();
    for e in &mut out {
        if e.match_type == "DOMAIN" {
            e.shadow_depth = 0;
            e.tier = DomainRuleTier::Exact;
        } else {
            let depth = depth_map.get(&e.domain).copied().unwrap_or(0);
            e.shadow_depth = depth;
            e.tier = depth_to_tier(depth);
        }
    }
    out
}

/// 分析启用域名规则之间的真实冲突（同域异出口）与父子覆盖提权保护关系（子域优先于父域）。
pub fn analyze_domain_rule_overlaps(config: &FlClashRoutingConfig) -> Vec<DomainRuleOverlapInfo> {
    let expanded = expand_enabled_domain_entries(config);
    let compiled = compile_domain_entries(config);
    let depth_map = compute_suffix_depth_map(
        compiled
            .iter()
            .filter(|e| e.match_type == "DOMAIN-SUFFIX")
            .map(|e| e.domain.clone()),
    );
    let identities: HashMap<String, String> = config
        .domain_rules
        .iter()
        .filter(|r| r.enabled)
        .map(|r| (r.id.clone(), effective_domain_outlet_identity(config, r)))
        .collect();

    let mut out = Vec::new();
    for rule in &config.domain_rules {
        if !rule.enabled {
            continue;
        }
        let Some(my_ident) = identities.get(&rule.id) else {
            continue;
        };
        let my_entries: Vec<&CompiledDomainEntry> =
            expanded.iter().filter(|e| e.rule_id == rule.id).collect();
        if my_entries.is_empty() {
            continue;
        }

        let mut conflict_ids: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
        let mut conflict_domains: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
        let mut conflict_tier = DomainRuleTier::Base;

        let mut prio_ids: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
        let mut prio_parents: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();
        let mut prio_domain = String::new();
        let mut prio_tier = DomainRuleTier::Base;

        for a in &my_entries {
            let a_tier = if a.match_type == "DOMAIN" {
                DomainRuleTier::Exact
            } else {
                depth_to_tier(depth_map.get(&a.domain).copied().unwrap_or(0))
            };
            for b in &expanded {
                if b.rule_id == a.rule_id {
                    continue;
                }
                let Some(b_ident) = identities.get(&b.rule_id) else {
                    continue;
                };
                if b_ident == my_ident {
                    continue;
                }
                if a.match_type == b.match_type && a.domain == b.domain {
                    conflict_ids.insert(b.rule_id.clone());
                    conflict_domains.insert(a.domain.clone());
                    if a_tier > conflict_tier {
                        conflict_tier = a_tier;
                    }
                    continue;
                }
                if entry_strictly_more_specific(&a.match_type, &a.domain, &b.match_type, &b.domain) {
                    let eff_tier = if a.match_type == "DOMAIN" {
                        DomainRuleTier::Exact
                    } else {
                        a_tier.max(DomainRuleTier::P1)
                    };
                    prio_ids.insert(b.rule_id.clone());
                    prio_parents.insert(b.domain.clone());
                    if prio_domain.is_empty() || eff_tier > prio_tier {
                        prio_domain = a.domain.clone();
                        prio_tier = eff_tier;
                    }
                }
            }
        }

        if !conflict_domains.is_empty() {
            let domains: Vec<String> = conflict_domains.into_iter().collect();
            out.push(DomainRuleOverlapInfo {
                rule_id: rule.id.clone(),
                kind: DomainOverlapKind::Conflict,
                domain: domains[0].clone(),
                related_rule_ids: conflict_ids.into_iter().collect(),
                related_domains: domains,
                tier: conflict_tier,
            });
        } else if !prio_parents.is_empty() {
            out.push(DomainRuleOverlapInfo {
                rule_id: rule.id.clone(),
                kind: DomainOverlapKind::Prioritized,
                domain: prio_domain,
                related_rule_ids: prio_ids.into_iter().collect(),
                related_domains: prio_parents.into_iter().collect(),
                tier: prio_tier,
            });
        }
    }
    out
}

/// 生成标准 Mihomo `classical` YAML 规则集。
/// - 域名规则按特异性分层（`dom-exact` > `dom-p3` > `dom-p2` > `dom-p1` > `dom`），
///   其中兜底层 `dom` 仍保留该目标全部条目（按精确度排序），彻底向后兼容未重载旧脚本；
/// - 当 `slug` 匹配通用 19 个恒定目标（`DIRECT`/`REJECT`/`dhl_default`/`dhl_slot_01..16`）时，
///   按结构化 `RouteOutletSpec` + `slot_bindings` + `RoutingMode` 输出；
/// - 否则回退按旧 `effective_rule_target` 匹配（兼容旧脚本与老策略组单测）。
/// 空集统一输出安全占位 `DOMAIN,dhl-noop.invalid`，确保内核稳定加载且零开销。
pub fn render_classical_yaml(config: &FlClashRoutingConfig, kind: &str, slug: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let universal_target = universal_target_for_slug(slug);

    match kind {
        "dom" | "dom-exact" | "dom-p3" | "dom-p2" | "dom-p1" => {
            let tier_filter = tier_for_dom_kind(kind);
            let mut matched_entries: Vec<CompiledDomainEntry> = compile_domain_entries(config)
                .into_iter()
                .filter(|entry| {
                    if let Some(req_tier) = tier_filter {
                        if entry.tier != req_tier {
                            return false;
                        }
                    }
                    if let Some(slot_target) = universal_target {
                        resolve_universal_slot_for_rule(
                            config,
                            entry.outlet.as_ref(),
                            &entry.target,
                        ) == slot_target
                    } else if matches!(
                        entry.outlet,
                        Some(RouteOutletSpec::ProfileAuto { .. })
                            | Some(RouteOutletSpec::ProfileNode { .. })
                            | Some(RouteOutletSpec::Default)
                    ) {
                        false
                    } else {
                        let eff_target = effective_rule_target(config, &entry.target);
                        fnv1a_32_hex(eff_target) == slug
                    }
                })
                .collect();

            // 同槽内部按特异性降序排列，同层保留原始顺序（确保主域优先于 extra_domains）
            matched_entries.sort_by(|a, b| {
                b.tier
                    .cmp(&a.tier)
                    .then_with(|| b.shadow_depth.cmp(&a.shadow_depth))
                    .then_with(|| a.order_idx.cmp(&b.order_idx))
            });

            for entry in matched_entries {
                let line = format!("{},{}", entry.match_type, entry.domain);
                if seen.insert(line.clone()) {
                    lines.push(line);
                }
            }
        }
        "app" => {
            for rule in &config.app_rules {
                if !rule.enabled {
                    continue;
                }
                let matched = if let Some(slot_target) = universal_target {
                    resolve_universal_slot_for_rule(config, rule.outlet.as_ref(), &rule.target)
                        == slot_target
                } else {
                    if matches!(
                        rule.outlet,
                        Some(RouteOutletSpec::ProfileAuto { .. })
                            | Some(RouteOutletSpec::ProfileNode { .. })
                            | Some(RouteOutletSpec::Default)
                    ) {
                        false
                    } else {
                        let eff_target = effective_rule_target(config, &rule.target);
                        fnv1a_32_hex(eff_target) == slug
                    }
                };
                if !matched {
                    continue;
                }
                let proc_name = normalize_process_name(&rule.process_name);
                if !proc_name.is_empty() {
                    let entry = format!("PROCESS-NAME,{proc_name}");
                    if seen.insert(entry.clone()) {
                        lines.push(entry);
                    }
                }
            }
        }
        _ => {}
    }

    if lines.is_empty() {
        return format!("payload:\n  - {NOOP_DOMAIN_RULE}\n");
    }

    let mut out = String::from("payload:\n");
    for line in lines {
        out.push_str("  - ");
        out.push_str(&line);
        out.push('\n');
    }
    out
}

/// 判断一个 `PROCESS-NAME` 规则的值是否其实是误写成了进程名的域名（如 `aws.amazon.com`）。
pub fn looks_like_misclassified_domain(value: &str) -> bool {
    let v = value.trim();
    if v.is_empty() || v.contains('\\') || v.contains('/') || v.contains(' ') {
        return false;
    }
    let lower = v.to_ascii_lowercase();
    // 明确属于可执行/脚本后缀的不是域名
    for exe_ext in [".exe", ".com.exe", ".bat", ".cmd", ".ps1", ".msi", ".app", ".bin", ".sh", ".dll"] {
        if lower.ends_with(exe_ext) {
            return false;
        }
    }
    let parts: Vec<&str> = lower.split('.').collect();
    if parts.len() < 2 {
        return false;
    }
    if parts.iter().any(|p| p.is_empty() || !p.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')) {
        return false;
    }
    let tld = parts[parts.len() - 1];
    matches!(
        tld,
        "com" | "org" | "net" | "io" | "cn" | "ai" | "dev" | "co" | "me" | "gg" | "tv" | "uk"
            | "jp" | "de" | "fr" | "ru" | "hk" | "tw" | "sg" | "kr" | "us" | "ca" | "au"
            | "xyz" | "top" | "info" | "biz" | "cloud" | "tech" | "site" | "online" | "pro"
            | "edu" | "gov" | "cc" | "ly" | "to" | "sh"
    )
}

/// 从 FlClash JS 脚本中提取手写规则（支持 `appRules = [...]` 或其它字符串规则字面量），
/// 执行误写纠偏（如 `PROCESS-NAME,aws.amazon.com,鹿` -> `DOMAIN-SUFFIX,aws.amazon.com,鹿`）
/// 以及按内置站点预设自动合并关联域名。
pub fn parse_rules_from_script(script_content: &str) -> (Vec<FlClashDomainRule>, Vec<FlClashAppRule>, Vec<ScriptImportCorrection>, usize) {
    // 优先提取未被注释掉的 appRules 数组体；若不存在则扫描整个脚本（去除注释和 DHL 注入块）
    let cleaned = strip_dhl_hook_block(script_content);
    let scan_source = extract_app_rules_array_body(&cleaned).unwrap_or_else(|| cleaned.clone());
    let string_literals = extract_js_string_literals(&scan_source);

    let mut raw_domains: Vec<(String, String, String)> = Vec::new(); // (match_type, domain, target)
    let mut app_rules: Vec<FlClashAppRule> = Vec::new();
    let mut seen_apps: HashSet<String> = HashSet::new();
    let mut corrections: Vec<ScriptImportCorrection> = Vec::new();
    let mut raw_rule_count = 0usize;

    for raw in string_literals {
        let trimmed = raw.trim();
        let parts: Vec<&str> = trimmed.split(',').map(str::trim).collect();
        if parts.len() < 3 {
            continue;
        }
        let kind = parts[0].to_ascii_uppercase();
        let value = parts[1];
        let target = parts[2];
        if value.is_empty() || target.is_empty() {
            continue;
        }
        match kind.as_str() {
            "DOMAIN-SUFFIX" | "DOMAIN" => {
                let d = normalize_domain(value);
                if !d.is_empty() {
                    raw_rule_count += 1;
                    raw_domains.push((kind, d, target.to_string()));
                }
            }
            "PROCESS-NAME" => {
                raw_rule_count += 1;
                if looks_like_misclassified_domain(value) {
                    let d = normalize_domain(value);
                    let corrected = format!("DOMAIN-SUFFIX,{d},{target}");
                    corrections.push(ScriptImportCorrection {
                        original: trimmed.to_string(),
                        corrected,
                        reason: format!("“{value}”为网站域名而非 Windows 进程名，已自动纠偏为域名后缀规则"),
                    });
                    raw_domains.push(("DOMAIN-SUFFIX".into(), d, target.to_string()));
                } else {
                    let proc_name = normalize_process_name(value);
                    let key = proc_name.to_ascii_lowercase();
                    if !proc_name.is_empty() && seen_apps.insert(key.clone()) {
                        let outlet = Some(RouteOutletSpec::from_legacy_target(target));
                        app_rules.push(FlClashAppRule {
                            id: format!("app-{}", fnv1a_32_hex(&key)),
                            label: String::new(),
                            process_name: proc_name,
                            target: target.to_string(),
                            outlet,
                            enabled: true,
                        });
                    }
                }
            }
            _ => {}
        }
    }

    // 聚合同一站点预设且出口一致的域名规则
    let presets = builtin_site_presets();
    let mut domain_rules: Vec<FlClashDomainRule> = Vec::new();
    let mut preset_buckets: HashMap<(String, String), usize> = HashMap::new(); // (preset_id, target) -> index in domain_rules
    let mut standalone_seen: HashSet<String> = HashSet::new();

    for (match_type, domain, target) in raw_domains {
        let matched_preset = presets.iter().find(|p| {
            p.primary_domain == domain || p.extra_domains.iter().any(|e| e == &domain)
        });

        if let Some(preset) = matched_preset {
            let key = (preset.id.clone(), target.clone());
            if let Some(&idx) = preset_buckets.get(&key) {
                let rule = &mut domain_rules[idx];
                if domain != rule.pattern && !rule.extra_domains.iter().any(|d| d == &domain) {
                    rule.extra_domains.push(domain);
                }
            } else {
                // 若该预设主域名已归属于其他规则，则作为独立条目保留避免冲突
                if standalone_seen.insert(preset.primary_domain.clone()) {
                    let mut extras = Vec::new();
                    if domain != preset.primary_domain {
                        extras.push(domain);
                    }
                    let idx = domain_rules.len();
                    domain_rules.push(FlClashDomainRule {
                        id: format!("dom-{}", fnv1a_32_hex(&preset.primary_domain)),
                        label: preset.label.clone(),
                        pattern: preset.primary_domain.clone(),
                        match_type: "DOMAIN-SUFFIX".into(),
                        extra_domains: extras,
                        outlet: Some(RouteOutletSpec::from_legacy_target(&target)),
                        target,
                        enabled: true,
                    });
                    preset_buckets.insert(key, idx);
                } else if standalone_seen.insert(domain.clone()) {
                    domain_rules.push(FlClashDomainRule {
                        id: format!("dom-{}", fnv1a_32_hex(&domain)),
                        label: String::new(),
                        pattern: domain,
                        match_type,
                        extra_domains: Vec::new(),
                        outlet: Some(RouteOutletSpec::from_legacy_target(&target)),
                        target,
                        enabled: true,
                    });
                }
            }
        } else if standalone_seen.insert(domain.clone()) {
            domain_rules.push(FlClashDomainRule {
                id: format!("dom-{}", fnv1a_32_hex(&domain)),
                label: String::new(),
                pattern: domain,
                match_type,
                extra_domains: Vec::new(),
                outlet: Some(RouteOutletSpec::from_legacy_target(&target)),
                target,
                enabled: true,
            });
        }
    }

    (domain_rules, app_rules, corrections, raw_rule_count)
}

/// 判断节点名是否为机场信息占位假节点（剩余流量/到期/重置/官网/更新提示等）。
/// 注意：严禁单独用「流量」二字过滤，以免误杀含「流量紧张」字样的真实地区节点。
pub fn is_info_placeholder_node(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    const KEYWORDS: &[&str] = &[
        "剩余流量",
        "套餐到期",
        "距离下次重置",
        "下次重置",
        "未到期",
        "到期时间",
        "过期时间",
        "流量重置",
        "每月刷新",
        "最新地址",
        "最新网址",
        "官网",
        "网址",
        "续费",
        "更新订阅",
        "更新一次订阅",
        "失联",
        "防失联",
        "客服",
        "公告",
        "通知：",
        "通知:",
    ];
    if KEYWORDS.iter().any(|k| lower.contains(k)) {
        return true;
    }
    if lower.starts_with("到期") || lower.starts_with("重置") || lower.starts_with("剩余") {
        return true;
    }
    if lower.contains("剩余")
        && (lower.contains("gb")
            || lower.contains("tb")
            || lower.contains("mb")
            || lower.contains("天"))
    {
        return true;
    }
    false
}

/// 去除非引号内的行尾 `#` 注释并解包 YAML 单/双引号标量。
fn decode_yaml_scalar(raw: &str) -> String {
    let s = raw.trim();
    if s.is_empty() {
        return String::new();
    }
    let bytes = s.as_bytes();
    if bytes[0] == b'\'' {
        let mut out = String::new();
        let mut i = 1usize;
        while i < bytes.len() {
            if bytes[i] == b'\'' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'\'' {
                    out.push('\'');
                    i += 2;
                    continue;
                }
                break;
            }
            let ch = s[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        return out.trim().to_string();
    }
    if bytes[0] == b'"' {
        let mut end = 1usize;
        let mut escaped = false;
        while end < bytes.len() {
            let b = bytes[end];
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                end += 1;
                break;
            }
            end += 1;
        }
        if let Ok(decoded) = serde_json::from_str::<String>(&s[..end]) {
            return decoded.trim().to_string();
        }
        let inner = &s[1..end.saturating_sub(1).max(1)];
        return inner.trim().to_string();
    }
    // 无引号标量：遇到空白后的 `#` 作为行尾注释截断
    let mut cut = s.len();
    let mut prev_ws = false;
    for (idx, ch) in s.char_indices() {
        if ch == '#' && prev_ws {
            cut = idx;
            break;
        }
        prev_ws = ch.is_whitespace();
    }
    s[..cut].trim().to_string()
}

/// 计算前导空格数（Tab 视为 2 空格）。
fn leading_indent(line: &str) -> usize {
    let mut count = 0usize;
    for b in line.bytes() {
        match b {
            b' ' => count += 1,
            b'\t' => count += 2,
            _ => break,
        }
    }
    count
}

/// 在流式映射 `{ ... }` 内部按引号/括号嵌套感知定位顶层 `name` 与 `type`。
fn parse_flow_proxy_entry(content: &str) -> Option<ExtractedYamlProxy> {
    let trimmed = content.trim();
    if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
        return None;
    }
    let inner_start = 1usize;
    let inner_end = trimmed.len() - 1;
    let bytes = trimmed.as_bytes();
    let mut i = inner_start;
    let mut depth_brace = 0i32;
    let mut depth_bracket = 0i32;
    let mut in_quote: Option<u8> = None;
    let mut escaped = false;
    let mut pair_start = inner_start;

    let mut name_info: Option<(String, (usize, usize))> = None;
    let mut protocol = String::new();

    let mut inspect_pair = |start: usize, end: usize| {
        let seg = &trimmed[start..end];
        let seg_trim_start = start + (seg.len() - seg.trim_start().len());
        let seg_trimmed = seg.trim();
        if seg_trimmed.is_empty() {
            return;
        }
        // 查找首个不在引号内的 ':'
        let sb = seg_trimmed.as_bytes();
        let mut q: Option<u8> = None;
        let mut esc = false;
        let mut colon_pos: Option<usize> = None;
        let mut k = 0usize;
        while k < sb.len() {
            let b = sb[k];
            if let Some(qc) = q {
                if qc == b'"' {
                    if esc {
                        esc = false;
                    } else if b == b'\\' {
                        esc = true;
                    } else if b == b'"' {
                        q = None;
                    }
                } else if b == b'\'' {
                    if k + 1 < sb.len() && sb[k + 1] == b'\'' {
                        k += 1;
                    } else {
                        q = None;
                    }
                }
            } else if b == b'\'' || b == b'"' {
                q = Some(b);
            } else if b == b':' && (k + 1 == sb.len() || sb[k + 1].is_ascii_whitespace()) {
                colon_pos = Some(k);
                break;
            }
            k += 1;
        }
        let Some(cp) = colon_pos else {
            return;
        };
        let key = decode_yaml_scalar(&seg_trimmed[..cp]);
        let val_rel = cp + 1;
        let raw_after_colon = &seg_trimmed[val_rel..];
        let leading_ws = raw_after_colon.len() - raw_after_colon.trim_start().len();
        let trailing_ws = raw_after_colon.len() - raw_after_colon.trim_end().len();
        let val_start = seg_trim_start + val_rel + leading_ws;
        let val_end = (seg_trim_start + seg_trimmed.len()).saturating_sub(trailing_ws);
        if val_start > val_end {
            return;
        }
        let val_str = &trimmed[val_start..val_end];
        if key == "name" {
            let decoded = decode_yaml_scalar(val_str);
            if !decoded.is_empty() {
                name_info = Some((decoded, (val_start, val_end)));
            }
        } else if key == "type" {
            protocol = decode_yaml_scalar(val_str);
        }
    };

    while i < inner_end {
        let b = bytes[i];
        if let Some(q) = in_quote {
            if q == b'"' {
                if escaped {
                    escaped = false;
                } else if b == b'\\' {
                    escaped = true;
                } else if b == b'"' {
                    in_quote = None;
                }
            } else if b == b'\'' {
                if i + 1 < inner_end && bytes[i + 1] == b'\'' {
                    i += 1;
                } else {
                    in_quote = None;
                }
            }
        } else {
            match b {
                b'\'' | b'"' => in_quote = Some(b),
                b'{' => depth_brace += 1,
                b'}' => depth_brace -= 1,
                b'[' => depth_bracket += 1,
                b']' => depth_bracket -= 1,
                b',' if depth_brace == 0 && depth_bracket == 0 => {
                    inspect_pair(pair_start, i);
                    pair_start = i + 1;
                }
                _ => {}
            }
        }
        i += 1;
    }
    inspect_pair(pair_start, inner_end);

    let (orig_name, name_value_span) = name_info?;
    Some(ExtractedYamlProxy {
        orig_name,
        protocol,
        raw_entry: YamlProxyEntryFormat::Flow {
            content: trimmed.to_string(),
            name_value_span,
        },
    })
}

/// 解析块式 YAML 节点条目（同时兼容 `- name: ...` 与独立 `-` 行后缩进属性两种写法）。
fn parse_block_proxy_entry(first_after_dash: &str, body_lines: &[&str]) -> Option<ExtractedYamlProxy> {
    let mut prop_lines: Vec<(usize, &str)> = Vec::new();

    let first_trim = first_after_dash.trim();
    if !first_trim.is_empty() && !first_trim.starts_with('#') {
        prop_lines.push((0, first_trim));
    }

    let min_body_indent = body_lines
        .iter()
        .filter(|l| {
            let t = l.trim();
            !t.is_empty() && !t.starts_with('#')
        })
        .map(|l| leading_indent(l))
        .min();

    let shift_base = min_body_indent.unwrap_or(0);

    for &line in body_lines {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = leading_indent(line);
        let rel = indent.saturating_sub(shift_base);
        prop_lines.push((rel, trimmed));
    }

    let mut orig_name = String::new();
    let mut protocol = String::new();
    let mut other_lines: Vec<(usize, String)> = Vec::new();
    let mut skipped_name = false;

    for (rel, trimmed) in prop_lines {
        if rel == 0 && !trimmed.starts_with('-') {
            if let Some((k, v)) = trimmed.split_once(':') {
                let key = decode_yaml_scalar(k);
                if key == "name" && !skipped_name {
                    orig_name = decode_yaml_scalar(v);
                    skipped_name = true;
                    continue;
                }
                if key == "type" && protocol.is_empty() {
                    protocol = decode_yaml_scalar(v);
                }
            }
        }
        other_lines.push((rel, trimmed.to_string()));
    }

    if orig_name.is_empty() {
        return None;
    }
    Some(ExtractedYamlProxy {
        orig_name,
        protocol,
        raw_entry: YamlProxyEntryFormat::Block { other_lines },
    })
}

/// 从 Clash YAML 文本中纯 Rust 抽取 `proxies:` 序列下的全部节点条目。
/// 完整保留所有原始字段与嵌套缩进，绝不丢弃 reality-opts/ws-opts/xhttp-opts/alpn 等参数。
pub fn extract_proxies_from_yaml(yaml_text: &str) -> Vec<ExtractedYamlProxy> {
    let cleaned = yaml_text.strip_prefix('\u{feff}').unwrap_or(yaml_text);
    let lines: Vec<&str> = cleaned.lines().collect();

    let mut start_idx: Option<usize> = None;
    for (idx, line) in lines.iter().enumerate() {
        if leading_indent(line) != 0 {
            continue;
        }
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("proxies:") {
            let r = rest.trim();
            if r.starts_with('[') && r.ends_with(']') {
                // 内联空列表 `proxies: []`
                return Vec::new();
            }
            if r.is_empty() || r.starts_with('#') {
                start_idx = Some(idx + 1);
                break;
            }
        }
    }
    let Some(mut i) = start_idx else {
        return Vec::new();
    };

    // 收集 `proxies:` 区块内全部行，直至下一个 0 缩进非空非注释且非 `-` 的顶级键
    let mut section_end = lines.len();
    for j in i..lines.len() {
        let l = lines[j];
        let t = l.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        if leading_indent(l) == 0 && !t.starts_with('-') {
            section_end = j;
            break;
        }
    }

    // 找到列表项 `-` 的基准缩进
    let mut item_indent: Option<usize> = None;
    for j in i..section_end {
        let t = lines[j].trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        if t == "-" || t.starts_with("- ") || t.starts_with("-\t") {
            item_indent = Some(leading_indent(lines[j]));
            break;
        }
    }
    let Some(dash_indent) = item_indent else {
        return Vec::new();
    };

    let mut out = Vec::new();
    while i < section_end {
        let line = lines[i];
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') {
            i += 1;
            continue;
        }
        let indent = leading_indent(line);
        let is_dash = indent == dash_indent && (t == "-" || t.starts_with("- ") || t.starts_with("-\t"));
        if !is_dash {
            i += 1;
            continue;
        }
        let after_dash = if t == "-" { "" } else { &t[1..] }.trim_start();
        let body_start = i + 1;
        let mut body_end = body_start;
        while body_end < section_end {
            let bl = lines[body_end];
            let bt = bl.trim();
            if bt.is_empty() || bt.starts_with('#') {
                body_end += 1;
                continue;
            }
            let bindent = leading_indent(bl);
            if bindent == dash_indent && (bt == "-" || bt.starts_with("- ") || bt.starts_with("-\t")) {
                break;
            }
            body_end += 1;
        }

        let parsed = if after_dash.starts_with('{') && after_dash.trim_end().ends_with('}') {
            parse_flow_proxy_entry(after_dash)
        } else {
            // 若行尾带注释的流式对象也尝试剥离注释后再解析
            let stripped = after_dash.trim_end();
            if stripped.starts_with('{') && stripped.contains('}') {
                parse_flow_proxy_entry(stripped)
            } else {
                parse_block_proxy_entry(after_dash, &lines[body_start..body_end])
            }
        };

        if let Some(item) = parsed {
            out.push(item);
        }
        i = body_end;
    }

    out
}

/// 抽取某个 profile 的真实节点列表（优先 `profiles/<id>.yaml`，为空时回退 `profiles/providers/<id>/proxies/*`）。
pub fn extract_profile_proxies(data_dir: &Path, profile: &FlClashProfileRecord) -> Vec<ExtractedYamlProxy> {
    let profile_path = data_dir.join("profiles").join(format!("{}.yaml", profile.id));
    let mut found: Vec<ExtractedYamlProxy> = Vec::new();
    if let Ok(text) = std::fs::read_to_string(&profile_path) {
        found = extract_proxies_from_yaml(&text)
            .into_iter()
            .filter(|p| !is_info_placeholder_node(&p.orig_name))
            .collect();
    }
    if !found.is_empty() {
        return found;
    }
    // 回退扫描 provider 缓存目录（忽略 `.subscription-info` 等元数据文件）
    let prov_dir = data_dir
        .join("profiles")
        .join("providers")
        .join(&profile.id)
        .join("proxies");
    if let Ok(entries) = std::fs::read_dir(&prov_dir) {
        let mut files: Vec<PathBuf> = entries
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && !p
                        .file_name()
                        .and_then(|n| n.to_str())
                        .map(|n| n.ends_with(".subscription-info") || n.starts_with('.'))
                        .unwrap_or(true)
            })
            .collect();
        files.sort();
        for fp in files {
            if let Ok(text) = std::fs::read_to_string(&fp) {
                for p in extract_proxies_from_yaml(&text) {
                    if !is_info_placeholder_node(&p.orig_name) {
                        found.push(p);
                    }
                }
            }
        }
    }
    found
}

/// 清理配置前缀中的方括号与换行，确保内核节点名安全无歧义。
fn sanitize_profile_prefix(label: &str, id: &str) -> String {
    let cleaned: String = label
        .chars()
        .map(|c| match c {
            '[' | ']' | '\r' | '\n' => ' ',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        let tail = if id.len() > 4 { &id[id.len() - 4..] } else { id };
        format!("配置{tail}")
    } else {
        trimmed.to_string()
    }
}

/// 渲染单个重写 `name` 后的节点 YAML 行（保留所有原始字段）。
fn render_proxy_yaml_entry(entry: &ExtractedYamlProxy, kernel_name: &str, out: &mut String) {
    let quoted_name = serde_json::to_string(kernel_name).unwrap_or_else(|_| format!("\"{kernel_name}\""));
    match &entry.raw_entry {
        YamlProxyEntryFormat::Flow {
            content,
            name_value_span: (s, e),
        } => {
            out.push_str("  - ");
            out.push_str(&content[..*s]);
            out.push_str(&quoted_name);
            out.push_str(&content[*e..]);
            out.push('\n');
        }
        YamlProxyEntryFormat::Block { other_lines } => {
            out.push_str("  - name: ");
            out.push_str(&quoted_name);
            out.push('\n');
            for (rel_indent, line) in other_lines {
                for _ in 0..(4 + *rel_indent) {
                    out.push(' ');
                }
                out.push_str(line);
                out.push('\n');
            }
        }
    }
}

/// 聚合全部已发现配置的节点池，生成全局无冲突 `[<prefix>] <node>` 内核名、`all.yaml` 与双向映射表。
pub fn build_proxy_pool_from_dir(data_dir: &Path, profiles: &[FlClashProfileRecord]) -> ProxyPoolSnapshot {
    let mut base_label_counts: HashMap<String, usize> = HashMap::new();
    for p in profiles {
        let base = sanitize_profile_prefix(&p.label, &p.id);
        *base_label_counts.entry(base).or_insert(0) += 1;
    }

    let mut snap = ProxyPoolSnapshot::default();
    let mut used_kernel_names: HashSet<String> = HashSet::new();
    let mut yaml = String::from("proxies:\n");

    for p in profiles {
        let base = sanitize_profile_prefix(&p.label, &p.id);
        let prefix = if base_label_counts.get(&base).copied().unwrap_or(0) > 1 {
            let tail = if p.id.len() > 4 {
                &p.id[p.id.len() - 4..]
            } else {
                p.id.as_str()
            };
            format!("{base}#{tail}")
        } else {
            base
        };
        snap.profile_prefixes.insert(p.id.clone(), prefix.clone());

        let proxies = extract_profile_proxies(data_dir, p);
        let mut per_profile_nodes = Vec::with_capacity(proxies.len());
        let mut orig_seen_count: HashMap<String, usize> = HashMap::new();

        for px in proxies {
            let clean_orig = px.orig_name.trim().to_string();
            let dup_idx = orig_seen_count.entry(clean_orig.clone()).or_insert(0);
            *dup_idx += 1;
            let mut candidate = if *dup_idx == 1 {
                format!("[{prefix}] {clean_orig}")
            } else {
                format!("[{prefix}] {clean_orig} #{}", *dup_idx)
            };
            let mut guard = *dup_idx;
            while !used_kernel_names.insert(candidate.clone()) {
                guard += 1;
                candidate = format!("[{prefix}] {clean_orig} #{guard}");
            }

            render_proxy_yaml_entry(&px, &candidate, &mut yaml);
            snap.to_kernel
                .entry((p.id.clone(), clean_orig.clone()))
                .or_insert_with(|| candidate.clone());
            snap.from_kernel
                .insert(candidate.clone(), (p.id.clone(), p.label.clone(), clean_orig.clone()));
            per_profile_nodes.push((clean_orig, candidate, px.protocol));
            snap.node_count += 1;
        }
        snap.profile_nodes.insert(p.id.clone(), per_profile_nodes);
    }

    if snap.node_count == 0 {
        snap.yaml = "proxies: []\n".into();
    } else {
        snap.yaml = yaml;
    }
    snap
}

/// 生成供通用跨配置脚本使用的 FNV-1a 32-bit JS 区块（零硬编码订阅名与 URL）。
pub fn build_js_hook_block(listen_port: u16) -> String {
    format!(
        r#"{HOOK_START_MARKER}
  // 由 DesktopHub-Lite 自动维护（通用跨配置全节点池 + 固定逻辑出口槽）
  (function dhlInjectRouting(cfg) {{
    var port = {listen_port};
    var ALL_PROVIDER = "{UNIVERSAL_PROVIDER_NAME}";
    var DEFAULT_GROUP = "{DEFAULT_OUTLET_GROUP}";
    var SLOT_COUNT = {SLOT_COUNT};
    function dhlFnv1aHex(str) {{
      var h = 0x811c9dc5;
      for (var i = 0; i < str.length; i++) {{
        var c = str.charCodeAt(i);
        if (c < 0x80) {{
          h ^= c; h = Math.imul(h, 0x01000193);
        }} else if (c < 0x800) {{
          h ^= 0xc0 | (c >> 6); h = Math.imul(h, 0x01000193);
          h ^= 0x80 | (c & 0x3f); h = Math.imul(h, 0x01000193);
        }} else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {{
          var c2 = str.charCodeAt(++i);
          var cp = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
          h ^= 0xf0 | (cp >> 18); h = Math.imul(h, 0x01000193);
          h ^= 0x80 | ((cp >> 12) & 0x3f); h = Math.imul(h, 0x01000193);
          h ^= 0x80 | ((cp >> 6) & 0x3f); h = Math.imul(h, 0x01000193);
          h ^= 0x80 | (cp & 0x3f); h = Math.imul(h, 0x01000193);
        }} else {{
          h ^= 0xe0 | (c >> 12); h = Math.imul(h, 0x01000193);
          h ^= 0x80 | ((c >> 6) & 0x3f); h = Math.imul(h, 0x01000193);
          h ^= 0x80 | (c & 0x3f); h = Math.imul(h, 0x01000193);
        }}
      }}
      return ("00000000" + (h >>> 0).toString(16)).slice(-8);
    }}
    cfg["find-process-mode"] = "strict";
    cfg["proxy-providers"] = cfg["proxy-providers"] || {{}};
    cfg["proxy-providers"][ALL_PROVIDER] = {{
      type: "http",
      url: "http://127.0.0.1:" + port + "/flclash/proxies/all.yaml",
      path: "./proxy_providers/" + ALL_PROVIDER + ".yaml",
      interval: 86400,
      "health-check": {{
        enable: true,
        url: "http://www.gstatic.com/generate_204",
        interval: 600,
        lazy: true
      }}
    }};

    var slotNames = [];
    for (var s = 1; s <= SLOT_COUNT; s++) {{
      slotNames.push("dhl_slot_" + (s < 10 ? "0" + s : "" + s));
    }}
    var reserved = {{}};
    reserved[DEFAULT_GROUP] = true;
    for (var r = 0; r < slotNames.length; r++) reserved[slotNames[r]] = true;

    var prevGroups = Array.isArray(cfg["proxy-groups"]) ? cfg["proxy-groups"] : [];
    var keptGroups = [];
    for (var g = 0; g < prevGroups.length; g++) {{
      var grp = prevGroups[g];
      if (grp && grp.name && reserved[grp.name]) continue;
      keptGroups.push(grp);
    }}

    var dhlGroups = [{{
      name: DEFAULT_GROUP,
      type: "select",
      use: [ALL_PROVIDER],
      "include-all-proxies": true,
      proxies: ["DIRECT"]
    }}];
    for (var k = 0; k < slotNames.length; k++) {{
      dhlGroups.push({{
        name: slotNames[k],
        type: "select",
        hidden: true,
        use: [ALL_PROVIDER],
        "include-all-proxies": true,
        proxies: [DEFAULT_GROUP, "DIRECT"]
      }});
    }}
    cfg["proxy-groups"] = dhlGroups.concat(keptGroups);

    cfg["rule-providers"] = cfg["rule-providers"] || {{}};
    var targets = ["DIRECT", "REJECT", DEFAULT_GROUP].concat(slotNames);
    var domTiers = [
      {{ prefix: "dhl_dom_exact_", route: "dom-exact" }},
      {{ prefix: "dhl_dom_p3_", route: "dom-p3" }},
      {{ prefix: "dhl_dom_p2_", route: "dom-p2" }},
      {{ prefix: "dhl_dom_p1_", route: "dom-p1" }},
      {{ prefix: "dhl_dom_", route: "dom" }}
    ];
    var domRules = [];
    for (var dt = 0; dt < domTiers.length; dt++) {{
      var tier = domTiers[dt];
      for (var j = 0; j < targets.length; j++) {{
        var t = targets[j];
        var slug = dhlFnv1aHex(t);
        var domName = tier.prefix + slug;
        cfg["rule-providers"][domName] = {{
          type: "http",
          behavior: "classical",
          url: "http://127.0.0.1:" + port + "/flclash/rules/" + tier.route + "/" + slug + ".yaml",
          path: "./rule_providers/" + domName + ".yaml",
          interval: 86400
        }};
        domRules.push("RULE-SET," + domName + "," + t);
      }}
    }}
    var appRules = [];
    for (var ja = 0; ja < targets.length; ja++) {{
      var ta = targets[ja];
      var sluga = dhlFnv1aHex(ta);
      var appName = "dhl_app_" + sluga;
      cfg["rule-providers"][appName] = {{
        type: "http",
        behavior: "classical",
        url: "http://127.0.0.1:" + port + "/flclash/rules/app/" + sluga + ".yaml",
        path: "./rule_providers/" + appName + ".yaml",
        interval: 86400
      }};
      appRules.push("RULE-SET," + appName + "," + ta);
    }}
    var prevRules = Array.isArray(cfg.rules) ? cfg.rules : [];
    var keptRules = [];
    for (var p = 0; p < prevRules.length; p++) {{
      var ruleLine = prevRules[p];
      if (typeof ruleLine === "string" && (ruleLine.indexOf("RULE-SET,dhl_dom_") === 0 || ruleLine.indexOf("RULE-SET,dhl_app_") === 0)) {{
        continue;
      }}
      keptRules.push(ruleLine);
    }}
    cfg.rules = domRules.concat(appRules, keptRules);
  }})(config);
  {HOOK_END_MARKER}"#
    )
}

/// 生成独立的零硬编码通用 FlClash 覆写脚本（可绑定至任意配置，换/加订阅永不失效）。
pub fn build_universal_flclash_script(listen_port: u16) -> String {
    let block = build_js_hook_block(listen_port);
    format!(
        "const main = (config) => {{\n  if (!config || typeof config !== \"object\") config = {{}};\n\n  {block}\n\n  return config;\n}};\n"
    )
}

/// 判断脚本文本是否已包含通用全节点池 + 固定槽位勾子（兼容动态拼接 `"dhl_slot_"` 与字面量 `"dhl_slot_01"`）。
pub fn script_contains_universal_hook(content: &str) -> bool {
    content.contains(HOOK_START_MARKER)
        && content.contains(HOOK_END_MARKER)
        && content.contains(UNIVERSAL_PROVIDER_NAME)
        && (content.contains("dhl_slot_01") || content.contains("dhl_slot_"))
}

/// 判断脚本文本是否已包含子域名优先防截胡分层勾子。
pub fn script_contains_tiered_dom_hook(content: &str) -> bool {
    script_contains_universal_hook(content)
        && content.contains("dhl_dom_exact_")
        && content.contains("dhl_dom_p3_")
        && content.contains("dhl_dom_p2_")
        && content.contains("dhl_dom_p1_")
}

/// 将动态挂载区块安全、幂等地注入 FlClash 脚本：
/// - 若已存在 `DHL-ROUTING` 标记区块，则就地替换该区块（100% 幂等）；
/// - 否则保留原脚本全部策略组与订阅定义，仅将旧 `appRules` 静态拼接注释掉（避免覆盖动态规则），
///   并在最后一个 `return config` 之前插入动态挂载区块。
pub fn inject_hook_into_script(original: &str, listen_port: u16) -> Result<String, String> {
    let hook_block = build_js_hook_block(listen_port);

    if let (Some(start), Some(end)) = (original.find(HOOK_START_MARKER), original.find(HOOK_END_MARKER)) {
        if end > start {
            let after_end = end + HOOK_END_MARKER.len();
            let mut result = String::with_capacity(original.len() + 64);
            result.push_str(&original[..start]);
            result.push_str(&hook_block);
            result.push_str(&original[after_end..]);
            return Ok(result);
        }
    }

    let neutralized = comment_out_static_app_rules(original);

    // 定位最后一个 `return config` 语句并在其前插入
    let return_pos = neutralized
        .rfind("return config")
        .ok_or_else(|| "脚本中未找到 `return config` 语句，已中止改写以保护原脚本".to_string())?;
    let line_start = neutralized[..return_pos]
        .rfind('\n')
        .map(|i| i + 1)
        .unwrap_or(0);

    let mut out = String::with_capacity(neutralized.len() + hook_block.len() + 16);
    out.push_str(&neutralized[..line_start]);
    out.push_str("  ");
    out.push_str(&hook_block);
    out.push_str("\n\n");
    out.push_str(&neutralized[line_start..]);
    Ok(out)
}

/// 移除 DHL 注入区块（供只读扫描原手写规则使用）。
fn strip_dhl_hook_block(script: &str) -> String {
    if let (Some(start), Some(end)) = (script.find(HOOK_START_MARKER), script.find(HOOK_END_MARKER)) {
        if end > start {
            let after_end = end + HOOK_END_MARKER.len();
            let mut out = String::with_capacity(script.len());
            out.push_str(&script[..start]);
            out.push_str(&script[after_end..]);
            return out;
        }
    }
    script.to_string()
}

/// 查找 `const|let|var appRules = [ ... ];` 的数组内容体。
fn extract_app_rules_array_body(script: &str) -> Option<String> {
    let idx = script.find("appRules")?;
    let rest = &script[idx..];
    let eq = rest.find('=')?;
    let after_eq = &rest[eq + 1..];
    let open = after_eq.find('[')?;
    let body_start = idx + eq + 1 + open + 1;
    let bytes = script.as_bytes();
    let mut i = body_start;
    let mut depth = 1i32;
    let mut quote: Option<u8> = None;
    let mut escaped = false;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == q {
                quote = None;
            }
        } else {
            // 跳过单行注释
            if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
            if b == b'"' || b == b'\'' {
                quote = Some(b);
            } else if b == b'[' {
                depth += 1;
            } else if b == b']' {
                depth -= 1;
                if depth == 0 {
                    return Some(script[body_start..i].to_string());
                }
            }
        }
        i += 1;
    }
    None
}

/// 提取 JS 代码段中的有效字符串字面量（自动忽略 `//` 和 `/* */` 注释中的内容）。
fn extract_js_string_literals(src: &str) -> Vec<String> {
    let mut out = Vec::new();
    let chars: Vec<char> = src.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
            i += 2;
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if ch == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i += 2;
            continue;
        }
        if ch == '"' || ch == '\'' {
            let q = ch;
            i += 1;
            let mut buf = String::new();
            while i < chars.len() {
                let c = chars[i];
                if c == '\\' && i + 1 < chars.len() {
                    buf.push(chars[i + 1]);
                    i += 2;
                    continue;
                }
                if c == q {
                    i += 1;
                    break;
                }
                buf.push(c);
                i += 1;
            }
            out.push(buf);
            continue;
        }
        i += 1;
    }
    out
}

/// 将原脚本中的静态 `appRules` 声明与 `config.rules = [...appRules, ...]` 替换为安全注释，
/// 保留原脚本中其它所有代码（订阅源、策略组、`find-process-mode` 等）丝毫不动。
fn comment_out_static_app_rules(script: &str) -> String {
    let mut result = script.to_string();

    // 1. 注释掉 `const/let/var appRules = [ ... ];`
    for decl in ["const appRules", "let appRules", "var appRules"] {
        if let Some(decl_pos) = result.find(decl) {
            let line_start = result[..decl_pos].rfind('\n').map(|i| i + 1).unwrap_or(0);
            let prefix = &result[line_start..decl_pos];
            if !prefix.trim_start().starts_with("//") {
                if let Some(open_rel) = result[decl_pos..].find('[') {
                    let bytes = result.as_bytes();
                    let mut i = decl_pos + open_rel + 1;
                    let mut depth = 1i32;
                    let mut quote: Option<u8> = None;
                    let mut escaped = false;
                    let mut close_pos = None;
                    while i < bytes.len() {
                        let b = bytes[i];
                        if let Some(q) = quote {
                            if escaped {
                                escaped = false;
                            } else if b == b'\\' {
                                escaped = true;
                            } else if b == q {
                                quote = None;
                            }
                        } else if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
                            while i < bytes.len() && bytes[i] != b'\n' {
                                i += 1;
                            }
                            continue;
                        } else if b == b'"' || b == b'\'' {
                            quote = Some(b);
                        } else if b == b'[' {
                            depth += 1;
                        } else if b == b']' {
                            depth -= 1;
                            if depth == 0 {
                                close_pos = Some(i);
                                break;
                            }
                        }
                        i += 1;
                    }
                    if let Some(cp) = close_pos {
                        let mut stmt_end = cp + 1;
                        if result[stmt_end..].starts_with(';') {
                            stmt_end += 1;
                        }
                        let mut next = String::with_capacity(result.len() + 64);
                        next.push_str(&result[..line_start]);
                        next.push_str("  // [DesktopHub-Lite] 原静态 appRules 已迁移至可视化分流管理，由下方动态规则源接管");
                        next.push_str(&result[stmt_end..]);
                        result = next;
                    }
                }
            }
        }
    }

    // 2. 注释掉引用 `appRules` 的 `config.rules = [...appRules, ...]` 行
    let mut lines: Vec<String> = Vec::new();
    for line in result.split_inclusive('\n') {
        let trimmed = line.trim_start();
        if !trimmed.starts_with("//")
            && trimmed.contains("config.rules")
            && trimmed.contains("appRules")
        {
            let indent_len = line.len() - trimmed.len();
            let indent = &line[..indent_len];
            lines.push(format!("{indent}// [DesktopHub-Lite 已接管] {trimmed}"));
        } else {
            lines.push(line.to_string());
        }
    }
    lines.concat()
}

/// 从 `shared_preferences.json` 文本中解析 FlClash 控制接口、密钥与当前激活配置 ID。
pub fn parse_shared_preferences(
    json_text: &str,
) -> Result<(Option<String>, Option<String>, Option<String>), String> {
    let root: serde_json::Value =
        serde_json::from_str(json_text).map_err(|e| format!("无法解析 shared_preferences.json：{e}"))?;
    let raw_cfg = root
        .get("flutter.config")
        .ok_or_else(|| "shared_preferences.json 中缺少 flutter.config 字段".to_string())?;
    let cfg: serde_json::Value = match raw_cfg {
        serde_json::Value::String(s) => serde_json::from_str(s)
            .map_err(|e| format!("无法解析 flutter.config JSON 字符串：{e}"))?,
        other => other.clone(),
    };

    let current_profile_id = cfg.get("currentProfileId").and_then(|v| match v {
        serde_json::Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
        serde_json::Value::Number(n) => Some(n.to_string()),
        _ => None,
    });

    let patch = cfg.get("patchClashConfig");
    let controller = patch
        .and_then(|p| p.get("external-controller"))
        .and_then(|v| v.as_str())
        .map(normalize_controller_addr)
        .filter(|s| !s.is_empty());

    let secret = patch
        .and_then(|p| p.get("secret"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty());

    Ok((current_profile_id, controller, secret))
}

fn normalize_controller_addr(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return String::new();
    }
    let without_scheme = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("https://"))
        .unwrap_or(trimmed);
    if let Some(port) = without_scheme.strip_prefix(':') {
        format!("127.0.0.1:{port}")
    } else if let Some(rest) = without_scheme.strip_prefix("0.0.0.0:") {
        format!("127.0.0.1:{rest}")
    } else {
        without_scheme.to_string()
    }
}

/// 零外部依赖的纯 Rust 只读 SQLite3 解析器：
/// 直接读取 `database.sqlite`（并兼容读取同目录 `-wal` 帧），绝不加锁、绝不写入，
/// 查询 `profiles` 表中全部配置的脱敏元数据（绝不读取订阅 `url` 或私钥字段）。
pub fn read_all_profiles_from_sqlite(db_path: &Path) -> Result<Vec<FlClashProfileRecord>, String> {
    let main_bytes =
        std::fs::read(db_path).map_err(|e| format!("无法只读打开 FlClash 数据库：{e}"))?;
    let wal_path = PathBuf::from(format!("{}-wal", db_path.to_string_lossy()));
    let wal_bytes = std::fs::read(&wal_path).ok();
    parse_all_profiles_from_sqlite_bytes(&main_bytes, wal_bytes.as_deref())
}

/// 兼容旧入口：查询 `profiles` 表中 `id == target_profile_id` 的单条记录。
#[allow(dead_code)]
pub fn read_profile_from_sqlite_readonly(
    db_path: &Path,
    target_profile_id: &str,
) -> Result<Option<FlClashProfileRecord>, String> {
    let all = read_all_profiles_from_sqlite(db_path)?;
    let target_trim = target_profile_id.trim();
    Ok(all.into_iter().find(|p| p.id == target_trim))
}

#[derive(Clone, Debug)]
enum SqliteValue {
    Null,
    Int(i64),
    Text(String),
    Other,
}

impl SqliteValue {
    fn as_string(&self) -> Option<String> {
        match self {
            SqliteValue::Text(s) => Some(s.clone()),
            SqliteValue::Int(n) => Some(n.to_string()),
            _ => None,
        }
    }

    fn as_i64(&self) -> Option<i64> {
        match self {
            SqliteValue::Int(n) => Some(*n),
            SqliteValue::Text(s) => s.parse::<i64>().ok(),
            _ => None,
        }
    }
}

struct ReadonlySqlite<'a> {
    db: &'a [u8],
    page_size: usize,
    wal_pages: HashMap<u32, &'a [u8]>,
}

impl<'a> ReadonlySqlite<'a> {
    fn open(db: &'a [u8], wal: Option<&'a [u8]>) -> Result<Self, String> {
        if db.len() < 100 || &db[0..16] != b"SQLite format 3\0" {
            return Err("不是有效的 SQLite3 数据库文件".into());
        }
        let raw_ps = u16::from_be_bytes([db[16], db[17]]) as usize;
        let page_size = if raw_ps == 1 { 65536 } else { raw_ps };
        if page_size < 512 || !page_size.is_power_of_two() {
            return Err("SQLite3 页大小无效".into());
        }

        let mut wal_pages = HashMap::new();
        if let Some(wal_data) = wal {
            if wal_data.len() >= 32 {
                let magic = u32::from_be_bytes([wal_data[0], wal_data[1], wal_data[2], wal_data[3]]);
                if magic == 0x377f_0682 || magic == 0x377f_0683 {
                    let wal_ps = u32::from_be_bytes([wal_data[8], wal_data[9], wal_data[10], wal_data[11]]) as usize;
                    if wal_ps == page_size {
                        let salt1 = &wal_data[16..20];
                        let salt2 = &wal_data[20..24];
                        let frame_len = 24 + page_size;
                        let mut offset = 32usize;
                        let mut pending: Vec<(u32, &'a [u8])> = Vec::new();
                        while offset + frame_len <= wal_data.len() {
                            let hdr = &wal_data[offset..offset + 24];
                            if &hdr[8..12] != salt1 || &hdr[12..16] != salt2 {
                                break;
                            }
                            let pgno = u32::from_be_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]);
                            let db_size_after_commit = u32::from_be_bytes([hdr[4], hdr[5], hdr[6], hdr[7]]);
                            let page_slice = &wal_data[offset + 24..offset + frame_len];
                            pending.push((pgno, page_slice));
                            if db_size_after_commit > 0 {
                                for (p, s) in pending.drain(..) {
                                    wal_pages.insert(p, s);
                                }
                            }
                            offset += frame_len;
                        }
                    }
                }
            }
        }

        Ok(Self {
            db,
            page_size,
            wal_pages,
        })
    }

    fn page(&self, pgno: u32) -> Result<&'a [u8], String> {
        if pgno == 0 {
            return Err("SQLite 页号不能为 0".into());
        }
        if let Some(wal_page) = self.wal_pages.get(&pgno) {
            return Ok(*wal_page);
        }
        let start = (pgno as usize - 1) * self.page_size;
        let end = start + self.page_size;
        if end > self.db.len() {
            return Err(format!("SQLite 页 {pgno} 超出文件范围"));
        }
        Ok(&self.db[start..end])
    }

    /// 递归遍历表 B-tree，返回每行的 `(rowid, columns)`。
    fn scan_table(&self, root_pgno: u32) -> Result<Vec<(i64, Vec<SqliteValue>)>, String> {
        let mut rows = Vec::new();
        let mut visited = HashSet::new();
        self.scan_table_page(root_pgno, &mut rows, &mut visited)?;
        Ok(rows)
    }

    fn scan_table_page(
        &self,
        pgno: u32,
        out: &mut Vec<(i64, Vec<SqliteValue>)>,
        visited: &mut HashSet<u32>,
    ) -> Result<(), String> {
        if !visited.insert(pgno) {
            return Err("SQLite B-tree 出现循环页引用".into());
        }
        let page = self.page(pgno)?;
        let header_off = if pgno == 1 { 100 } else { 0 };
        if page.len() < header_off + 8 {
            return Err("SQLite 页头截断".into());
        }
        let page_type = page[header_off];
        let cell_count = u16::from_be_bytes([page[header_off + 3], page[header_off + 4]]) as usize;

        match page_type {
            0x05 => {
                // Table B-Tree Interior Page
                if page.len() < header_off + 12 {
                    return Err("SQLite 内部页头截断".into());
                }
                let right_child = u32::from_be_bytes([
                    page[header_off + 8],
                    page[header_off + 9],
                    page[header_off + 10],
                    page[header_off + 11],
                ]);
                let ptr_start = header_off + 12;
                for idx in 0..cell_count {
                    let p_off = ptr_start + idx * 2;
                    if p_off + 2 > page.len() {
                        break;
                    }
                    let cell_off = u16::from_be_bytes([page[p_off], page[p_off + 1]]) as usize;
                    if cell_off + 4 > page.len() {
                        continue;
                    }
                    let left_child = u32::from_be_bytes([
                        page[cell_off],
                        page[cell_off + 1],
                        page[cell_off + 2],
                        page[cell_off + 3],
                    ]);
                    self.scan_table_page(left_child, out, visited)?;
                }
                self.scan_table_page(right_child, out, visited)?;
            }
            0x0d => {
                // Table B-Tree Leaf Page
                let ptr_start = header_off + 8;
                let usable = self.page_size;
                let max_local = usable.saturating_sub(35);
                let min_local = ((usable.saturating_sub(12)) * 32 / 255).saturating_sub(23);

                for idx in 0..cell_count {
                    let p_off = ptr_start + idx * 2;
                    if p_off + 2 > page.len() {
                        break;
                    }
                    let cell_off = u16::from_be_bytes([page[p_off], page[p_off + 1]]) as usize;
                    if cell_off >= page.len() {
                        continue;
                    }
                    let (payload_len_u64, n1) = read_sqlite_varint(&page[cell_off..])?;
                    let (rowid_u64, n2) = read_sqlite_varint(&page[cell_off + n1..])?;
                    let payload_start = cell_off + n1 + n2;
                    let payload_len = payload_len_u64 as usize;

                    let payload = if payload_len <= max_local {
                        if payload_start + payload_len > page.len() {
                            return Err("SQLite 叶节点载荷越界".into());
                        }
                        page[payload_start..payload_start + payload_len].to_vec()
                    } else {
                        let k = min_local + ((payload_len - min_local) % usable.saturating_sub(4));
                        let local_len = if k <= max_local { k } else { min_local };
                        if payload_start + local_len + 4 > page.len() {
                            return Err("SQLite 溢出载荷头越界".into());
                        }
                        let mut buf = Vec::with_capacity(payload_len);
                        buf.extend_from_slice(&page[payload_start..payload_start + local_len]);
                        let mut next_overflow = u32::from_be_bytes([
                            page[payload_start + local_len],
                            page[payload_start + local_len + 1],
                            page[payload_start + local_len + 2],
                            page[payload_start + local_len + 3],
                        ]);
                        let mut guard = 0usize;
                        while buf.len() < payload_len && next_overflow != 0 && guard < 1024 {
                            guard += 1;
                            let ov_page = self.page(next_overflow)?;
                            next_overflow = u32::from_be_bytes([
                                ov_page[0],
                                ov_page[1],
                                ov_page[2],
                                ov_page[3],
                            ]);
                            let remain = payload_len - buf.len();
                            let take = remain.min(usable.saturating_sub(4));
                            buf.extend_from_slice(&ov_page[4..4 + take]);
                        }
                        buf
                    };

                    let cols = parse_sqlite_record(&payload)?;
                    out.push((rowid_u64 as i64, cols));
                }
            }
            _ => {
                return Err(format!("不支持的 SQLite 表页类型：0x{page_type:02x}"));
            }
        }
        Ok(())
    }
}

fn read_sqlite_varint(data: &[u8]) -> Result<(u64, usize), String> {
    let mut val: u64 = 0;
    for i in 0..9 {
        let Some(&b) = data.get(i) else {
            return Err("SQLite varint 截断".into());
        };
        if i == 8 {
            val = (val << 8) | u64::from(b);
            return Ok((val, 9));
        }
        val = (val << 7) | u64::from(b & 0x7f);
        if (b & 0x80) == 0 {
            return Ok((val, i + 1));
        }
    }
    Err("SQLite varint 解析失败".into())
}

fn read_be_signed(bytes: &[u8]) -> i64 {
    let mut val: i64 = if bytes[0] & 0x80 != 0 { -1 } else { 0 };
    for &b in bytes {
        val = (val << 8) | i64::from(b);
    }
    val
}

fn parse_sqlite_record(payload: &[u8]) -> Result<Vec<SqliteValue>, String> {
    let (hdr_len_u64, first_n) = read_sqlite_varint(payload)?;
    let hdr_len = hdr_len_u64 as usize;
    if hdr_len > payload.len() || hdr_len < first_n {
        return Err("SQLite 记录头长度无效".into());
    }

    let mut serial_types = Vec::new();
    let mut pos = first_n;
    while pos < hdr_len {
        let (st, n) = read_sqlite_varint(&payload[pos..hdr_len])?;
        serial_types.push(st);
        pos += n;
    }

    let mut val_pos = hdr_len;
    let mut values = Vec::with_capacity(serial_types.len());
    for st in serial_types {
        let val = match st {
            0 => SqliteValue::Null,
            1 => {
                let s = payload.get(val_pos..val_pos + 1).ok_or("记录数据截断")?;
                val_pos += 1;
                SqliteValue::Int(read_be_signed(s))
            }
            2 => {
                let s = payload.get(val_pos..val_pos + 2).ok_or("记录数据截断")?;
                val_pos += 2;
                SqliteValue::Int(read_be_signed(s))
            }
            3 => {
                let s = payload.get(val_pos..val_pos + 3).ok_or("记录数据截断")?;
                val_pos += 3;
                SqliteValue::Int(read_be_signed(s))
            }
            4 => {
                let s = payload.get(val_pos..val_pos + 4).ok_or("记录数据截断")?;
                val_pos += 4;
                SqliteValue::Int(read_be_signed(s))
            }
            5 => {
                let s = payload.get(val_pos..val_pos + 6).ok_or("记录数据截断")?;
                val_pos += 6;
                SqliteValue::Int(read_be_signed(s))
            }
            6 => {
                let s = payload.get(val_pos..val_pos + 8).ok_or("记录数据截断")?;
                val_pos += 8;
                SqliteValue::Int(read_be_signed(s))
            }
            7 => {
                val_pos += 8;
                SqliteValue::Other
            }
            8 => SqliteValue::Int(0),
            9 => SqliteValue::Int(1),
            10 | 11 => SqliteValue::Other,
            n if n >= 12 && n % 2 == 0 => {
                let len = ((n - 12) / 2) as usize;
                if val_pos + len > payload.len() {
                    return Err("SQLite BLOB 数据越界".into());
                }
                val_pos += len;
                SqliteValue::Other
            }
            n if n >= 13 && n % 2 == 1 => {
                let len = ((n - 13) / 2) as usize;
                let s = payload.get(val_pos..val_pos + len).ok_or("SQLite TEXT 数据越界")?;
                val_pos += len;
                SqliteValue::Text(String::from_utf8_lossy(s).into_owned())
            }
            _ => SqliteValue::Other,
        };
        values.push(val);
    }
    Ok(values)
}

/// 从 `CREATE TABLE "profiles" (...)` SQL 中解析顶层列名顺序。
fn parse_create_table_columns(sql: &str) -> Vec<String> {
    let Some(open) = sql.find('(') else {
        return Vec::new();
    };
    let Some(close) = sql.rfind(')') else {
        return Vec::new();
    };
    if close <= open {
        return Vec::new();
    }
    let body = &sql[open + 1..close];
    let mut parts = Vec::new();
    let mut depth = 0i32;
    let mut in_quote: Option<char> = None;
    let mut start = 0usize;
    for (idx, ch) in body.char_indices() {
        if let Some(q) = in_quote {
            if ch == q {
                in_quote = None;
            }
            continue;
        }
        match ch {
            '"' | '\'' | '`' => in_quote = Some(ch),
            '(' => depth += 1,
            ')' => depth -= 1,
            ',' if depth == 0 => {
                parts.push(body[start..idx].trim());
                start = idx + 1;
            }
            _ => {}
        }
    }
    if start < body.len() {
        parts.push(body[start..].trim());
    }

    let mut cols = Vec::new();
    for part in parts {
        let upper = part.to_ascii_uppercase();
        if upper.starts_with("PRIMARY ")
            || upper.starts_with("FOREIGN ")
            || upper.starts_with("UNIQUE ")
            || upper.starts_with("CHECK ")
            || upper.starts_with("CONSTRAINT ")
        {
            continue;
        }
        let first_token = if let Some(rest) = part.strip_prefix('"') {
            rest.split('"').next().unwrap_or("")
        } else if let Some(rest) = part.strip_prefix('`') {
            rest.split('`').next().unwrap_or("")
        } else if let Some(rest) = part.strip_prefix('[') {
            rest.split(']').next().unwrap_or("")
        } else {
            part.split_whitespace().next().unwrap_or("")
        };
        if !first_token.is_empty() {
            cols.push(first_token.to_ascii_lowercase());
        }
    }
    cols
}

/// 解析 `selected_map` JSON 字符串（策略组名 -> 上次选中的节点名）。
fn parse_selected_map_json(raw: &str) -> HashMap<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "null" {
        return HashMap::new();
    }
    serde_json::from_str::<HashMap<String, String>>(trimmed).unwrap_or_default()
}

/// 从内存字节流解析 `profiles` 表中全部配置记录（绝不读取 `url` / `age_secret_key`）。
pub fn parse_all_profiles_from_sqlite_bytes(
    db_bytes: &[u8],
    wal_bytes: Option<&[u8]>,
) -> Result<Vec<FlClashProfileRecord>, String> {
    let reader = ReadonlySqlite::open(db_bytes, wal_bytes)?;
    let master_rows = reader.scan_table(1)?;

    let mut profiles_root: Option<u32> = None;
    let mut profiles_sql: Option<String> = None;
    for (_rowid, cols) in master_rows {
        let obj_type = cols.first().and_then(SqliteValue::as_string).unwrap_or_default();
        let name = cols.get(1).and_then(SqliteValue::as_string).unwrap_or_default();
        if obj_type == "table" && name == "profiles" {
            profiles_root = cols.get(3).and_then(SqliteValue::as_i64).map(|n| n as u32);
            profiles_sql = cols.get(4).and_then(SqliteValue::as_string);
            break;
        }
    }

    let Some(root_pgno) = profiles_root else {
        return Ok(Vec::new());
    };
    let col_names = profiles_sql
        .as_deref()
        .map(parse_create_table_columns)
        .unwrap_or_default();

    let col_index = |name: &str, fallback: usize| -> usize {
        col_names.iter().position(|c| c == name).unwrap_or(fallback)
    };
    let id_idx = col_index("id", 0);
    let label_idx = col_index("label", 2);
    let current_group_idx = col_names.iter().position(|c| c == "current_group_name");
    let extend_idx = col_index("extend_type", 7);
    let script_idx = col_index("script_id", 8);
    let sub_info_idx = col_names.iter().position(|c| c == "subscription_info");
    let selected_map_idx = col_names.iter().position(|c| c == "selected_map");
    let last_update_idx = col_names.iter().position(|c| c == "last_update_date");
    let order_idx = col_names.iter().position(|c| c == "order");

    let profile_rows = reader.scan_table(root_pgno)?;
    let mut out = Vec::with_capacity(profile_rows.len());

    for (rowid, cols) in profile_rows {
        let id_str = cols
            .get(id_idx)
            .and_then(SqliteValue::as_string)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| rowid.to_string());
        let label = cols
            .get(label_idx)
            .and_then(SqliteValue::as_string)
            .unwrap_or_default();
        let current_group_name = current_group_idx
            .and_then(|idx| cols.get(idx))
            .and_then(SqliteValue::as_string)
            .filter(|s| !s.trim().is_empty());
        let subscription_info = sub_info_idx
            .and_then(|idx| cols.get(idx))
            .and_then(SqliteValue::as_string)
            .and_then(|raw| parse_subscription_info_json(&raw));
        let extend_type = cols
            .get(extend_idx)
            .and_then(SqliteValue::as_string)
            .unwrap_or_default();
        let script_id = cols
            .get(script_idx)
            .and_then(SqliteValue::as_string)
            .filter(|s| !s.trim().is_empty());
        let selected_map = selected_map_idx
            .and_then(|idx| cols.get(idx))
            .and_then(SqliteValue::as_string)
            .map(|raw| parse_selected_map_json(&raw))
            .unwrap_or_default();
        let last_update_date = last_update_idx
            .and_then(|idx| cols.get(idx))
            .and_then(SqliteValue::as_i64)
            .filter(|&ts| ts > 0);
        let order = order_idx
            .and_then(|idx| cols.get(idx))
            .and_then(SqliteValue::as_i64);

        out.push(FlClashProfileRecord {
            id: id_str,
            label,
            current_group_name,
            subscription_info,
            extend_type,
            script_id,
            selected_map,
            last_update_date,
            order,
        });
    }

    out.sort_by(|a, b| {
        a.order
            .is_none()
            .cmp(&b.order.is_none())
            .then_with(|| a.order.unwrap_or(i64::MAX).cmp(&b.order.unwrap_or(i64::MAX)))
            .then_with(|| a.label.to_ascii_lowercase().cmp(&b.label.to_ascii_lowercase()))
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(out)
}

/// 从内存字节流解析 `profiles` 表中指定 `id` 的记录。
#[allow(dead_code)]
pub fn parse_profile_from_sqlite_bytes(
    db_bytes: &[u8],
    wal_bytes: Option<&[u8]>,
    target_profile_id: &str,
) -> Result<Option<FlClashProfileRecord>, String> {
    let all = parse_all_profiles_from_sqlite_bytes(db_bytes, wal_bytes)?;
    let target_trim = target_profile_id.trim();
    Ok(all.into_iter().find(|p| p.id == target_trim))
}

/// 解析默认 FlClash 数据目录（`%APPDATA%\com.follow\clash`）或自定义覆写路径。
pub fn resolve_flclash_data_dir(custom: Option<&str>) -> PathBuf {
    if let Some(dir) = custom.map(str::trim).filter(|s| !s.is_empty()) {
        return PathBuf::from(dir);
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        if !appdata.trim().is_empty() {
            return PathBuf::from(appdata).join("com.follow").join("clash");
        }
    }
    PathBuf::from(r"C:\Users\Public\com.follow\clash")
}

/// 只读探测本机 FlClash 混合代理端口与认证配置（供邮箱等模块安全回退）。
pub(crate) fn discover_local_proxy_endpoint(custom_data_dir: Option<&str>) -> Option<LocalProxyEndpoint> {
    let data_dir = resolve_flclash_data_dir(custom_data_dir);
    let sp_text = std::fs::read_to_string(data_dir.join("shared_preferences.json")).ok();
    let yaml_text = std::fs::read_to_string(data_dir.join("config.yaml")).ok();
    parse_flclash_local_proxy(sp_text.as_deref(), yaml_text.as_deref())
}

/// 自动发现本机 FlClash 配置、全部已导入订阅与当前激活脚本信息（完全只读）。
pub fn discover_flclash_in_dir(data_dir: &Path) -> FlClashDiscovery {
    let mut info = FlClashDiscovery {
        data_dir: data_dir.to_path_buf(),
        controller: None,
        secret: None,
        current_profile_id: None,
        active_profile_label: None,
        current_group_name: None,
        profile_subscription_info: None,
        extend_type: None,
        script_id: None,
        script_path: None,
        script_has_hook: false,
        active_profile_has_script: false,
        script_has_universal_hook: false,
        script_has_tiered_dom_hook: false,
        backup_exists: false,
        all_profiles: Vec::new(),
    };

    let sp_path = data_dir.join("shared_preferences.json");
    if let Ok(text) = std::fs::read_to_string(&sp_path) {
        if let Ok((profile_id, controller, secret)) = parse_shared_preferences(&text) {
            info.current_profile_id = profile_id;
            info.controller = controller;
            info.secret = secret;
        }
    }

    let db_path = data_dir.join("database.sqlite");
    if db_path.exists() {
        if let Ok(all) = read_all_profiles_from_sqlite(&db_path) {
            info.all_profiles = all;
        }
    }

    if let Some(ref pid) = info.current_profile_id {
        if let Some(rec) = info.all_profiles.iter().find(|p| p.id == *pid).cloned() {
            info.active_profile_label = Some(rec.label);
            info.current_group_name = rec.current_group_name;
            info.profile_subscription_info = rec.subscription_info;
            info.extend_type = Some(rec.extend_type.clone());
            info.active_profile_has_script =
                rec.extend_type.eq_ignore_ascii_case("script") && rec.script_id.is_some();
            if let Some(sid) = rec.script_id {
                let sp = data_dir.join("scripts").join(format!("{sid}.js"));
                let bak = backup_path_for_script(&sp);
                if let Ok(content) = std::fs::read_to_string(&sp) {
                    info.script_has_hook =
                        content.contains(HOOK_START_MARKER) && content.contains(HOOK_END_MARKER);
                    info.script_has_universal_hook =
                        info.active_profile_has_script && script_contains_universal_hook(&content);
                    info.script_has_tiered_dom_hook =
                        info.active_profile_has_script && script_contains_tiered_dom_hook(&content);
                }
                info.backup_exists = bak.exists();
                info.script_id = Some(sid);
                info.script_path = Some(sp);
            }
        }
    }

    info
}

/// 将指定脚本文件安全升级为通用零硬编码聚合脚本（仅首次备份 `.dhl.bak`）。
pub fn install_universal_script_file(script_path: &Path, listen_port: u16) -> Result<bool, String> {
    if let Some(parent) = script_path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("无法创建脚本目录：{e}"))?;
    }
    let bak_path = backup_path_for_script(script_path);
    let created_backup = if script_path.exists() && !bak_path.exists() {
        let orig = std::fs::read(script_path).map_err(|e| format!("无法读取原脚本：{e}"))?;
        std::fs::write(&bak_path, orig)
            .map_err(|e| format!("无法创建原脚本备份：{}（{e}）", bak_path.display()))?;
        true
    } else {
        false
    };

    let next = build_universal_flclash_script(listen_port);
    let tmp_path = PathBuf::from(format!("{}.dhl.tmp", script_path.to_string_lossy()));
    std::fs::write(&tmp_path, next.as_bytes())
        .map_err(|e| format!("无法写入通用脚本临时文件：{e}"))?;
    if let Err(err) = std::fs::rename(&tmp_path, script_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("无法替换 FlClash 通用脚本：{err}"));
    }
    Ok(created_backup)
}

/// 挑选指定配置下最合适的自动选优节点：
/// 1) 优先 `selected_map[current_group_name]`（若存在于池中且未明确死亡）；
/// 2) 其次 `selected_map` 其他值（若存在于池中且未明确死亡）；
/// 3) 其次运行态延迟最低的存活节点；
/// 4) 其次首个存活或未知状态节点；
/// 5) 最后首个存在节点。
fn pick_auto_node_for_profile(
    profile: &FlClashProfileRecord,
    pool: &ProxyPoolSnapshot,
    runtime_nodes: &HashMap<String, (Option<bool>, Option<u32>)>,
) -> Option<(String, String)> {
    let entries = pool.profile_nodes.get(&profile.id)?;
    if entries.is_empty() {
        return None;
    }
    let is_not_dead = |kernel: &str| -> bool {
        runtime_nodes
            .get(kernel)
            .and_then(|(alive, _)| *alive)
            != Some(false)
    };

    if let Some(ref cur_group) = profile.current_group_name {
        if let Some(sel_orig) = profile.selected_map.get(cur_group) {
            if let Some(kernel) = pool.to_kernel.get(&(profile.id.clone(), sel_orig.trim().to_string())) {
                if is_not_dead(kernel) {
                    return Some((kernel.clone(), sel_orig.trim().to_string()));
                }
            }
        }
    }

    let mut sel_keys: Vec<&String> = profile.selected_map.keys().collect();
    sel_keys.sort();
    for k in sel_keys {
        if let Some(sel_orig) = profile.selected_map.get(k) {
            if let Some(kernel) = pool.to_kernel.get(&(profile.id.clone(), sel_orig.trim().to_string())) {
                if is_not_dead(kernel) {
                    return Some((kernel.clone(), sel_orig.trim().to_string()));
                }
            }
        }
    }

    // 延迟最低的存活节点
    let mut best_delay: Option<(u32, String, String)> = None;
    for (orig, kernel, _) in entries {
        if let Some((Some(true), Some(delay))) = runtime_nodes.get(kernel) {
            if *delay > 0 && best_delay.as_ref().map(|(d, _, _)| *delay < *d).unwrap_or(true) {
                best_delay = Some((*delay, kernel.clone(), orig.clone()));
            }
        }
    }
    if let Some((_, k, o)) = best_delay {
        return Some((k, o));
    }

    // 首个明确存活
    if let Some((orig, kernel, _)) = entries
        .iter()
        .find(|(_, k, _)| runtime_nodes.get(k).and_then(|(a, _)| *a) == Some(true))
    {
        return Some((kernel.clone(), orig.clone()));
    }

    // 首个未死亡
    if let Some((orig, kernel, _)) = entries.iter().find(|(_, k, _)| is_not_dead(k)) {
        return Some((kernel.clone(), orig.clone()));
    }

    let (orig, kernel, _) = &entries[0];
    Some((kernel.clone(), orig.clone()))
}

/// 纯函数：解析默认出口最终指向的 `(kernel_node, display_label)`。
pub fn resolve_default_outlet_node(
    config: &FlClashRoutingConfig,
    profiles: &[FlClashProfileRecord],
    active_profile_id: Option<&str>,
    pool: &ProxyPoolSnapshot,
    runtime_nodes: &HashMap<String, (Option<bool>, Option<u32>)>,
) -> ResolvedOutlet {
    if let Some(ref def_spec) = config.default_outlet {
        let norm = def_spec.clone().normalized();
        if !matches!(norm, RouteOutletSpec::Default) {
            return resolve_outlet_inner(
                &norm,
                profiles,
                pool,
                runtime_nodes,
                Some("DIRECT".to_string()),
                None,
            );
        }
    }
    // 未显式配置 default_outlet：优先当前激活且有节点的配置，否则选首个有节点配置
    let ordered: Vec<&FlClashProfileRecord> = {
        let mut v = Vec::with_capacity(profiles.len());
        if let Some(aid) = active_profile_id {
            if let Some(p) = profiles.iter().find(|x| x.id == aid) {
                v.push(p);
            }
        }
        for p in profiles {
            if active_profile_id != Some(p.id.as_str()) {
                v.push(p);
            }
        }
        v
    };
    for p in ordered {
        if let Some((kernel, orig)) = pick_auto_node_for_profile(p, pool, runtime_nodes) {
            let label = if p.label.trim().is_empty() {
                p.id.as_str()
            } else {
                p.label.trim()
            };
            return ResolvedOutlet {
                kernel_node: Some(kernel),
                display_node: Some(format!("{label} · {orig}")),
                fallback_used: false,
                issue: None,
                reason: None,
            };
        }
    }
    ResolvedOutlet {
        kernel_node: Some("DIRECT".into()),
        display_node: Some("直连".into()),
        fallback_used: false,
        issue: None,
        reason: None,
    }
}

fn resolve_outlet_inner(
    spec: &RouteOutletSpec,
    profiles: &[FlClashProfileRecord],
    pool: &ProxyPoolSnapshot,
    runtime_nodes: &HashMap<String, (Option<bool>, Option<u32>)>,
    default_kernel_fallback: Option<String>,
    default_display_fallback: Option<String>,
) -> ResolvedOutlet {
    match spec {
        RouteOutletSpec::Direct => ResolvedOutlet {
            kernel_node: Some("DIRECT".into()),
            display_node: Some("直连".into()),
            fallback_used: false,
            issue: None,
            reason: None,
        },
        RouteOutletSpec::Reject => ResolvedOutlet {
            kernel_node: Some("REJECT".into()),
            display_node: Some("拒绝".into()),
            fallback_used: false,
            issue: None,
            reason: None,
        },
        RouteOutletSpec::Default | RouteOutletSpec::LegacyGroup { .. } => ResolvedOutlet {
            kernel_node: default_kernel_fallback,
            display_node: default_display_fallback,
            fallback_used: false,
            issue: None,
            reason: None,
        },
        RouteOutletSpec::ProfileAuto {
            profile_id,
            profile_label,
        } => {
            let Some(profile) = profiles.iter().find(|p| p.id == profile_id.trim()) else {
                let name = if profile_label.trim().is_empty() {
                    profile_id.trim()
                } else {
                    profile_label.trim()
                };
                return ResolvedOutlet {
                    kernel_node: default_kernel_fallback,
                    display_node: default_display_fallback,
                    fallback_used: true,
                    issue: Some(OutletResolveIssue::ProfileDeleted),
                    reason: Some(format!("配置「{name}」已删除，已回退默认")),
                };
            };
            if let Some((kernel, orig)) = pick_auto_node_for_profile(profile, pool, runtime_nodes) {
                let label = if profile.label.trim().is_empty() {
                    profile.id.as_str()
                } else {
                    profile.label.trim()
                };
                ResolvedOutlet {
                    kernel_node: Some(kernel),
                    display_node: Some(format!("{label} · {orig}")),
                    fallback_used: false,
                    issue: None,
                    reason: None,
                }
            } else {
                ResolvedOutlet {
                    kernel_node: default_kernel_fallback,
                    display_node: default_display_fallback,
                    fallback_used: true,
                    issue: Some(OutletResolveIssue::NodeMissing),
                    reason: Some(format!("配置「{}」暂无可用节点，已回退默认", profile.label)),
                }
            }
        }
        RouteOutletSpec::ProfileNode {
            profile_id,
            profile_label,
            node_name,
        } => {
            let Some(profile) = profiles.iter().find(|p| p.id == profile_id.trim()) else {
                let name = if profile_label.trim().is_empty() {
                    profile_id.trim()
                } else {
                    profile_label.trim()
                };
                return ResolvedOutlet {
                    kernel_node: default_kernel_fallback,
                    display_node: default_display_fallback,
                    fallback_used: true,
                    issue: Some(OutletResolveIssue::ProfileDeleted),
                    reason: Some(format!("配置「{name}」已删除，已回退默认")),
                };
            };
            let label = if profile.label.trim().is_empty() {
                profile.id.as_str()
            } else {
                profile.label.trim()
            };
            let node_clean = node_name.trim();
            if let Some(kernel) = pool.to_kernel.get(&(profile.id.clone(), node_clean.to_string())) {
                return ResolvedOutlet {
                    kernel_node: Some(kernel.clone()),
                    display_node: Some(format!("{label} · {node_clean}")),
                    fallback_used: false,
                    issue: None,
                    reason: None,
                };
            }
            // 节点已改名或下线：自动回退同配置优选节点，绝不断网
            if let Some((kernel, orig)) = pick_auto_node_for_profile(profile, pool, runtime_nodes) {
                ResolvedOutlet {
                    kernel_node: Some(kernel),
                    display_node: Some(format!("{label} · {orig}")),
                    fallback_used: true,
                    issue: Some(OutletResolveIssue::NodeMissing),
                    reason: Some(format!("节点「{node_clean}」已下线，已自动切至「{orig}」")),
                }
            } else {
                ResolvedOutlet {
                    kernel_node: default_kernel_fallback,
                    display_node: default_display_fallback,
                    fallback_used: true,
                    issue: Some(OutletResolveIssue::ProfileDeleted),
                    reason: Some(format!("配置「{label}」无可用节点，已回退默认")),
                }
            }
        }
    }
}

/// 纯函数：解析任意 `RouteOutletSpec` 为目标内核节点名（含自动防失效回退与告警原因）。
pub fn resolve_outlet_to_kernel_node(
    spec: &RouteOutletSpec,
    default_resolved: &ResolvedOutlet,
    profiles: &[FlClashProfileRecord],
    pool: &ProxyPoolSnapshot,
    runtime_nodes: &HashMap<String, (Option<bool>, Option<u32>)>,
) -> ResolvedOutlet {
    resolve_outlet_inner(
        spec,
        profiles,
        pool,
        runtime_nodes,
        default_resolved.kernel_node.clone(),
        default_resolved.display_node.clone(),
    )
}

/// 构造全配置节点目录与槽位分配清单，并把跨配置/节点下线/脚本未挂载/超槽等告警并入健康快照。
pub fn build_profile_catalog_and_augment_health(
    config: &FlClashRoutingConfig,
    discovery: &FlClashDiscovery,
    pool: &ProxyPoolSnapshot,
    runtime_nodes: &HashMap<String, (Option<bool>, Option<u32>)>,
    health: &mut RoutingHealthSnapshot,
    universal_pool_mounted: bool,
    tiered_dom_mounted: bool,
    now_ms: u64,
) -> (Vec<FlClashProfileCatalogItem>, Vec<SlotAssignmentInfo>, ResolvedOutlet) {
    let now_secs = now_ms / 1000;
    let active_id = discovery.current_profile_id.as_deref();

    // 1. 统计各配置与节点被启用的规则引用次数
    let mut profile_ref_counts: HashMap<String, usize> = HashMap::new();
    let mut outlet_ref_counts: HashMap<String, usize> = HashMap::new();
    let mut count_rule = |outlet: Option<&RouteOutletSpec>, target: &str| {
        let spec = effective_rule_outlet(outlet, target);
        if let Some(key) = spec.outlet_key() {
            *outlet_ref_counts.entry(key).or_insert(0) += 1;
        }
        match spec {
            RouteOutletSpec::ProfileAuto { profile_id, .. }
            | RouteOutletSpec::ProfileNode { profile_id, .. } => {
                *profile_ref_counts.entry(profile_id).or_insert(0) += 1;
            }
            _ => {}
        }
    };
    for r in &config.domain_rules {
        if r.enabled {
            count_rule(r.outlet.as_ref(), &r.target);
        }
    }
    for r in &config.app_rules {
        if r.enabled {
            count_rule(r.outlet.as_ref(), &r.target);
        }
    }

    // 2. 构造全部配置目录
    let mut catalog = Vec::with_capacity(discovery.all_profiles.len());
    for p in &discovery.all_profiles {
        let prefix = pool
            .profile_prefixes
            .get(&p.id)
            .cloned()
            .unwrap_or_else(|| sanitize_profile_prefix(&p.label, &p.id));
        let is_active = active_id == Some(p.id.as_str());
        let has_universal_hook = if is_active {
            discovery.script_has_universal_hook
        } else if p.extend_type.eq_ignore_ascii_case("script") {
            p.script_id
                .as_ref()
                .and_then(|sid| {
                    std::fs::read_to_string(
                        discovery.data_dir.join("scripts").join(format!("{sid}.js")),
                    )
                    .ok()
                })
                .map(|c| script_contains_universal_hook(&c))
                .unwrap_or(false)
        } else {
            false
        };

        let raw_nodes = pool.profile_nodes.get(&p.id).cloned().unwrap_or_default();
        let mut nodes = Vec::with_capacity(raw_nodes.len());
        let mut alive_count = 0usize;
        let mut any_runtime_info = false;
        for (orig, kernel, protocol) in raw_nodes {
            let (alive, delay_ms) = runtime_nodes.get(&kernel).copied().unwrap_or((None, None));
            if alive.is_some() {
                any_runtime_info = true;
            }
            if alive == Some(true) {
                alive_count += 1;
            }
            nodes.push(FlClashCatalogNode {
                name: orig,
                kernel_name: kernel,
                protocol,
                alive,
                delay_ms,
            });
        }
        let total_nodes = nodes.len();
        let effective_alive = if any_runtime_info { alive_count } else { total_nodes };

        let (used_bytes, total_bytes, remaining_bytes, remaining_percent, expire_timestamp) =
            if let Some(ref info) = p.subscription_info {
                let used = info.upload.saturating_add(info.download);
                let total = info.total;
                let rem = total.saturating_sub(used);
                let pct = if total > 0 {
                    Some(((rem as f64 / total as f64) * 1000.0).round() / 10.0)
                } else {
                    None
                };
                (used, total, rem, pct, info.expire)
            } else {
                (0, 0, 0, None, None)
            };

        let (severity, issue_code, reason) = if total_bytes > 0 && used_bytes >= total_bytes {
            (HealthSeverity::Error, SubscriptionIssueCode::Exhausted, "流量已耗尽".into())
        } else if expire_timestamp.filter(|&e| e > 0 && e <= now_secs).is_some() {
            (HealthSeverity::Error, SubscriptionIssueCode::Expired, "已过期".into())
        } else if total_nodes == 0 || (any_runtime_info && effective_alive == 0) {
            (HealthSeverity::Error, SubscriptionIssueCode::NoAliveNodes, "无可用节点".into())
        } else if let Some(pct) = remaining_percent.filter(|&v| v < 5.0) {
            (HealthSeverity::Warning, SubscriptionIssueCode::LowTraffic, format!("仅剩 {pct:.1}%"))
        } else {
            (HealthSeverity::Ok, SubscriptionIssueCode::None, String::new())
        };

        let selected_node = p
            .current_group_name
            .as_ref()
            .and_then(|g| p.selected_map.get(g))
            .cloned()
            .or_else(|| pick_auto_node_for_profile(p, pool, runtime_nodes).map(|(_, o)| o));

        catalog.push(FlClashProfileCatalogItem {
            profile_id: p.id.clone(),
            label: p.label.clone(),
            prefix,
            is_active,
            extend_type: p.extend_type.clone(),
            has_universal_hook,
            current_group_name: p.current_group_name.clone(),
            selected_node,
            last_update_date: p.last_update_date,
            used_bytes,
            total_bytes,
            remaining_bytes,
            remaining_percent,
            expire_timestamp,
            total_nodes,
            alive_nodes: effective_alive,
            severity,
            issue_code,
            reason,
            muted: config.is_profile_muted(&p.id, &p.label),
            nodes,
        });
    }

    // 3. 解析默认出口与所有槽位，收集失效/降级告警
    let default_resolved = resolve_default_outlet_node(
        config,
        &discovery.all_profiles,
        active_id,
        pool,
        runtime_nodes,
    );

    let mut cfg_copy = config.clone();
    let slot_sync = sync_slot_bindings(&mut cfg_copy);
    let mut slot_assignments = Vec::with_capacity(slot_sync.active_assignments.len());

    let mut missing_profiles: HashMap<String, (String, usize)> = HashMap::new();
    let mut missing_nodes: HashMap<(String, String), (String, usize)> = HashMap::new();

    for (slot_name, key, spec) in slot_sync.active_assignments {
        let resolved = resolve_outlet_to_kernel_node(
            &spec,
            &default_resolved,
            &discovery.all_profiles,
            pool,
            runtime_nodes,
        );
        let rule_count = outlet_ref_counts.get(&key).copied().unwrap_or(0);
        match (resolved.issue, &spec) {
            (
                Some(OutletResolveIssue::ProfileDeleted),
                RouteOutletSpec::ProfileAuto {
                    profile_id,
                    profile_label,
                },
            )
            | (
                Some(OutletResolveIssue::ProfileDeleted),
                RouteOutletSpec::ProfileNode {
                    profile_id,
                    profile_label,
                    ..
                },
            ) => {
                let entry = missing_profiles
                    .entry(profile_id.clone())
                    .or_insert_with(|| (profile_label.clone(), 0));
                entry.1 += rule_count;
            }
            (
                Some(OutletResolveIssue::NodeMissing),
                RouteOutletSpec::ProfileNode {
                    profile_id,
                    profile_label,
                    node_name,
                },
            ) => {
                let entry = missing_nodes
                    .entry((profile_id.clone(), node_name.clone()))
                    .or_insert_with(|| (profile_label.clone(), 0));
                entry.1 += rule_count;
            }
            _ => {}
        }
        slot_assignments.push(SlotAssignmentInfo {
            slot_name,
            outlet: spec,
            resolved_node: resolved.kernel_node,
            display_node: resolved.display_node,
            fallback_used: resolved.fallback_used,
            fallback_reason: resolved.reason,
            rule_count,
        });
    }

    // 4. 在通用架构挂载后，清理旧模型因 "dhl_default"/"dhl_slot_*" 或 "配置 · 节点" 镜像名产生的误报 missing 告警
    if universal_pool_mounted {
        health.alerts.retain(|a| {
            if a.code != "missing" {
                return true;
            }
            let Some(ref t) = a.target else {
                return true;
            };
            if is_universal_slot_name(t) || t.contains(" · ") {
                return false;
            }
            true
        });
        health.subscriptions.retain(|s| {
            if s.exists {
                return true;
            }
            !(is_universal_slot_name(&s.name) || s.name.contains(" · "))
        });
    }

    // 5. 注入通用跨配置告警（文案改为直观人话「未接管」，并剔除已免打扰或闲置订阅）
    let muted_lookup = |id_or_label: &str| -> bool {
        if config.is_target_muted(id_or_label) {
            return true;
        }
        catalog
            .iter()
            .any(|c| c.muted && (c.profile_id == id_or_label || c.label.eq_ignore_ascii_case(id_or_label)))
    };

    health.alerts.retain(|a| {
        if a.code == "fetch_error" || a.code == "script_unmounted" {
            return true;
        }
        if a.code == "request_errors" {
            if !health.recent_errors.is_empty()
                && health
                    .recent_errors
                    .iter()
                    .all(|e| !e.target.trim().is_empty() && muted_lookup(&e.target))
            {
                return false;
            }
            return true;
        }
        if let Some(ref t) = a.target {
            if muted_lookup(t) {
                return false;
            }
        }
        true
    });

    if health.connected && (!discovery.script_has_universal_hook || !universal_pool_mounted) {
        let active_name = discovery
            .active_profile_label
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or("当前配置");
        let title = if !discovery.active_profile_has_script {
            format!("当前配置「{active_name}」未接管")
        } else if !discovery.script_has_universal_hook {
            format!("当前配置「{active_name}」待升级接管脚本")
        } else {
            format!("当前配置「{active_name}」待重载接管")
        };
        if !health.alerts.iter().any(|a| a.code == "script_unmounted") {
            health.alerts.push(RoutingAlertItem {
                id: "script-unmounted".into(),
                severity: HealthSeverity::Warning,
                code: "script_unmounted".into(),
                target: Some(active_name.to_string()),
                title,
                detail: "导入固定总控配置或绑定通用脚本后自动接管".into(),
                affected_rules: 0,
                can_migrate: false,
            });
        }
    } else if health.connected
        && universal_pool_mounted
        && (!discovery.script_has_tiered_dom_hook || !tiered_dom_mounted)
    {
        let active_name = discovery
            .active_profile_label
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or("当前配置");
        let (title, detail) = if !discovery.script_has_tiered_dom_hook {
            (
                format!("当前配置「{active_name}」待升级防截胡分层脚本"),
                "升级通用脚本并重载后，子域名规则将永久优先于父域名",
            )
        } else {
            (
                format!("当前配置「{active_name}」待重载防截胡分层规则"),
                "在 FlClash 重载一次配置以激活子域名优先分层",
            )
        };
        if !health.alerts.iter().any(|a| a.code == "tiered_script_upgrade") {
            health.alerts.push(RoutingAlertItem {
                id: "tiered-script-upgrade".into(),
                severity: HealthSeverity::Warning,
                code: "tiered_script_upgrade".into(),
                target: Some(active_name.to_string()),
                title,
                detail: detail.into(),
                affected_rules: 0,
                can_migrate: false,
            });
        }
    }

    for (pid, (plabel, cnt)) in missing_profiles {
        if config.is_profile_muted(&pid, &plabel) {
            continue;
        }
        let display = if plabel.trim().is_empty() { pid.as_str() } else { plabel.trim() };
        health.alerts.push(RoutingAlertItem {
            id: format!("profile_missing:{pid}"),
            severity: HealthSeverity::Error,
            code: "profile_missing".into(),
            target: Some(pid.clone()),
            title: format!("配置「{display}」已删除"),
            detail: format!("影响 {cnt} 条规则，已回退默认"),
            affected_rules: cnt,
            can_migrate: true,
        });
    }

    for ((pid, node), (plabel, cnt)) in missing_nodes {
        if config.is_profile_muted(&pid, &plabel) {
            continue;
        }
        let display = if plabel.trim().is_empty() { pid.as_str() } else { plabel.trim() };
        health.alerts.push(RoutingAlertItem {
            id: format!("node_missing:{pid}:{node}"),
            severity: HealthSeverity::Warning,
            code: "node_missing".into(),
            target: Some(format!("{pid}::{node}")),
            title: format!("节点「{node}」已下线"),
            detail: format!("{display} · 影响 {cnt} 条规则，已自动替代"),
            affected_rules: cnt,
            can_migrate: true,
        });
    }

    if !slot_sync.overflow_keys.is_empty() {
        health.alerts.push(RoutingAlertItem {
            id: "slot-overflow".into(),
            severity: HealthSeverity::Warning,
            code: "slot_overflow".into(),
            target: None,
            title: format!("独立出口超 16 槽（{} 个回退默认）", slot_sync.overflow_keys.len()),
            detail: "多余规则暂走默认出口".into(),
            affected_rules: slot_sync.overflow_keys.len(),
            can_migrate: false,
        });
    }

    let default_profile_id = match config.default_outlet.as_ref() {
        Some(RouteOutletSpec::ProfileAuto { profile_id, .. })
        | Some(RouteOutletSpec::ProfileNode { profile_id, .. }) => Some(profile_id.as_str()),
        _ => None,
    };

    for item in &catalog {
        let ref_cnt = profile_ref_counts.get(&item.profile_id).copied().unwrap_or(0);
        let is_default = default_profile_id == Some(item.profile_id.as_str());
        if !item.muted && (ref_cnt > 0 || is_default) && item.severity == HealthSeverity::Error {
            let alert_id = format!("profile_health:{}:{:?}", item.profile_id, item.issue_code);
            if !health.alerts.iter().any(|a| a.id == alert_id) {
                health.alerts.push(RoutingAlertItem {
                    id: alert_id,
                    severity: HealthSeverity::Error,
                    code: match item.issue_code {
                        SubscriptionIssueCode::Exhausted => "exhausted",
                        SubscriptionIssueCode::Expired => "expired",
                        _ => "no_alive_nodes",
                    }
                    .into(),
                    target: Some(item.profile_id.clone()),
                    title: format!("配置「{}」{}", item.label, item.reason),
                    detail: if ref_cnt > 0 {
                        format!("影响 {ref_cnt} 条启用规则")
                    } else {
                        "当前为全局默认出口".into()
                    },
                    affected_rules: ref_cnt,
                    can_migrate: true,
                });
            }
        }
    }

    health
        .alerts
        .sort_by(|a, b| b.severity.cmp(&a.severity).then_with(|| a.id.cmp(&b.id)));
    health.overall_severity = health
        .alerts
        .iter()
        .map(|a| a.severity)
        .max()
        .unwrap_or(HealthSeverity::Ok);
    health.has_severe_alert = health.overall_severity == HealthSeverity::Error;

    (catalog, slot_assignments, default_resolved)
}

pub fn backup_path_for_script(script_path: &Path) -> PathBuf {
    PathBuf::from(format!("{}.dhl.bak", script_path.to_string_lossy()))
}

/// 在指定脚本路径上安全应用动态挂载钩子（仅在首次不存在 `.dhl.bak` 时创建原备份）。
pub fn apply_hook_to_script_file(script_path: &Path, listen_port: u16) -> Result<bool, String> {
    if !script_path.exists() {
        return Err(format!("找不到 FlClash 脚本文件：{}", script_path.display()));
    }
    let original =
        std::fs::read_to_string(script_path).map_err(|e| format!("无法读取 FlClash 脚本：{e}"))?;
    let next = inject_hook_into_script(&original, listen_port)?;

    let bak_path = backup_path_for_script(script_path);
    let created_backup = if !bak_path.exists() {
        std::fs::write(&bak_path, original.as_bytes())
            .map_err(|e| format!("无法创建原脚本备份：{}（{e}）", bak_path.display()))?;
        true
    } else {
        false
    };

    // 使用同目录临时文件原子替换脚本
    let tmp_path = PathBuf::from(format!("{}.dhl.tmp", script_path.to_string_lossy()));
    std::fs::write(&tmp_path, next.as_bytes())
        .map_err(|e| format!("无法写入临时脚本文件：{e}"))?;
    if let Err(err) = std::fs::rename(&tmp_path, script_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("无法替换 FlClash 脚本文件：{err}"));
    }
    Ok(created_backup)
}

/// 从 `.dhl.bak` 一键还原 FlClash 原脚本。
pub fn restore_script_from_backup(script_path: &Path) -> Result<(), String> {
    let bak_path = backup_path_for_script(script_path);
    if !bak_path.exists() {
        return Err("未找到原脚本备份文件（.dhl.bak）".into());
    }
    let original =
        std::fs::read(&bak_path).map_err(|e| format!("无法读取脚本备份：{e}"))?;
    let tmp_path = PathBuf::from(format!("{}.dhl.restore.tmp", script_path.to_string_lossy()));
    std::fs::write(&tmp_path, &original)
        .map_err(|e| format!("无法写入恢复临时文件：{e}"))?;
    if let Err(err) = std::fs::rename(&tmp_path, script_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("无法还原 FlClash 脚本：{err}"));
    }
    Ok(())
}

/// 主流浏览器进程名白名单（大小写无关匹配），仅这些进程的连接会提取为「浏览器网站」。
pub const BROWSER_PROCESSES: &[&str] = &[
    "msedge.exe",
    "edge.exe",
    "chrome.exe",
    "firefox.exe",
    "brave.exe",
    "arc.exe",
    "vivaldi.exe",
    "opera.exe",
    "chromium.exe",
    "waterfox.exe",
    "floorp.exe",
    "zen.exe",
    "360chrome.exe",
    "qqbrowser.exe",
];

/// 常见浏览器后台遥测、更新、安全检查及系统证书吊销噪声域名（过滤出真正的用户浏览网站）。
const BROWSER_NOISE_DOMAINS: &[&str] = &[
    "edgeservices.bing.com",
    "edge.microsoft.com",
    "config.edge.skype.com",
    "nav-edge.smartscreen.microsoft.com",
    "events.data.microsoft.com",
    "browser.events.data.msn.com",
    "ntp.msn.com",
    "assets.msn.com",
    "clients2.google.com",
    "clients4.google.com",
    "clientservices.googleapis.com",
    "update.googleapis.com",
    "safebrowsing.googleapis.com",
    "optimizationguide-pa.googleapis.com",
    "telemetry.mozilla.org",
    "firefox.settings.services.mozilla.com",
    "push.services.mozilla.com",
    "ocsp.digicert.com",
    "ocsp.pki.goog",
    "ctldl.windowsupdate.com",
];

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

pub fn is_browser_process(name: &str) -> bool {
    let lower = normalize_process_name(name).to_ascii_lowercase();
    !lower.is_empty() && BROWSER_PROCESSES.iter().any(|b| *b == lower)
}

/// 判断主机名是否属于无效/本地/局域网或浏览器后台遥测噪声。
pub fn is_browser_noise_host(host: &str) -> bool {
    let norm = normalize_domain(host);
    if norm.is_empty() || !norm.contains('.') || norm.parse::<std::net::IpAddr>().is_ok() {
        return true;
    }
    if norm == "localhost"
        || norm.ends_with(".localhost")
        || norm.ends_with(".local")
        || norm.ends_with(".lan")
        || norm.ends_with(".internal")
        || norm.ends_with(".home.arpa")
        || norm.ends_with(".localdomain")
    {
        return true;
    }
    BROWSER_NOISE_DOMAINS
        .iter()
        .any(|noise| norm == *noise || norm.ends_with(&format!(".{noise}")))
}

fn format_matched_rule(rule: &str, payload: &str) -> String {
    if rule.is_empty() {
        return "默认".into();
    }
    if payload.is_empty() {
        rule.to_string()
    } else {
        format!("{rule}({payload})")
    }
}

/// 将 Mihomo 实时连接分层聚合为「浏览器网站」与「其他应用（按进程一应用一行）」：
/// - 仅浏览器进程提取网站域名并过滤遥测/本地噪声；
/// - 非浏览器进程绝不摊开域名到顶层，一律归入对应应用进程行，并附带前 8 个最活跃子域名摘要供按需展开。
pub fn aggregate_connections(
    conns: &[RawConnection],
    config: &FlClashRoutingConfig,
    recent_foreground: &[String],
) -> AggregatedConnections {
    let fg_primary = recent_foreground.first().map(|s| s.to_ascii_lowercase());
    let fg_non_browser = recent_foreground
        .iter()
        .find(|p| !is_browser_process(p))
        .map(|s| s.to_ascii_lowercase());

    // 1. 仅从浏览器进程提取「浏览器网站」
    struct DomAcc {
        domain: String,
        label: String,
        count: usize,
        processes: Vec<String>,
        from_foreground: bool,
        current_target: String,
        matched_rule: String,
        preset_id: Option<String>,
        preset_extra_count: usize,
    }
    let mut dom_map: HashMap<String, DomAcc> = HashMap::new();

    for c in conns {
        if c.process.is_empty() || !is_browser_process(&c.process) {
            continue;
        }
        if is_browser_noise_host(&c.host) {
            continue;
        }
        // 已配置域名规则命中时优先归入该规则主域名
        let matched_cfg = config.domain_rules.iter().find(|r| {
            host_matches_domain(&c.host, &r.pattern, &r.match_type)
                || r.extra_domains
                    .iter()
                    .any(|e| host_matches_domain(&c.host, e, "DOMAIN-SUFFIX"))
        });

        let site_domain = matched_cfg
            .map(|r| normalize_domain(&r.pattern))
            .unwrap_or_else(|| canonical_site_domain(&c.host));
        if site_domain.is_empty() || is_browser_noise_host(&site_domain) {
            continue;
        }

        let preset = find_site_preset_for_domain(&site_domain);
        let from_fg = fg_primary
            .as_deref()
            .map(|fg| c.process.eq_ignore_ascii_case(fg))
            .unwrap_or(false);

        let entry = dom_map.entry(site_domain.clone()).or_insert_with(|| DomAcc {
            domain: site_domain.clone(),
            label: matched_cfg
                .map(|r| r.label.clone())
                .filter(|l| !l.is_empty())
                .or_else(|| preset.as_ref().map(|p| p.label.clone()))
                .unwrap_or_default(),
            count: 0,
            processes: Vec::new(),
            from_foreground: false,
            current_target: c.target.clone(),
            matched_rule: format_matched_rule(&c.rule, &c.rule_payload),
            preset_id: preset.as_ref().map(|p| p.id.clone()),
            preset_extra_count: preset.as_ref().map(|p| p.extra_domains.len()).unwrap_or(0),
        });
        entry.count += 1;
        entry.from_foreground |= from_fg;
        if !entry.processes.iter().any(|p| p.eq_ignore_ascii_case(&c.process)) {
            entry.processes.push(c.process.clone());
        }
    }

    let mut browser_sites: Vec<FlClashActiveDomain> = dom_map
        .into_values()
        .map(|acc| {
            let matched_rule_ref = config.domain_rules.iter().find(|r| {
                r.enabled
                    && (host_matches_domain(&acc.domain, &r.pattern, &r.match_type)
                        || r.extra_domains
                            .iter()
                            .any(|e| host_matches_domain(&acc.domain, e, "DOMAIN-SUFFIX")))
            });
            let configured_outlet = matched_rule_ref
                .map(|r| effective_rule_outlet(r.outlet.as_ref(), &r.target));
            let configured_target = matched_rule_ref.map(|r| {
                if let Some(ref o) = r.outlet {
                    o.display_target_mirror()
                } else {
                    effective_rule_target(config, &r.target).to_string()
                }
            });
            FlClashActiveDomain {
                domain: acc.domain,
                label: acc.label,
                connection_count: acc.count,
                processes: acc.processes,
                from_browser: true,
                from_foreground: acc.from_foreground,
                current_target: acc.current_target,
                matched_rule: acc.matched_rule,
                configured_target,
                configured_outlet,
                preset_id: acc.preset_id,
                preset_extra_count: acc.preset_extra_count,
            }
        })
        .collect();

    browser_sites.sort_by(|a, b| {
        b.from_foreground
            .cmp(&a.from_foreground)
            .then_with(|| b.preset_id.is_some().cmp(&a.preset_id.is_some()))
            .then_with(|| b.connection_count.cmp(&a.connection_count))
            .then_with(|| a.domain.cmp(&b.domain))
    });
    browser_sites.truncate(20);

    // 2. 按进程聚合应用，并收集各进程下最活跃的前 8 个子域名摘要
    struct AppAcc {
        process_name: String,
        count: usize,
        current_target: String,
        matched_rule: String,
        domain_counts: HashMap<String, (usize, String)>,
    }
    let mut app_map: HashMap<String, AppAcc> = HashMap::new();
    for c in conns {
        if c.process.is_empty() {
            continue;
        }
        let key = c.process.to_ascii_lowercase();
        let entry = app_map.entry(key).or_insert_with(|| AppAcc {
            process_name: c.process.clone(),
            count: 0,
            current_target: c.target.clone(),
            matched_rule: format_matched_rule(&c.rule, &c.rule_payload),
            domain_counts: HashMap::new(),
        });
        entry.count += 1;
        let norm_host = normalize_domain(&c.host);
        if !norm_host.is_empty()
            && norm_host.contains('.')
            && norm_host.parse::<std::net::IpAddr>().is_err()
        {
            let dom_entry = entry
                .domain_counts
                .entry(norm_host)
                .or_insert_with(|| (0, c.target.clone()));
            dom_entry.0 += 1;
        }
    }

    // 把最近前台应用（含最近非浏览器前台应用）纳入进程表，即使当前 0 连接也便于一键分流
    for candidate in recent_foreground.iter().take(2) {
        let key = candidate.to_ascii_lowercase();
        app_map.entry(key).or_insert_with(|| AppAcc {
            process_name: candidate.clone(),
            count: 0,
            current_target: config
                .app_rules
                .iter()
                .find(|r| r.enabled && r.process_name.eq_ignore_ascii_case(candidate))
                .map(|r| effective_rule_target(config, &r.target).to_string())
                .unwrap_or_else(|| "默认".into()),
            matched_rule: "最近前台应用".into(),
            domain_counts: HashMap::new(),
        });
    }

    let mut all_apps: Vec<FlClashActiveApp> = app_map
        .into_values()
        .map(|acc| {
            let matched_app_rule = config
                .app_rules
                .iter()
                .find(|r| r.enabled && r.process_name.eq_ignore_ascii_case(&acc.process_name));
            let configured_outlet = matched_app_rule
                .map(|r| effective_rule_outlet(r.outlet.as_ref(), &r.target));
            let configured_target = matched_app_rule.map(|r| {
                if let Some(ref o) = r.outlet {
                    o.display_target_mirror()
                } else {
                    effective_rule_target(config, &r.target).to_string()
                }
            });
            let is_browser = is_browser_process(&acc.process_name);
            let is_recent_foreground = if is_browser {
                fg_primary
                    .as_deref()
                    .map(|fg| acc.process_name.eq_ignore_ascii_case(fg))
                    .unwrap_or(false)
            } else {
                fg_non_browser
                    .as_deref()
                    .map(|fg| acc.process_name.eq_ignore_ascii_case(fg))
                    .unwrap_or(false)
            };
            let mut domains: Vec<FlClashAppDomainSummary> = acc
                .domain_counts
                .into_iter()
                .map(|(domain, (connection_count, current_target))| {
                    let matched_dom_rule = config.domain_rules.iter().find(|r| {
                        r.enabled
                            && (host_matches_domain(&domain, &r.pattern, &r.match_type)
                                || r.extra_domains
                                    .iter()
                                    .any(|e| host_matches_domain(&domain, e, "DOMAIN-SUFFIX")))
                    });
                    let configured_outlet = matched_dom_rule
                        .map(|r| effective_rule_outlet(r.outlet.as_ref(), &r.target));
                    let configured_target = matched_dom_rule.map(|r| {
                        if let Some(ref o) = r.outlet {
                            o.display_target_mirror()
                        } else {
                            effective_rule_target(config, &r.target).to_string()
                        }
                    });
                    FlClashAppDomainSummary {
                        domain,
                        connection_count,
                        current_target,
                        configured_target,
                        configured_outlet,
                    }
                })
                .collect();
            domains.sort_by(|a, b| {
                b.connection_count
                    .cmp(&a.connection_count)
                    .then_with(|| a.domain.cmp(&b.domain))
            });
            domains.truncate(24);

            FlClashActiveApp {
                is_browser,
                process_name: acc.process_name,
                connection_count: acc.count,
                current_target: acc.current_target,
                matched_rule: acc.matched_rule,
                configured_target,
                configured_outlet,
                is_recent_foreground,
                domains,
            }
        })
        .collect();

    all_apps.sort_by(|a, b| {
        b.is_recent_foreground
            .cmp(&a.is_recent_foreground)
            .then_with(|| b.connection_count.cmp(&a.connection_count))
            .then_with(|| a.process_name.cmp(&b.process_name))
    });
    all_apps.truncate(24);

    let mut other_apps: Vec<FlClashActiveApp> = all_apps
        .iter()
        .filter(|app| !app.is_browser)
        .cloned()
        .collect();
    other_apps.truncate(20);

    AggregatedConnections {
        browser_sites,
        other_apps,
        all_apps,
    }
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

/// 纯函数：从已聚合的浏览器连接中选出前台浏览器最值得展示的重点站点（优先命中已配置规则或内置重点站点预设）。
pub fn pick_active_browser_site_context(
    agg: &AggregatedConnections,
    recent_foreground: &[String],
    proxy_group_names: &[String],
    config: &FlClashRoutingConfig,
) -> Option<FlClashActiveSiteContext> {
    let fg = recent_foreground.first()?;
    if !is_browser_process(fg) {
        return None;
    }
    let site = agg
        .browser_sites
        .iter()
        .find(|s| s.from_foreground && (s.configured_target.is_some() || s.preset_id.is_some()))
        .or_else(|| {
            agg.browser_sites
                .iter()
                .find(|s| s.configured_target.is_some() || s.preset_id.is_some())
        })?;
    let mut available_targets: Vec<String> = if config.routing_mode == RoutingMode::Single {
        if let Some(ref primary) = config.primary_group {
            let p = primary.trim();
            if !p.is_empty() {
                vec![p.to_string()]
            } else {
                proxy_group_names
                    .iter()
                    .filter(|name| !is_builtin_outlet(name))
                    .take(1)
                    .cloned()
                    .collect()
            }
        } else {
            proxy_group_names
                .iter()
                .filter(|name| !is_builtin_outlet(name))
                .take(1)
                .cloned()
                .collect()
        }
    } else {
        proxy_group_names
            .iter()
            .filter(|name| name.as_str() != "REJECT" && name.as_str() != "GLOBAL")
            .cloned()
            .collect()
    };
    if !available_targets.iter().any(|t| t == "DIRECT") {
        available_targets.push("DIRECT".into());
    }
    available_targets.truncate(6);
    Some(FlClashActiveSiteContext {
        domain: site.domain.clone(),
        label: site.label.clone(),
        current_target: site
            .configured_target
            .clone()
            .unwrap_or_else(|| site.current_target.clone()),
        configured_target: site.configured_target.clone(),
        connection_count: site.connection_count,
        browser: fg.clone(),
        available_targets,
    })
}

// === TAURI_COMMANDS ===
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use crate::AppState;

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
            http,
            stream_http,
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

/// 启动后台本机回环 HTTP 规则源、前台窗口追踪与开机自动同步。
pub fn start(app: AppHandle) {
    // 0. 启动时确保固定总控配置 YAML 已存在（零硬编码，内容未变不重复写盘）
    if let (Some(app_state), Some(fc)) = (app.try_state::<AppState>(), app.try_state::<FlClashState>()) {
        let port = *fc.server_port.lock().unwrap_or_else(|e| e.into_inner());
        if let Err(err) = ensure_hub_config_file(app_state.store.root(), port) {
            crate::log_warn!("[flclash] 初始化固定总控配置失败：{err}");
        }
    }

    // 1. 启动回环 HTTP 规则源服务
    let server_app = app.clone();
    tauri::async_runtime::spawn(async move {
        run_rule_http_server(server_app).await;
    });

    // 2. 前台窗口进程追踪已合并至 desktop_features 的单一 SetWinEventHook 观察者（零轮询）。

    // 3. 启动后延迟 2 秒尝试与运行中的 FlClash 同步已挂载的 dhl_* 规则源与通用槽位
    let sync_app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        if let Some(fc) = sync_app.try_state::<FlClashState>() {
            let cfg = fc.config_snapshot();
            let discovery = discover_flclash_in_dir(&resolve_flclash_data_dir(
                cfg.flclash_data_dir.as_deref(),
            ));
            let pool = fc.get_proxy_pool(&discovery, false);
            let _ = reconcile_slots_with_controller(&fc.http, &discovery, &cfg, &pool, false).await;
            if let Ok(providers) = fetch_mounted_dhl_providers(&fc.http, &discovery).await {
                if !providers.is_empty() {
                    let mut synced = 0usize;
                    for name in &providers {
                        if reload_rule_provider(&fc.http, &discovery, name).await.is_ok() {
                            synced += 1;
                        }
                    }
                    crate::log_info!(
                        "[flclash] 启动自动同步完成：{synced}/{} 个动态规则集已刷新",
                        providers.len()
                    );
                }
            }
        }
    });

    // 4. 低频订阅健康巡检（启动 4 秒首查，此后每 4 分钟一次，仅告警签名变化时推送前端）
    let health_app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(4)).await;
        loop {
            if !health_app.state::<AppState>().running.load(Ordering::Relaxed) {
                break;
            }
            if let Some(fc) = health_app.try_state::<FlClashState>() {
                let snap = collect_routing_health_snapshot(&fc).await;
                emit_routing_health_if_changed(&health_app, &fc, &snap, false);
            }
            tokio::time::sleep(std::time::Duration::from_secs(240)).await;
        }
    });

    // 5. Mihomo `/logs?level=warning` 轻量长连接报错监控（空载 0% CPU + 断线指数退避 + 节流推送）
    let log_app = app.clone();
    tauri::async_runtime::spawn(async move {
        run_proxy_error_log_monitor(log_app).await;
    });
}

fn emit_routing_health_if_changed(
    app: &AppHandle,
    fc: &FlClashState,
    snap: &RoutingHealthSnapshot,
    force_emit: bool,
) {
    let next_sig = health_alert_signature(snap);
    let should_emit = {
        let mut prev_sig = fc.health_alert_sig.lock().unwrap_or_else(|e| e.into_inner());
        if force_emit || *prev_sig != next_sig {
            *prev_sig = next_sig;
            true
        } else {
            false
        }
    };
    *fc.last_health.lock().unwrap_or_else(|e| e.into_inner()) = Some(snap.clone());
    if should_emit {
        let _ = app.emit_to(crate::windows::BAR, ROUTING_HEALTH_EVENT, snap);
    }
}

async fn run_proxy_error_log_monitor(app: AppHandle) {
    let mut backoff_secs = 5u64;
    tokio::time::sleep(std::time::Duration::from_secs(3)).await;

    loop {
        if !app.state::<AppState>().running.load(Ordering::Relaxed) {
            break;
        }
        let Some(fc) = app.try_state::<FlClashState>() else {
            break;
        };
        let cfg = fc.config_snapshot();
        let discovery =
            discover_flclash_in_dir(&resolve_flclash_data_dir(cfg.flclash_data_dir.as_deref()));
        let Ok(url) = mihomo_url(&discovery, "/logs?level=warning") else {
            tokio::time::sleep(std::time::Duration::from_secs(backoff_secs)).await;
            backoff_secs = (backoff_secs * 2).min(120);
            continue;
        };

        let conn_started = std::time::Instant::now();
        let resp = match apply_auth(fc.stream_http.get(&url), &discovery).send().await {
            Ok(r) if r.status().is_success() => r,
            _ => {
                tokio::time::sleep(std::time::Duration::from_secs(backoff_secs)).await;
                backoff_secs = (backoff_secs * 2).min(120);
                continue;
            }
        };

        let mut resp = resp;
        let mut buf: Vec<u8> = Vec::with_capacity(2048);
        let mut last_emit_ms = 0u64;
        let mut last_alert_active = false;

        loop {
            if !app.state::<AppState>().running.load(Ordering::Relaxed) {
                return;
            }
            match resp.chunk().await {
                Ok(Some(chunk)) => {
                    if chunk.is_empty() {
                        continue;
                    }
                    // 防异常单行无限膨胀：超过 16KB 截断缓冲
                    if buf.len() + chunk.len() > 16 * 1024 {
                        buf.clear();
                    }
                    buf.extend_from_slice(&chunk);
                    let mut recorded_any = false;
                    while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
                        let line_bytes: Vec<u8> = buf.drain(..=pos).collect();
                        let line = String::from_utf8_lossy(&line_bytes);
                        if let Some((host, target, summary, fatal)) = parse_mihomo_log_line(&line) {
                            let now_ms = crate::flclash_traffic::now_unix_ms();
                            let added = fc
                                .error_monitor
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .record_proxy_error(now_ms, &host, &target, &summary, fatal);
                            if added {
                                recorded_any = true;
                            }
                        }
                    }
                    if recorded_any {
                        let now_ms = crate::flclash_traffic::now_unix_ms();
                        let active = fc
                            .error_monitor
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .snapshot(now_ms)
                            .2;
                        let toggled = active != last_alert_active;
                        if toggled || (active && now_ms.saturating_sub(last_emit_ms) >= 3_000) {
                            last_alert_active = active;
                            last_emit_ms = now_ms;
                            let snap = collect_routing_health_snapshot(&fc).await;
                            emit_routing_health_if_changed(&app, &fc, &snap, true);
                        }
                    }
                }
                Ok(None) | Err(_) => break,
            }
        }

        // 若稳定连接超过 15 秒才断开，重置退避时间
        if conn_started.elapsed().as_secs() >= 15 {
            backoff_secs = 5;
        } else {
            backoff_secs = (backoff_secs * 2).min(120);
        }
        tokio::time::sleep(std::time::Duration::from_secs(backoff_secs)).await;
    }
}

struct DownloadProbeGuard<'a>(&'a AtomicBool);

impl Drop for DownloadProbeGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// 通知按需探测当前系统停采或隐藏（零锁原子操作）。
pub fn notify_telemetry_idle(app: &AppHandle) {
    if let Some(fc) = app.try_state::<FlClashState>() {
        fc.last_high_net_ms.store(0, Ordering::Relaxed);
    }
}

/// 由现有 `telemetry.rs` 整机网速监测回调：低网速期间 0 次查询 FlClash，仅 >= 1.8 MB/s 时按需唤醒异步探测。
pub fn notify_telemetry_download_rate(app: &AppHandle, down_bps: u64, bar_active: bool) {
    if !bar_active {
        notify_telemetry_idle(app);
        return;
    }
    let Some(fc) = app.try_state::<FlClashState>() else {
        return;
    };
    let now_ms = crate::flclash_traffic::now_unix_ms();
    if down_bps >= crate::flclash_traffic::TELEMETRY_DOWNLOAD_SLEEP_BPS {
        fc.last_high_net_ms.store(now_ms, Ordering::Relaxed);
    }
    if down_bps < crate::flclash_traffic::TELEMETRY_DOWNLOAD_WAKE_BPS {
        return;
    }
    let last_fail = fc.last_probe_fail_ms.load(Ordering::Relaxed);
    if last_fail > 0 && now_ms.saturating_sub(last_fail) < 10_000 {
        return;
    }
    if fc
        .download_probe_running
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_ok()
    {
        let probe_app = app.clone();
        tauri::async_runtime::spawn(async move {
            run_on_demand_download_probe(probe_app).await;
        });
    }
}

async fn run_on_demand_download_probe(app: AppHandle) {
    let Some(fc) = app.try_state::<FlClashState>() else {
        return;
    };
    let _guard = DownloadProbeGuard(&fc.download_probe_running);
    let mut emitted_non_empty = false;
    let mut warmed_up = false;

    loop {
        if !app.state::<AppState>().running.load(Ordering::Relaxed) {
            break;
        }
        let cfg = fc.config_snapshot();
        let discovery =
            discover_flclash_in_dir(&resolve_flclash_data_dir(cfg.flclash_data_dir.as_deref()));
        if discovery.controller.is_none() {
            fc.last_probe_fail_ms
                .store(crate::flclash_traffic::now_unix_ms(), Ordering::Relaxed);
            break;
        }

        let samples = match fetch_raw_connections_with_traffic(&fc.http, &discovery).await {
            Ok((_, samples)) => samples,
            Err(_) => {
                fc.last_probe_fail_ms
                    .store(crate::flclash_traffic::now_unix_ms(), Ordering::Relaxed);
                break;
            }
        };

        let now_ms = crate::flclash_traffic::now_unix_ms();
        let snap = {
            let mut tracker = fc.download_tracker.lock().unwrap_or_else(|e| e.into_inner());
            tracker.ingest(&samples, now_ms)
        };

        if !snap.apps.is_empty() {
            emitted_non_empty = true;
            let _ = app.emit_to(
                crate::windows::BAR,
                crate::flclash_traffic::ACTIVE_DOWNLOADS_EVENT,
                &snap,
            );
        } else if emitted_non_empty {
            emitted_non_empty = false;
            let _ = app.emit_to(
                crate::windows::BAR,
                crate::flclash_traffic::ACTIVE_DOWNLOADS_EVENT,
                &snap,
            );
        }

        let last_high = fc.last_high_net_ms.load(Ordering::Relaxed);
        let idle_ms = if last_high == 0 {
            u64::MAX
        } else {
            now_ms.saturating_sub(last_high)
        };
        if warmed_up && snap.apps.is_empty() && idle_ms >= 3_000 {
            break;
        }

        // 首采仅建基线，1.2s 后完成第二拍即可算出真实增量速率
        let wait_ms = if !warmed_up || !snap.apps.is_empty() {
            1200
        } else {
            2000
        };
        warmed_up = true;
        tokio::time::sleep(std::time::Duration::from_millis(wait_ms)).await;
    }

    let reset_now = crate::flclash_traffic::now_unix_ms();
    let empty_snap = {
        let mut tracker = fc.download_tracker.lock().unwrap_or_else(|e| e.into_inner());
        tracker.reset(reset_now);
        tracker.snapshot()
    };
    if emitted_non_empty {
        let _ = app.emit_to(
            crate::windows::BAR,
            crate::flclash_traffic::ACTIVE_DOWNLOADS_EVENT,
            &empty_snap,
        );
    }
}

/// 极简异步 HTTP/1.1 规则源服务器，仅绑定 `127.0.0.1:<port>`。
async fn run_rule_http_server(app: AppHandle) {
    let port = {
        let Some(fc) = app.try_state::<FlClashState>() else {
            return;
        };
        let p = *fc.server_port.lock().unwrap_or_else(|e| e.into_inner());
        p
    };

    let listener = match TcpListener::bind(("127.0.0.1", port)).await {
        Ok(l) => l,
        Err(err) => {
            crate::log_warn!("[flclash] 规则源 HTTP 服务绑定 127.0.0.1:{port} 失败：{err}");
            if let Some(fc) = app.try_state::<FlClashState>() {
                fc.server_running.store(false, Ordering::Relaxed);
                *fc.server_error.lock().unwrap_or_else(|e| e.into_inner()) =
                    Some(format!("端口 {port} 已被占用或无权监听"));
            }
            return;
        }
    };

    if let Some(fc) = app.try_state::<FlClashState>() {
        fc.server_running.store(true, Ordering::Relaxed);
        *fc.server_error.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
    crate::log_info!("[flclash] 本机规则源 HTTP 服务已就绪：127.0.0.1:{port}");

    loop {
        let Ok((mut stream, _addr)) = listener.accept().await else {
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            continue;
        };
        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            let mut buf = [0u8; 2048];
            let Ok(Ok(n)) = tokio::time::timeout(
                std::time::Duration::from_secs(2),
                stream.read(&mut buf),
            )
            .await
            else {
                return;
            };
            if n == 0 {
                return;
            }
            let req = String::from_utf8_lossy(&buf[..n]);
            let first_line = req.lines().next().unwrap_or("");
            let mut parts = first_line.split_whitespace();
            let method = parts.next().unwrap_or("");
            let raw_path = parts.next().unwrap_or("");
            let path = raw_path.split('?').next().unwrap_or(raw_path);

            let response = if method == "GET" || method == "HEAD" {
                if path == "/flclash/proxies/all.yaml" {
                    let body = app_clone
                        .try_state::<FlClashState>()
                        .map(|fc| {
                            let cfg = fc.config_snapshot();
                            let disc = discover_flclash_in_dir(&resolve_flclash_data_dir(
                                cfg.flclash_data_dir.as_deref(),
                            ));
                            fc.get_proxy_pool(&disc, false).yaml
                        })
                        .unwrap_or_else(|| "proxies: []\n".into());
                    let content_len = body.len();
                    if method == "HEAD" {
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: text/yaml; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: {content_len}\r\nConnection: close\r\n\r\n"
                        )
                    } else {
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: text/yaml; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: {content_len}\r\nConnection: close\r\n\r\n{body}"
                        )
                    }
                } else if let Some((kind, slug)) = parse_rule_route(path) {
                    let body = app_clone
                        .try_state::<FlClashState>()
                        .map(|fc| render_classical_yaml(&fc.config_snapshot(), kind, slug))
                        .unwrap_or_else(|| format!("payload:\n  - {NOOP_DOMAIN_RULE}\n"));
                    let content_len = body.len();
                    if method == "HEAD" {
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: text/yaml; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: {content_len}\r\nConnection: close\r\n\r\n"
                        )
                    } else {
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: text/yaml; charset=utf-8\r\nCache-Control: no-store\r\nContent-Length: {content_len}\r\nConnection: close\r\n\r\n{body}"
                        )
                    }
                } else {
                    "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: 9\r\nConnection: close\r\n\r\nNot Found".to_string()
                }
            } else {
                "HTTP/1.1 405 Method Not Allowed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    .to_string()
            };

            let _ = stream.write_all(response.as_bytes()).await;
            let _ = stream.shutdown().await;
        });
    }
}

fn parse_rule_route(path: &str) -> Option<(&str, &str)> {
    let rest = path.strip_prefix("/flclash/rules/")?;
    let (kind, file) = rest.split_once('/')?;
    if !matches!(kind, "dom" | "dom-exact" | "dom-p3" | "dom-p2" | "dom-p1" | "app") {
        return None;
    }
    let slug = file.strip_suffix(".yaml")?;
    if slug.len() != 8 || !slug.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some((kind, slug))
}

#[cfg(windows)]
pub(crate) fn process_name_for_pid(pid: u32) -> Option<String> {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };

    if pid == 0 || pid == std::process::id() {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = vec![0u16; 512];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
        .is_ok();
        let _ = CloseHandle(handle);
        if !ok || len == 0 {
            return None;
        }
        let full = String::from_utf16_lossy(&buf[..len as usize]);
        let name = normalize_process_name(&full);
        if name.is_empty() {
            None
        } else {
            Some(name)
        }
    }
}

fn mihomo_url(discovery: &FlClashDiscovery, path: &str) -> Result<String, String> {
    let ctrl = discovery
        .controller
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "未检测到 FlClash 控制接口地址（external-controller）".to_string())?;
    Ok(format!("http://{ctrl}{path}"))
}

fn apply_auth(
    req: reqwest::RequestBuilder,
    discovery: &FlClashDiscovery,
) -> reqwest::RequestBuilder {
    if let Some(ref secret) = discovery.secret {
        if !secret.is_empty() {
            return req.header("Authorization", format!("Bearer {secret}"));
        }
    }
    req
}

async fn fetch_mihomo_version(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
) -> Result<String, String> {
    let url = mihomo_url(discovery, "/version")?;
    let resp = apply_auth(client.get(&url), discovery)
        .send()
        .await
        .map_err(|_| "无法连接 FlClash 内核接口，请确认 FlClash 正在运行".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("FlClash 控制接口返回状态 {}", resp.status().as_u16()));
    }
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|_| "FlClash 版本响应格式无效".to_string())?;
    Ok(val
        .get("version")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown")
        .to_string())
}

fn percent_encode_path_segment(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for byte in input.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn default_builtin_groups() -> Vec<FlClashProxyGroup> {
    vec![
        FlClashProxyGroup {
            name: "DIRECT".into(),
            group_type: "Direct".into(),
            now: Some("直连".into()),
            is_builtin: true,
            is_preferred: true,
            alive_nodes: 1,
            total_nodes: 1,
            now_alive: Some(true),
            is_selectable_outlet: false,
        },
        FlClashProxyGroup {
            name: "REJECT".into(),
            group_type: "Reject".into(),
            now: Some("拒绝".into()),
            is_builtin: true,
            is_preferred: true,
            alive_nodes: 0,
            total_nodes: 0,
            now_alive: Some(true),
            is_selectable_outlet: false,
        },
    ]
}

async fn fetch_proxy_groups_detailed(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
) -> Result<(Vec<FlClashProxyGroup>, Vec<RawProxyGroupDetail>), String> {
    let url = mihomo_url(discovery, "/proxies")?;
    let resp = apply_auth(client.get(&url), discovery)
        .send()
        .await
        .map_err(|_| "无法读取策略组列表".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("读取策略组失败（HTTP {}）", resp.status().as_u16()));
    }
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|_| "策略组响应格式无效".to_string())?;

    let mut custom_selectors = Vec::new();
    let mut other_groups = Vec::new();
    let mut global_group = None;
    let mut details = Vec::new();

    if let Some(proxies) = val.get("proxies").and_then(|v| v.as_object()) {
        for (name, item) in proxies {
            let gtype = item
                .get("type")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            if !matches!(gtype, "Selector" | "URLTest" | "Fallback" | "LoadBalance") {
                continue;
            }
            let now = item.get("now").and_then(|v| v.as_str()).map(str::to_string);
            let now_alive = now
                .as_deref()
                .and_then(|n| proxies.get(n))
                .and_then(|p| p.get("alive"))
                .and_then(|v| v.as_bool())
                .or_else(|| item.get("alive").and_then(|v| v.as_bool()));

            let all_nodes: Vec<String> = item
                .get("all")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();

            let real_nodes: Vec<&String> = all_nodes
                .iter()
                .filter(|n| !is_direct_or_reject(n))
                .collect();
            let total_nodes = real_nodes.len();
            let alive_nodes = real_nodes
                .iter()
                .filter(|n| {
                    proxies
                        .get(n.as_str())
                        .and_then(|p| p.get("alive"))
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false)
                })
                .count();

            let is_builtin = name == "GLOBAL";
            let is_preferred = gtype == "Selector" && !is_builtin;
            let group = FlClashProxyGroup {
                name: name.clone(),
                group_type: gtype.to_string(),
                now: now.clone(),
                is_builtin,
                is_preferred,
                alive_nodes,
                total_nodes,
                now_alive,
                is_selectable_outlet: !is_builtin,
            };
            details.push(RawProxyGroupDetail {
                name: name.clone(),
                group_type: gtype.to_string(),
                now,
                now_alive,
                all_nodes,
                alive_nodes,
                total_nodes,
                is_builtin,
                is_preferred,
            });
            if is_builtin {
                global_group = Some(group);
            } else if gtype == "Selector" {
                custom_selectors.push(group);
            } else {
                other_groups.push(group);
            }
        }
    }

    // 较短的自定义 Selector 排最前面，其次按名称排序
    custom_selectors.sort_by(|a, b| {
        a.name
            .chars()
            .count()
            .cmp(&b.name.chars().count())
            .then_with(|| a.name.cmp(&b.name))
    });
    other_groups.sort_by(|a, b| a.name.cmp(&b.name));

    let mut out = Vec::new();
    out.extend(custom_selectors);
    out.extend(default_builtin_groups());
    out.extend(other_groups);
    if let Some(g) = global_group {
        out.push(g);
    }
    Ok((out, details))
}

async fn fetch_proxy_groups(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
) -> Result<Vec<FlClashProxyGroup>, String> {
    fetch_proxy_groups_detailed(client, discovery)
        .await
        .map(|(groups, _)| groups)
}

async fn fetch_proxy_providers_detailed(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
) -> Result<Vec<RawProxyProviderDetail>, String> {
    let url = mihomo_url(discovery, "/providers/proxies")?;
    let resp = apply_auth(client.get(&url), discovery)
        .send()
        .await
        .map_err(|_| "无法读取订阅列表".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("读取订阅列表失败（HTTP {}）", resp.status().as_u16()));
    }
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|_| "订阅列表响应格式无效".to_string())?;

    let mut out = Vec::new();
    if let Some(providers) = val.get("providers").and_then(|v| v.as_object()) {
        for (name, item) in providers {
            let vehicle_type = item
                .get("vehicleType")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            let subscription_info = item
                .get("subscriptionInfo")
                .and_then(parse_subscription_info_value);
            let mut node_names = Vec::new();
            let mut alive_nodes = 0usize;
            let mut total_nodes = 0usize;
            if let Some(arr) = item.get("proxies").and_then(|v| v.as_array()) {
                for p in arr {
                    if let Some(n) = p.get("name").and_then(|v| v.as_str()) {
                        node_names.push(n.to_string());
                        if !is_direct_or_reject(n) {
                            total_nodes += 1;
                            if p.get("alive").and_then(|v| v.as_bool()).unwrap_or(false) {
                                alive_nodes += 1;
                            }
                        }
                    }
                }
            }
            out.push(RawProxyProviderDetail {
                name: name.clone(),
                vehicle_type,
                subscription_info,
                node_names,
                alive_nodes,
                total_nodes,
            });
        }
    }
    Ok(out)
}

async fn test_group_delay_api(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
    group_name: &str,
) -> Result<(), String> {
    let encoded = percent_encode_path_segment(group_name.trim());
    let path = format!("/group/{encoded}/delay?url=http://www.gstatic.com/generate_204&timeout=3000");
    let url = mihomo_url(discovery, &path)?;
    let resp = apply_auth(client.get(&url), discovery)
        .timeout(std::time::Duration::from_secs(5))
        .send()
        .await
        .map_err(|_| format!("测速「{group_name}」失败"))?;
    if !resp.status().is_success() {
        return Err(format!("测速「{group_name}」返回状态 {}", resp.status().as_u16()));
    }
    Ok(())
}

/// 读取运行态 `/proxies` 返回的节点存活/延迟表以及各通用槽位当前选中的节点与候选列表。
async fn fetch_runtime_proxies_state(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
) -> Result<
    (
        HashMap<String, (Option<bool>, Option<u32>)>,
        HashMap<String, (Option<String>, HashSet<String>)>,
        bool,
    ),
    String,
> {
    let url = mihomo_url(discovery, "/proxies")?;
    let resp = apply_auth(client.get(&url), discovery)
        .send()
        .await
        .map_err(|_| "无法读取策略组状态".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("读取策略组状态失败（HTTP {}）", resp.status().as_u16()));
    }
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|_| "策略组状态响应格式无效".to_string())?;

    let mut nodes: HashMap<String, (Option<bool>, Option<u32>)> = HashMap::new();
    let mut slots: HashMap<String, (Option<String>, HashSet<String>)> = HashMap::new();
    let mut has_default = false;

    if let Some(proxies) = val.get("proxies").and_then(|v| v.as_object()) {
        for (name, item) in proxies {
            let alive = item.get("alive").and_then(|v| v.as_bool());
            let delay_ms = item
                .get("history")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.last())
                .and_then(|h| h.get("delay"))
                .and_then(|v| v.as_u64())
                .filter(|&d| d > 0 && d <= u32::MAX as u64)
                .map(|d| d as u32);
            nodes.insert(name.clone(), (alive, delay_ms));

            if is_universal_slot_name(name) {
                if name == DEFAULT_OUTLET_GROUP {
                    has_default = true;
                }
                let now = item.get("now").and_then(|v| v.as_str()).map(str::to_string);
                let all_set: HashSet<String> = item
                    .get("all")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                slots.insert(name.clone(), (now, all_set));
            }
        }
    }
    Ok((nodes, slots, has_default))
}

async fn reload_universal_proxy_provider(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
) -> Result<(), String> {
    let url = mihomo_url(
        discovery,
        &format!("/providers/proxies/{UNIVERSAL_PROVIDER_NAME}"),
    )?;
    let resp = apply_auth(client.put(&url), discovery)
        .timeout(std::time::Duration::from_secs(6))
        .send()
        .await
        .map_err(|_| "热更新聚合节点池失败".to_string())?;
    if resp.status().is_success() {
        Ok(())
    } else {
        Err(format!(
            "热更新聚合节点池返回状态 {}",
            resp.status().as_u16()
        ))
    }
}

async fn switch_proxy_selector(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
    selector_name: &str,
    target_node: &str,
) -> Result<(), String> {
    let encoded = percent_encode_path_segment(selector_name.trim());
    let url = mihomo_url(discovery, &format!("/proxies/{encoded}"))?;
    let payload = serde_json::json!({ "name": target_node });
    let resp = apply_auth(client.put(&url), discovery)
        .json(&payload)
        .send()
        .await
        .map_err(|_| format!("热切换槽位 {selector_name} 失败"))?;
    if resp.status().is_success() {
        Ok(())
    } else {
        Err(format!(
            "热切换槽位 {selector_name} 返回状态 {}",
            resp.status().as_u16()
        ))
    }
}

/// 运行态槽位对账：确保 `dhl_default` 与全部占用 `dhl_slot_XX` 精确指向目标内核节点（支持热更新节点池）。
async fn reconcile_slots_with_controller(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
    config: &FlClashRoutingConfig,
    pool: &ProxyPoolSnapshot,
    force_provider_reload: bool,
) -> (bool, usize, HashMap<String, (Option<bool>, Option<u32>)>, bool) {
    let mut reloaded_pool = false;
    if force_provider_reload {
        if reload_universal_proxy_provider(client, discovery).await.is_ok() {
            reloaded_pool = true;
        }
    }

    let Ok((mut runtime_nodes, mut slots, has_default)) =
        fetch_runtime_proxies_state(client, discovery).await
    else {
        return (false, 0, HashMap::new(), reloaded_pool);
    };
    if !has_default {
        return (false, 0, runtime_nodes, reloaded_pool);
    }

    let mut cfg_copy = config.clone();
    let sync = sync_slot_bindings(&mut cfg_copy);
    let default_res = resolve_default_outlet_node(
        &cfg_copy,
        &discovery.all_profiles,
        discovery.current_profile_id.as_deref(),
        pool,
        &runtime_nodes,
    );

    let mut desired: Vec<(String, String)> = Vec::with_capacity(1 + sync.active_assignments.len());
    if let Some(ref node) = default_res.kernel_node {
        desired.push((DEFAULT_OUTLET_GROUP.to_string(), node.clone()));
    }
    for (slot_name, _key, spec) in &sync.active_assignments {
        let resolved = resolve_outlet_to_kernel_node(
            spec,
            &default_res,
            &discovery.all_profiles,
            pool,
            &runtime_nodes,
        );
        if let Some(ref node) = resolved.kernel_node {
            desired.push((slot_name.clone(), node.clone()));
        }
    }

    // 若目标节点尚未进入槽位候选集合，自动触发一次节点池热更新后再重读
    let missing_any = desired.iter().any(|(slot, node)| {
        slots
            .get(slot)
            .map(|(_, all)| !all.contains(node))
            .unwrap_or(true)
    });
    if missing_any && !reloaded_pool {
        if reload_universal_proxy_provider(client, discovery).await.is_ok() {
            reloaded_pool = true;
            if let Ok((rn2, sl2, _)) = fetch_runtime_proxies_state(client, discovery).await {
                runtime_nodes = rn2;
                slots = sl2;
            }
        }
    }

    let mut to_switch: Vec<(String, String)> = Vec::new();
    for (slot, target_node) in desired {
        let Some((cur_now, all_set)) = slots.get(&slot) else {
            continue;
        };
        if !all_set.contains(&target_node) {
            continue;
        }
        if cur_now.as_deref() != Some(target_node.as_str()) {
            to_switch.push((slot, target_node));
        }
    }

    let mut switched = 0usize;
    for (slot, target) in &to_switch {
        if switch_proxy_selector(client, discovery, slot, target)
            .await
            .is_ok()
        {
            switched += 1;
        }
    }

    (true, switched, runtime_nodes, reloaded_pool)
}

async fn collect_routing_health_snapshot(fc: &FlClashState) -> RoutingHealthSnapshot {
    let cfg = fc.config_snapshot();
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(cfg.flclash_data_dir.as_deref()));
    let pool = fc.get_proxy_pool(&discovery, false);
    let (version_res, groups_res, providers_res, mounted_res, runtime_res) = tokio::join!(
        fetch_mihomo_version(&fc.http, &discovery),
        fetch_proxy_groups_detailed(&fc.http, &discovery),
        fetch_proxy_providers_detailed(&fc.http, &discovery),
        fetch_mounted_dhl_providers(&fc.http, &discovery),
        fetch_runtime_proxies_state(&fc.http, &discovery)
    );
    let (connected, ctrl_err) = match version_res {
        Ok(_) => (true, None),
        Err(err) => (false, Some(err)),
    };
    let groups_detail = groups_res.map(|(_, d)| d).unwrap_or_default();
    let providers_detail = providers_res.unwrap_or_default();
    let mounted = mounted_res.unwrap_or_default();
    let tiered_dom_mounted = has_tiered_dom_providers(&mounted);
    let (runtime_nodes, _, has_default_slot) = runtime_res.unwrap_or_default();
    let universal_mounted = has_default_slot
        && providers_detail
            .iter()
            .any(|p| p.name == UNIVERSAL_PROVIDER_NAME);
    let now_ms = crate::flclash_traffic::now_unix_ms();
    let (recent_errors, window_count, active) = fc
        .error_monitor
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .snapshot(now_ms);
    let mut health = evaluate_routing_health(
        &cfg,
        connected,
        ctrl_err,
        &groups_detail,
        &providers_detail,
        discovery.profile_subscription_info.as_ref(),
        recent_errors,
        window_count,
        active,
        now_ms,
    );
    let _ = build_profile_catalog_and_augment_health(
        &cfg,
        &discovery,
        &pool,
        &runtime_nodes,
        &mut health,
        universal_mounted,
        tiered_dom_mounted,
        now_ms,
    );
    health
}

async fn reload_all_dhl_providers_inner(
    fc: &FlClashState,
    discovery: &FlClashDiscovery,
) -> (Vec<String>, bool) {
    let mounted = fetch_mounted_dhl_providers(&fc.http, discovery)
        .await
        .unwrap_or_default();
    if mounted.is_empty() {
        return (Vec::new(), true);
    }
    let mut reloaded = Vec::new();
    for name in &mounted {
        if reload_rule_provider(&fc.http, discovery, name).await.is_ok() {
            reloaded.push(name.clone());
        }
    }
    (reloaded, false)
}

async fn fetch_mounted_dhl_providers(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
) -> Result<Vec<String>, String> {
    let url = mihomo_url(discovery, "/providers/rules")?;
    let resp = apply_auth(client.get(&url), discovery)
        .send()
        .await
        .map_err(|_| "无法读取规则集挂载状态".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("读取规则集失败（HTTP {}）", resp.status().as_u16()));
    }
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|_| "规则集响应格式无效".to_string())?;
    let mut names = Vec::new();
    if let Some(providers) = val.get("providers").and_then(|v| v.as_object()) {
        for key in providers.keys() {
            if key.starts_with("dhl_dom_") || key.starts_with("dhl_app_") {
                names.push(key.clone());
            }
        }
    }
    names.sort();
    Ok(names)
}

async fn fetch_raw_connections_with_traffic(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
) -> Result<(Vec<RawConnection>, Vec<crate::flclash_traffic::FlowConnectionSample>), String> {
    let url = mihomo_url(discovery, "/connections")?;
    let resp = apply_auth(client.get(&url), discovery)
        .send()
        .await
        .map_err(|_| "无法读取活跃连接".to_string())?;
    if !resp.status().is_success() {
        return Err(format!("读取活跃连接失败（HTTP {}）", resp.status().as_u16()));
    }
    let val: serde_json::Value = resp
        .json()
        .await
        .map_err(|_| "活跃连接响应格式无效".to_string())?;

    let mut out = Vec::new();
    let mut samples = Vec::new();
    if let Some(arr) = val.get("connections").and_then(|v| v.as_array()) {
        for item in arr {
            let id = item
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            let meta = item.get("metadata");
            let host = meta
                .and_then(|m| m.get("host"))
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .trim()
                .to_string();
            let dest_ip = meta
                .and_then(|m| m.get("destinationIP"))
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .trim()
                .to_string();
            let network = meta
                .and_then(|m| m.get("network"))
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .trim()
                .to_string();
            let process = meta
                .and_then(|m| m.get("process"))
                .and_then(|v| v.as_str())
                .map(normalize_process_name)
                .unwrap_or_default();
            let rule = item
                .get("rule")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            let rule_payload = item
                .get("rulePayload")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            // Mihomo chains 从末端节点到最外层策略组；若外层为通用逻辑槽则还原为友好「配置 · 节点」展示
            let chains_vec: Vec<&str> = item
                .get("chains")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|v| v.as_str()).collect())
                .unwrap_or_default();
            let raw_outer = chains_vec.last().copied().unwrap_or("DIRECT");
            let raw_inner = chains_vec.first().copied().unwrap_or(raw_outer);
            let target = if is_universal_slot_name(raw_outer) {
                if raw_inner.eq_ignore_ascii_case("DIRECT") {
                    "DIRECT".to_string()
                } else if raw_inner.eq_ignore_ascii_case("REJECT") {
                    "REJECT".to_string()
                } else if let Some(rest) = raw_inner.strip_prefix('[') {
                    if let Some((prefix, node)) = rest.split_once("] ") {
                        format!("{prefix} · {node}")
                    } else {
                        raw_inner.to_string()
                    }
                } else {
                    raw_inner.to_string()
                }
            } else {
                raw_outer.to_string()
            };
            let upload_opt = item.get("upload").and_then(|v| v.as_u64());
            let download_opt = item.get("download").and_then(|v| v.as_u64());
            let sample_host = if host.is_empty() { dest_ip } else { host.clone() };
            samples.push(crate::flclash_traffic::FlowConnectionSample {
                id: id.clone(),
                host: sample_host,
                process: process.clone(),
                network,
                rule: rule.clone(),
                rule_payload: rule_payload.clone(),
                target: target.clone(),
                upload: upload_opt.unwrap_or(0),
                download: download_opt.unwrap_or(0),
                has_byte_fields: upload_opt.is_some() || download_opt.is_some(),
            });
            out.push(RawConnection {
                id,
                host,
                process,
                rule,
                rule_payload,
                target,
            });
        }
    }
    Ok((out, samples))
}

async fn fetch_raw_connections(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
) -> Result<Vec<RawConnection>, String> {
    fetch_raw_connections_with_traffic(client, discovery)
        .await
        .map(|(raw, _)| raw)
}

async fn reload_rule_provider(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
    name: &str,
) -> Result<(), String> {
    let url = mihomo_url(discovery, &format!("/providers/rules/{name}"))?;
    let resp = apply_auth(client.put(&url), discovery)
        .send()
        .await
        .map_err(|_| format!("热重载规则集 {name} 失败"))?;
    if resp.status().is_success() {
        Ok(())
    } else {
        Err(format!(
            "热重载规则集 {name} 返回状态 {}",
            resp.status().as_u16()
        ))
    }
}

async fn close_connection(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
    conn_id: &str,
) -> bool {
    let Ok(url) = mihomo_url(discovery, &format!("/connections/{conn_id}")) else {
        return false;
    };
    match apply_auth(client.delete(&url), discovery).send().await {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    }
}

/// 持久化配置 + 通知受影响出口对应的 rule-provider 热重载 + 断开匹配的活跃连接。
async fn sync_after_mutation(
    fc: &FlClashState,
    discovery: &FlClashDiscovery,
    kind: &str,
    affected_targets: &[String],
    match_domains: &[String],
    match_process: Option<&str>,
) -> (Vec<String>, usize, bool) {
    // 1. 先对账并热切通用槽位节点，确保后续重载规则源与断开旧连接后新连接立刻命中新节点
    let pool = fc.get_proxy_pool(discovery, false);
    let _ = reconcile_slots_with_controller(&fc.http, discovery, &fc.config_snapshot(), &pool, false).await;

    let mounted = fetch_mounted_dhl_providers(&fc.http, discovery)
        .await
        .unwrap_or_default();
    let mounted_set: HashSet<String> = mounted.into_iter().collect();
    let universal_mounted = mounted_set.contains(&provider_name(kind, DEFAULT_OUTLET_GROUP));

    let mut reloaded = Vec::new();
    let mut needs_reload = mounted_set.is_empty();

    for target in affected_targets {
        if universal_mounted && !(is_universal_slot_name(target) || is_direct_or_reject(target)) {
            continue;
        }
        if kind == "dom" {
            let base_pname = provider_name("dom", target);
            if !mounted_set.contains(&base_pname) {
                needs_reload = true;
            }
            for tier_kind in DOMAIN_TIER_KINDS {
                let pname = provider_name(tier_kind, target);
                if mounted_set.contains(&pname)
                    && reload_rule_provider(&fc.http, discovery, &pname).await.is_ok()
                {
                    reloaded.push(pname);
                }
            }
        } else {
            let pname = provider_name(kind, target);
            if mounted_set.contains(&pname) {
                if reload_rule_provider(&fc.http, discovery, &pname).await.is_ok() {
                    reloaded.push(pname);
                }
            } else {
                needs_reload = true;
            }
        }
    }

    // 断开匹配的旧连接，让新出口立刻生效
    let mut closed = 0usize;
    if let Ok(conns) = fetch_raw_connections(&fc.http, discovery).await {
        for c in conns {
            let matched = if let Some(proc_name) = match_process {
                !c.process.is_empty() && c.process.eq_ignore_ascii_case(proc_name)
            } else if !match_domains.is_empty() && !c.host.is_empty() {
                match_domains
                    .iter()
                    .any(|d| host_matches_domain(&c.host, d, "DOMAIN-SUFFIX"))
            } else {
                false
            };
            if matched && close_connection(&fc.http, discovery, &c.id).await {
                closed += 1;
            }
        }
    }

    (reloaded, closed, needs_reload)
}

fn persist_routing_config(
    app_state: &AppState,
    fc: &FlClashState,
    next: FlClashRoutingConfig,
) -> Result<FlClashRoutingConfig, String> {
    app_state.store.write(ROUTING_FILE, &next)?;
    *fc.config.lock().unwrap_or_else(|e| e.into_inner()) = next.clone();
    Ok(next)
}

#[tauri::command]
pub async fn flclash_get_active_site_context(
    fc: State<'_, FlClashState>,
) -> Result<Option<FlClashActiveSiteContext>, String> {
    let recent_fg = fc.recent_foreground_snapshot();
    // 非浏览器前台时 0 次 HTTP 查询直接返回，零额外开销
    let Some(first_fg) = recent_fg.first() else {
        return Ok(None);
    };
    if !is_browser_process(first_fg) {
        return Ok(None);
    }
    let config = fc.config_snapshot();
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(config.flclash_data_dir.as_deref()));
    let (groups_res, conns_res) = tokio::join!(
        fetch_proxy_groups(&fc.http, &discovery),
        fetch_raw_connections(&fc.http, &discovery)
    );
    let Ok(raw_conns) = conns_res else {
        return Ok(None);
    };
    let group_names: Vec<String> = groups_res
        .unwrap_or_default()
        .into_iter()
        .map(|g| g.name)
        .collect();
    let agg = aggregate_connections(&raw_conns, &config, &recent_fg);
    Ok(pick_active_browser_site_context(
        &agg,
        &recent_fg,
        &group_names,
        &config,
    ))
}

#[tauri::command]
pub async fn flclash_get_snapshot(
    app: AppHandle,
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
) -> Result<FlClashSnapshot, String> {
    let config = fc.config_snapshot();
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(config.flclash_data_dir.as_deref()));
    let recent_fg = fc.recent_foreground_snapshot();
    let server_running = fc.server_running.load(Ordering::Relaxed);
    let server_port = *fc.server_port.lock().unwrap_or_else(|e| e.into_inner());
    let server_error = fc
        .server_error
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();

    let pool = fc.get_proxy_pool(&discovery, false);
    let (version_res, groups_res, providers_res, proxy_providers_res, conns_res, runtime_res) = tokio::join!(
        fetch_mihomo_version(&fc.http, &discovery),
        fetch_proxy_groups_detailed(&fc.http, &discovery),
        fetch_mounted_dhl_providers(&fc.http, &discovery),
        fetch_proxy_providers_detailed(&fc.http, &discovery),
        fetch_raw_connections_with_traffic(&fc.http, &discovery),
        fetch_runtime_proxies_state(&fc.http, &discovery)
    );

    let (connected, mihomo_version, error) = match version_res {
        Ok(v) => (true, Some(v), None),
        Err(err) => (false, None, Some(err)),
    };

    let (proxy_groups, groups_detail) = groups_res.unwrap_or_else(|_| (default_builtin_groups(), Vec::new()));
    let providers_detail = proxy_providers_res.unwrap_or_default();
    let (runtime_nodes, _, has_default_slot) = runtime_res.unwrap_or_default();
    let universal_pool_mounted = has_default_slot
        && providers_detail
            .iter()
            .any(|p| p.name == UNIVERSAL_PROVIDER_NAME);

    if universal_pool_mounted {
        let _ = reconcile_slots_with_controller(&fc.http, &discovery, &config, &pool, false).await;
    }

    let now_ms = crate::flclash_traffic::now_unix_ms();
    let (recent_errors, window_count, err_active) = fc
        .error_monitor
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .snapshot(now_ms);
    let mut health = evaluate_routing_health(
        &config,
        connected,
        error.clone(),
        &groups_detail,
        &providers_detail,
        discovery.profile_subscription_info.as_ref(),
        recent_errors,
        window_count,
        err_active,
        now_ms,
    );
    let mounted = providers_res.unwrap_or_default();
    let tiered_dom_mounted = has_tiered_dom_providers(&mounted);
    let (profiles, slot_assignments, default_resolved) = build_profile_catalog_and_augment_health(
        &config,
        &discovery,
        &pool,
        &runtime_nodes,
        &mut health,
        universal_pool_mounted,
        tiered_dom_mounted,
        now_ms,
    );
    emit_routing_health_if_changed(&app, &fc, &health, false);

    let (raw_conns, traffic_samples) = conns_res.unwrap_or_default();
    if !traffic_samples.is_empty() {
        {
            let mut ledger = fc.traffic.lock().unwrap_or_else(|e| e.into_inner());
            if ledger.is_recording() {
                ledger.ingest(&traffic_samples, now_ms);
            }
        }
        let mut tracker = fc.download_tracker.lock().unwrap_or_else(|e| e.into_inner());
        let _ = tracker.ingest(&traffic_samples, now_ms);
    }
    let agg = aggregate_connections(&raw_conns, &config, &recent_fg);

    Ok(FlClashSnapshot {
        connected,
        mihomo_version,
        controller: discovery.controller.clone(),
        active_profile_id: discovery.current_profile_id.clone(),
        active_profile_label: discovery.active_profile_label.clone(),
        active_profile_has_script: discovery.active_profile_has_script,
        script_path: discovery
            .script_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
        script_has_hook: discovery.script_has_hook,
        script_has_universal_hook: discovery.script_has_universal_hook,
        script_has_tiered_dom_hook: discovery.script_has_tiered_dom_hook,
        universal_pool_mounted,
        tiered_dom_mounted,
        hub_config_path: Some(
            app_state
                .store
                .root()
                .join(HUB_CONFIG_FILE)
                .to_string_lossy()
                .into_owned(),
        ),
        backup_exists: discovery.backup_exists,
        hook_mounted: !mounted.is_empty(),
        mounted_provider_count: mounted.len(),
        rule_server_running: server_running,
        rule_server_port: server_port,
        rule_server_error: server_error,
        recent_foreground_app: recent_fg.first().cloned(),
        proxy_groups,
        profiles,
        slot_assignments,
        slot_capacity: SLOT_COUNT,
        default_resolved_node: default_resolved.display_node,
        domain_rule_overlaps: analyze_domain_rule_overlaps(&config),
        browser_sites: agg.browser_sites.clone(),
        other_apps: agg.other_apps,
        active_domains: agg.browser_sites,
        active_apps: agg.all_apps,
        config,
        presets: builtin_site_presets(),
        health,
        error,
    })
}

#[tauri::command]
pub async fn flclash_set_routing_mode(
    app: AppHandle,
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
    mode: RoutingMode,
    primary_group: Option<String>,
) -> Result<FlClashMutationResult, String> {
    let mut next = fc.config_snapshot();
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(next.flclash_data_dir.as_deref()));
    let cleaned_primary = primary_group
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| next.primary_group.clone());

    if mode == RoutingMode::Single
        && cleaned_primary.is_none()
        && next.default_outlet.is_none()
        && discovery.all_profiles.is_empty()
    {
        return Err("单出口模式请先选择一个默认出口".into());
    }

    next.routing_mode = mode;
    next.primary_group = cleaned_primary.clone();
    let persisted = persist_routing_config(&app_state, &fc, next)?;

    let pool = fc.get_proxy_pool(&discovery, false);
    let _ = reconcile_slots_with_controller(&fc.http, &discovery, &persisted, &pool, false).await;
    let (reloaded, needs_reload) = reload_all_dhl_providers_inner(&fc, &discovery).await;

    // 断开非 DIRECT/REJECT 的旧活跃连接，让新模式立即生效
    let mut closed = 0usize;
    if let Ok(conns) = fetch_raw_connections(&fc.http, &discovery).await {
        for c in conns {
            if !is_direct_or_reject(&c.target) && close_connection(&fc.http, &discovery, &c.id).await {
                closed += 1;
            }
        }
    }

    let health = collect_routing_health_snapshot(&fc).await;
    emit_routing_health_if_changed(&app, &fc, &health, true);

    let single_label = persisted
        .default_outlet
        .as_ref()
        .map(RouteOutletSpec::display_target_mirror)
        .or_else(|| cleaned_primary.clone())
        .unwrap_or_else(|| "默认出口".into());
    let message = match mode {
        RoutingMode::Single => format!(
            "已切为单出口 · 全走「{single_label}」{}",
            if closed > 0 { format!("（重连 {closed} 条）") } else { String::new() }
        ),
        RoutingMode::Multi => format!(
            "已切回多配置分流{}",
            if closed > 0 { format!("（重连 {closed} 条）") } else { String::new() }
        ),
    };

    Ok(FlClashMutationResult {
        config: persisted,
        reloaded_providers: reloaded,
        closed_connections: closed,
        needs_flclash_reload: needs_reload,
        message,
    })
}

#[tauri::command]
pub async fn flclash_migrate_target(
    app: AppHandle,
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
    from_targets: Vec<String>,
    to_target: String,
    switch_to_single: Option<bool>,
) -> Result<FlClashMutationResult, String> {
    let mut next = fc.config_snapshot();
    let report = migrate_rules_target_atomic(
        &mut next,
        &from_targets,
        &to_target,
        switch_to_single.unwrap_or(false),
    )?;

    // 修改前留一份时间戳备份，不覆盖既有历史备份
    let routing_path = app_state.store.root().join(ROUTING_FILE);
    if routing_path.exists() {
        let ts = crate::flclash_traffic::now_unix_ms() / 1000;
        let bak_path = app_state
            .store
            .root()
            .join(format!("flclash_routing.before-migrate-{ts}.bak"));
        if !bak_path.exists() {
            let _ = std::fs::copy(&routing_path, &bak_path);
        }
    }

    let persisted = persist_routing_config(&app_state, &fc, next)?;
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(persisted.flclash_data_dir.as_deref()));
    let (reloaded, needs_reload) = reload_all_dhl_providers_inner(&fc, &discovery).await;

    let from_set: HashSet<String> = from_targets
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let mut closed = 0usize;
    if let Ok(conns) = fetch_raw_connections(&fc.http, &discovery).await {
        for c in conns {
            let hit_target = from_set.contains(c.target.trim());
            let hit_proc = !c.process.is_empty()
                && report
                    .migrated_processes
                    .iter()
                    .any(|p| p.eq_ignore_ascii_case(&c.process));
            let hit_dom = !c.host.is_empty()
                && report
                    .migrated_domains
                    .iter()
                    .any(|d| host_matches_domain(&c.host, d, "DOMAIN-SUFFIX"));
            if (hit_target || hit_proc || hit_dom)
                && close_connection(&fc.http, &discovery, &c.id).await
            {
                closed += 1;
            }
        }
    }

    let health = collect_routing_health_snapshot(&fc).await;
    emit_routing_health_if_changed(&app, &fc, &health, true);

    let total_migrated = report.migrated_domain_count + report.migrated_app_count;
    let message = if total_migrated > 0 {
        format!(
            "已迁移 {total_migrated} 条规则至「{}」{}",
            to_target.trim(),
            if closed > 0 { format!("，重连 {closed} 条") } else { String::new() }
        )
    } else {
        format!("已切换至「{}」", to_target.trim())
    };

    Ok(FlClashMutationResult {
        config: persisted,
        reloaded_providers: reloaded,
        closed_connections: closed,
        needs_flclash_reload: needs_reload,
        message,
    })
}

#[tauri::command]
pub async fn flclash_get_health(
    app: AppHandle,
    fc: State<'_, FlClashState>,
    force_refresh: Option<bool>,
) -> Result<RoutingHealthSnapshot, String> {
    if !force_refresh.unwrap_or(false) {
        if let Some(cached) = fc
            .last_health
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
        {
            return Ok(cached);
        }
    }
    let snap = collect_routing_health_snapshot(&fc).await;
    emit_routing_health_if_changed(&app, &fc, &snap, false);
    Ok(snap)
}

#[tauri::command]
pub async fn flclash_clear_request_errors(
    app: AppHandle,
    fc: State<'_, FlClashState>,
) -> Result<RoutingHealthSnapshot, String> {
    let now_ms = crate::flclash_traffic::now_unix_ms();
    fc.error_monitor
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clear(now_ms);
    let snap = collect_routing_health_snapshot(&fc).await;
    emit_routing_health_if_changed(&app, &fc, &snap, true);
    Ok(snap)
}

#[tauri::command]
pub async fn flclash_test_group_delay(
    app: AppHandle,
    fc: State<'_, FlClashState>,
    group_name: String,
) -> Result<RoutingHealthSnapshot, String> {
    let cfg = fc.config_snapshot();
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(cfg.flclash_data_dir.as_deref()));
    if let Err(err) = test_group_delay_api(&fc.http, &discovery, &group_name).await {
        let now_ms = crate::flclash_traffic::now_unix_ms();
        fc.error_monitor
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .record_control_error(now_ms, &err);
        let snap = collect_routing_health_snapshot(&fc).await;
        emit_routing_health_if_changed(&app, &fc, &snap, true);
        return Err(err);
    }
    let snap = collect_routing_health_snapshot(&fc).await;
    emit_routing_health_if_changed(&app, &fc, &snap, true);
    Ok(snap)
}

#[tauri::command]
pub async fn flclash_upsert_domain_rule(
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
    rule: FlClashDomainRule,
) -> Result<FlClashMutationResult, String> {
    let mut next = fc.config_snapshot();
    let (saved, mut affected) = upsert_domain_rule_atomic(&mut next, rule)?;
    let persisted = persist_routing_config(&app_state, &fc, next)?;
    let eff_targets: Vec<String> = affected
        .iter()
        .map(|t| effective_rule_target(&persisted, t).to_string())
        .collect();
    for t in eff_targets {
        if !affected.iter().any(|x| x == &t) {
            affected.push(t);
        }
    }

    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(persisted.flclash_data_dir.as_deref()));
    let mut domains = vec![saved.pattern.clone()];
    domains.extend(saved.extra_domains.clone());

    let (reloaded, closed, needs_reload) =
        sync_after_mutation(&fc, &discovery, "dom", &affected, &domains, None).await;

    let message = if !saved.enabled {
        format!("已暂停 {} 规则并同步", saved.pattern)
    } else if needs_reload {
        format!(
            "已保存 {} -> 「{}」，请在 FlClash 重载一次配置激活规则源",
            saved.pattern, saved.target
        )
    } else if closed > 0 {
        format!(
            "已切至「{}」并重连 {} 条连接",
            saved.target, closed
        )
    } else {
        format!("已切至「{}」并热重载规则集", saved.target)
    };

    Ok(FlClashMutationResult {
        config: persisted,
        reloaded_providers: reloaded,
        closed_connections: closed,
        needs_flclash_reload: needs_reload,
        message,
    })
}

#[tauri::command]
pub async fn flclash_delete_domain_rule(
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
    id: String,
) -> Result<FlClashMutationResult, String> {
    let mut next = fc.config_snapshot();
    let Some((removed, mut affected)) = delete_domain_rule_atomic(&mut next, &id) else {
        return Err("未找到要删除的域名规则".into());
    };
    let persisted = persist_routing_config(&app_state, &fc, next)?;
    let eff = effective_rule_target(&persisted, &removed.target).to_string();
    if !affected.iter().any(|x| x == &eff) {
        affected.push(eff);
    }
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(persisted.flclash_data_dir.as_deref()));

    let mut domains = vec![removed.pattern.clone()];
    domains.extend(removed.extra_domains.clone());
    let (reloaded, closed, needs_reload) =
        sync_after_mutation(&fc, &discovery, "dom", &affected, &domains, None).await;

    let message = if closed > 0 {
        format!("已删除 {} 并断开 {} 条旧连接", removed.pattern, closed)
    } else {
        format!("已删除 {} 域名规则", removed.pattern)
    };

    Ok(FlClashMutationResult {
        config: persisted,
        reloaded_providers: reloaded,
        closed_connections: closed,
        needs_flclash_reload: needs_reload,
        message,
    })
}

#[tauri::command]
pub async fn flclash_upsert_app_rule(
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
    rule: FlClashAppRule,
) -> Result<FlClashMutationResult, String> {
    let mut next = fc.config_snapshot();
    let (saved, mut affected) = upsert_app_rule_atomic(&mut next, rule)?;
    let persisted = persist_routing_config(&app_state, &fc, next)?;
    let eff_targets: Vec<String> = affected
        .iter()
        .map(|t| effective_rule_target(&persisted, t).to_string())
        .collect();
    for t in eff_targets {
        if !affected.iter().any(|x| x == &t) {
            affected.push(t);
        }
    }

    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(persisted.flclash_data_dir.as_deref()));
    let (reloaded, closed, needs_reload) = sync_after_mutation(
        &fc,
        &discovery,
        "app",
        &affected,
        &[],
        Some(&saved.process_name),
    )
    .await;

    let message = if !saved.enabled {
        format!("已暂停 {} 进程规则并同步", saved.process_name)
    } else if needs_reload {
        format!(
            "已保存 {} -> 「{}」，请在 FlClash 重载一次配置激活规则源",
            saved.process_name, saved.target
        )
    } else if closed > 0 {
        format!(
            "{} 已切至「{}」并重连 {} 条连接",
            saved.process_name, saved.target, closed
        )
    } else {
        format!("{} 已切至「{}」并热重载规则集", saved.process_name, saved.target)
    };

    Ok(FlClashMutationResult {
        config: persisted,
        reloaded_providers: reloaded,
        closed_connections: closed,
        needs_flclash_reload: needs_reload,
        message,
    })
}

#[tauri::command]
pub async fn flclash_delete_app_rule(
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
    id: String,
) -> Result<FlClashMutationResult, String> {
    let mut next = fc.config_snapshot();
    let Some((removed, mut affected)) = delete_app_rule_atomic(&mut next, &id) else {
        return Err("未找到要删除的应用规则".into());
    };
    let persisted = persist_routing_config(&app_state, &fc, next)?;
    let eff = effective_rule_target(&persisted, &removed.target).to_string();
    if !affected.iter().any(|x| x == &eff) {
        affected.push(eff);
    }
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(persisted.flclash_data_dir.as_deref()));

    let (reloaded, closed, needs_reload) = sync_after_mutation(
        &fc,
        &discovery,
        "app",
        &affected,
        &[],
        Some(&removed.process_name),
    )
    .await;

    let message = if closed > 0 {
        format!("已删除 {} 并断开 {} 条旧连接", removed.process_name, closed)
    } else {
        format!("已删除 {} 应用规则", removed.process_name)
    };

    Ok(FlClashMutationResult {
        config: persisted,
        reloaded_providers: reloaded,
        closed_connections: closed,
        needs_flclash_reload: needs_reload,
        message,
    })
}

#[tauri::command]
pub async fn flclash_quick_assign_domain(
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
    domain: String,
    target: String,
    outlet: Option<RouteOutletSpec>,
    include_preset_extras: Option<bool>,
) -> Result<FlClashMutationResult, String> {
    let norm = normalize_domain(&domain);
    if norm.is_empty() {
        return Err("域名不能为空".into());
    }
    let current = fc.config_snapshot();
    let existing = current
        .domain_rules
        .iter()
        .find(|r| normalize_domain(&r.pattern) == norm)
        .cloned();
    let preset = find_site_preset_for_domain(&norm);
    let use_preset = include_preset_extras.unwrap_or(true);
    let resolved_outlet = outlet.map(RouteOutletSpec::normalized);
    let mirror_target = resolved_outlet
        .as_ref()
        .map(RouteOutletSpec::display_target_mirror)
        .unwrap_or_else(|| target.clone());

    let rule = if let Some(mut r) = existing {
        r.target = mirror_target;
        r.outlet = resolved_outlet;
        r.enabled = true;
        r
    } else if use_preset {
        if let Some(p) = preset {
            FlClashDomainRule {
                id: format!("dom-{}", fnv1a_32_hex(&p.primary_domain)),
                label: p.label,
                pattern: p.primary_domain,
                match_type: "DOMAIN-SUFFIX".into(),
                extra_domains: p.extra_domains,
                target: mirror_target,
                outlet: resolved_outlet,
                enabled: true,
            }
        } else {
            FlClashDomainRule {
                id: format!("dom-{}", fnv1a_32_hex(&norm)),
                label: String::new(),
                pattern: norm,
                match_type: "DOMAIN-SUFFIX".into(),
                extra_domains: Vec::new(),
                target: mirror_target,
                outlet: resolved_outlet,
                enabled: true,
            }
        }
    } else {
        FlClashDomainRule {
            id: format!("dom-{}", fnv1a_32_hex(&norm)),
            label: String::new(),
            pattern: norm,
            match_type: "DOMAIN-SUFFIX".into(),
            extra_domains: Vec::new(),
            target: mirror_target,
            outlet: resolved_outlet,
            enabled: true,
        }
    };

    flclash_upsert_domain_rule(app_state, fc, rule).await
}

#[tauri::command]
pub async fn flclash_quick_assign_app(
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
    process_name: String,
    target: String,
    outlet: Option<RouteOutletSpec>,
) -> Result<FlClashMutationResult, String> {
    let clean = normalize_process_name(&process_name);
    if clean.is_empty() {
        return Err("进程名不能为空".into());
    }
    let resolved_outlet = outlet.map(RouteOutletSpec::normalized);
    let mirror_target = resolved_outlet
        .as_ref()
        .map(RouteOutletSpec::display_target_mirror)
        .unwrap_or_else(|| target.clone());
    let current = fc.config_snapshot();
    let existing = current
        .app_rules
        .iter()
        .find(|r| r.process_name.eq_ignore_ascii_case(&clean))
        .cloned();
    let rule = if let Some(mut r) = existing {
        r.target = mirror_target;
        r.outlet = resolved_outlet;
        r.enabled = true;
        r
    } else {
        FlClashAppRule {
            id: format!("app-{}", fnv1a_32_hex(&clean.to_ascii_lowercase())),
            label: String::new(),
            process_name: clean,
            target: mirror_target,
            outlet: resolved_outlet,
            enabled: true,
        }
    };

    flclash_upsert_app_rule(app_state, fc, rule).await
}

#[tauri::command]
pub async fn flclash_refresh_proxy_pool(
    app: AppHandle,
    fc: State<'_, FlClashState>,
) -> Result<RefreshPoolResult, String> {
    let cfg = fc.config_snapshot();
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(cfg.flclash_data_dir.as_deref()));
    let pool = fc.get_proxy_pool(&discovery, true);
    let (mounted, switched, _, reloaded_pool) =
        reconcile_slots_with_controller(&fc.http, &discovery, &cfg, &pool, true).await;
    let health = collect_routing_health_snapshot(&fc).await;
    emit_routing_health_if_changed(&app, &fc, &health, true);

    let profile_count = discovery.all_profiles.len();
    let node_count = pool.node_count;
    let message = if mounted {
        if switched > 0 {
            format!("已同步 {profile_count} 个配置共 {node_count} 节点，切换 {switched} 槽")
        } else {
            format!("已同步 {profile_count} 个配置共 {node_count} 节点")
        }
    } else {
        format!("已重扫 {profile_count} 个配置共 {node_count} 节点（待挂载通用脚本）")
    };
    Ok(RefreshPoolResult {
        profile_count,
        node_count,
        switched_slots: switched,
        reloaded_pool,
        message,
    })
}

#[tauri::command]
pub async fn flclash_set_default_outlet(
    app: AppHandle,
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
    outlet: RouteOutletSpec,
) -> Result<FlClashMutationResult, String> {
    let norm = outlet.normalized();
    let mut next = fc.config_snapshot();
    next.default_outlet = Some(norm.clone());
    let persisted = persist_routing_config(&app_state, &fc, next)?;

    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(persisted.flclash_data_dir.as_deref()));
    let pool = fc.get_proxy_pool(&discovery, false);
    let (mounted, switched, _, _) =
        reconcile_slots_with_controller(&fc.http, &discovery, &persisted, &pool, false).await;
    let (reloaded, needs_reload) = reload_all_dhl_providers_inner(&fc, &discovery).await;

    let mut closed = 0usize;
    if let Ok(conns) = fetch_raw_connections(&fc.http, &discovery).await {
        for c in conns {
            if !is_direct_or_reject(&c.target) && close_connection(&fc.http, &discovery, &c.id).await {
                closed += 1;
            }
        }
    }

    let health = collect_routing_health_snapshot(&fc).await;
    emit_routing_health_if_changed(&app, &fc, &health, true);

    let label = norm.display_target_mirror();
    let message = if !mounted {
        format!("默认出口已设为「{label}」（待在 FlClash 挂载通用脚本生效）")
    } else if switched > 0 || closed > 0 {
        format!("默认出口已切至「{label}」（重连 {closed} 条）")
    } else {
        format!("默认出口已切至「{label}」")
    };

    Ok(FlClashMutationResult {
        config: persisted,
        reloaded_providers: reloaded,
        closed_connections: closed,
        needs_flclash_reload: needs_reload,
        message,
    })
}

#[tauri::command]
pub async fn flclash_migrate_outlet(
    app: AppHandle,
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
    from_profile_id: Option<String>,
    from_node_name: Option<String>,
    from_target: Option<String>,
    to_outlet: RouteOutletSpec,
) -> Result<FlClashMutationResult, String> {
    let mut next = fc.config_snapshot();
    let report = migrate_outlet_atomic(
        &mut next,
        from_profile_id.as_deref(),
        from_node_name.as_deref(),
        from_target.as_deref(),
        to_outlet.clone(),
    )?;

    let persisted = persist_routing_config(&app_state, &fc, next)?;
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(persisted.flclash_data_dir.as_deref()));
    let pool = fc.get_proxy_pool(&discovery, false);
    let _ = reconcile_slots_with_controller(&fc.http, &discovery, &persisted, &pool, false).await;
    let (reloaded, needs_reload) = reload_all_dhl_providers_inner(&fc, &discovery).await;

    let mut closed = 0usize;
    if let Ok(conns) = fetch_raw_connections(&fc.http, &discovery).await {
        for c in conns {
            let hit_proc = !c.process.is_empty()
                && report
                    .migrated_processes
                    .iter()
                    .any(|p| p.eq_ignore_ascii_case(&c.process));
            let hit_dom = !c.host.is_empty()
                && report
                    .migrated_domains
                    .iter()
                    .any(|d| host_matches_domain(&c.host, d, "DOMAIN-SUFFIX"));
            if (hit_proc || hit_dom) && close_connection(&fc.http, &discovery, &c.id).await {
                closed += 1;
            }
        }
    }

    let health = collect_routing_health_snapshot(&fc).await;
    emit_routing_health_if_changed(&app, &fc, &health, true);

    let total = report.migrated_domain_count + report.migrated_app_count;
    let dest_name = to_outlet.display_target_mirror();
    let message = format!(
        "已迁移 {total} 条规则至「{dest_name}」{}",
        if closed > 0 { format!("，重连 {closed} 条") } else { String::new() }
    );

    Ok(FlClashMutationResult {
        config: persisted,
        reloaded_providers: reloaded,
        closed_connections: closed,
        needs_flclash_reload: needs_reload,
        message,
    })
}

#[tauri::command]
pub fn flclash_get_universal_script(fc: State<'_, FlClashState>) -> Result<String, String> {
    let port = *fc.server_port.lock().unwrap_or_else(|e| e.into_inner());
    Ok(build_universal_flclash_script(port))
}

#[tauri::command]
pub async fn flclash_install_universal_script(
    app: AppHandle,
    fc: State<'_, FlClashState>,
) -> Result<ScriptApplyResult, String> {
    let cfg = fc.config_snapshot();
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(cfg.flclash_data_dir.as_deref()));
    let script_path = discovery
        .script_path
        .clone()
        .ok_or_else(|| "当前激活配置未绑定 JS 脚本，请先点「复制脚本」在 FlClash 中新增并绑定一次".to_string())?;
    let port = *fc.server_port.lock().unwrap_or_else(|e| e.into_inner());
    let created_backup = install_universal_script_file(&script_path, port)?;

    let pool = fc.get_proxy_pool(&discovery, true);
    let (mounted, _, _, _) =
        reconcile_slots_with_controller(&fc.http, &discovery, &cfg, &pool, false).await;
    let mounted_providers = fetch_mounted_dhl_providers(&fc.http, &discovery)
        .await
        .unwrap_or_default();
    let tiered_mounted = has_tiered_dom_providers(&mounted_providers);
    let health = collect_routing_health_snapshot(&fc).await;
    emit_routing_health_if_changed(&app, &fc, &health, true);

    let message = if mounted && tiered_mounted {
        "已升级为通用聚合脚本并热同步分层规则与节点池".into()
    } else if mounted {
        "已升级为防截胡分层脚本（原脚本已备份），请在 FlClash 重载一次配置激活子域名优先分层".into()
    } else {
        "已升级为通用聚合脚本（原脚本已备份），请在 FlClash 点一次应用/重载生效".into()
    };

    Ok(ScriptApplyResult {
        created_backup,
        imported_domain_count: 0,
        imported_app_count: 0,
        corrections: Vec::new(),
        needs_flclash_reload: !(mounted && tiered_mounted),
        message,
    })
}

#[tauri::command]
pub async fn flclash_reload_all_providers(
    fc: State<'_, FlClashState>,
) -> Result<String, String> {
    let cfg = fc.config_snapshot();
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(cfg.flclash_data_dir.as_deref()));
    let mounted = fetch_mounted_dhl_providers(&fc.http, &discovery).await?;
    if mounted.is_empty() {
        return Err("FlClash 尚未挂载动态规则源，请先写入钩子并在 FlClash 中重载一次配置".into());
    }
    let mut ok_count = 0usize;
    for name in &mounted {
        if reload_rule_provider(&fc.http, &discovery, name).await.is_ok() {
            ok_count += 1;
        }
    }
    Ok(format!("已热重载 {ok_count}/{} 个规则集", mounted.len()))
}

#[tauri::command]
pub fn flclash_preview_script_import(
    fc: State<'_, FlClashState>,
) -> Result<ScriptImportPreview, String> {
    let cfg = fc.config_snapshot();
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(cfg.flclash_data_dir.as_deref()));
    let script_path = discovery
        .script_path
        .ok_or_else(|| "当前激活配置未绑定 FlClash JS 脚本".to_string())?;
    let content = std::fs::read_to_string(&script_path)
        .map_err(|e| format!("无法读取激活脚本：{}（{e}）", script_path.display()))?;
    let (domain_rules, app_rules, corrections, raw_rule_count) = parse_rules_from_script(&content);
    Ok(ScriptImportPreview {
        script_path: script_path.to_string_lossy().into_owned(),
        profile_label: discovery.active_profile_label,
        already_hooked: discovery.script_has_hook,
        backup_exists: discovery.backup_exists,
        domain_rules,
        app_rules,
        corrections,
        raw_rule_count,
    })
}

#[tauri::command]
pub async fn flclash_apply_script_hook(
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
) -> Result<ScriptApplyResult, String> {
    let mut next = fc.config_snapshot();
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(next.flclash_data_dir.as_deref()));
    let script_path = discovery
        .script_path
        .clone()
        .ok_or_else(|| "当前激活配置未绑定 FlClash JS 脚本".to_string())?;
    let content = std::fs::read_to_string(&script_path)
        .map_err(|e| format!("无法读取激活脚本：{e}"))?;

    let (parsed_domains, parsed_apps, corrections, _) = parse_rules_from_script(&content);
    let mut imported_domain_count = 0usize;
    let mut imported_app_count = 0usize;

    // 仅补齐本地尚未配置的规则，保留用户已通过 UI 调整过的规则
    for rule in parsed_domains {
        let exists = next
            .domain_rules
            .iter()
            .any(|r| normalize_domain(&r.pattern) == normalize_domain(&rule.pattern));
        if !exists {
            next.domain_rules.push(rule);
            imported_domain_count += 1;
        }
    }
    for rule in parsed_apps {
        let exists = next
            .app_rules
            .iter()
            .any(|r| r.process_name.eq_ignore_ascii_case(&rule.process_name));
        if !exists {
            next.app_rules.push(rule);
            imported_app_count += 1;
        }
    }

    let created_backup = apply_hook_to_script_file(&script_path, next.listen_port)?;
    persist_routing_config(&app_state, &fc, next)?;

    let mounted = fetch_mounted_dhl_providers(&fc.http, &discovery)
        .await
        .unwrap_or_default();
    let needs_reload = mounted.is_empty();
    if !needs_reload {
        for name in &mounted {
            let _ = reload_rule_provider(&fc.http, &discovery, name).await;
        }
    }

    let message = if needs_reload {
        format!(
            "已写入动态钩子并导入 {} 条域名 / {} 条应用规则，请在 FlClash 切一下配置或点刷新激活",
            imported_domain_count, imported_app_count
        )
    } else {
        format!(
            "已更新脚本钩子并同步 {} 个规则集",
            mounted.len()
        )
    };

    Ok(ScriptApplyResult {
        created_backup,
        imported_domain_count,
        imported_app_count,
        corrections,
        needs_flclash_reload: needs_reload,
        message,
    })
}

#[tauri::command]
pub fn flclash_restore_script_backup(fc: State<'_, FlClashState>) -> Result<String, String> {
    let cfg = fc.config_snapshot();
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(cfg.flclash_data_dir.as_deref()));
    let script_path = discovery
        .script_path
        .ok_or_else(|| "当前激活配置未绑定 FlClash JS 脚本".to_string())?;
    restore_script_from_backup(&script_path)?;
    Ok("已从 .dhl.bak 还原原 FlClash 脚本，请在 FlClash 刷新一次配置生效".into())
}

#[tauri::command]
pub async fn flclash_get_traffic_snapshot(
    fc: State<'_, FlClashState>,
) -> Result<crate::flclash_traffic::TrafficSnapshot, String> {
    let recording = fc
        .traffic
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .is_recording();
    if recording {
        let cfg = fc.config_snapshot();
        let discovery =
            discover_flclash_in_dir(&resolve_flclash_data_dir(cfg.flclash_data_dir.as_deref()));
        if let Ok((_, samples)) = fetch_raw_connections_with_traffic(&fc.http, &discovery).await {
            let now_ms = crate::flclash_traffic::now_unix_ms();
            {
                let mut ledger = fc.traffic.lock().unwrap_or_else(|e| e.into_inner());
                ledger.ingest(&samples, now_ms);
            }
            let mut tracker = fc.download_tracker.lock().unwrap_or_else(|e| e.into_inner());
            let _ = tracker.ingest(&samples, now_ms);
        }
    }
    let mut snap = fc
        .traffic
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .snapshot();
    fc.attach_download_metrics(&mut snap);
    Ok(snap)
}

#[tauri::command]
pub async fn flclash_set_traffic_recording(
    fc: State<'_, FlClashState>,
    enabled: bool,
) -> Result<crate::flclash_traffic::TrafficSnapshot, String> {
    let now = crate::flclash_traffic::now_unix_ms();
    {
        let mut ledger = fc.traffic.lock().unwrap_or_else(|e| e.into_inner());
        ledger.set_recording(enabled, now);
    }
    if enabled {
        let cfg = fc.config_snapshot();
        let discovery =
            discover_flclash_in_dir(&resolve_flclash_data_dir(cfg.flclash_data_dir.as_deref()));
        if let Ok((_, samples)) = fetch_raw_connections_with_traffic(&fc.http, &discovery).await {
            let now_ms = crate::flclash_traffic::now_unix_ms();
            {
                let mut ledger = fc.traffic.lock().unwrap_or_else(|e| e.into_inner());
                ledger.ingest(&samples, now_ms);
            }
            let mut tracker = fc.download_tracker.lock().unwrap_or_else(|e| e.into_inner());
            let _ = tracker.ingest(&samples, now_ms);
        }
    }
    let mut snap = fc
        .traffic
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .snapshot();
    fc.attach_download_metrics(&mut snap);
    Ok(snap)
}

#[tauri::command]
pub fn flclash_reset_traffic_stats(
    fc: State<'_, FlClashState>,
) -> Result<crate::flclash_traffic::TrafficSnapshot, String> {
    let mut snap = {
        let mut ledger = fc.traffic.lock().unwrap_or_else(|e| e.into_inner());
        ledger.reset(crate::flclash_traffic::now_unix_ms());
        ledger.snapshot()
    };
    fc.attach_download_metrics(&mut snap);
    Ok(snap)
}

#[tauri::command]
pub async fn flclash_export_traffic_report(
    fc: State<'_, FlClashState>,
    save_to_desktop: bool,
    copy_to_clipboard: bool,
) -> Result<crate::flclash_traffic::TrafficReportExportResult, String> {
    let cfg = fc.config_snapshot();
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(cfg.flclash_data_dir.as_deref()));
    let version = fetch_mihomo_version(&fc.http, &discovery).await.ok();
    let recording = fc
        .traffic
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .is_recording();
    if recording {
        if let Ok((_, samples)) = fetch_raw_connections_with_traffic(&fc.http, &discovery).await {
            let now_ms = crate::flclash_traffic::now_unix_ms();
            {
                let mut ledger = fc.traffic.lock().unwrap_or_else(|e| e.into_inner());
                ledger.ingest(&samples, now_ms);
            }
            let mut tracker = fc.download_tracker.lock().unwrap_or_else(|e| e.into_inner());
            let _ = tracker.ingest(&samples, now_ms);
        }
    }
    let mut snap = fc
        .traffic
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .snapshot();
    fc.attach_download_metrics(&mut snap);
    let markdown = crate::flclash_traffic::build_agent_report_markdown(
        &snap,
        &cfg,
        version.as_deref(),
        discovery.active_profile_label.as_deref(),
    );
    let json_text = serde_json::to_string_pretty(&snap)
        .map_err(|e| format!("序列化流量 JSON 失败：{e}"))?;

    let mut saved_path: Option<String> = None;
    if save_to_desktop {
        let path = crate::flclash_traffic::save_markdown_report_to_desktop(
            &markdown,
            crate::flclash_traffic::now_unix_ms(),
        )?;
        saved_path = Some(path.to_string_lossy().into_owned());
    }

    let mut copied = false;
    if copy_to_clipboard {
        if let Ok(mut cb) = arboard::Clipboard::new() {
            if cb.set_text(markdown.clone()).is_ok() {
                copied = true;
            }
        }
    }

    let message = match (&saved_path, copied) {
        (Some(p), true) => format!("已复制到剪贴板并导出至 {p}"),
        (Some(p), false) => format!("已导出 Agent 优化报告至 {p}"),
        (None, true) => "已复制脱敏流量报告，可直接发给 Agent 分析优化".into(),
        (None, false) => "已生成脱敏流量报告".into(),
    };

    Ok(crate::flclash_traffic::TrafficReportExportResult {
        format: "markdown".into(),
        markdown,
        json_text,
        saved_path,
        copied_to_clipboard: copied,
        message,
    })
}

/// 固定总控配置导出信息 DTO。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HubConfigInfo {
    pub path: String,
    pub yaml: String,
}

#[tauri::command]
pub async fn flclash_set_profile_muted(
    app: AppHandle,
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
    profile_id: Option<String>,
    target_name: Option<String>,
    muted: bool,
) -> Result<FlClashMutationResult, String> {
    let mut next = fc.config_snapshot();
    next.set_profile_muted(profile_id.as_deref(), target_name.as_deref(), muted);
    let persisted = persist_routing_config(&app_state, &fc, next)?;
    let health = collect_routing_health_snapshot(&fc).await;
    emit_routing_health_if_changed(&app, &fc, &health, true);
    let display = target_name
        .as_deref()
        .or(profile_id.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("该订阅");
    let message = if muted {
        format!("已将「{display}」设为免打扰")
    } else {
        format!("已恢复「{display}」告警提醒")
    };
    Ok(FlClashMutationResult {
        config: persisted,
        reloaded_providers: Vec::new(),
        closed_connections: 0,
        needs_flclash_reload: false,
        message,
    })
}

#[tauri::command]
pub fn flclash_get_hub_config(
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
) -> Result<HubConfigInfo, String> {
    let port = *fc.server_port.lock().unwrap_or_else(|e| e.into_inner());
    let path = ensure_hub_config_file(app_state.store.root(), port)?;
    Ok(HubConfigInfo {
        path: path.to_string_lossy().into_owned(),
        yaml: build_fixed_hub_yaml(port),
    })
}

#[tauri::command]
pub fn flclash_open_hub_config_dir(
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
) -> Result<String, String> {
    let port = *fc.server_port.lock().unwrap_or_else(|e| e.into_inner());
    let path = ensure_hub_config_file(app_state.store.root(), port)?;
    let path_str = path.to_string_lossy().into_owned();
    crate::launcher::reveal(&path_str)?;
    Ok(path_str)
}

#[tauri::command]
pub async fn flclash_ensure_gmail_proxy_rule(
    app: AppHandle,
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
) -> Result<FlClashMutationResult, String> {
    let mut next = fc.config_snapshot();
    let changed = ensure_gmail_routing_rule(&mut next);
    let persisted = if changed {
        persist_routing_config(&app_state, &fc, next)?
    } else {
        next
    };
    let discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(persisted.flclash_data_dir.as_deref()));
    let (reloaded, needs_reload) = if changed {
        reload_all_dhl_providers_inner(&fc, &discovery).await
    } else {
        (Vec::new(), false)
    };
    let health = collect_routing_health_snapshot(&fc).await;
    emit_routing_health_if_changed(&app, &fc, &health, true);
    let message = if changed {
        "已补充 Gmail IMAP 代理分流规则并同步".into()
    } else {
        "Gmail IMAP 分流规则已存在".into()
    };
    Ok(FlClashMutationResult {
        config: persisted,
        reloaded_providers: reloaded,
        closed_connections: 0,
        needs_flclash_reload: needs_reload,
        message,
    })
}

// === TESTS ===
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "dhl-flclash-test-{label}-{}-{}",
            std::process::id(),
            TEST_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    const SAMPLE_USER_SCRIPT: &str = r#"const main = (config) => {
  const SUB_B_URL = "https://example.invalid/sub";
  config["proxy-providers"] = config["proxy-providers"] || {};
  config["proxy-providers"]["SubB_Provider"] = { type: "http", url: SUB_B_URL };
  config["proxy-groups"] = config["proxy-groups"] || [];
  const groupA = { name: "三毛", type: "select", proxies: ["DIRECT"] };
  const groupB = { name: "鹿", type: "select", use: ["SubB_Provider"], proxies: ["DIRECT"] };
  config["proxy-groups"].unshift(groupA, groupB);
  config["find-process-mode"] = "strict";

  const appRules = [
    // 域名在前，否则会被下面的 msedge.exe 整进程抢走
    "DOMAIN-SUFFIX,x.com,鹿",
    "DOMAIN-SUFFIX,twitter.com,鹿",
    "DOMAIN-SUFFIX,t.co,鹿",
    "DOMAIN-SUFFIX,twimg.com,鹿",
    "DOMAIN-SUFFIX,gemini.google.com,三毛",
    "DOMAIN,aicode.googleapis.com,三毛",
    "DOMAIN-SUFFIX,generativelanguage.googleapis.com,三毛",
    "DOMAIN-SUFFIX,github.com,鹿",
    "DOMAIN-SUFFIX,githubusercontent.com,鹿",
    "DOMAIN-SUFFIX,githubassets.com,鹿",
    "DOMAIN-SUFFIX,telegram.org,鹿",
    "PROCESS-NAME,msedge.exe,三毛",
    "PROCESS-NAME,agy.exe,三毛",
    "PROCESS-NAME,WeChat.exe,DIRECT",
    "PROCESS-NAME,aws.amazon.com,鹿"
  ];

  config.rules = [...appRules, ...(config.rules || [])];
  return config;
}
"#;

    #[test]
    fn fnv1a_32_hex_is_deterministic_for_ascii_and_cjk_and_emoji() {
        // 标准 FNV-1a 32-bit 向量核验
        assert_eq!(fnv1a_32_hex(""), "811c9dc5");
        assert_eq!(fnv1a_32_hex("foobar"), "bf9cf968");
        assert_eq!(fnv1a_32_hex("DIRECT").len(), 8);
        assert_eq!(fnv1a_32_hex("三毛").len(), 8);
        assert_eq!(fnv1a_32_hex("鹿").len(), 8);
        assert_ne!(fnv1a_32_hex("三毛"), fnv1a_32_hex("鹿"));
        assert_eq!(provider_name("dom", "DIRECT"), format!("dhl_dom_{}", fnv1a_32_hex("DIRECT")));
        assert_eq!(provider_name("app", "三毛"), format!("dhl_app_{}", fnv1a_32_hex("三毛")));
    }

    #[test]
    fn parse_script_corrects_aws_domain_and_groups_site_presets() {
        let (domains, apps, corrections, raw_count) = parse_rules_from_script(SAMPLE_USER_SCRIPT);
        assert_eq!(raw_count, 15);
        assert_eq!(corrections.len(), 1);
        assert_eq!(corrections[0].original, "PROCESS-NAME,aws.amazon.com,鹿");
        assert_eq!(corrections[0].corrected, "DOMAIN-SUFFIX,aws.amazon.com,鹿");

        // 进程规则只剩 3 条（aws.amazon.com 已自动纠偏进域名规则）
        assert_eq!(apps.len(), 3);
        assert_eq!(apps[0].process_name, "msedge.exe");
        assert_eq!(apps[0].target, "三毛");
        assert_eq!(apps[1].process_name, "agy.exe");
        assert_eq!(apps[2].process_name, "WeChat.exe");
        assert_eq!(apps[2].target, "DIRECT");

        // 域名规则：X / Gemini / GitHub / Telegram 自动聚合 + aws.amazon.com = 5 条
        assert_eq!(domains.len(), 5);
        let x_rule = domains.iter().find(|r| r.pattern == "x.com").unwrap();
        assert_eq!(x_rule.label, "X / Twitter");
        assert_eq!(x_rule.target, "鹿");
        assert_eq!(x_rule.extra_domains, vec!["twitter.com", "t.co", "twimg.com"]);

        let gemini_rule = domains.iter().find(|r| r.pattern == "gemini.google.com").unwrap();
        assert_eq!(gemini_rule.target, "三毛");
        assert_eq!(
            gemini_rule.extra_domains,
            vec!["aicode.googleapis.com", "generativelanguage.googleapis.com"]
        );

        let aws_rule = domains.iter().find(|r| r.pattern == "aws.amazon.com").unwrap();
        assert_eq!(aws_rule.target, "鹿");
        assert_eq!(aws_rule.match_type, "DOMAIN-SUFFIX");
    }

    #[test]
    fn inject_hook_preserves_original_code_is_idempotent_and_backs_up_cleanly() {
        let dir = temp_dir("hook");
        let script = dir.join("test_script.js");
        std::fs::write(&script, SAMPLE_USER_SCRIPT).unwrap();

        let created1 = apply_hook_to_script_file(&script, 47891).unwrap();
        assert!(created1, "首次应用必须创建 .dhl.bak");
        let bak = backup_path_for_script(&script);
        assert!(bak.exists());
        assert_eq!(std::fs::read_to_string(&bak).unwrap(), SAMPLE_USER_SCRIPT);

        let hooked1 = std::fs::read_to_string(&script).unwrap();
        assert!(hooked1.contains("SUB_B_URL"));
        assert!(hooked1.contains("SubB_Provider"));
        assert!(hooked1.contains(r#"name: "三毛""#));
        assert!(hooked1.contains(r#"name: "鹿""#));
        assert!(hooked1.contains(r#"config["find-process-mode"] = "strict";"#));
        assert!(hooked1.contains(HOOK_START_MARKER));
        assert!(hooked1.contains(HOOK_END_MARKER));
        assert!(hooked1.contains("domRules.concat(appRules"));
        assert!(!hooked1.contains("const appRules = ["));

        // 二次应用必须幂等且不覆盖 .dhl.bak
        let created2 = apply_hook_to_script_file(&script, 47891).unwrap();
        assert!(!created2);
        let hooked2 = std::fs::read_to_string(&script).unwrap();
        assert_eq!(hooked1, hooked2);
        assert_eq!(std::fs::read_to_string(&bak).unwrap(), SAMPLE_USER_SCRIPT);

        // 一键还原后与原脚本逐字节一致
        restore_script_from_backup(&script).unwrap();
        assert_eq!(std::fs::read_to_string(&script).unwrap(), SAMPLE_USER_SCRIPT);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn atomic_single_ownership_and_classical_yaml_generation() {
        let mut cfg = FlClashRoutingConfig::default();
        let (_, aff1) = upsert_domain_rule_atomic(
            &mut cfg,
            FlClashDomainRule {
                id: String::new(),
                label: "X / Twitter".into(),
                pattern: "https://www.x.com/home".into(),
                match_type: "DOMAIN-SUFFIX".into(),
                extra_domains: vec!["twitter.com".into(), "t.co".into(), "x.com".into()],
                target: "鹿".into(),
                outlet: None,
                enabled: true,
            },
        )
        .unwrap();
        assert_eq!(aff1, vec!["鹿"]);
        assert_eq!(cfg.domain_rules.len(), 1);
        assert_eq!(cfg.domain_rules[0].pattern, "x.com");
        assert_eq!(cfg.domain_rules[0].extra_domains, vec!["twitter.com", "t.co"]);

        // 将同一主域名切换到「三毛」：必须保持单条规则并返回新旧两个出口
        let (_, aff2) = upsert_domain_rule_atomic(
            &mut cfg,
            FlClashDomainRule {
                id: String::new(),
                label: "X / Twitter".into(),
                pattern: "x.com".into(),
                match_type: "DOMAIN-SUFFIX".into(),
                extra_domains: vec!["twitter.com".into()],
                target: "三毛".into(),
                outlet: None,
                enabled: true,
            },
        )
        .unwrap();
        assert_eq!(cfg.domain_rules.len(), 1);
        assert_eq!(aff2, vec!["鹿", "三毛"]);

        // 「鹿」变空后返回安全 noop 占位；「三毛」包含对应 classical 规则
        let lu_yaml = render_classical_yaml(&cfg, "dom", &fnv1a_32_hex("鹿"));
        assert_eq!(lu_yaml, "payload:\n  - DOMAIN,dhl-noop.invalid\n");

        let sm_yaml = render_classical_yaml(&cfg, "dom", &fnv1a_32_hex("三毛"));
        assert_eq!(
            sm_yaml,
            "payload:\n  - DOMAIN-SUFFIX,x.com\n  - DOMAIN-SUFFIX,twitter.com\n"
        );

        // 应用规则大小写无关单归属
        let (_, app_aff1) = upsert_app_rule_atomic(
            &mut cfg,
            FlClashAppRule {
                id: String::new(),
                label: String::new(),
                process_name: "msedge.exe".into(),
                target: "三毛".into(),
                outlet: None,
                enabled: true,
            },
        )
        .unwrap();
        assert_eq!(app_aff1, vec!["三毛"]);

        let (_, app_aff2) = upsert_app_rule_atomic(
            &mut cfg,
            FlClashAppRule {
                id: String::new(),
                label: String::new(),
                process_name: "MsEdge.exe".into(),
                target: "DIRECT".into(),
                outlet: None,
                enabled: true,
            },
        )
        .unwrap();
        assert_eq!(cfg.app_rules.len(), 1);
        assert_eq!(app_aff2, vec!["三毛", "DIRECT"]);
        let app_yaml = render_classical_yaml(&cfg, "app", &fnv1a_32_hex("DIRECT"));
        assert_eq!(app_yaml, "payload:\n  - PROCESS-NAME,MsEdge.exe\n");
    }

    #[test]
    fn shared_preferences_parsing_and_debug_secret_redaction() {
        let json = r#"{
            "flutter.config": "{\"currentProfileId\":\"382466142091874304\",\"patchClashConfig\":{\"external-controller\":\"127.0.0.1:9090\",\"secret\":\"SUPER_SECRET_DO_NOT_LEAK_123456\"}}"
        }"#;
        let (pid, ctrl, secret) = parse_shared_preferences(json).unwrap();
        assert_eq!(pid.as_deref(), Some("382466142091874304"));
        assert_eq!(ctrl.as_deref(), Some("127.0.0.1:9090"));
        assert_eq!(secret.as_deref(), Some("SUPER_SECRET_DO_NOT_LEAK_123456"));

        let disc = FlClashDiscovery {
            data_dir: PathBuf::from("C:\\dummy"),
            controller: ctrl,
            secret,
            current_profile_id: pid,
            active_profile_label: None,
            current_group_name: None,
            profile_subscription_info: None,
            extend_type: None,
            script_id: None,
            script_path: None,
            script_has_hook: false,
            active_profile_has_script: false,
            script_has_universal_hook: false,
            script_has_tiered_dom_hook: false,
            backup_exists: false,
            all_profiles: Vec::new(),
        };
        let dbg = format!("{disc:?}");
        assert!(!dbg.contains("SUPER_SECRET_DO_NOT_LEAK"), "Debug 输出严禁包含明文 secret");
        assert!(dbg.contains("has_secret: true"));
    }

    #[test]
    fn js_hook_hash_and_rule_order_match_rust_exactly() {
        let hooked = build_universal_flclash_script(47891);
        assert!(!hooked.contains("三毛"), "通用脚本严禁硬编码旧订阅名");
        assert!(!hooked.contains("鹿"), "通用脚本严禁硬编码旧订阅名");
        assert!(!hooked.contains("PROXY"), "通用脚本严禁硬编码旧策略组名");
        assert!(script_contains_universal_hook(&hooked));
        assert!(script_contains_tiered_dom_hook(&hooked));

        let fixed = universal_fixed_targets();
        assert_eq!(fixed.len(), 19);
        let expected_json = serde_json::to_string(
            &fixed
                .iter()
                .map(|g| (*g, fnv1a_32_hex(g)))
                .collect::<Vec<_>>(),
        )
        .unwrap();

        let eval_script = format!(
            r#"{hooked}
const out = main({{
  "proxy-groups": [{{ name: "ExistingGroup", type: "select", proxies: ["DIRECT"] }}],
  "rules": ["GEOSITE,cn,DIRECT", "MATCH,ExistingGroup"]
}});
if (!out["proxy-providers"] || !out["proxy-providers"]["dhl_all_profiles"]) {{
  throw new Error("missing dhl_all_profiles provider");
}}
if (out["proxy-providers"]["dhl_all_profiles"].url !== "http://127.0.0.1:47891/flclash/proxies/all.yaml") {{
  throw new Error("bad all.yaml url");
}}
if (out["find-process-mode"] !== "strict") {{
  throw new Error("find-process-mode must be strict");
}}
const grpNames = out["proxy-groups"].map(g => g.name);
if (!grpNames.includes("dhl_default") || !grpNames.includes("dhl_slot_01") || !grpNames.includes("dhl_slot_16") || !grpNames.includes("ExistingGroup")) {{
  throw new Error("missing groups: " + grpNames.join(","));
}}
const slot01 = out["proxy-groups"].find(g => g.name === "dhl_slot_01");
if (slot01.hidden !== true) throw new Error("dhl_slot_01 must be hidden:true");
const expected = {expected_json};
const domTiers = [
  ["dhl_dom_exact_", "dom-exact"],
  ["dhl_dom_p3_", "dom-p3"],
  ["dhl_dom_p2_", "dom-p2"],
  ["dhl_dom_p1_", "dom-p1"],
  ["dhl_dom_", "dom"]
];
for (const [name, hex] of expected) {{
  for (const [prefix, route] of domTiers) {{
    const domKey = prefix + hex;
    if (!out["rule-providers"][domKey]) throw new Error("missing " + domKey + " for " + name);
    if (out["rule-providers"][domKey].url !== "http://127.0.0.1:47891/flclash/rules/" + route + "/" + hex + ".yaml") {{
      throw new Error("bad " + route + " url for " + name);
    }}
  }}
  const appKey = "dhl_app_" + hex;
  if (!out["rule-providers"][appKey]) throw new Error("missing " + appKey + " for " + name);
  if (out["rule-providers"][appKey].url !== "http://127.0.0.1:47891/flclash/rules/app/" + hex + ".yaml") {{
    throw new Error("bad app url for " + name);
  }}
}}
const rules = out.rules;
const idxRange = (prefix) => {{
  const idxs = rules.map((r, i) => r.startsWith("RULE-SET," + prefix) ? i : -1).filter(i => i >= 0);
  if (idxs.length !== expected.length) throw new Error("bad rule count for " + prefix + ": " + idxs.length);
  return [idxs[0], idxs[idxs.length - 1]];
}};
const exactR = idxRange("dhl_dom_exact_");
const p3R = idxRange("dhl_dom_p3_");
const p2R = idxRange("dhl_dom_p2_");
const p1R = idxRange("dhl_dom_p1_");
const baseDomIdxs = rules.map((r, i) => r.startsWith("RULE-SET,dhl_dom_") && !r.startsWith("RULE-SET,dhl_dom_exact_") && !r.startsWith("RULE-SET,dhl_dom_p3_") && !r.startsWith("RULE-SET,dhl_dom_p2_") && !r.startsWith("RULE-SET,dhl_dom_p1_") ? i : -1).filter(i => i >= 0);
if (baseDomIdxs.length !== expected.length) throw new Error("bad base dom count: " + baseDomIdxs.length);
const baseR = [baseDomIdxs[0], baseDomIdxs[baseDomIdxs.length - 1]];
const appR = idxRange("dhl_app_");
const origIdx = rules.indexOf("MATCH,ExistingGroup");
const cnIdx = rules.indexOf("GEOSITE,cn,DIRECT");
if (!(exactR[1] < p3R[0] && p3R[1] < p2R[0] && p2R[1] < p1R[0] && p1R[1] < baseR[0] && baseR[1] < appR[0] && cnIdx > appR[1] && origIdx > cnIdx)) {{
  throw new Error("rule ordering violated: " + JSON.stringify({{ exactR, p3R, p2R, p1R, baseR, appR, cnIdx, origIdx }}));
}}
const out2 = main(out);
if (out2["proxy-groups"].length !== out["proxy-groups"].length) throw new Error("groups duplicated");
if (out2.rules.length !== out.rules.length) throw new Error("rules duplicated");
if (Object.keys(out["rule-providers"]).length !== 114) throw new Error("expected 114 rule-providers, got " + Object.keys(out["rule-providers"]).length);
console.log("JS_HOOK_OK");
"#
        );

        let output = std::process::Command::new("node")
            .arg("-e")
            .arg(&eval_script)
            .output();
        if let Ok(res) = output {
            assert!(
                res.status.success(),
                "JS 通用脚本核验失败：stdout={} stderr={}",
                String::from_utf8_lossy(&res.stdout),
                String::from_utf8_lossy(&res.stderr)
            );
            assert!(String::from_utf8_lossy(&res.stdout).contains("JS_HOOK_OK"));
        }
    }

    #[test]
    fn browser_vs_non_browser_connection_aggregation_filters_noise_and_nests_app_domains() {
        let cfg = FlClashRoutingConfig::default();
        let conns = vec![
            // 浏览器正常浏览（大小写混合进程名 + 站点预设自动归并）
            RawConnection { id: "1".into(), host: "x.com".into(), process: "MsEdge.exe".into(), rule: "RuleSet".into(), rule_payload: "dhl_dom_lu".into(), target: "鹿".into() },
            RawConnection { id: "2".into(), host: "pbs.twimg.com".into(), process: "msedge.exe".into(), rule: "RuleSet".into(), rule_payload: "dhl_dom_lu".into(), target: "鹿".into() },
            RawConnection { id: "3".into(), host: "github.com".into(), process: "chrome.exe".into(), rule: "RuleSet".into(), rule_payload: "dhl_dom_lu".into(), target: "鹿".into() },
            // 浏览器遥测噪声、纯 IP、localhost 必须被过滤
            RawConnection { id: "4".into(), host: "edgeservices.bing.com".into(), process: "msedge.exe".into(), rule: "Match".into(), rule_payload: "".into(), target: "DIRECT".into() },
            RawConnection { id: "5".into(), host: "edge.microsoft.com".into(), process: "msedge.exe".into(), rule: "Match".into(), rule_payload: "".into(), target: "DIRECT".into() },
            RawConnection { id: "6".into(), host: "clients2.google.com".into(), process: "chrome.exe".into(), rule: "Match".into(), rule_payload: "".into(), target: "三毛".into() },
            RawConnection { id: "7".into(), host: "127.0.0.1".into(), process: "msedge.exe".into(), rule: "Match".into(), rule_payload: "".into(), target: "DIRECT".into() },
            RawConnection { id: "8".into(), host: "localhost".into(), process: "msedge.exe".into(), rule: "Match".into(), rule_payload: "".into(), target: "DIRECT".into() },
            // 非浏览器进程请求不得泄露到 browser_sites，而是聚合成 other_apps 一应用一行
            RawConnection { id: "9".into(), host: "daily-cloudcode-pa.googleapis.com".into(), process: "agy.exe".into(), rule: "ProcessName".into(), rule_payload: "agy.exe".into(), target: "三毛".into() },
            RawConnection { id: "10".into(), host: "aicode.googleapis.com".into(), process: "agy.exe".into(), rule: "ProcessName".into(), rule_payload: "agy.exe".into(), target: "三毛".into() },
            RawConnection { id: "11".into(), host: "aicode.googleapis.com".into(), process: "agy.exe".into(), rule: "ProcessName".into(), rule_payload: "agy.exe".into(), target: "三毛".into() },
            RawConnection { id: "12".into(), host: "api.nrd.nie.163.com".into(), process: "WeChat.exe".into(), rule: "ProcessName".into(), rule_payload: "WeChat.exe".into(), target: "DIRECT".into() },
        ];

        let agg = aggregate_connections(&conns, &cfg, &["msedge.exe".into(), "agy.exe".into()]);

        // 1. browser_sites 仅含 x.com（合并了 twimg.com）与 github.com，不含 agy.exe/WeChat.exe 或遥测噪声
        assert_eq!(agg.browser_sites.len(), 2);
        let x_site = agg.browser_sites.iter().find(|s| s.domain == "x.com").unwrap();
        assert_eq!(x_site.label, "X / Twitter");
        assert_eq!(x_site.connection_count, 2);
        assert!(x_site.from_browser);
        assert!(agg.browser_sites.iter().any(|s| s.domain == "github.com"));
        assert!(!agg.browser_sites.iter().any(|s| s.domain.contains("bing") || s.domain.contains("aicode") || s.domain.contains("163")));

        // 2. other_apps 仅含非浏览器进程（agy.exe 置顶因为它是最近非浏览器前台应用，WeChat.exe 在后）
        assert_eq!(agg.other_apps.len(), 2);
        assert_eq!(agg.other_apps[0].process_name, "agy.exe");
        assert!(agg.other_apps[0].is_recent_foreground);
        assert_eq!(agg.other_apps[0].connection_count, 3);
        assert_eq!(agg.other_apps[0].domains.len(), 2);
        assert_eq!(agg.other_apps[0].domains[0].domain, "aicode.googleapis.com");
        assert_eq!(agg.other_apps[0].domains[0].connection_count, 2);
        assert_eq!(agg.other_apps[1].process_name, "WeChat.exe");

        // 3. all_apps 保留浏览器进程供「应用规则」页一键点选
        assert!(agg.all_apps.iter().any(|a| a.process_name.eq_ignore_ascii_case("msedge.exe")));
    }

    #[test]
    fn active_browser_site_context_requires_browser_foreground() {
        let cfg = FlClashRoutingConfig {
            domain_rules: vec![FlClashDomainRule {
                id: "r1".into(),
                pattern: "x.com".into(),
                match_type: "DOMAIN-SUFFIX".into(),
                target: "鹿".into(),
                outlet: None,
                label: "X".into(),
                enabled: true,
                extra_domains: vec![],
            }],
            ..FlClashRoutingConfig::default()
        };
        let raw = vec![RawConnection {
            id: "1".into(),
            host: "api.x.com".into(),
            process: "msedge.exe".into(),
            target: "鹿".into(),
            rule: "RULE-SET".into(),
            rule_payload: "dhl_dom_1".into(),
        }];
        let groups = vec!["鹿".to_string(), "三毛".to_string()];
        // 非浏览器前台时不显示站点出口芯片
        let non_browser_fg = vec!["Code.exe".into()];
        let agg_non = aggregate_connections(&raw, &cfg, &non_browser_fg);
        assert!(pick_active_browser_site_context(&agg_non, &non_browser_fg, &groups, &cfg).is_none());

        // 浏览器前台时准确返回 x.com -> 鹿
        let browser_fg = vec!["msedge.exe".into()];
        let agg_br = aggregate_connections(&raw, &cfg, &browser_fg);
        let ctx = pick_active_browser_site_context(&agg_br, &browser_fg, &groups, &cfg)
            .expect("浏览器前台应命中 x.com");
        assert_eq!(ctx.domain, "x.com");
        assert_eq!(ctx.current_target, "鹿");
        assert!(ctx.available_targets.contains(&"DIRECT".to_string()));
    }

    #[test]
    fn single_mode_routes_proxy_rules_to_primary_and_preserves_direct_and_multi_preferences() {
        let mut cfg = FlClashRoutingConfig {
            routing_mode: RoutingMode::Single,
            primary_group: Some("SubA".into()),
            domain_rules: vec![
                FlClashDomainRule {
                    id: "d1".into(),
                    label: String::new(),
                    pattern: "example.com".into(),
                    match_type: "DOMAIN-SUFFIX".into(),
                    extra_domains: vec![],
                    target: "SubB".into(),
                    outlet: None,
                    enabled: true,
                },
                FlClashDomainRule {
                    id: "d2".into(),
                    label: String::new(),
                    pattern: "local.cn".into(),
                    match_type: "DOMAIN-SUFFIX".into(),
                    extra_domains: vec![],
                    target: "DIRECT".into(),
                    outlet: None,
                    enabled: true,
                },
            ],
            app_rules: vec![FlClashAppRule {
                id: "a1".into(),
                label: String::new(),
                process_name: "tool.exe".into(),
                target: "SubB".into(),
                outlet: None,
                enabled: true,
            }],
            ..FlClashRoutingConfig::default()
        };

        let sub_a_dom = render_classical_yaml(&cfg, "dom", &fnv1a_32_hex("SubA"));
        assert!(sub_a_dom.contains("DOMAIN-SUFFIX,example.com"));
        assert!(!sub_a_dom.contains("local.cn"));
        let sub_b_dom = render_classical_yaml(&cfg, "dom", &fnv1a_32_hex("SubB"));
        assert!(sub_b_dom.contains(NOOP_DOMAIN_RULE));
        let direct_dom = render_classical_yaml(&cfg, "dom", &fnv1a_32_hex("DIRECT"));
        assert!(direct_dom.contains("DOMAIN-SUFFIX,local.cn"));
        let sub_a_app = render_classical_yaml(&cfg, "app", &fnv1a_32_hex("SubA"));
        assert!(sub_a_app.contains("PROCESS-NAME,tool.exe"));

        // 切回 Multi 模式后原有细粒度偏好完好恢复
        cfg.routing_mode = RoutingMode::Multi;
        let sub_b_dom_after = render_classical_yaml(&cfg, "dom", &fnv1a_32_hex("SubB"));
        assert!(sub_b_dom_after.contains("DOMAIN-SUFFIX,example.com"));
        let sub_a_dom_after = render_classical_yaml(&cfg, "dom", &fnv1a_32_hex("SubA"));
        assert!(sub_a_dom_after.contains(NOOP_DOMAIN_RULE));
    }

    #[test]
    fn legacy_routing_json_deserializes_with_multi_default() {
        let legacy = r#"{
            "schemaVersion": 1,
            "listenPort": 47891,
            "domainRules": [],
            "appRules": []
        }"#;
        let parsed: FlClashRoutingConfig = serde_json::from_str(legacy).unwrap();
        assert_eq!(parsed.routing_mode, RoutingMode::Multi);
        assert_eq!(parsed.primary_group, None);
    }

    #[test]
    fn migrate_rules_target_atomic_replaces_dead_group_and_keeps_direct() {
        let mut cfg = FlClashRoutingConfig {
            domain_rules: vec![
                FlClashDomainRule {
                    id: "d1".into(),
                    label: String::new(),
                    pattern: "a.com".into(),
                    match_type: "DOMAIN-SUFFIX".into(),
                    extra_domains: vec!["cdn.a.com".into()],
                    target: "DeadSub".into(),
                    outlet: None,
                    enabled: true,
                },
                FlClashDomainRule {
                    id: "d2".into(),
                    label: String::new(),
                    pattern: "cn.example".into(),
                    match_type: "DOMAIN-SUFFIX".into(),
                    extra_domains: vec![],
                    target: "DIRECT".into(),
                    outlet: None,
                    enabled: true,
                },
            ],
            app_rules: vec![FlClashAppRule {
                id: "a1".into(),
                label: String::new(),
                process_name: "app.exe".into(),
                target: "DeadSub".into(),
                outlet: None,
                enabled: true,
            }],
            ..FlClashRoutingConfig::default()
        };

        let report = migrate_rules_target_atomic(&mut cfg, &["DeadSub".into()], "LiveSub", true).unwrap();
        assert_eq!(report.migrated_domain_count, 1);
        assert_eq!(report.migrated_app_count, 1);
        assert_eq!(cfg.domain_rules[0].target, "LiveSub");
        assert_eq!(cfg.domain_rules[1].target, "DIRECT");
        assert_eq!(cfg.app_rules[0].target, "LiveSub");
        assert_eq!(cfg.routing_mode, RoutingMode::Single);
        assert_eq!(cfg.primary_group.as_deref(), Some("LiveSub"));
    }

    #[test]
    fn parse_subscription_info_accepts_both_mihomo_pascal_and_sqlite_camel_case() {
        let lower = parse_subscription_info_json(
            r#"{"upload":100,"download":200,"total":1000,"expire":0}"#,
        )
        .unwrap();
        assert_eq!(lower.upload, 100);
        assert_eq!(lower.download, 200);
        assert_eq!(lower.total, 1000);
        assert_eq!(lower.expire, None);

        let upper_val = serde_json::json!({
            "Upload": 10,
            "Download": 40,
            "Total": 100,
            "Expire": 1800000000u64
        });
        let upper = parse_subscription_info_value(&upper_val).unwrap();
        assert_eq!(upper.upload, 10);
        assert_eq!(upper.download, 40);
        assert_eq!(upper.total, 100);
        assert_eq!(upper.expire, Some(1800000000));
    }

    #[test]
    fn evaluate_routing_health_detects_exhausted_low_traffic_expired_missing_and_no_alive_nodes() {
        let now_ms = 1_800_000_000_000u64;
        let now_secs = now_ms / 1000;
        let cfg = FlClashRoutingConfig {
            routing_mode: RoutingMode::Multi,
            primary_group: Some("SubLow".into()),
            domain_rules: vec![
                FlClashDomainRule {
                    id: "d1".into(),
                    label: String::new(),
                    pattern: "a.com".into(),
                    match_type: "DOMAIN-SUFFIX".into(),
                    extra_domains: vec![],
                    target: "GhostSub".into(),
                    outlet: None,
                    enabled: true,
                },
                FlClashDomainRule {
                    id: "d2".into(),
                    label: String::new(),
                    pattern: "b.com".into(),
                    match_type: "DOMAIN-SUFFIX".into(),
                    extra_domains: vec![],
                    target: "SubExpired".into(),
                    outlet: None,
                    enabled: true,
                },
                FlClashDomainRule {
                    id: "d3".into(),
                    label: String::new(),
                    pattern: "c.com".into(),
                    match_type: "DOMAIN-SUFFIX".into(),
                    extra_domains: vec![],
                    target: "SubEmpty".into(),
                    outlet: None,
                    enabled: true,
                },
                FlClashDomainRule {
                    id: "d4".into(),
                    label: String::new(),
                    pattern: "d.com".into(),
                    match_type: "DOMAIN-SUFFIX".into(),
                    extra_domains: vec![],
                    target: "SubDead".into(),
                    outlet: None,
                    enabled: true,
                },
            ],
            app_rules: vec![],
            ..FlClashRoutingConfig::default()
        };
        let groups = vec![
            RawProxyGroupDetail {
                name: "SubLow".into(),
                group_type: "Selector".into(),
                now: Some("N1".into()),
                now_alive: Some(true),
                all_nodes: vec!["N1".into()],
                alive_nodes: 1,
                total_nodes: 1,
                is_builtin: false,
                is_preferred: true,
            },
            RawProxyGroupDetail {
                name: "SubExpired".into(),
                group_type: "Selector".into(),
                now: Some("E1".into()),
                now_alive: Some(true),
                all_nodes: vec!["E1".into()],
                alive_nodes: 1,
                total_nodes: 1,
                is_builtin: false,
                is_preferred: true,
            },
            RawProxyGroupDetail {
                name: "SubEmpty".into(),
                group_type: "Selector".into(),
                now: Some("M1".into()),
                now_alive: Some(true),
                all_nodes: vec!["M1".into()],
                alive_nodes: 1,
                total_nodes: 1,
                is_builtin: false,
                is_preferred: true,
            },
            RawProxyGroupDetail {
                name: "SubDead".into(),
                group_type: "Selector".into(),
                now: Some("D1".into()),
                now_alive: Some(false),
                all_nodes: vec!["D1".into()],
                alive_nodes: 0,
                total_nodes: 2,
                is_builtin: false,
                is_preferred: true,
            },
        ];
        let providers = vec![
            RawProxyProviderDetail {
                name: "P_Exp".into(),
                vehicle_type: "HTTP".into(),
                subscription_info: Some(SubscriptionTrafficInfo {
                    upload: 10,
                    download: 10,
                    total: 1000,
                    expire: Some(now_secs - 10),
                }),
                node_names: vec!["E1".into()],
                alive_nodes: 1,
                total_nodes: 1,
            },
            RawProxyProviderDetail {
                name: "P_Empty".into(),
                vehicle_type: "HTTP".into(),
                subscription_info: Some(SubscriptionTrafficInfo {
                    upload: 500,
                    download: 600,
                    total: 1000,
                    expire: Some(now_secs + 3600),
                }),
                node_names: vec!["M1".into()],
                alive_nodes: 1,
                total_nodes: 1,
            },
        ];
        let profile_sub = SubscriptionTrafficInfo {
            upload: 400,
            download: 570,
            total: 1000,
            expire: Some(now_secs + 86_400),
        };
        let snap = evaluate_routing_health(
            &cfg,
            true,
            None,
            &groups,
            &providers,
            Some(&profile_sub),
            vec![],
            0,
            false,
            now_ms,
        );
        assert!(snap.has_severe_alert);
        let find = |n: &str| snap.subscriptions.iter().find(|s| s.name == n).unwrap();
        assert_eq!(find("SubLow").issue_code, SubscriptionIssueCode::LowTraffic);
        assert_eq!(find("SubExpired").issue_code, SubscriptionIssueCode::Expired);
        assert_eq!(find("SubEmpty").issue_code, SubscriptionIssueCode::Exhausted);
        assert_eq!(find("SubDead").issue_code, SubscriptionIssueCode::NoAliveNodes);
        assert_eq!(find("GhostSub").issue_code, SubscriptionIssueCode::Missing);
        assert_eq!(find("GhostSub").referenced_rule_count, 1);

        // Single 模式下主订阅健康时，历史悬空订阅规则应降级为 Warning 提醒
        let mut single_cfg = cfg.clone();
        single_cfg.routing_mode = RoutingMode::Single;
        single_cfg.primary_group = Some("SubLow".into());
        let single_snap = evaluate_routing_health(
            &single_cfg,
            true,
            None,
            &groups,
            &providers,
            Some(&profile_sub),
            vec![],
            0,
            false,
            now_ms,
        );
        let ghost_alert = single_snap
            .alerts
            .iter()
            .find(|a| a.code == "missing")
            .unwrap();
        assert_eq!(ghost_alert.severity, HealthSeverity::Warning);
        assert!(!single_snap.has_severe_alert);
    }

    #[test]
    fn proxy_error_monitor_enforces_ring_buffer_cap_window_threshold_dedup_and_clear() {
        let mut mon = ProxyErrorMonitor::default();
        // 去重：2s 内重复相同主机与摘要不重复计数
        assert!(mon.record_proxy_error(10_000, "api.example.com", "SubA", "代理连接超时", false));
        assert!(!mon.record_proxy_error(11_000, "api.example.com", "SubA", "代理连接超时", false));
        assert_eq!(mon.snapshot(11_000).1, 1);
        assert!(!mon.snapshot(11_000).2);

        // 窗口内达到 3 次立刻触发告警
        assert!(mon.record_proxy_error(13_000, "b.example.com", "SubA", "代理连接超时", false));
        assert!(mon.record_proxy_error(15_000, "c.example.com", "SubA", "代理拨号失败", false));
        let (list, win_cnt, active) = mon.snapshot(15_000);
        assert_eq!(win_cnt, 3);
        assert!(active);
        assert_eq!(list[0].host, "c.example.com");

        // 超过 20 条上限严格环形裁剪
        for i in 0..30u64 {
            mon.record_proxy_error(20_000 + i * 3_000, &format!("h{i}.example.com"), "SubA", "代理连接超时", false);
        }
        assert_eq!(mon.snapshot(120_000).0.len(), MAX_ERROR_RECORDS);

        // 清空后立即复位
        mon.clear(130_000);
        let (cleared, c_win, c_active) = mon.snapshot(130_000);
        assert!(cleared.is_empty());
        assert_eq!(c_win, 0);
        assert!(!c_active);

        // fatal 日志（proxy not found）单次即触发；噪声日志必须被忽略
        let noise = r#"{"type":"warning","payload":"dns resolve failed: AAAA foo.local"}"#;
        assert!(parse_mihomo_log_line(noise).is_none());
        let missing_proxy = r#"{"type":"error","payload":"[TCP] 127.0.0.1:1 --> x.com:443 proxy DeadSub not found"}"#;
        let parsed = parse_mihomo_log_line(missing_proxy).unwrap();
        assert_eq!(parsed.0, "x.com");
        assert_eq!(parsed.1, "DeadSub");
        assert!(parsed.3);
        assert!(mon.record_proxy_error(135_000, &parsed.0, &parsed.1, &parsed.2, parsed.3));
        assert!(mon.snapshot(135_000).2);
    }

    #[test]
    fn yaml_proxy_extractor_supports_flow_and_block_and_filters_info_nodes_only() {
        let dir = temp_dir("yaml-pool");
        let prof_dir = dir.join("profiles");
        std::fs::create_dir_all(&prof_dir).unwrap();

        std::fs::write(
            prof_dir.join("1001.yaml"),
            "proxies:\n  - { name: '剩余流量：99 GB', type: ss, server: s0.invalid, port: 443 }\n  - { name: '日本 01', type: vless, server: s1.invalid, port: 443, network: ws, ws-opts: { path: /ws, headers: { Host: h1.invalid } } }\n  - { name: '日本 01', type: anytls, server: s2.invalid, port: 8443 }\n  - { name: 建议一天更新一次订阅, type: ss, server: s3.invalid, port: 443 }\nproxy-groups:\n  - name: G1\n",
        )
        .unwrap();
        std::fs::write(
            prof_dir.join("1002.yaml"),
            "proxies:\n  -\n    name: '距离下次重置剩余：20 天'\n    type: vless\n    server: s4.invalid\n    port: 443\n  -\n    name: '套餐到期：2027-01-12'\n    type: vless\n    server: s5.invalid\n    port: 443\n  -\n    name: '香港家宽 · 流量紧张'\n    type: vless\n    server: s6.invalid\n    port: 2053\n    reality-opts:\n      public-key: pubkey_placeholder\n      short-id: 1234\n    xhttp-opts:\n      path: /x\n      mode: stream-one\n",
        )
        .unwrap();
        std::fs::write(
            prof_dir.join("2003.yaml"),
            "proxies:\n  - name: CustomNode\n    type: http\n    server: s7.invalid\n    port: 7155\n    tls: true\nproxy-groups:\n  - name: G2\n",
        )
        .unwrap();

        let profiles = vec![
            FlClashProfileRecord {
                id: "1001".into(),
                label: "SubAlpha".into(),
                current_group_name: None,
                subscription_info: None,
                extend_type: "script".into(),
                script_id: None,
                selected_map: HashMap::new(),
                last_update_date: None,
                order: Some(1),
            },
            FlClashProfileRecord {
                id: "1002".into(),
                label: "SubBeta".into(),
                current_group_name: None,
                subscription_info: None,
                extend_type: "standard".into(),
                script_id: None,
                selected_map: HashMap::new(),
                last_update_date: None,
                order: Some(2),
            },
            FlClashProfileRecord {
                id: "2003".into(),
                label: "SubAlpha".into(),
                current_group_name: None,
                subscription_info: None,
                extend_type: "standard".into(),
                script_id: None,
                selected_map: HashMap::new(),
                last_update_date: None,
                order: Some(3),
            },
        ];

        let pool = build_proxy_pool_from_dir(&dir, &profiles);
        assert_eq!(pool.node_count, 4);
        assert!(pool.yaml.contains("proxies:\n"));
        assert!(pool.yaml.contains("[SubAlpha#1001] 日本 01"));
        assert!(pool.yaml.contains("[SubAlpha#1001] 日本 01 #2"));
        assert!(pool.yaml.contains("[SubBeta] 香港家宽 · 流量紧张"));
        assert!(pool.yaml.contains("reality-opts:"));
        assert!(pool.yaml.contains("ws-opts: { path: /ws, headers: { Host: h1.invalid } }"));
        assert!(pool.yaml.contains("[SubAlpha#2003] CustomNode"));
        assert!(!pool.yaml.contains("剩余流量"));
        assert!(!pool.yaml.contains("套餐到期"));
        assert!(!pool.yaml.contains("距离下次重置"));
        assert!(!pool.yaml.contains("更新一次订阅"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn slot_allocation_reuses_slots_overflows_safely_and_preserves_single_mode_preferences() {
        let mut cfg = FlClashRoutingConfig::default();
        let _ = upsert_domain_rule_atomic(
            &mut cfg,
            FlClashDomainRule {
                id: String::new(),
                label: "A".into(),
                pattern: "a.example".into(),
                match_type: "DOMAIN-SUFFIX".into(),
                extra_domains: vec![],
                target: String::new(),
                outlet: Some(RouteOutletSpec::ProfileNode {
                    profile_id: "p1".into(),
                    profile_label: "P1".into(),
                    node_name: "TW-01".into(),
                }),
                enabled: true,
            },
        )
        .unwrap();
        let _ = upsert_app_rule_atomic(
            &mut cfg,
            FlClashAppRule {
                id: String::new(),
                label: String::new(),
                process_name: "app1.exe".into(),
                target: String::new(),
                outlet: Some(RouteOutletSpec::ProfileNode {
                    profile_id: "p1".into(),
                    profile_label: "P1".into(),
                    node_name: "TW-01".into(),
                }),
                enabled: true,
            },
        )
        .unwrap();
        assert_eq!(cfg.slot_bindings.len(), 1);
        let shared_slot = cfg.slot_bindings.get("node:p1:TW-01").unwrap().clone();
        assert!(render_classical_yaml(&cfg, "dom", &fnv1a_32_hex(&shared_slot)).contains("a.example"));
        assert!(render_classical_yaml(&cfg, "app", &fnv1a_32_hex(&shared_slot)).contains("app1.exe"));

        for i in 1..=17u32 {
            let _ = upsert_domain_rule_atomic(
                &mut cfg,
                FlClashDomainRule {
                    id: String::new(),
                    label: String::new(),
                    pattern: format!("s{i}.example"),
                    match_type: "DOMAIN-SUFFIX".into(),
                    extra_domains: vec![],
                    target: String::new(),
                    outlet: Some(RouteOutletSpec::ProfileNode {
                        profile_id: "p1".into(),
                        profile_label: "P1".into(),
                        node_name: format!("N-{i:02}"),
                    }),
                    enabled: true,
                },
            )
            .unwrap();
        }
        let report = sync_slot_bindings(&mut cfg);
        assert_eq!(cfg.slot_bindings.len(), SLOT_COUNT);
        assert_eq!(report.overflow_keys.len(), 2);

        cfg.routing_mode = RoutingMode::Single;
        let single_def_yaml = render_classical_yaml(&cfg, "dom", &fnv1a_32_hex(DEFAULT_OUTLET_GROUP));
        assert!(single_def_yaml.contains("s1.example"));
        assert!(render_classical_yaml(&cfg, "dom", &fnv1a_32_hex(&shared_slot)).contains(NOOP_DOMAIN_RULE));
        cfg.routing_mode = RoutingMode::Multi;
        assert!(render_classical_yaml(&cfg, "app", &fnv1a_32_hex(&shared_slot)).contains("app1.exe"));
    }

    #[test]
    fn outlet_resolver_falls_back_on_missing_node_and_deleted_profile_with_alerts() {
        let dir = temp_dir("resolver");
        let profiles = vec![FlClashProfileRecord {
            id: "p1".into(),
            label: "Alpha".into(),
            current_group_name: Some("G1".into()),
            subscription_info: None,
            extend_type: "script".into(),
            script_id: None,
            selected_map: HashMap::from([("G1".into(), "JP-01".into())]),
            last_update_date: None,
            order: Some(1),
        }];
        let mut pool = ProxyPoolSnapshot::default();
        pool.profile_prefixes.insert("p1".into(), "Alpha".into());
        pool.profile_nodes.insert(
            "p1".into(),
            vec![("JP-01".into(), "[Alpha] JP-01".into(), "vless".into())],
        );
        pool.to_kernel.insert(("p1".into(), "JP-01".into()), "[Alpha] JP-01".into());
        pool.from_kernel
            .insert("[Alpha] JP-01".into(), ("p1".into(), "Alpha".into(), "JP-01".into()));

        let mut cfg = FlClashRoutingConfig::default();
        cfg.default_outlet = Some(RouteOutletSpec::ProfileAuto {
            profile_id: "p1".into(),
            profile_label: "Alpha".into(),
        });
        let _ = upsert_domain_rule_atomic(
            &mut cfg,
            FlClashDomainRule {
                id: String::new(),
                label: String::new(),
                pattern: "old-node.example".into(),
                match_type: "DOMAIN-SUFFIX".into(),
                extra_domains: vec![],
                target: String::new(),
                outlet: Some(RouteOutletSpec::ProfileNode {
                    profile_id: "p1".into(),
                    profile_label: "Alpha".into(),
                    node_name: "GONE-NODE".into(),
                }),
                enabled: true,
            },
        )
        .unwrap();
        let _ = upsert_domain_rule_atomic(
            &mut cfg,
            FlClashDomainRule {
                id: String::new(),
                label: String::new(),
                pattern: "old-prof.example".into(),
                match_type: "DOMAIN-SUFFIX".into(),
                extra_domains: vec![],
                target: String::new(),
                outlet: Some(RouteOutletSpec::ProfileAuto {
                    profile_id: "deleted-prof".into(),
                    profile_label: "Deleted".into(),
                }),
                enabled: true,
            },
        )
        .unwrap();

        let disc = FlClashDiscovery {
            data_dir: dir.clone(),
            controller: Some("127.0.0.1:9090".into()),
            secret: None,
            current_profile_id: Some("p1".into()),
            active_profile_label: Some("Alpha".into()),
            current_group_name: Some("G1".into()),
            profile_subscription_info: None,
            extend_type: Some("script".into()),
            script_id: None,
            script_path: None,
            script_has_hook: true,
            active_profile_has_script: true,
            script_has_universal_hook: true,
            script_has_tiered_dom_hook: true,
            backup_exists: false,
            all_profiles: profiles,
        };
        let mut health = RoutingHealthSnapshot {
            connected: true,
            ..RoutingHealthSnapshot::default()
        };
        let (_, slots, def_res) = build_profile_catalog_and_augment_health(
            &cfg,
            &disc,
            &pool,
            &HashMap::new(),
            &mut health,
            true,
            true,
            1_800_000_000_000,
        );
        assert_eq!(def_res.kernel_node.as_deref(), Some("[Alpha] JP-01"));
        assert_eq!(slots.len(), 2);
        assert!(slots.iter().all(|s| s.fallback_used && s.resolved_node.as_deref() == Some("[Alpha] JP-01")));
        assert!(health.alerts.iter().any(|a| a.code == "profile_missing" && a.can_migrate));
        assert!(health.alerts.iter().any(|a| a.code == "node_missing" && a.can_migrate));

        let _ = upsert_domain_rule_atomic(
            &mut cfg,
            FlClashDomainRule {
                id: String::new(),
                label: String::new(),
                pattern: "direct.example".into(),
                match_type: "DOMAIN-SUFFIX".into(),
                extra_domains: vec![],
                target: "DIRECT".into(),
                outlet: Some(RouteOutletSpec::Direct),
                enabled: true,
            },
        )
        .unwrap();
        let rep = migrate_outlet_atomic(
            &mut cfg,
            Some("deleted-prof"),
            None,
            None,
            RouteOutletSpec::ProfileAuto {
                profile_id: "p1".into(),
                profile_label: "Alpha".into(),
            },
        )
        .unwrap();
        assert_eq!(rep.migrated_domain_count, 1);
        let direct_rule = cfg.domain_rules.iter().find(|r| r.pattern == "direct.example").unwrap();
        assert_eq!(direct_rule.outlet, Some(RouteOutletSpec::Direct));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn real_local_routing_json_deserializes_losslessly_readonly() {
        let p = Path::new(r"D:\DesktopHub-Data\flclash_routing.json");
        if !p.exists() {
            return;
        }
        let raw = std::fs::read_to_string(p).unwrap();
        let parsed: FlClashRoutingConfig = serde_json::from_str(&raw).unwrap();
        let total = parsed.domain_rules.len() + parsed.app_rules.len();
        assert!(total > 0, "本机现有分流规则应无损反序列化");
        let mut copy = parsed;
        let _ = sync_slot_bindings(&mut copy);
        assert_eq!(copy.domain_rules.len() + copy.app_rules.len(), total);
    }

    #[test]
    fn readonly_discovery_matches_real_local_flclash_if_present() {
        let data_dir = resolve_flclash_data_dir(None);
        if !data_dir.join("shared_preferences.json").exists() {
            return;
        }
        let disc = discover_flclash_in_dir(&data_dir);
        assert!(disc.controller.is_some(), "应能读取本机 external-controller");
        assert!(disc.current_profile_id.is_some(), "应能读取本机 currentProfileId");
        if data_dir.join("database.sqlite").exists() {
            assert!(
                disc.active_profile_label.is_some(),
                "纯 Rust 只读 SQLite 解析器应能读出当前 profile label"
            );
            assert!(
                !disc.all_profiles.is_empty(),
                "纯 Rust 只读 SQLite 解析器应能读出全部已导入配置"
            );
            assert!(
                read_profile_from_sqlite_readonly(&data_dir.join("database.sqlite"), disc.current_profile_id.as_deref().unwrap())
                    .unwrap()
                    .is_some(),
                "单配置兼容读取入口应正常工作"
            );
            let pool = build_proxy_pool_from_dir(&data_dir, &disc.all_profiles);
            assert!(pool.node_count > 0, "应能从本机真实配置抽取出节点");
            assert!(
                disc.script_path.is_some(),
                "当前激活配置应解析出 script_path"
            );
        }
    }

    #[test]
    fn idle_and_muted_subscriptions_suppress_alerts_and_severe_dot() {
        let now_ms = 1_800_000_000_000u64;
        let groups = vec![
            RawProxyGroupDetail {
                name: "IdleDead".into(),
                group_type: "Selector".into(),
                now: None,
                now_alive: Some(false),
                all_nodes: vec![],
                alive_nodes: 0,
                total_nodes: 0,
                is_builtin: false,
                is_preferred: false,
            },
            RawProxyGroupDetail {
                name: "UsedDead".into(),
                group_type: "Selector".into(),
                now: None,
                now_alive: Some(false),
                all_nodes: vec![],
                alive_nodes: 0,
                total_nodes: 0,
                is_builtin: false,
                is_preferred: false,
            },
        ];
        let mut cfg = FlClashRoutingConfig {
            routing_mode: RoutingMode::Multi,
            domain_rules: vec![FlClashDomainRule {
                id: "r1".into(),
                label: "Test".into(),
                pattern: "example.org".into(),
                match_type: "DOMAIN-SUFFIX".into(),
                extra_domains: vec![],
                target: "UsedDead".into(),
                outlet: None,
                enabled: true,
            }],
            ..FlClashRoutingConfig::default()
        };

        let snap = evaluate_routing_health(
            &cfg,
            true,
            None,
            &groups,
            &[],
            None,
            vec![ProxyErrorRecord {
                id: 1,
                timestamp_ms: now_ms,
                source: "proxy".into(),
                host: "x.example".into(),
                target: "UsedDead".into(),
                summary: "超时".into(),
            }],
            3,
            true,
            now_ms,
        );
        assert!(!snap.alerts.iter().any(|a| a.target.as_deref() == Some("IdleDead")), "闲置失效订阅默认不应告警");
        assert!(snap.alerts.iter().any(|a| a.target.as_deref() == Some("UsedDead")), "在用失效订阅未静音时应告警");
        assert!(snap.has_severe_alert);

        cfg.set_profile_muted(Some("prof-used"), Some("UsedDead"), true);
        let muted_snap = evaluate_routing_health(
            &cfg,
            true,
            None,
            &groups,
            &[],
            None,
            vec![ProxyErrorRecord {
                id: 1,
                timestamp_ms: now_ms,
                source: "proxy".into(),
                host: "x.example".into(),
                target: "[UsedDead] Node1".into(),
                summary: "超时".into(),
            }],
            3,
            true,
            now_ms,
        );
        assert!(muted_snap.alerts.is_empty(), "已静音订阅及其报错不应再触发顶栏告警");
        assert!(!muted_snap.has_severe_alert);
        assert!(muted_snap.subscriptions.iter().find(|s| s.name == "UsedDead").unwrap().muted);

        cfg.set_profile_muted(Some("prof-used"), Some("UsedDead"), false);
        assert!(!cfg.is_profile_muted("prof-used", "UsedDead"));
    }

    #[test]
    fn fixed_hub_yaml_and_ensure_file_are_clean_and_idempotent() {
        let yaml = build_fixed_hub_yaml(47891);
        assert!(yaml.contains("dhl_all_profiles"));
        assert!(yaml.contains("http://127.0.0.1:47891/flclash/proxies/all.yaml"));
        assert!(yaml.contains("dhl_default"));
        assert!(yaml.contains("DOMAIN-SUFFIX,imap.gmail.com,dhl_default"));
        assert!(yaml.contains("DOMAIN-SUFFIX,mail.google.com,dhl_default"));
        assert!(!yaml.contains("token") && !yaml.contains("password"));

        let base = std::env::var("HUB_LITE_TEST_ROOT")
            .map(PathBuf::from)
            .unwrap_or_else(|_| std::env::temp_dir());
        let dir = base.join(format!("dhl-hub-yaml-{}", std::process::id()));
        let path1 = ensure_hub_config_file(&dir, 47891).unwrap();
        assert!(path1.exists());
        let path2 = ensure_hub_config_file(&dir, 47891).unwrap();
        assert_eq!(path1, path2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_flclash_local_proxy_handles_yaml_auth_and_redacts_debug() {
        let yaml_block = r#"
mixed-port: 7890
authentication:
  - "syn_user:syn_pass_123"
tun:
  enable: true
"#;
        let ep = parse_flclash_local_proxy(None, Some(yaml_block)).expect("应解析出本地代理");
        assert_eq!(ep.host, "127.0.0.1");
        assert_eq!(ep.port, 7890);
        assert_eq!(ep.tun_enabled, Some(true));
        assert_eq!(ep.auth_basic.as_deref(), Some("syn_user:syn_pass_123"));
        let dbg = format!("{ep:?}");
        assert!(!dbg.contains("syn_pass_123"), "Debug 输出必须脱敏认证密码");
        assert!(dbg.contains("<redacted>"));

        let yaml_inline = "port: 7897\nauthentication: [\"u:p\"]\n";
        let ep2 = parse_flclash_local_proxy(None, Some(yaml_inline)).unwrap();
        assert_eq!(ep2.port, 7897);
        assert_eq!(ep2.auth_basic.as_deref(), Some("u:p"));

        let sp = r#"{"flutter.config":"{\"patchClashConfig\":{\"mixed-port\":7892,\"tun\":{\"enable\":false}}}"}"#;
        let ep3 = parse_flclash_local_proxy(Some(sp), None).unwrap();
        assert_eq!(ep3.port, 7892);
        assert_eq!(ep3.tun_enabled, Some(false));
    }

    #[test]
    fn gmail_preset_and_ensure_rule_cover_imap_gmail() {
        let presets = builtin_site_presets();
        let gmail = presets.iter().find(|p| p.id == "gmail").expect("应内置 gmail 预设");
        assert_eq!(gmail.primary_domain, "imap.gmail.com");
        assert!(gmail.extra_domains.iter().any(|d| d == "mail.google.com"));

        let mut cfg = FlClashRoutingConfig::default();
        assert!(ensure_gmail_routing_rule(&mut cfg));
        assert!(!ensure_gmail_routing_rule(&mut cfg), "重复调用应幂等");
        assert_eq!(cfg.domain_rules.len(), 1);
        assert_eq!(cfg.domain_rules[0].pattern, "imap.gmail.com");
    }

    fn simulate_tiered_mihomo_match(config: &FlClashRoutingConfig, host: &str) -> Option<&'static str> {
        let targets = universal_fixed_targets();
        for tier_kind in DOMAIN_TIER_KINDS {
            for target in &targets {
                let yaml = render_classical_yaml(config, tier_kind, &fnv1a_32_hex(target));
                for line in yaml.lines().skip(1) {
                    let Some(rule) = line.trim().strip_prefix("- ") else {
                        continue;
                    };
                    if rule == NOOP_DOMAIN_RULE {
                        continue;
                    }
                    let Some((mtype, pat)) = rule.split_once(',') else {
                        continue;
                    };
                    if host_matches_domain(host, pat, mtype) {
                        return Some(*target);
                    }
                }
            }
        }
        None
    }

    #[test]
    fn tiered_domain_routing_prevents_parent_shadowing_and_detects_conflicts() {
        // 1. gmail.com (dhl_slot_01) 与 imap.gmail.com (dhl_slot_08) 跨槽优先级
        let mut cfg = FlClashRoutingConfig::default();
        cfg.slot_bindings.insert("auto:p_parent".into(), "dhl_slot_01".into());
        cfg.slot_bindings.insert("auto:p_imap".into(), "dhl_slot_08".into());
        let _ = upsert_domain_rule_atomic(
            &mut cfg,
            FlClashDomainRule {
                id: "r-imap".into(),
                label: "Gmail IMAP".into(),
                pattern: "imap.gmail.com".into(),
                match_type: "DOMAIN-SUFFIX".into(),
                extra_domains: vec![],
                target: String::new(),
                outlet: Some(RouteOutletSpec::ProfileAuto {
                    profile_id: "p_imap".into(),
                    profile_label: "ImapSub".into(),
                }),
                enabled: true,
            },
        )
        .unwrap();
        // 动态新增父域 gmail.com：affected 必须包含子域规则所在的 dhl_slot_08
        let (_, aff_parent) = upsert_domain_rule_atomic(
            &mut cfg,
            FlClashDomainRule {
                id: "r-parent".into(),
                label: "Gmail Parent".into(),
                pattern: "gmail.com".into(),
                match_type: "DOMAIN-SUFFIX".into(),
                extra_domains: vec![],
                target: String::new(),
                outlet: Some(RouteOutletSpec::ProfileAuto {
                    profile_id: "p_parent".into(),
                    profile_label: "ParentSub".into(),
                }),
                enabled: true,
            },
        )
        .unwrap();
        assert!(
            aff_parent.iter().any(|t| t == "dhl_slot_08"),
            "新增父域后应将升级为 P1 的子域槽位 dhl_slot_08 加入热重载集合：{aff_parent:?}"
        );
        assert_eq!(simulate_tiered_mihomo_match(&cfg, "imap.gmail.com"), Some("dhl_slot_08"));
        assert_eq!(simulate_tiered_mihomo_match(&cfg, "sub.imap.gmail.com"), Some("dhl_slot_08"));
        assert_eq!(simulate_tiered_mihomo_match(&cfg, "mail.gmail.com"), Some("dhl_slot_01"));
        assert_eq!(simulate_tiered_mihomo_match(&cfg, "gmail.com"), Some("dhl_slot_01"));
        // 向后兼容：兜底层 dom 仍包含 imap.gmail.com
        assert!(render_classical_yaml(&cfg, "dom", &fnv1a_32_hex("dhl_slot_08")).contains("imap.gmail.com"));
        // 分层路由路径校验
        assert_eq!(parse_rule_route("/flclash/rules/dom-exact/01020304.yaml"), Some(("dom-exact", "01020304")));
        assert_eq!(parse_rule_route("/flclash/rules/dom-p3/01020304.yaml"), Some(("dom-p3", "01020304")));
        assert_eq!(parse_rule_route("/flclash/rules/dom-p2/01020304.yaml"), Some(("dom-p2", "01020304")));
        assert_eq!(parse_rule_route("/flclash/rules/dom-p1/01020304.yaml"), Some(("dom-p1", "01020304")));
        assert_eq!(provider_name("dom-exact", "DIRECT"), format!("dhl_dom_exact_{}", fnv1a_32_hex("DIRECT")));

        let overlaps = analyze_domain_rule_overlaps(&cfg);
        let imap_ov = overlaps.iter().find(|o| o.rule_id == "r-imap").expect("imap 应标记为优先");
        assert_eq!(imap_ov.kind, DomainOverlapKind::Prioritized);
        assert_eq!(imap_ov.tier, DomainRuleTier::P1);
        assert_eq!(imap_ov.related_domains, vec!["gmail.com"]);
        assert!(!overlaps.iter().any(|o| o.rule_id == "r-parent"));

        // 2. 三级子域 a.b.example.com (dhl_slot_03) > b.example.com (dhl_slot_02) > example.com (dhl_slot_01)
        let mut cfg3 = FlClashRoutingConfig::default();
        cfg3.slot_bindings.insert("auto:l1".into(), "dhl_slot_01".into());
        cfg3.slot_bindings.insert("auto:l2".into(), "dhl_slot_02".into());
        cfg3.slot_bindings.insert("auto:l3".into(), "dhl_slot_03".into());
        for (id, pat, pid) in [
            ("l1", "example.com", "l1"),
            ("l2", "b.example.com", "l2"),
            ("l3", "a.b.example.com", "l3"),
        ] {
            let _ = upsert_domain_rule_atomic(
                &mut cfg3,
                FlClashDomainRule {
                    id: id.into(),
                    label: String::new(),
                    pattern: pat.into(),
                    match_type: "DOMAIN-SUFFIX".into(),
                    extra_domains: vec![],
                    target: String::new(),
                    outlet: Some(RouteOutletSpec::ProfileAuto {
                        profile_id: pid.into(),
                        profile_label: pid.into(),
                    }),
                    enabled: true,
                },
            )
            .unwrap();
        }
        assert_eq!(simulate_tiered_mihomo_match(&cfg3, "a.b.example.com"), Some("dhl_slot_03"));
        assert_eq!(simulate_tiered_mihomo_match(&cfg3, "x.a.b.example.com"), Some("dhl_slot_03"));
        assert_eq!(simulate_tiered_mihomo_match(&cfg3, "b.example.com"), Some("dhl_slot_02"));
        assert_eq!(simulate_tiered_mihomo_match(&cfg3, "c.example.com"), Some("dhl_slot_01"));
        assert!(render_classical_yaml(&cfg3, "dom-p2", &fnv1a_32_hex("dhl_slot_03")).contains("a.b.example.com"));
        assert!(render_classical_yaml(&cfg3, "dom-p1", &fnv1a_32_hex("dhl_slot_02")).contains("b.example.com"));

        // 3. DOMAIN,gmail.com 与 DOMAIN-SUFFIX,imap.gmail.com 互不误伤
        let mut cfg_exact_vs_sub = FlClashRoutingConfig::default();
        cfg_exact_vs_sub.slot_bindings.insert("auto:e1".into(), "dhl_slot_01".into());
        cfg_exact_vs_sub.slot_bindings.insert("auto:s1".into(), "dhl_slot_08".into());
        cfg_exact_vs_sub.domain_rules = vec![
            FlClashDomainRule {
                id: "e1".into(),
                label: String::new(),
                pattern: "gmail.com".into(),
                match_type: "DOMAIN".into(),
                extra_domains: vec![],
                target: "E1".into(),
                outlet: Some(RouteOutletSpec::ProfileAuto { profile_id: "e1".into(), profile_label: "E1".into() }),
                enabled: true,
            },
            FlClashDomainRule {
                id: "s1".into(),
                label: String::new(),
                pattern: "imap.gmail.com".into(),
                match_type: "DOMAIN-SUFFIX".into(),
                extra_domains: vec![],
                target: "S1".into(),
                outlet: Some(RouteOutletSpec::ProfileAuto { profile_id: "s1".into(), profile_label: "S1".into() }),
                enabled: true,
            },
        ];
        assert_eq!(simulate_tiered_mihomo_match(&cfg_exact_vs_sub, "gmail.com"), Some("dhl_slot_01"));
        assert_eq!(simulate_tiered_mihomo_match(&cfg_exact_vs_sub, "imap.gmail.com"), Some("dhl_slot_08"));
        assert!(analyze_domain_rule_overlaps(&cfg_exact_vs_sub).is_empty());

        // 4. DOMAIN,gmail.com 优先于 DOMAIN-SUFFIX,gmail.com；同域异出口识别 Conflict；主域胜出 extra_domains
        let mut cfg_dup = FlClashRoutingConfig::default();
        cfg_dup.slot_bindings.insert("auto:p1".into(), "dhl_slot_01".into());
        cfg_dup.slot_bindings.insert("auto:p2".into(), "dhl_slot_08".into());
        cfg_dup.domain_rules = vec![
            FlClashDomainRule {
                id: "parent-with-extra".into(),
                label: String::new(),
                pattern: "gmail.com".into(),
                match_type: "DOMAIN-SUFFIX".into(),
                extra_domains: vec!["imap.gmail.com".into()],
                target: "P1".into(),
                outlet: Some(RouteOutletSpec::ProfileAuto { profile_id: "p1".into(), profile_label: "P1".into() }),
                enabled: true,
            },
            FlClashDomainRule {
                id: "primary-imap".into(),
                label: String::new(),
                pattern: "imap.gmail.com".into(),
                match_type: "DOMAIN-SUFFIX".into(),
                extra_domains: vec![],
                target: "P2".into(),
                outlet: Some(RouteOutletSpec::ProfileAuto { profile_id: "p2".into(), profile_label: "P2".into() }),
                enabled: true,
            },
            FlClashDomainRule {
                id: "exact-root".into(),
                label: String::new(),
                pattern: "gmail.com".into(),
                match_type: "DOMAIN".into(),
                extra_domains: vec![],
                target: "P2".into(),
                outlet: Some(RouteOutletSpec::ProfileAuto { profile_id: "p2".into(), profile_label: "P2".into() }),
                enabled: true,
            },
        ];
        assert_eq!(simulate_tiered_mihomo_match(&cfg_dup, "gmail.com"), Some("dhl_slot_08"));
        assert_eq!(simulate_tiered_mihomo_match(&cfg_dup, "mail.gmail.com"), Some("dhl_slot_01"));
        assert_eq!(simulate_tiered_mihomo_match(&cfg_dup, "imap.gmail.com"), Some("dhl_slot_08"));
        let dup_ov = analyze_domain_rule_overlaps(&cfg_dup);
        assert_eq!(dup_ov.iter().find(|o| o.rule_id == "primary-imap").unwrap().kind, DomainOverlapKind::Conflict);
        assert_eq!(dup_ov.iter().find(|o| o.rule_id == "exact-root").unwrap().kind, DomainOverlapKind::Prioritized);
        assert_eq!(dup_ov.iter().find(|o| o.rule_id == "exact-root").unwrap().tier, DomainRuleTier::Exact);

        // 5. 旧脚本未重载分层时输出 tiered_script_upgrade 告警
        let dir = temp_dir("tiered-alert");
        let disc = FlClashDiscovery {
            data_dir: dir.clone(),
            controller: Some("127.0.0.1:9090".into()),
            secret: None,
            current_profile_id: Some("p1".into()),
            active_profile_label: Some("Hub".into()),
            current_group_name: None,
            profile_subscription_info: None,
            extend_type: Some("script".into()),
            script_id: None,
            script_path: None,
            script_has_hook: true,
            active_profile_has_script: true,
            script_has_universal_hook: true,
            script_has_tiered_dom_hook: false,
            backup_exists: false,
            all_profiles: vec![],
        };
        let mut health = RoutingHealthSnapshot {
            connected: true,
            ..RoutingHealthSnapshot::default()
        };
        let _ = build_profile_catalog_and_augment_health(
            &cfg,
            &disc,
            &ProxyPoolSnapshot::default(),
            &HashMap::new(),
            &mut health,
            true,
            false,
            1_800_000_000_000,
        );
        assert!(health.alerts.iter().any(|a| a.code == "tiered_script_upgrade"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
