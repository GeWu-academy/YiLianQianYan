use super::*;

pub(super) fn routes() -> Router<Arc<AppServer>> {
    Router::new()
        .merge(crate::modules::onboarding::router())
        .merge(crate::api::desktop_workbench::router())
        .merge(crate::modules::resource::policy::router())
        .merge(crate::api::activity_events::router())
        .route(
            "/api/workflow-runs/:run_id/context-manifest",
            get(crate::api::context_manifest::get_workflow_handler),
        )
        .route("/api/work-index", get(crate::api::work_index::list))
        .route(
            "/api/work-index/reconcile",
            post(crate::api::work_index::reconcile),
        )
        .route("/api/outputs", get(crate::api::outputs::list))
        .route(
            "/api/outputs/:kind/:id/preview",
            get(crate::api::outputs::preview),
        )
        .route(
            "/api/outputs/:kind/:id/download",
            get(crate::api::outputs::download),
        )
        .route(
            "/api/conversations/:id/context-manifest",
            get(crate::api::context_manifest::get_handler),
        )
}
