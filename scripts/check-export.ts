// 匯出格式器的回歸檢查：npm run check:export
import {
  buildExportPackage,
  categorySupported,
  cleanChatMarkdown,
  defaultExportPrefs,
  detailsApplicable,
  loadSavedExportPrefs,
  saveExportPrefs,
  type ExportCategory,
} from "../src/lib/export";
import type { DataSizes, ExportSnapshot } from "../src/lib/api";

let fails = 0;
function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) return;
  fails++;
  console.error(`FAIL ${name}${detail !== undefined ? `: ${JSON.stringify(detail)}` : ""}`);
}

function lyricsHash(title: string, artist: string, pairs: [string, string][]): string {
  const src = [title, artist, ...pairs.map(([l, z]) => `${l}\u0001${z}`)].join("\u0002");
  let h = 0x811c9dc5;
  for (let i = 0; i < src.length; i++) {
    h ^= src.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

const fullSel: Record<ExportCategory, boolean> = {
  favorites: true,
  history: true,
  grammar: true,
  lyrics: true,
  chats: true,
  exams: true,
  settings: true,
};

const now = new Date("2026-12-22T09:30:00Z");

const wordDetail = [
  JSON.stringify({ type: "explanation", text: "把東西放進某個容器裡。\n常用在日常動作。" }),
  JSON.stringify({
    type: "forms",
    items: [
      { form: "ます形", ja: "入れます", reading: "いれます", zh: "禮貌說法" },
      { form: "て形", ja: "入れて", reading: "いれて", zh: "連接 | 請求" },
    ],
  }),
  JSON.stringify({ type: "kanji", items: [{ char: "入", on: ["ニュウ"], kun: ["はいる", "いれる"], meaning: "進入、放入" }] }),
  JSON.stringify({
    type: "examples",
    items: [
      { ja: "コップに水を入れてください。", reading: "こっぷ に みず を いれて ください", zh: "請把「水」倒進杯子裡，好嗎？" },
      { ja: "今日は雨が降ります。", reading: "きょう は あめ が ふります", zh: "這句沒有用到詞條" },
    ],
  }),
  JSON.stringify({ type: "synonyms", items: [{ word: "加える", reading: "くわえる", note: "較偏向增加數量" }] }),
  JSON.stringify({ type: "antonyms", items: [{ word: "出す", reading: "だす", note: "相反動作：取出" }] }),
  JSON.stringify({ type: "related", items: [{ word: "出し入れ", reading: "だしいれ", note: "放入與取出" }] }),
  JSON.stringify({
    type: "collocations",
    items: [
      { ja: "お金を入れる", reading: "おかねをいれる", zh: "放進錢" },
      { ja: "本を読む", reading: "ほんをよむ", zh: "沒有用到詞條" },
    ],
  }),
  JSON.stringify({ type: "tip", text: "注意和自動詞「入る」區分。" }),
].join("\n");

const grammarDetail = [
  JSON.stringify({ type: "explanation", text: "表示許可。" }),
  JSON.stringify({ type: "formation", items: [{ form: "動詞て形", example: "食べてもいい", reading: "たべてもいい", zh: "可以吃" }] }),
  JSON.stringify({ type: "examples", items: [{ ja: "ここで写真を撮ってもいいですか。", reading: "ここ で しゃしん を とって も いい です か", zh: "可以在這裡拍照嗎？" }] }),
  JSON.stringify({ type: "similar", items: [{ pattern: "〜てはいけない", reading: "て は いけない", note: "相反：禁止" }] }),
  JSON.stringify({ type: "tip", text: "口語常說「〜てもいいよ」。" }),
].join("\n");

const sentenceDetail = [
  JSON.stringify({ type: "breakdown", items: [{ ja: "私は", reading: "わたしは", zh: "我", note: "主題助詞" }] }),
  JSON.stringify({ type: "grammar", items: [{ pattern: "〜を飲む", explain: "喝某物", jlpt: "N5" }] }),
  JSON.stringify({ type: "nuance", text: "標準禮貌句。" }),
].join("\n");

const lyricLines = ["夜明けを待つ", "", "星が降る", "夜明けを待つ"];
const lyricV = lyricsHash("星の歌", "supercell", [
  ["夜明けを待つ", "等待黎明"],
  ["", ""],
  ["星が降る", "繁星降落"],
  ["夜明けを待つ", "等待黎明"],
]);
const lyricsDetail = [
  JSON.stringify({ type: "line", i: 0, zh: "等待黎明" }),
  JSON.stringify({ type: "line", i: 2, zh: "繁星降落" }),
  JSON.stringify({ type: "summary", v: lyricV, text: "描寫等待黎明的希望。" }),
  JSON.stringify({ type: "points", v: lyricV, items: [{ text: "「待つ」表達期待。" }] }),
  JSON.stringify({ type: "vocab", v: lyricV, items: [{ word: "夜明け", reading: "よあけ", meaning: "黎明", jlpt: "N3", line: "夜明けを待つ", note: "常象徵新開始" }] }),
  JSON.stringify({ type: "grammar", v: lyricV, items: [{ pattern: "〜を待つ", explain: "等待某事", jlpt: "N5", line: "夜明けを待つ", zh: "等待黎明" }] }),
  JSON.stringify({ type: "summary", v: "stale123", text: "不應出現的舊版寓意" }),
].join("\n");

const snapshot: ExportSnapshot = {
  favorites: [
    {
      id: 1,
      key: "入れる|いれる",
      kind: "word",
      title: "入れる",
      summary: "放入，裝入",
      core: {
        kind: "word",
        direction: "日→中",
        headword: "入れる",
        reading: "いれる",
        accent: 2,
        pos: "一段動詞（他動詞）",
        jlpt: "N5",
        meaning: "放入，\"裝入\"\n第二行",
        tags: ["常用詞"],
        special_note: null,
      },
      detail: wordDetail,
      favorite: true,
      in_history: false,
      created_at: Date.UTC(2026, 11, 20, 10, 0),
      last_viewed: Date.UTC(2026, 11, 21, 10, 0),
      aliases: ["いれる", "放進去"],
      dict_accent: 0,
    },
  ],
  history: [
    {
      id: 2,
      key: "文法|〜てもいい",
      kind: "grammar",
      title: "〜てもいい",
      summary: "可以……",
      core: {
        kind: "grammar",
        direction: "日→中",
        pattern: "〜てもいい",
        reading: "て も いい",
        jlpt: "N5",
        meaning: "可以……",
        connection: "動詞て形＋もいい",
        tags: [],
        special_note: null,
      },
      detail: grammarDetail,
      favorite: false,
      in_history: true,
      created_at: Date.UTC(2026, 11, 20, 11, 0),
      last_viewed: Date.UTC(2026, 11, 21, 11, 0),
      aliases: ["てもいい"],
    },
    {
      id: 3,
      key: "私は水を飲む",
      kind: "sentence",
      title: "私は水を飲む",
      summary: "我喝水",
      core: {
        kind: "sentence",
        direction: "日→中",
        japanese: "私は水を飲む",
        chinese: "我喝水",
        reading: "わたし は みず を のむ",
        romaji: "watashi wa mizu o nomu",
        alternative: "",
        tokens: [
          { text: "私", lemma: "私", reading: "わたし" },
          { text: "は", lemma: null, reading: "は" },
          { text: "水", lemma: "水", reading: "みず" },
          { text: "を", lemma: null, reading: "を" },
          { text: "飲む", lemma: "飲む", reading: "のむ" },
        ],
        correction: { corrected: "私はお水を飲みます", note: "更禮貌" },
        tags: ["日常"],
        special_note: null,
      },
      detail: sentenceDetail,
      favorite: false,
      in_history: true,
      created_at: Date.UTC(2026, 11, 20, 12, 0),
      last_viewed: Date.UTC(2026, 11, 21, 12, 0),
      aliases: [],
    },
  ],
  grammar: [
    {
      id: 10,
      key: "〜てはいけない",
      pattern: "〜てはいけない",
      explain: "不可以做某事",
      terms: [],
      example_ja: "ここで食べてはいけない。",
      example_reading: "ここ で たべて は いけない",
      example_zh: "不能在這裡吃。",
      example_tokens: [],
      jlpt: "N4",
      entry_id: 2,
      created_at: Date.UTC(2026, 11, 21, 13, 0),
    },
  ],
  lyrics: [
    {
      id: 20,
      key: "歌|42",
      kind: "lyrics",
      title: "星の歌",
      summary: "supercell",
      core: {
        kind: "lyrics",
        direction: "歌詞",
        title: "星の歌",
        artist: "supercell",
        album: "Today Is A Beautiful Day",
        title_zh: "星之歌",
        lrclib_id: 42,
        lines: lyricLines,
        tags: [],
        special_note: null,
      },
      detail: lyricsDetail,
      favorite: false,
      in_history: true,
      created_at: Date.UTC(2026, 11, 21, 14, 0),
      last_viewed: Date.UTC(2026, 11, 21, 15, 0),
      aliases: ["歌|星之歌"],
    },
  ],
  chats: [
    {
      id: 30,
      title: "關於水",
      context: "SECRET_CTX_SHOULD_NOT_APPEAR",
      entry_id: 1,
      pinned: true,
      created_at: Date.UTC(2026, 11, 21, 16, 0),
      updated_at: Date.UTC(2026, 11, 21, 17, 0),
      messages: [
        { role: "user", content: "請問〖水〗怎麼念？" },
        {
          role: "assistant",
          content: "念作〖水〗，記得好好｛勉強｜べんきょう｝！\n@@讀音@@[{\"ja\":\"水\",\"reading\":\"みず\"}]",
          ja: { text: "SECRET_JA_SHOULD_NOT_APPEAR", speech: ["みず"], terms: [] },
        },
      ],
    },
  ],
  exams: [
    { id: 7, seq: 3, level: "N4", mode: "quick", practice: false, instant_check: false, status: "completed", title: "週末練習", config: { level: "N4" }, data: { sections: [{ id: "vocab", questions: [{ id: "v1" }] }] }, answers: { v1: { choice: 2 } }, elapsed_sec: 300, score: { rate: 50 }, review: { summary: "再加油" }, created_at: 1, updated_at: 2, completed_at: 2 },
  ],
  exam_mistakes: [
    { id: 1, qkey: "N4|context|水", exam_id: 7, exam_seq: 3, qno: 1, level: "N4", section: "vocab", qtype: "context", question: { id: "v1" }, user_choice: 2, correct_choice: 0, mastered: true, wrong_count: 2, created_at: 1, updated_at: 2, exam_exists: true, exam_title: "週末練習" },
  ],
  exam_seq: 5,
  settings: { theme: "dark", autoUpdate: true },
};

// 1. Matrix & defaults
check("matrix json supports all", (Object.keys(fullSel) as ExportCategory[]).every((k) => categorySupported("json", k)));
check("matrix csv supports 3", categorySupported("csv", "favorites") && categorySupported("csv", "history") && categorySupported("csv", "grammar") && !categorySupported("csv", "lyrics") && !categorySupported("csv", "chats") && !categorySupported("csv", "settings"));
check("matrix anki supports 3", categorySupported("anki", "favorites") && categorySupported("anki", "history") && categorySupported("anki", "grammar") && !categorySupported("anki", "lyrics") && !categorySupported("anki", "chats") && !categorySupported("anki", "settings"));
check("matrix md supports 5", categorySupported("markdown", "lyrics") && categorySupported("markdown", "chats") && !categorySupported("markdown", "settings"));
check("detailsApplicable", detailsApplicable({ favorites: true }) && !detailsApplicable({ grammar: true, lyrics: true }));

const sizes: DataSizes = {
  details: { bytes: 100, count: 1 },
  reco: { bytes: 0, count: 0 },
  audio: { bytes: 0, count: 0 },
  history: { bytes: 20, count: 1 },
  favorites: { bytes: 0, count: 0 },
  grammar: { bytes: 15, count: 1 },
  lyrics: { bytes: 0, count: 0 },
  chats: { bytes: 30, count: 1 },
  exams: { bytes: 40, count: 2 },
  settings: { bytes: 12, count: 1 },
};
const defs = defaultExportPrefs(sizes);
check("default format json", defs.format === "json");
check("default includeDetails true", defs.includeDetails === true);
check("default selects non-empty", !defs.selection.favorites && defs.selection.history && defs.selection.grammar && !defs.selection.lyrics && defs.selection.chats && defs.selection.settings, defs.selection);

// 2. JSON export
const jsonPkg = buildExportPackage(snapshot, { format: "json", selection: fullSel, includeDetails: true }, { appVersion: "0.1.4", now });
check("json single file", jsonPkg.files.length === 1 && jsonPkg.single_ext === "json");
check("json filename", jsonPkg.single_name === "ZAKO辞典-備份-2026-12-22", jsonPkg.single_name);
const parsed = JSON.parse(jsonPkg.files[0].content);
check("json schemaVersion", parsed.schemaVersion === 1 && parsed.app === "zako-jiten" && parsed.appVersion === "0.1.4");
check("json includes", parsed.includes.details === true && parsed.includes.settings === true);
check("json strips dict_accent", !("dict_accent" in parsed.favorites[0]) && !("dict_accent" in parsed.history[0]));
check("json preserves in_history=false & aliases", parsed.favorites[0].in_history === false && parsed.favorites[0].aliases.length === 2);
check("exams json only", categorySupported("json", "exams") && !(["csv", "markdown", "anki"] as const).some((f) => categorySupported(f, "exams")));
check("json keeps exams, answers, review", parsed.includes.exams === true && parsed.exams[0].seq === 3 && parsed.exams[0].answers.v1.choice === 2 && parsed.exams[0].data.sections[0].questions.length === 1 && parsed.exams[0].review.summary === "再加油");
check("json keeps mistakes (mastered too) & seq counter", parsed.examMistakes[0].mastered === true && parsed.examMistakes[0].exam_seq === 3 && parsed.examMistakes[0].qno === 1 && parsed.examSeq === 5);
check("json without exams omits them", (() => {
  const o = JSON.parse(buildExportPackage(snapshot, { format: "json", selection: { ...fullSel, exams: false }, includeDetails: true }, { appVersion: "0.1.4", now }).files[0].content);
  return o.includes.exams === false && !("exams" in o) && !("examMistakes" in o) && !("examSeq" in o);
})());
check("old saved prefs default the new category on", (() => {
  const { exams: _drop, ...old } = { ...fullSel, chats: false };
  (globalThis as any).localStorage = { getItem: () => JSON.stringify({ format: "json", selection: old, includeDetails: true }) };
  const p = loadSavedExportPrefs();
  delete (globalThis as any).localStorage;
  return p?.selection.exams === true && p.selection.chats === false;
})());
// 沒有資料而沒勾的類別不能記成「不要」，之後有資料時才不會漏備份；有資料、使用者自己取消的照舊
check("empty categories are not remembered as deselected", (() => {
  let raw = "";
  (globalThis as any).localStorage = { getItem: () => raw, setItem: (_: string, v: string) => (raw = v) };
  saveExportPrefs({ ...defaultExportPrefs(sizes), selection: { ...defaultExportPrefs(sizes).selection, history: false } }, sizes);
  const p = loadSavedExportPrefs();
  delete (globalThis as any).localStorage;
  return p?.selection.favorites === true && p.selection.lyrics === true && p.selection.history === false && p.selection.chats === true;
})());
check("json keeps settings", parsed.settings?.theme === "dark");
check("json keeps lyrics detail even when includeDetails=false", (() => {
  const p = buildExportPackage(snapshot, { format: "json", selection: fullSel, includeDetails: false }, { appVersion: "0.1.4", now });
  const o = JSON.parse(p.files[0].content);
  return o.includes.details === false && String(o.lyrics[0].detail ?? "").includes("等待黎明");
})());

// 3. CSV export
const csvPkg = buildExportPackage(snapshot, { format: "csv", selection: fullSel, includeDetails: true }, { appVersion: "0.1.4", now });
check("csv 3 files (unsupported ignored)", csvPkg.files.length === 3 && csvPkg.files.map((f) => f.path).join(",") === "生字本.csv,查詢紀錄.csv,文法收藏.csv", csvPkg.files.map((f) => f.path));
const favCsv = csvPkg.files[0].content;
check("csv BOM", favCsv.startsWith("\uFEFF"));
check("csv CRLF", favCsv.includes("\r\n"));
check("csv quoting", favCsv.includes('"放入，""裝入""\n第二行"'), favCsv);
check("csv dict_accent overrides core.accent", favCsv.includes("0（平板型）"), favCsv);
check("csv detail columns included", favCsv.includes(",例句,學習小提醒\r\n") && favCsv.includes("コップに水を入れてください。") && !favCsv.includes("今日は雨が降ります。"));

const csvNoDet = buildExportPackage(snapshot, { format: "csv", selection: { ...fullSel, history: false, grammar: false }, includeDetails: false }, { appVersion: "0.1.4", now });
check("csv single file name", csvNoDet.files.length === 1 && csvNoDet.single_ext === "csv" && csvNoDet.single_name === "ZAKO辞典-生字本-2026-12-22");
check("csv detail columns omitted", !csvNoDet.files[0].content.includes("學習小提醒"));

// 4. Anki export
const ankiPkg = buildExportPackage(snapshot, { format: "anki", selection: fullSel, includeDetails: true }, { appVersion: "0.1.4", now });
check("anki 3 files", ankiPkg.files.length === 3 && ankiPkg.single_ext === "txt");
const favAnki = ankiPkg.files[0].content;
check("anki headers", favAnki.startsWith("#separator:tab\n#html:true\n#tags column:3\n"));
const ankiDataLines = favAnki.trimEnd().split("\n").slice(3);
check("anki 1 row", ankiDataLines.length === 1);
const cols = ankiDataLines[0].split("\t");
check("anki 3 columns", cols.length === 3, cols.length);
check("anki front no spoiler", cols[0] === "<div>入れる</div>", cols[0]);
check("anki back has ruby & dict accent & filtered example", cols[1].includes("<ruby>入<rt>い</rt></ruby>れる") && cols[1].includes("0（平板型）") && cols[1].includes("コップに") && !cols[1].includes("今日は雨が降ります。"), cols[1]);
check("anki tags", cols[2].includes("zako-jiten") && cols[2].includes("生字本") && cols[2].includes("單字") && cols[2].includes("JLPT::N5") && cols[2].includes("常用詞"), cols[2]);
check("anki selection object not mutated", fullSel.lyrics === true && fullSel.settings === true);

// 5. Markdown export
const mdPkg = buildExportPackage(snapshot, { format: "markdown", selection: fullSel, includeDetails: true }, { appVersion: "0.1.4", now });
check("md 5 files", mdPkg.files.length === 5, mdPkg.files.map((f) => f.path));
const favMd = mdPkg.files.find((f) => f.path === "生字本.md")!.content;
check("md word expands all sections", [
  "### 說明",
  "### 形態變化",
  "| て形 | 入れて | いれて | 連接 \\| 請求 |",
  "### 漢字拆解",
  "### 例句",
  "### 近義詞",
  "### 反義詞",
  "### 延伸詞彙",
  "### 常見搭配",
  "### 學習小提醒",
].every((s) => favMd.includes(s)), favMd);
check("md word filters bogus example & collocation", !favMd.includes("今日は雨が降ります。") && !favMd.includes("本を読む"));

const lyrMd = mdPkg.files.find((f) => f.path === "歌詞/星の歌 - supercell.md")!.content;
check("md lyrics favorite=false & chorus resolved & stanza sep", lyrMd.includes("收藏：否") && lyrMd.includes("等待黎明") && lyrMd.split("等待黎明").length >= 3 && lyrMd.includes("\n---\n"), lyrMd);
check("md lyrics renders 4 version-matched notes only", lyrMd.includes("## 整首歌的寓意") && lyrMd.includes("## 學習重點") && lyrMd.includes("## 重點單字") && lyrMd.includes("## 文法") && !lyrMd.includes("不應出現的舊版寓意"), lyrMd);

const chatMd = mdPkg.files.find((f) => f.path === "對話/關於水.md")!.content;
check("md chat pinned & zh-only cleaned", chatMd.includes("釘選：是") && chatMd.includes("念作水，記得好好勉強！") && !chatMd.includes("@@讀音@@") && !chatMd.includes("〖") && !chatMd.includes("｛") && !chatMd.includes("SECRET_CTX_SHOULD_NOT_APPEAR") && !chatMd.includes("SECRET_JA_SHOULD_NOT_APPEAR"), chatMd);
check("cleanChatMarkdown strips truncated marker", cleanChatMarkdown("你好@@讀") === "你好");

// 6. Single song md naming & empty errors
const singleSong = buildExportPackage(snapshot, { format: "markdown", selection: { favorites: false, history: false, grammar: false, lyrics: true, chats: false, exams: false, settings: false }, includeDetails: false }, { appVersion: "0.1.4", now });
check("single song md name", singleSong.files.length === 1 && singleSong.single_ext === "md" && singleSong.single_name === "ZAKO辞典-歌詞-星の歌 - supercell-2026-12-22", singleSong.single_name);

let threwEmpty = false;
try {
  buildExportPackage({ favorites: [], history: [], grammar: [], lyrics: [], chats: [], exams: [], exam_mistakes: [], exam_seq: 0, settings: null }, { format: "json", selection: fullSel, includeDetails: true }, { appVersion: "0.1.4", now });
} catch {
  threwEmpty = true;
}
check("empty data throws", threwEmpty);

// 回歸：排成好幾行的詳細內容、說明裡的日文漢字、單獨讀音「は」、核心損壞的條目
{
  const base = snapshot.favorites[0];
  const school = {
    ...base,
    title: "学校",
    core: { ...base.core, headword: "学校", reading: "がっこう", meaning: "学校", special_note: null },
    detail: [
      '```json',
      JSON.stringify({ type: "explanation", text: "日文寫成「学校」，中文说法一樣。" }, null, 2),
      JSON.stringify({ type: "tip", text: "和「会社」不同。", terms: [{ ja: "会社", reading: "かいしゃ" }] }, null, 2),
      '```',
    ].join("\n"),
  };
  const tooth = { ...base, title: "歯", core: { ...base.core, headword: "歯", reading: "は", meaning: "牙齒" }, detail: null };
  const broken = { ...base, title: "壊れた", core: null };
  const lyr = { ...snapshot.lyrics[0], detail: JSON.stringify({ type: "line", i: "0", zh: "等待黎明" }, null, 2) };
  const snap = { ...snapshot, favorites: [school, tooth, broken] as any, lyrics: [lyr, { ...lyr, title: "壊れた歌", core: null }] };
  const build = (format: "markdown" | "csv" | "anki") =>
    buildExportPackage(snap, { format, selection: fullSel, includeDetails: true }, { appVersion: "0.1.4", now });
  const md = build("markdown");
  const words = md.files.find((f) => f.path === "生字本.md")!.content;
  check("multi-line detail exported", words.includes("### 說明") && words.includes("### 學習小提醒"), words);
  check("japanese kanji kept in notes", words.includes("日文寫成「学校」") && words.includes("和「会社」不同"), words);
  check("chinese meaning still traditional", words.includes("**學校**"), words);
  check("multi-line lyrics exported", md.files.some((f) => f.path.startsWith("歌詞/") && f.content.includes("等待黎明")));
  check("broken core does not block export", words.includes("壊れた"));
  const csv = build("csv").files.find((f) => f.path === "生字本.csv")!.content;
  check("single は is a word, not a particle", csv.includes("歯,は,Ha,"), csv);
  check("anki survives broken core", build("anki").files.length > 0);
}

if (fails) {
  console.error(`${fails} check(s) failed`);
  process.exit(1);
}
console.log("check-export: all checks passed");
