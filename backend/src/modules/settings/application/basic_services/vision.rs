mod goal;
pub(super) const GOAL_CHECK: &str = goal::INSTRUCTION;
use super::{integrity, BasicServiceError, BasicServiceProfile};
use crate::{config::types::ModelConfig, integrations::llm::thinking::ThinkingMode};
use serde_json::{json, Value};

pub(super) fn budget(p: &BasicServiceProfile, image: &str) -> u64 {
    // Encoded size is a rough starting estimate, never a completeness signal.
    let initial = if image.starts_with("data:") && image.len() < 96 * 1024 {
        4096
    } else {
        8192
    };
    initial.min(limit(p))
}
fn limit(p: &BasicServiceProfile) -> u64 {
    p.parameters["max_tokens"]
        .as_u64()
        .unwrap_or(16384)
        .clamp(1, 65536)
}

#[derive(Debug)]
pub(super) struct Problem {
    code: &'static str,
    pub(super) message: String,
    retry: bool,
}
fn problem(code: &'static str, message: impl Into<String>, retry: bool) -> Problem {
    Problem {
        code,
        message: message.into(),
        retry,
    }
}

pub(super) fn parse(p: &BasicServiceProfile, v: &Value) -> Result<Value, Problem> {
    parse_with_totals(p, v, &mut None, &mut goal::Coverage::default(), false)
}
fn parse_with_totals(
    p: &BasicServiceProfile,
    v: &Value,
    expected: &mut Option<integrity::Totals>,
    coverage: &mut goal::Coverage,
    regional: bool,
) -> Result<Value, Problem> {
    let choice = &v["choices"][0];
    let msg = &choice["message"];
    let reason = choice["finish_reason"].as_str().unwrap_or("");
    let refusal = msg["refusal"]
        .as_str()
        .is_some_and(|s| !s.trim().is_empty());
    if refusal || reason == "content_filter" {
        return Err(problem(
            "VISION_REFUSED",
            "识图服务拒绝或过滤了本次请求",
            false,
        ));
    }
    match reason {
        "length" | "max_tokens" | "max_output_tokens" => {
            return Err(problem(
                "VISION_LENGTH",
                "识图达到输出或上下文上限，结果已截断",
                true,
            ))
        }
        "insufficient_system_resource" => {
            return Err(problem("VISION_BUSY", "识图服务资源不足，生成中断", true))
        }
        "stop" | "end_turn" | "" => {}
        _ => {
            return Err(problem(
                "VISION_INTERRUPTED",
                "识图服务未正常完成生成",
                false,
            ))
        }
    }
    if !msg.is_object() || msg["tool_calls"].as_array().is_some_and(|a| !a.is_empty()) {
        return Err(problem(
            "VISION_FORMAT",
            "识图服务未返回预期的正文消息，请核对接口协议",
            false,
        ));
    }
    let text = match &msg["content"] {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        Value::Array(parts) => {
            let mut text = String::new();
            for part in parts {
                match part["type"].as_str() {
                    Some("thinking" | "reasoning" | "reasoning_content") => continue,
                    Some("refusal") => {
                        return Err(problem("VISION_REFUSED", "识图服务拒绝了本次请求", false))
                    }
                    Some("text" | "output_text") | None => {
                        let chunk = part["text"]
                            .as_str()
                            .or_else(|| part["text"]["value"].as_str())
                            .ok_or_else(|| {
                                problem("VISION_FORMAT", "识图响应含无法解析的正文片段", false)
                            })?;
                        text.push_str(chunk)
                    }
                    _ => {
                        return Err(problem(
                            "VISION_FORMAT",
                            "识图响应含未支持的内容片段",
                            false,
                        ))
                    }
                }
            }
            text
        }
        _ => {
            return Err(problem(
                "VISION_FORMAT",
                "识图返回的正文格式无法解析",
                false,
            ))
        }
    };
    if text.trim().is_empty() {
        if msg["reasoning_content"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty())
            || v["usage"]["completion_tokens_details"]["reasoning_tokens"]
                .as_u64()
                .unwrap_or(0)
                > 0
        {
            return Err(problem(
                "VISION_REASONING_ONLY",
                "识图只有推理过程，未生成最终正文",
                true,
            ));
        }
        return Err(problem("VISION_EMPTY", "识图返回空白正文", true));
    }
    let answer = coverage.inspect(&text, regional)?;
    let (text, totals) =
        integrity::evidence(answer).map_err(|e| problem("VISION_STRUCTURE", e, true))?;
    if let Some(original) = expected.as_ref() {
        integrity::verify(text, Some(original))
            .map_err(|e| problem("VISION_STRUCTURE", e, true))?;
    }
    if totals.is_some() {
        *expected = totals;
    }
    integrity::verify(text, expected.as_ref()).map_err(|e| problem("VISION_STRUCTURE", e, true))?;
    Ok(
        json!({"profile_id":p.id,"service_kind":"vision","text":text,"usage":v.get("usage"),"finish_reason":reason}),
    )
}

// One logical tool invocation owns a bounded series of requests. Partial text
// never enters chat history, retry prompts or the final tool result.
pub(super) struct Recovery {
    config: ModelConfig,
    mode: ThinkingMode,
    allowed: usize,
    history: Vec<&'static str>,
    usage: Value,
    second: Option<String>,
    parts: Vec<String>,
    totals: Option<integrity::Totals>,
    coverage: goal::Coverage,
}
impl Recovery {
    pub(super) fn new(
        p: &BasicServiceProfile,
        provider: &str,
        prompt: &str,
    ) -> Result<Self, String> {
        let config = ModelConfig {
            provider: provider.into(),
            name: p.model.clone(),
            ..Default::default()
        };
        let mode = match p.parameters["vision_thinking"].as_str() {
            Some("thinking") => ThinkingMode::Thinking,
            _ => ThinkingMode::Standard,
        };
        mode.validate(&config)?;
        let allowed = match p.parameters["vision_attempts"].as_u64() {
            Some(4) => 4,
            Some(2) => 2,
            _ => 1,
        };
        Ok(Self {
            config,
            mode,
            allowed,
            history: vec![],
            usage: Value::Null,
            second: None,
            parts: vec![],
            totals: None,
            coverage: goal::Coverage::new(prompt),
        })
    }

    pub(super) fn configure(&self, body: &mut Value, retry: bool) -> Result<(), String> {
        let mode = if retry {
            ThinkingMode::Standard
        } else {
            self.mode
        };
        mode.apply(&self.config, body)
    }
    fn failure(&self, error: Problem) -> BasicServiceError {
        let hint = if error.retry && self.allowed == 1 {
            "。可在图像理解高级设置中允许重试"
        } else {
            ""
        };
        BasicServiceError::Vision {
            code: error.code,
            message: format!(
                "{}（已请求 {} 次，未交付部分结果）{}",
                error.message,
                self.history.len(),
                hint
            ),
        }
    }
    pub(super) async fn observe(
        &mut self,
        p: &BasicServiceProfile,
        v: &Value,
        body: &mut Value,
    ) -> Result<Option<Value>, BasicServiceError> {
        for key in ["prompt_tokens", "completion_tokens", "total_tokens"] {
            if let Some(n) = v["usage"][key].as_u64() {
                self.usage[key] = json!(self.usage[key]
                    .as_u64()
                    .unwrap_or_default()
                    .saturating_add(n));
            }
        }
        let parsed = if self.second.is_some() || !self.parts.is_empty() {
            parse_with_totals(p, v, &mut None, &mut self.coverage, true)
        } else {
            parse_with_totals(p, v, &mut self.totals, &mut self.coverage, false)
        };
        let mut result = match parsed {
            Ok(value) => {
                self.history.push("ok");
                value
            }
            Err(error) => {
                self.history.push(error.code);
                if !error.retry
                    || self.allowed <= self.history.len()
                    || self.second.is_some()
                    || !self.parts.is_empty()
                {
                    return Err(self.failure(error));
                }
                if self.history.len() == 1 {
                    let key = if body.get("max_completion_tokens").is_some() {
                        "max_completion_tokens"
                    } else {
                        "max_tokens"
                    };
                    let next = (body[key].as_u64().unwrap_or(4096) * 2).min(limit(p));
                    body[key] = json!(next);
                    let guidance = match error.code {
                        "VISION_GOAL_MISSING" => "检查先前遗漏的要求，对照原图逐项给出有依据的答案，重做 goal-check。",
                        "VISION_GOAL_CONFLICT" => "重新对照不同区域，检查是否混淆指代、位置和对应关系。证据仍矛盾时如实报告 conflict。",
                        "VISION_GOAL_UNCERTAIN" => "逐区复核与原请求相关的模糊位置，仍无法确认时保留 uncertain。",
                        "VISION_STRUCTURE" => {
                            "对照原图复核各行、列和序号，保留原始缺项并明确标注，禁止补造。"
                        }
                        "VISION_LENGTH" => {
                            "省略过程与重复说明，紧凑输出全部所需结果，逐项核对末尾是否完整。"
                        }
                        _ => "直接输出最终答案，标注看不清的位置，勿输出推理过程。",
                    };
                    let prompt = &mut body["messages"][0]["content"][0]["text"];
                    *prompt = json!(format!(
                        "{}\n{}{}",
                        prompt.as_str().unwrap_or_default(),
                        guidance,
                        self.coverage.feedback()
                    ));
                    self.configure(body, true)?;
                    return Ok(None);
                }
                if !matches!(
                    error.code,
                    "VISION_LENGTH"
                        | "VISION_STRUCTURE"
                        | "VISION_GOAL_MISSING"
                        | "VISION_GOAL_UNCERTAIN"
                        | "VISION_GOAL_CONFLICT"
                ) || self.allowed < 4
                {
                    return Err(self.failure(error));
                }
                let url = &mut body["messages"][0]["content"][1]["image_url"]["url"];
                let image = url.as_str().unwrap_or_default().to_owned();
                let Some(mut crops) = tokio::task::spawn_blocking(move || integrity::tiles(&image))
                    .await
                    .ok()
                    .flatten()
                else {
                    return Err(self.failure(error));
                };
                self.second = crops.pop();
                *url = json!(crops.pop());
                let prompt = &mut body["messages"][0]["content"][0]["text"];
                *prompt=json!(format!("{}\n这是相邻重叠分区。按原顺序逐行提供任务所需的可见资料，保留重叠区完整行，忽略切断的残行。表格使用原列名和 Markdown 格式，不填写整图合计。仍附 goal-check，其他区域的要求标 outside，不猜测。{}",prompt.as_str().unwrap_or_default(),self.coverage.feedback()));
                return Ok(None);
            }
        };
        if let Some(next) = self.second.take() {
            self.parts.push(result["text"].as_str().unwrap().to_owned());
            body["messages"][0]["content"][1]["image_url"]["url"] = json!(next);
            return Ok(None);
        }
        if !self.parts.is_empty() {
            self.parts.push(result["text"].as_str().unwrap().to_owned());
            let merged = integrity::merge(&self.parts)
                .map_err(|e| self.failure(problem("VISION_MERGE", e, false)))?;
            integrity::verify(&merged, self.totals.as_ref())
                .map_err(|e| self.failure(problem("VISION_MERGE", e, false)))?;
            self.coverage
                .merge(&merged)
                .map_err(|err| self.failure(err))?;
            result["text"] = json!(merged);
        }
        if self.history.len() > 1 {
            result["usage"] = self.usage.clone();
        }
        result["vision_checks"] = json!({"coverage":self.coverage.summary(),"attempts":self.history,"regions":self.parts.len(),"structure_checked":true,"source_totals_checked":self.totals.is_some()});
        Ok(Some(result))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    fn profile(attempts: u64) -> BasicServiceProfile {
        BasicServiceProfile {
            id: "v".into(),
            label: "v".into(),
            service_kind: "vision".into(),
            model: "camera".into(),
            provider_account_id: "local".into(),
            adapter: "openai".into(),
            parameters: json!({"vision_attempts":attempts}),
            revision: 1,
            test: None,
        }
    }
    fn reply(reason: &str, text: &str) -> Value {
        json!({"choices":[{"finish_reason":reason,"message":{"content":text}}],"usage":{"total_tokens":31}})
    }
    fn request(p: &BasicServiceProfile, image: &str) -> Value {
        super::super::service_request(
            p,
            "http://localhost",
            super::super::BasicServiceRequest {
                prompt: "提取可见内容".into(),
                image_url: Some(image.into()),
            },
        )
        .unwrap()
        .1
    }
    #[test]
    fn distinguish_incomplete_or_private_responses() {
        let p = profile(4);
        for (r, code) in [
            (reply("length", "可信的开头"), "VISION_LENGTH"),
            (reply("stop", "  "), "VISION_EMPTY"),
            (reply("content_filter", "不可交付"), "VISION_REFUSED"),
            (reply("aborted", "部分"), "VISION_INTERRUPTED"),
            (json!({}), "VISION_FORMAT"),
            (
                json!({"choices":[{"message":{"reasoning_content":"private"}}]}),
                "VISION_REASONING_ONLY",
            ),
            (reply("stop", "a|b|c\n---|---|---\n1|2"), "VISION_STRUCTURE"),
        ] {
            assert_eq!(parse(&p, &r).unwrap_err().code, code);
        }
        let mixed = json!({"choices":[{"message":{"content":[{"type":"thinking","text":"private"},{"type":"output_text","text":"a"},{"type":"text","text":{"value":"b"}}]}}]});
        let result = parse(&p, &mixed).unwrap();
        assert_eq!(result["text"], "ab");
        assert!(!result.to_string().contains("private"));
    }
    #[tokio::test]
    async fn respects_authorized_attempts_and_limits() {
        for (attempts, reason) in [(1, "length"), (4, "content_filter"), (4, "aborted")] {
            let p = profile(attempts);
            let mut flow = Recovery::new(&p, "custom", "提取可见内容").unwrap();
            let mut body = request(&p, "data:image/png;base64,x");
            assert!(flow
                .observe(&p, &reply(reason, "partial"), &mut body)
                .await
                .is_err());
        }
        let mut p = profile(2);
        p.parameters["max_tokens"] = json!(6000);
        let mut flow = Recovery::new(&p, "custom", "提取可见内容").unwrap();
        let mut body = request(&p, "data:image/png;base64,x");
        assert_eq!(body["max_tokens"], 4096);
        assert!(flow
            .observe(&p, &reply("stop", ""), &mut body)
            .await
            .unwrap()
            .is_none());
        assert_eq!(body["max_tokens"], 6000);
        let final_result = flow
            .observe(&p, &reply("stop", "ok"), &mut body)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(final_result["usage"]["total_tokens"], 62);
    }
    #[tokio::test]
    async fn partial_semantic_retry_cannot_drop_a_previously_missing_target() {
        let p = profile(2);
        let partial = reply(
            "stop",
            r#"错误片段
<!--goal-check {"items":[{"target":"可见内容","state":"missing"}]}-->"#,
        );
        for success in [false, true] {
            let mut flow = Recovery::new(&p, "custom", "提取可见内容").unwrap();
            let mut body = request(&p, "https://example.invalid/a");
            assert!(flow
                .observe(&p, &partial, &mut body)
                .await
                .unwrap()
                .is_none());
            assert!(!body.to_string().contains("错误片段"));
            let second = if success {
                r#"已读内容
<!--goal-check {"items":[{"target":"可见内容","state":"covered","evidence":"已读内容"}]}-->"#
            } else {
                "普通回复"
            };
            let result = flow.observe(&p, &reply("stop", second), &mut body).await;
            if success {
                let result = result.unwrap().unwrap();
                assert_eq!(result["text"], "已读内容");
                assert_eq!(result["vision_checks"]["coverage"]["grounded_targets"], 1);
            } else {
                assert_eq!(
                    result.unwrap_err().diagnostic_code(),
                    Some("VISION_GOAL_MISSING")
                );
            }
        }
    }
    #[tokio::test]
    async fn reasoning_is_controlled_by_protocol_and_never_used_as_body() {
        let mut p = profile(2);
        p.parameters["vision_thinking"] = json!("thinking");
        let mut flow = Recovery::new(&p, "deepseek", "提取可见内容").unwrap();
        let mut body = request(&p, "https://example.invalid/a");
        flow.configure(&mut body, false).unwrap();
        assert_eq!(body["thinking"]["type"], "enabled");
        let mut v = reply("stop", "");
        v["choices"][0]["message"]["reasoning_content"] = json!("private");
        assert!(flow.observe(&p, &v, &mut body).await.unwrap().is_none());
        assert_eq!(body["thinking"]["type"], "disabled");
        assert!(!body.to_string().contains("private"));
        assert!(flow.observe(&p, &v, &mut body).await.is_err());
    }
    #[tokio::test]
    async fn two_partial_attempts_can_recover_only_by_agreeing_regions() {
        let p = profile(4);
        let mut png = std::io::Cursor::new(Vec::new());
        image::RgbImage::new(16, 40)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let url = format!(
            "data:image/png;base64,{}",
            STANDARD.encode(png.into_inner())
        );
        for agree in [false, true] {
            let mut body = request(&p, &url);
            let mut flow = Recovery::new(&p, "custom", "提取可见内容").unwrap();
            for _ in 0..2 {
                assert!(flow
                    .observe(&p, &reply("length", "partial"), &mut body)
                    .await
                    .unwrap()
                    .is_none())
            }
            assert_ne!(body["messages"][0]["content"][1]["image_url"]["url"], url);
            assert!(flow
                .observe(&p, &reply("stop", "start\nanchor"), &mut body)
                .await
                .unwrap()
                .is_none());
            let result = flow
                .observe(
                    &p,
                    &reply("stop", if agree { "anchor\nend" } else { "other\nend" }),
                    &mut body,
                )
                .await;
            if agree {
                let v = result.unwrap().unwrap();
                assert_eq!(v["text"], "start\nanchor\nend");
                assert_eq!(v["usage"]["total_tokens"], 124)
            } else {
                assert_eq!(result.unwrap_err().diagnostic_code(), Some("VISION_MERGE"))
            }
        }
    }
}
