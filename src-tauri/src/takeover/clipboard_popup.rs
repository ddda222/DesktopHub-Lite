//! `Win+V` 独立剪贴板副窗后端控制器：
//! - 维护呼出瞬间记录的原前台窗口句柄 `PREV_HWND`；
//! - 基于当前光标位置与目标显示器工作区智能翻转贴靠（~404×504px），永不越界或被任务栏遮挡；
//! - 选中条目后在独立后台线程恢复原前台焦点并发送带 `OURS_EXTRA_INFO` 标记的 `Ctrl+V` 回贴。

use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition};

pub const CLIPBOARD_POPUP_OPENED_EVENT: &str = "clipboard-popup-opened";
pub const CLIPBOARD_POPUP_LOGICAL_W: f64 = 420.0;
pub const CLIPBOARD_POPUP_LOGICAL_H: f64 = 520.0;

static PREV_HWND: AtomicIsize = AtomicIsize::new(0);
static PINNED: AtomicBool = AtomicBool::new(false);
static DRAGGING: AtomicBool = AtomicBool::new(false);
static DRAG_ENDED_AT_MS: AtomicU64 = AtomicU64::new(0);
static SHOWN_AT_MS: AtomicU64 = AtomicU64::new(0);
static PREWARM_SUSPEND_GEN: AtomicU64 = AtomicU64::new(0);
static POPUP_GATE: OnceLock<Mutex<()>> = OnceLock::new();

/// 预热隐藏副窗完成前端水合后自动执行 `SetIsVisible(false) + TrySuspend()` 的延迟毫秒数。
const PREWARM_SUSPEND_DELAY_MS: u64 = 2500;

/// 纯函数：判定预热完成后的延迟挂起任务是否仍应执行（期间未呼出、窗口仍隐藏且应用仍在运行）。
pub(crate) fn should_suspend_after_prewarm(
    expected_gen: u64,
    current_gen: u64,
    visible: bool,
    running: bool,
) -> bool {
    running && !visible && expected_gen == current_gen
}

/// 纯函数：判断当前失焦事件是否应被忽略（固定态、原生拖动中、拖动刚结束或刚打开）。
pub(crate) fn should_ignore_blur(
    pinned: bool,
    dragging: bool,
    in_selftest: bool,
    now_ms: u64,
    shown_at_ms: u64,
    drag_ended_at_ms: u64,
) -> bool {
    pinned
        || dragging
        || in_selftest
        || now_ms.saturating_sub(shown_at_ms) < 260
        || (drag_ended_at_ms > 0 && now_ms.saturating_sub(drag_ended_at_ms) < 260)
}

/// 由 Win32 原生模态拖动消息（`WM_ENTERSIZEMOVE` / `WM_EXITSIZEMOVE`）同步更新拖动状态，
/// 防止未固定窗口在拖动期间或松手瞬间因失焦误隐藏。
pub fn set_native_dragging(dragging: bool) {
    let was = DRAGGING.swap(dragging, Ordering::SeqCst);
    if !dragging && was {
        DRAG_ENDED_AT_MS.store(now_ms(), Ordering::SeqCst);
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardPopupOpenedPayload {
    pub prev_hwnd: isize,
    pub pinned: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardPopupActionRequest {
    /// 操作类型：`clip`（历史条目 ID）/ `snippet`（短语 ID）/ `text`（纯文本）。
    pub kind: String,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub snippet_field: Option<String>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn popup_gate() -> &'static Mutex<()> {
    POPUP_GATE.get_or_init(|| Mutex::new(()))
}

/// 纯函数：根据光标物理坐标、副窗物理尺寸与显示器工作区 `(left, top, right, bottom)` 计算不越界的贴靠坐标。
/// 优先放在光标右下方轻偏移；触及右边或底边时自动向左上翻转并 clamp 到工作区安全边距内。
pub fn compute_clipboard_popup_position(
    cursor: (i32, i32),
    popup_px: (i32, i32),
    work: (i32, i32, i32, i32),
    offset_px: i32,
    margin_px: i32,
) -> (i32, i32) {
    let (cx, cy) = cursor;
    let (pw, ph) = (popup_px.0.max(1), popup_px.1.max(1));
    let (wl, wt, wr, wb) = work;
    let margin = margin_px.max(0);
    let offset = offset_px.max(0);

    let min_x = wl.saturating_add(margin);
    let max_x = wr.saturating_sub(margin).saturating_sub(pw).max(min_x);
    let min_y = wt.saturating_add(margin);
    let max_y = wb.saturating_sub(margin).saturating_sub(ph).max(min_y);

    let raw_x = if cx.saturating_add(offset).saturating_add(pw) <= wr.saturating_sub(margin) {
        cx.saturating_add(offset)
    } else {
        cx.saturating_sub(offset).saturating_sub(pw)
    };

    let raw_y = if cy.saturating_add(offset).saturating_add(ph) <= wb.saturating_sub(margin) {
        cy.saturating_add(offset)
    } else {
        cy.saturating_sub(offset).saturating_sub(ph)
    };

    (raw_x.clamp(min_x, max_x), raw_y.clamp(min_y, max_y))
}

#[cfg(windows)]
fn is_external_valid_hwnd(raw: isize) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Threading::GetCurrentProcessId;
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowThreadProcessId, IsWindow};
    if raw == 0 {
        return false;
    }
    let hwnd = HWND(raw as *mut std::ffi::c_void);
    unsafe {
        if !IsWindow(Some(hwnd)).as_bool() {
            return false;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        pid != 0 && pid != GetCurrentProcessId()
    }
}

#[cfg(not(windows))]
fn is_external_valid_hwnd(_raw: isize) -> bool {
    false
}

#[cfg(windows)]
fn cursor_and_work_area() -> ((i32, i32), (i32, i32, i32, i32), f64) {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, GetWindowRect};

    #[link(name = "user32")]
    extern "system" {
        fn GetDpiForSystem() -> u32;
    }

    let mut pt = POINT::default();
    let _ = unsafe { GetCursorPos(&mut pt) };
    let monitor = unsafe { MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST) };
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    let work = if unsafe { GetMonitorInfoW(monitor, &mut info).as_bool() } {
        (
            info.rcWork.left,
            info.rcWork.top,
            info.rcWork.right,
            info.rcWork.bottom,
        )
    } else {
        let mut r = windows::Win32::Foundation::RECT::default();
        let _ = unsafe {
            GetWindowRect(
                windows::Win32::UI::WindowsAndMessaging::GetDesktopWindow(),
                &mut r,
            )
        };
        (r.left, r.top, r.right.max(1280), r.bottom.max(720))
    };

    let scale = unsafe {
        let dpi = GetDpiForSystem();
        if dpi > 0 {
            f64::from(dpi) / 96.0
        } else {
            1.0
        }
    };
    ((pt.x, pt.y), work, scale)
}

#[cfg(not(windows))]
fn cursor_and_work_area() -> ((i32, i32), (i32, i32, i32, i32), f64) {
    ((400, 300), (0, 0, 1920, 1080), 1.0)
}

/// 可靠恢复指定原生窗口至前台（兼容最小化窗口、子对话框及管理员窗口）。
#[cfg(windows)]
pub(crate) fn focus_hwnd_reliable(raw: isize) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows::Win32::UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, BringWindowToTop, GetForegroundWindow, GetLastActivePopup,
        GetWindowThreadProcessId, IsIconic, IsWindow, PeekMessageW, SetForegroundWindow,
        ShowWindowAsync, SwitchToThisWindow, ASFW_ANY, MSG, PM_NOREMOVE, SW_RESTORE,
    };

    if raw == 0 {
        return;
    }
    let root = HWND(raw as *mut std::ffi::c_void);
    unsafe {
        if !IsWindow(Some(root)).as_bool() {
            return;
        }
        // 确保后台工作线程已初始化 Win32 消息队列，否则 AttachThreadInput 可能静默失败
        let mut msg = MSG::default();
        let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE);
        let _ = AllowSetForegroundWindow(ASFW_ANY);
        if IsIconic(root).as_bool() && !ShowWindowAsync(root, SW_RESTORE).as_bool() {
            SwitchToThisWindow(root, true);
        }
        let target = {
            let popup = GetLastActivePopup(root);
            if !popup.0.is_null() && IsWindow(Some(popup)).as_bool() {
                popup
            } else {
                root
            }
        };
        let fg = GetForegroundWindow();
        let fg_tid = if fg.0.is_null() {
            0
        } else {
            GetWindowThreadProcessId(fg, None)
        };
        let target_tid = GetWindowThreadProcessId(target, None);
        let cur_tid = GetCurrentThreadId();
        let attach_fg = fg_tid != 0 && fg_tid != cur_tid;
        let attach_target = target_tid != 0 && target_tid != cur_tid && target_tid != fg_tid;
        if attach_fg {
            let _ = AttachThreadInput(cur_tid, fg_tid, true);
        }
        if attach_target {
            let _ = AttachThreadInput(cur_tid, target_tid, true);
        }
        let _ = BringWindowToTop(target);
        if !SetForegroundWindow(target).as_bool() {
            SwitchToThisWindow(target, true);
        }
        if attach_target {
            let _ = AttachThreadInput(cur_tid, target_tid, false);
        }
        if attach_fg {
            let _ = AttachThreadInput(cur_tid, fg_tid, false);
        }
    }
}

#[cfg(not(windows))]
pub(crate) fn focus_hwnd_reliable(_raw: isize) {}

/// 等待物理修饰键（Win/Alt/Shift）松开，避免注入 `Ctrl+V` 时误合成 `Win+Ctrl+V` 或卡键。
#[cfg(windows)]
fn wait_for_modifiers_released(max_ms: u64) {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    const CHECK_KEYS: [i32; 7] = [0x5B, 0x5C, 0x12, 0xA4, 0xA5, 0x10, 0xA0];
    let started = std::time::Instant::now();
    let limit = Duration::from_millis(max_ms);
    while started.elapsed() < limit {
        let any_down = CHECK_KEYS
            .iter()
            .any(|&vk| unsafe { GetAsyncKeyState(vk) < 0 });
        if !any_down {
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(not(windows))]
fn wait_for_modifiers_released(_max_ms: u64) {}

/// 原子注入带 `OURS_EXTRA_INFO` 标记的 `Ctrl Down → V Down → V Up → Ctrl Up`。
#[cfg(windows)]
fn send_ctrl_v_input() {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY,
    };
    let make = |vk: u16, up: bool| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: VIRTUAL_KEY(vk),
                dwFlags: if up {
                    KEYEVENTF_KEYUP
                } else {
                    Default::default()
                },
                dwExtraInfo: super::keys::OURS_EXTRA_INFO,
                ..Default::default()
            },
        },
    };
    let seq = [
        make(0xA2, false), // VK_LCONTROL down
        make(0x56, false), // 'V' down
        make(0x56, true),  // 'V' up
        make(0xA2, true),  // VK_LCONTROL up
    ];
    unsafe {
        let _ = SendInput(&seq, std::mem::size_of::<INPUT>() as i32);
    }
}

#[cfg(not(windows))]
fn send_ctrl_v_input() {}

/// 在后台线程静默预热创建隐藏 `clipboard-popup` 副窗，确保首次 `Win+V` 0ms 瞬开；
/// 水合完成后自动调用 `SetIsVisible(false) + TrySuspend()` 冻结渲染进程，避免后台常驻耗电。
pub fn prewarm(app: &AppHandle) {
    let created_hidden = {
        let _guard = popup_gate().lock().unwrap_or_else(|e| e.into_inner());
        let existed = app
            .get_webview_window(crate::windows::CLIPBOARD_POPUP)
            .is_some();
        if let Err(err) = crate::windows::ensure_clipboard_popup(app) {
            crate::log_warn!("预热剪贴板副窗失败：{err}");
            return;
        }
        !existed
    };
    if !created_hidden {
        return;
    }
    let expected_gen = PREWARM_SUSPEND_GEN.fetch_add(1, Ordering::SeqCst).wrapping_add(1);
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(PREWARM_SUSPEND_DELAY_MS)).await;
        let running = handle
            .try_state::<crate::AppState>()
            .map(|s| s.running.load(Ordering::Relaxed))
            .unwrap_or(false);
        let visible = crate::windows::is_window_visible_fast(&handle, crate::windows::CLIPBOARD_POPUP);
        if !should_suspend_after_prewarm(
            expected_gen,
            PREWARM_SUSPEND_GEN.load(Ordering::SeqCst),
            visible,
            running,
        ) {
            return;
        }
        if let Some(window) = handle.get_webview_window(crate::windows::CLIPBOARD_POPUP) {
            crate::windows::suspend_hidden_webview(&window);
        }
    });
}

/// 关闭 `Win+V` 接管开关时销毁隐藏副窗以释放 WebView2 内存。
pub fn destroy_if_exists(app: &AppHandle) {
    PINNED.store(false, Ordering::SeqCst);
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window(crate::windows::CLIPBOARD_POPUP) {
            let _ = window.hide();
            let _ = window.destroy();
        }
    });
}

/// 响应 `Win+V` 钩子热键开/关切换。
pub fn handle_hotkey_toggle(app: &AppHandle, captured_hwnd: isize) {
    if crate::windows::is_window_visible_fast(app, crate::windows::CLIPBOARD_POPUP) {
        hide_inner(app, true);
        return;
    }
    if is_external_valid_hwnd(captured_hwnd) {
        PREV_HWND.store(captured_hwnd, Ordering::SeqCst);
    }
    if let Err(err) = show_inner(app) {
        crate::log_warn!("呼出剪贴板副窗失败：{err}");
    }
}

fn show_inner(app: &AppHandle) -> Result<(), String> {
    PREWARM_SUSPEND_GEN.fetch_add(1, Ordering::SeqCst);
    let _guard = popup_gate().lock().unwrap_or_else(|e| e.into_inner());
    let window = crate::windows::ensure_clipboard_popup(app)?;
    let _ = crate::capture_privacy::sync_new_window(app, &window);

    let (cursor, work, fallback_scale) = cursor_and_work_area();
    let scale = window.scale_factor().unwrap_or(fallback_scale);
    let safe_scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let popup_px = (
        (CLIPBOARD_POPUP_LOGICAL_W * safe_scale).round() as i32,
        (CLIPBOARD_POPUP_LOGICAL_H * safe_scale).round() as i32,
    );
    let offset_px = (12.0 * safe_scale).round() as i32;
    let margin_px = (8.0 * safe_scale).round() as i32;
    let (x, y) = compute_clipboard_popup_position(cursor, popup_px, work, offset_px, margin_px);

    let _ = window.set_position(tauri::Position::Physical(PhysicalPosition::new(x, y)));
    crate::windows::resume_webview(&window);
    SHOWN_AT_MS.store(now_ms(), Ordering::SeqCst);
    window
        .show()
        .map_err(|e| format!("显示剪贴板副窗失败：{e}"))?;
    crate::windows::cache_window_hwnd(&window);
    crate::flush_dirty_events_for_window(app, crate::windows::CLIPBOARD_POPUP);

    #[cfg(windows)]
    if let Ok(native) = window.hwnd() {
        focus_hwnd_reliable(native.0 as isize);
    }
    let _ = window.set_focus();

    let payload = ClipboardPopupOpenedPayload {
        prev_hwnd: PREV_HWND.load(Ordering::SeqCst),
        pinned: PINNED.load(Ordering::SeqCst),
    };
    let _ = app.emit_to(
        crate::windows::CLIPBOARD_POPUP,
        CLIPBOARD_POPUP_OPENED_EVENT,
        &payload,
    );
    Ok(())
}

/// 隐藏剪贴板副窗并按需在后台异步归还焦点给 `PREV_HWND`。
pub fn hide_inner(app: &AppHandle, restore_focus: bool) {
    if let Some(window) = app.get_webview_window(crate::windows::CLIPBOARD_POPUP) {
        let _ = window.hide();
        crate::windows::suspend_hidden_webview(&window);
    }
    if restore_focus {
        let prev = PREV_HWND.load(Ordering::SeqCst);
        if is_external_valid_hwnd(prev) {
            let _ = std::thread::Builder::new()
                .name("clip-restore-focus".into())
                .spawn(move || {
                    std::thread::sleep(Duration::from_millis(16));
                    focus_hwnd_reliable(prev);
                });
        }
    }
}

/// 副窗失焦事件收口（刚打开 260ms 内、固定图钉态、拖动期间/松手瞬间或 QA 自检模式下忽略）。
pub fn on_window_blur(app: &AppHandle) {
    let in_selftest = std::env::var("DESKTOPHUB_LITE_SELFTEST").is_ok()
        || std::env::var("DESKTOPHUB_LITE_QA").is_ok();
    if should_ignore_blur(
        PINNED.load(Ordering::SeqCst),
        DRAGGING.load(Ordering::SeqCst),
        in_selftest,
        now_ms(),
        SHOWN_AT_MS.load(Ordering::SeqCst),
        DRAG_ENDED_AT_MS.load(Ordering::SeqCst),
    ) {
        return;
    }
    hide_inner(app, false);
}

fn write_request_to_clipboard(
    app: &AppHandle,
    req: &ClipboardPopupActionRequest,
) -> Result<(), String> {
    match req.kind.as_str() {
        "clip" => {
            let id = req.id.as_deref().ok_or("缺少剪贴板条目 ID")?;
            crate::clipboard_service::write_clipboard_entry_sync(app, id, None, false)
        }
        "snippet" => {
            let id = req.id.as_deref().ok_or("缺少常用短语 ID")?;
            let text =
                crate::snippets::resolve_snippet_text_by_id(app, id, false, req.snippet_field.as_deref())?;
            crate::clipboard_service::copy_plain_text_silent(&text)
        }
        "text" => {
            let text = req.text.as_deref().ok_or("缺少待复制文本")?;
            crate::clipboard_service::copy_plain_text_silent(text)
        }
        _ => Err("不支持的剪贴板操作类型".into()),
    }
}

#[tauri::command]
pub async fn open_clipboard_popup(app: AppHandle) -> Result<(), String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        {
            use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
            let fg = unsafe { GetForegroundWindow().0 as isize };
            if is_external_valid_hwnd(fg) {
                PREV_HWND.store(fg, Ordering::SeqCst);
            }
        }
        show_inner(&handle)
    })
    .await
    .map_err(|_| "打开剪贴板副窗中断".to_string())?
}

#[tauri::command]
pub fn hide_clipboard_popup(app: AppHandle, restore_focus: Option<bool>) -> Result<(), String> {
    hide_inner(&app, restore_focus.unwrap_or(true));
    Ok(())
}

#[tauri::command]
pub fn set_clipboard_popup_pinned(pinned: bool) -> bool {
    PINNED.store(pinned, Ordering::SeqCst);
    pinned
}

#[tauri::command]
pub async fn paste_clipboard_popup_item(
    app: AppHandle,
    request: ClipboardPopupActionRequest,
) -> Result<(), String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        write_request_to_clipboard(&handle, &request)?;
        let prev = PREV_HWND.load(Ordering::SeqCst);
        let should_hide = !PINNED.load(Ordering::SeqCst);
        if should_hide {
            hide_inner(&handle, false);
        }
        if is_external_valid_hwnd(prev) {
            let _ = std::thread::Builder::new()
                .name("clip-paste-send".into())
                .spawn(move || {
                    wait_for_modifiers_released(150);
                    focus_hwnd_reliable(prev);
                    std::thread::sleep(Duration::from_millis(50));
                    send_ctrl_v_input();
                });
        }
        Ok(())
    })
    .await
    .map_err(|_| "回贴剪贴板内容中断".to_string())?
}

#[tauri::command]
pub async fn copy_clipboard_popup_item(
    app: AppHandle,
    request: ClipboardPopupActionRequest,
) -> Result<(), String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        write_request_to_clipboard(&handle, &request)?;
        if !PINNED.load(Ordering::SeqCst) {
            hide_inner(&handle, true);
        }
        Ok(())
    })
    .await
    .map_err(|_| "复制剪贴板内容中断".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn popup_position_flips_and_clamps_across_quadrants_and_negative_monitors() {
        let work = (0, 0, 1920, 1040);
        let size = (404, 504);

        // 常规左上象限：落在光标右下方
        assert_eq!(
            compute_clipboard_popup_position((200, 150), size, work, 12, 8),
            (212, 162)
        );

        // 靠近右下角：自动向左上翻转且留在工作区内
        assert_eq!(
            compute_clipboard_popup_position((1880, 980), size, work, 12, 8),
            (1464, 464)
        );

        // 负坐标副屏（125% DPI 缩放等效尺寸）
        let sec_work = (-1920, -100, 0, 940);
        let scaled = (505, 630);
        let (sx, sy) = compute_clipboard_popup_position((-50, 880), scaled, sec_work, 15, 10);
        assert!(sx >= -1910 && sx + scaled.0 <= -10, "横向越界：{sx}");
        assert!(sy >= -90 && sy + scaled.1 <= 930, "纵向越界：{sy}");
        assert_eq!((sx, sy), (-570, 235));

        // 极端小屏：被钳制在 min_x / min_y
        assert_eq!(
            compute_clipboard_popup_position((10, 10), (404, 504), (0, 0, 320, 240), 12, 8),
            (8, 8)
        );
    }

    #[test]
    fn blur_is_ignored_while_dragging_or_immediately_after_drag_end() {
        // 拖动期间与松手 260ms 内必须忽略失焦
        assert!(should_ignore_blur(false, true, false, 5_000, 1_000, 0));
        assert!(should_ignore_blur(false, false, false, 5_200, 1_000, 5_000));
        // 超过保护窗且未固定、非拖动时允许正常失焦隐藏
        assert!(!should_ignore_blur(false, false, false, 5_300, 1_000, 5_000));
        // 固定态或自检态始终忽略
        assert!(should_ignore_blur(true, false, false, 5_300, 1_000, 0));
        assert!(should_ignore_blur(false, false, true, 5_300, 1_000, 0));
    }

    #[test]
    fn prewarm_suspend_guard_aborts_if_shown_or_stopped() {
        assert!(should_suspend_after_prewarm(3, 3, false, true));
        assert!(!should_suspend_after_prewarm(3, 4, false, true));
        assert!(!should_suspend_after_prewarm(3, 3, true, true));
        assert!(!should_suspend_after_prewarm(3, 3, false, false));
    }
}
