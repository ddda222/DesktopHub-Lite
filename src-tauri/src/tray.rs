//! 系统托盘读取与触发。
//!
//! - 可见托盘项：对 `Shell_TrayWnd` 做 UIA 遍历，筛选
//!   `ControlType=Button`、`ClassName=SystemTray.NormalButton`、`AutomationId=NotifyItemIcon`；
//! - 隐藏溢出区：通过 UIA Invoke 折叠箭头（“显示隐藏的图标”）展开
//!   `TopLevelWindowForOverflowXamlIsland` 弹窗读取后立即再点一次收起，结果缓存 20 秒；
//!   任务栏开启「自动隐藏」时打开溢出区会让任务栏闪现，此时不主动展开、只返回已有缓存；
//! - 图标：优先按托盘项名称匹配运行中进程/顶层窗口对应的 `.exe`，经 Shell 抽取透明
//!   原生图标（48px PNG data URL，内存缓存），在任务栏自动隐藏或窗口被遮挡时依然干净；
//!   匹配不到时回退为抓取按钮中心 75% 正方形屏幕区域（旧方案），仍失败返回空串由前端首字兜底；
//! - 触发：UIA `InvokePattern.Invoke`（等价左键单击），失败时按名称匹配窗口激活兜底。
//!   系统快捷项：网络/音量走任务栏按钮 UIA 触发，蓝牙打开系统蓝牙设置页。

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// 隐藏溢出区结果缓存时长。
const HIDDEN_CACHE_TTL: Duration = Duration::from_secs(20);
/// 图标内存缓存条目上限，防止长期运行无限增长。
pub const ICON_CACHE_LIMIT: usize = 128;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrayItem {
    /// 稳定标识：`tray:v:<hash>:<idx>`（可见）/ `tray:h:<hash>:<idx>`（溢出区）/ `sys:*`（系统快捷项）
    pub id: String,
    /// 展示名（tooltip 首个非空行，已清洗）
    pub name: String,
    /// PNG data URL；抓取失败为空串
    pub icon: String,
    /// "app" | "system"
    pub kind: String,
    /// 是否来自隐藏溢出区
    pub hidden: bool,
    /// 完整 tooltip（已折叠空白）
    pub tooltip: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TrayList {
    pub items: Vec<TrayItem>,
    /// 是否来自缓存（溢出区结果）
    pub cached: bool,
    /// 任务栏当前是否开启「自动隐藏」（开启时不主动展开溢出区）
    pub auto_hide_taskbar: bool,
}

struct HiddenCache {
    items: Vec<TrayItem>,
    at: Instant,
}

/// 托盘运行态：图标内存缓存 + 溢出区列表缓存。
#[derive(Default)]
pub struct TrayState {
    icons: Mutex<HashMap<String, String>>,
    hidden: Mutex<Option<HiddenCache>>,
}

impl TrayState {
    fn icon_for(&self, key: &str, capture: impl FnOnce() -> Option<String>) -> String {
        if let Some(icon) = self.icons.lock().unwrap_or_else(|e| e.into_inner()).get(key) {
            if !icon.is_empty() {
                return icon.clone();
            }
        }
        match capture() {
            Some(icon) if !icon.is_empty() => {
                let mut icons = self.icons.lock().unwrap_or_else(|e| e.into_inner());
                if !icons.contains_key(key) && icons.len() >= ICON_CACHE_LIMIT {
                    if let Some(victim) = icons.keys().next().cloned() {
                        icons.remove(&victim);
                    }
                }
                icons.insert(key.to_string(), icon.clone());
                icon
            }
            _ => String::new(),
        }
    }

    fn cached_hidden(&self, allow_expired: bool) -> Option<Vec<TrayItem>> {
        let guard = self.hidden.lock().unwrap_or_else(|e| e.into_inner());
        match guard.as_ref() {
            Some(cache) if allow_expired || cache.at.elapsed() < HIDDEN_CACHE_TTL => {
                Some(cache.items.clone())
            }
            _ => None,
        }
    }

    fn store_hidden(&self, items: Vec<TrayItem>) {
        *self.hidden.lock().unwrap_or_else(|e| e.into_inner()) = Some(HiddenCache {
            items,
            at: Instant::now(),
        });
    }

    fn invalidate_hidden(&self) {
        *self.hidden.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

// ───────────────────────────── 纯函数（可单测） ─────────────────────────────

/// FNV-1a 64 位十六进制摘要，用于从托盘项名称生成稳定 id 段。
pub fn fnv1a(text: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// 把 UIA 读到的原始 tooltip 拆成（展示名, 完整 tooltip）：
/// 展示名取首个非空行，完整 tooltip 折叠全部空白。
pub fn split_tray_name(raw: &str) -> (String, String) {
    let tooltip = crate::notifications::clean_notification_text(raw);
    let name = raw
        .split(['\n', '\r'])
        .map(crate::notifications::clean_notification_text)
        .find(|line| !line.is_empty())
        .unwrap_or_default();
    (name, tooltip)
}

/// 由（是否隐藏, 清洗后的展示名, 序号）生成托盘项 id。
pub fn tray_item_id(hidden: bool, name: &str, index: usize) -> String {
    format!("tray:{}:{}:{}", if hidden { "h" } else { "v" }, fnv1a(name), index)
}

/// 稳定应用键（不含可见/隐藏与序号）：同名应用在可见区、溢出区或序号漂移后仍命中同一缓存项。
pub fn tray_icon_cache_key(name: &str, tooltip: &str) -> String {
    let base = normalize_exe_key(name);
    let stable = if base.is_empty() {
        normalize_exe_key(tooltip.lines().next().unwrap_or(""))
    } else {
        base
    };
    if stable.is_empty() {
        "app:unnamed".to_string()
    } else {
        format!("app:{}", fnv1a(&stable))
    }
}

/// 解析托盘项 id → (可见性 v/h, 名称摘要, 序号)；系统项返回 None。
pub fn parse_tray_id(id: &str) -> Option<(char, String, usize)> {
    let rest = id.strip_prefix("tray:")?;
    let mut parts = rest.splitn(3, ':');
    let kind = parts.next()?.chars().next()?;
    if kind != 'v' && kind != 'h' {
        return None;
    }
    let hash = parts.next()?.to_string();
    let index = parts.next()?.parse::<usize>().ok()?;
    Some((kind, hash, index))
}

/// `HKCU\...\Explorer\StuckRects3\Settings` 二进制第 9 字节（下标 8）bit0 表示任务栏自动隐藏。
pub fn auto_hide_from_settings(settings: &[u8]) -> bool {
    settings.get(8).map(|byte| byte & 0x01 != 0).unwrap_or(false)
}

/// 系统快捷入口（网络 / 音量 / 蓝牙），由前端自绘图标。
pub fn system_items() -> Vec<TrayItem> {
    vec![
        TrayItem {
            id: "sys:network".into(),
            name: "网络".into(),
            icon: String::new(),
            kind: "system".into(),
            hidden: false,
            tooltip: "网络".into(),
        },
        TrayItem {
            id: "sys:volume".into(),
            name: "音量".into(),
            icon: String::new(),
            kind: "system".into(),
            hidden: false,
            tooltip: "音量".into(),
        },
        TrayItem {
            id: "sys:bluetooth".into(),
            name: "蓝牙".into(),
            icon: String::new(),
            kind: "system".into(),
            hidden: false,
            tooltip: "蓝牙".into(),
        },
    ]
}

/// 归一化进程名/托盘名：转小写并去掉空白与标点，仅保留字母/数字/汉字。
pub fn normalize_exe_key(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

/// 常见中文托盘名 → 进程名别名表（进程名均为归一化小写）。
const TRAY_EXE_ALIASES: &[(&str, &[&str])] = &[
    ("微信", &["weixin", "wechat"]),
    ("wechat", &["weixin", "wechat"]),
    ("企业微信", &["wxwork"]),
    ("钉钉", &["dingtalk"]),
    ("qq", &["qq"]),
    ("迅雷", &["thunder"]),
    ("网易云音乐", &["cloudmusic"]),
    ("qq音乐", &["qqmusic"]),
    ("百度网盘", &["baidunetdisk"]),
    ("夸克", &["quark"]),
    ("clash verge", &["clashverge"]),
    ("clash", &["clash", "clashverge", "vergemihomo", "mihomo"]),
    ("steam", &["steam"]),
    ("onedrive", &["onedrive"]),
    ("docker", &["docker desktop", "dockerd"]),
    ("telegram", &["telegram"]),
    ("discord", &["discord"]),
    ("spotify", &["spotify"]),
    ("bluetooth", &["bluetooth"]),
    ("蓝牙", &["bluetooth"]),
    ("nvidia", &["nvcontainer", "nvidia share", "nvsphelper64"]),
    ("translucenttb", &["translucenttb"]),
    ("everything", &["everything"]),
    ("snipaste", &["snipaste"]),
    ("tim", &["tim"]),
    ("feishu", &["feishu", "lark"]),
    ("飞书", &["feishu", "lark"]),
    ("lark", &["feishu", "lark"]),
];

/// 强匹配：托盘名归一化后与 `.exe` 词干完全相同，或命中别名表中的进程名。
pub fn exe_strong_match(tray_name: &str, exe_stem: &str) -> bool {
    let name = normalize_exe_key(tray_name);
    let stem = normalize_exe_key(exe_stem);
    if name.is_empty() || stem.is_empty() {
        return false;
    }
    if name == stem {
        return true;
    }
    for (alias, stems) in TRAY_EXE_ALIASES {
        if normalize_exe_key(alias) == name {
            if stems.iter().any(|s| normalize_exe_key(s) == stem) {
                return true;
            }
        }
    }
    false
}

/// 综合匹配：强匹配命中，或可见窗口标题包含托盘名（名称至少 2 个字符，避免单字误配）。
pub fn exe_name_matches(tray_name: &str, exe_stem: &str, window_title: &str) -> bool {
    if exe_strong_match(tray_name, exe_stem) {
        return true;
    }
    let name = normalize_exe_key(tray_name);
    let title = normalize_exe_key(window_title);
    if name.chars().count() < 2 || title.is_empty() {
        return false;
    }
    if title.contains(&name) {
        return true;
    }
    for (alias, stems) in TRAY_EXE_ALIASES {
        let key = normalize_exe_key(alias);
        if key == name {
            let stem = normalize_exe_key(exe_stem);
            if stems.iter().any(|s| normalize_exe_key(s) == stem) {
                return true;
            }
        }
    }
    false
}

/// 清洗托盘项展示名：优先 UIA Name；为空则退回 tooltip 首个非空行；仍为空返回 None（由调用方决定跳过或安全命名）。
pub fn sanitize_tray_name(name: &str, tooltip: &str) -> Option<String> {
    let clean = crate::notifications::clean_notification_text(name);
    if !clean.is_empty() {
        return Some(clean);
    }
    let from_tip = tooltip
        .split(['\n', '\r'])
        .map(crate::notifications::clean_notification_text)
        .find(|line| !line.is_empty());
    from_tip.filter(|s| !s.is_empty())
}

/// 把物理屏幕坐标映射到 Win32 `SendInput` 虚拟桌面绝对坐标 `[0..=65535]`（兼容多屏与负坐标副屏）。
pub fn screen_to_virtual_desktop_abs(x: i32, y: i32, vx: i32, vy: i32, vw: i32, vh: i32) -> (i32, i32) {
    let map = |coord: i32, origin: i32, span: i32| -> i32 {
        if span <= 1 {
            return 0;
        }
        let clamped = (coord - origin).clamp(0, span - 1) as i64;
        let denom = (span - 1) as i64;
        ((clamped * 65_535 + denom / 2) / denom).clamp(0, 65_535) as i32
    };
    (map(x, vx, vw), map(y, vy, vh))
}

// ───────────────────────────── Windows 实现 ─────────────────────────────

#[cfg(windows)]
mod platform {
    use super::*;
    use std::ffi::c_void;
    use windows::core::{w, BOOL, PCWSTR};
    use windows::Win32::Foundation::{HWND, LPARAM, WIN32_ERROR};
    use windows::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
        HGDIOBJ, SRCCOPY,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::System::Registry::{
        RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_BINARY,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationInvokePattern,
        TreeScope_Descendants, UIA_ButtonControlTypeId, UIA_InvokePatternId,
    };
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_MOVE,
        MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEINPUT,
    };
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, FindWindowW, GetClassNameW, GetForegroundWindow, GetSystemMetrics,
        GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
        SetForegroundWindow, ShowWindow, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
        SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SW_RESTORE, SW_SHOWNORMAL,
    };
    use std::os::windows::io::{FromRawHandle, OwnedHandle};

    pub struct RawButton {
        pub name: String,
        pub tooltip: String,
        pub rect: (i32, i32, i32, i32),
        pub element: IUIAutomationElement,
    }

    pub fn automation() -> Result<IUIAutomation, String> {
        unsafe {
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)
                .map_err(|e| format!("UIA 初始化失败：{e}"))
        }
    }

    pub fn taskbar_hwnd() -> Option<HWND> {
        unsafe { FindWindowW(w!("Shell_TrayWnd"), None).ok().filter(|h| !h.0.is_null()) }
    }

    fn element_name(el: &IUIAutomationElement) -> String {
        unsafe { el.CurrentName().map(|b| b.to_string()).unwrap_or_default() }
    }

    fn element_class(el: &IUIAutomationElement) -> String {
        unsafe { el.CurrentClassName().map(|b| b.to_string()).unwrap_or_default() }
    }

    fn element_aid(el: &IUIAutomationElement) -> String {
        unsafe { el.CurrentAutomationId().map(|b| b.to_string()).unwrap_or_default() }
    }

    fn is_button(el: &IUIAutomationElement) -> bool {
        unsafe {
            el.CurrentControlType()
                .map(|c| c.0 == UIA_ButtonControlTypeId.0)
                .unwrap_or(false)
        }
    }

    /// 枚举指定窗口的全部后代元素（`TrueCondition`），单个元素属性读取失败自动跳过。
    fn descendants(automation: &IUIAutomation, hwnd: HWND) -> Result<Vec<IUIAutomationElement>, String> {
        unsafe {
            let root = automation
                .ElementFromHandle(hwnd)
                .map_err(|e| format!("无法访问窗口元素：{e}"))?;
            let condition = automation
                .CreateTrueCondition()
                .map_err(|e| format!("无法创建 UIA 条件：{e}"))?;
            let array = root
                .FindAll(TreeScope_Descendants, &condition)
                .map_err(|e| format!("无法枚举界面元素：{e}"))?;
            let len = array.Length().unwrap_or(0);
            let mut out = Vec::with_capacity(len.max(0) as usize);
            for i in 0..len {
                if let Ok(el) = array.GetElement(i) {
                    out.push(el);
                }
            }
            Ok(out)
        }
    }

    /// 收集某个任务栏/溢出窗口里的托盘应用按钮（`NotifyItemIcon`）。
    pub fn collect_tray_buttons(automation: &IUIAutomation, hwnd: HWND) -> Result<Vec<RawButton>, String> {
        let mut out = Vec::new();
        for el in descendants(automation, hwnd)? {
            if element_class(&el) != "SystemTray.NormalButton" {
                continue;
            }
            if element_aid(&el) != "NotifyItemIcon" {
                continue;
            }
            if !is_button(&el) {
                continue;
            }
            let Ok(rect) = (unsafe { el.CurrentBoundingRectangle() }) else { continue; };
            if rect.right <= rect.left || rect.bottom <= rect.top {
                continue;
            }
            let raw_name = element_name(&el);
            let (name, tooltip) = split_tray_name(&raw_name);
            out.push(RawButton {
                name,
                tooltip,
                rect: (rect.left, rect.top, rect.right, rect.bottom),
                element: el,
            });
        }
        // 按屏幕横坐标（再纵坐标）排序，保证序号稳定。
        out.sort_by_key(|b| (b.rect.0, b.rect.1));
        Ok(out)
    }

    pub fn invoke_element(el: &IUIAutomationElement) -> bool {
        unsafe {
            match el.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) {
                Ok(pattern) => pattern.Invoke().is_ok(),
                Err(_) => false,
            }
        }
    }

    fn find_chevron(automation: &IUIAutomation) -> Option<IUIAutomationElement> {
        let taskbar = taskbar_hwnd()?;
        let elements = descendants(automation, taskbar).ok()?;
        for el in &elements {
            if element_class(el) != "SystemTray.NormalButton" {
                continue;
            }
            let name = element_name(el);
            let name = name.trim();
            if name.contains("显示隐藏的图标")
                || name.eq_ignore_ascii_case("Show hidden icons")
                || name.contains("隐藏的图标")
            {
                return Some(el.clone());
            }
        }
        // 兜底：aid=SystemTrayIcon 且不在 NotifyItemIcon 里的首个按钮
        for el in &elements {
            if element_aid(el) == "SystemTrayIcon" && element_class(el) == "SystemTray.NormalButton" {
                let name = element_name(el);
                if !name.contains("任务栏输入指示") && !name.contains("Input Indicator") {
                    return Some(el.clone());
                }
            }
        }
        None
    }

    fn class_of(hwnd: HWND) -> String {
        let mut buf = [0u16; 256];
        let len = unsafe { GetClassNameW(hwnd, &mut buf) };
        if len <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..len as usize])
    }

    struct OverflowCtx {
        found: Option<isize>,
    }

    unsafe extern "system" fn overflow_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        if class_of(hwnd) == "TopLevelWindowForOverflowXamlIsland" {
            let ctx = &mut *(lparam.0 as *mut OverflowCtx);
            ctx.found = Some(hwnd.0 as isize);
            return BOOL(0);
        }
        BOOL(1)
    }

    pub fn find_overflow_window() -> Option<HWND> {
        let mut ctx = OverflowCtx { found: None };
        unsafe {
            let _ = EnumWindows(Some(overflow_cb), LPARAM(&mut ctx as *mut OverflowCtx as isize));
        }
        ctx.found.map(|raw| HWND(raw as *mut c_void))
    }

    /// 等溢出窗口出现且内部托盘按钮可读；超时返回已读到的按钮（可能为空）。
    pub fn wait_overflow_buttons(
        automation: &IUIAutomation,
        timeout: Duration,
    ) -> (Option<HWND>, Vec<RawButton>) {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(hwnd) = find_overflow_window() {
                if let Ok(buttons) = collect_tray_buttons(automation, hwnd) {
                    if !buttons.is_empty() {
                        return (Some(hwnd), buttons);
                    }
                }
            }
            if Instant::now() >= deadline {
                return (find_overflow_window(), Vec::new());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// 展开溢出区。返回是否由本次调用展开（若已经打开则不重复切换）。
    pub fn open_overflow(automation: &IUIAutomation) -> Result<bool, String> {
        if find_overflow_window().is_some() {
            return Ok(false);
        }
        let chevron = find_chevron(automation).ok_or_else(|| "未找到托盘溢出区按钮".to_string())?;
        if !invoke_element(&chevron) {
            return Err("无法展开托盘溢出区".into());
        }
        Ok(true)
    }

    /// 收起溢出区：对折叠箭头再执行一次 Invoke，并等待窗口隐藏。
    pub fn close_overflow(automation: &IUIAutomation) {
        if find_overflow_window().is_none() {
            return;
        }
        if let Some(chevron) = find_chevron(automation) {
            let _ = invoke_element(&chevron);
        }
        let deadline = Instant::now() + Duration::from_millis(900);
        while Instant::now() < deadline {
            if find_overflow_window().is_none() {
                return;
            }
            std::thread::sleep(Duration::from_millis(40));
        }
    }

    /// 读取任务栏「自动隐藏」设置（StuckRects3 Settings 第 9 字节 bit0）。
    pub fn auto_hide_enabled() -> bool {
        let mut buf = [0u8; 64];
        let mut len = buf.len() as u32;
        let status: WIN32_ERROR = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                w!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StuckRects3"),
                w!("Settings"),
                RRF_RT_REG_BINARY,
                None,
                Some(buf.as_mut_ptr() as *mut c_void),
                Some(&mut len as *mut u32),
            )
        };
        if status.0 != 0 {
            return false;
        }
        auto_hide_from_settings(&buf[..(len as usize).min(buf.len())])
    }

    /// 抓取屏幕指定区域并编码为 RGBA PNG。
    pub fn capture_region_png(left: i32, top: i32, width: i32, height: i32) -> Option<Vec<u8>> {
        if width <= 0 || height <= 0 || width > 256 || height > 256 {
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
            let bitmap = CreateCompatibleBitmap(screen_dc, width, height);
            if bitmap.is_invalid() {
                let _ = DeleteDC(mem_dc);
                let _ = ReleaseDC(None, screen_dc);
                return None;
            }
            let old = SelectObject(mem_dc, HGDIOBJ::from(bitmap));
            let copied = BitBlt(mem_dc, 0, 0, width, height, Some(screen_dc), left, top, SRCCOPY).is_ok();
            let mut dib: BITMAPINFO = core::mem::zeroed();
            dib.bmiHeader = BITMAPINFOHEADER {
                biSize: core::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            };
            let mut buffer = vec![0u8; (width as usize) * (height as usize) * 4];
            let lines = GetDIBits(
                mem_dc,
                bitmap,
                0,
                height as u32,
                Some(buffer.as_mut_ptr() as *mut c_void),
                &mut dib,
                DIB_RGB_COLORS,
            );
            let _ = SelectObject(mem_dc, old);
            let _ = DeleteObject(HGDIOBJ::from(bitmap));
            let _ = DeleteDC(mem_dc);
            let _ = ReleaseDC(None, screen_dc);
            if !copied || lines == 0 {
                return None;
            }
            for px in buffer.chunks_exact_mut(4) {
                px.swap(0, 2);
                px[3] = 255;
            }
            let mut out: Vec<u8> = Vec::new();
            {
                let mut encoder = png::Encoder::new(&mut out, width as u32, height as u32);
                encoder.set_color(png::ColorType::Rgba);
                encoder.set_depth(png::BitDepth::Eight);
                let mut writer = encoder.write_header().ok()?;
                writer.write_image_data(&buffer).ok()?;
                writer.finish().ok()?;
            }
            Some(out)
        }
    }

    /// 抓取托盘按钮图标：按钮中心 75% 正方形（可见按钮 32×48 → 24×24 图标区；溢出按钮 40×40 → 30×30）。
    pub fn capture_button_icon(rect: (i32, i32, i32, i32)) -> Option<String> {
        use base64::Engine as _;
        let (l, t, r, b) = rect;
        let w = r - l;
        let h = b - t;
        if w < 8 || h < 8 {
            return None;
        }
        let side = (((w.min(h) as f64) * 0.75).round() as i32).clamp(16, 128);
        let left = l + (w - side) / 2;
        let top = t + (h - side) / 2;
        let png = capture_region_png(left, top, side, side)?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(&png);
        Some(format!("data:image/png;base64,{encoded}"))
    }

    // ── 应用唤起兜底（托盘按钮拿不到所属进程） ──

    fn process_image_path(pid: u32) -> Option<String> {
        if pid == 0 {
            return None;
        }
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let _owned = OwnedHandle::from_raw_handle(process.0);
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            QueryFullProcessImageNameW(
                process,
                PROCESS_NAME_WIN32,
                windows::core::PWSTR(buf.as_mut_ptr()),
                &mut len,
            )
            .ok()?;
            Some(String::from_utf16_lossy(&buf[..len as usize]))
        }
    }

    fn window_title(hwnd: HWND) -> String {
        let len = unsafe { GetWindowTextLengthW(hwnd) };
        if len <= 0 {
            return String::new();
        }
        let mut buf = vec![0u16; (len + 1) as usize];
        let copied = unsafe { GetWindowTextW(hwnd, &mut buf) };
        if copied <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..copied as usize])
    }

    struct ActivateCtx<'a> {
        needle: &'a str,
        found: Option<isize>,
    }

    unsafe extern "system" fn activate_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        let ctx = &mut *(lparam.0 as *mut ActivateCtx);
        let needle = ctx.needle;
        if needle.is_empty() {
            return BOOL(1);
        }
        let title = window_title(hwnd);
        if title.is_empty() {
            return BOOL(1);
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == std::process::id() {
            return BOOL(1);
        }
        let exe_match = process_image_path(pid)
            .map(|path| {
                let stem = std::path::Path::new(&path)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("");
                stem.eq_ignore_ascii_case(needle)
                    || (needle.chars().count() >= 2
                        && (title.to_lowercase().contains(&needle.to_lowercase())
                            || stem.replace(' ', "").eq_ignore_ascii_case(&needle.replace(' ', ""))))
            })
            .unwrap_or(false);
        if exe_match {
            ctx.found = Some(hwnd.0 as isize);
            return BOOL(0);
        }
        BOOL(1)
    }

    /// 托盘图标点击失败时的兜底：按名称匹配可见顶层窗口，恢复并切到前台。
    pub fn focus_window_by_name(name: &str) -> bool {
        let needle = name.trim();
        if needle.is_empty() {
            return false;
        }
        let mut ctx = ActivateCtx { needle, found: None };
        unsafe {
            let _ = EnumWindows(Some(activate_cb), LPARAM(&mut ctx as *mut ActivateCtx as isize));
            if let Some(raw) = ctx.found {
                let hwnd = HWND(raw as *mut c_void);
                if IsIconic(hwnd).as_bool() {
                    let _ = ShowWindow(hwnd, SW_RESTORE);
                }
                let _ = SetForegroundWindow(hwnd);
                return true;
            }
        }
        false
    }

    /// `.exe` 原生透明图标（Shell `IShellItemImageFactory`，48px）→ PNG data URL。
    pub fn exe_icon_data_url(exe: &str) -> Option<String> {
        use base64::Engine as _;
        let png = crate::icons::extract_png(exe, 48).ok()?;
        if png.is_empty() {
            return None;
        }
        let encoded = base64::engine::general_purpose::STANDARD.encode(&png);
        Some(format!("data:image/png;base64,{encoded}"))
    }

    struct ExeScanCtx {
        needles: Vec<String>,
        strict: Option<String>,
        loose: Option<String>,
    }

    unsafe extern "system" fn exe_scan_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        let ctx = &mut *(lparam.0 as *mut ExeScanCtx);
        let title = window_title(hwnd);
        if title.is_empty() {
            return BOOL(1);
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 || pid == std::process::id() {
            return BOOL(1);
        }
        let Some(path) = process_image_path(pid) else { return BOOL(1); };
        let stem = std::path::Path::new(&path)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        for needle in &ctx.needles {
            if ctx.strict.is_none() && exe_strong_match(needle, &stem) {
                ctx.strict = Some(path.clone());
            }
            if ctx.loose.is_none() && exe_name_matches(needle, &stem, &title) {
                ctx.loose = Some(path.clone());
            }
        }
        if ctx.strict.is_some() {
            return BOOL(0);
        }
        BOOL(1)
    }

    /// 依据托盘项名称/Tooltip 查找对应运行中进程的 `.exe` 路径：
    /// 1. 可见顶层窗口（强匹配 exe 词干 / 别名，或窗口标题包含托盘名）；
    /// 2. Toolhelp 进程快照兜底（后台常驻托盘程序没有可见窗口时按 exe 词干/别名匹配）。
    pub fn find_exe_for_tray_item(name: &str, tooltip: &str) -> Option<String> {
        let mut needles: Vec<String> = Vec::new();
        for raw in [name, tooltip] {
            let trimmed = raw.trim();
            if !trimmed.is_empty() && !needles.iter().any(|n| n == trimmed) {
                needles.push(trimmed.to_string());
            }
        }
        if needles.is_empty() {
            return None;
        }
        let mut ctx = ExeScanCtx { needles: needles.clone(), strict: None, loose: None };
        unsafe {
            let _ = EnumWindows(Some(exe_scan_cb), LPARAM(&mut ctx as *mut ExeScanCtx as isize));
        }
        if let Some(path) = ctx.strict.or(ctx.loose) {
            return Some(path);
        }
        // Toolhelp 进程快照兜底（仅强匹配 exe 词干/别名，避免误认）。
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
            let mut entry = PROCESSENTRY32W {
                dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            let mut found: Option<String> = None;
            if Process32FirstW(snapshot, &mut entry).is_ok() {
                loop {
                    let end = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
                    let exe_name = String::from_utf16_lossy(&entry.szExeFile[..end]);
                    let stem = exe_name.strip_suffix(".exe").unwrap_or(&exe_name).to_string();
                    if !stem.is_empty() && needles.iter().any(|n| exe_strong_match(n, &stem)) {
                        if let Some(path) = process_image_path(entry.th32ProcessID) {
                            found = Some(path);
                            break;
                        }
                    }
                    if Process32NextW(snapshot, &mut entry).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snapshot);
            if found.is_some() {
                return found;
            }
        }
        None
    }

    /// 解析单个托盘按钮图标：优先 `.exe` 原生透明图标，失败回退屏幕抓取。
    pub fn resolve_button_icon(name: &str, tooltip: &str, rect: (i32, i32, i32, i32)) -> Option<String> {
        find_exe_for_tray_item(name, tooltip)
            .and_then(|exe| exe_icon_data_url(&exe))
            .or_else(|| capture_button_icon(rect))
    }

    fn open_uri(uri: &str) -> Result<(), String> {
        let wide: Vec<u16> = uri.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            let result = ShellExecuteW(
                None,
                w!("open"),
                PCWSTR(wide.as_ptr()),
                w!(""),
                w!(""),
                SW_SHOWNORMAL,
            );
            if result.0 as isize > 32 {
                return Ok(());
            }
        }
        let mut cmd = crate::exec::command(std::path::Path::new("explorer.exe"));
        cmd.arg(uri);
        cmd.spawn().map_err(|e| format!("打开系统设置失败：{e}"))?;
        Ok(())
    }

    /// 系统快捷项触发：网络/音量点任务栏按钮，蓝牙打开设置页。
    pub fn invoke_system(automation: Option<&IUIAutomation>, id: &str) -> Result<(), String> {
        match id {
            "sys:network" => {
                if let (Some(automation), Some(taskbar)) = (automation, taskbar_hwnd()) {
                    if let Ok(elements) = descendants(automation, taskbar) {
                        for el in &elements {
                            if !is_button(el) {
                                continue;
                            }
                            let class = element_class(el);
                            if !class.starts_with("SystemTray.AccentButton") {
                                continue;
                            }
                            let name = element_name(el);
                            let name = name.trim_start();
                            if name.starts_with("网络") || name.starts_with("Network") {
                                if invoke_element(el) {
                                    return Ok(());
                                }
                            }
                        }
                    }
                }
                open_uri("ms-availablenetworks:")
            }
            "sys:volume" => {
                if let (Some(automation), Some(taskbar)) = (automation, taskbar_hwnd()) {
                    if let Ok(elements) = descendants(automation, taskbar) {
                        for el in &elements {
                            if !is_button(el) {
                                continue;
                            }
                            let class = element_class(el);
                            if !class.starts_with("SystemTray.OmniButtonRight") {
                                continue;
                            }
                            let name = element_name(el);
                            let name = name.trim_start();
                            if name.starts_with("音量") || name.starts_with("Volume") {
                                if invoke_element(el) {
                                    return Ok(());
                                }
                            }
                        }
                    }
                }
                open_uri("ms-settings:sound")
            }
            "sys:bluetooth" => open_uri("ms-settings:bluetooth"),
            other => Err(format!("未知系统快捷项：{other}")),
        }
    }

    /// 系统快捷项右键：直接打开对应 Windows 系统设置页。
    pub fn open_system_context_settings(id: &str) -> Result<(), String> {
        match id {
            "sys:network" => open_uri("ms-settings:network"),
            "sys:volume" => open_uri("ms-settings:sound"),
            "sys:bluetooth" => open_uri("ms-settings:bluetooth"),
            other => Err(format!("未知系统快捷项：{other}")),
        }
    }

    /// 在目标任务栏/溢出区托盘按钮中心触发真实 Windows 原生右键菜单。
    pub fn send_right_click_at(target_hwnd: HWND, rect: (i32, i32, i32, i32)) -> Result<(), String> {
        let (left, top, right, bottom) = rect;
        if right <= left || bottom <= top {
            return Err("目标托盘图标几何区域无效".into());
        }
        let cx = left + (right - left) / 2;
        let cy = top + (bottom - top) / 2;
        let (vx, vy, vw, vh) = unsafe {
            (
                GetSystemMetrics(SM_XVIRTUALSCREEN),
                GetSystemMetrics(SM_YVIRTUALSCREEN),
                GetSystemMetrics(SM_CXVIRTUALSCREEN),
                GetSystemMetrics(SM_CYVIRTUALSCREEN),
            )
        };
        if vw <= 1 || vh <= 1 {
            return Err("无法获取虚拟桌面分辨率".into());
        }
        let (ax, ay) = screen_to_virtual_desktop_abs(cx, cy, vx, vy, vw, vh);
        unsafe {
            let _ = SetForegroundWindow(target_hwnd);
        }
        std::thread::sleep(Duration::from_millis(30));

        let make_mouse = |flags| INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: ax,
                    dy: ay,
                    mouseData: 0,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        let inputs = [
            make_mouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK),
            make_mouse(MOUSEEVENTF_RIGHTDOWN | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK),
            make_mouse(MOUSEEVENTF_RIGHTUP | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK),
        ];
        let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
        if sent != inputs.len() as u32 {
            return Err(format!("发送右键输入失败（已送出 {sent}/{}）", inputs.len()));
        }
        Ok(())
    }

    /// 当前前台窗口是否是本进程（供将来可能的抑制逻辑使用）。
    #[allow(dead_code)]
    pub fn foreground_is_self() -> bool {
        unsafe {
            let fg = GetForegroundWindow();
            let mut pid = 0u32;
            GetWindowThreadProcessId(fg, Some(&mut pid));
            pid == std::process::id()
        }
    }
}

// ───────────────────────────── 对外读取逻辑 ─────────────────────────────

/// 同步读取可见托盘项 + 系统快捷项列表。
pub fn read_visible_list(state: &TrayState) -> Result<TrayList, String> {
    #[cfg(windows)]
    {
        let _com = crate::icons::ComGuard::new()?;
        let automation = platform::automation()?;
        let taskbar = platform::taskbar_hwnd().ok_or_else(|| "未找到任务栏窗口".to_string())?;
        let buttons = platform::collect_tray_buttons(&automation, taskbar)?;
        let mut items = Vec::with_capacity(buttons.len() + 3);
        for (index, button) in buttons.iter().enumerate() {
            let id = tray_item_id(false, &button.name, index);
            let rect = button.rect;
            let icon_key = tray_icon_cache_key(&button.name, &button.tooltip);
            let icon = state.icon_for(&icon_key, || platform::resolve_button_icon(&button.name, &button.tooltip, rect));
            let name = match sanitize_tray_name(&button.name, &button.tooltip) {
                Some(name) => name,
                None if icon.is_empty() => continue,
                None => "未命名".to_string(),
            };
            items.push(TrayItem {
                id,
                name,
                icon,
                kind: "app".into(),
                hidden: false,
                tooltip: button.tooltip.clone(),
            });
        }
        items.extend(system_items());
        Ok(TrayList {
            items,
            cached: false,
            auto_hide_taskbar: platform::auto_hide_enabled(),
        })
    }
    #[cfg(not(windows))]
    {
        let _ = state;
        Err("仅支持 Windows".into())
    }
}

/// 读取隐藏溢出区托盘项（缓存 20 秒；`force` 强制重新展开读取）。
pub fn read_hidden_list(state: &TrayState, force: bool) -> Result<TrayList, String> {
    #[cfg(windows)]
    {
        let auto_hide = platform::auto_hide_enabled();
        if !force {
            if let Some(items) = state.cached_hidden(false) {
                return Ok(TrayList { items, cached: true, auto_hide_taskbar: auto_hide });
            }
        }
        if auto_hide {
            // 自动隐藏任务栏时展开溢出区会让任务栏闪现，静默优先：不主动展开，只返回已有缓存。
            return Ok(TrayList {
                items: state.cached_hidden(true).unwrap_or_default(),
                cached: true,
                auto_hide_taskbar: true,
            });
        }
        let _com = crate::icons::ComGuard::new()?;
        let automation = platform::automation()?;
        let opened_here = platform::open_overflow(&automation)?;
        let (_hwnd, buttons) = platform::wait_overflow_buttons(&automation, Duration::from_millis(1500));
        let mut items = Vec::with_capacity(buttons.len());
        for (index, button) in buttons.iter().enumerate() {
            let id = tray_item_id(true, &button.name, index);
            let rect = button.rect;
            let icon_key = tray_icon_cache_key(&button.name, &button.tooltip);
            let icon = state.icon_for(&icon_key, || platform::resolve_button_icon(&button.name, &button.tooltip, rect));
            let name = match sanitize_tray_name(&button.name, &button.tooltip) {
                Some(name) => name,
                None if icon.is_empty() => continue,
                None => "未命名".to_string(),
            };
            items.push(TrayItem {
                id,
                name,
                icon,
                kind: "app".into(),
                hidden: true,
                tooltip: button.tooltip.clone(),
            });
        }
        if opened_here {
            platform::close_overflow(&automation);
        }
        if buttons.is_empty() && opened_here {
            return Err("未能读取托盘溢出区内容".into());
        }
        state.store_hidden(items.clone());
        Ok(TrayList { items, cached: false, auto_hide_taskbar: false })
    }
    #[cfg(not(windows))]
    {
        let _ = (state, force);
        Err("仅支持 Windows".into())
    }
}

/// 触发托盘项：应用项走 UIA Invoke（失败兜底激活窗口）；隐藏项先展开溢出区再触发。
pub fn invoke_item(state: &TrayState, id: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        if id.starts_with("sys:") {
            let result = {
                let _com = crate::icons::ComGuard::new()?;
                let automation = platform::automation().ok();
                platform::invoke_system(automation.as_ref(), id)
            };
            // 系统快捷项点击成功后，隐藏列表可能变化，缓存作废。
            state.invalidate_hidden();
            return result;
        }
        let Some((kind, hash, index)) = parse_tray_id(id) else {
            return Err("无效的托盘项标识".into());
        };
        let _com = crate::icons::ComGuard::new()?;
        let automation = platform::automation()?;

        if kind == 'h' {
            if platform::auto_hide_enabled() {
                return Err("任务栏已开启自动隐藏，无法静默打开托盘溢出区".into());
            }
            let opened_here = platform::open_overflow(&automation)?;
            let (_hwnd, buttons) = platform::wait_overflow_buttons(&automation, Duration::from_millis(1500));
            if buttons.is_empty() {
                if opened_here {
                    platform::close_overflow(&automation);
                }
                return Err("未能读取托盘溢出区内容".into());
            }
            let target = buttons
                .iter()
                .enumerate()
                .find(|(idx, b)| tray_item_id(true, &b.name, *idx) == id)
                .or_else(|| buttons.iter().enumerate().find(|(_, b)| fnv1a(&b.name) == hash))
                .map(|(_, b)| b);
            let Some(button) = target else {
                if opened_here {
                    platform::close_overflow(&automation);
                }
                return Err("未找到该隐藏托盘项".into());
            };
            let invoked = platform::invoke_element(&button.element);
            // 仅当溢出区是本函数展开的才负责收起；用户原本就展开的溢出区不误关。
            if opened_here {
                platform::close_overflow(&automation);
            }
            state.invalidate_hidden();
            if invoked {
                return Ok(());
            }
            if platform::focus_window_by_name(&button.name) {
                return Ok(());
            }
            return Err("无法触发该托盘项".into());
        }

        // 可见托盘项
        let taskbar = platform::taskbar_hwnd().ok_or_else(|| "未找到任务栏窗口".to_string())?;
        let buttons = platform::collect_tray_buttons(&automation, taskbar)?;
        let target = buttons
            .iter()
            .enumerate()
            .find(|(idx, b)| tray_item_id(false, &b.name, *idx) == id)
            .or_else(|| buttons.iter().enumerate().find(|(_, b)| fnv1a(&b.name) == hash))
            .map(|(_, b)| b);
        let Some(button) = target else {
            let _ = index;
            return Err("未找到该托盘项".into());
        };
        if platform::invoke_element(&button.element) {
            return Ok(());
        }
        if platform::focus_window_by_name(&button.name) {
            return Ok(());
        }
        Err("无法触发该托盘项".into())
    }
    #[cfg(not(windows))]
    {
        let _ = (state, id);
        Err("仅支持 Windows".into())
    }
}

/// 右键托盘项：系统快捷项打开对应设置页；应用托盘项定位真实按钮并发送 Win32 SendInput 呼出原生右键菜单。
pub fn context_menu_item(state: &TrayState, id: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        if id.starts_with("sys:") {
            return platform::open_system_context_settings(id);
        }
        let Some((kind, hash, index)) = parse_tray_id(id) else {
            return Err("无效的托盘项标识".into());
        };
        let _com = crate::icons::ComGuard::new()?;
        let automation = platform::automation()?;

        if kind == 'h' {
            if platform::auto_hide_enabled() {
                return Err("任务栏已开启自动隐藏，无法静默打开托盘溢出区".into());
            }
            let opened_here = platform::open_overflow(&automation)?;
            let (overflow_hwnd, buttons) = platform::wait_overflow_buttons(&automation, Duration::from_millis(1500));
            if buttons.is_empty() {
                if opened_here {
                    platform::close_overflow(&automation);
                }
                return Err("未能读取托盘溢出区内容".into());
            }
            let target = buttons
                .iter()
                .enumerate()
                .find(|(idx, b)| tray_item_id(true, &b.name, *idx) == id)
                .or_else(|| buttons.iter().enumerate().find(|(_, b)| fnv1a(&b.name) == hash))
                .map(|(_, b)| b);
            let Some(button) = target else {
                if opened_here {
                    platform::close_overflow(&automation);
                }
                return Err("未找到该隐藏托盘项".into());
            };
            let Some(hwnd) = overflow_hwnd.or_else(platform::find_overflow_window) else {
                if opened_here {
                    platform::close_overflow(&automation);
                }
                return Err("未找到托盘溢出区窗口".into());
            };
            // 注意：此处严禁调用 close_overflow，否则刚由 SendInput 弹出的原生右键菜单会被立刻关掉。
            state.invalidate_hidden();
            return platform::send_right_click_at(hwnd, button.rect);
        }

        let taskbar = platform::taskbar_hwnd().ok_or_else(|| "未找到任务栏窗口".to_string())?;
        let buttons = platform::collect_tray_buttons(&automation, taskbar)?;
        let target = buttons
            .iter()
            .enumerate()
            .find(|(idx, b)| tray_item_id(false, &b.name, *idx) == id)
            .or_else(|| buttons.iter().enumerate().find(|(_, b)| fnv1a(&b.name) == hash))
            .map(|(_, b)| b);
        let Some(button) = target else {
            let _ = index;
            return Err("未找到该托盘项".into());
        };
        platform::send_right_click_at(taskbar, button.rect)
    }
    #[cfg(not(windows))]
    {
        let _ = (state, id);
        Err("仅支持 Windows".into())
    }
}

// ───────────────────────────── Tauri 命令 ─────────────────────────────

/// 列出当前可见的托盘应用项 + 系统快捷项（读取时实时截取图标）。
#[tauri::command(async)]
pub fn list_tray_items(state: tauri::State<'_, TrayState>) -> Result<TrayList, String> {
    read_visible_list(&state)
}

/// 列出隐藏溢出区托盘项（默认命中 20 秒缓存；`force = true` 强制重新展开读取）。
#[tauri::command(async)]
pub fn list_hidden_tray_items(
    state: tauri::State<'_, TrayState>,
    force: Option<bool>,
) -> Result<TrayList, String> {
    read_hidden_list(&state, force.unwrap_or(false))
}

/// 左键触发托盘项：应用项走 UIA Invoke 并兜底激活对应窗口；系统项走任务栏按钮或设置页。
#[tauri::command(async)]
pub fn invoke_tray_item(state: tauri::State<'_, TrayState>, id: String) -> Result<(), String> {
    invoke_item(&state, &id)
}

/// 右键触发托盘项：呼出 Windows 原生托盘右键菜单，系统项打开对应设置页。
#[tauri::command(async)]
pub fn context_menu_tray_item(state: tauri::State<'_, TrayState>, id: String) -> Result<(), String> {
    context_menu_item(&state, &id)
}

// ───────────────────────────── 单元测试 ─────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_name_splitting() {
        let (name, tooltip) = split_tray_name(" Orca");
        assert_eq!(name, "Orca");
        assert_eq!(tooltip, "Orca");
        let (name, tooltip) = split_tray_name(" magpie 今日\n350.6 万 token\u{200B}  已用");
        assert_eq!(name, "magpie 今日");
        assert_eq!(tooltip, "magpie 今日 350.6 万 token 已用");
        let (name, tooltip) = split_tray_name("\n\u{200C} \n微信");
        assert_eq!(name, "微信");
        assert_eq!(tooltip, "微信");
        let (name, tooltip) = split_tray_name("   ");
        assert_eq!((name.as_str(), tooltip.as_str()), ("", ""));
    }

    #[test]
    fn tray_id_roundtrip() {
        let id = tray_item_id(false, "Orca", 2);
        let (kind, hash, index) = parse_tray_id(&id).unwrap();
        assert_eq!(kind, 'v');
        assert_eq!(hash, fnv1a("Orca"));
        assert_eq!(index, 2);
        let id = tray_item_id(true, "蓝牙设备", 0);
        let (kind, _, index) = parse_tray_id(&id).unwrap();
        assert_eq!(kind, 'h');
        assert_eq!(index, 0);
        assert!(parse_tray_id("sys:network").is_none());
        assert!(parse_tray_id("tray:x:abc:1").is_none());
        assert!(parse_tray_id("tray:v:abc:zz").is_none());
    }

    #[test]
    fn fnv_is_stable() {
        assert_eq!(fnv1a(""), "cbf29ce484222325");
        assert_eq!(fnv1a("Orca").len(), 16);
        assert_ne!(fnv1a("Orca"), fnv1a("orca"));
    }

    #[test]
    fn auto_hide_byte_parsing() {
        let mut settings = [0u8; 16];
        settings[8] = 0x02;
        assert!(!auto_hide_from_settings(&settings));
        settings[8] = 0x03;
        assert!(auto_hide_from_settings(&settings));
        settings[8] = 0x01;
        assert!(auto_hide_from_settings(&settings));
        assert!(!auto_hide_from_settings(&[0u8; 4]));
        assert!(!auto_hide_from_settings(&[]));
    }

    #[test]
    fn system_items_contract() {
        let items = system_items();
        assert_eq!(items.len(), 3);
        assert_eq!(items[0].id, "sys:network");
        assert_eq!(items[1].id, "sys:volume");
        assert_eq!(items[2].id, "sys:bluetooth");
        assert!(items.iter().all(|i| i.kind == "system" && !i.hidden && i.icon.is_empty()));
    }

    #[test]
    fn tray_item_serializes_camel_case() {
        let item = TrayItem {
            id: "tray:v:abc:0".into(),
            name: "Orca".into(),
            icon: String::new(),
            kind: "app".into(),
            hidden: false,
            tooltip: "Orca".into(),
        };
        let json = serde_json::to_string(&item).unwrap();
        assert!(json.contains(r#""id":"tray:v:abc:0""#));
        assert!(json.contains(r#""kind":"app""#));
        assert!(json.contains(r#""hidden":false"#));
        let list = TrayList { items: vec![item], cached: false, auto_hide_taskbar: false };
        let json = serde_json::to_string(&list).unwrap();
        assert!(json.contains(r#""autoHideTaskbar":false"#));
    }

    #[test]
    fn icon_cache_key_is_stable_and_cache_bounded() {
        assert_eq!(
            tray_icon_cache_key("Orca", "Orca"),
            tray_icon_cache_key("Orca", "Orca 350.6 万 token")
        );
        assert_eq!(tray_icon_cache_key("", "微信\nWeChat"), tray_icon_cache_key("微信", ""));
        assert_ne!(tray_icon_cache_key("Orca", ""), tray_icon_cache_key("微信", ""));
        let state = TrayState::default();
        for i in 0..(ICON_CACHE_LIMIT + 8) {
            let key = format!("app:{i}");
            let icon = state.icon_for(&key, || Some(format!("data:image/png;base64,{i}")));
            assert!(!icon.is_empty());
        }
        let len = state.icons.lock().unwrap_or_else(|e| e.into_inner()).len();
        assert!(len <= ICON_CACHE_LIMIT, "icon cache exceeded limit: {len}");
    }

    #[test]
    fn tray_exe_matching() {
        assert!(exe_strong_match("微信", "Weixin"));
        assert!(exe_strong_match("WeChat", "WeChat"));
        assert!(exe_strong_match("Clash Verge", "clash-verge"));
        assert!(exe_strong_match("Steam", "steam"));
        assert!(!exe_strong_match("微信", "explorer"));
        assert!(exe_name_matches("网易云音乐", "cloudmusic", "网易云音乐"));
        assert!(exe_name_matches("SomeApp", "unknown", "SomeApp Settings Window"));
        assert!(!exe_name_matches("微", "explorer", "微信"));
        assert!(!exe_name_matches("Steam", "explorer", "File Explorer"));
        assert_eq!(normalize_exe_key("Clash Verge!"), "clashverge");
        assert_eq!(sanitize_tray_name(" 微信 ", "微信\nWeChat"), Some("微信".to_string()));
        assert_eq!(sanitize_tray_name("", "  \n  网络连接  \nmore"), Some("网络连接".to_string()));
        assert_eq!(sanitize_tray_name("", "   "), None);
    }

    #[test]
    fn virtual_desktop_abs_mapping() {
        // 单屏 1920x1080 四个角与中心
        assert_eq!(screen_to_virtual_desktop_abs(0, 0, 0, 0, 1920, 1080), (0, 0));
        assert_eq!(screen_to_virtual_desktop_abs(1919, 1079, 0, 0, 1920, 1080), (65_535, 65_535));
        let (cx, cy) = screen_to_virtual_desktop_abs(960, 540, 0, 0, 1920, 1080);
        assert!((cx - 32_768).abs() <= 40);
        assert!((cy - 32_768).abs() <= 40);

        // 左侧负坐标副屏（-1920..1920, 0..1080，总宽 3840）
        assert_eq!(screen_to_virtual_desktop_abs(-1920, 0, -1920, 0, 3840, 1080), (0, 0));
        assert_eq!(screen_to_virtual_desktop_abs(1919, 1079, -1920, 0, 3840, 1080), (65_535, 65_535));
        let (mid_x, _) = screen_to_virtual_desktop_abs(0, 540, -1920, 0, 3840, 1080);
        assert!((mid_x - 32_768).abs() <= 30);

        // 越界自动钳位 & 退化分辨率不除零
        assert_eq!(screen_to_virtual_desktop_abs(-5000, 9999, 0, 0, 1920, 1080), (0, 65_535));
        assert_eq!(screen_to_virtual_desktop_abs(100, 100, 0, 0, 0, 1), (0, 0));
    }
}
