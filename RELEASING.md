# 版本控制與發佈流程

ZAKO辞典 在私人 repo 開發，正式版從公開 repo `Chien-JungSu/zako-jiten` 發佈。

## 1. 版本號：語意化版本（SemVer）

格式 `主版號.次版號.修訂號`，例如 `0.3.1`。

| 改了什麼 | 加哪一碼 | 例子 |
|---|---|---|
| 修正錯誤、調整文字或樣式，使用方式不變 | 修訂號 | 0.3.0 → 0.3.1 |
| 新增功能，舊資料與設定照常可用 | 次版號 | 0.3.1 → 0.4.0 |
| 不相容的改變（資料庫要重建、設定要重設、拿掉功能） | 主版號 | 1.4.2 → 2.0.0 |

- 1.0.0 以前（0.x）表示還在快速調整，次版號也可能有不相容的改變，要在 CHANGELOG 寫清楚。
- 預先發行版加連字號：`0.4.0-beta.1`、`0.4.0-rc.1`。這類版本在 GitHub 上自動標成「預先發行版」。
- 版本號存在 `package.json`、`src-tauri/tauri.conf.json`（App 內顯示的版本）與 `src-tauri/Cargo.toml`，一律用指令一起改，不要手改：

  ```
  npm run version:bump 0.4.0
  npm run version:check
  ```

## 2. 分支

- `main`：隨時可以發佈的版本。公開 repo 只推 `main` 和版本 tag。
- 功能或修正開分支：`feat/<主題>`、`fix/<主題>`，完成後用 Pull Request 合進 `main`。CI（型別檢查、振假名回歸、Rust 測試、兩個架構的建置）要全部通過才合併。
- 不在 `main` 上改寫歷史（不 force push）。

## 3. 更新紀錄（CHANGELOG.md）

- 格式參考 [Keep a Changelog](https://keepachangelog.com/zh-TW/1.1.0/)：最上面是「未發布」，下面依版本由新到舊。
- 每個合進 `main` 的 PR，在「未發布」底下的「新增／變更／修正／移除」補一行，用使用者看得懂的話寫。
- 發佈時把「未發布」改成 `## [0.4.0] - 2027-01-15` 這種標題，再開一個空的「未發布」。

## 3.1 私人 repo 的 CI 分鐘數

私人 repo 的 GitHub Actions 每月有免費分鐘上限（Windows 機器以 2 倍計），用完後所有 job 都不會啟動（訊息是 “recent account payments have failed or your spending limit needs to be increased”），要等下個月重置或調整付費上限。公開 repo 不計分鐘。

所以私人 repo 一般 push 只跑「檢查」（型別、單元測試，Linux），不建 Windows 安裝檔；只改 `*.md`、`docs/` 的 push 完全不跑。要開發版安裝檔時：
- Actions › Build › Run workflow（選分支），或
- commit 訊息加上 `[build]`。

## 4. 發佈步驟

1. 確認 `main` 的 CI 全綠。
2. 開一個 `release/v0.4.0` 分支：`npm run version:bump 0.4.0`，整理 CHANGELOG，開 PR 合進 `main`。
3. 在 `main` 的那個 commit 打 tag 並推上去：

   ```
   git tag -a v0.4.0 -m "ZAKO辞典 0.4.0"
   git push origin v0.4.0
   ```

4. CI 會：
   - 檢查 tag 和三個檔案的版本號一致（`scripts/check-version.mjs`），不一致就失敗。
   - 在 x64 與 ARM64 機器上原生建置，確認執行檔架構。
   - 建立 **草稿** Release，附上 `zako-jiten-0.4.0-x64.zip`、`zako-jiten-0.4.0-arm64.zip`、App 內更新用的 `zako-jiten-0.4.0-<架構>-setup.exe`（已簽章）與 `latest.json`，以及 `SHA256SUMS.txt`；草稿的說明自動帶入 CHANGELOG 該版段落與下載說明（`release-notes.md`）。
5. 下載兩個 zip，各在對應的電腦上安裝、開啟、查一個詞、朗讀一次。
6. 確認 Release 說明（已自動帶入 CHANGELOG），按「發佈」。發佈後已安裝的正式版會在下次開啟（或設定 › 更新 › 檢查更新）時看到新版本；草稿與預先發行版不會被 App 當成更新。

tag 一旦公開就不刪、不移動。發現問題就發下一個修訂版（0.4.1）。

## 5. 檔名規則

| 來源 | CI 下載的檔名（Actions artifact） | Release 附件 |
|---|---|---|
| 私人 repo（開發版） | `zako-jiten (dev)-arm64.zip`，內含 `zako-jiten (dev)-<版本>-<commit>-arm64-setup.exe` | 私人 repo 打 tag 時的草稿也加 `(dev)` |
| 公開 repo 的版本 tag | `zako-jiten-<版本>-arm64.zip` | `zako-jiten-<版本>-arm64.zip`，內含 `zako-jiten-<版本>-arm64-setup.exe` 與 `SHA256SUMS.txt` |
| 公開 repo 的一般 commit | `zako-jiten-snapshot-arm64.zip`，內含 `zako-jiten-<版本>-<commit>-arm64-setup.exe` | 不發佈 |

x64 相同，把 `arm64` 換成 `x64`。CI 依 repo 是否為私人（`github.event.repository.private`）自動選擇，不需要另外設定。

### 開發版與正式版可以同時安裝

私人 repo 建置時加上 `--config src-tauri/tauri.dev.conf.json`，安裝後的 App 和正式版完全分開，方便兩版同時開著比對：

| | 正式版 | 開發版 |
|---|---|---|
| App 名稱（開始功能表、視窗標題、安裝資料夾） | ZAKO辞典 | ZAKO辞典 (dev)，側欄有橘色 DEV 標示 |
| 執行檔 | `zako-jiten.exe` | `zako-jiten-dev.exe` |
| identifier（設定、資料庫、WebView2 資料、debug.log 的資料夾） | `tw.su.zakojiten` | `tw.su.jpsmartdict`（沿用舊的，開發中的資料不用搬） |
| 認證管理員的 API key | `zako-jiten` | `jp-smart-dictionary`（沿用，之前填的 key 還在） |
| 回報問題 | 公開 repo 的 Issues | 私人 repo 的 Issues |

兩版各自的設定、紀錄與 key 互不影響（解除安裝時也只刪自己的）；只有 VOICEVOX 引擎（約 2 GB）共用：其中一版下載過，另一版就直接用，不重複下載（解除安裝只會刪自己下載的那份）。兩版同時開著時共用同一個 50021 埠上的引擎。本機用開發版設定執行：`npm run tauri dev -- --config src-tauri/tauri.dev.conf.json`。

## 6. 私人 repo 與公開 repo

- 私人 repo 繼續當開發場地；它建置出來的一律是 `(dev)` 版，不拿去公開發佈。
- 公開 repo 是正式版的唯一來源：使用者只從公開 repo 的 Releases 下載。
- 同步方式：在私人 repo 加一個 remote，發佈時把 `main` 和 tag 推過去。

  ```
  git remote add public https://github.com/Chien-JungSu/zako-jiten.git
  git push public main
  git push public v0.4.0
  ```

- 公開前的檢查清單：
  - README 的截圖與說明是最新的。
  - ~~決定程式碼的授權~~：已定為 MIT（`LICENSE`，2026-12-12），資料檔維持 CC BY-SA 4.0。
  - `src/lib/feedback.ts` 的 `FEEDBACK.repo` 改成公開 repo，讓「回報問題」開到公開 repo 的 Issues。
  - 第一個公開版本號：已定為 `v0.1.0`（2026-12-12）；1.0.0 留給功能穩定、有程式碼簽章之後。發佈時把 CHANGELOG 的「0.1.0 - 尚未發布」改成實際日期。
  - 確認 repo 裡沒有 API key、個人資料或不打算公開的檔案。

## 7. App 內更新（Tauri updater）

正式版開啟時（一天最多一次）與「設定 › 更新 › 檢查更新」會讀
`https://github.com/Chien-JungSu/zako-jiten/releases/latest/download/latest.json`，
有新版就能一鍵下載、驗證簽章、以安靜模式安裝並自動重開（資料保留）。開發版不檢查更新。

- 簽章用的是 Tauri 的 minisign 金鑰，只用來確認更新檔沒被竄改，**不是** Windows 程式碼簽章，不會消除 SmartScreen 警告。
- 公鑰放在 `src-tauri/updater.pub`（會進 repo、編進 App）；私鑰只放在公開 repo 的 Actions Secrets。
- 簽章綁定版本號（`--app-version`），App 設定 `requireSignedVersion`，避免被拿舊版安裝檔「降版」。

### 第一次設定金鑰（只做一次）

1. 在自己的電腦（裝了 Node.js 的資料夾，例如這個專案）執行：

   ```
   npx tauri signer generate -w "%USERPROFILE%\.tauri\zako-jiten.key"
   ```

   會問密碼（可以留空，但建議設一個）。產生 `zako-jiten.key`（私鑰）與 `zako-jiten.key.pub`（公鑰）。
2. 私鑰與密碼備份到安全的地方（例如密碼管理器）。**弄丟就無法再發佈更新**，已安裝的使用者只能手動下載新版。
3. 公開 repo › Settings › Secrets and variables › Actions › New repository secret：
   - `TAURI_SIGNING_PRIVATE_KEY`：`zako-jiten.key` 的完整內容。
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`：上面設的密碼（沒設就不用加）。
4. 把 `zako-jiten.key.pub` 的內容放進 `src-tauri/updater.pub` 並提交（公鑰可以公開）。

沒有 Secret 或 `updater.pub` 是空的時，公開 repo 的版本 tag 建置會直接失敗並提示這一節。

### 舊版能不能收到更新

App 內更新從加入這個功能的版本開始才有；在那之前的版本（v0.1.0）沒有檢查更新的程式，要手動下載安裝一次新版，之後就能在 App 內更新。

## 8. 之後可以考慮

- 程式碼簽章（減少 SmartScreen 與瀏覽器警告）。

## 升級 Tauri CLI 時

安裝檔用自訂的 NSIS 範本 `src-tauri/nsis/installer.nsi`（解除安裝時預設刪資料、清掉 key）。它複製自 tauri-cli v2.13.0，改動處都標了「ZAKO辞典」。升級 `@tauri-apps/cli` 後，拿新版的 `crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi` 重新套用這兩處修改，並確認 CI 的「確認解除安裝會刪掉資料」步驟通過。
