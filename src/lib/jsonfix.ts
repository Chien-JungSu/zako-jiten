// AI 回傳 JSON 的容錯解析與格式檢查（使用者 2026-12-20 要求：避免收到格式錯誤）。
// 提示詞已要求只輸出 JSON，但模型偶爾還是會：包程式碼圍欄、前後加說明文字、把一個物件排成好幾行、
// 字串裡直接換行、最後多一個逗號，或把整份 JSON Lines 包成陣列。這裡把這些常見的小毛病修好再解析；
// 真的解析不了（或缺了必要欄位）就丟 FormatError，呼叫端當成「可以重試的失敗」並明確顯示。
import { parsePartialJson } from "./partialJson";

/** AI 回傳的格式不對（不是 JSON、缺欄位、漏段落）。可以重試。 */
export class FormatError extends Error {
  readonly format = true;
  constructor(detail: string) {
    super(`AI 回傳的格式不正確：${detail}`);
    this.name = "FormatError";
  }
}

export const isFormatError = (e: unknown): boolean => !!(e as any)?.format || /格式不正確/.test(String((e as any)?.message ?? e));

/** 去掉 BOM 與程式碼圍欄（```json … ```），圍欄可能在前後或夾在中間。 */
export function stripFences(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/^[ \t]*```[a-zA-Z]*[ \t]*$/gm, "");
}

/**
 * 修正常見的小毛病（只動字串外面的結構，字串內容不改意思）：
 * 字串裡直接換行、Tab → \n、\t；物件或陣列最後多出的逗號拿掉。
 */
export function repairJson(src: string): string {
  let out = "";
  let inStr = false;
  let esc = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      else if (c === "\n") {
        out += "\\n";
        continue;
      } else if (c === "\r") continue;
      else if (c === "\t") {
        out += "\\t";
        continue;
      }
      out += c;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === ",") {
      // 後面（略過空白）緊接 } 或 ] 的逗號是多餘的
      let j = i + 1;
      while (j < src.length && /\s/.test(src[j])) j++;
      if (src[j] === "}" || src[j] === "]") continue;
    }
    out += c;
  }
  return out;
}

/** 解析一段 JSON；失敗時修正後再試；都不行回 undefined。 */
export function tryParse<T = any>(src: string): T | undefined {
  try {
    return JSON.parse(src) as T;
  } catch {
    /* 修正後再試 */
  }
  try {
    return JSON.parse(repairJson(src)) as T;
  } catch {
    return undefined;
  }
}

/** 換行後緊接著新的一段（{"type":…）：JSON Lines 的下一行。 */
const NEXT_LINE = /^\n\s*(?:[-*]\s+)?\{\s*"type"\s*:/;

/**
 * 找出文字裡最外層、括號成對的 {…}（會略過字串裡的括號）。
 * 某一行的引號沒有成對時（字串裡夾了沒跳脫的引號、或漏了結尾引號），到下一段開頭就重新開始，
 * 只壞那一行，不會把後面整份都吞掉。
 * rest：最後一個還沒結束的物件（串流中寫到一半），沒有就 null。
 */
export function scanObjects(text: string): { objects: string[]; rest: string | null } {
  const objects: string[] = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === "\n" && NEXT_LINE.test(text.slice(i, i + 200))) {
        objects.push(text.slice(start, i));
        depth = 0;
        start = -1;
        inStr = false;
        esc = false;
      } else if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      if (depth > 0) inStr = true;
    } else if (c === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (c === "}" && depth > 0) {
      depth--;
      if (depth === 0) {
        objects.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return { objects, rest: depth > 0 && start >= 0 ? text.slice(start) : null };
}

/**
 * 解析「只輸出一個 JSON 物件」的回覆。整段解析不了時，取文字裡能解析的最大一個物件。
 * 解析不了就丟 FormatError。
 */
export function parseJsonObject<T>(text: string): T {
  const body = stripFences(text).trim();
  const whole = body.startsWith("{") ? tryParse<T>(body) : undefined;
  if (whole && typeof whole === "object" && !Array.isArray(whole)) return whole;
  const { objects, rest } = scanObjects(body);
  const parsed = objects
    .sort((a, b) => b.length - a.length)
    .map((s) => tryParse<T>(s))
    .find((v) => v && typeof v === "object" && !Array.isArray(v));
  if (parsed) return parsed;
  if (!body) throw new FormatError("回覆是空的");
  if (rest && !objects.length) throw new FormatError("JSON 沒有寫完就結束了");
  throw new FormatError(body.startsWith("{") ? "JSON 語法錯誤，無法解析" : "回覆不是 JSON");
}

/**
 * 解析 JSON Lines（一行一個物件，各段有 type）。容錯：
 * - 一個物件被排成好幾行、行首有「- 」或編號、夾著圍欄或說明文字，都照樣取出；
 * - 整份被包成 [ {...}, {...} ] 或 {"sections":[...]} 時攤平；
 * - 最後一個還沒寫完的物件（串流中）用寬鬆解析，回傳在 partial（complete 為 true 時不取）。
 */
export function parseJsonLines(text: string, complete = false): { objects: any[]; partial: any | null; bad: number } {
  const { objects: raw, rest } = scanObjects(stripFences(text));
  const objects: any[] = [];
  let bad = 0;
  for (const s of raw) {
    const v = tryParse<any>(s);
    if (!v || typeof v !== "object") {
      bad++;
      continue;
    }
    if (v.type == null) {
      // {"sections":[{type…},…]} 這類包起來的：取裡面有 type 的物件
      const inner = Object.values(v).find((x) => Array.isArray(x) && x.length && x.every((y: any) => y && typeof y === "object" && y.type));
      if (inner) {
        objects.push(...(inner as any[]));
        continue;
      }
    }
    objects.push(v);
  }
  const partial = !complete && rest ? parsePartialJson<any>(rest) : null;
  return { objects, partial, bad };
}
