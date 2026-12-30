//! 灵动岛主窗（`bar`）原生 Win32 文件拖放自愈管理器。
//!
//! 背景说明：
//! - Tauri / wry 仅在 WebView2 刚创建时执行一次 `EnumChildWindows` 注入 `IDropTarget`，
//!   而灵动岛 `bar` 初始为 `visible: false` 且尺寸极小，WebView2 在后续导航/显隐阶段会
//!   异步创建或重建 `Chrome_RenderWidgetHostHWND` 等子窗口，导致原有 `IDropTarget` 漏绑或被
//!   WebView2 `SetAllowExternalDrop(false)` 拦截吞掉。
//! - 本模块在主线程上对 `bar` 及其全部子窗口执行幂等、自愈式 `IDropTarget` 注入，
//!   并在拖入期间联动关闭光标避让与点击穿透、使用 80ms 防抖平滑跨越子 HWND 边界、
//!   同时在从文件中转站对外拖出期间拒绝自拖自放。

// === CORE_START ===

use serde::Serialize;

/// 后端发往灵动岛前端的统一文件拖放事件名。
pub const ISLAND_FILE_DROP_EVENT: &str = "island-file-drop";

/// 灵动岛文件拖放事件载荷。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BarFileDropPayload {
    /// 事件类型：`enter` / `drop` / `leave`
    pub kind: &'static str,
    /// 标准化后的本地文件/文件夹绝对路径列表
    pub paths: Vec<String>,
}

/// 标准化外部拖入路径：去首尾空白、去掉标准盘符前的 `\\?\` 前缀、统一反斜杠并按大小写不敏感去重。
pub fn normalize_drop_paths<I, S>(raw: I) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for item in raw {
        let trimmed = item.as_ref().trim();
        if trimmed.is_empty() {
            continue;
        }
        let cleaned = strip_windows_verbatim_prefix(trimmed).replace('/', "\\");
        if cleaned.is_empty() {
            continue;
        }
        let key = cleaned.to_lowercase();
        if seen.insert(key) {
            out.push(cleaned);
        }
    }
    out
}

/// 仅剥离常规盘符路径（如 `\\?\C:\foo`）的逐字前缀，保留 UNC/设备路径语义。
fn strip_windows_verbatim_prefix(path: &str) -> &str {
    if let Some(rest) = path.strip_prefix(r"\\?\") {
        let bytes = rest.as_bytes();
        if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\' {
            return rest;
        }
    }
    path
}

/// 判断当前外部拖入是否应当被接受（对外拖出中或无有效路径时拒绝）。
pub fn should_accept_external_drop(dragging_out: bool, paths: &[String]) -> bool {
    !dragging_out && !paths.is_empty()
}

/// 判断延迟离开校验是否仍有效：若 80ms 内子窗口切换已触发新的 `DragEnter`/`DragOver` 或已完成 `Drop`，则取消本次 `leave`。
pub fn should_emit_deferred_leave(leave_seq: u64, current_seq: u64, active: bool) -> bool {
    active && leave_seq == current_seq
}

/// 判断目标窗口句柄是否应挂载 OLE `IDropTarget`：
/// - 同进程窗口一律挂载；
/// - 跨进程子窗口（WebView2 `msedgewebview2.exe`）仅放行处于启用态的宿主/渲染窗口类，
///   严格跳过 `Intermediate D3D Window` 等禁用或无关外部子窗口，避免误挂或主线程阻塞。
pub fn should_attach_drop_target(
    window_pid: u32,
    current_pid: u32,
    class_name: &str,
    enabled: bool,
) -> bool {
    if window_pid == 0 || current_pid == 0 {
        return false;
    }
    if window_pid == current_pid {
        return true;
    }
    enabled && is_webview_drop_class(class_name)
}

/// 判断类名是否属于 WebView2 可承接文件拖放的宿主/渲染窗口。
pub fn is_webview_drop_class(class_name: &str) -> bool {
    matches!(
        class_name,
        "Chrome_RenderWidgetHostHWND" | "Chrome_WidgetWin_1" | "Chrome_WidgetWin_0"
    )
}

/// 判断类名是否属于 WebView2 真正承接鼠标事件的渲染子窗口（用于节流放行判断）。
pub fn is_webview_render_child_class(class_name: &str) -> bool {
    matches!(class_name, "Chrome_RenderWidgetHostHWND" | "Chrome_WidgetWin_1")
}

/// 若根窗口及至少一个 WebView2 渲染子窗口均已绑定存活且距上次扫描不足冷却间隔，则跳过重复枚举。
pub fn should_skip_recent_drop_scan(
    elapsed_ms: u64,
    min_interval_ms: u64,
    has_root_target: bool,
    has_live_webview_child: bool,
) -> bool {
    has_root_target && has_live_webview_child && elapsed_ms < min_interval_ms
}

// === CORE_END ===

#[cfg(windows)]
mod imp {
    use std::cell::{Cell, RefCell};
    use std::collections::HashMap;
    use std::ffi::{c_void, OsString};
    use std::os::windows::ffi::OsStringExt;
    use std::ptr;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::{Duration, Instant};

    use tauri::{AppHandle, Emitter, Manager};
    use windows::core::{w, BOOL, GUID, HRESULT, IUnknown, IUnknown_Vtbl, Interface, Ref};
    use windows::Win32::Foundation::{
        DRAGDROP_E_INVALIDHWND, E_NOINTERFACE, E_POINTER, HWND, LPARAM, POINTL, S_OK,
    };
    use windows::Win32::System::Com::{
        CoTaskMemFree, DVASPECT_CONTENT, FORMATETC, IDataObject, TYMED_HGLOBAL,
    };
    use windows::Win32::System::Ole::{
        OleInitialize, RegisterDragDrop, ReleaseStgMedium, RevokeDragDrop, CF_HDROP, DROPEFFECT,
        DROPEFFECT_COPY, DROPEFFECT_NONE, IDropTarget, IDropTarget_Vtbl,
    };
    use windows::Win32::System::SystemServices::MODIFIERKEYS_FLAGS;
    use windows::Win32::UI::Input::KeyboardAndMouse::IsWindowEnabled;
    use windows::Win32::UI::Shell::{
        DragQueryFileW, IShellItemArray, SHCreateShellItemArrayFromDataObject, HDROP,
        SIGDN_FILESYSPATH,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumChildWindows, GetClassNameW, GetPropW, GetWindowThreadProcessId, IsWindow,
    };

    use super::{
        is_webview_render_child_class, normalize_drop_paths, should_accept_external_drop,
        should_attach_drop_target, should_emit_deferred_leave, should_skip_recent_drop_scan,
        BarFileDropPayload, ISLAND_FILE_DROP_EVENT,
    };

    #[link(name = "user32")]
    unsafe extern "system" {
        fn RegisterClipboardFormatW(lpsz_format: *const u16) -> u32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalLock(hmem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(hmem: *mut c_void) -> i32;
        fn GlobalSize(hmem: *mut c_void) -> usize;
    }

    const DROP_SCAN_MIN_INTERVAL_MS: u64 = 250;
    const DRAGDROP_E_ALREADYREGISTERED_HR: HRESULT = HRESULT(0x8004_0101u32 as i32);

    struct RegisteredTarget {
        /// 持有 COM `IDropTarget` 所有权，确保窗口存活期间引用计数不归零。
        _target: IDropTarget,
        ole_prop: isize,
        is_webview_child: bool,
    }

    #[derive(Default)]
    struct BarDropRegistry {
        ole_initialized: bool,
        targets: HashMap<isize, RegisteredTarget>,
        session_seq: u64,
        active: bool,
        cached_paths: Vec<String>,
        last_scan_at: Option<Instant>,
    }

    thread_local! {
        static BAR_DROP_REGISTRY: RefCell<BarDropRegistry> = RefCell::new(BarDropRegistry::default());
    }

    fn emit_drop(app: &AppHandle, kind: &'static str, paths: Vec<String>) {
        let payload = BarFileDropPayload { kind, paths };
        let _ = app.emit_to(crate::windows::BAR, ISLAND_FILE_DROP_EVENT, &payload);
    }

    fn is_dragging_out(app: &AppHandle) -> bool {
        crate::file_shelf::is_dragging_out()
            || app
                .try_state::<crate::AppState>()
                .map(|state| state.windows.is_bar_shelf_dragging_out())
                .unwrap_or(false)
    }

    fn set_drag_active(app: &AppHandle, active: bool) {
        if let Some(state) = app.try_state::<crate::AppState>() {
            state.windows.set_bar_file_drag_active(active);
        }
    }

    /// 从 Windows OLE `IDataObject` 中提取本地文件路径，兼容标准 `CF_HDROP` 与长路径/快捷视图 `IShellItemArray`。
    unsafe fn extract_drop_paths(data_obj: Ref<'_, IDataObject>) -> Vec<String> {
        let Some(data) = data_obj.as_ref() else {
            return Vec::new();
        };
        let mut raw = Vec::new();
        let format = FORMATETC {
            cfFormat: CF_HDROP.0,
            ptd: ptr::null_mut(),
            dwAspect: DVASPECT_CONTENT.0,
            lindex: -1,
            tymed: TYMED_HGLOBAL.0 as u32,
        };
        if let Ok(mut medium) = data.GetData(&format) {
            let hdrop = HDROP(medium.u.hGlobal.0 as _);
            if !hdrop.0.is_null() {
                let count = DragQueryFileW(hdrop, 0xFFFF_FFFF, None);
                for index in 0..count {
                    let len = DragQueryFileW(hdrop, index, None) as usize;
                    if len == 0 {
                        continue;
                    }
                    let mut buf = vec![0u16; len + 1];
                    let written = DragQueryFileW(hdrop, index, Some(&mut buf)) as usize;
                    if written > 0 {
                        raw.push(OsString::from_wide(&buf[..written]).to_string_lossy().into_owned());
                    }
                }
            }
            ReleaseStgMedium(&mut medium);
        }

        if raw.is_empty() {
            if let Ok(items) = SHCreateShellItemArrayFromDataObject::<_, IShellItemArray>(data) {
                let count = items.GetCount().unwrap_or(0);
                for index in 0..count {
                    let Ok(item) = items.GetItemAt(index) else {
                        continue;
                    };
                    let Ok(name) = item.GetDisplayName(SIGDN_FILESYSPATH) else {
                        continue;
                    };
                    let text = OsString::from_wide(name.as_wide()).to_string_lossy().into_owned();
                    CoTaskMemFree(Some(name.0 as _));
                    if !text.is_empty() {
                        raw.push(text);
                    }
                }
            }
        }

        if raw.is_empty() {
            let wide_name: Vec<u16> = "FileNameW".encode_utf16().chain(std::iter::once(0)).collect();
            let cf_filename_w = RegisterClipboardFormatW(wide_name.as_ptr());
            if cf_filename_w != 0 && cf_filename_w <= u16::MAX as u32 {
                let fn_format = FORMATETC {
                    cfFormat: cf_filename_w as u16,
                    ptd: ptr::null_mut(),
                    dwAspect: DVASPECT_CONTENT.0,
                    lindex: -1,
                    tymed: TYMED_HGLOBAL.0 as u32,
                };
                if let Ok(mut medium) = data.GetData(&fn_format) {
                    let hmem = medium.u.hGlobal.0;
                    if !hmem.is_null() {
                        let byte_len = GlobalSize(hmem);
                        let ptr_raw = GlobalLock(hmem) as *const u16;
                        if !ptr_raw.is_null() && byte_len >= 2 {
                            let max_units = byte_len / 2;
                            let slice = std::slice::from_raw_parts(ptr_raw, max_units);
                            let end = slice.iter().position(|&ch| ch == 0).unwrap_or(slice.len());
                            if end > 0 {
                                let text = OsString::from_wide(&slice[..end]).to_string_lossy().into_owned();
                                if !text.is_empty() {
                                    raw.push(text);
                                }
                            }
                        }
                        if !ptr_raw.is_null() {
                            let _ = GlobalUnlock(hmem);
                        }
                    }
                    ReleaseStgMedium(&mut medium);
                }
            }
        }

        normalize_drop_paths(raw)
    }

    #[repr(C)]
    struct BarDropTargetCom {
        vtable: &'static IDropTarget_Vtbl,
        ref_count: AtomicU32,
        app: AppHandle,
        enter_valid: Cell<bool>,
        effect: Cell<DROPEFFECT>,
    }

    impl BarDropTargetCom {
        const VTABLE: IDropTarget_Vtbl = IDropTarget_Vtbl {
            base__: IUnknown_Vtbl {
                QueryInterface: Self::query_interface,
                AddRef: Self::add_ref,
                Release: Self::release,
            },
            DragEnter: Self::drag_enter,
            DragOver: Self::drag_over,
            DragLeave: Self::drag_leave,
            Drop: Self::drop_files,
        };

        /// 构造标准 COM `IDropTarget` 对象（初始引用计数为 1，交由返回的 `IDropTarget` 托管生命周期）。
        fn create(app: AppHandle) -> IDropTarget {
            let boxed = Box::new(Self {
                vtable: &Self::VTABLE,
                ref_count: AtomicU32::new(1),
                app,
                enter_valid: Cell::new(false),
                effect: Cell::new(DROPEFFECT_NONE),
            });
            let raw = Box::into_raw(boxed) as *mut c_void;
            unsafe { IDropTarget::from_raw(raw) }
        }

        unsafe extern "system" fn query_interface(
            this: *mut c_void,
            iid: *const GUID,
            interface: *mut *mut c_void,
        ) -> HRESULT {
            if interface.is_null() {
                return E_POINTER;
            }
            if iid.is_null() {
                *interface = ptr::null_mut();
                return E_NOINTERFACE;
            }
            let target_iid = *iid;
            if target_iid == IUnknown::IID || target_iid == IDropTarget::IID {
                let obj = &*(this as *const Self);
                obj.ref_count.fetch_add(1, Ordering::Relaxed);
                *interface = this;
                S_OK
            } else {
                *interface = ptr::null_mut();
                E_NOINTERFACE
            }
        }

        unsafe extern "system" fn add_ref(this: *mut c_void) -> u32 {
            let obj = &*(this as *const Self);
            obj.ref_count.fetch_add(1, Ordering::Relaxed) + 1
        }

        unsafe extern "system" fn release(this: *mut c_void) -> u32 {
            let obj = &*(this as *const Self);
            let prev = obj.ref_count.fetch_sub(1, Ordering::Release);
            if prev == 1 {
                std::sync::atomic::fence(Ordering::Acquire);
                drop(Box::from_raw(this as *mut Self));
            }
            prev.saturating_sub(1)
        }

        unsafe extern "system" fn drag_enter(
            this: *mut c_void,
            pdataobj: *mut c_void,
            _grfkeystate: MODIFIERKEYS_FLAGS,
            _pt: POINTL,
            pdweffect: *mut DROPEFFECT,
        ) -> HRESULT {
            let obj = &*(this as *const Self);
            obj.enter_valid.set(false);
            obj.effect.set(DROPEFFECT_NONE);

            let dragging_out = is_dragging_out(&obj.app);
            let data_ref: Ref<'_, IDataObject> = std::mem::transmute_copy(&pdataobj);
            let paths = extract_drop_paths(data_ref);
            if !should_accept_external_drop(dragging_out, &paths) {
                if !pdweffect.is_null() {
                    *pdweffect = DROPEFFECT_NONE;
                }
                return S_OK;
            }

            obj.enter_valid.set(true);
            obj.effect.set(DROPEFFECT_COPY);
            if !pdweffect.is_null() {
                *pdweffect = DROPEFFECT_COPY;
            }

            let should_emit_enter = BAR_DROP_REGISTRY.with(|cell| {
                let mut reg = cell.borrow_mut();
                reg.session_seq = reg.session_seq.wrapping_add(1).max(1);
                let was_active = reg.active;
                reg.active = true;
                reg.cached_paths = paths.clone();
                !was_active
            });

            set_drag_active(&obj.app, true);
            crate::cursor_dodge::force_reset(&obj.app);
            if let Some(bar) = obj.app.get_webview_window(crate::windows::BAR) {
                let _ = bar.set_ignore_cursor_events(false);
            }
            if should_emit_enter {
                crate::cursor_dodge::emit_drag_proximity_sync(&obj.app, true, "ole");
                emit_drop(&obj.app, "enter", paths);
            }
            S_OK
        }

        unsafe extern "system" fn drag_over(
            this: *mut c_void,
            _grfkeystate: MODIFIERKEYS_FLAGS,
            _pt: POINTL,
            pdweffect: *mut DROPEFFECT,
        ) -> HRESULT {
            let obj = &*(this as *const Self);
            if is_dragging_out(&obj.app) || !obj.enter_valid.get() {
                if !pdweffect.is_null() {
                    *pdweffect = DROPEFFECT_NONE;
                }
                return S_OK;
            }

            if !pdweffect.is_null() {
                *pdweffect = obj.effect.get();
            }

            BAR_DROP_REGISTRY.with(|cell| {
                let mut reg = cell.borrow_mut();
                reg.session_seq = reg.session_seq.wrapping_add(1).max(1);
                reg.active = true;
            });
            set_drag_active(&obj.app, true);
            S_OK
        }

        unsafe extern "system" fn drag_leave(this: *mut c_void) -> HRESULT {
            let obj = &*(this as *const Self);
            if !obj.enter_valid.replace(false) {
                return S_OK;
            }
            obj.effect.set(DROPEFFECT_NONE);

            let leave_seq = BAR_DROP_REGISTRY.with(|cell| cell.borrow().session_seq);
            let app = obj.app.clone();
            // 跨子窗口边界（如 Chrome_WidgetWin_0 -> Chrome_RenderWidgetHostHWND）会先触发旧窗口 DragLeave
            // 再立即触发新窗口 DragEnter；延迟 80ms 复核序号可彻底消除跨子窗闪烁与误收起。
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(80)).await;
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    let should_leave = BAR_DROP_REGISTRY.with(|cell| {
                        let mut reg = cell.borrow_mut();
                        if should_emit_deferred_leave(leave_seq, reg.session_seq, reg.active) {
                            reg.active = false;
                            reg.cached_paths.clear();
                            true
                        } else {
                            false
                        }
                    });
                    if should_leave {
                        set_drag_active(&handle, false);
                        crate::cursor_dodge::notify(&handle);
                        crate::cursor_dodge::emit_drag_proximity_sync(&handle, false, "ole");
                        emit_drop(&handle, "leave", Vec::new());
                    }
                });
            });
            S_OK
        }

        unsafe extern "system" fn drop_files(
            this: *mut c_void,
            pdataobj: *mut c_void,
            _grfkeystate: MODIFIERKEYS_FLAGS,
            _pt: POINTL,
            pdweffect: *mut DROPEFFECT,
        ) -> HRESULT {
            let obj = &*(this as *const Self);
            let was_valid = obj.enter_valid.replace(false);
            obj.effect.set(DROPEFFECT_NONE);
            if is_dragging_out(&obj.app) || !was_valid {
                if !pdweffect.is_null() {
                    *pdweffect = DROPEFFECT_NONE;
                }
                return S_OK;
            }

            let data_ref: Ref<'_, IDataObject> = std::mem::transmute_copy(&pdataobj);
            let mut paths = extract_drop_paths(data_ref);
            let fallback = BAR_DROP_REGISTRY.with(|cell| {
                let mut reg = cell.borrow_mut();
                reg.session_seq = reg.session_seq.wrapping_add(1).max(1);
                reg.active = false;
                std::mem::take(&mut reg.cached_paths)
            });
            if paths.is_empty() {
                paths = fallback;
            }

            set_drag_active(&obj.app, false);
            crate::cursor_dodge::notify(&obj.app);
            crate::cursor_dodge::emit_drag_proximity_sync(&obj.app, false, "ole");

            if !paths.is_empty() {
                if !pdweffect.is_null() {
                    *pdweffect = DROPEFFECT_COPY;
                }
                emit_drop(&obj.app, "drop", paths);
            } else {
                if !pdweffect.is_null() {
                    *pdweffect = DROPEFFECT_NONE;
                }
                emit_drop(&obj.app, "leave", Vec::new());
            }
            S_OK
        }
    }

    fn collect_hwnd_tree(root: HWND) -> Vec<HWND> {
        let mut hwnds = vec![root];
        unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let list = &mut *(lparam.0 as *mut Vec<HWND>);
            list.push(hwnd);
            BOOL(1)
        }
        let lparam = LPARAM((&mut hwnds as *mut Vec<HWND>) as *mut c_void as isize);
        unsafe {
            let _ = EnumChildWindows(Some(root), Some(enum_cb), lparam);
        }
        hwnds
    }

    fn hwnd_class_name(hwnd: HWND) -> String {
        let mut buf = [0u16; 128];
        let len = unsafe { GetClassNameW(hwnd, &mut buf) };
        if len <= 0 {
            String::new()
        } else {
            OsString::from_wide(&buf[..len as usize]).to_string_lossy().into_owned()
        }
    }

    fn inspect_drop_target_hwnd(hwnd: HWND) -> (bool, bool) {
        let mut pid: u32 = 0;
        let _ = unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        let class_name = hwnd_class_name(hwnd);
        let enabled = unsafe { IsWindowEnabled(hwnd) }.as_bool();
        let attach = should_attach_drop_target(pid, std::process::id(), &class_name, enabled);
        let is_webview_child = is_webview_render_child_class(&class_name);
        (attach, is_webview_child)
    }

    /// 在主线程对 `bar`、同进程子窗口及启用态 WebView2 渲染子窗口幂等注入 `IDropTarget`。
    pub fn ensure_on_main_thread(app: &AppHandle) {
        let Some(bar) = app.get_webview_window(crate::windows::BAR) else {
            return;
        };
        let Ok(native) = bar.hwnd() else {
            return;
        };
        let root = HWND(native.0);
        if !unsafe { IsWindow(Some(root)) }.as_bool() {
            return;
        }
        let root_key = root.0 as isize;

        let should_skip = BAR_DROP_REGISTRY.with(|cell| {
            let mut reg = cell.borrow_mut();
            reg.targets
                .retain(|&raw, _| unsafe { IsWindow(Some(HWND(raw as _))) }.as_bool());
            let Some(last) = reg.last_scan_at else {
                return false;
            };
            let elapsed_ms = last.elapsed().as_millis() as u64;
            let root_prop = unsafe { GetPropW(root, w!("OleDropTargetInterface")) }.0 as isize;
            let has_root_target = matches!(
                reg.targets.get(&root_key),
                Some(existing) if existing.ole_prop != 0 && root_prop == existing.ole_prop
            );
            let has_live_webview_child = reg.targets.iter().any(|(&raw, existing)| {
                if !existing.is_webview_child || existing.ole_prop == 0 {
                    return false;
                }
                let child_prop =
                    unsafe { GetPropW(HWND(raw as _), w!("OleDropTargetInterface")) }.0 as isize;
                child_prop == existing.ole_prop
            });
            should_skip_recent_drop_scan(
                elapsed_ms,
                DROP_SCAN_MIN_INTERVAL_MS,
                has_root_target,
                has_live_webview_child,
            )
        });
        if should_skip {
            return;
        }

        let hwnds = collect_hwnd_tree(root);

        BAR_DROP_REGISTRY.with(|cell| {
            let mut reg = cell.borrow_mut();
            if !reg.ole_initialized {
                // 主线程首次注入时兜底确保 OLE STA 已初始化，仅执行一次避免重复叠加引用计数。
                let _ = unsafe { OleInitialize(None) };
                reg.ole_initialized = true;
            }

            for hwnd in hwnds {
                let (should_attach, is_webview_child) = inspect_drop_target_hwnd(hwnd);
                if !should_attach {
                    continue;
                }
                let key = hwnd.0 as isize;
                let current_prop = unsafe { GetPropW(hwnd, w!("OleDropTargetInterface")) }.0 as isize;
                if let Some(existing) = reg.targets.get(&key) {
                    if existing.ole_prop != 0 && current_prop == existing.ole_prop {
                        continue;
                    }
                }
                // 仅在窗口确已注册第三方拖放目标时才先撤销，避免对空槽反复调用跨进程 RevokeDragDrop。
                if current_prop != 0 {
                    let revoke = unsafe { RevokeDragDrop(hwnd) };
                    if revoke == Err(DRAGDROP_E_INVALIDHWND.into()) {
                        continue;
                    }
                }
                let target: IDropTarget = BarDropTargetCom::create(app.clone());
                let mut reg_res = unsafe { RegisterDragDrop(hwnd, &target) };
                if let Err(ref err) = reg_res {
                    if err.code() == DRAGDROP_E_ALREADYREGISTERED_HR {
                        let _ = unsafe { RevokeDragDrop(hwnd) };
                        reg_res = unsafe { RegisterDragDrop(hwnd, &target) };
                    }
                }
                if reg_res.is_ok() {
                    let ole_prop = unsafe { GetPropW(hwnd, w!("OleDropTargetInterface")) }.0 as isize;
                    reg.targets.insert(
                        key,
                        RegisteredTarget {
                            _target: target,
                            ole_prop,
                            is_webview_child,
                        },
                    );
                }
            }
            reg.last_scan_at = Some(Instant::now());
        });
    }

    pub fn cleanup_on_main_thread() {
        BAR_DROP_REGISTRY.with(|cell| {
            let mut reg = cell.borrow_mut();
            for (raw, _) in reg.targets.drain() {
                let hwnd = HWND(raw as _);
                if unsafe { IsWindow(Some(hwnd)) }.as_bool() {
                    let _ = unsafe { RevokeDragDrop(hwnd) };
                }
            }
            reg.active = false;
            reg.cached_paths.clear();
            reg.last_scan_at = None;
        });
    }
}

/// 异步派发到主线程确保 `bar` 及其全部 WebView2 子窗口已绑定文件拖放目标。
pub fn ensure_bar_drop_targets(app: &tauri::AppHandle) {
    #[cfg(windows)]
    {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            imp::ensure_on_main_thread(&handle);
        });
    }
    #[cfg(not(windows))]
    {
        let _ = app;
    }
}

/// 清理当前主线程登记的全部拖放目标。
#[cfg(windows)]
pub fn cleanup_bar_drop_targets() {
    imp::cleanup_on_main_thread();
}

/// 前端就绪或切入文件中转站时触发的自愈式拖放目标校准命令。
#[tauri::command]
pub fn ensure_bar_drop_target(app: tauri::AppHandle) {
    ensure_bar_drop_targets(&app);
}

// === TESTS ===

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_drop_paths_strips_verbatim_normalizes_slashes_and_dedups() {
        let input = vec![
            r"  \\?\C:\Users\demo\report.pdf  ",
            r"c:/Users/demo/report.pdf",
            "",
            "   ",
            r"\\?\UNC\server\share\doc.txt",
            r"D:/work/folder/",
        ];
        assert_eq!(
            normalize_drop_paths(input),
            vec![
                r"C:\Users\demo\report.pdf",
                r"\\?\UNC\server\share\doc.txt",
                r"D:\work\folder\",
            ]
        );
    }

    #[test]
    fn external_drop_rejects_self_drag_out_and_empty_paths() {
        let files = vec![r"C:\a.txt".to_string()];
        assert!(should_accept_external_drop(false, &files));
        assert!(!should_accept_external_drop(true, &files));
        assert!(!should_accept_external_drop(false, &[]));
    }

    #[test]
    fn deferred_leave_only_fires_when_session_seq_is_unchanged_and_active() {
        assert!(should_emit_deferred_leave(5, 5, true));
        assert!(!should_emit_deferred_leave(5, 6, true));
        assert!(!should_emit_deferred_leave(5, 5, false));
    }

    #[test]
    fn drop_target_policy_allows_same_pid_and_enabled_webview_classes_only() {
        assert!(should_attach_drop_target(4242, 4242, "Tauri Window", false));
        assert!(should_attach_drop_target(4242, 4242, "WRY_WEBVIEW", true));
        assert!(should_attach_drop_target(9999, 4242, "Chrome_RenderWidgetHostHWND", true));
        assert!(should_attach_drop_target(9999, 4242, "Chrome_WidgetWin_1", true));
        assert!(should_attach_drop_target(9999, 4242, "Chrome_WidgetWin_0", true));
        assert!(!should_attach_drop_target(9999, 4242, "Chrome_RenderWidgetHostHWND", false));
        assert!(!should_attach_drop_target(9999, 4242, "Intermediate D3D Window", false));
        assert!(!should_attach_drop_target(9999, 4242, "Intermediate D3D Window", true));
        assert!(!should_attach_drop_target(9999, 4242, "ExplorerWindow", true));
        assert!(!should_attach_drop_target(0, 4242, "Chrome_RenderWidgetHostHWND", true));
        assert!(!should_attach_drop_target(0, 0, "Tauri Window", true));
    }

    #[test]
    fn drop_scan_throttle_requires_root_and_live_webview_child() {
        assert!(should_skip_recent_drop_scan(100, 250, true, true));
        assert!(!should_skip_recent_drop_scan(100, 250, true, false));
        assert!(!should_skip_recent_drop_scan(100, 250, false, true));
        assert!(!should_skip_recent_drop_scan(250, 250, true, true));
        assert!(!should_skip_recent_drop_scan(50, 250, false, false));
    }
}
