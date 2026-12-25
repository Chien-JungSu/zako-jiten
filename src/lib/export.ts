// Pure data export formatters (no React, DOM, or Tauri runtime imports so Node tests run directly).
import { fallbackRuby, furigana, romaji, toHiragana, wordRomaji } from "./furigana";
import { accentName, morae, type RubyPart } from "./kana";
import { parseJsonLines } from "./jsonfix";
import { dropRepeated, toTrad } from "./zh";
import type { Chat, DataSizes, ExportEntry, ExportFile, ExportGrammar, ExportSaveRequest, ExportSnapshot } from "./api";
import type { Core, GrammarCore, Section, SentenceCore, WordCore } from "./lookup";
import type { LyricsAlign, LyricsCore, LyricsLine } from "./lyrics";

export type ExportFormat = "json" | "csv" | "markdown" | "anki";
export type ExportCategory = "favorites" | "history" | "grammar" | "lyrics" | "chats" | "exams" | "settings";

export interface ExportPrefs {
  format: ExportFormat;
  selection: Record<ExportCategory, boolean>;
  includeDetails: boolean;
}

export interface ExportMeta {
  appVersion: string;
  now?: Date;
}

export interface ExportPackage extends ExportSaveRequest {
  itemCount: number;
}

export const EXPORT_PREFS_KEY = "exportPrefs";

export const EXPORT_FORMATS: { id: ExportFormat; label: string; info: string }[] = [
  { id: "json", label: "完整備份 (JSON)", info: "保留完整欄位與格式版本號（schemaVersion: 1），供日後匯入還原用；不含 API key。" },
  { id: "csv", label: "CSV", info: "UTF-8 BOM 編碼，Windows Excel 與 Google Sheets 開啟不亂碼。" },
  { id: "markdown", label: "Markdown", info: "適合閱讀或匯入 Notion、Obsidian；清單各一檔，每首歌詞與每段對話各自獨立成檔。" },
  { id: "anki", label: "Anki", info: "3 欄 TSV（正面／背面／標籤）含 HTML 振假名，可直接匯入 Anki 牌組。" },
];

export const EXPORT_CATEGORIES: {
  key: ExportCategory;
  label: string;
  unit: string;
  formats: ExportFormat[];
  unsupportedReason?: string;
}[] = [
  { key: "favorites", label: "生字本", unit: "個詞", formats: ["json", "csv", "markdown", "anki"] },
  { key: "history", label: "查詢紀錄（生字本、歌詞以外）", unit: "筆", formats: ["json", "csv", "markdown", "anki"] },
  { key: "grammar", label: "文法收藏", unit: "個句型", formats: ["json", "csv", "markdown", "anki"] },
  {
    key: "lyrics",
    label: "歌詞（含翻譯與收藏）",
    unit: "首",
    formats: ["json", "markdown"],
    unsupportedReason: "僅支援 JSON／Markdown",
  },
  {
    key: "chats",
    label: "所有對話紀錄",
    unit: "段",
    formats: ["json", "markdown"],
    unsupportedReason: "僅支援 JSON／Markdown",
  },
  {
    key: "exams",
    label: "模擬考紀錄與錯題本",
    unit: "筆",
    formats: ["json"],
    unsupportedReason: "僅支援完整備份",
  },
  {
    key: "settings",
    label: "App 設定（不含 API key）",
    unit: "份",
    formats: ["json"],
    unsupportedReason: "僅支援完整備份",
  },
];

export function categorySupported(format: ExportFormat, key: ExportCategory): boolean {
  return EXPORT_CATEGORIES.some((c) => c.key === key && c.formats.includes(format));
}

export function detailsApplicable(selection: Partial<Record<ExportCategory, boolean>>): boolean {
  return Boolean(selection.favorites || selection.history);
}

const VALID_FORMATS = new Set<ExportFormat>(["json", "csv", "markdown", "anki"]);

export function emptySelection(): Record<ExportCategory, boolean> {
  return { favorites: false, history: false, grammar: false, lyrics: false, chats: false, exams: false, settings: false };
}

export function defaultExportPrefs(sizes?: DataSizes | null): ExportPrefs {
  const selection = emptySelection();
  for (const c of EXPORT_CATEGORIES) {
    const z = sizes?.[c.key];
    selection[c.key] = (z?.count ?? 0) > 0 || (z?.bytes ?? 0) > 0;
  }
  return { format: "json", selection, includeDetails: true };
}

export function loadSavedExportPrefs(): ExportPrefs | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(EXPORT_PREFS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const format: ExportFormat = VALID_FORMATS.has(parsed.format) ? parsed.format : "json";
    const selection = emptySelection();
    if (parsed.selection && typeof parsed.selection === "object") {
      // 舊版存的選擇沒有後來新增的類別：預設勾選，備份才不會悄悄漏掉
      for (const c of EXPORT_CATEGORIES) selection[c.key] = c.key in parsed.selection ? Boolean(parsed.selection[c.key]) : true;
    }
    const includeDetails = typeof parsed.includeDetails === "boolean" ? parsed.includeDetails : true;
    return { format, selection, includeDetails };
  } catch {
    return null;
  }
}

export function loadExportPrefs(sizes?: DataSizes | null): ExportPrefs {
  return loadSavedExportPrefs() ?? defaultExportPrefs(sizes);
}

export function saveExportPrefs(prefs: ExportPrefs, sizes?: DataSizes | null): void {
  if (typeof localStorage === "undefined") return;
  try {
    // 目前沒有資料而沒勾的類別不記成「不要」：之後有資料時預設勾選，備份才不會悄悄漏掉
    const empty = (k: ExportCategory) => !!sizes && !(sizes[k]?.count || sizes[k]?.bytes);
    const selection = Object.fromEntries(Object.entries(prefs.selection).filter(([k, v]) => v || !empty(k as ExportCategory)));
    localStorage.setItem(EXPORT_PREFS_KEY, JSON.stringify({ ...prefs, selection }));
  } catch {
    /* ignore storage quota / privacy errors */
  }
}

// ---------- Pure helpers aligned with UI rendering ----------

const TERMS_MARK = "@@讀音@@";

function arr(v: unknown): any[] {
  return Array.isArray(v) ? v : [];
}

function pickStr(o: any, keys: string[]): string {
  for (const k of keys) {
    const v = o?.[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

export function cleanText(s: unknown): string {
  return String(s ?? "")
    .replace(/[｛{]([^｜|｝}]+)[｜|]([^｝}]+)[｝}]/g, "$1")
    .replace(/\*\*|`|^#+\s*/gm, "")
    .trim();
}

/** 中文欄位轉繁體；protect 是說明裡會出現的日文詞，原樣保留（「学校」不能變成「學校」），和畫面一致。 */
export function zhText(s: unknown, protect?: string[]): string {
  return toTrad(cleanText(s), protect);
}

/** 詞條裡已知的日文詞（同畫面的 knownTerms），給 zhText 保護用。 */
function knownJa(core: Core, sections: Map<string, Section>): string[] {
  const out = new Set<string>();
  const add = (v: unknown) => {
    const t = cleanText(v).replace(/[〜～]/g, "");
    if (t) out.add(t);
  };
  const terms = (v: unknown) => arr(v).forEach((t) => t?.reading && add(t?.ja));
  terms((core as WordCore).note_terms);
  if (core.kind === "word") add(core.headword);
  else if (core.kind === "grammar") add(core.pattern);
  else arr((core as SentenceCore).tokens).forEach((t) => t?.reading && add(t?.text));
  sections.forEach((s) => {
    terms(s.terms);
    arr(s.items).forEach((it) => {
      terms(it?.terms);
      if (!it?.reading) return;
      if (s.type === "synonyms" || s.type === "antonyms" || s.type === "related") add(it.word);
      if (s.type === "similar") add(it.pattern);
      if (s.type === "forms" || s.type === "collocations" || s.type === "breakdown") add(it.ja);
    });
  });
  return [...out];
}

export function jlptOf(v: unknown): string {
  const m = typeof v === "string" ? v.match(/N[1-5]/i) : null;
  return m ? m[0].toUpperCase() : "";
}

function hiraNoSpace(v: unknown): string {
  return String(v ?? "")
    .replace(/\s+/g, "")
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

function stemOf(w: string): string {
  return w.length >= 2 && /[ぁ-ゖァ-ヺー]$/.test(w) ? w.slice(0, -1) : w;
}

export function usesHeadword(core: Core, item: { ja?: unknown; reading?: unknown; tokens?: unknown }): boolean {
  if (core.kind !== "word" || !core.headword) return true;
  const hw = cleanText(core.headword).replace(/[「」『』\s]/g, "");
  const ja = cleanText(item.ja).replace(/[「」『』\s]/g, "");
  if (ja.includes(stemOf(hw))) return true;
  const rd = hiraNoSpace(core.reading);
  if (rd.length >= 2 && hiraNoSpace(item.reading).includes(stemOf(rd))) return true;
  return Array.isArray(item.tokens) && item.tokens.some((t: any) => cleanText(t?.lemma) === hw);
}

function hasJapaneseKana(ja: string, reading: string): boolean {
  return /[ぁ-ゖァ-ヺ]/.test(ja) || /^[ぁ-ゖァ-ヺー\s]+$/.test(reading);
}

export function normalizeCollocations(items: unknown): { ja: string; reading: string; zh: string }[] {
  return arr(items)
    .map((c) => {
      if (typeof c === "string") return { ja: c, reading: "", zh: "" };
      const reading = pickStr(c, ["reading", "kana", "yomi", "furigana"]);
      const ja = pickStr(c, ["ja", "japanese", "jp", "phrase", "word", "text", "collocation", "expression"]) || reading;
      return { ja, reading, zh: pickStr(c, ["zh", "chinese", "meaning", "translation"]) };
    })
    .filter((c) => hasJapaneseKana(c.ja, c.reading));
}

export function wordOf(it: any): { word: string; latin: boolean } {
  const picked = [it?.word, it?.ja, it?.term, it?.headword, it?.text, it?.name].map(cleanText).find((v) => v);
  const word = picked || cleanText(it?.reading);
  return { word, latin: !!word && !/[\u3040-\u30ff\u3400-\u9fff々〆]/.test(word) };
}

export function parseDetailSections(detail: string | null | undefined): Map<string, Section> {
  // 和畫面用同一個容錯解析（jsonfix.ts）：排成好幾行、夾著圍欄的段落，畫面看得到的匯出也要有
  const sections = new Map<string, Section>();
  const { objects, partial } = parseJsonLines((detail ?? "").replace("<!--partial-->", ""));
  for (const obj of partial ? [...objects, partial] : objects) if (typeof obj?.type === "string") sections.set(obj.type, obj);
  return sections;
}

export function cleanChatMarkdown(text: string): string {
  let body = String(text ?? "");
  const i = body.indexOf(TERMS_MARK);
  if (i >= 0) {
    body = body.slice(0, i);
  } else {
    for (let k = TERMS_MARK.length - 1; k > 0; k--) {
      if (body.endsWith(TERMS_MARK.slice(0, k))) {
        body = body.slice(0, body.length - k);
        break;
      }
    }
  }
  return body
    .replace(/[〖〗]/g, "")
    .replace(/[｛{]([^｜|｝}]+)[｜|]([^｝}]+)[｝}]/g, "$1")
    .trimEnd();
}

function resolveAccentValue(entry: ExportEntry): number | null {
  if (entry.kind !== "word") return null;
  if (typeof entry.dict_accent === "number") return entry.dict_accent;
  const raw = (entry.core as WordCore | null)?.accent;
  return typeof raw === "number" ? raw : null;
}

function formatAccent(entry: ExportEntry): string {
  if (entry.kind !== "word") return "";
  const w = entry.core as WordCore;
  const acc = resolveAccentValue(entry);
  if (acc == null) return "";
  const count = morae(toHiragana(String(w.reading ?? ""))).length;
  const label = accentName(count, acc);
  return label ? `${acc}（${label}）` : String(acc);
}

function wordRubyParts(w: WordCore): RubyPart[] {
  const auto = furigana(w.headword ?? "", w.reading ?? "");
  if (auto.some((p) => p.r)) return auto;
  return w.ruby?.length ? w.ruby : auto;
}

function jaRubyParts(text: string, reading?: string): RubyPart[] {
  const t = cleanText(text);
  const parts = furigana(t, reading ? String(reading).replace(/\s+/g, "") : undefined);
  return parts.some((p) => p.r) ? parts : fallbackRuby(t);
}

function sentenceRubyParts(s: SentenceCore): RubyPart[] {
  if (Array.isArray(s.tokens) && s.tokens.length) {
    return s.tokens.flatMap((t: any) => furigana(String(t?.text ?? ""), String(t?.reading ?? "")));
  }
  return jaRubyParts(s.japanese, s.reading);
}

function escHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function rubyHtml(parts: RubyPart[]): string {
  return parts
    .map((p) => (p.r ? `<ruby>${escHtml(p.t)}<rt>${escHtml(p.r)}</rt></ruby>` : escHtml(p.t)))
    .join("");
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatDateStamp(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatTimestamp(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function safeFileStem(raw: string, fallback: string): string {
  const s = String(raw ?? "")
    .replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 50)
    .replace(/^[.\s]+|[.\s]+$/g, "");
  return s || fallback;
}

function dedupeStem(stem: string, used: Set<string>): string {
  const base = stem.toLowerCase();
  if (!used.has(base)) {
    used.add(base);
    return stem;
  }
  let n = 2;
  while (used.has(`${base} (${n})`)) n++;
  const out = `${stem} (${n})`;
  used.add(out.toLowerCase());
  return out;
}

function kindLabel(kind: string): string {
  if (kind === "sentence") return "句子";
  if (kind === "grammar") return "句型";
  if (kind === "lyrics") return "歌詞";
  return "單字";
}

function stripDictAccent(entry: ExportEntry): Omit<ExportEntry, "dict_accent"> {
  const { dict_accent: _ignored, ...rest } = entry;
  return rest;
}

// ---------- Lyrics parsing (mirrors src/lib/lyrics.ts & lyricsNotes.ts) ----------

function canonIndex(c: LyricsCore): number[] {
  const first = new Map<string, number>();
  return arr(c.lines).map((l, i) => {
    const s = String(l ?? "");
    const k = s.replace(/\s+/g, " ").trim();
    if (!k) return i;
    if (!first.has(k)) first.set(k, i);
    return first.get(k)!;
  });
}

function parseLyricsDetail(c: LyricsCore, detail: string | null | undefined): {
  lines: Map<number, LyricsLine>;
  notes: Map<string, any>;
} {
  const rawLines = new Map<number, LyricsLine>();
  const aligns = new Map<number, LyricsAlign>();
  const noteCandidates: any[] = [];
  for (const obj of parseJsonLines(detail ?? "", true).objects) {
    if (!obj?.type) continue;
    // 行號偶爾被寫成字串（"i":"3"）
    if (typeof obj.i === "string" && /^\d+$/.test(obj.i.trim())) obj.i = Number(obj.i);
    if (obj.type === "line" && Number.isInteger(obj.i)) {
      rawLines.set(obj.i, {
        type: "line",
        i: obj.i,
        zh: String(obj.zh ?? ""),
        tokens: Array.isArray(obj.tokens) ? obj.tokens.filter((k: any) => k && typeof k.t === "string") : [],
      });
    } else if (obj.type === "align" && Number.isInteger(obj.i) && Array.isArray(obj.map)) {
      aligns.set(obj.i, obj as LyricsAlign);
    } else {
      noteCandidates.push(obj);
    }
  }
  const canon = canonIndex(c);
  const lines = new Map<number, LyricsLine>();
  arr(c.lines).forEach((l, i) => {
    if (!String(l ?? "")) return;
    const ln = rawLines.get(i) ?? rawLines.get(canon[i]);
    if (ln) lines.set(i, ln.i === i ? ln : { ...ln, i });
  });
  const src = [c.title, c.artist, ...arr(c.lines).map((l, i) => `${String(l ?? "")}\u0001${lines.get(i)?.zh ?? ""}`)].join("\u0002");
  let h = 0x811c9dc5;
  for (let i = 0; i < src.length; i++) {
    h ^= src.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  const version = h.toString(36);
  const noteTypes = new Set(["summary", "points", "vocab", "grammar"]);
  const notes = new Map<string, any>();
  for (const obj of noteCandidates) {
    if (noteTypes.has(obj.type) && (!obj.v || obj.v === version)) {
      notes.set(obj.type, obj);
    }
  }
  return { lines, notes };
}

// ---------- JSON ----------

function buildJsonPackage(
  snapshot: ExportSnapshot,
  selection: Record<ExportCategory, boolean>,
  includeDetails: boolean,
  meta: ExportMeta,
  date: string,
): ExportPackage {
  const detailsIncluded = includeDetails && detailsApplicable(selection);
  const payload: Record<string, any> = {
    schemaVersion: 1,
    app: "zako-jiten",
    appVersion: meta.appVersion,
    exportedAt: (meta.now ?? new Date()).toISOString(),
    includes: {
      favorites: selection.favorites,
      history: selection.history,
      grammar: selection.grammar,
      lyrics: selection.lyrics,
      chats: selection.chats,
      exams: selection.exams,
      settings: selection.settings,
      details: detailsIncluded,
    },
  };
  let itemCount = 0;
  if (selection.favorites) {
    payload.favorites = snapshot.favorites.map(stripDictAccent);
    itemCount += snapshot.favorites.length;
  }
  if (selection.history) {
    payload.history = snapshot.history.map(stripDictAccent);
    itemCount += snapshot.history.length;
  }
  if (selection.grammar) {
    payload.grammar = snapshot.grammar;
    itemCount += snapshot.grammar.length;
  }
  if (selection.lyrics) {
    payload.lyrics = snapshot.lyrics.map(stripDictAccent);
    itemCount += snapshot.lyrics.length;
  }
  if (selection.chats) {
    payload.chats = snapshot.chats;
    itemCount += snapshot.chats.length;
  }
  if (selection.exams) {
    payload.exams = snapshot.exams;
    payload.examMistakes = snapshot.exam_mistakes;
    // 全域流水號計數器：還原後新考卷才不會重用已刪除考卷的編號
    payload.examSeq = snapshot.exam_seq;
    itemCount += snapshot.exams.length + snapshot.exam_mistakes.length;
  }
  if (selection.settings && snapshot.settings != null) {
    payload.settings = snapshot.settings;
    itemCount += 1;
  }
  if (itemCount === 0) throw new Error("所選類別目前沒有資料可匯出");
  const singleName = `ZAKO辞典-備份-${date}`;
  return {
    files: [{ path: `${singleName}.json`, content: `${JSON.stringify(payload, null, 2)}\n` }],
    single_name: singleName,
    single_ext: "json",
    zip_name: singleName,
    itemCount,
  };
}

// ---------- CSV ----------

function csvCell(v: unknown): string {
  const s = String(v ?? "");
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function buildCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers, ...rows].map((row) => row.map(csvCell).join(","));
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function entryExamplesText(entry: ExportEntry, sections: Map<string, Section>): string {
  const c = entry.core as Core;
  const ja = knownJa(c, sections);
  if (c.kind === "sentence") {
    return arr(sections.get("grammar")?.items)
      .filter((g) => g?.pattern)
      .map((g) => `${cleanText(g.pattern)}：${zhText(g.explain, ja)}`)
      .join("\n");
  }
  return arr(sections.get("examples")?.items)
    .filter((ex) => ex?.ja && usesHeadword(c, ex))
    .map((ex) => {
      const text = cleanText(ex.ja);
      const z = zhText(ex.zh);
      return z ? `${text}（${z}）` : text;
    })
    .join("\n");
}

function entryTipText(entry: ExportEntry, sections: Map<string, Section>): string {
  const key = entry.kind === "sentence" ? "nuance" : "tip";
  return zhText(sections.get(key)?.text, knownJa(entry.core as Core, sections));
}

function buildEntriesCsv(entries: ExportEntry[], includeDetails: boolean): string {
  const headers = [
    "類型",
    "詞條／原文",
    "讀音",
    "羅馬拼音",
    "重音",
    "詞性",
    "JLPT",
    "意思／譯文",
    "標籤",
    "收藏",
    "建立時間",
    "最後檢視時間",
    ...(includeDetails ? ["例句", "學習小提醒"] : []),
  ];
  const rows = entries.map((entry) => {
    const c = entry.core as Core;
    const sections = includeDetails ? parseDetailSections(entry.detail) : new Map<string, Section>();
    let term = "";
    let reading = "";
    let rm = "";
    let accent = "";
    let pos = "";
    let jlpt = "";
    let meaning = "";
    if (c.kind === "sentence") {
      const s = c as SentenceCore;
      const zhToJa = s.direction?.startsWith("中");
      term = zhToJa ? zhText(s.chinese) : cleanText(s.japanese);
      reading = cleanText(s.reading);
      rm = cleanText(s.romaji) || (reading ? romaji(reading) : "");
      pos = cleanText(s.direction);
      meaning = zhToJa ? cleanText(s.japanese) : zhText(s.chinese);
    } else if (c.kind === "grammar") {
      const g = c as GrammarCore;
      term = cleanText(g.pattern);
      reading = cleanText(g.reading);
      rm = reading ? romaji(reading) : "";
      pos = "文法句型";
      jlpt = jlptOf(g.jlpt);
      const m = zhText(g.meaning);
      const conn = cleanText(g.connection);
      meaning = conn ? `${m}（接續：${conn}）` : m;
    } else {
      const w = c as WordCore;
      term = cleanText(w.headword || entry.title);
      reading = cleanText(w.reading);
      rm = reading ? wordRomaji(reading) : "";
      accent = formatAccent(entry);
      pos = cleanText(w.pos);
      jlpt = jlptOf(w.jlpt);
      meaning = zhText(w.meaning || entry.summary);
    }
    const base = [
      kindLabel(entry.kind),
      term,
      reading,
      rm,
      accent,
      pos,
      jlpt,
      meaning,
      arr(c.tags).map(cleanText).filter(Boolean).join("、"),
      entry.favorite ? "是" : "否",
      formatTimestamp(entry.created_at),
      formatTimestamp(entry.last_viewed),
    ];
    if (includeDetails) {
      base.push(entryExamplesText(entry, sections), entryTipText(entry, sections));
    }
    return base;
  });
  return buildCsv(headers, rows);
}

/** 文法收藏說明裡的日文詞。 */
const grammarJa = (g: ExportGrammar): string[] => arr(g.terms).map((t) => cleanText(t?.ja)).filter(Boolean);

function buildGrammarCsv(items: ExportGrammar[]): string {
  const headers = ["句型", "JLPT", "說明", "例句（日文）", "例句讀音", "例句（中文）", "收藏時間"];
  const rows = items.map((g) => [
    cleanText(g.pattern),
    jlptOf(g.jlpt),
    zhText(g.explain, grammarJa(g)),
    cleanText(g.example_ja),
    cleanText(g.example_reading),
    zhText(g.example_zh),
    formatTimestamp(g.created_at),
  ]);
  return buildCsv(headers, rows);
}

function buildCsvPackage(
  snapshot: ExportSnapshot,
  selection: Record<ExportCategory, boolean>,
  includeDetails: boolean,
  date: string,
): ExportPackage {
  const files: ExportFile[] = [];
  let singleName = `ZAKO辞典-匯出-CSV-${date}`;
  let itemCount = 0;
  if (selection.favorites && snapshot.favorites.length) {
    files.push({ path: "生字本.csv", content: buildEntriesCsv(snapshot.favorites, includeDetails) });
    singleName = `ZAKO辞典-生字本-${date}`;
    itemCount += snapshot.favorites.length;
  }
  if (selection.history && snapshot.history.length) {
    files.push({ path: "查詢紀錄.csv", content: buildEntriesCsv(snapshot.history, includeDetails) });
    singleName = `ZAKO辞典-查詢紀錄-${date}`;
    itemCount += snapshot.history.length;
  }
  if (selection.grammar && snapshot.grammar.length) {
    files.push({ path: "文法收藏.csv", content: buildGrammarCsv(snapshot.grammar) });
    singleName = `ZAKO辞典-文法收藏-${date}`;
    itemCount += snapshot.grammar.length;
  }
  if (!files.length) throw new Error("所選類別目前沒有資料可匯出");
  return {
    files,
    single_name: singleName,
    single_ext: "csv",
    zip_name: `ZAKO辞典-匯出-CSV-${date}`,
    itemCount,
  };
}

// ---------- Anki ----------

function ankiCell(html: string): string {
  return html.replace(/\t/g, " ").replace(/\r?\n/g, "<br>");
}

function sanitizeAnkiTags(tags: string[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const t = cleanText(raw).replace(/[\x00-\x1f\x7f]/g, "").replace(/\s+/g, "_");
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out.join(" ");
}

function buildAnkiFile(rows: [string, string, string][]): string {
  const header = "#separator:tab\n#html:true\n#tags column:3\n";
  const body = rows.map(([f, b, t]) => `${ankiCell(f)}\t${ankiCell(b)}\t${ankiCell(t)}`).join("\n");
  return `${header}${body}\n`;
}

function entryToAnkiRow(entry: ExportEntry, sourceTag: string, includeDetails: boolean): [string, string, string] {
  const c = entry.core as Core;
  const sections = includeDetails ? parseDetailSections(entry.detail) : new Map<string, Section>();
  const ja = knownJa(c, sections);
  const extraTags = arr(c.tags).map(cleanText).filter(Boolean);

  if (c.kind === "sentence") {
    const s = c as SentenceCore;
    const zhToJa = s.direction?.startsWith("中");
    const front = `<div>${escHtml(zhToJa ? zhText(s.chinese) : cleanText(s.japanese))}</div>`;
    const parts: string[] = [`<div>${rubyHtml(sentenceRubyParts(s))}</div>`];
    const rm = cleanText(s.romaji) || (s.reading ? romaji(s.reading) : "");
    if (rm) parts.push(`<div>${escHtml(rm)}</div>`);
    parts.push(`<div><b>${escHtml(zhToJa ? cleanText(s.japanese) : zhText(s.chinese))}</b></div>`);
    if (includeDetails) {
      const grammarItems = arr(sections.get("grammar")?.items).filter((g) => g?.pattern).slice(0, 3);
      if (grammarItems.length) {
        parts.push(
          `<div><br><b>文法重點</b><br>${grammarItems.map((g) => `・${escHtml(cleanText(g.pattern))}：${escHtml(zhText(g.explain, ja))}`).join("<br>")}</div>`,
        );
      }
      const nuance = zhText(sections.get("nuance")?.text, ja);
      if (nuance) parts.push(`<div><br><b>語感提醒</b><br>${escHtml(nuance)}</div>`);
    }
    const tags = sanitizeAnkiTags(["zako-jiten", sourceTag, "句子", ...extraTags]);
    return [front, `<div>${parts.join("")}</div>`, tags];
  }

  if (c.kind === "grammar") {
    const g = c as GrammarCore;
    const jlpt = jlptOf(g.jlpt);
    const front = `<div>${escHtml(cleanText(g.pattern))}</div>`;
    const parts: string[] = [`<div><b>${rubyHtml(jaRubyParts(g.pattern, g.reading))}</b></div>`];
    const rd = cleanText(g.reading).replace(/\s+/g, "");
    if (rd) parts.push(`<div>${escHtml(rd)}</div>`);
    if (g.connection) parts.push(`<div>接續：${escHtml(cleanText(g.connection))}</div>`);
    parts.push(`<div><b>${escHtml(zhText(g.meaning))}</b></div>`);
    if (includeDetails) {
      const examples = arr(sections.get("examples")?.items).filter((ex) => ex?.ja).slice(0, 2);
      if (examples.length) {
        parts.push(
          `<div><br><b>例句</b><br>${examples
            .map((ex) => `${rubyHtml(jaRubyParts(ex.ja, ex.reading))}${ex.zh ? `<br>${escHtml(zhText(ex.zh))}` : ""}`)
            .join("<br><br>")}</div>`,
        );
      }
      const tip = zhText(sections.get("tip")?.text, ja);
      if (tip) parts.push(`<div><br><b>學習小提醒</b><br>${escHtml(tip)}</div>`);
    }
    const tags = sanitizeAnkiTags(["zako-jiten", sourceTag, "文法", jlpt ? `JLPT::${jlpt}` : "", ...extraTags]);
    return [front, `<div>${parts.join("")}</div>`, tags];
  }

  const w = c as WordCore;
  const jlpt = jlptOf(w.jlpt);
  const front = `<div>${escHtml(cleanText(w.headword || entry.title))}</div>`;
  const parts: string[] = [`<div><b>${rubyHtml(wordRubyParts(w))}</b></div>`];
  const acc = formatAccent(entry);
  const metaLine = [cleanText(w.reading), acc ? `重音 ${acc}` : "", cleanText(w.pos), jlpt ? `JLPT ${jlpt}` : ""]
    .filter(Boolean)
    .join("・");
  if (metaLine) parts.push(`<div>${escHtml(metaLine)}</div>`);
  parts.push(`<div><b>${escHtml(zhText(w.meaning || entry.summary))}</b></div>`);
  if (includeDetails) {
    const examples = arr(sections.get("examples")?.items).filter((ex) => ex?.ja && usesHeadword(w, ex)).slice(0, 2);
    if (examples.length) {
      parts.push(
        `<div><br><b>例句</b><br>${examples
          .map((ex) => `${rubyHtml(jaRubyParts(ex.ja, ex.reading))}${ex.zh ? `<br>${escHtml(zhText(ex.zh))}` : ""}`)
          .join("<br><br>")}</div>`,
      );
    }
    const tip = zhText(sections.get("tip")?.text, ja);
    if (tip) parts.push(`<div><br><b>學習小提醒</b><br>${escHtml(tip)}</div>`);
  }
  const tags = sanitizeAnkiTags(["zako-jiten", sourceTag, "單字", jlpt ? `JLPT::${jlpt}` : "", ...extraTags]);
  return [front, `<div>${parts.join("")}</div>`, tags];
}

function grammarFavToAnkiRow(g: ExportGrammar): [string, string, string] {
  const jlpt = jlptOf(g.jlpt);
  const front = `<div>${escHtml(cleanText(g.pattern))}</div>`;
  const parts: string[] = [`<div><b>${escHtml(zhText(g.explain, grammarJa(g)))}</b></div>`];
  if (g.example_ja) {
    parts.push(`<div><br><b>例句</b><br>${rubyHtml(jaRubyParts(g.example_ja, g.example_reading))}</div>`);
    if (g.example_reading) parts.push(`<div>${escHtml(cleanText(g.example_reading))}</div>`);
    if (g.example_zh) parts.push(`<div>${escHtml(zhText(g.example_zh))}</div>`);
  }
  const tags = sanitizeAnkiTags(["zako-jiten", "文法收藏", "文法", jlpt ? `JLPT::${jlpt}` : ""]);
  return [front, `<div>${parts.join("")}</div>`, tags];
}

function buildAnkiPackage(
  snapshot: ExportSnapshot,
  selection: Record<ExportCategory, boolean>,
  includeDetails: boolean,
  date: string,
): ExportPackage {
  const files: ExportFile[] = [];
  let singleName = `ZAKO辞典-匯出-Anki-${date}`;
  let itemCount = 0;
  if (selection.favorites && snapshot.favorites.length) {
    files.push({
      path: "生字本-Anki.txt",
      content: buildAnkiFile(snapshot.favorites.map((e) => entryToAnkiRow(e, "生字本", includeDetails))),
    });
    singleName = `ZAKO辞典-生字本-Anki-${date}`;
    itemCount += snapshot.favorites.length;
  }
  if (selection.history && snapshot.history.length) {
    files.push({
      path: "查詢紀錄-Anki.txt",
      content: buildAnkiFile(snapshot.history.map((e) => entryToAnkiRow(e, "查詢紀錄", includeDetails))),
    });
    singleName = `ZAKO辞典-查詢紀錄-Anki-${date}`;
    itemCount += snapshot.history.length;
  }
  if (selection.grammar && snapshot.grammar.length) {
    files.push({
      path: "文法收藏-Anki.txt",
      content: buildAnkiFile(snapshot.grammar.map(grammarFavToAnkiRow)),
    });
    singleName = `ZAKO辞典-文法收藏-Anki-${date}`;
    itemCount += snapshot.grammar.length;
  }
  if (!files.length) throw new Error("所選類別目前沒有資料可匯出");
  return {
    files,
    single_name: singleName,
    single_ext: "txt",
    zip_name: `ZAKO辞典-匯出-Anki-${date}`,
    itemCount,
  };
}

// ---------- Markdown ----------

function escMdCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
}

function renderEntryMarkdown(entry: ExportEntry, includeDetails: boolean): string {
  const c = entry.core as Core;
  const out: string[] = [];
  const sections = includeDetails ? parseDetailSections(entry.detail) : new Map<string, Section>();
  const ja = knownJa(c, sections);
  const metaParts: string[] = [`類型：${kindLabel(entry.kind)}`];

  if (c.kind === "sentence") {
    const s = c as SentenceCore;
    const zhToJa = s.direction?.startsWith("中");
    out.push(`## ${zhToJa ? zhText(s.chinese) : cleanText(s.japanese)}`);
    if (s.direction) metaParts.push(`方向：${cleanText(s.direction)}`);
    if (arr(c.tags).length) metaParts.push(`標籤：${arr(c.tags).map(cleanText).join("、")}`);
    metaParts.push(`收藏：${entry.favorite ? "是" : "否"}`);
    if (entry.created_at) metaParts.push(`建立：${formatTimestamp(entry.created_at)}`);
    out.push("", metaParts.join("｜"), "");
    out.push(`- 原文：${zhToJa ? zhText(s.chinese) : cleanText(s.japanese)}`);
    out.push(`- 譯文：${zhToJa ? cleanText(s.japanese) : zhText(s.chinese)}`);
    if (s.reading) out.push(`- 讀音：${cleanText(s.reading)}`);
    const rm = cleanText(s.romaji) || (s.reading ? romaji(s.reading) : "");
    if (rm) out.push(`- 羅馬拼音：${rm}`);
    if (s.correction?.corrected) {
      out.push(`- 建議改正：${cleanText(s.correction.corrected)}${s.correction.note ? `（${zhText(s.correction.note, ja)}）` : ""}`);
    }
    if (s.special_note) out.push("", `> ${zhText(s.special_note, ja)}`);

    if (includeDetails) {
      const breakdown = arr(sections.get("breakdown")?.items);
      if (breakdown.length) {
        out.push("", "### 逐段拆解", "");
        out.push("| 原文 | 讀音 | 中文 | 說明 |");
        out.push("| --- | --- | --- | --- |");
        for (const b of breakdown) {
          out.push(
            `| ${escMdCell(cleanText(b.ja))} | ${escMdCell(cleanText(b.reading))} | ${escMdCell(zhText(b.zh))} | ${escMdCell(zhText(b.note, ja))} |`,
          );
        }
      }
      const grammar = arr(sections.get("grammar")?.items).filter((g) => g?.pattern);
      if (grammar.length) {
        out.push("", "### 文法重點", "");
        for (const g of grammar) {
          const jl = jlptOf(g.jlpt);
          out.push(`- **${cleanText(g.pattern)}**${jl ? `（${jl}）` : ""}：${zhText(g.explain, ja)}`);
        }
      }
      const nuance = zhText(sections.get("nuance")?.text, ja);
      if (nuance) out.push("", "### 語感提醒", "", nuance);
    }
    return out.join("\n");
  }

  if (c.kind === "grammar") {
    const g = c as GrammarCore;
    const jl = jlptOf(g.jlpt);
    out.push(`## ${cleanText(g.pattern)}`);
    if (jl) metaParts.push(`JLPT：${jl}`);
    if (arr(c.tags).length) metaParts.push(`標籤：${arr(c.tags).map(cleanText).join("、")}`);
    metaParts.push(`收藏：${entry.favorite ? "是" : "否"}`);
    if (entry.created_at) metaParts.push(`建立：${formatTimestamp(entry.created_at)}`);
    out.push("", metaParts.join("｜"), "");
    if (g.reading) out.push(`- 讀音：${cleanText(g.reading)}`);
    if (g.connection) out.push(`- 接續：${cleanText(g.connection)}`);
    out.push(`- 意思：${zhText(g.meaning)}`);
    if (g.special_note) out.push("", `> ${zhText(g.special_note, ja)}`);

    if (includeDetails) {
      const exp = zhText(sections.get("explanation")?.text, ja);
      if (exp) out.push("", "### 說明", "", exp);
      const formation = arr(sections.get("formation")?.items);
      if (formation.length) {
        out.push("", "### 接續與變化", "");
        for (const f of formation) {
          out.push(`- ${zhText(f.form)}：${cleanText(f.example)}${f.reading ? `（${cleanText(f.reading)}）` : ""}${f.zh ? ` — ${zhText(f.zh)}` : ""}`);
        }
      }
      const examples = arr(sections.get("examples")?.items).filter((ex) => ex?.ja);
      if (examples.length) {
        out.push("", "### 例句", "");
        for (const ex of examples) {
          out.push(`- ${cleanText(ex.ja)}`);
          if (ex.reading) out.push(`  - 讀音：${cleanText(ex.reading)}`);
          if (ex.zh) out.push(`  - 中文：${zhText(ex.zh)}`);
        }
      }
      const similar = arr(sections.get("similar")?.items).filter((it) => it?.pattern);
      if (similar.length) {
        out.push("", "### 相近與相反的句型", "");
        for (const it of similar) {
          out.push(`- **${cleanText(it.pattern)}**${it.reading ? `（${cleanText(it.reading)}）` : ""}${it.note ? `：${zhText(it.note, ja)}` : ""}`);
        }
      }
      const tip = zhText(sections.get("tip")?.text, ja);
      if (tip) out.push("", "### 學習小提醒", "", tip);
    }
    return out.join("\n");
  }

  const w = c as WordCore;
  const jl = jlptOf(w.jlpt);
  const acc = formatAccent(entry);
  out.push(`## ${cleanText(w.headword || entry.title)}`);
  if (w.reading) metaParts.push(`讀音：${cleanText(w.reading)}`);
  if (acc) metaParts.push(`重音：${acc}`);
  if (w.pos) metaParts.push(`詞性：${cleanText(w.pos)}`);
  if (jl) metaParts.push(`JLPT：${jl}`);
  if (arr(c.tags).length) metaParts.push(`標籤：${arr(c.tags).map(cleanText).join("、")}`);
  metaParts.push(`收藏：${entry.favorite ? "是" : "否"}`);
  if (entry.created_at) metaParts.push(`建立：${formatTimestamp(entry.created_at)}`);
  out.push("", metaParts.join("｜"), "");
  out.push(`**${zhText(w.meaning || entry.summary)}**`);
  if (w.special_note) out.push("", `> ${zhText(w.special_note, ja)}`);

  if (includeDetails) {
    const exp = dropRepeated(zhText(sections.get("explanation")?.text, ja), w.special_note);
    if (exp) out.push("", "### 說明", "", exp);
    const forms = arr(sections.get("forms")?.items);
    if (forms.length) {
      out.push("", "### 形態變化", "");
      out.push("| 形態 | 日文 | 讀音 | 用途 |");
      out.push("| --- | --- | --- | --- |");
      for (const f of forms) {
        out.push(
          `| ${escMdCell(cleanText(f.form))} | ${escMdCell(cleanText(f.ja))} | ${escMdCell(cleanText(f.reading))} | ${escMdCell(zhText(f.zh))} |`,
        );
      }
    }
    const kanji = arr(sections.get("kanji")?.items);
    if (kanji.length) {
      out.push("", "### 漢字拆解", "");
      for (const k of kanji) {
        const on = arr(k.on).map(cleanText).filter(Boolean).join("、");
        const kun = arr(k.kun).map(cleanText).filter(Boolean).join("、");
        const parts = [on ? `音讀：${on}` : "", kun ? `訓讀：${kun}` : "", k.meaning ? zhText(k.meaning) : ""].filter(Boolean);
        out.push(`- **${cleanText(k.char)}**：${parts.join("｜")}`);
      }
    }
    const examples = arr(sections.get("examples")?.items).filter((ex) => ex?.ja && usesHeadword(w, ex));
    if (examples.length) {
      out.push("", "### 例句", "");
      for (const ex of examples) {
        out.push(`- ${cleanText(ex.ja)}`);
        if (ex.reading) out.push(`  - 讀音：${cleanText(ex.reading)}`);
        if (ex.zh) out.push(`  - 中文：${zhText(ex.zh)}`);
      }
    }
    for (const [secKey, heading] of [
      ["synonyms", "近義詞"],
      ["antonyms", "反義詞"],
      ["related", "延伸詞彙"],
    ] as const) {
      const items = arr(sections.get(secKey)?.items);
      if (!items.length) continue;
      const lines = items
        .map((it) => {
          const { word } = wordOf(it);
          if (!word) return "";
          const rd = cleanText(it.reading);
          const note = zhText(it.note, ja);
          return `- **${word}**${rd ? `（${rd}）` : ""}${note ? `：${note}` : ""}`;
        })
        .filter(Boolean);
      if (lines.length) out.push("", `### ${heading}`, "", ...lines);
    }
    const collocs = normalizeCollocations(sections.get("collocations")?.items).filter((it) => usesHeadword(w, it));
    if (collocs.length) {
      out.push("", "### 常見搭配", "");
      for (const col of collocs) {
        out.push(`- ${col.ja}${col.reading ? `（${col.reading}）` : ""}${col.zh ? `：${zhText(col.zh)}` : ""}`);
      }
    }
    const tip = zhText(sections.get("tip")?.text, ja);
    if (tip) out.push("", "### 學習小提醒", "", tip);
  }
  return out.join("\n");
}

function renderEntriesMarkdown(title: string, entries: ExportEntry[], includeDetails: boolean, date: string): string {
  const head = [`# ${title}`, "", `匯出日期：${date}｜共 ${entries.length} 筆`, ""];
  return `${head.join("\n")}\n${entries.map((e) => renderEntryMarkdown(e, includeDetails)).join("\n\n---\n\n")}\n`;
}

function renderGrammarMarkdown(items: ExportGrammar[], date: string): string {
  const out = [`# 文法收藏`, "", `匯出日期：${date}｜共 ${items.length} 個句型`];
  for (const g of items) {
    const jl = jlptOf(g.jlpt);
    out.push("", "---", "", `## ${cleanText(g.pattern)}${jl ? `（${jl}）` : ""}`);
    if (g.created_at) out.push("", `收藏時間：${formatTimestamp(g.created_at)}`);
    if (g.explain) out.push("", zhText(g.explain, grammarJa(g)));
    if (g.example_ja) {
      out.push("", `- 例句：${cleanText(g.example_ja)}`);
      if (g.example_reading) out.push(`- 讀音：${cleanText(g.example_reading)}`);
      if (g.example_zh) out.push(`- 中文：${zhText(g.example_zh)}`);
    }
  }
  return `${out.join("\n")}\n`;
}

function renderLyricsMarkdown(entry: ExportEntry): string {
  const c = entry.core as LyricsCore;
  const { lines, notes } = parseLyricsDetail(c, entry.detail);
  const title = cleanText(c.title || entry.title);
  const out: string[] = [`# ${title}`, ""];
  const meta: string[] = [];
  if (c.artist) meta.push(`- 演唱：${cleanText(c.artist)}`);
  if (c.album) meta.push(`- 專輯：${cleanText(c.album)}`);
  if (c.title_zh) meta.push(`- 中文歌名：${zhText(c.title_zh)}`);
  meta.push(`- 收藏：${entry.favorite ? "是" : "否"}`);
  if (entry.created_at) meta.push(`- 建立時間：${formatTimestamp(entry.created_at)}`);
  out.push(...meta);
  if (c.note) out.push("", `> ${zhText(c.note)}`);

  out.push("", "## 歌詞", "");
  let wroteBlank = true;
  arr(c.lines).forEach((rawLine, i) => {
    const text = String(rawLine ?? "");
    if (!text) {
      if (!wroteBlank) {
        out.push("---", "");
        wroteBlank = true;
      }
      return;
    }
    const zh = lines.get(i)?.zh;
    out.push(text);
    if (zh) out.push(zhText(zh));
    out.push("");
    wroteBlank = false;
  });

  const summary = notes.get("summary");
  if (summary?.text) out.push("## 整首歌的寓意", "", zhText(summary.text), "");

  const points = arr(notes.get("points")?.items).filter((p) => p?.text);
  if (points.length) {
    out.push("## 學習重點", "", ...points.map((p) => `- ${zhText(p.text)}`), "");
  }

  const vocab = arr(notes.get("vocab")?.items).filter((v) => v?.word);
  if (vocab.length) {
    out.push("## 重點單字", "");
    for (const v of vocab) {
      const jl = jlptOf(v.jlpt);
      const parts = [
        `**${cleanText(v.word)}**${v.reading ? `（${cleanText(v.reading)}）` : ""}${jl ? ` [${jl}]` : ""}`,
        zhText(v.meaning),
      ].filter(Boolean);
      out.push(`- ${parts.join("：")}`);
      if (v.note) out.push(`  - ${zhText(v.note)}`);
      if (v.line) out.push(`  - 歌詞：${cleanText(v.line)}`);
    }
    out.push("");
  }

  const grammar = arr(notes.get("grammar")?.items).filter((g) => g?.pattern);
  if (grammar.length) {
    out.push("## 文法", "");
    for (const g of grammar) {
      const jl = jlptOf(g.jlpt);
      out.push(`- **${cleanText(g.pattern)}**${jl ? ` [${jl}]` : ""}：${zhText(g.explain)}`);
      if (g.line) out.push(`  - 歌詞：${cleanText(g.line)}${g.zh ? `（${zhText(g.zh)}）` : ""}`);
    }
    out.push("");
  }

  return `${out.join("\n").trimEnd()}\n`;
}

function renderChatMarkdown(chat: Chat): string {
  const out: string[] = [`# ${cleanText(chat.title) || "對話紀錄"}`, ""];
  const meta: string[] = [];
  if (chat.pinned) meta.push("釘選：是");
  if (chat.created_at) meta.push(`建立：${formatTimestamp(chat.created_at)}`);
  if (chat.updated_at) meta.push(`更新：${formatTimestamp(chat.updated_at)}`);
  if (meta.length) out.push(meta.join("｜"), "");
  for (const m of arr(chat.messages)) {
    const role = m?.role === "user" ? "使用者" : "ZAKO先生";
    const content = cleanChatMarkdown(String(m?.content ?? ""));
    out.push(`## ${role}`, "", content, "");
  }
  return `${out.join("\n").trimEnd()}\n`;
}

function buildMarkdownPackage(
  snapshot: ExportSnapshot,
  selection: Record<ExportCategory, boolean>,
  includeDetails: boolean,
  date: string,
): ExportPackage {
  const files: ExportFile[] = [];
  let singleName = `ZAKO辞典-匯出-Markdown-${date}`;
  let itemCount = 0;

  if (selection.favorites && snapshot.favorites.length) {
    files.push({ path: "生字本.md", content: renderEntriesMarkdown("生字本", snapshot.favorites, includeDetails, date) });
    singleName = `ZAKO辞典-生字本-${date}`;
    itemCount += snapshot.favorites.length;
  }
  if (selection.history && snapshot.history.length) {
    files.push({ path: "查詢紀錄.md", content: renderEntriesMarkdown("查詢紀錄", snapshot.history, includeDetails, date) });
    singleName = `ZAKO辞典-查詢紀錄-${date}`;
    itemCount += snapshot.history.length;
  }
  if (selection.grammar && snapshot.grammar.length) {
    files.push({ path: "文法收藏.md", content: renderGrammarMarkdown(snapshot.grammar, date) });
    singleName = `ZAKO辞典-文法收藏-${date}`;
    itemCount += snapshot.grammar.length;
  }
  if (selection.lyrics && snapshot.lyrics.length) {
    const used = new Set<string>();
    for (const entry of snapshot.lyrics) {
      const c = entry.core as LyricsCore;
      const rawTitle = c.artist ? `${c.title} - ${c.artist}` : c.title || entry.title;
      const stem = dedupeStem(safeFileStem(rawTitle, `lyrics-${entry.id}`), used);
      files.push({ path: `歌詞/${stem}.md`, content: renderLyricsMarkdown(entry) });
      singleName = `ZAKO辞典-歌詞-${stem}-${date}`;
      itemCount += 1;
    }
  }
  if (selection.chats && snapshot.chats.length) {
    const used = new Set<string>();
    for (const chat of snapshot.chats) {
      const stem = dedupeStem(safeFileStem(chat.title, `chat-${chat.id}`), used);
      files.push({ path: `對話/${stem}.md`, content: renderChatMarkdown(chat) });
      singleName = `ZAKO辞典-對話-${stem}-${date}`;
      itemCount += 1;
    }
  }
  if (!files.length) throw new Error("所選類別目前沒有資料可匯出");
  return {
    files,
    single_name: singleName,
    single_ext: "md",
    zip_name: `ZAKO辞典-匯出-Markdown-${date}`,
    itemCount,
  };
}

export function buildExportPackage(
  snapshot: ExportSnapshot,
  options: { format: ExportFormat; selection: Record<ExportCategory, boolean>; includeDetails: boolean },
  meta: ExportMeta,
): ExportPackage {
  const date = formatDateStamp(meta.now ?? new Date());
  const effSelection = emptySelection();
  for (const c of EXPORT_CATEGORIES) {
    effSelection[c.key] = Boolean(options.selection[c.key]) && categorySupported(options.format, c.key);
  }
  if (!Object.values(effSelection).some(Boolean)) {
    throw new Error("請至少勾選一項支援此格式的資料類別");
  }
  const includeDetails = Boolean(options.includeDetails);
  if (options.format !== "json") {
    // 核心讀不出來的條目（資料損壞）只剩標題可用，不能讓一筆壞資料擋住整份匯出
    const fix = (l: ExportEntry[]) => l.map((e) => (e.core && typeof e.core === "object" ? e : { ...e, core: {} }));
    snapshot = { ...snapshot, favorites: fix(snapshot.favorites), history: fix(snapshot.history), lyrics: fix(snapshot.lyrics) };
  }
  switch (options.format) {
    case "json":
      return buildJsonPackage(snapshot, effSelection, includeDetails, meta, date);
    case "csv":
      return buildCsvPackage(snapshot, effSelection, includeDetails, date);
    case "anki":
      return buildAnkiPackage(snapshot, effSelection, includeDetails, date);
    case "markdown":
      return buildMarkdownPackage(snapshot, effSelection, includeDetails, date);
  }
}
