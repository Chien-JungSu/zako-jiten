//! 外接網路搜尋：供應商沒有內建搜尋（例如 Gemini 免費方案）時的備案。
//! 依序用 DuckDuckGo（免費、免 key）、Tavily（使用者自填 key，免費每月 1,000 次）、維基百科（免 key）。

use serde_json::Value;

#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent("zako-jiten (desktop dictionary app)")
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .expect("http client")
}

/// 搜尋一個查詢字串。回傳（來源名稱, 結果）。
/// 順序：DuckDuckGo（免費、免 key）→ Tavily（有 key 時）→ 維基百科。前一個失敗或沒結果才換下一個。
pub async fn search(query: &str, tavily_key: Option<&str>) -> Result<(&'static str, Vec<Hit>), String> {
    let mut errors = Vec::new();
    match duckduckgo(query).await {
        Ok(h) if !h.is_empty() => return Ok(("DuckDuckGo", h)),
        Ok(_) => {}
        Err(e) => errors.push(e),
    }
    if let Some(key) = tavily_key.filter(|k| !k.trim().is_empty()) {
        match tavily(query, key).await {
            Ok(h) if !h.is_empty() => return Ok(("Tavily", h)),
            Ok(_) => {}
            Err(e) => errors.push(e),
        }
    }
    // 日文維基找不到時再查中文維基（通行譯名多半在中文條目）
    let mut hits = wikipedia("ja", query).await.unwrap_or_default();
    if hits.len() < 2 {
        hits.extend(wikipedia("zh", query).await.unwrap_or_default());
    }
    if hits.is_empty() && !errors.is_empty() {
        return Err(errors.join("；"));
    }
    Ok(("維基百科", hits))
}

/// DuckDuckGo 的 HTML 版搜尋（與 Python 套件 ddgs 相同的做法）。不是官方 API，可能被限流或擋下，
/// 失敗時由 `search` 改用其他來源。
async fn duckduckgo(query: &str) -> Result<Vec<Hit>, String> {
    let resp = client()
        .post("https://html.duckduckgo.com/html/")
        // DuckDuckGo 常被擋或很慢：3 秒沒回應就換下一個來源（使用者 2026-12-15 規格 A）
        .timeout(std::time::Duration::from_secs(3))
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36")
        .header("Referer", "https://html.duckduckgo.com/")
        .form(&[("q", query), ("b", ""), ("l", "wt-wt")])
        .send()
        .await
        .map_err(|e| format!("DuckDuckGo 連線失敗：{e}"))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    // 被判定為機器人時會回 202 或驗證頁
    if !status.is_success() || status.as_u16() == 202 || body.contains("anomaly-modal") {
        return Err(format!("DuckDuckGo 暫時拒絕搜尋（HTTP {}）", status.as_u16()));
    }
    Ok(parse_duckduckgo(&body))
}

pub fn parse_duckduckgo(html: &str) -> Vec<Hit> {
    use scraper::{ElementRef, Html, Selector};
    let doc = Html::parse_document(html);
    let items = Selector::parse("div.result__body, div.links_main").unwrap();
    let h2 = Selector::parse("h2").unwrap();
    let snippet = Selector::parse(".result__snippet").unwrap();
    let text = |e: ElementRef| e.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: Vec<Hit> = Vec::new();
    for item in doc.select(&items) {
        let Some(title) = item.select(&h2).next().map(text) else { continue };
        // 連結：標題連結或摘要連結，DuckDuckGo 可能包一層 /l/?uddg= 轉址
        let href = item
            .select(&Selector::parse("a").unwrap())
            .filter_map(|a| a.value().attr("href"))
            .find(|h| !h.is_empty())
            .unwrap_or("");
        let url = real_url(href);
        if url.is_empty() || url.contains("duckduckgo.com/y.js") || out.iter().any(|h| h.url == url) {
            continue;
        }
        let snip = item.select(&snippet).next().map(text).unwrap_or_default();
        if snip.is_empty() {
            continue;
        }
        out.push(Hit { title, url, snippet: snip.chars().take(700).collect() });
        if out.len() >= 6 {
            break;
        }
    }
    out
}

fn real_url(href: &str) -> String {
    if let Some(i) = href.find("uddg=") {
        let enc = href[i + 5..].split('&').next().unwrap_or("");
        return urlencoding::decode(enc).map(|s| s.into_owned()).unwrap_or_default();
    }
    if href.starts_with("//") {
        return format!("https:{href}");
    }
    href.to_string()
}

async fn tavily(query: &str, key: &str) -> Result<Vec<Hit>, String> {
    let resp = client()
        .post("https://api.tavily.com/search")
        .bearer_auth(key.trim())
        .json(&serde_json::json!({
            "query": query,
            "search_depth": "basic",
            "max_results": 5,
        }))
        .send()
        .await
        .map_err(|e| format!("Tavily 連線失敗：{e}"))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(match status.as_u16() {
            401 | 403 => "Tavily API key 無效，請到「設定」確認。".into(),
            429 | 432 | 433 => "Tavily 本月免費額度已用完或請求太頻繁。".into(),
            s => format!("Tavily 搜尋失敗（HTTP {s}）"),
        });
    }
    let v: Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
    Ok(parse_tavily(&v))
}

pub fn parse_tavily(v: &Value) -> Vec<Hit> {
    v["results"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| Hit {
            title: r["title"].as_str().unwrap_or("").to_string(),
            url: r["url"].as_str().unwrap_or("").to_string(),
            snippet: r["content"].as_str().unwrap_or("").chars().take(700).collect(),
        })
        .filter(|h| !h.snippet.is_empty())
        .collect()
}

async fn wikipedia(lang: &str, query: &str) -> Result<Vec<Hit>, String> {
    let url = format!(
        "https://{lang}.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search&gsrsearch={}&gsrlimit=3&prop=extracts&exintro=1&explaintext=1&exchars=700&redirects=1",
        urlencoding::encode(query)
    );
    let resp = client().get(url).send().await.map_err(|e| format!("維基百科連線失敗：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("維基百科搜尋失敗（HTTP {}）", resp.status().as_u16()));
    }
    let v: Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(parse_wikipedia(lang, &v))
}

pub fn parse_wikipedia(lang: &str, v: &Value) -> Vec<Hit> {
    let mut pages: Vec<&Value> = v.pointer("/query/pages").and_then(|p| p.as_array()).into_iter().flatten().collect();
    pages.sort_by_key(|p| p["index"].as_i64().unwrap_or(99));
    pages
        .into_iter()
        .filter_map(|p| {
            let title = p["title"].as_str()?.to_string();
            let snippet = p["extract"].as_str().unwrap_or("").trim().to_string();
            if snippet.is_empty() {
                return None;
            }
            let url = format!("https://{lang}.wikipedia.org/wiki/{}", urlencoding::encode(&title.replace(' ', "_")));
            Some(Hit { title, url, snippet })
        })
        .collect()
}

/// 把搜尋結果整理成給 AI 讀的文字。
pub fn format_results(results: &[(String, &'static str, Vec<Hit>)]) -> String {
    let mut s = String::new();
    for (q, source, hits) in results {
        s.push_str(&format!("■ 查詢「{q}」（{source}）\n"));
        if hits.is_empty() {
            s.push_str("（沒有找到結果）\n");
        }
        for (i, h) in hits.iter().enumerate() {
            s.push_str(&format!("{}. {}｜{}\n{}\n", i + 1, h.title, h.url, h.snippet));
        }
        s.push('\n');
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_duckduckgo_html() {
        let html = r#"<html><body><div class="results">
          <div class="result results_links web-result result--ad"><div class="links_main links_deep result__body">
            <h2 class="result__title"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">廣告</a></h2>
            <a class="result__snippet" href="https://duckduckgo.com/y.js?ad=1">ad</a></div></div>
          <div class="result results_links web-result"><div class="links_main links_deep result__body">
            <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.example.jp%2Fazur&amp;rut=x">アズール<b>プロミリア</b> 公式</a></h2>
            <div class="result__extras"></div>
            <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.example.jp%2Fazur">オープンワールド <b>RPG</b>。</a></div></div>
          <div class="result web-result"><div class="links_main result__body">
            <h2 class="result__title"><a class="result__a" href="https://zh.wikipedia.org/wiki/x">蓝色星原</a></h2>
            <a class="result__snippet" href="https://zh.wikipedia.org/wiki/x">中文 介绍</a></div></div>
        </div></body></html>"#;
        let hits = parse_duckduckgo(html);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].title, "アズールプロミリア 公式");
        assert_eq!(hits[0].url, "https://www.example.jp/azur");
        assert_eq!(hits[0].snippet, "オープンワールド RPG。");
        assert_eq!(hits[1].url, "https://zh.wikipedia.org/wiki/x");
    }

    #[test]
    fn parses_tavily_and_wikipedia() {
        let t = serde_json::json!({"results":[{"title":"A","url":"https://a","content":"內容"},{"title":"B","url":"u","content":""}]});
        assert_eq!(parse_tavily(&t), vec![Hit { title: "A".into(), url: "https://a".into(), snippet: "內容".into() }]);
        let w = serde_json::json!({"query":{"pages":[
            {"title":"鳴潮 (ゲーム)","index":2,"extract":"『鳴潮』は…"},
            {"title":"鳴潮","index":1,"extract":"めいちょう"},
            {"title":"空","index":3,"extract":""}
        ]}});
        let hits = parse_wikipedia("ja", &w);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].title, "鳴潮");
        assert!(hits[1].url.ends_with("%E9%B3%B4%E6%BD%AE_%28%E3%82%B2%E3%83%BC%E3%83%A0%29"));
        let f = format_results(&[("鳴潮".into(), "維基百科", hits)]);
        assert!(f.contains("■ 查詢「鳴潮」（維基百科）") && f.contains("1. 鳴潮｜"));
    }
}
