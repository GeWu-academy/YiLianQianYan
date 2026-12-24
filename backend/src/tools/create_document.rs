//! Create a conversation-owned attachment, without accepting a filesystem path.
use crate::{
    app::state::AppServer,
    modules::task::deliverable_renderers::{
        self, DeliverableFormat, DocumentContent, DocumentSection,
    },
    tools::{RiskLevel, Tool, ToolExecutionContext, ToolResult},
};
use serde_json::{json, Value};
use std::sync::Weak;

pub(crate) const NAME: &str = "create_document";
pub(crate) struct CreateDocument(pub Weak<AppServer>);

fn render(args: &Value) -> Result<(String, &'static str, &'static str, Vec<u8>), String> {
    let title = args["title"].as_str().unwrap_or_default().trim();
    let format = args["format"].as_str().unwrap_or_default();
    let content = args["content"].as_str().unwrap_or_default().trim();
    if title.is_empty()
        || title.chars().count() > 128
        || title.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || title.chars().any(char::is_control)
    {
        return Err("请提供不含路径的文档标题".into());
    }
    // This field is a display title, not a destination path. In a conversion
    // the model may reuse the source name. Keep interior dots and versions.
    let title = match title.rsplit_once('.') {
        Some((stem, ext))
            if [
                "txt", "md", "markdown", "doc", "docx", "htm", "html", "csv", "tsv", "json", "pdf",
                "rtf", "xls", "xlsx", "ppt", "pptx",
            ]
            .iter()
            .any(|source| ext.eq_ignore_ascii_case(source)) =>
        {
            stem.trim_end()
        }
        _ => title,
    };
    if title.is_empty() || matches!(title, "." | "..") {
        return Err("文档标题不能为空".into());
    }
    if content.is_empty() || content.len() > 512 * 1024 {
        return Err("请提供完整正文，单个文档不超过 512 KB".into());
    }
    match format {
        "docx" => {
            let name = deliverable_renderers::file_name_for_format(
                &format!("{title}.docx"),
                DeliverableFormat::Docx,
            )
            .map_err(|e| e.to_string())?;
            let mut document = DocumentContent {
                title: title.to_owned(),
                sections: Vec::new(),
                sources: Vec::new(),
            };
            for text in content.lines().map(str::trim).filter(|t| !t.is_empty()) {
                let heading = text.trim_start_matches('#');
                if heading.len() < text.len() && heading.starts_with(' ') {
                    if heading.trim() != document.title {
                        document.sections.push(DocumentSection {
                            heading: heading.trim().into(),
                            paragraphs: vec![],
                            table: None,
                        });
                    }
                    continue;
                }
                if document.sections.is_empty() {
                    document.sections.push(DocumentSection {
                        heading: String::new(),
                        paragraphs: vec![],
                        table: None,
                    });
                }
                let section = document.sections.last_mut().unwrap();
                if text.starts_with('|') && text.ends_with('|') && text.len() > 2 {
                    let cells = text[1..text.len() - 1]
                        .split('|')
                        .map(|c| c.trim().to_owned())
                        .collect::<Vec<_>>();
                    if !cells
                        .iter()
                        .all(|c| c.trim_matches(':').chars().all(|v| v == '-'))
                    {
                        section.table.get_or_insert_with(Vec::new).push(cells);
                    }
                } else {
                    if section.table.is_some() {
                        document.sections.push(DocumentSection {
                            heading: String::new(),
                            paragraphs: vec![text.into()],
                            table: None,
                        });
                    } else {
                        section.paragraphs.push(text.into())
                    }
                }
            }
            let result =
                deliverable_renderers::render_docx(&name, &document).map_err(|e| e.to_string())?;
            Ok((
                name,
                deliverable_renderers::DOCX_MIME,
                "word_document",
                result.bytes,
            ))
        }
        "html" => {
            let lower = content.to_ascii_lowercase();
            if !lower.contains("<html") || !lower.contains("</html>") || content.starts_with("```")
            {
                return Err("请直接传入完整的 HTML 页面，不要包含 Markdown 代码围栏。".into());
            }
            Ok((
                format!("{title}.html"),
                "text/html",
                "interactive_page",
                content.as_bytes().to_vec(),
            ))
        }
        _ => Err("支持 docx 或 html".into()),
    }
}

fn save(server: &AppServer, conversation: &str, call: &str, args: &Value) -> Result<Value, String> {
    let (name, mime, kind, bytes) = render(args)?;
    let previous = server.db.conversation_output_for_call(conversation, call)?;
    let service = &server.resource_service;
    let resource_id = if let Some(previous) = previous {
        if previous.source_tool != NAME || previous.title != name {
            return Err("这个调用已经绑定了其他成果".into());
        }
        previous.resource_id.ok_or("之前的成果不可用")?
    } else {
        let output = uuid::Uuid::new_v4().to_string();
        let preview = crate::modules::resource::extract_preview(&name, mime, &bytes);
        if kind == "word_document" && preview.status != "ready" {
            return Err("生成的 Word 内容未通过读取验证".into());
        }
        let resource=service.ingest(&name,mime,&bytes,json!({"source":"conversation-output","source_tool":NAME,"conversation_id":conversation,"output_id":output,"preview":preview})).map_err(|e|e.to_string())?;
        if service
            .read_bytes(&resource.id)
            .map_err(|e| e.to_string())?
            != bytes
        {
            return Err("文档写入后校验失败".into());
        }
        let now = chrono::Utc::now().timestamp_millis();
        server.db.conn().execute("INSERT INTO conversation_outputs(id,conversation_id,tool_call_id,kind,title,source_tool,status,resource_id,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,'ready',?7,?8,?8)",
            rusqlite::params![output,conversation,call,kind,name,NAME,resource.id,now]).map_err(|e|e.to_string())?;
        resource.id
    };
    let saved = server
        .db
        .conversation_output_for_call(conversation, call)?
        .ok_or("文档登记失败")?;
    if saved.resource_id.as_deref() != Some(resource_id.as_str())
        || service
            .read_bytes(&resource_id)
            .map_err(|e| e.to_string())?
            != bytes
    {
        return Err("未核实文档内容".into());
    }
    Ok(
        json!({"kind":kind,"resource_id":resource_id,"name":name,"size":bytes.len(),"mime_type":mime,"output_id":saved.id,"verified":true}),
    )
}

#[async_trait::async_trait]
impl Tool for CreateDocument {
    fn name(&self) -> &str {
        NAME
    }
    fn description(&self) -> &str {
        "创建可预览和下载的对话附件。Word 用 docx，支持 Markdown 标题和表格。交互网页用 html，提交完整自包含 HTML。不会覆盖工作区文件。"
    }
    fn parameters(&self) -> Value {
        json!({"type":"object","properties":{"title":{"type":"string","description":"文档标题，不含路径及扩展名"},"format":{"type":"string","enum":["docx","html"]},"summary":{"type":"string","description":"互动讲解的简短结论和操作提示，作为页面上方的答复"},"content":{"type":"string","description":"完整正文或自包含网页源码，无代码围栏"}},"required":["title","format","content"],"additionalProperties":false})
    }
    fn risk_level(&self) -> RiskLevel {
        RiskLevel::Medium
    }
    async fn execute(&self, _: Value) -> ToolResult {
        ToolResult::error("创建文档需要当前对话")
    }
    async fn execute_with_context(
        &self,
        args: Value,
        context: &ToolExecutionContext,
    ) -> ToolResult {
        let (Some(server), Some(id)) = (self.0.upgrade(), context.conversation_id()) else {
            return ToolResult::error("当前对话已失效");
        };
        match save(&server, id, context.tool_call_id(), &args) {
            Ok(data) => ToolResult::success_with_structured(data.to_string(), Some(data)),
            Err(e) => ToolResult::error(e),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn titles_from_source_documents_use_the_requested_output_format() {
        for (input, expected) in [
            ("sample.txt", "sample.docx"),
            ("阅读笔记.MD", "阅读笔记.docx"),
            ("阶段 v1.2", "阶段 v1.2.docx"),
            ("验收.DOCX", "验收.docx"),
            ("年度.记录.2026.csv", "年度.记录.2026.docx"),
            ("读书笔记.html", "读书笔记.docx"),
        ] {
            let (name, _, kind, bytes) =
                render(&json!({"title":input,"format":"docx","content":"项目代号是蓝鹭。"}))
                    .unwrap();
            assert_eq!(name, expected);
            assert_eq!(kind, "word_document");
            assert!(bytes.starts_with(b"PK"));
        }
        assert_eq!(
            render(
                &json!({"title":"示例.docx","format":"html","content":"<html><p>正文</p></html>"})
            )
            .unwrap()
            .0,
            "示例.html"
        );
        for title in ["../note.txt", "dir/note.txt", "..", ".txt", "  .DOCX"] {
            assert!(render(&json!({"title":title,"format":"docx","content":"内容"})).is_err());
        }
    }

    #[test]
    fn real_docx_html_and_conversation_receipts() {
        let temp = std::env::temp_dir().join(format!("yl-doc-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&temp).unwrap();
        let server = AppServer::new(&temp.join("fixture.db"), temp.to_str().unwrap()).unwrap();
        let conv = server.db.create_conversation("附件").unwrap().id;
        for (kind, content) in [
            ("docx", "## 数据\n结果\n|名称|份数|\n|---|---|\n|示例|12|"),
            ("html", "<html><button>试试</button></html>"),
        ] {
            let args = json!({"title":"验收","format":kind,"content":content});
            let saved = save(&server, &conv, kind, &args).unwrap();
            assert_eq!(save(&server, &conv, kind, &args).unwrap(), saved);
            let data = server
                .resource_service
                .read_bytes(saved["resource_id"].as_str().unwrap())
                .unwrap();
            if kind == "docx" {
                assert!(data.starts_with(b"PK"));
            } else {
                assert_eq!(data, content.as_bytes());
            }
        }
        assert_eq!(server.db.conversation_outputs(&conv).unwrap().len(), 2);
        drop(server);
        let _ = std::fs::remove_dir_all(temp);
        assert!(render(&json!({"title":"../bad","format":"docx","content":"sample"})).is_err());
        assert!(render(&json!({"title":"bad","format":"html","content":"partial"})).is_err());
    }
}
