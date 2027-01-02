//! 窗口创建、尺寸与位置。
//!
//! 多窗口是点击穿透的前提：透明窗口的透明区域同样会拦截鼠标，
//! 所以图标条窗口必须刚好等于图标条本身的大小；
//! 剪贴板 / 翻译 / 分类 / 溢出这些弹层各放在独立的 `pop` 窗口里，
//! 设置放在独立的 `settings` 窗口里。
//! 任何窗口都不做「全屏透明覆盖」，否则桌面会被整块挡住。

use std::collections::{HashMap, HashSet};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};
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
pub const CLIPBOARD_POPUP: &str = "clipboard-popup";
pub const ALT_TAB_SWITCHER: &str = "alt-tab-switcher";

/// 副窗（`pop` / `settings` / `translation`）持续隐藏后自动销毁回收 WebView2 内存的延迟秒数。
pub const SECONDARY_IDLE_RECYCLE_SECS: u64 = 45;
/// 主岛 `bar` 收起进入静息后切换至低内存目标档位的防抖延迟毫秒数（避开收起动效窗口）。
pub const BAR_COLLAPSED_LOW_MEM_DELAY_MS: u64 = 450;

/// 全应用统一的 WebView2 精简浏览器参数（同 `user-data-dir` 下所有窗口必须逐字节一致）。
pub const WEBVIEW2_BROWSER_ARGS: &str = "--disable-background-networking --disable-component-update --disable-default-apps --disable-domain-reliability --disable-sync --disable-speech-api --metrics-recording-only --disk-cache-size=16777216 --media-cache-size=4194304 --num-raster-threads=1 --js-flags=--max-old-space-size=384";

pub const WINDOW_STATE_FILE: &str = "window-state.json";

/// 弹层与图标条之间的间距（逻辑像素）。
const POP_GAP: f64 = 10.0;
/// 设置窗口默认尺寸（逻辑像素：内含四周 14px 透明边距，保证内层内容框仍为宽敞 760×600）。
const SETTINGS_SIZE: (f64, f64) = (788.0, 628.0);
/// 贴顶形态（notch）拖回屏幕顶沿时的顶边磁吸阈值（逻辑像素）。
pub const TOP_DOCK_SNAP_LOGICAL: f64 = 24.0;
/// 拖回屏幕顶沿且接近默认停靠横坐标时的水平归锚阈值（逻辑像素）。
pub const ANCHOR_X_SNAP_LOGICAL: f64 = 36.0;

#[cfg(windows)]
static BAR_GUARD_APP: OnceLock<AppHandle> = OnceLock::new();
#[cfg(windows)]
static WINDOW_HWND_CACHE: OnceLock<Mutex<HashMap<String, isize>>> = OnceLock::new();
static MAIN_THREAD_ID: OnceLock<std::thread::ThreadId> = OnceLock::new();

#[cfg(windows)]
fn hwnd_cache() -> &'static Mutex<HashMap<String, isize>> {
    WINDOW_HWND_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 缓存窗口原生 HWND，供后台线程零 RPC 查询可见性，避免阻塞等待 UI 主线程。
pub fn cache_window_hwnd(window: &WebviewWindow) {
    #[cfg(windows)]
    {
        if let Ok(native) = window.hwnd() {
            if !native.0.is_null() {
                let mut cache = hwnd_cache().lock().unwrap_or_else(|e| e.into_inner());
                cache.insert(window.label().to_string(), native.0 as isize);
            }
        }
    }
    #[cfg(not(windows))]
    let _ = window;
}

/// 窗口销毁时清理缓存的原生 HWND，防止句柄复用误判。
pub fn forget_cached_hwnd(label: &str) {
    #[cfg(windows)]
    {
        let mut cache = hwnd_cache().lock().unwrap_or_else(|e| e.into_inner());
        cache.remove(label);
    }
    #[cfg(not(windows))]
    let _ = label;
}

/// 无锁原生可见性检测：Windows 优先走已缓存 HWND + `IsWindowVisible`，零主线程 RPC 阻塞。
pub fn is_window_visible_fast(app: &AppHandle, label: &str) -> bool {
    let Some(window) = app.get_webview_window(label) else {
        forget_cached_hwnd(label);
        return false;
    };
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{IsWindow, IsWindowVisible};

        let cached_raw = hwnd_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(label)
            .copied();
        if let Some(raw) = cached_raw {
            let hwnd = HWND(raw as *mut std::ffi::c_void);
            if raw != 0 && unsafe { IsWindow(Some(hwnd)) }.as_bool() {
                return unsafe { IsWindowVisible(hwnd) }.as_bool();
            }
            forget_cached_hwnd(label);
        }
        if let Ok(native) = window.hwnd() {
            if !native.0.is_null() {
                let mut cache = hwnd_cache().lock().unwrap_or_else(|e| e.into_inner());
                cache.insert(label.to_string(), native.0 as isize);
                return unsafe { IsWindowVisible(HWND(native.0)) }.as_bool();
            }
        }
        window.is_visible().unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        window.is_visible().unwrap_or(false)
    }
}

/// WebView2 子进程异常后的处置策略。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProcessFailedAction {
    LogOnly,
    ReloadWebview,
}

/// 将 WebView2 `COREWEBVIEW2_PROCESS_FAILED_KIND` 数值映射为可读名称。
pub(crate) fn process_failed_kind_name(kind: i32) -> &'static str {
    match kind {
        0 => "BrowserProcessExited",
        1 => "RenderProcessExited",
        2 => "RenderProcessUnresponsive",
        3 => "FrameRenderProcessExited",
        4 => "UtilityProcessExited",
        5 => "SandboxHelperProcessExited",
        6 => "GpuProcessExited",
        7 => "PpapiPluginProcessExited",
        8 => "PpapiBrokerProcessExited",
        9 => "UnknownProcessExited",
        _ => "Unknown",
    }
}

/// `bar` 渲染进程异常自动重载防风暴守卫（5 秒冷却，60 秒窗口内最多连续重载 3 次）。
#[derive(Default)]
pub(crate) struct ProcessFailedRecoveryGuard {
    last_reload_ms: Option<u64>,
    consecutive_reloads: u32,
}

impl ProcessFailedRecoveryGuard {
    const RELOAD_COOLDOWN_MS: u64 = 5_000;
    const RESET_WINDOW_MS: u64 = 60_000;
    const MAX_CONSECUTIVE_RELOADS: u32 = 3;

    pub(crate) fn evaluate(&mut self, kind: i32, now_ms: u64) -> ProcessFailedAction {
        // 仅对渲染进程退出/无响应触发页面恢复重载；GPU/Utility 等由 Chromium 自行拉起，避免打断用户。
        if !matches!(kind, 1 | 2 | 3) {
            return ProcessFailedAction::LogOnly;
        }
        if let Some(last) = self.last_reload_ms {
            let elapsed = now_ms.saturating_sub(last);
            if elapsed >= Self::RESET_WINDOW_MS {
                self.consecutive_reloads = 0;
            } else if elapsed < Self::RELOAD_COOLDOWN_MS {
                return ProcessFailedAction::LogOnly;
            }
        }
        if self.consecutive_reloads >= Self::MAX_CONSECUTIVE_RELOADS {
            return ProcessFailedAction::LogOnly;
        }
        self.last_reload_ms = Some(now_ms);
        self.consecutive_reloads += 1;
        ProcessFailedAction::ReloadWebview
    }
}

/// 记录 Tauri UI 主线程 ID，供所有 WebView2 动态建窗入口做防死锁校验。
pub fn register_main_thread_id(id: std::thread::ThreadId) {
    let _ = MAIN_THREAD_ID.set(id);
}

/// 纯函数：判定当前线程是否误在主线程同步构建 WebView2 窗口（防止 WebMessageReceived 重入死锁）。
pub(crate) fn check_not_main_thread_for_webview_build(
    current: std::thread::ThreadId,
    main: Option<std::thread::ThreadId>,
    label: &str,
) -> Result<(), String> {
    if main == Some(current) {
        return Err(format!(
            "禁止在主线程同步创建 WebView2 窗口（{label}），请改用异步命令或后台线程创建"
        ));
    }
    Ok(())
}

/// 守卫：在执行 `WebviewWindowBuilder::new(...).build()` 前确保当前不在 UI 主线程上。
pub fn ensure_not_main_thread_for_webview_build(label: &str) -> Result<(), String> {
    if let Err(err) = check_not_main_thread_for_webview_build(
        std::thread::current().id(),
        MAIN_THREAD_ID.get().copied(),
        label,
    ) {
        crate::log_warn!("{err}");
        return Err(err);
    }
    Ok(())
}

/// 纯函数：判定 `SetWindowSubclass` 是否必须派发回拥有 HWND 的 UI 主线程执行。
pub(crate) fn should_dispatch_subclass_to_main_thread(
    current: std::thread::ThreadId,
    main: Option<std::thread::ThreadId>,
) -> bool {
    main.is_some() && main != Some(current)
}

/// 判断灵动岛形态是否属于默认严丝合缝贴紧屏幕顶边（0px 缝隙）的形态。
pub fn is_top_docked_shape(shape: &str) -> bool {
    shape == crate::state::ISLAND_SHAPE_NOTCH
}

/// 拖动过程中实时计算的顶边物理纵坐标：
/// - 贴顶形态（notch）进入顶边磁吸区或推过顶沿时直接吸附到 `work_top`（0px 缝隙）；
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

/// 自由拖动后持久化的自定义可见轮廓锚点（物理像素）：
/// 以可见灵动岛中心横坐标 `center_x` 与窗口顶边 `y` 为基准，后续尺寸/舞台宽度变化时
/// 始终围绕该自定义中心缩放并对显示器可视工作区做 clamp，绝不闪回屏幕正中央。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CustomBarAnchor {
    pub center_x: i32,
    pub y: i32,
}

/// 窗口内部真实可见轮廓相对窗口左上角的物理像素范围 `(left, top, right, bottom)`。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VisibleBarSpan {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl VisibleBarSpan {
    pub fn full(target_w: i32, target_h: i32) -> Self {
        Self {
            left: 0,
            top: 0,
            right: target_w.max(1),
            bottom: target_h.max(1),
        }
    }

    pub fn center_offset_x(&self) -> i32 {
        (self.left.saturating_add(self.right)) / 2
    }
}

/// 根据已上报的 HRGN 区域计算窗口内部真实可见轮廓范围（物理像素）。
/// 当未上报 `regions` 时回退为整窗范围 `[0..target_w, 0..target_h]`。
pub fn visible_bar_span_px(
    regions: &[BarRegion],
    target_w: i32,
    target_h: i32,
    scale: f64,
) -> VisibleBarSpan {
    let full = VisibleBarSpan::full(target_w, target_h);
    if regions.is_empty() {
        return full;
    }
    let safe_scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for r in regions {
        if r.width > 0.0
            && r.height > 0.0
            && r.x.is_finite()
            && r.y.is_finite()
            && r.width.is_finite()
            && r.height.is_finite()
        {
            min_x = min_x.min(r.x);
            min_y = min_y.min(r.y);
            max_x = max_x.max(r.x + r.width);
            max_y = max_y.max(r.y + r.height);
        }
    }
    if !min_x.is_finite() || !max_x.is_finite() || max_x <= min_x || max_y <= min_y {
        return full;
    }
    let left = (min_x * safe_scale).floor().clamp(0.0, full.right as f64) as i32;
    let right = (max_x * safe_scale).ceil().clamp(left as f64, full.right as f64) as i32;
    let top = (min_y * safe_scale).floor().clamp(0.0, full.bottom as f64) as i32;
    let bottom = (max_y * safe_scale).ceil().clamp(top as f64, full.bottom as f64) as i32;
    if right <= left || bottom <= top {
        full
    } else {
        VisibleBarSpan { left, top, right, bottom }
    }
}

/// 结算自由拖动后的灵动岛窗口物理位置（支持基于真实可见轮廓的屏幕工作区钳制）：
/// - 透明避让舞台的左右透明翼允许探出屏外，仅钳制真实可见灵动岛轮廓留在工作区内，
///   彻底修复宽舞台下拖离中央后一松手或切页就闪回同高度屏幕正中央的 Bug；
/// - 仅当 `allow_restore_docked == true`（原生拖动松手结算）时才判定是否吸附回归默认停靠槽位；
///   普通几何刷新（`place_bar_inner`）传 `false`，严禁擅自把自定义位置重置回中央。
#[allow(clippy::too_many_arguments)]
pub fn resolve_free_bar_position_with_span(
    raw_x: i32,
    raw_y: i32,
    target_w: i32,
    target_h: i32,
    visible_span: VisibleBarSpan,
    work_area: (i32, i32, u32, u32),
    default_pos: (i32, i32),
    scale: f64,
    docked_top: bool,
    allow_restore_docked: bool,
) -> ResolvedFreeBarPosition {
    let safe_scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    let (ax, ay, aw, ah) = work_area;
    let _ = (target_w, target_h);

    // 基于可见轮廓边界做安全钳制：确保可见岛体始终完整留在工作区 [ax..ax+aw, ay..ay+ah] 内
    let min_x = ax.saturating_sub(visible_span.left);
    let max_x = ax
        .saturating_add(aw as i32)
        .saturating_sub(visible_span.right)
        .max(min_x);
    let min_y = ay.saturating_sub(visible_span.top);
    let max_y = ay
        .saturating_add(ah as i32)
        .saturating_sub(visible_span.bottom)
        .max(min_y);

    let clamped_x = raw_x.clamp(min_x, max_x);
    let clamped_y = raw_y.clamp(min_y, max_y);
    let top_snap_px = (TOP_DOCK_SNAP_LOGICAL * safe_scale).round() as i32;
    let anchor_x_snap_px = (ANCHOR_X_SNAP_LOGICAL * safe_scale).round() as i32;
    let near_top = raw_y <= ay.saturating_add(top_snap_px);
    let near_default_x = clamped_x.saturating_sub(default_pos.0).abs() <= anchor_x_snap_px;

    if docked_top && near_top {
        if allow_restore_docked && near_default_x {
            return ResolvedFreeBarPosition {
                x: default_pos.0.clamp(min_x, max_x),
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

    if allow_restore_docked && !docked_top && near_top && near_default_x {
        return ResolvedFreeBarPosition {
            x: default_pos.0.clamp(min_x, max_x),
            y: default_pos.1.clamp(min_y, max_y),
            restore_docked: true,
        };
    }

    ResolvedFreeBarPosition {
        x: clamped_x,
        y: clamped_y,
        restore_docked: false,
    }
}

/// 兼容旧签名的自由位置结算入口（仅单测使用，以整窗范围作为可见轮廓）。
#[cfg(test)]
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
    resolve_free_bar_position_with_span(
        raw_x,
        raw_y,
        target_w,
        target_h,
        VisibleBarSpan::full(target_w, target_h),
        work_area,
        default_pos,
        scale,
        docked_top,
        true,
    )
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

/// 判定指定窗口是否属于隐藏满 45 秒后可回收销毁的副窗（`bar` 与 `capture` 永不销毁）。
pub fn is_recyclable_secondary_window(label: &str) -> bool {
    matches!(label, POP | SETTINGS | TRANSLATION)
}

/// 副窗空闲回收代数控制器：隐藏时递增代数启动定时销毁，重开时递增取消旧定时器。
#[derive(Debug, Default)]
pub struct IdleRecycleTracker {
    generations: HashMap<String, u64>,
}

impl IdleRecycleTracker {
    pub fn schedule(&mut self, label: &str) -> u64 {
        let entry = self.generations.entry(label.to_string()).or_insert(0);
        *entry = entry.wrapping_add(1).max(1);
        *entry
    }

    pub fn cancel(&mut self, label: &str) -> u64 {
        let entry = self.generations.entry(label.to_string()).or_insert(0);
        *entry = entry.wrapping_add(1).max(1);
        *entry
    }

    pub fn should_destroy(&self, label: &str, expected_gen: u64, is_visible: bool) -> bool {
        if !is_recyclable_secondary_window(label) || is_visible {
            return false;
        }
        self.generations.get(label).copied() == Some(expected_gen)
    }
}

/// 纯函数：从候选 `(label, visible)` 列表中筛选本次应接收 `emit_to` 派发的目标窗口。
/// `bar` 只要存活就始终保留；非 `bar` 窗口在 `skip_hidden_non_bar == true` 时跳过隐藏窗。
#[cfg_attr(not(test), allow(dead_code))]
pub fn select_emit_targets<'a>(
    candidates: &[(&'a str, bool)],
    skip_hidden_non_bar: bool,
) -> Vec<&'a str> {
    candidates
        .iter()
        .filter(|(label, visible)| *label == BAR || !skip_hidden_non_bar || *visible)
        .map(|(label, _)| *label)
        .collect()
}

/// 仅向 `labels` 中当前实际存活的窗口调用 `emit_to`。
pub fn emit_to_existing<S: Serialize + ?Sized>(
    app: &AppHandle,
    labels: &[&str],
    event: &str,
    payload: &S,
) {
    for label in labels {
        if app.get_webview_window(label).is_some() {
            let _ = app.emit_to(*label, event, payload);
        }
    }
}

/// 向 `labels` 中的 `bar`（恒发）及当前可见的非 `bar` 窗口调用 `emit_to`；
/// 对存活但处于隐藏态的非 `bar` 窗口登记脏事件名，待下次复用显示时补推最新快照。
pub fn emit_to_visible<S: Serialize + ?Sized>(
    app: &AppHandle,
    labels: &[&str],
    event: &str,
    payload: &S,
) {
    let state = app.try_state::<crate::AppState>();
    for label in labels {
        if app.get_webview_window(label).is_none() {
            continue;
        }
        if *label == BAR || is_window_visible_fast(app, label) {
            let _ = app.emit_to(*label, event, payload);
        } else if let Some(ref s) = state {
            s.windows.mark_hidden_window_dirty(label, event);
        }
    }
}

/// 遍历当前存活窗口，仅向满足 `predicate(label, window)` 的目标调用 `emit_to`。
pub fn emit_to_matching<F, S>(app: &AppHandle, mut predicate: F, event: &str, payload: &S)
where
    F: FnMut(&str, &WebviewWindow) -> bool,
    S: Serialize + ?Sized,
{
    for (label, window) in app.webview_windows() {
        if predicate(&label, &window) {
            let _ = app.emit_to(label.as_str(), event, payload);
        }
    }
}

/// POP 弹层显示会话的失焦票据：记录代次与归属面板，丢弃跨面板切换后迟到的失焦事件。
#[derive(Debug, Default)]
struct PopFocusState {
    epoch: u64,
    ticket: Option<(u64, String)>,
}

/// 主岛 `bar` 的 WebView2 内存目标档位代数追踪器（展开切回 Normal，收起稳态切至 Low）。
#[derive(Debug, Default)]
pub(crate) struct BarMemoryTargetTracker {
    generation: u64,
    is_low: bool,
}

impl BarMemoryTargetTracker {
    /// 预约一次收起态低内存目标切换，返回本轮代次以自动取消过期任务。
    pub(crate) fn schedule_low(&mut self) -> u64 {
        self.generation = self.generation.wrapping_add(1);
        self.generation
    }

    /// 展开或聚焦时立即作废所有待执行的低内存切换；仅当当前处于低内存档位时返回 `true` 提示切回 Normal。
    pub(crate) fn cancel_and_need_normal(&mut self) -> bool {
        self.generation = self.generation.wrapping_add(1);
        if self.is_low {
            self.is_low = false;
            true
        } else {
            false
        }
    }

    /// 延迟到期时校验代次与展开状态：仍未展开且尚未处于低内存档位时返回 `true` 并记为 Low。
    pub(crate) fn should_apply_low(&mut self, expected_gen: u64, expanded: bool) -> bool {
        if expanded || self.generation != expected_gen || self.is_low {
            return false;
        }
        self.is_low = true;
        true
    }
}

pub struct WindowsHandle {
    state: Mutex<WindowState>,
    /// 用户本轮拖动后，开合沿用当前窗口中心，不再按顶部停靠重新定位。
    bar_free_position: AtomicBool,
    /// 用户自由拖动落定后的自定义可见中心水平锚点与顶边坐标。
    custom_bar_anchor: Mutex<Option<CustomBarAnchor>>,
    /// Win32 原生模态拖动循环（WM_ENTERSIZEMOVE..WM_EXITSIZEMOVE）是否正在进行。
    bar_native_dragging: AtomicBool,
    /// 外部文件是否正拖入悬停在灵动岛主窗上（用于挂起光标避让与全屏自动收起）。
    bar_file_drag_active: AtomicBool,
    /// 文件中转站是否正在向外部应用执行原生 OLE 拖出（用于拒绝自身窗口误接收自拖文件）。
    bar_shelf_dragging_out: AtomicBool,
    /// 冷启动阶段待由 `bar` 单画布接管纳米战甲粒子汇聚动画的标记。
    pending_startup_coalesce: AtomicBool,
    bar_size: Mutex<(f64, f64)>,
    bar_regions: Mutex<Vec<BarRegion>>,
    bar_regions_changed: Mutex<bool>,
    bar_regions_expanded: Mutex<bool>,
    pop_size: Mutex<(f64, f64)>,
    /// 弹层窗口显示的时刻。刚显示时系统会给它一次焦点，
    /// 之后紧接着的失焦并不代表用户点了别处，需要忽略这一小段。
    pop_shown_at: Mutex<Option<Instant>>,
    /// 灵动岛最近一次展开的时刻，用于忽略展开瞬间系统偶发的焦点抖动。
    bar_expanded_at: Mutex<Option<Instant>>,
    /// 最近一次「因失焦自动收起」的时刻与弹层名。
    /// 点图标条上同一个按钮想收起时，焦点先离开弹层触发自动收起，
    /// 紧接着这次点击又会被当成「打开」，需要用这个记录消掉重复打开。
    last_auto_close: Mutex<Option<(Instant, String)>>,
    /// POP 弹层当前显示会话的代次与归属面板，避免过期失焦误清空后来切到的面板。
    pop_focus: Mutex<PopFocusState>,
    /// 副窗空闲回收代数追踪器。
    idle_recycle: Mutex<IdleRecycleTracker>,
    /// 主岛 `bar` 收起态低内存目标档位追踪器。
    bar_mem_target: Mutex<BarMemoryTargetTracker>,
    /// 隐藏态副窗跳过的脏事件集合，待 240s 内再次显示复用时精准补推最新快照。
    hidden_dirty: Mutex<HashMap<String, HashSet<String>>>,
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
            custom_bar_anchor: Mutex::new(None),
            bar_native_dragging: AtomicBool::new(false),
            bar_file_drag_active: AtomicBool::new(false),
            bar_shelf_dragging_out: AtomicBool::new(false),
            pending_startup_coalesce: AtomicBool::new(false),
            bar_size: Mutex::new((140.0, 14.0)),
            bar_regions: Mutex::new(Vec::new()),
            bar_regions_changed: Mutex::new(false),
            bar_regions_expanded: Mutex::new(false),
            pop_size: Mutex::new((384.0, 480.0)),
            pop_shown_at: Mutex::new(None),
            bar_expanded_at: Mutex::new(None),
            last_auto_close: Mutex::new(None),
            pop_focus: Mutex::new(PopFocusState::default()),
            idle_recycle: Mutex::new(IdleRecycleTracker::default()),
            bar_mem_target: Mutex::new(BarMemoryTargetTracker::default()),
            hidden_dirty: Mutex::new(HashMap::new()),
        }
    }

    /// 预约 `bar` 收起态低内存目标切换，返回单调代次。
    pub fn schedule_bar_low_memory(&self) -> u64 {
        self.bar_mem_target
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .schedule_low()
    }

    /// 展开 `bar` 时取消待执行的低内存任务，若当前已处于低内存档位则返回 `true` 需切回 Normal。
    pub fn cancel_bar_low_memory_and_need_normal(&self) -> bool {
        self.bar_mem_target
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .cancel_and_need_normal()
    }

    /// 校验延迟任务是否仍应把 `bar` 切至低内存目标档位。
    pub fn should_apply_bar_low_memory(&self, expected_gen: u64, expanded: bool) -> bool {
        self.bar_mem_target
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .should_apply_low(expected_gen, expanded)
    }

    pub fn schedule_idle_recycle(&self, label: &str) -> u64 {
        self.idle_recycle
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .schedule(label)
    }

    pub fn cancel_idle_recycle(&self, label: &str) -> u64 {
        self.idle_recycle
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .cancel(label)
    }

    pub fn should_recycle_secondary(&self, label: &str, expected_gen: u64, is_visible: bool) -> bool {
        self.idle_recycle
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .should_destroy(label, expected_gen, is_visible)
    }

    pub fn mark_hidden_window_dirty(&self, label: &str, event: &str) {
        self.hidden_dirty
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(label.to_string())
            .or_default()
            .insert(event.to_string());
    }

    pub fn take_hidden_window_dirty(&self, label: &str) -> Vec<String> {
        self.hidden_dirty
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(label)
            .map(|set| set.into_iter().collect())
            .unwrap_or_default()
    }

    pub fn clear_hidden_window_dirty(&self, label: &str) {
        self.hidden_dirty
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(label);
    }

    /// 开始一轮新的 POP 显示会话：递增代次并把票据绑定到该面板（仅单测使用）。
    #[cfg(test)]
    pub fn begin_pop_session(&self, panel: &str) {
        let mut focus = self.pop_focus.lock().unwrap_or_else(|e| e.into_inner());
        focus.epoch = focus.epoch.wrapping_add(1);
        focus.ticket = Some((focus.epoch, panel.to_string()));
    }

    /// 结束/失效当前 POP 会话（弹层关闭或切换面板）：旧会话的延迟失焦不得再关闭新面板。
    pub fn invalidate_pop_session(&self) {
        let mut focus = self.pop_focus.lock().unwrap_or_else(|e| e.into_inner());
        focus.epoch = focus.epoch.wrapping_add(1);
        focus.ticket = None;
    }

    /// 仅当失焦票据与当前会话同代且与当前面板匹配时才允许收起，并消费票据。
    pub fn take_pop_blur_target(&self, current_panel: Option<&str>) -> Option<String> {
        let mut focus = self.pop_focus.lock().unwrap_or_else(|e| e.into_inner());
        let ticket = focus.ticket.take();
        let current = current_panel?;
        match ticket {
            Some((epoch, panel)) if epoch == focus.epoch && panel == current => Some(panel),
            _ => None,
        }
    }

    /// 判定一次 POP 失焦是否应触发自动收起：面板为空、刚显示窗口或自检模式一律忽略
    /// （且不消费票据）；其余情况交给会话票据校验，过期/跨面板的迟到失焦返回 None。
    pub fn pop_blur_close_target(
        &self,
        current_panel: Option<&str>,
        recently_shown: bool,
        selftest: bool,
    ) -> Option<String> {
        if current_panel.is_none() || recently_shown || selftest {
            return None;
        }
        self.take_pop_blur_target(current_panel)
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

    /// 设置冷启动待执行纳米战甲汇聚动画的标记。
    pub fn set_pending_startup_coalesce(&self, pending: bool) {
        self.pending_startup_coalesce.store(pending, Ordering::Relaxed);
    }

    /// 原子消费冷启动待执行纳米战甲汇聚动画的标记（确保只触发一次）。
    pub fn take_pending_startup_coalesce(&self) -> bool {
        self.pending_startup_coalesce.swap(false, Ordering::Relaxed)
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

    pub fn bar_size(&self) -> (f64, f64) {
        *self.bar_size.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn set_bar_free_position(&self, free: bool) -> bool {
        if !free {
            *self.custom_bar_anchor.lock().unwrap_or_else(|e| e.into_inner()) = None;
        }
        self.bar_free_position.swap(free, Ordering::Relaxed)
    }

    pub fn set_custom_bar_anchor(&self, anchor: Option<CustomBarAnchor>) {
        *self.custom_bar_anchor.lock().unwrap_or_else(|e| e.into_inner()) = anchor;
    }

    pub fn custom_bar_anchor(&self) -> Option<CustomBarAnchor> {
        *self.custom_bar_anchor.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn bar_regions_snapshot(&self) -> Vec<BarRegion> {
        self.bar_regions.lock().unwrap_or_else(|e| e.into_inner()).clone()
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
    // 贴顶刘海（notch）靠左/靠右停靠时贴紧屏边（0 边距），悬浮胶囊保持 16px 边距。
    let edge_margin = if island_shape == crate::state::ISLAND_SHAPE_NOTCH { 0 } else { 16 };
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
    disable_transparent_window_dwm_frame(&window);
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
            let regions = state.windows.bar_regions_snapshot();
            let span = visible_bar_span_px(&regions, size.width as i32, size.height as i32, scale);
            let resolved = resolve_free_bar_position_with_span(
                position.x,
                position.y,
                size.width as i32,
                size.height as i32,
                span,
                area,
                default_pos,
                scale,
                docked_top,
                true,
            );
            if resolved.restore_docked {
                state.windows.set_bar_free_position(false);
            } else {
                state.windows.set_custom_bar_anchor(Some(CustomBarAnchor {
                    center_x: resolved.x.saturating_add(span.center_offset_x()),
                    y: resolved.y,
                }));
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

/// 把灵动岛窗口提升到 topmost 组最前，避免其它 `WS_EX_TOPMOST` 窗口盖住面板。
/// 使用 `SWP_NOACTIVATE` 保证绝不抢焦点，也不移动/缩放窗口；不触碰几何状态与
/// `AppState` 锁，可安全地与 `sendGeometry` 并发调用。
#[cfg(windows)]
pub fn raise_bar_topmost(app: &AppHandle, reason: &str) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    };
    let Some(window) = app.get_webview_window(BAR) else { return; };
    let Ok(native) = window.hwnd() else { return; };
    if let Err(error) = unsafe {
        SetWindowPos(
            HWND(native.0),
            Some(HWND_TOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        )
    } {
        crate::log_warn!("提升灵动岛置顶层级失败（{reason}）：{error}");
    } else {
        crate::log_info!("提升灵动岛置顶层级：{reason}");
    }
}

#[cfg(not(windows))]
pub fn raise_bar_topmost(_app: &AppHandle, _reason: &str) {}

/// 前端在展开动画开始前主动置顶；悬停、点击等路径最终也会由宿主
/// `set_island_expanded` / `select_island_page_sync` 兜底置顶。
#[tauri::command]
pub fn raise_island_topmost(app: AppHandle) {
    raise_bar_topmost(&app, "frontend-expand");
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
        // 没有变化就不触发系统重绘或重写 DWM 属性；保留透明、置顶、拖放和窗口可见性等其他样式。
        if frameless as u32 == style as u32 { return; }
        SetWindowLongPtrW(hwnd, GWL_STYLE, frameless);
        if GetWindowLongPtrW(hwnd, GWL_STYLE) as u32 != frameless as u32 {
            crate::log_warn!("清除灵动岛原生标题栏样式失败");
            return;
        }
        disable_transparent_window_dwm_frame(&window);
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

/// 舞台几何上报后是否需要同步重定位已打开的弹层。
/// 即使 BAR 外框坐标未变（不触发 Moved），也必须按最新真实轮廓重新锚定。
pub(crate) fn overlays_to_relocate(panel_open: bool) -> bool {
    panel_open
}

/// 按 relocation 判定实际执行弹层重定位（可注入窗口操作，便于单测验证调用效果）。
pub(crate) fn relocate_overlays_after_bar_size_change(
    panel_open: bool,
    mut place_pop: impl FnMut(),
) {
    if overlays_to_relocate(panel_open) {
        place_pop();
    }
}

pub fn place_bar(app: &AppHandle, handle: &WindowsHandle) {
    place_bar_inner(app, handle, false);
}

fn place_bar_inner(app: &AppHandle, handle: &WindowsHandle, force_redraw: bool) {
    // 原生拖拽模态循环期间严禁由异步几何回调抢夺窗口位置，避免拖到一半闪回旧位。
    if handle.is_bar_native_dragging() {
        return;
    }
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
        let regions = handle.bar_regions_snapshot();
        let span = visible_bar_span_px(&regions, target.width as i32, target.height as i32, scale);
        let raw_opt = if let Some(anchor) = handle.custom_bar_anchor() {
            Some((anchor.center_x.saturating_sub(span.center_offset_x()), anchor.y))
        } else if let (Ok(position), Ok(previous)) = (window.outer_position(), window.inner_size()) {
            let prev_span = visible_bar_span_px(&regions, previous.width as i32, previous.height as i32, scale);
            let center_x = position.x.saturating_add(prev_span.center_offset_x());
            Some((center_x.saturating_sub(span.center_offset_x()), position.y))
        } else {
            None
        };
        if let Some((raw_x, raw_y)) = raw_opt {
            if let Some(area) = work_area(app) {
                let docked_top = app
                    .try_state::<crate::AppState>()
                    .map(|s| is_top_docked_shape(&s.ui.snapshot().island_shape))
                    .unwrap_or(false);
                // 普通几何同步阶段（切 Tab、展开/收起、列表高度变化）严禁误触 restore_docked 闪回屏幕正中央。
                let resolved = resolve_free_bar_position_with_span(
                    raw_x,
                    raw_y,
                    target.width as i32,
                    target.height as i32,
                    span,
                    area,
                    default_pos,
                    scale,
                    docked_top,
                    false,
                );
                x = resolved.x;
                y = resolved.y;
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

/// 计算弹层物理坐标（所有尺寸与坐标均为物理像素，纯函数便于单测）。
/// - `align`: left（贴左留缝）/ right（贴右留缝）/ 其余居中
/// - `placement`: below（强制下方）/ above（强制上方）/ 其余 auto（上方优先，放不下转下方）
pub fn compute_pop_position(
    bar_pos: (i32, i32),
    bar_px: (i32, i32),
    pop_px: (i32, i32),
    gap: i32,
    align: &str,
    placement: &str,
    work: Option<(i32, i32, u32, u32)>,
) -> (i32, i32) {
    let (bx, by) = bar_pos;
    let (bw, bh) = bar_px;
    let (pw, ph) = pop_px;
    let mut x = match align {
        // 分类菜单贴图标条左侧，溢出网格贴右侧，其余居中
        "left" => bx + gap,
        "right" => bx + bw - pw - gap,
        _ => bx + (bw - pw) / 2,
    };
    let above = by - ph - gap;
    let below = by + bh + gap;
    let mut y = match placement {
        "below" => below,
        "above" => above,
        _ => above,
    };

    if let Some((ax, ay, aw, ah)) = work {
        let (ax2, ay2) = (ax + aw as i32, ay + ah as i32);
        if placement != "below" && placement != "above" && y < ay {
            // auto：上方放不下就转到下方，下方也放不下则夹到工作区内。
            y = if below + ph <= ay2 {
                below
            } else {
                (ay2 - ph).max(ay)
            };
        }
        x = x.clamp(ax, (ax2 - pw).max(ax));
        y = y.clamp(ay, (ay2 - ph).max(ay));
    }
    (x, y)
}

/// 真实可见胶囊的物理矩形：返回 `(物理左上角坐标, 物理尺寸)`。
/// 已上报 HRGN regions 时取其中真实可见轮廓（排除透明避让舞台与左右透明翼）；未上报时回退整窗。
pub fn visible_bar_rect_px(
    bar_pos: (i32, i32),
    bar_size_logical: (f64, f64),
    regions: &[BarRegion],
    scale: f64,
) -> ((i32, i32), (i32, i32)) {
    let safe_scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    let target_w = (bar_size_logical.0 * safe_scale).round().max(1.0) as i32;
    let target_h = (bar_size_logical.1 * safe_scale).round().max(1.0) as i32;
    let span = visible_bar_span_px(regions, target_w, target_h, safe_scale);
    (
        (bar_pos.0.saturating_add(span.left), bar_pos.1.saturating_add(span.top)),
        ((span.right - span.left).max(1), (span.bottom - span.top).max(1)),
    )
}

/// 依据真实可见胶囊矩形计算弹层物理坐标（纯函数，便于单测）。
#[allow(clippy::too_many_arguments)]
pub fn compute_pop_position_for_bar(
    bar_origin: (i32, i32),
    bar_size_logical: (f64, f64),
    regions: &[BarRegion],
    scale: f64,
    pop_logical: (f64, f64),
    gap_logical: f64,
    align: &str,
    placement: &str,
    work: Option<(i32, i32, u32, u32)>,
) -> (i32, i32) {
    let safe_scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    let (vis_pos, vis_px) = visible_bar_rect_px(bar_origin, bar_size_logical, regions, safe_scale);
    let pop_px = (
        (pop_logical.0 * safe_scale).round() as i32,
        (pop_logical.1 * safe_scale).round() as i32,
    );
    let gap = (gap_logical * safe_scale).round() as i32;
    compute_pop_position(vis_pos, vis_px, pop_px, gap, align, placement, work)
}

/// 把弹层放到真实可见胶囊正上方（上方放不下时放到下方），并相对可见胶囊水平居中。
/// 严禁使用整块透明舞台尺寸（≥620px 高 + 透明避让翼），否则会被砸到屏幕最底端。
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
    let (x, y) = compute_pop_position_for_bar(
        (bar_pos.x, bar_pos.y),
        handle.bar_size(),
        &handle.bar_regions_snapshot(),
        scale,
        handle.pop_size(),
        POP_GAP,
        "center",
        "auto",
        work_area(app),
    );

    let _ = pop.set_position(tauri::Position::Physical(PhysicalPosition::new(x, y)));
}

/// 按需懒建 POP 弹层窗口（开机阶段不再预创建，降低驻留内存）。
/// 严禁在 UI 主线程、同步命令或事件回调内直接调用，否则会导致 Windows WebView2 死锁。
#[allow(dead_code)]
pub fn ensure_pop(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(POP) {
        crate::capture_privacy::sync_new_window(app, &window)?;
        return Ok(window);
    }
    ensure_not_main_thread_for_webview_build(POP)?;
    let window = WebviewWindowBuilder::new(app, POP, WebviewUrl::App("index.html".into()))
        .title("DesktopHub Lite 弹层")
        .additional_browser_args(WEBVIEW2_BROWSER_ARGS)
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
    apply_low_memory_target(&window);
    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    #[cfg(windows)]
    {
        disable_transparent_window_dwm_frame(&window);
        install_transparent_popup_guard(&window, false);
    }
    if let Err(error) = crate::capture_privacy::sync_new_window(app, &window) {
        let _ = window.hide();
        let _ = window.destroy();
        return Err(format!("无法同步屏幕共享隐藏状态，已取消创建弹层窗口：{error}"));
    }
    Ok(window)
}

/// 按需懒建设置窗口。
/// 严禁在 UI 主线程、同步命令或事件回调内直接调用，否则会导致 Windows WebView2 死锁。
pub fn ensure_settings(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(SETTINGS) {
        crate::capture_privacy::sync_new_window(app, &window)?;
        return Ok(window);
    }
    ensure_not_main_thread_for_webview_build(SETTINGS)?;
    let window = WebviewWindowBuilder::new(app, SETTINGS, WebviewUrl::App("index.html".into()))
        .title("DesktopHub Lite 设置")
        .additional_browser_args(WEBVIEW2_BROWSER_ARGS)
        .disable_drag_drop_handler()
        .inner_size(SETTINGS_SIZE.0, SETTINGS_SIZE.1)
        .min_inner_size(700.0, 520.0)
        .decorations(false)
        .transparent(true)
        .resizable(true)
        .shadow(false)
        .visible(false)
        .focused(false)
        .build()
        .map_err(|error| format!("创建设置窗口失败：{error}"))?;
    apply_low_memory_target(&window);
    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    #[cfg(windows)]
    {
        disable_transparent_window_dwm_frame(&window);
        install_transparent_popup_guard(&window, false);
    }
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
const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
#[cfg(windows)]
const DWMWA_BORDER_COLOR: u32 = 34;
#[cfg(windows)]
const DWMWCP_DONOTROUND: i32 = 1;
#[cfg(windows)]
const DWMWA_COLOR_NONE: u32 = 0xFFFF_FFFE;

/// 为方案 A 全透明无边框设置窗禁用 Windows 11 DWM 强制圆角裁切与 1px 系统灰边，
/// 确保墨融老鼠啃毛边与飞墨碎点直接悬空叠加于桌面之上，零方盒外框穿帮。
#[cfg(windows)]
pub(crate) fn disable_transparent_window_dwm_frame(window: &WebviewWindow) {
    if let Ok(native) = window.hwnd() {
        unsafe {
            let corner_pref = DWMWCP_DONOTROUND;
            let _ = DwmSetWindowAttribute(
                native.0,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                (&corner_pref as *const i32).cast(),
                std::mem::size_of::<i32>() as u32,
            );
            let border_none = DWMWA_COLOR_NONE;
            let _ = DwmSetWindowAttribute(
                native.0,
                DWMWA_BORDER_COLOR,
                (&border_none as *const u32).cast(),
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}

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
/// - `light` / `crystal` / `ink`（默认宣白水墨）浅色主题返回 `Some(Theme::Light)`；
/// - `system` 返回 `None` 跟随系统；
/// - 其余暗色主题返回 `Some(Theme::Dark)`。
pub fn native_window_theme(theme: &str) -> Option<tauri::Theme> {
    match theme {
        crate::state::THEME_LIGHT | crate::state::THEME_CRYSTAL | crate::state::THEME_INK => {
            Some(tauri::Theme::Light)
        }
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

/// 切换主题或恢复配置后，为全部已存在的原生标题栏窗口即时同步暗黑标题栏。
pub fn sync_all_native_window_themes(app: &AppHandle, theme: &str) {
    for window in app.webview_windows().values() {
        apply_native_window_theme(window, theme);
    }
}

/// 按需懒建独立翻译窗口。
/// 严禁在 UI 主线程、同步命令或事件回调内直接调用，否则会导致 Windows WebView2 死锁。
pub fn ensure_translation(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(TRANSLATION) {
        crate::capture_privacy::sync_new_window(app, &window)?;
        return Ok(window);
    }
    ensure_not_main_thread_for_webview_build(TRANSLATION)?;
    let window = WebviewWindowBuilder::new(app, TRANSLATION, WebviewUrl::App("index.html".into()))
        .title("DesktopHub Lite 翻译")
        .additional_browser_args(WEBVIEW2_BROWSER_ARGS)
        .decorations(false)
        .transparent(true)
        .resizable(true)
        .shadow(false)
        .inner_size(520.0, 620.0)
        .min_inner_size(360.0, 420.0)
        .visible(false)
        .focused(false)
        .build()
        .map_err(|error| format!("无法打开翻译窗口：{error}"))?;
    apply_low_memory_target(&window);
    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    #[cfg(windows)]
    {
        disable_transparent_window_dwm_frame(&window);
        install_transparent_popup_guard(&window, false);
    }
    if let Err(error) = crate::capture_privacy::sync_new_window(app, &window) {
        let _ = window.hide();
        let _ = window.destroy();
        return Err(format!("无法同步屏幕共享隐藏状态，已取消打开翻译窗口：{error}"));
    }
    center_window(&window, (520.0, 620.0));
    Ok(window)
}

/// 为无边框透明副窗安装轻量 Win32 消息守卫：
/// - 拦截 `WM_ERASEBKGND` 防止移动/缩放期间 GDI 背景擦除引发闪黑；
/// - 当 `track_clipboard_drag == true` 时跟踪原生拖动周期（`WM_ENTERSIZEMOVE` / `WM_EXITSIZEMOVE`）避免失焦误隐藏。
#[cfg(windows)]
pub(crate) fn install_transparent_popup_guard(window: &WebviewWindow, track_clipboard_drag: bool) {
    fn install_on_current_thread(window: &WebviewWindow, track_clipboard_drag: bool) {
        use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
        use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
        use windows::Win32::UI::WindowsAndMessaging::{
            WM_ENTERSIZEMOVE, WM_ERASEBKGND, WM_EXITSIZEMOVE, WM_NCDESTROY,
        };

        const SUBCLASS_ID: usize = 2;

        unsafe extern "system" fn popup_proc(
            hwnd: HWND,
            msg: u32,
            wparam: WPARAM,
            lparam: LPARAM,
            id: usize,
            dw_ref_data: usize,
        ) -> LRESULT {
            let track_drag = dw_ref_data != 0;
            match msg {
                WM_ERASEBKGND => return LRESULT(1),
                WM_ENTERSIZEMOVE if track_drag => {
                    crate::takeover::clipboard_popup::set_native_dragging(true);
                }
                WM_EXITSIZEMOVE if track_drag => {
                    crate::takeover::clipboard_popup::set_native_dragging(false);
                }
                WM_NCDESTROY => {
                    if track_drag {
                        crate::takeover::clipboard_popup::set_native_dragging(false);
                    }
                    let _ = RemoveWindowSubclass(hwnd, Some(popup_proc), id);
                }
                _ => {}
            }
            DefSubclassProc(hwnd, msg, wparam, lparam)
        }

        let Ok(native) = window.hwnd() else { return; };
        let ref_data = usize::from(track_clipboard_drag);
        if !unsafe { SetWindowSubclass(HWND(native.0), Some(popup_proc), SUBCLASS_ID, ref_data) }
            .as_bool()
        {
            crate::log_warn!("未能安装透明副窗防闪黑消息守卫（{}）", window.label());
        }
    }

    // Win32 SetWindowSubclass 必须在创建并拥有 HWND 的 UI 主线程上安装，后台线程直接调用必败。
    if should_dispatch_subclass_to_main_thread(
        std::thread::current().id(),
        MAIN_THREAD_ID.get().copied(),
    ) {
        let app = window.app_handle().clone();
        let handle = app.clone();
        let label = window.label().to_string();
        if let Err(err) = app.run_on_main_thread(move || {
            if let Some(win) = handle.get_webview_window(&label) {
                install_on_current_thread(&win, track_clipboard_drag);
            }
        }) {
            crate::log_warn!("派发透明副窗消息守卫至主线程失败（{}）：{err}", window.label());
        }
        return;
    }
    install_on_current_thread(window, track_clipboard_drag);
}

/// 按需预热或懒建 `Win+V` 独立剪贴板副窗（保持常驻隐藏实现 0ms 瞬开；关闭接管开关时由 TakeoverManager 主动销毁）。
/// 严禁在 UI 主线程、同步命令或事件回调内直接调用，否则会导致 Windows WebView2 死锁。
pub fn ensure_clipboard_popup(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(CLIPBOARD_POPUP) {
        crate::capture_privacy::sync_new_window(app, &window)?;
        return Ok(window);
    }
    ensure_not_main_thread_for_webview_build(CLIPBOARD_POPUP)?;
    let window = WebviewWindowBuilder::new(
        app,
        CLIPBOARD_POPUP,
        WebviewUrl::App("index.html".into()),
    )
    .title("DesktopHub Lite 剪贴板")
    .additional_browser_args(WEBVIEW2_BROWSER_ARGS)
    .inner_size(420.0, 520.0)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .shadow(false)
    .visible(false)
    .focused(false)
    .build()
    .map_err(|error| format!("创建剪贴板副窗失败：{error}"))?;
    apply_low_memory_target(&window);
    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    #[cfg(windows)]
    {
        disable_transparent_window_dwm_frame(&window);
        install_transparent_popup_guard(&window, true);
    }
    cache_window_hwnd(&window);
    if let Err(error) = crate::capture_privacy::sync_new_window(app, &window) {
        let _ = window.hide();
        let _ = window.destroy();
        return Err(format!(
            "无法同步屏幕共享隐藏状态，已取消创建剪贴板副窗：{error}"
        ));
    }
    Ok(window)
}

/// 按需预热或懒建 `Alt+Tab` 独立窗口切换器副窗（保持常驻隐藏实现 0ms 瞬开；关闭接管开关时由 TakeoverManager 主动销毁）。
/// 严禁在 UI 主线程、同步命令或事件回调内直接调用，否则会导致 Windows WebView2 死锁。
pub fn ensure_alt_tab_switcher(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(ALT_TAB_SWITCHER) {
        crate::capture_privacy::sync_new_window(app, &window)?;
        return Ok(window);
    }
    ensure_not_main_thread_for_webview_build(ALT_TAB_SWITCHER)?;
    let window = WebviewWindowBuilder::new(
        app,
        ALT_TAB_SWITCHER,
        WebviewUrl::App("index.html".into()),
    )
    .title("DesktopHub Lite 窗口切换")
    .additional_browser_args(WEBVIEW2_BROWSER_ARGS)
    .inner_size(816.0, 328.0)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .shadow(false)
    .visible(false)
    .focused(false)
    .build()
    .map_err(|error| format!("创建窗口切换器失败：{error}"))?;
    apply_low_memory_target(&window);
    disable_webview_default_context_menus(&window);
    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    #[cfg(windows)]
    {
        disable_transparent_window_dwm_frame(&window);
        install_transparent_popup_guard(&window, false);
    }
    cache_window_hwnd(&window);
    if let Err(error) = crate::capture_privacy::sync_new_window(app, &window) {
        let _ = window.hide();
        let _ = window.destroy();
        return Err(format!(
            "无法同步屏幕共享隐藏状态，已取消创建窗口切换器：{error}"
        ));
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

#[cfg(windows)]
mod webview2_mem {
    use core::ffi::c_void;
    use windows::core::{GUID, HRESULT, Interface};

    // IID 与虚表槽位直接取自已锁定的 webview2-com-sys 0.39.1
    const IID_ICOREWEBVIEW2_3: GUID = GUID::from_u128(0xa0d6df20_3b92_416d_aa0c_437a9c727857);
    const IID_ICOREWEBVIEW2_19: GUID = GUID::from_u128(0x6921f954_79b0_437f_a997_c85811897c68);
    const IID_TRY_SUSPEND_HANDLER: GUID = GUID::from_u128(0x00f206a7_9d17_4605_91f6_4e8e4de192e3);
    const IID_PROCESS_FAILED_HANDLER: GUID = GUID::from_u128(0x79e0aea4_990b_42d9_aa1d_0fcc2e5bc7f1);
    const IID_PROCESS_FAILED_ARGS2: GUID = GUID::from_u128(0x4dab9422_46fa_4c3e_a5d2_41d2071d3680);
    const IID_IUNKNOWN: GUID = GUID::from_u128(0x00000000_0000_0000_c000_000000000046);
    const MEMORY_USAGE_TARGET_LEVEL_NORMAL: i32 = 0;
    const MEMORY_USAGE_TARGET_LEVEL_LOW: i32 = 1;
    const S_OK: HRESULT = HRESULT(0);
    const E_NOINTERFACE: HRESULT = HRESULT(0x8000_4002u32 as i32);

    type QueryInterfaceFn =
        unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT;
    type ReleaseFn = unsafe extern "system" fn(*mut c_void) -> u32;
    type SetMemoryUsageTargetLevelFn = unsafe extern "system" fn(*mut c_void, i32) -> HRESULT;
    type TrySuspendFn = unsafe extern "system" fn(*mut c_void, *mut c_void) -> HRESULT;
    type ResumeFn = unsafe extern "system" fn(*mut c_void) -> HRESULT;
    type AddProcessFailedFn =
        unsafe extern "system" fn(*mut c_void, *mut c_void, *mut i64) -> HRESULT;
    type ReloadFn = unsafe extern "system" fn(*mut c_void) -> HRESULT;
    type GetIntArgFn = unsafe extern "system" fn(*mut c_void, *mut i32) -> HRESULT;

    static PROCESS_FAILED_GUARD: std::sync::OnceLock<std::sync::Mutex<super::ProcessFailedRecoveryGuard>> =
        std::sync::OnceLock::new();
    static PROCESS_FAILED_START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();

    #[repr(C)]
    struct ProcessFailedHandlerVtbl {
        query_interface:
            unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
        add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
        release: unsafe extern "system" fn(*mut c_void) -> u32,
        invoke: unsafe extern "system" fn(*mut c_void, *mut c_void, *mut c_void) -> HRESULT,
    }

    #[repr(C)]
    struct StaticProcessFailedHandler {
        vtbl: *const ProcessFailedHandlerVtbl,
    }

    unsafe impl Sync for StaticProcessFailedHandler {}

    unsafe extern "system" fn pf_qi(
        this: *mut c_void,
        iid: *const GUID,
        out: *mut *mut c_void,
    ) -> HRESULT {
        if out.is_null() || iid.is_null() {
            return E_NOINTERFACE;
        }
        let target = *iid;
        if target == IID_IUNKNOWN || target == IID_PROCESS_FAILED_HANDLER {
            *out = this;
            S_OK
        } else {
            *out = core::ptr::null_mut();
            E_NOINTERFACE
        }
    }

    unsafe extern "system" fn pf_add_ref(_this: *mut c_void) -> u32 {
        1
    }

    unsafe extern "system" fn pf_release(_this: *mut c_void) -> u32 {
        1
    }

    unsafe extern "system" fn pf_invoke(
        _this: *mut c_void,
        _sender: *mut c_void,
        args: *mut c_void,
    ) -> HRESULT {
        let mut kind: i32 = -1;
        let mut reason: i32 = -1;
        let mut exit_code: i32 = 0;
        if !args.is_null() {
            // ICoreWebView2ProcessFailedEventArgs::ProcessFailedKind 槽位 3
            let get_kind: GetIntArgFn = vtbl_slot(args, 3);
            let _ = get_kind(args, &mut kind);
            // ICoreWebView2ProcessFailedEventArgs2::Reason 槽位 4，ExitCode 槽位 5
            if let Some(args2) = query_interface(args, &IID_PROCESS_FAILED_ARGS2) {
                let get_reason: GetIntArgFn = vtbl_slot(args2, 4);
                let get_exit_code: GetIntArgFn = vtbl_slot(args2, 5);
                let _ = get_reason(args2, &mut reason);
                let _ = get_exit_code(args2, &mut exit_code);
                release(args2);
            }
        }
        crate::log_warn!(
            "[webview2] bar 渲染/子进程异常：kind={}({}) reason={} exit_code={}",
            kind,
            super::process_failed_kind_name(kind),
            reason,
            exit_code
        );
        let now_ms = PROCESS_FAILED_START
            .get_or_init(std::time::Instant::now)
            .elapsed()
            .as_millis() as u64;
        let action = PROCESS_FAILED_GUARD
            .get_or_init(|| std::sync::Mutex::new(super::ProcessFailedRecoveryGuard::default()))
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .evaluate(kind, now_ms);
        if action == super::ProcessFailedAction::ReloadWebview {
            if let Some(app) = super::BAR_GUARD_APP.get().cloned() {
                // 延迟投递回主线程重载，避免在 COM ProcessFailed 回调栈内重入 WebView2。
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                    let reload_app = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        if let Some(bar) = tauri::Manager::get_webview_window(&reload_app, super::BAR) {
                            let _ = bar.with_webview(|wv| unsafe {
                                let Ok(core) = wv.controller().CoreWebView2() else {
                                    return;
                                };
                                let raw = core.as_raw();
                                let reload: ReloadFn = vtbl_slot(raw, 31);
                                let _ = reload(raw);
                            });
                            crate::log_warn!("[webview2] 已触发 bar 渲染恢复重载");
                        }
                    });
                });
            }
        }
        S_OK
    }

    static PROCESS_FAILED_VTBL: ProcessFailedHandlerVtbl = ProcessFailedHandlerVtbl {
        query_interface: pf_qi,
        add_ref: pf_add_ref,
        release: pf_release,
        invoke: pf_invoke,
    };

    static PROCESS_FAILED_HANDLER: StaticProcessFailedHandler = StaticProcessFailedHandler {
        vtbl: &PROCESS_FAILED_VTBL,
    };

    #[repr(C)]
    struct TrySuspendHandlerVtbl {
        query_interface:
            unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
        add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
        release: unsafe extern "system" fn(*mut c_void) -> u32,
        invoke: unsafe extern "system" fn(*mut c_void, HRESULT, i32) -> HRESULT,
    }

    #[repr(C)]
    struct StaticNoopHandler {
        vtbl: *const TrySuspendHandlerVtbl,
    }

    unsafe impl Sync for StaticNoopHandler {}

    unsafe extern "system" fn noop_qi(
        this: *mut c_void,
        iid: *const GUID,
        out: *mut *mut c_void,
    ) -> HRESULT {
        if out.is_null() || iid.is_null() {
            return E_NOINTERFACE;
        }
        let target = *iid;
        if target == IID_IUNKNOWN || target == IID_TRY_SUSPEND_HANDLER {
            *out = this;
            S_OK
        } else {
            *out = core::ptr::null_mut();
            E_NOINTERFACE
        }
    }

    unsafe extern "system" fn noop_add_ref(_this: *mut c_void) -> u32 {
        1
    }

    unsafe extern "system" fn noop_release(_this: *mut c_void) -> u32 {
        1
    }

    unsafe extern "system" fn noop_invoke(_this: *mut c_void, _hr: HRESULT, _ok: i32) -> HRESULT {
        S_OK
    }

    static NOOP_VTBL: TrySuspendHandlerVtbl = TrySuspendHandlerVtbl {
        query_interface: noop_qi,
        add_ref: noop_add_ref,
        release: noop_release,
        invoke: noop_invoke,
    };

    static NOOP_HANDLER: StaticNoopHandler = StaticNoopHandler {
        vtbl: &NOOP_VTBL,
    };

    unsafe fn vtbl_slot<F: Copy>(obj: *mut c_void, index: usize) -> F {
        let vtbl = *(obj as *const *const usize);
        core::mem::transmute_copy(&*vtbl.add(index))
    }

    unsafe fn query_interface(obj: *mut c_void, iid: &GUID) -> Option<*mut c_void> {
        if obj.is_null() {
            return None;
        }
        let qi: QueryInterfaceFn = vtbl_slot(obj, 0);
        let mut out: *mut c_void = core::ptr::null_mut();
        if qi(obj, iid, &mut out).is_ok() && !out.is_null() {
            Some(out)
        } else {
            None
        }
    }

    unsafe fn release(obj: *mut c_void) {
        if !obj.is_null() {
            let rel: ReleaseFn = vtbl_slot(obj, 2);
            let _ = rel(obj);
        }
    }

    fn set_memory_usage_target_level(window: &tauri::WebviewWindow, level: i32) {
        let _ = window.with_webview(move |wv| unsafe {
            let Ok(core) = wv.controller().CoreWebView2() else {
                return;
            };
            let raw = core.as_raw();
            if let Some(wv19) = query_interface(raw, &IID_ICOREWEBVIEW2_19) {
                let set_level: SetMemoryUsageTargetLevelFn = vtbl_slot(wv19, 120);
                let _ = set_level(wv19, level);
                release(wv19);
            }
        });
    }

    pub fn set_low_memory(window: &tauri::WebviewWindow) {
        set_memory_usage_target_level(window, MEMORY_USAGE_TARGET_LEVEL_LOW);
    }

    pub fn set_normal_memory(window: &tauri::WebviewWindow) {
        set_memory_usage_target_level(window, MEMORY_USAGE_TARGET_LEVEL_NORMAL);
    }

    pub fn try_suspend(window: &tauri::WebviewWindow) {
        let _ = window.with_webview(|wv| unsafe {
            let controller = wv.controller();
            let _ = controller.SetIsVisible(false);
            let Ok(core) = controller.CoreWebView2() else {
                return;
            };
            let raw = core.as_raw();
            if let Some(wv3) = query_interface(raw, &IID_ICOREWEBVIEW2_3) {
                let suspend: TrySuspendFn = vtbl_slot(wv3, 68);
                let handler = (&NOOP_HANDLER as *const StaticNoopHandler) as *mut c_void;
                let _ = suspend(wv3, handler);
                release(wv3);
            }
        });
    }

    pub fn resume(window: &tauri::WebviewWindow) {
        let _ = window.with_webview(|wv| unsafe {
            let controller = wv.controller();
            let _ = controller.SetIsVisible(true);
            let Ok(core) = controller.CoreWebView2() else {
                return;
            };
            let raw = core.as_raw();
            if let Some(wv3) = query_interface(raw, &IID_ICOREWEBVIEW2_3) {
                let resume_fn: ResumeFn = vtbl_slot(wv3, 69);
                let _ = resume_fn(wv3);
                release(wv3);
            }
        });
    }

    pub fn disable_default_context_menus(window: &tauri::WebviewWindow) {
        let _ = window.with_webview(|wv| unsafe {
            let Ok(core) = wv.controller().CoreWebView2() else {
                return;
            };
            if let Ok(settings) = core.Settings() {
                let _ = settings.SetAreDefaultContextMenusEnabled(false);
            }
        });
    }

    pub fn install_process_failed_guard(window: &tauri::WebviewWindow) {
        let _ = window.with_webview(|wv| unsafe {
            let Ok(core) = wv.controller().CoreWebView2() else {
                return;
            };
            let raw = core.as_raw();
            // ICoreWebView2::add_ProcessFailed 槽位 25
            let add_pf: AddProcessFailedFn = vtbl_slot(raw, 25);
            let handler = (&PROCESS_FAILED_HANDLER as *const StaticProcessFailedHandler) as *mut c_void;
            let mut token: i64 = 0;
            let hr = add_pf(raw, handler, &mut token);
            if hr.is_err() {
                crate::log_warn!("[webview2] 注册 bar ProcessFailed 监听失败：hr=0x{:08x}", hr.0 as u32);
            }
        });
    }
}

/// 为灵动岛主窗口 `bar` 注册 WebView2 `ProcessFailed` 异常留痕与防风暴自愈重载守卫。
pub fn install_bar_process_failed_guard(window: &WebviewWindow) {
    #[cfg(windows)]
    webview2_mem::install_process_failed_guard(window);
    #[cfg(not(windows))]
    let _ = window;
}

/// 为无任何文本输入框的纯展示/切换 WebView2 窗口关闭浏览器原生默认右键菜单（双保险防漏弹）。
pub(crate) fn disable_webview_default_context_menus(window: &WebviewWindow) {
    #[cfg(windows)]
    webview2_mem::disable_default_context_menus(window);
    #[cfg(not(windows))]
    let _ = window;
}

/// 为指定 WebView2 窗口启用低内存目标档位（`COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW`）。
pub fn apply_low_memory_target(window: &WebviewWindow) {
    #[cfg(windows)]
    webview2_mem::set_low_memory(window);
    #[cfg(not(windows))]
    let _ = window;
}

/// 为指定 WebView2 窗口恢复常规内存目标档位（`COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL`），
/// 用于 `bar` 展开进入重交互阶段时避免低内存档位触发额外 GC 抖动。
pub fn apply_normal_memory_target(window: &WebviewWindow) {
    #[cfg(windows)]
    webview2_mem::set_normal_memory(window);
    #[cfg(not(windows))]
    let _ = window;
}

/// 隐藏副窗后立即调用 `SetIsVisible(false)` + `TrySuspend()` 冻结渲染进程内存。
pub fn suspend_hidden_webview(window: &WebviewWindow) {
    #[cfg(windows)]
    webview2_mem::try_suspend(window);
    #[cfg(not(windows))]
    let _ = window;
}

/// 复用隐藏副窗显示前调用 `SetIsVisible(true)` + `Resume()` 恢复 WebView2 渲染。
pub fn resume_webview(window: &WebviewWindow) {
    #[cfg(windows)]
    webview2_mem::resume(window);
    #[cfg(not(windows))]
    let _ = window;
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
    fn set_bar_size_geometry_relocates_open_pop() {
        use std::cell::RefCell;
        // 通过可注入窗口操作验证真实调用效果，而不是只测恒等判定函数。
        let run = |panel_open: bool| {
            let calls = RefCell::new(Vec::new());
            relocate_overlays_after_bar_size_change(panel_open, || calls.borrow_mut().push("pop"));
            calls.into_inner()
        };
        assert_eq!(run(true), vec!["pop"]);
        assert!(run(false).is_empty());
        // 同一舞台外框坐标与尺寸不变，仅可见轮廓（展开面板 → 收起态胶囊）变化：
        // BAR 不移动（不触发 Moved），弹层仍必须按新轮廓居中重新计算锚点。
        let work = Some((0, 0, 2560, 1392));
        let stage = (1488.0_f64, 620.0_f64);
        let origin = (536, 0);
        let expanded = vec![rect(0.0, 0.0, 668.0, 560.0)];
        let collapsed = vec![rect(676.0, 0.0, 240.0, 42.0)];
        let old_pop = compute_pop_position_for_bar(
            origin, stage, &expanded, 1.0, (360.0, 300.0), POP_GAP, "center", "auto", work,
        );
        let new_pop = compute_pop_position_for_bar(
            origin, stage, &collapsed, 1.0, (360.0, 300.0), POP_GAP, "center", "auto", work,
        );
        assert_ne!(old_pop, new_pop);
        assert_eq!(new_pop, (1152, 52));
    }

    #[test]
    fn pop_blur_ignores_stale_session_after_panel_switch() {
        let handle = WindowsHandle::new(WindowState::default());
        handle.begin_pop_session("category");
        // 同一会话同一面板：允许收起，且票据只能消费一次。
        assert_eq!(handle.pop_blur_close_target(Some("category"), false, false).as_deref(), Some("category"));
        assert_eq!(handle.pop_blur_close_target(Some("category"), false, false), None);

        // 刚显示窗口/自检模式期间的失焦被忽略，且不消费票据。
        handle.begin_pop_session("category");
        assert_eq!(handle.pop_blur_close_target(Some("category"), true, false), None);
        assert_eq!(handle.pop_blur_close_target(Some("category"), false, true), None);
        assert_eq!(handle.pop_blur_close_target(Some("category"), false, false).as_deref(), Some("category"));

        // 从分类菜单切到剪贴板：旧会话失效后迟到的失焦不得清空新面板。
        handle.begin_pop_session("category");
        handle.invalidate_pop_session();
        assert_eq!(handle.pop_blur_close_target(Some("clipboard"), false, false), None);

        // 即便未显式失效，归属面板不匹配也拒绝清理，并丢弃过期票据。
        handle.begin_pop_session("category");
        assert_eq!(handle.pop_blur_close_target(Some("clipboard"), false, false), None);
        assert_eq!(handle.pop_blur_close_target(Some("category"), false, false), None);

        // 面板为空时忽略。
        handle.begin_pop_session("category");
        assert_eq!(handle.pop_blur_close_target(None, false, false), None);

        // 新一轮会话重新绑定后仍可正常收起。
        handle.begin_pop_session("category");
        assert_eq!(handle.pop_blur_close_target(Some("category"), false, false).as_deref(), Some("category"));
    }

    #[test]
    fn close_pop_window_invalidates_session_before_next_panel() {
        let handle = WindowsHandle::new(WindowState::default());
        handle.begin_pop_session("category");
        handle.mark_pop_shown();
        let hidden = std::cell::Cell::new(0u32);
        crate::close_pop_window_with(&handle, || hidden.set(hidden.get() + 1));
        assert_eq!(hidden.get(), 1);
        assert!(!handle.pop_recently_shown());
        // 关闭后旧会话票据已作废：即便面板再次打开，旧会话的迟到失焦也不得关闭新弹层。
        assert_eq!(handle.pop_blur_close_target(Some("category"), false, false), None);
        handle.begin_pop_session("category");
        assert_eq!(handle.pop_blur_close_target(Some("category"), false, false).as_deref(), Some("category"));
    }

    #[test]
    fn pop_anchors_to_real_visible_capsule_not_transparent_stage() {
        // 2560x1440 工作区：宽避让舞台 1488x620（含左右透明翼），真实胶囊 136x42 贴顶居中 (676..812, 0..42)
        let work = Some((0, 0, 2560, 1392));
        let stage = (1488.0_f64, 620.0_f64);
        let capsule = vec![rect(676.0, 0.0, 136.0, 42.0)];
        let origin = (536, 0);
        // 叠加左右透明翼区域验证：透明翼不应参与真实轮廓（HRGN 只含真实像素）
        let ((vx, vy), (vw, vh)) = visible_bar_rect_px(origin, stage, &capsule, 1.0);
        assert_eq!(((vx, vy), (vw, vh)), ((1212, 0), (136, 42)));

        // 弹层相对真实胶囊水平居中、上方放不下转到正下方 10px，而不是掉到 620 舞台底部
        let (px, py) = compute_pop_position_for_bar(
            origin, stage, &capsule, 1.0, (360.0, 300.0), POP_GAP, "center", "auto", work,
        );
        assert_eq!((px, py), (1100, 52));
        assert!(py < 200, "弹层必须紧贴胶囊下方，不得被 620 舞台尺寸砸到屏幕底端");

        // 125% 缩放 + 负坐标副屏：所有量按 scale 换算
        let sec_origin = (-1920, -180);
        let sec_work = Some((-1920, -180, 1920, 1080));
        // scale 1.25：胶囊物理 (676*1.25=845 .. 812*1.25=1015) 宽 170、高 ceil(52.5)=53
        let ((sx, sy), (sw, sh)) = visible_bar_rect_px(sec_origin, stage, &capsule, 1.25);
        assert_eq!(((sx, sy), (sw, sh)), ((-1075, -180), (170, 53)));
        // pop 360x300 → 450x375，gap 10 → 13：x = -1075 + (170-450)/2 = -1215，y = -180 + 53 + 13 = -114
        let (spx, spy) = compute_pop_position_for_bar(
            sec_origin, stage, &capsule, 1.25, (360.0, 300.0), POP_GAP, "center", "auto", sec_work,
        );
        assert_eq!((spx, spy), (-1215, -114));

        // 未上报 regions 时回退整窗（旧行为兜底）
        let ((fx, fy), (fw, fh)) = visible_bar_rect_px(origin, stage, &[], 1.0);
        assert_eq!(((fx, fy), (fw, fh)), ((536, 0), (1488, 620)));
    }

    #[test]
    fn top_docked_shape_snaps_back_to_zero_gap_after_dragging_away_and_returning() {
        assert!(is_top_docked_shape("notch"));
        assert!(!is_top_docked_shape("floating"));
        assert!(!is_top_docked_shape("split"));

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
    fn pinned_custom_drag_position_survives_wide_stage_resize_without_snapping_to_center() {
        // 1920x1040 主屏，宽透明避让舞台 1488x620，实际可见 528x440 面板居中在 [480..1008]
        let work_area = (0, 0, 1920, 1040);
        let default_pos = (216, 0);
        let wide_w = 1488;
        let wide_h = 620;
        let expanded_region = vec![BarRegion {
            x: 480.0,
            y: 2.0,
            width: 528.0,
            height: 440.0,
            radius: 14.0,
        }];
        let span = visible_bar_span_px(&expanded_region, wide_w, wide_h, 1.0);
        assert_eq!(span, VisibleBarSpan { left: 480, top: 2, right: 1008, bottom: 442 });

        // 用户钉住面板后拖到屏幕左侧偏中下：可见面板左缘落在 screen x = 60（此时透明窗口左缘为 60 - 480 = -420），y = 180
        let dragged = resolve_free_bar_position_with_span(
            -420, 180, wide_w, wide_h, span, work_area, default_pos, 1.0, false, true,
        );
        // 关键断言：不得因为透明左翼为负就被钳制回 x=0（那会让可见面板闪回屏幕中央 x=480）！
        assert_eq!(dragged.x, -420);
        assert_eq!(dragged.y, 180);
        assert!(!dragged.restore_docked);

        // 记录自定义可见中心锚点（60 + 528/2 = 324）
        let anchor = CustomBarAnchor {
            center_x: dragged.x + span.center_offset_x(),
            y: dragged.y,
        };
        assert_eq!(anchor.center_x, 324);

        // 随后切 Tab 导致舞台高度从 620 变为 680、面板高度从 440 变为 540（或舞台宽度变化到 1600）
        let next_w = 1600;
        let next_h = 680;
        let next_region = vec![BarRegion {
            x: 536.0,
            y: 2.0,
            width: 528.0,
            height: 540.0,
            radius: 14.0,
        }];
        let next_span = visible_bar_span_px(&next_region, next_w, next_h, 1.0);
        let raw_x = anchor.center_x - next_span.center_offset_x();
        let after_tab_switch = resolve_free_bar_position_with_span(
            raw_x, anchor.y, next_w, next_h, next_span, work_area, (160, 0), 1.0, false, false,
        );
        // 切页后可见面板中心必须严格保持在 324，绝不闪回屏幕中央 960
        assert_eq!(after_tab_switch.x + next_span.center_offset_x(), 324);
        assert_eq!(after_tab_switch.y, 180);
        assert!(!after_tab_switch.restore_docked);

        // 拖出右屏边界时应仅把可见面板右沿贴住工作区右沿 1920，不跑出屏幕外
        let clamped_right = resolve_free_bar_position_with_span(
            1200, 180, wide_w, wide_h, span, work_area, default_pos, 1.0, false, false,
        );
        assert_eq!(clamped_right.x + span.right, 1920);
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
    fn pop_position_aligns_and_clamps_within_work_area() {
        // 工作区 1920x1080；图标条顶左 (740,0) 宽 440 高 40；弹层 360x420
        let work = Some((0, 0, 1920, 1080));
        // 默认居中、上方优先（上方放不下转下方）
        let (x, y) = compute_pop_position((740, 0), (440, 40), (360, 420), 10, "center", "auto", work);
        assert_eq!(x, 740 + (440 - 360) / 2);
        assert_eq!(y, 0 + 40 + 10);
        // 靠右对齐并夹在工作区
        let (x, y) = compute_pop_position((740, 0), (440, 40), (360, 420), 10, "right", "below", work);
        assert_eq!(x, 740 + 440 - 360 - 10);
        assert_eq!(y, 50);
        // 图标条悬在屏幕中部时，下方放置不会被翻到上方
        let (_, y) = compute_pop_position((740, 300), (440, 40), (360, 420), 10, "center", "below", Some((0, 0, 1920, 800)));
        assert_eq!(y, 350);
        // 无工作区信息时保持同样的相对位置
        let (x, y) = compute_pop_position((100, 200), (300, 30), (200, 100), 10, "left", "above", None);
        assert_eq!((x, y), (110, 90));
    }

    #[test]
    fn idle_recycle_generation_cancels_on_reopen_and_allows_when_hidden_unchanged() {
        let mut tracker = IdleRecycleTracker::default();
        assert!(SECONDARY_IDLE_RECYCLE_SECS <= 60, "副窗空闲回收延迟应 <= 60s");
        assert!(is_recyclable_secondary_window(POP));
        assert!(is_recyclable_secondary_window(SETTINGS));
        assert!(is_recyclable_secondary_window(TRANSLATION));
        assert!(!is_recyclable_secondary_window(BAR));
        assert!(!is_recyclable_secondary_window("capture"));

        let g1 = tracker.schedule(SETTINGS);
        assert!(tracker.should_destroy(SETTINGS, g1, false));
        assert!(!tracker.should_destroy(SETTINGS, g1, true));

        // 回收周期内重新打开并再次隐藏：旧定时器代数失效
        let _reopen = tracker.cancel(SETTINGS);
        assert!(!tracker.should_destroy(SETTINGS, g1, false));
        let g2 = tracker.schedule(SETTINGS);
        assert!(!tracker.should_destroy(SETTINGS, g1, false));
        assert!(tracker.should_destroy(SETTINGS, g2, false));

        // 非可回收窗口永不销毁
        let bar_gen = tracker.schedule(BAR);
        assert!(!tracker.should_destroy(BAR, bar_gen, false));
    }

    #[test]
    fn webview2_browser_args_match_tauri_conf_bar_window_exactly() {
        let raw = include_str!("../tauri.conf.json");
        let parsed: serde_json::Value =
            serde_json::from_str(raw).expect("tauri.conf.json 必须是合法 JSON");
        let bar_args = parsed["app"]["windows"]
            .as_array()
            .and_then(|wins| wins.iter().find(|w| w["label"] == BAR))
            .and_then(|w| w["additionalBrowserArgs"].as_str())
            .expect("bar 窗口必须显式配置 additionalBrowserArgs");
        assert_eq!(bar_args, WEBVIEW2_BROWSER_ARGS);
    }

    #[test]
    fn emit_target_selection_skips_hidden_secondary_windows_and_preserves_bar() {
        let candidates = [
            (BAR, false),
            (SETTINGS, false),
            (POP, true),
            (TRANSLATION, false),
            ("quick-look-1", true),
        ];
        let visible_only = select_emit_targets(&candidates, true);
        assert_eq!(visible_only, vec![BAR, POP, "quick-look-1"]);

        let all_existing = select_emit_targets(&candidates, false);
        assert_eq!(all_existing, vec![BAR, SETTINGS, POP, TRANSLATION, "quick-look-1"]);
    }

    #[test]
    fn hidden_window_dirty_events_dedup_and_flush_once() {
        let handle = WindowsHandle::new(WindowState::default());
        handle.mark_hidden_window_dirty(SETTINGS, "ui-state");
        handle.mark_hidden_window_dirty(SETTINGS, "ui-state");
        handle.mark_hidden_window_dirty(SETTINGS, "applications-changed");

        let mut drained = handle.take_hidden_window_dirty(SETTINGS);
        drained.sort();
        assert_eq!(drained, vec!["applications-changed", "ui-state"]);
        assert!(handle.take_hidden_window_dirty(SETTINGS).is_empty());

        handle.mark_hidden_window_dirty(POP, "clipboard-changed");
        handle.clear_hidden_window_dirty(POP);
        assert!(handle.take_hidden_window_dirty(POP).is_empty());
    }

    #[test]
    fn rejects_webview_build_on_main_thread_and_allows_worker_thread() {
        let main_id = std::thread::current().id();
        let err = check_not_main_thread_for_webview_build(main_id, Some(main_id), SETTINGS)
            .expect_err("主线程构建 WebView2 窗口必须被守卫拒绝");
        assert!(err.contains("禁止在主线程同步创建 WebView2 窗口"));
        assert!(err.contains(SETTINGS));

        // 未登记主线程 ID 时允许通过（兼容单测场景）
        assert!(check_not_main_thread_for_webview_build(main_id, None, SETTINGS).is_ok());

        // 非主线程允许创建 WebView2 窗口
        let worker_result = std::thread::spawn(move || {
            check_not_main_thread_for_webview_build(
                std::thread::current().id(),
                Some(main_id),
                SETTINGS,
            )
        })
        .join()
        .expect("工作线程不应 panic");
        assert!(worker_result.is_ok());
    }

    #[test]
    fn process_failed_recovery_guard_reloads_renderer_failures_with_cooldown_and_cap() {
        let mut guard = ProcessFailedRecoveryGuard::default();

        // GPU/Browser 退出仅记日志，不强制重载打断页面
        assert_eq!(guard.evaluate(0, 1_000), ProcessFailedAction::LogOnly);
        assert_eq!(guard.evaluate(6, 1_500), ProcessFailedAction::LogOnly);
        assert_eq!(process_failed_kind_name(1), "RenderProcessExited");
        assert_eq!(process_failed_kind_name(2), "RenderProcessUnresponsive");
        assert_eq!(process_failed_kind_name(3), "FrameRenderProcessExited");

        // 首次渲染异常触发恢复重载，5 秒冷却期内拦截重复重载
        assert_eq!(guard.evaluate(1, 10_000), ProcessFailedAction::ReloadWebview);
        assert_eq!(guard.evaluate(2, 12_000), ProcessFailedAction::LogOnly);

        // 连续 3 次后封顶为仅记日志，防止重载风暴
        assert_eq!(guard.evaluate(2, 16_000), ProcessFailedAction::ReloadWebview);
        assert_eq!(guard.evaluate(3, 22_000), ProcessFailedAction::ReloadWebview);
        assert_eq!(guard.evaluate(1, 30_000), ProcessFailedAction::LogOnly);

        // 超过 60 秒恢复窗口后清零计数并重新允许自愈重载
        assert_eq!(guard.evaluate(1, 83_000), ProcessFailedAction::ReloadWebview);
    }

    #[test]
    fn transparent_popup_subclass_dispatches_to_main_thread_only_from_workers() {
        let main_id = std::thread::current().id();
        // 已在 UI 主线程时直接本地安装；未登记主线程时（单测场景）也允许直接执行
        assert!(!should_dispatch_subclass_to_main_thread(main_id, Some(main_id)));
        assert!(!should_dispatch_subclass_to_main_thread(main_id, None));

        // 后台建窗线程必须派发回 UI 主线程执行 SetWindowSubclass
        let from_worker = std::thread::spawn(move || {
            should_dispatch_subclass_to_main_thread(std::thread::current().id(), Some(main_id))
        })
        .join()
        .expect("工作线程不应 panic");
        assert!(from_worker);
    }

    #[test]
    fn bar_memory_target_tracker_switches_low_on_idle_and_cancels_on_expand() {
        let mut tracker = BarMemoryTargetTracker::default();
        // 初始处于 Normal 态，展开无需重复切回 Normal
        assert!(!tracker.cancel_and_need_normal());

        // 预约收起态低内存，但中途展开应取消旧代次
        let g1 = tracker.schedule_low();
        assert!(!tracker.cancel_and_need_normal());
        assert!(!tracker.should_apply_low(g1, false));

        // 再次收起且保持未展开：允许切至 Low，并阻止重复下发
        let g2 = tracker.schedule_low();
        assert!(!tracker.should_apply_low(g2, true));
        assert!(tracker.should_apply_low(g2, false));
        assert!(!tracker.should_apply_low(g2, false));

        // 展开时从 Low 态切回 Normal，且仅触发一次
        assert!(tracker.cancel_and_need_normal());
        assert!(!tracker.cancel_and_need_normal());
    }
}
