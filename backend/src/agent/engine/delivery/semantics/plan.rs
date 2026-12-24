use super::{decimal, number, re, SCALE};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Metric {
    Sum,
    SumProduct,
    Count,
    Mean,
    Min,
    Max,
    Distinct,
}

impl Metric {
    pub(super) fn parse(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "min" | "minimum" | "最小值" | "最低金额" | "min_amount" => Some(Self::Min),
            "max" | "maximum" | "最大值" | "最高金额" | "max_amount" => Some(Self::Max),
            "distinct" | "unique" | "distinct_count" | "unique_count" | "去重数" | "去重计数"
            | "去重人数" => Some(Self::Distinct),
            name if name.starts_with("distinct_")
                || name.starts_with("unique_")
                || name.ends_with("去重数") =>
            {
                Some(Self::Distinct)
            }
            "总额" | "合计" | "总金额" | "金额合计" | "总计" | "sum" | "total" | "total_amount"
            | "sum_amount" => Some(Self::Sum),
            "笔数" | "订单数" | "记录数" | "订单数量" | "单数" | "count" | "orders"
            | "order_count" | "num_orders" => Some(Self::Count),
            "每笔均额" | "平均金额" | "平均值" | "均值" | "均额" | "average" | "avg" | "mean"
            | "avg_amount" | "average_amount" => Some(Self::Mean),
            _ => None,
        }
    }
    pub(super) fn label(self) -> &'static str {
        match self {
            Self::Min => "最小值",
            Self::Max => "最大值",
            Self::Distinct => "组内去重数",
            Self::Sum => "合计",
            Self::SumProduct => "逐行乘积合计",
            Self::Count => "记录数",
            Self::Mean => "平均值",
        }
    }
}

pub(super) struct Plan {
    pub keys: Vec<String>,
    pub distinct: Option<String>,
    pub dedup: Option<String>,
    pub unsupported: Option<&'static str>,
    pub measure: String,
    pub product: Option<(String, String)>,
    pub metrics: Vec<Metric>,
    pub filters: Vec<(String, String, String)>,
    precision: Option<u32>,
}

impl Plan {
    pub(super) fn parse(s: &str) -> Option<Self> {
        let dimensions = re(
            r"按\s*(?:[\p{Han}]+\s+)?([\w]+(?:\s*(?:、|和|与|,|\+)\s*[\w]+)*?)\s*(?:分组|汇总|求和|合计|统计|计算|计数|求平均)",
        );
        let key = dimensions
            .captures(s)
            .map(|c| c[1].to_owned())
            .or_else(|| {
                re(r"(?:每个|各个?|每)(地区|部门|区域|门店|产品|类别|城市|客户)")
                    .captures(s)
                    .map(|c| c[1].to_owned())
            })?;
        let keys: Vec<_> = re(r"\s*(?:、|和|与|,|\+)\s*")
            .split(&key)
            .map(str::to_owned)
            .collect();
        let mut unsupported = None;
        if [
            "中位数",
            "百分比",
            "前十",
            "最高的",
            "最低的",
            "加权",
            "不同的订单",
            "关联",
            "联表",
            "同比",
            "环比",
            "占比",
            "排名",
            "方差",
            "标准差",
            "保留最后",
            "保留最新",
            "先去重再筛选",
        ]
        .iter()
        .any(|w| s.contains(w))
            || re(r"(?i)\b(?:join|top\s*\d+)\b|前\s*\d+\s*(?:条|名|个)").is_match(s)
        {
            unsupported=Some("当前无法独立验收该组合中的关联、排名、去重顺序或特殊统计公式。请明确可计算的分组与指标。");
        }
        let distinct = re(
            r"(?i)(?:count\s*\(\s*distinct\s+|不同的?\s*|去重统计\s+)([A-Za-z_][A-Za-z0-9_]*)",
        )
        .captures(s)
        .or_else(|| {
            re(r"(?i)([a-z_][a-z0-9_]*|客户|用户|订单号|产品)\s*(?:的)?去重(?:计数|数量|数|人数)")
                .captures(s)
        })
        .map(|c| c[1].to_string());
        let dedup = re(r"(?:以|按|依据|根据)\s*([\w]+?)\s*(?:字段)?去重(?:[，,。；;\s后]|$)")
            .captures(s)
            .map(|c| c[1].to_string());
        if s.contains("去重") && distinct.is_none() && dedup.is_none() {
            unsupported=Some("去重需要明确列名和顺序。支持筛选后按指定列保留首次记录，或计算每组中指定列的去重数。");
        }
        // Source filenames, sort fields and header names must not add metrics.
        let mut metrics = vec![];
        if distinct.is_some() {
            metrics.push(Metric::Distinct);
        }
        let cleaned = s.replace("去重计数", "");
        let words = re("最大值|最小值|最高金额|最低金额|总金额|总额|金额合计|求和|合计|订单数量|订单数|单数|记录数|笔数|计数|多少笔|平均|均值|均额");
        for item in words.find_iter(&cleaned) {
            let what = match item.as_str() {
                "求和" => Metric::Sum,
                "计数" | "多少笔" => Metric::Count,
                "平均" => Metric::Mean,
                other => Metric::parse(other)?,
            };
            if !metrics.contains(&what) {
                metrics.push(what)
            }
        }
        if metrics.is_empty() && s.contains("汇总") {
            metrics.push(Metric::Sum)
        }
        if metrics.is_empty() && unsupported.is_some() {
            metrics.push(Metric::Count);
        }
        if metrics.is_empty() {
            return None;
        }
        let mut measure = re(
            r"(?:汇总|求和|合计|平均值?|均值|最大值|最小值)\s*(?:字段\s*)?([a-zA-Z_][a-zA-Z_0-9]*)",
        )
        .captures(s)
        .or_else(|| {
            re(r"([a-zA-Z_][a-zA-Z_0-9]*)\s*的?\s*(?:平均|总额|合计|均值|最大值|最小值)")
                .captures(s)
        })
        .map(|c| c[1].to_string())
        .or_else(|| {
            re(r"(?:汇总|求和|合计|平均)\s*(金额|销量|数量|价格|得分|成绩|时长|收入)")
                .captures(s)
                .map(|c| c[1].to_owned())
        })
        .unwrap_or_else(|| "金额".into());
        // A grouped subtotal and a sum of row products are different measures.
        // Bind operands to identifiers in the source, never evaluate free-form code.
        let mut product = None;
        let mut formula_span = None;
        if metrics == [Metric::Sum] {
            if let Some(c)=re(r"([\w]+)\s*(?:=|用|为|按)\s*([a-zA-Z_][a-zA-Z_0-9]*)\s*(?:乘以?|×|\*)\s*([a-zA-Z_][a-zA-Z_0-9]*)").captures(s) {
                let first=&c[2];
                let prefix=&s[..c.get(0)?.start()];
                if prefix.contains(first) && !keys.iter().any(|k|k==first) {
                    measure=first.into();
                    product=Some((c[1].into(),c[3].into()));
                    formula_span=Some(c.get(0)?.range());
                    metrics.push(Metric::SumProduct);
                }
            }
        }
        // Summing a named field followed by an unspecified average is ambiguous.
        if metrics == [Metric::Mean] && re(r"汇总\s*\w+\s*[,，]\s*计算平均值").is_match(s) {
            return None;
        }
        let precision = re(r"保留\s*([0-9一二两三四五六七八九])\s*位(?:小数)?")
            .captures(s)
            .map(|c| match &c[1] {
                "一" => 1,
                "二" | "两" => 2,
                "三" => 3,
                "四" => 4,
                "五" => 5,
                "六" => 6,
                "七" => 7,
                "八" => 8,
                "九" => 9,
                v => v.parse().unwrap_or(9),
            });
        if s.contains("四舍五入") && precision.is_none() {
            return None;
        }
        let mut filters = vec![];
        let expression = re(
            r#"(?i)([a-z_][a-z_0-9]*|状态|金额|地区|数量|部门|城市|类别|区域|门店|产品|客户)\s*(>=|<=|!=|==|=|>|<|不等于|等于|大于等于|小于等于|不低于|不高于|至少|大于|小于|为)\s*["“']?([a-z_0-9.\-]+|已支付|已付款|已完成|已取消|待支付)"#,
        );
        for c in expression.captures_iter(s) {
            // The assignment within a calculated column isn't a row predicate.
            if formula_span
                .as_ref()
                .is_some_and(|span| span.contains(&c.get(0).unwrap().start()))
            {
                continue;
            }
            let op = match &c[2] {
                "不等于" => "!=",
                "大于等于" | "不低于" | "至少" => ">=",
                "小于等于" | "不高于" => "<=",
                "大于" => ">",
                "小于" => "<",
                v => v,
            };
            filters.push((c[1].into(), op.into(), c[3].trim_end_matches('.').into()));
        }
        if !filters
            .iter()
            .any(|(column, _, _): &(String, String, String)| {
                column == "状态" || column.eq_ignore_ascii_case("status")
            })
            && (s.contains("已支付") || s.contains("已付款"))
        {
            filters.push((
                "状态".into(),
                "=".into(),
                if s.contains("已支付") {
                    "已支付"
                } else {
                    "已付款"
                }
                .into(),
            ));
        }
        for c in re(r#"(?i)([a-z_][a-z_0-9]*|地区|状态|部门|类别|城市|产品|门店)\s*(not\s+in|in|属于|不属于)\s*[(（\[]([^）)\]]+)[）)\]]"#).captures_iter(s){
            let values=c[3].split([',','，','、']).map(|v|v.trim().trim_matches(['"', '“','”','\''])).collect::<Vec<_>>();
            if values.iter().any(|v|v.is_empty()){unsupported=Some("集合过滤字段含空值，无法核实。");}
            filters.push((c[1].to_owned(),if c[2].starts_with('不') || c[2].to_lowercase().starts_with("not") {"not in"}else{"in"}.to_owned(),values.join("\u{1f}")));
        }
        if s.contains("排除") {
            unsupported = Some("请将排除条件写为 != 或 not in (...)，以便独立核对。");
        }
        if filters.len() > 1 && (s.contains("或") || s.to_uppercase().contains(" OR ")) {
            unsupported = Some("多个筛选条件目前需明确为同时满足，单字段多值可用 in (...)。");
        }
        if filters.is_empty()
            && [
                "筛选",
                "仅保留",
                "只保留",
                "仅统计",
                "只统计",
                "过滤",
                "条件为",
            ]
            .iter()
            .any(|v| s.contains(v))
        {
            unsupported = Some("筛选条件不明确，无法验收过滤后的汇总。");
        }
        Some(Self {
            keys,
            distinct,
            dedup,
            unsupported,
            measure,
            product,
            metrics,
            filters,
            precision,
        })
    }
    pub(super) fn value(&self, m: Metric, bucket: &super::Bucket) -> Result<i128, String> {
        let sum = bucket.sum;
        let n = bucket.count;
        let raw = match m {
            Metric::Min => bucket.min.ok_or("缺少最小值")?,
            Metric::Max => bucket.max.ok_or("缺少最大值")?,
            Metric::Distinct => return Ok(bucket.distinct.len() as i128 * SCALE),
            Metric::Count => return Ok(n * SCALE),
            Metric::Sum => sum,
            Metric::SumProduct => bucket.product,
            Metric::Mean => sum,
        };
        let places = if m == Metric::Mean || self.metrics.len() == 1 {
            self.precision.unwrap_or(9)
        } else {
            9
        };
        let unit = 10_i128.pow(9 - places);
        let divisor = if m == Metric::Mean { n * unit } else { unit };
        let rounded = raw / divisor
            + if (raw % divisor).abs() * 2 >= divisor {
                raw.signum()
            } else {
                0
            };
        rounded
            .checked_mul(unit)
            .ok_or_else(|| format!("数值 {} 超出范围", decimal(raw)))
    }
}

pub(super) fn matches_condition(v: &str, op: &str, target: &str) -> Result<bool, String> {
    let equal = || match (number(v), number(target)) {
        (Ok(a), Ok(b)) => a == b,
        _ => v == target || matches!((v, target), ("paid", "已付款" | "已支付")),
    };
    Ok(match op {
        "in" | "not in" => target.split('\u{1f}').any(|token| token == v) == (op == "in"),
        "!=" => !equal(),
        ">" => number(v)? > number(target)?,
        "<" => number(v)? < number(target)?,
        ">=" => number(v)? >= number(target)?,
        "<=" => number(v)? <= number(target)?,
        _ => equal(),
    })
}
