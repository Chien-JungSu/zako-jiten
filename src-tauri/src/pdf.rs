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

#[cfg(target_os = "linux")]
pub async fn print_to_pdf(webview: &tauri::Webview, path: PathBuf) -> Result<(), String> {
    use std::cell::RefCell;
    use std::ffi::{c_void, CStr};
    use std::panic::{catch_unwind, AssertUnwindSafe};
    use std::rc::Rc;
    use std::sync::{Arc, Mutex};
    use gio::prelude::FileExt;
    use webkit2gtk::{PrintOperationExt, SettingsExt, WebViewExt};

    #[repr(C)]
    struct GtkPrinter {
        _private: [u8; 0],
    }

    #[link(name = "gtk-3")]
    unsafe extern "C" {
        fn gtk_enumerate_printers(
            func: Option<unsafe extern "C" fn(*mut GtkPrinter, *mut c_void) -> glib::ffi::gboolean>,
            data: *mut c_void,
            destroy: Option<unsafe extern "C" fn(*mut c_void)>,
            wait: glib::ffi::gboolean,
        );
        fn gtk_printer_get_backend(printer: *mut GtkPrinter) -> *mut c_void;
        fn gtk_printer_get_name(printer: *mut GtkPrinter) -> *const std::ffi::c_char;
    }

    struct PrinterLookup {
        found: Option<String>,
        done: Option<Box<dyn FnOnce(Option<String>)>>,
    }

    unsafe extern "C" fn on_printer(printer: *mut GtkPrinter, data: *mut c_void) -> glib::ffi::gboolean {
        if printer.is_null() || data.is_null() {
            return glib::ffi::GFALSE;
        }
        catch_unwind(AssertUnwindSafe(|| {
            let state = unsafe { &mut *(data as *mut PrinterLookup) };
            if state.found.is_some() {
                return glib::ffi::GTRUE;
            }
            let backend = unsafe { gtk_printer_get_backend(printer) };
            if backend.is_null() {
                return glib::ffi::GFALSE;
            }
            let type_name = unsafe {
                glib::gobject_ffi::g_type_name_from_instance(backend as *mut glib::gobject_ffi::GTypeInstance)
            };
            if type_name.is_null() {
                return glib::ffi::GFALSE;
            }
            let is_file_backend = unsafe { CStr::from_ptr(type_name) }.to_bytes() == b"GtkPrintBackendFile";
            if !is_file_backend {
                return glib::ffi::GFALSE;
            }
            let name_ptr = unsafe { gtk_printer_get_name(printer) };
            if !name_ptr.is_null() {
                let name = unsafe { CStr::from_ptr(name_ptr) }.to_string_lossy().into_owned();
                if !name.is_empty() {
                    state.found = Some(name);
                    return glib::ffi::GTRUE;
                }
            }
            glib::ffi::GFALSE
        }))
        .unwrap_or(glib::ffi::GFALSE)
    }

    unsafe extern "C" fn on_destroy(data: *mut c_void) {
        if data.is_null() {
            return;
        }
        let _ = catch_unwind(AssertUnwindSafe(|| {
            let mut state = unsafe { Box::from_raw(data as *mut PrinterLookup) };
            if let Some(done) = state.done.take() {
                let found = state.found.take();
                glib::idle_add_local_once(move || done(found));
            }
        }));
    }

    fn find_file_printer(done: impl FnOnce(Option<String>) + 'static) {
        let raw = Box::into_raw(Box::new(PrinterLookup {
            found: None,
            done: Some(Box::new(done)),
        }));
        unsafe {
            // wait = FALSE 避免在 WebKitGTK 事件迴圈中巢狀跑 GTK main loop；
            // 找到 GtkPrintBackendFile 會立刻回傳 TRUE 停止列舉並觸發 on_destroy。
            gtk_enumerate_printers(Some(on_printer), raw as *mut c_void, Some(on_destroy), glib::ffi::GFALSE);
        }
    }

    fn send_pdf(tx: &Arc<Mutex<Option<tokio::sync::oneshot::Sender<Result<(), String>>>>>, r: Result<(), String>) {
        if let Some(t) = tx.lock().ok().and_then(|mut g| g.take()) {
            let _ = t.send(r);
        }
    }

    let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
    let tx = Arc::new(Mutex::new(Some(tx)));

    let tx_cb = tx.clone();
    webview
        .with_webview(move |pw| {
            let wv = pw.inner();
            if let Some(ws) = wv.settings() {
                ws.set_print_backgrounds(true);
            }
            find_file_printer(move |printer_name| {
                let settings = gtk::PrintSettings::new();
                // 非英文語系（如繁中「列印到檔案」）必須使用 GtkPrintBackendFile 回報的本地化名稱
                settings.set_printer(printer_name.as_deref().unwrap_or("Print to File"));
                settings.set(gtk::PRINT_SETTINGS_OUTPUT_FILE_FORMAT.as_str(), Some("pdf"));
                let uri = gio::File::for_path(&path).uri();
                settings.set(gtk::PRINT_SETTINGS_OUTPUT_URI.as_str(), Some(uri.as_str()));

                let paper = gtk::PaperSize::new(Some(gtk::PAPER_NAME_A4.as_str()));
                let page_setup = gtk::PageSetup::new();
                page_setup.set_paper_size(&paper);
                page_setup.set_orientation(gtk::PageOrientation::Portrait);
                page_setup.set_top_margin(0.0, gtk::Unit::Inch);
                page_setup.set_bottom_margin(0.0, gtk::Unit::Inch);
                page_setup.set_left_margin(0.0, gtk::Unit::Inch);
                page_setup.set_right_margin(0.0, gtk::Unit::Inch);

                let op = webkit2gtk::PrintOperation::new(&wv);
                op.set_print_settings(&settings);
                op.set_page_setup(&page_setup);

                // 持有 op 直到 finished／failed（或逾時）才釋放，避免非同步列印期間提早 drop
                let op_keep = Rc::new(RefCell::new(Some(op.clone())));
                let op_fin = op_keep.clone();
                let tx_fin = tx_cb.clone();
                op.connect_finished(move |_| {
                    op_fin.borrow_mut().take();
                    send_pdf(&tx_fin, Ok(()));
                });

                let op_fail = op_keep.clone();
                let tx_fail = tx_cb.clone();
                op.connect_failed(move |_, err| {
                    op_fail.borrow_mut().take();
                    let msg = format!("PDF 產生失敗（{err}）");
                    crate::debuglog::log(&format!("pdf error {msg}"));
                    send_pdf(&tx_fail, Err(msg));
                });

                let op_timeout = op_keep.clone();
                glib::timeout_add_seconds_local_once(60, move || {
                    op_timeout.borrow_mut().take();
                });

                op.print();
            });
        })
        .map_err(|x| x.to_string())?;

    match tokio::time::timeout(std::time::Duration::from_secs(60), rx).await {
        Ok(Ok(r)) => r,
        Ok(Err(_)) => Err("PDF 產生失敗（WebKitGTK 沒有回應）".into()),
        Err(_) => Err("PDF 產生逾時".into()),
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
pub async fn print_to_pdf(_webview: &tauri::Webview, _path: PathBuf) -> Result<(), String> {
    Err("匯出 PDF 目前只支援 Windows 與 Linux".into())
}

