//! Real model loop against scripted local completions. Search returns fixed
//! receipts in memory and never instantiates a network client.
use super::*;
use crate::safety::{
    DescriptorError, PermissionId, ResourceDescriptor, ResourceScope, SideEffectKind,
    ToolSecurityDescriptor,
};
pub(super) struct Search(pub(super) Arc<AtomicUsize>);
#[async_trait]
impl Tool for Search {
    fn name(&self) -> &str {
        "ai_search"
    }
    fn description(&self) -> &str {
        "Inert search fixture"
    }
    fn parameters(&self) -> Value {
        json!({"type":"object","properties":{"query":{"type":"string"}}})
    }
    fn risk_level(&self) -> crate::tools::RiskLevel {
        crate::tools::RiskLevel::Medium
    }
    fn security_descriptor(&self, _: &Value) -> Result<ToolSecurityDescriptor, DescriptorError> {
        Ok(ToolSecurityDescriptor {
            tool_name: self.name().into(),
            requested_permissions: vec![
                PermissionId::NetworkRequest.in_scope(ResourceScope::NetworkTarget)
            ],
            resources: vec![ResourceDescriptor::Network {
                url: "https://api.anysearch.com/v1/search".into(),
                method: "POST".into(),
            }],
            default_risk: self.risk_level(),
            side_effects: vec![SideEffectKind::NetworkEgress],
        })
    }
    async fn execute(&self, args: Value) -> ToolResult {
        self.0.fetch_add(1, Ordering::SeqCst);
        let (url, excerpt) = if args["query"] == "delta" {
            ("https://one.invalid/report", "delta starts at noon")
        } else {
            (
                "https://two.invalid/bulletin",
                "operator confirms midday opening",
            )
        };
        let result = json!({"request_id":"local","results":[{"url":url,"title":"delta","snippet":excerpt}],"total_results":1,"search_time_ms":1});
        ToolResult::success_with_structured(format!("{url} {excerpt}"), Some(result))
    }
}

#[tokio::test]
async fn unverified_draft_is_withheld_until_a_second_lookup() {
    let mut state = AgentState::new("test".into());
    state.add_user_message("What did Delta announce?".into());
    state.add_assistant_message(Some("A schedule change.".into()), None);
    state.add_user_message("Can we still arrive at eleven?".into());
    let query = |s: &str| vec![json!({"fixture_tool":"ai_search","fixture_args":{"query":s}})];
    let answer = "Noon [first](https://one.invalid/report) [second](https://two.invalid/bulletin)";
    let s = run_in_conversation(
        vec![
            query("delta"),
            vec![json!({"fixture_answer":"unverified draft https://invented.invalid"})],
            query("operator"),
            vec![json!({"fixture_answer":format!("{}\n{}",answer,r#"<!--claim-check [{"claim":"Noon","sources":[{"url":"https://one.invalid/report","quote":"delta starts at noon"},{"url":"https://two.invalid/bulletin","quote":"operator confirms midday opening"}]}]-->"#)})],
        ],
        true,
        false,
        state,
        "evidence-fixture",
        false,
    )
    .await;
    assert_eq!(
        s.executed,
        2,
        "{:?}",
        s.state
            .messages
            .iter()
            .map(|m| &m.content)
            .collect::<Vec<_>>()
    );
    assert_eq!(s.requests, 4);
    assert_eq!(s.state.output, answer);
    assert!(!s.events.iter().any(|e| e
        .token
        .as_deref()
        .is_some_and(|t| t.contains("invented.invalid"))));
}
