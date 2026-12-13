use super::{knowledge_text_version, Database, KnowledgeSearchHit};
use rusqlite::params;

impl Database {
    pub fn missing_document_embeddings(
        &self,
        model: &str,
        dimension: usize,
        collection: Option<&str>,
        limit: usize,
    ) -> Result<Vec<(String, String)>, String> {
        let conn = self.conn();
        let mut stmt=conn.prepare("SELECT c.memory_id,c.content FROM knowledge_document_chunks c WHERE trim(c.content)<>'' AND NOT EXISTS(SELECT 1 FROM knowledge_dense_embeddings v WHERE v.chunk_id=c.memory_id AND v.model=?1 AND v.dimension=?2)
          AND (?3 IS NULL OR EXISTS(SELECT 1 FROM knowledge_collection_documents m WHERE m.document_id=c.document_id AND m.collection_id=?3))
          ORDER BY c.document_id,c.chunk_index LIMIT ?4").map_err(|e|e.to_string())?;
        let rows = stmt
            .query_map(params![model, dimension, collection, limit], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
    }
    pub fn store_document_embedding(
        &self,
        chunk: &str,
        model: &str,
        embedding: &[f32],
    ) -> Result<(), String> {
        if crate::db::cosine_similarity(embedding, embedding).is_none()
            || !embedding.iter().all(|v| v.is_finite())
        {
            return Err("向量服务返回无效向量".into());
        }
        let bytes: Vec<u8> = embedding.iter().flat_map(|v| v.to_le_bytes()).collect();
        self.conn()
            .execute(
                "INSERT OR REPLACE INTO knowledge_dense_embeddings(chunk_id,model,dimension,vector)
          SELECT memory_id,?2,?3,?4 FROM knowledge_document_chunks WHERE memory_id=?1",
                params![chunk, model, embedding.len(), bytes],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    pub fn semantic_knowledge_hits(
        &self,
        model: &str,
        query: &[f32],
        collection: Option<&str>,
        module: &str,
        limit: usize,
    ) -> Result<Vec<KnowledgeSearchHit>, String> {
        let conn = self.conn();
        let mut stmt=conn.prepare("SELECT c.memory_id,v.vector FROM knowledge_dense_embeddings v JOIN knowledge_document_chunks c ON c.memory_id=v.chunk_id JOIN knowledge_documents d ON d.id=c.document_id
          WHERE v.model=?1 AND v.dimension=?2 AND (?3 IS NULL OR EXISTS(SELECT 1 FROM knowledge_collection_documents m WHERE m.document_id=d.id AND m.collection_id=?3))
          AND (?4='library' OR d.visibility IN ('shared',?4))").map_err(|e|e.to_string())?;
        let rows = stmt
            .query_map(params![model, query.len(), collection, module], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
            })
            .map_err(|e| e.to_string())?;
        let mut best: Vec<(String, f64)> = Vec::new();
        for row in rows {
            let (id, bytes) = row.map_err(|e| e.to_string())?;
            if bytes.len() != query.len() * 4 {
                continue;
            }
            let vector: Vec<f32> = bytes
                .chunks_exact(4)
                .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
                .collect();
            if let Some(score) = crate::db::cosine_similarity(query, &vector) {
                best.push((id, score));
                best.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
                best.truncate(limit);
            }
        }
        let mut excerpt=conn.prepare("SELECT d.id,d.name,d.text_content,c.content,coalesce((SELECT sum(length(p.content)) FROM knowledge_document_chunks p WHERE p.document_id=c.document_id AND p.chunk_index<c.chunk_index),0)
           FROM knowledge_document_chunks c JOIN knowledge_documents d ON d.id=c.document_id WHERE c.memory_id=?1").map_err(|e|e.to_string())?;
        let mut hits = Vec::new();
        for (id, _) in best {
            let (text, mut hit) = excerpt
                .query_row([id], |r| {
                    let chunk: String = r.get(3)?;
                    Ok((
                        r.get::<_, String>(2)?,
                        KnowledgeSearchHit {
                            document_id: r.get(0)?,
                            document_name: r.get(1)?,
                            content: chunk.chars().take(500).collect(),
                            start_char: r.get(4)?,
                            version: String::new(),
                        },
                    ))
                })
                .map_err(|e| e.to_string())?;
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
