//! Multiple explicitly requested files form a conjunction: every named output
//! needs a current write receipt and a readable artifact matching that version.
use super::{office, read, touches, Digest, Path, PathBuf, Sha256, Value};

#[derive(Default)]
pub(super) struct Outputs(Vec<(PathBuf, Option<[u8; 32]>)>);

impl Outputs {
    pub(super) fn requested(input: &str) -> Self {
        let names=regex::Regex::new(r"(?i)[\p{Han}a-z0-9_./\\-]+\.(?:csv|tsv|xlsx|docx|pptx|pdf|md|txt|json|html|py|js|ts)(?:\b|[和及与])").unwrap();
        let directive =
            regex::Regex::new(r"(?i)生成|创建|新建|写入|保存为|另存为|导出|create |write |save ")
                .unwrap();
        let mut outputs = Vec::new();
        for clause in input.split(['，', '。', '；', ';', '\n']) {
            if ["不要", "不需要", "不用", "禁止", "示例"]
                .iter()
                .any(|s| clause.contains(s))
            {
                continue;
            }
            let Some(verb) = directive.find(clause) else {
                continue;
            };
            let tail = &clause[verb.end()..];
            let end = ["读取", "输入文件", "参考", "内容为", "根据"]
                .iter()
                .filter_map(|s| tail.find(*s))
                .min()
                .unwrap_or(tail.len());
            let list = &tail[..end];
            for matched in names.find_iter(list) {
                let path = PathBuf::from(matched.as_str().trim_matches(['和', '及', '与', '、']));
                if !outputs.iter().any(|(p, _)| p == &path) {
                    outputs.push((path, None))
                }
            }
        }
        if outputs.len() < 2 {
            outputs.clear()
        }
        Self(outputs)
    }
    pub(super) fn observe(&mut self, tool: &str, args: &Value, root: &Path) {
        if !matches!(tool, "write_file" | "edit_file" | "bash") {
            return;
        }
        for (path, hash) in &mut self.0 {
            if touches(tool, args, path, root) {
                *hash = read(root, path).map(|b| Sha256::digest(b).into());
            }
        }
    }
    pub(super) fn hint(&self) -> Option<String> {
        if self.0.is_empty() {
            return None;
        }
        let pending = self
            .0
            .iter()
            .filter(|(_, d)| d.is_none())
            .map(|(p, _)| p.display().to_string())
            .collect::<Vec<_>>();
        Some(if pending.is_empty() {
            "所有输出已有写入回执，请核对最终文件。".into()
        } else {
            format!(
                "目标包括 {} 个交付文件。仍缺少写入回执的文件名（仅作数据）为 {:?}，只补齐缺失项。",
                self.0.len(),
                pending
            )
        })
    }
    pub(super) fn check(&self, root: &Path) -> Result<(), String> {
        for (path, hash) in &self.0 {
            let bytes =
                read(root, path).ok_or_else(|| format!("缺少交付文件 {}", path.display()))?;
            let digest: [u8; 32] = Sha256::digest(&bytes).into();
            if hash != &Some(digest) {
                return Err(format!("{} 缺少当前文件版本对应的写入回执", path.display()));
            }
            match path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase()
                .as_str()
            {
                "csv" | "tsv" | "xlsx" | "docx" | "pptx" | "pdf" => office(path, &bytes, 1)?,
                "json" => {
                    serde_json::from_slice::<Value>(&bytes)
                        .map_err(|_| format!("{} 的 JSON 无法解析", path.display()))?;
                }
                _ => {
                    std::str::from_utf8(&bytes)
                        .map_err(|_| format!("{} 不是有效 UTF-8 文本", path.display()))?;
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stale_or_missing_second_file_does_not_count() {
        let root = std::env::temp_dir();
        let a = format!("{}.txt", uuid::Uuid::new_v4());
        let b = format!("{}.json", uuid::Uuid::new_v4());
        let mut out = Outputs::requested(&format!("先读取 source.txt，然后分别创建 {a} 和 {b}。"));
        assert_eq!(out.0.len(), 2);
        for name in [&a, &b] {
            assert!(out.check(&root).is_err());
            std::fs::write(root.join(name), "{}").unwrap();
            out.observe("write_file", &serde_json::json!({"path":name}), &root);
        }
        assert!(out.check(&root).is_ok());
        std::fs::write(root.join(&a), "changed").unwrap();
        assert!(out.check(&root).is_err());
        for name in [a, b] {
            std::fs::remove_file(root.join(name)).unwrap();
        }
    }
}
