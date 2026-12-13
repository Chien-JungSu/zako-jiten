//! API key 存在作業系統的安全儲存（Windows：認證管理員），不寫進設定檔。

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

fn entry(provider: &str) -> Result<keyring::Entry, String> {
    let service = SERVICE.get().copied().unwrap_or("zako-jiten");
    keyring::Entry::new(service, &format!("api-key-{provider}")).map_err(|e| e.to_string())
}

pub fn set(provider: &str, key: &str) -> Result<(), String> {
    entry(provider)?.set_password(key.trim()).map_err(|e| e.to_string())
}

pub fn get(provider: &str) -> Result<Option<String>, String> {
    match entry(provider)?.get_password() {
        Ok(k) => Ok(Some(k)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn delete(provider: &str) -> Result<(), String> {
    match entry(provider)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn dev_and_release_use_separate_services() {
        assert_eq!(super::service_for(super::DEV_ID), "jp-smart-dictionary");
        assert_eq!(super::service_for(super::RELEASE_ID), "zako-jiten");
    }
}
