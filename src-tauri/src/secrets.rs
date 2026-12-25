//! API key 存在作業系統的安全儲存（Windows：認證管理員；Linux：Secret Service），不寫進設定檔。

use std::sync::OnceLock;

/// 正式版與開發版（`tauri.dev.conf.json`）的 identifier 不同，key 也分開存，兩版可以同時安裝、互不覆蓋。
/// 開發版沿用舊的 identifier 與服務名稱，之前存的 key 不用重填。
pub const RELEASE_ID: &str = "tw.su.zakojiten";
pub const DEV_ID: &str = "tw.su.jpsmartdict";
static SERVICE: OnceLock<&'static str> = OnceLock::new();

pub fn service_for(identifier: &str) -> &'static str {
    if identifier == DEV_ID { "jp-smart-dictionary" } else { "zako-jiten" }
}

pub fn init(identifier: &str) {
    let _ = SERVICE.set(service_for(identifier));
}

pub(crate) fn format_err(e: keyring::Error) -> String {
    #[cfg(target_os = "linux")]
    if matches!(e, keyring::Error::NoStorageAccess(_) | keyring::Error::PlatformFailure(_)) {
        return format!(
            "無法存取系統鑰匙圈（Secret Service）：請確認已安裝並解鎖 GNOME Keyring 或 KWallet，或改用本機 AI CLI。（原始訊息：{e}）"
        );
    }
    e.to_string()
}

fn entry(provider: &str) -> Result<keyring::Entry, String> {
    let service = SERVICE.get().copied().unwrap_or("zako-jiten");
    keyring::Entry::new(service, &format!("api-key-{provider}")).map_err(format_err)
}

/// 整理貼上的 key：去掉頭尾空白與看不見的字元；中間夾了空白、換行或中文就先擋下，
/// 不然會存進去、之後每次連線都失敗又看不出原因。
fn clean_key(key: &str) -> Result<&str, String> {
    let k = key.trim_matches(|c: char| c.is_whitespace() || matches!(c, '\u{200b}'..='\u{200f}' | '\u{2060}' | '\u{feff}'));
    if k.is_empty() {
        return Err("API key 是空的，請重新貼上。".into());
    }
    if !k.chars().all(|c| c.is_ascii_graphic()) {
        return Err("API key 裡有空白、換行或中文等不該出現的字元，請重新複製貼上。".into());
    }
    Ok(k)
}

pub fn set(provider: &str, key: &str) -> Result<(), String> {
    let key = clean_key(key)?;
    entry(provider)?.set_password(key).map_err(format_err)
}

pub fn get(provider: &str) -> Result<Option<String>, String> {
    match entry(provider)?.get_password() {
        Ok(k) => Ok(Some(k)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format_err(e)),
    }
}

pub fn delete(provider: &str) -> Result<(), String> {
    match entry(provider)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format_err(e)),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn cleans_pasted_keys() {
        assert_eq!(super::clean_key(" \u{feff}sk-abc_1.2\u{200b}\r\n").unwrap(), "sk-abc_1.2");
        for bad in ["", " \n", "sk-a b", "sk-a\nsk-b", "金鑰sk-abc", "ｓｋ-abc"] {
            assert!(super::clean_key(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn dev_and_release_use_separate_services() {
        assert_eq!(super::service_for(super::DEV_ID), "jp-smart-dictionary");
        assert_eq!(super::service_for(super::RELEASE_ID), "zako-jiten");
    }

    #[test]
    fn format_err_handles_keyring_errors() {
        let raw = std::io::Error::other("org.freedesktop.DBus.Error.ServiceUnknown");
        let msg = super::format_err(keyring::Error::NoStorageAccess(Box::new(raw)));
        #[cfg(target_os = "linux")]
        {
            assert!(msg.contains("無法存取系統鑰匙圈（Secret Service）"));
            assert!(msg.contains("GNOME Keyring 或 KWallet"));
            assert!(msg.contains("ServiceUnknown"));
        }
        #[cfg(not(target_os = "linux"))]
        assert!(msg.contains("ServiceUnknown"));

        let pf = std::io::Error::other("collection locked");
        let pf_msg = super::format_err(keyring::Error::PlatformFailure(Box::new(pf)));
        #[cfg(target_os = "linux")]
        {
            assert!(pf_msg.contains("無法存取系統鑰匙圈（Secret Service）"));
            assert!(pf_msg.contains("collection locked"));
        }
        #[cfg(not(target_os = "linux"))]
        assert!(pf_msg.contains("collection locked"));

        let other = super::format_err(keyring::Error::TooLong("key".into(), 10));
        assert!(!other.contains("Secret Service"));
    }
}
