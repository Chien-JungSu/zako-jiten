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
    // 切詞的辭典保護要查 Kanjium 詞表；先在背景建好索引，第一首歌才不會多等
    let t1 = std::time::Instant::now();
    let _ = crate::accent::has_word("空");
    crate::debuglog::log(&format!("morph: Kanjium 索引 {} ms", t1.elapsed().as_millis()));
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
    /// 變化說明（合併的活用鏈，例如「否定・過去」）；小卡顯示「原形 寒い・過去」
    #[serde(skip_serializing_if = "Option::is_none")]
    pub f: Option<String>,
    /// 合併前的形態素（AI 回報的特殊念法要對到裡面的詞）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub m: Option<Vec<Part>>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Part {
    pub t: String,
    pub r: String,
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

/// MeCab 的一個形態素（內部用）。顯示用的詞由 `group` 把活用鏈等合併而成。
#[derive(Debug, Clone, Default)]
struct M {
    t: String,
    /// 平假名讀音；不知道時空字串
    r: String,
    f0: String,
    f1: String,
    f2: String,
    /// 活用型（五段・ラ行…）、活用形（連用タ接続…）
    ctype: String,
    cform: String,
    base: Option<String>,
    /// MeCab 跳過的空白或對不上的片段
    gap: bool,
    unk: bool,
    /// 辭典保護合併出來的（讀音以辭典為準）
    fixed: bool,
}

impl M {
    fn is(&self, f0: &str) -> bool {
        self.f0 == f0
    }
    /// 可以再接助動詞、接續助詞的活用形（連用・未然・仮定）
    fn open_form(&self) -> bool {
        matches!(self.f0.as_str(), "動詞" | "形容詞" | "助動詞")
            && (self.cform.starts_with("連用") || self.cform.starts_with("未然") || self.cform.starts_with("仮定"))
    }
    fn pos(&self) -> String {
        let f = [self.f0.as_str(), self.f1.as_str(), self.f2.as_str(), "*", self.ctype.as_str(), self.cform.as_str()];
        pos_zh(&f)
    }
}

/// 使用者辭典（`data/morph_user.tsv`）：寫法 → (讀音, 詞性)。
fn user_dict() -> &'static std::collections::HashMap<&'static str, (&'static str, &'static str)> {
    static D: OnceLock<std::collections::HashMap<&'static str, (&'static str, &'static str)>> = OnceLock::new();
    D.get_or_init(|| {
        include_str!("../data/morph_user.tsv")
            .lines()
            .filter(|l| !l.starts_with('#') && !l.trim().is_empty())
            .filter_map(|l| {
                let mut f = l.split('\t');
                Some((f.next()?, (f.next()?, f.next()?)))
            })
            .collect()
    })
}

/// 接在活用形後面、算同一個詞的接續助詞（て形、ば形…）。
const TE: &[&str] = &["て", "で", "ば", "ても", "でも", "ながら", "つつ", "ちゃ", "じゃ", "ちゃあ", "たって", "だって", "ては", "では"];
/// 直接接在連用形後面、不改變原形的補助動詞（縮約形）；其他非自立動詞當複合動詞（歩き出す）。
const AUX_DIRECT: &[&str] = &["てる", "ちゃう", "ちまう", "じゃう", "とく", "どく", "く", "てく"];
/// 連用形＋這些動詞（IPADIC 標成自立時）也算複合動詞。
const COMPOUND_V: &[&str] = &["始める", "続ける", "出す", "込む", "合う", "切る", "終わる", "終える", "直す", "返す", "出る", "上がる", "上げる", "合える", "過ぎる", "すぎる", "抜く", "付ける", "付く", "掛ける", "かける", "合わせる", "回る", "落とす", "捨てる"];

/// 把一行切成顯示用的詞：保留空白（MeCab 會跳過），串起來一定等於原文。
/// 1. MeCab 形態素（保留活用型、活用形）→ 2. 未知詞整段 → 3. 辭典保護 → 4. 合併活用鏈等成顯示詞。
pub fn tokenize_line(tagger: &mut Tagger<Arc<Dictionary>>, line: &str) -> Vec<Tok> {
    let ms = morphemes(tagger, line);
    let ms = merge_decimal(ms);
    let ms = fix_known_splits(ms);
    let ms = merge_unknown(ms);
    let ms = protect(ms);
    group(ms)
}

/// 括號、引號與半形符號：MeCab 會把半形的「(」當成名詞，連帶切錯後面的詞（(すぎてく → (すぎ|てく），
/// 所以在這些符號處先切開，每段各自解析，符號本身原樣當成不可點的片段。
fn is_break(c: char) -> bool {
    c.is_ascii_punctuation() || "（）「」『』【】〈〉《》［］｛｝“”‘’".contains(c)
}

fn morphemes(tagger: &mut Tagger<Arc<Dictionary>>, line: &str) -> Vec<M> {
    let mut out = Vec::new();
    let mut seg = String::new();
    let cs: Vec<char> = line.chars().collect();
    let mut skip = 0usize;
    for (i, &c) in cs.iter().enumerate() {
        if i < skip {
            continue;
        }
        // 英文縮寫（I'm、don’t）：撇號夾在字母中間時不切開，整個當一個英文詞
        if c.is_ascii_alphabetic() && (i == 0 || !cs[i - 1].is_ascii_alphabetic()) {
            if let Some(n) = contraction_len(&cs[i..]) {
                if !seg.is_empty() {
                    out.extend(morphemes_seg(tagger, &seg));
                    seg.clear();
                }
                let t: String = cs[i..i + n].iter().collect();
                out.push(M { t: t.clone(), f0: "名詞".into(), f1: "一般".into(), base: Some(t), unk: true, ..Default::default() });
                skip = i + n;
                continue;
            }
        }
        // 小數點與千分位（8.8、1,000）夾在數字中間時不切開，交給 merge_decimal 合成一個數
        let in_number = matches!(c, '.' | ',') && i > 0 && is_digit(cs[i - 1]) && cs.get(i + 1).is_some_and(|&n| is_digit(n));
        if is_break(c) && !in_number {
            if !seg.is_empty() {
                out.extend(morphemes_seg(tagger, &seg));
                seg.clear();
            }
            out.push(M { t: c.to_string(), gap: true, ..Default::default() });
        } else {
            seg.push(c);
        }
    }
    if !seg.is_empty() {
        out.extend(morphemes_seg(tagger, &seg));
    }
    out
}

/// 開頭這串英文字母含夾在中間的撇號（I'm、rock'n'roll）時回傳整個詞的字數；沒有撇號回傳 None。
fn contraction_len(cs: &[char]) -> Option<usize> {
    let mut n = 0;
    let mut has = false;
    while n < cs.len() {
        if cs[n].is_ascii_alphabetic() {
            n += 1;
        } else if n > 0 && matches!(cs[n], '\'' | '’') && cs.get(n + 1).is_some_and(|c| c.is_ascii_alphabetic()) {
            has = true;
            n += 1;
        } else {
            break;
        }
    }
    has.then_some(n)
}

/// IPADIC 固定會切錯、讀音也跟著錯的組合：
/// - 阿拉伯數字＋月：「8月」的月被念成つき → はちがつ（1～12 月才算）。
/// - 阿拉伯數字＋つ：「3つ」的つ被當成助動詞 → みっつ（1～9）。
/// - 着＋い（着る＋いる）：中間沒有て，一定是「着く」的音便（辿り着いた → つい，不是きい）。
fn fix_known_splits(ms: Vec<M>) -> Vec<M> {
    let mut out: Vec<M> = Vec::with_capacity(ms.len());
    let mut i = 0;
    while i < ms.len() {
        if let Some(n) = ms.get(i + 1).filter(|n| !n.gap && !ms[i].gap) {
            let m = &ms[i];
            if m.f1 == "数" && m.t.chars().all(is_digit) && matches!(n.t.as_str(), "月" | "つ") {
                let num = number_reading(&m.t).unwrap_or_default();
                let r = if n.t == "月" { month_reading(&num) } else { counter_reading(&num, "つ", "つ") };
                if let Some(r) = r {
                    let t = format!("{}{}", m.t, n.t);
                    out.push(M { t: t.clone(), r, f0: "名詞".into(), f1: "副詞可能".into(), base: Some(t), ..Default::default() });
                    i += 2;
                    continue;
                }
            }
            if m.t == "着" && m.base.as_deref() == Some("着る") && n.t == "い" && n.base.as_deref() == Some("いる") {
                out.push(M {
                    t: "着い".into(),
                    r: "つい".into(),
                    ctype: "五段・カ行イ音便".into(),
                    cform: "連用タ接続".into(),
                    base: Some("着く".into()),
                    ..m.clone()
                });
                i += 2;
                continue;
            }
        }
        out.push(ms[i].clone());
        i += 1;
    }
    out
}

/// 月份的念法（數字讀音 → 〜がつ）：4、7、9 月念し、しち、く；不是 1～12 回傳 None。
fn month_reading(num: &str) -> Option<String> {
    const T: [&str; 12] = ["いち", "に", "さん", "よん", "ご", "ろく", "なな", "はち", "きゅう", "じゅう", "じゅういち", "じゅうに"];
    let i = T.iter().position(|n| *n == num)?;
    let head = match i + 1 {
        4 => "し",
        7 => "しち",
        9 => "く",
        _ => T[i],
    };
    Some(format!("{head}がつ"))
}

fn is_digit(c: char) -> bool {
    c.is_ascii_digit() || ('０'..='９').contains(&c)
}

/// MeCab 把「8.8」切成 8｜.｜8（點是サ変接続名詞），「8.8畳」就只剩「8畳」和助數詞合併，前面的「8.」沒有讀音。
/// 把「數字＋小數點／千分位＋數字」合成一個數詞，讀音照 number_reading（はってんはち）。
fn merge_decimal(ms: Vec<M>) -> Vec<M> {
    let num = |m: &M| !m.gap && m.f1 == "数" && m.t.chars().all(is_digit);
    let mut out: Vec<M> = Vec::with_capacity(ms.len());
    let mut i = 0;
    while i < ms.len() {
        if num(&ms[i]) {
            let mut t = ms[i].t.clone();
            let mut j = i + 1;
            while j + 1 < ms.len() && matches!(ms[j].t.as_str(), "." | "．" | "," | "，") && num(&ms[j + 1]) {
                t.push_str(&ms[j].t);
                t.push_str(&ms[j + 1].t);
                j += 2;
            }
            if j > i + 1 {
                let r = number_reading(&t).unwrap_or_default();
                out.push(M { t, r, ..ms[i].clone() });
                i = j;
                continue;
            }
        }
        out.push(ms[i].clone());
        i += 1;
    }
    out
}

fn morphemes_seg(tagger: &mut Tagger<Arc<Dictionary>>, line: &str) -> Vec<M> {
    let gap = |t: &str| M { t: t.into(), gap: true, ..Default::default() };
    let Ok(path) = tagger.parse(line).map(|p| p.into_iter().map(|n| (n.kind(), n.surface().to_string(), n.feature().to_string())).collect::<Vec<_>>()) else {
        return vec![gap(line)];
    };
    let mut out = Vec::new();
    let mut pos = 0usize;
    for (kind, surface, feature) in &path {
        if matches!(kind, NodeKind::Bos | NodeKind::Eos) {
            continue;
        }
        let surface = surface.as_str();
        if surface.is_empty() {
            continue;
        }
        match line[pos..].find(surface) {
            Some(off) if off > 0 => {
                out.push(gap(&line[pos..pos + off]));
                pos += off;
            }
            Some(_) => {}
            None => break,
        }
        let f: Vec<&str> = feature.split(',').collect();
        let g = |i: usize| f.get(i).copied().filter(|v| *v != "*").unwrap_or("").to_string();
        let f0 = g(0);
        let reading = f.get(7).filter(|r| **r != "*" && !r.is_empty()).map(|r| hira(r));
        let r = match (f0.as_str(), reading) {
            ("記号", _) => String::new(),
            (_, Some(r)) => r,
            // 辭典沒有的詞：全是假名就照念，否則留空（前端再用辭典與訓讀補）
            _ if is_kana_only(surface) => hira(surface),
            _ => String::new(),
        };
        // IPADIC 把「一人」「二人」念成いちにん、ににん；歌詞裡幾乎都念ひとり、ふたり
        let r = match surface {
            "一人" => "ひとり".into(),
            "二人" => "ふたり".into(),
            _ => r,
        };
        // 「結局君一人」的君被當成接尾（〜くん）：前面不是人名時是代名詞きみ
        let prev_proper = out.last().map(|p: &M| p.f1 == "固有名詞").unwrap_or(false);
        let (f, r) = if surface == "君" && g(1) == "接尾" && !prev_proper {
            (vec!["名詞", "代名詞", "一般", "*", "*", "*", "君", "キミ", "キミ"], "きみ".to_string())
        } else {
            (f, r)
        };
        let g = |i: usize| f.get(i).copied().filter(|v| *v != "*").unwrap_or("").to_string();
        let f0 = g(0);
        out.push(M {
            t: surface.into(),
            r,
            f1: g(1),
            f2: g(2),
            ctype: g(4),
            cform: g(5),
            base: Some(g(6)).filter(|b| !b.is_empty()),
            unk: matches!(kind, NodeKind::Unknown) || f.len() < 8,
            f0,
            ..Default::default()
        });
        pos += surface.len();
    }
    if pos < line.len() {
        out.push(gap(&line[pos..]));
    }
    out
}

/// 未知詞：連續的假名未知詞不要逐字切，整段當一個詞照假名念；漢字未知詞同理整段、讀音留空（寧缺勿錯）。
fn merge_unknown(ms: Vec<M>) -> Vec<M> {
    let mut out: Vec<M> = Vec::with_capacity(ms.len());
    for m in ms {
        if m.unk && !m.gap && m.f0 != "記号" {
            if let Some(p) = out.last_mut() {
                if p.unk && !p.gap && p.f0 != "記号" && is_kana_only(&p.t) == is_kana_only(&m.t) {
                    p.t.push_str(&m.t);
                    p.r = if is_kana_only(&p.t) { hira(&p.t) } else { String::new() };
                    continue;
                }
            }
        }
        out.push(m);
    }
    out
}

/// 辭典保護：MeCab 切開、但辭典裡是一個詞的片段合併回來。
/// - 使用者辭典的詞：整段寫法相同就合併，讀音、詞性以使用者辭典為準。
/// - 名詞＋動詞的原形是辭典裡的動詞（空＋回る＝空回る）：合併成那個動詞的活用形，讀音用辭典的。
/// - Kanjium 詞表的詞：只在片段裡沒有助詞、助動詞、符號，且辭典讀音和 MeCab 讀音串起來相同時才合併
///   （只修切法、不改讀音，避免「今日は」被當成こんにちは）。
fn protect(ms: Vec<M>) -> Vec<M> {
    let ud = user_dict();
    let mut out: Vec<M> = Vec::with_capacity(ms.len());
    let mut i = 0;
    'outer: while i < ms.len() {
        if !ms[i].gap && ms[i].f0 != "記号" {
            // 最長比對：最多 4 個形態素
            for n in (2..=4).rev() {
                if i + n > ms.len() {
                    continue;
                }
                let span = &ms[i..i + n];
                // 數字＋助數詞交給 group 依音便規則念（辭典的「一人」只收了いちにん）
                // 助數詞接在數詞後面時也一樣：「何十｜年分」的年分不能被辭典搶走，要和何十合成一個數量詞
                let counter_after_num = span[0].f2 == "助数詞" && i > 0 && ms[i - 1].f1 == "数" && !ms[i - 1].gap;
                if span.iter().any(|m| m.gap || m.f0 == "記号") || span[0].f1 == "数" || counter_after_num {
                    continue;
                }
                let text: String = span.iter().map(|m| m.t.as_str()).collect();
                // 使用者辭典（非動詞）
                if let Some((r, p)) = ud.get(text.as_str()) {
                    if *p != "動詞" {
                        out.push(M { t: text.clone(), r: (*r).into(), f0: (*p).into(), base: Some(text), fixed: true, ..Default::default() });
                        i += n;
                        continue 'outer;
                    }
                }
                let lexical = span.iter().all(|m| !matches!(m.f0.as_str(), "助詞" | "助動詞") && !m.unk);
                if lexical && text.chars().count() <= 8 {
                    let concat: String = span.iter().map(|m| m.r.as_str()).collect();
                    // 「味気ない」這類辭典寫成「味気無い」的也算
                    let alt = text.strip_suffix("ない").map(|w| format!("{w}無い"));
                    let hit = |w: &str| crate::accent::readings(w).iter().any(|r| *r == concat);
                    if !concat.is_empty() && (hit(&text) || alt.as_deref().map(hit).unwrap_or(false)) {
                        let last = span.last().unwrap();
                        let mut m = last.clone();
                        m.t = text.clone();
                        m.r = concat;
                        m.f0 = span[0].f0.clone();
                        m.f1 = span[0].f1.clone();
                        if !last.is("動詞") && !last.is("形容詞") {
                            m.base = Some(text);
                        }
                        m.fixed = true;
                        out.push(m);
                        i += n;
                        continue 'outer;
                    }
                }
            }
            // 名詞＋動詞、動詞連用形＋動詞（活用形）＝辭典裡的一個動詞（空回る、振り解く）
            let head_ok = ms[i].is("名詞") || (ms[i].is("動詞") && ms[i].cform.starts_with("連用"));
            if i + 1 < ms.len() && head_ok && ms[i + 1].is("動詞") && !ms[i].unk {
                let v = &ms[i + 1];
                if let Some(vb) = &v.base {
                    let word = format!("{}{}", ms[i].t, vb);
                    let dict_r: Vec<String> = match ud.get(word.as_str()) {
                        Some((r, "動詞")) => vec![(*r).to_string()],
                        _ => crate::accent::readings(&word),
                    };
                    // 辭典讀音去掉原形的送り仮名（る、く…），接上這個活用形的語尾：
                    // 空回る からまわる → からまわ＋っ；振り解く ふりほどく → ふりほど＋い
                    let stem = common_prefix(&v.t, vb);
                    let (s_tail, b_tail) = (hira(&v.t[stem..]), hira(&vb[stem..]));
                    if stem > 0 && !v.r.is_empty() {
                        if let Some(full) = dict_r.iter().find(|r| r.ends_with(&b_tail) && r.len() > b_tail.len() + ms[i].t.len() / 3) {
                            let mut m = v.clone();
                            m.t = format!("{}{}", ms[i].t, v.t);
                            m.r = format!("{}{s_tail}", &full[..full.len() - b_tail.len()]);
                            m.base = Some(word);
                            m.fixed = true;
                            out.push(m);
                            i += 2;
                            continue 'outer;
                        }
                    }
                }
            }
        }
        // 單一形態素：使用者辭典改讀音（IPADIC 念錯的：傍はた→そば、歪むいがむ→ゆがむ）
        let mut m = ms[i].clone();
        if !m.gap && !m.unk {
            match (ud.get(m.t.as_str()), m.base.as_deref().and_then(|b| ud.get(b).map(|e| (b, e)))) {
                (Some((r, p)), _) if *p != "動詞" => {
                    m.r = (*r).into();
                    m.fixed = true;
                }
                (_, Some((b, (r, "動詞")))) if m.is("動詞") => {
                    let stem = common_prefix(&m.t, b);
                    let (s_tail, b_tail) = (hira(&m.t[stem..]), hira(&b[stem..]));
                    if stem > 0 && r.ends_with(&b_tail) {
                        m.r = format!("{}{s_tail}", &r[..r.len() - b_tail.len()]);
                    }
                }
                _ => {}
            }
        }
        out.push(m);
        i += 1;
    }
    out
}

/// 前面的動詞連用形＋後項原形是辭典裡的詞（砕け散る、振りかざす）。
fn is_compound(parts: &[&M], base: &str) -> bool {
    parts.iter().all(|m| m.is("動詞")) && !crate::accent::readings(&format!("{}{base}", parts.iter().map(|m| m.t.as_str()).collect::<String>())).is_empty()
}

fn common_prefix(a: &str, b: &str) -> usize {
    a.char_indices().zip(b.chars()).take_while(|((_, x), y)| x == y).last().map(|((i, c), _)| i + c.len_utf8()).unwrap_or(0)
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Kind {
    Verb,
    Adj,
    /// な形容詞語幹（静か、〜的）
    Na,
    Sahen,
    Noun,
    Num,
    Prefix,
    /// 句首的助動詞（だった、だろう）：串成一個，但不能點
    Aux,
    Other,
}

fn kind_of(m: &M) -> Kind {
    match m.f0.as_str() {
        "動詞" => Kind::Verb,
        "形容詞" => Kind::Adj,
        "名詞" if m.f1 == "形容動詞語幹" || m.f2 == "形容動詞語幹" => Kind::Na,
        "名詞" if m.f1 == "サ変接続" => Kind::Sahen,
        "名詞" if m.f1 == "数" => Kind::Num,
        "名詞" if !m.unk => Kind::Noun,
        "接頭詞" => Kind::Prefix,
        "助動詞" => Kind::Aux,
        _ => Kind::Other,
    }
}

/// 把形態素合併成顯示用的詞（使用者 2026-12-16 切詞規格）。只合併：活用鏈（動詞・形容詞＋助動詞、て／ば…、
/// 補助動詞、使役被動）、な形容詞語幹＋な／だ／に／で、サ變名詞＋する／できる、接頭詞＋名詞、名詞＋接尾、
/// 數詞＋助數詞、複合動詞。助詞（は、が、を…）、名詞＋助詞＋名詞、終止形＋終助詞維持分開。
fn group(ms: Vec<M>) -> Vec<Tok> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < ms.len() {
        let h = &ms[i];
        if h.gap {
            out.push(Tok { t: h.t.clone(), r: String::new(), l: None, p: String::new(), f: None, m: None });
            i += 1;
            continue;
        }
        let mut kind = kind_of(h);
        let mut parts: Vec<&M> = vec![h];
        let mut lemma: Option<String> = match kind {
            Kind::Verb | Kind::Adj => h.base.clone().or_else(|| Some(h.t.clone())),
            _ => None,
        };
        let mut sahen_verb = false;
        let mut forms: Vec<&'static str> = Vec::new();
        let mut j = i + 1;
        while j < ms.len() {
            let last = *parts.last().unwrap();
            let n = &ms[j];
            if n.gap || n.f0 == "記号" || n.fixed && !n.is("動詞") {
                break;
            }
            let nb = n.base.as_deref().unwrap_or("");
            let stem = last.f1 == "形容動詞語幹" || last.f2 == "形容動詞語幹";
            let in_chain = matches!(kind, Kind::Verb | Kind::Adj | Kind::Aux) || (kind == Kind::Na && !stem);
            let ok = match kind {
                Kind::Prefix if n.is("名詞") && !n.unk => {
                    kind = match kind_of(n) {
                        Kind::Other => Kind::Noun,
                        k => k,
                    };
                    true
                }
                Kind::Num if n.is("名詞") && n.f1 == "数" => true,
                Kind::Num if n.is("名詞") && n.f1 == "接尾" && n.f2 == "助数詞" => {
                    kind = Kind::Noun;
                    true
                }
                Kind::Noun | Kind::Sahen | Kind::Na if !in_chain => {
                    if kind != Kind::Na && n.is("名詞") && n.f1 == "接尾" && n.f2 != "助数詞" && n.f2 != "特殊" && (n.f2 != "人名" || last.f1 == "固有名詞") {
                        kind = if n.f2 == "形容動詞語幹" {
                            Kind::Na
                        } else if n.f2 == "サ変接続" {
                            Kind::Sahen
                        } else {
                            Kind::Noun
                        };
                        true
                    } else if kind == Kind::Sahen && n.is("動詞") && matches!(nb, "する" | "できる" | "させる" | "される") {
                        kind = Kind::Verb;
                        sahen_verb = true;
                        forms.push(match nb {
                            "できる" => "可能",
                            "させる" => "使役",
                            "される" => "被動",
                            _ => "",
                        });
                        true
                    } else if kind == Kind::Na
                        && stem
                        && ((n.is("助動詞") && nb == "だ") || (n.is("助詞") && (n.f1 == "副詞化" || matches!(n.t.as_str(), "じゃ" | "では"))))
                    {
                        forms.push(match n.t.as_str() {
                            "な" => "修飾名詞",
                            "に" => "副詞用法",
                            "で" => "連接（で）",
                            "だ" | "だっ" => "斷定",
                            "じゃ" | "では" => "否定",
                            "なら" => "條件",
                            _ => "",
                        });
                        true
                    } else {
                        false
                    }
                }
                _ if in_chain => {
                    let te = last.is("助詞") && matches!(last.t.as_str(), "て" | "で");
                    if last.open_form() && n.is("助動詞") {
                        forms.push(aux_form(n));
                        true
                    } else if last.open_form() && n.is("助詞") && n.f1 == "接続助詞" && TE.contains(&n.t.as_str()) {
                        forms.push(match n.t.as_str() {
                            "て" | "で" => "て形",
                            "ば" => "條件（ば）",
                            "ても" | "でも" | "たって" | "だって" => "即使",
                            "ながら" | "つつ" => "一邊…",
                            _ => "",
                        });
                        true
                    } else if last.cform == "連用ニ接続" && n.t == "に" {
                        true
                    } else if matches!(last.f0.as_str(), "動詞" | "形容詞") && (last.cform.starts_with("未然") || last.cform.starts_with("連用")) && n.is("動詞") && n.f1 == "接尾" {
                        forms.push(match nb {
                            "せる" | "させる" => "使役",
                            "れる" | "られる" => "被動／可能",
                            _ => "",
                        });
                        true
                    } else if te && ((n.is("動詞") && n.f1 == "非自立") || (n.is("形容詞") && n.f1 == "非自立")) {
                        forms.push(te_aux_form(nb));
                        true
                    } else if last.is("助詞") && matches!(last.t.as_str(), "じゃ" | "では") && n.is("助動詞") && nb == "ない" {
                        true
                    } else if last.is("動詞") && last.cform.starts_with("連用") && n.is("動詞") && (n.f1 == "非自立" || matches!(nb, "ちゃう" | "ちまう" | "じゃう") || (last.cform == "連用形" && (COMPOUND_V.contains(&nb) || is_compound(&parts, nb)))) {
                        if AUX_DIRECT.contains(&nb) {
                            forms.push(te_aux_form(nb));
                        } else if lemma.is_some() && parts.iter().all(|m| m.is("動詞")) {
                            // 複合動詞（歩き出す、探し続ける）：原形是前項連用形＋後項原形
                            lemma = Some(format!("{}{}", parts.iter().map(|m| m.t.as_str()).collect::<String>(), nb));
                        }
                        true
                    } else if last.is("動詞") && last.cform == "連用形" && n.is("形容詞") && n.f1 == "非自立" {
                        lemma = Some(format!("{}{}", parts.iter().map(|m| m.t.as_str()).collect::<String>(), nb));
                        kind = Kind::Adj;
                        true
                    } else if last.is("形容詞") && last.cform == "連用テ接続" && n.is("動詞") && nb == "なる" {
                        forms.push("變成");
                        true
                    } else if last.is("形容詞") && last.cform == "ガル接続" && n.is("名詞") && n.f1 == "接尾" {
                        kind = Kind::Noun;
                        lemma = None;
                        true
                    } else {
                        false
                    }
                }
                _ => false,
            };
            if !ok {
                break;
            }
            parts.push(n);
            j += 1;
        }
        let t: String = parts.iter().map(|m| m.t.as_str()).collect();
        let r = group_reading(&parts, kind);
        let content = matches!(h.f0.as_str(), "名詞" | "動詞" | "形容詞" | "副詞" | "連体詞" | "感動詞" | "接続詞" | "代名詞")
            || (h.is("接頭詞") && parts.len() > 1);
        let content = content && t.chars().any(|c| c.is_alphanumeric() && c != 'ー'); // ♪、♡、～ 這類符號不能點
        let l = if !content {
            None
        } else if sahen_verb {
            Some(format!("{}する", h.t))
        } else if let Some(l) = lemma {
            Some(l)
        } else if parts.len() > 1 {
            // 名詞＋接尾、接頭詞＋名詞、數詞＋助數詞、な形容詞＋な／だ：原形是名詞部分
            Some(if kind == Kind::Na || kind_of(h) == Kind::Na { parts.iter().take_while(|m| m.is("名詞")).map(|m| m.t.as_str()).collect() } else { t.clone() })
        } else {
            Some(h.base.clone().unwrap_or_else(|| h.t.clone()))
        };
        let p = if kind == Kind::Noun && kind_of(h) != Kind::Noun && h.is("形容詞") {
            "名詞".into()
        } else if sahen_verb { "名詞・サ變動詞（する）".into() } else if kind == Kind::Adj && !h.is("形容詞") { "い形容詞".into() } else if kind == Kind::Na { "な形容詞".into() } else if h.is("接頭詞") && parts.len() > 1 { parts[1].pos() } else { h.pos() };
        let mut fs: Vec<&str> = Vec::new();
        for f in forms.into_iter().filter(|f| !f.is_empty()) {
            if fs.last() != Some(&f) {
                fs.push(f);
            }
        }
        let f = if fs.is_empty() { None } else { Some(fs.join("・")) };
        let m = if parts.len() > 1 { Some(parts.iter().map(|m| Part { t: m.t.clone(), r: m.r.clone() }).collect()) } else { None };
        out.push(Tok { t, r, l, p, f, m });
        i = j;
    }
    out
}

/// 助動詞的變化說明（小卡「原形 寒い・過去」）。
fn aux_form(n: &M) -> &'static str {
    match n.base.as_deref().unwrap_or("") {
        "た" if n.t == "たら" || n.t == "だら" => "條件（たら）",
        "た" | "だ" if n.cform == "基本形" || n.cform.is_empty() || n.t == "た" || n.t == "だ" => "過去",
        "ない" | "ぬ" | "ん" => "否定",
        "ます" => "禮貌（ます）",
        "たい" => "想要（たい）",
        "う" | "よう" => "意向（〜吧）",
        "れる" | "られる" => "被動／可能",
        "せる" | "させる" => "使役",
        _ => "",
    }
}

/// て形後面的補助動詞（〜ている、〜てしまう…）的說明。
fn te_aux_form(base: &str) -> &'static str {
    match base {
        "いる" | "てる" => "正在／狀態（ている）",
        "しまう" | "ちゃう" | "ちまう" | "じゃう" => "完了（てしまう）",
        "いく" | "く" | "てく" => "持續下去（ていく）",
        "くる" => "〜過來（てくる）",
        "おく" | "とく" | "どく" => "預先（ておく）",
        "みる" => "試試看（てみる）",
        "くれる" | "くださる" => "為我（てくれる）",
        "あげる" | "やる" => "為別人（てあげる）",
        "もらう" | "いただく" => "請別人（てもらう）",
        "ある" => "已經做好（てある）",
        "ほしい" => "希望別人（てほしい）",
        _ => "",
    }
}

/// 合併後的讀音：各部分串起來；數詞＋助數詞照數字念法與音便；有一段不知道讀音就整個留空（寧缺勿錯）。
fn group_reading(parts: &[&M], kind: Kind) -> String {
    let n_num = parts.iter().take_while(|m| m.f1 == "数").count();
    if n_num > 0 && n_num < parts.len() && parts[n_num].f2 == "助数詞" && kind == Kind::Noun {
        let digits: String = parts[..n_num].iter().map(|m| m.t.as_str()).collect();
        // 漢數字也自己念（MeCab 把「何百」念成なんひゃく），念不出來就不標
        let num_r: Option<String> = number_reading(&digits).or_else(|| kanji_number_reading(&digits));
        let counter = parts[n_num];
        let rest: String = parts[n_num + 1..].iter().map(|m| m.r.as_str()).collect();
        let text: String = parts.iter().map(|m| m.t.as_str()).collect();
        let dict = crate::accent::readings(&text);
        return match num_r.and_then(|nr| counter_reading(&nr, &counter.t, &counter.r)) {
            // 辭典裡有這個寫法、念法卻不同（「十分」多半是じゅうぶん）：拿不準就不標
            Some(r) if !dict.is_empty() && !dict.contains(&(r.clone() + &rest)) => String::new(),
            Some(r) if parts[n_num + 1..].iter().all(|m| !m.r.is_empty()) => r + &rest,
            _ => String::new(),
        };
    }
    if parts.iter().any(|m| m.r.is_empty() && !m.t.chars().all(|c| c.is_ascii_punctuation())) {
        return String::new();
    }
    parts.iter().map(|m| m.r.as_str()).collect()
}

/// 阿拉伯數字（半形、全形）的念法：整數到 9999万（2026→にせんにじゅうろく），千分位逗號略過，
/// 小數念成「整數＋てん＋逐位」（8.8→はってんはち、0.5→れいてんご）。念不出來回傳 None。
fn number_reading(s: &str) -> Option<String> {
    const ONES: [&str; 10] = ["ぜろ", "いち", "に", "さん", "よん", "ご", "ろく", "なな", "はち", "きゅう"];
    let d: String = s
        .chars()
        .filter(|c| !matches!(c, ',' | '，'))
        .map(|c| match c {
            '０'..='９' => char::from_u32(c as u32 - '０' as u32 + '0' as u32).unwrap(),
            '．' => '.',
            _ => c,
        })
        .collect();
    let (int, frac) = match d.split_once('.') {
        Some((i, f)) => (i, Some(f)),
        None => (d.as_str(), None),
    };
    if int.is_empty() || !int.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let digit = |c: char| ONES[c.to_digit(10).unwrap() as usize];
    // 007 這類補零的數字逐位念
    let int_r = if int.len() > 1 && int.starts_with('0') {
        int.chars().map(digit).collect::<String>()
    } else {
        let n: u64 = int.parse().ok().filter(|n| *n < 100_000_000)?;
        if n == 0 {
            if frac.is_some() { "れい".into() } else { "ぜろ".into() }
        } else {
            kanji_number_reading(&to_kanji_number(n))?
        }
    };
    let Some(frac) = frac else { return Some(int_r) };
    if frac.is_empty() || !frac.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    // 「點」前面的促音：1.5 いってん、8.8 はってん、10.5 じゅってん
    let mut head = int_r;
    for (from, to) in [("いち", "いっ"), ("はち", "はっ"), ("じゅう", "じゅっ")] {
        if head.ends_with(from) {
            head = format!("{}{to}", &head[..head.len() - from.len()]);
            break;
        }
    }
    Some(format!("{head}てん{}", frac.chars().map(digit).collect::<String>()))
}

/// 1～99999999 換成漢數字（2026→二千二十六、10000→一万），交給 kanji_number_reading 念（含百・千的音便）。
fn to_kanji_number(n: u64) -> String {
    const K: [&str; 10] = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
    let section = |x: u64| -> String {
        let mut out = String::new();
        for (unit, v) in [("千", x / 1000 % 10), ("百", x / 100 % 10), ("十", x / 10 % 10)] {
            if v > 0 {
                if v > 1 {
                    out.push_str(K[v as usize]);
                }
                out.push_str(unit);
            }
        }
        out.push_str(K[(x % 10) as usize]);
        out
    };
    let (hi, lo) = (n / 10000, n % 10000);
    if hi > 0 {
        let h = section(hi);
        format!("{}万{}", if h.is_empty() { "一".into() } else { h }, section(lo))
    } else {
        section(lo)
    }
}

/// 漢數字（一～九、十、百、千、万，以及「何」）的念法，含百・千的連濁與促音（三百さんびゃく、八百はっぴゃく、
/// 何百なんびゃく、三千さんぜん）。不認得的字回傳 None。
fn kanji_number_reading(s: &str) -> Option<String> {
    let digit = |c: char| -> Option<&'static str> {
        Some(match c {
            '一' => "いち", '二' => "に", '三' => "さん", '四' => "よん", '五' => "ご",
            '六' => "ろく", '七' => "なな", '八' => "はち", '九' => "きゅう", '何' => "なん",
            _ => return None,
        })
    };
    let section = |sec: &str| -> Option<String> {
        let mut out = String::new();
        let mut d: Option<char> = None;
        for c in sec.chars() {
            match c {
                '十' | '百' | '千' => {
                    let r = match (c, d) {
                        ('十', None) => "じゅう".to_string(),
                        ('十', Some(x)) => format!("{}じゅう", digit(x)?),
                        ('百', None) | ('百', Some('一')) => "ひゃく".into(),
                        ('百', Some('三')) | ('百', Some('何')) => format!("{}びゃく", digit(d.unwrap())?),
                        ('百', Some('六')) => "ろっぴゃく".into(),
                        ('百', Some('八')) => "はっぴゃく".into(),
                        ('百', Some(x)) => format!("{}ひゃく", digit(x)?),
                        ('千', None) | ('千', Some('一')) => "せん".into(),
                        ('千', Some('三')) | ('千', Some('何')) => format!("{}ぜん", digit(d.unwrap())?),
                        ('千', Some('八')) => "はっせん".into(),
                        ('千', Some(x)) => format!("{}せん", digit(x)?),
                        _ => return None,
                    };
                    out.push_str(&r);
                    d = None;
                }
                _ => {
                    digit(c)?;
                    if d.is_some() {
                        return None; // 「二三」這類並列不念
                    }
                    d = Some(c);
                }
            }
        }
        if let Some(x) = d {
            out.push_str(digit(x)?);
        }
        Some(out)
    };
    if s.is_empty() {
        return None;
    }
    match s.split_once('万') {
        Some((hi, lo)) if !hi.is_empty() => Some(format!("{}まん{}", section(hi)?, section(lo)?)),
        Some(_) => None,
        None => section(s),
    }
}

/// 數字讀音＋助數詞的念法（音便）。有固定念法的（一人、一つ）查表；1・6・8・10 接か／さ／た／は行變促音，
/// は行接在 1・6・8・10 後變半濁音、接在 3 後變濁音（三分は さんぷん）。拿不準的回傳 None（不標讀音）。
fn counter_reading(num: &str, counter: &str, counter_r: &str) -> Option<String> {
    let last_digit = |suffix: &str| num.ends_with(suffix);
    match counter {
        "人" => {
            return Some(match num {
                "いち" => "ひとり".into(),
                "に" => "ふたり".into(),
                _ if last_digit("よん") => format!("{}にん", &num[..num.len() - "ん".len()]),
                _ => format!("{num}にん"),
            })
        }
        "つ" => {
            const T: [(&str, &str); 9] = [("いち", "ひとつ"), ("に", "ふたつ"), ("さん", "みっつ"), ("よん", "よっつ"), ("ご", "いつつ"), ("ろく", "むっつ"), ("なな", "ななつ"), ("はち", "やっつ"), ("きゅう", "ここのつ")];
            return T.iter().find(|(n, _)| *n == num).map(|(_, r)| (*r).into());
        }
        "日" | "月" | "時" => return None,
        _ => {}
    }
    let c0 = counter_r.chars().next()?;
    let row = |s: &str| s.contains(c0);
    let (k, sa, ta, ha) = (row("かきくけこ"), row("さしすせそ"), row("たちつてと"), row("はひふへほ"));
    let sokuon = |n: &str| -> Option<String> {
        for (from, to) in [("いち", "いっ"), ("ろく", "ろっ"), ("はち", "はっ"), ("じゅう", "じゅっ"), ("ひゃく", "ひゃっ"), ("びゃく", "びゃっ"), ("ぴゃく", "ぴゃっ")] {
            if n.ends_with(from) {
                return Some(format!("{}{}", &n[..n.len() - from.len()], to));
            }
        }
        None
    };
    let handaku = |c: char| -> char { char::from_u32(c as u32 + 2).unwrap_or(c) }; // は→ぱ
    let daku = |c: char| -> char { char::from_u32(c as u32 + 1).unwrap_or(c) }; // は→ば
    let rest: String = counter_r.chars().skip(1).collect();
    if ha {
        if let Some(s) = sokuon(num) {
            return Some(format!("{s}{}{rest}", handaku(c0)));
        }
        if num.ends_with("さん") {
            return Some(format!("{num}{}{rest}", if counter == "分" { handaku(c0) } else { daku(c0) }));
        }
        if num.ends_with("よん") && counter == "分" {
            return Some(format!("{num}{}{rest}", handaku(c0)));
        }
        return Some(format!("{num}{counter_r}"));
    }
    if k || sa || ta {
        if let Some(s) = sokuon(num) {
            // 六＋さ／た行一般不促音（ろくさい），十・一・八才促音
            if num.ends_with("ろく") && !k {
                return Some(format!("{num}{counter_r}"));
            }
            return Some(format!("{s}{counter_r}"));
        }
    }
    Some(format!("{num}{counter_r}"))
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

    /// 「詞(讀音)」以 | 串起；讀音和寫法相同或空白時只寫寫法。
    fn show(t: &mut Tagger<Arc<Dictionary>>, line: &str) -> String {
        let toks = tokenize_line(t, line);
        let joined: String = toks.iter().map(|k| k.t.as_str()).collect();
        assert_eq!(joined, line, "切完要串回原文");
        toks.iter().map(|k| if k.r.is_empty() || k.r == k.t { k.t.clone() } else { format!("{}({})", k.t, k.r) }).collect::<Vec<_>>().join("|")
    }

    /// 符號（♪、♡、～）不能點；英文詞可以
    #[test]
    fn symbols_are_not_words() {
        let Some((d, _)) = tagger() else { return };
        let mut t = Tagger::new(d.clone());
        for s in ["♪", "♡", "～", "☆", "ー"] {
            assert!(tokenize_line(&mut t, s).iter().all(|k| k.l.is_none()), "{s}");
        }
        assert!(tokenize_line(&mut t, "I'm")[0].l.is_some());
    }

    /// 切詞規格（2026-12-16）的回歸案例：活用鏈合併、辭典保護、不過度合併、數詞讀音、IPADIC 念錯的詞。
    #[test]
    fn display_tokens() {
        let Some((d, _)) = tagger() else { return };
        let mut t = Tagger::new(d.clone());
        let cases = [
            // 1. 活用形＋助動詞／て／ば 合成一個顯示詞
            ("聞こえた", "聞こえた(きこえた)"),
            ("寒かった", "寒かった(さむかった)"),
            // IPADIC 有時把ちゃう標成自立動詞，照樣接在連用形後面
            ("僕はどうなっちゃうんだろう", "僕(ぼく)|は|どう|なっちゃう|ん|だろう"),
            ("食べちゃった", "食べちゃった(たべちゃった)"),
            ("寒くない", "寒くない(さむくない)"),
            ("食べさせられた", "食べさせられた(たべさせられた)"),
            ("行ってしまった", "行ってしまった(いってしまった)"),
            ("探している", "探している(さがしている)"),
            ("見ていたい", "見ていたい(みていたい)"),
            ("持ってる", "持ってる(もってる)"),
            ("聞かせてくれよ", "聞かせてくれ(きかせてくれ)|よ"),
            ("懲りずに", "懲りずに(こりずに)"),
            ("知らなかった", "知らなかった(しらなかった)"),
            ("帰ろう", "帰ろう(かえろう)"),
            ("書けば", "書けば(かけば)"),
            ("やらなくちゃ", "やらなくちゃ"),
            // 固定切錯的組合：月份、〜つ、着く的音便；英文縮寫不從撇號切開
            ("8月の雨", "8月(はちがつ)|の|雨(あめ)"),
            ("7月", "7月(しちがつ)"),
            ("何月", "何月(なんがつ)"),
            ("3つの願い", "3つ(みっつ)|の|願い(ねがい)"),
            ("駅に着いた", "駅(えき)|に|着いた(ついた)"),
            ("辿り着いた", "辿り着いた(たどりついた)"),
            ("I'm ready", "I'm| |ready"),
            ("Don’t cry 泣かないで", "Don’t| |cry| |泣かないで(なかないで)"),
            ("あの日の'約束'", "あの|日(ひ)|の|'|約束(やくそく)|'"),
            // 複合動詞、補助形容詞
            ("思い出した", "思い出した(おもいだした)"),
            ("歩き出す", "歩き出す(あるきだす)"),
            ("食べやすい", "食べやすい(たべやすい)"),
            // な形容詞、サ變
            ("静かな部屋", "静かな(しずかな)|部屋(へや)"),
            ("静かだった", "静かだった(しずかだった)"),
            ("静かじゃない", "静かじゃない(しずかじゃない)"),
            ("具体的な", "具体的な(ぐたいてきな)"),
            ("勉強できた", "勉強できた(べんきょうできた)"),
            // 名詞＋接尾、接頭詞
            ("僕たち", "僕たち(ぼくたち)"),
            ("お茶", "お茶(おちゃ)"),
            // 2. 辭典保護：IPADIC 會切開或念錯的
            ("空回って", "空回って(からまわって)"),
            ("振り解いて", "振り解いて(ふりほどいて)"),
            ("どこかへ", "どこか|へ"),
            ("何かが", "何か(なにか)|が"),
            ("いつも", "いつも"),
            ("ありがとう", "ありがとう"),
            ("味気ないんだ", "味気ない(あじけない)|ん|だ"),
            ("傍に居て", "傍(そば)|に|居て(いて)"),
            ("歪んだ螺旋", "歪んだ(ゆがんだ)|螺旋(らせん)"),
            ("結局君一人だったよね", "結局(けっきょく)|君(きみ)|一人(ひとり)|だった|よ|ね"),
            // 3. 不過度合併：助詞、終助詞、名詞與名詞各自成詞
            ("君の声が 聞こえた夜に", "君(きみ)|の|声(こえ)|が| |聞こえた(きこえた)|夜(よる)|に"),
            ("今日は雨", "今日(きょう)|は|雨(あめ)"),
            ("行くよ", "行く(いく)|よ"),
            ("砕け散る", "砕け(くだけ)|散る(ちる)"),
            // 4. 數詞＋助數詞的音便
            ("3人で", "3人(さんにん)|で"),
            ("一人で歩く", "一人(ひとり)|で|歩く(あるく)"),
            ("二人の夢", "二人(ふたり)|の|夢(ゆめ)"),
            ("百回", "百回(ひゃっかい)"),
            ("何百回の夜", "何百回(なんびゃっかい)|の|夜(よる)"),
            ("三百円", "三百円(さんびゃくえん)"),
            ("何千回", "何千回(なんぜんかい)"),
            ("十分だ", "十分だ(じゅうぶんだ)"),
            ("十分後", "十分(じゅうぶん)|後(ご)"),
            ("これから先何十年分の", "これから|先(さき)|何十年分(なんじゅうねんぶん)|の"),
            ("十年分", "十年分(じゅうねんぶん)"),
            // 小數、千分位、三位數以上的阿拉伯數字（8.8畳 原本切成 8|.|8畳，8. 沒有讀音）
            ("8.8畳の部屋", "8.8畳(はってんはちじょう)|の|部屋(へや)"),
            ("８．８畳", "８．８畳(はってんはちじょう)"),
            ("0.5秒", "0.5秒(れいてんごびょう)"),
            ("1.5倍", "1.5倍(いってんごばい)"),
            ("1,000円", "1,000円(せんえん)"),
            ("100人", "100人(ひゃくにん)"),
            ("2026年", "2026年(にせんにじゅうろくねん)"),
            ("1本", "1本(いっぽん)"),
            // 標點、括號不黏在詞上
            ("(落ちてく過去は)", "(|落ちてく(おちてく)|過去(かこ)|は|)"),
        ];
        let mut bad = Vec::new();
        for (line, want) in cases {
            let got = show(&mut t, line);
            if got != want {
                bad.push(format!("{line}: {got}  （預期 {want}）"));
            }
        }
        assert!(bad.is_empty(), "\n{}", bad.join("\n"));
    }

    /// 小卡要用的原形、詞性與活用說明（寒かった → 原形 寒い・過去）。
    #[test]
    fn keeps_lemma_and_form() {
        let Some((d, _)) = tagger() else { return };
        let mut t = Tagger::new(d.clone());
        let one = |t: &mut Tagger<Arc<Dictionary>>, w: &str| tokenize_line(t, w).into_iter().next().unwrap();
        let k = one(&mut t, "寒かった");
        assert_eq!((k.l.as_deref(), k.p.as_str(), k.f.as_deref()), (Some("寒い"), "い形容詞", Some("過去")));
        let k = one(&mut t, "食べさせられた");
        assert_eq!((k.l.as_deref(), k.f.as_deref()), (Some("食べる"), Some("使役・被動／可能・過去")));
        let k = one(&mut t, "静かな");
        assert_eq!((k.l.as_deref(), k.p.as_str(), k.f.as_deref()), (Some("静か"), "な形容詞", Some("修飾名詞")));
        let k = one(&mut t, "具体的な");
        assert_eq!(k.p, "な形容詞");
        let k = one(&mut t, "勉強できた");
        assert_eq!((k.l.as_deref(), k.f.as_deref()), (Some("勉強する"), Some("可能・過去")));
        // 合併的詞保留各形態素（前端用來套 AI 的特殊念法）
        let k = one(&mut t, "聞こえた");
        assert_eq!(k.m.as_ref().map(|m| m.len()), Some(2));
        // 原形和寫法相同時不給活用說明
        assert!(one(&mut t, "歩く").f.is_none());
        // 助詞沒有原形（小卡用內建助詞卡）
        assert!(tokenize_line(&mut t, "君の")[1].l.is_none());
    }
}

#[cfg(test)]
mod explore {
    use super::*;
    #[test]
    fn dump() {
        let dir = std::env::temp_dir().join("zako-mecab-test");
        std::fs::create_dir_all(&dir).unwrap();
        let d = Arc::new(bundled::IPADIC.open_in(&dir).unwrap());
        let mut t = Tagger::new(d.clone());
        if let Ok(f) = std::env::var("LYR") {
            let txt = std::fs::read_to_string(f).unwrap();
            let w0 = std::time::Instant::now();
            let _ = tokenize_line(&mut t, "空回って寒かった"); // 暖機：第一次會建 Kanjium 索引
            println!("== 暖機 {:?}", w0.elapsed());
            let t0 = std::time::Instant::now();
            let mut n = 0;
            for line in txt.lines().filter(|l| !l.trim().is_empty()) {
                let toks = tokenize_line(&mut t, line);
                n += 1;
                println!("{}", toks.iter().map(|k| if k.r.is_empty() || k.r == k.t { k.t.clone() } else { format!("{}({})", k.t, k.r) }).collect::<Vec<_>>().join("|"));
            }
            println!("== {} 行 {:?}", n, t0.elapsed());
            return;
        }
        if let Ok(c) = std::env::var("TOKS") {
            for line in c.split('|') {
                let toks = tokenize_line(&mut t, line);
                println!("{line}: {}", toks.iter().map(|k| format!("{}({})[{}{}{}]", k.t, k.r, k.l.clone().unwrap_or_default(), if k.p.is_empty() { String::new() } else { format!(" {}", k.p) }, k.f.as_ref().map(|f| format!(" {f}")).unwrap_or_default())).collect::<Vec<_>>().join(" | "));
            }
            return;
        }
        let cases = std::env::var("CASES").unwrap_or_default();
        for line in cases.split('|') {
            let p = t.parse(line).unwrap();
            let s: Vec<String> = p.into_iter().filter(|n| !matches!(n.kind(), NodeKind::Bos | NodeKind::Eos)).map(|n| format!("{}[{}]", n.surface(), n.feature())).collect();
            println!("{line}:\n  {}", s.join("\n  "));
        }
    }
}
