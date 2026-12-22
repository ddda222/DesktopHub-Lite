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
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

pub const ROUTING_FILE: &str = "flclash_routing.json";
pub const SCHEMA_VERSION: u32 = 1;
pub const DEFAULT_LISTEN_PORT: u16 = 47891;
pub const HOOK_START_MARKER: &str = "// >>> DHL-ROUTING-START";
pub const HOOK_END_MARKER: &str = "// <<< DHL-ROUTING-END";
pub const NOOP_DOMAIN_RULE: &str = "DOMAIN,dhl-noop.invalid";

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
    #[serde(default = "default_true")]
    pub enabled: bool,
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
            domain_rules: Vec::new(),
            app_rules: Vec::new(),
        }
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
    pub extend_type: Option<String>,
    pub script_id: Option<String>,
    pub script_path: Option<PathBuf>,
    pub script_has_hook: bool,
    pub backup_exists: bool,
}

impl std::fmt::Debug for FlClashDiscovery {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FlClashDiscovery")
            .field("data_dir", &self.data_dir)
            .field("controller", &self.controller)
            .field("has_secret", &self.secret.as_ref().map(|s| !s.is_empty()).unwrap_or(false))
            .field("current_profile_id", &self.current_profile_id)
            .field("active_profile_label", &self.active_profile_label)
            .field("extend_type", &self.extend_type)
            .field("script_id", &self.script_id)
            .field("script_path", &self.script_path)
            .field("script_has_hook", &self.script_has_hook)
            .field("backup_exists", &self.backup_exists)
            .finish()
    }
}

/// 数据库 `profiles` 表中解析出的配置记录。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FlClashProfileRecord {
    pub id: String,
    pub label: String,
    pub extend_type: String,
    pub script_id: Option<String>,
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
    format!("dhl_{kind}_{slug}")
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
/// 返回需要热重载的受影响出口集合（去重，包含旧出口与新出口）及被覆盖/新增的规则。
pub fn upsert_domain_rule_atomic(
    config: &mut FlClashRoutingConfig,
    mut incoming: FlClashDomainRule,
) -> Result<(FlClashDomainRule, Vec<String>), String> {
    incoming.pattern = normalize_domain(&incoming.pattern);
    if incoming.pattern.is_empty() {
        return Err("域名不能为空".into());
    }
    incoming.target = incoming.target.trim().to_string();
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
            push_target(&removed.target);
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
    Ok((incoming, affected))
}

/// 删除一条域名规则，返回被删规则与受影响出口。
pub fn delete_domain_rule_atomic(
    config: &mut FlClashRoutingConfig,
    id: &str,
) -> Option<(FlClashDomainRule, Vec<String>)> {
    let pos = config.domain_rules.iter().position(|r| r.id == id)?;
    let removed = config.domain_rules.remove(pos);
    let affected = vec![removed.target.clone()];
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
    incoming.target = incoming.target.trim().to_string();
    if incoming.target.is_empty() {
        return Err("出口策略组不能为空".into());
    }
    incoming.label = incoming.label.trim().to_string();
    if incoming.id.trim().is_empty() {
        incoming.id = format!("app-{}", fnv1a_32_hex(&incoming.process_name.to_ascii_lowercase()));
    }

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
            push_target(&removed.target);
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
    Ok((incoming, affected))
}

/// 删除一条应用规则，返回被删规则与受影响出口。
pub fn delete_app_rule_atomic(
    config: &mut FlClashRoutingConfig,
    id: &str,
) -> Option<(FlClashAppRule, Vec<String>)> {
    let pos = config.app_rules.iter().position(|r| r.id == id)?;
    let removed = config.app_rules.remove(pos);
    let affected = vec![removed.target.clone()];
    Some((removed, affected))
}

/// 生成标准 Mihomo `classical` YAML 规则集。
/// 空集统一输出安全占位 `DOMAIN,dhl-noop.invalid`，确保 Mihomo v1.19.33 稳定加载且零开销。
pub fn render_classical_yaml(config: &FlClashRoutingConfig, kind: &str, slug: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    match kind {
        "dom" => {
            for rule in &config.domain_rules {
                if !rule.enabled {
                    continue;
                }
                if fnv1a_32_hex(&rule.target) != slug {
                    continue;
                }
                let primary = normalize_domain(&rule.pattern);
                if !primary.is_empty() {
                    let mtype = normalize_match_type(&rule.match_type);
                    let entry = format!("{mtype},{primary}");
                    if seen.insert(entry.clone()) {
                        lines.push(entry);
                    }
                }
                for extra in &rule.extra_domains {
                    let d = normalize_domain(extra);
                    if !d.is_empty() {
                        let entry = format!("DOMAIN-SUFFIX,{d}");
                        if seen.insert(entry.clone()) {
                            lines.push(entry);
                        }
                    }
                }
            }
        }
        "app" => {
            for rule in &config.app_rules {
                if !rule.enabled {
                    continue;
                }
                if fnv1a_32_hex(&rule.target) != slug {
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
                        app_rules.push(FlClashAppRule {
                            id: format!("app-{}", fnv1a_32_hex(&key)),
                            label: String::new(),
                            process_name: proc_name,
                            target: target.to_string(),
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
                target,
                enabled: true,
            });
        }
    }

    (domain_rules, app_rules, corrections, raw_rule_count)
}

/// 生成注入到 FlClash 脚本的动态 `rule-providers` 挂载代码块。
pub fn build_js_hook_block(listen_port: u16) -> String {
    format!(
        r#"{HOOK_START_MARKER}
  // 由 DesktopHub-Lite 自动维护，请勿手动修改此区块（原脚本已自动备份为 .dhl.bak）
  (function dhlInjectRouting(cfg) {{
    var port = {listen_port};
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
    cfg["rule-providers"] = cfg["rule-providers"] || {{}};
    var targets = [];
    var seen = {{}};
    function addTarget(name) {{
      if (typeof name === "string" && name && !seen[name]) {{
        seen[name] = true;
        targets.push(name);
      }}
    }}
    var groups = Array.isArray(cfg["proxy-groups"]) ? cfg["proxy-groups"] : [];
    for (var i = 0; i < groups.length; i++) {{
      if (groups[i] && groups[i].name) addTarget(groups[i].name);
    }}
    addTarget("DIRECT");
    addTarget("REJECT");
    var domRules = [];
    var appRules = [];
    for (var j = 0; j < targets.length; j++) {{
      var t = targets[j];
      var slug = dhlFnv1aHex(t);
      var domName = "dhl_dom_" + slug;
      var appName = "dhl_app_" + slug;
      cfg["rule-providers"][domName] = {{
        type: "http",
        behavior: "classical",
        url: "http://127.0.0.1:" + port + "/flclash/rules/dom/" + slug + ".yaml",
        path: "./rule_providers/" + domName + ".yaml",
        interval: 86400
      }};
      cfg["rule-providers"][appName] = {{
        type: "http",
        behavior: "classical",
        url: "http://127.0.0.1:" + port + "/flclash/rules/app/" + slug + ".yaml",
        path: "./rule_providers/" + appName + ".yaml",
        interval: 86400
      }};
      domRules.push("RULE-SET," + domName + "," + t);
      appRules.push("RULE-SET," + appName + "," + t);
    }}
    cfg.rules = domRules.concat(appRules, Array.isArray(cfg.rules) ? cfg.rules : []);
  }})(config);
  {HOOK_END_MARKER}"#
    )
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
/// 查询 `profiles` 表中 `id == target_profile_id` 的 `(id, label, extend_type, script_id)`。
pub fn read_profile_from_sqlite_readonly(
    db_path: &Path,
    target_profile_id: &str,
) -> Result<Option<FlClashProfileRecord>, String> {
    let main_bytes =
        std::fs::read(db_path).map_err(|e| format!("无法只读打开 FlClash 数据库：{e}"))?;
    let wal_path = PathBuf::from(format!("{}-wal", db_path.to_string_lossy()));
    let wal_bytes = std::fs::read(&wal_path).ok();
    parse_profile_from_sqlite_bytes(&main_bytes, wal_bytes.as_deref(), target_profile_id)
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

/// 从内存字节流解析 `profiles` 表中指定 `id` 的记录。
pub fn parse_profile_from_sqlite_bytes(
    db_bytes: &[u8],
    wal_bytes: Option<&[u8]>,
    target_profile_id: &str,
) -> Result<Option<FlClashProfileRecord>, String> {
    let reader = ReadonlySqlite::open(db_bytes, wal_bytes)?;
    let master_rows = reader.scan_table(1)?;

    let mut profiles_root: Option<u32> = None;
    let mut profiles_sql: Option<String> = None;
    for (_rowid, cols) in master_rows {
        // sqlite_master: type(0), name(1), tbl_name(2), rootpage(3), sql(4)
        let obj_type = cols.first().and_then(SqliteValue::as_string).unwrap_or_default();
        let name = cols.get(1).and_then(SqliteValue::as_string).unwrap_or_default();
        if obj_type == "table" && name == "profiles" {
            profiles_root = cols.get(3).and_then(SqliteValue::as_i64).map(|n| n as u32);
            profiles_sql = cols.get(4).and_then(SqliteValue::as_string);
            break;
        }
    }

    let Some(root_pgno) = profiles_root else {
        return Ok(None);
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
    let extend_idx = col_index("extend_type", 7);
    let script_idx = col_index("script_id", 8);

    let profile_rows = reader.scan_table(root_pgno)?;
    let target_trim = target_profile_id.trim();

    for (rowid, cols) in profile_rows {
        let id_str = cols
            .get(id_idx)
            .and_then(SqliteValue::as_string)
            .unwrap_or_else(|| rowid.to_string());
        if id_str == target_trim {
            let label = cols
                .get(label_idx)
                .and_then(SqliteValue::as_string)
                .unwrap_or_default();
            let extend_type = cols
                .get(extend_idx)
                .and_then(SqliteValue::as_string)
                .unwrap_or_default();
            let script_id = cols
                .get(script_idx)
                .and_then(SqliteValue::as_string)
                .filter(|s| !s.trim().is_empty());
            return Ok(Some(FlClashProfileRecord {
                id: id_str,
                label,
                extend_type,
                script_id,
            }));
        }
    }
    Ok(None)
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

/// 自动发现本机 FlClash 配置与当前激活脚本信息（完全只读）。
pub fn discover_flclash_in_dir(data_dir: &Path) -> FlClashDiscovery {
    let mut info = FlClashDiscovery {
        data_dir: data_dir.to_path_buf(),
        controller: None,
        secret: None,
        current_profile_id: None,
        active_profile_label: None,
        extend_type: None,
        script_id: None,
        script_path: None,
        script_has_hook: false,
        backup_exists: false,
    };

    let sp_path = data_dir.join("shared_preferences.json");
    if let Ok(text) = std::fs::read_to_string(&sp_path) {
        if let Ok((profile_id, controller, secret)) = parse_shared_preferences(&text) {
            info.current_profile_id = profile_id;
            info.controller = controller;
            info.secret = secret;
        }
    }

    if let Some(ref pid) = info.current_profile_id {
        let db_path = data_dir.join("database.sqlite");
        if db_path.exists() {
            if let Ok(Some(rec)) = read_profile_from_sqlite_readonly(&db_path, pid) {
                info.active_profile_label = Some(rec.label);
                info.extend_type = Some(rec.extend_type);
                if let Some(sid) = rec.script_id {
                    let sp = data_dir.join("scripts").join(format!("{sid}.js"));
                    let bak = backup_path_for_script(&sp);
                    if let Ok(content) = std::fs::read_to_string(&sp) {
                        info.script_has_hook = content.contains(HOOK_START_MARKER)
                            && content.contains(HOOK_END_MARKER);
                    }
                    info.backup_exists = bak.exists();
                    info.script_id = Some(sid);
                    info.script_path = Some(sp);
                }
            }
        }
    }

    info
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
            let configured_target = config
                .domain_rules
                .iter()
                .find(|r| {
                    r.enabled
                        && (host_matches_domain(&acc.domain, &r.pattern, &r.match_type)
                            || r.extra_domains
                                .iter()
                                .any(|e| host_matches_domain(&acc.domain, e, "DOMAIN-SUFFIX")))
                })
                .map(|r| r.target.clone());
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
                .map(|r| r.target.clone())
                .unwrap_or_else(|| "默认".into()),
            matched_rule: "最近前台应用".into(),
            domain_counts: HashMap::new(),
        });
    }

    let mut all_apps: Vec<FlClashActiveApp> = app_map
        .into_values()
        .map(|acc| {
            let configured_target = config
                .app_rules
                .iter()
                .find(|r| r.enabled && r.process_name.eq_ignore_ascii_case(&acc.process_name))
                .map(|r| r.target.clone());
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
                .map(|(domain, (connection_count, current_target))| FlClashAppDomainSummary {
                    domain,
                    connection_count,
                    current_target,
                })
                .collect();
            domains.sort_by(|a, b| {
                b.connection_count
                    .cmp(&a.connection_count)
                    .then_with(|| a.domain.cmp(&b.domain))
            });
            domains.truncate(8);

            FlClashActiveApp {
                is_browser,
                process_name: acc.process_name,
                connection_count: acc.count,
                current_target: acc.current_target,
                matched_rule: acc.matched_rule,
                configured_target,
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
    let mut available_targets: Vec<String> = proxy_group_names
        .iter()
        .filter(|name| name.as_str() != "REJECT")
        .cloned()
        .collect();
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

/// 运行期共享状态：持有配置镜像、规则源监听状态、最近前台应用进程记录与只读流量账本。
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
    /// 按需高速下载探测异步任务是否运行中（避免重复并发探测）。
    pub download_probe_running: AtomicBool,
    /// 最近一次遥测检测到整机高下行网速的时间戳（Unix 毫秒）。
    pub last_high_net_ms: AtomicU64,
    /// 最近一次按需探测连接 FlClash 失败的时间戳（用于 10 秒退避）。
    pub last_probe_fail_ms: AtomicU64,
    http: reqwest::Client,
}

impl FlClashState {
    pub fn load(store: &crate::storage::Store) -> Self {
        let config: FlClashRoutingConfig = store.read(ROUTING_FILE).unwrap_or_default();
        let port = config.listen_port;
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(3))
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
            download_probe_running: AtomicBool::new(false),
            last_high_net_ms: AtomicU64::new(0),
            last_probe_fail_ms: AtomicU64::new(0),
            http,
        }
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
}

/// 前端完整快照 DTO（严禁包含 Mihomo secret）。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlClashSnapshot {
    pub connected: bool,
    pub mihomo_version: Option<String>,
    pub controller: Option<String>,
    pub active_profile_label: Option<String>,
    pub script_path: Option<String>,
    pub script_has_hook: bool,
    pub backup_exists: bool,
    pub hook_mounted: bool,
    pub mounted_provider_count: usize,
    pub rule_server_running: bool,
    pub rule_server_port: u16,
    pub rule_server_error: Option<String>,
    pub recent_foreground_app: Option<String>,
    pub proxy_groups: Vec<FlClashProxyGroup>,
    pub browser_sites: Vec<FlClashActiveDomain>,
    pub other_apps: Vec<FlClashActiveApp>,
    pub active_domains: Vec<FlClashActiveDomain>,
    pub active_apps: Vec<FlClashActiveApp>,
    pub config: FlClashRoutingConfig,
    pub presets: Vec<SitePreset>,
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
    // 1. 启动回环 HTTP 规则源服务
    let server_app = app.clone();
    tauri::async_runtime::spawn(async move {
        run_rule_http_server(server_app).await;
    });

    // 2. 前台窗口进程追踪已合并至 desktop_features 的单一 SetWinEventHook 观察者（零轮询）。

    // 3. 启动后延迟 2 秒尝试与运行中的 FlClash 同步已挂载的 dhl_* 规则源
    let sync_app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        if let Some(fc) = sync_app.try_state::<FlClashState>() {
            let cfg = fc.config_snapshot();
            let discovery = discover_flclash_in_dir(&resolve_flclash_data_dir(
                cfg.flclash_data_dir.as_deref(),
            ));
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
                if let Some((kind, slug)) = parse_rule_route(path) {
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
    if kind != "dom" && kind != "app" {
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

async fn fetch_proxy_groups(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
) -> Result<Vec<FlClashProxyGroup>, String> {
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
            let group = FlClashProxyGroup {
                name: name.clone(),
                group_type: gtype.to_string(),
                now,
                is_builtin: name == "GLOBAL",
                is_preferred: gtype == "Selector" && name != "GLOBAL",
            };
            if name == "GLOBAL" {
                global_group = Some(group);
            } else if gtype == "Selector" {
                custom_selectors.push(group);
            } else {
                other_groups.push(group);
            }
        }
    }

    // 较短的自定义 Selector（如「三毛」「鹿」）排最前面，其次按名称排序
    custom_selectors.sort_by(|a, b| a.name.chars().count().cmp(&b.name.chars().count()).then_with(|| a.name.cmp(&b.name)));
    other_groups.sort_by(|a, b| a.name.cmp(&b.name));

    let mut out = Vec::new();
    out.extend(custom_selectors);
    out.push(FlClashProxyGroup {
        name: "DIRECT".into(),
        group_type: "Direct".into(),
        now: Some("直连".into()),
        is_builtin: true,
        is_preferred: true,
    });
    out.push(FlClashProxyGroup {
        name: "REJECT".into(),
        group_type: "Reject".into(),
        now: Some("拒绝".into()),
        is_builtin: true,
        is_preferred: true,
    });
    out.extend(other_groups);
    if let Some(g) = global_group {
        out.push(g);
    }
    Ok(out)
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
            // Mihomo chains 从末端节点到最外层策略组，末尾项为实际命中的策略组/出口
            let target = item
                .get("chains")
                .and_then(|v| v.as_array())
                .and_then(|a| a.last())
                .and_then(|v| v.as_str())
                .unwrap_or("DIRECT")
                .to_string();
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
    let mounted = fetch_mounted_dhl_providers(&fc.http, discovery)
        .await
        .unwrap_or_default();
    let mounted_set: HashSet<String> = mounted.into_iter().collect();

    let mut reloaded = Vec::new();
    let mut needs_reload = mounted_set.is_empty();

    for target in affected_targets {
        let pname = provider_name(kind, target);
        if mounted_set.contains(&pname) {
            if reload_rule_provider(&fc.http, discovery, &pname).await.is_ok() {
                reloaded.push(pname);
            }
        } else {
            needs_reload = true;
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
    Ok(pick_active_browser_site_context(&agg, &recent_fg, &group_names))
}

#[tauri::command]
pub async fn flclash_get_snapshot(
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

    let (version_res, groups_res, providers_res, conns_res) = tokio::join!(
        fetch_mihomo_version(&fc.http, &discovery),
        fetch_proxy_groups(&fc.http, &discovery),
        fetch_mounted_dhl_providers(&fc.http, &discovery),
        fetch_raw_connections_with_traffic(&fc.http, &discovery)
    );

    let (connected, mihomo_version, error) = match version_res {
        Ok(v) => (true, Some(v), None),
        Err(err) => (false, None, Some(err)),
    };

    let proxy_groups = groups_res.unwrap_or_else(|_| {
        vec![
            FlClashProxyGroup {
                name: "DIRECT".into(),
                group_type: "Direct".into(),
                now: Some("直连".into()),
                is_builtin: true,
                is_preferred: true,
            },
            FlClashProxyGroup {
                name: "REJECT".into(),
                group_type: "Reject".into(),
                now: Some("拒绝".into()),
                is_builtin: true,
                is_preferred: true,
            },
        ]
    });

    let mounted = providers_res.unwrap_or_default();
    let (raw_conns, traffic_samples) = conns_res.unwrap_or_default();
    if !traffic_samples.is_empty() {
        let now_ms = crate::flclash_traffic::now_unix_ms();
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
        active_profile_label: discovery.active_profile_label.clone(),
        script_path: discovery
            .script_path
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned()),
        script_has_hook: discovery.script_has_hook,
        backup_exists: discovery.backup_exists,
        hook_mounted: !mounted.is_empty(),
        mounted_provider_count: mounted.len(),
        rule_server_running: server_running,
        rule_server_port: server_port,
        rule_server_error: server_error,
        recent_foreground_app: recent_fg.first().cloned(),
        proxy_groups,
        browser_sites: agg.browser_sites.clone(),
        other_apps: agg.other_apps,
        active_domains: agg.browser_sites,
        active_apps: agg.all_apps,
        config,
        presets: builtin_site_presets(),
        error,
    })
}

#[tauri::command]
pub async fn flclash_upsert_domain_rule(
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
    rule: FlClashDomainRule,
) -> Result<FlClashMutationResult, String> {
    let mut next = fc.config_snapshot();
    let (saved, affected) = upsert_domain_rule_atomic(&mut next, rule)?;
    let persisted = persist_routing_config(&app_state, &fc, next)?;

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
    let Some((removed, affected)) = delete_domain_rule_atomic(&mut next, &id) else {
        return Err("未找到要删除的域名规则".into());
    };
    let persisted = persist_routing_config(&app_state, &fc, next)?;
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
    let (saved, affected) = upsert_app_rule_atomic(&mut next, rule)?;
    let persisted = persist_routing_config(&app_state, &fc, next)?;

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
    let Some((removed, affected)) = delete_app_rule_atomic(&mut next, &id) else {
        return Err("未找到要删除的应用规则".into());
    };
    let persisted = persist_routing_config(&app_state, &fc, next)?;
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

    let rule = if let Some(mut r) = existing {
        r.target = target;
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
                target,
                enabled: true,
            }
        } else {
            FlClashDomainRule {
                id: format!("dom-{}", fnv1a_32_hex(&norm)),
                label: String::new(),
                pattern: norm,
                match_type: "DOMAIN-SUFFIX".into(),
                extra_domains: Vec::new(),
                target,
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
            target,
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
) -> Result<FlClashMutationResult, String> {
    let clean = normalize_process_name(&process_name);
    if clean.is_empty() {
        return Err("进程名不能为空".into());
    }
    let current = fc.config_snapshot();
    let existing = current
        .app_rules
        .iter()
        .find(|r| r.process_name.eq_ignore_ascii_case(&clean))
        .cloned();
    let rule = if let Some(mut r) = existing {
        r.target = target;
        r.enabled = true;
        r
    } else {
        FlClashAppRule {
            id: format!("app-{}", fnv1a_32_hex(&clean.to_ascii_lowercase())),
            label: String::new(),
            process_name: clean,
            target,
            enabled: true,
        }
    };

    flclash_upsert_app_rule(app_state, fc, rule).await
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
            extend_type: None,
            script_id: None,
            script_path: None,
            script_has_hook: false,
            backup_exists: false,
        };
        let dbg = format!("{disc:?}");
        assert!(!dbg.contains("SUPER_SECRET_DO_NOT_LEAK"), "Debug 输出严禁包含明文 secret");
        assert!(dbg.contains("has_secret: true"));
    }

    #[test]
    fn js_hook_hash_and_rule_order_match_rust_exactly() {
        let hooked = inject_hook_into_script(SAMPLE_USER_SCRIPT, 47891).unwrap();
        let test_groups = ["三毛", "鹿", "♻️ 自动选择", "三毛机场2.0", "DIRECT", "REJECT"];
        let expected_json = serde_json::to_string(
            &test_groups
                .iter()
                .map(|g| (*g, fnv1a_32_hex(g)))
                .collect::<Vec<_>>(),
        )
        .unwrap();

        let eval_script = format!(
            r#"{hooked}
const out = main({{
  "proxy-groups": [{{ name: "♻️ 自动选择", type: "url-test" }}, {{ name: "三毛机场2.0", type: "select" }}],
  "rules": ["MATCH,三毛机场2.0"]
}});
const expected = {expected_json};
for (const [name, hex] of expected) {{
  const domKey = "dhl_dom_" + hex;
  const appKey = "dhl_app_" + hex;
  if (!out["rule-providers"][domKey]) throw new Error("missing " + domKey + " for " + name);
  if (!out["rule-providers"][appKey]) throw new Error("missing " + appKey + " for " + name);
  if (out["rule-providers"][domKey].url !== "http://127.0.0.1:47891/flclash/rules/dom/" + hex + ".yaml") {{
    throw new Error("bad dom url for " + name);
  }}
  if (out["rule-providers"][appKey].url !== "http://127.0.0.1:47891/flclash/rules/app/" + hex + ".yaml") {{
    throw new Error("bad app url for " + name);
  }}
}}
const rules = out.rules;
const lastDomIdx = rules.map((r, i) => r.startsWith("RULE-SET,dhl_dom_") ? i : -1).filter(i => i >= 0).pop();
const firstAppIdx = rules.findIndex(r => r.startsWith("RULE-SET,dhl_app_"));
const origIdx = rules.indexOf("MATCH,三毛机场2.0");
if (!(lastDomIdx >= 0 && firstAppIdx > lastDomIdx && origIdx > firstAppIdx)) {{
  throw new Error("rule ordering violated: " + JSON.stringify({{ lastDomIdx, firstAppIdx, origIdx }}));
}}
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
                "JS 钩子核验失败：stdout={} stderr={}",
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
        assert!(pick_active_browser_site_context(&agg_non, &non_browser_fg, &groups).is_none());

        // 浏览器前台时准确返回 x.com -> 鹿
        let browser_fg = vec!["msedge.exe".into()];
        let agg_br = aggregate_connections(&raw, &cfg, &browser_fg);
        let ctx = pick_active_browser_site_context(&agg_br, &browser_fg, &groups)
            .expect("浏览器前台应命中 x.com");
        assert_eq!(ctx.domain, "x.com");
        assert_eq!(ctx.current_target, "鹿");
        assert!(ctx.available_targets.contains(&"DIRECT".to_string()));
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
                disc.script_path.is_some(),
                "当前激活配置应解析出 script_path"
            );
        }
    }
}
