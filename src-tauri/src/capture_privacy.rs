//! 仅排除本应用窗口的屏幕捕获，不采集桌面，也不改变 WebGL。
use crate::{broadcast_ui, windows, AppState};
use tauri::{AppHandle, Manager};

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
pub fn apply_capture_affinity_all_windows(app: &AppHandle, hidden: bool) -> Result<(), String> {
    let bar = app
        .get_webview_window(windows::BAR)
        .ok_or_else(|| "找不到灵动岛窗口".to_string())?;

    let mut changed: Vec<tauri::WebviewWindow> = Vec::new();
    // 主窗口失败直接返回 Err，保持现有 hold_on_error 保护语义。
    if apply_to_window_tracking(&bar, hidden)? {
        changed.push(bar);
    }

    for (label, window) in app.webview_windows() {
        if label == windows::BAR {
            continue;
        }
        match apply_to_window_tracking(&window, hidden) {
            Ok(true) => changed.push(window),
            Ok(false) => {}
            Err(error) => {
                if hidden {
                    // 开启会议隐身时，任意子窗或弹层被系统拒绝均回滚本次已改动窗口并报错。
                    for prev in changed.into_iter().rev() {
                        let _ = apply_to_window(&prev, false);
                    }
                    return Err(error);
                }
                crate::log_warn!("关闭窗口 {label} 屏幕共享隐藏失败：{error}");
            }
        }
    }
    Ok(())
}

pub fn apply(app: &AppHandle, hidden: bool) -> Result<(), String> {
    apply_capture_affinity_all_windows(app, hidden)
}

/// 新建窗口显示前同步当前会议隐身配置，避免首帧泄露。
pub fn sync_new_window(app: &AppHandle, window: &tauri::WebviewWindow) {
    let hidden = app
        .try_state::<AppState>()
        .map(|state| state.ui.snapshot().island_appearance.hide_from_capture)
        .unwrap_or(false);
    if !hidden {
        return;
    }
    if let Err(error) = apply_to_window(window, true) {
        crate::log_warn!(
            "新建窗口 {} 同步屏幕共享隐藏失败：{error}",
            window.label()
        );
    }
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

    #[test]
    fn select_capture_affinity_flag_maps_hidden_state() {
        assert_eq!(select_capture_affinity_flag(true), 0x11);
        assert_eq!(select_capture_affinity_flag(false), 0x00);
    }
}
