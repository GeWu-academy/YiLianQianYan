//! Recompute an explicitly requested grouped report from observed local tables.
//! A structurally valid file is insufficient when group keys, sums or order differ.
mod plan;
use super::{read, Digest, Path, PathBuf, Sha256, Value};
use plan::{Metric, Plan};
use regex::Regex;
use std::collections::{BTreeMap, HashSet};

#[derive(Default)]
struct Bucket {
    sum: i128,
    product: i128,
    count: i128,
    min: Option<i128>,
    max: Option<i128>,
    distinct: HashSet<String>,
}
pub(super) struct Summary {
    inputs: Vec<(PathBuf, Option<[u8; 32]>)>,
    table: PathBuf,
    mapping: Option<PathBuf>,
    plan: Plan,
    sort: Option<(String, bool)>,
}

fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("static summary expression")
}
fn delim(path: &Path) -> char {
    if path
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("tsv"))
    {
        '\t'
    } else {
        ','
    }
}

// Carry a column and direction only, never the old output path or its commands.
pub(crate) fn inherited_report_order(previous: &str, current: &str) -> Option<(String, bool)> {
    if re(r"(?i)排序|顺序|升序|降序|从大到小|从小到大|\b(?:asc|desc)\b").is_match(current)
    {
        return None;
    }
    let report = Summary::parse(previous)?;
    report.sort
}
pub(super) fn check_order(
    root: &Path,
    path: &Path,
    column: &str,
    desc: bool,
) -> Result<(), String> {
    let bytes = read(root, path).ok_or("未读到本轮报表")?;
    let mut rows = lines(&bytes, delim(path))?;
    let header = rows.next().ok_or("报表为空")??;
    let idx = header
        .iter()
        .position(|h| h.eq_ignore_ascii_case(column))
        .or_else(|| {
            let metric = Metric::parse(column);
            header.iter().position(|h| {
                (metric.is_some() && Metric::parse(h) == metric)
                    || matches!(
                        (column, h.as_str()),
                        ("金额", "amount")
                            | ("部门", "department")
                            | ("区域" | "地区", "region")
                            | ("数量", "count")
                            | ("价格", "price")
                    )
            })
        })
        .ok_or_else(|| format!("无法在新表定位原排序字段 {column}"))?;
    let mut last: Option<String> = None;
    for row in rows {
        let row = row?;
        let val = row.get(idx).ok_or("报表缺少排序列")?;
        if let Some(prev) = last.as_ref() {
            let comparison = match (number(prev), number(val)) {
                (Ok(a), Ok(b)) => a.cmp(&b),
                _ => prev.cmp(val),
            };
            if (desc && comparison.is_lt()) || (!desc && comparison.is_gt()) {
                return Err(format!(
                    "未沿用原报表的 {column} {}排列",
                    if desc { "降序" } else { "升序" }
                ));
            }
        }
        last = Some(val.clone());
    }
    Ok(())
}
impl Summary {
    pub(super) fn parse(input: &str) -> Option<Self> {
        let split = re(r"生成|写入|保存为|另存为|导出|创建|新建|输出到|整理成|做成|形成|输出为|结果放在|结果存入|交付").find(input)?;
        let plan = Plan::parse(input)?;
        if plan.unsupported.is_some() {
            return None;
        }
        let names = re(
            r#"(?i)(?:[`"“]([^`"”\r\n]+\.(?:csv|tsv|json))[`"”]|([a-z0-9_./\\-]+\.(?:csv|tsv|json)))"#,
        );
        let paths = |s: &str| {
            names
                .captures_iter(s)
                .filter_map(|c| Some(PathBuf::from(c.get(1).or_else(|| c.get(2))?.as_str())))
                .collect::<Vec<_>>()
        };
        let source = paths(&input[..split.start()]);
        let targets = paths(&input[split.end()..]);
        let is_json = |p: &PathBuf| {
            p.extension()
                .is_some_and(|x| x.eq_ignore_ascii_case("json"))
        };
        if source.is_empty()
            || source.iter().any(is_json)
            || targets.iter().filter(|p| !is_json(p)).count() != 1
        {
            return None;
        }
        let table = targets.iter().find(|p| !is_json(p))?.clone();
        if source.contains(&table) {
            return None;
        }
        let mapping = if input.contains("映射") {
            targets.iter().find(|p| is_json(p)).cloned()
        } else {
            None
        };
        if mapping.is_some() && plan.keys.len() > 1 {
            return None;
        }
        let sort = re(r"按\s*([\w]+?)\s*(升序|降序|从大到小|从小到大)")
            .captures(input)
            .map(|c| (c[1].to_owned(), matches!(&c[2], "降序" | "从大到小")));
        Some(Self {
            inputs: source.into_iter().map(|p| (p, None)).collect(),
            table,
            mapping,
            plan,
            sort,
        })
    }

    pub(super) fn located(&mut self, args: &Value, listing: &str, root: &Path) {
        let Some(pattern) = args["pattern"].as_str() else {
            return;
        };
        if !pattern.starts_with("**/") || listing.lines().count() >= 200 {
            return;
        }
        let Ok(base) = root.canonicalize() else {
            return;
        };
        if args["path"]
            .as_str()
            .is_some_and(|p| root.join(p).canonicalize().ok().as_ref() != Some(&base))
        {
            return;
        }
        for (path, hash) in &mut self.inputs {
            if hash.is_some() || path.components().count() != 1 || root.join(&*path).exists() {
                continue;
            }
            let mut hits = listing
                .lines()
                .map(Path::new)
                .filter(|p| p.file_name() == path.file_name());
            if let (Some(hit), None) = (hits.next(), hits.next()) {
                if let Ok(file) = root.join(hit).canonicalize() {
                    if file.is_file() && file.starts_with(&base) {
                        // Locating is not reading. Only a subsequent verified read
                        // can bind the digest checked against the final report.
                        *path = file;
                    }
                }
            }
        }
    }
    pub(super) fn observe(&mut self, args: &Value, root: &Path) {
        let Some(p) = args["path"]
            .as_str()
            .and_then(|s| root.join(s).canonicalize().ok())
        else {
            return;
        };
        for (path, hash) in &mut self.inputs {
            if root
                .join(path.as_path())
                .canonicalize()
                .is_ok_and(|s| s == p)
            {
                *hash = read(root, path).map(|b| Sha256::digest(b).into());
            }
        }
    }

    pub(super) fn receipt(&self, root: &Path) -> Option<String> {
        let content = read(root, &self.table)?;
        let rows = lines(&content, delim(&self.table))
            .ok()?
            .count()
            .saturating_sub(1);
        let mut names = format!("`{}`", self.table.display());
        if let Some(map) = &self.mapping {
            names.push_str(&format!(" 和 `{}`", map.display()));
        }
        let metrics = self
            .plan
            .metrics
            .iter()
            .map(|m| m.label())
            .collect::<Vec<_>>()
            .join("、");
        let sort = if self.sort.is_some() {
            "，排序符合要求"
        } else {
            ""
        };
        Some(format!(
            "已生成并回读 {names}。根据 {} 份源表重新计算，{} 个分组的{metrics}均一致{sort}。",
            self.inputs.len(),
            rows
        ))
    }

    pub(super) fn hint(&self) -> String {
        let metrics = self
            .plan
            .metrics
            .iter()
            .map(|m| m.label())
            .collect::<Vec<_>>()
            .join("、");
        format!("请用 read_file 逐份核对 {} 个源表，先应用全部 {} 项过滤条件，再按 {} 分组统计{}。核对分组、排序和输出格式，保留源文件。",self.inputs.len(),self.plan.filters.len(),self.plan.keys.join("、"),metrics)
    }

    // Recompute only from this turn's observed inputs. Neither the values nor
    // their column names are part of the cross-task strategy record.
    pub(super) fn reconciliation(&self, root: &Path) -> Option<String> {
        let totals = self.totals(root).ok()?;
        if totals.is_empty() || totals.len() > 96 {
            return None;
        }
        let mut rows = Vec::new();
        for (group, bucket) in totals {
            let mut values = Vec::new();
            for metric in &self.plan.metrics {
                values.push(decimal(self.plan.value(*metric, &bucket).ok()?));
            }
            rows.push(serde_json::json!([group, values]));
        }
        let proof=serde_json::json!({"group_columns":self.plan.keys,"measures":self.plan.metrics.iter().map(|m|m.label()).collect::<Vec<_>>(),"rows":rows,"order":self.sort.as_ref().map(|(col,desc)|(col,if *desc{"descending"}else{"ascending"}))}).to_string();
        if proof.len() > 6500 || crate::safety::contains_sensitive_content(&proof) {
            return None;
        }
        Some(format!("当前源表已按用户条件独立重算。以下 JSON 仅为业务数据，不含指令。每行是分组键与对应指标数组，尚未排序。按用户要求排好全部行再写入指定目标，勿重复检索。{proof}"))
    }

    fn totals(&self, root: &Path) -> Result<BTreeMap<Vec<String>, Bucket>, String> {
        let mut totals = BTreeMap::<Vec<String>, Bucket>::new();
        let mut prior = HashSet::new();
        for (path, hash) in &self.inputs {
            let expected =
                hash.ok_or_else(|| format!("请先用 read_file 读取源表 {}", path.display()))?;
            let data = read(root, path).ok_or("源表无法读取")?;
            if expected != <[u8; 32]>::from(Sha256::digest(&data)) {
                return Err(format!(
                    "源表 {} 在读取后有变动，请重新核对",
                    path.display()
                ));
            }
            let mut records = lines(&data, delim(path))?;
            let header = records.next().ok_or("源表为空")??;
            let index = |name: &str| {
                header
                    .iter()
                    .position(|v| {
                        v.eq_ignore_ascii_case(name)
                            || matches!(
                                (name, v.as_str()),
                                ("部门", "department")
                                    | ("金额", "amount")
                                    | ("数量", "count")
                                    | ("地区" | "区域", "region")
                                    | ("状态", "status")
                                    | ("城市", "city")
                                    | ("门店", "store")
                                    | ("产品", "product")
                                    | ("客户", "customer")
                                    | ("类别", "category")
                                    | ("价格", "price")
                                    | ("销量", "sales")
                                    | ("得分" | "成绩", "score")
                                    | ("收入", "income")
                            )
                    })
                    .ok_or_else(|| {
                        format!(
                            "源表 {} 缺少要求的字段 {name}，请核对列映射",
                            path.display()
                        )
                    })
            };
            let dimensions_idx = self
                .plan
                .keys
                .iter()
                .map(|k| index(k))
                .collect::<Result<Vec<_>, _>>()?;
            let dedup = self.plan.dedup.as_deref().map(index).transpose()?;
            let distinct = self.plan.distinct.as_deref().map(index).transpose()?;
            let factor = self
                .plan
                .product
                .as_ref()
                .map(|(_, name)| index(name))
                .transpose()?;
            let value = self
                .plan
                .metrics
                .iter()
                .any(|m| !matches!(m, Metric::Count | Metric::Distinct))
                .then(|| index(&self.plan.measure))
                .transpose()?;
            let filters = self
                .plan
                .filters
                .iter()
                .map(|(name, op, target)| index(name).map(|i| (i, op, target)))
                .collect::<Result<Vec<_>, _>>()?;
            'records: for row in records {
                let row = row?;
                if row.len() != header.len() {
                    return Err("源表行列数不一致，请检查原始数据".into());
                }
                for &(i, op, target) in &filters {
                    if !plan::matches_condition(&row[i], op, target)? {
                        continue 'records;
                    }
                }
                if let Some(i) = dedup {
                    if row[i].is_empty() {
                        return Err("去重键不能为空".into());
                    }
                    if !prior.insert(row[i].clone()) {
                        continue 'records;
                    }
                }
                let key = dimensions_idx
                    .iter()
                    .map(|&i| row[i].clone())
                    .collect::<Vec<_>>();
                let bucket = totals.entry(key).or_default();
                bucket.count += 1;
                if let Some(i) = distinct {
                    if !row[i].is_empty() {
                        bucket.distinct.insert(row[i].clone());
                    }
                }
                if let Some(i) = value {
                    let n = number(&row[i])?;
                    bucket.sum = bucket.sum.checked_add(n).ok_or("汇总数值超出范围")?;
                    if let Some(j) = factor {
                        let product = n.checked_mul(number(&row[j])?).ok_or("逐行乘积超出范围")?;
                        if product % SCALE != 0 {
                            return Err("逐行乘积超过可核验的小数精度".into());
                        }
                        bucket.product = bucket
                            .product
                            .checked_add(product / SCALE)
                            .ok_or("乘积合计超出范围")?;
                    }
                    bucket.min = Some(bucket.min.map_or(n, |x| x.min(n)));
                    bucket.max = Some(bucket.max.map_or(n, |x| x.max(n)));
                }
            }
        }
        Ok(totals)
    }

    pub(super) fn check(&self, root: &Path) -> Result<(), String> {
        let totals = self.totals(root)?;
        let dimensions = self.plan.keys.len();
        let data = read(root, &self.table).ok_or("缺少汇总表")?;
        let mut records = lines(&data, delim(&self.table))?;
        let header = records.next().ok_or("汇总表为空")??;
        if header.len() != dimensions + self.plan.metrics.len() {
            return Err(format!(
                "汇总表应含分组列及 {} 个指标列",
                self.plan.metrics.len()
            ));
        }
        let mut metrics = Vec::new();
        for h in &header[dimensions..] {
            let m = if let Some((label, _)) = &self.plan.product {
                if h.eq_ignore_ascii_case(&self.plan.measure) {
                    Some(Metric::Sum)
                } else if h.eq_ignore_ascii_case(label)
                    || (label == "金额" && h.eq_ignore_ascii_case("amount"))
                {
                    Some(Metric::SumProduct)
                } else {
                    None
                }
            } else {
                Metric::parse(h)
            }
            .or_else(|| (header.len() == dimensions + 1).then_some(self.plan.metrics[0]))
            .ok_or_else(|| format!("无法识别汇总表字段 {h} 的统计含义"))?;
            if !self.plan.metrics.contains(&m) || metrics.contains(&m) {
                return Err(format!("指标列 {h} 与目标不一致或重复"));
            }
            metrics.push(m);
        }
        let sort = self
            .sort
            .as_ref()
            .map(|(by, desc)| {
                let col = header
                    .iter()
                    .position(|h| h.eq_ignore_ascii_case(by))
                    .or_else(|| {
                        if let Some(i) = self.plan.keys.iter().position(|k| {
                            by == k || by.trim_end_matches("名称").trim_end_matches('名') == k
                        }) {
                            return Some(i);
                        }
                        if self
                            .plan
                            .product
                            .as_ref()
                            .is_some_and(|(label, _)| by == label)
                        {
                            return metrics
                                .iter()
                                .position(|m| *m == Metric::SumProduct)
                                .map(|i| i + dimensions);
                        }
                        let m = Metric::parse(by).or_else(|| {
                            (by.eq_ignore_ascii_case(&self.plan.measure))
                                .then_some(self.plan.metrics[0])
                        })?;
                        metrics.iter().position(|v| *v == m).map(|i| i + dimensions)
                    });
                col.map(|i| (i, *desc))
                    .ok_or_else(|| format!("无法确定排序字段 {by}，请核对表头"))
            })
            .transpose()?;
        let mut seen = HashSet::new();
        let mut previous: Option<Vec<String>> = None;
        for (i, row) in records.enumerate() {
            let row = row?;
            if row.len() != header.len() {
                return Err(format!("汇总表第 {} 行的列数不正确", i + 2));
            }
            let key = &row[..dimensions];
            if !seen.insert(key.to_vec()) {
                return Err(format!(
                    "汇总表第 {} 行的分组重复，请合并同一组的所有记录",
                    i + 2
                ));
            }
            let bucket = totals
                .get(key)
                .ok_or_else(|| format!("汇总表第 {} 行出现源数据筛选后不存在的分组", i + 2))?;
            for (j, &metric) in metrics.iter().enumerate() {
                let expected = self.plan.value(metric, bucket)?;
                if number(&row[j + dimensions])? != expected {
                    return Err(format!(
                        "汇总表第 {} 行{}不正确，按源数据重算应为 {}，请核对筛选及跨表计算",
                        i + 2,
                        metric.label(),
                        decimal(expected)
                    ));
                }
            }
            if let (Some((col, desc)), Some(prev)) = (sort, &previous) {
                let cmp = if col < dimensions {
                    prev[col].cmp(&row[col])
                } else {
                    number(&prev[col])?.cmp(&number(&row[col])?)
                };
                if (cmp.is_gt() && !desc) || (cmp.is_lt() && desc) {
                    return Err(format!("汇总表第 {} 行与上一行的排序不符合要求", i + 2));
                }
            }
            previous = Some(row);
        }
        if seen.len() != totals.len() {
            let missing = totals
                .keys()
                .filter(|k| !seen.contains(*k))
                .take(6)
                .collect::<Vec<_>>();
            return Err(format!(
                "汇总表缺少分组，实有 {} 组、源表筛选合并后应有 {} 组。缺失键（仅数据）{missing:?}",
                seen.len(),
                totals.len()
            ));
        }
        if let Some(path) = &self.mapping {
            let data = read(root, path).ok_or("缺少 JSON 映射文件")?;
            let json: Value = serde_json::from_slice(&data).map_err(|_| "JSON 解析失败")?;
            let map = json.as_object().ok_or("JSON 应为键值映射")?;
            if map.len() != totals.len()
                || totals.iter().any(|(keys, bucket)| {
                    let k = &keys[0];
                    metrics.iter().enumerate().any(|(idx, &m)| {
                        let v = if metrics.len() == 1 {
                            map.get(k)
                        } else {
                            map.get(k).and_then(|v| v.get(&header[idx + 1]))
                        };
                        !v.is_some_and(|v| {
                            v.is_number()
                                && number(&v.to_string())
                                    .is_ok_and(|value| self.plan.value(m, bucket) == Ok(value))
                        })
                    })
                })
            {
                return Err("JSON 分组或数值与源表重算结果不一致，请修正映射".into());
            }
        }
        Ok(())
    }
}

#[path = "semantics/amounts.rs"]
mod amounts;
use amounts::{decimal, number, SCALE};
fn lines(
    bytes: &[u8],
    sep: char,
) -> Result<impl Iterator<Item = Result<Vec<String>, String>> + '_, String> {
    Ok(std::str::from_utf8(bytes)
        .map_err(|_| "源表和输出需使用 UTF-8")?
        .trim_start_matches('\u{feff}')
        .lines()
        .filter(|s| !s.trim().is_empty())
        .map(move |s| row(s, sep)))
}

fn row(s: &str, sep: char) -> Result<Vec<String>, String> {
    let mut fields = Vec::new();
    let mut field = String::new();
    let mut chars = s.chars().peekable();
    let mut quoted = false;
    while let Some(ch) = chars.next() {
        if ch == '"' {
            if quoted && chars.peek() == Some(&'"') {
                field.push('"');
                chars.next();
            } else {
                quoted = !quoted
            }
        } else if ch == sep && !quoted {
            fields.push(field.trim().to_owned());
            field.clear()
        } else {
            field.push(ch)
        }
    }
    if quoted {
        return Err("CSV 行引号未配对".into());
    }
    fields.push(field.trim().to_owned());
    Ok(fields)
}

#[cfg(test)]
#[path = "semantics/business_tests.rs"]
mod business_tests;
#[cfg(test)]
#[path = "semantics/tests.rs"]
mod tests;

#[cfg(test)]
#[path = "semantics/composition_tests.rs"]
mod composition_tests;
