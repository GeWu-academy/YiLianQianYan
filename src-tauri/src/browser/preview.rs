//! One-shot, silent thumbnail for a chat URL. No focus, script input,
//! browser toolbar, or user session is made available to this renderer.
use super::*;

impl NativeBrowserHost {
    pub(super) async fn chat_thumbnail(
        &self,
        view: &Webview,
        id: &str,
        url: &str,
        play: bool,
        cancel: &CancellationToken,
    ) -> Result<BrowserReply, BrowserError> {
        let unavailable = || error("native_preview_unavailable", "网页预览暂不可用");
        let mut phase = "setup";
        let render = async {
            platform::cdp_cancellable(
                view,
                "Emulation.setDeviceMetricsOverride",
                json!({
                    "width":1120,"height":700,"deviceScaleFactor":1,"mobile":false
                }),
                Some(cancel.clone()),
            )
            .await
            .map_err(|_| unavailable())?;
            phase = "navigation";
            platform::navigation(view, "navigate", Some(url.to_owned()), None, cancel.clone())
                .await
                .map_err(|_| unavailable())?;
            let current = || {
                self.tabs
                    .lock()
                    .unwrap()
                    .get(id)
                    .map(|s| s.tab.clone())
                    .ok_or_else(unavailable)
            };
            phase = "first paint";
            let started = std::time::Instant::now();
            let tab = loop {
                tokio::time::sleep(Duration::from_millis(160)).await;
                let tab = current()?;
                if tab.error.is_some() {
                    return Err(unavailable());
                }
                if tab.navigation_id == 0 || tab.url == "about:blank" {
                    continue;
                }
                if !tab.loading || started.elapsed() > Duration::from_secs(4) {
                    // Allow the first layout and lazy content to settle. The browser
                    // may still be receiving non-critical media after DOM ready.
                    let doc=platform::cdp_cancellable(view,"Runtime.evaluate",json!({
                        "expression":"document.readyState !== 'loading' && !!document.body && !!(document.body.innerText.trim() || document.images.length || document.querySelector('canvas,svg,video'))",
                        "returnByValue":true
                    }),Some(cancel.clone())).await.map_err(|_|unavailable())?;
                    if doc["result"]["value"] == true {
                        break tab;
                    }
                }
            };
            tokio::time::sleep(Duration::from_millis(550)).await;
            phase = "media";
            let mut media = Value::Null;
            for _ in 0..if play { 12 } else { 1 } {
                media = platform::evaluate(view, media::DISCOVER.to_owned(), cancel.clone())
                    .await
                    .unwrap_or(Value::Null);
                if !play || media["video"] == true {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            phase = "capture";
            let image = platform::cdp_cancellable(
                view,
                "Page.captureScreenshot",
                json!({
                    "format":"png","fromSurface":true,"captureBeyondViewport":true,
                    "clip":{"x":0,"y":0,"width":1120,"height":700,"scale":1}
                }),
                Some(cancel.clone()),
            )
            .await
            .map_err(|_| unavailable())?;
            phase = "verification";
            let final_tab = current()?;
            if final_tab.navigation_id != tab.navigation_id || final_tab.error.is_some() {
                return Err(unavailable());
            }
            let encoded = image["data"]
                .as_str()
                .filter(|s| !s.is_empty() && s.len() < 7_000_000)
                .ok_or_else(unavailable)?;
            Ok(BrowserReply::verified(
                json!({"title":final_tab.title,"mime_type":"image/png","data_base64":encoded,"has_video":media["video"],"videos":media["links"]}),
            ))
        };
        let result = tokio::select! {
            biased;
            _=cancel.cancelled()=>Err(error("cancelled_before_execution","网页预览已取消")),
            result=tokio::time::timeout(Duration::from_secs(12),render)=>result.unwrap_or_else(|_|Err(unavailable()))
        };
        if result.is_err() {
            tracing::warn!(phase, "chat preview did not finish");
        }
        result
    }
}
