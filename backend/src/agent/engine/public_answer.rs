//! Compact answers for dated public events. Dates must be present beside the
//! named subject in a real result. Never synthesize a missing registration day.
use crate::interaction::chat_understanding::public_lookup::Lookup;
use crate::modules::cloud::search::{SearchResponse, SearchResult};
use chrono::{Datelike, NaiveDate};
use regex::Regex;
use std::sync::LazyLock;
use url::Url;

pub(super) fn current_sources(subject: &str, response: &SearchResponse) -> Vec<String> {
    let subject = subject
        .split_whitespace()
        .next()
        .unwrap_or_default()
        .to_lowercase();
    response
        .results
        .iter()
        .filter_map(|hit| {
            let url = Url::parse(&hit.url).ok()?;
            let summary = format!(
                "{} {} {}",
                hit.title,
                hit.snippet.as_deref().unwrap_or_default(),
                hit.content.as_deref().unwrap_or_default()
            );
            (!subject.is_empty()
                && matches!(url.scheme(), "http" | "https")
                && url.host_str().is_some()
                && summary.to_lowercase().contains(&subject))
            .then(|| hit.url.clone())
        })
        .take(8)
        .collect()
}

static RANGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(20\d\d)年(\d{1,2})月(\d{1,2})日?(?:[（(]周[一二三四五六日天][）)])?(?:至|到|[-—~～–－]+)(?:(20\d\d)年)?(?:(\d{1,2})月)?(\d{1,2})日"
).unwrap()
});
static RETURN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?:报到注册|返校报到|报到|返校|注册)(?:时间)?[为：:.]*(?:(20\d\d)年)?(\d{1,2})月(\d{1,2})日"
).unwrap()
});
static CLASS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r"(?:教学时间|正式行课|正式上课|开课|上课时间|行课时间)[为：:.]*(?:(20\d\d)年)?(\d{1,2})月(\d{1,2})日"
).unwrap()
});

#[derive(Debug, Clone)]
pub(super) struct Evidence {
    pub url: String,
    from: NaiveDate,
    to: NaiveDate,
    registration: Option<NaiveDate>,
    class: Option<NaiveDate>,
    official: bool,
    pub read: bool,
}

fn date_after(re: &Regex, text: &str, end: NaiveDate) -> Option<NaiveDate> {
    let m = re.captures(text)?;
    let year = m
        .get(1)
        .map_or(Some(end.year()), |v| v.as_str().parse().ok())?;
    let date = NaiveDate::from_ymd_opt(year, m[2].parse().ok()?, m[3].parse().ok()?)?;
    (0..=14).contains(&(date - end).num_days()).then_some(date)
}

fn readable_date(date: NaiveDate, year: bool) -> String {
    let weekday =
        ["一", "二", "三", "四", "五", "六", "日"][date.weekday().num_days_from_monday() as usize];
    let prefix = if year {
        format!("{}年", date.year())
    } else {
        String::new()
    };
    format!("{prefix}{}月{}日（周{weekday}）", date.month(), date.day())
}

impl Evidence {
    fn from_text(plan: &Lookup, link: &str, header: &str, text: &str, read: bool) -> Option<Self> {
        let mut url = Url::parse(link).ok()?;
        let host = url.domain()?.to_lowercase();
        if !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.port().is_some()
            || host.ends_with(".localhost")
            || host == "localhost"
        {
            return None;
        }
        url.set_fragment(None);
        let official =
            host.ends_with(".edu.cn") || host.ends_with(".gov.cn") || host == "yz.chsi.com.cn";
        let body = text.replace([' ', '\n', '\r', '\t', '　', '*', '\u{a0}'], "");
        let (school, year, season) = match plan {
            Lookup::Term {
                school,
                year,
                season,
            } => (school.as_str(), *year, *season),
            Lookup::Exam(year) => ("全国硕士研究生", *year, "初试"),
            _ => return None,
        };
        let exam = matches!(plan, Lookup::Exam(_));
        let mut matches = body
            .match_indices(school)
            .map(|(at, _)| at)
            .collect::<Vec<_>>();
        if matches.is_empty() && header.contains(school) {
            matches.push(0);
        }
        for at in matches {
            let window = body[at..].chars().take(210).collect::<String>();
            let Some(dates) = RANGE.captures(&window) else {
                continue;
            };
            let range = dates.get(0)?;
            let prefix = window[..range.start()].trim_start_matches(school);
            if prefix.chars().count() > 48
                || [
                    "实习",
                    "研学",
                    "交流项目",
                    "训练营",
                    "实训",
                    "招生简章",
                    "冬令营",
                    "夏令营",
                    "小学",
                    "中学",
                    "暑期项目",
                    "教职工",
                    "报名时间",
                    "课程表",
                    "考试周",
                ]
                .iter()
                .any(|k| prefix.contains(k))
            {
                continue;
            }
            let tail = prefix.replace(school, "");
            if tail.contains("大学") || tail.contains("学院") {
                continue;
            }
            if !prefix.contains(season)
                && !header.contains(season)
                && !(prefix.contains("放假时间") && !exam)
            {
                continue;
            }
            if exam
                && (!official
                    || !prefix.contains("初试")
                    || !format!("{header}{body}").contains(&format!("{year}年")))
            {
                continue;
            }
            let y = dates[1].parse::<i32>().ok()?;
            let m = dates[2].parse::<u32>().ok()?;
            if exam && !(y == year - 1 && m == 12 || y == year && m <= 2) {
                continue;
            }
            if !exam
                && (year != y
                    || (season == "寒假" && m > 3)
                    || (season == "暑假" && !(5..=8).contains(&m)))
            {
                continue;
            }
            let Some(from) = NaiveDate::from_ymd_opt(y, m, dates[3].parse().ok()?) else {
                continue;
            };
            let Some(to) = NaiveDate::from_ymd_opt(
                dates.get(4).map_or(y, |s| s.as_str().parse().unwrap_or(0)),
                dates.get(5).map_or(m, |s| s.as_str().parse().unwrap_or(0)),
                dates[6].parse().ok()?,
            ) else {
                continue;
            };
            if !(0..=if exam { 7 } else { 120 }).contains(&(to - from).num_days()) {
                continue;
            }
            let tail = &window[range.end()..];
            let boundary = ["大学", "学院", "中学", "小学"]
                .iter()
                .filter_map(|name| tail.find(name))
                .min()
                .unwrap_or(tail.len());
            let after = &tail[..boundary];
            return Some(Self {
                url: url.to_string(),
                from,
                to,
                official,
                read,
                registration: date_after(&RETURN, after, to),
                class: date_after(&CLASS, after, to),
            });
        }
        None
    }
    pub(super) fn publication(plan: &Lookup, url: &str, page: &str) -> Option<Self> {
        Self::from_text(plan, url, "", page, true)
    }

    fn from_hit(plan: &Lookup, r: &SearchResult) -> Option<Self> {
        [r.snippet.as_deref(), r.content.as_deref()]
            .into_iter()
            .flatten()
            .find_map(|s| Self::from_text(plan, &r.url, &r.title, s, false))
    }
    pub fn best(plan: &Lookup, response: &SearchResponse) -> Option<Self> {
        let items = response
            .results
            .iter()
            .filter_map(|r| Self::from_hit(plan, r))
            .collect::<Vec<_>>();
        let best = items.iter().max_by_key(|x| {
            (
                x.official,
                x.registration.is_some() as u8 + x.class.is_some() as u8,
                x.url.starts_with("https://"),
            )
        })?;
        if items
            .iter()
            .any(|x| x.official == best.official && (x.from != best.from || x.to != best.to))
        {
            return None;
        }
        Some(best.clone())
    }
    pub fn confirm(&mut self, plan: &Lookup, page: &str) {
        if let Some(found) = Self::from_text(plan, &self.url, "", page, true) {
            if (found.from, found.to) == (self.from, self.to) {
                *self = found;
            }
        }
    }
    pub fn render(&self, plan: &Lookup) -> String {
        let first = readable_date(self.from, true);
        let last = readable_date(self.to, self.to.year() != self.from.year());
        let count = (self.to - self.from).num_days() + 1;
        let mut reply = match plan {
            Lookup::Term { school, season, .. } => {
                format!("{school}学生{season}为 **{first}至{last}，共 {count} 天**。")
            }
            Lookup::Exam(year) => {
                format!("{year} 年全国硕士研究生招生考试初试为 **{first}至{last}**。")
            }
            _ => return String::new(),
        };
        let mut follow = vec![];
        if let Some(r) = self.registration {
            follow.push(format!(
                "**{}** 报到注册",
                readable_date(r, r.year() != self.to.year())
            ));
        }
        if let Some(c) = self.class {
            follow.push(format!(
                "**{}** 开始上课",
                readable_date(c, c.year() != self.to.year())
            ));
        }
        if !follow.is_empty() {
            reply.push_str(&format!("\n\n{}。", follow.join("，")));
        }
        let label = match (self.official, self.read) {
            (true, true) => "官方发布页",
            (true, false) => "官网检索摘要",
            (false, true) => "公开放假安排汇总",
            (false, false) => "假期汇总的检索摘要",
        };
        let url = self.url.replace('(', "%28").replace(')', "%29");
        reply.push_str(&format!("\n\n来源 [{label}]({url})。"));
        if !self.official {
            reply.push_str("订票前请再核对学校或学院的最新通知。");
        }
        reply
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn current_results_require_matching_subject_and_source() {
        let mut response = SearchResponse {
            provider: "local".into(),
            attempts: vec![],
            request_id: "fixture".into(),
            results: vec![],
            total_results: 0,
            search_time_ms: 1,
        };
        for (title, url) in [
            ("无关的产品", "https://example.invalid/other"),
            ("青山 新品", "local"),
            ("青山 发布", "https://example.invalid/source"),
        ] {
            response.results.push(SearchResult {
                title: title.into(),
                url: url.into(),
                snippet: None,
                content: None,
            });
        }
        assert_eq!(
            current_sources("青山 产品", &response),
            vec!["https://example.invalid/source"]
        );
        assert!(current_sources("北湖 作品", &response).is_empty());
    }
    fn inquiry() -> Lookup {
        Lookup::Term {
            school: "青山大学".into(),
            year: 2029,
            season: "寒假",
        }
    }
    fn sample(text: &str) -> Option<Evidence> {
        Evidence::from_text(
            &inquiry(),
            "https://calendar.example.org/year",
            "",
            text,
            false,
        )
    }
    #[test]
    fn computes_dates_from_the_matching_school_only() {
        let evidence=sample("飞鸟大学学生寒假：2029年1月5日至2月7日。青山大学 学生寒假：2029年1月22日—2月24日 学生报到注册：2029年2月25日 教学时间：2029年2月26日-2029年6月23日").unwrap();
        let reply = evidence.render(&inquiry());
        for part in [
            "2029年1月22日",
            "2月24日",
            "34 天",
            "2月25日",
            "2月26日",
            "检索摘要",
            "calendar.example.org",
        ] {
            assert!(reply.contains(part), "{reply}");
        }
        assert!(!reply.contains("2月7日"));
    }
    #[test]
    fn rejects_the_wrong_school_year_and_unrelated_events() {
        for data in [
            "青山大学。白云大学学生寒假：2029年1月10日-2月9日",
            "青山大学学生寒假：2028年1月10日-2月9日",
            "青山大学寒假交流项目：2029年1月10日-2月9日",
            "青山大学学生寒假：2029年1月30日-2月30日",
            "大学生寒假：2029年1月10日-2月9日",
        ] {
            assert!(sample(data).is_none(), "{data}");
        }
        let mut s = sample("青山大学学生寒假：2029年1月22日-2月24日").unwrap();
        s.confirm(&inquiry(), "请输入验证码下载附件");
        assert!(!s.read);
        assert!(!s.render(&inquiry()).contains("报到注册"));
    }
    #[test]
    fn uses_official_admission_year_and_actual_exam_year() {
        let plan = Lookup::Exam(2030);
        let text = "2030年全国硕士研究生招生考试初试时间为2029年12月22日至23日";
        assert!(
            Evidence::from_text(&plan, "https://unrelated.example.com/", "", text, false).is_none()
        );
        let row =
            Evidence::from_text(&plan, "https://school.example.edu.cn/", "", text, false).unwrap();
        assert_eq!((row.from.year(), row.to.day()), (2029, 23));
    }
}
