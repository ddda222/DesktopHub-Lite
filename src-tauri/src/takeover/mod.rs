//! Windows 系统接管（Takeover）总控入口。
//!
//! 汇总配置持久化、脱离进程树崩退还原守护、系统通知独占与低级键盘钩子状态机；
//! 对外暴露 5 个 Tauri IPC 命令与标准化前端事件。

pub mod clipboard_popup;
pub mod config;
pub mod guard;
pub mod keys;
pub mod notify_suppress;
pub mod switcher;

use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

pub use config::{TakeoverConfig, TakeoverState, TAKEOVER_BACKUP_FILE, TAKEOVER_CONFIG_FILE};
use keys::TakeoverKeyAction;

pub const TAKEOVER_STATE_EVENT: &str = "takeover-state-changed";
pub const TAKEOVER_HOTKEY_CLIPBOARD_EVENT: &str = "takeover-hotkey-clipboard";
pub const TAKEOVER_OPEN_ISLAND_SECTION_EVENT: &str = "takeover-open-island-section";
pub const TAKEOVER_VOLUME_FEEDBACK_EVENT: &str = "takeover-volume-feedback";
pub const TAKEOVER_NOTIFICATION_RECEIVED_EVENT: &str = "takeover-notification-received";
pub const TAKEOVER_ALTTAB_STEP_EVENT: &str = "takeover-alttab-step";
pub const TAKEOVER_ALTTAB_COMMIT_EVENT: &str = "takeover-alttab-commit";
pub const TAKEOVER_ALTTAB_CANCEL_EVENT: &str = "takeover-alttab-cancel";

/// 供 `panic::set_hook` 无锁读取的当前实例 OS 备份文件路径。
static ACTIVE_BACKUP_PATH: OnceLock<PathBuf> = OnceLock::new();

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct VolumeFeedbackPayload {
    volume: u8,
    muted: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ClipboardHotkeyPayload {
    hwnd: isize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenSectionPayload {
    section: &'static str,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AltTabStepPayload {
    reverse: bool,
}

struct TakeoverRuntime {
    config: TakeoverConfig,
    last_error: Option<String>,
    guard_launched: bool,
    _instance_mutex: Option<guard::InstanceMutexGuard>,
}

pub struct TakeoverManager {
    data_dir: PathBuf,
    backup_path: PathBuf,
    qa_mode: bool,
    inner: Mutex<TakeoverRuntime>,
}

/// 在 `main.rs` 最早阶段拦截守护进程与手动紧急还原 CLI 参数（不启动 Tauri / WebView）。
pub fn try_handle_cli() -> bool {
    let args: Vec<String> = std::env::args().collect();
    let Some(action) = guard::parse_cli_args(&args) else {
        return false;
    };
    match action {
        guard::TakeoverCliAction::GuardDetach { pid, backup } => {
            guard::run_guard_detach(pid, &backup);
        }
        guard::TakeoverCliAction::GuardWatch { pid, backup } => {
            guard::run_guard_watch(pid, &backup);
        }
        guard::TakeoverCliAction::RestoreManual { backup } => {
            let target = backup.unwrap_or_else(default_manual_backup_path);
            let _ = notify_suppress::restore_from_backup_file(&target);
            keys::stop_and_clear_all();
        }
    }
    true
}

fn default_manual_backup_path() -> PathBuf {
    if let Ok(env_dir) = std::env::var("DESKTOPHUB_LITE_DATA") {
        let trimmed = env_dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed).join(TAKEOVER_BACKUP_FILE);
        }
    }
    PathBuf::from(crate::data_location::DEFAULT_WIN_DATA_DIR).join(TAKEOVER_BACKUP_FILE)
}

/// 当前是否处于「系统通知独占」生效态（供 `notifications.rs` 判断是否推轻量事件）。
pub fn is_notifications_exclusive_active() -> bool {
    notify_suppress::is_suppressed()
}

/// 通知中心勿扰判定是否需要屏蔽本程序自身造成的静默。
pub fn should_mask_system_dnd() -> bool {
    notify_suppress::should_mask_system_dnd()
}

/// 供 `panic::set_hook` 调用的无锁急救还原入口。
pub fn panic_restore_emergency() {
    keys::stop_and_clear_all();
    if let Some(backup_path) = ACTIVE_BACKUP_PATH.get() {
        let _ = notify_suppress::restore_from_backup_file(backup_path);
    }
}

/// 供 `RunEvent::Exit` 调用的正常退出清理与 OS 还原入口。
pub fn shutdown_and_restore(app: &AppHandle) {
    keys::stop_and_clear_all();
    switcher::cancel_inner(app);
    clipboard_popup::hide_inner(app, false);
    if let Some(manager) = app.try_state::<TakeoverManager>() {
        if let Err(err) = notify_suppress::restore_from_backup_file(&manager.backup_path) {
            crate::log_warn!("退出时还原系统通知独占失败：{err}");
        }
    } else if let Some(backup_path) = ACTIVE_BACKUP_PATH.get() {
        let _ = notify_suppress::restore_from_backup_file(backup_path);
    }
}

fn spawn_prewarm_windows(app: &AppHandle, delay_ms: u64, clip: bool, sw: bool) {
    if !clip && !sw {
        return;
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if delay_ms > 0 {
            tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
        }
        let still_running = handle
            .try_state::<crate::AppState>()
            .map(|s| s.running.load(std::sync::atomic::Ordering::Relaxed))
            .unwrap_or(false);
        if !still_running {
            return;
        }
        let h_clip = handle.clone();
        if clip {
            let _ = tauri::async_runtime::spawn_blocking(move || {
                let enabled = h_clip
                    .try_state::<TakeoverManager>()
                    .map(|m| m.snapshot().config.win_v_clipboard)
                    .unwrap_or(false);
                if enabled {
                    clipboard_popup::prewarm(&h_clip);
                }
            })
            .await;
        }
        if sw {
            // 若同时预热两枚隐藏副窗，错峰 600ms 避免启动阶段并发拉起两个 WebView2 渲染进程争夺 CPU/IO。
            if clip {
                tokio::time::sleep(std::time::Duration::from_millis(600)).await;
                let still_running_sw = handle
                    .try_state::<crate::AppState>()
                    .map(|s| s.running.load(std::sync::atomic::Ordering::Relaxed))
                    .unwrap_or(false);
                if !still_running_sw {
                    return;
                }
            }
            let h_sw = handle.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                let enabled = h_sw
                    .try_state::<TakeoverManager>()
                    .map(|m| m.snapshot().config.alt_tab_switcher)
                    .unwrap_or(false);
                if enabled {
                    switcher::prewarm(&h_sw);
                }
            })
            .await;
        }
    });
}

fn dispatch_key_action(app: &AppHandle, action: TakeoverKeyAction) {
    match action {
        TakeoverKeyAction::Clipboard => {
            let hwnd = keys::last_foreground_hwnd();
            let payload = ClipboardHotkeyPayload { hwnd };
            crate::windows::emit_to_visible(
                app,
                &[crate::windows::BAR, crate::windows::CLIPBOARD_POPUP],
                TAKEOVER_HOTKEY_CLIPBOARD_EVENT,
                &payload,
            );
            clipboard_popup::handle_hotkey_toggle(app, hwnd);
        }
        TakeoverKeyAction::OpenNotifications => {
            if let Err(err) =
                crate::select_island_page_sync(app, "notifications".into(), Some(true))
            {
                crate::log_warn!("Win+N 打开灵动岛通知页失败：{err}");
            }
            let _ = app.emit_to(
                crate::windows::BAR,
                TAKEOVER_OPEN_ISLAND_SECTION_EVENT,
                OpenSectionPayload {
                    section: "notifications",
                },
            );
        }
        TakeoverKeyAction::OpenAudioMixer => {
            if let Err(err) = crate::select_island_page_sync(app, "audio".into(), Some(true)) {
                crate::log_warn!("Win+Ctrl+V 打开灵动岛调音台失败：{err}");
            }
            let _ = app.emit_to(
                crate::windows::BAR,
                TAKEOVER_OPEN_ISLAND_SECTION_EVENT,
                OpenSectionPayload { section: "audio" },
            );
        }
        TakeoverKeyAction::VolumeUp => match crate::audio::step_master_volume_sync(2) {
            Ok((volume, muted)) => {
                let _ = app.emit_to(
                    crate::windows::BAR,
                    TAKEOVER_VOLUME_FEEDBACK_EVENT,
                    VolumeFeedbackPayload { volume, muted },
                );
            }
            Err(err) => crate::log_warn!("音量键 +2% 调节失败：{err}"),
        },
        TakeoverKeyAction::VolumeDown => match crate::audio::step_master_volume_sync(-2) {
            Ok((volume, muted)) => {
                let _ = app.emit_to(
                    crate::windows::BAR,
                    TAKEOVER_VOLUME_FEEDBACK_EVENT,
                    VolumeFeedbackPayload { volume, muted },
                );
            }
            Err(err) => crate::log_warn!("音量键 -2% 调节失败：{err}"),
        },
        TakeoverKeyAction::VolumeMute => match crate::audio::toggle_master_mute_sync() {
            Ok((volume, muted)) => {
                let _ = app.emit_to(
                    crate::windows::BAR,
                    TAKEOVER_VOLUME_FEEDBACK_EVENT,
                    VolumeFeedbackPayload { volume, muted },
                );
            }
            Err(err) => crate::log_warn!("静音键切换失败：{err}"),
        },
        TakeoverKeyAction::AltTabStep { reverse } => {
            crate::windows::emit_to_visible(
                app,
                &[crate::windows::BAR, crate::windows::ALT_TAB_SWITCHER],
                TAKEOVER_ALTTAB_STEP_EVENT,
                &AltTabStepPayload { reverse },
            );
            switcher::handle_key_action(app, action);
        }
        TakeoverKeyAction::AltTabNav { .. }
        | TakeoverKeyAction::AltTabDigit { .. }
        | TakeoverKeyAction::AltTabCloseSelected
        | TakeoverKeyAction::AltTabStartSearch => {
            switcher::handle_key_action(app, action);
        }
        TakeoverKeyAction::AltTabCommit => {
            crate::windows::emit_to_visible(
                app,
                &[crate::windows::BAR, crate::windows::ALT_TAB_SWITCHER],
                TAKEOVER_ALTTAB_COMMIT_EVENT,
                &(),
            );
            switcher::handle_key_action(app, action);
        }
        TakeoverKeyAction::AltTabCancel => {
            crate::windows::emit_to_visible(
                app,
                &[crate::windows::BAR, crate::windows::ALT_TAB_SWITCHER],
                TAKEOVER_ALTTAB_CANCEL_EVENT,
                &(),
            );
            switcher::handle_key_action(app, action);
        }
    }
}

impl TakeoverManager {
    /// 启动期初始化：恢复崩退残留备份（若用户未开启通知独占）或按配置重新挂载接管能力。
    pub fn init_on_setup(app: &AppHandle, data_dir: PathBuf, qa_mode: bool) -> Self {
        let backup_path = data_dir.join(TAKEOVER_BACKUP_FILE);
        let _ = ACTIVE_BACKUP_PATH.set(backup_path.clone());
        let instance_mutex = if qa_mode {
            None
        } else {
            guard::acquire_instance_mutex(&data_dir)
        };

        let config: TakeoverConfig = app
            .try_state::<crate::AppState>()
            .and_then(|s| s.store.read::<TakeoverConfig>(TAKEOVER_CONFIG_FILE))
            .map(TakeoverConfig::normalized)
            .unwrap_or_default();

        let mut last_error: Option<String> = None;
        let mut guard_launched = false;

        if qa_mode {
            // QA 沙箱严禁改写宿主机 OS 通知或抢占全局键盘钩子。
            return Self {
                data_dir,
                backup_path,
                qa_mode,
                inner: Mutex::new(TakeoverRuntime {
                    config,
                    last_error: None,
                    guard_launched: false,
                    _instance_mutex: instance_mutex,
                }),
            };
        }

        if config.notifications_exclusive {
            match notify_suppress::enable_suppression(&data_dir, &backup_path) {
                Ok(_) => {
                    if let Err(err) = guard::spawn_detached_guard(&backup_path) {
                        crate::log_warn!("启动接管守护进程失败：{err}");
                        last_error = Some(err);
                    } else {
                        guard_launched = true;
                    }
                }
                Err(err) => {
                    crate::log_warn!("启动恢复系统通知独占失败：{err}");
                    last_error = Some(err);
                }
            }
        } else if backup_path.exists() {
            // 若上次非正常退出残留备份，启动时自动无损还原。
            if let Err(err) = notify_suppress::restore_from_backup_file(&backup_path) {
                crate::log_warn!("启动清理残留接管备份失败：{err}");
                last_error = Some(err);
            }
        }

        if config.needs_keyboard_hook() {
            let handle = app.clone();
            if let Err(err) = keys::sync_hook_runtime(&config, move |action| {
                dispatch_key_action(&handle, action);
            }) {
                crate::log_warn!("启动挂载低级键盘钩子失败：{err}");
                last_error = Some(err);
            }
        }

        // 已开启对应接管开关时在后台延迟预热隐藏副窗，保障首次按键 0ms 瞬开；关闭则保持休眠零内存占用。
        if config.win_v_clipboard || config.alt_tab_switcher {
            spawn_prewarm_windows(app, 1200, config.win_v_clipboard, config.alt_tab_switcher);
        }

        Self {
            data_dir,
            backup_path,
            qa_mode,
            inner: Mutex::new(TakeoverRuntime {
                config,
                last_error,
                guard_launched,
                _instance_mutex: instance_mutex,
            }),
        }
    }

    pub fn snapshot(&self) -> TakeoverState {
        let rt = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        TakeoverState::build(
            rt.config.clone(),
            keys::is_hook_active(),
            rt.guard_launched,
            notify_suppress::is_suppressed(),
            rt.last_error.clone(),
        )
    }

    fn apply_config_sync(&self, app: &AppHandle, next: TakeoverConfig) -> Result<TakeoverState, String> {
        let next = next.normalized();
        let (prev_notif, prev_clip, prev_sw, prev_style, was_guard_launched) = {
            let rt = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            (
                rt.config.notifications_exclusive,
                rt.config.win_v_clipboard,
                rt.config.alt_tab_switcher,
                rt.config.alt_tab_style.clone(),
                rt.guard_launched,
            )
        };

        let mut errors: Vec<String> = Vec::new();
        let mut guard_launched = was_guard_launched;

        if !self.qa_mode {
            // 1. 系统通知独占与脱离进程树守护联动。
            if next.notifications_exclusive {
                match notify_suppress::enable_suppression(&self.data_dir, &self.backup_path) {
                    Ok(_) => {
                        if !guard_launched {
                            match guard::spawn_detached_guard(&self.backup_path) {
                                Ok(()) => guard_launched = true,
                                Err(err) => errors.push(err),
                            }
                        }
                    }
                    Err(err) => errors.push(err),
                }
            } else if prev_notif || self.backup_path.exists() {
                if let Err(err) = notify_suppress::restore_from_backup_file(&self.backup_path) {
                    errors.push(err);
                } else {
                    guard_launched = false;
                }
            } else {
                guard_launched = false;
            }

            // 2. 低级键盘钩子动态按需启停。
            let handle = app.clone();
            if let Err(err) = keys::sync_hook_runtime(&next, move |action| {
                dispatch_key_action(&handle, action);
            }) {
                errors.push(err);
            }
        }

        // 3. 落盘持久化（通过既有 Store 原子写入，自动尊重测试隔离目录）。
        if let Some(state) = app.try_state::<crate::AppState>() {
            if let Err(err) = state.store.write(TAKEOVER_CONFIG_FILE, &next) {
                errors.push(err);
            }
        }

        let last_error = if errors.is_empty() {
            None
        } else {
            Some(errors.join("；"))
        };

        let snapshot = {
            let mut rt = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            rt.config = next.clone();
            rt.last_error = last_error.clone();
            rt.guard_launched = guard_launched;
            TakeoverState::build(
                rt.config.clone(),
                keys::is_hook_active(),
                rt.guard_launched,
                notify_suppress::is_suppressed(),
                rt.last_error.clone(),
            )
        };

        // 4. 锁外广播状态、按开关动态预热/销毁独立副窗并唤醒通知中心刷新勿扰状态。
        broadcast_takeover_state(app, &snapshot);
        if prev_style != snapshot.config.alt_tab_style {
            switcher::sync_window_style_if_visible(app, &snapshot.config.alt_tab_style);
        }
        if !self.qa_mode {
            let need_prewarm_clip = !prev_clip && next.win_v_clipboard;
            let need_prewarm_sw = !prev_sw && next.alt_tab_switcher;
            if need_prewarm_clip || need_prewarm_sw {
                spawn_prewarm_windows(app, 120, need_prewarm_clip, need_prewarm_sw);
            }
            if prev_clip && !next.win_v_clipboard {
                clipboard_popup::destroy_if_exists(app);
            }
            if prev_sw && !next.alt_tab_switcher {
                switcher::destroy_if_exists(app);
            }
        }
        if prev_notif != next.notifications_exclusive {
            crate::notifications::notify_watcher(app);
        }
        if let Some(err) = last_error {
            return Err(err);
        }
        Ok(snapshot)
    }
}

fn broadcast_takeover_state(app: &AppHandle, snapshot: &TakeoverState) {
    crate::windows::emit_to_visible(
        app,
        &[
            crate::windows::BAR,
            crate::windows::SETTINGS,
            crate::windows::ALT_TAB_SWITCHER,
        ],
        TAKEOVER_STATE_EVENT,
        snapshot,
    );
}

#[tauri::command]
pub fn get_takeover_state(manager: State<'_, TakeoverManager>) -> TakeoverState {
    manager.snapshot()
}

#[tauri::command]
pub async fn set_takeover_config(
    app: AppHandle,
    config: TakeoverConfig,
) -> Result<TakeoverState, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let manager = handle.state::<TakeoverManager>();
        manager.apply_config_sync(&handle, config)
    })
    .await
    .map_err(|_| "更新系统接管配置中断".to_string())?
}

#[tauri::command]
pub async fn enable_all_takeover(app: AppHandle) -> Result<TakeoverState, String> {
    let style = app
        .try_state::<TakeoverManager>()
        .map(|m| m.snapshot().config.alt_tab_style)
        .unwrap_or_else(config::default_alt_tab_style);
    set_takeover_config(app, TakeoverConfig::all_on_with_style(&style)).await
}

#[tauri::command]
pub async fn restore_all_takeover(app: AppHandle) -> Result<TakeoverState, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let manager = handle.state::<TakeoverManager>();
        let style = manager.snapshot().config.alt_tab_style;
        manager.apply_config_sync(&handle, TakeoverConfig::all_off_with_style(&style))
    })
    .await
    .map_err(|_| "还原 Windows 系统设置中断".to_string())?
}

#[tauri::command]
pub fn set_takeover_switcher_active(active: bool) -> bool {
    keys::set_switcher_active(active)
}
