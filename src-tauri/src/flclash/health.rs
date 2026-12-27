use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager};

use super::pool_script::{pick_auto_node_for_profile, sanitize_profile_prefix};
use super::runtime::{
    apply_auth, fetch_mihomo_version, fetch_mounted_dhl_providers,
    fetch_proxy_groups_detailed, fetch_proxy_providers_detailed,
    fetch_runtime_proxies_state, mihomo_url,
};
use super::*;
use crate::AppState;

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
        let min_delay_ms = nodes
            .iter()
            .filter_map(|n| n.delay_ms.filter(|&d| d > 0))
            .min();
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
            has_remote_url: p.has_remote_url,
            min_delay_ms,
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


pub(super) fn emit_routing_health_if_changed(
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

pub(super) async fn run_proxy_error_log_monitor(app: AppHandle) {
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


pub(super) async fn collect_routing_health_snapshot(fc: &FlClashState) -> RoutingHealthSnapshot {
    let cfg = fc.config_snapshot();
    let mut discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(cfg.flclash_data_dir.as_deref()));
    fc.apply_subscription_overrides(&mut discovery);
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
