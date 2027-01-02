//! DesktopHub 自己的启动项、全屏避让与版本检查。
use crate::{broadcast_ui, state::UiPreferences, windows, AppState, UI_PREFS_FILE};
use ::windows::core::{w, HSTRING, PCWSTR};
use ::windows::Win32::{
    Foundation::{HWND, RECT},
    Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONULL},
    System::Registry::*,
    UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetShellWindow, GetWindowLongW, GetWindowRect,
        GetWindowThreadProcessId, IsIconic, IsWindowVisible, IsZoomed, GWL_STYLE, WS_CAPTION,
    },
};
use serde::{Deserialize, Serialize};
use std::{
    sync::atomic::{AtomicIsize, Ordering},
    time::Duration,
};
use tauri::{AppHandle, Manager, State};

#[cfg(windows)]
static FG_WATCH_HWND: AtomicIsize = AtomicIsize::new(0);
#[cfg(windows)]
const WM_APP_SYNC_FG_WATCH: u32 = 0x8001;
#[cfg(windows)]
const EVENT_SYSTEM_FOREGROUND: u32 = 0x0003;
#[cfg(windows)]
const EVENT_SYSTEM_MINIMIZESTART: u32 = 0x0016;
#[cfg(windows)]
const EVENT_SYSTEM_MINIMIZEEND: u32 = 0x0017;
#[cfg(windows)]
const EVENT_OBJECT_LOCATIONCHANGE: u32 = 0x800B;
#[cfg(windows)]
const OBJID_WINDOW_ID: i32 = 0;

/// 判定当前是否需要执行全屏/最大化矩形检测（关闭避让且当前未处于压暗态时直接短路）。
pub fn should_evaluate_fullscreen_occupancy(avoid_fullscreen: bool, currently_suppressed: bool) -> bool {
    avoid_fullscreen || currently_suppressed
}

/// 判定 WinEventHook 回调事件是否值得触发前台重评（过滤子控件噪音与非前台位置变化）。
pub fn should_handle_win_event(
    event: u32,
    id_object: i32,
    id_child: i32,
    hwnd_non_null: bool,
    is_foreground: bool,
    avoid_fullscreen: bool,
) -> bool {
    if !hwnd_non_null || id_object != 0 || id_child != 0 {
        return false;
    }
    match event {
        0x0003 | 0x0016 | 0x0017 => true,
        0x800B => avoid_fullscreen && is_foreground,
        _ => false,
    }
}

/// 通知统一前台窗口观察者偏好已变化（动态启停 `EVENT_OBJECT_LOCATIONCHANGE` 并立即重评一次）。
pub fn notify_foreground_watch_prefs_changed() {
    #[cfg(windows)]
    {
        use ::windows::Win32::Foundation::{LPARAM, WPARAM};
        use ::windows::Win32::UI::WindowsAndMessaging::PostMessageW;
        let raw = FG_WATCH_HWND.load(Ordering::SeqCst);
        if raw != 0 {
            unsafe {
                let _ = PostMessageW(
                    Some(HWND(raw as _)),
                    WM_APP_SYNC_FG_WATCH,
                    WPARAM(0),
                    LPARAM(0),
                );
            }
        }
    }
}

/// 请求统一前台窗口观察者卸载 hook 并退出消息泵线程。
pub fn shutdown_foreground_watch() {
    #[cfg(windows)]
    {
        use ::windows::Win32::Foundation::{LPARAM, WPARAM};
        use ::windows::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};
        let raw = FG_WATCH_HWND.load(Ordering::SeqCst);
        if raw != 0 {
            unsafe {
                let _ = PostMessageW(Some(HWND(raw as _)), WM_CLOSE, WPARAM(0), LPARAM(0));
            }
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct IslandAppearance {
    pub scale: u32,
    pub opacity: u32,
    pub tint: String,
    pub preset: String,
    pub motion: String,
    pub avoid_fullscreen: bool,
    /// 开启后，普通/最大化窗口下仍保留完整收起态胶囊，仅真全屏游戏/视频避让退为细线。
    pub keep_capsule_visible: bool,
    pub auto_check_updates: bool,
    pub webgl: bool,
    pub hide_from_capture: bool,
    pub telemetry_mode: String,
    pub telemetry_style: String,
    pub telemetry_net: bool,
    pub telemetry_cpu: bool,
    pub telemetry_gpu: bool,
    pub telemetry_memory: bool,
    pub telemetry_peripherals: bool,
    pub show_app_names: bool,
    #[serde(default)]
    pub orca_tracked_account_ids: Vec<String>,
    #[serde(default = "IslandAppearance::default_show_orca_accounts")]
    pub show_orca_accounts: bool,
    /// 开启灵动岛日常生命感（侧翼液态分裂、原地微回执与底缘余光），默认开启。
    #[serde(default = "IslandAppearance::default_living_motion")]
    pub living_motion: bool,
    /// 开启日常微粒动效总开关，默认关闭（开机汇聚动画由 startup_splash 独立控制）。
    #[serde(default = "IslandAppearance::default_particle_effects")]
    pub particle_effects: bool,
    /// 开启开机微粒汇聚启动动画，默认开启。
    #[serde(default = "IslandAppearance::default_startup_splash")]
    pub startup_splash: bool,
    /// 是否在收起态时钟前显示今日天气图标与温度，默认开启。
    #[serde(default = "IslandAppearance::default_show_weather")]
    pub show_weather: bool,
    /// 是否在收起态显示时钟，默认开启。
    #[serde(default = "IslandAppearance::default_show_clock")]
    pub show_clock: bool,
    /// 手动指定的天气城市名称（空串表示自动定位）。
    #[serde(default)]
    pub weather_city: String,
    /// 手动指定的天气纬度（须与经度成对且有限）。
    #[serde(default)]
    pub weather_lat: Option<f64>,
    /// 手动指定的天气经度（须与纬度成对且有限）。
    #[serde(default)]
    pub weather_lon: Option<f64>,
}
impl Default for IslandAppearance {
    fn default() -> Self {
        Self {
            scale: 100,
            opacity: 100,
            tint: String::new(),
            preset: "classic".into(),
            motion: "glide".into(),
            avoid_fullscreen: true,
            keep_capsule_visible: false,
            auto_check_updates: false,
            webgl: true,
            hide_from_capture: false,
            telemetry_mode: "smart".into(),
            telemetry_style: "bar".into(),
            telemetry_net: true,
            telemetry_cpu: true,
            telemetry_gpu: true,
            telemetry_memory: true,
            telemetry_peripherals: true,
            show_app_names: true,
            orca_tracked_account_ids: Vec::new(),
            show_orca_accounts: true,
            living_motion: true,
            particle_effects: false,
            startup_splash: true,
            show_weather: true,
            show_clock: true,
            weather_city: String::new(),
            weather_lat: None,
            weather_lon: None,
        }
    }
}

impl IslandAppearance {
    /// 灵动岛默认开启 Orca 多账号状态展示。
    pub fn default_show_orca_accounts() -> bool {
        true
    }

    /// 灵动岛默认开启日常生命感与流体动效。
    pub fn default_living_motion() -> bool {
        true
    }

    /// 默认关闭日常微粒动效总开关（开机汇聚动画由 `startup_splash` 独立控制）。
    pub fn default_particle_effects() -> bool {
        false
    }

    /// 判定冷启动是否应播放开机纳米聚合动画（完全独立于日常微粒开关 `particle_effects`）。
    pub fn should_play_startup_splash(
        &self,
        qa_mode: bool,
        selftest: bool,
        reduced_motion: bool,
    ) -> bool {
        !qa_mode && !selftest && self.startup_splash && !reduced_motion
    }

    /// 默认开启开机微粒汇聚启动动画。
    pub fn default_startup_splash() -> bool {
        true
    }

    /// 默认开启收起态今日天气显示。
    pub fn default_show_weather() -> bool {
        true
    }

    /// 默认开启收起态时钟显示。
    pub fn default_show_clock() -> bool {
        true
    }

    /// 规范化天气城市名与经纬度（经纬度必须成对、有限且在合法地理范围内）。
    pub fn normalize_weather_fields(&mut self) {
        self.weather_city = self.weather_city.trim().chars().take(64).collect();
        let valid_pair = match (self.weather_lat, self.weather_lon) {
            (Some(lat), Some(lon))
                if lat.is_finite()
                    && lon.is_finite()
                    && (-90.0..=90.0).contains(&lat)
                    && (-180.0..=180.0).contains(&lon) =>
            {
                Some((lat, lon))
            }
            _ => None,
        };
        if let Some((lat, lon)) = valid_pair {
            self.weather_lat = Some(lat);
            self.weather_lon = Some(lon);
        } else {
            self.weather_lat = None;
            self.weather_lon = None;
        }
    }

    // 保留旧配置字段以兼容便携数据，显示统一采用主题实底。
    pub fn solid(mut self) -> Self {
        self.preset = "classic".into();
        self.opacity = 100;
        self.tint.clear();
        self
    }

    pub fn valid_telemetry_mode(mode: &str) -> bool {
        matches!(mode, "off" | "smart" | "always")
    }

    pub fn valid_telemetry_style(style: &str) -> bool {
        matches!(
            style,
            "text" | "bar" | "ring" | "pulse" | "wave" | "dots" | "gauge" | "tick"
        )
    }

    pub fn valid_motion_mode(mode: &str) -> bool {
        matches!(mode, "glide" | "sweep" | "bounce" | "focus" | "flicker")
    }

    /// 归一化历史已下线动效模式（`step` / `unroll` 平滑回退为 `glide`）；其余值原样返回供严格校验。
    pub fn normalize_motion_mode(mode: &str) -> String {
        if matches!(mode, "step" | "unroll") {
            "glide".into()
        } else {
            mode.to_string()
        }
    }

    pub fn normalized_on_load(mut self) -> Self {
        self = self.solid();
        self.motion = Self::normalize_motion_mode(&self.motion);
        if !Self::valid_motion_mode(&self.motion) {
            self.motion = "glide".into();
        }
        if !Self::valid_telemetry_mode(&self.telemetry_mode) {
            self.telemetry_mode = "smart".into();
        }
        if !Self::valid_telemetry_style(&self.telemetry_style) {
            self.telemetry_style = "bar".into();
        }
        self.orca_tracked_account_ids =
            crate::orca_accounts::normalize_tracked_account_ids(&self.orca_tracked_account_ids);
        self.normalize_weather_fields();
        self
    }
}

#[tauri::command(async)]
pub fn save_island_appearance(
    app: AppHandle,
    appearance: IslandAppearance,
    anchor: String,
    hover_ms: u32,
    leave_ms: u32,
    reduced_motion: bool,
) -> Result<(), String> {
    let mut appearance = appearance.solid();
    // 兼容历史残留的已下线动效模式（step / unroll），保存时平滑回退到默认 glide 而不报错。
    appearance.motion = IslandAppearance::normalize_motion_mode(&appearance.motion);
    appearance.orca_tracked_account_ids =
        crate::orca_accounts::normalize_tracked_account_ids(&appearance.orca_tracked_account_ids);
    appearance.normalize_weather_fields();
    if !(100..=2000).contains(&hover_ms) || !(100..=4000).contains(&leave_ms) {
        return Err("展开延时为 100–2000 毫秒，收起延时为 100–4000 毫秒".into());
    }
    if !(75..=125).contains(&appearance.scale)
        || !matches!(anchor.as_str(), "left" | "center" | "right")
    {
        return Err("无效的外观参数".into());
    }
    if !IslandAppearance::valid_motion_mode(&appearance.motion) {
        return Err("无效的动态效果模式".into());
    }
    if !IslandAppearance::valid_telemetry_mode(&appearance.telemetry_mode) {
        return Err("无效的胶囊微读数模式".into());
    }
    if !IslandAppearance::valid_telemetry_style(&appearance.telemetry_style) {
        return Err("无效的微读数样式".into());
    }
    let state = app.state::<AppState>();
    let (anchor_changed, weather_changed, prev_capture_error, capture_hold_error) = {
        let _gate = state.configuration_gate.lock().map_err(|_| "配置暂时不可用")?;
        let previous = state.ui.snapshot();
        let mut next = previous.clone();
        let capture_changed = appearance.hide_from_capture != previous.island_appearance.hide_from_capture
            || appearance.hide_from_capture || previous.island_capture_error.is_some();
        let anchor_changed = next.island_anchor != anchor;
        let weather_changed = appearance.show_weather != previous.island_appearance.show_weather
            || appearance.weather_city != previous.island_appearance.weather_city
            || appearance.weather_lat != previous.island_appearance.weather_lat
            || appearance.weather_lon != previous.island_appearance.weather_lon;
        next.island_appearance = appearance.clone();
        next.island_anchor = anchor.clone();
        next.island_hover_ms = hover_ms;
        next.island_leave_ms = leave_ms;
        next.island_reduced_motion = reduced_motion;
        let clear_suppressed = !appearance.avoid_fullscreen
            || (appearance.keep_capsule_visible
                && !matches!(
                    current_foreground_occupancy(),
                    Some(ScreenOccupancy::ExclusiveFullscreen)
                ));
        let mut persist_error: Option<String> = None;
        let persist_and_commit = || -> Result<(), String> {
            if let Err(error) = state.store.write(UI_PREFS_FILE, &UiPreferences::from_state(&next)) {
                persist_error = Some(error.clone());
                return Err(error);
            }
            state.ui.update(|ui| {
                ui.island_appearance = appearance;
                ui.island_anchor = anchor;
                ui.island_hover_ms = hover_ms;
                ui.island_leave_ms = leave_ms;
                ui.island_reduced_motion = reduced_motion;
                ui.island_capture_error = None;
                if clear_suppressed {
                    ui.fullscreen_suppressed = false;
                }
            });
            Ok(())
        };
        let hold_err = if capture_changed {
            if let Err(error) = crate::capture_privacy::apply_with_guard(
                &app,
                next.island_appearance.hide_from_capture,
                persist_and_commit,
            ) {
                // 仅在窗口亲和度设置或回滚失败时触发保护性隐藏，单纯写盘失败且成功回滚则保留原状。
                if persist_error.as_ref() != Some(&error) {
                    Some(error)
                } else {
                    return Err(error);
                }
            } else {
                None
            }
        } else {
            persist_and_commit()?;
            None
        };
        (anchor_changed, weather_changed, previous.island_capture_error.is_some(), hold_err)
    };
    if let Some(error) = capture_hold_error {
        crate::capture_privacy::hold_on_error(&app, error.clone());
        return Err(error);
    }
    if anchor_changed { state.windows.set_bar_free_position(false); }
    windows::place_bar(&app, &state.windows);
    if prev_capture_error {
        crate::reveal_bar(&app);
    }
    crate::cursor_dodge::force_reset(&app);
    broadcast_ui(&app);
    if weather_changed {
        crate::weather::notify_preferences_changed(&app);
    }
    notify_foreground_watch_prefs_changed();
    crate::telemetry::notify_state_changed();
    crate::peripherals::notify_peripherals_watch(&app);
    crate::orca_accounts::notify_orca_accounts_watch(&app);
    Ok(())
}

/// 前台外部窗口对屏幕的占用分类。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScreenOccupancy {
    /// 桌面或普通非最大化窗口
    Normal,
    /// 普通最大化窗口（仅铺满工作区，未全屏覆盖整块显示器）
    Maximized,
    /// 真全屏窗口（全屏游戏 / 全屏视频 / F11 等，完整覆盖整块显示器）
    ExclusiveFullscreen,
}

/// 根据窗口状态、标题栏样式及窗口/显示器/工作区矩形判断屏幕占用分类。
pub fn classify_window_occupancy(
    is_zoomed: bool,
    has_caption: bool,
    rect: (i32, i32, i32, i32),
    monitor: (i32, i32, i32, i32),
    work: (i32, i32, i32, i32),
) -> ScreenOccupancy {
    let covers_monitor = rect.0 <= monitor.0 + 2
        && rect.1 <= monitor.1 + 2
        && rect.2 >= monitor.2 - 2
        && rect.3 >= monitor.3 - 2;
    let work_same_as_monitor = (work.0 - monitor.0).abs() <= 2
        && (work.1 - monitor.1).abs() <= 2
        && (work.2 - monitor.2).abs() <= 2
        && (work.3 - monitor.3).abs() <= 2;
    if covers_monitor {
        // 兼容任务栏自动隐藏场景：有标题栏的最大化窗口仍按普通最大化处理。
        if is_zoomed && work_same_as_monitor && has_caption {
            ScreenOccupancy::Maximized
        } else {
            ScreenOccupancy::ExclusiveFullscreen
        }
    } else if is_zoomed {
        ScreenOccupancy::Maximized
    } else {
        ScreenOccupancy::Normal
    }
}

/// 结合「全屏避让」与「收起态胶囊常驻」开关，判断是否应压制灵动岛为细线。
pub fn should_suppress_for_occupancy(
    avoid_fullscreen: bool,
    keep_capsule_visible: bool,
    occupancy: ScreenOccupancy,
) -> bool {
    if !avoid_fullscreen {
        return false;
    }
    if keep_capsule_visible {
        matches!(occupancy, ScreenOccupancy::ExclusiveFullscreen)
    } else {
        matches!(
            occupancy,
            ScreenOccupancy::Maximized | ScreenOccupancy::ExclusiveFullscreen
        )
    }
}

/// 依据已知前台窗口句柄与进程 ID 检测屏幕占用分类；若前台属于本进程则返回 `None` 以沿用上一外部状态。
unsafe fn classify_hwnd_occupancy(foreground: HWND, foreground_pid: u32) -> Option<ScreenOccupancy> {
    if foreground.0.is_null()
        || foreground == GetShellWindow()
        || !IsWindowVisible(foreground).as_bool()
        || IsIconic(foreground).as_bool()
    {
        return Some(ScreenOccupancy::Normal);
    }
    // 在全屏背景上点开自己的面板时，沿用背景状态，避免误收起。
    if foreground_pid == std::process::id() {
        return None;
    }
    // 桌面可能由 WorkerW 承载，不能仅凭它覆盖屏幕就按游戏全屏处理。
    let mut class_name = [0u16; 256];
    let length = GetClassNameW(foreground, &mut class_name);
    if length > 0
        && matches!(
            String::from_utf16_lossy(&class_name[..length as usize]).as_str(),
            "Progman" | "WorkerW"
        )
    {
        return Some(ScreenOccupancy::Normal);
    }
    let is_zoomed = IsZoomed(foreground).as_bool();
    let style = GetWindowLongW(foreground, GWL_STYLE) as u32;
    let has_caption = (style & WS_CAPTION.0) == WS_CAPTION.0;
    let mut rect = RECT::default();
    if GetWindowRect(foreground, &mut rect).is_err() {
        return Some(if is_zoomed {
            ScreenOccupancy::Maximized
        } else {
            ScreenOccupancy::Normal
        });
    }
    let monitor = MonitorFromWindow(foreground, MONITOR_DEFAULTTONULL);
    if monitor.0.is_null() {
        return Some(if is_zoomed {
            ScreenOccupancy::Maximized
        } else {
            ScreenOccupancy::Normal
        });
    }
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if !GetMonitorInfoW(monitor, &mut info).as_bool() {
        return Some(if is_zoomed {
            ScreenOccupancy::Maximized
        } else {
            ScreenOccupancy::Normal
        });
    }
    let screen = info.rcMonitor;
    let work = info.rcWork;
    Some(classify_window_occupancy(
        is_zoomed,
        has_caption,
        (rect.left, rect.top, rect.right, rect.bottom),
        (screen.left, screen.top, screen.right, screen.bottom),
        (work.left, work.top, work.right, work.bottom),
    ))
}

/// 检测当前前台外部窗口的屏幕占用分类；若前台属于本进程则返回 `None` 以沿用上一外部状态。
pub(crate) fn current_foreground_occupancy() -> Option<ScreenOccupancy> {
    unsafe {
        let foreground = GetForegroundWindow();
        let mut foreground_pid = 0u32;
        if !foreground.0.is_null() {
            GetWindowThreadProcessId(foreground, Some(&mut foreground_pid));
        }
        classify_hwnd_occupancy(foreground, foreground_pid)
    }
}

fn apply_fullscreen_suppressed_update(app: &AppHandle, next: bool, newly_occupied: bool) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let state = handle.state::<AppState>();
        state.ui.update(|ui| {
            ui.fullscreen_suppressed = next;
            let reading = ui.island_page == crate::state::PANEL_TRANSLATION
                || (ui.island_page == crate::state::PANEL_CLIPBOARD
                    && state.island_reading_explanation.load(Ordering::Relaxed));
            let file_drag_active = state.windows.is_bar_file_drag_active();
            // 仅在外部窗口新进入占用态时收起展开面板，避免在展开态切换开关或文件拖入期间被意外打断。
            if next && newly_occupied && !reading && !file_drag_active {
                ui.island_expanded = false;
            }
        });
        crate::cursor_dodge::force_reset(&handle);
        if let Some(bar) = handle.get_webview_window(windows::BAR) {
            // 细线保留小范围鼠标热区，悬停展开不设置焦点。
            if let Err(error) = bar.set_ignore_cursor_events(false) {
                crate::log_warn!("灵动岛鼠标避让更新失败：{error}");
            }
        }
        broadcast_ui(&handle);
        crate::orca_accounts::notify_orca_accounts_watch(&handle);
    });
}

#[cfg(windows)]
mod fg_watch {
    use super::*;
    use ::windows::core::w;
    use ::windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use ::windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use ::windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW, KillTimer,
        PostQuitMessage, RegisterClassW, SetTimer, TranslateMessage, HWND_MESSAGE, MSG,
        WINDOW_EX_STYLE, WINDOW_STYLE, WM_CLOSE, WM_DESTROY, WM_TIMER, WNDCLASSW,
    };
    use std::cell::RefCell;

    const WINEVENT_OUTOFCONTEXT: u32 = 0x0000;
    const WINEVENT_SKIPOWNPROCESS: u32 = 0x0002;
    const LOCATION_DEBOUNCE_TIMER_ID: usize = 1;
    const LOCATION_DEBOUNCE_MS: u32 = 80;

    type HWineventhook = isize;
    type WinEventProc = unsafe extern "system" fn(
        h_win_event_hook: HWineventhook,
        event: u32,
        hwnd: HWND,
        id_object: i32,
        id_child: i32,
        id_event_thread: u32,
        dwms_event_time: u32,
    );

    #[link(name = "user32")]
    unsafe extern "system" {
        fn SetWinEventHook(
            event_min: u32,
            event_max: u32,
            hmod_win_event_proc: isize,
            pfn_win_event_proc: WinEventProc,
            id_process: u32,
            id_thread: u32,
            dw_flags: u32,
        ) -> HWineventhook;
        fn UnhookWinEvent(h_win_event_hook: HWineventhook) -> ::windows::core::BOOL;
    }

    struct FgWatchCtx {
        app: AppHandle,
        msg_hwnd: HWND,
        last_external_occupancy: ScreenOccupancy,
        last_fg_hwnd: isize,
        fg_hook: HWineventhook,
        min_hook: HWineventhook,
        location_hook: HWineventhook,
    }

    thread_local! {
        static FG_CTX: RefCell<Option<FgWatchCtx>> = const { RefCell::new(None) };
    }

    fn sync_location_hook(ctx: &mut FgWatchCtx, avoid_fullscreen: bool) {
        if avoid_fullscreen && ctx.location_hook == 0 {
            ctx.location_hook = unsafe {
                SetWinEventHook(
                    EVENT_OBJECT_LOCATIONCHANGE,
                    EVENT_OBJECT_LOCATIONCHANGE,
                    0,
                    win_event_proc,
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
                )
            };
        } else if !avoid_fullscreen && ctx.location_hook != 0 {
            unsafe {
                let _ = UnhookWinEvent(ctx.location_hook);
                let _ = KillTimer(Some(ctx.msg_hwnd), LOCATION_DEBOUNCE_TIMER_ID);
            }
            ctx.location_hook = 0;
        }
    }

    fn evaluate_foreground(ctx: &mut FgWatchCtx) {
        let Some(state) = ctx.app.try_state::<AppState>() else {
            return;
        };
        if !state.running.load(Ordering::Relaxed) {
            return;
        }
        let hwnd = unsafe { GetForegroundWindow() };
        let mut pid = 0u32;
        if !hwnd.0.is_null() {
            unsafe {
                GetWindowThreadProcessId(hwnd, Some(&mut pid));
            }
        }
        // 单次前台查询同步分发给 FlClash 最近前台进程记录（取代原 900ms 独立轮询线程）。
        let hwnd_raw = hwnd.0 as isize;
        if pid != 0 && pid != std::process::id() && hwnd_raw != ctx.last_fg_hwnd {
            ctx.last_fg_hwnd = hwnd_raw;
            if let Some(proc_name) = crate::flclash::process_name_for_pid(pid) {
                if let Some(fc) = ctx.app.try_state::<crate::flclash::FlClashState>() {
                    fc.record_foreground_process(proc_name);
                }
            }
        }

        let snapshot = state.ui.snapshot();
        let avoid = snapshot.island_appearance.avoid_fullscreen;
        sync_location_hook(ctx, avoid);

        if !should_evaluate_fullscreen_occupancy(avoid, snapshot.fullscreen_suppressed) {
            return;
        }
        if !avoid {
            // 关闭全屏避让时仅需清除残留压暗标志，跳过全部窗口矩形与显示器查询。
            ctx.last_external_occupancy = ScreenOccupancy::Normal;
            if snapshot.fullscreen_suppressed {
                apply_fullscreen_suppressed_update(&ctx.app, false, false);
            }
            return;
        }

        let keep_visible = snapshot.island_appearance.keep_capsule_visible;
        let external = unsafe { classify_hwnd_occupancy(hwnd, pid) };
        let newly_occupied = if let Some(occ) = external {
            let entered = occ != ctx.last_external_occupancy && occ != ScreenOccupancy::Normal;
            ctx.last_external_occupancy = occ;
            entered
        } else {
            false
        };
        let next = should_suppress_for_occupancy(avoid, keep_visible, ctx.last_external_occupancy);
        if next != snapshot.fullscreen_suppressed {
            apply_fullscreen_suppressed_update(&ctx.app, next, newly_occupied);
        }
    }

    unsafe extern "system" fn win_event_proc(
        _hook: HWineventhook,
        event: u32,
        hwnd: HWND,
        id_object: i32,
        id_child: i32,
        _thread: u32,
        _time: u32,
    ) {
        if id_object != OBJID_WINDOW_ID || id_child != 0 || hwnd.0.is_null() {
            return;
        }
        FG_CTX.with(|cell| {
            let Ok(mut borrow) = cell.try_borrow_mut() else {
                return;
            };
            let Some(ctx) = borrow.as_mut() else {
                return;
            };
            let avoid = ctx
                .app
                .try_state::<AppState>()
                .map(|s| s.ui.snapshot().island_appearance.avoid_fullscreen)
                .unwrap_or(false);
            let is_foreground = event != EVENT_OBJECT_LOCATIONCHANGE
                || hwnd == GetForegroundWindow();
            if !should_handle_win_event(
                event,
                id_object,
                id_child,
                !hwnd.0.is_null(),
                is_foreground,
                avoid,
            ) {
                return;
            }
            if event == EVENT_OBJECT_LOCATIONCHANGE {
                let _ = SetTimer(
                    Some(ctx.msg_hwnd),
                    LOCATION_DEBOUNCE_TIMER_ID,
                    LOCATION_DEBOUNCE_MS,
                    None,
                );
            } else {
                let _ = KillTimer(Some(ctx.msg_hwnd), LOCATION_DEBOUNCE_TIMER_ID);
                evaluate_foreground(ctx);
            }
        });
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_TIMER if wparam.0 == LOCATION_DEBOUNCE_TIMER_ID => {
                let _ = KillTimer(Some(hwnd), LOCATION_DEBOUNCE_TIMER_ID);
                FG_CTX.with(|cell| {
                    if let Ok(mut borrow) = cell.try_borrow_mut() {
                        if let Some(ctx) = borrow.as_mut() {
                            evaluate_foreground(ctx);
                        }
                    }
                });
                LRESULT(0)
            }
            WM_APP_SYNC_FG_WATCH => {
                FG_CTX.with(|cell| {
                    if let Ok(mut borrow) = cell.try_borrow_mut() {
                        if let Some(ctx) = borrow.as_mut() {
                            evaluate_foreground(ctx);
                        }
                    }
                });
                LRESULT(0)
            }
            WM_CLOSE => {
                let _ = DestroyWindow(hwnd);
                LRESULT(0)
            }
            WM_DESTROY => {
                let _ = KillTimer(Some(hwnd), LOCATION_DEBOUNCE_TIMER_ID);
                PostQuitMessage(0);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    fn run_polling_fallback(app: AppHandle) {
        let mut last_external_occupancy = ScreenOccupancy::Normal;
        let mut last_fg_hwnd = 0isize;
        while app.state::<AppState>().running.load(Ordering::Relaxed) {
            let hwnd = unsafe { GetForegroundWindow() };
            let mut pid = 0u32;
            if !hwnd.0.is_null() {
                unsafe {
                    GetWindowThreadProcessId(hwnd, Some(&mut pid));
                }
            }
            if pid != 0 && pid != std::process::id() && hwnd.0 as isize != last_fg_hwnd {
                last_fg_hwnd = hwnd.0 as isize;
                if let Some(proc_name) = crate::flclash::process_name_for_pid(pid) {
                    if let Some(fc) = app.try_state::<crate::flclash::FlClashState>() {
                        fc.record_foreground_process(proc_name);
                    }
                }
            }
            let snapshot = app.state::<AppState>().ui.snapshot();
            let avoid = snapshot.island_appearance.avoid_fullscreen;
            if should_evaluate_fullscreen_occupancy(avoid, snapshot.fullscreen_suppressed) {
                if !avoid {
                    last_external_occupancy = ScreenOccupancy::Normal;
                    if snapshot.fullscreen_suppressed {
                        apply_fullscreen_suppressed_update(&app, false, false);
                    }
                } else {
                    let external = unsafe { classify_hwnd_occupancy(hwnd, pid) };
                    let newly_occupied = if let Some(occ) = external {
                        let entered =
                            occ != last_external_occupancy && occ != ScreenOccupancy::Normal;
                        last_external_occupancy = occ;
                        entered
                    } else {
                        false
                    };
                    let next = should_suppress_for_occupancy(
                        avoid,
                        snapshot.island_appearance.keep_capsule_visible,
                        last_external_occupancy,
                    );
                    if next != snapshot.fullscreen_suppressed {
                        apply_fullscreen_suppressed_update(&app, next, newly_occupied);
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(1500));
        }
    }

    pub fn run(app: AppHandle) {
        let hinstance = unsafe { GetModuleHandleW(None) }.unwrap_or_default();
        let class_name = w!("DesktopHubLiteForegroundWatcher");
        let wc = WNDCLASSW {
            lpfnWndProc: Some(wnd_proc),
            hInstance: hinstance.into(),
            lpszClassName: class_name,
            ..Default::default()
        };
        unsafe {
            let _ = RegisterClassW(&wc);
        }

        let msg_hwnd = match unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE(0),
                class_name,
                w!(""),
                WINDOW_STYLE(0),
                0,
                0,
                0,
                0,
                Some(HWND_MESSAGE),
                None,
                Some(hinstance.into()),
                None,
            )
        } {
            Ok(h) if !h.0.is_null() => h,
            _ => {
                crate::log_warn!("创建前台监听消息窗失败，降级为 1.5 秒低频轮询兜底");
                run_polling_fallback(app);
                return;
            }
        };

        let fg_hook = unsafe {
            SetWinEventHook(
                EVENT_SYSTEM_FOREGROUND,
                EVENT_SYSTEM_FOREGROUND,
                0,
                win_event_proc,
                0,
                0,
                WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
            )
        };
        if fg_hook == 0 {
            crate::log_warn!("SetWinEventHook 注册失败，降级为 1.5 秒低频轮询兜底");
            unsafe {
                let _ = DestroyWindow(msg_hwnd);
            }
            run_polling_fallback(app);
            return;
        }
        let min_hook = unsafe {
            SetWinEventHook(
                EVENT_SYSTEM_MINIMIZESTART,
                EVENT_SYSTEM_MINIMIZEEND,
                0,
                win_event_proc,
                0,
                0,
                WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
            )
        };

        FG_CTX.with(|cell| {
            let mut ctx = FgWatchCtx {
                app: app.clone(),
                msg_hwnd,
                last_external_occupancy: ScreenOccupancy::Normal,
                last_fg_hwnd: 0,
                fg_hook,
                min_hook,
                location_hook: 0,
            };
            evaluate_foreground(&mut ctx);
            *cell.borrow_mut() = Some(ctx);
        });

        FG_WATCH_HWND.store(msg_hwnd.0 as isize, Ordering::SeqCst);
        let mut msg = MSG::default();
        while unsafe { GetMessageW(&mut msg, None, 0, 0) }.0 > 0 {
            unsafe {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            if !app.state::<AppState>().running.load(Ordering::Relaxed) {
                break;
            }
        }

        FG_WATCH_HWND.store(0, Ordering::SeqCst);
        FG_CTX.with(|cell| {
            if let Some(ctx) = cell.borrow_mut().take() {
                unsafe {
                    let _ = KillTimer(Some(ctx.msg_hwnd), LOCATION_DEBOUNCE_TIMER_ID);
                    if ctx.location_hook != 0 {
                        let _ = UnhookWinEvent(ctx.location_hook);
                    }
                    if ctx.min_hook != 0 {
                        let _ = UnhookWinEvent(ctx.min_hook);
                    }
                    if ctx.fg_hook != 0 {
                        let _ = UnhookWinEvent(ctx.fg_hook);
                    }
                    let _ = DestroyWindow(ctx.msg_hwnd);
                }
            }
        });
    }
}

pub fn start_fullscreen_watch(app: AppHandle) {
    let _ = std::thread::Builder::new()
        .name("foreground-watch".into())
        .spawn(move || {
            #[cfg(windows)]
            fg_watch::run(app);
            #[cfg(not(windows))]
            let _ = app;
        });
}

const RUN_KEY: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
const APPROVED_RUN_KEY: PCWSTR =
    w!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run");
const RUN_VALUE: PCWSTR = w!("DesktopHubLite");
const APPROVED_ENABLED_BYTES: [u8; 12] = [0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

fn current_exe_path() -> Result<std::path::PathBuf, String> {
    std::env::current_exe().map_err(|_| "未找到当前程序".into())
}

fn current_command() -> Result<String, String> {
    format_startup_command(&current_exe_path()?)
}

fn read_startup_command() -> Result<Option<String>, String> {
    let mut data = [0u16; 2048];
    let mut bytes = std::mem::size_of_val(&data) as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            RUN_KEY,
            RUN_VALUE,
            RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ,
            None,
            Some(data.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
    };
    match status.0 {
        0 => {
            let length = data
                .iter()
                .position(|unit| *unit == 0)
                .unwrap_or(data.len());
            Ok(Some(String::from_utf16_lossy(&data[..length])))
        }
        2 | 3 => Ok(None),
        _ => Err(format!("无法读取自启项（Windows 错误 {}）", status.0)),
    }
}

fn read_startup_approved_bytes() -> Result<Option<Vec<u8>>, String> {
    let mut data = [0u8; 64];
    let mut bytes = data.len() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            APPROVED_RUN_KEY,
            RUN_VALUE,
            RRF_RT_REG_BINARY,
            None,
            Some(data.as_mut_ptr().cast()),
            Some(&mut bytes),
        )
    };
    match status.0 {
        0 => Ok(Some(data[..(bytes as usize).min(data.len())].to_vec())),
        2 | 3 => Ok(None),
        _ => Err(format!("无法读取系统启动审批状态（Windows 错误 {}）", status.0)),
    }
}

// === STARTUP_CORE_START ===
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupStatus {
    pub enabled: bool,
    pub conflict: bool,
    pub stale: bool,
    pub system_disabled: bool,
    /// 注册表 `Run\DesktopHubLite` 当前指向的可执行文件路径（无记录或无法解析时为 `None`）。
    pub configured_path: Option<String>,
    /// 注册表当前指向路径在 Windows 侧是否处于实际启用状态（未被 `StartupApproved` 禁用且目标存活）。
    pub configured_enabled: bool,
}

/// 剥离 Windows `\\?\UNC\` 与 `\\?\` 扩展路径前缀（优先处理 UNC 前缀，不区分大小写）。
fn strip_win_extended_prefix(raw: &str) -> std::borrow::Cow<'_, str> {
    if raw
        .get(..8)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case(r"\\?\UNC\"))
    {
        let rest = &raw[8..];
        if rest.trim().is_empty() {
            std::borrow::Cow::Borrowed("")
        } else {
            std::borrow::Cow::Owned(format!(r"\\{rest}"))
        }
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        std::borrow::Cow::Borrowed(rest)
    } else {
        std::borrow::Cow::Borrowed(raw)
    }
}

/// 在无引号命令行中按 `.exe` 词尾边界（不区分大小写，后接末尾或空白）提取可执行文件路径；找不到时回退到首个空白分段。
fn extract_unquoted_exe_path(trimmed: &str) -> Option<&str> {
    let bytes = trimmed.as_bytes();
    for (idx, window) in bytes.windows(4).enumerate() {
        if window.eq_ignore_ascii_case(b".exe") {
            let end = idx + 4;
            if trimmed.is_char_boundary(idx)
                && trimmed[end..].chars().next().map_or(true, char::is_whitespace)
            {
                return Some(&trimmed[..end]);
            }
        }
    }
    trimmed.split_whitespace().next()
}

/// 解析注册表启动命令中的可执行文件路径（支持带引号、无引号含空格及参数格式）。
pub fn parse_startup_exe_path(raw: &str) -> Option<std::path::PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let exe_path = if let Some(rest) = trimmed.strip_prefix('"') {
        rest.split('"').next()?
    } else {
        extract_unquoted_exe_path(trimmed)?
    };
    let clean = exe_path.trim();
    if clean.is_empty() {
        None
    } else {
        Some(std::path::PathBuf::from(clean))
    }
}

fn normalize_win_path_key(path: &std::path::Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = strip_win_extended_prefix(&raw);
    stripped
        .chars()
        .map(|ch| if ch == '/' { '\\' } else { ch.to_ascii_lowercase() })
        .collect()
}

pub fn paths_match_win(a: &std::path::Path, b: &std::path::Path) -> bool {
    normalize_win_path_key(a) == normalize_win_path_key(b)
}

/// 判断 `Explorer\StartupApproved\Run` 二进制值是否表示被系统/任务管理器禁用（首字节最低位为 1，如 0x01/0x03）。
pub fn is_startup_approved_disabled(bytes: Option<&[u8]>) -> bool {
    bytes.and_then(|b| b.first()).is_some_and(|flag| flag & 1 != 0)
}

/// 综合评估当前程序路径、注册表 Run 命令、目标文件存活状态与系统审批状态。
pub fn evaluate_startup_status(
    current_exe: &std::path::Path,
    actual_command: Option<&str>,
    actual_target_exists: bool,
    approved_bytes: Option<&[u8]>,
) -> StartupStatus {
    let Some(raw) = actual_command else {
        return StartupStatus {
            enabled: false,
            conflict: false,
            stale: false,
            system_disabled: false,
            configured_path: None,
            configured_enabled: false,
        };
    };
    let system_disabled = is_startup_approved_disabled(approved_bytes);
    let Some(actual_exe) = parse_startup_exe_path(raw) else {
        return StartupStatus {
            enabled: false,
            conflict: false,
            stale: true,
            system_disabled,
            configured_path: None,
            configured_enabled: false,
        };
    };
    let configured_path = Some(actual_exe.to_string_lossy().into_owned());
    if paths_match_win(&actual_exe, current_exe) {
        return StartupStatus {
            enabled: !system_disabled,
            conflict: false,
            stale: false,
            system_disabled,
            configured_path,
            configured_enabled: !system_disabled,
        };
    }
    if actual_target_exists {
        StartupStatus {
            enabled: false,
            conflict: true,
            stale: false,
            system_disabled,
            configured_path,
            configured_enabled: !system_disabled,
        }
    } else {
        StartupStatus {
            enabled: false,
            conflict: false,
            stale: true,
            system_disabled,
            configured_path,
            configured_enabled: false,
        }
    }
}

/// 校验当前操作是否允许修改注册表自启项：存在其他有效路径冲突时，仅在用户显式确认接管（`takeover == true`）后放行。
pub fn can_mutate_startup(status: &StartupStatus, takeover: bool) -> Result<(), &'static str> {
    if status.conflict && !takeover {
        return Err("已存在其他有效路径的 DesktopHub Lite 自启项；未覆盖或删除");
    }
    Ok(())
}

/// 格式化 Windows Run 自启命令行：剥离 `\\?\UNC\` / `\\?\` 扩展前缀并统一 `/` 为 `\`，返回带双引号的路径。
pub fn format_startup_command(exe_path: &std::path::Path) -> Result<String, String> {
    let raw = exe_path.to_str().ok_or("程序路径不是有效 Unicode")?;
    let trimmed = raw.trim();
    let stripped_cow = strip_win_extended_prefix(trimmed);
    let stripped = stripped_cow.trim();
    if stripped.is_empty() {
        return Err("程序路径为空".into());
    }
    let normalized: String = stripped
        .chars()
        .map(|ch| if ch == '/' { '\\' } else { ch })
        .collect();
    Ok(format!("\"{normalized}\""))
}

/// 判断路径是否属于测试进程或 Cargo deps 目录，防止测试代码误修改真实系统注册表。
pub fn is_unsafe_test_exe_path(path: &std::path::Path) -> bool {
    let key = normalize_win_path_key(path);
    key.contains(r"\target\debug\deps\")
        || key.contains(r"\target\release\deps\")
        || key.contains(r"\debug\deps\")
        || key.contains(r"\release\deps\")
        || key.contains(r"\target\deps\")
        || key.ends_with("_test.exe")
}

/// 开机自启启动时自愈决策结果。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StartupHealPlan {
    pub persist_preference: Option<bool>,
    pub repair_registry: bool,
}

/// 根据持久化意图与当前注册表状态决定启动时是否需要自愈注册表或补写意图。
pub fn decide_startup_heal(
    saved_preference: Option<bool>,
    current_exe: &std::path::Path,
    actual_command: Option<&str>,
    actual_target_exists: bool,
    approved_bytes: Option<&[u8]>,
) -> StartupHealPlan {
    if saved_preference == Some(false) {
        return StartupHealPlan {
            persist_preference: None,
            repair_registry: false,
        };
    }
    let status = evaluate_startup_status(
        current_exe,
        actual_command,
        actual_target_exists,
        approved_bytes,
    );
    if status.conflict {
        return StartupHealPlan {
            persist_preference: None,
            repair_registry: false,
        };
    }
    let needs_rewrite = !status.enabled
        || format_startup_command(current_exe).ok().as_deref() != actual_command.map(str::trim);
    match saved_preference {
        Some(true) => {
            // 用户明确拍板要求的自启自愈策略：开启自启后每次启动自动同步当前 exe 路径并恢复被系统标记禁用的启动审批位（0x03 -> 0x02）。
            StartupHealPlan {
                persist_preference: None,
                repair_registry: needs_rewrite,
            }
        }
        None => {
            if actual_command.is_some() {
                StartupHealPlan {
                    persist_preference: Some(true),
                    repair_registry: needs_rewrite,
                }
            } else {
                StartupHealPlan {
                    persist_preference: None,
                    repair_registry: false,
                }
            }
        }
        Some(false) => StartupHealPlan {
            persist_preference: None,
            repair_registry: false,
        },
    }
}

#[cfg(test)]
mod startup_tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn missing_run_entry_reports_disabled_without_conflict() {
        let cur = Path::new(r"D:\apply\DesktopHub-Lite\DesktopHub-Lite.exe");
        assert_eq!(
            evaluate_startup_status(cur, None, false, None),
            StartupStatus {
                enabled: false,
                conflict: false,
                stale: false,
                system_disabled: false,
                configured_path: None,
                configured_enabled: false,
            }
        );
    }

    #[test]
    fn matching_exe_respects_startup_approved_flag() {
        let cur = Path::new(r"D:\apply\DesktopHub-Lite\DesktopHub-Lite.exe");
        let cmd = Some(r#""d:\Apply\DesktopHub-Lite\DesktopHub-Lite.exe""#);
        let expected_path = Some(r"d:\Apply\DesktopHub-Lite\DesktopHub-Lite.exe".to_string());
        // 未设置 StartupApproved 时视为正常启用
        assert_eq!(
            evaluate_startup_status(cur, cmd, true, None),
            StartupStatus {
                enabled: true,
                conflict: false,
                stale: false,
                system_disabled: false,
                configured_path: expected_path.clone(),
                configured_enabled: true,
            }
        );
        // 0x02 表示显式启用
        let enabled_bytes = [0x02u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        assert_eq!(
            evaluate_startup_status(cur, cmd, true, Some(&enabled_bytes)),
            StartupStatus {
                enabled: true,
                conflict: false,
                stale: false,
                system_disabled: false,
                configured_path: expected_path.clone(),
                configured_enabled: true,
            }
        );
        // 0x03 表示在任务管理器/系统设置中被禁用
        let disabled_bytes = [0x03u8, 0, 0, 0, 0x05, 0xF4, 0x08, 0x46, 0xBF, 0x7B, 0xDD, 0x01];
        assert_eq!(
            evaluate_startup_status(cur, cmd, true, Some(&disabled_bytes)),
            StartupStatus {
                enabled: false,
                conflict: false,
                stale: false,
                system_disabled: true,
                configured_path: expected_path,
                configured_enabled: false,
            }
        );
    }

    #[test]
    fn deleted_old_package_path_is_stale_and_recoverable_not_conflict() {
        let cur = Path::new(r"D:\apply\DesktopHub-Lite\DesktopHub-Lite.exe");
        let old_deleted = Some(
            r#""D:\codex\DesktopHub-work\packages\DesktopHub-Lite-0.1.3-win-x64-20261121-101518\DesktopHub-Lite.exe""#,
        );
        let disabled_bytes = [0x03u8, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8];
        assert_eq!(
            evaluate_startup_status(cur, old_deleted, false, Some(&disabled_bytes)),
            StartupStatus {
                enabled: false,
                conflict: false,
                stale: true,
                system_disabled: true,
                configured_path: Some(
                    r"D:\codex\DesktopHub-work\packages\DesktopHub-Lite-0.1.3-win-x64-20261121-101518\DesktopHub-Lite.exe"
                        .to_string()
                ),
                configured_enabled: false,
            }
        );
    }

    #[test]
    fn existing_other_path_keeps_conflict_protection_and_reports_real_windows_state() {
        let cur = Path::new(r"D:\codex\DesktopHub-work\packages\DesktopHub-Lite-0.1.3\DesktopHub-Lite.exe");
        let other_live = Some(r#""D:\apply\DesktopHub-Lite\DesktopHub-Lite.exe""#);
        let enabled_02 = [0x02u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let disabled_03 = [0x03u8, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8];

        // 另一有效路径已在 Windows 启用：如实暴露 configured_path 与 configured_enabled=true
        let active_conflict = evaluate_startup_status(cur, other_live, true, Some(&enabled_02));
        assert_eq!(
            active_conflict,
            StartupStatus {
                enabled: false,
                conflict: true,
                stale: false,
                system_disabled: false,
                configured_path: Some(r"D:\apply\DesktopHub-Lite\DesktopHub-Lite.exe".to_string()),
                configured_enabled: true,
            }
        );
        // 未显式接管时保持冲突保护，用户显式确认接管时放行
        assert!(can_mutate_startup(&active_conflict, false).is_err());
        assert!(can_mutate_startup(&active_conflict, true).is_ok());

        // 另一有效路径被系统禁用：如实暴露 system_disabled=true 与 configured_enabled=false
        let disabled_conflict = evaluate_startup_status(cur, other_live, true, Some(&disabled_03));
        assert_eq!(
            disabled_conflict,
            StartupStatus {
                enabled: false,
                conflict: true,
                stale: false,
                system_disabled: true,
                configured_path: Some(r"D:\apply\DesktopHub-Lite\DesktopHub-Lite.exe".to_string()),
                configured_enabled: false,
            }
        );
    }

    #[test]
    fn format_startup_command_strips_extended_prefix_and_normalizes_slashes() {
        assert_eq!(
            format_startup_command(Path::new(r"\\?\D:/apply/DesktopHub-Lite/DesktopHub-Lite.exe")),
            Ok(r#""D:\apply\DesktopHub-Lite\DesktopHub-Lite.exe""#.to_string())
        );
        assert_eq!(
            format_startup_command(Path::new(r"D:\apply\DesktopHub-Lite\DesktopHub-Lite.exe")),
            Ok(r#""D:\apply\DesktopHub-Lite\DesktopHub-Lite.exe""#.to_string())
        );
        assert!(format_startup_command(Path::new("")).is_err());
        assert!(format_startup_command(Path::new(r"\\?\")).is_err());
        assert!(format_startup_command(Path::new(r"\\?\UNC\")).is_err());
    }

    #[test]
    fn unc_extended_prefix_normalizes_and_matches() {
        assert_eq!(
            format_startup_command(Path::new(r"\\?\UNC\server\share\DesktopHub-Lite.exe")),
            Ok(r#""\\server\share\DesktopHub-Lite.exe""#.to_string())
        );
        assert_eq!(
            format_startup_command(Path::new(r"\\?\unc\server\share/DesktopHub-Lite.exe")),
            Ok(r#""\\server\share\DesktopHub-Lite.exe""#.to_string())
        );
        assert!(paths_match_win(
            Path::new(r"\\?\UNC\Server\Share\DesktopHub-Lite.exe"),
            Path::new(r"\\server\share\DesktopHub-Lite.exe")
        ));
    }

    #[test]
    fn parse_startup_exe_path_handles_unquoted_spaces_and_args() {
        assert_eq!(
            parse_startup_exe_path(r"C:\Program Files\DesktopHub Lite\DesktopHub-Lite.exe"),
            Some(std::path::PathBuf::from(
                r"C:\Program Files\DesktopHub Lite\DesktopHub-Lite.exe"
            ))
        );
        assert_eq!(
            parse_startup_exe_path(
                r"C:\Program Files\DesktopHub Lite\DesktopHub-Lite.exe --minimized"
            ),
            Some(std::path::PathBuf::from(
                r"C:\Program Files\DesktopHub Lite\DesktopHub-Lite.exe"
            ))
        );
        assert_eq!(
            parse_startup_exe_path(
                r"  C:\Program Files\DesktopHub Lite\DesktopHub-Lite.EXE   --minimized --tray "
            ),
            Some(std::path::PathBuf::from(
                r"C:\Program Files\DesktopHub Lite\DesktopHub-Lite.EXE"
            ))
        );
        assert_eq!(
            parse_startup_exe_path(r"C:\Tools\my.exe.dir\DesktopHub-Lite.exe --minimized"),
            Some(std::path::PathBuf::from(
                r"C:\Tools\my.exe.dir\DesktopHub-Lite.exe"
            ))
        );
        assert_eq!(
            parse_startup_exe_path(r"C:\Tools\launcher.lnk --arg"),
            Some(std::path::PathBuf::from(r"C:\Tools\launcher.lnk"))
        );
    }

    #[test]
    fn startup_approved_disabled_recognizes_enabled_and_disabled_bytes() {
        assert!(!is_startup_approved_disabled(None));
        let enabled_02 = [0x02u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let enabled_06 = [0x06u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let disabled_01 = [0x01u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let disabled_03 = [0x03u8, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8];
        assert!(!is_startup_approved_disabled(Some(&enabled_02)));
        assert!(!is_startup_approved_disabled(Some(&enabled_06)));
        assert!(is_startup_approved_disabled(Some(&disabled_01)));
        assert!(is_startup_approved_disabled(Some(&disabled_03)));
    }

    #[test]
    fn decide_startup_heal_covers_upgrade_repair_manual_off_and_conflict() {
        let cur = Path::new(r"D:\apply\DesktopHub-Lite\DesktopHub-Lite.exe");
        let canonical = r#""D:\apply\DesktopHub-Lite\DesktopHub-Lite.exe""#;
        let disabled_03 = [0x03u8, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8];
        let enabled_02 = [0x02u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

        // 老版本升级 None + Run 存在 + 0x03 禁用：自动自愈并补写意图 Some(true)
        assert_eq!(
            decide_startup_heal(None, cur, Some(canonical), true, Some(&disabled_03)),
            StartupHealPlan {
                persist_preference: Some(true),
                repair_registry: true,
            }
        );

        // 老版本升级 None + Run 存在且规范启用：仅补写意图 Some(true)，不重复写注册表
        assert_eq!(
            decide_startup_heal(None, cur, Some(canonical), true, Some(&enabled_02)),
            StartupHealPlan {
                persist_preference: Some(true),
                repair_registry: false,
            }
        );

        // 老版本升级 None + Run 指向已删除旧版本路径：自动自愈并补写意图 Some(true)
        let old_deleted = r#""D:\old\DesktopHub-Lite-0.1.2\DesktopHub-Lite.exe""#;
        assert_eq!(
            decide_startup_heal(None, cur, Some(old_deleted), false, None),
            StartupHealPlan {
                persist_preference: Some(true),
                repair_registry: true,
            }
        );

        // 老版本升级 None + 无 Run：不误启用
        assert_eq!(
            decide_startup_heal(None, cur, None, false, None),
            StartupHealPlan {
                persist_preference: None,
                repair_registry: false,
            }
        );

        // 显式开启 Some(true) + 0x03 禁用：自愈注册表，不重复写偏好
        assert_eq!(
            decide_startup_heal(Some(true), cur, Some(canonical), true, Some(&disabled_03)),
            StartupHealPlan {
                persist_preference: None,
                repair_registry: true,
            }
        );

        // 手动关闭 Some(false)：即使 Run 存在或被禁用，也绝不再写回
        assert_eq!(
            decide_startup_heal(Some(false), cur, Some(canonical), true, Some(&disabled_03)),
            StartupHealPlan {
                persist_preference: None,
                repair_registry: false,
            }
        );
        assert_eq!(
            decide_startup_heal(Some(false), cur, None, false, None),
            StartupHealPlan {
                persist_preference: None,
                repair_registry: false,
            }
        );

        // 他路径存活冲突保护：无论 None 还是 Some(true) 均不覆盖
        let other_live = r#""D:\other\DesktopHub-Lite\DesktopHub-Lite.exe""#;
        assert_eq!(
            decide_startup_heal(None, cur, Some(other_live), true, None),
            StartupHealPlan {
                persist_preference: None,
                repair_registry: false,
            }
        );
        assert_eq!(
            decide_startup_heal(Some(true), cur, Some(other_live), true, None),
            StartupHealPlan {
                persist_preference: None,
                repair_registry: false,
            }
        );
    }

    #[test]
    fn is_unsafe_test_exe_path_blocks_cargo_and_test_binaries() {
        assert!(is_unsafe_test_exe_path(Path::new(
            r"D:\repo\target\debug\deps\desktophub_lite-1234.exe"
        )));
        assert!(is_unsafe_test_exe_path(Path::new(
            r"D:/repo/target/release/deps/runner.exe"
        )));
        assert!(is_unsafe_test_exe_path(Path::new(
            r"D:\repo\target\x86_64-pc-windows-msvc\debug\deps\desktophub_lite-1234.exe"
        )));
        assert!(is_unsafe_test_exe_path(Path::new(
            r"D:/repo/target/x86_64-pc-windows-gnu/release/deps/runner.exe"
        )));
        assert!(is_unsafe_test_exe_path(Path::new(
            r"\\?\C:\work\target\deps\check.exe"
        )));
        assert!(is_unsafe_test_exe_path(Path::new(
            r"C:\Temp\startup_test.exe"
        )));
        assert!(!is_unsafe_test_exe_path(Path::new(
            r"D:\apply\DesktopHub-Lite\DesktopHub-Lite.exe"
        )));
    }
}
// === STARTUP_CORE_END ===

/// 只读解析当前 Windows 登录启动项指向的旧版程序所在目录，供数据目录自动发现使用。
pub fn startup_exe_dir() -> Option<std::path::PathBuf> {
    let raw = read_startup_command().ok()??;
    parse_startup_exe_path(&raw)?.parent().map(|p| p.to_path_buf())
}

#[tauri::command(async)]
pub fn startup_status() -> Result<StartupStatus, String> {
    let current_exe = current_exe_path()?;
    let actual = read_startup_command()?;
    let target_exists = actual
        .as_deref()
        .and_then(parse_startup_exe_path)
        .is_some_and(|p| p.is_file());
    let approved = read_startup_approved_bytes()?;
    Ok(evaluate_startup_status(
        &current_exe,
        actual.as_deref(),
        target_exists,
        approved.as_deref(),
    ))
}

fn write_startup_registry_enabled(current_exe: &std::path::Path) -> Result<(), String> {
    if cfg!(test) || is_unsafe_test_exe_path(current_exe) {
        return Err("测试进程禁止修改真实 Windows 开机自启注册表".into());
    }
    let formatted = format_startup_command(current_exe)?;
    let command = HSTRING::from(formatted);
    let bytes = (command.len() as u32 + 1) * 2;
    let run_res = unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            RUN_KEY,
            RUN_VALUE,
            REG_SZ.0,
            Some(command.as_ptr().cast()),
            bytes,
        )
    };
    if run_res.0 != 0 {
        return Err(format!("无法写入自启项（Windows 错误 {}）", run_res.0));
    }
    // 同步将 StartupApproved\Run 置为启用态，解除任务管理器/系统设置残留的 0x03 禁用拦截。
    let approve_res = unsafe {
        RegSetKeyValueW(
            HKEY_CURRENT_USER,
            APPROVED_RUN_KEY,
            RUN_VALUE,
            REG_BINARY.0,
            Some(APPROVED_ENABLED_BYTES.as_ptr().cast()),
            APPROVED_ENABLED_BYTES.len() as u32,
        )
    };
    if approve_res.0 != 0 {
        return Err(format!(
            "无法恢复系统启动审批启用状态（Windows 错误 {}）",
            approve_res.0
        ));
    }
    Ok(())
}

/// 应用启动时检查并自愈开机自启注册表项，兼容旧版升级意图回填。
pub fn heal_startup_on_boot(app: &AppHandle) {
    if cfg!(test) || std::env::var("DESKTOPHUB_LITE_SELFTEST").is_ok() {
        return;
    }
    let Ok(current_exe) = current_exe_path() else {
        return;
    };
    if is_unsafe_test_exe_path(&current_exe) {
        return;
    }
    let saved_preference = app.state::<crate::AppState>().ui.snapshot().launch_at_login;
    let actual = match read_startup_command() {
        Ok(cmd) => cmd,
        Err(error) => {
            crate::log_warn!("启动自启自愈跳过（读取 Run 项失败）：{error}");
            return;
        }
    };
    let target_exists = actual
        .as_deref()
        .and_then(parse_startup_exe_path)
        .is_some_and(|p| p.is_file());
    let approved = match read_startup_approved_bytes() {
        Ok(bytes) => bytes,
        Err(error) => {
            crate::log_warn!("启动自启自愈跳过（读取 StartupApproved 失败）：{error}");
            return;
        }
    };
    let plan = decide_startup_heal(
        saved_preference,
        &current_exe,
        actual.as_deref(),
        target_exists,
        approved.as_deref(),
    );
    if plan.repair_registry {
        match write_startup_registry_enabled(&current_exe) {
            Ok(()) => crate::log_info!("已自动修复 Windows 开机自启注册表项：{}", current_exe.display()),
            Err(error) => {
                crate::log_warn!("自动修复 Windows 开机自启注册表失败：{error}");
                return;
            }
        }
    }
    if let Some(pref) = plan.persist_preference {
        if let Err(error) = crate::update_ui_preferences(app, |ui| ui.launch_at_login = Some(pref)) {
            crate::log_warn!("保存开机自启意图失败：{error}");
        }
    }
}

#[tauri::command(async)]
pub fn set_startup_enabled(
    app: AppHandle,
    enabled: bool,
    takeover: Option<bool>,
) -> Result<StartupStatus, String> {
    let status = startup_status()?;
    can_mutate_startup(&status, takeover.unwrap_or(false)).map_err(str::to_string)?;
    let current_exe = current_exe_path()?;
    if enabled {
        let expected_command = current_command()?;
        let actual_command = read_startup_command()?;
        let needs_write = !status.enabled
            || actual_command.as_deref().map(str::trim) != Some(expected_command.as_str());
        if needs_write {
            write_startup_registry_enabled(&current_exe)?;
        }
        crate::update_ui_preferences(&app, |ui| ui.launch_at_login = Some(true))?;
        broadcast_ui(&app);
    } else {
        if !(cfg!(test) || is_unsafe_test_exe_path(&current_exe)) {
            let del_run = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, RUN_KEY, RUN_VALUE) };
            if !matches!(del_run.0, 0 | 2 | 3) {
                return Err(format!("无法移除自启项（Windows 错误 {}）", del_run.0));
            }
            let del_approved =
                unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, APPROVED_RUN_KEY, RUN_VALUE) };
            if !matches!(del_approved.0, 0 | 2 | 3) {
                crate::log_warn!(
                    "清理 StartupApproved 启动审批记录失败（Windows 错误 {}）",
                    del_approved.0
                );
            }
        }
        crate::update_ui_preferences(&app, |ui| ui.launch_at_login = Some(false))?;
        broadcast_ui(&app);
    }
    startup_status()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    state: &'static str,
    current: &'static str,
    version: Option<String>,
    notes: Option<String>,
    details: String,
}
const CURRENT: &str = env!("CARGO_PKG_VERSION");
// Lite 单独认 lite-v*，决不把原版 WPF v1.0.0 当成可安装更新。
const RELEASES: &str = "https://api.github.com/repos/ddda222/DesktopHub/releases?per_page=30";
pub const RELEASE_PAGE: &str = "https://github.com/ddda222/DesktopHub/releases";

async fn check_update() -> UpdateStatus {
    let outcome = async {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "无法创建更新请求".to_string())?;
        let response = client
            .get(RELEASES)
            .header("User-Agent", "DesktopHub-Lite")
            .send()
            .await
            .map_err(|_| "无法连接 GitHub，请检查网络后重试".to_string())?;
        if matches!(response.status().as_u16(), 401 | 403 | 404) {
            return Err(
                "当前仓库为私有仓库，应用没有更新读取权限；可在已登录的 GitHub 页面查看".into(),
            );
        }
        if !response.status().is_success() {
            return Err(format!(
                "GitHub 更新检查失败（HTTP {}）",
                response.status().as_u16()
            ));
        }
        let releases: Vec<serde_json::Value> = response
            .json()
            .await
            .map_err(|_| "发布数据无法解析".to_string())?;
        let current = parse_version(CURRENT).unwrap_or_default();
        let latest = releases
            .iter()
            .filter(|release| {
                release["draft"].as_bool() == Some(false)
                    && release["prerelease"].as_bool() == Some(false)
            })
            .filter_map(|release| {
                let version = release["tag_name"].as_str()?.strip_prefix("lite-v")?;
                Some((parse_version(version)?, version, release["body"].as_str()))
            })
            .max_by_key(|release| release.0);
        let Some((version, name, notes)) = latest else {
            return Ok(UpdateStatus {
                state: "unavailable",
                current: CURRENT,
                version: None,
                notes: None,
                details: "没有找到 DesktopHub Lite 正式发布；旧版发布未计入".into(),
            });
        };
        Ok(UpdateStatus {
            state: if version > current {
                "available"
            } else {
                "current"
            },
            current: CURRENT,
            version: Some(name.into()),
            notes: notes.map(|text| text.chars().take(4000).collect()),
            details: if version > current {
                "发现新版本。未配置签名更新清单，应用内安装不可用".into()
            } else {
                "当前已是最新正式版本".into()
            },
        })
    }
    .await;
    outcome.unwrap_or_else(|details| UpdateStatus {
        state: "error",
        current: CURRENT,
        version: None,
        notes: None,
        details,
    })
}

fn parse_version(version: &str) -> Option<(u32, u32, u32)> {
    let mut parts = version.split('.');
    let result = (
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
    );
    parts.next().is_none().then_some(result)
}

#[tauri::command]
pub async fn check_deskhub_updates(state: State<'_, AppState>) -> Result<UpdateStatus, String> {
    let _guard = state.update_check_gate.lock().await;
    let result = check_update().await;
    *state
        .update_status
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(result.clone());
    Ok(result)
}

#[tauri::command]
pub fn last_deskhub_update(state: State<'_, AppState>) -> Option<UpdateStatus> {
    state
        .update_status
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

#[tauri::command(async)]
pub fn open_deskhub_release_page() -> Result<(), String> {
    crate::launcher::launch(RELEASE_PAGE)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_window_occupancy_distinguishes_normal_maximized_and_fullscreen() {
        let monitor = (0, 0, 1920, 1080);
        let work_with_taskbar = (0, 0, 1920, 1032);

        // 1. 普通非最大化窗口
        assert_eq!(
            classify_window_occupancy(false, true, (120, 80, 1280, 800), monitor, work_with_taskbar),
            ScreenOccupancy::Normal
        );

        // 2. 带任务栏的普通最大化窗口（仅铺满工作区）
        assert_eq!(
            classify_window_occupancy(true, true, work_with_taskbar, monitor, work_with_taskbar),
            ScreenOccupancy::Maximized
        );

        // 3. 自动隐藏任务栏时带标题栏的最大化窗口（工作区与显示器同尺寸且有标题栏）
        assert_eq!(
            classify_window_occupancy(true, true, monitor, monitor, monitor),
            ScreenOccupancy::Maximized
        );

        // 4. 覆盖显示器的真全屏窗口（全屏游戏 / 视频 / F11 无标题栏或全屏覆盖）
        assert_eq!(
            classify_window_occupancy(false, false, monitor, monitor, work_with_taskbar),
            ScreenOccupancy::ExclusiveFullscreen
        );
        assert_eq!(
            classify_window_occupancy(true, false, monitor, monitor, monitor),
            ScreenOccupancy::ExclusiveFullscreen
        );
    }

    #[test]
    fn should_suppress_for_occupancy_truth_table() {
        let cases = [
            // (avoid_fullscreen, keep_capsule_visible, occupancy, expected)
            (false, false, ScreenOccupancy::Normal, false),
            (false, false, ScreenOccupancy::Maximized, false),
            (false, false, ScreenOccupancy::ExclusiveFullscreen, false),
            (false, true, ScreenOccupancy::Normal, false),
            (false, true, ScreenOccupancy::Maximized, false),
            (false, true, ScreenOccupancy::ExclusiveFullscreen, false),
            (true, false, ScreenOccupancy::Normal, false),
            (true, false, ScreenOccupancy::Maximized, true),
            (true, false, ScreenOccupancy::ExclusiveFullscreen, true),
            (true, true, ScreenOccupancy::Normal, false),
            (true, true, ScreenOccupancy::Maximized, false),
            (true, true, ScreenOccupancy::ExclusiveFullscreen, true),
        ];
        for (avoid, keep_visible, occupancy, expected) in cases {
            assert_eq!(
                should_suppress_for_occupancy(avoid, keep_visible, occupancy),
                expected,
                "failed for avoid={avoid}, keep_visible={keep_visible}, occupancy={occupancy:?}"
            );
        }
    }

    #[test]
    fn legacy_ui_preferences_without_keep_capsule_visible_defaults_to_false() {
        assert!(!IslandAppearance::default().keep_capsule_visible);
        let legacy_json = r#"{
            "activeCategoryId": "all",
            "theme": "dark",
            "islandAppearance": {
                "scale": 100,
                "avoidFullscreen": true
            }
        }"#;
        let prefs: UiPreferences = serde_json::from_str(legacy_json).unwrap();
        assert!(!prefs.island_appearance.keep_capsule_visible);
        assert!(prefs.island_appearance.avoid_fullscreen);
        assert_eq!(prefs.island_appearance.scale, 100);
    }

    #[test]
    fn legacy_step_and_unroll_motion_modes_fallback_smoothly_to_glide() {
        assert!(!IslandAppearance::valid_motion_mode("step"));
        assert!(!IslandAppearance::valid_motion_mode("unroll"));
        for valid in ["glide", "sweep", "bounce", "focus", "flicker"] {
            assert!(IslandAppearance::valid_motion_mode(valid));
        }
        for legacy in ["step", "unroll"] {
            let mut app = IslandAppearance::default();
            app.motion = legacy.into();
            let normalized = app.normalized_on_load();
            assert_eq!(normalized.motion, "glide");
            assert_eq!(IslandAppearance::normalize_motion_mode(legacy), "glide");
        }
    }

    #[test]
    fn weather_appearance_fields_default_and_normalize() {
        let def = IslandAppearance::default();
        assert!(def.show_weather);
        assert!(def.show_clock);
        assert!(def.weather_city.is_empty());
        assert_eq!(def.weather_lat, None);
        assert_eq!(def.weather_lon, None);

        // 旧配置缺少天气与时间字段时平滑回退默认开启与自动定位
        let legacy: IslandAppearance = serde_json::from_str(r#"{"scale":100}"#).unwrap();
        assert!(legacy.show_weather);
        assert!(legacy.show_clock);
        assert!(legacy.weather_city.is_empty());

        // 允许全部 4 项系统指标取消勾选（收起态 7 项自由勾选）
        let mut all_off = IslandAppearance::default();
        all_off.telemetry_net = false;
        all_off.telemetry_cpu = false;
        all_off.telemetry_gpu = false;
        all_off.telemetry_memory = false;
        all_off.show_weather = false;
        all_off.show_clock = false;
        all_off.telemetry_peripherals = false;
        let all_off_norm = all_off.normalized_on_load();
        assert_eq!(all_off_norm.telemetry_mode, "smart");
        assert!(!all_off_norm.show_clock && !all_off_norm.show_weather);

        // 非法或单边经纬度自动清零，城市名裁剪空白与超长部分
        let mut custom = IslandAppearance::default();
        custom.weather_city = format!("  {}  ", "上海".repeat(40));
        custom.weather_lat = Some(31.23);
        custom.weather_lon = None;
        let normalized = custom.normalized_on_load();
        assert_eq!(normalized.weather_city.chars().count(), 64);
        assert_eq!(normalized.weather_lat, None);
        assert_eq!(normalized.weather_lon, None);

        let mut out_of_range = IslandAppearance::default();
        out_of_range.weather_lat = Some(95.0);
        out_of_range.weather_lon = Some(121.4);
        let normalized = out_of_range.normalized_on_load();
        assert_eq!(normalized.weather_lat, None);
        assert_eq!(normalized.weather_lon, None);

        let mut valid = IslandAppearance::default();
        valid.weather_city = "  上海  ".into();
        valid.weather_lat = Some(31.2304);
        valid.weather_lon = Some(121.4737);
        let normalized = valid.normalized_on_load();
        assert_eq!(normalized.weather_city, "上海");
        assert_eq!(normalized.weather_lat, Some(31.2304));
        assert_eq!(normalized.weather_lon, Some(121.4737));
    }

    #[test]
    fn particle_effects_defaults_false_and_startup_splash_is_independent() {
        let def = IslandAppearance::default();
        assert!(!def.particle_effects);
        assert!(def.startup_splash);
        assert!(!IslandAppearance::default_particle_effects());
        assert!(IslandAppearance::default_startup_splash());

        // 缺省字段反序列化时日常微粒默认关闭，开机汇聚默认开启
        let legacy: IslandAppearance = serde_json::from_str(r#"{"scale":100}"#).unwrap();
        assert!(!legacy.particle_effects);
        assert!(legacy.startup_splash);

        // 显式开启日常微粒可正常保留
        let enabled: IslandAppearance =
            serde_json::from_str(r#"{"particleEffects":true}"#).unwrap();
        assert!(enabled.particle_effects);
        assert!(enabled.startup_splash);

        // 开机纳米聚合动画判定完全独立于日常微粒开关
        assert!(def.should_play_startup_splash(false, false, false));
        assert!(!def.should_play_startup_splash(true, false, false));
        assert!(!def.should_play_startup_splash(false, true, false));
        assert!(!def.should_play_startup_splash(false, false, true));

        let mut splash_off = IslandAppearance::default();
        splash_off.particle_effects = true;
        splash_off.startup_splash = false;
        assert!(!splash_off.should_play_startup_splash(false, false, false));
    }

    #[test]
    fn foreground_watch_short_circuits_and_filters_win_events() {
        assert!(!should_evaluate_fullscreen_occupancy(false, false));
        assert!(should_evaluate_fullscreen_occupancy(false, true));
        assert!(should_evaluate_fullscreen_occupancy(true, false));

        // 过滤子控件与空 HWND 噪音
        assert!(!should_handle_win_event(0x0003, 0, 0, false, true, true));
        assert!(!should_handle_win_event(0x0003, -1, 0, true, true, true));
        assert!(!should_handle_win_event(0x0003, 0, 1, true, true, true));

        // 前台切换与最小化事件始终处理
        assert!(should_handle_win_event(0x0003, 0, 0, true, false, false));
        assert!(should_handle_win_event(0x0016, 0, 0, true, false, false));
        assert!(should_handle_win_event(0x0017, 0, 0, true, false, false));

        // LOCATIONCHANGE 仅在开启避让且命中当前前台窗口时触发
        assert!(should_handle_win_event(0x800B, 0, 0, true, true, true));
        assert!(!should_handle_win_event(0x800B, 0, 0, true, false, true));
        assert!(!should_handle_win_event(0x800B, 0, 0, true, true, false));
    }
}
