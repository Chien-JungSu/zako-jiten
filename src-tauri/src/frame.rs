//! 自訂標題列的視窗外框（使用者 2026-12-16 要求）。
//!
//! 視窗用 `decorations: false` 拿掉系統標題列，由前端 `TitleBar` 畫標題列與控制鈕；
//! Tauri 預設的 `shadow: true` 讓無邊框視窗保留 DWM 陰影、四邊縮放與 Windows 11 圓角。
//! 這裡只用 DWM 的圓角與邊框顏色屬性（不改材質，不用 Mica／Acrylic／透明視窗）：
//! 明確要求圓角，邊框線改成和 App 分隔線同色系，深淺色跟著外觀切換。Windows 10 沒有這兩個屬性，呼叫失敗就略過。
//!
//! 啟動時視窗先不顯示（`visible: false`）：先依設定的外觀把底色設好，前端第一次畫完後呼叫 `window_show`
//! 才顯示（已是最大化狀態），避免閃小視窗、白底或錯色標題列；前端出錯時 `FALLBACK` 後照樣顯示。

use tauri::{Manager, WebviewWindow};

/// 前端沒呼叫 `window_show` 時，最多等這麼久就直接顯示，避免視窗永遠不出現。
pub const FALLBACK: std::time::Duration = std::time::Duration::from_secs(4);

/// 和 styles.css 的 --bg 相同：啟動畫面與內容區的底色。
const BG_LIGHT: (u8, u8, u8) = (0xf4, 0xf3, 0xf8);
const BG_DARK: (u8, u8, u8) = (0x17, 0x19, 0x25);
/// 視窗邊框線：亮色比 --line 稍深一點，才看得出視窗邊界；暗色用 --line。
#[cfg(windows)]
const BORDER_LIGHT: (u8, u8, u8) = (0xd2, 0xd0, 0xde);
#[cfg(windows)]
const BORDER_DARK: (u8, u8, u8) = (0x34, 0x37, 0x4f);

/// 設定裡的外觀（"system" | "light" | "dark"）＋系統深淺色 → 是否用暗色。
pub fn resolve_dark(pref: Option<&str>, system_dark: bool) -> bool {
    match pref {
        Some("dark") => true,
        Some("light") => false,
        _ => system_dark,
    }
}

/// 從存在 SQLite 的設定 JSON 讀外觀。
pub fn theme_pref(settings_json: Option<&str>) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(settings_json?).ok()?;
    v.get("theme")?.as_str().map(str::to_string)
}

/// 平台專屬的 WebView 初始化設定（Linux WebKitGTK 允許語音自動播放，對應 Windows 的啟動參數）。
pub fn configure_webview(window: &WebviewWindow) {
    #[cfg(target_os = "linux")]
    {
        if let Err(err) = window.with_webview(|pw| {
            use webkit2gtk::{SettingsExt, WebViewExt};
            if let Some(settings) = pw.inner().settings() {
                settings.set_media_playback_requires_user_gesture(false);
            }
        }) {
            crate::debuglog::log(&format!("configure_webview error {err}"));
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = window;
}

/// 套用底色、DWM 圓角與邊框顏色。
pub fn apply(window: &WebviewWindow, dark: bool) {
    let (r, g, b) = if dark { BG_DARK } else { BG_LIGHT };
    let _ = window.set_background_color(Some(tauri::window::Color(r, g, b, 255)));
    #[cfg(windows)]
    dwm(window, dark);
}

#[cfg(windows)]
fn dwm(window: &WebviewWindow, dark: bool) {
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
    };
    let Ok(hwnd) = window.hwnd() else { return };
    let (r, g, b) = if dark { BORDER_DARK } else { BORDER_LIGHT };
    // COLORREF：0x00BBGGRR
    let color: u32 = (r as u32) | ((g as u32) << 8) | ((b as u32) << 16);
    let corner = DWMWCP_ROUND;
    unsafe {
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &corner as *const _ as *const _,
            std::mem::size_of_val(&corner) as u32,
        );
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            &color as *const _ as *const _,
            std::mem::size_of::<u32>() as u32,
        );
    }
}

/// 顯示主視窗並取得焦點（啟動時用；已顯示就不動）。
pub fn show(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if !w.is_visible().unwrap_or(true) {
            let _ = w.show();
            let _ = w.set_focus();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_resolution() {
        assert!(resolve_dark(Some("dark"), false));
        assert!(!resolve_dark(Some("light"), true));
        assert!(resolve_dark(Some("system"), true));
        assert!(!resolve_dark(None, false));
        assert_eq!(theme_pref(Some(r#"{"theme":"dark","x":1}"#)).as_deref(), Some("dark"));
        assert_eq!(theme_pref(Some("not json")), None);
        assert_eq!(theme_pref(None), None);
    }
}
