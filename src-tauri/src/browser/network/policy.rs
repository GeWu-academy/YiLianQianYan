use super::{Context, CONNECT_TIMEOUT};
use std::{
    collections::HashSet,
    net::{IpAddr, SocketAddr},
};
use tauri::Url;
use tokio::{
    net::{lookup_host, TcpStream},
    time::timeout,
};
#[derive(Default)]
pub(super) struct Policy {
    pub(super) local: HashSet<String>,
    pub(super) forbidden_ports: HashSet<u16>,
    pub(super) revision: u64,
}

pub(super) fn checked_url(raw: &str) -> Result<Url, String> {
    if raw.len() > 8192
        || raw.is_empty()
        || raw.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("Unsafe browser address".into());
    }
    let mut url = Url::parse(raw).map_err(|_| "Invalid browser address")?;
    match url.scheme() {
        "ws" => {
            let _ = url.set_scheme("http");
        }
        "wss" => {
            let _ = url.set_scheme("https");
        }
        "http" | "https" => {}
        _ => return Err("Only HTTP(S) browser destinations are allowed".into()),
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().is_none()
        || url.port_or_known_default() == Some(0)
    {
        return Err("Browser address credentials or host are invalid".into());
    }
    Ok(url)
}

pub(super) fn explicit_local_host(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost")
        || host.trim_matches(['[', ']']).parse::<IpAddr>().is_ok()
}

fn local_or_reserved_host(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    host == "localhost"
        || host.ends_with(".localhost")
        || host == "tauri.localhost"
        || host == "tauri"
        || host == "ipc.localhost"
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .map(|ip| !public_ip(ip))
            .unwrap_or(false)
}

pub(super) fn permitted(policy: &Policy, url: &Url) -> bool {
    let port = url.port_or_known_default().unwrap_or(0);
    if policy.forbidden_ports.contains(&port) {
        return false;
    }
    let host = url.host_str().unwrap_or_default();
    let host_lower = host.trim_end_matches('.').to_ascii_lowercase();
    if ["tauri.localhost", "ipc.localhost", "asset.localhost"]
        .iter()
        .any(|name| host_lower == *name || host_lower.ends_with(&format!(".{name}")))
    {
        return false;
    }
    !local_or_reserved_host(host) || policy.local.contains(&url.origin().ascii_serialization())
}

pub(super) fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !(a == 0
                || a == 10
                || a == 127
                || a >= 224
                || (a == 100 && (64..=127).contains(&b))
                || (a == 169 && b == 254)
                || (a == 172 && (16..=31).contains(&b))
                || (a == 192 && (b == 168 || b == 0 || (b == 88 && c == 99)))
                || (a == 198 && (b == 18 || b == 19 || (b == 51 && c == 100)))
                || (a == 203 && b == 0 && c == 113))
        }
        IpAddr::V6(ip) => {
            if let Some(v4) = ip.to_ipv4_mapped() {
                return public_ip(IpAddr::V4(v4));
            }
            let s = ip.segments();
            // Global unicast only; exclude documentation, transition, Teredo,
            // 6to4 and protocol-assignment space rather than relay private IPs.
            (s[0] & 0xe000) == 0x2000
                && s[0] != 0x2002
                && !(s[0] == 0x2001 && (s[1] <= 0x01ff || s[1] == 0x0db8))
        }
    }
}

pub(super) async fn destination(url: &Url, context: &Context) -> Result<TcpStream, String> {
    if *context.stop.borrow() {
        return Err("Browser session closed".into());
    }
    if !context
        .policy
        .read()
        .map(|p| permitted(&p, url))
        .unwrap_or(false)
    {
        return Err("Browser destination blocked".into());
    }
    let host = url.host_str().unwrap_or_default().trim_matches(['[', ']']);
    let port = url.port_or_known_default().unwrap_or(0);
    let mut addresses: Vec<SocketAddr> = timeout(CONNECT_TIMEOUT, lookup_host((host, port)))
        .await
        .map_err(|_| "Browser DNS lookup timed out")?
        .map_err(|_| "Browser DNS lookup failed")?
        .take(16)
        .collect();
    if addresses.is_empty() {
        return Err("Browser destination has no addresses".into());
    }
    let local_allowed = explicit_local_host(host)
        && context
            .policy
            .read()
            .map(|p| p.local.contains(&url.origin().ascii_serialization()))
            .unwrap_or(false);
    if addresses.iter().any(|address| {
        !public_ip(address.ip())
            && !(local_allowed
                && (!host.eq_ignore_ascii_case("localhost") || address.ip().is_loopback()))
    }) {
        return Err("Private browser destination is not approved".into());
    }
    // Do not spend the entire deadline on one stalled CDN address. Keep the
    // first preference, but give the other IP family an early attempt.
    if let Some(i) = addresses
        .iter()
        .position(|a| a.is_ipv4() != addresses[0].is_ipv4())
    {
        addresses.swap(1, i);
    }
    timeout(
        CONNECT_TIMEOUT,
        connect_candidates(&addresses, url, context),
    )
    .await
    .map_err(|_| "Browser connection timed out".to_string())?
}

async fn connect_candidates(
    addresses: &[SocketAddr],
    url: &Url,
    context: &Context,
) -> Result<TcpStream, String> {
    let lane = |start: usize| async move {
        for &address in addresses.iter().skip(start).step_by(2) {
            let route = {
                let policy = context
                    .policy
                    .read()
                    .map_err(|_| "Browser policy unavailable")?;
                if !permitted(&policy, url) {
                    return Err("Browser destination authorization changed".into());
                }
                context
                    .upstream
                    .route(url, address, &policy.forbidden_ports)?
            };
            let connected = match route {
                Some(proxy) => super::upstream::tunnel(proxy, address).await,
                None => TcpStream::connect(address)
                    .await
                    .map_err(|_| "Browser destination unavailable".to_string()),
            };
            if let Ok(stream) = connected {
                if *context.stop.borrow()
                    || !context
                        .policy
                        .read()
                        .map(|p| permitted(&p, url))
                        .unwrap_or(false)
                {
                    return Err("Browser destination authorization changed".into());
                }
                return Ok(stream);
            }
        }
        Err("Browser destination unavailable".into())
    };
    let primary = lane(0);
    if addresses.len() == 1 {
        return primary.await;
    }
    tokio::pin!(primary);
    tokio::select! {
        result=&mut primary => match result {
            Ok(stream)=>return Ok(stream),
            Err(_)=>return lane(1).await,
        },
        _=tokio::time::sleep(std::time::Duration::from_millis(250))=>{}
    }
    // No HTTP or TLS payload has been submitted. The losing future drops
    // its socket; the caller sends the browser's bytes exactly once.
    let alternate = lane(1);
    tokio::pin!(alternate);
    tokio::select! {
        result=&mut primary=>match result{Ok(stream)=>Ok(stream),Err(_)=>alternate.await},
        result=&mut alternate=>match result{Ok(stream)=>Ok(stream),Err(_)=>primary.await},
    }
}

#[cfg(test)]
mod tests {
    use super::super::{http::read_head, upstream::LocalProxy};
    use super::*;
    use std::{
        sync::{Arc, RwLock},
        time::Duration,
    };
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
        sync::watch,
    };

    #[tokio::test]
    async fn network_stalled_first_cdn_address_does_not_consume_entire_deadline() {
        // Numeric addresses go only into CONNECT headers read by our test listener.
        let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream = LocalProxy::parse(&proxy.local_addr().unwrap().to_string(), "");
        let (_stop, stop) = watch::channel(false);
        let (_changed, changed) = watch::channel(0);
        let context = Context {
            upstream: Arc::new(upstream),
            policy: Arc::new(RwLock::new(Policy::default())),
            stop,
            changed,
        };
        let responder = tokio::spawn(async move {
            let (mut first, _) = proxy.accept().await.unwrap();
            assert!(read_head(&mut first)
                .await
                .unwrap()
                .starts_with(b"CONNECT 8.8.8.8:443 "));
            let (mut second, _) = proxy.accept().await.unwrap();
            assert!(read_head(&mut second)
                .await
                .unwrap()
                .starts_with(b"CONNECT 1.1.1.1:443 "));
            second
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await
                .unwrap();
            // The stalled socket is dropped before any browser payload is sent.
            assert_eq!(first.read(&mut [0; 1]).await.unwrap(), 0);
            assert_eq!(second.read_u8().await.unwrap(), 7);
        });
        let addresses = ["8.8.8.8:443", "1.1.1.1:443"].map(|s| s.parse().unwrap());
        let url = Url::parse("https://example.org").unwrap();
        let mut stream = timeout(
            Duration::from_secs(3),
            connect_candidates(&addresses, &url, &context),
        )
        .await
        .unwrap()
        .unwrap();
        stream.write_u8(7).await.unwrap();
        timeout(Duration::from_secs(2), responder)
            .await
            .unwrap()
            .unwrap();
    }
}
