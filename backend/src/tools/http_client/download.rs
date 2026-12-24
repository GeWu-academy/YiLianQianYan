use super::{HttpRequestTool, RiskLevel, Tool, ToolResult};
use crate::tools::ToolExecutionContext;
use async_trait::async_trait;
use serde_json::{json, Value};
use std::{
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};

const HOME: &str = "https://www.pixiv.net/";
const MAX_BYTES: usize = 24 * 1024 * 1024;
pub(crate) struct DownloadImage(pub PathBuf);

fn decode(raw: &[u8]) -> Option<(u32, u32)> {
    let mut reader = image::ImageReader::new(std::io::Cursor::new(raw))
        .with_guessed_format()
        .ok()?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    let img = reader.decode().ok()?;
    Some((img.width(), img.height()))
}

pub(crate) fn verified_image(root: &Path, output: &str) -> Option<Value> {
    let root = root.canonicalize().ok()?;
    output.lines().find_map(|line| {
        let data: Value = serde_json::from_str(line).ok()?;
        let path = root.join(data["path"].as_str()?).canonicalize().ok()?;
        if !path.starts_with(&root)
            || !path.is_file()
            || path.metadata().ok()?.len() > MAX_BYTES as u64
        {
            return None;
        }
        let raw = std::fs::read(path).ok()?;
        let (width, height) = decode(&raw)?;
        (data["bytes"] == raw.len() && data["width"] == width && data["height"] == height)
            .then_some(data)
    })
}

async fn fetch(url: &str, pixiv: bool, context: &ToolExecutionContext) -> Result<Vec<u8>, String> {
    let cdn = url::Url::parse(url).is_ok_and(|u| {
        u.scheme() == "https"
            && matches!(u.host_str(), Some("i.pximg.net" | "s.pximg.net"))
            && u.port_or_known_default() == Some(443)
            && u.username().is_empty()
            && u.password().is_none()
    });
    let request = if pixiv || cdn {
        // Use the system network configuration for authorized Pixiv and Pixiv CDN requests.
        let parsed = url::Url::parse(url).map_err(|_| "无效地址")?;
        context
            .authorized_network("https", parsed.host_str().ok_or("缺少域名")?, 443, "GET")
            .ok_or("缺少 Pixiv 站点或图片源授权")?;
        reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "网络客户端初始化失败")?
            .get(parsed)
            .header("Referer", HOME)
    } else {
        let (client, url) = HttpRequestTool::new()
            .authorized_client(url, "GET", 15000, context)
            .await?;
        client.get(url)
    };
    let mut response = request
        .send()
        .await
        .map_err(|e| format!("网络请求失败 {}", e.without_url()))?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "读取响应失败")? {
        if bytes.len() + chunk.len() > MAX_BYTES {
            return Err("图片或网页超过 24 MiB".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn featured(page: &str) -> Vec<&str> {
    regex::Regex::new(r"https://s\.pximg\.net/special/login-illusts/[0-9]+\.jpg")
        .unwrap()
        .find_iter(page)
        .map(|m| m.as_str())
        .take(4)
        .collect()
}

impl DownloadImage {
    async fn download(&self, args: Value, context: &ToolExecutionContext) -> Result<Value, String> {
        let raw = args["url"].as_str().ok_or("缺少 url")?;
        let root = self.0.canonicalize().map_err(|_| "请核对工作区")?;
        let path = self.0.join(args["path"].as_str().ok_or("缺少 path")?);
        if !path
            .parent()
            .and_then(|p| p.canonicalize().ok())
            .is_some_and(|p| p.starts_with(&root))
        {
            return Err("请选择工作区内已有目录".into());
        }
        if path.exists() {
            return Err("文件已存在，请核实已有结果或另选文件名".into());
        }
        let html;
        let sources = if raw == HOME {
            html =
                String::from_utf8(fetch(raw, true, context).await.map_err(|e|format!("{e}。首页不可用，不要重复访问首页。可用 ai_search 查询公开 Pixiv 作品图片直链（i.pximg.net 或 s.pximg.net），将检索得到的完整 HTTPS 地址交给 download_image，禁止猜测链接。"))?).map_err(|_| "网页编码异常")?;
            featured(&html)
        } else {
            vec![raw]
        };
        let mut failure = "未找到公开展示的插画".to_string();
        for source in sources {
            let bytes = match fetch(source, raw == HOME, context).await {
                Ok(v) => v,
                Err(e) => {
                    failure = e;
                    continue;
                }
            };
            let Some((w, h)) = decode(&bytes) else {
                failure = "响应无法解码为 JPEG 或 PNG 图片".into();
                continue;
            };
            let mut file = std::fs::File::create_new(&path).map_err(|e| e.to_string())?;
            file.write_all(&bytes).map_err(|e| e.to_string())?;
            drop(file);
            let mut data = json!({"path":std::path::absolute(&path).map_err(|e|e.to_string())?,"bytes":bytes.len(),"width":w,"height":h,"source":source.split('?').next()});
            if source.starts_with("https://s.pximg.net/special/login-illusts/") {
                let id = source.rsplit('/').next().unwrap().trim_end_matches(".jpg");
                data["artwork"] = json!(format!("https://www.pixiv.net/artworks/{id}"));
            }
            return verified_image(&root, &data.to_string())
                .ok_or_else(|| "落盘后图片校验失败".into());
        }
        Err(failure)
    }
}

#[async_trait]
impl Tool for DownloadImage {
    fn name(&self) -> &str {
        "download_image"
    }
    fn description(&self) -> &str {
        "下载 JPEG 或 PNG 图片到工作区新文件，解码回读。用户要任意一张 Pixiv 作品时，url 填 https://www.pixiv.net/ 自动选择官方首页公开展示的插画，保存为 .jpg 展示版本。其他网址需图片直链。"
    }
    fn parameters(&self) -> Value {
        json!({"type":"object","properties":{"url":{"type":"string"},"path":{"type":"string","description":"工作区相对文件名，如 pixiv.jpg"}},"required":["url","path"]})
    }
    fn risk_level(&self) -> RiskLevel {
        RiskLevel::Medium
    }
    async fn execute(&self, _: Value) -> ToolResult {
        ToolResult::error("需要网关授权")
    }
    async fn execute_with_context(
        &self,
        args: Value,
        context: &ToolExecutionContext,
    ) -> ToolResult {
        match self.download(args, context).await {
            Ok(data) => ToolResult::success_with_structured(data.to_string(), Some(data)),
            Err(e) => ToolResult::error(e),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_official_featured_illustrations() {
        assert_eq!(
            featured(
                "https://s.pximg.net/logo.jpg https://s.pximg.net/special/login-illusts/123.jpg"
            ),
            vec!["https://s.pximg.net/special/login-illusts/123.jpg"]
        );
    }
    #[test]
    fn receipt_requires_decodable_file_and_correct_dimensions() {
        let root = std::env::temp_dir();
        let name = format!("yilian-download-{}.png", std::process::id());
        let path = root.join(&name);
        image::RgbImage::new(2, 3).save(&path).unwrap();
        let mut data =
            json!({"path":name,"bytes":path.metadata().unwrap().len(),"width":2,"height":3});
        assert!(verified_image(&root, &data.to_string()).is_some());
        data["width"] = json!(4);
        assert!(verified_image(&root, &data.to_string()).is_none());
        assert!(decode(b"<html>").is_none());
        std::fs::remove_file(path).unwrap();
    }
}
