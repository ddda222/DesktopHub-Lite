use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use super::*;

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
  - name: {SPEEDTEST_OUTLET_GROUP}
    type: select
    hidden: true
    use:
      - {UNIVERSAL_PROVIDER_NAME}
    include-all-proxies: true
    proxies:
      - {DEFAULT_OUTLET_GROUP}
      - DIRECT

rules:
  - DOMAIN,speed.cloudflare.com,{SPEEDTEST_OUTLET_GROUP}
  - DOMAIN,cachefly.cachefly.net,{SPEEDTEST_OUTLET_GROUP}
  - DOMAIN,proof.ovh.net,{SPEEDTEST_OUTLET_GROUP}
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
pub(super) fn resolve_universal_slot_for_rule(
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
pub(super) fn universal_target_for_slug(slug: &str) -> Option<&'static str> {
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


/// 清理配置前缀中的方括号与换行，确保内核节点名安全无歧义。
pub(super) fn sanitize_profile_prefix(label: &str, id: &str) -> String {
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
    var SPEEDTEST_GROUP = "{SPEEDTEST_OUTLET_GROUP}";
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
    reserved[SPEEDTEST_GROUP] = true;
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
    dhlGroups.push({{
      name: SPEEDTEST_GROUP,
      type: "select",
      hidden: true,
      use: [ALL_PROVIDER],
      "include-all-proxies": true,
      proxies: [DEFAULT_GROUP, "DIRECT"]
    }});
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
    var speedtestRules = [
      "DOMAIN,speed.cloudflare.com," + SPEEDTEST_GROUP,
      "DOMAIN,cachefly.cachefly.net," + SPEEDTEST_GROUP,
      "DOMAIN,proof.ovh.net," + SPEEDTEST_GROUP
    ];
    var speedtestRuleSuffix = "," + SPEEDTEST_GROUP;
    var prevRules = Array.isArray(cfg.rules) ? cfg.rules : [];
    var keptRules = [];
    for (var p = 0; p < prevRules.length; p++) {{
      var ruleLine = prevRules[p];
      if (
        typeof ruleLine === "string" &&
        (ruleLine.indexOf("RULE-SET,dhl_dom_") === 0 ||
          ruleLine.indexOf("RULE-SET,dhl_app_") === 0 ||
          (ruleLine.length >= speedtestRuleSuffix.length &&
            ruleLine.indexOf(speedtestRuleSuffix, ruleLine.length - speedtestRuleSuffix.length) !== -1))
      ) {{
        continue;
      }}
      keptRules.push(ruleLine);
    }}
    cfg.rules = speedtestRules.concat(domRules, appRules, keptRules);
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

/// 判断脚本文本是否已包含跨订阅测速内部隔离出口组勾子。
pub fn script_contains_speedtest_hook(content: &str) -> bool {
    script_contains_universal_hook(content) && content.contains(SPEEDTEST_OUTLET_GROUP)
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
pub(super) fn pick_auto_node_for_profile(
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
