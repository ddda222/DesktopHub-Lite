//! 窗口创建、尺寸与位置。
//!
//! 多窗口是点击穿透的前提：透明窗口的透明区域同样会拦截鼠标，
//! 所以图标条窗口必须刚好等于图标条本身的大小；
//! 剪贴板 / 翻译 / 分类 / 溢出这些弹层各放在独立的 `pop` 窗口里，
//! 设置放在独立的 `settings` 窗口里。
//! 任何窗口都不做「全屏透明覆盖」，否则桌面会被整块挡住。

use std::sync::{Mutex, OnceLock, atomic::{AtomicBool, Ordering}};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

use crate::storage::Store;

pub const BAR: &str = "bar";
pub const POP: &str = "pop";
pub const SETTINGS: &str = "settings";
pub const TRANSLATION: &str = "translation";

pub const WINDOW_STATE_FILE: &str = "window-state.json";

/// 弹层与图标条之间的间距（逻辑像素）。
const POP_GAP: f64 = 10.0;
/// 图标条离工作区边缘的默认距离（逻辑像素）。
const SETTINGS_SIZE: (f64, f64) = (760.0, 600.0);
/// 贴顶形态（notch / split）拖回屏幕顶沿时的顶边磁吸阈值（逻辑像素）。
pub const TOP_DOCK_SNAP_LOGICAL: f64 = 24.0;
/// 拖回屏幕顶沿且接近默认停靠横坐标时的水平归锚阈值（逻辑像素）。
pub const ANCHOR_X_SNAP_LOGICAL: f64 = 36.0;

#[cfg(windows)]
static BAR_GUARD_APP: OnceLock<AppHandle> = OnceLock::new();

/// 判断灵动岛形态是否属于默认严丝合缝贴紧屏幕顶边（0px 缝隙）的形态。
pub fn is_top_docked_shape(shape: &str) -> bool {
    matches!(shape, "notch" | "split")
}

/// 拖动过程中实时计算的顶边物理纵坐标：
/// - 贴顶形态（notch / split）进入顶边磁吸区或推过顶沿时直接吸附到 `work_top`（0px 缝隙）；
/// - 悬浮形态（floating）仅阻止越过 `work_top` 被裁切，保持原有自由拖放与悬浮边距。
pub fn snap_moving_bar_top(top: i32, work_top: i32, scale: f64, docked_top: bool) -> i32 {
    let safe_scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    if docked_top {
        let snap_px = (TOP_DOCK_SNAP_LOGICAL * safe_scale).round() as i32;
        if top <= work_top.saturating_add(snap_px) {
            return work_top;
        }
    } else if top < work_top {
        return work_top;
    }
    top
}

/// 自由位置结算结果：包含最终物理坐标以及是否应退出自由态并恢复标准贴顶停靠。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ResolvedFreeBarPosition {
    pub x: i32,
    pub y: i32,
    pub restore_docked: bool,
}

/// 结算自由拖动后的灵动岛窗口物理位置（供松手结算与 `place_bar_inner` 双重复用）：
/// - 将 `(raw_x, raw_y)` 安全钳制在当前显示器工作区范围内；
/// - 贴顶形态（notch / split）只要进入顶边磁吸区（含推过顶沿或残留数像素缝隙），立即将 `y` 精确归零至 `work_top`；
/// - 当贴顶回归且横坐标落入默认停靠槽位磁吸区时，同步对齐 `default_x` 并标记 `restore_docked = true` 恢复原生停靠态。
#[allow(clippy::too_many_arguments)]
pub fn resolve_free_bar_position(
    raw_x: i32,
    raw_y: i32,
    target_w: i32,
    target_h: i32,
    work_area: (i32, i32, u32, u32),
    default_pos: (i32, i32),
    scale: f64,
    docked_top: bool,
) -> ResolvedFreeBarPosition {
    let safe_scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    let (ax, ay, aw, ah) = work_area;
    let max_x = ax.saturating_add((aw as i32 - target_w).max(0));
    let max_y = ay.saturating_add((ah as i32 - target_h).max(0));
    let clamped_x = raw_x.clamp(ax, max_x);
    let clamped_y = raw_y.clamp(ay, max_y);
    let top_snap_px = (TOP_DOCK_SNAP_LOGICAL * safe_scale).round() as i32;
    let anchor_x_snap_px = (ANCHOR_X_SNAP_LOGICAL * safe_scale).round() as i32;
    let near_top = raw_y <= ay.saturating_add(top_snap_px);
    let near_default_x = clamped_x.saturating_sub(default_pos.0).abs() <= anchor_x_snap_px;

    if docked_top && near_top {
        if near_default_x {
            return ResolvedFreeBarPosition {
                x: default_pos.0.clamp(ax, max_x),
                y: ay,
                restore_docked: true,
            };
        }
        return ResolvedFreeBarPosition {
            x: clamped_x,
            y: ay,
            restore_docked: false,
        };
    }

    if !docked_top && near_top && near_default_x {
        return ResolvedFreeBarPosition {
            x: default_pos.0.clamp(ax, max_x),
            y: default_pos.1.clamp(ay, max_y),
            restore_docked: true,
        };
    }

    ResolvedFreeBarPosition {
        x: clamped_x,
        y: clamped_y,
        restore_docked: false,
    }
}


#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub bar_x: Option<i32>,
    pub bar_y: Option<i32>,
}

/// 灵动岛主面板和胶囊导航的可见轮廓（逻辑像素）。空列表沿用旧版热区。
#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct BarRegion {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
}

pub struct WindowsHandle {
    state: Mutex<WindowState>,
    /// 用户本轮拖动后，开合沿用当前窗口中心，不再按顶部停靠重新定位。
    bar_free_position: AtomicBool,
    /// Win32 原生模态拖动循环（WM_ENTERSIZEMOVE..WM_EXITSIZEMOVE）是否正在进行。
    bar_native_dragging: AtomicBool,
    /// 外部文件是否正拖入悬停在灵动岛主窗上（用于挂起光标避让与全屏自动收起）。
    bar_file_drag_active: AtomicBool,
    /// 文件中转站是否正在向外部应用执行原生 OLE 拖出（用于拒绝自身窗口误接收自拖文件）。
    bar_shelf_dragging_out: AtomicBool,
    bar_size: Mutex<(f64, f64)>,
    bar_regions: Mutex<Vec<BarRegion>>,
    bar_regions_changed: Mutex<bool>,
    bar_regions_expanded: Mutex<bool>,
    pop_size: Mutex<(f64, f64)>,
    /// 弹层相对图标条的水平对齐：center / left / right
    pop_align: Mutex<String>,
    /// 弹层窗口显示的时刻。刚显示时系统会给它一次焦点，
    /// 之后紧接着的失焦并不代表用户点了别处，需要忽略这一小段。
    pop_shown_at: Mutex<Option<Instant>>,
    /// 灵动岛最近一次展开的时刻，用于忽略展开瞬间系统偶发的焦点抖动。
    bar_expanded_at: Mutex<Option<Instant>>,
    /// 最近一次「因失焦自动收起」的时刻与弹层名。
    /// 点图标条上同一个按钮想收起时，焦点先离开弹层触发自动收起，
    /// 紧接着这次点击又会被当成「打开」，需要用这个记录消掉重复打开。
    last_auto_close: Mutex<Option<(Instant, String)>>,
}

/// 判断新旧 HRGN 区域变化是否暴露了旧区域之外的新像素（含等面积水平平移），
/// 仅当新区域完全被旧区域包含（纯收缩）时才跳过重绘以消除收缩尾帧闪烁。
pub(crate) fn regions_need_redraw(prev: &[BarRegion], next: &[BarRegion]) -> bool {
    if next.is_empty() {
        return true;
    }
    if prev.is_empty() {
        return false;
    }
    const EPS: f64 = 0.5;
    next.iter().any(|nr| {
        let nr_right = nr.x + nr.width;
        let nr_bottom = nr.y + nr.height;
        !prev.iter().any(|pr| {
            pr.x <= nr.x + EPS
                && pr.y <= nr.y + EPS
                && pr.x + pr.width >= nr_right - EPS
                && pr.y + pr.height >= nr_bottom - EPS
        })
    })
}

impl WindowsHandle {
    pub fn new(state: WindowState) -> Self {
        Self {
            state: Mutex::new(state),
            bar_free_position: AtomicBool::new(false),
            bar_native_dragging: AtomicBool::new(false),
            bar_file_drag_active: AtomicBool::new(false),
            bar_shelf_dragging_out: AtomicBool::new(false),
            bar_size: Mutex::new((140.0, 14.0)),
            bar_regions: Mutex::new(Vec::new()),
            bar_regions_changed: Mutex::new(false),
            bar_regions_expanded: Mutex::new(false),
            pop_size: Mutex::new((384.0, 480.0)),
            pop_align: Mutex::new("center".to_string()),
            pop_shown_at: Mutex::new(None),
            bar_expanded_at: Mutex::new(None),
            last_auto_close: Mutex::new(None),
        }
    }

    /// 记录「因失焦自动收起」，供随后的点击判断是否属于同一次收起动作。
    pub fn mark_auto_closed(&self, panel: &str) {
        *self.last_auto_close.lock().unwrap_or_else(|e| e.into_inner()) =
            Some((Instant::now(), panel.to_string()));
    }

    /// 取走并清空自动收起记录；超过 600ms 视为过期。
    pub fn take_auto_closed(&self, panel: &str) -> bool {
        let mut guard = self.last_auto_close.lock().unwrap_or_else(|e| e.into_inner());
        match guard.as_ref() {
            Some((at, name)) if name == panel && at.elapsed() < Duration::from_millis(600) => {
                *guard = None;
                true
            }
            _ => {
                *guard = None;
                false
            }
        }
    }

    /// 记录弹层刚显示的时刻，用于忽略「显示瞬间」的失焦。
    pub fn mark_pop_shown(&self) {
        *self.pop_shown_at.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
    }

    pub fn clear_pop_shown(&self) {
        *self.pop_shown_at.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    /// 弹层是否刚显示不久（此时失焦不算点击外部）。
    pub fn pop_recently_shown(&self) -> bool {
        self.pop_shown_at
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .map(|at| at.elapsed() < Duration::from_millis(800))
            .unwrap_or(false)
    }

    /// 记录灵动岛主窗刚展开的时刻。
    pub fn mark_bar_expanded(&self) {
        *self.bar_expanded_at.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
    }

    /// 清除灵动岛主窗展开时刻记录。
    pub fn clear_bar_expanded(&self) {
        *self.bar_expanded_at.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    /// 灵动岛是否刚展开不久（用于忽略展开瞬间系统焦点切换抖动）。
    pub fn bar_recently_expanded(&self) -> bool {
        self.bar_expanded_at
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .map(|at| at.elapsed() < Duration::from_millis(320))
            .unwrap_or(false)
    }

    pub fn pop_align(&self) -> String {
        self.pop_align.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }


    pub fn bar_size(&self) -> (f64, f64) {
        *self.bar_size.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn set_bar_free_position(&self, free: bool) -> bool {
        self.bar_free_position.swap(free, Ordering::Relaxed)
    }

    pub fn set_bar_native_dragging(&self, dragging: bool) {
        self.bar_native_dragging.store(dragging, Ordering::Relaxed);
    }

    pub fn is_bar_native_dragging(&self) -> bool {
        self.bar_native_dragging.load(Ordering::Relaxed)
    }

    pub fn set_bar_file_drag_active(&self, active: bool) {
        self.bar_file_drag_active.store(active, Ordering::Relaxed);
    }

    pub fn is_bar_file_drag_active(&self) -> bool {
        self.bar_file_drag_active.load(Ordering::Relaxed)
    }

    pub fn set_bar_shelf_dragging_out(&self, dragging: bool) {
        self.bar_shelf_dragging_out.store(dragging, Ordering::Relaxed);
    }

    pub fn is_bar_shelf_dragging_out(&self) -> bool {
        self.bar_shelf_dragging_out.load(Ordering::Relaxed)
    }

    pub fn set_bar_size(&self, width: f64, height: f64) {
        let mut size = self.bar_size.lock().unwrap_or_else(|e| e.into_inner());
        *size = (width.max(140.0), height.max(14.0));
    }

    pub fn set_bar_regions(&self, regions: Vec<BarRegion>) {
        let mut current = self.bar_regions.lock().unwrap_or_else(|e| e.into_inner());
        if *current != regions {
            let needs_redraw = regions_need_redraw(&current, &regions);
            *current = regions;
            *self.bar_regions_changed.lock().unwrap_or_else(|e| e.into_inner()) = true;
            if needs_redraw {
                *self.bar_regions_expanded.lock().unwrap_or_else(|e| e.into_inner()) = true;
            }
        }
    }

    pub fn pop_size(&self) -> (f64, f64) {
        *self.pop_size.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn set_pop_size(&self, width: f64, height: f64) {
        let mut size = self.pop_size.lock().unwrap_or_else(|e| e.into_inner());
        *size = (width.max(160.0), height.max(80.0));
    }

    pub fn remember(&self, x: i32, y: i32) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.bar_x = Some(x);
        state.bar_y = Some(y);
    }

    pub fn snapshot(&self) -> WindowState {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn persist_now(&self, store: &Store) {
        let state = self.snapshot();
        if let Err(error) = store.write(WINDOW_STATE_FILE, &state) {
            crate::log_warn!("保存窗口位置失败：{error}");
        }
    }
}

/// 弹层首次显示时的默认尺寸（逻辑像素）；随后由界面量出真实尺寸再修正。

/// 当前图标条所在显示器的工作区（物理像素，已排除任务栏）。
pub fn work_area(app: &AppHandle) -> Option<(i32, i32, u32, u32)> {
    let window = app.get_webview_window(BAR)?;
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())?;
    let area = monitor.work_area();
    Some((
        area.position.x,
        area.position.y,
        area.size.width,
        area.size.height,
    ))
}

fn default_bar_position(app: &AppHandle, width: f64, height: f64) -> (i32, i32) {
    let scale = scale_of(app);
    let width = (width * scale).round() as i32;
    let _ = height;
    let (anchor, island_shape) = app.try_state::<crate::AppState>()
        .map(|state| {
            let snap = state.ui.snapshot();
            (snap.island_anchor, snap.island_shape)
        })
        .unwrap_or_else(|| ("center".into(), crate::state::ISLAND_SHAPE_FLOATING.into()));
    // 贴顶刘海（notch）与贴顶分层（split）靠左/靠右停靠时贴紧屏边（0 边距），悬浮胶囊保持 16px 边距。
    let edge_margin = if matches!(island_shape.as_str(), "notch" | "split") { 0 } else { 16 };
    match work_area(app) {
        Some((x, y, available, _)) => {
            let offset = match anchor.as_str() {
                "left" => edge_margin,
                "right" => (available as i32 - width - edge_margin).max(0),
                _ => (available as i32 - width).max(0) / 2,
            };
            (x + offset, y)
        }
        None => (200, 0),
    }
}

fn scale_of(app: &AppHandle) -> f64 {
    app.get_webview_window(BAR)
        .and_then(|w| w.scale_factor().ok())
        .unwrap_or(1.0)
}


#[cfg(windows)]
fn bar_style(style: u32) -> u32 {
    use windows::Win32::UI::WindowsAndMessaging::{
        WS_CAPTION, WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_SYSMENU, WS_THICKFRAME,
    };
    style & !(WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX).0
}

// 仅给灵动岛最外层 HWND 安装。在首次显示前处理 Tao 后续的样式重写，
// 避免系统先把渐变标题画进透明背景，等 Focused 或下一次布局才清样式；
// 同时拦截 WM_ENTERSIZEMOVE / WM_MOVING / WM_EXITSIZEMOVE 实现贴顶形态 0px 磁吸归位与拖动期避让互斥。
#[cfg(windows)]
pub fn install_bar_frame_guard(app: &AppHandle) {
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromRect, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{
        GWL_STYLE, STYLESTRUCT, WM_ENTERSIZEMOVE, WM_ERASEBKGND, WM_EXITSIZEMOVE, WM_MOVING,
        WM_NCACTIVATE, WM_NCDESTROY, WM_NCPAINT, WM_STYLECHANGING,
    };

    unsafe extern "system" fn frame_proc(
        hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM, id: usize, _: usize,
    ) -> LRESULT {
        match msg {
            WM_STYLECHANGING if wparam.0 as i32 == GWL_STYLE.0 && lparam.0 != 0 => {
                let styles = &mut *(lparam.0 as *mut STYLESTRUCT);
                styles.styleNew = bar_style(styles.styleNew);
            }
            WM_ENTERSIZEMOVE => {
                if let Some(app) = BAR_GUARD_APP.get() {
                    if let Some(state) = app.try_state::<crate::AppState>() {
                        state.windows.set_bar_native_dragging(true);
                    }
                    crate::cursor_dodge::force_reset(app);
                }
            }
            WM_MOVING if lparam.0 != 0 => {
                if let Some(app) = BAR_GUARD_APP.get() {
                    let docked_top = app
                        .try_state::<crate::AppState>()
                        .map(|s| is_top_docked_shape(&s.ui.snapshot().island_shape))
                        .unwrap_or(false);
                    let rect = &mut *(lparam.0 as *mut RECT);
                    let height = rect.bottom.saturating_sub(rect.top);
                    let scale = scale_of(app);
                    // 优先取当前拖动矩形所在显示器的工作区顶沿，兼容多屏与负坐标副屏。
                    let mut work_top = work_area(app).map(|(_, ay, _, _)| ay);
                    let monitor = MonitorFromRect(rect, MONITOR_DEFAULTTONEAREST);
                    if !monitor.0.is_null() {
                        let mut info = MONITORINFO {
                            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                            ..Default::default()
                        };
                        if GetMonitorInfoW(monitor, &mut info).as_bool() {
                            work_top = Some(info.rcWork.top);
                        }
                    }
                    if let Some(ay) = work_top {
                        let snapped_top = snap_moving_bar_top(rect.top, ay, scale, docked_top);
                        if snapped_top != rect.top {
                            rect.top = snapped_top;
                            rect.bottom = snapped_top.saturating_add(height);
                        }
                    }
                }
            }
            WM_EXITSIZEMOVE => {
                let result = DefSubclassProc(hwnd, msg, wparam, lparam);
                if let Some(app) = BAR_GUARD_APP.get() {
                    settle_bar_after_drag(app);
                }
                return result;
            }
            // 阻止系统在透明窗口扩容或重设 HRGN 时用 GDI 背景画刷擦除客户区，消除扩容瞬间的闪黑块。
            WM_ERASEBKGND => return LRESULT(1),
            WM_NCPAINT => return LRESULT(0),
            // 让 Tao 正常更新激活与焦点状态，同时要求 DefWindowProc 跳过标题重绘。
            WM_NCACTIVATE => return DefSubclassProc(hwnd, msg, wparam, LPARAM(-1)),
            WM_NCDESTROY => {
                if let Some(app) = BAR_GUARD_APP.get() {
                    if let Some(state) = app.try_state::<crate::AppState>() {
                        state.windows.set_bar_native_dragging(false);
                        state.windows.set_bar_file_drag_active(false);
                        state.windows.set_bar_shelf_dragging_out(false);
                    }
                }
                crate::bar_drop::cleanup_bar_drop_targets();
                let _ = RemoveWindowSubclass(hwnd, Some(frame_proc), id);
            }
            _ => {}
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }
    let _ = BAR_GUARD_APP.set(app.clone());
    let Some(window) = app.get_webview_window(BAR) else { return; };
    let Ok(native) = window.hwnd() else { return; };
    if !unsafe { SetWindowSubclass(HWND(native.0), Some(frame_proc), 1, 0) }.as_bool() {
        crate::log_warn!("未能安装灵动岛无边框消息处理");
    }
    enforce_bar_frameless(app);
}

/// 原生拖动结束（WM_EXITSIZEMOVE）后的归位结算：
/// - 清除原生拖动标记；
/// - 若贴顶形态落入顶边磁吸区，精确吸附至 `work_area.top`（0px 缝隙）并在回到默认槽位时恢复标准停靠态；
/// - 刷新无边框样式并唤醒方案 A 光标避让线程。
#[cfg(windows)]
fn settle_bar_after_drag(app: &AppHandle) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER,
    };
    let Some(state) = app.try_state::<crate::AppState>() else { return; };
    state.windows.set_bar_native_dragging(false);
    let Some(window) = app.get_webview_window(BAR) else {
        crate::cursor_dodge::notify(app);
        return;
    };
    if state.windows.bar_free_position.load(Ordering::Relaxed) {
        if let (Ok(position), Ok(size), Some(area)) = (
            window.outer_position(),
            window.inner_size(),
            work_area(app),
        ) {
            let scale = window.scale_factor().unwrap_or(1.0);
            let (width, height) = state.windows.bar_size();
            let default_pos = default_bar_position(app, width, height);
            let docked_top = is_top_docked_shape(&state.ui.snapshot().island_shape);
            let resolved = resolve_free_bar_position(
                position.x,
                position.y,
                size.width as i32,
                size.height as i32,
                area,
                default_pos,
                scale,
                docked_top,
            );
            if resolved.restore_docked {
                state.windows.set_bar_free_position(false);
            }
            if resolved.x != position.x || resolved.y != position.y {
                if let Ok(native) = window.hwnd() {
                    let _ = unsafe {
                        SetWindowPos(
                            HWND(native.0),
                            None,
                            resolved.x,
                            resolved.y,
                            0,
                            0,
                            SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER,
                        )
                    };
                } else {
                    let _ = window.set_position(tauri::Position::Physical(
                        PhysicalPosition::new(resolved.x, resolved.y),
                    ));
                }
                state.windows.remember(resolved.x, resolved.y);
            }
        }
    }
    enforce_bar_frameless(app);
    crate::cursor_dodge::notify(app);
}

/// 清除 HWND 在应用安装消息处理之前已有的系统装饰。
#[cfg(windows)]
pub fn enforce_bar_frameless(app: &AppHandle) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_STYLE,
        SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
    };
    let Some(window) = app.get_webview_window(BAR) else { return; };
    let Ok(native) = window.hwnd() else { return; };
    let hwnd = HWND(native.0);
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
        let frameless = bar_style(style as u32) as i32 as isize;
        // 没有变化就不触发系统重绘；保留透明、置顶、拖放和窗口可见性等其他样式。
        if frameless as u32 == style as u32 { return; }
        SetWindowLongPtrW(hwnd, GWL_STYLE, frameless);
        if GetWindowLongPtrW(hwnd, GWL_STYLE) as u32 != frameless as u32 {
            crate::log_warn!("清除灵动岛原生标题栏样式失败");
            return;
        }
        if let Err(error) = SetWindowPos(hwnd, None, 0, 0, 0, 0,
            SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER) {
            crate::log_warn!("刷新灵动岛无边框样式失败：{error}");
        }
    }
}

#[cfg(windows)]
pub fn restore_bar_region(app: &AppHandle, handle: &WindowsHandle) {
    *handle.bar_regions_changed.lock().unwrap_or_else(|e| e.into_inner()) = true;
    place_bar_inner(app, handle, true);
}

/// 恢复或计算图标条位置，并让窗口尺寸等于图标条尺寸。
pub fn place_bar(app: &AppHandle, handle: &WindowsHandle) {
    place_bar_inner(app, handle, false);
}

fn place_bar_inner(app: &AppHandle, handle: &WindowsHandle, force_redraw: bool) {
    #[cfg(windows)]
    enforce_bar_frameless(app);
    let Some(window) = app.get_webview_window(BAR) else {
        return;
    };
    let (width, height) = handle.bar_size();
    let default_pos = default_bar_position(app, width, height);
    let (mut x, mut y) = default_pos;
    let scale = window.scale_factor().unwrap_or(1.0);
    let target = PhysicalSize::new((width * scale).round() as u32, (height * scale).round() as u32);
    if handle.bar_free_position.load(Ordering::Relaxed) {
        if let (Ok(position), Ok(previous)) = (window.outer_position(), window.inner_size()) {
            let raw_x = position.x + (previous.width as i32 - target.width as i32) / 2;
            let raw_y = position.y;
            if let Some(area) = work_area(app) {
                let docked_top = app
                    .try_state::<crate::AppState>()
                    .map(|s| is_top_docked_shape(&s.ui.snapshot().island_shape))
                    .unwrap_or(false);
                let resolved = resolve_free_bar_position(
                    raw_x,
                    raw_y,
                    target.width as i32,
                    target.height as i32,
                    area,
                    default_pos,
                    scale,
                    docked_top,
                );
                x = resolved.x;
                y = resolved.y;
                if resolved.restore_docked {
                    handle.set_bar_free_position(false);
                }
            } else {
                x = raw_x;
                y = raw_y;
            }
        }
    }
    let previous_size = window.inner_size().ok();
    let growing = previous_size
        .map(|prev| target.width > prev.width || target.height > prev.height)
        .unwrap_or(false);
    let regions_changed = std::mem::take(&mut *handle.bar_regions_changed.lock().unwrap_or_else(|e| e.into_inner()));
    let regions_expanded = std::mem::take(&mut *handle.bar_regions_expanded.lock().unwrap_or_else(|e| e.into_inner()));
    let bounds_changed = previous_size != Some(target) ||
        window.outer_position().ok() != Some(PhysicalPosition::new(x, y));
    if !regions_changed && !bounds_changed { return; }

    // 位置和大小一次提交；两次系统调用会先移动旧尺寸，造成边缘跳动。
    #[cfg(windows)]
    if let Ok(native) = window.hwnd() {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::Graphics::Gdi::{CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn, RGN_OR};
        use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_NOACTIVATE, SWP_NOREDRAW, SWP_NOZORDER};
        let hwnd = HWND(native.0);
        // 扩容时延迟至 SetWindowRgn 落地再重绘，避免新扩出区域在裁切更新前暴露未绘制底色；
        // 缩容时保留正常重绘，保证下方刚露出的桌面区域即时刷新。
        let swp_flags = if growing {
            SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOREDRAW
        } else {
            SWP_NOACTIVATE | SWP_NOZORDER
        };
        // CSS 动画期间只改变轮廓，不重复发送 WM_SIZE / WM_WINDOWPOSCHANGED。
        let moved = if bounds_changed {
            unsafe { SetWindowPos(hwnd, None, x, y, target.width as i32, target.height as i32, swp_flags) }
        } else { Ok(()) };
        if moved.is_ok() {
            // 窗口尺寸变化、隐藏恢复或 HRGN 扩大时同步刷新（兼顾无动画模式即时显示）；
            // 仅收缩 HRGN 释放透明穿透区时传 false，不触发 WM_WINDOWPOSCHANGED，消除收缩尾帧闪烁。
            let redraw_rgn = bounds_changed || force_redraw || regions_expanded;
            // 收起仍保留完整热区。展开后让透明圆角外的像素不截获鼠标。
            unsafe {
                let shapes = handle.bar_regions.lock().unwrap_or_else(|e| e.into_inner()).clone();
                if height <= 15.0 { SetWindowRgn(hwnd, None, redraw_rgn); }
                else if !shapes.is_empty() {
                    let combined = CreateRectRgn(0, 0, 0, 0);
                    if !combined.0.is_null() {
                        let mut valid = true;
                        for shape in shapes {
                            let px = |value: f64| (value * scale).round() as i32;
                            // HRGN 是整数像素硬裁剪；留出两物理像素，让 WebView 的
                            // 半透明圆角边缘完整参与桌面合成，不用 HRGN 描绘可见轮廓。
                            let fringe = if shape.radius > 0.0 { 2 } else { 0 };
                            let part = CreateRoundRectRgn(px(shape.x) - fringe, px(shape.y) - fringe,
                                px(shape.x + shape.width) + 1 + fringe, px(shape.y + shape.height) + 1 + fringe,
                                px(shape.radius * 2.0) + fringe * 2, px(shape.radius * 2.0) + fringe * 2);
                            if part.0.is_null() { valid = false; break; }
                            let result = CombineRgn(Some(combined), Some(combined), Some(part), RGN_OR);
                            let _ = DeleteObject(part.into());
                            if result.0 == 0 { valid = false; break; }
                        }
                        // SetWindowRgn 成功后由系统接管 region，失败时仍由本程序释放。
                        if !valid || SetWindowRgn(hwnd, Some(combined), redraw_rgn) == 0 {
                            let _ = DeleteObject(combined.into());
                            crate::log_warn!("灵动岛可见区域更新失败");
                        }
                    }
                }
                else {
                    let curve = ((height * 0.36).clamp(10.0, 28.0) * scale).round() as i32;
                    let region = CreateRoundRectRgn(0, 0, target.width as i32 + 1, target.height as i32 + 1, curve, curve);
                    if !region.0.is_null() && SetWindowRgn(hwnd, Some(region), redraw_rgn) == 0 {
                        let _ = DeleteObject(region.into());
                    }
                }
            }
            return;
        }
    }

    let _ = window.set_size(tauri::Size::Physical(target));
    let _ = window.set_position(tauri::Position::Physical(PhysicalPosition::new(x, y)));
}

/// 把弹层放到图标条正上方（上方放不下时放到下方），并水平对齐图标条。
pub fn place_pop(app: &AppHandle, handle: &WindowsHandle) {
    let Some(pop) = app.get_webview_window(POP) else {
        return;
    };
    let Some(bar) = app.get_webview_window(BAR) else {
        return;
    };
    let Ok(bar_pos) = bar.outer_position() else {
        return;
    };
    let scale = bar.scale_factor().unwrap_or(1.0);
    let (bar_w, bar_h) = handle.bar_size();
    let (pop_w, pop_h) = handle.pop_size();
    let bar_w = (bar_w * scale).round() as i32;
    let bar_h = (bar_h * scale).round() as i32;
    let pop_w = (pop_w * scale).round() as i32;
    let pop_h = (pop_h * scale).round() as i32;
    let gap = (POP_GAP * scale).round() as i32;

    let mut x = match handle.pop_align().as_str() {
        // 分类菜单贴图标条左侧，溢出网格贴右侧，其余居中
        "left" => bar_pos.x + (POP_GAP * scale).round() as i32,
        "right" => bar_pos.x + bar_w - pop_w - (POP_GAP * scale).round() as i32,
        _ => bar_pos.x + (bar_w - pop_w) / 2,
    };
    let mut y = bar_pos.y - pop_h - gap;

    if let Some((ax, ay, aw, ah)) = work_area(app) {
        if y < ay {
            let below = bar_pos.y + bar_h + gap;
            y = if below + pop_h <= ay + ah as i32 {
                below
            } else {
                (ay + ah as i32 - pop_h).max(ay)
            };
        }
        x = x.clamp(ax, (ax + aw as i32 - pop_w).max(ax));
        y = y.clamp(ay, (ay + ah as i32 - pop_h).max(ay));
    }

    let _ = pop.set_position(tauri::Position::Physical(PhysicalPosition::new(x, y)));
}

pub fn ensure_pop(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(POP) {
        return Ok(window);
    }
    let window = WebviewWindowBuilder::new(app, POP, WebviewUrl::App("index.html".into()))
        .title("DesktopHub Lite 弹层")
        .inner_size(384.0, 480.0)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(false)
        .focused(false)
        .build()
        .map_err(|error| format!("创建弹层窗口失败：{error}"))?;
    if let Err(error) = crate::capture_privacy::sync_new_window(app, &window) {
        let _ = window.hide();
        let _ = window.destroy();
        return Err(format!("无法同步屏幕共享隐藏状态，已取消创建弹层窗口：{error}"));
    }
    Ok(window)
}

pub fn ensure_settings(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(SETTINGS) {
        return Ok(window);
    }
    let window = WebviewWindowBuilder::new(app, SETTINGS, WebviewUrl::App("index.html".into()))
        .title("DesktopHub Lite 设置")
        .disable_drag_drop_handler()
        .inner_size(SETTINGS_SIZE.0, SETTINGS_SIZE.1)
        .decorations(false)
        .transparent(false)
        .resizable(false)
        .shadow(true)
        .visible(false)
        .focused(false)
        .build()
        .map_err(|error| format!("创建设置窗口失败：{error}"))?;
    if let Err(error) = crate::capture_privacy::sync_new_window(app, &window) {
        let _ = window.hide();
        let _ = window.destroy();
        return Err(format!("无法同步屏幕共享隐藏状态，已取消打开设置窗口：{error}"));
    }
    center_window(&window, SETTINGS_SIZE);
    Ok(window)
}

#[cfg(windows)]
const DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1: u32 = 19;
#[cfg(windows)]
const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;

#[cfg(windows)]
#[link(name = "dwmapi")]
extern "system" {
    fn DwmSetWindowAttribute(
        hwnd: *mut std::ffi::c_void,
        dw_attribute: u32,
        pv_attribute: *const std::ffi::c_void,
        cb_attribute: u32,
    ) -> i32;
}

/// 读取 Windows 当前系统应用深/浅色偏好（`AppsUseLightTheme == 0` 表示深色），用于 `system` 主题原生标题栏联动。
#[cfg(windows)]
fn system_prefers_dark_titlebar() -> bool {
    use windows::core::w;
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
    let mut value: u32 = 1;
    let mut size = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
            w!("AppsUseLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some((&mut value as *mut u32).cast()),
            Some(&mut size),
        )
    };
    status.0 == 0 && value == 0
}

/// 将应用主题映射为带系统原生标题栏窗口的 Tauri 主题枚举：
/// - `light` / `crystal` 浅色主题返回 `Some(Theme::Light)`；
/// - `system` 返回 `None` 跟随系统；
/// - 其余暗色主题返回 `Some(Theme::Dark)`。
pub fn native_window_theme(theme: &str) -> Option<tauri::Theme> {
    match theme {
        crate::state::THEME_LIGHT | crate::state::THEME_CRYSTAL => Some(tauri::Theme::Light),
        crate::state::THEME_SYSTEM => None,
        _ => Some(tauri::Theme::Dark),
    }
}

/// 为单个带系统原生标题栏的窗口同步浅/深标题栏（无边框自定义窗口直接跳过，绝不干扰透明与 HRGN）。
pub fn apply_native_window_theme(window: &WebviewWindow, theme: &str) {
    if !window.is_decorated().unwrap_or(false) {
        return;
    }
    let resolved = native_window_theme(theme);
    let _ = window.set_theme(resolved);
    #[cfg(windows)]
    {
        let use_dark = match resolved {
            Some(tauri::Theme::Light) => 0_i32,
            Some(tauri::Theme::Dark) => 1_i32,
            None => i32::from(system_prefers_dark_titlebar()),
            _ => 0_i32,
        };
        if let Ok(native) = window.hwnd() {
            unsafe {
                let hr = DwmSetWindowAttribute(
                    native.0,
                    DWMWA_USE_IMMERSIVE_DARK_MODE,
                    (&use_dark as *const i32).cast(),
                    std::mem::size_of::<i32>() as u32,
                );
                if hr < 0 {
                    let _ = DwmSetWindowAttribute(
                        native.0,
                        DWMWA_USE_IMMERSIVE_DARK_MODE_BEFORE_20H1,
                        (&use_dark as *const i32).cast(),
                        std::mem::size_of::<i32>() as u32,
                    );
                }
            }
        }
    }
}

/// 跟踪灵动岛主窗口当前是否实际启用过 Windows 原生 DWM Acrylic，
/// 避免在未启用过 Acrylic 时误调 `ACCENT_DISABLED` 干扰 WebView2 透明合成层。
static BAR_ACRYLIC_ACTIVE: AtomicBool = AtomicBool::new(false);

/// 纯状态机判定：仅当准备开启 Acrylic，或此前确实开启过 Acrylic 需要关闭时，才需要调用 Win32 DWM 接口。
pub fn should_invoke_bar_acrylic(was_active: bool, next_enabled: bool) -> bool {
    next_enabled || was_active
}

/// 打包 Windows DWM Acrylic 所需的 `AABBGGRR` 颜色值（浅冷瓷白 RGB `#EEF2F6` → BGR `0x00F6_F2EE`）。
/// Windows Acrylic 在 alpha = 0 时会退化失效或发黑，因此强制钳位至 `>= 1`。
pub fn pack_acrylic_abgr(tint_alpha: u8) -> u32 {
    let safe_alpha = tint_alpha.max(1) as u32;
    (safe_alpha << 24) | 0x00F6_F2EE
}

#[cfg(windows)]
const WCA_ACCENT_POLICY: u32 = 19;
#[cfg(windows)]
const ACCENT_DISABLED: u32 = 0;
#[cfg(windows)]
const ACCENT_ENABLE_ACRYLICBLURBEHIND: u32 = 4;

#[cfg(windows)]
#[repr(C)]
struct AccentPolicy {
    accent_state: u32,
    accent_flags: u32,
    gradient_color: u32,
    animation_id: u32,
}

#[cfg(windows)]
#[repr(C)]
struct WindowCompositionAttribData {
    attrib: u32,
    pv_data: *mut std::ffi::c_void,
    cb_data: usize,
}

#[cfg(windows)]
fn apply_hwnd_acrylic_policy(
    hwnd: *mut std::ffi::c_void,
    enabled: bool,
    tint_alpha: u8,
) -> Result<(), String> {
    use windows::core::{s, w};
    use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress, LoadLibraryW};

    type SetWindowCompositionAttributeFn =
        unsafe extern "system" fn(*mut std::ffi::c_void, *mut WindowCompositionAttribData) -> i32;

    let module = unsafe { GetModuleHandleW(w!("user32.dll")) }
        .or_else(|_| unsafe { LoadLibraryW(w!("user32.dll")) })
        .map_err(|error| format!("无法加载 user32.dll：{error}"))?;

    let proc = unsafe { GetProcAddress(module, s!("SetWindowCompositionAttribute")) }
        .ok_or_else(|| "当前系统缺少 SetWindowCompositionAttribute 入口".to_string())?;

    let func: SetWindowCompositionAttributeFn = unsafe { std::mem::transmute(proc) };
    let mut policy = if enabled {
        AccentPolicy {
            accent_state: ACCENT_ENABLE_ACRYLICBLURBEHIND,
            accent_flags: 2,
            gradient_color: pack_acrylic_abgr(tint_alpha),
            animation_id: 0,
        }
    } else {
        AccentPolicy {
            accent_state: ACCENT_DISABLED,
            accent_flags: 0,
            gradient_color: 0,
            animation_id: 0,
        }
    };
    let mut data = WindowCompositionAttribData {
        attrib: WCA_ACCENT_POLICY,
        pv_data: (&mut policy as *mut AccentPolicy).cast(),
        cb_data: std::mem::size_of::<AccentPolicy>(),
    };
    let ok = unsafe { func(hwnd, &mut data) };
    if ok == 0 {
        return Err("SetWindowCompositionAttribute 调用失败".to_string());
    }
    Ok(())
}

/// 为灵动岛主窗口（`bar`）按需开启或彻底关闭 Windows 原生 DWM Acrylic 毛玻璃；
/// 若此前从未开启过 Acrylic 且本次传入 `enabled = false`，直接零调用跳过，绝不触碰 WebView2 默认透明合成层；
/// 开启后切离 `crystal` 主题或切离「系统毛玻璃」模式时立刻执行 `ACCENT_DISABLED` 零残留恢复。
pub fn apply_bar_acrylic_backdrop(app: &AppHandle, enabled: bool, tint_alpha: u8) -> Result<(), String> {
    let was_active = BAR_ACRYLIC_ACTIVE.load(Ordering::SeqCst);
    if !should_invoke_bar_acrylic(was_active, enabled) {
        return Ok(());
    }
    #[cfg(windows)]
    {
        let Some(window) = app.get_webview_window(BAR) else {
            if !enabled {
                BAR_ACRYLIC_ACTIVE.store(false, Ordering::SeqCst);
            }
            return Ok(());
        };
        let native = window.hwnd().map_err(|error| format!("获取灵动岛窗口句柄失败：{error}"))?;
        apply_hwnd_acrylic_policy(native.0, enabled, tint_alpha)?;
    }
    #[cfg(not(windows))]
    {
        let _ = (app, tint_alpha);
    }
    BAR_ACRYLIC_ACTIVE.store(enabled, Ordering::SeqCst);
    Ok(())
}

/// 前端调用入口：按流晶设置页「系统毛玻璃」模式启停灵动岛原生 DWM Acrylic（仅 `crystal` 主题调用）。
#[tauri::command]
pub fn set_bar_acrylic_backdrop(app: AppHandle, enabled: bool, tint_alpha: u8) -> Result<(), String> {
    apply_bar_acrylic_backdrop(&app, enabled, tint_alpha)
}

/// 跨窗口广播流晶光学质感与底板参数：经 Rust 宿主统一派发至全部 WebView2 窗口（灵动岛/设置/浮层等），
/// 彻底规避多独立 WebView2 下前端 `storage` 事件或直发事件偶发漏达的问题。
#[tauri::command]
pub fn broadcast_crystal_optics(app: AppHandle, payload: serde_json::Value) -> Result<(), String> {
    app.emit("crystal-optics-changed", &payload)
        .map_err(|error| format!("广播流晶光学参数失败：{error}"))
}

/// 切换主题或恢复配置后，为全部已存在的原生标题栏窗口即时同步浅/深标题栏；
/// 若目标主题非 `crystal`，同时在 Rust 端强制关闭灵动岛原生 Acrylic，确保其余 8 套主题 0 残留。
pub fn sync_all_native_window_themes(app: &AppHandle, theme: &str) {
    for window in app.webview_windows().values() {
        apply_native_window_theme(window, theme);
    }
    if theme != crate::state::THEME_CRYSTAL {
        let _ = apply_bar_acrylic_backdrop(app, false, 0);
    }
}

pub fn ensure_translation(app: &AppHandle) -> Result<WebviewWindow, String> {
    let theme = app.state::<crate::AppState>().ui.snapshot().theme;
    if let Some(window) = app.get_webview_window(TRANSLATION) {
        apply_native_window_theme(&window, &theme);
        return Ok(window);
    }
    let window = WebviewWindowBuilder::new(app, TRANSLATION, WebviewUrl::App("index.html".into()))
        .title("DesktopHub Lite 翻译")
        .theme(native_window_theme(&theme))
        .inner_size(520.0, 620.0)
        .min_inner_size(360.0, 420.0)
        .visible(false)
        .focused(false)
        .build().map_err(|error| format!("无法打开翻译窗口：{error}"))?;
    apply_native_window_theme(&window, &theme);
    if let Err(error) = crate::capture_privacy::sync_new_window(app, &window) {
        let _ = window.hide();
        let _ = window.destroy();
        return Err(format!("无法同步屏幕共享隐藏状态，已取消打开翻译窗口：{error}"));
    }
    Ok(window)
}

fn center_window(window: &WebviewWindow, size: (f64, f64)) {
    let Ok(Some(monitor)) = window.current_monitor() else {
        return;
    };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let width = (size.0 * scale).round() as i32;
    let height = (size.1 * scale).round() as i32;
    let x = area.position.x + (area.size.width as i32 - width).max(0) / 2;
    let y = area.position.y + (area.size.height as i32 - height).max(0) / 2;
    let _ = window.set_position(tauri::Position::Physical(PhysicalPosition::new(x, y)));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: f64, y: f64, width: f64, height: f64) -> BarRegion {
        BarRegion { x, y, width, height, radius: 12.0 }
    }

    #[test]
    fn regions_need_redraw_triggers_on_equal_area_horizontal_shift_and_skips_pure_shrink() {
        let base = vec![rect(240.0, 2.0, 180.0, 34.0)];
        // 方案 A 水平滑开（等面积平移）暴露旧区域外的新像素，必须触发重绘
        let shifted = vec![rect(444.0, 2.0, 180.0, 34.0)];
        assert!(regions_need_redraw(&base, &shifted));
        // 回弹包络扩大面积，必须触发重绘
        let union = vec![rect(240.0, 2.0, 384.0, 34.0)];
        assert!(regions_need_redraw(&base, &union));
        // 从完整包络纯收缩回原位胶囊，不暴露新像素，保持免重绘防尾帧闪烁
        assert!(!regions_need_redraw(&union, &base));
        // 放开整窗（空列表）必须重绘；从整窗收窄为子区域跳过重绘
        assert!(regions_need_redraw(&base, &[]));
        assert!(!regions_need_redraw(&[], &base));
    }

    #[test]
    fn top_docked_shape_snaps_back_to_zero_gap_after_dragging_away_and_returning() {
        assert!(is_top_docked_shape("notch"));
        assert!(is_top_docked_shape("split"));
        assert!(!is_top_docked_shape("floating"));

        // 100% / 150% / 200% DPI 下，贴顶形态拖回顶边磁吸区（含数像素缝隙与推过顶沿负坐标）必须精确归零至 work_top
        for (work_top, scale) in [(0, 1.0_f64), (0, 1.5_f64), (-200, 2.0_f64)] {
            let snap_edge = work_top + (TOP_DOCK_SNAP_LOGICAL * scale).round() as i32;
            assert_eq!(snap_moving_bar_top(work_top - 14, work_top, scale, true), work_top);
            assert_eq!(snap_moving_bar_top(work_top + 4, work_top, scale, true), work_top);
            assert_eq!(snap_moving_bar_top(snap_edge, work_top, scale, true), work_top);
            // 拖离磁吸区后自由移动，不强行拉回顶部
            assert_eq!(snap_moving_bar_top(snap_edge + 10, work_top, scale, true), snap_edge + 10);
            // floating 形态不强行磁吸正缝隙，仅防止推过顶沿被裁切
            assert_eq!(snap_moving_bar_top(work_top - 10, work_top, scale, false), work_top);
            assert_eq!(snap_moving_bar_top(work_top + 8, work_top, scale, false), work_top + 8);
        }

        // 2560x1440 主屏，宽避让舞台 1488x620，默认居中停靠位 (536, 0)
        let work_area = (0, 0, 2560, 1392);
        let default_pos = (536, 0);

        // 1. 贴顶形态拖离后拖回顶部居中附近（留 8px 缝隙、横偏 12px）：精确贴顶 0px 且自动恢复原生贴顶态
        let back_center = resolve_free_bar_position(548, 8, 1488, 620, work_area, default_pos, 1.0, true);
        assert_eq!(back_center, ResolvedFreeBarPosition { x: 536, y: 0, restore_docked: true });

        // 2. 贴顶形态拖回屏幕顶部但停在自定义水平位置（远离居中槽位）：y 仍严格归零 0px 缝隙，保留水平 x
        let back_custom_x = resolve_free_bar_position(120, 10, 1488, 620, work_area, default_pos, 1.0, true);
        assert_eq!(back_custom_x, ResolvedFreeBarPosition { x: 120, y: 0, restore_docked: false });

        // 3. 贴顶形态拖到屏幕中部远离顶部：保留自由坐标不误吸附
        let mid_screen = resolve_free_bar_position(400, 260, 1488, 620, work_area, default_pos, 1.0, true);
        assert_eq!(mid_screen, ResolvedFreeBarPosition { x: 400, y: 260, restore_docked: false });

        // 4. floating 形态拖到顶部自定义水平位留 10px 距顶：不强行吸顶，保持悬浮自由度
        let floating_custom = resolve_free_bar_position(120, 10, 1488, 620, work_area, default_pos, 1.0, false);
        assert_eq!(floating_custom, ResolvedFreeBarPosition { x: 120, y: 10, restore_docked: false });

        // 5. 高 DPI 150% + 负坐标副屏：拖回顶边归零至副屏 work_area.top (-180) 零舍入缝隙
        let sec_area = (-1920, -180, 1920, 1080);
        let sec_default = (-1360, -180);
        let sec_snapped = resolve_free_bar_position(-1340, -162, 800, 620, sec_area, sec_default, 1.5, true);
        assert_eq!(sec_snapped, ResolvedFreeBarPosition { x: -1360, y: -180, restore_docked: true });
    }

    #[test]
    fn native_window_theme_maps_light_crystal_system_and_dark_themes() {
        assert_eq!(native_window_theme("light"), Some(tauri::Theme::Light));
        assert_eq!(native_window_theme("crystal"), Some(tauri::Theme::Light));
        assert_eq!(native_window_theme("system"), None);
        for dark_theme in ["dark", "midnight", "mecha", "pixel", "blueprint", "neon"] {
            assert_eq!(native_window_theme(dark_theme), Some(tauri::Theme::Dark));
        }
    }

    #[test]
    fn pack_acrylic_abgr_clamps_zero_alpha_and_preserves_cool_white_bgr() {
        // alpha=0 会导致 Windows Acrylic 退化或发黑，必须强制钳位至 >= 1
        assert_eq!(pack_acrylic_abgr(0), 0x01F6_F2EE);
        assert_eq!(pack_acrylic_abgr(1), 0x01F6_F2EE);
        assert_eq!(pack_acrylic_abgr(96), 0x60F6_F2EE);
        assert_eq!(pack_acrylic_abgr(210), 0xD2F6_F2EE);
        assert_eq!(pack_acrylic_abgr(255), 0xFFF6_F2EE);
        // 未开启过 Acrylic 时传入 false 不得调用 Win32 接口；已开启时传入 false 必须调用关闭
        assert!(!should_invoke_bar_acrylic(false, false));
        assert!(should_invoke_bar_acrylic(false, true));
        assert!(should_invoke_bar_acrylic(true, true));
        assert!(should_invoke_bar_acrylic(true, false));
    }
}
