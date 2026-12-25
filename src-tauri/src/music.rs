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
    /// 歌詞的文字系統（使用者 2026-12-15 規格「避免羅馬拼音歌詞」）：只有 `ja` 會被採用；
    /// `romaji`／`other`＝這首歌在 LRCLIB 只找到羅馬拼音或英文等版本，plain 是空的，前端當作查無日文歌詞。
    pub script: Script,
    /// 日文歌詞的來源：plain、synced、mixed（日文行夾羅馬拼音行，已拿掉羅馬拼音行）、lyricsfile（從 lyricsfile 救回）
    pub from: &'static str,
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

/// 歌詞文字系統。
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Script {
    /// 日文原文（可夾英文段落）
    Ja,
    /// 日文行和羅馬拼音行交錯（同一首歌兩種寫法並列）
    Mixed,
    /// 羅馬拼音
    Romaji,
    /// 英文翻譯、中文等其他文字，或沒有內容
    Other,
}

fn is_kana(c: char) -> bool {
    matches!(c, '\u{3041}'..='\u{309F}' | '\u{30A1}'..='\u{30FA}' | '\u{30FC}'..='\u{30FF}' | '\u{31F0}'..='\u{31FF}' | '\u{FF66}'..='\u{FF9D}')
}
fn is_kanji(c: char) -> bool {
    matches!(c, '\u{4E00}'..='\u{9FFF}' | '\u{3400}'..='\u{4DBF}' | '\u{F900}'..='\u{FAFF}' | '々' | '〆')
}

const ONSETS: [&str; 28] = ["ch", "sh", "ts", "ky", "gy", "ny", "hy", "by", "py", "my", "ry", "j", "f", "k", "g", "s", "z", "t", "d", "n", "h", "b", "p", "m", "y", "r", "w", "v"];
fn is_vowel(c: char) -> bool {
    "aiueoāīūēō".contains(c)
}

/// 這個英文字能不能完整拆成日文音節（ka、shi、tsu、kyo、っ的重複子音、ん）。英文單字大多拆不完（the、love、you）。
pub fn romaji_word(w: &str) -> bool {
    let w: Vec<char> = w.to_lowercase().chars().collect();
    if w.is_empty() {
        return false;
    }
    let mut i = 0;
    'outer: while i < w.len() {
        if is_vowel(w[i]) {
            i += 1;
            continue;
        }
        // 促音：kk、tt、ss、pp… 或 tch
        if i + 1 < w.len() && w[i] == w[i + 1] && "kgsztdpbcmfjhrwy".contains(w[i]) {
            i += 1;
        } else if w[i..].starts_with(&['t', 'c', 'h']) {
            i += 1;
        }
        for o in ONSETS {
            let oc: Vec<char> = o.chars().collect();
            if w[i..].starts_with(&oc) && i + oc.len() < w.len() && is_vowel(w[i + oc.len()]) {
                i += oc.len() + 1;
                continue 'outer;
            }
        }
        if w[i] == 'n' {
            i += 1; // ん
            continue;
        }
        return false;
    }
    true
}

fn latin_words(line: &str) -> Vec<&str> {
    line.split(|c: char| !c.is_ascii_alphabetic()).filter(|w| !w.is_empty()).collect()
}

/// 整行都是羅馬拼音（沒有假名漢字、至少兩個字、每個字都拆得成日文音節）。
fn romaji_line(line: &str) -> bool {
    if line.chars().any(|c| is_kana(c) || is_kanji(c)) {
        return false;
    }
    let w = latin_words(line);
    w.len() >= 2 && w.iter().all(|x| romaji_word(x))
}

/// 判定歌詞的文字系統。門檻用 LRCLIB 的實際資料校準（見 tests 與 CLAUDE.md）：
/// - 日文：假名至少 10 個、假名占「假名＋漢字」至少 20%（排除中文翻譯版），
///   而且「含假名或漢字的行」占一半以上，或假名占所有字母（假名＋漢字＋英文字母）15% 以上。
///   英文多的日文歌（Bling-Bang-Bang-Born：日文行 71%、假名占比 26%；SPECIALZ：66%、34%）照樣算日文。
/// - 日文裡整行羅馬拼音的行占 15% 以上＝日文與羅馬拼音並列（Mixed）。
/// - 不是日文時，英文單字有 60% 以上拆得成日文音節＝羅馬拼音（實測羅馬拼音版約 83%，英文翻譯約 26～34%），否則是其他。
pub fn classify(text: &str) -> Script {
    let (mut kana, mut kanji, mut latin, mut lines, mut ja_lines, mut ro_lines) = (0usize, 0usize, 0usize, 0usize, 0usize, 0usize);
    let (mut words, mut ro_words) = (0usize, 0usize);
    for l in text.lines() {
        let k = l.chars().filter(|&c| is_kana(c)).count();
        let h = l.chars().filter(|&c| is_kanji(c)).count();
        let a = l.chars().filter(|c| c.is_ascii_alphabetic()).count();
        if k + h + a == 0 {
            continue;
        }
        lines += 1;
        if k + h > 0 {
            ja_lines += 1;
        }
        if romaji_line(l) {
            ro_lines += 1;
        }
        kana += k;
        kanji += h;
        latin += a;
        for w in latin_words(l) {
            words += 1;
            ro_words += romaji_word(w) as usize;
        }
    }
    if lines == 0 {
        return Script::Other;
    }
    let ja = kana >= 10 && kana * 5 >= kana + kanji && (ja_lines * 2 >= lines || kana * 100 >= 15 * (kana + kanji + latin));
    if ja {
        return if ro_lines * 100 >= 15 * lines { Script::Mixed } else { Script::Ja };
    }
    if words >= 5 && ro_words * 10 >= words * 6 {
        Script::Romaji
    } else {
        Script::Other
    }
}

/// 日文與羅馬拼音並列的歌詞：拿掉整行羅馬拼音的行，剩下的是日文才採用。
fn drop_romaji_lines(text: &str) -> Option<String> {
    let out = text.lines().filter(|l| !romaji_line(l)).collect::<Vec<_>>().join("\n");
    (classify(&out) == Script::Ja).then_some(out)
}

/// LRCLIB 的 lyricsfile（YAML 字串，或物件）裡 lines[].text 的逐行文字；解析不了回傳 None。
/// 羅馬拼音條目的 lyricsfile 常有日文原文（〈怪獣の花唄〉#1408236）。只取最上層 lines 清單的 text，
/// 後面另外附的羅馬拼音段落不會混進來。
pub fn lyricsfile_lines(v: &Value) -> Option<String> {
    let lf = v.get("lyricsfile")?;
    let out: Vec<String> = match lf {
        Value::Object(_) => lf.get("lines")?.as_array()?.iter().map(|x| x.get("text").and_then(Value::as_str).unwrap_or("").to_string()).collect(),
        Value::String(s) => {
            let mut in_lines = false;
            let mut out = Vec::new();
            for l in s.lines() {
                if l.trim_end() == "lines:" {
                    in_lines = true;
                    continue;
                }
                if !in_lines {
                    continue;
                }
                // 另一個最上層的鍵：lines 結束
                if !l.is_empty() && !l.starts_with(' ') && !l.starts_with('-') {
                    break;
                }
                if let Some(rest) = l.strip_prefix("- text:") {
                    out.push(yaml_scalar(rest.trim())?);
                }
            }
            out
        }
        _ => return None,
    };
    let text = out.join("\n").trim().to_string();
    (!text.is_empty()).then_some(text)
}

/// YAML 單行純量：'單引號'（'' 是 '）、"雙引號"（照 JSON 跳脫）或不加引號。
fn yaml_scalar(s: &str) -> Option<String> {
    if let Some(inner) = s.strip_prefix('\'').and_then(|x| x.strip_suffix('\'')) {
        return Some(inner.replace("''", "'"));
    }
    if s.starts_with('"') {
        return serde_json::from_str::<String>(s).ok();
    }
    Some(s.to_string())
}

/// 把一筆 LRCLIB 結果轉成歌詞。plain 與 synced 分開判定，用是日文的那個（plain 優先）；
/// 都不是日文時依序試：拿掉羅馬拼音行、lyricsfile 救援。還是沒有就回傳 script＝romaji／other、plain 空白。
fn to_lyrics(v: &Value) -> Option<Lyrics> {
    if v.get("instrumental").and_then(Value::as_bool).unwrap_or(false) {
        return None;
    }
    // 有些條目的 plainLyrics 也夾著時間標記或 [ti:…] 標籤
    let plain = strip_lrc(v.get("plainLyrics").and_then(Value::as_str).unwrap_or(""));
    let synced_raw = v.get("syncedLyrics").and_then(Value::as_str).unwrap_or("").trim().to_string();
    let synced = strip_lrc(&synced_raw);
    if plain.is_empty() && synced.is_empty() {
        return None;
    }
    let (sp, ss) = (classify(&plain), classify(&synced));
    let (text, script, from) = if sp == Script::Ja {
        (plain, Script::Ja, "plain")
    } else if ss == Script::Ja {
        (synced, Script::Ja, "synced")
    } else if let Some(t) = [(sp, &plain), (ss, &synced)].iter().find(|(s, _)| *s == Script::Mixed).and_then(|(_, t)| drop_romaji_lines(t)) {
        (t, Script::Ja, "mixed")
    } else if let Some(t) = lyricsfile_lines(v).filter(|t| classify(t) == Script::Ja) {
        (t, Script::Ja, "lyricsfile")
    } else {
        let s = if sp == Script::Romaji || ss == Script::Romaji { Script::Romaji } else { Script::Other };
        (String::new(), s, "")
    };
    Some(Lyrics {
        id: v.get("id").and_then(Value::as_i64).unwrap_or(0),
        track: v.get("trackName").and_then(Value::as_str).unwrap_or("").to_string(),
        artist: v.get("artistName").and_then(Value::as_str).unwrap_or("").to_string(),
        album: v.get("albumName").and_then(Value::as_str).unwrap_or("").to_string(),
        duration: v.get("duration").and_then(Value::as_f64).unwrap_or(0.0),
        plain: text,
        synced: !synced_raw.is_empty() && ss == Script::Ja,
        script,
        from,
    })
}

/// 選歌詞的優先順序：原本就是日文（plain／synced）> 拿掉羅馬拼音行或 lyricsfile 救回的日文 > 不採用。
fn tier(l: &Lyrics) -> i32 {
    match (l.script, l.from) {
        (Script::Ja, "plain" | "synced") => 2,
        (Script::Ja, _) => 1,
        _ => 0,
    }
}

/// 「[01:23.45] 歌詞」→「歌詞」
pub fn strip_lrc(s: &str) -> String {
    s.lines()
        .map(|l| {
            let mut t = l.trim();
            // 只拿掉時間標記與 [ti:…] 這類標籤（括號裡有冒號）；[Chorus] 之類的歌詞照留
            while t.starts_with('[') {
                match t.find(']') {
                    Some(i) if t[..i].contains(':') => t = t[i + 1..].trim_start(),
                    _ => break,
                }
            }
            t.to_string()
        })
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

fn is_ja_name(s: &str) -> bool {
    s.chars().any(|c| is_kana(c) || is_kanji(c))
}

/// 演唱者對不對得上：整個相同、互相包含，或合作名單（A×B、A feat. B）裡有同一位。
pub fn artist_matches(a: &str, b: &str) -> bool {
    let hit = |x: &str, y: &str| !x.is_empty() && !y.is_empty() && (x == y || x.contains(y) || y.contains(x));
    if hit(&norm(a), &norm(b)) {
        return true;
    }
    // 英文名的姓名順序與長音寫法不一（Yonezu Kenshi／Kenshi Yonezu、Hanyuu／Hanyu）
    let words = |s: &str| -> Vec<String> {
        let mut w: Vec<String> = s.split_whitespace().map(|x| norm(x).replace("ou", "o").replace("uu", "u").replace("oo", "o")).filter(|x| !x.is_empty()).collect();
        w.sort();
        w
    };
    let (wa, wb) = (words(a), words(b));
    if wa.len() > 1 && wa == wb {
        return true;
    }
    let parts = |s: &str| -> Vec<String> {
        s.to_lowercase()
            .replace("feat.", ",")
            .replace("ft.", ",")
            .split([',', '、', '，', '&', '＆', '×', '/', '／', '・', '•', ';', '(', ')', '（', '）'])
            .map(norm)
            .filter(|p| p.chars().count() >= 2)
            .collect()
    };
    let (pa, pb) = (parts(a), parts(b));
    pa.iter().any(|x| pb.contains(x))
}

/// 演唱者對不上的候選能不能採用（只用歌名搜尋時，〈花〉會拿到 MISIA、ORANGE RANGE 等別首同名歌）：
/// 只有「一邊是日文名、一邊是英文名」（米津玄師／Kenshi Yonezu，程式無法比對）、而且候選裡只有這一位演唱者時才採用。
fn drop_other_artists(list: Vec<Lyrics>, artist: &str) -> Vec<Lyrics> {
    if norm(artist).is_empty() || list.iter().any(|l| tier(l) > 0 && artist_matches(&l.artist, artist)) {
        return if norm(artist).is_empty() { list } else { list.into_iter().filter(|l| artist_matches(&l.artist, artist)).collect() };
    }
    let mut others: Vec<String> = list.iter().filter(|l| tier(l) > 0).map(|l| norm(&l.artist)).collect();
    others.sort();
    others.dedup();
    let one = others.len() == 1;
    list.into_iter()
        .filter(|l| artist_matches(&l.artist, artist) || (one && is_ja_name(&l.artist) != is_ja_name(artist)))
        .collect()
}

/// 從搜尋結果挑最符合的：先看文字系統（日文原文優先，羅馬拼音／英文不採用），同為日文再看歌名、演唱者、同步歌詞。
/// 所有候選都判定完才選，不是先到先贏。對得上歌名的只有羅馬拼音／英文版時，回傳 script≠ja 的那筆（plain 空白）讓前端說明原因。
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
            s += 1; // 同步歌詞通常比較完整、有人校對過（只算日文的同步歌詞）
        }
        // 文字系統的權重高於歌名、演唱者與同步歌詞的總和（最多 8 分）
        s + tier(l) * 100
    };
    let mut best: Option<(i32, Lyrics)> = None;
    // 歌名完全對不上就不採用，避免拿到別首歌的歌詞（只有符號的歌名正規化後是空的，也不算對上）
    let named: Vec<Lyrics> = results
        .iter()
        .filter_map(to_lyrics)
        .filter(|l| {
            let lt = norm(&l.track);
            lt == nt || (!nt.is_empty() && !lt.is_empty() && (lt.contains(&nt) || nt.contains(&lt)))
        })
        .collect();
    for l in drop_other_artists(named, artist) {
        let s = score(&l);
        if best.as_ref().map_or(true, |(b, _)| s > *b) {
            best = Some((s, l));
        }
    }
    best.map(|(_, l)| l)
}

/// 兩個結果取比較好的（日文優先；都不是日文時留第一個，給前端說明用）。
fn better(a: Option<Lyrics>, b: Option<Lyrics>) -> Option<Lyrics> {
    match (a, b) {
        (Some(a), Some(b)) => Some(if tier(&b) > tier(&a) { b } else { a }),
        (a, b) => a.or(b),
    }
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
/// 精確查詢的結果也要判定文字系統：原本就是日文才直接用，否則留著當候選、繼續搜尋日文版
/// （〈怪獣の花唄〉的 /api/get 回的正是羅馬拼音那筆）。
pub async fn lyrics(track: &str, artist: &str) -> Result<Option<Lyrics>, String> {
    let track = track.trim();
    let artist = artist.trim();
    if track.is_empty() {
        return Ok(None);
    }
    let mut got: Option<Lyrics> = None;
    if !artist.is_empty() {
        if let Some(v) = get_json("https://lrclib.net/api/get", &[("track_name", track), ("artist_name", artist)]).await? {
            got = to_lyrics(&v);
            if got.as_ref().is_some_and(|l| tier(l) == 2) {
                return Ok(got);
            }
        }
        if let Some(Value::Array(a)) =
            get_json("https://lrclib.net/api/search", &[("track_name", track), ("artist_name", artist)]).await?
        {
            got = better(got, pick(&a, track, artist));
            if got.as_ref().is_some_and(|l| tier(l) == 2) {
                return Ok(got);
            }
        }
    }
    if let Some(Value::Array(a)) = get_json("https://lrclib.net/api/search", &[("track_name", track)]).await? {
        got = better(got, pick(&a, track, artist));
    }
    Ok(got)
}

/// 同步歌詞的一句：開始時間（秒）與文字；空字串是間奏（上一句到這裡結束）。
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Cue {
    pub t: f64,
    pub text: String,
}

/// 一份時間軸（YouTube 跟唱用）
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Timeline {
    pub id: i64,
    pub duration: f64,
    pub cues: Vec<Cue>,
}

/// 「01:23.45」→ 83.45；[ti:…]、[offset:…] 這類標籤不是時間，回傳 None
fn lrc_time(tag: &str) -> Option<f64> {
    let (m, s) = tag.split_once(':')?;
    let (m, s): (f64, f64) = (m.trim().parse::<u32>().ok()?.into(), s.trim().replace(':', ".").parse().ok()?);
    (0.0..60.0).contains(&s).then_some(m * 60.0 + s)
}

/// LRC 同步歌詞 → 依時間排序的句子；一行有好幾個時間（重複的副歌）就拆成好幾句。
pub fn parse_lrc(s: &str) -> Vec<Cue> {
    let mut out = Vec::new();
    for l in s.lines() {
        let mut rest = l.trim();
        let mut times = Vec::new();
        while let Some((tag, after)) = rest.strip_prefix('[').and_then(|r| r.split_once(']')) {
            let Some(t) = lrc_time(tag) else { break };
            times.push(t);
            rest = after.trim_start();
        }
        out.extend(times.into_iter().map(|t| Cue { t, text: rest.trim().to_string() }));
    }
    out.sort_by(|a, b| a.t.total_cmp(&b.t));
    out
}

fn to_timeline(v: &Value) -> Option<Timeline> {
    let synced = v.get("syncedLyrics").and_then(Value::as_str)?;
    if !matches!(classify(&strip_lrc(synced)), Script::Ja | Script::Mixed) {
        return None;
    }
    let cues = parse_lrc(synced);
    (!cues.is_empty()).then(|| Timeline {
        id: v.get("id").and_then(Value::as_i64).unwrap_or(0),
        duration: v.get("duration").and_then(Value::as_f64).unwrap_or(0.0),
        cues,
    })
}

/// 這首歌的同步歌詞：原本採用的那筆排最前面，其他是歌名與演唱者都對得上的，依長度接近的順序，最多 5 份。
/// 同一首歌不同版本（TV size、現場版）的時間不同，長度差 5 秒以上的不用。
pub fn pick_timelines(own: Option<&Value>, results: &[Value], id: i64, track: &str, artist: &str, duration: f64) -> Vec<Timeline> {
    let mut out: Vec<Timeline> = own.and_then(to_timeline).into_iter().collect();
    let mut rest: Vec<Timeline> = results
        .iter()
        .filter(|v| {
            let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("");
            v.get("id").and_then(Value::as_i64) != Some(id) && norm(s("trackName")) == norm(track) && (norm(artist).is_empty() || artist_matches(s("artistName"), artist))
        })
        .filter_map(to_timeline)
        .filter(|t| duration <= 0.0 || (t.duration - duration).abs() < 5.0)
        .collect();
    rest.sort_by(|a, b| (a.duration - duration).abs().total_cmp(&(b.duration - duration).abs()));
    out.extend(rest);
    out.truncate(5);
    out
}

pub async fn timelines(id: i64, track: &str, artist: &str, duration: f64) -> Result<Vec<Timeline>, String> {
    let own = get_json(&format!("https://lrclib.net/api/get/{id}"), &[]).await;
    let found = get_json("https://lrclib.net/api/search", &[("track_name", track), ("artist_name", artist)]).await;
    // 兩個都失敗才算連不上
    if let (Err(e), Err(_)) = (&own, &found) {
        return Err(e.clone());
    }
    let list = match found {
        Ok(Some(Value::Array(a))) => a,
        _ => Vec::new(),
    };
    Ok(pick_timelines(own.ok().flatten().as_ref(), &list, id, track, artist, duration))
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
    let mut got: Option<Lyrics> = None;
    for (q, r) in results {
        match r {
            Ok(Some(Value::Array(a))) => got = better(got, quick_pick(&a, &q)),
            Ok(_) => {}
            Err(e) => err = Some(e),
        }
        if got.as_ref().is_some_and(|l| tier(l) > 0) {
            return Ok(got);
        }
    }
    match err {
        Some(e) if inputs.len() == 1 && got.is_none() => Err(e),
        _ => Ok(got),
    }
}

/// quick 的選法：輸入要和歌名（或歌名＋演唱者）完全對得上；文字系統優先，其次是「輸入含演唱者」與同步歌詞。
pub fn quick_pick(results: &[Value], q: &str) -> Option<Lyrics> {
    let mut best: Option<(i32, Lyrics)> = None;
    for l in results.iter().filter_map(to_lyrics) {
        if !input_matches(q, &l.track, &l.artist) {
            continue;
        }
        let s = tier(&l) * 100 + (norm(q) != norm(&l.track)) as i32 * 2 + l.synced as i32;
        if best.as_ref().map_or(true, |(b, _)| s > *b) {
            best = Some((s, l));
        }
    }
    best.map(|(_, l)| l)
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
            json!({"id":1,"trackName":"別の歌","artistName":"tuki.","plainLyrics":KAIJU_JA}),
            json!({"id":2,"trackName":"晩餐歌","artistName":"someone","plainLyrics":KAIJU_JA}),
            json!({"id":3,"trackName":"晩餐歌","artistName":"tuki.","plainLyrics":KAIJU_JA,"syncedLyrics":"[00:01.00]思い出すのは君の歌\n[00:02.00]会話よりも鮮明だ\n[00:03.00]いつも探すんだよ"}),
            json!({"id":4,"trackName":"晩餐歌","artistName":"tuki.","instrumental":true}),
        ];
        assert_eq!(pick(&r, "晩餐歌", "tuki").map(|l| l.id), Some(3));
        assert_eq!(pick(&r, "知らない歌", "tuki"), None);
    }

    #[test]
    fn same_title_by_other_artists_is_not_adopted() {
        let e = |id: i64, artist: &str| json!({"id": id, "trackName": "花", "artistName": artist, "plainLyrics": KAIJU_JA});
        // 實例：LRCLIB 用歌名搜〈花〉，沒有藤井風、只有別人的同名歌
        let r = vec![e(1, "MISIA"), e(2, "ORANGE RANGE"), e(3, "中孝介")];
        assert_eq!(pick(&r, "花", "藤井風"), None);
        assert_eq!(pick(&r[2..], "花", "藤井風"), None, "都是日文名、對不上就是別人");
        assert_eq!(pick(&[e(4, "Fujii Kaze"), e(5, "Fujii Kaze")], "花", "藤井風").map(|l| l.id), Some(4), "只有一位英文名的候選：可能是同一人");
        assert_eq!(pick(&r, "花", "").map(|l| l.id), Some(1), "沒有給演唱者時照舊");
        assert!(artist_matches("DAOKO × 米津玄師", "Daoko, Kenshi Yonezu"));
        assert!(artist_matches("ryo (supercell) feat. 初音ミク", "初音ミク"));
        assert!(!artist_matches("Ado", "優里"));
        assert!(artist_matches("Maigo Hanyuu", "Hanyu Maigo"));
        // 歌名只有符號的條目不能當成「包含在歌名裡」
        assert_eq!(pick(&[json!({"id": 6, "trackName": "♡", "artistName": "藤井風", "plainLyrics": KAIJU_JA})], "花", "藤井風"), None);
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

    // ---- 羅馬拼音歌詞（使用者 2026-12-15 規格）：fixture 取自 LRCLIB 實際資料的開頭幾行，不打真實 API ----
    const KAIJU_JA: &str = "思い出すのは君の歌\n会話よりも鮮明だ\nどこに行ってしまったの\nいつも探すんだよ\n思い出すのは\n君の歌\n歌い笑う顔が鮮明だ\n君に似合うんだよ";
    const KAIJU_RO: &str = "Omoidasu no wa kimi no uta\nKaiwa yori mo senmei da\nDoko ni itte shimatta no\nItsumo sagasun da yo\nOmoidasu no wa\nKimi no uta\nUtai warau kao ga senmei da\nKimi ni niau n da yo";
    const KAIJU_LF: &str = "version: '1.0'\nmetadata:\n  title: 怪獣の花唄\n  artist: Vaundy\n  language: ja\nlines:\n- text: 思い出すのは君の歌\n  start_ms: 212\n  words:\n  - text: 思い出すのは君の歌\n    start_ms: 212\n- text: 会話よりも鮮明だ\n  start_ms: 3467\n- text: ''\n- text: どこに行ってしまったの\n- text: \"いつも探すんだよ\"\nromanization:\n  - Omoidasu no wa kimi no uta\n";
    const MIXED_EN: &str = "(Yeah, born)\nチート、gifted、荒くれ\nBling-bang-bang, bling-bang-bang-born\nBling-bang-bang, bling-bang-bang-born\n一番勝者は誰だ\n文句なしの最強だ\nI'm the one, I'm the one\n死ぬほど眩しい";
    const EN: &str = "The smile that conquers the media\nThe mysterious secret that keeps them guessing\nEverything about her is so alluring\nYou're my savior, you're my saving grace\nYou're the perfect idol";
    const ZH: &str = "回想起來的是你的歌\n比對話還要鮮明\n你到底去了哪裡\n我總是在尋找";

    fn entry(id: i64, plain: &str, synced: &str) -> Value {
        let synced = synced.lines().enumerate().map(|(i, l)| format!("[00:{i:02}.00] {l}")).collect::<Vec<_>>().join("\n");
        json!({"id": id, "trackName": "怪獣の花唄", "artistName": "Vaundy", "albumName": "strobo", "plainLyrics": plain, "syncedLyrics": synced})
    }

    #[test]
    fn classifies_scripts() {
        assert_eq!(classify(KAIJU_JA), Script::Ja);
        assert_eq!(classify(KAIJU_RO), Script::Romaji);
        assert_eq!(classify(MIXED_EN), Script::Ja, "英文副歌多的日文歌不能誤殺");
        assert_eq!(classify(EN), Script::Other, "英文翻譯版不採用");
        assert_eq!(classify(ZH), Script::Other, "中文翻譯（沒有假名）不採用");
        // 日文行和羅馬拼音行交錯（實例：〈アイドル〉#2116394）
        let inter = KAIJU_JA.lines().zip(KAIJU_RO.lines()).flat_map(|(a, b)| [a, b]).collect::<Vec<_>>().join("\n");
        assert_eq!(classify(&inter), Script::Mixed);
        assert_eq!(drop_romaji_lines(&inter).as_deref(), Some(KAIJU_JA));
        assert!(romaji_word("shimatta") && romaji_word("sagasun") && romaji_word("kyou") && romaji_word("tsuzuku"));
        assert!(!romaji_word("the") && !romaji_word("love") && !romaji_word("smile") && !romaji_word("oh"));
    }

    #[test]
    fn plain_and_synced_judged_separately() {
        // plain 羅馬拼音、synced 日文 → 用 synced
        let l = to_lyrics(&entry(1, KAIJU_RO, KAIJU_JA)).unwrap();
        assert_eq!((l.script, l.from, l.synced), (Script::Ja, "synced", true));
        assert!(l.plain.starts_with("思い出すのは"));
        // plain 日文、synced 羅馬拼音 → 用 plain，不算同步歌詞
        let l = to_lyrics(&entry(2, KAIJU_JA, KAIJU_RO)).unwrap();
        assert_eq!((l.script, l.from, l.synced), (Script::Ja, "plain", false));
    }

    #[test]
    fn kaiju_picks_japanese_over_romaji() {
        // 實際順序：羅馬拼音＋同步歌詞排前面（#1408236、#30436183），日文版在後面
        let r = vec![entry(1408236, KAIJU_RO, KAIJU_RO), entry(30436183, KAIJU_RO, KAIJU_RO), entry(19912792, KAIJU_JA, KAIJU_JA), entry(20532666, KAIJU_JA, "")];
        let l = pick(&r, "怪獣の花唄", "Vaundy").unwrap();
        assert_eq!((l.id, l.script), (19912792, Script::Ja));
        let q = quick_pick(&r, "怪獣の花唄 Vaundy").unwrap();
        assert_eq!(q.id, 19912792);
    }

    #[test]
    fn exact_get_romaji_does_not_stop_search() {
        // /api/get 回羅馬拼音那筆：不是日文原文（tier 2），lyrics() 會繼續搜尋，搜尋到的日文版勝出
        let got = to_lyrics(&entry(1408236, KAIJU_RO, KAIJU_RO));
        assert!(got.as_ref().is_some_and(|l| tier(l) < 2));
        let r = vec![entry(1408236, KAIJU_RO, KAIJU_RO), entry(19912792, KAIJU_JA, KAIJU_JA)];
        assert_eq!(better(got, pick(&r, "怪獣の花唄", "Vaundy")).map(|l| l.id), Some(19912792));
    }

    #[test]
    fn lyricsfile_rescue_is_last_resort() {
        let mut ro = entry(1408236, KAIJU_RO, KAIJU_RO);
        ro["lyricsfile"] = json!(KAIJU_LF);
        let l = to_lyrics(&ro).unwrap();
        assert_eq!((l.script, l.from), (Script::Ja, "lyricsfile"));
        assert_eq!(l.plain, "思い出すのは君の歌\n会話よりも鮮明だ\n\nどこに行ってしまったの\nいつも探すんだよ");
        // 有原本就是日文的條目時，救援的排後面
        let r = vec![ro.clone(), entry(19912792, KAIJU_JA, "")];
        assert_eq!(pick(&r, "怪獣の花唄", "Vaundy").map(|l| l.id), Some(19912792));
        // 解析不了就當沒有
        ro["lyricsfile"] = json!("not: [valid");
        assert_eq!(to_lyrics(&ro).unwrap().script, Script::Romaji);
        ro["lyricsfile"] = json!({"lines": [{"text": "思い出すのは君の歌"}, {"text": "会話よりも鮮明だ"}, {"text": "いつも探すんだよ"}]});
        assert_eq!(to_lyrics(&ro).unwrap().from, "lyricsfile");
    }

    #[test]
    fn romaji_or_english_only_is_not_adopted() {
        let r = vec![entry(1, KAIJU_RO, KAIJU_RO), entry(2, EN, "")];
        let l = pick(&r, "怪獣の花唄", "Vaundy").unwrap();
        assert_eq!(l.script, Script::Romaji);
        assert!(l.plain.is_empty(), "只有羅馬拼音時不給歌詞內容");
        let l = pick(&[entry(3, EN, "")], "怪獣の花唄", "Vaundy").unwrap();
        assert_eq!((l.script, l.plain.as_str()), (Script::Other, ""));
        assert_eq!(quick_pick(&r, "怪獣の花唄").map(|l| l.script), Some(Script::Romaji));
    }

    #[test]
    fn plain_with_lrc_tags() {
        let v = json!({"id": 9, "trackName": "怪獣の花唄", "artistName": "Vaundy", "plainLyrics": format!("[ti:怪獣の花唄]\r\n[ar:Vaundy]\r\n\r\n{KAIJU_JA}"), "syncedLyrics": ""});
        assert_eq!(to_lyrics(&v).unwrap().plain, KAIJU_JA);
        assert_eq!(strip_lrc("[Chorus]\n[00:01.00]君"), "[Chorus]\n君");
    }

    #[test]
    fn lrc_to_cues() {
        let c = parse_lrc("[ti:歌]\n[offset:+100]\n[00:12.34] 君の\n[00:15.00][01:20.50]声\n[00:18.00]\n[Chorus]\n[00:99.00]壞掉");
        let got: Vec<(f64, &str)> = c.iter().map(|c| (c.t, c.text.as_str())).collect();
        assert_eq!(got, vec![(12.34, "君の"), (15.0, "声"), (18.0, ""), (80.5, "声")]);
    }

    #[test]
    fn timelines_from_same_song_only() {
        let e = |id: i64, d: f64, artist: &str, synced: &str| {
            let mut v = entry(id, KAIJU_JA, synced);
            v["duration"] = json!(d);
            v["artistName"] = json!(artist);
            v
        };
        let own = e(1, 200.0, "Vaundy", "");
        let r = vec![e(1, 200.0, "Vaundy", ""), e(2, 203.0, "Vaundy", KAIJU_JA), e(3, 201.0, "Vaundy", KAIJU_JA), e(4, 90.0, "Vaundy", KAIJU_JA), e(5, 200.0, "別人", KAIJU_JA), e(6, 200.0, "Vaundy", KAIJU_RO)];
        let ids: Vec<i64> = pick_timelines(Some(&own), &r, 1, "怪獣の花唄", "Vaundy", 200.0).iter().map(|t| t.id).collect();
        assert_eq!(ids, vec![3, 2]);
        let own = e(1, 200.0, "Vaundy", KAIJU_JA);
        assert_eq!(pick_timelines(Some(&own), &r, 1, "怪獣の花唄", "Vaundy", 200.0)[0].id, 1);
    }
}
