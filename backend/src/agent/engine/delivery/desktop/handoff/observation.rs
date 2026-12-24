use super::*;

impl Flow {
    pub(super) fn advance(&mut self, value: String) {
        self.input_call = None;
        self.search_after_miss = None;
        if self.recovering_field {
            self.recovered_field = self
                .steps
                .get(self.values.len())
                .filter(|s| s.op == Op::Observe && s.target != "@selected")
                .map(|s| s.app.clone());
        }
        self.recovering_field = false;
        self.tried_field_scan = false;
        self.values.push(value);
        self.last_miss = None;
        self.broad_probe = false;
        self.selected_group = None;
        self.choices.clear();
        self.waiting = None;
        self.view = None;
        self.failures = 0;
        self.note.clear();
    }
    pub(in super::super) fn observe(
        &mut self,
        tool: &str,
        args: &Value,
        result: &ToolResult,
        ok: bool,
        root: &Path,
    ) {
        let proof = result.structured.as_ref().unwrap_or(&Value::Null);
        if tool == "software_sessions" && ok {
            self.sessions.clear();
            self.generations.clear();
            for item in proof["software"]["sessions"]
                .as_array()
                .into_iter()
                .flatten()
            {
                if let (Some(id), Some(name)) =
                    (item["target"]["session_id"].as_str(), item["app"].as_str())
                {
                    if item["allow_observe"] == true {
                        if let Some(g) = item["target"]["generation"].as_u64() {
                            self.generations.insert(id.into(), g);
                        }
                        self.sessions.insert(
                            id.to_owned(),
                            (name.to_owned(), item["allow_actions"] == true),
                        );
                    }
                }
            }
            return;
        }
        if !ok {
            if tool == "read_file"
                && (result.content.contains("os error 2)")
                    || result.content.contains("os error 3)"))
            {
                if let Some(pattern) = self.search_after_miss.take() {
                    self.input_call = Some(("glob", json!({"pattern":pattern})));
                }
            }
            self.rejected();
            self.view = None;
            self.note="当前操作未通过验证，检查失败反馈，改用更精确的查询或修正参数；不要重放已生效动作。".into();
            return;
        }
        let Some(s) = self.current() else { return };
        if tool == "glob"
            && s.op == Op::ReadFile
            && args["pattern"] == format!("**/{}", s.target)
            && Path::new(&s.target).components().count() == 1
        {
            let mut lines = result.content.lines();
            if let (Some(line), None) = (lines.next(), lines.next()) {
                let candidate = Path::new(line);
                if candidate.file_name() == Path::new(&s.target).file_name() {
                    if let (Ok(base), Ok(real)) = (root.canonicalize(), candidate.canonicalize()) {
                        if real.is_file() && real.starts_with(&base) {
                            self.steps[self.values.len()].target = line.to_owned();
                            self.input_call = Some(("read_file", json!({"path":line})));
                            self.failures = 0;
                        }
                    }
                }
            }
            return;
        }
        if (tool == s.op.tool() && matches!(s.op, Op::ReadFile | Op::WriteFile))
            || (s.op == Op::WriteFile && tool == "edit_file")
        {
            if let Some(text) =
                read(root, Path::new(&s.target)).and_then(|b| String::from_utf8(b).ok())
            {
                if (s.op == Op::ReadFile && (s.expect.is_empty() || text.contains(&s.expect)))
                    || (s.op == Op::WriteFile && text.contains(&s.expect))
                {
                    if let Some(v) = extract(&text, &s.extract) {
                        self.advance(v);
                        return;
                    }
                }
            }
            self.rejected();
            self.note =
                "实际文件回读与目标不一致，请检查路径、内容和取值方式，再修正剩余步骤。".into();
            return;
        }
        if proof["state"] != "verified"
            || proof["verification_scope"] != "software_window_interaction"
        {
            return;
        }
        if tool == "software_control" && proof["software"]["session"]["id"] == s.app {
            self.waiting = proof["software"]["session"]["generation"].as_u64();
            self.view = None;

            return;
        }
        let obs = &proof["software"]["observation"];
        if tool != "software_observe"
            || obs["target"]["session_id"] != s.app
            || self
                .waiting
                .is_some_and(|n| obs["target"]["generation"] != n)
        {
            return;
        }
        self.view = Some(obs.clone());
        let controls = obs["controls"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        // Use supported actions from the live control instead of repeating an
        // unsupported click when selection of that same item is the postcondition.
        if self.waiting.is_none()
            && s.op == Op::Invoke
            && normalized(&s.target) == normalized(&s.expect)
        {
            let hits = controls
                .iter()
                .filter(|c| c["enabled"] == true && matches(c, &s.target))
                .collect::<Vec<_>>();
            if let [hit] = hits.as_slice() {
                if hit["actions"].as_array().is_some_and(|a| {
                    a.iter().any(|x| x == "select") && !a.iter().any(|x| x == "invoke")
                }) {
                    self.steps[self.values.len()].op = Op::Select;
                    self.note = "当前控件仅支持选择，已改为选择并重新核对选中状态。".into();
                    return;
                }
            }
        }
        if s.op == Op::Observe && s.target == "@selected" {
            // Different tab groups can have simultaneous selections. Never bind
            // the first match in the prefix of an accessibility tree.
            let selected = obs["controls"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|c| c["selected"] == true)
                .collect::<Vec<_>>();
            if let Some(choice) = &self.selected_group {
                let hits = selected
                    .iter()
                    .filter(|c| {
                        c["role"] == choice["role"]
                            && c["automation_id"] == choice["automation_id"]
                            && c["name"] == choice["name"]
                            && c["visible_text"] == choice["visible_text"]
                    })
                    .collect::<Vec<_>>();
                if let [hit] = hits.as_slice() {
                    if let Some(value) = hit["visible_text"]
                        .as_str()
                        .or_else(|| hit["name"].as_str())
                        .filter(|t| s.expect.is_empty() || t.contains(&s.expect))
                        .and_then(|t| extract(t, &s.extract))
                    {
                        self.advance(value);
                        return;
                    }
                }
                self.selected_group = None;
                self.note = "选中项状态变化，需要重新读取。".into();
                self.rejected();
                return;
            }
            if selected.len() > 1 {
                self.choices=selected.iter().enumerate().map(|(i,c)|json!({"index":i+1,"role":c["role"],"automation_id":c["automation_id"],"name":c["name"],"visible_text":c["visible_text"]})).collect();
                return;
            }
            if selected.is_empty() {
                // A filtered selection search can hide ordinary labelled fields.
                // Widen once, then bind to a field only with evidence in the request.
                if args["query"] == "@selected" && self.last_miss.is_none() {
                    self.last_miss = Some("当前窗口未返回选中控件，改为查看可见字段。".into());
                    self.last_probe = None;
                    self.broad_probe = true;
                    return;
                }
                let candidates = fields(obs)
                    .into_iter()
                    .filter(|v| {
                        v["field"].as_str().is_some_and(|label| {
                            label.chars().count() >= 2
                                && normalized(&self.objective).contains(&normalized(label))
                        })
                    })
                    .collect::<Vec<_>>();
                if !candidates.is_empty() {
                    self.recovering_field = true;
                    if candidates.len() == 1 {
                        self.steps[self.values.len()].target =
                            candidates[0]["field"].as_str().unwrap().to_owned();
                        self.selected_group = candidates.into_iter().next();
                        self.last_probe = None;
                    } else {
                        self.choices = candidates
                            .into_iter()
                            .enumerate()
                            .map(|(i, mut c)| {
                                c["index"] = json!(i + 1);
                                c
                            })
                            .collect();
                    }
                    self.last_miss = None;
                    return;
                }
                if self.tried_field_scan && self.last_miss.is_none() && args["query"].is_null() {
                    self.scan_missed = true;
                    self.last_probe = None;
                    return;
                }
                self.last_miss = Some(
                    "窗口未提供选中项，检查目标窗口和实际字段标题，不要继续查询 @selected。".into(),
                );
                self.rejected();
                return;
            }
            if args["query"].as_str().is_none_or(|q| q.is_empty()) {
                if self.tried_field_scan {
                    self.last_probe = None;
                    self.scan_missed = true;
                }
                self.note="窗口可同时有多个选中项。根据用户所说的对象和返回的各组 AutomationId，用 query 针对正确组再次观察，核对唯一选中项；不要选用无关的工具栏。".into();
                return;
            }
        }
        if s.op == Op::Observe && s.target != "@selected" {
            let candidates = fields(obs)
                .into_iter()
                .filter(|c| {
                    c["value"]
                        .as_str()
                        .is_some_and(|v| s.expect.is_empty() || v.contains(&s.expect))
                })
                .collect::<Vec<_>>();
            if let Some(choice) = self.selected_group.take() {
                if let Some(value) = candidates
                    .iter()
                    .find(|c| c["field"] == choice["field"] && c["value"] == choice["value"])
                    .and_then(|c| c["value"].as_str())
                    .and_then(|v| extract(v, &s.extract))
                {
                    self.advance(value);
                } else {
                    self.note = "所选字段在回读时发生变化，请重新确认当前状态。".into();
                    self.last_probe = None;
                    self.rejected();
                }
                return;
            }
            let exact = candidates
                .iter()
                .filter(|c| {
                    c["field"]
                        .as_str()
                        .is_some_and(|k| normalized(k) == normalized(&s.target))
                })
                .collect::<Vec<_>>();
            if let [field] = exact.as_slice() {
                if let Some(value) = field["value"].as_str().and_then(|v| extract(v, &s.extract)) {
                    self.advance(value);
                    return;
                }
            }
            let direct = obs["controls"].as_array().into_iter().flatten().any(|c| {
                c["automation_id"]
                    .as_str()
                    .is_some_and(|id| normalized(id) == normalized(&s.target))
            });
            if !candidates.is_empty() && !direct {
                self.choices = candidates;
                return;
            }
        }
        for c in obs["controls"].as_array().into_iter().flatten() {
            let text = c["visible_text"]
                .as_str()
                .or_else(|| c["name"].as_str())
                .unwrap_or_default();
            let matched = matches(c, &s.target);
            let confirmed = match s.op {
                Op::Observe => {
                    (matched || s.target == "@selected" && c["selected"] == true)
                        && (s.expect.is_empty() || text.contains(&s.expect))
                }
                Op::Invoke => {
                    self.waiting.is_some()
                        && normalized(text) == normalized(&s.expect)
                        && !c["actions"]
                            .as_array()
                            .is_some_and(|a| a.iter().any(|a| a == "invoke"))
                }
                Op::Select => matched && c["selected"] == true,
                Op::SetValue => text == s.expect && matched,
                Op::Check | Op::Uncheck => {
                    matched && c["toggle_state"] == if s.op == Op::Check { "on" } else { "off" }
                }
                Op::Expand | Op::Collapse => {
                    matched
                        && c["expand_state"]
                            == if s.op == Op::Expand {
                                "expanded"
                            } else {
                                "collapsed"
                            }
                }
                _ => false,
            };
            if confirmed {
                if let Some(v) = extract(text, &s.extract) {
                    self.advance(v);
                    return;
                }
            }
        }
        if s.op == Op::Observe || !controls.iter().any(|c| matches(c, &s.target)) {
            let available=controls.iter().filter(|c|c["enabled"]==true)
                .filter_map(|c| Some(json!({"role":c["role"],"name":c["name"].as_str()?.chars().take(64).collect::<String>(),"actions":c["actions"]})))
                .take(12).collect::<Vec<_>>();
            self.last_miss = Some(json!({"missing":s.target,"available":available}).to_string());
            if self.failures == 0 && self.waiting.is_none() && args["query"].is_string() {
                self.last_probe = None;
                self.broad_probe = true;
            }
            self.rejected();
        }
    }
}
