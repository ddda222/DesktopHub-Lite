//! Orca 智能体状态监听、多源问答捕获与窗口聚焦联动：
//! - 通过单次 `orca worktree ps --json` 读取拓扑快照，识别主会话与子代理层级并执行严格防误报完成判定；
//! - 整合 Tier 1 (`orchestration inbox` / `run-list` + `gate-list`) 与 Tier 2 (`worktree ps` `ask_question`/`blocked`)，推送到灵动岛待处理队列；
//! - 仅在用户主动启用 Orca 连接、灵动岛可见且 Orca.exe 正在运行时后台低频检测（每 3 秒），所有 CLI 调用均经 `run_command_with_timeout`。

use super::{
    questions::{Choice, Question},
    setup, Kind, PendingTarget, Request, Source,
};
use crate::{storage::write_file_atomic, windows::BAR, AppState};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io,
    path::{Path, PathBuf},
    process::Command,
    sync::{atomic::Ordering, Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager};

const ORCA_CONFIG_FILE: &str = "orca.json";
pub const ORCA_STATUS_EVENT: &str = "island-orca-status";
pub const ORCA_PULSE_EVENT: &str = "island-orca-pulse";

const ORCA_PS_TIMEOUT: Duration = Duration::from_secs(6);
#[cfg(not(test))]
const ORCA_ACTIVATE_TIMEOUT: Duration = Duration::from_secs(4);
const ORCA_READ_TIMEOUT: Duration = Duration::from_secs(4);
#[cfg(not(test))]
const ORCA_WRITE_TIMEOUT: Duration = Duration::from_secs(6);

/// 广播给灵动岛胶囊的 Orca 轻量实时状态快照。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OrcaStatusSnapshot {
    pub enabled: bool,
    pub running: bool,
    pub working_count: usize,
    #[serde(default)]
    pub subagent_working_count: usize,
    pub blocked_count: usize,
    pub waiting_count: usize,
    /// "idle" | "working" | "waiting" | "blocked"
    pub phase: String,
    /// 胶囊微徽标短文案（idle 时为空）
    pub label: String,
    /// 悬停完整详情
    pub tooltip: String,
}

/// 广播给灵动岛胶囊的 Orca 结构化完成脉动通知。
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OrcaPulseNotice {
    pub id: String,
    pub session_id: String,
    pub phase: String,
    pub title: String,
    pub summary: String,
    pub tooltip: String,
    pub timestamp_ms: u64,
    pub project_name: String,
    pub workspace_name: String,
    pub worktree_selector: Option<String>,
    pub status_label: String,
    pub one_line_summary: String,
    pub full_details: String,
}

/// 供 Tauri 状态管理的最新 Orca 状态快照。
#[derive(Default)]
pub struct OrcaStatusState(pub Arc<Mutex<OrcaStatusSnapshot>>);

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OrcaConfig {
    pub enabled: bool,
    pub cli_path: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct OrcaWorktreeInfo {
    pub worktree_id: String,
    pub workspace_kind: String,
    pub repo: String,
    pub display_name: String,
    pub bot: Option<String>,
    pub bot_home: bool,
    pub last_activity_at: u64,
    pub parent_workspace_key: Option<String>,
    pub worktree_selector: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct OrcaSession {
    pub id: String,
    pub pane_key: String,
    pub parent_pane_key: Option<String>,
    pub is_subagent: bool,
    pub active_inline_children: usize,
    pub kind: String,
    pub agent: String,
    pub state: String,
    pub repo: String,
    pub workspace: String,
    pub worktree_id: String,
    pub workspace_kind: String,
    pub bot: Option<String>,
    pub bot_home: bool,
    pub worktree_selector: Option<String>,
    pub title: String,
    pub last_message: String,
    pub tool_name: Option<String>,
    pub tool_input: Option<String>,
    pub updated_at: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct OrcaWorktreeSnapshot {
    pub worktrees: Vec<OrcaWorktreeInfo>,
    pub sessions: Vec<OrcaSession>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct OrcaInboxQuestion {
    pub id: String,
    pub run_id: Option<String>,
    pub from_handle: Option<String>,
    pub to_handle: Option<String>,
    pub subject: String,
    pub body: String,
    pub payload: Option<Value>,
    pub sender_pane_key: Option<String>,
    pub created_at: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct OrcaPendingGate {
    pub id: String,
    pub run_id: String,
    pub title: String,
    pub details: String,
    pub from_handle: Option<String>,
    pub questions: Vec<Question>,
}

pub(crate) fn config_path() -> Result<PathBuf, String> {
    let local = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .ok_or_else(|| "无法定位 LOCALAPPDATA 目录".to_string())?;
    Ok(local.join("DesktopHub-Lite/Approvals").join(ORCA_CONFIG_FILE))
}

pub(crate) fn load_config() -> Result<Option<OrcaConfig>, String> {
    let path = config_path()?;
    match fs::read(&path) {
        Ok(bytes) => {
            let clean = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes);
            serde_json::from_slice(clean)
                .map(Some)
                .map_err(|_| "Orca 接入配置损坏，请重新启用".to_string())
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(format!("无法读取 {}", path.display())),
    }
}

pub(crate) fn save_config(cfg: &OrcaConfig) -> Result<(), String> {
    let path = config_path()?;
    let parent = path.parent().ok_or("接入目录无效")?;
    fs::create_dir_all(parent).map_err(|_| "无法创建接入目录")?;
    let bytes = serde_json::to_vec_pretty(cfg).map_err(|_| "无法编码 Orca 接入配置")?;
    write_file_atomic(&path, &bytes)
}

fn is_active_state(state: &str) -> bool {
    matches!(state, "working" | "running")
}

/// 识别 Orca 各类待人工审批/阻塞状态（覆盖 blocked / approval / permission 等变体）。
fn is_blocked_state(state: &str) -> bool {
    matches!(
        state,
        "blocked" | "approval" | "permission" | "awaiting_approval" | "needs_approval"
    )
}

/// 识别 Orca 各类“Needs you / 等待用户输入”状态（兼容连字符与下划线命名）。
fn is_waiting_state(state: &str) -> bool {
    matches!(
        state,
        "waiting"
            | "needs_you"
            | "needs-you"
            | "needs_input"
            | "needs-input"
            | "needs_attention"
            | "needs-attention"
            | "waiting_for_input"
            | "awaiting_input"
            | "input_required"
    )
}

/// 识别交互提问类工具名（兼容 ask_question / AskUserQuestion / request_user_input 等）。
fn is_ask_question_tool(tool: &str) -> bool {
    matches!(
        tool.trim().to_ascii_lowercase().as_str(),
        "ask_question" | "askuserquestion" | "ask_user_question" | "request_user_input" | "ask"
    )
}

/// 过滤不可作为 `--from` 发送方句柄的信箱前缀（例如 `run:run_xxx` 协调者信箱）。
fn is_valid_reply_from_handle(handle: &str) -> bool {
    let trimmed = handle.trim();
    !trimmed.is_empty() && !trimmed.starts_with("run:")
}

fn non_empty_str(val: Option<&Value>) -> Option<String> {
    val.and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn json_id_string(val: Option<&Value>) -> Option<String> {
    let v = val?;
    if let Some(s) = v.as_str() {
        let t = s.trim();
        if !t.is_empty() {
            return Some(t.to_string());
        }
    }
    if let Some(n) = v.as_u64() {
        return Some(n.to_string());
    }
    if let Some(n) = v.as_i64() {
        return Some(n.to_string());
    }
    None
}

fn strip_bom(bytes: &[u8]) -> &[u8] {
    bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes)
}

fn valid_worktree_selector(workspace_kind: &str, raw: Option<&str>) -> Option<String> {
    if workspace_kind.eq_ignore_ascii_case("folder-workspace") {
        return None;
    }
    raw.map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with("folder:"))
        .map(str::to_string)
}

/// 解析 `orca worktree ps --json` 输出为完整的工作区与智能体拓扑快照。
pub(crate) fn parse_orca_worktree_ps(bytes: &[u8]) -> Option<OrcaWorktreeSnapshot> {
    let val: Value = serde_json::from_slice(strip_bom(bytes)).ok()?;
    if val.get("ok").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let worktrees_arr = val.pointer("/result/worktrees")?.as_array()?;
    let mut worktrees = Vec::with_capacity(worktrees_arr.len());
    let mut sessions = Vec::new();

    for wt in worktrees_arr {
        let workspace_kind = non_empty_str(wt.get("workspaceKind")).unwrap_or_default();
        let worktree_id = non_empty_str(wt.get("worktreeId")).unwrap_or_default();
        let repo = non_empty_str(wt.get("repo")).unwrap_or_default();
        let display_name = non_empty_str(wt.get("displayName")).unwrap_or_default();
        let bot = non_empty_str(wt.get("bot"));
        let bot_home = wt.get("botHome").and_then(Value::as_bool).unwrap_or(false);
        let last_activity_at = wt.get("lastActivityAt").and_then(Value::as_u64).unwrap_or(0);
        let parent_workspace_key = non_empty_str(wt.pointer("/workspaceLineage/parentWorkspaceKey"))
            .or_else(|| non_empty_str(wt.pointer("/parent/selector")));
        let selector_candidate = wt
            .pointer("/address/worktree")
            .and_then(Value::as_str)
            .or(if worktree_id.is_empty() { None } else { Some(worktree_id.as_str()) });
        let worktree_selector = valid_worktree_selector(&workspace_kind, selector_candidate);

        worktrees.push(OrcaWorktreeInfo {
            worktree_id: worktree_id.clone(),
            workspace_kind: workspace_kind.clone(),
            repo: repo.clone(),
            display_name: display_name.clone(),
            bot: bot.clone(),
            bot_home,
            last_activity_at,
            parent_workspace_key,
            worktree_selector: worktree_selector.clone(),
        });

        let Some(agents_arr) = wt.get("agents").and_then(Value::as_array) else {
            continue;
        };
        for agent in agents_arr {
            let pane_key = non_empty_str(agent.get("paneKey")).unwrap_or_default();
            let Some(id) = non_empty_str(agent.get("orcaSessionId")).or_else(|| {
                if pane_key.is_empty() { None } else { Some(pane_key.clone()) }
            }) else {
                continue;
            };
            let child_of = non_empty_str(agent.pointer("/activity/childOf"));
            let parent_pane_key = non_empty_str(agent.get("parentPaneKey")).or(child_of);
            let is_subagent = parent_pane_key.is_some();

            let mut state = non_empty_str(agent.get("state"))
                .or_else(|| non_empty_str(agent.pointer("/mainAgent/state")))
                .unwrap_or_else(|| "unknown".to_string())
                .to_ascii_lowercase();
            let agent_type = non_empty_str(agent.get("agentType"))
                .or_else(|| non_empty_str(agent.get("agent")))
                .unwrap_or_else(|| "agent".to_string());
            let title = non_empty_str(agent.get("taskTitle"))
                .or_else(|| non_empty_str(agent.get("displayName")))
                .or_else(|| non_empty_str(agent.get("conversationName")))
                .or_else(|| non_empty_str(agent.get("title")))
                .or_else(|| non_empty_str(agent.pointer("/activity/title")))
                .unwrap_or_default();
            let last_message = non_empty_str(agent.get("lastAssistantMessage")).unwrap_or_default();
            let tool_name = non_empty_str(agent.get("toolName"));
            let tool_input = agent
                .get("toolInput")
                .or_else(|| agent.get("pendingQuestion"))
                .or_else(|| agent.get("pendingApproval"))
                .or_else(|| agent.get("permissionPrompt"))
                .and_then(|v| match v {
                    Value::String(s) => {
                        let t = s.trim();
                        if t.is_empty() { None } else { Some(t.to_string()) }
                    }
                    other if !other.is_null() => serde_json::to_string(other).ok(),
                    _ => None,
                });
            let needs_user_flag = agent.get("needsAttention").and_then(Value::as_bool).unwrap_or(false)
                || agent.get("waitingForInput").and_then(Value::as_bool).unwrap_or(false)
                || agent.get("needsYou").and_then(Value::as_bool).unwrap_or(false);
            if needs_user_flag && !is_blocked_state(&state) && !is_waiting_state(&state) {
                state = "waiting".to_string();
            }
            let updated_at = agent
                .get("updatedAt")
                .and_then(Value::as_u64)
                .or_else(|| agent.get("stateStartedAt").and_then(Value::as_u64))
                .or_else(|| agent.pointer("/mainAgent/stateStartedAt").and_then(Value::as_u64))
                .unwrap_or(last_activity_at);

            let children_arr = agent.get("children").and_then(Value::as_array);
            let mut active_inline_children = 0usize;
            let mut inline_children_sessions = Vec::new();
            if let Some(children) = children_arr {
                for (idx, child) in children.iter().enumerate() {
                    let child_state = non_empty_str(child.get("state"))
                        .or_else(|| non_empty_str(child.get("status")))
                        .unwrap_or_else(|| "unknown".to_string())
                        .to_ascii_lowercase();
                    if is_active_state(&child_state) {
                        active_inline_children += 1;
                    }
                    let child_id = non_empty_str(child.get("orcaSessionId"))
                        .or_else(|| non_empty_str(child.get("id")))
                        .unwrap_or_else(|| format!("{id}::child::{idx}"));
                    let child_title = non_empty_str(child.get("taskTitle"))
                        .or_else(|| non_empty_str(child.get("title")))
                        .unwrap_or_default();
                    let child_agent = non_empty_str(child.get("agentType"))
                        .or_else(|| non_empty_str(child.get("agent")))
                        .unwrap_or_else(|| agent_type.clone());
                    inline_children_sessions.push(OrcaSession {
                        id: child_id,
                        pane_key: String::new(),
                        parent_pane_key: if pane_key.is_empty() { None } else { Some(pane_key.clone()) },
                        is_subagent: true,
                        active_inline_children: 0,
                        kind: "subagent".to_string(),
                        agent: child_agent,
                        state: child_state,
                        repo: repo.clone(),
                        workspace: display_name.clone(),
                        worktree_id: worktree_id.clone(),
                        workspace_kind: workspace_kind.clone(),
                        bot: bot.clone(),
                        bot_home,
                        worktree_selector: worktree_selector.clone(),
                        title: child_title,
                        last_message: String::new(),
                        tool_name: None,
                        tool_input: None,
                        updated_at,
                    });
                }
            }

            sessions.push(OrcaSession {
                id,
                pane_key,
                parent_pane_key,
                is_subagent,
                active_inline_children,
                kind: if is_subagent { "subagent" } else { "main" }.to_string(),
                agent: agent_type,
                state,
                repo: repo.clone(),
                workspace: display_name.clone(),
                worktree_id: worktree_id.clone(),
                workspace_kind: workspace_kind.clone(),
                bot: bot.clone(),
                bot_home,
                worktree_selector: worktree_selector.clone(),
                title,
                last_message,
                tool_name,
                tool_input,
                updated_at,
            });
            sessions.extend(inline_children_sessions);
        }
    }

    Some(OrcaWorktreeSnapshot { worktrees, sessions })
}

fn is_bot_home_entry(bot_home: bool, repo: &str) -> bool {
    bot_home || repo.eq_ignore_ascii_case("Bots")
}

/// 根据拓扑快照解析会话对应的真实项目名、工作区名与可激活 worktree 选择器。
/// 若主会话位于 Bot Home（`botHome == true` 或 `repo == "Bots"`），自动回溯关联子会话或同 `bot` / `parentWorkspaceKey` 子工作区。
pub(crate) fn resolve_project_and_selector(
    session: &OrcaSession,
    snapshot: &OrcaWorktreeSnapshot,
) -> (String, String, Option<String>) {
    if !is_bot_home_entry(session.bot_home, &session.repo) {
        let project = if !session.repo.trim().is_empty() {
            session.repo.trim().to_string()
        } else if !session.workspace.trim().is_empty() {
            session.workspace.trim().to_string()
        } else if let Some(ref bot) = session.bot {
            if !bot.trim().is_empty() {
                bot.trim().to_string()
            } else {
                "Orca".to_string()
            }
        } else {
            "Orca".to_string()
        };
        return (
            project,
            session.workspace.trim().to_string(),
            session.worktree_selector.clone(),
        );
    }

    // 1. 优先按 parentPaneKey 回溯最近活跃的非 Bot Home 子会话。
    if !session.pane_key.is_empty() {
        if let Some(child_sess) = snapshot
            .sessions
            .iter()
            .filter(|s| {
                s.parent_pane_key.as_deref() == Some(session.pane_key.as_str())
                    && !is_bot_home_entry(s.bot_home, &s.repo)
            })
            .max_by_key(|s| (s.updated_at, usize::from(!s.repo.is_empty())))
        {
            let project = if !child_sess.repo.trim().is_empty() {
                child_sess.repo.trim().to_string()
            } else if !child_sess.workspace.trim().is_empty() {
                child_sess.workspace.trim().to_string()
            } else {
                "Orca".to_string()
            };
            return (
                project,
                child_sess.workspace.trim().to_string(),
                child_sess
                    .worktree_selector
                    .clone()
                    .or_else(|| session.worktree_selector.clone()),
            );
        }
    }

    // 2. 其次按 parentWorkspaceKey 或共享 bot 名称回溯最近活跃的非 Bot Home 子工作区。
    let best_wt = snapshot
        .worktrees
        .iter()
        .filter(|wt| {
            if is_bot_home_entry(wt.bot_home, &wt.repo) {
                return false;
            }
            let by_parent = !session.worktree_id.is_empty()
                && wt.parent_workspace_key.as_deref() == Some(session.worktree_id.as_str());
            let by_bot = session.bot.is_some() && wt.bot == session.bot;
            by_parent || by_bot
        })
        .max_by_key(|wt| {
            let max_sess_ts = snapshot
                .sessions
                .iter()
                .filter(|s| s.worktree_id == wt.worktree_id)
                .map(|s| s.updated_at)
                .max()
                .unwrap_or(0);
            (
                max_sess_ts.max(wt.last_activity_at),
                usize::from(wt.worktree_selector.is_some()),
                usize::from(!wt.repo.is_empty()),
            )
        });

    if let Some(wt) = best_wt {
        let project = if !wt.repo.trim().is_empty() {
            wt.repo.trim().to_string()
        } else if !wt.display_name.trim().is_empty() {
            wt.display_name.trim().to_string()
        } else {
            "Orca".to_string()
        };
        return (
            project,
            wt.display_name.trim().to_string(),
            wt.worktree_selector
                .clone()
                .or_else(|| session.worktree_selector.clone()),
        );
    }

    // 3. 无法回溯时安全降级。
    let fallback_project = if !session.workspace.trim().is_empty() {
        session.workspace.trim().to_string()
    } else if let Some(ref bot) = session.bot {
        if !bot.trim().is_empty() {
            bot.trim().to_string()
        } else {
            "Orca".to_string()
        }
    } else {
        "Orca".to_string()
    };
    (
        fallback_project,
        session.workspace.trim().to_string(),
        session.worktree_selector.clone(),
    )
}

fn belongs_to_main(sub: &OrcaSession, main: &OrcaSession, snapshot: &OrcaWorktreeSnapshot) -> bool {
    if !main.pane_key.is_empty() {
        if let Some(ref ppk) = sub.parent_pane_key {
            return ppk == &main.pane_key;
        }
    }
    if main.bot.is_some() && sub.bot == main.bot {
        return true;
    }
    if !main.worktree_id.is_empty() && sub.worktree_id == main.worktree_id {
        return true;
    }
    if !main.worktree_id.is_empty() {
        if let Some(wt) = snapshot.worktrees.iter().find(|w| w.worktree_id == sub.worktree_id) {
            if wt.parent_workspace_key.as_deref() == Some(main.worktree_id.as_str()) {
                return true;
            }
        }
    }
    false
}

fn has_active_subagents_for(main: &OrcaSession, snapshot: &OrcaWorktreeSnapshot) -> bool {
    if main.active_inline_children > 0 {
        return true;
    }
    snapshot
        .sessions
        .iter()
        .any(|s| s.id != main.id && s.is_subagent && is_active_state(&s.state) && belongs_to_main(s, main, snapshot))
}

#[derive(Clone, Debug)]
struct PendingDone {
    session: OrcaSession,
    observed_quiet: bool,
    quiet_ticks: u8,
}

/// 严格主任务完成状态机：
/// - 子代理完成永远静默；
/// - 顶层主会话从活跃态转入 `done` 后，必须其名下所有子代理/inline children 全部清零，
///   且连续观察到 1 轮（3 秒）派发防抖期仍无新子代理启动且 Orca 不在前台时才触发完成事件。
#[derive(Default)]
pub(crate) struct OrcaCompletionTracker {
    initialized: bool,
    prev_states: HashMap<String, String>,
    pending_done: HashMap<String, PendingDone>,
}

impl OrcaCompletionTracker {
    pub(crate) fn reset(&mut self) {
        self.initialized = false;
        self.prev_states.clear();
        self.pending_done.clear();
    }

    pub(crate) fn has_pending_done(&self) -> bool {
        !self.pending_done.is_empty()
    }

    pub(crate) fn step(
        &mut self,
        snapshot: &OrcaWorktreeSnapshot,
        orca_foreground: bool,
    ) -> Vec<OrcaSession> {
        if !self.initialized {
            self.initialized = true;
            self.prev_states.clear();
            for s in &snapshot.sessions {
                self.prev_states.insert(s.id.clone(), s.state.clone());
            }
            return Vec::new();
        }

        let mut completed = Vec::new();
        let mut seen_ids = HashSet::with_capacity(snapshot.sessions.len());

        for s in &snapshot.sessions {
            seen_ids.insert(s.id.clone());
            if s.is_subagent {
                self.pending_done.remove(&s.id);
                continue;
            }

            let prev_state = self.prev_states.get(&s.id).map(String::as_str);
            let active_children = has_active_subagents_for(s, snapshot);

            if is_active_state(&s.state) {
                self.pending_done.remove(&s.id);
            } else if s.state == "done" {
                let just_finished = prev_state.is_some_and(is_active_state);
                if just_finished {
                    self.pending_done.insert(
                        s.id.clone(),
                        PendingDone {
                            session: s.clone(),
                            observed_quiet: !active_children,
                            quiet_ticks: 0,
                        },
                    );
                } else if let Some(entry) = self.pending_done.get_mut(&s.id) {
                    entry.session = s.clone();
                    if active_children {
                        entry.observed_quiet = false;
                        entry.quiet_ticks = 0;
                    } else if !entry.observed_quiet {
                        entry.observed_quiet = true;
                        entry.quiet_ticks = 0;
                    } else {
                        entry.quiet_ticks += 1;
                        if entry.quiet_ticks >= 1 {
                            let ready = self.pending_done.remove(&s.id).unwrap();
                            if !orca_foreground {
                                completed.push(ready.session);
                            }
                        }
                    }
                }
            } else {
                self.pending_done.remove(&s.id);
            }
        }

        self.pending_done.retain(|id, _| seen_ids.contains(id));
        self.prev_states.clear();
        for s in &snapshot.sessions {
            self.prev_states.insert(s.id.clone(), s.state.clone());
        }
        completed
    }
}

/// Orca 活跃态（含工作/等待/阻塞、状态跳变、完成脉冲防抖、待答问题或活跃 Run）的灵敏轮询周期（秒）。
pub(crate) const ORCA_POLL_ACTIVE_SECS: u64 = 4;
/// 全会话 `idle` 且无待答问题/活跃 Run 时的首阶段平滑退避轮询周期（秒）。
pub(crate) const ORCA_POLL_IDLE_WARM_SECS: u64 = 10;
/// 连续多轮全空闲后的深度退避轮询周期（秒）。
pub(crate) const ORCA_POLL_IDLE_DEEP_SECS: u64 = 12;
/// Orca 未启用或未运行时的低功耗待机探测周期（秒）。
const ORCA_POLL_DORMANT_SECS: u64 = 8;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct OrcaSubprocessPlan {
    pub poll_inbox: bool,
    pub poll_run_list: bool,
}

/// `island-orca-watch` 自适应分级退避与子进程派生节拍器：
/// - 存在 `working` / `waiting` / `blocked` 会话、状态跳变、完成防抖或已知待处理/活跃 Run 时保持 `4s` 灵敏轮询；
/// - 全会话 `idle` 且无待答问题/活跃 Run 时平滑退避至 `10s`，连续空闲 3 轮起退避至 `12s`，
///   并将 `orchestration inbox`（隔轮）与 `run-list`（每 3 轮错峰）降频派生。
#[derive(Clone, Debug, Default)]
pub(crate) struct OrcaWatchPacer {
    idle_streak: u32,
    tick: u64,
}

impl OrcaWatchPacer {
    pub(crate) fn reset(&mut self) {
        self.idle_streak = 0;
        self.tick = 0;
    }

    pub(crate) fn plan_subprocesses(
        &mut self,
        has_active_or_pending_session: bool,
        has_status_transition_or_completion: bool,
        has_known_orchestration_work: bool,
    ) -> OrcaSubprocessPlan {
        let current_tick = self.tick;
        self.tick = self.tick.wrapping_add(1);

        if current_tick == 0 {
            return OrcaSubprocessPlan {
                poll_inbox: true,
                poll_run_list: true,
            };
        }

        let busy = has_active_or_pending_session
            || has_status_transition_or_completion
            || has_known_orchestration_work;
        if busy {
            self.idle_streak = 0;
            OrcaSubprocessPlan {
                poll_inbox: true,
                poll_run_list: has_status_transition_or_completion || current_tick % 3 == 0,
            }
        } else {
            // 全空闲静息态：隔轮检查 inbox，每 3 轮错峰检查 run-list，单轮最多派生 1 个编排子进程
            OrcaSubprocessPlan {
                poll_inbox: current_tick % 2 == 0,
                poll_run_list: current_tick % 3 == 1,
            }
        }
    }

    pub(crate) fn next_poll_delay(&mut self, active_or_pending: bool) -> Duration {
        if active_or_pending {
            self.idle_streak = 0;
            Duration::from_secs(ORCA_POLL_ACTIVE_SECS)
        } else {
            self.idle_streak = self.idle_streak.saturating_add(1);
            if self.idle_streak >= 3 {
                Duration::from_secs(ORCA_POLL_IDLE_DEEP_SECS)
            } else {
                Duration::from_secs(ORCA_POLL_IDLE_WARM_SECS)
            }
        }
    }
}

fn truncate_within(text: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let count = text.chars().count();
    if count <= max_chars {
        return text.to_string();
    }
    let head: String = text.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{head}…")
}

/// 清洗详情文本中的 Markdown 噪声与多余空行，保留可读多行正文并严格限制字符上限。
pub(crate) fn clean_markdown_details(raw: &str, max_chars: usize) -> String {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines = Vec::new();
    let mut blank_run = 0usize;
    for line in normalized.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            blank_run += 1;
            if blank_run <= 1 && !lines.is_empty() {
                lines.push(String::new());
            }
            continue;
        }
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") || trimmed == "---" || trimmed == "***" {
            continue;
        }
        blank_run = 0;
        let pre_stripped = strip_redundant_orca_prefix(trimmed);
        let is_bullet = pre_stripped.starts_with("- ") || pre_stripped.starts_with("* ") || pre_stripped.starts_with("• ");
        let body = if is_bullet {
            strip_list_or_heading_prefix(pre_stripped)
        } else if pre_stripped.starts_with('#') || pre_stripped.starts_with('>') {
            strip_list_or_heading_prefix(pre_stripped)
        } else {
            pre_stripped
        };
        let cleaned = strip_markdown_links(body)
            .replace("**", "")
            .replace("__", "")
            .replace('`', "");
        let cleaned = cleaned.trim();
        if cleaned.is_empty() {
            continue;
        }
        if is_bullet {
            lines.push(format!("• {cleaned}"));
        } else {
            lines.push(cleaned.to_string());
        }
    }
    let joined = lines.join("\n").trim().to_string();
    truncate_within(&joined, max_chars)
}

/// 将 Markdown 文本中的 `[显示文本](url)` 替换为纯 `显示文本`。
fn strip_markdown_links(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(open_bracket) = rest.find('[') {
        out.push_str(&rest[..open_bracket]);
        let after_open = &rest[open_bracket + 1..];
        if let Some(close_bracket) = after_open.find("](") {
            let label = &after_open[..close_bracket];
            let after_paren = &after_open[close_bracket + 2..];
            if let Some(close_paren) = after_paren.find(')') {
                out.push_str(label);
                rest = &after_paren[close_paren + 1..];
                continue;
            }
        }
        out.push('[');
        rest = after_open;
    }
    out.push_str(rest);
    out
}

fn strip_list_or_heading_prefix(line: &str) -> &str {
    let mut s = line.trim_start();
    loop {
        if let Some(after) = s.strip_prefix('>') {
            s = after.trim_start();
            continue;
        }
        if s.starts_with('#') {
            s = s.trim_start_matches('#').trim_start();
            continue;
        }
        if let Some(after) = s
            .strip_prefix("- [ ] ")
            .or_else(|| s.strip_prefix("- [x] "))
            .or_else(|| s.strip_prefix("- [X] "))
            .or_else(|| s.strip_prefix("* [ ] "))
            .or_else(|| s.strip_prefix("* [x] "))
        {
            s = after.trim_start();
            continue;
        }
        if let Some(after) = s
            .strip_prefix("- ")
            .or_else(|| s.strip_prefix("* "))
            .or_else(|| s.strip_prefix("+ "))
            .or_else(|| s.strip_prefix("• "))
        {
            s = after.trim_start();
            continue;
        }
        let digit_len = s.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digit_len > 0 {
            let tail = &s[digit_len..];
            if let Some(after) = tail.strip_prefix(". ").or_else(|| tail.strip_prefix(") ")) {
                s = after.trim_start();
                continue;
            }
        }
        break;
    }
    s
}

fn strip_redundant_orca_prefix(mut s: &str) -> &str {
    loop {
        let trimmed = s.trim_start_matches(|c: char| c.is_whitespace() || c == '·' || c == ':' || c == '：');
        let next = trimmed
            .strip_prefix("Orca · 任务已完成 ·")
            .or_else(|| trimmed.strip_prefix("Orca · 任务已完成"))
            .or_else(|| trimmed.strip_prefix("Orca · 等待回复 ·"))
            .or_else(|| trimmed.strip_prefix("Orca · 等待回复"))
            .or_else(|| trimmed.strip_prefix("Orca · 待你拍板 ·"))
            .or_else(|| trimmed.strip_prefix("Orca · 待你拍板"))
            .or_else(|| trimmed.strip_prefix("Orca · 状态更新 ·"))
            .or_else(|| trimmed.strip_prefix("Orca · 状态更新"));
        match next {
            Some(rest) => s = rest,
            None => return trimmed,
        }
    }
}

fn first_clean_sentence(text: &str) -> &str {
    let bytes = text.as_bytes();
    for (idx, ch) in text.char_indices() {
        let end = idx + ch.len_utf8();
        if matches!(ch, '。' | '！' | '？') {
            if text[..end].chars().count() >= 4 {
                return &text[..end];
            }
        } else if matches!(ch, '.' | '!' | '?') {
            let next_is_boundary = end >= bytes.len() || bytes[end].is_ascii_whitespace();
            if next_is_boundary && text[..end].chars().count() >= 4 {
                return &text[..end];
            }
        }
    }
    text
}

/// 清洗 Markdown 标记与冗余前缀并提取清晰首句，严格限制在 `max_chars` 字以内。
pub(crate) fn extract_one_line_summary(
    raw: &str,
    fallback_title: &str,
    max_chars: usize,
) -> String {
    let clean_pass = |input: &str| -> String {
        let normalized = input.replace("\r\n", "\n").replace('\r', "\n");
        let mut parts = Vec::new();
        for line in normalized.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                continue;
            }
            let pre_stripped = strip_redundant_orca_prefix(trimmed);
            let no_prefix = strip_list_or_heading_prefix(pre_stripped);
            let no_links = strip_markdown_links(no_prefix);
            let no_emphasis = no_links
                .replace("**", "")
                .replace("__", "")
                .replace("~~", "")
                .replace('`', "");
            let no_redundant = strip_redundant_orca_prefix(&no_emphasis);
            if !no_redundant.is_empty() {
                parts.push(no_redundant.to_string());
            }
        }
        let collapsed = parts.join(" ");
        let collapsed = collapsed.split_whitespace().collect::<Vec<_>>().join(" ");
        let stripped = strip_redundant_orca_prefix(&collapsed)
            .trim_matches(|c: char| c.is_whitespace() || c == '·')
            .to_string();
        stripped
    };

    let primary = clean_pass(raw);
    let candidate = if !primary.is_empty() {
        primary
    } else {
        let fb = clean_pass(fallback_title);
        if fb.is_empty() {
            "任务已完成".to_string()
        } else {
            fb
        }
    };
    let sentence = first_clean_sentence(&candidate).trim();
    truncate_within(sentence, max_chars)
}

/// 解析 `orca agent read <sessionId> --limit 8 --json`，过滤 `"NO_REPLY"` 并取最新有效 assistant 回复。
pub(crate) fn parse_orca_agent_read(bytes: &[u8]) -> Option<String> {
    let val: Value = serde_json::from_slice(strip_bom(bytes)).ok()?;
    if val.get("ok").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let entries = val.pointer("/result/entries")?.as_array()?;
    for entry in entries.iter().rev() {
        let kind = entry.get("kind").and_then(Value::as_str).unwrap_or("message");
        if kind != "message" {
            continue;
        }
        let role = entry.get("role").and_then(Value::as_str).unwrap_or_default();
        if !role.eq_ignore_ascii_case("assistant") {
            continue;
        }
        let text = entry.get("text").and_then(Value::as_str).unwrap_or_default().trim();
        if text.is_empty() || text == "NO_REPLY" {
            continue;
        }
        return Some(text.to_string());
    }
    None
}

fn is_unread_flag(val: Option<&Value>) -> bool {
    match val {
        None | Some(Value::Null) => true,
        Some(Value::Bool(b)) => !b,
        Some(Value::Number(n)) => n.as_i64() == Some(0) || n.as_u64() == Some(0),
        Some(Value::String(s)) => matches!(s.trim().to_ascii_lowercase().as_str(), "" | "0" | "false"),
        _ => false,
    }
}

/// 判断是否为 Orca 编排内部投递失败/系统状态通知（非人类可回复的真实提问）。
fn is_orchestration_system_notice(
    msg_type: &str,
    from_handle: Option<&str>,
    subject: &str,
    body: &str,
    has_structured_questions: bool,
) -> bool {
    if has_structured_questions {
        return false;
    }
    let subj = subject.trim().to_ascii_lowercase();
    let content = body.trim().to_ascii_lowercase();

    // 投递失败退信 / 已停止 worker 的排队提示 / 额度耗尽自动回执均不是需要用户回答的问题
    let is_delivery_bounce = subj.contains("mail did not reach")
        || subj.contains("undelivered")
        || subj.contains("delivery failed")
        || content.contains("stopped before reading")
        || content.contains("the mail is kept for your next send");
    if is_delivery_bounce {
        return true;
    }

    let is_usage_or_lifecycle_notice = subj.contains("worker hit its usage limit")
        || subj.starts_with("re: worker hit its usage limit")
        || subj.contains("did not reach the stopped worker");
    if is_usage_or_lifecycle_notice {
        return true;
    }

    // dispatch: 机器信箱发出的无结构化问题 escalation 属于编排内部告警，不弹作人类提问卡
    if msg_type.eq_ignore_ascii_case("escalation")
        && from_handle
            .map(str::trim)
            .is_some_and(|h| h.starts_with("dispatch:"))
    {
        return true;
    }

    false
}

/// 解析 `orca orchestration inbox --full --json --limit 30`，筛选未读的真实 `question` / 有效 `escalation` 消息。
pub(crate) fn parse_orchestration_inbox_questions(bytes: &[u8]) -> Option<Vec<OrcaInboxQuestion>> {
    let val: Value = serde_json::from_slice(strip_bom(bytes)).ok()?;
    if val.get("ok").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let messages = val.pointer("/result/messages")?.as_array()?;
    let mut out = Vec::new();
    for msg in messages {
        let msg_type = msg.get("type").and_then(Value::as_str).unwrap_or_default();
        if !msg_type.eq_ignore_ascii_case("question") && !msg_type.eq_ignore_ascii_case("escalation") {
            continue;
        }
        if !is_unread_flag(msg.get("read")) {
            continue;
        }
        let Some(id) = json_id_string(msg.get("id")) else {
            continue;
        };
        let from_handle = non_empty_str(msg.get("from_handle")).or_else(|| non_empty_str(msg.get("fromHandle")));
        let subject = non_empty_str(msg.get("subject")).unwrap_or_default();
        let body = non_empty_str(msg.get("body")).unwrap_or_default();
        let payload = match msg.get("payload") {
            Some(Value::String(s)) => serde_json::from_str::<Value>(s).ok(),
            Some(other) if !other.is_null() => Some(other.clone()),
            _ => None,
        };
        let has_structured_questions = payload
            .as_ref()
            .and_then(|p| p.get("questions"))
            .and_then(Value::as_array)
            .is_some_and(|arr| !arr.is_empty());
        if is_orchestration_system_notice(
            msg_type,
            from_handle.as_deref(),
            &subject,
            &body,
            has_structured_questions,
        ) {
            continue;
        }
        out.push(OrcaInboxQuestion {
            id,
            run_id: non_empty_str(msg.get("run_id")).or_else(|| non_empty_str(msg.get("runId"))),
            from_handle,
            to_handle: non_empty_str(msg.get("to_handle")).or_else(|| non_empty_str(msg.get("toHandle"))),
            subject,
            body,
            payload,
            sender_pane_key: non_empty_str(msg.get("sender_pane_key"))
                .or_else(|| non_empty_str(msg.get("senderPaneKey"))),
            created_at: json_id_string(msg.get("created_at"))
                .or_else(|| json_id_string(msg.get("createdAt")))
                .unwrap_or_default(),
        });
    }
    Some(out)
}

/// 构造 `orca orchestration reply` 参数数组；跳过空的或 `run_unbound` 的 run_id。
pub(crate) fn build_reply_command_args(
    msg_id: &str,
    body_file: &Path,
    run_id: Option<&str>,
    from_handle: Option<&str>,
) -> Vec<String> {
    let mut args = vec![
        "orchestration".to_string(),
        "reply".to_string(),
        "--id".to_string(),
        msg_id.to_string(),
        "--body-file".to_string(),
        body_file.to_string_lossy().to_string(),
    ];
    if let Some(run) = run_id
        .map(str::trim)
        .filter(|r| !r.is_empty() && *r != "run_unbound")
    {
        args.push("--run".to_string());
        args.push(run.to_string());
    }
    if let Some(from) = from_handle.map(str::trim).filter(|f| is_valid_reply_from_handle(f)) {
        args.push("--from".to_string());
        args.push(from.to_string());
    }
    args.push("--json".to_string());
    args
}

#[cfg(not(test))]
struct TempFileGuard(PathBuf);

#[cfg(not(test))]
impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn check_cli_json_ok(stdout: &[u8], err_prefix: &str) -> Result<(), String> {
    let clean = strip_bom(stdout);
    if clean.iter().all(|b| b.is_ascii_whitespace()) {
        return Ok(());
    }
    if let Ok(val) = serde_json::from_slice::<Value>(clean) {
        if val.get("ok").and_then(Value::as_bool) == Some(false) {
            let msg = val
                .get("error")
                .and_then(|e| e.as_str().or_else(|| e.get("message").and_then(Value::as_str)))
                .unwrap_or("未知错误");
            return Err(format!("{err_prefix}：{msg}"));
        }
    }
    Ok(())
}

/// 通过 `--body-file` 临时文件向 Orca orchestration inbox 投递回答，使用 RAII 确保临时文件必删。
pub(crate) fn reply_inbox_question(
    cli_path: &Path,
    msg_id: &str,
    run_id: Option<&str>,
    from_handle: Option<&str>,
    body: &str,
) -> Result<(), String> {
    #[cfg(test)]
    {
        let _ = (cli_path, msg_id, run_id, from_handle, body);
        return Err("测试模式下禁止调用真实 Orca CLI".into());
    }
    #[cfg(not(test))]
    {
        use std::io::Write as _;
        if !cli_path.is_file() {
            return Err("未找到可用的 Orca CLI".into());
        }
        let tmp_path = std::env::temp_dir()
            .join(format!("desktophub-orca-reply-{}.txt", uuid::Uuid::new_v4()));
        let _guard = TempFileGuard(tmp_path.clone());
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)
            .map_err(|_| "无法创建 Orca 回答临时文件".to_string())?;
        file.write_all(body.as_bytes())
            .and_then(|_| file.flush())
            .map_err(|_| "写入 Orca 回答临时文件失败".to_string())?;
        drop(file);

        let run_once = |override_from: Option<&str>| -> Result<(), String> {
            let args = build_reply_command_args(msg_id, &tmp_path, run_id, override_from);
            let mut cmd = Command::new(cli_path);
            cmd.args(&args);
            let output = crate::orca_accounts::run_command_with_timeout(&mut cmd, ORCA_WRITE_TIMEOUT)?;
            if !output.status.success() {
                if let Err(json_err) = check_cli_json_ok(&output.stdout, "Orca 拒绝回复") {
                    return Err(json_err);
                }
                let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
                return Err(if stderr.is_empty() {
                    "回传 Orca 提问失败".into()
                } else {
                    format!("回传 Orca 提问失败：{}", truncate_within(&stderr, 120))
                });
            }
            check_cli_json_ok(&output.stdout, "Orca 拒绝回复")
        };

        let sanitized_from = from_handle.filter(|h| is_valid_reply_from_handle(h));
        match run_once(sanitized_from) {
            Ok(()) => Ok(()),
            Err(first_err) if sanitized_from.is_some() => run_once(None).map_err(|_| first_err),
            Err(err) => Err(err),
        }
    }
}

/// 解析 `orca orchestration run-list --json`，跳过 `run_unbound` 与 `legacy: true` 的运行实例。
pub(crate) fn parse_active_run_ids(bytes: &[u8]) -> Option<Vec<String>> {
    let val: Value = serde_json::from_slice(strip_bom(bytes)).ok()?;
    if val.get("ok").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let runs = val.pointer("/result/runs")?.as_array()?;
    let mut ids = Vec::new();
    for run in runs {
        let Some(id) = non_empty_str(run.get("id")) else {
            continue;
        };
        if id == "run_unbound" || run.get("legacy").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        if let Some(status) = non_empty_str(run.get("status")) {
            if matches!(
                status.to_ascii_lowercase().as_str(),
                "completed" | "cancelled" | "failed" | "archived" | "closed"
            ) {
                continue;
            }
        }
        ids.push(id);
    }
    Some(ids)
}

fn parse_choice_list(arr: &[Value]) -> Vec<Choice> {
    let mut choices = Vec::new();
    let mut seen = HashSet::new();
    for item in arr {
        let (label, description, recommended) = match item {
            Value::String(s) => (s.trim().to_string(), String::new(), false),
            Value::Object(obj) => {
                let lbl = obj
                    .get("label")
                    .or_else(|| obj.get("title"))
                    .or_else(|| obj.get("value"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or_default()
                    .to_string();
                let desc = obj
                    .get("description")
                    .or_else(|| obj.get("detail"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or_default()
                    .to_string();
                let rec = obj.get("recommended").and_then(Value::as_bool).unwrap_or(false);
                (lbl, desc, rec)
            }
            _ => continue,
        };
        if !label.is_empty() && seen.insert(label.clone()) {
            choices.push(Choice {
                label,
                description,
                recommended,
            });
        }
    }
    choices
}

fn parse_questions_from_value(val: &Value, default_prompt: &str, default_detail: &str) -> Vec<Question> {
    if let Some(arr) = val.get("questions").and_then(Value::as_array) {
        let mut parsed = Vec::new();
        let mut seen_ids = HashSet::new();
        for (idx, item) in arr.iter().enumerate() {
            let Some(question_text) = non_empty_str(item.get("question"))
                .or_else(|| non_empty_str(item.get("prompt")))
                .or_else(|| non_empty_str(item.get("title")))
            else {
                continue;
            };
            let mut q_id = non_empty_str(item.get("id")).unwrap_or_else(|| format!("q-{}", idx + 1));
            if !seen_ids.insert(q_id.clone()) {
                q_id = format!("{q_id}-{}", idx + 1);
                seen_ids.insert(q_id.clone());
            }
            let options = item
                .get("options")
                .or_else(|| item.get("choices"))
                .and_then(Value::as_array)
                .map(|a| parse_choice_list(a))
                .unwrap_or_default();
            let multi_select = item
                .get("multiSelect")
                .or_else(|| item.get("is_multi_select"))
                .or_else(|| item.get("isMultiSelect"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            parsed.push(Question {
                id: q_id,
                question: question_text,
                header: non_empty_str(item.get("header")).unwrap_or_default(),
                detail: non_empty_str(item.get("detail")).unwrap_or_default(),
                options,
                multi_select,
                fixed: false,
            });
        }
        if super::questions::valid_questions(&parsed) {
            return parsed;
        }
    }

    if let Some(opts) = val
        .get("options")
        .or_else(|| val.get("choices"))
        .and_then(Value::as_array)
    {
        let choices = parse_choice_list(opts);
        let q_text = non_empty_str(val.get("question"))
            .or_else(|| non_empty_str(val.get("prompt")))
            .unwrap_or_else(|| default_prompt.to_string());
        if !q_text.trim().is_empty() {
            return vec![Question {
                id: non_empty_str(val.get("id")).unwrap_or_else(|| "q-1".to_string()),
                question: q_text,
                header: non_empty_str(val.get("header")).unwrap_or_default(),
                detail: non_empty_str(val.get("detail")).unwrap_or_else(|| default_detail.to_string()),
                options: choices,
                multi_select: val
                    .get("multiSelect")
                    .or_else(|| val.get("is_multi_select"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                fixed: false,
            }];
        }
    }

    Vec::new()
}

/// 解析 `orca orchestration gate-list --run <run_id> --status pending --json --full`。
pub(crate) fn parse_pending_gates(bytes: &[u8], run_id: &str) -> Option<Vec<OrcaPendingGate>> {
    let val: Value = serde_json::from_slice(strip_bom(bytes)).ok()?;
    if val.get("ok").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let resolved_run_id = non_empty_str(val.pointer("/result/runId"))
        .unwrap_or_else(|| run_id.to_string());
    let gates = val.pointer("/result/gates")?.as_array()?;
    let mut out = Vec::new();
    for gate in gates {
        let status = non_empty_str(gate.get("status"))
            .unwrap_or_else(|| "pending".to_string())
            .to_ascii_lowercase();
        if status != "pending" {
            continue;
        }
        let Some(id) = json_id_string(gate.get("id")) else {
            continue;
        };
        let gate_run_id = non_empty_str(gate.get("runId"))
            .or_else(|| non_empty_str(gate.get("run_id")))
            .unwrap_or_else(|| resolved_run_id.clone());
        let title = non_empty_str(gate.get("title"))
            .or_else(|| non_empty_str(gate.get("subject")))
            .or_else(|| non_empty_str(gate.get("question")))
            .or_else(|| non_empty_str(gate.get("prompt")))
            .or_else(|| non_empty_str(gate.get("summary")))
            .unwrap_or_else(|| "Orca 决策门待放行".to_string());
        let details = non_empty_str(gate.get("description"))
            .or_else(|| non_empty_str(gate.get("details")))
            .or_else(|| non_empty_str(gate.get("body")))
            .or_else(|| non_empty_str(gate.get("context")))
            .unwrap_or_default();
        let from_handle = non_empty_str(gate.get("to_handle"))
            .or_else(|| non_empty_str(gate.get("toHandle")))
            .or_else(|| non_empty_str(gate.get("owner")))
            .or_else(|| non_empty_str(gate.get("handle")));

        let mut questions = parse_questions_from_value(gate, &title, &details);
        if questions.is_empty() {
            questions.push(Question {
                id: format!("gate-{id}"),
                question: title.clone(),
                header: "决策门".to_string(),
                detail: details.clone(),
                options: Vec::new(),
                multi_select: false,
                fixed: false,
            });
        }

        out.push(OrcaPendingGate {
            id,
            run_id: gate_run_id,
            title,
            details,
            from_handle,
            questions,
        });
    }
    Some(out)
}

/// 构造 `orca orchestration gate-resolve` 参数数组。
pub(crate) fn build_gate_resolve_args(
    gate_id: &str,
    resolution: &str,
    from_handle: Option<&str>,
) -> Vec<String> {
    let mut args = vec![
        "orchestration".to_string(),
        "gate-resolve".to_string(),
        "--id".to_string(),
        gate_id.to_string(),
        "--resolution".to_string(),
        resolution.to_string(),
    ];
    if let Some(from) = from_handle.map(str::trim).filter(|f| is_valid_reply_from_handle(f)) {
        args.push("--from".to_string());
        args.push(from.to_string());
    }
    args.push("--json".to_string());
    args
}

/// 提交 Orca 决策门决议（非测试构建）。
pub(crate) fn resolve_gate(
    cli_path: &Path,
    gate_id: &str,
    from_handle: Option<&str>,
    resolution: &str,
) -> Result<(), String> {
    #[cfg(test)]
    {
        let _ = (cli_path, gate_id, from_handle, resolution);
        return Err("测试模式下禁止调用真实 Orca CLI".into());
    }
    #[cfg(not(test))]
    {
        if !cli_path.is_file() {
            return Err("未找到可用的 Orca CLI".into());
        }
        let args = build_gate_resolve_args(gate_id, resolution, from_handle);
        let mut cmd = Command::new(cli_path);
        cmd.args(&args);
        let output = crate::orca_accounts::run_command_with_timeout(&mut cmd, ORCA_WRITE_TIMEOUT)?;
        if !output.status.success() {
            return Err("提交 Orca 决策门决议失败".into());
        }
        check_cli_json_ok(&output.stdout, "Orca 拒绝决策门决议")
    }
}

fn is_machine_handle(handle: &str) -> bool {
    let h = handle.trim();
    h.is_empty()
        || h.starts_with("orca_session_id:")
        || h.starts_with("structured-agent-session-")
        || h.starts_with("run:")
        || h.starts_with("orca:")
        || h.starts_with("dispatch:")
}

fn find_session_by_pane_or_id<'a>(
    snapshot: &'a OrcaWorktreeSnapshot,
    key: &str,
) -> Option<&'a OrcaSession> {
    let normalized = key.trim().strip_prefix("orca_session_id:").unwrap_or(key.trim());
    snapshot.sessions.iter().find(|s| {
        (!s.pane_key.is_empty() && s.pane_key == key)
            || s.id == key
            || s.id == normalized
    })
}

fn inbox_question_to_request(
    item: &OrcaInboxQuestion,
    snapshot: Option<&OrcaWorktreeSnapshot>,
    cli_path: &Path,
) -> ((Request, PendingTarget), Option<String>) {
    let matched_sess = snapshot.and_then(|snap| {
        item.sender_pane_key
            .as_deref()
            .and_then(|key| find_session_by_pane_or_id(snap, key))
            .or_else(|| {
                item.from_handle
                    .as_deref()
                    .and_then(|key| find_session_by_pane_or_id(snap, key))
            })
    });

    let (project_name, _workspace_name, worktree_selector, is_subagent) =
        if let (Some(sess), Some(snap)) = (matched_sess, snapshot) {
            let (proj, ws, sel) = resolve_project_and_selector(sess, snap);
            (proj, ws, sel, sess.is_subagent)
        } else {
            let fallback_proj = item
                .from_handle
                .clone()
                .filter(|s| !is_machine_handle(s))
                .unwrap_or_else(|| "Orca".to_string());
            (fallback_proj, String::new(), None, true)
        };

    let role_label = item
        .from_handle
        .clone()
        .filter(|s| !is_machine_handle(s))
        .unwrap_or_else(|| {
            if is_subagent {
                "子代理".to_string()
            } else {
                "主会话".to_string()
            }
        });

    let fallback_prompt = if !item.subject.is_empty() {
        item.subject.clone()
    } else if !item.body.is_empty() {
        extract_one_line_summary(&item.body, "来自 Orca 的提问", 60)
    } else {
        "来自 Orca 的提问".to_string()
    };

    let mut questions = item
        .payload
        .as_ref()
        .map(|p| parse_questions_from_value(p, &fallback_prompt, &item.body))
        .unwrap_or_default();

    if questions.is_empty() {
        questions.push(Question {
            id: format!("inbox-{}", item.id),
            question: fallback_prompt.clone(),
            header: item.subject.clone(),
            detail: clean_markdown_details(&item.body, 2000),
            options: Vec::new(),
            multi_select: false,
            fixed: false,
        });
    }

    let title = if !item.subject.is_empty() {
        item.subject.clone()
    } else if questions.len() == 1 {
        questions[0].question.clone()
    } else {
        format!("{project_name} 有 {} 个提问", questions.len())
    };

    let mut ctx_parts = vec![project_name.clone()];
    if !role_label.is_empty() && role_label != project_name {
        ctx_parts.push(role_label.clone());
    }

    let req = Request {
        source: Source::Orca,
        kind: Kind::Questions,
        questions,
        tool: "提问".to_string(),
        title,
        context: ctx_parts.join(" · "),
        details: clean_markdown_details(&item.body, 2000),
        project_name,
        role_label,
        reply_mode: "direct".to_string(),
        worktree_selector,
        external_key: Some(format!("orca:inbox:{}", item.id)),
        source_pid: None,
    };

    let target = PendingTarget::OrcaInbox {
        msg_id: item.id.clone(),
        run_id: item
            .run_id
            .clone()
            .filter(|r| !r.trim().is_empty() && r != "run_unbound"),
        from_handle: item.to_handle.clone().filter(|h| is_valid_reply_from_handle(h)),
        cli_path: cli_path.to_path_buf(),
    };

    ((req, target), matched_sess.map(|s| s.id.clone()))
}

fn gate_to_request(gate: &OrcaPendingGate, cli_path: &Path) -> (Request, PendingTarget) {
    let role_label = "决策门".to_string();
    let req = Request {
        source: Source::Orca,
        kind: Kind::Questions,
        questions: gate.questions.clone(),
        tool: "决策门".to_string(),
        title: gate.title.clone(),
        context: format!("Run {}", gate.run_id),
        details: clean_markdown_details(&gate.details, 2000),
        project_name: "Orca 编排".to_string(),
        role_label,
        reply_mode: "direct".to_string(),
        worktree_selector: None,
        external_key: Some(format!("orca:gate:{}", gate.id)),
        source_pid: None,
    };
    let target = PendingTarget::OrcaGate {
        gate_id: gate.id.clone(),
        from_handle: gate.from_handle.clone(),
        cli_path: cli_path.to_path_buf(),
    };
    (req, target)
}

/// Tier 2 降级捕获：从 `worktree ps` 中识别 `ask_question` / `AskUserQuestion` 或处于 `blocked` / `waiting` 状态
/// 且未被 Tier 1 覆盖的会话，解析 `toolInput` 结构化问题并标记 `replyMode: "jump-confirm"`。
pub(crate) fn detect_tier2_jump_questions(
    snapshot: &OrcaWorktreeSnapshot,
    covered_sessions: &HashSet<String>,
) -> Vec<(Request, PendingTarget)> {
    let mut out = Vec::new();
    for s in &snapshot.sessions {
        if covered_sessions.contains(&s.id)
            || (!s.pane_key.is_empty() && covered_sessions.contains(&s.pane_key))
        {
            continue;
        }
        let is_ask_tool = s.tool_name.as_deref().is_some_and(is_ask_question_tool);
        let is_waiting = is_blocked_state(&s.state) || is_waiting_state(&s.state);
        if !is_ask_tool && !is_waiting {
            continue;
        }

        let (project_name, workspace_name, worktree_selector) =
            resolve_project_and_selector(s, snapshot);
        let fallback_prompt = if !s.title.is_empty() {
            s.title.clone()
        } else if !s.last_message.is_empty() {
            extract_one_line_summary(&s.last_message, "Orca 会话等待回复", 60)
        } else if s.state == "blocked" {
            "Orca 会话需要你确认或审批".to_string()
        } else {
            "Orca 会话等待你的输入".to_string()
        };

        let mut questions = s
            .tool_input
            .as_deref()
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            .map(|val| parse_questions_from_value(&val, &fallback_prompt, &s.last_message))
            .unwrap_or_default();

        if questions.is_empty() {
            questions.push(Question {
                id: format!("jump-{}", s.id),
                question: fallback_prompt.clone(),
                header: if is_ask_tool {
                    "提问".to_string()
                } else if s.state == "blocked" {
                    "等待处理".to_string()
                } else {
                    "等待回复".to_string()
                },
                detail: clean_markdown_details(&s.last_message, 2000),
                options: Vec::new(),
                multi_select: false,
                fixed: false,
            });
        }

        let title = if questions.len() == 1 {
            questions[0].question.clone()
        } else {
            format!("{project_name} 有 {} 个提问", questions.len())
        };

        let role_label = if s.is_subagent {
            "子代理".to_string()
        } else {
            "主会话".to_string()
        };

        let mut ctx_parts = vec![project_name.clone()];
        if !workspace_name.is_empty() && workspace_name != project_name {
            ctx_parts.push(workspace_name);
        }
        if !s.agent.is_empty() {
            ctx_parts.push(s.agent.clone());
        }

        let req = Request {
            source: Source::Orca,
            kind: Kind::Questions,
            questions,
            tool: if is_ask_tool {
                "提问".to_string()
            } else if s.state == "blocked" {
                "等待处理".to_string()
            } else {
                "等待回复".to_string()
            },
            title,
            context: ctx_parts.join(" · "),
            details: clean_markdown_details(&s.last_message, 2000),
            project_name,
            role_label,
            reply_mode: "jump-confirm".to_string(),
            worktree_selector,
            external_key: Some(format!("orca:jump:{}:{}:{}", s.id, s.state, s.updated_at)),
            source_pid: None,
        };

        let target = PendingTarget::OrcaJumpConfirm {
            session_id: s.id.clone(),
        };
        out.push((req, target));
    }
    out
}

#[cfg(windows)]
mod platform {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows::{
        core::{BOOL, PWSTR},
        Win32::{
            Foundation::{HWND, LPARAM},
            System::Threading::{
                OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
                PROCESS_QUERY_LIMITED_INFORMATION,
            },
            UI::WindowsAndMessaging::{
                EnumWindows, GetForegroundWindow, GetWindowTextLengthW, GetWindowThreadProcessId,
                IsWindowVisible,
            },
        },
    };

    fn is_orca_pid(pid: u32) -> bool {
        if pid == 0 {
            return false;
        }
        unsafe {
            let Ok(process) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return false;
            };
            let _owned = OwnedHandle::from_raw_handle(process.0);
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            if QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_err() {
                return false;
            }
            let path = String::from_utf16_lossy(&buf[..len as usize]);
            let file_name = std::path::Path::new(&path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or_default();
            file_name.eq_ignore_ascii_case("orca.exe")
        }
    }

    pub fn is_orca_foreground() -> bool {
        unsafe {
            let fg = GetForegroundWindow();
            if fg.0.is_null() {
                return false;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(fg, Some(&mut pid));
            is_orca_pid(pid)
        }
    }

    struct FindCtx {
        found: Option<HWND>,
    }

    unsafe extern "system" fn enum_orca_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        if GetWindowTextLengthW(hwnd) <= 0 {
            return BOOL(1);
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if is_orca_pid(pid) {
            let ctx = &mut *(lparam.0 as *mut FindCtx);
            ctx.found = Some(hwnd);
            return BOOL(0);
        }
        BOOL(1)
    }

    fn find_orca_window() -> Option<HWND> {
        let mut ctx = FindCtx { found: None };
        unsafe {
            let _ = EnumWindows(Some(enum_orca_cb), LPARAM(&mut ctx as *mut FindCtx as isize));
        }
        ctx.found
    }

    /// 轻量检测当前桌面是否存在运行中的 Orca 主窗口（< 1ms），Orca 未打开时不拉起 CLI。
    pub fn is_orca_running() -> bool {
        find_orca_window().is_some()
    }

    /// 将本机正在运行的 Orca 主窗口恢复并切回前台。
    pub fn focus_orca_main_window() -> Result<(), String> {
        let Some(hwnd) = find_orca_window() else {
            return Err("未找到正在运行的 Orca 窗口".into());
        };
        super::super::focus::bring_hwnd_to_foreground(hwnd);
        Ok(())
    }
}

#[cfg(not(windows))]
mod platform {
    pub fn is_orca_running() -> bool {
        false
    }
    pub fn is_orca_foreground() -> bool {
        false
    }
    pub fn focus_orca_main_window() -> Result<(), String> {
        Err("仅支持在 Windows 桌面版中切回 Orca".into())
    }
}

fn run_orca_cli(cli_path: &Path, args: &[&str], timeout: Duration) -> Option<Vec<u8>> {
    if !cli_path.is_file() {
        return None;
    }
    let mut cmd = Command::new(cli_path);
    cmd.args(args);
    let output = crate::orca_accounts::run_command_with_timeout(&mut cmd, timeout).ok()?;
    if !output.status.success() {
        return None;
    }
    Some(output.stdout)
}

fn fetch_orca_worktree_ps(cli_path: &Path) -> Option<OrcaWorktreeSnapshot> {
    let stdout = run_orca_cli(cli_path, &["worktree", "ps", "--json"], ORCA_PS_TIMEOUT)?;
    parse_orca_worktree_ps(&stdout)
}

fn fetch_latest_assistant_message(cli_path: &Path, session_id: &str) -> Option<String> {
    let trimmed = session_id.trim();
    if trimmed.is_empty() {
        return None;
    }
    let handle = if trimmed.starts_with("orca_session_id:") {
        trimmed.to_string()
    } else {
        format!("orca_session_id:{trimmed}")
    };
    let stdout = run_orca_cli(
        cli_path,
        &["agent", "read", &handle, "--limit", "8", "--json"],
        ORCA_READ_TIMEOUT,
    )?;
    parse_orca_agent_read(&stdout)
}

fn fetch_inbox_questions(cli_path: &Path) -> Option<Vec<OrcaInboxQuestion>> {
    let stdout = run_orca_cli(
        cli_path,
        &["orchestration", "inbox", "--full", "--json", "--limit", "30"],
        ORCA_PS_TIMEOUT,
    )?;
    parse_orchestration_inbox_questions(&stdout)
}

fn fetch_active_run_ids(cli_path: &Path) -> Option<Vec<String>> {
    let stdout = run_orca_cli(cli_path, &["orchestration", "run-list", "--json"], ORCA_PS_TIMEOUT)?;
    parse_active_run_ids(&stdout)
}

fn fetch_pending_gates(cli_path: &Path, run_id: &str) -> Option<Vec<OrcaPendingGate>> {
    let stdout = run_orca_cli(
        cli_path,
        &["orchestration", "gate-list", "--run", run_id, "--status", "pending", "--json", "--full"],
        ORCA_PS_TIMEOUT,
    )?;
    parse_pending_gates(&stdout, run_id)
}

fn build_session_context(session: &OrcaSession) -> String {
    let mut parts = Vec::new();
    if !session.repo.is_empty() && !session.workspace.is_empty() {
        parts.push(format!("{} / {}", session.repo, session.workspace));
    } else if !session.workspace.is_empty() {
        parts.push(session.workspace.clone());
    } else if !session.repo.is_empty() {
        parts.push(session.repo.clone());
    }
    if !session.agent.is_empty() {
        parts.push(session.agent.clone());
    }
    if !session.title.is_empty() {
        parts.push(truncate_within(&session.title, 36));
    }
    parts.join(" · ")
}

/// 汇总当前 Orca 活跃会话为收起态胶囊轻量状态快照（优先级：blocked > waiting > working > idle）。
pub(crate) fn summarize_orca_status(
    enabled: bool,
    running: bool,
    sessions: &[OrcaSession],
) -> OrcaStatusSnapshot {
    if !enabled || !running {
        return OrcaStatusSnapshot {
            enabled,
            running,
            phase: "idle".to_string(),
            ..Default::default()
        };
    }

    let mut blocked: Vec<&OrcaSession> = Vec::new();
    let mut waiting: Vec<&OrcaSession> = Vec::new();
    let mut working: Vec<&OrcaSession> = Vec::new();
    let mut subagent_working_count = 0usize;
    let mut inline_sessions_by_parent: HashMap<&str, usize> = HashMap::new();

    for s in sessions {
        if s.is_subagent && is_active_state(&s.state) {
            subagent_working_count += 1;
            if s.kind == "subagent" {
                if let Some(ref ppk) = s.parent_pane_key {
                    *inline_sessions_by_parent.entry(ppk.as_str()).or_insert(0) += 1;
                }
            }
        }
        match s.state.as_str() {
            st if is_blocked_state(st) => blocked.push(s),
            st if is_waiting_state(st) => waiting.push(s),
            st if is_active_state(st) => working.push(s),
            _ => {}
        }
    }

    // 兼容纯结构构造测试中仅填写 active_inline_children 而未展开子会话条目的场景。
    let mut extra_inline = 0usize;
    for s in sessions {
        if !s.is_subagent && s.active_inline_children > 0 {
            let counted = if s.pane_key.is_empty() {
                0
            } else {
                inline_sessions_by_parent
                    .get(s.pane_key.as_str())
                    .copied()
                    .unwrap_or(0)
            };
            extra_inline += s.active_inline_children.saturating_sub(counted);
        }
    }
    subagent_working_count += extra_inline;
    let working_count = working.len() + extra_inline;

    let (phase, label, focus_list): (&str, String, &[&OrcaSession]) = if !blocked.is_empty() {
        let lbl = if blocked.len() > 1 {
            format!("Orca 待处理·{}", blocked.len())
        } else {
            "Orca 待处理".to_string()
        };
        ("blocked", lbl, &blocked)
    } else if !waiting.is_empty() {
        let lbl = if waiting.len() > 1 {
            format!("Orca 待回复·{}", waiting.len())
        } else {
            "Orca 待回复".to_string()
        };
        ("waiting", lbl, &waiting)
    } else if working_count > 0 {
        let lbl = if working_count > 1 {
            format!("Orca 思考中·{}", working_count)
        } else {
            "Orca 思考中".to_string()
        };
        ("working", lbl, &working)
    } else {
        ("idle", String::new(), &[])
    };

    let tooltip = if focus_list.is_empty() && working_count == 0 {
        String::new()
    } else {
        let mut lines = Vec::new();
        for s in focus_list.iter().take(3) {
            let ctx = build_session_context(s);
            if !ctx.is_empty() {
                lines.push(ctx);
            }
        }
        let body = if lines.is_empty() {
            label.clone()
        } else {
            lines.join(" / ")
        };
        format!("{label} · {body}（点击切回 Orca）")
    };

    OrcaStatusSnapshot {
        enabled,
        running,
        working_count,
        subagent_working_count,
        blocked_count: blocked.len(),
        waiting_count: waiting.len(),
        phase: phase.to_string(),
        label,
        tooltip,
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

/// 构造结构化的主任务完成脉动通知，清洗 Markdown 并补充真实项目名与工作区选择器。
pub(crate) fn build_done_pulse_notice(
    session: &OrcaSession,
    snapshot: &OrcaWorktreeSnapshot,
    full_assistant_msg: Option<&str>,
    timestamp_ms: u64,
) -> OrcaPulseNotice {
    let (project_name, workspace_name, worktree_selector) =
        resolve_project_and_selector(session, snapshot);
    let raw_body = full_assistant_msg
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(session.last_message.as_str());
    let one_line_summary = extract_one_line_summary(raw_body, &session.title, 30);
    let full_details = clean_markdown_details(raw_body, 2000);
    let status_label = "已完成".to_string();
    let title = "Orca · 任务已完成".to_string();
    let summary = format!("{project_name} · {one_line_summary}");

    let mut tooltip_parts = Vec::new();
    if workspace_name.is_empty() || workspace_name == project_name {
        tooltip_parts.push(format!("{project_name} · {status_label}"));
    } else {
        tooltip_parts.push(format!("{project_name} / {workspace_name} · {status_label}"));
    }
    if !one_line_summary.is_empty() {
        tooltip_parts.push(one_line_summary.clone());
    }
    if !full_details.is_empty() && full_details != one_line_summary {
        tooltip_parts.push(truncate_within(&full_details, 180));
    }

    OrcaPulseNotice {
        id: format!("orca-done-{}-{timestamp_ms}", session.id),
        session_id: session.id.clone(),
        phase: "done".to_string(),
        title,
        summary,
        tooltip: tooltip_parts.join("\n"),
        timestamp_ms,
        project_name,
        workspace_name,
        worktree_selector,
        status_label,
        one_line_summary,
        full_details,
    }
}

fn publish_orca_status(
    app: &AppHandle,
    last: &mut Option<OrcaStatusSnapshot>,
    next: OrcaStatusSnapshot,
) {
    if last.as_ref() == Some(&next) {
        return;
    }
    if let Some(state) = app.try_state::<OrcaStatusState>() {
        *state.0.lock().unwrap_or_else(|e| e.into_inner()) = next.clone();
    }
    let _ = app.emit_to(BAR, ORCA_STATUS_EVENT, &next);
    *last = Some(next);
}

#[tauri::command]
pub(crate) fn orca_status(state: tauri::State<'_, OrcaStatusState>) -> OrcaStatusSnapshot {
    state.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

#[tauri::command]
pub(crate) async fn focus_orca_window() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(platform::focus_orca_main_window)
        .await
        .map_err(|_| "聚焦 Orca 窗口任务中断".to_string())?
}

fn activate_orca_worktree_sync(selector: Option<String>) -> Result<(), String> {
    #[cfg(test)]
    {
        let _ = selector;
        return Err("测试模式下禁止激活真实 Orca 窗口".into());
    }
    #[cfg(not(test))]
    {
        if let Some(sel) = selector
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.starts_with("folder:"))
        {
            if let Ok(Some(cfg)) = load_config() {
                let cli_path = PathBuf::from(cfg.cli_path);
                if cli_path.is_file() {
                    let mut cmd = Command::new(&cli_path);
                    cmd.args(["worktree", "activate", "--worktree", sel, "--json"]);
                    let _ = crate::orca_accounts::run_command_with_timeout(
                        &mut cmd,
                        ORCA_ACTIVATE_TIMEOUT,
                    );
                }
            }
        }
        platform::focus_orca_main_window()
    }
}

/// 按需激活指定 Orca worktree（跳过 `folder:` 非 git 工作区），无论成功与否均将 Orca 主窗口置前。
#[tauri::command]
pub(crate) async fn activate_orca_worktree(selector: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || activate_orca_worktree_sync(selector))
        .await
        .map_err(|_| "激活 Orca 工作区中断".to_string())?
}

/// 启动 Orca 后台状态监视线程，执行主任务完成脉动推送、多源待处理队列同步与空闲自适应退避。
pub(super) fn start(app: AppHandle) {
    std::thread::Builder::new()
        .name("island-orca-watch".into())
        .spawn(move || {
            let mut tracker = OrcaCompletionTracker::default();
            let mut pacer = OrcaWatchPacer::default();
            let mut last_status: Option<OrcaStatusSnapshot> = None;
            let mut remembered_connection = false;
            let mut inbox_failures: u32 = 0;
            let mut inbox_backoff: u32 = 0;
            let mut cached_inbox_questions: Vec<OrcaInboxQuestion> = Vec::new();
            let mut cached_run_ids: Vec<String> = Vec::new();
            let mut cached_gates: Vec<OrcaPendingGate> = Vec::new();

            while app.state::<AppState>().running.load(Ordering::Relaxed) {
                let cfg = load_config().ok().flatten();
                let enabled = cfg
                    .as_ref()
                    .is_some_and(|c| c.enabled && !c.cli_path.trim().is_empty());
                let running = enabled && platform::is_orca_running();

                if !enabled || !running {
                    pacer.reset();
                    publish_orca_status(
                        &app,
                        &mut last_status,
                        summarize_orca_status(enabled, running, &[]),
                    );
                    if !enabled {
                        tracker.reset();
                        remembered_connection = false;
                        inbox_failures = 0;
                        inbox_backoff = 0;
                        cached_inbox_questions.clear();
                        cached_run_ids.clear();
                        cached_gates.clear();
                        super::sync_orca_pending_items(&app, Vec::new());
                    }
                    std::thread::sleep(Duration::from_secs(ORCA_POLL_DORMANT_SECS));
                    continue;
                }

                let cli_path = PathBuf::from(cfg.unwrap().cli_path);
                let Some(snapshot) = fetch_orca_worktree_ps(&cli_path) else {
                    std::thread::sleep(Duration::from_secs(6));
                    continue;
                };

                let next_status = summarize_orca_status(true, true, &snapshot.sessions);
                let status_changed = last_status.as_ref() != Some(&next_status);
                let sessions_busy = next_status.phase != "idle"
                    || next_status.working_count > 0
                    || next_status.waiting_count > 0
                    || next_status.blocked_count > 0;
                publish_orca_status(&app, &mut last_status, next_status);

                // 1. 严格主任务完成脉动推送（已屏蔽子代理及 blocked/waiting 重复脉冲），并同步写入统一动态流。
                let fg = platform::is_orca_foreground();
                let completed = tracker.step(&snapshot, fg);
                let notify_completion = app
                    .try_state::<AppState>()
                    .is_none_or(|s| s.ui.read(|ui| ui.agent_completion_notify));
                for sess in completed.iter() {
                    let full_msg = fetch_latest_assistant_message(&cli_path, &sess.id);
                    let notice = build_done_pulse_notice(
                        sess,
                        &snapshot,
                        full_msg.as_deref(),
                        now_epoch_ms(),
                    );
                    if notify_completion {
                        super::feed::push_item(
                            &app,
                            super::AgentFeedItem {
                                id: notice.id.clone(),
                                source: Source::Orca,
                                kind: "completion".into(),
                                phase: "done".into(),
                                project_name: notice.project_name.clone(),
                                workspace_name: notice.workspace_name.clone(),
                                title: notice.title.clone(),
                                summary: notice.one_line_summary.clone(),
                                details: notice.full_details.clone(),
                                timestamp_ms: notice.timestamp_ms,
                                unread: true,
                                worktree_selector: notice.worktree_selector.clone(),
                                pid: None,
                                app_hint: Some("Orca".into()),
                            },
                        );
                        let _ = app.emit_to(BAR, ORCA_PULSE_EVENT, &notice);
                    }
                    if !remembered_connection {
                        setup::remember_connection(&app, Source::Orca);
                        remembered_connection = true;
                    }
                }

                let transition_or_completion =
                    status_changed || !completed.is_empty() || tracker.has_pending_done();
                let known_orchestration_work = !cached_run_ids.is_empty()
                    || !cached_inbox_questions.is_empty()
                    || !cached_gates.is_empty();
                let plan = pacer.plan_subprocesses(
                    sessions_busy,
                    transition_or_completion,
                    known_orchestration_work,
                );

                // 2. Tier 1: orchestration inbox（活跃态每轮检测，全空闲隔轮检测，失败指数退避，新状态跳变立即唤醒）。
                if status_changed {
                    inbox_backoff = 0;
                }
                if plan.poll_inbox {
                    if inbox_backoff > 0 {
                        inbox_backoff -= 1;
                    } else if let Some(questions) = fetch_inbox_questions(&cli_path) {
                        inbox_failures = 0;
                        cached_inbox_questions = questions;
                    } else {
                        inbox_failures = (inbox_failures + 1).min(4);
                        inbox_backoff = 1 << (inbox_failures - 1);
                    }
                }

                // 3. Tier 1: orchestration run-list（活跃/全空闲按节拍错峰刷新）与 pending gates。
                if plan.poll_run_list {
                    if let Some(run_ids) = fetch_active_run_ids(&cli_path) {
                        cached_run_ids = run_ids;
                    }
                }

                if cached_run_ids.is_empty() {
                    cached_gates.clear();
                } else {
                    let mut next_gates = Vec::new();
                    let mut all_ok = true;
                    for run_id in &cached_run_ids {
                        if let Some(gates) = fetch_pending_gates(&cli_path, run_id) {
                            next_gates.extend(gates);
                        } else {
                            all_ok = false;
                        }
                    }
                    if all_ok || !next_gates.is_empty() {
                        cached_gates = next_gates;
                    }
                }

                // 4. 汇总 Tier 1 与 Tier 2 待处理条目。
                let mut covered_sessions: HashSet<String> = HashSet::new();
                let mut desired = Vec::with_capacity(
                    cached_inbox_questions.len() + cached_gates.len(),
                );
                for q in &cached_inbox_questions {
                    if let Some(ref pane_key) = q.sender_pane_key {
                        covered_sessions.insert(pane_key.clone());
                    }
                    let (item, matched_sid) =
                        inbox_question_to_request(q, Some(&snapshot), &cli_path);
                    if let Some(sid) = matched_sid {
                        covered_sessions.insert(sid);
                    }
                    desired.push(item);
                }
                for g in &cached_gates {
                    desired.push(gate_to_request(g, &cli_path));
                }
                let tier2 = detect_tier2_jump_questions(&snapshot, &covered_sessions);
                desired.extend(tier2);
                let has_pending_desired = !desired.is_empty();
                super::sync_orca_pending_items(&app, desired);

                let active_after_poll = sessions_busy
                    || transition_or_completion
                    || has_pending_desired
                    || !cached_run_ids.is_empty();
                std::thread::sleep(pacer.next_poll_delay(active_after_poll));
            }
        })
        .ok();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_session(id: &str, state: &str, title: &str) -> OrcaSession {
        OrcaSession {
            id: id.into(),
            kind: "main".into(),
            agent: "antigravity".into(),
            state: state.into(),
            repo: "DesktopHub-Lite".into(),
            workspace: "main".into(),
            worktree_id: "wt-1".into(),
            workspace_kind: "git".into(),
            worktree_selector: Some("identity:wt2:local:1".into()),
            title: title.into(),
            updated_at: 100,
            ..Default::default()
        }
    }

    #[test]
    fn parses_real_worktree_ps_and_tracks_subagent_and_debounce_completion() {
        let tick0_json = r#"{
          "ok": true,
          "result": {
            "worktrees": [
              {
                "workspaceKind": "git",
                "worktreeId": "wt-app",
                "repo": "DesktopHub-Lite",
                "displayName": "ui-round8",
                "lastActivityAt": 1000,
                "address": { "environment": "local", "worktree": "identity:wt2:local:app" },
                "agents": [
                  {
                    "paneKey": "pane-main",
                    "orcaSessionId": "s-main",
                    "parentPaneKey": null,
                    "state": "working",
                    "agentType": "antigravity",
                    "taskTitle": "主任务重构",
                    "lastAssistantMessage": "正在处理中",
                    "updatedAt": 1000
                  },
                  {
                    "paneKey": "pane-sub",
                    "orcaSessionId": "s-sub",
                    "parentPaneKey": "pane-main",
                    "state": "working",
                    "agentType": "codex",
                    "taskTitle": "子任务",
                    "updatedAt": 1000
                  }
                ]
              }
            ]
          }
        }"#;
        let snap0 = parse_orca_worktree_ps(tick0_json.as_bytes()).unwrap();
        assert_eq!(snap0.sessions.len(), 2);
        assert!(!snap0.sessions[0].is_subagent);
        assert!(snap0.sessions[1].is_subagent);
        assert_eq!(
            snap0.sessions[0].worktree_selector.as_deref(),
            Some("identity:wt2:local:app")
        );

        let mut tracker = OrcaCompletionTracker::default();
        // 基线帧不触发。
        assert!(tracker.step(&snap0, false).is_empty());

        // 1. 子代理单独完成时静默，且主会话完成但子代理仍 working 时绝不误报。
        let mut snap_sub_done_only = snap0.clone();
        snap_sub_done_only.sessions[1].state = "done".into();
        assert!(tracker.step(&snap_sub_done_only, false).is_empty());

        let mut snap_main_done_sub_working = snap0.clone();
        snap_main_done_sub_working.sessions[0].state = "done".into();
        snap_main_done_sub_working.sessions[1].state = "working".into();
        assert!(tracker.step(&snap_main_done_sub_working, false).is_empty());
        assert!(tracker.step(&snap_main_done_sub_working, false).is_empty());

        // 2. 子代理清空后，首轮静默（进入 3s 派发防抖）。
        let mut snap_all_done = snap_main_done_sub_working.clone();
        snap_all_done.sessions[1].state = "done".into();
        assert!(tracker.step(&snap_all_done, false).is_empty());

        // 3. 防抖期间若新子代理启动，重置并取消本次触发。
        let mut snap_new_sub = snap_all_done.clone();
        snap_new_sub.sessions.push(OrcaSession {
            id: "s-sub-2".into(),
            pane_key: "pane-sub-2".into(),
            parent_pane_key: Some("pane-main".into()),
            is_subagent: true,
            state: "working".into(),
            worktree_id: "wt-app".into(),
            ..Default::default()
        });
        assert!(tracker.step(&snap_new_sub, false).is_empty());

        // 4. 新子代理结束后，经历 1 轮（3s）防抖再次观察到全部静默，主会话正确触发一次。
        let mut snap_sub2_done = snap_new_sub.clone();
        snap_sub2_done.sessions[2].state = "done".into();
        assert!(tracker.step(&snap_sub2_done, false).is_empty());
        let emitted = tracker.step(&snap_sub2_done, false);
        assert_eq!(emitted.len(), 1);
        assert_eq!(emitted[0].id, "s-main");

        // 已消费后后续帧不重复触发。
        assert!(tracker.step(&snap_sub2_done, false).is_empty());
    }

    #[test]
    fn resolves_bot_home_project_and_cleans_markdown_summary_and_details() {
        let raw = r#"{
          "ok": true,
          "result": {
            "worktrees": [
              {
                "workspaceKind": "folder-workspace",
                "worktreeId": "folder:bot-home-1",
                "repo": "Bots",
                "displayName": "hub",
                "bot": "hub",
                "botHome": true,
                "lastActivityAt": 900,
                "address": { "environment": "local", "worktree": "folder:bot-home-1" },
                "agents": [
                  {
                    "paneKey": "pane-hub",
                    "orcaSessionId": "s-hub",
                    "state": "done",
                    "agentType": "antigravity",
                    "taskTitle": "协调任务",
                    "lastAssistantMessage": "Orca · 任务已完成 · ### 修复已完成\n- 已修改 [approvals.rs](file:///D:/a.rs) 中的**核心逻辑**，并补充了 `cargo test` 验证。接下来可以继续前端联调。",
                    "updatedAt": 1000
                  }
                ]
              },
              {
                "workspaceKind": "git",
                "worktreeId": "wt-real",
                "repo": "elder_gov_fullstack",
                "displayName": "feat-ui",
                "bot": "hub",
                "lastActivityAt": 1200,
                "workspaceLineage": { "parentWorkspaceKey": "folder:bot-home-1" },
                "address": { "environment": "local", "worktree": "identity:wt2:local:elder" },
                "agents": []
              }
            ]
          }
        }"#;
        let snap = parse_orca_worktree_ps(raw.as_bytes()).unwrap();
        let hub_sess = &snap.sessions[0];
        let (proj, ws, selector) = resolve_project_and_selector(hub_sess, &snap);
        assert_eq!(proj, "elder_gov_fullstack");
        assert_eq!(ws, "feat-ui");
        assert_eq!(selector.as_deref(), Some("identity:wt2:local:elder"));

        let notice = build_done_pulse_notice(hub_sess, &snap, None, 42_000);
        assert_eq!(notice.project_name, "elder_gov_fullstack");
        assert_eq!(notice.status_label, "已完成");
        assert!(notice.one_line_summary.chars().count() <= 30);
        assert!(!notice.one_line_summary.contains('#'));
        assert!(!notice.one_line_summary.contains("**"));
        assert!(!notice.one_line_summary.contains('`'));
        assert!(!notice.one_line_summary.contains("Orca · 任务已完成"));
        assert!(notice.one_line_summary.contains("修复已完成"));
        assert!(notice.full_details.chars().count() <= 2000);
        assert!(notice.full_details.contains("核心逻辑"));

        let long_msg = "啊".repeat(2500);
        assert_eq!(clean_markdown_details(&long_msg, 2000).chars().count(), 2000);
    }

    #[test]
    fn parses_inbox_questions_filters_read_and_builds_reply_args() {
        let raw = r#"{
          "ok": true,
          "result": {
            "messages": [
              {
                "id": "msg-unread",
                "run_id": "run-123",
                "from_handle": "worker-1",
                "to_handle": "coordinator",
                "subject": "确认路由前缀",
                "body": "请问是否保留 /api/v1 前缀？",
                "type": "question",
                "read": 0,
                "sender_pane_key": "pane-w1",
                "created_at": "2026-12-01T10:00:00Z"
              },
              {
                "id": "msg-read",
                "run_id": "run-123",
                "from_handle": "worker-1",
                "to_handle": "coordinator",
                "subject": "已读问题",
                "body": "旧问题",
                "type": "question",
                "read": 1
              },
              {
                "id": "msg-note",
                "run_id": "run_unbound",
                "from_handle": "worker-2",
                "to_handle": "coordinator",
                "subject": "普通通知",
                "body": "不是问题",
                "type": "status",
                "read": false
              }
            ]
          }
        }"#;
        let items = parse_orchestration_inbox_questions(raw.as_bytes()).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, "msg-unread");

        let args_bound = build_reply_command_args(
            "msg-unread",
            Path::new("C:/tmp/reply.txt"),
            Some("run-123"),
            Some("coordinator"),
        );
        assert_eq!(
            args_bound,
            vec![
                "orchestration",
                "reply",
                "--id",
                "msg-unread",
                "--body-file",
                "C:/tmp/reply.txt",
                "--run",
                "run-123",
                "--from",
                "coordinator",
                "--json"
            ]
        );

        let args_unbound = build_reply_command_args(
            "msg-unread",
            Path::new("C:/tmp/reply.txt"),
            Some("run_unbound"),
            None,
        );
        assert!(!args_unbound.contains(&"--run".to_string()));
        assert!(!args_unbound.contains(&"--from".to_string()));
    }

    #[test]
    fn parses_active_runs_pending_gates_and_builds_gate_resolve_args() {
        let runs_raw = r#"{
          "ok": true,
          "result": {
            "runs": [
              { "id": "run_unbound", "objective": "unbound" },
              { "id": "run-old", "objective": "old", "legacy": true },
              { "id": "run-live", "objective": "主流程" }
            ]
          }
        }"#;
        let run_ids = parse_active_run_ids(runs_raw.as_bytes()).unwrap();
        assert_eq!(run_ids, vec!["run-live"]);

        let gates_raw = r#"{
          "ok": true,
          "result": {
            "runId": "run-live",
            "gates": [
              {
                "id": "gate-1",
                "status": "pending",
                "title": "是否合并分支？",
                "description": "全部测试已通过",
                "to_handle": "coordinator",
                "options": ["同意合并", "暂缓"]
              },
              {
                "id": "gate-2",
                "status": "resolved",
                "title": "已决门"
              }
            ]
          }
        }"#;
        let gates = parse_pending_gates(gates_raw.as_bytes(), "run-live").unwrap();
        assert_eq!(gates.len(), 1);
        assert_eq!(gates[0].id, "gate-1");
        assert_eq!(gates[0].questions[0].options.len(), 2);

        let args = build_gate_resolve_args("gate-1", "同意合并", Some("coordinator"));
        assert_eq!(
            args,
            vec![
                "orchestration",
                "gate-resolve",
                "--id",
                "gate-1",
                "--resolution",
                "同意合并",
                "--from",
                "coordinator",
                "--json"
            ]
        );
    }

    #[test]
    fn detects_tier2_ask_question_and_blocked_jump_confirm_items() {
        let snap = OrcaWorktreeSnapshot {
            worktrees: vec![],
            sessions: vec![
                OrcaSession {
                    id: "s-covered".into(),
                    state: "blocked".into(),
                    repo: "A".into(),
                    ..Default::default()
                },
                OrcaSession {
                    id: "s-ask".into(),
                    state: "waiting".into(),
                    repo: "DesktopHub-Lite".into(),
                    workspace: "ui-round8".into(),
                    worktree_selector: Some("identity:wt2:local:1".into()),
                    tool_name: Some("ask_question".into()),
                    tool_input: Some(r#"{"questions":[{"question":"选择发布通道？","options":[{"label":"Stable","description":"稳定版","recommended":true},{"label":"Canary"}]}]}"#.into()),
                    updated_at: 500,
                    ..Default::default()
                },
            ],
        };
        let mut covered = HashSet::new();
        covered.insert("s-covered".to_string());

        let items = detect_tier2_jump_questions(&snap, &covered);
        assert_eq!(items.len(), 1);
        let (req, target) = &items[0];
        assert_eq!(req.reply_mode, "jump-confirm");
        assert_eq!(req.project_name, "DesktopHub-Lite");
        assert_eq!(req.worktree_selector.as_deref(), Some("identity:wt2:local:1"));
        assert_eq!(req.questions.len(), 1);
        assert!(req.questions[0].options[0].recommended);
        assert!(matches!(target, PendingTarget::OrcaJumpConfirm { session_id } if session_id == "s-ask"));
    }

    #[test]
    fn parses_agent_read_and_skips_no_reply() {
        let raw = r#"{
          "ok": true,
          "result": {
            "entries": [
              { "kind": "message", "role": "assistant", "text": "真正的结果正文" },
              { "kind": "tool", "role": "assistant", "text": "ignored" },
              { "kind": "message", "role": "assistant", "text": "NO_REPLY" }
            ]
          }
        }"#;
        assert_eq!(
            parse_orca_agent_read(raw.as_bytes()).as_deref(),
            Some("真正的结果正文")
        );
        assert!(check_cli_json_ok(br#"{"ok":true}"#, "err").is_ok());
        assert!(check_cli_json_ok(br#"{"ok":false,"error":"denied"}"#, "err").is_err());
    }

    #[test]
    fn summarizes_orca_capsule_status_by_priority() {
        let idle = summarize_orca_status(true, true, &[mk_session("1", "done", "已完成")]);
        assert_eq!(idle.phase, "idle");
        assert!(idle.label.is_empty());

        let working = summarize_orca_status(
            true,
            true,
            &[
                mk_session("1", "working", "实现新功能"),
                mk_session("2", "working", "跑测试"),
            ],
        );
        assert_eq!(working.phase, "working");
        assert_eq!(working.working_count, 2);
        assert_eq!(working.label, "Orca 思考中·2");

        let waiting = summarize_orca_status(
            true,
            true,
            &[
                mk_session("1", "working", "A"),
                mk_session("2", "waiting", "等你回复"),
            ],
        );
        assert_eq!(waiting.phase, "waiting");
        assert_eq!(waiting.label, "Orca 待回复");

        let blocked = summarize_orca_status(
            true,
            true,
            &[
                mk_session("1", "waiting", "A"),
                mk_session("2", "blocked", "待审批"),
            ],
        );
        assert_eq!(blocked.phase, "blocked");
        assert_eq!(blocked.label, "Orca 待处理");
        assert!(blocked.tooltip.contains("点击切回 Orca"));
    }

    #[test]
    fn recognizes_needs_you_states_escalations_and_strips_run_mailbox_from_handle() {
        let raw = r#"{
          "ok": true,
          "result": {
            "worktrees": [
              {
                "workspaceKind": "git",
                "worktreeId": "wt-ny",
                "repo": "DesktopHub-Lite",
                "displayName": "qa",
                "address": { "worktree": "identity:wt2:local:ny" },
                "agents": [
                  {
                    "paneKey": "pane-ny",
                    "orcaSessionId": "s-ny",
                    "state": "needs_you",
                    "agentType": "codex",
                    "taskTitle": "等待方案确认",
                    "pendingQuestion": {
                      "questions": [
                        {
                          "question": "是否合并至主分支？",
                          "options": [
                            { "label": "立即合并", "recommended": true },
                            { "label": "暂缓" }
                          ]
                        }
                      ]
                    },
                    "updatedAt": 2000
                  }
                ]
              }
            ]
          }
        }"#;
        let snap = parse_orca_worktree_ps(raw.as_bytes()).unwrap();
        let items = detect_tier2_jump_questions(&snap, &HashSet::new());
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].0.questions[0].question, "是否合并至主分支？");
        assert_eq!(items[0].0.questions[0].options.len(), 2);

        let status = summarize_orca_status(true, true, &snap.sessions);
        assert_eq!(status.phase, "waiting");

        let inbox_raw = r#"{
          "ok": true,
          "result": {
            "messages": [
              {
                "id": "msg_esc_1",
                "type": "escalation",
                "read": false,
                "run_id": "run_abc",
                "from_handle": "worker-1",
                "to_handle": "run:run_abc",
                "subject": "需要确认端口策略",
                "body": "请选择监听端口"
              }
            ]
          }
        }"#;
        let qs = parse_orchestration_inbox_questions(inbox_raw.as_bytes()).unwrap();
        assert_eq!(qs.len(), 1);
        let args = build_reply_command_args(
            "msg_esc_1",
            Path::new("C:/tmp/r.txt"),
            Some("run_abc"),
            Some("run:run_abc"),
        );
        assert!(!args.contains(&"--from".to_string()));
        assert!(args.contains(&"--run".to_string()));
    }

    #[test]
    fn filters_out_stopped_worker_bounce_and_dispatch_system_notices() {
        let inbox_raw = r#"{
          "ok": true,
          "result": {
            "messages": [
              {
                "id": "msg_bounce_1",
                "type": "question",
                "read": false,
                "from_handle": "dispatch:ctx_c99bb036e383",
                "to_handle": "coordinator",
                "subject": "Mail did not reach the stopped worker",
                "body": "The worker of \"task\" (task_08b2644c5391) stopped before reading 1 queued message (latest: \"Re: Worker hit its usage limit\"). The mail is kept for your next send to dispatch:ctx_c99bb036e383."
              },
              {
                "id": "msg_dispatch_esc",
                "type": "escalation",
                "read": false,
                "from_handle": "dispatch:ctx_abc123",
                "to_handle": "coordinator",
                "subject": "Worker status update",
                "body": "Internal dispatch notification"
              },
              {
                "id": "msg_real_q",
                "type": "question",
                "read": false,
                "from_handle": "worker-ui",
                "to_handle": "coordinator",
                "subject": "确认发版版本号",
                "body": "本次是否直接打 0.1.5？"
              }
            ]
          }
        }"#;
        let qs = parse_orchestration_inbox_questions(inbox_raw.as_bytes()).unwrap();
        assert_eq!(qs.len(), 1);
        assert_eq!(qs[0].id, "msg_real_q");
    }

    #[test]
    fn adaptive_watch_pacer_backs_off_when_idle_and_wakes_immediately_on_activity() {
        let mut pacer = OrcaWatchPacer::default();

        // 首轮（tick=0）即使全空闲也必须同时拉取 inbox 与 run-list 建立基线，随后进入第 1 档 10s 空闲退避
        let plan0 = pacer.plan_subprocesses(false, false, false);
        assert_eq!(
            plan0,
            OrcaSubprocessPlan {
                poll_inbox: true,
                poll_run_list: true
            }
        );
        assert_eq!(pacer.next_poll_delay(false), Duration::from_secs(10));

        // 连续第 2 轮全空闲（tick=1）：仅错峰查 run-list，跳过 inbox，维持 10s 退避
        let plan1 = pacer.plan_subprocesses(false, false, false);
        assert_eq!(
            plan1,
            OrcaSubprocessPlan {
                poll_inbox: false,
                poll_run_list: true
            }
        );
        assert_eq!(pacer.next_poll_delay(false), Duration::from_secs(10));

        // 连续第 3 轮全空闲（tick=2）：隔轮查 inbox、跳过 run-list，并升级至 12s 深度空闲退避
        let plan2 = pacer.plan_subprocesses(false, false, false);
        assert_eq!(
            plan2,
            OrcaSubprocessPlan {
                poll_inbox: true,
                poll_run_list: false
            }
        );
        assert_eq!(pacer.next_poll_delay(false), Duration::from_secs(12));

        // 连续第 4 轮全空闲（tick=3）：inbox 与 run-list 均跳过（仅保留 worktree ps），保持 12s
        let plan3 = pacer.plan_subprocesses(false, false, false);
        assert_eq!(
            plan3,
            OrcaSubprocessPlan {
                poll_inbox: false,
                poll_run_list: false
            }
        );
        assert_eq!(pacer.next_poll_delay(false), Duration::from_secs(12));

        // 一旦会话进入 working / waiting / blocked 或出现新状态跳变：立即恢复 inbox + run-list 并切回 4s 灵敏轮询
        let active_plan = pacer.plan_subprocesses(true, true, false);
        assert_eq!(
            active_plan,
            OrcaSubprocessPlan {
                poll_inbox: true,
                poll_run_list: true
            }
        );
        assert_eq!(pacer.next_poll_delay(true), Duration::from_secs(4));

        // 活动结束后重新回到空闲，从第 1 档 10s 重新平滑退避
        let _ = pacer.plan_subprocesses(false, false, false);
        assert_eq!(pacer.next_poll_delay(false), Duration::from_secs(10));
    }
}
