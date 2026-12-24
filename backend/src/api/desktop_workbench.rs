//! Protected projections for the desktop window. The widget receives only resource
//! labels/status and revalidates a target immediately before handing it to the main window.
use crate::{
    app::state::AppServer,
    db::desktop_workbench::{
        self as store,
        catalog::{self, Catalog, Choice},
        Error, Kind, Layout, Revision, Template, TemplateInfo, Version, Write,
    },
    modules::automation::proactive::day::desktop as agenda,
    safety::ApprovalStatus,
    shared::event::YiEvent,
};
use axum::{
    extract::{Path, Query, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::HashSet,
    sync::{atomic::Ordering, Arc},
};

type Server = Arc<AppServer>;

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let (status, code, message) = match self {
            Self::Storage(e) => {
                tracing::error!(error=%e,"desktop workbench storage failure");
                (
                    StatusCode::SERVICE_UNAVAILABLE,
                    "workbench_storage",
                    "本地桌面资料暂时不可用",
                )
            }
            Self::Invalid(message) => (StatusCode::BAD_REQUEST, "invalid_layout", message),
            Self::Conflict => (
                StatusCode::CONFLICT,
                "revision_conflict",
                "布局已在其他窗口保存，请重新载入后编辑",
            ),
            Self::Scope => (
                StatusCode::CONFLICT,
                "profile_changed",
                "当前资料档案已切换，请重新打开桌面",
            ),
            Self::Missing => (
                StatusCode::NOT_FOUND,
                "target_unavailable",
                "目标已移除或当前不可用",
            ),
            Self::Version => (
                StatusCode::CONFLICT,
                "layout_version",
                "当前版本无法读取此布局格式",
            ),
        };
        (status, Json(json!({"code":code,"message":message}))).into_response()
    }
}

#[derive(Default, Deserialize)]
struct ScopeQuery {
    scope: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    scope: String,
    expected_revision: i64,
    layout: Layout,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Restore {
    scope: String,
    expected_revision: i64,
    revision: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reset {
    scope: String,
    expected_revision: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewTemplate {
    scope: String,
    name: String,
    layout: Layout,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Open {
    scope: String,
    kind: Kind,
    resource_id: Option<String>,
}
#[derive(Serialize)]
struct Snapshot {
    scope: String,
    revision: i64,
    layout: Layout,
    catalog: Catalog,
    #[serde(skip_serializing_if = "Option::is_none")]
    agenda: Option<agenda::Agenda>,
    low_memory: bool,
}
#[derive(Serialize)]
struct Destination {
    scope: String,
    route: String,
}

fn in_profile<T>(
    s: &AppServer,
    expected: Option<&str>,
    read: impl FnOnce(String) -> Result<T, Error>,
) -> Result<T, Error> {
    let _profile = s.scoped_db.gate().read();
    if !s.scoped_db.opened_profile_is_active() {
        return Err(Error::Scope);
    }
    let scope = store::scope(&s.db.conn())?;
    if expected.is_some_and(|id| id != scope) {
        return Err(Error::Scope);
    }
    read(scope)
}

fn pending(s: &AppServer) -> Vec<Choice> {
    let now = chrono::Utc::now();
    let mut approvals = s.approval_store.list_pending();
    approvals.retain(|a| !a.is_expired(now));
    approvals.sort_by_key(|a| std::cmp::Reverse(a.created_at));
    approvals
        .into_iter()
        .map(|a| Choice {
            id: a.approval_id,
            title: a.tool_name,
            status: "pending".into(),
        })
        .collect()
}

fn shows_agenda(layout: &Layout) -> bool {
    layout
        .pages
        .iter()
        .flat_map(|page| &page.cards)
        .any(|card| card.kind == Kind::Agenda)
}

fn snapshot(
    s: &AppServer,
    scope: String,
    version: Version,
    approvals: Vec<Choice>,
) -> Result<Snapshot, Error> {
    let mut catalog = catalog::collect(&s.db.conn(), &version.layout, approvals)?;
    let ids = version
        .layout
        .pages
        .iter()
        .flat_map(|p| &p.cards)
        .filter(|c| c.kind == Kind::Approval)
        .filter_map(|c| c.resource_id.as_ref())
        .collect::<HashSet<_>>();
    for id in ids {
        if let Some(a) = s.approval_store.get(id) {
            let status = if a.status == ApprovalStatus::Pending && a.is_expired(chrono::Utc::now())
            {
                ApprovalStatus::Expired
            } else {
                a.status
            };
            if status != ApprovalStatus::Pending {
                catalog.settled_approvals.push(Choice {
                    id: a.approval_id,
                    title: a.tool_name,
                    status: status.to_string(),
                });
            }
        } else if let Some(record) = catalog::finished_approval(&s.db.conn(), id)? {
            catalog.settled_approvals.push(record);
        }
    }
    Ok(Snapshot {
        revision: version.info.revision,
        scope,
        agenda: if shows_agenda(&version.layout) {
            agenda::read(s).ok()
        } else {
            None
        },
        layout: version.layout,
        catalog,
        low_memory: s.memory_pressure.load(Ordering::Acquire),
    })
}

async fn current(
    State(s): State<Server>,
    Query(q): Query<ScopeQuery>,
) -> Result<Json<Snapshot>, Error> {
    in_profile(&s, q.scope.as_deref(), |scope| {
        let version = store::version(&s.db.conn(), None)?;
        snapshot(&s, scope, version, pending(&s)).map(Json)
    })
}
fn update(
    s: &AppServer,
    scope: &str,
    expected: i64,
    write: Write,
) -> Result<Json<Snapshot>, Error> {
    in_profile(s, Some(scope), |scope| {
        let approvals = pending(s);
        let version = store::save(&mut s.db.conn(), expected, write, &approvals)?;
        let _ = s.event_hub.publish(
            YiEvent::new(
                "desktop.layout.updated",
                "desktop-workbench",
                json!({"revision":version.info.revision}),
            )
            .with_scope(&scope),
        );
        snapshot(s, scope, version, approvals).map(Json)
    })
}
async fn save(State(s): State<Server>, Json(body): Json<Save>) -> Result<Json<Snapshot>, Error> {
    update(
        &s,
        &body.scope,
        body.expected_revision,
        Write::Save(body.layout),
    )
}
async fn restore(
    State(s): State<Server>,
    Json(body): Json<Restore>,
) -> Result<Json<Snapshot>, Error> {
    update(
        &s,
        &body.scope,
        body.expected_revision,
        Write::Restore(body.revision),
    )
}
async fn reset(State(s): State<Server>, Json(body): Json<Reset>) -> Result<Json<Snapshot>, Error> {
    update(&s, &body.scope, body.expected_revision, Write::Reset)
}
async fn history(
    State(s): State<Server>,
    Query(q): Query<ScopeQuery>,
) -> Result<Json<Vec<Revision>>, Error> {
    in_profile(&s, q.scope.as_deref(), |_| {
        store::history(&s.db.conn()).map(Json)
    })
}
async fn history_detail(
    State(s): State<Server>,
    Path(n): Path<i64>,
    Query(q): Query<ScopeQuery>,
) -> Result<Json<Version>, Error> {
    in_profile(&s, q.scope.as_deref(), |_| {
        store::version(&s.db.conn(), Some(n)).map(Json)
    })
}
async fn templates(
    State(s): State<Server>,
    Query(q): Query<ScopeQuery>,
) -> Result<Json<Vec<TemplateInfo>>, Error> {
    in_profile(&s, q.scope.as_deref(), |_| {
        store::templates(&s.db.conn()).map(Json)
    })
}
async fn template(
    State(s): State<Server>,
    Path(id): Path<String>,
    Query(q): Query<ScopeQuery>,
) -> Result<Json<Template>, Error> {
    in_profile(&s, q.scope.as_deref(), |_| {
        store::template(&s.db.conn(), &id).map(Json)
    })
}
async fn create_template(
    State(s): State<Server>,
    Json(body): Json<NewTemplate>,
) -> Result<Json<Template>, Error> {
    in_profile(&s, Some(&body.scope), |scope| {
        let saved = store::create_template(&s.db.conn(), &body.name, body.layout)?;
        let _ = s.event_hub.publish(
            YiEvent::new(
                "desktop.template.created",
                "desktop-workbench",
                json!({"id":saved.info.id}),
            )
            .with_scope(&scope),
        );
        Ok(Json(saved))
    })
}

// Taskbar calendar works independently of the optional wallpaper card.
async fn calendar_agenda(State(s): State<Server>) -> Result<Json<serde_json::Value>, Error> {
    in_profile(&s, None, |scope| {
        let agenda = agenda::read(&s).map_err(Error::Storage)?;
        Ok(Json(json!({"scope":scope,"agenda":agenda})))
    })
}

async fn change_agenda(
    State(s): State<Server>,
    Json(body): Json<agenda::Change>,
) -> Result<Json<agenda::Agenda>, Error> {
    let _guard = agenda::lock(&s).await;
    in_profile(&s, Some(&body.scope), |scope| {
        let current = store::version(&s.db.conn(), None)?;
        if !shows_agenda(&current.layout) {
            return Err(Error::Missing);
        }
        let data = agenda::change(&s, &body)
            .map_err(|_| Error::Invalid("未能更新待办，请刷新计划后重试"))?;
        let _ = s.event_hub.publish(
            YiEvent::new("desktop.agenda.updated", "desktop-workbench", json!({}))
                .with_scope(&scope),
        );
        Ok(Json(data))
    })
}

async fn open(State(s): State<Server>, Json(body): Json<Open>) -> Result<Json<Destination>, Error> {
    in_profile(&s, Some(&body.scope), |scope| {
        let approvals = pending(&s);
        let route = match body.resource_id {
            id if body.kind == Kind::Agenda => {
                let current = store::version(&s.db.conn(), None)?;
                if !shows_agenda(&current.layout) {
                    return Err(Error::Missing);
                }
                if let Some(id) = id {
                    if !agenda::read(&s).map_err(Error::Storage)?.contains(&id) {
                        return Err(Error::Missing);
                    }
                    let encoded = url::form_urlencoded::byte_serialize(id.as_bytes())
                        .collect::<String>()
                        .replace('+', "%20");
                    format!("/today?item={encoded}")
                } else {
                    "/today?view=agenda".into()
                }
            }
            None if body.kind == Kind::Approval && !approvals.is_empty() => {
                "/system?card=approvals".to_owned()
            }
            Some(id) if catalog::exists(&s.db.conn(), body.kind, &id, &approvals)? => {
                let encoded = url::form_urlencoded::byte_serialize(id.as_bytes())
                    .collect::<String>()
                    .replace('+', "%20");
                match body.kind {
                    Kind::Workspace => format!("/workspaces/{encoded}"),
                    Kind::Conversation => format!("/chat/{encoded}"),
                    Kind::Approval => format!("/system?card=approvals&approval={encoded}"),
                    Kind::Clock
                    | Kind::Agenda
                    | Kind::Grid
                    | Kind::GameShelf
                    | Kind::PhotoWall
                    | Kind::MusicVisualizer
                    | Kind::Application
                    | Kind::Game
                    | Kind::Folder => return Err(Error::Missing),
                }
            }
            _ => return Err(Error::Missing),
        };
        Ok(Json(Destination { scope, route }))
    })
}

async fn folder(
    State(s): State<Server>,
    Path(id): Path<String>,
    Query(q): Query<ScopeQuery>,
) -> Result<Json<Vec<Choice>>, Error> {
    in_profile(&s, q.scope.as_deref(), |_| {
        let conn = s.db.conn();
        if !catalog::exists(&conn, Kind::Folder, &id, &[])? {
            return Err(Error::Missing);
        }
        let mut query = conn.prepare("SELECT id,title,target_kind FROM desktop_virtual_references WHERE folder_id=?1 ORDER BY position,id")?;
        let rows = query.query_map([id], |row| {
            Ok(Choice {
                id: row.get(0)?,
                title: row.get(1)?,
                status: row.get(2)?,
            })
        })?;
        Ok(Json(rows.collect::<Result<Vec<_>, _>>()?))
    })
}

async fn cover(
    State(s): State<Server>,
    Path(id): Path<String>,
    Query(q): Query<ScopeQuery>,
) -> Result<Response, Error> {
    tokio::task::spawn_blocking(move || {
        in_profile(&s, q.scope.as_deref(), |_| {
            let mime = catalog::cover_mime(&s.db.conn(), &id)?.ok_or(Error::Missing)?;
            let data = s
                .resource_service
                .read_bytes(&id)
                .map_err(|_| Error::Missing)?;
            let matches = match mime.as_str() {
                "image/png" => data.starts_with(b"\x89PNG\r\n\x1a\n"),
                "image/jpeg" => data.starts_with(&[0xff, 0xd8, 0xff]),
                "image/webp" => data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP"),
                _ => false,
            };
            if !matches || data.len() as i64 > catalog::COVER_MAX_BYTES {
                return Err(Error::Missing);
            }
            Ok((
                [
                    (header::CONTENT_TYPE, mime.as_str()),
                    (header::CACHE_CONTROL, "no-store"),
                    (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                ],
                data,
            )
                .into_response())
        })
    })
    .await
    .map_err(|e| Error::Storage(e.to_string()))?
}

pub(crate) fn router() -> Router<Server> {
    Router::new()
        .route("/api/desktop/workbench", get(current).put(save))
        .route("/api/desktop/workbench/history", get(history))
        .route(
            "/api/desktop/workbench/history/:revision",
            get(history_detail),
        )
        .route("/api/desktop/workbench/restore", post(restore))
        .route("/api/desktop/workbench/reset", post(reset))
        .route(
            "/api/desktop/workbench/templates",
            get(templates).post(create_template),
        )
        .route("/api/desktop/workbench/templates/:id", get(template))
        .route("/api/desktop/workbench/open", post(open))
        .route("/api/desktop/workbench/agenda", post(change_agenda))
        .route("/api/desktop/workbench/calendar", get(calendar_agenda))
        .route("/api/desktop/workbench/folders/:id", get(folder))
        .route("/api/desktop/workbench/cover/:id", get(cover))
}
