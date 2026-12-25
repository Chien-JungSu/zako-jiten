# ZAKO辞典（Windows 桌面版）開發規格

產品名稱「ZAKO辞典」（原「日文智慧詞典」），助理叫「ZAKO先生」。App 圖示是魚＋書本的 ZAKO 標誌（`src-tauri/icons/`，由 `npx tauri icon` 從透明背景的方形原圖產生；`public/zako/logo.png` 同圖，用於側欄與 favicon）。

本檔是給開發 agent 的規格，改寫自原本在 Muse 空間做的 Web App 版 prompt（原文存於專案檔案 `specs/original-muse-agent-prompt.md`）。
與原版不同之處都標了【桌面版】。修改前先看現有實作；修改後要實際驗證畫面與流程，不能只看建置成功就宣稱完成，並回報驗證了什麼、還有什麼沒確認。

## 0. 技術架構

- Tauri 2：Rust 後端（`src-tauri/`）＋ React/TypeScript 前端（`src/`），WebView2 顯示。
- Windows 需同時提供 x64 與 ARM64 原生版本；`.github/workflows/build.yml` 在 `windows-latest` 與 `windows-11-arm` 上各自原生編譯，並檢查 exe 的 PE 架構。安裝檔用 NSIS。
- 版本控制與發佈（使用者 2026-12-12 要求，細節見 `RELEASING.md`）：SemVer；版本號在 package.json、tauri.conf.json、Cargo.toml 三處，用 `npm run version:bump <版本>` 一起改，CI 建置 tag 時用 `scripts/check-version.mjs` 檢查和 tag 一致。檔名：私人 repo 一律加註 `(dev)`（artifact `zako-jiten (dev)-<arch>`）；公開 repo 的 tag 發佈 `zako-jiten-<版本>-<arch>.zip`（內含安裝檔與 SHA256SUMS.txt）＋ Release 層級的 `SHA256SUMS.txt`，Release 先建草稿。CI 依 `github.event.repository.private` 自動選擇。私人 repo 的 Actions 分鐘有限（2026-12-13 用完過）：一般 push 只跑 Linux 檢查，Windows 建置只在手動 Run workflow、commit 訊息含 `[build]`、tag 或公開 repo 時跑，只改 md／docs 不觸發（RELEASING.md 3.1）。開發版與正式版可同時安裝（使用者 2026-12-13 要求，方便同時監控兩版）：私人 repo 用 `src-tauri/tauri.dev.conf.json` 覆蓋設定建置，App 名稱「ZAKO辞典 (dev)」、執行檔 `zako-jiten-dev.exe`、identifier `tw.su.jpsmartdict`（沿用舊值保留開發資料）、認證管理員服務 `jp-smart-dictionary`；正式版是「ZAKO辞典」、`zako-jiten.exe`、`tw.su.zakojiten`、服務 `zako-jiten`（`secrets::init` 依 identifier 選）。前端 `lib/channel.ts` 依 App 名稱判斷開發版：側欄在「ZAKO辞典」字樣正下方顯示橘色「DEV 開發版」小膠囊（`.brand-name` 直排，使用者 2026-12-13 反映放旁邊太擠），回報問題開私人 repo。VOICEVOX 引擎兩版共用（`engine::sibling_engine_dirs` 找另一版下載的引擎，解除安裝只刪自己的）。解除安裝（使用者 2026-12-13 要求一併刪資料）：NSIS 用自訂範本 `src-tauri/nsis/installer.nsi`（複製自 tauri-cli v2.13.0，只改四處，標「ZAKO辞典（N/4）」；升級 tauri-cli 時要重新套用，清單在 RELEASING.md）：使用者自己解除安裝時（解除安裝程式在暫存資料夾執行，`$EXEDIR != $INSTDIR`）預設勾選「刪除應用程式資料」，可取消；安裝新版時就地執行舊版解除安裝程式，不預設勾選，避免升級刪資料。勾選時先執行 `zako-jiten.exe --uninstall-cleanup <identifier>`（`cleanup.rs`：刪這一版在認證管理員的 key；另一版有資料夾而沒有引擎時把 VOICEVOX 引擎搬過去），再刪 `%APPDATA%`／`%LOCALAPPDATA%` 下這一版的資料夾（設定、資料庫、WebView2 資料、快取、debug.log）。CI 有「確認解除安裝會刪掉資料…」步驟實測。安裝視窗外觀（使用者 2026-12-16 要求，和 App 亮色主題一致、不換引擎）：圖示、側邊圖與頁首圖（`scripts/gen-installer-images.py` 產生 5 種 DPI 倍率的 BMP，`nsis/hooks.nsh` 依圖片框大小挑圖，避免高 DPI 糊掉）、文案與字型（`nsis/lang/*.nsh`，繁中微軟正黑體、英文 Segoe UI）、解除安裝完成頁（只在使用者自己解除安裝時出現，依有沒有刪資料顯示不同說明）；「同時刪除我的資料」維持預設勾選（使用者 2026-12-16 確認），確認頁寫明會刪哪些東西、取消勾選就保留。CI「安裝與解除安裝視窗截圖」（`scripts/installer-screens.ps1`）實機截圖並檢查保留資料，artifact `installer-screens-<架構>`。細節見 RELEASING.md「安裝程式外觀」。私人 repo 開發，正式版只從公開 repo `Chien-JungSu/zako-jiten` 發佈；公開需使用者確認，不要自行推到公開 repo、不要自行打 tag。程式碼授權 MIT（`LICENSE`，使用者 2026-12-12 決定），資料檔維持 CC BY-SA 4.0；第一個公開版本 v0.1.0。每次改動在 CHANGELOG.md「未發布」補一行。README.md 是給使用者看的介紹（截圖在 `docs/images/`，由 `uitest/v50.mjs` 產生），功能有明顯改變時一併更新。README 的「系統需求與資源用量」數字來自 CI 的量測步驟（`build.yml`「量測安裝大小與執行時資源」，結果在 job log 與 Summary，不要憑空估）；「AI 呼叫次數與 token 用量」用 `npm run measure:tokens`（`scripts/measure-tokens.ts`，o200k 分詞器實算提示詞，輸出用 `scripts/token-samples.mjs` 範例估計），提示詞大改後重算。
- 為了 ARM64 好編譯，Rust 相依盡量選純 Rust 或 Windows 原生：HTTP 用 reqwest + native-tls（Windows 走 SChannel，不需要 ring/clang）。
- 後端模組：
  - `ai.rs`：AI 供應商層。Claude（Messages API）、OpenAI（Chat Completions）、Gemini（streamGenerateContent）統一成一個逐 token 串流介面，並可向供應商查詢模型清單。
  - `secrets.rs`：API key 存 Windows 認證管理員（keyring），不寫進設定檔或前端。
  - `store.rs`：SQLite。詞條、別名去重、生字本、文法收藏、對話紀錄（`chats`）、紀錄、設定（kv）、推薦快取。
  - `tts.rs`：連本機 VOICEVOX ENGINE 朗讀與音檔快取。
  - `engine.rs`：VOICEVOX ENGINE 自動安裝與啟動（見第 10 節）。
  - `morph.rs`：本機形態素解析（mecab_rs＋IPADIC，歌詞讀音與分詞、小卡詞性）。切詞（使用者 2026-12-16 切詞規格，只做桌面版）分四層：① MeCab 形態素保留活用型、活用形、原形（ASCII 標點與括號先切開再分析）；② 未知詞：連續的假名未知詞整段照假名念，漢字未知詞整段、讀音留空；③ 辭典保護（`protect`，最長比對 4→2 個形態素）：使用者辭典 `src-tauri/data/morph_user.tsv`（寫法、讀音、詞性、說明；非動詞整段相同才合併，單一形態素只改讀音如 傍→そば，動詞寫辭書形、活用形依原形改讀音如 歪んだ→ゆがんだ、空回って）、Kanjium 詞表裡有且讀音等於各段讀音相接的實詞串（不含助詞、助動詞），名詞／動詞連用形＋動詞是辭典裡的一個動詞時（振り解く）用辭典讀音；數詞開頭、或接在數詞後面的助數詞開頭的片段不保護（使用者 2026-12-16 反映「何十年分」被切成何十｜年分：辭典的「年分」把助數詞搶走）；④ 顯示詞合併（`group`）：活用形＋助動詞／て・ば等接續助詞／補助動詞（ている、てしまう、てくれる…）、複合動詞（連用形＋非自立動詞、`COMPOUND_V` 或辭典有的）、連用形＋やすい等、形容詞く＋なる、な形容詞語幹＋だ／な／に／じゃ、サ變名詞＋する／できる（原形〜する）、接頭詞＋名詞、名詞＋接尾（人名接尾只接在專有名詞後，所以「結局君」的君是代名詞きみ）、數詞＋助數詞（念法由 `number_reading`／`kanji_number_reading`＋`counter_reading` 算音便：一人ひとり、百回ひゃっかい、何百回なんびゃっかい、三千さんぜん；阿拉伯數字用 `to_kanji_number` 轉漢數字念，到 9999万；小數點、千分位夾在數字中間時不切開（`merge_decimal`，8.8畳→はってんはちじょう）；辭典有同寫法不同念法（十分）就不標；前端 `furigana()` 的數字段只分走讀音、不標振假名，所以只有助數詞有振假名）。助詞、終助詞、名詞與名詞不合併（君|の|声、行く|よ、今日|は|雨）。原形 l 是活用前的辭書形，f 是「過去」「否定・過去」「て形・正在／狀態（ている）」這類說明。回歸測試 `morph::tests`（`display_tokens`、`keeps_lemma_and_form`）；調查用 `CASES=…`（MeCab 原始輸出）、`TOKS=…`（合併結果）、`LYR=檔案`（整首與耗時）跑 `cargo test --lib morph::explore -- --nocapture`。Kanjium 索引在背景開辭典時一起建好（約 0.4 秒，debug），之後一首歌切詞約 7 ms。授權通知 `licenses/IPADIC.txt` 隨安裝檔附上（`bundle.resources`）。`jlpt.rs`：本機 JLPT 等級表。
- 前端：`lib/`（api、settings、lookup、prompts、kana、furigana、partialJson、tts）、`components/`。給 AI 的提示詞集中在 `src/lib/prompts.ts`。
- 詳細內容一律要 AI 輸出 JSON Lines（一行一段，固定 type），由前端元件排版；不要讓 AI 輸出 Markdown 直接顯示。串流中的最後一行用 `parsePartialJson` 寬鬆解析，邊生成邊顯示。
- 振假名不讓 AI 手寫標記：AI 只給「原文＋平假名讀音」，`furigana.ts` 以假名逐字對齊、把剩下的讀音分給漢字；對不上就不標（寧缺勿錯）。羅馬拼音也由程式從讀音轉換，讀音以空格分詞。
- 說明文字（學習小提醒、說明、語感、近反義詞差異、逐段拆解、文法、特殊說明框）裡的日文詞也要標振假名：AI 在每段附 `terms`（日文詞＋讀音），程式再合併條目本身、近反義詞、搭配、句中片段等已知讀音，用 `annotate()` 標上；含假名的詞到處標，純漢字的詞只在「」內標，避免把中文誤標。已標振假名的詞不再顯示括號讀音：AI 若寫了「入る（はいる）」，程式把括號讀音當讀音來源標成振假名，並拿掉括號（舊條目也適用）。
- 讀音必須全是假名才標振假名（AI 偶爾給中文詞配漢語拼音，一律不標）。說明文字用 `annotate()` 時是嚴格模式：純漢字詞也檢查讀音開頭，且每個字都要在日文常用／人名用漢字表（`kanjiInitials.json`）裡，避免把「」裡的中文標上讀音。回歸檢查：`npm run check:furigana`。
- 振假名備援（使用者 2026-12-12 反映「験す」漏標）：AI 沒給某個詞的讀音、或整段讀音對不上時，不留白，依序用：內建辭典（Kanjium 詞表裡讀音唯一的詞，後端 `dict_readings`，前端 `setReadingResolver` 批次非同步查、查到後 `useReadingsVersion` 重繪）→ 單一漢字＋送り仮名用 KANJIDIC 訓讀推漢字讀音（`kunStem`，`src/data/kanjiKun.json`，`scripts/gen-kanji-kun.mjs` 產生；可接活用，例「試した」；有兩種以上可能如「行った」就不猜；送り仮名後面接的假名不像活用（「外に」）也不猜）。說明文字裡只對「漢字＋平假名」的詞補標（中文不會有平假名），純漢字詞只在確定是日文的片段（聊天〖〗、日文版、例句等 `Ja` 元件）用辭典補標，避免把「考試」這類中文標上讀音。例句、形態變化、句子原文等 `Ja` 元件整段讀音對不上時改用 `fallbackRuby` 逐詞補標。
- 中文誤標振假名的防線（使用者 2026-12-15 規格 G，回歸案例在 `check:furigana`）：嚴格模式的辭典／訓讀補標（`fallbackAt`）要求前一個字是空白、標點或假名（「中文字＋漢字假名」不標），多字漢字串先試整段、再只試最後一字＋送り仮名、前面留白；括號讀音「詞（かな）」只在詞含假名、在 terms 裡或辭典讀音相同時才採用；引號裡的純漢字 term 只在它是整段引號內容、後接括號讀音或引號裡有假名，且引號前不是「中文」「漢語」這類說明時才標；`jaSpans` 以假名為錨，含中文虛詞的漢字串不算日文，「、」可接起兩段日文。
- 振假名對齊用回溯逐段嘗試；有假名夾雜時，每段漢字的讀音開頭必須是該字可能的讀音（`src/data/kanjiInitials.json`，由 `scripts/gen-kanji-initials.mjs` 從 KANJIDIC2 產生，EDRDG CC BY-SA 4.0，關於頁有標示；熟字訓等例外寫在 `furigana.ts` 的 EXTRA），不合理就不標。例：「アズールプロミリアの世界観」配上錯的讀音「…のはせかいかん」時不標。
- 中文一律繁體：顯示前用 OpenCC（`src/lib/zh.ts`，cn→tw）把中文欄位轉繁體；含假名的片段與已知日文詞不轉，避免誤改日文漢字。提示詞也要求把簡體的搜尋結果與作品譯名改寫成繁體，作品名稱的核心意思用查證到的譯名，說明框與詳細內容沿用同一個譯名。
- 最近查過、生字本、紀錄與文法列表在每列最左側固定寬度的欄位標 JLPT 簡稱（如 N5，`.jlpt-slot`），沒有等級的列留同寬空位，各列標題對齊。
- 說明欄位不准出現整段日文（使用者 2026-12-13 反映說明、延伸詞彙、學習小提醒偶爾整段變日文）：提示詞 `DETAIL_RULES` 要求 text／note／explain／zh／meaning 一律寫繁體中文，只有「」裡的日文可保留；程式也檢查（`src/lib/langfix.ts` 的 `looksJapanese`：去掉「」『』〖〗內容後假名多、像日文句子），詳細內容串流完、或打開舊條目時發現就把那幾欄送 AI 改寫成中文（`ZH_FIX_SYSTEM`，只改被抓到的欄位，數量對不上或改完仍是日文就保留原文），改好存回。
- 上方卡片已顯示的資訊（詞條、讀音、重音、詞性、JLPT、核心意思）不要在詳細內容重複。

## 1. 產品目標與使用者

- 使用者：繁體中文使用者，正在學日文，先補強 N5 基礎、再往 N4，並能看懂動漫與日文歌。
- 用途：查單字、查整句、理解網路流行用法與作品名稱、收藏生字、複習最近查過的詞。
- 介面語言：繁體中文。日文保留原文，讀音以平假名為主。
- 【桌面版】以 Windows 桌面視窗為主；開啟時視窗最大化（`maximized: true`，不是全螢幕，使用者 2026-12-13 要求；還原後是 1100×760）；視窗縮窄（≤640px）時改成底部導覽，版面不能水平溢出。
- 自訂標題列（使用者 2026-12-16 要求，`components/TitleBar.tsx`、後端 `frame.rs`）：`decorations: false` 拿掉系統標題列，內容區最上方一條 `--tb-h`（40px）高、和內容區同底色（`--bg`）的標題列；側欄頂端的 LOGO＋名稱（含 DEV 膠囊）和首頁輸入框（`.search`）同高、垂直中線對齊（使用者 2026-12-16 要求；`.brand` 上方留 `--tb-h`＋`--content-pt`、高度 `--search-h`，`.search` 用同一個 `min-height`），整塊含上方空白都是拖曳區，名稱只出現一次；窄視窗（側欄在底部）時標題列左側才顯示小 LOGO＋名稱、下方加分隔線。右側最小化／最大化（還原）／關閉三顆 46px 寬細線條圖示鈕，關閉 hover 紅底白字，最大化圖示依 `isMaximized`＋`onResized` 切換。拖曳用 `data-tauri-drag-region`（Tauri 內建 drag.js，雙擊切換最大化，走 Windows 原生拖曳所以最大化時往下拉會還原、可貼齊），按鈕不在拖曳區；capability 只加 `allow-minimize`／`allow-toggle-maximize`／`allow-close`／`allow-start-dragging`。標題列 z-index 在啟動畫面之上；彈窗遮罩（`.modal-back`、`.notice-backdrop`）從標題列下方開始，標題列永遠可拖、可關。保留 Tauri 預設 `shadow: true`（無邊框視窗仍有 DWM 陰影、四邊縮放、Windows 11 圓角），`frame.rs` 只用 DWM 屬性：明確要求圓角、邊框顏色跟深淺色（外觀切換時前端 `window_frame` 同步，也同步視窗底色）；不用 Mica／Acrylic／透明視窗。取捨：失去最大化鈕 hover 的 Snap Layouts 飛出選單（Win+Z、Win+方向鍵、拖到邊緣貼齊仍可用）。啟動不閃：視窗 `visible: false`（仍是 `maximized: true`），後端 setup 依 SQLite 設定的外觀先設底色與外框，前端第一次畫完（`main.tsx` 兩次 rAF）呼叫 `window_show` 才顯示並取得焦點，前端出錯時後端 4 秒後照樣顯示。`tauri.dev.conf.json` 的視窗設定要同步改。
- 設計原則：直觀、簡約、層次分明。不要把簡單按鈕做成複雜卡片；不要用寫死範例冒充個人化推薦；不要為了好看犧牲可讀性。

## 2. 資訊架構

- 主要功能：**查辭典**、**問ZAKO先生**（原「問 Muse」）、**模擬考**（Beta，見 6.3）。另有 **生字本**、**文法**、**歌詞**、**紀錄**、【桌面版】**設定**。
- 【桌面版】寬視窗用左側導覽列放這八項；窄視窗改成底部導覽（隱藏 Beta 膠囊、緊湊、依文字長短分配寬度（「問ZAKO先生」不能被切掉），不水平溢出）。
- 歌詞頁（使用者 2026-12-15 要求）：列出收藏的歌詞（`entry_list` 的 `lyrics: true`，kind = lyrics 且 favorite = 1），和生字本同樣的清單與篩選框（可篩歌名、讀音、演唱者、專輯、中文歌名），不顯示詞性與 JLPT 篩選；歌詞卡的愛心收藏到這裡，生字本不列歌詞（`favorite = 1 AND kind != 'lyrics'`），紀錄仍列出所有查過的歌。
- 生字本、紀錄、文法頁上方有篩選框，邊打邊篩選（`src/lib/search.ts`）：部分比對詞、讀音（片假名當平假名）、羅馬拼音與中文意思，中文簡繁都能配到。生字本與紀錄另有「詞性」（名詞、他動詞、自動詞、動詞（自他兩用・其他）、い形容詞、な形容詞、副詞…由 AI 的詞性文字歸類）與「JLPT」下拉篩選；文法頁有 JLPT 篩選（AI 在文法重點給 `jlpt`）。只列出資料裡有的選項。
- 文法頁：和生字本一樣的清單排版，每列只有句型、JLPT 與一行說明；點列打開完整的「句型卡」（見 6.1，沒生成過就到查辭典生成，並帶入收藏時的說明）。句子卡「文法重點」每列有愛心，收藏句型、說明與例句；句型標籤可點，開句型卡。句型卡上的愛心也收藏到這裡。同一個句型只存一份，存在 SQLite `grammar` 表。收藏時重讀資料庫的詳細內容拿例句；例句還沒生成就收藏的，生成結束後（或之後打開句型卡時）用 `grammar_fill_example` 補上，只補空的。句型卡若有收藏時的出處句子，下方顯示「收藏時的句子」（可點單字、可「打開句子」）。
- 單字查詢、句型與句子翻譯合併在同一個輸入框，由 AI 判斷用單字卡、句型卡還是句子卡。不要拆回兩個分頁。

## 3. AI 供應商（新增）

- 使用者自帶 API key，可在「設定」的 Claude、OpenAI、Gemini、DeepSeek 分頁填 key、挑模型，按「新增模型」加進「使用順序」。順序可上下調整、移除，第一個是主要模型；某個模型失敗（沒 key、額度不足、服務異常）就自動改用下一個，可跨供應商（`streamAI`）。
- 備援與重試的銜接（使用者 2026-12-25 要求主要模型失敗時自動用備援模型重試，`src/lib/fallback.ts`，回歸 `npm run check:fallback`）：同一件工作的每次嘗試共用一個 `Route`，再次呼叫時先用沒試過的模型。還沒有內容顯示就失敗（含 JSON 寫到一半，畫面上還沒東西）→ `streamAI` 直接換；已顯示一部分才失敗 → `canResume` 為真就馬上請下一個模型從中斷處接著寫（詳細內容補段落、歌詞補沒翻的行、模擬考補題、聊天接同一則）；格式不對、漏段、漏翻、整理逾時也先換模型（JSON 呼叫用 `askJson`）。全部模型都試過才走原本的等待重試或顯示失敗。帳號、連線、伺服器類的錯誤，那個模型兩分鐘內排到後面（`coolDown`），改使用順序、key 或選模型就重新計算。刻意不換：使用者取消、達到輸出上限（顯示「繼續生成」）。新增 AI 呼叫有自己的重試時，要共用同一個 `Route`。
- DeepSeek（使用者 2026-12-13 要求，依官方文件 api-docs.deepseek.com）：key 存認證管理員 `deepseek`。一般呼叫走 OpenAI 相容的 `https://api.deepseek.com/chat/completions`（`max_tokens`、`thinking: {type: "disabled"}`，因為預設開思考模式又慢又耗 token；`response_format: json_object`、`stream_options.include_usage`）；開搜尋時走 Anthropic 相容端點 `https://api.deepseek.com/anthropic/v1/messages`（`x-api-key`），工具 `{"type":"deepseek_web_search","name":"deepseek_web_search"}`（搜尋不另收費），事件格式與 Claude 相同（`run_claude` 共用，搜尋字串在 `input.queries[0]`）。模型清單 `GET https://api.deepseek.com/models`，排除 vision。2026-12 現行模型：`deepseek-flash`（V4.1-Flash-1017）、`deepseek-v4-pro`。
- 模型清單向供應商即時查詢，不寫死型號，只列文字輸出的模型（`ai.rs` 的 `text_models` 排除語音、圖片、嵌入、即時語音等）；查不到時可手動輸入。
- 查詞、推薦與問ZAKO先生都使用這個使用順序。
- 網路搜尋（設定可關，預設開）：用各家原生工具——Claude `web_search`（4.6 以後的模型用 `web_search_20260318`，更舊的用 `web_search_20250305`，處理 `pause_turn` 續跑）、OpenAI Responses API 的 `web_search`、Gemini `google_search`。查詞核心與問ZAKO先生會開搜尋；提示詞（`SEARCH_RULES`）要求作品名、流行用法、專有名詞與任何沒把握或可能過時的資訊一定先搜尋，常用詞不必搜。詳細內容階段不搜尋，而是帶入核心已查證的說明，要求內容一致。搜尋中在畫面顯示「正在網路搜尋：…」。內建搜尋不能用（未輸出前收到 HTTP 400/403/404/429，例如 Gemini 免費方案）時，改走外接搜尋（`websearch.rs`）：先用 `SEARCH_PLAN_SYSTEM` 請 AI 列出最多 3 個查詢（不需要就空），App 搜尋後把結果附在系統提示再串流回答；本次執行期間記住該模型不支援內建搜尋，之後直接走外接。外接來源依序：DuckDuckGo HTML 版（與 Python 套件 ddgs 相同做法，免 key，非官方 API，可能被擋）→ Tavily（使用者自填 key，免費每月 1,000 次、免信用卡，存在認證管理員）→ 日文＋中文維基百科（免 key）；前一個失敗或沒結果才換下一個。Brave Search API 已取消免費方案，不採用。
- 搜尋關鍵字（使用者 2026-12-12 要求，起因是 AI 自己猜作者搜「晚餐歌 米津玄師」而落空）：第一個查詢只用使用者原文或它的日文字形（`toJaGlyphs`，OpenCC cn→jp，「晚餐歌」→「晩餐歌」），最多加「歌」「曲」「アニメ」「ゲーム」「とは」這類中性詞，不准加猜測的作者、歌手、公司或作品名；查不到要換寫法（日文字形、去掉附加詞、假名、羅馬拼音或英文），試過三種以上才可說查無。內建搜尋靠提示詞（`SEARCH_RULES` 與查詢訊息裡的提示）；外接搜尋由程式保證：前端傳 `search_seed`（原文）與 `search_alts`（日文字形），後端 `seed_queries` 把日文字形或原文放在第一個查詢，全部沒結果時 `retry_queries` 再換最多 3 種寫法，最後把試過的關鍵字告訴 AI。單字的 headword 一律用日文字形。
- 用量記錄：每次 API 呼叫結束時，後端從串流讀出供應商回報的 token 數（`ai::read_usage`：Claude message_start/message_delta、OpenAI `stream_options.include_usage` 與 Responses usage、Gemini usageMetadata，含思考 token）與是否因輸出上限截斷，寫進 `debug.log`（`usage[功能 供應商 模型] in= out= think= max=`，功能名由前端 `label` 傳入），並送 `ai-usage` 事件給前端。本機 CLI 不回報。等待時間（使用者 2026-12-15 要求實測）：每次呼叫結束寫 `time[功能 供應商 模型] first=…ms total=…ms`（送出到第一個字、到完成，CLI 也有）；前端 `streamChat` 也計時，`recordTiming` 累計在 `aiUsage`（`timed`、`firstMs`、`totalMs`），歌詞另記 `lyrics_find`（查歌名＋取歌詞）與 `lyrics_all`（從頭翻完整首，接續的不算），設定 › AI 用量各列顯示平均。README 的歌詞 token 用 `npm run measure:tokens`（自編 54 行歌詞範例 `token-samples.mjs`），LRCLIB／iTunes 回應時間用 `npm run measure:lyrics`（`scripts/measure-lyrics.mjs`，公開 repo 的 CI 檢查 job 會跑，結果在 Summary）；AI 的等待時間 CI 沒有 key 量不到，README 要標明。
- 輸出上限（使用者 2026-12-13 要求）：設定 › AI 用量 有各功能的輸出 token 上限（`tokenLimits`：查詞核心 core、詳細內容 detail、問ZAKO先生 chat、日文版 ja、推薦 reco；預設 6000／8000／8000／8000／2000，歌詞翻譯 lyrics 16000（使用者 2026-12-15 要求調高：54 行約 5 批、每批輸出約 2,200，思考型模型另加思考 token；設定裡存著舊預設 8000 的自動改成新值，自己調過的不動），依 README「AI 用量」的量測再留幾倍空間，因為思考型模型的思考 token 也算在上限內；範圍 500～64000，`tokenLimit()` 夾值）。各呼叫傳 `label` 與 `maxTokens`；前端把 `ai-usage` 累計在 localStorage `aiUsage`（只有數字），每列下方顯示平均輸入／輸出／思考與最大值、截斷次數，可清除統計。說明收在 i 圖示：上限只是天花板、照實際輸出計費，設太低會截斷內容。回覆被截斷時（`ai-truncated` 事件）跳出提示視窗，可「前往設定」（聊天另有「繼續生成」）。繼續生成（使用者 2026-12-15 要求）：非 JSON 的串流（詳細內容、歌詞、問ZAKO先生）被截斷時 `streamChat` 以 `TruncatedError`（訊息 `TRUNCATED_MSG`）結束、已輸出的內容保留：詳細內容與歌詞存成 partial，錯誤框顯示「繼續生成」（同「從中斷處重試」，從斷掉的段落接著產生）；聊天回覆標 `truncated`，下方顯示「繼續生成」，按了把寫到一半的回覆加一句「從斷掉的地方接著寫」的指示送出（不開搜尋），輸出接在同一則後面。JSON 呼叫（查詞核心、推薦、日文版）只跳提示視窗。外接搜尋的查詢規劃固定 2000，本機 CLI 不受影響。
- 除錯記錄：每次搜尋的關鍵字（內建與外接）與外接搜尋的結果筆數寫進 app log 資料夾的 `debug.log`（`debuglog.rs`，超過 512 KB 輪替，寫入前先遮罩），不記 key 與對話內容；設定 › 資料 › 除錯記錄可開啟資料夾。
- 錯誤訊息要轉成中文可讀的說明（使用者 2026-12-13 要求具體說明）：`errmsg.rs` 的 `explain` 依 HTTP 狀態碼與訊息關鍵字分類（連線逾時／找不到伺服器／憑證被攔截、key 無效或 CLI 未登入、餘額不足、配額用完、速率限制、地區不支援、無權限、模型不存在、內容太長、輸出上限超出、安全機制擋下、伺服器故障或過載、請求參數不被接受），說明怎麼處理，後面附「（原始訊息：…）」（`debuglog::mask` 遮罩 key，最多 160 字）。API 錯誤在 `ai_stream` 與 `ai_list_models` 送出前轉換（內部仍用「HTTP 4xx：」字串判斷是否改走外接搜尋），CLI 錯誤在 `cli.rs` 的 `friendly` 轉換；App 自己寫的中文訊息原樣保留。錯誤同時寫進 debug.log（`error[功能 供應商 模型]`）。`.error-box` 用 pre-line 顯示兩行。
- 連線層規則（2026-12-25 排查，`ai.rs`）：連線 20 秒、完全沒收到資料 300 秒就逾時（思考型模型開口前會安靜很久，不要調太短）；`read_end`／`conclude` 依供應商的結束原因判斷成敗：沒有結束訊號、被安全機制擋下（refusal、content_filter、RECITATION…）、中途停掉、整段空白都是錯誤，只有達到輸出上限算成功並標 truncated。`Usage.output` 不含思考 token（各家回報不同，在 `read_usage` 統一），Claude 的輸入以 `message_delta` 的累計值為準。reqwest 錯誤用 `net_err` 串出裡層原因。「內建搜尋不能用」要在不開內建搜尋也成功後才記住。Gemini 的 429 也寫 billing，不是餘額不足；訊息有「retry in N 秒」（120 秒內）時說明寫「速率限制」，前端才會自動重試。CLI（`cli.rs`、`proctree.rs`）收到結束事件就停、沒有結束事件又非正常結束算失敗，取消或逾時用 Job Object（Linux 用程序群組）連子程序一起結束。`forceSearch` 不受設定的搜尋開關影響。
- 本機 CLI 供應商（使用者 2026-12-12 同意加入，`cli.rs`）：Antigravity CLI（`agy -p <提示> --output-format stream-json --sandbox --disable-slash-commands [--model m]`，提示用參數傳、stdin 關閉，因為 stdin 開著時會卡住（官方 issue #76），提示超過 3 萬字從最舊的對話省略；`step_update` 的 `agent_response` 取 `text_delta`、`result` 判斷成功；模型清單用 `agy models` 查；安裝位置 `%LOCALAPPDATA%\agy\bin`；需要核准的工具在無頭模式會被自動拒絕）、Claude Code（`claude -p --output-format stream-json --verbose --include-partial-messages`，系統提示用 `--system-prompt-file`，`--tools` 只開 WebSearch 或全關）、Codex CLI（`codex exec --json --sandbox read-only --ephemeral -`）、Gemini CLI（`gemini --output-format stream-json`）。在背景執行電腦上已登入的 CLI，不需要 API key；提示詞一律從 stdin 傳入，在 app cache 的空資料夾 `cli-work/` 執行，不開放讀寫檔案與指令。執行檔先找 PATH 再找常見安裝位置（`%APPDATA%\npm`、`~/.local/bin` 等）。模型清單是各 CLI 的別名，「default」＝CLI 預設模型。設定頁「本機 CLI（免 key）」分頁顯示是否找得到與版本，可加進使用順序、跨 API 與 CLI 備援。Gemini CLI 的 Google 個人帳號登入自 2026-06-18 起停止服務，只剩付費 API key 或企業方案。Codex 的 agent_message 沒有逐字串流時，完成後整段輸出。
- 快速安裝（使用者 2026-12-12 要求）：找不到 CLI 時，狀態列有「快速安裝」（和「重新偵測」同尺寸的按鈕），先在頁面上顯示確認框（列出會執行的指令），按「開啟 PowerShell 安裝」才開一個看得到的 PowerShell 視窗（`-NoExit`，裝完提示在同視窗登入再按「重新偵測」）。指令寫死在後端 `cli::install_command`，前端不能傳任意指令，而且只用套件管理員：Claude Code `winget install --id Anthropic.ClaudeCode -e`、Codex `npm install -g @openai/codex`、Gemini CLI `npm install -g @google/gemini-cli`（npm 兩項需要 Node.js，後端用 `npm.cmd` 避開執行原則）。Antigravity 沒有官方 winget／npm 套件，不提供快速安裝，只有「安裝說明」連結。PowerShell 用一般的 `-Command` 開啟（不用 `-EncodedCommand`、不加 `-ExecutionPolicy Bypass`）。不要在程式裡放 `irm … | iex` 這類「下載腳本再執行」的字串：2026-12-12 使用者下載 CI 的安裝檔 zip 時被 Chrome 判成危險內容，這類寫法是常見的惡意程式特徵。

## 4. 首頁（查辭典）

### 4.1 輸入區
- 一個統一輸入框，提示「輸入單字、句型或整句，中日都可以」，可清除；右側是圓形放大鏡圖示的查詢鈕（38px 正圓，和左邊的模式膠囊同高、同中線，和聊天的「模型膠囊＋紙飛機」同風格；CSS 選擇器要比 `.btn.primary` 具體，否則會被撐成橢圓，tooltip／aria-label 為「查詢」），輸入框左邊不再放裝飾用放大鏡。
- 輸入可以是中文單字、日文單字、中文整句、日文整句、作品名稱、遊戲名、歌名、網路流行詞。
- 單字、短語、作品名稱用單字卡（作品名稱即使像句子也用單字卡）；完整句子用句子卡；文法句型（含「〜」、文法表現如「てもいい」，或用中文問句型）用句型卡（core kind = "grammar"）。
- 近義詞、推薦、句中可點單字等確定是單字的點擊，直接用單字卡查，不走句子判斷。
- 輸入過濾（使用者 2026-12-13 要求，`src/lib/inputFilter.ts`）：查詢框只接受英文字母（含全形）、中文、日文（平假名、片假名、漢字、々〆ー），以及查句子需要的數字、空白與中日英常用標點；其他字元（表情符號、@#$ 等符號、韓文、西里爾字母、帶重音的字母、控制或零寬字元）在按 Enter 或查詢鈕送出時才拿掉（使用者 2026-12-15 要求：打字時過濾會把注音輸入法組字中的ㄅㄆㄇ吃掉、看不到注音；組字中的 Enter 是選字，不送出），輸入框改成過濾後的文字，輸入框下方顯示「已攔截「@」「#」…」提示（看不見的字元顯示 U+XXXX，以字素為單位所以組合表情符號算一個），約 6 秒消失或按 × 關閉。
- 外來語（使用者 2026-12-13 要求）：搜尋模式有「外來語」，輸入英文單字查對應的日文外來語（computer →コンピューター）。自動模式輸入只有英文字母（`isLatinWord`）時也請 AI 判斷：英文單字就用外來語模式，日語羅馬拼音就照日文查。英文輸入轉半形小寫再查與存別名。外來語條目 kind = "word"、direction「英 → 日」（語源不是英語照實寫）、tags「外來語」、`loan_origin {lang, word}`（讀音列下方顯示「語源　英語 computer」）；special_note 寫語源、和製英語或和原文意思的差別、其他寫法；日文一般不用外來語的意思就給最常用的日文詞。
- 搜尋模式（使用者 2026-12-12 要求，減少 AI 誤判）：輸入框右邊有圓角膠囊選單「自動／日→中／中→日／作品・流行語／歌詞／外來語／人名・地名」（`SEARCH_MODES`，記在 localStorage `searchMode`，非自動時膠囊變色），選單只列模式名稱、不放說明文字（使用者 2026-12-15 要求），輸入框提示文字隨模式改變。
  - 自動：先查內建辭典（Kanjium 詞表，`dict_has_word`）；辭典有這個詞就以「日 → 中」單字卡查，headword 必須是輸入本身。辭典沒有、輸入是一串漢字、AI 卻只查了其中一段（例：「一輪花」→「一輪」）時，程式要求照完整的詞重查。
  - 日→中：輸入一律當日文（漢字詞也不當中文），不截斷、不改查較短的詞；之前被當成中文查到的條目不沿用。中→日：輸入當中文。
  - 作品・流行語（使用者 2026-12-13 要求「讓 AI 直接上網查詢不用經過判斷」）：一定搜尋（設定裡關掉搜尋也照查）。前端傳 `forceSearch`（`force_search`），後端不請 AI 規劃查詢，直接用日文字形與原文搜尋（`direct_queries`，最多 2 個，沒結果再換寫法），結果附在系統提示；供應商有內建搜尋時，回答時仍開內建搜尋讓 AI 補查（不支援就照外接結果回答）。提示詞要求 kind = "word"、tags 一定有「作品名稱」或「網路流行用法」並寫說明框。本機 CLI 不經 App 搜尋，靠 CLI 自己的搜尋工具。
  - 歌詞（使用者 2026-12-15 要求，`src/lib/lyrics.ts`、`components/LyricsCard.tsx`、後端 `music.rs`）：輸入歌名（可加演唱者）。流程（2026-12-15 提速規格後，`lookupLyrics`）：別名快取 → 負快取（LRCLIB 沒收錄的輸入記在 localStorage `lyricsMiss` 24 小時，清除歌詞資料時一併清）→ 同時跑 `lyrics_quick`（`music::quick`：輸入的原文與日文字形並行打 `/api/search?q=`，`input_matches` 要求正規化後的輸入等於「歌名」「歌名＋演唱者」或「演唱者＋歌名」）與 `music_identify`（iTunes 查歌名與演唱者，再用它向 LRCLIB 取）；對上就直接存檔顯示、不經 AI，中文歌名、讀音、來源由背景 `fillInfo` 用 `LYRICS_ID_SYSTEM` 補上（`entry_update_core` 只准改 lyrics 條目，畫面靠 `lyrics-core-updated` 事件更新）。都對不上才走 AI：`LYRICS_ID_SYSTEM` 一定搜尋（`forceSearch`），查出歌名原文、演唱者、中文歌名與來源（`title_source`，規則同作品名稱）→ 後端 `lyrics_get` 向 LRCLIB（lrclib.net，免 key，UA 帶 App 名稱與 repo）取歌詞：`/api/get`（歌名＋演唱者）→ `/api/search`（歌名＋演唱者）→ `/api/search`（只用歌名），`music::pick` 只採用歌名對得上的結果；有演唱者時演唱者也要對得上（`artist_matches`；避免〈花〉拿到別人的同名歌），只有一邊日文名、一邊英文名且候選只有一位演唱者時例外，AI 另給 `artist_alts`（官方英文名）一起查；連不上 LRCLIB 時明說連不上、不記負快取，只有同步歌詞時去掉時間標記；先試 AI 給的原名，沒有再把 `alt_titles`、日文字形與原文同時查（照順序取第一個有結果的），都沒有就顯示「LRCLIB 沒有收錄」。避免羅馬拼音歌詞（使用者 2026-12-15 規格，實例〈怪獣の花唄〉：LRCLIB 排前面的 #1408236 與 /api/get 回的都是羅馬拼音，日文版排在後面）：`music::classify` 判定歌詞的文字系統（ja／mixed／romaji／other），門檻用 LRCLIB 實際資料校準（11 首歌約 200 筆）：日文＝假名至少 10 個、假名占「假名＋漢字」至少 20%（排除中文翻譯），且含假名或漢字的行占一半以上、或假名占所有字母（假名＋漢字＋英文字母）15% 以上（英文多的 Bling-Bang-Bang-Born 是 71%／26%、SPECIALZ 66%／34%，照樣算日文）；日文裡整行羅馬拼音的行占 15% 以上＝mixed（日文與羅馬拼音並列，拿掉羅馬拼音行後採用）；不是日文時英文字有 60% 以上拆得成日文音節（`romaji_word`）＝romaji（實測 83%，英文翻譯 26～34%）。`to_lyrics` 的 plain 與 synced 分開判定，用是日文的那個（plain 優先，`synced` 只在同步歌詞是日文時為 true）；都不是日文時依序試 mixed 拿掉羅馬拼音行、`lyricsfile`（YAML 字串，只取最上層 `lines:` 的 `- text:`，解析不了當沒有）救援。`pick`／`quick_pick` 以文字系統分層（原本就是日文 > mixed／lyricsfile 救回 > 不採用，權重高於歌名、演唱者、同步歌詞），所有候選判定完才選；`lyrics()` 的 /api/get 只有原本就是日文才直接回傳，否則繼續搜尋。只找到羅馬拼音／英文版時回傳 `script` ≠ ja、plain 空白的那筆，前端不採用、繼續走 iTunes／AI 查原名，最後顯示「只有羅馬拼音版本，找不到日文原文歌詞…所以不顯示」（寧缺勿錯，不做羅馬拼音版顯示）。plainLyrics 夾著時間標記或 [ti:…] 標籤時也拿掉（`strip_lrc` 只拿掉括號內有冒號的標籤，[Chorus] 保留）。舊快取：`LyricsCard` 打開時先用 `lyrics_script` 檢查存著的歌詞（`fixRomajiEntry`），不是日文就重查 LRCLIB，找到日文版就換掉 lines 與 `lrclib_id`、清掉舊翻譯與整理（`dropJob`、`dropNotes`）重新翻譯，找不到只顯示說明與「重新查詢」。回歸測試在 `music.rs` 的 tests（fixture，不打 API），畫面驗證 `uitest/v89.mjs`。外接搜尋（`ai.rs`）的第一輪查詢並行（`join_all`），直接搜尋模式有結果就不再開內建搜尋補查；DuckDuckGo 3 秒逾時就換下一個來源。進度提示：載入卡片顯示「步驟 1/3：正在上網查…／正在網路搜尋：…」「步驟 2/3：正在從 LRCLIB 取得歌詞」與超過 3 秒的「已等待 N 秒」（所有查詢都有），歌詞卡翻譯中顯示「步驟 3/3：已翻 X / Y 行・預估還要約 N 秒」進度條與秒數（`LyricsProgressBar`、`lyricsProgress`，秒數從工作開始算，離開再回來不歸零）。條目 kind = "lyrics"（不在 `Core` 聯集裡，各處用 `(kind as string) === "lyrics"` 判斷）、key＝`歌|LRCLIB 編號`，別名加「歌|」。讀音與分詞（使用者 2026-12-15 規格）：後端 `morph.rs` 用 mecab_rs（純 Rust 的 MeCab，BSD-3）＋內附 IPADIC（壓縮 2.1 MB，App 啟動時在背景展開到 app cache 的 `mecab/`，約 13.9 MB、首次約 1.2～1.4 秒，之後約 10 ms 開啟；數詞讀音見下方切詞），`morph_tokenize` 逐行回傳 `{t,r,l,p,f,m}`（f 活用說明、m 合併前的形態素）；辭典展開或開啟失敗時回傳 null，前端改用 `fallbackRuby` 逐詞補標，歌詞照常顯示。選這個方案的實測：安裝檔增加約 2.4 MB（CI：x64 4.6→6.9 MB、ARM64 4.2→6.5 MB），第一次啟動後資料夾多約 15 MB，46 行自編歌詞讀音整行正確 45/46（辭典最長比對只有 16/46）。所以打開歌詞卡就先顯示整首原文與振假名，AI 只翻中文。詳細內容是 JSON Lines：逐行翻譯（`LYRICS_LINES_SYSTEM`）只翻不重複的行（`canonIndex`／`resolveLines`，重複的行共用譯文與對照），每批 16 行（`BATCH`）、只附前後 2 行上下文（`CONTEXT`，要翻的行標 *），每行只輸出 `{"type":"line","i","zh"}`，本機讀音不對的特殊念法（星→すたー）才附 `yomi:[{t,r}]` 覆寫；歌唱讀音（使用者 2026-12-20 要求，例：私→あたし、運命→さだめ）：提示詞要求 AI 確定這首歌這樣唱（官方標音、当て字）才在那行加 yomi，不猜；程式只採用原文裡真的有的寫法與純假名念法。使用者也能改：點振假名（或小卡的「改讀音」）在該行下方打開 `YomiEditor`，預設「整首歌的這個詞都這樣念」，可只改這一行，存成 `{"type":"uyomi","t","r","ln?"}`（ln＝該行原文、空白正規化，重複的副歌一起套，歌詞換版本對不上就不套；r 空字串＝還原；`saveUserYomi`，翻譯中走 EXTRA，重試翻譯時以資料庫的 uyomi 為準；`editedYomi` 記這次開 App 後改的，因為完成的翻譯工作留的是舊內容）。套用順序 AI yomi → 整首的 uyomi → 單行的 uyomi（`rowTokens` 的 `user` 參數），和本機讀音不同時 `SentenceToken.yomi` 標 ai／user：振假名 AI 藍（`--kun`）、使用者綠（`--ok`），小卡寫「這首歌念「あたし」」；指定讀音逐字對不上時 `Ja forced` 整詞標。PDF、羅馬拼音、文法收藏例句、整理說明的 terms 都用 `rowTokens` 的讀音，所以一致。回歸 `npm run check:json`（uyomi 解析）；最多同時 4 批（`PARALLEL`），遇到速率限制（429）或伺服器忙降低並行數、等 2、4、8 秒重試最多 3 次；每批上限 `min(lyrics 上限, 行數×120+1500)`。翻譯預設用速度型模型（設定 › AI 模型「歌詞翻譯模型」`lyricsModel`：`fast` 自動挑使用順序裡名稱像 flash／mini／haiku／lite 的模型（`FAST_MODEL`、`lyricsPrefer`），或指定模型、或照使用順序；`streamAI` 的 `prefer` 先試它、失敗照使用順序備援）。逐詞對照不在翻譯時產生：每行有「對照」鈕（`.ly-align-btn`），按了才用 `LYRICS_ALIGN_SYSTEM`（JSON `{"zh":[...]}`，用 `highlightRange` 檢查每段真的在譯文裡）存成 `{"type":"align","i","map":[{t,zh}]}`，重複的行共用；舊條目 line 裡的 tokens 照舊用。每批完成就存成 partial，中斷後重試只補沒翻的部分。譯文錯位（使用者 2026-12-16 反映：「あたりまえにある奇跡を／決して忘れはしないように」兩行都翻成「為了絕不忘記」，日文和中文語序相反時 AI 把下一行的意思搬到上一行）：提示詞要求每行只翻自己那行、不同的行不能給一樣的譯文；程式 `misplacedLines` 找相鄰兩行原文不同、譯文（去掉空白標點）一樣的行，每輪當成沒翻的行重翻，送出時附「上次譯文和相鄰的行一模一樣」的提醒，最多兩輪，仍一樣就接受；翻完存檔時加 `<!--dupchecked-->` 標記，舊條目沒有標記又有錯位的行，`isLyricsComplete` 回 false，打開時自動重翻那幾行一次（`uitest/v94.mjs`）。逐行翻譯完成歌詞卡就算完成（可匯出 PDF；翻譯工作 `runJob` 用 quiet，完成時不另外跳通知）。英文感嘆詞（使用者 2026-12-15 notes 修復規格）：Oh／Ohh／Ah／Yeah／Wow／La la la／Na na na 這類照原文保留、不翻；整行只有感嘆詞（`isInterjectionLine`）時不送翻，譯文直接是原文；和有意思的英文或日文混在同一行（「Ohh, I love you」）只保留感嘆詞、其餘照常翻（提示詞規則）；感嘆詞的詞（`isInterjectionWord`）在 `rowTokens` 設成不可點、沒有讀音與振假名。
    - 整理（使用者 2026-12-15 notes 修復規格，`src/lib/lyricsNotes.ts`）：原本翻譯完才用主力模型一次寫完寓意、單字、文法（送整首歌詞含重複＋譯文約 3,600 tokens、上限 8000、沒有逾時，翻譯工作要等它寫完才算完成，PDF 也要等文法），是「卡住」的原因。現在拆成四個獨立的小請求：寓意 summary（`LYRICS_SUMMARY_SYSTEM`，最多 300 字）、學習重點 points（3～5 條）、重點單字 vocab（5～8 個）、文法 grammar（5～8 個，可收藏，例句存那一行歌詞）；輸入只有不重複、非感嘆詞的行「原文 → 中文」（`notesInput`）；每段一個 JSON 物件（`shape` 檢查並截項目數），上限 `min(detail 上限, 1500／1500／3000／3000)`；用歌詞翻譯模型（`lyricsPrefer`）。翻譯完成時 `startNotes` 開始，歌詞卡打開時也會補沒有的段落；同時最多 2 個請求（`NOTE_PARALLEL`，全 App 共用，依寓意→重點→單字→文法排隊，使用者 2026-12-15 補充）；每段 60 秒逾時（`NOTE_TIMEOUT`），逾時、429、伺服器忙等 2、4 秒自動重試，最多 2 次，之後顯示失敗與「重試這段」（`retryNote`，只重跑那段）。每段好了就存進詳細內容（`patchDetail` 依詞條排隊、每次讀最新內容；`replaceSection` 同段只留一份）並顯示，畫面標「排隊中／生成中（第 N 次嘗試）」。快取綁歌詞版本：每段存 `v`＝歌名、演唱者、每行原文與譯文的 FNV-1a 雜湊（`lyricsVersion`），版本對不上的不顯示、重新產生（舊條目沒有 v 當作同一版）；寫入前再讀一次詞條，版本變了（重新翻譯）或已被新一輪（`gen`，重新整理／版本變更時遞增並取消舊請求）取代就丟掉結果，版本變了另外照新版本重做。整理區上方有「重新整理」（`refreshNotes`，四段重跑）。離開歌詞卡照樣跑，結束時沒人在看就送 `bg-job` 通知完成或哪幾段失敗。用時記在 `lyrics_notes`（四段都成功的整輪）與各段 label `lyrics_summary`／`lyrics_points`／`lyrics_vocab`／`lyrics_grammar`，設定 › AI 用量的歌詞列顯示平均。輸出上限用設定 › AI 用量的「歌詞翻譯」（`lyrics`，預設 16000）。Beta（使用者 2026-12-15 要求，正式版再進版號）：搜尋模式選單與膠囊的「歌詞」後面有橘色 Beta 小膠囊（`SEARCH_MODES` 的 `badge`、`DropOption.badge`、`.beta-badge`），歌詞卡標籤列有「Beta」標籤（`.tag.beta`）。版面：歌名（振假名）、演唱、收錄專輯、中文歌名＋來源標籤；「聽這首歌」；每句日文（可點單字開小卡，`TokenLine` 的 `hover`／`onHover`）在上、中文在下，句與句之間留寬行距，段落之間再空；滑鼠停在有對應的詞上時，該詞與譯文的對應片段都標底色（`highlightRange`，找不到就不標）；tokens 串起來和原文不同時改顯示原文、不可點。卡片右上有收藏（收進「歌詞」頁）與「匯出 PDF」（不做分享圖片，歌詞有版權）。
    - 匯出 PDF（使用者 2026-12-15 要求，逐行翻譯完成就能按）：先開選項視窗（`PdfDialog`，使用者 2026-12-15 notes 修復規格）：外觀亮色／暗色、歌詞的振假名、羅馬拼音、中文翻譯，整理的寓意、學習重點、重點單字、重點文法，選擇記在 localStorage `lyricsPdfOpts`；勾選的整理段落還沒好（沒有內容或正在重新產生）時列出，選「等待完成後輸出」（等生成中的段落結束，失敗的略過）或「略過未完成的段落」；沒勾的段落整段不印。視窗左邊是勾選區，右邊是第一頁的即時預覽（使用者 2026-12-16 要求，`PdfPreview`：把 `LyricsPrint` 以 A4 寬（210mm＝793.7px）加 `.preview` 畫在畫面上再縮小成 300px 寬，隨勾選與深淺色即時更新），預覽下方寫「第 1 / n 頁」；頁數由 `paginate` 模擬分頁（不可拆開的區塊放不下就整塊換頁、標題跟著下一塊；每頁上下各留 0.5in 安全空間，使用者 2026-12-16 要求。Chromium 自己換頁時區塊會壓進下方留白，所以匯出時版面先以 `.measure` 放在畫面外照 A4 寬排好，用同一個 `paginate` 算出換頁位置，在那些區塊加 `break-before: page`，預覽和實際 PDF 換頁一致），第一頁之後的內容用紙張底色蓋掉；`uitest/v95.mjs` 比對預覽頁數和實際列印的 PDF 頁數。列印用的 `.lp-*` 樣式移到 `@media print` 外面，列印與預覽共用。振假名與羅馬拼音只影響歌詞行；羅馬拼音（`lineRomaji`）只用已有的假名讀音在本機轉換、不呼叫 AI，行裡有日文詞沒有可靠讀音（空白或不是全假名）就整行不給，英文照原文、沒有日文的行不給；促音（使用者 2026-12-15 反映，〈だって僕は〉實例「samuka ta」「da kke」，規則在 `src/lib/lineRomaji.ts`，回歸案例在 `check:furigana`）：先把整行組成詞的假名串再逐詞轉，讀音以っ結尾的詞和下一個日文詞合併（寒かっ|た→samukatta、だっ|た→datta，中間只有空白也接；遇標點、英文、行尾或下一個是助詞は／へ／を就不接），讀音以っ開頭的詞接回前一個詞（だ|っけ→dakke），單獨的助動詞「う」接回前一個詞（話そ|う→hanasou）；原文有っ／ッ而讀音沒有的詞視為讀音不可靠、整行不給。`romajiRaw` 的っ後面接子音才重複子音，行尾或接母音、な／ま／ら／わ／や行、ん的喉塞音一律寫成撇號（あっ→a'）；`romaji()` 以空格分詞時也照同樣規則合併促音。句距（使用者 2026-12-15 要求加大）：PDF `.lp-pair` 間距 16pt、段落 `.lp-stanza` 34pt；App 內 `.ly-row` 間 16px、段落 `.ly-gap` 32px。前端把列印專用版面 `LyricsPrint` 用 portal 放進 body、`<html>` 加 `print-lyrics`（暗色再加 `print-dark`），`@media print` 只印這一塊；紙張邊界是 0（後端 PrintToPdf 邊界 0、`@page { margin: 0 }`），每頁留白用 `.lyrics-print` 的 padding＋`box-decoration-break: clone`，所以暗色整頁含四周都是深色；每組「日文＋中文」是 `.lp-pair`（`break-inside: avoid`），標題列 `break-after: avoid`，寓意每段、每個單字與文法各自不拆頁，避免日文和翻譯被切到不同頁。後端 `lyrics_pdf_save`（`pdf.rs`）用 WebView2 的 `ICoreWebView2_7::PrintToPdf`（A4、紙張邊界 0、印背景、不印頁首頁尾）存到「下載」（同名加 (2)…，和分享圖片共用 `download_path`），完成後可「打開資料夾」。驗證：`uitest/v77.mjs` 用 64 行歌詞產生多頁 PDF，`pdftotext` 逐頁確認每組都在同一頁。
    - 試聽：iTunes Search API（`music_preview`，country=JP，歌名與演唱者都要對得上）的 30 秒試聽：只串流不存檔、標示「試聽由 iTunes 提供（provided courtesy of iTunes）」並附 Apple Music 連結（Apple 的規定）；另有「在 Spotify 搜尋」用系統瀏覽器開（Spotify 嵌入要 Premium 才放完整版，不做）。CSP 的 media-src 加 `https://*.itunes.apple.com https://*.mzstatic.com`、img-src 加 `https://*.mzstatic.com`。
    - 跟著 YouTube 影片看歌詞（使用者 2026-12-25 要求，互動參考 MARUMARU，不抓它的歌詞或時間；`components/LyricsPlayer.tsx`、`lib/lyricsSync.ts`、後端 `ytplayer.rs`＋`ytplayer.html`，回歸 `npm run check:sync`）：使用者按「在 YouTube 找影片」（系統瀏覽器），把網址貼回來（`youTubeId`），影片代碼與時間調整存在 core 的 `video {id, offset}`；改核心一律用 `patchCore`（排隊、讀最新內容再改）。影片固定（sticky）在歌詞上方，標出正在唱的行並自動捲動（可關；使用者自己捲動後 5 秒內、開著小卡或改讀音時不捲）；每行「從這句開始播放」「重複這句」，播放器旁上一句／下一句（間奏與沒時間的行跳過）；時間可提早／延後 0.5 秒，或唱第一句時按「第一句是現在」。
      - 時間軸：第一次放影片時才用 `lyrics_timelines` 查（原本那筆＋同歌名、同演唱者、長度差 5 秒內的同步歌詞），`alignTimes` 照順序對到每一行，對得上七成以上才採用，存成 core 的 `times`（和 lines 同長度的 [開始, 結束]）；換歌詞版本時清掉。沒有時間軸就只播放、不跟隨。
      - 錯誤 153：YouTube 要求用 HTTP Referer 表明身分。播放器（官方 IFrame Player API）放在另一個來源的外框頁，主畫面只嵌外框頁並用 postMessage 溝通：Windows 用自訂通訊協定 `http://zakoyt.localhost`，另在 `youtube.com/embed/` 的請求加 `Referer: https://<identifier>/`（YouTube 對 WebView2 的規定），收到 153 時改用網頁原本的來源再試一次；Linux 的自訂通訊協定不送 Referer，改用 127.0.0.1 的小伺服器。不要把 YouTube 的 script 直接放進主畫面（那裡能呼叫後端指令）。
      - 版面（使用者 2026-12-25 反映第一版太醜後重做）：一塊 `--panel-2` 圓角播放區（`.ly-deck`），左影片、右控制；主次分明：珊瑚色大圓鈕播放／暫停，兩側上一句／下一句，下面一列小工具（重複、捲動、時間、更多）。少用的收進小視窗 `Pop`：時間微調在「時間」（長度差 8 秒以上又沒調過時顯示小圓點），在 YouTube 開啟、換影片、移除在「更多」；小視窗一律往播放區下方開，不碰影片。進度條 `.ly-track` 每一段是一句歌詞、空白是間奏，點一段就從那句播。正在唱的句子用 `--accent-ink`、播放中其他句退成 `--muted`，不用底色塊；每句的按鈕滑過、正在唱或重複中才顯示。寬度 960px 以下改成影片在上、控制在下，640px 以下小工具只留圖示。貼網址用膠囊輸入框，貼上有效網址就直接使用。試聽是一列（自製播放鈕，不用瀏覽器原生 audio 控制）。
      - YouTube 規定（Required Minimum Functionality、Developer Policies）：播放器至少 200×200、前面不能疊任何東西、不能背景播放、不能只放聲音、不能擋廣告。所以控制鈕都在影片外；影片捲出一半、換頁、視窗縮到最小就暫停；彈窗或問ZAKO先生視窗擋到時暫停並收起影片；不自動播放。新增浮在畫面上的元件時，要加進 `COVERS`。和朗讀、試聽互斥（`claimPlayback`）。不開放嵌入（101／150）等錯誤說明原因，保留「在 YouTube 開啟」。
  - 人名・地名：日本的人名、地名，kind = "word"，tags「人名」或「地名」，詞性如「人名（姓）」「地名」；`name_readings` 列其他讀法（讀音下方「其他讀法」膠囊，點了朗讀）；說明框寫由來、字義、分布或所在地，沒把握先搜尋。條目 key 與別名加「名|」，不和一般單字條目互蓋；不做讀音與漢字對齊檢查（特殊讀法多）。詳細內容不給形態變化、近反義詞。

### 4.2 說明文字
一句簡短說明：單字或整句都丟進來就好，AI 會自己判斷怎麼展示。

### 4.3 依歷史紀錄推薦
- 標題「依你的查詢紀錄推薦」，依查詢紀錄與生字本推薦尚未查過的新單字。不要寫死範例。
- 已有推薦時不主動更新：只有按「換一批」或重新開啟程式（且紀錄有變動）才重新產生。
- 圓角膠囊按鈕，只顯示單字本身；不要做成卡片，不要塞讀音、意思、等級或理由。
- 「換一批」可重新挑選。
- 沒有紀錄時只顯示簡短說明。點按鈕直接查。

### 4.4 最近查過
- 每列：詞或句子、讀音或簡短意思、類型標籤（單字／句子）、收藏愛心。點列開啟完整卡片。同一個詞只有一份。

## 5. 單字卡排版（由上到下，不要調換）

1. 「返回首頁」按鈕。
2. 標籤列：紅色 JLPT 標籤（如「JLPT N5」）；中→日時顯示「中 → 日」；「網路流行用法」或「作品名稱」標籤。
3. 操作按鈕：收藏、朗讀、複製、分享，橫排在右上、和標籤列同一行（40px 圓鈕，`.side-actions.over` 絕對定位，標籤列右側留空），不遮住單字；不要直排，直排會撐高標題區、讓核心意思上方空白過多（使用者 2026-12-13 反映）。句型卡相同。
3.1 輸入的日文寫錯時（錯字、活用錯），AI 改查正確的詞並給 `input_correction`，核心意思下方顯示「輸入可能有誤，已改查正確的詞」提醒。提醒只在這次顯示，不存進條目，錯的寫法也不存成別名。
4. 單字本體：振假名在漢字正上方，約主字 44%、最小 8px；與漢字距離適中；單字整體略往下，讓上方標籤與下方重音列的留白對稱；字級依長度在 44px～20px 間自動縮放，長作品名最多兩行。
5. 重音列：小字平假名＋重音線（片假名詞與作品名也轉成平假名顯示；單字與作品名一定要有重音線，句子不用）。重音優先用重音辭典：Kanjium 的 accents（`src-tauri/data/accents.tsv`、`accent.rs`，Uros O.，CC BY-SA 4.0，底稿 EDICT；關於頁有標示），詞與讀音都對上才採用，依詞性不同時（「(副)1,(形動)0」）照詞性挑；`api.ts` 讀取單字條目時（`withDictAccent`）一律以辭典覆寫 AI 的重音，舊條目也適用，朗讀也用這個重音。辭典查不到才用 AI 給的重音並標「（未經查證）」；AI 也沒給時先請 VOICEVOX（OpenJTalk）推定，引擎沒開再用外來語規則（倒數第三拍，遇特殊拍前移），並標「（推定）」。類型名稱（平板型、頭高型…）一律由重音核位置與拍數計算，和線條一致。假名同一基線，高音上線、低音下線、轉折處垂直線，線不佔版面高度；字距稍寬；旁邊顯示「平板型・一段動詞（他動詞）」這類說明；長讀音在拍與拍之間換行，不拆開「頭高型」。
6. 核心意思：整寬大字，依長度縮放。
7. 特殊背景說明框（網路流行用法／作品名稱時）。說明框負責背景事實（開發商、譯名、類型、來源社群）；下方說明文字只寫語言面（構詞、簡稱、用法），不重複說明框內容。程式也會濾掉說明文字中與說明框字組重疊六成以上的句子（`dropRepeated`）。
8. 詳細內容依序串流（版面參考 Muse 版）：說明文字（緊接在核心意思下，不加標題）、「形態變化」表格（`forms`：只有動詞、い形容詞、な形容詞，以及可加する的名詞（詞性寫「名詞・サ變動詞（する）」，列「〜する」的形態）；名詞等不活用的詞（`conjugable()` 依詞性判斷）不生成、不顯示，舊條目也不補（使用者 2026-12-12 要求）；動詞列原形、ます形、て形、た形、ない形、なかった形、可能形、意向形，い形容詞列原形、です形、否定、過去、過去否定、て形、副詞形，な形容詞列語幹＋だ、です形、修飾名詞、否定、過去、過去否定、て形、副詞形；每列形態名、日文（振假名）、中文用途、朗讀；表格下方提示其他形態可問ZAKO先生，點了開右下角視窗並在輸入框填入「「詞」的被動形、使役形和條件形怎麼變化？」（只填入、不送出，游標在最後）；其他詞性給空陣列、不顯示）、漢字拆解卡（大字漢字＋紅色「音讀」藍色「訓讀」＋意思＋朗讀）、例句卡（振假名、羅馬拼音、中文、圓形朗讀鈕；AI 給例句分詞 `tokens`，每個詞可點開和句子卡相同的小單字卡，舊條目沒有 tokens 就不能點，清除快取後重新生成即可）、近義詞與反義詞分成兩組卡片（詞、振假名、羅馬拼音、語感差異，點卡片查該詞）、「延伸詞彙」卡片（`related`：不屬於近反義詞的相關詞，例如同字族衍生詞、同主題詞、作品的類型用語或簡稱；點卡片查該詞。詞卡用 `wordOf` 取詞：AI 把詞放在別的欄位（ja、term、name…）也讀得到，只有讀音時顯示讀音；英文名稱（supercell、nagi）照原文顯示、不標振假名與羅馬拼音，使用者 2026-12-16 反映沒有日文詞時留下一塊空白）、常見搭配膠囊（振假名＋中文，點了朗讀；AI 換了欄位名稱也能讀到日文，只有讀音時顯示讀音，沒有日文的項目不顯示，見 `normalizeCollocations`）。例句與常見搭配都必須用到詞條本身（動詞可活用；作品名要整個名稱出現在句子裡），不能把詞拆開另外造句或硬湊：提示詞這樣要求，程式也用 `usesHeadword` 過濾沒用到詞條的項目，全被濾掉就整段不顯示；作品名、專有名詞與沒有固定搭配的詞，常見搭配給空陣列。舊條目沒有 `related` 時，打開會只補這一段、「學習小提醒」色塊。卡片底部不放「問ZAKO先生」按鈕（使用者 2026-12-12 要求移除），一律用右下角浮動按鈕。
9. 右下角固定一顆圓形浮動按鈕（打開詞條時，按鈕上方跳出ZAKO先生的隨機問候泡泡（`GREETINGS`，符合 persona），約 5 秒淡出；滑鼠移上去暫停、點泡泡打開對話、可按 × 關閉；一分鐘冷卻；設定 › ZAKO先生 › 打招呼可關）（ZAKO先生頭像），水平位置在詞條卡右邊界與捲軸左邊界（捲動容器內側）的中點（`useFabPlacement`；中點放不下整顆按鈕時退回預設的右下角；詞條卡會被換掉（歌詞卡由骨架換成內容），所以每次量都重新找 `.result .card`，用 MutationObserver 偵測換卡，不能沿用掛載時那張，否則量到脫離畫面的舊卡、按鈕跑到頁面中間，使用者 2026-12-16 反映，`uitest/v90.mjs`）；內容往下捲超過一定距離時，浮動按鈕正上方出現同中軸的圓形「回到頂端」按鈕（箭頭圖示）。點了展開即時詢問視窗，不離開詞條；送出時自動帶入目前詞條的核心與已生成的詳細內容（`entryContext`）。視窗空白時顯示「試試這樣問」範例清單（`AskSamples`：直排、等寬、左對齊、前面有小圖示；範例依單字／句型／句子／作品名稱不同，見 `askSamples`），說明文字收在標題旁的 i 圖示裡；點了填進輸入框可修改再送出。問ZAKO先生頁的空白狀態也一樣（大頭像下方放通用範例）。同一個詞條的對話存成一段（`entry_id`），下次打開接著聊，也會出現在問ZAKO先生頁的對話紀錄。句子卡也有。

## 6. 句子卡排版（由上到下）

1. 「返回首頁」。
2. 標籤列：翻譯方向；特殊標籤。
3. 原文區（標示「原文」）：日文顯示振假名；羅馬拼音與「點單字看解釋」放在日文正下方；句子不整句標重音；每個詞可點開小單字卡；字級依長度縮放。
3.1 原文有文法錯誤時（日→中），原文下方顯示「原文可能有誤，建議改成」框：改正句（振假名、可朗讀）與錯誤說明（core 的 `correction`）。譯文翻原文想表達的意思；詳細內容的文法重點只講改正後的正確句型，收藏文法時例句存改正句。
4. 譯文區（標示「譯文」）：整寬大字。中→日時原文是中文、譯文是可點的日文。
5. 帶文字的操作按鈕：「播放日文」「複製譯文」「問ZAKO先生」。
6. 特殊背景說明框。
7. 另一種說法（獨立區塊）。
8. 逐段拆解：對齊的分隔列，每列「原文片段｜中文意思｜簡短說明」。
9. 文法重點：句型標籤＋說明。
10. 語感提醒。

## 6.1 句型卡（kind = "grammar"）

版面和單字卡一致（`GrammarCard`）：返回首頁；標籤列（紅色 JLPT、「文法句型」）；右上收藏（存到文法頁）、朗讀、複製；句型本體（「〜」保留，漢字標振假名）；讀音（平假名）與「接續」說明；核心意思；詳細內容依序串流：說明、接續與變化（依詞類的接續、套用例與中文、可朗讀）、例句（可點單字）、相近與相反的句型（點了開該句型卡）、學習小提醒；最後「問ZAKO先生這個句型」與右下浮動按鈕。

- 條目 key＝`文法|句型`（〜／～／~ 統一成〜，`patternKey`），別名含輸入、句型本身與去掉〜的寫法，所以「～てもいい」「てもいい」回到同一條目。指定句型卡查時（`lookupCore(p, "grammar")`）只接受 grammar 條目；單字卡強制查時不會撞到句型條目。
- 紀錄與最近查過的類型標籤顯示「句型」，詞性篩選有「句型」。句型的收藏在文法頁，不進生字本：句型列的愛心收藏／取消收藏到「文法」（`toggleGrammarEntry`，和句型卡上的愛心相同）。

## 6.2 分享圖片（使用者 2026-12-13 要求）

- 單字卡、句型卡右上（複製之後）與句子卡右上（收藏旁）有分享按鈕（`components/Share.tsx` 的 `ShareButton`），打開「分享圖片」視窗：預覽、「完整／精簡」切換、「下載圖片」「複製圖片」、「分享到 X／Threads／Facebook」，支援 `navigator.share` 的環境多一顆「系統分享…」。
- 圖片版面 `ShareCard`：固定 1080px 寬，配色跟 App 目前的外觀（使用者 2026-12-13 要求；`.share-card.light`／`.dark` 自帶變數，跟隨系統時用當下實際深淺色，切換外觀時重新產生，PNG 背景取卡片底色）、頂端珊瑚色條；標籤、詞條（振假名）、重音列、核心意思；完整版再加說明框、最多 2 句例句（`usesHeadword` 過濾）、學習小提醒（句子卡是原文逐詞振假名、羅馬拼音、譯文、最多 3 個文法重點、語感提醒；句型卡是讀音、接續、例句、小提醒）；底部 LOGO、「ZAKO辞典」與公開 repo 網址。開視窗時重讀資料庫拿最新的詳細內容。
- 產生：版面放在畫面外的 `.share-holder`，等 450ms（辭典補標振假名、重音推定）後用 `html-to-image` 的 `toPng`（pixelRatio 2、`skipFonts`）轉成 2160px 寬的 PNG；CSP 不允許 fetch，所以 LOGO 先用 canvas 轉成 data URL。
- 下載：後端 `share_image_save` 收原始位元組（不經 JSON，檔名放 `x-name` 標頭並 URL 編碼），檢查 PNG 開頭，存到「下載」資料夾（找不到改「圖片」），同名加 (2)、(3)…，檔名去掉 Windows 不允許的字元、最多 60 字（`share_file_stem`），完成後可「打開資料夾」（`revealItemInDir`）。
- 社群：網頁發文頁不能由其他程式附上圖片，所以按「分享到」會先複製圖片（`navigator.clipboard.write` image/png），再用系統瀏覽器開發文頁（X、Threads 預填「「詞」：意思 #日文學習 #ZAKO辞典 公開 repo 網址」，Facebook 開首頁），提示按 Ctrl+V 貼上。LINE、Discord 等用「複製圖片」。

## 6.3 JLPT 模擬考（Beta）

- 導覽：側欄第 8 個分頁「模擬考」，排在「問ZAKO先生」之後，附橘色 `Beta` 小膠囊（窄視窗 `<=640px` 底部導覽隱藏 Beta 膠囊、緊湊、依文字長短分配寬度（「問ZAKO先生」不能被切掉），不水平溢出）。
- 等級與考科：支援 N5～N1 全等級與「文字・語彙」「文法」「讀解」「聽解」四大考科。四種模式：`full` 完整模擬考（38 題：語彙 12、文法 10、讀解 8、聽解 8；N5/N4 45 分、N3 50 分、N2/N1 55 分）、`section` 單科練習（8～12 題，12～15 分）、`quick` 快速測驗（12 題，15 分）、`mistakes` 錯題重練（直接讀本機 SQLite `exam_mistakes` 5～20 題立即開考）。
- 考場換題列（使用者 2026-12-25 要求）：`ExamRunner` 的 `nextStep` 決定右側按鈕：同科還有題目或後面還有考科（含排隊中、出題中、失敗）＝「下一題」；這科還在出題、下一題沒好＝停用的「下一題出題中…」；整份考卷最後一題＝「交卷」，一律先跳確認視窗（和「下一題」同位置，防連點誤交）；右方向鍵不會交卷。
- 作答流程規則（2026-12-25 排查）：右上、答題卡、換題列的「交卷」都先跳確認視窗（列出未作答題數、出題中與出題失敗的考科）。`onSubmit` 存檔失敗要 reject，`ExamRunner` 復原成可作答、顯示「交卷沒有成功」與「重新交卷」，並接回被停掉的出題。作答一律經 `patchAnswer` 從最新的 `answersRef` 往上改（聽解播完的回呼是舊的 render）。計時用實際經過時間（背景降速不少算；兩次跳動相隔超過 90 秒當成睡眠、不算），時間到就不能再改答案。看到哪一題記在 localStorage `examPos`（`examPos.ts`，以 id＋建立時間對應），續考與切換分頁回來停在原題。
- 出題來源與背景預產：後端 `jlpt.rs`（`jlpt_sample`、`jlpt_levels`）從內建 `data/jlpt.tsv`（8,039 詞）隨機抽種子詞彙給 AI；可勾選融入個人生字本／文法／錯題（約 30%）。各科獨立以 JSON Lines 逐題串流（`examGen.ts`、`examJobs.ts`），第一科開始即可進考場作答，其餘科目背景自動排隊預產並即時存進 SQLite；切頁不中斷，失敗科目保留已產題目並顯示 `GenFailure` 可單獨重試；重試規則和歌詞整理相同（`retriable`、最多自動重試 2 次、等 2／4 秒，期間顯示 `GenRetrying`），自動或手動重試都只補還沒出的題目（`remainingPlan`、`mergeExamParts`），已有題目的 id 與作答不變；正常結束但題數不足時自動補一次；題目用 `parseJsonLines` 容錯解析，一題都讀不到丟 `FormatError`，總評缺 summary 自動重問一次（回歸在 `check:json`）；背景完成／失敗／截斷時送出 `exam-job` 事件彈 `NoticeModal`。
- 聽解配音與播放（`tts.rs` 的 `tts_speakers`、`examAudio.ts`、`ExamAudioPlayer.tsx`）：VOICEVOX 啟動時查詢 `/speakers` 自動指派「旁白／男性／女性／男性 2／女性 2」聲線，未開時退回 Web Speech API（微調 pitch）。所有送 VOICEVOX 的文字必經 `resolveLineKana`＋`speechKana` 驗證無漢字，絕不把漢字丟給引擎。考中隱藏原文稿；實戰限播 1 次（開始出聲就算一次，中途停止、切題也算；合成或播放失敗、還沒出聲不算），練習不限重播且支援 `0.8x / 1.0x / 1.2x` 語速。
- 實戰與練習／振假名防雷（`ExamText.tsx`）：實戰倒數歸零自動交卷、交卷才看解析、N3～N1 不標振假名、N5/N4 僅對超出等級的非考點漢字標輔助讀音；練習不限時可暫停、可開「逐題即時對答案」、可開關非考點振假名。硬性防雷：`kanji_reading` 題型的 `【...】` 考點詞在任何模式皆絕不顯示 `<rt>`。
- 計分與 ZAKO先生總評（`examScoring.ts`、`EXAM_REVIEW_SYSTEM`）：`full` 模式套用官方 JLPT 180 分制與各科門檻（N1/N2/N3 三大項各 60、門檻 19、總分 100/90/95；N4/N5 120＋60、門檻 38/19、總分 90/80），明標「模擬換算分（非官方 IRT 計分）」；合格播放 `Confetti`。交卷後由 AI 生成結構化 JSON「ZAKO先生總評與補強建議」（套用 8.1 角色語氣，低分認真鼓勵），存入資料庫不重算。
- 檢討與資料聯動：逐題檢討使用 `TokenLine`（本機 `morph_tokenize`）可點字開小卡；每題附「問ZAKO先生這題」浮動對話（`ExamZakoPanel.tsx`，以 `chats.ref_key = "exam:<examId>:q:<qId>"` 透過 `chat_for_ref` 關聯續聊）；文法題可直接收藏到文法頁／開句型卡；聽解逐字稿支援逐句重聽；支援「分享成績圖片」（`ExamShare.tsx`，沿用 `ShareCard` 與 `share_image_save`）與「匯出考卷／解析 PDF」（`ExamPdf.tsx`，獨立 `html.print-exam`／`.exam-print` 與 `exam_pdf_save`，左勾選右第一頁即時預覽＋`paginate` 分頁）。
- 編號、改名、全卷題號與錯題出處：所有模擬考（含錯題重練）共用全域遞增流水號 `exams.seq`（計數器存於 `kv['exam_seq']`，格式化為 `#001`，單筆刪除不回收；清空全部模擬考紀錄時歸零）。`#001` 固定在標題最前，大廳考試紀錄與成績檢討頁皆支援點鉛筆行內編輯標題／備註（`exam_rename`，上限 80 字，不動 `updated_at`；`exam_save` 更新時不覆寫 `seq` 與 `title`）。全介面（考場、答題卡、逐題檢討、PDF 含只印錯題、問ZAKO先生這題）統一採 1-based 全卷連續題號 `Q1`～`QN`（保留考科與科內進度）。`exam_mistakes` 永久保留首次答錯的 `exam_seq`、`qno`（`ON CONFLICT` 重錯只累加次數與更新作答／狀態），開啟舊資料庫時自動補號與回補既有錯題；錯題本顯示 `#001 - Q14`（原考卷存在可點擊跳回檢討頁並捲動高亮，已刪除呈灰階不可點）並提供自訂 `Dropdown`「依考卷篩選」。分享圖、PDF 標題與匯出檔名同步帶上 `#001` 與最新標題。
- 出題與計分的防線（2026-12-25 排查，回歸 `npm run check:exam`，假後端、不打 API）：
  - 題目解析：正解讀不出來（漏寫、超出範圍、文字）整題不採用，不可以預設成第一個；選項去重後正解用文字對回來；★ 位置以題幹為準；讀解／文章文法找不到文章就不採用；題目與文章 id 帶考科字首（`scopedId`），避免各科撞號。被丟掉的題目由補題補回。
  - 存檔：背景出題只用 `exam_save_sections` 寫題目（只限進行中的考卷），不可以先讀再整筆 `exam_save`；`exam_save` 更新不到（已刪除）時不新增；考卷 id 不重用（`exam_last_id`），錯題出處與對話 `ref_key` 都靠它。重試失敗科目時其他科還在出題就排隊。
  - 錯題鍵：讀解、聽解、文章文法的題幹常常相同，鍵加內容雜湊（`examMistakes.ts` 的 `mistakeKey`，交卷時計算）；重練組卷用 `buildDrillSections`（題目與文章 id 重複時換新的）。
  - 聽解讀音以 AI 的 `reading` 為準，本機分詞只用來把助詞改念わ／え；分詞缺讀音的詞（2時、12月）不可以跳過不念。
  - 總評用 `runExamReview`（同一份考卷只跑一次、自己存檔），離開成績頁後不可以寫進畫面上的另一份考卷。
- 資料庫與設定：SQLite 新增 `exams` 與 `exam_mistakes` 表，`chats` 遷移加 `ref_key` 欄位；設定頁「AI 模型」新增「模擬考模型」（`examModel`，預設 `chain` 主力模型）、「AI 用量」新增「JLPT 模擬考」（`exam`，預設 16,000）、「資料」新增「模擬考紀錄與錯題本」（`ClearOptions.exams`）。

## 7. 句中小單字卡

句子卡原文、單字卡例句、文法頁例句、歌詞共用 `TokenLine`。點句中單字跳出小卡：單字、振假名、重音、詞性、簡短意思、朗讀；附「查看完整解釋」進入完整單字卡。點開的詞是活用形時（本機分詞的 lemma ≠ 原文），小卡顯示原形，下方一行「寒かった　原形 寒い・過去」（`SentenceToken.form`，`.mini-form`，使用者 2026-12-16 切詞規格）。歌詞的 AI 特殊念法 `yomi` 先整詞比對，合併過的詞再逐個形態素（`m`）比對（視えない的「視」→み，`localReading`）。點開先用本機資料顯示骨架（使用者 2026-12-15 規格 D，後端 `word_local`：讀音與詞性來自 `morph::word_pos`、重音來自 Kanjium、JLPT 來自 `jlpt.rs`（`data/jlpt.tsv`，open-anki-jlpt-decks MIT／tanos CC BY，8,039 詞）），下方「正在查中文意思…」，AI 的核心回來再換成完整內容；本機查不到就照原本流程。基礎助詞（は、が、を、に、へ、で、と、も、の、から、まで、より、か、ね、よ、な、や、だけ、しか、ばかり、って、けど、ながら，`TokenLine.tsx` 的 `PARTICLES`；使用者 2026-12-15 notes 修復規格；2026-12-16 使用者反映「くらい」點不開，再補くらい／ぐらい、ほど、など、なんて、さえ、こそ、ずつ、ので、のに、とか、なら、たり、し、ぞ、ぜ、わ、さ、かな、もん、でも、ても等；本機分詞標成助詞、但清單裡沒有的平假名助詞也可以點，小卡說明改指向問ZAKO先生）沒有 lemma 時也可以點（本機分詞的詞性要是助詞，`SentenceToken.pos`），立即開內建的精簡小卡 `ParticleCard`（助詞、「助詞」標籤、は／へ／を 的念法、一行用法、朗讀），不呼叫 AI、沒有「查看完整解釋」；一般單字小卡不變。分詞裡的空白原樣顯示（`Ja` 不把只有空白的片段清掉，英文歌詞的詞間空格才不會黏在一起）。小卡不要跟完整卡一樣大，不能遮到無法關閉。

## 8. 網路流行用法與作品名稱

- 粉絲圈／動漫／遊戲／VTuber 用語、作品名、遊戲名、歌名、角色名、標題式短句，必須另外說明，不能只給字面翻譯。
- 顯示標籤＋獨立說明框：來源社群或作品類型、特殊語感、與一般意思的差別、場合與注意事項；作品名有把握才補通行譯名與原作類型。
- 作品名稱的中文名稱（核心意思）只能用搜尋結果裡實際出現的名稱，照原樣（簡轉繁）；`title_source` 標來源：official 官方譯名、common 中文圈通稱、literal 直譯（查無中文名稱）。核心意思旁顯示「官方譯名／中文圈通稱／直譯」標籤；這次沒有真的搜尋（程式記錄 `searched`，不是 AI 自報）就顯示「未經查證」。只有 official 才能寫「中文版譯名」。
- 開啟網路搜尋時，核心回傳了作品名稱或網路流行用法標籤卻沒有搜尋，程式會要求 AI 先搜尋再重答一次（`lookupCore`）。舊條目核心不會被覆寫，要清除查詢紀錄後重查。
- 一般詞句不要硬加說明框。問ZAKO先生回答遇到這類詞句也要另外一段說明。
- 例：「推し」（網路流行用法，平板型）、「きみが死ぬまで恋をしたい」（作品名稱，百合漫畫）、「鳴潮」（作品名稱，遊戲，めいちょう）。

## 8.1 ZAKO先生的角色（persona，使用者 2026-12-12 確認）
- 銀髮、容易臉紅的少女，自稱「ZAKO先生」；帶點「ざぁこ♡」式小惡魔，愛逗人、嘴硬但照顧學生。繁中說話，偶爾夾 N5 程度日文口頭禪（ふふん、ほらね、えらいえらい），一則最多一兩個。
- 調侃不貶低、不刻薄；學生受挫時收起調皮認真鼓勵。個性只表現在語氣，不必每則都加開場或結尾；要加俏皮話時一句就好、和內容有關、意思完整，不用命令或責備口氣收尾（「別亂用」），不為收尾重複前面的重點（使用者 2026-12-12 反映結尾怪話後修正）。
- 講解要具體、初學者看得懂：用熟悉的說法（例：と＝前面一成立後面就一定發生），配例句；不用含糊或直譯自日文文法書的術語（「機械式的」），比較相近用法時講清楚何時用、何時不能用。
- 教學底線比角色重要：內容正確、沒把握就說或先查；糾錯清楚。只用在問ZAKO先生聊天（`ASSISTANT_SYSTEM`），單字卡與句子卡維持中性。

## 9. 載入與串流

- 背景生成（使用者 2026-12-15 規格 E，`src/lib/jobs.ts`）：詳細內容（`detail:<id>`）與歌詞翻譯（`lyrics:<id>`，quiet：完成不通知，接著跑的整理另外通知，見 4.1 歌詞）是模組層級的工作（`runJob`），元件用 `useJob` 訂閱；離開詞條不取消，回來接著顯示，等待秒數用工作開始的時間（`t0`）不歸零。工作結束時沒有人在看就送 `bg-job` 事件，App 跳出「背景生成完成／中斷」提示（可「打開」）；被截斷時不管有沒有在看都跳提示（「繼續生成」＝`retryJob`、「前往設定」）。清除資料時 `clearJobs` 停掉全部。
- 提示視窗（使用者 2026-12-15 規格 F，`components/Notice.tsx`）：截斷、背景生成結果、新版本、更新失敗、下載更新進度都用同一種彈窗（App 的佇列，同一事件 id 只出現一次，`seen`）；視窗下方的截斷與更新提示列拿掉（VOICEVOX 引擎的狀態列保留）。彈窗不會中斷正在跑的生成。聊天被截斷時彈窗的「繼續生成」送 `chat-continue` 事件；詳細內容與歌詞由工作的 `bg-job` 處理，`ai-truncated` 不重複跳。下載更新中的彈窗不能點背景關掉（`sticky`）。語氣類別用 `notice-info`／`notice-warn`／`notice-ok`（不要用 `.info` 這類全域已有的類別名，`.info` 是 i 圖示的 inline-flex，v0.1.3 撞名讓彈窗變成橫排、標題被擠成一兩個字一行）。

- 【桌面版】後端直接轉送供應商的 SSE，是真正逐 token 串流，可以如實這樣說。
- 單字：第一階段取核心（單字、讀音、振假名、重音、JLPT、核心意思、特殊標籤）並預載發音；第二階段逐 token 串流詳細內容，未到的段落顯示骨架，正在寫的段落有打字圓點。
- 句子：第一階段譯文、振假名、羅馬拼音、另一種說法、可點單字；第二階段逐段拆解、文法重點、語感提醒。
- 中途失敗：已出現的內容保留（存成 partial），重試只從中斷的段落接著產生。
- 生成中斷的提示（使用者 2026-12-16 要求更明顯）：`Detail.tsx` 的 `GenFailure`（紅色警示框，`--danger`／`--danger-soft`，標題寫還有幾段／幾行沒完成，附「從中斷處重試」或「繼續生成」），放在內容停下來的地方（第一個沒產生的段落前，`withFailure`；歌詞放在「歌詞與翻譯」標題下、進度條旁），不放卡片最底下；沒產生的段落與沒翻的歌詞行顯示 `Missing`（紅色虛線框「這段還沒產生（生成中斷）」），不再顯示像在載入的骨架；整理的各段在逐行翻譯中斷時顯示「翻完才會整理」。`.error-box`、整理段落的失敗框也改成同樣的警示配色。
- 錯誤提示統一與格式容錯（使用者 2026-12-20 要求「生成錯誤只有歌詞才有明顯提示」「加強提示詞規範，避免收到格式錯誤」）：所有 AI 生成失敗都用 `GenFailure`（可自訂 title、note、retryLabel，`compact` 給段落用）；自動重試中用 `GenRetrying`（橘色 `--warn`／`--warn-soft`，寫「第 N 次沒有成功／回傳的格式不正確，X 秒後自動重試（第 n / 3 次）」與上次原因）。歌詞整理 `NoteState` 記 `lastError`、`retryAt`、`maxAttempts`，`retriable` 含格式錯誤與 high demand／unavailable／try again；`shape` 檢查各段必要欄位（points text、vocab word、grammar pattern），陣列放錯名稱也讀。詳細內容（`streamDetail`）串流正常結束卻漏段或段落解析不了時，自動只補那幾段一次（附「上一次缺少或格式錯誤」提示），仍缺就存 partial 並丟 `FormatError`。查詢核心 `askCore` 檢查必要欄位（`checkCore`），格式錯自動重問一次；首頁查詢失敗、推薦失敗、日文版失敗（`JA_FAILED` 記原因）、逐詞對照失敗都顯示原因與重試。解析端 `src/lib/jsonfix.ts`：`parseJsonObject`（圍欄、前後文字、多餘逗號、字串內換行、取最大物件，解析不了丟 `FormatError`）與 `parseJsonLines`（多行物件、行首「- 」、包成陣列或外層物件攤平、串流最後未完成物件），`parseDetail`／`parseLyrics` 共用；歌詞行號是字串也收。提示詞共用 `JSON_ONLY`，`DETAIL_RULES` 與 `LYRICS_LINES_SYSTEM` 寫明 JSON Lines 規範（每個 type 剛好一行、物件不換行、字串跳脫）。後端 `sse_error` 對串流中途 5xx／UNAVAILABLE 加「HTTP 5xx：」，`errmsg` 把 high demand／try again later 說明成對方忙（4xx 不加，維持改走外接搜尋的判斷）。回歸檢查：`npm run check:json`。
- 進度不跳過出錯的部分（使用者 2026-12-16 要求）：歌詞進度與「已完成」一律用 `untranslated`（只算完整、譯文非空白的行）；補翻一輪後仍有行沒翻（AI 漏掉、譯文空白）時 `streamLyrics` 存成 partial 並丟出錯誤（「有 N 行 AI 一直沒有翻出來（第…行）」），不存成完成；中斷時進度條停在實際翻好的行數、改警示色並寫「還有 N 行沒翻」（`LyricsProgressBar` 的 `failed`）。驗證 `uitest/v91.mjs`。
- 已查過且完整的條目直接顯示，不重新生成；只有核心的條目打開時接著補詳細。
- 首次查新詞仍受模型反應時間影響，不要承諾每次秒開。
- 問ZAKO先生回覆排版：短問題用幾段話回答，不硬套小標題；「## 小標題」比內文大一級、左側色條，下面的內容縮排對齊標題文字；整行只有粗體的行當小標題（h4）；條列前空兩格是第二層。提示詞要求口語、有個性，不用「確認的資訊」「需要更正或留意的地方」這類報告或客服用語，來源連結寫在句子裡、不另列 Sources。
- 問ZAKO先生：像一般 AI 聊天介面，左側是對話清單（窄視窗收進按鈕），可開新對話、單獨刪除（先確認）；清單上方有搜尋框（使用者 2026-12-13 要求，`lib/chatSearch.ts`：輸入時才用 `chat_all` 載入全部訊息，標題符合的排前面、其次是訊息內容，內容命中時顯示命中片段並標底色；比對去掉讀音標記、〖〗與 Markdown，簡繁、片假名與平假名視為相同）；每列可「重新命名」（鉛筆圖示，列內輸入框，Enter／離開欄位儲存、Esc 取消，`chat_rename` 只改標題、不動 `entry_id` 與排序時間；`chat_save` 更新時不再寫標題，所以存檔不會蓋掉改過的名稱，詞條的浮動對話改名後仍接著聊）；每列可「釘選」（圖釘圖示，使用者 2026-12-13 要求，`chats.pinned`，`chat_pin` 只改釘選、不動排序時間）：清單與搜尋結果都是釘選的在前（`ORDER BY pinned DESC, updated_at DESC`，搜尋時在標題組、內容組內各自釘選優先），標題前有實心圖釘，釘選區和其他對話之間有分隔線；對話全部存在本機 SQLite，設定頁可一次刪除全部。記得上下文、逐 token 輸出。打到一半的問題存在 localStorage，切換分頁不會清掉。輸入框外框內上面是整寬的文字區（預設一行，打字時往上長高），下面一列工具列：膠囊狀模型選單（`ModelPicker`，名稱太長就省略號）靠右、緊貼在送出鈕左邊；送出鈕是圓形紙飛機圖示（機頭指向正右方，以圖形墨跡重心在圓內置中，`uitest/v46.mjs` 量測；串流中變成停止圖示），浮動視窗與問ZAKO先生頁一致，文字區不會被選單或按鈕擠壓（浮動視窗與窄視窗也一樣）。頁面上方不顯示模型文字；模型選單，從「使用順序」挑這次優先用的模型（存在 `chatModel`），失敗時照使用順序備援，選單底部可到設定管理模型。回覆可以用標準 Markdown 表格（提示詞寫明：表頭、分隔線、每列前後有「|」、儲存格純文字），`Markdown.tsx` 解析成表格，串流中表格寫到一半也先顯示已有的列。連結 `[文字](網址)` 與裸網址顯示成可點的連結（網址的 %XX 解碼後顯示），點了用系統瀏覽器開啟（`plugin-opener`）；長網址、長字串自動換行，訊息區不水平溢出（表格在自己的框內捲動）。使用者訊息裡的日文有錯時，ZAKO先生先用「小糾正」一段指出並給正確說法，再回答。回覆裡的日文漢字也標振假名：AI 把回覆裡每一段日文（單字、句子、作品名、人名，含引號裡的）用〖〗包起來（使用者 2026-12-12 要求，避免中文被標、日文漏標），並在回覆最後一行附 `@@讀音@@[{"ja","reading"}…]`（`TERMS_MARK`，不顯示，串流中標記打到一半也先藏起來）。前端只在〖〗裡用 `annotate(..., { all: true })` 標振假名（純漢字詞也標，不受常用漢字表限制），〖〗外的中文一律不標，〖〗本身不顯示（`stripJaMarks`）。沒有〖〗的舊回覆只標含假名的詞，以及剛好是整個「」內容的純漢字詞（`wholeQuote`）。回覆的行高固定（`.md` line-height 2.35，振假名放在行距裡），有沒有振假名的行都一樣高。
- 對話存檔（`ChatView.tsx`）：同一段對話可能同時開在浮動視窗與聊天頁，所以存檔一律用 `serial` 排隊、先讀資料庫最新內容再用 `mergeTurn` 套上這一回合的變動，不直接拿畫面上的訊息蓋回去；存檔與刪除送 `chats-changed` 事件，其他畫面重新載入或清空；讀不到（已刪除）就不存。新對話存檔拿到 id 時不重建元件（`Assistant` 的 `view.n` 只在換對話時加一）。失敗用 `GenFailure` 顯示並可重試／接著寫。
- ZAKO先生回覆的朗讀與日文版（使用者 2026-12-12 要求）：每則回覆完成並存檔後，在背景請 AI 產生內容完全相同的日文版（`JA_VERSION_SYSTEM`，JSON：`ja` 日文全文 Markdown、`speech` 依句子切開的全假名朗讀稿（詞間空格，助詞は／へ由 `speechKana` 改念わ／え）、`terms` 讀音），存在該則訊息的 `ja` 欄位；`speech` 是口語講解稿（使用者 2026-12-13 要求「用自然語言說明回覆內容」）：ZAKO先生把回覆講給學生聽，先講結論再依序講重點，表格與條列改成口語（まず、つぎに…），連結只提一句不念網址，不加回覆沒有的資訊，和日文版同一次呼叫產生（SQLite chats.messages，不送回給 AI）。朗讀稿送引擎前經 `chatSpeechText` 整理（使用者 2026-12-12 要求，只影響朗讀、不影響顯示）：拿掉網址、Markdown 記號、括號引號、條列符號、♡〜等裝飾，合併連續標點，一兩個假名的感嘆（ええ、あ）後面的頓號刪掉；表格列（含「|」）的儲存格之間固定停頓、列尾加句號、分隔線不念，列舉的頓號保留（使用者 2026-12-12 反映表格念起來黏在一起）；提示詞要求表格每列單獨一句、儲存格用「、」隔開；助詞は／へ（含後面黏著標點、或黏在前一個詞尾的）改念わ／え（はは、へへ 除外）；提示詞也要求 speech 直接寫わ／え、少用標點。回覆下方有「朗讀」（`speakAll` 逐句用 VOICEVOX 合成播放、下一句先預先合成，再按一次停止；引擎沒開用內建語音）與「日本語／中文」切換（日文版整則標振假名）。還沒有日文版（舊對話或背景產生失敗）時，按了才產生。日文版準備中時「朗讀」「日本語」按鈕停用，旁邊顯示轉圈與「日文版準備中…」（使用者 2026-12-12 要求）；失敗顯示可重試。產生工作記在 ChatView 模組層級（`JA_JOBS`，key＝對話 id:序號），因為新對話第一次存檔後元件會重建，新元件也要看得到準備中狀態；完成時從資料庫讀最新對話再寫回 `ja`，避免蓋掉之後的新訊息。
- 日文版與朗讀開關（使用者 2026-12-13 要求）：設定 › ZAKO先生「日文版與朗讀」（`zakoJa`，預設關閉，`ZakoJaRow` 與首次導覽「朗讀」步驟共用，完成頁摘要列出）。關閉時回覆完成後不呼叫 `makeJa`，回覆下方整列「朗讀／日本語」與準備中提示都不顯示，已存的日文版也只顯示中文。
- ZAKO先生形象：使用者提供的待機動畫（`public/zako/idle.mp4`，從原片裁成臉部正方形 240px；`idle.jpg` 是第一格）。`Zako` 元件以圓形頭像顯示，一律只播待機動畫（使用者 2026-12-12 要求先拿掉思考、回答的效果）。用在浮動按鈕、即時詢問視窗標題、問ZAKO先生頁標題、空白時的大頭像，以及聊天頁每則回覆左側的小頭像（歷史訊息用靜態圖）。頭像都放在文字外側，不蓋到內容。之後使用者提供其他狀態素材再加。

## 10. 朗讀

- 【桌面版】使用 VOICEVOX ENGINE（`http://127.0.0.1:50021`，ずんだもん・セクシー，style_id 5，可在設定更改）。
- 【桌面版】安裝前先問（使用者 2026-12-12 改為詢問）：第一次開 App 時在首次導覽的「朗讀」步驟詢問（見 11.0.3）；導覽完成後仍沒問過且沒有引擎時，跳出對話框說明下載大小、安裝後佔用、安裝過程最多需要的空間與剩餘空間（`voicevox_install_info`，剩餘空間用 fs4），同意才下載；選「不用了」之後不再詢問（`voicevoxConsent`），可到「設定 › 朗讀」按「安裝」。本 App 下載的引擎可在設定「解除安裝」（先確認，關掉引擎後刪資料夾）；使用者自己裝的 VOICEVOX 不動。
- 【桌面版】引擎由 App 管理（不放進安裝檔）：開 App 時若 50021 已有引擎就沿用；否則找本 App 下載過的引擎（app data 的 `voicevox-engine/`）或 VOICEVOX 主程式內附的引擎（`%LOCALAPPDATA%\Programs\VOICEVOX\vv-engine\run.exe`）並以子程序啟動（無主控台視窗、不加 `--load_all_models`）；都沒有就從官方 GitHub Releases 下載最新 `voicevox_engine-windows-cpu-*.vvpp`（zip 格式，約 1.9 GB，根目錄有 `engine_manifest.json` 與 `run.exe`），解壓後啟動。關 App 時關掉自己啟動的引擎；Windows 用有名字的 Job Object（`enginejob.rs`），App 被強制關閉時系統也會關掉引擎，正式版與開發版各拿一個代號，另一版還開著就留給它用，最後一個關掉才結束。
- 引擎下載與啟動進度顯示在視窗最下方的狀態列（使用者要求放下方）；未就緒前先用 Windows 內建語音。
- 使用 VOICEVOX 時標示「發音：VOICEVOX:ずんだもん」。
- 助詞發音：朗讀前用 `speechKana()` 把助詞は／へ改成わ／え（句子與例句依分詞 lemma 為 null 判斷；沒分詞時只改以空格分開、單獨成詞的は／へ；單一個詞如「歯」不改），VOICEVOX 與內建語音都適用。
- 停頓（使用者 2026-12-13 反映例句念起來沒停頓）：分詞的標點讀音是空的，`speechKana` 改用原文的標點當停頓（標點分詞、黏在詞前後的標點都算）；「：；，・…」換成「、」，「。？！」保留，括號引號不念，連續停頓合併（`normPauses`、`tidyPauses`）。
- 句型的「〜」（～、~）朗讀時念「なになに」（使用者 2026-12-12 要求，`waveDash`，在 `speechKana` 與 `chatSpeechText` 裡處理，所有朗讀路徑都適用）：詞首或標點後、後面接假名的〜換成なになに，接在字後面的拉長音〜（だよ〜）拿掉；句型卡讀音沒寫〜時由 `patternReading` 依句型補上；含〜時不帶重音位置。畫面不變。
- 不把漢字丟給引擎猜讀音：一律用條目的平假名讀音合成，並用 AquesTalk 風格假名記法（`/accent_phrases?is_kana=true`）帶入重音位置。例：「鳴潮」送めいちょう，不能變成なしお；「推し」維持平板型。
- 同一時間只有一段聲音：`tts.ts` 的 `interrupt` 管理播放序號，`speak`、`speakAll`、`playClip` 開始時停掉前一段並通知它（`onDone`）；模擬考聽解自己管理播放，用 `claimPlayback`／`releasePlayback` 加入同一套規則。系統語音清單第一次查會是空的，一律用 `systemVoices()`。
- 分詞有詞缺讀音時，不能照分詞念（那個詞會消失）：用整句讀音，`alignParticles` 只從分詞找助詞は／へ；聽解也以 AI 的 `reading` 為準。重音記法裡的「ー」要換成前一拍的母音（`expand_long_vowels`），引擎的假名記法不認得「ー」。
- 音檔快取放在 app cache 的 `tts/voicevox-style{N}/`，換 style 自動換命名空間。
- 引擎連不到時改用 Windows 內建日文語音（Web Speech API），不能無聲。
- 官方沒有 Windows ARM64 版引擎；ARM 電腦用 Windows 內建 x64 模擬執行同一份引擎（較慢）。

## 11. 資料、去重與快取

- 單字條目 key = `辭書形|讀音`；句子 key = 日文原文。查詢字串、辭書形、讀音都存成別名，所以「入れる」「いれる」「放進去」會回到同一條目。
- 單字讀音要和漢字對得上（`readingFits`，每段漢字的讀音開頭合理）：新查詢對不上時請 AI 重答一次；舊條目對不上（例如「勉強」存成「きょう」）打開時刪掉重查，收藏狀態保留。
- 「對不上」的例外（2026-12-25 排查）：重音辭典有這個「詞＋讀音」（`accent_src = "dict"`）、AI 重新確認過（`reading_checked`）或詞裡夾英文字母時不重查，否則特殊讀法（美味しい、宇宙そら）每次打開都會刪掉重生成；常見特殊讀音補在 `furigana.ts` 的 `EXTRA_WORDS`。舊條目等新核心查好才刪。指定方向查的另存別名「中|」「日|」，同形詞（勉強）兩個方向各自命中。
- 核心一律經 `coreShape.ts` 的 `normalizeCore` 補成固定形狀（存檔前與讀出時）；例句、句子用 `alignTokens` 以原文為準補上分詞漏的字，`tokensCover` 不成立時朗讀改用整句讀音。
- 首頁查詢有編號（`searchSeq`）：回首頁、改查或打開別的詞條後，舊查詢的結果與錯誤不再顯示。卡片裡的近義詞、句型走同一個 `search()`。
- 核心欄位一旦存入不再被覆寫，避免重查時 JLPT 等級或核心意思變來變去。
- 同時重複送出同一查詢只會發一次 AI 請求。
- 詞條與對話的 id 只增不減（`store.rs` 的 `next_id`，用過的最大值記在 kv `entry_id_seq`／`chat_id_seq`，清除資料不歸零）：對話、文法出處與背景生成都用 id 指回詞條，重用會接錯。
- `entry_list` 不帶詳細內容（`detail` 一律 null），要用時再 `entry_get`；limit 小於 0＝全部。收藏變動由 `api.ts` 送 `favorites-changed`，各頁的愛心同步；按愛心時帶目標狀態（`to`），不要用「反轉」。
- 收藏或刪除後，推薦與紀錄同步更新。

## 11.0.4 啟動畫面（使用者 2026-12-13 要求）
- 開 App 時蓋住整個視窗的啟動畫面（`Splash.tsx`，z-index 在導覽之上）：LOGO＋「ZAKO辞典」橫向並排（LOGO 在左，使用者 2026-12-13 指定），下面逐字跳動的「LOADING...」。App 開啟時先查引擎狀態：已安裝或已在執行就等 `ensureEngine` 啟動完（`splashVoice`）；沒安裝（含背景下載中）不等。至少顯示 1.2 秒，最多等 15 秒（引擎太慢就照沒聲音的流程走，不卡住）。
- 轉場：LOADING 淡出，LOGO 與文字往上移，下方ZAKO先生頭像彈性放大出現；念「雑魚辞典」（使用者 2026-12-13 要求包進 App、沒裝引擎也能播）：語音是內建音檔 `public/voice/zako-jiten.wav`，由 CI「產生內建語音」（`.github/workflows/voice-clips.yml`，官方 VOICEVOX Docker 引擎、ずんだもん style 5，`scripts/gen-voice-clips.mjs`：送一般日文（不要用空格分詞，否則每個空格都會停頓、念起來一頓一頓），合成前比對 audio_query 的讀音，不符就讓 CI 失敗，重音句寫進 log 與 SOURCE.txt）合成後提交回分支，來源寫在 `public/voice/SOURCE.txt`；改台詞改腳本即可重產。LOADING 期間先 `preloadClip` 載入（最多 3 秒），載好才轉場，用 `playClip` 播放；載入失敗就不出聲。約 1.9 秒後整個淡出。深淺色跟主題；`prefers-reduced-motion` 時不做位移與跳動。
- WebView2 預設擋沒有使用者操作的自動播放，`tauri.conf.json` 視窗加 `additionalBrowserArgs`：保留 Tauri 預設的 `--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection`，再加 `--autoplay-policy=no-user-gesture-required`。

## 11.0.5 App 內更新（使用者 2026-12-13 選「一鍵下載安裝」）
- 後端 `updater.rs`（`tauri-plugin-updater`，關掉預設的 rustls、改 native-tls）：只有正式版（identifier `tw.su.zakojiten`）且 `src-tauri/updater.pub` 有公鑰時檢查；開發版回 `enabled: false` 與原因。來源 `https://github.com/Chien-JungSu/zako-jiten/releases/latest/download/latest.json`（只算已發佈的正式 Release），`requireSignedVersion` 防降版。指令 `update_check`／`update_install`（進度事件 `update-progress`、`update-downloaded`）；安裝前 `on_before_exit` 關掉自己啟動的 VOICEVOX 引擎（安裝檔接手後 App 直接結束，不經過 RunEvent::Exit）；NSIS 以 passive（/P /UPDATE /R）執行，不勾刪資料，裝好自動重開（Linux AppImage 由 `updater.rs` 換檔後 `request_restart`）。下載失敗時保留檢查結果讓「重試」可用；下載不限總時間、60 秒沒有資料就報錯。錯誤轉中文（404＝發佈頁還沒有 latest.json、簽章失敗、逾時、連不到）。
- 前端 `lib/updater.ts`：啟動畫面結束、導覽沒開時自動檢查（設定 `autoUpdate`，預設開，距上次 20 小時以上才查，`updateCheckedAt`）；自動檢查失敗不打擾。有新版時跳出提示視窗（見第 9 節）「ZAKO辞典有新版本 vX」＋「更新內容」（到設定頁）、「前往更新」、「稍後再說」（這一版不再提示，記在 localStorage `updateSkipped`，手動檢查照樣顯示）；下載中與安裝中是不能關的進度視窗，失敗時提示可重試。設定 › 更新：目前版本、檢查更新、新版本的更新內容（CHANGELOG 該版段落）與「下載並安裝」、自動檢查開關；開發版只顯示版本與「開發版不檢查更新」。只連 GitHub，不上傳資料。
- CI（公開 repo 的版本 tag）：用 Secret `TAURI_SIGNING_PRIVATE_KEY`（＋`_PASSWORD`）對 `zako-jiten-<版本>-<架構>-setup.exe` 執行 `tauri signer sign --app-version`，發布草稿時 `scripts/make-latest-json.mjs` 產生 `latest.json`（windows-x86_64／windows-aarch64，notes 取 CHANGELOG），同時寫 `release-notes.md`（同一段 CHANGELOG＋下載說明）當 Release 草稿的說明（`body_path`）。CHANGELOG 的版本段落是給正式版使用者看的：不寫開發版（DEV 標籤、dev 建置、私人 repo CI）相關的項目（使用者 2026-12-13 要求），Release 附未壓縮的安裝檔與 latest.json。沒有 Secret 或 updater.pub 是空的就讓建置失敗。金鑰設定見 RELEASING.md 第 7 節。

## 11.0.3 首次啟動導覽（使用者 2026-12-12 要求）
- 第一次開 App（`onboarded` 為 false）跳出多步驟導覽（`Onboarding.tsx`）：歡迎 → 朗讀（原本的 VOICEVOX 安裝詢問併進來，顯示空間，`VoicevoxSpace`；使用者 2026-12-13 要求移到歡迎頁之後，讓下載在背景進行）→ 外觀 → AI 供應商（`ProviderSection`，和設定頁共用）→ 使用順序（`ChainList`）→ 網路搜尋（開關＋Tavily key）→ 完成（各項狀態摘要）。
- VOICEVOX 背景下載（使用者 2026-12-13 要求）：按「安裝 VOICEVOX」後可直接下一步，其他步驟的底部左側顯示「VOICEVOX 背景安裝中：下載中 29%…」，裝好變「VOICEVOX 安裝完成」。下載裝好時（`engine.ts` 記 `justInstalled`）通知：視窗內不在導覽時出現綠色通知列（12 秒收起，可關），視窗不在前景時另外送 Windows 系統通知（`tauri-plugin-notification`，capability `notification:default`）。完成頁播一次「準備しました、よろしくお願いします！」（內建音檔 `public/voice/greeting.wav`，導覽開啟時就 `preloadClip`，不管有沒有裝 VOICEVOX 都會播），可「再聽一次」。上方是步驟列，下方「上一步／下一步」（使用者 2026-12-13 要求拿掉「稍後再設定」，只用各步的「略過」）。
- 每一步都能略過。會影響功能的步驟（AI、使用順序、網路搜尋關閉、朗讀）沒完成時按鈕變「略過」，按一次先顯示提示（`WARN`：說明哪些功能會無法使用或變差），按鈕變成「仍要略過」才前進；完成頁用警示圖示列出沒設定的項目。外觀可直接略過。
- 完成頁播放彩帶噴發特效（使用者 2026-12-13 要求，`Confetti.tsx`：全視窗 canvas、不擋滑鼠，左右下角兩門往上斜噴、分兩波，約 3.5 秒淡出；`prefers-reduced-motion: reduce` 時不播）。
- 底部按鈕（上一步、下一步／略過／仍要略過／開始使用）同尺寸（`.ob-foot .btn`：高 42、最小寬 112，使用者 2026-12-12 要求）。
- 按「開始使用」才記 `onboarded: true`；朗讀沒裝也沒同意時記成 `voicevoxConsent: "declined"`，之後不再另外詢問。導覽上線前已有設定的使用者視為已完成，不自動跳出。設定頁標題旁有「重新開啟導覽」（`open-onboarding` 事件）。
- 導覽開著時不顯示舊的 VOICEVOX 詢問視窗。

## 11.0.1 下拉選單
- 不用系統原生的 select／datalist（選單是直角、跟深色主題不搭）：一律用 `components/Dropdown.tsx` 的 `Dropdown`（選單）與 `ComboInput`（可輸入的下拉，例如模型名稱）。按鈕與展開的選單都是圓角，選中項目打勾，支援鍵盤上下鍵、Enter、Esc。`Dropdown` 的選單以按鈕的中軸置中對齊，超出視窗時往內收；`ComboInput` 的選單和輸入框左緣對齊。

- 鍵盤與彈窗（使用者 2026-12-25 全面排查後統一，`src/lib/modal.ts`）：`installModalKeys`（App 啟動時裝一次）看畫面上的 `aria-modal="true"`，自動處理焦點移入、Tab 只在彈窗內循環、關閉後焦點還原、Esc＝點最上層彈窗的背景、擋掉底下頁面的快捷鍵。新彈窗只要用 `.modal-back`（或 `.notice-backdrop`）＋`aria-modal`＋點背景關閉就好，不要自己掛 Esc；不能關的彈窗不要給背景關閉。浮動面板用 `useEscape`，整列可點的列用 `rowKeys`（Tab 可到、Enter 打開），下拉選單與句中小卡用 `useDismiss`。
- 換頁或打開另一個詞條時內容區從最上面開始，回到查辭典時還原原本的位置（`App.tsx`）。沒有 VOICEVOX、系統也沒有日文語音時按朗讀，`tts.ts` 送 `voice-missing`，視窗下方顯示說明與「前往設定」。
- 說明框標題與標籤的文字用 `--special-ink`（亮色加深），框線才用 `--special-line`。
- 單選的選項一律用下拉選單，不用整列撐滿的橫排分段按鈕（使用者 2026-12-25 要求：模擬考的等級／模式／科目／規則、語速、檢討篩選、PDF 與分享視窗、匯出格式、配色、供應商）：標籤在外面時用 `Dropdown` 的 `ariaLabel`＋`.pick-dd`（固定 240px、箭頭靠右）。只有切換內容的頁籤（考試紀錄／錯題本）保留 `.seg`。選單展開時按 Esc 只收選單，不關外層彈窗。

## 11.0 設定頁
- 依功能分成卡片：AI 模型（「供應商」下拉選單，分「API」「本機 CLI」兩組，圓點表示已設定 key 或找到 CLI，公司名用小字、不用全形括號；填 key、挑模型、新增模型；下面是使用順序）、網路搜尋（開關、備用搜尋順序、Tavily key）、朗讀（引擎狀態、安裝／啟動／解除安裝、聲音）、資料（匯出、清除）。每列左邊標籤、右邊控制項。說明文字不常駐，收在標籤後面的圓圈 i 圖示（`Info`），滑鼠停留或鍵盤聚焦才顯示；控制項下方只放狀態或錯誤訊息。窄視窗改成上下排列。

## 11.0.2 回報問題與建議（設定頁）
- 不架後端，用 GitHub Issues（`src/lib/feedback.ts` 的 `FEEDBACK`：正式版開公開 repo `zako-jiten`，開發版開私人 repo）。「回報問題」打開 `bug_report.yml` 表單並預填診斷資訊（`environment` 欄位）；「提供建議」打開 `feature_request.yml`。範本在 `.github/ISSUE_TEMPLATE/`。
- 診斷資訊（`diagnostics()`）：App 版本、系統與架構（`sys_info`）、使用順序裡的供應商類型、搜尋與 VOICEVOX 開關；不含 API key、對話內容或查詢紀錄。可「複製診斷資訊」。
- 除錯記錄：可開啟資料夾，或「複製除錯記錄」（最近 200 行，`debug_log_tail` 遮罩 key／token、email、使用者資料夾名稱）。App 不會自動上傳任何東西。

## 11.0.6 匯出資料（設定頁）
- 放在「資料」卡片最上方，與下方「清除快取／清除資料」共用 `data_sizes`（新增 `settings` 欄位）但各自獨立勾選；清除資料後會自動重算匯出區的筆數與大小。
- 支援四種格式（`src/lib/export.ts`，純函式、可用 `npm run check:export` 驗證）：
  - **完整備份（JSON）**：單檔 `ZAKO辞典-備份-YYYY-MM-DD.json`，含 `schemaVersion: 1`、`app`、`appVersion`、`exportedAt`、`includes` 與所選類別完整欄位（含 `aliases`、`in_history`、`favorite`、`settings` 等，供日後匯入還原；App 目前還沒有匯入功能）；模擬考寫成 `exams`（全部考卷：題目、作答、成績、總評，含進行中）、`examMistakes`（錯題本，含已掌握）、`examSeq`（全域流水號計數器，還原後才不會重用已刪除考卷的編號）；移除暫態的 `dict_accent`；歌詞一律保留逐句翻譯與整理；`settings` 不含系統認證管理員裡的 API key。
  - **CSV**：UTF-8 BOM＋CRLF，Windows Excel 開啟不亂碼；生字本與查詢紀錄採統一表頭（含 Kanjium 重音覆寫，勾選詳細內容時加附「例句」「學習小提醒」）；文法收藏獨立表頭。
  - **Markdown**：清單型各一檔（`生字本.md`、`查詢紀錄.md`、`文法收藏.md`，勾選詳細內容時完整展開形態變化表、漢字拆解、例句、近反義詞、延伸詞彙、常見搭配等），長篇型每篇獨立成檔（`歌詞/<歌名 - 演唱者>.md`、`對話/<標題>.md`；歌詞標註收藏狀態、展開重複副歌並保留與版本相符的四段整理；對話只輸出中文主文，移除 `@@讀音@@`、`〖〗`、`｛｜｝`，不含 `ja` 與 `context`）。
  - **Anki（TSV `.txt`）**：`#separator:tab`、`#html:true`、`#tags column:3`，正面不劇透讀音，背面含 `<ruby>` 振假名、重音、詞性、意思（及勾選詳細內容時的例句與小提醒），標籤含 `zako-jiten`、來源類別、`JLPT::...` 與條目標籤。
- 支援 7 項類別勾選（生字本、查詢紀錄、文法收藏、歌詞、對話紀錄、模擬考紀錄與錯題本（使用者 2026-12-22 要求，僅完整備份）、App 設定）；切換格式時保留原本勾選狀態，不支援的類別顯示停用與原因；下方提供「包含詞條的 AI 詳細內容」開關（預設開啟）。格式、勾選與開關記憶於 `localStorage` 的 `exportPrefs`（首次開啟預設 JSON 並全選有資料的類別；存著的選擇沒有後來新增的類別時，該類別預設勾選，備份才不會悄悄漏掉）。
- 存檔（`src-tauri/src/export.rs`、`data_export_snapshot`、`data_export_save`）：沿用 `download_dir` 直接存進「下載」（同名加 `(2)`、`(3)`…）；單一檔案直存、多檔自動打包成 `.zip`（內含路徑清理、大小寫不敏感去重、避開 Windows 保留名稱與路徑穿越）；完成後顯示檔名、大小與「打開資料夾」。

## 11.1 清除資料（設定頁）
- 每個項目是自製的可勾選列（`.pick-item`，role="checkbox"，可用鍵盤切換；不用瀏覽器原生勾選框，使用者 2026-12-12 要求），列上顯示名稱、筆數與目前佔用的空間（`data_sizes`：SQLite 各項文字欄位的位元組數，朗讀音檔是 `tts/` 資料夾大小；詞條大小不含詳細內容，詳細內容算在快取，所以加總不重複），每組有小計，下方顯示全部合計與已選合計；刪除後重新計算。
- 合計旁顯示資料所在磁碟的可用空間（`data_sizes.free`，fs4，使用者 2026-12-13 要求）。
- 選好要刪的項目，按「刪除所選」後再確認一次（`data_clear`）。快取：AI 生成的詳細內容、推薦單字、朗讀音檔（詞條保留，之後打開重新生成）。資料：查詢紀錄（生字本、歌詞以外）、生字本、文法收藏、歌詞（使用者 2026-12-15 要求：所有歌詞條目，含逐句翻譯、整理與收藏，大小含詳細內容，所以「AI 生成的詳細內容」與查詢紀錄、生字本都不算歌詞，清那些也不動歌詞）、所有對話紀錄。清除後各頁重新載入、關掉目前開著的詞條。

## 11.2 從紀錄刪除
- 紀錄頁每列的刪除先在列內顯示「取消／刪除」確認，避免誤刪；刪除後首頁「最近查過」同步更新（`history-changed` 事件，不關掉開著的詞條）。
- 已收藏在生字本、或被文法頁用到（句型條目本身、收藏句型時的出處句子）的條目，只移出紀錄（`entries.in_history = 0`），不刪資料與詳細內容；確認文字顯示「收藏會保留，只從紀錄移除」。再次查詢或打開時回到紀錄。其他條目整筆刪除（`entry_history_remove`）。

## 12. 返回與導覽

- 單字卡、句子卡上方都有「返回首頁」；點了清掉結果與輸入。
- 導覽的「查辭典」隨時點都會回首頁（包括已在查辭典時再點一次）。
- 不清掉問ZAKO先生的對話與未送出的問題。
- 看詞條時在查詢框查新的詞：送出當下就關掉原詞條、顯示載入中（`search()` 先 `setEntry(null)`，使用者 2026-12-15 反映會停在原詞條）。

## 13. 今日複習（取代手機小工具）【桌面版，尚未實作】

原版的 iPhone 主畫面小工具在 Windows 上改為之後再做的「今日複習」：系統匣圖示或可釘選的小視窗，每天從生字本輪一個詞（生字本空時用最近查過的），顯示單字、重音讀音、詞性、意思、JLPT 標籤，點了打開詞典；淺色／深色跟系統。

## 14. 視覺與配色

- 外觀（使用者 2026-12-12 要求）：設定 › 外觀「跟隨系統／亮色／暗色」（`theme`，預設跟隨系統），只換配色不改版面。`lib/theme.ts` 的 `applyTheme` 設 `<html data-theme="light|dark">`、同步視窗標題列（`setTheme`，capability `core:window:allow-set-theme`），跟隨系統時用 matchMedia 即時跟著切換；選擇也記在 localStorage，`public/theme-init.js`（CSP 不允許行內 script）在 React 載入前先套用，避免閃色。CSS 暗色變數寫在 `:root[data-theme="dark"]`，沒有 data-theme 時才用 prefers-color-scheme。深色時文字要夠亮；亮色的小字對比至少 4.5:1：文字用的強調色用 `--accent-ink`（按鈕底色仍是 `--accent`），成功色用 `--ok`，振假名、muted、訓讀色在亮色加深。
- 捲軸統一用細圓角、跟主題配色的樣式（全域 `::-webkit-scrollbar`，無上下箭頭，所有可捲動區域含浮動對話框都套用；`color-scheme: light dark` 讓萬一沒套到的系統捲軸也跟著深淺色），保留捲動功能。不要對元素設 `scrollbar-width`／`scrollbar-color`，Chromium 會因此忽略自訂樣式。
- 形態變化表同一列的形態名、中文與朗讀鈕，對齊日文欄「振假名＋本體字」整塊的垂直中線（使用者 2026-12-12 指定；文字靠左；基線對齊會讓大字看起來偏上，不要用）：日文欄的 `ruby` 上方留出振假名高度（padding-top），`rt` 絕對定位在這塊空間裡（不撐寬字距），所有儲存格同樣的上下內距與行高，`vertical-align: middle`。驗證時用截圖量墨跡：日文欄取振假名頂到本體字底的中點，和其他欄字形墨跡中心比（`uitest/v49.mjs`，差 1px 內），不要只量 DOM 方框。聊天表格儲存格 `vertical-align: middle`。
- JLPT 標籤紅色；振假名與重音線用粉紅；查詢按鈕粉紅／珊瑚色；導覽選中狀態明顯。
- 標題、譯文、核心意思依長度自動縮放；重要操作用帶文字的按鈕。

## 15. 驗證清單

0. 查「〜てもいい」「てもいい」：句型卡，接續與變化、例句、相近句型可點；文法頁點列打開句型卡。
0.1 查「忘れる」：平板型（辭典），AI 給錯也會被辭典更正。
1. 查「入れる」：JLPT N5、振假名位置、平板型、朗讀正確；再用「いれる」「放進去」查回同一條目。
2. 查「約束」：標籤與振假名上下留白對稱。
3. 查「推し」：網路流行用法標籤與說明框，平板型。
4. 查「鳴潮」：作品名稱、めいちょう，朗讀不念なしお。
5. 查「きみが死ぬまで恋をしたい」：作品名稱說明，字級縮小、不超過兩行。
6. 一句中文、一句日文：正確判斷句子卡；可點單字開小卡，小卡可進完整解釋。
7. 新詞：核心先出現，詳細逐段串流；中斷後重試不丟已顯示內容。
8. 推薦：依紀錄產生、膠囊按鈕、換一批可用。
9. 返回首頁與導覽行為；問ZAKO先生紀錄不被清掉。
9.2 第一次開 App 沒有引擎時跳出 VOICEVOX 安裝詢問並顯示空間；選「不用了」後不再出現。浮動按鈕的對話帶入詞條內容並出現在對話清單；模型備援在第一個失敗時改用下一個。
9.1 生字本輸入「放」「めい」「ire」「鸣」都能篩到對應的詞；收藏句子的文法後文法頁出現，取消收藏後消失；單字卡例句可點單字開小卡。
10. 三家供應商各自能查詞與對話；切換供應商後立即生效。
11. 朗讀：VOICEVOX 開著時用ずんだもん，關掉時改用內建語音；全新電腦第一次開 App 會先詢問，同意後下載並啟動引擎，關 App 後引擎程序也結束。
12. 窄視窗：無水平溢出、無文字被切。
13. x64 與 ARM64 安裝檔都能安裝並啟動。

## 16. 不要做的事

- 不要把單字查詢與句子翻譯拆回兩個分頁；不要寫死推薦；不要把推薦做成卡片。
- 不要把漢字直接送 VOICEVOX。
- 不要讓重查產生不同等級、不同核心意思或重複紀錄。
- 不要等全部內容生成完才顯示第一畫面。
- 不要把 API key 存進設定檔、log 或前端 localStorage。
- 不要在沒把握時編造作品譯名、出處、JLPT 等級或網路用法來源。
- 不要只回報建置成功。

## 開發指令

- `npm install`、`npm run tauri dev`（Windows 需安裝 Rust、VS C++ Build Tools、WebView2）。
- 檢查：`npm run build`（含 tsc）、`cd src-tauri && cargo test --lib`。
