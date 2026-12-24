//! A skill directory is read completely before permission to write or run it is requested.
use crate::modules::capability::{import_archive::archive_files, imports::normalize_skill_path};
use reqwest::{Client, Response};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use url::Url;

const MAX_FILES: usize = 256;
const MAX_TOTAL: usize = 32 * 1024 * 1024;
const MAX_FILE: usize = 16 * 1024 * 1024;
type Files = BTreeMap<String, Vec<u8>>;

pub(crate) struct Bundle {
    pub files: Files,
    pub source: String,
    pub digest: String,
    pub bytes: usize,
}
fn included(path: &str) -> bool {
    !path.split('/').any(|s| {
        matches!(
            s,
            ".git"
                | ".svn"
                | ".venv"
                | "venv"
                | "node_modules"
                | "__pycache__"
                | ".DS_Store"
                | "__MACOSX"
                | ".env"
                | ".npmrc"
                | ".pypirc"
        )
    })
}

impl Bundle {
    pub fn new(files: Files, source: String) -> Result<Self, String> {
        let mut bytes = 0;
        let mut digest = Sha256::new();
        let mut seen = HashSet::new();
        if files.len() > MAX_FILES {
            return Err("技能包文件数量超过 256 个。".into());
        }
        for (name, content) in &files {
            normalize_skill_path(name)?;
            if !seen.insert(name.to_lowercase())
                || name.to_lowercase().starts_with(".yilian")
                || name.to_ascii_lowercase().ends_with("/skill.md")
            {
                return Err(format!(
                    "技能包内存在重名、嵌套技能或保留文件 {name}，请指定单个技能目录。"
                ));
            }
            bytes += content.len();
            if content.len() > MAX_FILE || bytes > MAX_TOTAL {
                return Err("技能资源超过单文件 16 MiB 或整包 32 MiB 限制。".into());
            }
            digest.update((name.len() as u64).to_le_bytes());
            digest.update(name.as_bytes());
            digest.update((content.len() as u64).to_le_bytes());
            digest.update(content);
        }
        let result = Self {
            files,
            source,
            digest: format!("{:x}", digest.finalize()),
            bytes,
        };
        result.markdown()?;
        Ok(result)
    }
    pub fn markdown(&self) -> Result<&str, String> {
        let entry = self.files.get("SKILL.md").ok_or("技能目录缺少 SKILL.md")?;
        let text = std::str::from_utf8(entry).map_err(|_| "SKILL.md 需要 UTF-8 编码")?;
        if entry.len() > 512 * 1024 || text.trim().is_empty() || text.contains('\0') {
            return Err("技能说明为空、格式无效或超过 512 KiB。".into());
        }
        Ok(text)
    }
    pub fn inventory(&self) -> Value {
        json!({"files":self.files.keys().collect::<Vec<_>>(),"bytes":self.bytes})
    }
    pub fn from_zip(bytes: &[u8], source: String, subdir: &str) -> Result<Self, String> {
        let files = archive_files(
            bytes,
            MAX_FILES + 64,
            MAX_TOTAL,
            MAX_FILE as u64,
            normalize_skill_path,
        )?;
        let mut roots = files
            .keys()
            .filter_map(|p| {
                if p == "SKILL.md" {
                    Some("")
                } else {
                    p.strip_suffix("/SKILL.md")
                }
            })
            .collect::<Vec<_>>();
        if !subdir.is_empty() {
            let name = normalize_skill_path(subdir.trim_matches('/'))?;
            roots.retain(|dir| *dir == name || dir.ends_with(&format!("/{name}")));
        }
        let [root] = roots.as_slice() else {
            return Err(if roots.is_empty() {
                "压缩包内找不到指定技能的 SKILL.md。".into()
            } else {
                format!(
                    "压缩包内有多个技能，请用 skill_path 指定一个目录：{}",
                    roots.join("、")
                )
            });
        };
        let prefix = if root.is_empty() {
            String::new()
        } else {
            format!("{root}/")
        };
        let entries = files
            .into_iter()
            .filter_map(|(name, data)| {
                let relative = name.strip_prefix(&prefix)?;
                included(relative).then(|| (relative.to_string(), data))
            })
            .collect();
        Self::new(entries, source)
    }
}

async fn body(mut response: Response, limit: usize) -> Result<Vec<u8>, String> {
    if !response.status().is_success() {
        return Err(format!(
            "获取技能文件失败，HTTP {}。请检查路径、访问权限及请求限额。",
            response.status()
        ));
    }
    let mut result = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| e.without_url().to_string())?
    {
        if result.len() + chunk.len() > limit {
            return Err("远程文件超出技能包大小限制。".into());
        }
        result.extend_from_slice(&chunk);
    }
    Ok(result)
}

async fn get(client: &Client, url: &Url, accept: &str, limit: usize) -> Result<Vec<u8>, String> {
    let response = client
        .get(url.clone())
        .header("User-Agent", "YiLianQianYan")
        .header("Accept", accept)
        .send()
        .await
        .map_err(|e| e.without_url().to_string())?;
    body(response, limit).await
}

pub(crate) async fn download(client: &Client, url: &Url, args: &Value) -> Result<Bundle, String> {
    let github = url.host_str() == Some("api.github.com")
        && url.path().starts_with("/repos/")
        && url.path().contains("/contents/");
    let mut source = super::safe_url_display(url);
    let branch = url
        .query_pairs()
        .find(|(key, _)| key == "ref")
        .map(|(_, value)| value.into_owned())
        .unwrap_or_else(|| "HEAD".into());
    if github && branch != "HEAD" {
        let mut display = Url::parse(&source).map_err(|_| "仓库地址无效")?;
        display.query_pairs_mut().append_pair("ref", &branch);
        source = display.to_string();
    }
    if url.path().to_ascii_lowercase().ends_with(".zip") {
        let bytes = get(
            client,
            url,
            if github {
                "application/vnd.github.raw+json"
            } else {
                "application/zip"
            },
            MAX_TOTAL,
        )
        .await?;
        return Bundle::from_zip(
            &bytes,
            source,
            args["skill_path"].as_str().unwrap_or_default(),
        );
    }
    if !github || !url.path().ends_with("/SKILL.md") {
        return Err("需要技能 ZIP 地址或 GitHub 的 SKILL.md 路径。".into());
    }
    let (repo, relative) = url
        .path()
        .split_once("/contents/")
        .ok_or("缺少仓库内路径")?;
    let directory = relative.strip_suffix("SKILL.md").ok_or("技能入口无效")?;
    let directory = url::form_urlencoded::parse(
        format!("dir={}", directory.replace('+', "%2B").replace('&', "%26")).as_bytes(),
    )
    .next()
    .ok_or("技能目录无效")?
    .1
    .into_owned();
    let mut tree_url = url.clone();
    tree_url.set_path(&format!("{repo}/git/trees"));
    tree_url
        .path_segments_mut()
        .map_err(|_| "仓库版本无效")?
        .push(&branch);
    tree_url.set_query(Some("recursive=1"));
    let tree: Value = serde_json::from_slice(
        &get(client, &tree_url, "application/vnd.github+json", MAX_TOTAL).await?,
    )
    .map_err(|_| "仓库目录响应无效")?;
    if tree["truncated"] == true {
        return Err("仓库目录被截断，请改用单个技能的 ZIP。".into());
    }
    let mut blobs = Vec::new();
    let mut total = 0usize;
    for item in tree["tree"].as_array().ok_or("未收到仓库目录")? {
        let path = item["path"].as_str().ok_or("文件路径无效")?;
        let Some(relative) = path.strip_prefix(&directory) else {
            continue;
        };
        if relative.is_empty() || item["type"] == "tree" {
            continue;
        }
        if !included(relative) {
            continue;
        }
        normalize_skill_path(relative)?;
        if !matches!(item["mode"].as_str(), Some("100644" | "100755")) || item["type"] != "blob" {
            return Err(format!(
                "技能目录含链接或子模块 {relative}，请提供完整文件。"
            ));
        }
        let size = item["size"].as_u64().ok_or("缺少文件大小")? as usize;
        if blobs.len() >= MAX_FILES || size > MAX_FILE || total + size > MAX_TOTAL {
            return Err("仓库技能超过文件数或大小限制。".into());
        }
        total += size;
        let hash = item["sha"].as_str().ok_or("缺少文件摘要")?;
        if hash.len() != 40 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("仓库文件摘要无效".into());
        }
        blobs.push((relative.to_owned(), size, hash));
    }
    if !blobs.iter().any(|(name, _, _)| name == "SKILL.md") {
        return Err("该路径下没有 SKILL.md，请查看 README.md 确定技能目录。".into());
    }
    let mut files = Files::new();
    for (name, size, hash) in blobs {
        let mut blob = url.clone();
        blob.set_path(&format!("{repo}/git/blobs/{hash}"));
        blob.set_query(None);
        let content = get(client, &blob, "application/vnd.github.raw+json", size).await?;
        let mut check = sha1::Sha1::new();
        check.update(format!("blob {}\0", content.len()));
        check.update(&content);
        if content.len() != size || format!("{:x}", check.finalize()) != hash {
            return Err(format!("{name} 的内容与仓库目录不匹配。"));
        }
        files.insert(name, content);
    }
    Bundle::new(files, source)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    fn zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut file = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (path, bytes) in entries {
            file.start_file(*path, zip::write::SimpleFileOptions::default())
                .unwrap();
            file.write_all(bytes).unwrap();
        }
        file.finish().unwrap().into_inner()
    }

    #[test]
    fn selected_subdirectory_preserves_binary_and_digest_includes_resources() {
        let make = |bytes: &[u8]| {
            zip(&[
                ("all/one/SKILL.md", b"# one"),
                ("all/two/SKILL.md", b"# two"),
                ("all/two/assets/pixel.bin", bytes),
            ])
        };
        let source = make(&[0, 255, 23]);
        assert!(Bundle::from_zip(&source, "zip".into(), "").is_err());
        let chosen = Bundle::from_zip(&source, "zip".into(), "two").unwrap();
        assert_eq!(chosen.files.len(), 2);
        assert_eq!(chosen.files["assets/pixel.bin"], [0, 255, 23]);
        let changed = Bundle::from_zip(&make(&[0, 254, 23]), "zip".into(), "two").unwrap();
        assert_ne!(changed.digest, chosen.digest);
    }

    #[test]
    fn archive_does_not_accept_paths_outside_skill_or_reserved_results() {
        for file in [
            "../outside.py",
            "C:/outside",
            "assets/../../x",
            "CON",
            "assets\\x",
            ".yilian-verification.json",
            ".yilian-preparing",
        ] {
            let data = zip(&[("SKILL.md", b"# test"), (file, b"text")]);
            assert!(Bundle::from_zip(&data, "zip".into(), "").is_err(), "{file}");
        }
    }
}
