//! 解除安裝時的清理（`zako-jiten.exe --uninstall-cleanup <identifier>`，由 NSIS 解除安裝程式在勾選「刪除應用程式資料」時呼叫）。
//! 資料夾本身由解除安裝程式刪除；這裡只做 NSIS 不方便做的事：
//! - 刪掉認證管理員裡這一版的 API key（正式版與開發版的服務名稱不同，不會刪到另一版的）。
//! - VOICEVOX 引擎兩版共用：另一版還在（有資料夾）而且自己沒有引擎時，把引擎搬過去，免得另一版要重新下載 2 GB。

use std::path::{Path, PathBuf};

use crate::secrets::{DEV_ID, RELEASE_ID};

/// 存在認證管理員的所有 key（`secrets::set` 用到的名稱）。
const KEY_NAMES: &[&str] = &["anthropic", "openai", "gemini", "deepseek", "tavily"];

pub fn run(identifier: &str) {
    if identifier != RELEASE_ID && identifier != DEV_ID {
        return;
    }
    crate::secrets::init(identifier);
    for k in KEY_NAMES {
        let _ = crate::secrets::delete(k);
    }
    if let Ok(roaming) = std::env::var("APPDATA") {
        let _ = hand_over_engine(Path::new(&roaming), identifier);
    }
}

/// 回傳引擎最後所在的位置（測試用）。
fn hand_over_engine(roaming: &Path, identifier: &str) -> Option<PathBuf> {
    let own = roaming.join(identifier).join("voicevox-engine");
    if !own.is_dir() {
        return None;
    }
    // 不管要搬走還是留給解除安裝程式刪，引擎還在跑的話執行檔被占用，資料夾都動不了
    stop_engine_in(&own);
    let other = if identifier == RELEASE_ID { DEV_ID } else { RELEASE_ID };
    let other_dir = roaming.join(other);
    let target = other_dir.join("voicevox-engine");
    if !other_dir.is_dir() || target.exists() {
        return None;
    }
    for _ in 0..10 {
        if std::fs::rename(&own, &target).is_ok() {
            return Some(target);
        }
        std::thread::sleep(std::time::Duration::from_millis(300));
    }
    None
}

/// App 被強制關掉時，它啟動的引擎可能還在跑，執行檔被占用就搬不動。只關掉從這個資料夾啟動的引擎。
#[cfg(windows)]
pub fn stop_engine_in(dir: &Path) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let prefix = dir.display().to_string().replace('\'', "''");
    let script = format!("Get-Process -ErrorAction SilentlyContinue | Where-Object {{ $_.Path -and $_.Path.StartsWith('{prefix}', 'OrdinalIgnoreCase') }} | Stop-Process -Force -PassThru | Wait-Process -Timeout 10 -ErrorAction SilentlyContinue");
    let _ = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .creation_flags(CREATE_NO_WINDOW)
        .status();
}

#[cfg(not(windows))]
pub fn stop_engine_in(_dir: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_engine_to_other_variant_only_when_it_has_none() {
        let root = std::env::temp_dir().join(format!("zako-cleanup-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let own = root.join(RELEASE_ID).join("voicevox-engine");
        std::fs::create_dir_all(&own).unwrap();
        std::fs::write(own.join("run.exe"), b"x").unwrap();
        // 另一版不存在：不搬（留給解除安裝程式刪）
        assert_eq!(hand_over_engine(&root, RELEASE_ID), None);
        // 另一版存在、沒有引擎：搬過去
        std::fs::create_dir_all(root.join(DEV_ID)).unwrap();
        let moved = hand_over_engine(&root, RELEASE_ID).unwrap();
        assert!(moved.join("run.exe").is_file());
        assert!(!own.exists());
        // 另一版已有引擎：不動自己的
        std::fs::create_dir_all(root.join(DEV_ID).join("voicevox-engine")).unwrap();
        std::fs::create_dir_all(root.join(RELEASE_ID).join("voicevox-engine")).unwrap();
        assert_eq!(hand_over_engine(&root, RELEASE_ID), None);
        let _ = std::fs::remove_dir_all(&root);
    }
}
