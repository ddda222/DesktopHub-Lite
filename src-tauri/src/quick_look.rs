//! 轻量居中 Quick Look 多格式文件预览窗口（独立于紧凑灵动岛，不撑大岛体；支持无边框主题顶栏、置顶钉屏与独立多窗口）。
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const QUICK_LOOK_LABEL: &str = "quick-look";
pub const QUICK_LOOK_LABEL_PREFIX: &str = "quick-look-";
pub const QUICK_LOOK_SELECT_EVENT: &str = "quick-look-select";

static NEXT_QUICK_LOOK_WINDOW_ID: AtomicU64 = AtomicU64::new(1);

/// 判断指定窗口 label 是否属于 Quick Look 预览窗家族（主预览窗或多开独立预览窗）。
pub fn is_quick_look_label(label: &str) -> bool {
    label == QUICK_LOOK_LABEL || label.starts_with(QUICK_LOOK_LABEL_PREFIX)
}

#[derive(Default)]
struct QuickLookTargets {
    last: Option<String>,
    by_window: HashMap<String, String>,
}

#[derive(Default)]
pub struct QuickLookState(Mutex<QuickLookTargets>);

impl QuickLookState {
    /// 为指定预览窗口记录目标中转条目 ID（拒绝空白 ID，避免空状态误触发）。
    pub fn set_target_for(&self, label: &str, id: String) -> Result<String, String> {
        let trimmed = id.trim();
        if trimmed.is_empty() {
            return Err("未指定要预览的中转文件".into());
        }
        let clean = trimmed.to_string();
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        guard.last = Some(clean.clone());
        guard.by_window.insert(label.to_string(), clean.clone());
        Ok(clean)
    }

    /// 兼容快捷写入：更新默认主预览窗的目标 ID（供测试使用）。
    #[cfg(test)]
    pub fn set_target(&self, id: String) -> Result<String, String> {
        self.set_target_for(QUICK_LOOK_LABEL, id)
    }

    /// 读取指定窗口的初始目标条目 ID；若该窗口尚无记录则回退到最近一次打开的目标。
    pub fn target_for(&self, label: &str) -> Option<String> {
        let guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        guard.by_window.get(label).cloned().or_else(|| guard.last.clone())
    }

    /// 读取最近一次请求的 Quick Look 目标条目 ID（供测试使用）。
    #[cfg(test)]
    pub fn current_target(&self) -> Option<String> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).last.clone()
    }

    /// 窗口销毁时清理其专属目标记录，避免内存堆积。
    pub fn forget_window(&self, label: &str) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).by_window.remove(label);
    }
}

/// 生成下一个唯一的多开 Quick Look 窗口 label（`quick-look-1`, `quick-look-2`, ...）。
pub(crate) fn allocate_extra_window_label() -> String {
    let seq = NEXT_QUICK_LOOK_WINDOW_ID.fetch_add(1, Ordering::Relaxed);
    format!("{QUICK_LOOK_LABEL_PREFIX}{seq}")
}

/// 窗口销毁钩子：释放对应 Quick Look 窗口的目标缓存。
pub fn forget(app: &AppHandle, label: &str) {
    if !is_quick_look_label(label) {
        return;
    }
    if let Some(state) = app.try_state::<QuickLookState>() {
        state.forget_window(label);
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

/// 打开或复用无边框轻量 Quick Look 预览窗口；`new_window = Some(true)` 时创建全新独立多开窗口。
#[tauri::command]
pub async fn open_quick_look(
    app: AppHandle,
    id: String,
    new_window: Option<bool>,
) -> Result<String, String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err("未指定要预览的中转文件".into());
    }
    let clean_id = trimmed.to_string();
    let spawn_new = new_window.unwrap_or(false);
    let label = if spawn_new {
        allocate_extra_window_label()
    } else {
        QUICK_LOOK_LABEL.to_string()
    };

    if let Some(ql) = app.try_state::<QuickLookState>() {
        ql.set_target_for(&label, clean_id.clone())?;
    }

    if !spawn_new {
        if let Some(existing) = app.get_webview_window(QUICK_LOOK_LABEL) {
            let _ = existing.unminimize();
            let _ = existing.show();
            let _ = existing.set_focus();
            let _ = app.emit_to(QUICK_LOOK_LABEL, QUICK_LOOK_SELECT_EVENT, clean_id);
            return Ok(label);
        }
    }

    let entry_url = quick_look_url(&clean_id);
    // 采用无边框自定义一体化顶栏（decorations: false），使标题栏完全跟随 8 套主题并消除重复关闭按钮。
    let window = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(entry_url.into()))
        .title("快速预览 · DesktopHub Lite")
        .decorations(false)
        .shadow(true)
        .inner_size(940.0, 680.0)
        .min_inner_size(560.0, 420.0)
        .center()
        .resizable(true)
        .focused(true)
        .visible(false)
        .build()
        .map_err(|error| {
            forget(&app, &label);
            format!("无法打开快速预览窗口：{error}")
        })?;

    // 同步会议隐身亲和度后再显示，防止屏幕共享泄露一帧。
    if let Err(error) = crate::capture_privacy::sync_new_window(&app, &window) {
        crate::log_warn!("Quick Look 窗口同步屏幕共享隐藏失败，已中止显示：{error}");
        forget(&app, &label);
        let _ = window.hide();
        let _ = window.destroy();
        return Err(format!("无法同步屏幕共享隐藏状态，已取消打开预览：{error}"));
    }
    window.show().map_err(|error| {
        forget(&app, &label);
        let _ = window.destroy();
        format!("无法显示快速预览窗口：{error}")
    })?;
    let _ = window.set_focus();
    Ok(label)
}

/// 切换当前 Quick Look 预览窗的屏幕置顶（Always on Top）状态。
#[tauri::command]
pub fn set_quick_look_always_on_top(window: WebviewWindow, always_on_top: bool) -> Result<bool, String> {
    if !is_quick_look_label(window.label()) {
        return Err("当前窗口不是快速预览窗口".into());
    }
    window
        .set_always_on_top(always_on_top)
        .map_err(|error| format!("无法切换置顶状态：{error}"))?;
    Ok(always_on_top)
}

/// 查询当前 Quick Look 窗口初始化时应选中的中转条目 ID。
#[tauri::command]
pub fn quick_look_target(window: WebviewWindow, state: State<'_, QuickLookState>) -> Option<String> {
    state.target_for(window.label())
}

/// 原子拉取 Quick Look 窗口初始化所需的目标条目 ID 与完整中转站快照。
#[tauri::command]
pub fn quick_look_get_initial(
    window: WebviewWindow,
    state: State<'_, crate::AppState>,
    history: State<'_, crate::file_shelf::ShelfHistory>,
    quick_look: State<'_, QuickLookState>,
) -> QuickLookInitial {
    let snapshot = crate::file_shelf::current_snapshot(&state, &history);
    QuickLookInitial {
        target_id: quick_look.target_for(window.label()),
        entries: snapshot.entries,
        undo_count: snapshot.undo_count,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quick_look_state_rejects_empty_and_tracks_multi_window_targets() {
        let state = QuickLookState::default();
        assert_eq!(state.current_target(), None);
        assert!(state.set_target("   ".into()).is_err());
        assert_eq!(state.set_target("  abc123  ".into()).unwrap(), "abc123");
        assert_eq!(state.target_for(QUICK_LOOK_LABEL).as_deref(), Some("abc123"));

        // 多开窗口拥有各自独立目标，互不串扰
        assert_eq!(state.set_target_for("quick-look-1", "doc-a".into()).unwrap(), "doc-a");
        assert_eq!(state.set_target_for("quick-look-2", "doc-b".into()).unwrap(), "doc-b");
        assert_eq!(state.target_for("quick-look-1").as_deref(), Some("doc-a"));
        assert_eq!(state.target_for("quick-look-2").as_deref(), Some("doc-b"));
        assert_eq!(state.target_for(QUICK_LOOK_LABEL).as_deref(), Some("abc123"));

        // 销毁后清理专属映射，且不影响其他窗口
        state.forget_window("quick-look-1");
        assert_eq!(state.target_for("quick-look-2").as_deref(), Some("doc-b"));
    }

    #[test]
    fn quick_look_label_matcher_and_allocator_work() {
        assert!(is_quick_look_label("quick-look"));
        assert!(is_quick_look_label("quick-look-1"));
        assert!(is_quick_look_label("quick-look-42"));
        assert!(!is_quick_look_label("bar"));
        assert!(!is_quick_look_label("quick-looker"));

        let first = allocate_extra_window_label();
        let second = allocate_extra_window_label();
        assert!(is_quick_look_label(&first));
        assert!(is_quick_look_label(&second));
        assert_ne!(first, second);
    }

    #[test]
    fn quick_look_url_encodes_target_safely() {
        assert_eq!(quick_look_url("a1b2c3"), "index.html?ql_target=a1b2c3");
        assert_eq!(quick_look_url("a b&c#1"), "index.html?ql_target=a%20b%26c%231");
        assert_eq!(quick_look_url("   "), "index.html");
    }

    #[test]
    fn capability_and_csp_cover_quick_look_multi_windows_and_frameless_controls() {
        let cap_raw = include_str!("../capabilities/default.json");
        let cap: serde_json::Value = serde_json::from_str(cap_raw).expect("capabilities JSON 必须合法");
        let windows = cap["windows"].as_array().expect("windows 必须为数组");
        assert!(
            windows.iter().any(|w| w.as_str() == Some("quick-look*")),
            "capabilities/default.json 必须包含 quick-look* 通配符以放行全部多开预览窗"
        );
        let perms = cap["permissions"].as_array().expect("permissions 必须为数组");
        for required in [
            "core:default",
            "core:event:allow-listen",
            "core:window:allow-start-dragging",
            "core:window:allow-minimize",
            "core:window:allow-toggle-maximize",
            "core:window:allow-is-maximized",
            "core:window:allow-close",
            "core:window:allow-destroy",
            "core:window:allow-set-always-on-top",
            "core:window:allow-is-always-on-top",
        ] {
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
