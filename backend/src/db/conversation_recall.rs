use rusqlite::{params, Connection};

use super::{memories::lexical::LexicalQuery, Database};

pub(crate) const CHOICE_INTRO: &str = "我找到了多个可能的旧对话。";

pub(crate) struct PriorChat {
    pub id: String,
    pub title: String,
    pub updated_at: i64,
    pub excerpts: Vec<(String, String)>,
}

const SOURCES: &str = "
    SELECT c.id,c.title,c.updated_at FROM conversations c
    LEFT JOIN settings w ON w.key='conversation_workspace:'||c.id
    WHERE c.id<>?1 AND (?2 IS NULL OR c.id=?2)
      AND w.value IS (SELECT value FROM settings WHERE key='conversation_workspace:'||?1)
      AND NOT EXISTS (SELECT 1 FROM settings WHERE key IN
        ('conversation_origin:'||c.id,'personal_assistant:'||c.id))
      AND NOT EXISTS (SELECT 1 FROM connector_bindings WHERE kind='conversation_agent'
        AND source_id='conversation:'||c.id)
      AND NOT EXISTS (SELECT 1 FROM conversation_goal_bindings WHERE conversation_id=c.id)
      AND NOT EXISTS (SELECT 1 FROM message_canvas_branches WHERE conversation_id=c.id)
      AND NOT EXISTS (SELECT 1 FROM conversation_lanes WHERE conversation_id=c.id)
      AND NOT EXISTS (SELECT 1 FROM channel_robot_runs WHERE conversation_id=c.id)
      AND EXISTS (SELECT 1 FROM messages WHERE conversation_id=c.id AND role='assistant'
        AND length(trim(content))>0 AND content NOT LIKE ?4||'%')
";
const RANKING: &str =
    "    ORDER BY CASE WHEN ?3<>'' AND instr(lower(c.title),lower(?3))>0 THEN 0 ELSE 1 END,
             c.updated_at DESC,c.rowid DESC
    LIMIT 50";

fn read_sources(
    conn: &Connection,
    conversation: &str,
    source: Option<&str>,
    topic: &str,
) -> Result<Vec<PriorChat>, String> {
    let mut statement = conn
        .prepare(&format!("{SOURCES}{RANKING}"))
        .map_err(|error| error.to_string())?;
    let mut chats = statement
        .query_map(params![conversation, source, topic, CHOICE_INTRO], |row| {
            Ok(PriorChat {
                id: row.get(0)?,
                title: row.get(1)?,
                updated_at: row.get(2)?,
                excerpts: Vec::new(),
            })
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;
    let mut excerpts = conn
        .prepare(
            "WITH visible AS NOT MATERIALIZED (
                SELECT rowid AS seq, created_at, role,
                    CASE WHEN length(content)>640 THEN substr(content,1,419)||'…'||substr(content,-220)
                         ELSE content END AS excerpt
                FROM messages
                WHERE conversation_id=?1 AND role IN ('user','assistant')
                  AND length(trim(content))>0 AND content NOT LIKE ?2||'%'
             ), first AS (
                SELECT * FROM visible ORDER BY created_at,seq LIMIT 2
             ), recent AS (
                SELECT * FROM visible ORDER BY created_at DESC,seq DESC LIMIT 4
             )
             SELECT role,excerpt FROM (SELECT * FROM first UNION SELECT * FROM recent)
             ORDER BY created_at,seq",
        )
        .map_err(|error| error.to_string())?;
    for chat in &mut chats {
        chat.excerpts = excerpts
            .query_map(params![chat.id, CHOICE_INTRO], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;
    }
    Ok(chats)
}

impl Database {
    /// Use the latest completed turn, not the conversation's rename or pin time.
    pub(crate) fn latest_prior_chat(
        &self,
        conversation: &str,
    ) -> Result<Option<PriorChat>, String> {
        self.initialize_conversation_goal_bindings()?;
        self.initialize_memory_activity()
            .map_err(|e| e.to_string())?;
        let conn = self.conn();
        let query=format!("WITH eligible AS ({})
            SELECT e.id,e.title,a.created_at
            FROM eligible e JOIN messages a ON a.conversation_id=e.id
            JOIN memory_activity ma ON ma.id='message:'||a.id AND ma.kind='assistant_message'
            WHERE a.role='assistant' AND length(trim(a.content))>0 AND a.content NOT LIKE ?4||'%'
              AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=e.id
                  AND m.role IN ('assistant','user') AND (m.created_at,m.rowid)>(a.created_at,a.rowid))
            ORDER BY a.created_at DESC,a.rowid DESC LIMIT 12", SOURCES);
        let mut candidates = conn.prepare(&query).map_err(|e| e.to_string())?;
        let mut pairs=conn.prepare("SELECT m.role,m.content,ma.id FROM messages m
            LEFT JOIN memory_activity ma ON ma.id='message:'||m.id AND ma.conversation_id=m.conversation_id
            AND ma.kind=CASE WHEN m.role='user' THEN 'chat_message' ELSE 'assistant_message' END
            WHERE m.conversation_id=?1 AND m.role IN ('user','assistant') AND length(trim(m.content))>0
            ORDER BY m.created_at DESC,m.rowid DESC LIMIT 4").map_err(|e|e.to_string())?;
        let rows = candidates
            .query_map(
                params![conversation, None::<String>, "", CHOICE_INTRO],
                |r| {
                    Ok(PriorChat {
                        id: r.get(0)?,
                        title: r.get(1)?,
                        updated_at: r.get(2)?,
                        excerpts: vec![],
                    })
                },
            )
            .map_err(|e| e.to_string())?;
        for row in rows {
            let mut chat = row.map_err(|e| e.to_string())?;
            let data = pairs
                .query_map([&chat.id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        if r.get::<_, Option<String>>(2)?.is_some() {
                            r.get::<_, String>(1)?
                        } else {
                            String::new()
                        },
                    ))
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            let mut turns = Vec::new();
            for pair in data.chunks_exact(2) {
                if pair.iter().any(|(_, t)| t.is_empty())
                    || pair[0].0 != "assistant"
                    || pair[1].0 != "user"
                    || pair[0].1.starts_with(CHOICE_INTRO)
                    || pair
                        .iter()
                        .any(|(_, t)| crate::safety::contains_sensitive_content(t))
                    || ["仅限本对话", "不要记住", "不要记忆", "仅当前对话"]
                        .iter()
                        .any(|v| pair[1].1.contains(v))
                {
                    break;
                }
                turns.extend(
                    pair.iter()
                        .map(|(r, t)| (r.clone(), crate::utils::text::truncate_chars(t, 640))),
                );
            }
            if !turns.is_empty() {
                turns.reverse();
                chat.excerpts = turns;
                if crate::safety::contains_sensitive_content(&chat.title) {
                    chat.title = "上次对话".into();
                }
                return Ok(Some(chat));
            }
        }
        Ok(None)
    }

    pub(crate) fn find_prior_chat(
        &self,
        conversation: &str,
        source: &str,
    ) -> Result<Option<PriorChat>, String> {
        self.initialize_conversation_goal_bindings()?;
        Ok(read_sources(&self.conn(), conversation, Some(source), "")?.pop())
    }

    pub(crate) fn search_prior_chats(
        &self,
        conversation: &str,
        topic: &str,
        plan: bool,
    ) -> Result<Vec<PriorChat>, String> {
        self.initialize_conversation_goal_bindings()?;
        let candidates = read_sources(&self.conn(), conversation, None, topic)?;
        let query = LexicalQuery::new(topic);
        let describes_plan = |text: &str| {
            ["方案", "计划", "规划", "步骤"]
                .iter()
                .any(|word| text.contains(word))
        };
        let mut ranked: Vec<_> = candidates
            .into_iter()
            .filter_map(|chat| {
                if query.is_empty() {
                    let relevant = !plan
                        || describes_plan(&chat.title)
                        || chat
                            .excerpts
                            .iter()
                            .any(|(role, text)| role == "assistant" && describes_plan(text));
                    return relevant.then_some((1.0, chat));
                }
                let title_score = query.score(&chat.title);
                let body_score = chat
                    .excerpts
                    .iter()
                    .map(|(_, text)| query.score(text))
                    .fold(0.0, f64::max);
                let relevance = title_score.max(body_score);
                let score = relevance + if title_score >= 0.9 { 0.2 } else { 0.0 };
                (relevance >= 0.24).then_some((score, chat))
            })
            .collect();
        ranked.sort_by(|a, b| b.0.total_cmp(&a.0));
        let best = ranked.first().map_or(0.0, |item| item.0);
        Ok(ranked
            .into_iter()
            .take_while(|(score, _)| best - score < 0.12)
            .take(3)
            .map(|(_, chat)| chat)
            .collect())
    }
}
