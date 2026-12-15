//! Only explicit message counters. Never return window titles.
pub(super) fn count(title: &str) -> Option<u32> {
    let title = title.trim().replace('（', "(").replace('）', ")");
    if matches!(title.as_str(), "微信" | "WeChat" | "Weixin" | "QQ") {
        return Some(0);
    }
    for app in ["微信", "WeChat", "Weixin", "QQ"] {
        if let Some(value) = title.strip_prefix(app).or_else(|| title.strip_suffix(app)) {
            let value = value.trim();
            if let Some(n) = value.strip_prefix('(').and_then(|v| v.strip_suffix(')')) {
                return n.trim_end_matches('+').parse().ok();
            }
        }
    }
    let (label, _) = title.split_once(']')?;
    let label = label.strip_prefix('[')?;
    label
        .strip_suffix("条未读")
        .or_else(|| label.strip_suffix("条新消息"))?
        .parse()
        .ok()
}
#[test]
fn explicit_counter_only() {
    assert_eq!(count("微信"), Some(0));
    assert_eq!(count("微信（3）"), Some(3));
    assert_eq!(count("(4) WeChat"), Some(4));
    assert_eq!(count("[12条新消息] 项目"), Some(12));
    assert_eq!(count("群聊(32)"), None);
}
