//! 朗讀：連到使用者電腦上執行的 VOICEVOX ENGINE（預設 http://127.0.0.1:50021）。
//! 規則：不把漢字丟給引擎猜讀音，一律用條目已知的平假名讀音合成，並帶入重音位置。
//! 音檔快取以「引擎+style」為命名空間，換 style 不會播到舊音檔。
//! 引擎沒開時由前端改用 Windows 內建日文語音。

use base64::Engine as _;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

/// 連本機引擎用的 client：不走系統代理（開著代理軟體時，連 127.0.0.1 也可能被送去代理而連不上）。
fn client() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| reqwest::Client::builder().no_proxy().build().unwrap_or_default())
}

/// 引擎卡住時不要一直等：第一次用某個聲音要載入模型，留寬一點。
const QUERY_TIMEOUT: Duration = Duration::from_secs(60);
const SYNTH_TIMEOUT: Duration = Duration::from_secs(180);

const SMALL: &[char] = &[
    'ャ', 'ュ', 'ョ', 'ァ', 'ィ', 'ゥ', 'ェ', 'ォ', 'ヮ',
];

pub fn to_katakana(s: &str) -> String {
    s.chars()
        .map(|c| {
            let u = c as u32;
            if (0x3041..=0x3096).contains(&u) {
                char::from_u32(u + 0x60).unwrap_or(c)
            } else {
                c
            }
        })
        .collect()
}

/// 把假名切成「拍」：拗音小字併入前一拍；促音、長音各自成拍。
pub fn morae(kana: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for c in to_katakana(kana).chars().filter(|c| !c.is_whitespace()) {
        if SMALL.contains(&c) {
            if let Some(last) = out.last_mut() {
                last.push(c);
                continue;
            }
        }
        out.push(c.to_string());
    }
    out
}

/// 長音「ー」換成前一拍的母音（コーヒー → コオヒイ）：引擎的假名記法不認得「ー」，
/// 整句會解析失敗、改用引擎自己猜的重音。發音和引擎自己處理「ー」的結果相同。
fn expand_long_vowels(morae: &mut [String]) {
    for i in 1..morae.len() {
        if morae[i] != "ー" {
            continue;
        }
        let v = match morae[i - 1].chars().last() {
            Some(c) if "アァカガサザタダナハバパマヤャラワヮ".contains(c) => "ア",
            Some(c) if "イィキギシジチヂニヒビピミリ".contains(c) => "イ",
            Some(c) if "ウゥクグスズツヅヌフブプムユュルヴ".contains(c) => "ウ",
            Some(c) if "エェケゲセゼテデネヘベペメレ".contains(c) => "エ",
            Some(c) if "オォコゴソゾトドノホボポモヨョロヲ".contains(c) => "オ",
            _ => continue,
        };
        morae[i] = v.to_string();
    }
}

/// 產生 VOICEVOX 的 AquesTalk 風格假名記法：在重音核所在的拍後面加 '。
/// 平板型（0）在單獨念時與尾高型聽起來相同，標在最後一拍。
pub fn kana_notation(kana: &str, accent: u32) -> String {
    let mut m = morae(kana);
    expand_long_vowels(&mut m);
    if m.is_empty() {
        return String::new();
    }
    let pos = if accent == 0 || accent as usize > m.len() { m.len() } else { accent as usize };
    let mut s = String::new();
    for (i, mora) in m.iter().enumerate() {
        s.push_str(mora);
        if i + 1 == pos {
            s.push('\'');
        }
    }
    s
}

fn cache_path(cache_dir: &Path, speaker: u32, kana: &str, accent: Option<u32>) -> PathBuf {
    let mut h = Sha256::new();
    h.update(kana.as_bytes());
    h.update(format!("|{accent:?}").as_bytes());
    // 以前「ー」的詞重音沒有套用成功，舊音檔不要再用
    if accent.is_some() && kana.contains('ー') {
        h.update(b"|long2");
    }
    let name = hex::encode(&h.finalize()[..16]);
    cache_dir.join("tts").join(format!("voicevox-style{speaker}")).join(format!("{name}.wav"))
}

/// 完整的 wav（開頭是 RIFF，長度和標頭寫的一致）；寫到一半的快取檔不能用。
fn is_wav(b: &[u8]) -> bool {
    b.len() > 44 && &b[..4] == b"RIFF" && &b[8..12] == b"WAVE" && u32::from_le_bytes([b[4], b[5], b[6], b[7]]) as usize + 8 <= b.len()
}

/// 先寫暫存檔再改名，別的朗讀不會讀到寫一半的檔案。
fn save_cache(path: &Path, wav: &[u8]) {
    static N: AtomicU32 = AtomicU32::new(0);
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let tmp = path.with_extension(format!("{}-{}.tmp", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    if std::fs::write(&tmp, wav).is_err() || std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
}

pub async fn version(base: &str) -> Option<String> {
    let resp = client()
        .get(format!("{base}/version"))
        .timeout(Duration::from_secs(2))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.json::<String>().await.ok()
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SpeakerStyle {
    pub id: u32,
    pub name: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct Speaker {
    pub name: String,
    pub styles: Vec<SpeakerStyle>,
}

/// 查詢本機 VOICEVOX ENGINE 可用的角色與 style 清單（聽解多角色配音用）。
pub async fn speakers(base: &str) -> Vec<Speaker> {
    let Ok(resp) = client()
        .get(format!("{base}/speakers"))
        .timeout(Duration::from_secs(2))
        .send()
        .await
    else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    resp.json::<Vec<Speaker>>().await.unwrap_or_default()
}

/// 請引擎（OpenJTalk）推定一個詞的重音核位置，給 AI 沒提供重音的詞（多半是外來語或作品名）用。
/// 只在引擎把整個讀音當成一個重音句時採用；VOICEVOX 的平板型以「重音在最後一拍」表示，換成 0。
pub async fn estimate_accent(base: &str, speaker: u32, kana: &str) -> Option<u32> {
    let kata = to_katakana(kana);
    let n = morae(kana).len();
    let v: serde_json::Value = client()
        .post(format!("{base}/accent_phrases"))
        .query(&[("text", kata.as_str()), ("speaker", &speaker.to_string())])
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()?;
    let phrases = v.as_array()?;
    if phrases.len() != 1 {
        return None;
    }
    let p = &phrases[0];
    let count = p["moras"].as_array()?.len();
    if count != n {
        return None;
    }
    let acc = p["accent"].as_u64()? as u32;
    Some(if acc as usize >= n { 0 } else { acc })
}

/// 回傳 base64 的 wav。
pub async fn speak(
    base: &str,
    cache_dir: &Path,
    speaker: u32,
    kana: &str,
    accent: Option<u32>,
) -> Result<String, String> {
    let path = cache_path(cache_dir, speaker, kana, accent);
    if let Some(bytes) = std::fs::read(&path).ok().filter(|b| is_wav(b)) {
        return Ok(base64::engine::general_purpose::STANDARD.encode(bytes));
    }
    let c = client();
    let kata = to_katakana(kana);
    let mut query: serde_json::Value = c
        .post(format!("{base}/audio_query"))
        .query(&[("text", kata.as_str()), ("speaker", &speaker.to_string())])
        .timeout(QUERY_TIMEOUT)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    if let Some(acc) = accent {
        let notation = kana_notation(kana, acc);
        let phrases: Result<serde_json::Value, String> = async {
            c.post(format!("{base}/accent_phrases"))
                .query(&[
                    ("text", notation.as_str()),
                    ("speaker", &speaker.to_string()),
                    ("is_kana", "true"),
                ])
                .timeout(QUERY_TIMEOUT)
                .send()
                .await
                .map_err(|e| e.to_string())?
                .error_for_status()
                .map_err(|e| e.to_string())?
                .json()
                .await
                .map_err(|e| e.to_string())
        }
        .await;
        // 記法解析失敗時退回引擎自己推的重音，仍以假名合成
        if let Ok(p) = phrases {
            query["accent_phrases"] = p;
        }
    }

    let wav = c
        .post(format!("{base}/synthesis"))
        .query(&[("speaker", speaker.to_string())])
        .json(&query)
        .timeout(SYNTH_TIMEOUT)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .bytes()
        .await
        .map_err(|e| e.to_string())?;
    if !is_wav(&wav) {
        return Err("VOICEVOX 回傳的音檔不完整".into());
    }
    save_cache(&path, &wav);
    Ok(base64::engine::general_purpose::STANDARD.encode(&wav))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_morae_and_marks_accent() {
        assert_eq!(morae("めいちょう"), vec!["メ", "イ", "チョ", "ウ"]);
        assert_eq!(morae("がっこう").len(), 4);
        assert_eq!(kana_notation("おし", 0), "オシ'");
        assert_eq!(kana_notation("やくそく", 0), "ヤクソク'");
        assert_eq!(kana_notation("いのち", 1), "イ'ノチ");
        // 引擎的假名記法不認得「ー」
        assert_eq!(kana_notation("コーヒー", 3), "コオヒ'イ");
        assert_eq!(kana_notation("コンピューター", 3), "コンピュ'ウタア");
        assert_eq!(kana_notation("パーティー", 1), "パ'アティイ");
    }

    fn wav(n: usize) -> Vec<u8> {
        let mut b = b"RIFF".to_vec();
        b.extend(((36 + n) as u32).to_le_bytes());
        b.extend(b"WAVE");
        b.resize(44 + n, 0);
        b
    }

    /// 假的引擎：記下收到的請求，照路徑回應。
    fn fake_engine() -> (String, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", l.local_addr().unwrap());
        let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let log2 = log.clone();
        std::thread::spawn(move || {
            for s in l.incoming() {
                let mut s = s.unwrap();
                let mut buf = vec![0u8; 65536];
                let n = s.read(&mut buf).unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..n]).lines().next().unwrap_or("").to_string();
                let body = if head.contains("/synthesis") {
                    wav(100)
                } else if head.contains("/audio_query") {
                    br#"{"accent_phrases":[]}"#.to_vec()
                } else {
                    b"[]".to_vec()
                };
                log2.lock().unwrap().push(head);
                let _ = write!(s, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = s.write_all(&body);
            }
        });
        (base, log)
    }

    #[test]
    fn replaces_broken_cache_and_reuses_good_one() {
        let dir = std::env::temp_dir().join(format!("zako-tts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = cache_path(&dir, 5, "コーヒー", Some(3));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        // 上次寫到一半的檔案
        std::fs::write(&path, &wav(100)[..60]).unwrap();
        let (base, log) = fake_engine();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            speak(&base, &dir, 5, "コーヒー", Some(3)).await.unwrap();
            assert_eq!(log.lock().unwrap().len(), 3);
            speak(&base, &dir, 5, "コーヒー", Some(3)).await.unwrap();
        });
        assert_eq!(log.lock().unwrap().len(), 3, "第二次用快取，不再呼叫引擎");
        assert!(is_wav(&std::fs::read(&path).unwrap()));
        assert_eq!(std::fs::read_dir(path.parent().unwrap()).unwrap().count(), 1, "不留暫存檔");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
