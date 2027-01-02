//! 灵动草稿纸 / 周期汇报便利贴后端持久化、跨窗实时同步与独立钉屏窗（`sticky-note-*`）：
//! - 数据落盘于 `<data_dir>/sticky-notes.json`，任何窗口变更后通过 `sticky-notes-changed` 事件全窗实时同步；
//! - 首次默认内置「会议汇报」类别（每周一 20:00 小会、周二 20:00 大会、每周二 22:00 归档截止），支持自由新建/重命名/删除类别；
//! - 支持弹出多个无边框主题化独立钉屏窗，显示前同步会议/录屏隐身亲和度，防止共享屏幕首帧泄露。
use crate::AppState;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const STICKY_NOTES_FILE: &str = "sticky-notes.json";
pub const STICKY_NOTES_SCHEMA_VERSION: u32 = 1;
pub const STICKY_NOTES_CHANGED_EVENT: &str = "sticky-notes-changed";
pub const STICKY_NOTE_LABEL_PREFIX: &str = "sticky-note-";

static NEXT_STICKY_WINDOW_ID: AtomicU64 = AtomicU64::new(1);

/// 判断指定窗口 label 是否属于便利贴独立窗家族。
pub fn is_sticky_note_label(label: &str) -> bool {
    label.starts_with(STICKY_NOTE_LABEL_PREFIX)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn next_uid(prefix: &str) -> String {
    let raw = uuid::Uuid::new_v4().simple().to_string();
    format!("{prefix}-{}", &raw[..10])
}

/// 单条编号要点（1. 2. 3. ...）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StickyNoteItem {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub done: bool,
    #[serde(default)]
    pub note: String,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 周期内的会议或里程碑提醒节点（如周一 20:00 小会、周二 20:00 大会）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CycleMilestone {
    pub id: String,
    /// 星期几：1 = 周一 ... 7 = 周日
    pub weekday: u8,
    /// 24 小时制时间，如 "20:00"
    pub time: String,
    /// 节点名称，如 "小会" / "大会"
    pub label: String,
}

/// 类别周期规则配置。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CycleConfig {
    /// 周期模式："weekly" | "daily" | "biweekly" | "none"
    pub mode: String,
    /// 归档截止星期（1 = 周一 ... 7 = 周日）
    pub archive_weekday: u8,
    /// 归档截止时间（HH:MM）
    pub archive_time: String,
    /// 会议 / 节点列表
    #[serde(default)]
    pub milestones: Vec<CycleMilestone>,
}

impl Default for CycleConfig {
    fn default() -> Self {
        Self {
            mode: "none".into(),
            archive_weekday: 2,
            archive_time: "22:00".into(),
            milestones: Vec::new(),
        }
    }
}

/// 归档后的历史周期记录。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StickyArchiveRecord {
    pub id: String,
    pub title: String,
    pub range_label: String,
    pub archived_at: i64,
    #[serde(default)]
    pub items: Vec<StickyNoteItem>,
}

/// 单个便利贴类别（内置「会议汇报」或用户自定义类别）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StickyCategory {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub cycle: CycleConfig,
    pub period_started_at: i64,
    #[serde(default)]
    pub items: Vec<StickyNoteItem>,
    #[serde(default)]
    pub archives: Vec<StickyArchiveRecord>,
}

/// 便利贴全量存储结构（持久化到 `sticky-notes.json`）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StickyNotesStore {
    pub schema_version: u32,
    pub active_category_id: String,
    pub categories: Vec<StickyCategory>,
}

impl StickyNotesStore {
    /// 首次启动默认预置「会议汇报」类别（每周一 20:00 小会、周二 20:00 大会、每周二 22:00 归档截止）。
    pub fn seed_at(now: i64) -> Self {
        let meeting = StickyCategory {
            id: "meeting-report".into(),
            name: "会议汇报".into(),
            cycle: CycleConfig {
                mode: "weekly".into(),
                archive_weekday: 2,
                archive_time: "22:00".into(),
                milestones: vec![
                    CycleMilestone {
                        id: "ms-small".into(),
                        weekday: 1,
                        time: "20:00".into(),
                        label: "小会".into(),
                    },
                    CycleMilestone {
                        id: "ms-big".into(),
                        weekday: 2,
                        time: "20:00".into(),
                        label: "大会".into(),
                    },
                ],
            },
            period_started_at: now,
            items: Vec::new(),
            archives: Vec::new(),
        };
        Self {
            schema_version: STICKY_NOTES_SCHEMA_VERSION,
            active_category_id: meeting.id.clone(),
            categories: vec![meeting],
        }
    }

    /// 归一化与不变式兜底：保证至少存在 1 个类别、周期字段合法且 `active_category_id` 指向有效类别。
    pub fn ensure_invariants(&mut self) {
        self.schema_version = STICKY_NOTES_SCHEMA_VERSION;
        if self.categories.is_empty() {
            *self = Self::seed_at(now_ms());
            return;
        }
        for cat in &mut self.categories {
            let trimmed = cat.name.trim();
            if trimmed.is_empty() {
                cat.name = "未命名便签".into();
            } else if trimmed.chars().count() > 30 {
                cat.name = trimmed.chars().take(30).collect();
            } else if trimmed != cat.name {
                cat.name = trimmed.to_string();
            }
            if !matches!(
                cat.cycle.mode.as_str(),
                "weekly" | "daily" | "biweekly" | "none"
            ) {
                cat.cycle.mode = "none".into();
            }
            cat.cycle.archive_weekday = cat.cycle.archive_weekday.clamp(1, 7);
            if !is_valid_hhmm(&cat.cycle.archive_time) {
                cat.cycle.archive_time = "22:00".into();
            }
            for ms in &mut cat.cycle.milestones {
                ms.weekday = ms.weekday.clamp(1, 7);
                if !is_valid_hhmm(&ms.time) {
                    ms.time = "20:00".into();
                }
            }
            if cat.period_started_at <= 0 {
                cat.period_started_at = now_ms();
            }
        }
        if !self
            .categories
            .iter()
            .any(|c| c.id == self.active_category_id)
        {
            self.active_category_id = self.categories[0].id.clone();
        }
    }

    /// 按类别粒度增量合并客户端变更到当前权威状态：
    /// - 仅覆写本次实际编辑/新建的类别正文与周期配置（保留服务端最新 `archives`，绝不抹掉其他窗口刚写入的类别或归档）；
    /// - 仅移除客户端显式删除的类别；
    /// - 仅在客户端主动切换默认类别时更新 `active_category_id`。
    pub fn merge_patch_from(
        &mut self,
        incoming: &StickyNotesStore,
        dirty_category_ids: &[String],
        deleted_category_ids: &[String],
        update_active_category: bool,
    ) {
        let deleted: std::collections::HashSet<&str> = deleted_category_ids
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        if !deleted.is_empty() {
            self.categories.retain(|c| !deleted.contains(c.id.as_str()));
        }

        for dirty_id in dirty_category_ids {
            let id = dirty_id.trim();
            if id.is_empty() || deleted.contains(id) {
                continue;
            }
            let Some(incoming_cat) = incoming.categories.iter().find(|c| c.id == id) else {
                continue;
            };
            if let Some(existing) = self.categories.iter_mut().find(|c| c.id == id) {
                // 仅同步正文、名称与周期字段，保留服务端历史归档避免覆盖并发归档记录
                existing.name = incoming_cat.name.clone();
                existing.cycle = incoming_cat.cycle.clone();
                existing.period_started_at = incoming_cat.period_started_at;
                existing.items = incoming_cat.items.clone();
            } else {
                self.categories.push(incoming_cat.clone());
            }
        }

        if update_active_category
            && self
                .categories
                .iter()
                .any(|c| c.id == incoming.active_category_id)
        {
            self.active_category_id = incoming.active_category_id.clone();
        }
        self.ensure_invariants();
    }

    /// 归档指定类别的当前期全部非空条目到历史记录，并开启下一周期（可选顺延未完成项）。
    pub fn archive_category_at(
        &mut self,
        category_id: &str,
        title: Option<String>,
        range_label: Option<String>,
        keep_unfinished: bool,
        now: i64,
    ) -> Result<StickyArchiveRecord, String> {
        let cat = self
            .categories
            .iter_mut()
            .find(|c| c.id == category_id)
            .ok_or_else(|| "找不到指定的便签类别".to_string())?;

        let non_empty: Vec<StickyNoteItem> = cat
            .items
            .iter()
            .filter(|item| !item.text.trim().is_empty())
            .cloned()
            .collect();
        if non_empty.is_empty() {
            return Err("当前期暂无可归档的记录内容".into());
        }

        let clean_range = range_label
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "本期记录".into());
        let clean_title = title
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("{} · {}", cat.name, clean_range));

        let record = StickyArchiveRecord {
            id: next_uid("arc"),
            title: clean_title,
            range_label: clean_range,
            archived_at: now,
            items: non_empty,
        };
        cat.archives.insert(0, record.clone());
        if cat.archives.len() > 200 {
            cat.archives.truncate(200);
        }

        if keep_unfinished {
            cat.items = cat
                .items
                .iter()
                .filter(|item| !item.done && !item.text.trim().is_empty())
                .cloned()
                .collect();
        } else {
            cat.items.clear();
        }
        cat.period_started_at = now;
        Ok(record)
    }

    /// 删除指定类别中的某条历史归档。
    pub fn delete_archive(&mut self, category_id: &str, archive_id: &str) -> Result<(), String> {
        let cat = self
            .categories
            .iter_mut()
            .find(|c| c.id == category_id)
            .ok_or_else(|| "找不到指定的便签类别".to_string())?;
        let before = cat.archives.len();
        cat.archives.retain(|a| a.id != archive_id);
        if cat.archives.len() == before {
            return Err("指定的历史归档已不存在".into());
        }
        Ok(())
    }
}

impl Default for StickyNotesStore {
    fn default() -> Self {
        Self::seed_at(now_ms())
    }
}

fn is_valid_hhmm(raw: &str) -> bool {
    let Some((h, m)) = raw.trim().split_once(':') else {
        return false;
    };
    if h.len() != 2 || m.len() != 2 {
        return false;
    }
    matches!((h.parse::<u8>(), m.parse::<u8>()), (Ok(hh), Ok(mm)) if hh <= 23 && mm <= 59)
}

/// 独立便利贴窗口初始化目标（指定类别，及可选历史归档 ID）。
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StickyWindowTarget {
    pub category_id: String,
    pub archive_id: Option<String>,
}

#[derive(Default)]
pub struct StickyWindowTargets(Mutex<HashMap<String, StickyWindowTarget>>);

impl StickyWindowTargets {
    pub fn insert(&self, label: String, target: StickyWindowTarget) {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(label, target);
    }

    pub fn get(&self, label: &str) -> Option<StickyWindowTarget> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(label)
            .cloned()
    }

    pub fn find_existing_label(&self, target: &StickyWindowTarget) -> Option<String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|(_, v)| *v == target)
            .map(|(k, _)| k.clone())
    }

    pub fn remove(&self, label: &str) {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(label);
    }
}

fn encode_query_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub(crate) fn sticky_window_url(category_id: &str, archive_id: Option<&str>) -> String {
    let mut url = format!(
        "index.html?sn_cat={}",
        encode_query_component(category_id.trim())
    );
    if let Some(arc) = archive_id.map(str::trim).filter(|s| !s.is_empty()) {
        url.push_str("&sn_arch=");
        url.push_str(&encode_query_component(arc));
    }
    url
}

fn broadcast_sticky(app: &AppHandle, snapshot: &StickyNotesStore) {
    crate::windows::emit_to_matching(
        app,
        |label, _| label == crate::windows::BAR || is_sticky_note_label(label),
        STICKY_NOTES_CHANGED_EVENT,
        snapshot,
    );
}

/// 窗口销毁钩子：释放独立便利贴窗口目标映射。
pub fn forget_window(app: &AppHandle, label: &str) {
    if !is_sticky_note_label(label) {
        return;
    }
    if let Some(targets) = app.try_state::<StickyWindowTargets>() {
        targets.remove(label);
    }
}

/// 读取当前便利贴全量数据。
#[tauri::command]
pub fn get_sticky_notes(state: State<'_, AppState>) -> StickyNotesStore {
    state
        .sticky_notes
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

/// 保存便利贴变更并广播至灵动岛与全部已打开的独立便利贴窗。
/// 支持传入 `dirty_category_ids` / `deleted_category_ids` / `update_active_category` 执行按类别粒度安全合并，
/// 防止多窗并发编辑时互相抹掉其他类别或历史归档。
#[tauri::command(async)]
pub fn save_sticky_notes(
    app: AppHandle,
    state: State<'_, AppState>,
    mut notes: StickyNotesStore,
    dirty_category_ids: Option<Vec<String>>,
    deleted_category_ids: Option<Vec<String>>,
    update_active_category: Option<bool>,
) -> Result<StickyNotesStore, String> {
    let has_patch = dirty_category_ids.is_some()
        || deleted_category_ids.is_some()
        || update_active_category.is_some();
    let saved = {
        let mut guard = state.sticky_notes.lock().unwrap_or_else(|e| e.into_inner());
        let next = if has_patch {
            let mut merged = guard.clone();
            merged.merge_patch_from(
                &notes,
                dirty_category_ids.as_deref().unwrap_or(&[]),
                deleted_category_ids.as_deref().unwrap_or(&[]),
                update_active_category.unwrap_or(false),
            );
            merged
        } else {
            notes.ensure_invariants();
            notes
        };
        state.store.write(STICKY_NOTES_FILE, &next)?;
        *guard = next.clone();
        next
    };
    broadcast_sticky(&app, &saved);
    Ok(saved)
}

/// 归档指定类别的当前周期要点为历史记录，并开启下一周期。
#[tauri::command(async)]
pub fn archive_sticky_category(
    app: AppHandle,
    state: State<'_, AppState>,
    category_id: String,
    title: Option<String>,
    range_label: Option<String>,
    keep_unfinished: Option<bool>,
) -> Result<StickyNotesStore, String> {
    let saved = {
        let mut guard = state.sticky_notes.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = guard.clone();
        next.archive_category_at(
            category_id.trim(),
            title,
            range_label,
            keep_unfinished.unwrap_or(false),
            now_ms(),
        )?;
        state.store.write(STICKY_NOTES_FILE, &next)?;
        *guard = next.clone();
        next
    };
    broadcast_sticky(&app, &saved);
    Ok(saved)
}

/// 删除某条历史归档记录。
#[tauri::command(async)]
pub fn delete_sticky_archive(
    app: AppHandle,
    state: State<'_, AppState>,
    category_id: String,
    archive_id: String,
) -> Result<StickyNotesStore, String> {
    let saved = {
        let mut guard = state.sticky_notes.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = guard.clone();
        next.delete_archive(category_id.trim(), archive_id.trim())?;
        state.store.write(STICKY_NOTES_FILE, &next)?;
        *guard = next.clone();
        next
    };
    broadcast_sticky(&app, &saved);
    Ok(saved)
}

/// 打开一枚独立的无边框钉屏便利贴窗口（支持多开，默认置顶且支持单窗会议隐身）。
#[tauri::command]
pub async fn open_sticky_note_window(
    app: AppHandle,
    category_id: String,
    archive_id: Option<String>,
) -> Result<String, String> {
    let clean_cat = category_id.trim().to_string();
    if clean_cat.is_empty() {
        return Err("未指定要钉屏的便签类别".into());
    }
    let clean_arc = archive_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let target = StickyWindowTarget {
        category_id: clean_cat.clone(),
        archive_id: clean_arc.clone(),
    };

    // 若完全相同的（类别 + 归档）便利贴窗已打开，直接拉起到前台复用；不同类别或不同归档可同时多开。
    if let Some(existing_label) = app.state::<StickyWindowTargets>().find_existing_label(&target) {
        if let Some(existing) = app.get_webview_window(&existing_label) {
            let _ = existing.unminimize();
            let _ = existing.show();
            let _ = existing.set_focus();
            return Ok(existing_label);
        } else {
            app.state::<StickyWindowTargets>().remove(&existing_label);
        }
    }

    let seq = NEXT_STICKY_WINDOW_ID.fetch_add(1, Ordering::Relaxed);
    let label = format!("{STICKY_NOTE_LABEL_PREFIX}{seq}");
    let entry_url = sticky_window_url(&clean_cat, clean_arc.as_deref());
    app.state::<StickyWindowTargets>()
        .insert(label.clone(), target);

    if let Err(error) = crate::windows::ensure_not_main_thread_for_webview_build(&label) {
        forget_window(&app, &label);
        return Err(error);
    }
    let window = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(entry_url.into()))
        .title("便利贴 · DesktopHub Lite")
        .additional_browser_args(crate::windows::WEBVIEW2_BROWSER_ARGS)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .shadow(false)
        .resizable(true)
        .inner_size(400.0, 520.0)
        .min_inner_size(320.0, 340.0)
        .center()
        .focused(true)
        .visible(false)
        .build()
        .map_err(|error| {
            forget_window(&app, &label);
            format!("无法创建独立便利贴窗口：{error}")
        })?;
    crate::windows::apply_low_memory_target(&window);
    let _ = window.set_background_color(Some(tauri::window::Color(0, 0, 0, 0)));
    #[cfg(windows)]
    {
        crate::windows::disable_transparent_window_dwm_frame(&window);
        crate::windows::install_transparent_popup_guard(&window, false);
    }

    // 同步会议/录屏隐身状态后再显示，避免共享屏幕时泄露首帧。
    if let Err(error) = crate::capture_privacy::sync_new_window(&app, &window) {
        crate::log_warn!("便利贴窗口同步屏幕共享隐藏失败，已中止显示：{error}");
        forget_window(&app, &label);
        let _ = window.hide();
        let _ = window.destroy();
        return Err(format!("无法同步屏幕共享隐藏状态，已取消打开便利贴：{error}"));
    }

    window.show().map_err(|error| {
        forget_window(&app, &label);
        let _ = window.destroy();
        format!("无法显示独立便利贴窗口：{error}")
    })?;
    let _ = window.set_focus();
    Ok(label)
}

/// 查询当前独立便利贴窗口绑定的目标类别与可选历史归档 ID。
#[tauri::command]
pub fn get_sticky_note_window_target(
    window: WebviewWindow,
    targets: State<'_, StickyWindowTargets>,
) -> Option<StickyWindowTarget> {
    targets.get(window.label())
}

/// 独立便利贴窗口内切换类别或退出历史归档视图时，同步更新该窗口的目标映射，
/// 避免后续从主面板钉屏时误把已切到其他类别的窗口当作旧类别复用。
#[tauri::command]
pub fn update_sticky_note_window_target(
    window: WebviewWindow,
    targets: State<'_, StickyWindowTargets>,
    category_id: String,
    archive_id: Option<String>,
) -> Result<(), String> {
    if !is_sticky_note_label(window.label()) {
        return Ok(());
    }
    let clean_cat = category_id.trim().to_string();
    if clean_cat.is_empty() {
        return Err("类别编号不能为空".into());
    }
    let clean_arc = archive_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    targets.insert(
        window.label().to_string(),
        StickyWindowTarget {
            category_id: clean_cat,
            archive_id: clean_arc,
        },
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_item(id: &str, text: &str, done: bool) -> StickyNoteItem {
        StickyNoteItem {
            id: id.into(),
            text: text.into(),
            done,
            note: String::new(),
            created_at: 1000,
            updated_at: 1000,
        }
    }

    #[test]
    fn seed_creates_meeting_report_with_monday_tuesday_schedule() {
        let store = StickyNotesStore::seed_at(1_700_000_000_000);
        assert_eq!(store.active_category_id, "meeting-report");
        assert_eq!(store.categories.len(), 1);
        let cat = &store.categories[0];
        assert_eq!(cat.name, "会议汇报");
        assert_eq!(cat.cycle.mode, "weekly");
        assert_eq!(cat.cycle.archive_weekday, 2);
        assert_eq!(cat.cycle.archive_time, "22:00");
        assert_eq!(cat.cycle.milestones.len(), 2);
        assert_eq!(cat.cycle.milestones[0].weekday, 1);
        assert_eq!(cat.cycle.milestones[0].label, "小会");
        assert_eq!(cat.cycle.milestones[1].weekday, 2);
        assert_eq!(cat.cycle.milestones[1].label, "大会");
    }

    #[test]
    fn archive_packs_non_empty_items_and_optionally_carries_unfinished() {
        let mut store = StickyNotesStore::seed_at(1000);
        store.categories[0].items = vec![
            sample_item("1", "完成端口哨兵开发", true),
            sample_item("2", "   ", false),
            sample_item("3", "补充实机回归核验", false),
        ];

        // 勾选保留未完成项：归档包含 2 条非空记录，当前期仅顺延未完成的第 3 条
        let arc = store
            .archive_category_at(
                "meeting-report",
                Some("第 49 周汇报".into()),
                Some("12/01–12/08".into()),
                true,
                5000,
            )
            .unwrap();
        assert_eq!(arc.title, "第 49 周汇报");
        assert_eq!(arc.items.len(), 2);
        assert_eq!(store.categories[0].archives.len(), 1);
        assert_eq!(store.categories[0].items.len(), 1);
        assert_eq!(store.categories[0].items[0].text, "补充实机回归核验");
        assert_eq!(store.categories[0].period_started_at, 5000);

        // 不勾选保留未完成项：当前期清空
        store
            .archive_category_at("meeting-report", None, Some("12/08–12/15".into()), false, 9000)
            .unwrap();
        assert_eq!(store.categories[0].archives.len(), 2);
        assert!(store.categories[0].items.is_empty());

        // 空期不允许重复空归档
        assert!(store
            .archive_category_at("meeting-report", None, None, false, 10000)
            .is_err());

        // 删除历史归档
        let first_id = store.categories[0].archives[0].id.clone();
        store.delete_archive("meeting-report", &first_id).unwrap();
        assert_eq!(store.categories[0].archives.len(), 1);
    }

    #[test]
    fn sticky_label_and_url_encoding_work() {
        assert!(is_sticky_note_label("sticky-note-1"));
        assert!(!is_sticky_note_label("quick-look-1"));
        assert_eq!(
            sticky_window_url("meeting-report", None),
            "index.html?sn_cat=meeting-report"
        );
        assert_eq!(
            sticky_window_url("cat 1", Some("arc#2")),
            "index.html?sn_cat=cat%201&sn_arch=arc%232"
        );
    }

    #[test]
    fn merge_patch_preserves_other_categories_and_concurrent_archives() {
        let mut server = StickyNotesStore::seed_at(1000);
        server.categories.push(StickyCategory {
            id: "cat-b".into(),
            name: "研发排期".into(),
            cycle: CycleConfig::default(),
            period_started_at: 1000,
            items: vec![sample_item("b1", "B窗旧内容", false)],
            archives: Vec::new(),
        });

        // 模拟 A 窗在旧快照上编辑 meeting-report
        let mut window_a = server.clone();
        window_a.categories[0].items.push(sample_item("a1", "A窗新条目", false));

        // 期间 B 窗修改了 cat-b，并且给 meeting-report 归档了一条历史记录
        server.categories[1].items[0].text = "B窗最新修改".into();
        server.categories[0].archives.push(StickyArchiveRecord {
            id: "arc-from-b".into(),
            title: "B窗并发归档".into(),
            range_label: "本周".into(),
            archived_at: 2000,
            items: vec![sample_item("old", "已归档项", true)],
        });

        // A 窗按脏类别 ["meeting-report"] 合并写回：
        // 1. A 窗的新条目成功合并
        // 2. B 窗对 cat-b 的修改完好保留
        // 3. B 窗并发写入的 archives 完好保留，不被 A 窗旧空数组覆写
        server.merge_patch_from(&window_a, &["meeting-report".into()], &[], false);
        assert_eq!(server.categories[0].items.len(), 1);
        assert_eq!(server.categories[0].items[0].text, "A窗新条目");
        assert_eq!(server.categories[0].archives.len(), 1);
        assert_eq!(server.categories[0].archives[0].id, "arc-from-b");
        assert_eq!(server.categories[1].items[0].text, "B窗最新修改");

        // 模拟新建与删除类别的增量合并
        let mut window_c = server.clone();
        window_c.categories.push(StickyCategory {
            id: "cat-c".into(),
            name: "个人待办".into(),
            cycle: CycleConfig::default(),
            period_started_at: 3000,
            items: vec![sample_item("c1", "买咖啡", false)],
            archives: Vec::new(),
        });
        window_c.active_category_id = "cat-c".into();
        server.merge_patch_from(&window_c, &["cat-c".into()], &["cat-b".into()], true);
        assert!(server.categories.iter().all(|c| c.id != "cat-b"));
        assert!(server.categories.iter().any(|c| c.id == "cat-c"));
        assert_eq!(server.active_category_id, "cat-c");
    }

    #[test]
    fn window_targets_rebinds_label_on_category_switch() {
        let targets = StickyWindowTargets::default();
        let old_target = StickyWindowTarget {
            category_id: "meeting-report".into(),
            archive_id: None,
        };
        let new_target = StickyWindowTarget {
            category_id: "cat-b".into(),
            archive_id: None,
        };
        targets.insert("sticky-note-1".into(), old_target.clone());
        assert_eq!(
            targets.find_existing_label(&old_target).as_deref(),
            Some("sticky-note-1")
        );

        targets.insert("sticky-note-1".into(), new_target.clone());
        assert!(targets.find_existing_label(&old_target).is_none());
        assert_eq!(
            targets.find_existing_label(&new_target).as_deref(),
            Some("sticky-note-1")
        );
    }
}
