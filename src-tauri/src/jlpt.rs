//! JLPT 詞彙等級（小字卡的本機骨架）。資料：open-anki-jlpt-decks（MIT），原始資料 Jonathan Waller（tanos.co.uk，CC BY）。
use std::collections::HashMap;
use std::sync::OnceLock;

static DATA: &str = include_str!("../data/jlpt.tsv");

fn index() -> &'static HashMap<&'static str, Vec<(&'static str, &'static str)>> {
    static IDX: OnceLock<HashMap<&'static str, Vec<(&'static str, &'static str)>>> = OnceLock::new();
    IDX.get_or_init(|| {
        let mut m: HashMap<&str, Vec<(&str, &str)>> = HashMap::new();
        for l in DATA.lines().filter(|l| !l.starts_with('#')) {
            let mut c = l.split('\t');
            if let (Some(w), Some(r), Some(n)) = (c.next(), c.next(), c.next()) {
                m.entry(w).or_default().push((r, n));
            }
        }
        m
    })
}

/// 詞＋讀音的 JLPT 等級；讀音空白時，這個詞只有一種等級才回傳。
pub fn level(word: &str, reading: &str) -> Option<&'static str> {
    let rows = index().get(word)?;
    let r = crate::accent::hira(reading);
    if !r.is_empty() {
        if let Some((_, n)) = rows.iter().find(|(x, _)| crate::accent::hira(x) == r) {
            return Some(n);
        }
        // 假名詞（讀音就是詞本身）
        return None;
    }
    let first = rows[0].1;
    rows.iter().all(|(_, n)| *n == first).then_some(first)
}

/// 依 JLPT 等級隨機抽出不重複的 `(word, reading)` 種子詞彙。
/// 使用簡單的 xorshift64 + Fisher-Yates 洗牌，不增加外部亂數 crate 相依。
pub fn sample_words(level: &str, count: usize, seed: u64, exclude: &[String]) -> Vec<(String, String)> {
    if count == 0 {
        return Vec::new();
    }
    let excl: std::collections::HashSet<&str> = exclude.iter().map(|s| s.trim()).collect();
    let mut seen: std::collections::HashSet<&str> = std::collections::HashSet::new();
    let mut pool: Vec<(&str, &str)> = Vec::new();
    for l in DATA.lines().filter(|l| !l.starts_with('#')) {
        let mut c = l.split('\t');
        if let (Some(w), Some(r), Some(n)) = (c.next(), c.next(), c.next()) {
            if n == level && !excl.contains(w) && seen.insert(w) {
                pool.push((w, r));
            }
        }
    }
    let mut state = if seed == 0 { 0x9E37_79B9_7F4A_7C15 } else { seed };
    let mut next_u64 = || -> u64 {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state
    };
    let len = pool.len();
    for i in (1..len).rev() {
        let j = (next_u64() as usize) % (i + 1);
        pool.swap(i, j);
    }
    pool.into_iter().take(count).map(|(w, r)| (w.to_string(), r.to_string())).collect()
}

/// 批次查詢一組詞對應的 JLPT 等級（同詞有不同讀音時取最容易／最高頻的較低級，例如 N5 優先於 N1）。
pub fn levels_map(words: &[String]) -> HashMap<String, String> {
    let rank = |n: &str| match n {
        "N5" => 5,
        "N4" => 4,
        "N3" => 3,
        "N2" => 2,
        "N1" => 1,
        _ => 0,
    };
    let mut out = HashMap::new();
    let idx = index();
    for w in words {
        let w = w.trim();
        if w.is_empty() || out.contains_key(w) {
            continue;
        }
        if let Some(rows) = idx.get(w) {
            if let Some((_, best)) = rows.iter().max_by_key(|(_, n)| rank(n)) {
                out.insert(w.to_string(), (*best).to_string());
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn levels() {
        assert_eq!(super::level("会う", "あう"), Some("N5"));
        assert_eq!(super::level("約束", "やくそく"), Some("N4"));
        assert_eq!(super::level("約束", "やくぞく"), None);
        assert_eq!(super::level("存在しない語", ""), None);
    }

    #[test]
    fn samples_unique_and_excludes() {
        let excl = vec!["会う".to_string(), "ああ".to_string()];
        let s1 = super::sample_words("N5", 20, 42, &excl);
        let s2 = super::sample_words("N5", 20, 99, &excl);
        assert_eq!(s1.len(), 20);
        assert_ne!(s1, s2);
        let mut seen = std::collections::HashSet::new();
        for (w, r) in &s1 {
            assert!(!excl.contains(w));
            assert!(!r.is_empty());
            assert!(seen.insert(w.clone()));
            assert_eq!(super::level(w, r), Some("N5"));
        }
        let m = super::levels_map(&["会う".into(), "約束".into(), "存在しない語".into()]);
        assert_eq!(m.get("会う").map(String::as_str), Some("N5"));
        assert_eq!(m.get("約束").map(String::as_str), Some("N4"));
        assert!(!m.contains_key("存在しない語"));
    }
}
