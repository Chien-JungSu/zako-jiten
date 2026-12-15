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

#[cfg(test)]
mod tests {
    #[test]
    fn levels() {
        assert_eq!(super::level("会う", "あう"), Some("N5"));
        assert_eq!(super::level("約束", "やくそく"), Some("N4"));
        assert_eq!(super::level("約束", "やくぞく"), None);
        assert_eq!(super::level("存在しない語", ""), None);
    }
}
