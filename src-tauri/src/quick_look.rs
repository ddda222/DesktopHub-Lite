//! 轻量居中 Quick Look 多格式文件预览窗口（独立于紧凑灵动岛，不撑大岛体）。
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

pub const QUICK_LOOK_LABEL: &str = "quick-look";
pub const QUICK_LOOK_SELECT_EVENT: &str = "quick-look-select";

#[derive(Default)]
pub struct QuickLookState(pub Mutex<Option<String>>);

/// 打开或复用居中轻量 Quick Look 预览窗口，并切换至指定中转条目 ID。
#[tauri::command]
pub async fn open_quick_look(app: AppHandle, id: String) -> Result<(), String> {
    if id.trim().is_empty() {
        return Err("未指定要预览的中转文件".into());
    }
    if let Some(ql) = app.try_state::<QuickLookState>() {
        *ql.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(id.clone());
    }

    if let Some(existing) = app.get_webview_window(QUICK_LOOK_LABEL) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        let _ = app.emit_to(QUICK_LOOK_LABEL, QUICK_LOOK_SELECT_EVENT, id);
        return Ok(());
    }

    let window = WebviewWindowBuilder::new(&app, QUICK_LOOK_LABEL, WebviewUrl::App("index.html".into()))
        .title("快速预览 · DesktopHub Lite")
        .inner_size(880.0, 640.0)
        .min_inner_size(540.0, 400.0)
        .center()
        .resizable(true)
        .focused(true)
        .visible(false)
        .build()
        .map_err(|error| format!("无法打开快速预览窗口：{error}"))?;

    // 同步会议隐身亲和度后再显示，防止屏幕共享泄露一帧。
    if let Err(error) = crate::capture_privacy::sync_new_window(&app, &window) {
        crate::log_warn!("Quick Look 窗口同步屏幕共享隐藏失败，已中止显示：{error}");
        let _ = window.hide();
        let _ = window.destroy();
        return Err(format!("无法同步屏幕共享隐藏状态，已取消打开预览：{error}"));
    }
    window.show().map_err(|error| {
        let _ = window.destroy();
        format!("无法显示快速预览窗口：{error}")
    })?;
    let _ = window.set_focus();
    Ok(())
}

/// 查询当前 Quick Look 窗口初始化时应选中的中转条目 ID。
#[tauri::command]
pub fn quick_look_target(state: State<'_, QuickLookState>) -> Option<String> {
    state.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
}
