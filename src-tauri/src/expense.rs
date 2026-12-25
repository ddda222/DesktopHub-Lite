//! 个人消费账单模块：纯只读同步 QQ 邮箱招行消费明细、幂等去重持久化与复用大模型自动分类。
//!
//! 约束：
//! - 数据仅落盘至用户数据目录 `expenses.json`（通过 `Store::write` 原子写入并生成 `.bak`）；
//! - 严禁改动 `mail-accounts.json` 的验证码游标 `cursor`；
//! - 严禁向前端或日志泄露授权码 / API Key；
//! - 人工修改分类自动标记 `categoryLocked = true`，后续 AI 分类绝不覆盖。

mod classifier;
mod imap_sync;
mod parser;

use crate::{
    mail,
    storage::Store,
    translation::{self, TranslationSettings},
    AppState,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, State};

pub const EXPENSES_FILE: &str = "expenses.json";
pub const EXPENSES_EVENT: &str = "expenses-changed";
pub const SCHEMA_VERSION: u32 = 1;

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExpenseRecord {
    pub id: String,
    pub date: String,
    pub time: String,
    pub currency: String,
    pub amount_cents: i64,
    pub cny_cents: i64,
    #[serde(default)]
    pub cny_estimated: bool,
    #[serde(default)]
    pub is_refund: bool,
    #[serde(default)]
    pub card_last4: String,
    #[serde(default)]
    pub tx_type: String,
    pub merchant: String,
    #[serde(default)]
    pub raw_summary: String,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub category_locked: bool,
    #[serde(default)]
    pub category_source: Option<String>,
    #[serde(default = "default_source")]
    pub source: String,
    #[serde(default)]
    pub source_folder: Option<String>,
    #[serde(default)]
    pub source_uid: Option<u32>,
    #[serde(default)]
    pub created_at_ms: i64,
}

fn default_source() -> String {
    "cmb-mail".into()
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ExpenseSyncMeta {
    pub last_sync_ms: i64,
    pub scanned_folders: Vec<String>,
    pub matched_email_count: usize,
    pub last_added_count: usize,
    pub total_record_count: usize,
    pub uncategorized_count: usize,
    pub window_note: String,
    pub last_error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ExpenseStoreDoc {
    pub schema_version: u32,
    pub records: Vec<ExpenseRecord>,
    pub scanned_email_keys: Vec<String>,
    pub deleted_ids: Vec<String>,
    pub meta: ExpenseSyncMeta,
}

impl Default for ExpenseStoreDoc {
    fn default() -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            records: Vec::new(),
            scanned_email_keys: Vec::new(),
            deleted_ids: Vec::new(),
            meta: ExpenseSyncMeta::default(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpenseSnapshot {
    pub records: Vec<ExpenseRecord>,
    pub meta: ExpenseSyncMeta,
    pub categories: Vec<String>,
    pub llm_configured: bool,
    pub llm_model: String,
    pub mail_account_masked: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpenseFolderSummary {
    pub folder: String,
    pub total_messages: usize,
    pub matched_cmb_daily: usize,
    pub fetched_new_emails: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpenseSyncResult {
    pub snapshot: ExpenseSnapshot,
    pub added_records: usize,
    pub matched_emails: usize,
    pub fetched_new_emails: usize,
    pub folders: Vec<ExpenseFolderSummary>,
    pub classified_count: usize,
    pub classify_error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpenseClassifyResult {
    pub snapshot: ExpenseSnapshot,
    pub classified_count: usize,
    pub failed_count: usize,
    pub skipped_locked_count: usize,
    pub error: Option<String>,
}

pub struct ExpenseState {
    doc: Mutex<ExpenseStoreDoc>,
    sync_gate: tokio::sync::Mutex<()>,
    classify_gate: tokio::sync::Mutex<()>,
}

impl ExpenseState {
    pub fn load(store: &Store) -> Self {
        let mut doc: ExpenseStoreDoc = store.read(EXPENSES_FILE).unwrap_or_default();
        if doc.schema_version == 0 {
            doc.schema_version = SCHEMA_VERSION;
        }
        sort_and_recount(&mut doc);
        Self {
            doc: Mutex::new(doc),
            sync_gate: tokio::sync::Mutex::new(()),
            classify_gate: tokio::sync::Mutex::new(()),
        }
    }
}

fn sort_and_recount(doc: &mut ExpenseStoreDoc) {
    doc.records.sort_by(|a, b| {
        b.date
            .cmp(&a.date)
            .then_with(|| b.time.cmp(&a.time))
            .then_with(|| b.id.cmp(&a.id))
    });
    doc.meta.total_record_count = doc.records.len();
    doc.meta.uncategorized_count = doc
        .records
        .iter()
        .filter(|r| r.category.as_deref().is_none_or(|c| c.trim().is_empty()))
        .count();
}

/// 幂等合并同步来的新消费记录：
/// - 已在 `deleted_ids` 中的记录跳过防复活；
/// - 已存在的同 `id` 记录保留人工或 AI 已写入的分类与锁定标记；
/// - 返回本次真实新增条数。
pub(crate) fn merge_synced_records(
    doc: &mut ExpenseStoreDoc,
    incoming: Vec<ExpenseRecord>,
) -> usize {
    let deleted: HashSet<String> = doc.deleted_ids.iter().cloned().collect();
    let mut existing: HashMap<String, usize> = doc
        .records
        .iter()
        .enumerate()
        .map(|(i, r)| (r.id.clone(), i))
        .collect();
    let mut added = 0usize;
    for rec in incoming {
        if deleted.contains(&rec.id) {
            continue;
        }
        if existing.contains_key(&rec.id) {
            continue;
        }
        let idx = doc.records.len();
        existing.insert(rec.id.clone(), idx);
        doc.records.push(rec);
        added += 1;
    }
    sort_and_recount(doc);
    added
}

fn apply_classification_map(
    doc: &mut ExpenseStoreDoc,
    assignments: &HashMap<String, &'static str>,
) -> usize {
    let mut updated = 0usize;
    for rec in &mut doc.records {
        if rec.category_locked {
            continue;
        }
        if let Some(&cat) = assignments.get(&rec.id) {
            rec.category = Some(cat.to_string());
            rec.category_source = Some("ai".into());
            updated += 1;
        }
    }
    sort_and_recount(doc);
    updated
}

fn build_snapshot(
    doc: &ExpenseStoreDoc,
    llm_settings: &TranslationSettings,
    mail_account_masked: Option<String>,
) -> ExpenseSnapshot {
    ExpenseSnapshot {
        records: doc.records.clone(),
        meta: doc.meta.clone(),
        categories: classifier::EXPENSE_CATEGORIES
            .iter()
            .map(|&s| s.to_string())
            .collect(),
        llm_configured: translation::is_llm_ready(llm_settings),
        llm_model: llm_settings.model.clone(),
        mail_account_masked,
    }
}

fn emit_changed(app: &AppHandle, snapshot: &ExpenseSnapshot) {
    crate::windows::emit_to_visible(
        app,
        &[crate::windows::BAR],
        EXPENSES_EVENT,
        snapshot,
    );
}

fn current_llm_settings(app: &AppHandle) -> TranslationSettings {
    app.state::<AppState>()
        .translation
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

fn format_amount_for_llm(rec: &ExpenseRecord) -> String {
    let sign = if rec.amount_cents < 0 { "-" } else { "" };
    let abs = rec.amount_cents.abs();
    format!("{sign}{}.{:02} {}", abs / 100, abs % 100, rec.currency)
}

fn collect_classify_targets(
    doc: &ExpenseStoreDoc,
    reclassify_unlocked: bool,
) -> (Vec<classifier::ClassifyItemInput>, usize) {
    let skipped_locked = doc.records.iter().filter(|r| r.category_locked).count();
    let targets = doc
        .records
        .iter()
        .filter(|r| {
            if r.category_locked {
                return false;
            }
            reclassify_unlocked
                || r.category.as_deref().is_none_or(|c| c.trim().is_empty())
        })
        .map(|r| classifier::ClassifyItemInput {
            id: r.id.clone(),
            date: r.date.clone(),
            merchant: r.merchant.clone(),
            amount: format_amount_for_llm(r),
            summary: r.raw_summary.clone(),
        })
        .collect();
    (targets, skipped_locked)
}

fn sync_into_doc_with_creds(
    doc: &mut ExpenseStoreDoc,
    creds: &[(String, String)],
    force_rescan: bool,
    now_ms: i64,
) -> Result<(usize, usize, usize, Vec<ExpenseFolderSummary>), String> {
    let already_scanned: HashSet<String> = doc.scanned_email_keys.iter().cloned().collect();
    let mut total_added = 0usize;
    let mut total_matched = 0usize;
    let mut total_fetched = 0usize;
    let mut folders_out = Vec::new();
    let mut scanned_folder_names = Vec::new();
    let mut scanned_key_set = already_scanned.clone();
    let mut last_note = String::new();

    for (address, secret) in creds {
        let output =
            imap_sync::sync_qq_cmb_emails(address, secret, &already_scanned, force_rescan, now_ms)?;
        total_added += merge_synced_records(doc, output.records);
        total_matched += output.matched_email_count;
        total_fetched += output.newly_fetched_email_count;
        for key in output.scanned_keys {
            if scanned_key_set.insert(key.clone()) {
                doc.scanned_email_keys.push(key);
            }
        }
        for name in output.scanned_folders {
            if !scanned_folder_names.contains(&name) {
                scanned_folder_names.push(name);
            }
        }
        for fs in output.folder_stats {
            folders_out.push(ExpenseFolderSummary {
                folder: fs.display_name,
                total_messages: fs.total_messages,
                matched_cmb_daily: fs.matched_cmb_daily,
                fetched_new_emails: fs.fetched_new_emails,
            });
        }
        if !output.window_note.is_empty() {
            last_note = output.window_note;
        }
    }

    doc.meta.last_sync_ms = now_ms;
    doc.meta.scanned_folders = scanned_folder_names;
    doc.meta.matched_email_count = total_matched;
    doc.meta.last_added_count = total_added;
    doc.meta.window_note = last_note;
    doc.meta.last_error = None;
    sort_and_recount(doc);

    Ok((total_added, total_matched, total_fetched, folders_out))
}

async fn classify_batch_with_retry(
    settings: &TranslationSettings,
    batch: &[classifier::ClassifyItemInput],
) -> Result<HashMap<String, &'static str>, String> {
    let messages = classifier::build_classify_messages(batch);
    let mut last_err = String::new();
    for _attempt in 0..2 {
        match translation::complete_messages(settings, messages.clone(), "消费分类结果").await {
            Ok(text) => match classifier::parse_llm_classification_json(&text) {
                Ok(map) => return Ok(map),
                Err(err) => last_err = err,
            },
            Err(err) => last_err = err,
        }
    }
    Err(last_err)
}

async fn run_classify_on_state(
    app: &AppHandle,
    reclassify_unlocked: bool,
) -> (usize, usize, usize, Option<String>, ExpenseSnapshot) {
    let llm_settings = current_llm_settings(app);
    let mail_masked = mail::qq_masked_account(&app.state::<mail::Mail>());
    let expense_state = app.state::<ExpenseState>();
    let (targets, skipped_locked) = {
        let doc = expense_state.doc.lock().unwrap_or_else(|e| e.into_inner());
        collect_classify_targets(&doc, reclassify_unlocked)
    };
    if targets.is_empty() {
        let doc = expense_state.doc.lock().unwrap_or_else(|e| e.into_inner());
        let snap = build_snapshot(&doc, &llm_settings, mail_masked);
        return (0, 0, skipped_locked, None, snap);
    }
    if !translation::is_llm_ready(&llm_settings) {
        let doc = expense_state.doc.lock().unwrap_or_else(|e| e.into_inner());
        let snap = build_snapshot(&doc, &llm_settings, mail_masked);
        return (
            0,
            targets.len(),
            skipped_locked,
            Some("请先在设置中配置大模型接口".into()),
            snap,
        );
    }

    let mut classified_count = 0usize;
    let mut failed_count = 0usize;
    let mut last_error: Option<String> = None;

    for chunk in targets.chunks(classifier::CLASSIFY_BATCH_SIZE) {
        match classify_batch_with_retry(&llm_settings, chunk).await {
            Ok(assignments) => {
                let mut missing = 0usize;
                for item in chunk {
                    if !assignments.contains_key(&item.id) {
                        missing += 1;
                    }
                }
                failed_count += missing;
                let snap = {
                    let mut doc = expense_state.doc.lock().unwrap_or_else(|e| e.into_inner());
                    classified_count += apply_classification_map(&mut doc, &assignments);
                    let _ = app.state::<AppState>().store.write(EXPENSES_FILE, &*doc);
                    build_snapshot(&doc, &llm_settings, mail_masked.clone())
                };
                emit_changed(app, &snap);
            }
            Err(err) => {
                failed_count += chunk.len();
                last_error = Some(err);
            }
        }
    }

    let doc = expense_state.doc.lock().unwrap_or_else(|e| e.into_inner());
    let snap = build_snapshot(&doc, &llm_settings, mail_masked);
    (classified_count, failed_count, skipped_locked, last_error, snap)
}

/// 离线辅助函数：直接对指定 `Store` 执行只读 QQ 邮箱招行同步并原子落盘 `expenses.json`。
#[allow(dead_code)]
pub(crate) fn sync_qq_mail_into_store(
    store: &Store,
    force_rescan: bool,
) -> Result<(usize, usize, usize, Vec<ExpenseFolderSummary>, ExpenseStoreDoc), String> {
    let creds = mail::load_qq_credentials_from_store(store)?;
    let mut doc: ExpenseStoreDoc = store.read(EXPENSES_FILE).unwrap_or_default();
    if doc.schema_version == 0 {
        doc.schema_version = SCHEMA_VERSION;
    }
    let now_ms = now_epoch_ms();
    let (added, matched, fetched, folders) =
        sync_into_doc_with_creds(&mut doc, &creds, force_rescan, now_ms)?;
    store.write(EXPENSES_FILE, &doc)?;
    Ok((added, matched, fetched, folders, doc))
}

/// 离线辅助函数：直接对指定 `Store` 调用已配置大模型批量分类未分类消费记录并增量落盘。
#[allow(dead_code)]
pub(crate) async fn classify_store_with_llm(store: &Store) -> Result<(usize, usize), String> {
    let llm_settings: TranslationSettings = store.read(translation::SETTINGS_FILE).unwrap_or_default();
    if !translation::is_llm_ready(&llm_settings) {
        return Err("未配置可用大模型接口".into());
    }
    let mut doc: ExpenseStoreDoc = store.read(EXPENSES_FILE).unwrap_or_default();
    let (targets, _) = collect_classify_targets(&doc, false);
    let mut classified = 0usize;
    let mut failed = 0usize;
    let mut last_err = None;
    for chunk in targets.chunks(classifier::CLASSIFY_BATCH_SIZE) {
        match classify_batch_with_retry(&llm_settings, chunk).await {
            Ok(assignments) => {
                for item in chunk {
                    if !assignments.contains_key(&item.id) {
                        failed += 1;
                    }
                }
                classified += apply_classification_map(&mut doc, &assignments);
                store.write(EXPENSES_FILE, &doc)?;
            }
            Err(err) => {
                failed += chunk.len();
                last_err = Some(err);
            }
        }
    }
    if classified == 0 {
        if let Some(err) = last_err {
            return Err(err);
        }
    }
    Ok((classified, failed))
}

#[tauri::command]
pub fn expense_get_snapshot(
    state: State<'_, AppState>,
    expense: State<'_, ExpenseState>,
    mail_state: State<'_, mail::Mail>,
) -> ExpenseSnapshot {
    let llm = state
        .translation
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let masked = mail::qq_masked_account(&mail_state);
    let doc = expense.doc.lock().unwrap_or_else(|e| e.into_inner());
    build_snapshot(&doc, &llm, masked)
}

#[tauri::command]
pub async fn expense_sync_mail(
    app: AppHandle,
    auto_classify: Option<bool>,
    force_rescan: Option<bool>,
) -> Result<ExpenseSyncResult, String> {
    let expense_state = app.state::<ExpenseState>();
    let _guard = expense_state.sync_gate.lock().await;
    let creds = mail::qq_credentials(&app.state::<mail::Mail>())?;
    let mut working_doc = {
        let doc = expense_state.doc.lock().unwrap_or_else(|e| e.into_inner());
        doc.clone()
    };
    let force = force_rescan.unwrap_or(false);
    let now_ms = now_epoch_ms();
    let sync_res = tauri::async_runtime::spawn_blocking(move || {
        let res = sync_into_doc_with_creds(&mut working_doc, &creds, force, now_ms);
        (working_doc, res)
    })
    .await
    .map_err(|_| "邮件账单同步任务中断".to_string())?;

    let (synced_doc, outcome) = sync_res;
    let (added, matched, fetched, folders) = match outcome {
        Ok(val) => val,
        Err(err) => {
            let mut doc = expense_state.doc.lock().unwrap_or_else(|e| e.into_inner());
            doc.meta.last_error = Some(err.clone());
            let _ = app.state::<AppState>().store.write(EXPENSES_FILE, &*doc);
            let snap = build_snapshot(
                &doc,
                &current_llm_settings(&app),
                mail::qq_masked_account(&app.state::<mail::Mail>()),
            );
            emit_changed(&app, &snap);
            return Err(err);
        }
    };

    let mut snap = {
        let mut doc = expense_state.doc.lock().unwrap_or_else(|e| e.into_inner());
        // 同步期间可能发生过人工分类修改或新增删除，这里做幂等合并而非整表覆写。
        let deleted_set: HashSet<String> = doc.deleted_ids.iter().cloned().collect();
        let existing_ids: HashSet<String> = doc.records.iter().map(|r| r.id.clone()).collect();
        let incoming: Vec<ExpenseRecord> = synced_doc
            .records
            .into_iter()
            .filter(|r| !deleted_set.contains(&r.id) && !existing_ids.contains(&r.id))
            .collect();
        let real_added = merge_synced_records(&mut doc, incoming);
        let mut seen_keys: HashSet<String> = doc.scanned_email_keys.iter().cloned().collect();
        for k in synced_doc.scanned_email_keys {
            if seen_keys.insert(k.clone()) {
                doc.scanned_email_keys.push(k);
            }
        }
        doc.meta.last_sync_ms = synced_doc.meta.last_sync_ms;
        doc.meta.scanned_folders = synced_doc.meta.scanned_folders;
        doc.meta.matched_email_count = synced_doc.meta.matched_email_count;
        doc.meta.last_added_count = real_added.max(added);
        doc.meta.window_note = synced_doc.meta.window_note;
        doc.meta.last_error = None;
        sort_and_recount(&mut doc);
        app.state::<AppState>().store.write(EXPENSES_FILE, &*doc)?;
        build_snapshot(
            &doc,
            &current_llm_settings(&app),
            mail::qq_masked_account(&app.state::<mail::Mail>()),
        )
    };
    emit_changed(&app, &snap);

    let mut classified_count = 0usize;
    let mut classify_error = None;
    if auto_classify.unwrap_or(false) && added > 0 {
        let _cls_guard = expense_state.classify_gate.lock().await;
        let (ok_cnt, _, _, err, after_snap) = run_classify_on_state(&app, false).await;
        classified_count = ok_cnt;
        classify_error = err;
        snap = after_snap;
    }

    Ok(ExpenseSyncResult {
        snapshot: snap,
        added_records: added,
        matched_emails: matched,
        fetched_new_emails: fetched,
        folders,
        classified_count,
        classify_error,
    })
}

#[tauri::command]
pub async fn expense_classify_ai(
    app: AppHandle,
    reclassify_unlocked: Option<bool>,
) -> Result<ExpenseClassifyResult, String> {
    let expense_state = app.state::<ExpenseState>();
    let _guard = expense_state.classify_gate.lock().await;
    let (classified_count, failed_count, skipped_locked_count, error, snapshot) =
        run_classify_on_state(&app, reclassify_unlocked.unwrap_or(false)).await;
    Ok(ExpenseClassifyResult {
        snapshot,
        classified_count,
        failed_count,
        skipped_locked_count,
        error,
    })
}

#[tauri::command]
pub fn expense_update_category(
    app: AppHandle,
    state: State<'_, AppState>,
    expense: State<'_, ExpenseState>,
    mail_state: State<'_, mail::Mail>,
    id: String,
    category: Option<String>,
) -> Result<ExpenseSnapshot, String> {
    let normalized = match category.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(
            classifier::normalize_category(raw)
                .ok_or_else(|| "请选择有效的消费分类".to_string())?
                .to_string(),
        ),
        None => None,
    };

    let snap = {
        let mut doc = expense.doc.lock().unwrap_or_else(|e| e.into_inner());
        let rec = doc
            .records
            .iter_mut()
            .find(|r| r.id == id.trim())
            .ok_or_else(|| "未找到对应的消费记录".to_string())?;
        match normalized {
            Some(cat) => {
                rec.category = Some(cat);
                rec.category_locked = true;
                rec.category_source = Some("manual".into());
            }
            None => {
                rec.category = None;
                rec.category_locked = false;
                rec.category_source = None;
            }
        }
        sort_and_recount(&mut doc);
        state.store.write(EXPENSES_FILE, &*doc)?;
        let llm = state
            .translation
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        build_snapshot(&doc, &llm, mail::qq_masked_account(&mail_state))
    };
    emit_changed(&app, &snap);
    Ok(snap)
}

#[tauri::command]
pub fn expense_delete_record(
    app: AppHandle,
    state: State<'_, AppState>,
    expense: State<'_, ExpenseState>,
    mail_state: State<'_, mail::Mail>,
    id: String,
) -> Result<ExpenseSnapshot, String> {
    let target = id.trim().to_string();
    let snap = {
        let mut doc = expense.doc.lock().unwrap_or_else(|e| e.into_inner());
        let before = doc.records.len();
        doc.records.retain(|r| r.id != target);
        if doc.records.len() != before {
            if !doc.deleted_ids.contains(&target) {
                doc.deleted_ids.push(target);
            }
            sort_and_recount(&mut doc);
            state.store.write(EXPENSES_FILE, &*doc)?;
        }
        let llm = state
            .translation
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        build_snapshot(&doc, &llm, mail::qq_masked_account(&mail_state))
    };
    emit_changed(&app, &snap);
    Ok(snap)
}

#[tauri::command]
pub fn expense_add_manual(
    app: AppHandle,
    state: State<'_, AppState>,
    expense: State<'_, ExpenseState>,
    mail_state: State<'_, mail::Mail>,
    date: String,
    time: Option<String>,
    merchant: String,
    amount_yuan: f64,
    category: Option<String>,
) -> Result<ExpenseSnapshot, String> {
    let date_clean = date.trim().to_string();
    if date_clean.len() != 10
        || date_clean.as_bytes()[4] != b'-'
        || date_clean.as_bytes()[7] != b'-'
    {
        return Err("请输入有效日期（YYYY-MM-DD）".into());
    }
    let merchant_clean = merchant.trim().to_string();
    if merchant_clean.is_empty() {
        return Err("请输入商户或消费说明".into());
    }
    if !amount_yuan.is_finite() || amount_yuan.abs() < 0.01 || amount_yuan.abs() > 10_000_000.0 {
        return Err("请输入有效金额".into());
    }
    let amount_cents = (amount_yuan * 100.0).round() as i64;
    let time_clean = time
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("12:00:00")
        .to_string();
    let (norm_cat, locked, source) = match category.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => (
            Some(
                classifier::normalize_category(raw)
                    .ok_or_else(|| "请选择有效的消费分类".to_string())?
                    .to_string(),
            ),
            true,
            Some("manual".into()),
        ),
        None => (None, false, None),
    };

    let rec = ExpenseRecord {
        id: format!("exp-m-{}", uuid::Uuid::new_v4().simple()),
        date: date_clean,
        time: time_clean,
        currency: "CNY".into(),
        amount_cents,
        cny_cents: amount_cents,
        cny_estimated: false,
        is_refund: amount_cents < 0,
        card_last4: String::new(),
        tx_type: if amount_cents < 0 { "退货".into() } else { "消费".into() },
        merchant: merchant_clean.clone(),
        raw_summary: merchant_clean,
        category: norm_cat,
        category_locked: locked,
        category_source: source,
        source: "manual".into(),
        source_folder: None,
        source_uid: None,
        created_at_ms: now_epoch_ms(),
    };

    let snap = {
        let mut doc = expense.doc.lock().unwrap_or_else(|e| e.into_inner());
        doc.records.push(rec);
        sort_and_recount(&mut doc);
        state.store.write(EXPENSES_FILE, &*doc)?;
        let llm = state
            .translation
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        build_snapshot(&doc, &llm, mail::qq_masked_account(&mail_state))
    };
    emit_changed(&app, &snap);
    Ok(snap)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synthetic_record(id: &str, date: &str, merchant: &str, cents: i64) -> ExpenseRecord {
        ExpenseRecord {
            id: id.into(),
            date: date.into(),
            time: "12:00:00".into(),
            currency: "CNY".into(),
            amount_cents: cents,
            cny_cents: cents,
            cny_estimated: false,
            is_refund: cents < 0,
            card_last4: "0001".into(),
            tx_type: if cents < 0 { "退货".into() } else { "消费".into() },
            merchant: merchant.into(),
            raw_summary: format!("消费 {merchant}"),
            category: None,
            category_locked: false,
            category_source: None,
            source: "cmb-mail".into(),
            source_folder: Some("INBOX".into()),
            source_uid: Some(1),
            created_at_ms: 1,
        }
    }

    #[test]
    fn merge_dedups_preserves_manual_lock_and_blocks_deleted_resurrection() {
        let mut doc = ExpenseStoreDoc::default();
        let added1 = merge_synced_records(
            &mut doc,
            vec![
                synthetic_record("exp-a", "2026-12-20", "示例店A", 2000),
                synthetic_record("exp-b", "2026-12-21", "示例店B", 3000),
            ],
        );
        assert_eq!(added1, 2);
        assert_eq!(doc.meta.uncategorized_count, 2);

        // 人工锁定 exp-a
        doc.records.iter_mut().find(|r| r.id == "exp-a").unwrap().category = Some("餐饮美食".into());
        doc.records.iter_mut().find(|r| r.id == "exp-a").unwrap().category_locked = true;
        // 删除 exp-b
        doc.records.retain(|r| r.id != "exp-b");
        doc.deleted_ids.push("exp-b".into());

        // 再次同步相同数据（含已被删除的 exp-b）
        let added2 = merge_synced_records(
            &mut doc,
            vec![
                synthetic_record("exp-a", "2026-12-20", "示例店A", 2000),
                synthetic_record("exp-b", "2026-12-21", "示例店B", 3000),
            ],
        );
        assert_eq!(added2, 0);
        assert_eq!(doc.records.len(), 1);
        assert_eq!(doc.records[0].category.as_deref(), Some("餐饮美食"));
        assert!(doc.records[0].category_locked);

        // AI 批量分类结果不得覆盖人工锁定记录
        let mut ai_map = HashMap::new();
        ai_map.insert("exp-a".to_string(), "其他");
        let updated = apply_classification_map(&mut doc, &ai_map);
        assert_eq!(updated, 0);
        assert_eq!(doc.records[0].category.as_deref(), Some("餐饮美食"));
    }

    #[test]
    fn expense_store_atomic_write_and_bak_roundtrip() {
        let dir = std::env::var("HUB_LITE_TEST_ROOT")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| std::env::temp_dir().join("deskhub-expense-test"))
            .join(format!("exp-{}", uuid::Uuid::new_v4().simple()));
        let store = Store::new(dir.clone()).unwrap();
        let mut doc = ExpenseStoreDoc::default();
        merge_synced_records(&mut doc, vec![synthetic_record("exp-1", "2026-12-22", "示例店", 1500)]);
        store.write(EXPENSES_FILE, &doc).unwrap();
        merge_synced_records(&mut doc, vec![synthetic_record("exp-2", "2026-12-23", "示例店2", 2500)]);
        store.write(EXPENSES_FILE, &doc).unwrap();
        assert!(dir.join("expenses.json.bak").exists());
        let loaded: ExpenseStoreDoc = store.read(EXPENSES_FILE).unwrap();
        assert_eq!(loaded.records.len(), 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// 一次性本地引导同步测试（仅当显式设置 HUB_LITE_EXPENSE_BOOTSTRAP_DIR 且带 --ignored 时运行）。
    /// 不打印任何邮件正文、商户明细、卡尾号或密钥。
    #[test]
    #[ignore]
    fn bootstrap_real_expenses_to_env_dir() {
        let Ok(target_dir) = std::env::var("HUB_LITE_EXPENSE_BOOTSTRAP_DIR") else {
            return;
        };
        let store = Store::new(std::path::PathBuf::from(target_dir)).expect("open data store");
        let (added, matched, fetched, folders, _doc) =
            sync_qq_mail_into_store(&store, false).expect("sync qq mail");
        println!(
            "SYNC_DONE added={added} matched_emails={matched} fetched_emails={fetched} folders={}",
            folders.len()
        );
        for f in folders {
            println!(
                "FOLDER name={} total={} matched={} fetched={}",
                f.folder, f.total_messages, f.matched_cmb_daily, f.fetched_new_emails
            );
        }
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("tokio rt");
        match rt.block_on(classify_store_with_llm(&store)) {
            Ok((ok_cnt, fail_cnt)) => println!("CLASSIFY_DONE ok={ok_cnt} fail={fail_cnt}"),
            Err(err) => println!("CLASSIFY_SKIPPED reason={err}"),
        }
        let final_doc: ExpenseStoreDoc = store.read(EXPENSES_FILE).expect("read expenses");
        let mut by_cat: std::collections::BTreeMap<String, usize> = std::collections::BTreeMap::new();
        for r in &final_doc.records {
            let k = r.category.clone().unwrap_or_else(|| "未分类".into());
            *by_cat.entry(k).or_insert(0) += 1;
        }
        println!(
            "FINAL_TOTAL records={} uncategorized={} min_date={} max_date={}",
            final_doc.records.len(),
            final_doc.meta.uncategorized_count,
            final_doc.records.iter().map(|r| r.date.as_str()).min().unwrap_or(""),
            final_doc.records.iter().map(|r| r.date.as_str()).max().unwrap_or("")
        );
        for (cat, cnt) in by_cat {
            println!("CAT {cat}={cnt}");
        }
    }
}
