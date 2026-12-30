//! 截屏 / 剪贴板一键贴图浮窗（Snipaste 级置顶浮图）：
//! - 支持同时创建多个无边框透明置顶浮窗（`pin-image-1`, `pin-image-2`...）；
//! - 自动按图片原始比例、显示器 DPI 缩放与工作区边界适配初始尺寸并错位摆放；
//! - 窗口显示前同步会议/录屏隐身亲和度，避免首帧泄露。
use crate::{windows, AppState};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
};
use tauri::{
    AppHandle, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

pub const PIN_IMAGE_LABEL_PREFIX: &str = "pin-image-";
/// 浮窗外围用于绘制柔和投影与 1px 边框的透明留白（左右/上下各 8px，合计 16px）。
pub const PIN_IMAGE_FRAME_PADDING: f64 = 16.0;
/// 贴图窗口最小展示尺寸（逻辑像素），确保悬停工具条始终完整可点。
const PIN_IMAGE_MIN_WIDTH: f64 = 200.0;
const PIN_IMAGE_MIN_HEIGHT: f64 = 120.0;
/// 读取本地图片文件时的体积上限（16 MiB）。
const PIN_IMAGE_FILE_LIMIT: u64 = 16 * 1024 * 1024;

static NEXT_PIN_IMAGE_ID: AtomicU64 = AtomicU64::new(1);

/// 判断指定窗口 label 是否属于贴图浮窗家族。
pub fn is_pin_image_label(label: &str) -> bool {
    label.starts_with(PIN_IMAGE_LABEL_PREFIX)
}

#[derive(Clone, Debug)]
struct StoredPinImage {
    data_uri: String,
    width: u32,
    height: u32,
    name: String,
    png_bytes: Option<Vec<u8>>,
}

/// 前端读取贴图浮窗内容的序列化载荷。
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PinImageContent {
    pub data_uri: String,
    pub width: u32,
    pub height: u32,
    pub name: String,
    /// 后端是否已持有可直接写入剪贴板的 PNG 字节；为 false 时由前端通过 Canvas 转 PNG 回传。
    pub has_png_bytes: bool,
}

#[derive(Default)]
pub struct PinImageState(Mutex<HashMap<String, StoredPinImage>>);

/// 纯函数：根据图片原始物理像素、工作区物理尺寸与显示器缩放倍率，计算贴图窗口初始逻辑尺寸。
/// - 优先按 1:1 逻辑视觉比例展示（物理像素 / scale）；
/// - 超出工作区 72% 时等比缩小；
/// - 过小图片保底到 `PIN_IMAGE_MIN_WIDTH × PIN_IMAGE_MIN_HEIGHT`，保证悬浮工具条不裁切。
pub fn compute_initial_pin_size(
    img_w: u32,
    img_h: u32,
    work_w: u32,
    work_h: u32,
    scale: f64,
) -> (f64, f64) {
    let safe_scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let work_logical_w = ((work_w as f64) / safe_scale).max(480.0);
    let work_logical_h = ((work_h as f64) / safe_scale).max(360.0);
    let max_content_w = (work_logical_w * 0.72 - PIN_IMAGE_FRAME_PADDING).max(PIN_IMAGE_MIN_WIDTH);
    let max_content_h = (work_logical_h * 0.72 - PIN_IMAGE_FRAME_PADDING).max(PIN_IMAGE_MIN_HEIGHT);

    if img_w == 0 || img_h == 0 {
        return (420.0 + PIN_IMAGE_FRAME_PADDING, 300.0 + PIN_IMAGE_FRAME_PADDING);
    }

    let mut content_w = (img_w as f64) / safe_scale;
    let mut content_h = (img_h as f64) / safe_scale;

    if content_w > max_content_w || content_h > max_content_h {
        let ratio = (max_content_w / content_w).min(max_content_h / content_h);
        content_w *= ratio;
        content_h *= ratio;
    }

    let win_w = content_w.max(PIN_IMAGE_MIN_WIDTH).round() + PIN_IMAGE_FRAME_PADDING;
    let win_h = content_h.max(PIN_IMAGE_MIN_HEIGHT).round() + PIN_IMAGE_FRAME_PADDING;
    (win_w, win_h)
}

/// 纯函数：计算多张贴图的居中错位物理坐标，并钳制在工作区边界内。
pub fn compute_staggered_pin_position(
    win_w: f64,
    win_h: f64,
    work_area: (i32, i32, u32, u32),
    scale: f64,
    seq: u64,
) -> (i32, i32) {
    let safe_scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let (ax, ay, aw, ah) = work_area;
    let phys_w = (win_w * safe_scale).round() as i32;
    let phys_h = (win_h * safe_scale).round() as i32;
    let step = ((seq.saturating_sub(1) % 6) as f64 * 28.0 * safe_scale).round() as i32;
    let center_x = ax + ((aw as i32 - phys_w) / 2) + step;
    let center_y = ay + ((ah as i32 - phys_h) / 2) + step;
    let max_x = ax + (aw as i32 - phys_w).max(0);
    let max_y = ay + (ah as i32 - phys_h).max(0);
    (center_x.clamp(ax, max_x), center_y.clamp(ay, max_y))
}

/// 从 PNG 字节中快速读取原始宽高（若解码失败则返回 0×0 交由前端按实际图片尺寸适配）。
fn read_png_dimensions(bytes: &[u8]) -> (u32, u32) {
    let decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    if let Ok(reader) = decoder.read_info() {
        let info = reader.info();
        return (info.width, info.height);
    }
    (0, 0)
}

/// 从 JPEG 字节头扫描 SOF 段读取原始宽高。
fn read_jpeg_dimensions(bytes: &[u8]) -> (u32, u32) {
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return (0, 0);
    }
    let mut i = 2usize;
    while i + 1 < bytes.len() {
        while i < bytes.len() && bytes[i] != 0xFF {
            i += 1;
        }
        while i < bytes.len() && bytes[i] == 0xFF {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let marker = bytes[i];
        i += 1;
        // 独立无长度字段标记：SOI / EOI / TEM / RST0..RST7
        if marker == 0xD8 || marker == 0xD9 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        if i + 2 > bytes.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > bytes.len() {
            break;
        }
        let is_sof = matches!(
            marker,
            0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF
        );
        if is_sof && seg_len >= 7 {
            let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
            let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
            return (w, h);
        }
        i += seg_len;
    }
    (0, 0)
}

/// 从 GIF 字节头读取原始宽高。
fn read_gif_dimensions(bytes: &[u8]) -> (u32, u32) {
    if bytes.len() < 10 || (&bytes[0..6] != b"GIF87a" && &bytes[0..6] != b"GIF89a") {
        return (0, 0);
    }
    let w = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
    let h = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
    (w, h)
}

/// 从 BMP 字节头读取原始宽高（支持 BITMAPINFOHEADER 及 BITMAPCOREHEADER）。
fn read_bmp_dimensions(bytes: &[u8]) -> (u32, u32) {
    if bytes.len() < 26 || &bytes[0..2] != b"BM" {
        return (0, 0);
    }
    let dib_size = u32::from_le_bytes([bytes[14], bytes[15], bytes[16], bytes[17]]);
    if dib_size == 12 && bytes.len() >= 22 {
        let w = u16::from_le_bytes([bytes[18], bytes[19]]) as u32;
        let h = u16::from_le_bytes([bytes[20], bytes[21]]) as u32;
        return (w, h);
    }
    if dib_size >= 40 {
        let w = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]).unsigned_abs();
        let h = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]).unsigned_abs();
        return (w, h);
    }
    (0, 0)
}

/// 从 WebP 字节头读取原始宽高（支持 VP8X / VP8L / VP8）。
fn read_webp_dimensions(bytes: &[u8]) -> (u32, u32) {
    if bytes.len() < 30 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WEBP" {
        return (0, 0);
    }
    match &bytes[12..16] {
        b"VP8X" => {
            let w = 1 + u32::from_le_bytes([bytes[24], bytes[25], bytes[26], 0]);
            let h = 1 + u32::from_le_bytes([bytes[27], bytes[28], bytes[29], 0]);
            (w, h)
        }
        b"VP8L" if bytes[20] == 0x2F => {
            let bits = u32::from_le_bytes([bytes[21], bytes[22], bytes[23], bytes[24]]);
            let w = (bits & 0x3FFF) + 1;
            let h = ((bits >> 14) & 0x3FFF) + 1;
            (w, h)
        }
        b"VP8 " if bytes[23] == 0x9D && bytes[24] == 0x01 && bytes[25] == 0x2A => {
            let w = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3FFF) as u32;
            let h = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3FFF) as u32;
            (w, h)
        }
        _ => (0, 0),
    }
}

/// 从 ICO 字节头读取最大图标帧尺寸。
fn read_ico_dimensions(bytes: &[u8]) -> (u32, u32) {
    if bytes.len() < 22 || bytes[0] != 0 || bytes[1] != 0 || bytes[2] != 1 || bytes[3] != 0 {
        return (0, 0);
    }
    let count = u16::from_le_bytes([bytes[4], bytes[5]]) as usize;
    let mut best = (0u32, 0u32);
    for idx in 0..count {
        let base = 6 + idx * 16;
        if base + 2 > bytes.len() {
            break;
        }
        let w = if bytes[base] == 0 { 256 } else { bytes[base] as u32 };
        let h = if bytes[base + 1] == 0 { 256 } else { bytes[base + 1] as u32 };
        if w * h > best.0 * best.1 {
            best = (w, h);
        }
    }
    best
}

/// 统一读取常见图片格式的原始像素宽高（PNG/JPEG/WebP/GIF/BMP/ICO）。
pub fn read_image_dimensions(mime: &str, bytes: &[u8]) -> (u32, u32) {
    match mime {
        "image/png" => read_png_dimensions(bytes),
        "image/jpeg" => read_jpeg_dimensions(bytes),
        "image/webp" => read_webp_dimensions(bytes),
        "image/gif" => read_gif_dimensions(bytes),
        "image/bmp" => read_bmp_dimensions(bytes),
        "image/x-icon" => read_ico_dimensions(bytes),
        _ => (0, 0),
    }
}

/// 是否为 UNC 网络路径或设备命名空间路径（`\\server\share`、`//server/share`、`\\?\UNC\…`、`\\.\…`）。
/// 本地盘符路径与 `\\?\C:\…` 扩展长度本地路径不在此列。
fn is_unc_or_device_path(raw: &str) -> bool {
    let normalized = raw.trim().replace('/', "\\");
    if !normalized.starts_with(r"\\") {
        return false;
    }
    let Some(rest) = normalized.strip_prefix(r"\\?\") else {
        // `\\server\share` 与 `\\.\` 设备路径
        return true;
    };
    let bytes = rest.as_bytes();
    let is_local_drive = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
    !is_local_drive
}

fn load_pin_from_file(path_str: &str) -> Result<StoredPinImage, String> {
    // 访问 UNC 路径会让系统自动向远端发起 SMB 认证并泄露 NTLM 凭据哈希，贴图只接受本地文件。
    if is_unc_or_device_path(path_str) {
        return Err("出于安全考虑，贴图浮窗不支持网络共享（UNC）路径，请先复制到本地".into());
    }
    let path = Path::new(path_str.trim());
    if !path.is_file() {
        return Err("图片文件不存在或无法读取".into());
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        _ => return Err("暂不支持该格式图片的贴图浮窗".into()),
    };
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|_| "无法打开图片文件")?
        .take(PIN_IMAGE_FILE_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "图片读取失败")?;
    if bytes.len() as u64 > PIN_IMAGE_FILE_LIMIT {
        return Err("图片超过 16 MiB，暂不支持贴图".into());
    }
    let (width, height) = read_image_dimensions(mime, &bytes);
    let png_bytes = if mime == "image/png" {
        Some(bytes.clone())
    } else {
        None
    };
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    Ok(StoredPinImage {
        data_uri: format!("data:{mime};base64,{}", STANDARD.encode(&bytes)),
        width,
        height,
        name: if name.is_empty() { "贴图".into() } else { name },
        png_bytes,
    })
}

fn load_pin_payload(
    app: &AppHandle,
    source: &str,
    id: Option<&str>,
    path: Option<&str>,
) -> Result<StoredPinImage, String> {
    let state = app.state::<AppState>();
    match source {
        "clipboard" => {
            let bytes = if let Some(clip_id) = id.map(str::trim).filter(|s| !s.is_empty()) {
                crate::clipboard_service::read_clipboard_image_bytes(&state, clip_id)?
            } else {
                crate::clipboard_service::read_latest_clipboard_image_bytes(&state)?
            };
            let (width, height) = read_png_dimensions(&bytes);
            let data_uri = format!("data:image/png;base64,{}", STANDARD.encode(&bytes));
            Ok(StoredPinImage {
                data_uri,
                width,
                height,
                name: "剪贴板贴图".into(),
                png_bytes: Some(bytes),
            })
        }
        "latest" => {
            let bytes = crate::clipboard_service::read_latest_clipboard_image_bytes(&state)?;
            let (width, height) = read_png_dimensions(&bytes);
            let data_uri = format!("data:image/png;base64,{}", STANDARD.encode(&bytes));
            Ok(StoredPinImage {
                data_uri,
                width,
                height,
                name: "截屏贴图".into(),
                png_bytes: Some(bytes),
            })
        }
        "file" => {
            let file_path = path.ok_or_else(|| "缺少图片文件路径".to_string())?;
            load_pin_from_file(file_path)
        }
        "shelf" => {
            let item_id = id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "缺少中转站文件编号".to_string())?;
            let paths = crate::file_shelf::selected_paths(&state, &[item_id.to_string()])?;
            load_pin_from_file(&paths[0])
        }
        _ => Err("未知贴图来源".into()),
    }
}

/// 打开一枚独立的无边框置顶贴图浮窗（支持多开：`pin-image-1`, `pin-image-2`...）。
#[tauri::command]
pub async fn open_pin_image(
    app: AppHandle,
    source: Option<String>,
    id: Option<String>,
    path: Option<String>,
) -> Result<String, String> {
    let src = source.unwrap_or_else(|| "latest".into());
    let app_for_load = app.clone();
    let payload = tauri::async_runtime::spawn_blocking(move || {
        load_pin_payload(&app_for_load, &src, id.as_deref(), path.as_deref())
    })
    .await
    .map_err(|_| "贴图加载任务中断".to_string())??;

    let seq = NEXT_PIN_IMAGE_ID.fetch_add(1, Ordering::Relaxed);
    let label = format!("{PIN_IMAGE_LABEL_PREFIX}{seq}");

    let scale = app
        .get_webview_window(windows::BAR)
        .and_then(|w| w.scale_factor().ok())
        .unwrap_or(1.0);
    let work = windows::work_area(&app).unwrap_or((0, 0, 1920, 1040));
    let (win_w, win_h) = compute_initial_pin_size(payload.width, payload.height, work.2, work.3, scale);
    let (pos_x, pos_y) = compute_staggered_pin_position(win_w, win_h, work, scale, seq);

    app.state::<PinImageState>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(label.clone(), payload);

    if let Err(error) = crate::windows::ensure_not_main_thread_for_webview_build(&label) {
        forget(&app, &label);
        return Err(error);
    }
    let window = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
        .title("贴图 · DesktopHub Lite")
        .additional_browser_args(crate::windows::WEBVIEW2_BROWSER_ARGS)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .shadow(false)
        .resizable(false)
        .inner_size(win_w, win_h)
        .focused(true)
        .visible(false)
        .build()
        .map_err(|error| {
            forget(&app, &label);
            format!("无法创建贴图浮窗：{error}")
        })?;
    crate::windows::apply_low_memory_target(&window);
    crate::windows::disable_webview_default_context_menus(&window);
    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    #[cfg(windows)]
    {
        crate::windows::disable_transparent_window_dwm_frame(&window);
        crate::windows::install_transparent_popup_guard(&window, false);
    }

    // 显示前先同步会议/录屏隐身状态，杜绝共享屏幕时首帧泄露。
    if let Err(error) = crate::capture_privacy::sync_new_window(&app, &window) {
        crate::log_warn!("贴图浮窗同步屏幕共享隐藏失败，已中止显示：{error}");
        forget(&app, &label);
        let _ = window.hide();
        let _ = window.destroy();
        return Err(format!("无法同步屏幕共享隐藏状态，已取消贴图：{error}"));
    }

    let _ = window.set_position(tauri::Position::Physical(PhysicalPosition::new(
        pos_x, pos_y,
    )));
    window.show().map_err(|error| {
        forget(&app, &label);
        let _ = window.destroy();
        format!("无法显示贴图浮窗：{error}")
    })?;
    let _ = window.set_focus();
    Ok(label)
}

/// 原子更新贴图浮窗位置与物理尺寸（单次 Win32 SetWindowPos，杜绝 setSize+setPosition 分离造成的黑角撕裂）。
#[tauri::command]
pub fn set_pin_window_bounds(
    window: WebviewWindow,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
) -> Result<(), String> {
    if !is_pin_image_label(window.label()) {
        return Err("当前窗口不是贴图浮窗".into());
    }
    let safe_w = width.max(64);
    let safe_h = height.max(64);
    #[cfg(windows)]
    {
        use ::windows::Win32::Foundation::HWND;
        use ::windows::Win32::UI::WindowsAndMessaging::{
            SetWindowPos, SWP_NOACTIVATE, SWP_NOZORDER,
        };
        let raw_hwnd = window.hwnd().map_err(|_| "无法获取贴图窗口句柄".to_string())?;
        let hwnd = HWND(raw_hwnd.0);
        unsafe {
            SetWindowPos(
                hwnd,
                None,
                x,
                y,
                safe_w,
                safe_h,
                SWP_NOZORDER | SWP_NOACTIVATE,
            )
            .map_err(|_| "无法原子更新贴图窗口尺寸与位置".to_string())?;
        }
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        let _ = (x, y, safe_w, safe_h);
        Ok(())
    }
}

/// 读取当前贴图浮窗对应的图片数据与尺寸。
#[tauri::command]
pub fn get_pin_image_content(
    state: State<'_, PinImageState>,
    window: WebviewWindow,
) -> Result<PinImageContent, String> {
    if !is_pin_image_label(window.label()) {
        return Err("当前窗口不是贴图浮窗".into());
    }
    let guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
    let stored = guard
        .get(window.label())
        .ok_or_else(|| "贴图内容已释放，请重新贴图".to_string())?;
    Ok(PinImageContent {
        data_uri: stored.data_uri.clone(),
        width: stored.width,
        height: stored.height,
        name: stored.name.clone(),
        has_png_bytes: stored.png_bytes.is_some(),
    })
}

/// 解码并校验前端通过 Canvas 转换回传的 PNG Base64 字节（兼容带 data URI 前缀或纯 Base64）。
fn decode_uploaded_png_base64(png_base64: &str) -> Result<Vec<u8>, String> {
    const MAX_PNG_BYTES: usize = 32 * 1024 * 1024;
    let raw = png_base64
        .trim()
        .strip_prefix("data:image/png;base64,")
        .unwrap_or(png_base64.trim());
    if raw.is_empty() {
        return Err("图片转换数据为空，无法写入剪贴板".into());
    }
    let decoded = STANDARD
        .decode(raw)
        .map_err(|_| "图片转换数据损坏，无法写入剪贴板".to_string())?;
    if decoded.len() > MAX_PNG_BYTES {
        return Err("转换后的 PNG 图片体积过大，无法写入剪贴板".into());
    }
    const PNG_SIG: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    if decoded.len() < 8 || decoded[..8] != PNG_SIG {
        return Err("无效的 PNG 图片数据".into());
    }
    Ok(decoded)
}

/// 将当前贴图浮窗内的图片复制回系统剪贴板（不重复触发「已截屏」瞬态提示）。
/// 若原始文件为 JPG/WebP/BMP/GIF 等非 PNG 格式，支持接收前端 Canvas 转码后的 `png_base64` 并缓存复用。
#[tauri::command]
pub fn copy_pin_image(
    state: State<'_, PinImageState>,
    window: WebviewWindow,
    png_base64: Option<String>,
) -> Result<(), String> {
    if !is_pin_image_label(window.label()) {
        return Err("当前窗口不是贴图浮窗".into());
    }
    let cached = {
        let guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
        let stored = guard
            .get(window.label())
            .ok_or_else(|| "贴图内容已释放，请重新贴图".to_string())?;
        stored.png_bytes.clone()
    };
    let png_bytes = match cached {
        Some(bytes) => bytes,
        None => {
            let uploaded = png_base64
                .as_deref()
                .ok_or_else(|| "请等待图片解码完成后再复制到剪贴板".to_string())?;
            let decoded = decode_uploaded_png_base64(uploaded)?;
            let mut guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(stored) = guard.get_mut(window.label()) {
                stored.png_bytes = Some(decoded.clone());
            }
            decoded
        }
    };
    crate::clipboard_service::write_png_bytes_to_clipboard(&png_bytes)
}

/// 窗口销毁时清理贴图缓存，避免大图片常驻内存。
pub fn forget(app: &AppHandle, label: &str) {
    if !is_pin_image_label(label) {
        return;
    }
    if let Some(state) = app.try_state::<PinImageState>() {
        state
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(label);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pin_image_label_matcher_accepts_only_prefix() {
        assert!(is_pin_image_label("pin-image-1"));
        assert!(is_pin_image_label("pin-image-99"));
        assert!(!is_pin_image_label("pin-image"));
        assert!(!is_pin_image_label("quick-look-1"));
        assert!(!is_pin_image_label("bar"));
    }

    #[test]
    fn compute_initial_pin_size_respects_aspect_ratio_dpi_and_bounds() {
        // 150% DPI 下 900×600 截图 → 逻辑 600×400 + 16px 留白
        let (w, h) = compute_initial_pin_size(900, 600, 2880, 1620, 1.5);
        assert_eq!((w, h), (616.0, 416.0));

        // 超大 4K 截图按工作区 72% 等比缩放，不越界
        let (bw, bh) = compute_initial_pin_size(3840, 2160, 1920, 1040, 1.0);
        assert!(bw <= 1920.0 * 0.72 + 1.0);
        assert!(bh <= 1040.0 * 0.72 + 1.0);
        let ratio = (bw - PIN_IMAGE_FRAME_PADDING) / (bh - PIN_IMAGE_FRAME_PADDING);
        assert!((ratio - 16.0 / 9.0).abs() < 0.02);

        // 极小截图保底尺寸，保证工具条可见
        let (sw, sh) = compute_initial_pin_size(40, 40, 1920, 1080, 1.0);
        assert_eq!(sw, PIN_IMAGE_MIN_WIDTH + PIN_IMAGE_FRAME_PADDING);
        assert_eq!(sh, PIN_IMAGE_MIN_HEIGHT + PIN_IMAGE_FRAME_PADDING);
    }

    #[test]
    fn compute_staggered_pin_position_staggers_and_clamps() {
        let p1 = compute_staggered_pin_position(400.0, 300.0, (0, 0, 1920, 1040), 1.0, 1);
        let p2 = compute_staggered_pin_position(400.0, 300.0, (0, 0, 1920, 1040), 1.0, 2);
        assert_eq!(p2.0 - p1.0, 28);
        assert_eq!(p2.1 - p1.1, 28);

        // 副屏负坐标下仍保持在工作区内
        let p_neg = compute_staggered_pin_position(600.0, 400.0, (-1920, 0, 1920, 1080), 1.0, 3);
        assert!(p_neg.0 >= -1920 && p_neg.0 + 600 <= 0);
        assert!(p_neg.1 >= 0 && p_neg.1 + 400 <= 1080);
    }

    #[test]
    fn read_image_dimensions_supports_non_png_headers() {
        // GIF89a 320x240
        let gif = [
            b'G', b'I', b'F', b'8', b'9', b'a', 0x40, 0x01, 0xF0, 0x00, 0x00,
        ];
        assert_eq!(read_image_dimensions("image/gif", &gif), (320, 240));

        // BMP (BITMAPINFOHEADER) 640x480（负高表示 top-down）
        let mut bmp = vec![0u8; 26];
        bmp[0..2].copy_from_slice(b"BM");
        bmp[14..18].copy_from_slice(&40u32.to_le_bytes());
        bmp[18..22].copy_from_slice(&640i32.to_le_bytes());
        bmp[22..26].copy_from_slice(&(-480i32).to_le_bytes());
        assert_eq!(read_image_dimensions("image/bmp", &bmp), (640, 480));

        // JPEG SOF0 1280x720
        let jpeg: Vec<u8> = vec![
            0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x00, 0x00, 0xFF, 0xC0, 0x00, 0x0B, 0x08, 0x02,
            0xD0, 0x05, 0x00, 0x01, 0x01, 0x11, 0x00, 0xFF, 0xD9,
        ];
        assert_eq!(read_image_dimensions("image/jpeg", &jpeg), (1280, 720));

        // WebP VP8X 800x600（24-bit little-endian 存 width-1, height-1）
        let mut webp = vec![0u8; 30];
        webp[0..4].copy_from_slice(b"RIFF");
        webp[8..16].copy_from_slice(b"WEBPVP8X");
        let wm1 = 799u32.to_le_bytes();
        let hm1 = 599u32.to_le_bytes();
        webp[24..27].copy_from_slice(&wm1[0..3]);
        webp[27..30].copy_from_slice(&hm1[0..3]);
        assert_eq!(read_image_dimensions("image/webp", &webp), (800, 600));
    }

    #[test]
    fn decode_uploaded_png_base64_validates_signature() {
        let fake_png = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00];
        let data_uri = format!("data:image/png;base64,{}", STANDARD.encode(fake_png));
        assert_eq!(decode_uploaded_png_base64(&data_uri).unwrap(), fake_png);
        assert!(decode_uploaded_png_base64("data:image/png;base64,bm90LXBuZw==").is_err());
    }

    #[test]
    fn unc_and_device_paths_are_rejected_but_local_paths_are_not() {
        for unc in [
            r"\\server\share\a.png",
            "//server/share/a.png",
            r"  \\192.168.1.2\pub\a.png",
            r"\\?\UNC\server\share\a.png",
            r"\\?\unc\server\share\a.png",
            r"\\.\pipe\x",
            r"\\?\Volume{00000000-0000-0000-0000-000000000000}\a.png",
        ] {
            assert!(is_unc_or_device_path(unc), "{unc} 应被拒绝");
        }
        for local in [r"C:\Users\Tester\Pictures\a.png", "D:/图片/截图 1.png", r"\\?\C:\very\long\a.png", "relative.png"] {
            assert!(!is_unc_or_device_path(local), "{local} 不应被拒绝");
        }
        let error = load_pin_from_file(r"\\server\share\a.png").err().unwrap();
        assert!(error.contains("UNC"));
    }
}
