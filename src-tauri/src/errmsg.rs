//! 把供應商（API 與本機 CLI）回報的錯誤轉成具體的繁體中文說明（使用者 2026-12-13 要求）。
//! 內部仍用「HTTP 429：…」這種原始字串判斷要不要改走外接搜尋，只在送到前端前才轉換。
//! 說明後面附上精簡的原始訊息（遮罩 key），方便回報問題。

use crate::ai::Provider;

pub fn provider_name(p: Provider) -> &'static str {
    match p {
        Provider::Anthropic => "Claude（Anthropic）",
        Provider::Openai => "OpenAI",
        Provider::Gemini => "Gemini（Google）",
        Provider::Deepseek => "DeepSeek",
        _ => crate::cli::display_name(p),
    }
}

fn has_cjk(s: &str) -> bool {
    s.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c) || ('\u{3040}'..='\u{30ff}').contains(&c))
}

fn any(low: &str, keys: &[&str]) -> bool {
    keys.iter().any(|k| low.contains(k))
}

/// 拆出「HTTP 429：訊息」的狀態碼與訊息。
fn split_status(raw: &str) -> (Option<u16>, &str) {
    if let Some(rest) = raw.strip_prefix("HTTP ") {
        let (code, msg) = rest.split_once('：').unwrap_or((rest, ""));
        if let Ok(c) = code.trim().parse() {
            return (Some(c), msg.trim());
        }
    }
    (None, raw.trim())
}

/// 讀出「retry in 34.07s」的秒數（無條件進位）；沒寫或不是單純秒數（例如 3h12m5s）就回傳 None。
fn retry_secs(low: &str) -> Option<u64> {
    let rest = low.split_once("retry in ")?.1;
    let end = rest.find(|c: char| !c.is_ascii_digit() && c != '.')?;
    if !rest[end..].starts_with('s') {
        return rest[end..].starts_with("ms").then_some(1);
    }
    rest[..end].parse::<f64>().ok().map(|s| s.ceil() as u64)
}

/// 錯誤分類，回傳（說明, 是否附原始訊息）。
fn classify(p: Provider, model: &str, status: Option<u16>, msg: &str) -> String {
    let name = provider_name(p);
    let low = msg.to_lowercase();
    let cli = p.is_cli();
    let st = status.unwrap_or(0);
    let model_txt = if model.is_empty() || model == "default" { "這個模型".to_string() } else { format!("模型「{model}」") };

    // 安全機制擋下（ai.rs 依供應商回報的結束原因加上這個開頭，後面可能是模型的拒答文字）
    if msg.starts_with("content_filter") {
        return format!("{name} 的安全機制擋下了這次請求或回覆（可能是敏感內容，或和有版權的文字太像）：請換個說法，或改用其他模型。");
    }
    if let Some(e) = msg.strip_prefix("串流中斷：") {
        return if any(&e.to_lowercase(), &["timed out", "timeout", "deadline"]) {
            format!("{name} 回應逾時：等了很久都沒有新的內容，請再試一次；常發生時可換較快的模型。")
        } else {
            format!("{name} 的回覆寫到一半連線就中斷了：請再試一次；常發生時請檢查網路，或改用其他模型。")
        };
    }
    // 連線層（還沒拿到 HTTP 回應）
    if let Some(e) = msg.strip_prefix("連線失敗：") {
        let e = e.to_lowercase();
        return if any(&e, &["builder error", "invalid header", "header value"]) {
            format!("{name} 的 API key 含有不該有的字元（例如中文或換行）：請到「設定 › AI 模型」重新貼上正確的 key。")
        } else if any(&e, &["timed out", "timeout", "deadline"]) {
            format!("連線到 {name} 逾時：網路太慢或服務沒有回應，請稍後再試。")
        } else if any(&e, &["dns", "resolve", "no such host", "name or service", "lookup"]) {
            format!("找不到 {name} 的伺服器：請確認電腦有連上網路（或 DNS／代理設定正常）。")
        } else if any(&e, &["certificate", "tls", "ssl", "schannel"]) {
            format!("和 {name} 建立安全連線失敗：可能被防毒軟體、公司網路或代理伺服器攔截，請檢查網路設定。")
        } else {
            format!("無法連上 {name}：請確認網路連線，或稍後再試。")
        };
    }
    if any(&low, &["timed out", "timeout", "deadline exceeded"]) || st == 408 || st == 504 {
        return format!("{name} 回應逾時：這次生成太久沒有結果，請再試一次；常發生時可換較快的模型。");
    }
    // 登入／金鑰
    if st == 401
        || any(&low, &["invalid api key", "invalid x-api-key", "incorrect api key", "api_key_invalid", "api key not valid", "api key not found", "api key expired", "reported as leaked",
            "invalid_api_key", "authentication", "unauthorized", "unauthenticated", "not logged in", "please run /login", "login required", "credential"])
    {
        return if cli {
            format!("{name} 尚未登入或登入已過期：請在終端機執行「{}」重新登入後再試。", crate::cli::exe_name(p))
        } else {
            format!("{name} 的 API key 無效或已被撤銷：請到「設定 › AI 模型」重新貼上正確的 key。")
        };
    }
    // Gemini 免費額度用完的訊息也寫「check your plan and billing details」，不是餘額不足；
    // OpenAI 的速率限制訊息可能附上帳單頁網址，也不是餘額問題
    let gemini_quota = p == Provider::Gemini && low.contains("quota") && !any(&low, &["prepay", "depleted"]);
    let not_balance = gemini_quota || low.contains("rate limit reached");
    if gemini_quota {
        // 「Please retry in 34.1s」：很快就能再用的是每分鐘上限（寫「速率限制」，呼叫端才會自動等一下重試）
        if let Some(s) = retry_secs(&low).filter(|s| *s <= 120) {
            return format!("{name} 回報請求太頻繁（速率限制，免費方案有每分鐘上限）：請等約 {s} 秒再試；等過仍失敗，可能是今天的配額用完了，請明天再試或改用其他模型。");
        }
    }
    // 餘額
    if !not_balance && (st == 402 || any(&low, &["insufficient_quota", "insufficient balance", "insufficient_balance", "credit balance is too low",
        "billing", "payment required", "exceeded your current quota", "out of credits", "depleted"]))
    {
        return format!("{name} 帳戶的餘額或額度不足：請到 {name} 的帳單頁面儲值或確認付款方式；也可以在使用順序加入其他模型當備援。");
    }
    // 配額／速率
    if st == 429 || any(&low, &["rate limit", "rate_limit", "resource_exhausted", "too many requests", "quota", "usage limit"]) {
        return if any(&low, &["per day", "perday", "daily", "free_tier", "free tier", "quota", "usage limit"]) {
            format!("{name} 的使用配額用完了（免費方案常有每日或每分鐘上限）：請稍後或明天再試，或改用其他模型。")
        } else {
            format!("{name} 回報請求太頻繁（速率限制）：請等一分鐘左右再試。")
        };
    }
    // 地區／權限
    if any(&low, &["location is not supported", "unsupported_country", "not available in your country", "region"]) {
        return format!("{name} 不支援你目前所在的地區，請改用其他供應商。");
    }
    if st == 403 || any(&low, &["permission", "forbidden", "not allowed", "access denied", "does not have access"]) {
        return format!("{name} 拒絕存取{model_txt}：帳號可能沒有這個模型或功能的使用權（等級不足、尚未開通或組織限制）。可換其他模型，或到 {name} 的後台確認權限。");
    }
    // 模型不存在
    if st == 404 || any(&low, &["model_not_found", "model not found", "does not exist", "not_found", "unknown model", "invalid model", "no such model", "is not supported for generatecontent"]) {
        return format!("{name} 找不到{model_txt}：可能已下架或名稱打錯。請到「設定 › AI 模型」重新查詢模型清單後再加入。");
    }
    // 內容太長／上限
    if st == 413 || any(&low, &["context length", "context_length", "maximum context", "prompt is too long", "too many tokens", "input is too long", "request too large"]) {
        return format!("這次送給 {name} 的內容超過{model_txt}能處理的長度：請開新對話，或刪掉部分較長的內容再試。");
    }
    if any(&low, &["max_tokens", "max_output_tokens", "maxoutputtokens", "max_completion_tokens"]) {
        return format!("輸出 token 上限超出{model_txt}允許的範圍：請到「設定 › AI 用量」把上限調低一些。");
    }
    // 安全機制
    if any(&low, &["safety", "content_filter", "content policy", "content_policy", "refusal", "blocked", "prohibited"]) {
        return format!("{name} 的安全機制擋下了這次請求或回覆：請換個說法，或改用其他模型。");
    }
    // 伺服器端
    if any(&low, &["high demand", "experiencing high", "at capacity", "over capacity", "try again later"]) {
        return format!("{name} 現在使用的人太多，模型暫時忙不過來（不是你的設定問題）：通常稍等一下再試就好；一直失敗可以在使用順序加入其他模型當備援。");
    }
    if st >= 500 || st == 529 || any(&low, &["overloaded", "unavailable", "internal error", "internal server", "server error", "bad gateway", "service_unavailable"]) {
        return format!("{name} 的伺服器暫時故障或過載（不是你的設定問題）：請稍後再試；使用順序裡有其他模型時會自動改用。");
    }
    if st == 400 || any(&low, &["invalid_request", "invalid request", "invalid argument", "invalid_argument", "bad request"]) {
        return format!("{name} 不接受這次的請求內容（{model_txt}可能不支援某些參數或功能）：可以換個模型再試，若一直發生請回報問題。");
    }
    if cli {
        if let Some(e) = msg.strip_prefix("無法啟動：") {
            return format!("無法啟動 {name}：{e}。請確認已安裝，或到「設定 › AI 模型 › 本機 CLI」按「重新偵測」。");
        }
        if any(&low, &["沒有輸出"]) {
            return format!("{name} 沒有輸出任何內容就結束了：請在終端機手動執行「{}」確認能正常使用。", crate::cli::exe_name(p));
        }
        return format!("{name} 執行失敗。");
    }
    match status {
        Some(c) => format!("{name} 回報錯誤（HTTP {c}）。"),
        None => format!("{name} 回報錯誤。"),
    }
}

/// 送到前端的錯誤說明。已經是 App 自己寫好的中文說明（不是 HTTP／連線錯誤）就原樣回傳。
pub fn explain(p: Provider, model: &str, raw: &str) -> String {
    let (status, msg) = split_status(raw);
    if status.is_none() && has_cjk(raw) && !raw.starts_with("連線失敗：") && !raw.starts_with("串流中斷：") && !raw.starts_with("content_filter") && !raw.starts_with("無法啟動：") && !raw.contains("沒有輸出") {
        return raw.to_string();
    }
    let text = classify(p, model, status, msg);
    let orig = ["連線失敗：", "串流中斷：", "content_filter: "].iter().find_map(|x| msg.strip_prefix(x)).unwrap_or(msg);
    let detail: String = crate::debuglog::mask(orig).chars().take(160).collect();
    let detail = detail.trim();
    if detail.is_empty() || has_cjk(detail) && !detail.starts_with("無法啟動") {
        text
    } else {
        format!("{text}\n（原始訊息：{detail}）")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explains_common_errors() {
        let e = |p, raw: &str| explain(p, "gpt-x", raw);
        assert!(e(Provider::Openai, "HTTP 401：Incorrect API key provided: sk-abc12345678").contains("API key 無效"));
        assert!(!e(Provider::Openai, "HTTP 401：Incorrect API key provided: sk-abc12345678").contains("sk-abc"));
        assert!(e(Provider::Openai, "HTTP 429：You exceeded your current quota").contains("餘額或額度不足"));
        assert!(e(Provider::Anthropic, "HTTP 429：rate_limit_error: Number of requests").contains("速率限制"));
        assert!(e(Provider::Gemini, "HTTP 429：Resource has been exhausted (e.g. check quota).").contains("配額用完"));
        assert!(e(Provider::Deepseek, "HTTP 402：Insufficient Balance").contains("餘額"));
        assert!(e(Provider::Openai, "HTTP 404：The model `gpt-x` does not exist").contains("找不到模型「gpt-x」"));
        assert!(e(Provider::Anthropic, "Overloaded").contains("過載"));
        assert!(e(Provider::Anthropic, "HTTP 529：Overloaded").contains("過載"));
        assert!(e(Provider::Gemini, "HTTP 400：User location is not supported for the API use.").contains("地區"));
        assert!(e(Provider::Anthropic, "HTTP 400：prompt is too long: 250000 tokens > 200000 maximum").contains("長度"));
        assert!(e(Provider::Openai, "連線失敗：error sending request: operation timed out").contains("逾時"));
        assert!(e(Provider::Openai, "連線失敗：dns error: failed to lookup address").contains("網路"));
        assert!(e(Provider::Anthropic, "HTTP 403：permission_error").contains("拒絕存取"));
        assert!(e(Provider::ClaudeCli, "Invalid API key · Please run /login").contains("重新登入"));
        assert!(e(Provider::CodexCli, "429 Too Many Requests").contains("速率限制"));
        assert!(e(Provider::GeminiCli, "無法啟動：program not found").starts_with("無法啟動 Gemini CLI"));
        // Gemini 串流中途的「high demand」（沒有狀態碼或 503）：說明是伺服器忙
        let busy = "This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.";
        assert!(e(Provider::Gemini, busy).contains("忙不過來"));
        assert!(e(Provider::Gemini, &format!("HTTP 503：{busy}")).contains("忙不過來"));
        // Gemini 免費方案的 429 雖然提到 billing，不是餘額不足；幾十秒後能再用的當速率限制（會自動重試）
        let g = "HTTP 429：You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits.\n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 10";
        assert!(e(Provider::Gemini, g).contains("配額用完"));
        let g2 = format!("{g}\nPlease retry in 34.074824224s.");
        assert!(e(Provider::Gemini, &g2).contains("速率限制") && e(Provider::Gemini, &g2).contains("35 秒"));
        assert!(e(Provider::Gemini, &format!("{g}\nPlease retry in 7h12m3s.")).contains("配額用完"));
        assert!(e(Provider::Gemini, "HTTP 429：Your prepayment credits are depleted.").contains("餘額"));
        assert!(e(Provider::Openai, "HTTP 429：Rate limit reached for gpt-x on requests per min. Add a payment method at https://platform.openai.com/account/billing").contains("速率限制"));
        assert!(e(Provider::Gemini, "HTTP 403：Your API key was reported as leaked. Please use another API key.").contains("API key 無效"));
        // 串流中斷、安全機制：說明原因並附原始訊息
        let cut = e(Provider::Gemini, "串流中斷：error decoding response body: connection reset");
        assert!(cut.contains("寫到一半") && cut.contains("connection reset"));
        assert!(e(Provider::Gemini, "content_filter: RECITATION").contains("安全機制"));
        assert!(e(Provider::Openai, "content_filter: 抱歉，我不能回答").contains("安全機制"));
        assert!(e(Provider::Openai, "連線失敗：builder error: failed to parse header value").contains("API key 含有"));
        // App 自己的中文訊息不動
        assert_eq!(e(Provider::Openai, "網路搜尋花太久，請再試一次。"), "網路搜尋花太久，請再試一次。");
        // 不明錯誤仍附原始訊息
        let x = e(Provider::Openai, "HTTP 418：teapot");
        assert!(x.contains("HTTP 418") && x.contains("teapot"));
    }
}
