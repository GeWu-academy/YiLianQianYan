use super::*;

pub(super) fn touches(tool: &str, args: &Value, path: &Path, root: &Path) -> bool {
    if tool == "bash" {
        let cmd = args["command"].as_str().unwrap_or("").to_ascii_lowercase();
        return cmd.contains(&path.to_string_lossy().to_ascii_lowercase().to_string());
    }
    args["path"].as_str().is_some_and(|p| {
        root.join(p)
            .canonicalize()
            .is_ok_and(|a| root.join(path).canonicalize().is_ok_and(|b| a == b))
    })
}

pub(super) fn office(path: &Path, bytes: &[u8], rows: usize) -> Result<(), String> {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("文档文件名无效")?;
    let text = resource::extract_document_text(name, "", bytes)?;
    let delim = match path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase()
        .as_str()
    {
        "csv" => ',',
        "tsv" => '\t',
        _ => return Ok(()),
    };
    let mut lines = text
        .trim_start_matches('\u{feff}')
        .lines()
        .filter(|l| !l.trim().is_empty());
    let header = lines.next().ok_or("表格缺少表头")?;
    let width = columns(header, delim)?;
    let mut count = 0;
    for line in lines {
        if columns(line, delim)? != width {
            return Err("表格数据与表头列数不一致".into());
        }
        count += 1;
    }
    if count < rows {
        return Err(format!("表格仅有 {count} 条数据，至少需要 {rows} 条"));
    }
    Ok(())
}

fn columns(line: &str, delim: char) -> Result<usize, String> {
    let mut quoted = false;
    let mut count = 1;
    for c in line.chars() {
        if c == '"' {
            quoted = !quoted
        }
        if c == delim && !quoted {
            count += 1
        }
    }
    if quoted {
        return Err("表格引号未配对".into());
    }
    Ok(count)
}
