//! 簡單的除錯記錄：寫到 app log 資料夾的 debug.log（例如每次網路搜尋用的關鍵字與結果筆數），方便追查。
//! 超過 512 KB 就改名成 debug.old.log 重新開始。不記錄 API key 或對話內容。

use std::io::Write;
use std::path::PathBuf;
use std::sync::OnceLock;

static PATH: OnceLock<PathBuf> = OnceLock::new();

pub fn init(dir: PathBuf) {
    let _ = std::fs::create_dir_all(&dir);
    let _ = PATH.set(dir.join("debug.log"));
}

pub fn dir() -> Option<PathBuf> {
    PATH.get().and_then(|p| p.parent().map(|d| d.to_path_buf()))
}

pub fn log(msg: &str) {
    let Some(path) = PATH.get() else { return };
    if std::fs::metadata(path).map(|m| m.len() > 512 * 1024).unwrap_or(false) {
        let _ = std::fs::rename(path, path.with_file_name("debug.old.log"));
    }
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "[{secs}] {msg}");
    }
}

/// 讀出記錄的最後幾行，並遮罩可能的敏感資訊（API key、token、email、使用者資料夾名稱），給使用者附在問題回報裡。
pub fn tail_masked(lines: usize) -> String {
    let Some(path) = PATH.get() else { return String::new() };
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let all: Vec<&str> = text.lines().collect();
    let start = all.len().saturating_sub(lines);
    all[start..].iter().map(|l| mask(l)).collect::<Vec<_>>().join("\n")
}

/// 遮罩一行文字裡的敏感資訊。
pub fn mask(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut word = String::new();
    let flush = |w: &mut String, out: &mut String| {
        if !w.is_empty() {
            out.push_str(&mask_word(w));
            w.clear();
        }
    };
    for ch in line.chars() {
        if ch.is_whitespace() || "\"'(),;<>[]{}「」（）、，。".contains(ch) {
            flush(&mut word, &mut out);
            out.push(ch);
        } else {
            word.push(ch);
        }
    }
    flush(&mut word, &mut out);
    out
}

fn mask_word(w: &str) -> String {
    let lower = w.to_ascii_lowercase();
    // 常見的 key／token 前綴
    if ["sk-", "sk_", "aiza", "tvly-", "ghp_", "gho_", "github_pat_", "xox", "bearer"].iter().any(|p| lower.starts_with(p)) && w.len() > 8 {
        return "[已遮罩]".into();
    }
    // 很長的英數字串（像 key 或 token）
    let tokenish = w.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if tokenish && w.len() >= 32 && w.chars().any(|c| c.is_ascii_digit()) {
        return "[已遮罩]".into();
    }
    // email
    if let Some(at) = w.find('@') {
        if at > 0 && w[at + 1..].contains('.') {
            return "[email]".into();
        }
    }
    // 使用者資料夾名稱：C:\Users\名字\… 或 /home/名字/…
    for key in ["\\Users\\", "/Users/", "/home/"] {
        if let Some(i) = w.find(key) {
            let rest = &w[i + key.len()..];
            let end = rest.find(['\\', '/']).unwrap_or(rest.len());
            return format!("{}{}<user>{}", &w[..i], key, &rest[end..]);
        }
    }
    w.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_secrets_and_user_paths() {
        assert_eq!(mask("key sk-ant-api03-abcdefghijk used"), "key [已遮罩] used");
        assert_eq!(mask("AIzaSyA1234567890abcdefg"), "[已遮罩]");
        assert_eq!(mask("mail me@example.com ok"), "mail [email] ok");
        assert_eq!(mask(r"C:\Users\Su\AppData\x.log"), r"C:\Users\<user>\AppData\x.log");
        assert_eq!(mask("search[DDG] 晩餐歌 → 10 筆"), "search[DDG] 晩餐歌 → 10 筆");
    }
}
