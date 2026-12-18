//! 仅排除本应用窗口的屏幕捕获，不采集桌面，也不改变 WebGL。
//! 支持全局会议/录屏隐身与按窗口 `label` 独立开关两种粒度：
//! - 全局开启时，所有窗口均强制应用 `WDA_EXCLUDEFROMCAPTURE`；
//! - 全局关闭时，各独立窗口（Quick Look、贴图浮窗、便利贴窗等）按各自单窗开关独立生效，互不冲突。
use crate::{broadcast_ui, windows, AppState};
use serde::Serialize;
use std::collections::HashSet;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};
use tauri::{AppHandle, Manager, WebviewWindow};

/// 单窗会议/录屏隐身状态快照（供前端顶栏按钮与提示语准确呈现）。
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WindowCapturePrivacy {
    /// 当前窗口实际生效的隐身状态（全局隐身开启或单窗隐身开启时均为 `true`）。
    pub effective_hidden: bool,
    /// 当前窗口自身的单窗隐身开关状态。
    pub window_hidden: bool,
    /// 全局会议/录屏隐身是否开启（开启时强制覆盖全部窗口）。
    pub global_hidden: bool,
}

/// 会议隐身全局同步状态（受 `PRIVACY_STATE` 互斥锁保护）。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct CapturePrivacyState {
    /// 期望隐身状态（`None` 表示尚未初始化，回退读取 `state.ui`）。
    desired_enabled: Option<bool>,
    /// 所有既有窗口均已成功应用 `WDA_EXCLUDEFROMCAPTURE` 的权威标记。
    all_protected: bool,
}

static PRIVACY_STATE: Mutex<CapturePrivacyState> = Mutex::new(CapturePrivacyState {
    desired_enabled: None,
    all_protected: false,
});

/// 已开启单窗会议/录屏隐身的窗口 `label` 集合（窗口生命周期内生效，销毁时自动清理）。
static WINDOW_HIDDEN_LABELS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn window_hidden_set() -> &'static Mutex<HashSet<String>> {
    WINDOW_HIDDEN_LABELS.get_or_init(|| Mutex::new(HashSet::new()))
}

/// 纯函数：合并全局隐身与单窗隐身状态，计算最终生效值。
pub fn resolve_effective_window_hidden(global_hidden: bool, window_hidden: bool) -> bool {
    global_hidden || window_hidden
}

/// 判断指定窗口是否开启了单窗会议/录屏隐身。
pub fn is_window_hidden(label: &str) -> bool {
    window_hidden_set()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains(label)
}

/// 窗口销毁时清理单窗隐身记录，防止窗口 label 复用时残留旧状态。
pub fn forget_window(label: &str) {
    window_hidden_set()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(label);
}

/// 权威隐身只读镜像：仅当全部既有窗口均受保护时为 `true`，关闭瞬间先置 `false` 再恢复 `WDA_NONE`。
static ALL_PROTECTED: AtomicBool = AtomicBool::new(false);

/// 查询当前是否已确认全窗口受 `WDA_EXCLUDEFROMCAPTURE` 保护。
#[allow(dead_code)]
pub fn is_all_protected() -> bool {
    ALL_PROTECTED.load(Ordering::SeqCst)
}

fn read_ui_hidden(app: &AppHandle) -> bool {
    app.try_state::<AppState>()
        .map(|state| state.ui.snapshot().island_appearance.hide_from_capture)
        .unwrap_or(false)
}

/// 根据隐私开关返回对应的 Win32 `SetWindowDisplayAffinity` 标志位。
pub fn select_capture_affinity_flag(hidden: bool) -> u32 {
    if hidden {
        0x11 // WDA_EXCLUDEFROMCAPTURE
    } else {
        0x00 // WDA_NONE
    }
}

/// 将屏幕共享隐藏状态应用到指定窗口，返回是否实际变更了原状态。
fn apply_to_window_tracking(window: &tauri::WebviewWindow, hidden: bool) -> Result<bool, String> {
    #[cfg(windows)]
    {
        use ::windows::Win32::Foundation::HWND;
        use ::windows::Win32::UI::WindowsAndMessaging::{
            GetWindowDisplayAffinity, SetWindowDisplayAffinity, WINDOW_DISPLAY_AFFINITY,
        };
        let native = window
            .hwnd()
            .map_err(|error| format!("无法读取窗口句柄（{}）：{error}", window.label()))?;
        let hwnd = HWND(native.0);
        let target = WINDOW_DISPLAY_AFFINITY(select_capture_affinity_flag(hidden));
        unsafe {
            let mut previous = 0u32;
            GetWindowDisplayAffinity(hwnd, &mut previous)
                .map_err(|error| format!("无法读取屏幕共享隐藏状态（{}）：{error}", window.label()))?;
            if previous == target.0 {
                return Ok(false);
            }
            SetWindowDisplayAffinity(hwnd, target)
                .map_err(|error| format!("无法修改屏幕共享隐藏状态（{}）：{error}", window.label()))?;
            let mut actual = 0u32;
            if GetWindowDisplayAffinity(hwnd, &mut actual).is_err() || actual != target.0 {
                // 不把系统未接受的设置当作成功；回滚该窗口原值并返回错误。
                let _ = SetWindowDisplayAffinity(hwnd, WINDOW_DISPLAY_AFFINITY(previous));
                return Err("系统未确认屏幕共享隐藏状态，请检查 Windows 版本后重试".into());
            }
        }
        Ok(true)
    }
    #[cfg(not(windows))]
    {
        let _ = (window, hidden);
        Ok(false)
    }
}

/// 读取当前亲和度并在不一致时设置且回读验证，失败时回滚原值并返回中文错误。
pub fn apply_to_window(window: &tauri::WebviewWindow, hidden: bool) -> Result<(), String> {
    apply_to_window_tracking(window, hidden).map(|_| ())
}

/// 遍历当前所有已创建的 Tauri 窗口统一同步捕获亲和度。
/// 当关闭全局隐身时，仍保留已单独开启单窗会议隐身的独立窗口保护状态。
pub fn apply_capture_affinity_all_windows(app: &AppHandle, hidden: bool) -> Result<(), String> {
    let bar = app
        .get_webview_window(windows::BAR)
        .ok_or_else(|| "找不到灵动岛窗口".to_string())?;

    let per_window_hidden: HashSet<String> = window_hidden_set()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();

    let mut changed: Vec<(tauri::WebviewWindow, bool)> = Vec::new();
    let bar_target = resolve_effective_window_hidden(hidden, per_window_hidden.contains(windows::BAR));
    // 主窗口失败直接返回 Err，保持现有 hold_on_error 保护语义。
    if apply_to_window_tracking(&bar, bar_target)? {
        changed.push((bar, !bar_target));
    }

    for (label, window) in app.webview_windows() {
        if label == windows::BAR {
            continue;
        }
        let target = resolve_effective_window_hidden(hidden, per_window_hidden.contains(&label));
        match apply_to_window_tracking(&window, target) {
            Ok(true) => changed.push((window, !target)),
            Ok(false) => {}
            Err(error) => {
                if hidden {
                    // 开启会议隐身时，任意子窗或弹层被系统拒绝均回滚本次已改动窗口并报错。
                    for (prev, restore_to) in changed.into_iter().rev() {
                        let _ = apply_to_window(&prev, restore_to);
                    }
                    return Err(error);
                }
                crate::log_warn!("关闭窗口 {label} 屏幕共享隐藏失败：{error}");
            }
        }
    }
    Ok(())
}

/// 在全局隐身互斥锁保护下，串行完成权威隐身状态更新、全窗口亲和度应用、持久化回调及失败回滚。
fn apply_with_guard_inner<FApply, FPersist>(
    state_lock: &Mutex<CapturePrivacyState>,
    all_protected_flag: &AtomicBool,
    initial_ui_hidden: bool,
    enabled: bool,
    mut apply_fn: FApply,
    persist: FPersist,
) -> Result<(), String>
where
    FApply: FnMut(bool) -> Result<(), String>,
    FPersist: FnOnce() -> Result<(), String>,
{
    let mut guard = state_lock.lock().unwrap_or_else(|e| e.into_inner());
    let prev_desired = guard.desired_enabled.unwrap_or(initial_ui_hidden);
    let prev_protected = guard.all_protected;

    if !enabled {
        // 关闭隐身瞬间先置 false，确保防截屏受保护状态与窗口恢复 WDA_NONE 严格一致。
        all_protected_flag.store(false, Ordering::SeqCst);
        guard.all_protected = false;
        guard.desired_enabled = Some(false);

        if let Err(error) = apply_fn(false) {
            guard.desired_enabled = Some(prev_desired);
            guard.all_protected = prev_protected;
            all_protected_flag.store(prev_protected, Ordering::SeqCst);
            return Err(error);
        }

        if let Err(error) = persist() {
            if prev_desired {
                if let Err(rollback_err) = apply_fn(true) {
                    guard.desired_enabled = Some(true);
                    guard.all_protected = false;
                    all_protected_flag.store(false, Ordering::SeqCst);
                    return Err(format!(
                        "保存设置失败：{error}；恢复原隐藏状态失败：{rollback_err}"
                    ));
                }
            }
            guard.desired_enabled = Some(prev_desired);
            guard.all_protected = prev_protected;
            all_protected_flag.store(prev_protected, Ordering::SeqCst);
            return Err(error);
        }

        Ok(())
    } else {
        // 开启隐身时先声明 desired_enabled=true（使并发新窗立即可感知），待全窗与持久化均成功后再置位 all_protected。
        guard.desired_enabled = Some(true);
        all_protected_flag.store(false, Ordering::SeqCst);
        guard.all_protected = false;

        if let Err(error) = apply_fn(true) {
            guard.desired_enabled = Some(prev_desired);
            guard.all_protected = false;
            all_protected_flag.store(false, Ordering::SeqCst);
            return Err(error);
        }

        if let Err(error) = persist() {
            guard.desired_enabled = Some(prev_desired);
            if !prev_desired {
                if let Err(rollback_err) = apply_fn(false) {
                    guard.all_protected = false;
                    all_protected_flag.store(false, Ordering::SeqCst);
                    return Err(format!(
                        "保存设置失败：{error}；恢复原隐藏状态失败：{rollback_err}"
                    ));
                }
                guard.all_protected = false;
                all_protected_flag.store(false, Ordering::SeqCst);
            } else {
                guard.all_protected = true;
                all_protected_flag.store(true, Ordering::SeqCst);
            }
            return Err(error);
        }

        guard.all_protected = true;
        all_protected_flag.store(true, Ordering::SeqCst);
        Ok(())
    }
}

/// 在全局隐身互斥锁保护下原子完成全窗口亲和度设置、配置持久化与失败回滚。
pub fn apply_with_guard<F>(app: &AppHandle, enabled: bool, persist: F) -> Result<(), String>
where
    F: FnOnce() -> Result<(), String>,
{
    let initial_ui_hidden = read_ui_hidden(app);
    apply_with_guard_inner(
        &PRIVACY_STATE,
        &ALL_PROTECTED,
        initial_ui_hidden,
        enabled,
        |target| apply_capture_affinity_all_windows(app, target),
        persist,
    )
}

pub fn apply(app: &AppHandle, hidden: bool) -> Result<(), String> {
    apply_with_guard(app, hidden, || Ok(()))
}

fn sync_window_affinity_inner(
    hidden: bool,
    label: &str,
    apply_fn: impl FnOnce(bool) -> Result<(), String>,
) -> Result<(), String> {
    if let Err(error) = apply_fn(hidden) {
        if hidden {
            crate::log_warn!("新建/复用窗口 {label} 同步屏幕共享隐藏失败：{error}");
            return Err(error);
        }
        crate::log_warn!("新建/复用窗口 {label} 自愈复位屏幕共享隐藏状态失败：{error}");
    }
    Ok(())
}

/// 新建或复用窗口显示前同步当前会议隐身配置（兼顾全局隐身与预设单窗隐身）：
/// - 当目标为隐身（`hidden == true`）时，强制应用 `WDA_EXCLUDEFROMCAPTURE` 避免首帧泄露，失败则返回 `Err(String)` 阻止显示；
/// - 当目标为可见（`hidden == false`）时，同样调用 `apply_to_window(window, false)`（内部通过 `GetWindowDisplayAffinity`
///   判等短路，正常 `WDA_NONE` 窗口零写开销，此前关闭全局隐身时解除失败的复用窗口可在此自动自愈复位）。
pub fn sync_new_window(app: &AppHandle, window: &tauri::WebviewWindow) -> Result<(), String> {
    let guard = PRIVACY_STATE.lock().unwrap_or_else(|e| e.into_inner());
    let global_hidden = guard.desired_enabled.unwrap_or_else(|| read_ui_hidden(app));
    let hidden = resolve_effective_window_hidden(global_hidden, is_window_hidden(window.label()));
    sync_window_affinity_inner(hidden, window.label(), |target| {
        apply_to_window(window, target)
    })
}

/// 查询当前调用窗口的会议/录屏隐身状态（区分全局覆盖态与单窗独立开关态）。
#[tauri::command]
pub fn get_window_capture_privacy(
    app: AppHandle,
    window: WebviewWindow,
) -> WindowCapturePrivacy {
    let guard = PRIVACY_STATE.lock().unwrap_or_else(|e| e.into_inner());
    let global_hidden = guard.desired_enabled.unwrap_or_else(|| read_ui_hidden(&app));
    let window_hidden = is_window_hidden(window.label());
    WindowCapturePrivacy {
        effective_hidden: resolve_effective_window_hidden(global_hidden, window_hidden),
        window_hidden,
        global_hidden,
    }
}

/// 单独切换指定窗口的会议/录屏隐身状态（`WDA_EXCLUDEFROMCAPTURE` / `WDA_NONE`）。
/// 若全局会议隐身处于开启状态，所有窗口仍保持隐身保护；关闭全局隐身后按单窗状态生效。
#[tauri::command]
pub fn set_window_capture_privacy(
    app: AppHandle,
    window: WebviewWindow,
    enabled: bool,
) -> Result<WindowCapturePrivacy, String> {
    let guard = PRIVACY_STATE.lock().unwrap_or_else(|e| e.into_inner());
    let global_hidden = guard.desired_enabled.unwrap_or_else(|| read_ui_hidden(&app));
    let target_effective = resolve_effective_window_hidden(global_hidden, enabled);
    apply_to_window(&window, target_effective)?;
    {
        let mut set = window_hidden_set()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if enabled {
            set.insert(window.label().to_string());
        } else {
            set.remove(window.label());
        }
    }
    Ok(WindowCapturePrivacy {
        effective_hidden: target_effective,
        window_hidden: enabled,
        global_hidden,
    })
}

pub fn hold_on_error(app: &AppHandle, error: String) {
    crate::hide_window(app, windows::BAR);
    app.state::<AppState>().ui.update(|ui| ui.island_capture_error = Some(error.clone()));
    crate::log_warn!("灵动岛屏幕共享隐藏设置失败：{error}");
    broadcast_ui(app);
}

/// 启动和再次显示前确认保护已应用，失败时保持隐藏，由设置窗口提供恢复入口。
pub fn prepare_to_show(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let ui = state.ui.snapshot();
    if !ui.island_appearance.hide_from_capture && ui.island_capture_error.is_none() { return true; }
    match apply(app, ui.island_appearance.hide_from_capture) {
        Ok(()) => {
            if ui.island_capture_error.is_some() {
                state.ui.update(|ui| ui.island_capture_error = None);
                broadcast_ui(app);
            }
            true
        }
        Err(error) => { hold_on_error(app, error); false }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resolve_new_window_hidden(
        state_lock: &Mutex<CapturePrivacyState>,
        ui_hidden: bool,
    ) -> bool {
        let guard = state_lock.lock().unwrap_or_else(|e| e.into_inner());
        guard.desired_enabled.unwrap_or(ui_hidden)
    }

    #[test]
    fn select_capture_affinity_flag_maps_hidden_state() {
        assert_eq!(select_capture_affinity_flag(true), 0x11);
        assert_eq!(select_capture_affinity_flag(false), 0x00);
    }

    #[test]
    fn apply_with_guard_updates_authoritative_state_atomically_and_rolls_back() {
        let lock = Mutex::new(CapturePrivacyState::default());
        let flag = AtomicBool::new(false);

        // 未初始化时回退 ui_hidden
        assert!(!resolve_new_window_hidden(&lock, false));
        assert!(resolve_new_window_hidden(&lock, true));

        // 开启隐身：apply 过程中 all_protected 尚未置 true，全部成功后才置 true
        let mut ops = Vec::new();
        apply_with_guard_inner(
            &lock,
            &flag,
            false,
            true,
            |target| {
                ops.push(target);
                assert!(!flag.load(Ordering::SeqCst));
                Ok(())
            },
            || {
                assert!(!flag.load(Ordering::SeqCst));
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(ops, vec![true]);
        assert!(flag.load(Ordering::SeqCst));
        assert!(resolve_new_window_hidden(&lock, false));

        // 关闭隐身：apply(false) 执行瞬间 flag 必须已为 false，防止 gdi-stealth 鬼影竞态
        let mut disable_ops = Vec::new();
        apply_with_guard_inner(
            &lock,
            &flag,
            true,
            false,
            |target| {
                disable_ops.push(target);
                assert!(!flag.load(Ordering::SeqCst));
                Ok(())
            },
            || Ok(()),
        )
        .unwrap();
        assert_eq!(disable_ops, vec![false]);
        assert!(!flag.load(Ordering::SeqCst));
        assert!(!resolve_new_window_hidden(&lock, true));

        // 开启时 persist 失败：自动回滚窗口 affinity 与权威状态
        let mut rollback_ops = Vec::new();
        let err = apply_with_guard_inner(
            &lock,
            &flag,
            false,
            true,
            |target| {
                rollback_ops.push(target);
                Ok(())
            },
            || Err("磁盘写入失败".into()),
        )
        .unwrap_err();
        assert_eq!(err, "磁盘写入失败");
        assert_eq!(rollback_ops, vec![true, false]);
        assert!(!flag.load(Ordering::SeqCst));
        assert!(!resolve_new_window_hidden(&lock, true));

        // 先成功开启，再模拟关闭时 persist 失败：回滚至开启状态并恢复 all_protected
        apply_with_guard_inner(&lock, &flag, false, true, |_| Ok(()), || Ok(())).unwrap();
        assert!(flag.load(Ordering::SeqCst));
        let mut disable_rollback_ops = Vec::new();
        let err = apply_with_guard_inner(
            &lock,
            &flag,
            true,
            false,
            |target| {
                disable_rollback_ops.push(target);
                Ok(())
            },
            || Err("配置保存失败".into()),
        )
        .unwrap_err();
        assert_eq!(err, "配置保存失败");
        assert_eq!(disable_rollback_ops, vec![false, true]);
        assert!(flag.load(Ordering::SeqCst));
        assert!(resolve_new_window_hidden(&lock, false));

        // 关闭回滚也失败时，all_protected 必须保持 false，避免误走 gdi-stealth
        let err = apply_with_guard_inner(
            &lock,
            &flag,
            true,
            false,
            |target| {
                if target {
                    Err("系统拒绝恢复".into())
                } else {
                    Ok(())
                }
            },
            || Err("配置保存失败".into()),
        )
        .unwrap_err();
        assert!(err.contains("恢复原隐藏状态失败"));
        assert!(!flag.load(Ordering::SeqCst));
    }

    #[test]
    fn resolve_effective_window_hidden_respects_global_and_per_window_rules() {
        assert!(!resolve_effective_window_hidden(false, false));
        assert!(resolve_effective_window_hidden(false, true));
        assert!(resolve_effective_window_hidden(true, false));
        assert!(resolve_effective_window_hidden(true, true));
    }

    #[test]
    fn per_window_hidden_registry_tracks_and_forgets_independent_windows() {
        let label_a = "quick-look-test-privacy-a";
        let label_b = "sticky-note-test-privacy-b";
        forget_window(label_a);
        forget_window(label_b);

        assert!(!is_window_hidden(label_a));
        assert!(!is_window_hidden(label_b));

        {
            let mut set = window_hidden_set().lock().unwrap_or_else(|e| e.into_inner());
            set.insert(label_a.to_string());
        }
        assert!(is_window_hidden(label_a));
        assert!(!is_window_hidden(label_b));

        forget_window(label_a);
        assert!(!is_window_hidden(label_a));
    }

    #[test]
    fn sync_window_affinity_always_applies_false_for_self_healing_and_only_blocks_when_hidden() {
        // hidden == false 也必须调用 apply_fn(false)，确保复用窗口残留 WDA_EXCLUDEFROMCAPTURE 可自愈复位
        let mut called_with = None;
        sync_window_affinity_inner(false, "capture", |target| {
            called_with = Some(target);
            Ok(())
        })
        .unwrap();
        assert_eq!(called_with, Some(false));

        // hidden == false 极端解除失败时仅告警，不阻断复用窗口打开
        let mut healed_attempt = None;
        assert!(sync_window_affinity_inner(false, "capture", |target| {
            healed_attempt = Some(target);
            Err("模拟解除失败".into())
        })
        .is_ok());
        assert_eq!(healed_attempt, Some(false));

        // hidden == true 失败时必须返回 Err 阻止显示，绝不泄露隐私帧
        let err = sync_window_affinity_inner(true, "capture", |target| {
            assert!(target);
            Err("系统拒绝隐身".into())
        })
        .unwrap_err();
        assert_eq!(err, "系统拒绝隐身");
    }

    #[test]
    fn capabilities_cover_all_independent_privacy_windows() {
        let cap_raw = include_str!("../capabilities/default.json");
        let cap: serde_json::Value =
            serde_json::from_str(cap_raw).expect("capabilities/default.json 必须合法");
        let windows = cap["windows"].as_array().expect("windows 必须为数组");
        for pattern in ["quick-look*", "sticky-note*", "pin-image*"] {
            assert!(
                windows.iter().any(|w| w.as_str() == Some(pattern)),
                "capabilities/default.json 缺少独立窗口权限通配符：{pattern}"
            );
        }
    }
}
