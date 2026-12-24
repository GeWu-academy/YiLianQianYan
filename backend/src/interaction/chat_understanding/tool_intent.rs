//! Intent hints for ordinary chat. The caller still applies mode, role,
//! explicit restrictions, tool permissions and approval.
use super::scope;

fn mentions(text: &str, terms: &str) -> bool {
    terms
        .split_ascii_whitespace()
        .any(|term| text.contains(term))
}

// An HTTP URL may contain a filename, a skill name, or a verb. None of these
// describe the user's local files or the action they want to take.
fn mask_urls(mut text: &str) -> String {
    let mut out = String::new();
    while let Some(start) = ["http://", "https://"]
        .into_iter()
        .filter_map(|p| text.find(p))
        .min()
    {
        out.push_str(&text[..start]);
        out.push_str(" 网址 ");
        text = text[start..].trim_start_matches(|c: char| c.is_ascii_graphic());
    }
    out.push_str(text);
    out
}

fn file_target(s: &str) -> bool {
    mentions(
        s,
        "文件 目录 工作区 工作空间 本地资料 项目里 项目中 仓库里 仓库中 路径 源码 readme ./ :\\ src/",
    ) || mentions(
        s,
        ".txt .md .json .csv .log .toml .yaml .yml .rs .ts .py .js .html .ini .xml .ps1",
    )
}

fn page_target(s: &str) -> bool {
    mentions(
        s,
        "网址 网页 网站 链接 浏览器 首页 官网 网页版 http:// https:// .com .org .cn .net",
    ) || mentions(
        s,
        "b站 哔哩哔哩 bilibili 推特 twitter github 百度 知乎 youtube",
    )
}

/// Only a target *before* the pronoun can resolve it. A later destination
/// ("把它写进 report.md") doesn't identify what should be written.
pub(super) fn inline_subject(text: &str) -> bool {
    // An explicit current tab names the surface to observe, even when
    // "continue" is the first instruction in this conversation.
    if mentions(
        text,
        "当前网页 当前页面 当前标签 当前浏览器 这个网页 这个页面",
    ) && !mentions(text, "上次 刚才 原来的 那个")
    {
        return true;
    }
    if mentions(text, "工作区 项目 仓库 .py .js .rs .ts")
        && mentions(text, "修复 修好 修正 修改 改好")
        && !mentions(text, "刚才 上次 那个 之前")
        && mentions(
            text,
            "原来的断言 原来的测试 原来的接口 原来的功能 原来的代码",
        )
    {
        return true;
    }
    let Some((before, _)) = text.split_once('它') else {
        return false;
    };
    let source = mask_urls(before);
    !mentions(&source, "上次 刚才 那个 原来的")
        && (page_target(&source) || file_target(&source))
        && mentions(&source, "读 查看 查找 访问 打开 提取 搜索 获取 分析 检查 创建 新建 生成 编写 写一个 写个 做一个 实现")
}

pub(super) fn directive(clause: &str) -> bool {
    // 别 negates a directive at a word boundary, not inside a noun or verb.
    if clause.match_indices('别').any(|(at, _)| {
        let before = clause[..at].trim_end();
        before.is_empty() || before.ends_with(['先', '请', '也', '就', '再', '但', '都'])
    }) {
        return false;
    }
    !mentions(
        clause,
        "不要 先不 不用 无需 不允许 禁止 不需要 不想 不准 请勿 不能 无法 失败 不了",
    ) && !mentions(
        clause,
        "怎么 如何 为什么 教程 讨论 举例 能否 是否 吗 怎样 示例代码 解释一下",
    )
}

/// An explicit source restriction can coexist with a requested new
/// artifact. Keep any remaining prohibition (e.g. “只读” or “不执行”).
pub(super) fn protects_inputs(text: &str, intent: Option<&str>) -> bool {
    if !matches!(intent, Some("code_run" | "file_write" | "create_document")) {
        return false;
    }
    let mut other = Vec::new();
    let mut protected = false;
    for clause in text.split(['，', ',', '。', '；', ';', '！', '!', '\n']) {
        let clause = clause.trim().trim_start_matches("请");
        // A constraint on a named input or an inherited property also occurs
        // after the noun. Keep independent prohibitions in the remaining text.
        if [
            "别改",
            "别改动",
            "不要改",
            "不要修改",
            "不修改",
            "不要动",
            "不动",
        ]
        .iter()
        .filter_map(|verb| {
            clause
                .strip_suffix(verb)
                .or_else(|| clause.strip_prefix(verb))
        })
        .any(|noun| {
            let noun = noun.trim();
            !scope::explicit_read_only(noun)
                && [
                    "原件",
                    "原文",
                    "源表",
                    "原表",
                    "原报表",
                    "原文件",
                    "源文件",
                    "输入文件",
                    "原始数据",
                    "口径",
                    "格式",
                    "结构",
                    "顺序",
                    "规则",
                    "条件",
                ]
                .iter()
                .any(|object| {
                    noun == *object
                        || noun.strip_suffix(object).is_some_and(|p| {
                            matches!(p, "原有" | "原" | "其他" | "其余" | "原先的" | "之前的")
                        })
                })
        }) {
            protected = true;
            continue;
        }
        let target = [
            "不要改动",
            "不要修改",
            "不要改",
            "不要动",
            "别改动",
            "别修改",
            "别改",
            "不修改",
            "不得修改",
            "禁止修改",
            "不用改",
        ]
        .iter()
        .find_map(|prefix| clause.strip_prefix(prefix));
        if target.is_some_and(|t| {
            matches!(
                t.trim(),
                "数据文件"
                    | "源文件"
                    | "原文件"
                    | "原始文件"
                    | "输入文件"
                    | "原始数据"
                    | "源数据"
                    | "输入数据"
                    | "原数据"
                    | "原表"
                    | "原始表格"
            )
        }) {
            protected = true;
        } else {
            other.push(clause);
        }
    }
    let positive = other.join("，");
    protected
        && !scope::explicit_read_only(&positive)
        && mentions(
            &positive,
            "创建 编写 生成 新建 另存 导出 写一个 写个 另写 写入 保存为",
        )
        && (file_target(&positive) || mentions(&positive, "脚本 程序"))
}

pub(crate) fn tool_intent(text: &str, previous: Option<&str>) -> Option<&'static str> {
    detect(text, previous, false)
}

pub(super) fn detect(text: &str, previous: Option<&str>, component: bool) -> Option<&'static str> {
    // A public fact can be an input of a larger task. Do not route it as the
    // entire request before checking for a destination or a local source.
    let day = chrono::Local::now().date_naive();
    let lookup = super::public_lookup::detect(text, previous, day).is_some();
    let request = mask_urls(&text.trim().to_lowercase());
    if mentions(
        &request,
        "挂载 当前窗口 已连接的软件 这个窗口 当前应用 技能 skill 自动触发",
    ) || (!component && mentions(&request, "记忆 记住 忘掉"))
    {
        return None;
    }
    let clauses = request
        .split(['，', ',', '。', '！', '；', ';', '\n'])
        .map(str::trim)
        .filter(|s| !s.is_empty() && directive(s))
        .collect::<Vec<_>>();
    let positive = clauses.join(" ");
    let s = positive.as_str();
    if s.is_empty() {
        return lookup.then_some("web_search");
    }
    if scope::desktop_launch(s) {
        return None;
    }

    // Borrow a target from the last turn only for an actual reference.
    let prior = if mentions(
        s,
        "刚才 上一个 里面 继续 它 当前页 在这里 这份 这篇 在末尾 在开头 再加一行 追加一行",
    ) {
        mask_urls(&previous.unwrap_or_default().to_lowercase())
    } else {
        String::new()
    };
    if mentions(s,"生成 创建 制作 做个 做一份 做成 写一份 写个 写成 输出成 导出 交付 给我一份 整理成 整理为 转为 转成 保存为")
        && (s.split(|ch:char|!ch.is_ascii_alphabetic()).any(|word|word=="word")
            || mentions(s,".docx 交互式网页 交互网页 交互式页面 交互页面 可交互页面 可交互网页 html页面 html网页"))
        && !mentions(s,"保存到 写入工作区 工作空间 只要代码 源代码 示例代码 纯文本"){
        return Some("create_document");
    }
    if mentions(s, "下载 download")
        && mentions(s, "张图 图片 插画 壁纸 image photo")
        && !mentions(s, "脚本 程序 批量 生成 视频 文档 分析")
    {
        return Some("image_download");
    }
    let local_path = file_target(s);
    let source_link = mentions(s, "来源 原文 第一个结果 第二个结果")
        && previous
            .is_some_and(|text| mentions(text, "搜索 查一下 检索 查找 网页 来源 原文 联网 上网"));
    let page = page_target(s) || (!local_path && (page_target(&prior) || source_link));
    let file = local_path || (!page && file_target(&prior));
    let open = mentions(s, "打开 访问 进入 预览 跳转 浏览一下");
    let read = mentions(s, "读取 读一下 读下 读出 读一读 查看 看看 看一下 显示 打印")
        || mentions(s, "提取 总结 概括 抓取 获取 给我看 内容是什么")
        || s.starts_with('读');
    let search = mentions(
        s,
        "找出 找到 查找 找一下 找下 搜索 检索 搜一下 搜下 查一下 查下 查询 列出 列一下 有哪些 遍历 匹配",
    );
    // Resolve the requested endpoint even when the user only states the
    // desired outcome. A bounded sampling interval belongs to the program.
    let repair = mentions(s, "修好 修复 修正 改好 修一下 修一修 修到 解决")
        && mentions(s, "脚本 代码 函数 程序 项目 工作区 测试 .py .js .ts .rs")
        && mentions(
            s,
            "测试通过 测试都通过 通过测试 通过所有测试 跑通 能跑 正常运行 断言 单元测试",
        );
    let bounded = mentions(s, "每隔 每过 间隔 每秒 每分钟")
        && mentions(s, "脚本 程序 python .py .ps1 .js 工作区")
        && mentions(s, "次 行 结束 停止")
        && mentions(s, "写入 记录 采样 输出 追加")
        && !mentions(s, "定时任务 提醒 每天 每周 只写代码");
    let run = repair
        || bounded
        || mentions(
            s,
            "运行 执行 编译 跑一下 跑一遍 跑测试 跑通 跑起来 跑完 跑下 跑一次 跑这个 跑出",
        ) && mentions(
            s,
            "命令 程序 代码 脚本 测试 编译 python powershell cargo npm .py .ps1 .js .sh .ts .rs",
        );

    let local = if run {
        Some("code_run")
    } else if file
        && mentions(
            s,
            "替换 修改 编辑 追加 改成 改为 改一下 更新内容 加一行 添一行 插入",
        )
    {
        Some("file_edit")
    } else if file
        && mentions(
            s,
            "写入 写进 写个 写一 写到 创建 新建 保存 存到 存为 生成 落盘 导出 另存 整理成 输出为 合并成 转成",
        )
    {
        Some("file_write")
    } else if file
        && search
        && mentions(
            s,
            "包含 含有 出现 关键字 关键词 匹配内容 哪一行 哪些行 文本内容",
        )
    {
        Some("file_content")
    } else if file && search {
        Some("file_search")
    } else if file && (read || open) {
        Some("file_read")
    } else {
        None
    };

    // Distinguish a request to capture first and analyze next from a
    // request to analyze an existing image. Only count affirmative clauses.
    let capture = clauses.iter().any(|part|{
        mentions(part,"截取当前屏幕 截取当前桌面 截取屏幕 截取桌面 先截屏 先截图 截个图 截个屏 截一张")
        || (mentions(part,"截屏 截图") && !mentions(part,"这张 该截图 附件 分析截图 查看截图 截图文件 截图中 截图里 截图上 识别截图 已有截图"))
    });
    let in_page = mentions(
        s,
        "当前网页 当前页面 当前标签 这个网页 这个页面 这个标签 网页上",
    ) || (!page_target(s) && !local_path && page_target(&prior));
    let interact = mentions(s, "点击 点开 填写 滚动 输入 下一页 上一页 后退 前进 刷新")
        || (in_page && (read || search || mentions(s, "标题 正文 内容")));
    let video = mentions(s, "播放 暂停视频 恢复视频")
        && !mentions(s, "播放器 播放按钮 播放量 播放记录 播放次数");
    let online = (search || mentions(s, "查 搜 调研"))
        && mentions(s, "联网 网上 上网 全网 互联网 公开资料 在线搜索 网络搜索");
    let public_lookup = !file
        && !page
        && (lookup
            || mentions(s, "搜索 搜一下 搜下 查一下 查下")
                && mentions(s, "新闻 天气 最新 资料 来源"));
    let web = if video
        && (page || search || mentions(s, "找一个 找个 在线"))
        && !in_page
        && !mentions(s, "暂停 恢复 继续")
    {
        Some("web_video")
    } else if video || page && (capture || interact) {
        Some("web_control")
    } else if page && open {
        Some("web_preview")
    } else if online || public_lookup {
        Some("web_search")
    } else if page && (read || mentions(s, "解析 摘录 正文 标题")) {
        Some("web_read")
    } else {
        None
    };

    let todos = (mentions(s, "待办 任务清单 进度清单 任务进度")
        && mentions(s, "记录 创建 生成 列出 新建 更新 列为 拆成 建立 列个")
        && mentions(s, "本轮 本次 对话 当前任务 这次 这项任务")
        || mentions(s, "记录计划进度 跟踪计划进度 更新任务进度"))
        && !mentions(s, "今日计划 明天 截止 提醒 日历 到期 定时");
    if todos
        && matches!(local, Some("file_search" | "file_content" | "file_read"))
        && web.is_none()
        && !capture
    {
        return Some("file_review");
    }
    let app = clauses.iter().any(|part| scope::desktop_launch(part));
    // A named source plus a local destination only needs the corresponding
    // read/write tools. In particular, never use the whole instruction
    // (including paths) as an automatic public search query.
    if !app && !todos && !capture && !video && !open && !interact {
        let web_input = matches!(web, Some("web_read" | "web_search"))
            || (matches!(local, Some("file_write" | "file_edit"))
                && (search || mentions(s, "查 搜"))
                && (lookup
                    || page_target(s)
                    || clauses.iter().any(|part| {
                        !file_target(part)
                            && super::public_lookup::detect(part, previous, day).is_some()
                    })));
        if web_input {
            match local {
                Some("file_write" | "file_edit") => return Some("file_web_write"),
                Some("file_read" | "file_search" | "file_content") => return Some("file_web_read"),
                _ => {}
            }
        }
    }
    let mut intents = [
        local,
        web,
        (capture && !page).then_some("desktop_capture"),
        todos.then_some("todos"),
    ]
    .into_iter()
    .flatten();
    let first = intents.next()?;
    Some(if app || intents.next().is_some() {
        "multi_tool"
    } else {
        first
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ordinary_requests_choose_the_matching_capability() {
        for (text, intent) in [
            ("读一下 README.md，不要修改文件", "file_read"),
            ("列出工作区中所有的 .md 文件", "file_search"),
            ("请把这些内容保存为 notes.txt", "file_write"),
            ("将 notes.txt 中的甲替换为乙", "file_edit"),
            (
                "打开 GitHub 仓库网页 https://github.com/example/demo/README.md",
                "web_preview",
            ),
            ("读取 https://example.org/news.html 的标题", "web_read"),
            ("请抓取https://example.org/skill.md并概括全文", "web_read"),
            ("帮我上网查一下最新天气", "web_search"),
            ("点击第一个链接", "web_control"),
            ("查看当前网页标题", "web_control"),
            ("请为当前网页截图", "web_control"),
            ("播放第一个视频", "web_control"),
            ("给当前桌面截个图", "desktop_capture"),
            ("为本轮任务创建待办清单", "todos"),
            ("写一个 Python 脚本并运行测试", "code_run"),
            ("读取网页并保存到 notes.md", "file_web_write"),
            ("打开计算器，然后截一张桌面", "multi_tool"),
        ] {
            assert_eq!(tool_intent(text, None), Some(intent), "{text}");
        }
        assert_eq!(
            tool_intent("继续往下滚动", Some("打开B站")),
            Some("web_control")
        );
    }

    #[test]
    fn discussions_and_other_routes_are_not_actions() {
        for text in [
            "请问如何读取文件",
            "不要打开网页",
            "为什么打开网站失败",
            "不要播放视频",
            "视频播放不了",
            "打开记事本",
            "请记住我喜欢用记事本打开文件",
            "列出已安装的技能",
            "查看当前窗口",
            "请分析这张截图",
            "新增明天到期的待办",
            "把英语语法练习示例改成 10 分钟",
        ] {
            assert_eq!(tool_intent(text, None), None, "{text}");
        }
    }
}
