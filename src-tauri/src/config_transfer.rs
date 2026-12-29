//! Explicit settings-only export / preview / confirm. No imported target is launched.
use std::{io::Read, sync::{Mutex, atomic::{AtomicU64, Ordering}}, time::Instant};
use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use crate::{AppState, applications::AppConfig, config_format::{self, ConfigurationBackup, PendingConfiguration}, state::UiState};

#[derive(Default)]
pub struct ConfigurationTransfers(pub Mutex<Option<PendingConfiguration>>);
static NEXT_TOKEN: AtomicU64 = AtomicU64::new(1);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview { token: String, file_name: String, changes: config_format::Changes, warnings: Vec<String> }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult { backup_path: String, config: AppConfig, ui: UiState }

fn settings_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == crate::windows::SETTINGS { Ok(()) } else { Err("请在设置窗口操作配置备份".into()) }
}

fn check_targets(backup: &mut ConfigurationBackup) -> Vec<String> {
    config_format::mark_targets(backup, crate::launcher::exists)
}

const MAX_THEME_EXPORT_BYTES: usize = 8 * 1024 * 1024;

fn sanitize_theme_export_file_name(raw: Option<String>) -> String {
    let fallback = "desktophub-theme.json".to_string();
    let Some(name) = raw else { return fallback; };
    let trimmed = name.trim();
    if trimmed.is_empty() { return fallback; }
    let base = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed).trim();
    let cleaned: String = base
        .chars()
        .filter(|ch| !matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') && !ch.is_control())
        .collect();
    let cleaned = cleaned.trim().trim_matches('.');
    if cleaned.is_empty() { return fallback; }
    if cleaned.to_ascii_lowercase().ends_with(".json") {
        cleaned.to_string()
    } else {
        format!("{cleaned}.json")
    }
}

/// 弹出原生 Windows 保存文件对话框，将带标注的主题自定义参数 JSON 原子写入用户自选路径。
#[tauri::command]
pub async fn export_theme_custom_json(
    app: AppHandle,
    window: WebviewWindow,
    content: String,
    default_file_name: Option<String>,
) -> Result<Option<String>, String> {
    settings_only(&window)?;
    let bytes = content.into_bytes();
    if bytes.is_empty() { return Err("主题配置内容为空".into()); }
    if bytes.len() > MAX_THEME_EXPORT_BYTES { return Err("主题配置超过 8 MiB，无法导出".into()); }
    let _: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| "主题配置 JSON 格式无效")?;
    let file_name = sanitize_theme_export_file_name(default_file_name);
    let dialog = app
        .dialog()
        .file()
        .add_filter("DesktopHub 主题配置", &["json"])
        .set_file_name(&file_name);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = dialog.blocking_save_file() else { return Ok(None); };
        let mut path = file.into_path().map_err(|_| "只支持本地配置文件")?;
        if path.extension().is_none() {
            path.set_extension("json");
        }
        let state = app.state::<AppState>();
        let parent = path.parent().ok_or("保存位置无效")?.canonicalize().map_err(|_| "无法读取保存目录")?;
        let root = state.store.root().canonicalize().map_err(|_| "无法读取配置目录")?;
        if parent.starts_with(root) { return Err("请选择应用 data 目录之外的保存位置".into()); }
        crate::storage::write_file_atomic(&path, &bytes)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    }).await.map_err(|_| "导出任务未完成")?
}

fn sanitize_theme_text_file_name(raw: Option<String>, ext: &str) -> String {
    let fallback = format!("desktophub-theme-ai-template.{ext}");
    let Some(name) = raw else { return fallback; };
    let trimmed = name.trim();
    if trimmed.is_empty() { return fallback; }
    let base = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed).trim();
    let cleaned: String = base
        .chars()
        .filter(|ch| !matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') && !ch.is_control())
        .collect();
    let cleaned = cleaned.trim().trim_matches('.');
    if cleaned.is_empty() { return fallback; }
    let suffix = format!(".{ext}");
    if cleaned.to_ascii_lowercase().ends_with(&suffix) {
        cleaned.to_string()
    } else {
        format!("{cleaned}{suffix}")
    }
}

/// 弹出原生 Windows 保存文件对话框，将自定义主题 AI 模板 `.css` 或开发包 `.md` 原子写入用户自选路径。
#[tauri::command]
pub async fn export_theme_text_file(
    app: AppHandle,
    window: WebviewWindow,
    content: String,
    default_file_name: Option<String>,
    file_kind: String,
) -> Result<Option<String>, String> {
    settings_only(&window)?;
    let (filter_label, ext): (&'static str, &'static str) = match file_kind.trim().to_ascii_lowercase().as_str() {
        "css" => ("CSS 样式文件", "css"),
        "md" => ("Markdown 文档", "md"),
        _ => return Err("仅支持导出 .css 或 .md 文件".into()),
    };
    let bytes = content.into_bytes();
    if bytes.is_empty() { return Err("导出内容为空".into()); }
    if bytes.len() > MAX_THEME_EXPORT_BYTES { return Err("导出文件超过 8 MiB 上限".into()); }
    let file_name = sanitize_theme_text_file_name(default_file_name, ext);
    let dialog = app
        .dialog()
        .file()
        .add_filter(filter_label, &[ext])
        .set_file_name(&file_name);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = dialog.blocking_save_file() else { return Ok(None); };
        let mut path = file.into_path().map_err(|_| "只支持本地文件路径")?;
        let ext_ok = path
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case(ext));
        if !ext_ok {
            let mut name = path.file_name().unwrap_or_default().to_os_string();
            name.push(".");
            name.push(ext);
            path.set_file_name(name);
        }
        let state = app.state::<AppState>();
        let parent = path.parent().ok_or("保存位置无效")?.canonicalize().map_err(|_| "无法读取保存目录")?;
        let root = state.store.root().canonicalize().map_err(|_| "无法读取配置目录")?;
        if parent.starts_with(root) { return Err("请选择应用 data 目录之外的保存位置".into()); }
        crate::storage::write_file_atomic(&path, &bytes)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    }).await.map_err(|_| "导出任务未完成")?
}

#[tauri::command]
pub async fn export_configuration(app: AppHandle, window: WebviewWindow) -> Result<Option<String>, String> {
    settings_only(&window)?;
    let dialog = app.dialog().file().add_filter("DesktopHub 配置", &["json"]).set_file_name("DesktopHub-config.json");
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = dialog.blocking_save_file() else { return Ok(None); };
        let path = file.into_path().map_err(|_| "只支持本地配置文件")?;
        let state = app.state::<AppState>();
        let parent = path.parent().ok_or("保存位置无效")?.canonicalize().map_err(|_| "无法读取保存目录")?;
        let root = state.store.root().canonicalize().map_err(|_| "无法读取配置目录")?;
        if parent.starts_with(root) { return Err("请选择应用 data 目录之外的备份位置".into()); }
        let _gate = state.configuration_gate.lock().map_err(|_| "配置暂时不可用")?;
        let apps = state.apps.lock().map_err(|_| "应用配置暂时不可用")?;
        let backup = ConfigurationBackup::capture(&apps, &state.ui.snapshot());
        config_format::validate(&backup)?;
        let bytes = serde_json::to_vec_pretty(&backup).map_err(|_| "无法导出配置")?;
        if bytes.len() > config_format::MAX_BYTES { return Err("配置超过 2 MiB，无法导出".into()); }
        crate::storage::write_file_atomic(&path, &bytes)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    }).await.map_err(|_| "导出任务未完成")?
}

#[tauri::command]
pub async fn preview_configuration_import(app: AppHandle, window: WebviewWindow) -> Result<Option<ImportPreview>, String> {
    settings_only(&window)?;
    *app.state::<ConfigurationTransfers>().0.lock().map_err(|_| "配置预览暂时不可用")? = None;
    let dialog = app.dialog().file().add_filter("DesktopHub 配置", &["json"]);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = dialog.blocking_pick_file() else { return Ok(None); };
        let path = file.into_path().map_err(|_| "只支持本地配置文件")?;
        let mut bytes = Vec::new();
        std::fs::File::open(&path).map_err(|_| "无法打开所选文件")?.take(config_format::MAX_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(|_| "无法读取所选文件")?;
        let mut backup = config_format::parse(&bytes)?;
        for item in &mut backup.applications.apps { item.broken = None; }
        let state = app.state::<AppState>();
        let current = {
            let _gate = state.configuration_gate.lock().map_err(|_| "配置暂时不可用")?;
            let apps = state.apps.lock().map_err(|_| "应用配置暂时不可用")?;
            ConfigurationBackup::capture(&apps, &state.ui.snapshot())
        };
        let changes = config_format::describe(&current, &backup);
        let warnings = check_targets(&mut backup);
        let token = format!("{}-{}", std::process::id(), NEXT_TOKEN.fetch_add(1, Ordering::Relaxed));
        let preview = ImportPreview { token: token.clone(), file_name: path.file_name().unwrap_or_default().to_string_lossy().into_owned(), changes, warnings };
        *app.state::<ConfigurationTransfers>().0.lock().map_err(|_| "配置预览暂时不可用")? = Some(PendingConfiguration { token, backup, fingerprint: current.fingerprint()?, created: Instant::now() });
        Ok(Some(preview))
    }).await.map_err(|_| "配置预览任务未完成")?
}

#[tauri::command]
pub fn cancel_configuration_import(app: AppHandle, window: WebviewWindow, token: String) -> Result<(), String> {
    settings_only(&window)?;
    let service = app.state::<ConfigurationTransfers>();
    let mut pending = service.0.lock().map_err(|_| "配置预览暂时不可用")?;
    if pending.as_ref().is_some_and(|item| item.token == token) { *pending = None; }
    Ok(())
}

#[tauri::command]
pub async fn apply_configuration_import(app: AppHandle, window: WebviewWindow, token: String) -> Result<ImportResult, String> {
    settings_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let service = app.state::<ConfigurationTransfers>();
        let mut pending = service.0.lock().map_err(|_| "配置预览暂时不可用")?;
        let item = pending.as_mut().ok_or("导入已取消或预览已失效，请重新选择文件")?;
        let state = app.state::<AppState>();
        let _gate = state.configuration_gate.lock().map_err(|_| "配置暂时不可用")?;
        let mut apps = state.apps.lock().map_err(|_| "应用配置暂时不可用")?;
        let previous = state.ui.snapshot();
        let current = ConfigurationBackup::capture(&apps, &previous);
        item.validate_confirmation(&token, &current)?;
        check_targets(&mut item.backup);
        let prefs = item.backup.merged_preferences(&previous);
        let backup_path = state.store.write_configuration(&item.backup.applications, &prefs, &current)?;
        *apps = item.backup.applications.clone();
        let config = apps.clone();
        let ui = state.ui.update(|ui| item.backup.preferences.apply(ui));
        *pending = None;
        drop(apps);
        drop(pending);
        // 先释放配置门禁再执行窗口主题/位置更新与广播，避免非主线程持锁跨 window_getter! 引发 AB-BA 死锁。
        drop(_gate);
        if previous.island_page == crate::state::PANEL_TRANSLATION && ui.island_page != previous.island_page { crate::translation::cancel_for_window(&app, crate::windows::BAR); }
        if previous.island_anchor != ui.island_anchor || previous.island_shape != ui.island_shape { state.windows.set_bar_free_position(false); }
        if previous.theme != ui.theme { crate::windows::sync_all_native_window_themes(&app, &ui.theme); }
        crate::windows::place_bar(&app, &state.windows);
        crate::cursor_dodge::force_reset(&app);
        crate::desktop_features::notify_foreground_watch_prefs_changed();
        crate::peripherals::notify_peripherals_watch(&app);
        crate::orca_accounts::notify_orca_accounts_watch(&app);
        crate::broadcast_apps(&app, &config); crate::broadcast_ui(&app);
        Ok(ImportResult { backup_path: backup_path.to_string_lossy().into_owned(), config, ui: state.ui.snapshot() })
    }).await.map_err(|_| "恢复任务未完成，请重启以检查恢复记录")?
}

#[cfg(test)]
mod tests {
    use super::{sanitize_theme_export_file_name, sanitize_theme_text_file_name};

    #[test]
    fn sanitize_theme_export_name_handles_empty_and_paths() {
        assert_eq!(sanitize_theme_export_file_name(None), "desktophub-theme.json");
        assert_eq!(sanitize_theme_export_file_name(Some("   ".into())), "desktophub-theme.json");
        assert_eq!(
            sanitize_theme_export_file_name(Some("C:\\temp\\my:theme*2026".into())),
            "mytheme2026.json"
        );
        assert_eq!(
            sanitize_theme_export_file_name(Some("desktophub-theme-20261222-174500.json".into())),
            "desktophub-theme-20261222-174500.json"
        );
    }

    #[test]
    fn sanitize_theme_text_name_enforces_extension_and_strips_paths() {
        assert_eq!(sanitize_theme_text_file_name(None, "css"), "desktophub-theme-ai-template.css");
        assert_eq!(sanitize_theme_text_file_name(Some("   ".into()), "md"), "desktophub-theme-ai-template.md");
        assert_eq!(
            sanitize_theme_text_file_name(Some("D:\\tmp\\ai:kit*2026".into()), "css"),
            "aikit2026.css"
        );
        assert_eq!(
            sanitize_theme_text_file_name(Some("desktophub-theme-ai-kit.md".into()), "md"),
            "desktophub-theme-ai-kit.md"
        );
    }
}
