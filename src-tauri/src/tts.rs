//! 朗讀：連到使用者電腦上執行的 VOICEVOX ENGINE（預設 http://127.0.0.1:50021）。
//! 規則：不把漢字丟給引擎猜讀音，一律用條目已知的平假名讀音合成，並帶入重音位置。
//! 音檔快取以「引擎+style」為命名空間，換 style 不會播到舊音檔。
//! 引擎沒開時由前端改用 Windows 內建日文語音。

use base64::Engine as _;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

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

/// 產生 VOICEVOX 的 AquesTalk 風格假名記法：在重音核所在的拍後面加 '。
/// 平板型（0）在單獨念時與尾高型聽起來相同，標在最後一拍。
pub fn kana_notation(kana: &str, accent: u32) -> String {
    let m = morae(kana);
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
    let name = hex::encode(&h.finalize()[..16]);
    cache_dir.join("tts").join(format!("voicevox-style{speaker}")).join(format!("{name}.wav"))
}

pub async fn version(base: &str) -> Option<String> {
    let resp = reqwest::Client::new()
        .get(format!("{base}/version"))
        .timeout(std::time::Duration::from_secs(2))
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
    let Ok(resp) = reqwest::Client::new()
        .get(format!("{base}/speakers"))
        .timeout(std::time::Duration::from_secs(2))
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
    let v: serde_json::Value = reqwest::Client::new()
        .post(format!("{base}/accent_phrases"))
        .query(&[("text", kata.as_str()), ("speaker", &speaker.to_string())])
        .timeout(std::time::Duration::from_secs(5))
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
    if let Ok(bytes) = std::fs::read(&path) {
        return Ok(base64::engine::general_purpose::STANDARD.encode(bytes));
    }
    let c = reqwest::Client::new();
    let kata = to_katakana(kana);
    let mut query: serde_json::Value = c
        .post(format!("{base}/audio_query"))
        .query(&[("text", kata.as_str()), ("speaker", &speaker.to_string())])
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
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .bytes()
        .await
        .map_err(|e| e.to_string())?;
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(&path, &wav);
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
    }
}
