//! 流晶「桌面折射（路线 1B）」Windows Magnification API 穿透抓帧模块。
//!
//! 职责与核心保障：
//! 1. 在专属 Win32 STA GUI 线程中动态加载 `magnification.dll`，创建 `alpha = 0`、
//!    鼠标穿透、位于主屏原点 `(0, 0)` 的隐形宿主窗与 `Magnifier` 子控件；
//! 2. 通过 `MagSetWindowFilterList(MW_FILTERMODE_EXCLUDE, [bar_hwnd, host_hwnd])`
//!    精准剔除灵动岛主窗与自身宿主，只抓取灵动岛正背后的真实桌面像素（零自投影鬼影、
//!    不启用 `WDA_EXCLUDEFROMCAPTURE`，微信/QQ/系统截屏照样可见灵动岛）；
//! 3. 严格按需启停：仅在 `crystal` 主题「桌面折射」模式且 `bar` 可见时驻留线程；
//!    切离模式/主题、隐藏窗口或应用退出时立即销毁窗口并 `MagUninitialize`，CPU 归 0%；
//! 4. 紧凑 28 字节二进制帧头 + RGBA 字节通过 `tauri::ipc::Response` 零 Base64 传给前端，
//!    并结合快速抽样 FNV-1a 哈希去重，静态桌面仅回 28 字节无变更头，零 GPU 冗余上传；
//! 5. 动态加载或初始化失败时优雅降级返回空帧，绝不 panic 或影响应用正常启动。

use serde::Deserialize;
use tauri::{ipc::Response, AppHandle, Manager};

/// 二进制响应定长帧头字节数：
/// `[u32 width, u32 height, u32 changed, f32 origin_css_x, f32 origin_css_y, f32 css_width, f32 css_height]`
pub const BACKDROP_HEADER_BYTES: usize = 28;
/// 单边默认最大输出像素（兼顾 32-tap 高斯磨砂清晰度与极低 IPC / 纹理上传耗时）。
pub const DEFAULT_MAX_EDGE: u32 = 560;
/// 默认折射采样四周物理外扩逻辑像素。
pub const DEFAULT_PAD_CSS: f64 = 24.0;

/// 前端请求抓取灵动岛背后区域的参数（全部为 `bar` 窗口客户端 CSS 逻辑像素）。
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureBackdropRequest {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub pad_px: Option<f64>,
    pub max_edge: Option<u32>,
    /// 若为 true 则强制返回完整 RGBA（例如模式刚切换或画布刚挂载时）。
    pub force: Option<bool>,
}

/// 虚拟屏幕物理像素边界（支持多显示器与负坐标副屏）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VirtualScreenBounds {
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
}

/// 经 Per-Monitor DPI 与虚拟屏幕边界裁剪结算后的精确捕获矩形。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ComputedCaptureRect {
    /// 屏幕物理像素坐标
    pub phys_left: i32,
    pub phys_top: i32,
    pub phys_width: u32,
    pub phys_height: u32,
    /// 对应回 `bar` 窗口客户端坐标系中的 CSS 逻辑坐标（含裁剪补偿，确保 0px 对齐）
    pub origin_css_x: f32,
    pub origin_css_y: f32,
    pub css_width: f32,
    pub css_height: f32,
}

/// 根据 `bar` 窗口客户端屏幕物理原点、窗口真实 DPI 缩放比与前端局部逻辑矩形，
/// 计算严格像素对齐且钳制在虚拟屏幕范围内的物理抓帧区域。
pub fn compute_capture_physical_rect(
    client_origin_phys: (i32, i32),
    scale_factor: f64,
    req: &CaptureBackdropRequest,
    screen: VirtualScreenBounds,
) -> Option<ComputedCaptureRect> {
    if !scale_factor.is_finite()
        || scale_factor <= 0.0
        || !req.x.is_finite()
        || !req.y.is_finite()
        || !req.width.is_finite()
        || !req.height.is_finite()
        || req.width < 4.0
        || req.height < 4.0
        || screen.width < 4
        || screen.height < 4
    {
        return None;
    }

    let pad = req
        .pad_px
        .filter(|v| v.is_finite() && *v >= 0.0)
        .unwrap_or(DEFAULT_PAD_CSS)
        .clamp(0.0, 64.0);

    let raw_left = (client_origin_phys.0 as f64 + (req.x - pad) * scale_factor).floor() as i32;
    let raw_top = (client_origin_phys.1 as f64 + (req.y - pad) * scale_factor).floor() as i32;
    let raw_right =
        (client_origin_phys.0 as f64 + (req.x + req.width + pad) * scale_factor).ceil() as i32;
    let raw_bottom =
        (client_origin_phys.1 as f64 + (req.y + req.height + pad) * scale_factor).ceil() as i32;

    let screen_right = screen.left.saturating_add(screen.width);
    let screen_bottom = screen.top.saturating_add(screen.height);

    let clamped_left = raw_left.clamp(screen.left, screen_right);
    let clamped_top = raw_top.clamp(screen.top, screen_bottom);
    let clamped_right = raw_right.clamp(screen.left, screen_right);
    let clamped_bottom = raw_bottom.clamp(screen.top, screen_bottom);

    let phys_w = clamped_right.saturating_sub(clamped_left);
    let phys_h = clamped_bottom.saturating_sub(clamped_top);
    if phys_w < 4 || phys_h < 4 {
        return None;
    }

    // 限制单次抓取最大物理尺寸，防止异常传参占用过多内存
    let capped_w = phys_w.min(2048) as u32;
    let capped_h = phys_h.min(1440) as u32;

    let origin_css_x = ((clamped_left - client_origin_phys.0) as f64 / scale_factor) as f32;
    let origin_css_y = ((clamped_top - client_origin_phys.1) as f64 / scale_factor) as f32;
    let css_width = (capped_w as f64 / scale_factor) as f32;
    let css_height = (capped_h as f64 / scale_factor) as f32;

    Some(ComputedCaptureRect {
        phys_left: clamped_left,
        phys_top: clamped_top,
        phys_width: capped_w,
        phys_height: capped_h,
        origin_css_x,
        origin_css_y,
        css_width,
        css_height,
    })
}

/// 将 Windows Magnifier 回调的 32-bit BGRA（行步长 `stride`）转换为紧凑 RGBA，
/// 并在超出 `max_edge` 时执行轻量均匀盒式/最近邻降采样（32-tap 磨砂前降采样无损画质且省 4× 带宽）。
pub fn bgra_to_rgba_downsampled(
    bgra: &[u8],
    src_w: u32,
    src_h: u32,
    stride: usize,
    max_edge: u32,
) -> Option<(u32, u32, Vec<u8>)> {
    if src_w == 0 || src_h == 0 || stride < (src_w as usize) * 4 {
        return None;
    }
    let required_bytes = stride.checked_mul(src_h as usize)?;
    if bgra.len() < required_bytes {
        return None;
    }

    let safe_max = max_edge.clamp(64, 1600);
    let longest = src_w.max(src_h);
    let (dst_w, dst_h) = if longest > safe_max {
        let ratio = safe_max as f64 / longest as f64;
        (
            ((src_w as f64 * ratio).round() as u32).max(1),
            ((src_h as f64 * ratio).round() as u32).max(1),
        )
    } else {
        (src_w, src_h)
    };

    let mut out = vec![0u8; (dst_w as usize) * (dst_h as usize) * 4];
    if dst_w == src_w && dst_h == src_h {
        for y in 0..src_h as usize {
            let src_row = &bgra[y * stride..y * stride + (src_w as usize) * 4];
            let dst_row = &mut out[y * (dst_w as usize) * 4..(y + 1) * (dst_w as usize) * 4];
            for (s, d) in src_row.chunks_exact(4).zip(dst_row.chunks_exact_mut(4)) {
                d[0] = s[2];
                d[1] = s[1];
                d[2] = s[0];
                d[3] = 255;
            }
        }
    } else {
        let scale_x = src_w as f64 / dst_w as f64;
        let scale_y = src_h as f64 / dst_h as f64;
        for dy in 0..dst_h as usize {
            let sy = (((dy as f64 + 0.5) * scale_y) as usize).min(src_h as usize - 1);
            let row_off = sy * stride;
            let dst_row = &mut out[dy * (dst_w as usize) * 4..(dy + 1) * (dst_w as usize) * 4];
            for dx in 0..dst_w as usize {
                let sx = (((dx as f64 + 0.5) * scale_x) as usize).min(src_w as usize - 1);
                let si = row_off + sx * 4;
                let di = dx * 4;
                dst_row[di] = bgra[si + 2];
                dst_row[di + 1] = bgra[si + 1];
                dst_row[di + 2] = bgra[si];
                dst_row[di + 3] = 255;
            }
        }
    }
    Some((dst_w, dst_h, out))
}

/// 对 RGBA 帧做高速抽样 FNV-1a 哈希（含物理坐标与尺寸，耗时 <0.02ms），用于静态桌面跳过重复上传。
pub fn fast_frame_hash(rgba: &[u8], rect: &ComputedCaptureRect, dst_w: u32, dst_h: u32) -> u64 {
    const OFFSET: u64 = 0xcbf29ce484222325;
    const PRIME: u64 = 0x100000001b3;
    let mut h = OFFSET;
    for v in [
        rect.phys_left as u32,
        rect.phys_top as u32,
        rect.phys_width,
        rect.phys_height,
        dst_w,
        dst_h,
    ] {
        h ^= v as u64;
        h = h.wrapping_mul(PRIME);
    }
    let pixel_count = rgba.len() / 4;
    if pixel_count == 0 {
        return h;
    }
    // 均匀抽样约 512 个像素（覆盖整幅画面，兼顾速度与灵敏度）
    let step = (pixel_count / 512).max(1);
    let mut i = 0usize;
    while i < pixel_count {
        let off = i * 4;
        let packed = u32::from_le_bytes([rgba[off], rgba[off + 1], rgba[off + 2], rgba[off + 3]]);
        h ^= packed as u64;
        h = h.wrapping_mul(PRIME);
        i += step;
    }
    h
}

/// 打包 28 字节定长小端序响应头 + 可选 RGBA 负载。
pub fn pack_backdrop_response(
    width: u32,
    height: u32,
    changed: bool,
    rect: Option<&ComputedCaptureRect>,
    rgba: Option<&[u8]>,
) -> Vec<u8> {
    let payload_len = if changed { rgba.map_or(0, |b| b.len()) } else { 0 };
    let mut buf = Vec::with_capacity(BACKDROP_HEADER_BYTES + payload_len);
    buf.extend_from_slice(&width.to_le_bytes());
    buf.extend_from_slice(&height.to_le_bytes());
    buf.extend_from_slice(&(if changed { 1u32 } else { 0u32 }).to_le_bytes());
    let (ox, oy, cw, ch) = rect
        .map(|r| (r.origin_css_x, r.origin_css_y, r.css_width, r.css_height))
        .unwrap_or((0.0, 0.0, 0.0, 0.0));
    buf.extend_from_slice(&ox.to_le_bytes());
    buf.extend_from_slice(&oy.to_le_bytes());
    buf.extend_from_slice(&cw.to_le_bytes());
    buf.extend_from_slice(&ch.to_le_bytes());
    if changed {
        if let Some(pixels) = rgba {
            buf.extend_from_slice(pixels);
        }
    }
    buf
}

#[cfg(windows)]
mod win_impl {
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Mutex,
    };
    use std::thread::{self, JoinHandle};

    use windows::core::{s, w, BOOL, PCWSTR};
    use windows::Win32::Foundation::{FreeLibrary, HINSTANCE, HMODULE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::{ClientToScreen, HRGN, InvalidateRect, UpdateWindow};
    use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress, LoadLibraryW};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetSystemMetrics,
        PeekMessageW, RegisterClassExW, SetLayeredWindowAttributes, SetWindowPos, ShowWindow,
        TranslateMessage, UnregisterClassW, LWA_ALPHA, MSG, PM_REMOVE, SM_CXVIRTUALSCREEN,
        SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOZORDER, SW_SHOWNOACTIVATE, WINDOW_EX_STYLE, WINDOW_STYLE, WNDCLASSEXW, WS_CHILD,
        WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT, WS_POPUP,
        WS_VISIBLE,
    };

    use super::{
        bgra_to_rgba_downsampled, fast_frame_hash, pack_backdrop_response, ComputedCaptureRect,
        VirtualScreenBounds,
    };

    const MW_FILTERMODE_EXCLUDE: u32 = 0;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct MagImageHeader {
        width: u32,
        height: u32,
        format: [u8; 16],
        stride: u32,
        offset: u32,
        cb_size: usize,
    }

    #[repr(C)]
    struct MagTransform {
        v: [[f32; 3]; 3],
    }

    type MagImageScalingCallbackFn = unsafe extern "system" fn(
        hwnd: HWND,
        srcdata: *mut c_void,
        srcheader: MagImageHeader,
        destdata: *mut c_void,
        destheader: MagImageHeader,
        unclipped: RECT,
        clipped: RECT,
        dirty: HRGN,
    ) -> BOOL;

    type MagInitializeFn = unsafe extern "system" fn() -> BOOL;
    type MagUninitializeFn = unsafe extern "system" fn() -> BOOL;
    type MagSetWindowSourceFn = unsafe extern "system" fn(HWND, RECT) -> BOOL;
    type MagSetWindowTransformFn = unsafe extern "system" fn(HWND, *mut MagTransform) -> BOOL;
    type MagSetWindowFilterListFn =
        unsafe extern "system" fn(HWND, u32, i32, *mut HWND) -> BOOL;
    type MagSetImageScalingCallbackFn =
        unsafe extern "system" fn(HWND, Option<MagImageScalingCallbackFn>) -> BOOL;

    struct MagApi {
        module: HMODULE,
        initialize: MagInitializeFn,
        uninitialize: MagUninitializeFn,
        set_window_source: MagSetWindowSourceFn,
        set_window_transform: MagSetWindowTransformFn,
        set_window_filter_list: MagSetWindowFilterListFn,
        set_image_scaling_callback: MagSetImageScalingCallbackFn,
    }

    impl MagApi {
        fn load() -> Result<Self, String> {
            unsafe {
                let module = LoadLibraryW(w!("magnification.dll"))
                    .map_err(|e| format!("无法加载 magnification.dll：{e}"))?;
                macro_rules! load_sym {
                    ($name:literal, $ty:ty) => {{
                        let Some(proc) = GetProcAddress(module, s!($name)) else {
                            let _ = FreeLibrary(module);
                            return Err(format!("magnification.dll 缺少符号 {}", $name));
                        };
                        std::mem::transmute::<_, $ty>(proc)
                    }};
                }
                let initialize = load_sym!("MagInitialize", MagInitializeFn);
                let uninitialize = load_sym!("MagUninitialize", MagUninitializeFn);
                let set_window_source = load_sym!("MagSetWindowSource", MagSetWindowSourceFn);
                let set_window_transform =
                    load_sym!("MagSetWindowTransform", MagSetWindowTransformFn);
                let set_window_filter_list =
                    load_sym!("MagSetWindowFilterList", MagSetWindowFilterListFn);
                let set_image_scaling_callback =
                    load_sym!("MagSetImageScalingCallback", MagSetImageScalingCallbackFn);
                Ok(Self {
                    module,
                    initialize,
                    uninitialize,
                    set_window_source,
                    set_window_transform,
                    set_window_filter_list,
                    set_image_scaling_callback,
                })
            }
        }
    }

    impl Drop for MagApi {
        fn drop(&mut self) {
            unsafe {
                let _ = FreeLibrary(self.module);
            }
        }
    }

    struct CallbackFrame {
        width: u32,
        height: u32,
        stride: usize,
        bgra: Vec<u8>,
        seq: u64,
    }

    thread_local! {
        static LATEST_MAG_FRAME: RefCell<CallbackFrame> = const {
            RefCell::new(CallbackFrame {
                width: 0,
                height: 0,
                stride: 0,
                bgra: Vec::new(),
                seq: 0,
            })
        };
    }

    unsafe extern "system" fn mag_image_callback(
        _hwnd: HWND,
        srcdata: *mut c_void,
        srcheader: MagImageHeader,
        _destdata: *mut c_void,
        _destheader: MagImageHeader,
        _unclipped: RECT,
        _clipped: RECT,
        _dirty: HRGN,
    ) -> BOOL {
        if !srcdata.is_null() && srcheader.width > 0 && srcheader.height > 0 {
            let stride = srcheader.stride as usize;
            if let Some(total) = stride.checked_mul(srcheader.height as usize) {
                if total > 0 && total <= 32 * 1024 * 1024 {
                    let slice = std::slice::from_raw_parts(srcdata as *const u8, total);
                    LATEST_MAG_FRAME.with(|cell| {
                        let mut frame = cell.borrow_mut();
                        frame.width = srcheader.width;
                        frame.height = srcheader.height;
                        frame.stride = stride;
                        frame.bgra.clear();
                        frame.bgra.extend_from_slice(slice);
                        frame.seq = frame.seq.wrapping_add(1);
                    });
                }
            }
        }
        BOOL(1)
    }

    unsafe extern "system" fn host_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    enum WorkerMsg {
        Capture {
            bar_hwnd_raw: usize,
            rect: ComputedCaptureRect,
            max_edge: u32,
            force: bool,
            reply: mpsc::SyncSender<Vec<u8>>,
        },
        Shutdown,
    }

    struct BackdropWorker {
        tx: mpsc::SyncSender<WorkerMsg>,
        join: Option<JoinHandle<()>>,
    }

    static ACTIVE: AtomicBool = AtomicBool::new(false);
    static WORKER: Mutex<Option<BackdropWorker>> = Mutex::new(None);

    pub fn is_worker_running() -> bool {
        ACTIVE.load(Ordering::SeqCst)
    }

    pub fn virtual_screen_bounds() -> VirtualScreenBounds {
        unsafe {
            VirtualScreenBounds {
                left: GetSystemMetrics(SM_XVIRTUALSCREEN),
                top: GetSystemMetrics(SM_YVIRTUALSCREEN),
                width: GetSystemMetrics(SM_CXVIRTUALSCREEN),
                height: GetSystemMetrics(SM_CYVIRTUALSCREEN),
            }
        }
    }

    pub fn client_origin_phys(hwnd_raw: *mut c_void) -> Option<(i32, i32)> {
        let mut pt = POINT { x: 0, y: 0 };
        let ok = unsafe { ClientToScreen(HWND(hwnd_raw), &mut pt) };
        if ok.as_bool() {
            Some((pt.x, pt.y))
        } else {
            None
        }
    }

    fn pump_messages() {
        unsafe {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    }

    fn spawn_worker() -> Result<BackdropWorker, String> {
        let (tx, rx) = mpsc::sync_channel::<WorkerMsg>(4);
        let (init_tx, init_rx) = mpsc::sync_channel::<Result<(), String>>(1);

        let join = thread::Builder::new()
            .name("crystal-mag-backdrop".into())
            .spawn(move || {
                let api = match MagApi::load() {
                    Ok(a) => a,
                    Err(err) => {
                        let _ = init_tx.send(Err(err));
                        return;
                    }
                };
                if unsafe { !(api.initialize)().as_bool() } {
                    let _ = init_tx.send(Err("MagInitialize 返回 FALSE".to_string()));
                    return;
                }

                let hinst = unsafe {
                    GetModuleHandleW(PCWSTR::null())
                        .map(|m| HINSTANCE(m.0))
                        .unwrap_or_default()
                };
                let class_name: Vec<u16> = format!(
                    "DesktopHubCrystalMagHost_{}\0",
                    std::process::id()
                )
                .encode_utf16()
                .collect();

                let wc = WNDCLASSEXW {
                    cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                    lpfnWndProc: Some(host_wnd_proc),
                    hInstance: hinst,
                    lpszClassName: PCWSTR(class_name.as_ptr()),
                    ..Default::default()
                };
                unsafe {
                    let _ = RegisterClassExW(&wc);
                }

                let mut cur_w: i32 = 560;
                let mut cur_h: i32 = 80;
                let host_ex: WINDOW_EX_STYLE =
                    WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE;
                let host_hwnd = match unsafe {
                    CreateWindowExW(
                        host_ex,
                        PCWSTR(class_name.as_ptr()),
                        w!("CrystalMagHost"),
                        WINDOW_STYLE(WS_POPUP.0),
                        0,
                        0,
                        cur_w,
                        cur_h,
                        None,
                        None,
                        Some(hinst),
                        None,
                    )
                } {
                    Ok(hw) if !hw.0.is_null() => hw,
                    Ok(_) => {
                        unsafe {
                            let _ = (api.uninitialize)();
                            let _ = UnregisterClassW(PCWSTR(class_name.as_ptr()), Some(hinst));
                        }
                        let _ = init_tx.send(Err("创建隐形放大镜宿主窗返回空句柄".to_string()));
                        return;
                    }
                    Err(e) => {
                        unsafe {
                            let _ = (api.uninitialize)();
                            let _ = UnregisterClassW(PCWSTR(class_name.as_ptr()), Some(hinst));
                        }
                        let _ = init_tx.send(Err(format!("创建隐形放大镜宿主窗失败：{e}")));
                        return;
                    }
                };

                unsafe {
                    // alpha = 0 + WS_EX_TRANSPARENT：对用户肉眼 100% 隐形且完全不拦截鼠标点击
                    let _ = SetLayeredWindowAttributes(host_hwnd, windows::Win32::Foundation::COLORREF(0), 0, LWA_ALPHA);
                    let _ = ShowWindow(host_hwnd, SW_SHOWNOACTIVATE);
                }

                let mag_hwnd = match unsafe {
                    CreateWindowExW(
                        WINDOW_EX_STYLE(0),
                        w!("Magnifier"),
                        w!("CrystalMagChild"),
                        WINDOW_STYLE(WS_CHILD.0 | WS_VISIBLE.0),
                        0,
                        0,
                        cur_w,
                        cur_h,
                        Some(host_hwnd),
                        None,
                        Some(hinst),
                        None,
                    )
                } {
                    Ok(hw) if !hw.0.is_null() => hw,
                    Ok(_) => {
                        unsafe {
                            let _ = DestroyWindow(host_hwnd);
                            let _ = (api.uninitialize)();
                            let _ = UnregisterClassW(PCWSTR(class_name.as_ptr()), Some(hinst));
                        }
                        let _ = init_tx.send(Err("创建 Magnifier 子控件返回空句柄".to_string()));
                        return;
                    }
                    Err(e) => {
                        unsafe {
                            let _ = DestroyWindow(host_hwnd);
                            let _ = (api.uninitialize)();
                            let _ = UnregisterClassW(PCWSTR(class_name.as_ptr()), Some(hinst));
                        }
                        let _ = init_tx.send(Err(format!("创建 Magnifier 子控件失败：{e}")));
                        return;
                    }
                };

                let mut identity = MagTransform {
                    v: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
                };
                unsafe {
                    let _ = (api.set_window_transform)(mag_hwnd, &mut identity);
                    let cb_ok = (api.set_image_scaling_callback)(mag_hwnd, Some(mag_image_callback));
                    if !cb_ok.as_bool() {
                        let _ = DestroyWindow(mag_hwnd);
                        let _ = DestroyWindow(host_hwnd);
                        let _ = (api.uninitialize)();
                        let _ = UnregisterClassW(PCWSTR(class_name.as_ptr()), Some(hinst));
                        let _ = init_tx.send(Err("MagSetImageScalingCallback 注册失败".to_string()));
                        return;
                    }
                }

                let _ = init_tx.send(Ok(()));

                let mut last_filtered_bar: usize = 0;
                let mut last_hash: Option<u64> = None;
                // 上一次成功应用的抓帧几何（物理左上角 + 尺寸）。
                // Magnifier 在放大表面尺寸变化后需要重建过滤/源状态，几何变化时重设一次，
                // 尽量降低「灵动岛自身窗口被纳入放大」这类坏帧的出现概率；
                // 前端另有顶部纯黑带坏帧保护作为最终兜底。
                let mut last_geometry: Option<(i32, i32, u32, u32)> = None;

                while let Ok(msg) = rx.recv() {
                    match msg {
                        WorkerMsg::Shutdown => break,
                        WorkerMsg::Capture {
                            bar_hwnd_raw,
                            rect,
                            max_edge,
                            force,
                            reply,
                        } => {
                            let target_w = rect.phys_width as i32;
                            let target_h = rect.phys_height as i32;
                            let geometry = (rect.phys_left, rect.phys_top, rect.phys_width, rect.phys_height);
                            let geometry_changed = last_geometry != Some(geometry);

                            if target_w != cur_w || target_h != cur_h {
                                cur_w = target_w;
                                cur_h = target_h;
                                unsafe {
                                    let _ = SetWindowPos(
                                        host_hwnd,
                                        None,
                                        0,
                                        0,
                                        cur_w,
                                        cur_h,
                                        SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOMOVE,
                                    );
                                    let _ = SetWindowPos(
                                        mag_hwnd,
                                        None,
                                        0,
                                        0,
                                        cur_w,
                                        cur_h,
                                        SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOMOVE,
                                    );
                                    // 先让窗口尺寸消息落地，再做过滤重设与源更新
                                    let _ = UpdateWindow(host_hwnd);
                                    let _ = UpdateWindow(mag_hwnd);
                                }
                                pump_messages();
                            }

                            // 几何变化后重设窗口过滤，避免放大表面重建期间把灵动岛自身窗口
                            // 纳入放大（其透明头部会被渲染成约 100px 的纯黑带）。
                            if bar_hwnd_raw != last_filtered_bar || geometry_changed {
                                let mut excludes = [HWND(bar_hwnd_raw as *mut c_void), host_hwnd];
                                let ok = unsafe {
                                    (api.set_window_filter_list)(
                                        mag_hwnd,
                                        MW_FILTERMODE_EXCLUDE,
                                        excludes.len() as i32,
                                        excludes.as_mut_ptr(),
                                    )
                                };
                                if ok.as_bool() {
                                    last_filtered_bar = bar_hwnd_raw;
                                }
                            }

                            let prev_seq = LATEST_MAG_FRAME.with(|c| c.borrow().seq);
                            let src_rect = RECT {
                                left: rect.phys_left,
                                top: rect.phys_top,
                                right: rect.phys_left + target_w,
                                bottom: rect.phys_top + target_h,
                            };

                            let ok = unsafe { (api.set_window_source)(mag_hwnd, src_rect).as_bool() };
                            let mut cur_seq = LATEST_MAG_FRAME.with(|c| c.borrow().seq);
                            if ok && cur_seq == prev_seq {
                                unsafe {
                                    let _ = InvalidateRect(Some(mag_hwnd), None, true);
                                    let _ = UpdateWindow(mag_hwnd);
                                }
                                pump_messages();
                                cur_seq = LATEST_MAG_FRAME.with(|c| c.borrow().seq);
                            }
                            if ok {
                                last_geometry = Some(geometry);
                            }

                            let packet = if ok && cur_seq > 0 {
                                LATEST_MAG_FRAME.with(|cell| {
                                    let frame = cell.borrow();
                                    if let Some((dw, dh, rgba)) = bgra_to_rgba_downsampled(
                                        &frame.bgra,
                                        frame.width,
                                        frame.height,
                                        frame.stride,
                                        max_edge,
                                    ) {
                                        let h = fast_frame_hash(&rgba, &rect, dw, dh);
                                        if !force && last_hash == Some(h) {
                                            pack_backdrop_response(dw, dh, false, Some(&rect), None)
                                        } else {
                                            last_hash = Some(h);
                                            pack_backdrop_response(
                                                dw,
                                                dh,
                                                true,
                                                Some(&rect),
                                                Some(&rgba),
                                            )
                                        }
                                    } else {
                                        pack_backdrop_response(0, 0, false, None, None)
                                    }
                                })
                            } else {
                                pack_backdrop_response(0, 0, false, None, None)
                            };
                            let _ = reply.send(packet);
                        }
                    }
                }

                // 线程退出前彻底清理回调、窗口与 Magnification 运行时
                LATEST_MAG_FRAME.with(|cell| {
                    let mut f = cell.borrow_mut();
                    f.bgra.clear();
                    f.bgra.shrink_to_fit();
                    f.seq = 0;
                });
                unsafe {
                    let _ = (api.set_image_scaling_callback)(mag_hwnd, None);
                    let _ = DestroyWindow(mag_hwnd);
                    let _ = DestroyWindow(host_hwnd);
                    let _ = (api.uninitialize)();
                    let _ = UnregisterClassW(PCWSTR(class_name.as_ptr()), Some(hinst));
                }
            })
            .map_err(|e| format!("启动流晶桌面折射线程失败：{e}"))?;

        match init_rx.recv() {
            Ok(Ok(())) => Ok(BackdropWorker {
                tx,
                join: Some(join),
            }),
            Ok(Err(err)) => {
                let _ = join.join();
                Err(err)
            }
            Err(_) => {
                let _ = join.join();
                Err("流晶桌面折射线程异常中断".to_string())
            }
        }
    }

    pub fn set_capture_enabled(enabled: bool) -> Result<bool, String> {
        let mut guard = WORKER.lock().unwrap_or_else(|e| e.into_inner());
        if !enabled {
            if let Some(mut worker) = guard.take() {
                let _ = worker.tx.send(WorkerMsg::Shutdown);
                if let Some(join) = worker.join.take() {
                    let _ = join.join();
                }
            }
            ACTIVE.store(false, Ordering::SeqCst);
            return Ok(false);
        }
        if guard.is_some() {
            ACTIVE.store(true, Ordering::SeqCst);
            return Ok(true);
        }
        match spawn_worker() {
            Ok(worker) => {
                *guard = Some(worker);
                ACTIVE.store(true, Ordering::SeqCst);
                Ok(true)
            }
            Err(err) => {
                ACTIVE.store(false, Ordering::SeqCst);
                Err(err)
            }
        }
    }

    pub fn capture_frame(
        bar_hwnd_raw: usize,
        rect: ComputedCaptureRect,
        max_edge: u32,
        force: bool,
    ) -> Vec<u8> {
        let tx = {
            let mut guard = WORKER.lock().unwrap_or_else(|e| e.into_inner());
            if guard.is_none() {
                if !ACTIVE.load(Ordering::SeqCst) {
                    return pack_backdrop_response(0, 0, false, None, None);
                }
                match spawn_worker() {
                    Ok(w) => *guard = Some(w),
                    Err(_) => {
                        ACTIVE.store(false, Ordering::SeqCst);
                        return pack_backdrop_response(0, 0, false, None, None);
                    }
                }
            }
            guard.as_ref().map(|w| w.tx.clone())
        };

        let Some(tx) = tx else {
            return pack_backdrop_response(0, 0, false, None, None);
        };

        let (reply_tx, reply_rx) = mpsc::sync_channel::<Vec<u8>>(1);
        if tx
            .try_send(WorkerMsg::Capture {
                bar_hwnd_raw,
                rect,
                max_edge,
                force,
                reply: reply_tx,
            })
            .is_err()
        {
            return pack_backdrop_response(0, 0, false, None, None);
        }
        reply_rx
            .recv_timeout(std::time::Duration::from_millis(250))
            .unwrap_or_else(|_| pack_backdrop_response(0, 0, false, None, None))
    }
}

/// 强制停机流晶桌面折射放大镜线程并释放系统资源（供切离主题、隐藏灵动岛或退出应用调用）。
pub fn stop_backdrop_capture() {
    #[cfg(windows)]
    {
        let _ = win_impl::set_capture_enabled(false);
    }
}

/// 查询放大镜后台线程当前是否处于运行状态（供调试/自动化验收确认停机释放 CPU）。
#[tauri::command]
pub fn crystal_backdrop_status() -> bool {
    #[cfg(windows)]
    {
        win_impl::is_worker_running()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// 按需启停流晶「桌面折射」Windows Magnification API 穿透抓帧线程。
#[tauri::command]
pub fn set_crystal_backdrop_capture(enabled: bool) -> Result<bool, String> {
    #[cfg(windows)]
    {
        win_impl::set_capture_enabled(enabled)
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Ok(false)
    }
}

/// 抓取灵动岛背后真实桌面像素并以紧凑二进制 `tauri::ipc::Response` 返回给前端 WebGL2。
#[tauri::command]
pub fn capture_crystal_backdrop(app: AppHandle, req: CaptureBackdropRequest) -> Response {
    #[cfg(windows)]
    {
        let Some(bar) = app.get_webview_window(crate::windows::BAR) else {
            return Response::new(pack_backdrop_response(0, 0, false, None, None));
        };
        if !bar.is_visible().unwrap_or(false) {
            return Response::new(pack_backdrop_response(0, 0, false, None, None));
        }
        let Ok(hwnd) = bar.hwnd() else {
            return Response::new(pack_backdrop_response(0, 0, false, None, None));
        };
        let Some(origin) = win_impl::client_origin_phys(hwnd.0) else {
            return Response::new(pack_backdrop_response(0, 0, false, None, None));
        };
        let scale = bar.scale_factor().unwrap_or(1.0);
        let screen = win_impl::virtual_screen_bounds();
        let Some(computed) = compute_capture_physical_rect(origin, scale, &req, screen) else {
            return Response::new(pack_backdrop_response(0, 0, false, None, None));
        };
        let max_edge = req.max_edge.unwrap_or(DEFAULT_MAX_EDGE);
        let force = req.force.unwrap_or(false);
        let bytes = win_impl::capture_frame(hwnd.0 as usize, computed, max_edge, force);
        Response::new(bytes)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, req);
        Response::new(pack_backdrop_response(0, 0, false, None, None))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compute_capture_rect_aligns_dpi_and_clips_top_edge_with_zero_offset_drift() {
        let screen = VirtualScreenBounds {
            left: 0,
            top: 0,
            width: 2560,
            height: 1440,
        };
        // 模拟 125% DPI 贴顶灵动岛：窗口客户端原点 (400, 0)，岛在客户端内 (320, 0, 520x44)，pad=24
        let req = CaptureBackdropRequest {
            x: 320.0,
            y: 0.0,
            width: 520.0,
            height: 44.0,
            pad_px: Some(24.0),
            max_edge: Some(560),
            force: None,
        };
        let r = compute_capture_physical_rect((400, 0), 1.25, &req, screen).expect("valid rect");
        // x: 400 + (320 - 24) * 1.25 = 400 + 370 = 770
        assert_eq!(r.phys_left, 770);
        // 顶边 y = 0 - 30 被屏幕顶沿裁剪至 0，origin_css_y 必须精确还原为 0.0（不产生 24px 垂向错位）
        assert_eq!(r.phys_top, 0);
        assert!((r.origin_css_y - 0.0).abs() < 1e-4);
        assert!((r.origin_css_x - 296.0).abs() < 1e-4);
        // 物理高度：(44 + 24) * 1.25 = 85
        assert_eq!(r.phys_height, 85);
        assert_eq!(r.phys_width, 710);
    }

    #[test]
    fn compute_capture_rect_supports_negative_secondary_monitor_and_rejects_invalid() {
        let multi = VirtualScreenBounds {
            left: -1920,
            top: -180,
            width: 4480,
            height: 1620,
        };
        let req = CaptureBackdropRequest {
            x: 100.0,
            y: 10.0,
            width: 400.0,
            height: 300.0,
            pad_px: Some(16.0),
            max_edge: None,
            force: None,
        };
        let r = compute_capture_physical_rect((-1500, -180), 1.5, &req, multi).expect("valid");
        assert_eq!(r.phys_left, -1374);
        assert_eq!(r.phys_top, -180);
        assert!(r.phys_width > 600);

        let bad = CaptureBackdropRequest {
            x: 0.0,
            y: 0.0,
            width: 2.0,
            height: 2.0,
            pad_px: None,
            max_edge: None,
            force: None,
        };
        assert!(compute_capture_physical_rect((0, 0), 1.0, &bad, multi).is_none());
    }

    #[test]
    fn bgra_conversion_downsampling_hash_and_binary_header_packing_work() {
        // 构造 8x4 BGRA 测试图（每像素 B=10, G=20, R=30, A=0）
        let w = 8u32;
        let h = 4u32;
        let stride = (w as usize) * 4;
        let mut bgra = vec![0u8; stride * (h as usize)];
        for px in bgra.chunks_exact_mut(4) {
            px[0] = 10;
            px[1] = 20;
            px[2] = 30;
            px[3] = 0;
        }
        let (dw, dh, rgba) =
            bgra_to_rgba_downsampled(&bgra, w, h, stride, 560).expect("convert ok");
        assert_eq!((dw, dh), (8, 4));
        assert_eq!(&rgba[0..4], &[30, 20, 10, 255]);

        let rect = ComputedCaptureRect {
            phys_left: 100,
            phys_top: 0,
            phys_width: 8,
            phys_height: 4,
            origin_css_x: 12.5,
            origin_css_y: 0.0,
            css_width: 8.0,
            css_height: 4.0,
        };
        let h1 = fast_frame_hash(&rgba, &rect, dw, dh);
        let mut rgba2 = rgba.clone();
        rgba2[0] = 99;
        let h2 = fast_frame_hash(&rgba2, &rect, dw, dh);
        assert_ne!(h1, h2);

        let full = pack_backdrop_response(dw, dh, true, Some(&rect), Some(&rgba));
        assert_eq!(full.len(), BACKDROP_HEADER_BYTES + rgba.len());
        assert_eq!(u32::from_le_bytes(full[0..4].try_into().unwrap()), 8);
        assert_eq!(u32::from_le_bytes(full[4..8].try_into().unwrap()), 4);
        assert_eq!(u32::from_le_bytes(full[8..12].try_into().unwrap()), 1);
        assert!((f32::from_le_bytes(full[12..16].try_into().unwrap()) - 12.5).abs() < 1e-5);

        let unchanged = pack_backdrop_response(dw, dh, false, Some(&rect), Some(&rgba));
        assert_eq!(unchanged.len(), BACKDROP_HEADER_BYTES);
        assert_eq!(u32::from_le_bytes(unchanged[8..12].try_into().unwrap()), 0);
    }

    #[test]
    fn lifecycle_stop_is_idempotent_when_idle() {
        stop_backdrop_capture();
        assert!(!crystal_backdrop_status());
    }
}
