//! 轻量居中 Quick Look 多格式文件预览窗口（独立于紧凑灵动岛，不撑大岛体）。
use std::sync::Mutex;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

pub const QUICK_LOOK_LABEL: &str = "quick-look";
pub const QUICK_LOOK_SELECT_EVENT: &str = "quick-look-select";

#[derive(Default)]
pub struct QuickLookState(pub Mutex<Option<String>>);

impl QuickLookState {
    /// 记录当前应预览的中转条目 ID（拒绝空白 ID，避免空状态误触发）。
    pub fn set_target(&self, id: String) -> Result<String, String> {
        let trimmed = id.trim();
        if trimmed.is_empty() {
            return Err("未指定要预览的中转文件".into());
        }
        let clean = trimmed.to_string();
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(clean.clone());
        Ok(clean)
    }

    /// 读取最近一次请求的 Quick Look 目标条目 ID。
    pub fn current_target(&self) -> Option<String> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

/// Quick Look 窗口冷启动原子初始化载荷：一次 IPC 返回目标 ID 与完整中转站快照，消除多命令竞态。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickLookInitial {
    pub target_id: Option<String>,
    pub entries: Vec<crate::file_shelf::ShelfItem>,
    pub undo_count: usize,
}

fn encode_query_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// 构造带初始目标 ID 查询参数的 Quick Look 入口路径，与后端状态双保险防冷启动丢失。
pub(crate) fn quick_look_url(target_id: &str) -> String {
    let trimmed = target_id.trim();
    if trimmed.is_empty() {
        "index.html".into()
    } else {
        format!("index.html?ql_target={}", encode_query_component(trimmed))
    }
}

/// 打开或复用居中轻量 Quick Look 预览窗口，并切换至指定中转条目 ID。
#[tauri::command]
pub async fn open_quick_look(app: AppHandle, id: String) -> Result<(), String> {
    let clean_id = if let Some(ql) = app.try_state::<QuickLookState>() {
        ql.set_target(id)?
    } else {
        let trimmed = id.trim();
        if trimmed.is_empty() {
            return Err("未指定要预览的中转文件".into());
        }
        trimmed.to_string()
    };

    if let Some(existing) = app.get_webview_window(QUICK_LOOK_LABEL) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        let _ = app.emit_to(QUICK_LOOK_LABEL, QUICK_LOOK_SELECT_EVENT, clean_id);
        return Ok(());
    }

    let entry_url = quick_look_url(&clean_id);
    let window = WebviewWindowBuilder::new(&app, QUICK_LOOK_LABEL, WebviewUrl::App(entry_url.into()))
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
    state.current_target()
}

/// 原子拉取 Quick Look 窗口初始化所需的目标条目 ID 与完整中转站快照。
#[tauri::command]
pub fn quick_look_get_initial(
    state: State<'_, crate::AppState>,
    history: State<'_, crate::file_shelf::ShelfHistory>,
    quick_look: State<'_, QuickLookState>,
) -> QuickLookInitial {
    let snapshot = crate::file_shelf::current_snapshot(&state, &history);
    QuickLookInitial {
        target_id: quick_look.current_target(),
        entries: snapshot.entries,
        undo_count: snapshot.undo_count,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quick_look_state_rejects_empty_and_updates_target() {
        let state = QuickLookState::default();
        assert_eq!(state.current_target(), None);
        assert!(state.set_target("   ".into()).is_err());
        assert_eq!(state.set_target("  abc123  ".into()).unwrap(), "abc123");
        assert_eq!(state.current_target().as_deref(), Some("abc123"));
        assert_eq!(state.set_target("def456".into()).unwrap(), "def456");
        assert_eq!(state.current_target().as_deref(), Some("def456"));
    }

    #[test]
    fn quick_look_url_encodes_target_safely() {
        assert_eq!(quick_look_url("a1b2c3"), "index.html?ql_target=a1b2c3");
        assert_eq!(quick_look_url("a b&c#1"), "index.html?ql_target=a%20b%26c%231");
        assert_eq!(quick_look_url("   "), "index.html");
    }

    #[test]
    fn capability_and_csp_cover_quick_look_window_and_formats() {
        let cap_raw = include_str!("../capabilities/default.json");
        let cap: serde_json::Value = serde_json::from_str(cap_raw).expect("capabilities JSON 必须合法");
        let windows = cap["windows"].as_array().expect("windows 必须为数组");
        assert!(
            windows.iter().any(|w| w.as_str() == Some(QUICK_LOOK_LABEL)),
            "capabilities/default.json 必须包含 quick-look 窗口"
        );
        let perms = cap["permissions"].as_array().expect("permissions 必须为数组");
        for required in ["core:default", "core:event:allow-listen", "core:window:allow-close"] {
            assert!(
                perms.iter().any(|p| p.as_str() == Some(required)),
                "capabilities/default.json 缺少权限 {required}"
            );
        }

        let conf_raw = include_str!("../tauri.conf.json");
        let conf: serde_json::Value = serde_json::from_str(conf_raw).expect("tauri.conf.json 必须合法");
        let csp = conf["app"]["security"]["csp"].as_str().expect("CSP 必须存在");
        for directive in [
            "img-src 'self' data: blob:",
            "media-src 'self' data: blob:",
            "frame-src 'self' blob: data:",
            "object-src 'self' blob: data:",
        ] {
            assert!(csp.contains(directive), "tauri.conf.json CSP 缺少 {directive}");
        }
    }
}
