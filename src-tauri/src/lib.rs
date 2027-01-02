//! DesktopHub Lite 桌面外壳。
//!
//! 阶段 1 接通了「界面 ↔ Rust ↔ 隔离数据目录」的链路；阶段 2 在此之上接通：
//! - 应用配置的真实增删改（手动添加文件 / 文件夹、导入桌面快捷方式、编辑、删除、排序）；
//! - 真实启动（EXE / LNK / 目录 / 网址一律交给 `ShellExecuteW`，保留 LNK 自身语义）；
//! - 真实 Windows 图标（Shell 图标抽取 + 本地 PNG 缓存）。
//!
//! 剪贴板与翻译只登记契约，不读写真实数据、不发真实请求（阶段 3 / 4）。

mod adb;
mod app_discovery;
mod app_pack;
mod applications;
mod approvals;
mod bar_drop;
mod clipboard;
mod clipboard_service;
mod connectivity;
mod capture_privacy;
mod cursor_dodge;
mod desktop_files;
mod desktop_support;
mod desktop_features;
mod exec;
mod expense;
mod file_shelf;
mod flclash;
mod flclash_traffic;
mod full_backup;
mod icons;
mod image_preview;
mod audio;
mod config_format;
mod config_transfer;
mod data_location;
mod launcher;
mod logging;
mod mail;
mod ocr;
mod orca_accounts;
mod pack_scripts;
mod peripherals;
mod port_sentinel;
mod snippets;
mod state;
mod sticky_notes;
mod storage;
mod system_apps;
pub mod takeover;
mod task_runner;
mod telemetry;
mod theme_assets;
mod translation;
mod file_preview;
mod pin_image;
mod quick_look;
mod windows;
mod window_guard;
mod wechat;
mod notifications;
mod notifications_wpn;
mod weather;

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, State, WebviewWindow, WindowEvent,
};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;

use applications::{AppConfig, HubApp, OpenResult};
use clipboard::ClipboardIndex;
use state::{
    UiState, UiStateHandle, CATEGORY_ALL, PANEL_CATEGORY, PANEL_CLIPBOARD, PANEL_OVERFLOW,
    PANEL_TRANSLATION, valid_theme,
};
use storage::Store;
use translation::TranslationSettings;
use windows::{WindowsHandle, WindowState};

static PAGE_SEQ: AtomicU64 = AtomicU64::new(0);
static THEME_SEQ: AtomicU64 = AtomicU64::new(0);
static MOTION_SEQ: AtomicU64 = AtomicU64::new(0);
static SHAPE_SEQ: AtomicU64 = AtomicU64::new(0);
static NAV_LAYOUT_SEQ: AtomicU64 = AtomicU64::new(0);
static KEEP_CAPSULE_SEQ: AtomicU64 = AtomicU64::new(0);
static CATEGORY_SEQ: AtomicU64 = AtomicU64::new(0);

pub const UI_STATE_EVENT: &str = "ui-state";
/// 应用配置变化事件：图标条、溢出网格、设置窗口各自持有一份镜像，靠它刷新。
pub const APPLICATIONS_EVENT: &str = "applications-changed";
/// 灵动岛主窗失焦通知：由前端结合交互保护态决定是否自动收起。
pub const ISLAND_WINDOW_BLUR_EVENT: &str = "island-window-blur";
/// 需要跨重启保留的界面偏好。
pub const UI_PREFS_FILE: &str = "ui-preferences.json";

/// 应用运行期共享状态。
pub struct AppState {
    island_reading_explanation: AtomicBool,
    store: Store,
    configuration_gate: Mutex<()>,
    ui_persist_gate: tokio::sync::Mutex<()>,
    settings_window_gate: tokio::sync::Mutex<()>,
    translation_window_gate: tokio::sync::Mutex<()>,
    apps: Mutex<AppConfig>,
    ui: UiStateHandle,
    windows: WindowsHandle,
    clipboard: Mutex<ClipboardIndex>,
    snippets: Mutex<snippets::SnippetIndex>,
    sticky_notes: Mutex<sticky_notes::StickyNotesStore>,
    file_shelf: Mutex<file_shelf::ShelfIndex>,
    translation: Mutex<TranslationSettings>,
    running: AtomicBool,
    translation_cancel: Mutex<std::collections::HashMap<String, translation::PendingTranslation>>,
    shortcuts: Mutex<desktop_support::Shortcuts>,
    update_status: Mutex<Option<desktop_features::UpdateStatus>>,
    update_check_gate: tokio::sync::Mutex<()>,
    provider_demand: Mutex<state::ProviderDemand>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    version: &'static str,
    stage: &'static str,
    reads_real_clipboard: bool,
    launches_external_apps: bool,
    data_dir: String,
}

static TRAY_MEETING_ITEM: std::sync::OnceLock<
    std::sync::Mutex<Option<MenuItem<tauri::Wry>>>,
> = std::sync::OnceLock::new();

fn tray_meeting_item_slot() -> &'static std::sync::Mutex<Option<MenuItem<tauri::Wry>>> {
    TRAY_MEETING_ITEM.get_or_init(|| std::sync::Mutex::new(None))
}

fn sync_tray_meeting_item(app: &AppHandle) {
    let hidden = app
        .try_state::<AppState>()
        .map(|state| state.ui.snapshot().island_appearance.hide_from_capture)
        .unwrap_or(false);
    let slot = tray_meeting_item_slot();
    if let Ok(guard) = slot.lock() {
        if let Some(item) = guard.as_ref() {
            let label = if hidden {
                "退出会议隐身"
            } else {
                "开启会议隐身"
            };
            let _ = item.set_text(label);
        }
    }
}

pub(crate) fn broadcast_ui(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let snapshot = state.ui.snapshot();
    sync_tray_meeting_item(app);
    for (label, _window) in app.webview_windows() {
        if label == crate::ocr::CAPTURE_WINDOW {
            continue;
        }
        if label == windows::BAR || windows::is_window_visible_fast(app, &label) {
            let _ = app.emit_to(label.as_str(), UI_STATE_EVENT, &snapshot);
        } else if matches!(
            label.as_str(),
            windows::SETTINGS
                | windows::POP
                | windows::TRANSLATION
                | windows::CLIPBOARD_POPUP
                | windows::ALT_TAB_SWITCHER
        ) {
            state.windows.mark_hidden_window_dirty(&label, UI_STATE_EVENT);
        }
    }
}

/// 应用配置变化后定向广播给灵动岛及当前可见的设置/弹层窗口。
fn broadcast_apps(app: &AppHandle, config: &AppConfig) {
    windows::emit_to_visible(
        app,
        &[windows::BAR, windows::SETTINGS, windows::POP],
        APPLICATIONS_EVENT,
        config,
    );
}

/// 主岛 `bar` 收起进入静息后延迟切至 WebView2 低内存目标档位（`LOW`），
/// 促使 Chromium 及时释放展开面板残留的 GPU 瓦片、Blink 缓存与 V8 堆内存；
/// 若期间再次展开或切页，单调代次递增会自动取消本次切换。
fn schedule_bar_collapsed_low_memory(app: &AppHandle, delay_ms: u64) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let expected_gen = state.windows.schedule_bar_low_memory();
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if delay_ms > 0 {
            tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
        }
        let Some(state) = handle.try_state::<AppState>() else {
            return;
        };
        if !state.running.load(Ordering::Relaxed) {
            return;
        }
        let expanded = state.ui.read(|ui| ui.island_expanded);
        if !state
            .windows
            .should_apply_bar_low_memory(expected_gen, expanded)
        {
            return;
        }
        let main_handle = handle.clone();
        let _ = handle.run_on_main_thread(move || {
            let Some(state) = main_handle.try_state::<AppState>() else {
                return;
            };
            if state.ui.read(|ui| ui.island_expanded) {
                return;
            }
            if let Some(bar) = main_handle.get_webview_window(windows::BAR) {
                windows::apply_low_memory_target(&bar);
            }
        });
    });
}

/// 展开灵动岛或切入重交互页面时取消待执行的低内存切换，并在当前处于 `LOW` 档位时切回 `NORMAL`。
fn restore_bar_normal_memory(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    if !state.windows.cancel_bar_low_memory_and_need_normal() {
        return;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(bar) = handle.get_webview_window(windows::BAR) {
            windows::apply_normal_memory_target(&bar);
        }
    });
}

/// 隐藏副窗（`pop` / `settings`）满 240 秒后自动销毁 WebView2 进程以释放驻留内存；
/// 若期间再次打开窗口则代数递增自动取消本次回收。
fn schedule_secondary_idle_recycle(app: &AppHandle, label: &str) {
    if !windows::is_recyclable_secondary_window(label) {
        return;
    }
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let expected_gen = state.windows.schedule_idle_recycle(label);
    let handle = app.clone();
    let target_label = label.to_string();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(
            windows::SECONDARY_IDLE_RECYCLE_SECS,
        ))
        .await;
        let Some(state) = handle.try_state::<AppState>() else {
            return;
        };
        if !state.running.load(Ordering::Relaxed) {
            return;
        }
        if handle.get_webview_window(&target_label).is_none() {
            return;
        }
        let visible = windows::is_window_visible_fast(&handle, &target_label);
        if !state
            .windows
            .should_recycle_secondary(&target_label, expected_gen, visible)
        {
            return;
        }
        let main_handle = handle.clone();
        let label_for_destroy = target_label.clone();
        let _ = handle.run_on_main_thread(move || {
            let Some(state) = main_handle.try_state::<AppState>() else {
                return;
            };
            let Some(window) = main_handle.get_webview_window(&label_for_destroy) else {
                return;
            };
            let still_visible = window.is_visible().unwrap_or(false);
            if state
                .windows
                .should_recycle_secondary(&label_for_destroy, expected_gen, still_visible)
            {
                let _ = window.destroy();
            }
        });
    });
}

/// 隐藏副窗在再次显示复用时，按脏事件清单精准补推最新快照。
pub(crate) fn flush_dirty_events_for_window(app: &AppHandle, label: &str) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let dirty_events = state.windows.take_hidden_window_dirty(label);
    if dirty_events.is_empty() {
        return;
    }
    for event in dirty_events {
        match event.as_str() {
            UI_STATE_EVENT => {
                let snapshot = state.ui.snapshot();
                let _ = app.emit_to(label, UI_STATE_EVENT, &snapshot);
            }
            APPLICATIONS_EVENT => {
                let config = state.apps.lock().unwrap_or_else(|e| e.into_inner()).clone();
                let _ = app.emit_to(label, APPLICATIONS_EVENT, &config);
            }
            "clipboard-changed" => {
                let _ = app.emit_to(label, "clipboard-changed", ());
            }
            snippets::SNIPPETS_EVENT => {
                let guard = state.snippets.lock().unwrap_or_else(|e| e.into_inner());
                let payload = snippets::SnippetPayload::from(&*guard);
                drop(guard);
                let _ = app.emit_to(label, snippets::SNIPPETS_EVENT, &payload);
            }
            "shortcuts-changed" => {
                let shortcuts = state.shortcuts.lock().unwrap_or_else(|e| e.into_inner()).clone();
                let _ = app.emit_to(label, "shortcuts-changed", &shortcuts);
            }
            "translation-settings-changed" => {
                let _ = app.emit_to(label, "translation-settings-changed", ());
            }
            app_discovery::DISCOVERY_EVENT => {
                let snapshot = app_discovery::current_snapshot(app);
                let _ = app.emit_to(label, app_discovery::DISCOVERY_EVENT, &snapshot);
            }
            app_pack::PACK_SETTINGS_EVENT => {
                let config = app_pack::load_config(app);
                let _ = app.emit_to(label, app_pack::PACK_SETTINGS_EVENT, &config);
            }
            peripherals::PERIPHERALS_EVENT => {
                if let Some(pstate) = app.try_state::<peripherals::PeripheralBatteryState>() {
                    let snapshot = pstate
                        .snapshot
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .clone();
                    let _ = app.emit_to(label, peripherals::PERIPHERALS_EVENT, &snapshot);
                }
            }
            orca_accounts::ORCA_ACCOUNTS_EVENT => {
                if let Some(ostate) = app.try_state::<orca_accounts::OrcaAccountsState>() {
                    let snapshot = ostate
                        .snapshot
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .clone();
                    let _ = app.emit_to(label, orca_accounts::ORCA_ACCOUNTS_EVENT, &snapshot);
                }
            }
            takeover::TAKEOVER_STATE_EVENT => {
                if let Some(mgr) = app.try_state::<takeover::TakeoverManager>() {
                    let snapshot = mgr.snapshot();
                    let _ = app.emit_to(label, takeover::TAKEOVER_STATE_EVENT, &snapshot);
                }
            }
            _ => {}
        }
    }
}

/// 关闭 POP 弹层的可测试核心：先作废当前会话票据（防止迟到的失焦再关闭后续面板），
/// 再隐藏窗口并清除显示时刻记录。
pub(crate) fn close_pop_window_with(handle: &windows::WindowsHandle, hide: impl FnOnce()) {
    handle.invalidate_pop_session();
    hide();
    handle.clear_pop_shown();
}

/// 关闭 POP 弹层并复位锚点与显示时刻记录（唯一收口入口，由 Rust 状态机维护）；
/// 若回到未展开的收起稳态，同步唤醒光标避让监控线程恢复检测。
pub(crate) fn close_pop_window(app: &AppHandle, handle: &windows::WindowsHandle) {
    close_pop_window_with(handle, || hide_window(app, windows::POP));
    if let Some(state) = app.try_state::<AppState>() {
        let ui = state.ui.snapshot();
        if !ui.island_expanded && ui.panel.is_none() {
            cursor_dodge::notify(app);
        }
    }
}

pub(crate) fn hide_window(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        if label == windows::POP && !window.is_visible().unwrap_or(false) {
            return;
        }
        if window.hide().is_ok() {
            if label == windows::BAR {
                cursor_dodge::force_reset(app);
                approvals::visibility(app, false);
                let _ = window.emit_to(label, "island-visibility", false);
                peripherals::notify_peripherals_watch(app);
                orca_accounts::notify_orca_accounts_watch(app);
                schedule_bar_collapsed_low_memory(app, 0);
            } else if windows::is_recyclable_secondary_window(label) {
                windows::suspend_hidden_webview(&window);
                schedule_secondary_idle_recycle(app, label);
            }
        }
    }
}

fn display_window(window: &WebviewWindow) -> tauri::Result<()> {
    let label = window.label();
    if windows::is_recyclable_secondary_window(label) {
        if let Some(state) = window.app_handle().try_state::<AppState>() {
            state.windows.cancel_idle_recycle(label);
        }
    }
    let bar = label == windows::BAR;
    if !bar {
        if let Err(error) = capture_privacy::sync_new_window(window.app_handle(), window) {
            log_warn!("窗口 {label} 显示前同步屏幕共享隐藏失败：{error}");
            return Err(tauri::Error::Io(std::io::Error::other(error)));
        }
        windows::resume_webview(window);
    }
    #[cfg(windows)]
    let restoring = bar && !windows::is_window_visible_fast(window.app_handle(), windows::BAR);
    window.show()?;
    capture_privacy::reapply_after_show(window.app_handle(), window);
    windows::cache_window_hwnd(window);
    #[cfg(windows)]
    if restoring {
        // Tao 在显示 HWND 时可能重写窗口样式并清空 HRGN。显隐完成后重设
        // 原来的命中区，包括不获取焦点的显示路径，即使 Vue 尺寸没有变化。
        let app = window.app_handle().clone();
        window.run_on_main_thread(move || {
            if let Some(state) = app.try_state::<AppState>() {
                windows::restore_bar_region(&app, &state.windows);
            }
        })?;
    }
    if bar {
        bar_drop::ensure_bar_drop_targets(window.app_handle());
        cursor_dodge::notify(window.app_handle());
        approvals::visibility(window.app_handle(), true);
        let _ = window.emit_to(windows::BAR, "island-visibility", true);
        peripherals::notify_peripherals_watch(window.app_handle());
        orca_accounts::notify_orca_accounts_watch(window.app_handle());
    }
    Ok(())
}

pub(crate) fn reveal_bar(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(windows::BAR) {
        if let Err(error) = display_window(&window) {
            log_warn!("显示灵动岛失败：{error}");
        }
    }
}

pub(crate) fn show_window(app: &AppHandle, label: &str) {
    if label == windows::BAR && !capture_privacy::prepare_to_show(app) {
        spawn_open_settings(app.clone(), None);
        return;
    }
    if let Some(window) = app.get_webview_window(label) {
        if let Err(error) = display_window(&window) {
            log_warn!("显示窗口 {label} 失败：{error}");
            return;
        }
        let _ = window.set_focus();
    } else {
        log_warn!("找不到窗口 {label}");
    }
}

/// 保存成功后才发布内存状态；与配置恢复共用锁，避免旧快照覆盖刚恢复的数据。
pub(crate) fn update_ui_preferences(app: &AppHandle, change: impl FnOnce(&mut UiState)) -> Result<UiState, String> {
    let state = app.state::<AppState>();
    let _gate = state.configuration_gate.lock().map_err(|_| "配置暂时不可用")?;
    let mut current = state.ui.0.lock().map_err(|_| "界面状态暂时不可用")?;
    let mut next = current.clone();
    change(&mut next);
    state.store.write(UI_PREFS_FILE, &state::UiPreferences::from_state(&next))?;
    *current = next.clone();
    Ok(next)
}

// ---------------------------------------------------------------- 基础命令

#[tauri::command]
fn app_info(state: State<'_, AppState>) -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION"),
        stage: "clipboard-translation-portable",
        reads_real_clipboard: true,
        launches_external_apps: true,
        data_dir: state.store.root().to_string_lossy().into_owned(),
    }
}

#[tauri::command]
fn ui_state(state: State<'_, AppState>) -> UiState {
    state.ui.snapshot()
}

#[tauri::command]
fn take_pending_startup_coalesce(state: State<'_, AppState>) -> bool {
    state.windows.take_pending_startup_coalesce()
}

#[tauri::command]
async fn reveal_bar_for_coalesce(app: AppHandle) {
    if capture_privacy::prepare_to_show(&app) {
        reveal_bar(&app);
    }
}

#[tauri::command]
async fn set_bar_coalesce_passthrough(app: AppHandle, active: bool) {
    if let Some(bar) = app.get_webview_window(windows::BAR) {
        let _ = bar.set_ignore_cursor_events(active);
    }
    if active {
        // 兜底复位任务：避免异常中断导致灵动岛长期处于鼠标穿透状态
        let guard_app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(4500)).await;
            if let Some(bar) = guard_app.get_webview_window(windows::BAR) {
                let _ = bar.set_ignore_cursor_events(false);
            }
        });
    }
}

#[tauri::command]
async fn preview_startup_splash(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    cursor_dodge::force_reset(&app);
    if state.ui.snapshot().island_expanded {
        state.ui.update(|ui| {
            ui.island_expanded = false;
            ui.panel = None;
        });
        broadcast_ui(&app);
        schedule_bar_collapsed_low_memory(&app, windows::BAR_COLLAPSED_LOW_MEM_DELAY_MS);
    }
    if capture_privacy::prepare_to_show(&app) {
        reveal_bar(&app);
    }
    let _ = app.emit_to(windows::BAR, "island-coalesce-preview", ());
    Ok(())
}

#[tauri::command]
fn set_island_reading_explanation(window: WebviewWindow, state: State<'_, AppState>, active: bool) {
    if window.label() == windows::BAR { state.island_reading_explanation.store(active, Ordering::Relaxed); }
}

#[tauri::command]
fn set_island_expanded(app: AppHandle, expanded: bool, focus: Option<bool>) -> UiState {
    let started_at = std::time::Instant::now();
    let want_focus = focus.unwrap_or(false);
    let state = app.state::<AppState>();
    let was_expanded = state.ui.read(|ui| ui.island_expanded);
    // 已处于展开态再次请求展开/聚焦时走轻量快路径：仅补设焦点，避免重跑置顶/拖放目标校准/全窗 broadcast_ui。
    if was_expanded && expanded {
        if want_focus {
            if let Some(bar) = app.get_webview_window(windows::BAR) {
                if windows::is_window_visible_fast(&app, windows::BAR) {
                    let _ = bar.set_focus();
                } else {
                    show_window(&app, windows::BAR);
                }
            }
        }
        return state.ui.snapshot();
    }
    let next = state.ui.update(|ui| {
        ui.island_expanded = expanded;
        ui.panel = if expanded && ui.island_page != state::PANEL_APPLICATIONS {
            Some(ui.island_page.clone())
        } else { None };
    });
    if expanded {
        restore_bar_normal_memory(&app);
        cursor_dodge::force_reset(&app);
        // 主岛展开态统一隐藏 POP（系统舱抽屉与主岛互斥），并复位锚点。
        close_pop_window(&app, &state.windows);
        state.windows.mark_pop_shown();
        state.windows.mark_bar_expanded();
        // 宿主侧兜底置顶：悬停展开不经过前端 `raise_island_topmost`、待回答项
        // 自动展开等路径也必须压在其它 topmost 窗口之上，优先于拖放目标校准避免阻塞展开。
        windows::raise_bar_topmost(&app, "island-expanded");
    } else {
        cursor_dodge::notify(&app);
        close_pop_window(&app, &state.windows);
        state.windows.clear_bar_expanded();
        schedule_bar_collapsed_low_memory(&app, windows::BAR_COLLAPSED_LOW_MEM_DELAY_MS);
    }
    if want_focus {
        show_window(&app, windows::BAR);
    } else if expanded {
        // show_window -> display_window 已会触发 ensure_bar_drop_targets，仅无聚焦展开时在此补调。
        bar_drop::ensure_bar_drop_targets(&app);
    }
    telemetry::notify_state_changed();
    broadcast_ui(&app);
    let elapsed = started_at.elapsed();
    if elapsed >= std::time::Duration::from_millis(400) {
        log_warn!(
            "set_island_expanded(expanded={expanded}, focus={focus:?}) 耗时过长：{}ms",
            elapsed.as_millis()
        );
    }
    next
}

#[tauri::command]
fn set_island_anchor(app: AppHandle, anchor: String) -> Result<UiState, String> {
    if !["left", "center", "right"].contains(&anchor.as_str()) { return Err("未知停靠位置".into()); }
    let state = app.state::<AppState>();
    let next = update_ui_preferences(&app, |ui| ui.island_anchor = anchor)?;
    state.windows.set_bar_free_position(false);
    windows::place_bar(&app, &state.windows);
    cursor_dodge::force_reset(&app);
    broadcast_ui(&app);
    Ok(next)
}

pub(crate) fn select_island_page_sync(app: &AppHandle, page: String, focus: Option<bool>) -> Result<UiState, String> {
    if !state::valid_island_page(&page) { return Err("未知灵动岛页面".into()); }
    let state = app.state::<AppState>();
    let next = update_ui_preferences(app, |ui| {
        ui.island_page = page.clone();
        ui.island_expanded = true;
        ui.panel = if page == state::PANEL_APPLICATIONS { None } else { Some(page.clone()) };
    })?;
    // LG-05：切离翻译页或收起灵动岛时保留在途翻译请求，切回翻译页可直接查看已完成译文。
    restore_bar_normal_memory(app);
    cursor_dodge::force_reset(app);
    state.windows.mark_bar_expanded();
    windows::raise_bar_topmost(app, "island-page");
    #[cfg(windows)]
    bar_drop::ensure_bar_drop_targets(app);
    if focus.unwrap_or(true) { show_window(app, windows::BAR); }
    close_pop_window(app, &state.windows);
    broadcast_ui(app);
    Ok(next)
}

#[tauri::command]
async fn select_island_page(app: AppHandle, page: String, focus: Option<bool>) -> Result<UiState, String> {
    if !state::valid_island_page(&page) { return Err("未知灵动岛页面".into()); }
    let seq = PAGE_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let state = app.state::<AppState>();
    let _order = state.ui_persist_gate.lock().await;
    if seq < PAGE_SEQ.load(Ordering::SeqCst) && !focus.unwrap_or(true) {
        return Ok(state.ui.snapshot());
    }
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || select_island_page_sync(&handle, page, focus))
        .await
        .map_err(|_| "切换灵动岛页面中断".to_string())?
}

#[tauri::command]
fn current_window_label(window: WebviewWindow) -> String { window.label().to_string() }

#[tauri::command]
async fn open_translation_window(app: AppHandle, focus: Option<bool>) -> Result<(), String> {
    let state = app.state::<AppState>();
    let _gate = state.translation_window_gate.lock().await;
    state.windows.cancel_idle_recycle(windows::TRANSLATION);
    let existing_hidden = app
        .get_webview_window(windows::TRANSLATION)
        .is_some_and(|w| !w.is_visible().unwrap_or(false));
    let handle_for_ensure = app.clone();
    let window = tauri::async_runtime::spawn_blocking(move || {
        windows::ensure_translation(&handle_for_ensure)
    })
    .await
    .map_err(|_| "创建翻译窗口任务中断".to_string())??;
    // 打开居中独立翻译窗前收起置顶主岛，避免展开态主岛压住翻译窗顶栏
    if state.ui.snapshot().island_expanded {
        state.ui.update(|ui| {
            ui.island_expanded = false;
            ui.panel = None;
        });
        state.windows.clear_bar_expanded();
        cursor_dodge::force_reset(&app);
        broadcast_ui(&app);
        schedule_bar_collapsed_low_memory(&app, windows::BAR_COLLAPSED_LOW_MEM_DELAY_MS);
    }
    if existing_hidden {
        windows::resume_webview(&window);
    }
    window.show().map_err(|_| "无法显示翻译窗口")?;
    if existing_hidden {
        flush_dirty_events_for_window(&app, windows::TRANSLATION);
    }
    if focus.unwrap_or(true) { window.set_focus().map_err(|_| "无法激活翻译窗口")?; }
    Ok(())
}

#[tauri::command]
fn close_translation_window(app: AppHandle) {
    translation::cancel_for_window(&app, windows::TRANSLATION);
    let _ = app.emit_to(windows::TRANSLATION, "translation-window-hidden", ());
    hide_window(&app, windows::TRANSLATION);
}

// ---------------------------------------------------------------- 窗口命令

#[tauri::command]
fn toggle_panel(app: AppHandle, panel: String) -> Result<UiState, String> {
    let allowed = [PANEL_CLIPBOARD, PANEL_TRANSLATION, PANEL_CATEGORY, PANEL_OVERFLOW];
    if !allowed.contains(&panel.as_str()) {
        return Err(format!("未知弹层：{panel}"));
    }
    if state::valid_island_page(&panel) {
        return select_island_page_sync(&app, panel, Some(true));
    }
    log_info!("toggle_panel {panel}");
    let state = app.state::<AppState>();
    // 点图标条上同一个按钮想收起时：焦点先离开弹层已触发自动收起，
    // 这次点击不该再把弹层重新打开。
    if state.windows.take_auto_closed(&panel) {
        log_info!("[焦点] 点击紧跟在自动收起之后，按收起处理");
        broadcast_ui(&app);
        return Ok(state.ui.snapshot());
    }

    let next = state.ui.update(|ui| {
        ui.panel = if ui.panel.as_deref() == Some(panel.as_str()) {
            None
        } else {
            Some(panel.clone())
        };
    });

    if next.panel.is_some() {
        state.ui.update(|ui| ui.island_expanded = true);
        cursor_dodge::force_reset(&app);
        show_window(&app, windows::BAR);
    }
    close_pop_window(&app, &state.windows);
    if next.panel.is_some() {
        state.windows.mark_pop_shown();
    }
    broadcast_ui(&app);
    Ok(next)
}

#[tauri::command]
fn close_panel(app: AppHandle) -> Result<UiState, String> {
    let next = update_ui_preferences(&app, |ui| {
        if matches!(ui.panel.as_deref(), Some(PANEL_TRANSLATION | PANEL_CLIPBOARD)) {
            ui.island_page = state::PANEL_APPLICATIONS.into();
        }
        ui.panel = None;
    })?;
    let state = app.state::<AppState>();
    close_pop_window(&app, &state.windows);
    broadcast_ui(&app);
    Ok(next)
}

async fn open_settings_inner(app: AppHandle, section: Option<String>) -> Result<UiState, String> {
    let state = app.state::<AppState>();
    let _gate = state.settings_window_gate.lock().await;
    state.windows.cancel_idle_recycle(windows::SETTINGS);
    let existing_hidden = app
        .get_webview_window(windows::SETTINGS)
        .is_some_and(|w| !w.is_visible().unwrap_or(false));
    let handle_for_ensure = app.clone();
    tauri::async_runtime::spawn_blocking(move || windows::ensure_settings(&handle_for_ensure))
        .await
        .map_err(|_| "创建设置窗口任务中断".to_string())??;
    let next = state.ui.update(|ui| {
        ui.panel = None;
        ui.settings_open = true;
        let next_request = ui.settings_request.as_ref().map_or(1, |(id, _)| id + 1);
        ui.settings_request = Some((next_request, section.unwrap_or_else(|| "general".into())));
        ui.island_expanded = false;
    });
    close_pop_window(&app, &state.windows);
    show_window(&app, windows::SETTINGS);
    cursor_dodge::force_reset(&app);
    orca_accounts::notify_orca_accounts_watch(&app);
    broadcast_ui(&app);
    schedule_bar_collapsed_low_memory(&app, windows::BAR_COLLAPSED_LOW_MEM_DELAY_MS);
    if existing_hidden {
        flush_dirty_events_for_window(&app, windows::SETTINGS);
    }
    Ok(next)
}

fn spawn_open_settings(app: AppHandle, section: Option<String>) {
    tauri::async_runtime::spawn(async move {
        if let Err(error) = open_settings_inner(app, section).await {
            crate::log_warn!("打开设置失败：{error}");
        }
    });
}

#[tauri::command]
async fn open_settings(app: AppHandle, section: Option<String>) -> Result<UiState, String> {
    open_settings_inner(app, section).await
}

#[tauri::command]
fn close_settings(app: AppHandle) -> UiState {
    let state = app.state::<AppState>();
    let next = state.ui.update(|ui| ui.settings_open = false);
    hide_window(&app, windows::SETTINGS);
    orca_accounts::notify_orca_accounts_watch(&app);
    broadcast_ui(&app);
    next
}

/// 界面量出真实尺寸后回调，让图标条窗口始终等于图标条本身。
#[tauri::command]
fn set_bar_size(app: AppHandle, width: f64, height: f64, regions: Option<Vec<windows::BarRegion>>) -> Result<(), String> {
    // 方案 A 水平避让需要为宽遥测胶囊在透明舞台内预留左右滑行通道，HRGN 仍严格仅裁出实际胶囊轮廓。
    if !width.is_finite() || !height.is_finite() || !(140.0..=2560.0).contains(&width) || !(14.0..=1200.0).contains(&height) {
        return Err("灵动岛尺寸无效".into());
    }
    let regions = regions.unwrap_or_default();
    // 贴顶一体刘海与贴顶分层模式最多允许上报 6 个合并区域（含顶肩带、顶栏体、贴屏侧直角带、指针桥接与悬浮卡片）。
    if regions.len() > 6 || regions.iter().any(|r| {
        ![r.x, r.y, r.width, r.height, r.radius].iter().all(|n| n.is_finite()) ||
        r.x < 0.0 || r.y < 0.0 || r.width <= 0.0 || r.height <= 0.0 ||
        r.x + r.width > width + 1.0 || r.y + r.height > height + 1.0 ||
        r.radius < 0.0 || r.radius > r.width.min(r.height) / 2.0
    }) { return Err("灵动岛可见区域无效".into()); }
    let state = app.state::<AppState>();
    let prev_size = state.windows.bar_size();
    state.windows.set_bar_size(width, height);
    state.windows.set_bar_regions(regions);
    windows::place_bar(&app, &state.windows);
    // 舞台几何变更可能只更新 HRGN 可见轮廓而不移动 BAR 外框（不触发 Moved）：
    // 这里必须主动同步重定位已打开的 POP 弹层。
    windows::relocate_overlays_after_bar_size_change(
        state.ui.snapshot().panel.is_some(),
        || windows::place_pop(&app, &state.windows),
    );
    // 舞台尺寸实际变更（如开关 avoidFullscreen 扩容/缩容）后立即唤醒方案 A 避让线程，消除几何同步空窗。
    if prev_size != state.windows.bar_size() {
        cursor_dodge::notify(&app);
    }
    Ok(())
}

/// 弹层量出真实高度后回调，位置随之重算。
#[tauri::command]
fn set_pop_size(app: AppHandle, width: f64, height: f64) {
    let state = app.state::<AppState>();
    state.windows.set_pop_size(width, height);
    if let Some(window) = app.get_webview_window(windows::POP) {
        let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(width, height)));
    }
    windows::place_pop(&app, &state.windows);
}

#[tauri::command]
fn start_bar_drag(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    let state = app.state::<AppState>();
    let is_bar = window.label() == windows::BAR;
    if is_bar { cursor_dodge::force_reset(&app); }
    let was_free = if is_bar { state.windows.set_bar_free_position(true) } else { false };
    if let Err(error) = window.start_dragging() {
        if is_bar { state.windows.set_bar_free_position(was_free); }
        return Err(error.to_string());
    }
    Ok(())
}

/// 切换图标条分类。分类是跨窗口状态：弹层窗口也要跟着变。
#[tauri::command]
async fn set_category(app: AppHandle, category_id: String) -> Result<UiState, String> {
    let seq = CATEGORY_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let state = app.state::<AppState>();
    let _order = state.ui_persist_gate.lock().await;
    if seq < CATEGORY_SEQ.load(Ordering::SeqCst) {
        return Ok(state.ui.snapshot());
    }
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = handle.state::<AppState>();
        let next = update_ui_preferences(&handle, |ui| {
            let known = state.apps.lock().unwrap_or_else(|e| e.into_inner()).categories.iter().any(|c| c.id == category_id);
            if known || category_id == CATEGORY_ALL {
                ui.active_category_id = category_id.clone();
            }
        })?;
        broadcast_ui(&handle);
        Ok(next)
    })
    .await
    .map_err(|_| "切换分类中断".to_string())?
}

/// 自检：直接按标签显示窗口并回报真实可见状态，用于无人工介入地验证窗口链路。
#[tauri::command]
fn selftest_windows(app: AppHandle) -> Vec<String> {
    let mut report = Vec::new();
    for label in [windows::BAR, windows::POP, windows::SETTINGS] {
        let Some(window) = app.get_webview_window(label) else {
            report.push(format!("{label}: 未创建"));
            continue;
        };
        let visible = window.is_visible().map(|v| v.to_string()).unwrap_or_else(|e| e.to_string());
        let size = window
            .outer_size()
            .map(|s| format!("{}x{}", s.width, s.height))
            .unwrap_or_else(|e| e.to_string());
        let pos = window
            .outer_position()
            .map(|p| format!("{},{}", p.x, p.y))
            .unwrap_or_else(|e| e.to_string());
        report.push(format!("{label}: visible={visible} size={size} pos={pos}"));
    }
    report
}

/// 切换主题。system 交给前端按系统偏好解析，Rust 只记录用户选择。
#[tauri::command]
async fn set_theme(app: AppHandle, theme: String) -> Result<UiState, String> {
    if !valid_theme(&theme) {
        return Err(format!("未知主题：{theme}"));
    }
    let seq = THEME_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let state = app.state::<AppState>();
    let _order = state.ui_persist_gate.lock().await;
    if seq < THEME_SEQ.load(Ordering::SeqCst) {
        return Ok(state.ui.snapshot());
    }
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let next = update_ui_preferences(&handle, |ui| ui.theme = theme)?;
        windows::sync_all_native_window_themes(&handle, &next.theme);
        broadcast_ui(&handle);
        Ok(next)
    })
    .await
    .map_err(|_| "主题保存中断".to_string())?
}

/// 切换独立动态效果，即时生效并广播到所有窗口。
#[tauri::command]
async fn set_motion(app: AppHandle, motion: String) -> Result<UiState, String> {
    if !desktop_features::IslandAppearance::valid_motion_mode(&motion) {
        return Err(format!("未知动态效果：{motion}"));
    }
    let seq = MOTION_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let state = app.state::<AppState>();
    let _order = state.ui_persist_gate.lock().await;
    if seq < MOTION_SEQ.load(Ordering::SeqCst) {
        return Ok(state.ui.snapshot());
    }
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let next = update_ui_preferences(&handle, |ui| ui.island_appearance.motion = motion)?;
        broadcast_ui(&handle);
        Ok(next)
    })
    .await
    .map_err(|_| "动态效果保存中断".to_string())?
}

/// 切换灵动岛全局形态（悬浮胶囊 / 贴顶刘海），即时落盘并广播到所有窗口。
#[tauri::command]
async fn set_island_shape(app: AppHandle, shape: String) -> Result<UiState, String> {
    if !state::valid_island_shape(&shape) {
        return Err(format!("未知灵动岛形态：{shape}"));
    }
    let seq = SHAPE_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let state = app.state::<AppState>();
    let _order = state.ui_persist_gate.lock().await;
    if seq < SHAPE_SEQ.load(Ordering::SeqCst) {
        return Ok(state.ui.snapshot());
    }
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let next = update_ui_preferences(&handle, |ui| ui.island_shape = shape)?;
        let app_state = handle.state::<AppState>();
        app_state.windows.set_bar_free_position(false);
        windows::place_bar(&handle, &app_state.windows);
        cursor_dodge::force_reset(&handle);
        broadcast_ui(&handle);
        Ok(next)
    })
    .await
    .map_err(|_| "灵动岛形态保存中断".to_string())?
}

/// 切换灵动岛顶栏导航形态（图标坞 / 双层均分 / 左侧竖轨 / 文字分段），即时落盘并广播到所有窗口。
#[tauri::command]
async fn set_island_nav_layout(app: AppHandle, layout: String) -> Result<UiState, String> {
    if !state::valid_island_nav_layout(&layout) {
        return Err(format!("未知导航形态：{layout}"));
    }
    let seq = NAV_LAYOUT_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let state = app.state::<AppState>();
    let _order = state.ui_persist_gate.lock().await;
    if seq < NAV_LAYOUT_SEQ.load(Ordering::SeqCst) {
        return Ok(state.ui.snapshot());
    }
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let next = update_ui_preferences(&handle, |ui| ui.island_nav_layout = layout)?;
        broadcast_ui(&handle);
        Ok(next)
    })
    .await
    .map_err(|_| "导航形态保存中断".to_string())?
}

/// 切换收起态胶囊常驻显示（开启后普通/最大化窗口下保持完整胶囊可见，真全屏避让仍有效）。
#[tauri::command]
async fn set_keep_capsule_visible(app: AppHandle, keep_visible: bool) -> Result<UiState, String> {
    let seq = KEEP_CAPSULE_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    let state = app.state::<AppState>();
    let _order = state.ui_persist_gate.lock().await;
    if seq < KEEP_CAPSULE_SEQ.load(Ordering::SeqCst) {
        return Ok(state.ui.snapshot());
    }
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let occupancy = desktop_features::current_foreground_occupancy();
        let next = update_ui_preferences(&handle, |ui| {
            ui.island_appearance.keep_capsule_visible = keep_visible;
            if keep_visible
                && !matches!(
                    occupancy,
                    Some(desktop_features::ScreenOccupancy::ExclusiveFullscreen)
                )
            {
                ui.fullscreen_suppressed = false;
            } else if !keep_visible
                && ui.island_appearance.avoid_fullscreen
                && matches!(
                    occupancy,
                    Some(
                        desktop_features::ScreenOccupancy::Maximized
                            | desktop_features::ScreenOccupancy::ExclusiveFullscreen
                    )
                )
            {
                ui.fullscreen_suppressed = true;
            }
        })?;
        cursor_dodge::force_reset(&handle);
        desktop_features::notify_foreground_watch_prefs_changed();
        orca_accounts::notify_orca_accounts_watch(&handle);
        broadcast_ui(&handle);
        Ok(next)
    })
    .await
    .map_err(|_| "胶囊常驻设置保存中断".to_string())?
}

/// 同步前端当前按需订阅的后台采集维度，未同步前按全量允许回退；按单调序号丢弃乱序旧包。
#[tauri::command]
fn sync_provider_demand(app: AppHandle, state: State<'_, AppState>, mut demand: state::ProviderDemand) {
    demand.synced = true;
    let applied = {
        let mut current = state
            .provider_demand
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        state::apply_demand_if_newer(&mut current, demand)
    };
    if applied {
        connectivity::notify_demand_changed(&app);
        peripherals::notify_peripherals_watch(&app);
        orca_accounts::notify_orca_accounts_watch(&app);
    }
}

/// 设置是否启用 Windows 系统通知监听，落盘并广播至所有窗口。
#[tauri::command(async)]
fn set_enable_system_notifications(app: AppHandle, enabled: bool) -> Result<UiState, String> {
    let next = update_ui_preferences(&app, |ui| {
        ui.enable_system_notifications = enabled;
    })?;
    notifications::notify_watcher(&app);
    broadcast_ui(&app);
    Ok(next)
}

/// 原子增量更新智能体任务完成/提问提醒开关，落盘并广播至所有窗口。
#[tauri::command(async)]
fn set_agent_notify_prefs(
    app: AppHandle,
    completion_notify: Option<bool>,
    question_notify: Option<bool>,
) -> Result<UiState, String> {
    let next = update_ui_preferences(&app, |ui| {
        if let Some(enabled) = completion_notify {
            ui.agent_completion_notify = enabled;
        }
        if let Some(enabled) = question_notify {
            ui.agent_question_notify = enabled;
        }
    })?;
    broadcast_ui(&app);
    Ok(next)
}

/// 更新声音与多事件提示音偏好，规范化后落盘并跨窗广播至所有可见窗口。
#[tauri::command(async)]
fn set_sound_preferences(
    app: AppHandle,
    mut prefs: state::SoundPreferences,
) -> Result<UiState, String> {
    prefs.normalize();
    let next = update_ui_preferences(&app, |ui| {
        ui.sound_preferences = prefs;
    })?;
    broadcast_ui(&app);
    Ok(next)
}

/// 设置灵动岛重点关注的 Orca 账号列表（最多 2 个）与展示开关，落盘并广播到所有窗口。
#[tauri::command(async)]
fn set_orca_tracked_accounts(
    app: AppHandle,
    account_ids: Vec<String>,
    show_orca_accounts: Option<bool>,
) -> Result<UiState, String> {
    let normalized = orca_accounts::normalize_tracked_account_ids(&account_ids);
    let next = update_ui_preferences(&app, |ui| {
        ui.island_appearance.orca_tracked_account_ids = normalized;
        if let Some(show) = show_orca_accounts {
            ui.island_appearance.show_orca_accounts = show;
        }
    })?;
    orca_accounts::notify_orca_accounts_watch(&app);
    broadcast_ui(&app);
    Ok(next)
}

/// 将灵动岛卡片的文案或答复复制到系统剪贴板。
#[tauri::command]
async fn copy_island_text(app: AppHandle, text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || clipboard_service::copy_plain_text(&app, &text))
        .await
        .map_err(|_| "复制文本任务中断".to_string())?
}

// ---------------------------------------------------------------- 应用命令

#[tauri::command]
fn list_applications(state: State<'_, AppState>) -> AppConfig {
    state.apps.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// 真正启动外部目标。
///
/// 返回 `launched=true` 只表示「系统接受了启动请求」，不代表目标窗口已经出现；
/// 目标不存在、系统拒绝时返回 `launched=false` 并把原因原样交给界面。
/// 目标探测与 `ShellExecuteW` 放到阻塞线程池执行，并在该线程上按 STA 初始化 COM（Shell 扩展需要）。
#[tauri::command]
async fn open_application(app: AppHandle, window: WebviewWindow, id: String) -> Result<OpenResult, String> {
    window_guard::ensure_window(&window, window_guard::BAR_POP, "启动应用")?;
    tauri::async_runtime::spawn_blocking(move || {
        let _com = icons::ComGuard::new();
        open_application_blocking(&app, &id)
    })
    .await
    .map_err(|_| "启动应用任务中断".to_string())?
}

fn open_application_blocking(app: &AppHandle, id: &str) -> Result<OpenResult, String> {
    let state = app.state::<AppState>();
    let found = {
        let _gate = state.configuration_gate.lock().map_err(|_| "配置暂时不可用")?;
        let config = state.apps.lock().unwrap_or_else(|e| e.into_inner());
        config.find(id).cloned()
    };

    let Some(item) = found else {
        return Err("找不到这个应用".into());
    };

    if !launcher::exists(&item.target) {
        // 目标已经不在：短暂加锁把「失效」写进配置，释放锁后再广播，避免持锁跨窗口 getter 死锁。
        let updated = {
            let _gate = state.configuration_gate.lock().map_err(|_| "配置暂时不可用")?;
            let mut config = state.apps.lock().unwrap_or_else(|e| e.into_inner());
            state
                .store
                .update(applications::CONFIG_FILE, &mut *config, |next| {
                    if let Some(existing) = next.apps.iter_mut().find(|a| a.id == item.id) {
                        existing.broken = Some(true);
                    }
                })
                .ok()
        };
        if let Some(snapshot) = updated {
            broadcast_apps(&app, &snapshot);
        }
        let reason = format!("目标不存在，无法启动 {}（{}）", item.name, item.target);
        // 直接在灵动岛胶囊内反馈，不再弹出额外独立提示窗。
        let _ = app.emit_to(
            windows::BAR,
            "island-feedback",
            serde_json::json!({
                "kind": "app-error",
                "label": format!("目标不存在：{}", item.name),
                "tooltip": reason,
            }),
        );
        return Ok(OpenResult {
            launched: false,
            reason,
        });
    }

    match launcher::launch(&item.target) {
        Ok(()) => {
            // 启动成功后清掉可能残留的失效标记，释放锁后再广播。
            let updated = {
                let _gate = state.configuration_gate.lock().map_err(|_| "配置暂时不可用")?;
                let mut config = state.apps.lock().unwrap_or_else(|e| e.into_inner());
                if config.apps.iter().any(|a| a.id == item.id && a.broken.is_some()) {
                    state
                        .store
                        .update(applications::CONFIG_FILE, &mut *config, |next| {
                            if let Some(existing) = next.apps.iter_mut().find(|a| a.id == item.id) {
                                existing.broken = None;
                            }
                        })
                        .ok()
                } else {
                    None
                }
            };
            if let Some(snapshot) = updated {
                broadcast_apps(&app, &snapshot);
            }
            let reason = format!("已交给系统启动 {}（{}）", item.name, item.target);
            // 直接在灵动岛胶囊内展示已打开反馈，避免另外弹出独立窗口。
            let _ = app.emit_to(
                windows::BAR,
                "island-feedback",
                serde_json::json!({
                    "kind": "app-launched",
                    "label": format!("已打开 {}", item.name),
                    "tooltip": reason,
                }),
            );
            Ok(OpenResult {
                launched: true,
                reason,
            })
        }
        Err(error) => {
            let reason = format!("启动 {} 失败：{error}", item.name);
            let _ = app.emit_to(
                windows::BAR,
                "island-feedback",
                serde_json::json!({
                    "kind": "app-error",
                    "label": format!("无法打开 {}", item.name),
                    "tooltip": reason,
                }),
            );
            Ok(OpenResult {
                launched: false,
                reason,
            })
        }
    }
}

#[tauri::command(async)]
fn save_application(app: AppHandle, window: WebviewWindow, application: HubApp) -> Result<AppConfig, String> {
    // 应用目标随后会被 open_application 交给 ShellExecuteW 执行，写入入口同样限制在主界面窗口。
    window_guard::ensure_window(&window, window_guard::BAR_POP_SETTINGS, "保存应用启动目标")?;
    let state = app.state::<AppState>();
    let snapshot = {
        let _gate = state.configuration_gate.lock().map_err(|_| "配置暂时不可用")?;
        let mut config = state.apps.lock().unwrap_or_else(|e| e.into_inner());
        let mut incoming = application;
        if incoming.id.trim().is_empty() || incoming.name.trim().is_empty() || incoming.target.trim().is_empty() { return Err("应用名称和目标不能为空".into()); }
        if !config.categories.iter().any(|c| c.id == incoming.category_id) { incoming.category_id = CATEGORY_ALL.into(); }
        // 失效状态由目标是否存在决定，不接受界面瞎传。
        incoming.broken = if launcher::exists(&incoming.target) {
            None
        } else {
            Some(true)
        };
        state.store.update(applications::CONFIG_FILE, &mut *config, |next| match next.apps.iter_mut().find(|a| a.id == incoming.id) {
            Some(existing) => *existing = incoming,
            None => next.apps.push(incoming),
        })?
    };
    broadcast_apps(&app, &snapshot);
    Ok(snapshot)
}

#[tauri::command(async)]
fn save_application_category(app: AppHandle, id: String, name: Option<String>) -> Result<AppConfig, String> {
    if id == "all" || id.trim().is_empty() { return Err("默认分类不能修改".into()); }
    let state = app.state::<AppState>();
    let (next, reset_category) = {
        let _gate = state.configuration_gate.lock().map_err(|_| "配置暂时不可用")?;
        let mut config = state.apps.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = config.clone();
        if let Some(name) = name {
            let name = name.trim();
            if name.is_empty() || name.chars().count() > 40 { return Err("分类名称需为 1–40 个字符".into()); }
            if let Some(category) = next.categories.iter_mut().find(|category| category.id == id) { category.name = name.into(); }
            else { next.categories.push(applications::Category { id, name: name.into() }); }
        } else {
            next.categories.retain(|category| category.id != id);
            for item in &mut next.apps { if item.category_id == id { item.category_id = "all".into(); } }
        }
        let previous = state.ui.snapshot();
        let reset_category = !next.categories.iter().any(|category| category.id == previous.active_category_id);
        if reset_category {
            let mut ui = previous.clone(); ui.active_category_id = CATEGORY_ALL.into();
            let backup = config_format::ConfigurationBackup::capture(&config, &previous);
            state.store.write_configuration(&next, &state::UiPreferences::from_state(&ui), &backup)?;
            state.ui.update(|ui| ui.active_category_id = CATEGORY_ALL.into());
        } else { state.store.write(applications::CONFIG_FILE, &next)?; }
        *config = next.clone();
        (next, reset_category)
    };
    broadcast_apps(&app, &next);
    if reset_category { broadcast_ui(&app); }
    Ok(next)
}

#[tauri::command(async)]
fn remove_application(app: AppHandle, id: String) -> Result<AppConfig, String> {
    let state = app.state::<AppState>();
    let snapshot = {
        let _gate = state.configuration_gate.lock().map_err(|_| "配置暂时不可用")?;
        let mut config = state.apps.lock().unwrap_or_else(|e| e.into_inner());
        state.store.update(applications::CONFIG_FILE, &mut *config, |next| next.apps.retain(|a| a.id != id))?
    };
    broadcast_apps(&app, &snapshot);
    Ok(snapshot)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoveBrokenResult {
    removed: usize,
    config: AppConfig,
}

/// 主动巡检所有已收录应用的目标路径/系统应用有效性，同步更新 broken 状态并广播。
#[tauri::command]
async fn audit_applications(app: AppHandle) -> Result<AppConfig, String> {
    tauri::async_runtime::spawn_blocking(move || audit_applications_sync(&app))
        .await
        .map_err(|_| "应用健康巡检中断".to_string())?
}

fn audit_applications_sync(app: &AppHandle) -> Result<AppConfig, String> {
    let state = app.state::<AppState>();
    let targets: Vec<(String, String)> = {
        let config = state.apps.lock().unwrap_or_else(|e| e.into_inner());
        config
            .apps
            .iter()
            .map(|a| (a.id.clone(), a.target.clone()))
            .collect()
    };
    let mut probed = std::collections::HashMap::with_capacity(targets.len());
    for (id, target) in targets {
        let ok = launcher::exists(&target);
        probed.insert(id, (target, ok));
    }
    let (snapshot, changed) = {
        let _gate = state.configuration_gate.lock().map_err(|_| "配置暂时不可用")?;
        let mut config = state.apps.lock().unwrap_or_else(|e| e.into_inner());
        let mut preview = config.apps.clone();
        // 回锁写回前严格核验 (app.id, app.target) 与探测快照一致，防止中途改路径被旧探测结果覆写。
        let diff = app_discovery::reconcile_broken_apps_guarded(&mut preview, &probed);
        if diff == 0 {
            (config.clone(), 0)
        } else {
            let saved = state.store.update(applications::CONFIG_FILE, &mut *config, |next| {
                app_discovery::reconcile_broken_apps_guarded(&mut next.apps, &probed);
            })?;
            (saved, diff)
        }
    };
    if changed > 0 {
        broadcast_apps(app, &snapshot);
    }
    Ok(snapshot)
}

/// 一键清理所有标记为失效（broken == Some(true)）的应用条目。
#[tauri::command(async)]
fn remove_broken_applications(app: AppHandle) -> Result<RemoveBrokenResult, String> {
    let state = app.state::<AppState>();
    let (snapshot, removed) = {
        let _gate = state.configuration_gate.lock().map_err(|_| "配置暂时不可用")?;
        let mut config = state.apps.lock().unwrap_or_else(|e| e.into_inner());
        let broken_count = config.apps.iter().filter(|a| a.broken == Some(true)).count();
        if broken_count == 0 {
            (config.clone(), 0)
        } else {
            let saved = state.store.update(applications::CONFIG_FILE, &mut *config, |next| {
                next.apps.retain(|a| a.broken != Some(true));
            })?;
            (saved, broken_count)
        }
    };
    if removed > 0 {
        broadcast_apps(&app, &snapshot);
    }
    Ok(RemoveBrokenResult {
        removed,
        config: snapshot,
    })
}

/// 安全使用系统默认浏览器打开外部 http/https 网址（供剪贴板链接等复用）。
#[tauri::command(async)]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://"))
        || trimmed.len() > 4096
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("仅支持打开合法的 http/https 网址".into());
    }
    launcher::launch(trimmed)
}

#[tauri::command(async)]
fn reorder_applications(app: AppHandle, ids: Vec<String>) -> Result<AppConfig, String> {
    let state = app.state::<AppState>();
    let snapshot = {
        let _gate = state.configuration_gate.lock().map_err(|_| "配置暂时不可用")?;
        let mut config = state.apps.lock().unwrap_or_else(|e| e.into_inner());
        let mut unique = std::collections::HashSet::new();
        if ids.iter().any(|id| !unique.insert(id) || !config.apps.iter().any(|a| &a.id == id)) { return Err("排序包含重复或已失效的应用，请刷新后重试".into()); }
        let mut ordered = Vec::with_capacity(config.apps.len());
        for id in &ids {
            if let Some(found) = config.apps.iter().find(|a| &a.id == id) {
                ordered.push(found.clone());
            }
        }
        for app in config.apps.iter() {
            if !ids.contains(&app.id) {
                ordered.push(app.clone());
            }
        }
        state.store.update(applications::CONFIG_FILE, &mut *config, |next| next.apps = ordered)?
    };
    broadcast_apps(&app, &snapshot);
    Ok(snapshot)
}

/// 文件 / 文件夹选择框。走插件的主线程调度，命令本身是异步的，不卡界面。
#[tauri::command]
async fn pick_application_target(
    app: AppHandle,
    kind: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    let want_folder = kind.as_deref() == Some("folder");
    // 先把 builder 取出来（只借用一次 app），再整体移进阻塞任务。
    let builder = app.dialog().file();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let picked = if want_folder {
            builder.blocking_pick_folder()
        } else {
            builder.blocking_pick_file()
        };
        picked.and_then(|file| file.into_path().ok())
    })
    .await
    .map_err(|e| format!("打开选择框失败：{e}"))?;

    Ok(picked.map(|path| path.to_string_lossy().into_owned()))
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportResult {
    added: usize,
    skipped: usize,
    total: usize,
    config: AppConfig,
}

/// 导入当前用户桌面与公共桌面的快捷方式。
///
/// 只读这两个目录，不做全盘扫描；同一个目标已经存在就跳过，不重复添加。
#[tauri::command]
async fn import_desktop_shortcuts(
    app: AppHandle,
    category_id: Option<String>,
) -> Result<ImportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        import_application_targets(&app, category_id, applications::desktop_shortcuts())
    })
    .await
    .map_err(|_| "桌面快捷方式导入中断".to_string())?
}

#[tauri::command]
async fn list_system_apps() -> Result<Vec<system_apps::SystemApp>, String> {
    tauri::async_runtime::spawn_blocking(system_apps::list).await.map_err(|_| "系统应用检测中断")?
}

#[tauri::command]
async fn import_system_apps(app: AppHandle, category_id: String, targets: Vec<String>) -> Result<ImportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut selected: std::collections::HashSet<_> = targets.into_iter().collect();
        let found: Vec<_> = system_apps::list()?.into_iter().filter(|a| selected.remove(&a.target))
            .map(|a| (a.target, a.name)).collect();
        if !selected.is_empty() {
            return Err("系统应用列表已变化，请重新打开列表后选择".into());
        }
        import_application_targets(&app, Some(category_id), found)
    }).await.map_err(|_| "系统应用导入中断")?
}

fn import_application_targets(app: &AppHandle, category_id: Option<String>, found: Vec<(String, String)>) -> Result<ImportResult, String> {
    let state = app.state::<AppState>();
    let total = found.len();
    let fallback_category = category_id.unwrap_or_else(|| "c-common".into());

    let (snapshot, added) = {
        let _gate = state.configuration_gate.lock().map_err(|_| "配置暂时不可用")?;
        let mut config = state.apps.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = config.clone();
        let fallback_category = if next.categories.iter().any(|c| c.id == fallback_category) { fallback_category } else { CATEGORY_ALL.into() };
        let mut added = 0usize;
        for (target, name) in &found {
            if next.find_by_target(target).is_some() {
                continue;
            }
            let app_entry = applications::app_from_target(target, &fallback_category, Some(name));
            next.apps.push(app_entry);
            added += 1;
        }
        if added > 0 { state.store.write(applications::CONFIG_FILE, &next)?; *config = next.clone(); }
        (next, added)
    };

    if added > 0 {
        broadcast_apps(app, &snapshot);
    }
    log_info!("导入应用：发现 {total}，新增 {added}");
    Ok(ImportResult {
        added,
        skipped: total.saturating_sub(added),
        total,
        config: snapshot,
    })
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct IconPayload {
    target: String,
    data_uri: Option<String>,
    error: Option<String>,
}

/// 批量读取图标（EXE / LNK / 目录）。读不到就返回错误说明，界面回退到首字母色块。
#[tauri::command]
async fn read_app_icons(app: AppHandle, targets: Vec<String>) -> Result<Vec<IconPayload>, String> {
    let root = {
        let state = app.state::<AppState>();
        state.store.root().to_path_buf()
    };
    let size = icons::ICON_SIZE;
    tauri::async_runtime::spawn_blocking(move || {
        targets
            .into_iter()
            .map(|target| match icons::icon_data_uri(&root, &target, size) {
                Ok(uri) => IconPayload {
                    target,
                    data_uri: Some(uri),
                    error: None,
                },
                Err(error) => IconPayload {
                    target,
                    data_uri: None,
                    error: Some(error),
                },
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|e| format!("读取图标任务失败：{e}"))
}

/// 在资源管理器中定位目标，方便用户确认路径是否还有效。
#[tauri::command(async)]
fn reveal_application_target(target: String) -> Result<(), String> {
    launcher::reveal(&target)
}

/// 目标类型（界面据此显示「文件夹 / 网址 / 快捷方式」等提示）。
#[tauri::command(async)]
fn describe_target(target: String) -> serde_json::Value {
    serde_json::json!({
        "kind": launcher::kind_of(&target).as_str(),
        "exists": launcher::exists(&target),
        "suggestedName": launcher::suggested_name(&target)
    })
}


// ---------------------------------------------------------------- 剪贴板命令

#[tauri::command]
fn list_clipboard_entries(state: State<'_, AppState>) -> Vec<clipboard::ClipboardEntry> {
    state
        .clipboard
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entries
        .clone()
}

#[tauri::command(async)]
fn set_clipboard_paused(app: AppHandle, paused: bool) -> Result<UiState, String> {
    let state = app.state::<AppState>();
    {
        let mut index = state.clipboard.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = index.clone();
        next.paused = paused;
        clipboard_service::commit_index(&state, &mut index, next)?;
    }
    let next = state.ui.update(|ui| ui.paused = paused);
    broadcast_ui(&app);
    clipboard_service::changed(&app);
    Ok(next)
}

// ---------------------------------------------------------------- 翻译命令

#[tauri::command]
fn get_translation_settings(state: State<'_, AppState>) -> TranslationSettings {
    translation::with_secret(state
        .translation
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone())
}

#[tauri::command(async)]
fn save_translation_settings(
    app: AppHandle,
    mut settings: TranslationSettings,
) -> Result<TranslationSettings, String> {
    translation::validate(&settings)?;
    settings.has_secret = false;
    settings.base_url = settings.base_url.trim().trim_end_matches('/').to_string();
    settings.model = settings.model.trim().to_string();
    let state = app.state::<AppState>();
    let mut current = state.translation.lock().unwrap_or_else(|e| e.into_inner());
    state.store.write(translation::SETTINGS_FILE, &settings)?;
    *current = settings;
    let result = translation::with_secret(current.clone());
    drop(current);
    translation::settings_changed(&app);
    Ok(result)
}

// ---------------------------------------------------------------- 托盘

/// 阶段 2 自检：只读图标，不启动任何外部程序、不动鼠标键盘。
///
/// 走的是界面按钮背后的同一条命令路径（`icons::icon_data_uri`），
/// 所以日志里的成功/失败就是界面上会看到的结果。
fn selftest_icons(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let root = state.store.root().to_path_buf();
    let targets: Vec<(String, String)> = {
        let config = state.apps.lock().unwrap_or_else(|e| e.into_inner());
        config
            .apps
            .iter()
            .filter(|item| !item.hidden)
            .map(|item| (item.name.clone(), item.target.clone()))
            .collect()
    };

    let mut ok = 0usize;
    for (name, target) in &targets {
        match icons::icon_data_uri(&root, target, icons::ICON_SIZE) {
            Ok(uri) => {
                ok += 1;
                log_info!("[自检] 图标成功 {name}，data URI {} 字节", uri.len());
            }
            Err(error) => log_info!("[自检] 图标失败 {name}：{error}"),
        }
    }
    log_info!("[自检] 图标检查完成：共 {} 个，成功 {ok} 个", targets.len());
}

/// 阶段 2 自检：只启动 `DESKTOPHUB_LITE_SELFTEST_LAUNCH` 指定的一个目标。
///
/// 默认不启用。要真的验证启动链路时必须显式给出一个目标，
/// 不会遍历配置批量启动（配置里可能有用户不想被打开的条目）。
fn selftest_launch(app: &AppHandle) {
    let Ok(target) = std::env::var("DESKTOPHUB_LITE_SELFTEST_LAUNCH") else {
        return;
    };
    if target.trim().is_empty() {
        return;
    }
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let config = state.apps.lock().unwrap_or_else(|e| e.into_inner()).clone();
    // 只接受配置里已经存在的目标，避免自检变成任意命令执行入口。
    let Some(item) = config
        .apps
        .iter()
        .find(|entry| applications::normalize_target(&entry.target) == applications::normalize_target(&target))
        .cloned()
    else {
        log_warn!("[自检] 启动目标不在应用配置里，已跳过");
        return;
    };
    match launcher::launch(&item.target) {
        Ok(()) => log_info!("[自检] 启动请求已交给系统：{}（{}）", item.name, item.target),
        Err(error) => log_warn!("[自检] 启动失败 {}：{error}", item.name),
    }
}

/// 无人值守自检：不需要任何人操作鼠标，程序自己开弹层、按时间采样窗口状态。
///
/// 目的是把「弹层显示后立刻消失」这类问题变成日志里可读的事实，
/// 而不是靠人去点、去猜。
fn spawn_selftest(app: AppHandle) {
    std::thread::spawn(move || {
        let sleep = |ms: u64| std::thread::sleep(std::time::Duration::from_millis(ms));
        // 每个弹层的停留时长：默认够界面量完尺寸回报即可，
        // 需要外部截图时用 DESKTOPHUB_LITE_SELFTEST_HOLD 调大，方便对准时机。
        let hold: u64 = std::env::var("DESKTOPHUB_LITE_SELFTEST_HOLD")
            .ok()
            .and_then(|value| value.parse().ok())
            .unwrap_or(1800);

        // 采样一个窗口：可见性、尺寸、位置。尺寸是最容易出错的一项，
        // 窗口比内容大会露出桌面，比内容小会裁掉内容。
        let probe = |app: &AppHandle, label: &str, note: &str| {
            match app.get_webview_window(label) {
                Some(window) => {
                    let visible = window.is_visible().unwrap_or(false);
                    let size = window
                        .outer_size()
                        .map(|s| format!("{}x{}", s.width, s.height))
                        .unwrap_or_else(|_| "?".into());
                    let pos = window
                        .outer_position()
                        .map(|p| format!("{},{}", p.x, p.y))
                        .unwrap_or_else(|_| "?".into());
                    log_info!("[自检] {note} {label} visible={visible} size={size} pos={pos}");
                }
                None => log_info!("[自检] {note} {label} 未创建"),
            }
        };

        sleep(2500);
        log_info!("[自检] 开始");
        probe(&app, windows::BAR, "初始");

        for panel in [PANEL_CLIPBOARD, PANEL_CATEGORY, PANEL_OVERFLOW, PANEL_TRANSLATION] {
            log_info!("[自检] 打开 {panel}");
            if let Err(error) = toggle_panel(app.clone(), panel.to_string()) {
                log_warn!("[自检] 打开 {panel} 失败：{error}");
                continue;
            }
            // 等界面量出内容尺寸并回报；停留久一点，方便外部截图对齐
            sleep(hold);
            probe(&app, windows::POP, panel);
        }

        log_info!("[自检] 收起弹层");
        let _ = close_panel(app.clone());
        sleep(300);

        log_info!("[自检] 打开设置");
        if let Err(error) = tauri::async_runtime::block_on(open_settings_inner(app.clone(), None)) {
            log_warn!("[自检] 打开设置失败：{error}");
        } else {
            // 先等界面量完尺寸再采样：日志出现时窗口仍然可见，
            // 外部截图才能按这条记录的 pos/size 裁剪。
            sleep(700);
            probe(&app, windows::SETTINGS, "设置");
            sleep(hold);
            let _ = close_settings(app.clone());
            sleep(300);
        }

        sleep(300);
        log_info!("[自检] 结束");
    });
}

fn build_tray(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let initial_hidden = app
        .try_state::<AppState>()
        .map(|state| state.ui.snapshot().island_appearance.hide_from_capture)
        .unwrap_or(false);
    let show = MenuItem::with_id(app, "show", "显示图标条", true, None::<&str>)?;
    let hide = MenuItem::with_id(app, "hide", "隐藏图标条", true, None::<&str>)?;
    let toggle_meeting = MenuItem::with_id(
        app,
        "toggle_meeting_mode",
        if initial_hidden {
            "退出会议隐身"
        } else {
            "开启会议隐身"
        },
        true,
        None::<&str>,
    )?;
    if let Ok(mut slot) = tray_meeting_item_slot().lock() {
        *slot = Some(toggle_meeting.clone());
    }
    let settings = MenuItem::with_id(app, "settings", "设置…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &hide, &toggle_meeting, &settings, &quit])?;

    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("DesktopHub Lite")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_window(app, windows::BAR),
            "hide" => hide_window(app, windows::BAR),
            "toggle_meeting_mode" => {
                let handle = app.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let Some(state) = handle.try_state::<AppState>() else {
                        return;
                    };
                    let snap = state.ui.snapshot();
                    let mut appearance = snap.island_appearance.clone();
                    appearance.hide_from_capture = !appearance.hide_from_capture;
                    if let Err(error) = desktop_features::save_island_appearance(
                        handle.clone(),
                        appearance,
                        snap.island_anchor,
                        snap.island_hover_ms,
                        snap.island_leave_ms,
                        snap.island_reduced_motion,
                    ) {
                        log_warn!("托盘切换会议隐身失败：{error}");
                    }
                });
            }
            "settings" => {
                spawn_open_settings(app.clone(), None);
            }
            "quit" => {
                if let Some(runner) = app.try_state::<task_runner::TaskRunner>() {
                    runner.shutdown();
                }
                if let Some(state) = app.try_state::<AppState>() {
                    state.running.store(false, Ordering::Relaxed);
                    for (_, pending) in state.translation_cancel.lock().unwrap_or_else(|e| e.into_inner()).drain() { let _ = pending.sender.send(()); }
                    drop(state.clipboard.lock().unwrap_or_else(|e| e.into_inner()));
                    state.windows.persist_now(&state.store);
                }
                audio::shutdown(app);
                clipboard_service::shutdown();
                desktop_features::shutdown_foreground_watch();
                peripherals::notify_peripherals_watch(app);
                orca_accounts::notify_orca_accounts_watch(app);
                cursor_dodge::shutdown(app);
                app.exit(0);
            }
            _ => {}
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    Ok(())
}

// ---------------------------------------------------------------- 启动

pub fn run() {
    if approvals::run_adapter() { return; }
    logging::install_panic_hook();
    let qa_mode = std::env::var("DESKTOPHUB_LITE_QA").is_ok();
    let mut builder = tauri::Builder::default();
    if !qa_mode {
        // QA 隔离沙箱允许与日常版并行运行，跳过单实例锁以免抢占或唤醒日常版窗口。
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| { show_window(app, windows::BAR); }));
    }
    builder
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            // 登记 UI 主线程 ID，供全部 WebView2 动态建窗入口做防死锁校验。
            windows::register_main_thread_id(std::thread::current().id());
            let handle = app.handle().clone();

            // 解析数据目录：环境变量 > 便携隔离标记 > 跨版本共享目录 > 已有数据的旧便携目录。
            let exe_dir = std::env::current_exe()
                .ok()
                .and_then(|path| path.parent().map(|parent| parent.to_path_buf()));
            let app_local_dir = handle
                .path()
                .app_local_data_dir()
                .unwrap_or_else(|_| std::path::PathBuf::from("."));
            let env_override = std::env::var("DESKTOPHUB_LITE_DATA")
                .ok()
                .map(std::path::PathBuf::from);
            let resolved_root = data_location::resolve_data_root(
                env_override,
                exe_dir.as_deref(),
                &app_local_dir,
            );
            let startup_dir = desktop_features::startup_exe_dir();
            let extra_hint_dirs = data_location::collect_extra_hint_dirs(startup_dir.as_deref());
            let mut auto_migrated_from: Option<String> = None;
            let mut auto_migrated_files: usize = 0;
            let mut auto_migrate_error: Option<String> = None;
            if resolved_root.mode == "shared"
                && !data_location::has_meaningful_data(&resolved_root.path)
            {
                let current_ptr = data_location::load_pointer(&resolved_root.pointer_file);
                match data_location::auto_migrate_empty_shared_dir(
                    &resolved_root.path,
                    exe_dir.as_deref(),
                    &app_local_dir,
                    &resolved_root.default_shared_dir,
                    &current_ptr,
                    &extra_hint_dirs,
                ) {
                    Ok(Some(outcome)) => {
                        data_location::record_recent_dir(
                            &resolved_root.pointer_file,
                            &outcome.source_dir,
                        );
                        auto_migrated_from = Some(outcome.source_dir.to_string_lossy().into_owned());
                        auto_migrated_files = outcome.copied_files;
                    }
                    Ok(None) => {}
                    Err(error) => {
                        auto_migrate_error = Some(error);
                    }
                }
            }
            if resolved_root.should_persist_pointer {
                let mut ptr = data_location::load_pointer(&resolved_root.pointer_file);
                ptr.shared_data_dir = Some(resolved_root.path.to_string_lossy().into_owned());
                let _ = data_location::save_pointer(&resolved_root.pointer_file, &ptr);
            }
            let store = match Store::new(resolved_root.path.clone()) {
                Ok(store) => store,
                Err(error) => {
                    // 数据目录都建不起来时直接失败，而不是退化成内存态假装成功。
                    return Err(format!("无法创建数据目录：{error}").into());
                }
            };
            // 桌面程序没有控制台，诊断信息只能写文件。
            logging::init(store.root().join("desktophub-lite.log"));
            log_info!("启动，数据目录（{}）{}", resolved_root.mode, store.root().display());
            if let Some(ref src_dir) = auto_migrated_from {
                log_info!(
                    "首次启用共享目录，已自动从旧版目录迁移 {} 个文件：{} -> {}",
                    auto_migrated_files,
                    src_dir,
                    store.root().display()
                );
            } else if let Some(ref error) = auto_migrate_error {
                log_warn!("首次启用共享目录尝试自动迁移旧版数据时跳过：{error}");
            }
            if resolved_root.mode != "env" {
                data_location::record_recent_dir(&resolved_root.pointer_file, store.root());
            }
            let window_state: WindowState = store.read(windows::WINDOW_STATE_FILE).unwrap_or_default();
            let config: AppConfig = match store.read(applications::CONFIG_FILE) {
                Some(existing) => existing,
                None => {
                    // 首次运行：把初始配置落盘，用户下次打开能看到这个文件。
                    let seeded = applications::seed();
                    if let Err(error) = store.write(applications::CONFIG_FILE, &seeded) {
                        log_warn!("写入初始应用配置失败：{error}");
                    }
                    seeded
                }
            };
            if config.schema_version != applications::SCHEMA_VERSION {
                return Err("应用配置版本不兼容，原文件已保留".into());
            }
            let clipboard: ClipboardIndex = store
                .read(clipboard::INDEX_FILE)
                .unwrap_or_default();
            if clipboard.schema_version != clipboard::SCHEMA_VERSION { return Err("剪贴板索引版本不兼容，原文件已保留".into()); }
            let mut snippets: snippets::SnippetIndex = store
                .read(snippets::SNIPPETS_FILE)
                .unwrap_or_default();
            if snippets.schema_version != snippets::SCHEMA_VERSION { return Err("常用短语索引版本不兼容，原文件已保留".into()); }
            snippets.ensure_invariants();
            let mut sticky_notes: sticky_notes::StickyNotesStore = store
                .read(sticky_notes::STICKY_NOTES_FILE)
                .unwrap_or_default();
            sticky_notes.ensure_invariants();
            let translation: TranslationSettings = store
                .read(translation::SETTINGS_FILE)
                .unwrap_or_default();
            let mut prefs: state::UiPreferences = store.read(UI_PREFS_FILE).unwrap_or_default();
            if qa_mode {
                // QA 模式下强制关闭会议隐身与自动联网更新，确保 OS 级捕获可见且无外部网络干扰。
                prefs.island_appearance.hide_from_capture = false;
                prefs.island_appearance.auto_check_updates = false;
            }
            let file_shelf = store.read(file_shelf::INDEX_FILE).unwrap_or_default();
            let paused = clipboard.paused;
            let shortcuts = store.read(desktop_support::SHORTCUTS_FILE).unwrap_or_default();

            app.manage(image_preview::Previews::default());
            app.manage(pin_image::PinImageState::default());
            app.manage(quick_look::QuickLookState::default());
            app.manage(sticky_notes::StickyWindowTargets::default());
            app.manage(task_runner::TaskRunner::default());
            app.manage(approvals::Approvals::default());
            app.manage(mail::Mail::load(&store));
            app.manage(expense::ExpenseState::load(&store));
            app.manage(flclash::FlClashState::load(&store));
            app.manage(audio::AudioState::default());
            app.manage(app_discovery::DiscoveryManager::default());
            app.manage(ocr::OcrState::default());
            app.manage(config_transfer::ConfigurationTransfers::default());
            app.manage(data_location::DataLocationState::new(
                resolved_root,
                exe_dir,
                app_local_dir,
                extra_hint_dirs,
                auto_migrated_from,
                auto_migrated_files,
            ));
            app.manage(file_shelf::ShelfHistory::default());
            app.manage(peripherals::PeripheralBatteryState::default());
            app.manage(approvals::orca::OrcaStatusState::default());
            app.manage(orca_accounts::OrcaAccountsState::default());
            app.manage(cursor_dodge::CursorDodgeState::default());
            let data_dir = store.root().to_path_buf();
            app.manage(notifications::NotificationsState::new(data_dir.clone(), qa_mode));
            app.manage(takeover::TakeoverManager::init_on_setup(&handle, data_dir, qa_mode));
            app.manage(approvals::AgentNotificationFeed::default());
            app.manage(connectivity::ConnectivityState::new(qa_mode));
            app.manage(weather::WeatherState::load(&store, qa_mode));
            app.manage(AppState {
                island_reading_explanation: AtomicBool::new(false),
                store,
                apps: Mutex::new(config),
                ui: UiStateHandle::new(UiState {
                    panel: None,
                    settings_open: false,
                    settings_request: None,
                    island_expanded: false,
                    island_anchor: prefs.island_anchor,
                    island_shape: state::normalize_island_shape(&prefs.island_shape),
                    island_nav_layout: state::normalize_island_nav_layout(&prefs.island_nav_layout),
                    island_page: if state::valid_island_page(&prefs.island_page) { prefs.island_page } else { state::PANEL_APPLICATIONS.into() },
                    island_hover_ms: prefs.island_hover_ms.clamp(100, 2000),
                    island_leave_ms: prefs.island_leave_ms.clamp(100, 4000),
                    island_reduced_motion: prefs.island_reduced_motion,
                    wechat_enabled: prefs.wechat_enabled,
                    wechat_status: if prefs.wechat_enabled { "starting" } else { "off" }.into(),
                    wechat_attention: false,
                    wechat_event: 0,
                    island_appearance: prefs.island_appearance.normalized_on_load(),
                    mixer_visibility: prefs.mixer_visibility,
                    island_capture_error: None,
                    translation_pending: 0,
                    fullscreen_suppressed: false,
                    paused,
                    active_category_id: prefs.active_category_id,
                    theme: state::normalize_theme(&prefs.theme),
                    launch_at_login: prefs.launch_at_login,
                    enable_system_notifications: prefs.enable_system_notifications,
                    agent_completion_notify: prefs.agent_completion_notify,
                    agent_question_notify: prefs.agent_question_notify,
                    sound_preferences: prefs.sound_preferences.normalized(),
                }),
                configuration_gate: Mutex::new(()),
                ui_persist_gate: tokio::sync::Mutex::new(()),
                settings_window_gate: tokio::sync::Mutex::new(()),
                translation_window_gate: tokio::sync::Mutex::new(()),
                windows: WindowsHandle::new(window_state),
                clipboard: Mutex::new(clipboard),
                snippets: Mutex::new(snippets),
                sticky_notes: Mutex::new(sticky_notes),
                file_shelf: Mutex::new(file_shelf),
                translation: Mutex::new(translation),
                running: AtomicBool::new(true),
                translation_cancel: Mutex::new(std::collections::HashMap::new()),
                shortcuts: Mutex::new(shortcuts),
                update_status: Mutex::new(None),
                update_check_gate: tokio::sync::Mutex::new(()),
                provider_demand: Mutex::new(state::ProviderDemand::default()),
            });
            app_pack::recover_pending_backup(&handle);
            if !qa_mode {
                desktop_features::heal_startup_on_boot(&handle);
            }

            #[cfg(windows)]
            windows::install_bar_frame_guard(&handle);
            if let Some(bar) = handle.get_webview_window(windows::BAR) {
                windows::cache_window_hwnd(&bar);
                windows::install_bar_process_failed_guard(&bar);
            }
            if !qa_mode {
                if let Err(error) = build_tray(&handle) {
                    crate::log_warn!("创建托盘失败：{error}");
                }
                desktop_support::register(&handle);
                clipboard_service::start(handle.clone());
                wechat::start(handle.clone());
                desktop_features::start_fullscreen_watch(handle.clone());
            }
            // cursor_dodge 仅只读光标位置并控制本实例 bar 窗口悬停/避让状态机，无外部副作用，QA 模式下同样启用以验证真实悬停展开
            cursor_dodge::start(handle.clone());
            telemetry::start(handle.clone());
            peripherals::start(handle.clone());
            if !qa_mode {
                approvals::start(handle.clone());
                orca_accounts::start(handle.clone());
                mail::start(handle.clone());
            }
            audio::start_device_watch(handle.clone());
            if !qa_mode {
                app_discovery::start(handle.clone());
                flclash::start(handle.clone());
            }
            notifications::start_watcher(handle.clone());
            connectivity::start(handle.clone());
            weather::start(handle.clone());
            if !qa_mode {
                let audit_app = handle.clone();
                let _ = std::thread::Builder::new().name("app-health-audit".into()).spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(5));
                    let _ = audit_applications_sync(&audit_app);
                });
            }
            if !qa_mode && app.state::<AppState>().ui.snapshot().island_appearance.auto_check_updates {
                let update_app = handle.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = desktop_features::check_deskhub_updates(update_app.state()).await;
                });
            }

            // 图标条窗口：启动期仅创建并摆放 bar，副窗（pop / settings）按需懒建以节省常驻内存。
            {
                let state = app.state::<AppState>();
                windows::place_bar(&handle, &state.windows);
            }
            // 初始窗口不可见，先确认捕获排除再显示，避免重启时闪出未受保护的内容。
            if capture_privacy::prepare_to_show(&handle) {
                let ui_snap = app.state::<AppState>().ui.snapshot();
                let should_splash = ui_snap.island_appearance.should_play_startup_splash(
                    qa_mode,
                    std::env::var("DESKTOPHUB_LITE_SELFTEST").is_ok(),
                    ui_snap.island_reduced_motion,
                );
                if should_splash {
                    // 改为在 bar 单画布内执行同 WebView 零漂移纳米战甲汇聚动画，不再创建独立全屏 splash WebView
                    let splash_state = app.state::<AppState>();
                    splash_state.windows.set_pending_startup_coalesce(true);
                    let fallback_app = handle.clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(std::time::Duration::from_millis(3000)).await;
                        if let Some(state) = fallback_app.try_state::<AppState>() {
                            state.windows.set_pending_startup_coalesce(false);
                        }
                        if let Some(bar) = fallback_app.get_webview_window(windows::BAR) {
                            let _ = bar.set_ignore_cursor_events(false);
                            if !bar.is_visible().unwrap_or(false) {
                                reveal_bar(&fallback_app);
                            }
                        }
                    });
                } else {
                    reveal_bar(&handle);
                }
            } else {
                spawn_open_settings(handle.clone(), None);
            }
            // WebView2 在首次显示并导航完成后才会异步创建 Chrome_RenderWidgetHostHWND，延迟两次复检补齐 IDropTarget。
            {
                let drop_app = handle.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
                    bar_drop::ensure_bar_drop_targets(&drop_app);
                    tokio::time::sleep(std::time::Duration::from_millis(1400)).await;
                    bar_drop::ensure_bar_drop_targets(&drop_app);
                });
            }
            // 冷启动落稳后，若灵动岛仍处于收起态则切至 WebView2 低内存目标档位以收敛初始常驻内存。
            schedule_bar_collapsed_low_memory(&handle, 1800);

            // 无人值守自检：设置 DESKTOPHUB_LITE_SELFTEST=1 时，
            // 程序自己打开弹层并按时间采样窗口可见性，不需要任何人操作鼠标。
            if std::env::var("DESKTOPHUB_LITE_SELFTEST").is_ok() {
                spawn_selftest(handle.clone());
            }
            // 阶段 2 的图标链路自检：默认关闭，只在设置环境变量时跑一次。
            if std::env::var("DESKTOPHUB_LITE_SELFTEST_ICONS").is_ok() {
                selftest_icons(&handle);
            }
            // 启动链路自检：必须显式给出一个已在配置里的目标，不批量启动。
            selftest_launch(&handle);

            Ok(())
        })
        .on_window_event(|window, event| {
            let app = window.app_handle();
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    if window.label().starts_with("image-preview-")
                        || quick_look::is_quick_look_label(window.label())
                        || pin_image::is_pin_image_label(window.label())
                        || sticky_notes::is_sticky_note_label(window.label())
                    {
                        return;
                    }
                    if window.label() == ocr::CAPTURE_WINDOW {
                        // 拦截系统关闭（如 Alt+F4），先 cloak+hide 再清理并保留窗口复用，避免退出黑闪。
                        api.prevent_close();
                        ocr::dismiss_capture_window(app);
                        return;
                    }
                    // 关闭只隐藏（副窗 240 秒空闲后自动回收销毁），退出走托盘菜单。
                    api.prevent_close();
                    if window.label() == windows::TRANSLATION {
                        close_translation_window(app.clone());
                    } else if window.label() == windows::CLIPBOARD_POPUP {
                        takeover::clipboard_popup::hide_inner(app, false);
                    } else if window.label() == windows::ALT_TAB_SWITCHER {
                        takeover::switcher::cancel_inner(app);
                    } else if window.label() == windows::SETTINGS {
                        let _ = close_settings(app.clone());
                    } else if window.label() == windows::POP {
                        if let Some(state) = app.try_state::<AppState>() {
                            state.ui.update(|ui| ui.panel = None);
                            close_pop_window(app, &state.windows);
                            broadcast_ui(app);
                        } else {
                            let _ = window.hide();
                        }
                    } else if window.label() == windows::BAR {
                        hide_window(app, windows::BAR);
                    } else {
                        let _ = window.hide();
                    }
                }
                WindowEvent::Destroyed => {
                    windows::forget_cached_hwnd(window.label());
                    if window.label() == windows::BAR {
                        log_warn!("[生命周期] 灵动岛主窗口 bar 已销毁");
                    }
                    if let Some(state) = app.try_state::<AppState>() {
                        state.windows.cancel_idle_recycle(window.label());
                        state.windows.clear_hidden_window_dirty(window.label());
                    }
                    capture_privacy::forget_window(window.label());
                    image_preview::forget(app, window.label());
                    pin_image::forget(app, window.label());
                    quick_look::forget(app, window.label());
                    sticky_notes::forget_window(app, window.label());
                    if window.label() == ocr::CAPTURE_WINDOW {
                        ocr::cleanup_capture_on_destroy(app);
                    }
                    if window.label() == windows::ALT_TAB_SWITCHER {
                        takeover::switcher::on_window_destroyed();
                    }
                }
                WindowEvent::Moved(position) => {
                    if window.label() == windows::BAR {
                        // 程序布局也会发 Moved；动画过程中不能把每帧写入数据文件。
                        if let Some(state) = app.try_state::<AppState>() {
                            state.windows.remember(position.x, position.y);
                        }
                        if let Some(state) = app.try_state::<AppState>() {
                            if state.ui.snapshot().panel.is_some() {
                                windows::place_pop(app, &state.windows);
                            }
                        }
                    }
                }
                WindowEvent::Focused(focused) => {
                    #[cfg(windows)]
                    if window.label() == windows::BAR {
                        windows::enforce_bar_frameless(app);
                    }
                    if !*focused && window.label() == windows::CLIPBOARD_POPUP {
                        takeover::clipboard_popup::on_window_blur(app);
                        return;
                    }
                    if !*focused && window.label() == windows::ALT_TAB_SWITCHER {
                        takeover::switcher::on_window_blur(app);
                        return;
                    }
                    if !*focused && window.label() == windows::BAR {
                        if let Some(state) = app.try_state::<AppState>() {
                            let is_expanded = state.ui.snapshot().island_expanded;
                            let in_selftest = std::env::var("DESKTOPHUB_LITE_SELFTEST").is_ok()
                                || std::env::var("DESKTOPHUB_LITE_QA").is_ok();
                            if is_expanded
                                && !in_selftest
                                && !state.windows.bar_recently_expanded()
                                && !state.windows.is_bar_file_drag_active()
                            {
                                let _ = app.emit_to(windows::BAR, ISLAND_WINDOW_BLUR_EVENT, ());
                            }
                        }
                    }
                    // 岛内交互由 WebView 管理，系统短暂失焦不关闭输入中的界面。
                    // 「点击弹层外面收起弹层」必须由系统焦点事件判断：
                    // 界面自己监听 blur 会把「窗口刚显示还没拿到焦点」也当成点了外面。
                    if !*focused && window.label() == windows::POP {
                        let Some(state) = app.try_state::<AppState>() else {
                            return;
                        };
                        let current_panel = state.ui.snapshot().panel;
                        // 刚显示时系统会给一次焦点再收回，这一小段失焦要忽略；
                        // 无人值守自检时没有前台应用，系统会主动收走焦点，也与「用户点了别处」无法区分。
                        let recently_shown = state.windows.pop_recently_shown();
                        let selftest = std::env::var("DESKTOPHUB_LITE_SELFTEST").is_ok()
                            || std::env::var("DESKTOPHUB_LITE_QA").is_ok();
                        let Some(closed) = state.windows.pop_blur_close_target(current_panel.as_deref(), recently_shown, selftest) else {
                            if recently_shown {
                                log_info!("[焦点] 弹层刚显示，忽略本次失焦");
                            } else if selftest {
                                log_info!("[焦点] 自检模式，忽略失焦");
                            } else if current_panel.is_some() {
                                log_info!("[焦点] 弹层失焦来自过期会话，忽略");
                            }
                            return;
                        };
                        log_info!("[焦点] 弹层失焦，收起弹层");
                        state.windows.mark_auto_closed(&closed);
                        state.ui.update(|ui| ui.panel = None);
                        close_pop_window(app, &state.windows);
                        broadcast_ui(app);
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            config_transfer::export_configuration,
            config_transfer::preview_configuration_import,
            config_transfer::cancel_configuration_import,
            config_transfer::apply_configuration_import,
            config_transfer::export_theme_custom_json,
            config_transfer::export_theme_text_file,
            full_backup::full_backup_export_zip,
            full_backup::full_backup_inspect_zip,
            full_backup::full_backup_import_zip,
            theme_assets::theme_asset_save,
            theme_assets::theme_asset_load,
            theme_assets::theme_asset_delete,
            theme_assets::theme_asset_list,
            theme_assets::theme_asset_prune,
            theme_assets::theme_pack_export,
            theme_assets::theme_pack_import,
            data_location::get_data_storage_status,
            data_location::open_current_data_dir,
            data_location::pick_data_dir_for_switch,
            data_location::preview_switch_data_dir,
            data_location::apply_switch_data_dir,
            data_location::pick_old_data_dir_for_import,
            data_location::preview_old_data_import,
            data_location::apply_old_data_import,
            data_location::delete_old_data_dir,
            data_location::delete_data_backup,
            data_location::restart_for_data_change,
            audio::list_audio_sessions,
            audio::get_system_audio_state,
            audio::set_system_volume,
            audio::toggle_system_mute,
            audio::set_default_audio_device,
            audio::set_mixer_item_visible,
            audio::update_audio_session,
            audio::list_audio_profiles,
            audio::save_audio_profile,
            audio::delete_audio_profile,
            audio::apply_audio_profile,
            connectivity::get_connectivity_state,
            connectivity::set_wifi_enabled,
            connectivity::set_bluetooth_enabled,
            connectivity::open_connectivity_settings,
            connectivity::list_wifi_networks,
            connectivity::connect_wifi_network,
            connectivity::disconnect_wifi_network,
            connectivity::list_bluetooth_devices,
            connectivity::connect_bluetooth_device,
            connectivity::disconnect_bluetooth_device,
            file_shelf::list_shelf_files,
            file_shelf::add_shelf_files,
            file_shelf::remove_shelf_files,
            file_shelf::undo_shelf_remove,
            file_preview::preview_shelf_file,
            file_preview::open_shelf_file,
            file_preview::read_shelf_file_text,
            file_preview::read_shelf_file_edit_snapshot,
            file_preview::save_shelf_file_text,
            desktop_files::list_desktop_files,
            desktop_files::preview_desktop_file,
            desktop_files::read_desktop_file_edit_snapshot,
            desktop_files::save_desktop_file_text,
            desktop_files::open_desktop_file,
            desktop_files::open_desktop_html_in_browser,
            desktop_files::reveal_desktop_file,
            desktop_files::drag_desktop_file,
            quick_look::open_quick_look,
            quick_look::open_desktop_quick_look,
            quick_look::quick_look_target,
            quick_look::quick_look_get_initial,
            quick_look::set_quick_look_always_on_top,
            capture_privacy::get_window_capture_privacy,
            capture_privacy::set_window_capture_privacy,
            file_shelf::pick_shelf_files,
            file_shelf::reveal_shelf_file,
            file_shelf::drag_shelf_files,
            bar_drop::ensure_bar_drop_target,
            image_preview::open_image_preview,
            image_preview::image_preview_content,
            image_preview::pin_image_preview,
            pin_image::open_pin_image,
            pin_image::get_pin_image_content,
            pin_image::set_pin_window_bounds,
            pin_image::copy_pin_image,
            current_window_label,
            app_pack::pack_settings,
            app_pack::save_pack_settings,
            app_pack::save_pack_reverse_port,
            app_pack::open_pack_dir,
            app_pack::install_pack_apk,
            adb::adb_status,
            adb::adb_set_device,
            adb::adb_reverse,
            pack_scripts::list_pack_scripts,
            pack_scripts::save_pack_script,
            pack_scripts::delete_pack_script,
            pack_scripts::reset_pack_script_history,
            port_sentinel::list_listening_ports,
            port_sentinel::kill_port_process,
            task_runner::task_state,
            task_runner::task_log,
            task_runner::start_pack_task,
            task_runner::cancel_pack_task,
            approvals::approval_snapshot,
            approvals::answer_approval,
            approvals::feed::get_agent_feed,
            approvals::feed::mark_agent_feed_read,
            approvals::feed::mark_all_agent_feed_read,
            approvals::feed::dismiss_agent_feed_item,
            approvals::feed::clear_agent_feed,
            approvals::focus::focus_agent_window,
            approvals::setup::list_approval_agents,
            approvals::setup::connected_approval_agents,
            approvals::setup::connect_approval_agent,
            approvals::setup::disconnect_approval_agent,
            approvals::orca::focus_orca_window,
            approvals::orca::activate_orca_worktree,
            approvals::orca::orca_status,
            copy_island_text,
            orca_accounts::orca_accounts_snapshot,
            orca_accounts::refresh_orca_accounts,
            orca_accounts::select_orca_account,
            set_orca_tracked_accounts,
            set_enable_system_notifications,
            set_agent_notify_prefs,
            set_sound_preferences,
            sync_provider_demand,
            cursor_dodge::sync_cursor_dodge_context,
            mail::mail_accounts,
            mail::mail_refresh_account,
            mail::mail_gmail_oauth_config_status,
            mail::mail_gmail_oauth_save_client,
            mail::mail_gmail_oauth_clear_client,
            mail::mail_gmail_oauth_bind_start,
            mail::mail_gmail_oauth_bind_cancel,
            mail::open_mail_setup_page,
            mail::bind_mail_account,
            mail::unbind_mail_account,
            mail::mail_notices,
            mail::mail_action,
            app_info,
            ui_state,
            take_pending_startup_coalesce,
            reveal_bar_for_coalesce,
            set_bar_coalesce_passthrough,
            preview_startup_splash,
            set_island_expanded,
            windows::raise_island_topmost,
            set_island_reading_explanation,
            set_island_anchor,
            select_island_page,
            open_translation_window,
            close_translation_window,
            wechat::set_wechat_enabled,
            wechat::clear_wechat_attention,
            wechat::open_existing_wechat,
            desktop_features::save_island_appearance,
            desktop_features::startup_status,
            desktop_features::set_startup_enabled,
            desktop_features::check_deskhub_updates,
            desktop_features::last_deskhub_update,
            desktop_features::open_deskhub_release_page,
            peripherals::peripheral_batteries,
            peripherals::refresh_peripheral_batteries,
            telemetry::get_telemetry_snapshot,
            toggle_panel,
            close_panel,
            open_settings,
            close_settings,
            set_bar_size,
            set_pop_size,
            start_bar_drag,
            set_category,
            set_theme,
            set_motion,
            set_island_shape,
            set_island_nav_layout,
            set_keep_capsule_visible,
            selftest_windows,
            list_applications,
            open_application,
            save_application,
            save_application_category,
            remove_application,
            audit_applications,
            remove_broken_applications,
            open_external_url,
            app_discovery::list_discovered_apps,
            app_discovery::scan_discovered_apps,
            app_discovery::accept_discovered_app,
            app_discovery::dismiss_discovered_app,
            app_discovery::dismiss_all_discovered_apps,
            app_discovery::restore_dismissed_app,
            reorder_applications,
            pick_application_target,
            import_desktop_shortcuts,
            list_system_apps,
            import_system_apps,
            read_app_icons,
            reveal_application_target,
            describe_target,
            list_clipboard_entries,
            set_clipboard_paused,
            clipboard_service::clipboard_status,
            clipboard_service::set_clipboard_capture_images,
            clipboard_service::set_clipboard_history_limit,
            clipboard_service::edit_clipboard_entry,
            clipboard_service::delete_clipboard_entries,
            clipboard_service::copy_clipboard_entry,
            clipboard_service::copy_translation_result,
            clipboard_service::read_clipboard_thumbnail,
            clipboard_service::delete_clipboard_entry,
            clipboard_service::clear_clipboard_entries,
            clipboard_service::create_clipboard_group,
            clipboard_service::remove_clipboard_group,
            clipboard_service::assign_clipboard_group,
            snippets::list_snippets,
            snippets::save_snippet,
            snippets::delete_snippet,
            snippets::reorder_snippets,
            snippets::create_snippet_group,
            snippets::remove_snippet_group,
            snippets::save_clip_as_snippet,
            snippets::copy_snippet,
            snippets::reveal_snippet_password,
            sticky_notes::get_sticky_notes,
            sticky_notes::save_sticky_notes,
            sticky_notes::archive_sticky_category,
            sticky_notes::delete_sticky_archive,
            sticky_notes::open_sticky_note_window,
            sticky_notes::get_sticky_note_window_target,
            sticky_notes::update_sticky_note_window_target,
            get_translation_settings,
            save_translation_settings,
            translation::translate_text,
            translation::explain_clipboard_error,
            translation::save_translation_secret,
            translation::delete_translation_secret,
            translation::cancel_translation,
            translation::get_translation_history,
            translation::save_translation_history_entry,
            translation::delete_translation_history_entry,
            translation::clear_translation_history,
            desktop_support::get_shortcuts,
            desktop_support::save_shortcuts,
            ocr::start_screen_ocr,
            ocr::confirm_capture_ready,
            ocr::get_capture_session,
            ocr::cancel_screen_ocr,
            ocr::run_screen_ocr,
            ocr::ocr_clipboard_image,
            ocr::copy_ocr_text,
            flclash::flclash_get_active_site_context,
            flclash::flclash_get_snapshot,
            flclash::flclash_set_routing_mode,
            flclash::flclash_migrate_target,
            flclash::flclash_get_health,
            flclash::flclash_clear_request_errors,
            flclash::flclash_test_group_delay,
            flclash::flclash_upsert_domain_rule,
            flclash::flclash_delete_domain_rule,
            flclash::flclash_upsert_app_rule,
            flclash::flclash_delete_app_rule,
            flclash::flclash_quick_assign_domain,
            flclash::flclash_quick_assign_app,
            flclash::flclash_refresh_proxy_pool,
            flclash::flclash_test_profile_delay,
            flclash::flclash_update_profile_subscription,
            flclash::flclash_start_cross_sub_speedtest,
            flclash::flclash_cancel_cross_sub_speedtest,
            flclash::flclash_get_cross_sub_speedtest_cache,
            flclash::flclash_set_profile_muted,
            flclash::flclash_get_hub_config,
            flclash::flclash_open_hub_config_dir,
            flclash::flclash_ensure_gmail_proxy_rule,
            flclash::flclash_set_default_outlet,
            flclash::flclash_migrate_outlet,
            flclash::flclash_get_universal_script,
            flclash::flclash_install_universal_script,
            flclash::flclash_reload_all_providers,
            flclash::flclash_preview_script_import,
            flclash::flclash_apply_script_hook,
            flclash::flclash_restore_script_backup,
            flclash::flclash_get_traffic_snapshot,
            flclash::flclash_set_traffic_recording,
            flclash::flclash_reset_traffic_stats,
            flclash::flclash_export_traffic_report,
            notifications::get_notifications,
            notifications::get_dnd_status,
            notifications::open_notification,
            notifications::dismiss_notification,
            notifications::clear_notifications,
            notifications::request_notification_access,
            notifications::open_notification_settings,
            notifications::open_dnd_settings,
            notifications::refresh_notifications,
            takeover::get_takeover_state,
            takeover::set_takeover_config,
            takeover::enable_all_takeover,
            takeover::restore_all_takeover,
            takeover::set_takeover_switcher_active,
            takeover::switcher::set_takeover_switcher_pinned,
            takeover::clipboard_popup::open_clipboard_popup,
            takeover::clipboard_popup::hide_clipboard_popup,
            takeover::clipboard_popup::set_clipboard_popup_pinned,
            takeover::clipboard_popup::paste_clipboard_popup_item,
            takeover::clipboard_popup::copy_clipboard_popup_item,
            takeover::switcher::list_switch_windows,
            takeover::switcher::activate_switch_window,
            takeover::switcher::sync_switch_window_selection,
            takeover::switcher::close_switch_window,
            takeover::switcher::cancel_switch_window,
            weather::get_weather_snapshot,
            weather::refresh_weather,
            weather::search_weather_cities,
            expense::expense_get_snapshot,
            expense::expense_sync_mail,
            expense::expense_classify_ai,
            expense::expense_update_category,
            expense::expense_delete_record,
            expense::expense_add_manual,
            expense::expense_update_manual,
            expense::expense_delete_manual,
            expense::expense_set_monthly_budget,
            expense::expense_scan_subscriptions,
            expense::expense_set_subscription_status,
            expense::expense_export_csv,
            expense::expense_calibrate_fx,
        ])
        .build(tauri::generate_context!())
        .expect("error while building DesktopHub Lite")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { code, .. } = &event {
                log_info!("[生命周期] 收到应用退出请求（code={code:?}）");
            }
            if let tauri::RunEvent::Exit = event {
                log_info!("[生命周期] 应用进入正常退出清理流程");
                takeover::shutdown_and_restore(app);
                if let Some(runner) = app.try_state::<task_runner::TaskRunner>() {
                    runner.shutdown();
                }
                if let Some(fc) = app.try_state::<flclash::FlClashState>() {
                    let _ = fc
                        .speedtest_ctrl
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .cancel_active(None);
                }
                if let Some(state) = app.try_state::<AppState>() {
                    state.running.store(false, Ordering::Relaxed);
                    for (_, pending) in state
                        .translation_cancel
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .drain()
                    {
                        let _ = pending.sender.send(());
                    }
                    drop(state.clipboard.lock().unwrap_or_else(|e| e.into_inner()));
                    state.windows.persist_now(&state.store);
                }
                #[cfg(windows)]
                bar_drop::cleanup_bar_drop_targets();
                audio::shutdown(app);
                clipboard_service::shutdown();
                desktop_features::shutdown_foreground_watch();
                peripherals::notify_peripherals_watch(app);
                orca_accounts::notify_orca_accounts_watch(app);
                approvals::shutdown(app);
                connectivity::shutdown(app);
                cursor_dodge::shutdown(app);
            }
        });
}
