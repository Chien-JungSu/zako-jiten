//! 重音辭典：Kanjium 的 accents.txt（Uros O.，CC BY-SA 4.0；底稿來自 EDRDG 的 EDICT）。
//! 每行「詞\t讀音\t重音」，片假名詞讀音欄是空的；重音可有多個（「0,2」），
//! 也可能依詞性不同（「(副)1,(形動)0」）。查得到就以辭典為準，查不到才用 AI 給的重音。

use std::collections::HashMap;
use std::sync::OnceLock;

static DATA: &str = include_str!("../data/accents.tsv");

struct Row {
    reading: &'static str,
    accents: &'static str,
}

fn index() -> &'static (HashMap<&'static str, Vec<Row>>, HashMap<String, Vec<&'static str>>) {
    static IDX: OnceLock<(HashMap<&'static str, Vec<Row>>, HashMap<String, Vec<&'static str>>)> = OnceLock::new();
    IDX.get_or_init(|| {
        let mut by_word: HashMap<&'static str, Vec<Row>> = HashMap::new();
        let mut by_reading: HashMap<String, Vec<&'static str>> = HashMap::new();
        for line in DATA.lines() {
            let mut f = line.split('\t');
            let (Some(w), Some(r), Some(a)) = (f.next(), f.next(), f.next()) else { continue };
            by_word.entry(w).or_default().push(Row { reading: r, accents: a });
            let kana = if r.is_empty() { w } else { r };
            by_reading.entry(hira(kana)).or_default().push(a);
        }
        (by_word, by_reading)
    })
}

/// 片假名轉平假名、去空白，用來比對讀音。
pub fn hira(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_whitespace())
        .map(|c| if ('ァ'..='ヶ').contains(&c) { char::from_u32(c as u32 - 0x60).unwrap_or(c) } else { c })
        .collect()
}

fn is_kana(s: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| ('ぁ'..='ゖ').contains(&c) || ('ァ'..='ヺ').contains(&c) || c == 'ー')
}

/// 依詞性挑重音：「(副)1,(形動)0」這類依詞性不同時，對上詞性就用那個；否則用第一個數字（主要重音）。
pub fn pick(accents: &str, pos: &str) -> Option<i32> {
    let want = if pos.contains("副詞") {
        Some("副")
    } else if pos.contains("な形容詞") || pos.contains("形容動詞") {
        Some("形動")
    } else if pos.contains("代名詞") {
        Some("代")
    } else if pos.contains("名詞") {
        Some("名")
    } else {
        None
    };
    let mut tags: Vec<&str> = Vec::new();
    let mut first: Option<i32> = None;
    for part in accents.split(',') {
        let mut p = part.trim();
        if let Some(rest) = p.strip_prefix('(') {
            if let Some(end) = rest.find(')') {
                tags = rest[..end].split(';').collect();
                p = &rest[end + 1..];
            }
        }
        let Ok(n) = p.trim().parse::<i32>() else { continue };
        if first.is_none() {
            first = Some(n);
        }
        if let Some(w) = want {
            if tags.iter().any(|t| *t == w) {
                return Some(n);
            }
        }
    }
    first
}

/// 查重音。詞和讀音都要對上；純假名詞查不到時改用讀音查，且所有候選的主要重音要一致才採用。
pub fn lookup(word: &str, reading: &str, pos: &str) -> Option<i32> {
    let (by_word, by_reading) = index();
    let word = word.trim();
    let rd = hira(reading);
    if let Some(rows) = by_word.get(word) {
        let hit = rows.iter().find(|r| if r.reading.is_empty() { hira(word) == rd || rd.is_empty() } else { hira(r.reading) == rd });
        if let Some(r) = hit {
            return pick(r.accents, pos);
        }
    }
    if is_kana(word) {
        let cands = by_reading.get(&hira(word))?;
        let picks: Vec<i32> = cands.iter().filter_map(|a| pick(a, pos)).collect();
        if !picks.is_empty() && picks.iter().all(|p| *p == picks[0]) {
            return Some(picks[0]);
        }
    }
    None
}

/// 辭典裡有沒有這個詞（漢字詞照寫法查，純假名詞照讀音查）。用來判斷輸入是不是既有的日文詞。
pub fn has_word(word: &str) -> bool {
    let (by_word, by_reading) = index();
    let w = word.trim();
    if w.is_empty() {
        return false;
    }
    by_word.contains_key(w) || (is_kana(w) && by_reading.contains_key(&hira(w)))
}

/// 辭典裡讀音唯一的詞的平假名讀音（同一寫法有兩種以上讀音，例如「今日」，就不回傳）。給振假名備援用。
pub fn unique_reading(word: &str) -> Option<String> {
    let (by_word, _) = index();
    let rows = by_word.get(word.trim())?;
    let mut out: Option<String> = None;
    for r in rows {
        if r.reading.is_empty() {
            return None;
        }
        let h = hira(r.reading);
        match &out {
            Some(o) if *o != h => return None,
            _ => out = Some(h),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn looks_up_known_words() {
        assert_eq!(lookup("忘れる", "わすれる", "一段動詞（他動詞）"), Some(0));
        assert_eq!(lookup("入れる", "いれる", ""), Some(0));
        assert_eq!(lookup("約束", "やくそく", "名詞"), Some(0));
        assert_eq!(lookup("テレビ", "テレビ", "名詞"), Some(1));
        assert_eq!(lookup("コーヒー", "こーひー", "名詞"), Some(3));
        // 讀音對不上就不採用（避免用錯讀音的重音）
        assert_eq!(lookup("忘れる", "わすれ", ""), None);
        assert_eq!(lookup("鳴潮", "めいちょう", ""), None);
    }

    #[test]
    fn unique_readings_only() {
        assert_eq!(unique_reading("試験").as_deref(), Some("しけん"));
        assert_eq!(unique_reading("今日"), None);
        assert_eq!(unique_reading("存在しない語ゾ"), None);
    }

    #[test]
    fn knows_existing_words() {
        assert!(has_word("一輪"));
        assert!(has_word("忘れる"));
        assert!(has_word("こーひー"));
        assert!(!has_word("放進去"));
        assert!(!has_word(""));
    }

    #[test]
    fn picks_by_part_of_speech() {
        assert_eq!(pick("(副)1,(形動)0", "な形容詞"), Some(0));
        assert_eq!(pick("(副)1,(形動)0", "副詞"), Some(1));
        assert_eq!(pick("(副)1,(形動)0", "動詞"), Some(1));
        assert_eq!(pick("0,2", ""), Some(0));
        assert_eq!(pick("(名)2,0,(副)0", "名詞"), Some(2));
    }
}

/// 這個寫法在辭典裡的所有讀音（平假名；片假名詞與純假名詞是寫法本身）。給切詞的辭典保護用。
pub fn readings(word: &str) -> Vec<String> {
    let (by_word, _) = index();
    by_word
        .get(word)
        .map(|rows| rows.iter().map(|r| hira(if r.reading.is_empty() { word } else { r.reading })).collect())
        .unwrap_or_default()
}
