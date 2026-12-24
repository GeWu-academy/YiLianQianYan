//! Selection-aware lookup for questions about the current chat's synchronized notes.
//! Counts, membership and active versions come from one SQLite snapshot.
use super::{lexical::LexicalQuery, read_memory, Database, MemoryScope, ScoredMemory};
use rusqlite::params;
use serde::Serialize;

#[derive(PartialEq, Eq, Clone, Copy, Debug)]
pub(crate) enum AnnotationRequest {
    Count,
    Latest,
    Topic,
    List,
}

pub(crate) fn skip_annotations(text: &str) -> bool {
    if "添加注释 加注释 写注释 生成注释 注释掉 代码注释"
        .split_whitespace()
        .any(|s| text.contains(s))
    {
        return true;
    }
    text.split(['，', ',', '。', '；', '！', '？'])
        .any(|clause| {
            let Some(start) = [
                "不要引用",
                "不要用",
                "不要参考",
                "别用",
                "不用我的",
                "忽略",
                "不看",
            ]
            .iter()
            .filter_map(|k| clause.find(k))
            .min() else {
                return false;
            };
            ["注释", "批注", "旁注"]
                .iter()
                .any(|k| clause[start..].contains(k))
        })
}

pub(crate) fn annotation_request(text: &str) -> Option<AnnotationRequest> {
    let has = |terms: &str| terms.split_whitespace().any(|s| text.contains(s));
    if !has("注释 批注 旁注") || skip_annotations(text) {
        return None;
    }
    if count_only(text) {
        Some(AnnotationRequest::Count)
    }else if has("哪些 所有 全部 全量 每条 每一条 整段 几条 列出 总结 汇总 综述 综合 汇合 结合 合并 一起 合起来 对比 比较 关联 两条 多条 这些 几个 两个 分别 异同 这几条 各自 两者"){
        Some(AnnotationRequest::List)
    }else if !ordinals(text).is_empty(){
        Some(AnnotationRequest::Topic)
    }else if has("最新 最近 刚才 刚刚 刚同步 上一条 这一条 那一条 这条 那条 这个注释 那个注释"){
        Some(AnnotationRequest::Latest)
    }else if text.contains(['「','“','"','`','《','『']) || has("同步 记忆 刚写 刚加 我的 之前 根据 按照 引用 查看 回忆 笔记 记得 里的 中的 那个 的注释 的批注 哪条 撤回 还在"){
        Some(AnnotationRequest::Topic)
    }else{None}
}

fn count_only(text: &str) -> bool {
    static COUNT: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(concat!(
            r"^(?:请问|请|帮我|告诉我|统计一下|统计|看一下|看看|查一下|查查|我|当前|目前|现在|本|当前这|这|这个|这段|轮|段|个|对话|会话|聊天|里|中|内|的|还|已|仍|在|经|有效|同步|所有|全部|一共|总共|总计|共有|共|有|只说|只要|只给|只回答|仅回答|仅返回|只返回|只报|只需|数字|条数|数量|总数|一下|现有|注释|批注|旁注|几条|几份|几个|多少|条|是|呢|吗|了|[\s,，？?。！!])+$"
        )).unwrap()
    });
    ["几条", "多少", "总数", "条数", "数量", "几个"]
        .iter()
        .any(|s| text.contains(s))
        && COUNT.is_match(text)
        && !text.contains("未同步")
}

/// A quote used as a grouping key after "综合全部注释" does not restrict
/// membership. A qualifier before the quantifier ("「k」的所有注释") does.
fn whole_list(text: &str) -> bool {
    for (pos, word) in ["全部", "所有", "每条", "每一条", "全量"]
        .iter()
        .flat_map(|word| text.match_indices(*word))
    {
        let prefix = &text[..pos];
        if !names(prefix).is_empty()
            || prefix.ends_with("的")
                && ![
                    "对话的",
                    "会话的",
                    "当前的",
                    "我的",
                    "同步的",
                    "这里的",
                    "本轮的",
                ]
                .iter()
                .any(|s| prefix.ends_with(s))
        {
            continue;
        }
        let mut tail = &text[pos + word.len()..];
        while let Some(modifier) = ["的", "已", "有效", "同步", "本对话", "当前", " "]
            .iter()
            .find(|s| tail.starts_with(**s))
        {
            tail = &tail[modifier.len()..];
        }
        if ["注释", "批注", "旁注"].iter().any(|s| tail.starts_with(s)) {
            return !["仅看", "仅限", "只看", "只用", "只取", "仅取", "限定为"]
                .iter()
                .any(|s| tail.contains(s));
        }
    }
    false
}

fn names(text: &str) -> Vec<&str> {
    let mut selectors = Vec::new();
    let mut rest = text;
    let pairs = [
        ('「', '」'),
        ('“', '”'),
        ('『', '』'),
        ('"', '"'),
        ('`', '`'),
        ('《', '》'),
    ];
    while let Some((i, open)) = rest
        .char_indices()
        .find(|(_, c)| pairs.iter().any(|(l, _)| l == c))
    {
        let close = pairs.iter().find(|(l, _)| *l == open).unwrap().1;
        rest = &rest[i + open.len_utf8()..];
        if let Some((term, tail)) = rest.split_once(close) {
            let term = term.trim();
            if !term.is_empty() && !selectors.contains(&term) {
                selectors.push(term);
            }
            rest = tail;
        }
    }
    selectors
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Ordinal {
    Number(usize),
    Last,
}

fn ordinals(text: &str) -> Vec<Ordinal> {
    static INDEX: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(
            r"第\s*([0-9零〇一二两三四五六七八九十百千]+)\s*[条个]|最后一条|前者|后者",
        )
        .unwrap()
    });
    INDEX
        .captures_iter(text)
        .filter_map(|m| match &m[0] {
            "最后一条" | "后者" => Some(Ordinal::Last),
            "前者" => Some(Ordinal::Number(1)),
            _ => ordinal_number(&m[1]),
        })
        .collect()
}

fn ordinal_number(n: &str) -> Option<Ordinal> {
    if n.is_empty() {
        return None;
    }
    if let Ok(index) = n.parse::<usize>() {
        return Some(Ordinal::Number(index));
    }
    let mut total = 0;
    let mut digit = 0;
    for ch in n.chars() {
        let scale = match ch {
            '十' => 10,
            '百' => 100,
            '千' => 1000,
            '两' => {
                digit = 2;
                continue;
            }
            '〇' => {
                digit = 0;
                continue;
            }
            _ => {
                digit = "零一二三四五六七八九".chars().position(|c| c == ch)?;
                continue;
            }
        };
        total += digit.max(1) * scale;
        digit = 0;
    }
    Some(Ordinal::Number(total + digit))
}

/// A positional follow-up uses the order requested by the user, not write time.
pub(crate) fn note_query<'a>(message: &str, query: &'a str) -> std::borrow::Cow<'a, str> {
    if message != query && annotation_request(query).is_some() {
        let which = ordinals(message);
        if !which.is_empty() {
            let keys = names(query);
            if whole_list(query) || keys.is_empty() {
                let list = which
                    .iter()
                    .map(|pos| match pos {
                        Ordinal::Number(index) => format!("第{index}条"),
                        Ordinal::Last => "最后一条".to_owned(),
                    })
                    .collect::<Vec<_>>()
                    .join("、");
                return format!("{list}同步注释").into();
            }
            let selected = which
                .iter()
                .filter_map(|pos| match pos {
                    Ordinal::Number(index) => index.checked_sub(1).and_then(|i| keys.get(i)),
                    Ordinal::Last => keys.last(),
                })
                .map(|key| format!("「{key}」"))
                .collect::<Vec<_>>();
            if !selected.is_empty() {
                return format!("{}的注释", selected.join("、")).into();
            }
            return "第0条同步注释".into();
        }
        let short = message
            .trim()
            .trim_start_matches(['那', '，', ' '])
            .trim_end_matches(['呢', '？', '?', '。']);
        if let Some(term) = ["只看", "只说", "仅看", "仅说", "只讲", "只要", "只问"]
            .iter()
            .find_map(|p| short.strip_prefix(p))
        {
            let term = term.trim();
            if !term.is_empty() && !["结论", "结果", "要点", "答案", "数字", "重点"].contains(&term)
            {
                return format!("{term}的注释").into();
            }
        }
    }
    query.into()
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct NoteScope {
    pub positions: Vec<usize>,
    pub count_only: bool,
    /// One-based position in the full active list, not the length of this result.
    pub source_position: Option<usize>,
    pub active_total: usize,
    pub matched: usize,
    pub supplied: usize,
    pub targets: Vec<SelectionStatus>,
}
#[derive(Debug, Clone, Serialize)]
pub(crate) struct SelectionStatus {
    pub quote: String,
    pub active: usize,
    pub withdrawn: usize,
}

#[derive(Clone)]
struct Entry {
    quote: String,
    active: bool,
    memory_id: String,
}

fn position(text: &str, phrase: &str) -> Option<usize> {
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    text.match_indices(phrase).find_map(|(i, _)| {
        let left = phrase.starts_with(word) && text[..i].ends_with(word);
        let right = phrase.ends_with(word) && text[i + phrase.len()..].starts_with(word);
        (!left && !right).then_some(i)
    })
}

impl Database {
    pub(crate) fn conversation_notes(
        &self,
        id: &str,
        question: &str,
        intent: AnnotationRequest,
        batch_size: usize,
    ) -> Result<(Vec<ScoredMemory>, NoteScope), String> {
        let mut db = self.conn();
        let tx = db.transaction().map_err(|e| e.to_string())?;
        let scope = format!("conversation:{id}");
        let now = chrono::Utc::now().timestamp_millis();
        if intent == AnnotationRequest::Count {
            let active_total: usize = tx
                .query_row(
                    "SELECT COUNT(*) FROM chat_annotations a JOIN memories m ON a.memory_id=m.id
                 JOIN memory_governance g ON g.memory_id=m.id
                 WHERE a.conversation_id=?1 AND g.scope=?2 AND m.category='note'
                   AND g.status='active' AND (g.valid_from IS NULL OR g.valid_from<=?3)
                   AND (g.valid_until IS NULL OR g.valid_until>?3)",
                    params![id, scope, now],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
            return Ok((
                Vec::new(),
                NoteScope {
                    positions: Vec::new(),
                    count_only: true,
                    source_position: None,
                    active_total,
                    matched: active_total,
                    supplied: 0,
                    targets: Vec::new(),
                },
            ));
        }
        // Preserve one metadata order while resolving selected names, including
        // duplicate quotes and withdrawal status. No note body is fetched here.
        let mut entries = {
            let mut stmt = tx
                .prepare(
                    "SELECT m.id, a.quote, g.status='active'
                 FROM chat_annotations a JOIN memories m ON a.memory_id=m.id
                 JOIN memory_governance g ON g.memory_id=m.id
                 WHERE a.conversation_id=?1 AND g.scope=?2 AND m.category='note'
                 AND (g.status='withdrawn' OR (g.status='active'
                    AND (g.valid_from IS NULL OR g.valid_from<=?3)
                    AND (g.valid_until IS NULL OR g.valid_until>?3)))
                 ORDER BY m.updated_at DESC,a.rowid DESC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![id, scope, now], |row| {
                    Ok(Entry {
                        memory_id: row.get(0)?,
                        quote: row.get(1)?,
                        active: row.get(2)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        let active_total = entries.iter().filter(|r| r.active).count();
        let mut requested: Vec<String> = names(question).into_iter().map(str::to_owned).collect();
        // A list request must not be narrowed by a selection such as “本对话”.
        let full_list = whole_list(question);
        let by_position = if requested.is_empty() && !full_list {
            ordinals(question)
        } else {
            Vec::new()
        };
        let count_all = ["本对话共有", "一共", "总共", "本对话目前共有"]
            .iter()
            .any(|w| question.contains(w));
        if requested.is_empty() && !full_list && by_position.is_empty() && !count_all {
            let mut found: Vec<_> = entries
                .iter()
                .filter_map(|row| position(question, &row.quote).map(|i| (i, &row.quote)))
                .collect();
            found.sort_by_key(|(i, q)| (*i, std::cmp::Reverse(q.len())));
            let mut until = 0;
            for (i, q) in found {
                if i >= until && !requested.contains(q) {
                    requested.push(q.clone());
                    until = i + q.len();
                }
            }
        }
        let mut targets = Vec::new();
        if !requested.is_empty() {
            for key in &requested {
                let (mut active, mut withdrawn) = (0, 0);
                for row in entries.iter().filter(|r| r.quote == *key) {
                    if row.active {
                        active += 1
                    } else {
                        withdrawn += 1
                    }
                }
                if full_list && active + withdrawn == 0 {
                    continue;
                }
                targets.push(SelectionStatus {
                    quote: key.clone(),
                    active,
                    withdrawn,
                });
            }
            if !full_list {
                entries.retain(|r| requested.contains(&r.quote));
                entries.sort_by_key(|r| requested.iter().position(|key| key == &r.quote));
            }
        }
        entries.retain(|r| r.active);
        let number = |which: &Ordinal| match which {
            Ordinal::Number(n) => *n,
            Ordinal::Last => entries.len(),
        };
        let source_position = if by_position.len() == 1 {
            Some(number(&by_position[0]))
        } else {
            None
        };
        let mut positions = Vec::new();
        if !by_position.is_empty() {
            let mut selected = Vec::new();
            let mut seen = std::collections::HashSet::new();
            for index in by_position.iter().map(number) {
                if let Some(entry) = index.checked_sub(1).and_then(|n| entries.get(n)) {
                    if seen.insert(index) {
                        positions.push(index);
                        selected.push(entry.clone());
                    }
                }
            }
            entries = selected;
        } else if intent == AnnotationRequest::Latest && requested.len() < 2 && !full_list {
            entries.truncate(1);
        }
        let mut values = Vec::with_capacity(entries.len());
        {
            // json_each.key is the position within this batch, not row insertion order.
            let mut statement = tx
                .prepare(
                    "SELECT m.id,m.content,m.category,m.source,m.source_conversation_id,
                        NULL,m.metadata,m.created_at,m.updated_at,g.revision
                 FROM json_each(?1) batch JOIN memories m ON m.id=batch.value
                 JOIN memory_governance g ON g.memory_id=m.id
                 WHERE g.scope=?2 AND g.status='active' AND m.category='note'
                 ORDER BY batch.key",
                )
                .map_err(|e| e.to_string())?;
            for batch in entries.chunks(batch_size.clamp(1, 8)) {
                let ids: Vec<_> = batch.iter().map(|row| row.memory_id.as_str()).collect();
                let json = serde_json::to_string(&ids).map_err(|e| e.to_string())?;
                let rows = statement
                    .query_map(params![json, scope], |row| {
                        Ok(ScoredMemory {
                            memory: read_memory(row)?,
                            scope: MemoryScope::Conversation,
                            revision: row.get(9)?,
                            score: 1.,
                            lexical_score: 1.,
                            vector_score: 0.,
                        })
                    })
                    .map_err(|e| e.to_string())?;
                for row in rows {
                    values.push(row.map_err(|e| e.to_string())?);
                }
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        drop(db);
        if requested.is_empty()
            && by_position.is_empty()
            && !full_list
            && intent == AnnotationRequest::Topic
        {
            let lexical = LexicalQuery::new(question.strip_suffix("的注释").unwrap_or(question));
            for m in &mut values {
                let raw = m
                    .memory
                    .content
                    .replace("AI 辅助注释　", " ")
                    .replace("个人注释　", " ");
                m.lexical_score = lexical.score(&raw);
                m.score = m.lexical_score;
            }
            values.sort_by(|a, b| b.score.total_cmp(&a.score));
            if values.first().is_some_and(|m| m.score > 0.)
                || ["的注释", "的批注", "关于"]
                    .iter()
                    .any(|s| question.contains(s))
            {
                values.retain(|m| m.score > 0.);
            }
        }
        let matched = values.len();
        if by_position.is_empty() {
            positions.extend(1..=matched);
        }
        Ok((
            values,
            NoteScope {
                positions,
                count_only: false,
                source_position,
                active_total,
                matched,
                supplied: matched,
                targets,
            },
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ordered_names_and_references() {
        let q = "结合「速率」和“时间”的注释，分别解释";
        assert_eq!(names(q), ["速率", "时间"]);
        assert_eq!(note_query("那第二条呢", q), "「时间」的注释");
        assert_eq!(note_query("它们的关系呢", q), q);
        assert_eq!(position("book的注释", "k"), None);
        assert_eq!(position("给k的注释", "k"), Some(3));
        assert!(annotation_request("不要参考这两条注释").is_none());
        assert!(annotation_request("「k」的注释还在吗？不要用旧答复").is_some());
    }

    #[test]
    fn only_unqualified_counts_can_skip_loading_notes() {
        for query in [
            "本对话目前共有几条有效同步注释？",
            "同步注释有多少条？只回答数字",
            "当前已同步注释总数",
        ] {
            assert_eq!(
                annotation_request(query),
                Some(AnnotationRequest::Count),
                "{query}"
            );
        }
        for query in [
            "本对话共有几条注释？请列出所有核对码",
            "只看「速率」的注释有多少条？",
            "查看全部注释，给出总条数并计算",
            "注释一共有几条？分别是什么？",
        ] {
            assert_ne!(
                annotation_request(query),
                Some(AnnotationRequest::Count),
                "{query}"
            );
        }
    }

    #[test]
    fn all_records_and_cross_batch_ordinals() {
        for q in [
            "把本对话所有同步注释综合起来，按「时长」分组",
            "综合全部注释，已撤回的「k」现在还有效吗？",
            "根据全部注释核对容量、速率",
        ] {
            assert!(whole_list(q));
            assert_eq!(note_query("那第9条呢", q), "第9条同步注释");
            assert_eq!(note_query("第九条呢", q), "第9条同步注释");
            assert_eq!(note_query("第十七条", q), "第17条同步注释");
        }
        assert!(!whole_list("「k」的所有注释"));
        assert!(!whole_list("只看「k」和「t」的注释"));
        let pair = "比较「甲」「乙」「丙」「丁」「戊」「己」「庚」「辛」「壬」「癸」的注释";
        assert_eq!(note_query("第九条呢", pair), "「壬」的注释");
    }

    #[test]
    fn batch_size_does_not_truncate_active_records() {
        use crate::db::chat_annotations::Selection;
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        let id = db.create_conversation("选段分页").unwrap().id;
        db.conn()
            .execute(
                "INSERT INTO messages(id,conversation_id,role,content,created_at)
            VALUES('lesson',?1,'assistant','实验说明',1)",
                [&id],
            )
            .unwrap();
        for n in 1..=17 {
            let input: Selection = serde_json::from_value(serde_json::json!({
                "message_id":"lesson","quote":format!("选段{n}"),"start":0,"end":4,
                "body":format!("步骤{n}"),"origin":"user","sync_memory":true
            }))
            .unwrap();
            db.add_annotation(&id, input).unwrap();
        }
        for width in [3, 8] {
            let (items, scope) = db
                .conversation_notes(
                    &id,
                    "根据全部注释核对「选段4」",
                    AnnotationRequest::List,
                    width,
                )
                .unwrap();
            assert_eq!(
                (
                    scope.active_total,
                    scope.matched,
                    scope.supplied,
                    items.len()
                ),
                (17, 17, 17, 17)
            );
            assert_eq!(scope.targets[0].active, 1);
            let all = "综合全部注释";
            let selected = note_query("第 3 条和第 17 条分别是什么", all);
            let (pair, meta) = db
                .conversation_notes(&id, &selected, AnnotationRequest::Topic, width)
                .unwrap();
            assert_eq!(meta.positions, [3, 17]);
            assert_eq!(pair[0].memory.id, items[2].memory.id);
            assert_eq!(pair[1].memory.id, items[16].memory.id);
            let (none, count) = db
                .conversation_notes(&id, "同步注释有多少条", AnnotationRequest::Count, width)
                .unwrap();
            assert!(none.is_empty() && count.count_only);
            assert_eq!(
                (count.active_total, count.matched, count.supplied),
                (17, 17, 0)
            );
            let (only, _) = db
                .conversation_notes(
                    &id,
                    &note_query("只说选段8", all),
                    AnnotationRequest::Topic,
                    width,
                )
                .unwrap();
            assert_eq!(only.len(), 1);
            assert!(only[0].memory.content.contains("步骤8"));
            for n in [1, 8, 9, 16, 17] {
                let (one, _) = db
                    .conversation_notes(
                        &id,
                        &format!("第{n}条同步注释"),
                        AnnotationRequest::Topic,
                        width,
                    )
                    .unwrap();
                assert_eq!(one.len(), 1);
                assert_eq!(one[0].memory.id, items[n - 1].memory.id);
            }
        }
    }
}
