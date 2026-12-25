//! 歌詞卡的 YouTube 播放器外框頁（使用者 2026-12-25 要求在 App 內跟著影片看歌詞）。
//!
//! YouTube 規定嵌入播放器的程式要用 HTTP Referer 表明身分，沒有就拒絕播放（錯誤 153）。
//! App 主畫面的來源是 `http://tauri.localhost`（Windows）或 `tauri://localhost`（Linux），後者根本不會送 Referer。
//! 所以 YouTube 官方的 IFrame Player API 放在另一個來源的小網頁（ytplayer.html）裡，主畫面只嵌入這一頁：
//! - Windows：用自訂通訊協定，來源是 `http://zakoyt.localhost`；另外照 YouTube 對 WebView2 的要求，
//!   在播放器頁的請求加上 `Referer: https://<App 識別碼>/`。萬一這樣反而被拒絕，前端會改用網頁原本的 Referer 再試一次。
//! - Linux：在 127.0.0.1 開一個只提供這一頁的小伺服器（WebKitGTK 的自訂通訊協定不送 Referer）。
//!
//! 分開來源也讓 YouTube 的程式碼不會在能呼叫後端指令的主畫面裡執行。

use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(any(windows, test))]
pub const SCHEME: &str = "zakoyt";
/// 主畫面可能的來源（正式版 Windows／Linux、開發伺服器）
const APP_ORIGINS: [&str; 3] = ["http://tauri.localhost", "tauri://localhost", "http://localhost:1420"];
/// 是否在播放器頁的請求加上 App 識別碼的 Referer（只有 Windows 用得到）
static APP_REFERER: AtomicBool = AtomicBool::new(true);

pub fn app_url(identifier: &str) -> String {
    format!("https://{identifier}/")
}

fn page(identifier: &str) -> String {
    include_str!("ytplayer.html")
        .replace("__APP_ORIGINS__", &serde_json::to_string(&APP_ORIGINS).unwrap_or_default())
        .replace("__APP_ID__", &app_url(identifier))
}

fn headers() -> [(&'static str, String); 4] {
    [
        ("Content-Type", "text/html; charset=utf-8".into()),
        ("Referrer-Policy", "strict-origin-when-cross-origin".into()),
        ("Cache-Control", "no-store".into()),
        (
            "Content-Security-Policy",
            format!(
                "default-src 'none'; script-src 'unsafe-inline' https://www.youtube.com; style-src 'unsafe-inline'; frame-src https://www.youtube.com; frame-ancestors {}",
                APP_ORIGINS.join(" ")
            ),
        ),
    ]
}

/// 播放器外框頁的網址（前端再加上 `?v=<影片>&app=<主畫面來源>`）。`app_referer`：Windows 是否改送 App 識別碼。
pub fn url(identifier: &str, app_referer: bool) -> Result<String, String> {
    APP_REFERER.store(app_referer, Ordering::Relaxed);
    #[cfg(windows)]
    {
        let _ = identifier;
        Ok(format!("http://{SCHEME}.localhost/player"))
    }
    #[cfg(not(windows))]
    loopback::url(identifier)
}

#[cfg(windows)]
pub fn respond(identifier: &str) -> tauri::http::Response<Vec<u8>> {
    let mut r = tauri::http::Response::builder();
    for (k, v) in headers() {
        r = r.header(k, v);
    }
    r.body(page(identifier).into_bytes()).unwrap_or_default()
}

/// WebView2：播放器頁（youtube.com/embed/…）的請求加上 App 識別碼的 Referer。
#[cfg(windows)]
pub fn install_referer(window: &tauri::WebviewWindow, identifier: &str) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_22, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL, COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
    };
    use webview2_com::{take_pwstr, WebResourceRequestedEventHandler};
    use windows::core::{w, Interface, HSTRING, PWSTR};

    const EMBED: &str = "https://www.youtube.com/embed/";
    let referer = HSTRING::from(app_url(identifier));
    let r = window.with_webview(move |pw| {
        let run = || -> windows::core::Result<()> {
            unsafe {
                let core = pw.controller().CoreWebView2()?;
                let filter = HSTRING::from(format!("{EMBED}*"));
                // 新的介面才會涵蓋其他來源的 iframe（和 wry 註冊自訂通訊協定的做法相同）
                match core.cast::<ICoreWebView2_22>() {
                    Ok(c) => c.AddWebResourceRequestedFilterWithRequestSourceKinds(
                        &filter,
                        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                        COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
                    )?,
                    Err(_) => core.AddWebResourceRequestedFilter(&filter, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?,
                }
                let handler = WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else { return Ok(()) };
                    if !APP_REFERER.load(Ordering::Relaxed) {
                        return Ok(());
                    }
                    let req = args.Request()?;
                    let mut uri = PWSTR::null();
                    req.Uri(&mut uri)?;
                    if take_pwstr(uri).starts_with(EMBED) {
                        req.Headers()?.SetHeader(w!("Referer"), &referer)?;
                    }
                    Ok(())
                }));
                let mut token = Default::default();
                core.add_WebResourceRequested(&handler, &mut token)
            }
        };
        if let Err(err) = run() {
            crate::debuglog::log(&format!("youtube referer error {err}"));
        }
    });
    if let Err(err) = r {
        crate::debuglog::log(&format!("youtube referer error {err}"));
    }
}

/// 只回應一個網址（含隨機代碼）的本機小伺服器：只聽 127.0.0.1，內容固定、不讀取任何資料。
#[cfg(any(not(windows), test))]
mod loopback {
    use std::io::{Read, Write};
    use std::net::{Ipv4Addr, TcpListener, TcpStream};
    use std::sync::Mutex;
    use std::time::Duration;

    static URL: Mutex<Option<String>> = Mutex::new(None);

    pub fn url(identifier: &str) -> Result<String, String> {
        let mut g = URL.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(u) = g.as_ref() {
            return Ok(u.clone());
        }
        let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|e| format!("播放器無法啟動：{e}"))?;
        let port = l.local_addr().map_err(|e| format!("播放器無法啟動：{e}"))?.port();
        let path = format!("/player-{:016x}", std::hash::BuildHasher::hash_one(&std::collections::hash_map::RandomState::new(), port));
        let (host, want, body) = (format!("127.0.0.1:{port}"), path.clone(), super::page(identifier));
        std::thread::spawn(move || {
            for s in l.incoming().flatten() {
                let (host, want, body) = (host.clone(), want.clone(), body.clone());
                std::thread::spawn(move || {
                    let _ = serve(s, &host, &want, &body);
                });
            }
        });
        let u = format!("http://127.0.0.1:{port}{path}");
        *g = Some(u.clone());
        Ok(u)
    }

    fn serve(mut s: TcpStream, host: &str, want: &str, body: &str) -> std::io::Result<()> {
        s.set_read_timeout(Some(Duration::from_secs(5)))?;
        s.set_write_timeout(Some(Duration::from_secs(5)))?;
        let mut buf = Vec::new();
        let mut chunk = [0u8; 2048];
        while !buf.windows(4).any(|w| w == b"\r\n\r\n") && buf.len() < 16 * 1024 {
            match s.read(&mut chunk)? {
                0 => break,
                n => buf.extend_from_slice(&chunk[..n]),
            }
        }
        let req = String::from_utf8_lossy(&buf);
        if !accepts(&req, host, want) {
            return s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        }
        let mut out = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n", body.len());
        for (k, v) in super::headers() {
            out.push_str(&format!("{k}: {v}\r\n"));
        }
        out.push_str("\r\n");
        out.push_str(body);
        s.write_all(out.as_bytes())
    }

    /// 網址與 Host 都要對：擋掉其他網頁用 DNS 指向本機的請求。
    pub fn accepts(req: &str, host: &str, want: &str) -> bool {
        let mut lines = req.lines();
        let mut first = lines.next().unwrap_or("").split(' ');
        let ok = first.next() == Some("GET") && first.next().is_some_and(|p| p.split('?').next() == Some(want));
        ok && lines.take_while(|l| !l.is_empty()).any(|l| l.split_once(':').is_some_and(|(k, v)| k.eq_ignore_ascii_case("host") && v.trim() == host))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    #[test]
    fn page_is_filled_in() {
        let p = page("tw.su.zakojiten");
        assert!(p.contains("https://tw.su.zakojiten/") && p.contains("tauri://localhost") && !p.contains("__APP_"));
        assert!(!headers()[3].1.contains(SCHEME));
    }

    #[test]
    fn loopback_serves_only_the_player_page() {
        let u = loopback::url("tw.su.zakojiten").unwrap();
        assert_eq!(loopback::url("tw.su.zakojiten").unwrap(), u, "只開一個伺服器");
        let (host, path) = u.strip_prefix("http://").unwrap().split_once('/').unwrap();
        let get = |path: &str, h: &str| {
            let mut s = std::net::TcpStream::connect(host).unwrap();
            write!(s, "GET /{path} HTTP/1.1\r\nHost: {h}\r\n\r\n").unwrap();
            let mut out = String::new();
            s.read_to_string(&mut out).unwrap();
            out
        };
        let ok = get(&format!("{path}?v=abc"), host);
        assert!(ok.starts_with("HTTP/1.1 200") && ok.contains("frame-ancestors") && ok.contains("iframe_api"));
        assert!(get("player", host).starts_with("HTTP/1.1 404"), "沒有代碼不給");
        assert!(get(path, "evil.example").starts_with("HTTP/1.1 404"), "Host 不對不給");
    }
}
