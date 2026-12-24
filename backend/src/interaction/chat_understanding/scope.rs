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

#[path = "scope/wechat.rs"]
mod wechat;
pub(super) use wechat::wechat_status_request;
pub(crate) use wechat::{requests_wechat_draft, requests_wechat_send};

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
