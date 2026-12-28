//! 极简文件日志。
//!
//! 桌面程序不能带控制台窗口（那会多出一块挡住桌面的黑框），
//! 所以 `windows_subsystem = "windows"` 之后 stderr 无处可去，
//! 需要把关键诊断写进数据目录里的日志文件。
//!
//! 只记录操作类型、状态和必要错误；剪贴板正文、图片、翻译原文/译文、密钥一律不写。

use std::cell::Cell;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, Once, OnceLock};

static LOG_PATH: OnceLock<Mutex<PathBuf>> = OnceLock::new();
static LOG_FILE_PATH: OnceLock<PathBuf> = OnceLock::new();
static PANIC_HOOK_ONCE: Once = Once::new();

const MAX_PANIC_PAYLOAD_CHARS: usize = 512;

/// 设置日志文件位置。数据目录就绪后调用一次。
pub fn init(path: PathBuf) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = LOG_FILE_PATH.set(path.clone());
    let _ = LOG_PATH.set(Mutex::new(path));
}

fn format_panic_record(
    thread_name: &str,
    location: Option<(&str, u32, u32)>,
    payload: &str,
) -> String {
    let mut sanitized = String::with_capacity(payload.len().min(MAX_PANIC_PAYLOAD_CHARS));
    for ch in payload.chars().take(MAX_PANIC_PAYLOAD_CHARS) {
        if ch == '\r' || ch == '\n' {
            sanitized.push(' ');
        } else {
            sanitized.push(ch);
        }
    }
    let location_text = match location {
        Some((file, line, col)) => format!("{file}:{line}:{col}"),
        None => "<unknown>".to_owned(),
    };
    format!("thread={thread_name} at {location_text} | {sanitized}")
}

fn write_panic_to_path(path: &Path, record: &str) {
    // 绕过 LOG_PATH 互斥锁直接追加写入，避免持有日志锁时 panic 造成自死锁。
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let _ = writeln!(file, "[{stamp}] PANIC {record}");
        let _ = file.flush();
    }
}

/// 安装全局 Panic 日志钩子（幂等且防递归），在进程 abort 前保留关键崩溃现场。
pub fn install_panic_hook() {
    PANIC_HOOK_ONCE.call_once(|| {
        let prev = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            struct ResetGuard;
            impl Drop for ResetGuard {
                fn drop(&mut self) {
                    IN_PANIC_HOOK.with(|flag| flag.set(false));
                }
            }
            thread_local! {
                static IN_PANIC_HOOK: Cell<bool> = const { Cell::new(false) };
            }
            let entered = IN_PANIC_HOOK.with(|flag| {
                if flag.get() {
                    false
                } else {
                    flag.set(true);
                    true
                }
            });
            if !entered {
                return;
            }
            let _guard = ResetGuard;

            if let Some(path) = LOG_FILE_PATH.get() {
                let current_thread = std::thread::current();
                let thread_name = current_thread.name().unwrap_or("<unnamed>");
                let location = info
                    .location()
                    .map(|loc| (loc.file(), loc.line(), loc.column()));
                let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
                    *s
                } else if let Some(s) = info.payload().downcast_ref::<String>() {
                    s.as_str()
                } else {
                    "<non-string panic payload>"
                };
                let record = format_panic_record(thread_name, location, payload);
                write_panic_to_path(path, &record);
            }
            crate::takeover::panic_restore_emergency();
            prev(info);
        }));
    });
}

pub fn write(level: &str, message: &str) {
    let Some(path) = LOG_PATH.get() else {
        return;
    };
    let Ok(guard) = path.lock() else {
        return;
    };
    // 简单截断，避免日志无限增长
    if let Ok(meta) = std::fs::metadata(&*guard) {
        if meta.len() > 512 * 1024 {
            let _ = std::fs::remove_file(&*guard);
        }
    }
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&*guard)
    {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let _ = writeln!(file, "[{stamp}] {level} {message}");
    }
}

#[macro_export]
macro_rules! log_warn {
    ($($arg:tt)*) => {
        $crate::logging::write("WARN", &format!($($arg)*))
    };
}

#[macro_export]
macro_rules! log_info {
    ($($arg:tt)*) => {
        $crate::logging::write("INFO", &format!($($arg)*))
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_panic_record_sanitizes_newlines_and_truncates_utf8_safely() {
        let long_cn = format!("第一行\r\n第二行{}", "汉".repeat(600));
        let record = format_panic_record("mail-worker", Some(("src/mail/inbox.rs", 12, 3)), &long_cn);
        assert!(record.starts_with("thread=mail-worker at src/mail/inbox.rs:12:3 | "));
        assert!(!record.contains('\n') && !record.contains('\r'));
        let payload = record.split(" | ").nth(1).expect("应包含 payload 分隔符");
        assert_eq!(payload.chars().count(), MAX_PANIC_PAYLOAD_CHARS);
        assert!(payload.starts_with("第一行  第二行汉"));

        let unknown = format_panic_record("<unnamed>", None, "boom");
        assert_eq!(unknown, "thread=<unnamed> at <unknown> | boom");
    }

    #[test]
    fn write_panic_to_path_works_without_log_mutex_and_stays_in_test_root() {
        let base = std::env::var("HUB_LITE_TEST_ROOT")
            .expect("隔离测试必须指定 HUB_LITE_TEST_ROOT");
        let dir = PathBuf::from(base).join(format!("logging-panic-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("创建临时日志目录失败");
        let log_file = dir.join("panic.log");

        // 模拟其他位置持有日志互斥锁时，panic 落盘路径依然无阻塞可用。
        let simulated_lock = Mutex::new(());
        let _held = simulated_lock.lock().expect("获取测试锁失败");
        let record = format_panic_record("mail-worker", Some(("inbox.rs", 88, 9)), "tag mismatch");
        write_panic_to_path(&log_file, &record);

        let content = std::fs::read_to_string(&log_file).expect("读取 panic 日志失败");
        assert!(content.contains("PANIC thread=mail-worker at inbox.rs:88:9 | tag mismatch"));
        assert!(content.ends_with('\n'));

        drop(_held);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
