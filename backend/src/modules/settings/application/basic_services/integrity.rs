//! Check explicit structural evidence. Ordinary prose does not declare how many
//! facts are visible, so these checks cannot certify its semantic completeness.
use base64::{engine::general_purpose::STANDARD, Engine};
use image::ImageFormat;
use std::io::Cursor;

fn cells(line: &str) -> Vec<&str> {
    let row = line.strip_prefix('|').unwrap_or(line);
    let row = row.strip_suffix('|').unwrap_or(row);
    let mut fields = Vec::new();
    let mut start = 0;
    for (index, _) in row.match_indices('|') {
        if !row[..index].ends_with('\\') {
            fields.push(row[start..index].trim());
            start = index + 1;
        }
    }
    fields.push(row[start..].trim());
    fields
}

fn divider(line: &str) -> bool {
    if !line.contains('|') {
        return false;
    }
    let fields = cells(line);
    fields.len() >= 2
        && fields.iter().all(|s| {
            let dashes = s.trim_matches(':');
            !dashes.is_empty() && dashes.bytes().all(|b| b == b'-')
        })
}

#[derive(serde::Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub(super) struct Totals {
    rows: Option<usize>,
    #[serde(default)]
    sums: std::collections::BTreeMap<String, serde_json::Value>,
}

pub(super) fn evidence(text: &str) -> Result<(&str, Option<Totals>), String> {
    let Some((body, footer)) = text.rsplit_once("\n<!--source-check ") else {
        return Ok((text, None));
    };
    let totals = footer
        .trim()
        .strip_suffix("-->")
        .and_then(|s| serde_json::from_str::<Totals>(s).ok())
        .filter(|t| t.rows.is_some() || !t.sums.is_empty())
        .ok_or("原图合计信息格式不完整")?;
    Ok((body.trim_end(), Some(totals)))
}

// Decimal units with up to six fractional places. Do not round an
// unverified value, accept a partial sum or treat a missing cell as zero.
fn units(s: &str) -> Option<i128> {
    let (whole, frac) = s.split_once('.').unwrap_or((s, ""));
    if frac.len() > 6
        || !frac.bytes().all(|b| b.is_ascii_digit())
        || whole.trim_start_matches(['-', '+']).is_empty()
    {
        return None;
    }
    let v = whole.parse::<i128>().ok()?.checked_mul(1_000_000)?;
    let f = format!("{frac:0<6}").parse::<i128>().ok()?;
    v.checked_add(if whole.starts_with('-') { -f } else { f })
}

pub(super) fn check(text: &str) -> Result<(), String> {
    verify(text, None)
}
pub(super) fn verify(text: &str, totals: Option<&Totals>) -> Result<(), String> {
    if text.trim().is_empty() {
        return Err("图像理解正文为空".into());
    }
    let lines = text.lines().map(str::trim).collect::<Vec<_>>();
    if totals.is_some()
        && lines
            .windows(2)
            .filter(|w| w[0].contains('|') && divider(w[1]))
            .count()
            != 1
    {
        return Err("找不到与原图合计唯一对应的表格".into());
    }
    for i in 1..lines.len() {
        if !divider(lines[i]) || !lines[i - 1].contains('|') {
            continue;
        }
        let header = cells(lines[i - 1]);
        let width = header.len();
        if width != cells(lines[i]).len() {
            return Err("表头和分隔行的列数不一致".into());
        }
        let mut rows = Vec::new();
        for line in &lines[i + 1..] {
            if !line.contains('|') {
                break;
            }
            let row = cells(line);
            if row.len() != width {
                return Err("表格存在列数不一致的记录".into());
            }
            rows.push(row);
        }
        if rows.is_empty() {
            return Err("表格只有表头，未取得数据行".into());
        }
        if let Some(t) = totals {
            if t.rows.is_some_and(|n| n != rows.len()) {
                return Err("数据行数与原图标明的总数不符".into());
            }
            for (name, total) in &t.sums {
                let mut indexes = header
                    .iter()
                    .enumerate()
                    .filter(|(_, h)| **h == name.as_str());
                let (column, _) = indexes.next().ok_or("合计列缺失")?;
                if indexes.next().is_some() {
                    return Err("合计列存在重名".into());
                }
                let sum = rows
                    .iter()
                    .try_fold(0i128, |s, row| s.checked_add(units(row[column])?));
                let target = if total.is_number() {
                    units(&total.to_string())
                } else {
                    total.as_str().and_then(units)
                };
                if sum.is_none() || sum != target {
                    return Err("数值列无法与原图合计核对".into());
                }
            }
        }
        // A row number is an ordering constraint. IDs, dates, prices and
        // arbitrary numeric fields have no such constraint.
        let serial = header
            .iter()
            .enumerate()
            .filter_map(|(index, field)| {
                matches!(
                    field.to_ascii_lowercase().as_str(),
                    "序号" | "no." | "№" | "row number"
                )
                .then_some(index)
            })
            .collect::<Vec<_>>();
        if serial.is_empty() {
            continue;
        }
        let mut numbers = Vec::new();
        for row in &rows {
            for &column in &serial {
                if let Ok(n) = row[column].parse::<u64>() {
                    numbers.push(n);
                }
            }
        }
        // Parallel columns can run across rows or down each column.
        numbers.sort_unstable();
        if numbers.windows(2).any(|w| w[1] - w[0] != 1) {
            return Err("表格序号出现缺口或重复，需核对原图".into());
        }
    }
    Ok(())
}

/// Split only locally supplied images, respecting the upload decoder's pixel
/// limits and orientation. Both crops see a shared strip around the midpoint.
pub(super) fn tiles(data_url: &str) -> Option<Vec<String>> {
    let (mime, payload) = data_url.strip_prefix("data:")?.split_once(";base64,")?;
    let bytes = STANDARD.decode(payload).ok()?;
    let image = crate::modules::resource::parsers::image::decode(mime, &bytes).ok()?;
    let (w, h) = (image.width(), image.height());
    let edge = w.max(h);
    if edge < 4 {
        return None;
    }
    let span = edge.div_ceil(2) + (edge / 10).max(1);
    [0, edge - span]
        .into_iter()
        .map(|start| {
            let crop = if w > h {
                image.crop_imm(start, 0, span, h)
            } else {
                image.crop_imm(0, start, w, span)
            };
            let mut encoded = Cursor::new(Vec::new());
            crop.write_to(&mut encoded, ImageFormat::Png).ok()?;
            if encoded.get_ref().len() > 6 * 1024 * 1024 {
                return None;
            }
            Some(format!(
                "data:image/png;base64,{}",
                STANDARD.encode(encoded.into_inner())
            ))
        })
        .collect()
}

/// A repeated table heading alone does not demonstrate continuity. Only trim
/// overlap at the join. Equal values elsewhere can be distinct observations.
pub(super) fn merge(parts: &[String]) -> Result<String, String> {
    let [a, b] = parts else {
        return Err("分区识别缺少结果".into());
    };
    let left = a.trim().lines().collect::<Vec<_>>();
    let mut right = b.trim().lines().collect::<Vec<_>>();
    if right.len() >= 2 && divider(right[1].trim()) {
        if left.len() < 2
            || !divider(left[1].trim())
            || cells(left[0].trim()) != cells(right[0].trim())
        {
            return Err("分区表头不一致，无法确认列对应关系".into());
        }
        right.drain(..2);
    }
    let equal = |a: &str, b: &str| {
        let (a, b) = (a.trim(), b.trim());
        a == b || (a.contains('|') && b.contains('|') && cells(a) == cells(b))
    };
    let overlap = (1..=left.len().min(right.len()))
        .rev()
        .find(|&n| {
            left[left.len() - n..]
                .iter()
                .zip(&right[..n])
                .all(|(x, y)| equal(x, y))
        })
        .ok_or("分区之间缺少可核对的重叠行")?;
    let shared = &right[..overlap];
    if overlap == right.len()
        || overlap == left.len()
        || !shared.iter().any(|s| {
            let row = s.trim();
            !divider(row)
                && row.chars().any(char::is_alphanumeric)
                && left.iter().filter(|x| equal(x, row)).count() == 1
                && right.iter().filter(|x| equal(x, row)).count() == 1
        })
    {
        return Err("分区重叠内容不足以确认覆盖范围".into());
    }
    let text = format!("{}\n{}", a.trim_end(), right[overlap..].join("\n"));
    check(&text)?;
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stated_totals_are_checked_independently_of_table_width() {
        let raw="item|amount\n---|---\na|1.25\nb|-0.1\n<!--source-check {\"rows\":2,\"sums\":{\"amount\":\"1.15\"}}-->";
        let (body, t) = evidence(raw).unwrap();
        assert!(!body.contains("source-check"));
        verify(body, t.as_ref()).unwrap();
        for bad in [
            body.replace("1.25", "1.26"),
            body.replace("1.25", "?"),
            format!("{body}\nc|0"),
        ] {
            assert!(verify(&bad, t.as_ref()).is_err());
        }
        assert!(evidence(&raw.replace("-->", "")).is_err());
    }

    #[test]
    fn only_declared_table_structure_constrains_rows() {
        for text in [
            "- 2 台\n- 8 台",
            "1. 春天\n4. 冬天",
            "ID | 价格\n---|---\n2|10\n9|20",
            "| 序号 | 值 | 序号 | 值 |\n|---|---|---|---|\n|1|甲|3|乙|\n|2|丙|4|丁|",
        ] {
            check(text).unwrap();
        }
        for text in [
            "序号|值\n---|---\n1|甲\n3|乙",
            "No.|v\n---|---\n1|x\n1|y",
            "a|b|c\n--|--|--\n1|2",
            "a|b\n--|--",
            "  ",
        ] {
            assert!(check(text).is_err(), "{text}");
        }
    }

    #[test]
    fn overlap_preserves_real_duplicates_and_rechecks_the_join() {
        let joined = merge(&["旧\n重复\n锚点".into(), "锚点\n重复\n新".into()]).unwrap();
        assert_eq!(joined, "旧\n重复\n锚点\n重复\n新");
        let a = "序号|值\n---|---\n1|甲\n2|乙";
        let b = "序号|值\n---|---\n2 | 乙\n3|丙";
        assert_eq!(merge(&[a.into(), b.into()]).unwrap(), format!("{a}\n3|丙"));
        assert!(merge(&[a.into(), b.replace("3|", "4|")]).is_err());
        assert!(merge(&[a.into(), b.replace("乙", "冲突")]).is_err());
        assert!(merge(&["一\n二".into(), "二\n二\n三".into()]).is_err());
        assert!(merge(&["一".into(), "一".into()]).is_err());
    }

    #[test]
    fn local_splits_cover_both_edges_with_overlap() {
        assert!(tiles("https://example.invalid/image.png").is_none());
        for (w, h) in [(51, 23), (23, 51)] {
            let image = image::RgbImage::from_fn(w, h, |x, y| image::Rgb([x as u8, y as u8, 0]));
            let mut png = Cursor::new(Vec::new());
            image.write_to(&mut png, ImageFormat::Png).unwrap();
            let url = format!(
                "data:image/png;base64,{}",
                STANDARD.encode(png.into_inner())
            );
            let crops = tiles(&url)
                .unwrap()
                .into_iter()
                .map(|url| {
                    let data = STANDARD.decode(url.split_once(',').unwrap().1).unwrap();
                    image::load_from_memory(&data).unwrap().to_rgb8()
                })
                .collect::<Vec<_>>();
            assert_eq!(crops.len(), 2);
            let (cw, ch) = crops[0].dimensions();
            assert!(2 * cw > w && 2 * ch > h);
            assert_eq!(crops[0].get_pixel(0, 0), image.get_pixel(0, 0));
            assert_eq!(
                crops[1].get_pixel(cw - 1, ch - 1),
                image.get_pixel(w - 1, h - 1)
            );
        }
    }
}
