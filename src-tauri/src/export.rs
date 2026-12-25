//! 資料匯出寫檔：單一檔案直接存進「下載」，多檔自動打包成 `.zip`。
//! 檔名與 ZIP 內路徑會移除不合法字元、避免路徑穿越與 Windows 保留名稱，同名自動加 (2)、(3)…。

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

#[derive(Debug, Deserialize)]
pub struct ExportFile {
    pub path: String,
    pub content: String,
}

#[derive(Debug, Deserialize)]
pub struct ExportSaveRequest {
    pub files: Vec<ExportFile>,
    pub single_name: String,
    pub single_ext: String,
    pub zip_name: String,
}

#[derive(Debug, Serialize)]
pub struct ExportSaved {
    pub path: String,
    pub filename: String,
    pub bytes: u64,
    pub file_count: usize,
}

fn is_windows_reserved(s: &str) -> bool {
    let base = s.split('.').next().unwrap_or(s).to_ascii_uppercase();
    matches!(
        base.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

pub fn sanitize_segment(s: &str, fallback: &str, max_chars: usize) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| {
            if c.is_control() || "\\/:*?\"<>|".contains(c) {
                ' '
            } else {
                c
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed: String = cleaned
        .trim_matches(|c| c == '.' || c == ' ')
        .chars()
        .take(max_chars)
        .collect::<String>()
        .trim_matches(|c| c == '.' || c == ' ')
        .to_string();
    let out = if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed
    };
    if is_windows_reserved(&out) {
        format!("_{out}")
    } else {
        out
    }
}

fn validate_ext(ext: &str) -> Result<&'static str, String> {
    match ext.trim().trim_start_matches('.').to_ascii_lowercase().as_str() {
        "json" => Ok("json"),
        "csv" => Ok("csv"),
        "md" => Ok("md"),
        "txt" => Ok("txt"),
        other => Err(format!("不支援的副檔名：{other}")),
    }
}

fn sanitize_zip_path(raw: &str) -> String {
    let parts: Vec<&str> = raw
        .split(['/', '\\'])
        .filter(|seg| !seg.is_empty() && *seg != "." && *seg != "..")
        .collect();
    if parts.is_empty() {
        return "export.txt".into();
    }
    let last_idx = parts.len() - 1;
    let mut out_parts = Vec::with_capacity(parts.len());
    for (i, seg) in parts.iter().enumerate() {
        if i < last_idx {
            let dir = sanitize_segment(seg, "item", 40);
            out_parts.push(dir);
        } else {
            let (stem_raw, ext) = match seg.rsplit_once('.') {
                Some((st, ex)) if !st.trim_matches(|c| c == '.' || c == ' ').is_empty() => {
                    let safe_ext = validate_ext(ex).unwrap_or("txt");
                    (st, safe_ext)
                }
                _ => (*seg, "txt"),
            };
            let stem = sanitize_segment(stem_raw, "export", 60);
            out_parts.push(format!("{stem}.{ext}"));
        }
    }
    out_parts.join("/")
}

fn dedupe_zip_path(path: &str, used: &mut HashSet<String>) -> String {
    let key = path.to_lowercase();
    if used.insert(key) {
        return path.to_string();
    }
    let (dir, filename) = match path.rsplit_once('/') {
        Some((d, f)) => (Some(d), f),
        None => (None, path),
    };
    let (stem, ext) = match filename.rsplit_once('.') {
        Some((s, e)) => (s, Some(e)),
        None => (filename, None),
    };
    let mut n = 2usize;
    loop {
        let name = match ext {
            Some(e) => format!("{stem} ({n}).{e}"),
            None => format!("{stem} ({n})"),
        };
        let candidate = match dir {
            Some(d) => format!("{d}/{name}"),
            None => name,
        };
        if used.insert(candidate.to_lowercase()) {
            return candidate;
        }
        n += 1;
    }
}

pub fn unique_path_in_dir(dir: &Path, stem: &str, ext: &str) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|x| format!("無法建立資料夾：{x}"))?;
    let mut path = dir.join(format!("{stem}.{ext}"));
    let mut n = 2usize;
    while path.exists() {
        path = dir.join(format!("{stem} ({n}).{ext}"));
        n += 1;
    }
    Ok(path)
}

pub fn save_to_dir(dir: &Path, req: ExportSaveRequest) -> Result<ExportSaved, String> {
    if req.files.is_empty() {
        return Err("沒有可匯出的資料".into());
    }
    if req.files.len() == 1 {
        let ext = validate_ext(&req.single_ext)?;
        let stem = sanitize_segment(&req.single_name, "ZAKO辞典-匯出", 60);
        let path = unique_path_in_dir(dir, &stem, ext)?;
        let bytes = req.files[0].content.as_bytes();
        if let Err(x) = std::fs::write(&path, bytes) {
            // 磁碟滿了之類寫到一半：不留下看起來正常、其實不完整的備份檔
            let _ = std::fs::remove_file(&path);
            return Err(format!("存檔失敗：{x}"));
        }
        let filename = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        return Ok(ExportSaved {
            path: path.to_string_lossy().into_owned(),
            filename,
            bytes: bytes.len() as u64,
            file_count: 1,
        });
    }

    let zip_stem = sanitize_segment(&req.zip_name, "ZAKO辞典-匯出", 60);
    let path = unique_path_in_dir(dir, &zip_stem, "zip")?;
    let file_count = req.files.len();
    let write_res = (|| -> Result<(), String> {
        let file = File::create(&path).map_err(|x| format!("建立壓縮檔失敗：{x}"))?;
        let mut zip = ZipWriter::new(file);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let mut used = HashSet::new();
        for f in &req.files {
            let clean_path = dedupe_zip_path(&sanitize_zip_path(&f.path), &mut used);
            zip.start_file(&clean_path, opts)
                .map_err(|x| format!("寫入壓縮檔項目失敗：{x}"))?;
            zip.write_all(f.content.as_bytes())
                .map_err(|x| format!("寫入壓縮檔內容失敗：{x}"))?;
        }
        zip.finish().map_err(|x| format!("完成壓縮檔失敗：{x}"))?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = std::fs::remove_file(&path);
        return Err(err);
    }
    let bytes = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let filename = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    Ok(ExportSaved {
        path: path.to_string_lossy().into_owned(),
        filename,
        bytes,
        file_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::time::{SystemTime, UNIX_EPOCH};
    use zip::ZipArchive;

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("zako-export-{tag}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn single_file_bom_and_dedupe() {
        let dir = temp_dir("single");
        let req = || ExportSaveRequest {
            files: vec![ExportFile {
                path: "生字本.csv".into(),
                content: "\u{FEFF}類型,詞條\r\n單字,猫\r\n".into(),
            }],
            single_name: "ZAKO辞典-生字本-2026-12-22".into(),
            single_ext: "csv".into(),
            zip_name: "unused".into(),
        };
        let first = save_to_dir(&dir, req()).unwrap();
        assert_eq!(first.filename, "ZAKO辞典-生字本-2026-12-22.csv");
        assert_eq!(first.file_count, 1);
        let raw = std::fs::read(&first.path).unwrap();
        assert!(raw.starts_with(&[0xEF, 0xBB, 0xBF]));
        assert_eq!(first.bytes, raw.len() as u64);

        let second = save_to_dir(&dir, req()).unwrap();
        assert_eq!(second.filename, "ZAKO辞典-生字本-2026-12-22 (2).csv");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn multi_file_zip_utf8_and_case_insensitive_dedupe() {
        let dir = temp_dir("zip");
        let saved = save_to_dir(
            &dir,
            ExportSaveRequest {
                files: vec![
                    ExportFile {
                        path: "歌詞/星之歌 - supercell.md".into(),
                        content: "# 星之歌\n".into(),
                    },
                    ExportFile {
                        path: "對話/Test.md".into(),
                        content: "first".into(),
                    },
                    ExportFile {
                        path: "對話/test.md".into(),
                        content: "second".into(),
                    },
                    ExportFile {
                        path: "../../evil/a:b*c?.md".into(),
                        content: "clean".into(),
                    },
                    ExportFile {
                        path: "CON.md".into(),
                        content: "reserved".into(),
                    },
                ],
                single_name: "unused".into(),
                single_ext: "md".into(),
                zip_name: "ZAKO辞典-匯出-Markdown-2026-12-22".into(),
            },
        )
        .unwrap();
        assert_eq!(saved.filename, "ZAKO辞典-匯出-Markdown-2026-12-22.zip");
        assert_eq!(saved.file_count, 5);
        assert!(saved.bytes > 0);

        let f = File::open(&saved.path).unwrap();
        let mut archive = ZipArchive::new(f).unwrap();
        assert_eq!(archive.len(), 5);
        let mut map = std::collections::HashMap::new();
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).unwrap();
            let mut buf = String::new();
            entry.read_to_string(&mut buf).unwrap();
            map.insert(entry.name().to_string(), buf);
        }
        assert_eq!(map.get("歌詞/星之歌 - supercell.md").map(String::as_str), Some("# 星之歌\n"));
        assert_eq!(map.get("對話/Test.md").map(String::as_str), Some("first"));
        assert_eq!(map.get("對話/test (2).md").map(String::as_str), Some("second"));
        assert_eq!(map.get("evil/a b c.md").map(String::as_str), Some("clean"));
        assert_eq!(map.get("_CON.md").map(String::as_str), Some("reserved"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_empty_and_disallowed_ext() {
        let dir = temp_dir("err");
        assert!(save_to_dir(
            &dir,
            ExportSaveRequest {
                files: vec![],
                single_name: "x".into(),
                single_ext: "json".into(),
                zip_name: "x".into(),
            }
        )
        .is_err());
        assert!(save_to_dir(
            &dir,
            ExportSaveRequest {
                files: vec![ExportFile {
                    path: "x.exe".into(),
                    content: "no".into(),
                }],
                single_name: "x".into(),
                single_ext: "exe".into(),
                zip_name: "x".into(),
            }
        )
        .is_err());
        assert_eq!(sanitize_segment("CON", "fallback", 60), "_CON");
        assert_eq!(sanitize_segment("...", "fallback", 60), "fallback");
        assert_eq!(sanitize_zip_path("../../.."), "export.txt");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
