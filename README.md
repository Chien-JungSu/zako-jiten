<div align="center">

<img src="public/zako/logo.png" width="120" alt="ZAKO辞典 標誌">

# ZAKO辞典

**給繁體中文使用者的 Windows／Linux 日文 AI 詞典**

單字、句型、整句、作品名稱都丟進同一個輸入框，<br>
AI 會自己判斷要給你單字卡、句型卡還是句子卡。看不懂的地方，直接問 ZAKO先生。

Windows 10／11 與 Linux · x64 與 ARM64 原生版 · 自備 AI key 或使用電腦上已登入的 AI CLI

</div>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/word-light.png">
  <img src="docs/images/word.png" alt="查單字：振假名、重音線、JLPT 等級與逐段串流的詳細內容">
</picture>

## 目錄

- [特色](#特色)
- [安裝](#安裝)
- [系統需求與資源用量](#系統需求與資源用量)
- [第一次使用](#第一次使用)
- [功能導覽](#功能導覽)
- [資料與隱私](#資料與隱私)
- [AI 呼叫次數與 token 用量](#ai-呼叫次數與-token-用量)
- [常見問題](#常見問題)
- [授權與資料來源](#授權與資料來源)
- [開發](#開發)

## 特色

| | |
|---|---|
| 🔎 **一個輸入框查到底** | 中文或日文、單字或整句、文法句型、歌名或遊戲名都可以，不必先切換模式。 |
| 🈁 **振假名與重音一眼看懂** | 漢字正上方標平假名，讀音下方畫高低重音線。重音以 Kanjium 重音辭典為準，AI 猜的會標「未經查證」。 |
| 🗣️ **真人感朗讀** | 用 VOICEVOX（預設ずんだもん）朗讀，助詞は／へ念成わ／え。Windows 沒裝引擎時改用內建日文語音；多數 Linux 環境無內建日文語音，建議安裝 VOICEVOX。 |
| 💬 **問ZAKO先生** | 有個性的銀髮小老師，會用初學者聽得懂的白話講解。回覆裡的日文標振假名，也能切換成日文版並朗讀。 |
| 🌐 **查證後再回答** | 作品名、流行用法這類容易過時的內容，AI 會先上網搜尋，並標示是官方譯名、中文圈通稱還是直譯。 |
| 🎵 **看懂日文歌（Beta）** | 輸入歌名就有整首歌詞的振假名與逐句中文翻譯，還會整理寓意、單字和文法，可以匯出 PDF。 |
| 📒 **生字本、文法、歌詞、紀錄** | 收藏單字、句型與歌詞翻譯，依查詢紀錄推薦新單字，所有清單都能邊打邊篩選。 |
| 🔐 **資料留在你的電腦** | API key 存在 Windows 認證管理員或 Linux 系統鑰匙圈（Secret Service），詞條與對話存在本機，App 不會自動上傳任何東西。 |

## 安裝

到 [Releases](https://github.com/Chien-JungSu/zako-jiten/releases) 下載符合作業系統與架構的版本。若想確認檔案沒被換過，可以拿 Release 頁面的 `SHA256SUMS.txt` 比對。

### Windows

1. 下載符合電腦的版本：

   | 你的電腦 | 下載 |
   |---|---|
   | 一般 Intel／AMD 電腦 | `zako-jiten-<版本>-x64.zip` |
   | ARM 電腦（Snapdragon 等，例如 Surface Pro X、Copilot+ PC） | `zako-jiten-<版本>-arm64.zip` |

   不確定是哪一種：打開「設定 › 系統 › 系統資訊」，看「系統類型」寫的是 x64 還是 ARM。

2. 解壓縮，執行裡面的 `zako-jiten-<版本>-<架構>-setup.exe`。
3. 安裝檔目前沒有程式碼簽章，Windows 可能跳出「Windows 已保護您的電腦」。按「其他資訊」再按「仍要執行」即可。
4. 之後有新版本時，App 會跳出提示，按「前往更新」就會自動下載、安裝並重新開啟，資料都會保留；也可以到「設定 › 更新」手動檢查。（v0.1.0 還沒有這個功能，要先手動裝一次新版。）

### Linux

支援 64 位元 `x64`（`x86_64`）與 `arm64`（`aarch64`）原生版，以 Ubuntu 22.04（glibc 2.35）為建置基準。

| 發行版／方式 | 下載檔名 | 安裝與執行 | App 內更新 |
|---|---|---|---|
| Ubuntu 22.04+／Debian 12+ | `zako-jiten-<版本>-linux-<架構>.deb` | `sudo apt install ./zako-jiten-<版本>-linux-<架構>.deb` | 不支援（下載新版覆蓋安裝） |
| Fedora 39+／RHEL 相容 | `zako-jiten-<版本>-linux-<架構>.rpm` | `sudo dnf install ./zako-jiten-<版本>-linux-<架構>.rpm` | 不支援（下載新版覆蓋安裝） |
| 通用免安裝 | `zako-jiten-<版本>-linux-<架構>.AppImage` | `chmod +x zako-jiten-<版本>-linux-<架構>.AppImage` 後執行 `./zako-jiten-<版本>-linux-<架構>.AppImage` | 支援 |

- **AppImage 需要 FUSE 2**：Ubuntu 24.04+ 請先 `sudo apt install libfuse2t64`（Ubuntu 22.04 為 `libfuse2`）；不想安裝 FUSE 2 時，可改用 `APPIMAGE_EXTRACT_AND_RUN=1 ./zako-jiten-<版本>-linux-<架構>.AppImage`。
- **CJK 字型**：`.deb` 會自動建議安裝 `fonts-noto-cjk`；Fedora／RPM 或 AppImage 若中日文顯示方框，請手動安裝 `google-noto-sans-cjk-fonts`（Fedora）或 `fonts-noto-cjk`（Debian／Ubuntu）。

## 系統需求與資源用量

| 項目 | Windows | Linux |
|---|---|---|
| 作業系統 | Windows 10 或 Windows 11，64 位元（x64 或 ARM64 各有原生版本） | Ubuntu 22.04+／Debian 12+／Fedora 39+ 等（需 glibc 2.35+，x64 或 ARM64 原生版） |
| 畫面元件 | Microsoft Edge WebView2。Windows 11 已內建；Windows 10 沒有的話，安裝程式會自動下載 | WebKitGTK 4.1（`libwebkit2gtk-4.1-0`；`.deb`／`.rpm` 會自動安裝，AppImage 內附） |
| 字型 | 系統內建繁中／日文字型 | 建議安裝 CJK 字型（`fonts-noto-cjk` 或 `google-noto-sans-cjk-fonts`） |
| API key 儲存 | Windows 認證管理員 | Secret Service 鑰匙圈（如 GNOME Keyring 或 KWallet；無鑰匙圈可改用本機 AI CLI） |
| 安裝權限 | 只裝在目前使用者，不需要系統管理員權限 | `.deb`／`.rpm` 需 `sudo`；AppImage 免安裝 |
| 網路 | 查詞與問ZAKO先生要連到 AI 供應商；已查過的詞條離線也能打開 | 同左 |
| 朗讀（選用） | VOICEVOX 引擎約需 4 GB 可用空間（見下表）。沒裝就用 Windows 內建日文語音 | 官方提供 Linux x64 與 ARM64 原生 VOICEVOX 引擎；多數發行版無內建日文語音，建議安裝 VOICEVOX |

Linux 的安裝大小、下載大小與閒置時記憶體／CPU **尚未在 CI 實測**，待 CI 建置量測後補上。

下面的數字是 2026-12-15 的建置（v0.1.3，加入本機形態素解析辭典）在 GitHub Actions 的 Windows 虛擬機上實測的（4 核心、x64 用 `windows-latest`、ARM64 用 `windows-11-arm`）：靜默安裝後啟動，閒置 20 秒，再量 10 秒。實際數字會因電腦與 Windows 版本不同。

| 量測項目 | x64 | ARM64 |
|---|---|---|
| 安裝檔大小 | 6.9 MB | 6.5 MB |
| 安裝後大小 | 16.0 MB | 15.1 MB |
| 第一次啟動後的資料夾（設定、資料庫、WebView2 快取、展開後的形態素解析辭典約 15 MB） | 18.9 MB | 18.9 MB |
| 閒置時記憶體：App 私有記憶體（含 WebView2，共 8 個程序） | 約 203 MB | 約 215 MB |
| 閒置時記憶體：工作集合計（含與系統共用的部分，會重複計算） | 約 462 MB | 約 489 MB |
| 閒置時 CPU（佔全部核心） | 0.3% | 0.2% |

加入形態素解析辭典前（v0.1.2，同樣的量測）：安裝檔 x64 4.6 MB、ARM64 4.2 MB，第一次啟動後的資料夾 3.7 MB。

VOICEVOX 引擎（選用，從官方 GitHub 下載；量測時的最新版是 0.26.2）：

| 項目 | 大小 |
|---|---|
| 下載檔（`.vvpp`，實測） | 1.85 GB |
| 安裝後（估計：下載檔的 1.1 倍） | 約 2.0 GB |
| 安裝過程最多需要（下載檔＋解壓，完成後刪掉下載檔） | 約 3.9 GB |

查詞、生成內容時，主要等待的是 AI 供應商的回應，App 本身佔用不多。引擎朗讀時的記憶體與 CPU 沒有量測。

## 第一次使用

打開 App 會先看到啟動畫面，ZAKO先生會跳出來念一聲「雑魚辞典」。這段語音是內建的音檔，沒裝 VOICEVOX 也會播。

第一次開啟還會跟著導覽走一遍設定，順序是：

**歡迎 → 朗讀 → 外觀 → AI 供應商 → 使用順序 → 網路搜尋 → 完成**

<img src="docs/images/onboard.png" alt="首次導覽的朗讀步驟：顯示 VOICEVOX 下載大小與需要的空間">

走到最後的完成頁會噴彩帶，ZAKO先生也會說一聲「準備しました、よろしくお願いします！」（同樣是內建音檔）。

每一步都可以略過。略過會讓某些功能不能用時（例如沒設定 AI），會先告訴你影響，再按一次「仍要略過」才會跳過。之後隨時能到「設定」修改，或按設定頁標題旁的「重新開啟導覽」再走一次。

### 朗讀

導覽會問你要不要裝 VOICEVOX，並列出下載大小、裝好後佔多少空間、還剩多少空間。按「安裝」後下載在背景進行，你可以直接做下一步；裝好時會通知你。之後開 App 它會自動啟動、關 App 一起關。

不想裝也沒關係：Windows 會改用內建的日文語音；多數 Linux 環境沒有內建日文語音，建議安裝 VOICEVOX。之後可以在「設定 › 朗讀」安裝或解除安裝。

### AI 供應商與使用順序

這是唯一一定要設定的項目，查詞和問ZAKO先生都靠它。兩種方式擇一，也可以混著用：

- **API key**：填 Claude（Anthropic）、OpenAI、Gemini（Google）或 DeepSeek 的 key，從清單挑模型，按「新增模型」。模型清單是即時向供應商查的。沒有付費 key 的話，Gemini 有免費額度。
- **本機 CLI（免 key）**：電腦上已經裝好並登入 Claude Code、Codex CLI、Gemini CLI 或 Antigravity，就能直接拿來用。找不到 CLI 時，Windows 可以按「快速安裝」確認後開 PowerShell 安裝；Linux 對 Codex／Gemini CLI 提供安裝指令複製。

加進來的模型會排在「使用順序」裡，第一個是主要模型。它在開始回答前就失敗（沒 key、額度用完、服務異常）時，會自動換下一個。

### 網路搜尋

預設開啟。查作品名稱、流行用法這類容易過時的內容時，AI 會先上網查證再回答。供應商沒有內建搜尋時（例如 Gemini 免費方案），會改用 DuckDuckGo、Tavily（要自己填免費 key）或維基百科。

## 功能導覽

### 查辭典

在輸入框打字，按右邊的放大鏡或 Enter。單字、句型、整句、作品名稱都可以直接丟進來，中文或日文都行。

<img src="docs/images/modes.png" alt="搜尋模式選單：自動、日→中、中→日、作品・流行語、歌詞（Beta）、外來語、人名・地名">

一般用「自動」就好。AI 判斷錯了，或你想指定查法時，點輸入框右邊的膠囊切換模式：

| 模式 | 什麼時候用 |
|---|---|
| 自動 | 平常用這個。AI 判斷是中文還是日文、單字還是句子 |
| 日→中 | 漢字詞被當成中文查了，例如想查日文的「大丈夫」 |
| 中→日 | 想用中文找日文說法 |
| 作品・流行語 | 動畫、歌曲、遊戲名稱或網路用語。不經判斷，直接上網查 |
| 歌詞（Beta） | 輸入歌名（可加演唱者），上網查出原曲後從 LRCLIB 取得完整歌詞，一句日文配一句中文翻譯，翻好就能看；寓意、學習重點、重點單字與文法在背景分段整理；附 30 秒試聽，可匯出 PDF（可選亮色／暗色、振假名、羅馬拼音） |
| 外來語 | 輸入英文單字，查對應的片假名外來語，例如 computer |
| 人名・地名 | 日本的姓名或地名，會列出其他讀法與由來 |

輸入框只收中文、日文、英文字母、數字和常用標點。打到表情符號或特殊符號時，App 會直接拿掉並告訴你是哪幾個字。

查到的結果會用三種卡片顯示：

- **單字卡**：振假名、重音線、詞性、JLPT 等級、核心意思先出現，接著逐段寫出說明、形態變化、漢字拆解、例句、近義詞與反義詞、延伸詞彙、常見搭配。
- **句型卡**：查「〜てもいい」這類文法句型時出現，有接續方式、例句和相近的句型。
- **句子卡**：整句翻譯、羅馬拼音、逐段拆解、文法重點與語感提醒。原文文法有錯時，會建議怎麼改。

<table>
<tr>
<td width="50%"><img src="docs/images/sentence.png" alt="句子卡"></td>
<td width="50%"><img src="docs/images/loan.png" alt="外來語：コンピューター"></td>
</tr>
<tr>
<td><b>句子卡</b>：句子裡每個詞都能點，跳出小單字卡。</td>
<td><b>外來語</b>：輸入 computer，查到コンピューター並標出語源。</td>
</tr>
</table>

作品名稱與網路流行用法會多一個說明框，交代來源、類型與語感；中文名稱會標明是「官方譯名」「中文圈通稱」還是「直譯」，沒查證到的標「未經查證」。

打開詞條時，右下角有 ZAKO先生的頭像。點下去可以就地發問，App 會自動把這個詞條的內容帶給她。

### 問ZAKO先生

<img src="docs/images/chat.png" alt="問ZAKO先生：表格、振假名與模型選單">

像一般 AI 聊天一樣使用，對話會存在左邊的清單裡。回覆中的日文會標振假名，也能用表格比較相近的用法。輸入框裡的模型膠囊可以臨時換模型。

左邊的對話紀錄可以搜尋（標題符合的排前面，其次是對話內容），也可以用鉛筆圖示幫對話改名、用圖釘把常用的對話釘在最上面。

在「設定 › ZAKO先生」打開「日文版與朗讀」後，每則回覆下方會多出「朗讀」和「日本語／中文」切換。「朗讀」不是逐字念，而是 ZAKO先生用日文把內容口頭講一遍。這個功能預設關閉，因為每則回覆會多呼叫一次 AI。

### 歌詞（Beta）

搜尋模式選「歌詞」，輸入歌名（可加演唱者）。整首原文和振假名會先出現（讀音由電腦本機的分詞辭典產生，不用等 AI），中文翻譯一批一批補上，上方顯示已翻幾行與預估剩餘時間。

- 單字可以點開小卡；活用形（寒かった、行ってしまった）算一個詞，小卡會顯示原形與變化；は、が、を、くらい這類助詞會立刻顯示簡短用法。每一行的「對照」可以標出單字和翻譯的對應。
- 翻完後在背景分段整理寓意、學習重點、重點單字與文法，好一段顯示一段；某段失敗可以只重試那段。
- 離開歌詞卡也會繼續翻，完成時會跳出提示。
- 「匯出 PDF」可以選亮色或暗色、振假名、羅馬拼音、中文翻譯與要印的整理段落，右邊即時預覽第一頁並顯示總頁數，存到「下載」資料夾。
- 「聽這首歌」播放 iTunes 的 30 秒試聽，或到 Apple Music、Spotify 聽完整版。
- 「跟著 YouTube 影片看歌詞」：把這首歌的 YouTube 影片網址貼進來，就能在 App 裡播放，歌詞會標出正在唱的那句；每句可以單獨播放或重複，時間對不上時可以整首提早或延後。App 會記住每首歌的影片。影片由 YouTube 提供（適用 [YouTube 服務條款](https://www.youtube.com/t/terms)與 [Google 隱私權政策](https://policies.google.com/privacy)），看得到影片時才會播放。

### 生字本、文法、歌詞、紀錄

<img src="docs/images/home.png" alt="首頁：依查詢紀錄推薦與最近查過">

- **首頁**：依你的查詢紀錄推薦還沒查過的新單字，下面是最近查過的詞。
- **生字本**：收藏的單字，可以依詞性、JLPT 等級篩選。
- **文法**：從句子卡或句型卡收藏的句型，點開就是完整的句型卡。
- **歌詞**：在歌詞卡按愛心收藏的歌，可以用歌名、演唱者或中文歌名篩選。
- **紀錄**：所有查過的詞和句子。刪除前會先確認，已收藏的只會移出紀錄、不會刪掉。

篩選框打漢字、假名、羅馬拼音或中文（簡繁都行）都找得到，例如「放」「めい」「ire」。

### 分享圖片

單字卡、句型卡、句子卡右上角的分享按鈕會把詞條整理成一張圖（振假名、重音、意思、例句與學習小提醒，也可以選「精簡」只放詞與意思）。可以存到「下載」資料夾、複製到剪貼簿，或按 X、Threads、Facebook：App 會先複製圖片再打開發文頁，在發文框按 Ctrl+V 貼上就好（網站不允許其他程式直接附上圖片）。

### 設定

<img src="docs/images/settings.png" alt="設定頁">

外觀、AI 模型與使用順序（含歌詞翻譯模型）、網路搜尋、朗讀、ZAKO先生（打招呼泡泡、日文版與朗讀）、AI 用量（各功能的 token 與等待時間、輸出上限）、資料管理、更新和回報問題都在這裡。每一項的說明收在標籤旁的 ⓘ 圖示，滑鼠移上去就會顯示。

## 資料與隱私

- **API key**：存在 Windows 認證管理員或 Linux 系統鑰匙圈（Secret Service），不寫進設定檔、記錄檔或畫面。
- **詞條、收藏、對話**：存在本機 SQLite。「設定 › 資料」可以看到每一項佔用的空間，並勾選刪除。
- **送出的內容**：查詢內容只會送到你選的 AI 供應商或本機 CLI。網路搜尋開啟時，搜尋關鍵字也會送到搜尋服務。
- **檢查更新**：開 App 時（一天最多一次，可關閉）會向 GitHub 讀取最新版本資訊，不會送出任何個人資料。
- **回報問題**：「設定 › 回報問題」會打開 GitHub Issue 表單，並預填版本與系統資訊（不含 key、對話或查詢紀錄）。送出前你可以先檢查內容。

## AI 呼叫次數與 token 用量

每個功能會呼叫幾次 AI，以及每次大約用多少 tokens。已經查過、內容完整的詞條直接從本機打開，不會再呼叫 AI。

每一列是一次 AI 呼叫，數字單位是 tokens。「合計」是那次呼叫的輸入加輸出，粗體列是整個功能加起來的量。

| 功能 | 第幾次呼叫 | 輸入 | 輸出 | 合計 |
|---|---|---|---|---|
| 查新單字 | 1. 核心（詞條、讀音、意思） | 約 4,600 | 約 100～400 | 約 4,700～5,000 |
| | 2. 詳細內容（說明、例句、近反義詞…） | 約 2,900 | 約 1,400 | 約 4,300 |
| | **查新單字合計（2 次）** | **約 7,500** | **約 1,500～1,800** | **約 9,000～9,300** |
| 查新句子 | 1. 核心（譯文、分詞） | 約 4,600 | 約 370 | 約 5,000 |
| | 2. 詳細內容（逐段拆解、文法重點） | 約 1,400 | 約 510 | 約 1,900 |
| | **查新句子合計（2 次）** | **約 6,000** | **約 880** | **約 6,900** |
| 查新句型 | 1. 核心（句型、接續、意思） | 約 4,600 | 約 110 | 約 4,700 |
| | 2. 詳細內容（接續變化、例句、相近句型） | 約 1,800 | 約 870 | 約 2,700 |
| | **查新句型合計（2 次）** | **約 6,400** | **約 980** | **約 7,400** |
| 查新歌詞（以 54 行的歌為例） | 1. 查歌名原文、演唱者與中文歌名（一定上網搜尋；輸入的歌名直接對上 LRCLIB 時改在背景補中文歌名，不用等） | 約 1,700＋搜尋結果 | 約 100 | 約 1,800＋搜尋結果 |
| | 2. 逐句翻譯（重複的行只翻一次：範例 54 行裡不重複的 21 行；每 16 行 1 次，共 2 次，最多 4 次同時進行；每次只附前後 2 行當上下文，只輸出中文） | 每次約 1,000～1,200，共約 2,200 | 共約 700 | 約 2,900 |
| | 3. 整理：寓意、學習重點、重點單字、文法各 1 次（翻譯完成後在背景進行，最多 2 次同時；只附不重複的行與譯文） | 每次約 1,600～1,700，共約 6,500 | 每次約 170～520，共約 1,300 | 約 7,800 |
| | **查新歌詞合計（7 次）** | **約 10,700＋搜尋結果** | **約 2,100** | **約 12,800＋搜尋結果** |
| | 逐詞對照（在某一行按「對照」才產生，每行 1 次） | 約 730 | 約 30 | 約 760 |
| 依紀錄推薦（換一批） | 1. 推薦清單 | 約 600 | 約 40 | 約 640 |
| 問ZAKO先生（每問一次） | 1. 回覆 | 約 3,200＋之前的對話 | 約 400～1,500 | 約 3,600～4,700＋之前的對話 |
| | 2. 日文版與朗讀稿（背景產生，設定開啟時才有） | 約 1,600～2,700 | 約 700～2,000 | 約 2,300～4,700 |
| | **問ZAKO先生合計（2 次）** | **約 4,800～5,900＋之前的對話** | **約 1,100～3,500** | **約 5,900～9,400＋之前的對話** |

從詞條右下角問ZAKO先生時，第 1 次呼叫的輸入會再多約 1,500（帶入詞條內容）。對話越長，「之前的對話」佔的輸入越多。

這些數字怎麼來的：
- **輸入**：用 OpenAI 的 o200k 分詞器實際計算目前的提示詞（含網路搜尋規則）。Claude、Gemini、DeepSeek 的分詞方式不同，實際數字會有出入。
- **輸出**：用符合格式的範例輸出計算（例如「入れる」的完整詳細內容），**是估計值**。作品名稱、長句子或要求長篇比較時會更多。
- **另外可能多出的呼叫**：開啟網路搜尋時，搜尋結果也算輸入 tokens，數量依供應商而定（沒有量測）。供應商沒有內建搜尋、改用備用搜尋時，每次多 1 次規劃查詢的呼叫（輸入約 430、輸出約 30）。讀音和漢字對不上、作品名稱沒先搜尋這類情況，會自動重問 1 次。
- **思考型模型**（例如 Gemini 2.5、OpenAI o 系列）另外有思考 tokens，會算在輸出裡。
- **歌詞**：歌詞是自編的 54 行範例（不是真實歌曲），副歌重複很多次，所以不重複的行比一般歌少。行數參考 CI 量到的 8 首熱門日文歌在 LRCLIB 上的非空白行數（中位數 53、平均 57、最多 92）；不重複的行越多，翻譯次數與 tokens 照比例增加。歌詞的讀音與分詞由電腦本機的形態素解析產生，不花 AI tokens；逐句翻譯的輸出量是依範例譯文字數推算的**估計值**。舊版（v0.1.2）同一首範例約 25,300 tokens（每批都附整首歌詞、輸出含每個詞的讀音與對應譯文）。整理原本是 1 次大請求（輸入約 3,600、輸出約 1,100，要整段寫完才顯示）；拆成 4 次後每次的提示詞會重複送，所以輸入合計多了約 2,900，換來的是每段的輸出最多約 520、各自先好先顯示，翻譯完成後就不用等整理。

**看自己的實際用量**：「設定 › AI 用量」每一項下面會顯示這台電腦實際的平均輸入、輸出與最大值，數字是供應商回報的。每次呼叫的數字也會寫進除錯記錄（只有數字，沒有內容）。本機 CLI 不回報用量。

**輸出上限**：「設定 › AI 用量」可以調整各功能每次回覆最多幾個 tokens。預設值是查詞核心 6,000、詳細內容 8,000、問ZAKO先生 8,000、日文版 8,000、歌詞翻譯 16,000、推薦 2,000，比上表的實際輸出多留了好幾倍，給思考型模型的思考 tokens 用。上限只是天花板，計費照實際輸出。設太低時內容會被截斷，會跳出提示，可以「繼續生成」或到設定調高。

### 等待時間

**AI 回應**：GitHub Actions 上沒有 API key，所以 AI 的等待時間**沒有在 CI 量測**；速度主要看你選的供應商、模型和當下的負載。App 會在每次呼叫時實際計時：「設定 › AI 用量」每一項下面顯示這台電腦的平均「等到第一個字」與「完成」秒數，歌詞那一列另外顯示「找歌」（查歌名＋取得歌詞）、「整首翻譯」、「整理（四段）」與各段的平均秒數；除錯記錄也有每次的毫秒數（`time[…] first=… total=…`，只有數字）。

**歌詞與試聽來源**（CI 實測，2026-12-15，GitHub Actions 的 Linux 虛擬機，8 首熱門日文歌各查一次）：

| 服務 | 用途 | 平均 | 中位數 | 最慢 |
|---|---|---|---|---|
| LRCLIB `/api/get`（歌名＋演唱者） | 取歌詞，第一個嘗試 | 0.15 秒 | 0.13 秒 | 0.27 秒 |
| LRCLIB `/api/search`（歌名＋演唱者） | `get` 沒找到時改搜尋 | 0.20 秒 | 0.24 秒 | 0.25 秒 |
| LRCLIB `/api/search`（只用歌名） | 再沒找到時 | 0.20 秒 | 0.25 秒 | 0.26 秒 |
| iTunes Search API | 30 秒試聽 | 0.29 秒 | 0.28 秒 | 0.47 秒 |

8 首裡有 7 首第一個嘗試就取到歌詞。App 在 AI 查歌名的同時就先用你輸入的歌名向 LRCLIB 查，所以取歌詞通常不會多花時間；輸入的歌名（可加演唱者）直接對上 LRCLIB 或 iTunes 的資料時不經過 AI，通常 1 秒內就會顯示原文歌詞與讀音；對不上時才等 AI 上網搜尋歌名。之後的逐句翻譯一次同時跑 4 批，預設用使用順序裡較快的輕量模型（「設定 › AI 模型 › 歌詞翻譯模型」可改）。在台灣連線的時間會因網路不同而有差異，可以用 `npm run measure:lyrics` 自己量。

## 常見問題

**下載或執行時被瀏覽器或 Windows 擋下？**<br>
安裝檔還沒有程式碼簽章，所以 SmartScreen 會提示。請只從本專案的 Releases 下載，必要時用 `SHA256SUMS.txt` 比對雜湊值。

**怎麼解除安裝？資料會留下來嗎？**<br>
- **Windows**：到「設定 › 應用程式」解除安裝 ZAKO辞典。確認畫面上的「同時刪除我的資料」預設是勾選的，會一起刪掉設定、查詢紀錄、生字本、對話、快取和存在認證管理員裡的 API key；想保留就取消勾選。安裝新版時不會刪資料。
- **Linux**：`.deb` 用 `sudo apt remove zako-jiten`、`.rpm` 用 `sudo dnf remove zako-jiten` 移除，AppImage 直接刪檔即可。套件管理員不會自動刪除使用者資料，如需一併清除，請手動刪除 `~/.config/tw.su.zakojiten`、`~/.local/share/tw.su.zakojiten`、`~/.cache/tw.su.zakojiten` 與鑰匙圈裡的 `zako-jiten` 項目。

**Linux 執行 AppImage 顯示缺少 `libfuse.so.2`？**<br>
AppImage 預設需要 FUSE 2。Ubuntu 24.04+ 請執行 `sudo apt install libfuse2t64`（Ubuntu 22.04 為 `sudo apt install libfuse2`），也可以直接用 `APPIMAGE_EXTRACT_AND_RUN=1 ./zako-jiten-<版本>-linux-<架構>.AppImage` 免 FUSE 執行。

**Linux 使用 NVIDIA 顯示卡＋Wayland 時畫面空白、閃爍或無法渲染？**<br>
這是 WebKitGTK 在部分 NVIDIA／Wayland 驅動下的常見問題，請嘗試加上環境變數啟動：`WEBKIT_DISABLE_DMABUF_RENDERER=1 zako-jiten`（AppImage 同理）。

**Linux 儲存 API key 時出現 Secret Service 錯誤？**<br>
API key 需要透過系統鑰匙圈（Secret Service，例如 GNOME Keyring 或 KWallet）儲存。請確認已安裝並啟動、解鎖對應的鑰匙圈服務；若環境沒有鑰匙圈，也可以改用本機 AI CLI。

**ARM 電腦可以用嗎？**<br>
可以。Windows 與 Linux 的 App 本身皆為 ARM64 原生版。VOICEVOX 官方在 Linux 有提供 ARM64 原生引擎；Windows 沒有官方 ARM64 版引擎，會透過 Windows 內建的 x64 模擬執行，朗讀會慢一些。

**AI 的內容一定正確嗎？**<br>
不一定。重音以辭典為準，作品名稱會先上網查證，但其餘內容仍由 AI 產生，重要的地方請再確認。

**沒有付費的 AI key 怎麼辦？**<br>
Gemini 有免費額度。電腦上已經登入的 AI CLI 也能直接使用。

## 授權與資料來源

程式碼以 [MIT 授權](LICENSE) 釋出。內附的資料檔各自依原授權使用：

- 重音辭典：[Kanjium](https://github.com/mifunetoshiro/kanjium)（Uros O.，CC BY-SA 4.0，底稿為 EDRDG 的 EDICT）
- 漢字讀音（振假名檢查與補標）：[KANJIDIC2](https://www.edrdg.org/wiki/index.php/KANJIDIC_Project)（Electronic Dictionary Research and Development Group，[CC BY-SA 4.0](https://www.edrdg.org/edrdg/licence.html)）
- 歌詞分詞與讀音（本機形態素解析）：[mecab_rs](https://github.com/gembleman/mecab_rs)（BSD-3-Clause）＋ IPADIC 2.7.0（Nara Institute of Science and Technology；大部分詞條源自 ICOT Free Software，NO WARRANTY，完整通知見 [`src-tauri/licenses/IPADIC.txt`](src-tauri/licenses/IPADIC.txt)）
- JLPT 等級（句中小單字卡）：[open-anki-jlpt-decks](https://github.com/jamsinclair/open-anki-jlpt-decks)（MIT），原始資料為 Jonathan Waller 的 JLPT 詞彙表（[tanos.co.uk](https://www.tanos.co.uk/jlpt/)，CC BY）
- 簡繁轉換：[opencc-js](https://github.com/nk2028/opencc-js)（MIT／Apache-2.0）
- 分享圖片：[html-to-image](https://github.com/bubkoo/html-to-image)（MIT）
- 朗讀：[VOICEVOX](https://voicevox.hiroshiba.jp/)（VOICEVOX:ずんだもん）。啟動畫面與導覽完成頁的內建語音也是 VOICEVOX:ずんだもん 預先合成（`public/voice/`）。使用時請遵守 VOICEVOX 與[ずんだもん的使用規約](https://zunko.jp/con_ongen_kiyaku.html)。
- 詞條與對話內容由使用者選擇的 AI 供應商產生。

## 開發

需要 Node.js 22 與 Rust stable。
- **Windows**：另需 Visual Studio C++ Build Tools 與 WebView2。
- **Linux（Ubuntu／Debian）**：另需安裝 Tauri 與打包相依套件：

```bash
sudo apt-get install -y \
  libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libayatana-appindicator3-dev \
  libssl-dev libdbus-1-dev patchelf rpm xdg-utils
```

```bash
npm ci
npm run tauri dev
# Linux 開發版並存：npm run tauri dev -- --config src-tauri/tauri.dev.conf.json --config src-tauri/tauri.dev.linux.conf.json
```

- 檢查：`npm run build`、`npm run check:furigana`、`cd src-tauri && cargo test --lib`
- 開發規格：[CLAUDE.md](CLAUDE.md)
- 版本與發佈流程：[RELEASING.md](RELEASING.md)
- 更新紀錄：[CHANGELOG.md](CHANGELOG.md)
