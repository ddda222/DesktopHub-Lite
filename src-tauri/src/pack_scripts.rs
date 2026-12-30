//! 打包 / 联调台的脚本项与历史耗时。
//!
//! 脚本项存在数据目录的 `pack-scripts.json`；每个脚本只记录**成功完成**的耗时，
//! 最多保留最近 5 次，用于估算「约剩多久」。

use std::path::Path;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::AppState;

pub const SCRIPTS_FILE: &str = "pack-scripts.json";
pub const SCHEMA_VERSION: u32 = 1;
pub const BUILTIN_REMOTE_PACK_NO_IGNORE_ID: &str = "builtin-remote-pack-no-ignore";
const HISTORY_LIMIT: usize = 5;
const MAX_SCRIPTS: usize = 32;
const MAX_SECONDS: f64 = 7200.0;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Script {
    pub id: String,
    pub name: String,
    /// local（本地联调）/ remote（正式远程）
    pub env: String,
    /// command（短命令）/ pack（云打包长任务）
    pub kind: String,
    /// 命令正文，短命令必填（或改用脚本路径）
    pub command: String,
    /// .ps1 / .bat 脚本绝对路径
    pub script_path: String,
    /// 工作目录；留空时脚本取自身目录，命令取程序目录
    pub work_dir: String,
    /// 运行主任务前先执行的命令，失败则不继续
    pub pre_command: String,
    /// 预估时长（秒），没有历史时用它显示「约剩」
    pub estimate_sec: u32,
    /// 成功完成的耗时（秒），最近 5 次
    pub history: Vec<f64>,
    /// 仅远程正式版云打包生效：为 true 时不忽略任何本地文件更改，直接按当前工作区打包
    #[serde(default)]
    pub skip_remote_ignore: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptsFile {
    pub schema_version: u32,
    pub scripts: Vec<Script>,
    /// 已做过增量补种的内置模板 ID（避免用户主动删除后重启又被自动加回）
    #[serde(default)]
    pub seeded_builtins: Vec<String>,
}

impl Default for ScriptsFile {
    fn default() -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            scripts: seed(),
            seeded_builtins: vec![BUILTIN_REMOTE_PACK_NO_IGNORE_ID.into()],
        }
    }
}

fn script(id: &str, name: &str, env: &str, kind: &str) -> Script {
    Script {
        id: id.into(),
        name: name.into(),
        env: env.into(),
        kind: kind.into(),
        estimate_sec: 0,
        ..Default::default()
    }
}

fn builtin_remote_pack_no_ignore() -> Script {
    Script {
        id: BUILTIN_REMOTE_PACK_NO_IGNORE_ID.into(),
        name: "远程正式版云打包（不忽略文件）".into(),
        env: "remote".into(),
        kind: "pack".into(),
        estimate_sec: 0,
        skip_remote_ignore: true,
        ..Default::default()
    }
}

/// 三个内置模板：本地联调云打包、远程联调云打包（忽略本地配置修改）、远程正式版云打包（不忽略文件）。
/// 默认预估设为 0（首次运行只展示已用耗时），由真实成功历史自动校准中位数。
fn seed() -> Vec<Script> {
    let local = script("builtin-local-pack", "本地联调云打包", "local", "pack");
    let remote = script("builtin-remote-pack", "远程联调云打包", "remote", "pack");
    let remote_no_ignore = builtin_remote_pack_no_ignore();

    vec![local, remote, remote_no_ignore]
}

/// 为老用户配置增量补种新内置脚本，绝不覆盖用户既有脚本名称、顺序与历史耗时；
/// 若用户此后主动删除，因已登记到 `seeded_builtins`，不会再次复活。
pub fn ensure_incremental_builtins(file: &mut ScriptsFile) -> bool {
    if file
        .seeded_builtins
        .iter()
        .any(|id| id == BUILTIN_REMOTE_PACK_NO_IGNORE_ID)
    {
        return false;
    }
    file.seeded_builtins
        .push(BUILTIN_REMOTE_PACK_NO_IGNORE_ID.into());
    let already_exists = file.scripts.iter().any(|item| {
        item.id == BUILTIN_REMOTE_PACK_NO_IGNORE_ID
            || (item.env == "remote" && item.kind == "pack" && item.skip_remote_ignore)
    });
    if !already_exists && file.scripts.len() < MAX_SCRIPTS {
        let insert_idx = file
            .scripts
            .iter()
            .position(|item| item.id == "builtin-remote-pack")
            .or_else(|| {
                file.scripts
                    .iter()
                    .position(|item| item.env == "remote" && item.kind == "pack")
            })
            .map(|idx| idx + 1)
            .unwrap_or(file.scripts.len());
        file.scripts
            .insert(insert_idx, builtin_remote_pack_no_ignore());
    }
    true
}

fn read_file(app: &AppHandle) -> Result<ScriptsFile, String> {
    let store = &app.state::<AppState>().store;
    let exists = store.root().join(SCRIPTS_FILE).exists();
    match store.read::<ScriptsFile>(SCRIPTS_FILE) {
        Some(mut file) => {
            if file.schema_version != SCHEMA_VERSION {
                return Err("打包脚本版本不兼容，原文件已保留".into());
            }
            if file.scripts.len() > MAX_SCRIPTS {
                return Err("打包脚本数量异常，原文件已保留".into());
            }
            let patched = ensure_incremental_builtins(&mut file);
            for item in &mut file.scripts {
                normalize_stored(item)?;
            }
            if patched {
                let _ = store.write(SCRIPTS_FILE, &file);
            }
            Ok(file)
        }
        None if exists => Err("打包脚本无法读取，原文件已保留".into()),
        None => {
            let seeded = ScriptsFile::default();
            store.write(SCRIPTS_FILE, &seeded)?;
            Ok(seeded)
        }
    }
}

fn write_file(app: &AppHandle, file: &ScriptsFile) -> Result<(), String> {
    app.state::<AppState>().store.write(SCRIPTS_FILE, file)
}

/// 仅做格式规范化与基础校验，不校验磁盘路径是否存在，避免历史失效脚本阻断列表加载。
fn normalize_stored(item: &mut Script) -> Result<(), String> {
    item.name = item.name.trim().to_string();
    item.command = item.command.trim().to_string();
    item.script_path = item.script_path.trim().to_string();
    item.work_dir = item.work_dir.trim().to_string();
    item.pre_command = item.pre_command.trim().to_string();
    if item.id.trim().is_empty() {
        item.id = format!("s-{}-{}", now_ms(), (item.name.len() as u64) % 97);
    }
    if item.name.is_empty() || item.name.chars().count() > 40 {
        return Err("脚本名称需要 1～40 个字符".into());
    }
    if item.env != "local" && item.env != "remote" {
        return Err("环境只能是 local（本地联调）或 remote（正式远程）".into());
    }
    if item.kind != "command" && item.kind != "pack" {
        return Err("类型只能是 command（短命令）或 pack（打包长任务）".into());
    }
    if item.kind == "pack" {
        item.command.clear();
        item.script_path.clear();
        item.work_dir.clear();
        item.pre_command.clear();
        if item.env != "remote" {
            item.skip_remote_ignore = false;
        }
    } else {
        item.skip_remote_ignore = false;
        if item.command.is_empty() && item.script_path.is_empty() {
            return Err("短命令需要填写命令，或选择一个 .ps1/.bat 脚本".into());
        }
        if !item.script_path.is_empty() {
            let lower = item.script_path.to_ascii_lowercase();
            if !(lower.ends_with(".ps1") || lower.ends_with(".bat") || lower.ends_with(".cmd")) {
                return Err("脚本只支持 .ps1 / .bat / .cmd".into());
            }
        }
    }
    if item.estimate_sec > MAX_SECONDS as u32 {
        return Err("预估时长不能超过 7200 秒".into());
    }
    // 清理旧版本预置的 900 秒固定模板值，避免无历史时误导显示「约剩 15:00」。
    if matches!(item.id.as_str(), "builtin-local-pack" | "builtin-remote-pack")
        && item.estimate_sec == 900
        && item.history.is_empty()
    {
        item.estimate_sec = 0;
    }
    item.history.retain(|value| value.is_finite() && *value > 0.0 && *value <= MAX_SECONDS);
    if item.history.len() > HISTORY_LIMIT {
        let skip = item.history.len() - HISTORY_LIMIT;
        item.history.drain(0..skip);
    }
    Ok(())
}

/// 校验脚本关联的本地文件与工作目录是否存在（仅在保存单条脚本与运行前调用）。
pub fn validate_paths(item: &Script) -> Result<(), String> {
    if item.kind == "command" && !item.script_path.trim().is_empty() {
        if !Path::new(item.script_path.trim()).is_file() {
            return Err(format!("脚本文件不存在：{}", item.script_path.trim()));
        }
    }
    if !item.work_dir.trim().is_empty() && !Path::new(item.work_dir.trim()).is_dir() {
        return Err(format!("工作目录不存在：{}", item.work_dir.trim()));
    }
    Ok(())
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_millis() as u64)
        .unwrap_or(0)
}

/// 计算有效历史样本的中位数，消除偶发云端排队卡顿导致的均值严重偏斜。
pub fn median_history(history: &[f64]) -> Option<f64> {
    let mut valid: Vec<f64> = history
        .iter()
        .copied()
        .filter(|value| value.is_finite() && *value > 0.0 && *value <= MAX_SECONDS)
        .collect();
    if valid.is_empty() {
        return None;
    }
    valid.sort_by(f64::total_cmp);
    let mid = valid.len() / 2;
    if valid.len() % 2 == 1 {
        Some(valid[mid])
    } else {
        Some((valid[mid - 1] + valid[mid]) * 0.5)
    }
}

/// 估算时长：优先用历史成功耗时的中位数，没有历史时才退回用户手动填报的预估值。
pub fn estimate(item: &Script) -> Option<f64> {
    if let Some(med) = median_history(&item.history) {
        return Some(med);
    }
    if item.estimate_sec > 0 {
        return Some(item.estimate_sec as f64);
    }
    None
}

/// 记录一次成功耗时（失败与取消不写入）。
pub fn record_success(app: &AppHandle, id: &str, seconds: f64) -> Result<(), String> {
    if !seconds.is_finite() || seconds <= 0.0 || seconds > MAX_SECONDS {
        return Ok(());
    }
    let mut file = read_file(app)?;
    let Some(item) = file.scripts.iter_mut().find(|item| item.id == id) else {
        return Ok(());
    };
    item.history.push(seconds);
    if item.history.len() > HISTORY_LIMIT {
        let skip = item.history.len() - HISTORY_LIMIT;
        item.history.drain(0..skip);
    }
    write_file(app, &file)
}

pub fn find(app: &AppHandle, id: &str) -> Result<Script, String> {
    read_file(app)?
        .scripts
        .into_iter()
        .find(|item| item.id == id)
        .ok_or_else(|| "脚本不存在，可能已被删除".to_string())
}

#[tauri::command]
pub fn list_pack_scripts(app: AppHandle) -> Result<Vec<Script>, String> {
    Ok(read_file(&app)?.scripts)
}

#[tauri::command]
pub fn save_pack_script(
    app: AppHandle,
    window: tauri::WebviewWindow,
    mut script: Script,
) -> Result<Vec<Script>, String> {
    crate::window_guard::ensure_window(&window, crate::window_guard::BAR, "保存打包/联调脚本")?;
    normalize_stored(&mut script)?;
    validate_paths(&script)?;
    let mut file = read_file(&app)?;
    match file.scripts.iter().position(|item| item.id == script.id) {
        Some(index) => file.scripts[index] = script,
        None => {
            if file.scripts.len() >= MAX_SCRIPTS {
                return Err(format!("最多保存 {MAX_SCRIPTS} 个脚本"));
            }
            file.scripts.push(script);
        }
    }
    write_file(&app, &file)?;
    Ok(file.scripts)
}

#[tauri::command]
pub fn delete_pack_script(app: AppHandle, window: tauri::WebviewWindow, id: String) -> Result<Vec<Script>, String> {
    crate::window_guard::ensure_window(&window, crate::window_guard::BAR, "删除打包/联调脚本")?;
    let mut file = read_file(&app)?;
    file.scripts.retain(|item| item.id != id);
    write_file(&app, &file)?;
    Ok(file.scripts)
}

/// 清空指定脚本的历史耗时样本，用于剔除历史异常耗时造成的预估偏差。
#[tauri::command]
pub fn reset_pack_script_history(
    app: AppHandle,
    window: tauri::WebviewWindow,
    id: String,
) -> Result<Vec<Script>, String> {
    crate::window_guard::ensure_window(&window, crate::window_guard::BAR, "重置脚本耗时记录")?;
    let mut file = read_file(&app)?;
    if let Some(item) = file.scripts.iter_mut().find(|item| item.id == id) {
        item.history.clear();
        if matches!(
            item.id.as_str(),
            "builtin-local-pack" | "builtin-remote-pack" | BUILTIN_REMOTE_PACK_NO_IGNORE_ID
        ) {
            item.estimate_sec = 0;
        }
        write_file(&app, &file)?;
    }
    Ok(file.scripts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn median_history_resists_outlier_spikes() {
        assert_eq!(median_history(&[]), None);
        assert_eq!(median_history(&[120.0]), Some(120.0));
        assert_eq!(median_history(&[120.0, 140.0]), Some(130.0));
        // 单次 18 分钟（1080s）排队异常不应把常规 2 分钟级打包均值拉成 5+ 分钟
        assert_eq!(median_history(&[115.0, 128.0, 1080.0, 132.0, 125.0]), Some(128.0));
    }

    #[test]
    fn incremental_builtin_inserts_no_ignore_script_right_after_remote_pack_without_clobbering() {
        let mut legacy = ScriptsFile {
            schema_version: SCHEMA_VERSION,
            scripts: vec![
                Script {
                    id: "builtin-local-reverse".into(),
                    name: "本地手机联调".into(),
                    env: "local".into(),
                    kind: "command".into(),
                    command: "adb reverse tcp:11034 tcp:11034".into(),
                    history: vec![0.35],
                    ..Default::default()
                },
                Script {
                    id: "builtin-remote-pack".into(),
                    name: "远程正式版云打包".into(),
                    env: "remote".into(),
                    kind: "pack".into(),
                    history: vec![1529.0],
                    ..Default::default()
                },
                Script {
                    id: "user-custom".into(),
                    name: "自定义脚本".into(),
                    env: "local".into(),
                    kind: "command".into(),
                    command: "echo hi".into(),
                    ..Default::default()
                },
            ],
            seeded_builtins: Vec::new(),
        };

        assert!(ensure_incremental_builtins(&mut legacy));
        assert_eq!(legacy.scripts.len(), 4);
        assert_eq!(legacy.scripts[1].id, "builtin-remote-pack");
        assert_eq!(legacy.scripts[1].name, "远程正式版云打包");
        assert_eq!(legacy.scripts[1].history, vec![1529.0]);
        assert!(!legacy.scripts[1].skip_remote_ignore);
        assert_eq!(legacy.scripts[2].id, BUILTIN_REMOTE_PACK_NO_IGNORE_ID);
        assert_eq!(legacy.scripts[2].name, "远程正式版云打包（不忽略文件）");
        assert_eq!(legacy.scripts[2].env, "remote");
        assert_eq!(legacy.scripts[2].kind, "pack");
        assert!(legacy.scripts[2].skip_remote_ignore);
        assert_eq!(legacy.scripts[3].id, "user-custom");

        // 用户主动删除后再次加载不得自动复活
        legacy
            .scripts
            .retain(|item| item.id != BUILTIN_REMOTE_PACK_NO_IGNORE_ID);
        assert!(!ensure_incremental_builtins(&mut legacy));
        assert!(legacy
            .scripts
            .iter()
            .all(|item| item.id != BUILTIN_REMOTE_PACK_NO_IGNORE_ID));
    }
}