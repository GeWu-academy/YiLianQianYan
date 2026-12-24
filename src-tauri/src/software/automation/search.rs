//! Look up a control by an exposed name or automation ID without materializing
//! every descriptor in the prefix of the window. Resolve the same ControlView
//! path used by control() so the result still needs a live fingerprint match.
use super::*;
use windows::Win32::System::Variant::VARIANT;

pub(super) const MAX_DEPTH: usize = 64;
pub(super) const MAX_SIBLINGS: u32 = 4096;

unsafe fn path_in_window(
    automation: &IUIAutomation,
    walker: &IUIAutomationTreeWalker,
    root: &IUIAutomationElement,
    matched: &IUIAutomationElement,
    pid: u32,
    budget: &Budget,
) -> Result<Option<Vec<u32>>, SoftwareError> {
    let mut current = matched.clone();
    let mut path = Vec::new();
    loop {
        budget.check("query_ancestor")?;
        if current.CurrentProcessId().ok() != Some(pid as i32)
            || current.CurrentIsPassword().map_or(true, |v| v.as_bool())
        {
            return Ok(None);
        }
        if automation
            .CompareElements(&current, root)
            .is_ok_and(|v| v.as_bool())
        {
            path.reverse();
            return Ok(Some(path));
        }
        if path.len() >= MAX_DEPTH {
            return Ok(None);
        }
        if !path.is_empty() {
            let role = current
                .CurrentControlType()
                .map_err(|e| error("uia_provider_failed", e))?;
            if [
                UIA_WindowControlTypeId,
                UIA_EditControlTypeId,
                UIA_TextControlTypeId,
            ]
            .contains(&role)
            {
                return Ok(None);
            }
        }
        let Some(parent) = optional_child(walker.GetParentElement(&current))? else {
            return Ok(None);
        };
        let mut index = 0;
        while let Some(prev) = optional_child(walker.GetPreviousSiblingElement(&current))? {
            budget.check("query_sibling")?;
            index += 1;
            if index >= MAX_SIBLINGS {
                return Ok(None);
            }
            current = prev;
        }
        path.push(index);
        current = parent;
    }
}

pub(in crate::software) fn find_controls(
    target: &WindowIdentity,
    nonce: &str,
    read_content: bool,
    query: &str,
) -> Result<Vec<SoftwareControl>, SoftwareError> {
    let query = query.trim();
    if query.is_empty() {
        return Err(error("empty_control_query", "请填写控件名称或自动化标识"));
    }
    let budget = Budget::new();
    let _apartment = Apartment::enter()?;
    let owner = hosted::resolve(target)?;
    let automation = client(&budget)?;
    let mut controls = Vec::new();
    unsafe {
        let root = automation
            .ElementFromHandle(hosted::verify(target, &owner)?)
            .map_err(|e| error("uia_root_unavailable", e))?;
        let walker = automation
            .ControlViewWalker()
            .map_err(|e| error("uia_unavailable", e))?;
        let request = cache_request(&automation, &budget)?;
        let condition = || -> windows::core::Result<IUIAutomationCondition> {
            if query == "@selected" {
                let selected = automation.CreatePropertyCondition(
                    UIA_SelectionItemIsSelectedPropertyId,
                    &VARIANT::from(true),
                )?;
                let view = automation.ControlViewCondition()?;
                return automation.CreateAndCondition(&view, &selected);
            }
            let value = VARIANT::from(BSTR::from(query));
            let flags = PropertyConditionFlags(
                PropertyConditionFlags_IgnoreCase.0 | PropertyConditionFlags_MatchSubstring.0,
            );
            let contains = |property| {
                automation
                    .CreatePropertyConditionEx(property, &value, flags)
                    .or_else(|_| automation.CreatePropertyCondition(property, &value))
            };
            let by_name = contains(UIA_NamePropertyId)?;
            let by_id = contains(UIA_AutomationIdPropertyId)?;
            let either = automation.CreateOrCondition(&by_name, &by_id)?;
            let view = automation.ControlViewCondition()?;
            automation.CreateAndCondition(&view, &either)
        };
        let condition = condition().map_err(|e| error("uia_query_unavailable", e))?;
        budget.check("query_descendants")?;
        let hits = root
            .FindAll(TreeScope_Descendants, &condition)
            .map_err(|e| error("uia_provider_failed", e))?;
        let count = hits.Length().map_err(|e| error("uia_provider_failed", e))?;
        let query = query.to_lowercase();
        let search = (|| -> Result<(), SoftwareError> {
            for i in 0..count {
                if controls.len() >= 64 {
                    break;
                }
                budget.check("query_result")?;
                let element = hits
                    .GetElement(i)
                    .map_err(|e| error("uia_provider_failed", e))?;
                let Some(path) =
                    path_in_window(&automation, &walker, &root, &element, owner.pid, &budget)?
                else {
                    continue;
                };
                let mut item = match describe(&element, &path, nonce, &owner, &budget, &request) {
                    Ok(item) => item,
                    Err(e)
                        if matches!(
                            e.code.as_str(),
                            "foreign_control"
                                | "sensitive_control"
                                | "control_identity_unavailable"
                        ) =>
                    {
                        continue
                    }
                    Err(e) => return Err(e),
                };
                if read_content && element.CurrentIsOffscreen().is_ok_and(|v| !v.as_bool()) {
                    item.visible_text = read_visible_text(&element, &item)?;
                }
                // Do not even confirm a match on a Name hidden by content permissions.
                if (query == "@selected" && item.selected == Some(true))
                    || [
                        item.name.as_str(),
                        item.automation_id.as_str(),
                        item.visible_text.as_deref().unwrap_or_default(),
                    ]
                    .iter()
                    .any(|s| s.to_lowercase().contains(&query))
                {
                    controls.push(item);
                }
            }
            Ok(())
        })();
        if let Err(e) = search {
            if e.code != "uia_timeout" || controls.is_empty() {
                return Err(e);
            }
        }
    }
    hosted::verify(target, &owner)?;
    Ok(controls)
}
