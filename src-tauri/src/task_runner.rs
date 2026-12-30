//! 通用后台任务执行器：打包 / 联调台的短命令与云打包长任务共用一套状态、日志与取消。
//!
//! 同一时间只允许一个任务；状态与日志通过事件推给灵动岛所在窗口，
//! 取消时终止整棵子进程树（`taskkill /T /F`）。

use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::{app_pack, exec, pack_scripts};

pub const STATE_EVENT: &str = "task-state";
pub const LOG_EVENT: &str = "task-log";
const LOG_LIMIT: usize = 200;
const COMMAND_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// 日志事件的最快推送间隔，避免构建脚本刷屏时把 WebView 打满。
const LOG_THROTTLE: Duration = Duration::from_millis(120);

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskState {
    /// idle / running / done / error / cancelled
    pub stage: String,
    pub script_id: String,
    pub name: String,
    pub env: String,
    pub kind: String,
    pub message: String,
    pub detail: String,
    /// 启动时刻（epoch 毫秒），界面据此每秒刷新已用时间
    pub started_at: u64,
    pub elapsed_ms: u64,
    /// 估算总时长（秒）；没有历史也没有预估时为 null
    pub estimate_sec: Option<f64>,
    pub apk_path: String,
    pub cancelable: bool,
    /// 云端排队位次（如「队列第 90 位」解析为 Some(90)）
    #[serde(default)]
    pub queue_position: Option<u32>,
    /// 云端日志给出的排队预计剩余秒数（如「预计 5 分钟内进入打包状态」解析为 Some(300)）
    #[serde(default)]
    pub queue_eta_sec: Option<u32>,
    /// 最近一次校准 `queue_eta_sec` 的 epoch 毫秒时间戳，供前端每秒平滑倒计时
    #[serde(default)]
    pub queue_eta_updated_at: Option<u64>,
}

impl TaskState {
    fn running(&self) -> bool {
        self.stage == "running"
    }
}

pub struct TaskRunner {
    state: Mutex<TaskState>,
    log: Mutex<VecDeque<String>>,
    pending_log: Mutex<Vec<String>>,
    running: AtomicBool,
    cancel: Arc<AtomicBool>,
    pid: Arc<AtomicU32>,
    last_emit: Mutex<Instant>,
}

impl Default for TaskRunner {
    fn default() -> Self {
        Self {
            state: Mutex::new(TaskState { stage: "idle".into(), ..Default::default() }),
            log: Mutex::new(VecDeque::new()),
            pending_log: Mutex::new(Vec::new()),
            running: AtomicBool::new(false),
            cancel: Arc::new(AtomicBool::new(false)),
            pid: Arc::new(AtomicU32::new(0)),
            last_emit: Mutex::new(Instant::now() - LOG_THROTTLE),
        }
    }
}

impl TaskRunner {
    /// 退出前终止正在运行的任务进程树，避免留下孤儿进程。
    pub fn shutdown(&self) {
        self.cancel.store(true, Ordering::SeqCst);
        let pid = self.pid.load(Ordering::SeqCst);
        if pid != 0 {
            exec::kill_tree(pid);
        }
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis() as u64)
        .unwrap_or(0)
}

fn snapshot(runner: &TaskRunner) -> TaskState {
    let mut state = runner.state.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if state.running() && state.started_at > 0 {
        state.elapsed_ms = now_ms().saturating_sub(state.started_at);
    }
    state
}

fn emit_state(app: &AppHandle) {
    if let Some(runner) = app.try_state::<TaskRunner>() {
        crate::windows::emit_to_existing(app, &[crate::windows::BAR], STATE_EVENT, &snapshot(&runner));
    }
}

fn update(app: &AppHandle, change: impl FnOnce(&mut TaskState)) {
    let Some(runner) = app.try_state::<TaskRunner>() else {
        return;
    };
    {
        let mut state = runner.state.lock().unwrap_or_else(|e| e.into_inner());
        change(&mut state);
    }
    emit_state(app);
}

/// 清空排队位次与预计倒计时（离开等待/排队阶段或任务初始化/结束时调用）。
pub(crate) fn clear_queue_info(state: &mut TaskState) {
    state.queue_position = None;
    state.queue_eta_sec = None;
    state.queue_eta_updated_at = None;
}

/// 将解析到的云端排队位次与预计剩余秒数平滑写入状态；
/// 若相同 `eta_sec` 仍在倒计时窗口内，则仅刷新位次而不重置 `queue_eta_updated_at`，防止倒计时反复弹回。
fn apply_queue_info_to_state(
    state: &mut TaskState,
    position: Option<u32>,
    eta_sec: Option<u32>,
    now: u64,
) -> bool {
    let mut changed = false;
    if let Some(pos) = position.filter(|&p| p > 0) {
        if state.queue_position != Some(pos) {
            state.queue_position = Some(pos);
            changed = true;
        }
    }
    if let Some(next_eta) = eta_sec.filter(|&s| s > 0) {
        let still_counting_same = state.queue_eta_sec == Some(next_eta)
            && state
                .queue_eta_updated_at
                .is_some_and(|at| now < at.saturating_add((next_eta as u64).saturating_mul(1000)));
        if !still_counting_same {
            state.queue_eta_sec = Some(next_eta);
            state.queue_eta_updated_at = Some(now);
            changed = true;
        }
    }
    changed
}

/// 云打包流水线用：只改当前提示，离开等待/排队阶段时自动清除排队信息。
pub(crate) fn set_message(app: &AppHandle, message: &str) {
    let still_waiting = message.contains("等待") || message.contains("排队");
    update(app, |state| {
        state.message = message.to_string();
        if !still_waiting {
            clear_queue_info(state);
        }
    });
}

/// 云打包流水线用：更新云端排队位次与预计剩余秒数，仅在状态发生实质变化时广播。
pub(crate) fn update_queue_info(app: &AppHandle, position: Option<u32>, eta_sec: Option<u32>) {
    let Some(runner) = app.try_state::<TaskRunner>() else {
        return;
    };
    let changed = {
        let mut state = runner.state.lock().unwrap_or_else(|e| e.into_inner());
        apply_queue_info_to_state(&mut state, position, eta_sec, now_ms())
    };
    if changed {
        emit_state(app);
    }
}

/// 云打包流水线用：记录已产出的 APK 路径。
pub(crate) fn mark_apk(app: &AppHandle, path: &str) {
    update(app, |state| state.apk_path = path.to_string());
}

/// 追加一行输出；使用批量节流推送，避免高并发输出刷满 WebView 且不丢中间行。
pub(crate) fn log_line(app: &AppHandle, line: &str) {
    let Some(runner) = app.try_state::<TaskRunner>() else {
        return;
    };
    // CLI 可能打印 HTML 片段，日志面板里只显示纯文本。
    let clean = exec::plain(line);
    let clean = clean.as_str();
    if clean.is_empty() {
        return;
    }
    {
        let mut log = runner.log.lock().unwrap_or_else(|e| e.into_inner());
        log.push_back(clean.to_string());
        while log.len() > LOG_LIMIT {
            log.pop_front();
        }
    }
    {
        let mut pending = runner.pending_log.lock().unwrap_or_else(|e| e.into_inner());
        pending.push(clean.to_string());
    }
    let mut last = runner.last_emit.lock().unwrap_or_else(|e| e.into_inner());
    if last.elapsed() >= LOG_THROTTLE {
        let batch = {
            let mut pending = runner.pending_log.lock().unwrap_or_else(|e| e.into_inner());
            std::mem::take(&mut *pending)
        };
        if !batch.is_empty() {
            *last = Instant::now();
            crate::windows::emit_to_existing(app, &[crate::windows::BAR], LOG_EVENT, &batch);
        }
    }
}

fn flush_log(app: &AppHandle) {
    let Some(runner) = app.try_state::<TaskRunner>() else {
        return;
    };
    let batch = {
        let mut pending = runner.pending_log.lock().unwrap_or_else(|e| e.into_inner());
        std::mem::take(&mut *pending)
    };
    if !batch.is_empty() {
        crate::windows::emit_to_existing(app, &[crate::windows::BAR], LOG_EVENT, &batch);
    }
}

fn clear_log(app: &AppHandle) {
    if let Some(runner) = app.try_state::<TaskRunner>() {
        runner.log.lock().unwrap_or_else(|e| e.into_inner()).clear();
        runner.pending_log.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

fn shell() -> PathBuf {
    let windir = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    Path::new(&windir)
        .join("System32")
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe")
}

fn cmd_exe() -> PathBuf {
    let windir = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    Path::new(&windir).join("System32").join("cmd.exe")
}

fn command_invocation(text: &str) -> (PathBuf, Vec<String>) {
    (
        shell(),
        vec![
            "-NoProfile".into(),
            "-NonInteractive".into(),
            "-ExecutionPolicy".into(),
            "Bypass".into(),
            "-Command".into(),
            text.to_string(),
        ],
    )
}

fn script_invocation(script_path: &Path) -> (PathBuf, Vec<String>) {
    let lower = script_path.to_string_lossy().to_ascii_lowercase();
    if lower.ends_with(".ps1") {
        (
            shell(),
            vec![
                "-NoProfile".into(),
                "-ExecutionPolicy".into(),
                "Bypass".into(),
                "-File".into(),
                script_path.to_string_lossy().into_owned(),
            ],
        )
    } else {
        (
            cmd_exe(),
            vec![
                "/d".into(),
                "/c".into(),
                "call".into(),
                script_path.to_string_lossy().into_owned(),
            ],
        )
    }
}

fn working_dir(script: &pack_scripts::Script) -> Option<PathBuf> {
    if !script.work_dir.trim().is_empty() {
        return Some(PathBuf::from(script.work_dir.trim()));
    }
    if !script.script_path.trim().is_empty() {
        return Path::new(script.script_path.trim()).parent().map(Path::to_path_buf);
    }
    None
}

fn minutes_seconds(total: Duration) -> String {
    let seconds = total.as_secs();
    format!("{:02}:{:02}", seconds / 60, seconds % 60)
}

fn finish(app: &AppHandle, script: &pack_scripts::Script, elapsed: Duration, outcome: Result<Option<String>, exec::CaptureError>) {
    flush_log(app);
    if let Some(runner) = app.try_state::<TaskRunner>() {
        runner.running.store(false, Ordering::SeqCst);
    }
    match outcome {
        Ok(note) => {
            // 只有成功完成才计入历史耗时，失败与取消都不计。
            if let Err(error) = pack_scripts::record_success(app, &script.id, elapsed.as_secs_f64()) {
                crate::log_warn!("记录脚本耗时失败：{error}");
            }
            let suffix = note
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(|value| format!(" · {value}"))
                .unwrap_or_default();
            crate::log_info!("[任务] {} 完成，用时 {}{suffix}", script.name, minutes_seconds(elapsed));
            update(app, |state| {
                state.stage = "done".into();
                state.message = format!("完成 · 用时 {}{suffix}", minutes_seconds(elapsed));
                state.detail.clear();
                state.elapsed_ms = elapsed.as_millis() as u64;
                state.cancelable = false;
                clear_queue_info(state);
            });
        }
        Err(exec::CaptureError::Cancelled) => {
            update(app, |state| {
                state.stage = "cancelled".into();
                state.message = format!("已取消 · 用时 {}", minutes_seconds(elapsed));
                state.detail.clear();
                state.elapsed_ms = elapsed.as_millis() as u64;
                state.cancelable = false;
                clear_queue_info(state);
            });
        }
        Err(error) => {
            let detail = error.text();
            crate::log_info!("[任务] {} 失败：{detail}", script.name);
            update(app, |state| {
                state.stage = "error".into();
                state.message = "失败".into();
                state.detail = detail;
                state.elapsed_ms = elapsed.as_millis() as u64;
                state.cancelable = false;
                clear_queue_info(state);
            });
        }
    }
}

async fn capture_blocking(
    app: &AppHandle,
    exe: PathBuf,
    args: Vec<String>,
    cwd: Option<PathBuf>,
    limit: Duration,
    cancel: Arc<AtomicBool>,
    pid: Arc<AtomicU32>,
) -> Result<exec::Output, exec::CaptureError> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        exec::capture(
            &exe,
            &args,
            cwd.as_deref(),
            exec::Options {
                limit,
                on_line: Some(&mut |line| log_line(&handle, line)),
                cancel: Some(cancel.as_ref()),
                pid: Some(pid.as_ref()),
            },
        )
    })
    .await
    .map_err(|error| exec::CaptureError::Failed(format!("后台任务中断：{error}")))?
}

async fn run_command(app: &AppHandle, script: &pack_scripts::Script) -> Result<(), exec::CaptureError> {
    pack_scripts::validate_paths(script).map_err(exec::CaptureError::Failed)?;
    let runner = app.state::<TaskRunner>();
    let cancel = runner.cancel.clone();
    let pid = runner.pid.clone();
    let cwd = working_dir(script);

    // 前置命令：先跑 adb reverse 之类；失败就不继续。
    if !script.pre_command.trim().is_empty() {
        set_message(app, "执行前置命令…");
        let (exe, args) = command_invocation(script.pre_command.trim());
        let out = capture_blocking(
            app,
            exe,
            args,
            cwd.clone(),
            Duration::from_secs(120),
            cancel.clone(),
            pid.clone(),
        )
        .await?;
        if out.code != 0 {
            return Err(exec::CaptureError::Failed(format!(
                "前置命令失败（退出码 {}）：{}",
                out.code,
                out.text.trim()
            )));
        }
    }

    let (exe, args) = if !script.script_path.trim().is_empty() {
        script_invocation(Path::new(script.script_path.trim()))
    } else {
        command_invocation(script.command.trim())
    };
    set_message(app, if script.kind == "command" { "执行中…" } else { "运行中…" });

    let out = capture_blocking(app, exe, args, cwd, COMMAND_TIMEOUT, cancel, pid).await?;
    if out.code != 0 {
        return Err(exec::CaptureError::Failed(format!(
            "命令退出码 {}：{}",
            out.code,
            out.text.trim()
        )));
    }
    Ok(())
}

#[tauri::command]
pub fn task_state(runner: State<'_, TaskRunner>) -> TaskState {
    snapshot(&runner)
}

#[tauri::command]
pub fn task_log(runner: State<'_, TaskRunner>) -> Vec<String> {
    runner.log.lock().unwrap_or_else(|e| e.into_inner()).iter().cloned().collect()
}

#[tauri::command]
pub fn start_pack_task(app: AppHandle, window: tauri::WebviewWindow, id: String) -> Result<(), String> {
    crate::window_guard::ensure_window(&window, crate::window_guard::BAR, "执行打包/联调脚本")?;
    let runner = app.state::<TaskRunner>();
    if runner.running.swap(true, Ordering::SeqCst) {
        return Err("已有任务在运行，请先等它结束或点取消".into());
    }
    let started = start_inner(&app, &id);
    if started.is_err() {
        runner.running.store(false, Ordering::SeqCst);
    }
    started
}

fn start_inner(app: &AppHandle, id: &str) -> Result<(), String> {
    let script = pack_scripts::find(app, id)?;
    let estimate = pack_scripts::estimate(&script);
    clear_log(app);
    {
        let runner = app.state::<TaskRunner>();
        runner.cancel.store(false, Ordering::SeqCst);
        runner.pid.store(0, Ordering::SeqCst);
        let mut state = runner.state.lock().unwrap_or_else(|e| e.into_inner());
        *state = TaskState {
            stage: "running".into(),
            script_id: script.id.clone(),
            name: script.name.clone(),
            env: script.env.clone(),
            kind: script.kind.clone(),
            message: "准备中…".into(),
            detail: String::new(),
            started_at: now_ms(),
            elapsed_ms: 0,
            estimate_sec: estimate,
            apk_path: String::new(),
            cancelable: true,
            queue_position: None,
            queue_eta_sec: None,
            queue_eta_updated_at: None,
        };
    }
    emit_state(app);

    let handle = app.clone();
    let script = script.clone();
    tauri::async_runtime::spawn(async move {
        let started = Instant::now();
        let outcome = if script.kind == "pack" {
            let runner = handle.state::<TaskRunner>();
            let cancel = runner.cancel.clone();
            let pid = runner.pid.clone();
            match app_pack::run_pipeline(&handle, &script.env, script.skip_remote_ignore, cancel, pid).await {
                Ok(pack_outcome) => Ok(pack_outcome.note),
                Err(error) => Err(error),
            }
        } else {
            run_command(&handle, &script).await.map(|()| None)
        };
        finish(&handle, &script, started.elapsed(), outcome);
    });
    Ok(())
}

/// 仅当任务仍处于运行态时写入「正在取消…」文案，防止子进程在 `kill_tree` 期间自然收尾后被倒灌覆写最终状态。
fn try_mark_cancelling(runner: &TaskRunner) -> bool {
    let mut state = runner.state.lock().unwrap_or_else(|e| e.into_inner());
    if runner.running.load(Ordering::SeqCst) && state.running() {
        state.message = "正在取消…".into();
        true
    } else {
        false
    }
}

#[tauri::command]
pub fn cancel_pack_task(app: AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    crate::window_guard::ensure_window(&window, crate::window_guard::BAR, "取消打包/联调任务")?;
    let runner = app.state::<TaskRunner>();
    if !runner.running.load(Ordering::SeqCst) {
        return Err("当前没有正在运行的任务".into());
    }
    runner.cancel.store(true, Ordering::SeqCst);
    let pid = runner.pid.load(Ordering::SeqCst);
    if pid != 0 {
        exec::kill_tree(pid);
    }
    if try_mark_cancelling(&runner) {
        emit_state(&app);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn try_mark_cancelling_only_updates_when_still_running() {
        let runner = TaskRunner::default();
        runner.running.store(true, Ordering::SeqCst);
        {
            let mut state = runner.state.lock().unwrap();
            state.stage = "running".into();
            state.message = "在打包".into();
        }
        assert!(try_mark_cancelling(&runner));
        assert_eq!(runner.state.lock().unwrap().message, "正在取消…");

        // 模拟子进程在 kill_tree 期间已自然结束：running 已置 false 且 stage 为 done
        runner.running.store(false, Ordering::SeqCst);
        {
            let mut state = runner.state.lock().unwrap();
            state.stage = "done".into();
            state.message = "完成 · 用时 01:12".into();
        }
        assert!(!try_mark_cancelling(&runner));
        assert_eq!(runner.state.lock().unwrap().message, "完成 · 用时 01:12");

        // 模拟 finish 已置 running = false 但尚未写入 done 阶段的竞态窗口
        {
            let mut state = runner.state.lock().unwrap();
            state.stage = "running".into();
            state.message = "收尾中".into();
        }
        assert!(!try_mark_cancelling(&runner));
        assert_eq!(runner.state.lock().unwrap().message, "收尾中");
    }

    #[test]
    fn queue_info_smooth_calibration_and_clear_on_stage_change() {
        let mut state = TaskState {
            stage: "running".into(),
            message: "在等待".into(),
            ..Default::default()
        };
        let t0 = 1_700_000_000_000u64;

        // 首次收到队列第 90 位、预计 5 分钟
        assert!(apply_queue_info_to_state(&mut state, Some(90), Some(300), t0));
        assert_eq!(state.queue_position, Some(90));
        assert_eq!(state.queue_eta_sec, Some(300));
        assert_eq!(state.queue_eta_updated_at, Some(t0));

        // 10s 后位次前进至 82，预计仍为 5 分钟：仅更新位次，绝不重置倒计时基准时间戳
        assert!(apply_queue_info_to_state(&mut state, Some(82), Some(300), t0 + 10_000));
        assert_eq!(state.queue_position, Some(82));
        assert_eq!(state.queue_eta_sec, Some(300));
        assert_eq!(state.queue_eta_updated_at, Some(t0));

        // 12s 后完全相同的重复心跳：返回 false，避免无意义广播
        assert!(!apply_queue_info_to_state(&mut state, Some(82), Some(300), t0 + 12_000));

        // 55s 后预计时间变为 4 分钟（240s）：平滑校准时间戳
        assert!(apply_queue_info_to_state(&mut state, Some(65), Some(240), t0 + 55_000));
        assert_eq!(state.queue_position, Some(65));
        assert_eq!(state.queue_eta_sec, Some(240));
        assert_eq!(state.queue_eta_updated_at, Some(t0 + 55_000));

        // 超过当前预计窗口后若再次收到同值，允许重新校准
        assert!(apply_queue_info_to_state(&mut state, Some(10), Some(240), t0 + 55_000 + 240_000));
        assert_eq!(state.queue_eta_updated_at, Some(t0 + 55_000 + 240_000));

        // 离开排队阶段清理三字段
        clear_queue_info(&mut state);
        assert_eq!(state.queue_position, None);
        assert_eq!(state.queue_eta_sec, None);
        assert_eq!(state.queue_eta_updated_at, None);
    }
}