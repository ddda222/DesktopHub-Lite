//! 输入法（中/英文）状态读取与原地切换。
//!
//! 采用 `ImmGetDefaultIMEWnd` + `WM_IME_CONTROL`（`IMC_GETCONVERSIONMODE` /
//! `IMC_SETCONVERSIONMODE`）通道：不抢占前台焦点、不发送按键，
//! 对 Win11 微信输入法、微软拼音等 TSF 输入法均有效（实测微信输入法可读写）。
//! 无法取得 IMM 上下文时退回 `GetKeyboardLayout` 的主语言 ID 判定。

use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};

pub const IME_EVENT: &str = "ime-changed";

/// `WM_IME_CONTROL` 及其子命令（winuser.h / imm.h）。
const WM_IME_CONTROL: u32 = 0x0283;
const IMC_GETCONVERSIONMODE: usize = 0x0001;
const IMC_SETCONVERSIONMODE: usize = 0x0002;
/// `IME_CMODE_NATIVE`：低位两个模式位非零即处于中文（本地语言）输入态。
const IME_CMODE_MASK: u32 = 0x0003;
const IME_CMODE_NATIVE: u32 = 0x0001;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImeStatus {
    /// 当前是否中文输入态（假名为英文态）。
    pub zh: bool,
    /// "zh" | "en"
    pub language: String,
}

impl Default for ImeStatus {
    fn default() -> Self {
        Self { zh: true, language: "zh".into() }
    }
}

impl ImeStatus {
    pub fn from_zh(zh: bool) -> Self {
        Self { zh, language: if zh { "zh" } else { "en" }.into() }
    }
}

/// 由输入法转换模式判断中/英文态。
pub fn is_zh_conversion_mode(mode: u32) -> bool {
    (mode & IME_CMODE_MASK) != 0
}

/// 计算切换到目标语言态后的转换模式：只改低位两个模式位，保留全角/标点等其余位。
pub fn conversion_mode_for(mode: u32, zh: bool) -> u32 {
    (mode & !IME_CMODE_MASK) | if zh { IME_CMODE_NATIVE } else { 0 }
}

/// 中文语言 ID 列表（大陆/台湾/香港/新加坡/澳门）。
pub fn is_chinese_lang_id(lang: u16) -> bool {
    matches!(lang, 0x0804 | 0x0404 | 0x0c04 | 0x1004 | 0x1404)
}

#[derive(Default)]
pub struct ImeState {
    /// 最近一个非本进程的前台窗口及其线程 ID（用户点击灵动岛后前台会切到本程序，需要记住它）。
    last_external: Mutex<Option<(isize, u32)>>,
    last_status: Mutex<ImeStatus>,
}

impl ImeState {
    fn remember_external(&self, hwnd: isize, tid: u32) {
        *self.last_external.lock().unwrap_or_else(|e| e.into_inner()) = Some((hwnd, tid));
    }

    /// 取缓存的外部窗口；每次使用前先校验 `IsWindow`，失效立即清除。
    fn external_target(&self) -> Option<(isize, u32)> {
        let mut guard = self.last_external.lock().unwrap_or_else(|e| e.into_inner());
        match *guard {
            Some((hwnd, tid)) if window_is_valid(hwnd) => Some((hwnd, tid)),
            Some(_) => {
                *guard = None;
                None
            }
            None => None,
        }
    }

    fn status(&self) -> ImeStatus {
        self.last_status.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn store_status(&self, status: ImeStatus) -> bool {
        let mut guard = self.last_status.lock().unwrap_or_else(|e| e.into_inner());
        if *guard == status {
            return false;
        }
        *guard = status;
        true
    }
}

#[cfg(windows)]
mod platform {
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::Input::Ime::{
        ImmGetContext, ImmGetConversionStatus, ImmGetDefaultIMEWnd, ImmReleaseContext,
        ImmSetConversionStatus, HIMC, IME_CONVERSION_MODE, IME_SENTENCE_MODE,
    };
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyboardLayout, HKL};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId, IsWindow, SendMessageTimeoutW, SMTO_ABORTIFHUNG,
    };

    pub const WM_IME_CONTROL: u32 = super::WM_IME_CONTROL;
    pub const IMC_GETCONVERSIONMODE: usize = super::IMC_GETCONVERSIONMODE;
    pub const IMC_SETCONVERSIONMODE: usize = super::IMC_SETCONVERSIONMODE;

    pub fn is_window(hwnd: isize) -> bool {
        unsafe { IsWindow(Some(HWND(hwnd as *mut core::ffi::c_void))).as_bool() }
    }

    pub fn foreground_window() -> Option<(isize, u32, u32)> {
        // 返回 (hwnd, pid, tid)
        unsafe {
            let fg = GetForegroundWindow();
            if fg.0.is_null() {
                return None;
            }
            let mut pid = 0u32;
            let tid = GetWindowThreadProcessId(fg, Some(&mut pid));
            Some((fg.0 as isize, pid, tid))
        }
    }

    /// 通过默认 IME 窗口读取转换模式；IMM 上下文存在时作兜底。
    pub fn read_conversion_mode(hwnd: isize) -> Option<u32> {
        let hwnd = HWND(hwnd as *mut core::ffi::c_void);
        unsafe {
            let ime = ImmGetDefaultIMEWnd(hwnd);
            if !ime.0.is_null() {
                let mut out: usize = 0;
                let ok: LRESULT = SendMessageTimeoutW(
                    ime,
                    WM_IME_CONTROL,
                    WPARAM(IMC_GETCONVERSIONMODE),
                    LPARAM(0),
                    SMTO_ABORTIFHUNG,
                    160,
                    Some(&mut out as *mut usize),
                );
                if ok.0 != 0 {
                    return Some(out as u32);
                }
            }
            let himc = ImmGetContext(hwnd);
            if !himc.0.is_null() {
                let mut conv = IME_CONVERSION_MODE(0);
                let mut sent = IME_SENTENCE_MODE(0);
                let ok = ImmGetConversionStatus(himc, Some(&mut conv as *mut _), Some(&mut sent as *mut _)).as_bool();
                let _ = ImmReleaseContext(hwnd, himc);
                if ok {
                    return Some(conv.0);
                }
            }
            None
        }
    }

    /// 原地设置转换模式：先 `WM_IME_CONTROL`，读回校验；不一致再试 IMM 上下文。
    pub fn write_conversion_mode(hwnd: isize, mode: u32) -> bool {
        let hwnd = HWND(hwnd as *mut core::ffi::c_void);
        unsafe {
            let ime = ImmGetDefaultIMEWnd(hwnd);
            if !ime.0.is_null() {
                let mut out: usize = 0;
                let ok: LRESULT = SendMessageTimeoutW(
                    ime,
                    WM_IME_CONTROL,
                    WPARAM(IMC_SETCONVERSIONMODE),
                    LPARAM(mode as isize),
                    SMTO_ABORTIFHUNG,
                    220,
                    Some(&mut out as *mut usize),
                );
                if ok.0 != 0 {
                    if let Some(readback) = read_conversion_mode(hwnd.0 as isize) {
                        if super::is_zh_conversion_mode(readback) == super::is_zh_conversion_mode(mode) {
                            return true;
                        }
                    }
                }
            }
            let himc: HIMC = ImmGetContext(hwnd);
            if !himc.0.is_null() {
                let ok = ImmSetConversionStatus(himc, IME_CONVERSION_MODE(mode), IME_SENTENCE_MODE(0)).as_bool();
                let _ = ImmReleaseContext(hwnd, himc);
                if ok {
                    return true;
                }
            }
            false
        }
    }

    /// 由 `GetKeyboardLayout` 主语言 ID 判断中文态（模式不可读时的兜底）。
    pub fn layout_is_chinese(tid: u32) -> bool {
        unsafe {
            let hkl: HKL = GetKeyboardLayout(tid);
            let lang = (hkl.0 as usize & 0xFFFF) as u16;
            super::is_chinese_lang_id(lang)
        }
    }
}

fn window_is_valid(hwnd: isize) -> bool {
    #[cfg(windows)]
    {
        platform::is_window(hwnd)
    }
    #[cfg(not(windows))]
    {
        let _ = hwnd;
        false
    }
}

/// 读取指定外部窗口的输入法状态；不可读时返回 None。
fn probe_hwnd(hwnd: isize, tid: u32) -> Option<ImeStatus> {
    #[cfg(windows)]
    {
        if let Some(mode) = platform::read_conversion_mode(hwnd) {
            return Some(ImeStatus::from_zh(is_zh_conversion_mode(mode)));
        }
        if tid != 0 {
            return Some(ImeStatus::from_zh(platform::layout_is_chinese(tid)));
        }
        None
    }
    #[cfg(not(windows))]
    {
        let _ = (hwnd, tid);
        None
    }
}

/// 读取当前输入法状态（优先实时读取，其次最近缓存）。
fn current_status(state: &ImeState) -> ImeStatus {
    #[cfg(windows)]
    {
        if let Some((hwnd, pid, tid)) = platform::foreground_window() {
            if pid != std::process::id() {
                if let Some(status) = probe_hwnd(hwnd, tid) {
                    return status;
                }
            }
        }
        if let Some((hwnd, tid)) = state.external_target() {
            if let Some(status) = probe_hwnd(hwnd, tid) {
                return status;
            }
        }
    }
    state.status()
}

/// 后台轮询：每 150ms 读取前台窗口输入法状态，变化时广播 `ime-changed`。
pub fn start_watcher(app: tauri::AppHandle) {
    std::thread::Builder::new()
        .name("ime-watch".into())
        .spawn(move || {
            use tauri::{Emitter, Manager};
            loop {
                // 退出即停；系统舱关闭时休眠不轮询。
                let active = match app.try_state::<crate::AppState>() {
                    Some(app_state) => {
                        if !app_state.running.load(std::sync::atomic::Ordering::Relaxed) {
                            break;
                        }
                        app_state.ui.snapshot().show_system_bay
                    }
                    None => true,
                };
                if !active {
                    std::thread::sleep(Duration::from_millis(150));
                    continue;
                }
                let state = app.state::<ImeState>();
                let mut next: Option<ImeStatus> = None;
                #[cfg(windows)]
                {
                    if let Some((hwnd, pid, tid)) = platform::foreground_window() {
                        if pid != std::process::id() {
                            state.remember_external(hwnd, tid);
                            next = probe_hwnd(hwnd, tid);
                        } else if let Some((prev, prev_tid)) = state.external_target() {
                            // 前台是本程序（用户点了灵动岛）：复用有效缓存窗口与线程 ID 做兜底判定。
                            next = probe_hwnd(prev, prev_tid);
                        }
                    } else if let Some((prev, prev_tid)) = state.external_target() {
                        next = probe_hwnd(prev, prev_tid);
                    }
                }
                if let Some(status) = next {
                    if state.store_status(status.clone()) {
                        let _ = app.emit(IME_EVENT, &status);
                    }
                }
                std::thread::sleep(Duration::from_millis(150));
            }
        })
        .ok();
}

#[tauri::command(async)]
pub fn get_ime_status(state: tauri::State<'_, ImeState>) -> ImeStatus {
    current_status(&state)
}

/// 原地切换到指定语言态（"zh" / "en"）。
fn apply_mode(state: &ImeState, zh: bool) -> Result<ImeStatus, String> {
    #[cfg(windows)]
    {
        // 优先针对当前真正的前台外部窗口；前台是本进程时退回最近记住的外部窗口。
        let mut target: Option<(isize, u32)> = None;
        if let Some((hwnd, pid, tid)) = platform::foreground_window() {
            if pid != std::process::id() {
                state.remember_external(hwnd, tid);
                target = Some((hwnd, tid));
            }
        }
        let (hwnd, tid) = match target {
            Some(found) => found,
            None => state.external_target().ok_or_else(|| "未找到可切换输入法的前台窗口".to_string())?,
        };
        let Some(mode) = platform::read_conversion_mode(hwnd) else {
            return Err("当前窗口不支持输入法状态切换".into());
        };
        let new_mode = conversion_mode_for(mode, zh);
        if !platform::write_conversion_mode(hwnd, new_mode) {
            return Err("输入法状态切换失败".into());
        }
        // 读回确认；个别输入法读回有延迟，以写入目标为准并刷新缓存。
        let status = platform::read_conversion_mode(hwnd)
            .map(|m| ImeStatus::from_zh(is_zh_conversion_mode(m)))
            .filter(|s| s.zh == zh)
            .unwrap_or_else(|| ImeStatus::from_zh(zh));
        let _ = tid;
        state.store_status(status.clone());
        Ok(status)
    }
    #[cfg(not(windows))]
    {
        let _ = (state, zh);
        Err("仅支持 Windows".into())
    }
}

#[tauri::command(async)]
pub fn set_ime_mode(
    app: tauri::AppHandle,
    state: tauri::State<'_, ImeState>,
    language: String,
) -> Result<ImeStatus, String> {
    use tauri::Emitter;
    let zh = match language.as_str() {
        "zh" => true,
        "en" => false,
        _ => return Err("language 仅支持 zh / en".into()),
    };
    let status = apply_mode(&state, zh)?;
    let _ = app.emit(IME_EVENT, &status);
    Ok(status)
}

#[tauri::command(async)]
pub fn toggle_ime(
    app: tauri::AppHandle,
    state: tauri::State<'_, ImeState>,
) -> Result<ImeStatus, String> {
    use tauri::Emitter;
    let current = current_status(&state);
    let status = apply_mode(&state, !current.zh)?;
    let _ = app.emit(IME_EVENT, &status);
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conversion_mode_zh_detection() {
        assert!(is_zh_conversion_mode(0x0001));
        assert!(is_zh_conversion_mode(0x0009)); // native + fullshape
        assert!(is_zh_conversion_mode(0x0002)); // native(2) 位
        assert!(!is_zh_conversion_mode(0x0000));
        assert!(!is_zh_conversion_mode(0x0008)); // 仅 fullshape，无 native
    }

    #[test]
    fn conversion_mode_switching_preserves_other_bits() {
        assert_eq!(conversion_mode_for(0x0001, false), 0x0000);
        assert_eq!(conversion_mode_for(0x0009, false), 0x0008);
        assert_eq!(conversion_mode_for(0x0008, true), 0x0009);
        assert_eq!(conversion_mode_for(0x0000, true), 0x0001);
    }

    #[test]
    fn chinese_lang_ids() {
        assert!(is_chinese_lang_id(0x0804));
        assert!(is_chinese_lang_id(0x0404));
        assert!(!is_chinese_lang_id(0x0409));
    }

    #[test]
    fn status_serializes_camel_case() {
        let json = serde_json::to_string(&ImeStatus::from_zh(false)).unwrap();
        assert_eq!(json, r#"{"zh":false,"language":"en"}"#);
    }
}
