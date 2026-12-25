//! 消费记录大模型自动分类器。
//!
//! - 复用 `translation.rs` 中主人已配置的大模型接口与凭据（绝不透传或打印 API Key）；
//! - 仅发送 `id / date / merchant / amount / summary` 精简字段，严禁发送卡尾号或邮箱地址；
//! - 支持纯 JSON 对象、Markdown 代码块、数组及键值映射的容错解析与自动重试。

use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;

pub(crate) const EXPENSE_CATEGORIES: [&str; 9] = [
    "餐饮美食",
    "交通出行",
    "日用购物",
    "数码软件",
    "生活缴费",
    "休闲娱乐",
    "医疗健康",
    "人情转账",
    "其他",
];

pub(crate) const CLASSIFY_BATCH_SIZE: usize = 35;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClassifyItemInput {
    pub id: String,
    pub date: String,
    pub merchant: String,
    pub amount: String,
    pub summary: String,
}

/// 将模型或人工输入的分类名归一化到固定 9 类目集合。
pub(crate) fn normalize_category(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(&exact) = EXPENSE_CATEGORIES.iter().find(|&&c| c == trimmed) {
        return Some(exact);
    }
    let lower = trimmed.to_ascii_lowercase();
    if trimmed.contains("餐饮")
        || trimmed.contains("美食")
        || trimmed.contains("外卖")
        || trimmed.contains("吃饭")
        || trimmed.contains("咖啡")
        || trimmed.contains("奶茶")
        || trimmed.contains("早餐")
        || trimmed.contains("午餐")
        || trimmed.contains("晚餐")
    {
        Some("餐饮美食")
    } else if trimmed.contains("交通")
        || trimmed.contains("出行")
        || trimmed.contains("打车")
        || trimmed.contains("地铁")
        || trimmed.contains("公交")
        || trimmed.contains("高铁")
        || trimmed.contains("机票")
        || trimmed.contains("加油")
        || trimmed.contains("停车")
    {
        Some("交通出行")
    } else if trimmed.contains("日用")
        || trimmed.contains("购物")
        || trimmed.contains("超市")
        || trimmed.contains("百货")
        || trimmed.contains("服饰")
        || trimmed.contains("便利店")
        || trimmed.contains("网购")
    {
        Some("日用购物")
    } else if trimmed.contains("数码")
        || trimmed.contains("软件")
        || trimmed.contains("订阅")
        || trimmed.contains("云服务")
        || trimmed.contains("会员")
        || lower.contains("ai")
        || lower.contains("saas")
    {
        Some("数码软件")
    } else if trimmed.contains("缴费")
        || trimmed.contains("水电")
        || trimmed.contains("燃气")
        || trimmed.contains("话费")
        || trimmed.contains("流量")
        || trimmed.contains("宽带")
        || trimmed.contains("房租")
        || trimmed.contains("物业")
    {
        Some("生活缴费")
    } else if trimmed.contains("娱乐")
        || trimmed.contains("休闲")
        || trimmed.contains("电影")
        || trimmed.contains("游戏")
        || trimmed.contains("旅游")
        || trimmed.contains("影音")
        || trimmed.contains("运动")
    {
        Some("休闲娱乐")
    } else if trimmed.contains("医疗")
        || trimmed.contains("健康")
        || trimmed.contains("药店")
        || trimmed.contains("医院")
        || trimmed.contains("体检")
        || trimmed.contains("挂号")
    {
        Some("医疗健康")
    } else if trimmed.contains("人情")
        || trimmed.contains("转账")
        || trimmed.contains("红包")
        || trimmed.contains("礼金")
        || trimmed.contains("送礼")
    {
        Some("人情转账")
    } else if trimmed.contains("其他") || trimmed.contains("其它") {
        Some("其他")
    } else {
        None
    }
}

/// 构造批量消费分类请求消息（绝不传入卡号、邮箱或无关隐私字段）。
pub(crate) fn build_classify_messages(batch: &[ClassifyItemInput]) -> Vec<Value> {
    let cats = EXPENSE_CATEGORIES.join("、");
    let sys_prompt = format!(
        "你是账单分类助手。请把每条消费归入以下固定类目之一：{cats}。\
         严格只输出 JSON 对象，不要包含解释或 Markdown 围栏，格式为：\
         {{\"items\":[{{\"id\":\"...\",\"category\":\"餐饮美食\"}}]}}。\
         要求：美团/饿了么/餐饮店铺/零食饮品归「餐饮美食」；Cloud/API/ChatGPT/Cursor/软件订阅/域名服务器/数码配件归「数码软件」；\
         打车/骑行/火车/地铁/机票归「交通出行」；退货/撤销按原商户语义归类。"
    );
    let payload = serde_json::to_string(batch).unwrap_or_else(|_| "[]".into());
    vec![
        json!({ "role": "system", "content": sys_prompt }),
        json!({ "role": "user", "content": payload }),
    ]
}

fn strip_code_fences(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = if let Some(nl) = rest.find('\n') {
            &rest[nl + 1..]
        } else {
            rest
        };
        if let Some(end) = after_lang.rfind("```") {
            return after_lang[..end].trim();
        }
        return after_lang.trim();
    }
    trimmed
}

fn extract_json_slice(text: &str) -> &str {
    let obj_start = text.find('{');
    let arr_start = text.find('[');
    match (obj_start, arr_start) {
        (Some(os), Some(as_)) if os < as_ => {
            if let Some(end) = text.rfind('}') {
                if end >= os {
                    return &text[os..=end];
                }
            }
            text
        }
        (_, Some(as_)) => {
            if let Some(end) = text.rfind(']') {
                if end >= as_ {
                    return &text[as_..=end];
                }
            }
            text
        }
        (Some(os), None) => {
            if let Some(end) = text.rfind('}') {
                if end >= os {
                    return &text[os..=end];
                }
            }
            text
        }
        (None, None) => text,
    }
}

/// 容错解析大模型返回的 JSON 分类结果，返回 `id -> 归一化类目`。
pub(crate) fn parse_llm_classification_json(raw: &str) -> Result<HashMap<String, &'static str>, String> {
    let unfenced = strip_code_fences(raw);
    let candidate = extract_json_slice(unfenced);
    let value: Value = serde_json::from_str(candidate)
        .map_err(|_| "模型返回的分类结果不是有效 JSON".to_string())?;

    let mut out = HashMap::new();
    let mut push_pair = |id: &str, cat: &str| {
        let id_clean = id.trim();
        if id_clean.is_empty() {
            return;
        }
        if let Some(norm) = normalize_category(cat) {
            out.insert(id_clean.to_string(), norm);
        }
    };

    match value {
        Value::Array(items) => {
            for item in items {
                if let (Some(id), Some(cat)) = (
                    item.get("id").and_then(Value::as_str),
                    item.get("category").and_then(Value::as_str),
                ) {
                    push_pair(id, cat);
                }
            }
        }
        Value::Object(map) => {
            if let Some(Value::Array(items)) = map.get("items") {
                for item in items {
                    if let (Some(id), Some(cat)) = (
                        item.get("id").and_then(Value::as_str),
                        item.get("category").and_then(Value::as_str),
                    ) {
                        push_pair(id, cat);
                    }
                }
            } else {
                for (k, v) in map {
                    if let Some(cat) = v.as_str() {
                        push_pair(&k, cat);
                    }
                }
            }
        }
        _ => return Err("模型返回的分类格式不受支持".into()),
    }

    if out.is_empty() {
        return Err("模型未返回任何有效的分类结果".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_multiple_json_variants_and_normalizes_aliases() {
        let obj = r#"{"items":[{"id":"exp-1","category":"餐饮美食"},{"id":"exp-2","category":"软件订阅"}]}"#;
        let m1 = parse_llm_classification_json(obj).unwrap();
        assert_eq!(m1.get("exp-1"), Some(&"餐饮美食"));
        assert_eq!(m1.get("exp-2"), Some(&"数码软件"));

        let fenced = "以下是分类结果：\n```json\n[{\"id\":\"exp-3\",\"category\":\"外卖\"}]\n```";
        let m2 = parse_llm_classification_json(fenced).unwrap();
        assert_eq!(m2.get("exp-3"), Some(&"餐饮美食"));

        let kv = r#"{"exp-4":"打车","exp-5":"其它"}"#;
        let m3 = parse_llm_classification_json(kv).unwrap();
        assert_eq!(m3.get("exp-4"), Some(&"交通出行"));
        assert_eq!(m3.get("exp-5"), Some(&"其他"));

        assert!(parse_llm_classification_json("not json").is_err());
        assert!(parse_llm_classification_json("{}").is_err());
    }
}
