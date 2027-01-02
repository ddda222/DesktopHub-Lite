//! `Alt+Tab` 自定义窗口切换器后端引擎：
//! - 真实 Z-order MRU 顶层窗口枚举（严格排除工具窗、透明穿透窗、cloaked、壳层与自身进程）；
//! - 进程路径级图标与名称内存缓存，首帧枚举 `< 8ms` 秒开；
//! - 两段式异步预览缩略图（严格 RAII 封装 GDI 句柄 + `generation` 取消防残留 + WinRT JPEG 快速编码回退 PNG）；
//! - 极速快切（轻敲 `Alt+Tab` 即松 `Alt` 直接切换目标窗口，零闪窗零卡键）。

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize};

use super::keys::{self, SwitcherNavDir, TakeoverKeyAction};

pub const ALTTAB_SESSION_OPEN_EVENT: &str = "alttab-session-open";
pub const ALTTAB_SELECTION_CHANGED_EVENT: &str = "alttab-selection-changed";
pub const ALTTAB_THUMBNAILS_BATCH_EVENT: &str = "alttab-thumbnails-batch";
pub const ALTTAB_WINDOW_REMOVED_EVENT: &str = "alttab-window-removed";
pub const ALTTAB_FOCUS_SEARCH_EVENT: &str = "alttab-focus-search";
pub const ALTTAB_SESSION_CLOSED_EVENT: &str = "alttab-session-closed";

const MAX_THUMB_W: u32 = 560;
const MAX_THUMB_H: u32 = 350;
const MAX_THUMB_WINDOWS: usize = 16;
const THUMB_HOT_TTL: Duration = Duration::from_secs(3);
const THUMB_CACHE_MAX: usize = 32;
const THUMB_WORKERS: usize = 4;

static CURRENT_GENERATION: AtomicU64 = AtomicU64::new(0);
static SHOWN_AT_MS: AtomicU64 = AtomicU64::new(0);
static PREWARM_SUSPEND_GEN: AtomicU64 = AtomicU64::new(0);
static SWITCHER_GATE: OnceLock<Mutex<()>> = OnceLock::new();

/// 预热隐藏切换器副窗完成前端水合后自动执行 `SetIsVisible(false) + TrySuspend()` 的延迟毫秒数。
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
static SESSION: OnceLock<Mutex<SwitcherSession>> = OnceLock::new();
static APP_META_CACHE: OnceLock<Mutex<HashMap<String, CachedAppMeta>>> = OnceLock::new();
static ICON_CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
static THUMB_CACHE: OnceLock<Mutex<HashMap<isize, (Instant, String)>>> = OnceLock::new();

#[derive(Clone, Debug)]
struct CachedAppMeta {
    app_name: String,
    exe_name: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchWindowItem {
    pub hwnd: isize,
    pub title: String,
    pub app_name: String,
    pub exe_name: String,
    pub pid: u32,
    pub minimized: bool,
    pub icon_data_url: Option<String>,
    pub thumbnail_data_url: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchWindowListPayload {
    pub generation: u64,
    pub windows: Vec<SwitchWindowItem>,
    pub selected_index: usize,
    pub columns: usize,
    pub pinned_search: bool,
    pub style: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SelectionChangedPayload {
    generation: u64,
    selected_index: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ThumbnailPatchItem {
    hwnd: isize,
    thumbnail_data_url: Option<String>,
    icon_data_url: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ThumbnailBatchPayload {
    generation: u64,
    items: Vec<ThumbnailPatchItem>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowRemovedPayload {
    generation: u64,
    hwnd: isize,
    selected_index: usize,
}

/// 纯函数过滤输入快照（便于零 Win32 依赖完整单测）。
#[derive(Clone, Copy, Debug)]
pub struct WindowFilterInput<'a> {
    pub visible: bool,
    pub title_empty: bool,
    pub pid: u32,
    pub self_pid: u32,
    pub ex_style: u32,
    pub has_owner: bool,
    pub tasklist_deleted: bool,
    pub cloaked: bool,
    pub class_name: &'a str,
}

/// 严格判断某个顶层窗口是否应出现在 `Alt+Tab` 切换列表中。
pub fn should_include_window(input: &WindowFilterInput<'_>) -> bool {
    const WS_EX_TRANSPARENT: u32 = 0x0000_0020;
    const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
    const WS_EX_APPWINDOW: u32 = 0x0004_0000;
    const WS_EX_LAYERED: u32 = 0x0008_0000;
    const WS_EX_NOACTIVATE: u32 = 0x0800_0000;

    if !input.visible || input.title_empty || input.pid == 0 || input.pid == input.self_pid {
        return false;
    }
    if (input.ex_style & (WS_EX_TRANSPARENT | WS_EX_LAYERED))
        == (WS_EX_TRANSPARENT | WS_EX_LAYERED)
    {
        return false;
    }
    let forced_app = (input.ex_style & WS_EX_APPWINDOW) != 0;
    if !forced_app
        && ((input.ex_style & WS_EX_TOOLWINDOW) != 0
            || (input.ex_style & WS_EX_NOACTIVATE) != 0
            || input.has_owner)
    {
        return false;
    }
    if input.tasklist_deleted || input.cloaked {
        return false;
    }
    !matches!(
        input.class_name,
        "Progman"
            | "WorkerW"
            | "Shell_TrayWnd"
            | "Shell_SecondaryTrayWnd"
            | "MultitaskingViewFrame"
            | "XamlExplorerHostIslandWindow"
            | "ForegroundStaging"
    )
}

/// 等比计算预览缩略图输出宽高（保持原始比例并严格限制在 `max_w × max_h` 内）。
pub fn compute_thumbnail_dimensions(
    src_w: u32,
    src_h: u32,
    max_w: u32,
    max_h: u32,
) -> Option<(u32, u32)> {
    if src_w == 0 || src_h == 0 || max_w == 0 || max_h == 0 {
        return None;
    }
    let scale_w = f64::from(max_w) / f64::from(src_w);
    let scale_h = f64::from(max_h) / f64::from(src_h);
    let scale = scale_w.min(scale_h).min(1.0);
    let out_w = (f64::from(src_w) * scale).round().max(1.0) as u32;
    let out_h = (f64::from(src_h) * scale).round().max(1.0) as u32;
    Some((out_w.min(max_w), out_h.min(max_h)))
}

/// 按切换器样式与窗口数量计算自适应逻辑窗体尺寸与列数 `(width, height, columns)`。
pub fn compute_switcher_layout_for_style(count: usize, style: &str) -> (f64, f64, usize) {
    let normalized = super::config::normalize_alt_tab_style(style);
    if normalized == super::config::ALT_TAB_STYLE_COVERFLOW {
        // 方案 B：全透明无外盒 3D 封面流画布（无搜索条，放大居中封面并留足投影与光晕缓冲）。
        return (1040.0, 500.0, 1);
    }
    match count {
        0..=1 => (440.0, 328.0, 1),
        2 => (566.0, 328.0, 2),
        3 => (816.0, 328.0, 3),
        4 => (580.0, 492.0, 2),
        5 | 6 => (816.0, 492.0, 3),
        7 | 8 => (900.0, 456.0, 4),
        _ => (900.0, 536.0, 4),
    }
}

/// 按默认方案 A（`"spotlight"`）计算自适应逻辑窗体尺寸与列数 `(width, height, columns)`。
#[cfg_attr(not(test), allow(dead_code))]
pub fn compute_switcher_layout(count: usize) -> (f64, f64, usize) {
    compute_switcher_layout_for_style(count, super::config::ALT_TAB_STYLE_SPOTLIGHT)
}

/// 纯 Rust 切换器权威会话状态机（无 Win32 副作用，全路径可单测）。
#[derive(Debug)]
pub struct SwitcherSession {
    pub open: bool,
    pub pinned_search: bool,
    pub generation: u64,
    pub windows: Vec<SwitchWindowItem>,
    pub selected_index: usize,
    pub columns: usize,
    pub style: String,
}

impl Default for SwitcherSession {
    fn default() -> Self {
        Self {
            open: false,
            pinned_search: false,
            generation: 0,
            windows: Vec::new(),
            selected_index: 0,
            columns: 1,
            style: super::config::default_alt_tab_style(),
        }
    }
}

impl SwitcherSession {
    pub fn begin_with_style(
        &mut self,
        windows: Vec<SwitchWindowItem>,
        reverse: bool,
        generation: u64,
        style: &str,
    ) {
        let normalized_style = super::config::normalize_alt_tab_style(style);
        let len = windows.len();
        let (_, _, cols) = compute_switcher_layout_for_style(len, &normalized_style);
        self.open = len > 0;
        self.pinned_search = false;
        self.generation = generation;
        self.windows = windows;
        self.columns = cols;
        self.style = normalized_style;
        self.selected_index = if len <= 1 {
            0
        } else if reverse {
            len - 1
        } else {
            1
        };
    }

    #[cfg(test)]
    pub fn begin(&mut self, windows: Vec<SwitchWindowItem>, reverse: bool, generation: u64) {
        self.begin_with_style(
            windows,
            reverse,
            generation,
            super::config::ALT_TAB_STYLE_SPOTLIGHT,
        );
    }

    pub fn step(&mut self, reverse: bool) -> Option<usize> {
        let len = self.windows.len();
        if !self.open || len == 0 {
            return None;
        }
        self.selected_index = if reverse {
            (self.selected_index + len - 1) % len
        } else {
            (self.selected_index + 1) % len
        };
        Some(self.selected_index)
    }

    pub fn navigate(&mut self, dir: SwitcherNavDir) -> Option<usize> {
        let len = self.windows.len();
        if !self.open || len == 0 {
            return None;
        }
        let cols = self.columns.max(1);
        let cur = self.selected_index.min(len - 1);
        let next = match dir {
            SwitcherNavDir::Left => (cur + len - 1) % len,
            SwitcherNavDir::Right => (cur + 1) % len,
            SwitcherNavDir::Up => {
                if cur >= cols {
                    cur - cols
                } else {
                    let col = cur % cols;
                    let last_row_start = ((len - 1) / cols) * cols;
                    let candidate = last_row_start + col;
                    if candidate < len {
                        candidate
                    } else {
                        len - 1
                    }
                }
            }
            SwitcherNavDir::Down => {
                if cur + cols < len {
                    cur + cols
                } else {
                    let col = cur % cols;
                    col.min(len - 1)
                }
            }
        };
        self.selected_index = next;
        Some(next)
    }

    pub fn digit(&mut self, index: u8) -> Option<isize> {
        let idx = index as usize;
        if !self.open || idx >= self.windows.len() {
            return None;
        }
        let target = self.windows[idx].hwnd;
        self.cancel();
        Some(target)
    }

    /// 同步前端鼠标滚轮 / 指示点 / 点击侧卡 / 悬停所选的卡片索引（丢弃过期 generation）。
    pub fn select_index(&mut self, generation: u64, index: usize) -> Option<usize> {
        if !self.open || self.generation != generation || self.windows.is_empty() {
            return None;
        }
        let bounded = index.min(self.windows.len() - 1);
        self.selected_index = bounded;
        Some(bounded)
    }

    pub fn selected_hwnd(&self) -> Option<isize> {
        if !self.open {
            return None;
        }
        self.windows.get(self.selected_index).map(|w| w.hwnd)
    }

    pub fn remove_hwnd(&mut self, hwnd: isize) -> Option<usize> {
        if let Some(pos) = self.windows.iter().position(|w| w.hwnd == hwnd) {
            self.windows.remove(pos);
            let (_, _, cols) = compute_switcher_layout_for_style(self.windows.len(), &self.style);
            self.columns = cols;
            if self.windows.is_empty() {
                self.cancel();
                return None;
            }
            if self.selected_index >= self.windows.len() {
                self.selected_index = self.windows.len() - 1;
            }
            return Some(self.selected_index);
        }
        None
    }

    pub fn commit_target(&mut self) -> Option<isize> {
        if !self.open || self.windows.is_empty() {
            self.cancel();
            return None;
        }
        let idx = self.selected_index.min(self.windows.len() - 1);
        let hwnd = self.windows[idx].hwnd;
        self.cancel();
        Some(hwnd)
    }

    pub fn cancel(&mut self) {
        self.open = false;
        self.pinned_search = false;
        self.windows.clear();
        self.selected_index = 0;
    }

    pub fn snapshot(&self) -> SwitchWindowListPayload {
        SwitchWindowListPayload {
            generation: self.generation,
            windows: self.windows.clone(),
            selected_index: self.selected_index,
            columns: self.columns.max(1),
            pinned_search: self.pinned_search,
            style: super::config::normalize_alt_tab_style(&self.style),
        }
    }
}

/// 可测试 RAII 释放守卫：用于严格保证 GDI 句柄释放顺序且绝不遗漏。
#[cfg_attr(not(test), allow(dead_code))]
struct DropGuard<F: FnOnce()>(Option<F>);

impl<F: FnOnce()> Drop for DropGuard<F> {
    fn drop(&mut self) {
        if let Some(f) = self.0.take() {
            f();
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn switcher_gate() -> &'static Mutex<()> {
    SWITCHER_GATE.get_or_init(|| Mutex::new(()))
}

fn session_lock() -> &'static Mutex<SwitcherSession> {
    SESSION.get_or_init(|| Mutex::new(SwitcherSession::default()))
}

fn meta_cache() -> &'static Mutex<HashMap<String, CachedAppMeta>> {
    APP_META_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn icon_cache() -> &'static Mutex<HashMap<String, Option<String>>> {
    ICON_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn thumb_cache() -> &'static Mutex<HashMap<isize, (Instant, String)>> {
    THUMB_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn next_generation() -> u64 {
    CURRENT_GENERATION
        .fetch_add(1, Ordering::SeqCst)
        .wrapping_add(1)
        .max(1)
}

fn is_generation_current(gen: u64) -> bool {
    CURRENT_GENERATION.load(Ordering::SeqCst) == gen
}

fn get_hot_thumbnail(hwnd: isize) -> Option<String> {
    let mut cache = thumb_cache().lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, url)) = cache.get(&hwnd) {
        if at.elapsed() <= THUMB_HOT_TTL {
            return Some(url.clone());
        }
        cache.remove(&hwnd);
    }
    None
}

fn put_hot_thumbnail(hwnd: isize, data_url: String) {
    let mut cache = thumb_cache().lock().unwrap_or_else(|e| e.into_inner());
    cache.retain(|_, (at, _)| at.elapsed() <= THUMB_HOT_TTL);
    if cache.len() >= THUMB_CACHE_MAX {
        if let Some(oldest_key) = cache
            .iter()
            .min_by_key(|(_, (at, _))| *at)
            .map(|(k, _)| *k)
        {
            cache.remove(&oldest_key);
        }
    }
    cache.insert(hwnd, (Instant::now(), data_url));
}

#[cfg(windows)]
mod win_enum {
    use super::*;
    use std::ffi::c_void;
    use std::path::Path;
    use windows::core::{w, BOOL, HSTRING, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, POINT, RECT};
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
        GetMonitorInfoW, MonitorFromPoint, ReleaseDC, SelectObject, SetBrushOrgEx,
        SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
        HALFTONE, HBITMAP, HDC, HGDIOBJ, MONITORINFO, MONITOR_DEFAULTTONEAREST, SRCCOPY,
    };
    use windows::Win32::System::Threading::{
        GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, FindWindowExW, GetClassNameW, GetCursorPos, GetPropW, GetWindow,
        GetWindowLongW, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic,
        IsWindowVisible, GWL_EXSTYLE, GW_OWNER,
    };

    const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
    const DWMWA_CLOAKED: u32 = 14;
    const PW_RENDERFULLCONTENT: u32 = 0x0000_0002;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(
            hwnd: *mut c_void,
            dw_attribute: u32,
            pv_attribute: *mut c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn PrintWindow(hwnd: HWND, hdc_blt: HDC, n_flags: u32) -> BOOL;
    }

    struct WindowDcGuard(HWND, HDC);
    impl Drop for WindowDcGuard {
        fn drop(&mut self) {
            if !self.1.is_invalid() {
                unsafe {
                    ReleaseDC(Some(self.0), self.1);
                }
            }
        }
    }

    struct MemDcGuard(HDC);
    impl Drop for MemDcGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = DeleteDC(self.0);
                }
            }
        }
    }

    struct BitmapGuard(HBITMAP);
    impl Drop for BitmapGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = DeleteObject(HGDIOBJ(self.0.0));
                }
            }
        }
    }

    struct SelectedObjGuard(HDC, HGDIOBJ);
    impl Drop for SelectedObjGuard {
        fn drop(&mut self) {
            if !self.0.is_invalid() && !self.1.is_invalid() {
                unsafe {
                    SelectObject(self.0, self.1);
                }
            }
        }
    }

    fn window_class(hwnd: HWND) -> String {
        let mut buf = [0u16; 128];
        let len = unsafe { GetClassNameW(hwnd, &mut buf) };
        String::from_utf16_lossy(&buf[..len.max(0) as usize])
    }

    fn window_title(hwnd: HWND) -> String {
        let mut buf = [0u16; 512];
        let len = unsafe { GetWindowTextW(hwnd, &mut buf) };
        String::from_utf16_lossy(&buf[..len.max(0) as usize])
            .trim()
            .to_string()
    }

    fn is_cloaked(hwnd: HWND) -> bool {
        let mut cloaked = 0u32;
        let hr = unsafe {
            DwmGetWindowAttribute(
                hwnd.0,
                DWMWA_CLOAKED,
                (&mut cloaked as *mut u32).cast(),
                std::mem::size_of::<u32>() as u32,
            )
        };
        hr >= 0 && cloaked != 0
    }

    fn resolve_exe_path(pid: u32) -> Option<String> {
        unsafe {
            let proc_handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(
                proc_handle,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut len,
            )
            .is_ok();
            let _ = CloseHandle(proc_handle);
            ok.then(|| String::from_utf16_lossy(&buf[..len as usize]))
        }
    }

    fn read_file_description(exe_path: &str) -> Option<String> {
        use windows::Win32::Storage::FileSystem::{
            GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW,
        };
        unsafe {
            let wide = HSTRING::from(exe_path);
            let size = GetFileVersionInfoSizeW(&wide, None);
            if size == 0 {
                return None;
            }
            let mut buf = vec![0u8; size as usize];
            GetFileVersionInfoW(&wide, None, size, buf.as_mut_ptr().cast()).ok()?;
            let mut ptr: *mut c_void = std::ptr::null_mut();
            let mut len = 0u32;
            if !VerQueryValueW(
                buf.as_ptr().cast(),
                w!(r"\VarFileInfo\Translation"),
                &mut ptr,
                &mut len,
            )
            .as_bool()
                || len < 4
            {
                return None;
            }
            let trans = std::slice::from_raw_parts(ptr as *const u16, 2);
            let key = HSTRING::from(format!(
                r"\StringFileInfo\{:04x}{:04x}\FileDescription",
                trans[0], trans[1]
            ));
            if !VerQueryValueW(buf.as_ptr().cast(), &key, &mut ptr, &mut len).as_bool() || len < 2 {
                return None;
            }
            let slice = std::slice::from_raw_parts(ptr as *const u16, len as usize);
            let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
            let desc = String::from_utf16_lossy(&slice[..end]).trim().to_string();
            (!desc.is_empty()).then_some(desc)
        }
    }

    fn lookup_app_meta(exe_path: &str) -> CachedAppMeta {
        if exe_path.is_empty() {
            return CachedAppMeta {
                app_name: "应用".into(),
                exe_name: String::new(),
            };
        }
        let key = exe_path.to_ascii_lowercase();
        if let Some(cached) = meta_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&key)
            .cloned()
        {
            return cached;
        }
        let path = Path::new(exe_path);
        let exe_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_string();
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("应用")
            .to_string();
        let app_name = read_file_description(exe_path).unwrap_or(stem);
        let meta = CachedAppMeta { app_name, exe_name };
        meta_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(key, meta.clone());
        meta
    }

    fn cached_icon_only(exe_path: &str) -> Option<String> {
        if exe_path.is_empty() {
            return None;
        }
        let key = exe_path.to_ascii_lowercase();
        icon_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&key)
            .cloned()
            .flatten()
    }

    pub fn load_or_cache_icon(exe_path: &str) -> Option<String> {
        if exe_path.is_empty() {
            return None;
        }
        let key = exe_path.to_ascii_lowercase();
        if let Some(cached) = icon_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&key)
            .cloned()
        {
            return cached;
        }
        let extracted = crate::icons::extract_png(exe_path, 48)
            .ok()
            .map(|png| format!("data:image/png;base64,{}", STANDARD.encode(&png)));
        icon_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(key, extracted.clone());
        extracted
    }

    /// 枚举当前桌面真实可见顶层窗口（按 Z-order MRU 从前到后排序），仅命中内存缓存图标确保 `< 8ms`。
    pub fn list_windows_fast() -> Vec<(SwitchWindowItem, String)> {
        unsafe extern "system" fn collect_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let list = &mut *(lparam.0 as *mut Vec<HWND>);
            list.push(hwnd);
            true.into()
        }

        let mut all = Vec::with_capacity(256);
        unsafe {
            let _ = EnumWindows(Some(collect_cb), LPARAM(&mut all as *mut _ as isize));
        }

        let self_pid = unsafe { GetCurrentProcessId() };
        let mut results = Vec::with_capacity(16);

        for hwnd in all {
            let visible = unsafe { IsWindowVisible(hwnd).as_bool() };
            if !visible {
                continue;
            }
            let title = window_title(hwnd);
            if title.is_empty() {
                continue;
            }
            let mut pid = 0u32;
            unsafe {
                GetWindowThreadProcessId(hwnd, Some(&mut pid));
            }
            let class_name = window_class(hwnd);
            // UWP ApplicationFrameWindow 需穿透至内部 CoreWindow 读取真实应用 PID。
            if class_name == "ApplicationFrameWindow" {
                if let Ok(inner) =
                    unsafe { FindWindowExW(Some(hwnd), None, w!("Windows.UI.Core.CoreWindow"), None) }
                {
                    if !inner.0.is_null() {
                        unsafe {
                            GetWindowThreadProcessId(inner, Some(&mut pid));
                        }
                    }
                }
            }
            let ex_style = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 };
            let has_owner = unsafe { GetWindow(hwnd, GW_OWNER).is_ok_and(|o| !o.is_invalid()) };
            let tasklist_deleted = unsafe { !GetPropW(hwnd, w!("ITaskList_Deleted")).is_invalid() };
            let cloaked = is_cloaked(hwnd);

            let input = WindowFilterInput {
                visible,
                title_empty: false,
                pid,
                self_pid,
                ex_style,
                has_owner,
                tasklist_deleted,
                cloaked,
                class_name: &class_name,
            };
            if !should_include_window(&input) {
                continue;
            }

            let exe_path = resolve_exe_path(pid).unwrap_or_default();
            let meta = lookup_app_meta(&exe_path);
            let raw_hwnd = hwnd.0 as isize;
            let minimized = unsafe { IsIconic(hwnd).as_bool() };
            let icon_data_url = cached_icon_only(&exe_path);
            let thumbnail_data_url = get_hot_thumbnail(raw_hwnd);

            results.push((
                SwitchWindowItem {
                    hwnd: raw_hwnd,
                    title,
                    app_name: meta.app_name,
                    exe_name: meta.exe_name,
                    pid,
                    minimized,
                    icon_data_url,
                    thumbnail_data_url,
                },
                exe_path,
            ));
        }

        results
    }

    /// 计算将切换器窗口居中的物理坐标（优先落在鼠标所在显示器工作区）。
    pub fn centered_position_on_cursor_monitor(
        width_logical: f64,
        height_logical: f64,
        scale: f64,
    ) -> (i32, i32) {
        let mut pt = POINT::default();
        let _ = unsafe { GetCursorPos(&mut pt) };
        let monitor = unsafe { MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST) };
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let work = if unsafe { GetMonitorInfoW(monitor, &mut info).as_bool() } {
            info.rcWork
        } else {
            RECT {
                left: 0,
                top: 0,
                right: 1920,
                bottom: 1040,
            }
        };
        let safe_scale = if scale.is_finite() && scale > 0.0 {
            scale
        } else {
            1.0
        };
        let pw = (width_logical * safe_scale).round() as i32;
        let ph = (height_logical * safe_scale).round() as i32;
        let x = work.left + (work.right - work.left - pw).max(0) / 2;
        let y = work.top + (work.bottom - work.top - ph).max(0) / 2;
        (x, y)
    }

    /// 使用 WinRT `BitmapEncoder::JpegEncoderId()` 将 BGRA8 快速编码为 JPEG data URL，失败则回退快速 PNG。
    fn encode_thumbnail_data_url(bgra: &[u8], width: u32, height: u32) -> Option<String> {
        if let Some(jpeg_url) = encode_jpeg_winrt(bgra, width, height) {
            return Some(jpeg_url);
        }
        use image::codecs::png::{CompressionType, FilterType, PngEncoder};
        use image::{ExtendedColorType, ImageEncoder};
        let mut rgba = vec![0u8; bgra.len()];
        for (src, dst) in bgra.chunks_exact(4).zip(rgba.chunks_exact_mut(4)) {
            dst[0] = src[2];
            dst[1] = src[1];
            dst[2] = src[0];
            dst[3] = 255;
        }
        let mut out = Vec::with_capacity(bgra.len() / 6);
        let encoder =
            PngEncoder::new_with_quality(&mut out, CompressionType::Fast, FilterType::NoFilter);
        encoder
            .write_image(&rgba, width, height, ExtendedColorType::Rgba8)
            .ok()?;
        Some(format!("data:image/png;base64,{}", STANDARD.encode(&out)))
    }

    fn encode_jpeg_winrt(bgra: &[u8], width: u32, height: u32) -> Option<String> {
        use windows::Graphics::Imaging::{
            BitmapAlphaMode, BitmapEncoder, BitmapPixelFormat,
        };
        use windows::Storage::Streams::{DataReader, InMemoryRandomAccessStream};
        use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
        use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};

        struct WinRtGuard(bool);
        impl Drop for WinRtGuard {
            fn drop(&mut self) {
                if self.0 {
                    unsafe { RoUninitialize() };
                }
            }
        }

        let init = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
        let own = match init {
            Ok(()) => true,
            Err(err) if err.code() == RPC_E_CHANGED_MODE => false,
            Err(_) => return None,
        };
        let _guard = WinRtGuard(own);

        let stream = InMemoryRandomAccessStream::new().ok()?;
        let encoder = BitmapEncoder::CreateAsync(BitmapEncoder::JpegEncoderId().ok()?, &stream)
            .ok()?
            .join()
            .ok()?;
        encoder
            .SetPixelData(
                BitmapPixelFormat::Bgra8,
                BitmapAlphaMode::Ignore,
                width,
                height,
                96.0,
                96.0,
                bgra,
            )
            .ok()?;
        encoder.FlushAsync().ok()?.join().ok()?;

        let size = stream.Size().ok()?;
        if size == 0 || size > 4 * 1024 * 1024 {
            return None;
        }
        let input = stream.GetInputStreamAt(0).ok()?;
        let reader = DataReader::CreateDataReader(&input).ok()?;
        reader.LoadAsync(size as u32).ok()?.join().ok()?;
        let mut bytes = vec![0u8; size as usize];
        reader.ReadBytes(&mut bytes).ok()?;
        Some(format!("data:image/jpeg;base64,{}", STANDARD.encode(&bytes)))
    }

    /// 抓取单个非最小化窗口的高质量等比缩略图（全 RAII GDI 守卫，零句柄泄漏）。
    pub fn capture_window_thumbnail(raw_hwnd: isize) -> Option<String> {
        if raw_hwnd == 0 {
            return None;
        }
        let hwnd = HWND(raw_hwnd as *mut c_void);
        if unsafe { IsIconic(hwnd).as_bool() } {
            return None;
        }

        let mut rect = RECT::default();
        let got_rect = unsafe {
            DwmGetWindowAttribute(
                hwnd.0,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                (&mut rect as *mut RECT).cast(),
                std::mem::size_of::<RECT>() as u32,
            ) >= 0
        };
        if !got_rect && unsafe { GetWindowRect(hwnd, &mut rect).is_err() } {
            return None;
        }
        let src_w = rect.right.saturating_sub(rect.left).max(0) as u32;
        let src_h = rect.bottom.saturating_sub(rect.top).max(0) as u32;
        let (dst_w, dst_h) = compute_thumbnail_dimensions(src_w, src_h, MAX_THUMB_W, MAX_THUMB_H)?;

        let win_dc = WindowDcGuard(hwnd, unsafe { GetDC(Some(hwnd)) });
        if win_dc.1.is_invalid() {
            return None;
        }
        let src_dc = MemDcGuard(unsafe { CreateCompatibleDC(Some(win_dc.1)) });
        if src_dc.0.is_invalid() {
            return None;
        }
        let src_bmp =
            BitmapGuard(unsafe { CreateCompatibleBitmap(win_dc.1, src_w as i32, src_h as i32) });
        if src_bmp.0.is_invalid() {
            return None;
        }
        let _old_src = SelectedObjGuard(src_dc.0, unsafe {
            SelectObject(src_dc.0, HGDIOBJ(src_bmp.0.0))
        });

        let mut captured = unsafe { PrintWindow(hwnd, src_dc.0, PW_RENDERFULLCONTENT).as_bool() };
        if !captured {
            captured = unsafe { PrintWindow(hwnd, src_dc.0, 0).as_bool() };
        }
        if !captured {
            return None;
        }

        let dst_dc = MemDcGuard(unsafe { CreateCompatibleDC(Some(win_dc.1)) });
        if dst_dc.0.is_invalid() {
            return None;
        }
        let dst_bmp =
            BitmapGuard(unsafe { CreateCompatibleBitmap(win_dc.1, dst_w as i32, dst_h as i32) });
        if dst_bmp.0.is_invalid() {
            return None;
        }
        let old_dst = SelectedObjGuard(dst_dc.0, unsafe {
            SelectObject(dst_dc.0, HGDIOBJ(dst_bmp.0.0))
        });

        unsafe {
            let _ = SetStretchBltMode(dst_dc.0, HALFTONE);
            let _ = SetBrushOrgEx(dst_dc.0, 0, 0, None);
            let _ = StretchBlt(
                dst_dc.0,
                0,
                0,
                dst_w as i32,
                dst_h as i32,
                Some(src_dc.0),
                0,
                0,
                src_w as i32,
                src_h as i32,
                SRCCOPY,
            );
        }
        // 在 GetDIBits 前先还原选中的位图句柄。
        drop(old_dst);

        let mut bmi = BITMAPINFO::default();
        bmi.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: dst_w as i32,
            biHeight: -(dst_h as i32),
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        };
        let mut bgra = vec![0u8; (dst_w as usize) * (dst_h as usize) * 4];
        let lines = unsafe {
            GetDIBits(
                dst_dc.0,
                dst_bmp.0,
                0,
                dst_h,
                Some(bgra.as_mut_ptr().cast()),
                &mut bmi,
                DIB_RGB_COLORS,
            )
        };
        // 立刻释放全部 GDI 资源再做编码，减少句柄驻留时间。
        drop(dst_bmp);
        drop(dst_dc);
        drop(_old_src);
        drop(src_bmp);
        drop(src_dc);
        drop(win_dc);

        if lines == 0 {
            return None;
        }
        // 过滤全黑/全零无效帧，让前端保留精致应用大图标占位。
        let has_visible_pixel = bgra
            .chunks_exact(4)
            .step_by(7)
            .any(|px| px[0] > 2 || px[1] > 2 || px[2] > 2);
        if !has_visible_pixel {
            return None;
        }
        encode_thumbnail_data_url(&bgra, dst_w, dst_h)
    }

    pub fn close_window_async(raw_hwnd: isize) {
        use windows::Win32::Foundation::{LPARAM, WPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{IsWindow, PostMessageW, WM_CLOSE};
        let hwnd = HWND(raw_hwnd as *mut c_void);
        unsafe {
            if IsWindow(Some(hwnd)).as_bool() {
                let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
            }
        }
    }
}

#[cfg(not(windows))]
mod win_enum {
    use super::*;
    pub fn list_windows_fast() -> Vec<(SwitchWindowItem, String)> {
        Vec::new()
    }
    pub fn load_or_cache_icon(_exe_path: &str) -> Option<String> {
        None
    }
    pub fn capture_window_thumbnail(_raw_hwnd: isize) -> Option<String> {
        None
    }
    pub fn centered_position_on_cursor_monitor(
        _width_logical: f64,
        _height_logical: f64,
        _scale: f64,
    ) -> (i32, i32) {
        (320, 200)
    }
    pub fn close_window_async(_raw_hwnd: isize) {}
}

/// 启动期或开关开启后后台预热隐藏切换器副窗并缓存一次常见进程图标；
/// 水合完成后自动调用 `SetIsVisible(false) + TrySuspend()` 冻结渲染进程，避免后台常驻耗电。
pub fn prewarm(app: &AppHandle) {
    let created_hidden = {
        let _guard = switcher_gate().lock().unwrap_or_else(|e| e.into_inner());
        let existed = app
            .get_webview_window(crate::windows::ALT_TAB_SWITCHER)
            .is_some();
        if let Err(err) = crate::windows::ensure_alt_tab_switcher(app) {
            crate::log_warn!("预热窗口切换器副窗失败：{err}");
            return;
        }
        for (_, exe) in win_enum::list_windows_fast().into_iter().take(12) {
            let _ = win_enum::load_or_cache_icon(&exe);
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
        let visible =
            crate::windows::is_window_visible_fast(&handle, crate::windows::ALT_TAB_SWITCHER);
        if !should_suspend_after_prewarm(
            expected_gen,
            PREWARM_SUSPEND_GEN.load(Ordering::SeqCst),
            visible,
            running,
        ) {
            return;
        }
        if let Some(window) = handle.get_webview_window(crate::windows::ALT_TAB_SWITCHER) {
            crate::windows::suspend_hidden_webview(&window);
        }
    });
}

/// 关闭 `Alt+Tab` 接管开关时销毁隐藏副窗并无条件复位状态。
pub fn destroy_if_exists(app: &AppHandle) {
    PREWARM_SUSPEND_GEN.fetch_add(1, Ordering::SeqCst);
    keys::reset_switcher_flags();
    session_lock().lock().unwrap_or_else(|e| e.into_inner()).cancel();
    let _ = next_generation();
    if let Some(cache) = THUMB_CACHE.get() {
        cache.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window(crate::windows::ALT_TAB_SWITCHER) {
            let _ = window.hide();
            let _ = window.destroy();
        }
    });
}

/// 窗口销毁时兜底复位键盘标志与会话状态，严禁出现卡键。
pub fn on_window_destroyed() {
    keys::reset_switcher_flags();
    session_lock().lock().unwrap_or_else(|e| e.into_inner()).cancel();
    let _ = next_generation();
}

/// 在后台线程池增量抓取缺失图标与窗口缩略图；`generation` 失效立即中止。
fn spawn_thumbnail_jobs(
    app: &AppHandle,
    generation: u64,
    targets: Vec<(isize, String, bool, bool)>,
) {
    if targets.is_empty() {
        return;
    }
    let work_list: Vec<(isize, String, bool, bool)> = targets;
    let queue = std::sync::Arc::new(Mutex::new(work_list.into_iter()));
    let worker_count = THUMB_WORKERS.min(4);
    for idx in 0..worker_count {
        let app_handle = app.clone();
        let q = std::sync::Arc::clone(&queue);
        let _ = std::thread::Builder::new()
            .name(format!("alttab-thumb-{idx}"))
            .spawn(move || {
                loop {
                    if !is_generation_current(generation) {
                        return;
                    }
                    let item = {
                        let mut guard = q.lock().unwrap_or_else(|e| e.into_inner());
                        guard.next()
                    };
                    let Some((hwnd, exe_path, need_icon, need_thumb)) = item else {
                        return;
                    };
                    let icon_data_url = if need_icon {
                        win_enum::load_or_cache_icon(&exe_path)
                    } else {
                        None
                    };
                    if !is_generation_current(generation) {
                        return;
                    }
                    let thumbnail_data_url = if need_thumb {
                        let captured = win_enum::capture_window_thumbnail(hwnd);
                        if let Some(ref url) = captured {
                            put_hot_thumbnail(hwnd, url.clone());
                        }
                        captured
                    } else {
                        None
                    };
                    if !is_generation_current(generation) {
                        return;
                    }
                    if icon_data_url.is_some() || thumbnail_data_url.is_some() {
                        let payload = ThumbnailBatchPayload {
                            generation,
                            items: vec![ThumbnailPatchItem {
                                hwnd,
                                thumbnail_data_url,
                                icon_data_url,
                            }],
                        };
                        let _ = app_handle.emit_to(
                            crate::windows::ALT_TAB_SWITCHER,
                            ALTTAB_THUMBNAILS_BATCH_EVENT,
                            &payload,
                        );
                    }
                }
            });
    }
}

fn build_thumb_targets(list: &[(SwitchWindowItem, String)]) -> Vec<(isize, String, bool, bool)> {
    list.iter()
        .enumerate()
        .filter_map(|(idx, (item, exe))| {
            let need_icon = item.icon_data_url.is_none() && !exe.is_empty();
            let need_thumb = idx < MAX_THUMB_WINDOWS && !item.minimized && item.thumbnail_data_url.is_none();
            (need_icon || need_thumb).then(|| (item.hwnd, exe.clone(), need_icon, need_thumb))
        })
        .collect()
}

fn current_alt_tab_style(app: &AppHandle) -> String {
    app.try_state::<super::TakeoverManager>()
        .map(|m| m.snapshot().config.alt_tab_style)
        .unwrap_or_else(super::config::default_alt_tab_style)
}

fn apply_switcher_bounds(window: &tauri::WebviewWindow, count: usize, style: &str) {
    let (w, h, _) = compute_switcher_layout_for_style(count, style);
    let scale = window.scale_factor().unwrap_or(1.0);
    let (x, y) = win_enum::centered_position_on_cursor_monitor(w, h, scale);
    let _ = window.set_size(tauri::Size::Physical(PhysicalSize::new(
        (w * scale).round().max(320.0) as u32,
        (h * scale).round().max(200.0) as u32,
    )));
    let _ = window.set_position(tauri::Position::Physical(PhysicalPosition::new(x, y)));
}

/// 当用户在设置页切换方案 A/B 且切换器副窗当前可见时，立即同步会话样式、窗口尺寸并居中。
pub fn sync_window_style_if_visible(app: &AppHandle, style: &str) {
    let normalized = super::config::normalize_alt_tab_style(style);
    let count = {
        let mut sess = session_lock().lock().unwrap_or_else(|e| e.into_inner());
        sess.style = normalized.clone();
        let (_, _, cols) = compute_switcher_layout_for_style(sess.windows.len(), &normalized);
        sess.columns = cols;
        sess.windows.len()
    };
    if crate::windows::is_window_visible_fast(app, crate::windows::ALT_TAB_SWITCHER) {
        if let Some(window) = app.get_webview_window(crate::windows::ALT_TAB_SWITCHER) {
            apply_switcher_bounds(&window, count, &normalized);
        }
    }
}

fn show_switcher_window(app: &AppHandle, payload: &SwitchWindowListPayload) -> Result<(), String> {
    PREWARM_SUSPEND_GEN.fetch_add(1, Ordering::SeqCst);
    let _guard = switcher_gate().lock().unwrap_or_else(|e| e.into_inner());
    let window = crate::windows::ensure_alt_tab_switcher(app)?;
    let _ = crate::capture_privacy::sync_new_window(app, &window);

    apply_switcher_bounds(&window, payload.windows.len(), &payload.style);

    crate::windows::resume_webview(&window);
    SHOWN_AT_MS.store(now_ms(), Ordering::SeqCst);
    window
        .show()
        .map_err(|e| format!("显示窗口切换器失败：{e}"))?;
    crate::windows::cache_window_hwnd(&window);
    crate::flush_dirty_events_for_window(app, crate::windows::ALT_TAB_SWITCHER);

    #[cfg(windows)]
    if let Ok(native) = window.hwnd() {
        super::clipboard_popup::focus_hwnd_reliable(native.0 as isize);
    }
    let _ = window.set_focus();
    let _ = app.emit_to(
        crate::windows::ALT_TAB_SWITCHER,
        ALTTAB_SESSION_OPEN_EVENT,
        payload,
    );
    Ok(())
}

fn hide_switcher_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(crate::windows::ALT_TAB_SWITCHER) {
        let _ = window.hide();
        crate::windows::suspend_hidden_webview(&window);
    }
    // 清理已过期的窗口预览缩略图缓存，避免大块 base64 长期滞留内存。
    if let Some(cache) = THUMB_CACHE.get() {
        let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|_, (at, _)| at.elapsed() < THUMB_HOT_TTL);
    }
}

fn activate_hwnd_detached(app: &AppHandle, hwnd: isize) {
    keys::reset_switcher_flags();
    let _ = next_generation();
    hide_switcher_window(app);
    let _ = app.emit_to(
        crate::windows::ALT_TAB_SWITCHER,
        ALTTAB_SESSION_CLOSED_EVENT,
        (),
    );
    let _ = std::thread::Builder::new()
        .name("alttab-activate".into())
        .spawn(move || {
            super::clipboard_popup::focus_hwnd_reliable(hwnd);
        });
}

/// 取消并隐藏切换器，同时兜底归零全部钩子状态位。
pub fn cancel_inner(app: &AppHandle) {
    keys::reset_switcher_flags();
    session_lock().lock().unwrap_or_else(|e| e.into_inner()).cancel();
    let _ = next_generation();
    hide_switcher_window(app);
    let _ = app.emit_to(
        crate::windows::ALT_TAB_SWITCHER,
        ALTTAB_SESSION_CLOSED_EVENT,
        (),
    );
}

/// 切换器失焦兜底（刚打开 220ms 内与 QA 自检模式忽略）。
pub fn on_window_blur(app: &AppHandle) {
    let in_selftest = std::env::var("DESKTOPHUB_LITE_SELFTEST").is_ok()
        || std::env::var("DESKTOPHUB_LITE_QA").is_ok();
    if in_selftest {
        return;
    }
    if now_ms().saturating_sub(SHOWN_AT_MS.load(Ordering::SeqCst)) < 220 {
        return;
    }
    cancel_inner(app);
}

/// 响应键盘钩子消费线程派发的全部 `Alt+Tab` 动作。
pub fn handle_key_action(app: &AppHandle, action: TakeoverKeyAction) {
    match action {
        TakeoverKeyAction::AltTabStep { reverse } => {
            let already_open = session_lock().lock().unwrap_or_else(|e| e.into_inner()).open;
            if !already_open {
                let raw_list = win_enum::list_windows_fast();
                if raw_list.is_empty() {
                    keys::reset_switcher_flags();
                    return;
                }
                let thumb_targets = build_thumb_targets(&raw_list);
                let items: Vec<SwitchWindowItem> =
                    raw_list.into_iter().map(|(item, _)| item).collect();
                let generation = next_generation();
                let style = current_alt_tab_style(app);

                let (payload, quick_target) = {
                    let mut sess = session_lock().lock().unwrap_or_else(|e| e.into_inner());
                    sess.begin_with_style(items, reverse, generation, &style);
                    // 极速快切：如果在枚举这几毫秒内物理 Alt 已松开，直接切到目标窗零闪窗！
                    if !keys::SWITCHER_ACTIVE.load(Ordering::SeqCst)
                        || (!keys::is_alt_physically_down()
                            && !keys::SWITCHER_PINNED.load(Ordering::SeqCst))
                    {
                        (None, sess.commit_target())
                    } else {
                        (Some(sess.snapshot()), None)
                    }
                };

                if let Some(target_hwnd) = quick_target {
                    activate_hwnd_detached(app, target_hwnd);
                    return;
                }
                if let Some(snap) = payload {
                    if let Err(err) = show_switcher_window(app, &snap) {
                        crate::log_warn!("{err}");
                        cancel_inner(app);
                        return;
                    }
                    spawn_thumbnail_jobs(app, generation, thumb_targets);
                }
            } else {
                let update = {
                    let mut sess = session_lock().lock().unwrap_or_else(|e| e.into_inner());
                    sess.step(reverse).map(|idx| (sess.generation, idx))
                };
                if let Some((generation, selected_index)) = update {
                    let _ = app.emit_to(
                        crate::windows::ALT_TAB_SWITCHER,
                        ALTTAB_SELECTION_CHANGED_EVENT,
                        SelectionChangedPayload {
                            generation,
                            selected_index,
                        },
                    );
                }
            }
        }
        TakeoverKeyAction::AltTabNav { dir } => {
            let update = {
                let mut sess = session_lock().lock().unwrap_or_else(|e| e.into_inner());
                sess.navigate(dir).map(|idx| (sess.generation, idx))
            };
            if let Some((generation, selected_index)) = update {
                let _ = app.emit_to(
                    crate::windows::ALT_TAB_SWITCHER,
                    ALTTAB_SELECTION_CHANGED_EVENT,
                    SelectionChangedPayload {
                        generation,
                        selected_index,
                    },
                );
            }
        }
        TakeoverKeyAction::AltTabDigit { index } => {
            let target = session_lock()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .digit(index);
            if let Some(hwnd) = target {
                activate_hwnd_detached(app, hwnd);
            } else {
                cancel_inner(app);
            }
        }
        TakeoverKeyAction::AltTabCloseSelected => {
            let removed = {
                let mut sess = session_lock().lock().unwrap_or_else(|e| e.into_inner());
                let Some(hwnd) = sess.selected_hwnd() else {
                    return;
                };
                let next_idx = sess.remove_hwnd(hwnd);
                (sess.generation, hwnd, next_idx)
            };
            win_enum::close_window_async(removed.1);
            if let Some(selected_index) = removed.2 {
                let _ = app.emit_to(
                    crate::windows::ALT_TAB_SWITCHER,
                    ALTTAB_WINDOW_REMOVED_EVENT,
                    WindowRemovedPayload {
                        generation: removed.0,
                        hwnd: removed.1,
                        selected_index,
                    },
                );
            } else {
                cancel_inner(app);
            }
        }
        TakeoverKeyAction::AltTabStartSearch => {
            // 顶部搜索框已移除，忽略遗留事件且不再置 SWITCHER_PINNED 防止误锁松开 Alt 提交。
        }
        TakeoverKeyAction::AltTabCommit => {
            if keys::SWITCHER_PINNED.load(Ordering::SeqCst) {
                return;
            }
            let target = session_lock()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .commit_target();
            if let Some(hwnd) = target {
                activate_hwnd_detached(app, hwnd);
            } else {
                keys::reset_switcher_flags();
                hide_switcher_window(app);
            }
        }
        TakeoverKeyAction::AltTabCancel => {
            cancel_inner(app);
        }
        _ => {}
    }
}

#[tauri::command]
pub async fn list_switch_windows(
    app: AppHandle,
    with_thumbnails: Option<bool>,
) -> Result<SwitchWindowListPayload, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let raw_list = win_enum::list_windows_fast();
        let thumb_targets = if with_thumbnails.unwrap_or(true) {
            build_thumb_targets(&raw_list)
        } else {
            Vec::new()
        };
        let items: Vec<SwitchWindowItem> = raw_list.into_iter().map(|(item, _)| item).collect();
        let generation = next_generation();
        let style = current_alt_tab_style(&handle);
        let payload = {
            let mut sess = session_lock().lock().unwrap_or_else(|e| e.into_inner());
            sess.begin_with_style(items, false, generation, &style);
            sess.pinned_search = keys::SWITCHER_PINNED.load(Ordering::SeqCst);
            sess.snapshot()
        };
        if !thumb_targets.is_empty() {
            spawn_thumbnail_jobs(&handle, generation, thumb_targets);
        }
        payload
    })
    .await
    .map_err(|_| "枚举窗口列表中断".to_string())
}

#[tauri::command]
pub async fn activate_switch_window(app: AppHandle, hwnd: isize) -> Result<(), String> {
    session_lock().lock().unwrap_or_else(|e| e.into_inner()).cancel();
    activate_hwnd_detached(&app, hwnd);
    Ok(())
}

#[tauri::command]
pub fn sync_switch_window_selection(generation: u64, selected_index: usize) {
    let mut sess = session_lock().lock().unwrap_or_else(|e| e.into_inner());
    let _ = sess.select_index(generation, selected_index);
}

#[tauri::command]
pub async fn close_switch_window(app: AppHandle, hwnd: isize) -> Result<(), String> {
    let update = {
        let mut sess = session_lock().lock().unwrap_or_else(|e| e.into_inner());
        let next_idx = sess.remove_hwnd(hwnd);
        (sess.generation, next_idx)
    };
    win_enum::close_window_async(hwnd);
    if let Some(selected_index) = update.1 {
        let _ = app.emit_to(
            crate::windows::ALT_TAB_SWITCHER,
            ALTTAB_WINDOW_REMOVED_EVENT,
            WindowRemovedPayload {
                generation: update.0,
                hwnd,
                selected_index,
            },
        );
    } else {
        cancel_inner(&app);
    }
    Ok(())
}

#[tauri::command]
pub fn cancel_switch_window(app: AppHandle) -> Result<(), String> {
    cancel_inner(&app);
    Ok(())
}

#[tauri::command]
pub fn set_takeover_switcher_pinned(pinned: bool) -> bool {
    let next = keys::set_switcher_pinned(pinned);
    let mut sess = session_lock().lock().unwrap_or_else(|e| e.into_inner());
    sess.pinned_search = next;
    next
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_item(hwnd: isize) -> SwitchWindowItem {
        SwitchWindowItem {
            hwnd,
            title: format!("Window {hwnd}"),
            app_name: "App".into(),
            exe_name: "app.exe".into(),
            pid: hwnd as u32 + 100,
            minimized: false,
            icon_data_url: None,
            thumbnail_data_url: None,
        }
    }

    #[test]
    fn filter_excludes_tools_transparent_owned_cloaked_shell_and_self() {
        let base = WindowFilterInput {
            visible: true,
            title_empty: false,
            pid: 200,
            self_pid: 100,
            ex_style: 0,
            has_owner: false,
            tasklist_deleted: false,
            cloaked: false,
            class_name: "Chrome_WidgetWin_1",
        };
        assert!(should_include_window(&base));
        assert!(!should_include_window(&WindowFilterInput { visible: false, ..base }));
        assert!(!should_include_window(&WindowFilterInput { title_empty: true, ..base }));
        assert!(!should_include_window(&WindowFilterInput { pid: 100, ..base }));
        assert!(!should_include_window(&WindowFilterInput { ex_style: 0x20 | 0x80000, ..base }));
        assert!(!should_include_window(&WindowFilterInput { ex_style: 0x80, ..base }));
        assert!(!should_include_window(&WindowFilterInput { ex_style: 0x0800_0000, ..base }));
        assert!(!should_include_window(&WindowFilterInput { has_owner: true, ..base }));
        assert!(!should_include_window(&WindowFilterInput { tasklist_deleted: true, ..base }));
        assert!(!should_include_window(&WindowFilterInput { cloaked: true, ..base }));
        assert!(!should_include_window(&WindowFilterInput { class_name: "Progman", ..base }));
        assert!(!should_include_window(&WindowFilterInput { class_name: "Shell_TrayWnd", ..base }));
        assert!(
            should_include_window(&WindowFilterInput {
                ex_style: 0x80 | 0x0004_0000, // TOOLWINDOW + APPWINDOW 显式放行
                has_owner: true,
                ..base
            }),
            "显式声明 WS_EX_APPWINDOW 的窗口应保留"
        );
    }

    #[test]
    fn thumbnail_dimensions_and_layout_scale_safely() {
        assert_eq!(compute_thumbnail_dimensions(1920, 1080, 480, 300), Some((480, 270)));
        assert_eq!(compute_thumbnail_dimensions(600, 1200, 480, 300), Some((150, 300)));
        assert_eq!(compute_thumbnail_dimensions(160, 100, 480, 300), Some((160, 100)));
        assert_eq!(compute_thumbnail_dimensions(0, 100, 480, 300), None);

        // 方案 A spotlight 全档位
        assert_eq!(compute_switcher_layout_for_style(1, "spotlight"), (440.0, 328.0, 1));
        assert_eq!(compute_switcher_layout_for_style(2, "spotlight"), (566.0, 328.0, 2));
        assert_eq!(compute_switcher_layout_for_style(3, "spotlight"), (816.0, 328.0, 3));
        assert_eq!(compute_switcher_layout_for_style(4, "spotlight"), (580.0, 492.0, 2));
        assert_eq!(compute_switcher_layout_for_style(6, "spotlight"), (816.0, 492.0, 3));
        assert_eq!(compute_switcher_layout_for_style(8, "spotlight"), (900.0, 456.0, 4));
        assert_eq!(compute_switcher_layout_for_style(10, "spotlight"), (900.0, 536.0, 4));

        // 方案 B coverflow 固定宽画布单行横移（无搜索框放大一档）
        assert_eq!(compute_switcher_layout_for_style(1, "coverflow"), (1040.0, 500.0, 1));
        assert_eq!(compute_switcher_layout_for_style(6, "coverflow"), (1040.0, 500.0, 1));
        assert_eq!(compute_switcher_layout_for_style(12, "coverflow"), (1040.0, 500.0, 1));

        // 非法样式回退默认 coverflow
        assert_eq!(compute_switcher_layout_for_style(3, "unknown"), (1040.0, 500.0, 1));
    }

    #[test]
    fn switcher_session_supports_quick_flick_grid_nav_digits_remove_and_cancel() {
        let mut s = SwitcherSession::default();
        s.begin((1..=6).map(mk_item).collect(), false, 7);
        assert_eq!(s.selected_index, 1);
        assert_eq!(s.columns, 3);

        assert_eq!(s.step(false), Some(2));
        assert_eq!(s.step(true), Some(1));
        assert_eq!(s.navigate(SwitcherNavDir::Down), Some(4));
        assert_eq!(s.navigate(SwitcherNavDir::Up), Some(1));
        assert_eq!(s.navigate(SwitcherNavDir::Left), Some(0));
        assert_eq!(s.navigate(SwitcherNavDir::Left), Some(5));

        assert_eq!(s.remove_hwnd(6), Some(4));
        assert_eq!(s.windows.len(), 5);
        assert_eq!(s.digit(2), Some(3));
        assert!(!s.open);

        // 极速快切提交：begin 后立即 commit_target 返回索引 1（上一个 MRU 窗口）
        s.begin((10..=12).map(mk_item).collect(), false, 8);
        assert_eq!(s.commit_target(), Some(11));
        assert!(!s.open);
        assert_eq!(s.commit_target(), None);

        // 方案 B coverflow 会话携带 style 且 columns=1
        s.begin_with_style((1..=4).map(mk_item).collect(), false, 9, "coverflow");
        assert_eq!(s.style, "coverflow");
        assert_eq!(s.columns, 1);
        assert_eq!(s.snapshot().style, "coverflow");
        // select_index 仅接受当前 generation 并更新松开 Alt 时的提交目标
        assert_eq!(s.select_index(8, 3), None);
        assert_eq!(s.selected_index, 1);
        assert_eq!(s.select_index(9, 3), Some(3));
        assert_eq!(s.commit_target(), Some(4));
    }

    #[test]
    fn raii_drop_guard_releases_in_strict_lifo_order_and_generation_cancels() {
        use std::cell::RefCell;
        use std::rc::Rc;
        let log = Rc::new(RefCell::new(Vec::new()));
        {
            let l1 = Rc::clone(&log);
            let _win_dc = DropGuard(Some(move || l1.borrow_mut().push("release_dc")));
            let l2 = Rc::clone(&log);
            let _mem_dc = DropGuard(Some(move || l2.borrow_mut().push("delete_dc")));
            let l3 = Rc::clone(&log);
            let _bmp = DropGuard(Some(move || l3.borrow_mut().push("delete_obj")));
            let l4 = Rc::clone(&log);
            let _sel = DropGuard(Some(move || l4.borrow_mut().push("restore_sel")));
        }
        assert_eq!(
            *log.borrow(),
            vec!["restore_sel", "delete_obj", "delete_dc", "release_dc"]
        );

        let g1 = next_generation();
        assert!(is_generation_current(g1));
        let g2 = next_generation();
        assert!(!is_generation_current(g1));
        assert!(is_generation_current(g2));
    }

    #[test]
    fn prewarm_suspend_guard_aborts_if_shown_or_stopped() {
        assert!(should_suspend_after_prewarm(2, 2, false, true));
        assert!(!should_suspend_after_prewarm(2, 3, false, true));
        assert!(!should_suspend_after_prewarm(2, 2, true, true));
        assert!(!should_suspend_after_prewarm(2, 2, false, false));
    }
}
