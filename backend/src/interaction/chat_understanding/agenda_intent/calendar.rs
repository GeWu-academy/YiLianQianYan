use super::*;

// Resolve each date relative to its own user turn, never the model's clock.
pub(super) fn take_date(body: &mut String, today: NaiveDate) -> Option<Option<NaiveDate>> {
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

pub(super) fn clock(c: regex::Captures<'_>) -> Option<u16> {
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
