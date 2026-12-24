use super::{has, Scope};

/// A single local launch has no dependency on a browser session. Keep
/// compound requests in the normal work flow so follow-up tools still exist.
pub(super) fn desktop_launch(text: &str) -> bool {
    let mut clauses = text
        .split(['，', ',', '。', '！', '!', '；', ';', '\n'])
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let Some(first) = clauses.next() else {
        return false;
    };
    if clauses.any(|s| {
        !["不要", "别", "只打开", "不用", "不需要", "无需", "仅打开"]
            .iter()
            .any(|p| s.starts_with(p))
    }) {
        return false;
    }
    if has(
        first,
        &[
            "不要",
            "不能",
            "没法",
            "无法",
            "别",
            "不想",
            "不需要",
            "不用",
            "失败",
            "怎么",
            "如何",
            "为什么",
            "介绍",
            "示例",
            "解释",
            "网页",
            "网站",
            "在线",
            "http://",
            "https://",
            "链接",
            "网址",
            "搜索",
            "然后",
            "并且",
            "并在",
            "并用",
            "后再",
        ],
    ) {
        return false;
    }
    let Some((_, target)) = ["打开", "启动", "运行", "launch ", "open "]
        .iter()
        .find_map(|verb| first.split_once(*verb))
    else {
        return false;
    };
    let target = target
        .trim()
        .trim_start_matches("一下")
        .trim_start_matches('下')
        .trim()
        .trim_end_matches(['。', '？', '?', '吧', '呢', '吗', '呀', '啊'])
        .trim();
    crate::tools::gui_window::system_launcher(target).is_some()
        || matches!(
            target,
            "微信" | "qq" | "钉钉" | "飞书" | "word" | "excel" | "powerpoint"
        )
        || target.ends_with(".exe")
        || has(
            target,
            &["桌面应用", "桌面客户端", "本机应用", "本地应用", "桌面版"],
        )
}

pub(crate) fn allows_read_tool(name: &str) -> bool {
    matches!(
        name,
        "ask_user"
            | "read_file"
            | "grep"
            | "glob"
            | "ai_search"
            | "web_fetch"
            | "load_skill"
            | "list_skills"
            | "vision_analysis"
            | "write_todos"
            | "visible_browser_tabs"
            | "visible_browser_observe"
    )
}

pub(crate) fn retry_only(text: &str) -> bool {
    matches!(
        text.trim().trim_end_matches(['！', '!', '。', '呢', '吧']),
        "再试"
            | "再试试"
            | "再试一下"
            | "再试一次"
            | "重试"
            | "重新尝试"
            | "再次尝试"
            | "继续安装"
            | "重试安装"
            | "重新安装"
            | "再次尝试安装"
            | "再次尝试安装下"
            | "再试着安装一下"
            | "retry"
    )
}

/// An installation request can put the repository and the instruction on
/// separate lines. Repository names themselves are never action verbs.
pub(super) fn skill_install(text: &str, previous: Option<&str>) -> bool {
    let request = text
        .split_whitespace()
        .filter(|word| !word.starts_with("https://") && !word.starts_with("http://"))
        .collect::<Vec<_>>()
        .join(" ");
    let request = request.trim_end_matches(['。', '！', '!']);
    // "安装后验证是否能用" is a requested check, not a question about
    // whether to install. Keep negations on the installation itself intact.
    let request = request
        .split_once("验证")
        .filter(|(before, after)| {
            has(before, &["安装", "装好", "install "])
                && has(after, &["是否", "能否", "正常使用", "能用"])
                && !has(after, &["不要安装", "别安装", "不用安装"])
        })
        .map_or(request, |(before, _)| before);
    if explicit_read_only(request)
        || has(
            request,
            &[
                "如何",
                "怎么",
                "为什么",
                "原因",
                "吗",
                "是否",
                "能否",
                "可以安装",
                "能安装",
                "介绍",
                "教程",
                "安装步骤",
                "安装方法",
                "安装说明",
                "安装失败",
                "装好了吗",
                "不安装",
                "别安装",
                "别装",
                "不要",
                "不用",
                "不需要",
                "无需",
                "不准",
                "不许",
                "只看",
                "只查",
                "仅查看",
                "仅分析",
                "先看",
                "不允许",
                "禁止",
                "how to",
                "can i ",
                "should i ",
                "do not",
                "don't",
                "?",
                "？",
            ],
        )
    {
        return false;
    }
    // "已安装" is a state in "列出已安装的技能", not an installation request.
    let action = request
        .replace("已安装", "")
        .replace("安装过", "")
        .replace("安装好的", "");
    let install = has(
        &action,
        &[
            "安装",
            "装上",
            "装到",
            "装下",
            "装个",
            "装一个",
            "装一下",
            "install ",
        ],
    );
    if install && has(text, &["skill", "技能"]) {
        return true;
    }
    let retry = retry_only(request)
        || (install
            && has(
                request,
                &["再试", "重试", "再次", "重新", "再安装", "继续装"],
            ));
    retry
        && previous.is_some_and(|prior| {
            let prior = prior.to_lowercase();
            skill_install(&prior, None)
                || (install && has(&prior, &["skill", "技能"]) && !explicit_read_only(&prior))
        })
}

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

fn mentions_wechat(text: &str) -> bool {
    text.contains("微信") || text.to_ascii_lowercase().contains("wechat")
}

pub(super) fn wechat_status_request(text: &str) -> bool {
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

pub(crate) fn explicit_read_only(text: &str) -> bool {
    has(
        &text.to_lowercase(),
        &[
            "先别",
            "先不",
            "不要执行",
            "不用执行",
            "不得",
            "禁止",
            "不要改",
            "不要写",
            "不要安装",
            "别安装",
            "不安装",
            "别装",
            "只看",
            "不要发送",
            "别发",
            "不要删除",
            "只预览",
            "别改",
            "不要动",
            "不用改",
            "不修改",
            "只读",
            "仅讨论",
            "只讨论",
            "只给方案",
            "仅给方案",
            "don't change",
            "do not execute",
            "read-only",
        ],
    )
}

pub(super) fn mounted_scope(
    text: &str,
    previous_user: Option<&str>,
    software_names: &[String],
) -> Option<Scope> {
    let mentions_window = |s: &str| {
        has(
            s,
            &[
                "挂载窗口",
                "挂载的",
                "已连接的软件",
                "当前软件",
                "这个窗口",
                "当前窗口",
                "当前应用",
                "mounted window",
            ],
        ) || software_names
            .iter()
            .any(|name| !name.is_empty() && s.contains(&name.to_lowercase()))
    };
    let refers_to_software = mentions_window(text)
        || (has(
            text,
            &[
                "刚才",
                "继续",
                "再把",
                "改成",
                "换成",
                "再点",
                "再选",
                "再输入",
                "再看看",
                "里面",
                "这个输入框",
            ],
        ) && previous_user.is_some_and(|s| mentions_window(&s.to_lowercase())));
    let discussion = has(
        text,
        &[
            "怎么",
            "如何",
            "教程",
            "教我",
            "为什么",
            "设计方案",
            "源码",
            "源代码",
            "帮我开发",
        ],
    );
    let command_words = text
        .replace("输入框", "控件")
        .replace("复选框", "控件")
        .replace("选择框", "控件");
    // A state question can contain the same verb as a command (e.g. “是否勾选”).
    let mut command_words = command_words;
    let mut state_question = false;
    for verb in ["勾选", "选中", "展开", "折叠"] {
        for question in [
            format!("当前{verb}的"),
            format!("已{verb}的"),
            format!("目前{verb}的"),
            format!("是否{verb}"),
            format!("有没有{verb}"),
            format!("{verb}了吗"),
        ] {
            if command_words.contains(&question) {
                command_words = command_words.replace(&question, "");
                state_question = true;
            }
        }
    }
    let target_state = has(
        &command_words,
        &["停留在", "切到", "定位到", "跳转到", "算出", "计算出"],
    ) && !has(
        &command_words,
        &[
            "是否",
            "吗",
            "哪一个",
            "哪个",
            "为什么",
            "不要切",
            "别切",
            "不要算",
            "现在停留",
            "当前停留",
        ],
    );
    let ui_write = target_state
        || has(
            &command_words,
            &[
                "输入",
                "填写",
                "填入",
                "键入",
                "写入",
                "改成",
                "换成",
                "写上",
                "写下",
                "设为",
                "点击",
                "点一下",
                "按下",
                "选择",
                "选中",
                "勾选",
                "取消勾选",
                "展开",
                "折叠",
                "收起",
                "切换",
                "聚焦",
                "click ",
                "type ",
                "select ",
            ],
        );
    let ui_read = state_question
        || has(
            text,
            &[
                "看",
                "读",
                "显示",
                "界面",
                "内容",
                "文字",
                "什么",
                "列出",
                "有哪些",
                "状态",
                "总结",
                "概括",
                "read ",
                "show ",
            ],
        );
    if refers_to_software && !discussion && (ui_write || ui_read) {
        // A local edit may carry an independent restriction on saving or sending.
        let mut edit_request = text.to_owned();
        for suffix in [
            "先别保存",
            "不要保存",
            "先别发送",
            "先别发",
            "不要发送",
            "先不提交",
            "不要提交",
        ] {
            edit_request = edit_request.replace(suffix, "");
        }
        Some(
            if ui_write
                && !explicit_read_only(&edit_request)
                && !has(
                    &edit_request,
                    &[
                        "不要输入",
                        "别输入",
                        "不要点击",
                        "不要勾选",
                        "只看",
                        "只需看",
                    ],
                )
            {
                Scope::SoftwareControl
            } else {
                Scope::SoftwareRead
            },
        )
    } else {
        None
    }
}
