//! App 內更新（使用者 2026-12-13 選「一鍵下載安裝」）。
//! 只有正式版（identifier tw.su.zakojiten）檢查公開 repo 最新正式 Release 的 latest.json；
//! 開發版不檢查。更新檔是 NSIS 安裝檔，用 minisign 簽章驗證（公鑰在 src-tauri/updater.pub，
//! 私鑰只在公開 repo 的 Actions Secrets）。安裝時以 passive 模式執行安裝檔（/UPDATE，不會勾選刪除資料），
//! 裝好自動重開 App。Linux AppImage 是直接換掉檔案，由這裡關掉 App 再開新版。
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
#[cfg(target_os = "linux")]
use tauri::utils::config::BundleType;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

pub const ENDPOINT: &str =
    "https://github.com/Chien-JungSu/zako-jiten/releases/latest/download/latest.json";
const RELEASE_ID: &str = "tw.su.zakojiten";
const PUBKEY: &str = include_str!("../updater.pub");

#[derive(Default)]
pub struct Pending(pub Mutex<Option<Update>>);

#[derive(Serialize, Clone)]
pub struct Info {
    /// 這一版能不能檢查更新（開發版、沒有公鑰時為 false）
    pub enabled: bool,
    pub reason: Option<String>,
    pub current: String,
    pub available: bool,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub date: Option<String>,
}

#[derive(Serialize, Clone)]
struct Progress {
    done: u64,
    total: Option<u64>,
}

fn disabled_reason(app: &AppHandle) -> Option<String> {
    if app.config().identifier != RELEASE_ID {
        return Some("開發版不檢查更新，請用 CI 建置的新版安裝檔。".into());
    }
    // 從別的 AppImage（例如終端機）開啟 .deb／.rpm 版時也會繼承 APPIMAGE 變數，所以要一起看套件類型
    #[cfg(target_os = "linux")]
    if matches!(tauri::utils::platform::bundle_type(), Some(BundleType::Deb | BundleType::Rpm))
        || std::env::var_os("APPIMAGE").is_none_or(|v| v.is_empty())
    {
        return Some(
            "目前以系統套件（.deb／.rpm）安裝，不支援 App 內自動更新，請到 GitHub Releases 下載新版更新（AppImage 版支援 App 內一鍵更新）。"
                .into(),
        );
    }
    if PUBKEY.trim().is_empty() {
        return Some("這個版本沒有設定更新簽章金鑰，無法在 App 內更新，請到 GitHub 下載新版。".into());
    }
    None
}

/// 錯誤訊息連同原因：reqwest 的錯誤本身只寫「error sending request」，逾時或連不上寫在 source 裡。
fn full_message(e: &(dyn std::error::Error + 'static)) -> String {
    let mut out = e.to_string();
    let mut next = e.source();
    while let Some(s) = next {
        let t = s.to_string();
        if !out.contains(&t) {
            out = format!("{out}: {t}");
        }
        next = s.source();
    }
    out
}

fn friendly(raw: &str) -> String {
    let low = raw.to_lowercase();
    let msg = if low.contains("platform") && low.contains("found in the response") {
        "最新版本沒有提供這台電腦（系統或處理器架構）用的更新檔，請到 GitHub 查看可以下載的版本。"
    } else if low.contains("valid release json") || low.contains("404") || low.contains("not found") {
        "最新版本的發佈頁沒有更新資訊（latest.json），可能還在建置，請稍後再試或到 GitHub 下載。"
    } else if low.contains("signature") || low.contains("minisign") || low.contains("was signed for") {
        "更新檔的簽章驗證失敗，為了安全已停止更新。請到 GitHub 下載安裝檔，並回報這個問題。"
    } else if low.contains("timed out") || low.contains("timeout") {
        "連線逾時，請確認網路後再試。"
    } else if low.contains("dns") || low.contains("connect") || low.contains("network") {
        "連不到 GitHub，請確認網路或防火牆設定後再試。"
    } else {
        "檢查或下載更新時發生錯誤。"
    };
    let raw: String = crate::debuglog::mask(raw).chars().take(160).collect();
    format!("{msg}\n（原始訊息：{raw}）")
}

pub async fn check(app: AppHandle) -> Result<Info, String> {
    let current = app.package_info().version.to_string();
    let mut info = Info { enabled: false, reason: None, current, available: false, version: None, notes: None, date: None };
    if let Some(r) = disabled_reason(&app) {
        info.reason = Some(r);
        return Ok(info);
    }
    info.enabled = true;
    let h = app.clone();
    let updater = app
        .updater_builder()
        .pubkey(PUBKEY.trim())
        .endpoints(vec![ENDPOINT.parse().map_err(|e| format!("{e}"))?])
        .map_err(|e| friendly(&full_message(&e)))?
        .timeout(Duration::from_secs(30))
        // 上面的 timeout 只管檢查；下載不限總時間，但斷線沒有回應時要報錯，否則會一直停在「正在下載」
        .configure_client(|c| c.connect_timeout(Duration::from_secs(30)).read_timeout(Duration::from_secs(60)))
        // 安裝檔執行後 App 會直接結束（不經過 RunEvent::Exit），先關掉自己啟動的 VOICEVOX 引擎
        .on_before_exit(move || crate::engine::stop(&h))
        .build()
        .map_err(|e| friendly(&full_message(&e)))?;
    let found = updater.check().await.map_err(|e| {
        let raw = full_message(&e);
        crate::debuglog::log(&format!("update check error: {raw}"));
        friendly(&raw)
    })?;
    crate::debuglog::log(&format!(
        "update check: current={} latest={}",
        info.current,
        found.as_ref().map(|u| u.version.as_str()).unwrap_or("-")
    ));
    if let Some(u) = found {
        info.available = true;
        info.version = Some(u.version.clone());
        info.notes = u.body.clone();
        info.date = u.date.map(|d| d.to_string());
        *app.state::<Pending>().0.lock().unwrap() = Some(u);
    }
    Ok(info)
}

/// 下載並安裝。Windows 成功時安裝檔接手、App 結束，不會回傳；Linux AppImage 換好檔案後在這裡重開 App。
pub async fn install(app: AppHandle) -> Result<(), String> {
    // 留著不取走：下載失敗時「重試」還要用
    let update = app.state::<Pending>().0.lock().unwrap().clone().ok_or("請先檢查更新。")?;
    let mut done: u64 = 0;
    let a = app.clone();
    let b = app.clone();
    update
        .download_and_install(
            move |chunk, total| {
                done += chunk as u64;
                let _ = a.emit("update-progress", Progress { done, total });
            },
            move || {
                let _ = b.emit("update-downloaded", ());
            },
        )
        .await
        .map_err(|e| {
            let raw = full_message(&e);
            crate::debuglog::log(&format!("update install error: {raw}"));
            friendly(&raw)
        })?;
    // 走正常的結束流程（RunEvent::Exit 會關掉引擎）再開新版
    #[cfg(target_os = "linux")]
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri_plugin_updater::Error;

    fn msg(e: Error) -> String {
        friendly(&full_message(&e))
    }

    #[test]
    fn explains_plugin_errors() {
        assert!(msg(Error::ReleaseNotFound).contains("latest.json"));
        assert!(msg(Error::Network("Download request failed with status: 404 Not Found".into())).contains("latest.json"));
        assert!(msg(Error::TargetNotFound("linux-x86_64".into())).contains("沒有提供這台電腦"));
        assert!(msg(Error::TargetsNotFound(vec!["linux-aarch64-appimage".into(), "linux-aarch64".into()])).contains("沒有提供這台電腦"));
        let e = Error::SignedVersionMismatch { signed: "0.1.0".into(), announced: "0.2.0".into() };
        assert!(msg(e).contains("簽章驗證失敗"));
    }

    #[test]
    fn explains_connection_errors_from_source() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        // 沒有人在聽的連接埠：連不上
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/", l.local_addr().unwrap());
        drop(l);
        let c = |ms| reqwest::Client::builder().no_proxy().read_timeout(Duration::from_millis(ms)).build().unwrap();
        let e = rt.block_on(async { c(5000).get(&url).send().await }).unwrap_err();
        assert!(friendly(&full_message(&e)).starts_with("連不到 GitHub"), "{}", full_message(&e));
        // 連得上但一直沒有回應：逾時
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/", l.local_addr().unwrap());
        let e = rt.block_on(async { c(200).get(&url).send().await }).unwrap_err();
        assert!(friendly(&full_message(&e)).starts_with("連線逾時"), "{}", full_message(&e));
    }
}
