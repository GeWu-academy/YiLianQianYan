//! Explicit requests for a real day-plan entry, separate from a chat checklist.
use chrono::NaiveDate;
use regex::Regex;
use std::sync::LazyLock;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AgendaIntent {
    pub title: String,
    pub date: String,
    pub reminders: Vec<u16>,
}

static ADD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?:添加|增加|新增|加入|加进|新建|创建|安排|放入|列入|记录|记入|记|写入|放到|设为|设置|加上|加)",
        r"\s*(?:一下|一?[个条项])?\s*(?:到|进|为|在)?的?(?:我的)?\s*",
        r"(?:日程(?:表)?|待办(?:事项|事)?(?:清单)?)(?:上面|里面|里|上|中)?(?:去)?"
    ))
    .unwrap()
});
static DAY_PART: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^((?:凌晨|早上|上午|中午|下午|傍晚|晚上)(?:\s*(?:或者?|和|、|或是)\s*(?:凌晨|早上|上午|中午|下午|傍晚|晚上))?)").unwrap()
});
static REMIND: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:并|再|还)?(?:分别|各)?(?:帮我|给我|设置|添加|加个)?提醒(?:一下|下|一次|我)*")
        .unwrap()
});
static TIME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?:并|再|和|与|及|还有|、)?(?:在|于|到)?\s*",
        r"(凌晨|上午|早上|中午|下午|傍晚|晚上)?\s*",
        r"([0-9零〇一二两三四五六七八九十]+)",
        r"(?:[:：]([0-9]{2})|(?:点|时)(半|一刻|三刻|[0-9零〇一二两三四五六七八九十]+分?)?)"
    ))
    .unwrap()
});
static COMPLETE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"把([^，。；,;]+?)(?:均|都|全部)?完成(?:一下|下)?").unwrap());
static NOTE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:请|麻烦)?(?:帮我|给我)?(?:记一下|记下来|记下|记个事|记录一下)[\s，,：:]*")
        .unwrap()
});
static EVENT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:我|我们)?(?:要|需要|有|去|得|参加)?(?:考|交|提交|开会|答辩|检查|复习|自检|还书|取|上课|面试|出差|复诊|培训)|考试|开会|会议|答辩|截止|面试|比赛|预约|体检|讲座|开学|汇报|出发|返校").unwrap()
});
static UNSET_TIME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"[，,、\s]*(?:具体|准确)?(?:时间|时刻|几点)(?:还|暂时|暂)?(?:不确定|没确定|未定|待定|待确认|不清楚|不知道|没定)[。！!]*$"
).unwrap()
});
static DATE_ONLY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"^(?:(?:我)?(?:只知道|只有|仅有|只确定)(?:日期|哪天|日子)[，,、\s]*)?",
        r"(?:(?:(?:具体|准确)?(?:时间|时刻|几点)(?:还|暂时|暂)?(?:不确定|没确定|未定|待定|待确认|不清楚|不知道|没定)|不确定几点|不知道几点|(?:暂时|先)?不设(?:时间|提醒))[，,、\s]*)?",
        r"(?:(?:就|先)?(?:只|仅)?(?:按|记|记下|保存)(?:个)?日期(?:就行|即可|吧)?)?[。！!]*$"
    )).unwrap()
});
pub(crate) fn date_only_answer(text: &str) -> bool {
    let text = text.trim();
    text.chars().any(char::is_alphabetic) && DATE_ONLY.is_match(text)
}

static ABSOLUTE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:(\d{4})\s*[年/-]\s*)?([0-9]{1,2})\s*[月/-]\s*([0-9]{1,2})(?:\s*[日号])?")
        .unwrap()
});
static WEEKDAY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(下下|下|本|这)?(?:个)?(?:周|星期|礼拜)\s*([1-7一二三四五六日天])").unwrap()
});
static UNSUPPORTED_DATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"昨天|前天|大后天|每周|每天|每月|每个|上(?:个)?(?:周|星期|礼拜)|下月|个月|分钟后|小时后|每星期|每礼拜").unwrap()
});

// Resolve each date relative to its own user turn, never the model's clock.
fn take_date(body: &mut String, today: NaiveDate) -> Option<Option<NaiveDate>> {
    use chrono::{Datelike, Days};
    let mut date = None;
    if UNSUPPORTED_DATE.is_match(body) {
        return None;
    }
    for (offset, label) in ["今天", "明天", "后天"].into_iter().enumerate() {
        if body.contains(label) {
            if date.is_some() {
                return None;
            }
            date = Some(today.checked_add_days(Days::new(offset as u64))?);
            *body = body.replace(label, "");
        }
    }
    if let Some(c) = ABSOLUTE.captures(body) {
        let span = c.get(0)?.range();
        if date.is_some()
            || body[..span.start].ends_with(|x: char| x.is_ascii_digit())
            || body[span.end..].starts_with(|x: char| x.is_ascii_digit())
        {
            return None;
        }
        let month = c[2].parse().ok()?;
        let day = c[3].parse().ok()?;
        let year = match c.get(1) {
            Some(y) => y.as_str().parse().ok()?,
            None => today.year() + i32::from(today.month() > month + 6),
        };
        date = Some(NaiveDate::from_ymd_opt(year, month, day)?);
        body.replace_range(span, "");
    }
    if let Some(c) = WEEKDAY.captures(body) {
        let span = c.get(0)?.range();
        if c[2].starts_with(|x: char| x.is_ascii_digit())
            && body[span.end..].starts_with(|x: char| x.is_ascii_digit())
        {
            return None;
        }
        let day = match &c[2] {
            "日" | "天" => 6,
            s => i64::from(number(s)?) - 1,
        };
        let delta = day - i64::from(today.weekday().num_days_from_monday());
        let week = c.get(1).map(|v| v.as_str());
        let shift = match week {
            Some("下下") => delta + 14,
            Some("下") => delta + 7,
            None if delta < 0 => delta + 7,
            _ => delta,
        };
        let resolved = today.checked_add_signed(chrono::Duration::days(shift))?;
        if let Some(d) = date {
            if d.weekday() != resolved.weekday() || (week.is_some() && d != resolved) {
                return None;
            }
        } else {
            date = Some(resolved);
        }
        body.replace_range(span, "");
        *body = body.replace("（）", "").replace("()", "");
    }
    if ABSOLUTE.is_match(body)
        || WEEKDAY.is_match(body)
        || [
            "星期",
            "礼拜",
            "本周",
            "下周",
            "这周",
            "下个周",
            "周八",
            "周0",
            "周末",
            "月份",
            "月初",
            "月底",
        ]
        .iter()
        .any(|v| body.contains(v))
    {
        return None;
    }
    if date.is_some_and(|d| d < today) {
        return None;
    }
    Some(date)
}

fn number(word: &str) -> Option<u16> {
    let digit = |s: &str| {
        let mut chars = s.chars();
        let ch = chars.next()?;
        if chars.next().is_some() {
            return None;
        }
        "零一二三四五六七八九"
            .chars()
            .position(|c| c == ch)
            .map(|n| n as u16)
    };
    let normalized = word.replace('两', "二").replace('〇', "零");
    if let Some((tens, units)) = normalized.split_once('十') {
        let tens = if tens.is_empty() { 1 } else { digit(tens)? };
        let units = if units.is_empty() { 0 } else { digit(units)? };
        Some(10 * tens + units)
    } else {
        word.parse()
            .ok()
            .or_else(|| digit(normalized.trim_start_matches('零')))
            .or_else(|| digit(&normalized))
    }
}

fn clock(c: regex::Captures<'_>) -> Option<u16> {
    let hour = number(&c[2])?;
    let minute = match c.get(3).or_else(|| c.get(4)).map(|m| m.as_str()) {
        None => 0,
        Some("半") => 30,
        Some("一刻") => 15,
        Some("三刻") => 45,
        Some(v) => number(v.trim_end_matches('分'))?,
    };
    let hour = match c.get(1).map(|m| m.as_str()) {
        Some("中午") if (1..=2).contains(&hour) => hour + 12,
        Some("下午" | "傍晚" | "晚上") if (1..=11).contains(&hour) => hour + 12,
        Some("凌晨" | "早上" | "上午") if hour > 12 => return None,
        _ => hour,
    };
    if hour > 23 || minute > 59 {
        return None;
    }
    Some(hour * 60 + minute)
}

// These phrases point back to the previous subject. They never name an event.
fn continuation(title: &str) -> bool {
    static REF: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"^(?:(?:同时|顺便|顺手|另外|也|再|并且|并|还|一并|同步|一起|帮我|请|麻烦|把|将|给我|这个|这件事|这条|它|刚才的|刚刚的|上一条|上面这条|该事项|这件事情|这项|上述内容|这条记录|这个安排|这场考试|当天|那天的?|当日|这天|一下|去|吧)[\s，,、]*)+$"
    ).unwrap()
    });
    title.is_empty() || REF.is_match(title)
}

// The user's own previous message may contain a pasted schedule row followed
// by a conversational paraphrase. Preserve a single event, never use assistant
// prose or treat an interval's endpoints as two requested alarms.
fn prior_event(line: &str, day: NaiveDate) -> Option<AgendaIntent> {
    static SPAN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"([0-9]{1,2})[:：]([0-9]{2})\s*(?:~|～|—|–|-|至|到)\s*([0-9]{1,2})[:：]([0-9]{2})",
        )
        .unwrap()
    });
    if line.contains(['?', '？'])
        || [
            "不要",
            "别记",
            "取消",
            "不加",
            "不记",
            "举例",
            "假设",
            "如果",
            "示例",
            "测试用例",
            "怎么",
            "如何",
            "不是",
            "改到",
            "改为",
            "不要保存",
        ]
        .iter()
        .any(|s| line.contains(s))
    {
        return None;
    }
    let mut lines = line.lines().map(str::trim).filter(|s| !s.is_empty());
    let first = lines.next()?;
    let rest = lines.collect::<Vec<_>>();
    if rest.len() > 1
        || rest
            .first()
            .is_some_and(|s| !NOTE.is_match(s) && !s.starts_with("记住"))
    {
        return None;
    }
    let mut raw = NOTE
        .replace(first, "")
        .trim_start_matches("记住")
        .trim_start_matches(['，', ',', ' '])
        .to_owned();
    let date = take_date(&mut raw, day)??;
    if let Some(note) = rest.first() {
        let mut check = note.to_string();
        if ABSOLUTE.is_match(note)
            || WEEKDAY.is_match(note)
            || ["今天", "明天", "后天"].iter().any(|s| note.contains(s))
        {
            if take_date(&mut check, day)?? != date {
                return None;
            }
        }
        if TIME.is_match(note) && !first.contains(SPAN.find(note)?.as_str()) {
            return None;
        }
    }
    let clean = |s: &str| {
        s.trim_matches(|c: char| c.is_whitespace() || "：:，,。；;·|".contains(c))
            .to_owned()
    };
    let title = if let Some(span) = SPAN.captures(&raw) {
        if SPAN.find_iter(&raw).count() != 1 {
            return None;
        }
        let (h, m, eh, em) = (
            span[1].parse::<u16>().ok()?,
            span[2].parse::<u16>().ok()?,
            span[3].parse::<u16>().ok()?,
            span[4].parse::<u16>().ok()?,
        );
        if h > 23 || m > 59 || eh > 23 || em > 59 || h * 60 + m >= eh * 60 + em {
            return None;
        }
        let full = span.get(0)?;
        let left = clean(&raw[..full.start()]).replace('\t', "");
        let right = clean(&raw[full.end()..]).replace('\t', " · ");
        if left.is_empty() && right.is_empty() {
            return None;
        }
        let mut parts = vec![left, format!("{h:02}:{m:02}–{eh:02}:{em:02}"), right];
        parts.retain(|s| !s.is_empty());
        parts.join(" · ")
    } else {
        if !rest.is_empty()
            || (!NOTE.is_match(first) && !first.starts_with("记住"))
            || raw.contains('\t')
        {
            return None;
        }
        let subject = clean(&raw);
        if ![
            "开会", "会议", "考试", "面试", "参加", "答辩", "提交", "预约", "报到", "出发", "截止",
            "上课", "评审", "取件", "培训", "出差", "讲座", "交付", "演出", "比赛",
        ]
        .iter()
        .any(|s| subject.contains(s))
        {
            return None;
        }
        subject
    };
    if continuation(&title) || title.chars().count() > 500 {
        return None;
    }
    Some(AgendaIntent {
        title,
        date: date.to_string(),
        reminders: vec![],
    })
}

fn parse(text: &str, previous: Option<AgendaIntent>, today: NaiveDate) -> Option<AgendaIntent> {
    parse_entry(text, previous, today, false)
}

fn parse_entry(
    text: &str,
    previous: Option<AgendaIntent>,
    today: NaiveDate,
    require_date: bool,
) -> Option<AgendaIntent> {
    let text = text.trim();
    let has = |terms: &str| {
        terms
            .split_ascii_whitespace()
            .any(|term| text.contains(term))
    };
    if date_only_answer(text) {
        return previous.filter(|task| task.reminders.is_empty());
    }
    let note = NOTE.is_match(text);
    if !note && !has("日程 待办 今日计划 提醒") && previous.is_none() {
        return None;
    }
    if has("不要 不用 别 先不 无需 不需要 不想 取消 删除 移除 停止 禁止 暂不 不必 无法 不能")
        || has("举个例子 假设 想知道 不要真的 没加 没写 未添加 不会自动 讨论 如果 假如 怎么 如何 为什么 吗 是否 能否 反馈 示例 举例 测试用例 引用 用户说 我说 上次 刚才说 之前 原话 失败 没有 记录显示")
        || has("历史 以前 已经 已添加 已加入 收到提醒 提醒功能 提醒设置 提醒色")
        || has("本轮 进度快照 任务进度 对话清单 进度清单 write_todos 工作空间 工作区 写入文件 写进文件 保存到文件")
        || text.contains(['?','？','“','”','「','」','"','\n'])
        || has("长期记忆 长期档案 记入档案 不加 不记 先别 暂缓") {
        return None;
    }
    let mut body = NOTE
        .replace(text, "")
        .replace("给今天", "今天")
        .replace("给明天", "明天")
        .replace("给后天", "后天")
        .replace("今晚", "今天晚上")
        .replace("明晚", "明天晚上")
        .replace("今早", "今天早上")
        .replace("明早", "明天早上")
        .replace("明日", "明天")
        .replace("今日计划", "待办")
        .replace("今日", "今天");
    let date = take_date(&mut body, today)?.map(|d| d.to_string());
    if require_date && date.is_none() {
        return None;
    }
    let explicit = ADD.is_match(&body);
    let add = explicit
        || (note
            && date.is_some()
            && EVENT.is_match(body.trim_start_matches([' ', '，', ',', '：', ':'])));
    if note && (!add || has("考虑 查询方法 如何 举例 偏好 喜欢 我习惯 资料 攻略 是什么"))
    {
        return None;
    }
    if let Some((event, ending)) = body.rsplit_once(['，', ',', '。', '；', ';']) {
        if date_only_answer(ending) {
            body = event.to_owned();
        }
    }
    let body = UNSET_TIME.replace(&body, "");
    let remind = REMIND.is_match(&body);
    let mut times = TIME
        .captures_iter(&body)
        .map(clock)
        .collect::<Option<Vec<_>>>()?;
    if times.len() > 1 && body.contains('或') {
        return None;
    }
    times.sort_unstable();
    times.dedup();
    if !add && !remind && (times.is_empty() || previous.is_none()) {
        return None;
    }
    // Strip full time spans before the optional locative suffix in ADD can
    // consume the first character of a day period.
    let body = TIME.replace_all(&body, "");
    let body = ADD.replace_all(&body, |caps: &regex::Captures<'_>| {
        let command = caps.get(0).unwrap();
        if command.as_str().ends_with('上') && body[command.end()..].starts_with('午') {
            "上"
        } else {
            ""
        }
    });
    let body = REMIND.replace_all(&body, "");
    let body = COMPLETE.replace_all(&body, "完成$1");
    let mut title =
        body.trim_matches(|c: char| c.is_whitespace() || " ，,。!！：:；;、".contains(c));
    for prefix in [
        "请",
        "我想",
        "麻烦",
        "再",
        "帮我",
        "给我",
        "把",
        "白天",
        "我需要",
        "需要",
        "我要",
        "要",
        "标题为",
    ] {
        title = title
            .trim_start_matches(prefix)
            .trim_start_matches([' ', '，', ',', '：', ':']);
    }
    title = title.trim_end_matches(['啊', '呀', '吧', '呢', '，', ',', '。', '！', '!', ' ']);
    // Keep flexible periods as part of the visible task. They are not clock
    // reminders, and they must never allocate or move blocks on the timeline.
    // Preserve a newly supplied subject, but never store a connective as its prefix.
    if explicit {
        if let Some((prefix, subject)) = title.split_once(['，', ',', '：', ':']) {
            if continuation(prefix.trim()) && !subject.trim().is_empty() {
                title = subject.trim();
            }
        }
        title = title
            .trim_start_matches("同时")
            .trim_start_matches("顺便")
            .trim_start_matches([' ', '，', ',', '：', ':']);
    }
    let period = DAY_PART.find(title).map(|m| m.as_str());
    if let Some(prefix) = period {
        title = title[prefix.len()..].trim_start_matches([' ', '，', ',', '：', ':']);
        for word in ["我需要", "需要", "我要", "要"] {
            title = title.trim_start_matches(word).trim_start();
        }
        if title.is_empty() {
            return None;
        }
    }
    if continuation(title) {
        let mut base = previous?;
        if let Some(date) = date {
            base.date = date;
        }
        if !times.is_empty() {
            base.reminders = times;
        }
        return Some(base);
    }
    if !add
        && ((times.is_empty() && date.is_none())
            || !has("提醒我 提醒一下 提醒下 给我提醒 帮我提醒 设置提醒 添加提醒 提醒去"))
    {
        return None;
    }
    let title = title.replace("自检一下", "自检").replace("自检下", "自检");
    Some(AgendaIntent {
        title: if let Some(period) = period {
            format!("{period} · {title}")
        } else {
            title
        },
        date: date.unwrap_or_else(|| today.to_string()),
        reminders: times,
    })
}

/// Recognize intent independently of whether we already know the date or object.
/// The ordinary parser still validates the actual fields before a write.
pub(crate) fn requested_entry(text: &str) -> bool {
    if text.contains(['?', '？'])
        || !super::tool_intent::directive(text)
        || [
            "取消",
            "删除",
            "移除",
            "停止",
            "暂不",
            "不必",
            "不加",
            "不记",
            "没有",
            "示例",
            "假设",
            "假如",
            "如果",
            "引用",
            "原话",
            "用户说",
            "记录显示",
            "已加入",
            "已添加",
        ]
        .iter()
        .any(|word| text.contains(word))
    {
        return false;
    }
    let mut quoted = None;
    let mut visible = String::new();
    for c in text.chars() {
        if let Some(end) = quoted {
            if end == c {
                quoted = None;
                visible.push('。');
            }
            continue;
        }
        quoted = match c {
            '“' => Some('”'),
            '「' => Some('」'),
            '"' | '`' => Some(c),
            _ => {
                visible.push(c);
                None
            }
        };
    }
    let visible = visible.replace("今日计划", "待办");
    ADD.is_match(&visible)
        || (REMIND.is_match(&visible)
            && [
                "提醒我",
                "提醒一下",
                "帮我提醒",
                "设置提醒",
                "添加提醒",
                "提醒去",
            ]
            .iter()
            .any(|term| visible.contains(term)))
}

/// A composite command cannot inherit a date, default to today, or borrow
/// the subject of an unrelated user turn.
pub(crate) fn explicit_entry(text: &str, day: NaiveDate) -> Option<AgendaIntent> {
    if !requested_entry(text) || text.contains(['`', '“', '”', '「', '」', '"']) {
        return None;
    }
    let entry = parse_entry(text, None, day, true)?;
    if continuation(&entry.title) || entry.title.chars().count() > 500 {
        return None;
    }
    Some(entry)
}

/// A command ending at the punctuation can take its object in the next clause.
pub(crate) fn entry_command_only(text: &str) -> bool {
    let normalized = text.replace("今日计划", "待办");
    ADD.is_match(&normalized) && continuation(ADD.replace(&normalized, "").trim())
}

pub(crate) fn may_schedule(text: &str) -> bool {
    is_note(text)
        || text.contains("日程")
        || text.contains("待办")
        || text.contains("今日计划")
        || text.contains("提醒")
        || TIME.is_match(text)
        || date_only_answer(text)
}

pub(crate) fn is_note(text: &str) -> bool {
    NOTE.is_match(text.trim())
}

pub(crate) fn dated_note(text: &str) -> bool {
    is_note(text)
        && (WEEKDAY.is_match(text)
            || ABSOLUTE.is_match(text)
            || ["今天", "明天", "后天", "今晚", "明早", "明晚"]
                .iter()
                .any(|s| text.contains(s)))
}

/// Apply the user's reply to the named subject, never to a different task.
pub(crate) fn with_answer(
    base: AgendaIntent,
    answer: &str,
    day: NaiveDate,
) -> Option<AgendaIntent> {
    let chosen = parse(answer, Some(base.clone()), day)?;
    if chosen.title != base.title
        || chosen.date != base.date
        || (chosen.reminders.is_empty() && !date_only_answer(answer))
    {
        return None;
    }
    Some(chosen)
}

#[cfg(test)]
pub(crate) fn agenda_intent(
    text: &str,
    history: &[&str],
    today: NaiveDate,
) -> Option<AgendaIntent> {
    // A change of topic clears the referent. Never search older, unrelated turns.
    dated_intent(text, history.iter().map(|line| (*line, today)), today)
}

pub(crate) fn dated_intent<'a>(
    text: &str,
    history: impl Iterator<Item = (&'a str, NaiveDate)>,
    today: NaiveDate,
) -> Option<AgendaIntent> {
    let mut lines = history.peekable();
    let mut previous = None;
    while let Some((line, day)) = lines.next() {
        previous = parse(line, previous, day);
        // An informational sentence becomes actionable only when the very
        // next user turn explicitly asks to put it on the list.
        let next = lines.peek().map_or(text, |(s, _)| *s);
        if ADD.is_match(next)
            && !ADD.is_match(line)
            && !REMIND.is_match(line)
            && (previous.is_none() || line.contains(':') || line.contains('：'))
        {
            if let Some(event) = prior_event(line, day) {
                previous = Some(event);
                continue;
            }
        }
        if previous.is_none() && ADD.is_match(next) && !NOTE.is_match(line) && !ADD.is_match(line) {
            let subject = line
                .trim()
                .trim_start_matches("记住")
                .trim_start_matches(['，', ',', ' ']);
            previous = parse(&format!("记一下，{subject}"), None, day);
        }
    }
    let task = parse(text, previous, today)?;
    (task.date >= today.to_string()).then_some(task)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TASK: &str = "加个日程，今天白天需要自检下工程实践，并把所有任务均完成下";
    const REMINDERS: &str = "上午10点和下午3点各提醒下";
    const CONFIRM: &str = "加入到待办事上面去啊";
    fn today() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, 31).unwrap()
    }

    #[test]
    fn dated_note_and_date_only_replies_keep_the_subject_without_an_invented_time() {
        let sun = NaiveDate::from_ymd_opt(2026, 12, 20).unwrap();
        let note = "记一下，下周3考计算机网络";
        let add = "记到待办事项去";
        let later = "只知道日期，时间不确定";
        assert!(is_note(note) && dated_note(note) && may_schedule(later));
        let mut entry = AgendaIntent {
            title: "考计算机网络".into(),
            date: "2026-12-23".into(),
            reminders: vec![],
        };
        assert_eq!(agenda_intent(note, &[], sun), Some(entry.clone()));
        assert_eq!(with_answer(entry.clone(), later, sun), Some(entry.clone()));
        assert!(with_answer(entry.clone(), "不加了", sun).is_none());
        assert!(with_answer(entry.clone(), "明天上午八点", sun).is_none());
        assert_eq!(agenda_intent(add, &[note], sun), Some(entry.clone()));
        assert_eq!(agenda_intent(later, &[note, add], sun), Some(entry.clone()));
        entry.reminders.push(540);
        assert_eq!(
            agenda_intent("当天上午九点提醒我", &[note, add, later], sun),
            Some(entry)
        );
        assert!(agenda_intent(later, &[], sun).is_none());
        assert!(agenda_intent(later, &[note, "换个话题"], sun).is_none());
    }

    #[test]
    fn pauses_across_midnight_do_not_shift_a_weekday_or_turn_a_reference_into_a_title() {
        let sun = NaiveDate::from_ymd_opt(2026, 12, 20).unwrap();
        let mon = sun.succ_opt().unwrap();
        let note = "记一下，下周3考计算机网络";
        let add = "记到待办事项去";
        assert_eq!(
            dated_intent(add, [(note, sun)].into_iter(), mon)
                .unwrap()
                .date,
            "2026-12-23"
        );
        assert_eq!(
            dated_intent(
                "只知道日期，时间不确定",
                [(note, sun), (add, mon)].into_iter(),
                mon
            )
            .unwrap()
            .date,
            "2026-12-23"
        );
        assert_eq!(agenda_intent(note, &[], mon).unwrap().date, "2026-12-30");
        assert!(agenda_intent("当天上午九点提醒我", &[], mon).is_none());
        assert!(agenda_intent("记一下，下周三交报告，时间不确定", &[], mon)
            .unwrap()
            .reminders
            .is_empty());
        assert_eq!(
            agenda_intent("记到待办去", &["下周三上午开会"], mon)
                .unwrap()
                .title,
            "上午 · 开会"
        );
        assert!(agenda_intent("只知道日期，时间不确定", &["下周三上午开会"], mon).is_none());
        assert!(agenda_intent("明天交卷", &[], mon).is_none());
        assert!(agenda_intent("记一下，明天考试成绩查询方法", &[], mon).is_none());
        assert!(agenda_intent("添加待办，明天下午三点或五点开会", &[], mon).is_none());
        assert!(agenda_intent("记一下，下周三考虑换手机", &[], mon).is_none());
        assert!(
            agenda_intent("记一下，明天考试时间还没定", &[], mon)
                .unwrap()
                .title
                == "考试"
        );
    }

    #[test]
    fn calendar_dates_and_weekdays_share_the_same_deadline_rules() {
        let fri = NaiveDate::from_ymd_opt(2026, 12, 18).unwrap();
        for msg in [
            "新增待办，下周三交报告",
            "添加待办 下星期三交报告",
            "记录到待办里，下礼拜3交报告",
            "把12月23日（周三）交报告加入待办",
            "记一下，12月23号交报告",
            "添加待办，2026-12-23 交报告",
            "帮我记一下，下周3交报告，时间待定",
        ] {
            let task = agenda_intent(msg, &[], fri).expect(msg);
            assert_eq!(task.title, "交报告", "{msg}");
            assert_eq!(task.date, "2026-12-23", "{msg}");
            assert!(task.reminders.is_empty());
        }
        for (msg, date) in [
            ("添加待办，本周日读书", "2027-01-03"),
            ("加个日程，下周1归还钥匙", "2027-01-04"),
            ("添加待办，1月3日取快递", "2027-01-03"),
            ("提醒我星期六取快递", "2027-01-02"),
        ] {
            assert_eq!(agenda_intent(msg, &[], today()).expect(msg).date, date);
        }
        assert_eq!(
            agenda_intent("下周五早上十点提醒我开会", &[], fri)
                .unwrap()
                .reminders,
            vec![600]
        );
        for msg in [
            "记一下，我喜欢简短回答",
            "记一下，明天的天气怎么样？",
            "记一下，周三是我的休息日",
            "加入待办，下周八考试",
            "下周一和下周二提醒我读书",
            "明天或后天添加待办交报告",
            "添加待办 2026-02-29 考试",
            "添加待办，12月23日（周四）考试",
            "每周三提醒我开会",
            "不要把下周三考试加到待办",
            "记一下，下周三考试，不要加到待办",
            "添加待办 12月31日到1月2日考试",
            "添加待办 下周考试",
            "给我举例怎么把下周三记到待办里",
        ] {
            assert!(agenda_intent(msg, &[], fri).is_none(), "{msg}");
        }
    }

    #[test]
    fn keeps_one_subject_and_resolves_two_times() {
        let mut first = agenda_intent(TASK, &[], today()).unwrap();
        assert_eq!(first.title, "自检工程实践，并完成所有任务");
        assert_eq!(first.date, "2026-12-31");
        assert!(first.reminders.is_empty());
        first.reminders = vec![600, 900];
        assert_eq!(
            agenda_intent(REMINDERS, &[TASK], today()),
            Some(first.clone())
        );
        assert_eq!(
            agenda_intent(CONFIRM, &[TASK, REMINDERS], today()),
            Some(first)
        );
    }

    #[test]
    fn flexible_times_stay_flexible_and_followups_keep_the_same_task() {
        for action in [
            "加个日程",
            "给今天新建一条待办",
            "加入今日计划",
            "添加一个待办事项",
        ] {
            for window in ["下午", "晚上", "下午或晚上", "上午或者下午"] {
                let msg = format!("{action}，今天{window}需要检查设备");
                let task = agenda_intent(&msg, &[], today()).unwrap();
                assert_eq!(task.title, format!("{window} · 检查设备"));
                assert!(task.reminders.is_empty());
                let later = agenda_intent("下午三点再提醒我", &[&msg], today()).unwrap();
                assert_eq!(later.title, task.title);
                assert_eq!(later.reminders, vec![900]);
            }
        }
        for (text, title) in [
            ("给明天新建一条待办：归还图书", "归还图书"),
            ("提醒我明天取快递", "取快递"),
            ("把改稿放到明天的待办里", "改稿"),
        ] {
            let task = agenda_intent(text, &[], today()).unwrap();
            assert_eq!(task.title, title);
            assert_eq!(task.date, "2027-01-01");
            assert!(task.reminders.is_empty());
        }
    }

    #[test]
    fn one_turn_and_followup_dates() {
        let one = "明天下午三点和上午十点、10:00 各提醒我提交报告";
        let mut task = agenda_intent(one, &[], today()).unwrap();
        assert_eq!(task.date, "2027-01-01");
        assert_eq!(task.title, "提交报告");
        assert_eq!(task.reminders, vec![600, 900]);
        task.reminders = vec![570, 935];
        assert_eq!(
            agenda_intent("上午九点半与15:35提醒我", &[one], today()),
            Some(task)
        );
    }

    #[test]
    fn followup_uses_one_event_and_keeps_its_interval_and_place() {
        let original="习近平新时代中国特色社会主义思想概论\t期末考试\t2027-01-11\t14:30~16:30\tH4404\n记一下，习概在1月11号下午考试，地点在h4404";
        let later = "同时记到待办事项去";
        let day = NaiveDate::from_ymd_opt(2026, 12, 22).unwrap();
        for follow in [
            later,
            "也加到待办",
            "把这条也加入待办事项",
            "顺便帮我加入日程",
        ] {
            let x = agenda_intent(follow, &[original], day).unwrap();
            assert_eq!(
                x.title,
                "习近平新时代中国特色社会主义思想概论期末考试 · 14:30–16:30 · H4404"
            );
            assert_eq!(x.date, "2027-01-11");
            assert!(x.reminders.is_empty());
            assert!(agenda_intent(follow, &[], day).is_none());
            assert!(agenda_intent(follow, &[original, "换个话题"], day).is_none());
        }
        let other = "研发例会\t2027-03-02\t09:10–10:20\tA12";
        assert_eq!(
            agenda_intent(later, &[other], day).unwrap().title,
            "研发例会 · 09:10–10:20 · A12"
        );
        assert!(agenda_intent(later, &[&format!("{original}\n{other}")], day).is_none());
        assert!(agenda_intent(
            later,
            &["约谈 2027-02-25 09:00~10:00\n记一下，2月26号约谈"],
            day
        )
        .is_none());
        let new_task = agenda_intent("同时记到待办事项去，明天买书", &[original], day).unwrap();
        assert_eq!(new_task.date, "2026-12-23");
        assert_eq!(new_task.title, "买书");
    }

    #[test]
    fn no_writes_for_discussion_or_unresolved_references() {
        for text in [
            "写进工作空间里的文件",
            "今天别提醒我",
            "不要加个日程",
            "待办依然不会自动添加，你到底测试了什么",
            "假设我想添加一条待办",
            "明天下午加一个待办",
            "我想知道怎样加日程",
            "明天添加待办的功能怎么用",
            "怎么添加待办",
            "你上次说提醒我交报告",
            "用户反馈：上午十点提醒我开会",
            "新建本轮待办清单",
            "明天25:00提醒我开会",
        ] {
            assert_eq!(agenda_intent(text, &[TASK], today()), None, "{text}");
        }
        assert!(agenda_intent(CONFIRM, &[], today()).is_none());
        assert!(agenda_intent(REMINDERS, &[TASK, "打开知乎"], today()).is_none());
    }
}
