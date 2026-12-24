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
