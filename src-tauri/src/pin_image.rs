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

fn load_pin_from_file(path_str: &str) -> Result<StoredPinImage, String> {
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
    let (width, height) = if mime == "image/png" {
        read_png_dimensions(&bytes)
    } else {
        (0, 0)
    };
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

    let window = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
        .title("贴图 · DesktopHub Lite")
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
    })
}

/// 将当前贴图浮窗内的图片复制回系统剪贴板（不重复触发「已截屏」瞬态提示）。
#[tauri::command]
pub fn copy_pin_image(
    state: State<'_, PinImageState>,
    window: WebviewWindow,
) -> Result<(), String> {
    if !is_pin_image_label(window.label()) {
        return Err("当前窗口不是贴图浮窗".into());
    }
    let png_bytes = {
        let guard = state.0.lock().unwrap_or_else(|e| e.into_inner());
        let stored = guard
            .get(window.label())
            .ok_or_else(|| "贴图内容已释放，请重新贴图".to_string())?;
        stored
            .png_bytes
            .clone()
            .ok_or_else(|| "当前图片格式暂不支持直接写入剪贴板".to_string())?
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
}
