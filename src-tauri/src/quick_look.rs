//! 轻量居中 Quick Look 多格式文件预览窗口（独立于紧凑灵动岛，不撑大岛体；支持无边框主题顶栏、置顶钉屏与独立多窗口）。
//! 同时服务于「文件中转」与「桌面文件」两个来源，共享同一套无边框窗口与多格式预览视图。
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
pub const QUICK_LOOK_DESKTOP_LABEL: &str = "quick-look-desktop";
pub const QUICK_LOOK_LABEL_PREFIX: &str = "quick-look-";
pub const QUICK_LOOK_SELECT_EVENT: &str = "quick-look-select";

static NEXT_QUICK_LOOK_WINDOW_ID: AtomicU64 = AtomicU64::new(1);

/// Quick Look 窗口的数据来源：中转站条目或桌面目录文件。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QuickLookSource {
    Shelf,
    Desktop,
}

impl QuickLookSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Shelf => "shelf",
            Self::Desktop => "desktop",
        }
    }
}

/// 判断指定窗口 label 是否属于 Quick Look 预览窗家族（主预览窗、桌面预览窗或多开独立预览窗）。
pub fn is_quick_look_label(label: &str) -> bool {
    label == QUICK_LOOK_LABEL || label.starts_with(QUICK_LOOK_LABEL_PREFIX)
}

#[derive(Clone, Debug)]
struct QuickLookWindowEntry {
    source: QuickLookSource,
    target_id: String,
}

#[derive(Default)]
struct QuickLookTargets {
    last: Option<QuickLookWindowEntry>,
    by_window: HashMap<String, QuickLookWindowEntry>,
}

#[derive(Default)]
pub struct QuickLookState(Mutex<QuickLookTargets>);

impl QuickLookState {
    /// 为指定预览窗口记录来源与目标 ID（拒绝空白 ID，避免空状态误触发）。
    pub fn set_entry_for(
        &self,
        label: &str,
        source: QuickLookSource,
        id: String,
    ) -> Result<String, String> {
        let trimmed = id.trim();
        if trimmed.is_empty() {
            return Err("未指定要预览的文件".into());
        }
        let clean = trimmed.to_string();
        let entry = QuickLookWindowEntry {
            source,
            target_id: clean.clone(),
        };
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        guard.last = Some(entry.clone());
        guard.by_window.insert(label.to_string(), entry);
        Ok(clean)
    }

    /// 为指定预览窗口记录中转条目目标 ID（供测试使用）。
    #[cfg(test)]
    pub fn set_target_for(&self, label: &str, id: String) -> Result<String, String> {
        self.set_entry_for(label, QuickLookSource::Shelf, id)
    }

    /// 兼容快捷写入：更新默认主预览窗的目标 ID（供测试使用）。
    #[cfg(test)]
    pub fn set_target(&self, id: String) -> Result<String, String> {
        self.set_target_for(QUICK_LOOK_LABEL, id)
    }

    /// 读取指定窗口的初始目标条目 ID；若该窗口尚无记录则回退到最近一次打开的目标。
    pub fn target_for(&self, label: &str) -> Option<String> {
        let guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .by_window
            .get(label)
            .or(guard.last.as_ref())
            .map(|entry| entry.target_id.clone())
    }

    /// 读取指定窗口的数据来源（默认为中转站，桌面专用主窗回退为桌面来源）。
    pub fn source_for(&self, label: &str) -> QuickLookSource {
        let guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = guard.by_window.get(label) {
            return entry.source;
        }
        if label == QUICK_LOOK_DESKTOP_LABEL {
            return QuickLookSource::Desktop;
        }
        guard
            .last
            .as_ref()
            .map(|entry| entry.source)
            .unwrap_or(QuickLookSource::Shelf)
    }

    /// 读取最近一次请求的 Quick Look 目标条目 ID（供测试使用）。
    #[cfg(test)]
    pub fn current_target(&self) -> Option<String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .last
            .as_ref()
            .map(|entry| entry.target_id.clone())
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

/// Quick Look 窗口冷启动原子初始化载荷：一次 IPC 返回来源、目标 ID 与完整列表快照，消除多命令竞态。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickLookInitial {
    pub source: String,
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

/// 构造带初始目标 ID 查询参数的 Quick Look 入口路径（兼容旧测试调用）。
#[cfg(test)]
pub(crate) fn quick_look_url(target_id: &str) -> String {
    quick_look_url_with_source(QuickLookSource::Shelf, target_id)
}

/// 构造带来源与初始目标查询参数的 Quick Look 入口路径。
pub(crate) fn quick_look_url_with_source(source: QuickLookSource, target_id: &str) -> String {
    let trimmed = target_id.trim();
    if trimmed.is_empty() {
        return match source {
            QuickLookSource::Shelf => "index.html".into(),
            QuickLookSource::Desktop => "index.html?ql_source=desktop".into(),
        };
    }
    let encoded_target = encode_query_component(trimmed);
    match source {
        QuickLookSource::Shelf => format!("index.html?ql_target={encoded_target}"),
        QuickLookSource::Desktop => format!("index.html?ql_source=desktop&ql_target={encoded_target}"),
    }
}

async fn open_quick_look_internal(
    app: AppHandle,
    source: QuickLookSource,
    clean_id: String,
    spawn_new: bool,
) -> Result<String, String> {
    let default_label = match source {
        QuickLookSource::Shelf => QUICK_LOOK_LABEL,
        QuickLookSource::Desktop => QUICK_LOOK_DESKTOP_LABEL,
    };
    let label = if spawn_new {
        allocate_extra_window_label()
    } else {
        default_label.to_string()
    };

    if let Some(ql) = app.try_state::<QuickLookState>() {
        ql.set_entry_for(&label, source, clean_id.clone())?;
    }

    // 打开或复用居中快速预览窗前收起置顶主岛，避免展开态主岛压住预览窗顶栏与主题切换按钮
    let collapse_expanded_bar = || {
        if let Some(state) = app.try_state::<crate::AppState>() {
            if state.ui.snapshot().island_expanded {
                state.ui.update(|ui| {
                    ui.island_expanded = false;
                    ui.panel = None;
                });
                state.windows.clear_bar_expanded();
                crate::cursor_dodge::force_reset(&app);
                crate::broadcast_ui(&app);
            }
        }
    };

    if !spawn_new {
        if let Some(existing) = app.get_webview_window(default_label) {
            collapse_expanded_bar();
            let _ = existing.unminimize();
            let _ = existing.show();
            let _ = existing.set_focus();
            let _ = app.emit_to(
                default_label,
                QUICK_LOOK_SELECT_EVENT,
                serde_json::json!({
                    "source": source.as_str(),
                    "targetId": clean_id,
                }),
            );
            return Ok(label);
        }
    }

    let entry_url = quick_look_url_with_source(source, &clean_id);
    if let Err(error) = crate::windows::ensure_not_main_thread_for_webview_build(&label) {
        forget(&app, &label);
        return Err(error);
    }
    // 采用全透明无边框自定义一体化顶栏并关闭 DWM 强制方框灰边，彻底消除 1px 灰色外边框。
    let window = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(entry_url.into()))
        .title("快速预览 · DesktopHub Lite")
        .additional_browser_args(crate::windows::WEBVIEW2_BROWSER_ARGS)
        .decorations(false)
        .transparent(true)
        .shadow(false)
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
    crate::windows::apply_low_memory_target(&window);
    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    #[cfg(windows)]
    {
        crate::windows::disable_transparent_window_dwm_frame(&window);
        crate::windows::install_transparent_popup_guard(&window, false);
    }

    // 同步会议隐身亲和度后再显示，防止屏幕共享泄露一帧。
    if let Err(error) = crate::capture_privacy::sync_new_window(&app, &window) {
        crate::log_warn!("Quick Look 窗口同步屏幕共享隐藏失败，已中止显示：{error}");
        forget(&app, &label);
        let _ = window.hide();
        let _ = window.destroy();
        return Err(format!("无法同步屏幕共享隐藏状态，已取消打开预览：{error}"));
    }
    collapse_expanded_bar();
    window.show().map_err(|error| {
        forget(&app, &label);
        let _ = window.destroy();
        format!("无法显示快速预览窗口：{error}")
    })?;
    let _ = window.set_focus();
    Ok(label)
}

/// 打开或复用无边框轻量 Quick Look 预览窗口（文件中转来源）；`new_window = Some(true)` 时创建全新独立多开窗口。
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
    open_quick_look_internal(
        app,
        QuickLookSource::Shelf,
        trimmed.to_string(),
        new_window.unwrap_or(false),
    )
    .await
}

/// 打开或复用无边框轻量 Quick Look 预览窗口（桌面文件来源，严格校验目标在桌面目录内且非文件夹）。
#[tauri::command]
pub async fn open_desktop_quick_look(
    app: AppHandle,
    path: String,
    new_window: Option<bool>,
) -> Result<String, String> {
    let (_canonical, clean_path) = crate::desktop_files::validate_desktop_target(&path, true)?;
    open_quick_look_internal(
        app,
        QuickLookSource::Desktop,
        clean_path,
        new_window.unwrap_or(false),
    )
    .await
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

/// 查询当前 Quick Look 窗口初始化时应选中的目标条目 ID。
#[tauri::command]
pub fn quick_look_target(window: WebviewWindow, state: State<'_, QuickLookState>) -> Option<String> {
    state.target_for(window.label())
}

/// 原子拉取 Quick Look 窗口初始化所需的来源、目标条目 ID 与完整列表快照。
#[tauri::command]
pub fn quick_look_get_initial(
    window: WebviewWindow,
    state: State<'_, crate::AppState>,
    history: State<'_, crate::file_shelf::ShelfHistory>,
    quick_look: State<'_, QuickLookState>,
) -> QuickLookInitial {
    let source = quick_look.source_for(window.label());
    let target_id = quick_look.target_for(window.label());
    match source {
        QuickLookSource::Desktop => QuickLookInitial {
            source: source.as_str().to_string(),
            target_id,
            entries: crate::desktop_files::list_desktop_as_shelf_items(),
            undo_count: 0,
        },
        QuickLookSource::Shelf => {
            let snapshot = crate::file_shelf::current_snapshot(&state, &history);
            QuickLookInitial {
                source: source.as_str().to_string(),
                target_id,
                entries: snapshot.entries,
                undo_count: snapshot.undo_count,
            }
        }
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
        assert_eq!(state.source_for(QUICK_LOOK_LABEL), QuickLookSource::Shelf);

        // 多开窗口与桌面文件预览窗拥有各自独立目标与来源，互不串扰
        assert_eq!(state.set_target_for("quick-look-1", "doc-a".into()).unwrap(), "doc-a");
        assert_eq!(
            state
                .set_entry_for(
                    QUICK_LOOK_DESKTOP_LABEL,
                    QuickLookSource::Desktop,
                    r"C:\Users\Demo\Desktop\report.md".into(),
                )
                .unwrap(),
            r"C:\Users\Demo\Desktop\report.md"
        );
        assert_eq!(state.target_for("quick-look-1").as_deref(), Some("doc-a"));
        assert_eq!(state.source_for("quick-look-1"), QuickLookSource::Shelf);
        assert_eq!(
            state.target_for(QUICK_LOOK_DESKTOP_LABEL).as_deref(),
            Some(r"C:\Users\Demo\Desktop\report.md")
        );
        assert_eq!(state.source_for(QUICK_LOOK_DESKTOP_LABEL), QuickLookSource::Desktop);
        assert_eq!(state.target_for(QUICK_LOOK_LABEL).as_deref(), Some("abc123"));

        // 销毁后清理专属映射，且不影响其他窗口
        state.forget_window("quick-look-1");
        assert_eq!(state.source_for(QUICK_LOOK_DESKTOP_LABEL), QuickLookSource::Desktop);
    }

    #[test]
    fn quick_look_label_matcher_and_allocator_work() {
        assert!(is_quick_look_label("quick-look"));
        assert!(is_quick_look_label(QUICK_LOOK_DESKTOP_LABEL));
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
        assert_eq!(
            quick_look_url_with_source(QuickLookSource::Desktop, "note.md"),
            "index.html?ql_source=desktop&ql_target=note.md"
        );
    }

    #[test]
    fn desktop_quick_look_source_marks_items_and_isolates_from_shelf() {
        let state = QuickLookState::default();
        let desktop_path = r"C:\Users\Demo\Desktop\desktophub_lite.html";
        state
            .set_entry_for(
                QUICK_LOOK_DESKTOP_LABEL,
                QuickLookSource::Desktop,
                desktop_path.into(),
            )
            .unwrap();
        state
            .set_entry_for(QUICK_LOOK_LABEL, QuickLookSource::Shelf, "shelf-id-1".into())
            .unwrap();

        assert_eq!(state.source_for(QUICK_LOOK_DESKTOP_LABEL), QuickLookSource::Desktop);
        assert_eq!(
            state.target_for(QUICK_LOOK_DESKTOP_LABEL).as_deref(),
            Some(desktop_path)
        );
        assert_eq!(state.source_for(QUICK_LOOK_LABEL), QuickLookSource::Shelf);
        assert_eq!(state.target_for(QUICK_LOOK_LABEL).as_deref(), Some("shelf-id-1"));

        let converted = crate::desktop_files::desktop_items_to_shelf_items(vec![
            crate::desktop_files::DesktopFileItem {
                name: "desktophub_lite.html".into(),
                path: desktop_path.into(),
                ext: "html".into(),
                size: 128,
                modified_ms: 1,
                is_dir: false,
                preview_kind: "text".into(),
            },
        ]);
        let serialized = serde_json::to_value(&converted).unwrap();
        assert_eq!(serialized[0]["source"], "desktop");
        assert_eq!(serialized[0]["id"], desktop_path);
        assert_eq!(serialized[0]["path"], desktop_path);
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