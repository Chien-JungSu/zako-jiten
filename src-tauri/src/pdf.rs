//! 歌詞匯出 PDF（使用者 2026-12-15 要求）：用 WebView2 內建的 PrintToPdf 把目前畫面的「列印版面」
//! （前端 `@media print`，只顯示歌詞匯出用的版面）直接存成 PDF，不跳列印對話框。
//! 分頁由 Chromium 的列印排版處理：前端每一句「日文＋中文」設 `break-inside: avoid`，盡量不拆到兩頁。

use std::path::PathBuf;

#[cfg(windows)]
pub async fn print_to_pdf(webview: &tauri::Webview, path: PathBuf) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Environment6, ICoreWebView2_7};
    use webview2_com::PrintToPdfCompletedHandler;
    use windows::core::{Interface, HSTRING};

    let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
    let tx = std::sync::Arc::new(std::sync::Mutex::new(Some(tx)));
    let send = move |tx: &std::sync::Arc<std::sync::Mutex<Option<tokio::sync::oneshot::Sender<Result<(), String>>>>>, r: Result<(), String>| {
        if let Some(t) = tx.lock().ok().and_then(|mut g| g.take()) {
            let _ = t.send(r);
        }
    };
    webview
        .with_webview(move |pw| {
            let run = || -> Result<(), String> {
                unsafe {
                    let core = pw.controller().CoreWebView2().map_err(|x| x.to_string())?;
                    let core7: ICoreWebView2_7 = core.cast().map_err(|_| "WebView2 版本太舊，不支援匯出 PDF，請更新 Microsoft Edge WebView2".to_string())?;
                    let env6: ICoreWebView2Environment6 =
                        pw.environment().cast().map_err(|_| "WebView2 版本太舊，不支援匯出 PDF".to_string())?;
                    let s = env6.CreatePrintSettings().map_err(|x| x.to_string())?;
                    // A4 直式。紙張邊界設 0，留白改由前端 CSS 的 padding（box-decoration-break: clone，每頁都留），
                    // 這樣暗色 PDF 的整頁（含四周）都是深色底；不印瀏覽器的頁首頁尾（網址、日期），要印背景色
                    let _ = s.SetPageWidth(8.27);
                    let _ = s.SetPageHeight(11.69);
                    let _ = s.SetMarginTop(0.0);
                    let _ = s.SetMarginBottom(0.0);
                    let _ = s.SetMarginLeft(0.0);
                    let _ = s.SetMarginRight(0.0);
                    let _ = s.SetShouldPrintBackgrounds(true);
                    let _ = s.SetShouldPrintHeaderAndFooter(false);
                    let tx2 = tx.clone();
                    let handler = PrintToPdfCompletedHandler::create(Box::new(move |hr, ok| {
                        let r = if hr.is_ok() && ok { Ok(()) } else { Err(format!("PDF 產生失敗（{hr:?}）")) };
                        send(&tx2, r);
                        Ok(())
                    }));
                    let p = HSTRING::from(path.as_os_str());
                    core7.PrintToPdf(&p, &s, &handler).map_err(|x| x.to_string())
                }
            };
            if let Err(err) = run() {
                // 呼叫失敗時 handler 不會被叫到：直接回報錯誤
                crate::debuglog::log(&format!("pdf error {err}"));
                send(&tx, Err(err));
            }
        })
        .map_err(|x| x.to_string())?;
    match tokio::time::timeout(std::time::Duration::from_secs(60), rx).await {
        Ok(Ok(r)) => r,
        Ok(Err(_)) => Err("PDF 產生失敗（WebView2 沒有回應）".into()),
        Err(_) => Err("PDF 產生逾時".into()),
    }
}

#[cfg(not(windows))]
pub async fn print_to_pdf(_webview: &tauri::Webview, _path: PathBuf) -> Result<(), String> {
    Err("匯出 PDF 目前只支援 Windows".into())
}
