//! VOICEVOX ENGINE 的自動安裝與啟動。
//! - 開 App 時：若 50021 已有引擎在跑就直接用；否則找已安裝的 VOICEVOX 或本 App 下載過的引擎並啟動。
//! - 都沒有時：從官方 GitHub Releases 下載 Windows CPU 版的 .vvpp（zip 格式）並解壓到 App 資料夾。
//! - 引擎是本 App 啟動的子程序，關 App 時一起關。
//! - 官方沒有 Windows ARM64 版；ARM 電腦用 Windows 內建的 x64 模擬執行。

use futures_util::StreamExt;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::AsyncWriteExt;

pub const HOST: &str = "127.0.0.1";
pub const PORT: u16 = 50021;

#[derive(Default)]
pub struct EngineState {
    pub child: Mutex<Option<Child>>,
    pub busy: Mutex<bool>,
}

#[derive(Clone, Serialize, Debug, PartialEq)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Status {
    /// 50021 上已有引擎回應（可能是使用者自己開的 VOICEVOX）
    Running { version: String, managed: bool },
    /// 已安裝但沒在跑
    Installed { path: String },
    NotInstalled,
    Unsupported,
}

#[derive(Clone, Serialize)]
pub struct Progress {
    pub phase: String,
    pub done: u64,
    pub total: u64,
}

fn engine_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("voicevox-engine"))
}

/// 正式版與開發版各自的 app data 資料夾裡，可能已經有另一版下載的引擎（約 2 GB），直接共用，不重複下載。
fn sibling_engine_dirs(app: &AppHandle) -> Vec<PathBuf> {
    let own = app.config().identifier.clone();
    let Some(parent) = app.path().app_data_dir().ok().and_then(|d| d.parent().map(Path::to_path_buf)) else {
        return Vec::new();
    };
    [crate::secrets::RELEASE_ID, crate::secrets::DEV_ID]
        .iter()
        .filter(|id| **id != own)
        .map(|id| parent.join(id).join("voicevox-engine"))
        .collect()
}

/// 依序找：本 App 下載的引擎、另一版（正式版／開發版）下載的引擎、VOICEVOX 主程式內附的引擎。
pub fn find_installed(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    let dirs = engine_dir(app).into_iter().chain(sibling_engine_dirs(app));
    for d in dirs {
        if let Some(cmd) = manifest_command(&d) {
            candidates.push(d.join(cmd));
        }
        candidates.push(d.join("run.exe"));
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let base = Path::new(&local).join("Programs").join("VOICEVOX");
        candidates.push(base.join("vv-engine").join("run.exe"));
        candidates.push(base.join("run.exe"));
    }
    candidates.into_iter().find(|p| p.is_file())
}

/// .vvpp 內的 engine_manifest.json 會寫明執行檔名稱。
fn manifest_command(dir: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(dir.join("engine_manifest.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let cmd = v.get("command")?.as_str()?.trim();
    // command 可能是 "run.exe" 或含參數
    cmd.split_whitespace().next().map(str::to_string)
}

pub async fn status(app: &AppHandle) -> Status {
    let base = format!("http://{HOST}:{PORT}");
    if let Some(v) = crate::tts::version(&base).await {
        let managed = app
            .try_state::<EngineState>()
            .map(|s| s.child.lock().unwrap().is_some())
            .unwrap_or(false);
        return Status::Running { version: v, managed };
    }
    if !cfg!(windows) {
        return Status::Unsupported;
    }
    match find_installed(app) {
        Some(p) => Status::Installed { path: p.display().to_string() },
        None => Status::NotInstalled,
    }
}

/// 啟動引擎（不加 --load_all_models，讓聲音模型 lazy loading 省記憶體）。
pub fn start(app: &AppHandle, exe: &Path) -> Result<(), String> {
    let st = app.state::<EngineState>();
    let mut guard = st.child.lock().unwrap();
    if let Some(child) = guard.as_mut() {
        if child.try_wait().ok().flatten().is_none() {
            return Ok(());
        }
    }
    let threads = std::thread::available_parallelism().map(|n| n.get().clamp(1, 4)).unwrap_or(2);
    let mut cmd = Command::new(exe);
    cmd.args(["--host", HOST, "--port", &PORT.to_string(), "--cpu_num_threads", &threads.to_string()]);
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let child = cmd.spawn().map_err(|e| format!("無法啟動 VOICEVOX 引擎：{e}"))?;
    *guard = Some(child);
    Ok(())
}

pub fn stop(app: &AppHandle) {
    if let Some(st) = app.try_state::<EngineState>() {
        if let Some(mut c) = st.child.lock().unwrap().take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

/// 等引擎就緒（首次啟動要載入字典，可能需要十幾秒）。
pub async fn wait_ready(timeout_secs: u64) -> Option<String> {
    let base = format!("http://{HOST}:{PORT}");
    for _ in 0..timeout_secs {
        if let Some(v) = crate::tts::version(&base).await {
            return Some(v);
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    None
}

fn emit(app: &AppHandle, phase: &str, done: u64, total: u64) {
    let _ = app.emit("voicevox-progress", Progress { phase: phase.into(), done, total });
}

/// 找出最新版 Windows CPU 引擎的 .vvpp 下載網址。
async fn latest_asset() -> Result<(String, String, u64), String> {
    let c = reqwest::Client::builder().user_agent("zako-jiten").build().map_err(|e| e.to_string())?;
    let v: serde_json::Value = c
        .get("https://api.github.com/repos/VOICEVOX/voicevox_engine/releases/latest")
        .send()
        .await
        .map_err(|e| format!("無法取得 VOICEVOX 版本資訊：{e}"))?
        .error_for_status()
        .map_err(|e| format!("無法取得 VOICEVOX 版本資訊：{e}"))?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let tag = v["tag_name"].as_str().unwrap_or("").to_string();
    for a in v["assets"].as_array().into_iter().flatten() {
        let name = a["name"].as_str().unwrap_or("");
        if name.contains("windows-cpu") && name.ends_with(".vvpp") {
            return Ok((
                tag,
                a["browser_download_url"].as_str().unwrap_or("").to_string(),
                a["size"].as_u64().unwrap_or(0),
            ));
        }
    }
    Err("找不到 Windows 版 VOICEVOX 引擎的下載檔".into())
}

/// 安裝前給使用者看的空間資訊。
#[derive(Serialize)]
pub struct InstallInfo {
    /// 下載檔大小（位元組）；查不到最新版時用估計值
    pub download_bytes: u64,
    /// 安裝後佔用（解壓後，估計）
    pub install_bytes: u64,
    /// 安裝過程中最多需要（下載檔＋解壓，完成後刪掉下載檔）
    pub peak_bytes: u64,
    /// App 資料夾所在磁碟的剩餘空間
    pub free_bytes: Option<u64>,
    /// 大小是否為估計值（查不到最新版資訊時）
    pub estimated: bool,
    /// 是否有本 App 下載的引擎（可以解除安裝）
    pub owned: bool,
    pub version: Option<String>,
}

const FALLBACK_SIZE: u64 = 1_990_000_000;

pub async fn install_info(app: &AppHandle) -> InstallInfo {
    let (download, version, estimated) = match latest_asset().await {
        Ok((tag, _, size)) if size > 0 => (size, Some(tag), false),
        _ => (FALLBACK_SIZE, None, true),
    };
    // .vvpp 主要是已壓縮的模型檔，解壓後大約多一成
    let install = download + download / 10;
    let base = app.path().app_data_dir().ok();
    let free_bytes = base.as_ref().and_then(|d| {
        let _ = std::fs::create_dir_all(d);
        fs4::available_space(d).ok()
    });
    InstallInfo {
        download_bytes: download,
        install_bytes: install,
        peak_bytes: download + install,
        free_bytes,
        estimated,
        owned: owned(app),
        version,
    }
}

/// 本 App 下載的引擎是否存在。
pub fn owned(app: &AppHandle) -> bool {
    engine_dir(app).map(|d| d.is_dir()).unwrap_or(false)
}

/// 解除安裝本 App 下載的引擎：先關掉引擎，再刪資料夾。使用者自己安裝的 VOICEVOX 不動。
pub fn uninstall(app: &AppHandle) -> Result<(), String> {
    let dir = engine_dir(app).ok_or("找不到 App 資料夾")?;
    stop(app);
    if dir.is_dir() {
        // 引擎剛結束時檔案可能還被鎖住，稍等重試
        let mut last = None;
        for _ in 0..10 {
            match std::fs::remove_dir_all(&dir) {
                Ok(()) => {
                    last = None;
                    break;
                }
                Err(e) => {
                    last = Some(e);
                    std::thread::sleep(std::time::Duration::from_millis(300));
                }
            }
        }
        if let Some(e) = last {
            return Err(format!("解除安裝失敗：{e}"));
        }
    }
    if let Some(parent) = dir.parent() {
        let _ = std::fs::remove_dir_all(parent.join("voicevox-engine.staging"));
        let _ = std::fs::remove_file(parent.join("voicevox-engine.vvpp.part"));
    }
    Ok(())
}

/// 下載並解壓引擎，完成後回傳執行檔路徑。
pub async fn install(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = engine_dir(app).ok_or("找不到 App 資料夾")?;
    let parent = dir.parent().ok_or("找不到 App 資料夾")?.to_path_buf();
    tokio::fs::create_dir_all(&parent).await.map_err(|e| e.to_string())?;

    emit(app, "查詢最新版本", 0, 0);
    let (_tag, url, size) = latest_asset().await?;
    let tmp = parent.join("voicevox-engine.vvpp.part");
    let c = reqwest::Client::builder().user_agent("zako-jiten").build().map_err(|e| e.to_string())?;
    let resp = c
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("下載失敗：{e}"))?
        .error_for_status()
        .map_err(|e| format!("下載失敗：{e}"))?;
    let total = resp.content_length().unwrap_or(size);
    let mut file = tokio::fs::File::create(&tmp).await.map_err(|e| e.to_string())?;
    let mut done: u64 = 0;
    let mut last_emit = 0u64;
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("下載中斷：{e}"))?;
        file.write_all(&chunk).await.map_err(|e| format!("寫入失敗（磁碟空間不足？）：{e}"))?;
        done += chunk.len() as u64;
        if done - last_emit > 4 * 1024 * 1024 {
            emit(app, "下載中", done, total);
            last_emit = done;
        }
    }
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);
    emit(app, "下載中", total, total);

    // 解壓到暫存資料夾，成功後再換成正式資料夾
    let staging = parent.join("voicevox-engine.staging");
    let tmp2 = tmp.clone();
    let staging2 = staging.clone();
    let app2 = app.clone();
    tokio::task::spawn_blocking(move || extract(&tmp2, &staging2, |i, n| emit(&app2, "解壓縮中", i, n)))
        .await
        .map_err(|e| e.to_string())??;
    let _ = std::fs::remove_file(&tmp);
    let _ = std::fs::remove_dir_all(&dir);
    // 有些封裝會多包一層資料夾
    let root = find_manifest_root(&staging).unwrap_or(staging.clone());
    std::fs::rename(&root, &dir).map_err(|e| format!("安裝失敗：{e}"))?;
    let _ = std::fs::remove_dir_all(&staging);
    emit(app, "完成", total, total);
    find_installed(app).ok_or_else(|| "安裝完成但找不到引擎執行檔".into())
}

fn find_manifest_root(dir: &Path) -> Option<PathBuf> {
    if dir.join("engine_manifest.json").is_file() || dir.join("run.exe").is_file() {
        return Some(dir.to_path_buf());
    }
    for e in std::fs::read_dir(dir).ok()?.flatten() {
        let p = e.path();
        if p.is_dir() && (p.join("engine_manifest.json").is_file() || p.join("run.exe").is_file()) {
            return Some(p);
        }
    }
    None
}

fn extract(archive: &Path, dest: &Path, on_progress: impl Fn(u64, u64)) -> Result<(), String> {
    let _ = std::fs::remove_dir_all(dest);
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    let f = std::fs::File::open(archive).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipArchive::new(f).map_err(|e| format!("引擎檔案格式不符：{e}"))?;
    let n = zip.len() as u64;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| e.to_string())?;
        // 防止路徑跳出目標資料夾
        let Some(rel) = entry.enclosed_name() else { continue };
        let out = dest.join(rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(p) = out.parent() {
            std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        let mut w = std::fs::File::create(&out).map_err(|e| format!("解壓失敗（磁碟空間不足？）：{e}"))?;
        std::io::copy(&mut entry, &mut w).map_err(|e| format!("解壓失敗：{e}"))?;
        if i % 20 == 0 {
            on_progress(i as u64, n);
        }
    }
    Ok(())
}

/// 開 App 時呼叫：有就啟動，沒有且允許自動下載就下載後啟動。
pub async fn ensure(app: &AppHandle, auto_download: bool) -> Result<Status, String> {
    {
        let st = app.state::<EngineState>();
        let mut busy = st.busy.lock().unwrap();
        if *busy {
            return Ok(Status::NotInstalled);
        }
        *busy = true;
    }
    let result = async {
        match status(app).await {
            s @ Status::Running { .. } | s @ Status::Unsupported => Ok(s),
            Status::Installed { path } => {
                start(app, Path::new(&path))?;
                emit(app, "啟動中", 0, 0);
                let v = wait_ready(90).await.ok_or("VOICEVOX 引擎啟動逾時")?;
                Ok(Status::Running { version: v, managed: true })
            }
            Status::NotInstalled if auto_download => {
                let exe = install(app).await?;
                start(app, &exe)?;
                emit(app, "啟動中", 0, 0);
                let v = wait_ready(120).await.ok_or("VOICEVOX 引擎啟動逾時")?;
                Ok(Status::Running { version: v, managed: true })
            }
            s => Ok(s),
        }
    }
    .await;
    *app.state::<EngineState>().busy.lock().unwrap() = false;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn extracts_vvpp_and_finds_engine() {
        let dir = std::env::temp_dir().join(format!("vvpp-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let archive = dir.join("e.vvpp");
        {
            let f = std::fs::File::create(&archive).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opt = zip::write::SimpleFileOptions::default();
            z.add_directory("engine/", opt).unwrap();
            z.start_file("engine/engine_manifest.json", opt).unwrap();
            z.write_all(br#"{"command":"run.exe","port":50021}"#).unwrap();
            z.start_file("engine/run.exe", opt).unwrap();
            z.write_all(b"MZ").unwrap();
            z.start_file("../evil.txt", opt).unwrap();
            z.write_all(b"x").unwrap();
            z.finish().unwrap();
        }
        let dest = dir.join("out");
        extract(&archive, &dest, |_, _| {}).unwrap();
        assert!(!dir.join("evil.txt").exists(), "路徑跳脫要被擋下");
        let root = find_manifest_root(&dest).unwrap();
        assert_eq!(manifest_command(&root).as_deref(), Some("run.exe"));
        assert!(root.join("run.exe").is_file());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
