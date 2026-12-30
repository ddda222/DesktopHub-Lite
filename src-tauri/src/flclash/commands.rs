use std::collections::HashSet;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, State};

use super::health::{collect_routing_health_snapshot, emit_routing_health_if_changed};
use super::runtime::{
    close_connection, default_builtin_groups, fetch_mihomo_version,
    fetch_mounted_dhl_providers, fetch_proxy_groups, fetch_proxy_groups_detailed,
    fetch_proxy_providers_detailed, fetch_raw_connections,
    fetch_raw_connections_with_traffic, fetch_remote_subscription_yaml,
    fetch_runtime_proxies_state, persist_routing_config, reconcile_slots_with_controller,
    reload_all_dhl_providers_inner, reload_rule_provider, reload_universal_proxy_provider,
    sync_after_mutation, test_group_delay_api, test_nodes_delay_concurrent,
    write_profile_yaml_atomic,
};
use super::*;
use crate::AppState;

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
    let mut discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(config.flclash_data_dir.as_deref()));
    fc.apply_subscription_overrides(&mut discovery);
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
    window: tauri::WebviewWindow,
    fc: State<'_, FlClashState>,
) -> Result<ScriptApplyResult, String> {
    crate::window_guard::ensure_window(&window, crate::window_guard::BAR, "安装 FlClash 通用脚本")?;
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

/// 以 `async` 方式在后台线程执行：FlClash 配置目录发现与脚本读取不阻塞主线程。
#[tauri::command(async)]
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
    window: tauri::WebviewWindow,
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
) -> Result<ScriptApplyResult, String> {
    crate::window_guard::ensure_window(&window, crate::window_guard::BAR, "改写 FlClash 激活脚本")?;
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

/// 以 `async` 方式在后台线程执行：目录发现与脚本回写不阻塞主线程。
#[tauri::command(async)]
pub fn flclash_restore_script_backup(
    window: tauri::WebviewWindow,
    fc: State<'_, FlClashState>,
) -> Result<String, String> {
    crate::window_guard::ensure_window(&window, crate::window_guard::BAR, "还原 FlClash 脚本备份")?;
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

#[tauri::command]
pub async fn flclash_test_profile_delay(
    app: AppHandle,
    fc: State<'_, FlClashState>,
    profile_id: Option<String>,
) -> Result<ProfileDelayTestResult, String> {
    let config = fc.config_snapshot();
    let mut discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(config.flclash_data_dir.as_deref()));
    fc.apply_subscription_overrides(&mut discovery);
    fetch_mihomo_version(&fc.http, &discovery).await?;

    let pool = fc.get_proxy_pool(&discovery, false);
    let (runtime_nodes, _, _) = fetch_runtime_proxies_state(&fc.http, &discovery)
        .await
        .unwrap_or_default();

    let clean_pid = profile_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let (target_nodes, max_conc, fallback_group) = if let Some(ref pid) = clean_pid {
        let prof = discovery.all_profiles.iter().find(|p| p.id == *pid);
        let raw_list = pool.profile_nodes.get(pid).cloned().unwrap_or_default();
        let names: Vec<String> = raw_list
            .into_iter()
            .filter_map(|(orig, kernel, _)| {
                if runtime_nodes.contains_key(&kernel) {
                    Some(kernel)
                } else if runtime_nodes.contains_key(&orig) {
                    Some(orig)
                } else {
                    None
                }
            })
            .collect();
        (
            names,
            10usize,
            prof.and_then(|p| p.current_group_name.clone()),
        )
    } else {
        let mut names = Vec::new();
        for raw_list in pool.profile_nodes.values() {
            for (orig, kernel, _) in raw_list {
                if runtime_nodes.contains_key(kernel) {
                    names.push(kernel.clone());
                } else if runtime_nodes.contains_key(orig) {
                    names.push(orig.clone());
                }
            }
        }
        (names, 14usize, None)
    };

    let (tested_count, alive_count, min_delay_ms) = if target_nodes.is_empty() {
        if let Some(ref grp) = fallback_group {
            test_group_delay_api(&fc.http, &discovery, grp).await?;
            let health = collect_routing_health_snapshot(&fc).await;
            emit_routing_health_if_changed(&app, &fc, &health, true);
            return Ok(ProfileDelayTestResult {
                profile_id: clean_pid,
                tested_count: 1,
                alive_count: 1,
                min_delay_ms: None,
                message: format!("已测速策略组「{grp}」"),
            });
        }
        (0, 0, None)
    } else {
        test_nodes_delay_concurrent(&fc.http, &discovery, target_nodes, max_conc).await
    };

    let health = collect_routing_health_snapshot(&fc).await;
    emit_routing_health_if_changed(&app, &fc, &health, true);

    let message = if tested_count == 0 {
        "未在运行内核中找到可测速节点（请确认 FlClash 已重载总控配置）".to_string()
    } else if let Some(min_ms) = min_delay_ms {
        format!("测速完成：{alive_count}/{tested_count} 可用，最低 {min_ms} ms")
    } else {
        format!("测速完成：{alive_count}/{tested_count} 可用（节点均超时）")
    };

    Ok(ProfileDelayTestResult {
        profile_id: clean_pid,
        tested_count,
        alive_count,
        min_delay_ms,
        message,
    })
}

#[tauri::command]
pub async fn flclash_update_profile_subscription(
    app: AppHandle,
    app_state: State<'_, AppState>,
    fc: State<'_, FlClashState>,
    profile_id: Option<String>,
) -> Result<ProfileSubscriptionUpdateResult, String> {
    let config = fc.config_snapshot();
    let mut discovery =
        discover_flclash_in_dir(&resolve_flclash_data_dir(config.flclash_data_dir.as_deref()));
    fc.apply_subscription_overrides(&mut discovery);

    let clean_pid = profile_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let db_path = discovery.data_dir.join("database.sqlite");
    let urls = if db_path.exists() {
        read_profile_subscription_urls(&db_path).unwrap_or_default()
    } else {
        std::collections::HashMap::new()
    };

    let targets: Vec<FlClashProfileRecord> = if let Some(ref pid) = clean_pid {
        discovery
            .all_profiles
            .iter()
            .filter(|p| p.id == *pid)
            .cloned()
            .collect()
    } else {
        discovery.all_profiles.clone()
    };

    if targets.is_empty() {
        return Err("未找到对应的订阅配置".into());
    }

    let now_ms = crate::flclash_traffic::now_unix_ms() as i64;
    let mut updated_count = 0usize;
    let mut failed_count = 0usize;
    let mut local_only_count = 0usize;
    let mut last_err = String::new();
    let mut override_updates: Vec<(String, ProfileSubscriptionOverride)> = Vec::new();

    for prof in &targets {
        let Some(sub_url) = urls.get(&prof.id) else {
            local_only_count += 1;
            continue;
        };
        match fetch_remote_subscription_yaml(&discovery, sub_url).await {
            Ok((yaml_text, sub_info)) => {
                if let Err(err) = write_profile_yaml_atomic(&discovery.data_dir, &prof.id, &yaml_text) {
                    failed_count += 1;
                    last_err = err;
                    continue;
                }
                override_updates.push((
                    prof.id.clone(),
                    ProfileSubscriptionOverride {
                        subscription_info: sub_info,
                        last_update_date: now_ms,
                    },
                ));
                updated_count += 1;
            }
            Err(err) => {
                failed_count += 1;
                last_err = err;
            }
        }
    }

    if !override_updates.is_empty() {
        let snapshot_to_save = {
            let mut guard = fc
                .subscription_overrides
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            for (pid, ov) in override_updates {
                guard.insert(pid, ov);
            }
            guard.clone()
        };
        let _ = app_state.store.write(SUB_OVERRIDES_FILE, &snapshot_to_save);
        fc.apply_subscription_overrides(&mut discovery);
    }

    let pool = fc.get_proxy_pool(&discovery, true);
    let online = fetch_mihomo_version(&fc.http, &discovery).await.is_ok();
    let mut reloaded_pool = false;
    if online {
        reloaded_pool = reload_universal_proxy_provider(&fc.http, &discovery).await.is_ok();
        let _ = reconcile_slots_with_controller(&fc.http, &discovery, &config, &pool, false).await;
    }

    let health = collect_routing_health_snapshot(&fc).await;
    emit_routing_health_if_changed(&app, &fc, &health, true);

    let message = if updated_count > 0 && failed_count == 0 {
        format!(
            "已更新 {updated_count} 个订阅，共 {} 个节点{}",
            pool.node_count,
            if reloaded_pool { "并已热重载" } else { "" }
        )
    } else if updated_count > 0 && failed_count > 0 {
        format!(
            "更新 {updated_count} 个成功、{failed_count} 个失败（{last_err}）"
        )
    } else if failed_count > 0 {
        format!("订阅更新失败：{last_err}")
    } else if local_only_count > 0 {
        format!("该配置无远程订阅地址，已重新扫描本地文件（{} 个节点）", pool.node_count)
    } else {
        format!("已完成重扫（{} 个节点）", pool.node_count)
    };

    Ok(ProfileSubscriptionUpdateResult {
        profile_id: clean_pid,
        updated_count,
        failed_count,
        node_count: pool.node_count,
        reloaded_pool,
        message,
    })
}

/// 启动跨全订阅真下载带宽测速（默认全选全部订阅，支持地区、去高倍与排除订阅清单）。
#[tauri::command]
pub async fn flclash_start_cross_sub_speedtest(
    app: AppHandle,
    fc: State<'_, FlClashState>,
    options: Option<CrossSubSpeedtestOptions>,
) -> Result<CrossSubSpeedtestProgress, String> {
    start_cross_sub_speedtest(app, &fc, options.unwrap_or_default()).await
}

/// 秒级取消正在运行的跨全订阅真带宽测速任务。
#[tauri::command]
pub fn flclash_cancel_cross_sub_speedtest(
    fc: State<'_, FlClashState>,
    run_id: Option<u64>,
) -> Result<bool, String> {
    Ok(fc
        .speedtest_ctrl
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .cancel_active(run_id))
}

/// 读取当前过滤条件与参与订阅集合对应的 10 分钟短期测速缓存。
#[tauri::command]
pub fn flclash_get_cross_sub_speedtest_cache(
    fc: State<'_, FlClashState>,
    region_filter: Option<String>,
    exclude_high_multiplier: Option<bool>,
    excluded_profile_ids: Option<Vec<String>>,
) -> Result<Option<CrossSubSpeedtestProgress>, String> {
    Ok(get_cached_speedtest_progress(
        &fc,
        region_filter.as_deref(),
        exclude_high_multiplier.unwrap_or(true),
        &excluded_profile_ids.unwrap_or_default(),
    ))
}
