//! VOICEVOX ENGINE 的自動安裝與啟動。
//! - 開 App 時：若 50021 已有引擎在跑就直接用；否則找已安裝的 VOICEVOX 或本 App 下載過的引擎並啟動。
//! - 都沒有時：從官方 GitHub Releases 下載對應平台的 CPU 版 .vvpp（或 Linux 分段 .vvppp，zip 格式）並解壓到 App 資料夾。
//! - 引擎是本 App 啟動的子程序，關 App 時一起關。
//! - 官方沒有 Windows ARM64 版；ARM 電腦用 Windows 內建的 x64 模擬執行。Linux x64 與 ARM64 皆有官方原生版。

use futures_util::StreamExt;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::AsyncWriteExt;

pub const HOST: &str = "127.0.0.1";
pub const PORT: u16 = 50021;
const DEFAULT_BIN: &str = if cfg!(windows) { "run.exe" } else { "run" };

#[derive(Default)]
pub struct EngineState {
    pub child: Mutex<Option<Child>>,
    pub busy: Mutex<bool>,
    #[cfg(windows)]
    job: Mutex<JobState>,
}

/// 見 enginejob.rs：正式版與開發版共用，最後一個 App 結束時系統才關掉引擎。
#[cfg(windows)]
#[derive(Default)]
struct JobState {
    job: Option<crate::enginejob::EngineJob>,
    /// 這次啟動的引擎有沒有放進去；沒有的話 App 結束時要自己關
    attached: bool,
}

/// 開 App 就先拿著，沿用另一版啟動的引擎時，另一版先關掉也不會中斷朗讀。
#[cfg(windows)]
fn hold_job(st: &EngineState) {
    let mut j = st.job.lock().unwrap();
    if j.job.is_none() {
        j.job = crate::enginejob::EngineJob::open();
    }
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
        candidates.push(d.join(DEFAULT_BIN));
    }
    #[cfg(windows)]
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let base = Path::new(&local).join("Programs").join("VOICEVOX");
        candidates.push(base.join("vv-engine").join(DEFAULT_BIN));
        candidates.push(base.join(DEFAULT_BIN));
    }
    #[cfg(target_os = "linux")]
    {
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            candidates.push(home.join(".local/share/voicevox/vv-engine").join(DEFAULT_BIN));
            candidates.push(home.join(".voicevox/vv-engine").join(DEFAULT_BIN));
        }
        candidates.push(PathBuf::from("/opt/voicevox/vv-engine").join(DEFAULT_BIN));
        candidates.push(PathBuf::from("/usr/lib/voicevox/vv-engine").join(DEFAULT_BIN));
    }
    candidates.into_iter().find(|p| p.is_file())
}

/// .vvpp 內的 engine_manifest.json 會寫明執行檔名稱。
fn manifest_command(dir: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(dir.join("engine_manifest.json")).ok()?;
    let v: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let cmd = v.get("command")?.as_str()?.trim();
    // command 可能是 "run.exe" 或 "run" 或含參數
    cmd.split_whitespace().next().map(str::to_string)
}

fn is_alive(c: &mut Child) -> bool {
    matches!(c.try_wait(), Ok(None))
}

pub async fn status(app: &AppHandle) -> Status {
    let base = format!("http://{HOST}:{PORT}");
    if let Some(v) = crate::tts::version(&base).await {
        let managed = app
            .try_state::<EngineState>()
            .map(|s| s.child.lock().unwrap().as_mut().is_some_and(is_alive))
            .unwrap_or(false);
        return Status::Running { version: v, managed };
    }
    if !cfg!(any(windows, target_os = "linux")) {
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
        if is_alive(child) {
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
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        // 父程序結束時通知引擎一併結束，避免留下孤兒行程
        unsafe {
            cmd.pre_exec(|| {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    let child = cmd.spawn().map_err(|e| format!("無法啟動 VOICEVOX 引擎：{e}"))?;
    #[cfg(windows)]
    {
        hold_job(&st);
        let mut j = st.job.lock().unwrap();
        j.attached = j.job.as_ref().is_some_and(|job| job.attach(&child));
    }
    *guard = Some(child);
    Ok(())
}

/// App 結束時呼叫：關掉自己啟動的引擎。Windows 上另一版 App 還開著時留給它用，等它結束再由系統關掉。
pub fn stop(app: &AppHandle) {
    #[cfg(windows)]
    if let Some(st) = app.try_state::<EngineState>() {
        let mut j = st.job.lock().unwrap();
        let attached = std::mem::take(&mut j.attached);
        j.job = None;
        if attached {
            st.child.lock().unwrap().take();
            return;
        }
    }
    kill(app);
}

/// 不管有沒有別的 App 在用，直接關掉自己啟動的引擎（解除安裝引擎時）。
fn kill(app: &AppHandle) {
    if let Some(st) = app.try_state::<EngineState>() {
        if let Some(mut c) = st.child.lock().unwrap().take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

/// 引擎程序自己結束後再等幾秒就放棄（另一版 App 可能同時在啟動引擎，連接埠被它拿走，所以不立刻算失敗）。
const EXIT_GRACE: Duration = Duration::from_secs(20);

/// 等引擎就緒（首次啟動要載入字典，可能需要十幾秒）。
async fn wait_ready(app: &AppHandle, timeout: Duration) -> Result<String, String> {
    let base = format!("http://{HOST}:{PORT}");
    let exited = || app.state::<EngineState>().child.lock().unwrap().as_mut().is_none_or(|c| !is_alive(c));
    wait_until_ready(&base, timeout, EXIT_GRACE, exited).await
}

async fn wait_until_ready(base: &str, timeout: Duration, grace: Duration, exited: impl Fn() -> bool) -> Result<String, String> {
    let start = Instant::now();
    let mut gone: Option<Instant> = None;
    while start.elapsed() < timeout {
        if let Some(v) = crate::tts::version(base).await {
            return Ok(v);
        }
        if gone.is_none() && exited() {
            gone = Some(Instant::now());
        }
        if gone.is_some_and(|t| t.elapsed() >= grace) {
            return Err("VOICEVOX 引擎啟動後自己結束了，可以重試；一直失敗就到「設定 › 朗讀」解除安裝後重新安裝".into());
        }
        tokio::time::sleep(Duration::from_secs(1).min(grace)).await;
    }
    Err("VOICEVOX 引擎啟動逾時".into())
}

fn emit(app: &AppHandle, phase: &str, done: u64, total: u64) {
    let _ = app.emit("voicevox-progress", Progress { phase: phase.into(), done, total });
}

fn split_vvppp_prefix(name: &str) -> &str {
    let stem = name.strip_suffix(".vvppp").unwrap_or(name);
    match stem.rsplit_once('.') {
        Some((prefix, num)) if !num.is_empty() && num.bytes().all(|b| b.is_ascii_digit()) => prefix,
        _ => stem,
    }
}

/// 從 GitHub Releases `assets` 選出對應平台的 CPU 引擎下載檔（網址, 大小），分段檔依檔名遞增排序。
pub fn pick_assets(assets: &[serde_json::Value], os: &str, arch: &str) -> Result<Vec<(String, u64)>, String> {
    let (needle, label) = match (os, arch) {
        ("windows", _) => ("windows-cpu", "Windows"),
        ("linux", "x86_64") => ("linux-cpu-x64", "Linux x64"),
        ("linux", "aarch64") => ("linux-cpu-arm64", "Linux ARM64"),
        _ => return Err(format!("目前不支援在此平台（{os}/{arch}）自動下載 VOICEVOX 引擎")),
    };
    let mut single = None;
    let mut parts: Vec<(String, String, u64)> = Vec::new();
    for a in assets {
        let Some(name) = a["name"].as_str() else { continue };
        if !name.contains(needle) || name.ends_with(".txt") {
            continue;
        }
        let url = a["browser_download_url"].as_str().unwrap_or("").to_string();
        let size = a["size"].as_u64().unwrap_or(0);
        if name.ends_with(".vvpp") {
            if single.is_none() {
                single = Some((url, size));
            }
        } else if os == "linux" && name.ends_with(".vvppp") {
            parts.push((name.to_string(), url, size));
        }
    }
    if let Some(s) = single {
        return Ok(vec![s]);
    }
    if !parts.is_empty() {
        parts.sort_by(|a, b| a.0.cmp(&b.0));
        let prefix = split_vvppp_prefix(&parts[0].0).to_string();
        let matched = parts
            .into_iter()
            .filter(|(name, _, _)| split_vvppp_prefix(name) == prefix)
            .map(|(_, url, size)| (url, size))
            .collect();
        return Ok(matched);
    }
    Err(format!("找不到 {label} 版 VOICEVOX 引擎的下載檔"))
}

/// 下載用的 client：連不上或中途斷線沒有回應時要報錯，不能停在「下載中」不動。總時間不限（檔案約 2 GB）。
fn download_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("zako-jiten")
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}

/// 找出最新版對應平台 CPU 引擎的 .vvpp（或分段 .vvppp）下載網址清單。
async fn latest_assets() -> Result<(String, Vec<(String, u64)>), String> {
    let c = download_client()?;
    let v: serde_json::Value = c
        .get("https://api.github.com/repos/VOICEVOX/voicevox_engine/releases/latest")
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format!("無法取得 VOICEVOX 版本資訊：{e}"))?
        .error_for_status()
        .map_err(|e| format!("無法取得 VOICEVOX 版本資訊：{e}"))?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    let tag = v["tag_name"].as_str().unwrap_or("").to_string();
    let assets = v["assets"].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let picked = pick_assets(assets, std::env::consts::OS, std::env::consts::ARCH)?;
    Ok((tag, picked))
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
    let (download, version, estimated) = match latest_assets().await {
        Ok((tag, parts)) => {
            let sum: u64 = parts.iter().map(|(_, sz)| *sz).sum();
            if sum > 0 { (sum, Some(tag), false) } else { (FALLBACK_SIZE, None, true) }
        }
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
    kill(app);
    if dir.is_dir() {
        // 上次 App 被強制關掉時留下的引擎不是這次的子程序，檔案被它占用就刪不掉
        crate::cleanup::stop_engine_in(&dir);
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
                    std::thread::sleep(Duration::from_millis(300));
                }
            }
        }
        if let Some(e) = last {
            return Err(format!("解除安裝失敗：{e}"));
        }
    }
    if let Some(parent) = dir.parent() {
        remove_temp(parent);
    }
    Ok(())
}

/// 下載並解壓引擎，完成後回傳執行檔路徑。失敗時刪掉下載到一半與解壓到一半的檔案（最多約 4 GB）。
pub async fn install(app: &AppHandle) -> Result<PathBuf, String> {
    let r = download_and_extract(app).await;
    if r.is_err() {
        if let Some(parent) = engine_dir(app).as_deref().and_then(Path::parent) {
            remove_temp(parent);
        }
    }
    r
}

fn remove_temp(parent: &Path) {
    let _ = std::fs::remove_dir_all(parent.join("voicevox-engine.staging"));
    let _ = std::fs::remove_file(parent.join("voicevox-engine.vvpp.part"));
}

async fn download_and_extract(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = engine_dir(app).ok_or("找不到 App 資料夾")?;
    let parent = dir.parent().ok_or("找不到 App 資料夾")?.to_path_buf();
    tokio::fs::create_dir_all(&parent).await.map_err(|e| e.to_string())?;

    emit(app, "查詢最新版本", 0, 0);
    let (_tag, parts) = latest_assets().await?;
    let tmp = parent.join("voicevox-engine.vvpp.part");
    let c = download_client()?;
    let mut total: u64 = parts.iter().map(|(_, sz)| *sz).sum();
    let mut file = tokio::fs::File::create(&tmp).await.map_err(|e| e.to_string())?;
    let mut done: u64 = 0;
    let mut last_emit = 0u64;
    for (idx, (url, part_size)) in parts.iter().enumerate() {
        if url.is_empty() {
            return Err(format!("VOICEVOX 下載網址無效（第 {} 片）", idx + 1));
        }
        let resp = c
            .get(url)
            .send()
            .await
            .map_err(|e| format!("下載失敗：{e}"))?
            .error_for_status()
            .map_err(|e| format!("下載失敗：{e}"))?;
        if total == 0 {
            total = resp.content_length().unwrap_or(*part_size);
        } else if *part_size == 0 {
            if let Some(cl) = resp.content_length() {
                total += cl;
            }
        }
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
    }
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);
    let final_total = total.max(done);
    emit(app, "下載中", final_total, final_total);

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
    #[cfg(unix)]
    ensure_exe_permissions(&dir);
    let _ = std::fs::remove_dir_all(&staging);
    emit(app, "完成", final_total, final_total);
    find_installed(app).ok_or_else(|| "安裝完成但找不到引擎執行檔".into())
}

#[cfg(unix)]
fn ensure_exe_permissions(dir: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Some(cmd) = manifest_command(dir) {
        let p = dir.join(cmd);
        if p.is_file() {
            let _ = std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755));
        }
    }
    let default_bin = dir.join(DEFAULT_BIN);
    if default_bin.is_file() {
        let _ = std::fs::set_permissions(&default_bin, std::fs::Permissions::from_mode(0o755));
    }
}

fn find_manifest_root(dir: &Path) -> Option<PathBuf> {
    if dir.join("engine_manifest.json").is_file() || dir.join(DEFAULT_BIN).is_file() {
        return Some(dir.to_path_buf());
    }
    for e in std::fs::read_dir(dir).ok()?.flatten() {
        let p = e.path();
        if p.is_dir() && (p.join("engine_manifest.json").is_file() || p.join(DEFAULT_BIN).is_file()) {
            return Some(p);
        }
    }
    None
}

#[cfg(unix)]
fn is_safe_symlink_target(dest: &Path, rel: &Path, target: &str) -> bool {
    use std::path::Component;
    if target.is_empty() || target.contains('\0') {
        return false;
    }
    let tp = Path::new(target);
    if tp.is_absolute() {
        return false;
    }
    let mut has_normal = false;
    for c in tp.components() {
        match c {
            Component::Normal(_) => has_normal = true,
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return false,
        }
    }
    if !has_normal {
        return false;
    }
    // 確保建立位置的上層資料夾不含符號連結，避免透過先前解壓的 symlink 跳脫 dest
    let parent = rel.parent().unwrap_or_else(|| Path::new(""));
    let mut cur = dest.to_path_buf();
    for c in parent.components() {
        if let Component::Normal(seg) = c {
            cur.push(seg);
            if cur.symlink_metadata().map(|m| m.file_type().is_symlink()).unwrap_or(false) {
                return false;
            }
        }
    }
    dest.join(parent).join(tp).starts_with(dest)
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
        let out = dest.join(&rel);
        #[cfg(unix)]
        if entry.unix_mode().is_some_and(|m| (m & 0o170000) == 0o120000) {
            use std::io::Read;
            if entry.size() > 4096 {
                continue;
            }
            let mut target = String::new();
            if (&mut entry).take(4097).read_to_string(&mut target).is_err() || target.len() > 4096 {
                continue;
            }
            if !is_safe_symlink_target(dest, &rel, &target) {
                continue;
            }
            if let Some(p) = out.parent() {
                std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
            }
            if out.symlink_metadata().is_ok() {
                let _ = std::fs::remove_file(&out);
            }
            std::os::unix::fs::symlink(&target, &out).map_err(|e| format!("解壓符號連結失敗：{e}"))?;
            if i % 20 == 0 {
                on_progress(i as u64, n);
            }
            continue;
        }
        if entry.is_dir() {
            std::fs::create_dir_all(&out).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(p) = out.parent() {
            std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        if out.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) {
            let _ = std::fs::remove_file(&out);
        }
        let mut w = std::fs::File::create(&out).map_err(|e| format!("解壓失敗（磁碟空間不足？）：{e}"))?;
        std::io::copy(&mut entry, &mut w).map_err(|e| format!("解壓失敗：{e}"))?;
        drop(w);
        #[cfg(unix)]
        if let Some(mode) = entry.unix_mode() {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&out, std::fs::Permissions::from_mode((mode & 0o777) | 0o600));
        }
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
        #[cfg(windows)]
        hold_job(&st);
    }
    let result = async {
        match status(app).await {
            s @ Status::Running { .. } | s @ Status::Unsupported => Ok(s),
            Status::Installed { path } => {
                start(app, Path::new(&path))?;
                emit(app, "啟動中", 0, 0);
                let v = wait_ready(app, Duration::from_secs(90)).await?;
                Ok(Status::Running { version: v, managed: true })
            }
            Status::NotInstalled if auto_download => {
                let exe = install(app).await?;
                start(app, &exe)?;
                emit(app, "啟動中", 0, 0);
                let v = wait_ready(app, Duration::from_secs(120)).await?;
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
    use serde_json::json;
    use std::io::Write;

    #[test]
    fn stops_waiting_when_engine_exits() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        // 沒有人在聽的連接埠
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let base = format!("http://127.0.0.1:{port}");
        let t = Instant::now();
        let e = rt
            .block_on(wait_until_ready(&base, Duration::from_secs(30), Duration::from_millis(200), || true))
            .unwrap_err();
        assert!(e.contains("自己結束"), "{e}");
        assert!(t.elapsed() < Duration::from_secs(10));
        let e = rt
            .block_on(wait_until_ready(&base, Duration::from_millis(300), Duration::from_millis(200), || false))
            .unwrap_err();
        assert!(e.contains("逾時"), "{e}");
    }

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

    #[test]
    fn picks_windows_single_vvpp_and_ignores_txt() {
        let assets = vec![
            json!({"name":"voicevox_engine-windows-cpu-0.26.2.vvpp.txt","browser_download_url":"https://x/win.txt","size":123}),
            json!({"name":"voicevox_engine-linux-cpu-x64-0.26.2.001.vvppp","browser_download_url":"https://x/lx1","size":1000}),
            json!({"name":"voicevox_engine-windows-cpu-0.26.2.vvpp","browser_download_url":"https://x/win.vvpp","size":1_990_000_000u64}),
        ];
        let picked = pick_assets(&assets, "windows", "x86_64").unwrap();
        assert_eq!(picked, vec![("https://x/win.vvpp".to_string(), 1_990_000_000)]);
        assert!(pick_assets(&assets, "macos", "aarch64").is_err());
    }

    #[test]
    fn picks_linux_split_vvppp_sorted_and_total_size() {
        let assets = vec![
            json!({"name":"voicevox_engine-linux-cpu-x64-0.26.2.002.vvppp","browser_download_url":"https://x/x64.002","size":400}),
            json!({"name":"voicevox_engine-linux-cpu-x64-0.26.2.001.vvppp.txt","browser_download_url":"https://x/x64.txt","size":10}),
            json!({"name":"voicevox_engine-linux-cpu-x64-0.26.2.001.vvppp","browser_download_url":"https://x/x64.001","size":1500}),
            json!({"name":"voicevox_engine-linux-cpu-arm64-0.26.2.002.vvppp","browser_download_url":"https://x/arm.002","size":300}),
            json!({"name":"voicevox_engine-linux-cpu-arm64-0.26.2.001.vvppp","browser_download_url":"https://x/arm.001","size":1400}),
        ];
        let x64 = pick_assets(&assets, "linux", "x86_64").unwrap();
        assert_eq!(x64, vec![("https://x/x64.001".to_string(), 1500), ("https://x/x64.002".to_string(), 400)]);
        assert_eq!(x64.iter().map(|(_, s)| *s).sum::<u64>(), 1900);

        let arm = pick_assets(&assets, "linux", "aarch64").unwrap();
        assert_eq!(arm, vec![("https://x/arm.001".to_string(), 1400), ("https://x/arm.002".to_string(), 300)]);
        assert_eq!(arm.iter().map(|(_, s)| *s).sum::<u64>(), 1700);
    }

    #[test]
    fn picks_linux_single_vvpp_preferred_and_keeps_same_prefix() {
        let with_single = vec![
            json!({"name":"voicevox_engine-linux-cpu-x64-0.26.2.001.vvppp","browser_download_url":"https://x/p1","size":10}),
            json!({"name":"voicevox_engine-linux-cpu-x64-0.26.2.vvpp","browser_download_url":"https://x/single","size":20}),
        ];
        assert_eq!(pick_assets(&with_single, "linux", "x86_64").unwrap(), vec![("https://x/single".to_string(), 20)]);

        let mixed_prefix = vec![
            json!({"name":"voicevox_engine-linux-cpu-x64-0.26.1.001.vvppp","browser_download_url":"https://x/old1","size":10}),
            json!({"name":"voicevox_engine-linux-cpu-x64-0.26.1.002.vvppp","browser_download_url":"https://x/old2","size":15}),
            json!({"name":"voicevox_engine-linux-cpu-x64-0.26.2.001.vvppp","browser_download_url":"https://x/new1","size":20}),
        ];
        assert_eq!(
            pick_assets(&mixed_prefix, "linux", "x86_64").unwrap(),
            vec![("https://x/old1".to_string(), 10), ("https://x/old2".to_string(), 15)]
        );
    }

    #[cfg(unix)]
    #[test]
    fn extracts_unix_modes_and_blocks_malicious_symlinks() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!("vvpp-unix-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let archive = dir.join("linux.vvpp");
        {
            let f = std::fs::File::create(&archive).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let exec_opt = zip::write::SimpleFileOptions::default().unix_permissions(0o755);
            let ro_opt = zip::write::SimpleFileOptions::default().unix_permissions(0o400);
            let sym_opt = zip::write::SimpleFileOptions::default();

            z.add_directory("engine/realdir/", exec_opt).unwrap();
            z.start_file("engine/engine_manifest.json", ro_opt).unwrap();
            z.write_all(br#"{"command":"run","port":50021}"#).unwrap();
            z.start_file("engine/run", exec_opt).unwrap();
            z.write_all(b"#!/bin/sh\n").unwrap();
            z.start_file("engine/libfoo.so.1", ro_opt).unwrap();
            z.write_all(b"ELF").unwrap();
            z.add_symlink("engine/libfoo.so", "libfoo.so.1", sym_opt).unwrap();
            z.add_symlink("engine/abs_evil", "/etc/passwd", sym_opt).unwrap();
            z.add_symlink("engine/dotdot_evil", "../evil.txt", sym_opt).unwrap();
            z.add_symlink("engine/sub/deep_evil", "../../evil.txt", sym_opt).unwrap();
            z.add_symlink("engine/dirlink", "realdir", sym_opt).unwrap();
            z.add_symlink("engine/dirlink/nested", "target", sym_opt).unwrap();
            z.finish().unwrap();
        }
        let dest = dir.join("out");
        extract(&archive, &dest, |_, _| {}).unwrap();
        let root = find_manifest_root(&dest).unwrap();

        let run_mode = std::fs::metadata(root.join("run")).unwrap().permissions().mode() & 0o777;
        assert_eq!(run_mode, 0o755);
        let ro_mode = std::fs::metadata(root.join("engine_manifest.json")).unwrap().permissions().mode() & 0o777;
        assert_eq!(ro_mode, 0o600);

        let safe_link = root.join("libfoo.so");
        assert!(safe_link.symlink_metadata().unwrap().file_type().is_symlink());
        assert_eq!(std::fs::read_link(&safe_link).unwrap(), PathBuf::from("libfoo.so.1"));

        assert!(!root.join("abs_evil").exists() && root.join("abs_evil").symlink_metadata().is_err());
        assert!(!root.join("dotdot_evil").exists() && root.join("dotdot_evil").symlink_metadata().is_err());
        assert!(!root.join("sub/deep_evil").exists() && root.join("sub/deep_evil").symlink_metadata().is_err());
        assert!(root.join("realdir/nested").symlink_metadata().is_err());
        assert!(!is_safe_symlink_target(&dest, Path::new("engine/dirlink/nested"), "target"));
        assert!(!is_safe_symlink_target(&dest, Path::new("engine/link"), ""));
        assert!(!is_safe_symlink_target(&dest, Path::new("engine/link"), "a\0b"));
        assert!(!is_safe_symlink_target(&dest, Path::new("engine/link"), "."));

        std::fs::set_permissions(root.join("run"), std::fs::Permissions::from_mode(0o644)).unwrap();
        ensure_exe_permissions(&root);
        let fixed_mode = std::fs::metadata(root.join("run")).unwrap().permissions().mode() & 0o777;
        assert_eq!(fixed_mode, 0o755);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
