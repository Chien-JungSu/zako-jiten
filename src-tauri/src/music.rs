//! 歌詞模式用的外部服務：
//! - LRCLIB（https://lrclib.net，免 key 的公開歌詞資料庫）取完整歌詞。
//! - iTunes Search API（免 key）取 30 秒試聽與 Apple Music 連結。依 Apple 規定只串流播放、
//!   不下載或快取音檔，畫面上標示「試聽由 iTunes 提供」並附回到 Apple Music 的連結。

use serde::Serialize;
use serde_json::Value;

const UA: &str = concat!("zako-jiten/", env!("CARGO_PKG_VERSION"), " (https://github.com/Chien-JungSu/zako-jiten)");

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(UA)
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .expect("http client")
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Lyrics {
    pub id: i64,
    pub track: String,
    pub artist: String,
    pub album: String,
    pub duration: f64,
    pub plain: String,
    pub synced: bool,
}

/// 比對用：轉小寫、去掉空白與常見標點（全形半形都算）。
pub fn norm(s: &str) -> String {
    s.chars()
        .flat_map(|c| c.to_lowercase())
        .map(|c| match c {
            // 全形英數轉半形
            '\u{FF01}'..='\u{FF5E}' => char::from_u32(c as u32 - 0xFEE0).unwrap_or(c),
            _ => c,
        })
        .filter(|c| !c.is_whitespace() && !"!?！？・･.,、。'\"’“”「」『』()（）[]［］-‐–—~〜～/／:：;；&＆*＊#＃♪☆★♡".contains(*c))
        .collect()
}

fn to_lyrics(v: &Value) -> Option<Lyrics> {
    let plain = v.get("plainLyrics").and_then(Value::as_str).unwrap_or("").trim().to_string();
    let synced_text = v.get("syncedLyrics").and_then(Value::as_str).unwrap_or("").trim().to_string();
    // 只有同步歌詞時，把時間標記拿掉當純文字用
    let plain = if plain.is_empty() && !synced_text.is_empty() { strip_lrc(&synced_text) } else { plain };
    if plain.is_empty() || v.get("instrumental").and_then(Value::as_bool).unwrap_or(false) {
        return None;
    }
    Some(Lyrics {
        id: v.get("id").and_then(Value::as_i64).unwrap_or(0),
        track: v.get("trackName").and_then(Value::as_str).unwrap_or("").to_string(),
        artist: v.get("artistName").and_then(Value::as_str).unwrap_or("").to_string(),
        album: v.get("albumName").and_then(Value::as_str).unwrap_or("").to_string(),
        duration: v.get("duration").and_then(Value::as_f64).unwrap_or(0.0),
        plain,
        synced: !synced_text.is_empty(),
    })
}

/// 「[01:23.45] 歌詞」→「歌詞」
pub fn strip_lrc(s: &str) -> String {
    s.lines()
        .map(|l| {
            let mut t = l.trim();
            while t.starts_with('[') {
                match t.find(']') {
                    Some(i) => t = t[i + 1..].trim_start(),
                    None => break,
                }
            }
            t.to_string()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// 從搜尋結果挑最符合的：歌名相同優先，再看演唱者；有歌詞的才算。
pub fn pick(results: &[Value], track: &str, artist: &str) -> Option<Lyrics> {
    let (nt, na) = (norm(track), norm(artist));
    let score = |l: &Lyrics| {
        let (lt, la) = (norm(&l.track), norm(&l.artist));
        let mut s = 0;
        if lt == nt {
            s += 4;
        } else if !nt.is_empty() && (lt.contains(&nt) || nt.contains(&lt)) {
            s += 2;
        }
        if !na.is_empty() {
            if la == na {
                s += 3;
            } else if la.contains(&na) || na.contains(&la) {
                s += 2;
            }
        }
        if l.synced {
            s += 1; // 同步歌詞通常比較完整、有人校對過
        }
        s
    };
    let mut best: Option<(i32, Lyrics)> = None;
    for l in results.iter().filter_map(to_lyrics) {
        let s = score(&l);
        // 歌名完全對不上就不採用，避免拿到別首歌的歌詞
        let lt = norm(&l.track);
        if !(lt == nt || (!nt.is_empty() && (lt.contains(&nt) || nt.contains(&lt)))) {
            continue;
        }
        if best.as_ref().map_or(true, |(b, _)| s > *b) {
            best = Some((s, l));
        }
    }
    best.map(|(_, l)| l)
}

async fn get_json(url: &str, query: &[(&str, &str)]) -> Result<Option<Value>, String> {
    let resp = client().get(url).query(query).send().await.map_err(|e| format!("連不到 LRCLIB：{e}"))?;
    let status = resp.status();
    if status.as_u16() == 404 {
        return Ok(None);
    }
    if !status.is_success() {
        return Err(format!("LRCLIB 暫時無法使用（HTTP {}）", status.as_u16()));
    }
    resp.json::<Value>().await.map(Some).map_err(|e| format!("LRCLIB 回傳的資料無法讀取：{e}"))
}

/// 依歌名與演唱者向 LRCLIB 取歌詞：先精確查詢，再用歌名＋演唱者搜尋，最後只用歌名搜尋。
pub async fn lyrics(track: &str, artist: &str) -> Result<Option<Lyrics>, String> {
    let track = track.trim();
    let artist = artist.trim();
    if track.is_empty() {
        return Ok(None);
    }
    if !artist.is_empty() {
        if let Some(v) = get_json("https://lrclib.net/api/get", &[("track_name", track), ("artist_name", artist)]).await? {
            if let Some(l) = to_lyrics(&v) {
                return Ok(Some(l));
            }
        }
        if let Some(Value::Array(a)) =
            get_json("https://lrclib.net/api/search", &[("track_name", track), ("artist_name", artist)]).await?
        {
            if let Some(l) = pick(&a, track, artist) {
                return Ok(Some(l));
            }
        }
    }
    if let Some(Value::Array(a)) = get_json("https://lrclib.net/api/search", &[("track_name", track)]).await? {
        if let Some(l) = pick(&a, track, artist) {
            return Ok(Some(l));
        }
    }
    Ok(None)
}

/// 使用者輸入就是「歌名」或「歌名 演唱者」（含反過來）時，對得上的才採用。
pub fn input_matches(input: &str, track: &str, artist: &str) -> bool {
    let (q, t, a) = (norm(input), norm(track), norm(artist));
    !q.is_empty() && !t.is_empty() && (q == t || q == format!("{t}{a}") || q == format!("{a}{t}"))
}

/// 提速（使用者 2026-12-15 規格 A）：不經 AI，直接用使用者輸入向 LRCLIB 全文搜尋（q＝歌名、演唱者、專輯都比對）。
/// 只採用歌名（或歌名＋演唱者）和輸入完全對得上的結果，對不上回傳 None，交給 AI 查原名。
pub async fn quick(inputs: &[String]) -> Result<Option<Lyrics>, String> {
    let jobs = inputs.iter().filter(|q| !q.trim().is_empty()).map(|q| async move {
        let r = get_json("https://lrclib.net/api/search", &[("q", q.trim())]).await;
        (q.clone(), r)
    });
    let results = futures_util::future::join_all(jobs).await;
    let mut err = None;
    for (q, r) in results {
        match r {
            Ok(Some(Value::Array(a))) => {
                let mut best: Option<(i32, Lyrics)> = None;
                for l in a.iter().filter_map(to_lyrics) {
                    if !input_matches(&q, &l.track, &l.artist) {
                        continue;
                    }
                    let s = (norm(&q) != norm(&l.track)) as i32 * 2 + l.synced as i32;
                    if best.as_ref().map_or(true, |(b, _)| s > *b) {
                        best = Some((s, l));
                    }
                }
                if let Some((_, l)) = best {
                    return Ok(Some(l));
                }
            }
            Ok(_) => {}
            Err(e) => err = Some(e),
        }
    }
    match err {
        Some(e) if inputs.len() == 1 => Err(e),
        _ => Ok(None),
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Track {
    pub track: String,
    pub artist: String,
    pub album: String,
}

/// iTunes Search API（免 key、回應快）找這首歌的正式歌名與演唱者：輸入要和歌名（或歌名＋演唱者）對得上才採用。
pub async fn identify(input: &str) -> Result<Option<Track>, String> {
    let resp = client()
        .get("https://itunes.apple.com/search")
        .query(&[("term", input.trim()), ("media", "music"), ("entity", "song"), ("country", "JP"), ("limit", "10")])
        .send()
        .await
        .map_err(|e| format!("連不到 iTunes：{e}"))?;
    if !resp.status().is_success() {
        return Ok(None);
    }
    let v: Value = resp.json().await.map_err(|e| format!("iTunes 回傳的資料無法讀取：{e}"))?;
    let list = v.get("results").and_then(Value::as_array).cloned().unwrap_or_default();
    Ok(pick_track(&list, input))
}

pub fn pick_track(results: &[Value], input: &str) -> Option<Track> {
    results.iter().find_map(|v| {
        let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let t = Track { track: s("trackName"), artist: s("artistName"), album: s("collectionName") };
        input_matches(input, &t.track, &t.artist).then_some(t)
    })
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Preview {
    pub track: String,
    pub artist: String,
    pub album: String,
    pub preview_url: String,
    pub store_url: String,
    pub artwork: String,
}

/// 從 iTunes 搜尋結果挑同一首歌的試聽（歌名要對得上；有演唱者時演唱者也要對得上）。
pub fn pick_preview(results: &[Value], track: &str, artist: &str) -> Option<Preview> {
    let (nt, na) = (norm(track), norm(artist));
    let mut best: Option<(i32, Preview)> = None;
    for v in results {
        let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let p = Preview {
            track: s("trackName"),
            artist: s("artistName"),
            album: s("collectionName"),
            preview_url: s("previewUrl"),
            store_url: s("trackViewUrl"),
            artwork: s("artworkUrl100").replace("100x100bb", "300x300bb"),
        };
        if p.preview_url.is_empty() {
            continue;
        }
        let (lt, la) = (norm(&p.track), norm(&p.artist));
        let title_ok = lt == nt || (!nt.is_empty() && (lt.starts_with(&nt) || nt.starts_with(&lt)));
        let artist_ok = na.is_empty() || la == na || la.contains(&na) || na.contains(&la);
        if !title_ok || !artist_ok {
            continue;
        }
        let score = (lt == nt) as i32 * 2 + (!na.is_empty() && la == na) as i32;
        if best.as_ref().map_or(true, |(b, _)| score > *b) {
            best = Some((score, p));
        }
    }
    best.map(|(_, p)| p)
}

pub async fn preview(track: &str, artist: &str) -> Result<Option<Preview>, String> {
    let term = format!("{} {}", track.trim(), artist.trim());
    let resp = client()
        .get("https://itunes.apple.com/search")
        .query(&[("term", term.trim()), ("media", "music"), ("entity", "song"), ("country", "JP"), ("limit", "15")])
        .send()
        .await
        .map_err(|e| format!("連不到 iTunes：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("iTunes 搜尋暫時無法使用（HTTP {}）", resp.status().as_u16()));
    }
    let v: Value = resp.json().await.map_err(|e| format!("iTunes 回傳的資料無法讀取：{e}"))?;
    let list = v.get("results").and_then(Value::as_array).cloned().unwrap_or_default();
    Ok(pick_preview(&list, track, artist))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalize() {
        assert_eq!(norm("Ｙｏｒｕ ni Kakeru!"), "yorunikakeru");
        assert_eq!(norm("夜に駆ける"), "夜に駆ける");
        assert_eq!(norm("tuki."), "tuki");
    }

    #[test]
    fn strips_timestamps() {
        assert_eq!(strip_lrc("[00:12.34] 君の\n[00:15.00][00:20.00]声\n"), "君の\n声");
    }

    #[test]
    fn picks_matching_lyrics() {
        let r = vec![
            json!({"id":1,"trackName":"別の歌","artistName":"tuki.","plainLyrics":"x"}),
            json!({"id":2,"trackName":"晩餐歌","artistName":"someone","plainLyrics":"a"}),
            json!({"id":3,"trackName":"晩餐歌","artistName":"tuki.","plainLyrics":"b","syncedLyrics":"[00:01.00]b"}),
            json!({"id":4,"trackName":"晩餐歌","artistName":"tuki.","instrumental":true}),
        ];
        assert_eq!(pick(&r, "晩餐歌", "tuki").map(|l| l.id), Some(3));
        assert_eq!(pick(&r, "知らない歌", "tuki"), None);
    }

    #[test]
    fn quick_match_rules() {
        assert!(input_matches("夜に駆ける YOASOBI", "夜に駆ける", "YOASOBI"));
        assert!(input_matches("YOASOBI 夜に駆ける", "夜に駆ける", "YOASOBI"));
        assert!(input_matches("夜に駆ける", "夜に駆ける", "YOASOBI"));
        assert!(!input_matches("夜に駆ける", "夜に駆ける (TV size)", "YOASOBI"));
        assert!(!input_matches("晚餐歌", "晩餐歌", "tuki."));
        let r = vec![
            json!({"trackName":"アイドル","artistName":"YOASOBI","collectionName":"アイドル"}),
            json!({"trackName":"夜に駆ける","artistName":"YOASOBI","collectionName":"THE BOOK"}),
        ];
        assert_eq!(pick_track(&r, "夜に駆ける yoasobi").map(|t| t.album), Some("THE BOOK".into()));
    }

    #[test]
    fn picks_preview() {
        let r = vec![
            json!({"trackName":"晩餐歌 (Cover)","artistName":"Other","previewUrl":"u1","trackViewUrl":"s1","artworkUrl100":"a/100x100bb.jpg"}),
            json!({"trackName":"晩餐歌","artistName":"tuki.","previewUrl":"u2","trackViewUrl":"s2","artworkUrl100":"a/100x100bb.jpg"}),
        ];
        let p = pick_preview(&r, "晩餐歌", "tuki.").unwrap();
        assert_eq!(p.preview_url, "u2");
        assert_eq!(p.artwork, "a/300x300bb.jpg");
        assert!(pick_preview(&r, "晩餐歌", "米津玄師").is_none());
    }
}
