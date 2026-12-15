use super::*;

pub(super) fn projects(
    conn: &Connection,
    now: i64,
    project: bool,
    review: bool,
    out: &mut Vec<Finding>,
) -> rusqlite::Result<()> {
    let mut stmt=conn.prepare(
        "SELECT t.id,t.workspace_id,t.title,t.status,t.priority,t.updated_at,e.id,e.status,e.attempt,
         CASE WHEN e.workflow_run_id IS NULL THEN 0 ELSE 1 END
         FROM tasks t JOIN workspaces w ON w.id=t.workspace_id AND w.status='active'
         LEFT JOIN task_executions e ON e.id=(SELECT x.id FROM task_executions x WHERE x.task_id=t.id
             ORDER BY x.attempt DESC,x.updated_at DESC,x.rowid DESC LIMIT 1)
         WHERE t.status IN ('waiting_user','waiting_approval','blocked','failed','ready','draft')
           AND t.completed_at IS NULL AND t.updated_at BETWEEN ?1 AND ?2
         ORDER BY t.updated_at DESC,t.id LIMIT 100"
    )?;
    let mut rows = stmt.query([now - 30 * DAY, now])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let space: String = row.get(1)?;
        let title: String = row.get(2)?;
        let status: String = row.get(3)?;
        let priority: String = row.get(4)?;
        let updated: i64 = row.get(5)?;
        let execution: Option<String> = row.get(6)?;
        let last: Option<String> = row.get(7)?;
        let attempt: i64 = row.get::<_, Option<i64>>(8)?.unwrap_or(0);
        let workflow = row.get::<_, i64>(9)? != 0;
        if !safe(&title) || matches!(last.as_deref(), Some("completed" | "cancelled" | "running")) {
            continue;
        }
        let high = priority == "high";
        let (kind, state, action, next, rank) = match status.as_str() {
            "failed" if review => (
                "review",
                "执行失败",
                "先检查最后成功的步骤及已产生的文件，核实失败前是否已提交。",
                "只在确认没有重复操作风险后，考虑从失败位置继续。",
                if high { 82 } else { 66 },
            ),
            "waiting_user" if project => (
                "project",
                "待补充信息",
                "任务等待输入。建议先核实缺少的是目标、资料还是验收标准。",
                "在原空间补充信息后再继续。",
                78,
            ),
            "waiting_approval" if project => (
                "project",
                "等待审批",
                "下一步需要你核对操作对象、内容和影响范围。",
                "请在原任务查看待确认操作。",
                75,
            ),
            "blocked" if project => (
                "project",
                "存在阻塞",
                "建议先核对上游任务产物和当前可用权限，再决定是否调整顺序。",
                "等阻塞条件改变后复查。",
                if high { 80 } else { 63 },
            ),
            "draft" | "ready" if project && high && now - updated >= 2 * DAY => (
                "project",
                "高优先级任务两天未更新",
                "建议先确认交付物和验收人，再从最小可执行步骤开始。",
                "检查是否已在线下完成。",
                55,
            ),
            _ => continue,
        };
        let source = if workflow { "工作流" } else { "任务" };
        let extra = if attempt > 0 {
            format!("，最近执行为第 {attempt} 次")
        } else {
            String::new()
        };
        let workspace_id = Some(space.clone());
        out.push(Finding {
            key: identity(kind, &workspace_id, &id),
            fingerprint: digest(&format!(
                "{title}|{status}|{priority}|{execution:?}|{last:?}"
            )),
            kind: kind.into(),
            workspace_id,
            title: format!("{state} · {}", short(&title)),
            evidence: format!("{source}记录显示「{state}」{extra}。"),
            action: action.into(),
            next: next.into(),
            route: route("workspaces", &space),
            priority: rank,
        });
    }
    Ok(())
}

#[derive(Default)]
struct Activity {
    cases: BTreeSet<String>,
    days: BTreeSet<i64>,
    ids: Vec<String>,
}
pub(super) fn executions(
    conn: &Connection,
    now: i64,
    review: bool,
    habit: bool,
    out: &mut Vec<Finding>,
) -> rusqlite::Result<()> {
    // Only inspect transition metadata. A tool result can contain credentials,
    // page text or messages and must never be passed through as a follow-up.
    let mut stmt=conn.prepare(&format!("{LOCAL}
      SELECT c.id,c.workspace,r.tool_call_id,r.name,r.execution_status,r.verification_status,r.updated_at
      FROM conversation_execution_records r JOIN local_chats c ON c.id=r.conversation_id
      WHERE r.updated_at BETWEEN ?1 AND ?2 AND r.execution_status IN ('succeeded','failed')
      ORDER BY r.updated_at DESC,r.rowid DESC LIMIT 500"))?;
    let mut rows = stmt.query([now - 30 * DAY, now])?;
    let mut patterns = BTreeMap::<(Option<String>, String), Activity>::new();
    let mut seen = BTreeSet::new();
    while let Some(row) = rows.next()? {
        let chat: String = row.get(0)?;
        let workspace: Option<String> = row.get(1)?;
        let call: String = row.get(2)?;
        let name: String = row.get(3)?;
        let state: String = row.get(4)?;
        let verification: String = row.get(5)?;
        let stamp: i64 = row.get(6)?;
        let label = match name.as_str() {
            "read_file" => "读取文件",
            "write_file" => "创建文件",
            "edit_file" => "编辑文件",
            "ai_search" => "检索资料",
            "image_generation" => "生成图片",
            "visible_browser_open" => "打开网页",
            "visible_browser_observe" => "读取网页",
            "software_observe" => "观察软件窗口",
            "software_control" => "操作软件控件",
            "bash" | "process" => "运行命令",
            "grep" | "glob" => "查找文件",
            _ => continue,
        };
        let newest = seen.insert((chat.clone(), name.clone()));
        if state == "failed" || verification == "failed" {
            if review && newest && now - stamp <= 7 * DAY {
                let reason = if state == "failed" {
                    "执行失败"
                } else {
                    "工具已返回，但结果验证失败"
                };
                out.push(Finding {
                    key: identity("review", &workspace, &format!("{chat}:{name}")),
                    fingerprint: digest(&format!("{call}|{reason}")),
                    kind: "review".into(),
                    workspace_id: workspace,
                    title: format!("复盘 · {label}"),
                    evidence: format!("原对话最近一次「{label}」{reason}。"),
                    action: "建议先查看原操作的结果和回执，确认实际改变了什么，避免重复执行。"
                        .into(),
                    next: "检查是否已有替代方法完成了这一步。".into(),
                    route: route("chat", &chat),
                    priority: 60,
                });
            }
            continue;
        }
        if habit
            && matches!(
                name.as_str(),
                "ai_search"
                    | "write_file"
                    | "edit_file"
                    | "image_generation"
                    | "visible_browser_open"
            )
        {
            let stats = patterns.entry((workspace, label.into())).or_default();
            stats.cases.insert(chat);
            stats.days.insert(stamp / DAY);
            stats.ids.push(call);
        }
    }
    for ((space, label), stats) in patterns {
        if stats.days.len() < 3 || stats.cases.len() < 2 {
            continue;
        }
        out.push(Finding {
            key: identity("habit", &space, &label),
            fingerprint: digest(&stats.ids.join("|")),
            kind: "habit".into(),
            workspace_id: space,
            title: format!("可复用的步骤 · {label}"),
            evidence: format!(
                "近 30 天的样本中有 {} 天、{} 个对话共 {} 次成功调用「{label}」。",
                stats.days.len(),
                stats.cases.len(),
                stats.ids.len()
            ),
            action: "重复使用同一工具不一定代表相同流程。建议先比对每次的输入、结果和验收方式。"
                .into(),
            next: "仅当步骤固定且你需要复用时再建立自动化。".into(),
            route: Some("/automations".into()),
            priority: 38,
        });
    }
    Ok(())
}

pub(super) fn interests(
    conn: &Connection,
    now: i64,
    out: &mut Vec<Finding>,
) -> rusqlite::Result<()> {
    let mut stmt=conn.prepare(
        "SELECT m.id,m.content,g.revision,g.scope FROM memories m JOIN memory_governance g ON g.memory_id=m.id
         WHERE g.status='active' AND m.category='preference' AND m.source!='document'
         AND (g.valid_from IS NULL OR g.valid_from<=?1) AND (g.valid_until IS NULL OR g.valid_until>?1)
         AND (g.scope='profile' OR EXISTS(SELECT 1 FROM workspaces w WHERE g.scope='workspace:'||w.id AND w.status='active'))
         AND NOT EXISTS(SELECT 1 FROM knowledge_document_chunks k WHERE k.memory_id=m.id)
         AND length(m.content) BETWEEN 5 AND 120 ORDER BY m.updated_at DESC,m.id LIMIT 80")?;
    let mut rows = stmt.query([now])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let text: String = row.get(1)?;
        let revision: i64 = row.get(2)?;
        let scope: String = row.get(3)?;
        if !safe(&text)
            || ![
                "感兴趣",
                "我喜欢研究",
                "我想了解",
                "我经常关注",
                "长期关注",
                "我喜欢学习",
                "我爱好",
            ]
            .iter()
            .any(|phrase| text.contains(phrase))
            || ["不感兴趣", "不再", "不要", "不喜欢"]
                .iter()
                .any(|term| text.contains(term))
        {
            continue;
        }
        let space = scope.strip_prefix("workspace:").map(str::to_owned);
        out.push(Finding {
            key: identity("interest", &space, &id),
            fingerprint: digest(&format!("{id}|{revision}")),
            kind: "interest".into(),
            workspace_id: space,
            title: format!("兴趣线索 · {}", short(&text)),
            evidence: format!("来自当前有效的偏好记忆，第 {revision} 版。"),
            action: "建议先选一个具体问题，分别整理已有笔记、可信来源和可实践的例子。".into(),
            next: "等你回到相关话题时再交流。".into(),
            route: Some("/memory".into()),
            priority: 30,
        });
    }
    Ok(())
}

pub(super) fn files(conn: &Connection, now: i64, out: &mut Vec<Finding>) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare(
        "SELECT id,name FROM knowledge_documents d WHERE created_at BETWEEN ?1 AND ?2
        AND NOT EXISTS(SELECT 1 FROM knowledge_collection_documents cd WHERE cd.document_id=d.id)
        ORDER BY created_at DESC,id LIMIT 60",
    )?;
    let mut rows = stmt.query([now - 14 * DAY, now])?;
    let mut groups = BTreeMap::<String, Vec<String>>::new();
    let mut ids = Vec::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let name: String = row.get(1)?;
        if !safe(&name) || name.contains(['/', '\\']) {
            continue;
        }
        let extension = name
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_lowercase())
            .unwrap_or_default();
        let kind = match extension.as_str() {
            "pdf" => "PDF",
            "doc" | "docx" | "odt" => "文档",
            "xls" | "xlsx" | "csv" => "表格",
            "md" | "txt" => "笔记",
            "ppt" | "pptx" => "演示",
            "epub" => "电子书",
            _ => "其他",
        };
        groups.entry(kind.into()).or_default().push(short(&name));
        ids.push(id);
    }
    if ids.len() < 2 {
        return Ok(());
    }
    let summary = groups
        .iter()
        .map(|(kind, names)| format!("{kind} {} 份", names.len()))
        .collect::<Vec<_>>()
        .join("、");
    let examples = groups
        .values()
        .map(|names| names[0].clone())
        .take(3)
        .collect::<Vec<_>>()
        .join("、");
    out.push(Finding {
        key: identity("files", &None, "unfiled"),
        fingerprint: digest(&ids.join("|")),
        kind: "files".into(),
        workspace_id: None,
        title: "整理新入库的资料".into(),
        evidence: format!("近 14 天的样本中，{} 份资料没有归入集合。", ids.len()),
        action: format!("按文件类型列出分组建议，{summary}。例如 {examples}。"),
        next: "按实际主题选择集合，原件没有移动。".into(),
        route: Some("/knowledge".into()),
        priority: 44,
    });
    Ok(())
}
