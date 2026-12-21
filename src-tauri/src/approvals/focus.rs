//! 通用智能体窗口唤出：
//! - `Orca` 优先走 `activate_orca_worktree(selector)` + 可靠置前 `bring_hwnd_to_foreground`；
//! - `DSH` / `Codex` 优先沿来源 `pid` 进程树向上回溯查找可见顶层窗口，
//!   次选按已知宿主进程名（DeepSeek Harness / codex / Cursor / Code / WindowsTerminal / pwsh 等）
//!   结合窗口标题中的 `project_name` 匹配得分最高的窗口并强制置前。

use std::collections::HashMap;

/// 根据父进程映射表沿进程树向上追溯最多 `max_depth` 层（不含 `start_pid` 自身之前先返回自身）。
pub fn collect_ancestor_pids(
    start_pid: u32,
    parent_map: &HashMap<u32, u32>,
    max_depth: usize,
) -> Vec<u32> {
    if start_pid == 0 {
        return Vec::new();
    }
    let mut chain = vec![start_pid];
    let mut cur = start_pid;
    for _ in 0..max_depth {
        let Some(&ppid) = parent_map.get(&cur) else {
            break;
        };
        if ppid == 0 || ppid == cur || chain.contains(&ppid) {
            break;
        }
        chain.push(ppid);
        cur = ppid;
    }
    chain
}

fn known_host_score(source_lower: &str, exe_lower: &str) -> u32 {
    if matches!(exe_lower, "explorer.exe" | "services.exe" | "wininit.exe" | "csrss.exe") {
        return 0;
    }
    match source_lower {
        "dsh" => match exe_lower {
            "deepseek harness.exe" | "dsh.exe" => 90,
            "electron.exe" => 40,
            _ => 0,
        },
        "codex" => match exe_lower {
            "codex.exe" => 95,
            "windowsterminal.exe" => 65,
            "pwsh.exe" | "powershell.exe" | "cmd.exe" => 55,
            "cursor.exe" | "code.exe" => 50,
            _ => 0,
        },
        "orca" => {
            if exe_lower == "orca.exe" {
                100
            } else {
                0
            }
        }
        _ => 0,
    }
}

/// 为某个可见顶层窗口候选打分（分数越高越匹配，0 表示不匹配）。
pub fn score_agent_window_candidate(
    source: &str,
    exe_name: &str,
    window_title: &str,
    project_name: Option<&str>,
    app_hint: Option<&str>,
) -> u32 {
    let source_lower = source.trim().to_ascii_lowercase();
    let exe_lower = exe_name.trim().to_ascii_lowercase();
    let title_lower = window_title.trim().to_ascii_lowercase();

    let mut score = known_host_score(&source_lower, &exe_lower);
    if let Some(hint) = app_hint.map(str::trim).filter(|s| !s.is_empty()) {
        let hint_lower = hint.to_ascii_lowercase();
        let exe_stem = exe_lower.strip_suffix(".exe").unwrap_or(&exe_lower);
        if exe_lower == hint_lower || exe_stem == hint_lower || exe_lower.contains(&hint_lower) {
            score = score.max(85);
        } else if title_lower.contains(&hint_lower) {
            score = score.max(45);
        }
    }

    if score == 0 {
        return 0;
    }

    if let Some(project) = project_name.map(str::trim).filter(|s| s.chars().count() >= 2) {
        let proj_lower = project.to_ascii_lowercase();
        if title_lower.contains(&proj_lower) {
            score += 50;
        }
    }

    score
}

#[cfg(windows)]
pub(crate) fn bring_hwnd_to_foreground(hwnd: windows::Win32::Foundation::HWND) {
    use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
    use windows::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, IsIconic,
        SetForegroundWindow, ShowWindow, SW_RESTORE,
    };

    unsafe {
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        let fg = GetForegroundWindow();
        let fg_tid = if fg.0.is_null() {
            0
        } else {
            GetWindowThreadProcessId(fg, None)
        };
        let target_tid = GetWindowThreadProcessId(hwnd, None);
        let cur_tid = GetCurrentThreadId();

        let attach_fg = fg_tid != 0 && fg_tid != cur_tid;
        let attach_target = target_tid != 0 && target_tid != cur_tid && target_tid != fg_tid;
        if attach_fg {
            let _ = AttachThreadInput(cur_tid, fg_tid, true);
        }
        if attach_target {
            let _ = AttachThreadInput(cur_tid, target_tid, true);
        }
        let _ = BringWindowToTop(hwnd);
        let _ = SetForegroundWindow(hwnd);
        if attach_target {
            let _ = AttachThreadInput(cur_tid, target_tid, false);
        }
        if attach_fg {
            let _ = AttachThreadInput(cur_tid, fg_tid, false);
        }
    }
}

#[cfg(all(windows, not(test)))]
mod platform {
    use std::collections::HashMap;
    use std::os::windows::io::{FromRawHandle, OwnedHandle};

    use windows::core::{BOOL, PWSTR};
    use windows::Win32::Foundation::{HANDLE, HWND, LPARAM};
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
        IsWindowVisible,
    };

    use super::{bring_hwnd_to_foreground, collect_ancestor_pids, score_agent_window_candidate};

    fn process_parent_map() -> HashMap<u32, u32> {
        let mut map = HashMap::new();
        unsafe {
            let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
                return map;
            };
            let _owned = OwnedHandle::from_raw_handle(snap.0);
            let mut entry = PROCESSENTRY32W::default();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(HANDLE(snap.0), &mut entry).is_ok() {
                loop {
                    map.insert(entry.th32ProcessID, entry.th32ParentProcessID);
                    if Process32NextW(HANDLE(snap.0), &mut entry).is_err() {
                        break;
                    }
                }
            }
        }
        map
    }

    fn process_exe_name(pid: u32) -> Option<String> {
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
                PWSTR(buf.as_mut_ptr()),
                &mut len,
            )
            .ok()?;
            let full = String::from_utf16_lossy(&buf[..len as usize]);
            std::path::Path::new(&full)
                .file_name()
                .and_then(|s| s.to_str())
                .map(str::to_string)
        }
    }

    fn read_window_title(hwnd: HWND) -> String {
        unsafe {
            let len = GetWindowTextLengthW(hwnd);
            if len <= 0 {
                return String::new();
            }
            let mut buf = vec![0u16; (len as usize) + 1];
            let copied = GetWindowTextW(hwnd, &mut buf);
            if copied <= 0 {
                return String::new();
            }
            String::from_utf16_lossy(&buf[..copied as usize])
        }
    }

    struct EnumCtx<'a> {
        self_pid: u32,
        ancestor_chain: &'a [u32],
        source: &'a str,
        project_name: Option<&'a str>,
        app_hint: Option<&'a str>,
        best_pid_hit: Option<(usize, HWND)>,
        best_scored: Option<(u32, HWND)>,
    }

    unsafe extern "system" fn enum_windows_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        if GetWindowTextLengthW(hwnd) <= 0 {
            return BOOL(1);
        }
        let ctx = &mut *(lparam.0 as *mut EnumCtx);
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 || pid == ctx.self_pid {
            return BOOL(1);
        }

        let exe_name = process_exe_name(pid).unwrap_or_default();
        let exe_lower = exe_name.to_ascii_lowercase();
        if matches!(exe_lower.as_str(), "explorer.exe" | "services.exe") {
            return BOOL(1);
        }

        if let Some(depth) = ctx.ancestor_chain.iter().position(|&ap| ap == pid) {
            if ctx
                .best_pid_hit
                .is_none_or(|(best_depth, _)| depth < best_depth)
            {
                ctx.best_pid_hit = Some((depth, hwnd));
            }
        }

        let title = read_window_title(hwnd);
        let score = score_agent_window_candidate(
            ctx.source,
            &exe_name,
            &title,
            ctx.project_name,
            ctx.app_hint,
        );
        if score > 0
            && ctx
                .best_scored
                .is_none_or(|(best_score, _)| score > best_score)
        {
            ctx.best_scored = Some((score, hwnd));
        }
        BOOL(1)
    }

    pub fn focus_non_orca_window(
        source: &str,
        project_name: Option<&str>,
        pid: Option<u32>,
        app_hint: Option<&str>,
    ) -> Result<(), String> {
        let ancestor_chain = pid
            .filter(|&p| p > 0)
            .map(|p| {
                let map = process_parent_map();
                collect_ancestor_pids(p, &map, 6)
            })
            .unwrap_or_default();

        let mut ctx = EnumCtx {
            self_pid: std::process::id(),
            ancestor_chain: &ancestor_chain,
            source,
            project_name,
            app_hint,
            best_pid_hit: None,
            best_scored: None,
        };
        unsafe {
            let _ = EnumWindows(Some(enum_windows_cb), LPARAM(&mut ctx as *mut EnumCtx as isize));
        }
        let target = ctx
            .best_pid_hit
            .map(|(_, hwnd)| hwnd)
            .or_else(|| ctx.best_scored.map(|(_, hwnd)| hwnd));
        let Some(hwnd) = target else {
            return Err(format!("未找到正在运行的 {source} 窗口"));
        };
        bring_hwnd_to_foreground(hwnd);
        Ok(())
    }
}

/// 统一唤出指定智能体应用窗口（Orca 切至对应工作区；DSH/Codex 按进程树及宿主标题置顶）。
#[tauri::command]
pub(crate) async fn focus_agent_window(
    source: String,
    worktree_selector: Option<String>,
    project_name: Option<String>,
    pid: Option<u32>,
    app_hint: Option<String>,
) -> Result<(), String> {
    if source.trim().eq_ignore_ascii_case("orca") {
        return super::orca::activate_orca_worktree(worktree_selector).await;
    }
    #[cfg(test)]
    {
        let _ = (source, project_name, pid, app_hint);
        return Err("测试模式下禁止置前真实智能体窗口".into());
    }
    #[cfg(all(windows, not(test)))]
    {
        tauri::async_runtime::spawn_blocking(move || {
            platform::focus_non_orca_window(
                &source,
                project_name.as_deref(),
                pid,
                app_hint.as_deref(),
            )
        })
        .await
        .map_err(|_| "唤出智能体窗口中断".to_string())?
    }
    #[cfg(all(not(windows), not(test)))]
    {
        let _ = (source, project_name, pid, app_hint);
        Err("仅支持在 Windows 桌面版中唤出智能体窗口".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collect_ancestor_pids_traces_chain_and_stops_on_cycle() {
        let mut map = HashMap::new();
        map.insert(300, 200);
        map.insert(200, 100);
        map.insert(100, 10);
        map.insert(10, 10); // 自环保护
        assert_eq!(collect_ancestor_pids(300, &map, 6), vec![300, 200, 100, 10]);
        assert_eq!(collect_ancestor_pids(300, &map, 2), vec![300, 200, 100]);
        assert!(collect_ancestor_pids(0, &map, 6).is_empty());
    }

    #[test]
    fn score_agent_window_candidate_prefers_matching_host_and_project() {
        let dsh_hit = score_agent_window_candidate(
            "DSH",
            "DeepSeek Harness.exe",
            "DesktopHub-Lite - DeepSeek Harness",
            Some("DesktopHub-Lite"),
            None,
        );
        let dsh_other = score_agent_window_candidate(
            "DSH",
            "DeepSeek Harness.exe",
            "OtherProject",
            Some("DesktopHub-Lite"),
            None,
        );
        assert!(dsh_hit > dsh_other);

        let codex_proj = score_agent_window_candidate(
            "Codex",
            "WindowsTerminal.exe",
            "pwsh - DesktopHub-Lite",
            Some("DesktopHub-Lite"),
            None,
        );
        let codex_explorer = score_agent_window_candidate(
            "Codex",
            "explorer.exe",
            "DesktopHub-Lite",
            Some("DesktopHub-Lite"),
            None,
        );
        assert!(codex_proj > 0);
        assert_eq!(codex_explorer, 0);

        let hinted = score_agent_window_candidate(
            "Codex",
            "MyAgentHost.exe",
            "Workspace Alpha",
            Some("Alpha"),
            Some("MyAgentHost"),
        );
        assert!(hinted >= 135);
    }
}
