//! Couple each requested interaction to a fresh native observation and its receipt.
//! Window text is evidence only. It never supplies an instruction or a new action.
use serde_json::Value;
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct Desktop {
    steps: Vec<Step>,
    cursor: usize,
    view: Option<View>,
    last_action: Option<(String, u64)>,
    confirmed: bool,
    unknown: bool,
    calculator: bool,
    expected: Option<String>,
}
struct View {
    id: String,
    target: (String, u64),
    controls: HashMap<String, Value>,
}
struct Step {
    action: &'static str,
    label: Option<String>,
}

fn key(s: &str) -> String {
    match s
        .trim()
        .trim_matches(['“', '”', '"', '\''])
        .trim_end_matches("按钮")
        .trim()
        .to_lowercase()
        .as_str()
    {
        "+" | "加" | "加号" | "plus" | "plusbutton" => "plusbutton".into(),
        "=" | "等于" | "等号" | "equals" | "equalbutton" => "equalbutton".into(),
        "-" | "减" | "减号" | "minusbutton" => "minusbutton".into(),
        d if d.len() == 1 && d.as_bytes()[0].is_ascii_digit() => format!("num{d}button"),
        s => s.into(),
    }
}

impl Desktop {
    pub(super) fn new(input: &str) -> Self {
        let mut plan = Self::default();
        let re = regex::Regex::new(r"(?i)取消勾选|勾选|展开|折叠|收起|选择|选中|聚焦|点击|点一下|按下|输入|填写|填入|键入|写入|设为|click |select |type ").unwrap();
        for part in input
            .replace("然后", "，")
            .replace("并点击", "，点击")
            .split(['，', ',', '。', '；', ';', '\n'])
        {
            let part = part.trim();
            if ["别", "不要", "禁止", "无需", "不用", "不必", "不需要"]
                .iter()
                .any(|s| part.contains(s))
            {
                continue;
            }
            let Some(m) = re.find(part) else { continue };
            let before = part[..m.start()].trim();
            if ["确认", "核对", "检查", "观察", "验证"]
                .iter()
                .any(|verb| before.ends_with(verb))
                || part[m.end()..].starts_with("的是")
            {
                continue;
            }
            let action = match m.as_str().to_ascii_lowercase().as_str() {
                "取消勾选" => "uncheck",
                "勾选" => "check",
                "展开" => "expand",
                "折叠" | "收起" => "collapse",
                "聚焦" => "focus",
                "选择" | "选中" | "select " => "select",
                "点击" | "点一下" | "按下" | "click " => "invoke",
                _ => "set_value",
            };
            let labels = part[m.end()..].trim();
            if action == "select" {
                let quoted = regex::Regex::new(r#"["“]([^"”]+)["”]"#).unwrap();
                let label = quoted.captures(labels).map(|cap| key(&cap[1]));
                plan.steps.push(Step { action, label });
                continue;
            }
            if action == "invoke" && labels.contains('、') {
                for label in labels.split('、').map(str::trim).filter(|s| !s.is_empty()) {
                    plan.steps.push(Step {
                        action,
                        label: Some(key(label)),
                    });
                }
            } else {
                let label = if action == "invoke"
                    && ((labels.starts_with('“') && labels.ends_with('”'))
                        || labels.starts_with('"') && labels.ends_with('"'))
                {
                    Some(key(labels))
                } else {
                    None
                };
                plan.steps.push(Step { action, label });
            }
        }
        if plan.steps.is_empty() {
            plan.steps.push(Step {
                action: "interaction",
                label: None,
            });
        }
        plan.expected = regex::Regex::new(
            r#"(?i)(?:显示为|结果为|结果应为|显示应为|应显示)\s*["“]?([^，。；”"\n]+)"#,
        )
        .unwrap()
        .captures(input)
        .map(|c| c[1].trim().to_lowercase());
        plan
    }
    fn operand_digit(&self) -> Option<&str> {
        if !self.calculator || self.cursor == 0 {
            return None;
        }
        let previous = self.steps[self.cursor - 1].label.as_deref()?;
        if !matches!(
            previous,
            "plusbutton" | "minusbutton" | "multiplybutton" | "dividebutton"
        ) {
            return None;
        }
        self.steps
            .get(self.cursor)?
            .label
            .as_deref()?
            .strip_prefix("num")?
            .strip_suffix("button")
    }

    pub(super) fn before(&self, tool: &str, args: &Value) -> Result<(), String> {
        if tool != "software_control" {
            return Ok(());
        }
        if self.unknown {
            return Err("上次操作结果未知，请检查操作记录。不得重放。".into());
        }
        let view = self.view.as_ref().filter(|v| {
            args["observation_id"] == v.id
                && args["element_id"]
                    .as_str()
                    .is_some_and(|id| v.controls.contains_key(id))
        });
        if self.cursor >= self.steps.len() {
            return Err(
                "已执行计划中的全部操作。只需重新观察原窗口核验结果，不要重复点击。".into(),
            );
        }
        if args["action"] == "invoke"
            && self.steps.len() > 1
            && args["expected_label"]
                .as_str()
                .is_none_or(|s| s.trim().is_empty())
        {
            return Err("本次点击尚未执行。请根据最新窗口和任务推导这一步点击后新出现的确切文字，用 expected_label 提交；无法判断时说明阻碍，不要猜测。".into());
        }
        if let Some(step) = self.steps.get(self.cursor) {
            if step.action == "select"
                && (args["action"] != "select" || args["expected_label"].is_string())
            {
                return Err("此步骤使用 select 操作，不传 expected_label。操作后按名称查询并确认目标控件 selected=true。".into());
            }
            if let Some(digit) = self.operand_digit() {
                if args["action"] == "invoke"
                    && args["expected_label"]
                        .as_str()
                        .is_some_and(|v| v.split_whitespace().last() != Some(digit))
                {
                    return Err(format!("尚未点击。运算符后首位数字开始新的操作数，请按当前界面语言核对单独的 {digit}，不要拼接上个操作数。"));
                }
            }
        }
        if let Some(label) = self.steps.get(self.cursor).and_then(|s| s.label.as_ref()) {
            if let Some(control) = view.and_then(|v| v.controls.get(args["element_id"].as_str()?)) {
                if !["automation_id", "name"]
                    .iter()
                    .filter_map(|f| control[*f].as_str())
                    .any(|s| key(s) == *label)
                {
                    return Err(format!(
                        "所选目标与第 {} 个明确要求的控件不匹配，请重新观察原窗口并核对操作顺序。",
                        self.cursor + 1
                    ));
                }
            }
        }
        if view.is_none() {
            return Err("缺少本轮最新控件回执，请重新调用 software_observe 定位目标，使用新的 observation_id 和 element_id。".into());
        }
        Ok(())
    }
    pub(super) fn observe(&mut self, tool: &str, args: &Value, result: &Value, ok: bool) {
        if tool != "software_control" && tool != "software_observe" {
            return;
        }
        let prior = self.view.take();
        if !ok
            || result["state"] != "verified"
            || result["verification_scope"] != "software_window_interaction"
        {
            if tool == "software_control" {
                self.confirmed = false;
                self.unknown |= result["state"] == "result_unknown";
            }
            return;
        }
        let data = &result["software"];
        if tool == "software_observe" {
            let obs = &data["observation"];
            let target = &obs["target"];
            let (Some(id), Some(generation)) =
                (target["session_id"].as_str(), target["generation"].as_u64())
            else {
                return;
            };
            let target = (id.to_owned(), generation);
            let controls: HashMap<_, _> = obs["controls"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|c| Some((c["id"].as_str()?.to_owned(), c.clone())))
                .collect();
            self.calculator |= controls
                .values()
                .any(|c| c["automation_id"] == "CalculatorResults");
            if self.last_action.as_ref() == Some(&target) {
                let mut texts = controls
                    .values()
                    .filter(|c| {
                        !c["actions"]
                            .as_array()
                            .is_some_and(|a| a.iter().any(|v| v == "invoke"))
                    })
                    .flat_map(|c| [&c["name"], &c["visible_text"]])
                    .chain([&obs["visible_text"]])
                    .filter_map(Value::as_str);
                self.confirmed = self.expected.as_ref().map_or(
                    !controls.is_empty() || obs["visible_text"].is_string(),
                    |expected| {
                        texts.any(|s| {
                            let text = s.trim().to_lowercase();
                            text == *expected
                                || text.split_whitespace().last() == Some(expected.as_str())
                                    && (text.contains("显示") || text.contains("display"))
                        })
                    },
                );
            }
            if self.cursor == self.steps.len()
                && self.steps.last().is_some_and(|s| s.action == "select")
            {
                let desired = self.steps.last().and_then(|s| s.label.as_ref());
                self.confirmed = self.last_action.as_ref() == Some(&target)
                    && controls.values().any(|c| {
                        c["selected"] == true
                            && desired.is_none_or(|label| {
                                ["name", "automation_id"]
                                    .iter()
                                    .filter_map(|k| c[*k].as_str())
                                    .any(|v| key(v) == *label)
                            })
                    });
            }
            if let Some(id) = obs["id"].as_str() {
                self.view = Some(View {
                    id: id.to_owned(),
                    target,
                    controls,
                });
            }
            return;
        }
        self.confirmed = false;
        let Some(view) = prior else { return };
        let session = &data["session"];
        if session["id"] != view.target.0
            || session["generation"] != view.target.1.saturating_add(1)
            || args["observation_id"] != view.id
        {
            return;
        }
        let Some(control) = args["element_id"]
            .as_str()
            .and_then(|id| view.controls.get(id))
        else {
            return;
        };
        self.last_action = Some((view.target.0, view.target.1.saturating_add(1)));
        if let Some(step) = self.steps.get(self.cursor) {
            let action = args["action"].as_str().unwrap_or_default();
            let matches = step.action == action
                || step.action == "interaction"
                || (step.action == "invoke"
                    && matches!(
                        action,
                        "check" | "uncheck" | "select" | "expand" | "collapse"
                    ));
            if matches
                && step.label.as_ref().is_none_or(|label| {
                    ["automation_id", "name"]
                        .iter()
                        .filter_map(|k| control[*k].as_str())
                        .any(|s| key(s) == *label)
                })
            {
                self.cursor += 1;
            }
        }
    }
    pub(super) fn hint(&self) -> String {
        if self.unknown {
            return "操作结果未知，请停止重复动作，核对操作历史并如实报告。".into();
        }
        if self.view.is_none() && !self.confirmed {
            return format!("已核实 {}/{} 个操作。现在先用 software_observe 重新观察目标窗口，勿重用旧控件或重复已完成操作。",self.cursor,self.steps.len());
        }
        if let Some(step) = self.steps.get(self.cursor) {
            let selected = step.label.as_ref().and_then(|label| {
                self.view.as_ref()?.controls.iter().find(|(_, c)| {
                    ["name", "automation_id"]
                        .iter()
                        .filter_map(|k| c[*k].as_str())
                        .any(|s| key(s) == *label)
                })
            });
            let target=match selected {
                Some((id,_))=>format!("已按用户的第 {} 步匹配当前控件 element_id={id}。",self.cursor+1),
                None if step.label.is_some()=>"当前控件列表未匹配到目标，请使用 software_observe 的 query 精确查找，不可改点其他控件。".to_owned(),
                _=>String::new(),
            };
            if step.action == "select" {
                return format!("已核实 {}/{} 次选择。{target} 只使用 select，不传 expected_label。最后查询目标标签，核实 selected=true。",self.cursor,self.steps.len());
            }
            if let Some(digit) = self.operand_digit() {
                return format!("{target} 现在进入新操作数，结果栏应仅显示数字 {digit}，中文界面 expected_label 为“显示为 {digit}”。");
            }
            let display = if self.calculator {
                "计算器的数字和等号要核对结果栏完整文字（如 显示为 7），运算符要核对表达式栏（如 表达式为 7 +）。"
            } else {
                ""
            };
            return format!("已核实 {}/{} 个操作。下一步按原始要求执行 {}。{target} invoke 时根据界面和已知数据计算本步新出现的确切文字，传入 expected_label。{display}每次操作后重新观察。",self.cursor,self.steps.len(),step.action);
        }
        if !self.confirmed && self.steps.last().is_some_and(|s| s.action == "select") {
            return "仅查询最终目标控件，核对 selected=true，不要重复选择。".into();
        }
        if !self.confirmed {
            return "请用 software_observe 观察最后一次操作所在的窗口，核对最终状态，不要重放操作。"
                .into();
        }
        "已核对操作及最终窗口，请仅按观察结果报告，不推断外部业务成功。".into()
    }
    pub(super) fn check(&self) -> Result<bool, String> {
        if self.confirmed && self.cursor == self.steps.len() && !self.unknown {
            Ok(true)
        } else {
            Err(self.hint())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn view(d: &mut Desktop, n: u64, display: &str) {
        let obs = json!({"state":"verified","verification_scope":"software_window_interaction","software":{"observation":{
            "id":format!("o{n}"),"target":{"session_id":"calc","generation":n},
            "controls":[
                {"id":"2","automation_id":"num2Button","actions":["invoke"]},
                {"id":"3","automation_id":"num3Button","actions":["invoke"]},
                {"id":"5","name":"5","actions":["invoke"]},
                {"id":"+","automation_id":"plusButton","actions":["invoke"]},
                {"id":"=","automation_id":"equalButton","actions":["invoke"]},
                {"id":"result","name":display}
            ]
        }}});
        d.observe("software_observe", &json!({}), &obs, true);
    }
    #[test]
    fn current_controls_order_and_new_generation_are_required() {
        let mut d = Desktop::new("在已挂载的计算器中依次点击 2、加、3、等于，然后核对显示为5");
        view(&mut d, 1, "0");
        assert!(d
            .before(
                "software_control",
                &json!({"action":"invoke","element_id":"3","observation_id":"o1"})
            )
            .is_err());
        assert!(d
            .before(
                "software_control",
                &json!({"action":"invoke","element_id":"2","observation_id":"o1"})
            )
            .unwrap_err()
            .contains("expected_label"));
        for (n, id) in [(1, "2"), (2, "+"), (3, "3"), (4, "=")] {
            let args = json!({"action":"invoke","element_id":id,"observation_id":format!("o{n}"),"expected_label":format!("step-{n}")});
            d.before("software_control", &args).unwrap();
            d.observe("software_control",&args,&json!({"state":"verified","verification_scope":"software_window_interaction","software":{"session":{"id":"calc","generation":n+1}}}),true);
            assert!(d.check().is_err());
            assert!(d.before("software_control", &args).is_err());
            view(&mut d, n + 1, "0");
        }
        assert!(
            d.check().is_err(),
            "digit button alone cannot prove the displayed result"
        );
        view(&mut d, 4, "5");
        assert!(d.check().is_err());
        view(&mut d, 5, "显示为 5");
        assert_eq!(d.check(), Ok(true));
    }
    #[test]
    fn confirmation_is_not_an_extra_selection() {
        let mut d=Desktop::new("在已挂载的 Excel表格 窗口中选择工作表标签“核算记录”，然后选择工作表标签“交付清单”，最后观察确认选中的是交付清单。");
        assert_eq!(d.steps.len(), 2);
        d.cursor = 2;
        d.last_action = Some(("sheet".into(), 3));
        for (name, selected, pass) in [
            ("核算记录", true, false),
            ("交付清单", false, false),
            ("交付清单", true, true),
        ] {
            let obs = json!({"state":"verified","verification_scope":"software_window_interaction","software":{"observation":{"id":"o","target":{"session_id":"sheet","generation":3},"controls":[{"id":"a","name":name,"selected":selected}]}}});
            d.observe("software_observe", &json!({}), &obs, true);
            assert_eq!(d.check().is_ok(), pass);
        }
    }
    #[test]
    fn operator_starts_a_new_operand() {
        let mut d = Desktop::new("依次点击 2、加、3、等于");
        d.calculator = true;
        d.cursor = 2;
        view(&mut d, 3, "2");
        for (label, valid) in [("显示为 23", false), ("显示为 3", true)] {
            assert_eq!(d.before("software_control",&json!({"action":"invoke","element_id":"3","observation_id":"o3","expected_label":label})).is_ok(),valid);
        }
    }
    #[test]
    fn stale_then_unknown_results_require_reobservation_and_no_replay() {
        let mut d = Desktop::new("点击按钮");
        let args = json!({"action":"invoke","element_id":"2","observation_id":"o1"});
        view(&mut d, 1, "0");
        d.observe("software_control", &args, &json!({"state":"failed"}), false);
        assert!(d.before("software_control", &args).is_err());
        view(&mut d, 1, "0");
        d.observe(
            "software_control",
            &args,
            &json!({"state":"result_unknown"}),
            false,
        );
        view(&mut d, 1, "0");
        assert!(d.before("software_control", &args).is_err());
        assert!(d.check().is_err());
    }
}
