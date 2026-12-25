import { wordRomaji } from "./furigana";
import { toTrad } from "./zh";

/** 搜尋用正規化：繁體、小寫、片假名轉平假名、去掉空白與標點。 */
export function normalizeSearch(s: unknown): string {
  return toTrad(String(s ?? ""))
    .toLowerCase()
    // 羅馬拼音的長音符號（コーヒー kōhī）打字時不會打
    .replace(/[āīūēō]/g, (c) => "aiueo"["āīūēō".indexOf(c)])
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[\s　、。，．・「」『』（）()！？!?'’.,~〜～]/g, "");
}

/**
 * 把一筆資料的各欄位（詞、讀音、羅馬拼音、中文意思…）合成可搜尋的字串。
 * 欄位之間用分隔符，避免跨欄位誤配。
 */
export function haystack(fields: unknown[], readings: unknown[] = []): string {
  const parts = fields.map(normalizeSearch);
  for (const r of readings) {
    if (typeof r === "string" && r) parts.push(normalizeSearch(wordRomaji(r)));
  }
  return parts.filter(Boolean).join("\u0001");
}

/** 部分比對：查詢字串正規化後只要出現在任一欄位就算符合。 */
export function matches(hay: string, query: string): boolean {
  const q = normalizeSearch(query);
  return !q || hay.includes(q);
}
