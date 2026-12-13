use super::{error, Error};
use crate::{
    app::state::AppServer, db::memory_governance::embedding_identity,
    integrations::llm::client::LlmClient,
};
use axum::{extract::State, http::StatusCode, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

pub(super) async fn config(State(server): State<Arc<AppServer>>) -> Json<Value> {
    let model = &server.config.read().model;
    Json(
        json!({"configured":model.has_embedding(),"model":model.embedding_model,"local":model.has_local_embedding()}),
    )
}
fn client(server: &AppServer) -> Result<(LlmClient, String), Error> {
    let cfg = server.config.read().model.clone();
    if !cfg.has_embedding() {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "请先在设置中配置向量模型，或切换为本地词项检索",
        ));
    }
    if !cfg.has_local_embedding()
        && !crate::modules::onboarding::allowed(&server.db, "external_model")
    {
        return Err(error(StatusCode::FORBIDDEN, "当前档案已关闭外部模型调用"));
    }
    Ok((
        LlmClient::new(&cfg, server.secret_resolver.clone())
            .with_profile_permissions(server.db.clone_connection()),
        embedding_identity(&cfg),
    ))
}
#[derive(Deserialize)]
pub(super) struct Batch {
    collection_id: Option<String>,
}
pub(super) async fn index(
    State(server): State<Arc<AppServer>>,
    Json(body): Json<Batch>,
) -> Result<Json<Value>, Error> {
    let (client, identity) = client(&server)?;
    let probe = client
        .embed_query("索引维度")
        .await
        .map_err(|e| error(StatusCode::BAD_GATEWAY, e.to_string()))?;
    let dimension = probe.len();
    let chunks = server
        .db
        .missing_document_embeddings(&identity, dimension, body.collection_id.as_deref(), 17)
        .map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let more = chunks.len() > 16;
    let mut indexed = 0;
    for (id, content) in chunks.into_iter().take(16) {
        if embedding_identity(&server.config.read().model) != identity {
            return Err(error(
                StatusCode::CONFLICT,
                "向量模型已切换，请按新模型继续建立索引",
            ));
        }
        let vector = client
            .embed(&content)
            .await
            .map_err(|e| error(StatusCode::BAD_GATEWAY, e.to_string()))?;
        if vector.len() != dimension {
            return Err(error(
                StatusCode::CONFLICT,
                "向量维度已变更，请重新运行索引",
            ));
        }
        server
            .db
            .store_document_embedding(&id, &identity, &vector)
            .map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        indexed += 1;
    }
    Ok(Json(
        json!({"indexed":indexed,"more":more,"dimension":dimension}),
    ))
}
pub(super) async fn search(
    server: &AppServer,
    text: &str,
    collection: Option<&str>,
    module: &str,
) -> Result<Json<Value>, Error> {
    if !matches!(module, "library" | "chat" | "task") {
        return Err(error(StatusCode::BAD_REQUEST, "资料模块无效"));
    }
    let (client, model) = client(server)?;
    let query = client
        .embed_query(text)
        .await
        .map_err(|e| error(StatusCode::BAD_GATEWAY, e.to_string()))?;
    let hits = server
        .db
        .semantic_knowledge_hits(&model, &query, collection, module, 40)
        .map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let missing = !server
        .db
        .missing_document_embeddings(&model, query.len(), collection, 1)
        .map_err(|e| error(StatusCode::INTERNAL_SERVER_ERROR, e))?
        .is_empty();
    Ok(Json(
        json!({"hits":hits,"needs_index":missing,"dimension":query.len()}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "uses a local BGE embedding server"]
    async fn real_bge_library_search_filters_before_ranking_and_reopens_index() {
        let endpoint =
            std::env::var("YILIAN_KNOWLEDGE_QA_ENDPOINT").expect("set loopback embedding endpoint");
        let path = std::env::temp_dir().join(format!(
            "independent-knowledge-bge-{}.db",
            uuid::Uuid::new_v4()
        ));
        let collection;
        let document;
        {
            let server = Arc::new(
                AppServer::new_with_control_session(
                    &path,
                    ".",
                    crate::safety::ControlSession::generate(),
                )
                .unwrap(),
            );
            {
                let mut cfg = server.config.write();
                cfg.model.embedding_model = "BAAI/bge-small-zh-v1.5".into();
                cfg.model.embedding_base_url = endpoint.clone();
            }
            collection = server
                .db
                .ensure_knowledge_collection("施工资料")
                .unwrap()
                .id;
            document = server
                .db
                .import_knowledge_in_collection(
                    "a",
                    "规程.txt",
                    "text/plain",
                    "one",
                    30,
                    "施工人员进入工地必须佩戴安全帽。",
                    Some(&crate::db::knowledge::KnowledgeImportLocation {
                        collection_id: collection.clone(),
                        relative_path: "施工/规程.txt".into(),
                    }),
                )
                .unwrap()
                .0
                .id;
            server
                .db
                .import_knowledge(
                    "b",
                    "食谱.txt",
                    "text/plain",
                    "two",
                    30,
                    "将青菜切碎放入锅中翻炒三分钟。",
                )
                .unwrap();
            let Json(batch) = index(
                State(server.clone()),
                Json(Batch {
                    collection_id: None,
                }),
            )
            .await
            .unwrap();
            assert_eq!(batch["indexed"], 2);
            assert_eq!(batch["dimension"], 512);
            let Json(reply) = search(
                &server,
                "作业现场怎样保护头部？",
                Some(&collection),
                "library",
            )
            .await
            .unwrap();
            assert_eq!(reply["hits"][0]["document_id"], document);
            assert_eq!(reply["needs_index"], false);
            server
                .db
                .set_knowledge_visibility(&document, "library")
                .unwrap();
            let Json(scoped) = search(&server, "作业现场怎样保护头部？", Some(&collection), "chat")
                .await
                .unwrap();
            assert_eq!(scoped["hits"], json!([]));
        }
        let server = Arc::new(
            AppServer::new_with_control_session(
                &path,
                ".",
                crate::safety::ControlSession::generate(),
            )
            .unwrap(),
        );
        {
            let mut cfg = server.config.write();
            cfg.model.embedding_model = "BAAI/bge-small-zh-v1.5".into();
            cfg.model.embedding_base_url = endpoint;
        }
        let Json(reply) = search(&server, "作业现场怎样保护头部？", None, "library")
            .await
            .unwrap();
        assert_eq!(reply["hits"][0]["document_id"], document);
        let Json(batch) = index(
            State(server.clone()),
            Json(Batch {
                collection_id: None,
            }),
        )
        .await
        .unwrap();
        assert_eq!(batch["indexed"], 0);
        println!("BGE document retrieval: {} dimensions; top-scored paraphrase matched; module filter applied; persisted index reused",reply["dimension"]);
        drop(server);
        let _ = std::fs::remove_file(path);
    }
}
