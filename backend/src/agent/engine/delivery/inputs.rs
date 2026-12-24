use super::*;
pub(super) fn named_file(input: &str, extensions: &str) -> Option<PathBuf> {
    let re=regex::Regex::new(&format!(r#"(?i)(?:[`"'“]([^`"'”\r\n]+\.(?:{extensions}))[`"'”]|([a-z0-9_./\\-]+\.(?:{extensions}))(?:[^a-z0-9_]|$))"#)).unwrap();
    // Prefer a target after an explicit write instruction over earlier sources.
    let cap = re.captures_iter(input).max_by_key(|cap| {
        let prefix = input[..cap.get(0).unwrap().start()].trim_end();
        let clause = prefix
            .rsplit(['，', ',', '。', '；', ';', '\n'])
            .next()
            .unwrap_or_default();
        if [
            "生成", "写入", "保存", "另存", "导出", "创建", "新建", "修复", "修改", "输出", "save",
            "create", "write", "fix",
        ]
        .iter()
        .any(|verb| clause.contains(verb))
        {
            2
        } else if ["读取", "读入", "输入", "read"]
            .iter()
            .any(|verb| clause.contains(verb))
        {
            0
        } else {
            1
        }
    })?;
    Some(PathBuf::from(cap.get(1).or_else(|| cap.get(2))?.as_str()))
}

pub(super) fn read(root: &Path, path: &Path) -> Option<Vec<u8>> {
    let root = root.canonicalize().ok()?;
    let p = root.join(path).canonicalize().ok()?;
    if !p.starts_with(root)
        || !p.is_file()
        || p.metadata().ok()?.len() > resource::MAX_INPUT_BYTES as u64
    {
        return None;
    }
    std::fs::read(p).ok().filter(|v| !v.is_empty())
}
