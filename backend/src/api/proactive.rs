use crate::{app::state::AppServer, modules::automation::proactive};
use axum::{extract::State, http::StatusCode, Json};
use std::sync::Arc;
type Response = Result<Json<proactive::State>, (StatusCode, String)>;

pub(crate) async fn snapshot(State(server): State<Arc<AppServer>>) -> Response {
    proactive::snapshot(&server)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}
pub(crate) async fn change(
    State(server): State<Arc<AppServer>>,
    Json(input): Json<proactive::Command>,
) -> Response {
    proactive::change(&server, input)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))
}

type DayResult = Result<Json<proactive::day::View>, (StatusCode, String)>;
pub(crate) async fn today(State(server): State<Arc<AppServer>>) -> DayResult {
    proactive::day::run(&server, None)
        .await
        .map(Json)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
}
pub(crate) async fn update_today(
    State(server): State<Arc<AppServer>>,
    Json(input): Json<proactive::day::Edit>,
) -> DayResult {
    proactive::day::run(&server, Some(input))
        .await
        .map(Json)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))
}
