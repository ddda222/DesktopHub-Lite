//! 外部进程执行与输出解码。
//!
//! 桌面程序没有控制台，所有子进程都加 `CREATE_NO_WINDOW`，避免闪黑框。
//! HBuilderX CLI 在中文 Windows 上按系统代码页输出，所以文本先按 UTF-8 解，
//! 解不出来再回落到系统 ANSI 代码页，避免中文变成乱码。

use std::{
    collections::VecDeque,
    io::{BufRead, BufReader, Read},
    path::Path,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

/// 抓取输出时保留的上限，只用于把失败原因交给界面。
pub const OUTPUT_LIMIT: usize = 256 * 1024;

/// 单行输出的字节上限：超过部分丢弃（仍读完到换行），防止不换行的输出无限占用内存。
pub const LINE_LIMIT: usize = 1024 * 1024;

/// 主进程退出后继续排空管道的最长时间：孙进程（例如 adb 拉起的常驻 server）可能继承管道句柄
/// 让管道永不断开，此时不再等到总超时，排空窗口结束即收尾。
const EXIT_DRAIN_WINDOW: Duration = Duration::from_secs(2);

pub struct Output {
    pub code: i32,
    pub text: String,
}

pub enum CaptureError {
    Cancelled,
    Timeout(Duration),
    Failed(String),
}

impl CaptureError {
    pub fn text(&self) -> String {
        match self {
            CaptureError::Cancelled => "已取消".to_string(),
            CaptureError::Timeout(limit) => {
                format!("命令超过 {} 秒没有结束，已停止等待", limit.as_secs())
            }
            CaptureError::Failed(message) => message.clone(),
        }
    }
}

/// 统一的进程构造：不接标准输入、不弹控制台窗口。
pub fn command(exe: &Path) -> Command {
    let mut command = Command::new(exe);
    command.stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    command
}

/// 结束整棵进程树：子进程可能再拉起编译器之类，单杀一个会留下孤儿。
pub fn kill_tree(pid: u32) {
    if pid == 0 {
        return;
    }
    let windir = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    let taskkill = Path::new(&windir).join("System32").join("taskkill.exe");
    let _ = command(&taskkill)
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .output();
}

pub struct Options<'a> {
    pub limit: Duration,
    /// 逐行回调（用于进度解析与日志推送）
    pub on_line: Option<&'a mut dyn FnMut(&str)>,
    /// 外部取消信号
    pub cancel: Option<&'a AtomicBool>,
    /// 当前子进程号，供外部立即终止
    pub pid: Option<&'a AtomicU32>,
}

impl<'a> Options<'a> {
    pub fn quiet(limit: Duration) -> Self {
        Self { limit, on_line: None, cancel: None, pid: None }
    }
}

/// 读取一行（含换行符），最多保留 `limit` 字节，超出部分读掉丢弃。
/// 返回 `(本行实际从流中消耗的字节数, 是否发生截断)`；消耗 0 字节表示 EOF。
fn read_line_capped<R: BufRead>(reader: &mut R, buffer: &mut Vec<u8>, limit: usize) -> std::io::Result<(usize, bool)> {
    let mut consumed = 0usize;
    let mut truncated = false;
    loop {
        let available = match reader.fill_buf() {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        if available.is_empty() {
            return Ok((consumed, truncated));
        }
        let (chunk_len, found_newline) = match available.iter().position(|&byte| byte == b'\n') {
            Some(position) => (position + 1, true),
            None => (available.len(), false),
        };
        let room = limit.saturating_sub(buffer.len());
        let keep = chunk_len.min(room);
        buffer.extend_from_slice(&available[..keep]);
        if keep < chunk_len {
            truncated = true;
        }
        reader.consume(chunk_len);
        consumed += chunk_len;
        if found_newline {
            return Ok((consumed, truncated));
        }
    }
}

fn pump<R: Read>(pipe: R, sender: mpsc::Sender<String>) {
    let mut reader = BufReader::new(pipe);
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        match read_line_capped(&mut reader, &mut buffer, LINE_LIMIT) {
            Ok((0, _)) | Err(_) => break,
            Ok((_, truncated)) => {
                if truncated {
                    // 截断点可能落在多字节 UTF-8 字符中间，回退到最后一个完整字符，避免整行被误判为 ANSI 代码页。
                    if let Err(error) = std::str::from_utf8(&buffer) {
                        if error.error_len().is_none() {
                            buffer.truncate(error.valid_up_to());
                        }
                    }
                }
                // CLI 即使写管道也会带 ANSI 颜色码，先剥掉再交给上层匹配。
                let text = strip_ansi(&decode(&buffer));
                let mut line = text.trim_end_matches(|c| c == '\r' || c == '\n').to_string();
                if truncated {
                    line.push_str(" …（单行输出过长，已截断）");
                }
                if !line.trim().is_empty() && sender.send(line).is_err() {
                    break;
                }
            }
        }
    }
}

/// 去掉 ANSI 转义序列（CSI 与其它的两字节转义）。
fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(current) = chars.next() {
        if current != '\u{1b}' {
            out.push(current);
            continue;
        }
        if chars.peek() == Some(&'[') {
            chars.next();
            // CSI 结束于 0x40..=0x7E 的最终字节
            while let Some(&next) = chars.peek() {
                chars.next();
                if ('@'..='~').contains(&next) {
                    break;
                }
            }
            continue;
        }
        // 其它 ESC 序列：吞掉参数后的一字节
        chars.next();
    }
    out
}

pub fn capture(
    exe: &Path,
    args: &[String],
    cwd: Option<&Path>,
    options: Options<'_>,
) -> Result<Output, CaptureError> {
    let mut child = command(exe);
    child.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    if let Some(dir) = cwd {
        child.current_dir(dir);
    }
    let mut child = child
        .spawn()
        .map_err(|error| CaptureError::Failed(format!("无法启动 {}：{error}", exe.display())))?;
    if let Some(slot) = options.pid {
        slot.store(child.id(), Ordering::SeqCst);
    }

    let (sender, receiver) = mpsc::channel::<String>();
    let mut readers = Vec::new();
    if let Some(pipe) = child.stdout.take() {
        let sender = sender.clone();
        readers.push(std::thread::spawn(move || pump(pipe, sender)));
    }
    if let Some(pipe) = child.stderr.take() {
        let sender = sender.clone();
        readers.push(std::thread::spawn(move || pump(pipe, sender)));
    }
    drop(sender);

    let mut on_line = options.on_line;
    let start = Instant::now();
    let mut lines: VecDeque<String> = VecDeque::new();
    let mut total_bytes: usize = 0;
    let mut result = Ok(());
    // 主进程已退出的时刻；之后最多再排空 EXIT_DRAIN_WINDOW 就收尾。
    let mut exited_at: Option<Instant> = None;
    let mut pipes_closed = false;
    loop {
        match receiver.recv_timeout(Duration::from_millis(200)) {
            Ok(line) => {
                if let Some(callback) = on_line.as_deref_mut() {
                    callback(&line);
                }
                total_bytes = total_bytes.saturating_add(line.len() + 1);
                lines.push_back(line);
                while total_bytes > OUTPUT_LIMIT && lines.len() > 1 {
                    if let Some(dropped) = lines.pop_front() {
                        total_bytes = total_bytes.saturating_sub(dropped.len() + 1);
                    }
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                pipes_closed = true;
                break;
            }
        }
        if options.cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
            result = Err(CaptureError::Cancelled);
            kill_tree(child.id());
            let _ = child.kill();
            break;
        }
        if exited_at.is_none() && matches!(child.try_wait(), Ok(Some(_))) {
            exited_at = Some(Instant::now());
        }
        if exited_at.is_some_and(|at| at.elapsed() >= EXIT_DRAIN_WINDOW) {
            break;
        }
        if start.elapsed() > options.limit {
            result = Err(CaptureError::Timeout(options.limit));
            kill_tree(child.id());
            let _ = child.kill();
            break;
        }
    }
    let status = child.wait().map_err(|error| CaptureError::Failed(format!("等待进程结束失败：{error}")))?;
    if pipes_closed {
        for reader in readers {
            let _ = reader.join();
        }
    }
    // 管道仍被继承句柄的后代进程占用时不 join：读取线程会在管道关闭或下一行发送失败（接收端已释放）时自行退出。
    drop(receiver);
    if let Some(slot) = options.pid {
        slot.store(0, Ordering::SeqCst);
    }
    result?;
    let text = lines.into_iter().collect::<Vec<_>>().join("\n");
    Ok(Output { code: status.code().unwrap_or(-1), text })
}

/// 先按 UTF-8 试，失败再按系统 ANSI 代码页（中文 Windows 为 936）解。
pub fn decode(bytes: &[u8]) -> String {
    match std::str::from_utf8(bytes) {
        Ok(text) => text.to_string(),
        Err(_) => decode_ansi(bytes).unwrap_or_else(|| String::from_utf8_lossy(bytes).into_owned()),
    }
}

/// 把 CLI 输出里的内容转成可读纯文本：去标签、解常见实体、压掉多余空白。
/// 保留换行，供日志面板按行展示。
pub fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_tag = false;
    for current in text.chars() {
        match current {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            _ if !in_tag => out.push(current),
            _ => {}
        }
    }
    out.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&nbsp;", " ")
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(windows)]
fn decode_ansi(bytes: &[u8]) -> Option<String> {
    use windows::Win32::Globalization::{MultiByteToWideChar, MULTI_BYTE_TO_WIDE_CHAR_FLAGS};
    if bytes.is_empty() {
        return Some(String::new());
    }
    // 代码页 0 = CP_ACP
    let capacity = unsafe { MultiByteToWideChar(0, MULTI_BYTE_TO_WIDE_CHAR_FLAGS(0), bytes, None) };
    if capacity <= 0 {
        return None;
    }
    let mut buffer = vec![0u16; capacity as usize];
    let written =
        unsafe { MultiByteToWideChar(0, MULTI_BYTE_TO_WIDE_CHAR_FLAGS(0), bytes, Some(&mut buffer)) };
    if written <= 0 {
        return None;
    }
    buffer.truncate(written as usize);
    Some(String::from_utf16_lossy(&buffer))
}

#[cfg(not(windows))]
fn decode_ansi(_bytes: &[u8]) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn read_line_capped_splits_lines_and_truncates_overlong_ones() {
        let mut reader = BufReader::with_capacity(4, Cursor::new(b"short\nabcdefghij\nlast".to_vec()));
        let mut buffer = Vec::new();
        assert_eq!(read_line_capped(&mut reader, &mut buffer, 8).unwrap(), (6, false));
        assert_eq!(buffer, b"short\n");
        buffer.clear();
        // 超长行只保留前 8 字节，但会读完到换行，下一行不受影响
        assert_eq!(read_line_capped(&mut reader, &mut buffer, 8).unwrap(), (11, true));
        assert_eq!(buffer, b"abcdefgh");
        buffer.clear();
        assert_eq!(read_line_capped(&mut reader, &mut buffer, 8).unwrap(), (4, false));
        assert_eq!(buffer, b"last");
        buffer.clear();
        assert_eq!(read_line_capped(&mut reader, &mut buffer, 8).unwrap(), (0, false));
    }

    #[test]
    fn pump_marks_truncated_lines_and_keeps_utf8_boundary() {
        let mut long = "中".repeat(LINE_LIMIT / 3 + 10).into_bytes();
        long.extend_from_slice(b"\nok\n");
        let (sender, receiver) = mpsc::channel();
        pump(Cursor::new(long), sender);
        let lines: Vec<String> = receiver.into_iter().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].ends_with("（单行输出过长，已截断）"));
        assert!(lines[0].len() <= LINE_LIMIT + 64);
        assert!(!lines[0].contains('\u{fffd}'));
        assert_eq!(lines[1], "ok");
    }

    /// 主进程秒退、但后台孙进程继承了 stdout 管道：应在排空窗口后收尾，而不是等到总超时。
    #[cfg(windows)]
    #[test]
    fn capture_returns_soon_after_main_process_exits_even_if_pipe_is_inherited() {
        let windir = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        let cmd = Path::new(&windir).join("System32").join("cmd.exe");
        let args: Vec<String> = ["/C", "echo", "started", "&", "start", "/B", "ping", "-n", "9", "127.0.0.1"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let begin = Instant::now();
        let output = match capture(&cmd, &args, None, Options::quiet(Duration::from_secs(60))) {
            Ok(output) => output,
            Err(error) => panic!("capture 失败：{}", error.text()),
        };
        let elapsed = begin.elapsed();
        assert!(output.text.contains("started"));
        // ping -n 9 约 8 秒；修复前要等孙进程释放管道，修复后约 2 秒排空窗口即返回
        assert!(elapsed < Duration::from_secs(6), "等待过久：{elapsed:?}");
    }
}