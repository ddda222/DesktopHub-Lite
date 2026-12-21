//! 智能体通知动态流：集中维护最近 30 条 Orca / DSH / Codex 任务完成、提醒与处理记录。
//!
//! - 驻留于 Rust 宿主内存，避免灵动岛前端切换页签、隐藏或重绘导致记录丢失；
//! - 每次变更后通过 `agent-feed-changed` 事件向灵动岛主窗口广播最新全量列表。

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use super::Source;
use crate::windows::BAR;

pub const AGENT_FEED_EVENT: &str = "agent-feed-changed";
pub const MAX_AGENT_FEED_ITEMS: usize = 30;

/// 单条智能体通知/动态记录。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentFeedItem {
    pub id: String,
    pub source: Source,
    /// "completion" | "notice" | "approval" | "question"
    pub kind: String,
    /// "done" | "waiting" | "blocked" | "info"
    pub phase: String,
    pub project_name: String,
    pub workspace_name: String,
    pub title: String,
    pub summary: String,
    pub details: String,
    pub timestamp_ms: u64,
    pub unread: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_selector: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_hint: Option<String>,
}

/// 线程安全的智能体动态流队列（上限 30 条，新条目置顶并按 ID 去重）。
#[derive(Default)]
pub struct AgentNotificationFeed(Mutex<VecDeque<AgentFeedItem>>);

impl AgentNotificationFeed {
    pub fn snapshot(&self) -> Vec<AgentFeedItem> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .cloned()
            .collect()
    }

    pub fn push(&self, item: AgentFeedItem) -> Vec<AgentFeedItem> {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|existing| existing.id != item.id);
        guard.push_front(item);
        while guard.len() > MAX_AGENT_FEED_ITEMS {
            guard.pop_back();
        }
        guard.iter().cloned().collect()
    }

    pub fn mark_read(&self, id: &str) -> Option<Vec<AgentFeedItem>> {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let mut changed = false;
        for item in guard.iter_mut() {
            if item.id == id && item.unread {
                item.unread = false;
                changed = true;
            }
        }
        changed.then(|| guard.iter().cloned().collect())
    }

    pub fn mark_all_read(&self) -> Option<Vec<AgentFeedItem>> {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let mut changed = false;
        for item in guard.iter_mut() {
            if item.unread {
                item.unread = false;
                changed = true;
            }
        }
        changed.then(|| guard.iter().cloned().collect())
    }

    pub fn dismiss(&self, id: &str) -> Option<Vec<AgentFeedItem>> {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let prev = guard.len();
        guard.retain(|item| item.id != id);
        (guard.len() != prev).then(|| guard.iter().cloned().collect())
    }

    pub fn clear(&self) -> Option<Vec<AgentFeedItem>> {
        let mut guard = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_empty() {
            return None;
        }
        guard.clear();
        Some(Vec::new())
    }
}

pub(crate) fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis().min(u64::MAX as u128) as u64)
        .unwrap_or(0)
}

fn broadcast(app: &AppHandle, items: &[AgentFeedItem]) {
    let _ = app.emit_to(BAR, AGENT_FEED_EVENT, items);
}

/// 推入一条智能体动态记录并即时广播到灵动岛主窗口。
pub(crate) fn push_item(app: &AppHandle, item: AgentFeedItem) {
    let Some(feed) = app.try_state::<AgentNotificationFeed>() else {
        return;
    };
    let items = feed.push(item);
    broadcast(app, &items);
}

#[tauri::command]
pub(crate) fn get_agent_feed(state: State<'_, AgentNotificationFeed>) -> Vec<AgentFeedItem> {
    state.snapshot()
}

#[tauri::command]
pub(crate) fn mark_agent_feed_read(
    app: AppHandle,
    state: State<'_, AgentNotificationFeed>,
    id: String,
) -> Vec<AgentFeedItem> {
    if let Some(next) = state.mark_read(&id) {
        broadcast(&app, &next);
        return next;
    }
    state.snapshot()
}

#[tauri::command]
pub(crate) fn mark_all_agent_feed_read(
    app: AppHandle,
    state: State<'_, AgentNotificationFeed>,
) -> Vec<AgentFeedItem> {
    if let Some(next) = state.mark_all_read() {
        broadcast(&app, &next);
        return next;
    }
    state.snapshot()
}

#[tauri::command]
pub(crate) fn dismiss_agent_feed_item(
    app: AppHandle,
    state: State<'_, AgentNotificationFeed>,
    id: String,
) -> Vec<AgentFeedItem> {
    if let Some(next) = state.dismiss(&id) {
        broadcast(&app, &next);
        return next;
    }
    state.snapshot()
}

#[tauri::command]
pub(crate) fn clear_agent_feed(
    app: AppHandle,
    state: State<'_, AgentNotificationFeed>,
) -> Vec<AgentFeedItem> {
    if let Some(next) = state.clear() {
        broadcast(&app, &next);
        return next;
    }
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_item(id: &str, unread: bool) -> AgentFeedItem {
        AgentFeedItem {
            id: id.into(),
            source: Source::Orca,
            kind: "completion".into(),
            phase: "done".into(),
            project_name: "Demo".into(),
            workspace_name: "main".into(),
            title: id.into(),
            summary: id.into(),
            details: String::new(),
            timestamp_ms: 100,
            unread,
            worktree_selector: None,
            pid: None,
            app_hint: Some("Orca".into()),
        }
    }

    #[test]
    fn feed_dedups_prepends_caps_and_supports_read_dismiss_clear() {
        let feed = AgentNotificationFeed::default();
        for i in 0..(MAX_AGENT_FEED_ITEMS + 5) {
            feed.push(mk_item(&format!("item-{i}"), true));
        }
        let snap = feed.snapshot();
        assert_eq!(snap.len(), MAX_AGENT_FEED_ITEMS);
        assert_eq!(snap[0].id, format!("item-{}", MAX_AGENT_FEED_ITEMS + 4));

        // 同 ID 去重置顶。
        let updated = feed.push(mk_item("item-10", false));
        assert_eq!(updated.len(), MAX_AGENT_FEED_ITEMS);
        assert_eq!(updated[0].id, "item-10");
        assert!(!updated[0].unread);

        let target_id = updated[1].id.clone();
        assert!(feed.mark_read(&target_id).is_some());
        assert!(feed.mark_read(&target_id).is_none());
        assert!(feed.mark_all_read().is_some());
        assert!(feed.mark_all_read().is_none());

        assert!(feed.dismiss("item-10").is_some());
        assert!(feed.dismiss("not-found").is_none());

        assert_eq!(feed.clear(), Some(Vec::new()));
        assert!(feed.clear().is_none());
        assert!(feed.snapshot().is_empty());
    }
}
