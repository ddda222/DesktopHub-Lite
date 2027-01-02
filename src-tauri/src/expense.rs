//! 个人消费账单模块：纯只读同步 QQ 邮箱招行消费明细、幂等去重持久化与复用大模型自动分类。
//!
//! 约束：
//! - 数据仅落盘至用户数据目录 `expenses.json`（通过 `Store::write` 原子写入并生成 `.bak`）；
//! - 严禁改动 `mail-accounts.json` 的验证码游标 `cursor`；
//! - 严禁向前端或日志泄露授权码 / API Key；
//! - 人工修改分类自动标记 `categoryLocked = true`，后续 AI 分类绝不覆盖。

mod classifier;
mod csv_export;
mod imap_sync;
mod parser;
mod statement;
mod subscriptions;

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
    pub channel: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub settled_cny_cents: Option<i64>,
    #[serde(default)]
    pub fx_calibrated: bool,
    #[serde(default)]
    pub created_at_ms: i64,
}

impl ExpenseRecord {
    /// 判断是否为手动补记记录（同步邮件时严禁覆盖或删除，删除命令亦据此保护邮件原账）。
    pub(crate) fn is_manual(&self) -> bool {
        self.source == "manual"
    }

    /// 返回参与统计汇总的有效人民币金额（分）：优先使用已校准的实际入账人民币金额。
    pub(crate) fn effective_cny_cents(&self) -> i64 {
        self.settled_cny_cents.unwrap_or(self.cny_cents)
    }
}

fn default_source() -> String {
    "cmb_mail".into()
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
    #[serde(default)]
    pub monthly_budget_cents: Option<i64>,
    #[serde(default)]
    pub subscriptions: subscriptions::ExpenseSubscriptionsDoc,
}

impl Default for ExpenseStoreDoc {
    fn default() -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            records: Vec::new(),
            scanned_email_keys: Vec::new(),
            deleted_ids: Vec::new(),
            meta: ExpenseSyncMeta::default(),
            monthly_budget_cents: None,
            subscriptions: subscriptions::ExpenseSubscriptionsDoc::default(),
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
    pub monthly_budget_cents: Option<i64>,
    pub subscriptions: subscriptions::ExpenseSubscriptionsDoc,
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
    pub calibrated_fx_count: usize,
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
    subscription_gate: tokio::sync::Mutex<()>,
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
            subscription_gate: tokio::sync::Mutex::new(()),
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
        // 手动补记记录严禁由邮件同步流入覆盖
        if rec.is_manual() {
            continue;
        }
        if deleted.contains(&rec.id) {
            continue;
        }
        if let Some(&idx) = existing.get(&rec.id) {
            // 双重保护：已有记录（含手动记录与已锁定分类）绝不覆写
            if doc.records[idx].is_manual() {
                continue;
            }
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
        monthly_budget_cents: doc.monthly_budget_cents,
        subscriptions: doc.subscriptions.clone(),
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
) -> Result<(usize, usize, usize, Vec<ExpenseFolderSummary>, Vec<statement::StatementFxItem>), String> {
    let already_scanned: HashSet<String> = doc.scanned_email_keys.iter().cloned().collect();
    let mut total_added = 0usize;
    let mut total_matched = 0usize;
    let mut total_fetched = 0usize;
    let mut folders_out = Vec::new();
    let mut scanned_folder_names = Vec::new();
    let mut scanned_key_set = already_scanned.clone();
    let mut all_fx_settlements = Vec::new();
    let mut last_note = String::new();

    for (address, secret) in creds {
        let output =
            imap_sync::sync_qq_cmb_emails(address, secret, &already_scanned, force_rescan, now_ms)?;
        total_added += merge_synced_records(doc, output.records);
        all_fx_settlements.extend(output.fx_settlements);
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

    Ok((total_added, total_matched, total_fetched, folders_out, all_fx_settlements))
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
    let (added, matched, fetched, folders, fx_settlements) =
        sync_into_doc_with_creds(&mut doc, &creds, force_rescan, now_ms)?;
    let _ = statement::apply_statement_fx_calibrations(&mut doc, &fx_settlements);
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
    let (added, matched, fetched, folders, fx_settlements) = match outcome {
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

    let (mut snap, calibrated_fx_count) = {
        let mut doc = expense_state.doc.lock().unwrap_or_else(|e| e.into_inner());
        // 同步期间可能发生过人工分类修改或新增删除，这里做幂等合并而非整表覆写。
        let deleted_set: HashSet<String> = doc.deleted_ids.iter().cloned().collect();
        let existing_ids: HashSet<String> = doc.records.iter().map(|r| r.id.clone()).collect();
        let incoming: Vec<ExpenseRecord> = synced_doc
            .records
            .into_iter()
            .filter(|r| !r.is_manual() && !deleted_set.contains(&r.id) && !existing_ids.contains(&r.id))
            .collect();
        let real_added = merge_synced_records(&mut doc, incoming);
        // 必须在合并后的主 doc 上执行月结账单外币实际入账校准，防止已有记录校准结果丢失。
        let calibrated = statement::apply_statement_fx_calibrations(&mut doc, &fx_settlements);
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
        (
            build_snapshot(
                &doc,
                &current_llm_settings(&app),
                mail::qq_masked_account(&app.state::<mail::Mail>()),
            ),
            calibrated,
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
        calibrated_fx_count,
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

#[tauri::command(async)]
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

#[tauri::command(async)]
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

/// 手动补记或编辑时的输入载荷。
struct ManualExpenseInput {
    date: String,
    time: String,
    merchant: String,
    currency: String,
    amount_cents: i64,
    channel: Option<String>,
    category: Option<String>,
    note: Option<String>,
}

const MAX_BUDGET_CENTS: i64 = 1_000_000_000;
const MAX_AMOUNT_CENTS: i64 = 1_000_000_000;

fn normalize_manual_time(raw: Option<String>) -> Result<String, String> {
    let Some(text) = raw.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok("12:00:00".into());
    };
    let normalized = if text.len() == 5 {
        format!("{text}:00")
    } else {
        text.to_string()
    };
    let bytes = normalized.as_bytes();
    if bytes.len() != 8 || bytes[2] != b':' || bytes[5] != b':' {
        return Err("请输入有效时间（HH:MM 或 HH:MM:SS）".into());
    }
    let hh: u32 = normalized[0..2].parse().map_err(|_| "时间格式无效")?;
    let mm: u32 = normalized[3..5].parse().map_err(|_| "时间格式无效")?;
    let ss: u32 = normalized[6..8].parse().map_err(|_| "时间格式无效")?;
    if hh > 23 || mm > 59 || ss > 59 {
        return Err("时间超出有效范围".into());
    }
    Ok(normalized)
}

#[allow(clippy::too_many_arguments)]
fn validate_manual_fields(
    date: String,
    time: Option<String>,
    merchant: String,
    amount_yuan: Option<f64>,
    amount_cents: Option<i64>,
    currency: Option<String>,
    channel: Option<String>,
    category: Option<String>,
    note: Option<String>,
) -> Result<ManualExpenseInput, String> {
    let date_clean = date.trim().to_string();
    if parser::parse_ymd_to_epoch_days(&date_clean).is_none() {
        return Err("请输入有效的公历日期（YYYY-MM-DD）".into());
    }
    let time_clean = normalize_manual_time(time)?;
    let merchant_clean = merchant.trim().to_string();
    if merchant_clean.is_empty() {
        return Err("请输入商户或消费项目".into());
    }
    if merchant_clean.chars().count() > 120 {
        return Err("商户或项目名称过长（最多 120 字）".into());
    }
    let cents = match (amount_cents, amount_yuan) {
        (Some(c), _) => c,
        (None, Some(y)) => {
            if !y.is_finite() || y.abs() < 0.01 || y.abs() > 10_000_000.0 {
                return Err("请输入有效金额".into());
            }
            (y * 100.0).round() as i64
        }
        (None, None) => return Err("请输入消费金额".into()),
    };
    if cents == 0 || cents.abs() > MAX_AMOUNT_CENTS {
        return Err("金额须非零且不超过 10,000,000.00".into());
    }
    let cur_clean = currency
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("CNY")
        .to_ascii_uppercase();
    if cur_clean.len() != 3 || !cur_clean.bytes().all(|b| b.is_ascii_uppercase()) {
        return Err("币种须为 3 位大写字母代码（如 CNY / USD）".into());
    }
    let channel_clean = channel
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(24).collect::<String>());
    let note_clean = note
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            if s.chars().count() > 200 {
                s.chars().take(200).collect::<String>()
            } else {
                s.to_string()
            }
        });
    let norm_cat = match category.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(
            classifier::normalize_category(raw)
                .ok_or_else(|| "请选择有效的消费分类".to_string())?
                .to_string(),
        ),
        None => None,
    };
    Ok(ManualExpenseInput {
        date: date_clean,
        time: time_clean,
        merchant: merchant_clean,
        currency: cur_clean,
        amount_cents: cents,
        channel: channel_clean,
        category: norm_cat,
        note: note_clean,
    })
}

fn add_manual_in_doc(
    doc: &mut ExpenseStoreDoc,
    input: ManualExpenseInput,
    now_ms: i64,
) -> ExpenseRecord {
    let (cny_cents, cny_estimated) = parser::to_cny_cents(input.amount_cents, &input.currency);
    let locked = input.category.is_some();
    let cat_source = if locked { Some("manual".into()) } else { None };
    let rec = ExpenseRecord {
        id: format!("exp-m-{}", uuid::Uuid::new_v4().simple()),
        date: input.date,
        time: input.time,
        currency: input.currency,
        amount_cents: input.amount_cents,
        cny_cents,
        cny_estimated,
        is_refund: input.amount_cents < 0,
        card_last4: String::new(),
        tx_type: if input.amount_cents < 0 { "退货".into() } else { "消费".into() },
        merchant: input.merchant.clone(),
        raw_summary: input.merchant,
        category: input.category,
        category_locked: locked,
        category_source: cat_source,
        source: "manual".into(),
        source_folder: None,
        source_uid: None,
        channel: input.channel.or_else(|| Some("其他".into())),
        note: input.note,
        settled_cny_cents: None,
        fx_calibrated: false,
        created_at_ms: now_ms,
    };
    doc.records.push(rec.clone());
    sort_and_recount(doc);
    rec
}

fn update_manual_in_doc(
    doc: &mut ExpenseStoreDoc,
    id: &str,
    input: ManualExpenseInput,
) -> Result<(), String> {
    let target = id.trim();
    let rec = doc
        .records
        .iter_mut()
        .find(|r| r.id == target)
        .ok_or_else(|| "未找到对应的消费记录".to_string())?;
    if !rec.is_manual() {
        return Err("仅允许编辑手动补记记录".into());
    }
    let currency_changed = !rec.currency.eq_ignore_ascii_case(&input.currency);
    let amount_changed = rec.amount_cents != input.amount_cents;

    rec.date = input.date;
    rec.time = input.time;
    rec.merchant = input.merchant.clone();
    rec.raw_summary = input.merchant;
    rec.currency = input.currency;
    rec.amount_cents = input.amount_cents;
    rec.is_refund = input.amount_cents < 0;
    rec.tx_type = if input.amount_cents < 0 { "退货".into() } else { "消费".into() };
    rec.channel = input.channel.or_else(|| Some("其他".into()));
    rec.note = input.note;

    match input.category {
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

    if rec.currency == "CNY" || currency_changed || amount_changed {
        let (cny_cents, cny_estimated) = parser::to_cny_cents(rec.amount_cents, &rec.currency);
        rec.cny_cents = cny_cents;
        rec.cny_estimated = cny_estimated;
        rec.settled_cny_cents = None;
        rec.fx_calibrated = false;
    }

    sort_and_recount(doc);
    Ok(())
}

fn delete_manual_in_doc(doc: &mut ExpenseStoreDoc, id: &str) -> Result<(), String> {
    let target = id.trim();
    let idx = doc
        .records
        .iter()
        .position(|r| r.id == target)
        .ok_or_else(|| "未找到对应的消费记录".to_string())?;
    if !doc.records[idx].is_manual() {
        return Err("仅允许删除手动补记记录，邮件账单不可通过此操作删除".into());
    }
    doc.records.remove(idx);
    sort_and_recount(doc);
    Ok(())
}

fn set_monthly_budget_in_doc(doc: &mut ExpenseStoreDoc, cents: Option<i64>) -> Result<(), String> {
    if let Some(v) = cents {
        if v <= 0 || v > MAX_BUDGET_CENTS {
            return Err("月度预算须在 0.01 至 10,000,000.00 元之间".into());
        }
    }
    doc.monthly_budget_cents = cents;
    Ok(())
}

fn calibrate_fx_in_doc(
    doc: &mut ExpenseStoreDoc,
    id: &str,
    settled_cny_cents: Option<i64>,
) -> Result<(), String> {
    let target = id.trim();
    let rec = doc
        .records
        .iter_mut()
        .find(|r| r.id == target)
        .ok_or_else(|| "未找到对应的消费记录".to_string())?;
    if rec.currency.eq_ignore_ascii_case("CNY") {
        return Err("仅外币记录支持入账人民币校准".into());
    }
    match settled_cny_cents {
        Some(raw) => {
            if raw == 0 || raw.abs() > MAX_AMOUNT_CENTS {
                return Err("入账人民币金额须非零且不超过 10,000,000.00 元".into());
            }
            let final_cents = if rec.is_refund || rec.amount_cents < 0 {
                -raw.abs()
            } else {
                raw.abs()
            };
            rec.settled_cny_cents = Some(final_cents);
            rec.cny_cents = final_cents;
            rec.cny_estimated = false;
            rec.fx_calibrated = true;
        }
        None => {
            let (est, estimated) = parser::to_cny_cents(rec.amount_cents, &rec.currency);
            rec.settled_cny_cents = None;
            rec.cny_cents = est;
            rec.cny_estimated = estimated;
            rec.fx_calibrated = false;
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub fn expense_add_manual(
    app: AppHandle,
    state: State<'_, AppState>,
    expense: State<'_, ExpenseState>,
    mail_state: State<'_, mail::Mail>,
    date: String,
    time: Option<String>,
    merchant: String,
    amount_yuan: Option<f64>,
    amount_cents: Option<i64>,
    currency: Option<String>,
    channel: Option<String>,
    category: Option<String>,
    note: Option<String>,
) -> Result<ExpenseSnapshot, String> {
    let input = validate_manual_fields(
        date,
        time,
        merchant,
        amount_yuan,
        amount_cents,
        currency,
        channel,
        category,
        note,
    )?;

    let snap = {
        let mut doc = expense.doc.lock().unwrap_or_else(|e| e.into_inner());
        let _ = add_manual_in_doc(&mut doc, input, now_epoch_ms());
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

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub fn expense_update_manual(
    app: AppHandle,
    state: State<'_, AppState>,
    expense: State<'_, ExpenseState>,
    mail_state: State<'_, mail::Mail>,
    id: String,
    date: String,
    time: Option<String>,
    merchant: String,
    amount_yuan: Option<f64>,
    amount_cents: Option<i64>,
    currency: Option<String>,
    channel: Option<String>,
    category: Option<String>,
    note: Option<String>,
) -> Result<ExpenseSnapshot, String> {
    let input = validate_manual_fields(
        date,
        time,
        merchant,
        amount_yuan,
        amount_cents,
        currency,
        channel,
        category,
        note,
    )?;

    let snap = {
        let mut doc = expense.doc.lock().unwrap_or_else(|e| e.into_inner());
        update_manual_in_doc(&mut doc, &id, input)?;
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

#[tauri::command(async)]
pub fn expense_delete_manual(
    app: AppHandle,
    state: State<'_, AppState>,
    expense: State<'_, ExpenseState>,
    mail_state: State<'_, mail::Mail>,
    id: String,
) -> Result<ExpenseSnapshot, String> {
    let snap = {
        let mut doc = expense.doc.lock().unwrap_or_else(|e| e.into_inner());
        delete_manual_in_doc(&mut doc, &id)?;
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

#[tauri::command(async)]
pub fn expense_set_monthly_budget(
    app: AppHandle,
    state: State<'_, AppState>,
    expense: State<'_, ExpenseState>,
    mail_state: State<'_, mail::Mail>,
    cents: Option<i64>,
) -> Result<ExpenseSnapshot, String> {
    let snap = {
        let mut doc = expense.doc.lock().unwrap_or_else(|e| e.into_inner());
        set_monthly_budget_in_doc(&mut doc, cents)?;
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
pub async fn expense_scan_subscriptions(
    app: AppHandle,
) -> Result<subscriptions::ExpenseSubscriptionScanResult, String> {
    let expense_state = app.state::<ExpenseState>();
    let _guard = expense_state.subscription_gate.lock().await;
    let llm_settings = current_llm_settings(&app);
    let mail_masked = mail::qq_masked_account(&app.state::<mail::Mail>());

    let records_snapshot = {
        let doc = expense_state.doc.lock().unwrap_or_else(|e| e.into_inner());
        doc.records.clone()
    };

    let heuristic = subscriptions::detect_heuristic_subscriptions(&records_snapshot);
    let detected_count = heuristic.len();
    let (reviewed, used_ai, fallback_note) =
        subscriptions::review_subscriptions_with_llm(&llm_settings, heuristic).await;

    let (snap, active_count) = {
        let mut doc = expense_state.doc.lock().unwrap_or_else(|e| e.into_inner());
        let merged = subscriptions::merge_subscription_scan(&doc.subscriptions.items, reviewed);
        let active = merged.iter().filter(|s| s.status != "dismissed").count();
        doc.subscriptions = subscriptions::ExpenseSubscriptionsDoc {
            last_scanned_at_ms: now_epoch_ms(),
            items: merged,
        };
        app.state::<AppState>().store.write(EXPENSES_FILE, &*doc)?;
        (build_snapshot(&doc, &llm_settings, mail_masked), active)
    };
    emit_changed(&app, &snap);

    Ok(subscriptions::ExpenseSubscriptionScanResult {
        snapshot: snap,
        detected_count,
        active_count,
        used_ai,
        fallback_note,
    })
}

#[tauri::command(async)]
pub fn expense_set_subscription_status(
    app: AppHandle,
    state: State<'_, AppState>,
    expense: State<'_, ExpenseState>,
    mail_state: State<'_, mail::Mail>,
    id: String,
    status: String,
) -> Result<ExpenseSnapshot, String> {
    let norm_status = subscriptions::validate_status(&status)?;
    let target = id.trim();
    let snap = {
        let mut doc = expense.doc.lock().unwrap_or_else(|e| e.into_inner());
        let item = doc
            .subscriptions
            .items
            .iter_mut()
            .find(|s| s.id == target)
            .ok_or_else(|| "未找到对应的订阅记录".to_string())?;
        item.status = norm_status.to_string();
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
pub async fn expense_export_csv(
    app: AppHandle,
    scope: Option<String>,
    date_from: Option<String>,
    date_to: Option<String>,
    use_dialog: Option<bool>,
) -> Result<csv_export::ExpenseCsvExportResult, String> {
    let (csv_text, row_count, exports_dir, file_name) = {
        let state = app.state::<AppState>();
        let expense_state = app.state::<ExpenseState>();
        let doc = expense_state.doc.lock().unwrap_or_else(|e| e.into_inner());
        let filtered = csv_export::filter_records_for_csv(
            &doc.records,
            scope.as_deref(),
            date_from.as_deref(),
            date_to.as_deref(),
        );
        let csv = csv_export::build_expenses_csv(&filtered);
        let dir = state.store.root().join("exports");
        let name = csv_export::default_export_file_name(now_epoch_ms());
        (csv, filtered.len(), dir, name)
    };

    let skip_dialog = use_dialog == Some(false) || scope.as_deref() == Some("default");
    if skip_dialog {
        let target_path = exports_dir.join(&file_name);
        let bytes = csv_text.into_bytes();
        tauri::async_runtime::spawn_blocking(move || {
            std::fs::create_dir_all(&exports_dir)
                .map_err(|_| "无法创建导出目录".to_string())?;
            crate::storage::write_file_atomic(&target_path, &bytes)?;
            Ok::<String, String>(target_path.to_string_lossy().into_owned())
        })
        .await
        .map_err(|_| "导出任务中断".to_string())?
        .map(|saved| csv_export::ExpenseCsvExportResult {
            cancelled: false,
            path: Some(saved),
            row_count,
        })
    } else {
        use tauri_plugin_dialog::DialogExt;
        let _ = std::fs::create_dir_all(&exports_dir);
        let dialog = app
            .dialog()
            .file()
            .add_filter("CSV 账单", &["csv"])
            .set_directory(&exports_dir)
            .set_file_name(&file_name);
        let bytes = csv_text.into_bytes();
        tauri::async_runtime::spawn_blocking(move || {
            let Some(file) = dialog.blocking_save_file() else {
                return Ok(csv_export::ExpenseCsvExportResult {
                    cancelled: true,
                    path: None,
                    row_count: 0,
                });
            };
            let mut path = file.into_path().map_err(|_| "仅支持保存到本地路径")?;
            if path.extension().is_none() {
                path.set_extension("csv");
            }
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|_| "无法创建保存目录".to_string())?;
            }
            crate::storage::write_file_atomic(&path, &bytes)?;
            Ok(csv_export::ExpenseCsvExportResult {
                cancelled: false,
                path: Some(path.to_string_lossy().into_owned()),
                row_count,
            })
        })
        .await
        .map_err(|_| "导出任务中断".to_string())?
    }
}

#[tauri::command(async)]
pub fn expense_calibrate_fx(
    app: AppHandle,
    state: State<'_, AppState>,
    expense: State<'_, ExpenseState>,
    mail_state: State<'_, mail::Mail>,
    id: String,
    settled_cny_cents: Option<i64>,
) -> Result<ExpenseSnapshot, String> {
    let snap = {
        let mut doc = expense.doc.lock().unwrap_or_else(|e| e.into_inner());
        calibrate_fx_in_doc(&mut doc, &id, settled_cny_cents)?;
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
            channel: None,
            note: None,
            settled_cny_cents: None,
            fx_calibrated: false,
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

    #[test]
    fn legacy_expenses_json_deserializes_without_new_fields() {
        let legacy = r#"{
            "schemaVersion": 1,
            "records": [{
                "id": "exp-legacy-1",
                "date": "2026-10-01",
                "time": "09:30:00",
                "currency": "CNY",
                "amountCents": 1800,
                "cnyCents": 1800,
                "merchant": "旧版示例商户"
            }],
            "scannedEmailKeys": [],
            "deletedIds": [],
            "meta": {}
        }"#;
        let doc: ExpenseStoreDoc = serde_json::from_str(legacy).unwrap();
        assert_eq!(doc.monthly_budget_cents, None);
        assert!(doc.subscriptions.items.is_empty());
        assert_eq!(doc.records.len(), 1);
        let r = &doc.records[0];
        assert_eq!(r.source, "cmb_mail");
        assert!(!r.is_manual());
        assert_eq!(r.channel, None);
        assert_eq!(r.note, None);
        assert_eq!(r.settled_cny_cents, None);
        assert!(!r.fx_calibrated);
        assert_eq!(r.effective_cny_cents(), 1800);
    }

    #[test]
    fn budget_persistence_and_bounds_validation() {
        let mut doc = ExpenseStoreDoc::default();
        assert!(set_monthly_budget_in_doc(&mut doc, Some(0)).is_err());
        assert!(set_monthly_budget_in_doc(&mut doc, Some(-100)).is_err());
        assert!(set_monthly_budget_in_doc(&mut doc, Some(MAX_BUDGET_CENTS + 1)).is_err());
        set_monthly_budget_in_doc(&mut doc, Some(300_000)).unwrap();
        assert_eq!(doc.monthly_budget_cents, Some(300_000));

        let dir = std::env::var("HUB_LITE_TEST_ROOT")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| std::env::temp_dir().join("deskhub-expense-test"))
            .join(format!("budget-{}", uuid::Uuid::new_v4().simple()));
        let store = Store::new(dir.clone()).unwrap();
        store.write(EXPENSES_FILE, &doc).unwrap();
        let reloaded: ExpenseStoreDoc = store.read(EXPENSES_FILE).unwrap();
        assert_eq!(reloaded.monthly_budget_cents, Some(300_000));

        set_monthly_budget_in_doc(&mut doc, None).unwrap();
        assert_eq!(doc.monthly_budget_cents, None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn manual_crud_validation_and_mail_sync_protection() {
        let mut doc = ExpenseStoreDoc::default();
        merge_synced_records(
            &mut doc,
            vec![synthetic_record("exp-mail-1", "2026-12-10", "招行原账", 5000)],
        );

        // 非法日期、空商户、零金额均应拒绝
        assert!(validate_manual_fields(
            "2026-02-30".into(),
            None,
            "买菜".into(),
            Some(20.0),
            None,
            None,
            None,
            None,
            None
        )
        .is_err());
        assert!(validate_manual_fields(
            "2026-12-11".into(),
            None,
            "   ".into(),
            Some(20.0),
            None,
            None,
            None,
            None,
            None
        )
        .is_err());
        assert!(validate_manual_fields(
            "2026-12-11".into(),
            None,
            "买菜".into(),
            Some(0.0),
            None,
            None,
            None,
            None,
            None
        )
        .is_err());

        // 新增手动记录（微信）
        let input = validate_manual_fields(
            "2026-12-11".into(),
            Some("08:30".into()),
            "街角早餐".into(),
            Some(12.50),
            None,
            Some("CNY".into()),
            Some("微信".into()),
            Some("餐饮美食".into()),
            Some("豆浆油条".into()),
        )
        .unwrap();
        let added = add_manual_in_doc(&mut doc, input, 100);
        assert!(added.is_manual());
        assert_eq!(added.amount_cents, 1250);
        assert_eq!(added.channel.as_deref(), Some("微信"));

        // 模拟邮件同步（含同 ID 伪造手动记录），严禁覆盖或删除手动记录
        let mut spoof = added.clone();
        spoof.merchant = "被覆盖".into();
        merge_synced_records(
            &mut doc,
            vec![
                spoof,
                synthetic_record("exp-mail-2", "2026-12-12", "新邮件账单", 3000),
            ],
        );
        let manual_after_sync = doc.records.iter().find(|r| r.id == added.id).unwrap();
        assert_eq!(manual_after_sync.merchant, "街角早餐");

        // 编辑手动记录
        let upd = validate_manual_fields(
            "2026-12-11".into(),
            Some("09:00".into()),
            "街角早餐（加蛋）".into(),
            None,
            Some(1500),
            Some("CNY".into()),
            Some("支付宝".into()),
            Some("餐饮美食".into()),
            Some("加煎蛋".into()),
        )
        .unwrap();
        update_manual_in_doc(&mut doc, &added.id, upd).unwrap();
        let edited = doc.records.iter().find(|r| r.id == added.id).unwrap();
        assert_eq!(edited.merchant, "街角早餐（加蛋）");
        assert_eq!(edited.amount_cents, 1500);
        assert_eq!(edited.channel.as_deref(), Some("支付宝"));

        // 禁止通过 delete_manual 删除邮件原账
        assert!(delete_manual_in_doc(&mut doc, "exp-mail-1").is_err());
        assert!(doc.records.iter().any(|r| r.id == "exp-mail-1"));

        // 允许删除手动补记
        delete_manual_in_doc(&mut doc, &added.id).unwrap();
        assert!(!doc.records.iter().any(|r| r.id == added.id));
    }

    #[test]
    fn manual_fx_calibration_and_reset_to_estimate() {
        let mut doc = ExpenseStoreDoc::default();
        let mut fx = synthetic_record("exp-fx-1", "2026-12-15", "DEMO SAAS", 1000);
        fx.currency = "USD".into();
        fx.cny_cents = 7250;
        fx.cny_estimated = true;
        doc.records.push(fx);

        // 精确校准为 71.88 元
        calibrate_fx_in_doc(&mut doc, "exp-fx-1", Some(7188)).unwrap();
        let r = &doc.records[0];
        assert!(r.fx_calibrated);
        assert!(!r.cny_estimated);
        assert_eq!(r.settled_cny_cents, Some(7188));
        assert_eq!(r.effective_cny_cents(), 7188);

        // 清空校准恢复自动估算
        calibrate_fx_in_doc(&mut doc, "exp-fx-1", None).unwrap();
        let r2 = &doc.records[0];
        assert!(!r2.fx_calibrated);
        assert!(r2.cny_estimated);
        assert_eq!(r2.settled_cny_cents, None);
        assert_eq!(r2.effective_cny_cents(), 7250);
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
