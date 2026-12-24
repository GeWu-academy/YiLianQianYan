use crate::{
    app::state::AppServer,
    db::chat_annotations::{Annotation, Edit, Selection},
};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{get, put},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

pub(crate) fn router() -> Router<Arc<AppServer>> {
    Router::new()
        .route("/api/conversations/:id/annotations", get(list).post(add))
        .route(
            "/api/conversations/:id/annotations/:annotation",
            put(edit).delete(remove),
        )
}

type Error = (StatusCode, Json<Value>);
fn error(reason: String) -> Error {
    use StatusCode as S;
    let (status, message) = match reason.as_str() {
        "annotation_busy" => (
            S::SERVICE_UNAVAILABLE,
            "本地数据库仍在写入，暂时无法访问注释，请稍后重试",
        ),
        "annotation_not_found" => (S::NOT_FOUND, "找不到对应的对话、消息或注释"),
        "annotation_conflict" | "memory_revision_conflict" | "memory_not_in_scope" => {
            (S::CONFLICT, "注释或记忆已变更，请刷新后再试")
        }
        "annotation_duplicate" => (S::CONFLICT, "本对话已有相同记忆，请取消同步或修改注释"),
        "invalid_selection" => (S::BAD_REQUEST, "请选择 1 至 1500 字的原文"),
        "invalid_annotation" => (S::BAD_REQUEST, "请填写 1 至 1500 字的注释"),
        "annotation_too_long" => (
            S::BAD_REQUEST,
            "摘录和注释合计超过 1950 字，请缩短内容或取消同步",
        ),
        "sensitive_memory_content" => (S::BAD_REQUEST, "摘录或注释含敏感内容，请修改或取消同步"),
        _ => (S::INTERNAL_SERVER_ERROR, "暂时无法访问本地注释"),
    };
    (status, Json(json!({"error":message})))
}
fn permission(server: &AppServer, sync: bool) -> Result<(), Error> {
    if sync && !crate::modules::onboarding::allowed(&server.db, "memory") {
        return Err((
            StatusCode::FORBIDDEN,
            Json(json!({"error":"当前档案未开启记忆权限，请在设置中开启或取消同步后保存"})),
        ));
    }
    Ok(())
}
async fn list(
    State(server): State<Arc<AppServer>>,
    Path(id): Path<String>,
) -> Result<Json<Vec<Annotation>>, Error> {
    server.db.annotations(&id).map(Json).map_err(error)
}
async fn add(
    State(server): State<Arc<AppServer>>,
    Path(id): Path<String>,
    Json(input): Json<Selection>,
) -> Result<Json<Annotation>, Error> {
    permission(&server, input.content.sync_memory)?;
    server
        .db
        .add_annotation(&id, input)
        .map(Json)
        .map_err(error)
}
async fn edit(
    State(server): State<Arc<AppServer>>,
    Path((id, note)): Path<(String, String)>,
    Json(input): Json<Edit>,
) -> Result<Json<Annotation>, Error> {
    permission(&server, input.content.sync_memory)?;
    server
        .db
        .edit_annotation(&id, &note, input)
        .map(Json)
        .map_err(error)
}

#[derive(Deserialize)]
struct Revision {
    expected_revision: i64,
}

async fn remove(
    State(server): State<Arc<AppServer>>,
    Path((id, note)): Path<(String, String)>,
    Query(revision): Query<Revision>,
) -> Result<Json<Value>, Error> {
    server
        .db
        .delete_annotation(&id, &note, revision.expected_revision)
        .map_err(error)?;
    Ok(Json(json!({"deleted":true})))
}
