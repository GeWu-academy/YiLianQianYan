pub(super) fn annotation_followup(text: &str) -> bool {
    let short = text.trim().trim_end_matches(['。', '？', '?', '！', '!']);
    if short.chars().nth(64).is_some() {
        return false;
    }
    let has = |terms: &str| terms.split_whitespace().any(|s| short.contains(s));
    // A fresh selection wins even when the question also says “这条注释”.
    if has("换个话题 换话题 另外一个问题 先不说 不要用 不要参考 不要再 别用 忽略 不用 不看 不考虑 换一组 换两条 其他注释 别的注释 最新 刚同步")
        || (has("注释 批注 旁注") && short.contains(['「', '“', '"', '`', '『', '《']))
    {
        return false;
    }
    if has("这条注释 那条注释 这一条注释 这条批注 那条批注 这两条 那两条 前两条 这几条 那几条 刚才两条 上面两条 它们 两者 二者 前者 后者")
        || matches!(
            short,
            "为什么" | "为什么呢" | "具体点" | "展开说" | "继续" | "再解释一下" | "再来一个"
                | "接着来" | "按刚才的来" | "合起来呢" | "加起来呢"
        )
    {
        return true;
    }
    let rest = short
        .trim_start_matches('那')
        .trim_start_matches(['，', ',', ' ']);
    // Match a reference to an item, not the start of a new subject such as
    // “第九条公交路线”. The database resolves the ordinal in the original group.
    if rest.starts_with('第') {
        static PICKS: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            regex::Regex::new(concat!(
                r"^第\s*[0-9零〇一二两三四五六七八九十百千]+\s*条",
                r"(?:[\s和、与及跟或,，]+第\s*[0-9零〇一二两三四五六七八九十百千]+\s*条)*",
                r"[\s，,]*(?:的|分别|各自|请|只看|只说|只讲|只给|仅说|仅看|只要|仅给|是什么|是哪个|怎么理解|是什么意思|讲了什么|说了什么|有什么区别|结论|要点|内容|注释|批注|核对码|编号|数值|答案|呢|\s)*$"
            )).unwrap()
        });
        return PICKS.is_match(rest);
    }
    if let Some(term) = ["只看", "只说", "仅看", "仅说", "只讲", "只要", "只问"]
        .iter()
        .find_map(|prefix| rest.strip_prefix(prefix))
    {
        return !term.trim().is_empty()
            && !has("文件 网页 搜索 打开 待办 提醒 日程 会议 代码 文档 聊天记录");
    }
    // Keep missing-input questions tied to the last synthesis only when they
    // stand alone. A new subject can also contain “缺什么条件”.
    let retry = [
        "再综合一遍",
        "再综合一下",
        "再算一遍",
        "重新算一下",
        "再算一次",
        "再算算",
        "重新算一遍",
        "重算一下",
    ]
    .into_iter()
    .find_map(|prefix| rest.strip_prefix(prefix));
    let check = retry
        .unwrap_or(rest)
        .trim_start_matches(['，', ',', '：', ':', ' '])
        .trim_end_matches('呢');
    if (retry.is_some() && check.is_empty())
        || matches!(
            check,
            "哪些能确定"
                | "哪些可以确定"
                | "哪些还能确定"
                | "哪些不能确定"
                | "哪些无法确定"
                | "哪些能算"
                | "哪些不能算"
                | "缺什么条件"
                | "还缺什么条件"
                | "缺哪些条件"
                | "还缺哪些条件"
                | "缺了什么条件"
                | "缺什么"
                | "还缺什么"
                | "还能算吗"
                | "这样还能算吗"
                | "现在还能算吗"
                | "还能算出来吗"
                | "能算出来吗"
        )
    {
        return true;
    }
    if matches!(rest.trim_end_matches('呢'), "这条" | "第一个" | "第二个")
        || "再举 举个例 举个反例 换个例 用它 根据它 最后一条 合起来算 放在一起"
            .split_whitespace()
            .any(|s| rest.starts_with(s))
    {
        return true;
    }
    // Retain the two operands for a hypothetical change, not a new scheduling request.
    (rest.starts_with("如果") || rest.starts_with("假如") || rest.starts_with("要是"))
        && has("改成 改为 换成 换为 变成 变为 增加到 减少到 暂按 临时补充 补充为 假设为")
        && !has("日程 提醒 待办 会议 闹钟")
}
