//! Derive a public query from the subject, not the user's entire conversation.
use chrono::{Datelike, NaiveDate};
use regex::Regex;
use std::sync::LazyLock;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Lookup {
    Term {
        school: String,
        year: i32,
        season: &'static str,
    },
    Exam(i32),
    General(String),
    Current {
        subject: String,
        focus: String,
        year: i32,
    },
}
impl Lookup {
    /// Direct publications are read live. A page without the requested
    /// institution and year cannot resolve a turn.
    pub fn publications(&self) -> &'static [&'static str] {
        match self {
            Self::Exam(_) => &["https://yankao.neea.edu.cn/"],
            Self::Term {
                season: "寒假", ..
            } => &[
                "https://feng.ifeng.com/c/8yhBx4eEPEE",
                "https://m.scjybd.com/show-58-56945.html",
            ],
            _ => &[],
        }
    }
    pub fn public_index(&self) -> Option<String> {
        let query = self.query(0)?;
        let mut url = url::Url::parse("https://www.so.com/s").ok()?;
        url.query_pairs_mut().append_pair("q", &query);
        Some(url.to_string())
    }

    pub fn query(&self, round: usize) -> Option<String> {
        match (self, round) {
            (
                Self::Term {
                    school,
                    year,
                    season,
                },
                0,
            ) => Some(format!("{school} {year}年 学生{season} 时间")),
            (
                Self::Term {
                    school,
                    year,
                    season,
                },
                1,
            ) => Some(format!("{school} {year}{season}放假时间")),
            (
                Self::Term {
                    school,
                    year,
                    season,
                },
                2,
            ) => Some(format!("\"{school}\" \"{season}\" \"{year}年\"")),
            (Self::Exam(year), 0) => {
                Some(format!("{year}年全国硕士研究生招生考试 初试 时间 教育部"))
            }
            (Self::General(q), 0) => Some(q.clone()),
            (Self::Current { subject, focus, .. }, 0) => Some(format!("{subject} {focus}")),
            (Self::Current { subject, year, .. }, 1) => Some(format!("{subject} {year} 官方公告")),
            _ => None,
        }
    }
}
fn has(s: &str, words: &str) -> bool {
    words.split_ascii_whitespace().any(|w| s.contains(w))
}
pub(crate) fn offline(s: &str) -> bool {
    has(s,"不要联网 不用联网 禁止联网 别联网 不联网 不允许联网 无需联网 不要上网 不上网 别上网 不要搜索 别搜索 仅根据 只根据 只用附件 不要检索 离线回答")
}
static SCHOOL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"([\p{Han}]{2,18}?(?:大学|学院|中学|小学))").unwrap());
static YEAR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(20\d\d)(?:\s*[-—–至]\s*(20\d\d))?\s*(?:学年|年)?").unwrap());

fn school(s: &str) -> Option<String> {
    let mut found = SCHOOL.captures_iter(s);
    let mut raw = found.next()?.get(1)?.as_str();
    if found.next().is_some() {
        return None;
    }
    for prefix in [
        "请问",
        "请",
        "帮我",
        "给我",
        "告诉我",
        "查询一下",
        "查一下",
        "查询",
        "查查",
        "查下",
        "搜索",
        "搜一下",
        "看看",
        "我想知道",
        "想知道",
        "我是",
        "我在",
        "就读于",
        "今年",
        "明年",
        "关于",
    ] {
        raw = raw.strip_prefix(prefix).unwrap_or(raw);
    }
    if raw.chars().count() < 4 || has(raw, "我 你 学生 本人 我们 哪个 还是 账号 个人 密码")
    {
        return None;
    }
    Some(raw.to_owned())
}

// Extract a short public topic, never forward a previous message wholesale.
// The original question and classification criteria remain local to the chat.
fn current(s: &str, prior: &str, year: i32) -> Option<Lookup> {
    static TIME: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)最新|近期|最近|近来|新发布|新推出|现有|目前|当前|现阶段|如今|今年|刚发布|\b(latest|recent|current)\b").unwrap()
    });
    static TOPIC: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^([\p{Han}a-zA-Z0-9 +.-]{2,30}?)(?:的|有哪些|推出了|发布了|有哪几款|有哪几种|有哪些新|有)?(?:哪些|哪几款|哪几种|新款|新)?(产品|作品|车型|游戏|软件|机型|设备|新作|系列|版本|型号|专辑|电影|图书|著作|论文|标准|政策|赛事|公告|动态|进展|消息|服务|功能|项目|发布会|更新)").unwrap()
    });
    let clean = |t: &str| {
        !offline(t) && !crate::safety::contains_sensitive_content(t)
        && !has(t,"我 你的 咱 私人 个人 内部 客户 密码 账号 电话 身份证 联系方式 日程 提醒 文件 本地 附件 工作区 聊天 消息记录 订单 收件 计划 日记 待办 不要 别查 不用查 假设 举例 改写 翻译")
        && !t.contains(['\n','@','/','\\',':','：','`']) && t.chars().count()<=80
    };
    if !clean(s) {
        return None;
    }
    let time = TIME.find(s);
    let topic = |input: &str| {
        if !clean(input) {
            return None;
        }
        let input = TIME.replace_all(input, "");
        let input = input
            .trim()
            .trim_start_matches("请问")
            .trim_start_matches("关于")
            .trim_start_matches("那");
        let cap = TOPIC.captures(input)?;
        let name = cap[1].trim().trim_end_matches('的');
        if name.chars().count()<2 || has(name,"之前 上面 刚才 这些 那些 哪些 什么 这个 那个 这几 那几 有没有 怎么 如何 帮忙 给出 检查 整理 生成") {return None}
        Some(format!("{} {}", name, &cap[2]))
    };
    let (subject, focus) = if let Some(subject) = topic(s) {
        if time.is_none() && !has(s, "有哪些 哪些 哪几款 发布了 推出了") {
            return None;
        }
        let focus = format!("{} 官方", time.map_or("现有", |m| m.as_str()));
        (subject, focus)
    } else {
        let time = time?;
        if s.chars().count() > 25 {
            return None;
        }
        let rest = TIME.replace_all(s, "");
        static ELLIPSIS: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"^(?:那|这|其中|还有|它们|再说说|看看|的|是哪|哪|有|几|一|个|款|部|种|项|本|些|呢|吗|啊|呀|了|[ ，,])*$").unwrap()
        });
        if !ELLIPSIS.is_match(&rest) {
            return None;
        }
        (topic(prior)?, format!("{} 发布 官方", time.as_str()))
    };
    Some(Lookup::Current {
        subject,
        focus,
        year,
    })
}

pub(crate) fn detect(text: &str, previous: Option<&str>, now: NaiveDate) -> Option<Lookup> {
    let s = text.trim().trim_end_matches(['。', '?', '？', '!', '！']);
    if s.is_empty() || s.chars().count()>100 || offline(s) || crate::safety::contains_sensitive_content(s)
        || s.contains(['\n','@','\\','/','“','”','「','」','\x60'])
        || has(s,"不要查 别查 记住 记忆 工作区 工作空间 文件 附件 本地 我家 我校内 学号 联系方式 身份证 手机号 我的日程 提醒我 提醒下 帮我安排 帮我规划 写一 起草 改写 续写 编写 润色 翻译 举例 例子 假设 如果 模拟 用例 接口 报错 为什么 解释一下 给个建议 加入待办 生成一 代码 截图")
    {return None;}
    let prior = previous
        .filter(|p| !offline(p) && !crate::safety::contains_sensitive_content(p))
        .unwrap_or("");
    let asks=has(s,"什么时候 几号 几月 哪天 哪一天 哪日 哪个月 多久 几天 放几 时间 日期 安排 通知 何时 啥时 多少 是否 到底 现在 今天 今年 明年 明天 这周 最近 最新 目前 还剩 告诉 查 搜 核对 呢");
    let follow = has(s, "报到 返校 注册 上课 开学 行课 还剩 放几天")
        && !has(s, "寒假 暑假")
        && school(s).is_none();
    let season = if s.contains("寒假") {
        Some("寒假")
    } else if s.contains("暑假") {
        Some("暑假")
    } else if follow {
        ["寒假", "暑假"].into_iter().find(|t| prior.contains(t))
    } else {
        None
    };
    if let Some(season) = season {
        if !asks || has(s,"寒假作业 暑假作业 寒假计划 暑假计划 旅游 实习 招生简章 交流项目 冬令营 夏令营 留校") || s.contains("寒假")&&s.contains("暑假"){return None;}
        let school = school(s).or_else(|| school(prior))?;
        let explicit = YEAR
            .captures(s)
            .or_else(|| follow.then(|| YEAR.captures(prior)).flatten());
        let year = if let Some(y) = explicit {
            y.get(2).or_else(|| y.get(1))?.as_str().parse().ok()?
        } else if s.contains("明年") {
            now.year() + 1
        } else if s.contains("去年") {
            now.year() - 1
        } else {
            now.year() + i32::from(now.month() >= 9)
        };
        return Some(Lookup::Term {
            school,
            year,
            season,
        });
    }
    if asks
        && has(s, "考研 硕士研究生招生考试 硕士研究生考试 研考")
        && has(s, "初试 统考")
        && !has(s, "复试 报名 成绩")
    {
        let year = YEAR
            .captures(s)
            .and_then(|c| c[1].parse().ok())
            .unwrap_or(now.year() + i32::from(now.month() > 2));
        return Some(Lookup::Exam(year));
    }
    let s = s
        .trim_start_matches("请")
        .trim_start_matches("帮我")
        .trim_start_matches("告诉我")
        .trim_start_matches("查询一下");
    let dynamic=has(s,"天气 降雨 会下雨 气温 空气质量 台风路径 油价 金价 汇率 票价 门票 开放时间 营业时间 闭馆时间 比分 票房 排名 分数线 政策 新闻 放假调休 法定节假日 报名时间 报名截止 考试时间 考试日期 截止日期 成绩公布 售票时间 停运 赛事 开幕式 发布会 校历");
    let org=has(s,"大学 学院 学校 博物馆 科技馆 美术馆 图书馆 景区 教育部 考试院 公交 地铁 政府 大使馆 考试 竞赛");
    if (asks || s.ends_with('吗') || has(s, "天气 票价 多少 考试时间"))
        && (dynamic
            || org
                && has(
                    s,
                    "开门 闭馆 开放 预约 截止 报名 开学 放假 初试 复试 公布 何时",
                ))
        && !has(
            s,
            "我 你的 个人 账号 订单 手机 邮箱 日记 偏好 表格 计划书 申请书 怎么写",
        )
    {
        return Some(Lookup::General(s.to_owned()));
    }
    current(s, prior, now.year())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn lookup(s: &str, p: Option<&str>) -> Option<Lookup> {
        detect(s, p, NaiveDate::from_ymd_opt(2026, 12, 20).unwrap())
    }
    #[test]
    fn resolves_the_institution_year_and_followups_without_user_identity() {
        let raw = "我是成都信息工程大学的学生，告诉我寒假的起止时间";
        let plan = lookup(raw, None).unwrap();
        assert_eq!(
            plan.query(0).unwrap(),
            "成都信息工程大学 2027年 学生寒假 时间"
        );
        assert_eq!(
            lookup("那我什么时候返校报到，哪天开始上课？", Some(raw)),
            Some(plan)
        );
        assert_eq!(
            lookup("电子科技大学2026年寒假几号开始", None)
                .unwrap()
                .query(0)
                .unwrap(),
            "电子科技大学 2026年 学生寒假 时间"
        );
        assert!(lookup("四川大学2025—2026学年暑假多少天", None)
            .unwrap()
            .query(0)
            .unwrap()
            .contains("2026年"));
        assert!(lookup("2027年全国硕士研究生招生考试初试是几号？", None).is_some());
        for q in [
            "成都今天会下雨吗？",
            "成都博物馆周一开放吗？",
            "今年国庆放假调休安排",
            "今年的高考分数线什么时候公布？",
        ] {
            assert!(lookup(q, None).is_some(), "{q}")
        }
        for q in [
            "今天能陪我聊聊吗",
            "我正在写寒假作业",
            "我今天的日程是什么",
            "请按附件总结考试时间",
            "别联网，告诉我天气",
            "帮我把之前的计划写成文件",
            "不要查询成都大学寒假时间",
            "写一句关于大学寒假的文案",
        ] {
            assert!(lookup(q, None).is_none(), "{q}")
        }
    }
}
