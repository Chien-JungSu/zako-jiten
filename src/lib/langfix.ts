// 詳細內容的中文欄位（說明、釋義、小提醒…）偶爾被 AI 整段寫成日文（使用者 2026-12-13 回報）。
// 偵測：「」外面的假名太多就當成日文；有的話請 AI 只把這些欄位翻成繁體中文，其他內容不動。
import { parseJson, streamAI } from "./api";
import { tokenLimit } from "./settings";
import { ZH_FIX_SYSTEM } from "./prompts";

/** 各段裡應該是中文的欄位（形態名 form、日文 ja/word/pattern/example 等不算）。 */
const TOP_KEYS = ["text"];
const ITEM_KEYS = ["note", "zh", "explain", "meaning"];

/** 「」『』裡的日文詞不算；外面的假名有 4 個以上、且佔假名＋漢字的三成五以上，就當成日文句子。 */
export function looksJapanese(s: unknown): boolean {
  if (typeof s !== "string") return false;
  const outside = s.replace(/「[^」]*」|『[^』]*』|〖[^〗]*〗/g, "");
  const kana = (outside.match(/[ぁ-ゖァ-ヺ]/g) ?? []).length;
  const han = (outside.match(/[一-鿿]/g) ?? []).length;
  // 中文才有的虛詞（日文幾乎不用）出現兩個以上，就當成夾了日文詞的中文說明
  const zhOnly = (outside.match(/[的是這們說個嗎呢會與讓還沒吧]/g) ?? []).length;
  return kana >= 4 && kana / (kana + han) >= 0.35 && zhOnly < 2;
}

type Obj = Record<string, any>;
interface Slot { obj: Obj; key: string }

function slots(lines: (Obj | null)[]): Slot[] {
  const out: Slot[] = [];
  for (const sec of lines) {
    if (!sec) continue;
    for (const k of TOP_KEYS) if (looksJapanese(sec[k])) out.push({ obj: sec, key: k });
    if (Array.isArray(sec.items)) {
      for (const it of sec.items) {
        if (!it || typeof it !== "object") continue;
        for (const k of ITEM_KEYS) if (looksJapanese(it[k])) out.push({ obj: it, key: k });
      }
    }
  }
  return out;
}

function parseLines(text: string): { raw: string; obj: Obj | null }[] {
  return text.split("\n").map((raw) => {
    const t = raw.trim();
    if (!t.startsWith("{")) return { raw, obj: null };
    try {
      return { raw, obj: JSON.parse(t) };
    } catch {
      return { raw, obj: null };
    }
  });
}

export function hasJapaneseFields(text: string): boolean {
  return slots(parseLines(text).map((l) => l.obj)).length > 0;
}

/** 把詳細內容中寫成日文的中文欄位翻成繁體中文；沒有就原樣回傳。翻譯失敗時保留原文。 */
export async function fixJapaneseFields(text: string, signal?: AbortSignal): Promise<string> {
  const lines = parseLines(text);
  const found = slots(lines.map((l) => l.obj));
  if (!found.length) return text;
  try {
    const out = await streamAI({
      system: ZH_FIX_SYSTEM,
      json: true,
      label: "detail",
      maxTokens: tokenLimit("detail"),
      signal,
      messages: [{ role: "user", content: JSON.stringify({ items: found.map((s) => s.obj[s.key]) }) }],
    });
    const zh = parseJson<{ items: unknown[] }>(out).items;
    if (!Array.isArray(zh) || zh.length !== found.length) return text;
    found.forEach((s, i) => {
      const v = zh[i];
      if (typeof v === "string" && v.trim() && !looksJapanese(v)) s.obj[s.key] = v.trim();
    });
  } catch (e: any) {
    if (e?.name === "AbortError") throw e;
    return text;
  }
  return lines.map((l) => (l.obj ? JSON.stringify(l.obj) : l.raw)).join("\n");
}
