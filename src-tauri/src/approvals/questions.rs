use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Choice {
    pub(crate) label: String,
    #[serde(default)]
    pub(crate) description: String,
    #[serde(default)]
    pub(crate) recommended: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Question {
    pub(crate) id: String,
    pub(crate) question: String,
    #[serde(default)]
    pub(crate) header: String,
    #[serde(default)]
    pub(crate) detail: String,
    #[serde(default)]
    pub(crate) options: Vec<Choice>,
    #[serde(default)]
    pub(crate) multi_select: bool,
    #[serde(default)]
    pub(crate) fixed: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Response {
    pub(crate) id: String,
    pub(crate) selected: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) custom: Option<String>,
}

pub(super) fn valid_questions(questions: &[Question]) -> bool {
    let mut ids = HashSet::new();
    !questions.is_empty() && questions.iter().all(|q| {
        let mut labels = HashSet::new();
        !q.id.trim().is_empty() && ids.insert(&q.id) && !q.question.trim().is_empty()
            && q.options.iter().all(|opt| !opt.label.trim().is_empty() && labels.insert(&opt.label))
            && (!q.fixed || !q.options.is_empty())
    })
}

pub(super) fn valid_answers(questions: &[Question], answers: &[Response]) -> bool {
    answers.len() == questions.len() && questions.iter().zip(answers).all(|(q, a)| {
        let mut labels = HashSet::new();
        let custom = a.custom.as_ref().is_some_and(|s| !s.trim().is_empty());
        q.id == a.id && (q.multi_select || a.selected.len() + usize::from(custom) <= 1)
            && (!q.fixed || (a.selected.len() == 1 && a.custom.is_none()))
            && a.selected.iter().all(|label| labels.insert(label) && q.options.iter().any(|opt| &opt.label == label))
    })
}

/// 提取单题回答的纯文本（兼容选项多选与自定义补充文本）。
fn single_response_text(answer: &Response) -> String {
    let mut parts: Vec<String> = answer
        .selected
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    if let Some(custom) = answer.custom.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        parts.push(custom.to_string());
    }
    parts.join(", ")
}

/// 将用户提交的一组结构化回答格式化为可读纯文本，供 Orca inbox reply 与 gate-resolve 使用。
/// 单题直接返回选中项或自定义文本；多题按 `问题: 回答` 逐行拼接。
pub(crate) fn format_responses_as_text(questions: &[Question], answers: &[Response]) -> String {
    if questions.len() <= 1 {
        if let Some(first) = questions.first() {
            if let Some(ans) = answers.iter().find(|a| a.id == first.id).or_else(|| answers.first()) {
                return single_response_text(ans);
            }
        }
        return answers
            .first()
            .map(single_response_text)
            .unwrap_or_default();
    }

    let mut lines = Vec::new();
    for (idx, q) in questions.iter().enumerate() {
        let ans = answers
            .iter()
            .find(|a| a.id == q.id)
            .or_else(|| answers.get(idx));
        let text = ans.map(single_response_text).unwrap_or_default();
        if text.is_empty() {
            continue;
        }
        let prompt = if !q.question.trim().is_empty() {
            q.question.trim()
        } else if !q.header.trim().is_empty() {
            q.header.trim()
        } else {
            q.id.trim()
        };
        lines.push(format!("{prompt}: {text}"));
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_q(id: &str, question: &str, opts: &[&str]) -> Question {
        Question {
            id: id.into(),
            question: question.into(),
            options: opts
                .iter()
                .map(|l| Choice {
                    label: (*l).into(),
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        }
    }

    #[test]
    fn formats_single_and_multi_question_responses_as_text() {
        let single_q = vec![mk_q("q1", "部署目标？", &["测试环境", "生产环境"])];
        let single_opt = vec![Response {
            id: "q1".into(),
            selected: vec!["生产环境".into()],
            custom: None,
        }];
        assert_eq!(format_responses_as_text(&single_q, &single_opt), "生产环境");

        let single_custom = vec![Response {
            id: "q1".into(),
            selected: vec![],
            custom: Some("  灰度发布 10%  ".into()),
        }];
        assert_eq!(format_responses_as_text(&single_q, &single_custom), "灰度发布 10%");

        let multi_q = vec![
            mk_q("q1", "是否保留旧接口？", &["保留", "下线"]),
            mk_q("q2", "补充说明", &[]),
        ];
        let multi_a = vec![
            Response {
                id: "q1".into(),
                selected: vec!["保留".into()],
                custom: None,
            },
            Response {
                id: "q2".into(),
                selected: vec![],
                custom: Some("下周再清理".into()),
            },
        ];
        assert_eq!(
            format_responses_as_text(&multi_q, &multi_a),
            "是否保留旧接口？: 保留\n补充说明: 下周再清理"
        );
    }

    #[test]
    fn validates_empty_options_with_custom_text_answer() {
        let qs = vec![mk_q("q1", "请输入补充意见", &[])];
        assert!(valid_questions(&qs));

        let custom_ans = vec![Response {
            id: "q1".into(),
            selected: vec![],
            custom: Some("继续执行".into()),
        }];
        assert!(valid_answers(&qs, &custom_ans));

        let invalid_selected = vec![Response {
            id: "q1".into(),
            selected: vec!["不存在选项".into()],
            custom: None,
        }];
        assert!(!valid_answers(&qs, &invalid_selected));
    }
}
