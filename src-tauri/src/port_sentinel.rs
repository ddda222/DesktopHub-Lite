//! 控制台内嵌「本地端口哨兵」：
//! - 扫描本机 Windows TCP `LISTENING` 监听端口、绑定地址、所属进程名、PID、内存占用与命令行摘要；
//! - 自动标注常见本地开发服务（Node/Vite/Cargo/Python/Java/Go/数据库等）并优先排序；
//! - 结束进程前强制校验受保护系统核心进程与 DesktopHub-Lite 自身进程，杜绝误杀。
use crate::exec;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    time::Duration,
};

/// 单条监听端口快照（发往前端展示）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ListeningPortEntry {
    pub port: u16,
    pub addr: String,
    pub pid: u32,
    pub process_name: String,
    pub memory_mb: f64,
    pub command_line: String,
    pub is_dev_likely: bool,
    pub protected: bool,
    /// 当前权限无法直接结束该进程（如其他账户的 SYSTEM 服务），结束时会触发管理员授权。
    #[serde(default)]
    pub requires_elevation: bool,
}

/// 解析 `netstat -ano -p TCP` 得到的原始监听行。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RawListeningSocket {
    pub addr: String,
    pub port: u16,
    pub pid: u32,
}

/// 进程元数据（来自 tasklist 与 CIM/WMI 合并）。
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ProcessMeta {
    pub name: String,
    pub memory_mb: f64,
    pub command_line: String,
}

/// 常见受保护 Windows 系统核心进程及本应用自身（小写，不含路径）。
const PROTECTED_PROCESS_NAMES: &[&str] = &[
    "system",
    "idle",
    "system idle process",
    "registry",
    "memcompression",
    "smss.exe",
    "csrss.exe",
    "wininit.exe",
    "services.exe",
    "lsass.exe",
    "lsaiso.exe",
    "svchost.exe",
    "winlogon.exe",
    "fontdrvhost.exe",
    "dwm.exe",
    "explorer.exe",
    "sihost.exe",
    "spoolsv.exe",
    "desktophub-lite.exe",
];

/// 常见本地开发服务进程名（不含 `.exe`，小写）。
const DEV_PROCESS_STEMS: &[&str] = &[
    "node",
    "vite",
    "pnpm",
    "npm",
    "yarn",
    "npx",
    "cargo",
    "rustc",
    "java",
    "javaw",
    "python",
    "python3",
    "pythonw",
    "uvicorn",
    "gunicorn",
    "go",
    "nginx",
    "postgres",
    "mysqld",
    "mysql",
    "redis-server",
    "redis",
    "mongod",
    "deno",
    "bun",
    "dotnet",
    "php",
    "php-cgi",
    "ruby",
    "caddy",
    "esbuild",
    "tsx",
    "ts-node",
    "webpack",
    "next",
    "nuxt",
    "hugo",
    "jekyll",
    "httpd",
    "traefik",
    "minio",
    "nats-server",
    "beam.smp",
    "erl",
    "gradle",
    "docker-proxy",
    "wslrelay",
    "air",
];

/// 命令行中出现这些关键字通常表示本地开发或调试服务。
const DEV_COMMAND_KEYWORDS: &[&str] = &[
    "vite",
    "webpack",
    "next",
    "nuxt",
    "pnpm",
    "npm run",
    "yarn",
    "cargo",
    "tauri",
    "uvicorn",
    "gunicorn",
    "manage.py runserver",
    "flask",
    "spring-boot",
    "dotnet run",
    "php -s",
    "http.server",
    "live-server",
    "storybook",
];

/// 归一化进程名（去掉目录前缀、转小写）。
fn normalize_process_name(name: &str) -> String {
    let trimmed = name.trim().trim_matches('"');
    let base = trimmed.rsplit(['\\', '/']).next().unwrap_or(trimmed);
    base.to_ascii_lowercase()
}

/// 提取进程名主体（忽略路径前缀、大小写以及可选 `.exe` 后缀）。
fn process_name_stem(name: &str) -> String {
    let normalized = normalize_process_name(name);
    normalized
        .strip_suffix(".exe")
        .unwrap_or(&normalized)
        .to_string()
}

/// 判断实际进程名与扫描记录的期望进程名是否一致（忽略大小写、路径前缀与可选 `.exe` 后缀差异）。
pub fn process_names_match(actual_name: &str, expected_name: &str) -> bool {
    let actual = process_name_stem(actual_name);
    let expected = process_name_stem(expected_name);
    !actual.is_empty() && !expected.is_empty() && actual == expected
}

/// 杀进程前二次核验进程名，防止原进程已退出且 PID 被系统复用给其他进程导致误杀。
/// 未传入 `expected_process_name` 时保持向后兼容，直接放行。
pub fn verify_expected_process_name(
    pid: u32,
    actual_name: &str,
    expected_process_name: Option<&str>,
) -> Result<(), String> {
    let Some(expected) = expected_process_name
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return Ok(());
    };
    if is_placeholder_process_name(expected) {
        // 扫描时未取到进程名（tasklist/WMI 缺失）产生的占位名不可用于防 PID 复用比较。
        return Ok(());
    }
    if !process_names_match(actual_name, expected) {
        return Err(format!(
            "PID {pid} 当前进程为 {actual_name}，与扫描记录的 {expected} 不一致（PID 可能已被系统复用），已取消结束操作，请刷新列表后重试"
        ));
    }
    Ok(())
}

/// 扫描阶段在拿不到进程名时会回退为 `PID {pid}` 占位名，这类占位名不代表真实进程身份。
pub fn is_placeholder_process_name(name: &str) -> bool {
    let trimmed = name.trim();
    let Some(rest) = trimmed.get(..4).filter(|head| head.eq_ignore_ascii_case("pid ")) else {
        return false;
    };
    let digits = trimmed[rest.len()..].trim();
    !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit())
}

/// 判断给定 PID 或进程名是否属于禁止误杀的系统核心进程 / 本应用自身进程。
pub fn is_protected_process(pid: u32, process_name: &str, self_pid: u32) -> bool {
    if pid == 0 || pid == 4 || pid == self_pid {
        return true;
    }
    let normalized = normalize_process_name(process_name);
    if normalized.is_empty() {
        return false;
    }
    let with_exe = if normalized.ends_with(".exe") {
        normalized.clone()
    } else {
        format!("{normalized}.exe")
    };
    PROTECTED_PROCESS_NAMES
        .iter()
        .any(|p| *p == normalized || *p == with_exe)
}

/// 结束进程前安全拦截校验：若命中受保护进程或本应用自身，直接返回明确中文拦截原因。
pub fn check_kill_guard(pid: u32, process_name: &str, self_pid: u32) -> Result<(), String> {
    if pid == 0 || pid == 4 {
        return Err(format!("受保护的系统内核进程（PID {pid}），已拦截结束操作"));
    }
    if pid == self_pid {
        return Err("不能结束 DesktopHub Lite 自身进程，已拦截操作".into());
    }
    if is_protected_process(pid, process_name, self_pid) {
        let label = if process_name.trim().is_empty() {
            format!("PID {pid}")
        } else {
            format!("{} / PID {pid}", process_name.trim())
        };
        return Err(format!("受保护的系统核心进程（{label}），已拦截结束操作"));
    }
    Ok(())
}

/// 判断监听进程是否可能为本地开发服务（受保护系统进程永远返回 false）。
pub fn is_dev_likely_process(
    port: u16,
    process_name: &str,
    command_line: &str,
    protected: bool,
) -> bool {
    if protected {
        return false;
    }
    let normalized = normalize_process_name(process_name);
    let stem = normalized.strip_suffix(".exe").unwrap_or(&normalized);
    if DEV_PROCESS_STEMS
        .iter()
        .any(|candidate| stem == *candidate || stem.starts_with(&format!("{candidate}-")))
    {
        return true;
    }
    let cmd_lower = command_line.to_ascii_lowercase();
    if DEV_COMMAND_KEYWORDS.iter().any(|kw| cmd_lower.contains(kw)) {
        return true;
    }
    // 常见开发服务端口兜底（仅针对非系统核心进程，且避开极低系统端口与高位临时端口）
    matches!(
        port,
        1420 | 3000..=3999 | 4000..=4999 | 5000..=5999 | 6379 | 8000..=8999 | 9000..=9099 | 27017
    ) && !stem.is_empty()
}

/// 拆解 `netstat` 的本地地址列（支持 IPv4 `127.0.0.1:5173` 与 IPv6 `[::]:5173`）。
fn split_host_port(endpoint: &str) -> Option<(String, u16)> {
    let trimmed = endpoint.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        let (host, port_part) = rest.split_once("]:")?;
        let port = port_part.parse::<u16>().ok()?;
        Some((format!("[{host}]"), port))
    } else {
        let (host, port_part) = trimmed.rsplit_once(':')?;
        let port = port_part.parse::<u16>().ok()?;
        Some((host.to_string(), port))
    }
}

/// 解析 Windows `netstat -ano -p TCP` 输出，提取所有 `LISTENING`（含中文/本地化输出兼容）TCP 监听项。
pub fn parse_netstat_listening_output(output: &str) -> Vec<RawListeningSocket> {
    let mut results = Vec::new();
    for raw_line in output.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let cols: Vec<&str> = line.split_whitespace().collect();
        // 典型格式：TCP  127.0.0.1:5173  0.0.0.0:0  LISTENING  12345
        if cols.len() < 5 {
            continue;
        }
        if !cols[0].eq_ignore_ascii_case("TCP") {
            continue;
        }
        let state = cols[3];
        if !state.eq_ignore_ascii_case("LISTENING") && state != "侦听" {
            continue;
        }
        let Ok(pid) = cols[4].parse::<u32>() else {
            continue;
        };
        let Some((addr, port)) = split_host_port(cols[1]) else {
            continue;
        };
        results.push(RawListeningSocket { addr, port, pid });
    }
    results
}

/// 解析 CSV 单行（支持双引号字段）。
fn parse_csv_fields(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    current.push('"');
                } else {
                    in_quotes = false;
                }
            } else {
                current.push(ch);
            }
        } else {
            match ch {
                '"' => in_quotes = true,
                ',' => {
                    fields.push(std::mem::take(&mut current));
                }
                _ => current.push(ch),
            }
        }
    }
    fields.push(current);
    fields
}

/// 将 `tasklist` 内存列（如 `"142,360 K"` 或 `"142,360 KB"`）转为 MB（保留 1 位小数）。
fn parse_tasklist_memory_mb(raw: &str) -> f64 {
    let digits: String = raw.chars().filter(|c| c.is_ascii_digit()).collect();
    let kb: f64 = digits.parse().unwrap_or(0.0);
    ((kb / 1024.0) * 10.0).round() / 10.0
}

/// 解析 `tasklist /FO CSV /NH` 输出，得到 PID → 进程名与内存占用映射。
pub fn parse_tasklist_csv(output: &str) -> HashMap<u32, ProcessMeta> {
    let mut map = HashMap::new();
    for raw_line in output.lines() {
        let line = raw_line.trim();
        if line.is_empty() || !line.starts_with('"') {
            continue;
        }
        let fields = parse_csv_fields(line);
        if fields.len() < 5 {
            continue;
        }
        let Ok(pid) = fields[1].trim().parse::<u32>() else {
            continue;
        };
        let name = fields[0].trim().to_string();
        let memory_mb = parse_tasklist_memory_mb(&fields[4]);
        map.insert(
            pid,
            ProcessMeta {
                name,
                memory_mb,
                command_line: String::new(),
            },
        );
    }
    map
}

#[derive(Deserialize)]
struct CimProcessItem {
    #[serde(rename = "ProcessId")]
    process_id: u32,
    #[serde(rename = "Name")]
    name: Option<String>,
    #[serde(rename = "WorkingSetSize")]
    working_set_size: Option<u64>,
    #[serde(rename = "CommandLine")]
    command_line: Option<String>,
}

/// 解析 PowerShell `Get-CimInstance Win32_Process | ConvertTo-Json` 输出（兼容单对象与数组两种 JSON 形态）。
pub fn parse_cim_process_json(output: &str) -> HashMap<u32, ProcessMeta> {
    let trimmed = output.trim();
    if trimmed.is_empty() {
        return HashMap::new();
    }
    let items: Vec<CimProcessItem> = if trimmed.starts_with('[') {
        serde_json::from_str(trimmed).unwrap_or_default()
    } else if trimmed.starts_with('{') {
        serde_json::from_str::<CimProcessItem>(trimmed)
            .map(|one| vec![one])
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let mut map = HashMap::new();
    for item in items {
        let memory_mb = item
            .working_set_size
            .map(|bytes| ((bytes as f64 / (1024.0 * 1024.0)) * 10.0).round() / 10.0)
            .unwrap_or(0.0);
        let cmd = item
            .command_line
            .unwrap_or_default()
            .trim()
            .chars()
            .take(260)
            .collect();
        map.insert(
            item.process_id,
            ProcessMeta {
                name: item.name.unwrap_or_default(),
                memory_mb,
                command_line: cmd,
            },
        );
    }
    map
}

/// 地址展示优先级：同一 `(port, pid)` 同时监听 IPv4/IPv6 时，优先保留更直观的 IPv4 地址。
fn addr_priority(addr: &str) -> u8 {
    match addr {
        "127.0.0.1" => 0,
        "0.0.0.0" => 1,
        a if !a.starts_with('[') => 2,
        "[::1]" => 3,
        _ => 4,
    }
}

/// 判断某监听进程是否需要管理员权限才能结束（受保护进程不提示）。
fn entry_requires_elevation(pid: u32, protected: bool, self_pid: u32) -> bool {
    if protected || pid == 0 || pid == self_pid {
        return false;
    }
    #[cfg(windows)]
    {
        !win32_kill::can_terminate_directly(pid)
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// 合并监听套接字与进程元数据：按 `(port, pid)` 去重，标注开发服务与系统保护态，并按开发服务优先 + 端口升序排列。
pub fn build_listening_port_entries(
    sockets: Vec<RawListeningSocket>,
    process_meta: &HashMap<u32, ProcessMeta>,
    self_pid: u32,
) -> Vec<ListeningPortEntry> {
    let mut deduped: HashMap<(u16, u32), RawListeningSocket> = HashMap::new();
    for sock in sockets {
        let key = (sock.port, sock.pid);
        match deduped.get(&key) {
            Some(existing) if addr_priority(&existing.addr) <= addr_priority(&sock.addr) => {}
            _ => {
                deduped.insert(key, sock);
            }
        }
    }

    let mut entries: Vec<ListeningPortEntry> = deduped
        .into_values()
        .map(|sock| {
            let meta = process_meta.get(&sock.pid);
            let process_name = meta
                .map(|m| m.name.clone())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| {
                    if sock.pid == 4 {
                        "System".into()
                    } else if sock.pid == 0 {
                        "Idle".into()
                    } else {
                        format!("PID {}", sock.pid)
                    }
                });
            let memory_mb = meta.map(|m| m.memory_mb).unwrap_or(0.0);
            let command_line = meta.map(|m| m.command_line.clone()).unwrap_or_default();
            let protected = is_protected_process(sock.pid, &process_name, self_pid);
            let is_dev_likely =
                is_dev_likely_process(sock.port, &process_name, &command_line, protected);
            let requires_elevation = entry_requires_elevation(sock.pid, protected, self_pid);
            ListeningPortEntry {
                port: sock.port,
                addr: sock.addr,
                pid: sock.pid,
                process_name,
                memory_mb,
                command_line,
                is_dev_likely,
                protected,
                requires_elevation,
            }
        })
        .collect();

    entries.sort_by(|a, b| {
        b.is_dev_likely
            .cmp(&a.is_dev_likely)
            .then_with(|| a.port.cmp(&b.port))
            .then_with(|| a.pid.cmp(&b.pid))
    });
    entries
}

#[cfg(windows)]
fn system32_exe(name: &str) -> std::path::PathBuf {
    let windir = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    Path::new(&windir).join("System32").join(name)
}

#[cfg(windows)]
fn query_cim_command_lines(pids: &[u32]) -> HashMap<u32, ProcessMeta> {
    if pids.is_empty() {
        return HashMap::new();
    }
    // 仅按监听中的 PID 精确过滤，避免全量枚举本机数百进程。
    let filter = pids
        .iter()
        .take(64)
        .map(|pid| format!("ProcessId={pid}"))
        .collect::<Vec<_>>()
        .join(" OR ");
    let script = format!(
        "$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); \
         Get-CimInstance Win32_Process -Filter \"{filter}\" -ErrorAction SilentlyContinue | \
         Select-Object ProcessId,Name,WorkingSetSize,CommandLine | ConvertTo-Json -Compress"
    );
    let ps = system32_exe("WindowsPowerShell\\v1.0\\powershell.exe");
    let args = vec![
        "-NoProfile".to_string(),
        "-NonInteractive".to_string(),
        "-ExecutionPolicy".to_string(),
        "Bypass".to_string(),
        "-Command".to_string(),
        script,
    ];
    match exec::capture(&ps, &args, None, exec::Options::quiet(Duration::from_secs(4))) {
        Ok(out) => parse_cim_process_json(&out.text),
        Err(_) => HashMap::new(),
    }
}

#[cfg(windows)]
fn scan_listening_ports_sync() -> Result<Vec<ListeningPortEntry>, String> {
    let netstat = system32_exe("netstat.exe");
    let netstat_args = vec!["-ano".into(), "-p".into(), "TCP".into()];
    let netstat_out = exec::capture(
        &netstat,
        &netstat_args,
        None,
        exec::Options::quiet(Duration::from_secs(4)),
    )
    .map_err(|e| format!("扫描本地监听端口失败：{}", e.text()))?;
    let sockets = parse_netstat_listening_output(&netstat_out.text);
    if sockets.is_empty() {
        return Ok(Vec::new());
    }

    let tasklist = system32_exe("tasklist.exe");
    let tasklist_args = vec!["/FO".into(), "CSV".into(), "/NH".into()];
    let mut meta_map = exec::capture(
        &tasklist,
        &tasklist_args,
        None,
        exec::Options::quiet(Duration::from_secs(4)),
    )
    .map(|out| parse_tasklist_csv(&out.text))
    .unwrap_or_default();

    let unique_pids: Vec<u32> = sockets
        .iter()
        .map(|s| s.pid)
        .filter(|pid| *pid > 4)
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let cim_map = query_cim_command_lines(&unique_pids);
    for (pid, cim) in cim_map {
        let entry = meta_map.entry(pid).or_default();
        if entry.name.is_empty() && !cim.name.is_empty() {
            entry.name = cim.name;
        }
        if cim.memory_mb > 0.0 {
            entry.memory_mb = cim.memory_mb;
        }
        if !cim.command_line.is_empty() {
            entry.command_line = cim.command_line;
        }
    }

    Ok(build_listening_port_entries(
        sockets,
        &meta_map,
        std::process::id(),
    ))
}

#[cfg(not(windows))]
fn scan_listening_ports_sync() -> Result<Vec<ListeningPortEntry>, String> {
    Ok(Vec::new())
}

#[cfg(windows)]
fn lookup_process_name_by_pid(pid: u32) -> Option<String> {
    let tasklist = system32_exe("tasklist.exe");
    let args = vec![
        "/FI".into(),
        format!("PID eq {pid}"),
        "/FO".into(),
        "CSV".into(),
        "/NH".into(),
    ];
    let out = exec::capture(
        &tasklist,
        &args,
        None,
        exec::Options::quiet(Duration::from_secs(3)),
    )
    .ok()?;
    parse_tasklist_csv(&out.text).remove(&pid).map(|m| m.name)
}

/// 结束高权限 / 跨账户进程所需的 Win32 补充能力：
/// - 直接 `TerminateProcess`：同用户普通/高完整性进程，不依赖 taskkill 内部申请的权限组合；
/// - 必要时经 UAC「runas」以管理员身份运行 `taskkill /PID /T /F`（隐藏控制台，仅针对已核验的单个 PID 树）。
#[cfg(windows)]
mod win32_kill {
    use std::{os::windows::ffi::OsStrExt, time::Duration};

    use windows::{
        core::{w, PCWSTR},
        Win32::{
            Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0},
            System::Threading::{
                GetExitCodeProcess, OpenProcess, TerminateProcess, WaitForSingleObject,
                PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
            },
            UI::Shell::{
                IsUserAnAdmin, ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOCLOSEPROCESS,
                SHELLEXECUTEINFOW,
            },
            UI::WindowsAndMessaging::SW_HIDE,
        },
    };

    use super::system32_exe;

    const ERROR_ACCESS_DENIED: u32 = 5;
    const ERROR_INVALID_PARAMETER: u32 = 87;
    const ERROR_CANCELLED: u32 = 1223;

    fn error_code(error: &windows::core::Error) -> u32 {
        (error.code().0 as u32) & 0xFFFF
    }

    fn close(handle: HANDLE) {
        if !handle.0.is_null() {
            let _ = unsafe { CloseHandle(handle) };
        }
    }

    /// 打开「仅等待退出」句柄：目标退出后等待立即返回，之后即使 PID 被复用也不会误判为已结束。
    pub(super) fn open_exit_watch(pid: u32) -> Option<HANDLE> {
        match unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, pid) } {
            Ok(handle) if !handle.0.is_null() => Some(handle),
            Ok(handle) => {
                close(handle);
                None
            }
            Err(_) => None,
        }
    }

    pub(super) fn close_exit_watch(handle: Option<HANDLE>) {
        if let Some(handle) = handle {
            close(handle);
        }
    }

    /// 等待目标退出（最多 `timeout`）。
    pub(super) fn wait_exit(handle: HANDLE, timeout: Duration) -> bool {
        let millis = timeout.as_millis().clamp(1, 30_000) as u32;
        unsafe { WaitForSingleObject(handle, millis) == WAIT_OBJECT_0 }
    }

    /// 当前权限能否直接打开目标进程并结束（用于扫描时预判是否需要在界面提示「需授权」）。
    pub(super) fn can_terminate_directly(pid: u32) -> bool {
        match unsafe { OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, false, pid) } {
            Ok(handle) => {
                close(handle);
                true
            }
            Err(_) => false,
        }
    }

    #[derive(Debug)]
    pub(super) enum DirectKill {
        Killed,
        AlreadyGone,
        AccessDenied,
        Failed(String),
    }

    /// 直接 `OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE)` + `TerminateProcess`，并等待退出确认。
    pub(super) fn terminate_directly(pid: u32, wait: Duration) -> DirectKill {
        let handle = match unsafe { OpenProcess(PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, false, pid) }
        {
            Ok(handle) if !handle.0.is_null() => handle,
            Ok(handle) => {
                close(handle);
                return DirectKill::Failed("打开进程失败".into());
            }
            Err(error) => {
                return match error_code(&error) {
                    ERROR_ACCESS_DENIED => DirectKill::AccessDenied,
                    ERROR_INVALID_PARAMETER => DirectKill::AlreadyGone,
                    code => DirectKill::Failed(format!("打开进程失败（Win32 错误码 {code}）")),
                };
            }
        };
        if let Err(error) = unsafe { TerminateProcess(handle, 1) } {
            let code = error_code(&error);
            close(handle);
            return match code {
                ERROR_ACCESS_DENIED => DirectKill::AccessDenied,
                ERROR_INVALID_PARAMETER => DirectKill::AlreadyGone,
                _ => DirectKill::Failed(format!("TerminateProcess 失败（Win32 错误码 {code}）")),
            };
        }
        let exited = wait_exit(handle, wait);
        close(handle);
        if exited {
            DirectKill::Killed
        } else {
            DirectKill::Failed("已发送结束请求，但进程未在预期时间内退出".into())
        }
    }

    /// 当前应用是否已以管理员身份运行（已提权则无需再走 UAC）。
    pub(super) fn is_current_process_elevated() -> bool {
        unsafe { IsUserAnAdmin().as_bool() }
    }

    #[derive(Debug, PartialEq, Eq)]
    pub(super) enum ElevatedKill {
        Finished { code: u32 },
        TimedOut,
    }

    /// 经 UAC「runas」以管理员身份运行 `taskkill /PID {pid} /T /F`（隐藏控制台，只结束这一个 PID 树）。
    pub(super) fn run_elevated_taskkill(pid: u32, wait: Duration) -> Result<ElevatedKill, String> {
        let _com =
            crate::icons::ComGuard::new().map_err(|_| "无法准备用户授权环境".to_string())?;
        let exe = system32_exe("taskkill.exe");
        let exe_wide: Vec<u16> = exe.as_os_str().encode_wide().chain(Some(0)).collect();
        let params = format!("/PID {pid} /T /F");
        let params_wide: Vec<u16> = params.encode_utf16().chain(Some(0)).collect();
        let mut info = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_FLAG_NO_UI,
            lpVerb: w!("runas"),
            lpFile: PCWSTR(exe_wide.as_ptr()),
            lpParameters: PCWSTR(params_wide.as_ptr()),
            nShow: SW_HIDE.0,
            ..Default::default()
        };
        if let Err(error) = unsafe { ShellExecuteExW(&mut info) } {
            let code = error_code(&error);
            return Err(match code {
                ERROR_CANCELLED => "需要管理员授权，已取消授权请求".into(),
                ERROR_ACCESS_DENIED => "管理员授权被拒绝".into(),
                _ => format!("无法请求管理员授权（Win32 错误码 {code}）"),
            });
        }
        if info.hProcess.0.is_null() {
            return Ok(ElevatedKill::Finished { code: 0 });
        }
        let millis = wait.as_millis().clamp(1, 120_000) as u32;
        let waited = unsafe { WaitForSingleObject(info.hProcess, millis) };
        let mut exit_code: u32 = u32::MAX;
        if waited == WAIT_OBJECT_0 {
            let _ = unsafe { GetExitCodeProcess(info.hProcess, &mut exit_code) };
        }
        close(info.hProcess);
        if waited != WAIT_OBJECT_0 {
            return Ok(ElevatedKill::TimedOut);
        }
        Ok(ElevatedKill::Finished { code: exit_code })
    }
}

/// 确认目标进程已真正退出：优先用退出监视句柄等待；拿不到句柄（如系统服务）时轮询进程表。
#[cfg(windows)]
fn wait_until_gone(
    watch: &mut Option<windows::Win32::Foundation::HANDLE>,
    pid: u32,
    timeout: Duration,
) -> bool {
    if let Some(handle) = *watch {
        if win32_kill::wait_exit(handle, timeout) {
            win32_kill::close_exit_watch(watch.take());
            return true;
        }
        return lookup_process_name_by_pid(pid).is_none();
    }
    let started = std::time::Instant::now();
    loop {
        if lookup_process_name_by_pid(pid).is_none() {
            return true;
        }
        if started.elapsed() >= timeout {
            return false;
        }
        std::thread::sleep(Duration::from_millis(120));
    }
}

#[cfg(windows)]
fn finish_kill_success(
    process_name: &str,
    pid: u32,
    watch: &mut Option<windows::Win32::Foundation::HANDLE>,
) -> String {
    win32_kill::close_exit_watch(watch.take());
    crate::log_info!("端口哨兵已结束进程：{process_name}（PID {pid}）");
    format!("已结束 {process_name}（PID {pid}）")
}

/// 把 `taskkill` 的多行本地化输出压成单行短句，便于在原面板内展示。
fn compact_error_text(raw: &str) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut limited: String = collapsed.chars().take(180).collect();
    if collapsed.chars().count() > 180 {
        limited.push('…');
    }
    limited
}

/// 识别 `taskkill` 的拒绝访问输出（中英文系统）。
fn is_access_denied_text(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    text.contains("拒绝访问") || lower.contains("access is denied") || lower.contains("access denied")
}

#[cfg(windows)]
fn kill_port_process_sync(
    pid: u32,
    expected_process_name: Option<&str>,
) -> Result<String, String> {
    let self_pid = std::process::id();
    if pid == 0 || pid == 4 || pid == self_pid {
        check_kill_guard(pid, expected_process_name.unwrap_or_default(), self_pid)?;
    }
    let Some(process_name) =
        lookup_process_name_by_pid(pid).filter(|name| !name.trim().is_empty())
    else {
        return Err(format!("该进程已退出（PID {pid}）"));
    };
    check_kill_guard(pid, &process_name, self_pid)?;
    verify_expected_process_name(pid, &process_name, expected_process_name)?;

    let mut watch = win32_kill::open_exit_watch(pid);
    let mut failure_notes: Vec<String> = Vec::new();
    let mut access_denied = false;

    // 1) 常规路径：taskkill /PID /T /F（顺带清理子进程树）。
    let taskkill = system32_exe("taskkill.exe");
    let args = vec!["/PID".into(), pid.to_string(), "/T".into(), "/F".into()];
    match exec::capture(
        &taskkill,
        &args,
        None,
        exec::Options::quiet(Duration::from_secs(5)),
    ) {
        Ok(out) if out.code == 0 => {
            if wait_until_gone(&mut watch, pid, Duration::from_secs(2)) {
                return Ok(finish_kill_success(&process_name, pid, &mut watch));
            }
            failure_notes.push("taskkill 返回成功但进程仍未退出".into());
        }
        Ok(out) => {
            if is_access_denied_text(&out.text) {
                access_denied = true;
            } else {
                let detail = compact_error_text(&out.text);
                failure_notes.push(if detail.is_empty() {
                    "taskkill 未能结束进程".into()
                } else {
                    format!("taskkill 未能结束进程：{detail}")
                });
            }
            if lookup_process_name_by_pid(pid).is_none() {
                win32_kill::close_exit_watch(watch.take());
                return Ok(format!("{process_name}（PID {pid}）已退出"));
            }
        }
        Err(error) => failure_notes.push(format!("taskkill 未能完成：{}", error.text())),
    }

    // 2) 直接 Win32 TerminateProcess：同用户高完整性进程可能被 taskkill 的权限组合挡住，直接结束可绕过。
    match win32_kill::terminate_directly(pid, Duration::from_secs(3)) {
        win32_kill::DirectKill::Killed => {
            return Ok(finish_kill_success(&process_name, pid, &mut watch));
        }
        win32_kill::DirectKill::AlreadyGone => {
            win32_kill::close_exit_watch(watch.take());
            return Ok(format!("{process_name}（PID {pid}）已退出"));
        }
        win32_kill::DirectKill::AccessDenied => access_denied = true,
        win32_kill::DirectKill::Failed(note) => failure_notes.push(note),
    }

    // 3) 普通权限不足（其他账户的 SYSTEM 服务等）：经 UAC 以管理员身份再次执行 taskkill。
    if access_denied && !win32_kill::is_current_process_elevated() {
        match win32_kill::run_elevated_taskkill(pid, Duration::from_secs(45)) {
            Ok(win32_kill::ElevatedKill::Finished { code: 0 }) => {
                if wait_until_gone(&mut watch, pid, Duration::from_secs(3)) {
                    return Ok(finish_kill_success(&process_name, pid, &mut watch));
                }
                failure_notes.push("管理员权限下进程仍未退出".into());
            }
            // taskkill 退出码 128：进程已不存在。
            Ok(win32_kill::ElevatedKill::Finished { code: 128 }) => {
                win32_kill::close_exit_watch(watch.take());
                return Ok(format!("{process_name}（PID {pid}）已退出"));
            }
            Ok(win32_kill::ElevatedKill::Finished { code }) => {
                failure_notes
                    .push(format!("管理员权限下仍无法结束进程（taskkill 退出码 {code}）"));
            }
            Ok(win32_kill::ElevatedKill::TimedOut) => {
                failure_notes.push("等待管理员授权或结束操作超时".into());
            }
            Err(reason) => failure_notes.push(reason),
        }
    }

    win32_kill::close_exit_watch(watch.take());
    let reason = if failure_notes.is_empty() {
        "权限不足，需要管理员授权（目标可能属于其他账户或系统服务）".into()
    } else {
        failure_notes.join("；")
    };
    Err(format!("无法结束进程 {process_name}（PID {pid}）：{reason}"))
}

#[cfg(not(windows))]
fn kill_port_process_sync(
    _pid: u32,
    _expected_process_name: Option<&str>,
) -> Result<String, String> {
    Err("当前系统暂不支持本地端口结束操作".into())
}

/// 扫描当前本机 TCP `LISTEN` 监听端口列表（异步放后台线程池，避免卡住主线程）。
#[tauri::command]
pub async fn list_listening_ports() -> Result<Vec<ListeningPortEntry>, String> {
    tauri::async_runtime::spawn_blocking(scan_listening_ports_sync)
        .await
        .map_err(|_| "端口扫描任务被中断".to_string())?
}

/// 安全结束指定监听端口对应的进程（内置系统核心进程、自身进程强保护与进程名防 PID 复用二次核验）。
#[tauri::command]
pub async fn kill_port_process(
    window: tauri::WebviewWindow,
    pid: u32,
    expected_process_name: Option<String>,
) -> Result<String, String> {
    crate::window_guard::ensure_window(&window, crate::window_guard::BAR, "结束端口占用进程")?;
    tauri::async_runtime::spawn_blocking(move || {
        kill_port_process_sync(pid, expected_process_name.as_deref())
    })
    .await
    .map_err(|_| "结束进程任务被中断".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_netstat_handles_ipv4_ipv6_and_ignores_non_listening() {
        let sample = "\
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       980
  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       12345
  TCP    [::]:5173              [::]:0                 LISTENING       12345
  TCP    [::1]:8080             [::]:0                 LISTENING       22222
  TCP    127.0.0.1:5173         127.0.0.1:54321        ESTABLISHED     12345
  TCP    127.0.0.1:3000         0.0.0.0:0              侦听            33333
";
        let sockets = parse_netstat_listening_output(sample);
        assert_eq!(sockets.len(), 5);
        assert_eq!(
            sockets[1],
            RawListeningSocket {
                addr: "127.0.0.1".into(),
                port: 5173,
                pid: 12345
            }
        );
        assert_eq!(sockets[3].addr, "[::1]");
        assert_eq!(sockets[3].port, 8080);
        assert_eq!(sockets[4].port, 3000);
    }

    #[test]
    fn parse_tasklist_csv_and_cim_json_extract_memory_and_command_line() {
        let csv = "\
\"node.exe\",\"12345\",\"Console\",\"1\",\"153,600 K\"
\"svchost.exe\",\"980\",\"Services\",\"0\",\"24,576 K\"
";
        let tl = parse_tasklist_csv(csv);
        assert_eq!(tl.get(&12345).unwrap().name, "node.exe");
        assert!((tl.get(&12345).unwrap().memory_mb - 150.0).abs() < 0.2);

        let cim_single = r#"{"ProcessId":12345,"Name":"node.exe","WorkingSetSize":157286400,"CommandLine":"node.exe vite --port 5173"}"#;
        let cim = parse_cim_process_json(cim_single);
        assert_eq!(cim.get(&12345).unwrap().command_line, "node.exe vite --port 5173");
        assert!((cim.get(&12345).unwrap().memory_mb - 150.0).abs() < 0.2);
    }

    #[test]
    fn check_kill_guard_blocks_all_core_system_processes_and_self() {
        let self_pid = 8888;
        assert!(check_kill_guard(0, "Idle", self_pid).is_err());
        assert!(check_kill_guard(4, "System", self_pid).is_err());
        assert!(check_kill_guard(self_pid, "DesktopHub-Lite.exe", self_pid).is_err());

        for name in [
            "System",
            "Idle",
            "svchost.exe",
            "CSRSS.EXE",
            "lsass.exe",
            "wininit.exe",
            "services.exe",
            "explorer.exe",
            "dwm.exe",
            "DesktopHub-Lite.exe",
        ] {
            let err = check_kill_guard(1200, name, self_pid).unwrap_err();
            assert!(
                err.contains("受保护") || err.contains("拦截"),
                "核心进程 {name} 必须返回明确中文拦截提示：{err}"
            );
        }

        // 普通开发进程允许结束
        assert!(check_kill_guard(12345, "node.exe", self_pid).is_ok());
        assert!(check_kill_guard(23456, "python.exe", self_pid).is_ok());
    }

    #[test]
    fn build_entries_dedupes_ipv4_ipv6_and_prioritizes_dev_servers() {
        let sockets = vec![
            RawListeningSocket { addr: "0.0.0.0".into(), port: 135, pid: 980 },
            RawListeningSocket { addr: "[::]:5173".into(), port: 5173, pid: 12345 },
            RawListeningSocket { addr: "127.0.0.1".into(), port: 5173, pid: 12345 },
            RawListeningSocket { addr: "127.0.0.1".into(), port: 3000, pid: 22222 },
        ];
        let mut meta = HashMap::new();
        meta.insert(
            980,
            ProcessMeta {
                name: "svchost.exe".into(),
                memory_mb: 24.0,
                command_line: "svchost.exe -k rpcss".into(),
            },
        );
        meta.insert(
            12345,
            ProcessMeta {
                name: "node.exe".into(),
                memory_mb: 142.5,
                command_line: "node vite --port 5173".into(),
            },
        );
        meta.insert(
            22222,
            ProcessMeta {
                name: "python.exe".into(),
                memory_mb: 68.0,
                command_line: "python -m uvicorn main:app --port 3000".into(),
            },
        );

        let entries = build_listening_port_entries(sockets, &meta, 9999);
        assert_eq!(entries.len(), 3);
        // 开发服务排在前面且按端口号升序
        assert_eq!(entries[0].port, 3000);
        assert!(entries[0].is_dev_likely);
        assert!(!entries[0].protected);

        assert_eq!(entries[1].port, 5173);
        assert_eq!(entries[1].addr, "127.0.0.1");
        assert!(entries[1].is_dev_likely);

        assert_eq!(entries[2].port, 135);
        assert!(!entries[2].is_dev_likely);
        assert!(entries[2].protected);
    }

    #[test]
    fn verify_expected_process_name_matches_case_and_exe_suffix_and_blocks_pid_reuse() {
        assert!(process_names_match("Node.EXE", "node"));
        assert!(process_names_match("C:\\Program Files\\nodejs\\node.exe", "node.exe"));
        assert!(process_names_match("python", "PYTHON.exe"));
        assert!(!process_names_match("chrome.exe", "node.exe"));
        assert!(!process_names_match("", "node.exe"));

        // 匹配或未传期望进程名时放行
        assert!(verify_expected_process_name(12345, "node.exe", Some("Node")).is_ok());
        assert!(verify_expected_process_name(12345, "node.exe", None).is_ok());
        assert!(verify_expected_process_name(12345, "node.exe", Some("   ")).is_ok());

        // PID 复用为其他进程时必须拒绝强杀并给出中文安全提示
        let err = verify_expected_process_name(12345, "postgres.exe", Some("node.exe")).unwrap_err();
        assert!(err.contains("postgres.exe") && err.contains("node.exe") && err.contains("复用"));
    }

    #[test]
    fn placeholder_process_name_is_ignored_for_pid_reuse_check() {
        assert!(is_placeholder_process_name("PID 6048"));
        assert!(is_placeholder_process_name("pid 12345"));
        assert!(is_placeholder_process_name("  PID 7  "));
        assert!(!is_placeholder_process_name("node.exe"));
        assert!(!is_placeholder_process_name("PID "));
        assert!(!is_placeholder_process_name("PID abc"));
        assert!(!is_placeholder_process_name("PID 12x"));
        assert!(!is_placeholder_process_name("myPID 12"));
        assert!(!is_placeholder_process_name(""));

        // 扫描未取到进程名产生的占位符不应把真实进程误判成 PID 复用而拒绝结束。
        assert!(verify_expected_process_name(6048, "mysqld.exe", Some("PID 6048")).is_ok());
        // 真实进程名仍必须参与校验。
        assert!(verify_expected_process_name(6048, "mysqld.exe", Some("node.exe")).is_err());
    }

    #[test]
    fn protected_and_self_entries_never_require_elevation() {
        assert!(!entry_requires_elevation(4, true, 9999));
        assert!(!entry_requires_elevation(9999, false, 9999));
        assert!(!entry_requires_elevation(0, false, 9999));
    }

    #[test]
    fn taskkill_failures_are_compacted_and_access_denied_is_recognized() {
        let raw = "错误: 无法终止 PID 5636 (属于 PID 6048 子进程)的进程。\n原因: 拒绝访问。\n错误: 无法终止 PID 6048 的进程。";
        assert!(is_access_denied_text(raw));
        assert!(is_access_denied_text("ERROR: The process could not be terminated.\nAccess is denied."));
        assert!(!is_access_denied_text("ERROR: Invalid argument/option"));

        let compact = compact_error_text(raw);
        assert!(!compact.contains('\n'));
        assert!(compact.contains("拒绝访问"));
        assert!(compact_error_text(&"很长".repeat(200)).chars().count() <= 181);
    }
}
