use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::health::{
    collect_routing_health_snapshot, emit_routing_health_if_changed,
    run_proxy_error_log_monitor,
};
use super::*;
use crate::AppState;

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
                        .map(|fc| {
                            let borrowed = fc.get_borrowed_speedtest_slot();
                            render_classical_yaml_with_speedtest(
                                &fc.config_snapshot(),
                                kind,
                                slug,
                                borrowed.as_deref(),
                            )
                        })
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

pub(super) fn parse_rule_route(path: &str) -> Option<(&str, &str)> {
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

pub(super) fn mihomo_url(discovery: &FlClashDiscovery, path: &str) -> Result<String, String> {
    let ctrl = discovery
        .controller
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "未检测到 FlClash 控制接口地址（external-controller）".to_string())?;
    Ok(format!("http://{ctrl}{path}"))
}

pub(super) fn apply_auth(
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

pub(super) async fn fetch_mihomo_version(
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

pub(super) fn default_builtin_groups() -> Vec<FlClashProxyGroup> {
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

pub(super) async fn fetch_proxy_groups_detailed(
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
            if is_internal_speedtest_group(name) {
                continue;
            }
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

pub(super) async fn fetch_proxy_groups(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
) -> Result<Vec<FlClashProxyGroup>, String> {
    fetch_proxy_groups_detailed(client, discovery)
        .await
        .map(|(groups, _)| groups)
}

pub(super) async fn fetch_proxy_providers_detailed(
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

pub(super) async fn test_group_delay_api(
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

/// 测速单个节点，返回延迟毫秒数（超时或异常返回 `None`）。
pub(super) async fn test_node_delay_api(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
    node_name: &str,
) -> Option<u32> {
    let trimmed = node_name.trim();
    if trimmed.is_empty() {
        return None;
    }
    let encoded = percent_encode_path_segment(trimmed);
    let path = format!("/proxies/{encoded}/delay?url=http://www.gstatic.com/generate_204&timeout=3000");
    let url = mihomo_url(discovery, &path).ok()?;
    let resp = apply_auth(client.get(&url), discovery)
        .timeout(std::time::Duration::from_secs(4))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let val: serde_json::Value = resp.json().await.ok()?;
    val.get("delay")
        .and_then(|v| v.as_u64())
        .filter(|&d| d > 0 && d <= u32::MAX as u64)
        .map(|d| d as u32)
}

/// 并发测速一组节点，返回 `(tested_count, alive_count, min_delay_ms)`。
pub(super) async fn test_nodes_delay_concurrent(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
    node_names: Vec<String>,
    max_concurrency: usize,
) -> (usize, usize, Option<u32>) {
    let mut unique = Vec::new();
    let mut seen = HashSet::new();
    for name in node_names {
        let trimmed = name.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            unique.push(trimmed.to_string());
        }
    }
    let total = unique.len();
    if total == 0 {
        return (0, 0, None);
    }
    let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(max_concurrency.max(1)));
    let mut join_set = tokio::task::JoinSet::new();
    for name in unique {
        let permit_sem = sem.clone();
        let cli = client.clone();
        let disc = discovery.clone();
        join_set.spawn(async move {
            let Ok(_permit) = permit_sem.acquire_owned().await else {
                return None;
            };
            test_node_delay_api(&cli, &disc, &name).await
        });
    }
    let mut alive_count = 0usize;
    let mut min_delay: Option<u32> = None;
    while let Some(res) = join_set.join_next().await {
        if let Ok(Some(delay)) = res {
            alive_count += 1;
            min_delay = Some(min_delay.map_or(delay, |cur| cur.min(delay)));
        }
    }
    (total, alive_count, min_delay)
}

fn validate_subscription_yaml(body: &str) -> Result<(), String> {
    let cleaned = body.trim();
    if cleaned.is_empty() {
        return Err("订阅返回内容为空".into());
    }
    let sample_len = cleaned.len().min(512);
    let prefix_lower = cleaned[..sample_len].to_ascii_lowercase();
    if prefix_lower.contains("<!doctype") || prefix_lower.contains("<html") {
        return Err("订阅返回了网页而非 YAML 配置".into());
    }
    let has_proxies = !extract_proxies_from_yaml(body).is_empty()
        || body.contains("\nproxies:")
        || body.starts_with("proxies:")
        || body.contains("proxy-providers:");
    if !has_proxies {
        return Err("订阅内容缺少有效的节点定义".into());
    }
    Ok(())
}

async fn request_subscription_once(
    client: &reqwest::Client,
    url: &str,
) -> Result<(String, Option<SubscriptionTrafficInfo>), String> {
    let resp = client
        .get(url)
        .header("User-Agent", "clash.meta/FlClash")
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "拉取订阅超时".to_string()
            } else {
                "连接订阅服务器失败".to_string()
            }
        })?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("订阅服务器返回 HTTP {}", status.as_u16()));
    }
    let sub_info = resp
        .headers()
        .get("subscription-userinfo")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_subscription_userinfo_header);
    let body = resp
        .text()
        .await
        .map_err(|_| "读取订阅响应内容失败".to_string())?;
    validate_subscription_yaml(&body)?;
    Ok((body, sub_info))
}

/// 拉取远端订阅 YAML：优先走本机 FlClash 混合代理端口，失败时自动回退直连。错误文案严格脱敏不含 URL。
pub(super) async fn fetch_remote_subscription_yaml(
    discovery: &FlClashDiscovery,
    url: &str,
) -> Result<(String, Option<SubscriptionTrafficInfo>), String> {
    let custom_dir = discovery.data_dir.to_str();
    let mut last_err = String::new();
    if let Some(ep) = discover_local_proxy_endpoint(custom_dir) {
        let proxy_url = if let Some(ref auth) = ep.auth_basic {
            format!("http://{auth}@{}:{}", ep.host, ep.port)
        } else {
            format!("http://{}:{}", ep.host, ep.port)
        };
        if let Ok(proxy) = reqwest::Proxy::all(&proxy_url) {
            if let Ok(proxy_client) = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(10))
                .proxy(proxy)
                .build()
            {
                match request_subscription_once(&proxy_client, url).await {
                    Ok(ok) => return Ok(ok),
                    Err(err) => last_err = err,
                }
            }
        }
    }
    let direct_client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .no_proxy()
        .build()
        .map_err(|_| "无法创建网络请求客户端".to_string())?;
    match request_subscription_once(&direct_client, url).await {
        Ok(ok) => Ok(ok),
        Err(err) => Err(if err.is_empty() { last_err } else { err }),
    }
}

/// 原子写入订阅 YAML 文件（首次写入前保留 `.dhl-sub.bak` 备份，绝不触碰 `database.sqlite`）。
pub(super) fn write_profile_yaml_atomic(
    data_dir: &std::path::Path,
    profile_id: &str,
    yaml_text: &str,
) -> Result<(), String> {
    let profiles_dir = data_dir.join("profiles");
    std::fs::create_dir_all(&profiles_dir).map_err(|_| "无法创建订阅配置目录".to_string())?;
    let target = profiles_dir.join(format!("{profile_id}.yaml"));
    let backup = profiles_dir.join(format!("{profile_id}.yaml.dhl-sub.bak"));
    if target.exists() && !backup.exists() {
        let _ = std::fs::copy(&target, &backup);
    }
    let tmp = profiles_dir.join(format!("{profile_id}.yaml.dhl.tmp"));
    std::fs::write(&tmp, yaml_text.as_bytes()).map_err(|_| "写入临时订阅文件失败".to_string())?;
    if std::fs::rename(&tmp, &target).is_err() {
        let _ = std::fs::remove_file(&target);
        if std::fs::rename(&tmp, &target).is_err() {
            let write_res = std::fs::write(&target, yaml_text.as_bytes());
            let _ = std::fs::remove_file(&tmp);
            write_res.map_err(|_| "更新订阅文件失败".to_string())?;
        }
    }
    Ok(())
}

/// 合并读取运行态 Mihomo `/configs` 与磁盘配置中的本机代理端口及认证信息（兼容 FlClash v0.9.6+）。
pub(super) async fn fetch_live_local_proxy_endpoint(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
) -> Option<LocalProxyEndpoint> {
    let disk_ep = discover_local_proxy_endpoint(discovery.data_dir.to_str());
    let live_cfg = if let Ok(url) = mihomo_url(discovery, "/configs") {
        match apply_auth(client.get(&url), discovery)
            .timeout(std::time::Duration::from_secs(2))
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => resp.json::<serde_json::Value>().await.ok(),
            _ => None,
        }
    } else {
        None
    };

    let mut mixed_port: Option<u16> = None;
    let mut fallback_port: Option<u16> = None;
    let mut auth_basic: Option<String> = None;
    let mut tun_enabled: Option<bool> = None;

    if let Some(val) = live_cfg {
        mixed_port = val
            .get("mixed-port")
            .and_then(|v| v.as_u64())
            .filter(|&p| (1..=65535).contains(&p))
            .map(|p| p as u16);
        fallback_port = val
            .get("port")
            .and_then(|v| v.as_u64())
            .filter(|&p| (1..=65535).contains(&p))
            .map(|p| p as u16);
        if let Some(arr) = val.get("authentication").and_then(|v| v.as_array()) {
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
        tun_enabled = val
            .get("tun")
            .and_then(|t| t.get("enable"))
            .and_then(|v| v.as_bool());
    }

    let port = mixed_port
        .or(fallback_port)
        .or_else(|| disk_ep.as_ref().map(|e| e.port))?;
    let host = disk_ep
        .as_ref()
        .map(|e| e.host.clone())
        .unwrap_or_else(|| "127.0.0.1".to_string());
    let final_auth = auth_basic.or_else(|| disk_ep.as_ref().and_then(|e| e.auth_basic.clone()));
    let final_tun = tun_enabled.or_else(|| disk_ep.as_ref().and_then(|e| e.tun_enabled));

    Some(LocalProxyEndpoint {
        host,
        port,
        auth_basic: final_auth,
        tun_enabled: final_tun,
    })
}

/// 读取运行态 `/proxies` 返回的节点存活/延迟表以及各通用槽位当前选中的节点与候选列表。
pub(super) async fn fetch_runtime_proxies_state(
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

            if is_dhl_managed_group(name) {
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

pub(super) async fn reload_universal_proxy_provider(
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

pub(super) async fn switch_proxy_selector(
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
pub(super) async fn reconcile_slots_with_controller(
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


pub(super) async fn reload_all_dhl_providers_inner(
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

pub(super) async fn fetch_mounted_dhl_providers(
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

pub(super) async fn fetch_raw_connections_with_traffic(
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
            // 隔离测速通道及本程序自身向测速域名的请求不计入用户流量账本与高速下载提醒
            let is_speedtest_conn = is_internal_speedtest_group(raw_outer)
                || (process.eq_ignore_ascii_case("desktophub-lite.exe")
                    && SPEEDTEST_HOSTS.iter().any(|h| host.eq_ignore_ascii_case(h)));
            if is_speedtest_conn {
                continue;
            }
            let target = if is_dhl_managed_group(raw_outer) {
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

pub(super) async fn fetch_raw_connections(
    client: &reqwest::Client,
    discovery: &FlClashDiscovery,
) -> Result<Vec<RawConnection>, String> {
    fetch_raw_connections_with_traffic(client, discovery)
        .await
        .map(|(raw, _)| raw)
}

pub(super) async fn reload_rule_provider(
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

pub(super) async fn close_connection(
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
pub(super) async fn sync_after_mutation(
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

pub(super) fn persist_routing_config(
    app_state: &AppState,
    fc: &FlClashState,
    next: FlClashRoutingConfig,
) -> Result<FlClashRoutingConfig, String> {
    app_state.store.write(ROUTING_FILE, &next)?;
    *fc.config.lock().unwrap_or_else(|e| e.into_inner()) = next.clone();
    Ok(next)
}
