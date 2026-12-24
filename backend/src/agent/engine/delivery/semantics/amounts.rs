// Fixed-point values avoid accepting a rounded or floating-point near miss.
pub(super) const SCALE: i128 = 1_000_000_000;
pub(super) fn number(raw: &str) -> Result<i128, String> {
    let s = raw.trim().strip_prefix(['-', '+']).unwrap_or(raw.trim());
    let (a, b) = s.split_once('.').unwrap_or((s, ""));
    if a.is_empty() || b.len() > 9 || !a.bytes().chain(b.bytes()).all(|b| b.is_ascii_digit()) {
        return Err("无法精确核对数值，需十进制数字且至多 9 位小数".into());
    }
    let n = format!("{a}{b:0<9}")
        .parse::<i128>()
        .map_err(|_| "数值超出范围")?;
    Ok(if raw.trim().starts_with('-') { -n } else { n })
}
pub(super) fn decimal(n: i128) -> String {
    let d = n.unsigned_abs();
    format!(
        "{}{}.{:09}",
        if n < 0 { "-" } else { "" },
        d / SCALE as u128,
        d % SCALE as u128
    )
    .trim_end_matches('0')
    .trim_end_matches('.')
    .to_owned()
}
