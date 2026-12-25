// AI 回傳的核心欄位偶爾少一格、型別不對（tokens 是 null、accent 是 "0"、jlpt 寫成 "JLPT N5"…），
// 卡片直接拿來用會整個畫面壞掉。存檔前和讀出舊條目時都先在這裡補成固定的形狀；內容不改。

type Obj = Record<string, any>;

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const strOrNull = (v: unknown): string | null => {
  const s = str(v);
  return s && !/^(null|undefined|none)$/i.test(s) ? s : null;
};
const objs = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object" && !Array.isArray(x)) : []);
const jlpt = (v: unknown): string | null => (typeof v === "string" ? v.match(/N[1-5]/i)?.[0].toUpperCase() ?? null : null);

/** 重音核位置：0 以上的整數，其他（空字串、文字、負數）當作沒有。 */
function accent(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/** 單字、句子、句型的核心補成固定形狀；其他（歌詞）原樣回傳。 */
export function normalizeCore<T>(core: T): T {
  const c = core as Obj;
  if (!c || !["word", "sentence", "grammar"].includes(c.kind)) return core;
  const out: Obj = {
    ...c,
    direction: str(c.direction) || "日 → 中",
    tags: (Array.isArray(c.tags) ? c.tags : [c.tags]).map(str).filter(Boolean),
    special_note: strOrNull(c.special_note),
    note_terms: objs(c.note_terms),
  };
  if (c.kind !== "sentence") {
    out.jlpt = jlpt(c.jlpt);
    if (c.input_correction !== undefined) out.input_correction = strOrNull(c.input_correction);
  }
  if (c.kind === "word") {
    out.headword = str(c.headword);
    out.reading = str(c.reading);
    out.meaning = str(c.meaning);
    out.pos = str(c.pos);
    out.accent = accent(c.accent);
    if (c.ruby !== undefined) out.ruby = objs(c.ruby);
    if (c.name_readings !== undefined) out.name_readings = objs(c.name_readings);
  } else if (c.kind === "grammar") {
    out.pattern = str(c.pattern);
    out.reading = str(c.reading);
    out.meaning = str(c.meaning);
    out.connection = str(c.connection);
  } else {
    out.japanese = str(c.japanese);
    out.chinese = str(c.chinese);
    out.romaji = str(c.romaji);
    out.alternative = str(c.alternative);
    out.tokens = objs(c.tokens)
      .filter((t) => typeof t.text === "string" && t.text !== "")
      .map((t) => ({ ...t, lemma: strOrNull(t.lemma), reading: str(t.reading) }));
    // 整句讀音漏給時用分詞的讀音接起來
    out.reading = str(c.reading) || out.tokens.map((t: Obj) => t.reading || t.text).join(" ");
    const fix = c.correction;
    out.correction = fix && typeof fix === "object" && str(fix.corrected) ? { ...fix, corrected: str(fix.corrected), reading: str(fix.reading), note: str(fix.note), terms: objs(fix.terms) } : null;
  }
  return out as T;
}

interface Tok {
  text: string;
  lemma: string | null;
  reading: string;
}

const bare = (s: string) => s.replace(/\s+/g, "");

/** 分詞串起來是不是剛好等於原文（空白不計）。 */
export const tokensCover = (text: unknown, tokens: unknown): boolean =>
  bare(objs(tokens).map((t) => str(t.text)).join("")) === bare(str(text));

/**
 * 顯示用的分詞：AI 的分詞漏字、多字，或還在串流中只寫了前幾個詞時，
 * 以原文為準補上缺的片段（不可點），對不上的詞丟掉，畫面上的句子一定和原文一樣。
 */
export function alignTokens<T extends Tok>(text: unknown, tokens: unknown): T[] {
  const s = str(text);
  const list = objs(tokens).filter((t) => typeof t.text === "string" && t.text !== "") as T[];
  if (!s || tokensCover(s, list)) return list;
  const out: T[] = [];
  let pos = 0;
  const gap = (end: number) => end > pos && out.push({ text: s.slice(pos, end), lemma: null, reading: "" } as T);
  for (const t of list) {
    const at = s.indexOf(t.text, pos);
    if (at < 0) continue;
    gap(at);
    out.push(t);
    pos = at + t.text.length;
  }
  gap(s.length);
  return out;
}
