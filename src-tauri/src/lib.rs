mod ai;
mod accent;
mod debuglog;
mod proctree;
mod errmsg;
mod export;
mod frame;
mod cleanup;
mod cli;
mod engine;
#[cfg(windows)]
mod enginejob;
mod jlpt;
mod morph;
mod music;
mod pdf;
mod secrets;
mod store;
mod tts;
mod updater;
mod websearch;
mod ytplayer;

use ai::{ChatRequest, Provider};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Mutex;
use store::{Entry, Store};
use tauri::{Emitter, Manager, State};

struct AppState {
    store: Mutex<Store>,
    tasks: Mutex<HashMap<String, tauri::async_runtime::JoinHandle<()>>>,
}

type R<T> = Result<T, String>;

fn e<E: std::fmt::Display>(err: E) -> String {
    err.to_string()
}

// ---------- API key ----------

#[tauri::command]
fn api_key_set(provider: Provider, key: String) -> R<()> {
    secrets::set(provider.key_name(), &key)
}

#[tauri::command]
fn api_key_status() -> R<HashMap<String, bool>> {
    let mut m = HashMap::new();
    for p in [Provider::Anthropic, Provider::Openai, Provider::Gemini, Provider::Deepseek] {
        m.insert(p.key_name().to_string(), secrets::get(p.key_name())?.is_some());
    }
    Ok(m)
}

#[tauri::command]
fn api_key_delete(provider: Provider) -> R<()> {
    secrets::delete(provider.key_name())
}

/// 外接搜尋（Tavily）的 API key，同樣存在 Windows 認證管理員。
#[tauri::command]
fn search_key_set(key: String) -> R<()> {
    secrets::set("tavily", &key)
}

#[tauri::command]
fn search_key_status() -> R<bool> {
    Ok(secrets::get("tavily")?.is_some())
}

#[tauri::command]
fn search_key_delete() -> R<()> {
    secrets::delete("tavily")
}

fn key_for(p: Provider) -> R<String> {
    secrets::get(p.key_name())?.ok_or_else(|| "尚未設定這個供應商的 API key，請到「設定」填入。".into())
}

#[tauri::command]
async fn ai_list_models(app: tauri::AppHandle, provider: Provider) -> R<Vec<String>> {
    if provider == Provider::AgyCli {
        return Ok(cli::agy_models(&cli_work_dir(&app)).await);
    }
    if provider.is_cli() {
        return Ok(cli::models(provider));
    }
    let key = key_for(provider)?;
    ai::list_models(provider, &key).await.map_err(|e| errmsg::explain(provider, "", &e))
}

// ---------- AI 串流 ----------

#[derive(Clone, Serialize)]
struct Delta {
    id: String,
    text: String,
}

#[derive(Clone, Serialize)]
struct UsageEvent {
    id: String,
    usage: ai::Usage,
}

#[derive(Clone, Serialize)]
struct Done {
    id: String,
    text: String,
    error: Option<String>,
}

/// 開始一次串流生成；文字以 `ai-delta` 事件逐段送到前端，結束送 `ai-done`。
#[tauri::command]
fn ai_stream(app: tauri::AppHandle, state: State<AppState>, id: String, req: ChatRequest) -> R<()> {
    let key = if req.provider.is_cli() { String::new() } else { key_for(req.provider)? };
    let work = cli_work_dir(&app);
    let app2 = app.clone();
    let id2 = id.clone();
    // 先鎖住再開始：很快就失敗的工作（例如找不到 CLI）才不會在登記前就結束，留下清不掉的紀錄
    let mut tasks = state.tasks.lock().unwrap();
    let handle = tauri::async_runtime::spawn(async move {
        let search_key = if req.search { secrets::get("tavily").ok().flatten() } else { None };
        let (req_provider, req_model) = (req.provider, req.model.clone());
        let (req_label, req_max) = (req.label.clone().unwrap_or_else(|| "-".into()), req.max_tokens);
        // 等待時間：送出到第一個字、到完成（毫秒），寫進 debug.log 供量測
        let t0 = std::time::Instant::now();
        let first_ms = std::sync::atomic::AtomicU64::new(u64::MAX);
        let on_event = |ev: ai::Event| match ev {
            ai::Event::Text(t) => {
                if first_ms.load(std::sync::atomic::Ordering::Relaxed) == u64::MAX {
                    first_ms.store(t0.elapsed().as_millis() as u64, std::sync::atomic::Ordering::Relaxed);
                }
                let _ = app2.emit("ai-delta", Delta { id: id2.clone(), text: t.to_string() });
            }
            ai::Event::Search(q) => {
                debuglog::log(&format!("search[{:?} {}] {q}", req_provider, req_model));
                let _ = app2.emit("ai-search", Delta { id: id2.clone(), text: q.to_string() });
            }
            ai::Event::Usage(u) => {
                // 只記數字，不記內容；前端用來統計各功能的平均用量、提示截斷
                debuglog::log(&format!(
                    "usage[{} {:?} {}] in={} out={} think={} max={}{}",
                    req_label, req_provider, req_model, u.input, u.output, u.thinking, req_max,
                    if u.truncated { " 截斷" } else { "" }
                ));
                let _ = app2.emit("ai-usage", UsageEvent { id: id2.clone(), usage: u });
            }
        };
        let result = if req.provider.is_cli() {
            cli::stream(&req, &work, on_event).await
        } else {
            ai::stream_chat(&req, &key, search_key, on_event).await
        };
        let total = t0.elapsed().as_millis() as u64;
        let first = first_ms.load(std::sync::atomic::Ordering::Relaxed);
        debuglog::log(&format!(
            "time[{} {:?} {}] first={}ms total={}ms{}",
            req_label, req_provider, req_model,
            if first == u64::MAX { total } else { first }, total,
            if result.is_err() { " 失敗" } else { "" }
        ));
        let done = match result {
            Ok(text) => Done { id: id2.clone(), text, error: None },
            Err(err) => {
                // CLI 的錯誤在 cli.rs 已轉成中文；API 的在這裡轉
                let msg = if req_provider.is_cli() { err } else { errmsg::explain(req_provider, &req_model, &err) };
                debuglog::log(&format!("error[{} {:?} {}] {}", req_label, req_provider, req_model, msg.replace('\n', " ")));
                Done { id: id2.clone(), text: String::new(), error: Some(msg) }
            }
        };
        let _ = app2.emit("ai-done", done);
        if let Some(st) = app2.try_state::<AppState>() {
            st.tasks.lock().unwrap().remove(&id2);
        }
    });
    tasks.insert(id, handle);
    Ok(())
}

/// 本機 CLI 執行時的工作資料夾（空資料夾，避免 CLI 讀到其他專案的設定）。
fn cli_work_dir(app: &tauri::AppHandle) -> std::path::PathBuf {
    app.path().app_cache_dir().unwrap_or_else(|_| std::env::temp_dir()).join("cli-work")
}

/// 設定頁「快速安裝」：開 PowerShell 視窗執行該 CLI 的官方安裝指令（前端先請使用者確認）。
#[tauri::command]
fn ai_cli_install(provider: Provider) -> R<()> {
    cli::open_installer(provider)
}

/// 設定頁：各本機 CLI 是否找得到、版本。
#[tauri::command]
async fn ai_cli_status(app: tauri::AppHandle) -> R<Vec<cli::CliStatus>> {
    let work = cli_work_dir(&app);
    let _ = std::fs::create_dir_all(&work);
    Ok(cli::status(&work).await)
}

// ---------- 清除（測試用） ----------

/// 依選項清除資料（設定頁「資料」）。朗讀音檔在 app cache，這裡處理。
#[tauri::command(async)]
fn data_clear(app: tauri::AppHandle, state: State<AppState>, options: store::ClearOptions) -> R<store::Cleared> {
    let mut r = state.store.lock().unwrap().clear(&options).map_err(e)?;
    if options.audio {
        if let Ok(dir) = app.path().app_cache_dir() {
            let tts = dir.join("tts");
            // 正在播放的音檔可能刪不掉：資料庫已經清好了，略過刪不掉的檔案，回報實際刪掉的數量
            let before = count_files(&tts);
            remove_files(&tts);
            r.audio_files = before - count_files(&tts).min(before);
        }
    }
    Ok(r)
}

/// 設定頁「資料」（async：不在主執行緒跑，資料多時視窗才不會卡住）：各清除項目佔用的空間。
#[tauri::command(async)]
fn data_sizes(app: tauri::AppHandle, state: State<AppState>) -> R<store::DataSizes> {
    let mut s = state.store.lock().unwrap().sizes().map_err(e)?;
    if let Ok(dir) = app.path().app_cache_dir() {
        let (bytes, count) = dir_size(&dir.join("tts"));
        s.audio = store::DataSize { bytes, count };
    }
    // 資料庫所在磁碟的可用空間
    if let Ok(dir) = app.path().app_data_dir() {
        s.free = fs4::available_space(&dir).ok();
    }
    Ok(s)
}

fn attach_dict_accents(entries: &mut [store::ExportEntry]) {
    for entry in entries {
        if entry.kind != "word" {
            continue;
        }
        let hw = entry.core.get("headword").and_then(|v| v.as_str()).unwrap_or("");
        let rd = entry.core.get("reading").and_then(|v| v.as_str()).unwrap_or("");
        let pos = entry.core.get("pos").and_then(|v| v.as_str()).unwrap_or("");
        if !hw.is_empty() && !rd.is_empty() {
            entry.dict_accent = accent::lookup(hw, rd, pos);
        }
    }
}

/// 設定頁「資料」：依選項讀取完整匯出快照（單字補上重音辭典結果供外部格式使用）。
#[tauri::command(async)]
fn data_export_snapshot(state: State<AppState>, options: store::ExportSnapshotOptions) -> R<store::ExportSnapshot> {
    let mut snap = state.store.lock().unwrap().export_snapshot(&options).map_err(e)?;
    attach_dict_accents(&mut snap.favorites);
    attach_dict_accents(&mut snap.history);
    Ok(snap)
}

/// 設定頁「資料」：把前端組好的匯出檔案存進「下載」（單檔直存、多檔自動包成 .zip）。
#[tauri::command(async)]
fn data_export_save(app: tauri::AppHandle, request: export::ExportSaveRequest) -> R<export::ExportSaved> {
    let dir = download_dir(&app)?;
    export::save_to_dir(&dir, request)
}

/// 資料夾內所有檔案的總大小與檔案數。
fn dir_size(dir: &std::path::Path) -> (u64, u64) {
    std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten().fold((0, 0), |(b, n), f| {
                let p = f.path();
                if p.is_dir() {
                    let (b2, n2) = dir_size(&p);
                    (b + b2, n + n2)
                } else {
                    (b + f.metadata().map(|m| m.len()).unwrap_or(0), n + 1)
                }
            })
        })
        .unwrap_or((0, 0))
}

/// 逐一刪除資料夾內容，刪不掉的略過。
fn remove_files(dir: &std::path::Path) {
    for f in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let p = f.path();
        if p.is_dir() {
            remove_files(&p);
        } else {
            let _ = std::fs::remove_file(&p);
        }
    }
    let _ = std::fs::remove_dir(dir);
}

fn count_files(dir: &std::path::Path) -> usize {
    std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten()
                .map(|f| if f.path().is_dir() { count_files(&f.path()) } else { 1 })
                .sum()
        })
        .unwrap_or(0)
}

// ---------- 對話 ----------

#[tauri::command]
fn chat_list(state: State<AppState>) -> R<Vec<store::Chat>> {
    state.store.lock().unwrap().chat_list().map_err(e)
}

#[tauri::command]
fn chat_get(state: State<AppState>, id: i64) -> R<Option<store::Chat>> {
    state.store.lock().unwrap().chat_get(id).map_err(e)
}

#[tauri::command]
fn chat_for_entry(state: State<AppState>, entry_id: i64) -> R<Option<store::Chat>> {
    state.store.lock().unwrap().chat_for_entry(entry_id).map_err(e)
}

#[tauri::command]
fn chat_save(state: State<AppState>, chat: store::Chat) -> R<i64> {
    state.store.lock().unwrap().chat_save(&chat).map_err(e)
}

/// 分享圖片存到「下載」資料夾（同名就加 (2)、(3)…），回傳完整路徑。
/// 圖片以原始位元組傳來（不經 JSON），檔名放在 x-name 標頭（URL 編碼）。
#[tauri::command]
fn share_image_save(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> R<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("圖片資料格式不對".into());
    };
    if !bytes.starts_with(b"\x89PNG") {
        return Err("圖片資料格式不對".into());
    }
    let raw = request
        .headers()
        .get("x-name")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("ZAKO辞典");
    let name = share_file_stem(&percent_decode(raw));
    let path = download_path(&app, &name, "png")?;
    std::fs::write(&path, bytes).map_err(|x| format!("存檔失敗：{x}"))?;
    Ok(path.to_string_lossy().into_owned())
}

/// 分享圖片直接寫進系統剪貼簿（Linux WebKitGTK 不保證支援 ClipboardItem image/png）。
#[tauri::command]
async fn share_image_copy(window: tauri::WebviewWindow, request: tauri::ipc::Request<'_>) -> R<()> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("圖片資料格式不對".into());
    };
    if !bytes.starts_with(b"\x89PNG") {
        return Err("圖片資料格式不對".into());
    }
    #[cfg(target_os = "linux")]
    {
        let bytes = bytes.to_vec();
        let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
        window
            .with_webview(move |_pw| {
                let run = || -> Result<(), String> {
                    use gdk_pixbuf::prelude::PixbufLoaderExt;
                    let loader = gdk_pixbuf::PixbufLoader::with_mime_type("image/png")
                        .map_err(|x| format!("無法建立圖片解碼器：{x}"))?;
                    loader.write(&bytes).map_err(|x| format!("無法讀取 PNG 圖片：{x}"))?;
                    loader.close().map_err(|x| format!("PNG 圖片解碼失敗：{x}"))?;
                    let pixbuf = loader.pixbuf().ok_or_else(|| "PNG 圖片解碼失敗".to_string())?;
                    let clipboard = gtk::Clipboard::get(&gdk::SELECTION_CLIPBOARD);
                    clipboard.set_image(&pixbuf);
                    clipboard.store();
                    Ok(())
                };
                let _ = tx.send(run());
            })
            .map_err(|x| x.to_string())?;
        match tokio::time::timeout(std::time::Duration::from_secs(10), rx).await {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => Err("複製圖片失敗（視窗沒有回應）".into()),
            Err(_) => Err("複製圖片逾時".into()),
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window;
        Err("unsupported".into())
    }
}

/// 「下載」資料夾（找不到改「圖片」「文件」）。
fn download_dir(app: &tauri::AppHandle) -> R<std::path::PathBuf> {
    app.path()
        .download_dir()
        .or_else(|_| app.path().picture_dir())
        .or_else(|_| app.path().document_dir())
        .map_err(|_| "找不到「下載」資料夾".to_string())
}

/// 「下載」資料夾（找不到改「圖片」「文件」）裡不重複的檔名：同名加 (2)、(3)…
fn download_path(app: &tauri::AppHandle, name: &str, ext: &str) -> R<std::path::PathBuf> {
    let dir = download_dir(app)?;
    export::unique_path_in_dir(&dir, name, ext)
}

/// 歌詞匯出 PDF：前端先切到列印版面，這裡把目前畫面印成 PDF 存到「下載」。
#[tauri::command]
async fn lyrics_pdf_save(app: tauri::AppHandle, webview: tauri::Webview, name: String) -> R<String> {
    let path = download_path(&app, &share_file_stem(&name), "pdf")?;
    pdf::print_to_pdf(&webview, path.clone()).await?;
    if !path.exists() {
        return Err("PDF 沒有存成功".into());
    }
    Ok(path.to_string_lossy().into_owned())
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Some(v) = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 檔名去掉 Windows 不允許的字元與控制字元，最多 60 字。
fn share_file_stem(s: &str) -> String {
    let t: String = s
        .chars()
        .map(|c| if c.is_control() || "\\/:*?\"<>|".contains(c) { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let t: String = t.trim_matches(|c| c == '.' || c == ' ').chars().take(60).collect();
    if t.is_empty() { "ZAKO辞典".into() } else { t }
}

#[tauri::command]
fn chat_pin(state: State<AppState>, id: i64, pinned: bool) -> R<()> {
    state.store.lock().unwrap().chat_pin(id, pinned).map_err(e)
}

#[tauri::command]
fn chat_all(state: State<AppState>) -> R<Vec<store::Chat>> {
    state.store.lock().unwrap().chat_all().map_err(e)
}

#[tauri::command]
fn chat_rename(state: State<AppState>, id: i64, title: String) -> R<()> {
    let t = title.trim();
    if t.is_empty() {
        return Err("名稱不能是空的".into());
    }
    let t: String = t.chars().take(80).collect();
    state.store.lock().unwrap().chat_rename(id, &t).map_err(e)
}

#[tauri::command]
fn chat_delete(state: State<AppState>, id: i64) -> R<()> {
    state.store.lock().unwrap().chat_delete(id).map_err(e)
}

#[tauri::command]
fn grammar_toggle(state: State<AppState>, item: store::Grammar, to: Option<bool>) -> R<bool> {
    state.store.lock().unwrap().grammar_toggle(&item, to).map_err(e)
}

#[tauri::command]
fn grammar_fill_example(
    state: State<AppState>,
    pattern: String,
    ja: String,
    reading: String,
    zh: String,
    tokens: serde_json::Value,
) -> R<bool> {
    state.store.lock().unwrap().grammar_fill_example(&pattern, &ja, &reading, &zh, &tokens).map_err(e)
}

#[tauri::command]
fn grammar_saved(state: State<AppState>, patterns: Vec<String>) -> R<Vec<bool>> {
    state.store.lock().unwrap().grammar_saved(&patterns).map_err(e)
}

#[tauri::command]
fn grammar_list(state: State<AppState>) -> R<Vec<store::Grammar>> {
    state.store.lock().unwrap().grammar_list().map_err(e)
}

#[tauri::command]
fn grammar_delete(state: State<AppState>, id: i64) -> R<()> {
    state.store.lock().unwrap().grammar_delete(id).map_err(e)
}

#[tauri::command]
fn ai_cancel(state: State<AppState>, id: String) {
    if let Some(h) = state.tasks.lock().unwrap().remove(&id) {
        h.abort();
    }
}

// ---------- 歌詞與試聽 ----------

/// 歌詞模式：向 LRCLIB 取完整歌詞（查不到回傳 None）。
#[tauri::command]
async fn lyrics_get(track: String, artist: String) -> R<Option<music::Lyrics>> {
    let r = music::lyrics(&track, &artist).await;
    debuglog::log(&format!(
        "lyrics[{track} / {artist}] {}",
        match &r {
            Ok(Some(l)) => format!("LRCLIB #{} {} / {} [{:?} {}]", l.id, l.track, l.artist, l.script, l.from),
            Ok(None) => "查無".into(),
            Err(e) => e.clone(),
        }
    ));
    r
}

/// 歌詞卡的試聽：iTunes Search API 的 30 秒試聽（只串流，不存檔）。
#[tauri::command]
async fn music_preview(track: String, artist: String) -> R<Option<music::Preview>> {
    music::preview(&track, &artist).await
}

/// 提速：不經 AI，用使用者輸入直接向 LRCLIB 搜尋，歌名對得上才回傳。
#[tauri::command]
async fn lyrics_quick(inputs: Vec<String>) -> R<Option<music::Lyrics>> {
    let r = music::quick(&inputs).await;
    debuglog::log(&format!(
        "lyrics-quick[{}] {}",
        inputs.join(" | "),
        match &r {
            Ok(Some(l)) => format!("LRCLIB #{} {} / {} [{:?} {}]", l.id, l.track, l.artist, l.script, l.from),
            Ok(None) => "查無".into(),
            Err(e) => e.clone(),
        }
    ));
    r
}

/// 歌詞的時間軸（YouTube 跟唱用）：這首歌在 LRCLIB 上的同步歌詞，前端挑和目前歌詞對得上的。
#[tauri::command]
async fn lyrics_timelines(id: i64, track: String, artist: String, duration: f64) -> R<Vec<music::Timeline>> {
    let r = music::timelines(id, &track, &artist, duration).await;
    debuglog::log(&format!("lyrics-timelines[{track} / {artist}] {}", match &r { Ok(v) => format!("{} 份", v.len()), Err(e) => e.clone() }));
    r
}

/// YouTube 播放器外框頁的網址（ytplayer.rs）。
#[tauri::command]
fn yt_player_url(app: tauri::AppHandle, app_referer: bool) -> R<String> {
    ytplayer::url(&app.config().identifier, app_referer)
}

/// 歌詞文字系統（ja／mixed／romaji／other）：打開舊歌詞條目時檢查是不是羅馬拼音版。
#[tauri::command]
fn lyrics_script(text: String) -> music::Script {
    music::classify(&text)
}

/// 用 iTunes 找正式歌名與演唱者（輸入要對得上）。
#[tauri::command]
async fn music_identify(input: String) -> R<Option<music::Track>> {
    music::identify(&input).await
}

/// 本機形態素解析（歌詞振假名與分詞）；辭典不能用時回傳 null。
#[tauri::command]
async fn morph_tokenize(lines: Vec<String>) -> Option<Vec<Vec<morph::Tok>>> {
    morph::tokenize(&lines).await
}

#[derive(serde::Serialize)]
struct WordLocal {
    reading: Option<String>,
    accent: Option<i32>,
    pos: Option<String>,
    jlpt: Option<String>,
}

/// 小字卡的本機骨架（使用者 2026-12-15 規格 D）：讀音、重音（Kanjium）、詞性（形態素解析）、JLPT 等級。查不到的欄位是 null。
#[tauri::command]
async fn word_local(word: String, reading: Option<String>) -> WordLocal {
    let word = word.trim().to_string();
    let parsed = morph::word_pos(&word).await;
    let reading = reading
        .map(|r| accent::hira(&r).replace(char::is_whitespace, ""))
        .filter(|r| !r.is_empty())
        .or_else(|| accent::unique_reading(&word))
        .or_else(|| parsed.as_ref().map(|(_, r)| r.clone()).filter(|r| !r.is_empty()));
    let pos = parsed.map(|(p, _)| p);
    let accent = reading.as_deref().and_then(|r| accent::lookup(&word, r, pos.as_deref().unwrap_or("")));
    let jlpt = jlpt::level(&word, reading.as_deref().unwrap_or("")).map(str::to_string);
    WordLocal { reading, accent, pos, jlpt }
}

/// 歌詞條目在背景補上中文歌名與介紹（核心其他欄位不動）。
#[tauri::command]
fn entry_update_core(state: State<AppState>, id: i64, summary: String, core: serde_json::Value) -> R<()> {
    state.store.lock().unwrap().update_core(id, &summary, &core).map_err(e)
}

// ---------- 詞條 ----------

#[tauri::command]
fn entry_find(state: State<AppState>, query: String) -> R<Option<Entry>> {
    state.store.lock().unwrap().find(&query).map_err(e)
}

#[tauri::command]
fn entry_get(state: State<AppState>, id: i64) -> R<Option<Entry>> {
    state.store.lock().unwrap().get(id).map_err(e)
}

#[tauri::command]
fn entry_save_core(
    state: State<AppState>,
    key: String,
    kind: String,
    title: String,
    summary: String,
    core: serde_json::Value,
    aliases: Vec<String>,
) -> R<Entry> {
    state
        .store
        .lock()
        .unwrap()
        .save_core(&key, &kind, &title, &summary, &core, &aliases)
        .map_err(e)
}

#[tauri::command]
fn entry_save_detail(state: State<AppState>, id: i64, detail: String) -> R<()> {
    state.store.lock().unwrap().save_detail(id, &detail).map_err(e)
}

#[tauri::command]
fn entry_touch(state: State<AppState>, id: i64) -> R<()> {
    state.store.lock().unwrap().touch(id).map_err(e)
}

#[tauri::command]
fn entry_toggle_favorite(state: State<AppState>, id: i64, to: Option<bool>) -> R<bool> {
    state.store.lock().unwrap().toggle_favorite(id, to).map_err(e)
}

#[tauri::command]
fn entry_delete(state: State<AppState>, id: i64) -> R<()> {
    state.store.lock().unwrap().delete(id).map_err(e)
}

/// 重音辭典（Kanjium）：查得到就回傳重音核位置，查不到回傳 null。
#[tauri::command]
fn accent_lookup(word: String, reading: String, pos: Option<String>) -> Option<i32> {
    accent::lookup(&word, &reading, pos.as_deref().unwrap_or(""))
}

/// 問題回報用的診斷資訊：作業系統、架構與版本（不含任何個人資料）。
#[derive(Serialize)]
struct SysInfo {
    os: String,
    arch: String,
    os_version: String,
}

#[cfg(any(target_os = "linux", test))]
fn unquote_os_release(raw: &str) -> String {
    let s = raw.trim();
    if let Some(inner) = s.strip_prefix('"').and_then(|v| v.strip_suffix('"')) {
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars();
        while let Some(c) = chars.next() {
            if c == '\\' {
                if let Some(next) = chars.next() {
                    out.push(next);
                } else {
                    out.push('\\');
                }
            } else {
                out.push(c);
            }
        }
        out
    } else if let Some(inner) = s.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')) {
        inner.to_string()
    } else {
        s.to_string()
    }
}

#[cfg(any(target_os = "linux", test))]
fn parse_os_release(content: &str) -> String {
    let mut pretty = None;
    let mut name = None;
    let mut version_id = None;
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let val = unquote_os_release(v);
        if val.is_empty() {
            continue;
        }
        match k.trim() {
            "PRETTY_NAME" => pretty = Some(val),
            "NAME" => name = Some(val),
            "VERSION_ID" => version_id = Some(val),
            _ => {}
        }
    }
    if let Some(p) = pretty {
        return p;
    }
    match (name, version_id) {
        (Some(n), Some(v)) => format!("{n} {v}"),
        (Some(n), None) => n,
        (None, Some(v)) => v,
        (None, None) => String::new(),
    }
}

#[cfg(any(target_os = "linux", test))]
fn format_linux_os_version(os_release: Option<&str>, session_type: Option<&str>, desktop: Option<&str>) -> String {
    let base = os_release.map(parse_os_release).unwrap_or_default();
    let meta: Vec<&str> = [session_type, desktop]
        .into_iter()
        .flatten()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if meta.is_empty() {
        base
    } else if base.is_empty() {
        meta.join(" / ")
    } else {
        format!("{base} ({})", meta.join(" / "))
    }
}

/// `ver` 的輸出只取版本號：中文 Windows 印的是「[版本 10.0…]」（Big5），直接當 UTF-8 會變成亂碼。
#[cfg(any(windows, test))]
fn windows_version(ver: &str) -> String {
    let num = ver
        .split(|c: char| !(c.is_ascii_digit() || c == '.'))
        .find(|t| t.contains('.') && t.starts_with(|c: char| c.is_ascii_digit()));
    match num {
        Some(n) => format!("Microsoft Windows {n}"),
        None => ver.trim().to_string(),
    }
}

#[tauri::command]
fn sys_info() -> SysInfo {
    #[cfg(windows)]
    let os_version = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("cmd")
            .args(["/c", "ver"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map(|o| windows_version(&String::from_utf8_lossy(&o.stdout)))
            .unwrap_or_default()
    };
    #[cfg(target_os = "linux")]
    let os_version = {
        let content = std::fs::read_to_string("/etc/os-release").ok();
        let session = std::env::var("XDG_SESSION_TYPE").ok();
        let desktop = std::env::var("XDG_CURRENT_DESKTOP").ok();
        format_linux_os_version(content.as_deref(), session.as_deref(), desktop.as_deref())
    };
    #[cfg(not(any(windows, target_os = "linux")))]
    let os_version = String::new();
    SysInfo { os: std::env::consts::OS.into(), arch: std::env::consts::ARCH.into(), os_version }
}

/// 除錯記錄的最後幾行（已遮罩 key、email、使用者資料夾名稱），給使用者自行附在回報裡。
#[tauri::command]
fn debug_log_tail(lines: Option<usize>) -> String {
    debuglog::tail_masked(lines.unwrap_or(200))
}

/// 用檔案總管打開除錯記錄（debug.log）所在的資料夾。
#[tauri::command]
fn debug_log_open(app: tauri::AppHandle) -> R<String> {
    let dir = debuglog::dir().ok_or("沒有記錄資料夾")?;
    #[cfg(windows)]
    {
        let _ = app;
        let _ = std::process::Command::new("explorer").arg(&dir).spawn();
    }
    #[cfg(not(windows))]
    {
        use tauri_plugin_opener::OpenerExt;
        app.opener()
            .open_path(dir.to_string_lossy().as_ref(), None::<&str>)
            .map_err(|x| format!("無法開啟記錄資料夾：{x}"))?;
    }
    Ok(dir.display().to_string())
}

/// 內建辭典裡讀音唯一的詞（振假名備援：AI 沒給讀音時用）。
#[tauri::command]
fn dict_readings(words: Vec<String>) -> std::collections::HashMap<String, String> {
    words
        .into_iter()
        .take(500)
        .filter_map(|w| accent::unique_reading(&w).map(|r| (w, r)))
        .collect()
}

/// 內建辭典（Kanjium）裡有沒有這個日文詞。
#[tauri::command]
fn dict_has_word(word: String) -> bool {
    accent::has_word(&word)
}

/// 從「紀錄」刪除；收藏過的只移出紀錄。回傳是否真的刪除。
#[tauri::command]
fn entry_history_remove(state: State<AppState>, id: i64) -> R<bool> {
    state.store.lock().unwrap().remove_from_history(id).map_err(e)
}

#[tauri::command]
fn entry_list(state: State<AppState>, favorites: bool, lyrics: Option<bool>, limit: i64) -> R<Vec<Entry>> {
    state.store.lock().unwrap().list(favorites, lyrics.unwrap_or(false), limit).map_err(e)
}

fn store_theme(state: &AppState) -> Option<String> {
    let raw = state.store.lock().unwrap().kv_get("settings").ok().flatten();
    frame::theme_pref(raw.as_deref())
}

/// 前端第一次畫完後顯示主視窗（啟動時不閃小視窗、白底或錯色標題列）。
#[tauri::command]
fn window_show(app: tauri::AppHandle) {
    frame::show(&app);
}

/// 外觀切換時同步視窗底色與 DWM 邊框顏色（自訂標題列）。
#[tauri::command]
fn window_frame(window: tauri::WebviewWindow, dark: bool) {
    frame::apply(&window, dark);
}

#[tauri::command]
fn kv_get(state: State<AppState>, key: String) -> R<Option<String>> {
    state.store.lock().unwrap().kv_get(&key).map_err(e)
}

#[tauri::command]
fn kv_set(state: State<AppState>, key: String, value: String) -> R<()> {
    state.store.lock().unwrap().kv_set(&key, &value).map_err(e)
}

// ---------- 朗讀 ----------

#[tauri::command]
async fn tts_version(base: String) -> Option<String> {
    tts::version(&base).await
}

#[tauri::command]
async fn tts_accent(base: String, speaker: u32, kana: String) -> Option<u32> {
    tts::estimate_accent(&base, speaker, &kana).await
}

#[tauri::command]
async fn tts_speakers(base: String) -> Vec<tts::Speaker> {
    tts::speakers(&base).await
}

#[tauri::command]
async fn tts_speak(
    app: tauri::AppHandle,
    base: String,
    speaker: u32,
    kana: String,
    accent: Option<u32>,
) -> R<String> {
    let dir = app.path().app_cache_dir().map_err(e)?;
    tts::speak(&base, &dir, speaker, &kana, accent).await
}

// ---------- JLPT 模擬考 ----------

#[tauri::command]
fn jlpt_sample(level: String, count: usize, seed: u64, exclude: Vec<String>) -> Vec<(String, String)> {
    jlpt::sample_words(&level, count, seed, &exclude)
}

#[tauri::command]
fn jlpt_levels(words: Vec<String>) -> HashMap<String, String> {
    jlpt::levels_map(&words)
}

#[tauri::command]
fn chat_for_ref(state: State<AppState>, ref_key: String) -> R<Option<store::Chat>> {
    state.store.lock().unwrap().chat_for_ref(&ref_key).map_err(e)
}

#[tauri::command]
fn exam_save(state: State<AppState>, exam: store::Exam) -> R<i64> {
    state.store.lock().unwrap().exam_save(&exam).map_err(e)
}

/// 背景出題存檔：只更新進行中考卷的題目，不動作答與狀態。
#[tauri::command]
fn exam_save_sections(state: State<AppState>, id: i64, data: serde_json::Value) -> R<bool> {
    state.store.lock().unwrap().exam_save_sections(id, &data).map_err(e)
}

#[tauri::command]
fn exam_get(state: State<AppState>, id: i64) -> R<Option<store::Exam>> {
    state.store.lock().unwrap().exam_get(id).map_err(e)
}

#[tauri::command]
fn exam_list(state: State<AppState>, limit: Option<i64>) -> R<Vec<store::ExamSummary>> {
    state.store.lock().unwrap().exam_list(limit.unwrap_or(100)).map_err(e)
}

#[tauri::command]
fn exam_rename(state: State<AppState>, id: i64, title: String) -> R<()> {
    let t = title.trim();
    if t.is_empty() {
        return Err("名稱不能是空的".into());
    }
    let t: String = t.chars().take(80).collect();
    state.store.lock().unwrap().exam_rename(id, &t).map_err(e)
}

#[tauri::command]
fn exam_delete(state: State<AppState>, id: i64) -> R<()> {
    state.store.lock().unwrap().exam_delete(id).map_err(e)
}

#[tauri::command]
fn exam_mistake_upsert(state: State<AppState>, mistake: store::ExamMistake) -> R<i64> {
    state.store.lock().unwrap().exam_mistake_upsert(&mistake).map_err(e)
}

#[tauri::command]
fn exam_mistake_list(
    state: State<AppState>,
    level: Option<String>,
    section: Option<String>,
    include_mastered: Option<bool>,
) -> R<Vec<store::ExamMistake>> {
    state
        .store
        .lock()
        .unwrap()
        .exam_mistake_list(level.as_deref(), section.as_deref(), include_mastered.unwrap_or(true))
        .map_err(e)
}

#[tauri::command]
fn exam_mistake_set_mastered(state: State<AppState>, id: i64, mastered: bool) -> R<()> {
    state.store.lock().unwrap().exam_mistake_set_mastered(id, mastered).map_err(e)
}

#[tauri::command]
fn exam_mistake_delete(state: State<AppState>, id: i64) -> R<()> {
    state.store.lock().unwrap().exam_mistake_delete(id).map_err(e)
}

/// 模擬考匯出 PDF：前端先切到 `.exam-print` 列印版面，這裡呼叫 WebView2 PrintToPdf 存到「下載」。
#[tauri::command]
async fn exam_pdf_save(app: tauri::AppHandle, webview: tauri::Webview, name: String) -> R<String> {
    let path = download_path(&app, &share_file_stem(&name), "pdf")?;
    pdf::print_to_pdf(&webview, path.clone()).await?;
    if !path.exists() {
        return Err("PDF 沒有存成功".into());
    }
    Ok(path.to_string_lossy().into_owned())
}

// ---------- VOICEVOX 引擎 ----------

#[tauri::command]
async fn voicevox_status(app: tauri::AppHandle) -> engine::Status {
    engine::status(&app).await
}

#[tauri::command]
async fn voicevox_install_info(app: tauri::AppHandle) -> engine::InstallInfo {
    engine::install_info(&app).await
}

#[tauri::command]
async fn voicevox_uninstall(app: tauri::AppHandle) -> R<()> {
    tauri::async_runtime::spawn_blocking(move || engine::uninstall(&app)).await.map_err(e)?
}

#[tauri::command]
async fn voicevox_ensure(app: tauri::AppHandle, auto_download: bool) -> R<engine::Status> {
    engine::ensure(&app, auto_download).await
}

/// 解除安裝程式呼叫：`--uninstall-cleanup <identifier>`。
pub fn uninstall_cleanup(identifier: &str) {
    cleanup::run(identifier);
}

#[tauri::command]
async fn update_check(app: tauri::AppHandle) -> R<updater::Info> {
    updater::check(app).await
}

#[tauri::command]
async fn update_install(app: tauri::AppHandle) -> R<()> {
    updater::install(app).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.register_uri_scheme_protocol(ytplayer::SCHEME, |ctx, _req| ytplayer::respond(&ctx.app_handle().config().identifier));
    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            secrets::init(&app.config().identifier);
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            debuglog::init(app.path().app_log_dir().unwrap_or_else(|_| dir.join("logs")));
            // 本機形態素解析辭典：背景展開（首次約 1 秒），之後歌詞一到就能標振假名
            morph::init(app.path().app_cache_dir().unwrap_or_else(|_| dir.join("cache")));
            let store = Store::open(&dir.join("dictionary.db"))?;
            app.manage(AppState { store: Mutex::new(store), tasks: Mutex::new(HashMap::new()) });
            app.manage(engine::EngineState::default());
            app.manage(updater::Pending::default());
            // 自訂標題列：視窗先隱藏，照設定的外觀設好底色與外框，等前端畫好第一個畫面（window_show）才顯示
            if let Some(w) = app.get_webview_window("main") {
                frame::configure_webview(&w);
                #[cfg(windows)]
                ytplayer::install_referer(&w, &app.config().identifier);
                let pref = store_theme(app.state::<AppState>().inner());
                let system_dark = matches!(w.theme(), Ok(tauri::Theme::Dark));
                frame::apply(&w, frame::resolve_dark(pref.as_deref(), system_dark));
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(frame::FALLBACK);
                    frame::show(&handle);
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            api_key_set,
            api_key_status,
            api_key_delete,
            ai_list_models,
            ai_cli_status,
            ai_cli_install,
            ai_stream,
            ai_cancel,
            data_clear,
            data_sizes,
            data_export_snapshot,
            data_export_save,
            chat_list,
            chat_get,
            chat_for_entry,
            chat_for_ref,
            chat_save,
            chat_delete,
            chat_all,
            chat_rename,
            chat_pin,
            share_image_save,
            share_image_copy,
            search_key_set,
            search_key_status,
            search_key_delete,
            lyrics_get,
            music_preview,
            lyrics_quick,
            lyrics_script,
            lyrics_timelines,
            yt_player_url,
            music_identify,
            morph_tokenize,
            word_local,
            entry_update_core,
            lyrics_pdf_save,
            exam_pdf_save,
            jlpt_sample,
            jlpt_levels,
            exam_save,
            exam_save_sections,
            exam_get,
            exam_list,
            exam_rename,
            exam_delete,
            exam_mistake_upsert,
            exam_mistake_list,
            exam_mistake_set_mastered,
            exam_mistake_delete,
            entry_find,
            entry_get,
            entry_save_core,
            entry_save_detail,
            entry_touch,
            entry_toggle_favorite,
            entry_delete,
            entry_list,
            entry_history_remove,
            accent_lookup,
            dict_has_word,
            dict_readings,
            debug_log_open,
            debug_log_tail,
            sys_info,
            grammar_toggle,
            grammar_fill_example,
            grammar_saved,
            grammar_list,
            grammar_delete,
            kv_get,
            kv_set,
            tts_version,
            tts_speak,
            tts_accent,
            tts_speakers,
            voicevox_status,
            voicevox_ensure,
            voicevox_install_info,
            voicevox_uninstall,
            update_check,
            update_install,
            window_show,
            window_frame,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // 關 App 時一起關掉本 App 啟動的引擎
            if let tauri::RunEvent::Exit = event {
                engine::stop(app);
            }
        });
}

#[cfg(test)]
mod share_tests {
    use super::*;

    #[test]
    fn windows_version_from_any_language() {
        assert_eq!(windows_version("\r\nMicrosoft Windows [Version 10.0.26100.2605]\r\n"), "Microsoft Windows 10.0.26100.2605");
        // 繁中 Windows：「版本」是 Big5
        let big5 = String::from_utf8_lossy(b"\r\nMicrosoft Windows [\xAA\xA9\xA5\xBB 10.0.22631.4602]\r\n").into_owned();
        assert_eq!(windows_version(&big5), "Microsoft Windows 10.0.22631.4602");
        assert_eq!(windows_version("unknown"), "unknown");
    }

    #[test]
    fn share_file_name() {
        assert_eq!(percent_decode("ZAKO%E8%BE%9E%E5%85%B8-%E5%85%A5%E3%82%8C%E3%82%8B"), "ZAKO辞典-入れる");
        assert_eq!(percent_decode("a%2"), "a%2");
        assert_eq!(percent_decode("%E5"), "\u{FFFD}");
        assert_eq!(share_file_stem("ZAKO辞典-〜て/も:いい?"), "ZAKO辞典-〜て も いい");
        assert_eq!(share_file_stem("..."), "ZAKO辞典");
        assert_eq!(share_file_stem(&"長".repeat(100)).chars().count(), 60);
    }

    #[test]
    fn os_release_parsing() {
        let ubuntu = "# comment\nNAME=\"Ubuntu\"\nVERSION_ID=\"24.04\"\nPRETTY_NAME=\"Ubuntu 24.04.5 LTS\"\n";
        assert_eq!(parse_os_release(ubuntu), "Ubuntu 24.04.5 LTS");

        let fallback = "NAME='Fedora Linux'\nVERSION_ID=41\n";
        assert_eq!(parse_os_release(fallback), "Fedora Linux 41");

        let escaped = "PRETTY_NAME=\"Custom \\\"OS\\\" \\\\ 1\"";
        assert_eq!(parse_os_release(escaped), "Custom \"OS\" \\ 1");

        assert_eq!(parse_os_release("\n# empty\nPRETTY_NAME=\"\"\nNAME=\"Arch Linux\"\n"), "Arch Linux");
        assert_eq!(parse_os_release(""), "");

        assert_eq!(
            format_linux_os_version(Some(ubuntu), Some("wayland"), Some("GNOME")),
            "Ubuntu 24.04.5 LTS (wayland / GNOME)"
        );
        assert_eq!(format_linux_os_version(Some(ubuntu), Some("x11"), Some("")), "Ubuntu 24.04.5 LTS (x11)");
        assert_eq!(format_linux_os_version(Some(ubuntu), None, Some("KDE")), "Ubuntu 24.04.5 LTS (KDE)");
        assert_eq!(format_linux_os_version(Some(ubuntu), None, None), "Ubuntu 24.04.5 LTS");
        assert_eq!(format_linux_os_version(None, Some("wayland"), Some("GNOME")), "wayland / GNOME");
    }
}
