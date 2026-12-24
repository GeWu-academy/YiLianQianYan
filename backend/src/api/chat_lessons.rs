//! Choose one offline teaching artifact when manipulating the example would
//! explain something. Follow-ups can instead just read a previous version.
use super::{
    artifact_context::{self, ArtifactContext},
    workflow,
};
use crate::{
    app::state::AppServer,
    integrations::llm::types::ChatMessage,
    interaction::chat_understanding::{Action, Exchange, Scope, Understanding},
};

pub(super) const PAGE: &str = "interactive_lesson";

/// Reserve room for the actual page when automatic high reasoning consumes
/// the entire reply budget on the configured DeepSeek Chat route.
pub(super) fn select_depth(
    options: &mut super::options::ChatRequestOptions,
    provider: &str,
    model: &str,
    authoring: bool,
) {
    if options.automatic_thinking && authoring && provider == "deepseek" && model == "deepseek-chat"
    {
        options.thinking_mode = crate::integrations::llm::thinking::ThinkingMode::Standard;
    }
}
const AUTHOR: &str = r#"这次直接做出能让用户动手验证的讲解。一次调用 create_document，format 选 html。title 是简短中文标题，summary 用两三句解释核心概念，引导读者尝试控件，不预报尚未算出的数值。content 传完整自包含 HTML，勿用代码围栏。正文与图表都在页面内，不在聊天重复代码或编造网址。
页面先回答“解决什么问题”，再给一个具体可复算的例子。做一个核心实验：至少一个有实际意义的可调参数，改变时实时重算数值、图形及一句解释。给控件可见标签、当前值、单位、合理范围和重置。图表标清坐标和图例。对方法分类时先讲透一个代表，再比较其他方法的适用条件、误区和选型，含一个能自检的小问题。公式用易读文本或 HTML 数学排版，解释符号并代入数据。示例必须说明是假设，保持公式、数据和图形一致。动态数值、解释和自测答案必须共用同一计算函数。不要手填预测值或结论，尤其不能猜测滑块改变后的结果。用简短直观的名称给输入控件加 aria-label。修改时以原页面和本次要求为准，保留原功能。
页面以中文为主，内容区宽度自适应 340–960px。首屏显示核心结论和操作区，少装饰，正文约 16px，浅深色均有对比度。SVG 用 viewBox。样式、脚本全部内联，使用普通 DOM 和 SVG 或 Canvas，脚本放在元素后。无外部资源、网络、存储、弹窗或顶层跳转。控制代码量，用最短的正确实现完成操作，不用长篇重复推演。"#;

pub(super) struct Lesson {
    pub previous: Option<ArtifactContext>,
    pub write: bool,
}

fn benefits_from_demo(text: &str) -> bool {
    let has = |terms: &str| terms.split_whitespace().any(|term| text.contains(term));
    if has("简述 一句话 简短 简单说 只要答案 只要文字 文字就行 纯文字 只给文字 仅文字 只用文字 只列 只解释 不需要网页 不要网页 不用网页 不需要交互 不要交互 不用交互 不要生成 不用生成 不要制作 不用制作 不要做 不用做 别做 别生成 禁止 不要调用 不要画 不用画 不要图 不用图 不需要图 不要页面 不需要页面 不用页面 只看 只读 不操作 不保存 不创建 无需生成 不要创建 不用工具 纯文本 markdown json JSON 按原格式") {
        return false;
    }
    let explain = workflow::style(text).is_some()
        || has("教我 教会 学习一下 看懂 讲一下 讲讲 演示 模拟 直观理解 举例说明 帮我理解");
    let explore=has("如何变化 怎么变化 有什么影响 会怎样 会发生什么 对比一下 怎么影响 调节 参数变化 改变参数 变化规律 之间的关系");
    let subject=has("原理 模型 算法 回归 分类方法 统计 概率 分布 函数 方程 几何 曲线 斜率 导数 积分 公式 数列 矩阵 向量 数据结构 排序 二叉树 最短路径 复杂度 梯度 神经网络 线性 动量 速度 加速度 电路 电压 波长 杠杆 折射 重力 抛物线 面积 体积 物理 变化率 复利 利率 贴现 折扣 降价 供需 模拟 仿真");
    let experiment = has("动手试 可视化 交互演示 动态演示 拖动 滑块 交互图 直观演示");
    ((explain || explore) && subject) || (explain && experiment)
}

pub(super) fn plan(
    server: &AppServer,
    conv: &str,
    text: &str,
    history: &[ChatMessage],
    route: &mut Understanding,
) -> Option<Lesson> {
    if route.memory_change
        || !matches!(route.scope, Scope::Conversation | Scope::Work | Scope::Read)
        || route.reasons.iter().any(|s| {
            matches!(
                *s,
                "question_first"
                    | "skill_requested"
                    | "skill_trigger_change"
                    | "skill_install"
                    | "desktop_launch"
                    | "multi_tool"
            )
        })
    {
        return None;
    }
    let previous = artifact_context::resolve(server, conv, text, history);
    if let Some(set) = route.tool_set() {
        if previous.is_none()
            || !matches!(
                set.reason,
                "create_document" | "web_control" | "web_read" | "file_edit"
            )
        {
            return None;
        }
    }
    let write = if let Some(ref page) = previous {
        page.update && route.constraints.is_empty()
    } else {
        if !route.constraints.is_empty()
            || text.contains("[页面引用：")
            || route.uncertain_reference
            || route.actions.contains(&Action::Execute)
            || route.scope == Scope::Read
            || !benefits_from_demo(text)
        {
            return None;
        }
        true
    };
    if write {
        route.scope = Scope::Work;
        route.exchange = Exchange::Work;
        route.reasons.retain(|s| *s == "offline");
        route.reasons.push(PAGE);
        if !route.actions.contains(&Action::Produce) {
            route.actions.push(Action::Produce);
        }
    } else {
        route.scope = Scope::Conversation;
        route.exchange = Exchange::Chat;
        route.actions.retain(|a| *a != Action::Execute);
        route.reasons = vec!["explanation", "page_question"];
    }
    Some(Lesson { previous, write })
}

impl Lesson {
    pub fn append(&self, prompt: &mut String, can_create: bool) {
        if let Some(page) = &self.previous {
            page.append_prompt(prompt);
        }
        if self.write && can_create {
            prompt.push('\n');
            prompt.push_str(AUTHOR);
        } else if self.write {
            prompt.push_str(
                "\n本轮未开放创建附件。请用文字和可跟算的例子直接讲清问题，不要声称页面已生成。",
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_adaptive_page_authorship_on_the_observed_model_changes_depth() {
        use crate::integrations::llm::thinking::ThinkingMode;
        for (automatic, model, write, expected) in [
            (true, "deepseek-chat", true, ThinkingMode::Standard),
            (false, "deepseek-chat", true, ThinkingMode::Thinking),
            (true, "deepseek-chat", false, ThinkingMode::Thinking),
            (true, "deepseek-v4-pro", true, ThinkingMode::Thinking),
        ] {
            let mut options = crate::api::chat::options::ChatRequestOptions {
                automatic_thinking: automatic,
                thinking_mode: ThinkingMode::Thinking,
                ..Default::default()
            };
            select_depth(&mut options, "deepseek", model, write);
            assert_eq!(options.thinking_mode, expected);
        }
    }

    #[test]
    fn interactive_topic_is_about_experiment_not_just_length() {
        for s in [
            "机器学习有哪些回归，详细的讲解下呢",
            "详细讲解杠杆原理",
            "教我理解等差数列",
            "学习一下冒泡排序",
            "导数与曲线的斜率之间的关系",
            "折扣对总价有什么影响",
        ] {
            assert!(benefits_from_demo(s), "{s}");
        }
        for s in [
            "一句话讲讲机器学习有哪些回归",
            "只用文字详细讲解杠杆原理",
            "不要生成网页，详细讲讲回归",
            "详细讲解一首七言绝句",
            "给我列出本周计划",
            "解释一下开会时间",
            "详细讲解一下函数，不需要交互页面",
            "压缩成一句话",
        ] {
            assert!(!benefits_from_demo(s), "{s}");
        }
    }
}
