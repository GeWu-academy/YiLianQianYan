CREATE TABLE chat_annotations (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    start INTEGER NOT NULL, end INTEGER NOT NULL,
    quote TEXT NOT NULL, body TEXT NOT NULL, origin TEXT NOT NULL,
    memory_id TEXT UNIQUE REFERENCES memories(id) ON DELETE SET NULL,
    revision INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX chat_annotations_conversation ON chat_annotations(conversation_id, created_at);
CREATE INDEX chat_annotations_message ON chat_annotations(message_id);

-- Retain the identity of a withdrawn note for an explicit re-enable. A stale
-- editor must never silently re-enable a memory withdrawn from the library.
CREATE TRIGGER chat_annotation_memory_changed AFTER UPDATE OF revision ON memory_governance
WHEN NEW.revision != OLD.revision BEGIN
    UPDATE chat_annotations SET revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE memory_id=NEW.memory_id;
END;
CREATE TRIGGER chat_annotation_memory_removed BEFORE DELETE ON memories BEGIN
    UPDATE chat_annotations SET memory_id=NULL,revision=revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE memory_id=OLD.id;
END;

-- Both direct unsync and source deletion use the same versioned withdrawal,
-- including on legacy connections with foreign keys off.
CREATE VIEW chat_annotation_active_memories AS
SELECT a.id, a.memory_id FROM chat_annotations a
JOIN memory_governance g ON g.memory_id=a.memory_id WHERE g.status='active';
CREATE TRIGGER chat_annotation_unsync INSTEAD OF DELETE ON chat_annotation_active_memories BEGIN
    UPDATE memory_governance SET status='withdrawn',revision=revision+1,
        reason='注释已移除或停止同步',valid_until=CAST(unixepoch('subsec')*1000 AS INTEGER),
        embedding_revision=NULL,embedding_hash=NULL,embedding_model=NULL,
        embedding_dimension=NULL,embedding_generation=NULL
    WHERE memory_id=OLD.memory_id AND status='active';
    UPDATE memories SET embedding=NULL,updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER)
    WHERE id=OLD.memory_id;
    INSERT INTO memory_versions
    SELECT m.id,g.revision,m.content,m.category,m.source,g.source_ref,g.scope,g.status,
           g.reason,m.updated_at,g.valid_from,g.valid_until
    FROM memories m JOIN memory_governance g ON g.memory_id=m.id WHERE m.id=OLD.memory_id;
END;
CREATE TRIGGER chat_annotation_removed BEFORE DELETE ON chat_annotations BEGIN
    DELETE FROM chat_annotation_active_memories WHERE id=OLD.id;
END;
CREATE TRIGGER chat_annotation_source_removed BEFORE DELETE ON messages BEGIN
    DELETE FROM chat_annotations WHERE message_id=OLD.id;
END;
