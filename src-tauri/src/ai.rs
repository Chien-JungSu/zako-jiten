//! 「問ZAKO先生」與詞條生成共用的 AI 供應商層。
//! 三家供應商（Claude / OpenAI / Gemini）統一成同一個串流介面：
//! 呼叫端給 system prompt 與對話訊息，逐段收到文字（真正的逐 token 串流）。

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Anthropic,
    Openai,
    Gemini,
    /// DeepSeek（OpenAI 相容的 Chat Completions；搜尋時改走 Anthropic 相容端點的 deepseek_web_search）
    Deepseek,
    /// 本機已登入的 Claude Code（`claude -p`）
    #[serde(rename = "claude-cli")]
    ClaudeCli,
    /// 本機已登入的 Codex CLI（`codex exec`）
    #[serde(rename = "codex-cli")]
    CodexCli,
    /// 本機已登入的 Gemini CLI（`gemini -p`）
    #[serde(rename = "gemini-cli")]
    GeminiCli,
    /// 本機已登入的 Antigravity CLI（`agy -p`）
    #[serde(rename = "agy-cli")]
    AgyCli,
}

impl Provider {
    pub fn key_name(&self) -> &'static str {
        match self {
            Provider::Anthropic => "anthropic",
            Provider::Openai => "openai",
            Provider::Gemini => "gemini",
            Provider::Deepseek => "deepseek",
            Provider::ClaudeCli => "claude-cli",
            Provider::CodexCli => "codex-cli",
            Provider::GeminiCli => "gemini-cli",
            Provider::AgyCli => "agy-cli",
        }
    }

    /// 本機 CLI 供應商：不用 API key，改在背景執行電腦上已登入的 CLI。
    pub fn is_cli(&self) -> bool {
        matches!(self, Provider::ClaudeCli | Provider::CodexCli | Provider::GeminiCli | Provider::AgyCli)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    /// "user" 或 "assistant"
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ChatRequest {
    pub provider: Provider,
    pub model: String,
    pub system: String,
    pub messages: Vec<ChatMessage>,
    #[serde(default = "default_max_tokens")]
    pub max_tokens: u32,
    /// 要求供應商只輸出 JSON（Gemini / OpenAI 有原生支援；Claude 靠提示詞）
    #[serde(default)]
    pub json: bool,
    /// 開放供應商原生的網路搜尋工具（Claude web_search、OpenAI web_search、Gemini google_search）
    #[serde(default)]
    pub search: bool,
    /// 改用外接搜尋時，先請 AI 列出要查的關鍵字所用的提示詞（集中在前端 prompts.ts）
    #[serde(default)]
    pub plan_system: Option<String>,
    /// 外接搜尋：使用者原本輸入的查詢（第一個關鍵字一定用它，不讓 AI 自己加猜測的人名或作品名）
    #[serde(default)]
    pub search_seed: Option<String>,
    /// 外接搜尋沒結果時改用的寫法（例如日文字形「晩餐歌」）
    #[serde(default)]
    pub search_alts: Vec<String>,
    /// 這次呼叫屬於哪個功能（core、detail、chat、ja、reco…），只用在除錯記錄的用量統計
    #[serde(default)]
    pub label: Option<String>,
    /// 一定要先搜尋（搜尋模式「作品・流行語」）：不經過 AI 判斷，App 直接用原文搜尋，結果附給 AI；
    /// 供應商有內建搜尋時，回答時仍可再用內建搜尋補查
    #[serde(default)]
    pub force_search: bool,
}

fn default_max_tokens() -> u32 {
    4096
}

/// 串流過程中回報給前端的事件。
pub enum Event<'a> {
    /// 新的一段輸出文字
    Text(&'a str),
    /// AI 正在網路搜尋（查詢字串可能是空的）
    Search(&'a str),
    /// 一次 API 呼叫結束時的用量（供應商回報的 token 數）與是否因輸出上限被截斷
    Usage(Usage),
}

/// 供應商回報的 token 用量。`thinking` 是思考 token（Gemini thoughtsTokenCount、OpenAI reasoning_tokens、
/// Claude thinking_tokens），有些供應商把它算在輸出上限裡，上限太低時正文會被擠掉。
/// `output` 一律不含思考 token（OpenAI、DeepSeek、Claude 回報的輸出含思考，這裡先扣掉），兩者相加才是計費的輸出。
#[derive(Debug, Clone, Copy, Default, PartialEq, serde::Serialize)]
pub struct Usage {
    pub input: u64,
    pub output: u64,
    pub thinking: u64,
    pub truncated: bool,
}

fn n(v: &serde_json::Value, ptr: &str) -> Option<u64> {
    v.pointer(ptr).and_then(|x| x.as_u64())
}

/// 從各家串流事件讀出用量（同一次呼叫的事件逐一套用，取最後的值）。
pub fn read_usage(p: Provider, v: &serde_json::Value, u: &mut Usage) {
    match p {
        Provider::Anthropic => {
            if let Some(i) = n(v, "/message/usage/input_tokens") {
                u.input = i + n(v, "/message/usage/cache_read_input_tokens").unwrap_or(0) + n(v, "/message/usage/cache_creation_input_tokens").unwrap_or(0);
            }
            // message_delta 的用量是累計值；有搜尋時輸入會加上搜尋結果，比 message_start 大很多
            if let Some(i) = n(v, "/usage/input_tokens") {
                u.input = i + n(v, "/usage/cache_read_input_tokens").unwrap_or(0) + n(v, "/usage/cache_creation_input_tokens").unwrap_or(0);
            }
            if let Some(o) = n(v, "/usage/output_tokens") {
                u.thinking = n(v, "/usage/output_tokens_details/thinking_tokens").unwrap_or(0);
                u.output = o.saturating_sub(u.thinking);
            }
            if matches!(v.pointer("/delta/stop_reason").and_then(|r| r.as_str()), Some("max_tokens" | "model_context_window_exceeded")) {
                u.truncated = true;
            }
        }
        Provider::Openai | Provider::Deepseek => {
            // Chat Completions（stream_options.include_usage）
            if let Some(i) = n(v, "/usage/prompt_tokens") {
                u.input = i;
                u.thinking = n(v, "/usage/completion_tokens_details/reasoning_tokens").unwrap_or(0);
                u.output = n(v, "/usage/completion_tokens").unwrap_or(0).saturating_sub(u.thinking);
            }
            if v.pointer("/choices/0/finish_reason").and_then(|r| r.as_str()) == Some("length") {
                u.truncated = true;
            }
            // Responses API
            if let Some(i) = n(v, "/response/usage/input_tokens") {
                u.input = i;
                u.thinking = n(v, "/response/usage/output_tokens_details/reasoning_tokens").unwrap_or(0);
                u.output = n(v, "/response/usage/output_tokens").unwrap_or(0).saturating_sub(u.thinking);
            }
            if v.pointer("/response/incomplete_details/reason").and_then(|r| r.as_str()) == Some("max_output_tokens") {
                u.truncated = true;
            }
        }
        Provider::Gemini => {
            if let Some(i) = n(v, "/usageMetadata/promptTokenCount") {
                // 內建搜尋的結果另外算在 toolUsePromptTokenCount
                u.input = i + n(v, "/usageMetadata/toolUsePromptTokenCount").unwrap_or(0);
            }
            if let Some(o) = n(v, "/usageMetadata/candidatesTokenCount") {
                u.output = o;
            }
            if let Some(t) = n(v, "/usageMetadata/thoughtsTokenCount") {
                u.thinking = t;
            }
            if matches!(v.pointer("/candidates/0/finishReason").and_then(|r| r.as_str()), Some("MAX_TOKENS" | "CONTINUATION")) {
                u.truncated = true;
            }
        }
        _ => {}
    }
}

/// 供應商回報的結束方式。
#[derive(Debug, Clone, PartialEq)]
enum End {
    /// 正常結束（含達到輸出上限，另記在 Usage.truncated）
    Done,
    /// 安全機制、版權等原因擋下
    Blocked(String),
    /// 供應商那邊中途停掉
    Broken(String),
}

/// 從串流事件讀出結束原因；還沒結束回傳 None。
fn read_end(p: Provider, v: &serde_json::Value) -> Option<End> {
    let st = |ptr: &str| v.pointer(ptr).and_then(|x| x.as_str()).filter(|x| !x.is_empty());
    match p {
        Provider::Anthropic => match st("/delta/stop_reason") {
            Some("refusal") => Some(End::Blocked(format!("refusal {}", st("/delta/stop_details/explanation").unwrap_or("")).trim().to_string())),
            Some(_) => Some(End::Done),
            None => None,
        },
        Provider::Openai | Provider::Deepseek => match st("/type") {
            Some("response.completed") => Some(End::Done),
            Some("response.failed") => Some(End::Broken("response.failed".into())),
            Some("response.incomplete") => Some(match st("/response/incomplete_details/reason") {
                Some("max_output_tokens") => End::Done,
                Some("content_filter") => End::Blocked("content_filter".into()),
                other => End::Broken(other.unwrap_or("response.incomplete").to_string()),
            }),
            _ => st("/choices/0/finish_reason").map(|r| match r {
                "content_filter" => End::Blocked(r.into()),
                "insufficient_system_resource" | "aborted" => End::Broken(r.into()),
                _ => End::Done,
            }),
        },
        Provider::Gemini => {
            if let Some(b) = st("/promptFeedback/blockReason") {
                return Some(End::Blocked(b.into()));
            }
            st("/candidates/0/finishReason").filter(|r| *r != "FINISH_REASON_UNSPECIFIED").map(|r| match r {
                "STOP" | "MAX_TOKENS" | "CONTINUATION" => End::Done,
                "SAFETY" | "RECITATION" | "LANGUAGE" | "BLOCKLIST" | "PROHIBITED_CONTENT" | "SPII" | "ESCALATION" | "PUP_LIMITED_DISABLED" => {
                    End::Blocked(r.into())
                }
                _ => End::Broken(r.into()),
            })
        }
        _ => None,
    }
}

/// 沒有內容的回覆（例如 DeepSeek 的 JSON 模式偶爾只回空白）：當成失敗，才會重試或換備援模型。
const EMPTY_REPLY: &str = "AI 暫時沒有回覆任何內容，請再試一次；常發生時可換其他模型。";

/// 串流讀完後判斷這次算不算成功：被擋下、中途停掉、沒收到結束訊號就斷線、整段空白都算失敗，
/// 不要把寫到一半的內容當成完整回覆。
fn conclude(req: &ChatRequest, full: String, truncated: bool, end: Option<End>, refusal: &str) -> Result<String, String> {
    if truncated {
        return Ok(full);
    }
    match end {
        Some(End::Blocked(r)) => return Err(format!("content_filter: {r}")),
        Some(End::Broken(r)) => return Err(format!("串流中斷：{r}")),
        // 少數情況供應商漏送結束訊號：JSON 已經完整就照用
        None if !(req.json && serde_json::from_str::<serde_json::Value>(full.trim()).is_ok()) => {
            return Err("串流中斷：stream ended before completion".into());
        }
        _ => {}
    }
    if full.trim().is_empty() {
        return Err(if refusal.is_empty() { EMPTY_REPLY.into() } else { format!("content_filter: {refusal}") });
    }
    Ok(full)
}

/// reqwest 的錯誤只印最外層（「error sending request」），逾時、DNS、憑證這些原因在裡層：全部串起來，
/// 錯誤說明（errmsg）才分得出來。
fn net_err(prefix: &str, e: reqwest::Error) -> String {
    use std::error::Error;
    let timeout = e.is_timeout();
    let e = e.without_url();
    let mut s = e.to_string();
    let mut src = e.source();
    while let Some(x) = src {
        let t = x.to_string();
        if !s.contains(&t) {
            s.push_str(": ");
            s.push_str(&t);
        }
        src = x.source();
    }
    if timeout && !s.contains("timed out") {
        s.push_str(": timed out");
    }
    format!("{prefix}：{s}")
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent("zako-jiten")
        // 連不上時不要一直等
        .connect_timeout(std::time::Duration::from_secs(20))
        // 這麼久完全沒收到資料就當成斷線（思考型模型開口前可能安靜好幾分鐘，所以放寬）
        .read_timeout(std::time::Duration::from_secs(300))
        .build()
        .expect("http client")
}

fn http_err(status: reqwest::StatusCode, body: &str) -> String {
    // 盡量取出供應商回傳的錯誤訊息
    let msg = serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|v| {
            v.pointer("/error/message")
                .or_else(|| v.pointer("/0/error/message"))
                .and_then(|m| m.as_str().map(str::to_string))
        })
        .unwrap_or_else(|| body.chars().take(300).collect());
    format!("HTTP {}：{}", status.as_u16(), msg)
}

/// Claude 4.6 之前的模型只支援基本版網路搜尋工具。
fn claude_search_tool(model: &str) -> serde_json::Value {
    let old = model.starts_with("claude-3")
        || ["-4-0", "-4-1", "-4-5", "-4-2025"].iter().any(|s| model.contains(s));
    let ty = if old { "web_search_20250305" } else { "web_search_20260318" };
    serde_json::json!({"type": ty, "name": "web_search", "max_uses": 4})
}

/// 這次執行期間確定「內建搜尋不能用」的供應商＋模型，之後直接走外接搜尋，不再白跑一趟。
static NO_NATIVE_SEARCH: std::sync::Mutex<Vec<(Provider, String)>> = std::sync::Mutex::new(Vec::new());

fn native_unsupported(req: &ChatRequest) -> bool {
    NO_NATIVE_SEARCH.lock().unwrap().iter().any(|(p, m)| *p == req.provider && *m == req.model)
}

/// 串流呼叫；每收到一段文字或搜尋動作就呼叫 `on_event`。回傳完整文字。
/// 開了搜尋時先用供應商內建的搜尋；模型或方案不支援（還沒輸出就收到 400/403/404/429，
/// 例如 Gemini 免費方案）時，改用外接搜尋（Tavily 或維基百科）查好再交給 AI 回答。
pub async fn stream_chat<F: FnMut(Event) + Send>(
    req: &ChatRequest,
    api_key: &str,
    search_key: Option<String>,
    mut on_event: F,
) -> Result<String, String> {
    if !req.search {
        return run(req, api_key, false, &mut on_event).await;
    }
    if req.force_search && req.search_seed.as_deref().is_some_and(|s| !s.trim().is_empty()) {
        return external_search_chat(req, api_key, search_key.as_deref(), &mut on_event).await;
    }
    let mut native_failed = false;
    if !native_unsupported(req) {
        let mut emitted = false;
        let first = run(req, api_key, true, &mut |ev: Event| {
            emitted = true;
            on_event(ev)
        })
        .await;
        match first {
            Err(e) if !emitted && ["HTTP 400", "HTTP 403", "HTTP 404", "HTTP 429"].iter().any(|c| e.starts_with(c)) => {
                native_failed = true;
            }
            other => return other,
        }
    }
    let r = external_search_chat(req, api_key, search_key.as_deref(), &mut on_event).await;
    // 不開內建搜尋就成功，才確定是內建搜尋不能用；一樣失敗就是別的原因（額度、權限、模型名稱），不要記住
    if native_failed && r.is_ok() {
        mark_no_native(req);
    }
    r
}

fn mark_no_native(req: &ChatRequest) {
    if !native_unsupported(req) {
        NO_NATIVE_SEARCH.lock().unwrap().push((req.provider, req.model.clone()));
    }
}

/// 外接搜尋：1) 請 AI 決定要不要查、查什麼 2) 由 App 搜尋 3) 把結果附在系統提示後串流回答。
async fn external_search_chat(
    req: &ChatRequest,
    api_key: &str,
    search_key: Option<&str>,
    on_event: &mut (dyn FnMut(Event) + Send),
) -> Result<String, String> {
    let direct = req.force_search;
    let last_user = req.messages.iter().rev().find(|m| m.role == "user").map(|m| m.content.clone()).unwrap_or_default();
    let queries = if direct {
        // 不請 AI 判斷要不要查、查什麼：直接用原文（與日文字形）搜尋
        direct_queries(req.search_seed.as_deref(), &req.search_alts)
    } else {
    let plan = ChatRequest {
        provider: req.provider,
        model: req.model.clone(),
        system: req.plan_system.clone().unwrap_or_else(|| {
            "判斷回答使用者的請求前是否需要網路查證。只輸出 JSON：{\"queries\":[\"…\"]}，最多 3 個查詢字串；不需要就給空陣列。".into()
        }),
        messages: vec![ChatMessage { role: "user".into(), content: last_user }],
        max_tokens: 2000,
        json: true,
        search: false,
        plan_system: None,
        search_seed: None,
        search_alts: vec![],
        label: None,
        force_search: false,
    };
    let planned = run(&plan, api_key, false, &mut |ev| {
        if let Event::Usage(u) = ev {
            crate::debuglog::log(&format!("usage[search-plan {:?} {}] in={} out={} think={}", req.provider, req.model, u.input, u.output, u.thinking));
        }
    })
    .await;
    let plan_text = match planned {
        Ok(t) => t,
        // 規劃的回覆不能用（空白、被擋下）：不影響回答，直接用原文查
        Err(e) if !e.starts_with("HTTP ") && !e.starts_with("連線失敗") => String::new(),
        Err(e) => return Err(e),
    };
    seed_queries(parse_queries(&plan_text), req.search_seed.as_deref(), &req.search_alts)
    };

    let mut results = Vec::new();
    let mut errors = Vec::new();
    let mut tried: Vec<String> = Vec::new();
    // 幾個查詢同時搜（使用者 2026-12-15 規格 A：原本一個一個等，DuckDuckGo 慢時每個都吃滿逾時）
    let first: Vec<String> = queries.iter().take(3).cloned().collect();
    for q in &first {
        on_event(Event::Search(q));
        tried.push(q.clone());
    }
    let found = futures_util::future::join_all(first.iter().map(|q| crate::websearch::search(q, search_key))).await;
    for (q, r) in first.iter().zip(found) {
        match r {
            Ok((source, hits)) => {
                crate::debuglog::log(&format!("search[{source}] {q} → {} 筆", hits.len()));
                if !hits.is_empty() {
                    results.push((q.clone(), source, hits));
                }
            }
            Err(e) => {
                crate::debuglog::log(&format!("search {q} → 失敗：{e}"));
                errors.push(e);
            }
        }
    }
    // 都沒有結果：放寬或換寫法再試（原文、日文字形、去掉附加詞），最多再 3 次
    if results.is_empty() && !queries.is_empty() {
        for q in retry_queries(&queries, req.search_seed.as_deref(), &req.search_alts, &tried).into_iter().take(3) {
            on_event(Event::Search(&q));
            tried.push(q.clone());
            match crate::websearch::search(&q, search_key).await {
                Ok((source, hits)) => {
                    crate::debuglog::log(&format!("search(retry)[{source}] {q} → {} 筆", hits.len()));
                    if !hits.is_empty() {
                        results.push((q.clone(), source, hits));
                        break;
                    }
                }
                Err(e) => {
                    crate::debuglog::log(&format!("search(retry) {q} → 失敗：{e}"));
                    errors.push(e);
                }
            }
        }
    }

    let mut answer = req.clone();
    answer.search = false;
    if !results.is_empty() {
        answer.system = format!(
            "{}\n\n【網路搜尋結果】App 已經替你搜尋過了（不要再嘗試呼叫搜尋工具）。回答時以下列結果為準；結果沒有提到、你也沒把握的資訊就明說不確定，不要編造。\n{}",
            req.system,
            crate::websearch::format_results(&results)
        );
    } else if !queries.is_empty() {
        answer.system = format!(
            "{}\n\n【網路搜尋】試過這些關鍵字都沒有取得資料：{}{}。沒把握的資訊請明說不確定，不要編造，也不要自己猜作者或出處。",
            req.system,
            tried.join("、"),
            if errors.is_empty() { String::new() } else { format!("（{}）", errors.join("；")) }
        );
    }
    // 直接搜尋模式：App 搜尋沒有結果時，供應商支援內建搜尋才讓 AI 自己補查；
    // 已經有結果就不再開內建搜尋（使用者 2026-12-15 規格 A：搜尋只做一輪，避免模型再查好幾次）
    let mut native_failed = false;
    if direct && results.is_empty() && !native_unsupported(req) {
        let mut native = answer.clone();
        native.search = true;
        native.system = native.system.replace("（不要再嘗試呼叫搜尋工具）", "（結果不夠時可以再用搜尋工具補查）");
        if native.system == answer.system {
            native.system.push_str("\n\n（App 已經先用原文搜尋過；資料不夠時請再用搜尋工具補查。）");
        }
        let mut emitted = false;
        let r = run(&native, api_key, true, &mut |ev: Event| {
            if !matches!(ev, Event::Usage(_)) {
                emitted = true;
            }
            on_event(ev)
        })
        .await;
        match r {
            Err(e) if !emitted && ["HTTP 400", "HTTP 403", "HTTP 404", "HTTP 429"].iter().any(|c| e.starts_with(c)) => {
                native_failed = true;
            }
            other => return other,
        }
    }
    let r = run(&answer, api_key, false, on_event).await;
    if native_failed && r.is_ok() {
        mark_no_native(req);
    }
    r
}

/// 直接搜尋模式的查詢：日文字形優先，再來是原文，不加任何 AI 猜的詞。
fn direct_queries(seed: Option<&str>, alts: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for q in alts.iter().map(|a| a.trim()).chain(seed.map(str::trim)) {
        if !q.is_empty() && !out.iter().any(|o| o == q) {
            out.push(q.to_string());
        }
    }
    out.truncate(2);
    out
}

/// 第一個查詢一定是使用者的原文（或它的日文字形）；AI 列的查詢沒用到原文時補在最前面。
fn seed_queries(mut queries: Vec<String>, seed: Option<&str>, alts: &[String]) -> Vec<String> {
    let Some(seed) = seed.map(str::trim).filter(|s| !s.is_empty()) else { return queries };
    let forms: Vec<&str> = std::iter::once(seed).chain(alts.iter().map(|a| a.trim())).filter(|s| !s.is_empty()).collect();
    if !queries.first().is_some_and(|q| forms.iter().any(|f| q == f)) {
        // 日文字形優先（日文來源比較多），沒有就用原文
        let first = forms.get(1).copied().unwrap_or(seed).to_string();
        queries.retain(|q| q != &first);
        queries.insert(0, first);
    }
    queries.truncate(3);
    queries
}

/// 都查不到時的備用寫法：原文、日文字形、把查詢裡附加的詞去掉，只留第一個詞。
fn retry_queries(queries: &[String], seed: Option<&str>, alts: &[String], tried: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut push = |q: &str| {
        let q = q.trim();
        if !q.is_empty() && !tried.iter().any(|t| t == q) && !out.iter().any(|t| t == q) {
            out.push(q.to_string());
        }
    };
    if let Some(s) = seed {
        push(s);
    }
    for a in alts {
        push(a);
    }
    for q in queries {
        if let Some(head) = q.split_whitespace().next() {
            push(head);
        }
    }
    out
}

fn parse_queries(text: &str) -> Vec<String> {
    let (Some(a), Some(b)) = (text.find('{'), text.rfind('}')) else { return vec![] };
    if b < a {
        return vec![];
    }
    serde_json::from_str::<serde_json::Value>(&text[a..=b])
        .ok()
        .and_then(|v| v["queries"].as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|q| q.as_str().map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty())
        .collect()
}

async fn run(
    req: &ChatRequest,
    api_key: &str,
    search: bool,
    on_event: &mut (dyn FnMut(Event) + Send),
) -> Result<String, String> {
    match req.provider {
        Provider::Anthropic => run_claude(req, api_key, search, on_event).await,
        // DeepSeek 的搜尋工具在 Anthropic 相容端點最完整（server_tool_use／web_search_tool_result 與 Claude 相同）
        Provider::Deepseek if search => run_claude(req, api_key, search, on_event).await,
        Provider::Openai if search => run_openai_responses(req, api_key, on_event).await,
        _ => {
            let resp = send(build_simple(req, api_key, search)).await?;
            collect_simple(req, resp, on_event).await
        }
    }
}

/// 讀完 Chat Completions／Gemini 的串流。
async fn collect_simple(req: &ChatRequest, resp: reqwest::Response, on_event: &mut (dyn FnMut(Event) + Send)) -> Result<String, String> {
    let mut full = String::new();
    let mut refusal = String::new();
    let mut searched = false;
    let mut usage = Usage::default();
    let mut end = None;
    let read = read_sse(resp, |v| {
        if let Some(err) = sse_error(v) {
            return Err(err);
        }
        read_usage(req.provider, v, &mut usage);
        if let Some(e) = read_end(req.provider, v) {
            end = Some(e);
        }
        if req.provider == Provider::Gemini && !searched {
            if let Some(q) = v.pointer("/candidates/0/groundingMetadata/webSearchQueries/0").and_then(|q| q.as_str()) {
                searched = true;
                on_event(Event::Search(q));
            }
        }
        if let Some(t) = v.pointer("/choices/0/delta/refusal").and_then(|t| t.as_str()) {
            refusal.push_str(t);
        }
        let text = extract_delta(req.provider, v);
        if !text.is_empty() {
            full.push_str(&text);
            on_event(Event::Text(&text));
        }
        Ok(())
    })
    .await;
    // 失敗的呼叫供應商照樣計費，有回報用量就記下來
    if usage != Usage::default() {
        on_event(Event::Usage(usage));
    }
    read?;
    conclude(req, full, usage.truncated, end, &refusal)
}

fn plain_messages(req: &ChatRequest) -> Vec<serde_json::Value> {
    req.messages
        .iter()
        // 空白訊息（例如還沒輸出就中斷的回覆）會讓供應商整個拒絕請求
        .filter(|m| !m.content.trim().is_empty())
        .map(|m| serde_json::json!({"role": m.role, "content": m.content}))
        .collect()
}

/// OpenAI Chat Completions 與 Gemini 的請求。
fn build_simple(req: &ChatRequest, api_key: &str, search: bool) -> reqwest::RequestBuilder {
    let c = client();
    match req.provider {
        Provider::Openai | Provider::Deepseek => {
            let mut msgs = vec![serde_json::json!({"role": "system", "content": req.system})];
            msgs.extend(plain_messages(req));
            let mut body = serde_json::json!({
                "model": req.model,
                "messages": msgs,
                "stream": true,
                "stream_options": {"include_usage": true},
            });
            if req.json {
                body["response_format"] = serde_json::json!({"type": "json_object"});
            }
            let url = if req.provider == Provider::Deepseek {
                // DeepSeek 預設開思考模式（慢、耗 token）；詞典與聊天用一般模式就夠
                body["max_tokens"] = serde_json::json!(req.max_tokens);
                body["thinking"] = serde_json::json!({"type": "disabled"});
                "https://api.deepseek.com/chat/completions"
            } else {
                body["max_completion_tokens"] = serde_json::json!(req.max_tokens);
                "https://api.openai.com/v1/chat/completions"
            };
            c.post(url).bearer_auth(api_key).json(&body)
        }
        _ => {
            let contents: Vec<_> = req
                .messages
                .iter()
                .filter(|m| !m.content.trim().is_empty())
                .map(|m| {
                    let role = if m.role == "assistant" { "model" } else { "user" };
                    serde_json::json!({"role": role, "parts": [{"text": m.content}]})
                })
                .collect();
            let mut gen_cfg = serde_json::json!({ "maxOutputTokens": req.max_tokens });
            // 搜尋與強制 JSON 輸出並用不一定被支援：開搜尋時改靠提示詞要求 JSON
            if req.json && !search {
                gen_cfg["responseMimeType"] = serde_json::json!("application/json");
            }
            let mut body = serde_json::json!({
                "systemInstruction": {"parts": [{"text": req.system}]},
                "contents": contents,
                "generationConfig": gen_cfg,
            });
            if search {
                body["tools"] = serde_json::json!([{"google_search": {}}]);
            }
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:streamGenerateContent?alt=sse",
                urlencoding::encode(&req.model)
            );
            c.post(url).header("x-goog-api-key", api_key).json(&body)
        }
    }
}

async fn send(b: reqwest::RequestBuilder) -> Result<reqwest::Response, String> {
    let resp = b.send().await.map_err(|e| net_err("連線失敗", e))?;
    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(http_err(status, &body));
    }
    Ok(resp)
}

fn sse_error(v: &serde_json::Value) -> Option<String> {
    // OpenAI Responses API 的 error 事件：文件寫的是攤平在最外層（message、code），實際也有包在 error 裡的
    let flat = v["type"] == "error" && v["message"].is_string();
    let err = [v.pointer("/error"), v.pointer("/response/error"), flat.then_some(v)].into_iter().flatten().find(|e| e.is_object())?;
    let msg = err.pointer("/message").and_then(|m| m.as_str())?.to_string();
    // 串流中途的伺服器端錯誤（例如 Gemini 的 503「high demand」）帶上狀態碼，錯誤說明才分得出是伺服器忙。
    // 4xx 不加：那些字串會被拿來判斷要不要改走外接搜尋，維持原本的行為。
    let code = err.pointer("/code").and_then(|c| c.as_u64().or_else(|| c.as_str().and_then(|s| s.parse().ok())));
    let unavailable = err.pointer("/status").and_then(|s| s.as_str()).is_some_and(|s| s == "UNAVAILABLE" || s == "INTERNAL");
    Some(match code {
        Some(c) if c >= 500 => format!("HTTP {c}：{msg}"),
        _ if unavailable => format!("HTTP 503：{msg}"),
        _ => msg,
    })
}

/// 逐一讀出 SSE 事件的 data JSON。
async fn read_sse<F: FnMut(&serde_json::Value) -> Result<(), String>>(
    resp: reqwest::Response,
    mut on_data: F,
) -> Result<(), String> {
    fn feed<F: FnMut(&serde_json::Value) -> Result<(), String>>(event: &str, on_data: &mut F) -> Result<(), String> {
        for line in event.lines() {
            let Some(data) = line.strip_prefix("data:") else { continue };
            let data = data.trim();
            if data.is_empty() || data == "[DONE]" {
                continue;
            }
            let Ok(v) = serde_json::from_str::<serde_json::Value>(data) else { continue };
            on_data(&v)?;
        }
        Ok(())
    }
    let mut buf = String::new();
    let mut stream = resp.bytes_stream();
    let mut pending: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| net_err("串流中斷", e))?;
        // UTF-8 字元可能被切在兩個封包之間
        pending.extend_from_slice(&chunk);
        let valid = match std::str::from_utf8(&pending) {
            Ok(_) => pending.len(),
            Err(e) => e.valid_up_to(),
        };
        buf.push_str(std::str::from_utf8(&pending[..valid]).unwrap_or_default());
        pending.drain(..valid);
        // SSE：事件之間以空行分隔
        if buf.contains("\r\n") {
            buf = buf.replace("\r\n", "\n");
        }
        while let Some(idx) = buf.find("\n\n") {
            let event: String = buf.drain(..idx + 2).collect();
            feed(&event, &mut on_data)?;
        }
    }
    // 最後一個事件後面可能沒有空行
    feed(&buf, &mut on_data)
}

/// 把 Claude 串流事件累積回完整的 content blocks（pause_turn 續跑時要原封不動送回）。
#[derive(Default)]
struct ClaudeTurn {
    blocks: Vec<serde_json::Value>,
    partial_json: Vec<String>,
    stop_reason: Option<String>,
    container: Option<String>,
}

impl ClaudeTurn {
    fn apply(&mut self, v: &serde_json::Value, on_event: &mut (dyn FnMut(Event) + Send), full: &mut String) {
        let ty = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
        let idx = v.get("index").and_then(|i| i.as_u64()).unwrap_or(0) as usize;
        match ty {
            "message_start" => {
                if let Some(id) = v.pointer("/message/container/id").and_then(|c| c.as_str()) {
                    self.container = Some(id.to_string());
                }
            }
            "content_block_start" => {
                while self.blocks.len() <= idx {
                    self.blocks.push(serde_json::Value::Null);
                    self.partial_json.push(String::new());
                }
                self.blocks[idx] = v.get("content_block").cloned().unwrap_or_default();
            }
            "content_block_delta" => {
                let Some(b) = self.blocks.get_mut(idx) else { return };
                let d = &v["delta"];
                match d.get("type").and_then(|t| t.as_str()).unwrap_or("") {
                    "text_delta" => {
                        let t = d["text"].as_str().unwrap_or("");
                        let cur = b["text"].as_str().unwrap_or("").to_string();
                        b["text"] = serde_json::json!(cur + t);
                        if !t.is_empty() {
                            full.push_str(t);
                            on_event(Event::Text(t));
                        }
                    }
                    "thinking_delta" => {
                        let cur = b["thinking"].as_str().unwrap_or("").to_string();
                        b["thinking"] = serde_json::json!(cur + d["thinking"].as_str().unwrap_or(""));
                    }
                    "signature_delta" => b["signature"] = d["signature"].clone(),
                    "input_json_delta" => self.partial_json[idx].push_str(d["partial_json"].as_str().unwrap_or("")),
                    "citations_delta" => {
                        if !b["citations"].is_array() {
                            b["citations"] = serde_json::json!([]);
                        }
                        if let Some(a) = b["citations"].as_array_mut() {
                            a.push(d["citation"].clone());
                        }
                    }
                    _ => {}
                }
            }
            "content_block_stop" => {
                let Some(b) = self.blocks.get_mut(idx) else { return };
                let pj = std::mem::take(&mut self.partial_json[idx]);
                if !pj.is_empty() {
                    if let Ok(input) = serde_json::from_str::<serde_json::Value>(&pj) {
                        b["input"] = input;
                    }
                }
                // DeepSeek 的 open_page、find_in_page 也用同一個工具名稱，不是搜尋
                let is_search = b.pointer("/input/action").and_then(|a| a.as_str()).is_none_or(|a| a == "search");
                if b["type"] == "server_tool_use" && is_search && (b["name"] == "web_search" || b["name"] == "deepseek_web_search") {
                    // Claude：input.query；DeepSeek：input.queries[]
                    let q = b.pointer("/input/query").or_else(|| b.pointer("/input/queries/0")).and_then(|q| q.as_str()).unwrap_or("");
                    on_event(Event::Search(q));
                }
            }
            "message_delta" => {
                if let Some(r) = v.pointer("/delta/stop_reason").and_then(|r| r.as_str()) {
                    self.stop_reason = Some(r.to_string());
                }
                if let Some(id) = v.pointer("/delta/container/id").and_then(|c| c.as_str()) {
                    self.container = Some(id.to_string());
                }
            }
            _ => {}
        }
    }

    /// 送回 API 用的 content（去掉空的文字區塊）。
    fn content(&self) -> Vec<serde_json::Value> {
        self.blocks
            .iter()
            .filter(|b| !b.is_null())
            .filter(|b| !(b["type"] == "text" && b["text"].as_str().unwrap_or("").is_empty()))
            .cloned()
            .collect()
    }
}

async fn run_claude(
    req: &ChatRequest,
    api_key: &str,
    search: bool,
    on_event: &mut (dyn FnMut(Event) + Send),
) -> Result<String, String> {
    let mut msgs = plain_messages(req);
    let mut full = String::new();
    let mut container: Option<String> = None;
    let mut total = Usage::default();
    // 伺服器端搜尋迴圈到上限時會回 pause_turn：把這段回應原封不動接回去再送一次（最多 4 次）
    for _ in 0..5 {
        let deepseek = req.provider == Provider::Deepseek;
        let mut body = serde_json::json!({
            "model": req.model,
            "max_tokens": req.max_tokens,
            "system": req.system,
            "messages": msgs,
            "stream": true,
        });
        if search {
            body["tools"] = if deepseek {
                serde_json::json!([{"type": "deepseek_web_search", "name": "deepseek_web_search"}])
            } else {
                serde_json::json!([claude_search_tool(&req.model)])
            };
        }
        if deepseek {
            body["thinking"] = serde_json::json!({"type": "disabled"});
        }
        if let Some(c) = &container {
            body["container"] = serde_json::json!(c);
        }
        let resp = send(
            client()
                .post(if deepseek { "https://api.deepseek.com/anthropic/v1/messages" } else { "https://api.anthropic.com/v1/messages" })
                .header("x-api-key", api_key)
                .header("anthropic-version", "2023-06-01")
                .json(&body),
        )
        .await?;
        let mut turn = ClaudeTurn::default();
        let mut usage = Usage::default();
        let read = read_claude(resp, &mut turn, &mut usage, on_event, &mut full).await;
        if turn.container.is_some() {
            container = turn.container.clone();
        }
        total.input += usage.input;
        total.output += usage.output;
        total.thinking += usage.thinking;
        total.truncated |= usage.truncated;
        if read.is_err() || turn.stop_reason.as_deref() != Some("pause_turn") {
            if total != Usage::default() {
                on_event(Event::Usage(total));
            }
            return conclude(req, full, total.truncated, read?, "");
        }
        msgs.push(serde_json::json!({"role": "assistant", "content": turn.content()}));
    }
    on_event(Event::Usage(total));
    Err("網路搜尋花太久，請再試一次。".into())
}

/// 讀完 Claude 的一段串流，回傳結束原因。
async fn read_claude(
    resp: reqwest::Response,
    turn: &mut ClaudeTurn,
    usage: &mut Usage,
    on_event: &mut (dyn FnMut(Event) + Send),
    full: &mut String,
) -> Result<Option<End>, String> {
    let mut end = None;
    read_sse(resp, |v| {
        if let Some(err) = sse_error(v) {
            return Err(err);
        }
        read_usage(Provider::Anthropic, v, usage);
        if let Some(e) = read_end(Provider::Anthropic, v) {
            end = Some(e);
        }
        turn.apply(v, on_event, full);
        Ok(())
    })
    .await?;
    Ok(end)
}

/// OpenAI 的網路搜尋只在 Responses API 提供。
async fn run_openai_responses(
    req: &ChatRequest,
    api_key: &str,
    on_event: &mut (dyn FnMut(Event) + Send),
) -> Result<String, String> {
    let body = serde_json::json!({
        "model": req.model,
        "instructions": req.system,
        "input": plain_messages(req),
        "max_output_tokens": req.max_tokens,
        "tools": [{"type": "web_search"}],
        "stream": true,
    });
    let resp = send(client().post("https://api.openai.com/v1/responses").bearer_auth(api_key).json(&body)).await?;
    collect_responses(req, resp, on_event).await
}

/// 讀完 Responses API 的串流。
async fn collect_responses(req: &ChatRequest, resp: reqwest::Response, on_event: &mut (dyn FnMut(Event) + Send)) -> Result<String, String> {
    let mut full = String::new();
    let mut refusal = String::new();
    let mut usage = Usage::default();
    let mut end = None;
    let read = read_sse(resp, |v| {
        read_usage(Provider::Openai, v, &mut usage);
        if let Some(err) = sse_error(v) {
            return Err(err);
        }
        if let Some(e) = read_end(Provider::Openai, v) {
            end = Some(e);
        }
        match v.get("type").and_then(|t| t.as_str()).unwrap_or("") {
            "response.output_text.delta" => {
                let t = v["delta"].as_str().unwrap_or("");
                if !t.is_empty() {
                    full.push_str(t);
                    on_event(Event::Text(t));
                }
            }
            "response.output_item.done" if v.pointer("/item/type").and_then(|t| t.as_str()) == Some("web_search_call") => {
                // 動作有 search、open_page、find_in_page；關鍵字在 queries（舊格式是 query）
                let a = v.pointer("/item/action/type").and_then(|t| t.as_str()).unwrap_or("search");
                if a == "search" {
                    let q = v.pointer("/item/action/query").or_else(|| v.pointer("/item/action/queries/0"));
                    on_event(Event::Search(q.and_then(|q| q.as_str()).unwrap_or("")));
                }
            }
            "response.refusal.delta" => refusal.push_str(v["delta"].as_str().unwrap_or("")),
            _ => {}
        }
        Ok(())
    })
    .await;
    if usage != Usage::default() {
        on_event(Event::Usage(usage));
    }
    read?;
    conclude(req, full, usage.truncated, end, &refusal)
}

fn extract_delta(p: Provider, v: &serde_json::Value) -> String {
    match p {
        Provider::Anthropic => {
            if v.get("type").and_then(|t| t.as_str()) == Some("content_block_delta") {
                v.pointer("/delta/text").and_then(|t| t.as_str()).unwrap_or("").to_string()
            } else {
                String::new()
            }
        }
        Provider::Openai | Provider::Deepseek => v
            .pointer("/choices/0/delta/content")
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_string(),
        Provider::Gemini => v
            .pointer("/candidates/0/content/parts")
            .and_then(|p| p.as_array())
            .map(|parts| {
                parts
                    .iter()
                    // 略過思考過程片段
                    .filter(|p| !p.get("thought").and_then(|t| t.as_bool()).unwrap_or(false))
                    .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
                    .collect::<String>()
            })
            .unwrap_or_default(),
        _ => String::new(),
    }
}

/// 向供應商查詢可用模型清單，讓使用者在設定中挑選（不寫死型號）。
pub async fn list_models(p: Provider, api_key: &str) -> Result<Vec<String>, String> {
    if p.is_cli() {
        return Ok(crate::cli::models(p));
    }
    let c = client();
    let resp = match p {
        Provider::Anthropic => c
            .get("https://api.anthropic.com/v1/models?limit=1000")
            .header("x-api-key", api_key)
            .header("anthropic-version", "2023-06-01"),
        Provider::Openai => c.get("https://api.openai.com/v1/models").bearer_auth(api_key),
        Provider::Deepseek => c.get("https://api.deepseek.com/models").bearer_auth(api_key),
        Provider::Gemini => c
            .get("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000")
            .header("x-goog-api-key", api_key),
        _ => unreachable!("CLI 供應商不查 API"),
    }
    .timeout(std::time::Duration::from_secs(30))
    .send()
    .await
    .map_err(|e| net_err("連線失敗", e))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(http_err(status, &resp.text().await.unwrap_or_default()));
    }
    let body = resp.text().await.map_err(|e| net_err("連線失敗", e))?;
    let v: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    Ok(text_models(p, &v))
}

/// 只留下「輸入文字、輸出文字」、能用來聊天的模型（排除語音、圖片、嵌入、即時語音等）。
pub fn text_models(p: Provider, v: &serde_json::Value) -> Vec<String> {
    const NOT_TEXT: &[&str] = &[
        "audio", "realtime", "transcribe", "tts", "image", "embedding", "embed", "moderation", "dall-e", "whisper",
        "sora", "veo", "imagen", "live", "native-audio", "aqa", "learnlm", "-search", "computer-use", "robotics", "instruct", "deep-research",
    ];
    let ok = |id: &str| !NOT_TEXT.iter().any(|x| id.contains(x));
    let mut ids: Vec<String> = match p {
        Provider::Anthropic => v["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| m["id"].as_str().map(str::to_string))
            .collect(),
        Provider::Deepseek => v["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| m["id"].as_str().map(str::to_string))
            .filter(|id| ok(id) && !id.contains("vision"))
            .collect(),
        Provider::Openai => v["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| m["id"].as_str().map(str::to_string))
            .filter(|id| (id.starts_with("gpt-") || id.starts_with('o') || id.starts_with("chatgpt-")) && ok(id))
            .collect(),
        Provider::Gemini => v["models"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|m| {
                m["supportedGenerationMethods"]
                    .as_array()
                    .map(|a| a.iter().any(|x| x == "generateContent"))
                    .unwrap_or(false)
            })
            .filter_map(|m| m["name"].as_str().map(|n| n.trim_start_matches("models/").to_string()))
            .filter(|id| ok(id))
            .collect(),
        _ => vec![],
    };
    if p != Provider::Anthropic {
        ids.sort();
        ids.reverse();
    }
    ids
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_errors_keep_server_status() {
        let g = serde_json::json!({"error": {"code": 503, "message": "This model is currently experiencing high demand.", "status": "UNAVAILABLE"}});
        assert_eq!(sse_error(&g).unwrap(), "HTTP 503：This model is currently experiencing high demand.");
        let s = serde_json::json!({"error": {"message": "busy", "status": "UNAVAILABLE"}});
        assert_eq!(sse_error(&s).unwrap(), "HTTP 503：busy");
        // 4xx 維持原樣（不影響改走外接搜尋的判斷）
        let b = serde_json::json!({"error": {"code": 400, "message": "bad"}});
        assert_eq!(sse_error(&b).unwrap(), "bad");
        let o = serde_json::json!({"type": "error", "error": {"type": "overloaded_error", "message": "Overloaded"}});
        assert_eq!(sse_error(&o).unwrap(), "Overloaded");
        assert!(sse_error(&serde_json::json!({"text": "hi"})).is_none());
    }

    #[test]
    fn keeps_only_text_models() {
        let g = serde_json::json!({"models": [
            {"name": "models/gemini-3.5-flash", "supportedGenerationMethods": ["generateContent"]},
            {"name": "models/gemini-2.5-flash-preview-tts", "supportedGenerationMethods": ["generateContent"]},
            {"name": "models/gemini-2.5-flash-image", "supportedGenerationMethods": ["generateContent"]},
            {"name": "models/gemini-embedding-001", "supportedGenerationMethods": ["embedContent"]},
            {"name": "models/gemini-live-2.5-flash", "supportedGenerationMethods": ["bidiGenerateContent"]},
            {"name": "models/gemma-3-27b-it", "supportedGenerationMethods": ["generateContent"]}
        ]});
        assert_eq!(text_models(Provider::Gemini, &g), vec!["gemma-3-27b-it", "gemini-3.5-flash"]);
        let o = serde_json::json!({"data": [
            {"id": "gpt-5.2"}, {"id": "gpt-4o-mini-tts"}, {"id": "gpt-image-1"}, {"id": "omni-moderation-latest"},
            {"id": "o4-mini"}, {"id": "text-embedding-3-small"}, {"id": "gpt-realtime"}, {"id": "whisper-1"}
        ]});
        assert_eq!(text_models(Provider::Openai, &o), vec!["o4-mini", "gpt-5.2"]);
    }

    #[test]
    fn extracts_deltas() {
        let a = serde_json::json!({"type":"content_block_delta","delta":{"type":"text_delta","text":"こん"}});
        assert_eq!(extract_delta(Provider::Anthropic, &a), "こん");
        let o = serde_json::json!({"choices":[{"delta":{"content":"にち"}}]});
        assert_eq!(extract_delta(Provider::Openai, &o), "にち");
        let g = serde_json::json!({"candidates":[{"content":{"parts":[{"text":"思考","thought":true},{"text":"は"}]}}]});
        assert_eq!(extract_delta(Provider::Gemini, &g), "は");
    }

    #[test]
    fn seeds_and_retries_queries() {
        let alts = vec!["晩餐歌".to_string()];
        // AI 自己加了猜測的作者：原文的日文字形補在最前面
        let q = seed_queries(vec!["晚餐歌 米津玄師".into()], Some("晚餐歌"), &alts);
        assert_eq!(q, vec!["晩餐歌", "晚餐歌 米津玄師"]);
        let q = seed_queries(vec!["米津玄師 新曲".into(), "a".into(), "b".into()], Some("晚餐歌"), &alts);
        assert_eq!(q, vec!["晩餐歌", "米津玄師 新曲", "a"]);
        let r = retry_queries(&["晩餐歌".into(), "晚餐歌 米津玄師".into()], Some("晚餐歌"), &alts, &["晩餐歌".into(), "晚餐歌 米津玄師".into()]);
        assert_eq!(r, vec!["晚餐歌"]);
    }

    #[test]
    fn parses_planner_queries() {
        assert_eq!(parse_queries("```json\n{\"queries\":[\"鳴潮 ゲーム\",\" \"]}\n```"), vec!["鳴潮 ゲーム"]);
        assert!(parse_queries("{\"queries\":[]}").is_empty());
        assert!(parse_queries("不用查").is_empty());
    }

    #[test]
    fn direct_queries_use_input_only() {
        assert_eq!(direct_queries(Some("晚餐歌"), &["晩餐歌".into()]), vec!["晩餐歌", "晚餐歌"]);
        assert_eq!(direct_queries(Some("推し"), &[]), vec!["推し"]);
        assert!(direct_queries(None, &[]).is_empty());
    }

    #[test]
    fn deepseek_models_and_search_events() {
        let v = serde_json::json!({"object":"list","data":[{"id":"deepseek-flash"},{"id":"deepseek-v4-pro"},{"id":"deepseek-v4-flash-vision-exp"}]});
        assert_eq!(text_models(Provider::Deepseek, &v), vec!["deepseek-v4-pro", "deepseek-flash"]);
        let mut t = ClaudeTurn::default();
        let mut full = String::new();
        let mut qs = vec![];
        for e in [
            serde_json::json!({"type":"content_block_start","index":0,"content_block":{"type":"server_tool_use","id":"s1","name":"deepseek_web_search","input":{}}}),
            serde_json::json!({"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"action\":\"search\",\"queries\":[\"晩餐歌\"]}"}}),
            serde_json::json!({"type":"content_block_stop","index":0}),
        ] {
            t.apply(&e, &mut |ev| if let Event::Search(q) = ev { qs.push(q.to_string()) }, &mut full);
        }
        assert_eq!(qs, vec!["晩餐歌"]);
        let o = serde_json::json!({"choices":[{"delta":{"content":"にち","reasoning_content":"…"}}]});
        assert_eq!(extract_delta(Provider::Deepseek, &o), "にち");
        assert_eq!(serde_json::to_string(&Provider::Deepseek).unwrap(), "\"deepseek\"");
    }

    #[test]
    fn reads_usage_from_each_provider() {
        let mut u = Usage::default();
        read_usage(Provider::Anthropic, &serde_json::json!({"type":"message_start","message":{"usage":{"input_tokens":1200,"cache_read_input_tokens":300}}}), &mut u);
        read_usage(Provider::Anthropic, &serde_json::json!({"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":4000}}), &mut u);
        assert_eq!(u, Usage { input: 1500, output: 4000, thinking: 0, truncated: true });

        let mut u = Usage::default();
        read_usage(Provider::Openai, &serde_json::json!({"choices":[{"delta":{},"finish_reason":"stop"}]}), &mut u);
        read_usage(Provider::Openai, &serde_json::json!({"choices":[],"usage":{"prompt_tokens":900,"completion_tokens":700,"completion_tokens_details":{"reasoning_tokens":200}}}), &mut u);
        assert_eq!(u, Usage { input: 900, output: 500, thinking: 200, truncated: false });

        let mut u = Usage::default();
        read_usage(Provider::Openai, &serde_json::json!({"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"},"usage":{"input_tokens":10,"output_tokens":20}}}), &mut u);
        assert_eq!(u, Usage { input: 10, output: 20, thinking: 0, truncated: true });

        let mut u = Usage::default();
        read_usage(Provider::Gemini, &serde_json::json!({"candidates":[{"finishReason":"MAX_TOKENS"}],"usageMetadata":{"promptTokenCount":800,"candidatesTokenCount":100,"thoughtsTokenCount":3900}}), &mut u);
        assert_eq!(u, Usage { input: 800, output: 100, thinking: 3900, truncated: true });
    }

    /// 開一個只回一次的本機伺服器，把 `chunks` 當成串流內容送出。
    fn serve(chunks: Vec<Vec<u8>>) -> reqwest::Response {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", l.local_addr().unwrap());
        std::thread::spawn(move || {
            let (mut c, _) = l.accept().unwrap();
            let _ = c.read(&mut [0u8; 4096]);
            let _ = c.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n");
            for x in chunks {
                let _ = c.write_all(&x);
                let _ = c.flush();
                std::thread::sleep(std::time::Duration::from_millis(15));
            }
        });
        tauri::async_runtime::block_on(reqwest::Client::builder().no_proxy().build().unwrap().get(url).send()).unwrap()
    }

    fn req(p: &str, json: bool) -> ChatRequest {
        serde_json::from_value(serde_json::json!({"provider":p,"model":"m","system":"s","messages":[{"role":"user","content":"q"}],"json":json})).unwrap()
    }

    fn sse(events: &[serde_json::Value]) -> Vec<Vec<u8>> {
        events.iter().map(|e| format!("data: {e}\n\n").into_bytes()).collect()
    }

    /// 回傳（結果, 收到的文字, 用量, 搜尋字串）
    fn collect(p: &str, json: bool, chunks: Vec<Vec<u8>>) -> (Result<String, String>, String, Option<Usage>, Vec<String>) {
        let (mut text, mut usage, mut qs) = (String::new(), None, vec![]);
        let rq = req(p, json);
        let mut ev = |e: Event| match e {
            Event::Text(t) => text.push_str(t),
            Event::Usage(u) => usage = Some(u),
            Event::Search(q) => qs.push(q.to_string()),
        };
        let resp = serve(chunks);
        let r = tauri::async_runtime::block_on(collect_simple(&rq, resp, &mut ev));
        (r, text, usage, qs)
    }

    #[test]
    fn sse_survives_split_packets_and_missing_last_blank_line() {
        let body = "data: {\"choices\":[{\"delta\":{\"content\":\"勉強\"}}]}\r\n\r\n: keep-alive\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"する\"},\"finish_reason\":\"stop\"}]}";
        // 每 7 個位元組切一段：中文字與 CRLF 都會被切開
        let chunks = body.as_bytes().chunks(7).map(|c| c.to_vec()).collect();
        let (r, text, ..) = collect("openai", false, chunks);
        assert_eq!(r.unwrap(), "勉強する");
        assert_eq!(text, "勉強する");
    }

    #[test]
    fn cut_off_or_blocked_streams_are_errors() {
        let t = |s: &str| serde_json::json!({"choices":[{"delta":{"content":s}}]});
        // 連線提早結束，沒有結束訊號
        let (r, text, ..) = collect("deepseek", false, sse(&[t("寫到一半")]));
        assert!(r.unwrap_err().starts_with("串流中斷"));
        assert_eq!(text, "寫到一半");
        // JSON 已經完整：漏送結束訊號也照用
        assert!(collect("deepseek", true, sse(&[t("{\"a\":1}")])).0.is_ok());
        assert!(collect("deepseek", true, sse(&[t("{\"a\":")])).0.is_err());
        // DeepSeek JSON 模式只回空白
        let blank = serde_json::json!({"choices":[{"delta":{"content":"   "},"finish_reason":"stop"}]});
        assert_eq!(collect("deepseek", true, sse(&[blank])).0.unwrap_err(), EMPTY_REPLY);
        let busy = serde_json::json!({"choices":[{"delta":{},"finish_reason":"insufficient_system_resource"}]});
        assert!(collect("deepseek", false, sse(&[t("a"), busy])).0.unwrap_err().starts_with("串流中斷"));
        // Gemini：提問被擋、回覆途中被擋，用量照樣回報
        let pf = serde_json::json!({"promptFeedback":{"blockReason":"PROHIBITED_CONTENT"},"usageMetadata":{"promptTokenCount":9}});
        let (r, _, u, _) = collect("gemini", false, sse(&[pf]));
        assert!(r.unwrap_err().starts_with("content_filter"));
        assert_eq!(u.unwrap().input, 9);
        let rec = serde_json::json!({"candidates":[{"content":{"parts":[{"text":"歌"}]},"finishReason":"RECITATION"}]});
        assert!(collect("gemini", false, sse(&[rec])).0.unwrap_err().contains("RECITATION"));
        // 達到輸出上限不是錯誤：保留內容並標記截斷
        let len = serde_json::json!({"choices":[{"delta":{},"finish_reason":"length"}],"usage":{"prompt_tokens":1,"completion_tokens":2}});
        let (r, _, u, _) = collect("openai", false, sse(&[t("前半"), len]));
        assert_eq!(r.unwrap(), "前半");
        assert!(u.unwrap().truncated);
        // 模型拒答
        let rf = serde_json::json!({"choices":[{"delta":{"refusal":"I can't"},"finish_reason":"stop"}]});
        assert!(collect("openai", false, sse(&[rf])).0.unwrap_err().contains("I can't"));
    }

    #[test]
    fn responses_api_end_states() {
        let go = |events: &[serde_json::Value]| {
            let (mut usage, mut qs) = (None, vec![]);
            let rq = req("openai", false);
            let resp = serve(sse(events));
            let r = tauri::async_runtime::block_on(collect_responses(&rq, resp, &mut |e: Event| match e {
                Event::Usage(u) => usage = Some(u),
                Event::Search(q) => qs.push(q.to_string()),
                _ => {}
            }));
            (r, usage, qs)
        };
        let search = |a: serde_json::Value| serde_json::json!({"type":"response.output_item.done","item":{"type":"web_search_call","action":a}});
        let (r, u, qs) = go(&[
            search(serde_json::json!({"type":"search","queries":["鳴潮","鳴潮 とは"]})),
            search(serde_json::json!({"type":"open_page","url":"https://x"})),
            serde_json::json!({"type":"response.output_text.delta","delta":"はい"}),
            serde_json::json!({"type":"response.completed","response":{"error":null,"usage":{"input_tokens":5,"output_tokens":9,"output_tokens_details":{"reasoning_tokens":4}}}}),
        ]);
        assert_eq!(r.unwrap(), "はい");
        assert_eq!(qs, vec!["鳴潮"]);
        assert_eq!(u.unwrap(), Usage { input: 5, output: 5, thinking: 4, truncated: false });
        // 思考用完輸出上限、一個字都沒寫：回報截斷，畫面才會提示調高上限
        let (r, u, _) = go(&[serde_json::json!({"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"},"usage":{"input_tokens":5,"output_tokens":9}}})]);
        assert_eq!(r.unwrap(), "");
        assert!(u.unwrap().truncated);
        // 兩種 error 事件格式
        for e in [
            serde_json::json!({"type":"error","code":"server_error","message":"boom","param":null}),
            serde_json::json!({"type":"error","error":{"type":"server_error","code":null,"message":"boom"}}),
        ] {
            assert_eq!(go(&[e]).0.unwrap_err(), "boom");
        }
    }

    #[test]
    fn claude_stream_end_states() {
        let go = |events: &[serde_json::Value]| {
            let (mut turn, mut usage, mut full) = (ClaudeTurn::default(), Usage::default(), String::new());
            let resp = serve(sse(events));
            let end = tauri::async_runtime::block_on(read_claude(resp, &mut turn, &mut usage, &mut |_| {}, &mut full));
            (conclude(&req("anthropic", false), full, usage.truncated, end.unwrap(), ""), usage)
        };
        let start = serde_json::json!({"type":"message_start","message":{"usage":{"input_tokens":2679,"output_tokens":3}}});
        let b = serde_json::json!({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}});
        let d = serde_json::json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"好"}});
        let stop = |r: &str| serde_json::json!({"type":"message_delta","delta":{"stop_reason":r},"usage":{"input_tokens":10682,"output_tokens":510,"output_tokens_details":{"thinking_tokens":10}}});
        let (r, u) = go(&[start.clone(), b.clone(), d.clone(), stop("end_turn")]);
        assert_eq!(r.unwrap(), "好");
        // 搜尋後的輸入以最後的累計值為準；思考和正文分開
        assert_eq!(u, Usage { input: 10682, output: 500, thinking: 10, truncated: false });
        assert!(go(&[start.clone(), b.clone(), d.clone()]).0.unwrap_err().starts_with("串流中斷"));
        assert!(go(&[start.clone(), stop("refusal")]).0.unwrap_err().starts_with("content_filter"));
        assert!(go(&[start, b, d, stop("model_context_window_exceeded")]).1.truncated);
    }

    #[test]
    fn network_errors_keep_the_cause() {
        // 沒有人在聽的埠：reqwest 最外層只有「error sending request」，要看得到裡層原因
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/secret-path", l.local_addr().unwrap());
        drop(l);
        let c = reqwest::Client::builder().no_proxy().build().unwrap();
        let e = net_err("連線失敗", tauri::async_runtime::block_on(async { c.get(url).send().await }).unwrap_err());
        assert!(e.to_lowercase().contains("refused") && !e.contains("secret-path"), "{e}");
        // 伺服器收下連線但不回應
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", l.local_addr().unwrap());
        let c = reqwest::Client::builder().no_proxy().read_timeout(std::time::Duration::from_millis(200)).build().unwrap();
        let e = net_err("連線失敗", tauri::async_runtime::block_on(async { c.get(url).send().await }).unwrap_err());
        assert!(crate::errmsg::explain(Provider::Openai, "", &e).contains("逾時"), "{e}");
    }

    #[test]
    fn drops_blank_messages() {
        let mut r = req("anthropic", false);
        r.messages.push(ChatMessage { role: "assistant".into(), content: " \n".into() });
        assert_eq!(plain_messages(&r).len(), 1);
    }

    #[test]
    fn claude_turn_rebuilds_blocks_for_pause_turn() {
        let evs = [
            serde_json::json!({"type":"message_start","message":{"container":{"id":"c1"}}}),
            serde_json::json!({"type":"content_block_start","index":0,"content_block":{"type":"server_tool_use","id":"s1","name":"web_search","input":{}}}),
            serde_json::json!({"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"query\":\"鳴"}}),
            serde_json::json!({"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"潮\"}"}}),
            serde_json::json!({"type":"content_block_stop","index":0}),
            serde_json::json!({"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}),
            serde_json::json!({"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"{\"a\":"}}),
            serde_json::json!({"type":"content_block_delta","index":1,"delta":{"type":"citations_delta","citation":{"url":"u"}}}),
            serde_json::json!({"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"1}"}}),
            serde_json::json!({"type":"content_block_stop","index":1}),
            serde_json::json!({"type":"content_block_start","index":2,"content_block":{"type":"text","text":""}}),
            serde_json::json!({"type":"message_delta","delta":{"stop_reason":"pause_turn"}}),
        ];
        let mut t = ClaudeTurn::default();
        let mut full = String::new();
        let mut searches = vec![];
        for e in &evs {
            t.apply(e, &mut |ev| if let Event::Search(q) = ev { searches.push(q.to_string()) }, &mut full);
        }
        assert_eq!(full, "{\"a\":1}");
        assert_eq!(searches, vec!["鳴潮"]);
        assert_eq!(t.stop_reason.as_deref(), Some("pause_turn"));
        assert_eq!(t.container.as_deref(), Some("c1"));
        let c = t.content();
        assert_eq!(c.len(), 2);
        assert_eq!(c[0]["input"]["query"], "鳴潮");
        assert_eq!(c[1]["citations"][0]["url"], "u");
    }
}
