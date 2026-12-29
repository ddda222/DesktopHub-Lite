use super::runtime::parse_rule_route;
use super::*;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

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
    assert!(hooked1.contains("speedtestRules.concat(domRules, appRules"));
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
            has_remote_url: false,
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
            has_remote_url: false,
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
            has_remote_url: false,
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
        has_remote_url: false,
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

#[test]
fn parses_subscription_userinfo_header_case_insensitively() {
    let parsed = parse_subscription_userinfo_header(
        "upload=1024; Download=2048.5; TOTAL=102400; expire=1800000000",
    )
    .expect("应成功解析标准响应头");
    assert_eq!(parsed.upload, 1024);
    assert_eq!(parsed.download, 2048);
    assert_eq!(parsed.total, 102400);
    assert_eq!(parsed.expire, Some(1800000000));
    assert!(parse_subscription_userinfo_header("foo=bar").is_none());
}

#[test]
fn speedtest_isolated_group_and_borrowed_slot_rules_are_clean_and_idempotent() {
    // 1. 固定总控 YAML 必须内置隐藏的隔离测速组与顶置测速域名规则
    let yaml = build_fixed_hub_yaml(47891);
    assert!(yaml.contains("name: dhl_speedtest"));
    assert!(yaml.contains("DOMAIN,speed.cloudflare.com,dhl_speedtest"));
    assert!(yaml.contains("DOMAIN,cachefly.cachefly.net,dhl_speedtest"));
    assert!(yaml.contains("DOMAIN,proof.ovh.net,dhl_speedtest"));
    assert!(!is_universal_slot_name("dhl_speedtest"));
    assert!(is_internal_speedtest_group("dhl_speedtest"));
    assert!(is_dhl_managed_group("dhl_speedtest"));

    // 2. 通用 JS 覆写脚本必须包含 dhl_speedtest（hidden:true）、顶置测速规则且幂等不重复
    let script = build_universal_flclash_script(47891);
    assert!(script_contains_speedtest_hook(&script));
    let eval_script = format!(
        r#"{script}
const out = main({{
  "proxy-groups": [{{ name: "ExistingGroup", type: "select", proxies: ["DIRECT"] }}],
  "rules": ["GEOSITE,cn,DIRECT", "MATCH,ExistingGroup"]
}});
const stGroup = out["proxy-groups"].find(g => g.name === "dhl_speedtest");
if (!stGroup || stGroup.hidden !== true) throw new Error("missing hidden dhl_speedtest group");
if (out.rules[0] !== "DOMAIN,speed.cloudflare.com,dhl_speedtest") throw new Error("speedtest rule must be first");
if (Object.keys(out["rule-providers"]).length !== 114) throw new Error("rule-providers count changed");
const out2 = main(out);
if (out2["proxy-groups"].length !== out["proxy-groups"].length) throw new Error("speedtest group duplicated");
if (out2.rules.length !== out.rules.length) throw new Error("speedtest rules duplicated");
console.log("SPEEDTEST_HOOK_OK");
"#
    );
    let output = std::process::Command::new("node")
        .arg("-e")
        .arg(&eval_script)
        .output();
    if let Ok(res) = output {
        assert!(
            res.status.success(),
            "JS 测速隔离脚本核验失败：stdout={} stderr={}",
            String::from_utf8_lossy(&res.stdout),
            String::from_utf8_lossy(&res.stderr)
        );
        assert!(String::from_utf8_lossy(&res.stdout).contains("SPEEDTEST_HOOK_OK"));
    }

    // 3. 热升级兼容模式 B 借用空闲槽位时注入测速域名，释放后恢复 noop
    let cfg = FlClashRoutingConfig::default();
    let slug_16 = fnv1a_32_hex("dhl_slot_16");
    let slug_01 = fnv1a_32_hex("dhl_slot_01");
    let borrowed_exact =
        render_classical_yaml_with_speedtest(&cfg, "dom-exact", &slug_16, Some("dhl_slot_16"));
    assert!(borrowed_exact.contains("DOMAIN,speed.cloudflare.com"));
    assert!(borrowed_exact.contains("DOMAIN,cachefly.cachefly.net"));
    assert!(borrowed_exact.contains("DOMAIN,proof.ovh.net"));

    let borrowed_dom =
        render_classical_yaml_with_speedtest(&cfg, "dom", &slug_16, Some("dhl_slot_16"));
    assert!(borrowed_dom.contains("DOMAIN,speed.cloudflare.com"));

    // 未借用的槽位与 app 规则集不受影响
    let other_slot =
        render_classical_yaml_with_speedtest(&cfg, "dom-exact", &slug_01, Some("dhl_slot_16"));
    assert!(other_slot.contains(NOOP_DOMAIN_RULE));
    let released = render_classical_yaml_with_speedtest(&cfg, "dom-exact", &slug_16, None);
    assert!(released.contains(NOOP_DOMAIN_RULE));
}
