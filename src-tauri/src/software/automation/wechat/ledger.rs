//! Match the ordered tail of the same conversation. UIA row IDs may be recycled,
//! and a repeated text value by itself is not evidence of another send.
use sha2::{Digest, Sha256};
use yilian_backend::software::WechatAppend;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Delivery {
    Clear,
    Pending,
    Failed,
}

pub(super) struct Row {
    pub id: Vec<i32>,
    pub digest: [u8; 32],
    pub outgoing: bool,
    pub delivery: Delivery,
    pub time_marker: bool,
    pub text_row: bool,
}

impl Row {
    pub(super) fn new(id: Vec<i32>, text: &str, outgoing: bool, delivery: Delivery) -> Self {
        Self {
            id,
            digest: fingerprint(text),
            outgoing,
            delivery,
            time_marker: false,
            text_row: true,
        }
    }
    fn same(&self, other: &Self) -> bool {
        self.id == other.id && self.digest == other.digest
    }
}

pub(super) fn fingerprint(text: &str) -> [u8; 32] {
    Sha256::digest(text.as_bytes()).into()
}

pub(super) fn matches(rows: &[Row], digest: &[u8; 32]) -> usize {
    rows.iter()
        .filter(|row| row.text_row && &row.digest == digest)
        .count()
}

#[derive(PartialEq, Eq, Debug)]
pub(super) enum Evidence<'a> {
    Waiting,
    Inconclusive,
    Failed,
    Appended(&'a [i32], Option<WechatAppend>),
}

pub(super) fn compare<'a>(
    before: &[Row],
    after: &'a [Row],
    digest: &[u8; 32],
    cleared: bool,
) -> Evidence<'a> {
    let (start, evidence) = if before.is_empty() {
        (0, None)
    } else if let Some(index) = after
        .iter()
        .rposition(|row| row.same(before.last().unwrap()))
    {
        if after.iter().filter(|row| row.id == after[index].id).count() != 1 {
            return Evidence::Inconclusive;
        }
        // A height change may remove leading items or bring older ones back into view.
        // Every shared row up to the anchor must still be in its original order.
        let overlap = before.len().min(index + 1);
        if before
            .iter()
            .rev()
            .zip(after[..=index].iter().rev())
            .take(overlap)
            .any(|(a, b)| !a.same(b))
        {
            return Evidence::Inconclusive;
        }
        (index + 1, Some(WechatAppend::TailOverlap))
    } else {
        // No common tail remains. Only a newly exposed, current minute separator
        // immediately followed by the matching bubble can establish chronology.
        let Some(i) = after.iter().rposition(|r| r.time_marker) else {
            return Evidence::Inconclusive;
        };
        let marker = &after[i];
        if marker.id.is_empty()
            || before
                .iter()
                .any(|r| r.id == marker.id || !r.text_row && r.digest == marker.digest)
            || after[i + 1..]
                .iter()
                .any(|r| before.iter().any(|old| old.id == r.id))
            || !after
                .get(i + 1)
                .is_some_and(|r| r.text_row && &r.digest == digest && r.outgoing)
        {
            return Evidence::Inconclusive;
        }
        (i + 1, Some(WechatAppend::FreshTimeMarker))
    };
    let mut candidates = after[start..]
        .iter()
        .filter(|item| item.text_row && &item.digest == digest && item.outgoing);
    let Some(new) = candidates.next() else {
        return Evidence::Waiting;
    };
    if candidates.next().is_some()
        || new.id.is_empty()
        || before.iter().any(|old| old.id == new.id)
        || after.iter().filter(|item| item.id == new.id).count() != 1
    {
        return Evidence::Inconclusive;
    }
    match new.delivery {
        Delivery::Failed => Evidence::Failed,
        Delivery::Pending => Evidence::Waiting,
        Delivery::Clear if cleared => Evidence::Appended(&new.id, evidence),
        Delivery::Clear => Evidence::Waiting,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(id: i32, text: &str) -> Row {
        Row::new(vec![42, id], text, true, Delivery::Clear)
    }

    #[test]
    fn a_new_outgoing_duplicate_is_distinct_from_an_old_or_incoming_copy() {
        let digest = fingerprint("same");
        let before = vec![message(1, "other"), message(2, "same")];
        assert_eq!(matches(&before, &digest), 1);
        assert_eq!(compare(&before, &before, &digest, true), Evidence::Waiting);
        let mut after = vec![message(2, "same"), message(3, "same")];
        after[1].outgoing = false;
        assert_eq!(compare(&before, &after, &digest, true), Evidence::Waiting);
        after.push(message(4, "same"));
        assert_eq!(compare(&before, &after, &digest, false), Evidence::Waiting);
        assert_eq!(
            compare(&before, &after, &digest, true),
            Evidence::Appended(&[42, 4], Some(WechatAppend::TailOverlap))
        );
        assert_eq!(matches(&after, &digest), 3);
        after[2].delivery = Delivery::Pending;
        assert_eq!(compare(&before, &after, &digest, true), Evidence::Waiting);
        after[2].delivery = Delivery::Failed;
        assert_eq!(compare(&before, &after, &digest, true), Evidence::Failed);
    }

    #[test]
    fn identical_visible_count_can_hide_a_new_outgoing_bubble() {
        let digest = fingerprint("repeat");
        let before = [message(1, "repeat"), message(2, "anchor")];
        let mut after = [message(2, "anchor"), message(3, "repeat")];
        assert_eq!(matches(&before, &digest), matches(&after, &digest));
        assert_eq!(
            compare(&before, &after, &digest, true),
            Evidence::Appended(&[42, 3], Some(WechatAppend::TailOverlap))
        );
        after[0] = message(4, "12:34");
        assert_eq!(
            compare(&before, &after, &digest, true),
            Evidence::Inconclusive
        );
        after[0].time_marker = true;
        after[0].text_row = false;
        assert_eq!(
            compare(&before, &after, &digest, true),
            Evidence::Appended(&[42, 3], Some(WechatAppend::FreshTimeMarker))
        );
        after[1].outgoing = false;
        assert_eq!(
            compare(&before, &after, &digest, true),
            Evidence::Inconclusive
        );
        after[1].outgoing = true;
        after[0].id = before[0].id.clone();
        assert_eq!(
            compare(&before, &after, &digest, true),
            Evidence::Inconclusive
        );
    }

    #[test]
    fn ambiguous_rows_recycled_ids_or_history_changes_never_confirm_sending() {
        let digest = fingerprint("new");
        let before = [message(1, "old"), message(2, "other")];
        for after in [
            vec![message(10, "new")],
            vec![message(2, "other"), message(1, "new")],
            vec![
                message(1, "changed"),
                message(2, "other"),
                message(3, "new"),
            ],
            vec![message(2, "other"), message(3, "new"), message(4, "new")],
        ] {
            assert_eq!(
                compare(&before, &after, &digest, true),
                Evidence::Inconclusive
            );
        }
        assert_eq!(
            compare(&[], &[message(1, "new ")], &digest, true),
            Evidence::Waiting
        );
        assert_eq!(
            compare(&[], &[message(1, "new")], &digest, true),
            Evidence::Appended(&[42, 1], None)
        );
    }
}
