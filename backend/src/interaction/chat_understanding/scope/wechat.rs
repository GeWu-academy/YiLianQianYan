use super::*;

/// A prohibition on delivery can accompany an explicit request to edit the local composer.
pub(crate) fn requests_wechat_draft(text: &str, previous: Option<&str>) -> bool {
    let wechat = |s: &str| s.contains("微信") || s.to_ascii_lowercase().contains("wechat");
    let refers_to_editor = has(
        text,
        &[
            "对应的输入框",
            "刚才的输入框",
            "这个群",
            "那个群",
            "刚才的群",
        ],
    );
    let edit_followup = [
        "改成",
        "换成",
        "补成",
        "再加个",
        "把它改成",
        "把刚才的草稿",
        "把草稿",
        "草稿改成",
    ]
    .iter()
    .any(|prefix| text.starts_with(prefix))
        && previous.is_some_and(|s| wechat(s) && requests_wechat_draft(s, None));
    if !(wechat(text) || refers_to_editor && previous.is_some_and(wechat) || edit_followup) {
        return false;
    }
    let mut request = text.replace("输入框", "控件").replace("输入法", "键盘");
    for restriction in [
        "先不要发送",
        "先不要发",
        "不要发送",
        "不要发出去",
        "不要发",
        "先别发送",
        "先别发",
        "别发送",
        "别发出去",
        "别发",
        "先不发送",
        "先不发",
        "不用发送",
        "不发送",
        "不发",
    ] {
        request = request.replace(restriction, "");
    }
    !explicit_read_only(&request)
        && !has(
            &request,
            &[
                "怎么",
                "如何",
                "为什么",
                "是不是",
                "不要",
                "不用",
                "别",
                "发送",
                "发给",
                "发出去",
                "转发",
                "教我",
                "输入法",
                "不需要",
                "无需",
                "不想",
                "只读",
                "只看",
            ],
        )
        && (edit_followup
            || has(&request, &["输入", "键入", "打个", "打上", "填入", "填上"])
            || request.contains("群") && has(&request, &["写个", "写上", "写下"])
            || request.contains("草稿")
                && has(
                    &request,
                    &["写", "改成", "补成", "填", "追加", "加上", "加个", "换成"],
                ))
}

pub(super) fn mentions_wechat(text: &str) -> bool {
    text.contains("微信") || text.to_ascii_lowercase().contains("wechat")
}

pub(in super::super) fn wechat_status_request(text: &str) -> bool {
    mentions_wechat(text)
        && has(
            text,
            &[
                "监管",
                "监控",
                "已连接",
                "能看到",
                "挂载状态",
                "是否连接",
                "连通性",
            ],
        )
        && !has(
            text,
            &[
                "如何开发",
                "开发一个",
                "实现一个",
                "帮我写代码",
                "改造",
                "源码",
            ],
        )
}

/// Sending has its own narrow toolset. A quote, a question or a prohibition
/// must never turn a request for a draft into an external action.
pub(crate) fn requests_wechat_send(text: &str, previous: Option<&str>) -> bool {
    let text = text.trim();
    let confirming_current = matches!(
        text.trim_end_matches(['。', '！', '!']),
        "就是当前会话" | "当前会话" | "就发到当前会话" | "发到当前聊天"
    );
    if confirming_current {
        return previous.is_some_and(|prior| {
            let prior = prior.trim();
            (prior.starts_with("发一句") || prior.starts_with("发一条") || mentions_wechat(prior))
                && requests_wechat_send(&format!("微信 {prior}"), None)
        });
    }
    let follow_up = previous.is_some_and(mentions_wechat)
        && has(
            text,
            &[
                "发一句",
                "草稿",
                "就发",
                "发出去",
                "确认发送",
                "点击发送",
                "然后发送",
                "这条",
                "现在发送",
                "直接发送",
            ],
        );
    if !mentions_wechat(text) && !follow_up {
        return false;
    }
    if has(
        text,
        &[
            "不发送",
            "先不发",
            "不发出去",
            "不要发",
            "别发",
            "禁止发",
            "不用发",
            "无需发",
            "暂不发",
            "不需要发",
            "不能发",
            "只写草稿",
            "只做草稿",
            "先写草稿",
            "只读",
            "不要点击发送",
            "不用点击发送",
            "不要点发送",
            "不要按发送",
            "禁止提交",
            "不要提交",
            "别提交",
            "不提交",
            "是否发送",
            "有发送吗",
            "发送成功",
            "发送了吗",
            "发出去了吗",
            "发了吗",
            "发了没",
            "发送记录",
            "仅草稿",
            "仅写草稿",
            "发给我了",
            "给我发了",
            "给我发的",
            "给我发送的",
            "发给他了吗",
            "发给她了吗",
            "有没有发",
            "是否已发",
            "发过吗",
            "怎么",
            "如何",
            "解释",
            "教程",
            "为什么",
            "能否",
            "能不能",
            "是否可以",
            "支持发送",
            "发送失败",
            "发送功能",
            "发送按钮在哪",
            "写代码",
            "帮我开发",
            "设计方案",
            "仅检查",
            "只检查",
            "只查看",
            "不要操作",
        ],
    ) {
        return false;
    }
    has(
        text,
        &[
            "发送",
            "发给",
            "发出去",
            "发消息",
            "发一句",
            "发一条",
            "发条",
            "发个",
            "就发",
            "提交草稿",
        ],
    ) || text.split_once('给').is_some_and(|(_, rest)| {
        rest.split_once('发').is_some_and(|(name, body)| {
            !name.trim().is_empty() && !body.trim().is_empty() && !body.starts_with("票")
        })
    })
}
