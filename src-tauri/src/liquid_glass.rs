//! 独立「液态玻璃（Liquid Glass）」主题的 Windows 实时背后桌面采图引擎。
//!
//! 核心原则：
//! - 严格按需启停：非 `liquid-glass` 主题、窗口隐藏或全屏细线态时立刻释放底层图形句柄，CPU/GPU 额外开销归零；
//! - 零鬼影且零截图副作用：优先使用 Windows 原生 `Magnification.dll`（`MW_FILTERMODE_EXCLUDE`）在 DWM 合成层排除灵动岛自身，
//!   绝不为液态玻璃偷偷强开 `WDA_EXCLUDEFROMCAPTURE`，保证普通模式下 Snipaste / Win+Shift+S 依然能正常截取灵动岛；
//! - 智能降级：若 `Magnification` 不可用且用户本身已开启会议隐身，则安全走 GDI 零鬼影直采（`gdi-stealth`）；
//!   否则绝不自拍产生发白鬼影，而是只读感知桌面壁纸平均色调与亮度，返回 `mode = "fallback"` 由前端渲染高透折光玻璃材质；
//! - 1/4 分辨率 + ~22fps（45ms）上限 + 脏帧跳过（静态桌面 0 FPS / 0 IPC）+ 3 趟可分离盒式模糊 + 亮度自适应暗罩。

use crate::{
    liquid_glass_core::{
        compute_adaptive_scrim_alpha, compute_downsample_size, compute_luma_and_average_rgb,
        separable_box_blur_3pass, DirtyFrameDetector, LiquidGlassFrame, LIQUID_GLASS_EVENT,
    },
    state, windows, AppState,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// 供 Tauri 状态管理的最新液态玻璃帧缓存与后台采图线程句柄。
pub struct LiquidGlassState {
    frame: Arc<Mutex<LiquidGlassFrame>>,
    worker_handle: Mutex<Option<std::thread::JoinHandle<()>>>,
}

impl Default for LiquidGlassState {
    fn default() -> Self {
        Self {
            frame: Arc::new(Mutex::new(LiquidGlassFrame::inactive(0))),
            worker_handle: Mutex::new(None),
        }
    }
}

impl LiquidGlassState {
    /// 阻塞等待并回收液态玻璃后台采图线程（需在 `AppState.running` 置为 `false` 后调用）。
    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.worker_handle.lock() {
            if let Some(handle) = guard.take() {
                let _ = handle.join();
            }
        }
    }
}

/// 置位停止标志并回收液态玻璃后台采图线程，确保图形窗口与 `Magnification.dll` 资源在退出前完整释放。
pub fn shutdown(app: &AppHandle) {
    if let Some(app_state) = app.try_state::<AppState>() {
        app_state.running.store(false, Ordering::Relaxed);
    }
    if let Some(glass_state) = app.try_state::<LiquidGlassState>() {
        glass_state.shutdown();
    }
}

/// 仅当配置开启会议隐身且全局权威状态确认全窗均受 `WDA_EXCLUDEFROMCAPTURE` 保护时，才允许进入 `gdi-stealth`。
pub fn can_use_gdi_stealth(hide_from_capture: bool, all_protected: bool) -> bool {
    hide_from_capture && all_protected
}

/// 可随时响应退出标志的短切片休眠，确保应用退出时后台线程可在 50ms 内快速收敛回收。
fn sleep_interruptible(running: &AtomicBool, total: Duration) {
    let start = Instant::now();
    while running.load(Ordering::Relaxed) {
        let elapsed = start.elapsed();
        if elapsed >= total {
            break;
        }
        let remain = total.saturating_sub(elapsed);
        std::thread::sleep(remain.min(Duration::from_millis(50)));
    }
}

/// 判定液态玻璃采图引擎当前是否应当处于激活工作态。
pub fn should_run_liquid_glass_capture(
    theme: &str,
    bar_visible: bool,
    fullscreen_suppressed: bool,
    tucked: bool,
) -> bool {
    theme == state::THEME_LIQUID_GLASS && bar_visible && !fullscreen_suppressed && !tucked
}

/// 判定当前环境下的采图后端优先级（绝不在未开启会议隐身时回退到会自拍的 GDI）。
pub fn decide_capture_backend(
    magnification_ready: bool,
    hide_from_capture: bool,
) -> &'static str {
    if magnification_ready {
        "magnification"
    } else if hide_from_capture {
        "gdi-stealth"
    } else {
        "wallpaper-fallback"
    }
}

#[tauri::command]
pub fn liquid_glass_snapshot(state: tauri::State<'_, LiquidGlassState>) -> LiquidGlassFrame {
    state.frame.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

fn publish_frame(app: &AppHandle, frame: LiquidGlassFrame) {
    if let Some(state) = app.try_state::<LiquidGlassState>() {
        *state.frame.lock().unwrap_or_else(|e| e.into_inner()) = frame.clone();
    }
    let _ = app.emit_to(windows::BAR, LIQUID_GLASS_EVENT, &frame);
}

#[cfg(all(windows, not(test)))]
mod platform {
    use super::*;
    use crate::liquid_glass_core::{
        compute_magnification_host_size, downsample_to_rgba, validate_mag_image_layout,
    };
    use ::windows::core::{w, BOOL};
    use ::windows::Win32::{
        Foundation::{
            FreeLibrary, GetLastError, COLORREF, ERROR_CLASS_ALREADY_EXISTS, HWND, LPARAM, LRESULT,
            RECT, WPARAM,
        },
        Graphics::Gdi::{
            CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC,
            SelectObject, SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
            DIB_RGB_COLORS, HALFTONE, HRGN, SRCCOPY,
        },
        System::{
            LibraryLoader::{GetModuleHandleW, GetProcAddress, LoadLibraryW},
            Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ},
        },
        UI::WindowsAndMessaging::{
            CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, PeekMessageW,
            RegisterClassW, SetLayeredWindowAttributes, SetWindowPos, TranslateMessage, LWA_ALPHA,
            MSG, PM_REMOVE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOZORDER, WNDCLASSW, WS_CHILD,
            WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT, WS_POPUP,
            WS_VISIBLE,
        },
    };
    use core::ffi::c_void;
    use std::cell::RefCell;
    use std::path::PathBuf;

    const MW_FILTERMODE_EXCLUDE: u32 = 0;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Guid {
        data1: u32,
        data2: u16,
        data3: u16,
        data4: [u8; 8],
    }

    /// 对应 Windows SDK `magnification.h` 中的 `MAGIMAGEHEADER`（64 位固定 40 字节）。
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct MagImageHeader {
        width: u32,
        height: u32,
        format: Guid,
        stride: u32,
        offset: u32,
        cb_size: usize,
    }

    const _: () = {
        assert!(core::mem::size_of::<Guid>() == 16);
    };

    #[cfg(target_pointer_width = "64")]
    const _: () = {
        assert!(core::mem::size_of::<MagImageHeader>() == 40);
    };

    /// `GUID_WICPixelFormat32bppRGBA` = `{F5C7AD2D-6A8D-43DD-A7A8-A29935261AE9}`
    fn is_wic_rgba_guid(g: &Guid) -> bool {
        g.data1 == 0xF5C7AD2D
            && g.data2 == 0x6A8D
            && g.data3 == 0x43DD
            && g.data4 == [0xA7, 0xA8, 0xA2, 0x99, 0x35, 0x26, 0x1A, 0xE9]
    }

    type MagImageScalingCallback = unsafe extern "system" fn(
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
    type MagSetWindowFilterListFn = unsafe extern "system" fn(HWND, u32, i32, *mut HWND) -> BOOL;
    type MagSetImageScalingCallbackFn =
        unsafe extern "system" fn(HWND, Option<MagImageScalingCallback>) -> BOOL;

    struct MagCallbackSlot {
        target_w: u32,
        target_h: u32,
        rgba: Vec<u8>,
        captured: bool,
    }

    thread_local! {
        static MAG_SLOT: RefCell<MagCallbackSlot> = RefCell::new(MagCallbackSlot {
            target_w: 0,
            target_h: 0,
            rgba: Vec::new(),
            captured: false,
        });
    }

    unsafe extern "system" fn mag_scaling_callback(
        _hwnd: HWND,
        srcdata: *mut c_void,
        srcheader: MagImageHeader,
        _destdata: *mut c_void,
        _destheader: MagImageHeader,
        _unclipped: RECT,
        _clipped: RECT,
        _dirty: HRGN,
    ) -> BOOL {
        if srcdata.is_null() {
            return BOOL(1);
        }
        let Some((offset, pixel_span)) = validate_mag_image_layout(
            srcheader.width as usize,
            srcheader.height as usize,
            srcheader.stride as usize,
            srcheader.offset as usize,
            srcheader.cb_size,
        ) else {
            return BOOL(1);
        };
        let is_bgra = !is_wic_rgba_guid(&srcheader.format);
        // 已通过 checked_mul/checked_add 校验 offset + pixel_span <= srcheader.cb_size。
        let src_slice = core::slice::from_raw_parts((srcdata as *const u8).add(offset), pixel_span);
        MAG_SLOT.with(|cell| {
            let mut slot = cell.borrow_mut();
            let dst_w = if slot.target_w > 0 { slot.target_w } else { srcheader.width };
            let dst_h = if slot.target_h > 0 { slot.target_h } else { srcheader.height };
            slot.rgba = downsample_to_rgba(
                src_slice,
                srcheader.width,
                srcheader.height,
                srcheader.stride as usize,
                is_bgra,
                dst_w,
                dst_h,
            );
            slot.captured = !slot.rgba.is_empty();
        });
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

    /// 持有 Windows Magnification API 隐藏宿主与放大镜子窗的按需会话；Drop 时 100% 释放所有句柄。
    pub struct MagnificationSession {
        module: ::windows::Win32::Foundation::HMODULE,
        host_hwnd: HWND,
        mag_hwnd: HWND,
        filtered_bar_hwnd: isize,
        cur_x: i32,
        cur_y: i32,
        cur_w: u32,
        cur_h: u32,
        mag_uninit: MagUninitializeFn,
        mag_set_source: MagSetWindowSourceFn,
        mag_set_filter: MagSetWindowFilterListFn,
        mag_set_callback: MagSetImageScalingCallbackFn,
    }

    impl MagnificationSession {
        pub fn try_create(bar_hwnd: HWND) -> Option<Self> {
            unsafe {
                let module = LoadLibraryW(w!("Magnification.dll")).ok()?;
                let p_init = GetProcAddress(module, ::windows::core::s!("MagInitialize"));
                let p_uninit = GetProcAddress(module, ::windows::core::s!("MagUninitialize"));
                let p_source = GetProcAddress(module, ::windows::core::s!("MagSetWindowSource"));
                let p_filter = GetProcAddress(module, ::windows::core::s!("MagSetWindowFilterList"));
                let p_cb = GetProcAddress(module, ::windows::core::s!("MagSetImageScalingCallback"));
                let (Some(f_init), Some(f_uninit), Some(f_source), Some(f_filter), Some(f_cb)) =
                    (p_init, p_uninit, p_source, p_filter, p_cb)
                else {
                    let _ = FreeLibrary(module);
                    return None;
                };
                let mag_init: MagInitializeFn = core::mem::transmute(f_init);
                let mag_uninit: MagUninitializeFn = core::mem::transmute(f_uninit);
                let mag_set_source: MagSetWindowSourceFn = core::mem::transmute(f_source);
                let mag_set_filter: MagSetWindowFilterListFn = core::mem::transmute(f_filter);
                let mag_set_callback: MagSetImageScalingCallbackFn = core::mem::transmute(f_cb);

                if !mag_init().as_bool() {
                    let _ = FreeLibrary(module);
                    return None;
                }

                // 注册失败时不缓存失败状态，允许后续重试；已存在同类名（1410）视为可用。
                static CLASS_READY: Mutex<bool> = Mutex::new(false);
                let hinst = match GetModuleHandleW(None) {
                    Ok(h) => h,
                    Err(_) => {
                        let _ = mag_uninit();
                        let _ = FreeLibrary(module);
                        return None;
                    }
                };
                let class_name = w!("DesktopHubLiteLiquidGlassMagHost");
                {
                    let mut class_ready = CLASS_READY.lock().unwrap_or_else(|e| e.into_inner());
                    if !*class_ready {
                        let atom = RegisterClassW(&WNDCLASSW {
                            lpfnWndProc: Some(host_wnd_proc),
                            hInstance: hinst.into(),
                            lpszClassName: class_name,
                            ..Default::default()
                        });
                        if atom != 0 || GetLastError() == ERROR_CLASS_ALREADY_EXISTS {
                            *class_ready = true;
                        } else {
                            let _ = mag_uninit();
                            let _ = FreeLibrary(module);
                            return None;
                        }
                    }
                }

                let init_w = 96i32;
                let init_h = 48i32;
                let host_hwnd = match CreateWindowExW(
                    WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                    class_name,
                    w!(""),
                    WS_POPUP | WS_VISIBLE,
                    0,
                    0,
                    init_w,
                    init_h,
                    None,
                    None,
                    Some(hinst.into()),
                    None,
                ) {
                    Ok(h) => h,
                    Err(_) => {
                        let _ = mag_uninit();
                        let _ = FreeLibrary(module);
                        return None;
                    }
                };
                let _ = SetLayeredWindowAttributes(host_hwnd, COLORREF(0), 0, LWA_ALPHA);

                let mag_hwnd = match CreateWindowExW(
                    Default::default(),
                    w!("Magnifier"),
                    w!(""),
                    WS_CHILD | WS_VISIBLE,
                    0,
                    0,
                    init_w,
                    init_h,
                    Some(host_hwnd),
                    None,
                    Some(hinst.into()),
                    None,
                ) {
                    Ok(h) => h,
                    Err(_) => {
                        let _ = DestroyWindow(host_hwnd);
                        let _ = mag_uninit();
                        let _ = FreeLibrary(module);
                        return None;
                    }
                };

                // 同时排除灵动岛与透明宿主自身，避免放大镜采到宿主窗口。
                let mut exclude = [bar_hwnd, host_hwnd];
                if !mag_set_filter(
                    mag_hwnd,
                    MW_FILTERMODE_EXCLUDE,
                    exclude.len() as i32,
                    exclude.as_mut_ptr(),
                )
                .as_bool()
                {
                    let _ = DestroyWindow(host_hwnd);
                    let _ = mag_uninit();
                    let _ = FreeLibrary(module);
                    return None;
                }
                if !mag_set_callback(mag_hwnd, Some(mag_scaling_callback)).as_bool() {
                    let _ = DestroyWindow(host_hwnd);
                    let _ = mag_uninit();
                    let _ = FreeLibrary(module);
                    return None;
                }

                Some(Self {
                    module,
                    host_hwnd,
                    mag_hwnd,
                    filtered_bar_hwnd: bar_hwnd.0 as isize,
                    cur_x: 0,
                    cur_y: 0,
                    cur_w: 0,
                    cur_h: 0,
                    mag_uninit,
                    mag_set_source,
                    mag_set_filter,
                    mag_set_callback,
                })
            }
        }

        pub fn capture_behind(
            &mut self,
            bar_hwnd: HWND,
            rect: (i32, i32, i32, i32),
            dst_w: u32,
            dst_h: u32,
        ) -> Option<Vec<u8>> {
            let (host_w, host_h) = compute_magnification_host_size(rect)?;
            if dst_w == 0 || dst_h == 0 {
                return None;
            }
            unsafe {
                if self.filtered_bar_hwnd != bar_hwnd.0 as isize {
                    let mut exclude = [bar_hwnd, self.host_hwnd];
                    if !(self.mag_set_filter)(
                        self.mag_hwnd,
                        MW_FILTERMODE_EXCLUDE,
                        exclude.len() as i32,
                        exclude.as_mut_ptr(),
                    )
                    .as_bool()
                    {
                        return None;
                    }
                    self.filtered_bar_hwnd = bar_hwnd.0 as isize;
                }

                // 宿主与放大镜子窗始终保持源物理像素尺寸 src_w × src_h，并跟随目标所在显示器工作区坐标。
                if self.cur_x != rect.0
                    || self.cur_y != rect.1
                    || self.cur_w != host_w
                    || self.cur_h != host_h
                {
                    let _ = SetWindowPos(
                        self.host_hwnd,
                        None,
                        rect.0,
                        rect.1,
                        host_w as i32,
                        host_h as i32,
                        SWP_NOZORDER | SWP_NOACTIVATE,
                    );
                    if self.cur_w != host_w || self.cur_h != host_h {
                        let _ = SetWindowPos(
                            self.mag_hwnd,
                            None,
                            0,
                            0,
                            host_w as i32,
                            host_h as i32,
                            SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
                        );
                    }
                    self.cur_x = rect.0;
                    self.cur_y = rect.1;
                    self.cur_w = host_w;
                    self.cur_h = host_h;
                }

                MAG_SLOT.with(|cell| {
                    let mut slot = cell.borrow_mut();
                    slot.target_w = dst_w;
                    slot.target_h = dst_h;
                    slot.captured = false;
                    slot.rgba.clear();
                });

                let src_rect = RECT {
                    left: rect.0,
                    top: rect.1,
                    right: rect.0.saturating_add(host_w as i32),
                    bottom: rect.1.saturating_add(host_h as i32),
                };
                if !(self.mag_set_source)(self.mag_hwnd, src_rect).as_bool() {
                    return None;
                }
                // 泵取当前专属线程全部窗口与线程消息（含 mag_hwnd 子窗）。
                let mut msg = MSG::default();
                while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }

                MAG_SLOT.with(|cell| {
                    let mut slot = cell.borrow_mut();
                    if slot.captured && slot.rgba.len() == (dst_w as usize) * (dst_h as usize) * 4 {
                        Some(core::mem::take(&mut slot.rgba))
                    } else {
                        None
                    }
                })
            }
        }
    }

    impl Drop for MagnificationSession {
        fn drop(&mut self) {
            unsafe {
                let _ = (self.mag_set_callback)(self.mag_hwnd, None);
                let _ = DestroyWindow(self.host_hwnd);
                // 有限次非阻塞抽干 DestroyWindow 产生的残余线程/窗口消息。
                let mut msg = MSG::default();
                for _ in 0..64 {
                    if !PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                        break;
                    }
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                let _ = (self.mag_uninit)();
                let _ = FreeLibrary(self.module);
            }
        }
    }

    /// 仅当用户本身已开启会议隐身（主窗已带 WDA_EXCLUDEFROMCAPTURE，DWM 合成时自动隐身）时的零鬼影 GDI 直采。
    pub fn capture_gdi_stealth(
        rect: (i32, i32, i32, i32),
        dst_w: u32,
        dst_h: u32,
    ) -> Option<Vec<u8>> {
        let src_w = rect.2 - rect.0;
        let src_h = rect.3 - rect.1;
        if src_w <= 0 || src_h <= 0 || dst_w == 0 || dst_h == 0 {
            return None;
        }
        unsafe {
            let screen_dc = GetDC(None);
            if screen_dc.is_invalid() {
                return None;
            }
            let mem_dc = CreateCompatibleDC(Some(screen_dc));
            if mem_dc.is_invalid() {
                let _ = ReleaseDC(None, screen_dc);
                return None;
            }
            let bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: core::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: dst_w as i32,
                    biHeight: -(dst_h as i32), // top-down DIB
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits: *mut c_void = core::ptr::null_mut();
            let dib = match CreateDIBSection(Some(mem_dc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0) {
                Ok(h) if !h.is_invalid() && !bits.is_null() => h,
                _ => {
                    let _ = DeleteDC(mem_dc);
                    let _ = ReleaseDC(None, screen_dc);
                    return None;
                }
            };
            let prev = SelectObject(mem_dc, dib.into());
            let _ = SetStretchBltMode(mem_dc, HALFTONE);
            let ok = StretchBlt(
                mem_dc,
                0,
                0,
                dst_w as i32,
                dst_h as i32,
                Some(screen_dc),
                rect.0,
                rect.1,
                src_w,
                src_h,
                SRCCOPY,
            )
            .as_bool();

            let result = if ok {
                let byte_len = (dst_w as usize) * (dst_h as usize) * 4;
                let bgra = core::slice::from_raw_parts(bits as *const u8, byte_len);
                let mut rgba = vec![0u8; byte_len];
                for (dst, src) in rgba.chunks_exact_mut(4).zip(bgra.chunks_exact(4)) {
                    dst[0] = src[2];
                    dst[1] = src[1];
                    dst[2] = src[0];
                    dst[3] = 255;
                }
                Some(rgba)
            } else {
                None
            };

            let _ = SelectObject(mem_dc, prev);
            let _ = DeleteObject(dib.into());
            let _ = DeleteDC(mem_dc);
            let _ = ReleaseDC(None, screen_dc);
            result
        }
    }

    /// 降级方案：只读读取当前桌面壁纸路径并提取顶部居中区域平均色调与亮度（0 递归自拍、0 鬼影）。
    pub fn sample_wallpaper_fallback_tone() -> (f32, [u8; 3]) {
        const DEFAULT_TONE: (f32, [u8; 3]) = (0.22, [28, 36, 52]);
        let mut buf = [0u16; 1024];
        let mut bytes = core::mem::size_of_val(&buf) as u32;
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                w!("Control Panel\\Desktop"),
                w!("WallPaper"),
                RRF_RT_REG_SZ,
                None,
                Some(buf.as_mut_ptr().cast()),
                Some(&mut bytes),
            )
        };
        if status.0 != 0 {
            return DEFAULT_TONE;
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let path = PathBuf::from(String::from_utf16_lossy(&buf[..len]));
        if !path.is_file() {
            return DEFAULT_TONE;
        }
        let Ok(img) = image::open(&path) else {
            return DEFAULT_TONE;
        };
        let thumb = img.thumbnail(64, 36).to_rgba8();
        let w = thumb.width();
        let h = thumb.height();
        if w == 0 || h == 0 {
            return DEFAULT_TONE;
        }
        // 只采样顶部中央区域（对应灵动岛默认停靠区）
        let top_rows = (h / 3).max(1);
        let slice_len = (w as usize) * (top_rows as usize) * 4;
        let raw = thumb.as_raw();
        compute_luma_and_average_rgb(&raw[..slice_len.min(raw.len())])
    }

    pub fn bar_hwnd_and_rect(app: &AppHandle) -> Option<(HWND, (i32, i32, i32, i32))> {
        let win = app.get_webview_window(windows::BAR)?;
        let native = win.hwnd().ok()?;
        let pos = win.outer_position().ok()?;
        let size = win.outer_size().ok()?;
        if size.width == 0 || size.height == 0 {
            return None;
        }
        Some((
            HWND(native.0),
            (
                pos.x,
                pos.y,
                pos.x + size.width as i32,
                pos.y + size.height as i32,
            ),
        ))
    }
}

#[cfg(any(not(windows), test))]
mod platform {
    use super::*;
    pub struct MagnificationSession;
    impl MagnificationSession {
        pub fn try_create(_bar_hwnd: isize) -> Option<Self> {
            None
        }
        pub fn capture_behind(
            &mut self,
            _bar_hwnd: isize,
            _rect: (i32, i32, i32, i32),
            _dst_w: u32,
            _dst_h: u32,
        ) -> Option<Vec<u8>> {
            None
        }
    }
    pub fn capture_gdi_stealth(
        _rect: (i32, i32, i32, i32),
        _dst_w: u32,
        _dst_h: u32,
    ) -> Option<Vec<u8>> {
        None
    }
    pub fn sample_wallpaper_fallback_tone() -> (f32, [u8; 3]) {
        (0.22, [28, 36, 52])
    }
    pub fn bar_hwnd_and_rect(_app: &AppHandle) -> Option<(isize, (i32, i32, i32, i32))> {
        None
    }
}

/// 启动按需液态玻璃背后采图线程：非 `liquid-glass` 主题时 0 采图、0 图形句柄、低频休眠。
pub fn start(app: AppHandle) {
    let state_app = app.clone();
    let handle = std::thread::Builder::new()
        .name("island-liquid-glass".into())
        .spawn(move || {
            let mut mag_session: Option<platform::MagnificationSession> = None;
            let mut mag_failed_at: Option<Instant> = None;
            let mut dirty = DirtyFrameDetector::default();
            let mut was_active = false;
            let mut fallback_published = false;
            let mut seq: u64 = 0;

            while app.state::<AppState>().running.load(Ordering::Relaxed) {
                let app_state = app.state::<AppState>();
                let ui = app_state.ui.snapshot();
                let demand = app_state
                    .provider_demand
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone();
                let bar_visible = app
                    .get_webview_window(windows::BAR)
                    .and_then(|w| w.is_visible().ok())
                    .unwrap_or(false);
                let tucked = demand.synced && demand.tucked;
                let active = should_run_liquid_glass_capture(
                    &ui.theme,
                    bar_visible,
                    ui.fullscreen_suppressed,
                    tucked,
                );

                if !active {
                    if mag_session.is_some() {
                        mag_session = None; // 立即释放 Magnification 隐藏窗与 DLL 句柄
                    }
                    if was_active {
                        was_active = false;
                        fallback_published = false;
                        mag_failed_at = None;
                        dirty.reset();
                        seq = seq.wrapping_add(1);
                        publish_frame(&app, LiquidGlassFrame::inactive(seq));
                    }
                    sleep_interruptible(&app_state.running, Duration::from_millis(400));
                    continue;
                }

                was_active = true;
                let Some((bar_hwnd, rect)) = platform::bar_hwnd_and_rect(&app) else {
                    sleep_interruptible(&app_state.running, Duration::from_millis(120));
                    continue;
                };
                let src_w = (rect.2 - rect.0).max(0) as u32;
                let src_h = (rect.3 - rect.1).max(0) as u32;
                let (dst_w, dst_h) = compute_downsample_size(src_w, src_h);
                if dst_w == 0 || dst_h == 0 {
                    sleep_interruptible(&app_state.running, Duration::from_millis(120));
                    continue;
                }

                // 优先尝试 Magnification API 零鬼影实时采图（失败后 30 秒退避再试，避免每帧重复初始化）。
                if mag_session.is_none()
                    && mag_failed_at.is_none_or(|t| t.elapsed() >= Duration::from_secs(30))
                {
                    mag_session = platform::MagnificationSession::try_create(bar_hwnd);
                    if mag_session.is_none() {
                        mag_failed_at = Some(Instant::now());
                    }
                }

                let mut captured: Option<(Vec<u8>, &'static str)> = None;
                // 仅当配置开启隐身且 capture_privacy 权威状态确认全窗均已受 WDA_EXCLUDEFROMCAPTURE 保护时才允许 gdi-stealth，
                // 避免在关闭隐身恢复 WDA_NONE 瞬间误入 GDI 直采产生自拍鬼影。
                let stealth_allowed = can_use_gdi_stealth(
                    ui.island_appearance.hide_from_capture,
                    crate::capture_privacy::is_all_protected(),
                );
                let primary_backend = decide_capture_backend(mag_session.is_some(), stealth_allowed);
                if primary_backend == "magnification" {
                    if let Some(session) = mag_session.as_mut() {
                        if let Some(rgba) = session.capture_behind(bar_hwnd, rect, dst_w, dst_h) {
                            captured = Some((rgba, "magnification"));
                        } else {
                            // 单次采图异常时重建并记入退避，走下方智能降级，绝不黑屏或鬼影。
                            mag_session = None;
                            mag_failed_at = Some(Instant::now());
                        }
                    }
                }

                let stealth_rechecked = can_use_gdi_stealth(
                    ui.island_appearance.hide_from_capture,
                    crate::capture_privacy::is_all_protected(),
                );
                if captured.is_none()
                    && decide_capture_backend(false, stealth_rechecked) == "gdi-stealth"
                {
                    if let Some(rgba) = platform::capture_gdi_stealth(rect, dst_w, dst_h) {
                        captured = Some((rgba, "gdi-stealth"));
                    }
                }

                if let Some((mut rgba, backend)) = captured {
                    fallback_published = false;
                    // 脏帧跳过：桌面背后画面无显著变化时直接跳过 3 趟模糊与 IPC 推送（静态桌面 0 流量）。
                    if dirty.should_publish(&rgba, dst_w, dst_h, 3) {
                        separable_box_blur_3pass(&mut rgba, dst_w as usize, dst_h as usize, 4);
                        let (luma, average_rgb) = compute_luma_and_average_rgb(&rgba);
                        let scrim_alpha = compute_adaptive_scrim_alpha(luma);
                        let rgba_base64 = STANDARD.encode(&rgba);
                        seq = seq.wrapping_add(1);
                        publish_frame(
                            &app,
                            LiquidGlassFrame {
                                mode: "live".into(),
                                backend: backend.into(),
                                width: dst_w,
                                height: dst_h,
                                luma,
                                scrim_alpha,
                                average_rgb,
                                rgba_base64,
                                seq,
                            },
                        );
                    }
                    // 上限 ~22fps（45ms），丝滑跟手且低功耗
                    sleep_interruptible(&app_state.running, Duration::from_millis(45));
                } else {
                    if !fallback_published {
                        fallback_published = true;
                        dirty.reset();
                        let (luma, avg_rgb) = platform::sample_wallpaper_fallback_tone();
                        seq = seq.wrapping_add(1);
                        publish_frame(&app, LiquidGlassFrame::fallback(avg_rgb, luma, seq));
                    }
                    sleep_interruptible(&app_state.running, Duration::from_millis(500));
                }
            }
        })
        .ok();
    if let (Some(join_handle), Some(glass_state)) = (handle, state_app.try_state::<LiquidGlassState>()) {
        if let Ok(mut slot) = glass_state.worker_handle.lock() {
            *slot = Some(join_handle);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn liquid_glass_activation_and_backend_decision_respect_privacy_and_zero_overhead() {
        // 非 liquid-glass 主题严格不激活
        assert!(!should_run_liquid_glass_capture("dark", true, false, false));
        assert!(!should_run_liquid_glass_capture("midnight", true, false, false));
        // liquid-glass 在隐藏/全屏/细线态下严格停止采集
        assert!(!should_run_liquid_glass_capture("liquid-glass", false, false, false));
        assert!(!should_run_liquid_glass_capture("liquid-glass", true, true, false));
        assert!(!should_run_liquid_glass_capture("liquid-glass", true, false, true));
        // 仅可见非细线液态玻璃激活
        assert!(should_run_liquid_glass_capture("liquid-glass", true, false, false));

        // 后端优先级：Magnification 优先；未开会议隐身或未确认全窗受保护时绝不落入 GDI 自拍产生鬼影
        assert!(can_use_gdi_stealth(true, true));
        assert!(!can_use_gdi_stealth(true, false));
        assert!(!can_use_gdi_stealth(false, true));
        assert!(!can_use_gdi_stealth(false, false));

        assert_eq!(decide_capture_backend(true, false), "magnification");
        assert_eq!(decide_capture_backend(true, true), "magnification");
        assert_eq!(decide_capture_backend(false, true), "gdi-stealth");
        assert_eq!(decide_capture_backend(false, false), "wallpaper-fallback");
    }
}
