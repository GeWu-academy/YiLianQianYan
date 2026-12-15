//! Exact UIA selectors for the desktop WeChat conversation surface. A chat name
//! in a message, search result or preview is never a conversation header.
use super::super::{client, identity, runtime_id, Budget};
use super::identity::error;
use super::ledger::{Delivery, Row};
use windows::{
    core::BSTR,
    Win32::{
        Foundation::{HWND, RECT},
        System::Variant::VARIANT,
        UI::Accessibility::*,
    },
};
use yilian_backend::software::{SoftwareError, WindowIdentity};

pub(super) type Element = IUIAutomationElement;
pub(super) type ResultOf<T> = Result<T, SoftwareError>;

pub(super) fn local_minute() -> String {
    use windows::Win32::Foundation::SYSTEMTIME;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLocalTime(time: *mut SYSTEMTIME);
    }
    let mut t = SYSTEMTIME::default();
    unsafe { GetLocalTime(&mut t) };
    format!("{:02}:{:02}", t.wHour, t.wMinute)
}
pub(super) fn unavailable(_: windows::core::Error) -> SoftwareError {
    error(
        "wechat_control_unavailable",
        "无法读取当前微信控件，请重新核对窗口",
    )
}
pub(super) fn changed() -> SoftwareError {
    error(
        "wechat_target_changed",
        "微信会话或窗口已变化，请核对后重试",
    )
}

pub(super) struct Surface<'a> {
    pub client: IUIAutomation,
    pub root: Element,
    pub hwnd: HWND,
    pub target: &'a WindowIdentity,
    pub name: &'a str,
    pub current_only: bool,
    pub budget: Budget,
}
pub(super) struct Chat {
    pub pane: Element,
    pub editor_element: Element,
    pub editor: IUIAutomationValuePattern,
    pub list: Element,
    pub identity: Vec<Vec<i32>>,
}

pub(super) fn session_label(name: &str, automation_id: &str, recipient: &str) -> bool {
    // The first line is a label. Following lines, when present, are previews.
    let item_id = automation_id.rsplit_once("session_item_").map(|(_, id)| id);
    let first = name.lines().next().unwrap_or("").trim();
    match item_id {
        Some(id) => id == recipient && first.starts_with(recipient),
        None => {
            first == recipient
                || first
                    .strip_prefix(recipient)
                    .is_some_and(|rest| rest.starts_with([' ', '\t', '\u{2028}', '\u{2029}']))
        }
    }
}

fn right_side(list: RECT, rect: RECT) -> bool {
    let width = i64::from(list.right) - i64::from(list.left);
    let left_pad = i64::from(rect.left) - i64::from(list.left);
    let right_pad = i64::from(list.right) - i64::from(rect.right);
    width > 0
        && rect.right > rect.left
        && rect.bottom > rect.top
        && rect.top >= list.top
        && rect.bottom <= list.bottom
        && right_pad >= 0
        && right_pad * 5 <= width
        && left_pad * 4 >= width
}

fn status(value: &str) -> Delivery {
    let value = value.trim().to_ascii_lowercase();
    if [
        "发送失败",
        "发送未成功",
        "重新发送",
        "重试",
        "重发",
        "send failed",
        "resend",
        "retry",
        "send_error",
        "senderror",
        "sendfail",
        "send_fail",
    ]
    .iter()
    .any(|marker| value.contains(marker))
        || value == "!"
    {
        Delivery::Failed
    } else if [
        "发送中",
        "正在发送",
        "待发送",
        "sending",
        "pending",
        "loading",
    ]
    .iter()
    .any(|marker| value.contains(marker))
    {
        Delivery::Pending
    } else {
        Delivery::Clear
    }
}

impl Surface<'_> {
    unsafe fn inspect_bubble(
        &self,
        row: &Element,
        list: RECT,
        text: &str,
    ) -> ResultOf<(bool, Delivery)> {
        let visible = !row.CurrentIsOffscreen().map_err(unavailable)?.as_bool();
        let mut outgoing =
            visible && right_side(list, row.CurrentBoundingRectangle().map_err(unavailable)?);
        let mut delivery = Delivery::Clear;
        let descendants = row
            .FindAll(
                TreeScope_Descendants,
                &self.client.CreateTrueCondition().map_err(unavailable)?,
            )
            .map_err(unavailable)?;
        for i in -1..descendants.Length().map_err(unavailable)? {
            let item = if i < 0 {
                row.clone()
            } else {
                descendants.GetElement(i).map_err(unavailable)?
            };
            self.owned(&item)?;
            if item.CurrentIsOffscreen().map_err(unavailable)?.as_bool() {
                continue;
            }
            let class = item.CurrentClassName().map_err(unavailable)?.to_string();
            let id = item.CurrentAutomationId().map_err(unavailable)?.to_string();
            let state = item.CurrentItemStatus().map_err(unavailable)?.to_string();
            let help = item.CurrentHelpText().map_err(unavailable)?.to_string();
            let label = if i < 0 {
                String::new()
            } else {
                item.CurrentName().map_err(unavailable)?.to_string()
            };
            // An incoming message can contain any of these words. Only providers'
            // status fields and dedicated subcontrols count as status evidence.
            for value in [state.as_str(), id.as_str(), class.as_str()]
                .into_iter()
                .chain(
                    [help.as_str(), label.as_str()]
                        .into_iter()
                        .filter(|s| *s != text),
                )
            {
                match status(value) {
                    Delivery::Failed => return Ok((outgoing, Delivery::Failed)),
                    Delivery::Pending => delivery = Delivery::Pending,
                    Delivery::Clear => (),
                }
            }
            if i >= 0
                && visible
                && (label == text
                    || class.to_ascii_lowercase().contains("avatar")
                    || id.to_ascii_lowercase().contains("avatar"))
            {
                outgoing |= right_side(list, item.CurrentBoundingRectangle().map_err(unavailable)?);
            }
        }
        if !outgoing && visible && delivery == Delivery::Clear {
            return Ok(super::bubble::direction(
                self.hwnd,
                list,
                row.CurrentBoundingRectangle().map_err(unavailable)?,
            ));
        }
        Ok((outgoing, delivery))
    }

    pub(super) unsafe fn rows(
        &self,
        chat: &Chat,
        text: &str,
        sent_minute: Option<&str>,
    ) -> ResultOf<Vec<Row>> {
        let bounds = chat.list.CurrentBoundingRectangle().map_err(unavailable)?;
        if bounds.right <= bounds.left || bounds.bottom <= bounds.top {
            return Err(changed());
        }
        let mut rows = Vec::new();
        let now = local_minute();
        // Include non-text anchors (an image or time divider may separate two
        // identical messages). Never treat a timestamp typed as text as a divider.
        let children = chat
            .list
            .FindAll(
                TreeScope_Children,
                &self.client.CreateTrueCondition().map_err(unavailable)?,
            )
            .map_err(unavailable)?;
        for index in 0..children.Length().map_err(unavailable)? {
            self.budget.check("wechat_text_row")?;
            let item = children.GetElement(index).map_err(unavailable)?;
            self.owned(&item)?;
            let class = item.CurrentClassName().map_err(unavailable)?.to_string();
            let text_row = class == "mmui::ChatTextItemView";
            #[cfg(test)]
            let text_row = text_row || self.fixture() && class == "Static";
            let divider = class == "mmui::ChatItemView";
            if !text_row
                && !divider
                && !(class.starts_with("mmui::Chat") && class.ends_with("ItemView"))
            {
                continue;
            }
            let value = if text_row || divider {
                item.CurrentName().map_err(unavailable)?.to_string()
            } else {
                class
            };
            let (outgoing, delivery) = if sent_minute.is_some() && text_row && value == text {
                self.inspect_bubble(&item, bounds, text)?
            } else {
                (false, Delivery::Clear)
            };
            let mut row = Row::new(runtime_id(&item, &self.budget)?, &value, outgoing, delivery);
            row.text_row = text_row;
            row.time_marker = divider
                && sent_minute.is_some_and(|minute| value == minute || value == now)
                && !item.CurrentIsOffscreen().map_err(unavailable)?.as_bool();
            rows.push(row);
        }
        Ok(rows)
    }
}

#[cfg(test)]
mod checks {
    use super::*;
    #[test]
    fn contact_names_are_exact_and_do_not_match_previews_or_longer_names() {
        assert!(session_label(
            "测试（本地）\r\n预览",
            "session_item_测试（本地）",
            "测试（本地）"
        ));
        assert!(!session_label("测试（本地）二号", "", "测试（本地）"));
        assert!(!session_label("其他人\n测试（本地）", "", "测试（本地）"));
        assert!(!session_label(
            "测试（本地）\n预览",
            "session_item_另一个人",
            "测试（本地）"
        ));
    }
    #[test]
    fn geometry_needs_a_distinct_right_side_and_complete_visible_bounds() {
        let list = RECT {
            left: -500,
            top: 80,
            right: 500,
            bottom: 720,
        };
        assert!(right_side(
            list,
            RECT {
                left: 100,
                top: 130,
                right: 430,
                bottom: 175
            }
        ));
        assert!(!right_side(list, list));
        assert!(!right_side(
            list,
            RECT {
                left: -440,
                top: 120,
                right: -100,
                bottom: 166
            }
        ));
        assert!(!right_side(
            list,
            RECT {
                left: 100,
                top: 630,
                right: 440,
                bottom: 750
            }
        ));
        assert_eq!(status("点击重新发送"), Delivery::Failed);
        assert_eq!(status("mmui::RetryButton"), Delivery::Failed);
        assert_eq!(status("sending"), Delivery::Pending);
    }
}

impl<'a> Surface<'a> {
    pub(super) unsafe fn new(target: &'a WindowIdentity, name: &'a str) -> ResultOf<Self> {
        let hwnd = identity::verify(target)?;
        let budget = Budget::new();
        let client = client(&budget)?;
        let root = client.ElementFromHandle(hwnd).map_err(unavailable)?;
        let class = root.CurrentClassName().map_err(unavailable)?.to_string();
        if root.CurrentProcessId().map_err(unavailable)? != target.pid as i32
            || class != "mmui::MainWindow"
        {
            return Err(error("wechat_main_required", "请连接微信主窗口"));
        }
        Ok(Self {
            client,
            root,
            hwnd,
            target,
            name,
            current_only: false,
            budget,
        })
    }

    pub(super) unsafe fn owned(&self, element: &Element) -> ResultOf<()> {
        self.budget.check("wechat_control_identity")?;
        if element.CurrentProcessId().map_err(unavailable)? != self.target.pid as i32
            || element.CurrentIsPassword().map_err(unavailable)?.as_bool()
        {
            return Err(changed());
        }
        Ok(())
    }

    unsafe fn condition(&self, class: &str) -> ResultOf<IUIAutomationCondition> {
        self.client
            .CreatePropertyCondition(UIA_ClassNamePropertyId, &VARIANT::from(BSTR::from(class)))
            .map_err(unavailable)
    }

    unsafe fn name_hint(
        &self,
        property: UIA_PROPERTY_ID,
        needle: &str,
    ) -> ResultOf<IUIAutomationCondition> {
        self.client
            .CreatePropertyConditionEx(
                property,
                &VARIANT::from(BSTR::from(needle)),
                PropertyConditionFlags_MatchSubstring,
            )
            .map_err(unavailable)
    }

    pub(super) unsafe fn all(&self, root: &Element, class: &str) -> ResultOf<Vec<Element>> {
        #[cfg(test)]
        let class =
            if self.fixture() && matches!(class, "mmui::ChatTextItemView" | "mmui::XTextView") {
                "Static"
            } else {
                class
            };
        self.budget.check("wechat_find_class")?;
        let condition = self.condition(class)?;
        let condition = if class == "mmui::ChatSessionCell" {
            // Ask the provider to narrow the search before reading any captions
            // from other conversations. The full label is still checked below.
            let name = self.name_hint(UIA_NamePropertyId, self.name)?;
            self.client
                .CreateAndCondition(&condition, &name)
                .map_err(unavailable)?
        } else {
            condition
        };
        let selected = root
            .FindAll(TreeScope_Descendants, &condition)
            .map_err(unavailable)?;
        let mut items = Vec::new();
        for i in 0..selected.Length().map_err(unavailable)? {
            let item = selected.GetElement(i).map_err(unavailable)?;
            self.owned(&item)?;
            items.push(item);
        }
        Ok(items)
    }

    unsafe fn one(&self, root: &Element, class: &str) -> ResultOf<Element> {
        let mut candidates = self.all(root, class)?;
        if candidates.len() != 1 {
            return Err(error(
                "wechat_control_ambiguous",
                format!("无法唯一确定微信控件 {class}"),
            ));
        }
        candidates.pop().ok_or_else(changed)
    }

    pub(super) unsafe fn recipient(
        &self,
    ) -> ResultOf<(Element, IUIAutomationSelectionItemPattern)> {
        #[cfg(test)]
        let candidates = if self.fixture() {
            let list = self.one(&self.root, "ListBox")?;
            let rows = list
                .FindAll(
                    TreeScope_Children,
                    &self.client.CreateTrueCondition().map_err(unavailable)?,
                )
                .map_err(unavailable)?;
            let mut result = Vec::new();
            for i in 0..rows.Length().map_err(unavailable)? {
                let row = rows.GetElement(i).map_err(unavailable)?;
                self.owned(&row)?;
                result.push(row);
            }
            result
        } else {
            self.all(&self.root, "mmui::ChatSessionCell")?
        };
        #[cfg(not(test))]
        let candidates = self.all(&self.root, "mmui::ChatSessionCell")?;
        let mut matched = None;
        for item in candidates {
            if !session_label(
                &item.CurrentName().map_err(unavailable)?.to_string(),
                &item.CurrentAutomationId().map_err(unavailable)?.to_string(),
                self.name,
            ) {
                continue;
            }
            if matched.is_some() {
                return Err(error(
                    "wechat_ambiguous_recipient",
                    "存在同名会话，请先为目标设置唯一备注",
                ));
            }
            matched = Some(item);
        }
        let row = matched.ok_or_else(|| {
            error(
                "wechat_recipient_not_found",
                "未在已有会话中找到完整名称，请先打开目标单聊",
            )
        })?;
        let selection = row
            .GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)
            .map_err(unavailable)?;
        Ok((row, selection))
    }

    #[cfg(test)]
    pub(super) fn fixture(&self) -> bool {
        self.target.executable
            == std::env::current_exe()
                .unwrap()
                .canonicalize()
                .unwrap()
                .to_string_lossy()
    }

    pub(super) unsafe fn chat(&self) -> ResultOf<Chat> {
        let (row, selection) = self.recipient()?;
        if !selection
            .CurrentIsSelected()
            .map_err(unavailable)?
            .as_bool()
        {
            return Err(changed());
        }
        let pane = self.one(&self.root, "mmui::ChatDetailView")?;
        // Some WeChat releases expose the participant count as a separate
        // ordinary Text node rather than an XTextView.
        let count = self.name_hint(UIA_AutomationIdPropertyId, "current_chat_count_label")?;
        let groups = pane
            .FindAll(TreeScope_Descendants, &count)
            .map_err(unavailable)?;
        for index in 0..groups.Length().map_err(unavailable)? {
            let label = groups.GetElement(index).map_err(unavailable)?;
            self.owned(&label)?;
            if !self.current_only
                && !label.CurrentIsOffscreen().map_err(unavailable)?.as_bool()
                && !label.CurrentName().map_err(unavailable)?.is_empty()
            {
                return Err(error(
                    "wechat_group_unsupported",
                    "群聊请先打开目标群，再指定发送到当前会话",
                ));
            }
        }
        let view = self.one(&pane, "mmui::MessageView")?;
        let list = self.one(&view, "mmui::RecyclerListView")?;
        let list_rect = list.CurrentBoundingRectangle().map_err(unavailable)?;
        let mut title_count = 0;
        for title in self.all(&pane, "mmui::XTextView")? {
            let rect = title.CurrentBoundingRectangle().map_err(unavailable)?;
            if rect.bottom <= list_rect.top
                && rect.bottom > rect.top
                && !title.CurrentIsOffscreen().map_err(unavailable)?.as_bool()
                && title.CurrentName().map_err(unavailable)?.to_string() == self.name
            {
                title_count += 1;
            }
        }
        if title_count != 1 {
            return Err(changed());
        }
        let class = "mmui::ChatInputField";
        #[cfg(test)]
        let class = if self.fixture() { "Edit" } else { class };
        let editor = self.one(&pane, class)?;
        if !editor
            .CurrentName()
            .map_err(unavailable)?
            .to_string()
            .starts_with(self.name)
            || editor.CurrentIsOffscreen().map_err(unavailable)?.as_bool()
            || !editor.CurrentIsEnabled().map_err(unavailable)?.as_bool()
        {
            return Err(changed());
        }
        let key = [&row, &pane, &editor, &list]
            .map(|element| runtime_id(element, &self.budget))
            .into_iter()
            .collect::<ResultOf<Vec<_>>>()?;
        let editor_element = editor.clone();
        let editor = editor
            .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            .map_err(unavailable)?;
        Ok(Chat {
            pane,
            editor_element,
            editor,
            list,
            identity: key,
        })
    }

    pub(super) unsafe fn send_button(&self, chat: &Chat) -> ResultOf<Element> {
        let bar = self.one(&chat.pane, "mmui::ChatInputToolbarRightView")?;
        let class = "mmui::XOutlineButton";
        #[cfg(test)]
        let class = if self.fixture() { "Button" } else { class };
        let mut found = None;
        for element in self.all(&bar, class)? {
            if element.CurrentControlType().map_err(unavailable)? == UIA_ButtonControlTypeId
                && matches!(
                    element
                        .CurrentName()
                        .map_err(unavailable)?
                        .to_string()
                        .as_str(),
                    "发送" | "发送(S)"
                )
            {
                if found.is_some() {
                    return Err(changed());
                }
                found = Some(element);
            }
        }
        let button =
            found.ok_or_else(|| error("wechat_send_unavailable", "找不到当前单聊的发送按钮"))?;
        if !button.CurrentIsEnabled().map_err(unavailable)?.as_bool()
            || button.CurrentIsOffscreen().map_err(unavailable)?.as_bool()
        {
            return Err(error("wechat_send_unavailable", "发送按钮不可用"));
        }
        button
            .GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId)
            .map_err(unavailable)?;
        Ok(button)
    }
}
