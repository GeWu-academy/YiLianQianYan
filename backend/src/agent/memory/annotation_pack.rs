//! Local projection for large annotation sets. Entries have already passed the
//! conversation, permission, validity and revision checks in the database.
use crate::db::ScoredMemory;
use parking_lot::Mutex;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fmt::Write,
};

/// The owner is the running profile. Never persist model summaries in user memory.
#[derive(Default)]
pub(crate) struct PageSummaries(Mutex<VecDeque<([u8; 32], CachedPage)>>);
#[derive(Clone)]
pub(crate) enum CachedPage {
    Summary(String),
    Split,
}

impl PageSummaries {
    pub(crate) fn key(conversation: &str, model: &str, question: &str, page: &str) -> [u8; 32] {
        let mut h = Sha256::new();
        for value in [conversation, model, question, page] {
            h.update(value.len().to_le_bytes());
            h.update(value.as_bytes());
        }
        h.finalize().into()
    }
    pub(crate) fn get(&self, key: &[u8; 32]) -> Option<CachedPage> {
        let mut pages = self.0.lock();
        let i = pages.iter().position(|(k, _)| k == key)?;
        let hit = pages.remove(i)?;
        let result = hit.1.clone();
        pages.push_front(hit);
        Some(result)
    }
    pub(crate) fn put(&self, key: [u8; 32], summary: CachedPage) {
        let mut pages = self.0.lock();
        pages.retain(|(k, _)| k != &key);
        pages.push_front((key, summary));
        pages.truncate(96);
    }
}

fn quotes(text: &str) -> impl Iterator<Item = &str> {
    static QUOTES: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r#"[「『“"]([^」』”"\n]{2,80})[」』”"]"#).unwrap()
    });
    QUOTES
        .captures_iter(text)
        .filter_map(|c| c.get(1).map(|m| m.as_str().trim()))
}

/// Explicit focus in a full-scope request. Walk references in either direction.
/// Without a named focus, keep every note. Never use similarity top-k for a roll-up.
pub(crate) fn focus(query: &str, notes: &[ScoredMemory]) -> Option<Vec<usize>> {
    if notes.len() <= 8
        || ![
            "只分析",
            "只关注",
            "只关心",
            "仅关注",
            "仅分析",
            "仅计算",
            "只计算",
            "只回答",
            "只汇总",
            "只核对",
            "只查",
            "仅汇总",
            "针对",
        ]
        .iter()
        .any(|s| query.contains(s))
        || ["逐条", "每条", "所有核对码", "各组", "各个项目"]
            .iter()
            .any(|s| query.contains(s))
    {
        return None;
    }
    let targets = quotes(query).collect::<Vec<_>>();
    let docs = notes
        .iter()
        .map(|n| n.memory.content.as_str())
        .collect::<Vec<_>>();
    let chosen = linked(&targets, &docs);
    (!chosen.is_empty() && chosen.len() < docs.len()).then_some(chosen)
}

fn linked(targets: &[&str], docs: &[&str]) -> Vec<usize> {
    if targets.is_empty() {
        return vec![];
    }
    let mut links: HashMap<&str, Vec<usize>> = HashMap::new();
    let mut queue = VecDeque::new();
    let mut found = vec![false; docs.len()];
    for (index, doc) in docs.iter().enumerate() {
        for name in quotes(doc) {
            links.entry(name).or_default().push(index);
        }
        if targets.iter().any(|s| doc.contains(s)) {
            found[index] = true;
            queue.push_back(index);
        }
    }
    let mut visited = HashSet::new();
    while let Some(i) = queue.pop_front() {
        for name in quotes(docs[i]) {
            if !visited.insert(name) {
                continue;
            }
            for &j in &links[name] {
                if !found[j] {
                    found[j] = true;
                    queue.push_back(j);
                }
            }
        }
    }
    found
        .iter()
        .enumerate()
        .filter_map(|(i, hit)| hit.then_some(i))
        .collect()
}

pub(super) fn parts(text: &str) -> impl Iterator<Item = &str> {
    text.split_inclusive(['\n', '。', '！', '？', '；'])
        .filter(|s| !s.is_empty())
}

/// Factor only identical whole sentences. Keep short facts, signs, decimals,
/// negations, order and the number of repetitions under their original IDs.
pub(crate) fn compact<'a>(docs: impl Iterator<Item = (usize, &'a str)> + Clone) -> String {
    let mut counts: HashMap<&str, (usize, usize)> = HashMap::new();
    for (_, doc) in docs.clone() {
        for span in parts(doc).filter(|s| s.len() >= 36) {
            counts.entry(span).or_default().0 += 1;
        }
    }
    let mut dictionary = String::new();
    let mut rows = String::new();
    let mut next = 1;
    let mut sequences: Vec<std::ops::Range<usize>> = Vec::new();
    let mut finish = |start: &mut Option<usize>, end: usize| {
        if let Some(i) = start.take().filter(|i| end - i >= 32) {
            sequences.push(i..end);
        }
    };
    for (pos, doc) in docs {
        let mut start = None;
        let _ = write!(rows, "[注释 {pos}] ");
        let mut it = parts(doc).peekable();
        while let Some(span) = it.next() {
            if let Some((_, id)) = counts.get_mut(span).filter(|v| v.0 >= 3) {
                if *id == 0 {
                    *id = next;
                    next += 1;
                    let _ = writeln!(dictionary, "§{id}={span}");
                }
                let mut times = 1;
                while it.peek() == Some(&span) {
                    it.next();
                    times += 1;
                }
                start.get_or_insert(rows.len());
                let _ = write!(rows, "§{id}");
                if times > 1 {
                    let _ = write!(rows, "×{times}");
                }
                rows.push(' ');
            } else {
                finish(&mut start, rows.len());
                rows.push_str(span);
            }
        }
        finish(&mut start, rows.len());
        rows.push('\n');
    }
    if dictionary.is_empty() {
        return rows;
    }
    // A complete paragraph can consist of a long run of shared sentences.
    // Factor only spans generated above; user text never becomes a macro.
    let mut runs: HashMap<&str, (usize, usize)> = HashMap::new();
    for range in &sequences {
        runs.entry(&rows[range.clone()]).or_default().0 += 1;
    }
    let mut compressed = String::with_capacity(rows.len());
    let mut offset = 0;
    for range in sequences {
        let key = &rows[range.clone()];
        let Some((_, id)) = runs.get_mut(key).filter(|pair| pair.0 >= 3) else {
            continue;
        };
        if *id == 0 {
            *id = next;
            next += 1;
            let _ = writeln!(dictionary, "§{id}={key}");
        }
        compressed.push_str(&rows[offset..range.start]);
        let _ = write!(compressed, "§{id} ");
        offset = range.end;
    }
    compressed.push_str(&rows[offset..]);
    format!("相同原句只列一次。§编号指代原句，×表示重复次数，不是数据倍率。\n{dictionary}各条原记录：\n{compressed}")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dictionary_keeps_tail_values_and_opposite_statements() {
        let shared = "这是原始报告中每段都会保留的一行说明文字。";
        let docs: Vec<_> = (1..=320)
            .map(|i| {
                format!(
                    "{}编号{i}。数值为 -1.50。{}适用。",
                    shared.repeat(20),
                    if i % 2 == 0 { "不" } else { "" }
                )
            })
            .collect();
        let output = compact(docs.iter().enumerate().map(|(i, s)| (i + 1, s.as_str())));
        assert_eq!(output.matches(shared).count(), 1);
        assert_eq!(output.matches("不适用").count(), 160);
        assert_eq!(output.matches("-1.50").count(), 320);
        assert!(output.contains("编号320") && output.contains("§1×20"));
    }
    #[test]
    fn repeated_paragraphs_keep_sentence_order_and_unique_suffixes() {
        let paragraph = (1..=15)
            .map(|i| format!("归档说明第{i}段均保留原始来源和时间。"))
            .collect::<String>();
        let docs = (1..=400)
            .map(|i| format!("{paragraph}第{i}场独立观测。"))
            .collect::<Vec<_>>();
        let packed = compact(docs.iter().enumerate().map(|(i, s)| (i + 1, s.as_str())));
        assert_eq!(packed.matches("§1 §2 §3").count(), 1);
        assert!(packed.contains("[注释 400] §16 第400场独立观测。"));
        assert_eq!(packed.matches("场独立观测").count(), 400);
    }
    #[test]
    fn references_link_across_pages_and_stop_at_unrelated_projects() {
        let docs = [
            "摘录「青桥」\n对应「设备B」",
            "无关项目",
            "摘录「设备B」\n调用「路线C」",
            "摘录「路线C」\n3 小时",
        ];
        assert_eq!(linked(&["青桥"], &docs), [0, 2, 3]);
    }
    #[test]
    fn reuse_requires_the_same_conversation_model_question_and_current_page() {
        let cache = PageSummaries::default();
        let key = PageSummaries::key;
        cache.put(key("a", "m", "q", "1:3"), CachedPage::Summary("c".into()));
        assert!(
            matches!(cache.get(&key("a","m","q","1:3")),Some(CachedPage::Summary(v)) if v=="c")
        );
        cache.put(key("a", "m", "q", "1:3"), CachedPage::Split);
        assert!(matches!(
            cache.get(&key("a", "m", "q", "1:3")),
            Some(CachedPage::Split)
        ));
        for k in [
            key("b", "m", "q", "1:3"),
            key("a", "n", "q", "1:3"),
            key("a", "m", "u", "1:3"),
            key("a", "m", "q", "1:4"),
        ] {
            assert!(cache.get(&k).is_none());
        }
    }
}
