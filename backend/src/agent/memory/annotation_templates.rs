//! Learn common template sentences from the active list. Store fingerprints only.
use super::annotation_pack::parts;
use crate::db::ScoredMemory;
use parking_lot::Mutex;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    hash::{DefaultHasher, Hash, Hasher},
};

#[derive(Default)]
pub(crate) struct Templates(Mutex<VecDeque<(String, HashSet<u64>)>>);

fn fingerprint(s: &str) -> u64 {
    let mut h = DefaultHasher::new();
    s.trim().hash(&mut h);
    h.finish()
}
fn content(s: &str) -> Option<(&str, &str)> {
    let (_, rest) = s.split_once("」\n")?;
    let (_, body) = rest.split_once('　')?;
    Some((&s[..s.len() - body.len()], body))
}

fn frequent<'a>(bodies: impl Iterator<Item = &'a str>, count: usize) -> HashSet<u64> {
    let mut counts = HashMap::<u64, usize>::new();
    for body in bodies {
        let unique = parts(body)
            .filter(|s| !s.trim().is_empty())
            .map(fingerprint)
            .collect::<HashSet<_>>();
        for h in unique {
            *counts.entry(h).or_default() += 1;
        }
    }
    counts
        .into_iter()
        .filter(|(_, n)| *n >= 3 && n * 2 >= count)
        .map(|(h, _)| h)
        .collect()
}

fn distinct(body: &str, common: &HashSet<u64>) -> Option<String> {
    let mut unique = Vec::new();
    let mut skipped = false;
    for paragraph in body.lines() {
        if paragraph.chars().count() >= 80
            && !paragraph.contains(|c: char| c.is_ascii_digit())
            && !paragraph.contains(['「', '“', '"', '《', '=', '≤', '≥'])
            && parts(paragraph).all(|s| common.contains(&fingerprint(s)))
        {
            skipped = true;
        } else {
            unique.push(paragraph);
        }
    }
    let result = unique.join("\n");
    (skipped
        && !result.trim().is_empty()
        && result.contains(|c: char| c.is_ascii_digit() || matches!(c, '「' | '“' | '《')))
    .then_some(result)
}

fn patterns(notes: &[ScoredMemory]) -> HashSet<u64> {
    frequent(
        notes
            .iter()
            .filter_map(|n| content(&n.memory.content).map(|(_, body)| body)),
        notes.len(),
    )
}

impl Templates {
    pub(crate) fn learn(&self, id: &str, notes: &[ScoredMemory]) {
        let common = patterns(notes);
        let mut store = self.0.lock();
        store.retain(|(owner, _)| owner != id);
        if !common.is_empty() {
            store.push_front((id.to_owned(), common));
            store.truncate(12);
        }
    }
    pub(crate) fn lookup(
        &self,
        id: &str,
        notes: &[ScoredMemory],
        positions: &[usize],
    ) -> Option<String> {
        let stored = self
            .0
            .lock()
            .iter()
            .find(|(owner, _)| owner == id)
            .map(|(_, patterns)| patterns.clone());
        let common = match stored {
            Some(c) => c,
            None if notes.len() >= 3 => patterns(notes),
            _ => return None,
        };
        let mut result = String::new();
        let mut changed = false;
        for (note, i) in notes.iter().zip(positions) {
            result.push_str(&format!("- [注释 {i}] "));
            let text = &note.memory.content;
            if let Some((head, body)) = content(text)
                .and_then(|(head, s)| distinct(s, &common).map(|specific| (head, specific)))
            {
                result.push_str(head);
                result.push_str(&body);
                changed = true;
            } else {
                result.push_str(text);
            }
            result.push('\n');
        }
        changed.then_some(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinguish_shared_paragraphs_from_values_and_quoted_labels() {
        let base = "这是许多笔记中都有的通用归档步骤。".repeat(9);
        let values = [
            format!("{base}\n「蓝线」共十二站。"),
            format!("{base}\n单价 76 元。"),
            format!("{base}\n单价 29 元。"),
        ];
        let set = frequent(values.iter().map(String::as_str), values.len());
        assert_eq!(
            distinct(&values[0], &set).as_deref(),
            Some("「蓝线」共十二站。")
        );
        assert_eq!(distinct(&values[1], &set).as_deref(), Some("单价 76 元。"));
        assert!(distinct(&base, &set).is_none());
        assert!(distinct(&format!("{base}仍须审批。\n最多 12 人"), &set).is_none());
    }
}
