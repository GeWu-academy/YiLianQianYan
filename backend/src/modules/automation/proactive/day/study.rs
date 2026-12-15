use super::*;
#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Study {
    goal: String,
    topic: String,
    at: i64,
    sources: Vec<String>,
    conclusion: String,
    verify: String,
}
pub(in crate::modules::automation::proactive) fn investigate(
    server: &AppServer,
    s: &mut State,
    g: &Goal,
    at: i64,
) {
    let f = &g.finding;
    if !matches!(
        f.kind.as_str(),
        "research" | "interest" | "review" | "manual"
    ) && !f.title.contains("复查")
    {
        return;
    }
    let topic = f.title.rsplit('·').next().unwrap_or(&f.title).trim();
    let mut subject = topic;
    for prefix in [
        "请",
        "帮我",
        "持续",
        "继续",
        "留意",
        "关注",
        "研究",
        "调研",
        "我喜欢",
        "我想了解",
        "我对",
    ] {
        subject = subject.trim_start_matches(prefix).trim();
    }
    let mut terms = subject
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| s.chars().count() > 1)
        .take(3)
        .collect::<Vec<_>>();
    if let Some(term) = terms.first().copied().filter(|s| s.chars().count() > 5) {
        if let Some((end, _)) = term.char_indices().nth(4) {
            terms.push(&term[..end]);
        }
    }
    let mut sources = Vec::new();
    let allowed =
        s.settings.accepts("files") && crate::modules::onboarding::allowed(&server.db, "files");
    if allowed && f.workspace_id.is_none() {
        for word in terms {
            if let Ok(hits) = server
                .db
                .search_knowledge_for_module(word, None, "proactive")
            {
                for hit in hits {
                    if sources.len() >= 3 {
                        break;
                    }
                    let summary = format!(
                        "{} · {}",
                        hit.document_name,
                        hit.content
                            .split_whitespace()
                            .collect::<Vec<_>>()
                            .join(" ")
                            .chars()
                            .take(130)
                            .collect::<String>()
                    );
                    if !crate::safety::contains_sensitive_content(&summary)
                        && !sources.contains(&summary)
                    {
                        sources.push(summary);
                    }
                }
            }
        }
    }
    let conclusion = if !allowed {
        "未开启资料整理，只根据原始线索复盘。".into()
    } else if f.workspace_id.is_some() {
        "仅核对项目内已有线索，未引用其他空间的资料。".into()
    } else if sources.is_empty() {
        "当前共享资料中没有匹配片段，尚不能得出新结论。".into()
    } else {
        format!(
            "找到 {} 条相关片段。请先核对它们的适用条件，再判断是否支持原来的猜想。",
            sources.len()
        )
    };
    s.daily.studies.retain(|v| v.goal != g.id);
    s.daily.studies.insert(
        0,
        Study {
            goal: g.id.clone(),
            topic: topic.into(),
            at,
            sources,
            conclusion,
            verify: f.next.clone(),
        },
    );
    s.daily.studies.truncate(20);
}
