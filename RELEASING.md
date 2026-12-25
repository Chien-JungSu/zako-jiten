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

   被打 tag 的 commit 訊息不能有 `[skip ci]`：GitHub 連 tag 的 push 也會略過，不會建置（合併進來的舊 commit 有這個標記沒關係，只看打 tag 的那一個）。
4. CI 會：
   - 檢查 tag 和三個檔案的版本號一致（`scripts/check-version.mjs`），不一致就失敗。
   - Windows：在 x64（`windows-latest`）與 ARM64（`windows-11-arm`）原生建置，確認執行檔 PE 架構。
   - Linux：在 `ubuntu-22.04`（x64）與 `ubuntu-22.04-arm`（ARM64）原生建置（釘住 Ubuntu 22.04 以鎖定 glibc 2.35 基準，不可改用 `ubuntu-latest`／`24.04`），用 `readelf -h` 確認 ELF 架構，並以 `dpkg-deb -I`／`rpm -qip` 印出套件中繼資料。
   - 建立 **草稿** Release，附上：
     - Windows：`zako-jiten-0.4.0-x64.zip`、`zako-jiten-0.4.0-arm64.zip`、App 內更新用的 `zako-jiten-0.4.0-<架構>-setup.exe`（已簽章）。
     - Linux：`zako-jiten-0.4.0-linux-<架構>.deb`、`.rpm`、`.AppImage`（`.AppImage` 另以 `tauri signer sign` 簽章供 App 內更新使用，`.sig` 內容寫入 `latest.json`）。
     - 共用：`latest.json`（由 `scripts/make-latest-json.mjs` 產生，CI 設 `REQUIRE_LINUX=1`）與 `SHA256SUMS.txt`；草稿說明自動帶入 CHANGELOG 該版段落與下載說明（`release-notes.md`）。
5. 下載各平台產物（Windows zip、Linux `.deb`／`.rpm`／`.AppImage`），在對應電腦上安裝、開啟、查一個詞、朗讀一次（Linux AppImage 若在 Ubuntu 24.04+ 請確認 `libfuse2t64` 或 `APPIMAGE_EXTRACT_AND_RUN=1` 提示）。
6. 確認 Release 說明（已自動帶入 CHANGELOG），按「發佈」。發佈後已安裝的正式版（Windows 與 Linux AppImage）會在下次開啟（或設定 › 更新 › 檢查更新）時看到新版本；草稿與預先發行版不會被 App 當成更新。

tag 一旦公開就不刪、不移動。發現問題就發下一個修訂版（0.4.1）。

## 5. 檔名規則

| 來源 | CI 下載的檔名（Actions artifact） | Release 附件 |
|---|---|---|
| 私人 repo（Windows 開發版） | `zako-jiten (dev)-arm64.zip`，內含 `zako-jiten (dev)-<版本>-<commit>-arm64-setup.exe` | 私人 repo 打 tag 時的草稿也加 `(dev)` |
| 公開 repo 的版本 tag（Windows） | `zako-jiten-<版本>-arm64.zip` | `zako-jiten-<版本>-arm64.zip`（內含 setup.exe 與 `SHA256SUMS.txt`）＋未壓縮 `zako-jiten-<版本>-arm64-setup.exe` |
| 公開 repo 的一般 commit（Windows） | `zako-jiten-snapshot-arm64.zip`，內含 `zako-jiten-<版本>-<commit>-arm64-setup.exe` | 不發佈 |
| 私人 repo（Linux 開發版） | `zako-jiten (dev)-linux-arm64.zip`，內含 `zako-jiten (dev)-<版本>-<commit>-linux-arm64.{deb,rpm,AppImage}` 與 `SHA256SUMS.txt` | 私人 repo 打 tag 時的草稿也加 `(dev)` |
| 公開 repo 的版本 tag（Linux） | `zako-jiten-<版本>-linux-arm64.zip` | `zako-jiten-<版本>-linux-arm64.{deb,rpm,AppImage}` |
| 公開 repo 的一般 commit（Linux） | `zako-jiten-snapshot-linux-arm64.zip` | 不發佈 |

測試版要給人下載時，跑完整的一次建置，不要用「Re-run failed jobs」只重跑其中一個平台：重跑後的執行頁只看得到重跑那個平台的檔案，其他平台的安裝檔看起來像不見了（2026-12-22 發生過）。

x64 相同，把 `arm64` 換成 `x64`。CI 依 repo 是否為私人（`github.event.repository.private`）自動選擇，不需要另外設定。

### 開發版與正式版可以同時安裝

私人 repo 建置時：
- Windows 加上 `--config src-tauri/tauri.dev.conf.json`。
- Linux 會自動合併 `src-tauri/tauri.linux.conf.json`；正式版 `productName` 設為 ASCII `zako-jiten`（避免 `dpkg-deb` 拒絕非 ASCII 套件名，並讓 `.desktop` 檔名為 `zako-jiten.desktop` 對齊 Wayland `app_id`，顯示名稱則由 `src-tauri/linux/zako-jiten.desktop.hbs` 維持 `Name=ZAKO辞典`，視窗標題由 `tauri.conf.json` 維持 `ZAKO辞典`）。私人 repo 的 Linux 開發版須同時傳入兩個設定：`--config src-tauri/tauri.dev.conf.json --config src-tauri/tauri.dev.linux.conf.json`（保留 `tauri.dev.conf.json` 的 Windows 設定不動，再由 `tauri.dev.linux.conf.json` 設 `productName: "zako-jiten-dev"` 與 `Name=ZAKO辞典 (dev)` 樣板）。

安裝後的 App 和正式版完全分開，方便兩版同時開著比對：

| | 正式版 | 開發版 |
|---|---|---|
| App 名稱（視窗標題、選單顯示名稱） | ZAKO辞典 | ZAKO辞典 (dev)，側欄有橘色 DEV 標示 |
| 套件名（Linux `.deb`／`.rpm`）與 `.desktop` 檔名 | `zako-jiten`／`zako-jiten.desktop` | `zako-jiten-dev`／`zako-jiten-dev.desktop` |
| 執行檔 | Windows `zako-jiten.exe`／Linux `zako-jiten` | Windows `zako-jiten-dev.exe`／Linux `zako-jiten-dev` |
| identifier（設定、資料庫、快取、debug.log 的資料夾） | `tw.su.zakojiten` | `tw.su.jpsmartdict`（沿用舊的，開發中的資料不用搬） |
| 認證管理員／系統鑰匙圈服務名 | `zako-jiten` | `jp-smart-dictionary`（沿用，之前填的 key 還在） |
| 回報問題 | 公開 repo 的 Issues | 私人 repo 的 Issues |

兩版各自的設定、紀錄與 key 互不影響（Windows 解除安裝時也只刪自己的）；只有 VOICEVOX 引擎（約 2 GB）共用：其中一版下載過，另一版就直接用，不重複下載（解除安裝只會刪自己下載的那份）。兩版同時開著時共用同一個 50021 埠上的引擎。本機用開發版設定執行：
- Windows：`npm run tauri dev -- --config src-tauri/tauri.dev.conf.json`
- Linux：`npm run tauri dev -- --config src-tauri/tauri.dev.conf.json --config src-tauri/tauri.dev.linux.conf.json`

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

正式版（Windows 安裝版與 Linux AppImage）開啟時（一天最多一次）與「設定 › 更新 › 檢查更新」會讀
`https://github.com/Chien-JungSu/zako-jiten/releases/latest/download/latest.json`，
有新版就能一鍵下載、驗證簽章、以安靜模式安裝並自動重開（資料保留）。開發版與 Linux `.deb`／`.rpm` 不執行 App 內自動更新（`.deb`／`.rpm` 請下載新版套件覆蓋安裝）。

- `latest.json` 會寫入 `windows-x86_64`、`windows-aarch64`，以及 Linux AppImage 的 `linux-x86_64`、`linux-x86_64-appimage`、`linux-aarch64`、`linux-aarch64-appimage`；CI 的 `release` job 會設 `REQUIRE_LINUX=1`，缺少任一架構的 AppImage 或 `.sig` 就會直接失敗。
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

安裝檔用自訂的 NSIS 範本 `src-tauri/nsis/installer.nsi`（解除安裝時預設刪資料、清掉 key）。它複製自 tauri-cli v2.13.0（tauri-bundler 2.11.0），改動處都標了「ZAKO辞典（N/4）」。升級 `@tauri-apps/cli` 後，拿新版的 `crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi` 重新套用下面四處修改，並確認 CI 的「確認解除安裝會刪掉資料」與「安裝與解除安裝視窗截圖（保留資料）」步驟通過。

| 標記 | 位置 | 改了什麼 |
|---|---|---|
| （1/4） | `un.onInit` 最後 | 使用者自己解除安裝（`$EXEDIR != $INSTDIR`、不是 `/UPDATE`）時預設勾選「刪除資料」 |
| （2/4） | `Section Uninstall` 的 `CheckIfAppIsRunning` 之後 | 要刪資料時先執行 `zako-jiten.exe --uninstall-cleanup <identifier>`（刪 key、移交 VOICEVOX 引擎） |
| （3/4） | 解除安裝頁面清單的 `MUI_UNPAGE_INSTFILES` | 改成 `!ifmacrodef ZAKO_UNINSTALL_PAGES` 就插入 hooks 的巨集（進度頁文案＋解除安裝完成頁），否則照舊 |
| （4/4） | 確認頁的 `MUI_PAGE_CUSTOMFUNCTION_SHOW un.ConfirmShow` | 改成 `!ifdef ZAKO_UNCONFIRM_SHOW` 就用 hooks 的 `un.ZakoConfirmShow`（呼叫原本的 `un.ConfirmShow` 後把勾選框移到目錄欄下方） |

另外比對兩個語言檔：`src-tauri/nsis/lang/TradChinese.nsh`、`English.nsh` 的前半是內建 `languages/TradChinese.nsh`、`English.nsh` 的全部字串（改了用語），新版內建檔若新增字串要一起補上，否則那段文字會是空的。

## 安裝程式外觀

安裝與解除安裝視窗照 App 的亮色主題訂製，引擎仍是 Tauri 的 NSIS（MUI2），盡量用官方設定與 hooks，不改範本本體：

- `tauri.conf.json` 的 `bundle.windows.nsis`：`installerIcon`／`uninstallerIcon`（App 圖示）、`headerImage`／`uninstallerHeaderImage`／`sidebarImage`（100% 版圖片）、`installerHooks`（`nsis/hooks.nsh`）、`customLanguageFiles`（`nsis/lang/*.nsh`）；`bundle.copyright` 會顯示在視窗左下角（沒設時 NSIS 顯示「Nullsoft Install System」）。
- `src-tauri/nsis/hooks.nsh`：配色（底色 #FFFFFF、文字 #1E1F2B）、頁首圖靠右、各頁文案、高 DPI 換圖、解除安裝確認頁勾選框位置、解除安裝完成頁（只在使用者自己解除安裝時出現；App 內更新、安裝新版時就地執行的解除安裝、`/P`、`/S` 都不出現）。
- `src-tauri/nsis/lang/*.nsh`：所有文字與字型（繁中微軟正黑體 UI 9、英文 Segoe UI 9）。繁中裡「ZAKO辞典」前後不加空格，跟 App 一致。
- 圖片：`python3 scripts/gen-installer-images.py` 從 `src-tauri/icons/icon.png` 產生 `src-tauri/nsis/images/sidebar-*.bmp`（100% 是 164×314）與 `header-*.bmp`（150×57），各有 100／125／150／175／200% 五種。MUI 會把圖拉伸到圖片框，所以 hooks 在顯示時量圖片框高度、改用最接近的倍率（換字型後圖片框也會變大，100% 縮放實際用的是 150% 版）。改圖或換 LOGO 後重跑腳本並提交 BMP。
- 驗證：CI 的「安裝與解除安裝視窗截圖」用 `scripts/installer-screens.ps1` 實機截圖（英文介面、100%），結果在 artifact `installer-screens-<架構>`；繁中與 150% DPI 可以在 Linux 用 Wine 看（`npx tauri bundle --bundles nsis --target x86_64-pc-windows-msvc` 搭配假的 `zako-jiten.exe`，Wine 不要用 root 執行），但 Wine 的中文斷行和 Windows 不同，最終以 Windows 為準。
