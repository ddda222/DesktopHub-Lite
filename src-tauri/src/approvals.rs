//! 一个连接对应一次人工决定。审批正文只存在于请求进程、队列和灵动岛内存中。
pub(crate) mod feed;
pub(crate) mod focus;
pub(crate) mod orca;
mod pipe;
mod questions;
pub(crate) mod setup;

pub(crate) use feed::{AgentFeedItem, AgentNotificationFeed};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashSet, VecDeque},
    io::{Read, Write},
    path::PathBuf,
    sync::Mutex,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tokio::sync::oneshot;

use crate::windows::BAR;
use questions::{Question, Response};

const MAX_BYTES: usize = 128 * 1024;
const WAIT: Duration = Duration::from_secs(240);
const CHANGED: &str = "approvals-changed";
const MAX_HANDLED_EXTERNAL_KEYS: usize = 256;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum Source { Codex, DSH, Orca }

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind { #[default] Approval, Questions, Notice }

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Request {
    pub(crate) source: Source,
    #[serde(default)]
    pub(crate) kind: Kind,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) questions: Vec<Question>,
    pub(crate) tool: String,
    pub(crate) title: String,
    pub(crate) context: String,
    pub(crate) details: String,
    #[serde(default)]
    pub(crate) project_name: String,
    #[serde(default)]
    pub(crate) role_label: String,
    #[serde(default)]
    pub(crate) reply_mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) worktree_selector: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) external_key: Option<String>,
    /// 来源宿主进程 PID（由命名管道适配器传入，供通用窗口唤出精准回溯）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) source_pid: Option<u32>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Answer { Allow, Deny, Delegate, Answers(Vec<Response>) }

/// 待处理项的应答投递目标：区分命名管道实时会话与 Orca 异步命令行回写/跳转确认。
pub(crate) enum PendingTarget {
    Pipe(oneshot::Sender<Answer>),
    OrcaInbox {
        msg_id: String,
        run_id: Option<String>,
        from_handle: Option<String>,
        cli_path: PathBuf,
    },
    OrcaGate {
        gate_id: String,
        from_handle: Option<String>,
        cli_path: PathBuf,
    },
    OrcaJumpConfirm {
        #[allow(dead_code)]
        session_id: String,
    },
}

struct Pending {
    id: u64,
    request: Request,
    target: PendingTarget,
}

#[derive(Default)]
pub(crate) struct Approvals(Mutex<Queue>);

#[derive(Default)]
struct Queue {
    pending: VecDeque<Pending>,
    revision: u64,
    ready: bool,
    visible: bool,
    handled_external_keys: VecDeque<String>,
    handled_external_set: HashSet<String>,
}

impl Queue {
    fn is_handled(&self, key: &str) -> bool {
        self.handled_external_set.contains(key)
    }

    fn mark_handled(&mut self, key: String) {
        if self.handled_external_set.contains(&key) {
            return;
        }
        if self.handled_external_keys.len() >= MAX_HANDLED_EXTERNAL_KEYS {
            if let Some(oldest) = self.handled_external_keys.pop_front() {
                self.handled_external_set.remove(&oldest);
            }
        }
        self.handled_external_set.insert(key.clone());
        self.handled_external_keys.push_back(key);
    }

    /// 按与管道队列一致的优先级插入（Notice 排在正式请求之后）。
    fn insert_prioritized(&mut self, request: Request, target: PendingTarget) -> u64 {
        self.revision += 1;
        let id = self.revision;
        let index = if request.kind == Kind::Notice {
            self.pending.len()
        } else {
            self.pending
                .iter()
                .position(|p| p.request.kind == Kind::Notice)
                .unwrap_or(self.pending.len())
        };
        self.pending.insert(index, Pending { id, request, target });
        id
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    revision: u64,
    count: usize,
    current: Option<Card>,
    items: Vec<Card>,
}

#[derive(Clone, Serialize)]
struct Card {
    id: String,
    #[serde(flatten)]
    request: Request,
}

fn changed(app: &AppHandle) {
    let _ = app.emit_to(BAR, CHANGED, ());
}

pub(crate) fn visibility(app: &AppHandle, visible: bool) {
    let Some(state) = app.try_state::<Approvals>() else { return };
    let mut q = state.0.lock().unwrap_or_else(|e| e.into_inner());
    // 窗口短暂收起或隐藏时严禁清空待答提问/审批队列；仅在程序退出时由 shutdown() 清理。
    q.visible = visible;
}

/// 仅清空待处理队列的内部辅助函数（供退出流程与单测共用）。
fn shutdown_queue(q: &mut Queue) -> bool {
    if q.pending.is_empty() {
        return false;
    }
    q.pending.clear();
    q.revision += 1;
    true
}

/// 应用程序退出时关闭全部应答通道，将待处理请求立即交回原智能体。
pub(crate) fn shutdown(app: &AppHandle) {
    let Some(state) = app.try_state::<Approvals>() else { return };
    let mut q = state.0.lock().unwrap_or_else(|e| e.into_inner());
    let dirty = shutdown_queue(&mut q);
    drop(q);
    if dirty {
        changed(app);
    }
}

#[tauri::command]
pub(crate) fn approval_snapshot(window: WebviewWindow, state: State<'_, Approvals>) -> Result<Snapshot, String> {
    if window.label() != BAR { return Err("请在灵动岛查看审批".into()); }
    let bar_visible = window.is_visible().unwrap_or(false);
    let mut q = state.0.lock().unwrap_or_else(|e| e.into_inner());
    q.ready = true;
    // 启动时序兜底：若 bar 窗口已实际可见但 visibility(true) 尚未到达，立即同步 visible 避免漏收首批 Orca 提问。
    if bar_visible {
        q.visible = true;
    }
    let items: Vec<Card> = q
        .pending
        .iter()
        .map(|p| Card {
            id: p.id.to_string(),
            request: p.request.clone(),
        })
        .collect();
    let current = items.first().cloned();
    Ok(Snapshot {
        revision: q.revision,
        count: items.len(),
        current,
        items,
    })
}

/// 幂等合并 Orca 多源捕获队列：保留已存在项、跳过已处理键、撤回源端已消失的旧项。
fn sync_orca_queue(q: &mut Queue, desired: Vec<(Request, PendingTarget)>) -> bool {
    let desired_keys: HashSet<String> = desired
        .iter()
        .filter_map(|(req, _)| req.external_key.clone())
        .collect();

    let mut dirty = false;
    let prev_len = q.pending.len();
    q.pending.retain(|p| {
        if matches!(p.target, PendingTarget::Pipe(_)) {
            return true;
        }
        p.request
            .external_key
            .as_deref()
            .is_some_and(|key| desired_keys.contains(key))
    });
    if q.pending.len() != prev_len {
        dirty = true;
    }

    for (req, target) in desired {
        let Some(ref ext_key) = req.external_key else {
            continue;
        };
        if q.is_handled(ext_key) {
            continue;
        }
        if q.pending
            .iter()
            .any(|p| p.request.external_key.as_deref() == Some(ext_key.as_str()))
        {
            continue;
        }
        if q.pending.len() >= 32 {
            break;
        }
        q.insert_prioritized(req, target);
        dirty = true;
    }

    if dirty {
        q.revision += 1;
    }
    dirty
}

/// 将本轮 Orca 捕获的待回答/待决策条目同步到灵动岛待处理队列。
pub(crate) fn sync_orca_pending_items(app: &AppHandle, desired: Vec<(Request, PendingTarget)>) {
    let Some(state) = app.try_state::<Approvals>() else { return };
    let mut q = state.0.lock().unwrap_or_else(|e| e.into_inner());
    if !q.ready {
        return;
    }
    let dirty = sync_orca_queue(&mut q, desired);
    drop(q);
    if dirty {
        changed(app);
    }
}

/// 校验前端提交的回答与目标请求是否匹配。
fn validate_answer_for_request(request: &Request, answer: &Answer) -> Result<(), String> {
    match (answer, request.kind) {
        (Answer::Delegate, _) | (Answer::Allow | Answer::Deny, Kind::Approval) => Ok(()),
        (Answer::Answers(values), Kind::Questions)
            if questions::valid_answers(&request.questions, values) =>
        {
            if serde_json::to_vec(answer).map_err(|_| "无法读取回答")?.len() > MAX_BYTES {
                return Err("回答过长，请缩短内容或回原应用回答".into());
            }
            Ok(())
        }
        _ => Err("回答与当前问题不匹配".into()),
    }
}

/// 将待提交给 Orca CLI 的应答转为纯文本。
fn format_orca_answer_text(request: &Request, answer: &Answer) -> Result<String, String> {
    let text = match answer {
        Answer::Answers(values) => questions::format_responses_as_text(&request.questions, values),
        Answer::Allow => "同意放行".to_string(),
        Answer::Deny => "拒绝".to_string(),
        Answer::Delegate => String::new(),
    };
    let trimmed = text.trim().to_string();
    if trimmed.is_empty() {
        return Err("请先选择选项或输入回答内容".into());
    }
    Ok(trimmed)
}

#[tauri::command]
pub(crate) async fn answer_approval(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, Approvals>,
    id: String,
    answer: Answer,
) -> Result<(), String> {
    if window.label() != BAR { return Err("请在灵动岛处理审批".into()); }
    let id: u64 = id.parse().map_err(|_| "审批编号无效")?;

    enum Action {
        ImmediatePipe(oneshot::Sender<Answer>, Answer),
        ImmediateDone,
        OrcaInboxReply {
            msg_id: String,
            run_id: Option<String>,
            from_handle: Option<String>,
            cli_path: PathBuf,
            body: String,
            ext_key: Option<String>,
        },
        OrcaGateResolve {
            gate_id: String,
            from_handle: Option<String>,
            cli_path: PathBuf,
            resolution: String,
            ext_key: Option<String>,
        },
    }

    let (action, feed_after) = {
        let mut q = state.0.lock().unwrap_or_else(|e| e.into_inner());
        let Some(pos) = q.pending.iter().position(|p| p.id == id) else {
            return Err("这项审批已结束".into());
        };
        validate_answer_for_request(&q.pending[pos].request, &answer)?;

        let is_delegate = matches!(answer, Answer::Delegate);
        let needs_async_cli = !is_delegate
            && matches!(
                q.pending[pos].target,
                PendingTarget::OrcaInbox { .. } | PendingTarget::OrcaGate { .. }
            );

        let completed_meta = if !is_delegate && q.pending[pos].request.kind != Kind::Notice {
            let entry = &q.pending[pos].request;
            Some((
                id,
                entry.source,
                entry.kind,
                entry.project_name.clone(),
                entry.title.clone(),
                entry.context.clone(),
                entry.worktree_selector.clone(),
                entry.source_pid,
            ))
        } else {
            None
        };

        let act = if needs_async_cli {
            let entry = &q.pending[pos];
            let body_text = format_orca_answer_text(&entry.request, &answer)?;
            let ext_key = entry.request.external_key.clone();
            match &entry.target {
                PendingTarget::OrcaInbox { msg_id, run_id, from_handle, cli_path } => {
                    Action::OrcaInboxReply {
                        msg_id: msg_id.clone(),
                        run_id: run_id.clone(),
                        from_handle: from_handle.clone(),
                        cli_path: cli_path.clone(),
                        body: body_text,
                        ext_key,
                    }
                }
                PendingTarget::OrcaGate { gate_id, from_handle, cli_path } => {
                    Action::OrcaGateResolve {
                        gate_id: gate_id.clone(),
                        from_handle: from_handle.clone(),
                        cli_path: cli_path.clone(),
                        resolution: body_text,
                        ext_key,
                    }
                }
                PendingTarget::Pipe(_) | PendingTarget::OrcaJumpConfirm { .. } => unreachable!(),
            }
        } else {
            let Some(pending) = q.pending.remove(pos) else {
                return Err("这项审批已结束".into());
            };
            if let Some(key) = pending.request.external_key {
                q.mark_handled(key);
            }
            q.revision += 1;
            match pending.target {
                PendingTarget::Pipe(reply) => Action::ImmediatePipe(reply, answer),
                PendingTarget::OrcaInbox { .. }
                | PendingTarget::OrcaGate { .. }
                | PendingTarget::OrcaJumpConfirm { .. } => Action::ImmediateDone,
            }
        };
        (act, completed_meta)
    };

    let record_handled = |meta: Option<(u64, Source, Kind, String, String, String, Option<String>, Option<u32>)>, summary_label: &str| {
        let Some((req_id, src, kind, project_name, title, context, worktree_selector, pid)) = meta else {
            return;
        };
        if !app
            .try_state::<crate::AppState>()
            .is_none_or(|s| s.ui.snapshot().agent_completion_notify)
        {
            return;
        }
        let kind_str = match kind {
            Kind::Approval => "approval",
            Kind::Questions => "question",
            Kind::Notice => "notice",
        };
        let app_hint = match src {
            Source::Orca => Some("Orca".to_string()),
            Source::DSH => Some("DeepSeek Harness".to_string()),
            Source::Codex => Some("codex".to_string()),
        };
        let display_project = if project_name.trim().is_empty() {
            format!("{src:?}")
        } else {
            project_name
        };
        feed::push_item(
            &app,
            AgentFeedItem {
                id: format!("handled-{req_id}"),
                source: src,
                kind: kind_str.into(),
                phase: "done".into(),
                project_name: display_project.clone(),
                workspace_name: display_project,
                title,
                summary: summary_label.into(),
                details: context,
                timestamp_ms: feed::now_epoch_ms(),
                unread: false,
                worktree_selector,
                pid,
                app_hint,
            },
        );
    };

    match action {
        Action::ImmediatePipe(reply, ans) => {
            let summary = match &ans {
                Answer::Allow => "已允许执行",
                Answer::Deny => "已拒绝执行",
                Answer::Answers(_) => "已回复提问",
                Answer::Delegate => "已交回原应用",
            };
            let result = reply.send(ans);
            changed(&app);
            if result.is_ok() {
                record_handled(feed_after, summary);
            }
            result.map_err(|_| "原任务已撤回审批".into())
        }
        Action::ImmediateDone => {
            changed(&app);
            record_handled(feed_after, "已处理");
            Ok(())
        }
        Action::OrcaInboxReply { msg_id, run_id, from_handle, cli_path, body, ext_key } => {
            let res = tauri::async_runtime::spawn_blocking(move || {
                orca::reply_inbox_question(
                    &cli_path,
                    &msg_id,
                    run_id.as_deref(),
                    from_handle.as_deref(),
                    &body,
                )
            })
            .await
            .map_err(|_| "回传 Orca 回答中断".to_string())?;
            res?;

            let mut q = state.0.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(removed) = q
                .pending
                .iter()
                .position(|p| p.id == id)
                .and_then(|pos| q.pending.remove(pos))
            {
                if let Some(key) = removed.request.external_key.or(ext_key) {
                    q.mark_handled(key);
                }
                q.revision += 1;
            } else if let Some(key) = ext_key {
                q.mark_handled(key);
            }
            drop(q);
            changed(&app);
            record_handled(feed_after, "已回复 Orca 提问");
            Ok(())
        }
        Action::OrcaGateResolve { gate_id, from_handle, cli_path, resolution, ext_key } => {
            let res = tauri::async_runtime::spawn_blocking(move || {
                orca::resolve_gate(&cli_path, &gate_id, from_handle.as_deref(), &resolution)
            })
            .await
            .map_err(|_| "提交 Orca 决策门中断".to_string())?;
            res?;

            let mut q = state.0.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(removed) = q
                .pending
                .iter()
                .position(|p| p.id == id)
                .and_then(|pos| q.pending.remove(pos))
            {
                if let Some(key) = removed.request.external_key.or(ext_key) {
                    q.mark_handled(key);
                }
                q.revision += 1;
            } else if let Some(key) = ext_key {
                q.mark_handled(key);
            }
            drop(q);
            changed(&app);
            record_handled(feed_after, "已处理 Orca 决策门");
            Ok(())
        }
    }
}

fn enqueue(app: &AppHandle, request: Request) -> Option<(u64, oneshot::Receiver<Answer>)> {
    if request.kind == Kind::Notice {
        let project_name = if request.project_name.trim().is_empty() {
            format!("{:?}", request.source)
        } else {
            request.project_name.clone()
        };
        let app_hint = match request.source {
            Source::Orca => Some("Orca".to_string()),
            Source::DSH => Some("DeepSeek Harness".to_string()),
            Source::Codex => Some("codex".to_string()),
        };
        let ts = feed::now_epoch_ms();
        feed::push_item(
            app,
            AgentFeedItem {
                id: request
                    .external_key
                    .clone()
                    .unwrap_or_else(|| format!("notice-{:?}-{ts}", request.source)),
                source: request.source,
                kind: "notice".into(),
                phase: if request.tool == "等待处理" { "waiting".into() } else { "info".into() },
                project_name: project_name.clone(),
                workspace_name: project_name,
                title: request.title.clone(),
                summary: request.title.clone(),
                details: if request.details.trim().is_empty() {
                    request.context.clone()
                } else {
                    request.details.clone()
                },
                timestamp_ms: ts,
                unread: true,
                worktree_selector: request.worktree_selector.clone(),
                pid: request.source_pid,
                app_hint,
            },
        );
    }
    let state = app.state::<Approvals>();
    let mut q = state.0.lock().unwrap_or_else(|e| e.into_inner());
    if !q.ready || q.pending.len() >= 32 { return None; }
    let (reply, receive) = oneshot::channel();
    let id = q.insert_prioritized(request, PendingTarget::Pipe(reply));
    drop(q);
    changed(app);
    Some((id, receive))
}

fn withdraw(app: &AppHandle, id: u64) {
    let state = app.state::<Approvals>();
    let mut q = state.0.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(index) = q.pending.iter().position(|p| p.id == id) {
        q.pending.remove(index);
        q.revision += 1;
        drop(q);
        changed(app);
    }
}

pub(crate) fn start(app: AppHandle) {
    orca::start(app.clone());
    tauri::async_runtime::spawn(async move {
        if pipe::serve(app).await.is_err() {
            crate::log_warn!("灵动岛审批连接不可用，请在原应用中审批");
        }
    });
}

fn text_field<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str().filter(|v| !v.trim().is_empty())
}

/// 从路径文本中提取末级目录名作为兜底项目名。
fn path_basename(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return None;
    }
    trimmed
        .rsplit(['/', '\\'])
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn derive_project_name(input: &Value, context: &str) -> String {
    if let Some(explicit) = text_field(input, "projectName") {
        return explicit.trim().to_string();
    }
    if let Some(cwd) = text_field(input, "cwd") {
        if let Some(name) = path_basename(cwd) {
            return name;
        }
    }
    if let Some(first) = context.split(" · ").next().map(str::trim) {
        if first.contains(['/', '\\', ':']) {
            if let Some(name) = path_basename(first) {
                return name;
            }
        }
    }
    String::new()
}

fn adapter_request(source: Source, question_channel: bool) -> Option<Request> {
    let mut bytes = Vec::new();
    std::io::stdin().take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() > MAX_BYTES { return None; }
    let input: Value = serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes)).ok()?;
    if question_channel {
        let kind: Kind = serde_json::from_value(input.get("kind")?.clone()).ok()?;
        let questions: Vec<Question> = match kind {
            Kind::Questions => {
                let list = serde_json::from_value::<Vec<Question>>(input.get("questions")?.clone()).ok()?;
                if !questions::valid_questions(&list) { return None; }
                list
            }
            Kind::Notice => Vec::new(),
            Kind::Approval => return None,
        };
        let context = text_field(&input, "context").unwrap_or_default().to_string();
        let project_name = derive_project_name(&input, &context);
        let role_label = text_field(&input, "roleLabel")
            .unwrap_or("主会话")
            .trim()
            .to_string();
        let reply_mode = text_field(&input, "replyMode")
            .unwrap_or("direct")
            .trim()
            .to_string();
        return Some(Request {
            source,
            kind,
            questions,
            tool: "提问".into(),
            title: text_field(&input, "title")?.into(),
            context,
            details: input["details"].as_str().unwrap_or_default().into(),
            project_name,
            role_label,
            reply_mode,
            worktree_selector: None,
            external_key: None,
            source_pid: None,
        });
    }
    let (tool, title, details, context) = match source {
        Source::Codex => {
            if text_field(&input, "hook_event_name") != Some("PermissionRequest") { return None; }
            let tool = text_field(&input, "tool_name")?;
            let args = input.get("tool_input")?.as_object()?;
            if args.is_empty() { return None; }
            let title = args.get("description").and_then(Value::as_str).filter(|d| !d.trim().is_empty())
                .map(str::to_owned).unwrap_or_else(|| format!("请求使用 {tool}"));
            let details = serde_json::to_string_pretty(args).ok()?;
            let context = ["cwd", "session_id"].iter().filter_map(|key| text_field(&input, key)).collect::<Vec<_>>().join(" · ");
            (tool, title, details, context)
        }
        Source::DSH => (text_field(&input, "tool")?, text_field(&input, "title")?.to_owned(),
            text_field(&input, "details")?.to_owned(), text_field(&input, "context")?.to_owned()),
        Source::Orca => return None,
    };
    let project_name = derive_project_name(&input, &context);
    let role_label = text_field(&input, "roleLabel")
        .unwrap_or("权限审批")
        .trim()
        .to_string();
    let reply_mode = text_field(&input, "replyMode")
        .unwrap_or("direct")
        .trim()
        .to_string();
    Some(Request {
        source,
        kind: Kind::Approval,
        questions: Vec::new(),
        tool: tool.into(),
        title,
        details,
        context,
        project_name,
        role_label,
        reply_mode,
        worktree_selector: None,
        external_key: None,
        source_pid: None,
    })
}

/// 在注册 Tauri 单实例插件之前处理；关闭灵动岛时调用适配器不会启动主窗口。
pub(crate) fn run_adapter() -> bool {
    let (source, question_channel) = match std::env::args_os().nth(1).as_deref().and_then(|arg| arg.to_str()) {
        Some("--codex-approval") => (Source::Codex, false),
        Some("--dsh-approval") => (Source::DSH, false),
        Some("--dsh-question") => (Source::DSH, true),
        _ => return false,
    };
    let answer = adapter_request(source, question_channel).and_then(|mut req| {
        let supervisor = std::env::args_os().nth(2)?.to_str()?.parse::<u32>().ok()?;
        req.source_pid = Some(supervisor);
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().ok()?;
        runtime.block_on(pipe::ask(req, supervisor)).ok()
    }).unwrap_or(Answer::Delegate);
    let output = match (source, answer) {
        (Source::Codex, Answer::Delegate | Answer::Answers(_)) => json!({}),
        (Source::Codex, decision) => json!({"hookSpecificOutput": {"hookEventName": "PermissionRequest",
            "decision": {"behavior": if matches!(decision, Answer::Allow) { "allow" } else { "deny" }}}}),
        (Source::DSH, Answer::Answers(values)) if question_channel => json!({"answers": values}),
        (Source::DSH, Answer::Allow) if !question_channel => json!("allowed-once"),
        (Source::DSH, Answer::Deny) if !question_channel => json!("rejected"),
        (Source::DSH, _) => json!("delegate"),
        (Source::Orca, _) => json!("delegate"),
    };
    let _ = writeln!(std::io::stdout().lock(), "{output}");
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_orca_req(ext_key: &str, kind: Kind) -> (Request, PendingTarget) {
        (
            Request {
                source: Source::Orca,
                kind,
                questions: Vec::new(),
                tool: "提问".into(),
                title: ext_key.into(),
                context: String::new(),
                details: String::new(),
                project_name: "Demo".into(),
                role_label: "主会话".into(),
                reply_mode: "direct".into(),
                worktree_selector: None,
                external_key: Some(ext_key.into()),
                source_pid: None,
            },
            PendingTarget::OrcaJumpConfirm {
                session_id: "s-1".into(),
            },
        )
    }

    #[test]
    fn sync_orca_queue_merges_dedups_and_withdraws_idempotently() {
        let mut q = Queue::default();
        assert!(sync_orca_queue(&mut q, vec![mk_orca_req("k1", Kind::Questions)]));
        assert_eq!(q.pending.len(), 1);
        let rev1 = q.revision;

        // 相同集合再次同步应幂等，不触发 revision 变更。
        assert!(!sync_orca_queue(&mut q, vec![mk_orca_req("k1", Kind::Questions)]));
        assert_eq!(q.revision, rev1);

        // k1 已被处理后，再次同步应跳过。
        q.pending.pop_front();
        q.mark_handled("k1".into());
        assert!(!sync_orca_queue(&mut q, vec![mk_orca_req("k1", Kind::Questions)]));
        assert!(q.pending.is_empty());

        // k2 入队后若源端消失，应自动撤回。
        assert!(sync_orca_queue(&mut q, vec![mk_orca_req("k2", Kind::Questions)]));
        assert_eq!(q.pending.len(), 1);
        assert!(sync_orca_queue(&mut q, Vec::new()));
        assert!(q.pending.is_empty());
    }

    #[test]
    fn handled_external_keys_evicts_oldest_past_capacity() {
        let mut q = Queue::default();
        for i in 0..(MAX_HANDLED_EXTERNAL_KEYS + 5) {
            q.mark_handled(format!("key-{i}"));
        }
        assert_eq!(q.handled_external_keys.len(), MAX_HANDLED_EXTERNAL_KEYS);
        assert!(!q.is_handled("key-0"));
        assert!(q.is_handled(&format!("key-{}", MAX_HANDLED_EXTERNAL_KEYS + 4)));
    }

    #[test]
    fn hiding_bar_preserves_pending_queue_while_shutdown_clears_it() {
        let mut q = Queue::default();
        q.ready = true;
        q.visible = true;
        let (req, target) = mk_orca_req("k-keep", Kind::Questions);
        q.insert_prioritized(req, target);
        // 模拟隐藏灵动岛：仅更新 visible 标志，不清除队列。
        q.visible = false;
        assert_eq!(q.pending.len(), 1);
        let rev_before = q.revision;
        assert!(shutdown_queue(&mut q));
        assert!(q.pending.is_empty());
        assert_eq!(q.revision, rev_before + 1);
        assert!(!shutdown_queue(&mut q));
    }
}
