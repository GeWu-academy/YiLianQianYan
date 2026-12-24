//! Chain the session's existing network boundary through a user-configured
//! local Windows HTTP proxy. No credentials, PAC execution or system changes.
use super::{http::read_head, policy::public_ip};
use std::{collections::HashSet, net::SocketAddr};
use tauri::Url;
use tokio::{io::AsyncWriteExt, net::TcpStream};

#[derive(Default)]
pub(super) struct LocalProxy {
    http: Option<SocketAddr>,
    https: Option<SocketAddr>,
    exclusions: Vec<String>,
}

impl LocalProxy {
    #[cfg(not(windows))]
    pub(super) fn system() -> Self {
        Self::default()
    }

    #[cfg(windows)]
    pub(super) fn system() -> Self {
        use windows::{
            core::{w, PCWSTR},
            Win32::System::Registry::{
                RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RRF_RT_REG_SZ,
            },
        };
        const KEY: PCWSTR = w!(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
        let mut enabled = 0_u32;
        let mut bytes = 4;
        let result = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                KEY,
                w!("ProxyEnable"),
                RRF_RT_REG_DWORD,
                None,
                Some(std::ptr::addr_of_mut!(enabled).cast()),
                Some(&mut bytes),
            )
        };
        if result.is_err() || enabled != 1 {
            return Self::default();
        }
        let read = |name: PCWSTR| {
            let mut data = [0_u16; 8192];
            let mut length = std::mem::size_of_val(&data) as u32;
            unsafe {
                RegGetValueW(
                    HKEY_CURRENT_USER,
                    KEY,
                    name,
                    RRF_RT_REG_SZ,
                    None,
                    Some(data.as_mut_ptr().cast()),
                    Some(&mut length),
                )
            }
            .ok()
            .ok()?;
            let end = data.iter().position(|v| *v == 0)?;
            String::from_utf16(&data[..end]).ok()
        };
        let Some(server) = read(w!("ProxyServer")) else {
            return Self::default();
        };
        Self::parse(&server, &read(w!("ProxyOverride")).unwrap_or_default())
    }

    #[cfg(any(windows, test))]
    pub(super) fn parse(server: &str, exclusions: &str) -> Self {
        fn endpoint(value: &str) -> Option<SocketAddr> {
            let lower = value.trim().to_ascii_lowercase();
            let address = lower
                .strip_prefix("http://")
                .unwrap_or(&lower)
                .trim_end_matches('/');
            let addr: SocketAddr = if let Some(port) = address.strip_prefix("localhost:") {
                SocketAddr::from(([127, 0, 0, 1], port.parse::<u16>().ok()?))
            } else {
                address.parse().ok()?
            };
            (addr.ip().is_loopback() && addr.port() != 0).then_some(addr)
        }
        let mut result = Self::default();
        if server.contains('=') {
            for pair in server.split(';') {
                if let Some((scheme, proxy)) = pair.split_once('=') {
                    match scheme.trim().to_ascii_lowercase().as_str() {
                        "https" => result.https = endpoint(proxy),
                        "http" => result.http = endpoint(proxy),
                        _ => {}
                    }
                }
            }
        } else {
            result.http = endpoint(server);
            result.https = result.http;
        }
        result.exclusions = exclusions
            .split(';')
            .map(|entry| entry.trim().to_ascii_lowercase())
            .filter(|entry| !entry.is_empty())
            .collect();
        result
    }

    pub(super) fn route(
        &self,
        url: &Url,
        address: SocketAddr,
        forbidden: &HashSet<u16>,
    ) -> Result<Option<SocketAddr>, String> {
        // The caller already validated every DNS result. Local grants never
        // leave this machine through a second proxy, including local fixtures.
        let proxy = if url.scheme() == "https" {
            self.https
        } else {
            self.http
        };
        let Some(proxy) = proxy.filter(|_| public_ip(address.ip())) else {
            return Ok(None);
        };
        let host = url.host_str().unwrap_or_default().trim_end_matches('.');
        if self.exclusions.iter().any(|pattern| {
            if pattern == "<local>" {
                return !host.contains(['.', ':']);
            }
            let authority = if pattern.contains(':') {
                format!("{host}:{}", address.port())
            } else {
                host.to_string()
            };
            wildcard(pattern, &authority)
        }) {
            return Ok(None);
        }
        if forbidden.contains(&proxy.port()) {
            return Err("System proxy conflicts with a protected application endpoint".into());
        }
        Ok(Some(proxy))
    }
}

fn wildcard(pattern: &str, host: &str) -> bool {
    let mut tail = host;
    let mut parts = pattern.split('*');
    let Some(prefix) = parts.next() else {
        return false;
    };
    let Some(rest) = tail.strip_prefix(prefix) else {
        return false;
    };
    tail = rest;
    let Some(suffix) = parts.next_back() else {
        return tail.is_empty();
    };
    let Some(rest) = tail.strip_suffix(suffix) else {
        return false;
    };
    tail = rest;
    for node in parts {
        let Some((_, rest)) = tail.split_once(node) else {
            return false;
        };
        tail = rest;
    }
    true
}

// CONNECT carries only a previously checked, pinned numeric destination.
// WebView2 still handles the original HTTP Host header, TLS SNI and certificate.
pub(super) async fn tunnel(
    proxy: SocketAddr,
    destination: SocketAddr,
) -> Result<TcpStream, String> {
    let mut stream = TcpStream::connect(proxy)
        .await
        .map_err(|_| "Local system proxy unavailable")?;
    let header = format!("CONNECT {destination} HTTP/1.1\r\nHost: {destination}\r\n\r\n");
    stream
        .write_all(header.as_bytes())
        .await
        .map_err(|_| "System proxy connection failed")?;
    let response = read_head(&mut stream).await?;
    let line = response.split(|b| *b == b'\r').next().unwrap_or_default();
    let mut fields = line.split(|b| *b == b' ');
    if !matches!(fields.next(), Some(b"HTTP/1.1" | b"HTTP/1.0"))
        || fields.next() != Some(&b"200"[..])
    {
        return Err("Local system proxy refused the request".into());
    }
    Ok(stream)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::{io::AsyncReadExt, net::TcpListener};

    #[test]
    fn network_upstream_respects_protocol_exclusions_and_protected_destinations() {
        let rules = LocalProxy::parse(
            "http=localhost:8080;https=http://127.0.0.1:8888",
            "*.internal.test;legacy.test:443;<local>",
        );
        let check = |url: &str, address: &str, forbidden: &[u16]| {
            rules.route(
                &Url::parse(url).unwrap(),
                address.parse().unwrap(),
                &forbidden.iter().copied().collect(),
            )
        };
        assert_eq!(
            check("https://x.com/", "8.8.8.8:443", &[])
                .unwrap()
                .unwrap()
                .port(),
            8888
        );
        assert_eq!(
            check("http://example.com/", "8.8.8.8:80", &[])
                .unwrap()
                .unwrap()
                .port(),
            8080
        );
        assert!(check("https://x.com/", "8.8.8.8:443", &[8888]).is_err());
        for host in ["a.internal.test", "legacy.test", "printer"] {
            assert_eq!(
                check(&format!("https://{host}/"), "8.8.8.8:443", &[]).unwrap(),
                None
            );
        }
        for local in [
            "127.0.0.1:8311",
            "[::1]:8777",
            "10.1.2.3:8020",
            "198.18.1.5:8080",
        ] {
            assert_eq!(
                check(&format!("http://{local}/"), local, &[]).unwrap(),
                None
            );
        }
        for unsupported in [
            "example.com:8080",
            "127.0.0.1:0",
            "https://localhost:8888",
            "127.0.0.1:8888/path",
            "socks://127.0.0.1:8000",
            "user@127.0.0.1:8000",
        ] {
            assert!(LocalProxy::parse(unsupported, "").https.is_none());
        }
        assert!(LocalProxy::parse("[::1]:8888", "").http.is_some());
    }

    #[tokio::test]
    async fn network_upstream_tunnels_only_to_pinned_ip_and_rejects_proxy_auth() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = listener.local_addr().unwrap();
        let peer = tokio::spawn(async move {
            for answer in [
                "HTTP/1.1 200 Connection Established\r\n\r\nok",
                "HTTP/1.1 407 Proxy Authentication Required\r\n\r\n",
            ] {
                let (mut stream, _) = listener.accept().await.unwrap();
                let header = read_head(&mut stream).await.unwrap();
                assert_eq!(
                    header,
                    b"CONNECT 8.8.8.8:443 HTTP/1.1\r\nHost: 8.8.8.8:443\r\n\r\n"
                );
                stream.write_all(answer.as_bytes()).await.unwrap();
            }
        });
        let target = "8.8.8.8:443".parse().unwrap();
        let mut stream = tunnel(proxy, target).await.unwrap();
        let mut bytes = [0; 2];
        stream.read_exact(&mut bytes).await.unwrap();
        assert_eq!(&bytes, b"ok");
        assert!(tunnel(proxy, target).await.is_err());
        peer.await.unwrap();
    }
}
