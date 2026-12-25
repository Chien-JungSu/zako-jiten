//! 本機 CLI 供應商：在背景執行電腦上已登入的 Claude Code、Codex CLI、Gemini CLI、Antigravity CLI（agy），
//! 不需要 API key（用 CLI 自己的登入或訂閱）。輸出統一轉成和 API 供應商相同的事件（文字、搜尋）。
//!
//! - 提示詞從 stdin 傳入（避免 Windows .cmd 的參數跳脫問題）；Claude Code 的系統提示寫進暫存檔。
//!   agy 是原生 exe，stdin 開著時 `-p` 會卡住（官方 issue #76），所以改用參數傳提示、stdin 關閉。
//! - 在 app cache 的空資料夾 `cli-work/` 執行，避免 CLI 讀到其他專案的設定或檔案；不開放讀寫檔案與指令。

use crate::ai::{ChatRequest, Event, Provider};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

/// 模型清單：CLI 沒有可查詢的 API，提供各 CLI 官方的別名；「default」＝用 CLI 自己的預設模型。
/// 設定頁也可以直接輸入完整模型名稱。
pub fn models(p: Provider) -> Vec<String> {
    let v: &[&str] = match p {
        Provider::ClaudeCli => &["default", "sonnet", "opus", "haiku"],
        Provider::GeminiCli => &["default", "auto", "pro", "flash", "flash-lite"],
        _ => &["default"],
    };
    v.iter().map(|s| s.to_string()).collect()
}

pub fn exe_name(p: Provider) -> &'static str {
    match p {
        Provider::ClaudeCli => "claude",
        Provider::CodexCli => "codex",
        Provider::AgyCli => "agy",
        _ => "gemini",
    }
}

pub fn display_name(p: Provider) -> &'static str {
    match p {
        Provider::ClaudeCli => "Claude Code",
        Provider::CodexCli => "Codex CLI",
        Provider::AgyCli => "Antigravity CLI",
        _ => "Gemini CLI",
    }
}

/// 找 CLI 執行檔：先找 PATH，再找常見安裝位置（從開始選單或桌面啟動 App 時 PATH 可能不含 npm 全域路徑）。
pub fn find(p: Provider) -> Option<PathBuf> {
    let name = exe_name(p);
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|v| std::env::split_paths(&v).collect()).unwrap_or_default();
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
    if let Some(h) = &home {
        dirs.push(h.join(".local").join("bin"));
        dirs.push(h.join(".claude").join("local"));
        dirs.push(h.join(".npm-global").join("bin"));
        dirs.push(h.join(".bun").join("bin"));
    }
    #[cfg(unix)]
    {
        dirs.push(PathBuf::from("/usr/local/bin"));
        dirs.push(PathBuf::from("/usr/bin"));
        if let Some(h) = &home {
            dirs.push(h.join(".cargo").join("bin"));
            dirs.push(h.join(".local").join("share").join("pnpm"));
            dirs.push(h.join(".volta").join("bin"));
            dirs.push(h.join(".fnm").join("current").join("bin"));
            dirs.push(h.join(".asdf").join("shims"));
            dirs.push(h.join(".mise").join("shims"));
            dirs.push(h.join(".agy").join("bin"));
            dirs.push(h.join(".local").join("share").join("agy").join("bin"));
            dirs.extend(nvm_node_bins(h));
        }
    }
    #[cfg(windows)]
    {
        if let Some(a) = std::env::var_os("APPDATA") {
            dirs.push(PathBuf::from(a).join("npm"));
        }
        if let Some(a) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(PathBuf::from(&a).join("Programs").join(name));
            dirs.push(PathBuf::from(&a).join("pnpm"));
            // Antigravity CLI 的官方安裝位置
            dirs.push(PathBuf::from(&a).join("agy").join("bin"));
        }
    }
    // Windows 上 npm 目錄裡無副檔名的檔案是 sh 腳本，不能直接執行
    let exts: &[&str] = if cfg!(windows) { &[".exe", ".cmd", ".bat"] } else { &[""] };
    for d in dirs {
        for e in exts {
            let c = d.join(format!("{name}{e}"));
            if is_executable(&c) {
                return Some(c);
            }
        }
    }
    None
}

fn is_executable(p: &Path) -> bool {
    if !p.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        p.metadata().map(|m| m.permissions().mode() & 0o111 != 0).unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        true
    }
}

#[cfg(unix)]
fn parse_semver_key(name: &str) -> Vec<u64> {
    let trimmed = name.trim_start_matches(['v', 'V']);
    trimmed
        .split('.')
        .map(|part| {
            part.chars()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
                .parse::<u64>()
                .unwrap_or(0)
        })
        .collect()
}

#[cfg(unix)]
fn nvm_node_bins(home: &Path) -> Vec<PathBuf> {
    let root = home.join(".nvm").join("versions").join("node");
    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut versions: Vec<(Vec<u64>, String, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let bin = e.path().join("bin");
            if !bin.is_dir() {
                return None;
            }
            let name = e.file_name().to_string_lossy().into_owned();
            Some((parse_semver_key(&name), name, bin))
        })
        .collect();
    versions.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    versions.into_iter().map(|(_, _, bin)| bin).collect()
}

fn command(exe: &Path, work: &Path) -> Command {
    let mut cmd = Command::new(exe);
    cmd.current_dir(work)
        .env("NO_COLOR", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    crate::proctree::prepare(&mut cmd);
    cmd
}

#[derive(Serialize)]
pub struct CliStatus {
    pub provider: Provider,
    pub name: &'static str,
    pub path: Option<String>,
    pub version: Option<String>,
}

/// 設定頁顯示：各 CLI 是否找得到、版本。
pub async fn status(work: &Path) -> Vec<CliStatus> {
    let mut out = Vec::new();
    for p in [Provider::ClaudeCli, Provider::CodexCli, Provider::GeminiCli, Provider::AgyCli] {
        let path = find(p);
        let mut version = None;
        if let Some(exe) = &path {
            let mut cmd = command(exe, work);
            cmd.arg("--version").stdin(Stdio::null());
            if let Ok(Ok(o)) = tokio::time::timeout(Duration::from_secs(15), cmd.output()).await {
                let s = String::from_utf8_lossy(&o.stdout).trim().to_string();
                if !s.is_empty() {
                    version = Some(s.lines().next().unwrap_or("").to_string());
                }
            }
        }
        out.push(CliStatus { provider: p, name: display_name(p), path: path.map(|p| p.display().to_string()), version });
    }
    out
}

/// 各 CLI 官方的安裝指令（寫死在這裡，前端不能傳任意指令）。
/// 來源：Claude Code、Codex、Antigravity 官方安裝說明；Gemini CLI 官方用 npm（需要 Node.js）。
pub fn install_command(p: Provider) -> Option<&'static str> {
    #[cfg(windows)]
    {
        Some(match p {
            // 只用套件管理員（winget／npm），不在程式裡放「下載腳本再執行」的指令：
            // 那種寫法會讓瀏覽器與防毒把安裝檔判成危險（使用者 2026-12-12 下載被擋）。
            Provider::ClaudeCli => "winget install --id Anthropic.ClaudeCode -e",
            Provider::CodexCli => "npm.cmd install -g @openai/codex",
            Provider::GeminiCli => "npm.cmd install -g @google/gemini-cli",
            // Antigravity 沒有官方的 winget／npm 套件：只提供安裝說明頁
            _ => return None,
        })
    }
    #[cfg(not(windows))]
    {
        match p {
            Provider::CodexCli => Some("npm install -g @openai/codex"),
            Provider::GeminiCli => Some("npm install -g @google/gemini-cli"),
            // Claude Code 與 Antigravity CLI 在非 Windows 不放置下載腳本再執行的指令：只提供安裝說明頁
            Provider::ClaudeCli | Provider::AgyCli => None,
            _ => None,
        }
    }
}

/// 開一個看得到的 PowerShell 視窗執行安裝指令；裝完留著視窗，讓使用者接著登入。
pub fn open_installer(p: Provider) -> Result<(), String> {
    let cmd = install_command(p).ok_or("這個供應商沒有安裝指令")?;
    #[cfg(windows)]
    {
        let script = format!(
            "[Console]::OutputEncoding = [Text.Encoding]::UTF8; \
             Write-Host '正在安裝 {name}：{cmd}' -ForegroundColor Cyan; \
             {cmd}; \
             Write-Host ''; \
             Write-Host '安裝結束。請在這個視窗輸入「{exe}」完成第一次登入，再回到 ZAKO辞典按「重新偵測」。' -ForegroundColor Green",
            name = display_name(p),
            exe = exe_name(p),
        );
        // 一般的 -Command（不用 -EncodedCommand、不改執行原則），指令內容使用者看得到
        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;
        use std::os::windows::process::CommandExt;
        std::process::Command::new("powershell.exe")
            .args(["-NoExit", "-NoProfile", "-Command", &script])
            .creation_flags(CREATE_NEW_CONSOLE)
            .spawn()
            .map_err(|e| format!("無法開啟 PowerShell：{e}"))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err(format!("請在終端機執行：{cmd}"))
    }
}

/// 把對話與指示合成一段文字（CLI 一次只吃一個提示）。
pub fn build_prompt(req: &ChatRequest, with_system: bool) -> String {
    let mut s = String::new();
    if with_system {
        s.push_str("【系統指示】\n");
        s.push_str(&req.system);
        s.push_str("\n\n");
    }
    s.push_str("【任務規則】這是問答與內容生成任務：不要讀寫任何檔案、不要執行指令");
    s.push_str(if req.search { "；需要查證時只使用網路搜尋。" } else { "，也不要使用任何工具。" });
    if req.json {
        s.push_str("\n只輸出指示要求的 JSON（或 JSON Lines）本身，不要加說明文字，也不要用 ``` 程式碼框。");
    }
    s.push_str("\n\n");
    let n = req.messages.len();
    if n > 1 {
        s.push_str("【先前的對話】\n");
        for m in &req.messages[..n - 1] {
            s.push_str(if m.role == "assistant" { "助理：" } else { "使用者：" });
            s.push_str(&m.content);
            s.push_str("\n\n");
        }
        s.push_str("【這次的訊息】\n");
    }
    if let Some(last) = req.messages.last() {
        s.push_str(&last.content);
    }
    s
}

/// 解析一行輸出得到的事件。
#[derive(Debug, PartialEq)]
pub enum Out {
    Text(String),
    Search(String),
    /// 執行失敗（訊息）
    Fail(String),
    /// 最後的完整回答（沒收到逐字輸出時才用），也代表這次正常結束
    Final(String),
    /// 正常結束（沒有附完整回答）
    Done,
    /// 不一定致命的錯誤（例如 Codex 重新連線中）：最後沒有正常結束時才當成失敗原因
    Notice(String),
}

fn s(v: &serde_json::Value, ptr: &str) -> String {
    v.pointer(ptr).and_then(|x| x.as_str()).unwrap_or("").to_string()
}

/// Claude Code `--output-format stream-json --include-partial-messages`
pub fn parse_claude(v: &serde_json::Value) -> Vec<Out> {
    match v["type"].as_str() {
        Some("stream_event") => {
            if s(v, "/event/type") == "content_block_delta" && s(v, "/event/delta/type") == "text_delta" {
                return vec![Out::Text(s(v, "/event/delta/text"))];
            }
            vec![]
        }
        Some("assistant") => v
            .pointer("/message/content")
            .and_then(|c| c.as_array())
            .into_iter()
            .flatten()
            .filter(|b| b["type"] == "tool_use" || b["type"] == "server_tool_use")
            .filter(|b| b["name"].as_str().map(|n| n.to_lowercase().contains("search")).unwrap_or(false))
            .map(|b| Out::Search(s(b, "/input/query")))
            .collect(),
        Some("result") => {
            let text = s(v, "/result");
            if v["is_error"].as_bool().unwrap_or(false) || v["subtype"].as_str().is_some_and(|t| t != "success") {
                let msg = if text.is_empty() { s(v, "/subtype") } else { text };
                vec![Out::Fail(msg)]
            } else {
                vec![Out::Final(text)]
            }
        }
        _ => vec![],
    }
}

/// Codex `exec --json`（JSONL）。agent_message 若有 item.updated 就逐段輸出，否則完成時整段輸出。
pub fn parse_codex(v: &serde_json::Value, seen: &mut HashMap<String, String>) -> Vec<Out> {
    let ty = v["type"].as_str().unwrap_or("");
    match ty {
        "item.started" | "item.updated" | "item.completed" => {
            let item = &v["item"];
            let id = item["id"].as_str().unwrap_or("").to_string();
            match item["type"].as_str() {
                Some("web_search") => {
                    // 開始時關鍵字可能還是空的，完成時才有：有關鍵字再報一次
                    let q = item["query"].as_str().map(str::to_string).unwrap_or_else(|| s(item, "/action/query"));
                    let key = format!("search:{id}");
                    if seen.contains_key(&id) && (q.is_empty() || seen.contains_key(&key)) {
                        return vec![];
                    }
                    seen.insert(id, String::new());
                    if !q.is_empty() {
                        seen.insert(key, String::new());
                    }
                    vec![Out::Search(q)]
                }
                Some("agent_message") => {
                    let text = item["text"].as_str().unwrap_or("");
                    let first = !seen.contains_key(&id) && seen.values().any(|t| !t.is_empty());
                    let prev = seen.entry(id).or_default();
                    if text.len() > prev.len() && text.starts_with(prev.as_str()) {
                        let mut tail = text[prev.len()..].to_string();
                        if first && prev.is_empty() {
                            tail.insert(0, '\n');
                        }
                        *prev = text.to_string();
                        vec![Out::Text(tail)]
                    } else {
                        vec![]
                    }
                }
                _ => vec![],
            }
        }
        "turn.failed" => vec![Out::Fail(s(v, "/error/message"))],
        "turn.completed" => vec![Out::Done],
        "error" => vec![Out::Notice(s(v, "/message"))],
        _ => vec![],
    }
}

/// Antigravity CLI `agy -p --output-format stream-json`：
/// `step_update`（`step_type` = `agent_response` 帶 `text_delta`；`tool` 帶 `tool_name`）、最後一行 `result`。
pub fn parse_agy(v: &serde_json::Value) -> Vec<Out> {
    let ev = v["type"].as_str().or_else(|| v["event"].as_str()).unwrap_or("");
    match ev {
        "step_update" => {
            let step = v["step_type"].as_str().unwrap_or("");
            if step == "agent_response" {
                let t = s(v, "/text_delta");
                return if t.is_empty() { vec![] } else { vec![Out::Text(t)] };
            }
            if step == "tool" && v["state"] == "ACTIVE" {
                let name = s(v, "/tool_name").to_lowercase();
                if name.contains("search") {
                    let q = ["/tool_info/query", "/tool_info/args/query", "/tool_info/input/query"]
                        .iter()
                        .map(|p| s(v, p))
                        .find(|q| !q.is_empty())
                        .unwrap_or_default();
                    return vec![Out::Search(q)];
                }
            }
            vec![]
        }
        "result" => {
            let st = v["status"].as_str().unwrap_or("SUCCESS");
            if st.eq_ignore_ascii_case("success") {
                vec![Out::Final(s(v, "/response"))]
            } else {
                let m = v["error"].as_str().map(str::to_string).unwrap_or_else(|| s(v, "/error/message"));
                vec![Out::Fail(if m.is_empty() { st.to_string() } else { m })]
            }
        }
        _ => vec![],
    }
}

/// 一段文字放進 Windows 命令列實際佔的長度：以 UTF-16 計，引號與反斜線會被跳脫成兩個字元。
fn arg_cost(c: char) -> usize {
    c.len_utf16() + usize::from(c == '"' || c == '\\')
}

/// 參數有長度上限（Windows 約 32K 字元）：太長時從最舊的對話開始省略；
/// 只剩一則還是太長就省略中間，保留開頭的指示和最後的問題。
fn fit_arg(req: &ChatRequest, max: usize) -> String {
    let cost = |p: &str| p.chars().map(arg_cost).sum::<usize>();
    let mut r = req.clone();
    loop {
        let p = build_prompt(&r, true);
        if cost(&p) <= max {
            return p;
        }
        if r.messages.len() > 1 {
            r.messages.remove(0);
            continue;
        }
        const GAP: &str = "\n…（中間太長，已省略）…\n";
        let room = max.saturating_sub(cost(GAP));
        let take = |it: &mut dyn Iterator<Item = char>, limit: usize| {
            let mut used = 0;
            it.take_while(|c| {
                used += arg_cost(*c);
                used <= limit
            })
            .collect::<Vec<char>>()
        };
        let head: String = take(&mut p.chars(), room * 3 / 5).into_iter().collect();
        let tail: String = take(&mut p.chars().rev(), room * 2 / 5).into_iter().rev().collect();
        return format!("{head}{GAP}{tail}");
    }
}

/// `agy models` 的輸出轉成模型清單（取每行第一個像模型代號的字）。
pub fn parse_agy_models(out: &str) -> Vec<String> {
    let mut v = vec!["default".to_string()];
    for line in out.lines() {
        let Some(tok) = line.split_whitespace().find(|t| !t.starts_with(['-', '*', '•', '>'])) else { continue };
        let tok = tok.trim_matches(|c: char| c == '`' || c == ',' || c == '"');
        let looks = tok.len() > 2
            && tok.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '.' | '_' | '/'))
            && tok.chars().any(|c| c.is_ascii_digit())
            && tok.contains('-');
        if looks && !v.iter().any(|x| x == tok) {
            v.push(tok.to_string());
        }
    }
    v
}

/// 向 agy 查可用模型（查不到就只有 default，設定頁仍可手動輸入）。
pub async fn agy_models(work: &Path) -> Vec<String> {
    let Some(exe) = find(Provider::AgyCli) else { return models(Provider::AgyCli) };
    let _ = std::fs::create_dir_all(work);
    let mut cmd = command(&exe, work);
    cmd.arg("models").stdin(Stdio::null());
    match tokio::time::timeout(Duration::from_secs(20), cmd.output()).await {
        Ok(Ok(o)) => parse_agy_models(&String::from_utf8_lossy(&o.stdout)),
        _ => models(Provider::AgyCli),
    }
}

/// Gemini CLI `--output-format stream-json`
pub fn parse_gemini(v: &serde_json::Value) -> Vec<Out> {
    match v["type"].as_str() {
        Some("message") if v["role"] == "assistant" => vec![Out::Text(s(v, "/content"))],
        Some("tool_use") if v["tool_name"].as_str().map(|n| n.contains("search")).unwrap_or(false) => {
            vec![Out::Search(s(v, "/parameters/query"))]
        }
        Some("result") if v["status"].as_str().is_some_and(|st| st != "success") => {
            let m = s(v, "/error/message");
            vec![Out::Fail(if m.is_empty() { s(v, "/status") } else { m })]
        }
        Some("result") => vec![Out::Done],
        _ => vec![],
    }
}

fn friendly(p: Provider, raw: &str) -> String {
    crate::errmsg::explain(p, "", raw)
}

/// 執行 CLI 並把輸出轉成事件。回傳完整文字。
pub async fn stream<F: FnMut(Event) + Send>(req: &ChatRequest, work: &Path, mut on_event: F) -> Result<String, String> {
    let p = req.provider;
    let exe = find(p).ok_or_else(|| {
        format!("找不到 {}（{}）。請先安裝並登入，或確認它在 PATH 裡。", display_name(p), exe_name(p))
    })?;
    std::fs::create_dir_all(work).map_err(|e| e.to_string())?;
    let model = req.model.trim();
    let custom_model = !model.is_empty() && model != "default";
    let mut cmd = command(&exe, work);
    // 取消時這個函式會直接被丟掉，用 Drop 刪才不會把提示詞檔留在資料夾裡
    let mut _sys_file: Option<TempFile> = None;
    let prompt = match p {
        Provider::ClaudeCli => {
            // 歌詞會同時跑好幾批：用流水號避免檔名相同、互相蓋掉或刪掉
            static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let f = work.join(format!("system-{}-{}.txt", std::process::id(), SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
            let mut system = req.system.clone();
            if req.json {
                system.push_str("\n\n只輸出指示要求的 JSON（或 JSON Lines）本身，不要加說明文字，也不要用 ``` 程式碼框。");
            }
            std::fs::write(&f, system).map_err(|e| e.to_string())?;
            let tools = if req.search { "WebSearch" } else { "" };
            cmd.args(["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"])
                .args(["--no-session-persistence", "--strict-mcp-config", "--tools", tools])
                .args(["--max-turns", if req.search { "8" } else { "1" }])
                .arg("--system-prompt-file")
                .arg(&f);
            if req.search {
                cmd.args(["--allowedTools", "WebSearch"]);
            }
            if custom_model {
                cmd.args(["--model", model]);
            }
            _sys_file = Some(TempFile(f));
            build_prompt(req, false)
        }
        Provider::CodexCli => {
            cmd.args(["exec", "--json", "--skip-git-repo-check", "--sandbox", "read-only", "--ephemeral"]);
            if custom_model {
                cmd.args(["-m", model]);
            }
            cmd.arg("-");
            build_prompt(req, true)
        }
        Provider::AgyCli => {
            // 無頭模式下需要核准的工具會被自動拒絕（不讀寫檔案、不執行指令），另外再加 --sandbox
            cmd.args(["--output-format", "stream-json", "--sandbox", "--disable-slash-commands"]);
            if custom_model {
                cmd.args(["--model", model]);
            }
            cmd.arg("-p").arg(fit_arg(req, 30_000)).stdin(Stdio::null());
            String::new()
        }
        _ => {
            cmd.args(["--output-format", "stream-json"]);
            if custom_model {
                cmd.args(["-m", model]);
            }
            // -p 的內容會接在 stdin 之後；主要內容都在 stdin
            cmd.args(["-p", "（請依上面的指示回答）"]);
            build_prompt(req, true)
        }
    };
    run(p, cmd, prompt, Duration::from_secs(360), &mut on_event).await
}

struct TempFile(PathBuf);

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// `limit`：一次回答最多等多久（含網路搜尋）。
async fn run(p: Provider, mut cmd: Command, prompt: String, limit: Duration, on_event: &mut (dyn FnMut(Event) + Send)) -> Result<String, String> {
    let mut child = cmd.spawn().map_err(|e| friendly(p, &format!("無法啟動：{e}")))?;
    // 取消（這個函式被丟掉）、逾時或出錯時，連同子程序一起結束
    let tree = crate::proctree::ProcTree::attach(&child);
    // 提示詞在背景寫：CLI 還沒讀完就先輸出或先結束時，邊寫邊讀才不會互相等；
    // 寫不進去代表 CLI 已經結束，原因看它的輸出，不要只回報「管道已關閉」
    if let Some(mut stdin) = child.stdin.take().filter(|_| !prompt.is_empty()) {
        tokio::spawn(async move {
            let _ = stdin.write_all(prompt.as_bytes()).await;
        });
    }
    let stderr = child.stderr.take();
    let err_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut e) = stderr {
            let _ = e.read_to_end(&mut buf).await;
        }
        // 中文 Windows 的 cmd.exe 用 Big5 輸出，不是 UTF-8：能讀多少算多少
        String::from_utf8_lossy(&buf).replace('\u{fffd}', "")
    });
    let mut stdout = BufReader::new(child.stdout.take().ok_or("無法讀取輸出")?);
    let mut full = String::new();
    let mut fail: Option<String> = None;
    let mut notice: Option<String> = None;
    let mut fin: Option<String> = None;
    let mut done = false;
    let mut seen = HashMap::new();
    let read = async {
        let mut line = Vec::new();
        // 收到結束事件就停：有些 CLI 回答完還會在背景待很久才結束
        while !done && fail.is_none() {
            line.clear();
            if !matches!(stdout.read_until(b'\n', &mut line).await, Ok(n) if n > 0) {
                break;
            }
            let Ok(v) = serde_json::from_str::<serde_json::Value>(String::from_utf8_lossy(&line).trim()) else { continue };
            let outs = match p {
                Provider::ClaudeCli => parse_claude(&v),
                Provider::CodexCli => parse_codex(&v, &mut seen),
                Provider::AgyCli => parse_agy(&v),
                _ => parse_gemini(&v),
            };
            for o in outs {
                match o {
                    Out::Text(t) if !t.is_empty() => {
                        full.push_str(&t);
                        on_event(Event::Text(&t));
                    }
                    Out::Text(_) => {}
                    Out::Search(q) => on_event(Event::Search(&q)),
                    Out::Fail(m) => fail = Some(m),
                    Out::Notice(m) => notice = Some(m),
                    Out::Final(t) => {
                        fin = Some(t);
                        done = true;
                    }
                    Out::Done => done = true,
                }
            }
        }
    };
    if tokio::time::timeout(limit, read).await.is_err() {
        return Err(format!("{} 回應逾時。", display_name(p)));
    }
    // 給它幾秒自己收尾；還不結束就由 tree 收掉
    let status = tokio::time::timeout(Duration::from_secs(5), child.wait()).await.ok().and_then(|r| r.ok());
    if let Some(m) = fail {
        return Err(friendly(p, &m));
    }
    if done {
        if status.is_some() {
            tree.release();
        }
        if full.trim().is_empty() {
            let Some(t) = fin.filter(|t| !t.trim().is_empty()) else { return Err(friendly(p, "沒有輸出任何內容")) };
            on_event(Event::Text(&t));
            return Ok(t);
        }
        return Ok(full);
    }
    // 沒收到結束事件：較舊的版本可能不送，正常結束又有內容就照用
    let ok = status.is_some_and(|s| s.success());
    if ok && !full.trim().is_empty() {
        tree.release();
        return Ok(full);
    }
    // 其他情況都是中途失敗，不要把寫到一半的內容當成完整回答
    let err_text = tokio::time::timeout(Duration::from_secs(1), err_task).await.ok().and_then(|r| r.ok()).unwrap_or_default();
    let tail = err_text.lines().filter(|l| !l.trim().is_empty()).collect::<Vec<_>>();
    let tail = tail[tail.len().saturating_sub(6)..].join("\n");
    Err(match notice.filter(|m| !m.is_empty()) {
        Some(m) => friendly(p, &m),
        None if !ok && !tail.is_empty() => friendly(p, &tail),
        None if full.trim().is_empty() => friendly(p, "沒有輸出任何內容"),
        None => format!("{} 執行到一半就結束了，內容沒有寫完，請再試一次（串流中斷）。", display_name(p)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_claude_stream() {
        let d = json!({"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"你好"}}});
        assert_eq!(parse_claude(&d), vec![Out::Text("你好".into())]);
        let t = json!({"type":"assistant","message":{"content":[{"type":"tool_use","name":"WebSearch","input":{"query":"恋死 中文"}}]}});
        assert_eq!(parse_claude(&t), vec![Out::Search("恋死 中文".into())]);
        let e = json!({"type":"result","subtype":"success","is_error":true,"result":"Invalid API key · Please run /login"});
        assert!(matches!(&parse_claude(&e)[0], Out::Fail(m) if m.contains("login")));
    }

    #[test]
    fn parses_codex_updates_once() {
        let mut seen = HashMap::new();
        let a = json!({"type":"item.updated","item":{"id":"i1","type":"agent_message","text":"勉強"}});
        let b = json!({"type":"item.completed","item":{"id":"i1","type":"agent_message","text":"勉強する"}});
        assert_eq!(parse_codex(&a, &mut seen), vec![Out::Text("勉強".into())]);
        assert_eq!(parse_codex(&b, &mut seen), vec![Out::Text("する".into())]);
        assert_eq!(parse_codex(&b, &mut seen), vec![]);
        let w = json!({"type":"item.started","item":{"id":"w1","type":"web_search","query":"鳴潮"}});
        assert_eq!(parse_codex(&w, &mut seen), vec![Out::Search("鳴潮".into())]);
        // 開始時沒有關鍵字、完成時才有
        let w = |t: &str, q: &str| json!({"type":t,"item":{"id":"w2","type":"web_search","query":q}});
        assert_eq!(parse_codex(&w("item.started", ""), &mut seen), vec![Out::Search("".into())]);
        assert_eq!(parse_codex(&w("item.completed", "推し"), &mut seen), vec![Out::Search("推し".into())]);
        assert_eq!(parse_codex(&w("item.completed", "推し"), &mut seen), vec![]);
        let f = json!({"type":"turn.failed","error":{"message":"429 Too Many Requests"}});
        assert_eq!(parse_codex(&f, &mut seen), vec![Out::Fail("429 Too Many Requests".into())]);
    }

    #[test]
    fn parses_gemini_stream() {
        let m = json!({"type":"message","role":"assistant","content":"はい","delta":true});
        assert_eq!(parse_gemini(&m), vec![Out::Text("はい".into())]);
        let u = json!({"type":"message","role":"user","content":"x"});
        assert_eq!(parse_gemini(&u), vec![]);
        let t = json!({"type":"tool_use","tool_name":"google_web_search","parameters":{"query":"推し"}});
        assert_eq!(parse_gemini(&t), vec![Out::Search("推し".into())]);
    }

    #[test]
    fn parses_agy_stream() {
        let d = json!({"type":"step_update","conversation_id":"c","step_index":2,"state":"ACTIVE","step_type":"agent_response","text_delta":"ふふん"});
        assert_eq!(parse_agy(&d), vec![Out::Text("ふふん".into())]);
        let u = json!({"type":"step_update","state":"DONE","step_type":"user_input"});
        assert_eq!(parse_agy(&u), vec![]);
        let t = json!({"type":"step_update","state":"ACTIVE","step_type":"tool","tool_name":"search_web","tool_info":{"query":"鳴潮 中文"}});
        assert_eq!(parse_agy(&t), vec![Out::Search("鳴潮 中文".into())]);
        let ok = json!({"type":"result","status":"SUCCESS","response":"完成"});
        assert_eq!(parse_agy(&ok), vec![Out::Final("完成".into())]);
        let bad = json!({"type":"result","status":"ERROR","error":"authentication required"});
        assert_eq!(parse_agy(&bad), vec![Out::Fail("authentication required".into())]);
        let m = parse_agy_models("Available models:\n  gemini-3.5-flash  (default)\n  gemini-3.1-pro\n  claude-sonnet-4-6\n");
        assert_eq!(m, vec!["default", "gemini-3.5-flash", "gemini-3.1-pro", "claude-sonnet-4-6"]);
    }

    #[test]
    fn every_cli_has_install_command() {
        #[cfg(windows)]
        let expected = [Provider::ClaudeCli, Provider::CodexCli, Provider::GeminiCli];
        #[cfg(not(windows))]
        let expected = [Provider::CodexCli, Provider::GeminiCli];
        for p in expected {
            let c = install_command(p).unwrap();
            assert!(!c.contains('\'') && !c.contains('"') && !c.contains("iex") && !c.contains("irm "));
            assert!(!c.contains("curl") && !c.contains("wget") && !c.contains('|'));
        }
        #[cfg(not(windows))]
        assert!(install_command(Provider::ClaudeCli).is_none());
        assert!(install_command(Provider::AgyCli).is_none() && install_command(Provider::Openai).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn nvm_bins_sorted_newest_first_and_checks_exec_bit() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!("cli-unix-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for v in ["v18.20.4", "v22.14.0", "v20.11.1", "v9.9.9"] {
            std::fs::create_dir_all(dir.join(".nvm/versions/node").join(v).join("bin")).unwrap();
        }
        let bins: Vec<String> = nvm_node_bins(&dir)
            .into_iter()
            .map(|p| p.parent().unwrap().file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(bins, vec!["v22.14.0", "v20.11.1", "v18.20.4", "v9.9.9"]);

        let f = dir.join("dummy");
        std::fs::write(&f, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(!is_executable(&f));
        std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(is_executable(&f));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn agy_prompt_fits_arg() {
        let long = "長".repeat(20_000);
        let req: ChatRequest = serde_json::from_value(json!({
            "provider":"agy-cli","model":"default","system":"SYS",
            "messages":[{"role":"user","content":long},{"role":"assistant","content":"B"},{"role":"user","content":"C"}]
        }))
        .unwrap();
        let p = fit_arg(&req, 10_000);
        assert!(p.chars().count() <= 10_000 && p.ends_with("C") && !p.contains("長長長"));
    }

    #[test]
    fn agy_long_question_keeps_the_end() {
        let q = format!("{}最後的問題", "\"長\"".repeat(5_000));
        let req: ChatRequest = serde_json::from_value(json!({
            "provider":"agy-cli","model":"default","system":"SYS","messages":[{"role":"user","content":q}]
        }))
        .unwrap();
        let p = fit_arg(&req, 10_000);
        assert!(p.starts_with("【系統指示】\nSYS") && p.ends_with("最後的問題"));
        assert!(p.chars().map(arg_cost).sum::<usize>() <= 10_000);
    }

    /// 用 shell 腳本假裝 CLI，跑完整的執行流程。
    #[cfg(target_os = "linux")]
    fn fake(p: Provider, script: &str, prompt: &str, secs: u64) -> (Result<String, String>, String) {
        let mut cmd = command(Path::new("/bin/sh"), Path::new("/tmp"));
        cmd.args(["-c", script]);
        let mut text = String::new();
        let mut ev = |e: Event| if let Event::Text(t) = e { text.push_str(t) };
        let r = tauri::async_runtime::block_on(async { run(p, cmd, prompt.into(), Duration::from_secs(secs), &mut ev).await });
        (r, text)
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn cli_failures_are_not_success() {
        let msg = r#"echo '{"type":"item.completed","item":{"id":"a","type":"agent_message","text":"前半"}}';"#;
        // 輸出一部分後失敗：不能當成完整回答
        let (r, t) = fake(Provider::CodexCli, &format!(r#"{msg} echo '{{"type":"turn.failed","error":{{"message":"429 Too Many Requests"}}}}'; exit 1"#), "", 20);
        assert!(r.unwrap_err().contains("速率限制"));
        assert_eq!(t, "前半");
        assert!(fake(Provider::CodexCli, &format!("{msg} exit 1"), "", 20).0.unwrap_err().contains("執行到一半"));
        // 重新連線的提示後來有正常結束：不算失敗
        let (r, _) = fake(Provider::CodexCli, &format!(r#"echo '{{"type":"error","message":"Reconnecting... 1/5"}}'; {msg} echo '{{"type":"turn.completed"}}'"#), "", 20);
        assert_eq!(r.unwrap(), "前半");
        // 還沒讀完提示就結束：回報 CLI 自己說的原因，不是「管道已關閉」
        let (r, _) = fake(Provider::ClaudeCli, "echo 'Not logged in. Please run /login' >&2; exit 1", &"長".repeat(200_000), 20);
        assert!(r.unwrap_err().contains("重新登入"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn cli_output_does_not_hang() {
        // 先輸出很多內容才讀提示：不會互相卡住；輸出裡夾著不是 UTF-8 的位元組也照讀
        let s = r#"printf '\244\244\n'; head -c 300000 /dev/zero | tr '\0' x; echo; cat >/dev/null; echo '{"type":"result","subtype":"success","result":"好"}'"#;
        let (r, _) = fake(Provider::ClaudeCli, s, &"長".repeat(100_000), 20);
        assert_eq!(r.unwrap(), "好");
        // 回答完還賴著不走
        let t0 = std::time::Instant::now();
        let (r, _) = fake(Provider::ClaudeCli, r#"echo '{"type":"result","subtype":"success","result":"好"}'; sleep 60"#, "", 30);
        assert_eq!(r.unwrap(), "好");
        assert!(t0.elapsed().as_secs() < 15);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn stopping_cli_kills_its_children() {
        let f = std::env::temp_dir().join(format!("zako-tree-{}", std::process::id()));
        let _ = std::fs::remove_file(&f);
        // 外層（像 .cmd）再開一個子程序做事；逾時後子程序也要停，不會留下檔案
        let s = format!("(sleep 3; touch {}) & wait", f.display());
        assert!(fake(Provider::CodexCli, &s, "", 1).0.unwrap_err().contains("逾時"));
        std::thread::sleep(Duration::from_secs(4));
        assert!(!f.exists());
    }

    #[test]
    fn prompt_keeps_history() {
        let req: ChatRequest = serde_json::from_value(json!({
            "provider":"codex-cli","model":"default","system":"SYS","json":true,
            "messages":[{"role":"user","content":"A"},{"role":"assistant","content":"B"},{"role":"user","content":"C"}]
        }))
        .unwrap();
        let p = build_prompt(&req, true);
        assert!(p.starts_with("【系統指示】\nSYS"));
        assert!(p.contains("使用者：A") && p.contains("助理：B") && p.ends_with("【這次的訊息】\nC"));
        assert!(p.contains("JSON"));
    }
}
