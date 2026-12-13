use super::{
    knowledge_text_version, Database, KnowledgeSearchHit, MigrationOwner, ProductMigrationSpec,
};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::BTreeMap;

pub(super) const SCHEMA: ProductMigrationSpec = ProductMigrationSpec::new(
    1187,
    "1187_independent_knowledge_vectors",
    MigrationOwner::V1TaskWorld,
    include_str!("vectors.sql"),
);

// Local sparse vectors use word frequencies for Latin text and overlapping
// characters / bigrams for CJK. Coordinates are actual terms (no hash collisions).
fn vector(text: &str) -> BTreeMap<String, f64> {
    let mut terms = BTreeMap::new();
    let mut word = String::new();
    let mut previous = None;
    let mut add = |term: String| {
        *terms.entry(term).or_insert(0.0_f64) += 1.0;
    };
    for c in text.to_lowercase().chars().chain(std::iter::once(' ')) {
        if crate::utils::text::is_cjk(c) {
            if !word.is_empty() {
                add(std::mem::take(&mut word));
            }
            add(c.to_string());
            if let Some(p) = previous {
                add(format!("{p}{c}"));
            }
            previous = Some(c);
        } else {
            previous = None;
            if c.is_alphanumeric() {
                word.push(c);
            } else if !word.is_empty() {
                add(std::mem::take(&mut word));
            }
        }
    }
    for count in terms.values_mut() {
        *count = 1.0 + count.ln();
    }
    terms
}
pub(super) fn index_chunk(conn: &Connection, chunk: &str, text: &str) -> rusqlite::Result<()> {
    let terms = vector(text);
    let norm = terms.values().map(|v| v * v).sum::<f64>().sqrt();
    let mut insert = conn.prepare_cached(
        "INSERT INTO knowledge_vector_terms(chunk_id,term,weight) VALUES(?1,?2,?3)",
    )?;
    for (term, weight) in terms {
        insert.execute(params![chunk, term, weight])?;
    }
    conn.execute(
        "UPDATE knowledge_document_chunks SET vector_norm=?1 WHERE memory_id=?2",
        params![norm, chunk],
    )?;
    Ok(())
}
impl Database {
    pub(super) fn index_legacy_knowledge_chunks(&self) -> rusqlite::Result<()> {
        loop {
            let mut conn = self.conn();
            let tx = conn.transaction()?;
            let page = {
                let mut stmt=tx.prepare("SELECT memory_id,content FROM knowledge_document_chunks WHERE vector_norm IS NULL LIMIT 100")?;
                let rows =
                    stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            };
            if page.is_empty() {
                return Ok(());
            }
            for (id, text) in page {
                index_chunk(&tx, &id, &text)?;
            }
            tx.commit()?;
        }
    }

    pub(crate) fn bound_knowledge_chunk(
        &self,
        id: &str,
        module: &str,
    ) -> Result<Option<crate::db::Memory>, String> {
        self.conn().query_row("SELECT c.content,d.created_at FROM knowledge_document_chunks c JOIN knowledge_documents d ON d.id=c.document_id WHERE c.memory_id=?1 AND d.visibility IN ('shared',?2)",params![id,module],|r|{
            Ok(crate::db::Memory{id:id.to_owned(),content:r.get(0)?,category:"knowledge".into(),source:"document".into(),source_conversation_id:None,embedding:None,metadata:None,created_at:r.get(1)?,updated_at:r.get(1)?})
        }).optional().map_err(|e|e.to_string())
    }
    pub fn knowledge_visibility(&self, id: &str) -> Result<Option<String>, String> {
        self.conn()
            .query_row(
                "SELECT visibility FROM knowledge_documents WHERE id=?1",
                [id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())
    }
    pub fn set_knowledge_visibility(&self, id: &str, value: &str) -> Result<bool, String> {
        self.conn()
            .execute(
                "UPDATE knowledge_documents SET visibility=?2 WHERE id=?1",
                params![id, value],
            )
            .map(|n| n > 0)
            .map_err(|e| e.to_string())
    }
    pub fn search_knowledge_vectors(
        &self,
        query: &str,
        collection: Option<&str>,
    ) -> Result<Vec<KnowledgeSearchHit>, String> {
        self.search_knowledge_vectors_for_module(query, collection, "library")
    }
    pub fn search_knowledge_vectors_for_module(
        &self,
        query: &str,
        collection: Option<&str>,
        module: &str,
    ) -> Result<Vec<KnowledgeSearchHit>, String> {
        self.index_legacy_knowledge_chunks()
            .map_err(|e| e.to_string())?;
        let terms = vector(query);
        if terms.is_empty() {
            return Ok(vec![]);
        }
        let norm = terms.values().map(|v| v * v).sum::<f64>().sqrt();
        let weights = serde_json::to_string(&terms).map_err(|e| e.to_string())?;
        let conn = self.conn();
        let mut stmt=conn.prepare(
          "WITH ranked AS (
              SELECT c.document_id,c.chunk_index,c.content, SUM(t.weight*q.value) / (c.vector_norm*?2) AS score
              FROM json_each(?1) q JOIN knowledge_vector_terms t ON t.term=q.key
              JOIN knowledge_document_chunks c ON c.memory_id=t.chunk_id
              JOIN knowledge_documents d ON d.id=c.document_id
              WHERE (?4='library' OR d.visibility IN ('shared',?4)) AND c.vector_norm>0 AND (?3 IS NULL OR EXISTS (SELECT 1 FROM knowledge_collection_documents m WHERE m.document_id=c.document_id AND m.collection_id=?3))
              GROUP BY c.memory_id ORDER BY score DESC,c.document_id,c.chunk_index LIMIT 40
           ) SELECT d.id,d.name,d.text_content,r.content,
             coalesce((SELECT sum(length(c.content)) FROM knowledge_document_chunks c WHERE c.document_id=d.id AND c.chunk_index<r.chunk_index),0)
             FROM ranked r JOIN knowledge_documents d ON d.id=r.document_id ORDER BY r.score DESC,d.id,r.chunk_index"
        ).map_err(|e|e.to_string())?;
        let rows = stmt
            .query_map(params![weights, norm, collection, module], |r| {
                let text: String = r.get(2)?;
                let start = r.get::<_, usize>(4)?;
                let content: String = r.get(3)?;
                let excerpt: String = content.chars().take(500).collect();
                Ok((
                    text,
                    KnowledgeSearchHit {
                        document_id: r.get(0)?,
                        document_name: r.get(1)?,
                        content: excerpt,
                        start_char: start,
                        version: String::new(),
                    },
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut hits = Vec::new();
        for row in rows {
            let (text, mut hit) = row.map_err(|e| e.to_string())?;
            if text
                .chars()
                .skip(hit.start_char)
                .take(hit.content.chars().count())
                .eq(hit.content.chars())
            {
                hit.version = knowledge_text_version(&text);
                hits.push(hit);
            }
        }
        Ok(hits)
    }
}
