//! One live, isolated web page in the latest active chat reply. Browser chrome
//! and the actual page are separate WebViews. Only the trusted chrome positions it.
use super::*;
use std::time::Instant;

pub(super) const DISCOVER: &str = r#"(()=>{
  const links=[], seen=new Set();
  for(const a of document.querySelectorAll('a[href]')){
    if(links.length>=8) break;
    let u;try{u=new URL(a.href)}catch{continue}
    if(!/^https?:$/.test(u.protocol)||u.username||u.password)continue;
    if(!/\/(?:video|videos|watch|shorts|play|bangumi\/play)(?:\/|$)|\.(?:mp4|webm|ogv)$/i.test(u.pathname) && u.hostname!=="youtu.be")continue;
    const box=a.getBoundingClientRect();
    if(box.width<4||box.height<4||box.bottom<=0||getComputedStyle(a).visibility==="hidden")continue;
    const id=u.origin+u.pathname+":"+u.searchParams.get("v")+":"+u.searchParams.get("p");
    if(seen.has(id))continue;
    const title=(a.title||a.getAttribute("aria-label")||a.querySelector("img[alt]")?.alt||a.innerText||"").trim().slice(0,96);
    if(!title)continue;
    seen.add(id);
    links.push({url:u.href.slice(0,1024),title});
  }
  return {links,video:[...document.querySelectorAll("video")].some(v=>v.getBoundingClientRect().width>=100&&v.getBoundingClientRect().height>=56&&!v.error)}
})()"#;

pub(super) struct InlinePage {
    tab_id: String,
    epoch: u64,
    conversation: String,
    call: String,
    url: String,
    window: Option<String>,
    lease: String,
    last_seen: Instant,
    displayed: bool,
    start_video: bool,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Action {
    Probe,
    Place,
    Hide,
    Pause,
    Play,
    Status,
    Back,
    Forward,
    Reload,
    Expand,
    Close,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Frame {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[cfg(windows)]
pub(super) async fn mute(view: &Webview, muted: bool) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
    use windows::core::Interface;
    let (tx, rx) = tokio::sync::oneshot::channel();
    view.with_webview(move |native| {
        let changed = unsafe {
            native
                .controller()
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_8>())
                .and_then(|core| core.SetIsMuted(muted))
        };
        let _ = tx.send(changed.map_err(|e| e.to_string()));
    })
    .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())?
}
#[cfg(not(windows))]
pub(super) async fn mute(_: &Webview, _: bool) -> Result<(), String> {
    Err("仅 Windows 支持对话内播放".into())
}

async fn media_state(
    view: &Webview,
    action: &str,
    cancel: &CancellationToken,
) -> Result<Value, String> {
    let operation = match action {
        "play" => "v.scrollIntoView({block:'center',inline:'nearest'});v.play().catch(()=>{});",
        "pause" => "v.pause();",
        "hide" => "document.querySelectorAll('video,audio').forEach(m=>m.pause());",
        _ => "",
    };
    let script = format!(
        r#"(()=>{{
        const area=v=>v.clientWidth*v.clientHeight;
        const v=[...document.querySelectorAll('video')].filter(v=>!v.error&&v.clientWidth>=100&&v.clientHeight>=56&&getComputedStyle(v).visibility!=='hidden').sort((a,b)=>area(b)-area(a))[0];
        if(!v&&'{action}'!=='hide')return {{playback:'unavailable'}};
        {operation}
        if(!v)return {{playback:'unavailable'}};
        return {{playback:v.ended?"ended":v.paused?"paused":v.readyState<3?"waiting":"active",
            position:v.currentTime,duration:Number.isFinite(v.duration)?v.duration:null,muted:v.muted}};
    }})()"#
    );
    platform::evaluate_in_world(view, script, cancel.clone(), action == "play").await
}

async fn verified_play(view: &Webview, cancel: &CancellationToken) -> Result<Value, String> {
    let before = media_state(view, "play", cancel).await?;
    let initial = before["position"].as_f64().unwrap_or_default();
    let mut state = before;
    for _ in 0..10 {
        tokio::select! {
            _=cancel.cancelled()=>return Err("播放已取消".into()),
            _=tokio::time::sleep(Duration::from_millis(130))=>{}
        }
        state = media_state(view, "status", cancel).await?;
        if state["playback"] == "active"
            && state["position"]
                .as_f64()
                .is_some_and(|t| t > initial + 0.02)
        {
            state["playback"] = json!("playing");
            state["advanced"] = json!(true);
            break;
        }
        if state["playback"] == "unavailable" || state["playback"] == "ended" {
            break;
        }
    }
    Ok(state)
}

impl NativeBrowserHost {
    pub(super) async fn retain_inline_page(
        &self,
        request: &BrowserRequest,
        view: &Webview,
        id: &str,
        cancel: &CancellationToken,
    ) -> Result<(), String> {
        let conversation = request
            .owner
            .as_ref()
            .and_then(|o| o.conversation_id())
            .ok_or("缺少对话")?;
        let call = request.payload["_source_tool_call_id"]
            .as_str()
            .ok_or("缺少请求标识")?;
        let state = self
            .tabs
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or("网页已关闭")?;
        let runtime = self.runtime.upgrade().ok_or("浏览器已关闭")?;
        let epoch = runtime.authorization_epoch();
        platform::cdp_cancellable(
            view,
            "Emulation.clearDeviceMetricsOverride",
            json!({}),
            Some(cancel.clone()),
        )
        .await?;
        let mut player = self.inline_page.lock().await;
        if cancel.is_cancelled() || runtime.is_quiesced() || runtime.authorization_epoch() != epoch
        {
            return Err("播放已取消".into());
        }
        if let Some(old) = player.take() {
            self.retire_and_dispose(&old.tab_id)
                .await
                .map_err(|e| e.to_string())?;
        }
        *player = Some(InlinePage {
            tab_id: id.to_owned(),
            epoch,
            conversation: conversation.to_owned(),
            call: call.to_owned(),
            url: state.entry_url,
            window: None,
            lease: String::new(),
            last_seen: Instant::now(),
            displayed: false,
            start_video: request.chat_media() == Some("play"),
        });
        let host = self.clone();
        let tab = id.to_owned();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(2)).await;
                let mut owned = host.inline_page.lock().await;
                let Some(p) = owned.as_ref().filter(|p| p.tab_id == tab) else {
                    break;
                };
                let lifespan = if p.displayed { 6 } else { 35 };
                if p.last_seen.elapsed() > Duration::from_secs(lifespan)
                    || host.inline_view(p).is_err()
                {
                    owned.take();
                    let _ = host.retire_and_dispose(&tab).await;
                    break;
                }
            }
        });
        Ok(())
    }

    fn inline_view(&self, p: &InlinePage) -> Result<Webview, String> {
        let runtime = self.runtime.upgrade().ok_or("浏览器已关闭")?;
        let state = self
            .tabs
            .lock()
            .unwrap()
            .get(&p.tab_id)
            .cloned()
            .ok_or("网页已关闭")?;
        if runtime.is_quiesced()
            || runtime.authorization_epoch() != p.epoch
            || state.inline_conversation.as_deref() != Some(p.conversation.as_str())
        {
            return Err("播放页面已失效".into());
        }
        self.view(&state).map_err(|e| e.to_string())
    }

    pub(super) async fn control_chat_video(
        &self,
        request: &BrowserRequest,
        action: &str,
        cancel: CancellationToken,
    ) -> Result<BrowserReply, BrowserError> {
        let owned = self.inline_page.lock().await;
        let found = owned.as_ref().filter(|p| {
            p.displayed
                && request.owner.as_ref().and_then(|o| o.conversation_id())
                    == Some(p.conversation.as_str())
                && request.payload["url"] == p.url
                && self.tabs.lock().unwrap().get(&p.tab_id).is_some_and(|t| {
                    t.visible && t.tab.url.split('#').next() == p.url.split('#').next()
                })
        });
        let unavailable = || BrowserReply::verified(json!({"playback":"unavailable"}));
        let Some(player) = found else {
            return Ok(unavailable());
        };
        let Ok(view) = self.inline_view(player) else {
            return Ok(unavailable());
        };
        let result = if action == "pause" {
            media_state(&view, "pause", &cancel).await
        } else {
            verified_play(&view, &cancel).await
        };
        Ok(result
            .map(BrowserReply::verified)
            .unwrap_or_else(|_| unavailable()))
    }
}

fn info(host: &NativeBrowserHost, id: &str, mut value: Value) -> Value {
    let tab = host.tabs.lock().unwrap().get(id).map(|s| s.tab.clone());
    if let Some(tab) = tab {
        value["pendingRequests"] = json!(host.interactions.pending_kinds(&tab.target()));
        value["origin"] = json!(tauri::Url::parse(&tab.url)
            .map(|url| url.origin().ascii_serialization())
            .unwrap_or_default());
        value["title"] = json!(tab.title);
        value["back"] = json!(tab.can_go_back);
        value["forward"] = json!(tab.can_go_forward);
        value["loading"] = json!(tab.loading);
    }
    value
}

#[tauri::command]
pub(crate) async fn chat_web_page(
    view: Webview,
    host: tauri::State<'_, Arc<NativeBrowserHost>>,
    conversation: String,
    call: String,
    lease: String,
    action: Action,
    frame: Option<Frame>,
) -> Result<Value, String> {
    if view.label() == "main" {
        super::trusted_caller(&view)?
    } else {
        crate::desktop_windows::trusted_module(&view, "chat")?
    }
    let mut owned = host.inline_page.lock().await;
    let Some(p) = owned
        .as_mut()
        .filter(|p| p.call == call && p.conversation == conversation)
    else {
        return Ok(Value::Null);
    };
    let page = host.inline_view(p)?;
    let cancel = CancellationToken::new();
    if matches!(action, Action::Probe) {
        return Ok(info(&host, &p.tab_id, json!({"playback":"ready"})));
    }
    if matches!(action, Action::Place) {
        if p.window.as_deref().is_some_and(|w| w != view.label()) && p.displayed {
            return Ok(Value::Null);
        }
        let area = frame.ok_or("缺少网页区域")?;
        let parent = view.window();
        let size = parent
            .inner_size()
            .map_err(|e| e.to_string())?
            .to_logical::<f64>(parent.scale_factor().map_err(|e| e.to_string())?);
        if area.width < 90.
            || area.height < 48.
            || area.x < 0.
            || area.y < 0.
            || area.x + area.width > size.width + 2.
            || area.y + area.height > size.height + 2.
        {
            return Err("网页不在窗口范围内".into());
        }
        if page.window().label() != parent.label() {
            page.reparent(&parent).map_err(|e| e.to_string())?;
        }
        let position = LogicalPosition::new(area.x, area.y);
        let size = LogicalSize::new(area.width, area.height);
        page.set_bounds(tauri::Rect {
            position: position.into(),
            size: size.into(),
        })
        .map_err(|e| e.to_string())?;
        if !p.displayed {
            page.show().map_err(|e| e.to_string())?;
            mute(&page, false).await?;
        }
        p.window = Some(view.label().to_string());
        p.lease = lease;
        p.displayed = true;
        p.last_seen = Instant::now();
        host.update(&p.tab_id, |s| {
            s.tab.mode = "inline".into();
            s.ready = true;
            s.visible = true;
        });
        if std::mem::take(&mut p.start_video) {
            let playback = media_state(&page, "play", &cancel)
                .await
                .unwrap_or(json!({"playback":"waiting"}));
            return Ok(info(&host, &p.tab_id, playback));
        }
        return Ok(info(&host, &p.tab_id, json!({})));
    }
    if p.lease != lease || p.window.as_deref() != Some(view.label()) {
        return Ok(Value::Null);
    }
    p.last_seen = Instant::now();
    match action {
        Action::Close => {
            let id = p.tab_id.clone();
            owned.take();
            host.retire_and_dispose(&id)
                .await
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        Action::Expand => {
            let id = p.tab_id.clone();
            page.hide().map_err(|e| e.to_string())?;
            host.update(&id, |s| {
                s.visible = false;
                s.tab.mode = "embedded".into();
                s.inline_conversation = None;
                s.unmute_after_expand = !p.displayed;
            });
            owned.take();
            // Return the exact tab to the chat router. Reopening its URL would
            // discard the current document, form values and playback position.
            Ok(json!({"expandedTab":id}))
        }
        Action::Hide => {
            p.displayed = false;
            host.update(&p.tab_id, |s| s.visible = false);
            page.hide().map_err(|e| e.to_string())?;
            mute(&page, true).await?;
            let _ = media_state(&page, "hide", &cancel).await;
            Ok(json!({"playback":"hidden"}))
        }
        Action::Back | Action::Forward | Action::Reload if p.displayed => {
            let method = match action {
                Action::Back => "back",
                Action::Forward => "forward",
                _ => "reload",
            };
            platform::navigation(&page, method, None, None, cancel).await?;
            Ok(json!({"loading":true}))
        }
        Action::Status | Action::Play | Action::Pause if p.displayed => {
            let method = match action {
                Action::Play => "play",
                Action::Pause => "pause",
                _ => "status",
            };
            let status = media_state(&page, method, &cancel)
                .await
                .unwrap_or(json!({"playback":"waiting"}));
            Ok(info(&host, &p.tab_id, status))
        }
        _ => Ok(Value::Null),
    }
}
