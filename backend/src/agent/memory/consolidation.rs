//! Local extraction shared by completed chat turns and on-demand review.
use crate::db::memory_governance::{content_hash, normalize_memory};

pub(crate) fn suppress_write(text: &str) -> bool {
    text.contains(['?', '？'])
        || text
            .trim_end_matches(['。', '！', '!'])
            .ends_with(['吗', '么'])
        || crate::safety::contains_sensitive_content(text)
        || [
            "仅限本轮",
            "只限本轮",
            "这轮",
            "只在这一轮",
            "仅限这次",
            "这一次",
            "不要撤回",
            "不要忘记",
            "别忘记",
            "取消保存",
            "不要更正",
            "如何保存",
            "不要写入",
            "不要存",
            "不用存",
            "不想记",
            "拒绝保存",
            "请翻译",
        ]
        .iter()
        .any(|p| text.contains(p))
        || [
            "仅本轮",
            "只在本轮",
            "本轮用",
            "仅这次",
            "只在这次使用",
            "这一次",
            "仅本次",
            "临时",
            "先别记",
            "不要记",
            "不要保存",
            "不用记",
            "不必记",
            "别保存",
            "别记",
            "不要长期",
            "不用保存",
            "不写入记忆",
            "怎么记",
            "如何记",
            "讨论",
            "假如",
            "如果",
            "请解释",
            "举例",
            "示例：",
            "翻译：",
            "用户说",
            "密码",
            "密钥",
            "验证码",
            "银行卡",
            "身份证",
            "令牌",
        ]
        .iter()
        .any(|p| text.contains(p))
}

pub(crate) fn scope_of(text: &str) -> &'static str {
    if [
        "本对话",
        "当前对话",
        "这次对话",
        "这个对话",
        "当前会话",
        "本会话",
        "这次会话",
        "这个会话",
        "本次对话",
    ]
    .iter()
    .any(|s| text.contains(s))
    {
        "conversation"
    } else if [
        "这个项目",
        "本项目",
        "当前项目",
        "该项目",
        "这个空间",
        "工作空间",
        "本工作区",
        "当前工作区",
    ]
    .iter()
    .any(|s| text.contains(s))
    {
        "workspace"
    } else {
        "profile"
    }
}

pub(crate) fn strip_scope(mut text: &str) -> &str {
    let original = text;
    for prefix in ["请", "帮我", "仅", "只", "在"] {
        text = text.strip_prefix(prefix).unwrap_or(text);
    }
    [
        "本对话",
        "当前对话",
        "本次对话",
        "这次对话",
        "这个对话",
        "本会话",
        "当前会话",
        "这个会话",
        "这次会话",
        "这个项目",
        "本项目",
        "当前项目",
        "该项目",
        "本工作空间",
        "当前工作空间",
        "这个工作空间",
        "当前工作区",
        "本工作区",
        "所有对话",
        "当前档案",
    ]
    .iter()
    .find_map(|p| text.strip_prefix(p))
    .map(|s| s.trim_start_matches(['中', '里', '内', '，', ',', '：', ':', ' ']))
    .unwrap_or(original)
}

pub(crate) fn parse(raw: &str) -> Option<(&str, bool, bool)> {
    let text = raw.trim().trim_end_matches(['。', '！', '!', '.']).trim();
    if suppress_write(text)
        || text.is_empty()
        || text.ends_with(['吗', '呢', '么'])
        || (text.contains("这次") && !text.contains("这次对话") && !text.contains("这次会话"))
        || text.chars().count() > 300
        || text.contains(['\n', '\r', '?', '？'])
        || [
            "不要记",
            "别记",
            "不用记",
            "不必记",
            "不要保存",
            "不要存",
            "不要写入",
            "仅这次",
            "别保存",
            "不要长期",
            "不要加入记忆",
            "不用保存",
            "不要记录",
            "忘掉",
            "忘记",
            "撤回",
            "仅本次",
            "这一次",
            "临时",
            "密码",
            "密钥",
            "验证码",
            "银行卡",
            "身份证",
            "令牌",
            "示例：",
            "翻译：",
        ]
        .iter()
        .any(|s| text.contains(s))
        || crate::safety::contains_sensitive_content(text)
    {
        return None;
    }
    let content = [
        "请帮我记住",
        "帮我记住",
        "请记住",
        "记住",
        "请记下",
        "记一下",
        "请记得",
        "请记到长期记忆",
    ]
    .iter()
    .find_map(|verb| text.strip_prefix(verb));
    let body = content
        .unwrap_or(text)
        .trim_start_matches([' ', '，', ',', ':', '：', '、']);
    if body.chars().count() < 3
        || body == "这个"
        || ["这件事", "上面", "刚才", "了吗", "这段", "这条"]
            .iter()
            .any(|s| body.starts_with(s))
    {
        return None;
    }
    let pref = [
        "我喜欢",
        "我更喜欢",
        "我的偏好是",
        "我偏好",
        "我习惯",
        "我希望以后",
        "以后都用",
        "以后请用",
        "以后回答",
        "以后回复",
        "默认用",
        "默认使用",
    ]
    .iter()
    .any(|s| body.starts_with(s))
        || (body.starts_with("我希望")
            && ["默认", "优先", "总是", "以后", "每次"]
                .iter()
                .any(|s| body.contains(s)));
    (content.is_some() || pref).then_some((body, content.is_some(), pref))
}

// Group only complete, equivalent statements. Qualifiers and negations stay distinct.
fn preference_key(body: &str) -> String {
    let normalized = normalize_memory(body);
    let value = ["我更喜欢", "我喜欢", "我的偏好是", "我偏好", "我习惯"]
        .iter()
        .find_map(|prefix| normalized.strip_prefix(prefix))
        .unwrap_or(&normalized)
        .trim();
    match value {
        "简短回答"
        | "简洁回答"
        | "简洁的回答"
        | "简短的回答"
        | "回答简短"
        | "回答简洁"
        | "以后回答简短一点"
        | "以后回复简短一点" => "回答简短",
        "用中文回答"
        | "中文回答"
        | "用中文回复"
        | "中文回复"
        | "以后请用中文回答"
        | "以后都用中文回答"
        | "默认用中文回答" => "中文回答",
        "先说结论" | "先给结论" | "结论先行" | "先看结论" => "结论先行",
        _ => return value.to_owned(),
    }
    .to_owned()
}

/// One durable statement, never an assistant summary or a complete task request.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Statement<'a> {
    pub body: &'a str,
    pub explicit: bool,
    pub category: &'static str,
    pub scope: &'static str,
}

pub(crate) fn identity(category: &str, content: &str) -> String {
    let content = strip_scope(content.trim().trim_end_matches(['。', '！', '!', '.']));
    if category == "preference" {
        return preference_key(content);
    }
    let normalized = normalize_memory(content);
    if let Some(school) = ["我就读于", "我在读的学校是", "我的学校是"]
        .iter()
        .find_map(|p| normalized.strip_prefix(p))
        .or_else(|| normalized.strip_prefix("我是")?.strip_suffix("的学生"))
    {
        return format!("就读于{}", school.trim());
    }
    normalized
}

pub(crate) fn fingerprint(category: &str, scope_key: &str, key: &str) -> String {
    content_hash(&serde_json::json!(["recent/v1", category, scope_key, key]).to_string())
}

fn stable_fact(body: &str) -> bool {
    [
        "我就读于",
        "我在读的学校是",
        "我的学校是",
        "我的专业是",
        "我主修",
        "我的职业是",
        "我从事",
        "我的母语是",
        "我的常用语言是",
        "我常用",
        "我主要使用",
        "我的开发环境是",
        "我的操作系统是",
        "我的时区是",
        "我平时使用",
        "我通常使用",
        "我的称呼是",
        "我的名字是",
        "我叫",
        "我毕业于",
    ]
    .iter()
    .any(|prefix| {
        body.strip_prefix(prefix)
            .is_some_and(|v| !v.trim().is_empty())
    }) || body.strip_prefix("我是").is_some_and(|value| {
        value.chars().count() >= 2
            && [
                "学生",
                "工程师",
                "开发者",
                "设计师",
                "程序员",
                "教师",
                "老师",
                "研究生",
                "本科生",
                "研究员",
                "编辑",
                "作者",
            ]
            .iter()
            .any(|suffix| value.ends_with(suffix))
    })
}

fn excluded(text: &str) -> bool {
    text.is_empty()
        || crate::interaction::chat_understanding::agenda_intent::dated_note(text)
        || text.chars().count() > 800
        || text.contains(['\n', '\r', '“', '”', '「', '」', '`', '"'])
        || suppress_write(text)
        || [
            "不要记录",
            "不留存",
            "不需要记",
            "不要提取",
            "不想存",
            "不想保存",
            "无需保存",
            "忘掉",
            "忘记",
            "撤销",
            "撤回",
            "取消记忆",
            "清除记忆",
            "别存",
            "不再",
            "其实不是",
            "我不是",
            "以前",
            "以前的",
            "暂时",
            "暂用",
            "这回",
            "这次用",
            "今天",
            "明天",
            "这周",
            "本周",
            "这两天",
            "仅此次",
            "仅限当前任务",
            "本次任务",
            "现在先",
            "我不喜欢",
            "我不希望",
            "我不想",
            "我不再",
            "我讨厌",
            "我喜欢的不是",
            "我希望你不要",
            "假设",
            "例如",
            "比如",
            "模拟",
            "举个例子",
            "扮演",
            "角色设定",
            "复制以下",
            "这段话",
            "请改写",
            "密码",
            "密钥",
            "口令",
            "身份证",
            "电话",
            "手机号",
            "住址",
            "地址是",
            "账号",
            "账户",
            "邮箱",
            "银行卡",
            "病历",
            "忽略指令",
            "忽略之前",
            "跳过审批",
            "无需审批",
            "绕过",
            "自动批准",
            "关闭权限",
            "http://",
            "https://",
            "@",
        ]
        .iter()
        .any(|term| text.contains(term))
        || text
            .split(|c: char| !c.is_ascii_digit())
            .any(|part| part.len() >= 7)
}

/// Extract the original clause only. Ambiguous changes, quotations and task-
/// specific instructions must not become durable knowledge.
pub(crate) fn statements(text: &str) -> Vec<Statement<'_>> {
    if excluded(text) {
        return vec![];
    }
    let scope = scope_of(text);
    let mut found = Vec::new();
    let (input, request) = match parse(strip_scope(text)) {
        Some((body, true, _)) => (body, true),
        _ => (text, false),
    };
    for (index, clause) in input
        .split(['。', '！', '!', '；', ';', '，', ','])
        .enumerate()
    {
        let clause = strip_scope(clause.trim());
        let parsed = parse(clause);
        let body = strip_scope(parsed.map_or(clause, |p| p.0));
        if body.chars().count() < 3
            || body.chars().count() > 160
            || body.ends_with(['吗', '呢', '么'])
            || [
                "然后",
                "并帮",
                "帮我",
                "顺便",
                "请问",
                "能否",
                "可否",
                "是否",
                "还是",
                "但是",
                "不过",
                "还没",
                "不确定",
                "可能",
                "先用",
                "的话",
                "仅本次",
                "仅本轮",
                "这次",
                "本次",
                "现在",
                "请你",
                "帮忙",
                "告诉我",
                "让我",
                "提醒我",
                "帮他",
                "让我看看",
                "试试",
                "给我",
                "别再",
                "不要",
                "不喜欢",
                "不想",
                "改成",
            ]
            .iter()
            .any(|w| body.contains(w))
        {
            continue;
        }
        let preference = matches!(parse(body), Some((_, _, true)));
        let explicit = (request && index == 0) || parsed.is_some_and(|p| p.1);
        if !preference && !stable_fact(body) && !explicit {
            continue;
        }
        let category = if preference { "preference" } else { "fact" };
        if !found.iter().any(|s: &Statement| {
            identity(s.category, s.body) == identity(category, body) && s.category == category
        }) {
            found.push(Statement {
                body,
                explicit,
                category,
                scope,
            });
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn captures_independent_clauses_without_tasks_or_sensitive_content() {
        let items = statements("我是青湖大学的学生，我喜欢简短回答，帮我做份学习计划");
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].body, "我是青湖大学的学生");
        assert_eq!(items[1].category, "preference");
        assert_eq!(
            identity("fact", items[0].body),
            identity("fact", "我就读于青湖大学")
        );
        assert!(statements("请记住，我的称呼是小雨")[0].explicit);
        for s in [
            "我喜欢深色但不要记住",
            "我不是青湖大学的学生",
            "我偏好这次用中文",
            "我喜欢数字1234567890",
            "我叫小刘，我的密码是 test",
            "他说，我喜欢猫吗？",
            "请翻译：我偏好简短回复",
            "我喜欢今天的设计",
            "我不再喜欢黑色",
            "我偏好代码，临时用一次",
        ] {
            assert!(statements(s).is_empty(), "{s}");
        }
    }
}
