//! Capability selection for goals spanning connected windows and workspace files.
//! App names are supplied by the current conversation's authorized sessions.
use super::{has, scope::explicit_read_only, Scope};

pub(super) fn route(
    text: &str,
    names: &[String],
    mounted: Option<Scope>,
) -> Option<(Scope, &'static str)> {
    if has(
        text,
        &[
            "教程",
            "如何",
            "怎么操作",
            "介绍一下",
            "讨论",
            "设计方案",
            "帮我开发",
            "源码",
            "源代码",
            "能否",
            "可以吗",
            "是否可以",
            "能不能",
            "如何实现",
        ],
    ) {
        return None;
    }
    let named: Vec<_> = names
        .iter()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| s.chars().count() > 1 && text.contains(s))
        .collect();
    let several = named
        .iter()
        .any(|x| named.iter().any(|y| !x.contains(y) && !y.contains(x)));
    let windows = has(
        text,
        &[
            "跨软件",
            "跨应用",
            "另一个窗口",
            "另外一个窗口",
            "应用之间",
            "不同软件",
            "不同窗口",
            "两个窗口",
            "两个应用",
            "其他软件",
            "另一个应用",
            "不同应用",
        ],
    );
    let explicit = windows
        || has(
            text,
            &[
                "已连接",
                "已挂载",
                "挂载的",
                "挂载窗口",
                "当前窗口",
                "当前软件",
                "这个窗口",
                "当前应用",
                "可用软件",
                "合适的软件",
                "合适的应用",
                "合适的窗口",
                "已打开的",
                "现有窗口",
                "软件窗口",
                "目标窗口",
                "已授权的软件",
                "连接的窗口",
            ],
        );
    let ui = has(
        text,
        &[
            "窗口",
            "控件",
            "工作表",
            "标签页",
            "选项卡",
            "输入框",
            "下拉框",
            "复选框",
            "表单",
            "界面",
            "当前页",
            "当前行",
            "当前值",
            "显示值",
            "按钮",
            "面板",
            "结果栏",
            "已选中",
        ],
    );
    let goal = has(
        text,
        &[
            "停留在",
            "切到",
            "定位到",
            "跳转到",
            "算出",
            "计算出",
            "显示为",
            "显示成",
            "填好",
            "填写好",
            "填上",
            "填到",
            "放到",
            "放进",
            "转到",
            "设成",
            "调整为",
            "对齐到",
            "同步到",
            "同步至",
            "成为当前",
            "作为当前",
            "保持一致",
            "切换至",
            "切换到",
            "激活",
            "选好",
            "变为",
            "改为",
            "匹配到",
            "与结果同名",
            "转填",
            "带入",
            "录入",
            "复制到",
            "粘贴到",
            "变成",
            "与之对应",
            "处于选中",
            "作为目标",
            "切成",
        ],
    );
    let requested = goal
        || has(
            text,
            &[
                "帮我",
                "请把",
                "让",
                "我要",
                "希望",
                "需要",
                "处理",
                "完成",
                "查一下",
                "查看",
                "核对",
                "对比",
                "比较",
                "读取",
                "提取",
                "整理",
                "汇总",
                "导出",
                "保存",
                "生成",
                "写入",
                "写到",
                "找出",
                "查找",
                "统计",
                "带到",
                "交给",
            ],
        );
    let implied = !names.is_empty() && ui && goal;
    if !(explicit || several || implied || mounted.is_some() || (!named.is_empty() && goal))
        || !requested && mounted.is_none()
    {
        return None;
    }
    let file = has(
        text,
        &[
            "工作区",
            "本地文件",
            "目录中",
            "文件夹",
            "工作空间",
            "文本文件",
            "保存为文件",
            ".csv",
            ".json",
            ".txt",
            ".tsv",
            ".md",
            ".xlsx",
            ".docx",
            ".html",
            ".log",
        ],
    );
    // Determine direction from the destination, not the presence of an input file.
    let mut output = false;
    let mut to_window = false;
    for part in text.split(['，', ',', '。', '；', ';', '\n']) {
        if has(
            part,
            &[
                "不要",
                "不许",
                "别",
                "勿",
                "禁止",
                "不保存",
                "不导出",
                "不写入",
            ],
        ) {
            continue;
        }
        for verb in [
            "导出",
            "保存为",
            "写入",
            "写到",
            "存到",
            "输出为",
            "整理成",
            "生成",
            "另存",
            "保存到",
            "记录到",
            "记到",
            "创建",
            "写成",
            "保存结果",
        ] {
            if let Some((_, target)) = part.split_once(verb) {
                let local = has(
                    target,
                    &[
                        ".txt",
                        ".csv",
                        ".md",
                        ".json",
                        ".tsv",
                        ".log",
                        ".xlsx",
                        ".docx",
                        ".html",
                        "文件",
                        "工作区",
                        "工作空间",
                        "本地",
                        "目录",
                    ],
                );
                output |= file && local;
                to_window |= !local
                    && has(
                        target,
                        &[
                            "控件",
                            "输入框",
                            "表单",
                            "窗口",
                            "编辑器",
                            "文本框",
                            "工作表",
                        ],
                    );
            }
        }
    }
    // A selected object in a comparison describes input state, not an instruction.
    let comparison = has(
        text,
        &[
            "是否一致",
            "是否相同",
            "一致吗",
            "相同吗",
            "是否匹配",
            "对比一下",
            "比较一下",
        ],
    );
    if comparison
        && (explicit || several || mounted.is_some())
        && !output
        && !has(text, &["先点击", "先切换", "先选择", "然后核对", "再核对"])
    {
        return Some((
            Scope::SoftwareRead,
            if file {
                "cooperate_compare"
            } else {
                "cooperate_observe"
            },
        ));
    }
    let transfer = windows
        || several
        || has(
            text,
            &[
                "同名",
                "对应的",
                "同步",
                "转填",
                "传到",
                "带入",
                "联动",
                "目标软件",
                "另一处",
            ],
        );
    // Keep ordinary single-window commands on their existing action verifier.
    if !transfer
        && !file
        && !goal
        && !(explicit
            && has(
                text,
                &["合适的", "可用的", "自行选择", "选择软件", "自己选择"],
            ))
    {
        return None;
    }
    if !explicit && !several && file && !ui && !goal {
        return None;
    }
    let blocked = explicit_read_only(text)
        || has(
            text,
            &[
                "仅查看",
                "只能看",
                "只需要看",
                "仅观察",
                "不要操作",
                "别操作",
                "禁止操作",
                "不要点击",
                "不要输入",
                "不要切换",
                "别切换",
                "不要保存",
                "不保存",
                "不要导出",
                "无需执行",
                "不允许",
                "禁止",
                "切勿",
                "别写",
                "别点击",
                "不修改",
                "不要写",
                "不写入",
                "不执行",
                "不做任何",
                "do not ",
                "don't ",
            ],
        );
    let question = has(
        text,
        &[
            "现在停留",
            "当前停留",
            "是否",
            "有没",
            "了吗",
            "吗？",
            "能不能",
            "为什么",
            "哪个",
            "怎么",
            "是什么",
        ],
    );
    let command = text
        .replace("当前选中的", "当前的")
        .replace("已选中的", "当前的")
        .replace("目前选中的", "当前的")
        .replace("选择软件", "")
        .replace("选择合适的", "")
        .replace("选择可用的", "");
    let action = goal
        || to_window
        || has(
            &command,
            &[
                "点击",
                "按下",
                "勾选",
                "取消勾选",
                "展开",
                "折叠",
                "切换",
                "选中",
                "选择",
                "设为",
                "修改",
                "改成",
                "填入",
                "键入",
                "填写",
                "写入输入框",
                "输入到",
                "输入文字",
                "点开",
                "聚焦",
                "算一下",
                "执行操作",
            ],
        );
    if !blocked && !question && action {
        return Some((
            Scope::SoftwareControl,
            if output {
                "cooperate_both"
            } else if file {
                "cooperate_input"
            } else {
                "cooperate"
            },
        ));
    }
    if !blocked && !question && output {
        return Some((Scope::Work, "cooperate_output"));
    }
    if !file && !transfer && !requested {
        return None;
    }
    Some((
        Scope::SoftwareRead,
        if file {
            "cooperate_compare"
        } else {
            "cooperate_observe"
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn capability_subsets_for_local_flows() {
        let names = vec!["墨池".to_string(), "风铃".to_string()];
        for (text, expected) in [
            ("把墨池当前值填到风铃的表单里", "cooperate"),
            ("把 notes.txt 的内容写入当前窗口的文本框", "cooperate_input"),
            ("把当前窗口的值写到 notes.txt", "cooperate_output"),
            ("让合适的软件停留在与当前窗口编号同名的标签页", "cooperate"),
            (
                "把 sources.json 里第一项填到已连接的窗口",
                "cooperate_input",
            ),
            (
                "读取当前窗口的可见内容，保存为 summary.txt",
                "cooperate_output",
            ),
            (
                "让墨池停留在风铃当前标签页，导出记录到 log.csv",
                "cooperate_both",
            ),
            ("核对墨池和风铃是否显示相同内容", "cooperate_observe"),
            (
                "只读，核对当前窗口和 orders.csv 的内容",
                "cooperate_compare",
            ),
            ("不要操作窗口，核对风铃和墨池的内容", "cooperate_observe"),
        ] {
            let (_, name) = route(text, &names, None).unwrap_or_else(|| panic!("no route: {text}"));
            assert_eq!(name, expected, "{text}");
        }
        for text in [
            "如何在墨池和风铃中同步数据",
            "把列表生成 reports.csv",
            "在挂载窗口里勾选自动换行",
        ] {
            assert!(route(text, &names, None).is_none(), "{text}");
        }
    }
}

#[test]
fn comparisons_never_select_a_control() {
    let names = vec!["甲方看板".to_owned(), "表格软件".to_owned()];
    for s in [
        "请核对已连接的甲方看板和工作簿当前选中的标签是否一致。",
        "甲方看板与表格软件是否相同",
    ] {
        assert!(matches!(
            route(s, &names, Some(Scope::SoftwareControl)),
            Some((Scope::SoftwareRead, "cooperate_observe"))
        ));
    }
    assert!(matches!(
        route(
            "把已挂载工作簿当前选中的工作表名称保存为 handover.txt。",
            &names,
            None
        ),
        Some((Scope::Work, "cooperate_output"))
    ));
}
