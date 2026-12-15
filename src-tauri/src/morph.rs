//! 本機形態素解析（使用者 2026-12-15 規格：歌詞振假名不等 AI）。
//! mecab_rs（純 Rust 的 MeCab 移植）＋內附 IPADIC（壓縮 2.1 MB，首次開啟時展開到 app cache 的 `mecab/`，
//! 約 13 MB、約 1.2 秒，之後 memory-map）。展開或開啟失敗時 `tokenize` 回傳 None，
//! 前端改用辭典與訓讀逐詞補標（fallbackRuby），歌詞頁照常可以打開。
//! IPADIC：NAIST（含 ICOT Free Software）授權，通知見 `licenses/IPADIC.txt` 與關於頁。

use mecab_rs::{bundled, Dictionary, NodeKind, Tagger};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

/// 辭典狀態：未開始、開啟中、可用、失敗（原因寫進 debug.log）。
enum State {
    Idle,
    Opening,
    Ready(Arc<Dictionary>),
    Failed,
}

static STATE: Mutex<State> = Mutex::new(State::Idle);
static DIR: OnceLock<PathBuf> = OnceLock::new();
static WAIT: tokio::sync::Notify = tokio::sync::Notify::const_new();

/// App 啟動時呼叫：在背景展開／開啟辭典，第一次查歌詞時不必等。
pub fn init(cache_dir: PathBuf) {
    let _ = DIR.set(cache_dir.join("mecab"));
    std::thread::spawn(open_now);
}

fn open_now() {
    {
        let mut s = STATE.lock().unwrap();
        if !matches!(*s, State::Idle) {
            return;
        }
        *s = State::Opening;
    }
    let t0 = std::time::Instant::now();
    let res = match DIR.get() {
        Some(d) => std::fs::create_dir_all(d)
            .map_err(|e| format!("無法建立辭典資料夾：{e}"))
            .and_then(|_| bundled::IPADIC.open_in(d).map_err(|e| e.to_string())),
        None => Err("尚未設定快取資料夾".into()),
    };
    let next = match res {
        Ok(d) => {
            crate::debuglog::log(&format!("morph: IPADIC 開啟 {} ms", t0.elapsed().as_millis()));
            State::Ready(Arc::new(d))
        }
        Err(e) => {
            crate::debuglog::log(&format!("morph: IPADIC 開啟失敗：{e}"));
            State::Failed
        }
    };
    *STATE.lock().unwrap() = next;
    WAIT.notify_waiters();
}

/// 取得辭典；還在開啟中就等（最多 8 秒），失敗回傳 None。
pub async fn dictionary() -> Option<Arc<Dictionary>> {
    for _ in 0..80 {
        let notified = WAIT.notified();
        {
            let s = STATE.lock().unwrap();
            match &*s {
                State::Ready(d) => return Some(d.clone()),
                State::Failed => return None,
                State::Idle => {
                    drop(s);
                    if DIR.get().is_none() {
                        return None;
                    }
                    std::thread::spawn(open_now);
                }
                State::Opening => {}
            }
        }
        let _ = tokio::time::timeout(std::time::Duration::from_millis(100), notified).await;
    }
    None
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Tok {
    /// 原文片段（空白也是一個 token，串起來等於原文）
    pub t: String,
    /// 平假名讀音（標點、空白、英數為空字串）
    pub r: String,
    /// 辭書形；助詞、助動詞、標點、空白為 None（不能點）
    pub l: Option<String>,
    /// 詞性（中文，例如「動詞（一段）」）；空白為空字串
    pub p: String,
}

pub fn hira(s: &str) -> String {
    s.chars().map(|c| if ('ァ'..='ヶ').contains(&c) { char::from_u32(c as u32 - 0x60).unwrap_or(c) } else { c }).collect()
}

fn is_kana_only(s: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| ('ぁ'..='ゖ').contains(&c) || ('ァ'..='ヺ').contains(&c) || c == 'ー')
}

/// IPADIC 的詞性（品詞,細分類1,…,活用型,活用形,原形,読み,発音）轉成中文。
pub fn pos_zh(f: &[&str]) -> String {
    let p0 = f.first().copied().unwrap_or("");
    let p1 = f.get(1).copied().unwrap_or("");
    let ctype = f.get(4).copied().unwrap_or("");
    match p0 {
        "名詞" => match p1 {
            "固有名詞" => "專有名詞".into(),
            "代名詞" => "代名詞".into(),
            "数" => "數詞".into(),
            "サ変接続" => "名詞・サ變動詞（する）".into(),
            "形容動詞語幹" => "な形容詞".into(),
            "副詞可能" => "名詞・副詞".into(),
            _ => "名詞".into(),
        },
        "動詞" => {
            let kind = if ctype.starts_with("五段") {
                "五段"
            } else if ctype.starts_with("一段") {
                "一段"
            } else if ctype.starts_with("サ変") {
                "サ變"
            } else if ctype.starts_with("カ変") {
                "カ變"
            } else {
                ""
            };
            if kind.is_empty() { "動詞".into() } else { format!("動詞（{kind}）") }
        }
        "形容詞" => "い形容詞".into(),
        "副詞" => "副詞".into(),
        "連体詞" => "連體詞".into(),
        "接続詞" => "接續詞".into(),
        "感動詞" => "感嘆詞".into(),
        "助詞" => "助詞".into(),
        "助動詞" => "助動詞".into(),
        "接頭詞" => "接頭詞".into(),
        "記号" => "符號".into(),
        "フィラー" => "填充詞".into(),
        _ => p0.to_string(),
    }
}

/// IPADIC 給的讀音和歌詞常見念法不同的詞（「一人」念成いちにん）。
fn fix_reading(surface: &str, reading: String) -> String {
    match surface {
        "一人" => "ひとり".into(),
        "二人" => "ふたり".into(),
        "一日" if reading == "いちにち" => reading,
        _ => reading,
    }
}

/// 把一行切成詞：保留空白（MeCab 會跳過），串起來一定等於原文。
pub fn tokenize_line(tagger: &mut Tagger<Arc<Dictionary>>, line: &str) -> Vec<Tok> {
    let mut out = Vec::new();
    let Ok(path) = tagger.parse(line).map(|p| p.into_iter().map(|n| (n.kind(), n.surface().to_string(), n.feature().to_string())).collect::<Vec<_>>()) else {
        return vec![Tok { t: line.into(), r: String::new(), l: None, p: String::new() }];
    };
    let mut pos = 0usize;
    for (kind, surface, feature) in &path {
        if matches!(kind, NodeKind::Bos | NodeKind::Eos) {
            continue;
        }
        let surface = surface.as_str();
        if surface.is_empty() {
            continue;
        }
        // MeCab 跳過的空白（或任何對不上的部分）原樣補回
        match line[pos..].find(surface) {
            Some(off) if off > 0 => {
                out.push(Tok { t: line[pos..pos + off].into(), r: String::new(), l: None, p: String::new() });
                pos += off;
            }
            Some(_) => {}
            None => break,
        }
        let f: Vec<&str> = feature.split(',').collect();
        let p0 = f.first().copied().unwrap_or("");
        let reading = f.get(7).filter(|r| **r != "*" && !r.is_empty()).map(|r| hira(r));
        let r = match (p0, reading) {
            ("記号", _) => String::new(),
            (_, Some(r)) => fix_reading(surface, r),
            // 辭典沒有的詞：全是假名就照念，否則留空（前端再用辭典與訓讀補）
            _ if is_kana_only(surface) => hira(surface),
            _ => String::new(),
        };
        let content = matches!(p0, "名詞" | "動詞" | "形容詞" | "副詞" | "連体詞" | "感動詞" | "接続詞")
            && !surface.chars().all(|c| c.is_ascii_punctuation() || c.is_whitespace());
        let base = f.get(6).filter(|b| **b != "*" && !b.is_empty()).map(|b| b.to_string());
        let l = if content { Some(base.unwrap_or_else(|| surface.to_string())) } else { None };
        out.push(Tok { t: surface.into(), r, l, p: pos_zh(&f) });
        pos += surface.len();
    }
    if pos < line.len() {
        out.push(Tok { t: line[pos..].into(), r: String::new(), l: None, p: String::new() });
    }
    merge_counts(out)
}

/// IPADIC 把「一人」「二人」切成數字＋接尾（いち＋にん），歌詞裡幾乎都念ひとり、ふたり：合成一個詞。
fn merge_counts(toks: Vec<Tok>) -> Vec<Tok> {
    let mut out: Vec<Tok> = Vec::with_capacity(toks.len());
    for t in toks {
        if t.t == "人" {
            if let Some(prev) = out.last_mut() {
                let r = match prev.t.as_str() {
                    "一" => Some("ひとり"),
                    "二" => Some("ふたり"),
                    _ => None,
                };
                if let Some(r) = r {
                    prev.t.push('人');
                    prev.r = r.into();
                    prev.l = Some(prev.t.clone());
                    prev.p = "名詞".into();
                    continue;
                }
            }
        }
        out.push(t);
    }
    out
}

/// 多行一起切；辭典不能用時回傳 None。
pub async fn tokenize(lines: &[String]) -> Option<Vec<Vec<Tok>>> {
    let d = dictionary().await?;
    let mut tagger = Tagger::new(d.clone());
    Some(lines.iter().map(|l| if l.trim().is_empty() { vec![] } else { tokenize_line(&mut tagger, l) }).collect())
}

/// 一個詞的詞性與讀音（小字卡的本機骨架）：整個詞切出來只有一個實詞（後面可接助動詞）才算。
pub async fn word_pos(word: &str) -> Option<(String, String)> {
    let d = dictionary().await?;
    let mut tagger = Tagger::new(d.clone());
    let toks = tokenize_line(&mut tagger, word);
    let content: Vec<&Tok> = toks.iter().filter(|t| t.l.is_some()).collect();
    if content.len() != 1 || toks.first().map(|t| t.l.is_none()).unwrap_or(true) {
        return None;
    }
    let reading: String = toks.iter().map(|t| t.r.as_str()).collect();
    Some((content[0].p.clone(), reading))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tagger() -> Option<(Arc<Dictionary>, PathBuf)> {
        let dir = std::env::temp_dir().join("zako-mecab-test");
        std::fs::create_dir_all(&dir).ok()?;
        bundled::IPADIC.open_in(&dir).ok().map(|d| (Arc::new(d), dir))
    }

    #[test]
    fn splits_lyrics_with_readings() {
        let Some((d, _)) = tagger() else { return };
        let mut t = Tagger::new(d.clone());
        let toks = tokenize_line(&mut t, "君の声が 聞こえた夜に");
        let joined: String = toks.iter().map(|k| k.t.as_str()).collect();
        assert_eq!(joined, "君の声が 聞こえた夜に");
        let r: String = toks.iter().map(|k| k.r.as_str()).collect();
        assert_eq!(r, "きみのこえがきこえたよるに");
        let kiko = toks.iter().find(|k| k.t == "聞こえ").unwrap();
        assert_eq!(kiko.l.as_deref(), Some("聞こえる"));
        assert_eq!(kiko.p, "動詞（一段）");
        assert!(toks.iter().find(|k| k.t == "の").unwrap().l.is_none());
        let one = tokenize_line(&mut t, "一人で歩く");
        assert_eq!(one[0].r, "ひとり");
    }
}
