//! 崩退绝对安全还原守护与 OS 原始状态原子备份。
//!
//! 保障三层必还原机制：
//! 1. 正常关闭「系统通知独占」或点击「一键还原」时立即按备份精准还原并删除备份；
//! 2. `RunEvent::Exit` 与自定义 `panic::set_hook` 自动触发同步还原；
//! 3. 双跳脱离进程树守护：`current_exe --takeover-guard-detach <pid> --backup <path>`
//!    再拉起 `--takeover-guard <pid> --backup <path>` 后即刻退出，使其脱离任务管理器进程树，
//!    压缩工作集内存并阻塞于 `WaitForSingleObject(pid, INFINITE)`（0% CPU）；
//!    主进程退出/崩退/强杀且互斥锁释放后，若备份仍在则立刻还原 OS 状态并删除备份。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// 注册表 DWORD 值的原始存在性与数值记录。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegistryDwordBackup {
    pub existed: bool,
    pub value: Option<u32>,
}

/// 修改持久性 OS 通知设置前落盘的原子备份文件结构。
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OsTakeoverBackup {
    pub version: u32,
    pub data_dir: String,
    /// `"quiet_hours_com"` 或 `"registry_noc"`。
    pub method: String,
    #[serde(default)]
    pub quiet_hours_profile: Option<String>,
    #[serde(default)]
    pub noc_toasts_enabled: Option<RegistryDwordBackup>,
}

/// 命令行守护 / 紧急还原入口参数。
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TakeoverCliAction {
    GuardDetach { pid: u32, backup: PathBuf },
    GuardWatch { pid: u32, backup: PathBuf },
    RestoreManual { backup: Option<PathBuf> },
}

/// 解析进程启动参数中的守护与紧急还原命令（纯函数，不接触 OS）。
pub fn parse_cli_args(args: &[String]) -> Option<TakeoverCliAction> {
    let mut i = 1usize;
    while i < args.len() {
        match args[i].as_str() {
            "--takeover-guard-detach" => {
                let pid = args.get(i + 1)?.parse::<u32>().ok()?;
                let backup = extract_backup_flag(args, i + 2)?;
                return Some(TakeoverCliAction::GuardDetach { pid, backup });
            }
            "--takeover-guard" => {
                let pid = args.get(i + 1)?.parse::<u32>().ok()?;
                let backup = extract_backup_flag(args, i + 2)?;
                return Some(TakeoverCliAction::GuardWatch { pid, backup });
            }
            "--restore-takeover" => {
                let backup = extract_backup_flag(args, i + 1);
                return Some(TakeoverCliAction::RestoreManual { backup });
            }
            _ => i += 1,
        }
    }
    None
}

fn extract_backup_flag(args: &[String], start: usize) -> Option<PathBuf> {
    let mut i = start;
    while i < args.len() {
        if args[i] == "--backup" {
            let val = args.get(i + 1)?.trim();
            if val.is_empty() {
                return None;
            }
            return Some(PathBuf::from(val));
        }
        i += 1;
    }
    None
}

/// 原子写入备份文件并在返回成功前读回校验完全一致。
pub fn save_backup_atomic(path: &Path, backup: &OsTakeoverBackup) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建备份目录失败：{e}"))?;
        }
    }
    let bytes = serde_json::to_vec_pretty(backup).map_err(|e| format!("序列化 OS 备份失败：{e}"))?;
    crate::storage::write_file_atomic(path, &bytes)?;
    // 写后读回核验：确保备份真实可读且结构一致，才允许修改 OS 状态。
    let verify_bytes = std::fs::read(path).map_err(|e| format!("校验 OS 备份读取失败：{e}"))?;
    let parsed: OsTakeoverBackup =
        serde_json::from_slice(&verify_bytes).map_err(|e| format!("校验 OS 备份解析失败：{e}"))?;
    if &parsed != backup {
        return Err("校验 OS 备份内容不一致，已中止系统修改".into());
    }
    Ok(())
}

/// 读取已有备份文件；不存在返回 `Ok(None)`，损坏则返回错误并保留原文件。
pub fn load_backup(path: &Path) -> Result<Option<OsTakeoverBackup>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let bytes = std::fs::read(path).map_err(|e| format!("读取 OS 备份失败：{e}"))?;
    let parsed: OsTakeoverBackup =
        serde_json::from_slice(&bytes).map_err(|e| format!("解析 OS 备份失败：{e}"))?;
    if parsed.version != 1 {
        return Err(format!("不支持的 OS 备份版本：{}", parsed.version));
    }
    Ok(Some(parsed))
}

/// 安全移除备份文件（缺失忽略）。
pub fn remove_backup(path: &Path) {
    match std::fs::remove_file(path) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => crate::log_warn!("删除 OS 备份文件失败（{}）：{e}", path.display()),
    }
}

/// 生成按数据目录哈希隔离的命名互斥锁名（Windows 下大小写不敏感）。
pub fn instance_mutex_name(data_dir: &Path) -> String {
    let lower = data_dir
        .to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase();
    let hash = lower.bytes().fold(0xcbf2_9ce4_8422_2325u64, |acc, b| {
        (acc ^ b as u64).wrapping_mul(0x0100_0000_01b3)
    });
    format!("Local\\DesktopHubLite-Takeover-{hash:016x}")
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::os::windows::process::CommandExt;
    use std::process::Command;
    use windows::core::HSTRING;
    use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE};
    use windows::Win32::System::Threading::{
        CreateMutexW, GetCurrentProcess, OpenMutexW, OpenProcess, SetProcessWorkingSetSize,
        WaitForSingleObject, CREATE_NEW_PROCESS_GROUP, DETACHED_PROCESS, INFINITE,
        PROCESS_SYNCHRONIZE, SYNCHRONIZATION_SYNCHRONIZE,
    };

    /// 主实例生命周期互斥锁句柄；进程结束或强杀后由内核自动释放。
    pub struct InstanceMutexGuard {
        handle: HANDLE,
    }

    // Win32 命名互斥锁句柄可跨线程安全持有与关闭。
    unsafe impl Send for InstanceMutexGuard {}
    unsafe impl Sync for InstanceMutexGuard {}

    impl Drop for InstanceMutexGuard {
        fn drop(&mut self) {
            if !self.handle.is_invalid() {
                unsafe {
                    let _ = CloseHandle(self.handle);
                }
            }
        }
    }

    pub fn acquire_instance_mutex(data_dir: &Path) -> Option<InstanceMutexGuard> {
        let name = HSTRING::from(instance_mutex_name(data_dir));
        unsafe {
            let handle = CreateMutexW(None, false, &name).ok()?;
            if GetLastError() == ERROR_ALREADY_EXISTS {
                let _ = CloseHandle(handle);
                return None;
            }
            Some(InstanceMutexGuard { handle })
        }
    }

    pub fn is_instance_running(data_dir: &Path) -> bool {
        let name = HSTRING::from(instance_mutex_name(data_dir));
        unsafe {
            match OpenMutexW(SYNCHRONIZATION_SYNCHRONIZE, false, &name) {
                Ok(handle) => {
                    let _ = CloseHandle(handle);
                    true
                }
                Err(_) => false,
            }
        }
    }

    fn spawn_exe(mode: &str, pid: u32, backup_path: &Path) -> Result<(), String> {
        let exe = std::env::current_exe().map_err(|e| format!("无法获取当前程序路径：{e}"))?;
        let flags = CREATE_NEW_PROCESS_GROUP.0 | DETACHED_PROCESS.0;
        Command::new(exe)
            .args([mode, &pid.to_string(), "--backup"])
            .arg(backup_path)
            .creation_flags(flags)
            .spawn()
            .map_err(|e| format!("启动接管守护进程失败：{e}"))?;
        Ok(())
    }

    pub fn spawn_detached_guard(backup_path: &Path) -> Result<(), String> {
        spawn_exe("--takeover-guard-detach", std::process::id(), backup_path)
    }

    pub fn run_guard_detach(pid: u32, backup_path: &Path) {
        // 二次拉起后当前中转进程立刻退出，使真实守护进程脱离主进程树。
        let _ = spawn_exe("--takeover-guard", pid, backup_path);
    }

    pub fn run_guard_watch(pid: u32, backup_path: &Path) {
        unsafe {
            // 尽量收缩驻留内存，等待期间保持极低占用与 0% CPU。
            let _ = SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX);
            if let Ok(proc_handle) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
                let _ = WaitForSingleObject(proc_handle, INFINITE);
                let _ = CloseHandle(proc_handle);
            }
        }
        // 给内核与刚重启的接棒实例极短窗口，避免误还原仍在运行的新实例设置。
        std::thread::sleep(std::time::Duration::from_millis(120));
        if !backup_path.exists() {
            return;
        }
        if let Ok(Some(backup)) = load_backup(backup_path) {
            if !is_instance_running(Path::new(&backup.data_dir)) {
                let _ = super::super::notify_suppress::restore_from_backup_file(backup_path);
            }
        } else {
            let _ = super::super::notify_suppress::restore_from_backup_file(backup_path);
        }
    }
}

#[cfg(not(windows))]
mod platform {
    use super::*;
    pub struct InstanceMutexGuard;
    pub fn acquire_instance_mutex(_data_dir: &Path) -> Option<InstanceMutexGuard> {
        Some(InstanceMutexGuard)
    }
    pub fn is_instance_running(_data_dir: &Path) -> bool {
        false
    }
    pub fn spawn_detached_guard(_backup_path: &Path) -> Result<(), String> {
        Ok(())
    }
    pub fn run_guard_detach(_pid: u32, _backup_path: &Path) {}
    pub fn run_guard_watch(_pid: u32, _backup_path: &Path) {}
}

pub use platform::{
    acquire_instance_mutex, is_instance_running, run_guard_detach, run_guard_watch,
    spawn_detached_guard, InstanceMutexGuard,
};

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(1);

    fn temp_dir() -> PathBuf {
        let base = std::env::var("HUB_LITE_TEST_ROOT")
            .expect("隔离测试必须指定 HUB_LITE_TEST_ROOT");
        let dir = PathBuf::from(base).join(format!(
            "takeover-guard-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).expect("创建临时测试目录失败");
        dir
    }

    #[test]
    fn backup_save_load_and_remove_round_trip() {
        let dir = temp_dir();
        let path = dir.join("takeover-os-backup.json");
        let backup = OsTakeoverBackup {
            version: 1,
            data_dir: dir.to_string_lossy().into_owned(),
            method: "quiet_hours_com".into(),
            quiet_hours_profile: Some("Microsoft.QuietHoursProfile.Unrestricted".into()),
            noc_toasts_enabled: Some(RegistryDwordBackup {
                existed: false,
                value: None,
            }),
        };
        save_backup_atomic(&path, &backup).expect("原子保存备份应成功");
        let loaded = load_backup(&path)
            .expect("读取备份不应失败")
            .expect("备份应存在");
        assert_eq!(loaded, backup);
        remove_backup(&path);
        assert!(load_backup(&path).expect("缺失备份应返回 None").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_or_unsupported_backup_returns_error_without_silent_loss() {
        let dir = temp_dir();
        let path = dir.join("takeover-os-backup.json");
        std::fs::write(&path, b"{not valid json").expect("写入损坏样例失败");
        assert!(load_backup(&path).is_err());

        std::fs::write(
            &path,
            br#"{"version":99,"dataDir":"D:\\test","method":"quiet_hours_com"}"#,
        )
        .expect("写入高版本样例失败");
        assert!(load_backup(&path).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cli_args_parser_handles_all_modes_and_invalid_inputs() {
        let args = |items: &[&str]| items.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(
            parse_cli_args(&args(&[
                "app.exe",
                "--takeover-guard-detach",
                "1234",
                "--backup",
                r"D:\tmp\b.json"
            ])),
            Some(TakeoverCliAction::GuardDetach {
                pid: 1234,
                backup: PathBuf::from(r"D:\tmp\b.json")
            })
        );
        assert_eq!(
            parse_cli_args(&args(&[
                "app.exe",
                "--takeover-guard",
                "5678",
                "--backup",
                r"D:\tmp\b.json"
            ])),
            Some(TakeoverCliAction::GuardWatch {
                pid: 5678,
                backup: PathBuf::from(r"D:\tmp\b.json")
            })
        );
        assert_eq!(
            parse_cli_args(&args(&["app.exe", "--restore-takeover"])),
            Some(TakeoverCliAction::RestoreManual { backup: None })
        );
        assert_eq!(
            parse_cli_args(&args(&[
                "app.exe",
                "--restore-takeover",
                "--backup",
                r"D:\tmp\b.json"
            ])),
            Some(TakeoverCliAction::RestoreManual {
                backup: Some(PathBuf::from(r"D:\tmp\b.json"))
            })
        );
        assert_eq!(
            parse_cli_args(&args(&["app.exe", "--takeover-guard", "not-a-pid"])),
            None
        );
        assert_eq!(parse_cli_args(&args(&["app.exe"])), None);
    }

    #[test]
    fn instance_mutex_name_is_stable_and_case_insensitive() {
        let a = instance_mutex_name(Path::new(r"D:\DesktopHub-Data\"));
        let b = instance_mutex_name(Path::new(r"d:/desktophub-data"));
        let c = instance_mutex_name(Path::new(r"D:\Other-Data"));
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert!(a.starts_with("Local\\DesktopHubLite-Takeover-"));
    }
}
