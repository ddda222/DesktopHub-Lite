use crate::{
    clipboard::{
        cleanup_unreferenced_images, is_managed_png, ClipboardEntry, ClipboardIndex,
        DEFAULT_HISTORY_LIMIT, INDEX_FILE, MAX_HISTORY_LIMIT, MIN_HISTORY_LIMIT,
    },
    AppState,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::HashSet,
    fs,
    io::Cursor,
    sync::atomic::{AtomicIsize, AtomicU32, AtomicU64, Ordering},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State};

static SELF_SEQUENCE: AtomicU32 = AtomicU32::new(0);
#[cfg(windows)]
static CLIPBOARD_WATCH_HWND: AtomicIsize = AtomicIsize::new(0);

#[link(name = "user32")]
unsafe extern "system" {
    fn GetClipboardSequenceNumber() -> u32;
    #[cfg(windows)]
    fn AddClipboardFormatListener(hwnd: windows::Win32::Foundation::HWND) -> windows::core::BOOL;
    #[cfg(windows)]
    fn RemoveClipboardFormatListener(hwnd: windows::Win32::Foundation::HWND) -> windows::core::BOOL;
    #[cfg(windows)]
    fn IsClipboardFormatAvailable(format: u32) -> i32;
}

/// 零拷贝检测系统剪贴板当前是否包含图片格式（仅在关闭历史图片捕获时用于触发轻量回执）。
fn clipboard_has_image_format() -> bool {
    #[cfg(windows)]
    {
        const CF_BITMAP: u32 = 2;
        const CF_DIB: u32 = 8;
        const CF_DIBV5: u32 = 17;
        unsafe {
            IsClipboardFormatAvailable(CF_DIB) != 0
                || IsClipboardFormatAvailable(CF_DIBV5) != 0
                || IsClipboardFormatAvailable(CF_BITMAP) != 0
        }
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// 判定剪贴板捕获或持久化出错时是否应当安排短延迟重试。
pub fn should_retry_clipboard_error(failures: u8, max_failures: u8, message: &str) -> bool {
    failures < max_failures && !message.contains("限制") && !message.contains("32 MiB")
}

/// 请求剪贴板消息泵线程退出（供应用退出路径调用）。
pub fn shutdown() {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};
        let raw = CLIPBOARD_WATCH_HWND.load(Ordering::SeqCst);
        if raw != 0 {
            unsafe {
                let _ = PostMessageW(Some(HWND(raw as _)), WM_CLOSE, WPARAM(0), LPARAM(0));
            }
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardStatus {
    groups: Vec<String>,
    paused: bool,
    capture_images: bool,
    history_limit: Option<usize>,
    default_history_limit: usize,
}
pub const QUICK_IMAGE_OCR_EVENT: &str = "island-quick-image-ocr";
pub const COPY_FEEDBACK_EVENT: &str = "island-copy-feedback";

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CopyFeedbackEvent {
    pub char_count: usize,
    pub is_url: bool,
    pub preview: String,
}

/// 构造文本复制微回执载荷：折叠空白、截断超短预览（<= 16 字），绝不泄露长段敏感全文。
pub fn build_copy_feedback_event(text: &str) -> CopyFeedbackEvent {
    let trimmed = text.trim();
    let char_count = trimmed.chars().count();
    let is_url = trimmed.starts_with("http://") || trimmed.starts_with("https://");
    let collapsed = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");
    let preview = if collapsed.chars().count() > 16 {
        let head: String = collapsed.chars().take(16).collect();
        format!("{head}…")
    } else {
        collapsed
    };
    CopyFeedbackEvent {
        char_count,
        is_url,
        preview,
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickImageOcrEvent {
    pub clip_id: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

pub fn changed(app: &AppHandle) {
    crate::windows::emit_to_visible(
        app,
        &[
            crate::windows::BAR,
            crate::windows::SETTINGS,
            crate::windows::POP,
            crate::windows::TRANSLATION,
            crate::windows::CLIPBOARD_POPUP,
        ],
        "clipboard-changed",
        &(),
    );
}
fn copied(app: &AppHandle, text: Option<&str>) {
    if let Some(raw) = text.filter(|s| !s.trim().is_empty()) {
        let payload = build_copy_feedback_event(raw);
        let _ = app.emit_to(crate::windows::BAR, COPY_FEEDBACK_EVENT, &payload);
        return;
    }
    // 无正文时回退轻量通用反馈
    let _ = app.emit_to(crate::windows::BAR, "island-feedback", "copied");
}
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
const IMAGE_DIR: &str = "clipboard-images";

fn image_directory(state: &AppState) -> Result<std::path::PathBuf, String> {
    let dir = state.store.root().join(IMAGE_DIR);
    match fs::symlink_metadata(&dir) {
        Ok(info) if !info.file_type().is_dir() => return Err("图片目录不是普通目录".into()),
        #[cfg(windows)]
        Ok(info)
            if {
                use std::os::windows::fs::MetadataExt;
                info.file_attributes() & 0x400 != 0 // 拒绝目录联接等重解析点。
            } =>
        {
            return Err("图片目录不能是链接".into())
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("图片目录不可访问".into()),
    }
    Ok(dir)
}

fn image_path(entry: &ClipboardEntry, state: &AppState) -> Result<std::path::PathBuf, String> {
    let name = entry
        .image_file
        .as_deref()
        .and_then(|path| path.strip_prefix("clipboard-images/"))
        .filter(|name| is_managed_png(name))
        .ok_or("图片路径无效")?;
    let path = image_directory(state)?.join(name);
    if let Ok(info) = fs::symlink_metadata(&path) {
        if !info.file_type().is_file() {
            return Err("图片不是普通文件".into());
        }
    }
    Ok(path)
}

// 保留当前索引及刚轮换出来的备份所引用的图片；更早的孤立图片
// 在下一次成功写入后回收。失败时不删除任何现存引用。
pub(crate) fn commit_index(
    state: &AppState,
    index: &mut ClipboardIndex,
    next: ClipboardIndex,
) -> Result<(), String> {
    let bytes = serialize_index(&next)?;
    commit_index_bytes(state, index, next, &bytes)
}

/// 剪贴板索引修订号：所有持锁改写索引的路径（均经 `commit_index_bytes`）都会递增，
/// 供复制捕获线程在锁外完成记录合并与序列化后，回锁时乐观校验快照是否仍是最新。
static INDEX_REVISION: AtomicU64 = AtomicU64::new(0);

/// 索引条目可达数千条，统一用紧凑 JSON 落盘，减少每次复制的序列化与写盘量。
fn serialize_index(index: &ClipboardIndex) -> Result<Vec<u8>, String> {
    serde_json::to_vec(index).map_err(|e| e.to_string())
}

fn commit_index_bytes(
    state: &AppState,
    index: &mut ClipboardIndex,
    next: ClipboardIndex,
    bytes: &[u8],
) -> Result<(), String> {
    state.store.write_bytes(INDEX_FILE, bytes)?;
    if let Ok(dir) = image_directory(state) {
        cleanup_unreferenced_images(&dir, index, &next);
    }
    *index = next;
    INDEX_REVISION.fetch_add(1, Ordering::SeqCst);
    Ok(())
}

/// 把一条新捕获的记录写入索引。
///
/// 锁内只取快照（克隆当前索引）与最终的原子落盘/替换；记录合并、历史裁剪、图片写盘与
/// JSON 序列化都在锁外完成。回锁时若修订号已变（期间有删除、改分组、暂停等提交），
/// 丢弃本次结果按最新索引重做；连续冲突时退回全程持锁的旧流程，保证不丢记录。
/// 每次成功提交都已同步落盘，不引入延迟写。
fn record_captured_entry(
    state: &AppState,
    entry: ClipboardEntry,
    image: Option<Vec<u8>>,
) -> Result<bool, String> {
    const OPTIMISTIC_ATTEMPTS: usize = 3;
    for _ in 0..OPTIMISTIC_ATTEMPTS {
        let (snapshot, revision) = {
            let index = state.clipboard.lock().unwrap_or_else(|e| e.into_inner());
            if index.paused || (image.is_some() && !index.capture_images) {
                return Ok(false);
            }
            (index.clone(), INDEX_REVISION.load(Ordering::SeqCst))
        };
        // 图片按内容摘要命名且已存在即跳过，重试时重复调用是幂等的；若期间被并发提交的
        // 孤图回收删掉，修订号必然已变，下一轮会重新写入。
        if let Some(bytes) = image.as_deref() {
            save_image(state, &entry, bytes)?;
        }
        let mut next = snapshot;
        next.record(entry.clone());
        let bytes = serialize_index(&next)?;
        let mut index = state.clipboard.lock().unwrap_or_else(|e| e.into_inner());
        if INDEX_REVISION.load(Ordering::SeqCst) != revision {
            continue;
        }
        commit_index_bytes(state, &mut index, next, &bytes)?;
        return Ok(true);
    }
    let mut index = state.clipboard.lock().unwrap_or_else(|e| e.into_inner());
    if index.paused || (image.is_some() && !index.capture_images) {
        return Ok(false);
    }
    if let Some(bytes) = image.as_deref() {
        save_image(state, &entry, bytes)?;
    }
    let mut next = index.clone();
    next.record(entry);
    commit_index(state, &mut index, next)?;
    Ok(true)
}

fn save_image(state: &AppState, entry: &ClipboardEntry, bytes: &[u8]) -> Result<(), String> {
    let path = image_path(entry, state)?;
    if path.exists() {
        return Ok(());
    }
    let dir = image_directory(state)?;
    fs::create_dir_all(&dir).map_err(|_| "无法创建图片目录")?;
    let temporary = path.with_extension("tmp");
    // create_new 避免覆盖残留文件或跟随被放入目录的链接。
    if let Ok(info) = fs::symlink_metadata(&temporary) {
        if !info.file_type().is_file() {
            return Err("图片暂存路径无效".into());
        }
        fs::remove_file(&temporary).map_err(|_| "无法清理图片暂存文件")?;
    }
    use std::io::Write;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|_| "无法暂存图片")?;
    if file
        .write_all(bytes)
        .and_then(|_| file.sync_all())
        .is_err()
    {
        drop(file);
        let _ = fs::remove_file(&temporary);
        return Err("图片保存失败".into());
    }
    drop(file);
    fs::rename(&temporary, path).map_err(|_| "图片保存失败".into())
}
fn encode_image(image: &arboard::ImageData<'_>) -> Result<Vec<u8>, String> {
    if image.width == 0
        || image.height == 0
        || image.width > 16384
        || image.height > 16384
        || image.width.saturating_mul(image.height) > 25_000_000
    {
        return Err("图片尺寸超过限制".into());
    }
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, image.width as u32, image.height as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder
            .write_header()
            .map_err(|_| "图片编码失败")?
            .write_image_data(&image.bytes)
            .map_err(|_| "图片编码失败")?;
    }
    if bytes.len() > 32 * 1024 * 1024 {
        return Err("图片超过 32 MiB".into());
    }
    Ok(bytes)
}
fn write_text(text: &str) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|_| "无法访问系统剪贴板")?;
    clipboard
        .set_text(text)
        .map_err(|_| "剪贴板被占用，请重试")?;
    SELF_SEQUENCE.store(unsafe { GetClipboardSequenceNumber() }, Ordering::SeqCst);
    Ok(())
}

/// 将纯文本写入系统剪贴板，并通知灵动岛展示“已复制”反馈（不自动粘贴或发送）。
pub(crate) fn copy_plain_text(app: &AppHandle, text: &str) -> Result<(), String> {
    write_text(text)?;
    copied(app, Some(text));
    Ok(())
}

/// 静默写入系统剪贴板（仍更新 `SELF_SEQUENCE` 防止剪贴板监听重复采集），
/// 供验证码直拷等由调用方自行展示专属回执的场景使用。
pub(crate) fn copy_plain_text_silent(text: &str) -> Result<(), String> {
    write_text(text)
}

/// 按需读取当前系统剪贴板中的纯文本；若剪贴板为空、非文本或暂不可访问则返回 None。
pub(crate) fn read_current_text() -> Option<String> {
    let mut clipboard = arboard::Clipboard::new().ok()?;
    clipboard.get_text().ok()
}
/// 单次剪贴板变化处理逻辑：返回 `true` 表示遭遇临时竞争/失败且尚未达到放弃阈值，需要短延迟重试。
fn process_clipboard_change(app: &AppHandle, sequence: &mut u32, failures: &mut u8) -> bool {
    if !app.state::<AppState>().running.load(Ordering::Relaxed) {
        return false;
    }
    let current = unsafe { GetClipboardSequenceNumber() };
    if current == 0 || current == *sequence {
        return false;
    }
    let state = app.state::<AppState>();
    let (paused, capture_images) = {
        let index = state.clipboard.lock().unwrap_or_else(|e| e.into_inner());
        (index.paused, index.capture_images)
    };
    if paused || current == SELF_SEQUENCE.load(Ordering::SeqCst) {
        *sequence = current;
        *failures = 0;
        return false;
    }
    let captured = (|| -> Result<Option<(ClipboardEntry, Option<Vec<u8>>)>, String> {
        let mut source = arboard::Clipboard::new().map_err(|_| "剪贴板暂时不可访问")?;
        let timestamp = now();
        if capture_images {
            if let Ok(image) = source.get_image() {
                let bytes = encode_image(&image)?;
                let hash = format!("{:x}", Sha256::digest(&bytes));
                return Ok(Some((
                    ClipboardEntry {
                        id: format!("image-{hash}"),
                        kind: "image".into(),
                        text: None,
                        image_file: Some(format!("clipboard-images/{hash}.png")),
                        group: "未分组".into(),
                        copied_at: timestamp,
                        width: Some(image.width as u32),
                        height: Some(image.height as u32),
                        hash,
                        favorite: false,
                        note: String::new(),
                    },
                    Some(bytes),
                )));
            }
        }
        if let Ok(text) = source.get_text() {
            if text.is_empty() || text.chars().count() > 1_000_000 {
                return Ok(None);
            }
            let hash = format!("{:x}", Sha256::digest(text.as_bytes()));
            return Ok(Some((
                ClipboardEntry {
                    id: format!("text-{hash}"),
                    kind: "text".into(),
                    text: Some(text),
                    image_file: None,
                    group: "未分组".into(),
                    copied_at: timestamp,
                    width: None,
                    height: None,
                    hash,
                    favorite: false,
                    note: String::new(),
                },
                None,
            )));
        }
        Ok(None)
    })();
    if unsafe { GetClipboardSequenceNumber() } != current {
        // 读取途中用户再次复制，安排短暂重试以捕获最新内容。
        return true;
    }
    match captured {
        Ok(Some((entry, image))) => {
            let image_event = if entry.kind == "image" {
                Some(QuickImageOcrEvent {
                    clip_id: entry.id.clone(),
                    width: entry.width,
                    height: entry.height,
                })
            } else {
                None
            };
            let text_preview_source = if entry.kind == "text" {
                entry.text.clone()
            } else {
                None
            };
            let result = record_captured_entry(&state, entry, image);
            match result {
                Ok(recorded) => {
                    *sequence = current;
                    *failures = 0;
                    if recorded {
                        changed(app);
                        if let Some(payload) = image_event {
                            let _ = app.emit_to(
                                crate::windows::BAR,
                                QUICK_IMAGE_OCR_EVENT,
                                &payload,
                            );
                        } else {
                            copied(app, text_preview_source.as_deref());
                        }
                    }
                    false
                }
                Err(_) => {
                    *failures = failures.saturating_add(1);
                    if !should_retry_clipboard_error(*failures, 3, "") {
                        *sequence = current;
                        *failures = 0;
                        crate::windows::emit_to_existing(
                            app,
                            &[crate::windows::BAR],
                            "clipboard-notice",
                            "剪贴板历史保存失败，请检查数据目录",
                        );
                        false
                    } else {
                        true
                    }
                }
            }
        }
        Ok(None) => {
            *sequence = current;
            *failures = 0;
            // 关闭图片历史记录时仍给出轻量「已复制」回执，不拷贝像素也不落盘。
            if !capture_images && clipboard_has_image_format() {
                copied(app, None);
            }
            false
        }
        Err(message) => {
            *failures = failures.saturating_add(1);
            if !should_retry_clipboard_error(*failures, 6, &message) {
                *sequence = current;
                *failures = 0;
                crate::windows::emit_to_existing(
                    app,
                    &[crate::windows::BAR],
                    "clipboard-notice",
                    message.as_str(),
                );
                false
            } else {
                true
            }
        }
    }
}

/// 低频轮询兜底（仅在非 Windows 或 `AddClipboardFormatListener` 注册失败的极端环境下启用）。
fn run_polling_fallback(app: AppHandle) {
    let mut sequence = unsafe { GetClipboardSequenceNumber() };
    let mut failures = 0u8;
    while app.state::<AppState>().running.load(Ordering::Relaxed) {
        let retry = process_clipboard_change(&app, &mut sequence, &mut failures);
        let delay_ms = if retry { 180 } else { 1000 };
        std::thread::sleep(Duration::from_millis(delay_ms));
    }
}

#[cfg(windows)]
mod win_watch {
    use super::*;
    use std::cell::RefCell;
    use windows::core::w;
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW, KillTimer,
        RegisterClassW, SetTimer, TranslateMessage, HWND_MESSAGE, MSG, WINDOW_EX_STYLE,
        WINDOW_STYLE, WM_CLIPBOARDUPDATE, WM_CLOSE, WM_DESTROY, WM_TIMER, WNDCLASSW,
    };

    const RETRY_TIMER_ID: usize = 1;
    const RETRY_DELAY_MS: u32 = 120;

    struct WatchContext {
        app: AppHandle,
        sequence: u32,
        failures: u8,
    }

    thread_local! {
        static WATCH_CTX: RefCell<Option<WatchContext>> = const { RefCell::new(None) };
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_CLIPBOARDUPDATE => {
                let _ = KillTimer(Some(hwnd), RETRY_TIMER_ID);
                let (retry, running) = WATCH_CTX.with(|cell| {
                    let Ok(mut borrow) = cell.try_borrow_mut() else {
                        // 极端回调重入时跳过本轮并保留消息窗存活。
                        return (false, true);
                    };
                    let Some(ctx) = borrow.as_mut() else {
                        return (false, false);
                    };
                    let retry = process_clipboard_change(&ctx.app, &mut ctx.sequence, &mut ctx.failures);
                    let running = ctx.app.state::<AppState>().running.load(Ordering::Relaxed);
                    (retry, running)
                });
                if !running {
                    let _ = DestroyWindow(hwnd);
                } else if retry {
                    let _ = SetTimer(Some(hwnd), RETRY_TIMER_ID, RETRY_DELAY_MS, None);
                }
                LRESULT(0)
            }
            WM_TIMER if wparam.0 == RETRY_TIMER_ID => {
                let _ = KillTimer(Some(hwnd), RETRY_TIMER_ID);
                let (retry, running) = WATCH_CTX.with(|cell| {
                    let Ok(mut borrow) = cell.try_borrow_mut() else {
                        return (false, true);
                    };
                    let Some(ctx) = borrow.as_mut() else {
                        return (false, false);
                    };
                    let retry = process_clipboard_change(&ctx.app, &mut ctx.sequence, &mut ctx.failures);
                    let running = ctx.app.state::<AppState>().running.load(Ordering::Relaxed);
                    (retry, running)
                });
                if !running {
                    let _ = DestroyWindow(hwnd);
                } else if retry {
                    let _ = SetTimer(Some(hwnd), RETRY_TIMER_ID, RETRY_DELAY_MS, None);
                }
                LRESULT(0)
            }
            WM_CLOSE => {
                let _ = DestroyWindow(hwnd);
                LRESULT(0)
            }
            WM_DESTROY => {
                let _ = KillTimer(Some(hwnd), RETRY_TIMER_ID);
                windows::Win32::UI::WindowsAndMessaging::PostQuitMessage(0);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    pub fn run(app: AppHandle) {
        let hinstance = unsafe { GetModuleHandleW(None) }.unwrap_or_default();
        let class_name = w!("DesktopHubLiteClipboardWatcher");
        let wc = WNDCLASSW {
            lpfnWndProc: Some(wnd_proc),
            hInstance: hinstance.into(),
            lpszClassName: class_name,
            ..Default::default()
        };
        unsafe {
            // 若同进程重复注册返回 0（如类已存在），后续 CreateWindowExW 仍可成功复用。
            let _ = RegisterClassW(&wc);
        }

        let hwnd = match unsafe {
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
                crate::log_warn!("创建剪贴板消息窗失败，自动降级为 1 秒低频轮询兜底");
                run_polling_fallback(app);
                return;
            }
        };

        let initial_seq = unsafe { GetClipboardSequenceNumber() };
        WATCH_CTX.with(|cell| {
            *cell.borrow_mut() = Some(WatchContext {
                app: app.clone(),
                sequence: initial_seq,
                failures: 0,
            });
        });

        let registered = unsafe { AddClipboardFormatListener(hwnd).as_bool() };
        if !registered {
            crate::log_warn!("AddClipboardFormatListener 注册失败，自动降级为 1 秒低频轮询兜底");
            WATCH_CTX.with(|cell| {
                *cell.borrow_mut() = None;
            });
            unsafe {
                let _ = DestroyWindow(hwnd);
            }
            run_polling_fallback(app);
            return;
        }

        CLIPBOARD_WATCH_HWND.store(hwnd.0 as isize, Ordering::SeqCst);
        let mut msg = MSG::default();
        // 严格判断 > 0，避免 GetMessageW 返回 -1 时陷入死循环。
        while unsafe { GetMessageW(&mut msg, None, 0, 0) }.0 > 0 {
            unsafe {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            if !app.state::<AppState>().running.load(Ordering::Relaxed) {
                break;
            }
        }

        CLIPBOARD_WATCH_HWND.store(0, Ordering::SeqCst);
        unsafe {
            let _ = KillTimer(Some(hwnd), RETRY_TIMER_ID);
            let _ = RemoveClipboardFormatListener(hwnd);
            let _ = DestroyWindow(hwnd);
        }
        WATCH_CTX.with(|cell| {
            *cell.borrow_mut() = None;
        });
    }
}

pub fn start(app: AppHandle) {
    let _ = std::thread::Builder::new()
        .name("clipboard-watch".into())
        .spawn(move || {
            #[cfg(windows)]
            win_watch::run(app);
            #[cfg(not(windows))]
            run_polling_fallback(app);
        });
}
#[tauri::command]
pub fn clipboard_status(state: State<'_, AppState>) -> ClipboardStatus {
    let index = state.clipboard.lock().unwrap_or_else(|e| e.into_inner());
    ClipboardStatus {
        groups: index.groups.clone(),
        paused: index.paused,
        capture_images: index.capture_images,
        history_limit: index.history_limit,
        default_history_limit: DEFAULT_HISTORY_LIMIT,
    }
}
/// 按历史记录 ID 同步将文本或图片写入系统剪贴板（供主窗与 Win+V 独立剪贴板副窗共用）。
pub(crate) fn write_clipboard_entry_sync(
    app: &AppHandle,
    id: &str,
    formatted_text: Option<&str>,
    notify_bar: bool,
) -> Result<(), String> {
    enum CopyJob {
        Text(String),
        Image(std::path::PathBuf),
    }
    let state = app.state::<AppState>();
    // 锁内仅提取待复制文本或图片路径，随后立即释放锁再执行文件 I/O、PNG 解码与剪贴板写入。
    let job = {
        let index = state.clipboard.lock().unwrap_or_else(|e| e.into_inner());
        let entry = index
            .entries
            .iter()
            .find(|item| item.id == id)
            .ok_or("记录已不存在")?;
        if entry.kind == "text" {
            let original = entry.text.as_deref().ok_or("文字记录无效")?;
            let to_copy = formatted_text.unwrap_or(original).to_string();
            CopyJob::Text(to_copy)
        } else {
            if formatted_text.is_some() {
                return Err("图片记录不支持文字格式化".into());
            }
            CopyJob::Image(image_path(entry, &state)?)
        }
    };
    match job {
        CopyJob::Text(to_copy) => {
            write_text(&to_copy)?;
            if notify_bar {
                copied(app, Some(&to_copy));
            }
            Ok(())
        }
        CopyJob::Image(path) => {
            let bytes = std::fs::read(path).map_err(|_| "图片文件缺失")?;
            let mut decoder = png::Decoder::new(Cursor::new(bytes));
            decoder.set_transformations(
                png::Transformations::EXPAND | png::Transformations::STRIP_16,
            );
            let mut reader = decoder.read_info().map_err(|_| "图片无法解码")?;
            let mut buffer = vec![0; reader.output_buffer_size().ok_or("图片尺寸无效")?];
            let info = reader.next_frame(&mut buffer).map_err(|_| "图片无法解码")?;
            let data = &buffer[..info.buffer_size()];
            if info.color_type != png::ColorType::Rgba {
                return Err("不支持的图片格式".into());
            }
            let mut target = arboard::Clipboard::new().map_err(|_| "无法访问系统剪贴板")?;
            target
                .set_image(arboard::ImageData {
                    width: info.width as usize,
                    height: info.height as usize,
                    bytes: Cow::Borrowed(data),
                })
                .map_err(|_| "剪贴板被占用，请重试")?;
            SELF_SEQUENCE.store(unsafe { GetClipboardSequenceNumber() }, Ordering::SeqCst);
            if notify_bar {
                copied(app, None);
            }
            Ok(())
        }
    }
}

#[tauri::command]
pub async fn copy_clipboard_entry(
    app: AppHandle,
    id: String,
    formatted_text: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        write_clipboard_entry_sync(&app, &id, formatted_text.as_deref(), true)
    })
    .await
    .map_err(|_| "复制剪贴板条目任务中断".to_string())?
}
#[tauri::command]
pub async fn copy_translation_result(
    app: AppHandle,
    window: tauri::WebviewWindow,
    text: String,
) -> Result<(), String> {
    let is_bar = window.label() == crate::windows::BAR;
    tauri::async_runtime::spawn_blocking(move || {
        write_text(&text)?;
        // 仅当由灵动岛发起复制时触发胶囊/岛内反馈；独立翻译窗由自身底部轻提示条反馈，避免跨窗重复提示。
        if is_bar {
            copied(&app, Some(&text));
        }
        Ok(())
    })
    .await
    .map_err(|_| "复制翻译结果任务中断".to_string())?
}

/// 供内部模块按 ID 读取已托管的剪贴板图片 PNG 原始字节。
pub(crate) fn read_clipboard_image_bytes(state: &AppState, id: &str) -> Result<Vec<u8>, String> {
    let index = state.clipboard.lock().unwrap_or_else(|e| e.into_inner());
    let entry = index
        .entries
        .iter()
        .find(|item| item.id == id && item.kind == "image")
        .ok_or("图片记录已不存在")?;
    let bytes = std::fs::read(image_path(entry, state)?).map_err(|_| "图片文件缺失")?;
    if bytes.len() > 32 * 1024 * 1024 {
        return Err("图片超过限制".into());
    }
    Ok(bytes)
}

/// 读取最新可贴图的图片字节：优先读取系统剪贴板当前图片，若当前非图片则回退到最近一条剪贴板图片历史。
pub(crate) fn read_latest_clipboard_image_bytes(state: &AppState) -> Result<Vec<u8>, String> {
    if let Ok(mut clip) = arboard::Clipboard::new() {
        if let Ok(img) = clip.get_image() {
            if let Ok(encoded) = encode_image(&img) {
                return Ok(encoded);
            }
        }
    }
    let path = {
        let index = state.clipboard.lock().unwrap_or_else(|e| e.into_inner());
        let entry = index
            .entries
            .iter()
            .find(|item| item.kind == "image")
            .ok_or("当前剪贴板与历史记录中均没有可贴图的图片")?;
        image_path(entry, state)?
    };
    let bytes = std::fs::read(path).map_err(|_| "图片文件缺失")?;
    if bytes.len() > 32 * 1024 * 1024 {
        return Err("图片超过限制".into());
    }
    Ok(bytes)
}

/// 将 PNG 原始字节解码后写入系统剪贴板，并记录自写序号避免重复触发截屏提示。
pub(crate) fn write_png_bytes_to_clipboard(bytes: &[u8]) -> Result<(), String> {
    let rgba = image::load_from_memory(bytes)
        .map_err(|_| "图片无法解码")?
        .to_rgba8();
    let width = rgba.width() as usize;
    let height = rgba.height() as usize;
    let raw = rgba.into_raw();
    let mut target = arboard::Clipboard::new().map_err(|_| "无法访问系统剪贴板")?;
    target
        .set_image(arboard::ImageData {
            width,
            height,
            bytes: Cow::Owned(raw),
        })
        .map_err(|_| "剪贴板被占用，请重试")?;
    SELF_SEQUENCE.store(unsafe { GetClipboardSequenceNumber() }, Ordering::SeqCst);
    Ok(())
}
#[tauri::command]
pub async fn read_clipboard_thumbnail(
    app: AppHandle,
    id: String,
    full: Option<bool>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let state = app.state::<AppState>();
        // 只在锁内解析图片路径；读取、解码、缩放都放到锁外，避免阻塞剪贴板监听线程。
        let path = {
            let index = state.clipboard.lock().unwrap_or_else(|e| e.into_inner());
            let entry = index
                .entries
                .iter()
                .find(|item| item.id == id)
                .ok_or("记录已不存在")?;
            image_path(entry, &state)?
        };
        let bytes = std::fs::read(path).map_err(|_| "图片文件缺失")?;
        if bytes.len() > 32 * 1024 * 1024 {
            return Err("图片超过限制".into());
        }
        if full.unwrap_or(false) {
            return Ok(format!("data:image/png;base64,{}", STANDARD.encode(bytes)));
        }
        let image = image::load_from_memory(&bytes)
            .map_err(|_| "图片无法解码")?
            .thumbnail(320, 240);
        let mut output = Cursor::new(Vec::new());
        image
            .write_to(&mut output, image::ImageFormat::Png)
            .map_err(|_| "缩略图生成失败")?;
        Ok(format!(
            "data:image/png;base64,{}",
            STANDARD.encode(output.into_inner())
        ))
    })
    .await
    .map_err(|_| "缩略图读取中断".to_string())?
}
fn mutate(
    app: &AppHandle,
    change: impl FnOnce(&mut ClipboardIndex) -> Result<(), String>,
) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut index = state.clipboard.lock().unwrap_or_else(|e| e.into_inner());
    let mut next = index.clone();
    change(&mut next)?;
    commit_index(&state, &mut index, next)?;
    drop(index);
    changed(app);
    Ok(())
}

#[tauri::command(async)]
pub fn set_clipboard_capture_images(app: AppHandle, enabled: bool) -> Result<(), String> {
    mutate(&app, |index| {
        index.capture_images = enabled;
        Ok(())
    })
}

#[tauri::command(async)]
pub fn set_clipboard_history_limit(
    app: AppHandle,
    limit: usize,
    expected_removed: usize,
) -> Result<(), String> {
    if !(MIN_HISTORY_LIMIT..=MAX_HISTORY_LIMIT).contains(&limit) {
        return Err("数量上限须为 10–5000".into());
    }
    mutate(&app, |index| {
        let ordinary = index.entries.iter().filter(|entry| !entry.favorite).count();
        if ordinary.saturating_sub(limit) != expected_removed {
            return Err("记录数量已变化，请重新确认清理范围".into());
        }
        index.history_limit = Some(limit);
        index.trim_history();
        Ok(())
    })
}

#[tauri::command(async)]
pub fn edit_clipboard_entry(
    app: AppHandle,
    id: String,
    favorite: bool,
    note: String,
) -> Result<(), String> {
    let note = note.trim();
    if note.chars().count() > 200 {
        return Err("备注不能超过 200 字".into());
    }
    mutate(&app, |index| {
        let entry = index
            .entries
            .iter_mut()
            .find(|entry| entry.id == id)
            .ok_or("记录已不存在")?;
        entry.favorite = favorite;
        entry.note = note.into();
        // 取消收藏不是删除操作。超出的普通记录从下次捕获开始清理。
        Ok(())
    })
}

#[tauri::command(async)]
pub fn delete_clipboard_entries(
    app: AppHandle,
    ids: Vec<String>,
    expected_favorites: usize,
) -> Result<(), String> {
    let ids = ids.into_iter().collect::<HashSet<_>>();
    mutate(&app, |index| {
        if index
            .entries
            .iter()
            .filter(|item| item.favorite && ids.contains(&item.id))
            .count()
            != expected_favorites
        {
            return Err("选中记录含收藏，请重新确认后删除".into());
        }
        index.entries.retain(|item| !ids.contains(&item.id));
        Ok(())
    })
}

#[tauri::command(async)]
pub fn delete_clipboard_entry(app: AppHandle, id: String) -> Result<(), String> {
    delete_clipboard_entries(app, vec![id], 0)
}
#[tauri::command(async)]
pub fn clear_clipboard_entries(app: AppHandle) -> Result<(), String> {
    mutate(&app, |index| {
        index.entries.clear();
        Ok(())
    })
}
fn group_name(group: &str) -> Result<String, String> {
    let group = group.trim();
    if group.is_empty()
        || group == "全部"
        || group.chars().count() > 40
        || group.chars().any(char::is_control)
    {
        return Err("分组名需为 1–40 个可显示字符，且不能使用“全部”".into());
    }
    Ok(group.into())
}
#[tauri::command(async)]
pub fn create_clipboard_group(app: AppHandle, group: String) -> Result<(), String> {
    let group = group_name(&group)?;
    mutate(&app, |index| {
        if !index.groups.contains(&group) {
            index.groups.push(group);
        }
        Ok(())
    })
}
#[tauri::command(async)]
pub fn remove_clipboard_group(app: AppHandle, group: String) -> Result<(), String> {
    if group == "未分组" {
        return Err("默认分组不能删除".into());
    }
    mutate(&app, |index| {
        index.groups.retain(|name| name != &group);
        for entry in &mut index.entries {
            if entry.group == group {
                entry.group = "未分组".into();
            }
        }
        Ok(())
    })
}
#[tauri::command(async)]
pub fn assign_clipboard_group(app: AppHandle, id: String, group: String) -> Result<(), String> {
    let group = group_name(&group)?;
    mutate(&app, |index| {
        if !index.groups.contains(&group) {
            return Err("分组不存在".into());
        }
        index
            .entries
            .iter_mut()
            .find(|entry| entry.id == id)
            .ok_or("记录已不存在")?
            .group = group;
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copy_feedback_truncates_and_detects_url() {
        let short = build_copy_feedback_event("  hello   world  ");
        assert_eq!(short.char_count, 13);
        assert!(!short.is_url);
        assert_eq!(short.preview, "hello world");

        let url = build_copy_feedback_event("https://github.com/example/desktophub-lite/pulls");
        assert!(url.is_url);
        assert!(url.preview.ends_with('…'));
        assert!(url.preview.chars().count() <= 17);
    }

    #[test]
    fn clipboard_retry_policy_stops_on_limit_or_max_attempts() {
        assert!(should_retry_clipboard_error(1, 3, "保存失败"));
        assert!(should_retry_clipboard_error(2, 3, "保存失败"));
        assert!(!should_retry_clipboard_error(3, 3, "保存失败"));
        assert!(should_retry_clipboard_error(1, 6, "剪贴板暂时不可访问"));
        assert!(!should_retry_clipboard_error(1, 6, "图片尺寸超过限制"));
        assert!(!should_retry_clipboard_error(1, 6, "图片超过 32 MiB"));
    }
}
