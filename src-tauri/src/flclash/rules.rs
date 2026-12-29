use std::collections::{HashMap, HashSet};

use super::pool_script::{resolve_universal_slot_for_rule, universal_target_for_slug};
use super::*;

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

/// 在 `render_classical_yaml` 基础上支持热升级兼容模式 B：
/// 当 `borrowed_slot` 正在临时借用某个空闲槽位执行跨订阅测速时，
/// 仅在该槽位的 `dom-exact` 与兜底 `dom` 规则集中临时注入测速域名。
pub fn render_classical_yaml_with_speedtest(
    config: &FlClashRoutingConfig,
    kind: &str,
    slug: &str,
    borrowed_slot: Option<&str>,
) -> String {
    if let Some(slot) = borrowed_slot.map(str::trim).filter(|s| !s.is_empty()) {
        if matches!(kind, "dom-exact" | "dom") && universal_target_for_slug(slug) == Some(slot) {
            let mut out = String::from("payload:\n");
            for host in SPEEDTEST_HOSTS {
                out.push_str("  - DOMAIN,");
                out.push_str(host);
                out.push('\n');
            }
            return out;
        }
    }
    render_classical_yaml(config, kind, slug)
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
