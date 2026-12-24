// ============================================================
// Memory context builder — query generation + retrieval + bounded
// context injection for the Agent Runtime.
//
// The builder is deterministic and safety-preserving: it derives a retrieval
// query from the task title / description / step instruction, embeds it when an
// embedding model is configured (falling back to lexical retrieval otherwise),
// retrieves and ranks memories via the existing hybrid retriever, and emits a
// char-safe-truncated context string. Raw embedding vectors are never surfaced.
// ============================================================

use serde::Serialize;

use crate::config::types::ModelConfig;
use crate::db::{Database, MemoryRecallScope, RetrieveQuery, ScoredMemory};
use crate::execution::context_manifest::{ContextManifest, ContextStatus};
use crate::integrations::llm::client::LlmClient;
use crate::integrations::llm::types::ChatMessage;
use crate::integrations::secret::SecretResolver;
use crate::utils::text::truncate_chars;
use std::sync::Arc;

/// Maximum characters of a generated memory retrieval query.
pub const MAX_MEMORY_QUERY_CHARS: usize = 500;

/// Maximum characters of the injected memory context block.
pub const MAX_MEMORY_CONTEXT_CHARS: usize = 4000;

/// Number of top-ranked memories to retrieve and inject.
pub const DEFAULT_TOP_K: usize = 5;

/// Which retrieval mode produced the results (for observability / tests).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MemoryRetrievalMode {
    Lexical,
    Hybrid,
    LexicalFallback,
}

/// The outcome of a memory retrieval for one task step.
#[derive(Debug, Clone)]
pub struct MemoryContext {
    pub(crate) note_scope: Option<crate::db::NoteScope>,
    pub query: String,
    pub mode: MemoryRetrievalMode,
    pub memories: Vec<ScoredMemory>,
    /// Bounded, UI-safe text to inject into the agent's context.
    pub injected_text: String,
    pub manifest: ContextManifest,
}

/// Callers select sources and bounds explicitly. A shared retriever does not
/// make conversation-local, workspace-local or profile memory interchangeable.
pub enum MemoryContextScope<'a> {
    Conversation(&'a str),
    Workspace(&'a str),
    Profile,
}
#[derive(Clone, Copy)]
pub struct MemoryContextPolicy {
    pub top_k: usize,
    pub max_chars: usize,
    pub max_item_chars: usize,
    pub allow_embedding: bool,
    pub restrict_memory: bool,
    pub restrict_knowledge: bool,
    pub include_references: bool,
}
impl Default for MemoryContextPolicy {
    fn default() -> Self {
        Self {
            top_k: DEFAULT_TOP_K,
            max_chars: MAX_MEMORY_CONTEXT_CHARS,
            max_item_chars: MAX_MEMORY_CONTEXT_CHARS,
            allow_embedding: true,
            restrict_memory: false,
            restrict_knowledge: false,
            include_references: false,
        }
    }
}

/// Build a deterministic retrieval query from task + step fields.
///
/// No LLM is involved: the query is a char-safe concatenation of the fields.
pub fn build_memory_query(title: &str, description: &str, instruction: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    let title = title.trim();
    let description = description.trim();
    let instruction = instruction.trim();
    if !title.is_empty() {
        parts.push(title);
    }
    if !description.is_empty() {
        parts.push(description);
    }
    if !instruction.is_empty() {
        parts.push(instruction);
    }
    let joined = parts.join(" ");
    truncate_chars(&joined, MAX_MEMORY_QUERY_CHARS)
}

enum ChatQueryKind {
    Topic,
    RecallPrevious,
    NoTopic,
}

fn chat_query_kind(message: &str) -> ChatQueryKind {
    match message.trim().trim_end_matches(|character: char| {
        character.is_whitespace() || matches!(character, '？' | '?' | '。' | '！' | '!')
    }) {
        "还记得吗"
        | "你还记得吗"
        | "记得吗"
        | "你记得吗"
        | "还记得么"
        | "你还记得么"
        | "之前那个呢"
        | "上次那个呢"
        | "撤回刚才那条"
        | "忘掉刚才那条"
        | "前者"
        | "后者"
        | "第一条"
        | "第二条"
        | "继续"
        | "接着来"
        | "按刚才的来"
        | "还是按之前的来" => ChatQueryKind::RecallPrevious,
        "" | "你好" | "您好" | "谢谢" | "谢谢你" | "好的" | "好" | "收到" | "可以" | "嗯" => {
            ChatQueryKind::NoTopic
        }
        _ => ChatQueryKind::Topic,
    }
}

pub(crate) fn chat_memory_query<'a>(message: &'a str, history: &'a [ChatMessage]) -> &'a str {
    // Follow the contiguous chain of short questions back to the selection.
    // Only reuse the query, so a changed or withdrawn note is re-evaluated.
    if annotation_followup(message) {
        let mut reference = None;
        for prior in history
            .iter()
            .rev()
            .filter(|m| m.role == "user")
            .filter_map(|m| m.content.as_deref())
        {
            if annotation_followup(prior) {
                if crate::db::annotation_request(prior).is_some() {
                    reference.get_or_insert(prior);
                }
                continue;
            }
            if crate::db::annotation_request(prior).is_some() {
                return prior;
            }
            break;
        }
        if let Some(prior) = reference {
            return prior;
        }
    }
    match chat_query_kind(message) {
        ChatQueryKind::Topic => message,
        ChatQueryKind::NoTopic => "",
        ChatQueryKind::RecallPrevious => history
            .iter()
            .rev()
            .filter(|message| message.role == "user")
            .filter_map(|message| message.content.as_deref())
            .find(|text| matches!(chat_query_kind(text), ChatQueryKind::Topic))
            .unwrap_or(""),
    }
}

fn annotation_followup(text: &str) -> bool {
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

/// Render ranked memories into a bounded, human-readable context block.
///
/// Empty input (or no relevant memories) yields an empty string.
pub fn build_context_text(memories: &[ScoredMemory]) -> String {
    if memories.is_empty() {
        return String::new();
    }
    let lines: Vec<String> = memories
        .iter()
        .map(|scored| {
            let category = scored.memory.category.as_str();
            let content = scored.memory.content.trim();
            if category.is_empty() {
                format!("- {content}")
            } else {
                format!("- [{category}] {content}")
            }
        })
        .collect();
    truncate_chars(&lines.join("\n"), MAX_MEMORY_CONTEXT_CHARS)
}

/// Builds and injects memory context for an agent execution.
pub struct MemoryContextBuilder {
    db: Database,
    llm: LlmClient,
    has_embedding: bool,
    embedding_model: String,
}

impl MemoryContextBuilder {
    pub fn new(db: Database, config: &ModelConfig, resolver: Arc<SecretResolver>) -> Self {
        let has_embedding = config.has_embedding()
            && (config.has_local_embedding()
                || crate::modules::onboarding::allowed(&db, "external_model"));
        Self {
            llm: LlmClient::new(config, resolver).with_profile_permissions(db.clone_connection()),
            db,
            has_embedding,
            embedding_model: crate::db::memory_governance::embedding_identity(config),
        }
    }

    /// Retrieve and build the memory context for a task step.
    ///
    /// Retrieval failures are returned as `Err` so the caller can decide to
    /// degrade gracefully (e.g. continue without memory) rather than failing
    /// the whole task.
    pub async fn build(
        &self,
        title: &str,
        description: &str,
        instruction: &str,
    ) -> Result<MemoryContext, String> {
        self.build_for_workspace(title, description, instruction, None)
            .await
    }
    pub async fn build_for_workspace(
        &self,
        title: &str,
        description: &str,
        instruction: &str,
        workspace_id: Option<&str>,
    ) -> Result<MemoryContext, String> {
        let query = build_memory_query(title, description, instruction);
        let scope = workspace_id
            .map(MemoryContextScope::Workspace)
            .unwrap_or(MemoryContextScope::Profile);
        self.build_with_policy(&query, scope, MemoryContextPolicy::default())
            .await
    }

    /// Common retrieval/governance/filtering path for chat and legacy task steps.
    /// Policies only narrow the caller's existing scope; they never mint grants.
    pub async fn build_with_policy(
        &self,
        query: &str,
        scope: MemoryContextScope<'_>,
        policy: MemoryContextPolicy,
    ) -> Result<MemoryContext, String> {
        // A named selection list is structured input. The embedding query cap
        // would otherwise silently drop names near the end of a long request.
        let note_request = match &scope {
            MemoryContextScope::Conversation(id) => {
                crate::db::annotation_request(query).map(|intent| (*id, intent))
            }
            _ => None,
        };
        let query = if note_request.is_some() {
            query.to_owned()
        } else {
            truncate_chars(query, MAX_MEMORY_QUERY_CHARS)
        };
        let mut manifest = ContextManifest::default();
        if !crate::modules::onboarding::allowed(&self.db, "memory") {
            manifest.record(
                "memory_retrieval",
                "profile_preference",
                None,
                ContextStatus::Excluded,
                0,
                Some("Memory retrieval disabled by the local profile"),
            );
            return Ok(MemoryContext {
                note_scope: None,
                query,
                mode: MemoryRetrievalMode::Lexical,
                memories: Vec::new(),
                injected_text: String::new(),
                manifest,
            });
        }
        if policy.restrict_memory {
            manifest.record(
                "memory_retrieval",
                "policy",
                None,
                ContextStatus::Excluded,
                0,
                Some("Memory and knowledge are excluded by this execution's bindings"),
            );
            return Ok(MemoryContext {
                note_scope: None,
                query,
                mode: MemoryRetrievalMode::Lexical,
                memories: Vec::new(),
                injected_text: String::new(),
                manifest,
            });
        }

        let mut query_embedding: Option<Vec<f32>> = None;
        let mut mode = MemoryRetrievalMode::Lexical;

        if let Some((id, intent)) = note_request {
            // Explicit, local annotation questions use a single governed snapshot.
            // The general memory top-k and excerpt budgets do not bound its coverage.
            let width = policy.top_k.clamp(1, 8);
            let (mut memories, mut bounds) =
                self.db.conversation_notes(id, &query, intent, width)?;
            if let Some(selected) = super::annotation_pack::focus(&query, &memories) {
                bounds.positions = selected.iter().map(|&i| bounds.positions[i]).collect();
                let mut selected = selected.into_iter().peekable();
                let mut i = 0;
                memories.retain(|_| {
                    let keep = selected.next_if_eq(&i).is_some();
                    i += 1;
                    keep
                });
                bounds.supplied = memories.len();
            }
            let mut injected_text = String::new();
            let total = memories.len().div_ceil(width);
            let bytes = memories
                .iter()
                .map(|n| n.memory.content.len())
                .sum::<usize>();
            if bytes > 8192 {
                let compact = super::annotation_pack::compact(
                    bounds
                        .positions
                        .iter()
                        .copied()
                        .zip(memories.iter().map(|m| m.memory.content.trim())),
                );
                if compact.len() < bytes {
                    injected_text = compact;
                    manifest.record(
                        "annotation_projection",
                        "shared_sentences",
                        Some(format!("source_bytes:{bytes}")),
                        ContextStatus::Resolved,
                        injected_text.chars().count(),
                        None,
                    );
                }
            }
            let packed = !injected_text.is_empty();
            for (page, chunk) in memories.chunks(width).enumerate() {
                if !packed && total > 1 {
                    injected_text.push_str(&format!("\n[注释批次 {}/{}]\n", page + 1, total));
                }
                for (offset, note) in chunk.iter().enumerate() {
                    let line = format!(
                        "- [注释 {}] {}\n",
                        bounds.positions[page * width + offset],
                        note.memory.content.trim()
                    );
                    manifest.record(
                        "memory",
                        &note.memory.id,
                        Some(note.revision.to_string()),
                        ContextStatus::Resolved,
                        line.chars().count(),
                        None,
                    );
                    if !packed {
                        injected_text.push_str(&line);
                    }
                }
            }
            manifest.record(
                "memory_retrieval",
                "conversation_annotations",
                Some(format!("batches:{total}")),
                ContextStatus::Resolved,
                0,
                None,
            );
            return Ok(MemoryContext {
                query,
                mode,
                memories,
                note_scope: Some(bounds),
                injected_text,
                manifest,
            });
        }
        if policy.allow_embedding && self.has_embedding && !query.is_empty() {
            match tokio::time::timeout(
                std::time::Duration::from_secs(2),
                self.llm.embed_query(&query),
            )
            .await
            {
                Ok(Ok(vector)) => {
                    query_embedding = Some(vector);
                    mode = MemoryRetrievalMode::Hybrid;
                }
                _ => {
                    tracing::debug!("memory query embedding unavailable; lexical fallback");
                    mode = MemoryRetrievalMode::LexicalFallback;
                }
            }
        }

        let retrieval = RetrieveQuery {
            q: query.clone(),
            top_k: policy.top_k.clamp(1, 8),
            category: None,
        };
        let mut recall_scope = MemoryRecallScope {
            exclude_documents: true,
            exclude_knowledge: policy.restrict_knowledge,
            ..Default::default()
        };
        match scope {
            MemoryContextScope::Workspace(workspace) => recall_scope.workspace_id = Some(workspace),
            MemoryContextScope::Conversation(conversation) => {
                recall_scope.conversation_id = Some(conversation);
                recall_scope.include_conversation_pins = true;
            }
            MemoryContextScope::Profile => {}
        }
        let memories = self.db.retrieve_memory_candidates(
            &retrieval,
            query_embedding.as_deref(),
            Some(&self.embedding_model),
            recall_scope,
        )?;
        let max_chars = policy.max_chars.min(MAX_MEMORY_CONTEXT_CHARS);
        let mut injected_text = String::new();
        for m in &memories {
            let remaining = max_chars.saturating_sub(injected_text.chars().count());
            if remaining == 0 {
                manifest.record(
                    "memory",
                    &m.memory.id,
                    Some(m.revision.to_string()),
                    ContextStatus::Excluded,
                    0,
                    Some("Context character budget exhausted"),
                );
                continue;
            }
            let content = m.memory.content.trim();
            let prefix = if policy.include_references {
                format!(
                    "- [{} · {}] (memory_id={}; revision={}) ",
                    m.memory.category,
                    m.scope.label(),
                    m.memory.id,
                    m.revision
                )
            } else {
                format!("- [{} · {}] ", m.memory.category, m.scope.label())
            };
            let item_limit = policy
                .max_item_chars
                .min(remaining.saturating_sub(prefix.chars().count() + 1));
            let truncated = content.chars().count() > item_limit;
            let excerpt = if truncated && policy.include_references {
                "[摘录] "
            } else {
                ""
            };
            let limit = item_limit.saturating_sub(excerpt.chars().count());
            // A long excerpt must never consume the entire budget before the note.
            let content = if truncated && m.memory.is_annotation() {
                if let Some((quote, note)) = content.rsplit_once("」\n") {
                    let title = truncate_chars(quote, limit / 4);
                    truncate_chars(&format!("{title}」\n{note}"), limit)
                } else {
                    truncate_chars(content, limit)
                }
            } else {
                truncate_chars(content, limit)
            };
            let bounded: String = if policy.include_references && content.is_empty() {
                String::new()
            } else {
                format!("{prefix}{excerpt}{content}\n")
                    .chars()
                    .take(remaining)
                    .collect()
            };
            manifest.record(
                "memory",
                &m.memory.id,
                Some(m.revision.to_string()),
                if bounded.is_empty() {
                    ContextStatus::Excluded
                } else if truncated {
                    ContextStatus::Truncated
                } else {
                    ContextStatus::Resolved
                },
                bounded.chars().count(),
                truncated.then_some("Bounded memory excerpt; remaining content omitted"),
            );
            injected_text.push_str(&bounded);
        }
        manifest.record(
            "memory_retrieval",
            "scoped_retriever",
            Some(
                match mode {
                    MemoryRetrievalMode::Lexical => "lexical",
                    MemoryRetrievalMode::Hybrid => "hybrid",
                    MemoryRetrievalMode::LexicalFallback => "lexical_fallback",
                }
                .into(),
            ),
            ContextStatus::Resolved,
            0,
            None,
        );
        Ok(MemoryContext {
            note_scope: None,
            query,
            mode,
            memories,
            injected_text,
            manifest,
        })
    }
}

#[cfg(test)]
#[path = "annotation_scope_tests.rs"]
mod annotation_scope_tests;

#[cfg(test)]
mod context_policy_tests {
    use super::*;
    use crate::db::{memory_governance::WithdrawMemoryRequest, CreateMemoryRequest};
    use crate::integrations::secret::InMemorySecretStore;

    #[test]
    fn narrow_followup_keeps_the_group_and_does_not_capture_another_topic() {
        let all = "综合全部同步注释";
        let history = [ChatMessage::user(all)];
        for (message, query) in [
            ("那第 201 条的结论呢？", "第201条同步注释"),
            ("第二百零一条呢", "第201条同步注释"),
            ("最后一条只说要点", "最后一条同步注释"),
            ("只看「某个选段」呢", "「某个选段」的注释"),
            ("只说时长", "时长的注释"),
            ("第 3 条和第 197 条分别是什么", "第3条、第197条同步注释"),
        ] {
            let anchor = chat_memory_query(message, &history);
            assert_eq!(anchor, all, "{message}");
            assert_eq!(crate::db::note_query(message, anchor), query);
        }
        for question in [
            "第 201 条公交路线",
            "只看文件",
            "换个话题，最后一条",
            "只用当前文档",
        ] {
            assert_eq!(chat_memory_query(question, &history), question);
        }
    }

    #[test]
    fn annotation_synthesis_keeps_the_source_across_missing_conditions_and_late_ordinals() {
        let all = "把本对话所有注释综合起来，算累计注水量、存量和溢出量";
        let mut history = vec![ChatMessage::user(all)];
        for question in [
            "那如果把时间换成 6 分钟呢？",
            "再综合一遍，哪些能确定？",
            "缺什么条件？",
            "这样还能算吗",
            "那第九条呢？",
            "第十七条呢",
            "第 17 条注释是什么？",
            "再算一遍",
        ] {
            assert_eq!(chat_memory_query(question, &history), all, "{question}");
            history.push(ChatMessage::user(question));
        }
        for next in [
            "「k」和「时间」这两条注释呢？",
            "不要再按这两条注释算了",
            "换个话题，缺什么条件？",
            "第九条公交路线怎么走？",
            "申请奖学金还缺什么条件？",
            "再综合一下刚上传的文档",
        ] {
            assert_eq!(chat_memory_query(next, &history), next, "{next}");
        }
        history.push(ChatMessage::user("换个话题，聊聊概率"));
        assert_eq!(chat_memory_query("缺什么条件？", &history), "缺什么条件？");
        assert_eq!(chat_memory_query("第十七条呢", &[]), "第十七条呢");
    }

    #[test]
    fn annotation_followups_keep_the_named_group_until_a_new_topic_or_selection() {
        let pair = "比较「速率」和「时间」的同步注释";
        let single = "「路程」这条注释是什么？";
        let mut history = vec![ChatMessage::user(pair)];
        for question in [
            "把这两条合起来算一下",
            "它们之间是什么关系？",
            "那如果把时间改成 6 分钟呢",
            "那第一条呢？",
            "第二条呢",
            "再举个例子",
        ] {
            assert_eq!(chat_memory_query(question, &history), pair, "{question}");
            history.push(ChatMessage::user(question));
        }
        history.push(ChatMessage::user(pair));
        for next in [
            single,
            "列出我的全部同步注释",
            "不要参考这两条注释",
            "换个话题，举个例子解释抽样",
            "第一个发现这个定律的人是谁？",
            "这条路线怎么走？",
            "那如果把会议时间改成下午呢",
            "给我加一个提醒",
        ] {
            assert_eq!(chat_memory_query(next, &history), next);
        }
        history.push(ChatMessage::user(single));
        assert_eq!(chat_memory_query("按这条注释举个例子", &history), single);
        history.push(ChatMessage::user("今天的作业有几题？"));
        assert_eq!(chat_memory_query("那第二条呢", &history), "那第二条呢");
    }

    #[tokio::test]
    async fn annotation_followups_are_scoped_current_and_not_general_pins() {
        use crate::db::chat_annotations::{Edit, Selection};
        let db = Database::new(std::path::Path::new(":memory:")).unwrap();
        let id = db.create_conversation("矩阵课").unwrap().id;
        let other = db.create_conversation("另一课").unwrap().id;
        db.conn().execute("INSERT INTO messages(id,conversation_id,role,content,created_at) VALUES('a',?1,'assistant','向量的方向和点积',1)",[&id]).unwrap();
        let add = |quote: &str, body: &str| {
            let input:Selection=serde_json::from_value(serde_json::json!({"message_id":"a","quote":quote,"start":0,"end":2,"body":body,"origin":"ai","sync_memory":true})).unwrap();
            db.add_annotation(&id, input).unwrap()
        };
        let earlier = add("方向", "向量方向的备忘");
        db.conn()
            .execute(
                "UPDATE memories SET updated_at=1 WHERE id=?1",
                [earlier.memory_id.unwrap()],
            )
            .unwrap();
        let note = add("点积", "点积速记，口令为青松");
        let builder = MemoryContextBuilder::new(
            db.clone(),
            &ModelConfig::default(),
            Arc::new(SecretResolver::new(Arc::new(InMemorySecretStore::new()))),
        );
        let inject = |q: &'static str| {
            builder.build_with_policy(
                q,
                MemoryContextScope::Conversation(&id),
                MemoryContextPolicy::default(),
            )
        };
        let specific = "我给「方向」的注释是什么？";
        let found = inject(specific).await.unwrap().injected_text;
        assert!(found.contains("方向的备忘") && !found.contains("青松"));
        assert!(inject("「k」的注释是什么？")
            .await
            .unwrap()
            .memories
            .is_empty());
        assert_eq!(
            chat_memory_query("再举个例子", &[ChatMessage::user(specific)]),
            specific
        );
        let initial = "刚才同步的注释是什么？";
        let result = inject(initial).await.unwrap();
        assert!(result.injected_text.contains("青松"));
        assert!(!result.injected_text.contains("方向"));
        for q in ["", "谢谢", "为什么天空是蓝色的", "帮我写注释"] {
            assert!(inject(q).await.unwrap().memories.is_empty(), "{q}");
        }
        assert!(inject("点积速记")
            .await
            .unwrap()
            .injected_text
            .contains("青松"));
        assert!(builder
            .build_with_policy(
                initial,
                MemoryContextScope::Conversation(&other),
                MemoryContextPolicy::default()
            )
            .await
            .unwrap()
            .memories
            .is_empty());
        let follow = "按这条注释中的口令举个反例";
        assert_eq!(
            chat_memory_query(follow, &[ChatMessage::user(initial)]),
            initial
        );
        assert_eq!(
            chat_memory_query("那这条呢", &[ChatMessage::user(follow)]),
            follow
        );
        assert_eq!(
            chat_memory_query(
                "再举一个",
                &[ChatMessage::user(initial), ChatMessage::user(follow)]
            ),
            initial
        );
        assert_eq!(
            chat_memory_query("为什么天空是蓝色的", &[ChatMessage::user(initial)]),
            "为什么天空是蓝色的"
        );
        let update = |expected_revision: i64, sync_memory: bool| -> Edit {
            serde_json::from_value(serde_json::json!({"expected_revision":expected_revision,"body":"点积速记，口令改为翠柏","origin":"user","sync_memory":sync_memory})).unwrap()
        };
        let edited = db
            .edit_annotation(&id, &note.id, update(note.revision, true))
            .unwrap();
        let result = inject(follow).await.unwrap();
        assert!(result.injected_text.contains("翠柏") && !result.injected_text.contains("青松"));
        db.edit_annotation(&id, &edited.id, update(edited.revision, false))
            .unwrap();
        assert!(inject("点积速记").await.unwrap().memories.is_empty());
        let result = inject(initial).await.unwrap();
        assert!(!result.injected_text.contains("翠柏") && !result.injected_text.contains("青松"));
    }

    #[tokio::test]
    async fn shared_context_policy_keeps_bounds_withdrawal_and_delegation_exclusion() {
        let path = std::env::temp_dir().join(format!("context-policy-{}.db", uuid::Uuid::new_v4()));
        let db = Database::new(&path).unwrap();
        let memory = db
            .create_memory(&CreateMemoryRequest {
                content: "integration sample note about the active local project".into(),
                category: "note".into(),
                source: "manual".into(),
                source_conversation_id: None,
                metadata: None,
            })
            .unwrap();
        let resolver = Arc::new(SecretResolver::new(Arc::new(InMemorySecretStore::new())));
        let builder = MemoryContextBuilder::new(db.clone(), &ModelConfig::default(), resolver);
        let policy = MemoryContextPolicy {
            max_chars: 24,
            max_item_chars: 8,
            ..Default::default()
        };
        let result = builder
            .build_with_policy("integration sample", MemoryContextScope::Profile, policy)
            .await
            .unwrap();
        assert_eq!(result.memories.len(), 1);
        assert!(result.injected_text.chars().count() <= 24);
        assert!(result
            .manifest
            .entries
            .iter()
            .any(|entry| entry.source_id == memory.id && entry.status == ContextStatus::Truncated));
        let blocked = builder
            .build_with_policy(
                "integration sample",
                MemoryContextScope::Profile,
                MemoryContextPolicy {
                    restrict_memory: true,
                    restrict_knowledge: true,
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        assert!(blocked.memories.is_empty() && blocked.injected_text.is_empty());
        assert_eq!(blocked.manifest.entries[0].status, ContextStatus::Excluded);
        let revision = db.memory_governance(&memory.id).unwrap().revision;
        db.withdraw_memory(
            &memory.id,
            &WithdrawMemoryRequest {
                expected_revision: revision,
                reason: "fixture withdrawal".into(),
            },
        )
        .unwrap();
        let result = builder
            .build_with_policy("integration sample", MemoryContextScope::Profile, policy)
            .await
            .unwrap();
        assert!(result.memories.is_empty());
        drop(builder);
        drop(db);
        let _ = std::fs::remove_file(path);
    }
}
