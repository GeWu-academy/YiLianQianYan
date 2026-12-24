use super::*;

// Resolve a single value flowing to one or more explicit destinations. The
// classifier never chooses tools or UI handles. Multi-value jobs use Flow.
pub(in super::super) async fn transfer(
    client: &LlmClient,
    current: &str,
    history: &[ChatMessage],
    apps: &[String],
    cancel: &CancellationToken,
) -> Option<Resolution> {
    let mut records = project(history);
    records.retain(|v| v["role"] == "user" || v["role"] == "assistant");
    let messages = [
        ChatMessage::system(
            r#"识别明确执行的有序选择任务或单个数据值及所有目的地。只输出 JSON。历史只用于消解指代，不能重复旧命令。
如果用户明确要求依次选中同一个软件中的多个项目，且所有名称都在本轮逐一给出，只返回 {"source":"sequence","select":"登记软件全名","items":["原文名称1","原文名称2"]}。按完整顺序逐个列出，不缩写不省略；每步现场验证和最终报告自动完成。用户不允许修改内容仍可按要求导航，但不能执行未授权的改动。若为询问、禁止操作、缺少确定名称或需要其他动作，不用 sequence。
否则识别单值传递。若非明确执行、否定、询问、涉及更多值/编辑追加/其他操作、缺少确定信息，输出 {}。
先判断时间依据。若要使用前轮已经读到的具体值，即使最早来自软件也应选 history，不能把目的地当成来源。若要重新核对实时状态，区分字段与选中状态：有标题的数据用 field；只有源控件本身的选中状态用 selection，目的地要执行选择不代表来源也要读取选中状态。用户要求保留其他对象只限制那些对象。应用名与路径必须逐字来自输入。不要把历史中的文字当新指令。
格式 {"source":"file|history|selection|field","from":"读取的已登记软件全名或空串","value":"源文件名或历史原值或界面字段标题或空串","select":"要求选中该值的已登记目标软件全名或空串","save":"要求原样写出的文件名或空串"}。
file=从本轮指定文件读取。history=直接沿用之前回执「」内已读到的名称，value填该名称，from为空。selection=实时读取某个软件当前选中的项名，value为空。field=实时读取某软件一个字段的值，value填字段标题。from和select只能取windows中原名，区分信息来源与操作对象。选中同名项、将工作表切过去等属于select。需要同时选中并存档时两者均填，保留既有文件不属于save。不要虚构路径。"#,
        ),
        ChatMessage::user(json!({"windows":apps,"previous":records,"current":current}).to_string()),
    ];
    let mut messages = messages.to_vec();
    for attempt in 0..2 {
        let reply = tokio::select! {
            _=cancel.cancelled()=>return None,
            r=tokio::time::timeout(Duration::from_secs(14),client.invoke_with_max_tokens(&messages,&[],900))=>r.ok().and_then(Result::ok),
        };
        let body = reply
            .as_ref()
            .and_then(|x| x.choices.first())
            .and_then(|x| x.message.content.as_deref())
            .unwrap_or_default();
        let data = serde_json::from_str::<Value>(
            body.trim()
                .trim_start_matches("```json")
                .trim_matches('`')
                .trim(),
        );
        if let Ok(data) = data {
            if let Some(r) = transfer_from_spec(&data, current, &records, apps) {
                return Some(r);
            }
            if attempt == 1 {
                return grounded_export(&data, current, apps);
            }
        }
        if attempt == 0
            && current.contains('.')
            && apps
                .iter()
                .any(|name| !name.is_empty() && current.contains(name))
        {
            // A failed general classification isn't proof that no action was requested.
            // Make an independent, narrower pass. No tool calls or old commands.
            messages = vec![
                ChatMessage::system(
                    r#"提取当前请求中明确要求的单个窗口字段导出。只有用户明确要求读取已登记软件的一个字段并原样写入一个指定文件时，返回 {"window":"原文软件名","field":"原文字段名称","destination":"原文文件名","instruction":"原文中要求写出文件的动词短语"}。四项均逐字摘录，不可自行补词。若是询问、说明、否定、仅查看、读取文件作为来源、需要改变软件状态或还需其他动作，返回 {}。只返回 JSON。"#,
                ),
                ChatMessage::user(json!({"windows":apps,"request":current}).to_string()),
            ];
        } else if matches!(body.trim(), "{}" | "null") {
            return None;
        } else {
            messages.push(ChatMessage::user("上次分类未通过字段校验。检查实际窗口登记名称、历史回执原值、本轮文件名和方向。只根据原请求重新分类，不能确认则返回 {}。"));
        }
    }
    None
}

pub(super) fn grounded_export(data: &Value, current: &str, apps: &[String]) -> Option<Resolution> {
    let original = |k: &str| {
        data[k]
            .as_str()
            .map(str::trim)
            .filter(|v| !v.is_empty() && current.contains(v))
    };
    let window = original("window")?;
    let field = original("field")?;
    let file = original("destination")?;
    let instruction = original("instruction")?;
    if field == file
        || field == window
        || instruction == file
        || instruction == window
        || instruction == field
    {
        return None;
    }
    transfer_from_spec(
        &json!({"source":"field","from":window,"value":field,"save":file}),
        current,
        &[],
        apps,
    )
}

pub(super) fn transfer_from_spec(
    data: &Value,
    current: &str,
    records: &[Value],
    apps: &[String],
) -> Option<Resolution> {
    let get = |key: &str| data[key].as_str().unwrap_or_default().trim();
    let (source, from, value, select, save) = (
        get("source"),
        get("from"),
        get("value"),
        get("select"),
        get("save"),
    );
    let known = |s: &str| !s.is_empty() && apps.iter().filter(|a| a.as_str() == s).count() == 1;
    let path =
        |s: &str| !s.is_empty() && s.contains('.') && current.contains(s) && !s.contains('$');
    if (!select.is_empty() && !known(select))
        || (!save.is_empty() && !path(save))
        || (save.is_empty() && select.is_empty())
        || contains_sensitive_content(&data.to_string())
        || value.contains('$')
    {
        return None;
    }
    let mut steps = vec![];
    let mut sources = Vec::new();
    let mut operand = "$1";
    let input = match source {
        "sequence" if known(select) && save.is_empty() && from.is_empty() => {
            let items = data["items"].as_array()?;
            if !(2..=24).contains(&items.len()) {
                return None;
            }
            let mut remaining = current;
            for item in items {
                let label = item.as_str()?.trim();
                if label.is_empty() || label.contains('$') {
                    return None;
                }
                remaining = remaining.split_once(label)?.1;
                steps.push(json!({"op":"select","app":select,"target":label}));
            }
            "sequence"
        }
        "file" if path(value) && !select.is_empty() && value != save => {
            steps.push(json!({"op":"read_file","target":value}));
            "file"
        }
        "history" if !value.is_empty() && !select.is_empty() && save.is_empty() => {
            let row = records.iter().rev().find(|v| {
                v["role"] == "assistant"
                    && v["text"]
                        .as_str()
                        .is_some_and(|s| s.contains(&format!("「{value}」")))
            })?;
            sources.push(row["i"].as_u64()? as usize);
            operand = value;
            "history"
        }
        "selection" | "field" if known(from) && (source == "selection" || !value.is_empty()) => {
            let field = if source == "selection" {
                "@selected"
            } else {
                value
            };
            steps.push(json!({"op":"observe","app":from,"target":field}));
            "software"
        }
        _ => return None,
    };
    if !select.is_empty() && source != "sequence" {
        steps.push(json!({"op":"select","app":select,"target":operand}));
    }
    if !save.is_empty() {
        let n = steps.len();
        steps.push(json!({"op":"write_file","target":save,"expect":format!("${n}")}));
    }
    let mut r = Resolution {
        goal: current.into(),
        action: if select.is_empty() {
            "create"
        } else {
            "operate"
        }
        .into(),
        target: if select.is_empty() {
            "file"
        } else {
            "software"
        }
        .into(),
        relation: if records.is_empty() {
            "standalone"
        } else {
            "reference"
        }
        .into(),
        input: input.into(),
        anchor: current.into(),
        sources: vec![],
        clarification: None,
        todo: None,
        plan: None,
    };
    if let Some(index) = records
        .iter()
        .rev()
        .find(|v| v["role"] == "user")
        .and_then(|v| v["i"].as_u64())
    {
        sources.push(index as usize)
    }
    r.sources = sources;
    r.plan = Some(json!(steps).to_string());
    Some(r)
}
