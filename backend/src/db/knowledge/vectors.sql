DROP TRIGGER knowledge_memory_deleted;
CREATE TABLE knowledge_chunks_owned(
    document_id TEXT NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
    memory_id TEXT NOT NULL UNIQUE,
    chunk_index INTEGER NOT NULL,
    content TEXT NOT NULL,
    vector_norm REAL,
    PRIMARY KEY(document_id,chunk_index)
);
INSERT INTO knowledge_chunks_owned(document_id,memory_id,chunk_index,content)
  SELECT c.document_id,c.memory_id,c.chunk_index,m.content
  FROM knowledge_document_chunks c JOIN memories m ON m.id=c.memory_id;
DROP TABLE knowledge_document_chunks;
ALTER TABLE knowledge_chunks_owned RENAME TO knowledge_document_chunks;
DELETE FROM cloud_sync_outbox WHERE entity_type='memory' AND operation='upsert' AND entity_id IN (SELECT memory_id FROM knowledge_document_chunks);
UPDATE cloud_synced_entities SET payload_json=NULL,canonical_digest=NULL WHERE entity_type='memory' AND entity_id IN (SELECT memory_id FROM knowledge_document_chunks);
DELETE FROM cloud_sync_conflicts WHERE entity_type='memory' AND entity_id IN (SELECT memory_id FROM knowledge_document_chunks);
DELETE FROM memories WHERE id IN (SELECT memory_id FROM knowledge_document_chunks) AND source='document';
CREATE TABLE knowledge_vector_terms (
    chunk_id TEXT NOT NULL REFERENCES knowledge_document_chunks(memory_id) ON DELETE CASCADE,
    term TEXT NOT NULL,
    weight REAL NOT NULL,
    PRIMARY KEY(term,chunk_id)
);
CREATE INDEX knowledge_vector_chunk ON knowledge_vector_terms(chunk_id);
CREATE TRIGGER delete_knowledge_vectors AFTER DELETE ON knowledge_document_chunks BEGIN
    DELETE FROM knowledge_vector_terms WHERE chunk_id=OLD.memory_id;
END;
CREATE TRIGGER delete_knowledge_chunks AFTER DELETE ON knowledge_documents BEGIN
    DELETE FROM knowledge_document_chunks WHERE document_id=OLD.id;
END;
ALTER TABLE knowledge_documents ADD COLUMN visibility TEXT NOT NULL DEFAULT 'shared'
    CHECK (visibility IN ('library','chat','task','shared'));

CREATE TABLE knowledge_dense_embeddings (
    chunk_id TEXT NOT NULL REFERENCES knowledge_document_chunks(memory_id) ON DELETE CASCADE,
    model TEXT NOT NULL, dimension INTEGER NOT NULL, vector BLOB NOT NULL,
    PRIMARY KEY(chunk_id,model,dimension)
);
CREATE INDEX knowledge_dense_model ON knowledge_dense_embeddings(model,dimension);
CREATE TRIGGER delete_knowledge_embeddings AFTER DELETE ON knowledge_document_chunks BEGIN
    DELETE FROM knowledge_dense_embeddings WHERE chunk_id=OLD.memory_id;
END;
